import assert from 'node:assert/strict'
import { randomBytes, randomInt } from 'node:crypto'
import { test } from 'node:test'
import { commandForApproval, folderName, scrub, scrubAnswer, scrubName, scrubProjectText, scrubText, scrubWords } from '../src/phone-redact.js'

const absent = () => { throw Object.assign(new Error(), { code: 'ENOENT' }) }
/** Each way a text leaves in: a title, a note, an answer and the person's own words. */
const PROSE = { title: (text: string) => scrub(text, 10_000), note: (text: string) => scrubText(text, 10_000), answer: (text: string) => scrubAnswer(text, [], absent).markdown, words: (text: string) => scrubWords(text, [], absent).markdown }
const all = (text: string, shown = text) => { for (const [how, clean] of Object.entries(PROSE)) assert.equal(clean(text), shown, how) }
const title = 'fix-the-checkout-retry-so-that-a-failed-charge-is-asked-for-again-and-the-order-page-says-what-happened-to-the-payment-instead-of-a-train-of-errors'

test('a long word is not a key: words joined together and one letter again and again are shown', () => {
  for (const text of [
    title, `Rename it to ${title}.`, `${title} and ${title.replaceAll('-', '_').toUpperCase()}`, 'a'.repeat(5_000), `before ${'x'.repeat(60)} after`,
    'release-notes-2026-12-29-checkout-service-v2-phase12-done', 'packages/ui/src/components/settings/AppearancePanel.tsx', 'buildConversationSummaryFromTranscriptEntries',
    'MAX_RETRY_COUNT_FOR_CHECKOUT_SESSION_TIMEOUT', 'a-to-b-in-the-end-we-go-on-to-do-it-by-the-book',
    'por-favor-revisa-la-factura-del-cliente-antes-de-enviarla', 'verifier-la-facture-du-client-avant-de-envoyer-le-rapport',
  ]) all(text)
  assert.equal(scrubWords('GET /v1/organizations/members/notifications/pending 200', [], absent).markdown, 'GET /v1/organizations/members/notifications/pending 200')
  assert.equal(scrubAnswer('`/v1/organizations/members/notifications/pending`', [], absent).markdown, '`/v1/organizations/members/notifications/pending`')
})

test('a project goes by its folder’s own name, however long, and is still no key, address or place', () => {
  const name = 'jane-doe-2026-x7k9-long-project-name-with-hyphens-qzxv'
  assert.equal(scrub(name), '…')
  assert.equal(folderName(`/work/${name}`), name)
  assert.equal(scrubName(name, 60), name, 'cleaned again, it is the same')
  assert.equal(folderName(`/work/${'long-folder-'.repeat(8)}`), `${'long-folder-'.repeat(8).slice(0, 59)}…`)
  for (const [bad, shown] of [
    ['sk-abcdefghijklmnopqrstuvwx', '…'], ['ghp_abcdefghijklmnopqrstuvwx', '…'], ['AKIAABCDEFGHIJKLMNOP', '…'], // hd-secrets-ok: made up
    ['jane@example.com', '…'], ['token=abc', 'token=…'],
  ] as const) assert.equal(folderName(`/work/${bad}`), shown)
})

test('every known form of a key is hidden in words as before, however word-like it is', () => {
  const words = 'the-long-name-of-a-checkout-service-for-orders'
  for (const [text, shown] of [
    ...['sk-', 'pk_', 'rk-', 'ghp_', 'gho_', 'ghs_', 'ghu_', 'ghr_', 'github_pat_', 'xoxb-', 'xoxp-', 'sk-ant-oat01-', 'oat02-'].map(start => [`use ${start}${words} now`, 'use … now']),
    ['id AKIAABCDEFGHIJKLMNOP now', 'id … now'], ['jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.abcdefghijklmnopqrst now', 'jwt … now'], // hd-secrets-ok: made up
    [`password: ${words}`, 'password: …'], [`API_KEY=${words}`, 'API_KEY=…'], [`Authorization: Bearer ${words}`, 'Authorization: …'], [`Cookie: session=${words}`, 'Cookie: …'],
    [`https://jane:${words}@example.com`, 'https://…@example.com'], [`https://example.com/${words}?key=${words}`, 'https://example.com/…'], [`${words}@example.com`, '…'],
  ] as [string, string][]) all(text, shown)
  for (const clean of [...Object.values(PROSE), (text: string) => scrubProjectText(text, '/work/shop', 10_000)]) for (const kind of ['', 'RSA ', 'OPENSSH ', 'ENCRYPTED ']) {
    const block = clean(`before\n-----BEGIN ${kind}PRIVATE KEY-----\n${words}\n${words}\nshort==\n-----END ${kind}PRIVATE KEY-----\nafter ${title}`)
    assert.match(block, /^before\s-----BEGIN [A-Z ]*KEY-----\s…\s-----END [A-Z ]*KEY-----\safter /)
    // Cut off before its end, as a pasted text can be.
    assert.ok(!clean(`-----BEGIN ${kind}PRIVATE KEY-----\n${words}\n${words}`).includes(words))
  }
})

test('a recovery, seed or pass phrase is a secret by its name, also when it is made of words', () => {
  const words = 'orbit velvet candle river maple stone', joined = 'orbit-velvet-candle-river-maple-stone-harbor-window'
  for (const [text, shown] of [
    ...['Recovery phrase', 'recovery-phrase', 'Seed phrase', 'seed words', 'Pass phrase', 'passphrase', 'Backup phrase', 'Recovery key', 'recovery code', 'mnemonic', 'wallet_mnemonic', 'recoveryPhrase', 'SEED_PHRASE', 'Your seed phrase'].flatMap(name =>
      [[`${name}: ${words}`, `${name}: …`], [`${name} = ${joined}`, `${name} = …`], [`${name}: "${words}"`, `${name}: …`]]),
    [`{"seedPhrase": "${words}", "port": 8080}`, '{"seedPhrase": …, "port": 8080}'], [`PASSPHRASE=${joined} pnpm test`, 'PASSPHRASE=…'],
    // Written over several lines, under its name, and numbered.
    [`Seed phrase: ${words}\n${words}\n\nThen sign in.`, 'Seed phrase: …\n\nThen sign in.'], [`Recovery phrase:\n${words}\n${words}\nThen sign in.`, 'Recovery phrase:\n…\nThen sign in.'],
    [`Recovery phrase:\n\n1. orbit\n2. velvet\n3. candle\n\nThen sign in.`, 'Recovery phrase:\n\n…\n\nThen sign in.'],
    // A heading over the words, with no sign.
    [`## Seed phrase\n\n${words}\n${words}\n\nThen sign in.`, '## Seed phrase\n\n…\n\nThen sign in.'], [`**Your recovery phrase**\n1. orbit\n2. velvet\n3. candle\n4. river\n5. maple\n6. stone\nThen sign in.`, '**Your recovery phrase**\n…\nThen sign in.'],
    // Named with no sign after it: its line keeps the strict rule, as before.
    [`my seed phrase is ${joined} ok`, 'my seed phrase is … ok'], [`the passphrase ${joined}`, 'the passphrase …'],
  ] as [string, string][]) {
    for (const [how, clean] of Object.entries(PROSE)) assert.equal(clean(text), how === 'title' ? shown.replace(/\s+/g, ' ') : shown, `${how}: ${text}`)
  }
  // The strict rule does not take a link or a path apart: what they hide stays hidden, after a cut-off key too.
  for (const start of ['my seed phrase', '-----BEGIN PRIVATE KEY-----']) for (const [end, hidden] of [ // hd-secrets-ok: a header with no key
    ['THE_LINK_FOR_THE_STAGING_ENVIRONMENT_OF_ORDERS=https://example.com/reset?code=hunter2', 'hunter2'], ['MY_PASSWORD=the-staging-bucket-of-the-checkout-service hunter2', 'hunter2'], [`${joined}@example.com`, 'example'],
    [`/Users/jane/${joined}/notes`, 'jane'],
  ] as const) for (const [how, clean] of Object.entries(PROSE)) assert.ok(!clean(`${start} ${end}`).includes(hidden), `${how}: ${start} ${end}`)
  assert.equal(scrubText('x7K9m2P4q8W3z6V1b5N0x7K9_recovery_phrase=orbit'), '…recovery_phrase=…', 'nor is the front of a long run shown because its end has a name')
  // Words about one are words.
  for (const text of ['The recovery phrase is shown once.', 'Add a passphrase field to the sign-in page.', 'Phrase: good morning', 'The seed is 42', 'seed: 42', 'recovery: done']) all(text)
  for (const text of ['## Seed phrase\n\nWrite these words down', 'Seed phrase\n\nKeep the words of it on paper and show them to nobody.']) assert.equal(scrubText(text), text)
  // Somebody who reads a conversation is shown a sentence about the codes. A phrase could be one itself.
  const about = 'Recovery codes: see the guide for the details'
  assert.deepEqual([scrubAnswer(about, []).markdown, scrubWords(about, []).markdown, scrubText(about)], [about, about, 'Recovery codes: …'])
  assert.equal(scrubAnswer('Seed phrase: see the guide for the details', []).markdown, 'Seed phrase: …')
  assert.equal(scrubAnswer('Recovery codes: orbit velvet candle river', []).markdown, 'Recovery codes: …')
})

test('a random string stays hidden, whatever letters it is made of and whatever words stand in front of it', () => {
  const lower = 'abcdefghijklmnopqrstuvwxyz', upper = lower.toUpperCase(), digits = '0123456789'
  const of = (length: number, from: string) => Array.from({ length }, () => from[randomInt(from.length)]).join('')
  const groups = (count: number, length: number, from: string) => Array.from({ length: count }, () => of(length, from)).join('-')
  const kinds: Record<string, () => string> = {
    hex: () => randomBytes(20).toString('hex'), sha256: () => randomBytes(32).toString('hex'), base64: () => randomBytes(32).toString('base64url').padEnd(40, 'a'),
    'letters and digits': () => of(40, lower + upper + digits), 'small letters and digits': () => of(40, lower + digits), base32: () => of(40, `${upper}234567`),
    'a cloud secret': () => `${of(1, upper)}${of(38, `${lower}${upper}${digits}/+`)}${of(1, digits)}`, 'letters only': () => of(48, lower), 'letters of both sizes': () => of(48, lower + upper),
    'groups of letters': () => groups(9, 5, lower), 'groups of digits': () => groups(8, 6, digits), 'groups of both': () => groups(8, 5, upper + digits),
    'words and then a token': () => `checkout-service-production-${of(24, lower + upper + digits)}`,
  }
  // By chance one in many thousands could read as words, or as a path where it has signs of one: the bound is on the
  // whole, never on one draw, and no draw is shown whole. Measured for the kind with such signs: one in 5,800 in part.
  for (const [kind, make] of Object.entries(kinds)) {
    let shown = 0
    for (let at = 0; at < 2_000; at++) {
      const text = make(), read = scrubText(text)
      assert.notEqual(read, text, kind)
      if (read.replace(/[^A-Za-z0-9]/g, '').length > 24) shown++
    }
    assert.ok(shown <= (kind === 'a cloud secret' ? 5 : 1), `${kind}: ${shown} of 2,000`)
  }
  for (const text of ['12ab'.repeat(10), 'notHex7'.repeat(7), 'AaBbCcDd'.repeat(8), 'checkout-service-token-is-x7k9m2p4q8w3z6v1b5n0', 'zurueckschicken-qwxz-jvkq-zxqj-wvkx-qjzx-kvwq']) all(text, '…')
})

test('a program’s output, a file’s lines and a command to approve keep the rule they had', () => {
  assert.equal(scrubProjectText(title, '/work/shop'), '…')
  assert.equal(commandForApproval(`deploy --token ${title}`, '/work/shop', null, () => false).whole, false)
  assert.equal(commandForApproval(`run ${'x'.repeat(60)}`, '/work/shop', null, () => false).whole, false)
})

test('a very long run is read once, not again from each of its letters', () => {
  for (const text of ['x'.repeat(400_000), 'word-'.repeat(80_000), '-----BEGIN PRIVATE KEY-----\n'.repeat(14_000), 'aB'.repeat(200_000), // hd-secrets-ok: headers with no key
    `-----BEGIN ${'PRIVATE KEY '.repeat(33_000)}`, '-----BEGIN PRIVATE KEY'.repeat(18_000), 'seed phrase '.repeat(33_000), 'seed phrase: a\n'.repeat(26_000), `seed phrase:${'\n1. orbit'.repeat(44_000)}!`, ' /a/g'.repeat(80_000)]) {
    const started = performance.now()
    scrubText(text)
    assert.ok(performance.now() - started < 1_000, `${text.slice(0, 30)}: ${Math.round(performance.now() - started)} ms`)
  }
})
