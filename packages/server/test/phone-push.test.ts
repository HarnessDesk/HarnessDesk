import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { PushPlaintext, SendPushRequest } from '@harnessdesk/contract'
import { b64u, fromB64u, generatePushKey, openPushJson, randomBytes } from '@harnessdesk/crypto'
import type { Device } from '@harnessdesk/phone-link'
import { PHONE_ALERTS_SAID, phoneAlertsOf, itemId, runtimeId, sessionId, turnId, type AgentEvent, type Approval, type FlowExecution, type GoalActivity, type HarnessDeskAccountStatus, type LeadInbox, type LeadInboxItem, type WireNotification } from '@harnessdesk/protocol'
import type { PhonePushStatus, SealedPhonePush } from '../src/harnessdesk-account.js'
import { Logger } from '../src/log.js'
import { phoneApprovalId } from '../src/phone-thread.js'
import { startPhoneLink, type PhoneLinkControl, type PhoneRelayAccount } from '../src/phone-link.js'
import { phoneReach, PhonePushSender, PUSH_BODY_CHARS, PUSH_LOOK_MS, PUSH_TITLE_CHARS, pushBody, pushCollapse } from '../src/phone-push.js'
import { PhoneDone, type PhoneDoneSession } from '../src/phone-done.js'
import { sourceDigest } from '../src/flow-execution.js'
import { agent, goalRig } from './fixtures/flow-goal-rig.js'
import { until } from './fixtures/harness.js'

const device = (name: string, extra: Partial<Device> = {}): Device => ({
  id: b64u(randomBytes(16)), pub: b64u(randomBytes(32)), name, tiers: ['read', 'run', 'answer'], pushKey: b64u(generatePushKey()), kid: 1,
  createdAt: 1, lastSeenAt: null, ...extra,
})
const signedIn = (linked: readonly Device[], reachable = true): HarnessDeskAccountStatus => ({
  status: 'signedIn', account: { name: 'Jane Doe', email: 'dev@example.com', pictureUrl: null }, desk: { name: 'Test desk', reachable },
  phones: linked.map(one => ({ deviceId: one.id, name: one.name, lastSeenAt: null })),
})
const waiting = (id: string, kind: LeadInboxItem['kind'], title: string, extra: Partial<LeadInboxItem> = {}): LeadInboxItem =>
  ({ id, kind, title, at: 1, needsYou: true, ...extra })
const inboxOf = (...items: LeadInboxItem[]): LeadInbox => ({ version: 1, needsYou: items.filter(item => item.needsYou).length, items })

interface Sent { readonly push: SealedPhonePush }
/** The account service as the sender sees it: what it was handed, and the answer the test chooses. */
class FakeAccount {
  sent: Sent[] = []
  answer: (push: SealedPhonePush) => Promise<PhonePushStatus> = async () => 'sent'
  constructor(public snapshot: HarnessDeskAccountStatus) {}
  async status() { return this.snapshot }
  async sendPush(push: SealedPhonePush) {
    // Whatever the desk hands the account must be a request the service would accept.
    SendPushRequest.parse(push)
    this.sent.push({ push })
    return this.answer(push)
  }
  holdSend() {
    let started!: () => void, release!: () => void
    const sending = new Promise<void>(resolve => { started = resolve })
    const held = new Promise<void>(resolve => { release = resolve })
    this.answer = async () => { started(); await held; return 'sent' }
    return { sending, release }
  }
}

const rig = (devices: Device[], linked: Device[], options: { reachable?: boolean; leadNeeds?: () => Promise<readonly string[]>; approvalRisk?: (runtime: string, session: string, approval: Approval) => 'low' | 'high' } = {}) => {
  const account = new FakeAccount(signedIn(linked, options.reachable ?? true))
  let inbox = inboxOf()
  const logs: string[] = []
  const sender = new PhonePushSender({
    account, devices: () => devices, inbox: async () => inbox, leadName: async () => 'Dex', log: message => { logs.push(message) }, delayMs: 1,
    ...(options.leadNeeds ? { leadNeeds: options.leadNeeds } : {}),
    ...(options.approvalRisk ? { approvalRisk: options.approvalRisk } : {}),
  })
  const round = async (next: LeadInbox) => {
    inbox = next
    sender.poke()
    await new Promise(resolve => setTimeout(resolve, 10))
    await sender.settled()
  }
  return { account, sender, round, logs }
}
/** Opens a push as the phone would, checks it is the contract's `PushPlaintext`, and returns it without its per-push id and time. */
const open = async (target: Device, push: SealedPhonePush) => {
  const opened = PushPlaintext.parse(await openPushJson(fromB64u(target.pushKey), push.deviceId, { kid: push.kid, nonce: push.nonce, ciphertext: push.ciphertext }))
  assert.match(opened.id, /^[A-Za-z0-9_-]{22}$/)
  assert.ok(Number.isInteger(opened.ts) && opened.ts > 0)
  // The count of what waits rides on every push; the test for it reads it with `waitingOf`.
  const { id: _id, ts: _ts, waiting: _waiting, ...rest } = opened
  return rest
}
const waitingOf = async (target: Device, push: SealedPhonePush) =>
  PushPlaintext.parse(await openPushJson(fromB64u(target.pushKey), push.deviceId, { kid: push.kid, nonce: push.nonce, ciphertext: push.ciphertext })).waiting

const DONE_FLOW = `
version: 2
name: Finish work
roles:
  writer: { kind: agent, uses: writer }
seed: { role: writer, title: Finish work }
complete: { writer: [done] }
rules: []
`
const DONE_AGENTS = [agent('writer', ['done', 'failed'], 'fake')]
const MINUTE = 60_000

const doneRig = async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 })
  let enabled = true
  const flow = await goalRig(t, { executionOptions: { phoneDoneEnabled: () => enabled, now: Date.now } })
  const linked = device('Linked phone')
  const account = new FakeAccount(signedIn([linked]))
  const helpers = new Map<string, string[]>()
  const sessions = new Map<string, PhoneDoneSession>()
  let activity: GoalActivity = 'ready-to-wrap'
  let reviewed: { approved: number; by: string[]; since: number; sentBack?: number } | undefined
  let inbox = inboxOf()
  const build = () => new PhonePushSender({
    account, devices: () => [linked], inbox: async () => inbox, leadName: async () => null, delayMs: 1,
    log: () => {},
    done: new PhoneDone({
      enabled: () => enabled,
      runs: () => flow.executions.phoneDoneRuns(), take: (id, at) => flow.executions.takePhoneDone(id, at),
      goal: async id => ({ title: flow.sentences.get(id)!, activity, uncheckedDone: 0, ...(reviewed ? { reviewed } : {}), cards: flow.board(id).intents }),
      seat: id => flow.seats.get(id)?.session,
      helpers: ({ runtime, sessionId }) => (helpers.get(sessionId) ?? []).map(id => ({ runtime, sessionId: id })),
      session: ({ sessionId }) => sessions.get(sessionId),
    }),
  })
  let sender = build()
  t.after(() => sender.dispose())
  const round = async (next = inbox) => {
    inbox = next
    sender.poke()
    t.mock.timers.tick(1)
    await sender.settled()
  }
  const start = async (continues?: string) => {
    const run = await flow.flows.startGoal({ root: '/repo', sentence: 'Finish the change', source: DONE_FLOW, sourcePath: null,
      compiled: flow.compile(DONE_FLOW, DONE_AGENTS), ...(continues ? { continues } : {}),
      authorization: { sourceDigest: sourceDigest(DONE_FLOW), commandDigest: sourceDigest(''), approvedAt: 1 } })
    await flow.flows.flush()
    return flow.flows.executionsFor(run.goal).find(one => one.id === run.id)!
  }
  const finish = async (run: FlowExecution, outcome = 'done') => {
    const round = run.rounds.at(-1)!
    await flow.team.complete(round.cards[0]!, { outcome }, flow.sessionOf(round.seats[0]!))
    await flow.flows.flush()
    assert.equal(flow.flows.executionsFor(run.goal).find(one => one.id === run.id)?.state, 'settled')
  }
  const read = async () => Promise.all(account.sent.map(one => open(linked, one.push)))
  await round()
  return { flow, linked, account, sessions, helpers, round, start, finish, read,
    enable: (next: boolean) => { enabled = next }, activity: (next: GoalActivity) => { activity = next },
    reviewed: (next: typeof reviewed) => { reviewed = next },
    advance: async (ms: number) => { t.mock.timers.tick(ms); await sender.settled() },
    restart: async () => { sender.dispose(); await flow.restart(); sender = build(); await round() },
  }
}

const quiet = (patch: Partial<PhoneDoneSession> = {}): PhoneDoneSession => ({
  working: false, helpersWorking: false, waiting: false, tasks: [], ...patch,
})
const runningTask = { id: 'task', kind: 'command', state: 'running', label: 'private command', command: 'private command', cwd: '/private/work', stoppable: true } as const

for (const [what, reviewed] of [
  ['work sent back', { approved: 0, by: [], since: 0, sentBack: 1 }],
  ['work changed since its review', { approved: 0, by: [], since: 1 }],
] as const) test(`a finished run with ${what} is not called ready to wrap`, async t => {
  const rig = await doneRig(t)
  rig.reviewed({ ...reviewed, by: [] })
  const run = await rig.start()
  await rig.round()
  const before = rig.account.sent.length
  await rig.finish(run)
  await rig.round()
  assert.deepEqual((await rig.read()).slice(before).map(one => (one as { body: string }).body), ['The run finished with work left.'])
})

test('a Team completion waits for a nested helper and its reported background task', async t => {
  const rig = await doneRig(t)
  const run = await rig.start()
  const main = rig.flow.sessionOf(run.rounds[0]!.seats[0]!).sessionId
  rig.helpers.set(main, ['helper'])
  rig.helpers.set('helper', ['nested'])
  rig.sessions.set('nested', quiet({ working: true, tasks: [runningTask] }))
  const inbox = inboxOf(waiting('chat:fake:other', 'chat', 'Another conversation'),
    waiting('consent:unknown', 'notice', 'Continue on desktop'))
  await rig.round(inbox)
  const before = rig.account.sent.length
  await rig.finish(run)
  await rig.round()
  assert.equal(rig.account.sent.length, before, 'a helper is still working')
  rig.sessions.set('nested', quiet({ tasks: [runningTask] }))
  await rig.round()
  assert.equal(rig.account.sent.length, before, 'the helper ended but its task did not')
  rig.sessions.set('nested', quiet({ tasks: [{ ...runningTask, state: 'completed' }] }))
  await rig.round()
  assert.deepEqual((await rig.read()).slice(before), [{ v: 1, kind: 'done', title: 'Finish the change', body: 'The run finished and is ready to wrap.', deep: `team:${run.goal}` }])
  assert.equal(await waitingOf(rig.linked, rig.account.sent.at(-1)!.push), 2, 'completion includes desktop-only questions in the Inbox count')
  assert.equal(rig.account.sent.at(-1)!.push.collapse, pushCollapse(`team:${run.goal}`))
})

test('a settled ending is consumed durably and a later run on the same Team alerts once more', async t => {
  const rig = await doneRig(t)
  const run = await rig.start()
  await rig.finish(run)
  await rig.round()
  assert.equal((await rig.read()).filter(one => one.kind === 'done').length, 1)
  await rig.restart()
  await rig.round()
  assert.equal(rig.account.sent.length, 1)
  const again = await rig.start(run.id)
  assert.equal(again.goal, run.goal)
  rig.activity('working')
  await rig.finish(again)
  await rig.round()
  assert.deepEqual((await rig.read()).map(one => one.body), ['The run finished and is ready to wrap.', 'The run finished with work left.'])
})

test('a person stopping a run sends nothing and a stalled or unrouted run only needs you', async t => {
  const rig = await doneRig(t)
  const stopped = await rig.start()
  await rig.flow.executions.stop(stopped.id)
  await rig.round()
  assert.deepEqual(await rig.read(), [])
  const unrouted = await rig.start()
  await rig.finish(unrouted, 'failed')
  const blocked = waiting(`team:${unrouted.goal}`, 'team', 'Finish the change')
  await rig.round(inboxOf(blocked))
  rig.flow.beforeOpen = () => { throw new Error('Cannot open the seat') }
  const stalled = await rig.start()
  assert.equal(stalled.state, 'stalled')
  await rig.round(inboxOf(blocked, waiting(`team:${stalled.goal}`, 'team', 'Finish the change')))
  assert.deepEqual((await rig.read()).map(one => one.kind), ['needs-you', 'needs-you'])
})

test('a completed run that still needs the person only sends needs-you', async t => {
  const rig = await doneRig(t)
  const run = await rig.start()
  await rig.finish(run)
  rig.activity('needs-you')
  await rig.round(inboxOf(waiting(`team:${run.goal}`, 'team', 'Finish the change')))
  rig.activity('ready-to-wrap')
  await rig.round(inboxOf())
  assert.deepEqual((await rig.read()).map(one => one.kind), ['needs-you'])
})

test('a helper that asks the person after the run ended still reports the finish once it is done', async t => {
  const rig = await doneRig(t)
  const run = await rig.start()
  const main = rig.flow.sessionOf(run.rounds[0]!.seats[0]!).sessionId
  rig.helpers.set(main, ['helper'])
  rig.sessions.set('helper', quiet({ working: true, waiting: true }))
  await rig.finish(run)
  await rig.round(inboxOf(waiting('chat:fake:helper', 'chat', 'Helper')))
  await rig.advance(30 * MINUTE)
  await rig.round()
  assert.deepEqual((await rig.read()).map(one => one.kind), ['needs-you'])
  rig.sessions.set('helper', quiet({ working: true }))
  await rig.round(inboxOf())
  assert.equal(rig.account.sent.length, 1)
  rig.sessions.set('helper', quiet())
  await rig.round()
  assert.deepEqual((await rig.read()).map(one => one.kind), ['needs-you', 'done'])
})

test('twenty minutes of quiet triggers one alert that names the remaining work', async t => {
  const rig = await doneRig(t)
  const run = await rig.start()
  const main = rig.flow.sessionOf(run.rounds[0]!.seats[0]!).sessionId
  rig.helpers.set(main, ['helper'])
  rig.sessions.set('helper', quiet({ working: true, tasks: [runningTask] }))
  await rig.finish(run)
  await rig.round()
  await rig.advance(15 * MINUTE)
  rig.sessions.set('helper', quiet({ working: true, turn: { id: turnId('helper-turn') }, tasks: [runningTask] }))
  await rig.round()
  await rig.advance(19 * MINUTE)
  assert.deepEqual(await rig.read(), [])
  await rig.advance(MINUTE)
  assert.deepEqual((await rig.read()).map(one => one.body), ['The run ended, but helpers and background tasks are still running.'])
  await rig.advance(20 * MINUTE)
  assert.equal(rig.account.sent.length, 1)
})

test('a sub-agent that is also listed as a task is named once, as a helper', async t => {
  const rig = await doneRig(t)
  const run = await rig.start()
  rig.sessions.set(rig.flow.sessionOf(run.rounds[0]!.seats[0]!).sessionId, quiet({ helpersWorking: true, tasks: [{ ...runningTask, kind: 'agent' }] }))
  await rig.finish(run)
  await rig.round()
  await rig.advance(20 * MINUTE)
  assert.deepEqual((await rig.read()).map(one => one.body), ['The run ended, but helpers are still running.'])
})

test('new task output extends the quiet deadline and identical task polls leave it alone', async t => {
  const rig = await doneRig(t)
  const run = await rig.start()
  const main = rig.flow.sessionOf(run.rounds[0]!.seats[0]!).sessionId
  const task = (output: string) => quiet({ tasks: [{ ...runningTask, output }] })
  rig.sessions.set(main, task('First'))
  await rig.finish(run)
  await rig.round()
  await rig.advance(15 * MINUTE)
  rig.sessions.set(main, task('Later'))
  await rig.round()
  await rig.advance(10 * MINUTE)
  assert.deepEqual(await rig.read(), [])
  rig.sessions.set(main, task('Later'))
  await rig.round()
  await rig.advance(10 * MINUTE)
  assert.deepEqual((await rig.read()).map(one => one.body), ['The run ended, but background tasks are still running.'])
})

test('a host restart preserves an alert waiting on known work and reports a failed task when it ends', async t => {
  const rig = await doneRig(t)
  const run = await rig.start()
  const main = rig.flow.sessionOf(run.rounds[0]!.seats[0]!).sessionId
  rig.sessions.set(main, quiet({ tasks: [runningTask] }))
  await rig.finish(run)
  await rig.round()
  await rig.restart()
  assert.deepEqual(await rig.read(), [])
  rig.sessions.set(main, quiet({ tasks: [{ ...runningTask, state: 'failed', endedAt: Date.now() }] }))
  await rig.round()
  assert.deepEqual((await rig.read()).map(one => one.body), ['The run finished, but a background task failed.'])
})

test('silencing wrap alerts while a helper is finishing drops that ending', async t => {
  const rig = await doneRig(t)
  const run = await rig.start()
  const main = rig.flow.sessionOf(run.rounds[0]!.seats[0]!).sessionId
  rig.helpers.set(main, ['helper'])
  rig.sessions.set('helper', quiet({ working: true }))
  await rig.finish(run)
  await rig.round()
  rig.enable(false)
  rig.sessions.set('helper', quiet())
  await rig.round()
  rig.enable(true)
  await rig.round()
  assert.deepEqual(await rig.read(), [])
})

test('reconnecting a phone does not backfill a run that finished while it was unreachable', async t => {
  const rig = await doneRig(t)
  const run = await rig.start()
  rig.account.snapshot = signedIn([rig.linked], false)
  await rig.finish(run)
  await rig.round()
  rig.account.snapshot = signedIn([rig.linked])
  await rig.round()
  assert.deepEqual(await rig.read(), [])
})

// Blind review, round 28: an approval waiting did not badge the phone's icon. A closed app cannot count for itself,
// so the push carries how many things wait on the person as it is sent.
test('each push carries how many things wait on the person now, for the app icon, and an older phone can ignore it', async () => {
  const linked = device('Linked phone')
  const { account, round, sender } = rig([linked], [linked])
  await round(inboxOf(waiting('team:g1', 'team', 'Ship the release')))
  await round(inboxOf(waiting('team:g1', 'team', 'Ship the release'), waiting('chat:codex:s1', 'chat', 'Fix the login page', { target: 'codex:s1' }),
    { id: 'notice:n1', kind: 'notice', title: 'A notice', at: 1, needsYou: false }))
  assert.equal(account.sent.length, 1)
  assert.equal(await waitingOf(linked, account.sent[0]!.push), 2, 'the one already waiting and the new one; a notice is not counted')
  await round(inboxOf(waiting('team:g1', 'team', 'Ship the release'), waiting('chat:codex:s1', 'chat', 'Fix the login page', { target: 'codex:s1' }), waiting('ask:q1', 'ask', 'Which colour?')))
  assert.equal(await waitingOf(linked, account.sent[1]!.push), 3)
  // The field is optional in the contract, and a body without it (an older desk's) is still a push.
  assert.equal(pushBody('chat:codex:s1', 'Title', 'Line', 5)!.waiting, undefined)
  assert.equal(pushBody('chat:codex:s1', 'Title', 'Line', 5, 123456)!.waiting, 9999)
  assert.equal(PushPlaintext.safeParse({ v: 1, id: 'a', ts: 1, kind: 'needs-you', title: 't', body: 'b', waiting: -1 }).success, false)
  sender.dispose()
})

test('a newly waiting item sends one sealed push to each phone the account linked, and only to those', async () => {
  const linked = device('Linked phone')
  const second = device('Second linked phone')
  const nearby = device('Nearby only')
  const keyless = device('No push key', { pushKey: '' })
  const readless = device('Answer only', { tiers: ['answer'] })
  const { account, round, sender } = rig([linked, second, nearby, keyless, readless], [linked, second, keyless, readless])
  // What already waited when the sender started looking is the baseline: nothing is pushed for it.
  await round(inboxOf(waiting('team:g1', 'team', 'Ship the release')))
  assert.equal(account.sent.length, 0)
  await round(inboxOf(waiting('team:g1', 'team', 'Ship the release'), waiting('chat:codex:s1', 'chat', 'Fix the login page', { target: 'codex:s1' })))
  assert.deepEqual(account.sent.map(one => one.push.deviceId).sort(), [linked.id, second.id].sort())
  for (const { push } of account.sent) {
    const target = push.deviceId === linked.id ? linked : second
    assert.deepEqual(await open(target, push), { v: 1, title: 'Fix the login page', body: 'Waiting on you', kind: 'needs-you', deep: 'chat:codex:s1' })
    assert.equal(push.priority, 'high')
    assert.equal(push.collapse, pushCollapse('chat:codex:s1'))
    assert.match(push.collapse!, /^[A-Za-z0-9_-]{1,64}$/)
    // Sealed for its own phone: another phone's key does not open it.
    const other = push.deviceId === linked.id ? second : linked
    await assert.rejects(open(other, push))
  }
  sender.dispose()
})

test('an item is pushed once: not again while it waits, nor when it comes back soon after', async () => {
  const linked = device('Linked phone')
  const { account, round } = rig([linked], [linked])
  await round(inboxOf())
  const ask = waiting('ask:m1', 'ask', 'Which branch should the release go to?')
  await round(inboxOf(ask))
  await round(inboxOf(ask))
  await round(inboxOf())
  await round(inboxOf(ask))
  assert.equal(account.sent.length, 1)
  assert.deepEqual(await open(linked, account.sent[0]!.push), { v: 1, title: 'Dex', body: 'Which branch should the release go to?', kind: 'needs-you', deep: 'ask:m1' })
  // Nothing changed: no push.
  await round(inboxOf(ask))
  assert.equal(account.sent.length, 1)
})

const asks = (id: string, command: string, session = 's1'): AgentEvent => ({
  type: 'approval/requested',
  approval: { type: 'command', id, sessionId: session, requestedAt: 1, command, cwd: '/tmp/project', actions: [], options: [] },
} as unknown as AgentEvent)
const settles = (id: string, outcome: 'decided' | 'timedOut' | 'expired', session = 's1'): AgentEvent => ({
  type: 'approval/resolved', sessionId: session, approvalId: id,
  resolution: outcome === 'decided' ? { outcome, decision: { type: 'accept' } } : { outcome },
} as unknown as AgentEvent)

test('a new request after the person answered the last one is pushed, while a wait that flaps unanswered is not', async () => {
  const linked = device('Linked phone')
  const { account, round, sender } = rig([linked], [linked])
  await round(inboxOf())
  const chat = waiting('chat:codex:s1', 'chat', 'Fix the health check', { target: 'codex:s1' })
  sender.noteEvent('codex', asks('a1', 'node --test'))
  await round(inboxOf(chat))
  assert.equal(account.sent.length, 1)
  // Answered on the desk; the chat leaves Needs you, and a minute later asks for something else.
  sender.noteEvent('codex', settles('a1', 'decided'))
  await round(inboxOf())
  sender.noteEvent('codex', asks('a2', 'npm run lint'))
  await round(inboxOf(chat))
  assert.equal(account.sent.length, 2)
  const second = await open(linked, account.sent[1]!.push) as { body: string; card?: string }
  assert.equal(second.body, 'Asks to run npm run lint')
  assert.equal(second.card, phoneApprovalId('a2'))
  // A request that timed out is no answer: the chat coming back soon after is the same wait, and stays quiet.
  sender.noteEvent('codex', settles('a2', 'timedOut'))
  await round(inboxOf())
  sender.noteEvent('codex', asks('a3', 'npm run lint'))
  await round(inboxOf(chat))
  assert.equal(account.sent.length, 2)
  // Nor does a chat that drops out of the list and returns with nothing answered.
  await round(inboxOf())
  await round(inboxOf(chat))
  assert.equal(account.sent.length, 2)
})

test('an answer followed at once by a new request is pushed before a read sees the chat stop waiting, and only the last answer counts', async () => {
  const linked = device('Linked phone')
  const { account, round, sender } = rig([linked], [linked])
  await round(inboxOf())
  const chat = waiting('chat:codex:s1', 'chat', 'Fix the health check', { target: 'codex:s1' })
  sender.noteEvent('codex', asks('a1', 'node --test'))
  await round(inboxOf(chat))
  // The answer and the next request land between two reads, which both list the chat.
  sender.noteEvent('codex', settles('a1', 'decided'))
  sender.noteEvent('codex', asks('a2', 'npm run lint'))
  await round(inboxOf(chat))
  assert.equal(account.sent.length, 2)
  // An answer the Inbox has not caught up with yet, and no new request: nothing to push.
  sender.noteEvent('codex', settles('a2', 'decided'))
  await round(inboxOf(chat))
  assert.equal(account.sent.length, 2)
  await round(inboxOf())
  // Two requests at once; answering one leaves the chat waiting on the other, which is not news.
  sender.noteEvent('codex', asks('b1', 'git status'))
  sender.noteEvent('codex', asks('b2', 'git diff'))
  await round(inboxOf(chat))
  assert.equal(account.sent.length, 3)
  sender.noteEvent('codex', settles('b1', 'decided'))
  await round(inboxOf(chat))
  assert.equal(account.sent.length, 3)
  // Another session's answer does nothing for this one.
  sender.noteEvent('codex', settles('x1', 'decided', 's9'))
  await round(inboxOf())
  await round(inboxOf(chat))
  assert.equal(account.sent.length, 3)
})

test('a chat that waits on an approval says what it asks for, trimmed to one line', async () => {
  const linked = device('Linked phone')
  const { account, round, sender } = rig([linked], [linked])
  await round(inboxOf())
  const event = {
    type: 'approval/requested',
    approval: { type: 'command', id: 'a1', sessionId: 's2', requestedAt: 1, command: `npm test -- ${'--flag '.repeat(40)}`, cwd: '/tmp/project', actions: [], options: [] },
  } as unknown as AgentEvent
  sender.noteEvent('claude', event)
  await round(inboxOf(waiting('chat:claude:s2', 'chat', `A very long conversation title ${'x'.repeat(200)}`, { target: 'claude:s2' })))
  const body = await open(linked, account.sent[0]!.push) as { title: string; body: string }
  assert.match(body.body, /^Asks to run npm test -- --flag/)
  assert.ok(body.body.length <= PUSH_BODY_CHARS)
  assert.ok(body.title.length <= PUSH_TITLE_CHARS)
  assert.ok(account.sent[0]!.push.ciphertext.length <= 2752)
  // Settled approvals are forgotten, so a later push about the chat does not repeat an old request.
  sender.noteEvent('claude', { type: 'approval/resolved', sessionId: 's2', approvalId: 'a1', resolution: { outcome: 'timedOut' } } as unknown as AgentEvent)
})

test('failures are logged and dropped: network, refused, too many, no push token', async () => {
  const linked = device('Linked phone')
  const other = device('Other phone')
  const { account, round, logs } = rig([linked, other], [linked, other])
  await round(inboxOf())
  account.answer = async push => {
    if (push.deviceId === linked.id) throw new Error('network down')
    return 'unregistered'
  }
  await round(inboxOf(waiting('team:g1', 'team', 'One')))
  assert.equal(account.sent.length, 2)
  assert.ok(logs.includes('phone push failed'))
  // The phone with no push token is left alone for a while; the other is tried again for the next item.
  account.answer = async () => 'sent'
  await round(inboxOf(waiting('team:g1', 'team', 'One'), waiting('team:g2', 'team', 'Two')))
  assert.deepEqual(account.sent.slice(2).map(one => one.push.deviceId), [linked.id])
  // Not the item that failed, though: a failed push is never retried into a second one.
  assert.equal(account.sent.filter(one => one.push.collapse === pushCollapse('team:g1')).length, 2)
})

test('a 403 leaves that phone alone until the account changes, and a 429 holds every push back for a while', async () => {
  const linked = device('Linked phone')
  const other = device('Other phone')
  const account = new FakeAccount(signedIn([linked, other]))
  let inbox = inboxOf()
  let clock = 1_000_000
  const unlinked: string[] = []
  const sender = new PhonePushSender({
    account, devices: () => [linked, other], inbox: async () => inbox, leadName: async () => 'Dex', log: () => {}, delayMs: 1,
    now: () => clock, refusalStatus: error => (error as { status?: number }).status, onUnlinked: id => { unlinked.push(id) },
  })
  const round = async (next: LeadInbox) => { inbox = next; sender.poke(); await new Promise(resolve => setTimeout(resolve, 10)); await sender.settled() }
  const refuse = (status: number) => Object.assign(new Error('refused'), { status })
  const items: LeadInboxItem[] = []
  const add = (id: string) => { items.push(waiting(id, 'team', id)); return inboxOf(...items) }
  await round(inboxOf())
  account.answer = async push => { if (push.deviceId === linked.id) throw refuse(403); return 'sent' }
  await round(add('team:a'))
  assert.equal(account.sent.length, 2)
  // Refused as not linked: the account's list is out of date, which is said once so it can be read again.
  assert.deepEqual(unlinked, [linked.id])
  // That phone is left alone, the other still hears.
  await round(add('team:b'))
  assert.deepEqual(account.sent.slice(2).map(one => one.push.deviceId), [other.id])
  assert.deepEqual(unlinked, [linked.id], 'a phone left alone is not refused again')
  // The account says something new: the refused phone is tried again.
  account.answer = async () => 'sent'
  sender.accountChanged()
  await round(add('team:c'))
  assert.deepEqual(account.sent.slice(3).map(one => one.push.deviceId).sort(), [linked.id, other.id].sort())
  // Too many: nothing more goes out for a minute, then pushes resume. That is not a phone unlinked.
  account.answer = async () => { throw refuse(429) }
  await round(add('team:d'))
  assert.deepEqual(unlinked, [linked.id])
  const before = account.sent.length
  account.answer = async () => 'sent'
  await round(add('team:e'))
  assert.equal(account.sent.length, before)
  clock += 61_000
  await round(add('team:f'))
  assert.equal(account.sent.length, before + 2)
  sender.dispose()
})

test('a 401 for this desk\'s own session holds every push back and asks for the account to be read, which a 429 does not', async () => {
  const linked = device('Linked phone')
  const other = device('Other phone')
  const account = new FakeAccount(signedIn([linked, other]))
  let inbox = inboxOf()
  let clock = 1_000_000
  let deskRefused = 0
  const unlinked: string[] = []
  const sender = new PhonePushSender({
    account, devices: () => [linked, other], inbox: async () => inbox, leadName: async () => 'Dex', log: () => {}, delayMs: 1,
    now: () => clock, refusalStatus: error => (error as { status?: number }).status,
    onUnlinked: id => { unlinked.push(id) }, onDeskRefused: () => { deskRefused++ },
  })
  const round = async (next: LeadInbox) => { inbox = next; sender.poke(); await new Promise(resolve => setTimeout(resolve, 10)); await sender.settled() }
  const refuse = (status: number) => Object.assign(new Error('refused'), { status })
  const items: LeadInboxItem[] = []
  const add = (id: string) => { items.push(waiting(id, 'team', id)); return inboxOf(...items) }
  await round(inboxOf())
  account.answer = async () => { throw refuse(429) }
  await round(add('team:a'))
  assert.equal(deskRefused, 0, 'too many is not a refused desk')
  clock += 61_000
  // The account no longer accepts this desk's session: it may have been signed out elsewhere, which a read finds.
  account.answer = async () => { throw refuse(401) }
  await round(add('team:b'))
  assert.ok(deskRefused >= 1)
  assert.deepEqual(unlinked, [], 'a refused desk is not an unlinked phone')
  // Pushes wait a minute either way, and so do the reads they would ask for.
  const asked = deskRefused
  const before = account.sent.length
  account.answer = async () => 'sent'
  await round(add('team:c'))
  assert.equal(account.sent.length, before)
  assert.equal(deskRefused, asked)
  clock += 61_000
  await round(add('team:d'))
  assert.equal(account.sent.length, before + 2)
  sender.dispose()
})

test('a phone link that stops mid-round sends nothing more', async () => {
  const first = device('First phone')
  const second = device('Second phone')
  const { account, round, sender } = rig([first, second], [first, second])
  await round(inboxOf())
  const { sending, release } = account.holdSend()
  const pending = round(inboxOf(waiting('team:g1', 'team', 'Ship the release')))
  await sending
  // The first phone's send is under way; the link stops before the second phone's.
  assert.equal(account.sent.length, 1)
  sender.dispose()
  release()
  await pending
  assert.equal(account.sent.length, 1)
})

test('a phone removed while another phone is being pushed to gets nothing', async () => {
  const first = device('First phone')
  const second = device('Second phone')
  const paired = [first, second]
  const { account, round } = rig(paired, [first, second])
  await round(inboxOf())
  const { sending, release } = account.holdSend()
  const pending = round(inboxOf(waiting('team:g1', 'team', 'Ship the release')))
  await sending
  assert.equal(account.sent.length, 1)
  // Removed here while the first phone's send waits; the account's unlink has not gone through yet.
  paired.splice(paired.findIndex(one => one.id !== account.sent[0]!.push.deviceId), 1)
  release()
  await pending
  assert.equal(account.sent.length, 1)
})

test('the Lead waiting on several things says how many', async () => {
  const linked = device('Linked phone')
  const { account, round } = rig([linked], [linked])
  await round(inboxOf())
  await round(inboxOf(waiting('lead', 'lead', 'Dex is waiting for you', { count: 3 })))
  assert.deepEqual(await open(linked, account.sent[0]!.push), { v: 1, title: 'Dex', body: 'Waiting for you on 3 things', kind: 'needs-you', deep: 'lead' })
})

test('a new Lead need pushes under the same Inbox row and a flapping need stays quiet', async () => {
  const linked = device('Linked phone')
  let needs: string[] = []
  const { account, round, sender } = rig([linked], [linked], { leadNeeds: async () => needs })
  const waits = inboxOf(waiting('lead', 'lead', 'Waiting for you'))
  try {
    await round(inboxOf())
    needs = ['plan:1']
    await round(waits)
    needs = ['plan:1', 'plan:2']
    await round(waits)
    needs = ['plan:1']
    await round(waits)
    await round(inboxOf())
    await round(waits)
    assert.deepEqual(await Promise.all(account.sent.map(async ({ push }) => (await open(linked, push)).deep)), ['lead', 'lead'])
    assert.deepEqual(account.sent.map(({ push }) => push.collapse), [pushCollapse('lead'), pushCollapse('lead')])
  } finally { sender.dispose() }
})

test('nothing is pushed while signed out or with Reachable from your phone off', async () => {
  const linked = device('Linked phone')
  const off = rig([linked], [linked], { reachable: false })
  await off.round(inboxOf())
  await off.round(inboxOf(waiting('team:g1', 'team', 'One')))
  assert.equal(off.account.sent.length, 0)
  const out = rig([linked], [linked])
  out.account.snapshot = { status: 'signedOut', desk: { name: 'Test desk', reachable: true }, phones: [] }
  await out.round(inboxOf())
  await out.round(inboxOf(waiting('team:g1', 'team', 'One')))
  assert.equal(out.account.sent.length, 0)
  // Signing in later starts from what waits then, so nothing that already waited is pushed.
  out.account.snapshot = signedIn([linked])
  await out.round(inboxOf(waiting('team:g1', 'team', 'One')))
  assert.equal(out.account.sent.length, 0)
  await out.round(inboxOf(waiting('team:g1', 'team', 'One'), waiting('team:g2', 'team', 'Two')))
  assert.equal(out.account.sent.length, 1)
})

test('the phone link pushes through the account when the Inbox changes', async t => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-push-'))
  const linked = device('Linked phone')
  const nearby = device('Nearby only')
  await mkdir(join(home, 'phone-link'), { recursive: true })
  await writeFile(join(home, 'phone-link', 'phone-devices.json'), JSON.stringify({ v: 1, devices: [linked, nearby], revoked: {} }))
  const pushes: SealedPhonePush[] = []
  // Reachable is on, as pushes need; the relay it would also open is refused here and is not part of this test.
  const status = signedIn([linked])
  const account: PhoneRelayAccount = {
    status: async () => status, onChange: () => () => {},
    relayAccess: async () => { throw new Error('no relay in this test') },
    createPhoneInvite: async () => { throw new Error('no invites in this test') },
    unlinkPhone: async () => status,
    sendPush: async push => { pushes.push(push); return 'sent' },
  }
  let inbox = inboxOf()
  const flow = await goalRig(t, { executionOptions: { phoneDoneEnabled: () => true } })
  const run = await flow.start(DONE_FLOW, DONE_AGENTS)
  await flow.flows.flush()
  const settledRun = () => flow.flows.executionsFor(run.goal).find(one => one.id === run.id)!
  const round = settledRun().rounds[0]!
  const seat = flow.sessionOf(round.seats[0]!)
  // A task update is the only notification after the run has settled.
  let session = quiet({ tasks: [runningTask] })
  let broadcast: (notification: WireNotification) => void = () => {}
  const host = {
    call: async (method: string) => {
      if (method === 'lead/inbox/read') { inboxReads++; return inbox }
      if (method === 'lead/thread/read') return { settings: { name: 'dex' } }
      return {}
    },
    addBroadcaster: (listener: (notification: WireNotification) => void) => { broadcast = listener; return () => {} },
    attachPhoneLink: (_control: PhoneLinkControl) => {},
  }
  let inboxReads = 0
  const done = new PhoneDone({
    enabled: () => true,
    runs: () => flow.executions.phoneDoneRuns(), take: (id, at) => flow.executions.takePhoneDone(id, at),
    goal: async id => ({ title: flow.sentences.get(id)!, activity: 'ready-to-wrap', cards: flow.board(id).intents }),
    seat: id => flow.seats.get(id)?.session, helpers: () => [], session: () => session,
  })
  const running = await startPhoneLink(host as never, new Logger('test', { console: false }), { home, host: '127.0.0.1', name: 'Test desk', account, done, pushDelayMs: 5 })
  try {
    // What must happen is waited for, not timed: on a loaded runner a fixed pause was sometimes too short. A fixed pause
    // stays only where the test checks that nothing more was sent.
    const settle = () => new Promise(resolve => setTimeout(resolve, 60))
    broadcast({ method: 'lead/changed', params: {} } as never)
    // The first read is the baseline: the ask below is new only against it.
    await until(() => inboxReads >= 1, 5_000, 'the first Inbox read')
    await settle()
    inbox = inboxOf(waiting('ask:m9', 'ask', 'Merge it now?'))
    broadcast({ method: 'lead/changed', params: {} } as never)
    await until(() => pushes.length >= 1, 5_000, 'the push for the new ask')
    await settle()
    assert.equal(pushes.length, 1)
    assert.equal(pushes[0]!.deviceId, linked.id)
    assert.deepEqual(await open(linked, pushes[0]!), { v: 1, title: 'Dex', body: 'Merge it now?', kind: 'needs-you', deep: 'ask:m9' })
    await flow.team.complete(round.cards[0]!, { outcome: 'done' }, seat)
    await flow.flows.flush()
    assert.equal(settledRun().state, 'settled')
    broadcast({ method: 'flow/execution-changed', params: { execution: settledRun() } })
    await settle()
    assert.equal(pushes.length, 1)
    session = quiet()
    broadcast({ method: 'event', params: { runtime: runtimeId(seat.runtime), event: { type: 'session/tasks', sessionId: sessionId(seat.sessionId), tasks: [] } } })
    await until(() => pushes.length >= 2, 5_000, 'the push for the finished run')
    await settle()
    assert.equal(pushes.length, 2)
    assert.deepEqual(await open(linked, pushes[1]!), { v: 1, kind: 'done', title: 'Finish the change', body: 'The run finished and is ready to wrap.', deep: `team:${run.goal}` })
  } finally {
    await running.close()
    await rm(home, { recursive: true, force: true })
  }
})

// Blind review, round 28: the phone promised "hear when something waits on you" where no notification could arrive.
test('the sender says whether a push can reach a phone, by the facts it sends by, and the first reason it cannot', async () => {
  const linked = device('Linked phone'), nearby = device('Nearby only'), keyless = device('No push key', { pushKey: '' })
  const { account, sender } = rig([linked, nearby, keyless], [linked, keyless])
  // The account says nothing of the phone's push registration, so without the phone's own word this is not a yes.
  assert.equal(await sender.reach(linked.id), 'unconfirmed')
  assert.equal(await sender.reach(linked.id, { notifications: 'allowed', registered: true }), null)
  assert.equal(await sender.reach(nearby.id), 'signed-in-not-linked', 'paired on this network, so not linked by the account: a new code links it')
  assert.equal(await sender.reach(keyless.id), 'no-push-key')
  assert.equal(await sender.reach('nobody'), 'not-linked', 'a phone this desk does not hold')
  account.snapshot = signedIn([linked], false)
  assert.equal(await sender.reach(linked.id), 'not-reachable')
  account.snapshot = { status: 'signedOut', desk: { name: 'Test desk', reachable: true }, phones: [] }
  assert.equal(await sender.reach(linked.id), 'no-account')
  sender.dispose()
})

// Account-mode check, 2026-12-11: the help named Settings › Account, which has no such switch.
test('the help for Reachable from your phone names the page the switch is on', () => {
  assert.match(PHONE_ALERTS_SAID['not-reachable'], /Reachable from your phone in Settings › Mobile/)
  for (const said of Object.values(PHONE_ALERTS_SAID)) assert.doesNotMatch(said, /Settings › Account/)
})

// Account-mode check, 2026-12-11: the desk said "can notify this phone … open or closed" for a phone that had never
// allowed notifications, so no push could ever reach it. A yes now needs the phone's own word.
test('whether a phone can be alerted while closed rests on what the phone said of itself, after the desk\'s own facts', async () => {
  const linked = device('Linked phone')
  const status = signedIn([linked])
  assert.equal(phoneReach(status, [linked], linked.id), 'unconfirmed', 'an older phone that reports nothing')
  assert.equal(phoneReach(status, [linked], linked.id, {}), 'unconfirmed')
  assert.equal(phoneReach(status, [linked], linked.id, { notifications: 'denied', registered: false }), 'not-allowed')
  assert.equal(phoneReach(status, [linked], linked.id, { notifications: 'notAsked' }), 'not-allowed')
  assert.equal(phoneReach(status, [linked], linked.id, { notifications: 'allowed', registered: false }), 'not-registered')
  assert.equal(phoneReach(status, [linked], linked.id, { registered: false }), 'not-registered')
  assert.equal(phoneReach(status, [linked], linked.id, { notifications: 'allowed' }), 'unconfirmed', 'allowed, registration not said')
  assert.equal(phoneReach(status, [linked], linked.id, { notifications: 'allowed', registered: true }), null)
  // The desk's own facts come first: a phone that did everything still cannot be reached through an account that is not there.
  const ready = { notifications: 'allowed', registered: true } as const
  assert.equal(phoneReach(null, [linked], linked.id, ready), 'no-account')
  assert.equal(phoneReach({ status: 'signedOut', desk: { name: 'Test desk', reachable: true }, phones: [] }, [linked], linked.id, ready), 'no-account')
  assert.equal(phoneReach(signedIn([linked], false), [linked], linked.id, ready), 'not-reachable')
  assert.equal(phoneReach(signedIn([]), [linked], linked.id, ready), 'signed-in-not-linked')
})

test('each reason has its own sentence, and none but a confirmed yes promises a notification with the app closed', () => {
  assert.deepEqual(phoneAlertsOf(null), { whileClosed: true, said: PHONE_ALERTS_SAID.yes })
  const unconfirmed = phoneAlertsOf('unconfirmed')
  assert.deepEqual([unconfirmed.whileClosed, unconfirmed.unconfirmed, unconfirmed.reason], [true, true, undefined])
  assert.doesNotMatch(unconfirmed.said, /can notify/)
  assert.match(unconfirmed.said, /arrives only if notifications are allowed/)
  const said = new Set(Object.values(PHONE_ALERTS_SAID))
  assert.equal(said.size, Object.keys(PHONE_ALERTS_SAID).length, 'one sentence per answer')
  assert.match(phoneAlertsOf('not-allowed').said, /allow notifications for the app on this phone/)
  assert.match(phoneAlertsOf('not-registered').said, /has not registered for notifications with your account/)
})

test('the phone link answers a phone by its own report, keeps the report for that phone\'s row, and forgets it when the phone goes', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-alerts-'))
  const linked = device('Linked phone')
  const nearby = device('Nearby only')
  await mkdir(join(home, 'phone-link'), { recursive: true })
  await writeFile(join(home, 'phone-link', 'phone-devices.json'), JSON.stringify({ v: 1, devices: [linked, nearby], revoked: {} }))
  let status = signedIn([linked])
  let follow: (next: HarnessDeskAccountStatus) => void = () => {}
  const account: PhoneRelayAccount = {
    status: async () => status, onChange: listener => { follow = listener; return () => {} },
    relayAccess: async () => { throw new Error('no relay in this test') },
    createPhoneInvite: async () => { throw new Error('no invites in this test') },
    unlinkPhone: async () => status,
    sendPush: async () => 'sent',
  }
  const host = {
    call: async () => ({}),
    addBroadcaster: () => () => {},
    attachPhoneLink: (_control: PhoneLinkControl) => {},
  }
  const running = await startPhoneLink(host as never, new Logger('test', { console: false }), { home, host: '127.0.0.1', name: 'Test desk', account })
  try {
    await new Promise(resolve => setTimeout(resolve, 20))
    const row = (id: string) => running.control.state().devices.find(one => one.id === id)!.alerts
    let changes = 0
    const off = running.control.onChange(() => { changes++ })
    assert.deepEqual(row(linked.id), phoneAlertsOf('unconfirmed'), 'nothing heard from the phone yet')
    assert.deepEqual(row(nearby.id), phoneAlertsOf('signed-in-not-linked'))
    assert.deepEqual(await running.control.alerts(linked.id, { notifications: 'notAsked', registered: false }), phoneAlertsOf('not-allowed'))
    assert.deepEqual(row(linked.id), phoneAlertsOf('not-allowed'), 'the row says what the phone was told')
    assert.ok(changes >= 1, 'the window hears that the row moved')
    assert.deepEqual(await running.control.alerts(linked.id, { notifications: 'allowed', registered: false }), phoneAlertsOf('not-registered'))
    assert.deepEqual(await running.control.alerts(linked.id, { notifications: 'allowed', registered: true }), phoneAlertsOf(null))
    assert.deepEqual(row(linked.id), phoneAlertsOf(null))
    // The account moves: the row follows without the phone asking again.
    status = signedIn([linked], false)
    follow(status)
    assert.deepEqual(row(linked.id), phoneAlertsOf('not-reachable'))
    status = signedIn([linked])
    follow(status)
    // An older phone asks with nothing to say: what it said before no longer stands.
    assert.deepEqual(await running.control.alerts(linked.id), phoneAlertsOf('unconfirmed'))
    await running.control.alerts(linked.id, { notifications: 'denied' })
    await running.control.revoke(linked.id)
    assert.equal(running.control.state().devices.some(one => one.id === linked.id), false)
    off()
  } finally {
    await running.close()
    await rm(home, { recursive: true, force: true })
  }
})

// Account-mode check, 2026-12-11: a phone signed out of its account kept "Alerts reach it with its app closed." on
// both sides (signing out withdraws its push registration), and a phone paired on the same network that then signed in
// kept being called "not signed in".
test('a phone that says it is signed out is not linked whatever the account lists, and a signed-in one it does not link is told to pair again', () => {
  const linked = device('Linked phone'), nearby = device('Nearby only')
  const status = signedIn([linked])
  const ready = { notifications: 'allowed', registered: true } as const
  assert.equal(phoneReach(status, [linked, nearby], linked.id, { ...ready, account: 'signedIn' }), null)
  assert.equal(phoneReach(status, [linked, nearby], linked.id, { notifications: 'allowed', registered: false, account: 'signedOut' }), 'not-linked')
  assert.equal(phoneReach(status, [linked, nearby], nearby.id, { ...ready, account: 'signedIn' }), 'signed-in-not-linked')
  assert.equal(phoneReach(status, [linked, nearby], nearby.id, { ...ready, account: 'signedOut' }), 'not-linked')
  // A phone that has not said, which is every phone that cannot reach the desk, is still one the account does not link
  // here: the row tells it to pair again rather than call it signed out (#2743).
  assert.equal(phoneReach(status, [linked, nearby], nearby.id, ready), 'signed-in-not-linked', 'a phone that does not say is told to pair again')
  assert.match(phoneAlertsOf('signed-in-not-linked').said, /show a new code in Settings › Mobile on the computer/)
})

test('the phone link reads the account again for a phone it does not list yet, and tells the phones when their answers move', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-alerts-'))
  const fresh = device('Just linked')
  await mkdir(join(home, 'phone-link'), { recursive: true })
  await writeFile(join(home, 'phone-link', 'phone-devices.json'), JSON.stringify({ v: 1, devices: [fresh], revoked: {} }))
  // The account was last read before the phone redeemed its code's invite.
  let status = signedIn([])
  let follow: (next: HarnessDeskAccountStatus) => void = () => {}
  let reads = 0
  const account: PhoneRelayAccount = {
    status: async () => status, onChange: listener => { follow = listener; return () => {} },
    relayAccess: async () => { throw new Error('no relay in this test') },
    createPhoneInvite: async () => { throw new Error('no invites in this test') },
    unlinkPhone: async () => status,
    sendPush: async () => 'sent',
    refreshPhones: async () => { reads++; status = signedIn([fresh]); follow(status); return status },
  }
  const host = { call: async () => ({}), addBroadcaster: () => () => {}, attachPhoneLink: (_control: PhoneLinkControl) => {} }
  const running = await startPhoneLink(host as never, new Logger('test', { console: false }), { home, host: '127.0.0.1', name: 'Test desk', account })
  const told: unknown[] = []
  const publish = running.service.publish.bind(running.service)
  running.service.publish = (topic: string, data: unknown) => { if (topic === 'alerts') told.push(data); publish(topic, data) }
  try {
    await new Promise(resolve => setTimeout(resolve, 20))
    const ready = { notifications: 'allowed', registered: true, account: 'signedIn' } as const
    // The account was last read without it: it is read again before the phone is answered.
    assert.deepEqual(await running.control.alerts(fresh.id, ready), phoneAlertsOf(null))
    assert.equal(reads, 1, 'the account is read again at once')
    assert.deepEqual(running.control.state().devices[0]!.alerts, phoneAlertsOf(null), 'the window follows the account')
    assert.deepEqual(told, [{ v: 1 }], 'the phone is told its answer moved, with no answer in the event')
    assert.deepEqual(await running.control.alerts(fresh.id, ready), phoneAlertsOf(null))
    assert.equal(reads, 1, 'a listed phone does not have the account read again')
    // The phone signs out of its account: the answer moves, and the phones hear it.
    assert.deepEqual(await running.control.alerts(fresh.id, { notifications: 'allowed', registered: false, account: 'signedOut' }), phoneAlertsOf('not-linked'))
    assert.equal(told.length, 2)
    // Reachable off on the computer moves every phone's answer too.
    status = signedIn([fresh], false)
    follow(status)
    assert.equal(told.length, 3)
    assert.equal(reads, 1, 'a signed-out phone, or Reachable off, never has the account read for it')
    // A phone the account still does not list after the read is told to pair again, and the account is not read
    // for it on every ask.
    status = signedIn([])
    follow(status)
    const unlisted: PhoneRelayAccount['refreshPhones'] = async () => { reads++; return status }
    account.refreshPhones = unlisted
    assert.deepEqual(await running.control.alerts(fresh.id, ready), phoneAlertsOf('signed-in-not-linked'))
    assert.deepEqual(await running.control.alerts(fresh.id, ready), phoneAlertsOf('signed-in-not-linked'))
    assert.equal(reads, 1, 'read again at most once in a few seconds for one phone')
  } finally {
    await running.close()
    await rm(home, { recursive: true, force: true })
  }
})

// The notification answers a plain request where it is: the push names the request by its card's id on the phone and
// says how careful an answer must be, inside the sealed body only.
test('a push about a session\'s request names its card and its risk, sealed; a push with no request carries neither', async () => {
  const linked = device('Linked phone')
  const risks = new Map([['low-1', 'low' as const], ['high-1', 'high' as const]])
  const { account, round, sender } = rig([linked], [linked], { approvalRisk: (_runtime, _session, approval) => risks.get(String(approval.id)) ?? 'high' })
  await round(inboxOf())
  const ask = (id: string, sessionId: string, cmd: string) => ({
    type: 'approval/requested', approval: { type: 'command', id, sessionId, requestedAt: 1, command: cmd, cwd: '/tmp/project', actions: [], options: [] },
  }) as unknown as AgentEvent
  sender.noteEvent('codex', ask('low-1', 's1', 'pnpm test'))
  sender.noteEvent('codex', ask('high-1', 's2', 'rm -rf build'))
  await round(inboxOf(
    waiting('chat:codex:s1', 'chat', 'Fix the login page', { target: 'codex:s1' }),
    waiting('chat:codex:s2', 'chat', 'Clean the build', { target: 'codex:s2' }),
    waiting('team:g1', 'team', 'Ship the release'),
  ))
  const bodies = await Promise.all(account.sent.map(one => open(linked, one.push)))
  const of = (deep: string) => bodies.find(body => body.deep === deep)!
  assert.deepEqual([of('chat:codex:s1').card, of('chat:codex:s1').risk], [phoneApprovalId('low-1'), 'low'])
  assert.deepEqual([of('chat:codex:s2').card, of('chat:codex:s2').risk], [phoneApprovalId('high-1'), 'high'])
  assert.equal('card' in of('team:g1') || 'risk' in of('team:g1'), false, 'a Team waiting names no request')
  // Nothing new in the clear: the account is handed the same sealed shape as before.
  for (const one of account.sent) assert.deepEqual(Object.keys(one.push).sort(), ['ciphertext', 'collapse', 'deviceId', 'kid', 'nonce', 'priority'])
  sender.dispose()
})

// An answer given on a notification is checked by the desk against the request that notification was about.
test('a push about a request is remembered by its id until the request is answered or its session ends', async () => {
  const linked = device('Linked phone')
  const { account, round, sender } = rig([linked], [linked], { approvalRisk: () => 'low' })
  await round(inboxOf())
  const ask = (id: string, sessionId: string) => ({
    type: 'approval/requested', approval: { type: 'command', id, sessionId, requestedAt: 1, command: 'git status', cwd: '/tmp/project', actions: [], options: [] },
  }) as unknown as AgentEvent
  sender.noteEvent('codex', ask('a1', 's1'))
  sender.noteEvent('codex', ask('b1', 's2'))
  await round(inboxOf(
    waiting('chat:codex:s1', 'chat', 'Fix the login page', { target: 'codex:s1' }),
    waiting('chat:codex:s2', 'chat', 'Clean the build', { target: 'codex:s2' }),
    waiting('team:g1', 'team', 'Ship the release'),
  ))
  const bodies = await Promise.all(account.sent.map(async one => PushPlaintext.parse(await openPushJson(fromB64u(linked.pushKey), one.push.deviceId,
    { kid: one.push.kid, nonce: one.push.nonce, ciphertext: one.push.ciphertext }))))
  const of = (deep: string) => bodies.find(body => body.deep === deep)!
  assert.deepEqual(sender.noticeRequest(of('chat:codex:s1').id), { runtime: 'codex', sessionId: 's1', approvalId: 'a1' })
  assert.deepEqual(sender.noticeRequest(of('chat:codex:s2').id), { runtime: 'codex', sessionId: 's2', approvalId: 'b1' })
  assert.equal(sender.noticeRequest(of('team:g1').id), null, 'a push that names no request answers none')
  assert.equal(sender.noticeRequest('unknown'), null)
  sender.noteEvent('codex', { type: 'approval/resolved', sessionId: 's1', approvalId: 'a1', resolution: { outcome: 'timedOut' } } as unknown as AgentEvent)
  assert.equal(sender.noticeRequest(of('chat:codex:s1').id), null, 'answered: forgotten')
  sender.noteEvent('codex', { type: 'session/closed', sessionId: 's2' } as unknown as AgentEvent)
  assert.equal(sender.noticeRequest(of('chat:codex:s2').id), null, 'session ended: forgotten')
  sender.dispose()
})

test('without a risk reading every request is high, and a chat with no open request names none', async () => {
  const linked = device('Linked phone')
  const { account, round, sender } = rig([linked], [linked])
  await round(inboxOf())
  sender.noteEvent('codex', { type: 'approval/requested', approval: { type: 'command', id: 'a1', sessionId: 's1', requestedAt: 1, command: 'pnpm test', cwd: '/tmp', actions: [], options: [] } } as unknown as AgentEvent)
  await round(inboxOf(waiting('chat:codex:s1', 'chat', 'Fix it', { target: 'codex:s1' }), waiting('chat:codex:s9', 'chat', 'Other', { target: 'codex:s9' })))
  const bodies = await Promise.all(account.sent.map(one => open(linked, one.push)))
  assert.equal(bodies.find(body => body.deep === 'chat:codex:s1')!.risk, 'high')
  const none = bodies.find(body => body.deep === 'chat:codex:s9')!
  assert.equal(none.card, undefined)
  assert.equal(none.risk, undefined)
  sender.dispose()
})

test('the push body keeps its older shape: no risk decodes, and only low or high is a risk', () => {
  const old = { v: 1, id: 'a', ts: 1, kind: 'needs-you', title: 't', body: 'b', card: 'c1', deep: 'chat:codex:s1' }
  assert.equal(PushPlaintext.safeParse(old).success, true)
  assert.equal(PushPlaintext.safeParse({ ...old, risk: 'low' }).success, true)
  assert.equal(PushPlaintext.safeParse({ ...old, risk: 'medium' }).success, false)
  assert.equal(pushBody('chat:codex:s1', 'T', 'L', 5)!.risk, undefined)
  assert.deepEqual(pushBody('chat:codex:s1', 'T', 'L', 5, 1, { card: 'c1', risk: 'low' })!.risk, 'low')
})

test('a push about a Team says what it waits on when the Inbox knows it', async () => {
  const linked = device('Linked phone')
  const { account, round, sender } = rig([linked], [linked])
  await round(inboxOf())
  await round(inboxOf(waiting('team:g2', 'team', 'Tally the lines', { detail: 'Card #2 is waiting for you: Need the release note text.' })))
  assert.deepEqual(await open(linked, account.sent[0]!.push),
    { v: 1, title: 'Tally the lines', body: 'Card #2 is waiting for you: Need the release note text.', kind: 'needs-you', deep: 'team:g2' })
  sender.dispose()
})

test('Flow consent pushes open the Team and deduplicate each question independently', async () => {
  const { phoneInbox } = await import('../src/phone-work.js')
  const linked = device('Linked phone')
  const { sender, account, round } = rig([linked], [linked])
  try {
    await round(inboxOf())
    const question = (id: string, team?: string) => waiting(`consent:${id}`, 'consent', 'Upload', { target: id, ...(team ? { team } : {}) })
    const inbox = phoneInbox(inboxOf(question('a', 'release'), question('b', 'release'), question('c')))
    await round(inbox)
    await round(inbox)
    assert.equal(account.sent.length, 2)
    const pushes = await Promise.all(account.sent.map(async ({ push }) =>
      PushPlaintext.parse(await openPushJson(fromB64u(linked.pushKey), push.deviceId, push))))
    assert.deepEqual(pushes.map(push => push.deep), ['team:release', 'team:release'])
    assert.deepEqual(pushes.map(push => push.waiting), [3, 3], 'the non-navigating notice still counts')
    assert.equal(new Set(pushes.map(push => push.id)).size, 2)
    assert.deepEqual(account.sent.map(({ push }) => push.collapse), [pushCollapse('consent:a'), pushCollapse('consent:b')])
    assert.equal(inbox.items[2]?.kind, 'notice')
    assert.equal(inbox.items[2]?.target, undefined)
  } finally { sender.dispose() }
})

test('no push is sealed for a browser: a paired browser the account links is sent none, and the phone beside it is', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-push-'))
  const linked = device('Linked phone')
  // A browser is in the file's second list, linked by the account like the phone, with a push key it never uses.
  const browser = device('Jane’s browser', { kind: 'browser', tiers: ['read'] })
  await mkdir(join(home, 'phone-link'), { recursive: true })
  await writeFile(join(home, 'phone-link', 'phone-devices.json'), JSON.stringify({ v: 1, devices: [linked], revoked: {}, others: [browser] }))
  const pushes: SealedPhonePush[] = []
  const status = signedIn([linked, browser])
  const account: PhoneRelayAccount = {
    status: async () => status, onChange: () => () => {},
    relayAccess: async () => { throw new Error('no relay in this test') },
    createPhoneInvite: async () => { throw new Error('no invites in this test') },
    unlinkPhone: async () => status,
    sendPush: async push => { pushes.push(push); return 'sent' },
  }
  let inbox = inboxOf(), inboxReads = 0
  let broadcast: (notification: WireNotification) => void = () => {}
  let control: PhoneLinkControl | null = null
  const host = {
    call: async (method: string) => {
      if (method === 'lead/inbox/read') { inboxReads++; return inbox }
      if (method === 'lead/thread/read') return { settings: { name: 'dex' } }
      return {}
    },
    addBroadcaster: (listener: (notification: WireNotification) => void) => { broadcast = listener; return () => {} },
    attachPhoneLink: (attached: PhoneLinkControl) => { control = attached },
  }
  const running = await startPhoneLink(host as never, new Logger('test', { console: false }), { home, host: '127.0.0.1', name: 'Test desk', account, pushDelayMs: 5 })
  try {
    assert.deepEqual(control!.state().devices.map(one => [one.name, one.kind ?? 'phone']), [['Linked phone', 'phone'], ['Jane’s browser', 'browser']], 'both are paired here')
    broadcast({ method: 'lead/changed', params: {} } as never)
    await until(() => inboxReads >= 1, 5_000, 'the first Inbox read')
    await new Promise(resolve => setTimeout(resolve, 60))
    inbox = inboxOf(waiting('team:g1', 'team', 'Fix the banner', { detail: 'writer is waiting for your approval.' }))
    broadcast({ method: 'lead/changed', params: {} } as never)
    await until(() => pushes.length >= 1, 5_000, 'the push for the Team')
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.deepEqual(pushes.map(push => push.deviceId), [linked.id], 'one push, to the phone')
  } finally {
    await running.close()
    await rm(home, { recursive: true, force: true })
  }
})

const answerRig = (t: TestContext, devices = [device('Phone')], delayMs = 1) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 })
  const account = new FakeAccount(signedIn(devices))
  let inbox = inboxOf(), source: 'phone' | 'desktop' | null = 'phone'
  let connected = false, chats = true
  const logs: { message: string; fields?: Record<string, unknown> }[] = []
  const sender = new PhonePushSender({
    account, devices: () => devices, inbox: async () => inbox, leadName: async () => 'Scout', delayMs,
    log: (message, fields) => logs.push({ message, ...(fields ? { fields } : {}) }), connected: () => connected, chats: () => chats,
  })
  t.after(() => sender.dispose())
  const round = async (next = inbox) => {
    inbox = next
    sender.poke()
    t.mock.timers.tick(1)
    await sender.settled()
  }
  const answer = (id: string, text: string, deep: 'lead' | `chat:${string}` = 'lead', asks = false) => {
    sender.queueAnswer({
      id, deep, title: () => deep === 'lead' ? 'Scout' : 'Demo chat', text, source: () => source, asks,
    })
  }
  const read = () => Promise.all(account.sent.map(({ push }) => open(devices.find(one => one.id === push.deviceId)!, push)))
  /** Time goes by, and what was waiting for it runs. */
  const pass = async (ms: number) => { t.mock.timers.tick(ms); await sender.settled() }
  return { answer, round, read, account, logs, sender, pass,
    source: (next: typeof source) => { source = next },
    connected: (next: boolean) => { connected = next }, chats: (next: boolean) => { chats = next } }
}

test('a Lead answer after a phone send reaches each idle reader and a second answer replaces it', async t => {
  const phone = device('Phone'), another = device('Second phone'), noRead = device('Cannot read', { tiers: ['run'] })
  const rig = answerRig(t, [phone, another, noRead])
  await rig.round()
  rig.answer('reply-1', '# **Ready** — see [the guide](https://example.com/guide)\nPrivate second line')
  rig.answer('reply-1', 'Repeated event')
  await rig.round()
  rig.answer('reply-2', 'What should I check?')
  await rig.round()
  assert.deepEqual((await rig.read()).map(({ body, title, kind, deep }) => [title, body, kind, deep]), [
    ...Array.from({ length: 2 }, () => ['Scout', 'Ready — see the guide', 'message', 'lead']),
    ...Array.from({ length: 2 }, () => ['Scout', 'What should I check?', 'message', 'lead']),
  ])
  assert.deepEqual(rig.account.sent.map(({ push }) => push.deviceId), [phone.id, another.id, phone.id, another.id])
  assert.deepEqual(new Set(rig.account.sent.map(({ push }) => push.collapse)), new Set([pushCollapse('message\0lead')]))
  const ids = await Promise.all(rig.account.sent.filter(({ push }) => push.deviceId === phone.id)
    .map(async ({ push }) => PushPlaintext.parse(await openPushJson(fromB64u(phone.pushKey), push.deviceId, push)).id))
  assert.equal(new Set(ids).size, 2, 'two distinct answers in the same second')
})

test('skip logs name the looking phone and a later desktop send without quoting the answer', async t => {
  const first = device('Looking'), second = device('Locked')
  const rig = answerRig(t, [first, second])
  await rig.round()
  rig.answer('reply-1', 'First answer')
  rig.sender.inFront(first.id)
  await rig.round()
  rig.answer('reply-2', 'Second answer')
  rig.source('desktop')
  await rig.round()
  assert.deepEqual(rig.account.sent.map(({ push }) => push.deviceId), [second.id])
  assert.ok(rig.logs.some(({ fields }) => fields?.status === 'looking' && fields.kind === 'message'))
  assert.ok(rig.logs.some(({ fields }) => fields?.status === 'desktop' && fields.kind === 'message'))
  assert.doesNotMatch(JSON.stringify(rig.logs), /First answer|Second answer/)
})

test('a formal ask and a chat approval win over the answers beside them', async t => {
  const rig = answerRig(t)
  await rig.round()
  rig.answer('reply-1', 'I need your choice.', 'lead', true)
  rig.answer('turn-1', 'I need permission.', 'chat:fake:chat')
  await rig.round(inboxOf(waiting('ask:reply-1', 'ask', 'Which?'), waiting('chat:fake:chat', 'chat', 'Demo chat')))
  assert.deepEqual((await rig.read()).map(body => body.kind), ['needs-you', 'needs-you'])
})

test('chat completion uses the final answer or a fixed error and skips stops and seats', async t => {
  const rig = answerRig(t)
  await rig.round()
  const end = (id: string, status: 'completed' | 'failed' | 'interrupted', own = true) => {
    rig.sender.chatEnded({
      deep: 'chat:fake:chat', title: () => 'Demo chat', source: () => own ? 'phone' : null,
      turn: { id: turnId(id), status, items: [
        { type: 'assistantMessage', phase: 'commentary', id: itemId('part'), text: 'I will look.' },
        { type: 'assistantMessage', phase: 'final', id: itemId('answer'), text: 'Is this the right one?' },
      ], error: { message: 'Private failure' } },
    })
  }
  end('complete', 'completed')
  end('failed', 'failed')
  end('stopped', 'interrupted')
  end('seat', 'completed', false)
  await rig.round()
  assert.deepEqual((await rig.read()).map(body => [body.title, body.body, body.deep]), [
    ['Demo chat', 'Is this the right one?', 'chat:fake:chat'],
    ['Demo chat', 'The turn failed.', 'chat:fake:chat'],
  ])
})

test('the answer line scrubs addresses and clips without cutting an emoji', async t => {
  const rig = answerRig(t)
  await rig.round()
  rig.answer('private', 'Ask dev@example.com\nDo not show this')
  const prefix = 'a '.repeat((PUSH_BODY_CHARS - 2) / 2) + 'b'
  rig.answer('long', prefix + '😀 more words')
  rig.answer('joined', prefix.slice(0, -2) + '👩‍💻 more words')
  await rig.round()
  assert.deepEqual((await rig.read()).map(body => body.body), ['Ask …', prefix + '…', prefix.slice(0, -2).trimEnd() + '…'])
})

test('answers obey the per-phone pace and leave the request allowance available', async t => {
  const rig = answerRig(t)
  await rig.round()
  for (let id = 0; id < 25; id++) rig.answer(String(id), 'An answer')
  await rig.round(inboxOf(waiting('ask:first', 'ask', 'First question')))
  const first = await rig.read()
  assert.equal(first[0]?.kind, 'needs-you')
  assert.equal(first.filter(body => body.kind === 'message').length, 11)
  await rig.round(inboxOf(waiting('ask:later', 'ask', 'Another question')))
  assert.equal((await rig.read()).at(-1)?.deep, 'ask:later')
  assert.equal(new Set(rig.account.sent.map(({ push }) => push.collapse)).size, 3, 'answers replace one another and keep their own slot')
})


test('a burst across many phones still leaves the desk request allowance available', async t => {
  const rig = answerRig(t, Array.from({ length: 4 }, (_, index) => device(`Phone ${index}`)))
  await rig.round()
  for (let id = 0; id < 15; id++) rig.answer(String(id), 'Ready.')
  await rig.round()
  const answers = await rig.read()
  assert.equal(answers.length, 24, 'the service still has room for a full minute of requests and plugin notes')
  await rig.round(inboxOf(...Array.from({ length: 10 }, (_, index) => waiting(`ask:${index}`, 'ask', 'Which one?'))))
  assert.equal((await rig.read()).filter(body => body.kind === 'needs-you').length, 30)
})

test('a failed answer keeps no place in the request allowance or the Inbox deduplication', async t => {
  const rig = answerRig(t)
  const failure = waiting('chat:fake:chat', 'chat', 'Demo chat', { detail: 'Its last turn failed', target: 'fake:chat' })
  await rig.round()
  rig.sender.chatEnded({ deep: 'chat:fake:chat', title: () => 'Demo chat', source: () => 'phone',
    turn: { id: turnId('failed'), status: 'failed', items: [] } })
  await rig.round(inboxOf(failure))
  await rig.round(inboxOf(failure))
  assert.deepEqual((await rig.read()).map(body => [body.kind, body.body]), [['message', 'The turn failed.']])
  await rig.round(inboxOf({ ...failure, detail: 'Waits for your approval' }))
  assert.deepEqual((await rig.read()).map(body => body.kind), ['message', 'needs-you'])
})

test('a formal ask made with the first live answer is fresh even before the Inbox baseline', async t => {
  const rig = answerRig(t)
  rig.answer('first-reply', 'Which project?', 'lead', true)
  await rig.round(inboxOf(waiting('ask:old', 'ask', 'Old question'), waiting('ask:first-reply', 'ask', 'Which project?')))
  assert.deepEqual((await rig.read()).map(body => [body.kind, body.deep]), [['needs-you', 'ask:first-reply']])
})

test('an answer waits for a connected phone to say it is in front, and goes to one that says nothing', async t => {
  const front = device('In front'), pocket = device('In a pocket')
  const rig = answerRig(t, [front, pocket])
  rig.connected(true)
  await rig.round()
  rig.answer('turn-1', 'One check changed.', 'chat:fake:chat')
  await rig.round()
  await rig.pass(PUSH_LOOK_MS - 1_000)
  assert.equal(rig.account.sent.length, 0, 'either may still say it')
  rig.sender.inFront(front.id)
  await rig.pass(1_000)
  assert.deepEqual(rig.account.sent.map(({ push }) => push.deviceId), [pocket.id])
  assert.deepEqual((await rig.read()).map(body => body.body), ['One check changed.'])
  await rig.pass(60_000)
  assert.equal(rig.account.sent.length, 1)
})

test('a phone that was in front only before the answer came is told of it', async t => {
  const phone = device('Just locked')
  const rig = answerRig(t, [phone])
  rig.connected(true)
  await rig.round()
  rig.sender.inFront(phone.id)
  rig.sender.looked('chat:fake:chat')
  await rig.pass(1)
  rig.answer('turn-1', 'One check changed.', 'chat:fake:chat')
  await rig.round()
  await rig.pass(PUSH_LOOK_MS)
  assert.equal(rig.account.sent.length, 1)
})

test('nobody is told of an answer that is being looked at, on whatever device', async t => {
  const rig = answerRig(t, [device('Phone'), device('Second phone')])
  await rig.round()
  rig.answer('turn-1', 'Seen in a window.', 'chat:fake:chat')
  rig.answer('turn-2', 'Not seen.', 'chat:fake:other')
  rig.sender.looked('chat:fake:chat')
  await rig.round()
  assert.deepEqual((await rig.read()).map(body => body.body), ['Not seen.', 'Not seen.'])
  rig.connected(true)
  rig.answer('turn-3', 'Seen in a browser.', 'chat:fake:other')
  await rig.round()
  await rig.pass(3_000)
  rig.sender.looked('chat:fake:other')
  await rig.pass(PUSH_LOOK_MS)
  assert.equal(rig.account.sent.length, 2)
  assert.doesNotMatch(JSON.stringify(rig.logs), /Seen in|Not seen/)
})

test('a request that comes while an answer waits takes its place', async t => {
  const rig = answerRig(t)
  rig.connected(true)
  await rig.round()
  rig.answer('turn-1', 'I would like to go on.', 'chat:fake:chat')
  await rig.round()
  await rig.round(inboxOf(waiting('chat:fake:chat', 'chat', 'Demo chat', { target: 'fake:chat' })))
  await rig.pass(PUSH_LOOK_MS)
  assert.deepEqual((await rig.read()).map(body => body.kind), ['needs-you'])
})

test('answers of chats have a switch of their own, read again as each goes out', async t => {
  const rig = answerRig(t)
  await rig.round()
  rig.chats(false)
  rig.answer('turn-1', 'A chat.', 'chat:fake:chat')
  rig.answer('reply-1', 'The Lead.')
  await rig.round()
  assert.deepEqual((await rig.read()).map(body => body.deep), ['lead'])
  rig.chats(true)
  rig.connected(true)
  rig.answer('turn-2', 'Turned off meanwhile.', 'chat:fake:chat')
  await rig.round()
  rig.chats(false)
  await rig.pass(PUSH_LOOK_MS)
  assert.equal(rig.account.sent.length, 1)
})

test('an answer that comes as other changes are about to be read waits its own time, so a window can still say it shows it', async t => {
  const rig = answerRig(t, [device('Phone')], 1_500)
  rig.sender.poke()
  await rig.pass(1_500)
  rig.sender.poke()
  await rig.pass(1_490)
  rig.answer('turn-1', 'Read at the computer.', 'chat:fake:chat')
  rig.answer('turn-2', 'Nobody is there.', 'chat:fake:other')
  await rig.pass(10)
  assert.equal(rig.account.sent.length, 0)
  rig.sender.looked('chat:fake:chat')
  await rig.pass(1_490)
  assert.deepEqual((await rig.read()).map(body => body.body), ['Nobody is there.'])
})

test('while the device they wrote from is in front, none of their phones is told', async t => {
  const pad = device('Pad'), phone = device('Phone')
  const rig = answerRig(t, [pad, phone])
  await rig.round()
  rig.sender.wrote('lead', pad.id)
  rig.sender.wrote('chat:fake:chat', phone.id)
  await rig.pass(1)
  rig.answer('reply-1', 'Read on the pad.')
  rig.answer('turn-1', 'Asked for on the phone.', 'chat:fake:chat')
  rig.sender.inFront(pad.id)
  await rig.round()
  assert.deepEqual(rig.account.sent.map(({ push }) => push.deviceId), [phone.id])
  assert.deepEqual((await rig.read()).map(body => body.body), ['Asked for on the phone.'])
})

test('a chat that goes on with another agent keeps which phone they wrote from', async t => {
  const pad = device('Pad'), phone = device('Phone')
  const rig = answerRig(t, [pad, phone])
  await rig.round()
  rig.sender.wrote('chat:fake:stuck', pad.id)
  rig.sender.handedOn('chat:fake:stuck', 'chat:other:next')
  await rig.pass(1)
  rig.answer('turn-1', 'Read on the pad.', 'chat:other:next')
  rig.sender.inFront(pad.id)
  await rig.round()
  assert.equal(rig.account.sent.length, 0)
})

test('a window used only before the words were sent from a phone shows their answer to nobody', async t => {
  const phone = device('Phone')
  const rig = answerRig(t, [phone])
  await rig.round()
  await rig.pass(60_000)
  rig.sender.wrote('chat:fake:chat', phone.id)
  await rig.pass(40_000)
  rig.answer('turn-1', 'Written on the way out.', 'chat:fake:chat')
  rig.sender.looked('chat:fake:chat', Date.now() - 70_000)
  await rig.round()
  assert.deepEqual((await rig.read()).map(body => body.body), ['Written on the way out.'])
  rig.answer('turn-2', 'Read back at the desk.', 'chat:fake:chat')
  rig.sender.looked('chat:fake:chat', Date.now() - 20_000)
  await rig.round()
  assert.equal(rig.account.sent.length, 1)
})

test('one answer that cannot be put into an alert takes no other with it', async t => {
  const rig = answerRig(t)
  await rig.round()
  rig.answer('turn-1', 'a'.repeat(400_000), 'chat:fake:chat')
  rig.sender.queueAnswer({ id: 'turn-2', deep: 'chat:fake:broken', title: () => { throw new Error('gone') }, text: 'No name.', source: () => 'phone' })
  rig.answer('turn-3', 'An ordinary one.', 'chat:fake:other')
  rig.answer('reply-1', 'The Lead.')
  await rig.round()
  const bodies = (await rig.read()).map(body => body.body)
  assert.equal(bodies.length, 3)
  assert.deepEqual(bodies.slice(1), ['An ordinary one.', 'The Lead.'])
  assert.match(bodies[0]!, /^a+…?$/)
})
