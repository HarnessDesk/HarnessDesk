#!/usr/bin/env node
import { connect, type Socket } from 'node:net'
import { createInterface, type Interface } from 'node:readline'

import { CallClock } from './call-clock.js'
import { buildToolIndex, toMcpContent, type GatewayResult, type GatewayTool } from './content.js'
import { orphanedAtStart } from './lifecycle.js'

/**
 * HarnessDesk's plugin tools as a stdio MCP server.
 *
 * ACP agents accept MCP servers in `session/new`; this binary is what the
 * adapter hands them. It speaks MCP on stdio and forwards to the host's
 * tool gateway over the state-directory unix socket named in
 * `HD_TOOLS_SOCKET` — filesystem permissions protect the socket. A separate
 * caller token identifies the conversation for discovery and invocation.
 * Tool results keep their images: a screenshot the
 * plugin took reaches the model as MCP image content.
 *
 * Zero dependencies on purpose: the whole protocol surface used here is
 * initialize / tools/list / tools/call, and a hand-rolled hundred lines
 * beats a supply chain for that.
 *
 * `initialize` also carries the desk's standing instruction as the server's
 * `instructions` — the one sentence MCP lets a server say about itself,
 * which agents fold into their own briefing. It is asked of the gateway at
 * that moment, so a plugin enabled since the bridge was built still has its
 * say; a gateway that cannot answer leaves it out rather than failing the
 * handshake.
 */

const SOCKET = process.env['HD_TOOLS_SOCKET']
if (!SOCKET) {
  process.stderr.write('HD_TOOLS_SOCKET is not set; this binary is launched by HarnessDesk.\n')
  process.exit(1)
}

/**
 * The correlation token the adapter minted for the session this bridge was
 * spawned for. The agent spawned us and only the environment survived the
 * trip, so this is the one way a tool call can say which conversation made
 * it. Optional: an old adapter sets nothing, and the call is simply unscoped.
 */
const CALLER = process.env['HD_TOOLS_CALLER']
/** The agent whose environment this bridge was spawned from — said only when no conversation gave it a token. */
const AGENT = process.env['HD_TOOLS_AGENT']

// The bridge belongs to the agent that opened it; EOF is not enough when a
// grandchild inherited the pipe, so watch both ways the parent can disappear.
const PARENT_PID = process.ppid
let shuttingDown = false
let inFlight = 0
/** Closed on shutdown, so a parent-watch exit stops taking new lines from a stdin something else still holds. */
let lines: Interface | null = null

const finishShutdown = (): void => {
  if (!shuttingDown || inFlight !== 0) return
  // Queue behind every response write before ending the bridge.
  process.stdout.write('', () => process.exit(0))
}

const shutdown = (): void => {
  if (shuttingDown) return
  shuttingDown = true
  lines?.close()
  socket?.destroy()
  socket = null
  setTimeout(() => process.exit(0), 1_000)
  // The deadline is only a last resort; the stdout callback exits sooner.
  finishShutdown()
}

const parentWatch = setInterval(() => {
  if (process.ppid !== PARENT_PID) {
    shutdown()
    return
  }
  try {
    process.kill(PARENT_PID, 0)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') shutdown()
  }
}, 2_000)
parentWatch.unref()

// ------------------------------------------------------------ gateway client

let socket: Socket | null = null
let nextId = 0
/** Set once the agent sends `notifications/initialized`: MCP lets a server push only after that. */
let initialized = false
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

const gateway = (): Socket => {
  if (socket && !socket.destroyed) return socket
  socket = connect(SOCKET)
  let buffer = ''
  socket.on('data', (chunk) => {
    buffer += chunk.toString()
    for (;;) {
      const newline = buffer.indexOf('\n')
      if (newline === -1) return
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      try {
        const message = JSON.parse(line) as { id?: number; method?: string; params?: { id?: unknown; open?: unknown }; result?: unknown; error?: { message?: string } }
        if (message.id === undefined) {
          // The gateway speaking unprompted: the tool set changed, or a card
          // of the person's for one of our calls opened or closed. Neither is
          // a reply, so neither touches `pending`.
          if (message.method === 'tools/changed' && initialized && !shuttingDown) {
            process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })}\n`)
          }
          if (message.method === 'tools/waiting' && typeof message.params?.id === 'number' && typeof message.params.open === 'boolean') {
            clocks.get(message.params.id)?.waiting(message.params.open)
          }
          continue
        }
        const waiter = pending.get(message.id)
        if (!waiter) continue
        pending.delete(message.id)
        if (message.error) waiter.reject(new Error(message.error.message ?? 'gateway error'))
        else waiter.resolve(message.result)
      } catch {
        // skip
      }
    }
  })
  const disconnect = (error: Error) => {
    for (const waiter of pending.values()) waiter.reject(error)
    pending.clear()
    socket = null
  }
  socket.on('error', () => {
    disconnect(new Error('The HarnessDesk tool gateway is not reachable.'))
  })
  socket.on('end', () => {
    disconnect(new Error('The HarnessDesk tool gateway disconnected.'))
  })
  socket.on('close', () => {
    disconnect(new Error('The HarnessDesk tool gateway disconnected.'))
  })
  return socket
}

/**
 * A browser tool can wait on the person: the first time it acts on a site it
 * asks them, and `browser_handoff` waits until they hand the browser back.
 * The host holds each of those to its own deadline, so this one only has to
 * outlast it; a gateway that goes away still fails the call at once.
 *
 * Any other call runs on the normal clock (`CALL_TIMEOUT_MS`), which stands
 * still only while the gateway says a card of the person's for that call is
 * open — a plugin step waiting on their say — and then for at most
 * `PERSON_WAIT_MS` in all (`CallClock`).
 */
const PERSON_WAIT_MS = 35 * 60_000
const waitsOnPerson = (tool: { readonly namespace: string; readonly name: string }): boolean =>
  tool.namespace === 'browser' || tool.name.startsWith('browser_')
/** The normal clock for one call. `HD_TOOLS_CALL_TIMEOUT_MS` shortens it, for tests. */
const CALL_TIMEOUT_MS = ((): number => {
  const set = Number(process.env['HD_TOOLS_CALL_TIMEOUT_MS'])
  return Number.isFinite(set) && set > 0 ? set : 120_000
})()
/** The clocks of the `tools/invoke` calls in flight, by gateway request id: what `tools/waiting` holds and releases. */
const clocks = new Map<number, CallClock>()

/** Gateway calls in flight for the agent's own requests, by the agent's request id: what `notifications/cancelled` ends. */
const agentCalls = new Map<unknown, number>()

/** Tells the gateway a call is over here, so a question it is still asking the person is withdrawn. */
const cancel = (id: number): void => {
  if (socket && !socket.destroyed) socket.write(`${JSON.stringify({ id: ++nextId, method: 'tools/cancel', params: { id } })}\n`)
}

const call = <T>(method: string, params: Record<string, unknown> = {}, timeoutMs = CALL_TIMEOUT_MS, agentRequest?: unknown): Promise<T> => {
  const id = ++nextId
  const invokesTool = method === 'tools/invoke' || method === 'mcp/call'
  gateway().write(`${JSON.stringify({ id, method, params })}\n`)
  if (agentRequest !== undefined) agentCalls.set(agentRequest, id)
  return new Promise<T>((resolve, reject) => {
    const clock = new CallClock(timeoutMs, PERSON_WAIT_MS, () => {
      pending.delete(id)
      done()
      if (invokesTool) cancel(id)
      reject(new Error(`${method} timed out.`))
    })
    const done = () => {
      clock.stop()
      clocks.delete(id)
      if (agentRequest !== undefined && agentCalls.get(agentRequest) === id) agentCalls.delete(agentRequest)
    }
    if (invokesTool) clocks.set(id, clock)
    clock.start()
    pending.set(id, {
      resolve: (value) => {
        done()
        resolve(value as T)
      },
      reject: (error) => {
        done()
        reject(error)
      },
    })
  })
}

// ------------------------------------------------------------------ MCP side

/** A real MCP `CallToolResult` shape — content is required, so anything else is not one and gets wrapped as text instead of forwarded blind. */
const isMcpContent = (value: unknown): value is { content: unknown[] } =>
  typeof value === 'object' && value !== null && Array.isArray((value as { content?: unknown }).content)

/**
 * A Seat's approved external MCP servers reach the real agent through this
 * exact bridge — the same `tools/list`/`tools/call` verbs an agent already
 * uses for the desk's own plugin tools, merged into one index. `mcp/list`
 * gives real names, descriptions and input schemas the gateway actually
 * fetched from each approved server; an older host without it (or a host not
 * wired for phase 12 at all) simply contributes nothing here, exactly like
 * `server/info`'s missing-instructions fallback above.
 */
const mcpToolIndex = async (): Promise<GatewayTool[]> => {
  try {
    const { tools } = await call<{
      tools: { name: string; server: string; description?: string; inputSchema?: unknown }[]
    }>('mcp/list', CALLER ? { caller: CALLER } : {}, 10_000) // bounded: a host that never answers this verb must not stall the desk's own tools too
    return (tools ?? []).map((tool) => ({
      namespace: tool.server,
      name: tool.name,
      description: tool.description ?? '',
      inputSchema: tool.inputSchema ?? { type: 'object' },
      mcp: { server: tool.server },
    }))
  } catch {
    return []
  }
}

// Keep only routing names across refreshes, including aliases of withdrawn tools.
const toolAliases = new Map<string, string>()
const toolIndex = async (): Promise<Map<string, GatewayTool>> => {
  const [{ tools }, mcpTools] = await Promise.all([
    call<{ tools: GatewayTool[] }>('tools/list', CALLER ? { caller: CALLER } : {}),
    mcpToolIndex(),
  ])
  return buildToolIndex([...(tools ?? []), ...mcpTools], toolAliases)
}

const respond = (id: unknown, result: object): void => {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
}

const fail = (id: unknown, code: number, message: string): void => {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`)
}

const handleLine = async (line: string): Promise<void> => {
  let message: { id?: unknown; method?: string; params?: Record<string, unknown> }
  try {
    message = JSON.parse(line) as typeof message
  } catch {
    return
  }
  const { id, method, params } = message
  if (!method) return
  try {
    switch (method) {
      case 'initialize': {
        let instructions = ''
        try {
          instructions = (
            await call<{ instructions?: unknown }>('server/info', CALLER ? { caller: CALLER } : AGENT ? { agent: AGENT } : {})
          ).instructions as string
        } catch {
          // An older host without the verb: the tools still work, unbriefed.
        }
        // The connection `server/info` just opened stays open for the life of
        // the bridge: it is how the gateway's `tools/changed` push reaches us.
        // If it drops, the next call reconnects and pushes resume from there;
        // a change in the gap is seen at the agent's next `tools/list`.
        respond(id, {
          protocolVersion: (params?.['protocolVersion'] as string) ?? '2024-11-05',
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: 'harnessdesk', version: '0.1.0' },
          ...(typeof instructions === 'string' && instructions.trim() !== '' ? { instructions } : {}),
        })
        return
      }
      case 'notifications/initialized':
        initialized = true
        return // notifications take no reply
      case 'notifications/cancelled': {
        // The agent stopped waiting for one of its calls: the gateway hears it, so nothing runs for nobody.
        const gatewayId = agentCalls.get(params?.['requestId'])
        if (gatewayId !== undefined) cancel(gatewayId)
        return
      }
      case 'ping':
        respond(id, {})
        return
      case 'tools/list': {
        const index = await toolIndex()
        respond(id, {
          tools: [...index.entries()].map(([name, tool]) => ({
            name,
            description: tool.description,
            inputSchema: tool.inputSchema ?? { type: 'object' },
          })),
        })
        return
      }
      case 'tools/call': {
        const name = String(params?.['name'] ?? '')
        const index = await toolIndex()
        const tool = index.get(name)
        if (!tool) {
          fail(id, -32602, `No tool named ${name}.`)
          return
        }
        if (tool.mcp) {
          // A Seat's approved external server: the gateway's own gate
          // (approval, ceiling, caller identity) runs on `mcp/call`, never
          // on the plugin verb — this tool never reaches `tools/invoke`.
          const mcpResult = await call<{ ok: true; result: unknown } | { ok: false; reason: string }>('mcp/call', {
            server: tool.mcp.server,
            tool: tool.name,
            args: params?.['arguments'] ?? {},
            ...(CALLER ? { caller: CALLER } : {}),
          }, undefined, id)
          if (mcpResult.ok) {
            // Already a real upstream MCP `CallToolResult` — passed through
            // exactly as the server answered, never reshaped by a
            // converter built for the desk's own internal tool result
            // shape.
            respond(id, isMcpContent(mcpResult.result) ? mcpResult.result : { content: [{ type: 'text', text: String(mcpResult.result) }] })
          } else {
            respond(id, { content: [{ type: 'text', text: mcpResult.reason }], isError: true })
          }
          return
        }
        const result = await call<GatewayResult>('tools/invoke', {
          namespace: tool.namespace,
          name: tool.name,
          ...(tool.owner !== undefined ? { owner: tool.owner } : {}),
          args: params?.['arguments'] ?? {},
          ...(CALLER ? { caller: CALLER } : {}),
        }, waitsOnPerson(tool) ? PERSON_WAIT_MS : undefined, id)
        respond(id, toMcpContent(result))
        return
      }
      default:
        if (id !== undefined) fail(id, -32601, `Method not supported: ${method}`)
    }
  } catch (error) {
    if (id !== undefined) fail(id, -32603, error instanceof Error ? error.message : String(error))
  }
}
lines = createInterface({ input: process.stdin })
  .on('close', shutdown)
  .on('line', (line) => {
    if (shuttingDown || line.trim() === '') return
    inFlight += 1
    void handleLine(line).finally(() => {
      inFlight -= 1
      finishShutdown()
    })
  })

// Orphaned before it could record its parent: see `orphanedAtStart`.
if (orphanedAtStart(PARENT_PID, process.platform)) shutdown()
