import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { decodePairingOffer } from '@harnessdesk/contract'
import { RelaySim } from '@harnessdesk/phone-link/relay-sim'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import type { HarnessDeskAccountStatus, PhoneLinkState, WireNotification } from '@harnessdesk/protocol'
import { BROWSER_SURFACE, browserWorkSnapshot } from '../src/browser-device.js'
import { Logger } from '../src/log.js'
import { BROWSER_NEEDS_ACCOUNT, BROWSER_NOT_YET, PHONE_POLICY, startPhoneLink, type PhoneLinkControl, type PhoneRelayAccount, type RunningPhoneLink } from '../src/phone-link.js'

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
    this.snapshot = { ...this.snapshot, ...next } as HarnessDeskAccountStatus
    for (const listener of this.#listeners) listener(this.snapshot)
  }
  reachable(on: boolean): void { this.emit({ status: 'signedIn', account: { name: 'Jane Doe', email: 'dev@example.com', pictureUrl: null }, desk: { name: 'Studio', reachable: on } } as never) }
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
  async refreshPhones() { return this.snapshot }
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

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'hd-device-kinds-'))
  relay = await RelaySim.start(DESK)
  account = new FakeAccount(relay)
  snapshot = snapshotOf()
  calls.length = 0
})
afterEach(async () => {
  await running?.close()
  running = null
  await relay.close()
  await rm(home, { recursive: true, force: true })
})

const start = async () => {
  const host = {
    call: async (method: string) => {
      calls.push(method)
      if (method === 'workspace/read') return snapshot
      if (method === 'workspace/team/run/read') return { run: 'flow-run-1', team: 'goal-1', state: 'needs-you' }
      if (method === 'phone/state') return control!.state()
      if (method === 'phone/unpair') return {}
      return { echoed: method }
    },
    addBroadcaster: (listener: (notification: WireNotification) => void) => { broadcast = listener; return () => {} },
    attachPhoneLink: (attached: PhoneLinkControl) => { control = attached },
  }
  running = await startPhoneLink(host as never, new Logger('test', { console: false }), {
    home, host: '127.0.0.1', includeLoopback: true, name: 'Studio', account, workspaceDelayMs: 20, relay: { heartbeatMs: 40, random: () => 0, maxBackoffMs: 20 },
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
const pairPhone = async (desk: PhoneLinkControl, name = 'Jane’s phone') => {
  const code = await desk.pairing()
  const sim = await PhoneSim.fromCode(code.url)
  await sim.open(running!.service.port, sim.offer!.deskPub)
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
  assert.deepEqual((await sim.request('workspace/team/run/read', { id: 'goal-1' })).result, { run: 'flow-run-1', team: 'goal-1', state: 'needs-you' })
  sim.close()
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
  // An account the desk cannot read right now is not a sign-out, and drops nothing.
  account.emit({ status: 'signedOut', error: 'The account could not be reached.' } as never)
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.ok(desk.state().devices.some(device => device.id === second.sim.id))
  // The desk signs out: every browser goes, since none has another way in. The phone stays.
  account.reachable(true)
  account.emit({ status: 'signedOut', error: undefined } as never)
  await until(() => !desk.state().devices.some(device => device.kind === 'browser'), 'the browsers to be dropped at sign-out')
  assert.deepEqual(desk.state().devices.map(device => device.name), ['Jane’s phone'])
  phone.close()
})
