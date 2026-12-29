import { appendFileSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

// An agent with settings of its own: every conversation opens on what its file says until it is told otherwise. AGENT_FILE is read again
// for each request, so a test can change it, and AGENT_LOG has a line for each request that opened, set or sent something.
//   opens    what a conversation opens on, or null for an agent with no permissions control
//   home     what one in the home folder opens on instead
//   ignores  how many of the next settings it answers without taking them
//   plain    it lists plain modes, or a sandbox, or a switch, and says nothing of what each choice allows. `native` are the protocol's own modes,
//            for which it says where it stands each time it is told
//   models   what each next conversation runs, for an agent that lists its models
//   moves    what its permissions go to with a model, which it says only a while after it said yes
//   loads    it can open a conversation again, on what a new one opens on: it keeps nothing of it
//   lacks    the choices it does not list
//   network  where a second permission stands, for an agent that has one
// A folder can say any of these for the conversations in it, in a `.own.json` of its own.
const agent = () => JSON.parse(readFileSync(process.env.AGENT_FILE, 'utf8'))
const log = entry => appendFileSync(process.env.AGENT_LOG, `${JSON.stringify(entry)}\n`)
const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
const inFolder = cwd => { try { return JSON.parse(readFileSync(join(cwd, '.own.json'), 'utf8')) } catch { return {} } }
const sessions = new Map(), lacks = new Map(), networks = new Map()
const listed = (id, options) => [...options.map(one => one.options ? { ...one, options: one.options.filter(choice => !lacks.get(id)?.includes(choice.value)) } : one),
  ...networks.get(id) ? [{ id: 'network', name: 'Network', category: '_permissions', type: 'select', currentValue: networks.get(id), _meta: { harnessdesk: { carefulOrder: ['off', 'on'] } }, options: [{ value: 'off', name: 'Off' }, { value: 'on', name: 'On' }] }] : []]
let ignored = 0, opened = 0
const modes = ['default', 'code', 'yolo'].map(id => ({ id, name: id[0].toUpperCase() + id.slice(1) }))
const switchOf = value => [{ id: 'shield', name: 'Shield', type: 'boolean', currentValue: value === 'up', _meta: { harnessdesk: { recommendedValue: true } } }]
const optionsOf = value => value === null ? [] : agent().plain === 'switch' ? switchOf(value) : agent().plain === 'modes' ? [{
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
  if (method === 'initialize') reply(id, { protocolVersion: 1, agentInfo: { name: 'Own settings', version: '1' }, agentCapabilities: { ...(agent().loads ? { loadSession: true } : {}), sessionCapabilities: { close: {} } }, authMethods: [] })
  else if (method === 'session/new') {
    const sessionId = `own-${sessions.size + 1}`
    const { opens: elsewhere, home, plain, models, lacks: without, network } = { ...agent(), ...inFolder(params.cwd) }, opens = params.cwd === homedir() ? home ?? elsewhere : elsewhere
    sessions.set(sessionId, opens)
    lacks.set(sessionId, without)
    networks.set(sessionId, network)
    log({ new: sessionId })
    if (plain === 'native') return reply(id, { sessionId, modes: { currentModeId: opens, availableModes: modes } })
    reply(id, { sessionId, configOptions: listed(sessionId, optionsOf(opens)), ...(models ? { models: { currentModelId: models[opened++ % models.length],
      availableModels: [...new Set(models)].map(modelId => ({ modelId, name: modelId })) } } : {}) })
  } else if (method === 'session/load') {
    const { opens, models } = agent()
    sessions.set(params.sessionId, opens)
    log({ load: params.sessionId })
    reply(id, { configOptions: optionsOf(opens), models: { currentModelId: models[0], availableModels: [...new Set(models)].map(modelId => ({ modelId, name: modelId })) } })
  } else if (method === 'session/set_config_option') {
    const takes = ignored >= (agent().ignores ?? 0)
    if (takes) sessions.set(params.sessionId, params.value === true ? 'up' : params.value); else ignored++
    log({ set: params.sessionId, value: params.value, takes })
    reply(id, { configOptions: listed(params.sessionId, optionsOf(sessions.get(params.sessionId))) })
  } else if (method === 'session/set_model') {
    const to = agent().moves?.[params.modelId]
    log({ model: params.modelId })
    reply(id, {})
    if (!to) return
    setTimeout(() => {
      sessions.set(params.sessionId, to)
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'config_option_update', configOptions: optionsOf(to) } } })}\n`)
    }, 200)
  } else if (method === 'session/set_mode') {
    const takes = ignored >= (agent().ignores ?? 0)
    if (takes) sessions.set(params.sessionId, params.modeId); else ignored++
    log({ set: params.sessionId, value: params.modeId, takes })
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: sessions.get(params.sessionId) } } })}\n`)
    reply(id, null)
  } else if (method === 'session/close') {
    log({ closed: params.sessionId })
    reply(id, {})
  } else if (method === 'session/prompt') {
    log({ sent: params.sessionId, on: sessions.get(params.sessionId) })
    reply(id, { stopReason: 'end_turn' })
  } else if (id !== undefined) reply(id, {})
})
