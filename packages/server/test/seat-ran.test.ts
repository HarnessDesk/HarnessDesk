import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  runtimeId,
  seatRunsWords,
  seatWorkedMs,
  type EvidenceRecord,
  type GoalReceipt,
  type GoalView,
  type SeatId,
  type SeatRecord,
  type WrapPreview,
} from '@harnessdesk/protocol'
import { DEFAULT_REVIEW_SIGNATURE } from '@harnessdesk/plugins'

import { canonical } from '../src/evidence/revision.js'
import { SeatBook } from '../src/evidence/seats.js'
import { EvidenceStore } from '../src/evidence/store.js'
import { renderBody } from '../src/findings/publication.js'
import { runningOn } from '../src/seat.js'
import { evidenceDesk, makeRepo, until, writeAgent } from './fixtures/evidence-desk.js'
import { Client, start, stop } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/*
 * What a Seat ran on and how long it worked: kept from its turns, and said the
 * same while it works, once its chat is put down, after a restart and after
 * its Team is wrapped. What the Agent asked for is never said as what ran.
 */

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test('a member says the model its turns ran on, the last first, through its chat put down, a restart and the wrap', async (t) => {
  const desk = await evidenceDesk(t)
  const { host, runtime, stateDir, repo } = desk
  await writeAgent(stateDir)
  const goal = ((await host.call('goal/create', { root: repo.dir, sentence: 'Review the change' })) as GoalView).goal.id
  const seat = (await host.call('goal/seat', { goal, agent: 'scout' })) as SeatRecord
  const pointer = { runtime: runtimeId('fake'), sessionId: seat.session.sessionId as never }
  const recordOf = async (on = host): Promise<SeatRecord> => (await on.call('evidence/seat', pointer)) as SeatRecord
  const live = runtime.sessions.get(seat.session.sessionId)!
  const idle = (): Promise<true> => until(() => (live.busy ? null : true), 'the member to be idle')
  live.finish()
  await idle()

  const turn = async (model: string): Promise<void> => {
    await host.call('session/options/set', { ...pointer, optionId: 'model', value: model })
    await host.call('turn/send', { ...pointer, input: [{ type: 'text', text: 'Read it' }] })
    await until(() => (live.busy ? true : null), 'the turn to start')
    await wait(30)
  }

  await turn('fake-2')
  // While it works: the model it is on, and a time that is counting.
  const working = await recordOf()
  assert.equal(seatRunsWords(working), 'Fake Runtime · Fake Two, earlier Fake One')
  assert.ok(working.ran?.runningSince !== undefined, 'the running turn is counted')
  live.finish()
  await idle()
  const done = await until(async () => {
    const record = await recordOf()
    return record.ran && record.ran.runningSince === undefined ? record : null
  }, 'the turn to be kept')
  assert.equal(seatRunsWords(done), 'Fake Runtime · Fake Two, earlier Fake One')
  const worked = seatWorkedMs(done.ran, Date.now())
  assert.ok(worked !== null && worked >= 30, `it worked for a while: ${worked}`)

  // Its chat put down, and the model its picker would now show changed: what ran is what ran.
  await host.call('session/close', pointer)
  assert.deepEqual((await recordOf()).ran, done.ran)

  // Wrapped: the receipt keeps the same words and time.
  const choices = { summary: 'Reviewed.', cards: [] }
  const preview = (await host.call('goal/preview', { goal, choices })) as WrapPreview
  const receipt = (await host.call('goal/wrap', { goal, stamp: preview.stamp, choices })) as GoalReceipt
  const member = receipt.members!.find((one) => one.seat === seat.id)!
  assert.deepEqual(member.ran, done.ran)
  assert.equal(member.model, 'Fake Two')
  assert.equal(seatRunsWords(member), 'Fake Runtime · Fake Two, earlier Fake One')

  // A restarted desk reads the same.
  await desk.stop()
  const again = await evidenceDesk(t, {}, { stateDir, repo })
  assert.deepEqual((await recordOf(again.host)).ran, done.ran)
})

test('a turn the desk quit on is kept with the time up to the quit', async (t) => {
  const desk = await evidenceDesk(t)
  await writeAgent(desk.stateDir)
  const goal = ((await desk.host.call('goal/create', { root: desk.repo.dir, sentence: 'Look around' })) as GoalView).goal.id
  const seat = (await desk.host.call('goal/seat', { goal, agent: 'scout' })) as SeatRecord
  const pointer = { runtime: runtimeId('fake'), sessionId: seat.session.sessionId as never }
  const live = desk.runtime.sessions.get(seat.session.sessionId)!
  if (!live.busy) await desk.host.call('turn/send', { ...pointer, input: [{ type: 'text', text: 'Look' }] })
  await until(() => (live.busy ? true : null), 'the turn to start')
  await wait(30)
  await desk.stop()
  const again = await evidenceDesk(t, {}, { stateDir: desk.stateDir, repo: desk.repo })
  const record = (await again.host.call('evidence/seat', pointer)) as SeatRecord
  assert.equal(record.ran?.runningSince, undefined, 'nothing runs after a quit')
  assert.ok(record.ran!.workedMs !== null && record.ran!.workedMs >= 30, `${record.ran!.workedMs}`)
})

test('a Team window is told what a turn runs on by the Seat alone, as it begins and as it ends', async (t) => {
  const harness = await start()
  const client = await Client.connect(harness.server)
  t.after(async () => { client.close(); await stop(harness) })
  await writeAgent(harness.stateDir)
  const repo = await makeRepo()
  await client.call('workspace/open', { path: repo.dir })
  const goal = ((await client.call('goal/create', { root: repo.dir, sentence: 'Look around' })) as GoalView).goal.id
  const seat = (await client.call('goal/seat', { goal, agent: 'scout' })) as SeatRecord
  const live = harness.runtime.sessions.get(seat.session.sessionId)!
  if (!live.busy) await client.call('turn/send', { runtime: 'fake', sessionId: seat.session.sessionId, input: [{ type: 'text', text: 'Look' }] })
  const told = () => client.notifications.flatMap((one) => 'method' in one && one.method === 'seat/ran' && one.params.seat === seat.id ? [one.params] : [])
  await client.until(() => told().some((one) => one.ran.on.length > 0), 5_000, 'what it works on to be told')
  assert.equal(told()[0]!.goal, goal)
  assert.deepEqual(told()[0]!.ran.on, [], 'no model is named before the agent has done anything')
  assert.deepEqual(told().at(-1)!.ran.on, [{ model: 'Fake One', effort: null }])
  assert.ok(told().at(-1)!.ran.runningSince !== undefined)
  live.finish()
  await client.until(() => told().at(-1)!.ran.runningSince === undefined, 5_000, 'its end to be told')
  // A Team read answered now says the same.
  const view = (await client.call('goal/read', { goal })) as GoalView
  assert.deepEqual(view.members.find((one) => one.id === seat.id)!.ran, told().at(-1)!.ran)
})

/** A desk with one chat given a card, so that its Seat has had no turn yet; turns are then played by hand. */
const assigned = async (t: import('node:test').TestContext) => {
  const desk = await evidenceDesk(t)
  const { host, runtime, repo } = desk
  const goal = ((await host.call('goal/create', { root: repo.dir, sentence: 'Review the change' })) as GoalView).goal.id
  const card = (await host.call('team/add', { room: goal, title: 'Review it' })) as { id: number }
  const session = (await host.call('session/create', { runtime: runtimeId('fake'), options: { cwd: repo.dir } })) as { id: string }
  const pointer = { runtime: runtimeId('fake'), sessionId: session.id as never }
  const seat = (await host.call('goal/assign', { goal, card: card.id, session: { runtime: 'fake', sessionId: session.id } })) as SeatRecord
  let turns = 0
  /** One turn on `model`: what arrived in it, any move to another model, and how it ended. */
  const play = async (model: string, steps: readonly Step[], end: { status: 'completed' | 'failed' | 'interrupted'; error?: string } = { status: 'completed' }) => {
    await host.call('session/options/set', { ...pointer, optionId: 'model', value: model })
    const id = `played-${++turns}` as never
    const items: import('@harnessdesk/protocol').AgentItem[] = [{ id: `u-${turns}` as never, type: 'userMessage', content: [{ type: 'text', text: 'Read it' }] }]
    runtime.emit({ type: 'turn/started', sessionId: pointer.sessionId, turn: { id, items: [...items], status: 'inProgress', startedAt: Date.now() } })
    for (const step of steps) {
      if ('moved' in step) {
        runtime.emit({ type: 'turn/model', sessionId: pointer.sessionId, turnId: id, model: step.moved } as never)
        continue
      }
      const item = 'said' in step
        ? { id: `a-${turns}-${items.length}` as never, type: 'assistantMessage' as const, text: step.said }
        : { id: `c-${turns}-${items.length}` as never, type: 'command' as const, command: step.ran, cwd: repo.dir, actions: [], status: 'completed' as const }
      items.push(item as never)
      runtime.emit({ type: 'item/completed', sessionId: pointer.sessionId, turnId: id, item: item as never })
    }
    await wait(5)
    runtime.emit({ type: 'turn/completed', sessionId: pointer.sessionId,
      turn: { id, items, status: end.status, ...(end.error ? { error: { message: end.error } } : {}), completedAt: Date.now() } })
  }
  const words = async (): Promise<string> => seatRunsWords((await host.call('evidence/seat', pointer)) as SeatRecord)
  return { ...desk, goal, seat, pointer, play, words }
}

type Step = { readonly said: string } | { readonly ran: string } | { readonly moved: string }

const LIMIT = 'You have reached your usage limit for this model.'

test('a turn in which the agent did nothing names no model', async (t) => {
  const { play, words } = await assigned(t)
  await play('fake-1', [{ said: 'Two cases are missing.' }])
  assert.equal(await words(), 'Fake Runtime · Fake One')
  await play('fake-2', [], { status: 'failed', error: LIMIT })
  assert.equal(await words(), 'Fake Runtime · Fake One', 'failed at once')
  await play('fake-2', [], { status: 'interrupted' })
  assert.equal(await words(), 'Fake Runtime · Fake One', 'stopped before anything came')
  await play('fake-2', [{ said: LIMIT }], { status: 'failed', error: LIMIT })
  assert.equal(await words(), 'Fake Runtime · Fake One', 'the refusal written in the answer’s place')
})

test('a member whose only turn failed at once is not said to have run on its model', async (t) => {
  const { play, words } = await assigned(t)
  await play('fake-2', [], { status: 'failed', error: LIMIT })
  assert.equal(await words(), 'Fake Runtime · seated on Fake One')
})

test('a turn that did work and then failed or was stopped names its model', async (t) => {
  const { play, words } = await assigned(t)
  await play('fake-1', [{ ran: 'pnpm test' }], { status: 'failed', error: LIMIT })
  assert.equal(await words(), 'Fake Runtime · Fake One')
  await play('fake-2', [{ said: 'Reading the second file now.' }], { status: 'interrupted' })
  assert.equal(await words(), 'Fake Runtime · Fake Two, earlier Fake One')
})

test('an agent that moves to another model within a turn is followed there', async (t) => {
  const { play, words } = await assigned(t)
  await play('fake-1', [{ moved: 'fake-2' }, { said: 'Reviewed.' }])
  assert.equal(await words(), 'Fake Runtime · Fake Two', 'moved before anything came: only the second did the work')
  await play('fake-1', [{ said: 'Reading it.' }, { moved: 'fake-2' }, { said: 'Reviewed.' }])
  assert.equal(await words(), 'Fake Runtime · Fake Two, earlier Fake One', 'both did some')
})

test('a chat given a card is seated on what it has now, not on what an earlier Seat of it had', async (t) => {
  const desk = await evidenceDesk(t)
  const { host, runtime, stateDir, repo } = desk
  await writeAgent(stateDir)
  const goal = ((await host.call('goal/create', { root: repo.dir, sentence: 'Again' })) as GoalView).goal.id
  const card = async (title: string): Promise<number> => ((await host.call('team/add', { room: goal, title })) as { id: number }).id
  const chat = async (): Promise<string> => {
    const session = (await host.call('agent/seat', { id: 'scout', cwd: repo.dir })) as { id: string }
    runtime.sessions.get(session.id)!.finish()
    await until(() => (runtime.sessions.get(session.id)!.busy ? null : true), 'the first turn to end')
    return session.id
  }
  const give = async (sessionId: string, title: string): Promise<SeatRecord> =>
    (await host.call('goal/assign', { goal, card: await card(title), session: { runtime: 'fake', sessionId } })) as SeatRecord

  const open = await chat()
  await host.call('session/options/set', { runtime: runtimeId('fake'), sessionId: open as never, optionId: 'model', value: 'fake-2' })
  assert.equal((await give(open, 'Open chat')).seatLabel, 'Fake Runtime · Fake Two')

  const putDown = await chat()
  await host.call('session/options/set', { runtime: runtimeId('fake'), sessionId: putDown as never, optionId: 'model', value: 'fake-2' })
  await host.call('session/close', { runtime: runtimeId('fake'), sessionId: putDown as never })
  assert.equal((await give(putDown, 'Chat put down')).seatLabel, 'Fake Runtime · Fake Two')
})

/** A turn as the desk keeps it, on one model it has done work on. */
const running = (turn: string, startedAt: number, model: string, effort: string | null = null) =>
  ({ turn, startedAt, endedAt: null, workedMs: null, on: [{ model, effort, at: startedAt, did: true as const }] })
const ended = (turn: string, startedAt: number, endedAt: number, model: string, effort: string | null = null) =>
  ({ ...running(turn, startedAt, model, effort), endedAt, workedMs: endedAt - startedAt })

const opening = (cwd: string, sessionId: string) => ({
  agent: null,
  briefDigest: null,
  seat: { runtime: 'fake', model: 'asked-for' },
  seatLabel: 'Fake Runtime · Fake One · High',
  passedOver: [],
  standing: { kind: 'unknown' as const },
  ceiling: null,
  cwd,
  session: { runtime: 'fake', sessionId },
  board: null,
  role: null,
})

test('a turn a stopped desk never saw end leaves the time unsaid, and keeps the model', async () => {
  const repo = await makeRepo()
  const dir = tempDir('hd-seat-ran-')
  const book = new SeatBook(new EvidenceStore(dir), () => 100)
  const seat = await book.opened(opening(repo.dir, 's1'))
  assert.deepEqual(seat.ran, { on: [], workedMs: 0 })
  assert.equal(seatRunsWords(seat), 'Fake Runtime · seated on Fake One · High', 'before it has done anything, what it was seated on')
  await book.keepTurn(seat.id, running('t1', 110, 'Fake Two'))
  assert.equal(book.byId(seat.id)!.ran!.runningSince, 110)

  const crashed = new SeatBook(new EvidenceStore(dir))
  await crashed.load()
  assert.deepEqual(crashed.byId(seat.id)!.ran, { on: [{ model: 'Fake Two', effort: null }], workedMs: null })

  // Read again while the turn still runs here, as after a restore: it is still running.
  await book.load()
  assert.equal(book.byId(seat.id)!.ran!.runningSince, 110)
})

test('a Seat kept before turns were kept says what it was seated on, and no time', async () => {
  const repo = await makeRepo()
  const dir = tempDir('hd-seat-ran-old-')
  const store = new EvidenceStore(dir)
  const seat = await new SeatBook(store, () => 100).opened(opening(repo.dir, 's1'))
  const project = await canonical(repo.dir)
  const file = join(store.folderOf(project), 'seats.ndjson')
  await writeFile(file, (await readFile(file, 'utf8')).replace('"recordsTurns":true,', ''))

  const book = new SeatBook(new EvidenceStore(dir), () => 200)
  await book.load()
  const old = book.byId(seat.id)!
  assert.equal(old.ran, undefined)
  assert.equal(seatRunsWords(old), 'Fake Runtime · seated on Fake One · High')
  assert.equal(seatWorkedMs(old.ran, 300), null)

  // A turn of it kept from now on names what it ran on; how long it worked in all is still not known.
  await book.keepTurn(old.id, running('t9', 210, 'Fake Two', 'Low'))
  await book.keepTurn(old.id, ended('t9', 210, 260, 'Fake Two', 'Low'))
  assert.deepEqual(book.byId(seat.id)!.ran, { on: [{ model: 'Fake Two', effort: 'Low' }], workedMs: null })
  assert.equal(seatRunsWords(book.byId(seat.id)!), 'Fake Runtime · Fake Two · Low')
})

test('two turns that end at once are both counted, and neither twice', async () => {
  const repo = await makeRepo()
  const dir = tempDir('hd-seat-ran-both-')
  const book = new SeatBook(new EvidenceStore(dir), () => 100)
  const [a, b] = await Promise.all([book.opened(opening(repo.dir, 's1')), book.opened(opening(repo.dir, 's2'))])
  await Promise.all([book.keepTurn(a.id, running('t1', 110, 'Fake One', 'High')), book.keepTurn(b.id, running('t1', 120, 'Fake One', 'High'))])
  const end = (startedAt: number) => ended('t1', startedAt, startedAt + 40, 'Fake One', 'High')
  await Promise.all([book.keepTurn(a.id, end(110)), book.keepTurn(b.id, end(120)), book.keepTurn(a.id, end(110))])
  const again = new SeatBook(new EvidenceStore(dir))
  await again.load()
  for (const read of [book, again]) {
    assert.deepEqual(read.byId(a.id)!.ran, { on: [{ model: 'Fake One', effort: 'High' }], workedMs: 40 })
    assert.deepEqual(read.byId(b.id)!.ran, { on: [{ model: 'Fake One', effort: 'High' }], workedMs: 40 })
  }
})

test('a turn’s model is the name the agent gives it: a default row that names its model counts, "Default" names nothing', () => {
  const model = (currentValue: string, label: string) => runningOn([{ type: 'select', id: 'model', category: 'model', label: 'Model', currentValue, choices: [{ value: currentValue, label }] }])
  assert.deepEqual(model('default', 'Opus 5.6'), { model: 'Opus 5.6', effort: null })
  assert.deepEqual(model('default', 'Default (recommended)'), { model: null, effort: null })
  assert.deepEqual(model('auto', 'Auto'), { model: null, effort: null })
  assert.deepEqual(model('flash-high', 'Flash (High)'), { model: 'Flash', effort: 'High' })
})

test('what was written of a Seat reads the same after the turn learns more', async () => {
  const repo = await makeRepo()
  const dir = tempDir('hd-seat-ran-asof-')
  const book = new SeatBook(new EvidenceStore(dir), () => 100)
  const seat = await book.opened(opening(repo.dir, 's1'))
  const unnamed = { model: null, effort: 'High', at: 110 }
  await book.keepTurn(seat.id, { turn: 't1', startedAt: 110, endedAt: null, workedMs: null, on: [{ ...unnamed, did: true }] })
  // Something is written at 120, before the agent has named its model, and again at 140, after it moved to another.
  const first = book.asOf(seat.id, 120)!
  assert.equal(seatRunsWords(first), 'Fake Runtime · High')
  const moved = { model: 'Fake Two', effort: 'High', at: 130, did: true as const }
  await book.keepTurn(seat.id, { turn: 't1', startedAt: 110, endedAt: null, workedMs: null, on: [{ ...unnamed, did: true }, moved] })
  const second = book.asOf(seat.id, 140)!
  assert.equal(seatRunsWords(second), 'Fake Runtime · Fake Two · High, earlier High')
  await book.keepTurn(seat.id, { turn: 't1', startedAt: 110, endedAt: 160, workedMs: 50, on: [{ ...unnamed, did: true }, moved, { model: 'Fake One', effort: 'High', at: 160, did: true }] })
  assert.deepEqual(book.asOf(seat.id, 120)!.ran!.on, first.ran!.on)
  assert.deepEqual(book.asOf(seat.id, 140)!.ran!.on, second.ran!.on)
  const again = new SeatBook(new EvidenceStore(dir))
  await again.load()
  assert.deepEqual(again.asOf(seat.id, 120)!.ran!.on, first.ran!.on)
  // A model named only as the turn ended takes the place of the unnamed one, from then on.
  await book.keepTurn(seat.id, { turn: 't2', startedAt: 200, endedAt: 240, workedMs: 40, on: [{ ...unnamed, at: 200, did: true }, { model: 'Fake One', effort: 'High', at: 240, naming: true, did: true }] })
  assert.equal(seatRunsWords(book.byId(seat.id)!), 'Fake Runtime · Fake One · High, earlier Fake Two · High, High')
  assert.deepEqual(book.asOf(seat.id, 120)!.ran!.on, first.ran!.on)
})

/** The comment a finding's raise would post for `seat`, built the way publishing builds it, as of when it was written. */
const posted = (book: SeatBook, seat: SeatRecord, observedAt: number): string => {
  const raise = {
    id: 'raise-1', seat: seat.id, observedAt, round: 1,
    fact: { kind: 'finding', id: 'finding-1', state: 'open', at: 'a'.repeat(40) },
    finding: { version: 1, sequence: 1, operation: 'op-1', origin: { goal: 'g1', run: 'r1', round: 1, card: 1, seat: seat.id, at: 'a'.repeat(40) },
      event: { kind: 'raise', title: 'A missing case', body: '', category: 'ordinary', blocking: true, related: null, anchor: null } },
  } as unknown as EvidenceRecord
  return renderBody({ key: 'key-1', evidence: [raise.id], finding: 'finding-1' }, {
    records: new Map([[raise.id, raise]]), seat: (id, at) => book.asOf(id as SeatId, at), template: DEFAULT_REVIEW_SIGNATURE,
  })!
}

test('a turn lost in a crash before it did anything is not counted in what is posted later', async () => {
  const repo = await makeRepo()
  const dir = tempDir('hd-seat-ran-lost-')
  const before = new SeatBook(new EvidenceStore(dir), () => 100)
  const seat = await before.opened(opening(repo.dir, 's1'))
  await before.keepTurn(seat.id, { turn: 'lost', startedAt: 110, endedAt: null, workedMs: null, on: [{ model: 'Lost Model', effort: null, at: 110 }] })

  // The desk comes back and nothing of the turn is running.
  const book = new SeatBook(new EvidenceStore(dir), () => 200)
  await book.load()
  assert.doesNotMatch(posted(book, seat, 500), /Lost Model/, 'though no later turn says it is over')
  await book.keepTurn(seat.id, running('t2', 210, 'Fake Two'))
  const later = posted(book, seat, 220)
  assert.match(later, /Fake Two/)
  assert.doesNotMatch(later, /Lost Model/)
})

test('a post written while its turn runs reads the same once the turn has learned its model', async () => {
  const repo = await makeRepo()
  const dir = tempDir('hd-seat-ran-twice-')
  const book = new SeatBook(new EvidenceStore(dir), () => 100)
  const seat = await book.opened(opening(repo.dir, 's1'))
  const unnamed = { model: null, effort: null, at: 110 }
  await book.keepTurn(seat.id, { turn: 't1', startedAt: 110, endedAt: null, workedMs: null, on: [{ ...unnamed, did: true }] })
  const written = posted(book, seat, 120)
  assert.doesNotMatch(written, /Named Model/)
  await book.keepTurn(seat.id, { turn: 't1', startedAt: 110, endedAt: 150, workedMs: 40,
    on: [{ ...unnamed, did: true }, { model: 'Named Model', effort: null, at: 150, naming: true, did: true }] })
  assert.equal(posted(book, seat, 120), written)
  const restarted = new SeatBook(new EvidenceStore(dir))
  await restarted.load()
  assert.equal(posted(restarted, seat, 120), written)
})

test('keeping a turn moves no evidence generation: it is no fact about the work', async () => {
  const repo = await makeRepo()
  const store = new EvidenceStore(tempDir('hd-seat-ran-fence-'))
  const book = new SeatBook(store, () => 100)
  const seat = await book.opened({ ...opening(repo.dir, 's1'), board: 'goal-1' })
  const project = await canonical(repo.dir)
  const before = [store.generation, store.generationFor(project, 'goal-1')]
  await book.keepTurn(seat.id, running('t1', 110, 'Fake One'))
  await book.keepTurn(seat.id, ended('t1', 110, 150, 'Fake One'))
  assert.deepEqual([store.generation, store.generationFor(project, 'goal-1')], before)
  await book.closeId(seat.id, 'released')
  assert.notEqual(store.generationFor(project, 'goal-1'), before[1], 'a Seat let go still does')
})
