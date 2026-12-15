import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { itemId, sessionId, turnId, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { TranscriptDatabase } from '../src/transcript-database.js'
import { TranscriptStore } from '../src/transcripts.js'
import { adoptNativeReplay } from '../src/adopt-replay.js'
import { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'

/*
 * The agent's complete record wins a replay conflict (decisions, 2026-12-12).
 * A desk lost a conversation's later turns: an agent replay it could not
 * reconcile with its saved copy was held aside in memory only, a restart
 * dropped it, and reopening quarantined the stale copy again.
 */

const ask = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'userMessage', content: [{ type: 'text', text }] })
const answer = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'assistantMessage', text })
const thought = (id: string): AgentItem => ({ id: itemId(id), type: 'reasoning', summary: [], content: [] })
const note = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'notice', kind: 'conversation:warning', text })
const turn = (id: string, items: AgentItem[], extra: Partial<Turn> = {}): Turn => ({ id: turnId(id), status: 'completed', items, ...extra })
const words = (turns: readonly Turn[]) => turns.flatMap(one => one.items.flatMap(item => item.type === 'userMessage'
  ? item.content.flatMap(part => part.type === 'text' ? [part.text] : [])
  : item.type === 'assistantMessage' ? [item.text] : item.type === 'notice' ? [`notice: ${item.text}`] : []))

// The desk saw two asks; the second turn's notice exists only on the desk.
// The saved reasoning row is what makes the prose reconciler refuse to guess.
const saved = (): Turn[] => [
  turn('one', [ask('u1', 'first ask'), answer('a1', 'first answer'), thought('r1')], { startedAt: 1_000, completedAt: 2_000, durationMs: 1_000 }),
  turn('two', [ask('u2', 'second ask'), answer('a2', 'second answer'), note('desk-note', 'Kept only on the desk')], { startedAt: 3_000, completedAt: 4_000, durationMs: 1_000 }),
]
// The agent's own record: the same two asks under new ids, plus a third the
// desk never saved.
const native = (): Turn[] => [
  turn('native-1', [ask('n-u1', 'first ask'), answer('n-a1', 'first answer'), thought('n-r1')]),
  turn('native-2', [ask('n-u2', 'second ask'), answer('n-a2', 'second answer')]),
  turn('native-3', [ask('n-u3', 'third ask'), answer('n-a3', 'third answer')]),
]
const adoptedWords = ['first ask', 'first answer', 'second ask', 'second answer', 'notice: Kept only on the desk', 'third ask', 'third answer']
const savedWords = ['first ask', 'first answer', 'second ask', 'second answer', 'notice: Kept only on the desk']

function makeRuntime(complete: boolean): FakeRuntime {
  return new FakeRuntime({ capabilities: complete ? { completeReplay: true } : {} })
}

const hosts = new WeakMap<TestContext, Host[]>()

async function makeHost(t: TestContext, dir: string, runtime: FakeRuntime): Promise<Host> {
  const host = new Host({ logger: silent, state: new StateStore(join(dir, 'state.json')), builtinAgents: dir, catalogRefreshMs: 0, idleStopMs: 0 })
  hosts.get(t)?.push(host)
  host.register(runtime); await host.start()
  return host
}

function storedTurns(dir: string, runtime: FakeRuntime, id: Session['id']): readonly Turn[] {
  const db = new TranscriptDatabase(join(dir, 'sessions.sqlite'))
  try { return db.read(runtime.info.id, id)!.turns } finally { db.close() }
}

async function scratch(t: TestContext, name: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `hd-adopt-${name}-`))
  const started: Host[] = []
  hosts.set(t, started)
  // Every Host this test started is disposed before its folder goes.
  t.after(async () => {
    for (const host of started) await host.dispose().catch(() => {})
    await rm(dir, { recursive: true, force: true })
  })
  return dir
}

/** A held, saved conversation, and the store that saves it. */
async function heldConversation(t: TestContext, host: Host, runtime: FakeRuntime, dir: string) {
  let store: TranscriptStore | undefined
  const record = TranscriptStore.prototype.record
  t.mock.method(TranscriptStore.prototype, 'record', function (this: TranscriptStore, ...args: Parameters<typeof record>) { store = this; return record.apply(this, args) })
  const created = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as Session
  runtime.emit({ type: 'session/started', session: { ...created, turns: saved(), itemsLoaded: true } })
  assert.ok(store); await store.flush()
  assert.deepEqual(words(storedTurns(dir, runtime, created.id)), savedWords, 'the desk copy is saved before the replay')
  return { created, held: host.registry.get(runtime.info.id, created.id)!, flush: () => store!.flush() }
}

test('an unreconcilable complete replay is adopted as the body and saved', async t => {
  const dir = await scratch(t, 'live')
  const runtime = makeRuntime(true), host = await makeHost(t, dir, runtime)
  const { created, held, flush } = await heldConversation(t, host, runtime, dir)
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: native() } })
  assert.equal(held.transcriptIncomplete, false, 'not quarantined')
  assert.deepEqual(words(held.session.turns), adoptedWords, 'the agent record, with the desk-only notice after the ask it followed')
  assert.deepEqual(held.session.turns.map(one => one.id), ['native-1', 'native-2', 'native-3'].map(turnId))
  assert.equal(held.session.turns[0]!.startedAt, 1_000, 'the desk-measured time fills a turn that starts with the same ask')
  const read = await host.call('session/read', { runtime: runtime.info.id, sessionId: created.id }) as Session
  assert.notEqual(read.historyPending, true)
  assert.deepEqual(words(read.turns), adoptedWords)
  await flush()
  assert.deepEqual(words(storedTurns(dir, runtime, created.id)), adoptedWords, 'saved through the transcript store')
})

test('the same replay from a runtime without a complete replay is still quarantined', async t => {
  const dir = await scratch(t, 'lossy')
  const runtime = makeRuntime(false), host = await makeHost(t, dir, runtime)
  const { created, held, flush } = await heldConversation(t, host, runtime, dir)
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: native() } })
  assert.equal(held.transcriptIncomplete, true, 'quarantined, as before')
  assert.deepEqual(words(held.session.turns), savedWords)
  const read = await host.call('session/read', { runtime: runtime.info.id, sessionId: created.id }) as Session
  assert.equal(read.historyPending, true)
  await flush()
  assert.deepEqual(words(storedTurns(dir, runtime, created.id)), savedWords)
})

test('a complete replay is never adopted mid-turn, and is once the turn ends', async t => {
  const dir = await scratch(t, 'running')
  const runtime = makeRuntime(true), host = await makeHost(t, dir, runtime)
  const { created, held, flush } = await heldConversation(t, host, runtime, dir)
  const running = turn('three', [ask('u3', 'third ask')], { status: 'inProgress' })
  runtime.emit({ type: 'turn/started', sessionId: created.id, turn: running })
  assert.equal(held.running.has(turnId('three')), true)
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: native() } })
  assert.equal(held.transcriptIncomplete, true, 'today\'s protection holds while the turn runs')
  assert.deepEqual(words(held.session.turns), [...savedWords, 'third ask'])
  runtime.emit({ type: 'item/completed', sessionId: created.id, turnId: running.id, item: answer('a3', 'third answer') })
  runtime.emit({ type: 'turn/completed', sessionId: created.id, turn: { ...running, status: 'completed', items: [ask('u3', 'third ask'), answer('a3', 'third answer')] } })
  assert.equal(held.running.size, 0)
  // The quarantined conversation's next full replay is adopted and released.
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: native() } })
  assert.equal(held.transcriptIncomplete, false, 'released from quarantine')
  assert.deepEqual(words(held.session.turns), adoptedWords)
  const read = await host.call('session/read', { runtime: runtime.info.id, sessionId: created.id }) as Session
  assert.notEqual(read.historyPending, true)
  assert.deepEqual(words(read.turns), adoptedWords)
  await flush()
  assert.deepEqual(words(storedTurns(dir, runtime, created.id)), adoptedWords)
})

test('a complete replay missing an ask the desk holds is not adopted', async t => {
  const dir = await scratch(t, 'missing')
  const runtime = makeRuntime(true), host = await makeHost(t, dir, runtime)
  const { created, held } = await heldConversation(t, host, runtime, dir)
  const thinner = native().filter(one => one.id !== turnId('native-2'))
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: thinner } })
  assert.equal(held.transcriptIncomplete, true, 'a person message only the desk holds keeps the quarantine')
  assert.deepEqual(words(held.session.turns), savedWords)
})

for (const announces of [true, false]) test(`a retained body older than the agent's record reopens with the record after a restart (${announces ? 'announced' : 'silent'} read)`, async t => {
  const dir = await scratch(t, 'restart')
  const sid = sessionId('restart-session')
  const first = makeRuntime(true)
  const before = await makeHost(t, dir, first)
  const base: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  first.emit({ type: 'session/started', session: { ...base, turns: saved() } })
  await before.dispose()
  assert.deepEqual(words(storedTurns(dir, first, sid)), savedWords)
  const replay: Session = { ...base, turns: native() }
  const next = makeRuntime(true)
  next.readSession = async () => { if (announces) next.emit({ type: 'session/started', session: replay }); return structuredClone(replay) }
  const after = await makeHost(t, dir, next)
  const read = await after.call('session/read', { runtime: next.info.id, sessionId: sid }) as Session
  assert.notEqual(read.historyPending, true, 'not the stale desk copy')
  assert.deepEqual(words(read.turns), adoptedWords)
  await after.dispose()
  assert.deepEqual(words(storedTurns(dir, next, sid)), adoptedWords, 'a second restart starts from the agent\'s history')
})

test('a released body older than the agent\'s record is replaced when the replay rehydrates it', async t => {
  const dir = await scratch(t, 'released')
  const runtime = makeRuntime(true), host = await makeHost(t, dir, runtime)
  const { created, held, flush } = await heldConversation(t, host, runtime, dir)
  await host.call('session/close', { runtime: runtime.info.id, sessionId: created.id })
  assert.equal(held.session.itemsLoaded, false, 'the close released its body')
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: native() } })
  assert.equal(held.transcriptIncomplete, false, 'not quarantined')
  assert.deepEqual(words(held.session.turns), adoptedWords)
  await flush()
  assert.deepEqual(words(storedTurns(dir, runtime, created.id)), adoptedWords)
})

test('host-only rows keep their place, and a row with none is kept at the end', () => {
  const runtime = makeRuntime(true)
  const base: Session = { ...new FakeSession(runtime, sessionId('rows'), { cwd: '/synthetic', model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const carry: AgentItem = { id: itemId('carry'), type: 'carryOn', kind: 'switched', from: { runtime: runtime.info.id, name: 'Fake Runtime' } } as unknown as AgentItem
  const held: Turn[] = [
    turn('notice:start', [note('before-all', 'Before any ask')]),
    turn('one', [carry, ask('u1', 'first ask'), answer('a1', 'first answer'), note('after-1', 'After the first answer')]),
    turn('orphan', [note('orphan-note', 'A turn with no ask')]),
  ]
  const read: Session = { ...base, turns: [turn('n1', [ask('n-u1', 'first ask'), answer('n-a1', 'first answer')]), turn('n2', [ask('n-u2', 'next ask')])] }
  const adopted = adoptNativeReplay(read, { turns: held })
  assert.ok(adopted)
  assert.deepEqual(adopted.turns.map(one => [String(one.id), one.items.map(item => String(item.id))]), [
    ['notice:start', ['before-all']],
    ['n1', ['carry', 'n-u1', 'n-a1', 'after-1', 'orphan-note']],
    ['n2', ['n-u2']],
  ])
  assert.equal(adoptNativeReplay({ ...read, turns: [turn('n2', [ask('n-u2', 'next ask')])] }, { turns: held }), null, 'a missing ask refuses adoption')
})
