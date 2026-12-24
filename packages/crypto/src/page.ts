import { concat, copyBytes, randomBytes, readU64be, sha256, timingSafeEqual, toHex, u32be, u64be, utf8, type Bytes } from './bytes.js'
import { hkdf } from './kdf.js'
import { idBytesFromPub, verifyEd25519, type SigningIdentity } from './keys.js'
import { pageMessage } from './proofs.js'

/**
 * A sealed page: one block of bytes a computer leaves with the service for its phones to read while it is off. The
 * service holds no key that opens it. Version 1, whole numbers big-endian, ids as their raw 16 bytes:
 *
 *   "HDPG" | version (1) | computer id (16) | sequence (8) | envelope count (1)
 *     per envelope, in id order: phone id (16) | key number (4) | nonce (12) | sealed page key (32 + 16)
 *   sealed length (4) | sealed text (AES-256-GCM, tag at the end)
 *   signature (64, Ed25519, `pageMessage` over the SHA-256 of every byte before it)
 *
 * Each page has a key of its own. It is sealed once for each phone, under a key derived from the secret that phone
 * already shares with the computer (`generatePushKey`) and good for this page only. The signature is what stops one
 * of those phones from writing a page another accepts: every one of them holds the page's key.
 *
 * The format takes each phone's secret to be that phone's alone. Two phones given the same one can read each other's
 * pages, and nothing here can tell.
 */
export const PAGE_VERSION = 1
/** What the text is filled up to before it is sealed, so its length says only which of these it is. */
export const PAGE_SIZES: readonly number[] = [16 * 1024, 32 * 1024, 64 * 1024, 128 * 1024]
export const PAGE_TEXT_MAX = PAGE_SIZES.at(-1)! - 4
/** As many as the phones a desk allows. */
export const PAGE_RECIPIENTS_MAX = 8
/** The largest number a signed 64-bit column holds. */
export const PAGE_SEQUENCE_MAX = 2n ** 63n - 1n

const MAGIC = utf8('HDPG')
const ID = 16, NONCE = 12, TAG = 16, SIGNATURE = 64
const DESK = MAGIC.length + 1, SEQUENCE = DESK + ID, COUNT = SEQUENCE + 8, ENVELOPES = COUNT + 1
const ENVELOPE = ID + 4 + NONCE + 32 + TAG
const PAGE_BYTES_MAX = ENVELOPES + PAGE_RECIPIENTS_MAX * ENVELOPE + 4 + PAGE_SIZES.at(-1)! + TAG + SIGNATURE

/**
 * - `format`: not a page, or not the one spelling a page has.
 * - `version`: made by a newer HarnessDesk.
 * - `desk`: another computer's.
 * - `signature`: not made by this computer, or changed since.
 * - `not-for-me`: genuine, with nothing in it this phone's secret opens. A phone that paired again has a new secret
 *   under the same key number, so this is an answer and not damage.
 * - `decrypt`: genuine and addressed to this phone, and it still does not open.
 */
export type PageErrorCode = 'format' | 'version' | 'desk' | 'signature' | 'not-for-me' | 'decrypt'

export class PageError extends Error {
  constructor(readonly code: PageErrorCode, message?: string) {
    super(message ?? `page: ${code}`)
  }
}

/** One phone a page is for: its id, and the secret it shares with the computer under that key number. */
export interface PageRecipient { readonly id: Bytes; readonly kid: number; readonly secret: Bytes }

/**
 * Proof that a computer made a page with this number, small enough to send in a message. Nobody else can make one, so
 * a phone cannot be talked past a page by a number somebody chose, nor a restored computer by what a phone claims.
 */
export interface PageCheckpoint { readonly deskId: Bytes; readonly sequence: bigint; readonly digest: Bytes; readonly signature: Bytes }

interface Parsed {
  readonly recipients: readonly { readonly id: Bytes; readonly kid: number; readonly nonce: Bytes; readonly sealedKey: Bytes }[]
  readonly header: Bytes
  readonly sealed: Bytes
  readonly checkpoint: PageCheckpoint
}

const slice = (bytes: Bytes, from: number, length: number): Bytes => copyBytes(bytes.subarray(from, from + length))
const readU32be = (bytes: Bytes, at: number): number => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at, false)
const validSequence = (sequence: bigint): boolean => typeof sequence === 'bigint' && sequence >= 1n && sequence <= PAGE_SEQUENCE_MAX
const validKid = (kid: number): boolean => Number.isInteger(kid) && kid >= 1 && kid <= 0xffffffff
const validRecipient = (one: PageRecipient): boolean => one.id.length === ID && one.secret.length === 32 && validKid(one.kid)
const copyRecipient = ({ id, kid, secret }: PageRecipient): PageRecipient => ({ id: copyBytes(id), kid, secret: copyBytes(secret) })
const idOrder = (a: Bytes, b: Bytes): number => { const x = toHex(a), y = toHex(b); return x < y ? -1 : x > y ? 1 : 0 }

const gcm = async (use: 'encrypt' | 'decrypt', key: Bytes, iv: Bytes, additionalData: Bytes, data: Bytes): Promise<Bytes> => {
  const imported = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, [use])
  return new Uint8Array(await crypto.subtle[use]({ name: 'AES-GCM', iv, additionalData, tagLength: TAG * 8 }, imported, data))
}

/** Used once, with a key used once: there is no second nonce to tell apart. */
const PAGE_NONCE = new Uint8Array(NONCE)
const bodyAad = (header: Bytes): Bytes => concat(utf8('hd-page-1/body\0'), header)
const envelopeAad = (deskId: Bytes, sequence: bigint, id: Bytes, kid: number): Bytes =>
  concat(utf8('hd-page-1/envelope\0'), MAGIC, Uint8Array.of(PAGE_VERSION), deskId, u64be(sequence), id, u32be(kid))

/** What one phone's secret gives for one page: `label` says which use, so no two uses share a key. */
const derived = async (label: 'wrap' | 'nonce', deskId: Bytes, sequence: bigint, to: PageRecipient, bytes: number, ...more: Bytes[]): Promise<Bytes> =>
  hkdf(to.secret, await sha256(utf8('hd-page-1/salt\0'), deskId, to.id), concat(utf8(`hd-page-1/${label}\0`), u32be(to.kid), u64be(sequence), ...more), bytes)

const sizeFor = (length: number): number | undefined => PAGE_SIZES.find(size => length <= size - 4)

function fill(text: Bytes): Bytes {
  const size = sizeFor(text.length)
  if (size === undefined) throw new PageError('format', 'the text is too long for a page')
  const out = new Uint8Array(size)
  out.set(u32be(text.length))
  out.set(text, 4)
  return out
}

function unfill(filled: Bytes): Bytes {
  const length = readU32be(filled, 0)
  if (sizeFor(length) !== filled.length || filled.subarray(4 + length).some(byte => byte !== 0)) throw new PageError('format', 'the filling is wrong')
  return slice(filled, 4, length)
}

/**
 * Seals `text` for `to` as page number `sequence`. The caller saves the number before it calls and never uses one
 * twice; a clock is no substitute.
 *
 * What is drawn at random here is not relied on to be new. A rented machine can be started twice from one saved memory
 * and draw the same numbers twice, so the page's key also comes from every phone's secret, the number and the text,
 * and each envelope's nonce from the page's key. Two different pages under one number then share an envelope's key and
 * nonce only by a chance of about one in 2^96.
 *
 * @param random 32 bytes, for test vectors only.
 */
export async function sealPage(desk: SigningIdentity, sequence: bigint, to: readonly PageRecipient[], text: Bytes, random: Bytes = randomBytes(32)): Promise<{ readonly bytes: Bytes; readonly checkpoint: PageCheckpoint }> {
  if (!validSequence(sequence)) throw new PageError('format', 'the sequence is out of range')
  if (to.length < 1 || to.length > PAGE_RECIPIENTS_MAX) throw new PageError('format', `a page is for one to ${PAGE_RECIPIENTS_MAX} phones`)
  if (random.length !== 32) throw new PageError('format', 'the random bytes are not 32')
  // Array.from, because a gap in the array is skipped by every other way through it.
  if (Array.from(to).some(one => !one || !validRecipient(one))) throw new PageError('format', 'a phone is not spelled right')
  // Copied before the first wait, as the text is by `fill`: the caller may reuse its buffers at once.
  const fresh = copyBytes(random)
  const phones = to.map(copyRecipient).sort((a, b) => idOrder(a.id, b.id))
  if (phones.some((phone, n) => n > 0 && idOrder(phones[n - 1]!.id, phone.id) === 0)) throw new PageError('format', 'a phone is named twice')
  const filled = fill(text)
  const deskId = await idBytesFromPub(desk.pub)
  const start = concat(MAGIC, Uint8Array.of(PAGE_VERSION), deskId, u64be(sequence), Uint8Array.of(phones.length))
  const pageKey = await hkdf(
    concat(fresh, ...phones.map(({ secret }) => secret)),
    await sha256(utf8('hd-page-1/key\0'), start, ...phones.flatMap(({ id, kid }) => [id, u32be(kid)])),
    concat(utf8('hd-page-1/key\0'), await sha256(filled)),
    32,
  )
  const envelopes = await Promise.all(phones.map(async phone => {
    const [key, nonce] = await Promise.all([derived('wrap', deskId, sequence, phone, 32), derived('nonce', deskId, sequence, phone, NONCE, pageKey)])
    return concat(phone.id, u32be(phone.kid), nonce, await gcm('encrypt', key, nonce, envelopeAad(deskId, sequence, phone.id, phone.kid), pageKey))
  }))
  const header = concat(start, ...envelopes)
  const sealed = await gcm('encrypt', pageKey, PAGE_NONCE, bodyAad(header), filled)
  const before = concat(header, u32be(sealed.length), sealed)
  const digest = await sha256(before)
  const signature = await desk.sign(pageMessage(deskId, sequence, digest))
  return { bytes: concat(before, signature), checkpoint: { deskId, sequence, digest, signature } }
}

async function parse(pinned: Bytes, given: Bytes): Promise<Parsed> {
  const bad = (why: string): never => { throw new PageError('format', why) }
  // The version comes before every rule of version 1: a phone must be able to say "newer" about any page still to come.
  if (given.length < DESK || MAGIC.some((byte, n) => given[n] !== byte)) return bad('not a page')
  if (given[MAGIC.length] !== PAGE_VERSION) throw new PageError('version')
  if (given.length > PAGE_BYTES_MAX) return bad('longer than any page')
  // What is checked is what is opened, whatever the caller does with its buffers meanwhile.
  const bytes = copyBytes(given), deskPub = copyBytes(pinned)
  if (bytes.length < ENVELOPES) return bad('cut short')
  const deskId = slice(bytes, DESK, ID), sequence = readU64be(bytes, SEQUENCE), count = bytes[COUNT]!
  if (!validSequence(sequence)) return bad('the sequence is out of range')
  if (count < 1 || count > PAGE_RECIPIENTS_MAX) return bad('the number of phones is out of range')
  const headerLength = ENVELOPES + count * ENVELOPE
  if (bytes.length < headerLength + 4 + SIGNATURE) return bad('cut short')
  const sealedLength = readU32be(bytes, headerLength)
  if (!PAGE_SIZES.includes(sealedLength - TAG) || bytes.length !== headerLength + 4 + sealedLength + SIGNATURE) return bad('the length is wrong')
  const recipients = Array.from({ length: count }, (_, n) => {
    const at = ENVELOPES + n * ENVELOPE
    return { id: slice(bytes, at, ID), kid: readU32be(bytes, at + ID), nonce: slice(bytes, at + ID + 4, NONCE), sealedKey: slice(bytes, at + ID + 4 + NONCE, 32 + TAG) }
  })
  if (recipients.some(({ id, kid }, n) => !validKid(kid) || n > 0 && idOrder(recipients[n - 1]!.id, id) >= 0)) return bad('the phones are not in order')
  const digest = await sha256(slice(bytes, 0, bytes.length - SIGNATURE))
  const checkpoint = { deskId, sequence, digest, signature: slice(bytes, bytes.length - SIGNATURE, SIGNATURE) }
  if (!timingSafeEqual(deskId, await idBytesFromPub(deskPub))) throw new PageError('desk')
  if (!await verifyCheckpoint(deskPub, checkpoint)) throw new PageError('signature')
  return { recipients, header: slice(bytes, 0, headerLength), sealed: slice(bytes, headerLength + 4, sealedLength), checkpoint }
}

/** What a page says to somebody with no key: a service checking what it is given, or the computer finding its own last one. */
export async function readPage(deskPub: Bytes, bytes: Bytes): Promise<{ readonly recipients: readonly { readonly id: Bytes; readonly kid: number }[]; readonly checkpoint: PageCheckpoint }> {
  const { recipients, checkpoint } = await parse(deskPub, bytes)
  return { recipients: recipients.map(({ id, kid }) => ({ id, kid })), checkpoint }
}

/** The text, for a phone that pinned `deskPub` when it paired. Whether the page is new is `comparePages`, and only after this. */
export async function openPage(deskPub: Bytes, to: PageRecipient, bytes: Bytes): Promise<{ readonly text: Bytes; readonly checkpoint: PageCheckpoint }> {
  if (!validRecipient(to)) throw new PageError('format', 'a phone is not spelled right')
  const me = copyRecipient(to)
  const { recipients, header, sealed, checkpoint } = await parse(deskPub, bytes)
  const { deskId, sequence } = checkpoint
  const mine = recipients.find(({ id }) => timingSafeEqual(id, me.id))
  if (!mine) throw new PageError('not-for-me')
  let pageKey: Bytes, filled: Bytes
  try { pageKey = await gcm('decrypt', await derived('wrap', deskId, sequence, me, 32), mine.nonce, envelopeAad(deskId, sequence, me.id, me.kid), mine.sealedKey) }
  catch { throw new PageError('not-for-me') }
  try { filled = await gcm('decrypt', pageKey, PAGE_NONCE, bodyAad(header), sealed) }
  catch { throw new PageError('decrypt') }
  return { text: unfill(filled), checkpoint }
}

/** True only for a checkpoint the owner of `deskPub` made. */
export async function verifyCheckpoint(deskPub: Bytes, { deskId, sequence, digest, signature }: PageCheckpoint): Promise<boolean> {
  if (!validSequence(sequence) || deskPub.length !== 32 || deskId.length !== ID || digest.length !== 32 || signature.length !== SIGNATURE) return false
  const pub = copyBytes(deskPub), id = copyBytes(deskId), signed = copyBytes(signature), message = pageMessage(id, sequence, digest)
  return timingSafeEqual(id, await idBytesFromPub(pub)) && verifyEd25519(pub, signed, message)
}

/**
 * How a page stands to the newest one this phone knows of. A page counts only once `openPage` has opened it; a
 * checkpoint by itself, once `verifyCheckpoint` has passed it. A phone told only the checkpoint, as it is when it
 * pairs, has none of that page's text yet, and takes the page itself when it reads `same`. `forked` is one number on
 * two different pages: two copies of one computer are running, or one that was restored used a number again.
 */
export function comparePages(seen: PageCheckpoint | null, next: PageCheckpoint): 'newer' | 'same' | 'older' | 'forked' {
  if (seen === null) return 'newer'
  if (!timingSafeEqual(seen.deskId, next.deskId)) throw new PageError('desk')
  if (next.sequence !== seen.sequence) return next.sequence > seen.sequence ? 'newer' : 'older'
  return timingSafeEqual(seen.digest, next.digest) ? 'same' : 'forked'
}
