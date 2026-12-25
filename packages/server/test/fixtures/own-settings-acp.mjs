import { appendFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

// An agent with settings of its own: every conversation opens on what its file says until it is told otherwise. AGENT_FILE is read again
// for each request, so a test can change it, and AGENT_LOG has a line for each request that opened, set or sent something.
//   opens    what a conversation opens on, or null for an agent with no permissions control
//   ignores  how many of the next settings it answers without taking them
//   plain    it lists plain modes, or a sandbox, and says nothing of what each choice allows
const agent = () => JSON.parse(readFileSync(process.env.AGENT_FILE, 'utf8'))
const log = entry => appendFileSync(process.env.AGENT_LOG, `${JSON.stringify(entry)}\n`)
const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
const sessions = new Map()
let ignored = 0
const optionsOf = value => value === null ? [] : agent().plain === 'modes' ? [{
  id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: value,
  options: [{ value: 'default', name: 'Default' }, { value: 'code', name: 'Code' }, { value: 'yolo', name: 'Yolo' }],
}] : agent().plain === 'sandbox' ? [{
  id: 'sandbox', name: 'Sandbox', type: 'select', currentValue: value,
  options: [{ value: 'default', name: 'Default' }, { value: 'enabled', name: 'On' }, { value: 'disabled', name: 'Off' }],
}] : [{
  id: 'mode', name: 'Permissions', category: '_permissions', type: 'select', currentValue: value,
  _meta: { harnessdesk: { carefulOrder: ['ask', 'edits', 'all'], risks: { all: 'high' } } },
  options: [{ value: 'ask', name: 'Ask first' }, { value: 'edits', name: 'Accept edits' }, { value: 'all', name: 'Allow all' }],
}]
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') reply(id, { protocolVersion: 1, agentInfo: { name: 'Own settings', version: '1' }, agentCapabilities: { sessionCapabilities: { close: {} } }, authMethods: [] })
  else if (method === 'session/new') {
    const sessionId = `own-${sessions.size + 1}`
    sessions.set(sessionId, agent().opens)
    log({ new: sessionId })
    reply(id, { sessionId, configOptions: optionsOf(agent().opens) })
  } else if (method === 'session/set_config_option') {
    const takes = ignored >= (agent().ignores ?? 0)
    if (takes) sessions.set(params.sessionId, params.value); else ignored++
    log({ set: params.sessionId, value: params.value, takes })
    reply(id, { configOptions: optionsOf(sessions.get(params.sessionId)) })
  } else if (method === 'session/prompt') {
    log({ sent: params.sessionId, on: sessions.get(params.sessionId) })
    reply(id, { stopReason: 'end_turn' })
  } else if (id !== undefined) reply(id, {})
})
