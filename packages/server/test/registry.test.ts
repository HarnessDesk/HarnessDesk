import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  itemId,
  runtimeId,
  sessionId,
  turnId,
  type AgentEvent,
  type AgentSession,
  type Session,
  type Turn,
} from '@harnessdesk/protocol'

import { SessionRegistry, statedSettings, type SeatedAs, type SessionRecord } from '../src/registry.js'
import { OpenUnavailableError } from '../src/open-coordinator.js'

/**
 * What the host keeps against what a runtime's store says.
 *
 * The registry is the only place that knows both, and the rules it applies are
 * the difference between coming back to a working conversation and coming back
 * to an empty one.
 */

const RUNTIME = runtimeId('fake')
const ID = sessionId('s-1')

const session = (turns: readonly Turn[], overrides: Partial<Session> = {}): Session => ({
  id: ID,
  runtime: RUNTIME,
  cwd: '/w',
  status: { type: 'idle' },
  createdAt: 0,
  updatedAt: 0,
  turns,
  itemsLoaded: true,
  ...overrides,
})

const turn = (id: string, status: Turn['status'], items: number): Turn => ({
  id: turnId(id),
  status,
  items: Array.from({ length: items }, (_, index) => ({
    id: itemId(`${id}-${index}`),
    type: 'assistantMessage' as const,
    text: `part ${index}`,
  })),
})

test('live transitions identify the exact handles and ignore teardown of a removed record', () => {
  const registry = new SessionRegistry()
  const previous = { id: ID } as AgentSession
  const next = { id: ID } as AgentSession
  const seen: (readonly [AgentSession | null, AgentSession | null])[] = []
  registry.onLiveChanged((prior, current) => { seen.push([prior, current]) })
  const oldRecord = registry.upsert(session([]), previous)
  registry.delete(RUNTIME, ID)
  const newRecord = registry.upsert(session([]), next)
  oldRecord.live = null
  assert.equal(registry.get(RUNTIME, ID)?.live, next)
  newRecord.live = previous
  assert.deepEqual(seen, [[null, previous], [previous, null], [null, next], [next, previous]])
  assert.equal(seen[3]?.[0], next)
  assert.equal(seen[3]?.[1], previous)
})

test('removed records retain all host state for Undo and leave every active projection', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([turn('kept', 'completed', 1)]), null)
  registry.enqueue(record, 'queued', [{ type: 'text', text: 'Keep this instruction' }])
  record.restedOptions = { model: 'synthetic-model' }
  registry.holdRemoved(RUNTIME, ID, Date.now() + 8_000)
  assert.equal(registry.forReopen(RUNTIME, ID), record)
  assert.equal(registry.get(RUNTIME, ID), undefined)
  assert.deepEqual(registry.all(), [])
  assert.deepEqual(registry.snapshot(), [])
  assert.deepEqual(registry.queues(), [])
  assert.deepEqual(registry.pendingApprovals(), [])
  assert.deepEqual(registry.tasks(), [])
  assert.equal(registry.restoreRemoved(RUNTIME, ID), record)
  assert.equal(registry.get(RUNTIME, ID), record)
  assert.equal(registry.forReopen(RUNTIME, ID), record)
})

test('the deadline sweep forgets held state, including records without a stored body', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10 })
  const registry = new SessionRegistry()
  registry.upsert(session([]), null)
  registry.holdRemoved(RUNTIME, ID, 8_010)
  registry.sweepRemoved(8_009)
  assert.deepEqual(registry.removalDeadlines(), [8_010])
  registry.sweepRemoved(8_010)
  assert.deepEqual(registry.removalDeadlines(), [])
  assert.equal(registry.restoreRemoved(RUNTIME, ID), undefined)
})

for (const expiry of ['sweep', 'restore'] as const) test(`expiry by ${expiry} retires held queued admissions once, but Undo preserves them`, t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10 })
  const registry = new SessionRegistry()
  const record = registry.upsert(session([]), null)
  let removed = 0
  const admission = Object.assign(async () => {}, { queueRemoved: () => { removed++ } })
  registry.enqueue(record, 'renewal', [{ type: 'text', text: 'Continue' }], undefined, admission)
  registry.pauseQueue(record, 'Waiting')
  registry.holdRemoved(RUNTIME, ID, 8_010)
  registry.sweepRemoved(8_009)
  assert.equal(removed, 0, 'the Undo window retains admission')
  assert.equal(registry.restoreRemoved(RUNTIME, ID), record, 'Undo restores the same record')
  assert.equal(registry.queuedAdmission(record, 'renewal'), admission)
  registry.holdRemoved(RUNTIME, ID, 8_010)
  t.mock.timers.tick(8_000)
  if (expiry === 'sweep') registry.sweepRemoved(8_010)
  else assert.equal(registry.restoreRemoved(RUNTIME, ID), undefined)
  assert.equal(removed, 1, 'expiry retires the admission')
  assert.deepEqual(record.queue.messages, [])
  registry.sweepRemoved(8_010)
  registry.restoreRemoved(RUNTIME, ID)
  registry.delete(RUNTIME, ID)
  assert.equal(removed, 1, 'subsequent cleanup cannot settle twice')
})

test('an explicit reopen cannot restore held state after its deadline or deletion', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10 })
  const registry = new SessionRegistry()
  registry.upsert(session([]), null)
  registry.holdRemoved(RUNTIME, ID, 8_010)
  t.mock.timers.tick(8_000)
  assert.equal(registry.forReopen(RUNTIME, ID), undefined)
  assert.equal(registry.restoreRemoved(RUNTIME, ID), undefined)
  registry.upsert(session([]), null)
  registry.holdRemoved(RUNTIME, ID, 16_010)
  registry.delete(RUNTIME, ID)
  assert.equal(registry.forReopen(RUNTIME, ID), undefined)
  assert.equal(registry.restoreRemoved(RUNTIME, ID), undefined)
})

for (const noticeFirst of [true, false]) {
  test(`an empty registry keeps conversation notices with registration ${noticeFirst ? 'last' : 'first'}`, () => {
    const registry = new SessionRegistry()
    const notice: AgentEvent = { type: 'notice', sessionId: ID, class: 'conversation', level: 'warning', message: 'No tools declared', id: 'tools-1' }
    const repeated: AgentEvent = { ...notice, id: 'tools-2' }
    const opened: AgentEvent = { type: 'session/started', session: session([]) }
    for (const event of noticeFirst ? [notice, repeated, repeated, opened] : [opened, notice, repeated, repeated]) {
      registry.apply(RUNTIME, event)
    }
    const registered = registry.snapshot()[0]!
    assert.deepEqual(registered.turns.flatMap(turn => turn.items).filter(item => item.type === 'notice').map(item => [item.text, item.count]), [['No tools declared', 2]])
    registry.apply(RUNTIME, opened)
    registry.apply(RUNTIME, { type: 'turn/started', sessionId: ID, turn: turn('review', 'inProgress', 0) })
    registry.apply(RUNTIME, repeated)
    const held = registry.snapshot()[0]!
    assert.deepEqual(held.turns.flatMap(turn => turn.items).filter(item => item.type === 'notice').map(item => [item.text, item.count]), [['No tools declared', 2]])
    assert.equal(held.turns.some(turn => String(turn.id).startsWith('notice:')), false)
  })
}

test('pending notices belong to one runtime and are consumed by a read or discarded on deletion', () => {
  const registry = new SessionRegistry()
  const other = runtimeId('other')
  registry.apply(RUNTIME, { type: 'notice', sessionId: ID, level: 'warning', message: 'No tools declared', id: 'tools-1' })
  assert.deepEqual(registry.snapshot(), [], 'a notice cannot invent conversation metadata')
  assert.deepEqual(registry.upsert(session([], { runtime: other }), null).session.turns, [])
  const registered = registry.upsert(session([]), null).session
  assert.equal(registered.turns.flatMap(turn => turn.items).filter(item => item.type === 'notice').length, 1)
  registry.delete(RUNTIME, ID)
  assert.deepEqual(registry.upsert(session([]), null).session.turns, [], 'the consumed buffer cannot replay on another registration')
  const missing = sessionId('missing')
  registry.apply(RUNTIME, { type: 'notice', sessionId: missing, level: 'warning', message: 'No tools declared' })
  registry.delete(RUNTIME, missing)
  assert.deepEqual(registry.upsert(session([], { id: missing }), null).session.turns, [], 'deletion discards an unregistered conversation too')
})

test('closing an unregistered conversation discards its pending notices', () => {
  const registry = new SessionRegistry()
  registry.apply(RUNTIME, { type: 'notice', sessionId: ID, class: 'conversation', level: 'warning', message: 'No tools declared', id: 'tools-1' })
  registry.apply(RUNTIME, { type: 'session/closed', sessionId: ID })

  const registered = registry.apply(RUNTIME, { type: 'session/started', session: session([]) })
  assert.deepEqual(registered?.session.turns, [])
})

test('a read never takes away a turn the host watched, nor its items', (t) => {
  const registry = new SessionRegistry()
  registry.upsert(session([]), null)
  registry.apply(RUNTIME, {
    type: 'turn/started',
    sessionId: ID,
    turn: { id: turnId('t-1'), items: [], status: 'inProgress' },
  })
  registry.upsert(session([turn('t-1', 'inProgress', 3)]), null)

  // The store is behind: it has no idea this turn exists.
  const behind = registry.upsert(session([]), null).session
  assert.equal(behind.turns.length, 1, 'the turn stays')
  assert.equal(behind.turns[0]?.items.length, 3)

  // Or it knows of the turn, but not what streamed inside it.
  const outline = registry.upsert(session([turn('t-1', 'inProgress', 0)]), null).session
  assert.equal(outline.turns[0]?.items.length, 3, 'our items win over the store’s outline')
})

test('turns the conversation itself dropped are not grafted back on', (t) => {
  const registry = new SessionRegistry()
  registry.upsert(session([]), null)
  for (const id of ['t-1', 't-2']) {
    registry.apply(RUNTIME, {
      type: 'turn/started',
      sessionId: ID,
      turn: { id: turnId(id), items: [], status: 'inProgress' },
    })
    registry.apply(RUNTIME, {
      type: 'turn/completed',
      sessionId: ID,
      turn: { id: turnId(id), items: [], status: 'completed' },
    })
  }
  registry.upsert(session([turn('t-1', 'completed', 2), turn('t-2', 'completed', 2)]), null)

  registry.forgetTurns(RUNTIME, ID, 1)
  const rolledBack = registry.upsert(session([turn('t-1', 'completed', 2)]), null).session
  assert.deepEqual(rolledBack.turns.map((entry) => entry.id), ['t-1'])
})

test('a turn nothing here is driving is not in progress, whatever the store says', (t) => {
  const registry = new SessionRegistry()
  // A session read for the first time in this process: its store was written
  // by a run that was killed mid-turn.
  const read = registry.upsert(
    session([turn('t-1', 'completed', 1), turn('t-2', 'inProgress', 2)], { status: { type: 'active' } }),
    null,
  ).session
  assert.equal(read.turns[1]?.status, 'interrupted')
  assert.equal(read.status.type, 'idle')
  assert.equal(read.turns[1]?.items.length, 2, 'what it did get through is kept')
})

test('a runtime going down stops the turns it was running', (t) => {
  const registry = new SessionRegistry()
  registry.upsert(session([]), null)
  registry.apply(RUNTIME, {
    type: 'turn/started',
    sessionId: ID,
    turn: { id: turnId('t-1'), items: [], status: 'inProgress' },
  })
  assert.equal(registry.get(RUNTIME, ID)?.session.turns[0]?.status, 'inProgress')

  registry.detachAll(RUNTIME)
  assert.equal(registry.get(RUNTIME, ID)?.session.turns[0]?.status, 'interrupted')
  // And a read afterwards is not believed either.
  const later = registry.upsert(session([turn('t-1', 'inProgress', 1)]), null).session
  assert.equal(later.turns[0]?.status, 'interrupted')
})

test('a summary-shaped read never erases a transcript', (t) => {
  const registry = new SessionRegistry()
  registry.upsert(session([turn('t-1', 'completed', 4)]), null)
  const summary = registry.upsert(session([], { itemsLoaded: false }), null).session
  assert.equal(summary.itemsLoaded, true)
  assert.equal(summary.turns[0]?.items.length, 4)
})

test('a fork inherits notice classifications without becoming a seated session', () => {
  const registry = new SessionRegistry()
  const opening = itemId('opening')
  registry.upsert(
    session([
      {
        id: turnId('t-1'),
        status: 'completed',
        items: [{ id: opening, type: 'notice', text: 'the standing order' }],
      },
    ]),
    null,
  )

  const fork = registry.upsert(
    session(
      [
        {
          id: turnId('t-1'),
          status: 'completed',
          items: [{ id: opening, type: 'userMessage', content: [{ type: 'text', text: 'the standing order' }] }],
        },
      ],
      { id: sessionId('fork'), forkedFrom: ID },
    ),
    null,
  ).session

  assert.equal(fork.turns[0]?.items[0]?.type, 'notice')
  assert.equal(fork.settings?.agent, undefined)
})

test('a rollback takes the dropped turns out of the host\'s copy as well', () => {
  // #34: only the host's claims on them went, and the turns stayed until the next read.
  const registry = new SessionRegistry()
  registry.upsert(session([turn('t-1', 'completed', 1), turn('t-2', 'completed', 1), turn('t-3', 'completed', 1)]), null)
  registry.forgetTurns(RUNTIME, ID, 1)
  assert.deepEqual(
    registry.get(RUNTIME, ID)?.session.turns.map((entry) => entry.id),
    [turnId('t-1'), turnId('t-2')],
  )
  registry.forgetTurns(RUNTIME, ID, 0)
  assert.equal(registry.get(RUNTIME, ID)?.session.turns.length, 2, 'forgetting none forgets none')
})

test('the Seat attachments were frozen under survives a settings re-announcement, exactly like seatedAs', () => {
  const registry = new SessionRegistry()
  registry.upsert(session([]), null)
  assert.equal(registry.attachmentSeatOf(RUNTIME, ID), null, 'nothing recorded yet for a plain conversation')

  registry.recordAttachmentSeat(RUNTIME, ID, 'seat-1')
  assert.equal(registry.attachmentSeatOf(RUNTIME, ID), 'seat-1')

  // A model change, or any other re-announcement, replaces the whole session
  // read — the runtime has never heard of this Seat, so if the fold read it
  // from the incoming `Session` rather than keeping what is already held,
  // this would silently go back to null.
  registry.apply(RUNTIME, {
    type: 'session/settings',
    sessionId: ID,
    settings: { cwd: '/w', model: 'a-different-model' },
  })
  assert.equal(registry.attachmentSeatOf(RUNTIME, ID), 'seat-1', 'a settings re-announcement must not forget it')

  const reread = registry.upsert(session([], { settings: { cwd: '/w', model: 'a-different-model' } }), null)
  assert.equal(reread.attachmentSeat, 'seat-1', 'a fresh read folded through upsert must not forget it either')

  // A second, unrelated live conversation never sees the first one's Seat.
  const other = sessionId('s-2')
  registry.upsert(session([], { id: other }), null)
  assert.equal(registry.attachmentSeatOf(RUNTIME, other), null, 'one conversation’s Seat must never leak to another')
})

test('transcript revision changes for direct replacement and reconciled reads, and recreation gets a fresh generation', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([turn('a', 'completed', 1)]), null)
  const versioned = record as unknown as { readonly bodyRevision?: number; readonly bodyGeneration?: string }
  assert.equal(typeof versioned.bodyRevision, 'number', 'host body revision exists')
  assert.equal(typeof versioned.bodyGeneration, 'string', 'host body generation exists')
  const generation = versioned.bodyGeneration
  const before = versioned.bodyRevision!
  record.session = { ...record.session, turns: [turn('b', 'completed', 1)] }
  assert.ok(versioned.bodyRevision! > before, 'direct host replacement advances the revision')
  const afterDirect = versioned.bodyRevision!
  registry.upsert(session([turn('c', 'completed', 1)]), null)
  assert.ok(versioned.bodyRevision! > afterDirect, 'read reconciliation advances the revision')
  registry.delete(RUNTIME, ID)
  const recreated = registry.upsert(session([turn('a', 'completed', 1)]), null) as unknown as typeof versioned
  assert.notEqual(recreated.bodyGeneration, generation, 'removed and recreated session cannot reuse a receipt')
})

test('removal followed by undo invalidates a receipt even when the same record returns', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([turn('a', 'completed', 1)]), null)
  const before = record.bodyRevision
  registry.holdRemoved(RUNTIME, ID, Date.now() + 60_000)
  assert.equal(registry.restoreRemoved(RUNTIME, ID), record)
  assert.ok(record.bodyRevision > before, 'a removal boundary must advance the identity fence')
})

test('folding an item event advances the body revision with the actual content', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([turn('a', 'completed', 1)]), null)
  const before = record.bodyRevision
  registry.apply(RUNTIME, { type: 'item/completed', sessionId: ID, turnId: turnId('a'),
    item: { id: itemId('late'), type: 'assistantMessage', text: 'later content' } })
  assert.ok(record.bodyRevision > before)
  assert.equal(record.session.turns[0]?.items.at(-1)?.id, itemId('late'))
})

test('coordinated open detach invalidates even when there is no session record', async () => {
  const registry = new SessionRegistry(), owner = {}
  let rejectLate!: (error: Error) => void
  const result = new Promise<never>((_, reject) => { rejectLate = reject })
  const pending = registry.coordinatedOpen(RUNTIME, ID, owner, () => ({ result, retire: () => new Promise<void>(() => {}) }))
  const refused = assert.rejects(pending, /finishing an earlier open/)
  assert.deepEqual(registry.opens(RUNTIME, ID), { opened: 1, pending: 1 })
  registry.detachAll(RUNTIME, ID)
  await refused
  assert.deepEqual(registry.opens(RUNTIME, ID), { opened: 1, pending: 0 })
  rejectLate(new Error('late'))
})

test('legacy and coordinated open counts do not double count each other', async () => {
  const registry = new SessionRegistry(), owner = {}
  let finish!: (value: object) => void
  const attempt = new Promise<object>(resolve => { finish = resolve })
  const opened = registry.coordinatedOpen(RUNTIME, ID, owner, () => ({ result: attempt, retire: async () => {} }))
  const release = registry.opening(RUNTIME, ID)
  assert.deepEqual(registry.opens(RUNTIME, ID), { opened: 2, pending: 2 })
  release(); assert.deepEqual(registry.opens(RUNTIME, ID), { opened: 2, pending: 1 })
  finish({}); await opened
  assert.deepEqual(registry.opens(RUNTIME, ID), { opened: 2, pending: 0 })
})

test('distinct session owners under one runtime retire independently and retain lifetime counts', async () => {
  const registry = new SessionRegistry(), a = {}, b = {}, replacement = {}, second = sessionId('s-2')
  let oldDone!: (value: object) => void, otherDone!: (value: object) => void
  const oldResult = new Promise<object>(resolve => { oldDone = resolve })
  const otherResult = new Promise<object>(resolve => { otherDone = resolve })
  const old = registry.coordinatedOpen(RUNTIME, ID, a, () => ({ result: oldResult, retire: () => new Promise<void>(() => {}) }))
  const other = registry.coordinatedOpen(RUNTIME, second, b, () => ({ result: otherResult, retire: async () => {} }))
  const refused = assert.rejects(old, /finishing an earlier open/)
  assert.equal(registry.opens(RUNTIME, ID).pending, 1); assert.equal(registry.opens(RUNTIME, second).pending, 1)
  registry.coordinatedOwnerDied(RUNTIME, a); await refused
  assert.equal(registry.opens(RUNTIME, second).pending, 1)
  const next = registry.coordinatedOpen(RUNTIME, ID, replacement, () => ({ result: Promise.resolve({}), retire: async () => {} }))
  await next; assert.deepEqual(registry.opens(RUNTIME, ID), { opened: 2, pending: 0 })
  const handle = {}; otherDone(handle); assert.equal(await other, handle)
  oldDone({}); await oldResult
})

test('unbound admissions watch only their own observer; binding replaces that watch', async () => {
  const registry = new SessionRegistry(), oldOwner = {}, newOwner = {}, otherOwner = {}, second = sessionId('observer-other')
  let release!: (value: object) => void
  const gate = new Promise<object>(resolve => { release = resolve })
  const pending = registry.coordinatedAdmission(RUNTIME, ID, oldOwner, (_authority, _bindOwner) => {
    return { result: gate, retire: async () => {} }
  })
  let releaseOther!: (value: object) => void
  const otherGate = new Promise<object>(resolve => { releaseOther = resolve })
  const other = registry.coordinatedAdmission(RUNTIME, second, otherOwner, () => ({ result: otherGate, retire: async () => {} }))
  assert.equal(registry.opens(RUNTIME, ID).pending, 1)
  const refused = assert.rejects(pending, OpenUnavailableError)
  registry.coordinatedOwnerDied(RUNTIME, oldOwner)
  await refused
  assert.equal(registry.opens(RUNTIME, second).pending, 1, 'unrelated observer remains admitted')
  release({})
  releaseOther({})
  await other
  let releaseNext!: (value: object) => void
  const nextGate = new Promise<object>(resolve => { releaseNext = resolve })
  let bindNext!: (owner: object) => void
  const bound = registry.coordinatedAdmission(RUNTIME, ID, newOwner, (_authority, bindOwner) => {
    bindNext = bindOwner
    return { result: nextGate, retire: async () => {} }
  })
  registry.coordinatedOwnerDied(RUNTIME, oldOwner)
  assert.equal(registry.opens(RUNTIME, ID).pending, 1, 'delayed old death cannot revoke a new observer')
  bindNext(newOwner)
  registry.coordinatedOwnerDied(RUNTIME, oldOwner)
  assert.equal(registry.opens(RUNTIME, ID).pending, 1, 'old observer cannot revoke a bound new generation')
  const boundRefused = assert.rejects(bound, OpenUnavailableError)
  registry.coordinatedOwnerDied(RUNTIME, newOwner)
  await boundRefused
  releaseNext({})
})


/**
 * Which of a conversation's extra folders the host itself gave it (`projectRoots`) is the host's to say, as the Agent it
 * was seated as is: a runtime that re-announces its settings knows nothing of it, and one that echoes back what a
 * caller patched in would otherwise let the caller say it.
 */
const held = { cwd: '/w', model: 'm', workspaceRoots: ['/w', '/api', '/notes'] }
const judged = { cwd: '/w', workspaceRoots: ['/w', '/api', '/notes'], projectRoots: ['/api'] }

test('the host\'s judgement of a conversation\'s extra folders is laid over what a runtime announces, for those folders only', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([], { settings: held }), null)
  // Until the host has judged, nothing is said: a reader takes that as none of them being the host's.
  assert.equal(record.session.settings?.projectRoots, undefined)
  assert.equal(registry.judgeRoots(record, judged), true)
  assert.deepEqual(record.session.settings?.projectRoots, ['/api'])
  // Said again, it changes nothing.
  assert.equal(registry.judgeRoots(record, { ...judged }), false)
  // A runtime re-announcing the folders as they were, or claiming a judgement of its own, leaves the host's standing.
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: held })
  assert.deepEqual(record.session.settings?.projectRoots, ['/api'])
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: { ...held, projectRoots: ['/notes', '/api'] } })
  assert.deepEqual(record.session.settings?.projectRoots, ['/api'])
  registry.apply(RUNTIME, { type: 'session/started', session: session([], { settings: { ...held, projectRoots: ['/notes'] } }) })
  assert.deepEqual(record.session.settings?.projectRoots, ['/api'])
})

test('a judgement is not laid over other folders than the ones it was made of, and a claim nobody judged is taken off', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([], { settings: { ...held, projectRoots: ['/notes'] } }), null)
  assert.equal(record.session.settings?.projectRoots, undefined)
  registry.judgeRoots(record, judged)
  // One more folder than were judged: what the host said holds for the folders it saw, and these are others.
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: { ...held, workspaceRoots: [...held.workspaceRoots, '/'], projectRoots: ['/'] } })
  assert.equal(record.session.settings?.projectRoots, undefined)
  // Back to the folders it judged, the judgement stands again.
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: held })
  assert.deepEqual(record.session.settings?.projectRoots, ['/api'])
  // Another working folder is another conversation to judge.
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: { ...held, cwd: '/elsewhere' } })
  assert.equal(record.session.settings?.projectRoots, undefined)
})

test('a judgement is recorded only for the folders the conversation has, so one made of others never displaces it', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([], { settings: held }), null)
  // Made of one folder fewer than the conversation has: it is of a conversation that has since moved on.
  assert.equal(registry.judgeRoots(record, { cwd: '/w', workspaceRoots: ['/w', '/api'], projectRoots: ['/api'] }), false)
  assert.equal(record.rootsJudged, null)
  assert.equal(record.session.settings?.projectRoots, undefined)
  // Of another working folder, it is as much of another conversation.
  assert.equal(registry.judgeRoots(record, { ...judged, cwd: '/elsewhere' }), false)
  assert.equal(record.rootsJudged, null)
  assert.equal(registry.judgeRoots(record, judged), true)
  // And one it is overtaken by leaves what is held where it was.
  assert.equal(registry.judgeRoots(record, { cwd: '/w', workspaceRoots: ['/w', '/notes'], projectRoots: ['/notes'] }), false)
  assert.equal(record.rootsJudged, judged)
  assert.deepEqual(record.session.settings?.projectRoots, ['/api'])
})

test('forgetting a judgement takes it off the conversation, and off what a runtime announces after', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([], { settings: held }), null)
  registry.judgeRoots(record, judged)
  assert.deepEqual(record.session.settings?.projectRoots, ['/api'])
  // It says whether what the conversation says of itself changed, which the caller tells the windows holding it.
  assert.equal(registry.forgetRootsJudged(record), true)
  assert.equal(record.rootsJudged, null)
  assert.equal(record.session.settings?.projectRoots, undefined)
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: held })
  assert.equal(record.session.settings?.projectRoots, undefined)
  // Forgetting what was not judged changes nothing.
  assert.equal(registry.forgetRootsJudged(record), false)
  assert.equal(record.rootsJudged, null)
})

test('the folders the host judged its own are remembered for as long as the conversation is held, whatever is judged of it after', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([], { settings: held }), null)
  assert.deepEqual(record.rootsGiven, [])
  registry.judgeRoots(record, judged)
  assert.deepEqual(record.rootsGiven, ['/api'])
  // Judged again as the links stand, with the repository unlinked since: it was given, and the host remembers it.
  assert.equal(registry.judgeRoots(record, { ...judged, projectRoots: [] }), true)
  assert.deepEqual(record.session.settings?.projectRoots, [])
  assert.deepEqual(record.rootsGiven, ['/api'])
  // Another folder judged its own joins it, and one already remembered is not listed twice.
  const more = [...held.workspaceRoots, '/lib']
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: { ...held, workspaceRoots: more } })
  registry.judgeRoots(record, { cwd: '/w', workspaceRoots: more, projectRoots: ['/lib', '/api'] })
  assert.deepEqual(record.rootsGiven, ['/api', '/lib'])
  // What a runtime announces, and the judgement being taken off, leave it as it is: it is the host's own record.
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: { ...held, workspaceRoots: more } })
  registry.forgetRootsJudged(record)
  assert.deepEqual(record.rootsGiven, ['/api', '/lib'])
})

test('a judgement made of other folders than the conversation has is not remembered as given', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([], { settings: held }), null)
  // Of one folder fewer than the conversation holds, and of another working folder: of conversations that moved on.
  assert.equal(registry.judgeRoots(record, { cwd: '/w', workspaceRoots: ['/w', '/api'], projectRoots: ['/api'] }), false)
  assert.equal(registry.judgeRoots(record, { ...judged, cwd: '/elsewhere' }), false)
  assert.deepEqual(record.rootsGiven, [])
  registry.judgeRoots(record, judged)
  assert.equal(registry.judgeRoots(record, { cwd: '/w', workspaceRoots: ['/w', '/notes'], projectRoots: ['/notes'] }), false)
  assert.deepEqual(record.rootsGiven, ['/api'])
})

/**
 * What an open stated to an agent is the host's word of what the agent holds, and it is the host's only once the agent has
 * answered the open with a handle that attached: an open that was refused, or given up, or whose handle never reached the
 * record, has not told the agent anything the host may count on.
 */
const handle = (id = ID): AgentSession => ({ id }) as AgentSession
const statement = (roots: readonly string[], session = ID) => ({ session, roots, holds: (root: string) => roots.includes(root) })

test('what an open stated to the agent is recorded when the handle that open produced attaches, and not when it is stated', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([], { settings: held }), null)
  assert.equal(record.rootsStated, undefined)
  const opened = handle()
  registry.statedTo(opened, statement(['/w', '/notes']))
  // Stated, and not attached: the agent has said nothing that is on record.
  assert.equal(record.rootsStated, undefined)
  registry.upsert(session([]), opened)
  assert.deepEqual(record.rootsStated, ['/w', '/notes'])
  // It is the record of one open, which is consumed by it: the same handle seen again changes nothing.
  record.rootsStated = undefined
  registry.upsert(session([]), opened)
  assert.equal(record.rootsStated, undefined)
})

test('a handle that never attaches records nothing, and the one that does records what was stated to it and no other', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([], { settings: held }), null)
  const refused = handle(), attached = handle()
  registry.statedTo(refused, statement(['/w', '/api']))
  registry.statedTo(attached, statement(['/w', '/notes']))
  // An open that was given up is never attached, whatever is attached after it.
  registry.upsert(session([]), attached)
  assert.deepEqual(record.rootsStated, ['/w', '/notes'])
  // The one whose handle was given up is still not recorded.
  registry.upsert(session([]), handle())
  assert.deepEqual(record.rootsStated, ['/w', '/notes'])
})

test('a conversation first held with the handle that carries a statement records it as well', () => {
  const registry = new SessionRegistry()
  const opened = handle()
  registry.statedTo(opened, statement(['/w', '/notes']))
  const record = registry.upsert(session([], { settings: held }), opened)
  assert.deepEqual(record.rootsStated, ['/w', '/notes'])
})

test('a statement is recorded of the conversation it was stated for, whichever the handle it came back in is attached to', () => {
  const registry = new SessionRegistry()
  const asked = registry.upsert(session([]), null)
  const other = sessionId('s-2')
  const answered = registry.upsert(session([], { id: other }), null)
  // A runtime that answers the open of one conversation with another's handle has said nothing of the one that was asked.
  const wrong = handle(other)
  registry.statedTo(wrong, statement(['/w', '/notes'], ID))
  registry.upsert(session([], { id: other }), wrong)
  assert.equal(answered.rootsStated, undefined)
  assert.equal(asked.rootsStated, undefined)
  const right = handle()
  registry.statedTo(right, statement(['/w', '/notes'], ID))
  registry.upsert(session([]), right)
  assert.deepEqual(asked.rootsStated, ['/w', '/notes'])
})

test('once a statement is recorded the host stops counting among the folders it gave any that the agent was not told it holds', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([], { settings: held }), null)
  registry.judgeRoots(record, { ...judged, projectRoots: ['/api', '/notes'] })
  assert.deepEqual(record.rootsGiven, ['/api', '/notes'])
  // Not until the open attaches: what the agent held before is what it holds until it has answered.
  const opened = handle()
  registry.statedTo(opened, statement(['/w', '/notes']))
  assert.deepEqual(record.rootsGiven, ['/api', '/notes'])
  registry.upsert(session([]), opened)
  assert.deepEqual(record.rootsGiven, ['/notes'])
  // Nothing beyond its folder: nothing the host gave is held, and nothing is counted.
  const bare = handle()
  registry.statedTo(bare, statement(['/w']))
  registry.upsert(session([]), bare)
  assert.deepEqual(record.rootsGiven, [])
  assert.deepEqual(record.rootsStated, ['/w'])
})

test('what the agent was last stated is forgotten when the host is about to state folders again, and the open that attaches records its own', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([], { settings: held }), null)
  const first = handle()
  registry.statedTo(first, statement(['/w', '/notes']))
  registry.upsert(session([]), first)
  assert.deepEqual(record.rootsStated, ['/w', '/notes'])
  // About to hand it a list, the host no longer knows what it holds, whether the open takes it, refuses it or is given up.
  registry.forgetRootsStated(RUNTIME, ID)
  assert.equal(record.rootsStated, undefined)
  const given = handle()
  registry.statedTo(given, statement(['/w', '/api']))
  assert.equal(record.rootsStated, undefined)
  // An open that never attaches leaves none; the one that does records what it stated.
  registry.upsert(session([]), handle())
  assert.equal(record.rootsStated, undefined)
  registry.upsert(session([]), given)
  assert.deepEqual(record.rootsStated, ['/w', '/api'])
  // Forgetting what was not recorded changes nothing.
  registry.forgetRootsStated(RUNTIME, ID)
  registry.forgetRootsStated(RUNTIME, ID)
  assert.equal(record.rootsStated, undefined)
})

test('forgetting what was stated is of the conversation named and no other, and of one that is not held is nothing', () => {
  const registry = new SessionRegistry()
  const other = sessionId('s-2'), elsewhere = runtimeId('other')
  const asked = registry.upsert(session([], { settings: held }), null)
  const sibling = registry.upsert(session([], { id: other, settings: held }), null)
  const alien = registry.upsert(session([], { runtime: elsewhere, settings: held }), null)
  for (const record of [asked, sibling, alien]) record.rootsStated = ['/w', '/notes']
  registry.forgetRootsStated(RUNTIME, ID)
  assert.equal(asked.rootsStated, undefined)
  assert.deepEqual(sibling.rootsStated, ['/w', '/notes'])
  assert.deepEqual(alien.rootsStated, ['/w', '/notes'])
  registry.forgetRootsStated(RUNTIME, sessionId('not-held'))
  assert.deepEqual(sibling.rootsStated, ['/w', '/notes'])
})

test('a statement is a conversation\'s own record, which no judgement, announcement or closing of the conversation clears, and the agent being detached from it does', () => {
  const registry = new SessionRegistry()
  const record = registry.upsert(session([], { settings: held }), null)
  const opened = handle()
  registry.statedTo(opened, statement(['/w', '/notes']))
  registry.upsert(session([]), opened)
  registry.judgeRoots(record, judged)
  registry.forgetRootsJudged(record)
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: held })
  // The person letting the conversation go leaves the agent as it is: it keeps what it was told.
  registry.apply(RUNTIME, { type: 'session/closed', sessionId: ID })
  assert.deepEqual(record.rootsStated, ['/w', '/notes'])
  // The agent saying it no longer has the conversation is not so: nothing says what it holds when it is back.
  registry.apply(RUNTIME, { type: 'session/detached', sessionId: ID })
  assert.equal(record.rootsStated, undefined)
  // And what the next open states is the record again.
  const reopened = handle()
  registry.statedTo(reopened, statement(['/w', '/api']))
  registry.upsert(session([]), reopened)
  assert.deepEqual(record.rootsStated, ['/w', '/api'])
})

test('detaching the agent from a conversation, or from all of a runtime\'s, forgets what it was last stated of those and of no others', () => {
  const registry = new SessionRegistry()
  const other = sessionId('s-2'), elsewhere = runtimeId('other')
  const stated = (overrides: Partial<Session> = {}) => {
    const record = registry.upsert(session([], { settings: held, ...overrides }), null)
    record.rootsStated = ['/w', '/notes']
    return record
  }
  const asked = stated(), sibling = stated({ id: other }), alien = stated({ runtime: elsewhere })
  registry.detachAll(RUNTIME, ID)
  assert.equal(asked.rootsStated, undefined)
  assert.deepEqual(sibling.rootsStated, ['/w', '/notes'])
  assert.deepEqual(alien.rootsStated, ['/w', '/notes'])
  // A restart of the whole runtime is every conversation it held, and not another runtime's.
  registry.detachAll(RUNTIME)
  assert.equal(sibling.rootsStated, undefined)
  assert.deepEqual(alien.rootsStated, ['/w', '/notes'])
  // The host's own record of what it gave the conversation is not what the agent was told, and is kept.
  registry.judgeRoots(alien, judged)
  registry.detachAll(elsewhere)
  assert.equal(alien.rootsStated, undefined)
  assert.deepEqual(alien.rootsGiven, ['/api'])
})

/**
 * An agent that holds only the folders it is told reports none for a conversation it was handed no list for: a read of
 * it, or a load that stated nothing because the host stated that list already. The host knows what it last stated, and
 * the conversation says what the agent holds, as it did when the list was stated.
 */
const stated = ['/w', '/api', '/notes']
const named = { cwd: '/w', model: 'm' }
const reviewer: SeatedAs = { agent: 'reviewer', name: 'Reviewer', briefDigest: 'digest', standing: { kind: 'unknown' }, seatLabel: 'Seat', passedOver: [], ceiling: null, ceilingNote: null }
const reported = (registry: SessionRegistry) => registry.get(RUNTIME, ID)?.session.settings

/**
 * A conversation whose agent was stated `stated` by an open whose handle attached, as the host binds one only for a handle
 * that reports holding what was stated, and which the host has judged (`judged`) unless it is asked not to.
 */
const statedHolding = (registry: SessionRegistry, judge = true) => {
  const record = registry.upsert(session([], { settings: named }), null)
  const opened = handle()
  registry.statedTo(opened, statement(stated))
  registry.upsert(session([], { settings: held }), opened)
  if (judge) registry.judgeRoots(record, judged)
  return record
}

test('the folders the agent was last stated are laid over what a read or a runtime announces of the conversation where it names none, and attested only as the host judged them', () => {
  const registry = new SessionRegistry()
  const record = statedHolding(registry)
  // As the handle that was stated them reports them, and as the host judged them.
  assert.deepEqual(reported(registry)?.workspaceRoots, stated)
  assert.deepEqual(reported(registry)?.projectRoots, ['/api'])
  // A read of the conversation, and a handle loaded with no list, know of none of them.
  registry.upsert(session([], { settings: named }), null)
  assert.deepEqual(reported(registry)?.workspaceRoots, stated)
  assert.deepEqual(reported(registry)?.projectRoots, ['/api'])
  // So does the runtime re-announcing its settings, whose own claim of what is the host's is not taken.
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: { ...named, model: 'n', projectRoots: ['/notes'] } })
  assert.equal(reported(registry)?.model, 'n')
  assert.deepEqual(reported(registry)?.workspaceRoots, stated)
  assert.deepEqual(reported(registry)?.projectRoots, ['/api'])
  // A handle that names folders is the one that knows, and the judgement was of others than those.
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: { ...named, workspaceRoots: ['/w', '/other'] } })
  assert.deepEqual(reported(registry)?.workspaceRoots, ['/w', '/other'])
  assert.equal(reported(registry)?.projectRoots, undefined)
  // Back to naming none, the record stands again, and the judgement that still holds for it.
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: named })
  assert.deepEqual(reported(registry)?.workspaceRoots, stated)
  assert.deepEqual(reported(registry)?.projectRoots, ['/api'])
  assert.deepEqual(record.rootsStated, stated)
})

test('a folder is said to be the host\'s own only by a judgement of the folders as they are said, never by the statement they were laid from', () => {
  const registry = new SessionRegistry()
  const record = statedHolding(registry, false)
  // Stated and attached, with nothing judged: the folders are said, and none of them is said to be the host's.
  registry.upsert(session([], { settings: named }), null)
  assert.deepEqual(reported(registry)?.workspaceRoots, stated)
  assert.equal(reported(registry)?.projectRoots, undefined)
  registry.upsert(session([], { settings: { ...named, projectRoots: ['/notes', '/api'] } }), null)
  assert.deepEqual(reported(registry)?.workspaceRoots, stated)
  assert.equal(reported(registry)?.projectRoots, undefined)
  // A judgement of other folders than these is not laid over them, and one of these is.
  assert.equal(registry.judgeRoots(record, { cwd: '/w', workspaceRoots: ['/w', '/api'], projectRoots: ['/api'] }), false)
  assert.equal(reported(registry)?.projectRoots, undefined)
  assert.equal(registry.judgeRoots(record, judged), true)
  assert.deepEqual(reported(registry)?.projectRoots, ['/api'])
})

test('the folders laid from a statement stay over what the host judges of them, forgets of them, and the Agent the conversation is seated as', () => {
  const registry = new SessionRegistry()
  const record = statedHolding(registry, false)
  registry.upsert(session([], { settings: named }), null)
  assert.deepEqual(reported(registry)?.workspaceRoots, stated)
  registry.judgeRoots(record, judged)
  assert.deepEqual(reported(registry)?.workspaceRoots, stated)
  assert.deepEqual(reported(registry)?.projectRoots, ['/api'])
  assert.equal(registry.forgetRootsJudged(record), true)
  assert.deepEqual(reported(registry)?.workspaceRoots, stated)
  assert.equal(reported(registry)?.projectRoots, undefined)
  registry.seatAs(RUNTIME, ID, reviewer)
  assert.equal(reported(registry)?.agent, 'reviewer')
  assert.deepEqual(reported(registry)?.workspaceRoots, stated)
})

test('whichever fold of a conversation comes next lays the folders its agent was last stated, where the open that stated them attached a handle that named none', () => {
  const folds: [string, (registry: SessionRegistry, record: SessionRecord) => void][] = [
    ['seating it as an Agent', registry => { registry.seatAs(RUNTIME, ID, reviewer) }],
    ['taking the host\'s judgement of its folders off it', (registry, record) => { assert.equal(registry.forgetRootsJudged(record), true) }],
    ['the runtime announcing its settings', registry => { registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: named }) }],
  ]
  for (const [name, fold] of folds) {
    const registry = new SessionRegistry()
    const record = registry.upsert(session([], { settings: named }), null)
    const opened = handle()
    registry.statedTo(opened, statement(stated))
    registry.upsert(session([], { settings: named }), opened)
    assert.deepEqual(record.rootsStated, stated)
    fold(registry, record)
    assert.deepEqual(reported(registry)?.workspaceRoots, stated, name)
  }
})

test('the folders a statement lays are the ones an agent that was told them reports, and no more of the list than that', () => {
  // Its working folder first, the others once each in the order they were stated, and none where nothing beyond it was.
  assert.deepEqual(statedSettings(named, ['/w', '/api', '/api', '/notes']).workspaceRoots, ['/w', '/api', '/notes'])
  assert.deepEqual(statedSettings(named, ['/api', '/w', '/notes']).workspaceRoots, ['/w', '/api', '/notes'])
  assert.equal(statedSettings(named, ['/w']).workspaceRoots, undefined)
  assert.equal(statedSettings(named, []).workspaceRoots, undefined)
  // As an agent compares them: another spelling of the working folder is a folder it was told of.
  assert.deepEqual(statedSettings(named, ['/w/', '/api']).workspaceRoots, ['/w', '/w/', '/api'])
  // Nothing recorded lays nothing, and what the settings already name is what the handle knows.
  assert.equal(statedSettings(named, undefined), named)
  const reports = { ...named, workspaceRoots: ['/w', '/other'] }
  assert.equal(statedSettings(reports, stated), reports)
  // Everything else about the settings is left as it is.
  assert.deepEqual({ ...statedSettings(named, stated), workspaceRoots: undefined }, { ...named, workspaceRoots: undefined })
})

test('what the agent is no longer said to have been told is no longer laid over what is announced of the conversation', () => {
  const registry = new SessionRegistry()
  const record = statedHolding(registry)
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: named })
  assert.deepEqual(reported(registry)?.workspaceRoots, stated)
  // About to be stated again, or the agent having lost the conversation, the record is gone and nothing is laid after it.
  registry.forgetRootsStated(RUNTIME, ID)
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: named })
  assert.equal(reported(registry)?.workspaceRoots, undefined)
  assert.equal(reported(registry)?.projectRoots, undefined)
  const again = handle()
  registry.statedTo(again, statement(stated))
  registry.upsert(session([], { settings: held }), again)
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: named })
  assert.deepEqual(reported(registry)?.workspaceRoots, stated)
  registry.detachAll(RUNTIME, ID)
  registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: named })
  assert.equal(reported(registry)?.workspaceRoots, undefined)
  assert.equal(record.rootsStated, undefined)
})
