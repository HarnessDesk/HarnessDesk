import assert from 'node:assert/strict'
import { createCipheriv, createHash, hkdfSync } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  PAGE_RECIPIENTS_MAX, PAGE_SEQUENCE_MAX, PAGE_SIZES, PAGE_TEXT_MAX, PageError, comparePages, concat, copyBytes, fromUtf8, generateSigningIdentity,
  handshakeDeskMessage, idBytesFromPub, openPage, pageMessage, randomBytes, readPage, sealPage, signingIdentityFromSeed, toHex, u32be, u64be, utf8, verifyCheckpoint,
  type Bytes, type PageErrorCode, type PageRecipient, type SigningIdentity,
} from '../src/index.js'

// Where the parts of a page with one envelope start.
const VERSION = 4, DESK = 5, SEQUENCE = 21, COUNT = 29, ENVELOPE = 30, ENVELOPE_LENGTH = 80, SIGNATURE = 64
const KID = ENVELOPE + 16, NONCE = KID + 4, BODY_LENGTH = ENVELOPE + ENVELOPE_LENGTH, BODY = BODY_LENGTH + 4

const refuses = (promise: Promise<unknown>, code: PageErrorCode, message?: string): Promise<void> =>
  assert.rejects(promise, (error: unknown) => { assert.ok(error instanceof PageError, String(error)); assert.equal(error.code, code); return true }, message)
const phone = (kid = 1): PageRecipient => ({ id: randomBytes(16), kid, secret: randomBytes(32) })
/** Claims a length no part of a page has, and throws if anything looks further than `start`. */
const endless = (start: Bytes): Bytes => new Proxy({} as Bytes, { get: (_, name) => {
  if (name === 'length') return 100_000_000
  if (Number(name) < start.length) return start[Number(name)]
  throw new Error('read before its length was checked')
} })
const unreadable = endless(new Uint8Array(0))
const text = utf8('{"v":1,"runs":[]}')
const changed = (bytes: Bytes, at: number, to?: number): Bytes => { const copy = copyBytes(bytes); copy[at] = to ?? copy[at]! ^ 1; return copy }
const splice = (bytes: Bytes, at: number, part: Bytes): Bytes => { const copy = copyBytes(bytes); copy.set(part, at); return copy }

// The format again, written from its description with Node's own crypto and none of this package's page code.
const sha = (...parts: Uint8Array[]): Bytes => copyBytes(createHash('sha256').update(concat(...parts.map(copyBytes))).digest())
const derive = (key: Bytes, salt: Bytes, info: Bytes, bytes = 32): Bytes => new Uint8Array(hkdfSync('sha256', key, salt, info, bytes))
const gcm = (key: Bytes, nonce: Bytes, aad: Bytes, plain: Bytes): Bytes => {
  const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(aad)
  return concat(copyBytes(cipher.update(plain)), copyBytes(cipher.final()), copyBytes(cipher.getAuthTag()))
}
const signed = async (desk: SigningIdentity, before: Bytes): Promise<Bytes> =>
  concat(before, await desk.sign(concat(utf8('hd-page-1/sign\0'), copyBytes(before.subarray(DESK, COUNT)), sha(before))))
/** What only the computer itself could make: the same page with a part changed, signed again. */
const resigned = (desk: SigningIdentity, page: Bytes): Promise<Bytes> => signed(desk, copyBytes(page.subarray(0, page.length - SIGNATURE)))
const padded = (content: Bytes, size = 16384, length = content.length): Bytes => { const out = new Uint8Array(size); out.set(u32be(length)); out.set(content, 4); return out }
/** `phones` are taken in the order given, so a test can also make what the format refuses. */
async function byHand(desk: SigningIdentity, sequence: bigint, phones: readonly PageRecipient[], inside: Bytes, random = randomBytes(32)): Promise<Bytes> {
  const deskId = await idBytesFromPub(desk.pub)
  const start = concat(utf8('HDPG'), Uint8Array.of(1), deskId, u64be(sequence), Uint8Array.of(phones.length))
  const pageKey = derive(
    concat(random, ...phones.map(({ secret }) => secret)),
    sha(utf8('hd-page-1/key\0'), start, ...phones.map(({ id, kid }) => concat(id, u32be(kid)))),
    concat(utf8('hd-page-1/key\0'), sha(inside)),
  )
  const envelopes = phones.map(({ id, kid, secret }) => {
    const salt = sha(utf8('hd-page-1/salt\0'), deskId, id)
    const wrap = derive(secret, salt, concat(utf8('hd-page-1/wrap\0'), u32be(kid), u64be(sequence)))
    const nonce = derive(secret, salt, concat(utf8('hd-page-1/nonce\0'), u32be(kid), u64be(sequence), pageKey), 12)
    return concat(id, u32be(kid), nonce, gcm(wrap, nonce, concat(utf8('hd-page-1/envelope\0'), utf8('HDPG'), Uint8Array.of(1), deskId, u64be(sequence), id, u32be(kid)), pageKey))
  })
  const head = concat(start, ...envelopes)
  const body = gcm(pageKey, new Uint8Array(12), concat(utf8('hd-page-1/body\0'), head), inside)
  return signed(desk, concat(head, u32be(body.length), body))
}

describe('a sealed page', () => {
  it('opens for every phone it names, and says what its readers may know without a key', async () => {
    const desk = await generateSigningIdentity(), phones = [phone(1), phone(7), phone(2)]
    const page = await sealPage(desk, 12n, phones, text)
    for (const one of phones) {
      const opened = await openPage(desk.pub, one, page.bytes)
      assert.deepEqual(opened.text, text)
      assert.deepEqual(opened.checkpoint, page.checkpoint)
    }
    const seen = await readPage(desk.pub, page.bytes)
    assert.equal(seen.checkpoint.sequence, 12n)
    assert.deepEqual(new Set(seen.recipients.map(({ id, kid }) => `${toHex(id)} ${kid}`)), new Set(phones.map(({ id, kid }) => `${toHex(id)} ${kid}`)))
  })

  it('is the format as it is written down: a page made by hand opens, and one made here has the same shape', async () => {
    const desk = await generateSigningIdentity(), one = phone(3)
    assert.deepEqual((await openPage(desk.pub, one, await byHand(desk, 5n, [one], padded(text)))).text, text)
    const { bytes } = await sealPage(desk, 5n, [one], text)
    assert.equal(bytes.length, BODY + 16384 + 16 + SIGNATURE)
    assert.equal(fromUtf8(copyBytes(bytes.subarray(0, 4))), 'HDPG')
    assert.deepEqual(copyBytes(bytes.subarray(VERSION, KID + 4)), concat(Uint8Array.of(1), await idBytesFromPub(desk.pub), u64be(5n), Uint8Array.of(1), one.id, u32be(3)))
    assert.deepEqual(await resigned(desk, bytes), bytes)
  })

  it('is byte for byte what the description gives, for three phones and the same random numbers', async () => {
    const desk = await generateSigningIdentity(), random = randomBytes(32)
    const phones = [1, 90, 200].map(n => ({ ...phone(n), id: new Uint8Array(16).fill(n) }))
    const { bytes } = await sealPage(desk, 77n, [phones[2]!, phones[0]!, phones[1]!], text, random)
    assert.equal(toHex(bytes), toHex(await byHand(desk, 77n, phones, padded(text), random)))
  })

  it('tells apart two phones whose ids differ in the last byte only', async () => {
    const desk = await generateSigningIdentity(), one = phone(), two = { ...phone(), id: changed(one.id, 15) }
    const { bytes } = await sealPage(desk, 1n, [one, two], text)
    for (const reader of [one, two]) assert.deepEqual((await openPage(desk.pub, reader, bytes)).text, text)
  })

  it('does not open for a phone it does not name, a removed phone, or one that paired again under the same number', async () => {
    const desk = await generateSigningIdentity(), kept = phone(), removed = phone()
    const { bytes } = await sealPage(desk, 2n, [kept], text)
    await refuses(openPage(desk.pub, removed, bytes), 'not-for-me')
    await refuses(openPage(desk.pub, { ...kept, secret: randomBytes(32) }, bytes), 'not-for-me')
    await refuses(openPage(desk.pub, { ...kept, kid: 2 }, bytes), 'not-for-me')
  })

  it('refuses a page with any part changed, cut short or added to', async () => {
    const desk = await generateSigningIdentity(), one = phone()
    const { bytes } = await sealPage(desk, 3n, [one], text)
    const last = bytes.length - SIGNATURE, tag = last - 16
    const every = (from: number, to: number, step = 1) => Array.from({ length: Math.ceil((to - from) / step) }, (_, n) => from + n * step)
    for (const at of [...every(0, BODY), ...every(BODY, tag, 211), ...every(tag, last), ...every(last, bytes.length)]) await assert.rejects(openPage(desk.pub, one, changed(bytes, at)), PageError, `byte ${at}`)
    // Signed again, so it is the seal itself that refuses and not the signature over it.
    for (const at of [...every(BODY, tag, 1999), ...every(tag, last)]) await refuses(openPage(desk.pub, one, await resigned(desk, changed(bytes, at))), 'decrypt', `sealed byte ${at}`)
    for (const length of [0, 4, 5, COUNT, ENVELOPE, BODY_LENGTH, BODY, last, bytes.length - 1]) await refuses(openPage(desk.pub, one, copyBytes(bytes.subarray(0, length))), 'format', `${length} bytes`)
    await refuses(openPage(desk.pub, one, concat(bytes, new Uint8Array(1))), 'format')
    for (const at of [0, 3]) await refuses(openPage(desk.pub, one, await resigned(desk, changed(bytes, at))), 'format', `byte ${at}, signed`)
    // A newer page may have any length at all, and must still say that it is newer.
    for (const newer of [changed(bytes, VERSION, 2), ...[5, 20, 200_000].map(length => padded(new Uint8Array(0), length)).map(block => splice(block, 0, concat(utf8('HDPG'), Uint8Array.of(2))))]) {
      await refuses(openPage(desk.pub, one, newer), 'version', `${newer.length} bytes`)
    }
    // Past its first five bytes, its length alone refuses what is longer than any page: nothing more is read or copied.
    await refuses(openPage(desk.pub, one, endless(utf8('HDPG\x01'))), 'format', 'longer than any page')
    await refuses(openPage(desk.pub, one, endless(utf8('HDPX\x01'))), 'format', 'not a page')
  })

  it('belongs to one computer, and a phone that can read it cannot write one', async () => {
    const desk = await generateSigningIdentity(), other = await generateSigningIdentity(), one = phone()
    const theirs = await sealPage(other, 4n, [one], text)
    await refuses(openPage(desk.pub, one, theirs.bytes), 'desk')
    // Everything a phone holds, with the computer's own id in place and the phone's signature under it.
    const forged = splice(theirs.bytes, DESK, await idBytesFromPub(desk.pub))
    await refuses(openPage(desk.pub, one, await resigned(other, forged)), 'signature')
  })

  it('takes no other signature of the same key', async () => {
    const desk = await generateSigningIdentity(), one = phone()
    const { bytes } = await sealPage(desk, 4n, [one], text)
    const before = copyBytes(bytes.subarray(0, bytes.length - SIGNATURE))
    for (const message of [before, sha(before), handshakeDeskMessage(sha(before))]) await refuses(openPage(desk.pub, one, concat(before, await desk.sign(message))), 'signature')
  })

  it('ties every part to its place, so parts of two genuine pages do not mix', async () => {
    const desk = await generateSigningIdentity(), one = phone()
    const first = (await sealPage(desk, 8n, [one], text)).bytes, second = (await sealPage(desk, 9n, [one], utf8('{"v":1,"runs":[1]}'))).bytes
    const mixed = async (page: Bytes, code: PageErrorCode, what: string) => refuses(openPage(desk.pub, one, await resigned(desk, page)), code, what)
    await mixed(splice(second, ENVELOPE, copyBytes(first.subarray(ENVELOPE, BODY_LENGTH))), 'not-for-me', 'an older envelope')
    await mixed(splice(second, BODY, copyBytes(first.subarray(BODY, first.length - SIGNATURE))), 'decrypt', 'an older body')
    await mixed(splice(second, SEQUENCE, u64be(10n)), 'not-for-me', 'a newer number')
    await mixed(splice(second, NONCE, randomBytes(12)), 'not-for-me', 'another nonce')
    // The page itself covers the envelopes, so one may not be added or taken away around it either.
    const two = [one, phone()], both = (await sealPage(desk, 11n, two, text)).bytes
    const kept = [0, 1].map(n => copyBytes(both.subarray(ENVELOPE + n * ENVELOPE_LENGTH, ENVELOPE + (n + 1) * ENVELOPE_LENGTH))).find(envelope => toHex(envelope).startsWith(toHex(one.id)))!
    await mixed(concat(changed(copyBytes(both.subarray(0, ENVELOPE)), COUNT, 1), kept, copyBytes(both.subarray(ENVELOPE + 2 * ENVELOPE_LENGTH))), 'decrypt', 'an envelope taken out')
  })

  it('uses what it was given, even if the caller reuses the buffers straight away', async () => {
    const desk = await generateSigningIdentity(), one = phone()
    const given = { id: copyBytes(one.id), kid: one.kid, secret: copyBytes(one.secret) }, content = copyBytes(text)
    const random = randomBytes(32), drawn = copyBytes(random)
    const sealing = sealPage(desk, 5n, [given], content, drawn)
    for (const buffer of [given.id, given.secret, content, drawn]) buffer.fill(0)
    const { bytes, checkpoint } = await sealing
    assert.equal(toHex(bytes), toHex(await byHand(desk, 5n, [one], padded(text), random)))
    // A Node Buffer too, whose slice() is only a view.
    for (const received of [copyBytes(bytes), Buffer.from(bytes)] as Bytes[]) {
      const me = { id: copyBytes(one.id), kid: one.kid, secret: copyBytes(one.secret) }
      const pinned = copyBytes(desk.pub)
      const opening = openPage(pinned, me, received)
      for (const buffer of [received, me.id, me.secret, pinned]) buffer.fill(0)
      assert.deepEqual((await opening).text, text)
    }
    const pinned = copyBytes(desk.pub), reading = readPage(pinned, bytes)
    pinned.fill(0)
    assert.equal((await reading).checkpoint.sequence, 5n)
    const kept = { deskId: copyBytes(checkpoint.deskId), sequence: 5n, digest: copyBytes(checkpoint.digest), signature: copyBytes(checkpoint.signature) }, key = copyBytes(desk.pub)
    const verifying = verifyCheckpoint(key, kept)
    for (const buffer of [kept.deskId, kept.digest, kept.signature, key]) buffer.fill(0)
    assert.equal(await verifying, true)
  })

  it('has one spelling: phones in order, none twice, one to eight of them', async () => {
    const desk = await generateSigningIdentity()
    const low = { ...phone(), id: new Uint8Array(16).fill(1) }, high = { ...phone(), id: new Uint8Array(16).fill(200) }
    assert.deepEqual((await readPage(desk.pub, (await sealPage(desk, 1n, [high, low], text)).bytes)).recipients.map(({ id }) => id[0]), [1, 200])
    await refuses(openPage(desk.pub, low, await byHand(desk, 1n, [high, low], padded(text))), 'format', 'out of order')
    await refuses(openPage(desk.pub, low, await byHand(desk, 1n, [low, low], padded(text))), 'format', 'twice')
    await refuses(openPage(desk.pub, low, await byHand(desk, 1n, [], padded(text))), 'format', 'nobody')
    await refuses(openPage(desk.pub, low, await byHand(desk, 1n, [{ ...low, kid: 0 }], padded(text))), 'format', 'key number 0')
    await refuses(openPage(desk.pub, low, await byHand(desk, 0n, [low], padded(text))), 'format', 'sequence 0')
    const many = Array.from({ length: PAGE_RECIPIENTS_MAX + 1 }, (_, n) => ({ ...phone(), id: new Uint8Array(16).fill(n + 1) }))
    await refuses(openPage(desk.pub, many[0]!, await byHand(desk, 1n, many, padded(text))), 'format', 'nine')
    assert.deepEqual((await openPage(desk.pub, many[0]!, (await sealPage(desk, 1n, many.slice(1).concat(many[0]!).slice(-PAGE_RECIPIENTS_MAX), text)).bytes)).text, text)
  })

  it('is not made at all from phones, numbers or text the format has no room for', async () => {
    const desk = await generateSigningIdentity(), one = phone()
    const nine = Array.from({ length: PAGE_RECIPIENTS_MAX + 1 }, () => phone())
    for (const phones of [[], [one, one], nine, [{ ...one, kid: 0 }], [{ ...one, kid: 1.5 }], [{ ...one, kid: 2 ** 32 }], [{ ...one, id: randomBytes(15) }], [{ ...one, secret: randomBytes(16) }], Array<PageRecipient>(1)]) {
      await refuses(sealPage(desk, 1n, phones, text), 'format')
    }
    // A reader's own key number is held to the same rule: cut to four bytes, these would both read as 1.
    const { bytes } = await sealPage(desk, 1n, [one], text)
    for (const kid of [2 ** 32 + 1, 1.5]) await refuses(openPage(desk.pub, { ...one, kid }, bytes), 'format', `key number ${kid}`)
    for (const sequence of [0n, -1n, PAGE_SEQUENCE_MAX + 1n, 1 as unknown as bigint]) await refuses(sealPage(desk, sequence, [one], text), 'format')
    for (const length of [0, 31, 33]) await refuses(sealPage(desk, 1n, [one], text, new Uint8Array(length)), 'format')
    await refuses(sealPage(desk, 1n, [one], new Uint8Array(PAGE_TEXT_MAX + 1)), 'format')
    assert.equal((await openPage(desk.pub, one, (await sealPage(desk, PAGE_SEQUENCE_MAX, [one], text)).bytes)).checkpoint.sequence, PAGE_SEQUENCE_MAX)
  })

  it('shows only which of four sizes it is, and its filling is checked', async () => {
    const desk = await generateSigningIdentity(), one = phone()
    const outside = BODY + 16 + SIGNATURE
    for (const [n, size] of PAGE_SIZES.entries()) {
      for (const length of [n === 0 ? 0 : PAGE_SIZES[n - 1]! - 3, size - 4]) {
        const content = new Uint8Array(length).fill(65)
        const { bytes } = await sealPage(desk, 1n, [one], content)
        assert.equal(bytes.length, size + outside, `${length} bytes of text`)
        assert.deepEqual((await openPage(desk.pub, one, bytes)).text, content)
      }
    }
    for (const [inside, what] of [
      [changed(padded(text), 16383), 'something at the end of the filling'],
      [changed(padded(text), 4 + text.length), 'something at the start of the filling'],
      [padded(text, 16384, 16381), 'a length past the end'],
      [padded(text, 32768), 'a size larger than the text calls for'],
      [padded(text, 20000), 'a size of its own'],
    ] as const) await refuses(openPage(desk.pub, one, await byHand(desk, 1n, [one], inside)), 'format', what)
    // The service holds no key and must be able to refuse a size that says more.
    await refuses(readPage(desk.pub, await byHand(desk, 1n, [one], padded(text, 20000))), 'format')
  })
})

describe('a machine that repeats its random numbers', () => {
  const same = new Uint8Array(32).fill(9)
  const parts = (page: Bytes) => ({ nonce: toHex(copyBytes(page.subarray(NONCE, NONCE + 12))), body: copyBytes(page.subarray(BODY, page.length - SIGNATURE)) })

  it('never seals two pages under one key and nonce', async () => {
    const desk = await generateSigningIdentity(), one = phone(), other = utf8('{"v":1,"runs":[2]}')
    const base = parts((await sealPage(desk, 6n, [one], text, same)).bytes)
    for (const [what, page] of [
      ['other text', await sealPage(desk, 6n, [one], other, same)],
      ['the next page', await sealPage(desk, 7n, [one], text, same)],
      ['a phone that paired again', await sealPage(desk, 6n, [{ ...one, secret: randomBytes(32) }], text, same)],
      ['another computer', await sealPage(await generateSigningIdentity(), 6n, [one], text, same)],
    ] as const) {
      const next = parts(page.bytes)
      assert.notEqual(next.nonce, base.nonce, `${what}: the envelope's nonce`)
      // Two texts under one key and nonce give themselves away: both start with zeros where the filling is.
      assert.notDeepEqual(copyBytes(next.body.subarray(100, 200)), copyBytes(base.body.subarray(100, 200)), `${what}: the same key stream`)
    }
  })

  it('takes every phone\'s secret into the page\'s key, not only the first one\'s', async () => {
    const desk = await generateSigningIdentity(), phones = [phone(), phone(), phone()]
    const base = copyBytes((await sealPage(desk, 6n, phones, text, same)).bytes.subarray(-SIGNATURE - 5000, -SIGNATURE - 4000))
    for (const n of [0, 1, 2]) {
      const next = await sealPage(desk, 6n, phones.map((one, at) => at === n ? { ...one, secret: randomBytes(32) } : one), text, same)
      assert.notDeepEqual(copyBytes(next.bytes.subarray(-SIGNATURE - 5000, -SIGNATURE - 4000)), base, `phone ${n + 1}`)
    }
  })

  it('gives the same bytes for the same page, and different ones as soon as the random numbers differ', async () => {
    const desk = await generateSigningIdentity(), one = phone()
    assert.deepEqual((await sealPage(desk, 6n, [one], text, same)).bytes, (await sealPage(desk, 6n, [one], text, same)).bytes)
    assert.notDeepEqual((await sealPage(desk, 6n, [one], text)).bytes, (await sealPage(desk, 6n, [one], text)).bytes)
  })
})

describe('which page is newest', () => {
  it('has a small checkpoint only the computer can make', async () => {
    const desk = await generateSigningIdentity()
    const { checkpoint } = await sealPage(desk, 20n, [phone()], text)
    assert.equal(await verifyCheckpoint(desk.pub, checkpoint), true)
    assert.equal(await verifyCheckpoint((await generateSigningIdentity()).pub, checkpoint), false)
    assert.equal(await verifyCheckpoint(desk.pub, { ...checkpoint, sequence: 21n }), false)
    assert.equal(await verifyCheckpoint(desk.pub, { ...checkpoint, digest: changed(checkpoint.digest, 0) }), false)
    assert.equal(await verifyCheckpoint(desk.pub, { ...checkpoint, deskId: randomBytes(16) }), false)
    // A signature the computer did make, over an id that is not its own.
    const deskId = randomBytes(16)
    assert.equal(await verifyCheckpoint(desk.pub, { ...checkpoint, deskId, signature: await desk.sign(pageMessage(deskId, 20n, checkpoint.digest)) }), false)
    for (const sequence of [-1n, 0n, 2n ** 64n + 20n, 20 as unknown as bigint]) assert.equal(await verifyCheckpoint(desk.pub, { ...checkpoint, sequence }), false)
    // A part of the wrong length is refused by its length, before any of it is read or copied.
    for (const part of ['deskId', 'digest', 'signature'] as const) assert.equal(await verifyCheckpoint(desk.pub, { ...checkpoint, [part]: unreadable }), false, part)
    assert.equal(await verifyCheckpoint(unreadable, checkpoint), false)
  })

  it('tells a newer page from the same one, an older one, and another under the same number', async () => {
    const desk = await generateSigningIdentity(), one = phone()
    const at = async (sequence: bigint, content = text) => (await sealPage(desk, sequence, [one], content)).checkpoint
    const seen = await at(30n)
    assert.equal(comparePages(null, seen), 'newer')
    assert.equal(comparePages(seen, await at(31n)), 'newer')
    assert.equal(comparePages(seen, { ...seen }), 'same')
    assert.equal(comparePages(seen, await at(29n)), 'older')
    assert.equal(comparePages(seen, await at(30n)), 'forked')
    assert.equal(comparePages(await at(2n ** 53n), await at(2n ** 53n + 1n)), 'newer')
    assert.throws(() => comparePages(seen, { ...seen, deskId: randomBytes(16) }), PageError)
  })
})

// Fixed inputs -> fixed outputs, for the phone's own implementation. Regenerate on purpose with UPDATE_VECTORS=1;
// a diff here is a wire-format change. The test runs from dist/test, so the committed file is two directories up.
describe('page vectors', () => {
  const path = fileURLToPath(new URL('../../test-vectors-page.json', import.meta.url))
  const seed = (n: number) => new Uint8Array(32).fill(n)

  it('match the committed file', async () => {
    const desk = await signingIdentityFromSeed(seed(1)), deskId = await idBytesFromPub(desk.pub)
    const phones = await Promise.all([[2, 7, 1], [3, 8, 4]].map(async ([key, secret, kid]) =>
      ({ id: await idBytesFromPub((await signingIdentityFromSeed(seed(key!))).pub), kid: kid!, secret: seed(secret!) })))
    const sequence = 258n, plain = utf8('{"v":1,"title":"Fix the été build"}')
    const { bytes, checkpoint } = await sealPage(desk, sequence, phones, plain, seed(9))
    const body = ENVELOPE + phones.length * ENVELOPE_LENGTH + 4
    const actual = {
      note: 'Seeds are filled bytes: desk=0x01*32, phones=0x02*32 and 0x03*32, their push keys=0x07*32 and 0x08*32, random=0x09*32. The sealed text is zeros after its length and content, so the page is given up to there and as a hash.',
      deskPub: toHex(desk.pub),
      sequence: String(sequence),
      text: fromUtf8(plain),
      phones: phones.map(({ id, kid, secret }) => {
        const salt = sha(utf8('hd-page-1/salt\0'), deskId, id)
        return { id: toHex(id), kid, salt: toHex(salt), wrappingKey: toHex(derive(secret, salt, concat(utf8('hd-page-1/wrap\0'), u32be(kid), u64be(sequence)))) }
      }),
      beforeSealedText: toHex(copyBytes(bytes.subarray(0, body))),
      sealedTextStart: toHex(copyBytes(bytes.subarray(body, body + 64))),
      sealedTextTag: toHex(copyBytes(bytes.subarray(bytes.length - SIGNATURE - 16, bytes.length - SIGNATURE))),
      signature: toHex(checkpoint.signature),
      digest: toHex(checkpoint.digest),
      length: bytes.length,
      pageSha256: toHex(sha(bytes)),
    }
    if (process.env.UPDATE_VECTORS === '1') writeFileSync(path, JSON.stringify(actual, null, 2) + '\n')
    assert.deepEqual(actual, JSON.parse(readFileSync(path, 'utf8')))
  })
})
