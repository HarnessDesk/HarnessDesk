import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { b64u } from '@harnessdesk/crypto'
import { AuthOk, EnrollOk } from '@harnessdesk/contract'
import {
  DeviceRegistry, MAX_DEVICES, PhoneLinkService,
  type AccountOffer, type Device, type DeviceSurface, type PhonePolicy,
} from '../src/index.js'
import { PhoneSim } from '../src/sim.js'

/*
 * Device kinds: a phone, and a browser that only reads. The kind is fixed by the code the person made at the desk,
 * kept beside that code's secret, and written on the device when it pairs. What a device says of itself can get it
 * refused and nothing else. These tests hold the link to that at the registry, at pairing and on every call.
 */

const policy: PhonePolicy = {
  methods: { 'work/read': 'read', 'work/start': 'run', 'work/answer': 'answer', 'self/remove': 'read' },
  topics: { work: 'read', lead: 'read' },
  // Wider than any browser may hold, on purpose: a browser is not granted the person's defaults.
  defaultTiers: ['read', 'run', 'answer'],
}
/** A browser's own table: fewer methods, one topic, and its events cut to what it is sent. */
const browser: DeviceSurface = {
  methods: { 'work/read': 'read', 'self/remove': 'read' },
  topics: { work: 'read' },
  event: (_topic, data) => ({ rows: (data as { rows: unknown }).rows }),
}
const offerFromAccount: AccountOffer = { invite: 'i'.repeat(43), api: 'https://cloud.example.com', relay: 'wss://relay.example.com', expiresAt: Date.now() + 600_000 }

let dir = ''
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'hd-device-kinds-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const phone = (id: string, over: Partial<Device> = {}): Device => ({ id: id.repeat(22).slice(0, 22), pub: 'p', name: `Phone ${id}`, tiers: ['read', 'run'], pushKey: 'k', kid: 1, createdAt: 1, lastSeenAt: null, ...over })
const aBrowser = (id: string, over: Partial<Device> = {}): Device => phone(id, { kind: 'browser', name: `Browser ${id}`, tiers: ['read'], ...over })

describe('the device file', () => {
  test('phones stay in the list an older build reads, and every other device is in a second one', async () => {
    const path = join(dir, 'devices.json')
    const registry = await DeviceRegistry.open(path)
    await registry.add(phone('a'))
    await registry.add(aBrowser('b'))
    const stored = JSON.parse(await readFile(path, 'utf8'))
    assert.deepEqual(stored.devices.map((device: Device) => device.id), [phone('a').id], 'phones only')
    assert.deepEqual(stored.others.map((device: Device) => [device.id, device.kind, device.tiers]), [[aBrowser('b').id, 'browser', ['read']]])
    // Read back, both are devices, each of its own kind.
    const again = await DeviceRegistry.open(path)
    assert.deepEqual(again.list().map(device => [device.name, device.kind ?? 'phone']), [['Phone a', 'phone'], ['Browser b', 'browser']])
  })

  test('the old reader’s logic loads no browser from it, and its rewrite forgets the second list', async () => {
    const path = join(dir, 'devices.json')
    const registry = await DeviceRegistry.open(path)
    await registry.add(phone('a'))
    await registry.add(aBrowser('b'))
    // What a build from before kinds does with this file: it reads `devices` alone and takes every entry for a phone,
    // and on any change (a sign-in is one) writes back `{ v, devices, revoked }`.
    const old = JSON.parse(await readFile(path, 'utf8')) as { v: 1; devices: Device[]; revoked: Record<string, number> }
    const loaded = new Map(old.devices.map(device => [device.id, device]))
    assert.deepEqual([...loaded.keys()], [phone('a').id], 'no browser is loaded, so none is ever treated as a phone')
    await writeFile(path, JSON.stringify({ v: 1, devices: [...loaded.values()], revoked: old.revoked ?? {} }))
    // Back on a build that knows kinds: the browser is forgotten (never widened), and comes back as not paired.
    const after = await DeviceRegistry.open(path)
    assert.deepEqual(after.list().map(device => device.id), [phone('a').id])
    assert.equal(after.get(aBrowser('b').id), null)
    assert.equal(after.isRevoked(aBrowser('b').id), false, 'forgotten, not removed')
  })

  test('a kind this build does not know is written back as it was, with no access, no row and no place in the eight', async () => {
    const path = join(dir, 'devices.json')
    const unknown = { id: 'u'.repeat(22), kind: 'assistant', pub: 'p', name: 'A newer build’s device', tiers: ['read', 'run'], pushKey: 'k', kid: 3, createdAt: 9, lastSeenAt: null, doors: { starts: 4 } }
    await writeFile(path, JSON.stringify({ v: 1, devices: [phone('a')], revoked: {}, others: [aBrowser('b'), unknown] }))
    const registry = await DeviceRegistry.open(path)
    assert.deepEqual(registry.list().map(device => device.id), [phone('a').id, aBrowser('b').id], 'no row for it')
    assert.equal(registry.get(unknown.id), null, 'and no access')
    assert.equal(registry.isUnknownKind(unknown.id), true)
    // A rewrite by this build (any change is one) keeps the entry byte for byte.
    await registry.touch(phone('a').id, 77)
    const text = await readFile(path, 'utf8')
    assert.ok(text.includes(JSON.stringify(unknown)), 'the entry is in the file exactly as it was')
    // It is not one of the eight: six more devices fit beside the phone and the browser, and a ninth does not.
    for (const id of ['c', 'd', 'e', 'f', 'g', 'h']) await registry.add(id < 'f' ? phone(id) : aBrowser(id))
    assert.equal(registry.list().length, MAX_DEVICES)
    await assert.rejects(registry.add(phone('z')), /most devices/)
    await assert.rejects(registry.add(aBrowser('y')), /most devices/, 'a ninth of either kind is refused')
    assert.ok((await readFile(path, 'utf8')).includes(JSON.stringify(unknown)), 'still there after eight more writes')
    // Never read as a phone, even when a hand puts it in the phones' list.
    await writeFile(path, JSON.stringify({ v: 1, devices: [unknown], revoked: {} }))
    const moved = await DeviceRegistry.open(path)
    assert.deepEqual(moved.list(), [])
    assert.equal(moved.isUnknownKind(unknown.id), true)
  })

  test('a restored file cannot widen a browser, wherever in the file it puts it', async () => {
    const path = join(dir, 'devices.json')
    const wide = aBrowser('b', { tiers: ['read', 'run', 'answer', 'screen'] })
    // In the second list, as this build writes it; and in the phones' list with its kind still on it, as a hand might.
    for (const stored of [{ v: 1, devices: [], revoked: {}, others: [wide] }, { v: 1, devices: [wide], revoked: {} }]) {
      await writeFile(path, JSON.stringify(stored))
      const registry = await DeviceRegistry.open(path)
      assert.deepEqual(registry.get(wide.id)?.tiers, ['read'], 'cut to the kind’s ceiling as it is read')
      assert.equal(registry.get(wide.id)?.kind, 'browser')
      // Nor can any caller add to it afterwards.
      assert.deepEqual((await registry.setTiers(wide.id, ['read', 'run', 'answer', 'screen']))?.tiers, ['read'])
      assert.deepEqual((await registry.setTiers(wide.id, ['run']))?.tiers, [])
    }
    // An entry in the second list that calls itself a phone is not one: phones are read from `devices` alone.
    await writeFile(path, JSON.stringify({ v: 1, devices: [], revoked: {}, others: [phone('p', { tiers: ['read', 'run', 'answer'] })] }))
    assert.deepEqual((await DeviceRegistry.open(path)).list(), [])
    // A phone paired before kinds is a phone, with the tiers it has: nothing of it is touched.
    const before = phone('a', { tiers: ['read', 'run', 'answer', 'screen'] })
    await writeFile(path, JSON.stringify({ v: 1, devices: [before], revoked: {} }))
    assert.deepEqual((await DeviceRegistry.open(path)).get(before.id), before)
  })

  test('a code keeps its kind beside its secret, and a wrong claim leaves the code good for the right device', async () => {
    const registry = await DeviceRegistry.open(join(dir, 'devices.json'))
    const forBrowser = b64u(registry.issueOffer(1000, 10, 'browser').secret)
    assert.equal(registry.redeemOffer(forBrowser, 20, 'phone'), 'wrong-kind')
    assert.equal(registry.takeOffer(forBrowser, 20, 'phone'), false)
    assert.deepEqual(registry.usedOffers, [], 'not spent by the wrong device')
    assert.deepEqual(registry.redeemOffer(forBrowser, 21, 'browser'), { kind: 'browser' })
    assert.equal(registry.redeemOffer(forBrowser, 22, 'browser'), null, 'spent once')
    // A device that says nothing takes the code's kind; a code made with no kind is a phone's, as before.
    assert.deepEqual(registry.redeemOffer(b64u(registry.issueOffer(1000, 30, 'browser').secret), 31), { kind: 'browser' })
    assert.deepEqual(registry.redeemOffer(b64u(registry.issueOffer(1000, 40).secret), 41), { kind: 'phone' })
    // One live code at a time, across kinds: either retires the other.
    const first = registry.issueOffer(1000, 50, 'phone')
    assert.equal(registry.issueOffer(1000, 51, 'browser').replaced, 1)
    assert.deepEqual(registry.replacedOffers.slice(-1), [first.id])
    assert.equal(registry.takeOffer(b64u(first.secret), 52), false)
    const second = registry.issueOffer(1000, 53, 'browser')
    assert.equal(registry.issueOffer(1000, 54, 'phone').replaced, 1)
    assert.deepEqual(registry.replacedOffers.slice(-1), [second.id])
  })
})

describe('a browser on the link', () => {
  let service: PhoneLinkService
  const calls: { method: string; kind: string }[] = []
  const start = async () => {
    service = await PhoneLinkService.start({
      dir, policy, surfaces: { browser }, host: '127.0.0.1', includeLoopback: true, name: 'Test desk', confirmTimeoutMs: 400,
      call: async (method, _params, device) => { calls.push({ method, kind: device.kind ?? 'phone' }); return { echoed: method } },
    })
    return service
  }
  afterEach(async () => { calls.length = 0; await service?.close() })

  /** A device with a code of `kind`, claiming `claim` (or nothing), connected and enrolling. */
  const enroll = async (kind: 'phone' | 'browser', claim?: string, name = kind === 'browser' ? 'Jane’s browser' : 'Jane’s phone') => {
    const code = service.createPairingCode(600, kind === 'browser' ? offerFromAccount : undefined, kind)
    const sim = await PhoneSim.fromCode(code.url)
    await sim.open(service.port, sim.offer!.deskPub)
    await sim.enroll(sim.offer!.enroll, name, claim)
    return { sim, code }
  }
  const allowNext = async (tiers?: Parameters<PhoneLinkService['allow']>[1]) => {
    for (let i = 0; i < 100 && service.pending().length === 0; i++) await new Promise(r => setTimeout(r, 10))
    const [request] = service.pending()
    assert.ok(request, 'a device is waiting to be allowed')
    assert.ok(service.allow(request.id, tiers))
    return request
  }

  test('a browser’s code gives exactly read, whatever the person’s defaults are, and the desk says what it holds the device as', async () => {
    await start()
    const { sim, code } = await enroll('browser', 'browser')
    assert.equal(code.offer.kind, 'browser')
    assert.equal(code.offer.lan, undefined, 'a browser’s code names no address on this network')
    assert.equal(code.offer.invite, offerFromAccount.invite)
    const asked = await allowNext()
    assert.equal(asked.kind, 'browser', 'the dialog is told the kind from the desk’s own record of the code')
    const ok = EnrollOk.parse(await sim.next(m => m.t === 'enroll.ok'))
    assert.deepEqual([ok.kind, ok.tiers], ['browser', ['read']])
    assert.deepEqual(service.devices().map(device => [device.kind, device.tiers]), [['browser', ['read']]])
    sim.close()
    // Granted wider on purpose at the dialog: still read.
    const again = await enroll('browser')
    await allowNext(['read', 'run', 'answer', 'screen'])
    assert.deepEqual(EnrollOk.parse(await again.sim.next(m => m.t === 'enroll.ok')).tiers, ['read'])
    // Signing in later says the same.
    const back = await PhoneSim.create(again.sim.key)
    await back.open(service.port, again.sim.offer!.deskPub)
    await back.auth()
    const signedIn = AuthOk.parse(await back.next(m => m.t === 'auth.ok'))
    assert.deepEqual([signedIn.kind, signedIn.tiers], ['browser', ['read']])
    again.sim.close(); back.close()
    // A browser's code cannot be made without the account's invite: it has no other way in.
    assert.throws(() => service.createPairingCode(600, undefined, 'browser'), /invite/)
  })

  test('a phone’s code is a phone’s, exactly as before, and now says so', async () => {
    await start()
    const { sim, code } = await enroll('phone')
    assert.equal(code.offer.kind, 'phone', 'written on every code, a phone’s included')
    assert.ok(code.offer.lan!.length > 0)
    assert.equal((await allowNext()).kind, 'phone')
    const ok = EnrollOk.parse(await sim.next(m => m.t === 'enroll.ok'))
    assert.deepEqual([ok.kind, ok.tiers], ['phone', ['read', 'run', 'answer']], 'the person’s defaults')
    assert.equal(service.devices()[0]!.kind, undefined, 'stored as phones always were')
    assert.equal((await sim.request('work/start', {})).ok, true)
    sim.close()
  })

  test('a device that claims the wrong kind is refused, nobody is asked, nothing is recorded, and the code still pairs the right device', async () => {
    await start()
    for (const [kind, claim] of [['browser', 'phone'], ['phone', 'browser']] as const) {
      const wrong = await enroll(kind, claim, 'The wrong device')
      const refused = await wrong.sim.next(m => m.t === 'error')
      assert.equal(refused.reason, 'code-rejected', `${claim} on a ${kind}’s code`)
      assert.deepEqual(service.pending(), [], 'the person is not asked')
      assert.deepEqual(service.refusals(), [], 'and nothing is recorded for Settings')
      assert.deepEqual(service.usedCodes(), service.usedCodes().filter(id => id !== wrong.code.id), 'the code is not spent')
      // The same code, now with the right device.
      const right = await PhoneSim.fromCode(wrong.code.url)
      await right.open(service.port, right.offer!.deskPub)
      await right.enroll(right.offer!.enroll, 'The right device', kind)
      assert.equal((await allowNext()).kind, kind)
      assert.equal(EnrollOk.parse(await right.next(m => m.t === 'enroll.ok')).kind, kind)
      right.close()
    }
    // A device that claims nothing gets the code's kind: an app from before kinds, pointed at a browser's code, is a browser.
    const silent = await enroll('browser', undefined, 'An older app')
    assert.equal((await allowNext()).kind, 'browser')
    assert.deepEqual(EnrollOk.parse(await silent.sim.next(m => m.t === 'enroll.ok')).tiers, ['read'], 'narrower than it asked for, never wider')
    silent.sim.close()
  })

  test('a browser is held to its own table and its own events, whatever tiers it carries', async () => {
    await start()
    const { sim } = await enroll('browser', 'browser')
    await allowNext()
    await sim.next(m => m.t === 'enroll.ok')
    assert.equal((await sim.request('work/read', {})).ok, true)
    // On a phone's table and not on a browser's: not on this device's surface, before anything is dispatched.
    for (const method of ['work/start', 'work/answer', 'nothing/at/all']) {
      const answer = await sim.request(method, { anything: true })
      assert.equal(answer.error.code, 'notOnPhoneSurface', method)
    }
    assert.deepEqual(calls, [{ method: 'work/read', kind: 'browser' }], 'nothing else reached the host')
    // No tier can be added to it: the ceiling is its kind's.
    assert.equal(await service.setTiers(sim.id, ['read', 'run', 'answer', 'screen']), true)
    assert.deepEqual(service.devices()[0]!.tiers, ['read'])
    assert.equal((await sim.request('work/start', {})).error.code, 'notOnPhoneSurface')
    // It hears its one topic, cut to what a browser is sent; a topic a phone hears is not a browser's.
    assert.equal(service.listening('work'), true)
    assert.equal(service.listening('lead'), false)
    service.publish('lead', { said: 'for phones' })
    service.publish('work', { rows: [1], usage: { spent: 3 } })
    const first = await sim.next(m => m.t === 'evt')
    assert.deepEqual([first.topic, first.data], ['work', { rows: [1] }], 'the phone’s payload never reaches it')
    // A change that is nothing to a browser is not sent to it; the next one that is, is.
    service.publish('work', { rows: [1], usage: { spent: 9 } })
    service.publish('work', { rows: [1, 2], usage: { spent: 9 } })
    const second = await sim.next(m => m.t === 'evt')
    assert.deepEqual(second.data, { rows: [1, 2] })
    assert.equal(second.seq, first.seq + 2, 'the one between changed nothing for a browser and was not sent')
    assert.equal(sim.inbox.filter(m => m.t === 'evt').length, 0, 'two events of the four published, and no more')
    sim.close()
    // On resume the events it missed are cut the same way, for the new connection.
    const back = await PhoneSim.create(sim.key)
    await back.open(service.port, sim.offer!.deskPub)
    await back.auth()
    const ok = await back.next(m => m.t === 'auth.ok')
    await back.send({ t: 'resume', epoch: ok.epoch, after: 0 })
    await back.next(m => m.t === 'resume.ok')
    const resumed = [await back.next(m => m.t === 'evt'), await back.next(m => m.t === 'evt')]
    assert.deepEqual(resumed.map(m => [m.topic, m.data]), [['work', { rows: [1] }], ['work', { rows: [1, 2] }]])
    assert.ok(!JSON.stringify(resumed).includes('usage') && !JSON.stringify(resumed).includes('for phones'))
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(back.inbox.filter(m => m.t === 'evt').length, 0, 'the lead’s event and the repeat are not replayed to it either')
    back.close()
  })

  test('a phone beside it hears and asks as it always did', async () => {
    await start()
    const { sim } = await enroll('phone')
    await allowNext()
    await sim.next(m => m.t === 'enroll.ok')
    service.publish('lead', { said: 'for phones' })
    service.publish('work', { rows: [1], usage: { spent: 3 } })
    assert.deepEqual((await sim.next(m => m.t === 'evt' && m.topic === 'lead')).data, { said: 'for phones' })
    assert.deepEqual((await sim.next(m => m.t === 'evt' && m.topic === 'work')).data, { rows: [1], usage: { spent: 3 } }, 'whole, uncut')
    assert.equal((await sim.request('work/answer', {})).ok, true)
    assert.equal(await service.setTiers(sim.id, ['read', 'screen']), true)
    assert.deepEqual(service.devices()[0]!.tiers, ['read', 'screen'], 'a phone’s tiers are the person’s to set, as before')
    sim.close()
  })

  test('a device of a kind this build does not know is not let in, and is not told it is unpaired', async () => {
    await start()
    const { sim } = await enroll('phone')
    await allowNext()
    await sim.next(m => m.t === 'enroll.ok')
    sim.close()
    await service.close()
    // A newer build wrote this device as a kind this one has no table for.
    const path = join(dir, 'phone-devices.json')
    const stored = JSON.parse(await readFile(path, 'utf8'))
    await writeFile(path, JSON.stringify({ v: 1, devices: [], revoked: {}, others: [{ ...stored.devices[0], kind: 'assistant' }] }))
    await start()
    assert.deepEqual(service.devices(), [])
    const back = await PhoneSim.create(sim.key)
    await back.open(service.port, sim.offer!.deskPub)
    await back.auth()
    const refused = await back.next(m => m.t === 'error')
    assert.equal(refused.reason, undefined, 'not "not-paired": its key is still good on the build that made it')
    assert.deepEqual(service.refusals(), [])
  })
})
