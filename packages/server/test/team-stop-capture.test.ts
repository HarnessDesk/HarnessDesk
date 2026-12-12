import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { RuntimeId, TeamState } from '@harnessdesk/protocol'

import { headOf } from '../src/evidence/revision.js'
import { migrateDesk } from '../src/goals/migration.js'
import { GoalStore } from '../src/goals/store.js'
import { Team, type TeamPeer, type TeamPort } from '../src/team.js'
import { makeRepo, type Repo } from './fixtures/evidence-desk.js'
import { goal } from './fixtures/goals.js'
import { tempDir } from './scratch.js'

/*
 * Issue #1035: wherever a card's claim clears on a board this engine holds
 * directly — released, abandoned, blocked, taken over — the host records
 * where its checkout stood when its release was saved. Recorded on
 * the card itself (`Intent.until`), in the same
 * board file `StateStore` already persists it in, so it survives a restart.
 * A failed or timed-out read records nothing.
 *
 * A Goal Seat's own release clears a claim through `goalPlaneWrite` instead,
 * which never calls into this capture (review round 2 on #1042: doing so
 * would deadlock the Goal queue that write already holds). That path reads
 * and records its own stop before it ever reaches here — see
 * `goal-host.test.ts` for the real-host test of it, and a Goal wrap's own
 * equivalent in `Host#finishGoalWrap`.
 */

const peer = (sessionId: string, cwd: string): TeamPeer => ({
  runtime: 'fake' as RuntimeId,
  sessionId,
  title: 'Work',
  cwd,
  agent: 'Fake',
  busy: false,
  canSteer: false,
  queuedByUser: 0,
  here: true,
})

interface Rig {
  readonly team: Team
  readonly room: string
  readonly dir: string
  readonly repo: Repo
}

/**
 * A `Team` whose `startOf`/`cwdOf` read a real repository, so a captured stop
 * is a real commit. `mutate` is absent by default — a plain room, saved to
 * its own file the ordinary way, which is what the restart test needs; a
 * test of `goalPlaneWrite` supplies its own, since that path refuses to run
 * at all without one.
 */
const rig = async (
  t: TestContext,
  options: { readonly startOf?: TeamPort['startOf']; readonly mutate?: TeamPort['mutate']; readonly canMutateBoard?: TeamPort['canMutateBoard'] } = {},
): Promise<Rig> => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-team-stop-'))
  const repo = await makeRepo()
  const port: TeamPort = {
    peers: () => [peer('s1', repo.dir)],
    rootOf: async (cwd) => (cwd === repo.dir ? repo.dir : null),
    send: async () => {},
    steer: async () => {},
    changed: () => {},
    removed: () => {},
    membershipChanged: () => {},
    audit: () => {},
    log: () => {},
    cwdOf: () => repo.dir,
    startOf: options.startOf ?? (async (cwd) => {
      const head = await headOf(cwd)
      return { head, upstream: null }
    }),
    ...(options.mutate ? { mutate: options.mutate } : {}),
    ...(options.canMutateBoard ? { canMutateBoard: options.canMutateBoard } : {}),
  }
  const team = new Team(dir, port)
  const room = (await team.createRoom(repo.dir, 'repo')).id
  await team.joinRoom(room, 'fake' as RuntimeId, 's1')
  t.after(async () => {
    await team.flush()
    await rm(dir, { recursive: true, force: true })
  })
  return { team, room, dir, repo }
}

const scope = { runtime: 'fake', sessionId: 's1' }

const untilOf = (team: Team, room: string, id = 1): string | null | undefined =>
  team.stateFor(room).intents.find((intent) => intent.id === id)?.until

test('releasing a claim records where its checkout stood', async (t) => {
  const { team, room, repo } = await rig(t)
  await team.addIntent({ title: 'Do it' }, scope)
  assert.match(await team.claim(1, scope), /^Claimed #1/)
  const head = await headOf(repo.dir)
  await team.release(1, {}, scope)
  await team.awaitStops(room)
  assert.equal(untilOf(team, room), head)
})

test('abandoning a claimed card records where its checkout stood', async (t) => {
  const { team, room, repo } = await rig(t)
  await team.addIntent({ title: 'Do it' }, scope)
  assert.match(await team.claim(1, scope), /^Claimed #1/)
  const head = await headOf(repo.dir)
  await team.intentAction(room, 1, 'abandon')
  await team.awaitStops(room)
  assert.equal(untilOf(team, room), head)
})

test('a referee block on a claimed card records where its checkout stood', async (t) => {
  const { team, room, repo } = await rig(t)
  await team.addIntent({ title: 'Do it' }, scope)
  assert.match(await team.claim(1, scope), /^Claimed #1/)
  const head = await headOf(repo.dir)
  await team.intentAction(room, 1, 'block', 'stop for now')
  await team.awaitStops(room)
  assert.equal(untilOf(team, room), head)
})

test('a checkout read finishing during a refused release preserves the claim', async t => {
  let entered!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const waiting = new Promise<void>(resolve => { release = resolve })
  let refuseRelease = false, head = 'first-stop'
  const { team, room } = await rig(t, {
    startOf: async () => ({ head, upstream: null }),
    mutate: async (snapshot, refused) => {
      const state = snapshot()
      if (!refuseRelease || state?.intents[0]?.state !== 'open') return
      refuseRelease = false
      entered()
      await waiting
      const failure = new Error('Release save refused')
      refused?.(failure)
      throw failure
    },
  })
  await team.addIntent({ title: 'Keep the claim' }, scope)
  assert.match(await team.claim(1, scope), /^Claimed #1/)
  await team.flush()
  const before = team.stateFor(room).intents[0]
  refuseRelease = true
  const change = team.intentAction(room, 1, 'release', undefined, undefined, undefined, { surface: 'window' })
  await started
  await new Promise<void>(resolve => setImmediate(resolve))
  release()
  await assert.rejects(change, /Release save refused/)
  await team.awaitStops(room)
  await team.flush()
  assert.deepEqual(team.stateFor(room).intents[0], before)
  head = 'retry-stop'
  await team.intentAction(room, 1, 'release', undefined, undefined, undefined, { surface: 'window' })
  await team.awaitStops(room)
  const retried = team.stateFor(room).intents[0]!
  assert.equal(retried.state, 'open')
  assert.equal(retried.claim, null)
  assert.equal(retried.until, head)
})

test('a refused release cannot overwrite the checkout revision of its successful retry', async t => {
  let finishRead!: (result: { head: string; upstream: null }) => void
  const refusedRead = new Promise<{ head: string; upstream: null }>(resolve => { finishRead = resolve })
  let reads = 0, refuseRelease = false
  const { team, room } = await rig(t, {
    startOf: async () => ++reads === 2 ? refusedRead : { head: reads === 1 ? 'start' : 'accepted-stop', upstream: null },
    mutate: async (snapshot, refused) => {
      const state = snapshot()
      if (!refuseRelease || state?.intents[0]?.state !== 'open') return
      refuseRelease = false
      const failure = new Error('Release save refused')
      refused?.(failure)
      throw failure
    },
  })
  await team.addIntent({ title: 'Record the successful release' }, scope)
  assert.match(await team.claim(1, scope), /^Claimed #1/)
  await team.flush()
  const before = team.stateFor(room).intents[0]
  const release = () => team.intentAction(room, 1, 'release', undefined, undefined, undefined, { surface: 'window' })
  refuseRelease = true
  try {
    await assert.rejects(release(), /Release save refused/)
    assert.deepEqual(team.stateFor(room).intents[0], before)
    await release()
  } finally {
    finishRead({ head: 'refused-stop', upstream: null })
  }
  await team.awaitStops(room)
  const retried = team.stateFor(room).intents[0]!
  assert.equal(retried.state, 'open')
  assert.equal(retried.claim, null)
  assert.equal(retried.until, 'accepted-stop')
})

/** An accepted release whose checkout is still answering. Later reads are independent. */
const pendingRelease = async (t: TestContext, mutate: TeamPort['mutate'] | null = async snapshot => { snapshot() }) => {
  let finish!: (head: string) => void
  let head: string | null | Promise<string> = 'start'
  const { team, room } = await rig(t, {
    startOf: async () => ({ head: await head, upstream: null }),
    ...(mutate && { mutate }),
  })
  await team.addIntent({ title: 'Track the checkout' }, scope)
  assert.match(await team.claim(1, scope), /^Claimed #1/)
  await team.flush()
  const claim = team.stateFor(room).intents[0]!.claim!
  head = new Promise<string>(resolve => { finish = resolve })
  await team.intentAction(room, 1, 'release')
  head = 'next-stop'
  return { team, room, claim, finish, setHead: (next: string | null) => { head = next } }
}

for (const nextHead of ['next-stop', null]) {
  test(`a later Team claim owns its release revision when the checkout returns ${nextHead}`, async t => {
    const { team, room, finish, setHead } = await pendingRelease(t, nextHead === null ? null : undefined)
    assert.match(await team.claim(1, scope), /^Claimed #1/)
    setHead(nextHead)
    await team.release(1, {}, scope)
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(untilOf(team, room), nextHead)
    finish('first-stop')
    await team.awaitStops(room)
    assert.equal(untilOf(team, room), nextHead)
  })
}

const gate = () => {
  let open!: () => void
  const wait = new Promise<void>(resolve => { open = resolve })
  return { open, wait }
}

for (const laterClaim of [false, true]) test(
  `an accepted release waits for the staged Goal operation and ${laterClaim ? 'respects the next claim' : 'saves its captured revision'}`,
  { timeout: 10_000 }, async t => {
  let closing = false, holdRead = false
  const consulted = gate()
  const read = gate(), journal = gate()
  let lastSaved: TeamState | null = null
  const { team, room, repo } = await rig(t, {
    startOf: async cwd => {
      const head = await headOf(cwd)
      if (holdRead) await read.wait
      return { head, upstream: null }
    },
    canMutateBoard: () => {
      if (!closing) return { ok: true }
      consulted.open()
      return { ok: false, readOnly: false, reason: 'The Goal is finishing a Seat release.' }
    },
    mutate: async snapshot => {
      if (closing) await journal.wait
      const next = snapshot()
      if (next) lastSaved = next
    },
  })
  t.after(() => { read.open(); journal.open() })
  await team.addIntent({ title: 'Keep the stop' }, scope)
  await team.claim(1, scope)
  const firstClaim = team.stateFor(room).intents[0]!.claim!
  const original = await headOf(repo.dir)
  holdRead = true
  await team.release(1, {}, scope)
  closing = true
  read.open()
  await consulted.wait
  assert.equal(untilOf(team, room), null)
  if (laterClaim) {
    const savedByGoal = async (next: TeamState) => { lastSaved = next }
    await team.goalPlaneWrite(room, cards => cards.map(card => ({ ...card, state: 'claimed', claim: { ...firstClaim, at: firstClaim.at + 1 } })), savedByGoal)
    await team.goalPlaneWrite(room, cards => cards.map(card => ({ ...card, state: 'open', claim: null, until: 'later-release' })), savedByGoal)
  }
  closing = false
  journal.open()
  await team.awaitStops(room); await team.flush()
  const expected = laterClaim ? 'later-release' : original
  assert.equal(untilOf(team, room), expected)
  assert.equal((lastSaved as TeamState | null)?.intents[0]?.until, expected)
})

for (const readOnly of [true, false]) test(
  `a late checkout read settles cleanly when the Goal is ${readOnly ? 'read-only' : 'stuck'}`, async t => {
    const reading = gate()
    let closed = false, reads = 0, lateWrites = 0
    const { team, room } = await rig(t, {
      startOf: async () => {
        if (++reads > 1) await reading.wait
        return { head: 'observed', upstream: null }
      },
      canMutateBoard: () => closed ? { ok: false, readOnly, reason: 'Goal is unavailable' } : { ok: true },
      mutate: async snapshot => {
        if (snapshot() && closed) {
          lateWrites++
          throw new Error('Goal is unavailable')
        }
      },
    })
    await team.addIntent({ title: 'Keep the released card' }, scope)
    await team.claim(1, scope)
    await team.release(1, {}, scope)
    const pending = team.awaitStops(room)
    closed = true
    reading.open()
    await pending
    assert.equal(lateWrites, 0)
    assert.equal(untilOf(team, room), null)
  },
)

test('a refused checkout revision is absent from later Team reads and unrelated saves', async t => {
  let saved: TeamState | null = null, refuse = true
  const { team, room, finish } = await pendingRelease(t, async (snapshot, refused) => {
    const state = snapshot()
    if (!state) return
    if (refuse && state.intents[0]?.until) {
      const error = new Error('Revision save refused')
      refused?.(error)
      throw error
    }
    saved = state
  })
  const original = team.stateFor(room).intents[0]
  const durable = (saved as TeamState | null)?.intents[0]
  assert.ok(durable)
  finish('unwritten-revision')
  await team.awaitStops(room)
  await team.flush()
  assert.deepEqual(team.stateFor(room).intents[0], original)
  refuse = false
  await team.addIntent({ title: 'Independent change' }, scope)
  await team.flush()
  assert.deepEqual((saved as TeamState | null)?.intents[0], durable)
})

test('a later Goal claim owns the release revision supplied by its Seat', async t => {
  const { team, room, claim, finish } = await pendingRelease(t)
  // Reuse even the same holder and claim time: a new acquisition owns a new stop.
  await team.goalPlaneWrite(room, cards => cards.map(card => ({ ...card, state: 'claimed', claim, until: null })), async () => {})
  await team.goalPlaneWrite(room, cards => cards.map(card => ({ ...card, state: 'open', claim: null, until: 'seat-stop' })), async () => {})
  finish('first-stop')
  await team.awaitStops(room)
  assert.equal(untilOf(team, room), 'seat-stop')
})

test('a refused Goal reclaim keeps the checkout read that finished during its save', async t => {
  const { team, room, claim, finish } = await pendingRelease(t)
  let refuse!: () => void
  const saving = new Promise<void>((_, reject) => { refuse = () => reject(new Error('Seat claim refused')) })
  const reclaim = team.goalPlaneWrite(room, cards => cards.map(card => ({ ...card, state: 'claimed', claim })), () => saving)
  finish('first-stop')
  await new Promise<void>(resolve => setImmediate(resolve))
  refuse()
  await assert.rejects(reclaim, /Seat claim refused/)
  await team.awaitStops(room)
  assert.equal(team.stateFor(room).intents[0]!.state, 'open')
  assert.equal(untilOf(team, room), 'first-stop')
})

test('a refused Team reclaim keeps the earlier release revision when its checkout answers during the save', async t => {
  let arm = false, enter!: () => void, resume!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve })
  const held = new Promise<void>(resolve => { resume = resolve })
  const { team, room, finish } = await pendingRelease(t, async (snapshot, refused) => {
    if (snapshot()?.intents[0]?.state !== 'claimed' || !arm) return
    arm = false
    enter()
    await held
    const failure = new Error('Claim save refused')
    refused?.(failure)
    throw failure
  })
  arm = true
  const reclaim = team.claim(1, scope)
  await entered
  finish('first-stop')
  await new Promise<void>(resolve => setImmediate(resolve))
  resume()
  assert.match(await reclaim, /^Refused:/)
  await team.awaitStops(room)
  assert.equal(team.stateFor(room).intents[0]!.state, 'open')
  assert.equal(untilOf(team, room), 'first-stop')
})

for (const timing of ['before refusal', 'after refusal', 'accepted reclaim'] as const) {
  test(`stop evidence follows the individual reclaim in a carried board save (${timing})`, async t => {
    const home = tempDir('hd-carried-stop-'), store = new GoalStore(home)
    await migrateDesk(home, async () => {})
    await store.load()
    const save = async (state: TeamState) => {
      const old = store.standing(state.id) ? store.read(state.id).goal.revision : null
      await store.save({ version: 1, goal: goal(state.id, { root: state.root, cwd: state.root, revision: (old ?? -1) + 1 }),
        board: { nextIntent: state.intents.length + 1, messaging: state.messaging, intents: state.intents, channel: state.channel },
        citations: [], operation: null, receipt: null }, old)
    }
    const checked = gate(), read = gate(), queued = gate(), writer = gate()
    t.after(() => { read.open(); writer.open() })
    let holdHead = false, holdWrite = false
    const { team, room, repo } = await rig(t, {
      startOf: async cwd => {
        const head = await headOf(cwd)
        if (holdHead) { holdHead = false; checked.open(); await read.wait }
        return { head, upstream: null }
      },
      mutate: async snapshot => {
        if (holdWrite) { holdWrite = false; queued.open(); await writer.wait }
        const state = snapshot()
        if (state) await save(state)
      },
    })
    await team.addIntent({ title: 'Work whose stop is still being read' }, scope)
    await team.addIntent({ title: 'Independent card' }, scope)
    await team.claim(1, scope)
    const initial = await headOf(repo.dir)
    holdHead = true
    await team.release(1, {}, scope)
    await checked.wait
    // Simulate the Goal holding its serial queue. The reclaim has joined the next
    // Team write, whose snapshot has not been taken when the Goal saves the board.
    holdWrite = true
    const reclaim = team.claim(1, scope)
    await queued.wait
    const accepted = timing === 'accepted reclaim'
    const carrier = team.goalPlaneWrite(room, cards => cards.map(card => {
      if (card.id === 2) return { ...card, note: 'Saved by the carrier' }
      return !accepted && card.claim ? { ...card, state: 'open', claim: null } : card
    }), async state => {
      if (timing === 'before refusal') {
        read.open()
        await new Promise<void>(resolve => setImmediate(resolve))
      }
      await save(state)
    })
    assert.ok(await carrier)
    writer.open()
    assert.match(await reclaim, accepted ? /^Claimed/ : /^Refused:/)
    let expected = initial
    if (accepted) {
      await repo.git('commit', '--allow-empty', '-qm', 'Work after reclaim')
      expected = await headOf(repo.dir)
      assert.notEqual(expected, initial)
      await team.release(1, {}, scope)
    }
    read.open()
    await team.awaitStops(room)
    await team.flush()
    const reopened = new GoalStore(home)
    await reopened.load()
    const [card, other] = reopened.read(room).board.intents
    assert.equal(card?.state, 'open')
    assert.equal(card.until, expected)
    assert.equal(other?.note, 'Saved by the carrier')
  })
}

test('another card taking the checkout and an edit to the released card preserve its pending revision', async t => {
  const { team, room, finish } = await pendingRelease(t)
  await team.addIntent({ title: 'A separate card' }, scope)
  assert.match(await team.claim(2, scope), /^Claimed #2/)
  await team.intentAction(room, 1, 'block', 'Awaiting feedback')
  finish('first-stop')
  await team.awaitStops(room)
  const card = team.stateFor(room).intents[0]!
  assert.equal(card.blockedReason, 'Awaiting feedback')
  assert.equal(card.until, 'first-stop')
})

/** Hold one board save after it has read the working cards. Later writes record their own snapshot. */
const heldCardWrite = () => {
  let armed = false, enter!: () => void, decide!: (accept: boolean) => void
  const entered = new Promise<void>(resolve => { enter = resolve })
  const decision = new Promise<boolean>(resolve => { decide = resolve })
  let committed: TeamState | null = null
  const save = async (state: TeamState) => {
    if (armed) {
      armed = false
      enter()
      if (!await decision) throw new Error('Card change refused')
    }
    committed = structuredClone(state)
  }
  const mutate: NonNullable<TeamPort['mutate']> = async (snapshot, refused) => {
    const state = snapshot()
    if (!state) return
    try { await save(state) } catch (error) { refused?.(error as Error); throw error }
  }
  return { arm: () => { armed = true }, entered, decide, mutate, save, committed: () => committed! }
}

for (const accept of [false, true]) {
  test(`a pending checkout revision survives a block whose save is ${accept ? 'accepted' : 'refused'}`, async t => {
    const store = heldCardWrite()
    const { team, room, finish } = await pendingRelease(t, store.mutate)
    store.arm()
    const block = team.intentAction(room, 1, 'block', 'Awaiting feedback', undefined, undefined, { surface: 'window' })
    await store.entered
    finish('release-stop')
    await new Promise<void>(resolve => setImmediate(resolve))
    await team.addIntent({ title: 'Independent addition' }, scope)
    store.decide(accept)
    if (accept) await block
    else await assert.rejects(block, /Card change refused/)
    await team.awaitStops(room)
    await team.flush()
    for (const state of [team.stateFor(room), store.committed()]) {
      const card = state.intents[0]!
      assert.equal(card.state, accept ? 'blocked' : 'open')
      assert.equal(card.blockedReason, accept ? 'Awaiting feedback' : null)
      assert.equal(card.until, 'release-stop')
      assert.equal(state.channel.some(entry => entry.kind === 'signal' && entry.signal === 'blocked'), accept)
      assert.equal(state.intents[1]?.title, 'Independent addition')
    }
  })
}

for (const accept of [false, true]) {
  test(`a checkout revision survives when a dependency completion that opens its card is ${accept ? 'accepted' : 'refused'}`, async t => {
    const store = heldCardWrite()
    const { team, room, finish } = await pendingRelease(t, store.mutate)
    await team.addIntent({ title: 'Prerequisite' }, scope)
    await team.goalPlaneWrite(room, cards => cards.map(card => card.id === 1
      ? { ...card, state: 'blocked', blockedBy: 'graph', dependsOn: [2] } : card), store.save)
    assert.match(await team.claim(2, scope), /^Claimed #2/)
    store.arm()
    const done = team.complete(2, {}, scope)
    await store.entered
    finish('dependent-stop')
    await new Promise<void>(resolve => setImmediate(resolve))
    store.decide(accept)
    assert.match(await done, accept ? /^Completed/ : /^Refused/)
    await team.awaitStops(room)
    await team.flush()
    for (const state of [team.stateFor(room), store.committed()]) {
      assert.equal(state.intents[0]?.state, accept ? 'open' : 'blocked')
      assert.equal(state.intents[0]?.blockedBy, accept ? null : 'graph')
      assert.equal(state.intents[0]?.until, 'dependent-stop')
      assert.equal(state.intents[1]?.state, accept ? 'done' : 'claimed')
      assert.equal(state.channel.some(entry => entry.kind === 'signal' && entry.signal === 'unblocked'), accept)
    }
  })
}

test('a refused Goal edit restores the card before its accepted checkout revision is written', async t => {
  const store = heldCardWrite()
  const { team, room, finish } = await pendingRelease(t, store.mutate)
  store.arm()
  const edit = team.goalPlaneWrite(room, cards => cards.map(card => ({ ...card, note: 'Proposed edit' })), store.save)
  await store.entered
  finish('release-stop')
  await new Promise<void>(resolve => setImmediate(resolve))
  store.decide(false)
  await assert.rejects(edit, /Card change refused/)
  await team.awaitStops(room)
  await team.flush()
  for (const state of [team.stateFor(room), store.committed()]) {
    assert.equal(state.intents[0]?.note, null)
    assert.equal(state.intents[0]?.until, 'release-stop')
  }
})

test('two refused actions restore the original dependency when a completion briefly opens its card', async t => {
  const store = heldCardWrite()
  let refuse = false
  const { team, room } = await rig(t, { mutate: async (snapshot, refused) => {
    const state = snapshot()
    if (!state) return
    if (refuse && state.intents[0]?.state !== 'done') {
      const failure = new Error('Reopen refused')
      refused?.(failure)
      throw failure
    }
    try { await store.save(state) } catch (error) { refused?.(error as Error); throw error }
  } })
  await team.addIntent({ title: 'Prerequisite' }, scope)
  await team.addIntent({ title: 'Dependent', dependsOn: [1] }, scope)
  await team.flush()
  store.arm()
  const act = (id: number, action: 'done' | 'reopen') => team.intentAction(room, id, action, undefined, undefined, undefined, { surface: 'window' })
  const first = act(1, 'done')
  await store.entered
  refuse = true
  const second = act(2, 'reopen')
  store.decide(false)
  await Promise.all([assert.rejects(first, /Card change refused/), assert.rejects(second, /Reopen refused/)])
  refuse = false
  await team.addIntent({ title: 'Save the restored board' }, scope)
  await team.flush()
  for (const state of [team.stateFor(room), store.committed()]) {
    assert.equal(state.intents[0]?.state, 'open')
    assert.equal(state.intents[1]?.state, 'blocked')
    assert.equal(state.intents[1]?.blockedBy, 'graph')
  }
})

test('concurrent completions evaluate their shared dependent after the first save settles', async t => {
  const store = heldCardWrite()
  const { team, room } = await rig(t, { mutate: store.mutate })
  await team.addIntent({ title: 'First' }, scope)
  await team.addIntent({ title: 'Second' }, scope)
  await team.addIntent({ title: 'Dependent', dependsOn: [1, 2] }, scope)
  assert.match(await team.claim(2, scope), /^Claimed #2/)
  await team.flush()
  store.arm()
  const first = team.intentAction(room, 1, 'done', undefined, undefined, undefined, { surface: 'window' })
  await store.entered
  const second = team.complete(2, {}, scope)
  await new Promise<void>(resolve => setImmediate(resolve))
  store.decide(false)
  await assert.rejects(first, /Card change refused/)
  assert.match(await second, /^Completed/)
  await team.flush()
  for (const state of [team.stateFor(room), store.committed()]) {
    assert.deepEqual(state.intents.map(card => card.state), ['open', 'done', 'blocked'])
    assert.equal(state.intents[2]?.blockedBy, 'graph')
  }
})

for (const { edited, persistent } of [{ edited: 1, persistent: false }, { edited: 2, persistent: false }, { edited: 1, persistent: true }]) {
  test(`queued checkout evidence retries once after card #${edited} is refused (storage ${persistent ? 'stays unavailable' : 'recovers'})`, async t => {
    const store = heldCardWrite()
    let refuseBlock = false, failures = 0
    const { team, room, finish } = await pendingRelease(t, async (snapshot, refused) => {
      const state = snapshot()
      if (!state) return
      const blocked = state.intents.find(card => card.id === edited)?.state === 'blocked'
      if (refuseBlock && blocked || persistent && failures > 0) {
        refuseBlock = false
        const failure = new Error(++failures === 1 ? 'Block refused' : 'Storage remains unavailable')
        refused?.(failure)
        throw failure
      }
      await store.save(state)
    })
    await team.addIntent({ title: 'Another card' }, scope)
    await team.flush()
    store.arm()
    await team.addIntent({ title: 'An earlier write' }, scope)
    await store.entered
    finish('queued-stop')
    await new Promise<void>(resolve => setImmediate(resolve))
    refuseBlock = true
    const block = team.intentAction(room, edited, 'block', 'Discard this', undefined, undefined, { surface: 'window' })
    store.decide(true)
    await assert.rejects(block, /Block refused/)
    await team.awaitStops(room)
    await team.flush()
    assert.equal(team.stateFor(room).intents.find(card => card.id === edited)?.state, 'open')
    assert.equal(store.committed().intents.find(card => card.id === edited)?.state, 'open')
    assert.equal(team.stateFor(room).intents[0]?.until, persistent ? null : 'queued-stop')
    assert.equal(store.committed().intents[0]?.until, persistent ? null : 'queued-stop')
    assert.equal(failures, persistent ? 2 : 1)
    if (persistent) assert.match(team.stateFor(room).problem ?? '', /Storage remains unavailable/)
    else assert.equal(team.stateFor(room).problem, null)
  })
}

test('a final Goal projection keeps its recorded checkout after an earlier Team read returns', async t => {
  const { team, room, finish } = await pendingRelease(t)
  const state = team.stateFor(room)
  team.installProjection({ ...state, intents: state.intents.map(card => ({ ...card, until: 'final-stop' })) }, undefined, { final: true })
  finish('first-stop')
  await team.awaitStops(room)
  assert.equal(untilOf(team, room), 'final-stop')
})

test('goalPlaneWrite clearing a claim never captures a stop itself — its caller does, before this queue', async (t) => {
  // `mutate` re-enters synchronously, the way the host's real Goal-serial
  // `mutate` does: were `goalPlaneWrite` still awaiting a second commit
  // through this same path (review round 2 on #1042), this would deadlock.
  const { team, room } = await rig(t, {
    mutate: async (snapshot, refused) => {
      try {
        snapshot()
      } catch (error) {
        refused?.(error instanceof Error ? error : new Error(String(error)))
      }
    },
  })
  await team.addIntent({ title: 'Do it' }, scope)
  assert.match(await team.claim(1, scope), /^Claimed #1/)
  // What `Host#releaseGoalCard` does: patch the claim to null through the Goal-plane path, never through `#patchIntent` directly.
  const ok = await team.goalPlaneWrite(
    room,
    (intents) => intents.map((intent) => (intent.id === 1 ? { ...intent, state: 'open' as const, claim: null } : intent)),
    async () => {},
  )
  assert.equal(ok, true)
  // Nothing is captured here: a Goal Seat's own release records `until` itself, in the same patch — see `goal-host.test.ts`.
  assert.equal(untilOf(team, room), null)
})

test('a stop recorded before a restart still bounds the diff after it', async (t) => {
  const { team, room, repo, dir } = await rig(t)
  await team.addIntent({ title: 'Do it' }, scope)
  assert.match(await team.claim(1, scope), /^Claimed #1/)
  const head = await headOf(repo.dir)
  await team.release(1, {}, scope)
  await team.awaitStops(room)
  await team.flush()
  assert.equal(untilOf(team, room), head)

  // A fresh `Team` over the same directory, the way a restart makes one.
  const port2: TeamPort = {
    peers: () => [],
    rootOf: async () => repo.dir,
    send: async () => {},
    steer: async () => {},
    changed: () => {},
    removed: () => {},
    membershipChanged: () => {},
    audit: () => {},
    log: () => {},
  }
  const reloaded = new Team(dir, port2)
  await reloaded.load()
  t.after(async () => reloaded.flush())
  assert.equal(untilOf(reloaded, room), head, 'the stop survives a restart, in the same file the card itself is stored in')
})

test('a failed read at the moment a card stops records nothing, never a guess', async (t) => {
  const { team, room } = await rig(t, { startOf: async () => { throw new Error('git is stuck') } })
  await team.addIntent({ title: 'Do it' }, scope)
  assert.match(await team.claim(1, scope), /^Claimed #1/)
  await team.release(1, {}, scope)
  await team.awaitStops(room)
  assert.equal(untilOf(team, room), null, 'cleared to null by the claim, and never set to anything else')
})

test('a read that finds no HEAD at all records nothing either', async (t) => {
  const { team, room } = await rig(t, { startOf: async () => ({ head: null, upstream: null }) })
  await team.addIntent({ title: 'Do it' }, scope)
  assert.match(await team.claim(1, scope), /^Claimed #1/)
  await team.release(1, {}, scope)
  await team.awaitStops(room)
  assert.equal(untilOf(team, room), null)
})

test('a card reclaimed before its stop capture lands is not overwritten by the stale read', async (t) => {
  let calls = 0
  let release!: (value: { head: string | null; upstream: string | null } | null) => void
  const gate = new Promise<{ head: string | null; upstream: string | null } | null>((resolve) => { release = resolve })
  const { team, room, repo } = await rig(t, {
    startOf: async (cwd) => {
      calls += 1
      // The first read is the initial claim's own `since`; the second is the
      // stop capture this test holds open; a third, the reclaim's own
      // `since`, must not be made to wait behind it.
      if (calls === 2) return gate
      return { head: await headOf(cwd), upstream: null }
    },
  })
  await team.addIntent({ title: 'Do it' }, scope)
  assert.match(await team.claim(1, scope), /^Claimed #1/)
  // `release` returns once the board is saved; the stop capture it starts
  // (`startOf` call 2, gated above) is fire-and-forget and is still pending
  // when this `await` resolves — exactly the window this test reclaims in.
  await team.release(1, {}, scope)
  assert.match(await team.claim(1, scope), /^Claimed #1/)
  const staleHead = await headOf(repo.dir)
  release({ head: staleHead, upstream: null })
  await team.awaitStops(room)
  assert.equal(untilOf(team, room), null, 'a live claim measures to HEAD, not to a read that started before it')
})
