import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { runtimeId, type TeamState } from '@harnessdesk/protocol'
import { Team, type TeamPeer } from '../src/team.js'

const runtime = runtimeId('test')
const owner = { runtime, sessionId: 'owner' }
const contender = { runtime, sessionId: 'contender' }
const path = 'src/work.ts'
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

const rig = async (t: TestContext) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-team-claim-release-'))
  const peers: TeamPeer[] = [owner, contender].map(scope => ({
    ...scope, title: scope.sessionId, agent: 'Test', cwd: dir, busy: false, canSteer: false, queuedByUser: 0, here: true,
  }))
  let latest: TeamState | null = null
  let next: (() => Promise<void>) | undefined
  let checkout: (() => Promise<void>) | undefined
  const decisions: string[] = []
  const team = new Team(dir, {
    peers: () => peers, rootOf: async cwd => cwd,
    async startOf() {
      const wait = checkout
      checkout = undefined
      await wait?.()
      return null
    },
    send: async () => {}, steer: async () => {}, changed() {}, removed() {}, membershipChanged() {},
    audit(entry) { if (entry.decision) decisions.push(entry.decision) },
    async mutate(snapshot, refused) {
      const writing = snapshot()
      if (!writing) return
      const wait = next
      next = undefined
      try { await wait?.() } catch (error) {
        refused?.(error as Error)
        throw error
      }
      latest = writing
    },
  })
  const room = (await team.createRoom(dir, 'Review')).id
  await team.joinRoom(room, runtime, owner.sessionId)
  await team.joinRoom(room, runtime, contender.sessionId)
  team.addIntentAsUser(room, { title: 'Original', files: [path] })
  team.addIntentAsUser(room, { title: 'Overlapping', files: ['src/**'] })
  team.addIntentAsUser(room, { title: 'Independent', files: ['docs/note.md'] })
  assert.match(await team.claim(1, owner), /^Claimed #1/)
  await team.flush()
  t.after(async () => { await team.flush(); await rm(dir, { recursive: true, force: true }) })
  return {
    team, room, decisions,
    stored: () => latest!.intents,
    holdCheckout() {
      let entered!: () => void, resume!: () => void
      const started = new Promise<void>(resolve => { entered = resolve })
      const gate = new Promise<void>(resolve => { resume = resolve })
      checkout = async () => { entered(); await gate }
      return { entered: started, resume }
    },
    hold() {
      let entered!: () => void, accept!: () => void, refuse!: () => void
      const started = new Promise<void>(resolve => { entered = resolve })
      const gate = new Promise<void>((resolve, reject) => { accept = resolve; refuse = () => reject(new Error('Refused board save')) })
      next = async () => { entered(); await gate }
      return { entered: started, accept, refuse }
    },
    windowRelease: () => team.intentAction(room, 1, 'release', undefined, undefined, undefined, { surface: 'window' }),
  }
}

test('an accepted release gives the waiting claimant the card once the save succeeds', async t => {
  const r = await rig(t)
  const gate = r.hold()
  const release = r.windowRelease()
  await gate.entered
  const take = r.team.claim(1, contender)
  await tick()
  assert.equal(r.team.stateFor(r.room).intents[0]?.claim, null)
  gate.accept()
  await release
  assert.match(await take, /^Claimed #1/)
  assert.equal(r.stored()[0]?.claim?.sessionId, contender.sessionId)
})

test('claim_next chooses the earliest eligible card again after reading the checkout', async t => {
  const r = await rig(t)
  const checkout = r.holdCheckout()
  const take = r.team.claimNext(contender)
  await checkout.entered
  await r.windowRelease()
  checkout.resume()
  assert.match(await take, /^Claimed #1/)
})

test('a refused release cannot advertise work, wake a waiting seat, or report its files free', async t => {
  const r = await rig(t)
  await r.team.intentAction(r.room, 3, 'done')
  const gate = r.hold()
  const release = r.windowRelease()
  await gate.entered
  const ready = r.team.hasWorkFor(r.room, runtime, contender.sessionId)
  const conflicts = r.team.conflicts([path], contender)
  const waiting = r.team.awaitWork(contender, { blockMs: 3_000 })
  await tick()
  gate.refuse()
  await assert.rejects(release, /Refused board save/)
  assert.equal(ready, false)
  assert.match(await conflicts, /held by #1/)
  r.team.addIntentAsUser(r.room, { title: 'Available' })
  assert.match(await waiting, /work: #4 Available/)
})

test('a caller who moves during the save cannot claim an identically numbered card in another room', async t => {
  const r = await rig(t)
  const second = (await r.team.createRoom(r.team.stateFor(r.room).root, 'Second')).id
  r.team.addIntentAsUser(second, { title: 'Different card' })
  await r.team.flush()
  const gate = r.hold()
  const release = r.windowRelease()
  await gate.entered
  const take = r.team.claim(1, contender)
  await tick()
  // Moving changes membership synchronously; its queued board writes follow the release.
  r.team.leaveRoom(r.room, runtime, contender.sessionId)
  const moved = r.team.joinRoom(second, runtime, contender.sessionId)
  gate.accept()
  await Promise.all([release, moved])
  assert.match(await take.catch((error: Error) => error.message), /left this room|not in a room/i)
  assert.equal(r.team.stateFor(second).intents[0]?.claim, null)
})

for (const action of ['same card', 'overlapping card', 'declared files', 'widen owned files', 'next card'] as const) {
  test(`a refused window release retains its claim and files against a concurrent request for ${action}`, async t => {
    const r = await rig(t)
    if (action === 'widen owned files') assert.match(await r.team.claim(3, contender), /^Claimed #3/)
    await r.team.flush()
    const gate = r.hold()
    const release = r.windowRelease()
    await gate.entered
    const competing = action === 'next card' ? r.team.claimNext(contender)
      : r.team.claim(action === 'same card' ? 1 : action === 'overlapping card' ? 2 : 3, contender,
        action === 'declared files' || action === 'widen owned files' ? [path] : undefined)
    await tick()
    gate.refuse()
    await assert.rejects(release, /Refused board save/)
    const result = await competing
    assert.match(result, action === 'next card' ? /^Claimed #3/ : /^Refused:/)
    await r.team.flush()
    for (const intents of [r.stored(), r.team.stateFor(r.room).intents]) {
      assert.equal(intents[0]?.claim?.sessionId, owner.sessionId)
      assert.equal(intents[1]?.claim, null)
      assert.deepEqual(intents[2]?.files, ['docs/note.md'])
    }
  })
}

for (const blocked of [false, true]) {
  test(`agent release (blocked=${blocked}) reports refusal, restores the holder and permits a retry`, async t => {
    const r = await rig(t)
    const before = r.stored()[0]
    const beforeWire = r.team.stateFor(r.room).intents[0]
    const gate = r.hold()
    const releasing = r.team.release(1, { blocked, reason: 'Waiting' }, owner)
    await gate.entered
    r.team.addIntentAsUser(r.room, { title: 'Unrelated save' })
    gate.refuse()
    assert.match(await releasing, /^Refused:.*could not be saved/)
    await r.team.flush()
    assert.deepEqual(r.stored()[0], before)
    assert.deepEqual(r.team.stateFor(r.room).intents[0], beforeWire)
    assert.equal(r.stored().at(-1)?.title, 'Unrelated save')
    assert.ok(!r.decisions.includes(blocked ? 'blocked' : 'released'))
    assert.match(await r.team.release(1, { blocked, reason: 'Waiting' }, owner), /^Released #1/)
    assert.equal(r.stored()[0]?.state, blocked ? 'blocked' : 'open')
  })
}
