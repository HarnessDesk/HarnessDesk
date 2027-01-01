#!/usr/bin/env node
/**
 * A scripted ACP agent that keeps every conversation in a file of its own and replays it when it is opened again, the
 * way the Claude bridge does: it says which file that is (`sourceTranscript`) and vouches that a replay is whole
 * (`completeReplay`). RECORDING_ACP_PLAIN=1 says neither, as most agents do.
 *
 * RECORDING_ACP_POORER=1 keeps less than it says, as the real ones do: each answer comes after a step whose whole output is
 * told and recorded as "[cut]", and, unless the words begin with "plain", after a thought that is not recorded at all.
 *
 * "slowly" in a prompt takes 200 ms before each thing it tells, so its turn is seen running.
 * "permission" in a prompt asks to run a command first. Anything is answered with `Heard: <words>`, a yes with `Heard: yes`.
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const folder = process.env.RECORDING_ACP_STORE, plain = process.env.RECORDING_ACP_PLAIN === '1', poorer = process.env.RECORDING_ACP_POORER === '1'
mkdirSync(folder, { recursive: true })
const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const fileOf = id => join(folder, `${id}.jsonl`)
const recorded = id => existsSync(fileOf(id)) ? readFileSync(fileOf(id), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
const answers = new Map()
let request = 1000, opened = 0

const tell = (sessionId, update, keep = update) => {
  if (keep) appendFileSync(fileOf(sessionId), `${JSON.stringify(keep)}\n`)
  send({ method: 'session/update', params: { sessionId, update } })
}

const prompt = async (id, { sessionId, prompt: parts }) => {
  const words = parts.filter(part => part.type === 'text').map(part => part.text).join('\n'), at = recorded(sessionId).length
  let heard = words.replace(/<context [\s\S]*?<\/context>\s*/g, '').trim()
  appendFileSync(fileOf(sessionId), `${JSON.stringify({ sessionUpdate: 'user_message_chunk', messageId: `m-${at}`, content: { type: 'text', text: words } })}\n`)
  if (/permission/i.test(heard) && !heard.startsWith('I declined')) {
    const toolCallId = `call-${at}`, asked = ++request
    tell(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: 'ls /private/etc', kind: 'execute', status: 'pending', rawInput: { command: 'ls /private/etc' } })
    const answer = new Promise(resolve => answers.set(asked, resolve))
    send({ id: asked, method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId, title: 'ls /private/etc', kind: 'execute', rawInput: { command: 'ls /private/etc' } },
      options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] } })
    const allowed = (await answer)?.outcome?.optionId === 'yes'
    if (allowed) heard = 'yes'
    tell(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: allowed ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: allowed ? 'hosts' : 'The person declined.' } }] })
  }
  const slowly = /slowly/.test(heard), pause = () => new Promise(resolve => setTimeout(resolve, 200))
  if (poorer) {
    if (slowly) await pause()
    if (!heard.startsWith('plain')) tell(sessionId, { sessionUpdate: 'agent_thought_chunk', messageId: `t-${at}`, content: { type: 'text', text: `Thought: ${heard}` } }, false)
    const toolCallId = `toolu_${randomUUID()}`, done = text => ({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text } }] })
    if (slowly) await pause()
    tell(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: `run ${heard}`, kind: 'execute', status: 'pending', rawInput: { command: `run ${heard}` } })
    if (slowly) await pause()
    tell(sessionId, done(`Whole output of ${heard}`), done('[cut]'))
  }
  if (slowly) await pause()
  tell(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: `a-${at}`, content: { type: 'text', text: `Heard: ${heard}` } })
  send({ id, result: { stopReason: 'end_turn' } })
}

createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params, result } = JSON.parse(line)
  if (method === undefined) { answers.get(id)?.(result); answers.delete(id); return }
  if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentInfo: { name: 'recording-acp', version: '1.0.0' }, authMethods: [],
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {}, close: {} } },
    ...(plain ? {} : { _meta: { harnessdesk: { sourceTranscript: true, completeReplay: true } } }) } })
  else if (method === 'session/new') send({ id, result: { sessionId: `kept-${process.pid}-${++opened}` } })
  else if (method === 'session/list') send({ id, result: { sessions: [] } })
  else if (method === '_harnessdesk/session/source') {
    const path = fileOf(params.sessionId), facts = existsSync(path) ? statSync(path) : null
    send({ id, result: { source: facts && { path, mtimeMs: facts.mtimeMs, size: facts.size } } })
  } else if (method === 'session/load') {
    for (const update of recorded(params.sessionId)) tell(params.sessionId, update, false)
    send({ id, result: {} })
  } else if (method === 'session/prompt') void prompt(id, params)
  else if (id !== undefined) send({ id, result: {} })
})
