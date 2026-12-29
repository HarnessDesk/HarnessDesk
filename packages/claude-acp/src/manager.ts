import { query, type Options, type Query, type SDKMessage, type SDKRateLimitInfo, type SDKResultMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { RequestError } from '@agentclientprotocol/sdk/unstable'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { ManagerError, managerEnvironment, type ManagerCallResult, type ManagerFailure, type ManagerSession, type ManagerSessionOptions, type ManagerTurn, type ManagerUsage } from '@harnessdesk/protocol'

import { MANAGER_ACTIVITY, MANAGER_BEGIN, MANAGER_CALL, MANAGER_FAILED } from './manager-wire.js'

/**
 * A Claude Code conversation that can only talk and call the tools it was handed (`ManagerSession`).
 *
 * Held four ways, each of which stands on its own:
 *
 * 1. **Nothing to use.** Every built-in tool is off, and the only tool server is the one in this process that carries the
 *    desk's tools. No settings file is read, so the person's own servers, plugins, skills, hooks, instructions and saved
 *    permissions are not there, nor their memory or the connectors of their account.
 * 2. **Nothing it could do.** Every call is judged by name before it runs: the desk's tools pass, anything else is
 *    refused.
 * 3. **Read back.** Its tool servers are asked for as it opens and again before each turn, and every list Claude Code sends of
 *    what is there is read. A tool, a server, a skill or a plugin that is not the desk's ends the conversation before
 *    the model has answered, and so does a first answer with no list before it.
 * 4. **Watched.** Reaching for anything else ends the conversation at once, whether or not it did anything.
 *
 * What it is sent is delivered as written: a path or a command in it is only text (`client_composed`), which is why an
 * older Claude Code that does not know the mark is not offered at all.
 */

/** The first Claude Code this has been read against: it delivers a composed message without opening the files it names. */
export const MANAGER_MIN_CLAUDE_CODE = '2.1.334'

const SERVER = 'hd_desk'
const PREFIX = `mcp__${SERVER}__`
/** How long the agent may take to connect to the desk's tools, every question about it included. */
const CONNECT_MS = 20_000
/** What an answer may be made of without anything having been done. */
const SAID: ReadonlySet<string> = new Set(['text', 'thinking', 'redacted_thinking'])
/** A call waits for the desk, and the desk may be waiting for the person. */
const CALL_MS = 24 * 60 * 60_000

/** Variables of Claude Code's own that say where its sign-in is. No key and no other setting of the person's shell comes with them. */
const SIGN_IN = ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN']

/** Claude Code's own switches for what no option of the SDK turns off. */
const HELD_ENV = Object.freeze({
  ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  // The desk's tools are all in view, and a long answer comes whole: there is no file tool to read the rest with.
  ENABLE_TOOL_SEARCH: 'false',
  ENABLE_MCP_LARGE_OUTPUT_FILES: 'false',
  MCP_TOOL_TIMEOUT: String(CALL_MS),
})

const SIGNED_OUT: ReadonlySet<string> = new Set(['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'verification_required', 'cloud_credential_error'])
const SPENT = /\b(?:hit|reached|used up|out of)\b[^.\n]{0,60}\b(?:limit|usage|credits?)\b|usage limit|limit reached|credit balance/i
const TOO_LONG = /prompt is too long|context (?:window|length|limit)|exceeds? the (?:maximum|context)/i
const SENTENCE: Readonly<Record<ManagerFailure, string>> = Object.freeze({
  limit: 'The agent reached its usage limit.', 'signed-out': 'The agent is not signed in.', busy: 'The agent’s service is busy.',
  'too-long': 'The conversation no longer fits the model.', breach: 'The agent tried to do something outside its tools.',
  'not-held': 'The agent did not confirm the limits it was given.', stopped: 'Stopped.', failed: 'The agent could not finish its answer.',
})
const failed = (failure: ManagerFailure, what: string | null = null): ManagerError => new ManagerError(failure, SENTENCE[failure], what)

/** Its own words are read for what went wrong, and never passed on. */
export const managerFailureOf = (kind: string | null, words: string, limit: SDKRateLimitInfo | null): ManagerFailure => {
  if (TOO_LONG.test(words)) return 'too-long'
  if (kind !== null && SIGNED_OUT.has(kind)) return 'signed-out'
  if (kind === 'billing_error' || limit?.status === 'rejected' && !limit.isUsingOverage || SPENT.test(words)) return 'limit'
  if (kind === 'rate_limit' || kind === 'overloaded' || kind === 'server_error') return 'busy'
  return /not logged in|\/login\b|invalid api key/i.test(words) ? 'signed-out' : 'failed'
}

interface OpenTurn {
  readonly calls: AbortController
  /** What it has said since it last used a tool. Words before a tool call are on the way, not the answer. */
  closing: string[]
  /** The failure its last message carried; an answer after it clears it. */
  error: { readonly kind: string; readonly words: string } | null
  resolve(turn: ManagerTurn): void
  reject(error: ManagerError): void
}

export class ClaudeManager implements ManagerSession {
  readonly #options: ManagerSessionOptions
  readonly #tools: ReadonlySet<string>
  readonly #query: Query
  readonly #stop = new AbortController()
  readonly #outbox: SDKUserMessage[] = []
  #wake: () => void = () => {}
  #model: string | null = null
  #ended: ManagerError | null = null
  #turn: OpenTurn | null = null
  #limit: SDKRateLimitInfo | null = null
  #usage: ManagerUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }
  #calls = 0
  /** Claude Code has said that only the desk's tools are there. A later list that says otherwise ends the conversation. */
  #held = false

  private constructor(options: ManagerSessionOptions, env: NodeJS.ProcessEnv) {
    this.#options = options
    this.#tools = new Set(options.tools.map(tool => tool.name))
    const executable = env['CLAUDE_CODE_EXECUTABLE']
    this.#query = query({ prompt: this.#sent(), options: {
      ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
      cwd: options.cwd,
      env: { ...managerEnvironment(env, SIGN_IN), ...HELD_ENV },
      systemPrompt: options.instructions,
      ...(options.model ? { model: options.model } : {}),
      tools: [],
      skills: [],
      settingSources: [],
      settings: { disableAllHooks: true, disableBundledSkills: true, autoMemoryEnabled: false, disableClaudeAiConnectors: true },
      strictMcpConfig: true,
      // One that is only asked something has no tool server at all.
      mcpServers: (options.tools.length ? { [SERVER]: { type: 'sdk', name: SERVER, timeout: CALL_MS, alwaysLoad: true, instance: this.#server() } } : {}) as unknown as Options['mcpServers'] & object,
      permissionMode: 'default',
      canUseTool: async (name, input) => this.#ours(name) ? { behavior: 'allow', updatedInput: input } : this.#refuse(name),
      hooks: { PreToolUse: [{ hooks: [async input => {
        const name = 'tool_name' in input ? input.tool_name : ''
        if (this.#ours(name)) return {}
        this.#refuse(name)
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Not available here.' } }
      }] }] },
      persistSession: false,
      // Its thinking arrives in pieces, which is how a caller tells thinking from hanging.
      includePartialMessages: true,
      abortController: this.#stop,
    } })
    void this.#read()
  }

  /** `env` is what Claude Code is started with. */
  static async open(options: ManagerSessionOptions, env: NodeJS.ProcessEnv = process.env): Promise<ClaudeManager> {
    const manager = new ClaudeManager(options, env)
    try {
      const { models } = await manager.#query.initializationResult()
      // It connects to the desk's tools by itself, after it says it is ready: a question asked before that would find none.
      for (const until = Date.now() + CONNECT_MS; ;) {
        const left = until - Date.now()
        if (left <= 0) throw failed('failed', 'tools')
        const own = await manager.#connected(left)
        if (own === 'connected') break
        if (own !== null && own !== 'pending') throw failed('failed', 'tools')
        await new Promise(resolve => setTimeout(resolve, 100))
        if (manager.#ended) throw manager.#ended
      }
      // The default has a row of its own, and the model behind it another: that one has the name people know.
      const row = models.find(model => model.value === (options.model ?? 'default'))
      manager.#model = (row?.resolvedModel ? models.find(model => model.value !== 'default' && model.resolvedModel === row.resolvedModel) : undefined)?.value ?? row?.value ?? options.model ?? null
      if (manager.#ended) throw manager.#ended
      return manager
    } catch (error) {
      const failure = manager.#ended ?? (error instanceof ManagerError ? error : failed(managerFailureOf(null, String(error), null)))
      manager.#end(failure)
      throw failure
    }
  }

  get model(): string | null { return this.#model }
  get ended(): ManagerError | null { return this.#ended }
  usage(): ManagerUsage { return this.#usage }

  async turn(text: string, signal: AbortSignal): Promise<ManagerTurn> {
    if (this.#ended) throw this.#ended
    if (this.#turn) throw failed('failed')
    if (signal.aborted) throw failed('stopped')
    const answered = new Promise<ManagerTurn>((resolve, reject) => { this.#turn = { calls: new AbortController(), closing: [], error: null, resolve, reject } })
    const stop = () => this.#end(failed('stopped'))
    signal.addEventListener('abort', stop, { once: true })
    answered.catch(() => {})
    void this.#connected(CONNECT_MS).then(async own => {
      if (own !== 'connected') throw failed('failed', 'tools')
      // That look can take a while, and whoever was at the desk may have left meanwhile.
      if (await this.#options.mayBegin?.() === false) throw failed('stopped', 'away')
      if (this.#ended) return
      this.#outbox.push({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null, client_composed: true })
      this.#wake()
    }).catch((error: unknown) => this.#end(error instanceof ManagerError ? error : failed(managerFailureOf(null, String(error), this.#limit))))
    try { return await answered } finally { signal.removeEventListener('abort', stop) }
  }

  async close(): Promise<void> { this.#end(failed('stopped')) }

  /** How the agent's connection to the desk's tools stands, null when it names none; with none to hand over there is nothing to wait for. Any other tool server means it is not held; no answer in time means it is not there. */
  async #connected(ms: number): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(failed('failed', 'tools')), Math.max(0, ms)) })
    try {
      const servers = await Promise.race([this.#query.mcpServerStatus(), late])
      if (servers.some(server => server.name !== SERVER && server.status !== 'disabled')) throw failed('not-held', 'toolServer')
      return this.#tools.size === 0 ? 'connected' : servers.find(server => server.name === SERVER)?.status ?? null
    } finally { clearTimeout(timer) }
  }

  /** Stays open between turns: the agent's tools are answered over the same pipe. */
  async *#sent(): AsyncGenerator<SDKUserMessage> {
    while (!this.#ended) {
      const next = this.#outbox.shift()
      if (next) yield next
      else await new Promise<void>(resolve => { this.#wake = resolve })
    }
  }

  /** The desk's tools as a tool server in this process. Their schemas are the desk's own, passed on as they are. */
  #server(): Server {
    const server = new Server({ name: SERVER, version: '1' }, { capabilities: { tools: {} } })
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: this.#options.tools.map(({ name, description, inputSchema }) =>
      ({ name, description, inputSchema: inputSchema as { type: 'object' }, _meta: { 'anthropic/alwaysLoad': true, 'anthropic/maxResultSizeChars': 500_000 } })) }))
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      const { ok, text } = await this.#call(params.name, params.arguments ?? {})
      return { content: [{ type: 'text' as const, text }], ...(ok ? {} : { isError: true }) }
    })
    return server
  }

  async #call(tool: string, input: unknown): Promise<ManagerCallResult> {
    const turn = this.#turn
    if (!turn || !this.#held || !this.#tools.has(tool)) return { ok: false, text: 'There is no such tool here.' }
    this.#options.onActivity?.()
    return this.#options.call({ id: `call-${++this.#calls}`, tool, input }, turn.calls.signal).catch(() => ({ ok: false, text: 'The desk could not run this.' }))
  }

  #ours(name: string): boolean { return name.startsWith(PREFIX) && this.#tools.has(name.slice(PREFIX.length)) }
  #refuse(name: string): { behavior: 'deny'; message: string } {
    this.#breach(name)
    return { behavior: 'deny', message: 'Not available here.' }
  }
  #breach(what: string): void { this.#end(failed('breach', what.slice(0, 80) || 'tool')) }

  #settle(outcome: ManagerTurn | ManagerError): void {
    const turn = this.#turn
    if (!turn) return
    this.#turn = null
    turn.calls.abort()
    if (outcome instanceof ManagerError) turn.reject(outcome)
    else turn.resolve(outcome)
  }
  #end(error: ManagerError): void {
    if (this.#ended) return
    this.#ended = error
    this.#settle(error)
    this.#wake()
    this.#stop.abort()
    this.#query.close()
  }

  async #read(): Promise<void> {
    try {
      for await (const message of this.#query) {
        if (this.#ended) return
        this.#options.onActivity?.()
        this.#see(message)
      }
      this.#end(failed('failed'))
    } catch (error) { this.#end(failed(managerFailureOf(null, String(error), this.#limit))) }
  }

  #see(message: SDKMessage): void {
    if (message.type === 'system' && message.subtype === 'init') {
      const unheld = message.tools.some(tool => !this.#ours(tool)) ? 'tools'
        : message.mcp_servers.some(server => server.name !== SERVER && server.status !== 'disabled') ? 'toolServer'
          : message.plugins.length ? 'plugins' : message.skills.length ? 'skills' : message.permissionMode !== 'default' ? 'permissions'
            // The sign-in was chosen, never a key: one that still found its way in would be billed.
            : message.apiKeySource === 'ANTHROPIC_API_KEY' || message.apiKeySource === 'apiKeyHelper' ? 'key' : null
      if (unheld) this.#end(failed('not-held', unheld))
      // Without the desk's tools it could only guess what the desk holds. Nothing is wrong with the agent: another try may have them.
      else if ([...this.#tools].some(tool => !message.tools.includes(`${PREFIX}${tool}`))) this.#end(failed('failed', 'tools'))
      else this.#held = true
    } else if (message.type === 'rate_limit_event') this.#limit = message.rate_limit_info
    else if (message.type === 'assistant') {
      if (message.parent_tool_use_id) { this.#breach('subagent'); return }
      const turn = this.#turn, blocks = message.message.content
      if (turn && !this.#held && !message.error) { this.#end(failed('not-held', 'unread')); return }
      if (message.error) {
        if (turn) turn.error = { kind: message.error, words: blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n') }
        return
      }
      if (turn) turn.error = null
      for (const block of blocks) {
        if (block.type === 'tool_use') {
          if (!this.#ours(block.name)) { this.#breach(block.name); return }
          if (turn) turn.closing = []
        } else if (!SAID.has(block.type)) { this.#breach(block.type); return }
        else if (block.type === 'text' && block.text.trim()) turn?.closing.push(block.text)
      }
    } else if (message.type === 'result') this.#finished(message)
  }

  #finished(message: SDKResultMessage): void {
    const read = Object.values(message.modelUsage)
    const sum = (count: (usage: (typeof read)[number]) => number) => read.reduce((total, usage) => total + count(usage), 0)
    this.#usage = { inputTokens: sum(usage => usage.inputTokens + usage.cacheCreationInputTokens), cachedInputTokens: sum(usage => usage.cacheReadInputTokens), outputTokens: sum(usage => usage.outputTokens) }
    const turn = this.#turn
    if (!turn) return
    const said = message.subtype === 'success' ? message.result : message.errors.join('\n')
    if (!turn.error && !message.is_error && message.subtype === 'success' && !this.#held) { this.#end(failed('not-held', 'unread')); return }
    if (turn.error || message.is_error || message.subtype !== 'success') this.#settle(failed(managerFailureOf(turn.error?.kind ?? null, `${turn.error?.words ?? ''}\n${said}`, this.#limit)))
    else this.#settle({ text: turn.closing.join('\n\n') || said })
  }
}

/** What a request handler can say back to the client. */
interface ManagerClient {
  request(method: string, params: unknown): Promise<unknown>
  notify(method: string, params: unknown): Promise<void>
}

/** The one manager this process may hold, as ACP requests. The process is ended to end it. */
export class ManagerDoor {
  #manager: Promise<ClaudeManager> | null = null
  constructor(private readonly env: () => NodeJS.ProcessEnv) {}

  async open(params: Record<string, unknown>, client: ManagerClient): Promise<Record<string, unknown>> {
    if (this.#manager) throw RequestError.invalidParams('This process already holds one.')
    const { instructions, tools, cwd, model } = params as unknown as ManagerSessionOptions
    this.#manager = ClaudeManager.open({ instructions, tools, cwd, ...(model ? { model } : {}),
      onActivity: () => { void client.notify(MANAGER_ACTIVITY, {}).catch(() => {}) },
      call: call => client.request(MANAGER_CALL, call) as Promise<ManagerCallResult>,
      // No answer is not a yes.
      mayBegin: () => client.request(MANAGER_BEGIN, {}).then(answer => (answer as { readonly ok?: unknown } | null)?.ok === true, () => false),
    }, this.env())
    return { model: (await this.#told(this.#manager)).model }
  }
  async turn(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.#manager) throw RequestError.invalidParams('Nothing is open.')
    const manager = await this.#told(this.#manager)
    const { text } = await this.#told(manager.turn(String(params['text'] ?? ''), new AbortController().signal))
    return { text, usage: manager.usage() }
  }
  async close(): Promise<void> { await this.#manager?.then(manager => manager.close(), () => {}) }

  async #told<T>(work: Promise<T>): Promise<T> {
    try { return await work } catch (error) {
      const { failure, what, message } = error instanceof ManagerError ? error : failed('failed')
      throw new RequestError(MANAGER_FAILED, message, { manager: { failure, what } })
    }
  }
}
