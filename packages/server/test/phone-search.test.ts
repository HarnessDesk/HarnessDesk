import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { itemId, runtimeId, sessionId, turnId, type AgentItem, type Session, type SessionSummary } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { PhoneWork, type PhoneWorkPorts } from '../src/phone-work.js'
import { StateStore } from '../src/state.js'
import { TranscriptStore } from '../src/transcripts.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const RT = runtimeId('agent-a')
const CWD = '/home/dev/acme-api'
const SECRET = 'sk-ABCDEFGHIJKLMNOPQRST' // hd-secrets-ok: a lookalike the scrub must hide
const RED_SECRET = 'sk-redwoodABCDEFGHIJKLMN' // hd-secrets-ok: a lookalike with a word inside it
const QUOTED = 'password="first-part\norchid-value" is set' // hd-secrets-ok: a quoted value over two lines

const said = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'userMessage', content: [{ type: 'text', text }] } as AgentItem)
const answered = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'assistantMessage', text } as AgentItem)
const ran = (id: string, text: string): AgentItem => ({
  id: itemId(id), type: 'toolCall', tool: 'read', source: { kind: 'builtin' }, status: 'completed', args: {}, result: [{ type: 'text', text }],
} as AgentItem)
const conversation = (id: string, items: readonly AgentItem[], runtime = RT): Session => ({
  runtime, id: sessionId(id), cwd: CWD, createdAt: 1, updatedAt: 2, title: id, preview: null, status: { type: 'idle' }, itemsLoaded: true,
  turns: [{ id: turnId(`${id}-t1`), status: 'completed', items }],
})

/**
 * A desk's transcripts as the host keeps them, and a phone's view of which conversations it lists: `mine` and
 * `shelved` are the person's own (the second archived), `seat` is a Team seat the phone may open, `lead` is not listed.
 */
const desk = async (t: TestContext, over: Partial<PhoneWorkPorts> = {}) => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-search-'))
  const store = new TranscriptStore(join(home, 'transcripts'))
  t.after(async () => { await store.close(); await rm(home, { recursive: true, force: true }) })
  for (const one of [
    conversation('mine', [said('u1', `Fix the sign-in for dev@example.com with ${SECRET}`), ran('r1', 'sign-in tool output, never searched'),
      answered('a1', 'abcdefghijklmnop is the label we chose for the sign-in banner')]),
    conversation('shelved', [said('u1', 'An archived note about the sign-in page')]),
    conversation('lines', [said('u1', 'Write to ops-lead@example.com\nThen ask the ops-lead to review')]),
    conversation('hidden', [said('u1', `Use ${RED_SECRET} for the build`), said('u2', 'The token=…moonbeam stays put')]),
    conversation('beside', [said('u1', `The red build used ${SECRET} today`)]),
    conversation('quoted', [said('u1', QUOTED), said('u2', 'Water the orchid on Friday')]),
    conversation('seat', [answered('a1', 'The Team seat moved the sign-in check')]),
    conversation('lead', [said('u1', 'The Lead\'s own words about the sign-in')]),
    conversation('long', [answered('a1', `${'early words '.repeat(20)}the rare needle sits here${' and later words'.repeat(20)}`)]),
  ]) store.record(one)
  await store.flush()
  const own = new Set(['mine', 'shelved', 'long', 'lines', 'hidden', 'beside', 'quoted'])
  const archived = new Set(['shelved'])
  const ports: PhoneWorkPorts = {
    workspace: {
      workItems: async () => [], workUsage: async () => undefined, workSessions: () => ({ items: [], nextCursor: null }),
      teamSeats: async () => new Map([[`${RT}\u0000seat`, 'team-1']]),
    },
    transcripts: store,
    deskName: () => 'Studio Mac', home: '/home/dev',
    seatName: runtime => runtime === RT ? 'Agent A' : null,
    isOwn: (runtime, id, includeArchived) => runtime === RT && own.has(id) && (includeArchived === true || !archived.has(id)),
    summary: (runtime, id) => ({ runtime, id, cwd: CWD, title: id, createdAt: 1, updatedAt: 2, status: { type: 'notLoaded' }, archived: archived.has(id) }) as SessionSummary,
    read: async () => { throw new Error('a search never reads a conversation') },
    live: () => ({ running: false, pending: [], cwd: CWD }),
    defaultRuntime: () => RT, readyRuntimes: () => [RT], projectRoots: () => [], canInterrupt: () => true,
    models: async () => [], knownModels: async () => null, newSessionValues: async () => ({}), create: async () => { throw new Error('unused') },
    send: async () => {}, queue: async () => ({ queuedId: null, sent: true }), interrupt: async () => {}, respond: async () => {},
    hasSecret: text => /sk-[A-Za-z0-9]{10,}/.test(text),
    now: () => 1_000,
    ...over,
  }
  return new PhoneWork(ports)
}

test('a phone search names only the conversations the phone lists, by the ids it lists them under', async t => {
  const work = await desk(t)
  const found = await work.sessionsSearch({ v: 1, query: 'sign-in' })
  assert.equal(found.complete, true)
  assert.deepEqual(found.hits.map(hit => [hit.id, hit.kind, hit.role]).sort(), [[`${RT}:mine`, 'session', 'person'], ['team-1', 'team', 'agent']],
    'the archived one waits for the Archived filter, and the unlisted one is never named')
  for (const hit of found.hits) assert.equal(hit.line.slice(hit.start, hit.end).toLowerCase(), 'sign-in')
  const mine = found.hits.find(hit => hit.id === `${RT}:mine`)!
  assert.ok(!mine.line.includes('example.com'), mine.line)
  assert.ok(!mine.line.includes(SECRET.slice(0, 8)), mine.line)
  assert.match(mine.line, /^Fix the sign-in for /)
  const shelved = await work.sessionsSearch({ v: 1, query: 'sign-in', archived: true })
  assert.deepEqual(shelved.hits.map(hit => hit.id), [`${RT}:shelved`], 'archived means archived only, and a Team is not in that list')
})

test('a match counts only where its words survive redaction, and tool output is never searched', async t => {
  const work = await desk(t)
  assert.deepEqual((await work.sessionsSearch({ v: 1, query: 'dev@example' })).hits, [], 'an address is not found through the address')
  assert.deepEqual((await work.sessionsSearch({ v: 1, query: SECRET.slice(0, 10) })).hits, [], 'nor a key through the key')
  // The secret's own letters match the first message, which redaction hides; the next message says them openly.
  const later = await work.sessionsSearch({ v: 1, query: 'abcdefghij' })
  assert.deepEqual(later.hits.map(hit => [hit.id, hit.role, hit.line]), [[`${RT}:mine`, 'agent', 'abcdefghijklmnop is the label we chose for the sign-in banner']])
  assert.deepEqual((await work.sessionsSearch({ v: 1, query: 'never searched' })).hits, [])
  // Within one message too: the address hides the first match, and the next line says the words openly.
  const lines = await work.sessionsSearch({ v: 1, query: 'ops-lead' })
  assert.deepEqual(lines.hits.map(hit => [hit.id, hit.line]), [[`${RT}:lines`, 'Then ask the ops-lead to review']])
})

test('a match counts only in words a person can read, never in what redaction put in their place', async t => {
  const work = await desk(t)
  // "red" is inside a key in one conversation and a readable word beside a key in the other.
  const red = await work.sessionsSearch({ v: 1, query: 'red' })
  assert.deepEqual(red.hits.map(hit => [hit.id, hit.line, hit.line.slice(hit.start, hit.end)]), [[`${RT}:beside`, 'The red build used … today', 'red']])
  // The hidden value happens to begin with the mark redaction leaves, so the query matches only that mark.
  assert.deepEqual((await work.sessionsSearch({ v: 1, query: 'token=…' })).hits, [], 'the mark redaction leaves is not something the conversation said')
  // A plain value with more words after it may go on, so the rest of that line is hidden with it; the words before it still count.
  assert.deepEqual((await work.sessionsSearch({ v: 1, query: 'token=' })).hits.map(hit => hit.line), ['The token=…'], 'the readable words before it still count')
  assert.deepEqual((await work.sessionsSearch({ v: 1, query: 'stays put' })).hits, [])
})

test('a value the thread hides as a whole message stays hidden when one of its lines matches', async t => {
  const work = await desk(t)
  // The quoted value runs over two lines; the thread hides all of it, so its second line is not readable on its own.
  assert.deepEqual((await work.sessionsSearch({ v: 1, query: 'orchid-value' })).hits, [])
  assert.deepEqual((await work.sessionsSearch({ v: 1, query: 'orchid' })).hits.map(hit => [hit.id, hit.line]), [[`${RT}:quoted`, 'Water the orchid on Friday']],
    'the conversation is still found by the words it shows')
  // What follows a hidden value on its line is hidden with it, here as in the thread.
  assert.deepEqual((await work.sessionsSearch({ v: 1, query: 'is set' })).hits, [])
  assert.deepEqual((await work.sessionsSearch({ v: 1, query: 'password' })).hits.map(hit => hit.line), ['password=…'])
})

test('a long line is cut around its match, and a full page or the clock says the search stopped short', async t => {
  const work = await desk(t)
  const [hit] = (await work.sessionsSearch({ v: 1, query: 'rare needle' })).hits
  assert.ok(hit)
  assert.ok(hit.line.length <= 142, `${hit.line.length}`)
  assert.ok(hit.line.startsWith('…') && hit.line.endsWith('…'))
  assert.equal(hit.line.slice(hit.start, hit.end), 'rare needle')
  const one = await work.sessionsSearch({ v: 1, query: 'sign-in', limit: 1 })
  assert.equal(one.hits.length, 1)
  assert.equal(one.complete, false)
  let clock = 0
  const slow = await desk(t, { now: () => (clock += 2_000) })
  const late = await slow.sessionsSearch({ v: 1, query: 'sign-in' })
  assert.equal(late.complete, false, 'out of time, it answers with what it has rather than hold the phone')
  assert.ok(late.hits.length < 2)
})

test('a desk without the transcript store answers with nothing found, not an error', async t => {
  const work = await desk(t, { transcripts: undefined })
  assert.deepEqual(await work.sessionsSearch({ v: 1, query: 'sign-in' }), { v: 1, hits: [], complete: true })
})

test('an expired search reports that there may be more even when SQLite returns no matching row', async t => {
  let clockReads = 0
  const work = await desk(t, { now: () => clockReads++ === 0 ? 0 : 3_001 })
  assert.deepEqual(await work.sessionsSearch({ v: 1, query: 'quartzmissing' }), { v: 1, hits: [], complete: false })
})

test('the host answers a phone search from its own transcripts', async t => {
  const root = tempDir('hd-phone-search-host-')
  const runtime = new FakeRuntime({})
  const store = new TranscriptStore(join(root, 'transcripts'))
  store.record(conversation('mine', [said('u1', 'Fix the sign-in page')], runtime.info.id))
  store.record(conversation('other', [said('u1', 'Nothing to see')], runtime.info.id))
  await store.flush()
  await store.close()
  // The price catalogue the ledger would otherwise fetch from the network: cached, fresh and empty.
  await mkdir(join(root, 'cache'), { recursive: true })
  await writeFile(join(root, 'cache', 'model-pricing.json'), JSON.stringify({ fetchedAt: Date.now(), catalogue: {} }))
  const host = new Host({ state: new StateStore(join(root, 'state.json')), logger: silent, builtinAgents: join(root, 'agents'), libraryHome: join(root, 'library') })
  host.register(runtime)
  await host.start()
  t.after(() => host.dispose())
  const found = await host.call('phone/sessions/search', { v: 1, query: 'sign-in' })
  assert.deepEqual(found.hits.map(hit => [hit.id, hit.kind, hit.line]), [[`${runtime.info.id}:mine`, 'session', 'Fix the sign-in page']])
  assert.equal(found.complete, true)
})
