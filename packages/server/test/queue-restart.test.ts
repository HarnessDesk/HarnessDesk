import assert from 'node:assert/strict'
import { cpSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'

import { recordDeskInput, runtimeId, sessionId, type GoalView, type SessionQueue, type UserContent, type WrapPreview } from '@harnessdesk/protocol'

import type { SessionRecord } from '../src/registry.js'
import { SessionIndex } from '../src/session-index.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { FAKE_RUNTIME_ID, FakeRuntime, type FakeSession } from './fixtures/fake-runtime.js'
import { halt, start, stop, until, type Harness } from './fixtures/harness.js'
import { REFUSALS, refuseReplies } from './fixtures/unwritten-replies.js'
import { tempDir } from './scratch.js'

/**
 * What a person left waiting, over a real end of the desk and a real start on the same home. A quit is `halt`; a crash is
 * the home as it lies on the disk at that moment, with the desk that wrote it gone (`crashed`).
 */

const LATE = 'The time to send passed while HarnessDesk was closed.'
const HOUR = 60 * 60_000
const PICTURE: UserContent = { type: 'image', url: `data:image/png;base64,${'iVBORw0KGgo'.repeat(40)}`, name: 'plan.png' }

const wordsOf = (input: readonly UserContent[]): string => input.map(part => part.type === 'text' ? part.text : '').join('')
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** A desk with one chat, whose agent answers at once unless told to `work` on. Everything it was given is in `sent`. */
const desk = async (t: TestContext, at?: string, chat?: string, folder?: string) => {
  const runtime = new FakeRuntime(), sent: string[] = [], does = { work: false }
  runtime.onSend = (live, words) => { sent.push(words); if (!does.work) live.finish() }
  const harness = await start({ catalogRefreshMs: 0 }, at, runtime)
  let ended = false
  t.after(async () => { if (!ended) await stop(harness) })
  const id = chat ?? String((await harness.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: folder ?? harness.stateDir } })).id)
  const address = { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(id) }
  const record = (): SessionRecord => harness.host.registry.get(FAKE_RUNTIME_ID, address.sessionId)!
  return {
    ...harness, harness, address, sent, does, record,
    live: () => record().live as FakeSession,
    queue: (): SessionQueue | undefined => harness.host.registry.queues().find(one => String(one.sessionId) === id)?.queue,
    waits: (): string[] => (harness.host.registry.get(FAKE_RUNTIME_ID, address.sessionId)?.queue.messages ?? []).map(message => wordsOf(message.input)),
    later: async (words: string, sendAt: number, more: readonly UserContent[] = []): Promise<string> =>
      (await harness.host.call('turn/queue', { ...address, sendAt, input: [{ type: 'text', text: words }, ...more] })).queuedId!,
    say: (words: string) => harness.host.call('turn/queue', { ...address, input: [{ type: 'text', text: words }] }),
    now: (message: string) => harness.host.call('turn/queue/now', { ...address, id: message }),
    end: async (): Promise<void> => { ended = true; await halt(harness) },
  }
}
type Desk = Awaited<ReturnType<typeof desk>>

/** Quits, and opens the app again on the same home. */
const again = async (t: TestContext, one: Desk): Promise<Desk> => {
  await one.end()
  return desk(t, one.stateDir, String(one.address.sessionId))
}

/** The home as a crash leaves it now. The lock names the process that wrote it, and that one would be gone. */
const crashed = (one: Harness): string => {
  const home = join(tempDir('hd-crashed-'), 'home')
  cpSync(one.stateDir, home, { recursive: true })
  rmSync(join(home, 'desk-writer.lock'), { recursive: true, force: true })
  return home
}

/** The wall clock moves on to `at`, for every desk here: an hour passes at once. */
const clockAt = (t: TestContext, at: number): void => {
  const clock = Date.now, ahead = at - clock()
  Date.now = () => clock() + ahead
  t.after(() => { Date.now = clock })
}
/** Its alarm looks at the clock, as it does once a minute and at every change of a queue. */
const looks = async (one: Desk): Promise<void> => {
  await one.host.call('turn/queue/move', { ...one.address, id: one.record().queue.messages[0]!.id, to: 0 })
}
const afterCrash = (t: TestContext, home: string, one: Desk): Promise<Desk> => desk(t, home, String(one.address.sessionId))

test('a message set for later is there after a quit with its time, words and picture, and goes once at its time', async t => {
  const first = await desk(t)
  const sendAt = Date.now() + HOUR
  await first.later('look at the plan', sendAt, [PICTURE])
  const before = first.queue()
  assert.deepEqual(before?.messages.map(message => message.input), [recordDeskInput([{ type: 'text', text: 'look at the plan' }, PICTURE])])
  const second = await again(t, first)
  assert.deepEqual(second.queue(), before)
  assert.equal(second.host.sendLaterAt, sendAt, 'the alarm is set for it')
  assert.equal(second.host.workInProgress(), 0, 'and it is no work until then')
  clockAt(t, sendAt - 60_000)
  await looks(second)
  await pause(100)
  assert.deepEqual([second.sent, second.host.sendLaterAt], [[], sendAt], 'never before its time')
  clockAt(t, sendAt)
  await looks(second)
  await until(() => second.sent.length > 0 && second.queue() === undefined)
  assert.deepEqual(second.sent, ['look at the plan'])
  const said = second.record().session.turns.flatMap(turn => turn.items).find(item => item.type === 'userMessage')
  assert.deepEqual(said?.type === 'userMessage' && said.content, before?.messages[0]?.input, 'the picture went with it')
  const third = await again(t, second)
  await pause(200)
  assert.deepEqual([third.queue(), third.host.sendLaterAt, third.sent], [undefined, null, []], 'what went is not there again')
})

test('one whose time passed while the app was closed is held and says why, also after a second start', async t => {
  const first = await desk(t)
  const sendAt = Date.now() + HOUR
  await first.later('while closed', sendAt)
  await first.end()
  clockAt(t, sendAt)
  let next = await desk(t, first.stateDir, String(first.address.sessionId))
  for (const round of ['first', 'second']) {
    assert.deepEqual([next.queue()?.status, next.queue()?.reason, next.waits()], ['paused', LATE, ['while closed']], round)
    await looks(next)
    await pause(100)
    assert.deepEqual([next.sent, next.host.sendLaterAt, next.host.workInProgress()], [[], null, 0], 'it does not go by itself')
    if (round === 'first') next = await again(t, next)
  }
  const { id } = next.queue()!.messages[0]!
  await next.host.call('turn/queue/update', { ...next.address, id, input: [{ type: 'text', text: 'said better' }] })
  assert.deepEqual([next.queue()?.status, next.waits()], ['paused', ['said better']])
  await next.now(id)
  await until(() => next.queue() === undefined)
  assert.deepEqual(next.sent, ['said better'])
})

test('a held one whose time passed can be removed, and stays gone', async t => {
  const first = await desk(t)
  const sendAt = Date.now() + HOUR, id = await first.later('while closed', sendAt)
  await first.end()
  clockAt(t, sendAt + 1)
  const second = await desk(t, first.stateDir, String(first.address.sessionId))
  await second.host.call('turn/queue/cancel', { ...second.address, id })
  assert.equal(second.queue(), undefined)
  assert.deepEqual((await again(t, second)).waits(), [])
})

test('of two set for later the one whose time passed holds the other too, until the person lets them go on', async t => {
  const first = await desk(t)
  const nine = Date.now() + HOUR, ten = nine + HOUR
  const passed = await first.later('for nine', nine)
  await first.later('for ten', ten)
  await first.end()
  clockAt(t, nine + 1)
  const second = await desk(t, first.stateDir, String(first.address.sessionId))
  assert.deepEqual([second.queue()?.status, second.queue()?.reason, second.waits()], ['paused', LATE, ['for nine', 'for ten']])
  await second.now(passed)
  assert.deepEqual([second.sent, second.queue()?.status, second.queue()?.messages[0]?.sendAt], [['for nine'], 'waiting', ten])
  clockAt(t, ten)
  await looks(second)
  await until(() => second.sent.length === 2)
  assert.deepEqual(second.sent, ['for nine', 'for ten'])
})

test('edited, moved and taken back, the messages set for later are kept as they are now', async t => {
  const first = await desk(t)
  const at = Date.now() + HOUR
  const one = await first.later('one', at), two = await first.later('two', at + 1), three = await first.later('three', at + 2)
  await first.host.call('turn/queue/update', { ...first.address, id: one, input: [{ type: 'text', text: 'one, edited' }] })
  await first.host.call('turn/queue/move', { ...first.address, id: three, to: 0 })
  await first.host.call('turn/queue/cancel', { ...first.address, id: two })
  const before = first.queue()
  assert.deepEqual(first.waits(), ['three', 'one, edited'])
  for (const next of [await afterCrash(t, crashed(first), first), await again(t, first)]) {
    assert.deepEqual(next.queue(), before)
    assert.equal(next.host.sendLaterAt, at)
  }
})

test('a crash keeps a message set for later, from the moment it is set', async t => {
  const first = await desk(t)
  const sendAt = Date.now() + HOUR
  await first.later('for tomorrow', sendAt)
  const next = await afterCrash(t, crashed(first), first)
  assert.deepEqual([next.queue()?.status, next.waits(), next.host.sendLaterAt], ['waiting', ['for tomorrow'], sendAt])
})

test('a crash as a message set for later goes out never sends it a second time', async t => {
  const first = await desk(t)
  const sendAt = Date.now() + HOUR, homes: Record<string, string> = {}
  // Sent early, so its time is still ahead when the desk opens again: the one case that could go twice by itself.
  const id = await first.later('only once', sendAt)
  const live = first.live(), send = live.send.bind(live)
  live.send = async (...args) => { homes['with the agent'] = crashed(first); const turn = await send(...args); homes['taken by the agent'] = crashed(first); return turn }
  await first.now(id)
  homes['after it went'] = crashed(first)
  assert.deepEqual(first.sent, ['only once'])
  // Added to a turn that runs, it goes by another way.
  first.does.work = true
  await first.say('something long')
  const steer = live.steer.bind(live), added = await first.later('only once', sendAt)
  live.steer = async (...args) => { homes['on its way into the turn'] = crashed(first); await steer(...args) }
  await first.now(added)
  homes['once it was in the turn'] = crashed(first)
  const opened: Desk[] = []
  for (const [when, home] of Object.entries(homes)) {
    const next = await afterCrash(t, home, first)
    assert.deepEqual(next.waits(), [], when)
    opened.push(next)
  }
  assert.deepEqual(opened.map(next => next.host.sendLaterAt), [null, null, null, null, null])
})

for (const way of ['as a turn', 'into the turn'] as const) test(`a message that may have arrived is never on the disk again with its time (${way})`, async t => {
  const first = await desk(t), sendAt = Date.now() + HOUR
  if (way === 'into the turn') { first.does.work = true; await first.say('something long') }
  const id = await first.later('only once', sendAt), live = first.live(), written: (string | number | undefined)[][] = []
  const lost = async (): Promise<never> => {
    const save = SessionIndex.prototype.saveReplies
    t.mock.method(SessionIndex.prototype, 'saveReplies', function (this: SessionIndex, ...args: Parameters<typeof save>) {
      for (const one of args[2].messages) if (one.id === id) written.push([args[2].status, one.sendAt])
      return save.apply(this, args)
    })
    throw new Error('The connection to the agent was lost.')
  }
  if (way === 'as a turn') live.send = lost
  else live.steer = lost
  await first.now(id).catch(() => {})
  assert.equal(first.queue()?.unconfirmedSend, true)
  assert.ok(written.length > 0, 'it is kept for the person to look at')
  assert.deepEqual(written.filter(([status, time]) => status !== 'paused' || time !== undefined), [])
})

test('a crash after a message was picked up, and before the agent had it, keeps the message, held as its time has passed', async t => {
  const first = await desk(t)
  let home: string | undefined
  const sendAt = Date.now() + HOUR, id = await first.later('at its time', sendAt)
  // Asked as the message goes: the last thing before it is handed over.
  first.host.registry.holdQueued(first.record(), () => { home ??= crashed(first) }, id)
  clockAt(t, sendAt)
  await looks(first)
  await until(() => first.sent.length === 1)
  const next = await afterCrash(t, home!, first)
  assert.deepEqual([next.queue()?.status, next.queue()?.reason, next.waits(), next.sent], ['paused', LATE, ['at its time'], []])
})

const large = (letter: string): UserContent => ({ type: 'image', url: `data:image/png;base64,${letter.repeat(200_000)}`, name: `${letter}.png` })
const UNWRITTEN = 'HarnessDesk could not write to the disk.'

test('what could not be written at once is written as the desk quits', async t => {
  const first = await desk(t)
  const sendAt = Date.now() + HOUR, before = await first.later('set before', sendAt), disk = refuseReplies(first.stateDir)
  await first.later('for later', sendAt)
  disk.let()
  assert.deepEqual((await afterCrash(t, crashed(first), first)).waits(), ['set before'], 'it is not on the disk yet')
  assert.ok(before)
  assert.deepEqual((await again(t, first)).waits(), ['set before', 'for later'])
})

test('what the disk would still hold is not taken back or changed: it is refused, and says so', async t => {
  const first = await desk(t), sendAt = Date.now() + HOUR
  const id = await first.later('set before', sendAt), disk = refuseReplies(first.stateDir), before = first.queue()
  const refused = (done: string) => (error: Error & { wireCode?: string }) => error.message === `${UNWRITTEN} ${done}` && error.wireCode === 'refused'
  await assert.rejects(async () => first.host.call('turn/queue/cancel', { ...first.address, id }), refused('Nothing was removed.'))
  await assert.rejects(async () => first.host.call('turn/queue/clear', first.address), refused('Nothing was removed.'))
  await assert.rejects(async () => first.host.call('turn/queue/update', { ...first.address, id, input: [{ type: 'text', text: 'changed' }] }), refused('The message was not changed.'))
  assert.deepEqual(first.queue(), before, 'the window shows what a restart would bring')
  disk.let()
  await first.host.call('turn/queue/update', { ...first.address, id, input: [{ type: 'text', text: 'changed' }] })
  assert.deepEqual((await afterCrash(t, crashed(first), first)).waits(), ['changed'])
  await first.host.call('turn/queue/cancel', { ...first.address, id })
  assert.deepEqual((await afterCrash(t, crashed(first), first)).waits(), [])
})

for (const how of REFUSALS) for (const beside of [false, true]) test(`a message the disk would still hold does not go: it is held, and goes once when the person asks again (${how} fails${beside ? ', another waits' : ''})`, async t => {
  const first = await desk(t)
  const sendAt = Date.now() + HOUR, id = await first.later('only once', sendAt), other = beside ? [await first.later('another', sendAt, [large('A')])] : []
  const before = first.queue()!.messages, words = beside ? ['only once', 'another'] : ['only once']
  const disk = refuseReplies(first.stateDir, how)
  await first.now(id)
  assert.deepEqual([first.sent, first.queue()?.status, first.queue()?.reason, first.queue()?.messages], [[], 'paused', UNWRITTEN, before])
  // The home as it is now still has it with its time ahead. It never went, so there it goes once too.
  disk.let()
  assert.deepEqual((await afterCrash(t, crashed(first), first)).waits(), words)
  await first.now(id)
  assert.deepEqual([first.sent, first.queue()?.messages.map(message => message.id) ?? []], [['only once'], other])
  for (const one of other) await first.host.call('turn/queue/cancel', { ...first.address, id: one })
  assert.deepEqual((await again(t, first)).waits(), [])
})

test('at its time too it does not go while the disk refuses, nor behind a turn', async t => {
  for (const timed of [true, false]) {
    const first = await desk(t), sendAt = Date.now() + HOUR
    if (timed) await first.later('waits', sendAt)
    else { first.does.work = true; await first.say('first turn'); await first.say('waits') }
    const disk = refuseReplies(first.stateDir), sent = [...first.sent]
    if (timed) { clockAt(t, sendAt); await looks(first) } else first.live().finish()
    await until(() => first.queue()?.status === 'paused' || first.sent.length > sent.length)
    assert.deepEqual([first.sent, first.queue()?.reason, first.waits()], [sent, UNWRITTEN, ['waits']], timed ? 'timed' : 'behind a turn')
    disk.let()
  }
})

test('added to a running turn while the disk refuses, a message stays where it was, held', async t => {
  const first = await desk(t), added: string[] = []
  first.does.work = true
  await first.say('first turn')
  const id = await first.later('into the turn', Date.now() + HOUR), before = first.queue()!.messages
  const live = first.live(), steer = live.steer.bind(live), disk = refuseReplies(first.stateDir)
  live.steer = (input, ...rest) => { added.push(wordsOf(input)); return steer(input, ...rest) }
  await assert.rejects(first.now(id), new RegExp(UNWRITTEN))
  assert.deepEqual([added, first.queue()?.status, first.queue()?.reason, first.queue()?.messages], [[], 'paused', UNWRITTEN, before])
  disk.let()
  await first.now(id)
  assert.deepEqual([added, first.queue()], [['into the turn'], undefined])
})

test('a device\'s message is still held to it when a write fails as the desk starts', async t => {
  const first = await desk(t), sendAt = Date.now() + HOUR, id = await first.later('from the phone', sendAt)
  first.host.registry.holdQueued(first.record(), Object.assign(() => {}, { sender: 'phone-1' }), id)
  await first.end()
  const save = SessionIndex.prototype.saveReplies
  t.after(() => { SessionIndex.prototype.saveReplies = save })
  let writes = 0
  SessionIndex.prototype.saveReplies = function (...args) { writes += 1; if (writes > 1) throw new Error('disk full'); return save.apply(this, args) }
  const second = await desk(t, first.stateDir, String(first.address.sessionId)), home = crashed(second)
  SessionIndex.prototype.saveReplies = save
  const third = await afterCrash(t, home, second)
  clockAt(t, sendAt)
  await looks(third)
  await until(() => third.queue()?.status === 'paused' || third.sent.length > 0)
  assert.deepEqual([third.sent, third.waits()], [[], ['from the phone']])
})

test('a large picture is written once, beside its queue, and goes with its message', async t => {
  const first = await desk(t), at = Date.now() + HOUR
  const one = await first.later('one', at, [large('A')]), two = await first.later('two', at + 1, [large('B'), large('C')])
  const before = first.queue(), database = new DatabaseSync(join(first.stateDir, 'sessions.sqlite'), { readOnly: true })
  t.after(() => database.close())
  const pictures = () => database.prepare('SELECT rowid, key FROM paused_pictures ORDER BY rowid').all().map(row => String(row['key']))
  const row = () => String(database.prepare('SELECT queue FROM paused_replies').get()?.['queue'])
  assert.equal(pictures().length, 3)
  assert.ok(row().length < 2_000, 'the queue itself stays small')
  // A version that keeps pictures in the queue must not take this one for its own, and send a picture that is not there.
  assert.equal(JSON.parse(row()).status, undefined)
  const kept = pictures()
  await first.host.call('turn/queue/move', { ...first.address, id: two, to: 0 })
  assert.deepEqual(pictures(), kept, 'a move writes no picture again')
  await first.host.call('turn/queue/move', { ...first.address, id: one, to: 0 })
  assert.deepEqual((await afterCrash(t, crashed(first), first)).queue(), before)
  await first.host.call('turn/queue/cancel', { ...first.address, id: two })
  assert.equal(pictures().length, 1)
  await first.now(one)
  assert.equal(pictures().length, 0)
})

test('a message whose picture cannot be read any more comes back held, says so, and is never sent empty', async t => {
  const first = await desk(t), sendAt = Date.now() + HOUR, GONE = 'A picture of this message could not be read.'
  const three = await first.later('three of them', sendAt, [large('A'), large('B'), large('C')]), bare = await first.later('', sendAt, [large('D')])
  const whole = await first.later('whole', sendAt, [large('E')])
  await first.end()
  const database = new DatabaseSync(join(first.stateDir, 'sessions.sqlite'))
  assert.equal(database.prepare('DELETE FROM paused_pictures WHERE key LIKE ? OR key LIKE ?').run(`%${three}:%:1`, `%${bare}:%`).changes, 2)
  database.close()
  const names = (one: Desk) => one.queue()?.messages.map(message => message.input.flatMap(part => part.type === 'image' ? [`${part.name} ${part.url.at(-1)}`] : []))
  let next = await desk(t, first.stateDir, String(first.address.sessionId))
  for (const round of ['first', 'second']) {
    assert.deepEqual([next.queue()?.status, next.queue()?.reason, next.waits()], ['paused', GONE, ['three of them', '', 'whole']], round)
    assert.deepEqual(next.queue()?.messages.map(message => message.held ?? null), [GONE, GONE, null], round)
    // The first picture is the one that is gone. The two after it move up, each still under its own name.
    assert.deepEqual(names(next), [['B.png B', 'C.png C'], [], ['E.png E']], round)
    if (round === 'first') next = await again(t, next)
  }
  clockAt(t, sendAt)
  await looks(next)
  await pause(100)
  assert.deepEqual(next.sent, [], 'its time is nobody\'s word')
  await next.now(bare).catch(() => {})
  assert.deepEqual([next.sent, next.waits()], [[], ['three of them', '', 'whole']], 'nothing is left of it to send')
  await next.host.call('turn/queue/cancel', { ...next.address, id: bare })
  await next.now(three)
  await until(() => next.queue() === undefined)
  assert.deepEqual(next.sent, ['three of them', 'whole'])
})

for (const [what, failure] of [['the agent refused', Object.assign(new Error('Out of allowance.'), { code: 429 })], ['nobody can say arrived', new Error('The line broke.')]] as const) {
  test(`one that ${what} at its time is kept as it is held then`, async t => {
    const first = await desk(t)
    const sendAt = Date.now() + HOUR
    first.live().sendFailure = failure
    await first.later('did not go', sendAt)
    clockAt(t, sendAt)
    await looks(first)
    await until(() => first.queue()?.status === 'paused')
    const before = first.queue()
    assert.deepEqual([first.waits(), before?.messages[0]?.state], [['did not go'], 'queued'])
    for (const next of [await afterCrash(t, crashed(first), first), await again(t, first)]) assert.deepEqual(next.queue(), before)
  })
}

test('a chat removed with a message set for later keeps it from going, whatever becomes of the chat', async t => {
  const first = await desk(t)
  await first.later('not wanted', Date.now() + HOUR)
  await first.host.call('session/remove', { ...first.address, removed: true })
  const second = await again(t, first)
  assert.deepEqual([second.waits(), second.host.sendLaterAt], [[], null])
  // Opened again much later, from the agent's own list, it does not bring the message back with it.
  await second.host.call('session/resume', { ...second.address })
  const third = await again(t, second)
  assert.deepEqual([third.waits(), third.host.sendLaterAt], [[], null])
})

test('in the archive a message set for later waits for its time over a restart as it does without one', async t => {
  const first = await desk(t)
  const sendAt = Date.now() + HOUR
  await first.later('from the archive', sendAt)
  await first.host.call('session/archive', { ...first.address, archived: true })
  const second = await again(t, first)
  assert.deepEqual([second.waits(), second.host.sendLaterAt], [['from the archive'], sendAt])
  clockAt(t, sendAt)
  await looks(second)
  await until(() => second.sent.length === 1 || second.queue()?.status === 'paused')
  assert.deepEqual(second.sent, ['from the archive'])
})

test('one a device let go before the restart is not sent for it afterwards', async t => {
  const first = await desk(t)
  const sendAt = Date.now() + HOUR, id = await first.later('from the phone', sendAt)
  first.host.registry.holdQueued(first.record(), Object.assign(() => {}, { sender: 'phone-1' }), id)
  const second = await again(t, first)
  assert.equal(second.queue()?.status, 'waiting')
  clockAt(t, sendAt)
  await looks(second)
  await until(() => second.queue()?.status === 'paused')
  assert.match(second.queue()?.reason ?? '', /^A paired device sent this before HarnessDesk restarted/)
  assert.deepEqual([second.sent, second.waits()], [[], ['from the phone']])
  await second.now(id)
  assert.deepEqual(second.sent, ['from the phone'])
})

test('a seat keeps a message the person set for later, and a Team wrapped meanwhile keeps it from going', async t => {
  const { dir } = await makeRepo('hd-queue-restart-'), sendAt = Date.now() + HOUR
  const seated = async (wrap: boolean): Promise<Desk> => {
    const first = await desk(t, undefined, undefined, dir)
    const { host } = first
    await host.call('workspace/open', { path: dir })
    const { goal } = await host.call('goal/create', { root: dir, sentence: 'Finish the change' }) as GoalView
    const card = await host.call('team/add', { room: goal.id, title: 'Finish the change' }) as { id: number }
    await host.call('goal/assign', { goal: goal.id, card: card.id, session: first.address })
    await until(() => first.record().running.size === 0)
    await first.later('to the seat', sendAt)
    if (wrap) {
      await host.call('team/intent', { room: goal.id, id: card.id, action: 'done' })
      const choices = { summary: 'Finished.', cards: [{ id: card.id, resolution: 'finished' as const, reason: null }] }
      for (let tries = 0; ; tries += 1) {
        const preview = await host.call('goal/preview', { goal: goal.id, choices }) as WrapPreview
        try { await host.call('goal/wrap', { goal: goal.id, stamp: preview.stamp, choices }); break }
        catch (error) { if (tries >= 4 || !/changed while you reviewed/.test(String(error))) throw error }
      }
    }
    return again(t, first)
  }
  const open = await seated(false), wrapped = await seated(true)
  clockAt(t, sendAt)
  await looks(open); await looks(wrapped)
  await until(() => open.sent.length === 1)
  assert.deepEqual([open.sent, open.waits()], [['to the seat'], []])
  await until(() => wrapped.queue()?.status === 'paused')
  assert.deepEqual([wrapped.sent, wrapped.queue()?.reason, wrapped.waits()], [[], 'This Team is wrapped', ['to the seat']])
})

test('a chat with a message set for later goes to no other agent, after a restart as before it', async t => {
  const first = await desk(t)
  await first.say('hello')
  await until(() => first.record().running.size === 0)
  await first.later('for this agent', Date.now() + HOUR)
  const switched = (one: Desk, attemptId: string): Promise<unknown> => {
    const other = new FakeRuntime({ id: runtimeId('other'), name: 'Other agent' })
    one.host.register(other)
    return one.host.call('session/switchAgent', { ...one.address, targetRuntime: other.info.id, attemptId })
  }
  await assert.rejects(switched(first, 'before'), /finish any queued work/)
  const second = await again(t, first)
  await second.host.call('session/resume', { ...second.address })
  await assert.rejects(switched(second, 'after'), /finish any queued work/)
  assert.deepEqual(second.waits(), ['for this agent'])
})

/** A chat whose agent works on, with these replies behind that turn. */
const waitingBehind = async (t: TestContext, replies: readonly string[]): Promise<Desk> => {
  const first = await desk(t)
  first.does.work = true
  await first.say('first turn')
  for (const words of replies) await first.say(words)
  assert.deepEqual([first.queue()?.status, first.waits()], ['waiting', replies])
  return first
}

test('a crash keeps the replies that wait behind a turn, held, and they go only when the person says so', async t => {
  const first = await waitingBehind(t, ['then this', 'and this'])
  const next = await afterCrash(t, crashed(first), first)
  assert.deepEqual([next.queue()?.status, next.queue()?.reason, next.waits()], ['paused', 'HarnessDesk closed unexpectedly.', ['then this', 'and this']])
  await pause(100)
  assert.deepEqual([next.sent, next.host.workInProgress()], [[], 0])
  await next.now(next.queue()!.messages[0]!.id)
  await until(() => next.sent.length === 2)
  assert.deepEqual(next.sent, ['then this', 'and this'])
})

test('a crash as the next reply goes to the agent keeps the ones after it, and not that one', async t => {
  const first = await waitingBehind(t, ['next', 'after it']), live = first.live(), send = live.send.bind(live)
  let home: string | undefined
  live.send = (...args) => { home = crashed(first); return send(...args) }
  live.finish()
  await until(() => first.sent.length === 2)
  const next = await afterCrash(t, home!, first)
  assert.deepEqual([next.queue()?.status, next.waits(), next.sent], ['paused', ['after it'], []])
})

test('a reply that waits is written twice, as it is queued and as it goes, and one that goes straight out never', async t => {
  const first = await desk(t), save = SessionIndex.prototype.saveReplies
  let written = 0
  t.after(() => { SessionIndex.prototype.saveReplies = save })
  SessionIndex.prototype.saveReplies = function (...args) { written += 1; return save.apply(this, args) }
  first.does.work = true
  await first.say('straight out')
  assert.equal(written, 0)
  await first.say('waits')
  assert.equal(written, 1)
  first.live().finish()
  await until(() => first.sent.length === 2 && first.queue() === undefined)
  assert.equal(written, 2)
})
