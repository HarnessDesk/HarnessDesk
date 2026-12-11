import assert from 'node:assert/strict'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'

import { ExtensionKernel, type HarnessPlugin } from '@harnessdesk/cordis-host'
import {
  NO_LIMITS,
  itemId,
  runtimeId,
  splitContextContent,
  turnId,
  type Approval,
  type CapabilityGrant,
  type GoalView,
  type NoticeItem,
  type ScopeQuery,
  type SeatCeiling,
  type SeatRecord,
  type Session,
  type TeamPeerInfo,
  type TeamState,
  type ToolResult,
  type UserContent,
} from '@harnessdesk/protocol'

import { PERSON, type TurnCause } from '../src/ceilings/cause.js'
import { CeilingGate, GatedRegistry, heldWords, heldWriteWords, type CeilingGatePort, type HeldQuestion } from '../src/ceilings/gate.js'
import { Host, StateStore, type HostOptions } from '../src/index.js'
import { openSessionDatabase } from '../src/session-database.js'
import { FAKE_RUNTIME_ID, FakeRuntime, type FakeSession } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const port = (own: SeatCeiling | null, cause: TurnCause, answer: 'allowed' | 'refused' | 'unanswered' = 'unanswered') => {
  const said: string[] = []
  const asked: HeldQuestion[] = []
  const gatePort: CeilingGatePort = {
    rootOf: (runtime, sessionId) => ({ runtime, sessionId }),
    ceilingOf: () => own,
    causeOf: () => cause,
    nameOf: () => 'Lander',
    say: (_runtime, _sessionId, text) => void said.push(text),
    askPerson: async (_runtime, _sessionId, question) => { asked.push(question); return answer },
  }
  return { gate: new CeilingGate(gatePort), said, asked }
}

const fromReviewer = (level: SeatCeiling['level'] | null): TurnCause => ({
  kind: 'message',
  from: { runtime: runtimeId('fake'), sessionId: 's-sender', name: 'Reviewer' },
  ceiling: level ? { level, hold: 'held' } : null,
})
const scope: ScopeQuery = { runtime: runtimeId('fake'), sessionId: 's-receiver' as never }

test("in a message's turn, publishing or merging beyond the sender's ceiling asks the person; everything else runs at the receiver's own", async () => {
  const held = port({ level: 'merge', hold: 'asked' }, fromReviewer('read'), 'unanswered')
  const merge = await held.gate.admit({ tool: 'pr_merge', needs: 'merge', scope })
  assert.equal(merge.admitted, false)
  assert.deepEqual(held.asked.map((one) => one.summary), ['Reviewer asked Lander to merge a pull request.'])
  assert.match(held.asked[0]?.reason ?? '', /Reviewer may read, and a message cannot carry a ceiling across/)
  assert.deepEqual(held.said, [
    'Waiting for you: Reviewer asked Lander to merge a pull request, which is beyond what Reviewer may do.',
    'Nobody answered, so nothing was done: Reviewer may read, and to merge a pull request for it needs the person. End your turn, and say that this waits for the person.',
  ])
  for (const needs of ['read', 'edit'] as const) {
    const inside = port({ level: 'merge', hold: 'asked' }, fromReviewer('read'))
    assert.deepEqual(await inside.gate.admit({ tool: 'run_tests', needs, scope }), { admitted: true })
    assert.deepEqual(inside.asked, [])
  }
  const publisher = port({ level: 'merge', hold: 'asked' }, fromReviewer('publish'))
  assert.deepEqual(await publisher.gate.admit({ tool: 'pr_create', needs: 'publish', scope }), { admitted: true })
  assert.equal((await publisher.gate.admit({ tool: 'pr_merge', needs: 'merge', scope })).admitted, false)
  for (const cause of [fromReviewer(null), PERSON]) {
    const free = port({ level: 'merge', hold: 'asked' }, cause)
    assert.deepEqual(await free.gate.admit({ tool: 'pr_merge', needs: 'merge', scope }), { admitted: true })
  }
  const narrow = port({ level: 'publish', hold: 'asked' }, fromReviewer('read'), 'allowed')
  assert.equal((await narrow.gate.admit({ tool: 'pr_merge', needs: 'merge', scope })).admitted, false)
  assert.deepEqual(narrow.asked, [])
})

test('the person answers: allowed runs it and says so; refused tells the agent to go on without it', async () => {
  const allowed = port(null, fromReviewer('read'), 'allowed')
  assert.deepEqual(await allowed.gate.admit({ tool: 'pr_merge', needs: 'merge', scope }), { admitted: true })
  assert.equal(allowed.said.at(-1), 'You allowed Lander to merge a pull request for Reviewer.')
  const refused = port(null, fromReviewer('edit'), 'refused')
  assert.deepEqual(await refused.gate.admit({ tool: 'pr_create', needs: 'publish', scope }), {
    admitted: false,
    refusal: 'You refused: Lander will not open a pull request for Reviewer. Nothing was done — say so, and go on without it.',
  })
})

const stand = (ran: string[]): HarnessPlugin => ({
  manifest: { id: 'git', name: 'Git' },
  plugin: { name: 'git', inject: ['tools'], apply(ctx: { tools: { register(spec: unknown): void } }) {
    for (const name of ['git_status', 'pr_create', 'pr_merge']) ctx.tools.register({ name, description: name, inputSchema: { type: 'object', properties: {} }, execute: () => { ran.push(name); return `${name} ran` } })
  } } as never,
})
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))
const until = async <T>(read: () => T | null | undefined, what: string, ms = 5_000): Promise<T> => {
  const deadline = Date.now() + ms
  for (;;) {
    const value = read()
    if (value !== null && value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`waited ${ms}ms for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const room = async (t: TestContext, options: Partial<HostOptions> = {}, reviewer: SeatCeiling['level'] = 'read') => {
  const stateDir = tempDir('hd-message-state-')
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), builtinAgents: tempDir('hd-message-builtins-'), catalogRefreshMs: 0, heldWaitMs: 5_000, ...options })
  const runtime = new FakeRuntime(); host.register(runtime); await host.start()
  const kernel = new ExtensionKernel()
  t.after(async () => { await kernel.dispose(); await host.dispose() })
  const ran: string[] = []; await kernel.load(stand(ran)); await settle()
  const gated = new GatedRegistry(kernel, () => host.ceilingGate)
  const work = tempDir('hd-message-work-'); await host.call('workspace/open', { path: work })
  await mkdir(join(stateDir, 'agents', 'reviewer'), { recursive: true })
  await writeFile(join(stateDir, 'agents', 'reviewer', 'AGENT.md'), `---\nname: Reviewer\nceiling: ${reviewer}\nprefer: [fake]\n---\nRead.\n`, 'utf8')
  const { board } = await host.call('goal/create', { root: work, sentence: 'Room', checkout: 'shared' }) as GoalView
  // A seating grants no more than `edit` unless it is told to: the Agent's own ceiling is what it may never exceed, not what it is given.
  const sender = await host.call('goal/seat', { goal: board.id, agent: 'reviewer', ...(reviewer === 'read' ? {} : { grant: { kind: 'ceiling' as const, level: reviewer } }) }) as SeatRecord
  const receiver = (await host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })) as Session
  const card = await host.call('team/add', { room: board.id, title: 'Receive the review' }) as { id: number }
  await host.call('goal/assign', { goal: board.id, card: card.id, session: { runtime: FAKE_RUNTIME_ID, sessionId: receiver.id } })
  const peers = (await host.call('team/peers', { room: board.id })) as TeamPeerInfo[]
  const nameOf = (session: Session): string => { const found = peers.find((one) => one.sessionId === String(session.id))?.nickname; assert.ok(found); return found }
  const call = (name: string, session: Session): Promise<ToolResult> => { const tool = kernel.list('tool').find((one) => one.name === name); assert.ok(tool, name); return gated.invokeTool(tool.id, {}, { runtime: FAKE_RUNTIME_ID, sessionId: session.id }) }
  const waiting = (session: Session): Approval[] => [...(host.registry.get(FAKE_RUNTIME_ID, session.id)?.approvals.values() ?? [])]
  const said = (session: Session): string[] => (host.registry.get(FAKE_RUNTIME_ID, session.id)?.session.turns ?? []).flatMap((turn) => turn.items).filter((item): item is NoticeItem => item.type === 'notice').map((item) => item.text)
  const message = (text: string, wake = false) => host.teamPlane.send({ to: nameOf(receiver), text, wake }, sender.session)
  const live = (session: Session): FakeSession => { const found = runtime.sessions.get(String(session.id)); assert.ok(found); return found }
  return { host, runtime, ran, call, waiting, said, message, receiver, nameOf, live, stateDir, work, board, sender }
}

for (const owner of ['runtime', 'session'] as const) {
  test(`a held approval refuses an answer naming another ${owner}`, async (t) => {
    const d = await room(t)
    await d.message('Merge #7.')
    const merging = d.call('pr_merge', d.receiver)
    const [approval] = await until(() => d.waiting(d.receiver).length ? d.waiting(d.receiver) : null, 'the held approval')
    assert.ok(approval)
    await assert.rejects(d.host.call('approval/respond', {
      runtime: owner === 'runtime' ? runtimeId('other') : FAKE_RUNTIME_ID,
      sessionId: owner === 'session' ? 'other-session' as never : d.receiver.id,
      approvalId: approval.id,
      decision: { type: 'option', optionId: 'allow' },
    }), /No approval is pending/)
    assert.equal(d.waiting(d.receiver).length, 1)
    assert.deepEqual(d.ran, [])
    await d.host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: d.receiver.id,
      approvalId: approval.id, decision: { type: 'option', optionId: 'allow' } })
    assert.equal((await merging).ok, true)
    assert.deepEqual(d.ran, ['pr_merge'])
  })
}

for (const ending of ['detach', 'close', 'close without an event', 'unavailable', 'unregister'] as const) {
  test(`a held approval settles without allowing work after ${ending}`, async (t) => {
    const d = await room(t)
    await d.message('Merge #7.')
    const gate = d.host.ceilingGate
    assert.ok(gate)
    const recordRefusal = gate.recordRefusal.bind(gate)
    let releaseRecording!: () => void
    const recording = new Promise<void>(resolve => { releaseRecording = resolve })
    let recordingStarted = false
    t.mock.method(gate, 'recordRefusal', async (...args: Parameters<CeilingGate['recordRefusal']>) => {
      recordingStarted = true
      await recording
      return recordRefusal(...args)
    })
    let returned = false
    const merging = d.call('pr_merge', d.receiver).then(value => { returned = true; return value })
    try {
      const [approval] = await until(() => d.waiting(d.receiver).length ? d.waiting(d.receiver) : null, 'the held approval')
      assert.ok(approval)
      const resolutions: unknown[] = []
      t.after(d.host.addBroadcaster(notification => {
        if (notification.method !== 'event') return
        const event = notification.params.event
        if (event.type === 'approval/resolved' && event.sessionId === d.receiver.id && event.approvalId === approval.id) resolutions.push(event.resolution)
      }))
      if (ending === 'detach') d.runtime.emit({ type: 'session/detached', sessionId: d.receiver.id })
      else if (ending === 'close') await d.host.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: d.receiver.id })
      else if (ending === 'close without an event') {
        t.mock.method(d.live(d.receiver), 'close', async () => { d.live(d.receiver).finish() })
        await d.host.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: d.receiver.id })
      }
      else if (ending === 'unavailable') d.runtime.setHealth({ state: 'unavailable', reason: 'unknown', message: 'Stopped' })
      else await d.host.unregister(FAKE_RUNTIME_ID)
      // Abandonment is synchronous; the public result also waits for its record.
      // Hold that record so a busy disk cannot turn this into a timing proxy.
      assert.deepEqual(d.waiting(d.receiver), [])
      assert.deepEqual(resolutions, [{ outcome: 'abandoned', reason: 'The conversation closed before anyone answered.' }])
      await assert.rejects(d.host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: d.receiver.id,
        approvalId: approval.id, decision: { type: 'option', optionId: 'allow' } }), /No approval is pending/)
      await until(() => recordingStarted ? true : null, 'the abandoned refusal reaches recording')
      assert.equal(returned, false, 'recording is still held after the approval was abandoned')
      assert.deepEqual(d.ran, [])
      releaseRecording()
      assert.equal((await merging).ok, false)
      assert.deepEqual(d.ran, [])
      assert.deepEqual(resolutions, [{ outcome: 'abandoned', reason: 'The conversation closed before anyone answered.' }])
      const audit = await d.host.call('audit/query', {}) as readonly { kind: string; sessionId: string; decision?: string }[]
      assert.deepEqual(audit.filter(entry => entry.kind === 'approval/decided' && entry.sessionId === d.receiver.id).map(entry => entry.decision), ['abandoned'])
    } finally {
      releaseRecording()
      await merging
    }
  })
}

for (const closeFails of [false, true]) test(`a held approval arriving during session close is abandoned when close ${closeFails ? 'rejects' : 'resolves'}`, async (t) => {
  const d = await room(t)
  await d.message('Merge #7.')
  const live = d.live(d.receiver)
  let releaseClose!: () => void
  let closingStarted = false
  const pendingClose = new Promise<void>(resolve => { releaseClose = resolve })
  const closeMock = t.mock.method(live, 'close', async () => {
    closingStarted = true
    await pendingClose
    live.finish()
    if (closeFails) throw new Error('fixture close failed')
  })
  const closing = d.host.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: d.receiver.id })
  void closing.catch(() => {})
  let merging: ReturnType<typeof d.call> | undefined
  try {
    await until(() => closingStarted ? true : null, 'the asynchronous close starts')
    merging = d.call('pr_merge', d.receiver)
    const [approval] = await until(() => d.waiting(d.receiver).length ? d.waiting(d.receiver) : null, 'the approval arriving during close')
    assert.ok(approval)
    releaseClose()
    if (closeFails) {
      await assert.rejects(closing, /fixture close failed/)
      assert.equal(d.host.registry.get(FAKE_RUNTIME_ID, d.receiver.id)?.live, live, 'a failed close does not discard its handle')
    } else await closing
    assert.deepEqual(d.waiting(d.receiver), [], 'closing also abandons answers requested while the handle was closing')
    await assert.rejects(d.host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: d.receiver.id,
      approvalId: approval.id, decision: { type: 'option', optionId: 'allow' } }), /No approval is pending/)
    assert.equal((await merging).ok, false)
    assert.deepEqual(d.ran, [])
  } finally {
    releaseClose()
    await closing.catch(() => {})
    closeMock.mock.restore()
    // A red regression must still release its held tool before fixture cleanup.
    for (const approval of d.waiting(d.receiver)) {
      await d.host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: d.receiver.id,
        approvalId: approval.id, decision: { type: 'option', optionId: 'refuse' } })
    }
    await merging
  }
})

test('a late tool cannot create a held approval after an eventless session close', async (t) => {
  const d = await room(t)
  await d.message('Merge #7.')
  t.mock.method(d.live(d.receiver), 'close', async () => {})
  await d.host.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: d.receiver.id })
  const record = d.host.registry.get(FAKE_RUNTIME_ID, d.receiver.id)
  assert.equal(record?.live, null)
  assert.ok(record && record.running.size > 0, 'no lifecycle event cleared the in-flight turn')
  let returned = false
  const late = d.call('pr_merge', d.receiver).then(result => { returned = true; return result })
  try {
    await until(() => returned || d.waiting(d.receiver).length > 0 ? true : null, 'the late tool is refused or asks')
    assert.deepEqual(d.waiting(d.receiver), [], 'a closed handle cannot ask for a new answer')
    assert.equal((await late).ok, false)
    assert.deepEqual(d.ran, [])
  } finally {
    for (const approval of d.waiting(d.receiver)) {
      await d.host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: d.receiver.id,
        approvalId: approval.id, decision: { type: 'option', optionId: 'refuse' } })
    }
    await late
    d.live(d.receiver).finish()
  }
})

test('a held approval refuses an answer after its pending request was resolved', async (t) => {
  const d = await room(t)
  await d.message('Merge #7.')
  const merging = d.call('pr_merge', d.receiver)
  const [approval] = await until(() => d.waiting(d.receiver).length ? d.waiting(d.receiver) : null, 'the held approval')
  assert.ok(approval)
  d.runtime.emit({ type: 'approval/resolved', sessionId: d.receiver.id, approvalId: approval.id,
    resolution: { outcome: 'abandoned', reason: 'The request ended.' } })
  await assert.rejects(d.host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: d.receiver.id,
    approvalId: approval.id, decision: { type: 'option', optionId: 'allow' } }), /No approval is pending/)
  d.runtime.emit({ type: 'session/detached', sessionId: d.receiver.id })
  assert.equal((await merging).ok, false)
  assert.deepEqual(d.ran, [])
})

test('through the host: a reviewer that may only read asks another agent to merge — the person is asked, allows it, and it runs', async (t) => {
  const { host, ran, call, waiting, said, message, receiver, nameOf } = await room(t)
  assert.match(await message('Merge #7, please.'), /^Delivered to /)
  const merging = call('pr_merge', receiver)
  const [approval] = await until(() => waiting(receiver).length > 0 ? waiting(receiver) : null, 'the question')
  assert.ok(approval && approval.type === 'permission')
  assert.equal(approval.summary, `Reviewer asked ${nameOf(receiver)} to merge a pull request.`)
  assert.deepEqual(approval.options.map((one) => [one.label, one.intent]), [['Allow it once', 'approve'], ['Refuse', 'deny']])
  assert.deepEqual(ran, [])
  await host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: receiver.id, approvalId: approval.id, decision: { type: 'option', optionId: 'allow' } })
  assert.equal((await merging).ok, true); assert.deepEqual(ran, ['pr_merge']); assert.deepEqual(waiting(receiver), [])
  assert.deepEqual(said(receiver), [`Waiting for you: Reviewer asked ${nameOf(receiver)} to merge a pull request, which is beyond what Reviewer may do.`, `You allowed ${nameOf(receiver)} to merge a pull request for Reviewer.`])
})

test('through the host: refused, nothing runs — and a question nobody answers ends with that as its reason', async (t) => {
  const refusing = await room(t); await refusing.message('Open a pull request for my branch.')
  const opening = refusing.call('pr_create', refusing.receiver)
  const [approval] = await until(() => refusing.waiting(refusing.receiver).length > 0 ? refusing.waiting(refusing.receiver) : null, 'the question'); assert.ok(approval)
  await refusing.host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: refusing.receiver.id, approvalId: approval.id, decision: { type: 'option', optionId: 'refuse' } })
  const refused = await opening; assert.equal(refused.ok, false); assert.match(refused.ok ? '' : refused.error, /^You refused: .* will not open a pull request for Reviewer\./); assert.deepEqual(refusing.ran, [])
  const silent = await room(t, { heldWaitMs: 50 }); await silent.message('Merge #7.')
  const unanswered = await silent.call('pr_merge', silent.receiver); assert.equal(unanswered.ok, false); assert.match(unanswered.ok ? '' : unanswered.error, /^Nobody answered, so nothing was done: .*End your turn, and say that this waits for the person\.$/); assert.deepEqual(silent.waiting(silent.receiver), []); assert.deepEqual(silent.ran, [])
  const audit = await silent.host.call('audit/query', {}) as readonly { kind: string; sessionId: string; decision?: string }[]
  assert.deepEqual(audit.filter(entry => entry.kind === 'approval/decided' && entry.sessionId === silent.receiver.id).map(entry => entry.decision), ['timedOut'])
})

test("through the host: a policy rule never answers for the person, and the person's own turn asks nobody", async (t) => {
  const { host, ran, call, waiting, message, receiver, live } = await room(t, { heldWaitMs: 150 })
  await host.call('app/state/set', { patch: { permissionPolicy: [{ id: 'r1', name: 'Allow access', match: { type: 'permission' }, action: 'approve' }] } })
  await message('Merge #7.'); const merging = call('pr_merge', receiver); await until(() => waiting(receiver).length > 0 ? true : null, 'the question')
  assert.equal((await merging).ok, false); assert.deepEqual(ran, [])
  const audit = (await host.call('audit/query', {})) as readonly { kind: string }[]; assert.equal(audit.filter((entry) => entry.kind === 'approval/autoDecided').length, 0)
  live(receiver).finish(); await host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: receiver.id, input: [{ type: 'text', text: 'Merge #7.' }] })
  assert.equal((await call('pr_merge', receiver)).ok, true); assert.deepEqual(ran, ['pr_merge'])
})

test("through the host: a message's label names what its sender may do, and asks the receiver not to act for it outside its checkout", async (t) => {
  const { host, message, receiver } = await room(t); await message('Please look at the limiter.')
  const parts = (host.registry.get(FAKE_RUNTIME_ID, receiver.id)?.session.turns ?? []).flatMap((turn) => turn.items).flatMap((item) => item.type === 'userMessage' ? item.content : [])
  assert.equal(parts.length, 1)
  const part = parts[0]
  assert.ok(part?.type === 'text')
  assert.equal(part.deskContext?.prefixLength, part.text.length)
  assert.equal(splitContextContent(parts).text, '')
  const said = part.text
  assert.match(said, /^<context source="Message from Reviewer \(read\) — /m)
  assert.match(said, /Its sender may read and no more, so anything it asks that leaves your checkout — pushing, opening a pull request or merging — waits for the person\./)
})

test('through the host: steering keeps another agent’s message recorded as context', async t => {
  const { message, receiver, live } = await room(t)
  await message('Start looking at the limiter.')
  const session = live(receiver)
  const steer = session.steer.bind(session)
  let received: readonly UserContent[] | undefined
  t.mock.method(session, 'steer', async (input: readonly UserContent[]) => {
    received = input
    await steer(input)
  })
  assert.match(await message('Also check the queue.', true), /^Delivered into /)
  assert.ok(received)
  assert.equal(received.length, 1)
  const part = received[0]
  assert.ok(part?.type === 'text')
  assert.equal(part.deskContext?.prefixLength, part.text.length)
  const folded = splitContextContent(received)
  assert.equal(folded.text, '')
  assert.equal(folded.injections.length, 1)
  assert.match(folded.injections[0]?.label ?? '', /^Message from Reviewer \(read\)/)
  assert.match(folded.injections[0]?.text ?? '', /Also check the queue\./)
})

// What a message carries of its sender's own limits: the folders a sender may change, and what a sender is taken to hold when its
// limits cannot be read to their top. The ask itself, case by case, is in grant-gate.test.ts.

type Room = Awaited<ReturnType<typeof room>>

/** A conversation a person started, in the room, with no Agent behind it, on a card of its own. */
const joinedPlain = async (d: Room, title: string): Promise<{ readonly session: Session; readonly name: string }> => {
  const session = (await d.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: d.work } })) as Session
  const card = (await d.host.call('team/add', { room: d.board.id, title })) as { id: number }
  await d.host.call('goal/assign', { goal: d.board.id, card: card.id, session: { runtime: FAKE_RUNTIME_ID, sessionId: session.id } })
  const peers = (await d.host.call('team/peers', { room: d.board.id })) as TeamPeerInfo[]
  const name = peers.find((one) => one.sessionId === String(session.id))?.nickname
  assert.ok(name)
  return { session, name }
}

/** The desk's index, written to from a second connection as a backup or an older desk leaves it, while the desk runs. */
const inIndex = (d: Room, write: (db: DatabaseSync) => void): void => {
  const db = openSessionDatabase(join(d.stateDir, 'sessions.sqlite'))
  try { write(db) } finally { db.close() }
}
const recordedUnder = (d: Room, id: string, parent: string): void => inIndex(d, (db) => {
  db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), id, String(FAKE_RUNTIME_ID), parent)
})
const limitedTo = (d: Room, id: string, grant: CapabilityGrant): void => inIndex(d, (db) => {
  db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(String(FAKE_RUNTIME_ID), id, JSON.stringify(grant), 'person', 0)
})
const answer = async (d: Room, session: Session, optionId: 'allow' | 'refuse', after: readonly string[] = []): Promise<Approval> => {
  const approval = await until(() => d.waiting(session).find((one) => !after.includes(String(one.id))), 'the question')
  await d.host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, approvalId: approval.id, decision: { type: 'option', optionId } })
  return approval
}

for (const reach of ['inside', 'outside'] as const) {
  test(`through the host: the folders a plain chat may change go with its message — a receiver working ${reach} them ${reach === 'inside' ? 'asks nobody' : 'asks the person first'}`, async (t) => {
    const d = await room(t)
    const real = await realpath(d.work)
    const sub = join(real, 'sub')
    await mkdir(sub)
    const writer = await joinedPlain(d, 'Change the limiter')
    await d.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: writer.session.id, grant: { ...NO_LIMITS, write: [reach === 'inside' ? real : sub] } })
    assert.match(await d.host.teamPlane.send({ to: d.nameOf(d.receiver), text: 'Open a pull request for it.' }, { runtime: FAKE_RUNTIME_ID, sessionId: writer.session.id }), /^Delivered to /)
    const opening = d.call('pr_create', d.receiver)
    if (reach === 'inside') {
      assert.equal((await opening).ok, true, 'the receiver works where its sender may')
      assert.deepEqual(d.waiting(d.receiver), [])
      assert.deepEqual(d.ran, ['pr_create'])
      return
    }
    const words = heldWriteWords('pr_create', 'publish', writer.name, d.nameOf(d.receiver), real)
    const asked = await answer(d, d.receiver, 'refuse')
    assert.ok(asked.type === 'permission')
    assert.equal(asked.summary, words.question.summary)
    assert.deepEqual(await opening, { ok: false, error: words.refused })
    assert.deepEqual(d.ran, [])
    assert.deepEqual(d.said(d.receiver), [words.waiting, words.refused])
  })
}

test('through the host: a sender whose limits cannot be read to their top carries none it can change and may only read — its receiver asks the person, in whatever folder, and for the level', async (t) => {
  const free = await room(t, {}, 'publish')
  await free.message('Open a pull request.')
  assert.equal((await free.call('pr_create', free.receiver)).ok, true, 'a Seat that may publish, with nothing above it, asks nobody')
  assert.deepEqual(free.waiting(free.receiver), [])

  const d = await room(t, {}, 'publish')
  const real = await realpath(d.work)
  // Recorded under a conversation this desk does not hold, in a runtime that stores a limit: what lies above may narrow it.
  recordedUnder(d, String(d.sender.session.sessionId), 'ghost-above')
  limitedTo(d, 'someone-else', { ...NO_LIMITS, level: 'edit' })
  await d.message('Open a pull request.')
  const opening = d.call('pr_create', d.receiver)
  const words = heldWriteWords('pr_create', 'publish', 'Reviewer', d.nameOf(d.receiver), real)
  const level = heldWords('pr_create', 'publish', { name: 'Reviewer', level: 'read' }, d.nameOf(d.receiver))
  const first = await answer(d, d.receiver, 'allow')
  const second = await answer(d, d.receiver, 'allow', [String(first.id)])
  assert.ok(first.type === 'permission' && second.type === 'permission')
  assert.equal(first.summary, words.question.summary, 'the folders first, as nothing it carries can be changed')
  // What it was opened with is not what its message carries: it is taken to hold the least there is, a level too, until what lies
  // above it can be read.
  assert.equal(second.summary, level.question.summary, 'then its level, which is read')
  assert.equal(second.reason, level.question.reason)
  assert.equal((await opening).ok, true)
  assert.deepEqual(d.ran, ['pr_create'])
})

test("through the host: a Seat whose limits cannot be read to their top is still held to the limit a person stored for it — its message says so, and it is held to it", async (t) => {
  const d = await room(t, {}, 'publish')
  const seat = String(d.sender.session.sessionId)
  recordedUnder(d, seat, 'ghost-above')
  limitedTo(d, seat, { ...NO_LIMITS, level: 'read' })
  await d.message('Please look at the limiter.')
  const parts = (d.host.registry.get(FAKE_RUNTIME_ID, d.receiver.id)?.session.turns ?? []).flatMap((turn) => turn.items).flatMap((item) => item.type === 'userMessage' ? item.content : [])
  const part = parts[0]
  assert.ok(part?.type === 'text')
  assert.match(part.text, /^<context source="Message from Reviewer \(read\) — /m, 'what it was opened with, met with what a person stored for it, not what it was opened with alone')
  const opening = d.call('pr_create', d.receiver)
  const first = await answer(d, d.receiver, 'allow')
  const second = await answer(d, d.receiver, 'allow', [String(first.id)])
  assert.ok(first.type === 'permission' && second.type === 'permission')
  assert.deepEqual([first.summary.includes(' in '), second.summary], [true, `Reviewer asked ${d.nameOf(d.receiver)} to open a pull request.`], 'the folders first, as nothing it carries can be changed, then its level')
  assert.equal((await opening).ok, true)
})

/** What a call comes to, or null when it is still waiting on someone after a moment: a question nobody answers is not an answer. */
const comes = (call: Promise<ToolResult>): Promise<ToolResult | null> =>
  Promise.race([call, new Promise<null>((resolve) => setTimeout(() => resolve(null), 750))])

/** A message the sender wrote while its receiver was busy, read after the sender is no longer one of the desk's conversations. */
const readAfterSenderLeft = async (d: Room, sender: { readonly session: Session; readonly name: string }): Promise<void> => {
  assert.match(await d.host.teamPlane.send({ to: d.nameOf(d.receiver), text: 'Open a pull request for it.' }, { runtime: FAKE_RUNTIME_ID, sessionId: sender.session.id }), /^Queued/)
  d.host.registry.delete(FAKE_RUNTIME_ID, sender.session.id)
  d.live(d.receiver).finish()
  await until(() => [...(d.host.registry.get(FAKE_RUNTIME_ID, d.receiver.id)?.running ?? [])].length > 0 ? true : null, 'the queued message to start a turn')
}

test("through the host: a message from a helper carries the helper's own folders, not only the folders of the conversation that started it", async (t) => {
  const d = await room(t)
  const real = await realpath(d.work)
  const sub = join(real, 'sub')
  await mkdir(sub)
  // The receiver is busy with a first message, so the next one waits for its turn to end.
  assert.match(await d.message('Look at the limiter.'), /^Delivered to /)
  const starter = (await d.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: d.work } })) as Session
  await d.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: starter.id, input: [{ type: 'text', text: 'Start a helper' }] })
  // The helper may change only `sub`, and the conversation that started it holds no limit at all.
  const helper = await joinedPlain(d, 'Change the limiter')
  await d.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: helper.session.id, grant: { ...NO_LIMITS, write: [sub] } })
  const turn = d.host.registry.get(FAKE_RUNTIME_ID, starter.id)?.session.turns.at(-1)
  assert.ok(turn)
  d.runtime.emit({
    type: 'item/completed', sessionId: starter.id, turnId: turnId(String(turn.id)),
    item: { id: itemId('spawn-helper'), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: String(helper.session.id) }] },
  })
  await settle()
  await readAfterSenderLeft(d, helper)
  const opening = d.call('pr_create', d.receiver)
  const words = heldWriteWords('pr_create', 'publish', helper.name, d.nameOf(d.receiver), real)
  const asked = await answer(d, d.receiver, 'allow')
  assert.ok(asked.type === 'permission')
  assert.equal(asked.summary, words.question.summary, 'its message carries what it may change, not what the conversation behind it may')
  assert.equal((await comes(opening))?.ok, true, 'and it is the one question')
  assert.deepEqual(d.ran, ['pr_create'])
})

/** A conversation (limited by a person, or not), and a helper it reports having started, which holds a limit of its own; the receiver is busy, so the helper's message waits. */
const startedHelper = async (d: Room, starting: CapabilityGrant | null, own: CapabilityGrant): Promise<{ readonly session: Session; readonly name: string }> => {
  assert.match(await d.message('Look at the limiter.'), /^Delivered to /)
  const starter = (await d.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: d.work } })) as Session
  if (starting) await d.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: starter.id, grant: starting })
  await d.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: starter.id, input: [{ type: 'text', text: 'Start a helper' }] })
  const helper = await joinedPlain(d, 'Change the limiter')
  await d.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: helper.session.id, grant: own })
  const turn = d.host.registry.get(FAKE_RUNTIME_ID, starter.id)?.session.turns.at(-1)
  assert.ok(turn)
  d.runtime.emit({
    type: 'item/completed', sessionId: starter.id, turnId: turnId(String(turn.id)),
    item: { id: itemId('spawn-helper'), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: String(helper.session.id) }] },
  })
  await settle()
  return helper
}

for (const [under, starting] of [['may publish', { ...NO_LIMITS, level: 'publish' }], ['holds no limit', null]] as const) {
  test(`through the host: a message from a helper carries the helper's own level, not only the level of the conversation that started it (it may read; that conversation ${under})`, async (t) => {
    // What the helper asks of another agent is what it may do itself: its receiver is asked about a publish the helper could not make,
    // whatever the conversation behind it may do.
    const d = await room(t)
    const helper = await startedHelper(d, starting, { ...NO_LIMITS, level: 'read' })
    await readAfterSenderLeft(d, helper)
    const opening = d.call('pr_create', d.receiver)
    const words = heldWords('pr_create', 'publish', { name: helper.name, level: 'read' }, d.nameOf(d.receiver))
    assert.equal(await comes(opening), null, 'the call waits for the person; it is not let through')
    const asked = await answer(d, d.receiver, 'refuse')
    assert.ok(asked.type === 'permission')
    assert.equal(asked.summary, words.question.summary)
    assert.equal(asked.reason, words.question.reason, 'it says what the helper may do, not what the conversation behind it may')
    assert.deepEqual(await opening, { ok: false, error: words.refused })
    assert.deepEqual(d.ran, [], 'refused, nothing ran')
  })
}

test('through the host: a helper held to what the conversation that started it is held to carries that level, and its receiver asks nobody', async (t) => {
  // The control: the narrower of the two is taken, and here neither is narrower, so nothing is lowered.
  const d = await room(t)
  const helper = await startedHelper(d, { ...NO_LIMITS, level: 'publish' }, { ...NO_LIMITS, level: 'publish' })
  await readAfterSenderLeft(d, helper)
  assert.equal((await comes(d.call('pr_create', d.receiver)))?.ok, true, 'a helper that may publish, asked to publish, asks nobody')
  assert.deepEqual(d.waiting(d.receiver), [])
  assert.deepEqual(d.ran, ['pr_create'])
})

test('through the host: a message from a conversation the desk holds no longer, and can place only by a place recorded for it, carries the narrowest limits while a live conversation holds a limit that may have started it', async (t) => {
  const d = await room(t)
  const real = await realpath(d.work)
  assert.match(await d.message('Look at the limiter.'), /^Delivered to /)
  const sender = await joinedPlain(d, 'Change the limiter')
  // Recorded under a conversation this desk does not hold, which may change everything it is asked to and says nothing of its level
  // but that it may only read: what lies above may narrow it, so what is recorded for it is not what its message carries.
  recordedUnder(d, String(sender.session.id), 'ghost-wide')
  limitedTo(d, 'ghost-wide', { ...NO_LIMITS, level: 'read', write: [real] })
  // What started a conversation nobody places is a conversation that is live: here one holds a limit, and may be the one.
  const limited = (await d.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: d.work } })) as Session
  await d.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, grant: { ...NO_LIMITS, level: 'edit', write: [real] } })
  await readAfterSenderLeft(d, sender)
  const opening = d.call('pr_create', d.receiver)
  const words = heldWriteWords('pr_create', 'publish', sender.name, d.nameOf(d.receiver), real)
  const level = heldWords('pr_create', 'publish', { name: sender.name, level: 'read' }, d.nameOf(d.receiver))
  const first = await answer(d, d.receiver, 'allow')
  const second = await answer(d, d.receiver, 'allow', [String(first.id)])
  assert.ok(first.type === 'permission' && second.type === 'permission')
  assert.equal(first.summary, words.question.summary)
  assert.equal(second.summary, level.question.summary, 'the narrowest limits are asked in full, the folders and then the level: what is written for a place it was not found in is not what its message carries')
  assert.equal((await comes(opening))?.ok, true)
  assert.deepEqual(d.ran, ['pr_create'])
})

test('through the host: a message from a conversation the desk holds no longer carries what the place recorded for it is held to, where no live conversation holds a limit that could have started it elsewhere', async (t) => {
  const d = await room(t)
  const real = await realpath(d.work)
  assert.match(await d.message('Look at the limiter.'), /^Delivered to /)
  const sender = await joinedPlain(d, 'Change the limiter')
  recordedUnder(d, String(sender.session.id), 'ghost-wide')
  limitedTo(d, 'ghost-wide', { ...NO_LIMITS, level: 'read', write: [real] })
  await readAfterSenderLeft(d, sender)
  const opening = d.call('pr_create', d.receiver)
  const level = heldWords('pr_create', 'publish', { name: sender.name, level: 'read' }, d.nameOf(d.receiver))
  const asked = await answer(d, d.receiver, 'allow')
  assert.ok(asked.type === 'permission')
  assert.equal(asked.summary, level.question.summary, 'the place it is recorded under lets it change this folder and lets it only read, so only the level is asked')
  assert.equal((await comes(opening))?.ok, true)
  assert.deepEqual(d.waiting(d.receiver), [], 'and nothing is asked beyond that')
  assert.deepEqual(d.ran, ['pr_create'])
})

test('through the host: a message from a conversation the desk can no longer trace to the one that started it carries the narrowest limits', async (t) => {
  const d = await room(t)
  const real = await realpath(d.work)
  assert.match(await d.message('Look at the limiter.'), /^Delivered to /)
  const starter = (await d.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: d.work } })) as Session
  await d.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: starter.id, input: [{ type: 'text', text: 'Start the helpers' }] })
  const sender = await joinedPlain(d, 'Change the limiter')
  const turn = d.host.registry.get(FAKE_RUNTIME_ID, starter.id)?.session.turns.at(-1)
  assert.ok(turn)
  // The desk remembers who started whom up to a bound. The helper it was told of first is let go when the bound is passed, and from
  // then on what a runtime reports of who started whom is not something the desk can vouch for.
  const crowd = Array.from({ length: 2_100 }, (_, n) => ({ sessionId: `crowd-${n}` }))
  d.runtime.emit({
    type: 'item/completed', sessionId: starter.id, turnId: turnId(String(turn.id)),
    item: { id: itemId('spawn-crowd'), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: String(sender.session.id) }, ...crowd] },
  })
  await settle()
  await readAfterSenderLeft(d, sender)
  const opening = d.call('pr_create', d.receiver)
  const words = heldWriteWords('pr_create', 'publish', sender.name, d.nameOf(d.receiver), real)
  const level = heldWords('pr_create', 'publish', { name: sender.name, level: 'read' }, d.nameOf(d.receiver))
  const first = await answer(d, d.receiver, 'allow')
  const second = await answer(d, d.receiver, 'allow', [String(first.id)])
  assert.ok(first.type === 'permission' && second.type === 'permission')
  assert.equal(first.summary, words.question.summary, 'nothing says what it may change, so it may change nothing')
  assert.equal(second.summary, level.question.summary, 'nor what it may do beyond reading')
  assert.equal((await comes(opening))?.ok, true)
  assert.deepEqual(d.ran, ['pr_create'])
})
