import { ManagerError, type ManagerControl, type ManagerFailure, type ManagerSession, type ManagerSessionOptions, type ManagerTurn, type ManagerUsage } from '@harnessdesk/protocol'
import { ACP_MANAGER_ACTIVITY, ACP_MANAGER_BEGIN, ACP_MANAGER_CALL, ACP_MANAGER_FAILED, ACP_MANAGER_OPEN, ACP_MANAGER_TURN, AcpError, type AcpConnection, type AcpConnectionOptions } from '@harnessdesk/transport-acp'

import { classifyAcpError } from './errors.js'

export const MANAGER_CONTROL: ManagerControl = Object.freeze({
  how: 'No shell, files, web, tool servers, plugins or skills; every other step refused, and its tool servers read back as it opens and before each turn',
})

/** Long enough for an agent that starts cold, and shorter than a person's patience. */
const OPEN_MS = 60_000

export type ManagerHandlers = Pick<AcpConnectionOptions, 'onNotification' | 'onRequest' | 'onExit'>

const failureOf = (code: ReturnType<typeof classifyAcpError>): ManagerFailure =>
  code === 'credits' ? 'limit' : code === 'auth' ? 'signed-out' : code === 'rateLimit' || code === 'network' ? 'busy' : 'failed'
const FAILURES: ReadonlySet<string> = new Set<ManagerFailure>(['limit', 'signed-out', 'busy', 'too-long', 'breach', 'not-held', 'stopped', 'failed'])

const thrown = (error: unknown): ManagerError => {
  if (error instanceof ManagerError) return error
  if (error instanceof AcpError && error.code === ACP_MANAGER_FAILED) {
    const said = (error.data as { readonly manager?: { readonly failure?: unknown; readonly what?: unknown } } | null)?.manager
    if (typeof said?.failure === 'string' && FAILURES.has(said.failure)) return new ManagerError(said.failure as ManagerFailure, error.message, typeof said.what === 'string' ? said.what : null)
  }
  return new ManagerError(failureOf(classifyAcpError(error)), 'The agent stopped answering.')
}

/**
 * A manager session held by a bridge that offers one (`ACP_MANAGER_CAPABILITY`): what can be reached in it is the
 * bridge's to hold, and this is the desk's end of it. It has a process of its own, so nothing of the person's
 * conversations is in it, and ending the process ends everything it might have started.
 */
export class AcpManager implements ManagerSession {
  readonly #options: ManagerSessionOptions
  readonly #connection: AcpConnection
  readonly #enders = new Set<() => void>()
  #model: string | null = null
  #ended: ManagerError | null = null
  #calls: AbortController | null = null
  #reject: (error: ManagerError) => void = () => {}
  #usage: ManagerUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }
  #stopped: Promise<void> | null = null

  constructor(options: ManagerSessionOptions, connect: (handlers: ManagerHandlers) => AcpConnection) {
    this.#options = options
    this.#connection = connect({
      onNotification: method => { if (method === ACP_MANAGER_ACTIVITY) options.onActivity?.() },
      onRequest: (method, params) => this.#asked(method, params),
      onExit: () => this.#end(new ManagerError('failed', 'The agent stopped.')),
    })
  }

  /** `greet` is the handshake every connection to this agent starts with. */
  async open(greet: (connection: AcpConnection) => Promise<unknown>): Promise<void> {
    try {
      if (!await this.#connection.start()) throw new ManagerError('failed', 'The agent has stopped.')
      await greet(this.#connection)
      const { instructions, tools, cwd, model } = this.#options
      const opened = await this.#connection.request<{ readonly model?: string | null }>(ACP_MANAGER_OPEN, { instructions, tools, cwd, ...(model ? { model } : {}) }, OPEN_MS)
      if (this.#ended) throw this.#ended
      this.#model = opened.model ?? null
    } catch (error) {
      const failure = this.#ended ?? thrown(error)
      this.#end(failure)
      await this.#stopped
      throw failure
    }
  }

  get model(): string | null { return this.#model }
  get ended(): ManagerError | null { return this.#ended }
  usage(): ManagerUsage { return this.#usage }
  /** Told once the session has ended and its process has gone. */
  onEnd(listener: () => void): void {
    if (this.#stopped) void this.#stopped.then(listener)
    else this.#enders.add(listener)
  }

  async turn(text: string, signal: AbortSignal): Promise<ManagerTurn> {
    if (this.#ended) throw this.#ended
    if (this.#calls) throw new ManagerError('failed', 'The agent is still answering.')
    if (signal.aborted) throw new ManagerError('stopped', 'Stopped before it was sent.')
    const calls = this.#calls = new AbortController()
    const stop = () => this.#end(new ManagerError('stopped', 'Stopped.'))
    signal.addEventListener('abort', stop, { once: true })
    try {
      const ended = new Promise<never>((_resolve, reject) => { this.#reject = reject })
      const answer = await Promise.race([ended, this.#connection.request<{ readonly text: string; readonly usage: ManagerUsage }>(ACP_MANAGER_TURN, { text })])
      this.#usage = answer.usage
      return { text: answer.text }
    } catch (error) {
      const failure = this.#ended ?? thrown(error)
      // The bridge ends its conversation with the failures that end one. It is not asked which: the desk keeps the
      // conversation, so a new session costs less than one nobody is sure of.
      this.#end(failure)
      throw failure
    } finally {
      signal.removeEventListener('abort', stop)
      calls.abort()
      this.#calls = null
    }
  }

  close(): Promise<void> {
    this.#end(new ManagerError('stopped', 'Closed.'))
    return this.#stopped!
  }

  #end(error: ManagerError): void {
    if (this.#ended) return
    this.#ended = error
    this.#stopped = this.#connection.stop().catch(() => {}).then(() => { for (const listener of this.#enders) listener() })
    this.#calls?.abort()
    this.#reject(error)
  }

  async #asked(method: string, params: unknown): Promise<unknown> {
    this.#options.onActivity?.()
    const calls = this.#calls, call = params as { readonly id?: unknown; readonly tool?: unknown; readonly input?: unknown } | null
    if (method === ACP_MANAGER_BEGIN) return { ok: !!calls && await (this.#options.mayBegin?.() ?? Promise.resolve(true)).catch(() => false) }
    if (method !== ACP_MANAGER_CALL) throw new Error('Not available here.')
    if (!calls || typeof call?.tool !== 'string' || !this.#options.tools.some(tool => tool.name === call.tool)) return { ok: false, text: 'There is no such tool here.' }
    return this.#options.call({ id: String(call.id), tool: call.tool, input: call.input }, calls.signal).catch(() => ({ ok: false, text: 'The desk could not run this.' }))
  }
}
