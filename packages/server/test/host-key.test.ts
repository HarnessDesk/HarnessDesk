import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'

import { CredentialBroker, plainCipher, unavailableCipher } from '../src/credentials.js'
import { HOST_KEY_FILE, accountCipher, hasHostKey, hostKeyCipher, lockedHostCipher, openHostKey } from '../src/host-key.js'
import { tempDir } from './scratch.js'

const PASSPHRASE = 'placeholder words for a test'

test('the first passphrase becomes the host’s own, the same one opens it again, and a wrong one changes nothing', async () => {
  const home = tempDir('hd-key-')
  assert.equal(await hasHostKey(home), false)
  await assert.rejects(openHostKey(home, 'too short'), /at least 12 characters/)
  assert.deepEqual(await readdir(home), [], 'a refused passphrase leaves nothing behind')
  const key = await openHostKey(home, PASSPHRASE)
  const file = join(home, HOST_KEY_FILE)
  const saved = await readFile(file, 'utf8')
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.deepEqual(await readdir(home), [HOST_KEY_FILE])
  assert.ok(!saved.includes(PASSPHRASE) && !saved.includes(key.toString('hex')), 'neither the passphrase nor the key is on disk')
  assert.deepEqual(await openHostKey(home, PASSPHRASE), key)
  await assert.rejects(openHostKey(home, `${PASSPHRASE}!`), /not the passphrase of this host/)
  assert.equal(await readFile(file, 'utf8'), saved)
})

test('two first starts at once agree on one passphrase', async () => {
  const home = tempDir('hd-key-')
  const results = await Promise.allSettled([openHostKey(home, PASSPHRASE), openHostKey(home, `${PASSPHRASE} other`)])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.deepEqual(await readdir(home), [HOST_KEY_FILE])
})

test('a damaged, foreign or linked key file is refused and kept', async () => {
  for (const text of ['{', '{"version":2,"salt":"","check":""}', JSON.stringify({ version: 1, salt: 'ab', check: 'cd' }), 'x'.repeat(4000)]) {
    const home = tempDir('hd-key-')
    await writeFile(join(home, HOST_KEY_FILE), text)
    await assert.rejects(openHostKey(home, PASSPHRASE), /cannot be read/)
    assert.equal(await readFile(join(home, HOST_KEY_FILE), 'utf8'), text)
    assert.match((await lockedHostCipher(home)).unavailable ?? '', /cannot be read/)
  }
  const home = tempDir('hd-key-')
  await symlink('/dev/null', join(home, HOST_KEY_FILE))
  await assert.rejects(openHostKey(home, PASSPHRASE), /cannot be read/)
})

test('what the key seals opens only with it and only unchanged', async () => {
  const key = await openHostKey(tempDir('hd-key-'), PASSPHRASE)
  const cipher = hostKeyCipher(key)
  const sealed = cipher.encrypt('placeholder secret')
  assert.ok(!sealed.includes('placeholder'))
  assert.notDeepEqual(cipher.encrypt('placeholder secret'), sealed)
  assert.equal(cipher.decrypt(sealed), 'placeholder secret')
  for (const at of [0, 1, 13, sealed.length - 1]) {
    const changed = Buffer.from(sealed); changed[at]! ^= 1
    assert.throws(() => cipher.decrypt(changed))
  }
  assert.throws(() => cipher.decrypt(sealed.subarray(0, 20)))
  const other = await openHostKey(tempDir('hd-key-'), PASSPHRASE)
  assert.throws(() => hostKeyCipher(other).decrypt(sealed), 'the same words on another host are another key')
})

test('two texts are sealed under two nonces, whatever the random source gives', t => {
  const nonceOf = (blob: Buffer) => blob.subarray(1, 13).toString('hex')
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  const fixed = t.mock.method(crypto, 'randomBytes', (bytes: number) => Buffer.alloc(bytes, 1))
  syncBuiltinESMExports()
  const cipher = hostKeyCipher(Buffer.alloc(32, 7))
  const texts = ['', 'a', 'b', 'placeholder one', 'placeholder two', `${'x'.repeat(5000)}1`, `${'x'.repeat(5000)}2`]
  const sealed = texts.map(text => cipher.encrypt(text))
  assert.ok(fixed.mock.callCount() >= texts.length, 'the random source was the fixed one')
  assert.equal(new Set(sealed.map(nonceOf)).size, texts.length)
  assert.deepEqual(sealed.map(blob => cipher.decrypt(blob)), texts)
  // Worked out apart from this code: HKDF-SHA256 of the key for this use, then HMAC-SHA256 of 32 random bytes and the text.
  assert.equal(nonceOf(sealed[3]!), '49f72e8ee9a9bd32b9e2b305')
  // Another key gives another nonce, so it is made from a secret and says nothing about the text.
  assert.notEqual(nonceOf(hostKeyCipher(Buffer.alloc(32, 8)).encrypt('a')), nonceOf(sealed[1]!))
  t.mock.restoreAll()
  syncBuiltinESMExports()
  assert.notEqual(nonceOf(cipher.encrypt('a')), nonceOf(cipher.encrypt('a')), 'and one text twice, under two')
})

test('what was sealed before the nonce came from the text still opens', () => {
  const before = Buffer.from('AS+Z5fnMn+VakldWAIK8Q+bDtvgt5YcKFiops+TdXIHHzcLHyRRtjXTevPlIEq8=', 'base64')
  assert.equal(hostKeyCipher(Buffer.alloc(32, 7)).decrypt(before), 'placeholder secret')
})

test('a host without its key seals nothing, and never falls back to file permissions', async () => {
  const home = tempDir('hd-key-')
  const fresh = await lockedHostCipher(home)
  assert.equal(fresh.protection, unavailableCipher.protection)
  assert.match(fresh.unavailable ?? '', /no passphrase.*--unlock/)
  const key = await openHostKey(home, PASSPHRASE)
  const locked = await lockedHostCipher(home)
  assert.equal(locked.protection, hostKeyCipher(key).protection, 'entries sealed under it read as locked, not as lost')
  assert.match(locked.unavailable ?? '', /locked.*--unlock/)
  for (const cipher of [fresh, locked]) {
    assert.throws(() => cipher.encrypt('placeholder'), /--unlock/)
    assert.throws(() => cipher.decrypt(hostKeyCipher(key).encrypt('placeholder')), /--unlock/)
    // The account service knows one name for "not encrypted", and refuses it before it makes a key.
    assert.equal(accountCipher(cipher)?.protection, plainCipher.protection)
    assert.equal(accountCipher(cipher)?.unavailable, cipher.unavailable)
    assert.throws(() => accountCipher(cipher)!.encrypt('placeholder'), /--unlock/)
  }
  const open = hostKeyCipher(key)
  assert.equal(accountCipher(open), open)
  assert.equal(accountCipher(undefined), undefined)
})

test('a keystore whose sentence changes while it runs keeps saying the current one', () => {
  let reason = 'First reason.'
  const live = { protection: plainCipher.protection, get unavailable() { return reason }, encrypt: plainCipher.encrypt, decrypt: plainCipher.decrypt }
  const seen = accountCipher(live)
  reason = 'Second reason.'
  assert.equal(seen?.unavailable, 'Second reason.')
})

test('a locked host refuses a new secret and keeps the one it holds', async () => {
  const home = tempDir('hd-key-')
  const file = join(home, 'credentials.json')
  const key = await openHostKey(home, PASSPHRASE)
  const open = new CredentialBroker(file, hostKeyCipher(key))
  await open.put('agent-key', 'placeholder-key', 'alpha')
  await open.put('other', 'placeholder-other', 'alpha')
  await open.storeLead('anthropic', 'placeholder-lead')
  const endpoint = await open.store('endpoint', 'placeholder-endpoint', { kind: 'gateway' })

  const locked = new CredentialBroker(file, await lockedHostCipher(home))
  await assert.rejects(locked.put('agent-key', 'placeholder-new', 'alpha'), /--unlock/)
  await assert.rejects(locked.storeLead('anthropic', 'placeholder-new'), /--unlock/)
  await assert.rejects(locked.addSignIn({ site: 'https://example.com', username: 'jane', password: 'placeholder' }), /--unlock/)
  const secret = { name: 'token', label: 'Token', kind: 'bearer' as const }
  await assert.rejects(locked.putPluginSecret('sample', secret, { kind: 'bearer', token: 'placeholder' }, 'person', ''), /--unlock/)
  for (const view of [await locked.signIns(), await locked.pluginSecrets('sample', [secret])]) {
    assert.deepEqual([view.available, view.protection], [false, 'Host passphrase, locked'])
  }
  await assert.rejects(locked.resolve(endpoint), /locked.*--unlock/, 'locked, so not told to enter it again')
  // A change that is allowed writes the whole file again, so what a refusal dropped would be lost here.
  await locked.forget('other')

  const again = new CredentialBroker(file, hostKeyCipher(key))
  await again.warm()
  assert.deepEqual([again.peek('agent-key'), again.peek('other')], ['placeholder-key', undefined])
  assert.equal(await again.resolveLead('anthropic'), 'placeholder-lead')
  assert.equal(await again.resolve(endpoint), 'placeholder-endpoint')
})
