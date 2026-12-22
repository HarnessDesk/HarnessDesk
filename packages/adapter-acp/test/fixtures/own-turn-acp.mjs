/**
 * An ACP agent that goes on after its prompt was answered. Each prompt's text
 * is a script, one step a line of JSON in an array: `update` sends a session
 * update, `own` the own-turn notification, `wait` waits, `answer` settles the
 * prompt, and `ask` puts a permission request and waits for its answer.
 *
 * OWN_TURNS=1 declares the own-turn extension; without it the agent is one
 * that says nothing about its turns, which is what plain ACP is. With it, a
 * cancel ends the turn it announced, unless OWN_TURNS_DEAF=1.
 *
 * OWN_TURNS_STORE=<file> keeps what was said, lists the conversation in
 * OWN_TURNS_CWD, and replays it on a load. The reports an own turn opened
 * with are replayed where they were, or left out with OWN_TURNS_UNSAID=1, as an agent that does not say them would.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const announces = process.env.OWN_TURNS === '1'
const store = process.env.OWN_TURNS_STORE
const keep = (sessionId, update) => { if (store) appendFileSync(store, `${JSON.stringify({ sessionId, update })}\n`) }
const kept = () => (store && existsSync(store) ? readFileSync(store, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [])
let opened = 0
const said = (text, meta) => ({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text }, ...(meta ? { _meta: { harnessdesk: meta } } : {}) })
const asks = new Map()
let stopped = false

const run = async (id, sessionId, steps) => {
  let answered = false
  for (const step of steps) {
    if (stopped && !step.anyway) continue
    if (step.wait) await wait(step.wait)
    else if (step.update) { keep(sessionId, step.update); send({ method: 'session/update', params: { sessionId, update: step.update } }) }
    else if (step.own) {
      for (const notice of step.own.notices ?? []) keep(sessionId, said(notice, { notice: true, ownTurn: true }))
      if (announces) send({ method: '_harnessdesk/turn/changed', params: { sessionId, ...step.own } })
    }
    else if (step.answer) { answered = true; send({ id, result: { stopReason: step.answer } }) }
    else if (step.ask) {
      const ask = `ask-${step.ask}`
      send({ id: ask, method: 'session/request_permission', params: {
        sessionId, toolCall: { toolCallId: step.ask, title: 'Publish', kind: 'execute', rawInput: { command: 'npm publish' } },
        options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
      } })
      await new Promise((resolve) => asks.set(ask, resolve))
    }
  }
  if (!answered) send({ id, result: { stopReason: stopped ? 'cancelled' : 'end_turn' } })
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (!method) { asks.get(id)?.(); asks.delete(id); return }
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { close: {}, ...(store ? { list: {} } : {}) } }, authMethods: [],
      ...(announces || store ? { _meta: { harnessdesk: { ...(announces ? { ownTurns: true } : {}), ...(store ? { completeReplay: true, readableHistory: true } : {}) } } } : {}) } })
  } else if (method === 'session/new') send({ id, result: { sessionId: `own-${process.pid}-${++opened}` } })
  else if (method === 'session/prompt') {
    stopped = false
    const text = params.prompt.map((block) => block.text ?? '').join('')
    let steps = [{ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `heard ${text}` } } }]
    try { steps = JSON.parse(text) } catch { /* Words, not a script. */ }
    keep(params.sessionId, said(text))
    void run(id, params.sessionId, steps)
  } else if (method === 'session/list' && store) {
    send({ id, result: { sessions: [...new Set(kept().map((line) => line.sessionId))].map((sessionId) => ({ sessionId, cwd: process.env.OWN_TURNS_CWD })) } })
  } else if (method === 'session/load' && store) {
    for (const { sessionId, update } of kept()) {
      if (sessionId !== params.sessionId) continue
      if (process.env.OWN_TURNS_UNSAID === '1' && update._meta?.harnessdesk?.ownTurn) continue
      send({ method: 'session/update', params: { sessionId: params.sessionId, update } })
    }
    send({ id, result: {} })
  } else if (method === 'session/cancel') {
    stopped = true
    keep(params.sessionId, said('Interrupted', { notice: true }))
    if (announces && process.env.OWN_TURNS_DEAF !== '1') send({ method: '_harnessdesk/turn/changed', params: { sessionId: params.sessionId, state: 'ended', stopReason: 'cancelled' } })
  } else if (method === 'session/close') send({ id, result: {} })
  else if (id !== undefined) send({ id, error: { code: -32601, message: 'Not supported' } })
})
