import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { CredentialBroker } from '../src/credentials.js'
import { credentialMethods } from '../src/methods/credentials.js'

const ENDPOINT = { kind: 'endpoint' } as const

/**
 * The broker's one promise: values go in and never come back out through any
 * describable surface. `resolve` exists for the gateway and is tested as such.
 */

test('references out, values never; the file is private to the user', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-creds-'))
  const path = join(dir, 'credentials.json')
  const broker = new CredentialBroker(path)
  try {
    const ref = await broker.store('Anthropic', 'super-secret-value', ENDPOINT)
    assert.match(ref, /^cred_[0-9a-f]+$/)

    const described = await broker.describe()
    assert.equal(described.length, 1)
    assert.equal(described[0]!.name, 'Anthropic')
    // The whole describable surface, serialised, contains no value.
    assert.ok(!JSON.stringify(described).includes('super-secret-value'))

    const mode = (await stat(path)).mode & 0o777
    assert.equal(mode, 0o600, 'the store is readable by its owner alone')

    // resolve() — the gateway's path — returns the value…
    assert.equal(await broker.resolve(ref), 'super-secret-value')

    await broker.delete(ref)
    assert.equal((await broker.describe()).length, 0)
    await assert.rejects(broker.resolve(ref), /no longer exists/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a cipher protects the bytes at rest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-creds-'))
  const path = join(dir, 'credentials.json')
  const broker = new CredentialBroker(path, {
    protection: 'test cipher',
    encrypt: (value) => Buffer.from([...Buffer.from(value, 'utf8')].map((byte) => byte ^ 0x5f)),
    decrypt: (blob) => Buffer.from([...blob].map((byte) => byte ^ 0x5f)).toString('utf8'),
  })
  try {
    const ref = await broker.store('key', 'plaintext-marker', ENDPOINT)
    const raw = await readFile(path, 'utf8')
    assert.ok(!raw.includes('plaintext-marker'), 'the value is not stored as typed')
    assert.ok(!Buffer.from(raw).includes(Buffer.from('plaintext-marker').toString('base64')))
    assert.equal(await broker.resolve(ref), 'plaintext-marker')
    assert.equal(broker.protection, 'test cipher')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('empty names and empty values are refused', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-creds-'))
  const broker = new CredentialBroker(join(dir, 'credentials.json'))
  try {
    await assert.rejects(broker.store('  ', 'x', ENDPOINT), /needs a name/)
    await assert.rejects(broker.store('name', '', ENDPOINT), /protects nothing/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

/**
 * Two unrelated kinds of secret in one store, told apart by what was recorded
 * rather than by what the name looks like.
 *
 * A key a *route* refers to is removed with the route, or by hand from
 * Settings. A key an *agent* signs in with is cleared from that agent's own
 * page, through `runtime/apiKey/clear`, which also reloads the runtime's
 * secrets — so listing one beside the other, as an orphan with a Remove, is
 * an invitation to break an agent's sign-in. The first attempt read the kind
 * back out of the name; review pointed out that a route a user calls
 * `agent:codex:OPENAI_API_KEY` is stored as `…KEY key` and read as the
 * agent's own.
 */
test('a secret says which agent it signs in, and a route key never claims to', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-creds-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const broker = new CredentialBroker(join(dir, 'credentials.json'))

  await broker.put(CredentialBroker.secretName('codex', 'OPENAI_API_KEY'), 'sk-agent', 'codex')
  const route = await broker.store('Acme proxy key', 'sk-route', ENDPOINT)
  /* The collision, spelled out: a user names an endpoint after the shape of
     an agent secret, and the dialog appends ` key`. */
  const lookalike = await broker.store('agent:codex:OPENAI_API_KEY key', 'sk-route-2', ENDPOINT)

  const listed = await broker.describe()
  const by = (ref: string) => listed.find((one) => one.ref === ref)
  assert.equal(by(route)?.agent, null)
  assert.equal(by(lookalike)?.agent, null, 'a route key is a route key whatever it is called')
  assert.equal(
    listed.find((one) => one.name === CredentialBroker.secretName('codex', 'OPENAI_API_KEY'))?.agent,
    'codex',
  )
})

test('a secret stored before the kind was recorded is still read as the agent’s', async (t) => {
  /* The migration, and the direction it has to fail in: without the fallback
     every key already on a user's disk would read as a route's on the first
     launch after this change — which is the reading that puts a Remove beside
     an agent's credentials. */
  const dir = await mkdtemp(join(tmpdir(), 'hd-creds-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'credentials.json')
  // Written the way `put` wrote it before it carried the agent: no mark at all.
  const name = CredentialBroker.secretName('claude', 'ANTHROPIC_API_KEY')
  await writeFile(path, JSON.stringify({ cred_old: { name, createdAt: 1, blob: Buffer.from('sk-old').toString('base64') } }))
  assert.equal((await new CredentialBroker(path).describe())[0]?.agent, 'claude')
})

test('a key whose writer is on record is not read by its name', async (t) => {
  /* The lookalike again, without the ` key` the dialog appends: a name with
     the exact shape of an agent's secret. The name is all there is to go on
     for an entry older than the record; this one's writer is on record. */
  const dir = await mkdtemp(join(tmpdir(), 'hd-creds-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const broker = new CredentialBroker(join(dir, 'credentials.json'))
  const ref = await broker.store('agent:codex:OPENAI_API_KEY', 'sk-route', ENDPOINT)
  const one = (await broker.describe()).find((entry) => entry.ref === ref)
  assert.equal(one?.writer, 'endpoint')
  assert.equal(one?.agent, null)
})

test('each key is listed as its writer said, and a writer this host does not know is nobody’s', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-creds-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'credentials.json')
  const blob = Buffer.from('sk').toString('base64')
  /* Two entries this host never writes: one older than the record, as a
     user's store holds them, and one a newer host wrote with a kind this one
     has never heard of. */
  await writeFile(
    path,
    JSON.stringify({
      cred_legacy: { name: 'Old proxy key', createdAt: 1, blob },
      cred_newer: { name: 'Plugin key', createdAt: 1, blob, writer: 'plugin' },
    }),
  )
  const broker = new CredentialBroker(path)
  await broker.store('Acme proxy key', 'sk-route', ENDPOINT)
  const live = await broker.store('Acme gateway key', 'sk-gw', { kind: 'gateway' })
  await broker.store('Gone gateway key', 'sk-gw-2', { kind: 'gateway' })
  await broker.put(CredentialBroker.secretName('codex', 'OPENAI_API_KEY'), 'sk-agent', 'codex')
  const ctx = {
    credentials: broker,
    accounts: { gatewayCredentials: () => [{ ref: live, name: 'Acme gateway' }] },
  }
  const listed = await credentialMethods['credentials/list'](ctx as never)
  const owner = (name: string) => listed.find((one) => one.name === name)?.owner

  assert.deepEqual(owner('Acme proxy key'), { kind: 'endpoint' })
  assert.deepEqual(owner('Old proxy key'), { kind: 'endpoint' }, 'read as it was before the record')
  assert.deepEqual(owner('Acme gateway key'), { kind: 'gateway', of: 'Acme gateway' })
  assert.deepEqual(owner(CredentialBroker.secretName('codex', 'OPENAI_API_KEY')), { kind: 'agent', of: 'codex' })
  assert.equal(owner('Plugin key'), null)
  assert.equal(owner('Gone gateway key'), null)
})

test('concurrent store calls under cold start do not lose entries or fail with ENOENT (#305)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-creds-concurrent-'))
  try {
    const path = join(dir, 'credentials.json')
    const broker = new CredentialBroker(path)

    // Control: sequential storage works
    const controlRef = await broker.store('control-key', 'control-val', ENDPOINT)
    assert.match(controlRef, /^cred_/)

    // Cold-start concurrency test: new broker instance on fresh path
    const coldPath = join(dir, 'cold-credentials.json')
    const coldBroker = new CredentialBroker(coldPath)

    const [ref1, ref2] = await Promise.all([
      coldBroker.store('key1', 'val1', ENDPOINT),
      coldBroker.store('key2', 'val2', ENDPOINT),
    ])

    const described = await coldBroker.describe()
    assert.equal(described.length, 2, 'both credentials are retained in memory and on disk')
    assert.equal(await coldBroker.resolve(ref1), 'val1')
    assert.equal(await coldBroker.resolve(ref2), 'val2')

    // Reload from disk to verify both made it to file
    const fresh = new CredentialBroker(coldPath)
    const freshDescribed = await fresh.describe()
    assert.equal(freshDescribed.length, 2, 'both credentials are persisted on disk')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('concurrent store calls on cold start without single-flight load lose map entries in memory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-creds-load-race-'))
  try {
    const path = join(dir, 'credentials.json')
    // Pre-populate with existing file so readFile takes an asynchronous tick
    await writeFile(path, JSON.stringify({ cred_existing: { name: 'existing', createdAt: 1, blob: Buffer.from('val').toString('base64') } }))

    const broker = new CredentialBroker(path)
    const [ref1, ref2] = await Promise.all([
      broker.store('key1', 'val1', ENDPOINT),
      broker.store('key2', 'val2', ENDPOINT),
    ])

    const described = await broker.describe()
    assert.equal(described.length, 3, 'both new entries plus existing are retained')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('concurrent put calls under cold start replace existing cleanly without loss (#305)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-creds-put-'))
  try {
    const path = join(dir, 'credentials.json')
    const broker = new CredentialBroker(path)

    await Promise.all([
      broker.put('agent:codex:KEY1', 'val1', 'codex'),
      broker.put('agent:codex:KEY2', 'val2', 'codex'),
    ])

    const described = await broker.describe()
    assert.equal(described.length, 2)
    assert.ok(described.some((d) => d.name === 'agent:codex:KEY1'))
    assert.ok(described.some((d) => d.name === 'agent:codex:KEY2'))

    const fresh = new CredentialBroker(path)
    assert.equal((await fresh.describe()).length, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('null or malformed entries in credential file do not crash broker methods (#499)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-creds-malformed-'))
  try {
    const path = join(dir, 'credentials.json')
    await writeFile(
      path,
      JSON.stringify({
        bad_null: null,
        bad_primitive: 'string',
        bad_number: 123,
        bad_no_name: { createdAt: 0, blob: 'AAAA' },
        good: {
          name: 'my-secret',
          createdAt: 1000,
          blob: Buffer.from('super-secret').toString('base64'),
        },
      }),
    )

    const broker = new CredentialBroker(path)
    await broker.warm()

    // peek with matching name
    assert.equal(broker.peek('my-secret'), 'super-secret')
    // peek with non-existent name
    assert.equal(broker.peek('non-existent'), undefined)

    // describe filters out malformed entries
    const described = await broker.describe()
    assert.equal(described.length, 1)
    assert.equal(described[0]!.name, 'my-secret')

    // put works and does not fail on previous malformed entries
    await broker.put('new-secret', 'new-val', 'codex')
    assert.equal(broker.peek('new-secret'), 'new-val')

    // resolve invalid ref does not crash
    await assert.rejects(broker.resolve('bad_null'), /no longer exists/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

const leadCipher = {
  protection: 'synthetic test cipher',
  encrypt: (value: string) => Buffer.from([...Buffer.from(value)].map(byte => byte ^ 0x5f)),
  decrypt: (blob: Buffer) => Buffer.from([...blob].map(byte => byte ^ 0x5f)).toString(),
}

test('Lead provider keys expose only configured/protection metadata and are never endpoint keys', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-lead-keys-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'credentials.json'), key = 'sk-test-not-real-0000'
  const broker = new CredentialBroker(path, leadCipher)
  assert.deepEqual(await broker.leadStatus('anthropic'), { configured: false, protection: leadCipher.protection, readable: true })
  await broker.storeLead('anthropic', key)
  assert.deepEqual(await broker.leadStatus('anthropic'), { configured: true, protection: leadCipher.protection, readable: true })
  assert.equal(await broker.resolveLead('anthropic'), key)
  const listed = await credentialMethods['credentials/list']({ credentials: broker, accounts: { gatewayCredentials: () => [] } } as never)
  assert.equal(listed.find(entry => entry.name === 'lead:anthropic'), undefined)
  assert.ok(!JSON.stringify([listed, await broker.leadStatus('anthropic')]).includes(key))
  const raw = await readFile(path, 'utf8')
  assert.ok(!raw.includes(key)); assert.ok(!raw.includes(Buffer.from(key).toString('base64')))
  assert.equal(Object.values(JSON.parse(raw) as Record<string, { provider: string }>)[0]?.provider, 'anthropic')
  assert.equal(await new CredentialBroker(path, leadCipher).resolveLead('anthropic'), key)
})

test('a Lead key under another protection is unreadable for good; a keystore that throws is locked, and asked again every time', async t => {
  const { leadKeyProblem } = await import('../src/credentials.js')
  const dir = await mkdtemp(join(tmpdir(), 'hd-lead-keys-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'credentials.json'), key = 'sk-test-not-real-0000'
  await new CredentialBroker(path, leadCipher).storeLead('anthropic', key)
  // A keystore that will not release the key right now (locked, or no interaction allowed after sleep): decrypt throws.
  let locked = true, decrypts = 0
  const keystore = new CredentialBroker(path, { ...leadCipher, decrypt(blob: Buffer) { decrypts++; if (locked) throw new Error(`keystore refused ${key}`); return leadCipher.decrypt(blob) } })
  assert.deepEqual(await keystore.leadStatus('anthropic'), { configured: true, protection: leadCipher.protection, readable: true, locked: true })
  const refused = await keystore.resolveLead('anthropic').then(() => null, error => error)
  assert.equal(leadKeyProblem(refused), 'locked'); assert.ok(!String(refused.message).includes(key))
  // Nothing about the failure is remembered: once the keystore opens, the very next call reads the key.
  const before = decrypts
  await keystore.leadStatus('anthropic')
  assert.ok(decrypts > before, 'a failure is asked about again')
  locked = false
  assert.deepEqual(await keystore.leadStatus('anthropic'), { configured: true, protection: leadCipher.protection, readable: true })
  assert.equal(await keystore.resolveLead('anthropic'), key)
  // Only success is remembered: a status read after it decrypts nothing, and a later lock is told by the resolve itself.
  const settled = decrypts
  await keystore.leadStatus('anthropic'); await keystore.leadStatus('anthropic')
  assert.equal(decrypts, settled)
  locked = true
  assert.equal(leadKeyProblem(await keystore.resolveLead('anthropic').then(() => null, error => error)), 'locked')
  // A blob another cipher wrote is the one case that is final, and is decided without asking the cipher at all.
  let asked = 0
  const other = new CredentialBroker(path, { ...leadCipher, protection: 'another keystore', decrypt(blob: Buffer) { asked++; return leadCipher.decrypt(blob) } })
  assert.deepEqual(await other.leadStatus('anthropic'), { configured: true, protection: leadCipher.protection, readable: false })
  assert.equal(leadKeyProblem(await other.resolveLead('anthropic').then(() => null, error => error)), 'unreadable')
  assert.equal(asked, 0)
  // Entering it again on that build fixes it.
  await other.storeLead('anthropic', 'sk-test-not-real-0001')
  assert.deepEqual(await other.leadStatus('anthropic'), { configured: true, protection: 'another keystore', readable: true })
  await other.deleteLead('anthropic')
  assert.deepEqual(await other.leadStatus('anthropic'), { configured: false, protection: 'another keystore', readable: true })
  assert.equal(leadKeyProblem(await other.resolveLead('anthropic').then(() => null, error => error)), 'missing')
  assert.equal(leadKeyProblem(new Error('anything else')), null); assert.equal(leadKeyProblem(null), null)
})

test('a Lead key sealed with an older key is unreadable at once; a store that does not answer is locked', async t => {
  const { leadKeyProblem } = await import('../src/credentials.js')
  const dir = await mkdtemp(join(tmpdir(), 'hd-lead-keys-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'credentials.json'), key = 'sk-test-not-real-0000'
  await new CredentialBroker(path, leadCipher).storeLead('anthropic', key)
  const saved = await readFile(path, 'utf8')
  const refuse = (): never => { throw new Error('refused') }
  // The keychain item was made anew: the same protection by name, and what the older key sealed does not open.
  const words: string[] = []
  const newer = {
    protection: leadCipher.protection,
    encrypt: (value: string) => { words.push(value); return Buffer.from(`newer:${value}`) },
    decrypt: (blob: Buffer) => blob.toString().startsWith('newer:') ? blob.toString().slice(6) : refuse(),
  }
  const broker = new CredentialBroker(path, newer)
  assert.deepEqual(await broker.leadStatus('anthropic'), { configured: true, protection: leadCipher.protection, readable: false })
  assert.equal(leadKeyProblem(await broker.resolveLead('anthropic').then(() => null, error => error)), 'unreadable')
  assert.equal(await readFile(path, 'utf8'), saved, 'asking writes nothing')
  assert.equal(new Set(words).size, 1, 'one fixed word'); assert.notEqual(words[0], key)
  // Entering it again is the fix.
  await broker.storeLead('anthropic', 'sk-test-not-real-0001')
  assert.equal(await broker.resolveLead('anthropic'), 'sk-test-not-real-0001')
  await writeFile(path, saved)
  let asked = 0
  for (const [name, cipher] of [
    ['locked keychain', { ...leadCipher, encrypt: refuse, decrypt: refuse }],
    ['seals and opens nothing', { ...leadCipher, decrypt: refuse }],
    ['gives back another word', { ...leadCipher, encrypt: () => Buffer.from('word'), decrypt: (blob: Buffer) => blob.toString() === 'word' ? 'another word' : refuse() }],
    ['hung before it refused', { ...leadCipher, encrypt: (value: string) => { asked++; return leadCipher.encrypt(value) },
      decrypt: () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600); return refuse() } }],
  ] as const) {
    const closed = new CredentialBroker(path, cipher)
    assert.deepEqual(await closed.leadStatus('anthropic'), { configured: true, protection: leadCipher.protection, readable: true, locked: true }, name)
    assert.equal(leadKeyProblem(await closed.resolveLead('anthropic').then(() => null, error => error)), 'locked', name)
  }
  assert.equal(asked, 0, 'a store that hung is not asked a second question')
})

const pause = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }
const refused = (): never => { throw new Error('refused') }
/** Another key than `leadCipher`'s under the same name, slow to refuse what it cannot open. */
const slowNewer = (state: { locked: boolean }) => ({
  protection: leadCipher.protection,
  encrypt: (value: string) => state.locked ? refused() : Buffer.from(`newer:${value}`),
  decrypt: (blob: Buffer) => { if (!state.locked && blob.toString().startsWith('newer:')) return blob.toString().slice(6); pause(520); return refused() },
})
test('a store slow to refuse a Lead key is asked again when the person pressed, and what it said then stands', async t => {
  const { leadKeyProblem } = await import('../src/credentials.js')
  const dir = await mkdtemp(join(tmpdir(), 'hd-lead-keys-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'credentials.json')
  await new CredentialBroker(path, leadCipher).storeLead('anthropic', 'sk-test-not-real-0000')
  const store = { locked: false }, broker = new CredentialBroker(path, slowNewer(store))
  const standing = async (pressed = false) => { const { readable, locked } = await broker.leadStatus('anthropic', pressed); return { readable, locked } }
  const locked = { readable: true, locked: true }, unreadable = { readable: false, locked: undefined }
  assert.deepEqual(await standing(), locked, 'by itself the desk asks a slow store nothing more')
  assert.deepEqual(await standing(true), unreadable)
  assert.deepEqual(await standing(), unreadable, 'a slow read after the press does not take the answer back')
  assert.equal(leadKeyProblem(await broker.resolveLead('anthropic').then(() => null, error => error)), 'unreadable')
  // A press that meets a store that does not answer is told so, and the earlier answer goes.
  store.locked = true
  assert.deepEqual(await standing(true), locked); assert.deepEqual(await standing(), locked)
})

test('a Lead key read after it was called lost is never called lost again, not even by a slow refusal', async t => {
  const { leadKeyProblem } = await import('../src/credentials.js')
  const dir = await mkdtemp(join(tmpdir(), 'hd-lead-keys-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'credentials.json'), key = 'sk-test-not-real-0000'
  await new CredentialBroker(path, leadCipher).storeLead('anthropic', key)
  let refusals = 2, slow = false
  const broker = new CredentialBroker(path, { ...leadCipher, decrypt: (blob: Buffer) => {
    const value = leadCipher.decrypt(blob)
    if (value === key && slow) { pause(520); return refused() }
    return value === key && refusals-- > 0 ? refused() : value
  } })
  const problem = () => broker.resolveLead('anthropic').then(() => null, error => leadKeyProblem(error))
  assert.equal(await problem(), 'unreadable', 'two refusals in a row: the known limit')
  assert.equal(await problem(), null, 'recovered')
  slow = true
  assert.equal(await problem(), 'locked')
})

test('a saved sign-in sealed with an older key says it can no longer be read; a locked store keeps its words', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-sign-ins-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'credentials.json')
  const item = (await new CredentialBroker(path, leadCipher).addSignIn({ site: 'https://acme.dev', username: 'jane@acme.dev', password: 'fake password', seed: 'JBSWY3DPEHPK3PXP' })).items[0]!
  const saved = await readFile(path, 'utf8')
  const newer = { protection: leadCipher.protection, encrypt: (value: string) => Buffer.from(`newer:${value}`), decrypt: (blob: Buffer) => blob.toString().startsWith('newer:') ? blob.toString().slice(6) : refused() }
  const lost = 'This saved sign-in can no longer be read on this computer. Ask the person to remove it in Settings › Browser › Saved sign-ins and add it again, or use browser_handoff.'
  const said = (cipher: typeof newer) => new CredentialBroker(path, cipher).resolveSignIn(item.id).then(() => null, (error: Error) => error.message)
  assert.equal(await said(newer), lost)
  assert.equal(await said({ ...newer, protection: 'another keystore' }), lost, 'and so does one another protection wrote')
  assert.equal(await said({ ...newer, encrypt: refused, decrypt: refused }), 'Secure storage could not unlock this sign-in.')
  assert.equal(await said(slowNewer({ locked: false })), 'Secure storage could not unlock this sign-in.')
  assert.equal(await readFile(path, 'utf8'), saved)
  // The password entered again leaves the one-time-code key as lost as it was: the same words, and what they say works.
  const broker = new CredentialBroker(path, newer)
  await broker.replaceSignIn(item.id, 'new fake password')
  assert.equal(await broker.resolveSignIn(item.id).then(() => null, (error: Error) => error.message), lost)
  await broker.removeSignIn(item.id)
  const again = (await broker.addSignIn({ site: 'https://acme.dev', username: 'jane@acme.dev', password: 'new fake password' })).items[0]!
  assert.deepEqual(await broker.resolveSignIn(again.id), { password: 'new fake password', seed: undefined })
})

test('Lead keys replace and delete by provider, and generic credential doors cannot resolve or delete them', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-lead-keys-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const broker = new CredentialBroker(join(dir, 'credentials.json'), leadCipher)
  await broker.storeLead('anthropic', 'sk-test-not-real-0000')
  await broker.storeLead('anthropic', 'sk-test-not-real-0001')
  assert.equal(await broker.resolveLead('anthropic'), 'sk-test-not-real-0001')
  const entries = (await broker.describe()).filter(entry => entry.writer === 'lead')
  assert.equal(entries.length, 1)
  const ref = entries[0]!.ref
  await assert.rejects(broker.resolve(ref), /Lead.*provider/)
  await assert.rejects(broker.delete(ref), /Lead.*provider/)
  assert.equal(broker.peek('lead:anthropic'), undefined)
  await broker.forget('lead:anthropic')
  assert.equal(await broker.resolveLead('anthropic'), 'sk-test-not-real-0001')
  await broker.deleteLead('anthropic')
  await broker.deleteLead('anthropic')
  assert.equal((await broker.leadStatus('anthropic')).configured, false)
  await assert.rejects(broker.resolveLead('anthropic'), /Lead.*key.*configured/)
})

test('Lead refuses unavailable protection or keys without borrowing an agent credential', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-lead-keys-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'credentials.json'), key = 'sk-test-not-real-0000'
  const plain = new CredentialBroker(path)
  await plain.put(CredentialBroker.secretName('claude', 'ANTHROPIC_API_KEY'), key, 'claude')
  await assert.rejects(plain.storeLead('anthropic', key), /Lead.*protection.*unavailable/)
  await assert.rejects(plain.resolveLead('anthropic'), /Lead.*protection.*unavailable/)
  const broker = new CredentialBroker(path, leadCipher)
  await assert.rejects(broker.resolveLead('anthropic'), /Lead.*key.*configured/)
  await broker.storeLead('anthropic', key)
  const broken = new CredentialBroker(path, { ...leadCipher, decrypt() { throw new Error(key) } })
  await assert.rejects(broken.resolveLead('anthropic'), error => error instanceof Error && /Lead.*key.*unavailable/.test(error.message) && !error.message.includes(key))
  await assert.rejects(new CredentialBroker(path).resolveLead('anthropic'), /Lead.*protection.*unavailable/)
  await assert.rejects(broker.store('bad', key, { kind: 'lead', provider: 'anthropic' }), /Lead.*provider/)
  await assert.rejects(broker.storeLead('anthropic', ''), /empty/i)
  await assert.rejects(broker.storeLead('other' as 'anthropic', key), /provider/)
})

test('generic renderer credential projection carries no Lead name or reference', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-lead-keys-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const broker = new CredentialBroker(join(dir, 'credentials.json'), leadCipher)
  await broker.storeLead('anthropic', 'sk-test-not-real-0000')
  const list = await credentialMethods['credentials/list']({ credentials: broker, accounts: { gatewayCredentials: () => [] } } as never)
  assert.deepEqual(list, [])
  assert.deepEqual(Object.keys(await broker.leadStatus('anthropic')).sort(), ['configured', 'protection', 'readable'])
})

test('saved sign-ins keep both secrets out of lists, routes and agent keys across restart and replacement', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-sign-ins-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'credentials.json')
  const cipher = { protection: 'test encryption', encrypt: (value: string) => Buffer.from(value).reverse(), decrypt: (blob: Buffer) => blob.reverse().toString() }
  const broker = new CredentialBroker(path, cipher)
  const add = { site: 'https://STAGING.acme.dev/login', username: 'jane@acme.dev', password: 'fake password', seed: 'JBSWY3DPEHPK3PXP' }
  const view = await broker.addSignIn(add)
  const item = view.items[0]!
  assert.equal(item.site, 'staging.acme.dev')
  assert.equal(item.hasCode, true)
  assert.doesNotMatch(JSON.stringify(view), /fake password|JBSW|cred_/)
  assert.deepEqual(await broker.describe(), [])
  const raw = await readFile(path, 'utf8')
  assert.doesNotMatch(raw, /fake password|JBSW/)
  for (const [ref, entry] of Object.entries(JSON.parse(raw) as Record<string, { name: string }>)) {
    await assert.rejects(broker.resolve(ref))
    await assert.rejects(broker.delete(ref))
    assert.equal(broker.peek(entry.name), undefined)
  }
  const reopened = new CredentialBroker(path, cipher)
  await assert.rejects(reopened.addSignIn(add), /already/)
  await reopened.replaceSignIn(item.id, 'new fake password')
  assert.deepEqual(await reopened.resolveSignIn(item.id), { password: 'new fake password', seed: add.seed })
  await reopened.usedSignIn(item.id)
  assert.ok((await reopened.signIns()).items[0]?.lastUsed)
  assert.deepEqual((await reopened.removeSignIn(item.id)).items, [])
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {})
  await assert.rejects(reopened.addSignIn({ ...add, seed: 'invalid!' }), /base32/i)
  const { plainCipher, unavailableCipher } = await import('../src/credentials.js')
  for (const fallback of [plainCipher, unavailableCipher]) {
    await assert.rejects(new CredentialBroker(path, fallback).addSignIn(add), new RegExp(fallback.protection))
  }
})

test('six-digit time codes follow all SHA-1 examples in RFC 6238', async () => {
  const { timeCode } = await import('../src/time-code.js')
  for (const [seconds, expected] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']] as const) {
    assert.equal(timeCode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', seconds * 1000), expected)
  }
})

test('a key that could not be saved or deleted is said so, and the list is what the disk holds', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-creds-refused-'))
  t.after(async () => { await chmod(dir, 0o700); await rm(dir, { recursive: true, force: true }) })
  const broker = new CredentialBroker(join(dir, 'credentials.json'))
  const kept = await broker.store('First key', 'one', ENDPOINT)
  const names = async (): Promise<string[]> => (await broker.describe()).map(one => one.name)
  await chmod(dir, 0o500)
  await assert.rejects(broker.store('Second key', 'two', ENDPOINT))
  assert.deepEqual(await names(), ['First key'], 'a key that was not saved is not listed')
  await assert.rejects(broker.delete(kept))
  assert.deepEqual(await names(), ['First key'], 'a key that is still on the disk is still listed')
  assert.equal(await broker.resolve(kept), 'one')
  await assert.rejects(broker.put('agent:fake:KEY', 'three', 'fake'))
  assert.equal(broker.peek('agent:fake:KEY'), undefined, 'nor given to an agent that is started')
  const both = await Promise.allSettled([broker.delete(kept), broker.store('Third key', 'three', ENDPOINT)])
  assert.deepEqual(both.map(one => one.status), ['rejected', 'rejected'])
  assert.deepEqual(await names(), ['First key'])
  await chmod(dir, 0o700)
  await broker.delete(kept)
  assert.deepEqual(await names(), [])
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'credentials.json'), 'utf8')), {})
})
