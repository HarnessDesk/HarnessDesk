import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import test, { type TestContext } from 'node:test'
import { PushPlaintext } from '@harnessdesk/contract'
import { fromB64u, openPushJson } from '@harnessdesk/crypto'
import { DeviceRegistry, type Device } from '@harnessdesk/phone-link'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import { createLeadJournal, type LeadJournalRecord, type LeadPermissionContext } from '@harnessdesk/lead'
import { clientTierFor, parseLeadPresenceRead, sessionId, type HarnessDeskAccountStatus, type LeadAction } from '@harnessdesk/protocol'
import { LeadPersonActions } from '../src/lead/person-actions.js'
import { PHONE_POLICY, phoneLinkOff, type PhoneLinkControl } from '../src/phone-link.js'
import type { SealedPhonePush } from '../src/harnessdesk-account.js'
import { evidenceDesk } from './fixtures/evidence-desk.js'

import { until } from './fixtures/harness.js'

/** The real host and its context with a journaled Lead; no child, model or vendor traffic. */
const rig = async (t: TestContext, previous?: { stateDir: string; repo: Awaited<ReturnType<typeof evidenceDesk>>['repo']; statePath: string }, replay: readonly LeadJournalRecord[] = [], clock?: () => number) => {
  const { StateStore } = await import('../src/index.js')
  const { tempDir } = await import('./scratch.js')
  const statePath = previous?.statePath ?? `${tempDir('hd-lead-presence-state-')}/state.json`
  const desk = await evidenceDesk(t, { leadEnabled: true, state: new StateStore(statePath),
    phoneLink: { host: '127.0.0.1', port: 0, includeLoopback: true, pushDelayMs: 5, pushLookMs: 250 } }, previous)
  const project = { id: 'project-demo', path: await realpath(desk.repo.dir) }
  const records: LeadJournalRecord[] = [...replay]
  const journal = await createLeadJournal({ read: async () => replay, append: async record => { records.push(record) } }, {}, clock)
  if (replay.length === 0) await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  if (replay.length === 0) await journal.updateBudget({ version: 1, type: 'initialize', logicalGoalId: 'ordinary-delegation', now: Date.now(), caps: { usdMicros: 100000, rounds: 3 }, freshnessMs: 60000 })
  const context = (): LeadPermissionContext => ({ desk: journal.state.policy!, projectPolicy: null, project, approved: null, budget: null, now: Date.now(), policyInterpretation: 'idle' })
  const service = desk.host.createLeadService({ journal, project, prices: {},
    resolveTool: async () => ({ project, runId: null, start: null, stepId: null, context: context() }),
    freezePlan: async proposal => proposal, readEvidence: async () => { throw new Error('unused') },
    probeRuntime: async () => ({ supported: true }),
    createSupervisor: () => ({ live: false, ensure: async () => {}, send: async () => ({ status: 'completed', text: '' }), stop: async () => {}, ownershipWithdrawn() {} }),
  })
  await service.setEnabled(true)
  return { ...desk, journal, statePath, records }
}
const window = { id: 'window:main', label: 'Desktop' }

test('an undated Lead wait keeps its first Inbox read time until the wait changes or ends', { timeout: 30_000 }, async t => {
  const r = await rig(t)
  let now = Date.now()
  let actions: LeadAction[] = []
  t.mock.method(Date, 'now', () => now)
  t.mock.method(LeadPersonActions.prototype, 'read', async () => actions)
  const wait = (reason?: string) => r.journal.setManagementPhase('waiting-for-user', reason)
  const waitingAt = async (host = r.host) => (await host.call('lead/inbox/read', {})).items.find(item => item.kind === 'lead')?.at

  await wait()
  const began = now
  assert.equal(await waitingAt(), began)
  now += 60_000
  assert.equal(await waitingAt(), began)

  await wait('lead-result-awaiting-person')
  assert.equal(await waitingAt(), now, 'a different reason is a new wait even in the same stage')
  now += 60_000
  await r.journal.resume()
  assert.equal(await waitingAt(), undefined)
  now += 60_000
  await wait('lead-result-awaiting-person')
  assert.equal(await waitingAt(), now, 'returning to the same reason starts a new wait')

  const ended = new Promise<void>(resolve => {
    const detach = r.host.addBroadcaster(event => {
      if (event.method === 'lead/changed' && !('error' in event.params) && event.params.stage === 'working') {
        detach()
        resolve()
      }
    })
    t.after(detach)
  })
  await r.journal.resume()
  await ended
  now += 60_000
  await wait('lead-result-awaiting-person')
  assert.equal(await waitingAt(), now, 'the host forgets a wait that ended between Inbox reads')

  const check = (id: string): LeadAction => ({ kind: 'check', id, runId: 'run', name: 'Run checks', command: 'pnpm test' })
  await r.journal.resume()
  actions = [check('check-a')]
  now += 60_000
  const checksBegan = now
  assert.equal(await waitingAt(), checksBegan)
  now += 60_000
  actions.push(check('check-b'))
  assert.equal(await waitingAt(), checksBegan, 'a second wait keeps the first date')
  actions = [check('check-a')]
  assert.equal(await waitingAt(), checksBegan, 'deciding the other wait keeps the first date')
  actions = [check('check-c')]
  assert.equal(await waitingAt(), now, 'a different open action gets its own date')

  await r.stop()
  now += 60_000
  const restarted = await rig(t, r, [], () => now)
  actions = []
  const managementBegan = now
  await restarted.journal.setManagementPhase('waiting-for-user', 'lead-result-awaiting-person')
  now += 60_000
  actions = [check('new-check')]
  assert.equal(await waitingAt(restarted.host), managementBegan, 'the journal dates the wait before the first Inbox read')
  await restarted.stop()

  now += 60_000
  const reopened = await rig(t, restarted, restarted.records, () => now)
  assert.equal(await waitingAt(reopened.host), managementBegan, 'the journal keeps that date across restart')
})

test('a Lead wait after another management phase uses its own first sight', { timeout: 30_000 }, async t => {
  let now = Date.now()
  const r = await rig(t, undefined, [], () => now)
  t.mock.method(Date, 'now', () => now)
  await r.journal.setManagementPhase('planning')
  now += 60_000
  const context: LeadPermissionContext = { desk: r.journal.state.policy!, projectPolicy: null,
    project: { id: 'project-demo', path: r.repo.dir }, approved: null, budget: null, now, policyInterpretation: 'idle' }
  const result = await r.journal.execute({ id: 'lost-chat', request: { method: 'lead/chat/send', project: context.project, runId: null,
    params: { id: 'fixture:chat', text: 'Inspect' }, start: null }, context }, async () => { throw new Error('post-effect failure') })
  assert.equal(result.outcome, 'uncertain')
  assert.equal(r.journal.state.managementReason, 'lead-chat-effect-uncertain')
  const waitingAt = async () => (await r.host.call('lead/inbox/read', {})).items.find(item => item.kind === 'lead')?.at
  const began = now
  assert.equal(await waitingAt(), began)
  now += 60_000
  assert.equal(await waitingAt(), began)
})

test('presence methods answer through the host: a device is marked, the brief is on at half past seven, an ask is tracked from the journal', async t => {
  const r = await rig(t)
  assert.deepEqual(await r.host.call('lead/brief/read', {}), { enabled: true, at: '07:30' })
  assert.deepEqual(await r.host.call('lead/brief/update', { enabled: true, at: '06:45' }), { enabled: true, at: '06:45' })
  await r.journal.appendReply('Start it?', undefined, { question: 'Start it?', options: [{ id: 'start', label: 'Start it' }, { id: 'later', label: 'Not now' }], recommended: 'start', expiresInMinutes: 30 })
  const view = await r.host.call('lead/presence/read', { device: window, active: true })
  assert.equal(view.digest, null)
  assert.equal(view.asks.length, 1)
  assert.equal(view.asks[0]!.status, 'open')
  assert.ok(view.asks[0]!.expiresAt! > Date.now())
  assert.deepEqual((await r.host.call('lead/presence/dismiss', { device: window, digest: 'nothing' })).digest, null)
  assert.throws(() => parseLeadPresenceRead({ device: { id: 'bad', label: 'x' }, active: true }), /window:<id> or phone:<id>/)
})

test('a phone may read presence and dismiss its own copy, but the brief setting stays on the desktop', () => {
  assert.equal(PHONE_POLICY.methods['lead/presence/read'], 'read')
  assert.equal(PHONE_POLICY.methods['lead/presence/dismiss'], 'read')
  assert.equal(PHONE_POLICY.methods['lead/brief/read'], 'read')
  assert.equal(PHONE_POLICY.methods['lead/brief/update'], undefined)
  assert.equal(PHONE_POLICY.topics.notices, 'read')
  assert.equal(clientTierFor('lead/presence/read'), null, 'the Lead’s own door does not carry presence')
})

test('#2105: the question an automatic report asks is in the inbox, a phone tap answers it, and every surface reads the same receipt', async t => {
  const r = await rig(t)
  const report = { finding: 'The fourth chat ended before its report.', caveat: 'I read only part of it.', ask: 'Let it read the reason and write a report?',
    options: [{ id: 'read', label: 'Read the reason' }, { id: 'later', label: 'Not now' }], recommended: 'read' }
  await r.journal.appendReply(`${report.finding}\n${report.caveat}\n${report.ask}`, report)
  const id = r.journal.state.messages.at(-1)!.id
  const before = await r.host.call('lead/inbox/read', {})
  assert.deepEqual(before.items.filter(item => item.kind === 'ask').map(item => [item.id, item.title]), [[`ask:${id}`, report.ask]])
  assert.equal(before.needsYou, 1)
  const phone = { id: 'phone:p1', label: 'Jane’s iPhone' }
  t.mock.method(r.host.credentials, 'leadStatus', async () => ({ configured: true, protection: 'synthetic cipher' }))
  t.mock.method(r.host.credentials, 'resolveLead', async () => 'fixture-key')
  await r.host.call('lead/thread/send', { idempotencyKey: 'tap-1', text: 'Not now', ask: id, device: phone })
  const onDesktop = await r.host.call('lead/presence/read', { device: window, active: true })
  const onPhone = await r.host.call('lead/presence/read', { device: phone, active: true })
  const asked = onDesktop.asks.find(one => one.id === id)!
  assert.equal(asked.status, 'answered')
  assert.equal(asked.answer?.by, 'Jane’s iPhone')
  assert.deepEqual(onPhone.asks.find(one => one.id === id), asked, 'the phone and the window read one receipt')
  const after = await r.host.call('lead/inbox/read', {})
  assert.deepEqual(after.items.filter(item => item.kind === 'ask'), [], 'an answered question leaves the inbox')
  await assert.rejects(r.host.call('lead/thread/send', { idempotencyKey: 'tap-2', text: 'Read the reason', ask: id, device: window }),
    (error: Error & { wireCode?: string }) => error.wireCode === 'lead-ask-answered')
})

test('an explicit plain message matching a new question’s option leaves it open', async t => {
  const r = await rig(t)
  const options = [{ id: 'start', label: 'Start it' }, { id: 'later', label: 'Not now' }]
  await r.journal.appendReply('Start the checks?', undefined, { question: 'Start the checks?', options, recommended: 'start' })
  await r.journal.appendReply('Start the release?', undefined, { question: 'Start the release?', options, recommended: 'start' })
  const newer = r.journal.state.messages.at(-1)!.id
  t.mock.method(r.host.credentials, 'leadStatus', async () => ({ configured: true, protection: 'synthetic cipher' }))
  t.mock.method(r.host.credentials, 'resolveLead', async () => 'fixture-key')
  const sent = await r.host.call('lead/thread/send', { idempotencyKey: 'plain-1', text: 'Start it', ask: null, device: window, queue: true })
  assert.equal(r.journal.state.messages.find(message => message.id === sent.messageId)?.text, 'Start it')
  const view = await r.host.call('lead/presence/read', { device: window, active: true })
  assert.equal(view.asks.find(ask => ask.id === newer)?.status, 'open')
})

test('an answer sent again under the same key gets the receipt of the first; another answer is still refused', async t => {
  const r = await rig(t)
  await r.journal.appendReply('Start it?', undefined, { question: 'Start it?', options: [{ id: 'start', label: 'Start it' }, { id: 'later', label: 'Not now' }], recommended: 'start' })
  const id = r.journal.state.messages.at(-1)!.id, phone = { id: 'phone:p1', label: 'Jane’s iPhone' }
  t.mock.method(r.host.credentials, 'leadStatus', async () => ({ configured: true, protection: 'synthetic cipher' }))
  t.mock.method(r.host.credentials, 'resolveLead', async () => 'fixture-key')
  const tap = (over: object = {}) => r.host.call('lead/thread/send', { idempotencyKey: 'tap-1', text: 'Not now', ask: id, device: phone, ...over })
  const answered = (error: Error & { wireCode?: string }) => error.wireCode === 'lead-ask-answered'
  // The connection dropped: the phone asks again while the first is on its way, and once more when it has long arrived.
  const [first, meanwhile] = await Promise.all([tap(), tap()])
  assert.deepEqual(meanwhile, first)
  assert.deepEqual(await tap(), first)
  assert.deepEqual(r.journal.state.messages.filter(message => message.role === 'user').map(message => [message.id, message.text]), [[first.messageId, 'Not now']])
  await assert.rejects(tap({ text: 'Start it' }), answered, 'the same key does not carry another answer')
  await assert.rejects(tap({ idempotencyKey: 'tap-2' }), answered, 'nor is a second tap the first one')
  assert.equal((await r.host.call('lead/presence/read', { device: window })).asks.find(one => one.id === id)?.answer?.option, 'Not now')
})

test('an answer that could not be sent can be sent again under the same key', async t => {
  const r = await rig(t)
  await r.journal.appendReply('Start it?', undefined, { question: 'Start it?', options: [{ id: 'start', label: 'Start it' }, { id: 'later', label: 'Not now' }], recommended: 'start' })
  const id = r.journal.state.messages.at(-1)!.id
  let configured = false
  t.mock.method(r.host.credentials, 'leadStatus', async () => ({ configured, protection: 'synthetic cipher' }))
  t.mock.method(r.host.credentials, 'resolveLead', async () => 'fixture-key')
  const tap = () => r.host.call('lead/thread/send', { idempotencyKey: 'tap-1', text: 'Not now', ask: id, device: window })
  const missing = (error: Error & { wireCode?: string }) => error.wireCode === 'lead-key-missing'
  await assert.rejects(tap(), missing)
  configured = true
  assert.equal((await tap()).messageId, r.journal.state.messages.at(-1)!.id)
})

// #2173: one rule says whether a question is open — the desk's ask states. The Inbox, the window's card, the phone (which
// reads the same `asks`) and the Lead's own work context all follow it; the person talking about something else does not
// close it, and only a newer question of the Lead's replaces it.
test('#2173: an ask stays open in the Inbox past an unrelated message, a newer Lead ask replaces it, and the Lead is told which is open', async t => {
  const r = await rig(t)
  const ask = (question: string) => ({ question, options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }], recommended: 'yes' })
  await r.journal.appendReply('Start the label fix?', undefined, ask('Start the label fix?'))
  const first = r.journal.state.messages.at(-1)!.id
  await r.journal.appendMessage('person-1', 'Also, remind me at five to check the build', 'person')
  const settle = () => new Promise(resolve => setTimeout(resolve, 50))
  await settle()
  const asks = async () => (await r.host.call('lead/inbox/read', {})).items.filter(item => item.kind === 'ask').map(item => item.target)
  assert.deepEqual(await asks(), [first], 'talking about something else leaves the question open in the Inbox')
  let view = await r.host.call('lead/presence/read', { device: window })
  assert.deepEqual(view.asks.map(one => [one.id, one.status]), [[first, 'open']], 'the same state the window and the phone draw')
  let board = await r.host.call('lead/work/list', {})
  assert.deepEqual([board.ask?.id, board.ask?.question], [first, 'Start the label fix?'], 'the Lead reads the open question with its work')
  await r.journal.appendReply('Which project should it go in?', undefined, ask('Which project should it go in?'))
  const second = r.journal.state.messages.at(-1)!.id
  await settle()
  assert.deepEqual(await asks(), [second], 'the newer question takes its place')
  view = await r.host.call('lead/presence/read', { device: window })
  assert.deepEqual(view.asks.map(one => [one.id, one.status, one.replacedBy]), [[first, 'expired', second], [second, 'open', undefined]])
  board = await r.host.call('lead/work/list', {})
  assert.equal(board.ask?.id, second)
  t.mock.method(r.host.credentials, 'leadStatus', async () => ({ configured: true, protection: 'synthetic cipher' }))
  t.mock.method(r.host.credentials, 'resolveLead', async () => 'fixture-key')
  await r.host.call('lead/thread/send', { idempotencyKey: 'tap-1', text: 'Yes', ask: second, device: window })
  await settle()
  assert.deepEqual(await asks(), [], 'an answered question leaves the Inbox')
  assert.equal((await r.host.call('lead/work/list', {})).ask, undefined, 'and the Lead is told nothing is open')
})


test('Lead recap after a cold restart tells a stopped chat apart from a finished chat', async t => {
  const first = await rig(t)
  first.runtime.onSend = null
  const stopped = await first.host.call('session/create', { runtime: first.runtime.info.id, options: { cwd: first.repo.dir } })
  await first.host.call('turn/send', { runtime: first.runtime.info.id, sessionId: stopped.id, input: [{ type: 'text', text: 'Wait' }] })
  await first.host.call('turn/interrupt', { runtime: first.runtime.info.id, sessionId: stopped.id })
  first.runtime.onSend = live => live.finish('Done')
  const finished = await first.host.call('session/create', { runtime: first.runtime.info.id, options: { cwd: first.repo.dir } })
  await first.host.call('turn/send', { runtime: first.runtime.info.id, sessionId: finished.id, input: [{ type: 'text', text: 'Finish' }] })
  for (const id of [stopped.id, finished.id]) {
    const record = first.host.registry.get(first.runtime.info.id, sessionId(String(id)))!
    first.runtime.emit({ type: 'session/started', session: { ...record.session, updatedAt: Date.now() } })
  }
  await first.stop()
  const cold = await rig(t, first)
  let reads = 0
  cold.runtime.readSession = async () => { reads++; throw new Error('the recap must not read a body') }
  const recap = await cold.host.call('lead/presence/read', { device: window, recap: true })
  assert.deepEqual(recap.digest!.items.filter(item => item.ref?.kind === 'chat').map(item => [item.ref?.id, item.kind]).sort(),
    [[`${cold.runtime.info.id}:${stopped.id}`, 'stopped'], [`${cold.runtime.info.id}:${finished.id}`, 'done']].sort())
  assert.equal(reads, 0)
  assert.equal(cold.host.registry.all().length, 0)
})

test('words for the Lead from a browser whose Start work went off while the desk was getting ready are not sent, and it is told why', async t => {
  const r = await rig(t)
  let tiers = ['read', 'run']
  r.host.attachPhoneLink({
    state: () => ({ ...phoneLinkOff, enabled: true, deskName: 'Studio', deskId: 'desk-1', devices: [{ id: 'browser-1', name: 'Jane’s browser', tiers, kind: 'browser', createdAt: 1, lastSeenAt: null, route: null }] }),
    onChange: () => () => {}, refresh: () => {}, signIns: { device: () => null, onDevicesChanged: () => () => {}, publish: () => {} },
  } as unknown as PhoneLinkControl)
  t.mock.method(r.host.credentials, 'leadStatus', async () => { tiers = ['read']; return { configured: true, protection: 'synthetic cipher' } })
  t.mock.method(r.host.credentials, 'resolveLead', async () => 'fixture-key')
  const send = (key: string) => r.host.call('lead/thread/send', { idempotencyKey: key, text: 'Start on the status list', device: { id: 'phone:browser-1', label: 'Jane’s browser' } })
  await assert.rejects(send('browser-1'), { wireCode: 'tierNotGranted' })
  assert.equal(r.journal.state.messages.length, 0)
  t.mock.method(r.host.credentials, 'leadStatus', async () => ({ configured: true, protection: 'synthetic cipher' }))
  tiers = ['read', 'run']
  assert.ok((await send('browser-1')).messageId)
})


for (const delivered of [false, true]) test(`after restart a Lead answer is delivered once with its original key (message reached journal: ${delivered})`, async t => {
  const r = await rig(t, undefined, [], Date.now)
  await r.journal.appendReply('Start it?', undefined, { question: 'Start it?', options: [{ id: 'start', label: 'Start it' }, { id: 'later', label: 'Not now' }], recommended: 'start' })
  const ask = r.journal.state.messages.at(-1)!.id
  const first = { idempotencyKey: 'restart-answer', text: 'Only after council reviews.', ask, device: window }
  assert.ok(await r.host.leadPresence.beforeSend(window, first.text, ask))
  const committed = delivered ? await r.journal.appendMessage(first.idempotencyKey, first.text, 'person') : null
  await r.stop()

  const restarted = await rig(t, r, r.records, Date.now)
  t.mock.method(restarted.host.credentials, 'leadStatus', async () => ({ configured: true, protection: 'synthetic cipher' }))
  t.mock.method(restarted.host.credentials, 'resolveLead', async () => 'fixture-key')
  const receipt = await restarted.host.call('lead/thread/send', first)
  if (committed) assert.deepEqual(receipt, committed)
  assert.deepEqual(await restarted.host.call('lead/thread/send', first), receipt)
  assert.deepEqual(restarted.journal.state.messages.filter(message => message.role === 'user').map(message => message.id), [receipt.messageId])
})

/** The host with Mobile on and an account that keeps what it is asked to send; `pair` lets one more phone in, or a browser. */
const alertRig = async (t: TestContext) => {
  const { host, journal, runtime, repo } = await rig(t)
  const linked: { deviceId: string; name: string; lastSeenAt: null }[] = []
  const status = (): HarnessDeskAccountStatus => ({ status: 'signedIn', account: { name: 'Jane Doe', email: 'dev@example.com', pictureUrl: null },
    desk: { name: 'Test desk', reachable: true }, phones: linked.slice() })
  const sent: SealedPhonePush[] = []
  t.mock.method(host, 'phoneRelayAccount', () => ({
    status: async () => status(), onChange: () => () => {},
    relayAccess: async () => { throw new Error('No relay in this test') },
    createPhoneInvite: async () => { throw new Error('No invites in this test') },
    unlinkPhone: async () => status(), sendPush: async (push: SealedPhonePush) => { sent.push(push); return 'sent' },
  }))
  t.mock.method(host.credentials, 'leadStatus', async () => ({ configured: true, protection: 'synthetic cipher' }))
  t.mock.method(host.credentials, 'resolveLead', async () => 'fixture-key')
  await host.call('app/features/set', { feature: 'mobile', enabled: true })
  const pair = async (name: string, kind: 'phone' | 'browser' = 'phone') => {
    // A browser pairs through the account's relay, which this test has not; the registry writes down which it was.
    const { add } = DeviceRegistry.prototype
    const written = t.mock.method(DeviceRegistry.prototype, 'add', async function (this: DeviceRegistry, device: Device) {
      await add.call(this, kind === 'browser' ? { ...device, kind, agreed: 99 } : device)
    })
    const phone = await PhoneSim.fromCode((await host.call('phone/pairing', {})).url)
    t.after(() => phone.close())
    await phone.open((await host.call('phone/state', {})).port!, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, name)
    for (let i = 0; i < 200 && !(await host.call('phone/state', {})).pending.length; i++) await new Promise(resolve => setTimeout(resolve, 10))
    const [pending] = (await host.call('phone/state', {})).pending
    assert.ok(pending, 'the enrollment reached the desktop')
    await host.call('phone/allow', { id: pending.id, tiers: ['read', 'run'] })
    const welcome = await phone.next(frame => frame.t === 'enroll.ok')
    written.mock.restore()
    if (kind === 'phone') linked.push({ deviceId: phone.id, name, lastSeenAt: null })
    return { phone, key: fromB64u(welcome.pushKey) }
  }
  const ask = async (phone: PhoneSim, method: string, params: object) => {
    const receipt = await phone.request(method, params)
    assert.equal(receipt.ok, true, JSON.stringify(receipt))
  }
  const chat = async (title: string) => {
    const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: repo.dir } })
    await host.call('session/setTitle', { runtime: runtime.info.id, sessionId: session.id, title })
    runtime.onSend = null
    return { id: `${runtime.info.id}:${session.id}`, sessionId: session.id, live: runtime.sessions.get(session.id)! }
  }
  /** The next push, opened with the key of the phone it is for. */
  const read = async (count: number, key: Uint8Array<ArrayBuffer>) => {
    await until(() => sent.length >= count, 5_000, `push ${count} reached the fake account`)
    const push = sent[count - 1]!
    return { to: push.deviceId, ...PushPlaintext.parse(await openPushJson(key, push.deviceId, push)) }
  }
  return { host, journal, runtime, pair, ask, chat, read, sent }
}

test('phone sends through the managed link produce sealed Lead and chat replies for a locked phone', async t => {
  const { host, journal, runtime, pair, ask, chat, read: next, sent } = await alertRig(t)
  const locked = await pair('Locked phone'), open = await pair('Open phone'), writing = await pair('Phone they wrote from')
  locked.phone.close()
  await locked.phone.closedWith()
  const request = (method: string, params: object) => ask(writing.phone, method, params)
  /** What an app in front does whenever the desk says something moved. */
  const inFront = () => ask(open.phone, 'lead/inbox/read', {})
  const read = async (count: number) => {
    const push = await next(count * 2 - 1, locked.key), same = await next(count * 2, writing.key)
    assert.deepEqual([push.to, same.to], [locked.phone.id, writing.phone.id], 'every phone but the one in front')
    assert.equal(same.body, push.body)
    return push
  }

  await host.call('lead/settings/update', { expectedRevision: journal.state.seq, name: 'lex' })
  await request('lead/thread/send', { idempotencyKey: 'phone-started', text: 'Is the build ready?' })
  assert.equal(journal.state.messages.findLast(message => message.role === 'user')?.surface, 'phone')
  await journal.appendModelReply('**Ready** to try.\nMore details are in the thread.')
  await inFront()
  const lead = await read(1)
  assert.deepEqual([lead.kind, lead.title, lead.body, lead.deep], ['message', 'Lex', 'Ready to try.', 'lead'])
  await journal.appendMessage('job-finished', 'Report back on the build', 'automatic')
  await journal.appendModelReply('The background check finished.')
  await inFront()
  assert.equal((await read(2)).body, 'The background check finished.')

  const { id, sessionId, live } = await chat('Build notes')
  await request('workspace/session/send', { id: id, key: 'phone-chat-send', text: 'What changed?' })
  live.finish('**One** check changed.\nHere is the rest.')
  await inFront()
  const reply = await read(3)
  assert.deepEqual([reply.kind, reply.title, reply.body, reply.deep], ['message', 'Build notes', 'One check changed.', `chat:${id}`])

  await host.call('turn/send', { runtime: runtime.info.id, sessionId, input: [{ type: 'text', text: 'Check again' }] })
  live.answer('This answer stays on the desk.')
  await request('workspace/session/send', { id: id, key: 'phone-chat-fails', text: 'Try once more' })
  live.fail('Private failure detail')
  await inFront()
  const failed = await read(4)
  assert.deepEqual([failed.kind, failed.body, failed.deep], ['message', 'The turn failed.', reply.deep])

  await request('workspace/session/send', { id: id, key: 'phone-chat-stop', text: 'Run another check' })
  // This runtime reports a clean completion even though the person stopped it.
  t.mock.method(live, 'interrupt', async () => { live.answer('Stopped work should not push.') })
  await host.call('turn/interrupt', { runtime: runtime.info.id, sessionId })
  // Another Lead answer provides a positive delivery boundary for the chat suppressions.
  await journal.appendModelReply('The build is still ready.')
  await inFront()
  assert.equal((await read(5)).deep, 'lead')
  assert.equal(sent.length, 10)
})

// A phone's connection outlives its app on the screen, so an open connection is not somebody looking.
test('a phone put away with its connection still open is told of an answer', async t => {
  const { journal, pair, ask, chat, read, sent } = await alertRig(t)
  const { phone, key } = await pair('Phone in a pocket')
  await ask(phone, 'lead/thread/send', { idempotencyKey: 'phone-asks', text: 'Is the build ready?' })
  await journal.appendModelReply('Ready to try.')
  const lead = await read(1, key)
  assert.deepEqual([lead.kind, lead.body, lead.deep], ['message', 'Ready to try.', 'lead'])
  const { id, live } = await chat('Build notes')
  await ask(phone, 'workspace/session/send', { id, key: 'phone-asks-chat', text: 'What changed?' })
  live.finish('One check changed.')
  const reply = await read(2, key)
  assert.deepEqual([reply.kind, reply.title, reply.body, reply.deep], ['message', 'Build notes', 'One check changed.', `chat:${id}`])
  assert.equal(sent.length, 2)
})

test('no phone is told of an answer somebody is looking at in a window, in a browser or on the phone they wrote from, nor of a chat once that switch is off', async t => {
  const { host, journal, pair, ask, chat, read, sent } = await alertRig(t)
  const { phone, key } = await pair('Phone in a pocket'), browser = await pair('A browser', 'browser')
  const { id, live } = await chat('Build notes')
  const send = (name: string) => ask(phone, 'workspace/session/send', { id, key: `phone-chat-${name}`, text: 'What changed?' })
  /** A Lead answer is let through each time: what comes before it was not. */
  const onlyTheLead = async (count: number, words: string) => {
    await journal.appendModelReply(words)
    const push = await read(count, key)
    assert.deepEqual([push.deep, push.body], ['lead', words])
    assert.equal(sent.length, count)
  }
  await ask(phone, 'lead/thread/send', { idempotencyKey: 'phone-asks', text: 'Is the build ready?' })
  await send('window')
  live.finish('Seen in a window.')
  await host.call('app/looking', { at: `chat:${id}`, idleMs: 0 })
  await onlyTheLead(1, 'First.')

  await send('browser')
  live.finish('Seen in a browser.')
  await ask(browser.phone, 'workspace/session/opened', { id })
  await new Promise(resolve => setTimeout(resolve, 400))
  assert.equal(sent.length, 1, 'a browser shows it')

  await send('front')
  live.finish('Seen where it was asked.')
  await ask(phone, 'lead/inbox/read', {})
  await new Promise(resolve => setTimeout(resolve, 400))
  assert.equal(sent.length, 1, 'the phone itself shows it')

  await host.call('app/state/set', { patch: { systemNotifications: { enabled: false } } })
  await send('mac-off')
  live.finish('The Mac shows nothing of its own.')
  // It shows the chat too, and was last used a minute before the words were sent from the phone.
  await host.call('app/looking', { at: `chat:${id}`, idleMs: 60_000 })
  assert.equal((await read(2, key)).body, 'The Mac shows nothing of its own.')
  await host.call('app/state/set', { patch: { systemNotifications: { phoneChats: false } } })
  await send('switched-off')
  live.finish('Nobody asked for this.')
  await onlyTheLead(3, 'Second.')
})

test('the Lead is told that a browser asked as it was before, and its answer to one alerts no phone', async t => {
  const { host, journal, pair, ask, read, sent } = await alertRig(t)
  const { phone, key } = await pair('Phone in a pocket'), browser = await pair('A browser', 'browser')
  await ask(browser.phone, 'lead/thread/send', { idempotencyKey: 'browser-asks', text: 'Is the build ready?' })
  assert.equal(journal.state.messages.findLast(message => message.role === 'user')?.surface, 'phone', 'the line that names a phone or a browser')
  await journal.appendModelReply('Ready to try.')
  await new Promise(resolve => setTimeout(resolve, 2_200))
  assert.equal(sent.length, 0)
  await ask(phone, 'lead/thread/send', { idempotencyKey: 'phone-asks', text: 'And the notes?' })
  await journal.appendModelReply('Those too.')
  assert.equal((await read(1, key)).body, 'Those too.')
  await host.call('lead/thread/send', { idempotencyKey: 'window-asks', text: 'Thanks.', device: { id: 'window:one', label: 'This Mac' } })
  await journal.appendModelReply('You are welcome.')
  await new Promise(resolve => setTimeout(resolve, 2_200))
  assert.equal(sent.length, 1)
})
