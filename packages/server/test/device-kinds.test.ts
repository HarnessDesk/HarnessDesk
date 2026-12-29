import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, test, type TestContext } from 'node:test'
import { AssistantEnrollOk, CloseCode, EnrollOk, decodePairingOffer } from '@harnessdesk/contract'
import { DeviceKindConflict, DeviceRegistry, type Device } from '@harnessdesk/phone-link'
import { RelaySim } from '@harnessdesk/phone-link/relay-sim'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import { assistantName, type AssistantsState, type HarnessDeskAccountStatus, type HostMethodName, type PhoneLinkState, type PhoneTier, type WireNotification } from '@harnessdesk/protocol'
import { ASSISTANT_SURFACE } from '../src/assistant-device.js'
import { Assistants } from '../src/assistants.js'
import { BROWSER_SURFACE, browserResult, browserTeamRun, browserWorkSnapshot } from '../src/browser-device.js'
import { BROWSER_DESK_SURFACE, browserDeskResult, browserLead, browserMayDecide, browserRefusal, browserSurface, browserWords, DECIDE_AT_DESK } from '../src/browser-desk.js'
import { Host, StateStore } from '../src/index.js'
import { deviceKindsOf, savedDeviceKinds, withDeviceKinds } from '../src/linked-devices.js'
import { Logger } from '../src/log.js'
import { ASSISTANT_NEEDS_ACCOUNT, ASSISTANT_NOT_YET, BROWSER_NEEDS_ACCOUNT, BROWSER_NOT_YET, PHONE_POLICY, phoneLinkOff, startPhoneLink, type PhoneLinkControl, type PhoneRelayAccount, type RunningPhoneLink } from '../src/phone-link.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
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
  /** An invite held open until the test lets it finish. */
  holdInvite: Promise<void> | null = null
  async createPhoneInvite(kind?: 'browser' | 'assistant') {
    this.invites.push(kind)
    if (this.holdInvite) await this.holdInvite
    if (kind !== undefined && this.refusesBrowsers) throw new Error('bad request')
    return { invite: 'i'.repeat(43), api: 'https://cloud.example.com', relay: this.relay.url, expiresAt: Date.now() + away + 600_000 }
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
        workers: [{ id: 'seat-1', session: 'agent-a:s1', title: 'writer', seat: { name: 'later-value', agent: 'Agent A', model: 'worker-only-model', brand: 'agentmark' }, status: 'waiting', cost: { micros: 1200 } }],
        run: { id: 'flow-run-1', state: 'needs-you', needs: 1, fromPhone: true, path: [{ name: 'Build', state: 'waiting', laterField: 'later-value' }] } } },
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
    { id: 'goal-1', kind: 'team', title: 'Fix the reconnect banner', project: 'acme-app', phase: 'running', line: 'Building', updatedAt: 40, team: { agents: [{ name: 'Agent A', brand: 'agentmark' }], run: { id: 'flow-run-1', state: 'needs-you', needs: 1, path: [{ name: 'Build', state: 'waiting' }] } } },
    { id: 'agent-a:s9', kind: 'session', title: 'Tidy the settings page', project: 'acme-app', archived: true, phase: 'done', line: 'Archived', updatedAt: 30 },
  ],
}

let home = ''
let relay: RelaySim
let account: FakeAccount
let running: RunningPhoneLink | null = null
let control: PhoneLinkControl | null = null
/** What the host throws for a Run asked for, while a test says so. */
let fails: Error | null = null
/** The Teams the person wrapped, as the host's own list says; and what it throws instead, while a test says so. */
let wrapped: string[] = []
let failsGoals: Error | null = null
let snapshot = snapshotOf()
let broadcast: (notification: WireNotification) => void = () => {}
const calls: string[] = []
/** What the host answers a method with, while a test says so. */
let answers: Record<string, unknown> = {}
/** The same calls, with what each was run with. */
const sent: { readonly method: string; readonly params: unknown }[] = []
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
  sent.length = 0
  answers = {}
  reads.length = 0
  away = 0
  wrapped = []
  failsGoals = null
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
  why: 'The Seat could not be opened: Private Client is signed out.', canStop: true, canRunAgain: true, round: { now: 1, of: 3, laterField: 'later-value' },
  again: { project: 'acme-app', flow: 'plan-and-build', task: 'Fix the banner', laterField: 'later-value' },
  run: 'flow-run-1', team: 'goal-1', flow: { name: 'Build and review', laterField: 'later-value' }, startedBy: 'phone', startedByName: 'Jane’s phone', startedAt: 1_798_000_000_000, endedAt: 1_798_000_600_000,
  state: 'needs-you', reason: 'later-value', stoppedBy: 'assistant', stoppedByName: 'later-value', laterField: 'later-value',
  needs: [
    { kind: 'approval', title: 'Run the tests', detail: 'pnpm test', session: 'agent-a:s1', request: 'approval-7', risk: 'high', laterField: 'later-value' },
    { kind: 'desk', title: 'Merge the change', detail: 'later-value' },
  ],
  steps: [
    { n: 1, at: 0, role: 'implement', kind: 'agent', state: 'done', session: 'agent-a:s1', title: 'later-value', outcome: 'committed', agent: { name: 'later-value', agent: 'Builder', model: 'later-value · fixture-model', runs: 'fixture-model', brand: 'codex', laterField: 'later-value' }, laterField: 'later-value' },
    { n: 2, at: 1, role: 'verify', kind: 'check', state: 'running' },
  ],
  plan: {
    steps: [{ name: 'Implement', kind: 'agent', count: 2 }, { name: 'Verify', kind: 'check' },
      { name: 'Decide', kind: 'person', title: 'later-value', grant: 'later-value', agent: 'later-value' }],
    links: [{ from: 0, to: 1, word: 'committed', command: 'later-value' }, { from: 1, to: 2 }, { from: 2, to: 3 }],
    start: 0,
  },
  subject: { commit: COMMIT, branch: 'team/goal-1', candidates: 1, laterField: 'later-value' },
  checks: [{ name: 'verify', command: 'pnpm test', state: 'passed', exit: 0, timedOut: true, outcome: 'pass', commit: COMMIT, at: 1_798_000_300_000, laterField: 'later-value' }, { name: 'lint', command: 'pnpm lint', state: 'not-run', exit: null, commit: null }],
  reviews: [{ role: 'review', reviewer: { name: 'later-value', agent: 'Reader' }, independent: true, verdict: 'approve', approves: true, commit: COMMIT, at: 1_798_000_400_000, stale: false, laterField: 'later-value' }],
  landing: 'landed', landedInPlace: true,
}
const RUN_PAGE_FOR_A_BROWSER = {
  run: 'flow-run-1', team: 'goal-1', flow: { name: 'Build and review' }, startedBy: 'phone', startedAt: 1_798_000_000_000, endedAt: 1_798_000_600_000,
  state: 'needs-you', stoppedBy: 'assistant',
  needs: [{ kind: 'approval', title: 'Run the tests', detail: 'pnpm test', risk: 'high' }, { kind: 'desk', title: 'Merge the change' }],
  steps: [
    { n: 1, at: 0, role: 'implement', kind: 'agent', state: 'done', outcome: 'committed', agent: { name: 'Builder', model: 'fixture-model', brand: 'codex' } },
    { n: 2, at: 1, role: 'verify', kind: 'check', state: 'running' },
  ],
  plan: {
    steps: [{ name: 'Implement', kind: 'agent', count: 2 }, { name: 'Verify', kind: 'check' }, { name: 'Decide', kind: 'person' }],
    links: [{ from: 0, to: 1, word: 'committed' }, { from: 1, to: 2 }],
    start: 0,
  },
  subject: { commit: COMMIT, branch: 'team/goal-1', candidates: 1 },
  checks: [{ name: 'verify', command: 'pnpm test', state: 'passed', exit: 0, timedOut: true, outcome: 'pass', commit: COMMIT, at: 1_798_000_300_000 }, { name: 'lint', command: 'pnpm lint', state: 'not-run', exit: null, commit: null }],
  reviews: [{ role: 'review', reviewer: { name: 'Reader' }, independent: true, verdict: 'approve', approves: true, commit: COMMIT, at: 1_798_000_400_000, stale: false }],
  landing: 'landed', landedInPlace: true,
}

const KEY = '0b9d4c1e-3a7f-4e2b-8c55-91d2a6f7e004'
/** A phone's later actions, each of them, the words for the Lead's worker included (docs/phone-actions.md). No other kind has one. */
const laterActions = [
  ['workspace/session/steer', { id: 'agent-a:s1', text: 'Tests first', key: KEY }], ['workspace/session/queue', { id: 'agent-a:s1', action: 'now', queued: 'q1' }],
  ['workspace/session/tasks', { id: 'agent-a:s1' }], ['workspace/session/task/stop', { id: 'agent-a:s1', task: 'bash_1', token: 't-0123456789abcdef' }],
  ['workspace/session/unread', { id: 'agent-a:s1' }], ['workspace/team/findings', { id: 'goal-1' }],
  ['workspace/team/check/preview', { id: 'goal-1', check: 'verify', key: KEY }], ['workspace/team/check/retry', { id: 'goal-1', check: 'verify', key: KEY }],
  ['workspace/team/findings/decide', { id: 'goal-1', stamp: 'a'.repeat(64), key: KEY, back: ['f-1234567890abcdef'], dismiss: [] }],
  ['lead/steer', { text: 'Tests first', key: KEY }],
] as const

const start = async (over: { readonly host?: Host; readonly soon?: boolean } = {}) => {
  const host = over.host ? {
    call: (method: string, params: unknown) => over.host!.call(method as never, params as never),
    addBroadcaster: (listener: (notification: WireNotification) => void) => over.host!.addBroadcaster(listener),
    attachPhoneLink: (attached: PhoneLinkControl) => { control = attached; return over.host!.attachPhoneLink(attached) },
    assistantProjects: () => over.host!.assistantProjects(),
    accountNames: () => over.host!.accountNames(),
    earlierAnswer: (...asked: Parameters<Host['earlierAnswer']>) => over.host!.earlierAnswer(...asked),
  } : {
    call: async (method: string, params: unknown) => {
      calls.push(method)
      sent.push({ method, params })
      if (method === 'workspace/read') { reads.push(params); return Object.hasOwn(answers, method) ? answers[method] : snapshot }
      if (fails && method === 'workspace/team/run/read') throw fails
      if (method === 'workspace/team/run/read') return RUN_PAGE
      if (method === 'goal/list') { if (failsGoals) throw failsGoals; return [{ goal: { id: 'goal-1', state: wrapped.includes('goal-1') ? 'wrapped' : 'open', root: '/work/acme-app' } }] }
      if (method === 'phone/state') return control!.state()
      if (method === 'phone/unpair') return {}
      if (Object.hasOwn(answers, method)) { if (answers[method] instanceof Error) throw answers[method]; return answers[method] }
      return { echoed: method }
    },
    addBroadcaster: (listener: (notification: WireNotification) => void) => { broadcast = listener; return () => {} },
    attachPhoneLink: (attached: PhoneLinkControl) => { control = attached },
    assistantProjects: () => ({ offered: ['acme-app'], of: (folder: string) => folder === '/work/acme-app' ? 'acme-app' : null }),
    accountNames: () => [{ typed: 'Private Client', agent: 'Agent A 2' }, { typed: 'Private', agent: 'Agent B 2' }, { typed: '🦊', agent: 'Agent C 2' }, { typed: 'first', agent: 'Agent D 2' }, { typed: 'Agent A', agent: 'Agent A 3' }],
  }
  running = await startPhoneLink(host as never, new Logger('test', { console: false }), {
    home, host: '127.0.0.1', includeLoopback: true, name: 'Studio', account, workspaceDelayMs: 20, relay: { heartbeatMs: 40, random: () => 0, maxBackoffMs: 20 },
    now: () => Date.now() + away,
    // What the link waits for, at once, when a test asks for it.
    ...(over.soon ? { setTimer: (fn: () => void, ms: number) => setTimeout(fn, Math.min(ms, 20)), clearTimer: (timer: unknown) => { clearTimeout(timer as never) } } : {}),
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
const online = async (over?: Parameters<typeof start>[0]) => { const desk = await start(over); account.reachable(true); await relayIs('connected'); return desk }

/** A browser pairs the only way it can: with its link, through the account's relay. */
const pairBrowser = (desk: PhoneLinkControl, name = 'Jane’s browser') => pairLinked(desk, 'browser', name)
/** An assistant's service pairs the same way, with the person's answer: Start work ticked or not. */
const pairAssistant = (desk: PhoneLinkControl, tiers?: readonly PhoneTier[], name = 'Example Assistant') => pairLinked(desk, 'assistant', name, tiers)
const pairLinked = async (desk: PhoneLinkControl, kind: 'browser' | 'assistant', name: string, tiers?: readonly PhoneTier[]) => {
  const { sim, link, asked } = await asksToPair(desk, kind, name)
  desk.allow(asked.id, tiers)
  const ok = await sim.next(m => m.t === 'enroll.ok')
  // What the desk says to each is what the contract says it says: an assistant's answer is its own, and shorter.
  assert.ok((kind === 'assistant' ? AssistantEnrollOk : EnrollOk).safeParse(ok).success, JSON.stringify(ok))
  return { sim, link, asked, ok }
}
/** One that has shown its code and waits for the person. */
const asksToPair = async (desk: PhoneLinkControl, kind: 'browser' | 'assistant', name: string) => {
  const link = await desk.pairing(kind)
  const sim = await PhoneSim.fromCode(link.url)
  await sim.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(sim)}` })
  await sim.enroll(sim.offer!.enroll, name, kind)
  await until(() => desk.state().pending.length > 0, `the ${kind} to ask`)
  return { sim, link, asked: desk.state().pending[0]! }
}
/** Holds the next device being written until the test lets it, and says when the write was asked for. */
const heldWrite = (t: TestContext) => {
  const { add } = DeviceRegistry.prototype
  let release = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  const write = { begun: false, release }
  t.mock.method(DeviceRegistry.prototype, 'add', async function (this: DeviceRegistry, device: Device) {
    write.begun = true
    await gate
    await add.call(this, device)
  })
  return write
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
/** The next devices let in are written as let in under the words before these: what a desk updated since then holds. */
const olderWords = (t: TestContext) => {
  const { add } = DeviceRegistry.prototype
  t.mock.method(DeviceRegistry.prototype, 'add', async function (this: DeviceRegistry, device: Device) { await add.call(this, device.kind === 'browser' ? { ...device, agreed: 1 } : device) })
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

test('turning Reachable off, or signing out, ends a code for a device that has no other way in; a phone’s stands', async () => {
  const desk = await online()
  const back = async () => { account.reachable(true); await relayIs('connected') }
  for (const [kind, off] of [['assistant', () => account.reachable(false)], ['browser', () => account.reachable(false)], ['assistant', () => account.signedOut()]] as const) {
    const link = await desk.pairing(kind), sim = await PhoneSim.fromCode(link.url)
    off()
    assert.ok(desk.state().replacedCodes.includes(link.id), 'the page that showed it is told')
    await back()
    // A copy of it, shown once the way in is open again: nobody is asked, and nothing is paired.
    await sim.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(sim)}` })
    await sim.enroll(sim.offer!.enroll, 'Jane’s other one', kind)
    const refused = await sim.next(m => m.t === 'error' || m.t === 'enroll.ok')
    assert.deepEqual([refused.t, refused.message], ['error', 'pairing code not accepted'])
    assert.deepEqual([desk.state().pending, desk.state().devices], [[], []])
    sim.close()
  }
  // Turned off while the account was still making the invite: no code is made.
  let release = () => {}
  account.holdInvite = new Promise<void>(resolve => { release = resolve })
  const asked = account.invites.length, made = desk.pairing('assistant')
  await until(() => account.invites.length > asked, 'the invite to be asked for')
  account.reachable(false)
  release()
  account.holdInvite = null
  await assert.rejects(made, /Reachable/)
  // A phone's code also works on this network, and that way in is still open.
  await back()
  const code = await desk.pairing(), before = desk.state().replacedCodes.length
  account.reachable(false)
  assert.equal(desk.state().replacedCodes.length, before)
  const phone = await PhoneSim.fromCode(code.url)
  await phone.open(running!.service.port, phone.offer!.deskPub)
  await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
  await until(() => desk.state().pending.length === 1, 'the phone to ask')
  phone.close()
})

test('a browser let in under older words is held to four calls and one topic, whatever is turned on for it', async t => {
  const desk = await online()
  olderWords(t)
  const { sim, asked, ok } = await pairBrowser(desk)
  assert.equal(asked.kind, 'browser', 'the dialog asks about a browser, from the desk’s own record')
  assert.deepEqual([ok.kind, ok.tiers], ['browser', ['read']])
  assert.deepEqual(desk.state().devices.map(device => [device.name, device.kind, device.tiers, device.olderWords]), [['Jane’s browser', 'browser', ['read'], true]])
  // Everything a phone may ask for that is not in a browser's table: refused as off its surface, and never dispatched.
  const refusedForABrowser = [
    ['lead/thread/read', {}], ['workspace/thread/read', { id: 'agent-a:s1' }], ['workspace/session/changes', { id: 'agent-a:s1' }],
    ['workspace/approval/decide', { id: 'x', session: 'agent-a:s1', allow: true }], ['workspace/team/start', { project: 'acme-app', goal: 'Do it', flow: 'plan' }],
    ['workspace/team/stop', { id: 'goal-1', key: '0b9d4c1e-3a7f-4e2b-8c55-91d2a6f7e003' }], ['workspace/team/preview', {}], ['workspace/sessions/list', {}],
    ['phone/sessions/list', {}], ['phone/dashboard/read', {}], ['lead/inbox/read', {}], ['workspace/session/start', { text: 'Hello' }],
  ] as const
  for (const [method, params] of refusedForABrowser) assert.equal((await sim.request(method, params)).error.code, 'notOnPhoneSurface', method)
  // A phone's later actions, each of them, the words for the Lead's worker included: none is on a browser's table.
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
  // Seeing this computer's apps can never be added, and a tier the desk turned on opens no call its table leaves out.
  await running!.service.setTiers(sim.id, ['read', 'run', 'answer', 'screen'])
  assert.deepEqual(desk.state().devices[0]!.tiers, ['read', 'run', 'answer'])
  assert.equal((await sim.request('workspace/team/stop', { id: 'goal-1', key: '0b9d4c1e-3a7f-4e2b-8c55-91d2a6f7e003' })).error.code, 'notOnPhoneSurface')
  // What is in its table works.
  // The run page too is built by naming what goes in. It comes without who started the Run by name and without the
  // ids the answer calls take, which a browser can never make; and a field it does not name stays behind.
  const page = (await sim.request('workspace/team/run/read', { id: 'goal-1' })).result
  assert.deepEqual(page, RUN_PAGE_FOR_A_BROWSER)
  for (const kept of ['startedByName', 'Jane’s phone', 'stoppedByName', 'Jane’s helper', 'agent-a:s1', 'approval-7', 'laterField', 'later-value']) assert.ok(!JSON.stringify(page).includes(kept), kept)
  // What may be done to the Run is read for the browser the link proved, never for the one a request names.
  await sim.request('workspace/team/run/read', { id: 'goal-1', phone: 'someone-else' })
  assert.deepEqual(sent.filter(one => one.method === 'workspace/team/run/read').map(one => (one.params as { phone?: string }).phone), [sim.id, sim.id])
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
  assert.deepEqual([odd.startedBy, odd.landing, 'reason' in odd, odd.needs, odd.steps.length, odd.checks, odd.reviews.length, odd.subject], ['other', 'not-ready', false, [], 1, [], 1, { commit: null, candidates: 0 }])
  // What is no run page at all is refused, never sent on as it came.
  for (const not of [null, 'a page', [], { run: 'r', team: 't' }, { run: 'r', team: 't', state: 'made-up' }, { team: 't', state: 'running' }]) assert.throws(() => browserTeamRun(not), /cannot be shown/)
  // Only that call's answer is cut this way; the work's rows have their own cut, and a change is content the person asked to read.
  assert.deepEqual(browserResult('workspace/team/run/read', RUN_PAGE), RUN_PAGE_FOR_A_BROWSER)
  const change = { files: [{ path: 'src/a.ts', diff: '+1' }], anything: true }
  assert.equal(browserResult('workspace/team/changes', change), change)
})

test('a browser let in under older words is sent the desk’s name and each row’s named fields, by the call and by the event, and nothing else of the snapshot', async t => {
  const desk = await online()
  olderWords(t)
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
  for (const leak of ['usage', 'memory', 'autonomy', 'models', 'worker-only-model', 'agent-a:s1', 'seat-1', '"status"', 'later-value', 'pluginJobs', 'workWaiting', 'capabilities', 'workers', '"model"', 'dev@example.com', 'Prefers small commits', 'fromPhone', 'cost', 'roomId', 'waiting for your approval']) {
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

/** A conversation, an answer with a name the person typed for the account and things a later change might add. */
const THREAD = {
  id: 'agent-a:s1', title: 'Why the count drifts', project: 'acme-app', status: 'asksYou', usedTokens: 900, context: { used: 10, size: 100, laterField: 'later-value' }, laterField: 'later-value',
  agent: { name: 'later-value', agent: 'Agent A', model: 'Model One', brand: 'agentmark' },
  turns: [
    { type: 'you', id: 't1', text: 'Why does it drift?', attachments: [] }, { type: 'agent', id: 't2', markdown: 'It is lowered **twice**.' },
    { type: 'work', id: 't3', seconds: 3, summary: 'Ran 1 command', steps: [{ id: 's', kind: 'run', title: 'Run the tests', files: [], failed: false, command: 'pnpm test', output: ['ok'], todos: [], laterField: 'later-value' }] },
    { type: 'approval', id: 'a1', title: 'Run a command', command: 'rm -rf dist', why: 'Clean', highRisk: true, state: 'pending', who: 'later-value', sessionGrant: 'later-value' },
    { type: 'laterTurn', id: 'x', text: 'later-value' }, { type: 'approval', id: 'a2', title: 'later-value', why: '', highRisk: false, state: 'pending' },
  ],
}
const contract = { digest: 'd'.repeat(64), goal: 'Fix the banner', project: { id: 'p', path: '/home/dev/acme-app' }, steps: [{ title: 'Fix it', assignments: [{ role: 'fixer', ceiling: 'edit', agent: 'later-value' }] }], assertions: [{ id: 'c1', kind: 'check', description: 'The tests pass' }], caps: { usdMicros: 5, rounds: 3 }, publicationRepository: null }
const LEAD = {
  revision: 7, wayOut: 'resume', canStop: true, stage: 'you-answer', settings: { name: 'lex', memory: 'later-value' }, spendUsdMicros: 77, activity: null,
  thread: {
    state: 'awaiting-plan', olderMessages: 2, contract, budget: { leadUsdMicros: 77, caps: { usdMicros: 5, rounds: 3 } },
    messages: [{ id: 'm1', role: 'user', text: 'Fix it', at: 1, device: { label: 'later-value' } }, { id: 'm2', role: 'assistant', text: 'Which one?', at: 2, ask: { question: 'Which?', options: [{ id: 'o1', label: 'This' }, { id: 'o2', label: 'That' }], recommended: 'o1' } }],
    cards: [
      { id: 'plan-1', type: 'plan', revision: 3, contractDigest: contract.digest, at: 3, contract },
      { id: 'plan-2', type: 'plan', revision: 3, contractDigest: contract.digest, at: 3, contract: { ...contract, repeat: { every: 'day', at: '09:00' } } },
      { id: 'plan-3', type: 'plan', revision: 3, contractDigest: contract.digest, at: 3, contract: { ...contract, steps: [{ title: 'Fix it', assignments: [{ role: 'fixer', ceiling: 'later-value' }] }] } },
      { id: 'res-1', type: 'result', revision: 4, contractDigest: contract.digest, at: 4, outcome: 'reviewed', summary: 'Done.', budget: { leadUsdMicros: 77 } },
      { id: 'res-2', type: 'result', revision: 4, contractDigest: contract.digest, at: 4, outcome: 'reviewed', summary: 'Done.', publication: 'push' },
      { id: 'res-3', type: 'result', revision: 4, contractDigest: contract.digest, at: 4, outcome: 'accepted', summary: 'Done.' },
      { id: 'bud-1', type: 'budget-change', revision: 5, contractDigest: null, proposed: { usdMicros: 77 } }, { id: 'warn', type: 'allowance-warning', revision: 5, contractDigest: null },
    ],
  },
  personActions: [{ kind: 'worker-approval', id: 'w1', runId: 'r', role: 'fixer', request: 'pnpm install', choices: ['yes-once', 'yes-goal', 'no'] }, { kind: 'check', id: 'c1', runId: 'r', name: 'verify', command: 'pnpm test' }],
}

test('a browser let in under today’s words reads conversations, and does nothing until the person turns it on', async () => {
  const desk = await online()
  const { sim, ok } = await pairBrowser(desk)
  assert.deepEqual([ok.kind, ok.tiers], ['browser', ['read']])
  assert.equal(desk.state().devices[0]!.olderWords, undefined)
  answers['workspace/thread/read'] = THREAD
  const thread = (await sim.request('workspace/thread/read', { id: 'agent-a:s1' })).result
  assert.deepEqual(thread.agent, { name: 'Agent A', brand: 'agentmark', model: 'Model One' })
  assert.deepEqual(thread.turns.map((turn: { type: string }) => turn.type), ['you', 'agent', 'work', 'approval'], 'a turn it does not know, and a request it cannot read whole, are left out')
  assert.equal(thread.usedTokens, 900)
  assert.ok(!JSON.stringify(thread).includes('later-value'), JSON.stringify(thread))
  // Every call that starts or answers something is refused by its tier until it is turned on, and none reaches the host.
  const doing = Object.entries(BROWSER_DESK_SURFACE.methods).filter(([, tier]) => tier !== 'read')
  for (const [method] of doing) assert.equal((await sim.request(method, {})).error.code, 'tierNotGranted', method)
  assert.deepEqual(calls.filter(method => doing.some(([one]) => one === method)), [])
  // What is not in its table is not a browser's, with everything on that can be.
  await desk.turnTier(sim.id, 'run', true)
  await desk.turnTier(sim.id, 'answer', true)
  assert.deepEqual(desk.state().devices[0]!.tiers, ['read', 'run', 'answer'])
  const others = Object.keys(PHONE_POLICY.methods).filter(method => !Object.hasOwn(BROWSER_DESK_SURFACE.methods, method))
  for (const method of ['screen/state', 'phone/signin/start', 'workspace/session/delete', 'workspace/team/wrap', 'lead/settings/phone', 'lead/repeat/control', 'lead/steer', 'workspace/undo']) assert.ok(!Object.hasOwn(BROWSER_DESK_SURFACE.methods, method), method)
  for (const method of others) assert.equal((await sim.request(method, {})).error.code, 'notOnPhoneSurface', method)
  // The questions asked before something may act for the first time (a plugin's install and what its steps may do, an
  // assistant, a folder that becomes a project) are asked and answered at the computer. No paired device can do either.
  for (const method of ['plugin/inspect', 'plugin/install', 'plugin/setEnabled', 'plugin/rollback', 'plugin/reload/allow', 'plugin/proposedApi/set', 'consent/policy/set', 'consent/policy/propose', 'consent/policy/decline',
    'assistants/state', 'assistants/answer', 'assistants/update', 'client/hello', 'client/project/show', 'client/plugin/install', 'client/plugin/set', 'workspace/open'] satisfies readonly HostMethodName[]) {
    assert.ok(!Object.hasOwn(PHONE_POLICY.methods, method), method)
    assert.equal((await sim.request(method, {})).error.code, 'notOnPhoneSurface', method)
  }
  // Each call it has is a phone's too, at the tier a phone needs for it.
  for (const [method, tier] of Object.entries(BROWSER_DESK_SURFACE.methods)) assert.equal(PHONE_POLICY.methods[method], tier, method)
  sim.close()
})

test('a switch turned on or off reaches the open page and the next call', async () => {
  const desk = await online()
  const { sim } = await pairBrowser(desk)
  const may = async () => (await sim.request('workspace/read', {})).result.may
  assert.deepEqual(await may(), { start: false, answer: false })
  const start = { project: 'acme-app', worktree: true, text: 'Start in isolation', key: KEY }
  assert.equal((await sim.request('workspace/session/start', start)).error.code, 'tierNotGranted')
  await desk.turnTier(sim.id, 'run', true)
  assert.deepEqual((await sim.next(m => m.t === 'evt' && m.topic === 'workspace')).data.may, { start: true, answer: false }, 'the page is told, though no work moved')
  const send = { id: 'agent-a:s1', text: 'Tests first', key: KEY }
  assert.ok((await sim.request('workspace/session/send', send)).result)
  assert.deepEqual(JSON.parse(JSON.stringify(sent.find(one => one.method === 'workspace/session/send')!.params)), { ...send, device: { id: `phone:${sim.id}`, label: 'Jane’s browser' }, phone: sim.id }, 'the desk says who asks')
  answers['workspace/session/start'] = { id: 'agent-a:new-worktree-session' }
  assert.deepEqual((await sim.request('workspace/session/start', start)).result, { id: 'agent-a:new-worktree-session' })
  assert.deepEqual(JSON.parse(JSON.stringify(sent.find(one => one.method === 'workspace/session/start')!.params)), { ...start, device: { id: `phone:${sim.id}`, label: 'Jane’s browser' }, phone: sim.id })
  await desk.turnTier(sim.id, 'run', false)
  assert.equal((await sim.request('workspace/session/send', send)).error.code, 'tierNotGranted')
  assert.equal((await sim.request('workspace/session/start', start)).error.code, 'tierNotGranted')
  assert.deepEqual((await sim.next(m => m.t === 'evt' && m.topic === 'workspace')).data.may, { start: false, answer: false })
  sim.close()
})

test('a reply that was taken is told of again when the browser asks after Start work went off, and goes to the agent once', async t => {
  const work = tempDir('hd-late-answer-project-')
  const host = new Host({ logger: silent, state: new StateStore(join(tempDir('hd-late-answer-state-'), 'state.json')), builtinAgents: tempDir('hd-late-answer-builtins-'), catalogRefreshMs: 0 })
  const runtime = new FakeRuntime(), given: string[] = []
  // Each message ends its turn at once, so a second one would go out too and not wait.
  runtime.onSend = (session, text) => { given.push(text); session.finish('Done.') }
  host.register(runtime)
  await host.start()
  t.after(() => host.dispose())
  await host.call('workspace/open', { path: work })
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const id = `${runtime.info.id}:${session.id}`
  const desk = await online({ host })
  const { sim } = await pairBrowser(desk)
  // A browser that may also answer writes to any conversation; its Answer stays on, and Start work alone goes off.
  await desk.turnTier(sim.id, 'run', true)
  await desk.turnTier(sim.id, 'answer', true)
  const reply = { id, text: 'Tests first', key: KEY }
  const taken = await sim.request('workspace/session/send', reply)
  assert.ok(taken.result && !taken.result.code, JSON.stringify(taken))
  assert.deepEqual(given, ['Tests first'])
  await desk.turnTier(sim.id, 'run', false)
  assert.deepEqual((await sim.request('workspace/session/send', reply)).result, taken.result)
  const refused = { code: 'tierNotGranted', message: 'This device was not allowed to do that.' }
  assert.deepEqual((await sim.request('workspace/session/send', { ...reply, key: KEY.replace(/4$/, '5') })).error, refused)
  assert.deepEqual((await sim.request('workspace/session/steer', reply)).error, refused)
  // An assistant is told nothing by this way, and another browser nothing of this one's.
  const second = await pairBrowser(desk, 'Another browser')
  assert.deepEqual((await second.sim.request('workspace/session/send', reply)).error, refused)
  // What it asked before it was removed is not told to it once it is let in again.
  assert.deepEqual(await host.earlierAnswer(sim.id, 0, 'workspace/session/send', reply), { answer: taken.result })
  assert.equal(await host.earlierAnswer(sim.id, Date.now() + 1, 'workspace/session/send', reply), null)
  assert.deepEqual(given, ['Tests first'], 'the agent was given it once')
  sim.close(); second.sim.close()
})

test('a paired browser receives the writer refusal and can ask for a copy under Start work', async () => {
  const desk = await online()
  const { sim } = await pairBrowser(desk)
  const request = { id: 'agent-a:s1', text: 'Continue here', key: KEY }
  assert.equal((await sim.request('workspace/session/continueInCopy', request)).error.code, 'tierNotGranted')
  await desk.turnTier(sim.id, 'run', true)
  const message = 'This conversation is open in the agent’s other app.'
  answers['workspace/session/send'] = Object.assign(new Error(message), { wireCode: 'sessionBusy' })
  assert.deepEqual((await sim.request('workspace/session/send', request)).error, { code: 'sessionBusy', message })

  answers['workspace/session/continueInCopy'] = { id: 'agent-a:copy', privateField: 'discard' }
  assert.deepEqual((await sim.request('workspace/session/continueInCopy', { ...request, phone: 'other-device' })).result, { id: 'agent-a:copy' })
  assert.deepEqual(JSON.parse(JSON.stringify(sent.find(one => one.method === 'workspace/session/continueInCopy')!.params)), {
    ...request, phone: sim.id, device: { id: `phone:${sim.id}`, label: 'Jane’s browser' },
  })
  sim.close()
})

test('a browser’s switches are changed one at a time, against what the desk holds', async () => {
  const desk = await online()
  const { sim } = await pairBrowser(desk)
  // A window that has not heard of the other's press names only its own switch.
  await Promise.all([desk.turnTier(sim.id, 'run', true), desk.turnTier(sim.id, 'answer', true)])
  assert.deepEqual(desk.state().devices[0]!.tiers, ['read', 'run', 'answer'])
  await desk.turnTier(sim.id, 'run', false)
  await desk.turnTier(sim.id, 'answer', true)
  assert.deepEqual(desk.state().devices[0]!.tiers, ['read', 'answer'])
  // A whole list, which would put back what the window had read, is not taken for a browser; one switch is not a phone's.
  await assert.rejects(desk.setTiers(sim.id, ['read', 'run', 'answer']), /one at a time/)
  assert.deepEqual(desk.state().devices[0]!.tiers, ['read', 'answer'])
  await assert.rejects(desk.turnTier('nobody', 'run', true), /not paired/)
  sim.close()
})

test('a browser that comes back after thirty days reads and does no more, and its row says why', async () => {
  const desk = await online()
  const { sim: first } = await pairBrowser(desk)
  await desk.turnTier(first.id, 'run', true)
  await desk.turnTier(first.id, 'answer', true)
  assert.equal(desk.state().devices[0]!.unusedOff, undefined)
  first.close()
  await until(() => desk.state().devices[0]!.route === null, 'the browser to be gone')
  await settled()
  away += 31 * 24 * 60 * 60_000
  await running!.service.restUnused()
  assert.deepEqual([desk.state().devices[0]!.tiers, desk.state().devices[0]!.unusedOff], [['read'], ['run', 'answer']])
  await desk.turnTier(first.id, 'run', true)
  assert.deepEqual([desk.state().devices[0]!.tiers, desk.state().devices[0]!.unusedOff], [['read', 'run'], ['answer']], 'turned on again for a browser that is away')
  await running!.service.restUnused()
  assert.deepEqual(desk.state().devices[0]!.tiers, ['read', 'run'])
  const back = async () => {
    const sim = await PhoneSim.create(first.key, first.offer)
    await sim.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(sim)}` })
    await sim.auth()
    await sim.next(m => m.t === 'auth.ok')
    return sim
  }
  let sim = await back()
  assert.deepEqual((await sim.request('workspace/read', {})).result.may, { start: true, answer: false }, 'back within its thirty days')
  sim.close()
  await until(() => desk.state().devices[0]!.route === null, 'the browser to be gone')
  await settled()
  // Nothing looks while it is away this time: coming back is what settles it.
  away += 31 * 24 * 60 * 60_000
  sim = await back()
  assert.deepEqual((await sim.request('workspace/read', {})).result.may, { start: false, answer: false })
  assert.equal((await sim.request('workspace/session/send', { id: 'agent-a:s1', text: 'Tests first', key: KEY })).error.code, 'tierNotGranted')
  assert.deepEqual([...desk.state().devices[0]!.unusedOff!].sort(), ['answer', 'run'])
  sim.close()
})

test('a computer that was off for those thirty days shows the browser’s switches off as soon as it starts', async () => {
  const desk = await online()
  const { sim } = await pairBrowser(desk)
  await desk.turnTier(sim.id, 'run', true)
  await running!.close()
  sim.close()
  away += 31 * 24 * 60 * 60_000
  const again = await start()
  assert.deepEqual([again.state().devices[0]!.tiers, again.state().devices[0]!.unusedOff], [['read'], ['run']])
})

test('a browser’s connection the computer slept through does not count as thirty days of being here', async () => {
  const desk = await online()
  const { sim } = await pairBrowser(desk)
  await desk.turnTier(sim.id, 'run', true)
  // The browser went away while the computer slept: its connection still looks open when the computer wakes.
  away += 31 * 24 * 60 * 60_000
  assert.equal(desk.state().devices[0]!.route, 'account')
  // It has not gone after all, and asks before the desk looked by itself: it has to sign in again first.
  await sim.send({ t: 'req', id: 'late', method: 'workspace/session/send', params: { id: 'agent-a:s1', text: 'Tests first', key: KEY } })
  await until(() => sim.closed !== null, 'the old connection to end')
  assert.ok(!calls.includes('workspace/session/send'))
  await until(() => desk.state().devices[0]!.tiers.length === 1, 'its switches to go off')
  assert.deepEqual([desk.state().devices[0]!.tiers, desk.state().devices[0]!.unusedOff], [['read'], ['run']])
  sim.close()
})

test('a browser used until the computer quit counts its thirty days from then', async () => {
  const hour = 60 * 60_000
  const desk = await online()
  const { sim } = await pairBrowser(desk)
  await desk.turnTier(sim.id, 'run', true)
  away += 5 * hour
  assert.ok((await sim.request('workspace/read', {})).result)
  await running!.close()
  sim.close()
  away += 30 * 24 * hour - 4 * hour
  assert.deepEqual((await start()).state().devices[0]!.tiers, ['read', 'run'])
})

test('a silent connection from while the clock was ahead has its thirty days, and no more', async () => {
  const day = 24 * 60 * 60_000
  away += 20 * day
  const desk = await online()
  const { sim } = await pairBrowser(desk)
  await desk.turnTier(sim.id, 'run', true)
  // The clock is put right, and the connection stays open without a word.
  away -= 20 * day
  await running!.service.restUnused()
  assert.deepEqual(desk.state().devices[0]!.tiers, ['read', 'run'])
  for (const days of [10, 11, 10]) { away += days * day; await running!.service.restUnused() }
  assert.deepEqual([desk.state().devices[0]!.tiers, desk.state().devices[0]!.unusedOff], [['read'], ['run']])
  sim.close()
})

test('releasing a waiting reply says which browser asked', async () => {
  const desk = await online()
  const { sim } = await pairBrowser(desk)
  await desk.turnTier(sim.id, 'run', true)
  await sim.request('workspace/session/queue', { id: 'agent-a:s1', action: 'continue', phone: 'someone-else' })
  assert.equal((sent.find(one => one.method === 'workspace/session/queue')!.params as { phone?: string }).phone, sim.id)
  sim.close()
})

test('a slow snapshot says what the browser may do when it is sent, not when it was asked for', async () => {
  const desk = await online()
  const { sim } = await pairBrowser(desk)
  await desk.turnTier(sim.id, 'run', true)
  let answer: (value: unknown) => void = () => {}
  await settled()
  calls.length = 0
  answers['workspace/read'] = new Promise(resolve => { answer = resolve })
  const asked = sim.request('workspace/read', {})
  await until(() => calls.includes('workspace/read'), 'the read to reach the host')
  await desk.turnTier(sim.id, 'run', false)
  answer({ ...snapshotOf(), capabilities: { startSession: true, attach: false, chooseModel: true, chooseAgent: true, choosePermissions: true, denyWithReason: true } })
  const made = (await asked).result
  assert.deepEqual([made.may, made.capabilities.denyWithReason], [{ start: false, answer: false }, false])
  delete answers['workspace/read']
  sim.close()
})

test('a refusal that names an account by the name typed for it reaches a browser with the agent’s own name', async () => {
  const desk = await online()
  const { sim } = await pairBrowser(desk)
  await desk.turnTier(sim.id, 'run', true)
  const start = { text: 'Hello', key: KEY }, preview = { project: 'acme-app', goal: 'Fix it', flow: 'f', revision: 'r'.repeat(64), key: KEY }
  answers['workspace/session/start'] = { id: '', problem: 'Private Client has no models available. Sign in to Private Client on the computer.', code: 'failed' }
  assert.equal((await sim.request('workspace/session/start', start)).result.problem, 'Agent A 2 has no models available. Sign in to Agent A 2 on the computer.')
  answers['workspace/team/preview'] = { key: KEY, problem: 'No agent on this computer can take the review seat now. Private Client is signed out; Private is not.', code: 'agentUnavailable' }
  assert.equal((await sim.request('workspace/team/preview', preview)).result.problem, 'No agent on this computer can take the review seat now. Agent A 2 is signed out; Agent B 2 is not.')
  answers['workspace/agent/models'] = { id: 'agent-a', name: 'Private Client', agent: 'Agent A 2', models: [], unavailable: 'Private Client has no models available.' }
  assert.deepEqual((await sim.request('workspace/agent/models', { agent: 'agent-a' })).result, { id: 'agent-a', name: 'Agent A 2', models: [], unavailable: 'Agent A 2 has no models available.' })
  // A sentence that was thrown, one cut to fit, and words that only look like the name.
  for (const [thrown, said] of [
    ['Reopen this conversation at the desk to continue with "Private Client".', 'Reopen this conversation at the desk to continue with "Agent A 2".'],
    ['Sign in again on the computer to go on with Private Cl…', 'Sign in again on the computer to go on with Agent A 2'],
    ['Privately, this phone cannot do that.', 'Privately, this browser cannot do that.'],
    // A name of one mark, one that is a word of the desk's own sentences, and one that begins an agent's name.
    ['🦊 has no models available.', 'Agent C 2 has no models available.'],
    ['The session was created, but its first message did not start.', 'The session was created, but its first message did not start.'],
    ['Agent A 2 is signed out, and Agent A is not.', 'Agent A 2 is signed out, and Agent A 3 is not.'],
  ] as const) {
    answers['workspace/session/send'] = new Error(thrown)
    assert.equal((await sim.request('workspace/session/send', { id: 'agent-a:s1', text: 'Hello', key: KEY })).error.message, said)
  }
  sim.close()
})

test('a browser is not sent the limits the desk writes to its Lead, only the task’s title', () => {
  const at = (id: string, more: object) => ({ id, role: 'user', at: 1, state: 'answered', ...more })
  const redraft = 'Draft a fresh reviewed plan for this recurring task. Repeat every day. Keep it to 5000000 microdollars and 6 rounds per run. Tidy the importer'
  const long = `Tidy ${'the importer '.repeat(20)}`
  const texts = (messages: object[]) => (browserDeskResult('lead/thread/read', { ...LEAD, thread: { ...LEAD.thread, messages } }, ['read']) as { messages: { text: string }[] }).messages.map(one => one.text)
  assert.deepEqual(texts([
    at('m1', { text: 'Scheduled: Tidy the importer\nKeep it to 6 rounds.', source: 'schedule' }), at('m2', { text: redraft, source: 'schedule' }),
    // Stored before messages said where they came from: known by the desk's own words.
    at('m3', { text: 'Scheduled: Weekly notes\nKeep it to 6 rounds.' }), at('m4', { text: redraft }),
    at('m5', { text: 'What did it cost? 6 rounds.', source: 'person' }), at('m6', { text: 'Scheduled: is what I typed\n6 rounds', source: 'person' }),
  ]), ['Scheduled: Tidy the importer', 'Scheduled: Tidy the importer', 'Scheduled: Weekly notes', 'Scheduled: Weekly notes', 'What did it cost? 6 rounds.', 'Scheduled: is what I typed\n6 rounds'])
  // With no title before it, and one that would not fit a line.
  assert.deepEqual(texts([at('m1', { text: redraft, source: 'schedule' })]), ['Scheduled run'])
  const [line] = texts([at('m1', { text: `Scheduled: ${long}\n6 rounds`, source: 'schedule' })])
  assert.ok(line!.startsWith('Scheduled: Tidy the importer') && line!.endsWith('…') && line!.length <= 131, String(line))
})

test('a plan that asks for more than the goal has is decided at the computer, and one that does not says its rounds', () => {
  const lead = (caps: object | undefined, budget: unknown) => ({ ...LEAD, thread: { ...LEAD.thread, budget, cards: [{ ...LEAD.thread.cards[0]!, contract: { ...contract, caps } }] } })
  const read = (caps: object | undefined, budget: unknown) => (browserDeskResult('lead/thread/read', lead(caps, budget), ['read', 'answer']) as { cards: { atDesk?: true; plan?: { rounds: number } }[] }).cards[0]!
  const has = { leadUsdMicros: 77, caps: { usdMicros: 5, rounds: 3 } }
  assert.deepEqual([read({ usdMicros: 5, rounds: 2 }, has).atDesk, read({ usdMicros: 5, rounds: 2 }, has).plan?.rounds], [undefined, 2])
  for (const [why, caps, budget] of [['more money', { usdMicros: 6, rounds: 3 }, has], ['more rounds', { usdMicros: 5, rounds: 4 }, has], ['no limits known', { usdMicros: 5, rounds: 3 }, { leadUsdMicros: 77 }], ['none named', undefined, has]] as const) {
    assert.equal(read(caps, budget).atDesk, true, why)
    assert.ok(!JSON.stringify(read(caps, budget)).includes('usdMicros'), why)
    assert.equal(browserMayDecide(lead(caps, budget), { cardId: 'plan-1', cardType: 'plan', expectedRevision: 3, contractDigest: contract.digest }), false, why)
  }
})

test('a step is not allowed by a browser whose Answer went off while the desk was reading the question', async () => {
  const desk = await online()
  const { sim } = await pairBrowser(desk)
  await desk.turnTier(sim.id, 'answer', true)
  const id = 'a'.repeat(64)
  const row = { id, revision: 1, team: 'goal-1', run: 'run-1', card: 1, role: 'ship', target: 'acme-app', job: 'upload', input: {}, plugin: 'store', pluginName: 'Store', action: 'upload', sentence: 'Upload the build', parts: [{ text: 'Upload the build' }], details: [], undoable: false, fromNowOn: false, createdAt: 1, deadlineAt: Date.now() + 60_000 }
  let read: (rows: unknown) => void = () => {}
  answers['consent/pending/read'] = new Promise(resolve => { read = resolve })
  answers['consent/pending/answer'] = row
  const asked = sim.request('consent/pending/answer', { id, expectedRevision: 1, answer: 'allow' })
  await until(() => calls.includes('consent/pending/read'), 'the question to be read')
  await desk.turnTier(sim.id, 'answer', false)
  read([row])
  assert.equal((await asked).error.code, 'tierNotGranted')
  assert.ok(!calls.includes('consent/pending/answer'))
  await desk.turnTier(sim.id, 'answer', true)
  await sim.request('consent/pending/answer', { id, expectedRevision: 1, answer: 'allow' })
  assert.ok(calls.includes('consent/pending/answer'))
  sim.close()
})

test('a browser let in under older words reads conversations once the person allows that, and only then can be let do more', async t => {
  const desk = await online()
  olderWords(t)
  const { sim } = await pairBrowser(desk)
  answers['workspace/thread/read'] = THREAD
  const read = () => sim.request('workspace/thread/read', { id: 'agent-a:s1' })
  // A record can carry more than reading from before those words; they were never turned on for what they mean now.
  await running!.service.setTiers(sim.id, ['read', 'run', 'answer'])
  assert.equal((await read()).error.code, 'notOnPhoneSurface')
  assert.equal(desk.state().devices[0]!.olderWords, true)
  await assert.rejects(desk.turnTier(sim.id, 'run', true), /read conversations first/)
  await desk.agree(sim.id)
  assert.equal(desk.state().devices[0]!.olderWords, undefined)
  assert.deepEqual(desk.state().devices[0]!.tiers, ['read'], 'agreeing to read is agreeing to read')
  assert.equal((await read()).result.title, 'Why the count drifts')
  sim.close()
})

test('a browser’s snapshot names agents and allowances, and no account, no money and nothing a later change adds', () => {
  const from = { ...snapshotOf(), agents: [{ id: 'agent-a-2', name: 'later-value', agent: 'Agent A 2', brand: 'agentmark', models: [{ id: 'one', name: 'Model One', hint: '', efforts: ['low'], fast: false, laterField: 'later-value' }], unavailable: 'later-value' }],
    usage: { spent: 3, runtimes: [{ id: 'agent-a', name: 'later-value', agent: 'Agent A', standing: 'low', balance: { micros: 5 }, lanes: [{ label: 'Week', left: 40, resetsAt: 5, balance: 'later-value' }] }] } }
  const made = browserDeskResult('workspace/read', from, ['read', 'answer']) as Record<string, any>
  assert.deepEqual(made['may'], { start: false, answer: true })
  assert.deepEqual(made['agents'], [{ id: 'agent-a-2', name: 'Agent A 2', brand: 'agentmark', models: [{ id: 'one', name: 'Model One', hint: '', efforts: ['low'], fast: false }], unavailable: true }])
  assert.deepEqual(made['usage'], [{ id: 'agent-a', name: 'Agent A', standing: 'low', lanes: [{ label: 'Week', left: 40, resetsAt: 5 }] }])
  assert.deepEqual(Object.keys(made).sort(), ['agents', 'capabilities', 'deskName', 'items', 'may', 'projects', 'startDefaults', 'usage'])
  for (const leak of ['later-value', 'micros', 'cost', 'spent', 'fromPhone', 'memory', 'autonomy', 'dev@example.com', 'roomId']) assert.ok(!JSON.stringify(made).includes(leak), leak)
  // Whatever it is handed that is no snapshot is an empty one.
  assert.deepEqual((browserDeskResult('workspace/read', 'not a snapshot', ['read']) as Record<string, any>)['items'], [])
  // An answer that cannot be read is said to be, never passed on; and a call not in its table has none.
  for (const [method, result] of [['workspace/thread/read', { id: 'x' }], ['lead/thread/read', {}], ['lead/schedule/read', 7], ['workspace/sessions/list', null], ['workspace/session/delete', {}]] as const) assert.throws(() => browserDeskResult(method, result, ['read']), /cannot be shown/, method)
})

test('what a Run waits for says where it is answered, and what only the computer answers does not', () => {
  const made = browserDeskResult('workspace/team/run/read', RUN_PAGE, ['read'], [{ typed: 'Private Client', agent: 'Agent A 2' }]) as { needs: unknown[] }
  assert.deepEqual(made, { ...RUN_PAGE_FOR_A_BROWSER,
    // What only a browser that reads conversations is told: why it stands, what may be done, and each step's own one.
    why: 'The Seat could not be opened: Agent A 2 is signed out.', canStop: true, round: { now: 1, of: 3 },
    canRunAgain: true, again: { project: 'acme-app', flow: 'plan-and-build', task: 'Fix the banner' },
    steps: [{ ...RUN_PAGE_FOR_A_BROWSER.steps[0], session: 'agent-a:s1' }, RUN_PAGE_FOR_A_BROWSER.steps[1]],
    needs: [{ ...RUN_PAGE_FOR_A_BROWSER.needs[0], session: 'agent-a:s1', request: 'approval-7' }, RUN_PAGE_FOR_A_BROWSER.needs[1]] })
})

test('a browser receives Team ask addresses in reads and events only with Answer enabled', () => {
  const snapshot = snapshotOf(), team = snapshot.items[0]!
  const ask = { member: 'Writer', title: 'Run a command', detail: 'cat ~/notes.txt' }
  const address = { session: 'agent-a:s1', request: 'approval-7' }
  const from = { ...snapshot, items: [{ ...team, phase: 'needsYou', team: { ...team.team, ask: { ...ask, ...address, laterField: 'later-value' } } }] }
  const browser: Device = { id: 'browser', kind: 'browser', agreed: 2, name: 'Browser', tiers: ['read'], pub: 'p', pushKey: 'k', kid: 1, createdAt: 1, lastSeenAt: null }
  for (const answer of [false, true]) {
    const device: Device = { ...browser, tiers: answer ? ['read', 'answer'] : ['read'] }
    const reply = browserDeskResult('workspace/read', from, device.tiers) as { items: { team: { ask?: unknown } }[] }
    assert.deepEqual(reply.items[0]!.team.ask, answer ? { ...ask, ...address } : ask)
    assert.deepEqual(browserSurface(device).event?.('workspace', from, device), reply)
  }
  assert.equal('ask' in browserWorkSnapshot(from).items[0]!.team!, false)
})

test('a preview says what a start would do in full or is not sent, and its sentences are a browser’s', () => {
  const preview = { key: KEY, expiresAt: 9, machine: 'Studio', project: 'acme-app', goal: 'Fix it', flow: { id: 'f', revision: 'r', name: 'Fix and check' }, seats: [{ role: 'fixer', kind: 'writer', grant: 'edit', agent: { name: 'later-value', agent: 'Agent A', runs: 'Model One', model: 'later-value' } }],
    checks: [{ name: 'verify', command: 'pnpm test' }], person: [], budget: { rounds: 4, withoutProgress: 2 }, startsLeft: 3, notes: ['A person step is answered from this phone.'], laterField: 'later-value' }
  const made = browserDeskResult('workspace/team/preview', preview, ['read', 'run']) as Record<string, any>
  assert.deepEqual([made['seats'], made['notes']], [[{ role: 'fixer', kind: 'writer', grant: 'edit', agent: { name: 'Agent A', model: 'Model One' } }], ['A person step is answered from this browser.']])
  assert.ok(!JSON.stringify(made).includes('later-value'))
  assert.throws(() => browserDeskResult('workspace/team/preview', { ...preview, checks: [{ name: 'verify' }] }, ['read', 'run']), /cannot be shown/)
  assert.deepEqual(browserDeskResult('workspace/team/preview', { key: KEY, problem: 'Turned off for this phone.', code: 'off', extra: 1 }, ['read', 'run']), { key: KEY, problem: 'Turned off for this browser.', code: 'off' })
  assert.equal(browserWords('A phone cannot do that. Use the phone app, or your phone number.'), 'A browser cannot do that. Use the phone app, or your phone number.')
})

test('the Lead as a browser reads it: the words, and which of its cards are decided at the computer', () => {
  const made = browserLead(LEAD)!
  assert.deepEqual([made.name, made.state, made.canStop, made.canResume, made.olderMessages], ['lex', 'awaiting-plan', true, true, 2])
  assert.deepEqual(made.messages[1]!.ask, { question: 'Which?', options: [{ id: 'o1', label: 'This' }, { id: 'o2', label: 'That' }], recommended: 'o1' })
  // A plan that repeats, one it cannot read whole, a result that is pushed on and a change of limits are the computer's.
  assert.deepEqual(made.cards.map(card => [card.id, card.type, card.atDesk ?? false]), [['plan-1', 'plan', false], ['plan-2', 'plan', true], ['plan-3', 'plan', true], ['res-1', 'result', false], ['res-2', 'result', true], ['bud-1', 'other', true]])
  assert.deepEqual(made.cards[0]!.plan, { project: 'acme-app', steps: [{ title: 'Fix it', seats: [{ role: 'fixer', may: 'edit' }] }], checks: ['The tests pass'], rounds: 3 })
  assert.deepEqual(made.actions, [{ kind: 'worker-approval', id: 'w1', request: 'pnpm install', role: 'fixer' }, { kind: 'check', id: 'c1', request: 'pnpm test', role: 'verify' }])
  for (const leak of ['later-value', 'Micros', '/home/dev', 'memory']) assert.ok(!JSON.stringify(made).includes(leak), leak)
  const asked = (cardId: string, cardType: string, over = {}) => ({ cardId, cardType, expectedRevision: 3, contractDigest: contract.digest, choice: 'approve', ...over })
  assert.equal(browserMayDecide(LEAD, asked('plan-1', 'plan')), true)
  for (const [why, no] of [['repeats', asked('plan-2', 'plan')], ['not read whole', asked('plan-3', 'plan')], ['another revision', asked('plan-1', 'plan', { expectedRevision: 2 })], ['another plan', asked('plan-1', 'plan', { contractDigest: 'e'.repeat(64) })], ['not there', asked('plan-9', 'plan')], ['another kind', asked('plan-1', 'result')]] as const) assert.equal(browserMayDecide(LEAD, no), false, why)
})

test('from a browser nothing is allowed for longer than once, and what may not happen twice carries a key', async () => {
  for (const [method, params] of [
    ['workspace/session/start', { text: 'Hello' }], ['workspace/session/send', { id: 's', text: 'Hello' }], ['workspace/team/start', { project: 'p', goal: 'g', flow: 'f' }], ['workspace/team/start', { project: 'p', goal: 'g', flow: 'plan', key: KEY }],
    ['workspace/approval/decide', { id: 'a', session: 's', allow: true, scope: 'session' }], ['workspace/approval/decide', { id: 'a', session: 's', allow: true, notice: 'n' }],
    ['consent/pending/answer', { id: 'c', answer: 'approve', fromNowOn: true }], ['lead/action/perform', { id: 'w1', contractDigest: 'd', choice: 'yes-goal' }],
    ['lead/card/decide', { cardType: 'budget-change', choice: 'approve' }], ['lead/card/decide', { cardType: 'permission-change', choice: 'approve' }], ['lead/card/decide', { cardType: 'result', choice: 'accept-open-pr' }], ['lead/card/decide', {}],
  ] as const) assert.equal(typeof browserRefusal(method, params, ['read', 'run', 'answer']), 'string', `${method} ${JSON.stringify(params)}`)
  for (const [method, params] of [
    ['workspace/session/send', { id: 's', text: 'Hello', key: KEY }], ['workspace/approval/decide', { id: 'a', session: 's', allow: true, scope: 'once' }], ['workspace/approval/decide', { id: 'a', session: 's', allow: false }],
    ['consent/pending/answer', { id: 'c', answer: 'approve' }], ['lead/action/perform', { id: 'w1', contractDigest: 'd', choice: 'yes-once' }], ['lead/card/decide', { cardType: 'plan', choice: 'approve' }],
  ] as const) assert.equal(browserRefusal(method, params, ['read', 'run', 'answer']), null, `${method} ${JSON.stringify(params)}`)
  // Held on the link, not only in the page: refused before the host hears of it.
  const desk = await online()
  const { sim } = await pairBrowser(desk)
  await desk.turnTier(sim.id, 'run', true)
  await desk.turnTier(sim.id, 'answer', true)
  assert.equal((await sim.request('workspace/approval/decide', { id: 'a', session: 'agent-a:s1', allow: true, scope: 'session' })).error.code, 'notOnPhoneSurface')
  assert.equal((await sim.request('workspace/session/send', { id: 'agent-a:s1', text: 'Hello' })).error.code, 'notOnPhoneSurface')
  // A card the page was told is the computer's stays the computer's, whatever the page sends.
  answers['lead/thread/read'] = LEAD
  answers['lead/card/decide'] = LEAD
  const decide = (cardId: string) => sim.request('lead/card/decide', { version: 1, cardId, cardType: 'plan', expectedRevision: 3, contractDigest: contract.digest, choice: 'approve' })
  assert.equal((await decide('plan-2')).error.message, DECIDE_AT_DESK)
  assert.ok(!calls.includes('lead/card/decide') && !calls.includes('workspace/approval/decide') && !calls.includes('workspace/session/send'))
  assert.equal((await decide('plan-1')).result.revision, 7)
  assert.ok(calls.includes('lead/card/decide'))
  sim.close()
})

test('a card is not decided by a pairing that ended while it was looked at, even when the same browser was paired again', async t => {
  const desk = await online()
  const { sim } = await pairBrowser(desk)
  await desk.turnTier(sim.id, 'answer', true)
  answers['lead/card/decide'] = LEAD
  const { list } = DeviceRegistry.prototype
  // Paired again meanwhile, and let in to answer: that was said to the new pairing.
  Object.defineProperty(answers, 'lead/thread/read', { configurable: true, enumerable: true, get: () => {
    t.mock.method(DeviceRegistry.prototype, 'list', function (this: DeviceRegistry) { return list.call(this).map(one => ({ ...one, createdAt: one.createdAt + 1 })) })
    return LEAD
  } })
  const told = await sim.request('lead/card/decide', { version: 1, cardId: 'plan-1', cardType: 'plan', expectedRevision: 3, contractDigest: contract.digest, choice: 'approve' })
  assert.equal(told.error.code, 'tierNotGranted')
  assert.ok(!calls.includes('lead/card/decide'))
  sim.close()
})

test('the table a browser is held to goes by the words it was let in under', () => {
  assert.equal(browserSurface({ agreed: 2 }), BROWSER_DESK_SURFACE)
  for (const agreed of [undefined, 0, 1]) assert.deepEqual([Object.keys(browserSurface({ agreed }).methods).length, browserSurface({ agreed }).agreement], [4, 2])
})

test('an assistant’s link is made as a browser’s is, and tells the service that reads it no computer’s name', async () => {
  const desk = await start()
  await assert.rejects(desk.pairing('assistant'), new RegExp(ASSISTANT_NEEDS_ACCOUNT.slice(0, 40)))
  account.reachable(true)
  await relayIs('connected')
  const link = await desk.pairing('assistant')
  const offer = decodePairingOffer(link.url)
  assert.deepEqual([link.kind, offer.kind, offer.lan, link.addresses, link.away, offer.name], ['assistant', 'assistant', undefined, [], true, 'Desk'])
  assert.deepEqual(account.invites, ['assistant'])
  account.refusesBrowsers = true
  await assert.rejects(desk.pairing('assistant'), new RegExp(ASSISTANT_NOT_YET.slice(0, 30)))
})

test('an assistant is held to its seven calls, sent only what they name, and refused in our own words', async () => {
  const desk = await online()
  const { sim, asked, ok } = await pairAssistant(desk)
  assert.equal(asked.kind, 'assistant')
  assert.deepEqual([ok.kind, ok.tiers], ['assistant', ['read']], 'Start work is not on unless it was ticked')
  assert.ok(!JSON.stringify(ok).includes('Studio'), 'and pairing says no computer’s name')
  // Everything else a phone may ask for is refused as off its surface, and never dispatched.
  const others = Object.keys(PHONE_POLICY.methods).filter(method => !Object.hasOwn(ASSISTANT_SURFACE.methods, method))
  assert.ok(others.length > 60)
  // Its table is these seven and no more: a method added to a phone's surface is not an assistant's until it is written here.
  assert.deepEqual(ASSISTANT_SURFACE.methods, {
    'workspace/read': 'read', 'workspace/team/flows': 'read', 'workspace/team/receipt': 'read', 'workspace/team/run/read': 'read',
    'workspace/team/preview': 'run', 'workspace/team/start': 'run', 'phone/unpair': 'read',
  })
  calls.length = 0
  // The phone's later actions, asked as a phone asks them.
  for (const [method, params] of laterActions) {
    assert.ok(others.includes(method), `${method} is a phone’s and not an assistant’s`)
    assert.equal((await sim.request(method, params)).error.code, 'notOnPhoneSurface', method)
  }
  assert.deepEqual(calls.filter(method => laterActions.some(([refused]) => refused === method)), [], 'none of them reached the host')
  for (const method of others) assert.equal((await sim.request(method, {})).error.code, 'notOnPhoneSurface', method)
  assert.deepEqual(calls.filter(method => method.startsWith('workspace/') && method !== 'workspace/read'), [])
  // Reading: the desk is asked with nothing the assistant added, and what comes back is the short list.
  reads.length = 0
  const work = (await sim.request('workspace/read', { refreshUsage: true })).result
  assert.equal(JSON.stringify(reads), '[{}]')
  assert.deepEqual(work, {
    projects: ['acme-app'], capabilities: { startFlow: false },
    items: [{ id: 'goal-1', kind: 'team', title: 'Fix the reconnect banner', project: 'acme-app', phase: 'running', updatedAt: 40, team: { run: { id: 'flow-run-1', state: 'needs-you', needs: 1 } } }],
  })
  // Starting is refused by its tier until the person allows it, then the call carries the caller the link proved.
  const start = { project: 'acme-app', flow: 'fix', goal: 'Fix the banner', key: 'key-00001', phone: 'someone-else', device: { id: 'phone:x', label: 'Someone' } }
  assert.equal((await sim.request('workspace/team/start', start)).error.code, 'tierNotGranted')
  await desk.setTiers(sim.id, ['read', 'run', 'answer', 'screen'])
  assert.deepEqual(desk.state().devices[0]!.tiers, ['read', 'run'], 'and nothing past its ceiling')
  assert.deepEqual((await sim.request('workspace/team/start', start)).result, { id: '', code: 'failed' }, 'an answer with no Team in it is no start')
  assert.deepEqual(sent.findLast(one => one.method === 'workspace/team/start')!.params,
    { project: 'acme-app', flow: 'fix', goal: 'Fix the banner', key: 'key-00001', phone: sim.id, device: { id: `phone:${sim.id}`, label: 'Example Assistant' } })
  assert.deepEqual((await sim.request('workspace/team/flows', { project: 'acme-app' })).result, { flows: [] })
  assert.equal((sent.findLast(one => one.method === 'workspace/team/flows')!.params as { phone?: string }).phone, sim.id, 'listing says who asks, since it answers by that')
  // A phone's older start, with no key, is not a start here.
  calls.length = 0
  const { key: _key, ...plan } = start
  assert.deepEqual((await sim.request('workspace/team/start', { ...plan, flow: 'plan' })).error, { code: 'badRequest', message: 'The request is not valid.' })
  // Our words, never the desk's: a value the desk's own check refuses, and a call that fails.
  assert.deepEqual((await sim.request('workspace/team/receipt', { key: 'no' })).error, { code: 'badRequest', message: 'The request is not valid.' })
  assert.ok(!calls.includes('workspace/team/start'))
  fails = Object.assign(new Error('Agent A could not open /home/dev/acme-app'), { wireCode: 'badInput' })
  assert.deepEqual((await sim.request('workspace/team/run/read', { id: 'goal-1' })).error, { code: 'methodFailed', message: 'The computer could not do that.' })
  fails = null
  // It hears nothing, by name or by event.
  broadcast({ method: 'goal/changed', params: {} } as never)
  await settled()
  assert.equal(sim.inbox.filter(m => m.t === 'evt').length, 0)
  sim.close()
})

test('an assistant is told of no Team the person wrapped, and of nothing when the desk cannot say which those are', async t => {
  const stateDir = tempDir('hd-wrapped-teams-'), work = tempDir('hd-wrapped-teams-project-')
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), builtinAgents: tempDir('hd-wrapped-teams-builtins-'), catalogRefreshMs: 0 })
  await host.start()
  t.after(() => host.dispose())
  await host.call('workspace/open', { path: work })
  const kept = await host.call('goal/create', { root: work, sentence: 'Fix the reconnect banner' })
  const done = await host.call('goal/create', { root: work, sentence: 'Tidy the settings page' })
  const desk = await online({ host })
  const { sim } = await pairAssistant(desk), phone = await pairPhone(desk)
  const teams = async (who: PhoneSim) => ((await who.request('workspace/read', {})).result.items as { id: string }[]).map(one => one.id).sort()
  const both = [String(kept.goal.id), String(done.goal.id)].sort()
  assert.deepEqual(await teams(sim), both)
  const choices = { summary: 'Done.', cards: [] }
  await host.call('goal/wrap', { goal: done.goal.id, stamp: (await host.call('goal/preview', { goal: done.goal.id, choices })).stamp, choices })
  assert.deepEqual(await teams(sim), [String(kept.goal.id)], 'gone from the assistant’s list at once')
  assert.deepEqual(await teams(phone), both, 'a phone’s list is as it was')
  sim.close(); phone.close()
  await running!.close()

  // Not knowing which are wrapped is not the same as none being.
  const other = await online()
  const assistant = await pairAssistant(other)
  wrapped = ['goal-1']
  assert.deepEqual((await assistant.sim.request('workspace/read', {})).result.items, [])
  failsGoals = new Error('The list could not be read.')
  assert.deepEqual((await assistant.sim.request('workspace/read', {})).error, { code: 'methodFailed', message: 'The computer could not do that.' })
  assistant.sim.close()
})

test('a home folder still on the list of projects is never named to an assistant, whose work is not done there', async t => {
  // A home folder of the test's own, whose name stands for a person's sign-in name.
  // By its real path: what a phone calls `notes` below depends on it, and a temporary folder is often a link.
  const at = await realpath(tempDir('hd-assistant-home-')), home = join(at, 'jane-doe'), before = process.env['HOME']
  const app = join(home, 'acme-app'), notes = join(home, 'notes')
  for (const folder of [app, notes]) await mkdir(folder, { recursive: true })
  process.env['HOME'] = home
  t.after(() => { if (before === undefined) delete process.env['HOME']; else process.env['HOME'] = before })
  // The home folder is a repository of its own, as some people keep their settings: `notes` is one folder of it. It is
  // on the list by a second way to it, as where home folders are links: by its own, no paired device is ever told of it.
  const linked = join(at, 'volume', 'jane-doe')
  await mkdir(join(at, 'volume'))
  await symlink(home, linked)
  const git = (cwd: string, ...args: string[]) => promisify(execFile)('git', ['-C', cwd, '-c', 'user.email=dev@example.com', '-c', 'user.name=Jane Doe', ...args])
  await git(app, 'init', '-q')
  await git(home, 'init', '-q')
  // This build opens neither: a list an earlier one saved can hold both.
  const state = new StateStore(join(tempDir('hd-assistant-home-state-'), 'state.json'))
  const host = new Host({ logger: silent, state, builtinAgents: tempDir('hd-assistant-home-builtins-'), catalogRefreshMs: 0 })
  await host.start()
  t.after(() => host.dispose())
  await assert.rejects(host.call('workspace/open', { path: home }), /home directory/)
  await host.call('workspace/open', { path: app })
  for (const [path, name] of [[linked, 'jane-doe'], [notes, 'notes']] as const) await state.touchWorkspace({ path, name, realPath: await realpath(path), lastOpenedAt: 1 })
  const goals: Record<string, string> = {}
  for (const [root, sentence] of [[linked, 'Sort the home folder'], [app, 'Fix the reconnect banner'], [notes, 'Tidy the notes']] as const) {
    goals[String((await host.call('goal/create', { root, sentence })).goal.id)] = sentence
  }
  const desk = await online({ host })
  const { sim } = await pairAssistant(desk, ['read', 'run']), phone = await pairPhone(desk)
  const told = (await sim.request('workspace/read', {})).result as { projects: string[]; items: { id: string; project?: string }[] }
  assert.deepEqual(told.projects, ['acme-app', 'notes'], 'what it may work in, and nothing it would only be refused')
  // The row of a Team in `notes` goes by its repository, which is the home folder: so it too is told without a project.
  assert.deepEqual(told.items.map(one => [goals[one.id], one.project]).sort(), [['Fix the reconnect banner', 'acme-app'], ['Sort the home folder', undefined], ['Tidy the notes', undefined]])
  assert.ok(!JSON.stringify(told).includes('jane-doe'))
  // Asked for by name all the same, it is no project of the assistant's.
  assert.equal((await sim.request('workspace/team/flows', { project: 'jane-doe' })).result.code, 'projectGone')
  assert.equal((await sim.request('workspace/team/flows', { project: 'acme-app' })).result.code, undefined)
  // A phone is the person's own, and is told as before.
  assert.deepEqual((await phone.request('workspace/read', {})).result.projects, ['acme-app', 'jane-doe', 'notes'])
  sim.close(); phone.close()
})

test('a home folder saved under a link by an earlier build, or listed by a backup, is no project of an assistant’s either', async t => {
  const at = await realpath(tempDir('hd-assistant-old-home-')), home = join(at, 'jane-doe'), before = process.env['HOME']
  const app = join(home, 'acme-app'), notes = join(home, 'notes')
  for (const folder of [app, notes, join(at, 'volume'), join(at, 'backup')]) await mkdir(folder, { recursive: true })
  process.env['HOME'] = home
  t.after(() => { if (before === undefined) delete process.env['HOME']; else process.env['HOME'] = before })
  const linked = join(at, 'volume', 'jane-doe'), restored = join(at, 'backup', 'jane-doe'), whole = join(at, 'volume', 'jane-disk')
  await symlink(home, linked)
  await symlink(home, restored)
  await symlink('/', whole)
  const state = new StateStore(join(tempDir('hd-assistant-old-home-state-'), 'state.json'))
  const host = new Host({ logger: silent, state, builtinAgents: tempDir('hd-assistant-old-home-builtins-'), catalogRefreshMs: 0 })
  await host.start()
  t.after(() => host.dispose())
  await host.call('workspace/open', { path: app })
  // As an early build saved them: the path as it was spelled, and nothing of where it led.
  for (const path of [linked, whole]) await state.touchWorkspace({ path, name: 'jane-doe', lastOpenedAt: 1 })
  assert.deepEqual(await state.restoreWorkspaces([{ path: restored, name: 'jane-doe' }, { path: notes, name: 'notes' }]), { restored: 2, skipped: 0 })
  assert.deepEqual(host.assistantProjects().offered, ['acme-app'])
  assert.deepEqual(host.assistantGround.projects(), [app], 'nor of one on this computer')
  for (const folder of [home, linked, restored, whole, '/', notes]) assert.equal(host.assistantProjects().of(folder), null, folder)
  // A project of a backup’s is like any other once the person opens it here.
  await host.call('workspace/open', { path: notes })
  assert.deepEqual(host.assistantProjects().offered, ['acme-app', 'notes'])
})

test('a Team is told under its own project’s name, never under another project’s that has the same one', async t => {
  const at = await realpath(tempDir('hd-assistant-same-name-')), [one, two] = [join(at, 'one', 'app'), join(at, 'two', 'app')]
  for (const folder of [one!, two!]) {
    await mkdir(folder, { recursive: true })
    await promisify(execFile)('git', ['-C', folder, 'init', '-q'])
  }
  const state = new StateStore(join(tempDir('hd-assistant-same-name-state-'), 'state.json'))
  const host = new Host({ logger: silent, state, builtinAgents: tempDir('hd-assistant-same-name-builtins-'), catalogRefreshMs: 0 })
  await host.start()
  t.after(() => host.dispose())
  const goals: Record<string, string> = {}
  for (const [root, sentence] of [[one!, 'Fix the reconnect banner'], [two!, 'Tidy the settings page']] as const) {
    await host.call('workspace/open', { path: root })
    goals[String((await host.call('goal/create', { root, sentence })).goal.id)] = sentence
  }
  const desk = await online({ host })
  const { sim } = await pairAssistant(desk, ['read', 'run'])
  const read = async () => {
    const told = (await sim.request('workspace/read', {})).result as { projects: string[]; items: { id: string; project?: string }[] }
    return { projects: told.projects, of: Object.fromEntries(told.items.map(item => [goals[item.id], item.project])) }
  }
  // Both open: each goes by a name a call can use, and the two are told apart.
  const both = await read()
  assert.equal(both.projects.length, 2)
  assert.deepEqual(Object.values(both.of).sort(), both.projects)
  assert.equal((await sim.request('workspace/team/flows', { project: both.of['Tidy the settings page'] })).result.code, undefined)
  // The first is closed: its Team is still listed, and not as the other's.
  await host.call('workspace/forget', { path: one! })
  assert.deepEqual(await read(), { projects: ['app'], of: { 'Fix the reconnect banner': undefined, 'Tidy the settings page': 'app' } })
  sim.close()
})

test('an assistant is on the record as allowed once it is let in, and never when it was not', async t => {
  const desk = await online()
  const events: [string, string][] = []
  const assistants = new Assistants({ path: join(tempDir('hd-account-record-'), 'assistants.json'), record: (event, name) => { events.push([event, name]) } })
  t.after(() => assistants.dispose())
  assistants.follow(desk)
  desk.onChange(() => assistants.follow(desk))
  // The person says yes, and the desk cannot let it in: its key was let in as another kind meanwhile.
  const add = t.mock.method(DeviceRegistry.prototype, 'add', async () => { throw new DeviceKindConflict() })
  const { sim, asked } = await asksToPair(desk, 'assistant', 'Example Assistant')
  await until(async () => (await assistants.state()).asking.length === 1, 'the page to ask')
  await assistants.answer(asked.id, { allow: true, start: false, settings: false })
  await until(() => sim.closed !== null, 'it to be turned away')
  await settled()
  assert.deepEqual(events, [['asked', 'Example Assistant']])
  add.mock.restore()
  const second = await asksToPair(desk, 'assistant', 'Another assistant')
  await until(async () => (await assistants.state()).asking.length === 1, 'the page to ask again')
  await assistants.answer(second.asked.id, { allow: true, start: false, settings: false })
  await second.sim.next(m => m.t === 'enroll.ok')
  assert.deepEqual(events.slice(1), [['asked', 'Another assistant'], ['allowed', 'Another assistant']])
  sim.close(); second.sim.close()
})

test('an assistant from the account is asked about, listed, changed and removed beside those on this computer', async t => {
  const desk = await online()
  const path = join(tempDir('hd-account-assistants-'), 'assistants.json')
  const events: [string, string, unknown][] = [], places = new Set<string>()
  const assistants = new Assistants({ path, record: (event, name, may, where) => { places.add(`${where} ${event}`); events.push([event, name, may && [may.look, may.start, may.settings]]) } })
  t.after(() => assistants.dispose())
  const pushed: AssistantsState[] = []
  assistants.onChange(state => { pushed.push(state) })
  // One on this computer, of the very name the other will give.
  const local = assistants.admit('Example Assistant', { needs: [], waitMs: 5_000 })
  await until(() => pushed.at(-1)?.asking.length === 1, 'the local one to ask')
  assert.equal(pushed.at(-1)!.asking[0]!.where, 'this-computer')
  await assistants.answer(pushed.at(-1)!.asking[0]!.id, { allow: true, start: false, settings: true })
  await local
  assistants.follow(desk)
  desk.onChange(() => assistants.follow(desk))
  const phone = await pairPhone(desk)
  events.length = 0

  // It pairs: the same page asks, says where it is from, and never offers to change settings.
  const enroll = async (name: string) => {
    const link = await desk.pairing('assistant')
    const sim = await PhoneSim.fromCode(link.url)
    await sim.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(sim)}` })
    await sim.enroll(sim.offer!.enroll, name, 'assistant')
    await until(() => pushed.at(-1)?.asking.some(one => one.name === assistantName(name)) === true, 'the page to ask')
    return { sim, ask: pushed.at(-1)!.asking.find(one => one.name === assistantName(name))! }
  }
  const { sim, ask } = await enroll('Example Assistant')
  assert.deepEqual([ask.where, ask.needs, ask.may], ['account', ['look'], null])
  await assert.rejects(assistants.answer(ask.id, { allow: true, start: true, settings: true }), /can’t change settings/)
  assert.equal(desk.state().pending.length, 1, 'and an answer that says so allows nothing')
  await assistants.answer(ask.id, { allow: true, start: true, settings: false })
  assert.equal((await sim.next(message => message.t === 'enroll.ok')).t, 'enroll.ok')
  await until(() => pushed.at(-1)?.assistants.length === 2, 'both to be listed')
  const [here, away] = pushed.at(-1)!.assistants
  assert.deepEqual([here!.where, here!.look, here!.start, here!.settings], ['this-computer', true, false, true])
  assert.deepEqual([away!.where, away!.id, away!.look, away!.start, away!.settings], ['account', sim.id, true, true, false], 'and the phone is no assistant')
  await assert.rejects(assistants.answer(ask.id, { allow: true, start: true, settings: false }), { wireCode: 'assistantAskGone' })

  // The name opens nothing on this computer, and this file holds only what is on this computer.
  assert.deepEqual(assistants.may('Example Assistant'), { look: true, start: false, settings: true })
  assert.deepEqual((JSON.parse(await readFile(path, 'utf8')) as { assistants: { id: string }[] }).assistants.map(one => one.id), [here!.id])

  // Each change is the device's own, at once.
  const tiers = () => desk.state().devices.find(device => device.id === sim.id)?.tiers
  await assistants.update(sim.id, 'start', false)
  assert.deepEqual(tiers(), ['read'])
  await assert.rejects(assistants.update(sim.id, 'settings', true), /can’t change settings/)
  await assistants.update(sim.id, 'start', true)
  await assistants.update(sim.id, 'look', false)
  assert.deepEqual(tiers(), [], 'without Read, nothing')
  assert.equal((await sim.request('workspace/read', {})).error.code, 'tierNotGranted')
  await assert.rejects(assistants.update(sim.id, 'start', true), /Allow Read first/)
  const back = await assistants.update(sim.id, 'look', true)
  assert.deepEqual(tiers(), ['read'], 'Read comes back alone')
  assert.deepEqual([back.assistants[0]!.settings, back.assistants[1]!.start], [true, false], 'and the one on this computer did not move')

  // Refused, it is not paired and not remembered. A phone's pairing is not this page's to answer.
  const second = await enroll('Second\u202e assistant')
  assert.equal(second.ask.name, 'Second assistant')
  await assistants.answer(second.ask.id, { allow: false })
  assert.equal((await assistants.state()).assistants.length, 2)
  await assert.rejects(assistants.remove(phone.id), { wireCode: 'assistantGone' })
  assert.ok(desk.state().devices.some(device => device.id === phone.id))

  // Removed here, or by the account: gone from the list, and on the record either way.
  await assistants.remove(sim.id)
  assert.deepEqual((await assistants.state()).assistants.map(one => one.id), [here!.id])
  assert.ok(!desk.state().devices.some(device => device.id === sim.id))
  const third = await enroll('Third assistant')
  await assistants.answer(third.ask.id, { allow: true, start: false, settings: false })
  await until(() => pushed.at(-1)?.assistants.length === 2, 'the third to be listed')
  relay.notifyRevoked(third.sim.id)
  await until(() => pushed.at(-1)?.assistants.length === 1, 'the third to go')
  assert.deepEqual(events, [
    ['asked', 'Example Assistant', null], ['allowed', 'Example Assistant', [true, true, false]],
    ['changed', 'Example Assistant', [true, false, false]], ['changed', 'Example Assistant', [true, true, false]],
    ['changed', 'Example Assistant', [false, false, false]], ['changed', 'Example Assistant', [true, false, false]],
    ['asked', 'Second assistant', null], ['refused', 'Second assistant', [false, false, false]],
    ['removed', 'Example Assistant', null],
    ['asked', 'Third assistant', null], ['allowed', 'Third assistant', [true, false, false]], ['removed', 'Third assistant', null],
  ])

  // The record says which of the two each was: they can carry one name.
  assert.deepEqual([...places].sort(), ['account allowed', 'account asked', 'account changed', 'account refused', 'account removed', 'this-computer allowed', 'this-computer asked'])

  // With Mobile off none is listed, and that is no removal. A window is told of both kinds even when nobody read the file first.
  const fourth = await enroll('Fourth assistant')
  await assistants.answer(fourth.ask.id, { allow: true, start: false, settings: false })
  await until(() => pushed.at(-1)?.assistants.length === 2, 'the fourth to be listed')
  events.length = 0
  assistants.follow(null)
  await until(() => pushed.at(-1)?.assistants.length === 1, 'only the local one to be left')
  assert.deepEqual(events, [])
  const again = new Assistants({ path })
  t.after(() => again.dispose())
  const told = new Promise<AssistantsState>(resolve => { again.onChange(resolve) })
  again.follow(desk)
  assert.deepEqual((await told).assistants.map(one => one.where), ['this-computer', 'account'])
  phone.close(); sim.close(); second.sim.close(); third.sim.close(); fourth.sim.close()
})

test('the desk lets an assistant go as it does a browser: its link ended, or the desk signed out', async () => {
  const desk = await online()
  const phone = await pairPhone(desk)
  const first = await pairAssistant(desk, ['read', 'run'], 'First assistant')
  await pairAssistant(desk, undefined, 'Second assistant')
  assert.deepEqual(desk.state().devices.map(device => [device.name, device.kind, device.tiers]),
    [['Jane’s phone', undefined, ['read', 'run', 'answer']], ['First assistant', 'assistant', ['read', 'run']], ['Second assistant', 'assistant', ['read']]])
  relay.notifyRevoked(first.sim.id)
  await until(() => !desk.state().devices.some(device => device.id === first.sim.id), 'the unlinked assistant to be dropped')
  account.signedOut()
  await until(() => desk.state().devices.length === 1, 'the other to be dropped at sign-out')
  assert.deepEqual(desk.state().devices.map(device => device.name), ['Jane’s phone'])
  phone.close()
})

test('only a phone’s row says whether a notification reaches it, and only a phone’s answer is news to the phones', async () => {
  const desk = await online()
  const phone = await pairPhone(desk), browser = await pairBrowser(desk), assistant = await pairAssistant(desk)
  assert.deepEqual(desk.state().devices.map(device => [device.kind, 'alerts' in device]), [[undefined, true], ['browser', false], ['assistant', false]])
  phone.close(); browser.sim.close(); assistant.sim.close()
})

test('a browser or an assistant that comes or goes is no news to a phone about its alerts, and another phone is', async () => {
  const desk = await online()
  const phone = await pairPhone(desk)
  await settled()
  const said = () => phone.inbox.filter(message => message.t === 'evt' && message.topic === 'alerts').length
  const before = said()
  for (const pair of [pairBrowser, pairAssistant]) {
    const { sim } = await pair(desk)
    await settled()
    await desk.revoke(sim.id)
    await settled()
    sim.close()
  }
  assert.equal(said(), before)
  const second = await pairPhone(desk, 'Another phone')
  await until(() => said() > before, 'a phone to be news')
  phone.close(); second.close()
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

test('each browser and assistant is settled by a read asked after it paired, whatever was settled before it and whatever the clock says', async () => {
  const desk = await online({ soon: true })
  const kept = await pairAssistant(desk)
  await settled()
  assert.ok(desk.state().devices.some(device => device.id === kept.sim.id))
  // The account goes out of reach, a second one pairs, and its link ends with nobody here told. The clock is set back.
  account.failReads = true
  const { sim } = await pairAssistant(desk, undefined, 'Another assistant')
  account.ended.add(sim.id)
  await settled()
  const before = account.reads
  away -= 60 * 60_000
  account.failReads = false
  account.emit({ phones: [{ deviceId: kept.sim.id, name: 'A linked device', lastSeenAt: null }] })
  await until(() => !desk.state().devices.some(device => device.id === sim.id), 'the second to be let go')
  assert.deepEqual(desk.state().devices.map(device => device.name), ['Example Assistant'])
  await settled()
  assert.equal(account.reads, before + 1, 'by one read')
  kept.sim.close(); sim.close()
})

for (const [how, ends] of [
  ['the desk signs out', () => { account.signedOut() }],
  ['the account ends its link', (id: string) => { account.ended.add(id); relay.notifyRevoked(id) }],
] as const) {
  test(`an assistant is not left on the list when ${how} while it is being let in`, async t => {
    const desk = await online({ soon: true })
    const phone = await pairPhone(desk)
    const write = heldWrite(t)
    const { sim, asked } = await asksToPair(desk, 'assistant', 'Example Assistant')
    desk.allow(asked.id, ['read', 'run'])
    await until(() => write.begun, 'the device to be written')
    ends(sim.id)
    sim.close()
    await settled()
    write.release()
    await until(() => desk.state().devices.length === 2, 'it to be written').catch(() => {})
    await until(() => desk.state().devices.length === 1, 'it to be let go')
    await settled()
    assert.deepEqual(desk.state().devices.map(device => device.name), ['Jane’s phone'])
    assert.deepEqual((JSON.parse(await readFile(join(home, 'phone-link', 'phone-devices.json'), 'utf8')) as { others?: unknown[] }).others ?? [], [])
    phone.close()
  })
}

test('a list read before the account ended a link does not keep the assistant that was being let in then', async t => {
  const desk = await online({ soon: true })
  const phone = await pairPhone(desk, 'Jane’s phone', 'account')
  await until(() => account.snapshot.phones.length === 1, 'the account’s list to name the phone')
  const write = heldWrite(t)
  const { sim, asked } = await asksToPair(desk, 'assistant', 'Example Assistant')
  // A read under way, for the phone's sake, holds the account's list as it is now: with this device on it.
  let answer = () => {}
  account.holdRead = new Promise<void>(resolve => { answer = resolve })
  const reads = account.reads
  away += 2 * 60_000
  relay.notifyRevoked(phone.id)
  await until(() => account.reads > reads, 'the read')
  account.holdRead = null
  desk.allow(asked.id, ['read', 'run'])
  await until(() => write.begun, 'the device to be written')
  account.ended.add(sim.id)
  relay.notifyRevoked(sim.id)
  sim.close()
  await settled()
  // It is written, and the old list, which names it, arrives right after.
  let named = false
  account.onChange(status => { named ||= status.phones.some(one => one.deviceId === sim.id) })
  desk.onChange(() => { if (desk.state().devices.length === 2) answer() })
  away += 2 * 60_000
  write.release()
  await until(() => named, 'the old list')
  await until(() => desk.state().devices.length === 1, 'it to be let go')
  assert.deepEqual(desk.state().devices.map(device => device.name), ['Jane’s phone'])
  phone.close()
})

test('one whose connection dropped while it was let in is on the list, and signs in again', async t => {
  const desk = await online()
  const write = heldWrite(t)
  const { sim, asked } = await asksToPair(desk, 'browser', 'Jane’s browser')
  desk.allow(asked.id)
  await until(() => write.begun, 'the device to be written')
  let told = 0
  desk.onChange(() => { if (desk.state().devices.length === 1) told++ })
  sim.close()
  await settled()
  write.release()
  await until(() => told > 0, 'the page to be told of it')
  const back = await PhoneSim.create(sim.key)
  await back.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(back)}` })
  await back.auth()
  assert.equal((await back.next(m => m.t === 'auth.ok')).kind, 'browser')
  await settled()
  assert.deepEqual(desk.state().devices.map(device => device.name), ['Jane’s browser'])
  back.close()
})

const signedInAgain = () => account.emit({ status: 'signedIn', account: { name: 'Jane Doe', email: 'dev@example.com', pictureUrl: null }, desk: { name: 'Studio', reachable: true }, phones: [] })

test('a sign-in that comes back while Mobile is on has a link it never named read again', async () => {
  const desk = await online({ soon: true })
  account.failReads = true
  const { sim } = await pairAssistant(desk)
  await settled()
  // The desk could not open its sign-in for a while, and nothing is dropped. The link ends meanwhile, unheard.
  account.signedOut({ held: true })
  await settled()
  assert.equal(desk.state().devices.length, 1)
  account.ended.add(sim.id)
  account.failReads = false
  sim.close()
  const before = account.reads
  signedInAgain()
  await until(() => desk.state().devices.length === 0, 'it to be let go')
  await settled()
  assert.equal(account.reads, before + 1)
})

test('one that could not be taken off the list is not asked about over and over, and goes at the next sign-in', async t => {
  const desk = await online({ soon: true })
  account.failReads = true
  const { sim } = await pairAssistant(desk)
  await settled()
  account.ended.add(sim.id)
  account.failReads = false
  sim.close()
  const revoke = t.mock.method(DeviceRegistry.prototype, 'revoke', async () => { throw new Error('The disk is full.') })
  const before = account.reads
  account.emit({ phones: [] })
  await until(() => revoke.mock.callCount() > 0, 'the removal to be tried')
  for (let n = 0; n < 4; n++) { away += 2 * 60_000; await settled() }
  assert.deepEqual([account.reads - before, desk.state().devices.length], [1, 1])
  revoke.mock.restore()
  account.signedOut({ held: true })
  signedInAgain()
  await until(() => desk.state().devices.length === 0, 'it to be let go')
})

for (const [how, meanwhile] of [
  ['its link was ended', () => {}],
  ['the desk signed out and in again', () => { account.signedOut() }],
] as const) {
  test(`a browser and an assistant are let go when ${how} while Mobile was off, by one read once it is on`, async () => {
    const desk = await online()
    const phone = await pairPhone(desk, 'Jane’s phone', 'account')
    const browser = await pairBrowser(desk), assistant = await pairAssistant(desk), kept = await pairAssistant(desk, undefined, 'Another assistant')
    phone.close(); browser.sim.close(); assistant.sim.close(); kept.sim.close()
    await running!.close()
    running = null
    // Nobody here is told: the relay says a link ended to a desk that is connected, once.
    account.ended.add(phone.id).add(browser.sim.id).add(assistant.sim.id)
    meanwhile()
    account.emit({ status: 'signedIn', account: { name: 'Jane Doe', email: 'dev@example.com', pictureUrl: null }, desk: { name: 'Studio', reachable: true }, phones: [] })
    account.failReads = true
    const before = account.reads
    const again = await start({ soon: true })
    await until(() => account.reads > before, 'the read')
    await settled()
    assert.equal(account.reads, before + 1, 'a read that fails is not asked again by itself')
    assert.equal(again.state().devices.length, 4, 'and drops nothing')
    // The account is heard from again, by any word of its own.
    account.failReads = false
    away += 2 * 60_000
    account.emit({ phones: account.linked() })
    await until(() => again.state().devices.length === 2, 'the two to be let go')
    assert.deepEqual(again.state().devices.map(device => device.name), ['Jane’s phone', 'Another assistant'], 'a phone keeps its pairing on this network, and one still linked stays')
    const reads = account.reads
    assert.equal(reads, before + 2)
    account.emit({ phones: account.linked() })
    await settled()
    assert.equal(account.reads, reads, 'settled: nothing more is asked')
  })
}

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
  assert.equal((await sim.request('workspace/read', { refreshUsage: true })).result.deskName, 'Studio')
  assert.ok(reads.length > before, 'the read ran')
  assert.equal(refreshed(), 0, 'a page asks for what the desk has: the option is not passed on')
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
    signIns: { device: () => null, onDevicesChanged: () => () => {}, publish: () => {} },
  } as unknown as PhoneLinkControl)
  assert.deepEqual(kindsSent(await host.accountForWindow(listed)).map(([, kind]) => kind), ['phone', 'browser', 'browser'])
  // Mobile turned off: what the link held is what the list goes on reading as.
  live = [{ id: P }, { id: X, kind: 'browser' }]
  detach()
  assert.deepEqual(kindsSent(await host.accountForWindow(listed)).map(([, kind]) => kind), ['phone', undefined, 'browser'])
})

test('a Team without a Run still lists just its first eight distinct agent labels in seat order', () => {
  const workers = Array.from({ length: 10 }, (_, i) => ({
    seat: { name: 'private-account', agent: `Agent ${i}`, model: 'private-model', brand: i === 0 ? 'Invalid-Key' : 'agentmark' },
    title: 'private-title', status: 'private-status', cost: 'private-cost', session: 'private-session',
  }))
  const snapshot = browserWorkSnapshot({ items: [
    { id: 'team', kind: 'team', phase: 'running', updatedAt: 1, team: { workers: [workers[0], workers[0], ...workers.slice(1)] } },
    { id: 'thread', kind: 'session', phase: 'running', updatedAt: 1, team: { workers } },
  ] })
  assert.deepEqual(snapshot.items[0]?.team, { agents: [
    { name: 'Agent 0' }, ...Array.from({ length: 7 }, (_, i) => ({ name: `Agent ${i + 1}`, brand: 'agentmark' })),
  ] })
  assert.equal(snapshot.items[1]?.team, undefined)
  assert.ok(!JSON.stringify(snapshot).includes('private-'))
})

test('a browser drops invalid plan indexes without renumbering steps', () => {
  const plan = RUN_PAGE.plan
  const page = browserTeamRun({ ...RUN_PAGE, plan: {
    ...plan,
    links: [{ from: -1, to: 0 }, { from: 0, to: '1' }, { from: 1, to: 2, word: [] }, { from: 1.5, to: 2 }],
  }, steps: [{ ...RUN_PAGE.steps[0], at: 3 }, { ...RUN_PAGE.steps[1], at: 0.5 }] })
  assert.deepEqual(page.plan?.links, [{ from: 1, to: 2 }])
  assert.ok(page.steps.every(step => step.at === undefined))
  for (const invalid of [
    { ...plan, start: 3 },
    { ...plan, steps: [null, ...plan.steps] },
    { ...plan, steps: Array(41).fill(plan.steps[0]) },
    { ...plan, links: Array(121).fill(plan.links[0]) },
  ]) assert.equal(browserTeamRun({ ...RUN_PAGE, plan: invalid }).plan, undefined)
})

test('a browser is told the agent, never the name of the account it runs on', () => {
  const work = { name: 'Agent A Jane Doe', agent: 'Agent A', model: 'Jane Doe · Model One', runs: 'Model One', brand: 'agentmark' }, home = { ...work, name: 'Agent A home' }
  const teamOf = (...seats: unknown[]) => browserWorkSnapshot({ items: [{ id: 'team', kind: 'team', phase: 'running', updatedAt: 1, team: { workers: seats.map(seat => ({ seat })) } }] }).items[0]?.team?.agents
  assert.deepEqual(teamOf(work, home), [{ name: 'Agent A', brand: 'agentmark' }], 'two accounts of one agent are one entry')
  // A row that says only the account's name is an agent, and no more.
  assert.deepEqual(teamOf({ name: 'Jane Doe', brand: 'agentmark' }), [{ name: 'Agent', brand: 'agentmark' }])
  const page = browserTeamRun({ ...RUN_PAGE,
    steps: [{ ...RUN_PAGE.steps[0], agent: work }, { ...RUN_PAGE.steps[0], agent: { name: 'Jane Doe' } }],
    reviews: [{ ...RUN_PAGE.reviews[0], reviewer: home }] })
  assert.deepEqual(page.steps.map(step => step.agent), [{ name: 'Agent A', model: 'Model One', brand: 'agentmark' }, { name: 'Agent' }])
  assert.deepEqual(page.reviews[0]?.reviewer, { name: 'Agent A', model: 'Model One', brand: 'agentmark' })
  assert.doesNotMatch(JSON.stringify([page, teamOf(work, home)]), /Jane|home/)
})
