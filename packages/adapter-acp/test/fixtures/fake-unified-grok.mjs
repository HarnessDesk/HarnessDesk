#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

if (['--version', 'version'].includes(process.argv[2])) {
  console.log('grok 2.0.6 (fixture, public 1.0.97) [unified]')
  process.exit(0)
}
if (process.argv.slice(2).join(' ') !== 'agent stdio') process.exit(2)
const sessions = new Map()
const pending = new Map()
let count = 0
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const reply = (id, result) => send({ id, result })
const refuse = (id, code, message, data) => send({ id, error: { code, message, data } })
const select = (id, category, currentValue, values) => ({
  id, name: id, category, type: 'select', currentValue,
  options: values.map(value => ({ value, name: value })),
})
const stateOf = state => ({
  models: { currentModelId: state.model, acceptsUnlistedModelIds: true, availableModels: [
    { modelId: 'auto', name: 'Auto' }, { modelId: 'fallback', name: 'Fallback' },
  ] },
  configOptions: [
    ...(process.env.FAKE_LEGACY_MODEL ? [] : [select('model', 'model', state.model, ['auto', 'grok-4.7'])]),
    select('reasoning_effort', 'thought_level', state.reasoning_effort, ['low', 'high']),
  ],
})
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params, result } = JSON.parse(line)
  if (process.env.FAKE_UNIFIED_LOG) appendFileSync(process.env.FAKE_UNIFIED_LOG, line + '\n')
  if (method === 'initialize') return reply(id, {
    protocolVersion: 1, agentInfo: { name: 'Grok Build', version: '2.0.6' },
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {}, close: {} },
      mcpCapabilities: { http: true, sse: true }, promptCapabilities: { image: true } },
    authMethods: [{ id: 'grok.com', name: 'Cursor', description: 'Sign in with Cursor' }],
  })
  if (method === 'session/list') return reply(id, { sessions: [] })
  if (method === 'session/load') {
    if (process.env.FAKE_UNIFIED_SIGNED_OUT) return refuse(id, -32000, 'Authentication required')
    if (params.sessionId === process.env.FAKE_KNOWN_CHAT) {
      const state = { model: 'auto', reasoning_effort: 'low' }
      sessions.set(params.sessionId, state)
      return reply(id, stateOf(state))
    }
    return refuse(id, Number(process.env.FAKE_LOAD_CODE ?? -32602), process.env.FAKE_LOAD_MESSAGE ?? 'Unknown session id',
      process.env.FAKE_LOAD_DATA && JSON.parse(process.env.FAKE_LOAD_DATA))
  }
  if (method === 'session/new') {
    if (process.env.FAKE_UNIFIED_SIGNED_OUT) return refuse(id, -32000, 'Authentication required')
    const sessionId = 'native-' + process.pid + '-' + ++count
    const state = { model: 'auto', reasoning_effort: 'low' }
    sessions.set(sessionId, state)
    return reply(id, { sessionId, ...stateOf(state) })
  }
  if (method === 'session/set_config_option' || method === 'session/set_model') {
    const state = sessions.get(params.sessionId)
    if (method === 'session/set_model') state.model = params.modelId
    else state[params.configId] = params.value
    return reply(id, stateOf(state))
  }
  if (method === 'session/prompt') {
    const request = 'permission-' + ++count
    pending.set(request, id)
    return send({ id: request, method: 'session/request_permission', params: {
      sessionId: params.sessionId, toolCall: { toolCallId: 'file', title: 'Edit a file', kind: 'edit' },
      options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow once' },
        { optionId: 'deny', kind: 'reject_once', name: 'Deny' }],
    } })
  }
  if (!method && pending.has(id) && result) {
    const prompt = pending.get(id)
    pending.delete(id)
    return reply(prompt, { stopReason: 'end_turn' })
  }
  if (method === 'session/close') return reply(id, {})
  if (method && id !== undefined) refuse(id, -32601, 'Method not found')
})
