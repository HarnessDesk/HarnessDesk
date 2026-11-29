import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

/**
 * The parent's handle on gateway processes.
 *
 * One gateway per model route, started when a conversation first chooses the
 * route and reused after. The provider key is written to the child's stdin
 * once and never appears in argv, the environment, or this process again —
 * the supervisor keeps only the loopback address and the per-gateway token.
 */

const CHILD_ENTRY = fileURLToPath(new URL('./child.js', import.meta.url))

export interface RunningGateway {
  readonly endpoint: string
  readonly token: string
}

/** An acquisition may release only the process it started, never a borrowed one. */
export interface GatewayAcquisition {
  readonly gateway: RunningGateway
  readonly release: () => Promise<void>
}

interface Entry {
  readonly child: ChildProcess
  readonly gateway: RunningGateway
  readonly release: () => Promise<void>
}

interface GatewayOptions {
  readonly upstream: string
  readonly model?: string
  readonly resolveKey: () => Promise<string>
}

export interface GatewayLogger {
  info?(message: string, details?: unknown): void
  warn?(message: string, details?: unknown): void
}

export class GatewaySupervisor {
  readonly #running = new Map<string, Entry>()
  readonly #starting = new Map<string, { cancel: AbortController; result: Promise<GatewayAcquisition> }>()
  readonly #retiring = new Set<Promise<void>>()
  readonly #logger: GatewayLogger
  #disposed = false

  constructor(logger: GatewayLogger = {}) {
    this.#logger = logger
  }

  /**
   * The gateway for a route, started if need be. `resolveKey` is called only
   * when a fresh process must be configured — the single place a credential
   * value is ever read.
   */
  async ensure(routeId: string, options: GatewayOptions): Promise<RunningGateway> {
    return (await this.acquire(routeId, options)).gateway
  }

  async acquire(routeId: string, options: GatewayOptions): Promise<GatewayAcquisition> {
    if (this.#disposed) throw new Error('The model gateway supervisor has been closed.')
    const existing = this.#running.get(routeId)
    if (existing && existing.child.exitCode === null && existing.child.signalCode === null) {
      return { gateway: existing.gateway, release: async () => {} }
    }
    const starting = this.#starting.get(routeId)
    if (starting) return { gateway: (await starting.result).gateway, release: async () => {} }

    const cancel = new AbortController()
    const result = Promise.resolve().then(() => this.#start(routeId, options, cancel.signal)).finally(() => {
      if (this.#starting.get(routeId)?.cancel === cancel) this.#starting.delete(routeId)
    })
    this.#starting.set(routeId, { cancel, result })
    return result
  }

  async #start(routeId: string, options: GatewayOptions, signal: AbortSignal): Promise<GatewayAcquisition> {
    signal.throwIfAborted()
    let onAbort: () => void
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      // A failed or cancelled credential read has no process to clean up.
      const apiKey = await Promise.race([Promise.resolve().then(() => options.resolveKey()), cancelled])
      signal.throwIfAborted()
      return await this.#spawn(routeId, options, apiKey, signal, cancelled)
    } finally {
      signal.removeEventListener('abort', onAbort!)
    }
  }

  async #spawn(
    routeId: string,
    options: GatewayOptions,
    apiKey: string,
    signal: AbortSignal,
    cancelled: Promise<never>,
  ): Promise<GatewayAcquisition> {
    const token = randomBytes(24).toString('hex')
    const child = spawn(process.execPath, [CHILD_ENTRY], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
    child.stdin!.on('error', (error) => this.#logger.warn?.('model gateway stdin', { routeId, error: error.message }))
    child.stderr!.resume()
    child.on('error', (error) => this.#logger.warn?.('model gateway process', { routeId, error: error.message }))
    child.on('exit', (code, signal) => {
      if (this.#running.get(routeId)?.child === child) this.#running.delete(routeId)
      this.#logger.warn?.('model gateway exited', { routeId, code, signal })
    })

    let releaseReceipt: Promise<void> | undefined
    const release = () => {
      if (releaseReceipt) return releaseReceipt
      if (this.#running.get(routeId)?.child === child) this.#running.delete(routeId)
      child.stdin?.end()
      const deadline = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      }, 2_500)
      deadline.unref?.()
      releaseReceipt = closed.finally(() => clearTimeout(deadline))
      this.#trackRetiring(releaseReceipt)
      return releaseReceipt
    }
    const lines = createInterface({ input: child.stdout! })
    let timer: NodeJS.Timeout | undefined
    let rejectPort: (error: Error) => void
    const onStartupExit = (code: number | null) =>
      rejectPort(new Error(`The model gateway exited immediately (code ${code ?? 'signal'}).`))
    const portReady = new Promise<number>((resolve, reject) => {
      rejectPort = reject
      timer = setTimeout(() => reject(new Error('The model gateway did not start within 10s.')), 10_000)
      timer.unref?.()
      lines.once('line', (line) => {
        try {
          const { port } = JSON.parse(line) as { port?: number }
          if (typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65_535) { resolve(port); return }
        } catch { /* This was not the port announcement. */ }
        reject(new Error('The model gateway announced no valid port.'))
      })
    })
    child.once('exit', onStartupExit)
    child.once('error', rejectPort!)
    try {
      const ready = Promise.race([portReady, cancelled])
      child.stdin!.write(`${JSON.stringify({ upstream: options.upstream, apiKey, token, ...(options.model ? { model: options.model } : {}) })}\n`)
      const port = await ready
      signal.throwIfAborted()
      if (child.exitCode !== null || child.signalCode !== null) throw new Error('The model gateway exited while starting.')
      // The upstream base carries its own prefix. The path token also works
      // for an agent configured without a provider key.
      const gateway = { endpoint: `http://127.0.0.1:${port}/t/${token}`, token }
      this.#running.set(routeId, { child, gateway, release })
      this.#logger.info?.('model gateway ready', { routeId, port })
      return { gateway, release }
    } catch (error) {
      await release()
      throw error
    } finally {
      clearTimeout(timer)
      lines.close()
      child.removeListener('exit', onStartupExit)
      child.removeListener('error', rejectPort!)
    }
  }

  #trackRetiring(retiring: Promise<void>): void {
    this.#retiring.add(retiring)
    void retiring.then(() => this.#retiring.delete(retiring))
  }

  /** Stops the gateway for a route (after the route is edited or deleted). */
  stop(routeId: string): void {
    const starting = this.#starting.get(routeId)
    if (starting) {
      this.#starting.delete(routeId)
      starting.cancel.abort(new Error('The model gateway was stopped while starting.'))
      this.#trackRetiring(starting.result.then(() => undefined, () => undefined))
    }
    void this.#running.get(routeId)?.release()
  }

  async dispose(): Promise<void> {
    this.#disposed = true
    for (const routeId of new Set([...this.#starting.keys(), ...this.#running.keys()])) this.stop(routeId)
    await Promise.all(this.#retiring)
  }
}
