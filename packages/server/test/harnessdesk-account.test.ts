import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { mkdir, mkdtemp, readFile, readdir, writeFile, rm } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { b64u, fromB64u, idFromPub, relayDeskProofMessage, verifyEd25519, webDeskLinkProofMessage, webDeskProofMessage } from '@harnessdesk/crypto'
import { parseClientMessage, type HarnessDeskAccountStatus, type HostParams } from '@harnessdesk/protocol'
import { Client, start, stop } from './fixtures/harness.js'
import { StateStore } from '../src/state.js'
import { RelayUnavailableError } from '@harnessdesk/phone-link'
import { HarnessDeskAccount, accountRefusalStatus, relayOrigin } from '../src/harnessdesk-account.js'
import { harnessDeskAccountMethods } from '../src/methods/account.js'
import { accountRecordFile, accountSecretsFile } from '../src/cloud-origin.js'

const directories: string[] = []
after(async () => { for (const dir of directories) await rm(dir, { recursive: true, force: true }) })
/** A pretend keystore holding one key: what another key sealed, it refuses. */
const keystoreWith = (key: Buffer) => ({
  protection: 'Test keystore',
  encrypt(text: string) { const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key, iv); return Buffer.concat([iv, c.update(text, 'utf8'), c.final(), c.getAuthTag()]) },
  decrypt(blob: Buffer) { const d = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12)); d.setAuthTag(blob.subarray(-16)); return Buffer.concat([d.update(blob.subarray(12, -16)), d.final()]).toString('utf8') },
})
const cipher = keystoreWith(randomBytes(32))
async function until(condition: () => Promise<boolean> | boolean) {
  const deadline = Date.now() + 2000
  while (!await condition()) {
    assert.ok(Date.now() < deadline, 'expected account work to settle')
    await new Promise(resolve => setImmediate(resolve))
  }
}
const account = { name: 'Jane Doe', email: 'jane@example.com', pictureUrl: null }
const deviceId = 'A'.repeat(22)
async function rig(options: { deskName?: string; approved?: boolean; verifyUrl?: string; plain?: boolean; pictureUrl?: string; readPicture?: (url: string) => Promise<string | undefined>; relayToken?: string | null; watchPhones?: boolean; assistants?: boolean } = {}) {
  await mkdir('scratch/desktop-sign-in', { recursive: true })
  const dir = await mkdtemp('scratch/desktop-sign-in/account-test-')
  directories.push(dir)
  const state = new StateStore(join(dir, 'state.json')); await state.load()
  const opened: string[] = []; const changes: unknown[] = []; const calls: {path: string; body: Record<string, string>}[] = []
  const timers: (() => Promise<void>)[] = []
  /** Every timer the account sets, with when it is due on the test's clock, until it runs or is cleared. */
  const scheduled: { fn: () => Promise<void>; at: number; ms: number }[] = []
  let now = 1_000_000
  const faults = new Map<string, number | 'offline' | Error>()
  const faultHeaders = new Map<string, Record<string, string>>()
  const oneFault = new Set<string>()
  let pollDeskId: string | undefined
  let lostDeleteReply: 'offline' | 500 | undefined
  let cloudRevoked = false
  let nickname: string | null = null
  let profileOwner = 'account-jane'
  let accountId: string | undefined
  let approved = options.approved ?? false; let denied = false; let name = 'Studio Mac'; let deskId = ''; let revoked = false
  /** The record the fake account approved: the key's own id unless a test says it reused another (`reuseRecord`). */
  const recordId = () => pollDeskId ?? deskId
  let waitPath: string | null = null; let releasePath: (() => void) | null = null; let requestWait: Promise<void> | null = null
  let refuse = false; let deferPoll: (() => void) | null = null; let pollWait: Promise<void> | null = null
  let noBrowser = false
  let heldOpens: Array<{ url: string, resolve: () => void, reject: (error: Error) => void }> | undefined
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input)); const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, string>
    calls.push({ path: url.pathname, body })
    if (url.pathname === waitPath && requestWait) { const waiting = requestWait; requestWait = null; await waiting }
    const fault = faults.get(url.pathname)
    if (oneFault.delete(url.pathname)) faults.delete(url.pathname)
    if (fault === 'offline') throw new Error('offline')
    if (fault instanceof Error) throw fault
    if (fault) return Response.json({ error: { code: 'fake_failure' } }, { status: fault, headers: faultHeaders.get(url.pathname) })
    if (url.pathname === '/v1/desk/challenge') return Response.json({ challenge: 'A'.repeat(43), expiresAt: 99999 })
    if (url.pathname === '/v1/desk-link/start') {
      deskId = await idFromPub(fromB64u(body.deskPub!))
      // The proof always names the key's own id; `replaces` is only the earlier record the desk asks the account to reuse.
      assert.equal(await verifyEd25519(fromB64u(body.deskPub!), fromB64u(body.sig!), webDeskLinkProofMessage(deskId, body.challenge!)), true)
      name = body.name!
      return Response.json({ userCode: 'ABCD-EFGH', pollSecret: 'p'.repeat(43), verifyUrl: options.verifyUrl ?? 'https://cloud.example.com/link#code=ABCD-EFGH', expiresAt: 99999, intervalSeconds: 3 })
    }
    if (url.pathname === '/v1/desk-link/poll') {
      if (pollWait) { const waiting = pollWait; pollWait = null; await waiting }
      return Response.json({ status: denied ? 'denied' : approved ? 'approved' : 'pending', ...(approved ? { deskId: pollDeskId ?? deskId } : {}) })
    }
    if (url.pathname === '/v1/desk/session') {
      if (!approved || cloudRevoked) return Response.json({ error: { code: 'unauthorized' } }, { status: 401 })
      // A desk on a reused record names it, and signs for it with the key that record now holds.
      const sessionDesk = body.deskId ?? await idFromPub(fromB64u(body.deskPub!))
      assert.equal(sessionDesk, recordId())
      assert.equal(await verifyEd25519(fromB64u(body.deskPub!), fromB64u(body.sig!), webDeskProofMessage(sessionDesk, body.challenge!)), true)
      return Response.json({ deskToken: 'fake-desk-session', expiresAt: Math.max(99999, Math.floor(now / 1000) + 3600), relayUrl: 'wss://relay.example.com',
        ...(options.relayToken === null ? {} : { relayToken: options.relayToken ?? 'fake-relay-session' }) })
    }
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fake-desk-session')
    if (refuse) return Response.json({ error: { code: 'unauthorized' } }, { status: 401 })
    if (url.pathname === '/v1/account/profile') { nickname = body.nickname ?? null; return Response.json({ ...account, id: profileOwner, nickname }) }
    if (url.pathname === '/v1/desk/account') return Response.json({ account: { ...account, id: accountId ?? (nickname ? 'account-jane' : undefined), ...(nickname ? { nickname } : {}), pictureUrl: options.pictureUrl ?? null }, desk: { deskId: recordId(), name }, phones: revoked ? [] : [{ deviceId, name: 'Phone', lastSeenAt: null }], ...(options.assistants === undefined ? {} : { assistants: options.assistants }) })
    if (url.pathname === '/v1/invites') {
      // The account takes an invite with nothing in it, as a phone's has always been asked, or one that says it is a
      // browser's and no more, or an assistant's where it said that it makes those. Anything else it refuses, as the service does a body it does not know.
      const said = JSON.stringify(body)
      if (said !== '{}' && said !== '{"kind":"browser"}' && !(options.assistants === true && said === '{"kind":"assistant"}')) return Response.json({ error: { code: 'bad_request' } }, { status: 400 })
      return Response.json({ inviteId: 'invite-id', token: 'i'.repeat(43), expiresAt: 99999 })
    }
    if (url.pathname === '/v1/push/send') return Response.json({ status: 'sent', apnsId: 'apns-1' })
    if (url.pathname === '/v1/desk/rename') { name = body.name!; return Response.json({ deskId, name }) }
    if (url.pathname === '/v1/links/revoke') {
      assert.equal(body.deskId, recordId())
      if (revoked) return Response.json({ error: { code: 'not_found' } }, { status: 404 })
      revoked = true; return Response.json({ ok: true })
    }
    if (url.pathname === '/v1/account/delete') {
      if (cloudRevoked) return Response.json({ error: { code: 'unauthorized' } }, { status: 401 })
      cloudRevoked = true
      if (lostDeleteReply === 'offline') throw new Error('fake response lost after commit')
      if (lostDeleteReply === 500) return Response.json({ error: { code: 'fake_response_lost' } }, { status: 500 })
      return Response.json({ ok: true })
    }
    if (url.pathname === '/v1/desks/revoke') { assert.equal(body.deskId, recordId()); cloudRevoked = true; return Response.json({ ok: true }) }
    throw new Error('unexpected fake route')
  }
  const service = new HarnessDeskAccount({ state, deskName: options.deskName, readPicture: options.readPicture, cipher: options.plain ? undefined : cipher, cloudUrl: 'https://cloud.example.com', fetch: request, openExternal: async (url: string) => { if (heldOpens) return new Promise<void>((resolve, reject) => { heldOpens!.push({ url, resolve, reject }) }); if (noBrowser) throw new Error('no browser'); opened.push(url) }, changed: (status: unknown) => changes.push(status), now: () => now,
    setTimer: (fn: () => Promise<void>, ms: number) => { timers.push(fn); scheduled.push({ fn, at: now + ms, ms }); return fn },
    clearTimer: (timer: unknown) => { const at = scheduled.findIndex(one => one.fn === timer); if (at >= 0) scheduled.splice(at, 1) } })
  /** Moves the test's clock on by `ms`, running each timer that falls due on the way, in order, as it comes due. */
  const advance = async (ms: number) => {
    const end = now + ms
    for (;;) {
      const next = scheduled.filter(one => one.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      scheduled.splice(scheduled.indexOf(next), 1)
      const ran = timers.indexOf(next.fn)
      if (ran >= 0) timers.splice(ran, 1)
      now = Math.max(now, next.at)
      await next.fn()
    }
    now = end
  }
  if (options.watchPhones !== false) service.watchPhones(true)
  return { service, setAccountId: (id: string) => { accountId = id }, faultOnce: (path: string, status: number) => { faults.set('/v1' + path, status); oneFault.add('/v1' + path) }, setProfileOwner: (id: string) => { profileOwner = id }, setRemoteNickname: (value: string | null) => { nickname = value }, clearFault: (path: string) => { faults.delete('/v1' + path); faultHeaders.delete('/v1' + path) }, loseDeleteReply: (failure: 'offline' | 500) => { lostDeleteReply = failure }, fault: (path: string, status: number | 'offline' | Error, headers?: Record<string, string>) => { faults.set('/v1' + path, status); if (headers) faultHeaders.set('/v1' + path, headers); else faultHeaders.delete('/v1' + path) }, wrongDesk: () => { pollDeskId = 'B'.repeat(21) + 'A' }, reuseRecord: (id: string | undefined) => { pollDeskId = id }, unrevoke: () => { cloudRevoked = false }, setPictureUrl: (url: string | undefined) => { options.pictureUrl = url }, setNow: (value: number) => { now = value }, advance, scheduled, state, request, cipher, opened, changes, calls, dir, timers, holdRequest: (path: string) => { waitPath = path; requestWait = new Promise<void>(r => { releasePath = r }); return () => releasePath!() }, noBrowser: (value: boolean) => { noBrowser = value }, holdOpens: (list: Array<{ url: string, resolve: () => void, reject: (error: Error) => void }>) => { heldOpens = list }, approve: () => { approved = true }, deny: () => { denied = true }, refuse: () => { refuse = true }, holdPoll: () => { pollWait = new Promise<void>(r => { deferPoll = r }); return () => deferPoll!() } }
}

test('browser sign-in shows matching code, proves key, polls, and persists only encrypted secrets', async () => {
  const r = await rig()
  const pending = await r.service.signIn()
  assert.equal(pending.status, 'pending'); assert.equal(pending.pending?.userCode, 'ABCD-EFGH')
  assert.equal(JSON.stringify(pending).includes('pollSecret'), false)
  assert.deepEqual(r.opened, ['https://cloud.example.com/link#code=ABCD-EFGH'])
  r.approve(); await r.timers.shift()!()
  const signedIn = await r.service.status()
  assert.equal(signedIn.status, 'signedIn'); assert.deepEqual(signedIn.account, account)
  const files = (await readdir(r.dir)).filter(file => file.endsWith('.sealed'))
  assert.equal(files.length, 1)
  // The file a launcher looks for to keep a desk on the service it is signed in to (`accountCloudUrl`).
  assert.equal(join(r.dir, files[0]!), accountSecretsFile(r.dir, 'https://cloud.example.com'))
  const persisted = await readFile(join(r.dir, files[0]!))
  const syntheticSecrets = JSON.parse(cipher.decrypt(persisted)) as { key: string }
  assert.equal(persisted.includes(syntheticSecrets.key), false)
  assert.equal(persisted.includes(Buffer.from(fromB64u(syntheticSecrets.key))), false)
  assert.equal(persisted.includes('fake-desk-session'), false); assert.equal(persisted.includes('jane@example.com'), false)
  assert.equal(JSON.stringify(signedIn).includes('fake-desk-session'), false)
  assert.ok(r.changes.length >= 2); r.service.close()
})
test('says when the page could not be opened, keeps saying it while pending, and stops once it opens', async () => {
  const r = await rig()
  const settled = () => new Promise<void>(resolve => setImmediate(resolve))
  r.noBrowser(true)
  const pending = await r.service.signIn()
  assert.equal(pending.status, 'pending'); assert.equal(pending.pending?.verifyUrl, 'https://cloud.example.com/link#code=ABCD-EFGH')
  await settled()
  assert.equal((await r.service.status()).pending?.openFailed, true)
  assert.equal((await r.service.status()).error, undefined)
  // Polling while nobody has approved yet leaves the card as it is.
  await r.timers.shift()!()
  assert.equal((await r.service.status()).pending?.openFailed, true)
  // Trying again where there is still no browser ends as it was, and is not an error.
  await r.service.openSignIn(); await settled()
  assert.equal((await r.service.status()).pending?.openFailed, true)
  r.noBrowser(false)
  await r.service.openSignIn(); await settled()
  const opened = await r.service.status()
  assert.equal(opened.pending?.openFailed, undefined); assert.equal(opened.pending?.userCode, 'ABCD-EFGH')
  assert.deepEqual(r.opened, ['https://cloud.example.com/link#code=ABCD-EFGH'])
  r.approve(); await r.timers.shift()!()
  assert.equal((await r.service.status()).status, 'signedIn')
  r.service.close()
})

test('a page still opening holds nothing up, and only the latest attempt decides', async () => {
  const opens: Array<{ url: string, resolve: () => void, reject: (error: Error) => void }> = []
  const r = await rig()
  r.holdOpens(opens)
  const settled = () => new Promise<void>(resolve => setImmediate(resolve))
  // The opener is still waiting on the system: the card is up, and Cancel does not wait behind it.
  assert.equal((await r.service.signIn()).status, 'pending')
  await settled(); assert.equal(opens.length, 1)
  await r.service.openSignIn(); await settled(); assert.equal(opens.length, 2)
  // The newer attempt opened the page; the older one failing afterwards says nothing.
  opens[1]!.resolve(); await settled()
  opens[0]!.reject(new Error('no browser')); await settled()
  assert.equal((await r.service.status()).pending?.openFailed, undefined)
  // A failure that arrives late, after the system's own error was closed, still reaches the card.
  await r.service.openSignIn(); await settled()
  opens[2]!.reject(new Error('no browser')); await settled()
  assert.equal((await r.service.status()).pending?.openFailed, true)
  // Trying again clears the mark while the new attempt runs.
  await r.service.openSignIn(); await settled()
  assert.equal((await r.service.status()).pending?.openFailed, undefined)
  // Once signed out of the pending sign-in, a late answer changes nothing.
  assert.equal((await r.service.cancel()).status, 'signedOut')
  opens[3]!.reject(new Error('no browser')); await settled()
  assert.equal((await r.service.status()).status, 'signedOut')
  r.service.close()
})

test('turning Mobile on reads the account once, within a second, and sets nothing to read it again', async () => {
  const r = await rig({ watchPhones: false })
  try {
    await r.service.signIn(); r.approve(); await r.advance(3000)
    assert.equal((await r.service.status()).status, 'signedIn')
    assert.equal(r.scheduled.length, 0, 'with Mobile off, sign-in schedules no account read')
    const reads = () => r.calls.filter(c => c.path === '/v1/desk/account').length
    assert.equal(reads(), 1)
    r.service.watchPhones(true)
    assert.deepEqual(r.scheduled.map(one => one.ms), [1000], 'turning Mobile on reads the account within a second')
    await r.advance(1000); assert.equal(reads(), 2)
    assert.equal(r.scheduled.length, 0, 'nothing reads it again on a timer')
    r.service.watchPhones(false); r.service.watchPhones(true)
    await r.advance(1000); assert.equal(reads(), 3, 'each time Mobile is turned on, one read')
    assert.equal(r.scheduled.length, 0)
  } finally { r.service.close() }
})
test('says that the account service makes codes for assistants only while the service itself says so', async () => {
  const options: { assistants?: boolean } = {}
  const r = await rig(options)
  const again = () => new HarnessDeskAccount({ state: r.state, cipher: r.cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, changed: () => {} })
  try {
    await r.service.signIn(); r.approve(); await r.advance(3000)
    const signedIn = await r.service.status()
    assert.deepEqual([signedIn.status, 'assistants' in signedIn], ['signedIn', false], 'a service that does not say it is not one that does')
    options.assistants = false
    assert.equal('assistants' in await r.service.refreshPhones(), false)
    options.assistants = true
    assert.equal((await r.service.refreshPhones()).assistants, true)
    // Started again while the account cannot be reached: what it last said stands, as the account's name does.
    r.fault('/desk/account', 'offline')
    const offline = again(), kept = await offline.status()
    assert.deepEqual([kept.status, kept.assistants], ['signedIn', true]); offline.close()
    r.clearFault('/desk/account')
    delete options.assistants
    assert.equal('assistants' in await r.service.refreshPhones(), false, 'and it is gone at the first read that leaves it out')
    options.assistants = true
    await r.service.refreshPhones()
    assert.equal('assistants' in await r.service.signOut(), false)
  } finally { r.service.close() }
})
test('an idle signed-in desk with Mobile on asks the account nothing for an hour after its first read', async () => {
  const r = await rig()
  try {
    await r.service.signIn(); r.approve(); await r.advance(3000)
    assert.equal((await r.service.status()).status, 'signedIn')
    const requests = r.calls.length
    assert.equal(r.calls.filter(c => c.path === '/v1/desk/account').length, 1)
    // Mobile was already on; the poll it used to start read the account 60 times an hour and woke its database each time.
    await r.advance(60 * 60_000)
    assert.equal(r.calls.length, requests, 'no request at all')
    assert.equal(r.scheduled.length, 0)
    assert.equal((await r.service.status()).status, 'signedIn')
  } finally { r.service.close() }
})
test('asks for a read made before it starts share it, and an ask made while it runs gets its own', async () => {
  const r = await rig()
  try {
    await r.service.signIn(); r.approve(); await r.advance(3000)
    const reads = () => r.calls.filter(c => c.path === '/v1/desk/account').length
    assert.equal(reads(), 1)
    const together = [r.service.refreshPhones(), r.service.refreshPhones(), r.service.refreshPhones()]
    assert.equal(together[0], together[1]); assert.equal(together[1], together[2])
    await Promise.all(together)
    assert.equal(reads(), 2, 'three asks made together, one read')
    const release = r.holdRequest('/v1/desk/account')
    const first = r.service.refreshPhones()
    await until(() => reads() === 3)
    const second = r.service.refreshPhones()
    assert.notEqual(first, second)
    release(); await first; await second
    assert.equal(reads(), 4, 'a read under way may predate the reason for the next ask')
    assert.equal(r.scheduled.length, 0)
  } finally { r.service.close() }
})
test('a failed background read tries again after growing waits up to fifteen minutes, and starts over once it succeeds', async () => {
  const r = await rig({ watchPhones: false })
  try {
    await r.service.signIn(); r.approve(); await r.advance(3000)
    const reads = () => r.calls.filter(c => c.path === '/v1/desk/account').length
    r.fault('/desk/account', 'offline')
    r.service.watchPhones(true)
    const waits: number[] = []
    for (let i = 0; i < 8; i++) {
      const [next] = r.scheduled
      assert.ok(next, 'a failed read is tried again while Mobile is on')
      waits.push(next.ms / 1000)
      await r.advance(next.ms)
    }
    assert.deepEqual(waits, [1, 30, 60, 120, 240, 480, 900, 900])
    assert.equal(reads(), 9)
    r.clearFault('/desk/account')
    await r.advance(r.scheduled[0]!.ms)
    assert.equal(reads(), 10)
    assert.equal(r.scheduled.length, 0, 'a read that reaches the account sets no further read')
    // A read asked for after that fails too: the waits start again from the shortest.
    r.fault('/desk/account', 'offline')
    await assert.rejects(r.service.refreshPhones())
    assert.deepEqual(r.scheduled.map(one => one.ms), [30_000])
    // A read asked for while a retry waits, which succeeds, leaves nothing waiting.
    r.clearFault('/desk/account')
    await r.service.refreshPhones()
    assert.equal(r.scheduled.length, 0)
    // With Mobile off, a failed read is not tried again.
    r.service.watchPhones(false)
    r.fault('/desk/account', 'offline')
    await assert.rejects(r.service.refreshPhones())
    assert.equal(r.scheduled.length, 0)
  } finally { r.service.close() }
})
test('reading the phones again reads the account at once while signed in, and nothing while signed out', async () => {
  const r = await rig({ watchPhones: false })
  try {
    const reads = () => r.calls.filter(c => c.path === '/v1/desk/account').length
    assert.equal((await r.service.refreshPhones()).status, 'signedOut')
    assert.equal(reads(), 0)
    await r.service.signIn(); r.approve(); await r.timers.shift()!()
    assert.equal(reads(), 1)
    const status = await r.service.refreshPhones()
    assert.equal(reads(), 2)
    assert.equal(status.status, 'signedIn')
    assert.equal(status.phones.length, 1)
  } finally { r.service.close() }
})
test('a check that fails after Mobile is turned off does not keep retrying', async () => {
  const r = await rig({ watchPhones: false })
  try {
    await r.service.signIn(); r.approve(); await r.timers.shift()!()
    r.service.watchPhones(true)
    assert.equal(r.timers.length, 1)
    r.service.watchPhones(false)
    r.fault('/desk/account', 'offline')
    await r.timers.shift()!()
    assert.equal(r.timers.length, 0, 'the failed last check schedules no retry')
    assert.equal((await r.service.status()).status, 'signedIn')
  } finally { r.service.close() }
})
test('cancel fences a late approved poll and revokes the approved desk', async () => {
  const r = await rig(); await r.service.signIn(); r.approve()
  const release = r.holdPoll(); const polling = r.timers.shift()!(); const cancelling = r.service.cancel(); release(); await cancelling; await polling
  assert.equal((await r.service.status()).status, 'signedOut')
  assert.equal(r.calls.some(c => c.path === '/v1/desks/revoke'), true); r.service.close()
})
test('untrusted verification URL is rejected before browser opening', async () => {
  const r = await rig({ verifyUrl: 'https://attacker.example.com/link#code=ABCD-EFGH' })
  await assert.rejects(r.service.signIn(), /page|verification|cloud/i)
  assert.equal(r.opened.length, 0); r.service.close()
})
test('account keys never use the standalone plaintext credential fallback', async () => {
  const r = await rig({ plain: true })
  await assert.rejects(r.service.signIn(), /secure|encrypted|keychain/i)
  assert.equal(r.calls.length, 0); r.service.close()
})
for (const path of ['/desk/challenge', '/desk-link/start']) test(`sign-in explains service unavailability at ${path} and can retry`, async () => {
  const r = await rig()
  try {
    r.fault(path, 503)
    await assert.rejects(r.service.signIn(), { message: 'The HarnessDesk account service is unavailable. Try again later.' })
    assert.equal((await r.service.status()).status, 'signedOut')
    assert.equal(r.opened.length, 0)
    assert.equal(r.timers.length, 0)
    r.clearFault(path)
    assert.equal((await r.service.signIn()).status, 'pending')
    assert.equal(r.opened.length, 1)
  } finally { r.service.close() }
})
test('turning Reachable from your phone on reads the account within a second, since nothing was listening on the relay', async () => {
  const r = await rig()
  try {
    await r.service.signIn(); r.approve(); await r.advance(3000)
    assert.equal((await r.service.status()).status, 'signedIn')
    await r.advance(5000)
    const reads = () => r.calls.filter(c => c.path === '/v1/desk/account').length
    const before = reads()
    assert.equal(r.scheduled.length, 0)
    await r.service.setReachable(true)
    assert.deepEqual(r.scheduled.map(one => one.ms), [1000])
    await r.advance(1000); assert.equal(reads(), before + 1)
    // Saying on again, or turning it off, reads nothing.
    await r.service.setReachable(true)
    await r.service.setReachable(false)
    assert.equal(r.scheduled.length, 0)
    await r.advance(60_000); assert.equal(reads(), before + 1)
  } finally { r.service.close() }
})
test('rename, reachable preference, unlink, and sign out use this desk scope', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!()
  assert.equal((await r.service.renameDesk('Office Mac')).desk.name, 'Office Mac')
  assert.equal((await r.service.setReachable(false)).desk.reachable, false)
  assert.deepEqual((await r.service.unlinkPhone(deviceId)).phones, [])
  assert.deepEqual((await r.service.unlinkPhone(deviceId)).phones, [], 'a link already gone counts as unlinked')
  assert.equal((await r.service.signOut()).status, 'signedOut')
  assert.ok(r.calls.some(c => c.path === '/v1/desks/revoke')); r.service.close()
})
test('a sealed push goes to the account with the desk token only while signed in and reachable', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!()
  const push = { deviceId, kid: 1, nonce: 'n'.repeat(16), ciphertext: 'c'.repeat(64), priority: 'high' as const, collapse: 'abc_-1' }
  await assert.rejects(r.service.sendPush(push), /Reachable from your phone is off/)
  assert.equal(r.calls.some(c => c.path === '/v1/push/send'), false)
  await r.service.setReachable(true)
  assert.equal(await r.service.sendPush(push), 'sent')
  assert.deepEqual(r.calls.filter(c => c.path === '/v1/push/send').map(c => c.body), [push])
  // A malformed push never leaves the desk.
  await assert.rejects(r.service.sendPush({ ...push, collapse: 'not allowed!' }))
  assert.equal(r.calls.filter(c => c.path === '/v1/push/send').length, 1)
  r.fault('/push/send', 403)
  const refused = await r.service.sendPush(push).catch((error: unknown) => error)
  assert.equal(accountRefusalStatus(refused), 403)
  r.fault('/push/send', 'offline')
  assert.equal(accountRefusalStatus(await r.service.sendPush(push).catch((error: unknown) => error)), undefined)
  r.service.close()
})

test('denied approval returns signed out without a desk session', async () => {
  const r = await rig(); await r.service.signIn(); r.deny(); await r.timers.shift()!()
  assert.equal((await r.service.status()).status, 'signedOut'); assert.equal(r.calls.some(c => c.path === '/v1/desk/session'), false); r.service.close()
})

test('cancel during session creation never restores a canceled account on restart', async () => {
  const r = await rig(); await r.service.signIn(); r.approve()
  const release = r.holdRequest('/v1/desk/session'); const polling = r.timers.shift()!()
  await until(() => r.calls.some(c => c.path === '/v1/desk/session'))
  const cancelling = r.service.cancel(); release(); await cancelling; await polling; r.service.close()
  const reopened = new HarnessDeskAccount({ state: r.state, cipher: r.cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, changed: () => {} })
  assert.equal((await reopened.status()).status, 'signedOut'); reopened.close()
})
test('revocation detected on metadata refresh clears the stored session', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!()
  r.refuse(); await assert.rejects(r.service.refreshPhones())
  assert.equal((await r.service.status()).status, 'signedOut'); r.service.close()
})
/** A desk run from source: its own service is staging, and it stays on production (the rig's service) while it may. */
const STAYING = { cloudUrl: 'https://staging.example.com', staySignedInAt: 'https://cloud.example.com' }
const reopenStaying = (r: Awaited<ReturnType<typeof rig>>) => {
  const origins: string[] = []; const sent: { origin: string; path: string; body: Record<string, string> }[] = []
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(String(input))
    origins.push(url.origin); sent.push({ origin: url.origin, path: url.pathname, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, string> })
    return r.request(input, init)
  }
  return { origins, sent, service: new HarnessDeskAccount({ state: r.state, cipher: r.cipher, ...STAYING, now: () => 1_000_000, fetch, openExternal: async () => {}, changed: () => {} }) }
}
/** Seals a copy of the rig's sign-in as one to `origin`, with or without its finished session. */
const sealAs = async (r: Awaited<ReturnType<typeof rig>>, origin: string, finished: boolean) => {
  const data = JSON.parse(r.cipher.decrypt(await readFile(accountSecretsFile(r.dir, 'https://cloud.example.com')))) as Record<string, unknown>
  data['origin'] = origin
  if (!finished) delete data['session']
  await writeFile(accountSecretsFile(r.dir, origin), r.cipher.encrypt(JSON.stringify(data)))
}

test('a desk stays on the service where its sign-in finished, and returns to its own once it signs out there', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!(); r.service.close()
  const { origins, service } = reopenStaying(r)
  assert.equal((await service.status()).status, 'signedIn')
  await service.refreshPhones()
  assert.deepEqual([...new Set(origins)], ['https://cloud.example.com'])
  await service.signOut(true)
  origins.length = 0
  // Its own service answers with a page the rig made for the other one, so this sign-in goes no further.
  await service.signIn().catch(() => {})
  assert.deepEqual([...new Set(origins)], ['https://staging.example.com'])
  service.close()
})

test('a desk that stayed on production and is signed out from elsewhere signs in next on its own service', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!(); r.service.close()
  const { origins, service } = reopenStaying(r)
  assert.equal((await service.status()).status, 'signedIn')
  r.refuse(); await assert.rejects(service.refreshPhones())
  const status = await service.status()
  assert.equal(status.status, 'signedOut')
  assert.match(status.error ?? '', /signed out/)
  origins.length = 0
  await service.signIn().catch(() => {})
  assert.deepEqual([...new Set(origins)], ['https://staging.example.com'])
  service.close()
})

test('a desk whose production session was ended while it was closed opens on its own service', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!(); r.service.close()
  r.refuse()
  const { origins, service } = reopenStaying(r)
  await service.refreshPhones().catch(() => {})
  assert.equal((await service.status()).status, 'signedOut')
  origins.length = 0
  await service.signIn().catch(() => {})
  assert.deepEqual([...new Set(origins)], ['https://staging.example.com'])
  service.close()
})

test('a desk that stayed on production keeps its record there, and back on its own service uses that one', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!(); r.service.close()
  const productionFile = accountRecordFile(r.dir, 'https://cloud.example.com'), ownFile = accountRecordFile(r.dir, 'https://staging.example.com')
  const production = JSON.parse(await readFile(productionFile, 'utf8')) as { origin: string; deskId: string; secret: string }
  assert.equal(production.origin, 'https://cloud.example.com')
  // The record this computer has on its own service, from a sign-in there before.
  const own = { version: 1, origin: 'https://staging.example.com', deskId: await idFromPub(randomBytes(32)), secret: b64u(randomBytes(32)) }
  await writeFile(ownFile, JSON.stringify(own))
  const { sent, service } = reopenStaying(r)
  await service.setReachable(true)
  await service.refreshPhones(); await service.relayAccess(true)
  const renewal = sent.findLast(c => c.path === '/v1/desk/session')!
  assert.equal(renewal.origin, 'https://cloud.example.com')
  assert.equal(renewal.body.recordSecret, production.secret, 'it shows production the secret it keeps for that record')
  assert.deepEqual(JSON.parse(await readFile(productionFile, 'utf8')), production)
  assert.deepEqual(JSON.parse(await readFile(ownFile, 'utf8')), own, "its own service's record is left as it was")
  await service.signOut(true)
  sent.length = 0
  await service.signIn().catch(() => {})
  const start = sent.find(c => c.path === '/v1/desk-link/start')!
  assert.equal(start.origin, 'https://staging.example.com')
  assert.equal(start.body.replaces, own.deskId, 'and names the record it has there')
  assert.equal(start.body.recordSecret, own.secret)
  service.close()
})

test('a sign-in that never finished keeps no desk off its own service', async () => {
  const r = await rig(); await r.service.signIn(); r.deny(); await r.timers.shift()!(); r.service.close()
  assert.equal((await readdir(r.dir)).filter(file => file.endsWith('.sealed')).length, 1, 'the declined sign-in left its key sealed')
  const { origins, service } = reopenStaying(r)
  assert.equal((await service.status()).status, 'signedOut')
  assert.ok(origins.every(origin => origin === 'https://staging.example.com'), origins.join(', '))
  service.close()
})

test('a desk signed in to production stays there past an unfinished sign-in on its own service, not past a finished one', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!(); r.service.close()
  await sealAs(r, 'https://staging.example.com', false)
  const kept = reopenStaying(r)
  assert.equal((await kept.service.status()).status, 'signedIn')
  assert.deepEqual([...new Set(kept.origins)], ['https://cloud.example.com']); kept.service.close()
  await sealAs(r, 'https://staging.example.com', true)
  const own = reopenStaying(r)
  assert.equal((await own.service.status()).status, 'signedIn')
  assert.deepEqual([...new Set(own.origins)], ['https://staging.example.com']); own.service.close()
})

test('saved desk preferences are visible before any sign-in', async () => {
  const r = await rig(); r.service.close()
  await r.state.setPreferences({ accountDeskName: 'Office Mac', accountReachable: true })
  const service = new HarnessDeskAccount({ state: r.state, cipher: r.cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, changed: () => {} })
  assert.deepEqual((await service.status()).desk, { name: 'Office Mac', reachable: true }); service.close()
})
test('cancel during the first profile read discards the new stored session', async () => {
  const r = await rig(); await r.service.signIn(); r.approve()
  const release = r.holdRequest('/v1/desk/account'); const polling = r.timers.shift()!()
  await until(() => r.calls.some(c => c.path === '/v1/desk/account'))
  const cancelling = r.service.cancel(); release(); await cancelling; await polling; r.service.close()
  const reopened = new HarnessDeskAccount({ state: r.state, cipher: r.cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, changed: () => {} })
  assert.equal((await reopened.status()).status, 'signedOut'); reopened.close()
})
test('cancel fences a sign-in that has only been queued', async () => {
  const r = await rig()
  const signingIn = r.service.signIn(); await r.service.cancel(); await signingIn
  assert.equal((await r.service.status()).status, 'signedOut'); assert.equal(r.opened.length, 0); r.service.close()
})
test('an encrypted signed-in account survives an offline restart with a retry', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!(); r.service.close()
  const retries: (() => Promise<void>)[] = []; const waits: number[] = []
  const service = new HarnessDeskAccount({ state: r.state, cipher: r.cipher, cloudUrl: 'https://cloud.example.com', fetch: async () => { throw new Error('offline') }, setTimer: (fn, ms) => { retries.push(fn); waits.push(ms); return fn }, changed: () => {} })
  const restored = await service.status()
  assert.equal(restored.status, 'signedIn'); assert.deepEqual(restored.account, account); assert.equal(retries.length, 1)
  // With Mobile off it still tries until it first reaches the account, waiting longer each time.
  await retries.shift()!(); await retries.shift()!()
  assert.deepEqual(waits, [30_000, 60_000, 120_000]); service.close()
})

test('account pictures reach the renderer as host-validated raster data and survive encrypted cache', async () => {
  const pictureUrl = 'https://images.example.com/jane.png'
  const pictureDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jYVQAAAAASUVORK5CYII='
  let reads = 0
  const r = await rig({ pictureUrl, readPicture: async url => { assert.equal(url, pictureUrl); reads++; return pictureDataUrl } })
  await r.service.signIn(); r.approve(); await r.timers.shift()!()
  await until(async () => !!(await r.service.status()).account?.pictureDataUrl)
  assert.equal((await r.service.status()).account?.pictureDataUrl, pictureDataUrl); assert.equal(reads, 1)
  await r.service.refreshPhones(); assert.equal(reads, 1); r.service.close()
  const reopened = new HarnessDeskAccount({ state: r.state, cipher: r.cipher, cloudUrl: 'https://cloud.example.com', fetch: async () => { throw new Error('offline') }, changed: () => {} })
  assert.equal((await reopened.status()).account?.pictureDataUrl, pictureDataUrl); reopened.close()
})
test('background account refresh and rename cannot overwrite each other out of order', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!()
  const release = r.holdRequest('/v1/desk/account'); const refreshing = r.service.refreshPhones()
  await new Promise(resolve => setImmediate(resolve))
  const renaming = r.service.renameDesk('Office Mac'); release(); await refreshing; await renaming
  assert.equal((await r.service.status()).desk.name, 'Office Mac'); r.service.close()
})
test('a transient picture failure retries on the next account refresh', async () => {
  const pictureDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jYVQAAAAASUVORK5CYII='
  let reads = 0
  const r = await rig({ pictureUrl: 'https://images.example.com/jane.png', readPicture: async () => ++reads === 1 ? undefined : pictureDataUrl })
  await r.service.signIn(); r.approve(); await r.timers.shift()!(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(reads, 1); assert.equal((await r.service.status()).account?.pictureDataUrl, undefined)
  await r.service.refreshPhones()
  assert.equal(reads, 2)
  await until(async () => !!(await r.service.status()).account?.pictureDataUrl)
  r.service.close()
})

test('expired codes stop polling and require a new explicit sign-in', async () => {
  const r = await rig(); await r.service.signIn(); r.setNow(100_000_000)
  await r.timers.shift()!()
  assert.equal((await r.service.status()).status, 'signedOut')
  assert.equal(r.calls.filter(c => c.path === '/v1/desk-link/poll').length, 1); r.service.close()
})
test('desk sessions renew with a fresh signed challenge before expiry', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!()
  r.setNow(99_950_000); await r.service.refreshPhones()
  assert.equal(r.calls.filter(c => c.path === '/v1/desk/session').length, 2)
  assert.equal((await r.service.status()).status, 'signedIn'); r.service.close()
})

test('an account picture is fetched again after its URL is removed and restored', async () => {
  const pictureDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jYVQAAAAASUVORK5CYII='
  let reads = 0
  const url = 'https://images.example.com/jane.png'
  const r = await rig({ pictureUrl: url, readPicture: async () => { reads++; return pictureDataUrl } })
  await r.service.signIn(); r.approve(); await r.timers.shift()!()
  await until(async () => !!(await r.service.status()).account?.pictureDataUrl)
  r.setPictureUrl(undefined); await r.service.refreshPhones()
  assert.equal((await r.service.status()).account?.pictureDataUrl, undefined)
  r.setPictureUrl(url); await r.service.refreshPhones()
  assert.equal(reads, 2)
  await until(async () => !!(await r.service.status()).account?.pictureDataUrl); r.service.close()
})

test('a profile save that removes the picture allows the same URL to be loaded again', async t => {
  const pictureDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jYVQAAAAASUVORK5CYII='
  let reads = 0
  const url = 'https://images.example.com/jane.png'
  const r = await rig({ pictureUrl: url, readPicture: async () => { reads++; return pictureDataUrl } })
  t.after(() => r.service.close())
  await r.service.signIn(); r.approve(); await r.timers.shift()!()
  await until(async () => !!(await r.service.status()).account?.pictureDataUrl)
  const updated = await r.service.updateProfile('Jane at work')
  assert.equal(updated.account?.pictureUrl, null)
  assert.equal(updated.account?.pictureDataUrl, undefined)
  // The provider restores the original URL in the next metadata response.
  await r.service.refreshPhones()
  assert.equal(reads, 2)
  await until(async () => (await r.service.status()).account?.pictureDataUrl === pictureDataUrl)
})

test('an approved desk is revoked when cancelled before the first poll', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.service.cancel()
  assert.equal((await r.service.status()).status, 'signedOut')
  assert.equal(r.calls.filter(c => c.path === '/v1/desk-link/poll').length, 1)
  assert.equal(r.calls.filter(c => c.path === '/v1/desks/revoke').length, 1); r.service.close()
})
test('startup revokes a lost pending approval using the sealed identity', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); r.service.close()
  const reopened = new HarnessDeskAccount({ state: r.state, cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, changed: () => {} })
  assert.equal((await reopened.status()).status, 'signedOut')
  assert.equal(r.calls.filter(c => c.path === '/v1/desks/revoke').length, 1); reopened.close()
})
for (const path of ['/desk/challenge', '/desk/session', '/desks/revoke']) for (const status of [401, 404]) {
  test(`sign-out clears the local account after ${path} returns ${status}`, async () => {
    const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!()
    r.setNow(99_950_000); r.fault(path, status)
    assert.equal((await r.service.signOut()).status, 'signedOut')
    assert.deepEqual((await readdir(r.dir)).filter(file => file.endsWith('.sealed')), []); r.service.close()
  })
}
for (const path of ['/desk/challenge', '/desk/session', '/desks/revoke']) for (const fault of ['offline', 500, 503] as const) {
  test(`sign-out still signs out here when ${path} is ${fault === 'offline' ? 'unreachable' : `answered with ${fault}`}`, async () => {
    const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!()
    // An expired session makes sign-out ask for a new one, so the challenge and session paths are reached too.
    r.setNow(99_950_000); r.fault(path, fault)
    assert.equal((await r.service.signOut()).status, 'signedOut')
    assert.deepEqual((await readdir(r.dir)).filter(file => file.endsWith('.sealed')), []); r.service.close()
  })
}
test('local-only sign-out removes the key without asking the account service', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!()
  const priorCalls = r.calls.length
  const out = await r.service.signOut(true)
  assert.deepEqual([out.status, out.held], ['signedOut', undefined], 'signed out here: no sign-in is held')
  assert.equal(r.calls.length, priorCalls)
  assert.deepEqual((await readdir(r.dir)).filter(file => file.endsWith('.sealed')), []); r.service.close()
})
test('sign-out keeps the desk signed in when the account service refuses for another reason', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!()
  r.fault('/desks/revoke', 403)
  await assert.rejects(r.service.signOut())
  assert.equal((await r.service.status()).status, 'signedIn'); r.service.close()
})
test('final expiry poll accepts an approval made before expiry', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); r.setNow(100_000_000)
  await r.timers.shift()!(); assert.equal((await r.service.status()).status, 'signedIn'); r.service.close()
})
test('429 at link start explains how to retry', async () => {
  const r = await rig(); r.fault('/desk-link/start', 429)
  await assert.rejects(r.service.signIn(), { message: 'Too many attempts. Try again in a few minutes.' }); r.service.close()
})
test('an approved poll for another desk never establishes an account', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); r.wrongDesk(); await r.timers.shift()!()
  assert.notEqual((await r.service.status()).status, 'signedIn')
  assert.equal(r.calls.some(c => c.path === '/v1/desk/session'), false); r.service.close()
})
for (const status of [401, 404]) test(`poll ${status} ends the pending flow without a session`, async () => {
  const r = await rig(); await r.service.signIn(); r.fault('/desk-link/poll', status); await r.timers.shift()!()
  assert.equal((await r.service.status()).status, 'signedOut')
  assert.equal(r.calls.some(c => c.path === '/v1/desk/session'), false); r.service.close()
})
test('unreadable sealed bytes are preserved and cannot be silently replaced by sign-in', async () => {
  const r = await rig(); await r.service.signIn(); r.service.close()
  const file = (await readdir(r.dir)).find(file => file.endsWith('.sealed'))!
  const opaque = Buffer.from('unreadable synthetic ciphertext'); await writeFile(join(r.dir, file), opaque)
  const reopened = new HarnessDeskAccount({ state: r.state, cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, openExternal: async () => {}, changed: () => {} })
  const status = await reopened.status(); assert.equal(status.status, 'signedOut'); assert.match(status.error ?? '', /kept|preserv|could not be opened/i)
  await assert.rejects(reopened.signIn(), /kept|preserv|could not be opened/i)
  assert.deepEqual(await readFile(join(r.dir, file)), opaque); reopened.close()
})
test('staging and production keep separate sealed identities in the same desk', async () => {
  const r = await rig(); await r.service.signIn(); r.service.close()
  const filesBefore = (await readdir(r.dir)).filter(file => file.endsWith('.sealed'))
  const productionBlob = await readFile(join(r.dir, filesBefore[0]!))
  const staging = new HarnessDeskAccount({ state: r.state, cipher, cloudUrl: 'https://staging.example.com', now: () => 1_000_000, fetch: async (input, init) => {
    const response = await r.request(input, init)
    if (String(input).endsWith('/desk-link/start')) { const data = await response.json() as Record<string, unknown>; return Response.json({ ...data, verifyUrl: 'https://staging.example.com/link#code=ABCD-EFGH' }) }
    return response
  }, openExternal: async () => {}, changed: () => {} })
  await staging.signIn(); staging.close()
  const files = (await readdir(r.dir)).filter(file => file.endsWith('.sealed'))
  assert.equal(files.length, 2)
  assert.deepEqual(await readFile(join(r.dir, filesBefore[0]!)), productionBlob)
})

test('a readable legacy identity migrates without leaving a sign-out resurrection copy', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!(); r.service.close()
  const file = (await readdir(r.dir)).find(file => file.endsWith('.sealed'))!
  const blob = await readFile(join(r.dir, file))
  // Simulate a quit between writing the new origin file and removing the legacy copy.
  await writeFile(join(r.dir, 'account.sealed'), blob)
  const reopened = new HarnessDeskAccount({ state: r.state, cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, changed: () => {} })
  await reopened.status(); await reopened.signOut(true); reopened.close()
  assert.deepEqual((await readdir(r.dir)).filter(file => file.endsWith('.sealed')), [])
})
test('a readable legacy-only identity moves to its origin file', async () => {
  const r = await rig(); await r.service.signIn(); r.service.close()
  const file = (await readdir(r.dir)).find(file => file.endsWith('.sealed'))!
  const blob = await readFile(join(r.dir, file)); await writeFile(join(r.dir, 'account.sealed'), blob); await rm(join(r.dir, file))
  const reopened = new HarnessDeskAccount({ state: r.state, cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, changed: () => {} })
  await reopened.status(); reopened.close()
  const files = (await readdir(r.dir)).filter(file => file.endsWith('.sealed'))
  assert.deepEqual(files, [file])
})
test('a local-only sign-out after an offline restart never attempts cloud cleanup or restores its key', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!(); r.service.close()
  let requests = 0
  const offline = async () => { requests++; throw new Error('offline') }
  const reopened = new HarnessDeskAccount({ state: r.state, cipher, cloudUrl: 'https://cloud.example.com', fetch: offline, changed: () => {} })
  assert.equal((await reopened.signOut(true)).status, 'signedOut'); reopened.close(); assert.equal(requests, 0)
  const again = new HarnessDeskAccount({ state: r.state, cipher, cloudUrl: 'https://cloud.example.com', fetch: offline, changed: () => {} })
  assert.equal((await again.status()).status, 'signedOut'); again.close(); assert.equal(requests, 0)
})
test('an unfinished cleanup that cannot reach the cloud is retried from sealed state next startup', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); r.fault('/desks/revoke', 'offline')
  assert.equal((await r.service.cancel()).status, 'signedOut'); r.service.close()
  // Restore the fake peer and restart from the pending key without a local session.
  const reopened = new HarnessDeskAccount({ state: r.state, cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: async (input, init) => {
    if (String(input).endsWith('/desks/revoke')) return Response.json({ ok: true })
    return r.request(input, init)
  }, changed: () => {} })
  await reopened.status(); reopened.close()
  assert.equal(r.calls.filter(c => c.path === '/v1/desk/session').length, 2)
})
for (const unavailable of [undefined, { protection: 'file permissions only', encrypt: (value: string) => Buffer.from(value), decrypt: (value: Buffer) => value.toString() }]) {
  test(`a host with ${unavailable ? 'plaintext-only' : 'no'} cipher preserves the desktop identity in both sign-out modes`, async () => {
    const r = await rig(); await r.service.signIn(); r.service.close()
    const file = (await readdir(r.dir)).find(file => file.endsWith('.sealed'))!
    const blob = await readFile(join(r.dir, file))
    for (const localOnly of [false, true]) {
      const reopened = new HarnessDeskAccount({ state: r.state, cipher: unavailable, cloudUrl: 'https://cloud.example.com', fetch: async () => { assert.fail('no cloud calls without a secure cipher') }, changed: () => {} })
      assert.equal((await reopened.signOut(localOnly)).status, 'signedOut')
      assert.match((await reopened.status()).error ?? '', /kept|preserv|could not be opened/i)
      assert.deepEqual(await readFile(join(r.dir, file)), blob); reopened.close()
    }
  })
}
// The desktop's own fallback when the OS keystore cannot be used (a Linux keyring that is locked or missing): file
// permissions only, and a sentence that names what is missing. Sign in says that sentence, never that the person is
// not in the desktop app.
const keyring = 'Signing in needs an unlocked keyring (GNOME Keyring or KWallet). Unlock it, or sign in to the desktop session with one, then open HarnessDesk again.'
const withoutKeystore = { protection: 'file permissions only', unavailable: keyring, encrypt: (value: string) => Buffer.from(value), decrypt: (value: Buffer) => value.toString() }
test('unreadable account can be set aside only while secure storage answers', async () => {
  const r = await rig(); r.service.close()
  const file = accountSecretsFile(r.dir, 'https://cloud.example.com')
  const blob = Buffer.from('another computer'); await writeFile(file, blob)
  let locked = false
  const storage = { ...cipher, encrypt(text: string) { if (locked) throw new Error('locked'); return cipher.encrypt(text) }, decrypt(data: Buffer) { if (locked) throw new Error('locked'); return cipher.decrypt(data) } }
  const service = new HarnessDeskAccount({ state: r.state, cipher: storage, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, openExternal: async () => {}, changed: () => {} })
  const recover = service as unknown as { recoverStorage(): Promise<unknown> }
  assert.equal((await service.status() as { recoverableStorage?: boolean }).recoverableStorage, true)
  locked = true
  await assert.rejects(recover.recoverStorage())
  assert.deepEqual(await readFile(file), blob)
  locked = false
  await recover.recoverStorage()
  const saved = (await readdir(r.dir)).find(name => name.startsWith(file.split('/').pop()! + '.'))!
  assert.ok(saved)
  assert.deepEqual(await readFile(join(r.dir, saved)), blob)
  assert.equal((await service.signIn()).status, 'pending')
  service.close()
})
test('a temporarily locked cipher does not offer recovery and keeps a file that opens later', async () => {
  const r = await rig(); await r.service.signIn(); r.service.close()
  const file = accountSecretsFile(r.dir, 'https://cloud.example.com')
  const blob = await readFile(file)
  let locked = true
  const storage = { ...cipher, encrypt(text: string) { if (locked) throw new Error('locked'); return cipher.encrypt(text) }, decrypt(data: Buffer) { if (locked) throw new Error('locked'); return cipher.decrypt(data) } }
  const service = new HarnessDeskAccount({ state: r.state, cipher: storage, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, changed: () => {} })
  assert.equal((await service.status()).recoverableStorage, undefined)
  await assert.rejects(service.recoverStorage())
  locked = false
  await service.recoverStorage()
  assert.deepEqual(await readFile(file), blob)
  assert.equal((await readdir(r.dir)).filter(name => name.includes('.preserved-')).length, 0)
  service.close()
})
/** A signed-in desk whose app closed, to be opened again over another pretend keystore. */
async function savedSignIn() {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!(); r.service.close()
  const file = accountSecretsFile(r.dir, 'https://cloud.example.com')
  const reopen = (storage: typeof cipher | undefined, fetch: typeof globalThis.fetch = async () => { assert.fail('no account request over a file that does not open') }) =>
    new HarnessDeskAccount({ state: r.state, cipher: storage, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch, openExternal: async () => {}, changed: () => {} })
  return { ...r, file, blob: await readFile(file), reopen }
}
const signInLost = 'This sign-in can no longer be read. Open Settings › Account to sign in again. The old file is kept.'
const storageClosed = 'Your encrypted account could not be opened. The saved file was kept; restore access to secure storage before signing in again.'
test('a sign-in sealed with an older key says it can no longer be read and leads to Settings › Account', async () => {
  const r = await savedSignIn()
  const words: string[] = []
  const newer = keystoreWith(randomBytes(32))
  const service = r.reopen({ ...newer, encrypt(text: string) { words.push(text); return newer.encrypt(text) } }, r.request)
  const before = await readdir(r.dir)
  for (let read = 0; read < 2; read++) {
    const status = await service.status()
    assert.equal(status.status, 'signedOut'); assert.equal(status.held, true)
    assert.equal(status.error, signInLost)
    assert.equal(status.recoverableStorage, true)
  }
  await assert.rejects(service.signIn(), (error: Error) => error.message === signInLost)
  // Nothing is set aside, and nothing written, until the person presses.
  assert.deepEqual(await readdir(r.dir), before)
  assert.deepEqual(await readFile(r.file), r.blob)
  // The store was asked with one fixed word, which is in no file.
  assert.equal(new Set(words).size, 1)
  for (const name of before) assert.ok(!(await readFile(join(r.dir, name))).includes(words[0]!), name)
  await service.recoverStorage()
  const kept = (await readdir(r.dir)).find(name => name.includes('.preserved-'))!
  assert.deepEqual(await readFile(join(r.dir, kept)), r.blob)
  assert.equal((await service.signIn()).status, 'pending')
  service.close()
})
const refuse = (): never => { throw new Error('refused') }
for (const [name, storage] of [
  ['a locked keychain', { ...cipher, encrypt: refuse, decrypt: refuse }],
  ['a store that is not there', undefined],
  ['a store that seals and opens nothing', { ...cipher, decrypt: refuse }],
  ['a store that gives back another word', { ...cipher, decrypt: (blob: Buffer) => blob.length > 100 ? refuse() : 'another word' }],
] as const) {
  test(`${name} keeps the words about secure storage and offers nothing to set aside`, async () => {
    const r = await savedSignIn()
    const service = r.reopen(storage)
    const status = await service.status()
    assert.equal(status.error, storageClosed); assert.equal(status.recoverableStorage, undefined); assert.equal(status.held, true)
    await assert.rejects(service.recoverStorage())
    assert.deepEqual(await readFile(r.file), r.blob)
    service.close()
  })
}
test('a store that hung before it refused is not asked a second question', async () => {
  const r = await savedSignIn()
  let asked = 0
  const service = r.reopen({ ...cipher, encrypt(text: string) { asked++; return cipher.encrypt(text) },
    decrypt() { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600); return refuse() } })
  assert.equal((await service.status()).error, storageClosed)
  assert.equal(asked, 0)
  service.close()
})
test('a store slow to refuse the old file is asked again when the person pressed, and then the file can be set aside', async () => {
  const r = await savedSignIn()
  const newer = keystoreWith(randomBytes(32))
  let locked = false
  const service = r.reopen({ ...newer, encrypt(text: string) { return locked ? refuse() : newer.encrypt(text) }, decrypt(blob: Buffer) {
    try { if (locked) refuse(); return newer.decrypt(blob) }
    catch (error) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 520); throw error }
  } }, r.request)
  // By itself the desk asks nothing more: the words are today's, and Sign in… is what there is to press.
  const before = await service.status()
  assert.equal(before.error, storageClosed); assert.equal(before.recoverableStorage, undefined)
  // The press waits for the answer, and the offer is there after it.
  await assert.rejects(service.signIn(), (error: Error) => error.message === signInLost)
  const offered = await service.status()
  assert.equal(offered.error, signInLost); assert.equal(offered.recoverableStorage, true, 'a slow read after the press does not take the offer back')
  assert.deepEqual(await readFile(r.file), r.blob)
  // Locked by the time of the next press: nothing is moved, and the offer goes.
  locked = true
  await assert.rejects(service.recoverStorage(), /Secure storage is not ready/)
  assert.equal((await service.status()).recoverableStorage, undefined)
  assert.deepEqual(await readFile(r.file), r.blob)
  locked = false
  await service.recoverStorage()
  const kept = (await readdir(r.dir)).find(name => name.includes('.preserved-'))!
  assert.deepEqual(await readFile(join(r.dir, kept)), r.blob)
  assert.equal((await service.signIn()).status, 'pending')
  service.close()
})
test('Set aside asks the store for the old file once, and moves nothing when the file opens at that press', async () => {
  const r = await savedSignIn()
  let refusals = Infinity, tries = 0
  const storage = { ...cipher, decrypt(blob: Buffer) { if (blob.equals(r.blob)) { tries++; if (refusals-- > 0) refuse() } return cipher.decrypt(blob) } }
  const service = r.reopen(storage, r.request)
  assert.equal((await service.status()).recoverableStorage, true)
  // It opens at the second try of the press itself.
  refusals = 1
  assert.equal((await service.recoverStorage()).status, 'signedIn')
  assert.deepEqual((await readdir(r.dir)).filter(name => name.includes('.preserved-')), [])
  service.close()
  // The sign-in that opened was refreshed and sealed again in its place; the old file is put back to be lost once more.
  cipher.decrypt(await readFile(r.file)); await writeFile(r.file, r.blob)
  refusals = Infinity
  const lost = r.reopen(storage, r.request)
  assert.equal((await lost.status()).recoverableStorage, true)
  tries = 0
  await lost.recoverStorage()
  assert.equal(tries, 2, 'the refusal, and once more before the file is called lost')
  assert.equal((await readdir(r.dir)).filter(name => name.includes('.preserved-')).length, 1)
  lost.close()
})
test('a keychain unlocked right after it refused opens the sign-in instead of calling it lost', async () => {
  const r = await savedSignIn()
  let refusals = 1
  const service = r.reopen({ ...cipher, decrypt(blob: Buffer) { if (refusals-- > 0) refuse(); return cipher.decrypt(blob) } }, r.request)
  assert.equal((await service.status()).status, 'signedIn')
  assert.deepEqual((await readdir(r.dir)).filter(name => name.includes('.preserved-')), [])
  service.close()
})
test('a file that becomes readable after recovery was offered is never moved', async () => {
  const r = await rig(); await r.service.signIn(); r.service.close()
  const file = accountSecretsFile(r.dir, 'https://cloud.example.com')
  const blob = await readFile(file)
  let canRead = false
  const storage = { ...cipher, decrypt(data: Buffer) { if (!canRead && data.equals(blob)) throw new Error('unavailable'); return cipher.decrypt(data) } }
  const service = new HarnessDeskAccount({ state: r.state, cipher: storage, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, changed: () => {} })
  assert.equal((await service.status()).recoverableStorage, true)
  canRead = true
  await service.recoverStorage()
  assert.deepEqual(await readFile(file), blob)
  assert.equal((await readdir(r.dir)).filter(name => name.includes('.preserved-')).length, 0)
  service.close()
})
test('a desk whose keystore cannot be used names the keyring when it refuses Sign in', async () => {
  const r = await rig(); r.service.close()
  const refused = new HarnessDeskAccount({ state: r.state, cipher: withoutKeystore, cloudUrl: 'https://cloud.example.com', fetch: async () => { assert.fail('no cloud calls without a keystore') }, openExternal: async () => {}, changed: () => {} })
  assert.equal((await refused.status()).status, 'signedOut')
  assert.equal((await refused.status()).error, undefined, 'nothing is said until Sign in is pressed')
  await assert.rejects(refused.signIn(), (error: Error) => error.message === keyring)
  assert.deepEqual((await readdir(r.dir)).filter(file => file.endsWith('.sealed')), [], 'nothing was written')
  refused.close()
  // The sentence for a host with no keystore and no reason stays as it was.
  const plain = new HarnessDeskAccount({ state: r.state, cloudUrl: 'https://cloud.example.com', fetch: async () => { assert.fail('no cloud calls without a keystore') }, openExternal: async () => {}, changed: () => {} })
  await assert.rejects(plain.signIn(), /Sign in requires secure encrypted storage from the desktop app\./)
  plain.close()
})
test('a saved account on a desk whose keyring is locked is kept, and the reason names the keyring', async () => {
  const r = await rig(); await r.service.signIn(); r.service.close()
  const file = (await readdir(r.dir)).find(file => file.endsWith('.sealed'))!
  const blob = await readFile(join(r.dir, file))
  const reopened = new HarnessDeskAccount({ state: r.state, cipher: withoutKeystore, cloudUrl: 'https://cloud.example.com', fetch: async () => { assert.fail('no cloud calls without a keystore') }, openExternal: async () => {}, changed: () => {} })
  const status = await reopened.status()
  assert.equal(status.status, 'signedOut')
  assert.match(status.error ?? '', /could not be opened, and the saved file was kept\. Signing in needs an unlocked keyring/)
  assert.equal(status.held, true, 'signed out for now, with the sign-in still saved: nothing that rests on it is dropped')
  await assert.rejects(reopened.signIn(), /unlocked keyring \(GNOME Keyring or KWallet\)/)
  assert.deepEqual(await readFile(join(r.dir, file)), blob)
  reopened.close()
})
test('a keyring unlocked after start changes what Sign in says without a restart of the service', async () => {
  const reopen = 'The keyring is unlocked now, but HarnessDesk started without it. Open HarnessDesk again to sign in.'
  let opened = false
  const late = { protection: 'file permissions only', get unavailable() { return opened ? reopen : keyring }, encrypt: (value: string) => Buffer.from(value), decrypt: (value: Buffer) => value.toString() }
  const r = await rig(); await r.service.signIn(); r.service.close()
  const kept = new HarnessDeskAccount({ state: r.state, cipher: late, cloudUrl: 'https://cloud.example.com', fetch: async () => { assert.fail('no cloud calls without a keystore') }, openExternal: async () => {}, changed: () => {} })
  assert.match((await kept.status()).error ?? '', /Signing in needs an unlocked keyring/)
  await assert.rejects(kept.signIn(), (error: Error) => error.message.endsWith(keyring))
  opened = true
  await assert.rejects(kept.signIn(), (error: Error) => error.message.endsWith(reopen))
  kept.close()
  const fresh = await rig(); fresh.service.close()
  const refused = new HarnessDeskAccount({ state: fresh.state, cipher: late, cloudUrl: 'https://cloud.example.com', fetch: async () => { assert.fail('no cloud calls without a keystore') }, openExternal: async () => {}, changed: () => {} })
  await assert.rejects(refused.signIn(), (error: Error) => error.message === reopen)
  refused.close()
})
test('an unreadable legacy blob is kept and blocks silently minting a replacement identity', async () => {
  const r = await rig(); r.service.close()
  const blob = Buffer.from('opaque synthetic legacy data'); await writeFile(join(r.dir, 'account.sealed'), blob)
  const reopened = new HarnessDeskAccount({ state: r.state, cipher, cloudUrl: 'https://cloud.example.com', fetch: r.request, openExternal: async () => {}, changed: () => {} })
  assert.equal((await reopened.status()).status, 'signedOut')
  await assert.rejects(reopened.signIn(), /kept|preserv|could not be opened/i)
  assert.deepEqual(await readFile(join(r.dir, 'account.sealed')), blob); reopened.close()
})
test('an unreadable legacy sibling does not disable a valid origin identity or local sign-out', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); await r.timers.shift()!(); r.service.close()
  await mkdir(join(r.dir, 'account.sealed'))
  const reopened = new HarnessDeskAccount({ state: r.state, cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, changed: () => {} })
  assert.equal((await reopened.status()).status, 'signedIn')
  assert.equal((await reopened.signOut(true)).status, 'signedOut'); reopened.close()
  assert.equal((await readdir(r.dir)).includes('account.sealed'), true)
  const again = new HarnessDeskAccount({ state: r.state, cipher, cloudUrl: 'https://cloud.example.com', fetch: r.request, changed: () => {} })
  assert.equal((await again.status()).status, 'signedOut'); again.close()
})
test('startup cleans an approved legacy key even when no pending record survived', async () => {
  const r = await rig(); await r.service.signIn(); r.approve(); r.service.close()
  const file = (await readdir(r.dir)).find(file => file.endsWith('.sealed'))!
  const data = JSON.parse(cipher.decrypt(await readFile(join(r.dir, file)))) as Record<string, unknown>
  delete data.pending; await writeFile(join(r.dir, file), cipher.encrypt(JSON.stringify(data)))
  const reopened = new HarnessDeskAccount({ state: r.state, cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, changed: () => {} })
  assert.equal((await reopened.status()).status, 'signedOut'); reopened.close()
  assert.equal(r.calls.filter(c => c.path === '/v1/desks/revoke').length, 1)
})

const deletionConfirmation = ({ account, signInGeneration }: HarnessDeskAccountStatus): HostParams<'account/delete'> => {
  assert.ok(account?.id && signInGeneration)
  return { accountId: account.id, signInGeneration }
}

const signInForDeletion = async (r: Awaited<ReturnType<typeof rig>>, id = 'account-jane') => {
  r.setAccountId(id)
  await r.service.signIn(); r.approve(); await r.timers.shift()!()
  return deletionConfirmation(await r.service.status())
}

for (const nextId of ['account-other', 'account-jane']) test(`keeps the signed-in account when a deletion was confirmed before signing in again (${nextId})`, async t => {
  const r = await rig({ watchPhones: false })
  t.after(() => r.service.close())
  const expected = await signInForDeletion(r)

  assert.equal((await r.service.signOut(true)).status, 'signedOut')
  assert.equal((await signInForDeletion(r, nextId)).accountId, nextId)

  const handleDelete = harnessDeskAccountMethods['account/delete']
  const ctx = { harnessDeskAccount: r.service, accountForWindow: async (status: HarnessDeskAccountStatus) => status } as Parameters<typeof handleDelete>[0]
  const request = parseClientMessage({ id: 1, method: 'account/delete', params: expected })
  assert.ok(request.method === 'account/delete')
  await assert.rejects(handleDelete(ctx, request.params as HostParams<'account/delete'>), /The signed-in account changed/)
  assert.equal(r.calls.filter(c => c.path === '/v1/account/delete').length, 0, 'the old confirmation must not delete the current account')
  assert.equal((await r.service.status()).account?.id, nextId)
})

test('keeps the account when the deletion question came from before the host restarted', async t => {
  const r = await rig({ watchPhones: false })
  await signInForDeletion(r)
  r.service.close()
  const restore = () => new HarnessDeskAccount({ state: r.state, cipher: r.cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, changed: () => {} })
  const first = restore(); t.after(() => first.close())
  const expected = deletionConfirmation(await first.status())
  first.close()
  const second = restore(); t.after(() => second.close())
  assert.equal((await second.status()).account?.id, expected.accountId)
  await assert.rejects(second.deleteAccount(expected), /The signed-in account changed/)
  assert.equal(r.calls.some(c => c.path === '/v1/account/delete'), false)
})

test('keeps the signed-in account when the question has the right sign-in and wrong account ID', async t => {
  const r = await rig({ watchPhones: false })
  t.after(() => r.service.close())
  const expected = await signInForDeletion(r)
  await assert.rejects(r.service.deleteAccount({ ...expected, accountId: 'account-other' }), {
    wireCode: 'accountConfirmationStale', message: 'The signed-in account changed, so open Delete account again.',
  })
  assert.equal(r.calls.some(c => c.path === '/v1/account/delete'), false)
})

test('deletes the confirmed sign-in when no account ID is available', async t => {
  const r = await rig({ watchPhones: false })
  t.after(() => r.service.close())
  await r.service.signIn(); r.approve(); await r.timers.shift()!()
  const { account, signInGeneration } = await r.service.status()
  assert.ok(account && signInGeneration)
  assert.equal(account.id, undefined)
  assert.equal((await r.service.deleteAccount({ signInGeneration })).status, 'signedOut')
  assert.equal(r.calls.filter(c => c.path === '/v1/account/delete').length, 1)
})

test('keeps the account when the desk closes during session renewal for deletion', async () => {
  const r = await rig({ watchPhones: false })
  const expected = await signInForDeletion(r)
  r.setNow(100_000_000)
  const release = r.holdRequest('/v1/desk/session')
  const count = () => r.calls.filter(c => c.path === '/v1/desk/session').length
  const before = count()
  const deleting = r.service.deleteAccount(expected)
  const refused = assert.rejects(deleting, /The signed-in account changed/)
  try {
    await until(() => count() > before)
    r.fault('/desk/session', 401)
  } finally {
    r.service.close()
    release()
  }
  await refused
  assert.equal(r.calls.some(c => c.path === '/v1/account/delete'), false)
  assert.ok((await readdir(r.dir)).some(file => file.endsWith('.sealed')))
})

test('account deletion clears this origin identity and notifies signed out only after cloud success', async () => {
  const r = await rig(); const expected = await signInForDeletion(r)
  r.setNow(100_000_000)
  const release = r.holdRequest('/v1/account/delete')
  const deleting = r.service.deleteAccount(expected)
  await until(() => r.calls.some(c => c.path === '/v1/account/delete'))
  assert.equal((await r.service.status()).status, 'signedIn')
  assert.equal((await readdir(r.dir)).filter(file => file.endsWith('.sealed')).length, 1)
  release(); await deleting
  assert.equal((await r.service.status()).status, 'signedOut')
  assert.deepEqual(r.changes.at(-1), await r.service.status())
  assert.deepEqual((await readdir(r.dir)).filter(file => file.endsWith('.sealed')), [])
  assert.equal(r.calls.filter(c => c.path === '/v1/desk/session').length, 2)
  assert.deepEqual(r.calls.filter(c => c.path === '/v1/account/delete').map(c => c.body), [{}])
  r.service.close()
  const again = new HarnessDeskAccount({ state: r.state, cipher, cloudUrl: 'https://cloud.example.com', fetch: r.request, changed: () => {} })
  assert.equal((await again.status()).status, 'signedOut'); again.close()
})
for (const failure of ['offline', 404, 500] as const) test(`failed account deletion (${failure}) keeps the local identity`, async () => {
  const r = await rig(); const expected = await signInForDeletion(r)
  const file = (await readdir(r.dir)).find(file => file.endsWith('.sealed'))!
  const saved = await readFile(join(r.dir, file)); const before = r.changes.length
  r.fault('/account/delete', failure)
  await assert.rejects(r.service.deleteAccount(expected), failure === 'offline' || failure === 500 ? { message: "Can't reach HarnessDesk. Try again when you're online." } : /HarnessDesk/)
  assert.equal((await r.service.status()).status, 'signedIn')
  assert.deepEqual(await readFile(join(r.dir, file)), saved)
  assert.equal(r.changes.length, before); r.service.close()
})
test('account deletion requires a signed-in account and never creates a new identity', async () => {
  const r = await rig()
  await assert.rejects(r.service.deleteAccount({ accountId: 'account-jane', signInGeneration: 'past-sign-in' }), /The signed-in account changed/)
  assert.equal(r.calls.length, 0)
  assert.deepEqual((await readdir(r.dir)).filter(file => file.endsWith('.sealed')), []); r.service.close()
})

for (const lostReply of [false, true]) test(`finishes deleting after a local cleanup failure (${lostReply ? 'lost service answer' : 'service success'})`, async t => {
  const r = await rig({ watchPhones: false })
  t.after(() => r.service.close())
  const expected = await signInForDeletion(r)
  if (lostReply) {
    r.loseDeleteReply('offline')
    await assert.rejects(r.service.deleteAccount(expected), /Can't reach HarnessDesk/)
  }
  const setPreferences = r.state.setPreferences.bind(r.state)
  const failure = new Error('Could not save account preferences.')
  let failCleanup = true
  t.mock.method(r.state, 'setPreferences', async (patch: Parameters<typeof setPreferences>[0]) => {
    if (failCleanup && 'accountLegacyIgnoredOrigins' in patch) { failCleanup = false; throw failure }
    return setPreferences(patch)
  })

  await assert.rejects(r.service.deleteAccount(expected), failure)
  assert.deepEqual(deletionConfirmation(await r.service.status()), expected)
  assert.equal((await r.service.deleteAccount(expected)).status, 'signedOut')
  assert.equal(r.calls.filter(c => c.path === '/v1/account/delete').length, lostReply ? 3 : 2)
  assert.deepEqual((await readdir(r.dir)).filter(file => file.endsWith('.sealed')), [])
})

for (const lostReply of ['offline', 500] as const) for (const retryPath of ['delete', 'session'] as const) {
  test(`delete retry clears local identity after committed deletion lost as ${lostReply} and ${retryPath} returns 401`, async () => {
    const r = await rig(); const expected = await signInForDeletion(r)
    r.loseDeleteReply(lostReply)
    await assert.rejects(r.service.deleteAccount(expected), { message: "Can't reach HarnessDesk. Try again when you're online." })
    assert.equal((await r.service.status()).status, 'signedIn')
    assert.equal((await readdir(r.dir)).filter(file => file.endsWith('.sealed')).length, 1)
    if (retryPath === 'session') r.setNow(100_000_000)
    assert.equal((await r.service.deleteAccount(expected)).status, 'signedOut')
    assert.deepEqual(r.changes.at(-1), await r.service.status())
    assert.deepEqual((await readdir(r.dir)).filter(file => file.endsWith('.sealed')), [])
    assert.equal(r.calls.filter(c => c.path === '/v1/account/delete').length, retryPath === 'delete' ? 2 : 1)
    r.service.close()
  })
}
test('delete rate limiting has a distinct retry message and preserves the sealed identity', async () => {
  const r = await rig(); const expected = await signInForDeletion(r)
  const file = (await readdir(r.dir)).find(file => file.endsWith('.sealed'))!
  const before = await readFile(join(r.dir, file)); const changes = r.changes.length
  r.fault('/account/delete', 429)
  await assert.rejects(r.service.deleteAccount(expected), { message: 'Too many attempts. Try again in a few minutes.' })
  assert.equal((await r.service.status()).status, 'signedIn')
  assert.deepEqual(await readFile(join(r.dir, file)), before)
  assert.equal(r.changes.length, changes); r.service.close()
})
for (const failure of ['offline', 500] as const) test(`delete ${failure} carries the preview's real error code over the renderer wire`, async t => {
  const r = await rig(); t.after(() => r.service.close())
  const expected = await signInForDeletion(r); r.fault('/account/delete', failure)
  const wireDir = join(r.dir, 'wire-host'); await mkdir(wireDir)
  const harness = await start({}, wireDir); t.after(() => stop(harness))
  const call = harness.host.call.bind(harness.host)
  harness.host.call = ((method, params) => method === 'account/delete' ? r.service.deleteAccount(params as HostParams<'account/delete'>) : call(method, params)) as typeof harness.host.call
  const client = await Client.connect(harness.server); t.after(() => client.close())
  await assert.rejects(client.call('account/delete', expected), { code: 'accountCloudUnreachable', message: "Can't reach HarnessDesk. Try again when you're online." })
})

test('the relay gets its own token and a proof only while signed in and reachable, and the proof signs only its challenge', async () => {
  const r = await rig()
  await assert.rejects(r.service.relayAccess(), /Reachable/)
  await r.service.setReachable(true)
  await assert.rejects(r.service.relayAccess(), /Sign in/)
  await r.service.signIn(); r.approve(); await r.timers.shift()!()
  const access = await r.service.relayAccess()
  assert.equal(access.url, 'wss://relay.example.com')
  assert.equal(access.token, 'fake-relay-session', 'the account API token never goes to the relay')
  const challenge = 'C'.repeat(43)
  const proof = await access.prove(challenge)
  const deskPub = fromB64u(r.calls.find(c => c.path === '/v1/desk/session')!.body.deskPub!)
  assert.equal(access.deskId, await idFromPub(deskPub))
  assert.equal(await verifyEd25519(deskPub, fromB64u(proof), relayDeskProofMessage(access.deskId, challenge)), true)
  await assert.rejects(access.prove('not a challenge'), /not understood/)
  const sessions = r.calls.filter(c => c.path === '/v1/desk/session').length
  await r.service.relayAccess(true)
  assert.equal(r.calls.filter(c => c.path === '/v1/desk/session').length, sessions + 1)
  await r.service.setReachable(false)
  await assert.rejects(r.service.relayAccess(), /Reachable/)
  await r.service.signOut()
  await assert.rejects(access.prove(challenge), /signed out/)
  r.service.close()
})
/** What an account that cannot answer now sends: a paused database's 503 with Retry-After, a limit, an outage, no network. */
const unreachable = [[503, { 'retry-after': '30' }], [429, { 'retry-after': '60' }], [500, undefined], ['offline', undefined]] as const
test('a renewal the account cannot answer now leaves the desk signed in, and the next one goes through', async () => {
  const r = await rig(); await r.service.setReachable(true)
  await r.service.signIn(); r.approve(); await r.timers.shift()!()
  await r.service.relayAccess()
  const heard = r.changes.length
  for (const [status, headers] of unreachable) {
    r.fault('/desk/session', status, headers)
    await assert.rejects(r.service.relayAccess(true), `a ${status} renewal for the relay fails, and the relay link tries again later`)
    assert.equal((await r.service.status()).status, 'signedIn', `a ${status} is not a refusal`)
  }
  assert.equal(r.changes.length, heard, 'nothing was said to the phone link, so the relay is not stopped')
  r.clearFault('/desk/session')
  assert.equal((await r.service.relayAccess(true)).token, 'fake-relay-session')
  r.service.close()
})
test('a renewal that never reached the account says so, and one that may have reached it does not', async () => {
  const r = await rig(); await r.service.setReachable(true)
  await r.service.signIn(); r.approve(); await r.timers.shift()!()
  await r.service.relayAccess()
  const coded = (code: string) => Object.assign(new Error(code), { code })
  const failed = (cause: unknown) => new TypeError('fetch failed', { cause })
  const neverReached = async (): Promise<unknown> => r.service.relayAccess(true).then(() => 'answered', (error: { neverReached?: unknown }) => error.neverReached)
  // No name, no route, nobody listening, no connection in time: nothing of the request left for the account service.
  for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT']) {
    r.fault('/desk/session', failed(coded(code)))
    assert.equal(await neverReached(), true, code)
  }
  // Both address families tried, and neither had a way out.
  r.fault('/desk/session', failed(new AggregateError([coded('ENETUNREACH'), coded('EHOSTUNREACH')])))
  assert.equal(await neverReached(), true, 'every address failed before a connection')
  // It may have been sent: a connection that was made and lost, the client's own time limit, a failure that says nothing.
  for (const [what, fault] of [
    ['reset', failed(coded('ECONNRESET'))], ['socket closed', failed(coded('UND_ERR_SOCKET'))], ['no headers in time', failed(coded('UND_ERR_HEADERS_TIMEOUT'))],
    ['the 10 s limit', new DOMException('The operation was aborted due to timeout', 'TimeoutError')], ['no cause', new Error('offline')],
    ['one address connected and was lost', failed(new AggregateError([coded('ENETUNREACH'), coded('ECONNRESET')]))],
  ] as const) {
    r.fault('/desk/session', fault)
    // Said as false, not left unsaid: the link reads that as asked and unanswered, and waits a minute at most.
    assert.equal(await neverReached(), false, what)
  }
  // And anything it answered was heard: it says neither, and the link keeps its long wait.
  r.fault('/desk/session', 503, { 'retry-after': '30' })
  assert.equal(await neverReached(), undefined)
  assert.equal((await r.service.status()).status, 'signedIn')
  r.service.close()
})
test('a push that renews the session through a paused database is not sent, and the desk stays signed in', async () => {
  const r = await rig(); await r.service.setReachable(true)
  await r.service.signIn(); r.approve(); await r.timers.shift()!()
  r.setNow(200_000_000)
  const push = { deviceId, kid: 1, nonce: 'n'.repeat(16), ciphertext: 'c'.repeat(64), priority: 'high' as const, collapse: 'abc_-1' }
  for (const [status, headers] of unreachable) {
    r.fault('/desk/session', status, headers)
    await assert.rejects(r.service.sendPush(push))
    assert.equal((await r.service.status()).status, 'signedIn', `a ${status} is not a refusal`)
  }
  assert.equal(r.calls.some(c => c.path === '/v1/push/send'), false)
  r.clearFault('/desk/session')
  assert.equal(await r.service.sendPush(push), 'sent')
  r.service.close()
})
test('a desk signed out elsewhere is signed out here when the relay renews its session', async () => {
  const r = await rig(); await r.service.setReachable(true)
  await r.service.signIn(); r.approve(); await r.timers.shift()!()
  await r.service.relayAccess()
  r.fault('/desk/session', 401)
  await assert.rejects(r.service.relayAccess(true))
  const status = await r.service.status()
  assert.equal(status.status, 'signedOut')
  assert.match(status.error ?? '', /signed out/)
  assert.equal(status.held, undefined, 'no sign-in is held any more: what rested on it, a paired browser for one, goes')
  assert.equal(r.changes.at(-1), status, 'the phone link hears it, and stops the relay')
  await assert.rejects(r.service.relayAccess(), /Sign in/)
  r.service.close()
})
test('a desk signed out elsewhere is signed out here when it asks for an invite, and only then', async () => {
  const r = await rig({ assistants: true }); await r.service.setReachable(true)
  await r.service.signIn(); r.approve(); await r.timers.shift()!()
  const sessions = () => r.calls.filter(call => call.path === '/v1/desk/session').length
  const before = sessions()
  // Refused for what it asked: the sign-in stands, and with it what the account said it makes. No new session is asked for.
  for (const status of [400, 404, 429, 500, 'offline'] as const) {
    r.fault('/invites', status)
    await assert.rejects(r.service.createPhoneInvite('assistant'))
    assert.deepEqual([(await r.service.status()).status, (await r.service.status()).assistants], ['signedIn', true], String(status))
  }
  assert.equal(sessions(), before)
  // A session the account no longer takes, from a desk it still knows: a new one is asked for, and the desk stays signed in.
  r.faultOnce('/invites', 401)
  assert.equal((await r.service.createPhoneInvite('assistant')).relay, 'wss://relay.example.com')
  assert.deepEqual([sessions() - before, (await r.service.status()).status], [1, 'signedIn'])
  // Refused with a new session too: nothing was said of the desk itself, so it is asked once more and not again.
  r.fault('/invites', 401)
  await assert.rejects(r.service.createPhoneInvite('assistant'))
  assert.deepEqual([sessions() - before, (await r.service.status()).status], [2, 'signedIn'])
  r.fault('/desk/session', 401)
  await assert.rejects(r.service.createPhoneInvite('assistant'))
  const status = await r.service.status()
  assert.equal(status.status, 'signedOut')
  assert.match(status.error ?? '', /signed out/)
  assert.equal('assistants' in status, false, 'nothing offers to connect an assistant any more')
  assert.equal(r.changes.at(-1), status)
  r.service.close()
})
test('a push that has to renew the session follows a refusal the same way, and sends nothing', async () => {
  const r = await rig(); await r.service.setReachable(true)
  await r.service.signIn(); r.approve(); await r.timers.shift()!()
  r.setNow(200_000_000)
  r.fault('/desk/session', 401)
  await assert.rejects(r.service.sendPush({ deviceId, kid: 1, nonce: 'n'.repeat(16), ciphertext: 'c'.repeat(64), priority: 'high', collapse: 'abc_-1' }))
  assert.equal((await r.service.status()).status, 'signedOut')
  assert.equal(r.calls.some(c => c.path === '/v1/push/send'), false)
  r.service.close()
})
test('a cloud that names no relay token leaves the relay off rather than sending it the account token', async () => {
  const r = await rig({ relayToken: null }); await r.service.setReachable(true)
  await r.service.signIn(); r.approve(); await r.timers.shift()!()
  // The relay link takes this answer as final, so it goes back to off instead of renewing the session again and again.
  await assert.rejects(r.service.relayAccess(), (error: unknown) => error instanceof RelayUnavailableError && /did not name a relay/.test(error.message))
  r.service.close()
})
test('a relay token that is the account token, or not header text, is no relay token at all', async () => {
  for (const relayToken of ['fake-desk-session', 'line\nbreak']) {
    const r = await rig({ relayToken }); await r.service.setReachable(true)
    await r.service.signIn(); r.approve(); await r.timers.shift()!()
    await assert.rejects(r.service.relayAccess(), RelayUnavailableError)
    r.service.close()
  }
})
test('a desk holding a relay token it cannot use asks the account again, after Reachable off and on and after a restart', async () => {
  for (const [kind, bad] of [['missing', null], ['not header text', 'line\nbreak'], ['the account token', 'fake-desk-session']] as const) {
    const options: { relayToken: string | null } = { relayToken: bad }
    const r = await rig(options); await r.service.setReachable(true)
    await r.service.signIn(); r.approve(); await r.timers.shift()!()
    const asked = () => r.calls.filter(call => call.path === '/v1/desk/session').length
    const toggle = async () => { await r.service.setReachable(false); await r.service.setReachable(true) }
    await assert.rejects(r.service.relayAccess(), RelayUnavailableError, kind)
    let before = asked()
    await toggle()
    await assert.rejects(r.service.relayAccess(), RelayUnavailableError, kind)
    assert.equal(asked(), before + 1, `${kind}: the account is asked again while it still answers the same`)
    r.service.close()
    // A restart reads what sign-in saved, and the account now gives a good one.
    const restarted = new HarnessDeskAccount({ state: r.state, cipher: r.cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, changed: () => {} })
    await restarted.status()
    options.relayToken = 'fake-relay-session'
    before = asked()
    await restarted.setReachable(false); await restarted.setReachable(true)
    assert.equal((await restarted.relayAccess()).token, 'fake-relay-session', kind)
    assert.equal(asked(), before + 1, kind)
    await restarted.relayAccess()
    assert.equal(asked(), before + 1, `${kind}: a good one is kept and not asked for again`)
    restarted.close()
  }
})
test('a phone invite names the account service and the relay, and ends when the cloud says', async () => {
  const r = await rig(); await r.service.setReachable(true)
  await r.service.signIn(); r.approve(); await r.timers.shift()!()
  const seen: string[] = []
  const stop = r.service.onChange(status => seen.push(status.status))
  assert.deepEqual(await r.service.createPhoneInvite(), { invite: 'i'.repeat(43), api: 'https://cloud.example.com', relay: 'wss://relay.example.com', expiresAt: 99_999_000 })
  // What goes to the account: a phone's invite is asked with nothing in it, exactly as before kinds, so a service
  // that knows nothing of kinds still makes it. A browser's says it is a browser's, and that alone.
  const asked = () => r.calls.filter(call => call.path === '/v1/invites').map(call => call.body)
  assert.deepEqual(asked(), [{}])
  assert.equal((await r.service.createPhoneInvite('browser')).invite, 'i'.repeat(43))
  assert.deepEqual(asked(), [{}, { kind: 'browser' }])
  await r.service.setReachable(false)
  assert.deepEqual(seen, ['signedIn'])
  stop()
  await assert.rejects(r.service.createPhoneInvite(), /Reachable/)
  r.service.close()
})
test('a desk only connects to a relay origin over TLS, or to a loopback one in development', () => {
  assert.equal(relayOrigin('wss://relay.example.com'), 'wss://relay.example.com')
  assert.equal(relayOrigin('wss://relay.example.com/'), 'wss://relay.example.com')
  assert.equal(relayOrigin('ws://localhost:8787'), 'ws://localhost:8787')
  for (const bad of ['ws://relay.example.com', 'https://relay.example.com', 'wss://u:p@relay.example.com', 'wss://relay.example.com/v1', 'wss://relay.example.com?x=1', 'wss://relay.example.com#x', 'not a url', 42]) {
    assert.equal(relayOrigin(bad), undefined, String(bad))
  }
})


test('nickname save and reset preserve provider identity and persist encrypted metadata', async () => {
  const r = await rig({ approved: true }); await r.service.signIn(); await r.timers.shift()!()
  const updated = await r.service.updateProfile('Jane at work')
  assert.deepEqual(updated.account, { ...account, id: 'account-jane', nickname: 'Jane at work' })
  assert.deepEqual(r.calls.at(-1), { path: '/v1/account/profile', body: { nickname: 'Jane at work' } })
  const file = (await readdir(r.dir)).find(file => file.endsWith('.sealed'))!
  assert.equal(JSON.parse(cipher.decrypt(await readFile(join(r.dir, file)))).cached.account.nickname, 'Jane at work')
  assert.equal((await r.service.updateProfile(null)).account?.nickname, null)
  r.service.close()
})
test('nickname refuses signed-out edits and preserves previous identity on failure', async () => {
  const r = await rig({ approved: true })
  await assert.rejects(r.service.updateProfile('Jane'), /Sign in/)
  await r.service.signIn(); await r.timers.shift()!()
  r.fault('/account/profile', 500)
  await assert.rejects(r.service.updateProfile('Draft'), /unavailable/)
  assert.deepEqual((await r.service.status()).account, account)
  r.service.close()
})
test('older queued metadata refresh cannot overwrite a nickname save', async () => {
  const r = await rig({ approved: true }); await r.service.signIn(); await r.timers.shift()!()
  const release = r.holdRequest('/v1/desk/account'); const refresh = r.service.refreshPhones()
  await until(() => r.calls.filter(call => call.path === '/v1/desk/account').length === 2)
  const saving = r.service.updateProfile('Current Jane'); release(); await refresh; await saving
  assert.equal((await r.service.status()).account?.nickname, 'Current Jane')
  r.service.close()
})
test('closing an account fences an in-flight nickname response', async () => {
  const r = await rig({ approved: true }); await r.service.signIn(); await r.timers.shift()!()
  const release = r.holdRequest('/v1/account/profile'); const saving = r.service.updateProfile('Late Jane')
  await until(() => r.calls.some(call => call.path === '/v1/account/profile'))
  const before = r.changes.length; r.service.close(); release(); await saving
  assert.equal(r.changes.length, before)
  assert.deepEqual((await r.service.status()).account, account)
})

test('the desktop system name supplies the initial desk label and saved rename wins on restart', async () => {
  const r = await rig({ deskName: 'Studio Computer' })
  assert.equal((await r.service.status()).desk.name, 'Studio Computer')
  await r.service.renameDesk('Travel desk')
  assert.equal(r.service.deskName(), 'Travel desk')
  const next = new HarnessDeskAccount({ state: r.state, deskName: 'Different Computer', changed: () => {} })
  assert.equal((await next.status()).desk.name, 'Travel desk')
  assert.equal(r.calls.length, 0)
  next.close(); r.service.close()
})

test('the next read of the account observes another client nickname without a polling mechanism', async () => {
  const r = await rig({ approved: true }); await r.service.signIn(); await r.timers.shift()!()
  r.setRemoteNickname('Mobile Jane'); await r.service.refreshPhones()
  assert.equal((await r.service.status()).account?.nickname, 'Mobile Jane')
  r.service.close()
})
test('a nickname queued behind sign-out cannot update or restore the old account', async () => {
  const r = await rig({ approved: true }); await r.service.signIn(); await r.timers.shift()!()
  const signingOut = r.service.signOut(true)
  const saving = r.service.updateProfile('Old draft')
  await signingOut; await saving
  assert.equal((await r.service.status()).status, 'signedOut')
  assert.equal(r.calls.some(call => call.path === '/v1/account/profile'), false)
  r.service.close()
})

test('nickname responses from another account are rejected and host actor reads stay synchronous', async () => {
  const r = await rig({ approved: true }); await r.service.signIn(); await r.timers.shift()!()
  assert.deepEqual(r.service.userActor(), { kind: 'user' })
  await r.service.updateProfile('Work Jane')
  const requests = r.calls.length
  assert.deepEqual(r.service.userActor(), { kind: 'user', accountId: 'account-jane', name: 'Work Jane' })
  assert.equal(r.calls.length, requests)
  r.setProfileOwner('other-account')
  await assert.rejects(r.service.updateProfile('Wrong person'), /did not match/)
  assert.equal((await r.service.status()).account?.nickname, 'Work Jane')
  r.service.close()
})

/** The record file beside the sealed one: what a computer keeps of its account record outside the keystore. */
async function recordOf(dir: string): Promise<{ version: number; origin: string; deskId?: string; secret?: string } | undefined> {
  const file = (await readdir(dir)).find(name => name.endsWith('.desk.json'))
  return file === undefined ? undefined : JSON.parse(await readFile(join(dir, file), 'utf8'))
}
/** The record file's id, after checking it belongs to this origin and carries a secret of the right shape. */
async function recordedId(dir: string): Promise<string | undefined> {
  const record = await recordOf(dir)
  if (record === undefined) return undefined
  assert.equal(record.version, 1); assert.equal(record.origin, 'https://cloud.example.com')
  assert.match(record.secret ?? '', /^[A-Za-z0-9_-]{43}$/, 'the record keeps a 32-byte secret')
  return record.deskId
}
test('an unreadable saved desk record survives sign-in and can be reused on retry', async (t) => {
  const r = await rig()
  t.after(() => r.service.close())
  const origin = 'https://cloud.example.com'
  const file = accountRecordFile(r.dir, origin)
  const deskId = 'A'.repeat(22)
  const secret = 'A'.repeat(43)
  const original = JSON.stringify({ version: 1, origin, deskId, secret }) + '\n'
  await writeFile(file, original)
  const realRead = fs.readFile
  const read = t.mock.method(fs, 'readFile', async (...args: Parameters<typeof realRead>) => {
    if (args[0] === file) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' })
    return realRead(...args)
  })
  syncBuiltinESMExports()
  let failure: unknown
  try {
    assert.equal((await r.service.status()).status, 'signedOut')
    failure = await r.service.signIn().catch((error: unknown) => error)
  } finally {
    read.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(await readFile(file, 'utf8'), original)
  assert.equal((failure as Error | undefined)?.message, `HarnessDesk could not read ${file}. Give your user access to it, then try again.`)
  assert.equal(r.calls.length, 0)
  assert.equal(r.opened.length, 0)
  const status = await r.service.signIn()
  assert.equal(status.status, 'pending')
  const started = r.calls.find(c => c.path === '/v1/desk-link/start')!.body
  assert.equal(started.replaces, deskId)
  assert.equal(started.recordSecret, secret)
  assert.equal(await readFile(file, 'utf8'), original)
})

test('a signed-in desk still opens while its saved record is unreadable', async (t) => {
  const r = await rig()
  t.after(() => r.service.close())
  await r.service.signIn()
  r.approve()
  await r.timers.shift()!()
  r.service.close()
  const origin = 'https://cloud.example.com'
  const file = accountRecordFile(r.dir, origin)
  const original = await readFile(file, 'utf8')
  const reopened = new HarnessDeskAccount({ state: r.state, cipher: r.cipher, cloudUrl: origin,
    now: () => 1_000_000, fetch: r.request, changed: () => {} })
  t.after(() => reopened.close())

  const realRead = fs.readFile
  const read = t.mock.method(fs, 'readFile', async (...args: Parameters<typeof realRead>) => {
    if (args[0] === file) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' })
    return realRead(...args)
  })
  syncBuiltinESMExports()
  try {
    const status = await reopened.status()
    assert.equal(status.status, 'signedIn')
    assert.equal(status.account?.email, 'jane@example.com')
    assert.equal(await realRead(file, 'utf8'), original)
    r.calls.length = 0
    await assert.rejects(reopened.deleteAccount({ accountId: status.account!.id, signInGeneration: status.signInGeneration! }), { message: `HarnessDesk could not read ${file}. Give your user access to it, then try again.` })
    assert.equal(r.calls.some(call => call.path === '/v1/account/delete'), false)
    assert.equal(await realRead(file, 'utf8'), original)
  } finally {
    read.mock.restore()
    syncBuiltinESMExports()
  }
  const refreshed = await reopened.refreshPhones()
  assert.equal(refreshed.status, 'signedIn')
  assert.equal(refreshed.error, undefined)
  assert.equal(await readFile(file, 'utf8'), original)
})

/** The damaged record files put aside beside the record. */
const recordsAside = async (dir: string) => (await readdir(dir)).filter(name => name.includes('.desk.json.damaged-'))
for (const [how, text] of [['empty', ''], ['cut short', '{"version":1,"origin":"https://cloud.exa'], ['another shape', '[]']] as const) {
  test(`a saved desk record that is ${how} is put aside, and the person signs in`, async t => {
    const r = await rig()
    t.after(() => r.service.close())
    const file = accountRecordFile(r.dir, 'https://cloud.example.com')
    await writeFile(file, text)
    assert.equal((await r.service.signIn()).status, 'pending')
    r.approve(); await r.timers.shift()!()
    assert.equal((await r.service.status()).status, 'signedIn')
    const kept = await recordsAside(r.dir)
    assert.equal(kept.length, 1)
    assert.equal(await readFile(join(r.dir, kept[0]!), 'utf8'), text, 'the damaged record is kept as it was')
    assert.ok(await recordedId(r.dir), 'and a new one is in its place')
  })
}

test('a saved desk record that cannot be opened at all says so, with what to do', async t => {
  const r = await rig()
  t.after(() => r.service.close())
  const file = accountRecordFile(r.dir, 'https://cloud.example.com')
  await mkdir(file)
  await assert.rejects(r.service.signIn(), { message: `HarnessDesk could not read ${file}. A folder is in its place. Move the folder away, then try again.` })
  assert.deepEqual(await recordsAside(r.dir), [])
  await rm(file, { recursive: true })
  assert.equal((await r.service.signIn()).status, 'pending')
})

test('Delete account stays refused while the saved desk record is damaged, and signing in again opens it', async t => {
  const r = await rig()
  t.after(() => r.service.close())
  const confirmed = await signInForDeletion(r)
  const file = accountRecordFile(r.dir, 'https://cloud.example.com')
  await writeFile(file, '{"version":1,"ori')
  await assert.rejects(r.service.deleteAccount(confirmed), /is damaged, so it is not certain whose account this is\. Sign out, sign in again/)
  assert.equal(r.calls.some(call => call.path === '/v1/account/delete'), false)
  assert.equal(await readFile(file, 'utf8'), '{"version":1,"ori', 'and nothing of it was moved')
  await r.service.signOut(); r.unrevoke()
  await r.service.signIn()
  while ((await r.service.status()).status === 'pending') await r.timers.shift()!()
  await r.service.deleteAccount(deletionConfirmation(await r.service.status()))
  assert.equal(r.calls.some(call => call.path === '/v1/account/delete'), true)
})

/** Signs in once, then loses the key the way a keystore does: the sealed file goes, the record beside it stays. */
async function signedInThenKeyLost() {
  const r = await rig()
  await r.service.signIn()
  const first = r.calls.find(c => c.path === '/v1/desk-link/start')!.body
  assert.equal('replaces' in first, false, 'a computer signing in for the first time has no record to reuse')
  // The secret is kept before the sign-in starts, so an approval that lands while the app is closed still has it.
  assert.equal(first.recordSecret, (await recordOf(r.dir))?.secret)
  r.approve(); await r.timers.shift()!()
  assert.equal((await r.service.status()).status, 'signedIn')
  const firstId = await idFromPub(fromB64u(first.deskPub!))
  assert.equal(await recordedId(r.dir), firstId)
  assert.equal(r.calls.find(c => c.path === '/v1/desk/session')!.body.recordSecret, first.recordSecret)
  r.service.close()
  for (const file of (await readdir(r.dir)).filter(name => name.endsWith('.sealed'))) await rm(join(r.dir, file))
  const timers: (() => Promise<void>)[] = []
  const reopen = () => new HarnessDeskAccount({ state: r.state, cipher: r.cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request,
    openExternal: async () => {}, changed: () => {}, setTimer: fn => { timers.push(fn); return fn } })
  const again = reopen()
  assert.equal((await again.status()).status, 'signedOut')
  r.calls.length = 0
  await again.signIn()
  const start = r.calls.find(c => c.path === '/v1/desk-link/start')!.body
  return { r, again, reopen, timers, first, firstId, start }
}

test('a computer that lost its key asks the account to reuse its record, and signs in as that record', async () => {
  const { r, again, reopen, timers, first, firstId, start } = await signedInThenKeyLost()
  assert.notEqual(start.deskPub, first.deskPub, 'signing in again makes a new key')
  assert.equal(start.replaces, firstId, 'and names the record this computer had')
  assert.equal(start.recordSecret, first.recordSecret, 'with the secret that shows it is the same computer')
  r.reuseRecord(firstId); await timers.shift()!()
  assert.equal((await again.status()).status, 'signedIn')
  assert.equal(r.calls.find(c => c.path === '/v1/desk/session')!.body.deskId, firstId, 'a session for the reused record names it')
  // The relay sees the reused record, proved with the new key.
  await again.setReachable(true)
  const access = await again.relayAccess()
  assert.equal(access.deskId, firstId)
  const challenge = 'C'.repeat(43)
  assert.equal(await verifyEd25519(fromB64u(start.deskPub!), fromB64u(await access.prove(challenge)), relayDeskProofMessage(firstId, challenge)), true)
  // Unlinking a phone names that record too (the fake refuses any other).
  await again.unlinkPhone(deviceId)
  assert.equal(await recordedId(r.dir), firstId)
  again.close()
  // The approval is kept in the sealed file: a restart goes on signing in as the reused record.
  const restarted = reopen()
  assert.equal((await restarted.status()).status, 'signedIn')
  r.calls.length = 0
  await restarted.setReachable(true)
  assert.equal((await restarted.relayAccess(true)).deskId, firstId)
  assert.equal(r.calls.find(c => c.path === '/v1/desk/session')!.body.deskId, firstId)
  // Signing out takes the reused record off the account, and keeps the record file for the next sign-in.
  await restarted.signOut()
  assert.equal(r.calls.find(c => c.path === '/v1/desks/revoke')!.body.deskId, firstId)
  assert.equal(await recordedId(r.dir), firstId)
  restarted.close()
})

test('an account that makes a new record instead is followed, and the computer keeps that one', async () => {
  const { r, again, timers, firstId, start } = await signedInThenKeyLost()
  assert.equal(start.replaces, firstId)
  // A service older than reuse ignores `replaces` and approves the new key as a record of its own.
  r.reuseRecord(undefined); await timers.shift()!()
  assert.equal((await again.status()).status, 'signedIn')
  const newId = await idFromPub(fromB64u(start.deskPub!))
  assert.equal('deskId' in r.calls.find(c => c.path === '/v1/desk/session')!.body, false, 'a desk on its own record sends what it always sent')
  assert.equal(await recordedId(r.dir), newId)
  again.close()
})

test('an approval that names a record the sign-in did not ask for is refused', async () => {
  const { r, again, timers, start } = await signedInThenKeyLost()
  assert.ok(start.replaces)
  r.reuseRecord('C'.repeat(21) + 'A'); await timers.shift()!()
  const status = await again.status()
  assert.equal(status.status, 'signedOut'); assert.equal(status.error, 'The approved desk did not match this desk.')
  assert.equal(r.calls.some(c => c.path === '/v1/desk/session'), false)
  again.close()
})

test('a sign-in that quit after its approval reused the record leaves that record on the account', async () => {
  const { r, again, reopen, firstId, start } = await signedInThenKeyLost()
  assert.equal(start.replaces, firstId)
  r.reuseRecord(firstId)
  // The app quits before it hears of the approval; the next start tidies the unfinished sign-in up.
  again.close()
  r.calls.length = 0
  const next = reopen()
  assert.equal((await next.status()).status, 'signedOut')
  assert.ok(r.calls.some(c => c.path === '/v1/desk-link/poll'))
  assert.equal(r.calls.some(c => c.path === '/v1/desks/revoke'), false, 'the reused record and its phones were there before this sign-in')
  next.close()
})

test('deleting the account forgets the computer’s record; signing out keeps it for the next sign-in', async () => {
  const r = await rig()
  await signInForDeletion(r)
  const firstId = await idFromPub(fromB64u(r.calls.find(c => c.path === '/v1/desk-link/start')!.body.deskPub!))
  await r.service.signOut()
  assert.equal(await recordedId(r.dir), firstId)
  r.unrevoke(); r.calls.length = 0
  await r.service.signIn()
  assert.equal(r.calls.find(c => c.path === '/v1/desk-link/start')!.body.replaces, firstId)
  await r.timers.shift()!()
  assert.equal((await r.service.status()).status, 'signedIn')
  await r.service.deleteAccount(deletionConfirmation(await r.service.status()))
  assert.equal(await recordOf(r.dir), undefined)
  r.service.close()
})

test('a desk signed in before it kept its record keeps it on the next start, and gives the record its secret', async () => {
  const r = await rig()
  await r.service.signIn(); r.approve(); await r.timers.shift()!(); r.service.close()
  const id = await idFromPub(fromB64u(r.calls.find(c => c.path === '/v1/desk-link/start')!.body.deskPub!))
  for (const file of (await readdir(r.dir)).filter(name => name.endsWith('.desk.json'))) await rm(join(r.dir, file))
  const reopened = new HarnessDeskAccount({ state: r.state, cipher: r.cipher, cloudUrl: 'https://cloud.example.com', now: () => 1_000_000, fetch: r.request, changed: () => {} })
  assert.equal((await reopened.status()).status, 'signedIn')
  assert.equal(await recordedId(r.dir), id)
  r.calls.length = 0
  await reopened.setReachable(true)
  await reopened.relayAccess(true)
  const session = r.calls.find(c => c.path === '/v1/desk/session')!.body
  assert.equal('deskId' in session, false)
  assert.equal(session.recordSecret, (await recordOf(r.dir))?.secret, 'the key that holds the record names its secret')
  reopened.close()
})
