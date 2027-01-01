import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { test } from 'node:test'

import { placeCard, sessionKey } from '@harnessdesk/protocol'
import type { BoardEvidence, FlowExecution, GoalCitation, RuntimeId, SeatRecord } from '@harnessdesk/protocol'

import { GoalPlane, type GoalMemorySupport, type GoalPlanePort } from '../src/goals/plane.js'
import { goalMethods, goalViewForWire } from '../src/methods/goals.js'
import { UNOBSERVED_LOADING_REFUSAL } from '../src/goals/assignments.js'
import { migrateDesk } from '../src/goals/migration.js'
import { MemoryPlane } from '../src/memory/plane.js'
import { atomicJson, GoalStore } from '../src/goals/store.js'
import { goal, intent, seat } from './fixtures/goals.js'
import { tempDir } from './scratch.js'

const exec = promisify(execFile)

test('a Goal is not kept once whoever asked may no longer make it, however long it waited its turn', async () => {
  let slowly: (() => Promise<void>) | null = null
  const { store, plane } = await rig(undefined, undefined, undefined, async () => { await slowly?.() })
  let allowed = true, release!: () => void, reached!: () => void
  const gate = new Promise<void>(resolve => { release = resolve }), held = new Promise<void>(resolve => { reached = resolve })
  const save = store.save.bind(store)
  store.save = async (...given) => { store.save = save; reached(); await gate; return await save(...given) }
  const first = plane.create({ root: '/work/repo', sentence: 'First' })
  await held
  const second = plane.create({ root: '/work/repo', sentence: 'Second' }, { stillAllowed: () => { if (!allowed) throw new Error('Taken away.') } })
  allowed = false
  release()
  await first
  await assert.rejects(second, /Taken away/)
  // The store has a queue of its own, which other writes are in too.
  allowed = true
  let freed!: () => void, writing!: () => void
  const slow = new Promise<void>(resolve => { freed = resolve }), begun = new Promise<void>(resolve => { writing = resolve })
  slowly = async () => { slowly = null; writing(); await slow }
  const other = store.acknowledgeMigration()
  await begun
  const third = plane.create({ root: '/work/repo', sentence: 'Third' }, { stillAllowed: () => { if (!allowed) throw new Error('Taken away.') } })
  await new Promise(resolve => setImmediate(resolve))
  allowed = false
  freed()
  await other
  await assert.rejects(third, /Taken away/)
  assert.deepEqual(store.list().map(one => one.goal.sentence).filter(said => ['First', 'Second', 'Third'].includes(said)), ['First'])
})

/** A real `MemoryPlane`, optionally wrapping `capture` with a caller-controlled delay — this file's own stand-in for the old bare `citationCheck` injection point. */
const rig = async (
  root = '/work/repo',
  delayCapture?: (citation: GoalCitation) => Promise<void>,
  attachmentsObserved?: GoalPlanePort['attachmentsObserved'],
  beforeWrite?: () => Promise<void>,
) => {
  const home = tempDir('hd-goal-plane-')
  await migrateDesk(home, async () => {})
  const store = new GoalStore(home, async (...given) => { await beforeWrite?.(); await atomicJson(...given) })
  await store.load()
  await store.save({
    version: 1, goal: goal('g1', { root, cwd: root }),
    board: { nextIntent: 2, messaging: true, intents: [intent(1, { state: 'done' })], channel: [] },
    citations: [], receipt: null, operation: null,
  }, null)
  let facts: BoardEvidence = { room: 'g1', stamp: 1, checks: [], refused: [], unreadable: null, cards: [] }
  let readError = false
  const seats: SeatRecord[] = []
  const transitions: string[] = []
  const forbidden = async (): Promise<never> => { throw new Error('This test must not seat or close a conversation') }
  const port: GoalPlanePort = {
    seats: { all: () => seats, byId: (id) => seats.find((one) => one.id === id) ?? null },
    confine: async (input) => ({ root: input.root, cwd: input.cwd ?? input.root }),
    known: async () => ({ project: root, busy: false }),
    claimable: () => true,
    opening: forbidden,
    board: (id) => {
      const document = store.read(id)
      return { ...document.board, id, name: document.goal.sentence, root: document.goal.root,
        updatedAt: document.goal.updatedAt, members: [] }
    },
    evidence: async () => { if (readError) throw new Error('evidence unavailable'); return facts },
    evidenceIds: async () => facts.cards.flatMap((card) => card.facts.map((fact) => ({ id: fact.record.id, seat: fact.record.seat ?? null }))),
    flow: () => undefined,
    busy: () => false,
    waits: () => false,
    stranded: () => false,
    held: () => false,
    settledFor: async () => {},
    answer: async () => ({ answer: null, gaps: [] }),
    revision: async () => ({ head: null, dirty: null }),
    changed: () => {},
    activity: (_id, previous, next) => { transitions.push(`${previous}:${next}`) },
    ready: () => ({ ok: true }),
    seatAgent: forbidden,
    openLegacySeat: forbidden,
    importOpening: forbidden,
    closeId: forbidden,
    claim: forbidden,
    releaseClaim: forbidden,
    refuseMail: forbidden,
    retainLane: forbidden,
    finish: forbidden,
    finishWrap: forbidden,
    wake: () => {},
    ...(attachmentsObserved ? { attachmentsObserved } : {}),
  }
  const real = new MemoryPlane(tempDir('hd-goal-plane-memory-'), {
    receiptOf: (id) => { try { return store.read(id).receipt } catch { return null } },
    seats: { byId: (id) => seats.find((one) => one.id === id) ?? null },
  })
  const memory: GoalMemorySupport = {
    capture: async (citation) => {
      if (delayCapture) await delayCapture(citation)
      return real.capture(citation)
    },
    resolve: (citation) => real.resolve(citation),
    register: (index, restored) => real.register(index, restored),
    isKnownRestored: (citation) => real.isKnownRestored(citation),
    readRaw: (key) => real.readRaw(key),
    writeSnapshot: (snapshot) => real.writeSnapshot(snapshot),
    isRegistered: (citation, archive) => real.isRegistered(citation, archive),
  }
  return {
    store, seats, port, transitions,
    plane: new GoalPlane(store, port, undefined, Date.now, memory),
    facts: (next: BoardEvidence) => { facts = next },
    failRead: () => { readError = true },
  }
}

test('unchecked done cards stay on the board without raising Team attention', async () => {
  const proof = await rig()
  const document = proof.store.read('g1')
  await proof.store.save({...document,goal:{...document.goal,revision:1},board:{...document.board,nextIntent:142,intents:Array.from({length:141},(_,n)=>intent(n+1,{state:'done'}))}},0)
  assert.equal((await proof.plane.view('g1')).activity, 'ready-to-wrap')
  assert.equal((await proof.plane.view('g1')).uncheckedDone, 141)
  assert.deepEqual(placeCard({intent:proof.store.read('g1').board.intents[0]!,evidence:undefined,stranded:false,holderWaits:false,forPerson:false,live:false,runStopped:false}), {column:'needs',why:'nothing checked'})
  await proof.plane.refresh('g1')
  assert.deepEqual(proof.transitions, [])
  proof.facts({
    room: 'g1', stamp: 2, checks: ['verify'], refused: [], unreadable: null,
    cards: [{ card: 1, running: [], facts: [{
      record: { id: 'fact', card: { board: 'g1', id: 1 }, observedAt: 2,
        fact: { kind: 'check', name: 'verify', run: 'node --test', exit: 0, timedOut: false,
          at: 'a'.repeat(40), dirty: false, tail: '' } },
      freshness: { state: 'fresh' }, by: null,
    }] }],
  })
  await proof.plane.refresh('g1')
  assert.equal((await proof.plane.view('g1')).activity, 'ready-to-wrap')
  assert.deepEqual(proof.transitions, [])
})

test('an evidence read failure is visible and never makes settled work ready', async () => {
  const proof = await rig()
  proof.failRead()
  const view = await proof.plane.view('g1')
  assert.equal(view.problem, 'evidence unavailable')
  assert.notEqual(view.activity, 'ready-to-wrap')
})

/*
 * `GoalPlane.view` is not only how a `goal/*` method answers a client: its
 * `board` is what `changed` (host.ts) hands straight to `Team.
 * installProjection` to re-sync Team's own copy of the board, which a
 * restart reloads from and which `FlowExecutions.refuseDirty` reads a
 * claim's dirty-paths snapshot from. Stripping it here — where the first
 * version of this fix put it — silently carried the strip into that
 * install path too, and cost a Goal-backed flow card its snapshot on every
 * restart, never refusing a finish that should have been. So `view` itself
 * must stay raw; only `goalViewForWire` (`methods/goals.ts`), applied to
 * what a `goal/*` method actually returns, may drop it.
 */
test('GoalPlane.view keeps a claim whole, dirtyPaths included — installProjection depends on it', async () => {
  const proof = await rig()
  const document = proof.store.read('g1')
  await proof.store.save({
    ...document,
    board: {
      nextIntent: 2, messaging: true, channel: [],
      intents: [intent(1, {
        state: 'claimed',
        claim: { runtime: 'fake' as RuntimeId, sessionId: 's1', at: 1, cwd: '/work/repo', dirtyPaths: ['.env', 'notes.md'] },
      })],
    },
    goal: { ...document.goal, revision: document.goal.revision + 1 },
  }, document.goal.revision)
  const view = await proof.plane.view('g1')
  const claim = view.board.intents.find((one) => one.id === 1)?.claim
  assert.ok(claim, 'the card is claimed')
  assert.deepEqual(claim!.dirtyPaths, ['.env', 'notes.md'], "view() itself is host-only and raw — the wire strip is a separate seam")

  const wired = goalViewForWire(view)
  const wiredClaim = wired.board.intents.find((one) => one.id === 1)?.claim
  assert.ok(wiredClaim, 'still claimed')
  assert.equal('cwd' in wiredClaim!, false)
  assert.equal('dirtyPaths' in wiredClaim!, false, "goalViewForWire is what a goal/* method actually returns to a client")
  const released = proof.store.read('g1')
  await proof.store.save({ ...released,
    board: { ...released.board, intents: [intent(1, { state: 'open', claim: null, previousClaim: claim })] },
    goal: { ...released.goal, revision: released.goal.revision + 1 },
  }, released.goal.revision)
  const releasedView = await proof.plane.view('g1')
  assert.ok(releasedView.board.intents[0]!.previousClaim, 'control: host keeps the released snapshot')
  const releasedWire = goalViewForWire(releasedView).board.intents[0]!
  assert.equal('previousClaim' in releasedWire, false, 'while released, before any reclaim')

  const again = proof.store.read('g1')
  await proof.store.save({ ...again,
    board: { ...again.board, intents: [intent(1, { state: 'done', claim: null, finishedBeside: ['.env', 'notes.md'] })] },
    goal: { ...again.goal, revision: again.goal.revision + 1 },
  }, again.goal.revision)
  const doneView = await proof.plane.view('g1')
  assert.deepEqual(doneView.board.intents[0]!.finishedBeside, ['.env', 'notes.md'], 'control: host keeps it on the finished card')
  assert.equal('finishedBeside' in goalViewForWire(doneView).board.intents[0]!, false, 'and it never leaves the host')
})

test('creation persists an empty Goal without seating; dependency waits still allow a sentence edit', async () => {
  const proof = await rig()
  const created = await proof.plane.create({ root: '/work/repo', sentence: '  A separate effort  ', dependsOn: ['g1'] })
  assert.equal(created.goal.sentence, 'A separate effort')
  assert.deepEqual(created.members, [])
  assert.deepEqual(created.board.intents, [])
  assert.equal(proof.plane.canDispatch(created.goal.id).ok, false)
  const changed = await proof.plane.update(created.goal.id, 0, { sentence: 'A clearer sentence' })
  assert.equal(changed.goal.revision, 1)
  assert.equal(changed.goal.sentence, 'A clearer sentence')
  await assert.rejects(proof.plane.update(created.goal.id, 0, { sentence: 'stale edit' }), /Goal changed/)
})

test('restored Goal history has no members and cannot dispatch or accept edits', async () => {
  const proof = await rig()
  const document = proof.store.read('g1')
  await proof.store.save({ ...document, restored: { at: 2 }, goal: { ...document.goal, revision: 1 } }, 0)
  proof.seats.push(seat())
  const view = await proof.plane.view('g1')
  assert.deepEqual(view.members, [])
  assert.equal(view.activity, null)
  assert.match(view.problem!, /came from a backup/)
  assert.equal(proof.plane.canDispatch('g1').ok, false)
  await assert.rejects(proof.plane.update('g1', 1, { sentence: 'continue' }), /read-only/)
})

test('failed wrap replay keeps startup readable and exposes a retryable read-only problem', async () => {
  const proof = await rig()
  const document = proof.store.read('g1')
  const receipt = {
    version: 1 as const, id: 'receipt-1', goal: 'g1', sentence: document.goal.sentence, wrappedAt: 3,
    summary: 'Finished.', cards: [{ id: 1, resolution: 'finished' as const, reason: null }],
    seats: [], evidence: [], answers: [], lanes: [], revisions: [], citations: [], gaps: [],
  }
  await proof.store.save({
    ...document,
    goal: { ...document.goal, state: 'wrapping', revision: 1 },
    operation: { kind: 'wrap', id: 'wrap-1', goal: 'g1', stamp: 'a'.repeat(64), receipt },
  }, 0)
  await proof.plane.recover()
  const view = await proof.plane.view('g1')
  assert.equal(view.goal.state, 'wrapping')
  assert.match(view.problem!, /Wrapping could not finish: This test must not seat or close a conversation/)
  assert.equal(proof.plane.canDispatch('g1').ok, false)
})

test('citation and dependency commit atomically, deduplicate, and reject cycles or save failure', async () => {
  const root = tempDir('hd-goal-plane-citation-')
  await exec('git', ['init', '-q'], { cwd: root })
  // Citations now name a memory file specifically (decision 1, phase 12):
  // `.harnessdesk/memory/<slug>.md`, never an arbitrary repository path.
  await mkdir(`${root}/.harnessdesk/memory`, { recursive: true })
  await writeFile(`${root}/.harnessdesk/memory/receipt.md`, 'reviewed\n')
  await exec('git', ['add', '.'], { cwd: root })
  await exec('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-qm', 'receipt'], { cwd: root })
  const at = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim()
  const proof = await rig(root)
  const wrapped = (id: string, dependsOn: readonly string[] = []) => {
    const receipt = {
      version: 1 as const, id: `receipt-${id}`, goal: id, sentence: `Wrapped ${id}`, wrappedAt: 2,
      summary: 'Reviewed.', cards: [], seats: [], evidence: [], answers: [], lanes: [], revisions: [], citations: [], gaps: [],
    }
    return {
      version: 1 as const,
      goal: goal(id, { root, cwd: root, sentence: `Wrapped ${id}`, state: 'wrapped', receipt: receipt.id, dependsOn }),
      board: { nextIntent: 1, messaging: true, intents: [], channel: [] },
      citations: [], receipt, operation: null,
    }
  }
  await proof.store.save(wrapped('source'), null)
  const citation = { goal: 'source', receipt: 'receipt-source', project: root, path: '.harnessdesk/memory/receipt.md', at }
  await proof.plane.cite('g1', citation)
  assert.deepEqual(proof.store.read('g1').goal.dependsOn, ['source'])
  assert.deepEqual(proof.store.read('g1').citations, [citation])
  const after = proof.store.read('g1').goal.revision
  await proof.plane.cite('g1', citation)
  assert.equal(proof.store.read('g1').goal.revision, after)
  await assert.rejects(proof.plane.cite('g1', { ...citation, receipt: 'wrong' }), /existing wrapped receipt/)
  assert.equal(proof.store.read('g1').goal.revision, after)

  await proof.store.save({ ...wrapped('cycle-source', ['cycle-target']) }, null)
  await proof.store.save({
    version: 1, goal: goal('cycle-target', { root, cwd: root }),
    board: { nextIntent: 1, messaging: true, intents: [], channel: [] }, citations: [], receipt: null, operation: null,
  }, null)
  await assert.rejects(proof.plane.cite('cycle-target', {
    goal: 'cycle-source', receipt: 'receipt-cycle-source', project: root, path: '.harnessdesk/memory/receipt.md', at,
  }), /wait on each other|circular/)
  assert.deepEqual(proof.store.read('cycle-target').goal.dependsOn, [])
  assert.deepEqual(proof.store.read('cycle-target').citations, [])

  await proof.store.save(wrapped('failure-source'), null)
  await proof.store.save({
    version: 1, goal: goal('failure-target', { root, cwd: root }),
    board: { nextIntent: 1, messaging: true, intents: [], channel: [] }, citations: [], receipt: null, operation: null,
  }, null)
  const save = proof.store.save.bind(proof.store)
  proof.store.save = async () => { throw new Error('injected save failure') }
  await assert.rejects(proof.plane.cite('failure-target', {
    goal: 'failure-source', receipt: 'receipt-failure-source', project: root, path: '.harnessdesk/memory/receipt.md', at,
  }), /injected save failure/)
  proof.store.save = save
  assert.deepEqual(proof.store.read('failure-target').goal.dependsOn, [])
  assert.deepEqual(proof.store.read('failure-target').citations, [])

  let entered!: () => void
  let release!: () => void
  const checking = new Promise<void>((resolve) => { entered = resolve })
  const paused = new Promise<void>((resolve) => { release = resolve })
  const raced = await rig(root, async () => { entered(); await paused })
  await raced.store.save(wrapped('raced-source'), null)
  await raced.store.save({
    version: 1, goal: goal('raced-target', { root, cwd: root }),
    board: { nextIntent: 1, messaging: true, intents: [], channel: [] }, citations: [], receipt: null, operation: null,
  }, null)
  const racedSave = raced.store.save.bind(raced.store)
  let racedWrites = 0
  raced.store.save = async (...args) => { racedWrites += 1; await racedSave(...args) }
  const pending = raced.plane.cite('raced-target', {
    goal: 'raced-source', receipt: 'receipt-raced-source', project: root, path: '.harnessdesk/memory/receipt.md', at,
  })
  await checking
  const closed = wrapped('raced-target')
  await raced.store.save({ ...closed, goal: { ...closed.goal, revision: 1 } }, 0)
  release()
  await assert.rejects(pending, /read-only|finishing/)
  assert.equal(racedWrites, 1)
  assert.deepEqual(raced.store.read('raced-target').citations, [])
})

test('a port that reports unobserved attachment loading refuses to adopt the session into a card', async () => {
  const proof = await rig('/work/repo', undefined, async () => false)
  await assert.rejects(
    proof.plane.assign('g1', 1, { runtime: 'fake', sessionId: 's1' }),
    (error: Error) => error.message === UNOBSERVED_LOADING_REFUSAL,
  )
})

test('a port with nothing to say about attachments keeps letting a claimable card through to commit', async () => {
  // No `attachmentsObserved` at all — the default rig. `opening` stays
  // `forbidden`, so reaching it (rather than an earlier refusal) is itself
  // the proof that nothing upstream of `commit` silently swallowed the
  // missing-port-method case as a refusal.
  const proof = await rig()
  await assert.rejects(proof.plane.assign('g1', 1, { runtime: 'fake', sessionId: 's1' }), /must not seat or close/)
})

test('a wrap refused for a stale stamp never stops a flow run first', async () => {
  const proof = await rig()
  let stopFlowsCalls = 0
  proof.port.stopFlows = async () => { stopFlowsCalls += 1 }
  proof.port.flowLive = () => false
  const choices = { summary: 'Done', cards: [{ id: 1, resolution: 'finished' as const, reason: null }] }
  const preview = await proof.plane.preview('g1', choices)
  // The Goal changed after the preview was taken (its sentence, say) — the
  // stamp taken above no longer matches, so the wrap must be refused. It must
  // be refused *before* anything stops the run this test's flag would catch.
  await proof.plane.update('g1', 0, { sentence: 'Finish something else' })
  await assert.rejects(
    proof.plane.wrap('g1', preview.stamp, choices),
    /changed while you reviewed/,
  )
  assert.equal(stopFlowsCalls, 0, 'a refused wrap must not have stopped the run first')
})

test('a wrap that will proceed does stop flow dispatch, exactly once, before it commits', async () => {
  const proof = await rig()
  let stopFlowsCalls = 0
  proof.port.stopFlows = async () => { stopFlowsCalls += 1 }
  proof.port.flowLive = () => false
  const choices = { summary: 'Done', cards: [{ id: 1, resolution: 'finished' as const, reason: null }] }
  const preview = await proof.plane.preview('g1', choices)
  proof.port.closeId = async () => {}
  proof.port.releaseClaim = async () => {}
  proof.port.refuseMail = async () => {}
  proof.port.retainLane = async () => {}
  proof.port.finishWrap = async () => {}
  const receipt = await proof.plane.wrap('g1', preview.stamp, choices)
  assert.equal(receipt.summary, 'Done')
  assert.equal(stopFlowsCalls, 1, 'a wrap that goes on to commit still stops dispatch, once, as its barrier')
})

/*
 * A receipt names its Seats once, while they are still full — read later,
 * `GoalView.members` answers `[]` for a wrapped Goal (see `membersOf`), so
 * this is the only chance to capture a name at all. An Agent's name is
 * trimmed to `null` rather than kept as an empty or blank string: a receipt
 * that carries `''` reads as "this Seat's Agent is named nothing" rather
 * than "no Agent held it", and `nameOf` in `GoalReceipt.tsx` falls back to
 * `seatLabel` only on `null`.
 */
test('a wrap names each Seat once — an Agent’s name, or its bare seatLabel when blank or absent', async () => {
  const proof = await rig()
  proof.seats.push(
    seat('seat-named', { agent: { id: 'a1', name: '  Reviewer  ', origin: 'project' }, seatLabel: 'Runtime A · Model One', seat: { runtime: 'fake', model: 'model-one' },
      ran: { on: [{ model: 'Model Two', effort: null }], workedMs: 5, runningSince: 9 } }),
    seat('seat-blank', { agent: { id: 'a2', name: '   ', origin: 'project' }, seatLabel: 'Runtime B · Model Two' }),
    seat('seat-none', { agent: null, seatLabel: 'Fake · default' }),
  )
  const choices = { summary: 'Done', cards: [{ id: 1, resolution: 'finished' as const, reason: null }] }
  const preview = await proof.plane.preview('g1', choices)
  assert.deepEqual([...preview.receipt.members ?? []].sort((left, right) => left.seat.localeCompare(right.seat)), [
    { seat: 'seat-blank', agent: null, seatLabel: 'Runtime B · Model Two', name: 'Runtime B · Model Two', model: null, session: {runtime:'fake',sessionId:'seat-blank'} },
    { seat: 'seat-named', agent: 'Reviewer', seatLabel: 'Runtime A · Model One', name: 'Reviewer', model: 'Model Two', ran: { on: [{ model: 'Model Two', effort: null }], workedMs: 5 }, session: {runtime:'fake',sessionId:'seat-named'} },
    { seat: 'seat-none', agent: null, seatLabel: 'Fake · default', name: 'Fake · default', model: null, session: {runtime:'fake',sessionId:'seat-none'} },
  ].sort((left, right) => left.seat.localeCompare(right.seat)))
})

/*
 * A person step a run on this Goal opened is the person's to answer: the
 * Goal itself says it needs them, the same as the board draws the card.
 */
test('a person step of a run on the Goal makes the Goal need its person', async () => {
  const proof = await rig()
  const document = proof.store.read('g1')
  await proof.store.save({
    ...document,
    board: { ...document.board, nextIntent: 3, intents: [intent(1, { state: 'done' }), intent(2, { state: 'open', role: 'close' })] },
    goal: { ...document.goal, revision: 1 },
  }, 0)
  proof.facts({
    room: 'g1', stamp: 2, checks: ['verify'], refused: [], unreadable: null,
    cards: [{ card: 1, running: [], facts: [{
      record: { id: 'fact', card: { board: 'g1', id: 1 }, observedAt: 2,
        fact: { kind: 'check', name: 'verify', run: 'node --test', exit: 0, timedOut: false, at: 'a'.repeat(40), dirty: false, tail: '' } },
      freshness: { state: 'fresh' }, by: null,
    }] }],
  })
  const execution = {
    version: 2, id: 'flow-1', goal: 'g1', state: 'running', reason: null, operations: [], legacyRun: null,
    document: { format: 'agents', flow: { roles: [{ id: 'close', kind: 'person', outcomes: ['closed'] }] } },
    rounds: [{ n: 2, role: 'close', cards: [2], seats: [], evidence: [], state: 'running', cause: 'after:1:to-close' }],
  } as unknown as FlowExecution
  assert.notEqual((await proof.plane.view('g1')).activity, 'needs-you', 'an open card no run addressed to a person is not the person’s')
  proof.port.executions = () => [execution]
  assert.equal((await proof.plane.view('g1')).activity, 'needs-you')
})

/*
 * The other half of the same rule: an unanswered card is the person's own
 * step only while the run that addressed it to them is still asking
 * (`running` or `stalled`). Once that run settles or stops, nothing is
 * asking any more — answering the card would do nothing, so it must not
 * make the Goal read as needing its person, and must not be counted among
 * its person-step waits (`host.ts`'s `#triggerWaits`, which reads this same
 * `flowStepOf`).
 */
test('an open person step needs its person only while the run that opened it is live', async () => {
  const proof = await rig()
  const document = proof.store.read('g1')
  await proof.store.save({
    ...document,
    board: { ...document.board, nextIntent: 3, intents: [intent(2, { state: 'open', role: 'close' })] },
    goal: { ...document.goal, revision: 1 },
  }, 0)
  const executionWith = (state: FlowExecution['state']): FlowExecution => ({
    version: 2, id: 'flow-1', goal: 'g1', state, reason: null, operations: [], legacyRun: null,
    document: { format: 'agents', flow: { roles: [{ id: 'close', kind: 'person', outcomes: ['closed'] }] } },
    rounds: [{ n: 2, role: 'close', cards: [2], seats: [], evidence: [], state: 'running', cause: 'after:1:to-close' }],
  }) as unknown as FlowExecution

  proof.port.executions = () => [executionWith('settled')]
  assert.notEqual((await proof.plane.view('g1')).activity, 'needs-you', 'a settled run is asking nothing more of its unanswered card')

  proof.port.executions = () => [executionWith('stopped')]
  assert.notEqual((await proof.plane.view('g1')).activity, 'needs-you', 'a stopped run is asking nothing more of its unanswered card')
  // The activity of an open Team reads "working" all the same; what a window goes by before it has read the Run is this.
  assert.equal((await proof.plane.view('g1')).stageReason, 'stopped')

  proof.port.executions = () => [executionWith('running')]
  assert.equal((await proof.plane.view('g1')).activity, 'needs-you', 'a live run still asks its person')
})

test('the current Run ending makes its Team need a person, while continued history does not', async () => {
  const proof = await rig()
  const document = proof.store.read('g1')
  await proof.store.save({ ...document,
    goal: { ...document.goal, revision: 1, origin: { kind: 'flow', run: 'old' } },
    board: { ...document.board, intents: [] },
  }, 0)
  const old = { version: 2, id: 'old', goal: 'g1', state: 'settled', rounds: [],
    end: { kind: 'unrouted', card: 1, outcome: 'other' } } as unknown as FlowExecution
  proof.port.executions = () => [old]
  assert.equal((await proof.plane.view('g1')).activity, 'needs-you', 'an unrouted ending needs a door even without a person card')
  // The person's own answer that no rule follows is a decision already made, not a question still waiting.
  proof.port.executions = () => [{ ...old, rounds: [{ n: 1, role: 'align', cards: [1], seats: [], evidence: [], state: 'closed', cause: 'seed' }],
    document: { format: 'agents', flow: { roles: [{ id: 'align', kind: 'person', outcomes: ['other'] }] } } } as unknown as FlowExecution]
  assert.notEqual((await proof.plane.view('g1')).activity, 'needs-you', 'a person’s own answer ended the run')
  for (const end of [{ kind: 'budget', which: 'rounds', used: 2 }, { kind: 'budget', which: 'without-progress', used: 3 }, { kind: 'stalled' }] as const) {
    proof.port.executions = () => [{ ...old, state: 'stalled', end }]
    assert.equal((await proof.plane.view('g1')).activity, 'needs-you', `${end.kind} needs a person`)
  }
  proof.port.executions = () => [{ ...old, state: 'stopped', end: { kind: 'stopped', by: 'desk' } }]
  assert.equal((await proof.plane.view('g1')).activity, 'needs-you', 'a run the desk stopped is not still working')
  const next = { ...old, id: 'next', continues: 'old', state: 'running', end: undefined } as FlowExecution
  const current = proof.store.read('g1')
  await proof.store.save({ ...current, goal: { ...current.goal, revision: 2 },
    flowReservation: { run: 'next', operation: 'start' },
  }, 1)
  for (const end of [undefined, { kind: 'complete' }, { kind: 'stopped', by: 'person' }, { kind: 'stopped', by: 'desk' }] as const) {
    proof.port.executions = () => [{ ...old, state: 'stalled', end: { kind: 'stalled' } }, { ...next, end }]
    assert.equal((await proof.plane.view('g1')).activity, 'working', 'a reserved successor replaces historical attention')
  }
})

test('a Run the person stopped leaves its Team waiting for nobody, but not when somebody asks', async () => {
  const proof = await rig()
  const document = proof.store.read('g1')
  const card = { ...document.board.intents[0]!, id: 1, state: 'done', role: 'writer', claim: null } as typeof document.board.intents[number]
  await proof.store.save({ ...document, goal: { ...document.goal, revision: 1, origin: { kind: 'flow', run: 'run' } }, board: { ...document.board, intents: [card] } }, 0)
  const stopped = (end: FlowExecution['end']) => ({ version: 2, id: 'run', goal: 'g1', state: 'stopped', startedAt: 1, end,
    rounds: [{ n: 1, role: 'writer', cards: [1], seats: [], evidence: [], state: 'closed', cause: 'seed' }],
    document: { format: 'agents', flow: { roles: [{ id: 'writer', kind: 'agent' }] } } }) as unknown as FlowExecution
  const stage = async () => { const view = await proof.plane.view('g1'); return [view.stage, view.stageReason] }
  proof.port.executions = () => [stopped({ kind: 'stopped', by: 'person' })]
  assert.deepEqual(await stage(), ['idle', 'stopped'])
  proof.port.held = () => true
  assert.deepEqual(await stage(), ['you-answer', 'needs-you'], 'a reply that is held')
  proof.port.held = () => false
  proof.port.executions = () => [stopped({ kind: 'stopped', by: 'desk' })]
  assert.deepEqual(await stage(), ['you-answer', 'needs-you'], 'a stop the desk made')
  proof.port.executions = () => [stopped({ kind: 'stopped', by: 'person' })]
  await proof.store.save({ ...proof.store.read('g1'), goal: { ...proof.store.read('g1').goal, revision: 2 },
    board: { ...document.board, intents: [card, { ...card, id: 2, state: 'blocked', blockedBy: 'hand' } as typeof card] } }, 1)
  assert.deepEqual(await stage(), ['you-answer', 'needs-you'], 'a card set aside for the person')
})

test('a card left by a Run that a newer Run continues does not keep its Team from finishing (#2953)', async () => {
  for (const state of ['stalled', 'stopped'] as const) {
    const proof = await rig()
    const document = proof.store.read('g1')
    const card = (id: number, state: string) => ({ ...document.board.intents[0]!, id, state, role: 'writer', claim: null }) as typeof document.board.intents[number]
    await proof.store.save({ ...document, goal: { ...document.goal, revision: 1, origin: { kind: 'flow', run: 'old' } },
      board: { ...document.board, intents: [card(1, 'open'), card(2, 'done')] } }, 0)
    const flow = { format: 'agents', flow: { roles: [{ id: 'writer', kind: 'agent' }] } }
    const round = (cards: number[]) => [{ n: 1, role: 'writer', cards, seats: [], evidence: [], state: 'closed', cause: 'seed' }]
    const old = { version: 2, id: 'old', goal: 'g1', state, startedAt: 1, rounds: round([1]), document: flow,
      end: state === 'stalled' ? { kind: 'stalled' } : { kind: 'stopped', by: 'person' } } as unknown as FlowExecution
    const next = { ...old, id: 'next', continues: 'old', state: 'settled', startedAt: 2, rounds: round([2]), end: { kind: 'complete' } } as unknown as FlowExecution
    proof.port.executions = () => [old]
    assert.equal((await proof.plane.view('g1')).activity, state === 'stalled' ? 'needs-you' : 'working')
    proof.port.executions = () => [old, next]
    const view = await proof.plane.view('g1')
    assert.equal(view.activity, 'ready-to-wrap', state)
    assert.deepEqual(view.board.intents.map((one) => [one.id, one.state]), [[1, 'open'], [2, 'done']], 'it is still there for Wrap to list')
    // A check that was already running on it when the newer Run took over does not keep the Team working either.
    const read = proof.port.evidence
    const running = (card: number) => async () => ({ ...await read('g1'), cards: [{ card, facts: [], running: [{ name: 'verify', startedAt: 1 }] }] }) as unknown as Awaited<ReturnType<typeof read>>
    proof.port.evidence = running(1)
    assert.equal((await proof.plane.view('g1')).activity, 'ready-to-wrap', state)
    proof.port.evidence = running(2)
    assert.equal((await proof.plane.view('g1')).activity, 'working', 'a check on a card of the Run that goes on does')
    proof.port.evidence = read
    // The Run that goes on is still held to its own cards.
    proof.port.executions = () => [old, { ...next, rounds: [] }]
    await proof.store.save({ ...proof.store.read('g1'), goal: { ...proof.store.read('g1').goal, revision: 2 },
      board: { ...document.board, intents: [card(1, 'open'), card(2, 'open')] } }, 1)
    assert.equal((await proof.plane.view('g1')).activity, 'working')
  }
})

/*
 * A finished card must stay finished whatever its run is doing now: the
 * placement rule #996 shared between the board and this Goal's own activity
 * once swept an already-answered reviewer into Needs you alongside a
 * still-unfinished teammate, because their round's run had stalled on that
 * teammate (its account's usage limit, say). Only the unfinished one is the
 * person's; the one that already answered keeps its outcome.
 */
test('a finished person step keeps its place when the run that opened it stalls', async () => {
  const proof = await rig()
  const document = proof.store.read('g1')
  await proof.store.save({
    ...document,
    board: {
      ...document.board, nextIntent: 4,
      intents: [
        intent(2, { state: 'done', role: 'reviewer', outcome: 'approve' }),
        intent(3, { state: 'open', role: 'reviewer' }),
      ],
    },
    goal: { ...document.goal, revision: 1 },
  }, 0)
  const stalled = {
    version: 2, id: 'flow-1', goal: 'g1', state: 'stalled',
    reason: 'Card #3: its Seat hit its account’s usage limit.',
    operations: [], legacyRun: null,
    document: { format: 'agents', flow: { roles: [{ id: 'reviewer', kind: 'person', outcomes: ['approve', 'reject'] }] } },
    rounds: [{ n: 1, role: 'reviewer', cards: [2, 3], seats: [], evidence: [], state: 'running', cause: 'seed' }],
  } as unknown as FlowExecution
  proof.port.executions = () => [stalled]
  assert.equal((await proof.plane.view('g1')).activity, 'needs-you', 'card #3 has not answered, so the Goal still needs its person')

  const answered = proof.store.read('g1')
  await proof.store.save({
    ...answered,
    board: { ...answered.board, intents: [intent(2, { state: 'done', role: 'reviewer', outcome: 'approve' })] },
    goal: { ...answered.goal, revision: 2 },
  }, 1)
  assert.notEqual((await proof.plane.view('g1')).activity, 'needs-you', 'an approved card is not waiting on anyone, even while its run is stalled')
})

test('a wrap holds the board before it reads it, and lets it go once it is done', async () => {
  const proof = await rig()
  const events: string[] = []
  proof.port.holdBoard = (goal, reason) => { events.push(`hold ${goal}: ${reason}`); return () => { events.push('release') } }
  const read = proof.port.evidence
  proof.port.evidence = async (goal) => { events.push('read'); return read(goal) }
  proof.port.flowLive = () => false
  const choices = { summary: 'Done', cards: [{ id: 1, resolution: 'finished' as const, reason: null }] }
  const preview = await proof.plane.preview('g1', choices)
  events.length = 0
  proof.port.closeId = async () => {}
  proof.port.releaseClaim = async () => {}
  proof.port.refuseMail = async () => {}
  proof.port.retainLane = async () => {}
  proof.port.finishWrap = async () => { events.push('finish') }
  await proof.plane.wrap('g1', preview.stamp, choices)
  const held = events.findIndex((one) => one.startsWith('hold g1: This Goal is wrapping'))
  assert.ok(held >= 0, JSON.stringify(events))
  assert.ok(held < events.lastIndexOf('read'), 'held before the read the receipt is built from')
  assert.deepEqual(events.slice(-2), ['finish', 'release'])
})

test('a wrap reviews the cards as the board’s one writer has them, not an older document', async () => {
  const proof = await rig()
  proof.port.cards = () => [intent(1, { state: 'done' }), intent(2, { state: 'open' })]
  const choices = { summary: 'Done', cards: [{ id: 1, resolution: 'finished' as const, reason: null }] }
  await assert.rejects(proof.plane.preview('g1', choices), /Review every card once/)
})

test('goal/cite keeps phase 5’s reach: any committed document may be cited, and only a memory file is retained', async () => {
  const root = tempDir('hd-goal-plane-cite-any-')
  await exec('git', ['init', '-q'], { cwd: root })
  await mkdir(`${root}/docs`, { recursive: true })
  await writeFile(`${root}/docs/receipt.md`, 'reviewed\n')
  await exec('git', ['add', '.'], { cwd: root })
  await exec('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-qm', 'receipt'], { cwd: root })
  const at = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim()
  const proof = await rig(root)
  const receipt = {
    version: 1 as const, id: 'receipt-source', goal: 'source', sentence: 'Wrapped source', wrappedAt: 2,
    summary: 'Reviewed.', cards: [], seats: [], evidence: [], answers: [], lanes: [], revisions: [], citations: [], gaps: [],
  }
  await proof.store.save({
    version: 1, goal: goal('source', { root, cwd: root, sentence: 'Wrapped source', state: 'wrapped', receipt: receipt.id }),
    board: { nextIntent: 1, messaging: true, intents: [], channel: [] }, citations: [], receipt, operation: null,
  }, null)

  const citation = { goal: 'source', receipt: 'receipt-source', project: root, path: 'docs/receipt.md', at }
  await proof.plane.cite('g1', citation)
  assert.deepEqual(proof.store.read('g1').citations, [citation], 'a committed document outside the memory folder is still citable, as in phase 5')
  assert.deepEqual(proof.store.read('g1').goal.dependsOn, ['source'])
  assert.deepEqual(proof.store.read('g1').memory?.citations ?? [], [], 'but it is not retained: retention is for project memory files')
  assert.deepEqual(proof.store.read('g1').memory?.satisfiedCitationSources ?? [], [], 'so a deleted source never satisfies its edge through an archive that does not exist')

  await assert.rejects(
    proof.plane.cite('g1', { ...citation, path: 'docs/missing.md' }),
    /not available at the recorded revision/,
    'phase 5’s own check still refuses a document that is not there',
  )
})

test('wrap reads card titles and the historical holder Seat from board signals, including closed Seats', async () => {
  const proof = await rig()
  const first = seat('first', { openedAt: 1, closed: { at: 5, why: 'released' } })
  const again = seat('again', { openedAt: 6, session: first.session })
  proof.seats.push(first, again)
  const document = proof.store.read('g1')
  await proof.store.save({ ...document, goal: { ...document.goal, revision: document.goal.revision + 1 }, board: { ...document.board,
    intents: [intent(1, { state: 'done', title: 'Bound the retry' })],
    channel: [{ id: 'completed', kind: 'signal', at: 4, signal: 'completed', intent: 1, title: 'Bound the retry', by: { kind: 'agent', runtime: first.session.runtime as RuntimeId, sessionId: first.session.sessionId, title: 'Alpha' } }],
  } }, document.goal.revision)
  const preview = await proof.plane.preview('g1', { summary: 'Checked.', cards: [{ id: 1, resolution: 'finished', reason: null }] })
  assert.deepEqual(preview.receipt.cards, [{ id: 1, title: 'Bound the retry', seat: 'first', resolution: 'finished', reason: null }])
  const current = proof.store.read('g1')
  await proof.store.save({ ...current, goal: { ...current.goal, revision: current.goal.revision + 1 }, board: { ...current.board,
    intents: [intent(1, { state: 'claimed', title: 'Check the retry again', claim: { runtime: again.session.runtime as RuntimeId, sessionId: again.session.sessionId, at: 7 } })],
  } }, current.goal.revision)
  const next = await proof.plane.preview('g1', { summary: 'Kept for later.', cards: [{ id: 1, resolution: 'dropped', reason: 'Deferred' }] })
  assert.equal(next.receipt.cards[0]!.seat, 'again')
})

test('wrap never credits a released or reopened claim when a person finishes the card', async () => {
  for (const boundary of ['released', 'reopened'] as const) {
    const proof = await rig()
    const first = seat('first', { openedAt: 1, closed: { at: 5, why: 'released' } })
    proof.seats.push(first)
    const by = { kind: 'agent' as const, runtime: first.session.runtime as RuntimeId, sessionId: first.session.sessionId, title: 'Alpha' }
    const document = proof.store.read('g1')
    await proof.store.save({ ...document, goal: { ...document.goal, revision: document.goal.revision + 1 }, board: { ...document.board,
      intents: [intent(1, { state: 'done', title: 'Bound the retry' })],
      channel: [
        { id: 'claim', kind: 'signal', at: 2, signal: 'claimed', intent: 1, title: 'Bound the retry', by },
        { id: 'boundary', kind: 'signal', at: 3, signal: boundary, intent: 1, title: 'Bound the retry', by },
        { id: 'finish', kind: 'signal', at: 6, signal: 'completed', intent: 1, title: 'Bound the retry', by: { kind: 'user' } },
      ],
    } }, document.goal.revision)
    const preview = await proof.plane.preview('g1', { summary: 'Finished by a person.', cards: [{ id: 1, resolution: 'finished', reason: null }] })
    assert.deepEqual(preview.receipt.cards, [{ id: 1, title: 'Bound the retry', resolution: 'finished', reason: null }], boundary)
  }
})

test('a Run completed by its person does not keep its finished attempts in Team attention', async () => {
  const proof = await rig()
  const document = proof.store.read('g1')
  const cards = [intent(1, { state: 'done', role: 'competitor' }), intent(2, { state: 'done', role: 'close', outcome: 'merged' })]
  await proof.store.save({ ...document, board: { ...document.board, nextIntent: 3, intents: cards }, goal: { ...document.goal, revision: 1 } }, 0)
  const execution = {
    version: 2, id: 'flow-1', goal: 'g1', state: 'settled', end: { kind: 'complete' }, reason: null, operations: [], legacyRun: null,
    document: { format: 'agents', flow: { roles: [{ id: 'competitor', kind: 'agent' }, { id: 'close', kind: 'person', outcomes: ['merged'] }] } },
    rounds: [{ n: 1, role: 'competitor', cards: [1], seats: [], state: 'closed', cause: 'seed', evidence: [] },
      { n: 2, role: 'close', cards: [2], seats: [], state: 'closed', cause: 'after:1:close', evidence: [] }],
  } as unknown as FlowExecution
  proof.port.executions = () => [execution]
  assert.equal((await proof.plane.view('g1')).activity, 'ready-to-wrap')

  // Run again keeps this Team's board: a completed predecessor stays history
  // when the reservation and live Run select its successor instead.
  const next = { ...execution, id: 'flow-2', continues: execution.id, state: 'running', end: undefined,
    rounds: [{ ...execution.rounds[0]!, cards: [3], state: 'running' }],
  } as FlowExecution
  const continued = proof.store.read('g1')
  await proof.store.save({ ...continued,
    goal: { ...continued.goal, revision: 2, origin: { kind: 'flow', run: execution.id } },
    flowReservation: { run: next.id, operation: 'start' },
    board: { ...continued.board, nextIntent: 4, intents: [...cards, intent(3, { state: 'open', role: 'competitor' })] },
  }, 1)
  proof.port.flowLive = () => true
  proof.port.executions = () => [execution, next]
  assert.equal((await proof.plane.view('g1')).activity, 'working', 'a live successor never revives completed predecessor attention')
  // The active-Run fallback has the same rule once the reservation is gone.
  const running = proof.store.read('g1')
  await proof.store.save({ ...running, goal: { ...running.goal, revision: 3 }, flowReservation: undefined }, 2)
  assert.equal((await proof.plane.view('g1')).activity, 'working')
  proof.seats.push(seat('waiting'))
  proof.port.waits = () => true
  assert.equal((await proof.plane.view('g1')).activity, 'needs-you', 'a separate Seat request still needs its person')
  proof.port.waits = () => false
  proof.port.executions = () => [execution, { ...next, state: 'settled', end: { kind: 'complete' },
    rounds: next.rounds.map(round => ({ ...round, state: 'closed' })) }]
  proof.port.flowLive = () => false
  const finished = proof.store.read('g1')
  await proof.store.save({ ...finished, goal: { ...finished.goal, revision: 4 },
    flowReservation: { run: next.id, operation: 'start' },
    board: { ...finished.board, intents: [...cards, intent(3, { state: 'done', role: 'competitor' })] },
  }, 3)
  assert.equal((await proof.plane.view('g1')).activity, 'ready-to-wrap', 'both successfully completed Runs remain history')

  // Settling this Run never answers follow-up work or a separate held request.
  proof.port.held = () => true
  assert.equal((await proof.plane.view('g1')).activity, 'needs-you')
  proof.port.held = () => false
  const settled = proof.store.read('g1')
  await proof.store.save({ ...settled, board: { ...settled.board, nextIntent: 5, intents: [...settled.board.intents, intent(4, { state: 'done' })] }, goal: { ...settled.goal, revision: 5 } }, 4)
  assert.equal((await proof.plane.view('g1')).activity, 'ready-to-wrap', 'unchecked follow-up work does not raise Team attention')
  assert.equal((await proof.plane.view('g1')).uncheckedDone, 1, 'unchecked follow-up work keeps its Board placement')

  const followUp = proof.store.read('g1')
  await proof.store.save({ ...followUp,
    board: { ...followUp.board, intents: followUp.board.intents.filter(card => card.id !== 4) },
    goal: { ...followUp.goal, revision: 6 },
  }, 5)
  assert.equal((await proof.plane.view('g1')).activity, 'ready-to-wrap')
  proof.port.executions = () => [execution, { ...next, state: 'settled', end: { kind: 'unrouted', card: 3, outcome: 'merged' } }]
  assert.equal((await proof.plane.view('g1')).activity, 'needs-you', 'an unrouted ending still waits')
})

test('a stopped Seat remains readable as history without becoming a live member', async () => {
  const proof = await rig()
  const stopped = seat('researcher', { closed: { at: 5, why: 'released' }, role: 'researcher', seatLabel: 'Researcher' })
  proof.seats.push(stopped)
  proof.port.executions = () => [{ id: 'current', state: 'stopped', rounds: [{ seats: [stopped.id] }] } as unknown as FlowExecution]
  const view = await proof.plane.view('g1')
  assert.deepEqual(view.members, [])
  assert.deepEqual((view as typeof view & { pastMembers?: readonly SeatRecord[] }).pastMembers, [stopped])
  assert.deepEqual(view.board.members, [])
})

test('past members belong only to the selected current Run, while earlier stopped Seats remain history', async () => {
  const proof = await rig()
  const earlier = seat('earlier', { closed: { at: 2, why: 'released' } })
  const latest = seat('latest', { closed: { at: 5, why: 'released' } })
  const restored = seat('restored', { closed: { at: 5, why: 'released' }, restored: { at: 5 } })
  proof.seats.push(earlier, latest, restored, seat('live'))
  const old = { id: 'old', state: 'stopped', rounds: [{ seats: [earlier.id] }] } as unknown as FlowExecution
  const next = { id: 'next', state: 'stopped', rounds: [{ seats: [latest.id, restored.id] }] } as unknown as FlowExecution
  proof.port.executions = () => [old, next]
  const view = await proof.plane.view('g1')
  assert.deepEqual(view.pastMembers, [latest])
  assert.deepEqual(view.members.map(member => member.id), ['live'])
  const document = proof.store.read('g1')
  await proof.store.save({ ...document, goal: { ...document.goal, revision: document.goal.revision + 1 },
    flowReservation: { run: 'old', operation: 'start' } }, document.goal.revision)
  assert.deepEqual((await proof.plane.view('g1')).pastMembers, [earlier], 'a reserved Run owns the roster selection')
})


test('opening a Team persists its seen time across a Goal store restart without changing the Goal revision', async () => {
  const proof = await rig()
  const stale = proof.store.read('g1')
  const before = stale.goal
  const seen = (goalMethods as unknown as Record<string, (ctx: unknown, params: unknown) => Promise<{ lastSeenAt?: number }>>)['goal/seen']
  assert.equal(typeof seen, 'function')
  const result = await seen!({ goals: proof.plane }, { goal: 'g1' })
  assert.ok(result.lastSeenAt! > 0)
  const restarted = new GoalStore(proof.store.directory.slice(0, -'/goals'.length))
  await restarted.load()
  const plane = new GoalPlane(restarted, proof.port)
  assert.equal((await plane.view('g1') as unknown as { lastSeenAt?: number }).lastSeenAt, result.lastSeenAt)
  assert.deepEqual(restarted.read('g1').goal, before)
  await proof.store.save({...stale,goal:{...stale.goal,revision:stale.goal.revision+1}},stale.goal.revision)
  assert.equal((await proof.plane.view('g1')).lastSeenAt,result.lastSeenAt,'a board save captured before opening cannot erase seen time')
  await plane.hydrateActivity()
  assert.equal((await plane.view('g1')).lastSeenAt,result.lastSeenAt)
})


test('an approval still raises Team attention when all work is unchecked and done', async () => {
  const proof = await rig()
  proof.seats.push(seat('waiting'))
  proof.port.waits = () => true
  assert.equal((await proof.plane.view('g1')).activity, 'needs-you')
  proof.port.waits = () => false
  assert.equal((await proof.plane.view('g1')).activity, 'ready-to-wrap')
})

test('ready news advances after a later transition and survives restart without becoming new again', async () => {
  const proof = await rig()
  let at = 10
  const plane = new GoalPlane(proof.store, proof.port, undefined, () => at)
  await plane.refresh('g1')
  await plane.seen('g1')
  proof.port.held = () => true
  await plane.refresh('g1')
  at = 20
  proof.port.held = () => false
  await plane.refresh('g1')
  assert.equal((await plane.view('g1')).readyAt, 20)
  assert.equal((await plane.view('g1')).lastSeenAt, 10)
  const store = new GoalStore(proof.store.directory.slice(0, -'/goals'.length))
  await store.load()
  at = 30
  const restarted = new GoalPlane(store, proof.port, undefined, () => at)
  await restarted.hydrateActivity()
  assert.equal((await restarted.view('g1')).readyAt, 20)
  assert.equal((await restarted.view('g1')).lastSeenAt, 10)
})


test('seen skips writes and broadcasts until newer Team news arrives', async (t) => {
  const proof = await rig()
  let at = 10
  const plane = new GoalPlane(proof.store, proof.port, undefined, () => at)
  const mark = t.mock.method(proof.store, 'mark')
  const changed = t.mock.method(proof.port, 'changed')
  await plane.seen('g1')
  assert.equal(mark.mock.callCount(), 1)
  assert.equal(changed.mock.callCount(), 1)
  at = 20
  await plane.seen('g1')
  assert.equal(mark.mock.callCount(), 1, 'opening the same news again writes nothing')
  assert.equal(changed.mock.callCount(), 1)
  proof.port.executions = () => [{ id: 'ended', goal: 'g1', state: 'settled', endedAt: 15, rounds: [] } as unknown as FlowExecution]
  await plane.seen('g1')
  assert.equal(mark.mock.callCount(), 2, 'an ended Run is new news')
  at = 30
  Object.assign(proof.port, { unreadAt: () => 25 })
  await plane.seen('g1')
  assert.equal(mark.mock.callCount(), 3, 'unread Seat output is new news')
  at = 40
  await plane.seen('g1')
  assert.equal(mark.mock.callCount(), 3)
  await proof.store.mark('g1', { readyAt: 35 })
  await plane.seen('g1')
  assert.equal(mark.mock.callCount(), 5, 'ready news is new even without a Goal revision')
  assert.equal(changed.mock.callCount(), 4)
})

for (const history of ['wrapped', 'restored'] as const) test(`seen leaves ${history} history untouched`, async (t) => {
  const proof = await rig()
  if (history === 'wrapped') {
    const choices = { summary: 'Finished.', cards: [{ id: 1, resolution: 'finished' as const, reason: null }] }
    const preview = await proof.plane.preview('g1', choices)
    const document = proof.store.read('g1')
    const receipt = { ...preview.receipt, id: 'receipt-g1', wrappedAt: 10 }
    await proof.store.save({ ...document, goal: { ...document.goal, state: 'wrapped', receipt: receipt.id, revision: document.goal.revision + 1 }, receipt }, document.goal.revision)
  } else {
    const doc = proof.store.read('g1')
    await proof.store.restore({ ...doc, goal: { ...doc.goal, id: 'restored' } }, 10)
  }
  const id = history === 'wrapped' ? 'g1' : 'restored'
  const before = proof.store.read(id)
  const mark = t.mock.method(proof.store, 'mark')
  const changed = t.mock.method(proof.port, 'changed')
  const result = await proof.plane.seen(id)
  assert.equal(result.goal.id, id)
  assert.deepEqual(proof.store.read(id), before)
  assert.equal(mark.mock.callCount(), 0)
  assert.equal(changed.mock.callCount(), 0)
})

test('goal/seen refuses an unknown Goal without writing or broadcasting', async (t) => {
  const proof = await rig()
  const mark = t.mock.method(proof.store, 'mark')
  const changed = t.mock.method(proof.port, 'changed')
  await assert.rejects(goalMethods['goal/seen']({ goals: proof.plane } as never, { goal: 'missing' }), /That Goal is not on this desk/)
  assert.equal(mark.mock.callCount(), 0)
  assert.equal(changed.mock.callCount(), 0)
})


test('seen clears unread output from a board-only Seat', async (t) => {
  const proof = await rig()
  let at = 10
  const plane = new GoalPlane(proof.store, proof.port, undefined, () => at)
  await plane.seen('g1')
  const boardOnly = { runtime: 'fake', sessionId: 'earlier' }
  const view = plane.view.bind(plane)
  // The page can retain an earlier roster even when no Seat record is current.
  t.mock.method(plane, 'view', async (id: string) => {
    const current = await view(id)
    return { ...current, board: { ...current.board, members: [sessionKey(boardOnly.runtime, boardOnly.sessionId)] } }
  })
  proof.port.unreadAt = sessions => sessions.some(one => one.runtime === boardOnly.runtime && one.sessionId === boardOnly.sessionId) ? 15 : 0
  at = 20
  const seen = await plane.seen('g1')
  assert.deepEqual(seen.members, [])
  assert.deepEqual(seen.pastMembers, [])
  assert.equal(seen.lastSeenAt, 20, 'the board-only unread output is acknowledged')
})

test('goal/seen news hint acknowledges an inbox entry saved after an otherwise skipped read', async (t) => {
  const proof = await rig()
  let at = 10
  let inboxAt = 0
  proof.port.unreadAt = () => inboxAt
  const plane = new GoalPlane(proof.store, proof.port, undefined, () => at)
  await plane.seen('g1')
  at = 20
  await plane.seen('g1')
  assert.equal((await plane.view('g1')).lastSeenAt, 10, 'no host news yet, so this read was skipped')
  const mark = t.mock.method(proof.store, 'mark')
  // The renderer already shows this news, but its preference write is still pending.
  const params = { goal: 'g1', newsAt: 15 }
  const result = await goalMethods['goal/seen']({ goals: plane } as never, params)
  inboxAt = 15
  assert.equal(result.lastSeenAt, 20)
  assert.ok((await plane.view('g1')).lastSeenAt! >= inboxAt, 'late persistence cannot restore the blue mark')
  assert.equal(mark.mock.callCount(), 1)
  await goalMethods['goal/seen']({ goals: plane } as never, params)
  assert.equal(mark.mock.callCount(), 1, 'an already acknowledged hint still skips the write')
})


test('goal/seen preserves its stored seen time when the host clock steps backwards', async (t) => {
  const proof = await rig()
  let at = 30
  const plane = new GoalPlane(proof.store, proof.port, undefined, () => at)
  await plane.seen('g1')
  assert.equal(proof.store.read('g1').lastSeenAt, 30)
  at = 20
  const mark = t.mock.method(proof.store, 'mark')
  const seen = await goalMethods['goal/seen']({ goals: plane } as never, { goal: 'g1', newsAt: 40 })
  assert.equal(mark.mock.calls[0]?.arguments[1].lastSeenAt, 30, 'the plane must not request a backwards write')
  assert.equal(proof.store.read('g1').lastSeenAt, 30, 'a hinted write cannot lower the stored seen time')
  assert.equal(seen.lastSeenAt, 30)
})

test('goal/seen uses a future news hint only to trigger a host-timed write', async () => {
  const proof = await rig()
  let at = 10
  const plane = new GoalPlane(proof.store, proof.port, undefined, () => at)
  await plane.seen('g1')
  at = 20
  const params = { goal: 'g1', newsAt: Number.MAX_SAFE_INTEGER }
  const seen = await goalMethods['goal/seen']({ goals: plane } as never, params)
  assert.equal(seen.lastSeenAt, 20, 'the client cannot choose the stored seen time')
  assert.equal(proof.store.read('g1').lastSeenAt, 20)
  at = 30
  proof.port.unreadAt = () => 25
  assert.equal((await plane.seen('g1')).lastSeenAt, 30, 'later host news is not hidden by the future hint')
})

test('a fresh reserved successor is queued even when an older execution is stopped', async () => {
  const proof = await rig()
  const document = proof.store.read('g1')
  await proof.store.save({ ...document, goal: { ...document.goal, revision: 1, origin: { kind: 'flow', run: 'old' } },
    flowReservation: { run: 'next', operation: 'start' } }, 0)
  proof.port.executions = () => [{ id: 'old', goal: 'g1', state: 'stopped', end: { kind: 'stopped', by: 'desk' }, rounds: [], operations: [] } as unknown as FlowExecution]
  const view = await proof.plane.view('g1')
  assert.equal(view.activity, 'needs-you', 'legacy activity keeps its existing derivation')
  assert.equal(view.stage, 'queued', 'preparation belongs to the reserved successor, not its predecessor')
})

/*
 * A card its seat released as waiting for a person puts the Team in front of
 * the person while the rest of the Team is still busy (12-12 tester finding:
 * the Inbox missed one such Team). The stage the Inbox, the bell and phone
 * pushes read must say so, even with a run live beside it.
 */
test('a card waiting on its person makes a still-busy Team wait on the person', async () => {
  const proof = await rig()
  const document = proof.store.read('g1')
  await proof.store.save({
    ...document,
    board: { ...document.board, nextIntent: 3, intents: [
      intent(1, { state: 'blocked', blockedBy: 'hand', blockedReason: 'Need the release note text from the owner.',
        blockedByAgent: { runtime: 'fake-agent' as RuntimeId, sessionId: 'seat-a', forPerson: true } }),
      intent(2, { state: 'open' }),
    ] },
    goal: { ...document.goal, revision: 1 },
  }, 0)
  proof.port.flowLive = () => true
  const view = await proof.plane.view('g1')
  assert.equal(view.activity, 'needs-you')
  assert.equal(view.stage, 'you-answer')
})

test('a page whose evidence could not be read does not say a commit is approved', async () => {
  const proof = await rig()
  const runtime = 'codex' as RuntimeId
  const writer = { runtime, sessionId: 'w' }, reader = { runtime, sessionId: 'r' }
  const document = proof.store.read('g1')
  await proof.store.save({ ...document, goal: { ...document.goal, revision: 1 }, board: { ...document.board, nextIntent: 3, intents: [
    intent(1, { state: 'done', committed: { commit: 'aaa', base: null, branch: 'topic', by: writer, at: 1 } }),
    intent(2, { state: 'done', outcome: 'approve', ask: { kind: 'review', card: 1, commit: 'aaa', branch: 'topic', round: 1, for: [reader], writers: [writer], doneBy: reader } }),
  ] } }, 0)
  assert.equal((await proof.plane.view('g1')).reviewed?.approved, 1)
  proof.failRead()
  const view = await proof.plane.view('g1')
  assert.deepEqual(view.reviewed, { approved: 0, by: [], since: 1 })
  assert.equal(view.uncheckedDone, 0)
})
