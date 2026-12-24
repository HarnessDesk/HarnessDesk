import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { AuthOk, DeviceKind, EnrollMessage, EnrollOk, PairingOffer, decodePairingOffer, encodePairingOffer } from '../src/index.js'

const key = 'A'.repeat(43)
const offer = { v: 1 as const, deskPub: key, name: 'Studio Mac', enroll: 'B'.repeat(21) + 'A', invite: 'x'.repeat(32), exp: 1_800_000_000 }
const enroll = { t: 'enroll' as const, secret: 'B'.repeat(21) + 'A', devicePub: key, name: 'Jane’s browser', sig: 'A'.repeat(86) }

describe('device kinds on the wire', () => {
  it('a pairing link may say what it pairs, and one that says nothing is a link from before kinds', () => {
    for (const kind of ['phone', 'browser', 'assistant'] as const) {
      assert.deepEqual(decodePairingOffer(encodePairingOffer({ ...offer, kind })), { ...offer, kind })
    }
    // No kind: an older desk's link, still a valid one. A page reads the absence as "update the computer".
    assert.equal(decodePairingOffer(encodePairingOffer(offer)).kind, undefined)
    assert.equal(PairingOffer.safeParse({ ...offer, kind: 'toaster' }).success, false)
    assert.deepEqual(DeviceKind.options, ['phone', 'browser', 'assistant'])
  })

  it('a device may claim a kind as it enrolls, and need not', () => {
    assert.equal(EnrollMessage.safeParse(enroll).success, true)
    assert.equal(EnrollMessage.parse({ ...enroll, kind: 'browser' }).kind, 'browser')
    assert.equal(EnrollMessage.safeParse({ ...enroll, kind: 'toaster' }).success, false)
  })

  it('the desk says the kind and the tiers it holds a device as, and an older desk says neither', () => {
    const position = { epoch: 'e1', seq: 0 }
    const ok = EnrollOk.parse({ t: 'enroll.ok', deviceId: 'D'.repeat(21) + 'A', pushKey: key, kid: 1, kind: 'browser', tiers: ['read'], ...position })
    assert.deepEqual([ok.kind, ok.tiers], ['browser', ['read']])
    assert.deepEqual(AuthOk.parse({ t: 'auth.ok', kind: 'phone', tiers: ['read', 'run', 'answer'], ...position }).tiers, ['read', 'run', 'answer'])
    // Older desks: both absent, and both messages still parse. A push key stays required on `enroll.ok`.
    assert.equal(EnrollOk.parse({ t: 'enroll.ok', deviceId: 'D'.repeat(21) + 'A', pushKey: key, kid: 1, ...position }).kind, undefined)
    assert.equal(AuthOk.parse({ t: 'auth.ok', ...position }).tiers, undefined)
    assert.equal(EnrollOk.safeParse({ t: 'enroll.ok', deviceId: 'D'.repeat(21) + 'A', kid: 1, kind: 'browser', tiers: ['read'], ...position }).success, false)
    assert.equal(AuthOk.safeParse({ t: 'auth.ok', tiers: ['everything'], ...position }).success, false)
  })
})
