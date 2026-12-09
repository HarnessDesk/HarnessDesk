import assert from 'node:assert/strict'
import { before, test, type TestContext } from 'node:test'
import { runtimeId, type GoalView, type SeatRecord, type Session } from '@harnessdesk/protocol'
import { MemberWaits } from '../src/goals/member-waits.js'
import { GoalStore } from '../src/goals/store.js'
import { evidenceDesk } from './fixtures/evidence-desk.js'

// The first desk in a process pays its one-time costs: the host's lazy modules and the first git and
// worktree spawns. Under the full gate's load that alone took ~6s of whichever variant ran first, and
// pushed it past its 15s budget three rounds running. Pay it here, outside every variant's budget.
before(async () => {
  const stops: (() => unknown)[] = []
  const desk = await evidenceDesk({ after: (stop: () => unknown) => { stops.push(stop) } } as unknown as TestContext)
  try {
    const goal = (await desk.host.call('goal/create', { root: desk.repo.dir, sentence: 'Warm the desk' }) as GoalView).goal.id
    const card = await desk.host.call('team/add', { room: goal, title: 'Warm' }) as { id: number }
    const sessionId = (await desk.host.call('session/create', { runtime: runtimeId('fake'), options: { cwd: desk.repo.dir } }) as Session).id
    await desk.host.call('goal/assign', { goal, card: card.id, session: { runtime: runtimeId('fake'), sessionId } })
  } finally {
    for (const stop of stops) await stop()
  }
})

for (const ending of ['saved', 'retry', 'restart'] as const) {
  test(`a released Seat's held mail is durably refused before await_member answers (${ending})`, { timeout: 15_000 }, async t => {
    const desk = await evidenceDesk(t)
    const { host, repo } = desk, team = host.teamPlane
    const room = (await host.call('goal/create', { root: repo.dir, sentence: 'Test a Seat release' }) as GoalView).goal.id
    async function assign(title: string) {
      const card = await host.call('team/add', { room, title }) as { id: number }
      const scope = { runtime: runtimeId('fake'), sessionId: (await host.call('session/create', { runtime: runtimeId('fake'), options: { cwd: repo.dir } }) as Session).id }
      const seat = await host.call('goal/assign', { goal: room, card: card.id, session: scope }) as SeatRecord
      return { scope, seat, card }
    }
    const sender = await assign('Author'), target = await assign('Receiver'), other = await assign('Other receiver')
    team.setMessaging(room, true)
    for (const { scope } of [target, other]) team.setInbound(scope.runtime, scope.sessionId, 'hold')
    await team.flush()
    const name = (scope: typeof target.scope) => team.nameOf(scope.runtime, scope.sessionId)!
    for (const { scope } of [target, other]) assert.match(await team.send({ to: name(scope), text: 'Held for ' + scope.sessionId }, sender.scope), /^Held/)
    const messages = (deskHost = host) => deskHost.teamPlane.stateFor(room, 'committed')!.channel.filter(entry => entry.kind === 'message')
    const nickname = name(target.scope), otherNickname = name(other.scope)
    const before = messages()
    assert.deepEqual(before.map(entry => entry.state), ['held', 'held'])

    let blockStage!: () => void, resumeStage!: () => void, blockMail!: () => void, resumeMail!: () => void
    let blockClaim!: () => void, resumeClaim!: () => void
    const closing = new Promise<void>(resolve => { blockClaim = resolve }), claim = new Promise<void>(resolve => { resumeClaim = resolve })
    let interceptClaim = true
    const staging = new Promise<void>(resolve => { blockStage = resolve }), stage = new Promise<void>(resolve => { resumeStage = resolve })
    const writing = new Promise<void>(resolve => { blockMail = resolve }), mail = new Promise<void>(resolve => { resumeMail = resolve })
    let interceptStage = true, refuse = ending !== 'saved', writes = 0
    let onRetry: (() => Promise<void>) | undefined
    // The bounded wait below asks for the shortest deadline the wire admits (1000ms). Fire it as soon as it
    // is armed, rather than sleeping a real second: the wait has already entered its saving state by then,
    // and the mail write stays blocked until after it answers, so the answer is the same one a second gives.
    const deadline = MemberWaits.prototype.deadline
    t.mock.method(MemberWaits.prototype, 'deadline', function (this: MemberWaits, fire: () => void, ms: number) {
      return deadline.call(this, fire, ms === 1_000 ? 0 : ms)
    })
    const original = GoalStore.prototype.save
    t.mock.method(GoalStore.prototype, 'save', async function (this: GoalStore, doc: Parameters<typeof original>[0], revision: number | null) {
      if (doc.goal.id === room && doc.operation?.kind === 'release' && interceptStage) {
        interceptStage = false
        blockStage()
        await stage
      }
      if (doc.goal.id === room && doc.operation?.kind === 'release' && interceptClaim &&
          doc.board.intents.find(entry => entry.id === target.card.id)?.state === 'open') {
        interceptClaim = false
        blockClaim()
        await claim
      }
      if (doc.goal.id === room && doc.board.channel.some(row => row.id === before[0]!.id && row.kind === 'message' && row.state === 'refused')) {
        writes += 1
        blockMail()
        await mail
        if (onRetry) { const hold = onRetry; onRetry = undefined; await hold() }
        if (refuse) {
          if (ending === 'retry') refuse = false
          throw new Error('Fixture mail save refused')
        }
      }
      return original.call(this, doc, revision)
    })
    const release = () => host.call('goal/release', { goal: room, seat: target.seat.id })
    const releasing = release().then(() => null, (error: Error) => error)
    await staging
    await host.call('turn/send', { ...target.scope, input: [{ type: 'text', text: 'Do the fixture work' }] })
    let settled = false
    const waiting = team.awaitMember({ ...sender.scope, invocation: 'fixture-member-wait' }, { member: name(target.scope), blockMs: 5_000 })
      .then(answer => answer, (error: Error) => error).finally(() => { settled = true })
    await new Promise<void>(resolve => setImmediate(resolve))
    resumeStage()
    await closing
    const fresh = (invocation: string, member: string, signal?: AbortSignal, blockMs = 5000) =>
      team.awaitMember({ ...sender.scope, invocation, signal }, { member, blockMs })
        .then(answer => answer, (error: Error) => error)
    let beforeMailSettled = false
    const beforeMail = fresh('after closing', nickname).finally(() => { beforeMailSettled = true })
    await new Promise<void>(resolve => setImmediate(resolve))
    const earlyBeforeMail = beforeMailSettled
    resumeClaim()
    await writing
    let namedSettled = false, idSettled = false
    const named = fresh('by name', nickname).finally(() => { namedSettled = true })
    const id = fresh('by id', target.seat.id).finally(() => { idSettled = true })
    const abort = new AbortController()
    const cancelled = fresh('cancelled', nickname, abort.signal)
    abort.abort()
    // Removal can renumber the remaining members. Their original addresses still identify distinct Seats.
    const advertisedOther = name(other.scope)
    const [otherWait, unknown, timeout] = await Promise.all([
      fresh('other Seat', otherNickname),
      fresh('other name', 'Nobody by that name'),
      ending === 'saved' ? fresh('bounded', target.seat.id, undefined, 1000) : undefined,
    ])
    await new Promise<void>(resolve => setImmediate(resolve))
    const early = settled, freshEarly = [namedSettled, idSettled], heldState = messages().map(entry => entry.state)
    resumeMail()
    const [receipt, refusal, byName, byId, stopped] = await Promise.all([waiting, releasing, named, id, cancelled])
    await team.flush()
    assert.deepEqual(heldState, ['held', 'held'])
    assert.equal(early, false, 'the member wait answered before the channel write settled')
    assert.equal(earlyBeforeMail, false, 'a fresh wait returned during the claim write before mail was attempted')
    assert.deepEqual(freshEarly, [false, false], 'a fresh wait answered before the Seat receipt was durable')
    assert.equal(stopped, 'stopped: the calling turn ended; cycle: 1')
    if (ending === 'saved') assert.equal(timeout, 'still saving the refusal of queued mail; cycle: 1')
    assert.deepEqual([String(await beforeMail), String(byName), String(byId)], [String(receipt), String(receipt), String(receipt)])
    assert.equal(unknown, 'gone; cycle: 1')
    assert.match(String(otherWait), /unfinished operation/)
    assert.equal(advertisedOther, otherNickname)
    if (ending === 'saved') {
      assert.equal(receipt, 'gone; cycle: 1')
      assert.equal(refusal, null)
    } else {
      assert.match(String(receipt), /could not save.*Fixture mail save refused/)
      assert.match(String(refusal), /Fixture mail save refused/)
      assert.deepEqual(messages().map(entry => entry.state), ['held', 'held'])
      assert.equal(writes, 1, 'a failed release retains the write for explicit retry or recovery')
      assert.match(String(await fresh('after refusal', nickname)), /Fixture mail save refused/)
      assert.match(String(await fresh('after refusal by id', target.seat.id)), /Fixture mail save refused/)
      refuse = false
      if (ending === 'restart') {
        await desk.stop()
        const reopened = await evidenceDesk(t, {}, { stateDir: desk.stateDir, repo })
        assert.deepEqual(messages(reopened.host).map(entry => [entry.id, entry.state]), [[before[0]!.id, 'refused'], [before[1]!.id, 'held']])
        return
      }
      let retryEntered!: () => void, acceptRetry!: () => void
      const entering = new Promise<void>(resolve => { retryEntered = resolve }), held = new Promise<void>(resolve => { acceptRetry = resolve })
      onRetry = async () => { retryEntered(); await held }
      const retrying = release()
      await entering
      let retryAnswered = false
      const secondAttempt = fresh('new attempt', target.seat.id).finally(() => { retryAnswered = true })
      await new Promise<void>(resolve => setImmediate(resolve))
      const earlyRetry = retryAnswered
      acceptRetry()
      await retrying
      assert.equal(earlyRetry, false)
      assert.equal(await secondAttempt, 'gone; cycle: 1')
    }
    await release()
    assert.equal(await fresh('after completion', target.seat.id), 'gone; cycle: 1')
    assert.deepEqual(messages().map(entry => [entry.id, entry.state]), [[before[0]!.id, 'refused'], [before[1]!.id, 'held']])
  })
}
