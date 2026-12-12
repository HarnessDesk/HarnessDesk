import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { runtimeId, type GoalView, type SeatRecord, type Session } from '@harnessdesk/protocol'
import { strandedRelease } from '../src/goals/members.js'
import { GoalStore } from '../src/goals/store.js'
import { evidenceDesk } from './fixtures/evidence-desk.js'

async function rig(t: TestContext) {
  const desk = await evidenceDesk(t), { host, repo } = desk
  const room = (await host.call('goal/create', { root: repo.dir, sentence: 'Release the assigned Seat' }) as GoalView).goal.id
  const add = async (title: string, reuse?: Session['id']) => {
    const { id } = await host.call('team/add', { room, title }) as { id: number }
    const sessionId = reuse ?? (await host.call('session/create', { runtime: runtimeId('fake'), options: { cwd: repo.dir } }) as Session).id
    const seat = await host.call('goal/assign', { goal: room, card: id, session: { runtime: runtimeId('fake'), sessionId } }) as SeatRecord
    return { id, sessionId, seat }
  }
  const first = await add('Assigned card')
  const read = (at = host) => at.call('goal/read', { goal: room }) as Promise<GoalView>
  const release = (at = host, seat = first.seat.id) => at.call('goal/release', { goal: room, seat })
  const disk = async () => { const store = new GoalStore(desk.stateDir); await store.load(); return store.read(room) }
  return { desk, room, first, add, release, read, disk }
}

for (const ending of ['explicit retry', 'restart', 'failed restart then retry'] as const) {
  test(`a refused release after Seat closure keeps the card and exact operation recoverable through ${ending}`, { timeout: 20_000 }, async t => {
    const r = await rig(t)
    const other = await r.add('Other member')
    const head = await r.desk.repo.git('rev-parse', 'HEAD')
    let refuse = true, attempts = 0
    const original = GoalStore.prototype.save
    t.mock.method(GoalStore.prototype, 'save', async function (this: GoalStore, ...args: Parameters<typeof original>) {
      const [doc] = args
      if (doc.goal.id === r.room && doc.operation?.kind === 'release' &&
        doc.board.intents.find(card => card.id === r.first.id)?.state === 'open' && refuse) {
        attempts++
        throw new Error('Card storage unavailable.')
      }
      return original.apply(this, args)
    })
    const retry = { seat: r.first.seat.id, label: r.first.seat.seatLabel }
    assert.equal((await r.read()).retryRelease, undefined)
    await assert.rejects(r.release(), /Card storage unavailable/)
    let at = r.desk.host
    const refused = await r.read()
    assert.deepEqual(refused.members.map(seat => seat.id), [other.seat.id])
    assert.equal(refused.board.intents.find(card => card.id === r.first.id)?.state, 'claimed')
    assert.equal(refused.problem, 'Releasing the Seat could not finish: Card storage unavailable. Retry the release to finish.')
    const staged = (await r.disk()).operation
    assert.deepEqual(refused.retryRelease, retry)
    assert.ok(staged?.kind === 'release')
    assert.equal(staged.seat, r.first.seat.id)
    assert.equal(staged.until, head)
    assert.equal(attempts, 1)
    const listed = await at.call('goal/list', { root: refused.goal.root }) as GoalView[]
    assert.deepEqual(listed.find(view => view.goal.id === r.room)?.retryRelease, retry)
    await assert.rejects(r.release(at, other.seat.id), /finishing an operation/)
    if (ending === 'explicit retry') {
      await assert.rejects(r.release(), /Card storage unavailable/)
      assert.equal(attempts, 2)
      assert.deepEqual((await r.disk()).operation, staged)
      assert.deepEqual((await r.read()).retryRelease, retry)
    } else {
      await r.desk.stop()
      refuse = ending === 'failed restart then retry'
      at = (await evidenceDesk(t, {}, { stateDir: r.desk.stateDir, repo: r.desk.repo })).host
      if (refuse) {
        assert.deepEqual((await r.disk()).operation, staged)
        assert.deepEqual((await r.read(at)).retryRelease, retry)
      }
    }
    refuse = false
    await r.release(at)
    const finished = await r.read(at)
    assert.deepEqual(finished.members.map(seat => seat.id), [other.seat.id])
    assert.equal(finished.board.intents.find(card => card.id === r.first.id)?.state, 'open')
    assert.equal(finished.board.intents.find(card => card.id === r.first.id)?.until, head)
    assert.equal(finished.board.intents.find(card => card.id === other.id)?.claim?.sessionId, other.sessionId)
    assert.equal(finished.retryRelease, undefined)
    assert.equal((await r.disk()).operation, null)
    const revision = finished.goal.revision
    await r.release(at)
    assert.equal((await r.read(at)).goal.revision, revision)
  })
}

test('retrying an old release cannot remove a new Seat of the same conversation', async t => {
  const r = await rig(t)
  await r.release()
  const successor = await r.add('New assignment', r.first.sessionId)
  await r.release()
  const view = await r.read()
  assert.deepEqual(view.members.map(seat => seat.id), [successor.seat.id])
  assert.equal(view.board.intents.find(card => card.id === successor.id)?.claim?.sessionId, successor.sessionId)
  assert.equal(view.retryRelease, undefined)
})

test('an older desk’s released Seat and stranded claim can be repaired after restart', async t => {
  const r = await rig(t), held = (await r.disk()).board
  await r.release()
  await r.desk.stop()
  // An older desk cleared its operation after closing the Seat even though this card write failed.
  const old = new GoalStore(r.desk.stateDir)
  await old.load()
  const saved = old.read(r.room)
  await old.save({ ...saved, goal: { ...saved.goal, revision: saved.goal.revision + 1 }, board: held }, saved.goal.revision)
  const historical = old.read(r.room), card = held.intents[0]!, at = card.claim!.at
  const owner = { ...r.first.seat, closed: { at, why: 'released' } }
  assert.equal(strandedRelease(historical, [owner])?.id, owner.id)
  assert.equal(strandedRelease(historical, [owner, { ...owner, id: 'later', openedAt: at + 1, closed: null }]), undefined)
  assert.equal(strandedRelease(historical, [{ ...owner, closed: { at: at - 1, why: 'released' } }]), undefined)
  assert.equal(strandedRelease({ ...historical, board: { ...held, intents: [card, { ...card, id: card.id + 1 }] } }, [owner]), undefined)
  const reopened = await evidenceDesk(t, {}, { stateDir: r.desk.stateDir, repo: r.desk.repo })
  const before = await r.read(reopened.host)
  assert.equal(before.members.length, 0)
  assert.equal(before.board.intents[0]?.claim?.sessionId, r.first.sessionId)
  assert.deepEqual(before.retryRelease, { seat: r.first.seat.id, label: r.first.seat.seatLabel })
  await r.release(reopened.host)
  const after = await r.read(reopened.host)
  assert.equal(after.retryRelease, undefined)
  assert.equal(after.board.intents[0]?.state, 'open')
  assert.equal(after.board.intents[0]?.until ?? null, null, 'the lost checkout stop is never reconstructed from a later HEAD')
})
