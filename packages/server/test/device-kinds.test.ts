import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { CloseCode, decodePairingOffer } from '@harnessdesk/contract'
import { DeviceRegistry, type Device } from '@harnessdesk/phone-link'
import { RelaySim } from '@harnessdesk/phone-link/relay-sim'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import type { HarnessDeskAccountStatus, PhoneLinkState, WireNotification } from '@harnessdesk/protocol'
import { BROWSER_SURFACE, browserResult, browserTeamRun, browserWorkSnapshot } from '../src/browser-device.js'
import { Host, StateStore } from '../src/index.js'
import { deviceKindsOf, savedDeviceKinds, withDeviceKinds } from '../src/linked-devices.js'
import { Logger } from '../src/log.js'
import { BROWSER_NEEDS_ACCOUNT, BROWSER_NOT_YET, PHONE_POLICY, phoneLinkOff, startPhoneLink, type PhoneLinkControl, type PhoneRelayAccount, type RunningPhoneLink } from '../src/phone-link.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/*
 * A paired browser on the real phone link, with the desk's real tables: what the person's two buttons make, what a
 * browser may ask and hear, what it is sent of the work, and when the desk lets it go. The account and the relay are
 * stand-ins on this machine; the host answers with a snapshot that has every section filled.
 */

const DESK = 'desk-'.padEnd(22, 'x')

class FakeAccount implements PhoneRelayAccount {
  snapshot: HarnessDeskAccountStatus = { status: 'signedOut', desk: { name: 'Studio', reachable: false }, phones: [] }
  /** What each invite was asked for: a browser's says so, a phone's says nothing. */
  readonly invites: (string | undefined)[] = []
  /** An account service that does not take a browser's invite yet. */
  refusesBrowsers = false
  readonly unlinked: string[] = []
  readonly #listeners = new Set<(status: HarnessDeskAccountStatus) => void>()
  constructor(private readonly relay: RelaySim) {}
  emit(next: Partial<HarnessDeskAccountStatus>): void {
    // Each status says for itself whether it carries an error or a held sign-in: neither is kept from the one before.
    const { error: _error, held: _held, ...kept } = this.snapshot
    this.snapshot = { ...kept, ...next } as HarnessDeskAccountStatus
    for (const listener of this.#listeners) listener(this.snapshot)
  }
  reachable(on: boolean): void { this.emit({ status: 'signedIn', account: { name: 'Jane Doe', email: 'dev@example.com', pictureUrl: null }, desk: { name: 'Studio', reachable: on } } as never) }
  /** Links the account ended while nobody told the desk: a device unlinked on the website, or signed out everywhere. */
  readonly ended = new Set<string>()
  /** Reads the desk asked for; a read that fails; a read held open until the test lets it finish. */
  reads = 0
  failReads = false
  holdRead: Promise<void> | null = null
  /**
   * What the account links to this desk, as its read answers: every device it gave a ticket (it links one when its
   * invite is redeemed), less the links it ended. Browsers are on it beside phones, and nothing says which is which.
   */
  linked() { return [...new Set(this.relay.tickets.values())].filter(id => !this.ended.has(id)).map(deviceId => ({ deviceId, name: 'A linked device', lastSeenAt: null })) }
  /** Signed out, in one of the ways a desk hears of it. */
  signedOut(how: Pick<HarnessDeskAccountStatus, 'error' | 'held'> = {}): void { this.emit({ status: 'signedOut', phones: [], ...how }) }
  async status() { return this.snapshot }
  onChange(listener: (status: HarnessDeskAccountStatus) => void) { this.#listeners.add(listener); return () => { this.#listeners.delete(listener) } }
  async relayAccess() { return { url: this.relay.url, deskId: DESK, token: 'desk-token', prove: async () => 'proof' } }
  async createPhoneInvite(kind?: 'browser') {
    this.invites.push(kind)
    if (kind === 'browser' && this.refusesBrowsers) throw new Error('bad request')
    return { invite: 'i'.repeat(43), api: 'https://cloud.example.com', relay: this.relay.url, expiresAt: Date.now() + 600_000 }
  }
  async sendPush() { return 'sent' as const }
  async unlinkPhone(deviceId: string) { this.unlinked.push(deviceId); return this.snapshot }
  async refreshPhones() {
    this.reads++
    if (this.snapshot.status !== 'signedIn') return this.snapshot
    // The read begins here: it answers with what the account holds at this moment, however long the answer takes.
    const phones = this.linked()
    if (this.holdRead) await this.holdRead
    if (this.failReads) throw new Error('offline')
    this.emit({ phones })
    return this.snapshot
  }
}

/** The phone's snapshot with every section filled, so anything that leaks to a browser shows. */
const snapshotOf = (over: { usage?: number; title?: string } = {}) => ({
  deskName: 'Studio',
  projects: ['acme-app'],
  items: [
    { id: 'goal-1', kind: 'team', title: over.title ?? 'Fix the reconnect banner', project: 'acme-app', stage: 'working', stageReason: 'running', phase: 'running', line: 'Building', updatedAt: 40,
      by: 'Dex', cost: { micros: 1200 }, unread: true,
      team: { stage: 'build', startedAt: 1, reviewers: 1, spent: { micros: 1200 }, roomId: 'room-1', waiting: 'writer is waiting for your approval.',
        workers: [{ id: 'seat-1', session: 'agent-a:s1', title: 'writer', seat: { name: 'Agent A' }, status: 'waiting', cost: { micros: 1200 } }],
        run: { id: 'flow-run-1', state: 'needs-you', needs: 1, fromPhone: true } } },
    { id: 'agent-a:s9', kind: 'session', title: 'Tidy the settings page', project: 'acme-app', archived: true, stage: 'idle', stageReason: 'idle', phase: 'done', line: 'Archived', updatedAt: 30,
      agent: { name: 'Agent A', model: 'Model One' }, fromPhone: true, canDelete: true, cost: { micros: 9 } },
  ],
  usage: { spent: over.usage ?? 3, periods: [], allowances: [{ account: 'dev@example.com' }] },
  models: [{ id: 'one', name: 'Model One', hint: '', efforts: [], fast: false }],
  agents: [{ id: 'agent-a', name: 'Agent A', models: [], default: true }],
  startDefaults: { model: 'one' },
  flows: [{ id: 'plan', name: 'Plan on desktop', seats: [] }], commands: [],
  capabilities: { startSession: true, startTeam: true, startFlow: true, reply: true, stop: true, delete: true, chooseModel: true, chooseAgent: false, choosePermissions: true, attach: false, undo: false, decide: true },
  threads: [],
  work: { version: 1, more: 0, items: [{ id: 'w1', title: 'Ship the release', stage: 'working' }] },
  autonomy: { modes: {}, rules: [{ id: 'r1', text: 'Never push on Friday.' }] },
  memory: { revision: 4, inbox: [{ id: 'm1', text: 'Prefers small commits.' }], core: 2, archive: 1, auto: false },
  workWaiting: [{ id: 'goal-1', kind: 'team', title: 'Fix the reconnect banner' }],
  pluginJobs: { rows: [{ plugin: 'acme', id: 'j1', title: 'Build' }], more: 0 },
})
/** Exactly what a browser is sent of that snapshot. */
const BROWSER_VIEW = {
  deskName: 'Studio',
  items: [
    { id: 'goal-1', kind: 'team', title: 'Fix the reconnect banner', project: 'acme-app', phase: 'running', line: 'Building', updatedAt: 40, team: { run: { id: 'flow-run-1', state: 'needs-you', needs: 1 } } },
    { id: 'agent-a:s9', kind: 'session', title: 'Tidy the settings page', project: 'acme-app', archived: true, phase: 'done', line: 'Archived', updatedAt: 30 },
  ],
}

let home = ''
let relay: RelaySim
let account: FakeAccount
let running: RunningPhoneLink | null = null
let control: PhoneLinkControl | null = null
let snapshot = snapshotOf()
let broadcast: (notification: WireNotification) => void = () => {}
const calls: string[] = []
/** How long the computer has been away in all, on the clock the link spaces its account reads by. */
let away = 0
/** What each `workspace/read` a device asked for was run with (the link's own reads, for the event, ask with nothing and are left out by the tests that look). */
const reads: unknown[] = []

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'hd-device-kinds-'))
  relay = await RelaySim.start(DESK)
  account = new FakeAccount(relay)
  snapshot = snapshotOf()
  calls.length = 0
  reads.length = 0
  away = 0
})
afterEach(async () => {
  await running?.close()
  running = null
  await relay.close()
  await rm(home, { recursive: true, force: true })
})

const COMMIT = 'b4c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9'
/** A Team's run page as a phone is sent it, every field filled, with fields a later change might add. */
const RUN_PAGE = {
  run: 'flow-run-1', team: 'goal-1', flow: { name: 'Build and review', laterField: 'later-value' }, startedBy: 'phone', startedByName: 'Jane’s phone', startedAt: 1_798_000_000_000, endedAt: 1_798_000_600_000,
  state: 'needs-you', reason: 'Waiting for an answer', laterField: 'later-value',
  needs: [
    { kind: 'approval', title: 'Run the tests', detail: 'pnpm test', session: 'agent-a:s1', request: 'approval-7', risk: 'high', laterField: 'later-value' },
    { kind: 'desk', title: 'Merge the change' },
  ],
  steps: [
    { n: 1, role: 'implement', kind: 'agent', state: 'done', outcome: 'committed', agent: { name: 'Builder', model: 'fixture-model', brand: 'codex', laterField: 'later-value' }, laterField: 'later-value' },
    { n: 2, role: 'verify', kind: 'check', state: 'running' },
  ],
  subject: { commit: COMMIT, branch: 'team/goal-1', candidates: 1, laterField: 'later-value' },
  checks: [{ name: 'verify', command: 'pnpm test', state: 'passed', exit: 0, timedOut: true, outcome: 'pass', commit: COMMIT, at: 1_798_000_300_000, laterField: 'later-value' }, { name: 'lint', command: 'pnpm lint', state: 'not-run', exit: null, commit: null }],
  reviews: [{ role: 'review', reviewer: { name: 'Reader' }, independent: true, verdict: 'approve', approves: true, commit: COMMIT, at: 1_798_000_400_000, stale: false, laterField: 'later-value' }],
  landing: 'waiting-for-you',
}
const RUN_PAGE_FOR_A_BROWSER = {
  run: 'flow-run-1', team: 'goal-1', flow: { name: 'Build and review' }, startedBy: 'phone', startedAt: 1_798_000_000_000, endedAt: 1_798_000_600_000,
  state: 'needs-you', reason: 'Waiting for an answer',
  needs: [{ kind: 'approval', title: 'Run the tests', detail: 'pnpm test', risk: 'high' }, { kind: 'desk', title: 'Merge the change' }],
  steps: [
    { n: 1, role: 'implement', kind: 'agent', state: 'done', outcome: 'committed', agent: { name: 'Builder', model: 'fixture-model', brand: 'codex' } },
    { n: 2, role: 'verify', kind: 'check', state: 'running' },
  ],
  subject: { commit: COMMIT, branch: 'team/goal-1', candidates: 1 },
  checks: [{ name: 'verify', command: 'pnpm test', state: 'passed', exit: 0, timedOut: true, outcome: 'pass', commit: COMMIT, at: 1_798_000_300_000 }, { name: 'lint', command: 'pnpm lint', state: 'not-run', exit: null, commit: null }],
  reviews: [{ role: 'review', reviewer: { name: 'Reader' }, independent: true, verdict: 'approve', approves: true, commit: COMMIT, at: 1_798_000_400_000, stale: false }],
  landing: 'waiting-for-you',
}

const start = async () => {
  const host = {
    call: async (method: string, params: unknown) => {
      calls.push(method)
      if (method === 'workspace/read') { reads.push(params); return snapshot }
      if (method === 'workspace/team/run/read') return RUN_PAGE
      if (method === 'phone/state') return control!.state()
      if (method === 'phone/unpair') return {}
      return { echoed: method }
    },
    addBroadcaster: (listener: (notification: WireNotification) => void) => { broadcast = listener; return () => {} },
    attachPhoneLink: (attached: PhoneLinkControl) => { control = attached },
  }
  running = await startPhoneLink(host as never, new Logger('test', { console: false }), {
    home, host: '127.0.0.1', includeLoopback: true, name: 'Studio', account, workspaceDelayMs: 20, relay: { heartbeatMs: 40, random: () => 0, maxBackoffMs: 20 },
    now: () => Date.now() + away,
  })
  return control!
}
const until = async (check: () => boolean | Promise<boolean>, what: string) => {
  const deadline = Date.now() + 5000
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(r => setTimeout(r, 10))
  }
}
const relayIs = (state: PhoneLinkState['relay']) => until(() => control!.state().relay === state, `relay ${state}`)
const online = async () => { const desk = await start(); account.reachable(true); await relayIs('connected'); return desk }

/** A browser pairs the only way it can: with its link, through the account's relay. */
const pairBrowser = async (desk: PhoneLinkControl, name = 'Jane’s browser') => {
  const link = await desk.pairing('browser')
  const sim = await PhoneSim.fromCode(link.url)
  await sim.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(sim)}` })
  await sim.enroll(sim.offer!.enroll, name, 'browser')
  await until(() => desk.state().pending.length > 0, 'the browser to ask')
  const asked = desk.state().pending[0]!
  desk.allow(asked.id)
  const ok = await sim.next(m => m.t === 'enroll.ok')
  return { sim, link, asked, ok }
}
/**
 * The computer was away for a while (asleep, off the network) and its connection to the relay comes back. The link
 * reads the account then, since the relay tells a desk of an ended link only while it is connected.
 */
const backAfterAWhile = async (desk: PhoneLinkControl) => {
  away += 11 * 60_000
  const desks = relay.desks.length
  relay.desk!.close(CloseCode.UNAVAILABLE, 'unavailable')
  await until(() => relay.desks.length > desks && desk.state().relay === 'connected', 'the relay to come back')
}
const settled = () => new Promise(resolve => setTimeout(resolve, 120))
const pairPhone = async (desk: PhoneLinkControl, name = 'Jane’s phone', way: 'nearby' | 'account' = 'nearby') => {
  const code = await desk.pairing()
  const sim = await PhoneSim.fromCode(code.url)
  if (way === 'account') await sim.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(sim)}` })
  else await sim.open(running!.service.port, sim.offer!.deskPub)
  await sim.enroll(sim.offer!.enroll, name)
  await until(() => desk.state().pending.length > 0, 'the phone to ask')
  desk.allow(desk.state().pending[0]!.id)
  await sim.next(m => m.t === 'enroll.ok')
  return sim
}

test('a browser’s link is made only while signed in and Reachable, says it is a browser’s, and names no address here', async () => {
  const desk = await start()
  // Signed out: nothing is made, and a phone's code still is.
  await assert.rejects(desk.pairing('browser'), new RegExp(BROWSER_NEEDS_ACCOUNT.slice(0, 40)))
  const near = await desk.pairing()
  assert.equal(decodePairingOffer(near.url).kind, 'phone', 'a desk that knows kinds says so on every code')
  // Signed in with Reachable off: the same refusal.
  account.reachable(false)
  await assert.rejects(desk.pairing('browser'), /Reachable/)
  assert.deepEqual(desk.state().replacedCodes, [], 'a link that was not made retired nothing')
  account.reachable(true)
  await relayIs('connected')
  const link = await desk.pairing('browser')
  const offer = decodePairingOffer(link.url)
  assert.deepEqual([link.kind, offer.kind, offer.lan, link.addresses, link.away], ['browser', 'browser', undefined, [], true])
  assert.equal(offer.invite, 'i'.repeat(43))
  assert.deepEqual(account.invites, ['browser'], 'the invite says it is a browser’s; none was asked for the refused ones')
  // One live code at a time, across kinds: the browser's link retired the phone's code, and a phone's code retires it.
  assert.deepEqual(desk.state().replacedCodes, [near.id])
  const again = await desk.pairing()
  assert.deepEqual(desk.state().replacedCodes, [near.id, link.id])
  assert.deepEqual(account.invites, ['browser', undefined], 'a phone’s invite is asked for as it always was')
  assert.ok(decodePairingOffer(again.url).lan!.length > 0)
  // An account service that does not take a browser's invite yet: no link, said plainly, and the phone's code stands.
  account.refusesBrowsers = true
  await assert.rejects(desk.pairing('browser'), new RegExp(BROWSER_NOT_YET.slice(0, 30)))
  assert.deepEqual(desk.state().replacedCodes, [near.id, link.id], 'nothing was retired for a link that could not be made')
})

test('a browser is allowed as a browser, reads only, and is held to four calls and one topic', async () => {
  const desk = await online()
  const { sim, asked, ok } = await pairBrowser(desk)
  assert.equal(asked.kind, 'browser', 'the dialog asks about a browser, from the desk’s own record')
  assert.deepEqual([ok.kind, ok.tiers], ['browser', ['read']])
  assert.deepEqual(desk.state().devices.map(device => [device.name, device.kind, device.tiers]), [['Jane’s browser', 'browser', ['read']]])
  // Everything a phone may ask for that is not in a browser's table: refused as off its surface, and never dispatched.
  const refusedForABrowser = [
    ['lead/thread/read', {}], ['workspace/thread/read', { id: 'agent-a:s1' }], ['workspace/session/changes', { id: 'agent-a:s1' }],
    ['workspace/approval/decide', { id: 'x', session: 'agent-a:s1', allow: true }], ['workspace/team/start', { project: 'acme-app', goal: 'Do it', flow: 'plan' }],
    ['workspace/team/stop', { id: 'goal-1', key: '0b9d4c1e-3a7f-4e2b-8c55-91d2a6f7e003' }], ['workspace/team/preview', {}], ['workspace/sessions/list', {}],
    ['phone/sessions/list', {}], ['phone/dashboard/read', {}], ['lead/inbox/read', {}], ['workspace/session/start', { text: 'Hello' }],
  ] as const
  for (const [method, params] of refusedForABrowser) assert.equal((await sim.request(method, params)).error.code, 'notOnPhoneSurface', method)
  // A phone's later actions, each of them, the words for the Lead's worker included: none is on a browser's table.
  const KEY = '0b9d4c1e-3a7f-4e2b-8c55-91d2a6f7e004'
  const laterActions = [
    ['workspace/session/steer', { id: 'agent-a:s1', text: 'Tests first', key: KEY }], ['workspace/session/queue', { id: 'agent-a:s1', action: 'now', queued: 'q1' }],
    ['workspace/session/tasks', { id: 'agent-a:s1' }], ['workspace/session/task/stop', { id: 'agent-a:s1', task: 'bash_1', token: 't-0123456789abcdef' }],
    ['workspace/session/unread', { id: 'agent-a:s1' }], ['workspace/team/findings', { id: 'goal-1' }],
    ['workspace/team/check/preview', { id: 'goal-1', check: 'verify', key: KEY }], ['workspace/team/check/retry', { id: 'goal-1', check: 'verify', key: KEY }],
    ['lead/steer', { text: 'Tests first', key: KEY }],
  ] as const
  for (const [method, params] of laterActions) {
    assert.ok(Object.hasOwn(PHONE_POLICY.methods, method), `${method} is a phone’s`)
    assert.ok(!Object.hasOwn(BROWSER_SURFACE.methods, method), `${method} is not a browser’s`)
    assert.equal((await sim.request(method, params)).error.code, 'notOnPhoneSurface', method)
  }
  assert.deepEqual(calls.filter(method => laterActions.some(([refused]) => refused === method)), [], 'none of them reached the host')
  // And of everything a phone may ask for, a browser may ask for exactly its four.
  assert.deepEqual(Object.keys(PHONE_POLICY.methods).filter(method => Object.hasOwn(BROWSER_SURFACE.methods, method)).sort(), ['phone/unpair', 'workspace/read', 'workspace/team/changes', 'workspace/team/run/read'])
  // (The link reads a few things for itself; what is checked is that no call a browser made was dispatched.)
  assert.deepEqual(calls.filter(method => refusedForABrowser.some(([refused]) => refused === method)), [], 'none of them reached the host')
  // Every method on the phone's surface is either in the browser's table or refused: the table is the whole of it.
  assert.deepEqual(Object.keys(BROWSER_SURFACE.methods).sort(), ['phone/unpair', 'workspace/read', 'workspace/team/changes', 'workspace/team/run/read'])
  assert.ok(Object.keys(BROWSER_SURFACE.methods).every(method => PHONE_POLICY.methods[method] === 'read'), 'and each is a read on the phone’s surface too')
  assert.deepEqual(Object.keys(BROWSER_SURFACE.topics), ['workspace'])
  // No tier can be added: the window's own control is held to the kind's ceiling.
  await desk.setTiers(sim.id, ['read', 'run', 'answer', 'screen'])
  assert.deepEqual(desk.state().devices[0]!.tiers, ['read'])
  assert.equal((await sim.request('workspace/team/stop', { id: 'goal-1', key: '0b9d4c1e-3a7f-4e2b-8c55-91d2a6f7e003' })).error.code, 'notOnPhoneSurface')
  // What is in its table works.
  // The run page too is built by naming what goes in. It comes without who started the Run by name and without the
  // ids the answer calls take, which a browser can never make; and a field it does not name stays behind.
  const page = (await sim.request('workspace/team/run/read', { id: 'goal-1' })).result
  assert.deepEqual(page, RUN_PAGE_FOR_A_BROWSER)
  for (const kept of ['startedByName', 'Jane’s phone', 'agent-a:s1', 'approval-7', 'laterField', 'later-value']) assert.ok(!JSON.stringify(page).includes(kept), kept)
  sim.close()
})

test('a browser’s run page is cut by name, whatever it is handed', () => {
  assert.deepEqual(browserTeamRun(RUN_PAGE), RUN_PAGE_FOR_A_BROWSER)
  // The plainest page: what is not said is not made up beyond an empty list.
  assert.deepEqual(browserTeamRun({ run: 'r', team: 't', state: 'running' }),
    { run: 'r', team: 't', flow: { name: '' }, startedBy: 'other', state: 'running', needs: [], steps: [], subject: { commit: null, candidates: 0 }, checks: [], reviews: [], landing: 'not-ready' })
  // A value of the wrong kind is not passed on as it is: a word it does not know, a list that is not one, a row it cannot read.
  const odd = browserTeamRun({ ...RUN_PAGE, startedBy: 'someone', landing: { open: true }, reason: 7, needs: 'none', steps: [null, { n: 'one' }, RUN_PAGE.steps[0]], checks: [{ name: 'verify' }], reviews: [RUN_PAGE.reviews[0], 'approve'],
    subject: { commit: 7, branch: ['x'], candidates: 'two' } })
  assert.deepEqual([odd.startedBy, odd.landing, odd.reason, odd.needs, odd.steps.length, odd.checks, odd.reviews.length, odd.subject], ['other', 'not-ready', undefined, [], 1, [], 1, { commit: null, candidates: 0 }])
  // What is no run page at all is refused, never sent on as it came.
  for (const not of [null, 'a page', [], { run: 'r', team: 't' }, { run: 'r', team: 't', state: 'made-up' }, { team: 't', state: 'running' }]) assert.throws(() => browserTeamRun(not), /cannot be shown/)
  // Only that call's answer is cut this way; the work's rows have their own cut, and a change is content the person asked to read.
  assert.deepEqual(browserResult('workspace/team/run/read', RUN_PAGE), RUN_PAGE_FOR_A_BROWSER)
  const change = { files: [{ path: 'src/a.ts', diff: '+1' }], anything: true }
  assert.equal(browserResult('workspace/team/changes', change), change)
})

test('a browser is sent the desk’s name and each row’s named fields, by the call and by the event, and nothing else of the snapshot', async () => {
  const desk = await online()
  const phone = await pairPhone(desk)
  const { sim } = await pairBrowser(desk)
  // By the call.
  assert.deepEqual((await sim.request('workspace/read', {})).result, BROWSER_VIEW)
  assert.deepEqual((await phone.request('workspace/read', {})).result, snapshot, 'a phone is sent the snapshot whole, as before')
  // By the event: the phone gets the snapshot, the browser its cut of the same event.
  broadcast({ method: 'goal/changed', params: {} } as never)
  const toPhone = await phone.next(m => m.t === 'evt' && m.topic === 'workspace')
  const toBrowser = await sim.next(m => m.t === 'evt' && m.topic === 'workspace')
  assert.deepEqual(toPhone.data, snapshot)
  assert.deepEqual(toBrowser.data, BROWSER_VIEW)
  assert.equal(toBrowser.seq, toPhone.seq, 'one event, cut for the browser as it is sent')
  // Nothing a browser is sent names what the rest of the snapshot holds.
  for (const leak of ['usage', 'memory', 'autonomy', 'models', 'agents', 'pluginJobs', 'workWaiting', 'capabilities', 'workers', 'Agent A', 'dev@example.com', 'Prefers small commits', 'fromPhone', 'cost', 'roomId', 'waiting for your approval']) {
    assert.ok(!JSON.stringify(toBrowser).includes(leak), leak)
  }
  // A change that is nothing to a browser (usage moved) reaches the phone and is not sent to the browser.
  snapshot = snapshotOf({ usage: 99 })
  broadcast({ method: 'goal/changed', params: {} } as never)
  const usageMoved = await phone.next(m => m.t === 'evt' && m.topic === 'workspace')
  // One that is something to it (a title) is sent to both.
  snapshot = snapshotOf({ usage: 99, title: 'Fix the banner for good' })
  broadcast({ method: 'goal/changed', params: {} } as never)
  const titleMoved = await phone.next(m => m.t === 'evt' && m.topic === 'workspace')
  const next = await sim.next(m => m.t === 'evt' && m.topic === 'workspace')
  assert.equal(next.seq, titleMoved.seq, 'the browser’s next event is the title’s')
  assert.ok(next.seq > usageMoved.seq && usageMoved.seq > toBrowser.seq)
  assert.equal(next.data.items[0].title, 'Fix the banner for good')
  assert.equal(sim.inbox.filter(m => m.t === 'evt').length, 0, 'and it heard no other topic and no repeat')
  // On resume, a new connection is sent the same cut of what it missed, and still nothing else.
  sim.close()
  const back = await PhoneSim.create(sim.key)
  await back.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(back)}` })
  await back.auth()
  const ok = await back.next(m => m.t === 'auth.ok')
  assert.deepEqual([ok.kind, ok.tiers], ['browser', ['read']])
  await back.send({ t: 'resume', epoch: ok.epoch, after: toBrowser.seq })
  await back.next(m => m.t === 'resume.ok')
  const resumed = await back.next(m => m.t === 'evt')
  assert.deepEqual([resumed.topic, resumed.seq === usageMoved.seq || resumed.seq === titleMoved.seq], ['workspace', true])
  assert.deepEqual(Object.keys(resumed.data).sort(), ['deskName', 'items'])
  assert.ok(!JSON.stringify(resumed).includes('usage'))
  phone.close(); back.close()
  // The cut itself never passes on what it does not name, whatever it is handed.
  assert.deepEqual(browserWorkSnapshot({ deskName: 'Studio', items: [{ id: 'x', kind: 'team', title: 'T', phase: 'running', line: 'L', updatedAt: 1, secret: 'sk-live', team: { run: { id: 'r', state: 'ready', needs: 0, extra: 1 }, workers: [1] } }], usage: {} }),
    { deskName: 'Studio', items: [{ id: 'x', kind: 'team', title: 'T', phase: 'running', line: 'L', updatedAt: 1, team: { run: { id: 'r', state: 'ready', needs: 0 } } }] })
  assert.deepEqual(browserWorkSnapshot('not a snapshot'), { deskName: '', items: [] })
  assert.deepEqual(browserWorkSnapshot({ deskName: 'Studio', items: [{ id: 'x', kind: 'plugin', phase: 'running', updatedAt: 1 }, null, 'row'] }).items, [], 'a row it cannot read by name is no row')
})

test('the desk lets a browser go when the account ends its link or the desk signs out, and a phone stays', async () => {
  const desk = await online()
  const phone = await pairPhone(desk)
  const first = await pairBrowser(desk, 'First browser')
  const second = await pairBrowser(desk, 'Second browser')
  assert.deepEqual(desk.state().devices.map(device => device.kind ?? 'phone'), ['phone', 'browser', 'browser'])
  // The account ends one browser's link: that browser's row goes, and nothing else.
  relay.notifyRevoked(first.sim.id)
  await until(() => !desk.state().devices.some(device => device.id === first.sim.id), 'the unlinked browser to be dropped')
  assert.deepEqual(desk.state().devices.map(device => device.name), ['Jane’s phone', 'Second browser'])
  // The account ends the phone's link: a phone keeps its pairing on this network, as before.
  relay.notifyRevoked(phone.id)
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.ok(desk.state().devices.some(device => device.id === phone.id), 'the phone’s row stays')
  // Signed out for now, with the sign-in still saved (storage the desk could not open, an account it could not read
  // yet): not a sign-out, and nothing is dropped.
  account.signedOut({ error: 'Your encrypted account could not be opened. The saved file was kept.', held: true })
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.ok(desk.state().devices.some(device => device.id === second.sim.id))
  // The person signs out here: every browser goes, since none has another way in. The phone stays.
  account.reachable(true)
  account.signedOut()
  await until(() => !desk.state().devices.some(device => device.kind === 'browser'), 'the browsers to be dropped at sign-out')
  assert.deepEqual(desk.state().devices.map(device => device.name), ['Jane’s phone'])
  phone.close()
})

test('a sign-out the account made from elsewhere drops every browser too, though the desk hears of it as an error', async () => {
  const desk = await online()
  const phone = await pairPhone(desk)
  await pairBrowser(desk)
  // What the account service says when the account refused this desk's session: signed out, with a notice, and no
  // sign-in held any more (`harnessdesk-account.test.ts` holds the service to that).
  account.signedOut({ error: 'This desk was signed out. Sign in again.' })
  await until(() => !desk.state().devices.some(device => device.kind === 'browser'), 'the browser to be dropped')
  assert.deepEqual(desk.state().devices.map(device => device.name), ['Jane’s phone'])
  phone.close()
})

test('a desk that starts signed out lets go of a browser it still lists: signing out while Mobile was off is a sign-out too', async () => {
  const desk = await online()
  const phone = await pairPhone(desk)
  const { sim } = await pairBrowser(desk)
  phone.close(); sim.close()
  await running!.close()
  running = null
  // Mobile was off while the person signed out. The link starts again and the first thing it hears is signed out.
  account = new FakeAccount(relay)
  const again = await start()
  await until(() => !again.state().devices.some(device => device.kind === 'browser'), 'the browser to be dropped as the link starts')
  assert.deepEqual(again.state().devices.map(device => device.name), ['Jane’s phone'])
})

test('a browser whose link ended while the computer was away is dropped once it is back and reads the account; a phone stays', async () => {
  const desk = await online()
  // A phone and a browser, both linked by the account and both named by its list (each pairing through the relay has
  // the account read once, since the list did not name the device yet).
  const phone = await pairPhone(desk, 'Jane’s phone', 'account')
  const { sim } = await pairBrowser(desk)
  await until(() => account.snapshot.phones.length === 2, 'the account’s list to name both')
  // The computer goes quiet. Meanwhile the person signs out everywhere on the website: both links end, and no
  // `revoked` reaches a desk that is not connected.
  account.ended.add(sim.id).add(phone.id)
  await backAfterAWhile(desk)
  await until(() => !desk.state().devices.some(device => device.kind === 'browser'), 'the browser to be dropped after the read')
  assert.deepEqual(desk.state().devices.map(device => device.name), ['Jane’s phone'], 'a phone keeps its pairing on this network, as before')
  phone.close(); sim.close()
})

test('a browser the account’s list has never named is settled by a read asked after it paired, and by no earlier one', async () => {
  const desk = await online()
  // The account cannot be read while the browser pairs, so its list never names it here.
  account.failReads = true
  const { sim } = await pairBrowser(desk)
  await settled()
  assert.deepEqual(account.snapshot.phones, [], 'never named')
  // A read that fails drops nothing, whatever the account would have said.
  account.ended.add(sim.id)
  await backAfterAWhile(desk)
  await settled()
  assert.ok(desk.state().devices.some(device => device.id === sim.id), 'a failed read is no news')
  // A read that succeeds, asked well after the browser paired, does not name it: its link is gone, and so is its row.
  account.failReads = false
  await backAfterAWhile(desk)
  await until(() => !desk.state().devices.some(device => device.id === sim.id), 'the browser to be dropped by the read')
  sim.close()
})

test('a browser that pairs while a read is under way stays: that read began before its link', async () => {
  const desk = await online()
  const phone = await pairPhone(desk)
  // A read begins and is slow to answer.
  let finish = () => {}
  account.holdRead = new Promise<void>(resolve => { finish = resolve })
  const asked = account.reads
  await backAfterAWhile(desk)
  await until(() => account.reads > asked, 'the read to begin')
  // The browser pairs meanwhile. The slow read answers with the list as it was when it began: without the browser.
  const { sim } = await pairBrowser(desk)
  account.holdRead = null
  finish()
  await settled()
  assert.deepEqual(desk.state().devices.map(device => device.name), ['Jane’s phone', 'Jane’s browser'], 'not dropped by a read older than its link')
  // A later read names it, and it is there as before.
  await backAfterAWhile(desk)
  await settled()
  assert.ok(desk.state().devices.some(device => device.id === sim.id))
  assert.ok(account.snapshot.phones.some(linked => linked.deviceId === sim.id))
  // Paired again with the same key after being dropped, it is a new link: what the list said of the old one is forgotten.
  account.ended.add(sim.id)
  await backAfterAWhile(desk)
  await until(() => !desk.state().devices.some(device => device.id === sim.id), 'the browser to be dropped')
  account.ended.delete(sim.id)
  account.failReads = true
  const link = await desk.pairing('browser')
  const back = await PhoneSim.create(sim.key, decodePairingOffer(link.url))
  await back.connect(`${relay.url}/v1/phone/${DESK}`, back.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(back)}` })
  await back.enroll(back.offer!.enroll, 'Jane’s browser again', 'browser')
  await until(() => desk.state().pending.length > 0, 'the browser to ask')
  desk.allow(desk.state().pending[0]!.id)
  await back.next(m => m.t === 'enroll.ok')
  // An account status that is older than this link (the cached one, say) does not name it, and drops nothing.
  account.emit({ phones: [] })
  await settled()
  assert.ok(desk.state().devices.some(device => device.id === back.id && device.name === 'Jane’s browser again'))
  phone.close(); sim.close(); back.close()
})

test('Use apps counts phones only: a browser neither keeps the switch on after the last phone goes nor counts as one', async () => {
  const desk = await online()
  assert.equal(desk.screen.paired(), 0)
  // A browser alone is no phone: the switch's rule (off with the last phone) never sees one come or go.
  const { sim } = await pairBrowser(desk)
  assert.equal(desk.screen.paired(), 0, 'a paired browser is not a phone that could use apps')
  const phone = await pairPhone(desk)
  assert.equal(desk.screen.paired(), 1)
  // The last phone is removed with the browser still paired: none is left, which is what turns the switch off.
  await desk.revoke(phone.id)
  assert.deepEqual(desk.state().devices.map(device => device.kind ?? 'phone'), ['browser'])
  assert.equal(desk.screen.paired(), 0, 'the browser does not stand in for the phone that went')
  sim.close(); phone.close()
})

test('a browser’s read is run with nothing but what its table allows: it cannot have the desk read usage again', async () => {
  const desk = await online()
  const { sim } = await pairBrowser(desk)
  const phone = await pairPhone(desk)
  // (The link reads the work for itself too, with nothing asked; what is counted is a read run with the option.)
  const refreshed = () => reads.filter(params => (params as { refreshUsage?: boolean } | undefined)?.refreshUsage === true).length
  const before = reads.length
  assert.deepEqual((await sim.request('workspace/read', { refreshUsage: true })).result, BROWSER_VIEW)
  assert.ok(reads.length > before, 'the read ran')
  assert.equal(refreshed(), 0, 'the option is for a section a browser is never sent, and is not passed on')
  await phone.request('workspace/read', { refreshUsage: true })
  assert.equal(refreshed(), 1, 'a phone’s own read is run as it asked')
  sim.close(); phone.close()
})

test('the account’s list of what it links here reaches the window with what this computer holds each device as', async t => {
  // The account's own list: three devices, and nothing that says which is a phone.
  const P = 'P'.repeat(22), B = 'B'.repeat(22), X = 'X'.repeat(22)
  const listed: HarnessDeskAccountStatus = {
    status: 'signedIn', account: { name: 'Jane Doe', email: 'dev@example.com', pictureUrl: null }, desk: { name: 'Studio', reachable: true },
    phones: [{ deviceId: P, name: 'Jane’s phone', lastSeenAt: 5 }, { deviceId: B, name: 'Jane’s browser', lastSeenAt: null }, { deviceId: X, name: 'Something linked', lastSeenAt: null }],
  }
  const kindsSent = (status: HarnessDeskAccountStatus) => status.phones.map(phone => [phone.name, phone.kind])
  // The join itself: by id, from this computer's record. A device stored with no kind is a phone, as before kinds; a
  // device this computer has no record of, or holds as a kind this build has no word for, gets none.
  const kinds = deviceKindsOf([{ id: P }, { id: B, kind: 'browser' }, { id: 'Z'.repeat(22), kind: 'assistant' }])
  assert.deepEqual(kindsSent(withDeviceKinds(listed, kinds)), [['Jane’s phone', 'phone'], ['Jane’s browser', 'browser'], ['Something linked', undefined]])
  assert.deepEqual(withDeviceKinds(listed, kinds).phones[0], { deviceId: P, name: 'Jane’s phone', lastSeenAt: 5, kind: 'phone' }, 'nothing else of an entry is touched')
  const signedOut: HarnessDeskAccountStatus = { status: 'signedOut', desk: listed.desk, phones: [] }
  assert.equal(withDeviceKinds(signedOut, kinds), signedOut, 'a status with no list is sent as it is')

  // On a real host with Mobile off, the kinds come from the saved device list, which is only read.
  const stateDir = tempDir('hd-linked-devices-')
  const device = (id: string, kind?: 'browser'): Device => ({ id, ...(kind ? { kind } : {}), pub: 'p', name: id, tiers: ['read'], pushKey: 'k', kid: 1, createdAt: 1, lastSeenAt: null })
  await mkdir(join(stateDir, 'phone-link'), { recursive: true })
  const saved = await DeviceRegistry.open(join(stateDir, 'phone-link', 'phone-devices.json'))
  await saved.add(device(P))
  await saved.add(device(B, 'browser'))
  assert.deepEqual([...await savedDeviceKinds(stateDir)], [[P, 'phone'], [B, 'browser']])
  assert.deepEqual([...await savedDeviceKinds(tempDir('hd-linked-devices-none-'))], [], 'no saved list names nothing')
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), builtinAgents: tempDir('hd-linked-devices-builtins-'), catalogRefreshMs: 0 })
  t.after(() => host.dispose())
  assert.deepEqual(kindsSent(await host.accountForWindow(listed)), [['Jane’s phone', 'phone'], ['Jane’s browser', 'browser'], ['Something linked', undefined]])
  // Every account answer goes to the window that way: signed out here, it has no list and is sent as it is.
  assert.deepEqual((await host.call('account/status', {})).phones, [])

  // With the phone link running, its live list is what counts: here it has since paired the third device as a browser.
  let live = [{ id: P }, { id: B, kind: 'browser' as const }, { id: X, kind: 'browser' as const }]
  const detach = host.attachPhoneLink({
    state: () => ({ ...phoneLinkOff, enabled: true, deskName: 'Studio', deskId: 'desk-1',
      devices: live.map(one => ({ ...one, name: one.id, tiers: ['read'] as const, createdAt: 1, lastSeenAt: null, route: null })) }),
    onChange: () => () => {}, refresh: () => {},
  } as unknown as PhoneLinkControl)
  assert.deepEqual(kindsSent(await host.accountForWindow(listed)).map(([, kind]) => kind), ['phone', 'browser', 'browser'])
  // Mobile turned off: what the link held is what the list goes on reading as.
  live = [{ id: P }, { id: X, kind: 'browser' }]
  detach()
  assert.deepEqual(kindsSent(await host.accountForWindow(listed)).map(([, kind]) => kind), ['phone', undefined, 'browser'])
})
