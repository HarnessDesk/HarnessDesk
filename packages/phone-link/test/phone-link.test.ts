import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, mock, test } from 'node:test'
import { b64u } from '@harnessdesk/crypto'
import { AuthOk, EnrollOk } from '@harnessdesk/contract'
import {
  DeviceRegistry, EventRing, PhoneCallError, PhoneLinkService, USED_OFFERS_KEPT, deskPlatform, loadOrCreateDeskIdentity,
  type PhoneLinkChange, type PhonePolicy,
} from '../src/index.js'
import { PhoneSim } from '../src/sim.js'

const policy: PhonePolicy = {
  methods: { 'lead/thread/read': 'read', 'lead/thread/send': 'run', 'lead/card/decide': 'answer', 'lead/settings/update': 'run' },
  topics: { lead: 'read', secret: 'answer' },
  defaultTiers: ['read', 'run'],
}
// The settings method is deliberately not in the table's reach below: tests prove the allowlist by name.
delete (policy.methods as Record<string, unknown>)['lead/settings/update']

let dir = ''
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'hd-phone-link-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('desk identity', () => {
  test('is created once, kept private, and is the same on the next start', async () => {
    const first = await loadOrCreateDeskIdentity(dir)
    const second = await loadOrCreateDeskIdentity(dir)
    assert.equal(second.id, first.id)
    assert.equal(second.pub, first.pub)
    assert.equal((await stat(join(dir, 'desk-key.json'))).mode & 0o777, 0o600)
  })

  test('is never replaced when the file cannot be read or understood', async () => {
    await writeFile(join(dir, 'desk-key.json'), 'not json', { mode: 0o600 })
    await assert.rejects(loadOrCreateDeskIdentity(dir), /not a valid key file/)
    assert.equal(await readFile(join(dir, 'desk-key.json'), 'utf8'), 'not json')
    await rm(join(dir, 'desk-key.json'))
    await loadOrCreateDeskIdentity(dir)
    await chmod(join(dir, 'desk-key.json'), 0o000)
    if (process.getuid?.() !== 0) await assert.rejects(loadOrCreateDeskIdentity(dir), /could not be read/)
    await chmod(join(dir, 'desk-key.json'), 0o600)
  })
})

describe('device registry', () => {
  test('a pairing secret works once, and only before it expires', async () => {
    const registry = await DeviceRegistry.open(join(dir, 'devices.json'))
    const { id, secret, expiresAt } = registry.issueOffer(1000, 10)
    const text = b64u(secret)
    assert.equal(registry.takeOffer('x'.repeat(22), 20), null)
    assert.equal(registry.takeOffer(text, 20), id)
    assert.equal(registry.takeOffer(text, 21), null)
    const late = registry.issueOffer(1000, 10)
    assert.equal(registry.takeOffer(b64u(late.secret), expiresAt + 1), null)
  })

  test('a used code is remembered by its id, never its secret, and only the latest few are kept', async () => {
    const registry = await DeviceRegistry.open(join(dir, 'devices.json'))
    // A wrong secret and an expired code spend nothing.
    const late = registry.issueOffer(5, 10)
    assert.equal(registry.takeOffer(b64u(late.secret), late.expiresAt + 1), null)
    const first = registry.issueOffer(1000, 10)
    assert.notEqual(first.id, b64u(first.secret))
    assert.deepEqual(registry.usedOffers, [])
    registry.takeOffer('x'.repeat(22), 20)
    assert.deepEqual(registry.usedOffers, [])
    assert.equal(registry.takeOffer(b64u(first.secret), 20), first.id)
    assert.deepEqual(registry.usedOffers, [first.id])
    // A new code retires the live one, so each is used before the next is made.
    const more = Array.from({ length: USED_OFFERS_KEPT }, () => { const offer = registry.issueOffer(1000, 30); registry.takeOffer(b64u(offer.secret), 40); return offer })
    assert.deepEqual(registry.usedOffers, more.map(offer => offer.id))
    // Past its ten minutes a used code is still a used one, when expired codes are swept: the window says used.
    registry.takeOffer('y'.repeat(22), 10_000)
    assert.deepEqual(registry.usedOffers, more.map(offer => offer.id))
  })

  test('a new code retires every other live code, remembered by id, and expiry still works', async () => {
    const registry = await DeviceRegistry.open(join(dir, 'devices.json'))
    const first = registry.issueOffer(1000, 10)
    assert.equal(first.replaced, 0)
    assert.deepEqual(registry.replacedOffers, [])
    const second = registry.issueOffer(1000, 20)
    assert.equal(second.replaced, 1)
    assert.deepEqual(registry.replacedOffers, [first.id])
    assert.equal(registry.takeOffer(b64u(first.secret), 30), null)
    assert.equal(registry.liveOffers, 1)
    // A code that already ran out is not "replaced": it expired.
    const third = registry.issueOffer(5, 40)
    const fourth = registry.issueOffer(1000, 100)
    assert.equal(third.replaced, 1)
    assert.equal(fourth.replaced, 0)
    assert.deepEqual(registry.replacedOffers, [first.id, second.id])
    assert.equal(registry.takeOffer(b64u(fourth.secret), 110), fourth.id)
    assert.deepEqual(registry.usedOffers, [fourth.id])
    // Only the latest few are kept.
    const many = Array.from({ length: USED_OFFERS_KEPT + 2 }, () => registry.issueOffer(1000, 200))
    assert.deepEqual(registry.replacedOffers, many.slice(0, -1).slice(-USED_OFFERS_KEPT).map(offer => offer.id))
    const late = registry.issueOffer(5, 300)
    registry.issueOffer(1000, 400)
    assert.equal(registry.takeOffer(b64u(late.secret), 301), null)
  })

  test('remembers devices and removals across a restart, and refuses a file it cannot read', async () => {
    const path = join(dir, 'devices.json')
    const registry = await DeviceRegistry.open(path)
    const device = { id: 'a'.repeat(22), pub: 'p'.repeat(43), name: 'Phone', tiers: ['read'] as const, pushKey: 'k', kid: 1, createdAt: 1, lastSeenAt: null }
    await registry.add(device)
    await registry.add({ ...device, id: 'b'.repeat(22) })
    await registry.revoke('b'.repeat(22), 5)
    const again = await DeviceRegistry.open(path)
    assert.deepEqual(again.list().map(d => d.id), ['a'.repeat(22)])
    assert.equal(again.isRevoked('b'.repeat(22)), true)
    assert.equal((await stat(path)).mode & 0o777, 0o600)
    await writeFile(path, '{broken')
    await assert.rejects(DeviceRegistry.open(path), /is not valid/)
  })

  test('holds at eight phones', async () => {
    const registry = await DeviceRegistry.open(join(dir, 'devices.json'))
    for (let i = 0; i < 8; i++) await registry.add({ id: String(i).repeat(22), pub: 'p', name: 'n', tiers: [], pushKey: 'k', kid: 1, createdAt: 1, lastSeenAt: null })
    await assert.rejects(registry.add({ id: 'z'.repeat(22), pub: 'p', name: 'n', tiers: [], pushKey: 'k', kid: 1, createdAt: 1, lastSeenAt: null }), /most devices/)
  })
})

describe('event ring', () => {
  test('numbers events from one and gives back what a phone missed', () => {
    const ring = new EventRing({ epoch: 'e1' })
    ring.append('lead', 1); ring.append('lead', 2); ring.append('lead', 3)
    const read = ring.read('e1', 1)
    assert.ok(read.ok)
    assert.deepEqual(read.events.map(e => e.seq), [2, 3])
    assert.deepEqual(ring.read('e1', 3), { ok: true, events: [] })
  })

  test('resets on a different epoch, a number from the future, or a gap beyond the buffer', () => {
    const ring = new EventRing({ epoch: 'e1', maxEvents: 2 })
    for (let i = 0; i < 5; i++) ring.append('lead', i)
    assert.deepEqual(ring.read('other', 4), { ok: false })
    assert.deepEqual(ring.read('e1', 99), { ok: false })
    assert.deepEqual(ring.read('e1', 2), { ok: false })
    assert.ok(ring.read('e1', 3).ok)
  })

  test('trims by size as well as count, keeping at least the newest', () => {
    const ring = new EventRing({ epoch: 'e1', maxBytes: 100 })
    ring.append('lead', 'x'.repeat(60)); ring.append('lead', 'y'.repeat(60))
    const read = ring.read('e1', 1)
    assert.ok(read.ok)
    assert.equal(read.events.length, 1)
    assert.equal(ring.read('e1', 0).ok, false)
  })
})

describe('the LAN link', () => {
  let service: PhoneLinkService
  const calls: { method: string; params: unknown }[] = []

  const start = async (extra: Partial<Parameters<typeof PhoneLinkService.start>[0]> = {}) => {
    service = await PhoneLinkService.start({
      dir, policy, host: '127.0.0.1', includeLoopback: true, name: 'Test desk', confirmTimeoutMs: 400,
      call: async (method, params) => {
        calls.push({ method, params })
        if (method === 'lead/thread/send' && (params as { text?: string })?.text === 'boom') throw new PhoneCallError('leadUnavailable', 'The Lead is not running.')
        return { echoed: method }
      },
      ...extra,
    })
    return service
  }
  afterEach(async () => { calls.length = 0; await service?.close() })

  // A phone dropped because Mobile was switched off could only say the computer was asleep or offline.
  test('a phone is told why the desk dropped it: Mobile switched off, or the desk closing', async () => {
    const { default: WebSocket } = await import('ws')
    const dropped = async (close: (service: PhoneLinkService) => unknown) => {
      const running = await start()
      const socket = new WebSocket(`ws://127.0.0.1:${running.port}/phone`)
      await new Promise<void>((resolve, reject) => { socket.once('open', () => resolve()); socket.once('error', reject) })
      const closed = new Promise<[number, string]>(resolve => socket.once('close', (code, reason) => resolve([code, reason.toString()])))
      await close(running)
      const answer = await closed
      await running.close()
      return answer
    }
    assert.deepEqual(await dropped(service => service.close('mobile-off')), [1001, 'mobile-off'])
    assert.deepEqual(await dropped(service => service.close()), [1001, 'desk-closed'])
    // The reason a seal gave stands when the close that follows names none.
    assert.deepEqual(await dropped(service => { service.seal('mobile-off'); return service.close() }), [1001, 'mobile-off'])
  })

  test('a restarted desk listens where its paired phones last found it, or anywhere free when that is taken', async () => {
    const first = (await start()).port
    await service.close()
    assert.equal((await start()).port, first)
    const moved = await PhoneLinkService.start({ dir, policy, host: '127.0.0.1', call: async () => null })
    try { assert.notEqual(moved.port, first) } finally { await moved.close() }
  })

  const pair = async (name = 'Jane’s phone') => {
    const code = service.createPairingCode()
    const phone = await PhoneSim.fromCode(code.url)
    assert.equal(phone.offer!.deskPub, service.deskPub)
    await phone.open(service.port, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, name)
    return phone
  }
  const allowNext = async (tiers?: Parameters<PhoneLinkService['allow']>[1]) => {
    for (let i = 0; i < 100 && service.pending().length === 0; i++) await new Promise(r => setTimeout(r, 10))
    const [request] = service.pending()
    assert.ok(request, 'a phone is waiting to be allowed')
    assert.ok(service.allow(request.id, tiers))
    return request
  }

  test('the pairing code carries the desk key, the enrol secret and where to connect', async () => {
    await start()
    const { offer } = service.createPairingCode()
    assert.equal(offer.deskPub, service.deskPub)
    assert.equal(offer.name, 'Test desk')
    assert.ok(offer.lan!.some(a => a.host === '127.0.0.1' && a.port === service.port))
    assert.ok(offer.exp > Date.now() / 1000)
  })

  test('the welcome says what the desk runs on, in a word the phone has, and leaves it out for any other platform', async () => {
    for (const [node, word] of [['darwin', 'mac'], ['win32', 'windows'], ['linux', 'linux'], ['freebsd', undefined]] as const) {
      await start({ platform: node })
      const phone = await pair()
      await allowNext()
      const enrolled = await phone.next(m => m.t === 'enroll.ok')
      assert.equal(enrolled.platform, word, `${node} pairs as ${word}`)
      assert.ok(EnrollOk.safeParse(enrolled).success)
      phone.close()
      // A later sign-in says it again, so a phone that paired before the desk said it learns it.
      const back = await PhoneSim.create(phone.key)
      await back.open(service.port, service.deskPub)
      await back.auth()
      const signedIn = await back.next(m => m.t === 'auth.ok')
      assert.equal(signedIn.platform, word, `${node} signs in as ${word}`)
      assert.equal('platform' in signedIn, word !== undefined)
      assert.ok(AuthOk.safeParse(signedIn).success)
      back.close()
      await service.close()
    }
    assert.equal(deskPlatform(process.platform) !== undefined, ['darwin', 'win32', 'linux'].includes(process.platform))
    assert.equal(AuthOk.safeParse({ t: 'auth.ok', platform: 'amiga', epoch: 'e', seq: 0 }).success, false)
  })

  test('a new phone waits for the person, then is in', async () => {
    await start()
    const phone = await pair()
    const request = await allowNext()
    assert.equal(request.name, 'Jane’s phone')
    const ok = await phone.next(m => m.t === 'enroll.ok')
    assert.equal(ok.deviceId, phone.id)
    assert.equal(ok.epoch, service.ring.epoch)
    assert.equal(service.devices().length, 1)
    assert.deepEqual(service.devices()[0]!.tiers, ['read', 'run'])
    assert.equal(service.pending().length, 0)
    const reply = await phone.request('lead/thread/read')
    assert.deepEqual(reply.result, { echoed: 'lead/thread/read' })
    phone.close()
  })

  test('a phone gets well-formed JSON even when text has a lone surrogate', async () => {
    await start({ call: async () => ({
      nested: { ['key\ud83d']: 'before\ud83dafter' },
      list: ['\udc00', '😺', String.raw`\ud83d`, '\\\ud83d'],
    }) })
    const phone = await pair()
    try {
      await allowNext()
      assert.deepEqual((await phone.request('lead/thread/read')).result, {
        nested: { 'key�': 'before�after' },
        list: ['�', '😺', String.raw`\ud83d`, '\\�'],
      })
    } finally { phone.close() }
  })

  test('a phone that leaves is last seen when it left, not when it signed in', async () => {
    let t = 1_000_000
    await start({ now: () => t })
    const phone = await pair()
    await allowNext()
    await phone.next(m => m.t === 'enroll.ok')
    assert.equal(service.devices()[0]!.lastSeenAt, 1_000_000)
    t += 3_600_000
    phone.close()
    for (let i = 0; i < 200 && service.devices()[0]!.lastSeenAt !== t; i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(service.devices()[0]!.lastSeenAt, t)
  })

  test('the answer no turns the phone away, and so does silence', async () => {
    await start()
    const refused = await pair()
    for (let i = 0; i < 100 && service.pending().length === 0; i++) await new Promise(r => setTimeout(r, 10))
    assert.ok(service.deny(service.pending()[0]!.id))
    assert.equal((await refused.next(m => m.t === 'error')).code, 4401)
    assert.equal((await refused.closedWith()).code, 4401)
    const silent = await pair()
    assert.equal((await silent.next(m => m.t === 'error', 3000)).code, 4401)
    assert.equal(service.devices().length, 0)
  })

  test('a pairing code works once', async () => {
    await start()
    const code = service.createPairingCode()
    const changes: { change: PhoneLinkChange; used: readonly string[]; pending: number }[] = []
    service.onChange(change => changes.push({ change, used: service.usedCodes(), pending: service.pending().length }))
    assert.deepEqual(service.usedCodes(), [])
    const first = await PhoneSim.fromCode(code.url)
    await first.open(service.port, service.deskPub)
    await first.enroll(first.offer!.enroll)
    await allowNext()
    // The code is spent when the phone shows it, and said so before "Allow this phone?" is asked.
    assert.deepEqual(changes.slice(0, 2), [{ change: 'codes', used: [code.id], pending: 0 }, { change: 'pending', used: [code.id], pending: 1 }])
    await first.next(m => m.t === 'enroll.ok')
    const second = await PhoneSim.fromCode(code.url)
    await second.open(service.port, service.deskPub)
    await second.enroll(second.offer!.enroll)
    assert.equal((await second.next(m => m.t === 'error')).code, 4401)
    assert.equal(service.devices().length, 1)
    assert.deepEqual(service.usedCodes(), [code.id])
    assert.equal(changes.filter(({ change }) => change === 'codes').length, 1)
  })

  test('a new pairing code ends the older one, tells the window, and leaves a phone already asking alone', async () => {
    await start()
    const changes: PhoneLinkChange[] = []
    service.onChange(change => changes.push(change))
    const older = service.createPairingCode()
    assert.deepEqual(changes, [])
    const shown = service.createPairingCode()
    assert.deepEqual(changes, ['codes'])
    assert.deepEqual(service.replacedCodes(), [older.id])
    const waiting = await PhoneSim.fromCode(shown.url)
    await waiting.open(service.port, service.deskPub)
    await waiting.enroll(waiting.offer!.enroll)
    for (let i = 0; i < 100 && service.pending().length === 0; i++) await new Promise(r => setTimeout(r, 10))
    // The phone already showed its code, so a newer one has nothing of it to retire and its question stays.
    changes.length = 0
    const newest = service.createPairingCode()
    assert.equal(service.pending().length, 1)
    assert.deepEqual(changes, [])
    assert.deepEqual(service.replacedCodes(), [older.id])
    await allowNext()
    await waiting.next(m => m.t === 'enroll.ok')
    // The retired code is refused; the live one pairs.
    const stale = await PhoneSim.fromCode(older.url)
    await stale.open(service.port, service.deskPub)
    await stale.enroll(stale.offer!.enroll)
    assert.equal((await stale.next(m => m.t === 'error')).code, 4401)
    const good = await PhoneSim.fromCode(newest.url)
    await good.open(service.port, service.deskPub)
    await good.enroll(good.offer!.enroll)
    await allowNext()
    await good.next(m => m.t === 'enroll.ok')
    assert.equal(service.devices().length, 2)
  })

  test('media goes to the connection a phone has now, outside the JSON lane, and nowhere without one', async () => {
    await start()
    const phone = await pair()
    await allowNext()
    await phone.next(m => m.t === 'enroll.ok')
    assert.equal(service.connection(phone.id)?.route, 'nearby')
    assert.equal(typeof service.connection(phone.id)?.pressure, 'number')
    assert.equal(service.sendMedia(phone.id, Uint8Array.of(1, 2, 3)), true)
    assert.deepEqual([...(await phone.mediaCount(1))[0]!], [1, 2, 3])
    // The phone comes back on a new connection before the old one has gone: media follows it there.
    const back = await PhoneSim.create(phone.key)
    await back.open(service.port, service.deskPub)
    await back.auth()
    await back.next(m => m.t === 'auth.ok')
    assert.equal(service.sendMedia(phone.id, Uint8Array.of(4)), true)
    assert.deepEqual([...(await back.mediaCount(1))[0]!], [4])
    assert.equal(phone.media.length, 1)
    assert.ok(await back.request('lead/thread/read'))
    back.close(); phone.close()
    for (let i = 0; i < 100 && service.connection(phone.id); i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(service.connection(phone.id), null)
    assert.equal(service.sendMedia(phone.id, Uint8Array.of(5)), false)
    assert.equal(service.sendMedia('unknown-device', Uint8Array.of(5)), false)
  })

  test('a known phone signs in with its key, and a wrong key is refused', async () => {
    await start()
    const phone = await pair()
    await allowNext()
    const enrolled = await phone.next(m => m.t === 'enroll.ok')
    phone.close()
    const back = await PhoneSim.create(phone.key)
    await back.open(service.port, service.deskPub)
    await back.auth()
    const ok = await back.next(m => m.t === 'auth.ok')
    assert.equal(ok.epoch, service.ring.epoch)
    // A phone paired before it kept its push key gets the same one again on every sign-in.
    assert.equal(ok.pushKey, enrolled.pushKey)
    assert.equal(ok.kid, enrolled.kid)
    const stranger = await PhoneSim.create()
    await stranger.open(service.port, service.deskPub)
    await stranger.send({ t: 'auth', dev: phone.id, sig: b64u(new Uint8Array(64)) })
    assert.equal((await stranger.next(m => m.t === 'error')).code, 4401)
    const unknown = await PhoneSim.create()
    await unknown.open(service.port, service.deskPub)
    await unknown.auth()
    assert.equal((await unknown.next(m => m.t === 'error')).code, 4401)
    back.close()
  })

  describe('refused attempts', () => {
    const settle = async (service: PhoneLinkService, count: number) => {
      for (let i = 0; i < 100 && service.refusals().length < count; i++) await new Promise(r => setTimeout(r, 10))
    }
    const enrollWith = async (url: string, name: string) => {
      const phone = await PhoneSim.fromCode(url)
      await phone.open(service.port, service.deskPub)
      await phone.enroll(phone.offer!.enroll, name)
      return phone
    }

    test('a device that is not paired is recorded, and told only that it is not paired', async () => {
      await start()
      const changes: PhoneLinkChange[] = []
      service.onChange(change => changes.push(change))
      const stranger = await PhoneSim.create()
      await stranger.open(service.port, service.deskPub)
      await stranger.auth()
      const error = await stranger.next(m => m.t === 'error')
      assert.equal(error.reason, 'not-paired')
      await settle(service, 1)
      assert.deepEqual(service.refusals().map(({ reason, name }) => ({ reason, name })), [{ reason: 'not-paired', name: null }])
      assert.ok(changes.includes('refusals'))
    })

    test('a code that was replaced or already used is recorded with the name the phone gave, and the phone is told only "rejected"', async () => {
      await start()
      const older = service.createPairingCode()
      const live = service.createPairingCode()
      const stale = await enrollWith(older.url, 'Jane Doe’s phone')
      assert.equal((await stale.next(m => m.t === 'error')).reason, 'code-rejected')
      const first = await enrollWith(live.url, 'First phone')
      await allowNext()
      await first.next(m => m.t === 'enroll.ok')
      // Pairing clears the notice, so the second attempt starts a fresh one.
      assert.deepEqual(service.refusals(), [])
      const again = await enrollWith(live.url, 'Jane Doe’s tablet')
      assert.equal((await again.next(m => m.t === 'error')).reason, 'code-rejected')
      await settle(service, 1)
      assert.deepEqual(service.refusals().map(({ reason, name }) => ({ reason, name })), [{ reason: 'code-used', name: 'Jane Doe’s tablet' }])
    })

    test('an expired code is recorded as expired', async () => {
      let t = 1_000_000
      await start({ now: () => t })
      const code = service.createPairingCode(60)
      t += 61_000
      await enrollWith(code.url, 'Jane Doe’s phone')
      await settle(service, 1)
      assert.deepEqual(service.refusals().map(({ reason }) => reason), ['code-expired'])
    })

    test('a removed phone and a wrong key are recorded', async () => {
      await start()
      const phone = await pair()
      await allowNext()
      await phone.next(m => m.t === 'enroll.ok')
      const wrong = await PhoneSim.create()
      await wrong.open(service.port, service.deskPub)
      await wrong.send({ t: 'auth', dev: phone.id, sig: b64u(new Uint8Array(64)) })
      assert.equal((await wrong.next(m => m.t === 'error')).code, 4401)
      await service.revoke(phone.id)
      const back = await PhoneSim.create(phone.key)
      await back.open(service.port, service.deskPub)
      await back.auth()
      assert.equal((await back.next(m => m.t === 'error')).reason, 'removed')
      await settle(service, 2)
      assert.deepEqual(service.refusals().map(({ reason }) => reason), ['removed', 'unknown-key'])
    })

    test('the list is capped, folds repeats, expires and keeps no code, key or address', async () => {
      let t = 5_000_000
      await start({ now: () => t })
      // Seven codes in a row: each retires the one before, so the first six are dead when their phones show them.
      const codes = Array.from({ length: 7 }, () => service.createPairingCode())
      const secrets = codes.flatMap(code => [code.url, code.offer.enroll])
      for (let i = 0; i < 6; i++) {
        const phone = await enrollWith(codes[i]!.url, `Phone ${i}\u0007  ${'x'.repeat(60)}`)
        await phone.next(m => m.t === 'error')
        t += 1000
      }
      const list = service.refusals()
      assert.equal(list.length, 5)
      assert.equal(list[0]!.at > list[4]!.at, true)
      assert.equal(list.some(entry => entry.name?.startsWith('Phone 0')), false)
      assert.ok(list.every(entry => entry.name === null || (entry.name.length <= 40 && !/[\u0000-\u001f]/.test(entry.name))))
      const text = JSON.stringify(list)
      for (const secret of secrets) assert.equal(text.includes(secret), false)
      assert.equal(text.includes('127.0.0.1'), false)
      assert.equal(text.includes(service.deskPub), false)
      assert.deepEqual(Object.keys(list[0]!).sort(), ['at', 'name', 'reason'])
      t += 10 * 60_000 + 1
      assert.deepEqual(service.refusals(), [])
    })

    test('a code the desk never issued records no name and says so apart from an expired one', async () => {
      await start()
      const code = service.createPairingCode()
      // A secret the desk never issued: the same shape, different bytes.
      const phone = await PhoneSim.fromCode(code.url)
      await phone.open(service.port, service.deskPub)
      await phone.enroll('A'.repeat(22), 'Mallory “the desk”')
      assert.equal((await phone.next(m => m.t === 'error')).reason, 'code-rejected')
      await settle(service, 1)
      assert.deepEqual(service.refusals().map(({ reason, name }) => ({ reason, name })), [{ reason: 'code-unknown', name: null }])
    })

    test('a full desk is recorded as full, with the name the phone gave', async () => {
      await start()
      for (let i = 0; i < 8; i++) {
        const phone = await pair(`Phone ${i}`)
        await allowNext()
        await phone.next(m => m.t === 'enroll.ok')
      }
      const code = service.createPairingCode()
      const ninth = await enrollWith(code.url, 'Ninth phone')
      await ninth.next(m => m.t === 'error')
      await settle(service, 1)
      assert.deepEqual(service.refusals().map(({ reason, name }) => ({ reason, name })), [{ reason: 'desk-full', name: 'Ninth phone' }])
    })

    test('names lose bidi, zero-width, combining and double-quote characters on the way in', async () => {
      await start()
      const older = service.createPairingCode()
      service.createPairingCode()
      await enrollWith(older.url, 'Jane\u202e Doe\u200b “x” "y" «z» Jane’s')
      await settle(service, 1)
      const [entry] = service.refusals()
      assert.equal(entry!.name, "Jane Doe 'x' 'y' 'z' Jane’s")
    })

    test('attempts past the cap are counted, not lost without a trace', async () => {
      let t = 9_000_000
      await start({ now: () => t })
      const codes = Array.from({ length: 9 }, () => service.createPairingCode())
      for (let i = 0; i < 8; i++) {
        const phone = await enrollWith(codes[i]!.url, `Phone ${i}`)
        await phone.next(m => m.t === 'error')
        t += 1000
      }
      assert.equal(service.refusals().length, 5)
      assert.equal(service.refusalsMore(), 3)
      t += 10 * 60_000
      assert.equal(service.refusalsMore(), 0)
    })

    test('expiry tells listeners, and the timer ends with the list', async () => {
      let t = 7_000_000
      await start({ now: () => t })
      const code = service.createPairingCode()
      service.createPairingCode()
      const changes: PhoneLinkChange[] = []
      const recorded = new Promise<void>(resolve => service.onChange(change => { changes.push(change); if (change === 'refusals') resolve() }))
      mock.timers.enable({ apis: ['setTimeout'] })
      try {
        const phone = await PhoneSim.fromCode(code.url)
        await phone.open(service.port, service.deskPub)
        await phone.enroll(phone.offer!.enroll, 'Jane Doe’s phone')
        await recorded
        assert.equal(service.refusals().length, 1)
        t += 10 * 60_000
        mock.timers.tick(10 * 60_000 + 100)
        assert.deepEqual(changes, ['refusals', 'refusals'])
        assert.deepEqual(service.refusals(), [])
      } finally { mock.timers.reset() }
    })

    test('a refusal that lands after the desk is sealed is neither kept nor announced', async () => {
      await start()
      const code = service.createPairingCode()
      service.createPairingCode()
      const phone = await PhoneSim.fromCode(code.url)
      await phone.open(service.port, service.deskPub)
      const changes: PhoneLinkChange[] = []
      service.onChange(change => changes.push(change))
      service.seal()
      await phone.enroll(phone.offer!.enroll, 'Jane Doe’s phone').catch(() => undefined)
      await new Promise(r => setTimeout(r, 100))
      assert.deepEqual(service.refusals(), [])
      assert.equal(changes.includes('refusals'), false)
    })

    test('the dropped count has a hard cap that a flood cannot pass', async () => {
      let t = 3_000_000
      await start({ now: () => t })
      for (let i = 0; i < 1010; i++) { service.recordRefusal('not-paired', `Device ${i}`); t += 1 }
      assert.equal(service.refusals().length, 5)
      assert.equal(service.refusalsMore(), 999)
    })

    test('the count expires on the timer of whichever is oldest, the kept line or the counted attempt', async () => {
      let t = 4_000_000
      const start0 = t
      await start({ now: () => t })
      mock.timers.enable({ apis: ['setTimeout'] })
      try {
        // Six attempts: the first falls off the list and is only counted, and it is older than every line kept.
        for (let i = 0; i < 6; i++) { service.recordRefusal('not-paired', `Device ${i}`); t += 1000 }
        assert.equal(service.refusalsMore(), 1)
        const changes: PhoneLinkChange[] = []
        service.onChange(change => changes.push(change))
        t = start0 + 10 * 60_000
        mock.timers.tick(10 * 60_000)
        assert.equal(service.refusalsMore(), 0)
        assert.equal(service.refusals().length, 5)
        assert.deepEqual(changes, ['refusals'])
      } finally { mock.timers.reset() }
    })

    test('a Vietnamese name survives whole, even decomposed, and a run of stacked combining marks is cut', async () => {
      await start()
      const older = service.createPairingCode()
      service.createPairingCode()
      await enrollWith(older.url, 'Nguye\u0302\u0303n Va\u0306n ' + 'a\u0301'.repeat(1) + 'z' + '\u0300\u0301\u0302\u0303\u0304\u0305')
      await settle(service, 1)
      assert.equal(service.refusals()[0]!.name, 'Nguyễn Văn áz\u0300\u0301')
    })

    test('the same kind from the same name moves up rather than adding a line', async () => {
      await start()
      const code = service.createPairingCode()
      service.createPairingCode()
      await enrollWith(code.url, 'Jane Doe’s phone')
      await settle(service, 1)
      await enrollWith(code.url, 'Jane Doe’s phone')
      await new Promise(r => setTimeout(r, 100))
      assert.equal(service.refusals().length, 1)
    })
  })

  test('only what the table lists is answered, each at its tier', async () => {
    await start()
    const phone = await pair()
    await allowNext(['read'])
    await phone.next(m => m.t === 'enroll.ok')
    assert.equal((await phone.request('lead/settings/update', {})).error.code, 'notOnPhoneSurface')
    assert.equal((await phone.request('flow/start-goal', {})).error.code, 'notOnPhoneSurface')
    assert.equal((await phone.request('lead/thread/send', { text: 'hi' })).error.code, 'tierNotGranted')
    assert.equal((await phone.request('lead/card/decide', {})).error.code, 'tierNotGranted')
    assert.equal((await phone.request('__proto__')).error.code, 'notOnPhoneSurface')
    assert.equal((await phone.request('constructor')).error.code, 'notOnPhoneSurface')
    assert.deepEqual(calls, [])
    phone.close()
  })

  test('a call that fails tells the phone why', async () => {
    await start()
    const phone = await pair()
    await allowNext()
    await phone.next(m => m.t === 'enroll.ok')
    const reply = await phone.request('lead/thread/send', { text: 'boom' })
    assert.equal(reply.ok, false)
    assert.equal(reply.error.code, 'leadUnavailable')
    phone.close()
  })

  test('nothing is answered before the phone signs in, and silence ends the session', async () => {
    await start({ confirmTimeoutMs: 100 })
    const silent = await PhoneSim.create()
    await silent.open(service.port, service.deskPub)
    await silent.send({ t: 'req', id: '1', method: 'lead/thread/read' })
    assert.equal((await silent.closedWith()).code, 4400)
    assert.deepEqual(calls, [])
  })

  test('a replayed or out-of-order frame ends the session', async () => {
    await start()
    const phone = await pair()
    await allowNext()
    await phone.next(m => m.t === 'enroll.ok')
    const frame = await phone.session!.sealJson({ t: 'ping' })
    phone.sendRaw(frame)
    await phone.next(m => m.t === 'pong')
    phone.sendRaw(frame)
    assert.equal((await phone.closedWith()).code, 4400)
  })

  test('events reach a signed-in phone live, filtered by tier, and a missed run is replayed on resume', async () => {
    await start()
    const phone = await pair()
    await allowNext(['read'])
    await phone.next(m => m.t === 'enroll.ok')
    service.publish('lead', { n: 1 })
    service.publish('secret', { n: 2 })
    service.publish('lead', { n: 3 })
    const one = await phone.next(m => m.t === 'evt')
    assert.deepEqual([one.topic, one.seq, one.data], ['lead', 1, { n: 1 }])
    const three = await phone.next(m => m.t === 'evt')
    assert.deepEqual([three.topic, three.seq], ['lead', 3])
    phone.close()

    service.publish('lead', { n: 4 })
    service.publish('lead', { n: 5 })
    const back = await PhoneSim.create(phone.key)
    await back.open(service.port, service.deskPub)
    await back.auth()
    const ok = await back.next(m => m.t === 'auth.ok')
    assert.equal(ok.seq, 5)
    await back.send({ t: 'resume', epoch: ok.epoch, after: 3 })
    const resumed = await back.next(m => m.t === 'resume.ok')
    assert.deepEqual([resumed.from, resumed.to], [4, 5])
    assert.deepEqual([(await back.next(m => m.t === 'evt')).seq, (await back.next(m => m.t === 'evt')).seq], [4, 5])
    service.publish('lead', { n: 6 })
    assert.equal((await back.next(m => m.t === 'evt')).seq, 6)
    await back.send({ t: 'resume', epoch: 'another-desk-run', after: 3 })
    const reset = await back.next(m => m.t === 'resume.reset')
    assert.equal(reset.epoch, service.ring.epoch)
    back.close()
  })

  test('a removed phone is told once, and only the phone that was removed; one still signing in is closed as before', async () => {
    await start()
    const first = await pair()
    await allowNext()
    await first.next(m => m.t === 'enroll.ok')
    const other = await pair('Second phone')
    await allowNext()
    await other.next(m => m.t === 'enroll.ok')
    // The same phone on a second connection, and one that has only said hello: neither is forgotten.
    const second = await PhoneSim.create(first.key)
    await second.open(service.port, service.deskPub)
    await second.auth()
    await second.next(m => m.t === 'auth.ok')
    assert.ok(await service.revoke(first.id))
    for (const one of [first, second]) {
      assert.equal((await one.closedWith()).code, 4423)
      assert.equal(one.inbox.filter(m => m.t === 'error').length, 1)
      assert.equal((await one.next(m => m.t === 'error')).reason, 'removed')
    }
    // The other phone hears nothing of it and goes on working.
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(other.closed, null)
    assert.equal(other.inbox.some(m => m.t === 'error'), false)
    // Removing it again has nobody left to tell.
    assert.equal(await service.revoke(first.id), false)
    other.close()
  })

  test('removing a phone ends its live session at once and it is told so when it returns', async () => {
    await start()
    const phone = await pair()
    await allowNext()
    await phone.next(m => m.t === 'enroll.ok')
    assert.ok(await service.revoke(phone.id))
    assert.equal((await phone.closedWith()).code, 4423)
    // It was told in the desk's own sealed words before the socket closed: a close code alone could be anybody's.
    assert.deepEqual(await phone.next(m => m.t === 'error'), { t: 'error', code: 4423, message: 'this phone was removed', reason: 'removed' })
    assert.deepEqual(service.refusals(), [], 'the desk removing a phone is not a sign-in it refused')
    const back = await PhoneSim.create(phone.key)
    await back.open(service.port, service.deskPub)
    await back.auth()
    assert.equal((await back.next(m => m.t === 'error')).code, 4423)
    assert.equal(service.devices().length, 0)
  })

  test('a phone that pinned a different desk key never finishes the handshake', async () => {
    await start()
    const phone = await PhoneSim.create()
    await assert.rejects(phone.open(service.port, b64u(new Uint8Array(32).fill(7))), /desk-signature|closed/)
  })

  test('the desk key and paired phones survive a restart', async () => {
    await start()
    const phone = await pair()
    await allowNext()
    await phone.next(m => m.t === 'enroll.ok')
    const deskPub = service.deskPub
    phone.close()
    await service.close()
    await start()
    assert.equal(service.deskPub, deskPub)
    const back = await PhoneSim.create(phone.key)
    await back.open(service.port, deskPub)
    await back.auth()
    const ok = await back.next(m => m.t === 'auth.ok')
    assert.equal(ok.epoch, service.ring.epoch)
    back.close()
  })

  test('changes are announced so a window can show who is waiting', async () => {
    await start()
    const seen: string[] = []
    service.onChange(change => seen.push(change))
    const phone = await pair()
    await allowNext()
    await phone.next(m => m.t === 'enroll.ok')
    assert.ok(seen.includes('pending') && seen.includes('devices'))
    phone.close()
  })
})

test('a failed registry save preserves memory and permits a later durable removal', async () => {
  const path = join(dir, 'devices.json'), registry = await DeviceRegistry.open(path)
  const device = { id: 'demo-phone', pub: 'p', name: 'Phone', tiers: ['read'] as const, pushKey: 'k', kid: 1, createdAt: 1, lastSeenAt: null }
  await registry.add(device)
  const temporary = `${path}.${process.pid}.tmp`
  await mkdir(temporary)
  await assert.rejects(registry.revoke(device.id, 2))
  assert.deepEqual(registry.get(device.id), device)
  assert.equal(registry.isRevoked(device.id), false)
  assert.deepEqual((await DeviceRegistry.open(path)).get(device.id), device)
  await rm(temporary, { recursive: true })
  await registry.revoke(device.id, 3)
  assert.equal(registry.get(device.id), null)
  assert.equal((await DeviceRegistry.open(path)).isRevoked(device.id), true)
})

test('concurrent registry additions enforce capacity at the persistence boundary', async () => {
  const registry = await DeviceRegistry.open(join(dir, 'devices.json'))
  const results = await Promise.allSettled(Array.from({ length: 9 }, (_, i) => registry.add({ id: String(i), pub: 'p', name: 'Phone', tiers: [], pushKey: 'k', kid: 1, createdAt: 1, lastSeenAt: null })))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 8)
  assert.equal(registry.list().length, 8)
})

test('an interrupted port file falls back to a valid atomic replacement', async () => {
  for (const text of ['{', 'null', '{"port":"1234"}', '{"port":70000}']) {
    await writeFile(join(dir, 'phone-port.json'), text)
    const service = await PhoneLinkService.start({ dir, policy, host: '127.0.0.1', call: async () => null })
    try {
      assert.ok(service.port > 0 && service.port < 65536)
      assert.equal(JSON.parse(await readFile(join(dir, 'phone-port.json'), 'utf8')).port, service.port)
    } finally { await service.close() }
  }
})
