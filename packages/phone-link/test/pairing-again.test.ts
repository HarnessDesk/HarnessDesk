import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { CloseCode } from '@harnessdesk/contract'
import { b64u, handshakeEnrollMessage, type SigningIdentity } from '@harnessdesk/crypto'
import { MAX_DEVICES, PhoneLinkService, type PairingCode, type PhoneLinkChange, type PhonePolicy } from '../src/index.js'
import { PhoneSim } from '../src/sim.js'

const policy: PhonePolicy = { methods: { 'lead/thread/read': 'read' }, topics: {}, defaultTiers: ['read', 'run'] }

/** The phone's link drops while the desk asks "Allow this phone?". The code is spent by then; the wait is not over. */
describe('a phone that leaves while the desk asks about it', { timeout: 180_000 }, () => {
  let dir = ''
  let service: PhoneLinkService
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'hd-pairing-again-')) })
  afterEach(async () => { await service?.close(); await rm(dir, { recursive: true, force: true }) })

  const start = async (extra: Partial<Parameters<typeof PhoneLinkService.start>[0]> = {}) => {
    service = await PhoneLinkService.start({ dir, policy, host: '127.0.0.1', name: 'Test desk', confirmTimeoutMs: 20_000, call: async method => ({ echoed: method }), ...extra })
  }
  const until = async (met: () => boolean, what: string) => {
    for (let i = 0; i < 500 && !met(); i++) await new Promise(r => setTimeout(r, 10))
    assert.ok(met(), what)
  }
  /** A phone on a link of its own; with `key`, one that has been here before. */
  const link = async (key?: SigningIdentity) => {
    const phone = await PhoneSim.create(key)
    await phone.open(service.port, service.deskPub)
    return phone
  }
  const show = async (code: PairingCode, key?: SigningIdentity, name = 'Jane Doe’s phone') => {
    const phone = await link(key)
    await phone.enroll(code.offer.enroll, name)
    return phone
  }
  const waits = () => until(() => service.pending().length === 1 && service.pending()[0]!.left === undefined, 'the phone waits')
  const isAway = () => until(() => service.pending()[0]?.left === 'away', 'the desk knows that the phone left')
  const isGone = () => until(() => service.pending()[0]?.left === 'gone', 'the desk knows that the phone will not come back')
  const refused = async (phone: PhoneSim) => {
    const { code, message, reason } = await phone.next(m => m.t === 'error')
    assert.deepEqual({ code, message, reason }, { code: CloseCode.UNAUTHORIZED, message: 'pairing code not accepted', reason: 'code-rejected' })
  }
  /** Shown, asked about, and gone from the desk again. */
  const askedThenAway = async (code = service.createPairingCode()) => {
    const phone = await show(code)
    await waits()
    phone.close()
    await isAway()
    return { code, key: phone.key, id: phone.id, ask: service.pending()[0]!.id }
  }

  test('the same phone comes back with its code to the same question, and Allow pairs it', async () => {
    await start()
    const changes: PhoneLinkChange[] = []
    service.onChange(change => changes.push(change))
    const { code, key, id, ask } = await askedThenAway()
    const back = await show(code, key)
    await waits()
    assert.deepEqual(service.pending().map(one => [one.id, one.deviceId, one.code]), [[ask, id, code.id]])
    assert.ok(service.allow(ask))
    assert.equal((await back.next(m => m.t === 'enroll.ok')).deviceId, id)
    assert.deepEqual(service.devices().map(one => one.id), [id])
    assert.deepEqual([service.pending(), service.refusals(), service.usedCodes()], [[], [], [code.id]])
    assert.equal(changes.filter(change => change === 'codes').length, 1, 'the code was used once')
    assert.ok((await back.request('lead/thread/read')).ok)
    back.close()
    // Paired, so the code is over for it too.
    await refused(await show(code, key))
  })

  test('it proves its key again on the new link: its public key alone is not enough', async () => {
    await start()
    const { code, key, ask } = await askedThenAway()
    const copy = await link()
    await copy.send({ t: 'enroll', secret: code.offer.enroll, devicePub: b64u(key.pub), name: 'Copy', sig: b64u(new Uint8Array(64)) })
    assert.equal((await copy.next(m => m.t === 'error')).message, 'bad enrollment signature')
    assert.deepEqual(service.pending().map(one => [one.id, one.left]), [[ask, 'away']])
  })

  test('the signature it made on its first link is refused on any other, while it waits and while it is away', async () => {
    await start()
    const code = service.createPairingCode()
    const phone = await link()
    const first = { t: 'enroll', secret: code.offer.enroll, devicePub: phone.pub, name: 'Jane Doe’s phone', sig: b64u(await phone.key.sign(handshakeEnrollMessage(phone.session!.th))) }
    await phone.send(first)
    await waits()
    const [asked] = service.pending()
    const replayed = async () => {
      const copy = await link()
      await copy.send(first)
      assert.equal((await copy.next(m => m.t === 'error')).message, 'bad enrollment signature')
    }
    await replayed()
    assert.deepEqual([service.pending(), phone.closed], [[asked], null], 'the phone that waits keeps its place')
    phone.close()
    await isAway()
    await replayed()
    assert.deepEqual(service.pending().map(one => [one.id, one.left]), [[asked!.id, 'away']])
    assert.deepEqual(service.devices(), [])
  })

  test('the question keeps the name it was asked with, and the phone is paired under it, whatever name it comes back with', async () => {
    await start()
    const { code, key, ask } = await askedThenAway()
    const back = await show(code, key, 'Another name')
    await waits()
    assert.deepEqual(service.pending().map(one => [one.id, one.name]), [[ask, 'Jane Doe’s phone']])
    // Also on a second link while the first still waits.
    const again = await show(code, key, 'A third name')
    await back.closedWith()
    assert.equal(service.pending()[0]!.name, 'Jane Doe’s phone')
    assert.ok(service.allow(ask))
    await again.next(m => m.t === 'enroll.ok')
    assert.deepEqual(service.devices().map(one => one.name), ['Jane Doe’s phone'])
    again.close()
  })

  test('a different phone that shows the code after the wait ran out is noted as showing a used one, and only the phone that waited as late', async () => {
    await start({ confirmTimeoutMs: 400 })
    const { code, key } = await askedThenAway()
    await isGone()
    await refused(await show(code, undefined, 'Another phone'))
    await refused(await show(code, key))
    await until(() => service.refusals().length === 2, 'both are noted')
    assert.deepEqual(service.refusals().map(one => [one.reason, one.name]), [['code-expired', 'Jane Doe’s phone'], ['code-used', 'Another phone']])
  })

  test('a desk that fills up while the phone is away says so, and takes it back once there is room', async () => {
    await start()
    const { code, key, ask } = await askedThenAway()
    for (let i = 0; i < MAX_DEVICES; i++) await service.registry.add({ id: String(i).repeat(22), pub: 'p', name: 'n', tiers: [], pushKey: 'k', kid: 1, createdAt: 1, lastSeenAt: null })
    assert.deepEqual(service.pending().map(one => [one.id, one.left]), [[ask, 'full']])
    assert.equal(service.allow(ask), false)
    assert.equal((await (await show(code, key)).next(m => m.t === 'error')).message, 'this desk has the most devices it allows')
    assert.equal(service.pending()[0]!.left, 'full')
    await service.revoke('0'.repeat(22))
    assert.equal(service.pending()[0]!.left, 'away')
    const back = await show(code, key)
    await waits()
    back.close()
  })

  test('a phone let in with a newer code is not asked about any more under the one it left', async () => {
    await start()
    const { key, id, ask } = await askedThenAway()
    const back = await show(service.createPairingCode(), key)
    await until(() => service.pending().length === 2, 'it asks with the newer code')
    assert.ok(service.allow(service.pending().find(one => one.id !== ask)!.id))
    await back.next(m => m.t === 'enroll.ok')
    assert.deepEqual([service.pending(), service.devices().map(one => one.id)], [[], [id]])
    back.close()
  })

  test('another key with the same code is refused as before, while the phone waits and while it is away', async () => {
    await start()
    const code = service.createPairingCode()
    const phone = await show(code)
    await waits()
    const [asked] = service.pending()
    await refused(await show(code, undefined, 'Another phone'))
    assert.deepEqual(service.pending(), [asked])
    phone.close()
    await isAway()
    await refused(await show(code, undefined, 'Another phone'))
    assert.deepEqual(service.pending().map(one => [one.id, one.deviceId, one.left]), [[asked!.id, phone.id, 'away']])
    assert.deepEqual(service.refusals().map(one => [one.reason, one.name]), [['code-used', 'Another phone']])
    assert.deepEqual(service.devices(), [])
  })

  test('Not now ends the code for good, whether the phone is there or away', async () => {
    await start()
    for (const away of [false, true]) {
      const code = service.createPairingCode()
      const phone = await show(code)
      await waits()
      if (away) { phone.close(); await isAway() }
      assert.ok(service.deny(service.pending()[0]!.id))
      await refused(await show(code, phone.key))
      assert.deepEqual([service.pending(), service.devices()], [[], []])
    }
  })

  test('the code runs out while the phone is away: the desk says it is gone, and it is not let back in', async () => {
    let t = 1_000_000
    await start({ now: () => t })
    const code = service.createPairingCode(60)
    t = code.expiresAt - 150
    const { key, ask } = await askedThenAway(code)
    await isGone()
    t = code.expiresAt + 1
    assert.equal(service.allow(ask), false)
    await refused(await show(code, key))
    await until(() => service.refusals().length === 1, 'the refusal is noted')
    assert.deepEqual(service.refusals().map(one => one.reason), ['code-expired'], 'never “already used”')
    assert.deepEqual([service.devices(), service.pending().map(one => one.left)], [[], ['gone']])
    // Read and closed, or a new code made, it is off the desk.
    assert.ok(service.deny(ask))
    assert.deepEqual(service.pending(), [])
  })

  test('a computer that slept past the end of the code hears from the phone before its own timers', async () => {
    let t = 1_000_000
    await start({ now: () => t })
    const { code, key } = await askedThenAway()
    t = code.expiresAt + 1
    await refused(await show(code, key))
    await until(() => service.refusals().length === 1, 'the refusal is noted')
    assert.deepEqual(service.refusals().map(one => one.reason), ['code-expired'])
  })

  test('the code runs out while the phone waits: it can be allowed as before, and cannot come back once it leaves', async () => {
    let t = 1_000_000
    await start({ now: () => t })
    const first = service.createPairingCode(60)
    const stays = await show(first)
    await waits()
    t = first.expiresAt + 1
    assert.ok(service.allow(service.pending()[0]!.id))
    await stays.next(m => m.t === 'enroll.ok')
    const second = service.createPairingCode(60)
    const leaves = await show(second)
    await waits()
    t = second.expiresAt + 1
    leaves.close()
    await isGone()
  })

  test('coming back gives no more time than the first wait had', async () => {
    await start({ confirmTimeoutMs: 1_500 })
    const began = Date.now()
    const { code, key } = await askedThenAway()
    await new Promise(r => setTimeout(r, Math.max(0, 1_000 - (Date.now() - began))))
    const back = await show(code, key)
    assert.equal((await back.next(m => m.t === 'error')).message, 'the person at the desk said no')
    assert.ok(Date.now() - began < 2_400, 'the wait did not start over')
    assert.deepEqual(service.pending(), [])
  })

  test('Allow pressed while the phone is away pairs nothing and leaves the question, for when it is back', async () => {
    await start()
    const { code, key, id, ask } = await askedThenAway()
    assert.equal(service.allow(ask), false)
    assert.deepEqual([service.devices(), service.pending().map(one => [one.id, one.left])], [[], [[ask, 'away']]])
    const back = await show(code, key)
    await waits()
    assert.ok(service.allow(ask))
    await back.next(m => m.t === 'enroll.ok')
    assert.deepEqual(service.devices().map(one => one.id), [id])
    back.close()
  })

  test('a link the desk ended is away at once, also when the phone never answers the close', async () => {
    await start()
    const code = service.createPairingCode()
    const phone = await show(code)
    await waits()
    // Nothing may be sent while the desk asks, so this ends the link; the phone is in a pocket and does not say goodbye.
    const wakes = phone.hold()
    phone.sendRaw(new Uint8Array(1))
    await isAway()
    assert.equal(service.allow(service.pending()[0]!.id), false)
    const back = await show(code, phone.key)
    await waits()
    assert.ok(service.allow(service.pending()[0]!.id))
    await back.next(m => m.t === 'enroll.ok')
    back.close()
    wakes()
  })

  test('two links of the same phone at once: the newer one waits, the older one is closed, and there is one question', async () => {
    await start()
    const code = service.createPairingCode()
    const first = await show(code)
    await waits()
    const [asked] = service.pending()
    const second = await show(code, first.key)
    assert.equal((await first.closedWith()).code, CloseCode.REPLACED)
    assert.deepEqual(service.pending(), [asked])
    assert.ok(service.allow(asked!.id))
    await second.next(m => m.t === 'enroll.ok')
    assert.equal(service.devices().length, 1)
    second.close()
  })

  test('the wait runs out with the phone away: the desk says it is gone, until a new code is made', async () => {
    await start({ confirmTimeoutMs: 400 })
    const { code, key, ask } = await askedThenAway()
    await isGone()
    assert.equal(service.allow(ask), false)
    await refused(await show(code, key))
    await until(() => service.refusals().length === 1, 'the refusal is noted')
    assert.deepEqual(service.refusals().map(one => one.reason), ['code-expired'])
    service.createPairingCode()
    assert.deepEqual(service.pending(), [])
  })

  test('with a newer code already on the page there is nothing to offer, so a phone that is gone is not mentioned', async () => {
    await start({ confirmTimeoutMs: 400 })
    await askedThenAway()
    const seen: (string | undefined)[] = []
    service.onChange(() => seen.push(...service.pending().map(one => one.left)))
    service.createPairingCode()
    await until(() => service.pending().length === 0, 'the wait ends')
    assert.ok(!seen.includes('gone'))
  })

  test('a desk that restarted while it asked has forgotten the code: the phone is refused and nothing is asked', async () => {
    await start()
    const { code, key } = await askedThenAway()
    await service.close()
    await start()
    assert.deepEqual(service.pending(), [])
    await refused(await show(code, key))
    assert.deepEqual([service.pending(), service.devices()], [[], []])
  })

  test('a desk that was full when the code was shown has spent it: no wait began, so there is none to come back to', async () => {
    await start()
    for (let i = 0; i < MAX_DEVICES; i++) await service.registry.add({ id: String(i).repeat(22), pub: 'p', name: 'n', tiers: [], pushKey: 'k', kid: 1, createdAt: 1, lastSeenAt: null })
    const code = service.createPairingCode()
    const phone = await show(code)
    await phone.next(m => m.t === 'error')
    await service.revoke('0'.repeat(22))
    await refused(await show(code, phone.key))
    assert.deepEqual(service.pending(), [])
  })
})
