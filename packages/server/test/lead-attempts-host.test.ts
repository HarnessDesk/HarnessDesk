import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import test from 'node:test'
import { leadChatHandleOf, leadWorkCards } from '@harnessdesk/lead'
import type { LeadWorkBoard } from '@harnessdesk/protocol'
import { rig, type Rig } from './fixtures/lead-attempts-rig.js'

type Card = { id: string, stage: string, fact?: string, stoppedBy?: string }
const card = async (r: Rig, id: string, done: (card: Card) => boolean): Promise<Card> => {
  for (let tries = 0; tries < 100; tries++) {
    const found = (await r.host.call('lead/work/list', {})).items.find(item => item.id === id) as Card | undefined
    if (found && done(found)) return found
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return (await r.host.call('lead/work/list', {})).items.find(item => item.id === id) as Card
}
const stopped = (found: Card) => found.stage === 'stopped'
const session = (r: Rig, id: string) => r.runtime.sessions.get(id.slice(id.indexOf(':') + 1))!
/** The window's door: the rail's Work menu Stop sends the same interrupt as the chat's own composer. */
const windowStop = (r: Rig, id: string) => r.host.call('turn/interrupt', { runtime: id.slice(0, id.indexOf(':')) as never, sessionId: id.slice(id.indexOf(':') + 1) as never })
const approveRetry = async (r: Rig, item: string, attempt: string) => {
  const handle = leadChatHandleOf(r.journal.state.chatHandles, attempt) ?? 'the existing chat'
  const question = `Start another chat for "Fix the stalled build a game task" instead of continuing ${handle}?`
  await r.journal.appendReply(question, undefined, { question, retryOf: { item, attempt }, startsMarked: true,
    options: [{ id: 'start', label: 'Start another chat', starts: true }, { id: 'later', label: 'Not now' }], recommended: 'later' })
  await r.answer('Start another chat')
}

test('#2145: an explicit second attempt at open work waits for the person to answer', async t => {
  const r = await rig(t)
  await r.personWrites('Fix the stalled build a game task')
  const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
  const { id, ledgerItem } = first.value as { id: string; ledgerItem: string }
  assert.ok(session(r, id))
  const before = r.runtime.sessions.size
  const duplicate = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)' } })
  assert.match((duplicate.value as { problem?: string }).problem ?? '', /open work/)
  assert.equal(r.runtime.sessions.size, before)
  const retry = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem } })
  assert.match((retry.value as { problem?: string }).problem ?? '', /ask/i, JSON.stringify(retry.value))
  assert.equal(r.runtime.sessions.size, before, 'no second chat before a question and answer')
})

for (const state of ['open', 'person-stopped'] as const) {
  test(`#2145 R2: a duplicate without an item prescribes an actionable bound question for ${state} work`, async t => {
    const r = await rig(t)
    await r.personWrites('Fix the stalled build a game task')
    const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
    const { id, ledgerItem } = first.value as { id: string; ledgerItem: string }
    if (state === 'person-stopped') { await windowStop(r, id); await card(r, ledgerItem, stopped) }
    const duplicate = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', cause: 'person' } })
    const problem = (duplicate.value as { problem?: string }).problem ?? ''
    const match = problem.match(/Ask the person ("(?:[^"\\]|\\.)*") with options/)
    assert.ok(match, `refusal must prescribe the canonical question: ${JSON.stringify(duplicate)}`)
    assert.ok(problem.includes(`retryOf { item: ${JSON.stringify(ledgerItem)}, attempt: ${JSON.stringify(id)} }`), problem)
    assert.match(problem, /id: start, starts: true/)
    assert.match(problem, /id: later.*recommended: later/)
    if (state === 'person-stopped') assert.match(problem, /stopped once/)
    const question = JSON.parse(match[1]!) as string
    await r.journal.appendReply(question, undefined, { question, retryOf: { item: ledgerItem, attempt: id }, startsMarked: true,
      options: [{ id: 'start', label: 'Start another chat', starts: true }, { id: 'later', label: 'Not now' }], recommended: 'later' })
    await r.answer('Start another chat')
    const second = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem } })
    assert.ok((second.value as { id?: string }).id, JSON.stringify(second.value))
    assert.equal((second.value as { ledgerItem?: string }).ledgerItem, ledgerItem)
    assert.equal(r.runtime.sessions.size, 2)
    const third = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (third attempt)', ledgerItem } })
    assert.ok((third.value as { problem?: string }).problem, 'the answer admits only one retry')
  })
}

test('#2145: an explicit item cannot avoid asking by changing the title or project', async t => {
  const r = await rig(t)
  const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
  const item = (first.value as { ledgerItem: string }).ledgerItem
  const retitled = await r.execute({ method: 'lead/chat/start', params: { text: 'Proceed with this task', ledgerItem: item } })
  assert.ok((retitled.value as { problem?: string }).problem, JSON.stringify(retitled.value))
  assert.equal(r.runtime.sessions.size, 1, 'a changed title does not create a second chat')
  const distinct = await r.execute({ method: 'lead/chat/start', params: { text: 'Update the release notes' } })
  assert.ok((distinct.value as { id?: string }).id, 'distinct work without an item remains a fresh start')
  await r.stop()
  const { makeRepo } = await import('./fixtures/evidence-desk.js')
  const other = await rig(t, { stateDir: r.stateDir, records: r.records, repo: await makeRepo('hd-lead-other-project-') })
  const elsewhere = await other.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem: item } })
  assert.ok((elsewhere.value as { problem?: string }).problem, JSON.stringify(elsewhere.value))
  assert.equal(other.runtime.sessions.size, 0, 'changing projects does not grant a repeat')
})

test('#2145: an answered retry question permits only one new attempt', async t => {
  const r = await rig(t)
  await r.personWrites('Fix the stalled build a game task')
  const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
  const { id, handle, ledgerItem } = first.value as { id: string; handle: string; ledgerItem: string }
  const question = `Start another chat for "Fix the stalled build a game task" instead of continuing ${handle}?`
  const ask = { question, retryOf: { item: ledgerItem, attempt: id }, startsMarked: true as const,
    options: [{ id: 'start', label: 'Start another chat', starts: true as const }, { id: 'later', label: 'Not now' }], recommended: 'later' }
  await r.journal.appendReply(question, undefined, ask)
  await r.answer('I pick Start another chat')
  const second = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem } })
  assert.ok((second.value as { id?: string }).id, JSON.stringify(second.value))
  const count = r.runtime.sessions.size
  const third = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (third attempt)', ledgerItem } })
  assert.ok((third.value as { problem?: string }).problem, JSON.stringify(third.value))
  assert.equal(r.runtime.sessions.size, count)
})

test('#2145: an unrelated or negative answer cannot authorize a retry', async t => {
  const r = await rig(t)
  await r.personWrites('Fix the stalled build a game task')
  const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
  const { id, handle, ledgerItem } = first.value as { id: string; handle: string; ledgerItem: string }
  const options = [{ id: 'start', label: 'Start another chat', starts: true as const }, { id: 'later', label: 'Not now' }]
  const question = `Start another chat for "Fix the stalled build a game task" instead of continuing ${handle}?`
  await assert.rejects(r.journal.appendReply('Start unrelated work?', undefined, { question: 'Start unrelated work?', options, recommended: 'later', startsMarked: true,
    retryOf: { item: ledgerItem, attempt: id } }), /retry question/i)
  await assert.rejects(r.journal.appendReply(question, undefined, { question, options, recommended: 'start', startsMarked: true,
    retryOf: { item: ledgerItem, attempt: id } }), /retry question/i, 'the start option must not be recommended')
  await r.journal.appendReply('Start unrelated work?', undefined, { question: 'Start unrelated work?', options, recommended: 'later', startsMarked: true })
  await r.answer('Start another chat')
  const retry = () => r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem } })
  assert.ok(((await retry()).value as { problem?: string }).problem)
  await r.journal.appendReply(question, undefined, { question, options, recommended: 'later', startsMarked: true, retryOf: { item: ledgerItem, attempt: id } })
  await r.answer('Not now')
  assert.ok(((await retry()).value as { problem?: string }).problem)
  assert.equal(r.runtime.sessions.size, 1)
})

test('#2145: concurrent retries cannot spend one answer twice', async t => {
  const r = await rig(t)
  await r.personWrites('Fix the stalled build a game task')
  const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
  const { id, handle, ledgerItem } = first.value as { id: string; handle: string; ledgerItem: string }
  const question = `Start another chat for "Fix the stalled build a game task" instead of continuing ${handle}?`
  await r.journal.appendReply(question, undefined, { question, retryOf: { item: ledgerItem, attempt: id }, startsMarked: true,
    options: [{ id: 'start', label: 'Start another chat', starts: true }, { id: 'later', label: 'Not now' }], recommended: 'later' })
  await r.answer('Start another chat')
  const start = () => r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem } })
  const results = await Promise.all([start(), start()])
  assert.equal(results.filter(one => !!(one.value as { id?: string } | undefined)?.id).length, 1, JSON.stringify(results))
  assert.equal(r.runtime.sessions.size, 2)
})

test('#2145: a retry answer has to commit and name the current attempt', async t => {
  const r = await rig(t)
  await r.personWrites('Fix the stalled build a game task')
  const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
  const { id, handle, ledgerItem } = first.value as { id: string; handle: string; ledgerItem: string }
  const question = `Start another chat for "Fix the stalled build a game task" instead of continuing ${handle}?`
  const options = [{ id: 'start', label: 'Start another chat', starts: true as const }, { id: 'later', label: 'Not now' }]
  const retry = () => r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem } })
  await assert.rejects(r.journal.appendReply(question, undefined, { question, options, recommended: 'later', startsMarked: true, retryOf: { item: ledgerItem, attempt: 'fake:wrong' } }), /retry question/i)
  assert.ok(((await retry()).value as { problem?: string }).problem, 'a question for another attempt is not accepted')
  await r.journal.appendReply(question, undefined, { question, options, recommended: 'later', startsMarked: true, retryOf: { item: ledgerItem, attempt: id } })
  await r.host.leadPresence.observe()
  const finish = await r.host.leadPresence.beforeSend(undefined, 'Start another chat')
  await r.personWrites('Start another chat')
  assert.ok(((await retry()).value as { problem?: string }).problem, 'the answer is not committed while send is pending')
  await finish?.(false)
  assert.ok(((await retry()).value as { problem?: string }).problem, 'a failed answer never grants consent')
  assert.equal(r.runtime.sessions.size, 1)
})

test('#2145: a retry spent before an uncertain create stays spent after Host restart', async t => {
  const r = await rig(t)
  await r.personWrites('Fix the stalled build a game task')
  const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
  const { id, handle, ledgerItem } = first.value as { id: string; handle: string; ledgerItem: string }
  const question = `Start another chat for "Fix the stalled build a game task" instead of continuing ${handle}?`
  await r.journal.appendReply(question, undefined, { question, retryOf: { item: ledgerItem, attempt: id }, startsMarked: true,
    options: [{ id: 'start', label: 'Start another chat', starts: true }, { id: 'later', label: 'Not now' }], recommended: 'later' })
  await r.answer('Start another chat')
  r.runtime.createSession = async () => { throw new Error('controlled uncertain create') }
  await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem } })
  await r.stop()
  const restarted = await rig(t, r)
  const disk = JSON.parse(readFileSync(`${restarted.stateDir}/lead/work.json`, 'utf8')) as { items: { id: string; retryConsumed?: string }[] }
  assert.ok(disk.items.find(item => item.id === ledgerItem)?.retryConsumed, 'the consumed receipt survives Host restart')
  const again = await restarted.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem } })
  assert.equal(again.outcome, 'denied', 'the journal also holds an uncertain dispatch for recovery')
  assert.equal(restarted.runtime.sessions.size, 0)
})

test('#2145: a committed retry answer remains bound after Host restart', async t => {
  const r = await rig(t)
  await r.personWrites('Fix the stalled build a game task')
  const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
  const { id, handle, ledgerItem } = first.value as { id: string; handle: string; ledgerItem: string }
  const question = `Start another chat for "Fix the stalled build a game task" instead of continuing ${handle}?`
  await r.journal.appendReply(question, undefined, { question, retryOf: { item: ledgerItem, attempt: id }, startsMarked: true,
    options: [{ id: 'start', label: 'Start another chat', starts: true }, { id: 'later', label: 'Not now' }], recommended: 'later' })
  await r.answer('Start another chat')
  await r.stop()
  const restarted = await rig(t, r)
  await restarted.host.leadPresence.observe()
  restarted.runtime.reserveSessionIds(1)
  const result = await restarted.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem } })
  assert.ok((result.value as { id?: string } | undefined)?.id, JSON.stringify(result))
  assert.equal(restarted.runtime.sessions.size, 1)
})

test('#2145: a stop invalidates an earlier unspent retry answer for the same chat', async t => {
  const r = await rig(t)
  await r.personWrites('Fix the stalled build a game task')
  const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
  const { id, ledgerItem } = first.value as { id: string; ledgerItem: string }
  await approveRetry(r, ledgerItem, id)
  await windowStop(r, id)
  await card(r, ledgerItem, stopped)
  const second = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem } })
  assert.ok((second.value as { problem?: string }).problem, JSON.stringify(second.value))
  assert.equal(r.runtime.sessions.size, 1)
})

test('#2108: a stop from the window or the phone on a later attempt under the same item is the person\'s, and the Lead\'s cards say so', async t => {
  const r = await rig(t)
  const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
  assert.equal(first.outcome, 'succeeded')
  const { id: one, ledgerItem: item } = first.value as { id: string, ledgerItem: string }
  assert.ok(session(r, one))
  await windowStop(r, one)
  let found = await card(r, item, stopped)
  assert.equal(found.stoppedBy, 'person', 'the window\'s stop is the person\'s')
  assert.equal(found.fact, 'Stopped: the person stopped its chat')

  // Another attempt under the same item, once the host asked and the person said to start it (#2145), which they stop
  // from the phone's work list.
  assert.ok(((await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem: item } })).value as { problem?: string }).problem)
  await approveRetry(r, item, one)
  const second = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem: item } })
  assert.equal(second.outcome, 'succeeded', JSON.stringify(second.value))
  const two = (second.value as { id: string }).id
  found = await card(r, item, one => one.stage !== 'stopped')
  await r.host.call('workspace/stop', { id: two })
  found = await card(r, item, stopped)
  assert.equal(found.stoppedBy, 'person', 'the second attempt\'s stop is the person\'s too')
  assert.equal(found.fact, 'Stopped: the person stopped its chat')

  // What the Lead reads on every request names who stopped it, so it never says it does not know.
  const block = leadWorkCards(await r.host.call('lead/work/list', {}), Date.now())!
  assert.match(block, new RegExp(`${item} \\[stopped\\][^\\n]*stopped by the person`), block)
})

/** Two attempts under one item, each stopped by the person from the window. Returns the item and the second chat. */
const twiceStopped = async (r: Rig): Promise<{ item: string, last: string }> => {
  const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
  const { id: one, ledgerItem: item } = first.value as { id: string, ledgerItem: string }
  await windowStop(r, one)
  await card(r, item, stopped)
  // One stop already asks first (#2145): the host refuses once, then the person says to start again.
  assert.ok(((await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem: item } })).value as { problem?: string }).problem)
  await approveRetry(r, item, one)
  const second = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem: item } })
  const last = (second.value as { id: string }).id
  await card(r, item, found => found.stage !== 'stopped')
  await windowStop(r, last)
  await card(r, item, stopped)
  return { item, last }
}

test('#2108: a third attempt at an item stopped twice is refused until the person answers, even when the person asked for it', async t => {
  const r = await rig(t)
  const { item, last } = await twiceStopped(r)
  await r.personWrites('Try the build task again')
  const chats = r.runtime.sessions.size
  const refused = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (third attempt)', ledgerItem: item } })
  const problem = (refused.value as { problem?: string }).problem
  assert.ok(problem, `the host refuses the third attempt: ${JSON.stringify(refused.value)}`)
  assert.equal(r.runtime.sessions.size, chats, 'no chat was started')
  assert.match(problem, /stopped twice/)
  assert.match(problem, /the person stopped/)
  assert.match(problem, new RegExp(last.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'it names the last chat, to continue')
  assert.match(problem, /continue/i); assert.match(problem, /fresh/i); assert.match(problem, /drop/i)
  // Asking again without the person answering is refused again: the guard is the host's, not the instruction's.
  const again = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (third attempt)', ledgerItem: item } })
  assert.ok((again.value as { problem?: string }).problem)
  // A new title for the same work is the same item: refused the same way, never a way around the guard.
  const renamed = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task again', cause: 'person' } })
  assert.ok((renamed.value as { problem?: string }).problem, JSON.stringify(renamed))
  // The person answers: start fresh. The next attempt goes ahead under the same item.
  await approveRetry(r, item, last)
  const third = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (third attempt)', ledgerItem: item } })
  assert.equal(typeof (third.value as { id?: string }).id, 'string', JSON.stringify(third.value))
  assert.equal((third.value as { ledgerItem?: string }).ledgerItem, item)
})

test('#2108: the stops ride the card, so the rail and the phone can say who stopped each attempt', async t => {
  const r = await rig(t)
  const { item } = await twiceStopped(r)
  const found = await card(r, item, stopped) as Card & { stops?: { by?: string }[] }
  assert.deepEqual(found.stops?.map(stop => stop.by), ['person', 'person'])
  const block = leadWorkCards(await r.host.call('lead/work/list', {}), Date.now())!
  assert.match(block, /2 attempts stopped \(the person stopped it each time\)/)
})

test('#2108 review: the Lead stopping its own chat twice is not the person saying no, so another attempt goes ahead', async t => {
  const r = await rig(t)
  const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
  const { id: one, ledgerItem: item } = first.value as { id: string, ledgerItem: string }
  assert.equal((await r.execute({ method: 'lead/chat/stop', params: { id: one } })).outcome, 'succeeded')
  await card(r, item, stopped)
  const second = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem: item } })
  const two = (second.value as { id: string }).id
  await card(r, item, found => found.stage !== 'stopped')
  assert.equal((await r.execute({ method: 'lead/chat/stop', params: { id: two } })).outcome, 'succeeded')
  const found = await card(r, item, stopped) as Card & { stops?: { by?: string }[] }
  assert.deepEqual(found.stops?.map(stop => stop.by), ['lead', 'lead'], 'both stops were the Lead\'s own')
  const chats = r.runtime.sessions.size
  const third = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (third attempt)', ledgerItem: item } })
  assert.equal(typeof (third.value as { id?: string }).id, 'string', `no question first: ${JSON.stringify(third.value)}`)
  assert.equal(r.runtime.sessions.size, chats + 1, 'the third attempt started')
})

test('#2117 review 4: a stop after the person answered asks again; their earlier answer does not cover the next attempt', async t => {
  const r = await rig(t)
  const { item, last } = await twiceStopped(r)
  await r.personWrites('Try the build task again')
  const refused = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (third attempt)', ledgerItem: item } })
  assert.ok((refused.value as { problem?: string }).problem, 'the host asks first')
  // The person answers: continue the last chat. The Lead does, and the person stops that chat again.
  await r.personWrites('Continue the last chat')
  assert.equal((await r.execute({ method: 'lead/chat/send', params: { id: last, text: 'Carry on from where you stopped' } })).outcome, 'succeeded')
  await card(r, item, found => found.stage !== 'stopped')
  await windowStop(r, last)
  const found = await card(r, item, one => stopped(one) && ((one as Card & { stops?: unknown[] }).stops?.length ?? 0) === 3) as Card & { stops?: { by?: string }[] }
  assert.deepEqual(found.stops?.map(stop => stop.by), ['person', 'person', 'person'])
  // A fresh start now is a new question, not the answer the person gave before this stop.
  const chats = r.runtime.sessions.size
  const fresh = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (fresh)', ledgerItem: item } })
  assert.match((fresh.value as { problem?: string }).problem ?? '', /stopped 3 times/, JSON.stringify(fresh.value))
  assert.equal(r.runtime.sessions.size, chats, 'no chat was started')
  await approveRetry(r, item, last)
  const after = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (fresh)', ledgerItem: item } })
  assert.equal(typeof (after.value as { id?: string }).id, 'string', JSON.stringify(after.value))
})

test('#2145: a second attempt at work the person stopped once is refused until the person answers, even under ledgerItem after they asked for it', async t => {
  const r = await rig(t)
  const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
  const { id: one, ledgerItem: item } = first.value as { id: string, ledgerItem: string }
  await windowStop(r, one)
  await card(r, item, stopped)
  // The person asks for another chat; the Lead names the stopped item, as the r4 sitting's desktop turn did.
  await r.personWrites('Open another chat to fix build a game')
  const chats = r.runtime.sessions.size
  const refused = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem: item } })
  const problem = (refused.value as { problem?: string }).problem ?? ''
  assert.match(problem, /Nothing was started/, JSON.stringify(refused.value))
  assert.match(problem, /stopped once/)
  assert.match(problem, new RegExp(one.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'it names the last chat, to continue')
  assert.equal(r.runtime.sessions.size, chats, 'no chat was started')
  await r.personWrites('What time is it?')
  const aside = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem: item } })
  assert.ok((aside.value as { problem?: string }).problem, 'an unrelated person message is not an answer')
  assert.equal(r.runtime.sessions.size, chats)
  // The same request under a fresh title is the same work, and refused the same way.
  const renamed = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task', cause: 'person' } })
  assert.match((renamed.value as { problem?: string }).problem ?? '', /stopped once/, JSON.stringify(renamed.value))
  await approveRetry(r, item, one)
  const second = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task (second attempt)', ledgerItem: item } })
  assert.equal(typeof (second.value as { id?: string }).id, 'string', JSON.stringify(second.value))
})

test('#2145: the Lead\'s work list, read the moment the window\'s Stop lands, already says the person stopped it', async t => {
  const r = await rig(t)
  const first = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build a game task' } })
  const { id: one, ledgerItem: item } = first.value as { id: string, ledgerItem: string }
  await card(r, item, found => found.stage !== 'queued')
  await windowStop(r, one)
  // No polling: the chat-changed wake reads the list at once, before any debounced refresh of the ledger.
  const block = leadWorkCards(await r.host.call('lead/work/list', {}), Date.now())!
  assert.match(block, new RegExp(`${item} \\[stopped\\][^\\n]*stopped by the person`), block)
})

test('#2145: an answer that picked a way without a new chat never starts one; an option marked starts does', async t => {
  const r = await rig(t)
  await r.personWrites('Why did the build a game run stall?')
  const ask = () => ({ question: 'The fix was stopped. How do you want to go on?', recommended: 'read',
    options: [{ id: 'again', label: 'Open a new chat and try again', starts: true as const }, { id: 'read', label: 'Only read the full reason, change nothing' }],
    // The stamp the host puts on every question it reads from the Lead under the starts rule.
    startsMarked: true as const })
  await r.journal.appendReply('The fix was stopped. How do you want to go on?', undefined, ask())
  await r.personWrites('Only read the full reason, change nothing')
  const chats = r.runtime.sessions.size
  const refused = await r.execute({ method: 'lead/chat/start', params: { text: 'Read the full stall reason, read-only' } })
  const problem = (refused.value as { problem?: string }).problem ?? ''
  assert.match(problem, /Nothing was started/, JSON.stringify(refused.value))
  assert.match(problem, /Only read the full reason, change nothing/)
  assert.equal(r.runtime.sessions.size, chats, 'no chat was started')
  await r.journal.appendReply('The fix was stopped. How do you want to go on?', undefined, ask())
  await r.personWrites('Open a new chat and try again')
  const started = await r.execute({ method: 'lead/chat/start', params: { text: 'Read the full stall reason, read-only' } })
  assert.match((started.value as { id?: string }).id ?? '', /./, JSON.stringify(started.value))
  assert.equal((started.value as { problem?: string }).problem, undefined)
})

test('#2145: a question stored before the starts rule keeps the old answer behaviour: its answer may still start a chat', async t => {
  const r = await rig(t)
  await r.personWrites('Why did the build a game run stall?')
  // Written by an older desk: no option says starts, and the question carries no stamp.
  await r.journal.appendReply('The fix was stopped. Shall I start it again?', undefined, { question: 'The fix was stopped. Shall I start it again?', recommended: 'start',
    options: [{ id: 'start', label: 'Start it' }, { id: 'later', label: 'Not now' }] })
  await r.personWrites('Start it')
  const started = await r.execute({ method: 'lead/chat/start', params: { text: 'Fix the stalled build' } })
  assert.match((started.value as { id?: string }).id ?? '', /./, JSON.stringify(started.value))
  assert.equal((started.value as { problem?: string }).problem, undefined)
})

test('#2982: the board names the chats the Lead started that still work, through a stop of the Lead, until each one ends', async t => {
  const r = await rig(t), boards: LeadWorkBoard[] = []
  t.after(r.host.addBroadcaster(note => { if (note.method === 'lead/work/changed') boards.push(note.params) }))
  const start = async (text: string) => (await r.execute({ method: 'lead/chat/start', params: { text, cause: 'person' } })).value as { id: string; ledgerItem: string }
  const read = async () => ((await r.host.call('lead/work/list', {})).running ?? []).map(chat => chat.id).sort()
  const becomes = async (ids: readonly string[], why: string) => {
    for (let tries = 0; tries < 100 && JSON.stringify(await read()) !== JSON.stringify([...ids].sort()); tries++) await new Promise(resolve => setTimeout(resolve, 20))
    assert.deepEqual(await read(), [...ids].sort(), why)
  }
  await r.personWrites('Fix the retry status list, and draft the release notes')
  assert.equal((await r.host.call('lead/work/list', {})).running, undefined, 'nothing works yet, so nothing is said')
  const one = await start('Fix the retry status list'), two = await start('Draft the release notes')
  await becomes([one.id, two.id], 'both chats are in a turn')
  await r.host.call('lead/stop', { expectedRevision: r.journal.state.seq })
  assert.equal(r.journal.state.phase, 'stopped')
  await becomes([one.id, two.id], 'stopping the Lead stops no chat, and the board says so')
  const named = (await r.host.call('lead/work/list', {})).running!
  assert.ok(named.every(chat => chat.title.trim()), 'each has a name to show')
  assert.deepEqual((await r.host.call('lead/work/list', {})).running, named, 'a window opened later reads the same')
  assert.equal(((await r.host.call('workspace/read', {})).work as { running?: unknown } | undefined)?.running, undefined, 'the phone\'s board keeps the shape its contract has')
  // Work the person closed says nothing about its chat: that one still works.
  await r.host.call('lead/work/close', { id: two.ledgerItem, outcome: 'dropped' })
  await becomes([one.id, two.id], 'closing the item does not end its chat')
  // The person's own chat is not the Lead's to report; handed back, it is again.
  await r.host.call('lead/chat/takeOver', { id: one.id })
  await becomes([two.id], 'a chat the person took over is theirs')
  assert.deepEqual(boards.at(-1)?.running?.map(chat => chat.id), [two.id], 'an open window is told at once')
  await r.host.call('lead/chat/handBack', { id: one.id })
  await becomes([one.id, two.id], 'handed back, it is the Lead\'s again')
  const phase = r.journal.state.phase, said = r.journal.state.messages.length
  await windowStop(r, two.id); await becomes([one.id], 'a stopped chat leaves')
  assert.deepEqual(boards.at(-1)?.running?.map(chat => chat.id), [one.id])
  await windowStop(r, one.id); await becomes([], 'and the last one takes the line with it')
  assert.equal((await r.host.call('lead/work/list', {})).running, undefined)
  await new Promise(resolve => setTimeout(resolve, 400))
  assert.deepEqual([r.journal.state.phase, r.journal.state.messages.length], [phase, said], 'a chat that ends after the stop wakes nobody')
  // After a restart nothing works until something is started again, and the board says that too.
  await r.stop()
  const again = await rig(t, { stateDir: r.stateDir, repo: r.repo, records: r.records })
  assert.equal((await again.host.call('lead/work/list', {})).running, undefined)
})

/** What the board names as still at work, waited for: the desk reads the chats again a moment after each change. */
const following = (r: Rig) => {
  const running = async () => (await r.host.call('lead/work/list', {})).running ?? []
  const becomes = async (ids: readonly string[], why: string) => {
    const want = JSON.stringify([...ids].sort())
    for (let tries = 0; tries < 100 && JSON.stringify((await running()).map(chat => chat.id).sort()) !== want; tries++) await new Promise(resolve => setTimeout(resolve, 20))
    assert.deepEqual((await running()).map(chat => chat.id).sort(), [...ids].sort(), why)
  }
  const left = async () => (await running()).filter(chat => chat.left).map(chat => chat.id).sort()
  const leaves = async (ids: readonly string[], why: string) => {
    const want = JSON.stringify([...ids].sort())
    for (let tries = 0; tries < 100 && JSON.stringify(await left()) !== want; tries++) await new Promise(resolve => setTimeout(resolve, 20))
    assert.deepEqual(await left(), [...ids].sort(), why)
  }
  const start = async (text: string) => ((await r.execute({ method: 'lead/chat/start', params: { text, cause: 'person' } })).value as { id: string }).id
  const stop = () => r.host.call('lead/stop', { expectedRevision: r.journal.state.seq })
  return { running, becomes, leaves, start, stop }
}
const signal = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
const outlast = (r: Rig, id: string) => r.runtime.emit({ type: 'session/status', sessionId: session(r, id).id, status: { type: 'idle', subagentsRunning: true } })

test('#2982: a chat the Lead only wrote to is on the board while it works, though no work item holds it', async t => {
  const r = await rig(t), { becomes, leaves, stop } = following(r)
  await r.personWrites('Ask the chat I opened to run the suite')
  const own = await r.host.call('session/create', { runtime: r.runtime.info.id, options: { cwd: r.project.path } })
  const id = `${r.runtime.info.id}:${own.id}`
  assert.equal((await r.execute({ method: 'lead/chat/send', params: { id, text: 'Run the suite', cause: 'person' } })).outcome, 'succeeded')
  await becomes([id], 'the Lead directs it, and it works')
  assert.deepEqual((await r.host.call('lead/work/list', {})).items, [], 'no work item stands for it')
  await stop()
  await leaves([id], 'the stop left it at work')
  await r.host.call('lead/chat/takeOver', { id })
  await becomes([], 'taken over, it is the person\'s')
})

test('#2982: a chat whose sub-agents outlast its turn stays on the board until they end, and its Stop reaches them', async t => {
  const r = await rig(t), { becomes, start } = following(r)
  await r.personWrites('Check the docs')
  const id = await start('Check the docs'), chat = session(r, id)
  await becomes([id], 'its own turn runs')
  chat.finish('The helpers go on.'); outlast(r, id)
  await new Promise(resolve => setTimeout(resolve, 400))
  await becomes([id], 'its own turn is over and its sub-agents still work')
  let reached = 0
  chat.interrupt = async () => { reached++; r.runtime.emit({ type: 'session/status', sessionId: chat.id, status: { type: 'idle' } }) }
  await windowStop(r, id)
  assert.equal(reached, 1, 'the Stop is the chat\'s own, which ends its sub-agents')
  await becomes([], 'they have ended')
})

test('#2982: a chat whose agent died or was let go leaves the board without anything else happening', async t => {
  const r = await rig(t), { becomes, start } = following(r)
  await r.personWrites('Check the docs, then the links')
  const one = await start('Review the handbook'), two = await start('Repair broken links')
  await becomes([one, two], 'both work')
  const boards: LeadWorkBoard[] = []
  t.after(r.host.addBroadcaster(note => { if (note.method === 'lead/work/changed') boards.push(note.params) }))
  r.runtime.emit({ type: 'session/detached', sessionId: session(r, one).id })
  await becomes([two], 'the agent let go of the first')
  assert.deepEqual(boards.at(-1)?.running?.map(chat => chat.id), [two], 'an open window is told')
  r.runtime.setHealth({ state: 'unavailable', reason: 'unknown', message: 'It stopped.' })
  await becomes([], 'its agent died')
  assert.equal(boards.at(-1)?.running, undefined)
})

test('#2982: what a stop left at work stays marked after the person writes again, until it ends or the Lead writes to it', async t => {
  const r = await rig(t), { becomes, leaves, start, stop, running } = following(r)
  await r.personWrites('Check the docs, the links and the pictures')
  const docs = await start('Review the handbook'), links = await start('Repair broken links'), pictures = await start('Shrink every picture')
  await becomes([docs, links, pictures], 'all three work')
  await leaves([], 'nothing was stopped yet')
  await stop()
  // The person writes at once: what the stop left is read as the stop lands, not when the desk next looks.
  await r.journal.beginGoal('goal-after-stop', Date.now()); await r.personWrites('Only the links now')
  await leaves([docs, links, pictures], 'the new message changes nothing about them')
  const fresh = await start('Draft a short summary')
  await becomes([docs, links, pictures, fresh], 'the new chat works too')
  await leaves([docs, links, pictures], 'a chat started since then is no leftover')
  assert.equal((await r.execute({ method: 'lead/chat/send', params: { id: links, text: 'Go on with these', cause: 'person' } })).outcome, 'succeeded')
  await leaves([docs, pictures], 'the Lead directs that one again')
  assert.deepEqual(await running(), await running(), 'a window opened later reads the same')
  await r.host.call('lead/chat/takeOver', { id: pictures })
  await leaves([docs], 'the person has that one')
  session(r, docs).finish('Done.')
  await leaves([], 'the last one ended')
  // The person goes on in that chat themselves: that is new work, not what the stop left.
  await r.host.call('turn/send', { runtime: r.runtime.info.id, sessionId: session(r, docs).id, input: [{ type: 'text', text: 'And the index' }] } as never)
  await becomes([docs, links, fresh], 'it works again')
  await leaves([], 'and is no leftover')
})

test('#2982: only what worked as the stop landed is a leftover; a turn the person starts after it is theirs', async t => {
  const r = await rig(t), { becomes, leaves, start, stop } = following(r)
  const goesOn = (id: string) => r.host.call('turn/send', { runtime: r.runtime.info.id, sessionId: session(r, id).id, input: [{ type: 'text', text: 'And the index' }] } as never)
  await r.personWrites('Check the handbook and the links')
  const docs = await start('Review the handbook'), links = await start('Repair broken links')
  session(r, docs).finish('Done.'); await becomes([links], 'one of them is over')
  await stop()
  await leaves([links], 'the stop left the other')
  await goesOn(docs)
  await becomes([docs, links], 'the person goes on in the finished one')
  await leaves([links], 'that is theirs, though the Lead is still stopped')
  // The other ends, and the person goes on there before the desk has looked again.
  session(r, links).finish('Done.'); await goesOn(links)
  await becomes([docs, links], 'both work')
  await leaves([], 'a new turn is not the one the stop left')
  await r.journal.beginGoal('goal-after-stop', Date.now()); await r.personWrites('Only the pictures now')
  await new Promise(resolve => setTimeout(resolve, 400))
  await leaves([], 'nor does the next message to the Lead make it one')
})

test('#2982: a message of the Lead\'s that was on its way as the stop landed is a leftover once it works', async t => {
  const r = await rig(t), { becomes, leaves, start, stop } = following(r)
  await r.personWrites('Check the handbook')
  const docs = await start('Review the handbook'), chat = session(r, docs)
  chat.finish('Done.'); await becomes([], 'it is idle')
  // Handed to the agent, which has not taken it yet when the stop lands.
  const send = chat.send.bind(chat), { promise: handed, resolve: hand } = signal(), { promise: taken, resolve: take } = signal()
  chat.send = async (...args) => { hand(); await taken; return send(...args) }
  const going = r.execute({ method: 'lead/chat/send', params: { id: docs, text: 'Check the index as well', cause: 'person' } })
  await handed
  await stop()
  take(); await going.catch(() => {})
  await becomes([docs], 'the message arrives after the stop')
  await leaves([docs], 'and nobody but the Lead sent it')
  chat.finish('Done.'); await leaves([], 'over')
})

test('#2982: a chat that had finished before the stop is no leftover when it tidies up after itself', async t => {
  const r = await rig(t), { becomes, leaves, start, stop } = following(r)
  await r.personWrites('Check the handbook')
  const docs = await start('Review the handbook'), chat = session(r, docs)
  chat.finish('Done.'); await becomes([], 'it had finished')
  await stop()
  // A turn no message opened, as a compaction or a review is.
  r.runtime.emit({ type: 'turn/started', sessionId: chat.id, turn: { id: 'compaction-1' as never, items: [], status: 'inProgress', startedAt: Date.now() } })
  await becomes([docs], 'it works again')
  await leaves([], 'the stop left nothing at work in it')
})

test('#2982: a window that connects while the stop holds is not told of the chats the stop left, so no wake comes of it', async t => {
  const r = await rig(t), { becomes, start, stop } = following(r)
  const told = async () => (await r.host.leadChatActivities()).map(chat => chat.id).sort()
  await r.personWrites('Check the handbook and the links')
  const docs = await start('Review the handbook')
  await becomes([docs], 'it works'); assert.deepEqual(await told(), [docs])
  await stop()
  await r.journal.beginGoal('goal-of-a-reminder', Date.now())
  assert.deepEqual(await told(), [], 'a chat that waits for an answer now would wake the Lead that just started')
  const fresh = await start('Draft a short summary')
  assert.deepEqual(await told(), [fresh])
  await r.personWrites('Go on')
  assert.deepEqual(await told(), [docs, fresh].sort())
})

test('#2982: while the person\'s stop holds, the end of a chat it left wakes nobody, whatever else opened the thread', async t => {
  const r = await rig(t), { becomes, start, stop } = following(r), told: string[] = []
  t.after(r.host.addBroadcaster(note => { if (note.method === 'lead/chat/changed' && note.params.state === 'idle') told.push(note.params.id) }))
  // News of chats is told in order, so the one waited for shows that those before it are settled.
  const hears = async (id: string) => { for (let tries = 0; tries < 400 && !told.includes(id); tries++) await new Promise(resolve => setTimeout(resolve, 20)) }
  await r.personWrites('Check the handbook and the links')
  const docs = await start('Review the handbook'), links = await start('Repair broken links')
  await becomes([docs, links], 'both work')
  await stop()
  // A reminder of the person's own opens the thread: it says its piece, and the person has still not written.
  await r.journal.beginGoal('goal-of-a-reminder', Date.now())
  await r.journal.appendMessage('wake-1', 'A reminder came due.', 'schedule', undefined, { kind: 'reminder', reminder: 'remind-1', text: 'send the notes' })
  session(r, docs).finish('Done.'); await becomes([links], 'the first one ended')
  const fresh = await start('Draft a short summary')
  session(r, fresh).finish('Done.'); await hears(fresh)
  assert.deepEqual(told, [fresh], 'the Lead hears of the chat it started since, and not of the one the stop left')
  await r.personWrites('Go on')
  session(r, links).finish('Done.'); await hears(links)
  assert.deepEqual(told, [fresh, links], 'the person is back, and so is the Lead\'s look at its chats')
})

test('#2982: the desk keeps the Lead\'s due check-backs through a restart until the person writes, and loses none of them', async t => {
  const r = await rig(t)
  await r.personWrites('Watch the release'); await following(r).stop(); await r.stop()
  const ago = (minutes: number) => Date.now() - minutes * 60_000
  mkdirSync(`${r.stateDir}/lead`, { recursive: true })
  writeFileSync(`${r.stateDir}/lead/work.json`, JSON.stringify({ version: 1, next: 1, nextReminder: 4, items: [], reminders: [30, 20, 10].map((minutes, at) =>
    ({ id: `remind-${at + 1}`, text: `Look ${at + 1}`, for: 'lead', dueAt: ago(minutes), createdAt: ago(60), state: 'set' })) }))
  const again = await rig(t, { stateDir: r.stateDir, repo: r.repo, records: r.records })
  const read = async () => ((await again.host.call('lead/work/list', {})).reminders ?? []).map(entry => [entry.id, entry.state, entry.held ?? false]).sort()
  await again.host.leadTick()
  assert.deepEqual(await read(), [['remind-1', 'set', true], ['remind-2', 'set', true], ['remind-3', 'set', true]], 'each says that it waits for the person')
  const phone = (await again.host.call('workspace/read', {})).work as { reminders?: object[] } | undefined
  assert.ok(phone?.reminders?.every(entry => !('held' in entry)), 'the phone\'s board keeps the shape its contract has')
  await again.journal.beginGoal('goal-after-restart', Date.now()); await again.personWrites('Go on')
  await again.host.leadTick()
  assert.deepEqual(await read(), [['remind-1', 'set', false], ['remind-2', 'set', false], ['remind-3', 'set', false]], 'no key here, so no wake can go: every one of them is still owed')
})
