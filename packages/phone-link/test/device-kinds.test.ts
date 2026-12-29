import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { Session, b64u } from '@harnessdesk/crypto'
import { AssistantAuthOk, AssistantEnrollOk, AuthOk, CloseCode, EnrollOk, decodePairingOffer } from '@harnessdesk/contract'
import {
  DEVICE_KINDS, DeviceKindConflict, DeviceRegistry, KIND_CEILING, MAX_DEVICES, PhoneLinkService, RelayLink, tiersOnAllow,
  type AccountOffer, type Device, type PhoneTier, type DeviceKind, type DeviceSurface, type DeviceSurfaces, type PhonePolicy,
} from '../src/index.js'
import { RelaySim } from '../src/relay-sim.js'
import { PhoneSim } from '../src/sim.js'

/*
 * Device kinds: a phone, a browser that only reads, and an assistant that reads and starts work when the person
 * ticked that. The kind is fixed by the code the person made at the desk,
 * kept beside that code's secret, and written on the device when it pairs. What a device says of itself can get it
 * refused and nothing else. These tests hold the link to that at the registry, at pairing and on every call.
 */

const policy: PhonePolicy = {
  methods: { 'work/read': 'read', 'work/start': 'run', 'work/answer': 'answer', 'agent/signin': 'signIn', 'apps/open': 'screen', 'self/remove': 'read' },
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
/** An assistant's own table: it hears nothing, and what it may start is a tier the person ticks. */
const assistant: DeviceSurface = { methods: { 'work/read': 'read', 'work/start': 'run', 'self/remove': 'read' }, topics: {} }
const offerFromAccount: AccountOffer = { invite: 'i'.repeat(43), api: 'https://cloud.example.com', relay: 'wss://relay.example.com', expiresAt: Date.now() + 600_000 }

let dir = ''
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'hd-device-kinds-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const phone = (id: string, over: Partial<Device> = {}): Device => ({ id: id.repeat(22).slice(0, 22), pub: 'p', name: `Phone ${id}`, tiers: ['read', 'run'], pushKey: 'k', kid: 1, createdAt: 1, lastSeenAt: null, ...over })
const aBrowser = (id: string, over: Partial<Device> = {}): Device => phone(id, { kind: 'browser', name: `Browser ${id}`, tiers: ['read'], ...over })
/** The ids `phone` makes from one letter. */
const ID = { a: 'a'.repeat(22), b: 'b'.repeat(22), p: 'p'.repeat(22), r: 'r'.repeat(22) }
const anAssistant = (id: string, over: Partial<Device> = {}): Device => phone(id, { kind: 'assistant', name: `Assistant ${id}`, tiers: ['read'], ...over })

describe('what each kind may hold', () => {
  test('a kind is let in with what it is for, and never past its ceiling', () => {
    assert.deepEqual(DEVICE_KINDS, ['phone', 'browser', 'assistant'])
    assert.deepEqual(KIND_CEILING, { phone: ['read', 'run', 'answer', 'screen', 'signIn'], browser: ['read', 'run', 'answer'], assistant: ['read', 'run'] })
    // A phone has what was ticked and no more; the other kinds are let in to read. A browser is let in to nothing more,
    // whatever comes with the answer; what is ticked for an assistant is cut to its kind.
    assert.deepEqual(tiersOnAllow('phone', ['run']), ['run'])
    assert.deepEqual(tiersOnAllow('browser', ['run', 'answer', 'screen', 'signIn']), ['read'])
    assert.deepEqual(tiersOnAllow('assistant', []), ['read'])
    assert.deepEqual(tiersOnAllow('assistant', ['signIn', 'screen', 'answer', 'run']), ['read', 'run'])
  })
})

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
    const unknown = { id: 'u'.repeat(22), kind: 'tablet', pub: 'p', name: 'A newer build’s device', tiers: ['read', 'run'], pushKey: 'k', kid: 3, createdAt: 9, lastSeenAt: null, doors: { starts: 4 } }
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

  test('one switch is changed against what is kept, never against what a window had read', async () => {
    const registry = await DeviceRegistry.open(join(dir, 'devices.json'))
    const one = aBrowser('b')
    await registry.add(one)
    const tiers = () => registry.get(one.id)!.tiers
    // Two windows that both read "read only" each turn one on, at once.
    await Promise.all([registry.turnTier(one.id, 'run', true), registry.turnTier(one.id, 'answer', true)])
    assert.deepEqual(tiers(), ['read', 'run', 'answer'])
    // Start work is turned off while the other window still shows it on; its Answer press does not bring it back.
    await registry.turnTier(one.id, 'run', false)
    await registry.turnTier(one.id, 'answer', false)
    await registry.turnTier(one.id, 'answer', true)
    assert.deepEqual(tiers(), ['read', 'answer'])
    // A kind's ceiling holds here too, and a device that is gone has nothing to change.
    assert.deepEqual((await registry.turnTier(one.id, 'screen', true))?.tiers, ['read', 'answer'])
    assert.equal(await registry.turnTier('nobody', 'run', true), null)
  })

  test('a browser’s switches go off once it has stayed away for thirty days, and the row can say so', async () => {
    const path = join(dir, 'devices.json'), day = 24 * 60 * 60 * 1000, all: PhoneTier[] = ['read', 'run', 'answer']
    const registry = await DeviceRegistry.open(path), nobody = () => null
    const seen = { createdAt: 0, lastSeenAt: 10 * day }
    await registry.add(aBrowser('b', { ...seen, tiers: all }))
    await registry.add(aBrowser('r', seen))
    await registry.add(phone('p', { ...seen, tiers: all }))
    await registry.add(anAssistant('a', { ...seen, tiers: ['read', 'run'] }))
    const others = JSON.stringify([registry.get(ID.r), registry.get(ID.p), registry.get(ID.a)])
    assert.equal(await registry.restUnused(40 * day - 1, nobody), false)
    assert.deepEqual(registry.get(ID.b)!.tiers, all, 'the last moment of the thirtieth day')
    // One with a connection was here when it last said something on it, however long ago it signed in: it is asked as it goes.
    for (const at of [20, 30, 45]) assert.equal(await registry.restUnused(at * day, id => id === ID.b ? at * day : null), false)
    assert.deepEqual([registry.get(ID.b)!.tiers, registry.get(ID.b)!.lastSeenAt], [all, 45 * day])
    assert.equal(await registry.restUnused(75 * day, nobody), true)
    assert.deepEqual([registry.get(ID.b)!.tiers, registry.get(ID.b)!.unusedOff], [['read'], ['run', 'answer']])
    assert.equal(await registry.restUnused(75 * day, nobody), false, 'said once')
    assert.equal(JSON.stringify([registry.get(ID.r), registry.get(ID.p), registry.get(ID.a)]), others, 'a browser that only reads, a phone and an assistant are left as they are')
    // Kept through a restart, and through its coming back, until the person moves each switch.
    await registry.signedIn(ID.b, 76 * day)
    const again = await DeviceRegistry.open(path)
    assert.deepEqual([again.get(ID.b)!.tiers, again.get(ID.b)!.unusedOff, again.get(ID.b)!.lastSeenAt], [['read'], ['run', 'answer'], 76 * day])
    await again.turnTier(ID.b, 'run', true, 77 * day)
    assert.deepEqual([again.get(ID.b)!.tiers, again.get(ID.b)!.unusedOff], [['read', 'run'], ['answer']])
    await again.turnTier(ID.b, 'answer', false, 77 * day)
    assert.equal(again.get(ID.b)!.unusedOff, undefined)
  })

  test('a browser that comes back after thirty days signs in with its switches off, and one turned on while it is away has its own thirty', async () => {
    const day = 24 * 60 * 60 * 1000
    const registry = await DeviceRegistry.open(join(dir, 'devices.json'))
    await registry.add(aBrowser('b', { createdAt: 0, lastSeenAt: 0, tiers: ['read', 'run'] }))
    // The desk was off all that time: nothing looked before the browser came.
    await registry.signedIn(ID.b, 31 * day)
    assert.deepEqual([registry.get(ID.b)!.tiers, registry.get(ID.b)!.unusedOff, registry.get(ID.b)!.lastSeenAt], [['read'], ['run'], 31 * day])
    await registry.turnTier(ID.b, 'run', true, 100 * day)
    assert.equal(await registry.restUnused(101 * day, () => null), false)
    assert.deepEqual(registry.get(ID.b)!.tiers, ['read', 'run'])
    assert.equal(await registry.restUnused(130 * day, () => null), true)
    // Leaving after a long visit is not staying away.
    await registry.turnTier(ID.b, 'run', true, 131 * day)
    for (const at of [150, 175]) await registry.restUnused(at * day, () => at * day)
    await registry.left(ID.b, 200 * day, 200 * day)
    assert.deepEqual(registry.get(ID.b)!.tiers, ['read', 'run'])
  })

  test('turning one switch on brings back no other whose thirty days are over, whether or not anything had looked', async () => {
    const day = 24 * 60 * 60 * 1000
    const registry = await DeviceRegistry.open(join(dir, 'devices.json'))
    await registry.add(aBrowser('b', { createdAt: 0, lastSeenAt: 0, tiers: ['read', 'answer'] }))
    await registry.turnTier(ID.b, 'run', true, 31 * day)
    assert.deepEqual([registry.get(ID.b)!.tiers, registry.get(ID.b)!.unusedOff], [['read', 'run'], ['answer']])
  })

  test('a connection that only looks open is not being here: a computer that slept with it open counts from the last word', async () => {
    const day = 24 * 60 * 60 * 1000
    const registry = await DeviceRegistry.open(join(dir, 'devices.json'))
    await registry.add(aBrowser('b', { createdAt: 0, lastSeenAt: 0, tiers: ['read', 'run'] }))
    assert.equal(await registry.restUnused(32 * day, () => 1 * day), true)
    assert.deepEqual([registry.get(ID.b)!.tiers, registry.get(ID.b)!.lastSeenAt], [['read'], 1 * day])
    // And its end, noticed after the wake, is when it last spoke: it never moves an earlier time later, or a later one back.
    await registry.turnTier(ID.b, 'run', true, 33 * day)
    await registry.left(ID.b, 40 * day, 41 * day)
    await registry.left(ID.b, 2 * day, 41 * day)
    assert.deepEqual([registry.get(ID.b)!.lastSeenAt, registry.get(ID.b)!.tiers], [40 * day, ['read', 'run']])
    // A word that had waited in the socket all along and is read as the computer wakes makes up for nothing.
    await registry.left(ID.b, 80 * day, 80 * day)
    assert.deepEqual([registry.get(ID.b)!.lastSeenAt, registry.get(ID.b)!.tiers], [80 * day, ['read']])
  })

  test('a clock put right neither keeps a browser’s switches on for good nor takes one just turned on', async () => {
    const day = 24 * 60 * 60 * 1000, year = 365 * day
    const registry = await DeviceRegistry.open(join(dir, 'devices.json'))
    // Seen and turned on while the clock ran a year ahead: once it is right, the thirty days start over from then.
    await registry.add(aBrowser('b', { createdAt: 2 * year, lastSeenAt: 2 * year, tiers: ['read', 'run'] }))
    assert.equal(await registry.restUnused(year, () => null), false)
    assert.deepEqual([registry.get(ID.b)!.tiers, registry.get(ID.b)!.createdAt], [['read', 'run'], 2 * year], 'which pairing it is does not change')
    assert.equal(await registry.restUnused(year + 30 * day - 1, () => null), false)
    assert.equal(await registry.restUnused(year + 30 * day, () => null), true)
    // A pairing time that was only some days ahead comes true meanwhile, and adds nothing to the thirty.
    await registry.add(aBrowser('r', { createdAt: year + 20 * day, lastSeenAt: null, tiers: ['read', 'run'] }))
    assert.equal(await registry.restUnused(year, id => id === ID.b ? year : null), false)
    await registry.restUnused(year + 30 * day, () => null)
    assert.deepEqual(registry.get(ID.r)!.tiers, ['read'])
    // Turned on now, though every other time it holds is still to come.
    await registry.turnTier(ID.b, 'run', true, year + 31 * day)
    assert.equal(await registry.restUnused(year + 32 * day, () => null), false)
    assert.deepEqual(registry.get(ID.b)!.tiers, ['read', 'run'])
  })

  test('a restored file cannot widen a browser past its kind, wherever in the file it puts it', async () => {
    const path = join(dir, 'devices.json')
    const wide = aBrowser('b', { tiers: ['read', 'run', 'answer', 'screen', 'signIn'] })
    // In the second list, as this build writes it; and in the phones' list with its kind still on it, as a hand might.
    for (const stored of [{ v: 1, devices: [], revoked: {}, others: [wide] }, { v: 1, devices: [wide], revoked: {} }]) {
      await writeFile(path, JSON.stringify(stored))
      const registry = await DeviceRegistry.open(path)
      assert.deepEqual(registry.get(wide.id)?.tiers, ['read', 'run', 'answer'], 'cut to the kind’s ceiling as it is read')
      assert.equal(registry.get(wide.id)?.kind, 'browser')
      // Nor can any caller add to it afterwards.
      assert.deepEqual((await registry.setTiers(wide.id, ['read', 'answer', 'screen', 'signIn']))?.tiers, ['read', 'answer'])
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

  test('an assistant is kept beside the browsers, and a restored file cannot widen it', async () => {
    const path = join(dir, 'devices.json')
    const registry = await DeviceRegistry.open(path)
    await registry.add(phone('a'))
    await registry.add(aBrowser('b'))
    await registry.add(anAssistant('s', { tiers: ['read', 'run'] }))
    const stored = JSON.parse(await readFile(path, 'utf8'))
    assert.deepEqual(stored.devices.map((device: Device) => device.id), [phone('a').id], 'an older build reads no assistant as a phone')
    assert.deepEqual(stored.others.map((device: Device) => device.kind), ['browser', 'assistant'])
    assert.deepEqual((await DeviceRegistry.open(path)).get(anAssistant('s').id)?.tiers, ['read', 'run'], 'what the person ticked is kept')
    const wide = anAssistant('s', { tiers: ['read', 'run', 'answer', 'screen'] })
    for (const file of [{ v: 1, devices: [], revoked: {}, others: [wide] }, { v: 1, devices: [wide], revoked: {} }]) {
      await writeFile(path, JSON.stringify(file))
      const restored = await DeviceRegistry.open(path)
      assert.deepEqual([restored.get(wide.id)?.kind, restored.get(wide.id)?.tiers], ['assistant', ['read', 'run']])
      assert.deepEqual((await restored.setTiers(wide.id, ['read', 'answer', 'screen']))?.tiers, ['read'])
      // Letting one in is letting it read: without that it holds nothing, whoever asks and whatever a file says.
      assert.deepEqual((await restored.setTiers(wide.id, ['run']))?.tiers, [])
    }
    await writeFile(path, JSON.stringify({ v: 1, devices: [], revoked: {}, others: [anAssistant('s', { tiers: ['run'] })] }))
    assert.deepEqual((await DeviceRegistry.open(path)).get(wide.id)?.tiers, [])
  })

  test('a key held as one kind is not written again as another, whichever was let in first', async () => {
    const path = join(dir, 'devices.json')
    const registry = await DeviceRegistry.open(path)
    // Both at once: the second is asked inside the queue, after the first is written.
    const [first, second] = await Promise.allSettled([registry.add(phone('a')), registry.add(anAssistant('a'))])
    assert.deepEqual([first.status, second.status], ['fulfilled', 'rejected'])
    assert.ok((second as PromiseRejectedResult).reason instanceof DeviceKindConflict)
    assert.deepEqual([registry.get(phone('a').id)?.kind, registry.get(phone('a').id)?.tiers], [undefined, ['read', 'run']])
    await registry.add(anAssistant('s'))
    await assert.rejects(registry.add(phone('s')), DeviceKindConflict)
    await registry.add(anAssistant('s', { name: 'Paired again' }))
    assert.deepEqual([registry.get(anAssistant('s').id)?.kind, registry.get(anAssistant('s').id)?.name], ['assistant', 'Paired again'])
    // Removed first, it may be anything the person lets it in as.
    await registry.revoke(anAssistant('s').id, 5)
    await registry.add(phone('s'))
    assert.equal(registry.get(phone('s').id)?.kind, undefined)
    // An entry of a kind this build does not know keeps its key too.
    await writeFile(path, JSON.stringify({ v: 1, devices: [], revoked: {}, others: [{ ...phone('u'), kind: 'tablet' }] }))
    await assert.rejects((await DeviceRegistry.open(path)).add(phone('u')), DeviceKindConflict)
  })

  test('a code keeps its kind beside its secret, and a wrong claim leaves the code good for the right device', async () => {
    const registry = await DeviceRegistry.open(join(dir, 'devices.json'))
    const took = (taken: ReturnType<DeviceRegistry['redeemOffer']>) => taken === null || taken === 'wrong-kind' ? taken : taken.kind
    const forBrowser = b64u(registry.issueOffer(1000, 10, 'browser').secret)
    assert.equal(registry.redeemOffer(forBrowser, 20, 'phone'), 'wrong-kind')
    assert.equal(registry.takeOffer(forBrowser, 20, 'phone'), null)
    assert.deepEqual(registry.usedOffers, [], 'not spent by the wrong device')
    assert.equal(took(registry.redeemOffer(forBrowser, 21, 'browser')), 'browser')
    assert.equal(registry.redeemOffer(forBrowser, 22, 'browser'), null, 'spent once')
    // A device that says nothing takes the code's kind; a code made with no kind is a phone's, as before.
    assert.equal(took(registry.redeemOffer(b64u(registry.issueOffer(1000, 30, 'browser').secret), 31)), 'browser')
    assert.equal(took(registry.redeemOffer(b64u(registry.issueOffer(1000, 40).secret), 41)), 'phone')
    // On this network only a phone pairs: a browser's code shown there is turned away, unspent, whatever is claimed.
    const nearby = b64u(registry.issueOffer(1000, 42, 'browser').secret)
    assert.equal(registry.redeemOffer(nearby, 43, 'browser', { nearby: true }), 'wrong-kind')
    assert.equal(registry.redeemOffer(nearby, 43, undefined, { nearby: true }), 'wrong-kind')
    assert.equal(took(registry.redeemOffer(b64u(registry.issueOffer(1000, 44, 'phone').secret), 45, undefined, { nearby: true })), 'phone')
    // A kind never changes after pairing: a device paired as one kind cannot take a code of another, and can take its own.
    await registry.add(phone('a'))
    await registry.add(aBrowser('b'))
    const again = b64u(registry.issueOffer(1000, 46, 'browser').secret)
    assert.equal(registry.redeemOffer(again, 47, undefined, { device: phone('a').id }), 'wrong-kind', 'a paired phone is not made a browser')
    assert.equal(took(registry.redeemOffer(again, 47, undefined, { device: aBrowser('b').id })), 'browser', 'the same browser pairs again')
    const forPhone = b64u(registry.issueOffer(1000, 48, 'phone').secret)
    assert.equal(registry.redeemOffer(forPhone, 49, 'phone', { device: aBrowser('b').id }), 'wrong-kind', 'a paired browser is not made a phone')
    assert.equal(took(registry.redeemOffer(forPhone, 49, undefined, { device: phone('a').id })), 'phone')
    // One live code at a time, across kinds: either retires the other.
    const first = registry.issueOffer(1000, 50, 'phone')
    assert.equal(registry.issueOffer(1000, 51, 'browser').replaced, 1)
    assert.deepEqual(registry.replacedOffers.slice(-1), [first.id])
    assert.equal(registry.takeOffer(b64u(first.secret), 52), null)
    const second = registry.issueOffer(1000, 53, 'browser')
    assert.equal(registry.issueOffer(1000, 54, 'phone').replaced, 1)
    assert.deepEqual(registry.replacedOffers.slice(-1), [second.id])
    // An assistant's code is one of them: only an assistant takes it, and never on this network.
    const third = registry.issueOffer(1000, 55, 'assistant')
    for (const claim of ['phone', 'browser']) assert.equal(registry.redeemOffer(b64u(third.secret), 56, claim), 'wrong-kind', claim)
    assert.equal(registry.redeemOffer(b64u(third.secret), 56, 'assistant', { nearby: true }), 'wrong-kind')
    assert.equal(registry.redeemOffer(b64u(third.secret), 56, undefined, { device: aBrowser('b').id }), 'wrong-kind', 'a paired browser is not made an assistant')
    assert.equal(took(registry.redeemOffer(b64u(third.secret), 57, 'assistant')), 'assistant')
  })
})

const until = async (held: () => boolean, what: string) => {
  for (let i = 0; i < 500 && !held(); i++) await new Promise(r => setTimeout(r, 10))
  assert.ok(held(), what)
}

describe('a browser or an assistant on the link', () => {
  const DESK = 'desk-'.padEnd(22, 'x')
  let service: PhoneLinkService
  let relay: RelaySim | null = null
  let link: RelayLink | null = null
  const calls: { method: string; kind: string }[] = []
  /** Runs while a call is being answered, before its answer leaves. */
  let during: ((method: string) => Promise<unknown>) | null = null
  /** What the desk has written down of a request it is about to refuse, and what it was asked about. */
  let earlier: (() => Promise<{ readonly answer: unknown } | null>) | null = null
  const looked: unknown[] = []
  /** The desk, and the account's relay beside it: a browser's and an assistant's one way in, and a way in for a phone too. */
  const start = async (confirmTimeoutMs = 400, surfaces: DeviceSurfaces = { browser, assistant }) => {
    service = await PhoneLinkService.start({
      dir, policy, surfaces, host: '127.0.0.1', includeLoopback: true, name: 'Test desk', confirmTimeoutMs,
      call: async (method, _params, device) => { calls.push({ method, kind: device.kind ?? 'phone' }); await during?.(method); return { echoed: method } },
      earlier: async (method, params, device) => { looked.push([method, params, device.id]); return await earlier?.() ?? null },
    })
    link?.stop()
    await relay?.close()
    const room = relay = await RelaySim.start(DESK)
    const running = link = new RelayLink({
      credentials: async () => ({ url: room.url, deskId: DESK, token: 'desk-token', prove: async challenge => `proof-of-${challenge.slice(0, 4)}` }),
      attach: (conn, dev, transport) => service.attachRelay(conn, dev, transport), onState: () => {}, random: () => 0, heartbeatMs: 40,
    })
    running.start()
    for (let i = 0; i < 1000 && running.state !== 'connected'; i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(running.state, 'connected')
    return service
  }
  afterEach(async () => { calls.length = 0; during = null; earlier = null; looked.length = 0; link?.stop(); link = null; await service?.close(); await relay?.close(); relay = null })

  /** Connects on this network, or through the account's relay as the device the account linked. */
  const connect = async (sim: PhoneSim, deskPub: string, way: 'nearby' | 'account') => {
    if (way === 'nearby') await sim.open(service.port, deskPub)
    else await sim.connect(`${relay!.url}/v1/phone/${DESK}`, deskPub, { authorization: `Bearer ${await relay!.ticketFor(sim)}` })
  }
  /** A device with a code of `kind`, claiming `claim` (or nothing), connected and enrolling: a phone's code on this network, any other through the relay, unless `way` says otherwise. */
  const enroll = async (kind: DeviceKind, claim?: string, name = `Jane’s ${kind}`, way: 'nearby' | 'account' = kind === 'phone' ? 'nearby' : 'account') => {
    const code = service.createPairingCode(600, kind === 'phone' ? undefined : offerFromAccount, kind)
    const sim = await PhoneSim.fromCode(code.url)
    await connect(sim, sim.offer!.deskPub, way)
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
    await connect(back, again.sim.offer!.deskPub, 'account')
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
    for (const [kind, claim] of [['browser', 'phone'], ['phone', 'browser'], ['assistant', 'phone'], ['assistant', 'browser'], ['browser', 'assistant'], ['phone', 'assistant']] as const) {
      const wrong = await enroll(kind, claim, 'The wrong device')
      const refused = await wrong.sim.next(m => m.t === 'error')
      assert.equal(refused.reason, 'code-rejected', `${claim} on a ${kind}’s code`)
      assert.deepEqual(service.pending(), [], 'the person is not asked')
      assert.deepEqual(service.refusals(), [], 'and nothing is recorded for Settings')
      assert.deepEqual(service.usedCodes(), service.usedCodes().filter(id => id !== wrong.code.id), 'the code is not spent')
      // The same code, now with the right device.
      const right = await PhoneSim.fromCode(wrong.code.url)
      await connect(right, right.offer!.deskPub, kind === 'phone' ? 'nearby' : 'account')
      await right.enroll(right.offer!.enroll, 'The right device', kind)
      assert.equal((await allowNext()).kind, kind)
      assert.equal((await right.next(m => m.t === 'enroll.ok')).kind, kind)
      right.close()
    }
    // A device that claims nothing gets the code's kind: an app from before kinds, pointed at a browser's code, is a browser.
    const silent = await enroll('browser', undefined, 'An older app')
    assert.equal((await allowNext()).kind, 'browser')
    assert.deepEqual(EnrollOk.parse(await silent.sim.next(m => m.t === 'enroll.ok')).tiers, ['read'], 'narrower than it asked for, never wider')
    silent.sim.close()
  })

  test('a browser let in under older words keeps the older table until the person agrees again', async () => {
    const wider: DeviceSurface = {
      methods: { ...browser.methods, 'work/start': 'run' }, topics: { work: 'read', lead: 'read' }, agreement: 2, signals: new Set(['lead']),
      event: (topic, data, device) => topic === 'lead' ? { moved: true } : { rows: (data as { rows: unknown }).rows, may: device.tiers.includes('run') },
    }
    await start(400, { browser: held => (held.agreed ?? 1) >= 2 ? wider : { ...browser, agreement: 2 }, assistant })
    const { sim } = await enroll('browser', 'browser')
    await allowNext()
    await sim.next(m => m.t === 'enroll.ok')
    assert.equal(service.devices()[0]!.agreed, 2, 'one let in now is let in under the words of now')
    await service.setTiers(sim.id, ['read', 'run'])
    assert.equal((await sim.request('work/start', {})).ok, true)
    // The same word twice on a topic that only says something moved is two pieces of news; a state said twice is one.
    service.publish('lead', {}); service.publish('lead', {}); service.publish('work', { rows: [1] }); service.publish('work', { rows: [1] })
    const said = [await sim.next(m => m.t === 'evt'), await sim.next(m => m.t === 'evt'), await sim.next(m => m.t === 'evt')]
    assert.deepEqual(said.map(m => [m.topic, m.data]), [['lead', { moved: true }], ['lead', { moved: true }], ['work', { rows: [1], may: true }]])
    // What the device may do is read as it is when the event is cut, so a permission taken back is said.
    await service.setTiers(sim.id, ['read'])
    service.publish('work', { rows: [1] })
    assert.deepEqual((await sim.next(m => m.t === 'evt')).data, { rows: [1], may: false })
    // The same browser as a file from before those words has it: held to the older table, whatever tiers it carries.
    await service.registry.add({ ...service.devices()[0]!, tiers: ['read', 'run', 'answer'], agreed: 1 })
    assert.equal((await sim.request('work/start', {})).error.code, 'notOnPhoneSurface')
    assert.equal(service.listening('lead'), false)
    // Agreeing at the desk gives reading and nothing else: what it carried from before was never asked for in these words.
    assert.equal(await service.agree(sim.id), true)
    assert.deepEqual([service.devices()[0]!.agreed, service.devices()[0]!.tiers], [2, ['read']])
    assert.equal((await sim.request('work/start', {})).error.code, 'tierNotGranted')
    assert.equal(await service.turnTier(sim.id, 'run', true), true)
    assert.equal((await sim.request('work/start', {})).ok, true)
    // Said again, by a window that had not heard, it takes nothing away.
    assert.equal(await service.agree(sim.id), true)
    assert.deepEqual(service.devices()[0]!.tiers, ['read', 'run'])
    assert.equal(await service.agree('nobody'), false)
    sim.close()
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
    // What the person turns on for it stops at its kind's ceiling, and opens nothing its table does not name.
    assert.equal(await service.setTiers(sim.id, ['read', 'run', 'answer', 'screen']), true)
    assert.deepEqual(service.devices()[0]!.tiers, ['read', 'run', 'answer'])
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
    await connect(back, sim.offer!.deskPub, 'account')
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

  test('an assistant reads by default, starts work when that was ticked, and holds nothing else whatever is asked for it', async () => {
    await start()
    const { sim, code } = await enroll('assistant', 'assistant')
    assert.deepEqual([code.offer.kind, code.offer.lan, code.offer.invite], ['assistant', undefined, offerFromAccount.invite])
    // Allowed with no tick: the person's defaults are a phone's, so it only reads.
    assert.equal((await allowNext()).kind, 'assistant', 'the page is told the kind from the desk’s own record of the code')
    // Its kind and what it may do, and nothing else: no push key, no platform, no count of the desk's events.
    assert.deepEqual(AssistantEnrollOk.parse(await sim.next(m => m.t === 'enroll.ok')), { t: 'enroll.ok', deviceId: sim.id, kind: 'assistant', tiers: ['read'] })
    assert.equal((await sim.request('work/read', {})).ok, true)
    assert.equal((await sim.request('work/start', {})).error.code, 'tierNotGranted')
    // Never on its table, whatever tiers it is given.
    assert.equal(await service.setTiers(sim.id, ['read', 'run', 'answer', 'screen']), true)
    assert.deepEqual(service.devices()[0]!.tiers, ['read', 'run'])
    assert.equal((await sim.request('work/answer', {})).error.code, 'notOnPhoneSurface')
    assert.equal((await sim.request('work/start', {})).ok, true, 'and Start work, once ticked, works')
    // It hears nothing: no topic is an assistant's.
    assert.deepEqual([service.listening('work'), service.listening('lead')], [false, false])
    service.publish('work', { rows: [1] })
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(sim.inbox.filter(m => m.t === 'evt').length, 0)
    sim.close()
    const back = await PhoneSim.create(sim.key)
    await connect(back, sim.offer!.deskPub, 'account')
    await back.auth()
    assert.deepEqual(AssistantAuthOk.parse(await back.next(m => m.t === 'auth.ok')), { t: 'auth.ok', kind: 'assistant', tiers: ['read', 'run'] })
    // Nor is it told by asking what it missed: a device that hears nothing has nothing to resume.
    await back.send({ t: 'resume', epoch: service.ring.epoch, after: 0 })
    await until(() => back.closed !== null, 'the connection ends')
    assert.deepEqual(back.inbox.filter(m => m.t !== 'auth.ok'), [])
    // Ticked on the page itself, and more than it may hold asked for beside it.
    const ticked = await enroll('assistant')
    await allowNext(['run', 'answer', 'screen'])
    assert.deepEqual((await ticked.sim.next(m => m.t === 'enroll.ok')).tiers, ['read', 'run'])
    ticked.sim.close()
    // It has no other way in: no code without the account's invite, and no sign-in on this network.
    assert.throws(() => service.createPairingCode(600, undefined, 'assistant'), /invite/)
    const local = await PhoneSim.create(ticked.sim.key)
    await connect(local, ticked.sim.offer!.deskPub, 'nearby')
    await local.auth()
    assert.equal((await local.next(m => m.t === 'error')).reason, undefined)
    assert.deepEqual(service.refusals(), [])
  })

  test('a removed browser is told so and is sent nothing after, as a phone is', async () => {
    await start()
    const { sim } = await enroll('browser', 'browser')
    await allowNext()
    await sim.next(m => m.t === 'enroll.ok')
    service.publish('work', { rows: [1] })
    assert.deepEqual((await sim.next(m => m.t === 'evt')).data, { rows: [1] })
    // The removal is written down first, and until it is the device is still paired: what is published in that moment
    // may still go. From the words that it was removed on, nothing of the work follows.
    const removed = service.revoke(sim.id)
    service.publish('work', { rows: [1, 2] })
    assert.ok(await removed)
    service.publish('work', { rows: [1, 2, 3] })
    assert.equal((await sim.closedWith()).code, 4423)
    await new Promise(resolve => setTimeout(resolve, 50))
    const heard = sim.inbox.map(m => m.t === 'evt' ? JSON.stringify(m.data.rows) : m.t)
    assert.deepEqual(heard.filter(one => one === 'error'), ['error'], 'told once')
    assert.deepEqual(heard.slice(heard.indexOf('error') + 1), [], 'nothing after the words')
    assert.ok(!heard.includes('[1,2,3]'), 'and nothing published after the removal')
    assert.deepEqual(sim.inbox.find(m => m.t === 'error'), { t: 'error', code: 4423, message: 'this device was removed', reason: 'removed' })
    assert.deepEqual(service.devices(), [])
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

  test('a browser comes in through the account’s relay and no other way: on this network it neither pairs nor signs in', async () => {
    await start()
    // Its link shown on this network: turned away as a code that is not for this device, here. Nobody is asked,
    // nothing is recorded, and the link is not spent.
    const near = await enroll('browser', 'browser', 'Jane’s browser', 'nearby')
    assert.equal((await near.sim.next(m => m.t === 'error')).reason, 'code-rejected')
    assert.deepEqual([service.pending(), service.refusals(), service.devices()], [[], [], []])
    assert.ok(!service.usedCodes().includes(near.code.id), 'the link is still good')
    // The same link through the relay pairs it.
    const away = await PhoneSim.fromCode(near.code.url)
    await connect(away, away.offer!.deskPub, 'account')
    await away.enroll(away.offer!.enroll, 'Jane’s browser', 'browser')
    await allowNext()
    await away.next(m => m.t === 'enroll.ok')
    assert.equal(service.routeOf(away.id), 'account')
    away.close()
    // Paired, with a good key, it still does not sign in on this network, and is not told it is unpaired: the key
    // is good the way it is meant to come in.
    const local = await PhoneSim.create(away.key)
    await connect(local, away.offer!.deskPub, 'nearby')
    await local.auth()
    const refused = await local.next(m => m.t === 'error')
    assert.equal(refused.reason, undefined)
    assert.deepEqual(service.refusals(), [], 'nothing for Settings to say')
    const back = await PhoneSim.create(away.key)
    await connect(back, away.offer!.deskPub, 'account')
    await back.auth()
    assert.equal(AuthOk.parse(await back.next(m => m.t === 'auth.ok')).kind, 'browser')
    back.close()
    // A phone is at home on both: nothing about it changed.
    const phoneAway = await enroll('phone', undefined, 'Jane’s phone', 'account')
    await allowNext()
    assert.equal(EnrollOk.parse(await phoneAway.sim.next(m => m.t === 'enroll.ok')).kind, 'phone')
    phoneAway.sim.close()
    const phoneHome = await PhoneSim.create(phoneAway.sim.key)
    await connect(phoneHome, phoneAway.sim.offer!.deskPub, 'nearby')
    await phoneHome.auth()
    assert.equal(AuthOk.parse(await phoneHome.next(m => m.t === 'auth.ok')).kind, 'phone')
    phoneHome.close()
  })

  test('a kind never changes after pairing: the same key shown a code of another kind is refused, and keeps what it had', async () => {
    await start()
    // A paired phone, from an app that says nothing of its kind, is given a browser's link.
    const first = await enroll('phone')
    await allowNext()
    await first.sim.next(m => m.t === 'enroll.ok')
    first.sim.close()
    const held = service.devices()[0]!
    const link = service.createPairingCode(600, offerFromAccount, 'browser')
    const asBrowser = await PhoneSim.create(first.sim.key)
    await connect(asBrowser, first.sim.offer!.deskPub, 'account')
    await asBrowser.enroll(decodePairingOffer(link.url).enroll, 'Jane’s phone')
    assert.equal((await asBrowser.next(m => m.t === 'error')).reason, 'code-rejected')
    assert.deepEqual(service.pending(), [], 'the person is not asked to turn a phone into a browser')
    // (When it was last seen moves as it leaves; everything it is stays.)
    const kept = (device: Device) => ({ ...device, lastSeenAt: null })
    assert.deepEqual(service.devices().map(kept), [kept(held)], 'the phone is the phone it was, with its tiers')
    assert.ok(!service.usedCodes().includes(link.id), 'and the link still pairs a browser')
    // A browser pairs with that link, and its key is then shown a phone's code.
    const page = await PhoneSim.fromCode(link.url)
    await connect(page, page.offer!.deskPub, 'account')
    await page.enroll(page.offer!.enroll, 'Jane’s browser', 'browser')
    await allowNext()
    await page.next(m => m.t === 'enroll.ok')
    page.close()
    const code = service.createPairingCode(600)
    for (const way of ['nearby', 'account'] as const) {
      const asPhone = await PhoneSim.create(page.key)
      await connect(asPhone, page.offer!.deskPub, way)
      await asPhone.enroll(decodePairingOffer(code.url).enroll, 'Jane’s browser')
      assert.equal((await asPhone.next(m => m.t === 'error')).reason, 'code-rejected', way)
    }
    assert.deepEqual(service.devices().map(device => [device.kind ?? 'phone', device.tiers]), [['phone', held.tiers], ['browser', ['read']]])
    assert.ok(!service.usedCodes().includes(code.id))
    // Paired again as what it already is, a device is taken as before.
    const same = await PhoneSim.create(first.sim.key)
    await connect(same, first.sim.offer!.deskPub, 'nearby')
    await same.enroll(decodePairingOffer(code.url).enroll, 'Jane’s phone')
    assert.equal((await allowNext()).kind, 'phone')
    await same.next(m => m.t === 'enroll.ok')
    same.close()
  })

  test('one key with two requests waiting is let in as whichever kind was allowed first, and as that alone', async () => {
    await start()
    for (const first of ['phone', 'assistant'] as const) {
      const second = first === 'phone' ? 'assistant' : 'phone'
      const key = (await PhoneSim.create()).key
      const waiting: Record<string, { sim: PhoneSim; id: string }> = {}
      for (const kind of ['phone', 'assistant'] as const) {
        const code = service.createPairingCode(600, kind === 'phone' ? undefined : offerFromAccount, kind)
        const offer = decodePairingOffer(code.url)
        const sim = await PhoneSim.create(key)
        await connect(sim, offer.deskPub, kind === 'phone' ? 'nearby' : 'account')
        await sim.enroll(offer.enroll, `As ${kind}`, kind)
        await until(() => service.pending().some(one => one.name === `As ${kind}`), `${kind} waits`)
        waiting[kind] = { sim, id: service.pending().find(one => one.name === `As ${kind}`)!.id }
      }
      assert.equal(service.pending().length, 2, 'neither was paired when it asked, so both ask')
      assert.ok(service.allow(waiting[first]!.id, ['read', 'run']))
      assert.ok(service.allow(waiting[second]!.id, ['read', 'run', 'answer']))
      await waiting[first]!.sim.next(m => m.t === 'enroll.ok')
      assert.equal((await waiting[second]!.sim.next(m => m.t === 'error')).reason, 'code-rejected')
      assert.deepEqual(service.devices().map(one => [one.id, one.kind ?? 'phone', one.tiers, one.name]), [[waiting[first]!.sim.id, first, ['read', 'run'], `As ${first}`]])
      waiting[first]!.sim.close(); waiting[second]!.sim.close()
      await service.revoke(waiting[first]!.sim.id)
    }
  })

  test('one that leaves before it is answered cannot be let in: a phone may come back to its question, any other kind is not left waiting', async () => {
    // Long enough that only its leaving ends the wait.
    await start(60_000)
    for (const kind of ['assistant', 'phone'] as const) {
      const { sim } = await enroll(kind, kind)
      await until(() => service.pending().length === 1, 'it waits')
      const [asked] = service.pending()
      // `code` names the pairing code it showed, as `usedCodes()` does; it is not the code's secret.
      assert.equal(asked!.code, service.usedCodes().at(-1))
      assert.deepEqual(Object.keys(asked!).filter(name => !['id', 'name', 'devicePub', 'deviceId', 'kind', 'code', 'requestedAt'].includes(name)), [])
      sim.close()
      if (kind === 'phone') await until(() => service.pending()[0]?.left === 'away', 'its request waits for it')
      else await until(() => service.pending().length === 0, 'its request goes with it')
      assert.equal(service.allow(asked!.id, ['read', 'run']), false)
      assert.deepEqual(service.devices(), [])
    }
  })

  test('an answer under way goes to no device that may not have it by then', async () => {
    await start()
    const { sim } = await enroll('assistant', 'assistant')
    await allowNext(['run'])
    await sim.next(m => m.t === 'enroll.ok')
    // Start work is taken back while its start runs: what it started is done, and it is told which.
    during = () => service.setTiers(sim.id, ['read'])
    assert.deepEqual((await sim.request('work/start', {})).result, { echoed: 'work/start' })
    // Read is taken back while it reads: it may do nothing then, so it hears neither the answer nor why a call failed.
    during = () => service.setTiers(sim.id, [])
    const withheld = await sim.request('work/read', {})
    assert.deepEqual([withheld.ok, withheld.error.code, 'result' in withheld], [false, 'tierNotGranted', false])
    await service.setTiers(sim.id, ['read', 'run'])
    during = async () => { await service.setTiers(sim.id, []); throw new Error('/Users/jane/acme-app was not there') }
    assert.deepEqual((await sim.request('work/start', {})).error, withheld.error)
    sim.close()
    // A phone is held to its own reading the same way.
    const phoneToo = await enroll('phone')
    await allowNext()
    await phoneToo.sim.next(m => m.t === 'enroll.ok')
    during = () => service.setTiers(phoneToo.sim.id, ['run'])
    assert.equal((await phoneToo.sim.request('work/read', {})).error.code, 'tierNotGranted')
    // And to signing agents in and to the screen: the page and the code of a sign-in, and the names of the windows that
    // are open, are for one that still may.
    for (const [tier, method] of [['signIn', 'agent/signin'], ['screen', 'apps/open']] as const) {
      await service.setTiers(phoneToo.sim.id, ['read', tier])
      during = async () => {}
      assert.equal((await phoneToo.sim.request(method, {})).ok, true, method)
      during = () => service.setTiers(phoneToo.sim.id, ['read'])
      assert.equal((await phoneToo.sim.request(method, {})).error.code, 'tierNotGranted', method)
    }
    phoneToo.sim.close()
  })

  test('an answer that waits behind another to be sent is held back too, and each is told in words of its own', async t => {
    await start()
    for (const [kind, called, change, code] of [
      ['assistant', 'This device was not allowed to do that.', () => service.setTiers(service.devices()[0]!.id, ['run']), 'tierNotGranted'],
      ['assistant', 'This device was removed.', () => service.registry.revoke(service.devices()[0]!.id, Date.now()), 'revoked'],
      ['phone', 'This phone was not allowed to do that.', () => service.setTiers(service.devices()[0]!.id, ['run']), 'tierNotGranted'],
    ] as const) {
      const { sim } = await enroll(kind)
      await allowNext(['read', 'run'])
      await sim.next(m => m.t === 'enroll.ok')
      // The first answer is being sealed when the person takes Read back; the second is made and waits its turn.
      let asked = 0, sealing = () => {}, release = () => {}
      const sealed = new Promise<void>(resolve => { sealing = resolve }), gate = new Promise<void>(resolve => { release = resolve })
      const both = new Promise<void>(resolve => { during = async () => { if (++asked === 2) resolve(); await both } })
      const { seal } = Session.prototype
      const first = sim.request('work/read', { n: 1 }), second = sim.request('work/read', { n: 2 })
      const held = t.mock.method(Session.prototype, 'seal', async function (this: Session, ...args: Parameters<typeof seal>) {
        if (asked === 2) { sealing(); await gate }
        return seal.apply(this, args)
      })
      await sealed
      await new Promise(resolve => setTimeout(resolve, 20))
      await change()
      release()
      assert.equal((await first).ok, true, 'on its way already')
      assert.deepEqual((await second).error, { code, message: called })
      held.mock.restore()
      sim.close()
      await service.revoke(sim.id)
    }
  })

  test('a call refused for want of Start work says what the same request came to before, where the desk knows, and is not made', async () => {
    const starts: DeviceSurface = { ...browser, methods: { ...browser.methods, 'work/start': 'run', 'work/answer': 'answer' } }
    await start(400, { browser: starts, assistant })
    const { sim } = await enroll('browser')
    await allowNext()
    await sim.next(m => m.t === 'enroll.ok')
    const refused = { code: 'tierNotGranted', message: 'This device was not allowed to do that.' }
    // The desk holds nothing of it, or cannot look: the refusal is the one there always was.
    assert.deepEqual((await sim.request('work/start', { key: 'k-1' })).error, refused)
    assert.deepEqual(looked, [['work/start', { key: 'k-1' }, sim.id]], 'asked for the device the link proved')
    earlier = async () => { throw new Error('/Users/jane/acme-app could not be read') }
    assert.deepEqual((await sim.request('work/start', { key: 'k-1' })).error, refused)
    earlier = async () => ({ answer: { queued: true } })
    assert.deepEqual((await sim.request('work/start', { key: 'k-1' })).result, { queued: true })
    // Taken back while the desk looked: the answer goes to none that may not read, and to none that was removed.
    earlier = async () => { await service.setTiers(sim.id, []); return { answer: { queued: true } } }
    assert.deepEqual((await sim.request('work/start', { key: 'k-1' })).error, refused)
    await service.setTiers(sim.id, ['read'])
    // Only that: not a call at another tier, one that is not on its table, or one it may make.
    looked.length = 0
    earlier = async () => ({ answer: { queued: true } })
    assert.deepEqual((await sim.request('work/answer', { key: 'k-1' })).error, refused)
    assert.equal((await sim.request('apps/open', { key: 'k-1' })).error.code, 'notOnPhoneSurface')
    assert.deepEqual(calls, [], 'no call was made')
    await service.turnTier(sim.id, 'run', true)
    assert.deepEqual((await sim.request('work/start', { key: 'k-1' })).result, { echoed: 'work/start' })
    await service.turnTier(sim.id, 'run', false)
    assert.deepEqual(looked, [])
    earlier = async () => { await service.registry.revoke(sim.id, Date.now()); return { answer: { queued: true } } }
    assert.deepEqual((await sim.request('work/start', { key: 'k-1' })).error, { code: 'revoked', message: 'This device was removed.' })
    sim.close()
    // A phone's tiers stand each on its own, and one that may not read is not told either.
    const phoneToo = await enroll('phone')
    await allowNext(['answer', 'screen', 'signIn'])
    await phoneToo.sim.next(m => m.t === 'enroll.ok')
    looked.length = 0
    earlier = async () => ({ answer: { queued: true } })
    assert.deepEqual((await phoneToo.sim.request('work/start', { key: 'k-1' })).error, { code: 'tierNotGranted', message: 'This phone was not allowed to do that.' })
    assert.equal((await phoneToo.sim.request('work/read', { key: 'k-1' })).error.code, 'tierNotGranted')
    assert.deepEqual(looked, [])
    await service.setTiers(phoneToo.sim.id, ['read'])
    assert.deepEqual((await phoneToo.sim.request('work/start', { key: 'k-1' })).result, { queued: true })
    for (const method of ['agent/signin', 'apps/open', 'work/answer']) assert.equal((await phoneToo.sim.request(method, { code: 'pasted' })).error.code, 'tierNotGranted', method)
    assert.deepEqual(looked, [['work/start', { key: 'k-1' }, phoneToo.sim.id]], 'nothing pasted into another call is handed on')
    phoneToo.sim.close()
  })

  test('a refusal with nothing to tell keeps its words, also for a device that is removed before it leaves', async t => {
    await start()
    const refused = { code: 'tierNotGranted', message: 'This phone was not allowed to do that.' }
    // Looked for and not found, with the removal while the desk looked.
    const { sim } = await enroll('phone')
    await allowNext(['read'])
    await sim.next(m => m.t === 'enroll.ok')
    earlier = async () => { await service.registry.revoke(sim.id, Date.now()); return null }
    assert.deepEqual((await sim.request('work/start', { key: 'k-1' })).error, refused)
    assert.equal(looked.length, 1)
    sim.close()
    // Not looked for at all: the refusal waits behind an answer that is being sealed when the device is removed.
    const second = await enroll('phone', undefined, 'Another phone')
    await allowNext(['read'])
    await second.sim.next(m => m.t === 'enroll.ok')
    let answering = false, gated = false, sealing = () => {}, release = () => {}
    const sealed = new Promise<void>(resolve => { sealing = resolve }), gate = new Promise<void>(resolve => { release = resolve })
    during = async () => { answering = true }
    const { seal } = Session.prototype
    const held = t.mock.method(Session.prototype, 'seal', async function (this: Session, ...args: Parameters<typeof seal>) {
      if (answering && !gated) { gated = true; sealing(); await gate }
      return seal.apply(this, args)
    })
    const read = second.sim.request('work/read', {})
    await sealed
    const waits = second.sim.request('apps/open', {})
    await new Promise(resolve => setTimeout(resolve, 30))
    await service.registry.revoke(second.sim.id, Date.now())
    release()
    assert.equal((await read).ok, true)
    assert.deepEqual((await waits).error, refused)
    assert.equal(looked.length, 1)
    held.mock.restore()
    second.sim.close()
  })

  test('an event that waits behind an answer goes to no device that may not hear it by then', async t => {
    await start()
    const { sim } = await enroll('phone')
    await allowNext(['read', 'run'])
    await sim.next(m => m.t === 'enroll.ok')
    let answering = false, sealing = () => {}, release = () => {}
    const sealed = new Promise<void>(resolve => { sealing = resolve }), gate = new Promise<void>(resolve => { release = resolve })
    during = async () => { answering = true }
    const { seal } = Session.prototype
    const held = t.mock.method(Session.prototype, 'seal', async function (this: Session, ...args: Parameters<typeof seal>) {
      // The phone's own request is sealed too, before there is an answer to it.
      if (answering) { sealing(); await gate }
      return seal.apply(this, args)
    })
    const answer = sim.request('work/start', {})
    await sealed
    service.publish('work', { rows: ['said while it could read'] })
    await service.setTiers(sim.id, ['run'])
    release()
    assert.equal((await answer).ok, true)
    held.mock.restore()
    assert.equal((await sim.request('work/start', {})).ok, true)
    assert.deepEqual(sim.inbox.filter(m => m.t === 'evt' && m.topic === 'work'), [])
    // Read again, it hears the same thing: nothing was said that it did not hear.
    await service.setTiers(sim.id, ['read', 'run'])
    service.publish('work', { rows: ['said while it could read'] })
    assert.deepEqual((await sim.next(m => m.t === 'evt' && m.topic === 'work')).data, { rows: ['said while it could read'] })
    sim.close()
  })

  test('one that is removed is told so in words that fit it, and again when it comes back', async () => {
    await start()
    for (const [kind, said] of [['assistant', 'this device was removed'], ['browser', 'this device was removed'], ['phone', 'this phone was removed']] as const) {
      const { sim } = await enroll(kind)
      await allowNext()
      await sim.next(m => m.t === 'enroll.ok')
      await service.revoke(sim.id)
      assert.deepEqual(await sim.closedWith(), { code: CloseCode.REVOKED, reason: said })
      const back = await PhoneSim.create(sim.key)
      await connect(back, sim.offer!.deskPub, kind === 'phone' ? 'nearby' : 'account')
      await back.auth()
      assert.deepEqual(await back.closedWith(), { code: CloseCode.REVOKED, reason: 'this device was removed' }, kind)
    }
  })

  test('one that is removed while it is signing in is told so, and is not let in', async t => {
    await start()
    for (const kind of ['phone', 'assistant'] as const) {
      const { sim } = await enroll(kind)
      await allowNext()
      await sim.next(m => m.t === 'enroll.ok')
      sim.close()
      const { signedIn } = DeviceRegistry.prototype
      let release = () => {}, asked = () => {}
      const gate = new Promise<void>(resolve => { release = resolve }), signing = new Promise<void>(resolve => { asked = resolve })
      const held = t.mock.method(DeviceRegistry.prototype, 'signedIn', async function (this: DeviceRegistry, ...args: Parameters<typeof signedIn>) { asked(); await gate; return signedIn.apply(this, args) })
      const back = await PhoneSim.create(sim.key)
      await connect(back, sim.offer!.deskPub, kind === 'phone' ? 'nearby' : 'account')
      await back.auth()
      await signing
      await service.revoke(sim.id)
      release()
      assert.deepEqual(await back.closedWith(), { code: CloseCode.REVOKED, reason: 'this device was removed' }, kind)
      assert.deepEqual(back.inbox.filter(m => m.t !== 'ready'), [{ t: 'error', code: CloseCode.REVOKED, message: 'this device was removed', reason: 'removed' }], kind)
      held.mock.restore()
    }
  })

  test('one that is let in again while it is signing in comes in as what the desk holds now', async t => {
    await start()
    const { signedIn } = DeviceRegistry.prototype
    /** A phone signing in on this network, let in again as `change` says before its sign-in is through. */
    const letInAgain = async (change: (held: Device) => Device, remove: boolean) => {
      const { sim } = await enroll('phone')
      await allowNext()
      await sim.next(m => m.t === 'enroll.ok')
      sim.close()
      let release = () => {}, asked = () => {}
      const gate = new Promise<void>(resolve => { release = resolve }), signing = new Promise<void>(resolve => { asked = resolve })
      const held = t.mock.method(DeviceRegistry.prototype, 'signedIn', async function (this: DeviceRegistry, ...args: Parameters<typeof signedIn>) { asked(); await gate; return signedIn.apply(this, args) })
      const back = await PhoneSim.create(sim.key)
      await connect(back, sim.offer!.deskPub, 'nearby')
      await back.auth()
      await signing
      const before = service.registry.get(sim.id)!
      if (remove) await service.registry.revoke(sim.id, Date.now())
      await service.registry.add(change(before))
      release()
      held.mock.restore()
      return back
    }
    // The key its notifications are sealed with from now on, not the one it was let in with before.
    const phone = await letInAgain(held => ({ ...held, createdAt: held.createdAt + 1, pushKey: b64u(new Uint8Array(32).fill(7)), kid: 2 }), false)
    const ok = await phone.next(m => m.t === 'auth.ok')
    assert.deepEqual([ok.pushKey, ok.kid], [b64u(new Uint8Array(32).fill(7)), 2])
    phone.close()
    // Another kind now, which has no way in from this network.
    const other = await letInAgain(held => ({ ...held, kind: 'assistant', tiers: ['read'], createdAt: held.createdAt + 1 }), true)
    assert.deepEqual(await other.closedWith(), { code: CloseCode.UNAUTHORIZED, reason: 'this device comes in through the account only' })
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
    await writeFile(path, JSON.stringify({ v: 1, devices: [], revoked: {}, others: [{ ...stored.devices[0], kind: 'tablet' }] }))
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
