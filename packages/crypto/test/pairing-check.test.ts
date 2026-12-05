import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { acceptHandshake, formatPairingCheck, pairingCheckCode, signingIdentityFromSeed, startPhoneHandshake, type SigningIdentity } from '../src/index.js'

// Seeded, so the "differs" cases are facts about fixed bytes rather than a one-in-a-million chance.
const seed = (n: number) => new Uint8Array(32).fill(n)
const key = (n: number) => signingIdentityFromSeed(seed(n))

/** One handshake between a phone and a desk, with the phone's enrolled key. */
async function pair(desk: SigningIdentity, n: number) {
  const phone = await startPhoneHandshake(desk.pub, { seeds: { ephemeral: seed(n), nonce: new Uint8Array(16).fill(n) } })
  const { ready, session: deskSession } = await acceptHandshake(phone.hello, desk, { seeds: { ephemeral: seed(n + 1), nonce: new Uint8Array(16).fill(n + 1) } })
  const phoneSession = await phone.finish(ready)
  return { phoneSession, deskSession }
}

describe('pairing check', () => {
  it('is the same six digits on the phone and the desk for one handshake and one key', async () => {
    const desk = await key(1)
    const device = await key(2)
    const { phoneSession, deskSession } = await pair(desk, 3)
    const onPhone = await pairingCheckCode(phoneSession.th, device.pub)
    const onDesk = await pairingCheckCode(deskSession.th, device.pub)
    assert.match(onPhone, /^\d{6}$/)
    assert.equal(onDesk, onPhone)
  })

  it('differs when another key is enrolled over the same handshake', async () => {
    const desk = await key(1)
    const mine = await key(2)
    const theirs = await key(9)
    const { deskSession } = await pair(desk, 3)
    assert.notEqual(await pairingCheckCode(deskSession.th, theirs.pub), await pairingCheckCode(deskSession.th, mine.pub))
  })

  it('differs when a second phone pairs with the same code: its handshake is its own', async () => {
    const desk = await key(1)
    const mine = await key(2)
    const theirs = await key(9)
    const first = await pair(desk, 3)
    const second = await pair(desk, 5)
    const shownByMyPhone = await pairingCheckCode(first.phoneSession.th, mine.pub)
    const shownByTheDesk = await pairingCheckCode(second.deskSession.th, theirs.pub)
    assert.notEqual(shownByTheDesk, shownByMyPhone)
  })

  it('reads as two groups of three', () => {
    assert.equal(formatPairingCheck('042917'), '042 917')
  })
})
