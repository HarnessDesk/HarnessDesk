import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { constants } from 'node:fs'
import { link, open, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { plainCipher, unavailableCipher, type CredentialCipher } from './credentials.js'

/**
 * Encrypted storage for a background host, which has no keychain to ask.
 *
 * The key comes from a passphrase the person types at `harnessdesk-host start --unlock`. It is derived in the command
 * they ran, handed to the host over the private channel between the two processes, and held in memory only: never in
 * an argument, an environment variable (agents inherit those) or a file. What is on disk is a salt and a check value,
 * so a wrong passphrase is refused before anything is read with it.
 *
 * A host started without the passphrase is locked, not weaker: nothing is written in the clear, nothing sealed is
 * replaced, and everything that needs encrypted storage says what to do. docs/machines.md, "Encrypted storage".
 */

export const HOST_KEY_FILE = 'host-key.json'
export const PASSPHRASE_MIN = 12
const PASSPHRASE_MAX = 1024
const PROTECTION = 'Host passphrase'
const LOCKED = 'This host is locked. Run "harnessdesk-host stop", then "harnessdesk-host start --unlock".'
const NOT_SET = 'This host has no passphrase for encrypted storage. Run "harnessdesk-host stop", then "harnessdesk-host start --unlock" to set one.'
const DAMAGED = `${HOST_KEY_FILE} in the host home cannot be read. Restore it from a copy; without it nothing sealed on this host can be opened.`

const KEY_BYTES = 32
const SALT_BYTES = 16
/** Version 1 fixes the cost, so a changed file cannot ask for a cheaper derivation. About 130 MB for under a second. */
const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 } as const
const hexOf = (bytes: number) => new RegExp(`^[a-f0-9]{${bytes * 2}}$`)

interface HostKeyRecord { readonly salt: Buffer; readonly check: Buffer }

const derive = (passphrase: string, salt: Buffer): Promise<{ key: Buffer; check: Buffer }> =>
  new Promise((resolve, reject) => {
    scrypt(passphrase.normalize('NFKC'), salt, KEY_BYTES * 2, COST, (error, bytes) => {
      if (error) reject(error)
      else resolve({ key: bytes.subarray(0, KEY_BYTES), check: bytes.subarray(KEY_BYTES) })
    })
  })

/** The salt and check value on disk; null when this home never had a passphrase. A file that cannot be read is an error. */
const readRecord = async (home: string): Promise<HostKeyRecord | null> => {
  let text: string
  try {
    const handle = await open(join(home, HOST_KEY_FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size > 1024) throw new Error(DAMAGED)
      text = await handle.readFile('utf8')
    } finally { await handle.close() }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error(DAMAGED)
  }
  try {
    const record = JSON.parse(text) as { version?: unknown; salt?: unknown; check?: unknown }
    if (record.version === 1 && typeof record.salt === 'string' && hexOf(SALT_BYTES).test(record.salt) &&
      typeof record.check === 'string' && hexOf(KEY_BYTES).test(record.check)) {
      return { salt: Buffer.from(record.salt, 'hex'), check: Buffer.from(record.check, 'hex') }
    }
  } catch { /* said below */ }
  throw new Error(DAMAGED)
}

/** Whether this home has a passphrase already, so the command asks for it once rather than twice. */
export const hasHostKey = async (home: string): Promise<boolean> => await readRecord(home) !== null

/**
 * The key for this home. The first passphrase given becomes the home's own; after that only the same one opens it.
 * Nothing on disk changes on a wrong one.
 */
export const openHostKey = async (home: string, passphrase: string): Promise<Buffer> => {
  let record = await readRecord(home)
  if (!record) {
    if ([...passphrase].length < PASSPHRASE_MIN) throw new Error(`Use a passphrase of at least ${PASSPHRASE_MIN} characters.`)
    if (passphrase.length > PASSPHRASE_MAX) throw new Error(`Use a passphrase of at most ${PASSPHRASE_MAX} characters.`)
    const salt = randomBytes(SALT_BYTES)
    const made = await derive(passphrase, salt)
    const file = join(home, HOST_KEY_FILE)
    const pending = `${file}.${process.pid}.tmp`
    await writeFile(pending, JSON.stringify({ version: 1, salt: salt.toString('hex'), check: made.check.toString('hex') }) + '\n', { mode: 0o600, flag: 'wx' })
    // Linked, never renamed over: a second command that set one first keeps it, and this passphrase is checked against it.
    try { await link(pending, file); return made.key }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    finally { await rm(pending, { force: true }) }
    record = await readRecord(home)
    if (!record) throw new Error(DAMAGED)
  }
  if (passphrase.length > PASSPHRASE_MAX) throw new Error('That is not the passphrase of this host.')
  const { key, check } = await derive(passphrase, record.salt)
  if (!timingSafeEqual(check, record.check)) throw new Error('That is not the passphrase of this host.')
  return key
}

const FORMAT = Buffer.from([1])
const NONCE_BYTES = 12
const TAG_BYTES = 16
const NONCE_SEED_BYTES = 32
const NONCE_KEY_USE = 'harnessdesk host seal nonce 1'

/**
 * AES-256-GCM under the unlocked key. A changed or foreign blob does not decrypt.
 *
 * The nonce is made from fresh random bytes and the text, under a key derived for that alone. So two texts do not share
 * one because the random bytes repeat: only by chance, as likely as for any two random nonces. It is kept in the blob,
 * so opening one does not depend on how it was made.
 */
export const hostKeyCipher = (key: Buffer): CredentialCipher => {
  const nonceKey = Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), NONCE_KEY_USE, KEY_BYTES))
  return {
    protection: PROTECTION,
    encrypt: plaintext => {
      const text = Buffer.from(plaintext, 'utf8')
      const nonce = createHmac('sha256', nonceKey).update(randomBytes(NONCE_SEED_BYTES)).update(text).digest().subarray(0, NONCE_BYTES)
      const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(FORMAT)
      const sealed = Buffer.concat([cipher.update(text), cipher.final()])
      return Buffer.concat([FORMAT, nonce, cipher.getAuthTag(), sealed])
    },
    decrypt: blob => {
      if (blob.length < 1 + NONCE_BYTES + TAG_BYTES || blob[0] !== FORMAT[0]) throw new Error('This was not sealed with the passphrase of this host.')
      const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(1, 1 + NONCE_BYTES)).setAAD(FORMAT)
      decipher.setAuthTag(blob.subarray(1 + NONCE_BYTES, 1 + NONCE_BYTES + TAG_BYTES))
      return Buffer.concat([decipher.update(blob.subarray(1 + NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8')
    },
  }
}

const refusing = (protection: string, unavailable: string): CredentialCipher => {
  const refuse = () => { throw new Error(unavailable) }
  return { protection, unavailable, encrypt: refuse, decrypt: refuse }
}

/**
 * What a host started without its passphrase uses. It keeps the protection's own name once a passphrase was set, so
 * entries sealed under it read as locked for now rather than as written by something else and lost.
 */
export const lockedHostCipher = async (home: string): Promise<CredentialCipher> => {
  let set: boolean
  try { set = await hasHostKey(home) } catch { return refusing(PROTECTION, DAMAGED) }
  return set ? refusing(PROTECTION, LOCKED) : refusing(unavailableCipher.protection, NOT_SET)
}

/**
 * The same cipher as the account service reads it. That service refuses before it makes a key for this computer only
 * when the protection is the unencrypted fallback's, so a cipher that says it cannot be used is given that name here.
 * It still seals nothing: `encrypt` is the refusing one.
 */
export const accountCipher = (cipher: CredentialCipher | undefined): CredentialCipher | undefined =>
  cipher === undefined || cipher.unavailable === undefined || cipher.protection === plainCipher.protection ? cipher
    : { protection: plainCipher.protection, unavailable: cipher.unavailable, encrypt: cipher.encrypt, decrypt: cipher.decrypt }
