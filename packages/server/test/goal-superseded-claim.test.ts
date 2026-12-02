import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { runtimeId, type GoalView, type SeatRecord, type Session } from '@harnessdesk/protocol'
import { GoalStore } from '../src/goals/store.js'
import { evidenceDesk, makeRepo } from './fixtures/evidence-desk.js'
import { until } from './fixtures/harness.js'

const gate = () => {
  let open!: () => void
  const wait = new Promise<void>(resolve => { open = resolve })
  return { open, wait }
}

for (const sameRoom of [false, true]) {
  test(`a released Seat's unsaved claim refuses and wakes work in ${sameRoom ? 'its own' : 'another'} room sharing the checkout`, { timeout: 40_000 }, async t => {
    const desk = await evidenceDesk(t), { host, repo } = desk, team = host.teamPlane
    const runtime = runtimeId('fake'), separate = await makeRepo()
    await host.call('workspace/open', { path: separate.dir })
    const room = async (title: string, root = repo.dir) =>
      (await host.call('goal/create', { root, sentence: title, checkout: 'shared' }) as GoalView).goal.id
    const member = async (goal: string, title: string, cwd = repo.dir) => {
      const { id } = await host.call('team/add', { room: goal, title }) as { id: number }
      const session = await host.call('session/create', { runtime, options: { cwd } }) as Session
      return { goal, id, scope: { runtime, sessionId: session.id } }
    }
    const assign = async (worker: Awaited<ReturnType<typeof member>>) =>
      await host.call('goal/assign', { goal: worker.goal, card: worker.id, session: worker.scope }) as SeatRecord

    const departing = await member(await room('Departing worker'), 'Provisional job')
    const seat = await assign(departing)
    await host.call('team/intent', { room: departing.goal, id: departing.id, action: 'release' })
    const original = await member(sameRoom ? departing.goal : await room('Original worker'), 'Original work')
    await assign(original)
    await writeFile(join(repo.dir, 'README.md'), 'Work owned by the original card.\n')
    await host.call('team/intent', { room: original.goal, id: original.id, action: 'release' })
    const independent = await member(await room('Independent checkout', separate.dir), 'Independent work', separate.dir)
    await team.joinRoom(independent.goal, runtime, independent.scope.sessionId)
    await team.awaitStops(departing.goal)
    await team.awaitStops(original.goal)
    await team.flush()

    const stage = gate(), go = gate(), save = GoalStore.prototype.save
    let paused = false, savedClaim = false
    const hook = t.mock.method(GoalStore.prototype, 'save', async function (this: GoalStore, ...args: Parameters<typeof save>) {
      const [doc] = args
      if (doc.goal.id === departing.goal && !paused && doc.operation?.kind === 'release') {
        paused = true; stage.open(); await go.wait
      }
      await save.apply(this, args)
      if (doc.goal.id === departing.goal && this.read(doc.goal.id).board.intents.find(c => c.id === departing.id)?.claim?.sessionId === departing.scope.sessionId) savedClaim = true
    })
    const cancel = new AbortController(), cleanup = new AbortController()
    t.after(() => { cancel.abort(); cleanup.abort(); go.open() })
    const release = host.call('goal/release', { goal: departing.goal, seat: seat.id })
    await stage.wait
    const pending = team.claim(departing.id, departing.scope, ['newly-declared.md'])
    await until(() => team.stateFor(departing.goal, 'working').intents.find(c => c.id === departing.id)?.state === 'claimed')
    let woke: string | undefined
    const wake = team.awaitWork({ ...original.scope, signal: cleanup.signal }, { blockMs: 10_000, cycle: 6 }).then(value => { woke = value })
    const aborted = team.awaitWork({ ...original.scope, signal: cancel.signal }, { blockMs: 10_000 })
    cancel.abort()
    assert.match(await aborted, /stand down.*turn ended/)
    const timeout = await team.awaitWork(original.scope, { blockMs: 1000, cycle: 2 })
    assert.match(timeout, /nothing yet.*cycle: 3/)
    assert.equal(woke, undefined)
    assert.match(await team.awaitWork(independent.scope), /work: .*Independent work/)
    const otherClaim = team.claim(independent.id, independent.scope)
    await until(() => team.stateFor(independent.goal, 'working').intents[0]?.state === 'claimed')
    const unrelated = host.call('team/add', { room: departing.goal, title: 'Carried independent card' })
    // In the other-room case an explicit claim is already asleep on the same checkout decision.
    let claimed: string | undefined
    const waitingClaim = sameRoom ? null : team.claim(original.id, original.scope).then(value => { claimed = value; return value })
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(claimed, undefined)
    go.open()
    const [reply, , carried, otherReply] = await Promise.all([pending, release, unrelated, otherClaim])
    await team.flush()
    hook.mock.restore()
    assert.equal(savedClaim, false, 'no Goal save ever contained this acquisition')
    assert.match(reply, /^Refused: .*before .*saved/i)
    assert.match(otherReply, /^Claimed/)
    await until(() => woke !== undefined)
    await wake
    assert.match(woke!, /work: .*cycle: 7/)
    const restored = new GoalStore(desk.stateDir)
    await restored.load()
    const board = restored.read(departing.goal).board
    const provisional = board.intents.find(c => c.id === departing.id)!
    assert.equal(provisional.state, 'open')
    assert.deepEqual(provisional.files, [])
    assert.equal(provisional.previousClaim ?? null, null, 'an unsaved claim cannot become retained ownership')
    assert.ok(!board.channel.some(entry => entry.kind === 'signal' && entry.signal === 'claimed' && entry.detail === 'newly-declared.md'))
    assert.ok(board.intents.some(c => c.id === (carried as { id: number }).id && c.title === 'Carried independent card'))
    if (sameRoom) assert.deepEqual(restored.read(original.goal).board.intents.find(c => c.id === original.id)?.previousClaim?.dirtyPaths, [])
    assert.match(await (waitingClaim ?? team.claim(original.id, original.scope)), /predates this claim/)
    await team.flush()
    await desk.stop()
    const fresh = await evidenceDesk(t, {}, { stateDir: desk.stateDir, repo })
    assert.deepEqual(fresh.host.teamPlane.dirtyPathsOf(original.goal, original.id), [])
    assert.equal(fresh.host.teamPlane.stateFor(independent.goal, 'committed').intents[0]?.claim?.sessionId, independent.scope.sessionId)
  })
}

test('release clears the departing Seat’s durable and provisional cards and carries the other Seat’s claim', { timeout: 30_000 }, async t => {
  const { host, repo, stateDir } = await evidenceDesk(t), team = host.teamPlane, runtime = runtimeId('fake')
  const goal = (await host.call('goal/create', { root: repo.dir, sentence: 'Two workers', checkout: 'shared' }) as GoalView).goal.id
  const add = async (title: string) => (await host.call('team/add', { room: goal, title }) as { id: number }).id
  const seat = async (title: string) => {
    const card = await add(title)
    const session = await host.call('session/create', { runtime, options: { cwd: repo.dir } }) as Session
    const scope = { runtime, sessionId: session.id }
    const record = await host.call('goal/assign', { goal, card, session: scope }) as SeatRecord
    return { scope, card, record }
  }
  const departing = await seat('Already working'), staying = await seat('Independent worker')
  const first = await add('First unsaved claim'), second = await add('Second unsaved claim'), other = await add('Carried claim')
  const arrived = gate(), go = gate(), save = GoalStore.prototype.save
  let held = false
  t.mock.method(GoalStore.prototype, 'save', async function (this: GoalStore, ...args: Parameters<typeof save>) {
    if (!held && args[0].operation?.kind === 'release') { held = true; arrived.open(); await go.wait }
    return save.apply(this, args)
  })
  t.after(go.open)
  const release = host.call('goal/release', { goal, seat: departing.record.id })
  await arrived.wait
  const claims = []
  for (const [id, scope] of [[first, departing.scope], [second, departing.scope], [other, staying.scope]] as const) {
    claims.push(team.claim(id, scope, [`card-${id}.md`]))
    await until(() => team.stateFor(goal, 'working').intents.find(c => c.id === id)?.state === 'claimed')
  }
  go.open()
  const [one, two, kept] = await Promise.all(claims)
  await release
  await team.flush()
  assert.match(one!, /^Refused:/)
  assert.match(two!, /^Refused:/)
  assert.match(kept!, /^Claimed/)
  const disk = new GoalStore(stateDir)
  await disk.load()
  const board = disk.read(goal).board
  assert.deepEqual(board.intents.filter(c => c.claim).map(c => c.id), [staying.card, other])
  for (const id of [first, second]) {
    const card = board.intents.find(c => c.id === id)!
    assert.equal(card.previousClaim ?? null, null)
    assert.deepEqual(card.files, [])
    assert.ok(!board.channel.some(entry => entry.kind === 'signal' && entry.intent === id && entry.signal === 'claimed'))
  }
})

for (const target of ['staging', 'card'] as const) {
  test(`a refused release ${target} save gives an overlapping claimant its own storage outcome`, { timeout: 25_000 }, async t => {
    const { host, repo, stateDir } = await evidenceDesk(t), team = host.teamPlane, runtime = runtimeId('fake')
    const goal = (await host.call('goal/create', { root: repo.dir, sentence: 'Refused departure', checkout: 'shared' }) as GoalView).goal.id
    const { id } = await host.call('team/add', { room: goal, title: 'Owned work' }) as { id: number }
    const session = await host.call('session/create', { runtime, options: { cwd: repo.dir } }) as Session
    const scope = { runtime, sessionId: session.id }
    const seat = await host.call('goal/assign', { goal, card: id, session: scope }) as SeatRecord
    await host.call('team/intent', { room: goal, id, action: 'release' })
    await team.awaitStops(goal)
    await team.flush()
    const arrived = gate(), go = gate(), save = GoalStore.prototype.save
    let staged = false, rejected = false, accepted = false
    const hook = t.mock.method(GoalStore.prototype, 'save', async function (this: GoalStore, ...args: Parameters<typeof save>) {
      const [doc] = args
      if (doc.goal.id === goal && doc.operation?.kind === 'release') {
        if (!staged) {
          staged = true; arrived.open(); await go.wait
          if (target === 'staging') { rejected = true; throw new Error('Stage write refused') }
        } else if (target === 'card') {
          rejected = true; throw new Error('Carried card write refused')
        }
      }
      await save.apply(this, args)
      if (this.read(goal).board.intents.find(c => c.id === id)?.claim?.sessionId === session.id) accepted = true
    })
    t.after(go.open)
    const release = assert.rejects(host.call('goal/release', { goal, seat: seat.id }), /write refused/i)
    await arrived.wait
    const candidate = team.claim(id, scope)
    await until(() => team.stateFor(goal, 'working').intents.find(c => c.id === id)?.state === 'claimed')
    go.open()
    const answer = await candidate
    await release
    await team.flush()
    hook.mock.restore()
    assert.ok(rejected)
    assert.equal(accepted, target === 'staging')
    assert.match(answer, accepted ? /^Claimed/ : /^Refused:/)
    const disk = new GoalStore(stateDir)
    await disk.load()
    assert.equal(Boolean(disk.read(goal).board.intents.find(c => c.id === id)?.claim), accepted)
    await host.call('goal/release', { goal, seat: seat.id })
    const retry = await host.call('goal/read', { goal }) as GoalView
    assert.equal(retry.retryRelease, undefined)
  })
}
