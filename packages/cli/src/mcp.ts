/**
 * `harnessdesk mcp`: the command line as a stdio MCP server.
 *
 * An agent that speaks MCP adds this as a server and gets one tool per
 * command (`mcp-tools.ts`). A tool call runs exactly the command a person
 * would type, with `--json`, through its own `CommandIo`: the output is
 * captured for the call, nothing asks on a terminal, and the desk is told the
 * call came from an assistant, whose name the person allows there before
 * anything is read. The call that first needs a permission waits for the answer.
 *
 * The server holds no desk between calls. Each call finds the desk, connects,
 * runs and closes, as one command line does, so a desk that restarts between
 * two calls is simply found again.
 *
 * The framing mirrors `packages/mcp-tools` rather than sharing its code: that
 * binary reads stdin as soon as it is loaded, and the command line may import
 * only the protocol and the client. It is newline-delimited JSON-RPC over the
 * process's own streams, with no Node import.
 */
import { ASSISTANT_WAIT_MAX_MS } from '@harnessdesk/protocol'

import { COMMANDS, errorText, runCommand, type CommandIo } from './cli.js'
import { annotationsOf, MCP_RUN_WAIT_DEFAULT, ToolInputError, toolsOf, type McpTool } from './mcp-tools.js'

/** How often a long `run_wait` reports progress when the client asked for it. */
export const MCP_PROGRESS_EVERY_MS = 15_000
/** What a client is told about this server as a whole, beside each tool's own description. */
export const MCP_INSTRUCTIONS = [
  'HarnessDesk runs coding agents on this computer, for the person using it.',
  'Call connect first. It opens HarnessDesk when it is not running, and the first time it asks the person to allow this assistant.',
  'agents and agent_show say what is there; run_start gives one agent a task, run_wait follows it, run_show and run_changes read what it did. plugins and plugin_tools say what plugins are here, and plugin_use uses one.',
  'Work happens in the projects that are open: projects lists them, and open asks the person to add another folder.',
  'What the person has not allowed is refused, and only they can change that, in HarnessDesk. Do not use the command line instead. Their agents\' questions and approvals are theirs to answer there too.',
].join(' ')
/** How long a call can wait for the person to allow the assistant, where its client lets a call run that long: long enough to come back from another room. */
export const MCP_PERSON_WAIT_MS = 5 * 60_000
/**
 * How long this client lets a call wait. Most cut a call off at about a minute, and then nobody is told what the call
 * waited for, so that is what is assumed. Claude Code has no such limit: a call of a local server may run for hours,
 * and only one that says nothing for 30 minutes is ended (code.claude.com/docs/en/mcp, read 2026-12-30). For another
 * client, whoever writes its configuration knows the limit set there and says so in `HARNESSDESK_MCP_WAIT_SECONDS`.
 */
export function personWaitMs(client: string, said: string | undefined): number {
  if (said !== undefined && /^[1-9]\d{0,4}$/.test(said)) return Math.min(Number(said) * 1_000, MCP_PERSON_WAIT_MS)
  return client === 'claude-code' ? MCP_PERSON_WAIT_MS : ASSISTANT_WAIT_MAX_MS
}
/** What a client that shows progress is told while a page waits. */
const ASKING = 'HarnessDesk is asking the person whether to allow this assistant. Tell them to answer in HarnessDesk: this goes on by itself once they do.'
/** What a peer that does not say who it is is called. */
const UNNAMED = { name: 'mcp-client', version: '0' } as const
/**
 * The MCP versions this server speaks, latest first. A client asking for one
 * of them gets it; a client asking for any other gets the latest, and decides
 * for itself whether it can go on (the protocol's own negotiation).
 * 2025-03-26 is left out on purpose: it allows JSON-RPC batches, and this
 * server reads one message per line. 2024-11-05 has no batches.
 */
export const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2024-11-05'] as const
type McpVersion = typeof MCP_VERSIONS[number]
/** The negotiated versions whose tool results carry `structuredContent` beside the text. */
const STRUCTURED: ReadonlySet<McpVersion> = new Set(['2025-11-25', '2025-06-18'])
/** The version agreed for a client's request: its own when this server speaks it, otherwise the latest. */
export const negotiate = (requested: unknown): McpVersion =>
  MCP_VERSIONS.find(one => one === requested) ?? MCP_VERSIONS[0]
/** Said after a refusal that leaves the caller not knowing what became of its call, by the code the refusal leads with. */
const UNFINISHED: Readonly<Record<string, string>> = {
  disconnected: 'The connection ended during this call: HarnessDesk closed, or the person changed what you may do. Call connect. Before you start anything again, call runs with all set to true: it may have started, or ended.',
  deadline: 'HarnessDesk may still be working on it. Before you start anything again, call runs with all set to true.',
}
/** How `run wait` ended, by its exit code. These are answers, not failures. */
const WAIT_ENDINGS: Readonly<Record<number, string>> = { 0: 'settled', 5: 'needsPerson', 7: 'stoppedOrStalled', 8: 'timeout' }

/** What to do after a wait that ended before the work did. The answer to an agent is the person's, never the caller's. */
function afterWait(ended: string, value: Readonly<Record<string, unknown>> | null, given: unknown): string | undefined {
  // What a task asks, to be handed back so that the next wait does not end on it again.
  const asked = Array.isArray(value?.['requests']) ? (value['requests'] as readonly { readonly id: string }[]).map(one => one.id) : []
  // Every id this caller has had, so that one which dropped off a long list is not told again.
  const seen = asked.length ? `seen ${JSON.stringify([...new Set([...(Array.isArray(given) ? given : []), ...asked])].slice(-1_000))}` : null
  if (ended === 'timeout') {
    return seen ? `It has not ended yet, and it still waits for the person to answer what requests says. Call run_wait again with ${seen}.`
      : 'It has not ended yet. Call run_wait again.'
  }
  if (ended !== 'needsPerson') return undefined
  const what = value?.['outcome'] === 'asked' ? 'The agent has a question.' : value?.['outcome'] === 'blocked' ? 'The agent asks to be allowed something.' : null
  if (!what) return 'The Flow needs the person: reason says what for. Tell them, and call run_wait again once it is done.'
  return seen ? `${what} Tell the person what requests says is asked, and that they answer it in HarnessDesk. Then call run_wait again right away with ${seen}: it waits until something new happens.`
    : `${what} Ask the person to answer it in HarnessDesk, then call run_wait again.`
}

interface Message { readonly id?: string | number | null; readonly method?: string; readonly params?: Record<string, unknown> }
type Content = { content: { type: 'text'; text: string }[]; structuredContent?: Record<string, unknown>; isError?: true }

/** A name the peer stated, kept to what `client/hello` accepts: one printable line of at most 64 characters. */
function stated(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim().slice(0, 64).trim()
  return clean || fallback
}

const MCP_USAGE = 'Usage: harnessdesk mcp [--home DIR]\nServes the desk to an MCP client over standard input and output.\n'

function homeOf(argv: readonly string[]): { home?: string } | string {
  if (argv.length === 0) return {}
  if (argv.length === 1 && argv[0]?.startsWith('--home=') && argv[0].length > 7) return { home: argv[0].slice(7) }
  if (argv.length === 2 && argv[0] === '--home' && argv[1] && !argv[1].startsWith('--')) return { home: argv[1] }
  return MCP_USAGE
}

/** Runs the server until standard input ends, and returns the exit code. */
export async function serveMcp(argv: readonly string[]): Promise<number> {
  const options = homeOf(argv)
  if (typeof options === 'string') { process.stderr.write(options); return 2 }
  const tools = new Map<string, McpTool>(toolsOf(COMMANDS).map(tool => [tool.name, tool]))
  const inFlight = new Map<string, { controller: AbortController; done: Promise<void> }>()
  const trace = process.env['HARNESSDESK_MCP_TRACE'] === '1'
  let peer: { name: string; version: string } = { ...UNNAMED }
  // Until a client says otherwise, the oldest: the plainest results.
  let version: McpVersion = MCP_VERSIONS[MCP_VERSIONS.length - 1]!
  let closing = false

  const send = (message: object) => { process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`) }
  const respond = (id: Message['id'], result: object) => send({ id, result })
  const fail = (id: Message['id'], code: number, message: string) => send({ id, error: { code, message } })

  const call = async (id: Message['id'], params: Record<string, unknown>, signal: AbortSignal): Promise<Content | null> => {
    const name = typeof params['name'] === 'string' ? params['name'] : ''
    const tool = tools.get(name)
    if (!tool) return null
    const input = params['arguments'] && typeof params['arguments'] === 'object' && !Array.isArray(params['arguments'])
      ? params['arguments'] as Record<string, unknown> : {}
    let argv: string[]
    try { argv = tool.toArgv(input) } catch (error) {
      if (error instanceof ToolInputError) return { content: [{ type: 'text', text: `exit 2: Usage: ${error.message}` }], isError: true }
      throw error
    }
    const waits = tool.command === 'run wait'
    // `toArgv` has held a given timeout to a whole number from 1 to MCP_RUN_WAIT_MAX; a wait with none still ends.
    if (waits && !argv.includes('--timeout')) argv.push('--timeout', String(MCP_RUN_WAIT_DEFAULT))
    if (!argv.includes('--text')) argv.push('--json')
    if (options.home !== undefined) argv.push('--home', options.home)
    if (trace) argv.push('--trace-wire')

    const meta = params['_meta'] && typeof params['_meta'] === 'object' ? params['_meta'] as Record<string, unknown> : {}
    const token = meta['progressToken']
    const reports = typeof token === 'string' || typeof token === 'number', progressing = waits && reports
    const total = Number(argv[argv.indexOf('--timeout') + 1])
    let state: string | null = null, last = 0
    const begun = Date.now()
    const report = (elapsedMs: number, message: string, of?: number) => {
      if (signal.aborted) return
      const at = Math.max(elapsedMs / 1000, last + 0.001)
      last = at
      send({ method: 'notifications/progress', params: { progressToken: token, progress: at, ...(of === undefined ? {} : { total: of }), message } })
    }
    const progress = (elapsedMs: number) => {
      const run = String(input['run'] ?? '')
      report(elapsedMs, state ? `Run ${run} is ${state}` : `Waiting for run ${run}`, total)
    }
    let asking = false
    // While the person is asked, that is what the call waits for, and a run is not looked at yet.
    const ticker = progressing ? setInterval(() => { if (!asking) progress(Date.now() - begun) }, MCP_PROGRESS_EVERY_MS) : undefined
    let out = ''
    // Kept as written: a failing command's own refusal is its last write, after any preview or warning.
    const err: string[] = []
    const io: CommandIo = {
      out: text => { out += text },
      err: text => { err.push(text); if (trace) process.stderr.write(text) },
      trace: text => { process.stderr.write(text) },
      interactive: false,
      signal,
      surface: 'mcp',
      peer,
      // The call that needs something not yet allowed is the one that asks for it, and waits for the answer.
      ask: { needs: tool.tier === 'run' ? ['start'] : tool.tier === 'settings' ? ['settings'] : [], waitMs: personWaitMs(peer.name, process.env['HARNESSDESK_MCP_WAIT_SECONDS']) },
      ...(reports ? { onAsking: () => {
        const say = () => report(Date.now() - begun, ASKING), again = setInterval(say, MCP_PROGRESS_EVERY_MS)
        asking = true
        say()
        return () => { clearInterval(again); asking = false }
      } } : {}),
      ...(progressing ? { onProgress: (seen: string, elapsedMs: number) => { if (seen !== state) { state = seen; progress(elapsedMs) } } } : {}),
    }
    let exit: number
    try { exit = await runCommand(argv, io) } finally { if (ticker) clearInterval(ticker) }
    if (signal.aborted || exit === 130 || exit === 143) return { content: [] }
    const parsed = parse(out)
    if (waits && Object.hasOwn(WAIT_ENDINGS, exit)) {
      const ended = WAIT_ENDINGS[exit]!, next = afterWait(ended, parsed, input['seen'])
      const value = { ...(parsed ?? {}), exit, ended, ...(next ? { next } : {}) }
      return structured(JSON.stringify(value), value)
    }
    if (exit !== 0) {
      // The refusal leads, so its code is the first thing read; what the command said before it follows.
      const said = err.at(-1)?.trim() || out.trim()
      const next = exit === 3 && tool.command !== 'connect' ? 'HarnessDesk is closed. Call connect to open it.'
        : Object.hasOwn(UNFINISHED, said.split(':', 1)[0]!) ? UNFINISHED[said.split(':', 1)[0]!] : ''
      const before = [err.slice(0, -1).join('').trim(), next].filter(Boolean).join('\n\n')
      return { content: [{ type: 'text', text: `exit ${exit}: ${said}${before ? `\n\n${before}` : ''}` }], isError: true }
    }
    return parsed ? structured(out.trimEnd(), parsed) : { content: [{ type: 'text', text: out }] }
  }

  const structured = (text: string, value: Record<string, unknown>): Content =>
    STRUCTURED.has(version) ? { content: [{ type: 'text', text }], structuredContent: value } : { content: [{ type: 'text', text }] }

  const handle = async (message: Message): Promise<void> => {
    const { id, method } = message
    const params = message.params && typeof message.params === 'object' ? message.params : {}
    switch (method) {
      case 'initialize': {
        version = negotiate(params['protocolVersion'])
        const info = params['clientInfo'] && typeof params['clientInfo'] === 'object' ? params['clientInfo'] as Record<string, unknown> : {}
        peer = { name: stated(info['name'], UNNAMED.name), version: stated(info['version'], UNNAMED.version) }
        respond(id, { protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'harnessdesk', version: '0.1.0' }, instructions: MCP_INSTRUCTIONS })
        return
      }
      case 'notifications/initialized':
        return
      case 'notifications/cancelled': {
        const target = params['requestId']
        if (typeof target === 'string' || typeof target === 'number') inFlight.get(JSON.stringify(target))?.controller.abort()
        return
      }
      case 'ping':
        respond(id, {})
        return
      case 'tools/list':
        respond(id, { tools: [...tools.values()].map(tool => ({ name: tool.name, title: tool.title, description: tool.description, inputSchema: tool.inputSchema, annotations: annotationsOf(tool) })) })
        return
      case 'tools/call': {
        const key = JSON.stringify(id ?? null)
        const controller = new AbortController()
        let settle!: () => void
        const done = new Promise<void>(resolve => { settle = resolve })
        inFlight.set(key, { controller, done })
        try {
          const result = await call(id, params, controller.signal)
          if (controller.signal.aborted) return
          if (result === null) fail(id, -32602, `Unknown tool ${typeof params['name'] === 'string' ? params['name'] : ''}`.trimEnd())
          else respond(id, result)
        } finally { inFlight.delete(key); settle() }
        return
      }
      default:
        if (id !== undefined) fail(id, -32601, `Method not supported: ${method}`)
    }
  }

  const dispatch = (line: string) => {
    let message: Message
    try { message = JSON.parse(line) as Message } catch { return }
    if (!message || typeof message !== 'object' || Array.isArray(message) || typeof message.method !== 'string') return
    void handle(message).catch(error => { if (message.id !== undefined) fail(message.id, -32603, errorText(error)) })
  }

  await new Promise<void>(resolve => {
    let buffer = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk: string) => {
      if (closing) return
      buffer += chunk
      for (let newline = buffer.indexOf('\n'); newline !== -1; newline = buffer.indexOf('\n')) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line) dispatch(line)
      }
    })
    process.stdin.once('end', () => resolve())
    process.stdin.once('close', () => resolve())
    process.stdout.once('error', () => resolve())
  })
  closing = true
  // Standard input ended, or nobody reads the answers: the client is gone. Cancel what is running, and give it two seconds to close its connections.
  const running = [...inFlight.values()]
  for (const one of running) one.controller.abort()
  await Promise.race([Promise.all(running.map(one => one.done)), new Promise(resolve => setTimeout(resolve, 2_000).unref())])
  await new Promise<void>(resolve => process.stdout.write('', () => resolve()))
  return 0
}

function parse(text: string): Record<string, unknown> | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  try {
    const value = JSON.parse(trimmed) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  } catch { return null }
}
