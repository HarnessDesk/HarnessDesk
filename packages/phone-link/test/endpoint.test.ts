import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { b64u, fromB64u, generateSigningIdentity, handshakeDeviceMessage, handshakeEnrollMessage, startPhoneHandshake } from '@harnessdesk/crypto'
import { CloseCode } from '@harnessdesk/contract'
import { DeviceRegistry, EventRing, loadOrCreateDeskIdentity, PhoneEndpoint } from '../src/index.js'

const rig = async (t: { after(fn: () => Promise<void>): void }, hasCapacity = () => true) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-endpoint-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const identity = await loadOrCreateDeskIdentity(dir), registry = await DeviceRegistry.open(join(dir, 'devices.json'))
  const frames: Uint8Array[] = [], closes: unknown[] = [], calls: unknown[] = []
  let confirm!: (value: readonly ['read'] | null) => void, waiting = false
  const endpoint = new PhoneEndpoint({ identity, registry, ring: new EventRing(), now: Date.now,
    policy: { methods: { read: 'read' }, topics: {}, defaultTiers: ['read'] },
    call: async (...args) => { calls.push(args); return null },
    confirm: async () => { waiting = true; return new Promise(resolve => { confirm = resolve }) },
  }, { send: frame => { if (!hasCapacity()) return false; frames.push(frame) }, close: (...args) => { closes.push(args) } })
  t.after(async () => { endpoint.dispose(); confirm?.(null) })
  return { endpoint, registry, identity, frames, closes, calls, waiting: () => waiting, confirm: () => confirm(['read']) }
}

test('a transport that cannot take a handshake frame closes that endpoint', async t => {
  const s = await rig(t, () => false)
  const handshake = await startPhoneHandshake(fromB64u(s.identity.pub))
  await s.endpoint.receive(handshake.hello)
  assert.equal(s.endpoint.closed, true)
  assert.deepEqual(s.closes, [[CloseCode.RATE_LIMITED, 'too much to send']])
  assert.deepEqual(s.frames, [])
})

test('a paused transport refuses a signed-in reply without affecting another endpoint', async t => {
  let canSend = true
  const first = await rig(t, () => canSend), second = await rig(t)
  const open = async (s: typeof first) => {
    const phone = await generateSigningIdentity()
    const handshake = await startPhoneHandshake(fromB64u(s.identity.pub))
    await s.endpoint.receive(handshake.hello)
    const session = await handshake.finish(s.frames.shift()! as Uint8Array<ArrayBuffer>)
    const offer = s.registry.issueOffer(1000, Date.now())
    const enrolling = s.endpoint.receive(await session.sealJson({ t: 'enroll', secret: b64u(offer.secret), devicePub: b64u(phone.pub), name: 'Demo phone', sig: b64u(await phone.sign(handshakeEnrollMessage(session.th))) }))
    for (let i = 0; !s.waiting() && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 1))
    assert.ok(s.waiting())
    s.confirm()
    await enrolling
    await session.openJson(s.frames.shift()! as Uint8Array<ArrayBuffer>)
    return session
  }
  const [a, b] = await Promise.all([open(first), open(second)])
  canSend = false
  await Promise.all([first.endpoint.receive(await a.sealJson({ t: 'ping' })), second.endpoint.receive(await b.sealJson({ t: 'ping' }))])
  assert.deepEqual(first.closes, [[CloseCode.RATE_LIMITED, 'too much to send']])
  assert.deepEqual(await b.openJson(second.frames.shift()! as Uint8Array<ArrayBuffer>), { t: 'pong' })
  assert.equal(second.endpoint.open, true)
})

test('queued frames and bytes are bounded before asynchronous processing', async t => {
  for (const mode of ['frames', 'bytes']) {
    const s = await rig(t)
    const pending = mode === 'frames' ? Array.from({ length: 33 }, () => s.endpoint.receive(new Uint8Array(1)))
      : [s.endpoint.receive(new Uint8Array(1_048_577))]
    assert.equal(s.endpoint.closed, true, mode)
    await Promise.all(pending)
    assert.equal(s.closes.length, 1)
  }
})

test('application frames during desktop confirmation close the session and cannot enrol a phone', async t => {
  const s = await rig(t), phone = await generateSigningIdentity()
  const handshake = await startPhoneHandshake(fromB64u(s.identity.pub))
  await s.endpoint.receive(handshake.hello)
  const session = await handshake.finish(s.frames.shift()! as Uint8Array<ArrayBuffer>)
  const offer = s.registry.issueOffer(1000, Date.now())
  const enrolling = s.endpoint.receive(await session.sealJson({ t: 'enroll', secret: b64u(offer.secret), devicePub: b64u(phone.pub), name: 'Demo phone', sig: b64u(await phone.sign(handshakeEnrollMessage(session.th))) }))
  for (let i = 0; !s.waiting() && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 1))
  assert.equal(s.waiting(), true)
  const received = s.endpoint.receive(await session.sealJson({ t: 'req', id: '1', method: 'read', params: {} }))
  assert.equal(s.endpoint.closed, true)
  s.confirm()
  await Promise.all([enrolling, received])
  assert.deepEqual(s.registry.list(), [])
  assert.deepEqual(s.calls, [])
})

for (const proof of ['wrong-key', 'auth-domain', 'other-handshake'] as const) {
  test(`enrollment refuses a ${proof} proof before consuming the pairing offer`, async t => {
    const s = await rig(t), phone = await generateSigningIdentity()
    const handshake = await startPhoneHandshake(fromB64u(s.identity.pub))
    await s.endpoint.receive(handshake.hello)
    const session = await handshake.finish(s.frames.shift()! as Uint8Array<ArrayBuffer>)
    const other = await generateSigningIdentity()
    const message = proof === 'auth-domain' ? handshakeDeviceMessage(session.th)
      : handshakeEnrollMessage(proof === 'other-handshake' ? new Uint8Array(32) : session.th)
    const sig = b64u(await (proof === 'wrong-key' ? other : phone).sign(message))
    const offer = s.registry.issueOffer(1000, Date.now())
    const receiving = s.endpoint.receive(await session.sealJson({
      t: 'enroll', secret: b64u(offer.secret), devicePub: b64u(phone.pub), name: 'Demo phone', sig,
    }))
    for (let i = 0; !s.endpoint.closed && !s.waiting() && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 1))
    assert.equal(s.endpoint.closed, true)
    assert.equal(s.waiting(), false)
    await receiving
    assert.deepEqual(s.registry.list(), [])
    assert.ok(s.registry.takeOffer(b64u(offer.secret), Date.now()))
  })
}
