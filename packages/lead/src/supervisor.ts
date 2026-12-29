import { spawn as spawnProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { connect, createServer, type Socket } from 'node:net'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseClientMessage, parseLeadAcceptanceContract, parseLeadBudgetEvent, parseLeadCard, parseLeadMessage, parseLeadProactive, parseLeadAsk, parseLeadMessageRefs,
  type LeadBudgetEvent, type LeadCard, type LeadAcceptanceContract, type LeadProject, type LeadPermissionPolicy, type LeadPresence, parseLeadPresence, LEAD_MEMORY_LIMITS } from '@harnessdesk/protocol'
import { preferUnpackedPath, type DeskPointer } from '@harnessdesk/client/node'
import { parseLeadRunIdentity, type LeadJournal, type LeadDispatchResult } from './journal.js'
import { LeadBudgetAdmissionRefused } from './budget.js'
import { stripLeadOutput } from './envelope.js'
import type { LeadPermissionCall } from './permissions.js'
import type { LeadResolvedTool } from './tools.js'
import { isLeadProjectRefusal } from './project-refusals.js'
import type { LeadAcceptanceEvidence } from './acceptance.js'
import type { LeadWithheldPiece } from './credential-screen.js'
import { LEAD_PROVIDER_REPLIES, type LeadMessagesRequest, type LeadMessagesResult, type MessagesPrice, type MessagesHttpResponse, type MessagesText, type MessagesTurn } from './messages-types.js'
import { parseLeadContextTurns } from './messages.js'
import type { LeadContextRecordInput } from './loop.js'
import { LEAD_FRAME_BYTES, LEAD_PROBE_PREFIX, LeadFrameDecoder, encodeLeadFrame, ipcObject, ipcText, LEAD_CHILD_FAILURE_STAGES, LEAD_RPC_OPERATIONS, leadFailureCode, leadFailureCodeValid, leadRpcArgsFit, type LeadIpcMessage, type LeadRpcOperation } from './child-ipc.js'

export type { LeadChildBootstrap } from './child-ipc.js'
export { leadFailureCode } from './child-ipc.js'
import type { LeadChildBootstrap } from './child-ipc.js'
/** Three 30-second transport attempts plus two bounded retry waits fit below this watchdog. */
export const LEAD_SEND_DEADLINE_MS = 180_000
/** A Node executable that could run the Lead's child. */
export interface LeadRuntime {
  readonly binary: string
  /** The Node version it claims; with `binary`, the key its probe result is cached under. */
  readonly version: string
  /** The host's own Electron binary, which runs as Node only with ELECTRON_RUN_AS_NODE. */
  readonly electron: boolean
  /** Names it in an unavailable reason: "this app's runtime", "bundled Node". */
  readonly label: string
}
export type LeadRuntimeProbe = { readonly supported: true } | { readonly supported: false; readonly reason: string }
export type LeadRuntimeChoice = { readonly runtime: LeadRuntime } | { readonly runtime: null; readonly reason: string }
export type LeadRuntimeProber = (runtime: LeadRuntime) => Promise<LeadRuntimeProbe>

/** The runtime this host process runs on: Node itself, or the desktop app's Electron. */
export const hostLeadRuntime = (): LeadRuntime => ({ binary: process.execPath, version: process.versions.node,
  electron: Boolean(process.versions['electron']), label: process.versions['electron'] ? "this app's runtime" : 'this Node' })

/** The child's whole environment. Locale and TLS trust use OS defaults. In particular NODE_OPTIONS, PATH,
 * vendor keys, home-directory markers and proxy variables never cross. Inside the desktop app the host is
 * Electron, so its binary is the Electron binary: without ELECTRON_RUN_AS_NODE it starts a second app
 * instead of running child.js, and the Lead's child exits before its first request. */
export const leadChildEnv = (source: NodeJS.ProcessEnv = process.env, electron = Boolean(process.versions['electron'])): Record<string, string> => {
  const env: Record<string, string> = {}
  for (const name of ['LANG', 'LC_ALL', 'TZ']) if (source[name]) env[name] = source[name]!
  if (electron) env['ELECTRON_RUN_AS_NODE'] = '1'
  return env
}

// Electron reports the virtual archive path even for asarUnpack files. The standalone Node child needs
// the physical package tree for both its entry and its precise read grants.
const leadEntryPath = preferUnpackedPath(fileURLToPath(new URL('./child.js', import.meta.url)))

/** Read the exact package trees needed by the ESM/client loader. No repository,
 * home, journal, credential directory, generic node_modules or write grant. */
const readGrants = (): readonly string[] => {
  const leadDist = dirname(dirname(leadEntryPath)), leadRoot = dirname(leadDist)
  // Keep the lexical paths --preserve-symlinks uses, including pnpm's links.
  // electron-builder hoists dependencies beside @harnessdesk/lead rather than
  // keeping its package-local node_modules. Search the enclosing dependency
  // directories too, granting only the named packages, never node_modules itself.
  const dependencyRoots = [join(leadRoot, 'node_modules')]
  for (let parent = dirname(leadRoot); parent !== dirname(parent); parent = dirname(parent)) {
    if (basename(parent) === 'node_modules') dependencyRoots.push(parent)
  }
  return [
    leadDist, join(leadRoot, 'package.json'), // This child's compiled implementation and package format.
    ...dependencyRoots.flatMap(root => {
      const client = join(root, '@harnessdesk/client'), protocol = join(root, '@harnessdesk/protocol')
      const clientProtocol = join(client, 'node_modules/@harnessdesk/protocol')
      return [
        join(client, 'dist'), join(client, 'package.json'), // Public desk client.
        join(protocol, 'dist'), join(protocol, 'package.json'), // Portable vocabulary and wire validators.
        join(clientProtocol, 'dist'), join(clientProtocol, 'package.json'), // The client's own dependency link.
        join(root, 'ws'), // Only the WebSocket dependency and its own relative modules.
      ]
    }),
  ]
}
/** The Lead child's flags, then its entry. No network grant: only the connected socket the host hands over reaches the desk.
 * Residual: process.kill is outside Node's permission model; child code can still signal same-user processes. */
export const leadChildArgs = (entry = leadEntryPath): readonly string[] =>
  ['--permission', '--no-allow-net', '--no-addons', '--preserve-symlinks', ...readGrants().map(path => `--allow-fs-read=${path}`), entry]

export const LEAD_PROBE_TIMEOUT_MS = 10_000
const reasonText = (code: string) => code === 'connected' ? 'network not blocked by the permission model (loopback connect succeeded)'
  : `network not blocked by the permission model (loopback connect gave ${code})`

/** Spawns `runtime` with the Lead's exact flags, entry and environment (leadChildEnv); in probe mode the child loads its
 * whole module graph, then tries a loopback TCP connect to a listener this process owns. Supported means the permission model refused that connect (ERR_ACCESS_DENIED);
 * a connect that went through, a refused flag, a crash or no answer in time all mean unsupported. */
export const probeLeadRuntime = async (runtime: LeadRuntime, options: { timeoutMs?: number } = {}): Promise<LeadRuntimeProbe> => {
  let accepted = false
  const listener = createServer(socket => { accepted = true; socket.destroy() })
  await new Promise<void>((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', () => resolve()) })
  const port = (listener.address() as { port: number }).port
  try {
    return await new Promise<LeadRuntimeProbe>(resolve => {
      let stdout = '', settled = false
      const settle = (result: LeadRuntimeProbe) => { if (settled) return; settled = true; clearTimeout(timer); child.kill('SIGKILL'); resolve(result) }
      const child = spawnProcess(runtime.binary, [...leadChildArgs(), 'probe', String(port)],
        { env: leadChildEnv(process.env, runtime.electron), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      const timeoutMs = options.timeoutMs ?? LEAD_PROBE_TIMEOUT_MS
      const timer = setTimeout(() => settle({ supported: false, reason: `the probe gave no answer within ${timeoutMs / 1000}s` }), timeoutMs)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => { if (stdout.length < 4096) stdout += chunk })
      child.once('error', (error: NodeJS.ErrnoException) => settle({ supported: false, reason: `could not start (${error.code ?? 'spawn failed'})` }))
      child.once('close', (code, signal) => {
        const line = stdout.split('\n').find(line => line.startsWith(LEAD_PROBE_PREFIX))
        if (!line) return settle({ supported: false, reason: signal ? `exited on ${signal} before the probe ran`
          : code === 9 ? 'rejected the Lead flags (exit 9)' : `exited with code ${code} before the probe ran` })
        let report: { version?: unknown; outcome?: unknown }
        try { report = JSON.parse(line.slice(LEAD_PROBE_PREFIX.length)) } catch { return settle({ supported: false, reason: 'gave an unreadable probe answer' }) }
        if (report.version !== `v${runtime.version}`) return settle({ supported: false, reason: `reported ${String(report.version).slice(0, 32)}, expected v${runtime.version}` })
        if (accepted) return settle({ supported: false, reason: reasonText('connected') })
        settle(report.outcome === 'ERR_ACCESS_DENIED' ? { supported: true } : { supported: false, reason: reasonText(String(report.outcome).slice(0, 40)) })
      })
    })
  } finally { listener.close() }
}

const probes = new Map<string, Promise<LeadRuntimeProbe>>()
/** One probe per binary path and version for this process's lifetime, shared by concurrent callers. A timeout is
 * kept like any other answer: a runtime that cannot answer a loopback connect in time is not one to start a
 * Lead on, and the next launch of the app probes again. */
export const cachedLeadRuntimeProbe: LeadRuntimeProber = runtime => {
  const key = `${runtime.binary}\0${runtime.version}\0${runtime.electron}`
  let probe = probes.get(key)
  if (!probe) { probe = probeLeadRuntime(runtime).catch(() => ({ supported: false, reason: 'the probe could not run' }) as const); probes.set(key, probe) }
  return probe
}

/** The first candidate that passes the probe, or why none did, in candidate order. */
export const chooseLeadRuntime = async (candidates: readonly LeadRuntime[], probe: LeadRuntimeProber = cachedLeadRuntimeProbe): Promise<LeadRuntimeChoice> => {
  const reasons: string[] = []
  for (const runtime of candidates) {
    const result = await probe(runtime)
    if (result.supported) return { runtime }
    reasons.push(`${runtime.label} (Node ${runtime.version}) ${result.reason}`)
  }
  return { runtime: null, reason: reasons.length ? reasons.join('; ') : 'no runtime to run the Lead on' }
}


/** Thrown when no candidate runtime passes the probe; `reason` says why, for the person and the log. */
export const leadRuntimeUnsupported = (reason: string) => Object.assign(new Error('lead-runtime-unsupported'), { wireCode: 'lead-runtime-unsupported' as const, reason })

export interface LeadSupervisorOptions {
  /** How long one step may take before its child is stopped; absent is `LEAD_SEND_DEADLINE_MS`. Read at each send. */
  readonly sendDeadlineMs?: () => number
  /** The runtimes the child may run on, in order of preference; absent is this host's own. */
  readonly runtimes?: readonly LeadRuntime[]
  /** Test seam for the capability probe; absent is the real, cached one. */
  readonly probeRuntime?: LeadRuntimeProber
  readonly bootstrap: (signal: AbortSignal) => Promise<LeadChildBootstrap>
  readonly journal: LeadJournal
  readonly resolveTool: (call: LeadPermissionCall) => Promise<LeadResolvedTool>
  readonly freezePlan: (contract: LeadAcceptanceContract) => Promise<LeadAcceptanceContract>
  readonly readEvidence: (runId: string, read: (call: LeadPermissionCall) => Promise<unknown>) => Promise<LeadAcceptanceEvidence>
  /** The host's stored conversation (the context engine). Absent, the child keeps history in memory only. */
  readonly recordContext?: (record: LeadContextRecordInput) => Promise<void>
  /** `room`: the UTF-8 bytes the reply frame has left for the conversation; a longer one is cut to fit or not sent. */
  readonly readContext?: (epoch: number, room: number) => Promise<{ readonly epoch: number; readonly messages: readonly MessagesTurn[] } | null>
  /** Before a desk wake: compact if due past the hard line, or after the provider refused the wake as too long. */
  readonly compactContext?: (trigger: 'due' | 'overflow') => Promise<boolean>
  /** The desk's memory status for a desk wake the child builds (`leadMemoryStatus`), or null. A rejection answers null
   * and warns `lead-memory-status-unavailable`; it never stops the child. */
  readonly readMemoryStatus?: () => Promise<string | null>
  /** Whether the desk may wake the Lead by itself now; left out, it always may. */
  readonly mayWake?: () => Promise<boolean>
  readonly admitCardOffer?: (card: LeadCard) => void
  readonly admitBudgetEvent?: (event: LeadBudgetEvent) => void
  readonly committedBudgetEvent?: (event: LeadBudgetEvent) => void
  /** The host's last word on a model text before it is written down for the person: throw to refuse it. */
  readonly admitReply?: (text: string) => Promise<void>
  /** A static code for something the host should log as a warning. Never content. */
  readonly onWarning?: (code: string) => void
  /**
   * A failure that stopped the child (`stopped`), or one the child caught and carried on from: where it happened
   * (`frame rpc memoryEpoch`, `rpc appendReply`, `child appendReply`) and its code. Both are static names, never
   * content, so the host can log them and tell a repeat from a new failure. The child's own reports are deduplicated
   * by stage and code and capped per child; past the cap one `lead-failures-suppressed` says the rest were dropped.
   */
  readonly onFailure?: (failure: LeadChildFailure) => void
  readonly providerSend?: (requestId: string, body: string, signal: AbortSignal, withheld?: readonly LeadWithheldPiece[]) => Promise<MessagesHttpResponse>
  /** Test seam for the host-owned, already-connected desk socket. */
  readonly connectDesk?: (descriptor: DeskPointer, signal: AbortSignal) => Promise<Socket | null>
  readonly onStarted?: () => Promise<void> | void
  readonly onExit?: (reason: string, policy?: 'ordinary' | 'one-shot') => Promise<void> | void
  readonly onWaitEnded?: (runId: string, reason: 'ownership-withdrawn') => void
  /** The child's checks between model turns, for the person's window; a malformed one is a broken protocol. */
  /** Admitted desk dispatch only; disposer ends this exact call, even on failure. */
  readonly onToolActivity?: (method: LeadPermissionCall['method']) => () => void
  readonly onActivity?: (busy: boolean) => void
  /** The child handed its answer over: the host is writing the reply into the thread. */
  readonly onReplying?: () => void
  readonly onPresence?: (presence: LeadPresence) => void
  readonly startupMs?: number
  readonly shutdownMs?: number
  /** Test injection retains the exact production argv/environment construction. */
  readonly spawn?: (binary: string, args: readonly string[], options: { env: Record<string, string>; stdio: ['pipe', 'pipe', 'pipe', 'ipc'] | ['pipe', 'pipe', 'pipe']; windowsHide: boolean }) => ChildProcessWithoutNullStreams
}
/** Where a Lead child failed and its code: static names for the host log, never content. */
export interface LeadChildFailure { readonly stage: string; readonly code: string; readonly stopped: boolean }
/** Distinct failures one child may report before the rest are dropped: a loop failing every tick logs once. */
export const LEAD_CHILD_FAILURES_PER_RUN = 20
type Deferred = { resolve(value: unknown): void; reject(error: Error): void }
interface Running {
  readonly child: ChildProcessWithoutNullStreams
  readonly providerAbort: AbortController
  readonly pending: Map<number, Deferred>
  readonly journalWork: Set<Promise<unknown>>
  exitHold: { readonly decided: Promise<'ordinary' | 'one-shot'>; resolve(policy: 'ordinary' | 'one-shot'): void } | null
  readonly replies: Map<number, Deferred & { type: 'dispatch' | 'read'; correlationId?: string }>
  ready: boolean
  initialized: boolean
  rpcId: number
  id: number
  exited: boolean
  poisoned: boolean
  reason: string
  /** The child's own failure reports this run, by stage and code; `suppressed` once the cap was reached. */
  readonly failures: Set<string>
  suppressed: boolean
  readonly done: Promise<void>
  finish(): void
  failReady(error: Error): void
  markReady(): void
}
const error = (code: string) => new Error(`lead-child-${code}`)
/** The child's count of what it withheld: turn indices, block kinds and counts only, so nothing it says can carry content. */
const withheldPieces = (value: unknown): readonly LeadWithheldPiece[] => {
  if (!Array.isArray(value) || value.length < 1 || value.length > 1024) throw error('protocol')
  return value.map(item => {
    const piece = ipcObject(item, ['turn', 'kind', 'count'])
    const whole = (n: unknown, max: number) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= max
    if (!whole(piece.turn, 100_000) || !whole(piece.count, 100_000) || piece.count === 0 ||
      !['text', 'tool_result', 'tool_use', 'thinking'].includes(piece.kind as string)) throw error('protocol')
    return { turn: piece.turn as number, kind: piece.kind as LeadWithheldPiece['kind'], count: piece.count as number }
  })
}
const ipcEpoch = (value: unknown): number => { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw error('protocol'); return value }
const callFrom = (value: unknown): LeadPermissionCall => {
  const source = ipcObject(value, ['method', 'params'])
  const parsed = parseClientMessage({ id: 1, method: source.method, params: source.params })
  return { method: parsed.method, params: parsed.params } as LeadPermissionCall
}
const write = (running: Running, message: Omit<LeadIpcMessage, 'version'>) => {
  if (running.exited || running.poisoned) throw error('exited')
  running.child.stdin.write(encodeLeadFrame({ version: 1, ...message }))
}
/** Owns one pid. The host-only key is never written to child input or a field; no IPC
 * payload, provider error, stderr chunk or process error is ever logged. */
export class LeadSupervisor {
  #running: Running | null = null
  #starting: Promise<void> | null = null
  #launching: Promise<void> | null = null
  #startAbort: AbortController | null = null
  #stopping: Promise<void> | null = null
  #generation = 0
  #active = false
  #activity(busy: boolean): void {
    if (busy === this.#active) return
    this.#active = busy; this.options.onActivity?.(busy)
  }
  constructor(private readonly options: LeadSupervisorOptions) {}
  get live(): boolean { return this.#running !== null && !this.#running.exited }
  /** The runtime the child would start on, or why there is none. Probing is cached per binary and version. */
  runtime(): Promise<LeadRuntimeChoice> {
    return chooseLeadRuntime(this.options.runtimes ?? [hostLeadRuntime()], this.options.probeRuntime)
  }
  async ensure(): Promise<void> {
    const choice = await this.runtime()
    if (!choice.runtime) throw leadRuntimeUnsupported(choice.reason)
    return this.#ensure(choice.runtime)
  }
  #ensure(runtime: LeadRuntime): Promise<void> {
    if (this.#stopping) return Promise.reject(error('stopping'))
    if (this.#starting) return this.#starting
    if (this.#launching) return Promise.reject(error('bootstrap-active'))
    if (this.live) return Promise.resolve()
    if (this.#running) return this.#running.done.then(() => this.#ensure(runtime))
    const generation = this.#generation
    const work = this.#start(generation, runtime)
    this.#starting = work
    void work.finally(() => { if (this.#starting === work) this.#starting = null }).catch(() => {})
    return work
  }
  async #start(generation: number, runtime: LeadRuntime): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const controller = new AbortController(); this.#startAbort = controller
    const deadline = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => {
      controller.abort(); this.#generation++; const running = this.#running
      if (running) { running.reason = 'startup-timeout'; this.#kill(running) }
      reject(error('startup-timeout'))
    }, this.options.startupMs ?? 10_000) })
    const launch = async () => {
      const config = await this.options.bootstrap(controller.signal)
      if (generation !== this.#generation || this.#stopping) throw error('stopping')
      ipcText(config.key, 8192)
      const env = leadChildEnv(process.env, runtime.electron)
      // The same flags the probe passed with: a runtime whose permission model does
      // not block the network never gets here (probeLeadRuntime above).
      const args = leadChildArgs()
      const socket = await (this.options.connectDesk ?? ((descriptor, signal) => new Promise<Socket>((resolve, reject) => {
        const connection = connect({ path: descriptor.socketPath, signal })
        connection.once('connect', () => resolve(connection))
        connection.once('error', () => { connection.destroy(); reject(error('desk-connect-failed')) })
      })))(config.descriptor, controller.signal)
      let child: ChildProcessWithoutNullStreams
      try {
        if (generation !== this.#generation || this.#stopping) throw error('stopping')
        child = (this.options.spawn ?? spawnProcess)(runtime.binary, args, { env,
          stdio: socket ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['pipe', 'pipe', 'pipe'], windowsHide: true }) as ChildProcessWithoutNullStreams
      } catch { socket?.destroy(); throw error('spawn-failed') }
      if (socket) this.#handDesk(child, socket)
      let finish!: () => void, markReady!: () => void, failReady!: (error: Error) => void
      const done = new Promise<void>(resolve => { finish = resolve })
      const ready = new Promise<void>((resolve, reject) => { markReady = resolve; failReady = reject })
      void ready.catch(() => {})
      const running: Running = { child, providerAbort: new AbortController(), pending: new Map(), replies: new Map(), journalWork: new Set(), exitHold: null, failures: new Set(), suppressed: false, ready: false, initialized: false, rpcId: 0, id: 0, exited: false, poisoned: false,
        reason: 'exited', done, finish, markReady, failReady }
      this.#running = running
      const decoder = new LeadFrameDecoder()
      child.stdout.on('data', (chunk: Uint8Array) => {
        if (running.exited) return
        try { decoder.push(chunk, message => this.#receive(running, message)) }
        catch (failure) {
          // The frame check names the operation it refused; only a name from the fixed list reaches the log.
          const stage = (failure as { stage?: unknown } | null)?.stage
          const named = stage === 'rpc' || LEAD_RPC_OPERATIONS.some(operation => stage === `rpc ${operation}`) ? `frame ${stage as string}` : 'frame'
          this.#protocolFailure(running, named, failure)
        }
      })
      // Drain without exposing any byte, including an unhandled provider stack.
      child.stderr.on('data', () => {})
      child.stdin.on('error', failure => { if (!running.exited) this.#protocolFailure(running, 'stdin', failure) })
      child.once('exit', () => { void this.#exit(running).catch(() => {}) })
      child.once('error', () => { running.reason = 'spawn-failed'; void this.#exit(running).catch(() => {}) })
      const detach = this.options.journal.onChange(() => {
        if (this.#running === running && !running.exited && !running.poisoned && running.initialized) {
          try { write(running, { type: 'state', state: this.options.journal.state }) } catch (failure) { this.#protocolFailure(running, 'state', failure) }
        }
      })
      void done.then(detach)
      try {
        this.options.journal.setChildLive(true)
        await this.options.onStarted?.()
        if (generation !== this.#generation || this.#stopping || running.exited) throw error('stopping')
        running.initialized = true
        const { key: _key, descriptor: _descriptor, ...childConfig } = config
        write(running, { type: 'initialize', config: childConfig, state: this.options.journal.state })
        await ready
      } catch { this.#kill(running); await running.done; throw error('startup-failed') }
    }
    const launched = launch(); this.#launching = launched
    void launched.finally(() => {
      if (this.#launching === launched) this.#launching = null
      if (this.#startAbort === controller) this.#startAbort = null
    }).catch(() => {})
    try { await Promise.race([launched, deadline]) } finally { if (timer) clearTimeout(timer) }
  }
  /** The connected desk socket crosses as a handle on the IPC channel, once, when the child asks; then the
   * channel closes. Under --permission without a network grant, Node 26 refuses a socket the child builds on
   * an inherited fd above 2, and accepts one handed over this way. Anything else on the channel ends the child. */
  #handDesk(child: ChildProcessWithoutNullStreams, socket: Socket): void {
    const close = () => { socket.destroy(); if (child.connected) child.disconnect() }
    child.once('exit', close)
    child.once('message', (message: unknown) => {
      if (!message || typeof message !== 'object' || (message as { type?: unknown }).type !== 'desk') { close(); child.kill('SIGKILL'); return }
      try { child.send({ type: 'desk' }, socket, { keepOpen: false }, close) } catch { close() }
    })
  }
  #receive(running: Running, message: LeadIpcMessage): void {
    if (running.poisoned || running.exited) throw error('protocol')
    if (message.type === 'ready') {
      if (running.ready || !running.initialized) throw error('protocol')
      running.ready = true; running.markReady(); return
    }
    if (!running.ready) throw error('protocol')
    if (message.type === 'rpc') {
      const id = message.id as number
      if (id !== running.rpcId + 1) throw error('protocol')
      running.rpcId = id
      if (this.#stopping) throw error('stopping')
      void this.#rpc(running, id, message.operation as LeadRpcOperation, message.args as unknown[])
      return
    }
    if (message.type === 'dispatch-result' || message.type === 'read-result') {
      const pending = running.replies.get(message.id as number)
      if (!pending || message.type !== `${pending.type}-result`) throw error('protocol')
      if (message.ok && pending.type === 'dispatch') {
        const result = ipcObject(message.value)
        // Only a trusted host can prove that no start was created; the child
        // never carries the host-only created:false attestation.
        ipcObject(result, ['value', 'identity'])
        if (result.identity !== null && parseLeadRunIdentity(result.identity).correlationId !== pending.correlationId) throw error('protocol')
      }
      running.replies.delete(message.id as number)
      if (message.ok) pending.resolve(message.value); else pending.reject(error('dispatch-failed'))
      return
    }
    if (message.type === 'response') {
      const pending = running.pending.get(message.id as number)
      if (!pending) throw error('protocol')
      const result = ipcObject(message.result)
      if (!['completed', 'max-tokens', 'refused', 'cancelled', 'uncertain', 'rate-limited', 'failed', 'invalid-response'].includes(result.status as string)) throw error('protocol')
      if (result.ask !== undefined || result.proactive !== undefined) parseLeadMessage({ version: 1, id: 'reply', revision: 1, role: 'assistant', text: result.text ?? '', ...(result.ask !== undefined ? { ask: result.ask } : {}), ...(result.proactive !== undefined ? { proactive: result.proactive } : {}) })
      running.pending.delete(message.id as number); pending.resolve(result); return
    }
    if (message.type === 'activity') { this.#activity(message.busy === true && !this.#stopping); return }
    if (message.type === 'failure') { this.#childFailure(running, message.stage, message.code); return }
    if (message.type === 'presence') { const presence = parseLeadPresence(message.presence); this.options.onPresence?.(presence); return }
    if (message.type === 'desk-lost') { running.reason = 'desk-lost'; this.#kill(running); return }
    if (message.type === 'wait-ended') {
      this.options.onWaitEnded?.(message.runId as string, 'ownership-withdrawn'); return
    }
    throw error('protocol')
  }
  #reverse(running: Running, message: Record<string, unknown>): Promise<unknown> {
    if (running.exited || running.poisoned || this.#stopping) return Promise.reject(error('stopping'))
    const id = ++running.id
    const finish = message.type === 'dispatch' ? this.options.onToolActivity?.(callFrom(message.call).method) : undefined
    return new Promise((resolve, reject) => {
      running.replies.set(id, { resolve, reject, type: message.type as 'dispatch' | 'read', correlationId: message.correlationId as string | undefined })
      try { write(running, { ...message, id } as Omit<LeadIpcMessage, 'version'>) }
      catch { running.replies.delete(id); reject(error('exited')) }
    }).finally(() => finish?.())
  }
  async #rpc(running: Running, id: number, operation: LeadRpcOperation, args: unknown[]): Promise<void> {
    const journal = this.options.journal
    const durable = <T>(promise: Promise<T>): Promise<T> => {
      running.journalWork.add(promise)
      void promise.finally(() => running.journalWork.delete(promise)).catch(() => {})
      return promise
    }
    // True while the host finds what a call is about, before anything is decided on it.
    let resolving = operation === 'resolveTool'
    try {
      if (!leadRpcArgsFit(operation, args.length)) throw error('protocol')
      let value: unknown = null
      switch (operation) {
        case 'recordWake': await durable(journal.recordWake(args[0] as import('@harnessdesk/protocol').LeadWakeRecord)); break
        // The journal parses all three: a goal id, an epoch and a Core within its budget.
        case 'memoryEpoch': await durable(journal.memoryEpoch(args[0] as string, args[1] as number, args[2] as import('./memory.js').LeadMemoryCore, args[3] as import('@harnessdesk/protocol').LeadAutonomyRecord['rules'] | undefined)); break
        case 'provider-send': {
          if (typeof args[0] !== 'string' || typeof args[1] !== 'string' || new TextEncoder().encode(args[1]).length > 1_048_576) throw error('protocol')
          const withheld = args.length === 3 ? withheldPieces(args[2]) : undefined
          try {
            if (!this.options.providerSend) throw error('provider-unavailable')
            value = await this.options.providerSend(args[0], args[1], running.providerAbort.signal, withheld)
          } catch (refusal) {
            // A request the host did not send, by name, is told apart, so the child settles it at zero; so is one that
            // timed out, so the wait names its cause. The name is one of a fixed list or nothing: never the error's words.
            const guard = (refusal as { leadRequestRefused?: unknown })?.leadRequestRefused
            const named = (refusal as { leadProviderReply?: unknown })?.leadProviderReply
            const value = guard === 'credential' ? 'lead-provider-withheld' : guard === 'worker-completion' ? 'lead-completion-stale' : typeof guard === 'string' ? 'lead-provider-refused'
              : typeof named === 'string' && LEAD_PROVIDER_REPLIES.includes(named) ? named : null
            if (!running.exited) write(running, { type: 'reply', id, ok: false, value, state: journal.state })
            return
          }
          break
        }
        case 'execute': {
          const input = ipcObject(args[0])
          ipcObject(input, ['id', 'request', 'context', ...(Object.hasOwn(input, 'stepId') ? ['stepId'] : []), ...(Object.hasOwn(input, 'predecessor') ? ['predecessor'] : [])])
          const request = ipcObject(input.request)
          const call = callFrom({ method: request.method, params: request.params })
          resolving = true
          const scope = await this.options.resolveTool(call)
          resolving = false
          // The child sends the call its resolution returned, so a handle never reaches execution: one that does is a
          // child that skipped the host's resolution.
          if (scope.call !== undefined) throw error('protocol')
          if (running.exited || running.poisoned || this.#stopping) throw error('stopping')
          // All authority is derived again in the host. The child's project,
          // context, approved start and step claims confer no authority.
          value = await durable(journal.execute({ id: ipcText(input.id, 256), request: { ...call, project: scope.project,
            runId: scope.runId, start: scope.start }, context: scope.context, stepId: scope.stepId, predecessor: scope.predecessor },
          (admitted, correlationId) => this.#reverse(running, { type: 'dispatch', rpcId: id, call: admitted, correlationId }) as Promise<LeadDispatchResult>))
          break
        }
        case 'updateBudget': {
          const event = parseLeadBudgetEvent(args[0])
          try {
            this.options.admitBudgetEvent?.(event)
            value = await durable(journal.updateBudget(event))
          }
          catch (failure) {
            if (event.type === 'reserve' && (failure as { leadRequestGuard?: unknown })?.leadRequestGuard === 'worker-completion') {
              if (!running.exited) write(running, { type: 'reply', id, ok: false, value: 'lead-completion-stale', state: journal.state })
              return
            }
            if (event.type !== 'reserve' || !(failure instanceof LeadBudgetAdmissionRefused)) throw failure
            if (!running.exited) write(running, { type: 'reply', id, ok: false, value: 'lead-budget-admission', state: journal.state })
            return
          }
          this.options.committedBudgetEvent?.(event); break
        }
        case 'setManagementPhase':
          if (!['planning', 'waiting-for-user'].includes(args[0] as string) || !(args[1] === null || typeof args[1] === 'string')) throw error('protocol')
          await durable(journal.setManagementPhase(args[0] as 'planning' | 'waiting-for-user', args[1] as string | null)); break
        case 'invalidateResults': await durable(journal.invalidateResults()); break
        case 'offerCard': {
          const card = parseLeadCard(args[0])
          // Only the loop's proposal/result cards, never a human permission or budget decision.
          if (!['plan', 'result', 'waiting'].includes(card.type)) throw error('protocol')
          value = await durable(journal.offerCard(card, this.options.admitCardOffer)); break
        }
        case 'restoreResult': {
          if (typeof args[1] !== 'number' || !Number.isSafeInteger(args[1]) || args[1] < 1) throw error('protocol')
          await durable(journal.restoreResult(ipcText(args[0], 256), args[1])); break
        }
        case 'recoverUnsettledRequests': await durable(journal.recoverUnsettledRequests()); break
        case 'appendReply': {
          const ask = args.length === 3 || args.length === 4 && args[2] !== null ? parseLeadAsk(args[2]) : undefined
          // The work items the reply names: pointers for a surface to resolve, scanned like the words.
          const refs = args.length === 4 ? parseLeadMessageRefs(args[3]) : undefined
          if (refs && args[1] !== null) throw error('protocol')
          const said = ask && args[0] === '' ? '' : ipcText(args[0])
          // Protocol JSON the child could not read as its envelope is never shown: the words around it are. The warning
          // names the code only, never the content.
          const { text, dropped } = stripLeadOutput(said)
          if (dropped) { try { this.options.onWarning?.('lead-reply-envelope-dropped') } catch { /* A log never owns a reply. */ } }
          const proactive = args.length === 2 || args.length >= 3 && args[1] !== null ? parseLeadProactive(args[1]) : undefined
          // A goal that has ended takes no more words. A text the desk will not show, a secret or one the journal cannot
          // hold, is refused by name and does not break the child; the host scans whatever stays in the result again.
          if (['accepted', 'declined', 'stopped'].includes(journal.state.phase)) break
          try { parseLeadMessage({ version: 1, id: 'message-1', revision: 1, role: 'assistant', text, ...(proactive ? { proactive } : {}), ...(ask ? { ask } : {}), ...(refs ? { refs } : {}) }); await this.options.admitReply?.(text); if (proactive) await this.options.admitReply?.(JSON.stringify(proactive)); if (ask) await this.options.admitReply?.(JSON.stringify(ask)); if (refs) await this.options.admitReply?.(JSON.stringify(refs)) }
          catch {
            if (!running.exited) write(running, { type: 'reply', id, ok: false, value: 'lead-reply-refused', state: journal.state })
            return
          }
          // The person's Stop can land while the text is scanned. The journal then refuses it, which is the goal
          // ending, not a child that broke the protocol: it must not be killed as one, or cleanup meant for a
          // cancellation would run as a failure and reach work a cancellation leaves alone.
          if (['accepted', 'declined', 'stopped'].includes(journal.state.phase)) break
          try { this.options.onReplying?.() } catch { /* A presentation hook never owns a reply. */ }
          try { await durable(journal.appendModelReply(text, proactive, ask, refs)) }
          catch (failure) { if (!['accepted', 'declined', 'stopped'].includes(journal.state.phase)) throw failure }
          break
        }
        case 'resolveTool': value = await this.options.resolveTool(callFrom(args[0])); break
        case 'freezePlan': value = await this.options.freezePlan(parseLeadAcceptanceContract(args[0])); break
        case 'readEvidence': value = await this.options.readEvidence(ipcText(args[0], 256), call =>
          this.#reverse(running, { type: 'read', call })); break
        case 'recordContext': {
          // The child's words are parsed again here: provider-shaped, text blocks only to extend, and no reasoning.
          const input = ipcObject(args[0], ['epoch', 'base', 'extend', 'turns', 'usage'])
          const epoch = ipcEpoch(input.epoch), base = ipcEpoch(input.base)
          if (!Array.isArray(input.extend) || input.extend.length > 64 || input.extend.some(block => !block || typeof block !== 'object' || (block as { type?: unknown }).type !== 'text')) throw error('protocol')
          const extend = (parseLeadContextTurns([{ role: 'user', content: input.extend.length ? input.extend : [{ type: 'text', text: '-' }] }]).turns[0]!.content as MessagesText[]).slice(0, input.extend.length)
          const { turns } = parseLeadContextTurns(input.turns)
          if (turns.some(turn => turn.content.some(block => block.type === 'thinking' || block.type === 'redacted_thinking'))) throw error('protocol')
          const measured = input.usage && typeof input.usage === 'object' && Object.hasOwn(input.usage, 'bytes')
          const usage = input.usage === null ? null : ipcObject(input.usage, ['input', 'cacheRead', 'cacheWrite', ...(measured ? ['bytes'] : [])])
          const count = (value: unknown) => { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw error('protocol'); return value }
          await this.options.recordContext?.({ epoch, base, extend, turns, usage: usage ? { input: count(usage.input), cacheRead: count(usage.cacheRead), cacheWrite: count(usage.cacheWrite),
            ...(measured ? { bytes: count(usage.bytes) } : {}) } : null })
          break
        }
        case 'readContext': {
          // The reply frame also carries the journal state: the conversation gets what is left of it.
          const framing = Buffer.byteLength(JSON.stringify({ type: 'reply', id, ok: true, value: null, state: journal.state }))
          value = await this.options.readContext?.(ipcEpoch(args[0]), Math.max(0, LEAD_FRAME_BYTES - framing - 16_384)) ?? null
          break
        }
        case 'readMemoryStatus': {
          // The status is context, never a reason to stop: a memory store the host cannot read leaves the wake without it.
          const status = await Promise.resolve().then(() => this.options.readMemoryStatus?.()).catch(() => {
            try { this.options.onWarning?.('lead-memory-status-unavailable') } catch { /* A log never owns a reply. */ }
            return null
          })
          value = typeof status === 'string' && Buffer.byteLength(status) <= LEAD_MEMORY_LIMITS.statusBytes ? status : null
          break
        }
        // Asked before the desk wakes the Lead by itself. An answer that cannot be read keeps it asleep: the wake waits.
        case 'mayWake': value = await Promise.resolve().then(() => this.options.mayWake?.() ?? true).catch(() => false); break
        case 'compactContext': {
          const trigger = args[0]
          if (trigger !== 'due' && trigger !== 'overflow') throw error('protocol')
          value = await this.options.compactContext?.(trigger) ?? false
          break
        }
      }
      if (!running.exited) write(running, { type: 'reply', id, ok: true, value: value ?? null, state: journal.state })
    } catch (failure) {
      // Expected admission refusals come back as codes; every other failure breaks the protocol.
      const code = (failure as { wireCode?: unknown })?.wireCode
      const coded = operation === 'offerCard' && (code === 'lead-card-too-large' || code === 'lead-card-stale') ? code
        : operation === 'freezePlan' && (code === 'lead-plan-unseatable' || code === 'lead-plan-not-independent') ? code
        // A handle the desk does not hold is the model's mistake, told back to it, never a broken child.
        : operation === 'resolveTool' && code === 'lead-chat-unknown' ? code
        // A project the desk does not take this call to: its folder can go between the first look and the call itself.
        : resolving && isLeadProjectRefusal(code) ? code : null
      if (coded) {
        if (!running.exited) write(running, { type: 'reply', id, ok: false, value: coded, state: journal.state })
        return
      }
      // Treat malformed journal commands as a broken protocol, without returning
      // raw journal/provider errors or allowing a later message to overtake it.
      this.#protocolFailure(running, `rpc ${operation}`, failure)
    }
  }
  /** Logged by stage and code only. A log never owns the child's lifecycle. */
  #report(failure: LeadChildFailure): void {
    try { this.options.onFailure?.(failure) } catch { /* A log never owns the child. */ }
  }
  /** A failure the child caught. A diagnostic never owns the child: one that names no known stage or code is dropped
   * and logged as `lead-failure-invalid`, once per child, like any other repeat. */
  #childFailure(running: Running, stage: unknown, code: unknown): void {
    const valid = (LEAD_CHILD_FAILURE_STAGES as readonly unknown[]).includes(stage) && leadFailureCodeValid(code)
    const failure = valid ? { stage: `child ${stage as string}`, code: code as string, stopped: false } : { stage: 'child', code: 'lead-failure-invalid', stopped: false }
    const key = `${failure.stage}\u0000${failure.code}`
    if (running.failures.has(key)) return
    if (running.failures.size >= LEAD_CHILD_FAILURES_PER_RUN) {
      if (!running.suppressed) { running.suppressed = true; this.#report({ stage: 'child', code: 'lead-failures-suppressed', stopped: false }) }
      return
    }
    running.failures.add(key); this.#report(failure)
  }
  #protocolFailure(running: Running, stage: string, failure?: unknown): void {
    if (running.poisoned || running.exited) return
    // Said once, with the step that broke, so a child stopped this way is never a silent exit (#2085).
    if (!this.#stopping) this.#report({ stage, code: leadFailureCode(failure), stopped: true })
    // A child that speaks after the host began stopping it is being cancelled, not breaking the protocol. The exit
    // keeps the stop's own reason, because the host runs a different cleanup for a failure: one that does not spare
    // work a cancellation leaves alone.
    running.poisoned = true; if (!this.#stopping) running.reason = 'protocol-invalid'
    for (const pending of [...running.pending.values(), ...running.replies.values()]) pending.reject(error('protocol-invalid'))
    running.pending.clear(); running.replies.clear()
    this.#kill(running)
  }
  #kill(running: Running): void { running.providerAbort.abort(); if (!running.exited) { try { running.child.kill('SIGKILL') } catch { /* Exit remains the authority. */ } } }
  async #exit(running: Running): Promise<void> {
    if (running.exited) return
    running.exited = true; this.#activity(false); running.providerAbort.abort(); running.failReady(error('exited'))
    for (const pending of [...running.pending.values(), ...running.replies.values()]) pending.reject(error(running.reason))
    running.pending.clear(); running.replies.clear()
    // A rejected reverse dispatch must finish writing its uncertain result before
    // the host's recovery hook observes the journal.
    await Promise.allSettled([...running.journalWork])
    const policy = running.exitHold ? await running.exitHold.decided : 'ordinary'
    this.options.journal.setChildLive(false)
    try { await this.options.onExit?.(running.reason, policy) }
    finally { if (this.#running === running) this.#running = null; running.finish() }
  }
  async send(input: LeadMessagesRequest): Promise<LeadMessagesResult> {
    await this.ensure()
    const running = this.#running
    if (!running || running.exited || this.#stopping) throw error('stopping')
    const id = ++running.id
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<LeadMessagesResult>((resolve, reject) => {
        running.pending.set(id, { resolve: value => resolve(value as LeadMessagesResult), reject })
        timer = setTimeout(() => {
          running.reason = 'lead-send-deadline'
          // Use the same kill/exit path as a wedged or invalid child. Reverse
          // dispatches finish their uncertain records before recovery observes them.
          this.#kill(running)
        }, this.options.sendDeadlineMs?.() ?? LEAD_SEND_DEADLINE_MS)
        try { write(running, { type: 'request', id, input }) }
        catch { running.pending.delete(id); reject(error('request-invalid')) }
      })
    } finally { if (timer) clearTimeout(timer) }
  }

  ownershipWithdrawn(runId: string): void {
    const running = this.#running
    if (running && !running.exited && running.ready) { try { write(running, { type: 'ownership-withdrawn', runId: ipcText(runId, 256) }) } catch (failure) { this.#protocolFailure(running, 'ownership-withdrawn', failure) } }
  }
  /** Evidence reaches the desk with no run or card event (a check a person ran): the loop reads it again. */
  evidenceChanged(): void {
    const running = this.#running
    if (running && !running.exited && running.ready) { try { write(running, { type: 'evidence-changed' }) } catch (failure) { this.#protocolFailure(running, 'evidence-changed', failure) } }
  }
  /** Hold this exact child's exit cleanup while a one-shot ownership write is decided. */
  holdMentionExit(): { readonly done: Promise<void>; resolve(policy: 'ordinary' | 'one-shot'): void; authorizeStop(): void; requestStop(): void } | null {
    const running = this.#running
    if (!running || running.exited || running.exitHold || this.#stopping) return null
    let decide!: (policy: 'ordinary' | 'one-shot') => void
    const decided = new Promise<'ordinary' | 'one-shot'>(resolve => { decide = resolve })
    let resolved: 'ordinary' | 'one-shot' | null = null, authorized = false, requested = false
    const hold = { decided, resolve: (policy: 'ordinary' | 'one-shot') => {
      if (resolved) return
      resolved = policy
      if (policy === 'ordinary' && !running.exited && running.exitHold === hold) running.exitHold = null
      decide(policy)
    } }
    running.exitHold = hold
    return { done: running.done, resolve: hold.resolve,
      authorizeStop: () => {
        if (resolved !== 'one-shot' || requested) throw new Error('lead-one-shot-not-authorized')
        authorized = true
      },
      requestStop: () => {
        if (!authorized || requested || this.#running !== running || running.exited || running.poisoned || this.#stopping || running.exitHold !== hold) {
          throw new Error('lead-one-shot-child-changed')
        }
        requested = true
        running.reason = 'lead-request-cancelled'
        write(running, { type: 'shutdown' })
      } }
  }
  /** A fresh person Stop may release the current child's unresolved hold only after its own durable latch. */
  releaseMentionExitForPerson(guard: () => boolean): void {
    const running = this.#running
    if (!guard()) throw new Error('lead-person-stop-goal-changed')
    if (running && this.#running === running) running.exitHold?.resolve('ordinary')
  }
  stop(reason = 'stopped'): Promise<void> {
    if (this.#stopping) return this.#stopping
    this.#generation++; this.#startAbort?.abort(); this.#activity(false)
    const stop = async () => {
      const duration = this.options.shutdownMs ?? 1000
      const running = this.#running
      const operation = async () => {
        if (running) {
          if (!running.exited) {
            running.reason = reason
            try { write(running, { type: 'shutdown' }) } catch { this.#kill(running) }
          }
          // An exited pid can still own asynchronous host cleanup/recovery.
          await running.done
        }
        await this.#starting?.catch(() => {})
      }
      const killTimer = setTimeout(() => { if (running) this.#kill(running) }, duration)
      let rejectTimer: ReturnType<typeof setTimeout> | undefined
      const deadline = new Promise<never>((_resolve, reject) => {
        rejectTimer = setTimeout(() => reject(error('shutdown-timeout')), duration * 2)
      })
      try { await Promise.race([operation(), deadline]) }
      finally { clearTimeout(killTimer); if (rejectTimer) clearTimeout(rejectTimer) }
    }
    const work = Promise.resolve().then(stop)
    this.#stopping = work
    void work.finally(() => { if (this.#stopping === work) this.#stopping = null }).catch(() => {})
    return work
  }
}
