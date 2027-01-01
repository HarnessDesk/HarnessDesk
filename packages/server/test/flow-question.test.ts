import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ExtensionKernel, type HarnessContext } from '@harnessdesk/cordis-host'
import { FLOW_BOARD_TOOL_NAMES, runtimeId, sessionId, type AgentSession, type ApprovalDecision, type PhoneQuestionCard, type FlowExecution, type GoalView, type Intent, type TriggerHistoryPage, type WireNotification } from '@harnessdesk/protocol'

import { GatedRegistry } from '../src/ceilings/gate.js'
import { QUESTION_STOP } from '../src/findings/rounds.js'
import type { QuestionTimers } from '../src/host.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import type { FakeSession } from './fixtures/fake-runtime.js'
import { claimed, desk, E2E, execution, start, TASK, whenChanged } from './fixtures/flow-host-evidence.js'
import { agent, goalRig } from './fixtures/flow-goal-rig.js'
import { silent } from './fixtures/harness.js'
import { HoldFake } from './fixtures/hold-runtime.js'
import { commitTriggers, intakeDesk, until, type IntakeDesk } from './fixtures/intake-host.js'

/*
 * A Seat's question.
 *
 * On a run a person started, nothing times it: the Seat waits for their
 * answer. On a run a trigger started, nobody is here, so the question waits
 * only as long as this machine says; then its run stops for a person and its
 * turn ends. A person who answers it after that, on the room's own question
 * card, has still answered it — the Seat is handed the answer in a turn of its
 * own and carries on, and the run goes with it. The Goal's activity, which the
 * header reads, reads the same as its board all the way through.
 */

/** The question wait's timers, fired when the test says rather than when the machine's wait runs out. */
const manualTimers = (): QuestionTimers & { readonly live: Map<number, { fire: () => void; ms: number }>; fireAll(): void } => {
  const live = new Map<number, { fire: () => void; ms: number }>()
  let next = 0
  return {
    live,
    setTimer: (fire, ms) => { next += 1; live.set(next, { fire, ms }); return next },
    clearTimer: (timer) => { live.delete(timer as number) },
    fireAll() {
      const due = [...live.values()]
      live.clear()
      for (const one of due) one.fire()
    },
  }
}

const OPTIONS = [{ id: 'opt-main', label: 'main' }, { id: 'opt-next', label: 'next' }] as const
const ANSWER: ApprovalDecision = { type: 'answers', answers: { q: ['opt-main'] } }

// ---------------------------------------------------------------- a person's run

const FLOW = `version: 2
name: "Ask, then fix"
description: "One fixer, who may ask a question first."
inputs:
  task:
    label: "Task"
roles:
  fixer:
    kind: agent
    uses: [implementer]
    grant: edit
    independentOf: []
seed: { role: fixer, title: "{{task}}" }
rules: []
messaging: board-only
`

test('on a run a person started, a Seat’s question has no deadline: it waits for the answer, which goes into its own turn', E2E, async (t) => {
  const timers = manualTimers()
  const d = await desk(t, undefined, { questionTimers: timers })
  const run = await start(d, FLOW, TASK)
  const [card] = await claimed(d, run.goal, 'fixer', 1)
  const session = d.runtimes.find((one) => one.info.id === card!.claim!.runtime)!.sessions.get(card!.claim!.sessionId)!
  const answered = session.askQuestion('qu-live' as never, 'Which base branch?', OPTIONS)
  await whenChanged(d, () => d.host.registry.hasApproval(card!.claim!.runtime as never, card!.claim!.sessionId as never, 'qu-live' as never) ? true : null, 'the question on the desk')
  assert.equal(timers.live.size, 0, 'no wait is set on a question a person is here to answer')
  await d.host.call('approval/respond', {
    runtime: card!.claim!.runtime as never, sessionId: card!.claim!.sessionId as never, approvalId: 'qu-live' as never, decision: ANSWER,
  })
  assert.deepEqual(await answered, ANSWER, 'the agent’s own question is answered, in its own turn')
  const now = await execution(d, run.id)
  assert.equal(now.state, 'running')
  assert.equal(now.operations.some((one) => one.key.includes(':answer:')), false, 'no answer is handed over in a turn of its own')
})

test('a Seat’s question on a run that sets no wait closes with its turn when a person presses Stop', E2E, async (t) => {
  const d = await desk(t, undefined, { questionTimers: manualTimers() })
  const run = await start(d, FLOW, TASK)
  const [card] = await claimed(d, run.goal, 'fixer', 1)
  const at = { runtime: card!.claim!.runtime as never, sessionId: card!.claim!.sessionId as never }
  const session = d.runtimes.find((one) => one.info.id === card!.claim!.runtime)!.sessions.get(card!.claim!.sessionId)!
  const answered = session.askQuestion('qu-stopped' as never, 'Which base branch?', OPTIONS)
  await whenChanged(d, () => d.host.registry.hasApproval(at.runtime, at.sessionId, 'qu-stopped' as never) ? true : null, 'the question on the desk')
  await d.host.call('turn/interrupt', at)
  assert.equal(d.host.registry.hasApproval(at.runtime, at.sessionId, 'qu-stopped' as never), false, 'no run would hear an answer')
  assert.deepEqual(await answered, { type: 'cancel' }, 'the agent is told nobody answered')
})

test('only a proven live flow board tool is answered automatically; spoofed and released requests reach the person', E2E, async (t) => {
  assert.ok(FLOW_BOARD_TOOL_NAMES.includes('claim_next'))
  const d = await desk(t)
  const run = await start(d, FLOW, TASK)
  const [card] = await claimed(d, run.goal, 'fixer', 1)
  const runtime = d.runtimes.find((one) => one.info.id === card!.claim!.runtime)!
  const session = runtime.sessions.get(card!.claim!.sessionId)!
  assert.equal(d.host.flowsPlane.governs(runtime.info.id, session.id), true, 'the open legacy seat governs')
  const notifications: WireNotification[] = []
  const unsubscribe = d.host.addBroadcaster((notification) => notifications.push(notification))
  t.after(unsubscribe)
  const board = session.askPermission('flow-board-tool' as never, 'Mcp', {
    server: 'harnessdesk', tool: 'mcp__harnessdesk__claim_next',
  })
  const boardAnswer = await Promise.race([
    board,
    new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('flow board tool approval did not resolve')), 5_000)),
  ])
  assert.deepEqual(boardAnswer, { type: 'option', optionId: 'allow-once' })
  assert.equal(d.host.registry.hasApproval(runtime.info.id, session.id, 'flow-board-tool' as never), false,
    'the flow tool permission never waits in the person approval queue')
  const auditAfterSuccess = await d.host.call('audit/query', {}) as readonly { kind: string; rule?: string }[]
  assert.equal(auditAfterSuccess.filter((entry) => entry.kind === 'approval/autoDecided' && entry.rule === 'flow board tool').length, 1,
    'a successful response is audited')
  assert.equal(notifications.some((notification) =>
    notification.method === 'event' && notification.params.event.type === 'notice' && notification.params.event.sessionId === session.id,
  ), false, 'the auto-decision produces no per-call notice')

  const respond = session.respondToApproval.bind(session)
  session.respondToApproval = async () => { throw new Error('scripted response failure') }
  const failedResponse = session.askPermission('flow-board-response-failed' as never, 'Mcp', {
    server: 'harnessdesk', tool: 'mcp__harnessdesk__claim_next',
  })
  await whenChanged(d, () => d.host.registry.hasApproval(runtime.info.id, session.id, 'flow-board-response-failed' as never) ? true : null,
    'a failed bridge response falls back to the person')
  session.respondToApproval = respond
  const auditAfterFailure = await d.host.call('audit/query', {}) as readonly { kind: string; rule?: string }[]
  assert.equal(auditAfterFailure.filter((entry) => entry.kind === 'approval/autoDecided' && entry.rule === 'flow board tool').length, 1,
    'the failed response records no auto-decision')
  await d.host.call('approval/respond', {
    runtime: runtime.info.id, sessionId: session.id, approvalId: 'flow-board-response-failed' as never,
    decision: { type: 'option', optionId: 'allow-once' },
  })
  assert.deepEqual(await failedResponse, { type: 'option', optionId: 'allow-once' })

  const spoofed = session.askPermission('flow-board-title-only' as never, 'mcp__harnessdesk__claim_next')
  await whenChanged(d, () => d.host.registry.hasApproval(runtime.info.id, session.id, 'flow-board-title-only' as never) ? true : null,
    'a matching title without bridge provenance reaches the person')
  await d.host.call('approval/respond', {
    runtime: runtime.info.id, sessionId: session.id, approvalId: 'flow-board-title-only' as never,
    decision: { type: 'option', optionId: 'allow-once' },
  })
  assert.deepEqual(await spoofed, { type: 'option', optionId: 'allow-once' })
  const reArm = d.host.flowsPlane.reArm.bind(d.host.flowsPlane)
  d.host.flowsPlane.reArm = async () => {}
  t.after(() => { d.host.flowsPlane.reArm = reArm })
  session.finish()

  const goal = await d.host.call('goal/read', { goal: run.goal }) as GoalView
  const seat = goal.members.find((one) => one.session.sessionId === session.id)!
  await d.host.call('goal/release', { goal: run.goal as never, seat: seat.id })
  assert.equal(d.host.flowsPlane.governs(runtime.info.id, session.id), false, 'the closed legacy seat no longer governs')
  const released = session.askPermission('flow-board-after-release' as never, 'Mcp', {
    server: 'harnessdesk', tool: 'mcp__harnessdesk__claim_next',
  })
  await whenChanged(d, () => d.host.registry.hasApproval(runtime.info.id, session.id, 'flow-board-after-release' as never) ? true : null,
    'a released seat no longer governs its board tool request')
  await d.host.call('approval/respond', {
    runtime: runtime.info.id, sessionId: session.id, approvalId: 'flow-board-after-release' as never,
    decision: { type: 'option', optionId: 'allow-once' },
  })
  assert.deepEqual(await released, { type: 'option', optionId: 'allow-once' })

  for (const [id, summary] of [
    ['flow-other-server', 'mcp__other__claim_next'],
    ['flow-outside-write', 'Write /elsewhere/outside.txt'],
  ] as const) {
    const pending = session.askPermission(id as never, summary)
    await whenChanged(d, () => d.host.registry.hasApproval(runtime.info.id, session.id, id as never) ? true : null,
      `${summary} reaches the person approval queue`)
    const before = session.decisions.length
    await d.host.call('approval/respond', {
      runtime: runtime.info.id, sessionId: session.id, approvalId: id as never,
      decision: { type: 'option', optionId: 'allow-once' },
    })
    assert.equal(session.decisions.length, before + 1, 'the request takes the explicit person answer')
    assert.deepEqual(await pending, { type: 'option', optionId: 'allow-once' })
  }
})

// ---------------------------------------------------------------- a trigger's run

const TRIAGE = `- id: triage
  on: issue
  events: [labelled]
  label: ready
  opens: { flow: review-pr }
`

interface Asking {
  readonly d: IntakeDesk
  readonly timers: ReturnType<typeof manualTimers>
  readonly run: FlowExecution
  readonly card: { readonly id: number; readonly session: string }
  readonly session: FakeSession
  /** Every message the Seat was sent, in order. */
  readonly sent: string[]
  readonly sendOptions: Parameters<AgentSession['send']>[1][]
  /** Every denial the Team was told of, by conversation. */
  readonly denials: string[]
}

const claimedCards = async (d: IntakeDesk, goal: string): Promise<readonly { id: number; session: string }[]> => {
  const view = await d.host.call('goal/read', { goal }) as GoalView
  return view.board.intents.filter((one: Intent) => one.state === 'claimed' && one.claim).map((one) => ({ id: one.id, session: one.claim!.sessionId }))
}

/** A trigger's run whose one Seat asked a question nobody answered in time: its run stopped, its turn interrupted. */
const stoppedOnAQuestion = async (
  t: { after(fn: () => Promise<void>): void },
  holdStopping?: (host: IntakeDesk['host']) => {
    readonly stopped: Promise<void>
    readonly answering: Promise<void>
    releaseStop(): void
    releaseAnswer(): void
  },
  declinable = false,
  typed = false,
): Promise<Asking & { readonly stoppingHold?: ReturnType<NonNullable<typeof holdStopping>>; readonly initialQuestion?: PhoneQuestionCard }> => {
  const timers = manualTimers()
  const repo = await makeRepo('hd-flow-question-')
  await commitTriggers(repo, TRIAGE)
  const d = await intakeDesk({ repo, questionTimers: timers })
  t.after(() => d.stop())
  const sent: string[] = []
  const sendOptions: Parameters<AgentSession['send']>[1][] = []
  d.runtime.onSend = (_session, text, opts) => { sent.push(text); sendOptions.push(opts) }
  const denials: string[] = []
  const team = d.host.teamPlane
  const noted = team.noteDenial.bind(team)
  team.noteDenial = (runtime, sessionId) => { denials.push(sessionId); noted(runtime, sessionId) }
  const root = repo.dir
  const preview = await d.host.call('trigger/preview', { root, id: 'triage' })
  await d.host.call('trigger/arm', { root, id: 'triage', token: preview.token! })
  const at = d.clocks.wall + 1000
  d.forge.issues.push({ number: 21, state: 'open', created: at, updated: at, events: [{ id: 21, event: 'labeled', created: at, label: 'ready' }], comments: [] })
  d.clocks.advance(60_000)
  await d.host.intakePlane.tick()
  const goal = await until(async () => {
    const found = (await d.host.call('goal/list', {}) as readonly GoalView[]).filter((view) => view.goal.origin.kind === 'trigger')
    return found.length === 1 ? found[0]!.goal.id : null
  }, 'the trigger Goal')
  const running = (): readonly string[] => d.host.registry.all().filter((record) => record.running.size > 0).map((record) => String(record.session.id))
  const [card] = await until(async () => { const cards = await claimedCards(d, goal); return cards.length === 1 && running().length === 1 ? cards : null }, 'its Seat at work')
  const history = await d.host.call('trigger/history', { root, id: 'triage' }) as TriggerHistoryPage
  const runId = history.items.find((one) => one.goal === goal && one.run)!.run!
  const session = d.runtime.sessions.get(card!.session)!
  void session.askQuestion('qu-base' as never, 'Which base branch should the fix go on?', OPTIONS, declinable, typed)
  const [timer] = await until(() => (timers.live.size === 1 ? [...timers.live.values()] : null), 'the question’s wait set')
  assert.equal(timer!.ms, 5 * 60_000, 'this machine’s default wait: five minutes')
  const initialQuestion = declinable ? (await d.host.call('workspace/thread/read', {
    id: `${d.runtime.info.id}:${card!.session}`, questionOptions: true,
  })).questions?.[0] : undefined
  const stoppingHold = holdStopping?.(d.host)
  timers.fireAll()
  const stalled = await until(async () => {
    const now = await d.host.call('flow/execution', { run: runId }) as FlowExecution
    return now.state === 'stalled' ? now : null
  }, 'the run stopped for the unanswered question')
  assert.match(stalled.reason ?? '', /asked a question nobody can answer/)
  await stoppingHold?.stopped
  assert.equal(session.busy, Boolean(stoppingHold), 'the Seat’s turn stays live only while the test holds the stop')
  return { d, timers, run: stalled, card: card!, session, sent, sendOptions, denials, ...(initialQuestion ? { initialQuestion } : {}), ...(stoppingHold ? { stoppingHold } : {}) }
}

const hasQuestion = (a: Asking): boolean =>
  a.d.host.registry.hasApproval(a.d.runtime.info.id, a.card.session as never, 'qu-base' as never)

const answerIt = (a: Asking, decision: ApprovalDecision = ANSWER): Promise<unknown> =>
  a.d.host.call('approval/respond', { runtime: a.d.runtime.info.id, sessionId: a.card.session as never, approvalId: 'qu-base' as never, decision })

const runOf = async (a: Asking): Promise<FlowExecution> => await a.d.host.call('flow/execution', { run: a.run.id }) as FlowExecution
const goalOf = async (a: Asking): Promise<GoalView> => await a.d.host.call('goal/read', { goal: a.run.goal }) as GoalView

const resolutions = (pushed: readonly WireNotification[]): unknown[] => pushed.flatMap((one) => {
  if (one.method !== 'event') return []
  const event = (one.params as { event: { type: string; approvalId?: string; resolution?: unknown } }).event
  return event.type === 'approval/resolved' && event.approvalId === 'qu-base' ? [event.resolution] : []
})

for (const owner of ['runtime', 'session'] as const) {
  test(`settling a stopped question preserves another ${owner}'s resolution with the same id`, E2E, async (t) => {
    const a = await stoppedOnAQuestion(t)
    const other = owner === 'runtime' ? new HoldFake('other') : a.d.runtime
    if (owner === 'runtime') a.d.host.register(other)
    const live = await other.createSession({ cwd: a.d.repo.dir })
    const session = other.sessions.get(live.id)!
    if (owner === 'runtime') assert.equal(session.id, a.session.id)
    else assert.notEqual(session.id, a.session.id)
    const otherAnswer = session.askQuestion('qu-base' as never, 'Which base?', OPTIONS)
    const respond = a.session.respondToApproval.bind(a.session)
    t.mock.method(a.session, 'respondToApproval', async (...args: Parameters<AgentSession['respondToApproval']>) => {
      await session.respondToApproval('qu-base' as never, { type: 'cancel' })
      await respond(...args)
    })

    const before = a.d.pushed.length
    await answerIt(a)
    assert.deepEqual(await otherAnswer, { type: 'cancel' })
    assert.deepEqual(resolutions(a.d.pushed.slice(before)), [
      { outcome: 'decided', decision: { type: 'cancel' } },
      { outcome: 'decided', decision: ANSWER },
    ], 'only the stopped question carries the delivered answer')
    assert.deepEqual(a.denials, [String(session.id)], 'only the other conversation records a cancellation')
    assert.equal(hasQuestion(a), false)
    assert.equal((await runOf(a)).state, 'running')
  })
}

test('an answered question resumes the trigger’s Seat that asked it, and the run goes on to its end', E2E, async (t) => {
  const a = await stoppedOnAQuestion(t)
  assert.ok(hasQuestion(a), 'the question is still on the desk for a person to answer')
  assert.deepEqual(a.sendOptions[0], { recordAs: 'notice', noticeKind: 'agentBrief' }, 'the standing brief is explicitly marked')
  const before = a.sent.length

  await answerIt(a)

  // Durable before the answer is acknowledged: the run is running again by the time the call returns.
  const resumed = await runOf(a)
  assert.equal(resumed.state, 'running', `the run goes on: ${resumed.reason}`)
  assert.equal(resumed.reason, null)
  assert.ok(resumed.operations.some((one) => one.kind === 'turn' && one.card === a.card.id && one.key.includes(':answer:') && one.state === 'finished'),
    'the answer’s hand-over is journaled')
  assert.equal(a.session.busy, true, 'the Seat is back inside a turn')
  assert.equal(a.sent.length, before + 1, 'one turn, carrying the answer')
  const handed = a.sent.at(-1)!
  assert.match(handed, /Which base branch should the fix go on\?/)
  assert.match(handed, /Their answer: main/)
  assert.deepEqual(a.sendOptions.at(-1), { recordAs: 'notice' }, 'a delivered answer stays an ordinary notice')
  assert.doesNotMatch(handed, /\bnext\b/, 'the answer the person chose, not the other option')
  assert.match(handed, new RegExp(`Card #${a.card.id} on this Goal is yours`), 'and its own card, again')
  assert.equal(hasQuestion(a), false, 'the question is withdrawn once it is answered')
  assert.deepEqual(a.session.decisions, [{ type: 'cancel' }], 'the stopped turn’s outstanding request is closed, never answered in it')
  // Answered, not refused: every window reads it so, and nothing holds the Seat's mail in the turn that carries the answer.
  assert.deepEqual(resolutions(a.d.pushed), [{ outcome: 'decided', decision: ANSWER }])
  assert.deepEqual(a.denials, [], 'closing the stopped request is not a denial')

  // The same answer again — a second press — is the same answer, delivered once.
  await answerIt(a)
  assert.equal(a.sent.length, before + 1, 'not handed over twice')

  // The Seat finishes its card; the run reaches its end.
  const said = await a.d.host.teamPlane.complete(a.card.id, { outcome: 'approve' }, { runtime: a.d.runtime.info.id, sessionId: a.card.session })
  assert.doesNotMatch(said, /^Refused/, said)
  a.session.finish()
  await until(async () => ((await runOf(a)).state === 'settled' ? true : null), 'the run at its end')
})

test('only the standing Agent brief is marked; a later Flow assignment stays an ordinary notice', E2E, async (t) => {
  const d = await desk(t)
  const sent: { text: string; opts: Parameters<AgentSession['send']>[1] }[] = []
  d.runtimes[0]!.onSend = (session, text, opts) => {
    sent.push({ text, opts })
    if (sent.length === 1) session.finish()
  }
  const run = await start(d, FLOW, TASK)
  await claimed(d, run.goal, 'fixer', 1)
  await whenChanged(d, () => sent.length >= 2 ? true : null, 'the card order after the brief finished')
  assert.deepEqual(sent[0]!.opts, { recordAs: 'notice', noticeKind: 'agentBrief' }, 'the standing brief is explicitly marked')
  assert.match(sent[1]!.text, /Card #/)
  assert.deepEqual(sent[1]!.opts, { recordAs: 'notice' }, 'the later card order is an ordinary notice')
})

test('an answer before the scheduled interrupt lands keeps the live turn running', E2E, async (t) => {
  const a = await stoppedOnAQuestion(t, (host) => {
    const flows = host.flowsPlane
    const stop = flows.stopForQuestion.bind(flows)
    const answer = flows.answeredInTurn.bind(flows)
    let stopped!: () => void
    let answering!: () => void
    let releaseStop!: () => void
    let releaseAnswer!: () => void
    const stoppedSignal = new Promise<void>((resolve) => { stopped = resolve })
    const answeringSignal = new Promise<void>((resolve) => { answering = resolve })
    const stopGate = new Promise<void>((resolve) => { releaseStop = resolve })
    const answerGate = new Promise<void>((resolve) => { releaseAnswer = resolve })
    flows.stopForQuestion = async (...args: Parameters<typeof stop>) => {
      const result = await stop(...args)
      stopped()
      await stopGate
      return result
    }
    flows.answeredInTurn = async (...args: Parameters<typeof answer>) => {
      answering()
      await answerGate
      await answer(...args)
    }
    return { stopped: stoppedSignal, answering: answeringSignal, releaseStop: () => releaseStop(), releaseAnswer: () => releaseAnswer() }
  })

  assert.equal(a.session.busy, true, 'the run has stopped, but the scheduled interrupt has not landed')
  const answering = answerIt(a)
  await a.stoppingHold!.answering
  a.stoppingHold!.releaseStop()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(a.session.busy, true, 'an interrupt scheduled before the answer cannot end its live turn')
  a.stoppingHold!.releaseAnswer()
  await answering
  assert.equal((await runOf(a)).state, 'running', 'the answer resumes the run before an interrupt can land')
})

test('while a run is stopped on its Seat’s question, the Goal reads Needs you; once answered, it reads working', E2E, async (t) => {
  const a = await stoppedOnAQuestion(t)
  assert.equal((await goalOf(a)).activity, 'needs-you', 'the Goal, as the header reads it, needs its person')
  await answerIt(a)
  const answered = await goalOf(a)
  assert.equal(answered.activity, 'working', 'the Goal no longer needs its person once the question is answered')
  assert.equal(answered.board.intents.find((one) => one.id === a.card.id)?.state, 'claimed', 'and the card is still its Seat’s')
})

test('an answer is refused, the question kept and the run left stopped, while the Seat is inside a turn', E2E, async (t) => {
  const a = await stoppedOnAQuestion(t)
  await a.session.send([{ type: 'text', text: 'Still here?' }])
  await assert.rejects(answerIt(a), /inside a turn now/)
  assert.ok(hasQuestion(a), 'the question is kept, to be answered once that turn ends')
  const run = await runOf(a)
  assert.equal(run.state, 'stalled', 'the run stays stopped for its person')
  assert.match(run.reason ?? '', /asked a question nobody can answer/)
  // Once that turn ends, the same answer is heard.
  a.session.finish()
  await answerIt(a)
  assert.equal((await runOf(a)).state, 'running')
  assert.match(a.sent.at(-1)!, /Their answer: main/)
})

test('an answer is refused, the question kept, when the Seat that asked it has been released', E2E, async (t) => {
  const a = await stoppedOnAQuestion(t)
  const seat = (await goalOf(a)).members.find((one) => one.session.sessionId === a.card.session)!
  await a.d.host.call('goal/release', { goal: a.run.goal as never, seat: seat.id })
  await assert.rejects(answerIt(a), /closed, so it cannot be handed your answer/)
  assert.ok(hasQuestion(a), 'the question is kept')
  assert.equal((await runOf(a)).state, 'stalled', 'the run stays stopped for its person')
})

test('an answer no run is waiting for any more is refused, never sent into the turn that is over', E2E, async (t) => {
  const a = await stoppedOnAQuestion(t)
  const before = a.sent.length
  await a.d.host.flowsPlane.stopRun(a.run.id)
  assert.equal((await runOf(a)).state, 'stopped')
  assert.deepEqual(a.session.decisions, [{ type: 'cancel' }], 'Stop closes the agent’s own request')
  await assert.rejects(answerIt(a), /^Error: No approval is pending with id qu-base$/)
  assert.deepEqual(a.session.decisions, [{ type: 'cancel' }], 'the stale answer never reaches the agent’s own request')
  // Stop has already dismissed it; a stale dismissal cannot reach the agent either.
  await assert.rejects(answerIt(a, { type: 'cancel' }), /^Error: No approval is pending with id qu-base$/)
  assert.equal(hasQuestion(a), false)
  assert.equal(a.sent.length, before, 'no new turn carries the stale answer')
  assert.equal((await runOf(a)).state, 'stopped', 'the stale answer cannot resume the Run')
})

test('a question abandoned by Stop cannot be answered even when its runtime could not cancel the request', E2E, async (t) => {
  const a = await stoppedOnAQuestion(t)
  const before = a.sent.length
  const respond = a.session.respondToApproval.bind(a.session)
  a.session.respondToApproval = async () => { throw new Error('Scripted cancellation failure') }
  try {
    await a.d.host.flowsPlane.stopRun(a.run.id)
  } finally {
    a.session.respondToApproval = respond
  }
  assert.equal((await runOf(a)).state, 'stopped')
  assert.equal(hasQuestion(a), false, 'Stop settles the host’s question even when cancellation fails')
  assert.deepEqual(resolutions(a.d.pushed), [{ outcome: 'abandoned', reason: 'Run stopped' }])
  await assert.rejects(answerIt(a), /^Error: No approval is pending with id qu-base$/)
  await assert.rejects(answerIt(a, { type: 'cancel' }), /^Error: No approval is pending with id qu-base$/)
  assert.deepEqual(a.session.decisions, [], 'neither an answer nor a dismissal reaches the retained runtime request')
  assert.equal(a.sent.length, before, 'no new turn carries the stale answer')
  assert.equal((await runOf(a)).state, 'stopped', 'the stale answer cannot resume the Run')
})

test('this machine’s wait is the one set: until a person is back sets no deadline at all', E2E, async (t) => {
  const timers = manualTimers()
  const repo = await makeRepo('hd-flow-question-wait-')
  await commitTriggers(repo, TRIAGE)
  const d = await intakeDesk({ repo, questionTimers: timers })
  t.after(() => d.stop())
  await d.host.call('app/state/set', { patch: { unattendedQuestionWait: 'back' } })
  const root = repo.dir
  const preview = await d.host.call('trigger/preview', { root, id: 'triage' })
  await d.host.call('trigger/arm', { root, id: 'triage', token: preview.token! })
  const at = d.clocks.wall + 1000
  d.forge.issues.push({ number: 22, state: 'open', created: at, updated: at, events: [{ id: 22, event: 'labeled', created: at, label: 'ready' }], comments: [] })
  d.clocks.advance(60_000)
  await d.host.intakePlane.tick()
  const session = await until(() => d.host.registry.all().find((record) => record.running.size > 0), 'its Seat at work')
  const fake = d.runtime.sessions.get(String(session.session.id))!
  void fake.askQuestion('qu-wait' as never, 'Which base branch?', OPTIONS)
  await until(() => (d.host.registry.hasApproval(d.runtime.info.id, session.session.id, 'qu-wait' as never) ? true : null), 'the question on the desk')
  assert.equal(timers.live.size, 0, 'no deadline: the question waits for a person')
})

// ---------------------------------------------------------------- the engine

const ONE_STAGE = `
version: 2
name: One fixer
roles:
  fixer: { kind: agent, uses: fixer }
seed: { role: fixer, title: Fix it }
rules: []
`

/** A trigger's run in the engine rig, stopped on its Seat's question. */
const engineStopped = async (t: Parameters<typeof goalRig>[0]) => {
  const rig = await goalRig(t)
  const run = await rig.startTriggered(ONE_STAGE, [agent('fixer', ['done'])])
  await rig.flows.resumeTriggered(run.id)
  await rig.flows.flush()
  const seat = [...rig.seats.values()].find((one) => one.board === run.goal)!
  const { runtime, sessionId } = seat.session
  assert.equal(await rig.flows.stopForQuestion(runtime, sessionId, QUESTION_STOP), true)
  assert.equal(rig.flows.executionsFor(run.goal)[0]!.state, 'stalled')
  const settled: string[] = []
  const settle = async (): Promise<void> => { settled.push('settled'); rig.events.push('settle') }
  const words = { question: 'Which base branch?', answer: 'main' }
  return { rig, run, seat, runtime, sessionId, settled, settle, words }
}

const continueRun = (e: Awaited<ReturnType<typeof engineStopped>>) => e.rig.flows.startGoal({
  root: '/repo', sentence: 'Fresh work', source: ONE_STAGE, sourcePath: null,
  compiled: e.rig.compile(ONE_STAGE, [agent('fixer', ['done'])]),
  authorization: { sourceDigest: 'source', commandDigest: 'commands', approvedAt: 1 }, continues: e.run.id,
})

test('a continued predecessor refuses late question delivery and ignores an in-turn answer', async t => {
  const e = await engineStopped(t)
  const next = await continueRun(e)
  const before = e.rig.events.length
  await assert.rejects(e.rig.flows.answerQuestion(e.runtime, e.sessionId, e.words, e.settle), /newer Run/)
  await e.rig.flows.answeredInTurn(e.runtime, e.sessionId)
  assert.equal(e.rig.flows.executionOf(e.run.id)!.state, 'stalled')
  assert.equal(e.rig.flows.executionOf(next.id)!.state, 'running')
  assert.deepEqual(e.settled, [])
  assert.equal(e.rig.events.length, before, 'no old Seat is reopened or handed work')
  await e.rig.restart()
  await e.rig.flows.resume()
  assert.equal(e.rig.flows.executionOf(e.run.id)!.state, 'stalled')
})

test('three Runs cannot fork a question-stalled successor and deliver its late answer', async t => {
  const e = await engineStopped(t)
  const second = await continueRun(e)
  const seat = [...e.rig.seats.values()].find(one => one.board === second.goal && one.id !== e.seat.id)!
  assert.ok(seat)
  assert.equal(await e.rig.flows.stopForQuestion(seat.session.runtime, seat.session.sessionId, QUESTION_STOP), true)
  const before = e.rig.events.length
  await assert.rejects(continueRun(e), /newer Run/)
  assert.equal(e.rig.events.length, before)
  const third = await continueRun({ ...e, run: second })
  await assert.rejects(e.rig.flows.answerQuestion(seat.session.runtime, seat.session.sessionId, e.words, e.settle), /newer Run/)
  await e.rig.flows.answeredInTurn(seat.session.runtime, seat.session.sessionId)
  assert.equal(e.rig.flows.executionOf(second.id)!.state, 'stalled')
  assert.deepEqual(e.rig.flows.liveExecutionsFor(e.run.goal).map(run => run.id), [third.id])
  assert.deepEqual(e.settled, [])
})

test('a continued predecessor retains its kept answer but cannot continue it', async t => {
  const e = await engineStopped(t)
  e.rig.failOrderTimes = 2
  await assert.rejects(e.rig.flows.answerQuestion(e.runtime, e.sessionId, e.words, e.settle), /kept on the run/)
  await continueRun(e)
  const before = e.rig.events.length
  const projected = e.rig.flows.executionOf(e.run.id)!
  assert.equal(projected.keptAnswer?.answer, e.words.answer)
  assert.equal(projected.keptAnswer?.canContinue, false)
  assert.match(projected.keptAnswer?.refusal ?? '', /newer Run/)
  await assert.rejects(e.rig.flows.continueAnswer(e.run.id), /newer Run/)
  assert.equal(e.rig.events.length, before)
  assert.equal(e.rig.flows.executionOf(e.run.id)!.keptAnswer?.answer, e.words.answer)
})

test('an answer queued behind a continuation checks lineage after the start is journaled', async t => {
  const e = await engineStopped(t)
  let entered!: () => void, release!: () => void
  const writing = new Promise<void>(resolve => { entered = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  const save = e.rig.files.save.bind(e.rig.files)
  e.rig.files.save = async run => {
    if (run.continues === e.run.id && run.goal === '') { entered(); await held }
    await save(run)
  }
  try {
    const starting = continueRun(e)
    await writing
    const answering = assert.rejects(e.rig.flows.answerQuestion(e.runtime, e.sessionId, e.words, e.settle), /newer Run/)
    const inTurn = e.rig.flows.answeredInTurn(e.runtime, e.sessionId)
    release()
    await Promise.all([starting, answering, inTurn])
    assert.equal(e.rig.flows.executionOf(e.run.id)!.state, 'stalled')
    assert.deepEqual(e.settled, [])
  } finally { release(); e.rig.files.save = save }
})

test('the old question is settled before the turn that carries its answer is sent, never after', async (t) => {
  const e = await engineStopped(t)
  assert.equal(await e.rig.flows.answerQuestion(e.runtime, e.sessionId, e.words, e.settle), true)
  const settleAt = e.rig.events.lastIndexOf('settle')
  const orderAt = e.rig.events.lastIndexOf(`order:${e.seat.id}`)
  assert.ok(settleAt !== -1 && settleAt < orderAt, `settled before the order: ${e.rig.events.slice(-4).join(', ')}`)
  assert.match(e.rig.orderTexts.get(String(e.seat.id))!.at(-1)!, /Their answer: main/)
  assert.equal(e.rig.flows.executionsFor(e.run.goal)[0]!.state, 'running')
})

test('one failed answer hand-over is retried immediately with one accepted answer turn', async (t) => {
  const e = await engineStopped(t)
  const prior = (e.rig.orderTexts.get(String(e.seat.id)) ?? []).filter((text) => text.includes('Their answer:')).length
  e.rig.failOrderTimes = 1
  assert.equal(await e.rig.flows.answerQuestion(e.runtime, e.sessionId, e.words, e.settle), true)
  const [run] = e.rig.flows.executionsFor(e.run.goal)
  assert.equal(run!.state, 'running')
  assert.equal(run!.keptAnswer, undefined)
  assert.equal((e.rig.orderTexts.get(String(e.seat.id)) ?? []).filter((text) => text.includes('Their answer:')).length - prior, 1)
  assert.equal(run!.operations.filter((one) => one.kind === 'turn' && one.key.includes(':answer:')).length, 2)
})

test('a twice-refused answer is kept and can be continued through the same Seat', async (t) => {
  const e = await engineStopped(t)
  e.rig.failOrderTimes = 2
  await assert.rejects(e.rig.flows.answerQuestion(e.runtime, e.sessionId, e.words, e.settle), /kept on the run/)
  let [run] = e.rig.flows.executionsFor(e.run.goal)
  assert.equal(run!.state, 'stalled')
  assert.deepEqual({ card: run!.keptAnswer?.card, seat: run!.keptAnswer?.seat, question: run!.keptAnswer?.question, answer: run!.keptAnswer?.answer },
    { card: 1, seat: String(e.seat.id), question: e.words.question, answer: e.words.answer })
  assert.match(run!.reason ?? '', /It is kept on this run\./)
  assert.equal(run!.keptAnswer?.canContinue, true)
  assert.equal(await e.rig.flows.continueAnswer(e.run.id).then((value) => value.state), 'running')
  ;[run] = e.rig.flows.executionsFor(e.run.goal)
  assert.equal(run!.keptAnswer, undefined)
  assert.match(e.rig.orderTexts.get(String(e.seat.id))!.at(-1)!, /Their answer: main/)
})

test('a kept answer survives reloading the run files', async (t) => {
  const e = await engineStopped(t)
  e.rig.failOrderTimes = 2
  await assert.rejects(e.rig.flows.answerQuestion(e.runtime, e.sessionId, e.words, e.settle))
  await e.rig.restart()
  const [run] = e.rig.flows.executionsFor(e.run.goal)
  assert.equal(run!.keptAnswer?.answer, 'main')
  assert.equal(run!.keptAnswer?.question, 'Which base branch?')
})

test('a kept answer is refused while its Seat is inside a turn and kept; once continued, a second continue finds nothing waiting', async (t) => {
  const e = await engineStopped(t)
  e.rig.failOrderTimes = 2
  await assert.rejects(e.rig.flows.answerQuestion(e.runtime, e.sessionId, e.words, e.settle), /kept on the run/)
  e.rig.busySeats.add(String(e.seat.id))
  await assert.rejects(e.rig.flows.continueAnswer(e.run.id), /The Seat for card #1 is inside a turn now\. Answer again once it ends\./)
  let [run] = e.rig.flows.executionsFor(e.run.goal)
  assert.equal(run!.state, 'stalled')
  assert.equal(run!.keptAnswer?.answer, 'main')
  e.rig.busySeats.delete(String(e.seat.id))
  assert.equal((await e.rig.flows.continueAnswer(e.run.id)).state, 'running')
  ;[run] = e.rig.flows.executionsFor(e.run.goal)
  const keys = run!.operations.map((one) => one.key)
  assert.equal(new Set(keys).size, keys.length, `every operation keeps its own key: ${keys.join(', ')}`)
  await assert.rejects(e.rig.flows.continueAnswer(e.run.id), /This run is no longer waiting on that answer\./)
})

test('a run that leaves its stop another way drops the kept answer, so no later stop offers it', async (t) => {
  const e = await engineStopped(t)
  e.rig.failOrderTimes = 2
  await assert.rejects(e.rig.flows.answerQuestion(e.runtime, e.sessionId, e.words, e.settle), /kept on the run/)
  assert.equal(e.rig.flows.executionsFor(e.run.goal)[0]!.keptAnswer?.answer, 'main')
  await e.rig.flows.stopRun(e.run.id)
  const [run] = e.rig.flows.executionsFor(e.run.goal)
  assert.equal(run!.state, 'stopped')
  assert.equal(run!.keptAnswer, undefined)
  await e.rig.restart()
  assert.equal(e.rig.flows.executionsFor(e.run.goal)[0]!.keptAnswer, undefined, 'and it is gone from the run file too')
})

test('continuing a kept answer is refused before its Seat reopens when the trigger’s gate refuses, and the answer stays kept', async (t) => {
  const e = await engineStopped(t)
  e.rig.failOrderTimes = 2
  await assert.rejects(e.rig.flows.answerQuestion(e.runtime, e.sessionId, e.words, e.settle), /kept on the run/)
  let reopened = false
  e.rig.onReseat = () => { reopened = true }
  e.rig.triggerGate = () => 'Today’s trigger spend cap was reached.'
  await assert.rejects(e.rig.flows.continueAnswer(e.run.id), /Your answer was not sent: Today’s trigger spend cap was reached\./)
  const [run] = e.rig.flows.executionsFor(e.run.goal)
  assert.equal(run!.state, 'stalled')
  assert.equal(run!.keptAnswer?.answer, 'main')
  assert.equal(reopened, false, 'no Seat is reopened for an answer its gate would refuse')
})

test('a closed Seat makes a kept answer non-continuable and preserves it on refusal', async (t) => {
  const e = await engineStopped(t)
  e.rig.failOrderTimes = 2
  await assert.rejects(e.rig.flows.answerQuestion(e.runtime, e.sessionId, e.words, e.settle))
  Object.assign(e.seat, { closed: Date.now() })
  const message = 'The Seat for card #1 is closed, so it cannot be handed your answer. Start a new run to pick up the work.'
  const [projected] = e.rig.flows.executionsFor(e.run.goal)
  assert.equal(projected!.keptAnswer?.canContinue, false)
  assert.equal(projected!.keptAnswer?.refusal, message)
  await assert.rejects(e.rig.flows.continueAnswer(e.run.id), (error: Error) => error.message === message)
  assert.equal(e.rig.flows.executionsFor(e.run.goal)[0]!.keptAnswer?.answer, 'main')
})

test('an answer re-checks a trigger’s consent and spend right before the hand-back, not only before reopening its Seat (#939)', async (t) => {
  for (const [gate, stays] of [
    [{ reason: 'The desk is paused.', transient: true as const }, /asked a question nobody can answer/],
    ['Today’s trigger spend cap was reached while its Seat was being reopened.', /^Today’s trigger spend cap was reached/],
  ] as const) {
    const e = await engineStopped(t)
    const orders = e.rig.orderTexts.get(String(e.seat.id))?.length ?? 0
    // Spend was fine when the answer arrived; it runs out only while the Seat is being reopened.
    e.rig.onReseat = () => { e.rig.triggerGate = () => gate }
    await assert.rejects(e.rig.flows.answerQuestion(e.runtime, e.sessionId, e.words, e.settle), /Your answer was not sent/)
    const [run] = e.rig.flows.executionsFor(e.run.goal)
    assert.equal(run!.state, 'stalled')
    assert.match(run!.reason ?? '', stays)
    assert.deepEqual(e.settled, [], 'the question is not closed: a refused answer keeps it')
    assert.equal(e.rig.orderTexts.get(String(e.seat.id))?.length ?? 0, orders, 'never handed back on spend that went stale while its Seat reopened')
  }
})

test('the question answered in its own turn after all puts the run it stopped back to running', async (t) => {
  const e = await engineStopped(t)
  await e.rig.flows.answeredInTurn(e.runtime, e.sessionId)
  const [run] = e.rig.flows.executionsFor(e.run.goal)
  assert.equal(run!.state, 'running')
  assert.equal(run!.reason, null)
})

test('a manually started unattended run times out its question and delivers a late answer through the trigger path', E2E, async t => {
  const timers = manualTimers()
  const d = await desk(t, undefined, { questionTimers: timers })
  const { HoldFake } = await import('./fixtures/hold-runtime.js')
  const holding = new HoldFake('held')
  d.host.register(holding)
  await holding.start()
  const seats = { fixer: [{ runtime: 'held' }] }
  const preview = await d.host.call('flow/preview', { root: d.root, source: FLOW, vars: TASK, seats, attended: false })
  assert.ok(preview.token, JSON.stringify(preview.problems))
  const run = await d.host.call('flow/start-goal', { root: d.root, source: FLOW, vars: TASK, seats, attended: false, token: preview.token!, sentence: 'Unattended proof' })
  d.runs.push(run.id)
  const [card] = await claimed(d, run.goal, 'fixer', 1)
  assert.equal(card!.claim!.runtime, 'held', 'the override seats the card')
  const runtime = holding
  const session = runtime.sessions.get(card!.claim!.sessionId)!
  const sent: string[] = []
  runtime.onSend = (_session, text) => { sent.push(text) }
  void session.askQuestion('qu-manual' as never, 'Which base branch?', OPTIONS)
  await whenChanged(d, () => d.host.registry.hasApproval(runtime.info.id, session.id, 'qu-manual' as never) ? true : null, 'the unattended question')
  assert.equal(timers.live.size, 1, 'the same deadline as a trigger is installed')
  assert.equal([...timers.live.values()][0]!.ms, 5 * 60_000)
  timers.fireAll()
  await whenChanged(d, () => d.host.flowsPlane.executionOf(run.id)?.state === 'stalled' && !session.busy ? true : null, 'the unattended run stopped and interrupted its turn')
  assert.match(d.host.flowsPlane.executionOf(run.id)!.reason!, /asked a question nobody can answer/)
  await d.host.call('approval/respond', { runtime: runtime.info.id, sessionId: session.id, approvalId: 'qu-manual' as never, decision: ANSWER })
  assert.equal(d.host.flowsPlane.executionOf(run.id)!.state, 'running')
  assert.equal(d.host.registry.hasApproval(runtime.info.id, session.id, 'qu-manual' as never), false)
  assert.ok(sent.some(text => text.includes('main')), 'a fresh turn carries the late answer')
})


test('a built-in Guardrails question on an unattended Run seat has a five-minute deadline', E2E, async t => {
  const d = await desk(t)
  const holding = new HoldFake('held')
  d.host.register(holding)
  await holding.start()
  const params = { root: d.root, source: FLOW, vars: TASK, seats: { fixer: [{ runtime: 'held' }] }, attended: false }
  const preview = await d.host.call('flow/preview', params)
  assert.ok(preview.token, JSON.stringify(preview.problems))
  const run = await d.host.call('flow/start-goal', { ...params, token: preview.token, sentence: 'Check a build unattended' })
  d.runs.push(run.id)
  const [card] = await claimed(d, run.goal, 'fixer', 1)
  const scope = { runtime: runtimeId(card!.claim!.runtime), sessionId: sessionId(card!.claim!.sessionId), workspaceRoot: d.root }
  const kernel = new ExtensionKernel({ logger: silent })
  await kernel.load({
    manifest: { id: 'guardrails', name: 'Guardrails' },
    plugin: { name: 'guardrails', inject: ['tools', 'hooks'], apply(ctx: HarnessContext) {
      ctx.tools.register({ name: 'check_build', description: 'Check the build', inputSchema: {}, execute: () => 'checked' })
      ctx.hooks.register({ event: 'preToolUse', match: ['check_build'], handle: () => ({ decision: 'ask', reason: 'Check this build first.' }) })
    } },
  })
  const registry = new GatedRegistry(kernel, () => null, d.host.hookApproval)
  const tool = registry.list('tool', scope).find(one => one.name === 'check_build')!
  const before = Date.now()
  const pending = registry.invokeTool(tool.id, {}, scope)
  const approval = await Promise.race([
    whenChanged(d, () => {
      const approvals = d.host.registry.get(scope.runtime, scope.sessionId)?.approvals
      return [...(approvals?.values() ?? [])].find(one => one.type === 'permission') ?? null
    }, 'the Guardrails question'),
    pending.then(result => assert.fail(`Guardrails did not wait: ${JSON.stringify(result)}`)),
  ])
  await d.host.call('approval/respond', { runtime: scope.runtime, sessionId: scope.sessionId, approvalId: approval.id, decision: { type: 'option', optionId: 'refuse' } })
  assert.equal((await pending).ok, false)
  assert.equal(approval.type, 'permission')
  const deadline = approval.step?.deadlineAt
  assert.ok(deadline !== undefined && deadline >= before + 5 * 60_000 && deadline <= approval.requestedAt + 5 * 60_000,
    `expected a five-minute deadline, got ${deadline}`)
})

test('Stop during an answer handback refuses delivery without sending a new order', { timeout: 20_000 }, async t => {
  const e = await engineStopped(t)
  const save = e.rig.files.save.bind(e.rig.files)
  let release!: () => void, held!: () => void
  const gated = new Promise<void>(resolve => { held = resolve })
  const resume = new Promise<void>(resolve => { release = resolve })
  let intercepted = false
  e.rig.files.save = async document => {
    if (!intercepted && document.id === e.run.id && document.operations.some(one => one.key.includes(':answer:') && one.state === 'started')) {
      intercepted = true; held(); await resume
    }
    return save(document)
  }
  try {
    const before = e.rig.events.filter(one => one.startsWith('order:')).length
    const answering = e.rig.flows.answerQuestion(e.runtime, e.sessionId, e.words, e.settle)
    const rejected = assert.rejects(answering, /stopped before this turn was handed over/)
    await gated
    const stopping = e.rig.flows.stopRun(e.run.id, 'Stop before handback')
    release()
    const [, stopped] = await Promise.all([rejected, stopping])
    assert.equal(stopped.state, 'stopped')
    assert.equal(e.rig.events.filter(one => one.startsWith('order:')).length, before)
    assert.equal(stopped.keptAnswer, undefined, 'terminal Stop does not retain an answer for another turn')
  } finally { release(); e.rig.files.save = save }
})

test('a stopped question refused before settlement proves its answer was not delivered', E2E, async t => {
  const a = await stoppedOnAQuestion(t), sent = a.sent.length
  const refusal = Error('fixture gate refused before settlement')
  t.mock.method(a.d.host.flowsPlane, 'answerQuestion', async () => { throw refusal })
  await assert.rejects(answerIt(a), (error: any) => error === refusal && error.approvalNotDelivered === true)
  assert.equal(a.sent.length, sent)
  assert.equal(hasQuestion(a), true)
})

test('two devices answering a stopped question agree on one delivered answer', E2E, async t => {
  const a = await stoppedOnAQuestion(t)
  const session = `${a.d.runtime.info.id}:${a.card.session}`
  const card = (await a.d.host.call('workspace/thread/read', { id: session })).questions![0]!
  const respond = (choice: string) => a.d.host.call('workspace/question/answer', {
    session, id: card.id, answers: [{ choices: [choice] }],
  })
  const flows = a.d.host.flowsPlane, answer = flows.answerQuestion.bind(flows)
  let entered!: () => void, deliver!: () => void
  const inFlight = new Promise<void>(resolve => { entered = resolve })
  const release = new Promise<void>(resolve => { deliver = resolve })
  flows.answerQuestion = async (...args) => { entered(); await release; return answer(...args) }
  const before = a.sent.length, first = respond('0')
  await inFlight
  const duplicate = respond('0')
  try {
    await assert.rejects(respond('1'), /That question is not waiting any more\./)
    assert.deepEqual(await answerIt(a, { type: 'answers', answers: {} }), { outcome: 'expired', pending: true })
  } finally { deliver() }
  await first
  await duplicate
  await respond('0')
  await assert.rejects(respond('1'), /That question is not waiting any more\./)
  assert.equal(a.sent.length, before + 1)
  assert.deepEqual(JSON.parse(JSON.stringify(resolutions(a.d.pushed))), [{ outcome: 'decided', decision: ANSWER }])
})


test('a stopped form keeps its card ID and no longer offers Decline', E2E, async t => {
  const a = await stoppedOnAQuestion(t, undefined, true)
  const session = `${a.d.runtime.info.id}:${a.card.session}`
  const card = (await a.d.host.call('workspace/thread/read', { id: session, questionOptions: true })).questions![0]!
  assert.equal(a.initialQuestion?.canDecline, true)
  assert.equal(card.id, a.initialQuestion?.id)
  assert.equal(card.canDecline, undefined)
  await assert.rejects(a.d.host.call('workspace/question/answer', { session, id: card.id, decline: true, answers: [] }), /That question is not waiting any more/)
})

test('desktop Decline puts away a stopped form with a cancel', E2E, async t => {
  const a = await stoppedOnAQuestion(t, undefined, true)
  const before = a.sent.length
  assert.equal(await answerIt(a, { type: 'answers', answers: {} }), null)
  assert.equal(hasQuestion(a), false)
  assert.deepEqual(a.session.decisions, [{ type: 'cancel' }])
  assert.equal((await runOf(a)).state, 'stalled')
  assert.equal(a.sent.length, before)
})

test('phone and desktop agree on the same typed-only answer to a stopped question', E2E, async t => {
  const a = await stoppedOnAQuestion(t, undefined, false, true)
  const session = `${a.d.runtime.info.id}:${a.card.session}`
  const card = (await a.d.host.call('workspace/thread/read', { id: session, questionOptions: true })).questions![0]!
  const text = 'Use the release branch.'
  const before = a.sent.length
  await a.d.host.call('workspace/question/answer', { session, id: card.id, answers: [{ choices: [], text }] })
  assert.equal(await answerIt(a, { type: 'answers', answers: {}, text: { q: text } }), null)
  assert.deepEqual(await answerIt(a, { type: 'answers', answers: {}, text: { q: 'Use main.' } }), { outcome: 'expired' })
  assert.equal(a.sent.length, before + 1)
})

test('a decline reaches the form while its timed-out turn is still live', E2E, async t => {
  const a = await stoppedOnAQuestion(t, host => {
    const flows = host.flowsPlane, stop = flows.stopForQuestion.bind(flows)
    let held!: () => void, releaseStop!: () => void
    const stopped = new Promise<void>(resolve => { held = resolve })
    const release = new Promise<void>(resolve => { releaseStop = resolve })
    flows.stopForQuestion = async (...args) => {
      const result = await stop(...args)
      held()
      await release
      return result
    }
    return { stopped, releaseStop, answering: Promise.resolve(), releaseAnswer: () => {} }
  }, true)
  try {
    const session = `${a.d.runtime.info.id}:${a.card.session}`
    await a.d.host.call('workspace/question/answer', { session, id: a.initialQuestion!.id, decline: true, answers: [] })
    assert.deepEqual(a.session.decisions, [{ type: 'answers', answers: {} }])
  } finally { a.stoppingHold!.releaseStop() }
})
