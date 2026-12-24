import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { KIND_MEDIA, Session, b64u, fromB64u, generateSigningIdentity, handshakeEnrollMessage, readU64be, startPhoneHandshake } from '@harnessdesk/crypto'
import { DeviceRegistry, EventRing, loadOrCreateDeskIdentity, MEDIA_IN_FLIGHT_FRAMES, MEDIA_PRESSURE_LIMIT, PhoneEndpoint, type EndpointTransport } from '../src/index.js'

/** A signed-in phone on a transport whose pressure and capacity the test sets. */
const signedIn = async (t: { after(fn: () => Promise<void>): void }, transport: { pressure?: number | null; capacity?: boolean; maxFrame?: number } = {}) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-media-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const identity = await loadOrCreateDeskIdentity(dir), registry = await DeviceRegistry.open(join(dir, 'devices.json'))
  const frames: Uint8Array<ArrayBuffer>[] = [], closes: unknown[] = []
  let confirm!: (value: readonly ['read'] | null) => void, waiting = false
  const state = { pressure: transport.pressure === undefined ? 0 : transport.pressure, capacity: transport.capacity ?? true }
  const wire: EndpointTransport = {
    send: frame => { if (!state.capacity) return false; frames.push(frame as Uint8Array<ArrayBuffer>) },
    close: (...args) => { closes.push(args) },
    ...(state.pressure === null ? {} : { pressure: () => state.pressure ?? 0 }),
    ...(transport.maxFrame === undefined ? {} : { maxFrameBytes: () => transport.maxFrame! }),
  }
  const endpoint = new PhoneEndpoint({ identity, registry, ring: new EventRing(), now: Date.now,
    policy: { methods: { read: 'read' }, topics: {}, defaultTiers: ['read'] },
    call: async () => null,
    confirm: async () => { waiting = true; return new Promise(resolve => { confirm = resolve }) },
  }, wire)
  t.after(async () => { endpoint.dispose(); confirm?.(null) })
  const phone = await generateSigningIdentity()
  const handshake = await startPhoneHandshake(fromB64u(identity.pub))
  await endpoint.receive(handshake.hello)
  const session: Session = await handshake.finish(frames.shift()! as Uint8Array<ArrayBuffer>)
  const offer = registry.issueOffer(1000, Date.now())
  const enrolling = endpoint.receive(await session.sealJson({ t: 'enroll', secret: b64u(offer.secret), devicePub: b64u(phone.pub), name: 'Jane\'s iPhone', sig: b64u(await phone.sign(handshakeEnrollMessage(session.th))) }))
  for (let i = 0; !waiting && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 1))
  confirm(['read'])
  await enrolling
  await session.openJson(frames.shift()! as Uint8Array<ArrayBuffer>)
  assert.equal(endpoint.open, true)
  return { endpoint, session, frames, closes, state }
}

const unit = (n: number, size = 64) => { const body = new Uint8Array(size); body[0] = n; return body }

test('media frames reach the phone as kind 0x02, in counter order with the JSON around them', async t => {
  const s = await signedIn(t)
  assert.equal(s.endpoint.sendMedia(unit(1)), true)
  await s.endpoint.receive(await s.session.sealJson({ t: 'ping' }))
  assert.equal(s.endpoint.sendMedia(unit(2)), true)
  await s.endpoint.idle()
  assert.equal(s.frames.length, 3)
  const counters = s.frames.map(frame => Number(readU64be(frame, 1)))
  assert.deepEqual(counters, [...counters].sort((a, b) => a - b))
  const first = await s.session.open(s.frames[0]!)
  assert.deepEqual([first.kind, first.body[0]], [KIND_MEDIA, 1])
  assert.deepEqual(await s.session.openJson(s.frames[1]!), { t: 'pong' })
  const second = await s.session.open(s.frames[2]!)
  assert.deepEqual([second.kind, second.body[0]], [KIND_MEDIA, 2])
})

test('a media frame the transport is behind on is dropped, and the session stays open', async t => {
  const s = await signedIn(t, { pressure: MEDIA_PRESSURE_LIMIT })
  assert.equal(s.endpoint.sendMedia(unit(1)), false)
  await s.endpoint.idle()
  assert.deepEqual(s.frames, [])
  assert.equal(s.endpoint.open, true)
  assert.deepEqual(s.closes, [])
  // The JSON lane is untouched: the next ping is answered.
  await s.endpoint.receive(await s.session.sealJson({ t: 'ping' }))
  await s.endpoint.idle()
  assert.deepEqual(await s.session.openJson(s.frames.shift()!), { t: 'pong' })
  s.state.pressure = 0
  assert.equal(s.endpoint.sendMedia(unit(2)), true)
  await s.endpoint.idle()
  assert.equal((await s.session.open(s.frames.shift()!)).kind, KIND_MEDIA)
})

test('an oversize media frame, or a transport that carries no media, drops the frame without closing', async t => {
  const small = await signedIn(t, { maxFrame: 1024 })
  assert.equal(small.endpoint.sendMedia(unit(1, 1024)), false)
  assert.equal(small.endpoint.sendMedia(unit(2, 512)), true)
  const none = await signedIn(t, { pressure: null })
  assert.equal(none.endpoint.sendMedia(unit(1)), false)
  await small.endpoint.idle(); await none.endpoint.idle()
  assert.equal(small.frames.length, 1)
  assert.deepEqual([small.closes, none.closes], [[], []])
  assert.equal(small.endpoint.open && none.endpoint.open, true)
})

test('the media lane has its own budget: a full lane drops media while JSON replies still go out', async t => {
  const s = await signedIn(t)
  const taken = Array.from({ length: MEDIA_IN_FLIGHT_FRAMES + 4 }, (_, n) => s.endpoint.sendMedia(unit(n)))
  assert.deepEqual(taken, [...Array(MEDIA_IN_FLIGHT_FRAMES).fill(true), ...Array(4).fill(false)])
  await s.endpoint.receive(await s.session.sealJson({ t: 'ping' }))
  await s.endpoint.idle()
  const opened = []
  for (const frame of s.frames) opened.push(await s.session.open(frame))
  assert.equal(opened.filter(frame => frame.kind === KIND_MEDIA).length, MEDIA_IN_FLIGHT_FRAMES)
  assert.equal(opened.filter(frame => frame.kind !== KIND_MEDIA).length, 1)
  // Thousands of media frames, more than the JSON lane's frame budget, never close the session or crowd JSON out.
  for (let n = 0; n < 2100; n++) { s.endpoint.sendMedia(unit(n % 256, 16)); if (n % 8 === 7) await s.endpoint.idle() }
  await s.endpoint.receive(await s.session.sealJson({ t: 'ping' }))
  await s.endpoint.idle()
  assert.equal(s.endpoint.open, true)
  assert.deepEqual(s.closes, [])
})

test('no media before the phone has signed in', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-media-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const identity = await loadOrCreateDeskIdentity(dir), registry = await DeviceRegistry.open(join(dir, 'devices.json'))
  const frames: Uint8Array[] = []
  const endpoint = new PhoneEndpoint({ identity, registry, ring: new EventRing(), now: Date.now,
    policy: { methods: {}, topics: {}, defaultTiers: ['read'] }, call: async () => null, confirm: async () => null,
  }, { send: frame => { frames.push(frame) }, close: () => {}, pressure: () => 0 })
  t.after(() => endpoint.dispose())
  assert.equal(endpoint.sendMedia(unit(1)), false)
  assert.deepEqual(frames, [])
})

test('a phone that was removed is sent nothing more: what was waiting to go is dropped, and the words that it was removed come first', async t => {
  const s = await signedIn(t)
  const ping = await s.session.sealJson({ t: 'ping' })
  // Three frames are waiting their turn, and a request's answer with them, when the phone is removed.
  for (const n of [1, 2, 3]) assert.equal(s.endpoint.sendMedia(unit(n)), true)
  const asked = s.endpoint.receive(ping)
  const removed = s.endpoint.removed()
  // Nothing is taken for it from that moment either.
  assert.equal(s.endpoint.sendMedia(unit(4)), false)
  await Promise.all([asked, removed])
  await s.endpoint.idle()
  assert.equal(s.frames.length, 1, 'only the words went out')
  assert.deepEqual(await s.session.openJson(s.frames[0]!), { t: 'error', code: 4423, message: 'this phone was removed', reason: 'removed' })
  assert.equal(s.closes.length, 1)
})

test('an answer already in line when the phone is removed is dropped in its turn, and the words come next', async t => {
  const s = await signedIn(t)
  // The first answer is being sealed, and the second waits behind it.
  let release = () => {}, sealing = () => {}
  const gate = new Promise<void>(resolve => { release = resolve }), begun = new Promise<void>(resolve => { sealing = resolve })
  const asked = [await s.session.sealJson({ t: 'req', id: '1', method: 'read', params: {} }), await s.session.sealJson({ t: 'req', id: '2', method: 'read', params: {} })]
  const { seal } = Session.prototype
  t.mock.method(Session.prototype, 'seal', async function (this: Session, ...args: Parameters<typeof seal>) {
    sealing(); await gate
    return seal.apply(this, args)
  })
  await s.endpoint.receive(asked[0]!)
  await begun
  await s.endpoint.receive(asked[1]!)
  await new Promise(resolve => setTimeout(resolve, 20))
  const removed = s.endpoint.removed()
  release()
  await removed
  await s.endpoint.idle()
  const heard = []
  for (const frame of s.frames) { const said = await s.session.openJson(frame) as { t: string; id?: string }; heard.push(said.id ?? said.t) }
  assert.deepEqual(heard, ['1', 'error'], 'the one on its way, then the words')
})
