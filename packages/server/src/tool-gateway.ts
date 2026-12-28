import { createServer, type Server, type Socket } from 'node:net'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'

import {
  runtimeId,
  sessionId,
  type CapabilityRegistry,
  type ScopeQuery,
  type ToolContribution,
  type ToolResult,
  type TurnId,
} from '@harnessdesk/protocol'

/**
 * The tool gateway: plugin tools for out-of-process projections.
 *
 * One unix socket in the state directory, NDJSON JSON-RPC, three verbs.
 * Filesystem permissions are the auth — the socket is chmod 0600 in a
 * directory the user owns — so projections like the MCP bridge need neither
 * the wire token nor the window's transport. Resolution is by NAME against
 * the registry as it is now, the rule the Codex dynamic-tool bug taught.
 */

export interface ToolGatewayBackend {
  /**
   * `caller` is the same correlation token `tools/invoke` and `server/info`
   * already carry — absent for an old bridge shape. Phase 12's own use: a
   * Seat with approved external MCP servers is listed only for its own
   * caller, never for every bridge this socket ever answers.
   */
  steerGit?(caller: string | undefined, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
  listTools(caller?: string): readonly ToolContribution[]
  /**
   * `caller` is the correlation token from the invoking bridge's
   * environment, when it has one — the backend resolves it to the session
   * that spawned the bridge, which is how an MCP tool call gets a scope.
   * `signal` is the bridge's call: aborted when the bridge cancels it or its
   * socket closes, so a question it is waiting on is withdrawn. `waiting`
   * tells the bridge when a card of the person's for this call opens and
   * closes, so its clock stands still only while one is open.
   */
  invokeByName(
    namespace: string,
    name: string,
    args: unknown,
    caller?: string,
    owner?: string,
    signal?: AbortSignal,
    waiting?: (open: boolean) => void,
  ): Promise<ToolResult>
  /**
   * The standing instruction for the agent behind a bridge, or nothing. MCP
   * lets a server say a sentence about itself at `initialize`, and the
   * bridge relays this one — it is how an agent with no other instruction
   * channel hears what the desk's tools are for. `caller` is the bridge's
   * token, as on `tools/invoke`: the backend answers nothing for an agent
   * whose own bridge already carries the sentence, so nobody hears it twice.
   */
  instructions?(caller?: string): string
  /**
   * A bridge introduced itself with no caller token. No conversation offered
   * it — an agent's own configuration composed it — so its board calls will
   * be refused as unattributed. `agent` is the runtime whose environment the
   * bridge says it was spawned from, when it says.
   */
  tokenless?(agent: string | undefined): void
  /**
   * Phase 12's own two verbs — a Seat's approved external MCP servers, never
   * the desk's own plugin tools `tools/list`/`tools/invoke` answer for.
   * Optional: a desk not wired for phase 12 (or a test of the plugin-tools
   * path alone) simply has none, and `mcp/list`/`mcp/call` answer as much
   * without the backend having to say so itself.
   */
  mcpList?(caller?: string): Promise<readonly { readonly name: string; readonly server: string; readonly description: string; readonly inputSchema: unknown }[]>
  mcpCall?(
    caller: string | undefined,
    server: string,
    tool: string,
    args: unknown,
    signal?: AbortSignal,
    waiting?: (open: boolean) => void,
  ): Promise<{ readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly reason: string }>
}

const MCP_UNAVAILABLE = 'This desk does not offer external MCP servers over this socket.'
const TOOL_UNAVAILABLE = 'That tool is no longer available. Refresh the tool list.'

/** The conversation a bridge correlation token names. */
export interface BridgeCaller {
  readonly runtime: string
  readonly sessionId: string
  /** Host-known caller whose conversation still has an attached runtime handle. */
  readonly attached?: boolean
  /** Read from the host's session record at invocation, never from bridge arguments. */
  readonly workspaceRoot?: string | undefined
  /**
   * The turn the conversation has running when the call arrives, read from
   * the host's session record; absent when none is. What a per-turn limit,
   * such as a bot reviewer's repair rounds, counts by.
   */
  readonly turnId?: string | undefined
}

/** The same live, caller-scoped catalog serves discovery and invocation. */
export function bridgeToolView(
  registry: CapabilityRegistry,
  caller: BridgeCaller | undefined,
  withheld: readonly string[] = [],
): { scope: ScopeQuery; tools: readonly ToolContribution[] } {
  if (caller?.attached === false) return { scope: {}, tools: [] }
  const workspaceRoot = caller?.workspaceRoot
  const turn = caller?.turnId
  const scope: ScopeQuery = caller ? {
    runtime: runtimeId(caller.runtime),
    sessionId: sessionId(caller.sessionId),
    ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
    ...(turn !== undefined ? { turnId: turn as TurnId } : {}),
  } : {}
  const routes = new Map<string, ToolContribution | null>()
  for (const tool of registry.list('tool', scope)) {
    if (withheld.includes(tool.name)) continue
    const route = JSON.stringify([tool.owner, tool.namespace, tool.name])
    // A duplicate exact route has no stable dispatch target.
    routes.set(route, routes.has(route) ? null : tool)
  }
  return { scope, tools: [...routes.values()].filter((tool): tool is ToolContribution => tool !== null) }
}

/** Invoke one bridge call as the conversation whose opening minted its token. */
export const invokeForBridge = async (
  registry: CapabilityRegistry,
  callers: ReadonlyMap<string, BridgeCaller>,
  call: { readonly namespace: string; readonly name: string; readonly args: unknown; readonly caller?: string | undefined; readonly owner?: string | undefined },
  options: {
    withheldTools?(caller: BridgeCaller | undefined): readonly string[]
    log?(message: string, details: Readonly<Record<string, unknown>>): void
  } = {},
): Promise<ToolResult> => {
  const caller = call.caller !== undefined ? callers.get(call.caller) : undefined
  if (call.caller !== undefined && !caller) return { ok: false, error: TOOL_UNAVAILABLE }
  const { scope, tools } = bridgeToolView(registry, caller, options.withheldTools?.(caller))
  const matches = tools.filter((tool) => tool.namespace === call.namespace && tool.name === call.name
    && (call.owner === undefined || tool.owner === call.owner))
  const [tool] = matches
  if (!tool || matches.length !== 1) return { ok: false, error: TOOL_UNAVAILABLE }
  if (caller) {
    options.log?.('tool call scoped to its session', {
      tool: `${call.namespace}/${call.name}`,
      runtime: caller.runtime,
      session: caller.sessionId,
    })
  }
  return registry.invokeTool(tool.id, call.args, scope)
}

/**
 * What each plugin says its tools are for (`namespaceDescription`, from its
 * manifest's `toolsDescription`), one paragraph per namespace that says
 * anything. MCP has no namespace of its own to hang this on, so it rides the
 * server's instructions, naming the tools it covers: by their shared prefix
 * when they have one, as the bridge lists them, or one by one.
 */
export const toolPurposes = (tools: readonly ToolContribution[]): string => {
  const groups = new Map<string, { purpose?: string; names: string[] }>()
  for (const tool of tools) {
    let group = groups.get(tool.namespace)
    if (!group) {
      group = { names: [] }
      groups.set(tool.namespace, group)
    }
    group.names.push(tool.name)
    const purpose = tool.namespaceDescription?.trim()
    if (purpose && !group.purpose) group.purpose = purpose
  }
  return [...groups.values()].flatMap(({ purpose, names }) => {
    if (!purpose) return []
    const first = names[0] ?? ''
    const prefix = first.includes('_') ? first.slice(0, first.indexOf('_') + 1) : ''
    const covered = names.length > 1 && prefix && names.every((name) => name.startsWith(prefix))
      ? `The ${prefix}* tools`
      : `The ${names.length > 1 ? 'tools' : 'tool'} ${names.join(', ')}`
    return [`${covered}: ${purpose}`]
  }).join('\n\n')
}

/** How long a burst of registry events is gathered into one `tools/changed` push. */
const TOOLS_CHANGED_WINDOW_MS = 250

/**
 * The calls only the MCP bridge makes. A socket that has made one is a bridge
 * and may be pushed to; the git stand-in and the Claude hook share this socket
 * but send one `git/steer` and read the first line back as its reply, so a
 * push to them would be taken for that reply.
 */
const BRIDGE_METHODS: ReadonlySet<string> = new Set(['server/info', 'tools/list', 'tools/invoke', 'mcp/list', 'mcp/call'])

interface Request {
  id?: number | string
  method?: string
  params?: Record<string, unknown>
}

/**
 * Whether the gateway listens on this platform. Its guard is the socket's
 * owner-only file mode. Windows takes a listen path as a named pipe, which has
 * no such mode, so until the gateway has a guard of its own there it does not
 * listen, and agents run without the desk's tools, as they do when the bridge
 * is missing.
 */
export const toolGatewayListens = (platform: NodeJS.Platform = process.platform): boolean => platform !== 'win32'

// The longest path every Node version accepts (sun_path needs a trailing null
// byte). Newer versions take longer ones, so only a failed listen refuses one.
export const TOOL_SOCKET_PATH_LIMIT = process.platform === 'linux' ? 107 : 103

export class ToolGateway {
  #server: Server | null = null
  readonly listens: boolean

  constructor(
    private readonly socketPath: string,
    private readonly backend: ToolGatewayBackend,
    options: { readonly platform?: NodeJS.Platform } = {},
  ) {
    this.listens = toolGatewayListens(options.platform)
  }

  async start(): Promise<void> {
    if (!this.listens) return
    mkdirSync(dirname(this.socketPath), { recursive: true, mode: 0o700 })
    rmSync(this.socketPath, { force: true })
    const server = createServer((socket) => this.#serve(socket))
    this.#server = server
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        // Shutdown can close the socket before it reports that it is listening.
        server.once('close', resolve)
        // The socket is bound before listen returns, so no agent inherits this umask.
        const umask = process.umask(0o177)
        try {
          server.listen(this.socketPath, () => {
            server.off('error', reject)
            server.off('close', resolve)
            resolve()
          })
        } finally { process.umask(umask) }
      })
    } catch (error) {
      if (this.#server === server) this.#server = null
      const code = (error as NodeJS.ErrnoException).code
      const length = Buffer.byteLength(this.socketPath)
      if ((code === 'EINVAL' || code === 'ENAMETOOLONG') && length > TOOL_SOCKET_PATH_LIMIT) {
        throw new Error(`The tool socket path is too long (${length} bytes; up to ${TOOL_SOCKET_PATH_LIMIT} always work). Shorten HARNESSDESK_HOME or TMPDIR.`, { cause: error })
      }
      throw new Error(`The tool socket could not listen. ${error instanceof Error ? error.message : String(error)}`, { cause: error })
    }
  }

  /** Every bridge connected right now — ended by `stop`, which must not wait on an agent that has not hung up. */
  readonly #sockets = new Set<Socket>()
  /** The connected sockets that have made a bridge call, the only ones `toolsChanged` writes to. */
  readonly #bridges = new WeakMap<Socket, string | undefined>()
  /** The `tools/invoke` calls in flight on each socket, by request id: `tools/cancel` and a closed socket end them. */
  readonly #calls = new WeakMap<Socket, Map<unknown, AbortController>>()
  #changedCallers = new Set<string>()
  #allToolsChanged = false

  /**
   * A registry change reaches every connected bridge. A caller claim refreshes
   * only the matching bridge. Each gets one unsolicited line (`tools/changed`, no
   * `id`, so it can never be taken for a reply); the bridge turns it into
   * MCP's `notifications/tools/list_changed`, which is how an agent with a
   * conversation already open learns to ask for the list again. A reload
   * emits several registry events in a row, so pushes coalesce: at most one
   * per window, sent when the window closes. The timer is unref'd and
   * cleared by `stop`, so neither a test nor a quitting desk waits on it.
   */
  toolsChanged(caller?: string): void {
    if (!this.#server) return
    if (caller === undefined) this.#allToolsChanged = true
    else this.#changedCallers.add(caller)
    if (this.#pushTimer) return
    this.#pushTimer = setTimeout(() => {
      this.#pushTimer = null
      const allChanged = this.#allToolsChanged
      const changedCallers = this.#changedCallers
      this.#allToolsChanged = false
      this.#changedCallers = new Set()
      for (const socket of this.#sockets) {
        const token = this.#bridges.get(socket)
        if (!socket.destroyed && this.#bridges.has(socket) &&
            (allChanged || (token !== undefined && changedCallers.has(token)))) {
          socket.write(`${JSON.stringify({ method: 'tools/changed' })}\n`)
        }
      }
    }, TOOLS_CHANGED_WINDOW_MS)
    this.#pushTimer.unref()
  }

  #pushTimer: NodeJS.Timeout | null = null

  async stop(): Promise<void> {
    if (this.#pushTimer) {
      clearTimeout(this.#pushTimer)
      this.#pushTimer = null
    }
    this.#allToolsChanged = false
    this.#changedCallers.clear()
    // A host refused by the home writer lock never owned this socket.
    if (!this.#server) return
    await new Promise<void>((resolve) => {
      if (!this.#server) return resolve()
      this.#server.close(() => resolve())
      for (const socket of this.#sockets) socket.destroy()
      this.#sockets.clear()
    })
    rmSync(this.socketPath, { force: true })
    this.#server = null
  }

  #serve(socket: Socket): void {
    this.#sockets.add(socket)
    socket.once('close', () => this.#sockets.delete(socket))
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      for (;;) {
        const newline = buffer.indexOf('\n')
        if (newline === -1) return
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.trim() === '') continue
        void this.#handle(line, socket)
      }
    })
    socket.on('error', () => {})
  }

  async #handle(line: string, socket: Socket): Promise<void> {
    let request: Request
    try {
      request = JSON.parse(line) as Request
    } catch {
      return
    }
    const reply = (body: object): void => {
      if (!socket.destroyed) socket.write(`${JSON.stringify({ id: request.id, ...body })}\n`)
    }
    const caller = request.params?.['caller']
    if (caller !== undefined && typeof caller !== 'string') {
      reply({ error: { message: 'Invalid caller token.' } })
      return
    }
    if (typeof request.method === 'string' && BRIDGE_METHODS.has(request.method) &&
        (caller !== undefined || !this.#bridges.has(socket))) this.#bridges.set(socket, caller)
    try {
      switch (request.method) {
        case 'tools/list': {
          const tools = this.backend.listTools(caller).map((tool) => ({
            namespace: tool.namespace,
            name: tool.name,
            owner: tool.owner,
            description: tool.description,
            inputSchema: tool.inputSchema,
          }))
          reply({ result: { tools } })
          return
        }
        case 'server/info': {
          const params = request.params ?? {}
          if (caller === undefined) this.backend.tokenless?.(typeof params['agent'] === 'string' ? params['agent'] : undefined)
          // The desk's standing instruction (nothing for an agent that hears it
          // elsewhere), then what this caller's tools are for, which no other
          // channel carries to an agent that reaches them over MCP.
          const standing = this.backend.instructions?.(caller) ?? ''
          const purposes = toolPurposes(this.backend.listTools(caller))
          reply({ result: { instructions: [standing, purposes].filter((part) => part !== '').join('\n\n') } })
          return
        }
        case 'tools/invoke':
        case 'mcp/call': {
          const mcp = request.method === 'mcp/call'
          if (mcp && !this.backend.mcpCall) {
            reply({ result: { ok: false, reason: MCP_UNAVAILABLE } })
            return
          }
          const params = request.params ?? {}
          const controller = new AbortController(), abort = () => controller.abort()
          const calls = this.#calls.get(socket) ?? new Map<unknown, AbortController>()
          this.#calls.set(socket, calls)
          if (request.id !== undefined) calls.set(request.id, controller)
          socket.once('close', abort)
          // The person's cards for this call, open now: the bridge hears when the first opens and the last closes
          // (`tools/waiting`, no id — it is not a reply), and holds its clock only in between.
          let open = 0, live = true
          const tell = (state: boolean): void => {
            if (live && request.id !== undefined && !socket.destroyed) {
              socket.write(`${JSON.stringify({ method: 'tools/waiting', params: { id: request.id, open: state } })}\n`)
            }
          }
          const waiting = (state: boolean): void => {
            open = Math.max(0, open + (state ? 1 : -1))
            if (state ? open === 1 : open === 0) tell(state)
          }
          try {
            const result = mcp ? await this.backend.mcpCall!(
              caller, String(params['server'] ?? ''), String(params['tool'] ?? ''), params['args'], controller.signal, waiting,
            ) : await this.backend.invokeByName(
              String(params['namespace'] ?? ''),
              String(params['name'] ?? ''),
              params['args'],
              caller,
              typeof params['owner'] === 'string' ? params['owner'] : undefined,
              controller.signal,
              waiting,
            )
            live = false
            reply({ result })
          } finally {
            live = false
            socket.removeListener('close', abort)
            if (calls.get(request.id) === controller) calls.delete(request.id)
          }
          return
        }
        case 'tools/cancel': {
          // The bridge gave up on a call — the agent cancelled it, or its own wait ran out.
          this.#calls.get(socket)?.get(request.params?.['id'])?.abort()
          reply({ result: {} })
          return
        }
        case 'git/steer': {
          const params = request.params ?? {}
          if (!this.backend.steerGit) throw new Error('Git steering is unavailable.')
          const controller = new AbortController(), abort = () => controller.abort()
          socket.once('close', abort)
          try { reply({ result: await this.backend.steerGit(caller, params, controller.signal) }) } finally { socket.removeListener('close', abort) }
          return
        }
        case 'mcp/list': {
          reply({ result: { tools: this.backend.mcpList ? await this.backend.mcpList(caller) : [] } })
          return
        }
        default:
          reply({ error: { message: `unknown method ${String(request.method)}` } })
      }
    } catch (error) {
      reply({ error: { message: error instanceof Error ? error.message : String(error) } })
    }
  }
}
