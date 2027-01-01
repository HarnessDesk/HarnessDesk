import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { CodexAppServer, CodexRpcError, type CodexAppServerOptions, type CodexProtocol, type ServerRequestResponder } from '@harnessdesk/codex'
import { ManagerError, managerEnvironment, withoutKeys, type ManagerCallResult, type ManagerControl, type ManagerFailure, type ManagerSession, type ManagerSessionOptions, type ManagerTurn, type ManagerUsage } from '@harnessdesk/protocol'

import { mapThrown, mapTurnError } from './mapping/errors.js'
import { keyedService } from './service.js'
import { VENDOR_SURFACES_OFF } from './vendor-surfaces.js'

/**
 * A Codex thread that can only talk and call the tools it was handed (`ManagerSession`).
 *
 * Held four ways, each of which stands on its own:
 *
 * 1. **Nothing to use.** The thread has no environment (`environments: []`), which is what Codex's shell, patches and
 *    file views run in, and its process is started with every built-in tool that has a switch turned off. The person's
 *    own tool servers and plugins are off for the thread, by name, from the configuration Codex reports. Plugins are
 *    off as a whole too: one installed for the account from elsewhere is in no configuration, and brings its tool
 *    server all the same. A tool server that starts here ends the session before anything can be asked of it.
 * 2. **Nothing it could do.** A read-only sandbox, with every step past it asked, read back from Codex's own answer
 *    before a word is sent. An answer that says otherwise, or does not say, opens nothing, and a later one ends the session.
 * 3. **Nobody says yes.** Every approval Codex asks for is refused.
 * 4. **Watched.** A command, a file change, a web search, a tool of somebody else's or a sub-agent ends the session at
 *    once, whether or not it did anything.
 *
 * One thing of the person's does reach it: what they wrote for Codex everywhere (`AGENTS.md` in Codex's own folder, or the
 * `AGENTS.override.md` beside it that Codex reads in its place), which
 * Codex has no switch for. An instruction file from anywhere else opens nothing.
 *
 * It has an app-server of its own, started without any key. The desk's shared one serves the person's conversations, with their tools, and its
 * rests and restarts are theirs.
 */

/**
 * Process-wide switches, from Codex's configuration reference. A build that does not know one ignores it.
 *
 * `code_mode_host` is left as it is: newer models call the tools they were handed through it, and without it the desk's own are out of reach.
 */
export const MANAGER_OVERRIDES: readonly string[] = Object.freeze([
  'web_search="disabled"',
  'project_doc_max_bytes=0',
  'skills.include_instructions=false',
  'agents.enabled=false',
  ...['apps', 'browser_use', 'code_mode', 'computer_use', 'goals', 'hooks', 'image_generation', 'js_repl', 'memories', 'multi_agent', 'plugins', 'remote_plugin', 'shell_snapshot', 'shell_tool',
    'skill_mcp_dependency_install', 'sleep_tool', 'tool_suggest', 'view_image']
    .map(feature => `features.${feature}=false`),
])

export const MANAGER_CONTROL: ManagerControl = Object.freeze({
  how: 'No shell, files, web or tool servers; a read-only sandbox under it, and every other step refused. It reads your own AGENTS.md',
})

/** Codex reserves some namespaces for its own tools; the desk's prefix can meet none of them (`NAMESPACE_PREFIX`). */
const NAMESPACE = 'hd_desk'

/** What a thread may show without having done anything outside the tools it was handed. A wait touches nothing, so a build without its switch may still wait. */
const HARMLESS: ReadonlySet<string> = new Set(['userMessage', 'agentMessage', 'reasoning', 'plan', 'contextCompaction', 'sleep'])

/** The approvals that mean Codex reached for something this thread must not have. */
const REACHED: Readonly<Record<string, string>> = Object.freeze({
  'item/commandExecution/requestApproval': 'commandExecution',
  'item/fileChange/requestApproval': 'fileChange',
  'item/permissions/requestApproval': 'permissions',
  execCommandApproval: 'commandExecution',
  applyPatchApproval: 'fileChange',
})

const failureOf = (code: ReturnType<typeof mapThrown>['code']): ManagerFailure =>
  code === 'credits' ? 'limit' : code === 'auth' ? 'signed-out' : code === 'rateLimit' || code === 'network' ? 'busy' : 'failed'

const thrown = (error: unknown): ManagerError => {
  if (error instanceof ManagerError) return error
  const mapped = mapThrown(error)
  return new ManagerError(failureOf(mapped.code), mapped.message)
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Every entry of a configured table, kept whole and switched off: Codex merges tables, so an entry left out stays on. */
const switchedOff = (table: unknown): Record<string, unknown> =>
  !isRecord(table) ? {} : Object.fromEntries(Object.entries(table).filter(([, entry]) => isRecord(entry))
    .map(([name, entry]) => [name, { ...withoutNulls(entry as Record<string, unknown>), enabled: false }]))
const withoutNulls = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null).map(([key, item]) => [key, isRecord(item) ? withoutNulls(item) : item]))

/** What Codex says holds the thread, against what was asked for. Null when it is all there; else the first part that is not. */
const unheld = ({ sandbox, approvalPolicy, approvalsReviewer }: { readonly sandbox: unknown; readonly approvalPolicy: unknown; readonly approvalsReviewer: unknown }): string | null =>
  !isRecord(sandbox) || sandbox['type'] !== 'readOnly' ? 'sandbox' : sandbox['networkAccess'] !== false ? 'network'
    : approvalPolicy !== 'untrusted' ? 'approvals' : approvalsReviewer !== 'user' ? 'reviewer' : null

/** Variables of Codex's own that say where its sign-in is, or how to reach it. */
const SIGN_IN = ['CODEX_HOME', 'CODEX_CA_CERTIFICATE']

interface OpenTurn {
  /** Codex's name for it, from the first thing Codex says of it. */
  id: string | null
  readonly calls: AbortController
  /** What it has said since it last used a tool. Words before a tool call are on the way, not the answer. */
  closing: string[]
  last: string
  resolve(turn: ManagerTurn): void
  reject(error: ManagerError): void
}

export class CodexManager implements ManagerSession {
  readonly #server: CodexAppServer
  readonly #options: ManagerSessionOptions
  readonly #tools: ReadonlySet<string>
  readonly #enders = new Set<() => void>()
  #thread: string | null = null
  /** See `keyedService`. */
  #service: string | null = null
  #model: string | null = null
  #ended: ManagerError | null = null
  #turn: OpenTurn | null = null
  /** Turns that are over: what Codex still says of one is not this one's. */
  readonly #past = new Set<string>()
  #usage: ManagerUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }
  #stopped: Promise<void> | null = null

  private constructor(server: CodexAppServer, options: ManagerSessionOptions) {
    this.#server = server
    this.#options = options
    this.#tools = new Set(options.tools.map(tool => tool.name))
    server.onNotification(notification => this.#see(notification as unknown as { method: string; params?: unknown }))
    server.onServerRequest((request, responder) => this.#asked(request as unknown as { method: string; params?: unknown }, responder))
    server.onStateChange(state => {
      if (state.type === 'ready' || state.type === 'starting' || this.#thread === null) return
      this.#end(new ManagerError('failed', 'The agent stopped.'))
    })
  }

  static async open(server: Omit<CodexAppServerOptions, 'configOverrides' | 'maxRestarts'> & { readonly configOverrides?: readonly string[] },
    options: ManagerSessionOptions, account: () => Promise<unknown> = async () => null): Promise<CodexManager> {
    // A restart would come back without the thread, so there is none: the desk opens a new session instead.
    const base = server.baseEnv ?? (() => process.env), env = withoutKeys(server.env ?? {}, ['OPENAI_', 'CODEX_'], SIGN_IN) as NonNullable<CodexAppServerOptions['env']>, logger = server.logger
    const child = new CodexAppServer({ ...server, maxRestarts: 0, configOverrides: [...(server.configOverrides ?? []), ...MANAGER_OVERRIDES], baseEnv: () => managerEnvironment(base(), SIGN_IN), env,
      // What went wrong, never with what: a line of the agent's own can hold an account or the conversation.
      ...(logger ? { logger: { ...(logger.warn ? { warn: (text: string) => logger.warn!(text) } : {}), ...(logger.error ? { error: (text: string) => logger.error!(text) } : {}) } } : {}) })
    const manager = new CodexManager(child, options)
    try { await manager.#open(server.codexHome ?? env['CODEX_HOME'] ?? base()['CODEX_HOME'] ?? resolve(homedir(), '.codex'), account); return manager }
    catch (error) {
      const failure = thrown(error)
      manager.#end(failure)
      await manager.close()
      throw failure
    }
  }

  async #open(home: string, account: () => Promise<unknown>): Promise<void> {
    const { cwd, instructions, tools, model } = this.#options
    await this.#server.start()
    if (this.#options.sameAccount) {
      const [chats, own] = await Promise.all([account(), this.#server.request('account/read', {})])
      if (chats === null || !isDeepStrictEqual(chats, own.account)) throw new ManagerError('not-held', 'The agent’s conversations are on another account.', 'account')
    }
    const { config } = await this.#server.request('config/read', { cwd })
    const tables = config as unknown as Record<string, unknown>
    const params: CodexProtocol.v2.ThreadStartParams = {
      cwd,
      ephemeral: true,
      environments: [],
      sandbox: 'read-only',
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user',
      developerInstructions: instructions,
      ...(model ? { model } : {}),
      config: { ...VENDOR_SURFACES_OFF, mcp_servers: switchedOff(tables['mcp_servers']), plugins: switchedOff(tables['plugins']) } as CodexProtocol.v2.ThreadStartParams['config'],
      ...(tools.length ? { dynamicTools: [{ type: 'namespace' as const, name: NAMESPACE, description: 'What the desk can do for the person.',
        tools: tools.map(tool => ({ type: 'function' as const, name: tool.name, description: tool.description,
          inputSchema: tool.inputSchema as CodexProtocol.v2.DynamicToolFunctionSpec['inputSchema'] })) }] } : {}),
    }
    const started = await this.#server.request('thread/start', params)
    const missing = unheld(started) ?? (await this.#instructed(started.instructionSources, home) ? null : 'instructions')
    if (missing) throw new ManagerError('not-held', 'The agent did not confirm the limits it was given.', missing)
    this.#thread = started.thread.id
    this.#model = started.model || null
    this.#service = keyedService(config, started.modelProvider)
  }

  /** Whether the only instructions it loaded are the person's own for Codex, which its folder holds. Codex names that folder by its real path. */
  async #instructed(sources: unknown, home: string): Promise<boolean> {
    if (!Array.isArray(sources)) return false
    const folders = [resolve(home), await realpath(home).catch(() => resolve(home))]
    return sources.every(path => folders.some(folder => path === join(folder, 'AGENTS.md') || path === join(folder, 'AGENTS.override.md')))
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
    if (this.#turn) throw new ManagerError('failed', 'The agent is still answering.')
    if (signal.aborted) throw new ManagerError('stopped', 'Stopped before it was sent.')
    const answered = new Promise<ManagerTurn>((resolve, reject) => {
      this.#turn = { id: null, calls: new AbortController(), closing: [], last: '', resolve, reject }
    })
    // Answered through `answered` alone; a rejection nobody is waiting on yet is still handled.
    answered.catch(() => {})
    const stop = () => this.#end(new ManagerError('stopped', 'Stopped.'))
    let mixed = null as ManagerError | null
    signal.addEventListener('abort', stop, { once: true })
    try {
      // Codex may tell the whole turn before it answers this request, so the turn is open first.
      const open = this.#turn as unknown as OpenTurn
      await this.#server.request('turn/start', { threadId: this.#thread!, input: [{ type: 'text', text, text_elements: [] }],
        ...(this.#options.effort ? { effort: this.#options.effort as CodexProtocol.v2.TurnStartParams['effort'] } : {}) })
        .then(({ turn: { id } }) => {
          // What was heard since is of the turn Codex says this one is, or nobody knows whose it was: also when it has
          // ended already, and its answer is then not given to anybody.
          const other = open.id !== null && open.id !== id ? new ManagerError('failed', 'The agent answered something else.') : null
          if (this.#turn !== open) this.#past.add(id)
          if (other) { this.#end(other); mixed = other }
          open.id = id
        }, (error: unknown) => {
          // A refused start began no turn, and the thread stands; a lost one leaves nobody knowing what it is doing. What
          // was answered all the same is some other turn's.
          const failure = this.#ended ?? thrown(error)
          if (this.#turn !== open) { this.#end(failure); mixed = failure }
          else if (error instanceof CodexRpcError) this.#settle(failure)
          else this.#end(failure)
        })
      if (mixed) throw mixed
      return await answered
    } finally { signal.removeEventListener('abort', stop) }
  }

  close(): Promise<void> {
    this.#end(new ManagerError('stopped', 'Closed.'))
    return this.#stopped!
  }

  #settle(outcome: ManagerTurn | ManagerError): void {
    const turn = this.#turn
    if (!turn) return
    this.#turn = null
    if (turn.id) this.#past.add(turn.id)
    turn.calls.abort()
    if (outcome instanceof ManagerError) turn.reject(outcome)
    else turn.resolve(outcome)
  }

  #end(error: ManagerError): void {
    if (this.#ended) return
    this.#ended = error
    // The process goes with the session, and with it anything it might have started.
    this.#stopped = this.#server.stop().catch(() => {}).then(() => { for (const listener of this.#enders) listener() })
    this.#settle(error)
  }

  #breach(what: string): void {
    this.#end(new ManagerError('breach', 'The agent tried to do something outside its tools.', what))
  }

  /** The turn in hand, when what Codex said is of it: it may still have something to say of an earlier one, or of another thread. */
  #current(thread: unknown, id: unknown): OpenTurn | null {
    const turn = this.#turn
    if (!turn || thread !== this.#thread || typeof id !== 'string' || this.#past.has(id)) return null
    turn.id ??= id
    return turn.id === id ? turn : null
  }

  #ours(call: { readonly namespace: string | null; readonly tool: string }): boolean {
    return call.namespace === NAMESPACE && this.#tools.has(call.tool)
  }

  #see(notification: { readonly method: string; readonly params?: unknown }): void {
    if (this.#ended) return
    this.#options.onActivity?.()
    const params = isRecord(notification.params) ? notification.params : {}
    switch (notification.method) {
      case 'thread/started': {
        const thread = params['thread']
        // Codex may announce this thread before it answers the request that started it.
        if (isRecord(thread) && thread['parentThreadId']) this.#breach('subagent')
        return
      }
      case 'mcpServer/startupStatus/updated': {
        if (params['status'] === 'starting' || params['status'] === 'ready') this.#end(new ManagerError('not-held', 'A tool server started in the agent, so it was not held to its own tools.', 'toolServer'))
        return
      }
      case 'thread/settings/updated': {
        const settings = isRecord(params['threadSettings']) ? params['threadSettings'] : {}
        const { environments, sandboxPolicy, approvalPolicy, approvalsReviewer } = settings
        // None is an empty list. Null is Codex not saying, which holds nothing.
        const loose = !Array.isArray(environments) || environments.length > 0 ? 'environment' : unheld({ sandbox: sandboxPolicy, approvalPolicy, approvalsReviewer })
        if (loose) this.#breach(loose)
        return
      }
      case 'hook/started': { this.#breach('hook'); return }
      case 'item/started': case 'item/completed': {
        const item = params['item'] as CodexProtocol.v2.ThreadItem | undefined
        if (!item) return
        if (item.type === 'dynamicToolCall') {
          if (!this.#ours(item)) this.#breach(item.type)
          else if (notification.method === 'item/started') { const turn = this.#current(params['threadId'], params['turnId']); if (turn) turn.closing = [] }
          return
        }
        if (!HARMLESS.has(item.type)) { this.#breach(item.type); return }
        const turn = this.#current(params['threadId'], params['turnId'])
        if (item.type !== 'agentMessage' || notification.method !== 'item/completed' || !turn || !item.text.trim()) return
        turn.last = item.text
        if (item.phase !== 'commentary') turn.closing.push(item.text)
        return
      }
      case 'thread/tokenUsage/updated': {
        if (params['threadId'] !== this.#thread) return
        const { total } = (params as unknown as CodexProtocol.v2.ThreadTokenUsageUpdatedNotification).tokenUsage
        this.#usage = { inputTokens: Math.max(0, total.inputTokens - total.cachedInputTokens), cachedInputTokens: total.cachedInputTokens, outputTokens: total.outputTokens }
        return
      }
      case 'turn/completed': {
        const { id, status, error } = params['turn'] as CodexProtocol.v2.Turn, turn = this.#current(params['threadId'], id)
        if (!turn) return
        if (status === 'completed') { this.#settle({ text: turn.closing.join('\n\n') || turn.last }); return }
        if (status === 'interrupted' || !error) { this.#settle(new ManagerError(status === 'interrupted' ? 'stopped' : 'failed', 'The agent stopped before it answered.')); return }
        const mapped = mapTurnError(error, false, this.#service)
        this.#settle(new ManagerError(error.codexErrorInfo === 'contextWindowExceeded' ? 'too-long' : failureOf(mapped.code), mapped.message))
      }
    }
  }

  #asked(request: { readonly method: string; readonly params?: unknown }, responder: ServerRequestResponder): void {
    this.#options.onActivity?.()
    if (request.method === 'item/tool/call') { void this.#call(request.params as CodexProtocol.v2.DynamicToolCallParams, responder); return }
    responder.fail(-32601, 'Not available here. Use the tools you were given, or answer the person.')
    const reached = Object.hasOwn(REACHED, request.method) ? REACHED[request.method]! : null
    if (reached) this.#breach(reached)
  }

  async #call(params: CodexProtocol.v2.DynamicToolCallParams, responder: ServerRequestResponder): Promise<void> {
    const turn = this.#current(params.threadId, params.turnId)
    const answer = (result: ManagerCallResult) => responder.respond({ contentItems: [{ type: 'inputText', text: result.text }], success: result.ok })
    if (!turn || !this.#ours(params)) { answer({ ok: false, text: 'There is no such tool here.' }); return }
    const result = await this.#options.call({ id: params.callId, tool: params.tool, input: params.arguments }, turn.calls.signal)
      .catch((): ManagerCallResult => ({ ok: false, text: 'The desk could not run this.' }))
    if (this.#turn === turn) answer(result)
  }
}
