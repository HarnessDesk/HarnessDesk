import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import test, { type TestContext } from 'node:test'
import { createLeadJournal, type LeadJournalRecord, type LeadPermissionContext } from '@harnessdesk/lead'
import { clientTierFor, parseLeadPresenceRead, sessionId } from '@harnessdesk/protocol'
import { PHONE_POLICY, phoneLinkOff, type PhoneLinkControl } from '../src/phone-link.js'
import { evidenceDesk } from './fixtures/evidence-desk.js'

/** The real host and its context with a journaled Lead; no child, model or vendor traffic. */
const rig = async (t: TestContext, previous?: { stateDir: string; repo: Awaited<ReturnType<typeof evidenceDesk>>['repo']; statePath: string }) => {
  const { StateStore } = await import('../src/index.js')
  const { tempDir } = await import('./scratch.js')
  const statePath = previous?.statePath ?? `${tempDir('hd-lead-presence-state-')}/state.json`
  const desk = await evidenceDesk(t, { leadEnabled: true, state: new StateStore(statePath) }, previous)
  const project = { id: 'project-demo', path: await realpath(desk.repo.dir) }
  const records: LeadJournalRecord[] = []
  const journal = await createLeadJournal({ read: async () => [], append: async record => { records.push(record) } })
  await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  await journal.updateBudget({ version: 1, type: 'initialize', logicalGoalId: 'ordinary-delegation', now: Date.now(), caps: { usdMicros: 100000, rounds: 3 }, freshnessMs: 60000 })
  const context = (): LeadPermissionContext => ({ desk: journal.state.policy!, projectPolicy: null, project, approved: null, budget: null, now: Date.now(), policyInterpretation: 'idle' })
  const service = desk.host.createLeadService({ journal, project, prices: {},
    resolveTool: async () => ({ project, runId: null, start: null, stepId: null, context: context() }),
    freezePlan: async proposal => proposal, readEvidence: async () => { throw new Error('unused') },
    probeRuntime: async () => ({ supported: true }),
    createSupervisor: () => ({ live: false, ensure: async () => {}, send: async () => ({ status: 'completed', text: '' }), stop: async () => {}, ownershipWithdrawn() {} }),
  })
  await service.setEnabled(true)
  return { ...desk, journal, statePath }
}
const window = { id: 'window:main', label: 'Desktop' }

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
