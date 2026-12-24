import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { AssistantAuthOk, AssistantEnrollOk, AuthOk, DeskToAssistant, DeviceKind, EnrollMessage, EnrollOk, PairingOffer, decodePairingOffer, encodePairingOffer } from '../src/index.js'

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

  it('an assistant is told its kind and what it may do, and a message that says more is not one of its own', () => {
    const held = { kind: 'assistant', tiers: ['read', 'run'] }
    const signedIn = { t: 'auth.ok', ...held }, paired = { t: 'enroll.ok', deviceId: 'D'.repeat(21) + 'A', ...held }
    assert.deepEqual([AssistantAuthOk.parse(signedIn), AssistantEnrollOk.parse(paired)], [signedIn, paired])
    assert.deepEqual([DeskToAssistant.parse(signedIn), DeskToAssistant.parse(paired)], [signedIn, paired])
    // What a phone is told beside them: a key for its notifications, what the desk runs on, where its events stand.
    for (const more of [{ pushKey: key }, { kid: 1 }, { platform: 'darwin' }, { epoch: 'e1' }, { seq: 0 }]) {
      for (const message of [signedIn, paired]) assert.equal(DeskToAssistant.safeParse({ ...message, ...more }).success, false, JSON.stringify(more))
    }
    // No event is one, and neither is an answer meant for another kind, or for nobody in particular.
    assert.equal(DeskToAssistant.safeParse({ t: 'evt', epoch: 'e1', seq: 1, topic: 'work', data: {} }).success, false)
    assert.equal(AssistantAuthOk.safeParse({ ...signedIn, kind: 'phone' }).success, false)
    assert.equal(AssistantAuthOk.safeParse({ t: 'auth.ok', tiers: ['read'] }).success, false)
    // A phone's and a browser's two are as they were: an assistant's is not taken for either.
    assert.equal(AuthOk.safeParse(signedIn).success, false)
    assert.equal(EnrollOk.safeParse(paired).success, false)
  })
})
