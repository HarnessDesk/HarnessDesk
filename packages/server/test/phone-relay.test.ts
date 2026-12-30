import assert from 'node:assert/strict'
import fs, { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { CloseCode, decodePairingOffer } from '@harnessdesk/contract'
import { RelayUnavailableError } from '@harnessdesk/phone-link'
import { RelaySim } from '@harnessdesk/phone-link/relay-sim'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import type { HarnessDeskAccountStatus, PhoneLinkState, WireNotification } from '@harnessdesk/protocol'
import { Logger } from '../src/log.js'
import type { SealedPhonePush } from '../src/harnessdesk-account.js'
import { startPhoneLink, type PhoneLinkControl, type PhoneLinkOptions, type PhoneRelayAccount, type RunningPhoneLink } from '../src/phone-link.js'

const DESK = 'desk-'.padEnd(22, 'x')

/** The account as the phone link sees it, with the cloud's answers in the test's hands. */
class FakeAccount implements PhoneRelayAccount {
  snapshot: HarnessDeskAccountStatus = { status: 'signedOut', desk: { name: 'Studio Mac', reachable: false }, phones: [] }
  offline = false
  /** The account answers with a desk session that carries no relay token. */
  noRelay = false
  readonly unlinked: string[] = []
  readonly #listeners = new Set<(status: HarnessDeskAccountStatus) => void>()
  constructor(private readonly relay: RelaySim) {}

  emit(next: Partial<HarnessDeskAccountStatus>): void {
    this.snapshot = { ...this.snapshot, ...next }
    for (const listener of this.#listeners) listener(this.snapshot)
  }
  reachable(on: boolean): void { this.emit({ status: 'signedIn', desk: { name: 'Studio Mac', reachable: on } }) }
  async status() { return this.snapshot }
  onChange(listener: (status: HarnessDeskAccountStatus) => void) { this.#listeners.add(listener); return () => { this.#listeners.delete(listener) } }
  async relayAccess() {
    if (this.offline) throw new Error('offline')
    if (this.noRelay) throw new RelayUnavailableError('The account did not name a relay this desk can use.')
    return { url: this.relay.url, deskId: DESK, token: 'desk-token', prove: async () => 'proof' }
  }
  async createPhoneInvite() {
    if (this.offline) throw new Error('offline')
    return { invite: 'i'.repeat(43), api: 'https://cloud.example.com', relay: this.relay.url, expiresAt: Date.now() + 600_000 }
  }
  readonly pushes: SealedPhonePush[] = []
  async sendPush(push: SealedPhonePush) { this.pushes.push(push); return 'sent' as const }
  /** As the account does it: an unlink ends that phone's relay sockets at once, with the relay's own close and no words of the desk's. */
  endsSockets = false
  async unlinkPhone(deviceId: string) {
    if (this.offline) throw new Error('offline')
    if (this.endsSockets) this.relay.revoke(deviceId)
    this.unlinked.push(deviceId)
    this.snapshot = { ...this.snapshot, phones: this.snapshot.phones.filter(phone => phone.deviceId !== deviceId) }
    return this.snapshot
  }
  /** Reads of the account the phone link asked for. */
  reads = 0
  async refreshPhones() { this.reads++; return this.snapshot }
}

let home = ''
let relay: RelaySim
let account: FakeAccount
let running: RunningPhoneLink | null = null
let control: PhoneLinkControl | null = null

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'hd-phone-relay-host-'))
  relay = await RelaySim.start(DESK)
  account = new FakeAccount(relay)
})
afterEach(async () => {
  await running?.close()
  running = null
  await relay.close()
  await rm(home, { recursive: true, force: true })
})

const start = async (extra: Partial<PhoneLinkOptions> = {}) => {
  const host = {
    call: async (method: string) => ({ echoed: method }),
    addBroadcaster: (_listener: (notification: WireNotification) => void) => () => {},
    attachPhoneLink: (attached: PhoneLinkControl) => { control = attached },
  }
  running = await startPhoneLink(host as never, new Logger('test', { console: false }), {
    home, host: '127.0.0.1', name: 'Test desk', account, relay: { heartbeatMs: 40, random: () => 0, maxBackoffMs: 20 }, ...extra,
  })
  return control!
}

const until = async (check: () => boolean | Promise<boolean>, what: string) => {
  const deadline = Date.now() + 3000
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(r => setTimeout(r, 10))
  }
}
const relayIs = (state: PhoneLinkState['relay']) => until(() => control!.state().relay === state, `relay ${state}`)
/** Long enough for a read that was going to be asked for to have been asked for. */
const settle = () => new Promise(resolve => setTimeout(resolve, 100))
const outboxSavedEmpty = () => until(async () => JSON.stringify(JSON.parse(await readFile(join(home, 'phone-link', 'relay-unlinks.json'), 'utf8'))) === '[]', 'the unlink outbox to be saved')

test('the relay runs only while the desk is signed in and reachable, and the pairing code says whether it works away', async () => {
  const phone = await start()
  assert.equal(phone.state().relay, 'off')
  const nearOnly = await phone.pairing()
  assert.equal(nearOnly.away, false)
  assert.equal(decodePairingOffer(nearOnly.url).invite, undefined)
  account.reachable(true)
  await relayIs('connected')
  const away = await phone.pairing()
  assert.equal(away.away, true)
  assert.equal(decodePairingOffer(away.url).invite, 'i'.repeat(43))
  assert.equal(decodePairingOffer(away.url).relay, relay.url)
  account.offline = true
  assert.equal((await phone.pairing()).away, false, 'an invite that cannot be made leaves a code for this network')
  account.offline = false
  account.reachable(false)
  await relayIs('off')
  account.emit({ status: 'signedOut' })
  assert.equal(phone.state().relay, 'off')
})

test('an account that offers no relay is not shown as switched off, and is asked again only when Reachable is turned off and on', async () => {
  const phone = await start()
  account.noRelay = true
  account.reachable(true)
  await until(() => phone.state().relay !== 'connecting', 'the link to stop trying')
  assert.equal(phone.state().relay, 'unavailable')
  assert.equal((await phone.pairing()).away, false, 'a phone away could not reach this desk')
  // The account offers it again. A status that changes neither the sign-in nor the switch starts nothing.
  account.noRelay = false
  account.reachable(true)
  await settle()
  assert.equal(phone.state().relay, 'unavailable')
  account.reachable(false)
  await relayIs('off')
  account.reachable(true)
  await relayIs('connected')
})

test('a phone paired through the relay shows as connected through the account', async () => {
  const phone = await start()
  account.reachable(true)
  await relayIs('connected')
  const code = await phone.pairing()
  const sim = await PhoneSim.fromCode(code.url)
  await sim.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(sim)}` })
  await sim.enroll(sim.offer!.enroll, 'Jane’s phone')
  await until(() => phone.state().pending.length > 0, 'the phone to ask')
  phone.allow(phone.state().pending[0]!.id)
  await sim.next(m => m.t === 'enroll.ok')
  await until(() => phone.state().devices[0]?.route === 'account', 'the route')
  sim.close()
  await until(() => phone.state().devices[0]?.route === null, 'the phone to leave')
})

test('a desk another copy replaced stays stopped through later account refreshes, until Reachable is turned on again', async () => {
  const phone = await start()
  account.reachable(true)
  await relayIs('connected')
  const { RelayLink } = await import('@harnessdesk/phone-link')
  const other = new RelayLink({ credentials: () => account.relayAccess(), attach: () => ({ receive: () => {}, gone: () => {} }), random: () => 0 })
  other.start()
  try {
    await relayIs('replaced')
    // A phone away would reach the copy that took the room, so the code is for this network only.
    assert.equal((await phone.pairing()).away, false)
    account.reachable(true)
    account.reachable(true)
    await new Promise(r => setTimeout(r, 100))
    assert.equal(phone.state().relay, 'replaced')
  } finally { other.stop() }
  account.reachable(false)
  account.reachable(true)
  await relayIs('connected')
})

test('removing a phone on the Mac refuses it at once, and unlinks it from the account once the account can be reached, even when its list is stale', async () => {
  const phone = await start()
  account.reachable(true)
  await relayIs('connected')
  const code = await phone.pairing()
  const sim = await PhoneSim.fromCode(code.url)
  await sim.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(sim)}` })
  await sim.enroll(sim.offer!.enroll)
  await until(() => phone.state().pending.length > 0, 'the phone to ask')
  phone.allow(phone.state().pending[0]!.id)
  await sim.next(m => m.t === 'enroll.ok')
  // The account's last list predates this link, so the outbox cannot go by it.
  assert.deepEqual(account.snapshot.phones, [])
  account.offline = true
  await phone.revoke(sim.id)
  assert.equal((await sim.closedWith()).code, CloseCode.REVOKED)
  assert.deepEqual(account.unlinked, [])
  assert.deepEqual(JSON.parse(await readFile(join(home, 'phone-link', 'relay-unlinks.json'), 'utf8')), [sim.id])
  // A restart keeps the removal waiting.
  await running!.close()
  running = null
  account.offline = false
  await start()
  account.reachable(true)
  await until(() => account.unlinked.length === 1, 'the unlink')
  assert.deepEqual(account.unlinked, [sim.id])
  await outboxSavedEmpty()
})

test('a phone removed at the desk while it is on the relay hears it from the desk, before the account ends its link', async () => {
  const phone = await start()
  account.reachable(true)
  await relayIs('connected')
  const code = await phone.pairing()
  const sim = await PhoneSim.fromCode(code.url)
  await sim.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(sim)}` })
  await sim.enroll(sim.offer!.enroll)
  await until(() => phone.state().pending.length > 0, 'the phone to ask')
  phone.allow(phone.state().pending[0]!.id)
  await sim.next(m => m.t === 'enroll.ok')
  // The account can be reached, so its unlink follows the removal at once and closes the phone's socket by itself.
  account.endsSockets = true
  await phone.revoke(sim.id)
  const closed = await sim.closedWith()
  assert.equal(closed.code, CloseCode.REVOKED)
  // The desk's sealed words came first. A close code through a relay could be the relay's own, and says nothing of who removed the phone.
  assert.deepEqual(await sim.next(m => m.t === 'error'), { t: 'error', code: CloseCode.REVOKED, message: 'this phone was removed', reason: 'removed' })
  await until(() => account.unlinked.length === 1, 'the unlink')
  assert.deepEqual(account.unlinked, [sim.id])
  assert.equal(phone.state().devices.length, 0)
  assert.deepEqual(phone.state().refusals, [], 'the desk removing a phone is not a sign-in it refused')
})

test('a phone is removed although the list of removals cannot be saved, and its link goes from the account', async () => {
  const phone = await start()
  account.reachable(true)
  await relayIs('connected')
  const code = await phone.pairing()
  const sim = await PhoneSim.fromCode(code.url)
  await sim.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(sim)}` })
  await sim.enroll(sim.offer!.enroll)
  await until(() => phone.state().pending.length > 0, 'the phone to ask')
  phone.allow(phone.state().pending[0]!.id)
  await sim.next(m => m.t === 'enroll.ok')
  // A directory where the outbox goes makes every save of it fail.
  const outbox = join(home, 'phone-link', 'relay-unlinks.json')
  await mkdir(outbox)
  await writeFile(join(outbox, 'keep'), '')
  await phone.revoke(sim.id)
  assert.equal((await sim.closedWith()).code, CloseCode.REVOKED)
  assert.deepEqual(phone.state().devices, [])
  await until(() => account.unlinked.length === 1, 'the unlink')
  assert.equal(await readFile(join(outbox, 'keep'), 'utf8'), '', 'what is in the way is left alone')
})

test('the account is asked to unlink a removed phone before the list of removals is saved', async () => {
  const phone = await start()
  account.reachable(true)
  await relayIs('connected')
  const code = await phone.pairing()
  const sim = await PhoneSim.fromCode(code.url)
  await sim.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(sim)}` })
  await sim.enroll(sim.offer!.enroll)
  await until(() => phone.state().pending.length > 0, 'the phone to ask')
  phone.allow(phone.state().pending[0]!.id)
  await sim.next(m => m.t === 'enroll.ok')
  const outbox = join(home, 'phone-link', 'relay-unlinks.json')
  const originalWrite = fs.writeFile
  let release!: () => void, writeStarted = false
  const gate = new Promise<void>(resolve => { release = resolve })
  fs.writeFile = (async (...args: Parameters<typeof fs.writeFile>) => {
    if (String(args[0]).startsWith(`${outbox}.`) && args[1] === '[]') {
      writeStarted = true
      await gate
    }
    return originalWrite(...args)
  }) as typeof fs.writeFile
  syncBuiltinESMExports()
  try {
    await phone.revoke(sim.id)
    assert.equal((await sim.closedWith()).code, CloseCode.REVOKED)
    await until(() => account.unlinked.length === 1, 'the unlink')
    await until(() => writeStarted, 'the unlink outbox writer')
    assert.deepEqual(JSON.parse(await readFile(outbox, 'utf8')), [sim.id], 'the account call precedes the outbox write')
  } finally {
    release()
    try {
      if (writeStarted) await outboxSavedEmpty()
    } finally {
      fs.writeFile = originalWrite
      syncBuiltinESMExports()
    }
  }
})

test('a removal waits through an account the desk cannot use, and is sent once it signs in again', async () => {
  const phone = await start()
  account.reachable(true)
  await relayIs('connected')
  const code = await phone.pairing()
  const sim = await PhoneSim.fromCode(code.url)
  await sim.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(sim)}` })
  await sim.enroll(sim.offer!.enroll)
  await until(() => phone.state().pending.length > 0, 'the phone to ask')
  phone.allow(phone.state().pending[0]!.id)
  await sim.next(m => m.t === 'enroll.ok')
  // Storage the desk cannot read, or a session the account ended: signed out, with an error.
  account.emit({ status: 'signedOut', error: 'HarnessDesk could not read its saved sign-in.' })
  await phone.revoke(sim.id)
  await new Promise(r => setTimeout(r, 50))
  assert.deepEqual(JSON.parse(await readFile(join(home, 'phone-link', 'relay-unlinks.json'), 'utf8')), [sim.id])
  account.snapshot = { status: 'signedIn', desk: { name: 'Studio Mac', reachable: true }, phones: [] }
  account.emit({})
  await until(() => account.unlinked.length === 1, 'the unlink')
  assert.deepEqual(account.unlinked, [sim.id])
  await outboxSavedEmpty()
})

test('removing a phone this desk never paired leaves nothing waiting for the account', async () => {
  const phone = await start()
  await phone.revoke('not-a-paired-device')
  await new Promise(r => setTimeout(r, 20))
  const saved = await readFile(join(home, 'phone-link', 'relay-unlinks.json'), 'utf8').catch(() => '[]')
  assert.deepEqual(JSON.parse(saved), [])
})

test('the relay refusing this desk has the account read once, and its first connect reads nothing', async () => {
  await start()
  account.reachable(true)
  await relayIs('connected')
  await settle()
  assert.equal(account.reads, 0, 'turning Mobile on has just read the account')
  // The account ended this desk elsewhere: the relay closes its socket for good, and a read finds the sign-out.
  relay.desk!.close(CloseCode.REVOKED, 'revoked')
  await relayIs('refused')
  await until(() => account.reads === 1, 'the account to be read')
  await settle()
  assert.equal(account.reads, 1)
})

/** A clock and timers the test moves by hand, for the reads the relay coming back asks for. */
const handClock = () => {
  let clock = 1_000_000
  const timers = new Set<{ fn: () => void; at: number }>()
  return {
    options: {
      now: () => clock,
      setTimer: (fn: () => void, ms: number) => { const timer = { fn, at: clock + ms }; timers.add(timer); return timer },
      clearTimer: (timer: unknown) => { timers.delete(timer as { fn: () => void; at: number }) },
    } satisfies Partial<PhoneLinkOptions>,
    /** Reads held back for later. */
    get waiting() { return timers.size },
    advance(ms: number) {
      clock += ms
      for (const timer of [...timers]) if (timer.at <= clock) { timers.delete(timer); timer.fn() }
    },
  }
}
/** The relay drops this desk, which is away for `awayMs` on the test's clock, and comes back. */
const dropAndReturn = async (clock: ReturnType<typeof handClock>, awayMs: number) => {
  const desks = relay.desks.length
  relay.desk!.close(CloseCode.UNAVAILABLE, 'unavailable')
  clock.advance(awayMs)
  await until(() => relay.desks.length > desks && control!.state().relay === 'connected', 'the relay to come back')
  await settle()
}

test('the relay coming back after a drop has the account read, at most once in ten minutes', async () => {
  const clock = handClock()
  await start(clock.options)
  account.reachable(true)
  await relayIs('connected')
  await settle()
  assert.equal(account.reads, 0, 'turning Mobile on has just read the account')
  assert.equal(clock.waiting, 0, 'a first connect right after Mobile on reads nothing later either')
  // The computer slept for an hour: what the account did meanwhile is read once, as the relay comes back.
  clock.advance(60 * 60_000)
  await dropAndReturn(clock, 0)
  assert.equal(account.reads, 1)
  assert.equal(clock.waiting, 0)
  // A network that keeps dropping is not a read each time: the returns inside ten minutes are one read when they end.
  await dropAndReturn(clock, 60_000)
  await dropAndReturn(clock, 60_000)
  await dropAndReturn(clock, 60_000)
  assert.equal(account.reads, 1)
  assert.equal(clock.waiting, 1)
  clock.advance(7 * 60_000)
  await settle()
  assert.equal(account.reads, 2)
  assert.equal(clock.waiting, 0)
  // That read starts the next ten minutes.
  await dropAndReturn(clock, 60_000)
  assert.equal(account.reads, 2)
  clock.advance(9 * 60_000)
  await settle()
  assert.equal(account.reads, 3)
})

test('a drop inside ten minutes of Mobile on is read once, when they end', async () => {
  const clock = handClock()
  await start(clock.options)
  account.reachable(true)
  await relayIs('connected')
  // Mobile on at 0:00, which read the account; the network drops at 0:05 and the relay is back at 0:06. A phone the
  // person unlinked elsewhere at 0:05 was told to nobody, so the account is read at 0:10.
  clock.advance(5 * 60_000)
  await dropAndReturn(clock, 60_000)
  assert.equal(account.reads, 0)
  assert.equal(clock.waiting, 1)
  await dropAndReturn(clock, 60_000)
  await dropAndReturn(clock, 60_000)
  assert.equal(clock.waiting, 1, 'returns inside the same ten minutes share the one read')
  clock.advance(60_000)
  assert.equal(account.reads, 0)
  clock.advance(60_000)
  await settle()
  assert.equal(account.reads, 1)
  assert.equal(clock.waiting, 0)
  await settle()
  assert.equal(account.reads, 1)
})

test('a relay that first connects long after it was turned on has the account read for the wait', async () => {
  const clock = handClock()
  await start(clock.options)
  // The relay cannot be reached when Mobile is turned on, and connects five minutes later.
  account.offline = true
  account.reachable(true)
  await relayIs('unreachable')
  clock.advance(5 * 60_000)
  account.offline = false
  await relayIs('connected')
  await settle()
  assert.equal(account.reads, 0)
  assert.equal(clock.waiting, 1)
  clock.advance(5 * 60_000)
  await settle()
  assert.equal(account.reads, 1)
})

test('a reconnect read waiting for its ten minutes is dropped by another read, Reachable off, or the link closing', async () => {
  const clock = handClock()
  await start(clock.options)
  account.reachable(true)
  await relayIs('connected')
  const listed = await PhoneSim.create()
  account.emit({ phones: [{ deviceId: listed.id, name: 'Phone', lastSeenAt: null }] })
  // Another read after the relay came back finds what the waiting read would have.
  clock.advance(60_000)
  await dropAndReturn(clock, 60_000)
  assert.equal(clock.waiting, 1)
  relay.notifyRevoked(listed.id)
  await until(() => account.reads === 1, 'the revoked phone\'s read')
  assert.equal(clock.waiting, 0)
  clock.advance(8 * 60_000)
  await settle()
  assert.equal(account.reads, 1)
  // Reachable from your phone turned off stops the relay, and with it the read it was waiting to make. Turned on
  // again, which follows a read, the relay starts its ten minutes over.
  account.reachable(false)
  await relayIs('off')
  account.reachable(true)
  await relayIs('connected')
  await dropAndReturn(clock, 60_000)
  assert.equal(clock.waiting, 1)
  account.reachable(false)
  await relayIs('off')
  assert.equal(clock.waiting, 0)
  // Mobile turned off ends the wait too.
  account.reachable(true)
  await relayIs('connected')
  await dropAndReturn(clock, 60_000)
  assert.equal(clock.waiting, 1)
  await running!.close()
  running = null
  assert.equal(clock.waiting, 0)
  clock.advance(60 * 60_000)
  await settle()
  assert.equal(account.reads, 1)
})

/** The relay's own clock moves with the test's, so its ten seconds for one revocation's echo pass when the test says. */
const withRelayClock = (clock: ReturnType<typeof handClock>): Partial<PhoneLinkOptions> =>
  ({ ...clock.options, relay: { heartbeatMs: 40, random: () => 0, maxBackoffMs: 20, now: clock.options.now } })

test('a relay that keeps naming listed phones as revoked has the account read once now and once when the minute ends', async () => {
  const clock = handClock()
  await start(withRelayClock(clock))
  account.reachable(true)
  await relayIs('connected')
  const phones = await Promise.all([0, 1, 2].map(() => PhoneSim.create()))
  account.emit({ phones: phones.map(phone => ({ deviceId: phone.id, name: 'Phone', lastSeenAt: null })) })
  await settle()
  assert.equal(account.reads, 0)
  // Every phone, again and again, each time past the relay's ten seconds for one phone's echo.
  for (let round = 0; round < 4; round++) {
    for (const phone of phones) relay.notifyRevoked(phone.id)
    if (round === 0) await until(() => account.reads === 1, 'the first read')
    await settle()
    clock.advance(11_000)
  }
  assert.equal(account.reads, 1, 'one read at once')
  assert.equal(clock.waiting, 1, 'and one held for the end of the minute')
  clock.advance(60_000 - 44_000)
  await settle()
  assert.equal(account.reads, 2, 'the held read finds the last of them')
  assert.equal(clock.waiting, 0)
  clock.advance(10 * 60_000)
  await settle()
  assert.equal(account.reads, 2, 'nothing more without something new said')
  // Said again after the minute: read at once.
  relay.notifyRevoked(phones[0]!.id)
  await until(() => account.reads === 3, 'a read for a revocation after the minute')
})

test('a read held for the minute is dropped by a read for another reason before then', async () => {
  const clock = handClock()
  await start(withRelayClock(clock))
  account.reachable(true)
  await relayIs('connected')
  const phones = await Promise.all([0, 1].map(() => PhoneSim.create()))
  account.emit({ phones: phones.map(phone => ({ deviceId: phone.id, name: 'Phone', lastSeenAt: null })) })
  // Ten minutes on, so the relay coming back is read at once.
  clock.advance(11 * 60_000)
  relay.notifyRevoked(phones[0]!.id)
  await until(() => account.reads === 1, 'the first read')
  relay.notifyRevoked(phones[1]!.id)
  await until(() => clock.waiting === 1, 'a read held for the minute')
  await dropAndReturn(clock, 0)
  assert.equal(account.reads, 2, 'the relay coming back is read at once')
  assert.equal(clock.waiting, 0, 'and that read finds what the held one would have')
  clock.advance(60_000)
  await settle()
  assert.equal(account.reads, 2)
})

test('a phone the account unlinks elsewhere while connected through the relay has the account read once', async () => {
  const phone = await start()
  account.reachable(true)
  await relayIs('connected')
  const code = await phone.pairing()
  const sim = await PhoneSim.fromCode(code.url)
  // Linked by the account already, so its sign-in through the relay has nothing to check.
  account.emit({ phones: [{ deviceId: sim.id, name: 'Phone', lastSeenAt: null }] })
  await sim.connect(`${relay.url}/v1/phone/${DESK}`, sim.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(sim)}` })
  await sim.enroll(sim.offer!.enroll, 'Jane’s phone')
  await until(() => phone.state().pending.length > 0, 'the phone to ask')
  phone.allow(phone.state().pending[0]!.id)
  await sim.next(m => m.t === 'enroll.ok')
  await until(() => phone.state().devices[0]?.route === 'account', 'the route')
  await settle()
  assert.equal(account.reads, 0)
  relay.revoke(sim.id)
  // The relay may also name the phone; the same revocation told twice is one read.
  relay.notifyRevoked(sim.id)
  assert.equal((await sim.closedWith()).code, CloseCode.REVOKED)
  await until(() => account.reads === 1, 'the account to be read')
  await settle()
  assert.equal(account.reads, 1)
  assert.equal(phone.state().relay, 'connected')
})

test('a linked phone the relay names as revoked has the account read once, though it is not connected', async () => {
  const phone = await start()
  account.reachable(true)
  await relayIs('connected')
  const away = await PhoneSim.create()
  account.emit({ phones: [{ deviceId: away.id, name: 'Phone', lastSeenAt: null }] })
  await settle()
  assert.equal(account.reads, 0)
  relay.notifyRevoked(away.id)
  await until(() => account.reads === 1, 'the account to be read')
  relay.notifyRevoked(away.id)
  await settle()
  assert.equal(account.reads, 1)
  assert.equal(phone.state().relay, 'connected')
})

test('a revoked phone the account list no longer names, such as one this desk unlinked, reads nothing', async () => {
  await start()
  account.reachable(true)
  await relayIs('connected')
  const gone = await PhoneSim.create()
  const listed = await PhoneSim.create()
  account.emit({ phones: [{ deviceId: listed.id, name: 'Phone', lastSeenAt: null }] })
  relay.notifyRevoked(gone.id)
  // Said after it on the same socket, so its read shows the first one has been handled.
  relay.notifyRevoked(listed.id)
  await until(() => account.reads === 1, 'the listed phone\'s read')
  await settle()
  assert.equal(account.reads, 1)
})
