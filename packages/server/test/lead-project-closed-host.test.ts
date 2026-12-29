import assert from 'node:assert/strict'
import { test } from 'node:test'
import { leadAgentDesk } from './fixtures/lead-agent-desk.js'

/** The disk was replaced: the Lead's project is at its old path, as another folder. */
const REPLACE = `
  const { renameSync, mkdirSync } = await import('node:fs')
  const replace = path => { renameSync(path, path + '-before'); mkdirSync(path) }
  const shown = window => ({ reason: window.waitReason, detail: window.failure?.detail ?? null, wayOut: window.wayOut, stage: window.stage, inFlight: window.requestInFlight })
  const words = window => window.thread.messages.map(one => one.text)
`
const DETAIL = "Dex's project folder needs to be opened again on this computer."
const CLOSED = { reason: 'lead-request-project-closed', detail: DETAIL, wayOut: null, stage: 'you-blocked', inFlight: false }
const logged = (log: string, what: string) => log.split('\n').filter(line => line.includes(what)).length

test('a Lead whose project folder is another one now asks for it to be opened, starts no turn, and goes on once it is', { timeout: 120_000 }, async () => {
  const { out, log } = await leadAgentDesk({ turns: [[{ say: 'Hello.' }], [{ call: 'chat_list' }, { say: 'Here they are.' }]], script: `${REPLACE}
    await ask('hello')
    await close(made)
    replace(project)
    made = await open(); desk = made.host
    const before = await thread()
    out.start = shown(before); out.turns = turns()
    out.sent = await codes(() => say('list my chats'))
    out.resumed = await codes(async () => desk.call('lead/resume', { expectedRevision: (await thread()).revision }))
    await sleep(1500)
    const still = await thread()
    out.still = shown(still); out.turnsStill = turns(); out.words = words(still)
    out.whereabouts = (await desk.call('workspace/locate', { paths: [project] }))[0].state
    await desk.call('workspace/open', { path: project })
    out.opened = shown(await thread())
    out.answer = words(await ask('list my chats')).at(-1)
    out.chats = shown(await thread()).reason
  ` })
  assert.deepEqual(out['start'], CLOSED, 'it says so as soon as the desk is up')
  assert.equal(out['sent'], 'lead-project-closed')
  assert.equal(out['resumed'], 'lead-project-closed')
  assert.deepEqual(out['still'], CLOSED)
  assert.equal(out['turnsStill'], out['turns'], 'no model turn started')
  assert.ok(!out['words'].includes('list my chats'), 'the message stays where it was written')
  assert.equal(out['whereabouts'], 'changed', 'the desk never opened the folder itself')
  assert.notEqual(out['opened'].reason, 'lead-request-project-closed')
  assert.equal(out['answer'], 'Here they are.')
  assert.equal(out['chats'], null)
  assert.equal(logged(log, 'Lead project folder is not open here'), 1, 'the reason is logged once')
  assert.match(log, /Lead project folder is not open here.*"folder":"changed"/)
  assert.doesNotMatch(log.split('\n').find(line => line.includes('Lead project folder is not open here'))!, /\/project/)
})

test('a folder that changes during a reply ends it at the first refusal, and opening the folder goes on by itself', { timeout: 120_000 }, async () => {
  const { out, heard } = await leadAgentDesk({ turns: [[{ wait: 1500, call: 'chat_list' }, { call: 'chat_list' }, { say: 'Here they are.' }]], script: `${REPLACE}
    await thread(); await say('list my chats')
    await until(() => turns() === 1)
    replace(project)
    const parked = await settled(window => !window.requestInFlight && window.waitReason !== null)
    out.parked = shown(parked); out.turns = turns()
    await desk.call('workspace/open', { path: project })
    const after = await settled(window => !window.requestInFlight && words(window).includes('Here they are.'))
    out.after = shown(after).reason
  ` })
  assert.deepEqual(out['parked'], CLOSED)
  assert.equal(out['turns'], 1)
  assert.equal(out['after'], null)
  const [refused, listed, ...more] = heard.filter(one => one.event === 'answer').map(one => JSON.stringify(one.result))
  assert.match(refused!, /your project folder is not open on this computer/)
  assert.match(refused!, /The person has opened your project folder again/, 'it reads the refusal together with what became of it')
  assert.doesNotMatch(listed!, /not open|Tool failed|Tool refused/)
  assert.equal(more.length, 0, 'one refusal, not three')
})
