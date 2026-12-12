import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { RuntimeId, SeatRecord, TeamState } from '@harnessdesk/protocol'

import { Team, type TeamPeer, type TeamPort } from '../src/team.js'
import { seat } from './fixtures/goals.js'

const peer = (runtime: string, sessionId: string, busy = false): TeamPeer => ({
  runtime: runtime as RuntimeId,
  sessionId,
  title: null,
  cwd: '/repo',
  agent: runtime,
  busy,
  canSteer: false,
  queuedByUser: 0,
  here: true,
})

const goalSeat = (id: string, runtime: string, sessionId: string, name: string): SeatRecord => seat(id, {
  agent: { id: `agent-${id}`, name, origin: 'project' },
  session: { runtime, sessionId },
  seat: { runtime },
  seatLabel: runtime,
})

const rig = async (t: TestContext, storage: Pick<TeamPort, 'mutate' | 'committedBoard'> = {}) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-goal-team-'))
  const peers: TeamPeer[] = []
  const memberships = new Map<string, SeatRecord[]>()
  const sentences = new Map<string, string>()
  const turns = new Map<string, string | null>()
  const stopped = new Map<string, string>()
  const sent: string[] = []
  let gate: Promise<void> | null = null
  const port: TeamPort = {
    ...storage,
    peers: () => peers,
    rootOf: async () => '/repo',
    send: async (_runtime, _session, text, allowed) => {
      if (gate) await gate
      const verdict = allowed?.()
      if (verdict && !verdict.ok) throw new Error(verdict.reason)
      sent.push(text)
    },
    steer: async (_runtime, _session, text, allowed) => {
      const verdict = allowed?.()
      if (verdict && !verdict.ok) throw new Error(verdict.reason)
      sent.push(text)
    },
    changed: () => {},
    removed: () => {},
    membershipChanged: () => {},
    audit: () => {},
    goalMembers: (goal) => ({ seats: memberships.get(goal) ?? [], sentence: sentences.get(goal) }),
    memberStatus: (record) => ({ exists: true, turn: turns.get(String(record.id)) ?? null, stopped: stopped.get(String(record.id)) ?? null }),
    canDispatch: (goal) => memberships.has(goal)
      ? { ok: true }
      : { ok: false, reason: 'This Goal is no longer open.' },
  }
  const team = new Team(dir, port)
  t.after(async () => {
    team.stopWaiting('test finished')
    await team.flush()
    await rm(dir, { recursive: true, force: true })
  })
  return {
    team, peers, memberships, sentences, turns, stopped, sent,
    setGate(value: Promise<void> | null) { gate = value },
  }
}

const messageDesk = async (t: TestContext, busy: boolean) => {
  let committed: TeamState | null = null
  let next: (() => Promise<void>) | undefined
  const desk = await rig(t, {
    committedBoard: id => committed?.id === id ? committed : null,
    async mutate(snapshot, refused) {
      const state = snapshot()
      if (!state) return
      const write = next
      next = undefined
      try { await write?.() } catch (error) {
        refused?.(error as Error)
        throw error
      }
      committed = state
    },
  })
  const room = (await desk.team.createRoom('/repo', 'Delivery')).id
  const runtime = 'codex' as RuntimeId
  desk.memberships.set(room, [goalSeat('caller', runtime, 'caller', 'Builder'), goalSeat('worker', runtime, 'worker', 'Reviewer')])
  desk.peers.push(peer(runtime, 'caller'), peer(runtime, 'worker', busy))
  await desk.team.joinRoom(room, runtime, 'caller')
  await desk.team.joinRoom(room, runtime, 'worker')
  await desk.team.flush()
  return {
    ...desk, room, runtime, caller: { runtime, sessionId: 'caller' },
    messages: () => desk.team.stateFor(room, 'committed').channel.filter(row => row.kind === 'message'),
    hold() {
      let entered!: () => void, accept!: () => void, refuse!: () => void
      const writing = new Promise<void>(resolve => { entered = resolve })
      const storage = new Promise<void>((resolve, reject) => { accept = resolve; refuse = () => reject(new Error('Room storage unavailable')) })
      next = async () => { entered(); await storage }
      return { writing, accept, refuse }
    },
  }
}

for (const busy of [false, true]) {
  test(`the agent's ${busy ? 'queued' : 'delivered'} reply follows its channel save`, async t => {
    const d = await messageDesk(t, busy)
    const save = d.hold()
    let answered = false
    const sending = d.team.send({ to: 'Reviewer', text: 'Check the report.' }, d.caller).then(answer => { answered = true; return answer })
    await save.writing
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(answered, false)
    assert.equal(d.messages().length, 0)
    save.accept()
    assert.match(await sending, busy ? /^Queued:/ : /^Delivered/)
    const [row] = d.messages()
    assert.deepEqual([row?.state, row?.from.kind, row?.text], [busy ? 'queued' : 'delivered', 'agent', 'Check the report.'])
    assert.equal(d.sent.length, busy ? 0 : 1)
  })
}

test('a failed message record reports the delivery that already happened and suppresses a duplicate', async t => {
  const d = await messageDesk(t, false)
  const save = d.hold()
  const message = { to: 'Reviewer', text: 'Review this once.' }
  const sending = d.team.send(message, d.caller)
  await save.writing
  save.refuse()
  assert.match(await sending, /^Delivered.*room could not save.*Room storage unavailable/)
  assert.equal(d.messages().length, 0)
  assert.match(await d.team.send(message, d.caller), /^Refused: you already sent/)
  assert.equal(d.sent.length, 1)
})

test('a stopped member wait follows the refusal of its queued mail while committed reads return promptly', async t => {
  const d = await messageDesk(t, true)
  d.turns.set('worker', 'turn-1')
  await d.team.send({ to: 'Reviewer', text: 'Queued work.' }, d.caller)
  const save = d.hold()
  let answered = false
  const waiting = d.team.awaitMember({ ...d.caller, invocation: 'wait' }, { member: 'Reviewer' }).then(answer => { answered = true; return answer })
  d.team.onSessionDetached(d.runtime, 'worker', 'The receiver stopped.')
  await save.writing
  d.turns.delete('worker')
  d.stopped.set('worker', 'The receiver stopped.')
  let freshAnswered = false
  const fresh = d.team.awaitMember({ ...d.caller, invocation: 'second wait' }, { member: 'Reviewer' }).then(answer => { freshAnswered = true; return answer })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(answered, false)
  assert.equal(freshAnswered, false)
  assert.equal(d.messages()[0]?.state, 'queued')
  d.stopped.delete('worker')
  assert.equal(await d.team.awaitMember(d.caller, { member: 'Reviewer' }), 'idle; cycle: 1')
  save.accept()
  assert.equal(await waiting, 'stopped: The receiver stopped.; cycle: 1')
  assert.equal(await fresh, 'stopped: The receiver stopped.; cycle: 1')
  assert.equal(d.messages()[0]?.state, 'refused')
  assert.deepEqual(d.sent, [])
})

for (const ending of ['timeout', 'abort'] as const) {
  test(`a member wait can ${ending} while the room is saving the refusal of queued mail`, async t => {
    const d = await messageDesk(t, true)
    d.turns.set('worker', 'turn-1')
    await d.team.send({ to: 'Reviewer', text: 'Queued work.' }, d.caller)
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const save = d.hold()
    const calling = new AbortController()
    let answer: string | undefined
    const waiting = d.team.awaitMember({ ...d.caller, invocation: 'wait', signal: calling.signal }, { member: 'Reviewer', blockMs: 1000 })
      .then(value => { answer = value })
    d.team.onSessionDetached(d.runtime, 'worker', 'The receiver stopped.')
    await save.writing
    await new Promise<void>(resolve => setImmediate(resolve))
    if (ending === 'abort') calling.abort()
    else t.mock.timers.tick(1000)
    await new Promise<void>(resolve => setImmediate(resolve))
    const beforeSave = answer
    save.accept()
    await waiting
    assert.equal(beforeSave, ending === 'abort' ? 'stopped: the calling turn ended; cycle: 1' : 'still saving the refusal of queued mail; cycle: 1')
  })
}

test('the stopped member wait reports a refused storage write and keeps the mail undeliverable', async t => {
  const d = await messageDesk(t, true)
  d.turns.set('worker', 'turn-1')
  await d.team.send({ to: 'Reviewer', text: 'Queued work.' }, d.caller)
  const save = d.hold()
  const waiting = d.team.awaitMember({ ...d.caller, invocation: 'wait' }, { member: 'Reviewer' })
  d.team.onSessionDetached(d.runtime, 'worker', 'The receiver stopped.')
  await save.writing
  save.refuse()
  await assert.rejects(waiting, /could not save the refusal of its queued mail: Room storage unavailable/)
  assert.equal(d.messages()[0]?.state, 'queued')
  d.peers[1] = peer(d.runtime, 'worker', false)
  await d.team.onTurnEnded(d.runtime, 'worker')
  assert.deepEqual(d.sent, [])
})

test('member waits stay inside the caller Goal and consume no delivery effects', async (t) => {
  const { team, peers, memberships, turns, sent } = await rig(t)
  const first = (await team.createRoom('/repo', 'First')).id
  const second = (await team.createRoom('/repo', 'Second')).id
  const caller = goalSeat('caller', 'codex', 'caller', 'Builder')
  const worker = goalSeat('worker', 'codex', 'worker', 'Reviewer')
  const hidden = goalSeat('hidden', 'codex', 'hidden', 'Secret Reviewer')
  memberships.set(first, [caller, worker])
  memberships.set(second, [hidden])
  peers.push(peer('codex', 'caller'), peer('codex', 'worker', true), peer('codex', 'hidden', true))
  await team.joinRoom(first, 'codex' as RuntimeId, 'caller')
  await team.joinRoom(first, 'codex' as RuntimeId, 'worker')
  await team.joinRoom(second, 'codex' as RuntimeId, 'hidden')
  turns.set('worker', 'turn-1')

  const scope = { runtime: 'codex', sessionId: 'caller', invocation: 'invoke-1' }
  const waiting = team.awaitMember(scope, { member: 'Reviewer', cycle: 4, blockMs: 50_000 })
  await assert.rejects(
    team.awaitMember(scope, { member: 'Reviewer', blockMs: 50_000 }),
    /invocation is already waiting/,
  )
  await assert.rejects(
    team.awaitMember({ ...scope, invocation: 'self' }, { member: 'Builder' }),
    /Choose another member/,
  )
  assert.equal(await team.awaitMember({ ...scope, invocation: 'missing' }, { member: 'Secret Reviewer' }), 'gone; cycle: 1')
  await assert.rejects(
    team.awaitMember({ ...scope, invocation: 'unsafe' }, { member: 'Reviewer', cycle: Number.MAX_SAFE_INTEGER }),
    /nonnegative safe cycle/,
  )

  await team.onTurnEnded('codex' as RuntimeId, 'worker', { turn: 'turn-1' })
  assert.equal(await waiting, 'idle; cycle: 5')
  assert.deepEqual(sent, [])
})

test('128 pending waits are the Goal ceiling and every one is released on shutdown', async (t) => {
  const { team, peers, memberships, turns, sent } = await rig(t)
  const room = (await team.createRoom('/repo', 'Capacity')).id
  const caller = goalSeat('caller', 'codex', 'caller', 'Builder')
  const worker = goalSeat('worker', 'codex', 'worker', 'Reviewer')
  memberships.set(room, [caller, worker])
  peers.push(peer('codex', 'caller'), peer('codex', 'worker', true))
  await team.joinRoom(room, 'codex' as RuntimeId, 'caller')
  await team.joinRoom(room, 'codex' as RuntimeId, 'worker')
  turns.set('worker', 'turn-1')

  const pending = Array.from({ length: 128 }, (_, index) => team.awaitMember(
    { runtime: 'codex', sessionId: 'caller', invocation: `invoke-${index}` },
    { member: 'Reviewer' },
  ))
  await assert.rejects(team.awaitMember(
    { runtime: 'codex', sessionId: 'caller', invocation: 'overflow' },
    { member: 'Reviewer' },
  ), /already has 128 member waits/)
  team.stopWaiting('the desk is closing')
  assert.equal((await Promise.all(pending)).every((answer) => answer === 'stopped: the desk is closing; cycle: 1'), true)
  assert.deepEqual(sent, [])
})

test('a sender released while its runtime is prepared cannot deliver into the old Goal', async (t) => {
  const { team, peers, memberships, sent, setGate } = await rig(t)
  const room = (await team.createRoom('/repo', 'Delivery')).id
  const caller = goalSeat('caller', 'codex', 'caller', 'Builder')
  const worker = goalSeat('worker', 'codex', 'worker', 'Reviewer')
  memberships.set(room, [caller, worker])
  peers.push(peer('codex', 'caller'), peer('codex', 'worker'))
  await team.joinRoom(room, 'codex' as RuntimeId, 'caller')
  await team.joinRoom(room, 'codex' as RuntimeId, 'worker')

  let release!: () => void
  setGate(new Promise<void>((resolve) => { release = resolve }))
  const sending = team.send(
    { to: 'Reviewer', text: 'This must stay inside the Goal.' },
    { runtime: 'codex', sessionId: 'caller' },
  )
  await Promise.resolve()
  memberships.set(room, [worker])
  release()

  assert.match(await sending, /^Refused: sending failed/)
  assert.deepEqual(sent, [])
  const entry = team.stateFor(room).channel.at(-1)
  assert.equal(entry?.kind === 'message' ? entry.state : null, 'refused')
})

test('a delivered Goal message names the recorded Agent, Seat authority, and Goal sentence', async (t) => {
  const { team, peers, memberships, sentences, sent } = await rig(t)
  const room = (await team.createRoom('/repo', 'Delivery context')).id
  const caller = goalSeat('caller', 'codex', 'caller', 'Builder')
  const worker = goalSeat('worker', 'codex', 'worker', 'Reviewer')
  memberships.set(room, [caller, worker])
  sentences.set(room, 'Finish the change')
  peers.push(peer('codex', 'caller'), peer('codex', 'worker'))
  await team.joinRoom(room, 'codex' as RuntimeId, 'caller')
  await team.joinRoom(room, 'codex' as RuntimeId, 'worker')

  assert.match(await team.send(
    { to: 'Reviewer', text: 'Please inspect this.' },
    { runtime: 'codex', sessionId: 'caller' },
  ), /^Delivered to Reviewer\./)
  assert.equal(sent.length, 1)
  assert.match(sent[0]!, /Message from Builder/)
  assert.match(sent[0]!, /codex; permission read; ceiling not recorded; Goal: Finish the change/)
  assert.match(sent[0]!, /Please inspect this\./)
})

test('the ninth pending message is refused at the original eight-message boundary', async (t) => {
  const { team, peers, memberships, sent } = await rig(t)
  const room = (await team.createRoom('/repo', 'Backlog')).id
  const caller = goalSeat('caller', 'codex', 'caller', 'Builder')
  const worker = goalSeat('worker', 'codex', 'worker', 'Reviewer')
  memberships.set(room, [caller, worker])
  peers.push(peer('codex', 'caller'), peer('codex', 'worker', true))
  await team.joinRoom(room, 'codex' as RuntimeId, 'caller')
  await team.joinRoom(room, 'codex' as RuntimeId, 'worker')
  team.configure({ rateLimit: 60 })

  for (let index = 0; index < 8; index++) {
    assert.match(await team.send(
      { to: 'Reviewer', text: `queued-${index}` },
      { runtime: 'codex', sessionId: 'caller' },
    ), /^Queued:/)
  }
  assert.match(await team.send(
    { to: 'Reviewer', text: 'queued-nine' },
    { runtime: 'codex', sessionId: 'caller' },
  ), /^Refused: 8 messages are already waiting/)
  assert.deepEqual(sent, [])
})

test('a Seat release refuses queued agent deliveries and preserves user posts and hand-released mail', async t => {
  const d = await messageDesk(t, true)
  d.team.setInbound(d.runtime, 'worker', 'hold')
  assert.match(await d.team.send({ to: 'Reviewer', text: 'Manually approved' }, d.caller), /^Held/)
  const released = d.messages()[0]!
  await d.team.deliverHeld(d.room, released.id)
  d.team.setInbound(d.runtime, 'worker', 'accept')
  assert.match(await d.team.send({ to: 'Reviewer', text: 'Ordinary agent delivery' }, d.caller), /^Queued/)
  await d.team.post(d.room, 'A person’s words', { runtime: d.runtime, sessionId: 'worker' })
  await d.team.flush()
  const before = d.team.stateFor(d.room, 'committed').channel
  const refuse = (save: (channel: typeof before) => Promise<void>) =>
    d.team.refuseSeatMail(d.room, d.memberships.get(d.room)![1]!, before, save)
  await assert.rejects(refuse(async () => { throw new Error('Storage offline') }), /Storage offline/)
  const states = () => d.team.stateFor(d.room, 'working').channel.filter(row => row.kind === 'message').map(row => row.state)
  assert.deepEqual(states(), ['queued', 'queued', 'queued'])
  await refuse(async channel => {
    assert.deepEqual(channel.filter(row => row.kind === 'message').map(row => row.state), ['queued', 'refused', 'queued'])
  })
  assert.deepEqual(states(), ['queued', 'refused', 'queued'])
})
