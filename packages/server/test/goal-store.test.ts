import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import type { GoalReceipt } from '@harnessdesk/protocol'

import { migrateDesk } from '../src/goals/migration.js'
import { atomicJson, documentOf, GoalStore, type GoalDocument } from '../src/goals/store.js'
import { goal } from './fixtures/goals.js'
import { tempDir } from './scratch.js'

const document = (id = 'g1'): GoalDocument => ({
  version: 1, goal: goal(id),
  board: { nextIntent: 1, messaging: true, intents: [], channel: [] },
  citations: [], receipt: null, operation: null,
})

const empty = async (): Promise<string> => {
  const home = tempDir('hd-goal-store-')
  await migrateDesk(home, async () => {})
  return home
}

test('create and update are durable, advance once, and do not expose mutable cache objects', async () => {
  const home = await empty()
  const store = new GoalStore(home)
  await store.load()
  await store.save(document('/work/old-room'), null)
  const before = store.read('/work/old-room')
  await store.save({ ...before, goal: { ...before.goal, revision: 1, sentence: 'A new sentence' } }, 0)
  const copy = store.read('/work/old-room')
  ;(copy.goal as { sentence: string }).sentence = 'mutated'
  assert.equal(store.read('/work/old-room').goal.sentence, 'A new sentence')
  const reopened = new GoalStore(home)
  await reopened.load()
  assert.equal(reopened.read('/work/old-room').goal.revision, 1)
  assert.equal(reopened.read('/work/old-room').goal.sentence, 'A new sentence')
  assert.equal((await readdir(join(home, 'goals'))).includes('%2Fwork%2Fold-room.json'), true)
})

test('identity and Run reads use held metadata and follow saves, restores and reloads', async (t) => {
  const home = await empty()
  const store = new GoalStore(home)
  await store.load()
  const fromFlow: GoalDocument = { ...document('flow'),
    goal: goal('flow', { origin: { kind: 'flow', run: 'run-1' } }),
    flowReservation: { run: 'run-1', operation: 'start' } }
  await store.save(fromFlow, null)
  await store.save(document('person'), null)
  await store.restore({ ...document('reserved'), flowReservation: { run: 'run-2', operation: 'start' } }, 9)
  await store.save({ ...fromFlow, goal: { ...fromFlow.goal, revision: 1 },
    flowReservation: { run: 'run-2', operation: 'start' } }, 0)
  const reopened = new GoalStore(home)
  await reopened.load()
  // Neither enumeration needs a mutable document copy, even after reload.
  t.mock.method(globalThis, 'structuredClone', () => { throw new Error('metadata read copied a document') })
  for (const held of [store, reopened]) {
    assert.deepEqual([...held.ids()].sort(), ['flow', 'person', 'reserved'])
    assert.deepEqual(held.forRun('run-1'), ['flow'], 'origin still names the earlier Run')
    assert.deepEqual([...held.forRun('run-2')].sort(), ['flow', 'reserved'], 'current reservations name their own Run')
    assert.deepEqual(held.forRun('missing'), [])
    ;(held.ids() as string[]).push('forged')
    ;(held.forRun('run-1') as string[]).push('forged')
    assert.equal(held.ids().includes('forged'), false)
    assert.deepEqual(held.forRun('run-1'), ['flow'])
  }
})

test('two revision-zero updates serialize and only one wins', async () => {
  const home = await empty()
  const store = new GoalStore(home)
  await store.load()
  const original = document()
  await store.save(original, null)
  const results = await Promise.allSettled(['one', 'two'].map((sentence) => store.save({
    ...original, goal: { ...original.goal, revision: 1, sentence },
  }, 0)))
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  assert.equal(store.read('g1').goal.revision, 1)
})

test('a failed write exposes no unpersisted snapshot and flush repeats the failure', async () => {
  const home = await empty()
  const store = new GoalStore(home, async () => { throw new Error('disk refused') })
  await store.load()
  await assert.rejects(store.save(document(), null), /disk refused/)
  assert.deepEqual(store.list(), [])
  assert.equal(store.problem, 'disk refused')
  await assert.rejects(store.flush(), /disk refused/)
  assert.deepEqual(await readdir(join(home, 'goals')), ['index.json'])
})

test('a create interrupted after its document rename repairs the index on restart', async () => {
  const home = await empty()
  const store = new GoalStore(home, async (file, value) => {
    if (file.endsWith('/index.json')) throw new Error('index sync failed')
    await atomicJson(file, value)
  })
  await store.load()
  const made = document()
  const run = 'run-1'
  await assert.rejects(store.save({ ...made, goal: { ...made.goal, origin: { kind: 'flow', run } } }, null), /index sync failed/)
  // Its own file was written, and that file is what a start reads the store back from. So the Goal is there at once,
  // as it will be after a restart: a start that asks for the Goal of its Run finds it, and is not settled as having none.
  assert.deepEqual(store.list().map(one => one.goal.id), ['g1'])
  assert.deepEqual(store.forRun(run), ['g1'])
  assert.equal(store.problem, 'index sync failed', 'the failed write is still said')
  const reopened = new GoalStore(home)
  await reopened.load()
  assert.equal(reopened.read('g1').goal.id, 'g1')
  assert.deepEqual(reopened.forRun(run), ['g1'])
  assert.deepEqual(JSON.parse(await readFile(join(home, 'goals', 'index.json'), 'utf8')).ids, ['g1'])
})

test('an indexed missing document and a future document version refuse startup without rewriting', async () => {
  const home = await empty()
  const index = JSON.stringify({ version: 1, ids: ['missing'], noticeSeen: true })
  await writeFile(join(home, 'goals', 'index.json'), index)
  await assert.rejects(new GoalStore(home).load(), /indexed Goal missing is missing/)
  assert.equal(await readFile(join(home, 'goals', 'index.json'), 'utf8'), index)
  await writeFile(join(home, 'goals', 'missing.json'), JSON.stringify({ ...document('missing'), version: 2 }))
  await assert.rejects(new GoalStore(home).load(), /Goal document cannot be read/)
})

test('the 8 MiB limit refuses before making a temporary file', async () => {
  const home = await empty()
  await assert.rejects(atomicJson(join(home, 'goals', 'huge.json'), { text: 'x'.repeat(8 * 1024 * 1024) }), /larger than 8 MiB/)
  assert.deepEqual(await readdir(join(home, 'goals')), ['index.json'])
})

test('wrap journals and receipts are validated as complete durable facts', () => {
  const receipt = {
    version: 1 as const, id: 'receipt-1', goal: 'g1', sentence: 'Finish the Goal', wrappedAt: 3,
    summary: 'Finished.', cards: [], seats: [], evidence: [], answers: [], lanes: [], revisions: [],
    citations: [], gaps: [],
  }
  const open = document()
  const wrapping = {
    ...open,
    goal: { ...open.goal, state: 'wrapping' as const, revision: 1 },
    operation: { kind: 'wrap' as const, id: 'operation-1', goal: 'g1', stamp: 'a'.repeat(64), receipt },
  }
  assert.equal(documentOf(wrapping).operation?.kind, 'wrap')
  assert.throws(() => documentOf({ ...wrapping, operation: { ...wrapping.operation, stamp: 'short' } }), /cannot be read/)
  assert.throws(() => documentOf({ ...wrapping, operation: { ...wrapping.operation,
    receipt: { ...receipt, answers: [{ seat: 's1', session: {}, turn: null, text: '', partial: false, stopReason: null }] },
  } }), /cannot be read/)
  assert.throws(() => documentOf({ ...wrapping, goal: { ...wrapping.goal, receipt: 'receipt-1' }, receipt }), /cannot be read/)
  const wrapped = { ...open, goal: { ...open.goal, state: 'wrapped' as const, receipt: 'receipt-1', revision: 1 }, receipt }
  assert.equal(documentOf(wrapped).receipt?.id, 'receipt-1')
})

/*
 * `members` and `evidenceSeats` are optional additions to `GoalReceipt`, on
 * an already-durable shape: a receipt this store already holds, wrapped
 * before either field existed, has neither and must go on being read back
 * exactly as it was. Present, each is validated the same as every other
 * array here — malformed is refused, not silently repaired or dropped.
 */
test('a receipt from before members and evidenceSeats existed is still read; malformed ones are refused', () => {
  const base = {
    version: 1 as const, id: 'receipt-1', goal: 'g1', sentence: 'Finish the Goal', wrappedAt: 3,
    summary: 'Finished.', cards: [], seats: ['seat-1'], evidence: ['fact-1'], answers: [], lanes: [], revisions: [],
    citations: [], gaps: [],
  }
  const open = document()
  const wrappedWith = (receipt: unknown) => documentOf({
    ...open,
    goal: { ...open.goal, state: 'wrapped' as const, receipt: 'receipt-1', revision: 1 },
    receipt,
  })

  // No `members`/`evidenceSeats` at all: the pre-#875 shape, read exactly as before.
  assert.equal(wrappedWith(base).receipt?.id, 'receipt-1')

  // Present and well-formed: an Agent's name, a flow-seated runtime with
  // none, and evidence attributed to a Seat, to nobody, or to a restored
  // Seat by its own captured label (#875 review — a restored Seat has no
  // entry in `members`, so its evidence carries `seatLabel` directly).
  const named = {
    ...base,
    members: [
      { seat: 'seat-1', agent: 'Code reviewer', seatLabel: 'Claude · Opus' },
      { seat: 'seat-2', agent: null, seatLabel: 'Codex · gpt-5.6' },
    ],
    evidenceSeats: [
      { id: 'fact-1', seat: 'seat-1' },
      { id: 'fact-2', seat: null },
      { id: 'fact-3', seat: 'restored-seat', seatLabel: 'Claude · Opus' },
    ],
  }
  assert.equal(wrappedWith(named).receipt?.id, 'receipt-1')

  // Malformed `members`: missing seatLabel, and a non-string agent.
  assert.throws(() => wrappedWith({ ...base, members: [{ seat: 'seat-1', agent: null }] }), /cannot be read/)
  assert.throws(() => wrappedWith({ ...base, members: [{ seat: 'seat-1', agent: 7, seatLabel: 'Claude' }] }), /cannot be read/)
  assert.throws(() => wrappedWith({ ...base, members: 'seat-1' }), /cannot be read/)

  // Malformed `evidenceSeats`: missing id, a non-string non-null seat, and a
  // non-string non-null seatLabel.
  assert.throws(() => wrappedWith({ ...base, evidenceSeats: [{ seat: 'seat-1' }] }), /cannot be read/)
  assert.throws(() => wrappedWith({ ...base, evidenceSeats: [{ id: 'fact-1', seat: 7 }] }), /cannot be read/)
  assert.throws(() => wrappedWith({ ...base, evidenceSeats: [{ id: 'fact-1', seat: 'seat-1', seatLabel: 7 }] }), /cannot be read/)
  assert.throws(() => wrappedWith({ ...base, evidenceSeats: 'fact-1' }), /cannot be read/)
})

test('a receipt says what its Team’s lanes left; one from before that is still read, and a malformed one is refused', () => {
  const open = document('g1')
  const base = {
    version: 1 as const, id: 'receipt-1', goal: 'g1', sentence: 'Finish the Goal', wrappedAt: 3, summary: 'Finished.',
    cards: [], seats: [], evidence: [], answers: [], lanes: [], revisions: [], citations: [], gaps: [],
  }
  const read = (kept?: unknown) => documentOf({ ...open, goal: { ...open.goal, state: 'wrapped' as const, receipt: 'receipt-1', revision: 1 },
    receipt: kept === undefined ? base : { ...base, kept } }).receipt?.kept
  assert.equal(read(), undefined)
  assert.deepEqual(read([]), [])
  const kept = [{ what: 'branch', names: ['harnessdesk/lane-a'], why: 'still checked out' }]
  assert.deepEqual(read(kept), kept)
  for (const bad of [{}, [null], [{ ...kept[0], what: 'folder' }], [{ ...kept[0], names: 'one' }], [{ ...kept[0], why: 3 }]]) {
    assert.throws(() => read(bad), /cannot be read/)
  }
})

/*
 * The host asks whether a wrapped Team keeps a conversation before every send, steer and queued delivery, so the store
 * answers from an index of what its receipts name instead of reading its documents. The index is held in the one place
 * a document enters the store, so it is complete however the document arrived — wrapped in this process, read back at
 * the next start, or brought by a backup — and it says nothing for a Goal that has no receipt yet.
 */
test('the store says which wrapped receipts keep a conversation, however the document arrived', async () => {
  const home = await empty()
  const store = new GoalStore(home)
  await store.load()
  const sat = { runtime: 'fake', sessionId: 'sat' }
  const answered = { runtime: 'fake', sessionId: 'answered' }
  const receipt = (id: string): GoalReceipt => ({
    version: 1, id: `receipt-${id}`, goal: id, sentence: 'Finish the Goal', wrappedAt: 3, summary: 'Finished.',
    cards: [], seats: ['seat-1', 'seat-2'], evidence: [], lanes: [], revisions: [], citations: [], gaps: [],
    // A receipt wrapped before `session` was recorded names a member and no conversation: only its answer does.
    members: [{ seat: 'seat-1', agent: null, seatLabel: 'Seat 1', session: sat }, { seat: 'seat-2', agent: null, seatLabel: 'Seat 2' }],
    answers: [{ seat: 'seat-1', session: answered, turn: null, text: 'Done.', partial: false, stopReason: null }],
  })
  const wrapped = (id: string): GoalDocument => ({
    ...document(id), goal: goal(id, { state: 'wrapped', receipt: `receipt-${id}`, revision: 1 }), receipt: receipt(id),
  })
  const keepers = (one: { runtime: string; sessionId: string }, from: GoalStore = store): string[] =>
    [...from.keptBy(one.runtime, one.sessionId)].sort()

  // Open, and wrapping with its receipt only staged: neither has a receipt to keep anything, and nothing is indexed.
  await store.save(document('g-open'), null)
  await store.save({
    ...document('g-wrapping'), goal: goal('g-wrapping', { state: 'wrapping' }),
    operation: { kind: 'wrap', id: 'operation-1', goal: 'g-wrapping', stamp: 'a'.repeat(64), receipt: receipt('g-wrapping') },
  }, null)
  assert.deepEqual(keepers(sat), [])
  assert.deepEqual(store.standing('g-open'), { state: 'open', restored: false })
  assert.deepEqual(store.standing('g-wrapping'), { state: 'wrapping', restored: false })
  assert.equal(store.standing('g-nowhere'), undefined)

  // Wrapped in this process: the save that writes the receipt is the one that indexes it.
  await store.save(document('g1'), null)
  await store.save(wrapped('g1'), 0)
  assert.deepEqual(keepers(sat), ['g1'])
  assert.deepEqual(keepers(answered), ['g1'])
  assert.deepEqual(keepers({ runtime: 'another', sessionId: 'sat' }), [], 'a conversation is its runtime and its id')
  assert.deepEqual(keepers({ runtime: 'fake', sessionId: 'seat-2' }), [], 'a member with no recorded conversation keeps none')
  assert.deepEqual(store.standing('g1'), { state: 'wrapped', restored: false })

  // Brought by a backup: inert history, and it keeps the conversation as the Goal it was.
  assert.equal(await store.restore(wrapped('g2'), 9), 'restored')
  assert.deepEqual(keepers(sat), ['g1', 'g2'])
  assert.deepEqual(store.standing('g2'), { state: 'wrapped', restored: true })

  // Read back at the next start, in full: nothing the lookup said depended on this process having seen the wrap.
  const reopened = new GoalStore(home)
  await reopened.load()
  assert.deepEqual(keepers(sat, reopened), ['g1', 'g2'])
  assert.deepEqual(keepers(answered, reopened), ['g1', 'g2'])
  assert.deepEqual(keepers({ runtime: 'fake', sessionId: 'seat-2' }, reopened), [])

  // What it hands back is the caller's own: editing it changes nothing the store holds.
  ;(store.keptBy('fake', 'sat') as string[]).push('g-forged')
  assert.deepEqual(keepers(sat), ['g1', 'g2'])
})

test('a trigger’s reserved Goal id is made once and never adopts another Goal', async () => {
  const { GoalPlane } = await import('../src/goals/plane.js')
  const home = await empty()
  const store = new GoalStore(home)
  await store.load()
  const forbidden = async (): Promise<never> => { throw new Error('not in this test') }
  const plane = new GoalPlane(store, {
    seats: { all: () => [], byId: () => null },
    confine: async (input) => ({ root: input.root, cwd: input.cwd ?? input.root }),
    known: async () => null, claimable: () => true, opening: forbidden,
    board: (id) => ({ ...store.read(id).board, id, name: '', root: store.read(id).goal.root, updatedAt: 0, members: [] }) as never,
    evidence: async (id) => ({ room: id, stamp: 1, checks: [], refused: [], unreadable: null, cards: [] }),
    evidenceIds: async () => [], flow: () => undefined, busy: () => false, waits: () => false, stranded: () => false, held: () => false,
    settledFor: async () => {}, answer: async () => ({ answer: null, gaps: [] }), revision: async () => ({ head: null, dirty: null }),
    changed: () => {}, activity: () => {}, ready: () => ({ ok: true }), seatAgent: forbidden, openLegacySeat: forbidden,
    importOpening: forbidden, closeId: forbidden, claim: forbidden, releaseClaim: forbidden, refuseMail: forbidden,
    retainLane: forbidden, finish: forbidden, finishWrap: forbidden, wake: () => {},
  })
  const key = 'a'.repeat(64)
  const id = 'goal-00000000-0000-4000-8000-000000000007'
  const request = {
    key, id, input: { root: '/work/repo', sentence: 'Pull request #7, from trigger review', origin: { kind: 'trigger' as const, trigger: 'review', event: key } },
  }
  const made = await plane.ensureTriggerGoal(request)
  assert.equal(made.goal.id, id)
  assert.deepEqual(made.goal.origin, { kind: 'trigger', trigger: 'review', event: key })
  // Every retry of the same firing finds the same Goal: nothing new is written.
  assert.equal((await plane.ensureTriggerGoal(request)).goal.revision, 0)
  assert.deepEqual(store.list().map((one) => one.goal.id), [id])
  // Anything else under that id refuses rather than adopting it.
  for (const other of [
    { ...request, key: 'b'.repeat(64), input: { ...request.input, origin: { ...request.input.origin, event: 'b'.repeat(64) } } },
    { ...request, input: { ...request.input, origin: { ...request.input.origin, trigger: 'another' } } },
    { ...request, input: { ...request.input, root: '/work/other' } },
    { ...request, input: { ...request.input, sentence: 'Something else' } },
  ]) {
    await assert.rejects(plane.ensureTriggerGoal(other), /already holds this trigger’s reserved id|name the trigger and the firing/)
  }
  // A person's Goal is never adopted under a trigger's key, and an id the desk does not reserve is refused.
  const person = await plane.create({ root: '/work/repo', sentence: 'A person’s Goal' })
  await assert.rejects(plane.ensureTriggerGoal({ ...request, id: person.goal.id }), /Another Goal already holds/)
  await assert.rejects(plane.ensureTriggerGoal({ ...request, id: 'goal-../../x' }), /not one the desk reserves/)
  await assert.rejects(plane.ensureTriggerGoal({ ...request, input: { ...request.input, origin: { ...request.input.origin, event: 'c'.repeat(64) } } }), /name the trigger and the firing/)
  // Read back by a fresh store: the reserved Goal is durable with its origin.
  const reopened = new GoalStore(home)
  await reopened.load()
  assert.deepEqual(reopened.read(id).goal.origin, { kind: 'trigger', trigger: 'review', event: key })
  assert.equal(plane.unattended(id), true)
  assert.equal(plane.unattended(person.goal.id), false)
})


test('backup duplicate comparison ignores local read and ready times', async () => {
  const store = new GoalStore(await empty())
  await store.load()
  const backup = document()
  await store.save(backup, null)
  await store.mark('g1', { lastSeenAt: 20, readyAt: 10 })
  assert.equal(await store.restore(backup, 30), 'duplicate')
  assert.equal(await store.restore({ ...backup, lastSeenAt: 50, readyAt: 40 }, 60), 'duplicate')
  assert.equal(store.read('g1').lastSeenAt, 20)
  assert.equal(store.read('g1').readyAt, 10)
  assert.equal(await store.restore({ ...backup, goal: { ...backup.goal, sentence: 'Different work' } }, 30), 'conflict')
})

test('a Goal whose file was put in place before the save failed is looked at by its id, and one that cannot be told is not said to be missing', async () => {
  const made = document()
  const run = 'run-1'
  const flowGoal = { ...made, goal: { ...made.goal, origin: { kind: 'flow' as const, run } } }
  // The file is renamed into place, and the flush of its folder fails: the save fails with the Goal on disk.
  const landed = await empty()
  const store = new GoalStore(landed, async (file, value) => {
    await atomicJson(file, value)
    if (!file.endsWith('/index.json')) throw new Error('folder flush failed')
  })
  await store.load()
  await assert.rejects(store.save(flowGoal, null), /folder flush failed/)
  assert.deepEqual(store.forRun(run), ['g1'], 'the Goal is there, by the id and revision this save gave it')
  // Nothing was written at all: there is no Goal, and that is certain.
  const none = await empty()
  const refused = new GoalStore(none, async () => { throw new Error('disk refused') })
  await refused.load()
  await assert.rejects(refused.save(flowGoal, null), /disk refused/)
  assert.deepEqual(refused.forRun(run), [])
  // Something stands where the file would be and cannot be read: whether the Goal was saved cannot be told from here.
  const unknown = await empty()
  await mkdir(join(unknown, 'goals', 'g1.json'))
  const blind = new GoalStore(unknown, async () => { throw new Error('disk refused') })
  await blind.load().catch(() => {})
  await assert.rejects(blind.save(flowGoal, null))
  assert.throws(() => blind.forRun(run), /could not tell/)
  assert.deepEqual(blind.forRun('run-other'), [], 'only that run is in doubt')
})

test('a Goal is not written once whoever asked for it may no longer have it, and the store goes on', async () => {
  const dir = await empty()
  const store = new GoalStore(dir)
  await store.load()
  const refusal = new Error('No longer allowed.')
  await assert.rejects(store.save(document('g1'), null, () => { throw refusal }), (error: unknown) => error === refusal)
  assert.equal(store.standing('g1' as never), undefined)
  assert.deepEqual((await readdir(join(dir, 'goals')).catch(() => [])).filter(name => name.startsWith('g1')), [])
  // Asked once, right before the write; and a refusal is not a fault of the store's, so the next Goal is saved.
  let asked = 0
  await store.save(document('g2'), null, () => { asked += 1 })
  assert.equal(asked, 1)
  assert.ok(store.standing('g2' as never))
})

