import assert from 'node:assert/strict'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { runtimeId, type GoalView, type SeatRecord, type Session } from '@harnessdesk/protocol'
import { goalFile, GoalStore } from '../src/goals/store.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { Client, start, stop, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const gate = () => {
  let open!: () => void
  const wait = new Promise<void>(resolve => { open = resolve })
  return { wait, open }
}

const rig = async (t: TestContext, separateRoot = false) => {
  const repo = await makeRepo()
  const otherRoot = separateRoot ? (await makeRepo()).dir : repo.dir
  const host = await start()
  const client = await Client.connect(host.server)
  t.after(async () => { client.close(); await stop(host) })
  await client.call('workspace/open', { path: repo.dir })
  if (separateRoot) await client.call('workspace/open', { path: otherRoot })
  const create = async (title: string, root = repo.dir, existing?: string) => {
    const room = existing ?? (await client.call('goal/create', { root, sentence: title, checkout: 'shared' }) as GoalView).goal.id
    const card = (await client.call('team/add', { room, title }) as { id: number }).id
    const session = await client.call('session/create', { runtime: 'fake', options: { cwd: root } }) as Session
    const scope = { runtime: runtimeId('fake'), sessionId: session.id }
    const assign = () => client.call('goal/assign', { goal: room, card, session: scope }) as Promise<SeatRecord>
    const act = (action: 'done' | 'release') => client.call('team/intent', { room, id: card, action })
    const stored = async (dir = host.stateDir) => {
      const disk = new GoalStore(dir)
      await disk.load()
      return disk.read(room).board.intents.find(one => one.id === card)!
    }
    return { room, card, scope, assign, act, stored, session }
  }
  // Use the saved files, a fresh Host and a fresh runtime with the worker's kept conversation.
  const reclaimAfterRestart = async (dir: string, first: Awaited<ReturnType<typeof create>>) => {
    const runtime = new FakeRuntime()
    runtime.history.push(first.session)
    const kept = await runtime.resumeSession(first.session.id)
    await kept.updateSettings({ cwd: repo.dir })
    const resumed = await start({}, dir, runtime)
    const window = await Client.connect(resumed.server)
    try {
      await window.call('workspace/open', { path: repo.dir })
      await window.call('session/resume', first.scope)
      await resumed.host.teamPlane.joinRoom(first.room, first.scope.runtime, first.scope.sessionId)
      const answer = await resumed.host.teamPlane.claim(first.card, first.scope)
      assert.match(answer, /^Claimed/)
      await resumed.host.teamPlane.flush()
      return (await first.stored(dir)).claim!
    } finally { window.close(); await stop(resumed) }
  }
  const snapshot = async () => {
    const copy = tempDir('hd-restart-ownership-')
    await cp(host.stateDir, copy, { recursive: true, filter: path => basename(path) !== 'desk-writer.lock' })
    return copy
  }
  const dirty = () => writeFile(join(repo.dir, 'README.md'), 'Work from the other card.\n')
  return { host, client, create, repo, otherRoot, dirty, snapshot, reclaimAfterRestart }
}

for (const outcome of ['refused', 'interrupted'] as const) {
  test(`an overlapping Goal claim survives the old writable Goal's ${outcome} retirement save and restart`, async t => {
    const r = await rig(t)
    const a = await r.create('Released card'), b = await r.create('Competing card')
    await a.assign()
    await a.act('release')
    await r.host.host.teamPlane.awaitStops(a.room)
    await r.host.host.teamPlane.flush()
    assert.deepEqual((await a.stored()).previousClaim?.dirtyPaths, [])
    await r.dirty()

    const arrived = gate(), finish = gate(), save = GoalStore.prototype.save
    const hook = t.mock.method(GoalStore.prototype, 'save', async function (this: GoalStore, ...args: Parameters<typeof save>) {
      const [doc] = args
      if (doc.goal.id === a.room && !doc.board.intents.find(one => one.id === a.card)?.previousClaim) {
        arrived.open()
        if (outcome === 'interrupted') await finish.wait
        throw new Error('Previous Goal unavailable')
      }
      return save.apply(this, args)
    })
    let copy: string
    try {
      const competing = b.assign()
      await arrived.wait
      // The new Goal's claim was saved, while the old Goal file still names its former holder.
      assert.equal((await b.stored()).claim?.sessionId, b.scope.sessionId)
      assert.deepEqual((await a.stored()).previousClaim?.dirtyPaths, [])
      if (outcome === 'interrupted') {
        copy = await r.snapshot()
        // Power loss can follow the winner's atomic rename before the separate journal or original board is updated.
        await rm(join(copy, 'team', 'discarded-work'), { force: true })
        const disk = new GoalStore(copy)
        await disk.load()
        assert.equal(disk.read(b.room).retiredWork?.length, 1)
      }
      finish.open()
      await competing
      await r.host.host.teamPlane.flush()
      if (outcome === 'refused') copy = await r.snapshot()
    } finally { finish.open(); hook.mock.restore() }
    assert.doesNotMatch(JSON.stringify(await r.client.call('goal/read', { goal: b.room })), /retiredWork/)
    assert.doesNotMatch(JSON.stringify(await r.client.call('backup/export', {})), /retiredWork/)
    const claim = await r.reclaimAfterRestart(copy!, a)
    assert.deepEqual(claim.dirtyPaths, ['README.md'])
    assert.equal(Boolean(claim.resumed), false)
  })
}

for (const place of ['same Goal', 'other Goal', 'other checkout', 'releasing Goal'] as const) {
  test(`a refused disposition in the ${place} cannot grant another released card exclusive work`, async t => {
    const r = await rig(t, place === 'other checkout')
    const a = await r.create('Released card')
    const b = await r.create('Other worker', r.otherRoot, place === 'same Goal' ? a.room : undefined)
    const seat = await a.assign()
    const otherSeat = await b.assign()
    await r.dirty()
    const team = r.host.host.teamPlane
    const arrived = gate(), proceed = gate(), save = GoalStore.prototype.save
    let refused = false
    const hook = t.mock.method(GoalStore.prototype, 'save', async function (this: GoalStore, ...args: Parameters<typeof save>) {
      const [doc] = args
      if ((place === 'other Goal' || place === 'other checkout') && doc.goal.id === a.room && doc.operation?.kind === 'release') {
        arrived.open()
        await proceed.wait
      }
      const holdRelease = place === 'same Goal' || place === 'releasing Goal'
      if ((!refused || place === 'releasing Goal') && doc.goal.id === b.room &&
        doc.board.intents.find(one => one.id === b.card)?.state === (holdRelease ? 'open' : 'done')) {
        if (holdRelease) { arrived.open(); await proceed.wait }
        refused = true
        throw new Error('Other card storage refused')
      }
      return save.apply(this, args)
    })
    try {
      if (place === 'same Goal') {
        const first = team.release(b.card, {}, b.scope)
        await arrived.wait
        const second = team.release(a.card, {}, a.scope)
        await until(() => team.stateFor(a.room).intents.find(one => one.id === a.card)?.state === 'open')
        proceed.open()
        assert.match(await first, /Other card storage refused/)
        assert.match(await second, /^Released/)
      } else if (place === 'releasing Goal') {
        // The Goal's own provisional release can also roll back to a live claim.
        const rejected = assert.rejects(r.client.call('goal/release', { goal: b.room, seat: otherSeat.id }), /Other card storage refused/)
        await arrived.wait
        const released = a.act('release')
        await until(() => team.stateFor(a.room).intents.find(one => one.id === a.card)?.state === 'open')
        proceed.open()
        await Promise.all([released, rejected])
      } else {
        // The release owns the Goal queue. A window stages Done on the other board while it waits.
        const released = r.client.call('goal/release', { goal: a.room, seat: seat.id })
        await arrived.wait
        const rejected = assert.rejects(b.act('done'), /Other card storage refused/)
        await until(() => team.stateFor(b.room).intents.find(one => one.id === b.card)?.state === 'done')
        proceed.open()
        await Promise.all([released, rejected])
      }
    } finally { proceed.open() }
    assert.equal(refused, true)
    assert.equal((await b.stored()).claim?.sessionId, b.scope.sessionId)
    hook.mock.restore()
    if (place === 'releasing Goal') await r.client.call('goal/release', { goal: b.room, seat: otherSeat.id })
    await b.act('done')
    await team.awaitStops(b.room)
    await team.flush()
    const claim = await r.reclaimAfterRestart(await r.snapshot(), a)
    const exclusive = place === 'other checkout'
    assert.deepEqual(claim.dirtyPaths, exclusive ? [] : ['README.md'])
    assert.equal(Boolean(claim.resumed), exclusive)
  })
}

for (const route of ['Goal', 'agent'] as const) {
  for (const placement of ['same Goal', 'other Goal'] as const) {
    test(`a refused ${route} claim in the ${placement} preserves the original worker’s checkout across restart`, async t => {
      const r = await rig(t)
      const a = await r.create('Original work')
      const b = await r.create('Competing work', r.repo.dir, placement === 'same Goal' ? a.room : undefined)
      const team = r.host.host.teamPlane
      await a.assign()
      await r.dirty()
      await a.act('release')
      await team.awaitStops(a.room)
      if (route === 'agent') await team.joinRoom(b.room, b.scope.runtime, b.scope.sessionId)
      await team.flush()
      const baseline = (await a.stored()).previousClaim
      assert.deepEqual(baseline?.dirtyPaths, [])
      const save = GoalStore.prototype.save
      let refused = 0
      const hook = t.mock.method(GoalStore.prototype, 'save', async function (this: GoalStore, ...args: Parameters<typeof save>) {
        const [doc] = args
        if (doc.goal.id === b.room && doc.board.intents.find(card => card.id === b.card)?.claim?.sessionId === b.scope.sessionId) {
          refused++
          throw new Error('Competing assignment storage refused')
        }
        return save.apply(this, args)
      })
      if (route === 'Goal') await assert.rejects(b.assign(), /Competing assignment storage refused/)
      else assert.match(await team.claim(b.card, b.scope), /^Refused: .*Competing assignment storage refused/)
      await team.flush()
      hook.mock.restore()
      assert.equal(refused, 1)
      assert.equal((await b.stored()).state, 'open')
      await r.client.call('team/add', { room: a.room, title: 'Save later unrelated work' })
      const copy = await r.snapshot()
      const claimed = await r.reclaimAfterRestart(copy, a)
      assert.equal(Boolean(claimed.resumed), true)
      assert.deepEqual(claimed.dirtyPaths, baseline?.dirtyPaths)
      assert.deepEqual((await a.stored()).previousClaim, baseline)
    })
  }
}

for (const accepted of [false, true]) {
  test(`a competing assignment ${accepted ? 'accepted' : 'refused'} during another worker’s release preserves the correct checkout`, async t => {
    const r = await rig(t)
    const a = await r.create('Working card')
    const b = await r.create('Competing work')
    await a.assign()
    await r.dirty()
    const arrived = gate(), proceed = gate(), save = GoalStore.prototype.save
    const hook = t.mock.method(GoalStore.prototype, 'save', async function (this: GoalStore, ...args: Parameters<typeof save>) {
      const [document] = args
      if (document.goal.id === b.room && document.board.intents.find(card => card.id === b.card)?.claim) {
        arrived.open()
        await proceed.wait
        if (!accepted) throw new Error('Competing assignment storage refused')
      }
      return save.apply(this, args)
    })
    try {
      const claimed = accepted ? b.assign() : assert.rejects(b.assign(), /Competing assignment storage refused/)
      await arrived.wait
      const release = a.act('release')
      await until(() => r.host.host.teamPlane.stateFor(a.room).intents.find(card => card.id === a.card)?.state === 'open')
      proceed.open()
      await Promise.all([claimed, release])
    } finally { proceed.open(); hook.mock.restore() }
    const team = r.host.host.teamPlane
    await team.awaitStops(a.room)
    await team.flush()
    if (accepted) await b.act('done')
    const claim = await r.reclaimAfterRestart(await r.snapshot(), a)
    assert.equal(Boolean(claim.resumed), !accepted)
    assert.deepEqual(claim.dirtyPaths, accepted ? ['README.md'] : [])
  })
}


test('a launch assignment reads an older desk’s discarded checkout journal before rooms are projected', async t => {
  const r = await rig(t), a = await r.create('Resume after relaunch')
  // As it was staged: a Seat is opened before it ran, or closed.
  const { closed: _closed, ran: _ran, ...opening } = await a.assign()
  await r.dirty()
  await a.act('release')
  await r.host.host.teamPlane.awaitStops(a.room)
  await r.host.host.teamPlane.flush()
  const copy = await r.snapshot(), disk = new GoalStore(copy)
  await disk.load()
  const document = disk.read(a.room)
  const previous = document.board.intents.find(card => card.id === a.card)!.previousClaim!
  assert.deepEqual(previous.dirtyPaths, [])
  // Older Hosts persisted the competing winner in this journal alone. Its former Goal
  // still has its baseline and a new assignment may be staged when the desk restarts.
  const key = JSON.stringify([a.room, a.card, previous.runtime, previous.sessionId, previous.at, previous.cwd])
  await mkdir(join(copy, 'team'), { recursive: true })
  await writeFile(join(copy, 'team', 'discarded-work'), JSON.stringify([[key, Date.now()]]))
  await writeFile(join(copy, 'goals', goalFile(a.room)), JSON.stringify({ ...document,
    operation: { id: 'staged-assignment', kind: 'assignment', goal: a.room, card: a.card, opening, close: [] },
  }))
  const restarted = await start({}, copy)
  try {
    const card = await a.stored(copy)
    assert.equal(card.claim?.sessionId, a.session.id)
    assert.equal(Boolean(card.claim?.resumed), false)
    assert.deepEqual(card.claim?.dirtyPaths, ['README.md'])
  } finally { await stop(restarted) }
})
