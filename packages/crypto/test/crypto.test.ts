import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  E2eeError, FRAME_DATA, KIND_JSON, KIND_MEDIA, TokenError, acceptHandshake, b64u, checkChallenge, fromB64u, generatePushKey, generateSigningIdentity, handshakeDeviceMessage, handshakeEnrollMessage,
  idFromPub, makeChallenge, openPushJson, randomBytes, readU64be, relayDeskProofMessage, sealPushJson, signToken, signingIdentityFromPkcs8,
  startPhoneHandshake, utf8, verifyEd25519, verifyToken, webDeskProofMessage, webDeskRegisterProofMessage, webDeskLinkProofMessage,
} from '../src/index.js'

// The rejection carries the named fields, whatever else the error holds.
async function rejectsWith(promise: Promise<unknown>, fields: Record<string, unknown>): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    for (const [name, value] of Object.entries(fields)) assert.equal((error as Record<string, unknown>)[name], value)
    return true
  })
}

async function pair() {
  const desk = await generateSigningIdentity()
  const phone = await startPhoneHandshake(desk.pub)
  const { ready, session: deskSession } = await acceptHandshake(phone.hello, desk)
  const phoneSession = await phone.finish(ready)
  return { desk, phone, ready, deskSession, phoneSession }
}

describe('ids and keys', () => {
  it('derives a 22 character self-certifying id', async () => {
    const k = await generateSigningIdentity()
    const id = await idFromPub(k.pub)
    assert.equal(id.length, 22)
    assert.equal(fromB64u(id).length, 16)
  })

  it('round-trips a key through PKCS#8', async () => {
    const k = await generateSigningIdentity()
    const again = await signingIdentityFromPkcs8(await k.exportPkcs8())
    assert.deepEqual(again.pub, k.pub)
    assert.equal(await verifyEd25519(k.pub, await again.sign(utf8('x')), utf8('x')), true)
  })
})

describe('e2ee', () => {
  it('carries messages both ways', async () => {
    const { deskSession, phoneSession } = await pair()
    assert.deepEqual(await deskSession.openJson(await phoneSession.sealJson({ a: 1 })), { a: 1 })
    assert.deepEqual(await phoneSession.openJson(await deskSession.sealJson({ b: 2 })), { b: 2 })
    assert.deepEqual(phoneSession.th, deskSession.th)
  })

  it('carries a media frame as kind 0x02 on the same counter, and openJson refuses it', async () => {
    const { deskSession, phoneSession } = await pair()
    assert.equal(KIND_MEDIA, 0x02)
    assert.notEqual(KIND_MEDIA, KIND_JSON)
    const body = Uint8Array.of(0, 0, 0, 1, 1, 1, 1, 0, 0xde, 0xad)
    const media = await deskSession.seal(body, KIND_MEDIA)
    const json = await deskSession.sealJson({ after: true })
    assert.deepEqual([Number(readU64be(media, 1)), Number(readU64be(json, 1))], [0, 1])
    const opened = await phoneSession.open(media)
    assert.equal(opened.kind, KIND_MEDIA)
    assert.deepEqual([...opened.body], [...body])
    assert.deepEqual(await phoneSession.openJson(json), { after: true })
    // The desk never reads a media frame as a message.
    await rejectsWith(deskSession.openJson(await phoneSession.seal(body, KIND_MEDIA)), { code: 'format' })
  })

  it('rejects a desk that is not the pinned key', async () => {
    const real = await generateSigningIdentity()
    const impostor = await generateSigningIdentity()
    const phone = await startPhoneHandshake(real.pub)
    const { ready } = await acceptHandshake(phone.hello, impostor)
    await rejectsWith(phone.finish(ready), { code: 'desk-signature' })
  })

  it('gives frames sealed together distinct counters, so no two share a key and nonce', async () => {
    const { deskSession, phoneSession } = await pair()
    const frames = await Promise.all([phoneSession.sealJson({ n: 0 }), phoneSession.sealJson({ n: 1 }), phoneSession.sealJson({ n: 2 })])
    assert.deepEqual(frames.map((f) => Number(readU64be(f, 1))), [0, 1, 2])
    assert.equal(phoneSession.sent, 3n)
    for (const [n, frame] of frames.entries()) assert.deepEqual(await deskSession.openJson(frame), { n })
  })

  it('finishes frames sealed together in the order they were asked for, whatever their size', async () => {
    const { deskSession, phoneSession } = await pair()
    const finished: number[] = []
    const big = phoneSession.seal(new Uint8Array(200_000).fill(1)).then((f) => { finished.push(0); return f })
    const small = phoneSession.seal(utf8('{"n":1}')).then((f) => { finished.push(1); return f })
    const [a, b] = await Promise.all([big, small])
    assert.deepEqual(finished, [0, 1])
    assert.deepEqual([Number(readU64be(a, 1)), Number(readU64be(b, 1))], [0, 1])
    // The peer opens both, in order.
    assert.equal((await deskSession.open(a)).body.length, 200_000)
    assert.equal((await deskSession.open(b)).body.length, 7)
  })

  it('opens a frame once, however many calls are made together', async () => {
    const { deskSession, phoneSession } = await pair()
    const frame = await phoneSession.sealJson({ n: 0 })
    const results = await Promise.allSettled([deskSession.open(frame), deskSession.open(frame)])
    assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected'])
    assert.equal((results[1] as PromiseRejectedResult).reason.code, 'counter')
    assert.equal(deskSession.received, 1n)
  })

  it('opens frames given together in the order given', async () => {
    const { deskSession, phoneSession } = await pair()
    const a = await phoneSession.sealJson({ n: 0 })
    const b = await phoneSession.sealJson({ n: 1 })
    assert.deepEqual(await Promise.all([deskSession.openJson(a), deskSession.openJson(b)]), [{ n: 0 }, { n: 1 }])
    const c = await phoneSession.sealJson({ n: 2 })
    const d = await phoneSession.sealJson({ n: 3 })
    const settled = await Promise.allSettled([deskSession.openJson(d), deskSession.openJson(c)])
    assert.deepEqual(settled.map((r) => r.status), ['rejected', 'fulfilled'])
  })

  it('finishes a handshake once: the same READY again makes no second session', async () => {
    const desk = await generateSigningIdentity()
    const phone = await startPhoneHandshake(desk.pub)
    const { ready } = await acceptHandshake(phone.hello, desk)
    await phone.finish(ready)
    await rejectsWith(phone.finish(ready), { code: 'format' })
  })

  it('finishes a handshake once even when two READYs arrive together', async () => {
    const desk = await generateSigningIdentity()
    const phone = await startPhoneHandshake(desk.pub)
    const { ready } = await acceptHandshake(phone.hello, desk)
    const settled = await Promise.allSettled([phone.finish(ready), phone.finish(ready)])
    assert.deepEqual(settled.map((r) => r.status).sort(), ['fulfilled', 'rejected'])
  })

  it('seals the bytes the caller passed, even if the buffer is reused straight away', async () => {
    const { deskSession, phoneSession } = await pair()
    const buf = utf8('first message')
    const sealed = deskSession.seal(buf)
    buf.fill(0x78)
    const frame = await sealed
    const { body } = await phoneSession.open(frame)
    assert.deepEqual(body, utf8('first message'))
  })

  it('opens the bytes of the frame as it was passed, even if the receive buffer is reused', async () => {
    const { deskSession, phoneSession } = await pair()
    const frame = await deskSession.seal(utf8('second message'))
    const reused = frame.slice()
    const opened = phoneSession.open(reused)
    reused.fill(0)
    const { body } = await opened
    assert.deepEqual(body, utf8('second message'))
  })

  it('uses the HELLO and READY as they were passed, even if their buffers are reused at once', async () => {
    const desk = await generateSigningIdentity()
    const pinned = desk.pub.slice()
    const phone = await startPhoneHandshake(pinned)
    const hello = phone.hello.slice()
    const accepting = acceptHandshake(hello, desk)
    hello.fill(0)
    const { ready, session: deskSession } = await accepting
    const incoming = ready.slice()
    const finishing = phone.finish(incoming)
    incoming.fill(0)
    const phoneSession = await finishing
    const { body } = await phoneSession.open(await deskSession.seal(utf8('hello')))
    assert.deepEqual(body, utf8('hello'))
  })

  it('takes a real copy of a Node Buffer too, whose slice() is only a view', async () => {
    const { deskSession, phoneSession } = await pair()
    const frame = Buffer.from(await deskSession.seal(utf8('third message')))
    const opened = phoneSession.open(frame)
    frame.fill(0)
    assert.deepEqual((await opened).body, utf8('third message'))

    const desk = await generateSigningIdentity()
    const phone = await startPhoneHandshake(desk.pub)
    const hello = Buffer.from(phone.hello)
    const accepting = acceptHandshake(hello, desk)
    hello.fill(0)
    const { ready, session } = await accepting
    const incoming = Buffer.from(ready)
    const finishing = phone.finish(incoming)
    incoming.fill(0)
    const other = await finishing
    assert.deepEqual((await other.open(await session.seal(utf8('ok')))).body, utf8('ok'))
  })

  it('rejects a READY that was altered in flight', async () => {
    const desk = await generateSigningIdentity()
    const phone = await startPhoneHandshake(desk.pub)
    const { ready } = await acceptHandshake(phone.hello, desk)
    const bad = ready.slice()
    bad[5]! ^= 1
    await assert.rejects(phone.finish(bad), E2eeError)
  })

  it('rejects a READY made for a different HELLO', async () => {
    const desk = await generateSigningIdentity()
    const first = await startPhoneHandshake(desk.pub)
    const second = await startPhoneHandshake(desk.pub)
    const { ready } = await acceptHandshake(first.hello, desk)
    await rejectsWith(second.finish(ready), { code: 'desk-signature' })
  })

  it('refuses a replayed frame', async () => {
    const { deskSession, phoneSession } = await pair()
    const frame = await phoneSession.sealJson({ n: 1 })
    await deskSession.open(frame)
    await rejectsWith(deskSession.open(frame), { code: 'counter' })
  })

  it('refuses a dropped frame', async () => {
    const { deskSession, phoneSession } = await pair()
    await phoneSession.sealJson({ n: 0 })
    const second = await phoneSession.sealJson({ n: 1 })
    await rejectsWith(deskSession.open(second), { code: 'counter' })
  })

  it('refuses reordered frames', async () => {
    const { deskSession, phoneSession } = await pair()
    const a = await phoneSession.sealJson({ n: 0 })
    const b = await phoneSession.sealJson({ n: 1 })
    await rejectsWith(deskSession.open(b), { code: 'counter' })
    assert.deepEqual((await deskSession.openJson(a)), { n: 0 })
  })

  it('refuses a reflected frame (each direction has its own key)', async () => {
    const { deskSession, phoneSession } = await pair()
    const frame = await phoneSession.sealJson({ n: 0 })
    await rejectsWith(phoneSession.open(frame), { code: 'decrypt' })
    assert.equal(deskSession.received, 0n)
  })

  it('refuses a tampered frame, and a failed open does not advance the counter', async () => {
    const { deskSession, phoneSession } = await pair()
    const frame = await phoneSession.sealJson({ n: 0 })
    const bad = frame.slice()
    bad[bad.length - 1]! ^= 1
    await rejectsWith(deskSession.open(bad), { code: 'decrypt' })
    assert.deepEqual(await deskSession.openJson(frame), { n: 0 })
  })

  it('refuses a frame from another session', async () => {
    const a = await pair()
    const b = await pair()
    await rejectsWith(b.deskSession.open(await a.phoneSession.sealJson({})), { code: 'decrypt' })
  })

  it('refuses garbage', async () => {
    const { deskSession } = await pair()
    await rejectsWith(deskSession.open(randomBytes(4)), { code: 'format' })
    const wrongType = new Uint8Array(40)
    wrongType[0] = FRAME_DATA + 1
    await rejectsWith(deskSession.open(wrongType), { code: 'format' })
  })

  it('binds the device signature to this session', async () => {
    const a = await pair()
    const b = await pair()
    const device = await generateSigningIdentity()
    const sig = await device.sign(handshakeDeviceMessage(a.phoneSession.th))
    assert.equal(await verifyEd25519(device.pub, sig, handshakeDeviceMessage(a.deskSession.th)), true)
    assert.equal(await verifyEd25519(device.pub, sig, handshakeDeviceMessage(b.deskSession.th)), false)
  })

  it('rejects an unknown version and a short HELLO on the desk side', async () => {
    const desk = await generateSigningIdentity()
    const phone = await startPhoneHandshake(desk.pub)
    const v2 = phone.hello.slice()
    v2[1] = 2
    await rejectsWith(acceptHandshake(v2, desk), { code: 'version' })
    await rejectsWith(acceptHandshake(phone.hello.slice(0, 10), desk), { code: 'format' })
  })

  it('rejects the all-zero peer key', async () => {
    const desk = await generateSigningIdentity()
    const phone = await startPhoneHandshake(desk.pub)
    const zero = phone.hello.slice()
    zero.fill(0, 2, 34)
    await assert.rejects(acceptHandshake(zero, desk), E2eeError)
  })
})

describe('tokens', () => {
  it('verifies, and rejects wrong key, expiry and tampering', async () => {
    const signer = await generateSigningIdentity()
    const other = await generateSigningIdentity()
    const token = await signToken({ kid: 'k1', iat: 800, exp: 1_000, typ: 'x' }, signer)
    assert.partialDeepStrictEqual(await verifyToken(token, { k1: signer.pub }, 900, 'x'), { typ: 'x' })
    await rejectsWith(verifyToken(token, { k1: other.pub }, 900, 'x'), { reason: 'signature' })
    await rejectsWith(verifyToken(token, { k2: signer.pub }, 900, 'x'), { reason: 'kid' })
    await rejectsWith(verifyToken(token, { k1: signer.pub }, 1_100, 'x'), { reason: 'expired' })
    assert.ok(await verifyToken(token, { k1: signer.pub }, 1_050, 'x')) // inside leeway
    const [payload, sig] = token.split('.')
    const forged = `${b64u(utf8(JSON.stringify({ kid: 'k1', iat: 800, exp: 9_999, typ: 'x' })))}.${sig}`
    await assert.rejects(verifyToken(forged, { k1: signer.pub }, 900, 'x'), TokenError)
    await rejectsWith(verifyToken(`${payload}`, { k1: signer.pub }, 900, 'x'), { reason: 'format' })
    await rejectsWith(verifyToken('a.b.c', { k1: signer.pub }, 900, 'x'), { reason: 'format' })
  })

  it('accepts only the purpose the verifier expects, and checks it after the signature', async () => {
    const signer = await generateSigningIdentity()
    const other = await generateSigningIdentity()
    const phone = await signToken({ kid: 'k1', iat: 800, exp: 1_000, typ: 'phone' }, signer)
    await rejectsWith(verifyToken(phone, { k1: signer.pub }, 900, 'desk'), { reason: 'typ' })
    await rejectsWith(verifyToken(phone, { k1: other.pub }, 900, 'desk'), { reason: 'signature' })
    const untyped = await signToken({ kid: 'k1', iat: 800, exp: 1_000 }, signer)
    await rejectsWith(verifyToken(untyped, { k1: signer.pub }, 900, 'desk'), { reason: 'typ' })
  })

  it('requires an issue time, and refuses a token issued in the future', async () => {
    const signer = await generateSigningIdentity()
    const noIat = await signToken({ kid: 'k1', exp: 1_000, typ: 'x' } as unknown as { kid: string; iat: number; exp: number }, signer)
    await rejectsWith(verifyToken(noIat, { k1: signer.pub }, 900, 'x'), { reason: 'format' })
    const later = await signToken({ kid: 'k1', iat: 2_000, exp: 3_000, typ: 'x' }, signer)
    await rejectsWith(verifyToken(later, { k1: signer.pub }, 900, 'x'), { reason: 'not-yet' })
    assert.ok(await verifyToken(later, { k1: signer.pub }, 1_950, 'x')) // inside leeway
  })

  it('accepts one spelling of a token and refuses the others', async () => {
    const signer = await generateSigningIdentity()
    const token = await signToken({ kid: 'k1', iat: 800, exp: 1_000, typ: 'x' }, signer)
    assert.ok(await verifyToken(token, { k1: signer.pub }, 900, 'x'))
    // The signature's last character carries two bits; the other four are unused and must be zero.
    const last = token.slice(-1)
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    const respelled = token.slice(0, -1) + alphabet[(alphabet.indexOf(last) + 1) % 64]
    assert.notEqual(respelled, token)
    await rejectsWith(verifyToken(respelled, { k1: signer.pub }, 900, 'x'), { reason: 'format' })
  })

  it('does not treat prototype names as key ids', async () => {
    const signer = await generateSigningIdentity()
    const token = await signToken({ kid: 'constructor', iat: 800, exp: 1_000 }, signer)
    await rejectsWith(verifyToken(token, { k1: signer.pub }, 900, 'x'), { reason: 'kid' })
  })
})

describe('challenge', () => {
  it('accepts a fresh challenge, rejects expired, forged and wrong-key ones', async () => {
    const key = randomBytes(32)
    const { challenge } = await makeChallenge(key, 1_000, 60)
    assert.equal(await checkChallenge(key, challenge, 1_030), true)
    assert.equal(await checkChallenge(key, challenge, 1_061), false)
    assert.equal(await checkChallenge(randomBytes(32), challenge, 1_030), false)
    const raw = fromB64u(challenge)
    raw[17]! ^= 1
    assert.equal(await checkChallenge(key, b64u(raw), 1_030), false)
    assert.equal(await checkChallenge(key, 'short', 1_030), false)
  })

  it('a signature over one purpose does not verify for another', async () => {
    const desk = await generateSigningIdentity()
    const sig = await desk.sign(relayDeskProofMessage('id', 'c'))
    assert.equal(await verifyEd25519(desk.pub, sig, relayDeskProofMessage('id', 'c')), true)
    assert.equal(await verifyEd25519(desk.pub, sig, relayDeskProofMessage('id', 'd')), false)
  })

  it('a session proof is not a registration proof, and an auth signature is not an enrollment one', async () => {
    const desk = await generateSigningIdentity()
    const session = await desk.sign(webDeskProofMessage('id', 'c'))
    assert.equal(await verifyEd25519(desk.pub, session, webDeskRegisterProofMessage('id', 'c')), false)
    assert.equal(await verifyEd25519(desk.pub, session, webDeskLinkProofMessage('id', 'c')), false)
    const link = await desk.sign(webDeskLinkProofMessage('id', 'c'))
    assert.equal(await verifyEd25519(desk.pub, link, webDeskLinkProofMessage('id', 'c')), true)
    assert.equal(await verifyEd25519(desk.pub, link, webDeskProofMessage('id', 'c')), false)
    const register = await desk.sign(webDeskRegisterProofMessage('id', 'c'))
    assert.equal(await verifyEd25519(desk.pub, register, webDeskRegisterProofMessage('id', 'c')), true)
    assert.equal(await verifyEd25519(desk.pub, register, webDeskProofMessage('id', 'c')), false)
    const a = await pair()
    const device = await generateSigningIdentity()
    const auth = await device.sign(handshakeDeviceMessage(a.phoneSession.th))
    assert.equal(await verifyEd25519(device.pub, auth, handshakeEnrollMessage(a.deskSession.th)), false)
    const enroll = await device.sign(handshakeEnrollMessage(a.phoneSession.th))
    assert.equal(await verifyEd25519(device.pub, enroll, handshakeEnrollMessage(a.deskSession.th)), true)
  })
})

describe('push', () => {
  it('round-trips and binds to device and key id', async () => {
    const key = generatePushKey()
    const sealed = await sealPushJson(key, 1, 'device-a', { title: 'hi' })
    assert.deepEqual(await openPushJson(key, 'device-a', sealed), { title: 'hi' })
    await assert.rejects(openPushJson(key, 'device-b', sealed))
    await assert.rejects(openPushJson(key, 'device-a', { ...sealed, kid: 2 }))
    await assert.rejects(openPushJson(generatePushKey(), 'device-a', sealed))
  })

  it('refuses a plaintext over the cap', async () => {
    await assert.rejects(sealPushJson(generatePushKey(), 1, 'd', { x: 'a'.repeat(2100) }))
  })
})
