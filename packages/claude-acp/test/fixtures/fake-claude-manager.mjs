#!/usr/bin/env node
/**
 * A scripted Claude Code for a manager session: the stream-json control protocol the Agent SDK speaks, with a tool
 * server reached through it, and no model.
 *
 * `FAKE_CLAUDE_MANAGER` names a JSON file, read again at each turn so a rig can change what comes next:
 * `{ "turns": [[step, …], …], "init": {…}, "servers": [{…}] }`. `init` overrides Claude Code's own list of what is there,
 * `servers` is added to its tool servers. `turns` counts across processes through `FAKE_CLAUDE_MANAGER_LOG`, the file
 * that records what the agent was started with, told, and answered.
 *
 * Steps, played in order; a call waits for its answer before the next step:
 *   { "say": "words" }                 an answer, or words on the way when a tool follows
 *   { "call": "tool", "input": {} }    one of the desk's tools; an array under "calls" asks for several in one message
 *   { "use": "Bash", "input": {} }     any other tool, asked for the way Claude Code asks
 *   { "block": "server_tool_use" }     an answer made of something else
 *   { "notice": { … } }                any message at all
 *   { "tokens": [fresh, cached, output] }
 *   { "fail": "rate_limit", "words": "…" }  the turn fails with that kind
 *   { "hang": true } · { "die": true } · { "wait": ms }
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import readline from 'node:readline'

const argv = process.argv.slice(2)
if (argv[0] === 'auth') {
  process.stdout.write(`${JSON.stringify({ email: 'dev@example.com', subscriptionType: 'fake', loggedIn: true })}\n`)
  process.exit(0)
}
const ledger = process.env.FAKE_CLAUDE_MANAGER_LOG
const log = entry => { if (ledger) appendFileSync(ledger, `${JSON.stringify(entry)}\n`) }
const read = () => JSON.parse(readFileSync(process.env.FAKE_CLAUDE_MANAGER, 'utf8'))
const played = () => ledger && existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n').filter(line => line.includes('"event":"turn"')).length : local
let local = 0, count = 0, tools = [], hooks = []
const totals = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 }
const session_id = 'fake-manager', PREFIX = 'mcp__hd_desk__'
const send = message => process.stdout.write(`${JSON.stringify({ session_id, uuid: `uuid-${++count}`, ...message })}\n`)
const waiting = new Map()
const ask = request => new Promise(resolve => {
  const request_id = `fake-${++count}`
  waiting.set(request_id, resolve)
  process.stdout.write(`${JSON.stringify({ type: 'control_request', request_id, request })}\n`)
})
const mcp = async (method, params) => {
  const id = ++count
  const answer = await ask({ subtype: 'mcp_message', server_name: 'hd_desk', message: { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) } })
  return answer.response?.mcp_response?.result
}
const connect = async () => {
  await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake', version: '1' } })
  tools = (await mcp('tools/list', {})).tools
  log({ event: 'tools', tools })
}
const assistant = (content, extra = {}) => send({ type: 'assistant', parent_tool_use_id: null, ...extra,
  message: { id: `msg_${++count}`, type: 'message', role: 'assistant', model: 'fake', content, stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } })
const result = extra => send({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: '', stop_reason: 'end_turn',
  total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 }, modelUsage: { fake: { ...totals, contextWindow: 200000 } }, permission_denials: [], ...extra })

/** Runs one tool the way Claude Code does: its hooks, then who may allow it, then the tool. */
const run = async (id, name, input) => {
  for (const callback_id of hooks) {
    const { response } = await ask({ subtype: 'hook_callback', callback_id, tool_use_id: id, input: { hook_event_name: 'PreToolUse', session_id, cwd: process.cwd(), transcript_path: '', tool_name: name, tool_input: input, tool_use_id: id } })
    if (response?.hookSpecificOutput?.permissionDecision === 'deny') { log({ event: 'denied', by: 'hook', name }); return 'denied' }
  }
  const { response } = await ask({ subtype: 'can_use_tool', tool_name: name, input, tool_use_id: id })
  if (response?.behavior !== 'allow') { log({ event: 'denied', by: 'ask', name }); return 'denied' }
  const answer = await mcp('tools/call', { name: name.slice(PREFIX.length), arguments: input })
  log({ event: 'answer', name, answer })
  return answer?.content?.[0]?.text ?? ''
}
const turn = async text => {
  const script = read(), at = played(), steps = script.turns[Math.min(at, script.turns.length - 1)] ?? []
  local++
  if (script.init !== null) send({ type: 'system', subtype: 'init', cwd: process.cwd(), claude_code_version: '2.1.334', model: 'fake', apiKeySource: 'none', output_style: 'default', slash_commands: ['compact'], skills: [], agents: ['general-purpose'],
    tools: tools.map(tool => `${PREFIX}${tool.name}`), mcp_servers: [{ name: 'hd_desk', status: 'connected' }], plugins: [], permissionMode: 'default', ...script.init })
  let last = ''
  for (const step of steps) {
    if (step.wait) await new Promise(resolve => setTimeout(resolve, step.wait))
    if (step.die) process.exit(1)
    if (step.err) process.stderr.write(`${step.err}\n`)
    if (step.hang) return
    if (step.say !== undefined) assistant([{ type: 'text', text: last = step.say }])
    if (step.block) assistant([{ type: step.block, id: 'x', name: 'x', input: {} }])
    if (step.notice) send(step.notice)
    if (step.tokens) {
      const [fresh, cached, output] = step.tokens
      totals.inputTokens += fresh; totals.cacheReadInputTokens += cached; totals.outputTokens += output
    }
    const calls = step.calls ?? (step.call || step.use ? [step] : [])
    if (calls.length) {
      const uses = calls.map(one => ({ type: 'tool_use', id: `toolu_${++count}`, name: one.use ?? `${PREFIX}${one.call}`, input: one.input ?? {} }))
      assistant(uses)
      for (const { id, name, input } of uses) send({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: await run(id, name, input) }] } })
    }
    if (step.fail) {
      if (step.rejected) send({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' } })
      assistant([{ type: 'text', text: step.words ?? 'It failed.' }], { error: step.fail })
      result({ is_error: true, result: step.words ?? 'It failed.' })
      return
    }
  }
  result({ result: last })
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.type === 'control_response') {
    waiting.get(message.response.request_id)?.(message.response)
    waiting.delete(message.response.request_id)
  } else if (message.type === 'control_request') {
    const { request_id, request } = message
    const respond = response => process.stdout.write(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response } })}\n`)
    if (request.subtype === 'initialize') {
      hooks = (request.hooks?.PreToolUse ?? []).flatMap(hook => hook.hookCallbackIds)
      log({ event: 'open', argv, cwd: process.cwd(), request, names: Object.keys(process.env), env: Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:ENABLE_|CLAUDE_|MCP_|ANTHROPIC_)|KEY|TOKEN/.test(key))) })
      respond({ commands: [], agents: [], output_style: 'default', available_output_styles: ['default'], account: { email: 'dev@example.com', subscriptionType: 'fake' },
        models: [{ value: 'default', resolvedModel: 'fake-large', displayName: 'Default', description: '' }, { value: 'large', resolvedModel: 'fake-large', displayName: 'Large', description: '' }, { value: 'small', resolvedModel: 'fake-small', displayName: 'Small', description: '' }] })
      if (request.sdkMcpServers?.length) void connect()
    } else if (request.subtype === 'mcp_status') respond({ mcpServers: [{ name: 'hd_desk', status: tools.length ? 'connected' : 'pending' }, ...(read().servers ?? [])] })
    else respond({})
  } else if (message.type === 'user') {
    const text = message.message.content.map(block => block.text ?? '').join('\n'), entry = { event: 'turn', text, composed: message.client_composed === true }
    void turn(text)
    log(entry)
  }
}).on('close', () => process.exit(0))
