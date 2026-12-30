import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createLeadJournal, type LeadJournalRecord } from '@harnessdesk/lead'
import { PhoneLinkService, type PhoneLinkOptions } from '@harnessdesk/phone-link'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import { parseClientMessage, ValidationError, LEAD_LIMITS, NO_MODELS_AVAILABLE, NoModelsAvailableError, parseLeadAcceptanceContract, type PhoneLinkState, type WireNotification } from '@harnessdesk/protocol'
import { Logger } from '../src/log.js'
import { dispatch, type HostContext } from '../src/methods/index.js'
import { PHONE_POLICY, phoneLinkOff, phoneResult, startPhoneLink, type PhoneLinkControl } from '../src/phone-link.js'

test('repeat history, repeat controls and direct limit raises require their own phone tiers', () => {
  assert.equal(PHONE_POLICY.methods['lead/schedule/read'], 'read')
  assert.equal(PHONE_POLICY.methods['lead/context/read'], 'read')
  assert.equal(PHONE_POLICY.methods['lead/repeat/control'], 'run')
  assert.equal(PHONE_POLICY.methods['lead/budget/raise'], 'answer')
  assert.equal(PHONE_POLICY.methods['lead/thread/read'], 'read')
  assert.equal(PHONE_POLICY.methods['lead/card/decide'], 'answer')
  assert.equal(PHONE_POLICY.methods['lead/settings/update'], undefined)
  assert.equal(PHONE_POLICY.methods['lead/mentionBudget/read'], undefined)
  assert.equal(PHONE_POLICY.methods['lead/mentionBudget/configure'], undefined)
  assert.equal(PHONE_POLICY.methods['lead/spendLimit/set'], 'answer')
  // The phone reads the autonomy table and flips a switch; it never edits the rules or a deadline.
  assert.equal(PHONE_POLICY.methods['lead/autonomy/read'], 'read')
  assert.equal(PHONE_POLICY.methods['lead/autonomy/set'], 'answer')
  for (const method of ['lead/rules/read', 'lead/rules/update', 'lead/deadline/set']) assert.equal(PHONE_POLICY.methods[method], undefined, method)
})

const project = { id: 'demo', path: '/workspace/demo' }
const contract = parseLeadAcceptanceContract({ version: 1, revision: 1, digest: 'a'.repeat(64), goal: 'Inspect the check', project,
  policyRevision: 1, steps: [{ id: 'work', title: 'Review work', flow: 'lead-reviewed-result', sourceRevision: 'recipe-1', variables: {}, attendance: 'attended',
    assignments: [{ role: 'implement', agent: 'builder', seat: { runtime: 'fixture', model: 'fixture-model' }, ceiling: 'edit' }] }],
  assertions: [{ id: 'unit', kind: 'check', description: 'Tests pass' }, { id: 'review', kind: 'review', description: 'Review approves' }, { id: 'blockers', kind: 'blocking-findings', description: 'No blockers' }], caps: { usdMicros: 100000, rounds: 5 } })
const plan = { version: 1 as const, id: 'plan', revision: 1, type: 'plan' as const, contractDigest: contract.digest, contract }
const planClick = { version: 1 as const, cardId: 'plan', cardType: 'plan' as const, expectedRevision: 1, contractDigest: contract.digest, choice: 'approve' as const }

/** The desk's Lead, over real controls and a fake model, reachable the way the host reaches it. */
const desk = async () => {
  const performed: unknown[] = []
  const presenceCalls: { method: string; device: unknown }[] = []
  const sends: Record<string, unknown>[] = []
  const screenCalls: { method: string; params: unknown }[] = []
  let personActions: any[] = [{ kind: 'worker-approval', id: 'worker', runId: 'run', role: 'code reviewer', request: 'read the git log', choices: ['yes-once', 'yes-goal', 'no'] }, { kind: 'check', id: 'check', runId: 'run', name: 'verify', command: 'node --test' }]
  const records: LeadJournalRecord[] = []
  const journal = await createLeadJournal({ async read() { return records }, async append(record: LeadJournalRecord) { records.push(record) } })
  await journal.setPolicy({ version: 1, revision: 1, mode: 'default', rules: [] })
  await journal.updateBudget({ version: 1, type: 'initialize', now: 100, logicalGoalId: 'logical', caps: contract.caps, freshnessMs: 1000 })
  const broadcasters = new Set<(n: WireNotification) => void>()
  const { LeadControls } = await import('../src/lead/controls.js')
  const controls = new LeadControls({
    journal, project, model: 'fixture-model', now: () => 100, nextId: () => `card-${Math.random()}`,
    service: { async status() { return { configured: true, protection: 'synthetic' } }, async setKey() {}, async deleteKey() {}, async assertPublic() {},
      async send() { return { status: 'completed', text: 'Ready to inspect' } } },
    push: (notification: WireNotification) => broadcasters.forEach(f => f(notification)),
    decidePerson: async () => {}, decideResult: async () => {},
    revokeApproval: async (input: any) => journal.revokeWorkerApproval(input.id, input.contractDigest),
    readPersonActions: async () => journal.state.contract ? personActions : [], performAction: async (input: any) => { if (!personActions.some(one => one.id === input.id)) throw Object.assign(new Error('stale'), { wireCode: 'lead-card-stale' }); performed.push({ id: input.id, choice: input.choice }); personActions = personActions.filter(one => one.id !== input.id) },
  } as never)
  let attached: PhoneLinkControl | null = null
  const ctx = {
    phone: { alerts: (device: string, report?: any) => attached!.alerts(device, report), state: () => attached?.state() ?? phoneLinkOff, pairing: () => attached!.pairing(), allow: (...a: never[]) => (attached!.allow as any)(...a),
      deny: (id: string) => attached!.deny(id), revoke: (d: string) => attached!.revoke(d), setTiers: (d: string, tiers: never) => attached!.setTiers(d, tiers) },
    screen: {
      state: async (p: unknown) => { screenCalls.push({ method: 'state', params: p }); return { enabled: true, available: true, permissions: { screenRecording: true, accessibility: true }, allowed: true, session: null } },
      windows: async (p: unknown) => { screenCalls.push({ method: 'windows', params: p }); return { windows: [] } },
      input: async (p: unknown) => { screenCalls.push({ method: 'input', params: p }); return {} },
      stop: async (p: unknown) => { screenCalls.push({ method: 'stop', params: p }); return { restored: false } },
    },
    leadPresence: { read: async (device: unknown) => { presenceCalls.push({ method: 'read', device }); return { version: 1, digest: null, asks: [], brief: { enabled: false, at: '07:30' } } },
      dismiss: async (device: unknown) => { presenceCalls.push({ method: 'dismiss', device }); return { version: 1, digest: null, asks: [], brief: { enabled: false, at: '07:30' } } } },
    leadApprovalRevoke: (p: any) => controls.revokeApproval(p), leadActionPerform: (p: unknown) => (controls as any).perform(p), leadThreadRead: () => controls.readThread(), leadThreadSend: (p: unknown) => { sends.push(p as Record<string, unknown>); return controls.send(p as never) }, leadCardDecide: (p: unknown) => controls.decide(p as never),
    leadSettingsRead: () => controls.readSettings(), leadSettingsUpdate: (p: unknown) => controls.updateSettings(p as never), leadSpendLimitSet: (p: unknown) => controls.setSpendLimit(p as never),
    leadStop: (p: unknown) => controls.stop(p as never), leadResume: (p: unknown) => controls.resume(p as never),
  } as unknown as HostContext
  const host = {
    call: (method: string, params: unknown) => dispatch(ctx, method as never, params as never),
    addBroadcaster: (f: (n: WireNotification) => void) => { broadcasters.add(f); return () => { broadcasters.delete(f) } },
    attachPhoneLink: (control: PhoneLinkControl) => { attached = control },
  }
  return { host, journal, controls, ctx, performed, presenceCalls, sends, screenCalls, broadcast: (n: WireNotification) => broadcasters.forEach(f => f(n)) }
}

const rig = async (name: string | (() => string) = 'Test desk', account?: import('../src/phone-link.js').PhoneRelayAccount, leadOn?: () => boolean) => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-server-'))
  const d = await desk()
  const running = await startPhoneLink(d.host as never, new Logger('test', { console: false }), { home, host: '127.0.0.1', includeLoopback: true, name, ...(account ? { account } : {}), ...(leadOn ? { leadOn } : {}) })
  const pair = async (tiers?: readonly import('@harnessdesk/protocol').PhoneTier[]) => {
    const code = await running.control.pairing()
    const phone = await PhoneSim.fromCode(code.url)
    await phone.open(running.service.port, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
    for (let i = 0; i < 200 && running.control.state().pending.length === 0; i++) await new Promise(r => setTimeout(r, 10))
    running.control.allow(running.control.state().pending[0]!.id, tiers)
    await phone.next(m => m.t === 'enroll.ok')
    return phone
  }
  return { ...d, running, pair, done: async () => { await running.close(); await rm(home, { recursive: true, force: true }) } }
}

test('phone response filtering does not remove coincident fields from other domains', () => {
  const value = { recordedStepInFlight: true, other: 'synthetic' }
  assert.deepEqual(phoneResult('workspace/read', value), value)
})

test('phone receives the old Lead reply state without the desktop-only fields', async () => {
  const s = await rig()
  try {
    await s.journal.stop(); await s.journal.runStopEffects(async () => {}); await s.controls.idle()
    const host = s.host as { call: (method: string, params: unknown) => Promise<unknown> }
    const call = host.call, waiting = { messages: [{ id: 'next', text: 'Typed on the computer', at: 1, rev: 0 }] }
    host.call = async (method, params) => {
      const result = await call(method, params)
      return method === 'lead/thread/read' ? { ...result as object, recordedStepInFlight: true, waiting } : result
    }
    const phone = await s.pair()
    const read = await phone.request('lead/thread/read', {})
    assert.equal(read.ok, true)
    assert.equal(read.result.requestInFlight, false)
    assert.equal('recordedStepInFlight' in read.result, false)
    assert.equal('waiting' in read.result, false)
    const view = await s.controls.readThread()
    s.broadcast({ method: 'lead/changed', params: { ...view, recordedStepInFlight: true, waiting } } as never)
    const event = await phone.next(m => m.t === 'evt' && m.topic === 'lead')
    assert.equal(event.data.requestInFlight, false)
    assert.equal('recordedStepInFlight' in event.data, false)
    assert.equal('waiting' in event.data, false)
    phone.close()
  } finally { await s.done() }
})

test('a paired phone reads and writes the Lead thread and gets its changes live', async () => {
  const s = await rig()
  try {
    const phone = await s.pair()
    const sent = await phone.request('lead/thread/send', { idempotencyKey: 'phone-1', text: 'Inspect the check' })
    assert.equal(sent.ok, true, JSON.stringify(sent))
    await s.controls.idle()
    const read = await phone.request('lead/thread/read')
    assert.deepEqual(read.result.thread.messages.map((m: any) => m.text), ['Inspect the check', 'Ready to inspect'])
    const changed = await phone.next(m => m.t === 'evt' && m.topic === 'lead')
    assert.equal(changed.data.version, 1)
    assert.ok(changed.seq >= 1)
    phone.close()
  } finally { await s.done() }
})

test('a phone that asks for its message to wait is refused as before: it cannot show what waits', async () => {
  const s = await rig()
  try {
    const host = s.host as { call: (method: string, params: unknown) => Promise<unknown> }, call = host.call, sent: unknown[] = []
    host.call = async (method, params) => { if (method === 'lead/thread/send') sent.push(params); return call(method, params) }
    const phone = await s.pair()
    assert.equal((await phone.request('lead/thread/send', { idempotencyKey: 'phone-1', text: 'Inspect the check', queue: true })).ok, true)
    await s.controls.idle()
    assert.equal(sent.length, 1); assert.equal('queue' in (sent[0] as object), false)
    phone.close()
  } finally { await s.done() }
})

test('a phone decides a card, and a stale decision is refused with the Lead’s own code', async () => {
  const s = await rig()
  try {
    const phone = await s.pair()
    await s.journal.offerCard(plan)
    const stale = await phone.request('lead/card/decide', { ...planClick, expectedRevision: 0 })
    assert.equal(stale.ok, false)
    assert.equal(stale.error.code, 'lead-card-stale')
    const decided = await phone.request('lead/card/decide', planClick)
    assert.equal(decided.ok, true, JSON.stringify(decided))
    const again = await phone.request('lead/card/decide', planClick)
    assert.equal(again.error.code, 'lead-card-decided')
    phone.close()
  } finally { await s.done() }
})

test('a phone cannot reach settings, the window, or anything the table leaves out', async () => {
  const s = await rig()
  try {
    const phone = await s.pair()
    for (const method of ['lead/settings/update', 'phone/state', 'phone/allow', 'phone/revoke', 'phone/pairing', 'flow/start-goal', 'session/start', 'host/hello', 'host/clock', 'approval/respond', 'evidence/check/run', 'simulator/frame', 'simulator/tap', 'app/unsent/get', 'app/unsent/keep']) {
      const reply = await phone.request(method, {})
      assert.equal(reply.error.code, 'notOnPhoneSurface', method)
    }
    const bad = await phone.request('lead/thread/send', { text: 7 })
    assert.equal(bad.error.code, 'badRequest')
    phone.close()
  } finally { await s.done() }
})

test('the window sees who is waiting and can remove a phone, which ends its session', async () => {
  const s = await rig()
  try {
    const states: PhoneLinkState[] = []
    s.running.control.onChange(() => states.push(s.running.control.state()))
    const phone = await s.pair()
    assert.ok(states.some(state => state.pending.length === 1))
    const state = await dispatch(s.ctx, 'phone/state', {})
    assert.equal(state.devices.length, 1)
    assert.equal(state.devices[0]!.name, 'Jane’s phone')
    assert.equal(JSON.stringify(state).includes('pushKey'), false)
    const after = await dispatch(s.ctx, 'phone/revoke', { device: state.devices[0]!.id })
    assert.equal(after.devices.length, 0)
    assert.equal((await phone.closedWith()).code, 4423)
  } finally { await s.done() }
})

test('Disconnect on a phone removes that phone from the desk, and only that phone', async () => {
  const s = await rig()
  try {
    assert.equal(PHONE_POLICY.methods['phone/unpair'], 'read')
    const first = await s.pair()
    const kept = s.running.control.state().devices[0]!
    const second = await s.pair()
    const leaving = s.running.control.state().devices.find(device => device.id !== kept.id)!
    // Whatever the phone names, the link names the caller: the second phone removes itself and nobody else.
    const reply = second.request('phone/unpair', { device: { id: `phone:${kept.id}`, label: 'Spoofed' } }).catch(() => null)
    assert.equal((await second.closedWith()).code, 4423)
    await reply
    const after = s.running.control.state()
    assert.deepEqual(after.devices.map(device => device.id), [kept.id])
    assert.equal(after.devices.some(device => device.id === leaving.id), false)
    const still = await first.request('lead/thread/read')
    assert.equal(still.ok, true, JSON.stringify(still))
    // The window has its own Remove; without a phone's name the call is refused.
    await assert.rejects(dispatch(s.ctx, 'phone/unpair', {}), (error: { wireCode?: string }) => error.wireCode === 'badInput')
    first.close()
  } finally { await s.done() }
})

test('a phone/unpair that would remove nothing is refused, not answered as done', async () => {
  const s = await rig()
  try {
    const phone = await s.pair()
    const before = s.running.control.state().devices.map(device => device.id)
    // The window can name any id it likes; one the desk does not hold removes nothing, and says so.
    await assert.rejects(dispatch(s.ctx, 'phone/unpair', { device: { id: 'phone:gone', label: 'Phone' }, phone: 'not-a-paired-phone' }),
      (error: { wireCode?: string; message?: string }) => error.wireCode === 'badInput' && /not paired/.test(error.message ?? ''))
    assert.deepEqual(s.running.control.state().devices.map(device => device.id), before)
    const still = await phone.request('lead/thread/read')
    assert.equal(still.ok, true, JSON.stringify(still))
    phone.close()
  } finally { await s.done() }
})

test('Disconnect on a phone also removes its account link', async () => {
  const unlinked: string[] = []
  const status = { status: 'signedIn', desk: { name: 'Studio Mac', reachable: false }, phones: [] } as unknown as import('@harnessdesk/protocol').HarnessDeskAccountStatus
  const account: import('../src/phone-link.js').PhoneRelayAccount = {
    status: async () => status,
    onChange: () => () => {},
    relayAccess: async () => { throw new Error('not used') },
    createPhoneInvite: async () => { throw new Error('not used') },
    unlinkPhone: async id => { unlinked.push(id); return status },
    sendPush: async () => 'sent' as const,
  }
  const s = await rig('Test desk', account)
  try {
    const phone = await s.pair()
    const id = s.running.control.state().devices[0]!.id
    const reply = phone.request('phone/unpair', {}).catch(() => null)
    assert.equal((await phone.closedWith()).code, 4423)
    await reply
    for (let i = 0; i < 300 && unlinked.length === 0; i++) await new Promise(r => setTimeout(r, 10))
    assert.deepEqual(unlinked, [id])
    assert.deepEqual(s.running.control.state().devices, [])
  } finally { await s.done() }
})

test('with the phone link off, the window is told so', async () => {
  const d = await desk()
  const state = await dispatch(d.ctx, 'phone/state', {})
  assert.equal(state.enabled, false)
  assert.deepEqual(state.devices, [])
  assert.deepEqual(state.usedCodes, [])
  assert.deepEqual(state.replacedCodes, [])
})

test('the window learns a code was used when a phone shows it, before it is asked to allow the phone, whatever the answer', async () => {
  const s = await rig()
  try {
    const states: PhoneLinkState[] = []
    s.running.control.onChange(() => states.push(s.running.control.state()))
    const code = await dispatch(s.ctx, 'phone/pairing', {})
    assert.deepEqual((await dispatch(s.ctx, 'phone/state', {})).usedCodes, [])
    const phone = await PhoneSim.fromCode(code.url)
    // The id names the code to the window only: the phone's offer does not carry it.
    assert.equal(JSON.stringify(phone.offer).includes(code.id), false)
    await phone.open(s.running.service.port, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
    for (let i = 0; i < 200 && s.running.control.state().pending.length === 0; i++) await new Promise(r => setTimeout(r, 10))
    const asking = states.findIndex(state => state.pending.length > 0)
    assert.ok(asking > 0)
    assert.deepEqual(states.slice(0, asking).map(state => state.usedCodes), [[code.id]])
    assert.ok(states.slice(asking).every(state => state.usedCodes.includes(code.id)))
    await dispatch(s.ctx, 'phone/deny', { id: s.running.control.state().pending[0]!.id })
    assert.deepEqual((await dispatch(s.ctx, 'phone/state', {})).usedCodes, [code.id])
    const next = await dispatch(s.ctx, 'phone/pairing', {})
    assert.notEqual(next.id, code.id)
    assert.deepEqual((await dispatch(s.ctx, 'phone/state', {})).usedCodes, [code.id])
    phone.close()
  } finally { await s.done() }
})

test('the window hears that a waiting phone left, and an Allow then answers with the phone still waiting and not paired', async () => {
  const s = await rig()
  try {
    const code = await dispatch(s.ctx, 'phone/pairing', {})
    const phone = await PhoneSim.fromCode(code.url)
    await phone.open(s.running.service.port, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
    const pending = () => s.running.control.state().pending
    for (let i = 0; i < 200 && pending().length === 0; i++) await new Promise(r => setTimeout(r, 10))
    assert.equal('left' in pending()[0]!, false)
    phone.close()
    for (let i = 0; i < 200 && !pending()[0]?.left; i++) await new Promise(r => setTimeout(r, 10))
    const after = await dispatch(s.ctx, 'phone/allow', { id: pending()[0]!.id })
    assert.deepEqual([after.devices.length, after.pending.map(one => one.left)], [0, ['away']])
    assert.equal('codeExpiresAt' in after.pending[0]!, false)
  } finally { await s.done() }
})

test('a refused phone shows in the window\'s state, with its name and why, and never in a phone\'s reach', async () => {
  const s = await rig()
  try {
    assert.deepEqual((await dispatch(s.ctx, 'phone/state', {})).refusals, [])
    const states: PhoneLinkState[] = []
    s.running.control.onChange(() => states.push(s.running.control.state()))
    const code = await dispatch(s.ctx, 'phone/pairing', {})
    await dispatch(s.ctx, 'phone/pairing', {})
    const stale = await PhoneSim.fromCode(code.url)
    await stale.open(s.running.service.port, stale.offer!.deskPub)
    await stale.enroll(stale.offer!.enroll, 'Jane Doe’s phone')
    assert.equal((await stale.next(m => m.t === 'error')).reason, 'code-rejected')
    for (let i = 0; i < 100 && (await dispatch(s.ctx, 'phone/state', {})).refusals.length === 0; i++) await new Promise(r => setTimeout(r, 10))
    const state = await dispatch(s.ctx, 'phone/state', {})
    assert.deepEqual(state.refusals.map(({ reason, name }) => ({ reason, name })), [{ reason: 'code-expired', name: 'Jane Doe’s phone' }])
    assert.ok(states.some(entry => entry.refusals.length === 1))
    const text = JSON.stringify(state.refusals)
    assert.equal(text.includes(code.url), false)
    assert.equal(text.includes(stale.offer!.enroll), false)
    assert.equal(text.includes('127.0.0.1'), false)
    // A paired phone cannot read the list, and the table has no method for it.
    const phone = await s.pair()
    assert.equal(PHONE_POLICY.methods['phone/state'], undefined)
    assert.equal((await phone.request('phone/state', {})).error.code, 'notOnPhoneSurface')
    // Pairing cleared it.
    assert.deepEqual((await dispatch(s.ctx, 'phone/state', {})).refusals, [])
    phone.close()
  } finally { await s.done() }
})

test('a new code retires the older one on the host, and every window hears it', async () => {
  const s = await rig()
  try {
    const states: PhoneLinkState[] = []
    const code = await dispatch(s.ctx, 'phone/pairing', {})
    s.running.control.onChange(() => states.push(s.running.control.state()))
    assert.deepEqual((await dispatch(s.ctx, 'phone/state', {})).replacedCodes, [])
    const next = await dispatch(s.ctx, 'phone/pairing', {})
    assert.deepEqual((await dispatch(s.ctx, 'phone/state', {})).replacedCodes, [code.id])
    assert.ok(states.some(state => state.replacedCodes.includes(code.id)))
    assert.equal((await dispatch(s.ctx, 'phone/state', {})).replacedCodes.includes(next.id), false)
    const phone = await PhoneSim.fromCode(code.url)
    await phone.open(s.running.service.port, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
    assert.equal((await phone.next(m => m.t === 'error')).code, 4401)
    phone.close()
  } finally { await s.done() }
})

for (const choice of ['yes-once', 'yes-goal', 'no', 'run']) test(`paired phone performs person action ${choice} and replays are refused`, async () => {
  const s = await rig()
  try {
    await s.journal.offerCard(plan); await s.controls.decide(planClick)
    const phone = await s.pair()
    const params = { id: choice === 'run' ? 'check' : 'worker', contractDigest: contract.digest, choice }
    assert.equal((await phone.request('lead/action/perform', { ...params, choice: 'always' })).error.code, 'badRequest')
    const reply = await phone.request('lead/action/perform', params)
    assert.equal(reply.ok, true, JSON.stringify(reply))
    assert.deepEqual(s.performed, [{ id: params.id, choice }])
    assert.equal((await phone.request('lead/action/perform', params)).error.code, 'lead-card-stale')
    const device = s.running.control.state().devices[0]!
    await s.running.control.revoke(device.id)
    assert.equal((await phone.closedWith()).code, 4423)
    phone.close()
  } finally { await s.done() }
})

test('paired phone reads saved approvals and revokes through the answer tier', async () => {
  const s = await rig()
  try {
    await s.journal.offerCard(plan); await s.controls.decide(planClick)
    await s.journal.saveWorkerApproval({ id: 'rule-demo', contractDigest: contract.digest, goalStartedSeq: s.journal.state.goalStartedSeq,
      key: { kind: 'fileChange', path: project.path + '/demo.ts' }, target: '/workspace/demo/demo.ts', count: 0 })
    await s.journal.useWorkerApproval('rule-demo', () => true, async () => {}, '+export const demo = 2')
    const auditId = s.journal.state.workerApprovals[0]!.entries![0]!.id
    const phone = await s.pair()
    const read = await phone.request('lead/thread/read', {})
    assert.deepEqual(read.result.savedApprovals, [{ id: 'rule-demo', target: '/workspace/demo/demo.ts', count: 1, entries: [{ id: auditId, number: 1, diff: '+export const demo = 2' }] }])
    assert.equal(read.result.thread.messages.some((message: any) => message.approval), false)
    assert.equal(read.result.personActions[0].choices.includes('yes-goal'), true)
    assert.equal(PHONE_POLICY.methods['lead/approval/revoke'], 'answer')
    const revoked = await phone.request('lead/approval/revoke', { id: 'rule-demo', contractDigest: contract.digest })
    assert.equal(revoked.ok, true, JSON.stringify(revoked))
    assert.deepEqual(revoked.result.savedApprovals, [])
    assert.deepEqual(revoked.result.revokedApprovals, read.result.savedApprovals)
    assert.equal(s.journal.state.workerApprovals[0]!.revoked, true)
    phone.close()
  } finally { await s.done() }
})

test('a paired phone sets the spending limit with Answer, but never reaches the settings that hold permissions and keys', async () => {
  const s = await rig()
  try {
    const policy = s.journal.state.policy, rounds = s.journal.state.budget!.caps.rounds
    const phone = await s.pair()
    const off = await phone.request('lead/spendLimit/set', { usdMicros: null, expectedRevision: s.journal.state.seq })
    assert.equal(off.ok, true, JSON.stringify(off))
    assert.equal(off.result.settings.spendLimitUsdMicros, null)
    assert.deepEqual(s.journal.state.budget!.caps, { usdMicros: LEAD_LIMITS.maxUsdMicros, rounds })
    const stale = await phone.request('lead/spendLimit/set', { usdMicros: 2_000_000, expectedRevision: 0 })
    assert.equal(stale.error.code, 'lead-revision-stale')
    for (const params of [{ usdMicros: 0, expectedRevision: s.journal.state.seq }, { usdMicros: 2_000_000, expectedRevision: s.journal.state.seq, rounds: 99 }])
      assert.equal((await phone.request('lead/spendLimit/set', params)).ok, false, JSON.stringify(params))
    const settings = await phone.request('lead/settings/update', { expectedRevision: s.journal.state.seq, caps: { usdMicros: 1, rounds: 1 } })
    assert.equal(settings.error.code, 'notOnPhoneSurface')
    assert.deepEqual(s.journal.state.policy, policy)
    assert.equal(s.journal.state.budget!.caps.rounds, rounds)
    phone.close()
    const reader = await s.pair(['read', 'run'])
    assert.equal((await reader.request('lead/spendLimit/set', { usdMicros: 2_000_000, expectedRevision: s.journal.state.seq })).error.code, 'tierNotGranted')
    assert.deepEqual(s.journal.state.spendLimit, { usdMicros: null })
    reader.close()
  } finally { await s.done() }
})

test('a paired phone without answer authority cannot save or revoke goal approvals', async () => {
  const s = await rig()
  try {
    await s.journal.offerCard(plan); await s.controls.decide(planClick)
    const phone = await s.pair(['read', 'run'])
    for (const [method, params] of [['lead/action/perform', { id: 'worker', contractDigest: contract.digest, choice: 'yes-goal' }], ['lead/approval/revoke', { id: 'rule-demo', contractDigest: contract.digest }]] as const) {
      const reply = await phone.request(method, params)
      assert.equal(reply.error.code, 'tierNotGranted')
    }
    assert.deepEqual(s.performed, []); assert.deepEqual(s.journal.state.workerApprovals, [])
    phone.close()
  } finally { await s.done() }
})

test('phone projects uncertain dispatches and keeps revoked history after Answer-tier revocation', async () => {
  const s = await rig()
  try {
    await s.journal.offerCard(plan); await s.controls.decide(planClick)
    await s.journal.saveWorkerApproval({ id: 'uncertain', contractDigest: contract.digest, goalStartedSeq: s.journal.state.goalStartedSeq,
      key: { kind: 'tool', tool: 'get_team_status' }, target: 'get_team_status', count: 0 })
    await assert.rejects(s.journal.useWorkerApproval('uncertain', () => true, async () => { throw Error('fixture lost acknowledgement') }))
    const phone = await s.pair()
    const read = await phone.request('lead/thread/read', {})
    assert.equal(read.result.savedApprovals[0].uncertain, true)
    assert.equal(read.result.waitReason, 'lead-worker-audit-failed')
    assert.equal(read.result.wayOut, null)
    const revoked = await phone.request('lead/approval/revoke', { id: 'uncertain', contractDigest: contract.digest })
    assert.deepEqual(revoked.result.savedApprovals, [])
    assert.deepEqual(revoked.result.revokedApprovals, [{ id: 'uncertain', target: 'get_team_status', count: 0 }])
    const again = await phone.request('lead/approval/revoke', { id: 'uncertain', contractDigest: contract.digest })
    assert.equal(again.error.code, 'lead-approval-not-live')
    phone.close()
  } finally { await s.done() }
})

test('a phone is named by its pairing: a device in the request body is ignored end to end', async () => {
  const s = await rig()
  try {
    const phone = await s.pair()
    const forged = { id: 'window:forged', label: 'Forged desktop' }
    assert.equal((await phone.request('lead/presence/read', { device: forged, active: true })).ok, true)
    assert.equal((await phone.request('lead/presence/dismiss', { device: forged, digest: 'away-1-2' })).ok, true)
    assert.equal(s.presenceCalls.length, 2)
    for (const call of s.presenceCalls) {
      const device = call.device as { id: string; label: string }
      assert.match(device.id, /^phone:/, call.method)
      assert.equal(device.label, 'Jane’s phone')
    }
    phone.close()
  } finally { await s.done() }
})

test('a tap carries the ask it answers from the phone to the host, under the phone’s own name', async () => {
  const s = await rig()
  try {
    const phone = await s.pair()
    const forged = { id: 'window:forged', label: 'Forged desktop' }
    const tapped = await phone.request('lead/thread/send', { idempotencyKey: 'tap-1', text: 'Start it', ask: 'message-3', device: forged })
    assert.equal(tapped.ok, true, JSON.stringify(tapped))
    assert.equal(s.sends.length, 1)
    assert.equal(s.sends[0]!.ask, 'message-3', 'the host hears which question the tap answers')
    assert.equal(s.sends[0]!.text, 'Start it')
    assert.match((s.sends[0]!.device as { id: string }).id, /^phone:/)
    assert.equal((await phone.request('lead/thread/send', { idempotencyKey: 'tap-2', text: 'Start it', ask: 7 })).ok, false, 'an ask that is not an id is refused')
    phone.close()
  } finally { await s.done() }
})

test('a presence change reaches an open phone on its own topic, with no text', async () => {
  const s = await rig()
  try {
    const phone = await s.pair()
    s.broadcast({ method: 'lead/presence/changed', params: {} } as never)
    const event = await phone.next(m => m.t === 'evt' && m.topic === 'presence')
    assert.deepEqual(event.data, { v: 1 })
    phone.close()
  } finally { await s.done() }
})

/** Counts the link's own reads of the Lead, so a test can say none was made. */
const countLeadReads = (s: Awaited<ReturnType<typeof rig>>): (() => number) => {
  const host = s.host as { call: (method: string, params: unknown) => Promise<unknown> }
  const call = host.call
  let reads = 0
  host.call = async (method, params) => { if (method === 'lead/thread/read') reads++; return call(method, params) }
  return () => reads
}

test('turning the Lead on sends connected phones the Lead itself, once', async () => {
  let on = false
  const s = await rig('Test desk', undefined, () => on)
  try {
    const reads = countLeadReads(s)
    const phone = await s.pair()
    on = true
    s.broadcast({ method: 'app/features/changed', params: { lead: true, mobile: true } })
    const event = await phone.next(m => m.t === 'evt' && m.topic === 'lead')
    assert.equal(event.data.version, 1)
    assert.deepEqual(event.data, JSON.parse(JSON.stringify(phoneResult('lead/thread/read', await s.controls.readThread()))), 'the same Lead a phone reads for itself')
    s.broadcast({ method: 'app/features/changed', params: { lead: true, mobile: true } })
    assert.equal(reads(), 1, 'a feature change that leaves the Lead on says nothing again')
    phone.close()
  } finally { await s.done() }
})

test('turning the Lead off, or a feature problem, tells connected phones as a presence change with no words', async () => {
  const s = await rig('Test desk', undefined, () => true)
  try {
    const reads = countLeadReads(s)
    const phone = await s.pair()
    s.broadcast({ method: 'app/features/changed', params: { lead: true, mobile: true } })
    s.broadcast({ method: 'app/features/changed', params: { lead: false, mobile: true } })
    assert.deepEqual((await phone.next(m => m.t === 'evt' && m.topic === 'presence')).data, { v: 1 })
    s.broadcast({ method: 'app/features/changed', params: { lead: true, mobile: true } })
    await phone.next(m => m.t === 'evt' && m.topic === 'lead')
    s.broadcast({ method: 'app/features/changed', params: { lead: true, mobile: true, problem: { kind: 'transition', message: 'Repair feature settings.' } } })
    assert.deepEqual((await phone.next(m => m.t === 'evt' && m.topic === 'presence')).data, { v: 1 }, 'a Lead that a problem stopped is off')
    assert.equal(reads(), 1, 'only turning it on reads the Lead')
    phone.close()
  } finally { await s.done() }
})

test('a desk change to Use apps reaches a phone that may not use apps yet, as a bare nudge on a read-tier topic', async () => {
  const s = await rig()
  try {
    assert.equal(PHONE_POLICY.topics.screenState, 'read')
    const phone = await s.pair()
    const device = s.running.control.state().devices[0]!
    assert.equal(device.tiers.includes('screen'), false)
    // The desk's switch: the window's state names windows, the phone hears only that something moved.
    s.broadcast({ method: 'screen/changed', params: { enabled: true, available: true, permissions: { screenRecording: true, accessibility: true }, session: { device: 'other', deviceName: 'Other', app: 'Notes', title: 'Secret plan' } } } as never)
    const switched = await phone.next(m => m.t === 'evt' && m.topic === 'screenState')
    assert.deepEqual(switched.data, { v: 1 })
    // This phone's own Use apps, turned on at the desk.
    await dispatch(s.ctx, 'phone/device/update', { device: device.id, tiers: ['read', 'run', 'answer', 'screen'] })
    const allowed = await phone.next(m => m.t === 'evt' && m.topic === 'screenState' && m.seq > switched.seq)
    assert.deepEqual(allowed.data, { v: 1 })
    phone.close()
  } finally { await s.done() }
})

test('only a change to what a phone may use publishes screenState: a session, a window or another tier does not', async () => {
  const s = await rig()
  try {
    const phone = await s.pair()
    const device = s.running.control.state().devices[0]!
    const state = (session: unknown, locked = false) => ({ method: 'screen/changed', params: {
      enabled: true, available: !locked, ...(locked ? { reason: 'locked' } : {}),
      permissions: { screenRecording: true, accessibility: true }, session } }) as never
    s.broadcast(state(null))
    const first = await phone.next(m => m.t === 'evt' && m.topic === 'screenState')
    // The next event on either topic shows whether a screenState went out before the presence marker.
    const after = async (seq: number) => phone.next(m => m.t === 'evt' && (m.topic === 'screenState' || m.topic === 'presence') && m.seq > seq)
    // Another phone's session starts and its window moves: nothing this phone's Apps page shows has changed.
    s.broadcast(state({ device: 'other', deviceName: 'Other', app: 'Notes', title: 'Plan' }))
    s.broadcast(state({ device: 'other', deviceName: 'Other', app: 'Notes', title: 'Plan, renamed' }))
    // A tier other than screen changes: `allowed` stays where it was.
    await dispatch(s.ctx, 'phone/device/update', { device: device.id, tiers: ['read', 'run'] })
    s.broadcast({ method: 'lead/presence/changed', params: {} } as never)
    const marker = await after(first.seq)
    assert.equal(marker.topic, 'presence')
    // The screen locks: that is news.
    s.broadcast(state(null, true))
    assert.equal((await after(marker.seq)).topic, 'screenState')
    phone.close()
  } finally { await s.done() }
})

test('local metadata and newly issued pairing codes follow the current desk name', async () => {
  let name = 'Studio Computer'
  const s = await rig(() => name)
  try {
    assert.equal(s.running.control.state().deskName, 'Studio Computer')
    const first = await PhoneSim.fromCode((await s.running.control.pairing()).url)
    assert.equal(first.offer?.name, 'Studio Computer')
    name = 'Travel desk'
    assert.equal(s.running.control.state().deskName, 'Travel desk')
    const second = await PhoneSim.fromCode((await s.running.control.pairing()).url)
    assert.equal(second.offer?.name, 'Travel desk')
  } finally { await s.done() }
})

// Keep this boundary independent of the other desktop-only methods.
test('observer budget reads and configuration stay off the paired phone surface', async () => {
  const s = await rig()
  try {
    const phone = await s.pair()
    for (const method of ['lead/mentionBudget/read', 'lead/mentionBudget/configure']) {
      const reply = await phone.request(method, {})
      assert.equal(reply.error.code, 'notOnPhoneSurface', method)
    }
    phone.close()
  } finally { await s.done() }
})

test('a phone never gets screen by default: it reads the state, is refused the rest, and gets it only from the desk', async () => {
  const s = await rig()
  try {
    assert.equal(PHONE_POLICY.defaultTiers.includes('screen'), false)
    assert.equal(PHONE_POLICY.methods['screen/state'], 'read')
    for (const method of ['screen/windows', 'screen/apps', 'screen/icons', 'screen/start', 'screen/viewport', 'screen/input', 'screen/keyframe', 'screen/stats', 'screen/stop'])
      assert.equal(PHONE_POLICY.methods[method], 'screen', method)
    for (const method of ['screen/settings/update', 'phone/device/update']) assert.equal(PHONE_POLICY.methods[method], undefined, method)
    assert.equal(PHONE_POLICY.topics.screen, 'screen')
    const phone = await s.pair()
    const device = s.running.control.state().devices[0]!
    assert.deepEqual(device.tiers, ['read', 'run', 'answer'])
    const state = await phone.request('screen/state', { device: { id: 'phone:someone-else', label: 'Spoofed' } })
    assert.equal(state.ok, true, JSON.stringify(state))
    assert.deepEqual(s.screenCalls.at(-1), { method: 'state', params: { device: { id: `phone:${device.id}`, label: 'Jane’s phone' } } })
    assert.equal((await phone.request('screen/windows', {})).error.code, 'tierNotGranted')
    assert.equal((await phone.request('screen/settings/update', { enabled: true })).error.code, 'notOnPhoneSurface')
    assert.equal((await phone.request('phone/device/update', { device: device.id, tiers: ['read', 'screen'] })).error.code, 'notOnPhoneSurface')

    const granted = await dispatch(s.ctx, 'phone/device/update', { device: device.id, tiers: ['read', 'run', 'answer', 'screen'] })
    assert.deepEqual(granted.devices[0]!.tiers, ['read', 'run', 'answer', 'screen'])
    const listed = await phone.request('screen/windows', { icons: false })
    assert.equal(listed.ok, true, JSON.stringify(listed))
    await assert.rejects(dispatch(s.ctx, 'phone/device/update', { device: 'not-paired', tiers: ['read'] }), (error: { wireCode?: string }) => error.wireCode === 'badInput')
    phone.close()
  } finally { await s.done() }
})

test('a phone’s screen call always carries the phone’s own name, whatever its params say or leave out', async () => {
  const s = await rig()
  try {
    const phone = await s.pair(['read', 'screen'])
    const device = s.running.control.state().devices[0]!
    const own = { device: { id: `phone:${device.id}`, label: 'Jane’s phone' } }
    for (const params of [undefined, null, {}, { device: { id: 'phone:someone-else', label: 'Spoofed' } }]) {
      const before = s.screenCalls.length
      const stopped = await phone.request('screen/stop', params)
      assert.equal(stopped.ok, true, JSON.stringify(stopped))
      assert.equal(s.screenCalls.length, before + 1)
      const call = s.screenCalls.at(-1) as { method: string; params: { device?: unknown; stream?: unknown } }
      assert.equal(call.method, 'stop')
      assert.deepEqual(call.params.device, own.device)
      assert.equal(call.params.stream, undefined)
    }
    const before = s.screenCalls.length
    for (const params of [[], 'stop', 7]) assert.equal((await phone.request('screen/stop', params)).error.code, 'badInput', JSON.stringify(params))
    assert.equal(s.screenCalls.length, before)
    phone.close()
  } finally { await s.done() }
})

test('a screen call past a bound is refused as badInput, and the refusal never repeats what was typed', async () => {
  const s = await rig()
  try {
    const phone = await s.pair(['read', 'screen'])
    const secret = 'hunter2-one-time-604193' // hd-secrets-ok: a made-up value the refusal must not echo
    const over = await phone.request('screen/input', { stream: 7, events: [{ k: 'text', text: secret + 'x'.repeat(4096) }] })
    assert.equal(over.error.code, 'badInput')
    assert.equal(JSON.stringify(over).includes('hunter2'), false)
    const extra = await phone.request('screen/input', { stream: 7, events: [{ k: 'text', text: secret }], note: secret })
    assert.equal(extra.error.code, 'badInput')
    assert.equal(JSON.stringify(extra).includes('hunter2'), false)
    const fine = await phone.request('screen/input', { stream: 7, events: [{ k: 'text', text: secret }] })
    assert.equal(fine.ok, true, JSON.stringify(fine))
    assert.equal(s.screenCalls.at(-1)!.method, 'input')
    phone.close()
  } finally { await s.done() }
})

// Blind review, round 28: the phone's Notifications page promised alerts where none could arrive.
test('a paired phone with no account is told that nothing reaches it while its app is closed, in the desk’s own words', async () => {
  const s = await rig()
  try {
    assert.equal(PHONE_POLICY.methods['phone/alerts/read'], 'read')
    const phone = await s.pair()
    // The link names the caller: whatever the phone says about itself, the answer is about the phone that asked.
    const answer = await phone.request('phone/alerts/read', { phone: 'someone-else', device: { id: 'phone:spoofed', label: 'Spoofed' } })
    assert.equal(answer.ok, true, JSON.stringify(answer))
    assert.deepEqual([answer.result.whileClosed, answer.result.reason], [false, 'no-account'])
    assert.match(answer.result.said, /only while the app is open\. For notifications while it is closed, sign in to a HarnessDesk account/)
    // A phone's own report rides the ask; it cannot turn a desk with no account into a yes.
    const reported = await phone.request('phone/alerts/read', { notifications: 'allowed', registered: true })
    assert.equal(reported.ok, true, JSON.stringify(reported))
    assert.deepEqual([reported.result.whileClosed, reported.result.reason], [false, 'no-account'])
    const bad = await phone.request('phone/alerts/read', { notifications: 'maybe' })
    assert.equal(bad.ok, false, 'a report outside the three words is refused')
    // Whether the phone is signed in to an account rides the ask too, in its two words and no others.
    const signedOut = await phone.request('phone/alerts/read', { notifications: 'allowed', registered: false, account: 'signedOut' })
    assert.equal(signedOut.ok, true, JSON.stringify(signedOut))
    assert.equal((await phone.request('phone/alerts/read', { account: 'maybe' })).ok, false, 'an account state outside the two words is refused')
    phone.close()
  } finally { await s.done() }
})

test('every failed phone request carries a code, and the log names the code the phone was sent', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-codes-'))
  const d = await desk()
  const logged: { message: string; fields: any }[] = []
  const sink = { info: (message: string, fields: unknown) => { logged.push({ message, fields }) }, warn() {}, debug() {}, error() {} }
  const logger = { ...sink, child: () => sink } as never
  const host = d.host as { call: (method: string, params: unknown) => Promise<unknown> }
  let failure: Error = new Error('Internal error: something went wrong')
  host.call = async method => { if (method === 'lead/thread/read') throw failure; throw new Error('unexpected') }
  const running = await startPhoneLink(d.host as never, logger, { home, host: '127.0.0.1', includeLoopback: true, name: 'Test desk' })
  try {
    const code = await running.control.pairing()
    const phone = await PhoneSim.fromCode(code.url)
    await phone.open(running.service.port, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
    for (let i = 0; i < 200 && running.control.state().pending.length === 0; i++) await new Promise(r => setTimeout(r, 10))
    running.control.allow(running.control.state().pending[0]!.id)
    await phone.next(m => m.t === 'enroll.ok')

    const plain = await phone.request('lead/thread/read', {})
    assert.equal(plain.ok, false)
    assert.equal(plain.error.code, 'methodFailed')
    failure = new NoModelsAvailableError('Agent A')
    const typed = await phone.request('lead/thread/read', {})
    assert.equal(typed.error.code, NO_MODELS_AVAILABLE)
    assert.equal(typed.error.message, 'Agent A has no models available. Check its sign-in or plan, then try again.')
    const codes = logged.filter(line => line.message === 'phone request failed').map(line => line.fields.code)
    assert.deepEqual(codes, ['methodFailed', NO_MODELS_AVAILABLE])
    phone.close()
  } finally { await running.close(); await rm(home, { recursive: true, force: true }) }
})

test('Flow consent exposes only pending reads and answers, with separate phone tiers', () => {
  assert.deepEqual(Object.entries(PHONE_POLICY.methods).filter(([name]) => name.startsWith('consent/') || name.startsWith('flow/')), [
    ['consent/pending/read', 'read'], ['consent/pending/answer', 'answer'],
  ])
})

test('Flow consent stays visible on an older phone and routes only to a known Team', () => {
  const question = { id: 'consent:abc', kind: 'consent', target: 'abc', team: 'release', title: 'Upload', at: 90, needsYou: true }
  const inbox = { version: 1, needsYou: 2, items: [question, { ...question, id: 'consent:def', target: 'def', team: undefined }] }
  const result = phoneResult('lead/inbox/read', inbox) as typeof inbox
  assert.equal(result.needsYou, 2)
  assert.equal(result.items[0]?.kind, 'team')
  assert.equal(result.items[0]?.target, 'release')
  assert.equal(result.items[1]?.kind, 'notice')
  assert.equal(result.items[1]?.target, undefined)
  for (const item of result.items) assert.match(JSON.stringify(item), /Continue on desktop/)
  assert.equal(question.kind, 'consent')
})

const flowQuestion = {
  id: 'a'.repeat(64), revision: 2, run: 'flow-1', team: 'release', card: 1, role: 'ask', target: 'upload', job: 'upload',
  input: { build: 42, flag: true }, plugin: 'release', pluginName: 'Release', action: 'publish', sentence: 'Upload “42”',
  parts: [{ text: 'Upload ' }, { name: 'build', value: '42' }], details: [{ key: 'build', label: 'Build', value: '42' }],
  undoable: true, fromNowOn: false, createdAt: 100, deadlineAt: 4102444800000,
}
const allowFlow = { id: flowQuestion.id, expectedRevision: 2, answer: 'allow' as const }

test('Flow consent checks current complete facts, tier, expiry, revision and standing on the host', async () => {
  const { phoneConsentCall } = await import('../src/phone-work.js')
  let current: import('@harnessdesk/protocol').PendingConsentView = flowQuestion
  let answered = 0
  const port = { read: async () => [current], answer: async () => { answered++; return { recorded: true as const } } }
  const read = () => phoneConsentCall(port, ['read'], 'consent/pending/read', {})
  const answer = (data: unknown = allowFlow) => phoneConsentCall(port, ['answer'], 'consent/pending/answer', data)
  assert.deepEqual(await read(), [{ ...flowQuestion, deskOnly: false }])
  await assert.rejects(phoneConsentCall(port, ['read'], 'consent/pending/answer', allowFlow))
  await assert.rejects(answer({ ...allowFlow, expectedRevision: 1 }))
  await assert.rejects(answer({ ...allowFlow, fromNowOn: true }))
  await assert.rejects(answer({ ...allowFlow, complete: true }))
  const changes: Partial<import('@harnessdesk/protocol').PendingConsentView>[] = [
    { input: { path: '/home/dev/acme' } }, { input: { token: 'private' } }, { input: { notes: 'large '.repeat(3000) } },
    { details: [{ key: 'x', label: 'X', value: '…', full: 'private' }] }, { parts: [{ name: 'x', value: '‹x›', missing: true as const }] },
    { sentence: 'Upload dev@example.com' }, { team: '' }, { deadlineAt: 120 }, { details: [] },
    { input: { nested: [{ file: '/tmp/secrets' }] } }, { input: { apiKey: 'private' } }, { input: { bytes: [0, 1, 2] } },
  ]
  for (const change of changes) {
    current = { ...flowQuestion, ...change }
    assert.deepEqual(await read(), [{ id: flowQuestion.id, revision: 2, deskOnly: true, message: 'Continue on desktop' }])
    await assert.rejects(answer())
    await assert.rejects(answer({ ...allowFlow, answer: 'refuse' }))
  }
  assert.equal(answered, 0)
  current = { ...flowQuestion, fromNowOn: true }
  assert.deepEqual(await answer({ ...allowFlow, fromNowOn: true }), { recorded: true })
  assert.equal(answered, 1)
})

test('the phone host replaces a forged Flow answer device before dispatch', async t => {
  const d = await desk()
  let answered: unknown
  Object.assign(d.ctx, { pendingConsent: { read: () => [flowQuestion], answer: (input: unknown) => {
    answered = input
    return { recorded: true }
  } } })
  let call!: PhoneLinkOptions['call']
  t.mock.method(PhoneLinkService, 'start', async (options: PhoneLinkOptions) => {
    call = options.call
    throw new Error('Captured without listening')
  })
  await assert.rejects(startPhoneLink(d.host as never, new Logger('test', { console: false }), { home: '/desk' }), /Captured without listening/)
  const forged = { ...allowFlow, device: { id: 'phone:other', label: 'Other' } }
  assert.throws(() => parseClientMessage({ id: 1, method: 'consent/pending/answer', params: forged }), ValidationError)
  await call('consent/pending/answer', forged, {
    id: 'paired', name: 'Jane’s phone', tiers: ['answer'], pub: '', pushKey: '', kid: 1, createdAt: 1, lastSeenAt: null,
  })
  assert.deepEqual(answered, { ...allowFlow, device: { id: 'phone:paired', label: 'Jane’s phone' } })
})

test('paired Flow consent refreshes without Lead and a Read phone cannot answer', async () => {
  const s = await rig('Test desk', undefined, () => false)
  try {
    let decisions = 0
    let device: unknown
    Object.assign(s.ctx, { pendingConsent: { read: () => [flowQuestion], answer: (input: { device?: unknown }) => {
      device = input.device
      decisions++
      return { recorded: true }
    } } })
    const reader = await s.pair(['read'])
    const writer = await s.pair(['read', 'answer'])
    assert.equal((await reader.request('consent/pending/read', {})).result[0].id, flowQuestion.id)
    assert.equal((await reader.request('consent/pending/answer', allowFlow)).error.code, 'tierNotGranted')
    assert.equal((await writer.request('consent/pending/answer', { ...allowFlow, device: { id: 'phone:fake', label: 'Spoofed' } })).result.recorded, true)
    const paired = s.running.control.state().devices.find(item => item.tiers.includes('answer'))!
    assert.deepEqual(device, { id: 'phone:' + paired.id, label: 'Jane’s phone' })
    assert.equal(decisions, 1)
    s.broadcast({ method: 'consent/pending/changed', params: { run: flowQuestion.run } })
    await reader.next(m => m.t === 'evt' && m.topic === 'presence')
    reader.close()
    writer.close()
  } finally { await s.done() }
})

test('Flow consent companion fixtures match the phone contract and allow only a current decision', async () => {
  const { phoneConsentCall, phoneInbox } = await import('../src/phone-work.js')
  const { leadInbox } = await import('../src/lead/inbox.js')
  const fixtures = JSON.parse(await readFile(new URL('../../../phone-link/test/fixtures/flow-consent.json', import.meta.url), 'utf8'))
  const inbox = leadInbox({ desk: null, window: null, kept: [], now: 100, consent: [flowQuestion] })
  assert.deepEqual(phoneInbox(inbox), fixtures.inbox)
  let decision: unknown
  const port = {
    read: async (run?: string) => { if (run) assert.equal(run, flowQuestion.run); return [flowQuestion] },
    answer: async (choice: unknown) => { decision = choice; return { recorded: true as const } },
  }
  assert.deepEqual(await phoneConsentCall(port, ['read'], 'consent/pending/read', fixtures.read), fixtures.complete)
  assert.deepEqual(await phoneConsentCall({ ...port, read: async () => [{ ...flowQuestion, input: { file: '/private/tmp/file' } }] },
    ['read'], 'consent/pending/read', {}), fixtures.incomplete)
  for (const answer of [fixtures.refuse, fixtures.allow]) {
    assert.deepEqual(await phoneConsentCall(port, ['answer'], 'consent/pending/answer', answer), fixtures.recorded)
    assert.deepEqual(decision, answer)
  }
})

test('Flow consent with structured secret names never exports short values or accepts either Allow', async () => {
  const { phoneConsentCall } = await import('../src/phone-work.js')
  let decisions = 0
  for (const key of ['db.password', 'cloud.accessKey', 'settings.api_key', 'auth.pass', 'pass', 'accessKey', 'access_key', 'AWS_SECRET_ACCESS_KEY', 'serviceAccessKey', 'db-credentials', 'access key']) {
    for (const change of [
      { input: { nested: [{ [key]: 'tiny42' }] } },
      { details: [...flowQuestion.details, { key, label: 'Value', value: 'tiny42' }] },
    ]) {
      const port = {
        read: async () => [{ ...flowQuestion, fromNowOn: true, ...change }],
        answer: async () => { decisions++; return { recorded: true as const } },
      }
      const view = await phoneConsentCall(port, ['read'], 'consent/pending/read', {})
      assert.doesNotMatch(JSON.stringify(view), /tiny42/, key)
      assert.deepEqual(view, [{ id: flowQuestion.id, revision: 2, deskOnly: true, message: 'Continue on desktop' }])
      for (const choice of [allowFlow, { ...allowFlow, fromNowOn: true }]) {
        await assert.rejects(phoneConsentCall(port, ['answer'], 'consent/pending/answer', choice))
      }
    }
  }
  assert.equal(decisions, 0)
})
