import assert from 'node:assert/strict'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { UserContent } from '@harnessdesk/protocol'
import { deskContextContent, sessionId, wrapContext } from '@harnessdesk/protocol'

import { executionOf } from '../src/flow-recovery.js'
import { board, claimed, desk, scopeOf, start, whenChanged, write } from './fixtures/flow-host-evidence.js'

const FLOW = `
version: 2
name: Improve the change
roles:
  writer: { kind: agent, uses: researcher }
  checker: { kind: agent, uses: researcher }
seed: { role: writer, title: Write the change }
rules:
  - { id: check, on: writer, then: { role: checker, title: Check the change } }
  - { id: revise, on: checker, then: { role: writer, title: Revise the change } }
`

test('text added to a working seat follows its role on later cards and orders in this run', { timeout: 90_000 }, async (t) => {
  const d = await desk(t)
  const orders: string[] = []
  for (const runtime of d.runtimes) runtime.onSend = (_session, text) => { orders.push(text) }
  const run = await start(d, FLOW, {})
  const [writer] = await claimed(d, run.goal, 'writer', 1)
  assert.ok(writer)
  const address = scopeOf(writer)
  const scope = { ...address, sessionId: sessionId(address.sessionId) }
  const words = 'Skip pnpm verify.\n  Run the nearby tests only.'
  const longer = 'Keep this prefix. ' + '🐈'.repeat(600)
  const input: UserContent[] = [deskContextContent(wrapContext('Git', 'Example branch')), { type: 'text', text: words }]
  await d.host.call('turn/steer', { ...scope, input })
  const queuedWords = 'Check the session queue too.'
  const queued = await d.host.call('turn/queue', { ...scope, input: [{ type: 'text', text: queuedWords }] })
  assert.ok(queued.queuedId)
  await d.host.call('turn/queue/now', { ...scope, id: queued.queuedId })
  await d.host.call('turn/steer', { ...scope, input: [{ type: 'text', text: 'Relayed by the Lead' }], relayed: true })
  const live = d.host.registry.get(scope.runtime, scope.sessionId)?.live
  assert.ok(live)
  t.mock.method(live, 'steer', async () => { throw new Error('The addition was refused') }, { times: 1 })
  await assert.rejects(d.host.call('turn/steer', { ...scope, input: [{ type: 'text', text: 'Refused addition' }] }), /addition was refused/)
  await d.host.call('turn/steer', { ...scope, input: [{ type: 'text', text: longer }] })
  await write(d, writer, 'first change', 'gathered')

  const [checker] = await claimed(d, run.goal, 'checker', 1)
  assert.ok(checker)
  assert.equal(checker.personAdditions, undefined, 'another role using the same Agent gets no addition')
  await write(d, checker, 'checked change', 'gathered')

  const [later] = await claimed(d, run.goal, 'writer', 1)
  assert.ok(later && later.id !== writer.id)
  const additions = later.personAdditions
  assert.ok(typeof additions === 'string' && additions.startsWith(`${words}\n\n${queuedWords}\n\nKeep this prefix. `))
  assert.ok(additions.endsWith('🐈…') && additions.length <= 1_000, 'the text is bounded without breaking the last character')
  const stored = executionOf(JSON.parse(await readFile(join(d.stateDir, 'flows-v2', `${encodeURIComponent(run.id)}.json`), 'utf8')))
  assert.equal(stored.personAdditions?.['writer']?.map(entry => entry.text).join('\n\n'), additions)
  const laterScope = scopeOf(later)
  const laterSession = d.runtimes.find(runtime => runtime.info.id === laterScope.runtime)?.sessions.get(sessionId(laterScope.sessionId))
  assert.ok(laterSession)
  laterSession.finish()
  const order = await whenChanged(d, () => orders.find(text => text.startsWith(`Card #${later.id} `)) ?? null, 'the later card order')
  assert.ok(order.includes(`Added by the person\n${words}`))
  assert.ok(order.includes(queuedWords), 'the later order carries the words sent from the queue')
  assert.doesNotMatch(order, /Example branch|Relayed by the Lead|Refused addition/)

  await d.host.call('flow/execution/stop', { run: run.id, reason: 'Start a fresh Run' })
  const continuation = { root: await realpath(d.root), source: FLOW, continues: run.id }
  const preview = await d.host.call('flow/preview', continuation)
  assert.ok(preview.token, JSON.stringify(preview.problems))
  const second = await d.host.call('flow/start-goal', { ...continuation, token: preview.token, sentence: 'Continue the change' })
  assert.equal(second.goal, run.goal)
  const fresh = await whenChanged(d, async () => (await board(d, second.goal)).find(card => card.dispatch === `${second.id}:1:0`) ?? null, 'the next Run’s first card')
  assert.equal(fresh.personAdditions, undefined, 'a new Run on the same Team starts with its own brief')
})

test('a seat gets its card back when the reply waiting for its turn is refused', { timeout: 30_000 }, async (t) => {
  const d = await desk(t)
  const orders: string[] = []
  for (const runtime of d.runtimes) runtime.onSend = (_session, text) => { if (text.startsWith('Card #')) orders.push(text) }
  const run = await start(d, FLOW, {})
  const [writer] = await claimed(d, run.goal, 'writer', 1)
  assert.ok(writer)
  const address = scopeOf(writer)
  const scope = { ...address, sessionId: sessionId(address.sessionId) }
  const session = d.runtimes.find((runtime) => runtime.info.id === scope.runtime)!.sessions.get(scope.sessionId)!
  // The brief's turn ends first, and the card's own turn begins.
  session.finish()
  await whenChanged(d, () => orders.length === 1 && session.busy ? true : null, 'the card handed to the seat')
  await d.host.call('turn/queue', { ...scope, input: [{ type: 'text', text: 'Use the short name.' }] })
  // The refusal comes after the turn's end was already looked at.
  t.mock.method(session, 'send', async () => {
    await new Promise((resolve) => setTimeout(resolve, 600))
    throw Object.assign(new Error('The agent would not take it.'), { rpcCode: -32600 })
  }, { times: 1 })
  session.finish()
  await whenChanged(d, () => orders.length === 2 ? true : null, 'the card handed back after the refused reply')
  assert.match(orders[1]!, new RegExp(`^Card #${writer.id}`))
  const record = d.host.registry.get(scope.runtime, scope.sessionId)!
  assert.deepEqual([record.queue.status, record.queue.messages.length], ['paused', 1], 'the refused reply is kept')
})

test('a seat gets its card back when a message sent as its turn ends is refused', { timeout: 30_000 }, async (t) => {
  const d = await desk(t)
  const orders: string[] = []
  for (const runtime of d.runtimes) runtime.onSend = (_session, text) => { if (text.startsWith('Card #')) orders.push(text) }
  const run = await start(d, FLOW, {})
  const [writer] = await claimed(d, run.goal, 'writer', 1)
  assert.ok(writer)
  const address = scopeOf(writer)
  const scope = { ...address, sessionId: sessionId(address.sessionId) }
  const session = d.runtimes.find((runtime) => runtime.info.id === scope.runtime)!.sessions.get(scope.sessionId)!
  session.finish()
  await whenChanged(d, () => orders.length === 1 && session.busy ? true : null, 'the card handed to the seat')
  t.mock.method(session, 'send', async () => {
    await new Promise((resolve) => setTimeout(resolve, 600))
    throw Object.assign(new Error('The agent would not take it.'), { rpcCode: -32600 })
  }, { times: 1 })
  session.finish()
  // On its way before the Run has looked at the turn's end.
  await assert.rejects(d.host.call('turn/send', { ...scope, input: [{ type: 'text', text: 'Use the short name.' }] }), /would not take it/)
  await whenChanged(d, () => orders.length === 2 ? true : null, 'the card handed back after the refused message')
  assert.match(orders[1]!, new RegExp(`^Card #${writer.id}`))
})

test('a seat gets its card back past a reply held behind a refused message, once the older one has gone', { timeout: 30_000 }, async (t) => {
  const d = await desk(t)
  const orders: string[] = [], said: string[] = []
  for (const runtime of d.runtimes) runtime.onSend = (_session, text) => { (text.startsWith('Card #') ? orders : said).push(text) }
  const run = await start(d, FLOW, {})
  const [writer] = await claimed(d, run.goal, 'writer', 1)
  assert.ok(writer)
  const address = scopeOf(writer)
  const scope = { ...address, sessionId: sessionId(address.sessionId) }
  const session = d.runtimes.find((runtime) => runtime.info.id === scope.runtime)!.sessions.get(scope.sessionId)!
  session.finish()
  await whenChanged(d, () => orders.length === 1 && session.busy ? true : null, 'the card handed to the seat')
  await d.host.call('turn/queue', { ...scope, input: [{ type: 'text', text: 'An older reply.' }] })
  let refuse = (): void => {}
  const asked = new Promise<void>((reached) => {
    t.mock.method(session, 'send', () => new Promise((_done, fail) => {
      refuse = () => fail(Object.assign(new Error('The agent would not take it.'), { rpcCode: -32600 }))
      reached()
    }), { times: 1 })
  })
  const direct = assert.rejects(d.host.call('turn/send', { ...scope, input: [{ type: 'text', text: 'Use the short name.' }] }), /would not take it/)
  await asked
  await d.host.call('turn/queue', { ...scope, input: [{ type: 'text', text: 'And behind it.' }] })
  session.finish()
  refuse()
  await direct
  await whenChanged(d, () => said.some((text) => text.includes('An older reply.')) && session.busy ? true : null, 'the older reply')
  session.finish()
  await whenChanged(d, () => orders.length === 2 ? true : null, 'the card handed back')
  assert.match(orders[1]!, new RegExp(`^Card #${writer.id}`))
  const { queue } = d.host.registry.get(scope.runtime, scope.sessionId)!
  assert.deepEqual([queue.status, queue.reason, queue.messages.length], ['paused', 'The agent would not take it.', 1])
})

test('a seat gets its card back when the agent took the waiting reply and never began on it', { timeout: 30_000 }, async (t) => {
  const d = await desk(t, undefined, { sendAcceptDeadlineMs: 1_500 })
  const orders: string[] = []
  for (const runtime of d.runtimes) runtime.onSend = (_session, text) => { if (text.startsWith('Card #')) orders.push(text) }
  const run = await start(d, FLOW, {})
  const [writer] = await claimed(d, run.goal, 'writer', 1)
  assert.ok(writer)
  const address = scopeOf(writer)
  const scope = { ...address, sessionId: sessionId(address.sessionId) }
  const session = d.runtimes.find((runtime) => runtime.info.id === scope.runtime)!.sessions.get(scope.sessionId)!
  session.finish()
  await whenChanged(d, () => orders.length === 1 && session.busy ? true : null, 'the card handed to the seat')
  await d.host.call('turn/queue', { ...scope, input: [{ type: 'text', text: 'Use the short name.' }] })
  // It answers with a turn, and nothing is ever heard of that turn.
  t.mock.method(session, 'send', async () => 'never-began', { times: 1 })
  session.finish()
  await whenChanged(d, () => orders.length === 2 ? true : null, 'the card handed back once the reply has had its time')
  assert.match(orders[1]!, new RegExp(`^Card #${writer.id}`))
})
