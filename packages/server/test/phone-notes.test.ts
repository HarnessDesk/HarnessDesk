import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { PushPlaintext, SendPushRequest } from '@harnessdesk/contract'
import { b64u, fromB64u, generatePushKey, openPushJson, randomBytes } from '@harnessdesk/crypto'
import type { Device } from '@harnessdesk/phone-link'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import {
  PHONE_JOB_ROWS, PHONE_NOTES_KEPT, PHONE_NOTES_PER_HOUR,
  type HarnessDeskAccountStatus, type LeadInbox, type PhoneCardNote, type PhoneTier, type PluginInstance, type PluginJob, type WireNotification,
} from '@harnessdesk/protocol'
import type { PhonePushStatus, SealedPhonePush } from '../src/harnessdesk-account.js'
import { Logger } from '../src/log.js'
import { dispatch, type HostContext } from '../src/methods/index.js'
import { PhoneCards, type PhonePlugin } from '../src/phone-cards.js'
import { PHONE_POLICY, startPhoneLink } from '../src/phone-link.js'
import { PhoneNotes } from '../src/phone-notes.js'
import { noteBody, PhonePushSender, PUSH_NOTES_PER_MINUTE } from '../src/phone-push.js'

// ------------------------------------------------------------ fixtures

const HOUR = 60 * 60_000

const studio: PhonePlugin = { plugin: 'acme-studio', name: 'Video Studio', owner: 'acme-studio#1', cards: ['renders'] }
const arena: PhonePlugin = { plugin: 'acme-arena', name: 'Arena', owner: 'acme-arena#1', cards: [] }

interface Delivered { readonly note: PhoneCardNote | null; readonly mutedOn: readonly string[] }

/** The notes service with a clock and timers the test moves, and what it handed the phone link. */
const rig = async (t: TestContext, options: { plugins?: PhonePlugin[]; paired?: string[] | null; file?: string } = {}) => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-notes-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const state = {
    plugins: options.plugins ?? [studio, arena],
    paired: options.paired === undefined ? ['phone-a', 'phone-b'] : options.paired,
    now: Date.UTC(2026, 11, 20, 12),
    timers: [] as { at: number; fn: () => void; cleared: boolean }[],
    delivered: [] as Delivered[],
  }
  const file = options.file ?? join(home, 'phone-cards', 'mutes.json')
  const make = () => new PhoneNotes({
    plugins: () => state.plugins,
    paired: () => state.paired,
    deliver: (note, mutedOn) => { state.delivered.push({ note, mutedOn: [...mutedOn].sort() }) },
    file,
    now: () => state.now,
    setTimer: (fn, ms) => { const timer = { at: state.now + ms, fn, cleared: false }; state.timers.push(timer); return timer },
    clearTimer: timer => { (timer as { cleared: boolean }).cleared = true },
  })
  const notes = make()
  t.after(() => notes.close())
  /** Moves the clock, running each timer that comes due. */
  const advance = async (ms: number) => {
    state.now += ms
    for (const timer of state.timers.filter(one => !one.cleared && one.at <= state.now)) { timer.cleared = true; timer.fn() }
    await new Promise(resolve => setImmediate(resolve))
  }
  const notesOf = (delivered: readonly Delivered[]) => delivered.flatMap(one => one.note ? [one.note] : [])
  return { notes, state, file, make, advance, notesOf, home }
}

const refusal = async (work: Promise<unknown>): Promise<{ message: string; code?: string }> => {
  try { await work } catch (error) { return { message: (error as Error).message, code: (error as { wireCode?: string }).wireCode } }
  return { message: 'not refused' }
}

// ------------------------------------------------------------ the service

test('a note is kept, handed to the phone link, and read back by a phone, newest first', async t => {
  const r = await rig(t)
  assert.deepEqual(await r.notes.send('acme-studio#1', { title: 'Launch cut is ready', card: 'renders' }), { status: 'sent' })
  await r.advance(1000)
  assert.deepEqual(await r.notes.send('acme-arena#1', { title: 'Day 3 closed up' }), { status: 'sent' })
  const sent = r.notesOf(r.state.delivered)
  assert.equal(sent.length, 2)
  assert.match(sent[0]!.id, /^[A-Za-z0-9_-]{22}$/)
  assert.deepEqual(sent.map(({ id: _id, ...rest }) => rest), [
    { plugin: 'acme-studio', name: 'Video Studio', title: 'Launch cut is ready', card: 'renders', at: Date.UTC(2026, 11, 20, 12) },
    { plugin: 'acme-arena', name: 'Arena', title: 'Day 3 closed up', card: null, at: Date.UTC(2026, 11, 20, 12) + 1000 },
  ])
  const read = await r.notes.notes({ phone: 'phone-a' })
  assert.deepEqual(read.notes.map(note => note.title), ['Day 3 closed up', 'Launch cut is ready'])
  assert.deepEqual(read.plugins, [
    { plugin: 'acme-studio', name: 'Video Studio', muted: false, today: 1, folded: 0 },
    { plugin: 'acme-arena', name: 'Arena', muted: false, today: 1, folded: 0 },
  ])
})

test('a note from a plugin the phone may not show, or naming a card it does not show, is refused', async t => {
  const r = await rig(t)
  assert.match((await refusal(r.notes.send('acme-other#1', { title: 'Hello' }))).message, /cannot send notes now/)
  assert.match((await refusal(r.notes.send('acme-studio#1', { title: 'Hello', card: 'leaderboard' }))).message, /no phone card named "leaderboard"/)
  assert.match((await refusal(r.notes.send('acme-arena#1', { title: 'Hello', card: 'renders' }))).message, /no phone card/, 'another plugin\'s card is not its own')
  assert.deepEqual(r.state.delivered, [])
})

test('past three in an hour, notes are folded into one summary sent when the hour is up', async t => {
  const r = await rig(t)
  for (let i = 0; i < PHONE_NOTES_PER_HOUR; i++) {
    assert.deepEqual(await r.notes.send('acme-studio#1', { title: `Render ${i + 1} done` }), { status: 'sent' })
    await r.advance(60_000)
  }
  assert.deepEqual(await r.notes.send('acme-studio#1', { title: 'Render 4 done' }), { status: 'folded' })
  assert.deepEqual(await r.notes.send('acme-studio#1', { title: 'Render 5 done', card: 'renders' }), { status: 'folded' })
  assert.equal(r.notesOf(r.state.delivered).length, 3, 'the folded ones are not handed on')
  // Another plugin's hour is its own.
  assert.deepEqual(await r.notes.send('acme-arena#1', { title: 'Day 3 closed up' }), { status: 'sent' })
  // The summary goes when the first note of the hour leaves it.
  await r.advance(HOUR - 3 * 60_000 - 1)
  assert.equal(r.notesOf(r.state.delivered).length, 4)
  await r.advance(1)
  const summary = r.notesOf(r.state.delivered).at(-1)!
  assert.deepEqual({ ...summary, id: 'x' }, { id: 'x', plugin: 'acme-studio', name: 'Video Studio', title: 'Render 5 done', card: 'renders', at: r.state.now, folded: 2 })
  assert.deepEqual((await r.notes.notes({ phone: 'phone-a' })).plugins[0], { plugin: 'acme-studio', name: 'Video Studio', muted: false, today: 5, folded: 2 })
  // The summary is the desk's: the next note fits in the hour the first note left.
  assert.deepEqual(await r.notes.send('acme-studio#1', { title: 'Render 6 done' }), { status: 'sent' })
  assert.deepEqual(await r.notes.send('acme-studio#1', { title: 'Render 7 done' }), { status: 'folded' })
})

test('staggered notes reach a phone at most three times and once as a summary in any hour', async t => {
  const r = await rig(t)
  // Minutes 0, 20 and 40 send; each later pair finds the hour full, then frees a slot as the oldest note leaves it.
  for (const minute of [0, 20, 40, 41, 60, 61, 80, 81, 100, 101, 140, 200]) {
    await r.advance(minute * 60_000 - (r.state.now - Date.UTC(2026, 11, 20, 12)))
    await r.notes.send('acme-studio#1', { title: `Minute ${minute}` })
  }
  await r.advance(3 * HOUR)
  const at = r.notesOf(r.state.delivered).map(note => ({ minute: (note.at - Date.UTC(2026, 11, 20, 12)) / 60_000, summary: note.folded !== undefined }))
  for (const { minute: start } of at) {
    const hour = at.filter(one => one.minute >= start && one.minute < start + 60)
    assert.ok(hour.filter(one => !one.summary).length <= PHONE_NOTES_PER_HOUR, JSON.stringify(at))
    assert.ok(hour.filter(one => one.summary).length <= 1, `more than one summary in the hour from minute ${start}: ${JSON.stringify(at)}`)
  }
  // Nothing is lost: every note that did not go on its own is counted in a summary.
  const counted = r.notesOf(r.state.delivered).reduce((sum, note) => sum + (note.folded ?? 1), 0)
  assert.equal(counted, 12)
})

test('a note\'s words are scrubbed before any phone reads them, in a note and a summary alike', async t => {
  const leaky: PhonePlugin = { ...studio, name: 'Studio for dev@example.com' }
  const r = await rig(t, { plugins: [leaky, arena] })
  await r.notes.send('acme-studio#1', { title: 'Saved to /home/dev/acme/cut.mov for dev@example.com' })
  for (let i = 0; i < PHONE_NOTES_PER_HOUR; i++) await r.notes.send('acme-studio#1', { title: `Key sk-live-${'a'.repeat(32)} rotated` })
  await r.advance(HOUR)
  const read = await r.notes.notes({ phone: 'phone-a' })
  assert.equal(read.notes.length, 4, 'three notes and one summary')
  const seen = JSON.stringify([read, r.state.delivered])
  for (const leak of ['/home/dev', 'dev@example.com', 'sk-live-']) assert.equal(seen.includes(leak), false, leak)
})

test('a plugin restarted mid-hour keeps its count: stopping and starting is no way past the cap', async t => {
  const r = await rig(t)
  for (let i = 0; i < PHONE_NOTES_PER_HOUR; i++) await r.notes.send('acme-studio#1', { title: `Note ${i}` })
  r.state.plugins = [arena]
  r.notes.settle()
  r.state.plugins = [studio, arena]
  assert.deepEqual(await r.notes.send('acme-studio#1', { title: 'Again' }), { status: 'folded' })
})

test('a plugin removed takes its notes and its waiting summary with it, and open phones are told', async t => {
  const r = await rig(t)
  for (let i = 0; i < PHONE_NOTES_PER_HOUR + 2; i++) await r.notes.send('acme-studio#1', { title: `Note ${i}` })
  await r.notes.send('acme-arena#1', { title: 'Day 3 closed up' })
  const before = r.state.delivered.length
  r.state.plugins = [arena]
  r.notes.settle()
  assert.deepEqual(r.state.delivered.slice(before), [{ note: null, mutedOn: [] }], 'one change, with no note')
  assert.deepEqual((await r.notes.notes({ phone: 'phone-a' })).notes.map(note => note.plugin), ['acme-arena'])
  await r.advance(HOUR)
  assert.equal(r.notesOf(r.state.delivered.slice(before)).length, 0, 'its summary is never sent')
  // A plugin that is back after the summary was due does not get it either.
  r.state.plugins = [studio, arena]
  await r.advance(HOUR)
  assert.equal(r.notesOf(r.state.delivered.slice(before)).length, 0)
})

test('a plugin that stops while the desk reads its mutes sends nothing', async t => {
  const r = await rig(t)
  // The first note reads the mutes file; the plugin is removed, and the desk settles, before that read is done.
  const sending = r.notes.send('acme-studio#1', { title: 'Launch cut is ready', card: 'renders' })
  r.state.plugins = [arena]
  r.notes.settle()
  assert.match((await refusal(sending)).message, /cannot send notes now/)
  assert.equal(r.notesOf(r.state.delivered).length, 0, 'nothing reaches the phone link')
  assert.deepEqual((await r.notes.notes({ phone: 'phone-a' })).notes, [])
  // A card that goes while the mutes are read is refused the same way.
  const fresh = r.make()
  t.after(() => fresh.close())
  r.state.plugins = [studio, arena]
  const naming = fresh.send('acme-studio#1', { title: 'Launch cut is ready', card: 'renders' })
  r.state.plugins = [{ ...studio, cards: [] }, arena]
  assert.match((await refusal(naming)).message, /no phone card named "renders"/)
  assert.equal(r.notesOf(r.state.delivered).length, 0)
})

test('a summary whose plugin stopped by the time it is due is dropped, and a card it named that went is left out', async t => {
  const r = await rig(t)
  for (let i = 0; i < PHONE_NOTES_PER_HOUR; i++) await r.notes.send('acme-studio#1', { title: `Note ${i}` })
  await r.notes.send('acme-studio#1', { title: 'Folded', card: 'renders' })
  r.state.plugins = [{ ...studio, cards: [] }, arena]
  await r.advance(HOUR)
  const summary = r.notesOf(r.state.delivered).at(-1)!
  assert.equal(summary.folded, 1)
  assert.equal(summary.card, null, 'the card it named is no longer shown')
})

test('the desk keeps the newest notes only, in memory', async t => {
  const r = await rig(t, { plugins: Array.from({ length: 20 }, (_, i) => ({ plugin: `acme-${i}`, name: `Plugin ${i}`, owner: `acme-${i}#1`, cards: [] })) })
  for (let round = 0; round < 3; round++) for (let i = 0; i < 20; i++) await r.notes.send(`acme-${i}#1`, { title: `Round ${round}` })
  const read = await r.notes.notes({})
  assert.equal(read.notes.length, PHONE_NOTES_KEPT)
  assert.equal(read.notes[0]!.title, 'Round 2')
  // A desk started again has nothing.
  const again = r.make()
  t.after(() => again.close())
  assert.deepEqual((await again.notes({})).notes, [])
})

// ------------------------------------------------------------ mutes

test('a phone mutes a plugin for itself: its list leaves the plugin\'s notes out, and the note says which phones muted it', async t => {
  const r = await rig(t)
  assert.deepEqual(await r.notes.mute({ phone: 'phone-a', plugin: 'acme-studio', muted: true }), { muted: true })
  assert.deepEqual(r.state.delivered.at(-1), { note: null, mutedOn: [] }, 'open phones read again')
  await r.notes.send('acme-studio#1', { title: 'Launch cut is ready' })
  assert.deepEqual(r.state.delivered.at(-1)!.mutedOn, ['phone-a'])
  const a = await r.notes.notes({ phone: 'phone-a' })
  assert.deepEqual(a.notes, [])
  assert.equal(a.plugins.find(one => one.plugin === 'acme-studio')!.muted, true)
  const b = await r.notes.notes({ phone: 'phone-b' })
  assert.deepEqual(b.notes.map(note => note.title), ['Launch cut is ready'])
  assert.equal(b.plugins.find(one => one.plugin === 'acme-studio')!.muted, false)
  // Unmuted, the note it missed is in its list again.
  assert.deepEqual(await r.notes.mute({ phone: 'phone-a', plugin: 'acme-studio', muted: false }), { muted: false })
  assert.deepEqual((await r.notes.notes({ phone: 'phone-a' })).notes.map(note => note.title), ['Launch cut is ready'])
})

test('mutes are kept on disk by phone, and a phone that is removed loses them', async t => {
  const r = await rig(t)
  await r.notes.mute({ phone: 'phone-a', plugin: 'acme-studio', muted: true })
  await r.notes.mute({ phone: 'phone-b', plugin: 'acme-arena', muted: true })
  assert.deepEqual(JSON.parse(await readFile(r.file, 'utf8')), { v: 1, phones: { 'phone-a': ['acme-studio'], 'phone-b': ['acme-arena'] } })
  const again = r.make()
  t.after(() => again.close())
  assert.equal((await again.notes({ phone: 'phone-a' })).plugins.find(one => one.plugin === 'acme-studio')!.muted, true)
  r.state.paired = ['phone-b']
  await again.notes({ phone: 'phone-b' })
  assert.deepEqual(JSON.parse(await readFile(r.file, 'utf8')), { v: 1, phones: { 'phone-b': ['acme-arena'] } })
})

test('muting needs a paired phone and a plugin the desk runs; unmuting always succeeds', async t => {
  const r = await rig(t)
  assert.match((await refusal(r.notes.mute({ plugin: 'acme-studio', muted: true }))).message, /Only a paired phone/)
  assert.match((await refusal(r.notes.mute({ phone: 'phone-z', plugin: 'acme-studio', muted: true }))).message, /not paired/)
  assert.equal((await refusal(r.notes.mute({ phone: 'phone-a', plugin: 'acme-gone', muted: true }))).code, 'pluginGone')
  assert.deepEqual(await r.notes.mute({ phone: 'phone-a', plugin: 'acme-gone', muted: false }), { muted: false })
})

test('a mutes file that will not parse, or holds odd values, is read as what it can say', async t => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-notes-file-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const { writeFile, mkdir } = await import('node:fs/promises')
  const file = join(home, 'mutes.json')
  await mkdir(home, { recursive: true })
  await writeFile(file, JSON.stringify({ v: 1, phones: { 'phone-a': ['acme-studio', 7, null], 'phone-b': 'acme-arena', 'phone-c': [] } }))
  const r = await rig(t, { file })
  const a = await r.notes.notes({ phone: 'phone-a' })
  assert.equal(a.plugins.find(one => one.plugin === 'acme-studio')!.muted, true)
  assert.equal((await r.notes.notes({ phone: 'phone-b' })).plugins.every(one => !one.muted), true)
  await writeFile(file, '{ not json')
  const broken = await rig(t, { file })
  assert.equal((await broken.notes.notes({ phone: 'phone-a' })).plugins.every(one => !one.muted), true)
})

// ------------------------------------------------------------ the push, through a fake push service

const device = (name: string): Device => ({
  id: b64u(randomBytes(16)), pub: b64u(randomBytes(32)), name, tiers: ['read', 'run', 'answer'], pushKey: b64u(generatePushKey()), kid: 1,
  createdAt: 1, lastSeenAt: null,
})
const signedIn = (linked: readonly Device[]): HarnessDeskAccountStatus => ({
  status: 'signedIn', account: { name: 'Jane Doe', email: 'dev@example.com', pictureUrl: null }, desk: { name: 'Test desk', reachable: true },
  phones: linked.map(one => ({ deviceId: one.id, name: one.name, lastSeenAt: null })),
})

/** The account service as the sender sees it: it records what it is handed. */
class FakePushService {
  sent: SealedPhonePush[] = []
  constructor(public snapshot: HarnessDeskAccountStatus) {}
  async status() { return this.snapshot }
  async sendPush(push: SealedPhonePush): Promise<PhonePushStatus> {
    SendPushRequest.parse(push)
    this.sent.push(push)
    return 'sent'
  }
}

const opened = async (target: Device, push: SealedPhonePush) =>
  PushPlaintext.parse(await openPushJson(fromB64u(target.pushKey), push.deviceId, { kid: push.kid, nonce: push.nonce, ciphertext: push.ciphertext }))

const sender = (devices: Device[], inbox: () => LeadInbox = () => ({ version: 1, needsYou: 0, items: [] })) => {
  const service = new FakePushService(signedIn(devices))
  const push = new PhonePushSender({ account: service, devices: () => devices, inbox: async () => inbox(), leadName: async () => 'Dex', log: () => {}, delayMs: 1 })
  return { service, push }
}

const note = (extra: Partial<PhoneCardNote> = {}): PhoneCardNote =>
  ({ id: 'q3Yb0lJm2aW9lB7nWQm2Hg', plugin: 'acme-studio', name: 'Video Studio', title: 'Launch cut is ready', card: 'renders', at: 1, ...extra })

test('a note is pushed sealed to each phone that has not muted its plugin, as a message that opens its card', async t => {
  const a = device('Jane’s phone'), b = device('Jane’s tablet')
  const { service, push } = sender([a, b])
  t.after(() => push.dispose())
  await push.sendNote(note(), new Set([b.id]))
  assert.deepEqual(service.sent.map(one => one.deviceId), [a.id], 'the phone that muted the plugin gets nothing')
  const body = await opened(a, service.sent[0]!)
  assert.deepEqual({ ...body, ts: 0 }, { v: 1, id: 'q3Yb0lJm2aW9lB7nWQm2Hg', ts: 0, kind: 'message', title: 'Video Studio', body: 'Launch cut is ready', deep: 'card:acme-studio/renders' })
  assert.equal(service.sent[0]!.priority, 'high')
})

test('a note\'s push is scrubbed and fits the contract, and a summary says how many it stands for', async t => {
  assert.equal(noteBody(note({ card: null }), 1)?.deep, 'plugin:acme-studio')
  const summary = noteBody(note({ title: 'Render 5 done', folded: 2 }), 1)!
  assert.equal(summary.body, '2 more notes. The last: Render 5 done')
  const scrubbed = noteBody(note({ title: 'Saved to /home/dev/acme/cut.mov for dev@example.com' }), 1)!
  assert.doesNotMatch(scrubbed.body, /\/home\/dev|dev@example\.com/)
  const long = noteBody(note({ name: 'N'.repeat(300), title: 'T'.repeat(300) }), 1)!
  assert.ok(PushPlaintext.safeParse(long).success)
  assert.ok(long.title.length <= 80 && long.body.length <= 120)
  assert.equal(noteBody(note({ plugin: 'p'.repeat(250) }), 1), null, 'a deep link that cannot fit is not sent cut short')
})

test('notes are pushed on a budget of their own: a burst of notes never holds back an ask', async t => {
  const a = device('Jane’s phone')
  let inbox: LeadInbox = { version: 1, needsYou: 0, items: [] }
  const { service, push } = sender([a], () => inbox)
  t.after(() => push.dispose())
  // The sender learns what already waits before it pushes anything new.
  push.poke()
  await new Promise(resolve => setTimeout(resolve, 10))
  await push.settled()
  for (let i = 0; i < PUSH_NOTES_PER_MINUTE + 4; i++) await push.sendNote(note({ id: `note-${String(i).padStart(17, '0')}` }), new Set())
  assert.equal(service.sent.length, PUSH_NOTES_PER_MINUTE, 'notes past the minute\'s budget are held back')
  inbox = { version: 1, needsYou: 1, items: [{ id: 'ask:1', kind: 'ask', title: 'Ship the release?', at: 1, needsYou: true }] }
  push.poke()
  await new Promise(resolve => setTimeout(resolve, 10))
  await push.settled()
  assert.equal(service.sent.length, PUSH_NOTES_PER_MINUTE + 1)
  assert.equal((await opened(a, service.sent.at(-1)!)).kind, 'needs-you', 'the ask still goes')
})

test('a muted plugin\'s asks still arrive: muting stops notes only', async t => {
  const a = device('Jane’s phone')
  let inbox: LeadInbox = { version: 1, needsYou: 0, items: [] }
  const { service, push } = sender([a], () => inbox)
  t.after(() => push.dispose())
  push.poke()
  await new Promise(resolve => setTimeout(resolve, 10))
  await push.settled()
  await push.sendNote(note(), new Set([a.id]))
  assert.equal(service.sent.length, 0)
  // The plugin's declared step asks; the ask is the desk's, and the Inbox lists it.
  inbox = { version: 1, needsYou: 1, items: [{ id: 'ask:release', kind: 'ask', title: 'Video Studio asks: publish the launch cut?', at: 1, needsYou: true }] }
  push.poke()
  await new Promise(resolve => setTimeout(resolve, 10))
  await push.settled()
  assert.equal(service.sent.length, 1)
  assert.equal((await opened(a, service.sent[0]!)).kind, 'needs-you')
})

// ------------------------------------------------------------ job rows

const permissions = (phone: boolean) => ({
  workspace: { read: false, write: false }, shell: false, network: { hosts: [] }, agents: { invoke: false }, ui: { contribute: true, phone },
})
const pluginOf = (id: string, name: string, phone = true, enabled = true): PluginInstance => ({
  instanceId: `${id}#1`, identity: { id, name, source: { type: 'local', path: `plugins/${id}` } }, state: { type: 'active' }, revision: 1,
  permissions: permissions(phone), injects: [], provides: [], contributions: [], enabled,
}) as unknown as PluginInstance
const job = (id: string, plugin: string, state: PluginJob['state'], startedAt: number, extra: Partial<PluginJob> = {}): PluginJob => ({
  id, plugin, kind: 'render', title: `Job ${id}`, state, startedBy: 'person', createdAt: startedAt, startedAt, artifacts: [], ...extra,
}) as PluginJob

test('plugin jobs are the Live Activity\'s rows: two at most, running first and oldest first, the rest counted', () => {
  const plugins = [pluginOf('acme-studio', 'Video Studio'), pluginOf('acme-arena', 'Arena'), pluginOf('acme-quiet', 'Quiet', false)]
  const cards = new PhoneCards({ plugins: () => plugins, commands: { press: async () => ({ status: 'missing' }), answerFrom: async () => 'missing', refreshPhone: async () => {} }, readArtifact: async () => { throw new Error('none') } })
  assert.equal(cards.jobRows([]), null)
  assert.equal(cards.jobRows([job('job_a', 'acme-studio', 'succeeded', 1)]), null, 'an ended job is no row')
  const rows = cards.jobRows([
    job('job_q', 'acme-studio', 'queued', 1),
    job('job_late', 'acme-arena', 'running', 30, { progress: { fraction: null, message: '+4.2%' } }),
    job('job_early', 'acme-studio', 'running', 10, { title: 'Launch cut for dev@example.com', progress: { fraction: 0.4237 } }),
    job('job_hidden', 'acme-quiet', 'running', 5),
    job('job_odd', 'acme-arena', 'running', 40, { progress: { fraction: 7 } }),
  ])!
  assert.equal(rows.rows.length, PHONE_JOB_ROWS)
  assert.deepEqual(rows.rows.map(row => row.job), ['job_early', 'job_late'])
  assert.equal(rows.more, 2, 'the queued job and the third running one; the plugin without ui.phone is not counted')
  assert.equal(rows.rows[0]!.fraction, 0.42)
  assert.doesNotMatch(rows.rows[0]!.title, /dev@example\.com/)
  assert.deepEqual(rows.rows[1], { plugin: 'acme-arena', name: 'Arena', job: 'job_late', title: 'Job job_late', state: 'running', fraction: null, value: '+4.2%' })
  const clamped = cards.jobRows([job('job_odd', 'acme-arena', 'running', 40, { progress: { fraction: 7 } })])!
  assert.equal(clamped.rows[0]!.fraction, 1)
  // A plugin that stops takes its rows with it.
  plugins.splice(0, 2)
  assert.equal(cards.jobRows([job('job_early', 'acme-studio', 'running', 10)]), null)
})

// ------------------------------------------------------------ through the phone link

test('over the link: a plugin that stops takes its Live Activity row with it, without waiting for a job to move', async t => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-rows-link-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  let broadcast: ((notification: WireNotification) => void) | null = null
  const row = { plugin: 'acme-studio', name: 'Video Studio', job: 'job-1', title: 'Render the launch cut', state: 'running', fraction: 0.4 }
  let pluginJobs = { rows: [row], more: 0 }
  const host = {
    call: async (method: string) => {
      if (method === 'workspace/read') return { v: 1, pluginJobs }
      if (method === 'phone/cards/list') return { v: 1, blockSet: 1, plugins: [] }
      throw new Error(`no ${method} here`)
    },
    addBroadcaster: (listener: (notification: WireNotification) => void) => { broadcast = listener; return () => { broadcast = null } },
    attachPhoneLink: () => {},
  }
  const running = await startPhoneLink(host as never, new Logger('test', { console: false }), { home, host: '127.0.0.1', includeLoopback: true, name: 'Test desk', workspaceDelayMs: 20, cardsIntervalMs: 20 })
  t.after(() => running.close())
  const code = await running.control.pairing()
  const phone = await PhoneSim.fromCode(code.url)
  await phone.open(running.service.port, phone.offer!.deskPub)
  await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
  for (let i = 0; i < 200 && running.control.state().pending.length === 0; i++) await new Promise(r => setTimeout(r, 10))
  running.control.allow(running.control.state().pending[0]!.id, ['read'])
  await phone.next(m => m.t === 'enroll.ok')
  t.after(() => phone.close())
  const isWorkspace = (m: { t: string; topic?: string }) => m.t === 'evt' && m.topic === 'workspace'
  broadcast!({ method: 'jobs/changed', params: { jobs: [] } } as never)
  assert.deepEqual((await phone.next(isWorkspace)).data.pluginJobs.rows.map((one: { job: string }) => one.job), ['job-1'])
  // The plugin stops: no job event follows, only the plugin's own change.
  pluginJobs = { rows: [], more: 0 }
  broadcast!({ method: 'extension', params: { event: { type: 'plugin/removed', instanceId: 'acme-studio#1' } } } as never)
  assert.deepEqual((await phone.next(isWorkspace)).data.pluginJobs, { rows: [], more: 0 })
})

test('the policy gives reading notes and muting a plugin on the phone that asks the read tier', () => {
  assert.equal(PHONE_POLICY.methods['phone/cards/notes'], 'read')
  assert.equal(PHONE_POLICY.methods['phone/cards/mute'], 'read')
  assert.equal(PHONE_POLICY.topics['notes'], 'read')
})

test('over the link: a phone hears that notes moved, reads its own, and mutes for itself whatever phone it names', async t => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-notes-link-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  let running: Awaited<ReturnType<typeof startPhoneLink>> | null = null
  const plugins: PhonePlugin[] = [studio]
  const notes = new PhoneNotes({
    plugins: () => plugins,
    paired: () => running?.control.state().devices.map(one => one.id) ?? null,
    deliver: (note, mutedOn) => running?.control.notes(note, mutedOn),
    file: join(home, 'mutes.json'),
  })
  t.after(() => notes.close())
  const ctx = { phoneNotes: notes } as unknown as HostContext
  const host = {
    call: (method: string, params: unknown) => dispatch(ctx, method as never, params as never),
    addBroadcaster: (_listener: (notification: WireNotification) => void) => () => {},
    attachPhoneLink: () => {},
  }
  running = await startPhoneLink(host as never, new Logger('test', { console: false }), { home, host: '127.0.0.1', includeLoopback: true, name: 'Test desk' })
  t.after(() => running!.close())
  const pair = async (tiers: readonly PhoneTier[]) => {
    const code = await running!.control.pairing()
    const phone = await PhoneSim.fromCode(code.url)
    await phone.open(running!.service.port, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
    for (let i = 0; i < 200 && running!.control.state().pending.length === 0; i++) await new Promise(r => setTimeout(r, 10))
    running!.control.allow(running!.control.state().pending[0]!.id, tiers)
    await phone.next(m => m.t === 'enroll.ok')
    return phone
  }
  const a = await pair(['read'])
  const b = await pair(['read'])
  t.after(() => { a.close(); b.close() })
  const [idA, idB] = running.control.state().devices.map(one => one.id)
  assert.ok(idA && idB)

  // Phone A names phone B; the link names the phone that asks.
  const muted = await a.request('phone/cards/mute', { plugin: 'acme-studio', muted: true, phone: idB })
  assert.equal(muted.ok, true, JSON.stringify(muted))
  const heard = await b.next(m => m.t === 'evt' && m.topic === 'notes')
  assert.deepEqual(heard.data, { v: 1 }, 'the topic carries nothing')

  await notes.send('acme-studio#1', { title: 'Launch cut is ready', card: 'renders' })
  await b.next(m => m.t === 'evt' && m.topic === 'notes')
  const readA = await a.request('phone/cards/notes', {})
  const readB = await b.request('phone/cards/notes', { phone: idA })
  assert.equal(readA.ok && readB.ok, true, JSON.stringify([readA, readB]))
  assert.deepEqual(readA.result.notes, [], 'phone A muted the plugin, whichever phone it named')
  assert.equal(readA.result.plugins[0].muted, true)
  assert.deepEqual(readB.result.notes.map((one: PhoneCardNote) => one.title), ['Launch cut is ready'])
  assert.equal(readB.result.plugins[0].muted, false, 'phone B reads its own mutes, not the phone it named')

  for (const params of [{ plugin: 'acme-studio' }, { plugin: 'acme-studio', muted: 'yes' }, { plugin: 'acme-studio', muted: true, extra: 1 }]) {
    const reply = await a.request('phone/cards/mute', params)
    assert.equal(reply.ok, false)
    assert.equal(reply.error.code, 'badRequest', JSON.stringify(params))
  }
  const gone = await a.request('phone/cards/mute', { plugin: 'acme-gone', muted: true })
  assert.equal(gone.error.code, 'pluginGone')
})
