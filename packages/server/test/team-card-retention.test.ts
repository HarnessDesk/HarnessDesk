import assert from 'node:assert/strict'
import { mkdir, realpath, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { runtimeId, type GoalView, type Session, type TeamState } from '@harnessdesk/protocol'
import { carryCardWork, RETAINED_WORK_MS } from '../src/card-claims.js'
import { GoalStore } from '../src/goals/store.js'
import { Team, type TeamPort } from '../src/team.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { Client, start, stop } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

type Placement = 'same folder' | 'separate folder' | 'package' | 'package to root' | 'package alias' | 'linked worktree'

const workerPaths = async (placement: Placement, dir: string) => {
  if (placement === 'same folder') return { firstCwd: dir, otherCwd: dir }
  if (placement === 'separate folder') return { firstCwd: dir, otherCwd: tempDir('hd-other-checkout-') }
  const repo = await makeRepo('hd-claim-repo-')
  const pkg = join(repo.dir, 'pkg')
  await mkdir(pkg)
  if (placement === 'package to root') return { firstCwd: pkg, otherCwd: repo.dir }
  if (placement === 'package') return { firstCwd: repo.dir, otherCwd: pkg }
  if (placement === 'package alias') {
    const alias = join(tempDir('hd-claim-alias-'), 'pkg')
    await symlink(pkg, alias, 'junction')
    return { firstCwd: repo.dir, otherCwd: alias }
  }
  const linked = join(tempDir('hd-linked-checkout-'), 'work')
  await repo.git('worktree', 'add', '--detach', linked)
  return { firstCwd: pkg, otherCwd: linked }
}

const rig = async (t: TestContext, placement: Placement = 'same folder') => {
  const dir = tempDir('hd-team-card-retention-')
  const latest = new Map<string, TeamState>()
  const scope = { runtime: runtimeId('test'), sessionId: 'worker' }
  const other = { ...scope, sessionId: 'other' }
  const { firstCwd, otherCwd } = await workerPaths(placement, dir)
  let dirty: string[] = [], reads = 0
  let gate: (() => Promise<void>) | undefined
  const port: TeamPort = {
    peers: () => [scope, other].map(peer => ({ ...peer, title: 'Fixture', agent: 'Test', cwd: peer === scope ? firstCwd : otherCwd,
      busy: false, canSteer: false, queuedByUser: 0, here: true })),
    startOf: async () => { reads++; return { head: 'base', upstream: null, dirtyPaths: [...dirty] } },
    rootOf: async () => dir, send: async () => {}, steer: async () => {}, changed() {}, removed() {},
    membershipChanged() {}, audit() {}, committedBoard: room => latest.get(room) ?? null,
    async mutate(snapshot, refused) {
      const state = snapshot()
      if (!state) return
      const waiting = gate
      gate = undefined
      try { await waiting?.() } catch (error) { refused?.(error as Error); throw error }
      latest.set(state.id, structuredClone(state))
    },
  }
  const team = new Team(dir, port)
  const room = (await team.createRoom(dir, 'Review')).id
  await team.flush()
  t.after(() => team.flush())
  const hold = () => {
    let enter!: () => void, decide!: (ok: boolean) => void
    const entered = new Promise<void>(resolve => { enter = resolve })
    const choice = new Promise<boolean>(resolve => { decide = resolve })
    gate = async () => { enter(); if (!await choice) throw new Error('Card storage refused') }
    return { entered, decide }
  }
  const act = (action: 'abandon' | 'block' | 'done') => team.intentAction(room, 1, action, 'Fixture reason', undefined, undefined, { surface: 'window' })
  const states = () => [team.stateFor(room), team.stateFor(room, 'committed')]
  const restartFrom = async (state: TeamState) => {
    const restored = new Team(dir, port)
    await restored.load()
    restored.installProjection(state)
    t.after(() => restored.flush())
    return restored
  }
  return { team, room, act, states, hold, dir, scope, other, otherCwd, stored: () => latest.get(room)!, restartFrom,
    reads: () => reads, setDirty: (files: string[]) => { dirty = files } }
}

for (const placement of ['package', 'package alias', 'linked worktree'] as const) {
  test(`Goal recovery of a released claim (${placement}) compares the existing checkout to the new holder`, async t => {
    const r = await rig(t, placement)
    await r.team.joinRoom(r.room, r.scope.runtime, r.scope.sessionId)
    r.team.addIntentAsUser(r.room, { title: 'Released work' })
    await r.team.claim(1, r.scope)
    await r.team.release(1, {}, r.scope)
    await r.team.flush()
    const released = r.stored().intents[0]!
    const [reclaimed] = carryCardWork([released], [{ ...released, state: 'claimed',
      claim: { ...r.scope, at: Date.now(), cwd: r.otherCwd, dirtyPaths: ['later.md'] } }])
    const same = placement !== 'linked worktree'
    assert.equal(Boolean(reclaimed?.claim?.resumed), same)
    assert.deepEqual(reclaimed?.claim?.dirtyPaths, same ? [] : ['later.md'])
  })
}

test('a finished card keeps what was dirty before its claim, across a restart, and drops it when it is reopened', async t => {
  const r = await rig(t)
  await r.team.joinRoom(r.room, r.scope.runtime, r.scope.sessionId)
  r.team.addIntentAsUser(r.room, { title: 'Write it' })
  r.setDirty(['node_modules/'])
  await r.team.claim(1, r.scope)
  await r.team.complete(1, {}, r.scope)
  await r.team.flush()
  assert.deepEqual(r.team.dirtyPathsOf(r.room, 1), ['node_modules/'])
  assert.deepEqual((await r.restartFrom(r.stored())).dirtyPathsOf(r.room, 1), ['node_modules/'])
  assert.equal('finishedBeside' in r.team.stateFor(r.room).intents[0]!, false, 'never on the board a window reads')
  const done = r.stored().intents[0]!
  const [reopened] = carryCardWork([done], [{ ...done, state: 'open' }])
  assert.equal('finishedBeside' in reopened!, false)
})

test('host Agent and Goal claims store the physical checkout root when a worker starts in a package alias', async t => {
  const repo = await makeRepo('hd-durable-claim-root-')
  const pkg = join(repo.dir, 'pkg'), alias = join(tempDir('hd-package-link-'), 'package')
  await mkdir(pkg)
  await symlink(pkg, alias, 'junction')
  const host = await start(), client = await Client.connect(host.server)
  t.after(async () => { client.close(); await stop(host) })
  await client.call('workspace/open', { path: repo.dir })
  for (const route of ['agent', 'Goal']) {
    const { goal } = await client.call('goal/create', { root: repo.dir, sentence: 'Work in a package' }) as GoalView
    const { id } = await client.call('team/add', { room: goal.id, title: 'Take the card' }) as { id: number }
    const session = await client.call('session/create', { runtime: 'fake', options: { cwd: alias } }) as Session
    const scope = { runtime: runtimeId('fake'), sessionId: session.id }
    if (route === 'agent') {
      await host.host.teamPlane.joinRoom(goal.id, scope.runtime, scope.sessionId)
      assert.match(await host.host.teamPlane.claim(id, scope), /^Claimed #1/)
    } else await client.call('goal/assign', { goal: goal.id, card: id, session: scope })
    const disk = new GoalStore(host.stateDir)
    await disk.load()
    assert.equal(disk.read(goal.id).board.intents[0]?.claim?.cwd, await realpath(repo.dir))
    assert.equal(host.host.teamPlane.stateFor(goal.id).intents[0]?.claim?.cwd, undefined)
  }
})

for (const route of ['agent', 'Goal'] as const) {
  for (const [action, placement, accept] of [
    ['done', 'same folder', false], ['abandon', 'same folder', false], ['abandon', 'separate folder', false], ['done', 'same folder', true],
    ['done', 'package', false], ['abandon', 'package to root', false], ['abandon', 'package alias', false], ['done', 'linked worktree', false],
  ] as const) {
    test(`${route} claims (${placement}) respect checkout ownership after a ${accept ? 'saved' : 'refused'} ${action}`, async t => {
      const shared = placement !== 'separate folder' && placement !== 'linked worktree'
      const r = await rig(t, placement)
      const { team, room, scope, other, otherCwd } = r
      const otherRoom = route === 'Goal' || action === 'abandon' ? (await team.createRoom(r.dir, 'Other room')).id : room
      await team.joinRoom(room, scope.runtime, scope.sessionId)
      await team.joinRoom(otherRoom, other.runtime, other.sessionId)
      team.addIntentAsUser(room, { title: 'Original' })
      const target = team.addIntentAsUser(otherRoom, { title: 'Independent' }).id
      assert.match(await team.claim(1, scope), /^Claimed #1/)
      assert.match(await team.release(1, {}, scope), /^Released #1/)
      await team.flush()
      const released = r.stored()
      assert.deepEqual(released.intents[0]?.previousClaim?.dirtyPaths, [])
      r.setDirty(['original.md'])
      const gate = r.hold(), edit = r.act(action)
      await gate.entered
      const priorReads = r.reads()
      const goalClaim = () => team.goalPlaneWrite(otherRoom, cards => cards.map(card => card.id === target
        ? { ...card, state: 'claimed', claim: { ...other, cwd: otherCwd, at: Date.now(), dirtyPaths: ['original.md'] } } : card), async () => {})
      let heldResult: unknown
      if (route === 'Goal' && shared && action === 'done') {
        const unhold = team.holdBoard(room, 'Wrap owns this board')
        try { heldResult = await goalClaim().catch((error: Error) => error.message) } finally { unhold() }
      }
      const claim = route === 'agent' ? team.claim(target, other) : goalClaim()
      await new Promise<void>(resolve => setImmediate(resolve))
      const readDuringSave = r.reads() > priorReads
      if (route === 'Goal') {
        // A different Goal can finish its entire use of this checkout before the refused edit comes back.
        await claim
        await team.goalPlaneWrite(otherRoom, cards => cards.map(card => card.id === target
          ? { ...card, state: 'done', claim: null } : card), async () => {})
      }
      gate.decide(accept)
      if (accept) {
        await edit
        await team.intentAction(room, 1, 'reopen')
      } else await assert.rejects(edit, /Card storage refused/)
      if (route === 'agent') {
        assert.match(String(await claim), /^Claimed #/)
        assert.match(await team.release(target, {}, other), /^Released #/)
      }
      r.setDirty(['original.md', 'other.md'])
      const reply = await team.claim(1, scope)
      assert.match(reply, /^Claimed #1/)
      assert.equal(reply.includes('predates this claim'), !shared)
      assert.deepEqual(team.dirtyPathsOf(room, 1), shared ? ['original.md', 'other.md'] : [])
      if (route === 'agent') assert.equal(readDuringSave, !shared)
      else {
        if (shared && action === 'done') assert.match(String(heldResult), /Wrap owns this board/)
        // After a crash the original Goal may still contain the release recorded before its pending write.
        const restored = await r.restartFrom(released)
        assert.equal((await restored.claim(1, scope)).includes('predates this claim'), !shared)
        assert.deepEqual(restored.dirtyPathsOf(room, 1), shared ? ['original.md', 'other.md'] : [])
      }
    })
  }
}

for (const [trigger, accept] of [['read', false], ['read', true], ['adjacent card', false], ['another Goal', false], ['newer card edit', false]] as const) {
  test(`retiring retained checkout ownership through ${trigger} preserves a ${accept ? 'saved' : 'refused'} card's state`, async t => {
    let now = Date.now()
    t.mock.method(Date, 'now', () => now)
    const { team, room, act, hold, states, stored, dir, scope } = await rig(t)
    await team.joinRoom(room, scope.runtime, scope.sessionId)
    team.addIntentAsUser(room, { title: 'Released work' })
    team.addIntentAsUser(room, { title: 'Independent card' })
    const other = (await team.createRoom(dir, 'Another Goal')).id
    team.addIntentAsUser(other, { title: 'Other work' })
    assert.match(await team.claim(1, scope), /^Claimed #1/)
    assert.match(await team.release(1, {}, scope), /^Released #1/)
    await team.flush()
    assert.ok(stored().intents[0]?.previousClaim)
    if (trigger !== 'another Goal') now += RETAINED_WORK_MS - 1
    const gate = hold(), block = act('block')
    await gate.entered
    let changed: Promise<unknown> | undefined
    if (trigger === 'another Goal') {
      changed = team.goalPlaneWrite(other, cards => cards.map(card => ({
        ...card, state: 'claimed' as const, claim: { ...scope, at: now, cwd: dir },
      })), async () => {})
    } else {
      now++
      if (trigger === 'read') team.stateFor(room, 'committed')
      else if (trigger === 'newer card edit') {
        changed = team.goalPlaneWrite(room, cards => cards.map(card => card.id === 1
          ? { ...card, state: 'open', blockedBy: null, blockedReason: null, note: 'Later card edit' } : card), async () => {})
      } else changed = team.intentAction(room, 2, 'block', 'Independent change', undefined, undefined, { surface: 'window' })
    }
    gate.decide(accept)
    if (accept) await block
    else await assert.rejects(block, /Card storage refused/)
    await changed
    team.addIntentAsUser(room, { title: 'Persist latest state' })
    await team.flush()
    for (const state of states()) {
      assert.equal(state.intents[0]?.state, accept ? 'blocked' : 'open')
      assert.equal(state.intents[0]?.blockedReason, accept ? 'Fixture reason' : null)
      if (trigger === 'newer card edit') assert.equal(state.intents[0]?.note, 'Later card edit')
      if (trigger === 'adjacent card') assert.equal(state.intents[1]?.blockedReason, 'Independent change')
    }
    assert.equal(stored().intents[0]?.previousClaim, null)
  })
}

for (const [action, accept] of [['block', false], ['block', true], ['done', false], ['done', true]] as const) {
  test(`review availability observes a ${accept ? 'saved' : 'refused'} ${action} before updating the card`, async t => {
    const { team, room, act, states, hold } = await rig(t)
    team.addIntentForFlow(room, { title: 'Review candidate', detail: 'Inspect the change.', role: 'review', dispatch: 'review:1' }, { kind: 'user' })
    await team.flush()
    const gate = hold(), edit = act(action)
    await gate.entered
    const diagnostic = team.reviewAvailability(room, 1, 'Fixture candidate unavailable')
    gate.decide(accept)
    if (accept) await edit
    else await assert.rejects(edit, /Card storage refused/)
    await diagnostic
    await team.flush()
    for (const state of states()) {
      const card = state.intents[0]!
      assert.equal(card.state, accept ? (action === 'done' ? 'done' : 'blocked') : 'open')
      assert.equal(card.blockedReason, accept && action === 'block' ? 'Fixture reason' : null)
      assert.equal(card.detail, accept && action === 'done' ? 'Inspect the change.' : 'Inspect the change.\n\nReview candidates unavailable: Fixture candidate unavailable')
    }
  })
}

for (const accept of [false, true]) {
  test(`adding a card at the cap retains the proper cards and activity after a ${accept ? 'saved' : 'refused'} abandonment`, async t => {
    const { team, room, act, states, hold } = await rig(t)
    for (let id = 1; id <= 200; id++) team.addIntentAsUser(room, { title: `Card ${id}` })
    await team.flush()
    const gate = hold(), abandon = act('abandon')
    await gate.entered
    const next = team.addIntentAsUser(room, { title: 'Card 201' })
    assert.equal(next.id, 201)
    gate.decide(accept)
    if (accept) await abandon
    else await assert.rejects(abandon, /Card storage refused/)
    await team.flush()
    for (const state of states()) {
      assert.equal(state.intents.length, accept ? 200 : 201)
      assert.equal(state.intents.find(card => card.id === 1)?.state, accept ? undefined : 'open')
      assert.equal(state.intents.at(-1)?.id, 201)
      assert.equal(state.channel.length, 200)
      const additions = state.channel.flatMap(entry => entry.kind === 'signal' && entry.signal === 'added' ? [entry.intent] : [])
      assert.deepEqual(additions, Array.from({ length: accept ? 199 : 200 }, (_, index) => index + (accept ? 3 : 2)))
      assert.equal(state.channel.some(entry => entry.kind === 'signal' && entry.signal === 'abandoned'), accept)
    }
  })
}
