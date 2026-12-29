import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { CloseCode } from '@harnessdesk/contract'
import { PhoneLinkService, RelayLink, RelayUnavailableError, type PhonePolicy, type RelayCredentials, type RelayState } from '../src/index.js'
import { AWAY_WAIT_MS, HELD_WAIT_MS, relayRetryCeilingMs, retryAfterMs, UNANSWERED_WAIT_MS } from '../src/relay.js'
import { CHALLENGE, RelaySim } from '../src/relay-sim.js'
import { PhoneSim } from '../src/sim.js'
import WebSocket from 'ws'

const policy: PhonePolicy = {
  methods: { 'lead/thread/read': 'read', 'lead/thread/send': 'run' },
  topics: { lead: 'read' },
  defaultTiers: ['read', 'run'],
}

const DESK = 'desk-'.padEnd(22, 'x')

let dir = ''
let relay: RelaySim
let service: PhoneLinkService
let link: RelayLink | null = null
const states: RelayState[] = []
const asked: boolean[] = []

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hd-phone-relay-'))
  relay = await RelaySim.start(DESK)
  service = await PhoneLinkService.start({
    dir, policy, host: '127.0.0.1', name: 'Test desk', confirmTimeoutMs: 2000,
    call: async method => ({ echoed: method }),
  })
  states.length = 0
  asked.length = 0
})
afterEach(async () => {
  link?.stop()
  link = null
  await service.close()
  await relay.close()
  await rm(dir, { recursive: true, force: true })
})

const credentials = (token = () => 'desk-token') => async (fresh: boolean): Promise<RelayCredentials> => {
  asked.push(fresh)
  return { url: relay.url, deskId: DESK, token: token(), prove: async challenge => `proof-of-${challenge.slice(0, 4)}` }
}

const startLink = (extra: Partial<ConstructorParameters<typeof RelayLink>[0]> = {}) => {
  link = new RelayLink({
    credentials: credentials(), attach: (conn, dev, transport) => service.attachRelay(conn, dev, transport),
    onState: state => states.push(state), random: () => 0, heartbeatMs: 40, ...extra,
  })
  link.start()
  return link
}

// Sized for a loaded CI runner; a pass returns as soon as the check holds (#2612).
const until = async (check: () => boolean, what: string, ms = 10_000) => {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; states ${states.join(' → ')}`)
    await new Promise(r => setTimeout(r, 10))
  }
}

const allowNext = async () => {
  await until(() => service.pending().length > 0, 'the phone to wait for the person')
  assert.ok(service.allow(service.pending()[0]!.id))
}

/** Pairs a phone through the relay alone, with the code's secret and the person's answer, as away from home. */
const pairThroughRelay = async () => {
  const code = service.createPairingCode()
  const phone = await PhoneSim.fromCode(code.url)
  await phone.connect(`${relay.url}/v1/phone/${DESK}`, phone.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(phone)}` })
  await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
  await allowNext()
  await phone.next(m => m.t === 'enroll.ok')
  return phone
}

/** A bare socket on the phone side, for tests about the room rather than the session; resolves with its close code. */
const rawPhone = async (): Promise<number> => {
  const ticket = await relay.ticketFor(await PhoneSim.create())
  const ws = new WebSocket(`${relay.url}/v1/phone/${DESK}`, { headers: { authorization: `Bearer ${ticket}` } })
  return new Promise(resolve => ws.once('close', code => resolve(code)))
}

describe('the relay link', () => {
  test('connects with the desk token and a signed challenge, and says so once the room is ready', async () => {
    startLink()
    await until(() => link!.state === 'connected', 'connected')
    assert.deepEqual(relay.desks, [{ token: 'desk-token', proof: `proof-of-${CHALLENGE.slice(0, 4)}` }])
    assert.deepEqual(states, ['connecting', 'connected'])
  })

  test('a phone away from home pairs, waits for the person, and runs the same session', async () => {
    startLink()
    await until(() => link!.state === 'connected', 'connected')
    const phone = await pairThroughRelay()
    assert.equal(service.devices().length, 1)
    assert.equal(service.routeOf(phone.id), 'account')
    assert.deepEqual((await phone.request('lead/thread/read')).result, { echoed: 'lead/thread/read' })
    phone.close()
    await until(() => service.routeOf(phone.id) === null, 'the phone to leave')
    assert.equal(link!.phones, 0)
  })

  test('a paired phone signs back in through the relay', async () => {
    startLink()
    await until(() => link!.state === 'connected', 'connected')
    const first = await pairThroughRelay()
    first.close()
    const again = await PhoneSim.create(first.key)
    await again.connect(`${relay.url}/v1/phone/${DESK}`, service.deskPub, { authorization: `Bearer ${await relay.ticketFor(again)}` })
    await again.auth()
    await again.next(m => m.t === 'auth.ok')
    assert.equal(service.routeOf(again.id), 'account')
    again.close()
  })

  // What a new account link lets a phone do through the relay. The account links a phone to this desk when it redeems
  // the invite inside a pairing code; the link is a route only. Signing in needs a key this desk holds from an earlier
  // Allow this phone?, and a key it does not hold has to show the code's secret and wait for the person's answer.
  test('a phone the account links but this desk never paired cannot sign in with its key alone, and adds no phone', async () => {
    startLink()
    await until(() => link!.state === 'connected', 'connected')
    const stranger = await PhoneSim.create()
    await stranger.connect(`${relay.url}/v1/phone/${DESK}`, service.deskPub, { authorization: `Bearer ${await relay.ticketFor(stranger)}` })
    await stranger.auth()
    assert.equal((await stranger.next(m => m.t === 'error')).code, CloseCode.UNAUTHORIZED)
    assert.equal(service.pending().length, 0)
    assert.equal(service.devices().length, 0)
  })

  test('a phone this desk never paired that shows a valid code waits for Allow this phone?, and a no adds no phone', async () => {
    startLink()
    await until(() => link!.state === 'connected', 'connected')
    const code = service.createPairingCode()
    const phone = await PhoneSim.fromCode(code.url)
    await phone.connect(`${relay.url}/v1/phone/${DESK}`, phone.offer!.deskPub, { authorization: `Bearer ${await relay.ticketFor(phone)}` })
    await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
    await until(() => service.pending().length > 0, 'the phone to wait for the person')
    assert.equal(service.devices().length, 0, 'nothing is paired while the person has not answered')
    assert.ok(service.deny(service.pending()[0]!.id))
    assert.equal((await phone.next(m => m.t === 'error')).code, CloseCode.UNAUTHORIZED)
    assert.equal(service.devices().length, 0)
  })

  test('a phone away from home whose link drops while the desk asks comes back to the same question', async () => {
    startLink()
    await until(() => link!.state === 'connected', 'connected')
    const code = service.createPairingCode()
    const first = await PhoneSim.fromCode(code.url)
    const show = async (phone: PhoneSim) => {
      await phone.connect(`${relay.url}/v1/phone/${DESK}`, service.deskPub, { authorization: `Bearer ${await relay.ticketFor(phone)}` })
      await phone.enroll(code.offer.enroll, 'Jane’s phone')
    }
    await show(first)
    await until(() => service.pending().length > 0, 'the phone to wait for the person')
    const ask = service.pending()[0]!.id
    first.close()
    await until(() => service.pending()[0]?.left === 'away', 'the phone to leave')
    assert.equal(service.allow(ask), false)
    const back = await PhoneSim.create(first.key)
    await show(back)
    await until(() => service.pending()[0]?.left === undefined, 'the phone to be back')
    assert.ok(service.allow(ask))
    await back.next(m => m.t === 'enroll.ok')
    assert.equal(service.routeOf(first.id), 'account')
    back.close()
  })

  test('a phone this desk still holds from an earlier Allow signs in again under a new account link without being asked', async () => {
    startLink()
    await until(() => link!.state === 'connected', 'connected')
    const first = await pairThroughRelay()
    first.close()
    await until(() => service.routeOf(first.id) === null, 'the phone to leave')
    // A new code, as after this desk signed in to the account again: the phone redeems its invite for a new link, then
    // signs in with the key it was allowed with. The code itself is not spent, and nobody is asked.
    const code = service.createPairingCode()
    const again = await PhoneSim.create(first.key)
    await again.connect(`${relay.url}/v1/phone/${DESK}`, service.deskPub, { authorization: `Bearer ${await relay.ticketFor(again)}` })
    await again.auth()
    await again.next(m => m.t === 'auth.ok')
    assert.equal(service.pending().length, 0)
    assert.equal(service.usedCodes().includes(code.id), false)
    assert.equal(service.devices().length, 1)
    // Removed on the desk, the same key is refused: only a new code and a new Allow bring it back.
    again.close()
    await service.revoke(first.id)
    const removed = await PhoneSim.create(first.key)
    await removed.connect(`${relay.url}/v1/phone/${DESK}`, service.deskPub, { authorization: `Bearer ${await relay.ticketFor(removed)}` })
    await removed.auth()
    assert.equal((await removed.next(m => m.t === 'error')).code, CloseCode.REVOKED)
  })

  test('a key other than the one the account linked is refused, and the pairing code is left for the right phone', async () => {
    startLink()
    await until(() => link!.state === 'connected', 'connected')
    const code = service.createPairingCode()
    const linked = await PhoneSim.fromCode(code.url)
    const ticket = await relay.ticketFor(linked)
    const impostor = await PhoneSim.fromCode(code.url)
    await impostor.connect(`${relay.url}/v1/phone/${DESK}`, service.deskPub, { authorization: `Bearer ${ticket}` })
    await impostor.enroll(impostor.offer!.enroll)
    assert.equal((await impostor.next(m => m.t === 'error')).code, CloseCode.UNAUTHORIZED)
    assert.equal(service.pending().length, 0)
    await linked.connect(`${relay.url}/v1/phone/${DESK}`, service.deskPub, { authorization: `Bearer ${ticket}` })
    await linked.enroll(linked.offer!.enroll)
    await allowNext()
    await linked.next(m => m.t === 'enroll.ok')
    linked.close()
  })

  test('removing a phone on the Mac closes its relay session too', async () => {
    startLink()
    await until(() => link!.state === 'connected', 'connected')
    const phone = await pairThroughRelay()
    await service.revoke(phone.id)
    assert.equal((await phone.closedWith()).code, CloseCode.REVOKED)
    // Through a relay the close code is the relay's to give, so it is the desk's sealed words that say who removed it.
    assert.deepEqual(await phone.next(m => m.t === 'error'), { t: 'error', code: CloseCode.REVOKED, message: 'this phone was removed', reason: 'removed' })
  })

  test('a removal returns once the relay says the phone’s socket has ended, and does not wait for that word for ever', async () => {
    await service.close()
    service = await PhoneLinkService.start({
      dir, policy, host: '127.0.0.1', name: 'Test desk', confirmTimeoutMs: 2000, removedMs: { gone: 300 },
      call: async method => ({ echoed: method }),
    })
    startLink()
    await until(() => link!.state === 'connected', 'connected')
    // The relay says when the socket has ended: by then the phone has been sent the words and its close, in that order.
    const first = await pairThroughRelay()
    await service.revoke(first.id)
    assert.deepEqual(relay.closes.map(one => one.code), [CloseCode.REVOKED])
    assert.equal((await first.closedWith()).reason, 'this phone was removed')
    // A relay that never says it holds the removal for the time allowed and no longer.
    relay.saysGone = false
    const second = await pairThroughRelay()
    const began = Date.now()
    await service.revoke(second.id)
    const took = Date.now() - began
    assert.ok(took >= 250 && took < 2000, `waited ${took} ms`)
    assert.equal((await second.next(m => m.t === 'error')).reason, 'removed')
    assert.equal(service.devices().length, 0)
  })

  test('a phone the account unlinks elsewhere is said once; one this desk removes itself is not', async () => {
    const revoked: string[] = []
    startLink({ onPhoneRevoked: dev => { revoked.push(dev) } })
    await until(() => link!.state === 'connected', 'connected')
    const removedHere = await pairThroughRelay()
    await service.revoke(removedHere.id)
    assert.equal((await removedHere.closedWith()).code, CloseCode.REVOKED)
    await until(() => link!.phones === 0, 'the removed phone to leave')
    await new Promise(r => setTimeout(r, 50))
    assert.deepEqual(revoked, [], 'a phone the desk let go itself is already known here')
    const unlinked = await pairThroughRelay()
    relay.revoke(unlinked.id)
    assert.equal((await unlinked.closedWith()).code, CloseCode.REVOKED)
    await until(() => revoked.length > 0, 'the revoked phone to be said')
    await new Promise(r => setTimeout(r, 50))
    assert.deepEqual(revoked, [unlinked.id])
    assert.equal(link!.state, 'connected', 'one phone unlinked leaves the desk on the relay')
  })

  test('the relay naming a revoked phone that is not connected is said, and the desk stays on the relay', async () => {
    const revoked: string[] = []
    startLink({ onPhoneRevoked: dev => { revoked.push(dev) } })
    await until(() => link!.state === 'connected', 'connected')
    const away = await PhoneSim.create()
    relay.notifyRevoked(away.id)
    await until(() => revoked.length > 0, 'the revoked phone to be said')
    assert.deepEqual(revoked, [away.id])
    assert.equal(link!.state, 'connected')
    assert.equal(link!.phones, 0)
  })

  test('one revocation told both ways, in either order, is said once; another phone, or the same one later, is said again', async () => {
    let clock = 1_000_000
    const revoked: string[] = []
    startLink({ onPhoneRevoked: dev => { revoked.push(dev) }, now: () => clock })
    await until(() => link!.state === 'connected', 'connected')
    const first = await pairThroughRelay()
    relay.revoke(first.id)
    relay.notifyRevoked(first.id)
    await until(() => revoked.length > 0, 'the first revocation')
    await new Promise(r => setTimeout(r, 100))
    assert.deepEqual(revoked, [first.id], 'the phone let go and then named counts once')
    clock += 1_000
    const second = await pairThroughRelay()
    relay.notifyRevoked(second.id)
    relay.revoke(second.id)
    await until(() => revoked.length > 1, 'the second revocation')
    await new Promise(r => setTimeout(r, 100))
    assert.deepEqual(revoked, [first.id, second.id], 'named and then let go counts once too')
    clock += 60_000
    relay.notifyRevoked(first.id)
    await until(() => revoked.length > 2, 'a later revocation of the first phone')
    assert.deepEqual(revoked, [first.id, second.id, first.id])
  })

  test('a control message this desk does not know is logged and ignored', async () => {
    const revoked: string[] = []
    const logged: string[] = []
    startLink({ onPhoneRevoked: dev => { revoked.push(dev) }, log: message => logged.push(message) })
    await until(() => link!.state === 'connected', 'connected')
    relay.desk!.send(JSON.stringify({ t: 'renamed', dev: (await PhoneSim.create()).id }))
    await until(() => logged.includes('relay sent a message this desk does not know'), 'the unknown message')
    assert.deepEqual(revoked, [])
    assert.equal(link!.state, 'connected')
  })

  test('another copy of this desk taking the room stops this one, and it does not fight back', async () => {
    startLink()
    await until(() => link!.state === 'connected', 'connected')
    const other = new RelayLink({ credentials: credentials(), attach: () => ({ receive: () => {}, gone: () => {} }), random: () => 0 })
    other.start()
    try {
      await until(() => link!.state === 'replaced', 'replaced')
      await new Promise(r => setTimeout(r, 100))
      assert.equal(relay.desks.length, 2)
      assert.equal(other.state, 'connected')
    } finally { other.stop() }
  })

  test('a refused token is renewed once; refused again, the desk stops trying', async () => {
    relay.tokens.clear()
    let turn = 0
    startLink({ credentials: credentials(() => (turn++ === 0 ? 'stale' : 'desk-token')) })
    relay.tokens.add('desk-token')
    await until(() => link!.state === 'connected', 'connected after a fresh session')
    assert.deepEqual(asked, [false, true])
    link!.stop()
    relay.tokens.clear()
    asked.length = 0
    startLink()
    await until(() => link!.state === 'refused', 'refused')
    assert.deepEqual(asked, [false, true])
  })

  test('a relay that stops answering is probed, then left, then found again', async () => {
    startLink()
    await until(() => link!.state === 'connected', 'connected')
    relay.answerPings = false
    const first = relay.desk
    await until(() => relay.desks.length === 2 && relay.desk !== first, 'a second connection', 2000)
    relay.answerPings = true
    await until(() => link!.state === 'connected', 'connected again')
  })

  test('a relay that is down reads as connecting at first, and as unreachable only after a few tries', async () => {
    relay.down = true
    startLink({ maxBackoffMs: 20 })
    await until(() => link!.state === 'unreachable', 'unreachable')
    assert.equal(states[0], 'connecting')
    assert.ok(asked.length > 3, `tried ${asked.length} times`)
    relay.down = false
    await until(() => link!.state === 'connected', 'connected once it is back')
  })

  // How long the desk waits before it tries again. The wait is a random part of a ceiling; these read the ceiling
  // from the link's own log line, with the random part held at its top.
  const waits = () => {
    const seen: { wait: string; failures: number; held: number; unanswered: number; ms: number }[] = []
    return { seen, log: (message: string, fields?: Record<string, unknown>) => { if (message === 'relay tries again') seen.push(fields as never) } }
  }
  const TOP = () => 1 - 1e-9

  test('a relay that is away is tried again within fifteen seconds however long it was away, and a desk that is turned away keeps the long wait', () => {
    // Away: the ceiling doubles from one second and stops at fifteen, on the eighth failure as on the thirtieth.
    assert.deepEqual([1, 2, 3, 4, 5, 6, 8, 30].map(failures => relayRetryCeilingMs(failures, 'away')), [1000, 2000, 4000, 8000, 15_000, 15_000, 15_000, 15_000])
    assert.equal(AWAY_WAIT_MS, 15_000)
    // Heard and held off: it goes on doubling to five minutes, as every wait did before.
    assert.deepEqual([1, 5, 8, 9, 10, 30].map(failures => relayRetryCeilingMs(failures, 'held')), [1000, 16_000, 128_000, 256_000, 300_000, 300_000])
    assert.equal(HELD_WAIT_MS, 300_000)
    // The account was asked and nothing came back: a little longer than a relay that is away, and never the long wait.
    assert.deepEqual([1, 2, 5, 6, 7, 30].map(failures => relayRetryCeilingMs(failures, 'unanswered')), [1000, 2000, 16_000, 20_000, 20_000, 20_000])
    assert.equal(UNANSWERED_WAIT_MS, 20_000)
    // Silence only: a desk the account or the relay answered and turned away still climbs to five minutes.
    assert.equal(relayRetryCeilingMs(30, 'held'), 300_000)
    assert.equal(relayRetryCeilingMs(30, 'unanswered', { held: 40 }), 40, 'never more than a desk is held off for')
  })

  test('a relay that cannot serve, or never says ready, counts as away', async () => {
    for (const [what, set, unset] of [
      ['answers 503', () => { relay.down = true }, () => { relay.down = false }],
      ['never says ready', () => { relay.withholdReady = true }, () => { relay.withholdReady = false }],
    ] as const) {
      const { seen, log } = waits()
      set()
      startLink({ log, random: TOP, maxBackoffMs: 30, maxHeldBackoffMs: 5000, readyMs: 30 })
      await until(() => seen.length >= 3, `${what}: three tries`)
      assert.deepEqual([...new Set(seen.map(one => one.wait))], ['away'], what)
      assert.ok(seen.every(one => one.ms < 30), `${what}: every wait under the away ceiling, ${JSON.stringify(seen.map(one => one.ms))}`)
      unset()
      await until(() => link!.state === 'connected', `${what}: connected once it is back`)
      link!.stop()
      link = null
    }
  })

  test('a relay that hears the desk and says no is not knocked on every few seconds', async () => {
    for (const [what, set, unset] of [
      ['answers 429 at the door', () => { relay.answers = 429 }, () => { relay.answers = null }],
      ['answers 404 at the door', () => { relay.answers = 404 }, () => { relay.answers = null }],
      ['lets the desk go for sending too much', () => { relay.closeAfterReady = CloseCode.RATE_LIMITED }, () => { relay.closeAfterReady = null }],
      ['lets the desk go for a frame that is too large', () => { relay.closeAfterReady = CloseCode.FRAME_TOO_LARGE }, () => { relay.closeAfterReady = null }],
      ['lets the desk go for what is not a frame', () => { relay.closeAfterReady = CloseCode.BAD_FRAME }, () => { relay.closeAfterReady = null }],
      // Let in, and dropped before it had lasted: a desk on a bad line. It keeps climbing, so the people watching do
      // not see the computer here and away every few seconds.
      ['lets the desk in and drops it before it has lasted', () => { relay.dropAfterReady = true }, () => { relay.dropAfterReady = false }],
    ] as const) {
      const { seen, log } = waits()
      set()
      startLink({ log, random: TOP, maxBackoffMs: 5, maxHeldBackoffMs: 60 })
      await until(() => seen.length >= 3, `${what}: three tries`)
      assert.deepEqual([...new Set(seen.map(one => one.wait))], ['held'], what)
      assert.ok(seen.every(one => one.ms >= 50), `${what}: each wait is the long one, not the away one, ${JSON.stringify(seen.map(one => one.ms))}`)
      unset()
      await until(() => link!.state === 'connected', `${what}: connected once it is let in`)
      link!.stop()
      link = null
    }
  })

  test('the one retry after a refused token, and an account that cannot give credentials, keep the long wait too', async () => {
    // The token is refused once: a fresh session is asked for, after the long wait, and a second refusal stops the link.
    const refused = waits()
    startLink({ credentials: credentials(() => 'not-a-token'), log: refused.log, random: TOP, maxBackoffMs: 5, maxHeldBackoffMs: 60 })
    await until(() => link!.state === 'refused', 'refused')
    assert.deepEqual(refused.seen.map(one => [one.wait, one.ms >= 50]), [['held', true]], 'one retry, held off, and then it stops')
    link!.stop()
    link = null
    // The account cannot give credentials now: its trouble, not a relay that is away.
    const account = waits()
    let fails = 3
    const give = credentials()
    startLink({ credentials: async fresh => { if (fails-- > 0) throw new Error('account unreachable'); return give(fresh) }, log: account.log, random: TOP, maxBackoffMs: 5, maxHeldBackoffMs: 60 })
    await until(() => link!.state === 'connected', 'connected after the account answered')
    assert.deepEqual(account.seen.map(one => [one.wait, one.ms >= 50]), [['held', true], ['held', true], ['held', true]])
    link!.stop()
    link = null
    // The request for credentials never reached the account: this computer had no network. Nobody was asked, so the
    // short wait costs nobody, and the long one is not raised for when the account does say no.
    const offline = waits()
    let out = 12
    startLink({ credentials: async fresh => { if (out-- > 0) throw Object.assign(new Error('could not reach the account'), { neverReached: true }); return give(fresh) }, log: offline.log, random: TOP, maxBackoffMs: 5, maxHeldBackoffMs: 60_000 })
    await until(() => link!.state === 'connected', 'connected once the network was back')
    assert.deepEqual([...new Set(offline.seen.map(one => one.wait))], ['away'])
    assert.ok(offline.seen.every(one => one.ms < 5 && one.held === 0), JSON.stringify(offline.seen.at(-1)))
    assert.equal(offline.seen.length, 12)
    link!.stop()
    link = null
    // The request was sent, or may have been, and nothing came back in time. The account may be busy or waking, so
    // it is not asked every few seconds; but nobody said no, so the desk does not stay away for minutes either.
    const silent = waits()
    let unanswered = 9
    startLink({ credentials: async fresh => { if (unanswered-- > 0) throw Object.assign(new Error('could not reach the account'), { neverReached: false }); return give(fresh) }, log: silent.log, random: TOP, maxBackoffMs: 5, maxHeldBackoffMs: 60 })
    await until(() => link!.state === 'connected', 'connected once the account answered')
    // It climbs on a count of its own, and nothing of it is counted as the desk being held off.
    assert.deepEqual(silent.seen.map(one => [one.wait, one.unanswered, one.held, one.ms >= 50]), Array.from({ length: 9 }, (_, n) => ['unanswered', n + 1, 0, true]))
    assert.equal(relayRetryCeilingMs(silent.seen.at(-1)!.unanswered, 'unanswered'), 20_000, 'nine in a row is at the ceiling')
    // So a socket that drops right after that return waits as the first drop it is, about a second, not as the tenth
    // time the desk was turned away: an account that was silent says nothing about a relay that holds the desk off.
    const before = silent.seen.length
    relay.desk!.terminate()
    await until(() => silent.seen.length > before, 'the drop after the account answered')
    assert.deepEqual([silent.seen[before]!.wait, silent.seen[before]!.held, silent.seen[before]!.unanswered], ['held', 1, 0])
    assert.equal(relayRetryCeilingMs(silent.seen[before]!.held, 'held'), 1000)
    link!.stop()
    link = null
    // Silence, then an answer that is a refusal, then silence again. The refusal keeps its own, longer wait and its own
    // count; and it is an answer, so the count of silent tries starts over after it.
    const mixed = waits()
    const outcomes = ['silent', 'silent', 'silent', 'refused', 'silent', 'silent', 'busy']
    startLink({ credentials: async fresh => {
      const next = outcomes.shift()
      if (next === 'silent') throw Object.assign(new Error('could not reach the account'), { neverReached: false })
      if (next === 'refused') throw Object.assign(new Error('the account answered 503'), { status: 503 })
      if (next === 'busy') throw Object.assign(new Error('the account answered 429'), { status: 429 })
      return give(fresh)
    }, log: mixed.log, random: () => 0, maxBackoffMs: 5, maxHeldBackoffMs: 60 })
    await until(() => mixed.seen.length >= 7, 'seven tries')
    assert.deepEqual(mixed.seen.map(one => [one.wait, one.unanswered, one.held]),
      [['unanswered', 1, 0], ['unanswered', 2, 0], ['unanswered', 3, 0], ['held', 0, 1], ['unanswered', 1, 1], ['unanswered', 2, 1], ['held', 0, 2]])
    // Told it has had too many tries, the desk still waits out the account's minute, whatever the random part says.
    assert.equal(mixed.seen[6]!.ms, 60_000)
    assert.ok(mixed.seen.slice(0, 6).every(one => one.ms === 0))
  })

  test('a socket that had lasted starts over as away, however it was let go', async () => {
    const { seen, log } = waits()
    // Stable after 20 ms here; the relay then goes away under it.
    startLink({ log, random: TOP, stableMs: 20, maxBackoffMs: 30, maxHeldBackoffMs: 5000 })
    await until(() => link!.state === 'connected', 'connected')
    await new Promise(r => setTimeout(r, 60))
    relay.down = true
    relay.desk!.terminate()
    await until(() => seen.length >= 2, 'two tries')
    assert.deepEqual([seen[0]!.wait, seen[0]!.failures], ['away', 1], 'the count starts over, and the wait is the short one')
    assert.ok(seen.every(one => one.wait === 'away' && one.ms < 30))
    relay.down = false
    await until(() => link!.state === 'connected', 'connected again')
  })

  test('a link that drops right after an outage waits by how often it was held off, not by how long the relay was away', async () => {
    const { seen, log } = waits()
    // The relay is away for a dozen tries: a minute's outage at the short wait.
    relay.down = true
    startLink({ log, random: () => 0, stableMs: 60_000, maxBackoffMs: 5 })
    await until(() => seen.length >= 12, 'twelve tries while the relay is away')
    assert.ok(seen.every(one => one.wait === 'away'))
    // It comes back and lets the desk in, and the socket drops before it has lasted. Three times over.
    relay.down = false
    const drops: (typeof seen)[number][] = []
    for (let n = 0; n < 3; n++) {
      await until(() => link!.state === 'connected', 'connected')
      const before = seen.length
      relay.desk!.terminate()
      await until(() => seen.length > before, 'the drop')
      drops.push(seen[before]!)
    }
    assert.deepEqual(drops.map(one => one.wait), ['held', 'held', 'held'])
    // Only being held off raises the long wait. The first drop is the first such failure, whatever went before it.
    assert.deepEqual(drops.map(one => one.held), [1, 2, 3])
    assert.deepEqual(drops.map(one => relayRetryCeilingMs(one.held, 'held')), [1000, 2000, 4000], 'a second, then two, then four: a bad line still climbs')
    // The tries while it was away are still counted for what the desk shows, and for the short wait.
    assert.ok(drops[0]!.failures > 12)
  })

  test('one early drop after a long outage waits about a second', async () => {
    const { seen, log } = waits()
    relay.down = true
    let top = false
    startLink({ log, random: () => top ? 1 - 1e-9 : 0, stableMs: 60_000, maxBackoffMs: 5 })
    await until(() => seen.length >= 12, 'twelve tries while the relay is away')
    relay.down = false
    await until(() => link!.state === 'connected', 'connected')
    top = true
    relay.desk!.terminate()
    await until(() => seen.length > 12 && seen.at(-1)!.wait === 'held', 'the drop')
    assert.ok(seen.at(-1)!.ms <= 1000, `the whole of its ceiling is a second, and it waited ${seen.at(-1)!.ms} ms`)
  })

  test('a wait the answer asks for is obeyed, up to the longest wait the desk has', async () => {
    // What the network in front of a relay may say while it is being changed. Read as seconds or as a date.
    assert.deepEqual([retryAfterMs('7', 0), retryAfterMs(' 120 ', 0), retryAfterMs('Thu, 01 Jan 1970 00:00:30 GMT', 10_000), retryAfterMs(['3'], 0)], [7000, 120_000, 20_000, 3000])
    assert.deepEqual([retryAfterMs('99999', 0), retryAfterMs('Thu, 01 Jan 1970 02:00:00 GMT', 0)], [HELD_WAIT_MS, HELD_WAIT_MS], 'never more than the longest wait')
    assert.deepEqual([retryAfterMs(null, 0), retryAfterMs('', 0), retryAfterMs('soon', 0), retryAfterMs('-5', 0), retryAfterMs('Thu, 01 Jan 1970 00:00:01 GMT', 5000)], [0, 0, 0, 0, 0], 'nothing it can read, or a time already past, asks for nothing')
    // On the challenge and on the upgrade alike, over a random wait that would have been shorter.
    for (const [what, set] of [['the relay is away', () => { relay.down = true }], ['the relay says no', () => { relay.answers = 429 }]] as const) {
      const { seen, log } = waits()
      set()
      relay.retryAfter = '45'
      startLink({ log, random: () => 0, maxBackoffMs: 5, maxHeldBackoffMs: 60 })
      await until(() => seen.length >= 1, `${what}: a try`)
      assert.equal(seen[0]!.ms, 45_000, what)
      link!.stop()
      link = null
      relay.down = false
      relay.answers = null
      relay.retryAfter = null
    }
  })

  test('an account that says it has had too many tries is left alone for its minute', async () => {
    const { seen, log } = waits()
    startLink({ credentials: async () => { throw Object.assign(new Error('The account could not be reached.'), { status: 429 }) }, log, random: () => 0, maxBackoffMs: 5, maxHeldBackoffMs: 60 })
    await until(() => seen.length >= 1, 'a try')
    assert.deepEqual([seen[0]!.wait, seen[0]!.ms], ['held', 60_000])
    link!.stop()
    link = null
    // Any other trouble at the account keeps the long, random wait and no fixed minute.
    const other = waits()
    startLink({ credentials: async () => { throw Object.assign(new Error('The account service is unavailable.'), { status: 503 }) }, log: other.log, random: () => 0, maxBackoffMs: 5, maxHeldBackoffMs: 60 })
    await until(() => other.seen.length >= 1, 'a try')
    assert.deepEqual([other.seen[0]!.wait, other.seen[0]!.ms], ['held', 0])
  })

  test('holds at the number of phones the relay allows', async () => {
    relay.maxPhones = 1
    startLink()
    await until(() => link!.state === 'connected', 'connected')
    const phone = await pairThroughRelay()
    const extra = await PhoneSim.create()
    await assert.rejects(extra.connect(`${relay.url}/v1/phone/${DESK}`, service.deskPub, { authorization: `Bearer ${await relay.ticketFor(extra)}` }))
    assert.equal(extra.closed?.code, CloseCode.RATE_LIMITED)
    phone.close()
  })

  test('a late close of an old socket leaves the new one, its phones and its heartbeat alone', async () => {
    startLink({ closeGraceMs: 150 })
    await until(() => link!.state === 'connected', 'connected')
    relay.holdDesk()
    link!.stop()
    link!.start()
    await until(() => link!.state === 'connected' && relay.desks.length === 2, 'the second socket')
    const phone = await pairThroughRelay()
    // The held socket gives up after its grace and closes late, after the new one is in use.
    await new Promise(r => setTimeout(r, 300))
    assert.equal(link!.state, 'connected')
    assert.equal(link!.phones, 1)
    assert.deepEqual((await phone.request('lead/thread/read')).result, { echoed: 'lead/thread/read' })
    relay.answerPings = false
    await until(() => relay.desks.length === 3, 'the heartbeat to notice a silent relay', 2000)
    relay.answerPings = true
  })

  test('a phone the desk refuses while it attaches is closed on the relay, not left hanging', async () => {
    startLink({ attach: (_conn, _dev, transport) => { transport.close(CloseCode.RATE_LIMITED, 'too many attempts'); return { receive: () => {}, gone: () => {} } } })
    await until(() => link!.state === 'connected', 'connected')
    const code = await rawPhone()
    assert.equal(code, CloseCode.RATE_LIMITED)
    assert.equal(link!.phones, 0)
  })

  test('a message larger than the relay allows ends only that phone, and the desk stays up', async () => {
    relay.maxFrame = 2048
    startLink({ attach: (_conn, _dev, transport) => { setTimeout(() => transport.send(new Uint8Array(4096)), 10); return { receive: () => {}, gone: () => {} } } })
    await until(() => link!.state === 'connected', 'connected')
    assert.equal(await rawPhone(), CloseCode.FRAME_TOO_LARGE)
    assert.equal(link!.state, 'connected')
    assert.equal(relay.desks.length, 1)
  })

  test('frames past the relay’s rate wait their turn instead of costing the socket', async () => {
    let sent = 0
    startLink({ framesPerSecond: 200, attach: (_conn, _dev, transport) => {
      setTimeout(() => { for (let i = 0; i < 150; i++) { transport.send(new Uint8Array([i])); sent++ } }, 10)
      return { receive: () => {}, gone: () => {} }
    } })
    await until(() => link!.state === 'connected', 'connected')
    const ticket = await relay.ticketFor(await PhoneSim.create())
    const ws = new WebSocket(`${relay.url}/v1/phone/${DESK}`, { headers: { authorization: `Bearer ${ticket}` } })
    let got = 0
    ws.on('message', () => { got++ })
    const started = Date.now()
    await until(() => got === 150, 'every frame', 3000)
    assert.equal(sent, 150)
    assert.ok(Date.now() - started >= 200, 'the frames past the burst were paced')
    ws.close()
  })

  test('a phone the desk closes gets what was already queued for it before the close', async () => {
    startLink({ framesPerSecond: 200, attach: (_conn, _dev, transport) => {
      setTimeout(() => {
        for (let i = 0; i < 120; i++) transport.send(new Uint8Array([i]))
        transport.close(CloseCode.REVOKED, 'removed')
      }, 10)
      return { receive: () => {}, gone: () => {} }
    } })
    await until(() => link!.state === 'connected', 'connected')
    const ticket = await relay.ticketFor(await PhoneSim.create())
    const ws = new WebSocket(`${relay.url}/v1/phone/${DESK}`, { headers: { authorization: `Bearer ${ticket}` } })
    let got = 0
    let closedAfter = -1
    ws.on('message', () => { got++ })
    ws.on('close', code => { if (code === CloseCode.REVOKED) closedAfter = got })
    await until(() => closedAfter >= 0, 'the close', 3000)
    assert.equal(closedAfter, 120, 'the paced frames arrived before the close')
  })

  test('a relay that drops the desk right after ready still backs off, and says it cannot be reached', async () => {
    relay.dropAfterReady = true
    startLink({ maxBackoffMs: 20 })
    await until(() => link!.state === 'unreachable', 'unreachable')
    assert.ok(states.includes('connected'))
    relay.dropAfterReady = false
    await until(() => link!.state === 'connected' && relay.desk !== null, 'connected once it holds')
  })

  test('a room that admits the desk but never says ready is left and tried again', async () => {
    relay.withholdReady = true
    startLink({ readyMs: 30, maxBackoffMs: 20 })
    await until(() => relay.desks.length >= 2, 'a second connection')
    assert.ok(!states.includes('connected'))
    relay.withholdReady = false
    await until(() => link!.state === 'connected', 'connected once the room is ready')
  })

  test('a token the socket cannot carry is one more failure, and the link keeps trying', async () => {
    startLink({ credentials: credentials(() => 'bad\ntoken'), maxBackoffMs: 20 })
    await until(() => link!.state === 'unreachable', 'unreachable')
    assert.ok(asked.length > 3, `tried ${asked.length} times`)
  })

  test('credentials the account cannot give now are asked for again, and the link connects once it can', async () => {
    // The account answering 503 while its database sleeps, or no network: the desk is still signed in and backs off.
    let fails = 3
    const give = credentials()
    startLink({ credentials: async fresh => { if (fails-- > 0) throw new Error('account unreachable'); return give(fresh) }, maxBackoffMs: 20 })
    await until(() => link!.state === 'connected', 'connected after the account answered')
    assert.equal(fails, -1, 'asked three times before it could, then once more')
    assert.equal(states.includes('refused'), false)
    assert.equal(states.includes('off'), false)
  })

  test('an account that names no relay is said to be unavailable, not off, and is not asked again and again', async () => {
    let calls = 0
    startLink({ credentials: async () => { calls++; throw new RelayUnavailableError('no relay') }, maxBackoffMs: 20 })
    await until(() => states.length === 2, 'the link to stop trying')
    await new Promise(r => setTimeout(r, 100))
    assert.equal(calls, 1)
    assert.deepEqual(states, ['connecting', 'unavailable'])
    assert.equal(relay.desks.length, 0)
    // Switched off reads as off again, and switched on asks the account again.
    link!.stop()
    link!.start()
    await until(() => calls === 2 && link!.state === 'unavailable', 'the account to be asked again')
    assert.deepEqual(states, ['connecting', 'unavailable', 'off', 'connecting', 'unavailable'])
  })

  test('a phone the relay names with something other than a device id is never attached', async () => {
    let attached = 0
    const logged: string[] = []
    startLink({ attach: () => { attached++; return { receive: () => {}, gone: () => {} } }, log: message => logged.push(message) })
    await until(() => link!.state === 'connected', 'connected')
    relay.tickets.set('bad', 'x'.repeat(5000))
    const ws = new WebSocket(`${relay.url}/v1/phone/${DESK}`, { headers: { authorization: 'Bearer bad' } })
    await new Promise(resolve => ws.once('open', resolve))
    await until(() => logged.includes('relay sent a message this desk does not know'), 'the refusal')
    assert.equal(attached, 0)
    ws.terminate()
  })

  test('a pairing code from a desk with an account carries the invite, and ends when the invite does', async () => {
    const expiresAt = Date.now() + 60_000
    const { offer, expiresAt: ends } = service.createPairingCode(600, { invite: 'i'.repeat(32), api: 'https://api.example.com', relay: 'wss://relay.example.com', expiresAt })
    assert.equal(offer.invite, 'i'.repeat(32))
    assert.equal(offer.relay, 'wss://relay.example.com')
    assert.equal(offer.api, 'https://api.example.com')
    assert.equal(ends, Math.floor(expiresAt / 1000) * 1000)
    assert.equal(offer.exp, Math.floor(expiresAt / 1000))
    // The desk refuses the secret once the code says it ended, even from a phone that ignores what the code says.
    assert.equal(service.registry.takeOffer(offer.enroll, ends), null)
    const next = service.createPairingCode(600, { invite: 'i'.repeat(32), api: 'https://api.example.com', relay: 'wss://relay.example.com', expiresAt })
    assert.equal(service.registry.takeOffer(next.offer.enroll, next.expiresAt - 1), next.id)
  })
})
