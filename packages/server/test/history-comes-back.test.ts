import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { declinedWithReason, type PhoneWorkThread } from '@harnessdesk/protocol'

import { TranscriptDatabase } from '../src/transcript-database.js'
import { acp, answers, begin, chatOn, codex, desk, locked, said, shown, type Agent, type Chat, type Desk } from './fixtures/chats.js'
import { until } from './fixtures/harness.js'

/*
 * A conversation the desk has let go of, read on a phone or in a browser, and written to again.
 *
 * Such a read opens nothing. It brings the agent's record into the saved copy, and the desk went on looking for the copy
 * it had let the conversation go with: nothing said from then on was saved, and in a chat with a step its agent does not
 * record (a command, for Codex) nothing of it was shown either.
 */

const REASON = 'use the sample settings'
/** Every way a turn can hold more than the one message it began with, and the plainest chat there is. */
const FIRST: Record<string, (chat: Chat) => Promise<void>> = {
  'one message': async chat => { await chat.write('Tell me about the notes'); await chat.heard('Tell me about the notes') },
  'a command that ran': async chat => { await chat.write('Ask for permission first'); await chat.answer('approve'); await chat.heard('yes') },
  'a request declined with a reason': async chat => {
    await chat.write('Ask for permission first'); await chat.answer('deny')
    await chat.write(declinedWithReason(REASON), { afterDeny: true }); await chat.heard(declinedWithReason(REASON))
  },
  'words added to a running turn': async chat => {
    await chat.write('Something slow please')
    await until(() => (chat.record()?.running.size ?? 0) > 0, 15_000, 'a running turn')
    await chat.steer('and the footer too'); await chat.heard('and the footer too')
  },
  'queued words sent now': async chat => {
    await chat.write('Something slow please')
    await until(() => (chat.record()?.running.size ?? 0) > 0, 15_000, 'a running turn')
    const { queuedId } = await chat.write('and the header too')
    assert.ok(queuedId); await chat.sendNow(queuedId); await chat.heard('and the header too')
  },
}

const AGENTS: readonly { readonly name: string; readonly agent: Agent; readonly firsts: readonly string[] }[] = [
  { name: 'Codex', agent: codex, firsts: Object.keys(FIRST) },
  // ACP takes no words during a turn: a reason goes as the next message, and Send now ends the turn it finds.
  { name: 'an ACP agent that names its record', agent: acp(false), firsts: ['one message', 'a command that ran', 'a request declined with a reason'] },
  { name: 'an ACP agent that keeps none it can name', agent: acp(true), firsts: ['one message', 'a request declined with a reason'] },
]

for (const { name, agent, firsts } of AGENTS) for (const first of firsts) {
  test(`${name}, ${first}: a chat let go of, read on a phone and written to again is shown, saved and found`, async t => {
    const at = await desk(t, agent), chat = await begin(at)
    await FIRST[first]!(chat)
    const before = said(chat.record()!.session.turns)
    // Twice: the chat has to be as good after it came back as it was before.
    for (const words of ['the citrine invoice', 'the boysenberry invoice']) {
      await chat.letGo()
      assert.deepEqual(shown(await chat.thread()), answers(before), 'the read that opens nothing shows it whole')
      await chat.write(words); await chat.heard(words)
      before.push(`you: ${words}`, `Heard: ${words}`)
      assert.equal(at.pending(), 0)
      assert.equal(chat.record()!.session.itemsLoaded, true)
      const thread = await chat.thread(), window = await chat.read()
      assert.deepEqual(shown(thread), answers(before)); assert.equal(thread.historyPending, undefined)
      assert.deepEqual(said(window.turns), before); assert.equal(window.historyPending, undefined)
      await until(() => said(chat.saved()?.turns ?? []).at(-1) === `Heard: ${words}`, 15_000, 'the words to be saved')
      assert.deepEqual(said(chat.saved()!.turns), before)
      assert.deepEqual(await chat.found(words), [chat.id], 'the search inside chats finds them')
    }
    await at.end()
  })
}

for (const { name, agent } of AGENTS) test(`${name}: a chat read on several devices at once, while it is written to, is shown, saved and found`, async t => {
  const at = await desk(t, agent), chat = await begin(at)
  await FIRST['one message']!(chat)
  const before = said(chat.record()!.session.turns)
  for (const [n, words] of ['the citrine invoice', 'the boysenberry invoice', 'the semaphore invoice'].entries()) {
    await chat.letGo()
    // First the reads are over before the words go; then all of it is in one moment; then the words overtake a read.
    const reads = [0, 1, 2].map(async k => { await new Promise(resolve => setTimeout(resolve, k * Math.max(0, n - 1) * 10)); return chat.thread() })
    if (n === 0) await Promise.all(reads)
    await chat.write(words)
    for (const read of await Promise.all(reads)) assert.equal(read.historyPending, undefined)
    await chat.heard(words)
    before.push(`you: ${words}`, `Heard: ${words}`)
    await until(() => said(chat.saved()?.turns ?? []).at(-1) === `Heard: ${words}`, 15_000, 'the words to be saved')
    assert.deepEqual(said(chat.saved()!.turns), before)
    assert.deepEqual(await chat.found(words), [chat.id])
    const thread = await chat.thread()
    assert.deepEqual(shown(thread), answers(before)); assert.equal(thread.historyPending, undefined)
  }
  await at.end()
})

/*
 * A chat as the released 0.8.0-beta.8 left it on disk (two desk homes, seen 2026-12-30): the saved copy stops at the turn
 * with the refusal, stamped with the record as it was when a phone read it, and the agent's record goes on for seven more
 * turns, each done, which the desk held in memory and lost.
 */
const heardByTheAgentAlone = async (t: TestContext, at: Desk, chat: Chat, words: readonly string[]) => {
  const alone = codex(at.root, at.cwd)
  t.after(() => alone.dispose())
  await alone.start()
  let over = 0
  alone.subscribe(event => { if (event.type === 'turn/completed') over++ })
  const live = await alone.resumeSession(chat.address.sessionId)
  for (const [n, text] of words.entries()) { await live.send([{ type: 'text', text }]); await until(() => over > n, 15_000, text) }
  await alone.dispose()
}

const WAYS: Record<string, (chat: Chat) => Promise<unknown>> = {
  'the window': async chat => {
    const session = await chat.read()
    assert.equal(session.historyPending, undefined)
    return said(session.turns)
  },
  'a phone or a page': async chat => {
    const thread = await chat.thread()
    assert.equal(thread.historyPending, undefined)
    return shown(thread)
  },
}
for (const [way, opened] of Object.entries(WAYS)) test(`a chat beta.8 left without its last turns has them again as ${way} opens it first`, async t => {
  const first = await desk(t, codex), before = await begin(first)
  await FIRST['a request declined with a reason']!(before)
  const all = said(before.record()!.session.turns)
  await before.letGo(); await before.thread()
  await first.end()

  const missed = [1, 2, 3, 4, 5, 6, 7].map(n => `turn ${n} after the refusal`)
  await heardByTheAgentAlone(t, first, before, missed)
  all.push(...missed.flatMap(words => [`you: ${words}`, `Heard: ${words}`]))

  const again = await desk(t, codex, first.root), chat = chatOn(again, before.address.sessionId)
  assert.equal(chat.saved()!.turns.length, 1, 'the copy as beta.8 left it')
  assert.deepEqual(await opened(chat), way === 'the window' ? all : answers(all))
  assert.equal(again.pending(), 0)
  assert.deepEqual(await chat.found('turn 5 after'), [chat.id], 'what was missing is found once it is opened')
  // And it goes on from there as any chat does.
  await chat.write('one more after the update'); await chat.heard('one more after the update')
  all.push('you: one more after the update', 'Heard: one more after the update')
  assert.deepEqual(said((await chat.read()).turns), all)
  await until(() => chat.saved()!.turns.length === 9, 15_000, 'all of it to be saved')
  assert.deepEqual(said(chat.saved()!.turns), all)
  await again.end()
})

test('a chat beta.8 left without its last turns has them again when it is written to first', async t => {
  const first = await desk(t, codex), before = await begin(first)
  await FIRST['a request declined with a reason']!(before)
  await before.letGo(); await before.thread(); await first.end()
  await heardByTheAgentAlone(t, first, before, ['heard by the agent alone'])

  const again = await desk(t, codex, first.root), chat = chatOn(again, before.address.sessionId)
  await again.host.call('session/resume', chat.address)
  await chat.write('written before it was read'); await chat.heard('written before it was read')
  const thread = await chat.thread(), window = await chat.read()
  for (const told of [shown(thread), said(window.turns)]) for (const words of ['heard by the agent alone', 'written before it was read', declinedWithReason(REASON)]) assert.ok(told.includes(`Heard: ${words}`), `${words}: ${JSON.stringify(told)}`)
  assert.equal(window.historyPending, undefined)
  await again.end()
})

/** The next write is made, and cannot be read back once: from then on nothing can be read until it is given back. */
const unreadAfterWrite = (t: TestContext) => {
  const { write, observe } = TranscriptDatabase.prototype
  let made = false
  const mocks = [t.mock.method(TranscriptDatabase.prototype, 'write', function (this: TranscriptDatabase, ...args: Parameters<typeof write>) { write.apply(this, args); made = true }),
    t.mock.method(TranscriptDatabase.prototype, 'observe', function (this: TranscriptDatabase, ...args: Parameters<typeof observe>) { if (made) throw new Error('The database is locked'); return observe.apply(this, args) })]
  return { made: () => made, end: () => { for (const mock of mocks) mock.mock.restore() } }
}
const FAULTS = {
  'could not be made': (t: TestContext) => ({ made: () => true, end: locked(t, 'write') }),
  'was made and could not be read back': unreadAfterWrite,
}

for (const { name, agent } of AGENTS) for (const [fault, breaks] of Object.entries(FAULTS)) for (const state of ['let go of', 'open'] as const) for (const reader of ['a window', 'a phone'] as const) {
  test(`${name}: ${reader} reads a chat ${state} and the save of that read ${fault}: every word after it is saved`, async t => {
    const at = await desk(t, agent), chat = await begin(at), read = () => reader === 'a window' ? chat.read() : chat.thread()
    await FIRST['one message']!(chat)
    const all = said(chat.record()!.session.turns)
    await until(() => said(chat.saved()?.turns ?? []).length === all.length, 15_000, 'the first words to be saved')
    if (state === 'let go of') await chat.letGo()
    const broken = breaks(t)
    await read().catch(() => { /* A database that cannot be read may refuse one read. */ })
    broken.end()
    for (const words of ['the citrine invoice', 'the boysenberry invoice']) { await chat.write(words); await chat.heard(words); all.push(`you: ${words}`, `Heard: ${words}`) }
    await until(() => said(chat.saved()?.turns ?? []).length === all.length, 15_000, 'the words to be saved')
    assert.deepEqual(said(chat.saved()!.turns), all)
    assert.deepEqual(said((await chat.read()).turns), all)
    assert.equal((await chat.read()).historyPending, undefined); assert.equal((await chat.thread()).historyPending, undefined)
    await at.end()
    assert.deepEqual(said(chat.saved()!.turns), all)
  })
}

for (const { name, agent } of AGENTS) test(`${name}: a turn whose save was made and could not be read back holds back none that follow`, async t => {
  const at = await desk(t, agent), chat = await begin(at)
  await FIRST['one message']!(chat)
  const all = said(chat.record()!.session.turns)
  await until(() => said(chat.saved()?.turns ?? []).length === all.length, 15_000, 'the first words to be saved')
  const say = async (words: string) => { await chat.write(words); await chat.heard(words); all.push(`you: ${words}`, `Heard: ${words}`) }
  const broken = unreadAfterWrite(t)
  await say('the citrine invoice')
  await until(broken.made, 15_000, 'a save')
  await new Promise(resolve => setTimeout(resolve, 100))
  broken.end()
  await say('the boysenberry invoice'); await say('the semaphore invoice')
  await until(() => said(chat.saved()?.turns ?? []).length === all.length, 15_000, 'the words to be saved')
  assert.deepEqual(said(chat.saved()!.turns), all)
  assert.equal((await chat.read()).historyPending, undefined)
  await at.end()
  assert.deepEqual(said(chat.saved()!.turns), all)
})

for (const { name, agent } of AGENTS) test(`${name}: a message to a chat whose saved copy cannot be read just then is taken, and so are those after it`, async t => {
  const at = await desk(t, agent), chat = await begin(at)
  await FIRST['a request declined with a reason']!(chat)
  const all = said(chat.record()!.session.turns)
  await until(() => said(chat.saved()?.turns ?? []).length === all.length, 15_000, 'the first words to be saved')
  await chat.letGo()
  const unlock = locked(t, 'observe', 'read')
  await chat.write('the citrine invoice')
  await until(() => chat.record()!.running.size === 0 && !!chat.record()!.live, 15_000, 'the turn to end')
  assert.ok(shown(await chat.thread()).includes('Heard: the citrine invoice'), 'it is shown, though nothing can be joined yet')
  unlock()
  await chat.write('the boysenberry invoice'); await chat.heard('the boysenberry invoice')
  for (const words of ['the citrine invoice', 'the boysenberry invoice']) all.push(`you: ${words}`, `Heard: ${words}`)
  await until(() => said(chat.saved()?.turns ?? []).length === all.length, 15_000, 'the words to be saved')
  assert.deepEqual(said(chat.saved()!.turns), all)
  assert.deepEqual(said((await chat.read()).turns), all)
  await at.end()
  assert.deepEqual(said(chat.saved()!.turns), all)
})
