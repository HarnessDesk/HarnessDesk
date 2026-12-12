import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runtimeId, type GoalView, type SeatRecord, type Session, type TeamEntry } from '@harnessdesk/protocol'
import { GoalStore } from '../src/goals/store.js'
import { evidenceDesk } from './fixtures/evidence-desk.js'
import { until } from './fixtures/harness.js'

const gate = () => {
  let open!: () => void
  const wait = new Promise<void>(resolve => { open = resolve })
  return { open, wait }
}

for (const mode of ['held', 'queued', 'claimed', 'refusal', 'later refusal', 'full history', 'both Seats', 'detached', 'cold refusal'] as const) {
  test(`mail admitted while a Seat release stages gets its durable disposition (${mode})`, { timeout: 60_000 }, async t => {
    const desk = await evidenceDesk(t), { host, repo } = desk, team = host.teamPlane
    const room = (await host.call('goal/create', { root: repo.dir, sentence: 'Release during mail admission' }) as GoalView).goal.id
    const runtime = runtimeId('fake')
    const assign = async (title: string) => {
      const card = await host.call('team/add', { room, title }) as { id: number }
      const session = await host.call('session/create', { runtime, options: { cwd: repo.dir } }) as Session
      const scope = { runtime, sessionId: session.id }
      const seat = await host.call('goal/assign', { goal: room, card: card.id, session: scope }) as SeatRecord
      return { card, scope, seat }
    }
    const author = await assign('Author'), receiver = await assign('Receiver')
    const other = mode === 'later refusal' ? await assign('Another receiver') : null
    if (mode !== 'claimed' && mode !== 'cold refusal') await host.call('team/intent', { room, id: receiver.card.id, action: 'release' })
    team.setMessaging(room, true)
    if (other) team.setInbound(runtime, other.scope.sessionId, 'hold')
    team.setInbound(runtime, receiver.scope.sessionId, mode === 'queued' || mode === 'detached' ? 'accept' : 'hold')
    if (mode === 'full history') {
      for (let i = 0; i < 205; i++) await team.post(room, 'Earlier message ' + i, { runtime, sessionId: 'missing' })
    }
    await team.flush()
    const history = team.stateFor(room, 'committed').channel
    if (mode === 'full history') assert.equal(history.length, 200)
    const nickname = team.nameOf(runtime, receiver.scope.sessionId)!
    const text = 'A message during release', otherText = 'For the other Seat'
    const message = (channel: readonly TeamEntry[]) => channel.find(row => row.kind === 'message' && row.text === text)
    const readDisk = async () => {
      const stored = new GoalStore(desk.stateDir)
      await stored.load()
      return stored.read(room)
    }
    const staging = gate(), stage = gate(), refusing = gate(), write = gate()
    const later = gate(), finishLater = gate()
    let direct: readonly TeamEntry[] | undefined
    let sawStage = false, sawWrite = false, rejectWrite = mode === 'refusal' || mode === 'cold refusal', trailingRefused = false
    const original = GoalStore.prototype.save
    t.mock.method(GoalStore.prototype, 'save', async function (this: GoalStore, doc: Parameters<typeof original>[0], revision: number | null) {
      if (doc.goal.id === room && !sawStage && doc.operation?.kind === 'release') {
        sawStage = true; staging.open(); await stage.wait
      }
      const row = message(doc.board.channel)
      if (doc.goal.id === room && row?.kind === 'message' && row.state === 'refused') {
        if (!sawWrite) { sawWrite = true; direct = doc.board.channel; refusing.open(); await write.wait }
        if (rejectWrite) throw new Error('Release mail write refused')
        if (mode === 'later refusal' && !trailingRefused && !doc.operation && !this.read(room).operation) {
          trailingRefused = true; later.open(); await finishLater.wait; throw new Error('Later board write refused')
        }
      }
      return original.call(this, doc, revision)
    })
    let released = false, answered = false, heard = false
    const release = () => host.call('goal/release', { goal: room, seat: receiver.seat.id })
    const releasing = release().then(() => null, (error: Error) => error).finally(() => { released = true })
    await staging.wait
    await host.call('turn/send', { ...receiver.scope, input: [{ type: 'text', text: 'Work on the fixture turn' }] })
    const sending = team.send({ to: nickname, text }, author.scope).finally(() => { answered = true })
    await until(() => Boolean(message(team.stateFor(room, 'working').channel)))
    const pendingId = message(team.stateFor(room, 'working').channel)!.id
    if (mode === 'detached') team.onSessionDetached(runtime, receiver.scope.sessionId, 'The receiver stopped during release.')
    const unrelated = other ? team.send({ to: team.nameOf(runtime, other.scope.sessionId)!, text: otherText }, author.scope) : null
    if (other) await until(() => team.stateFor(room, 'working').channel.some(row => row.kind === 'message' && row.text === otherText))
    let secondFinished = false
    const secondRelease = mode === 'both Seats' ? host.call('goal/release', { goal: room, seat: author.seat.id }).then(() => { secondFinished = true }) : undefined
    stage.open()
    await refusing.wait
    const waiting = team.awaitMember({ ...author.scope, invocation: 'observe' }, { member: receiver.seat.id, blockMs: 15_000 })
      .then(answer => answer, (error: Error) => error).finally(() => { heard = true })
    const abort = new AbortController()
    const cancelling = team.awaitMember({ ...author.scope, invocation: 'cancel', signal: abort.signal }, { member: receiver.seat.id }).then(answer => answer, (e: Error) => e)
    abort.abort()
    const diskBefore = await readDisk()
    await new Promise<void>(resolve => setImmediate(resolve))
    const early = { released, answered, heard }, secondDuringFirst = secondFinished
    write.open()
    let earlySender = false
    if (mode === 'later refusal') {
      await later.wait
      await new Promise<void>(resolve => setImmediate(resolve))
      earlySender = answered
      finishLater.open()
    }
    const [result, ack, receipt, cancelled] = await Promise.all([releasing, sending, waiting, cancelling])
    await secondRelease
    const otherAck = await unrelated
    await team.flush()
    assert.deepEqual(early, { released: false, answered: false, heard: false })
    assert.equal(diskBefore.operation?.kind, 'release')
    assert.equal(cancelled, 'stopped: the calling turn ended; cycle: 1')
    if (mode === 'refusal' || mode === 'cold refusal') {
      assert.match(String(result), /Release mail write refused/)
      assert.match(String(receipt), /Release mail write refused/)
      assert.doesNotMatch(ack, /visible|for the user to release/i)
      assert.match(ack, /could not save/i)
      rejectWrite = false
      if (mode === 'cold refusal') {
        await desk.stop()
        const reopened = await evidenceDesk(t, {}, { stateDir: desk.stateDir, repo })
        const replayed = message(reopened.host.teamPlane.stateFor(room, 'committed').channel)
        assert.equal(replayed?.id, pendingId)
        assert.equal(replayed?.kind === 'message' && replayed.state, 'refused')
        return
      }
      await release()
    } else {
      assert.equal(result, null)
      assert.equal(receipt, 'gone; cycle: 1')
      assert.match(ack, mode === 'detached' ? /^Refused: The receiver stopped during release/ : /^Refused: .*Seat was released/)
      assert.doesNotMatch(ack, /could not save/i)
    }
    if (mode === 'both Seats') {
      assert.equal(secondDuringFirst, false)
      assert.equal(secondFinished, true)
      assert.equal((await readDisk()).board.channel.filter(row => row.id === pendingId).length, 1)
    }
    if (mode === 'later refusal') {
      assert.match(otherAck ?? '', /room could not save.*Later board write refused/i)
      assert.ok(!direct?.some(row => row.kind === 'message' && row.text === otherText))
      assert.ok(!(await readDisk()).board.channel.some(row => row.kind === 'message' && row.text === otherText))
      assert.equal(trailingRefused, true)
      assert.equal(earlySender, true, 'a later unrelated board write held a durable mail receipt')
    }
    if (mode === 'full history') {
      assert.equal(direct?.length, 200)
      assert.ok(!direct.some(row => row.id === history[0]!.id))
      assert.equal(direct.at(-1)?.id, pendingId)
    }
    const row = message((await readDisk()).board.channel)
    assert.equal(row?.id, pendingId)
    assert.equal(row?.kind === 'message' && row.state, 'refused')
    if (mode === 'held' || mode === 'refusal') {
      await desk.stop()
      const reopened = await evidenceDesk(t, {}, { stateDir: desk.stateDir, repo })
      const kept = message(reopened.host.teamPlane.stateFor(room, 'committed').channel)
      assert.deepEqual(kept, row)
    }
  })
}
