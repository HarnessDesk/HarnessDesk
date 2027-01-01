import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { itemId, sessionId, turnId, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { TranscriptDatabase } from '../src/transcript-database.js'
import { TranscriptStore } from '../src/transcripts.js'
import { HISTORY_DIFFERS } from '../src/adopt-replay.js'
import { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'

/*
 * What an agent's whole record goes on with stands behind the desk's copy, and
 * is saved (decisions, 2026-12-30). A desk lost a conversation's later turns
 * once: a replay it could not reconcile with its saved copy was held aside in
 * memory only, a restart dropped it, and reopening set the same copy aside again.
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

test('what a whole record goes on with is added behind the desk\'s copy and saved', async t => {
  const dir = await scratch(t, 'live')
  const runtime = makeRuntime(true), host = await makeHost(t, dir, runtime)
  const { created, held, flush } = await heldConversation(t, host, runtime, dir)
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: native() } })
  assert.equal(held.transcriptIncomplete, false, 'not quarantined')
  assert.deepEqual(words(held.session.turns), adoptedWords, 'the desk\'s copy, and the third turn behind it')
  assert.deepEqual(held.session.turns.slice(0, 2), saved(), 'turn by turn as it was')
  const read = await host.call('session/read', { runtime: runtime.info.id, sessionId: created.id }) as Session
  assert.notEqual(read.historyPending, true)
  assert.deepEqual(words(read.turns), adoptedWords)
  await flush()
  assert.deepEqual(words(storedTurns(dir, runtime, created.id)), adoptedWords, 'saved through the transcript store')
})

test('the same replay from a runtime without a complete replay leaves the desk\'s copy, which goes on being saved', async t => {
  const dir = await scratch(t, 'lossy')
  const runtime = makeRuntime(false), host = await makeHost(t, dir, runtime)
  const { created, held, flush } = await heldConversation(t, host, runtime, dir)
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: native() } })
  const shown = [...savedWords, `notice: ${HISTORY_DIFFERS.message}`]
  assert.equal(held.transcriptIncomplete, false)
  assert.deepEqual(words(held.session.turns), shown)
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: native() } })
  assert.deepEqual(words(held.session.turns), shown, 'said once')
  const read = await host.call('session/read', { runtime: runtime.info.id, sessionId: created.id }) as Session
  assert.notEqual(read.historyPending, true)
  await flush()
  assert.deepEqual(words(storedTurns(dir, runtime, created.id)), shown)
})

test('nothing of a whole record is added while a turn runs, nor once it has ended and the desk has it', async t => {
  const dir = await scratch(t, 'running')
  const runtime = makeRuntime(true), host = await makeHost(t, dir, runtime)
  const { created, held, flush } = await heldConversation(t, host, runtime, dir)
  const running = turn('three', [ask('u3', 'third ask')], { status: 'inProgress' })
  runtime.emit({ type: 'turn/started', sessionId: created.id, turn: running })
  assert.equal(held.running.has(turnId('three')), true)
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: native() } })
  assert.equal(held.transcriptIncomplete, false, 'and the turn goes on being saved')
  assert.deepEqual(words(held.session.turns), [...savedWords, 'third ask'])
  runtime.emit({ type: 'item/completed', sessionId: created.id, turnId: running.id, item: answer('a3', 'third answer') })
  runtime.emit({ type: 'turn/completed', sessionId: created.id, turn: { ...running, status: 'completed', items: [ask('u3', 'third ask'), answer('a3', 'third answer')] } })
  assert.equal(held.running.size, 0)
  // The next whole record says nothing the desk has not.
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: native() } })
  assert.equal(held.transcriptIncomplete, false)
  assert.deepEqual(words(held.session.turns), adoptedWords)
  const read = await host.call('session/read', { runtime: runtime.info.id, sessionId: created.id }) as Session
  assert.notEqual(read.historyPending, true)
  assert.deepEqual(words(read.turns), adoptedWords)
  await flush()
  assert.deepEqual(words(storedTurns(dir, runtime, created.id)), adoptedWords)
})

test('an ask the whole record lacks stays where it is, and what is new is added behind', async t => {
  const dir = await scratch(t, 'missing')
  const runtime = makeRuntime(true), host = await makeHost(t, dir, runtime)
  const { created, held, flush } = await heldConversation(t, host, runtime, dir)
  const thinner = native().filter(one => one.id !== turnId('native-2'))
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: thinner } })
  assert.equal(held.transcriptIncomplete, false)
  assert.deepEqual(words(held.session.turns), adoptedWords)
  await flush()
  assert.deepEqual(words(storedTurns(dir, runtime, created.id)), adoptedWords)
})

for (const announces of [true, false]) test(`a retained body older than the agent's record has the rest of it behind after a restart (${announces ? 'announced' : 'silent'} read)`, async t => {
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
  assert.deepEqual(words(storedTurns(dir, next, sid)), adoptedWords, 'a second restart starts from all of it')
})

test('a released body older than the agent\'s record gets the rest of it when the replay rehydrates it', async t => {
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

test('what an unsaved copy alone has is protected, until it is in the desk\'s copy or behind it', async t => {
  const dir = await scratch(t, 'unsaved')
  const runtime = makeRuntime(true), host = await makeHost(t, dir, runtime)
  const { created, held, flush } = await heldConversation(t, host, runtime, dir)
  const pendingBodies = TranscriptStore.prototype.pendingBodies
  const lost = turn('lost', [ask('lost-user', 'only in memory'), answer('lost-a1', 'and its answer')])
  const mock = t.mock.method(TranscriptStore.prototype, 'pendingBodies', function (this: TranscriptStore, ...args: Parameters<typeof pendingBodies>) {
    return [...pendingBodies.apply(this, args), { ...created, itemsLoaded: true, turns: [...saved(), lost] }]
  })
  const announce = (turns: Turn[]) => runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns } })
  announce(native())
  mock.mock.restore()
  assert.equal(held.transcriptIncomplete, true, 'set aside')
  assert.deepEqual(words(held.session.turns), savedWords, 'and the desk\'s copy is what is shown')
  announce(native())
  assert.equal(held.transcriptIncomplete, true, 'also where the record has something new')
  assert.deepEqual(words(storedTurns(dir, runtime, created.id)), savedWords)
  announce([...native(), turn('native-4', [ask('n-u4', 'only in memory'), answer('n-a4', 'and its answer')])])
  assert.equal(held.transcriptIncomplete, false)
  const all = [...adoptedWords, 'only in memory', 'and its answer']
  assert.deepEqual(words(held.session.turns), all)
  await flush()
  assert.deepEqual(words(storedTurns(dir, runtime, created.id)), all, 'and it is saved again')
})

test('a body that a backup put in the store since is the one that stays', async t => {
  const dir = await scratch(t, 'backup')
  const runtime = makeRuntime(true), host = await makeHost(t, dir, runtime)
  const { created, flush } = await heldConversation(t, host, runtime, dir)
  let store!: TranscriptStore
  const settled = TranscriptStore.prototype.flush
  t.mock.method(TranscriptStore.prototype, 'flush', function (this: TranscriptStore) { store = this; return settled.call(this) })
  await flush()
  const [kept] = await store.exportAll(), data = kept!.data as { savedAt: number; turns: Turn[] }
  const elsewhere = turn('elsewhere', [ask('e-u', 'asked on the other desk'), answer('e-a', 'and answered')])
  assert.equal(await store.importOne(kept!.runtime, kept!.id, { ...data, savedAt: Date.now() + 1_000, turns: [...data.turns, elsewhere] }), 'restored')
  runtime.readSession = async () => ({ ...created, itemsLoaded: true, turns: native() })
  const all = [...savedWords, 'asked on the other desk', 'and answered', 'third ask', 'third answer']
  assert.deepEqual(words((await host.call('session/read', { runtime: runtime.info.id, sessionId: created.id }) as Session).turns), all)
  await host.dispose()
  assert.deepEqual(words(storedTurns(dir, runtime, created.id)), all, 'and what the agent has more is saved as the desk quits')
  // The record is shorter the next time.
  const next = makeRuntime(true), again = await makeHost(t, dir, next)
  next.readSession = async () => ({ ...created, itemsLoaded: true, turns: native().slice(0, 2) })
  assert.deepEqual(words((await again.call('session/read', { runtime: next.info.id, sessionId: created.id }) as Session).turns), all)
})

test('a chat the desk has no more of than a line of its own is shown from the whole record', async t => {
  const dir = await scratch(t, 'line')
  const runtime = makeRuntime(true), host = await makeHost(t, dir, runtime)
  const created = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as Session
  runtime.emit({ type: 'notice', class: 'conversation', level: 'warning', sessionId: created.id, message: 'A server did not start.' })
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: native() } })
  const shown = words(host.registry.get(runtime.info.id, created.id)!.session.turns)
  assert.deepEqual(shown.filter(text => !text.startsWith('notice')), words(native()))
  assert.deepEqual(shown.filter(text => text.startsWith('notice')), ['notice: A server did not start.'], 'beside the line')
})

for (const complete of [true, false]) test(`a ${complete ? 'whole' : 'lossy'} record announced while a turn runs ${complete ? 'changes nothing' : 'stops nothing'}`, async t => {
  const dir = await scratch(t, 'picture'), runtime = makeRuntime(complete), host = await makeHost(t, dir, runtime)
  const created = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as Session
  const picture: AgentItem = { id: itemId('u3'), type: 'userMessage', content: [{ type: 'image', url: 'data:image/png;base64,CAT' }] }
  const before = [turn('t1', [ask('u1', 'first'), answer('a1', 'one')]), turn('t2', [answer('a2', 'I went on by myself.')]), turn('t3', [picture, answer('a3', 'A cat.')])]
  const running = turn('t4', [ask('u4', 'and now?')], { status: 'inProgress' })
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: before } })
  runtime.emit({ type: 'turn/started', sessionId: created.id, turn: running })
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: [before[0]!, before[2]!, running] } })
  const { session } = host.registry.get(runtime.info.id, created.id)!
  if (complete) assert.deepEqual(session.turns, [...before, running])
  else assert.deepEqual(['first', 'one', 'A cat.', 'and now?'].filter(text => !words(session.turns).includes(text)), [])
})

for (const more of [true, false]) test(`resuming a chat ${more ? 'that its agent went on with makes it as young as that' : 'as it was makes it no younger'}`, async t => {
  const dir = await scratch(t, 'dates'), sid = sessionId('dates')
  const first = makeRuntime(true), before = await makeHost(t, dir, first)
  const base: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), createdAt: 10, updatedAt: 100, itemsLoaded: true }
  first.emit({ type: 'session/started', session: { ...base, turns: saved() } })
  await before.dispose()
  const next = makeRuntime(true), after = await makeHost(t, dir, next)
  const record: Session = { ...base, createdAt: 999, updatedAt: 999, turns: native().slice(0, more ? 3 : 2) }
  next.resumeSession = async () => {
    const live = new FakeSession(next, sid, { cwd: dir, model: 'fake-1' }, {})
    next.sessions.set(sid, live); next.emit({ type: 'session/started', session: structuredClone(record) })
    return live
  }
  next.readSession = async () => structuredClone(record)
  const opened = await after.call('session/resume', { runtime: next.info.id, sessionId: sid, reading: true }) as Session
  assert.deepEqual([opened.createdAt, opened.updatedAt], [10, more ? 999 : 100])
  await after.dispose()
  const db = new DatabaseSync(join(dir, 'sessions.sqlite'), { readOnly: true })
  try { assert.deepEqual({ ...db.prepare('SELECT created_at,updated_at FROM sessions WHERE id=?').get(sid) }, { created_at: 10, updated_at: more ? 999 : 100 }, 'and in the list') } finally { db.close() }
})

test('a Team seat whose orders come back with a plugin\'s context keeps being saved after a restart', async t => {
  const dir = await scratch(t, 'seat')
  const sid = sessionId('seat-session')
  const order = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'notice', text })
  const git = { label: 'Git', text: 'Branch: main' }
  const orders = ['You review a change.', 'Card 1 is yours.'] as const
  const held = [turn('t1', [order('i1', orders[0]), answer('a1', 'Ready.')]), turn('t2', [order('i2', orders[1]), answer('a2', 'Reviewed.')])]
  const first = makeRuntime(false)
  const before = await makeHost(t, dir, first)
  const base: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  first.emit({ type: 'session/started', session: { ...base, turns: held } })
  await before.dispose()
  // The agent has every message as one a person sent, with the context a plugin put in front of it.
  const told = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'userMessage', content: [{ type: 'text', text }], context: [git] })
  const replay: Session = { ...base, turns: [turn('t1', [told('i1', orders[0]), answer('a1', 'Ready.')]), turn('t2', [told('i2', orders[1]), answer('a2', 'Reviewed.')])] }
  const next = makeRuntime(false)
  next.readSession = async () => { next.emit({ type: 'session/started', session: replay }); return structuredClone(replay) }
  const after = await makeHost(t, dir, next)
  const read = await after.call('session/read', { runtime: next.info.id, sessionId: sid }) as Session
  assert.notEqual(read.historyPending, true, 'the copies agree')
  assert.deepEqual(words(read.turns), ['notice: You review a change.', 'Ready.', 'notice: Card 1 is yours.', 'Reviewed.'])
  const later = turn('t3', [ask('i3', 'What did you find?'), answer('a3', 'Nothing.')])
  next.emit({ type: 'turn/started', sessionId: sid, turn: { ...later, status: 'inProgress', items: [] } })
  for (const item of later.items) next.emit({ type: 'item/completed', sessionId: sid, turnId: later.id, item })
  next.emit({ type: 'turn/completed', sessionId: sid, turn: later })
  await after.dispose()
  assert.deepEqual(words(storedTurns(dir, next, sid)).slice(-2), ['What did you find?', 'Nothing.'], 'a turn after the restart is saved')
})

for (const numbered of ['the same', 'otherwise'] as const) test(`a copy that saved the agent's summary as an ask stays as it is, with turns numbered ${numbered}`, async t => {
  const dir = await scratch(t, 'summary')
  const sid = sessionId('summary-session')
  const summary = 'This session is being continued from a previous conversation that ran out of context.\n\nSummary:\n1. Primary Request…'
  const id = (n: number, part: string): string => `turn-${numbered === 'otherwise' && n > 1 ? n + 1 : n}-${part}`
  const held = [
    turn('turn-1', [ask('turn-1-user', 'first ask'), answer('a1', 'first answer')]),
    turn('turn-2', [ask('turn-2-user', summary), answer('a2', 'second answer')]),
    turn('turn-3', [ask('turn-3-user', 'third ask'), answer('a3', 'third answer')]),
  ]
  const first = makeRuntime(true)
  const before = await makeHost(t, dir, first)
  const base: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  first.emit({ type: 'session/started', session: { ...base, turns: held } })
  await before.dispose()
  const replay: Session = { ...base, turns: [
    turn('turn-1', [ask('turn-1-user', 'first ask'), answer('a1', 'first answer')]),
    ...(numbered === 'otherwise' ? [turn('turn-2', [{ id: itemId('turn-2-notice'), type: 'notice' as const, text: 'Interrupted' }])] : []),
    turn(`turn-${id(2, '').split('-')[1]}`, [{ id: itemId(id(2, 'notice')), type: 'notice', text: 'Continued from a previous conversation' }, answer('a2', 'second answer')]),
    turn(`turn-${id(3, '').split('-')[1]}`, [ask(id(3, 'user'), 'third ask'), answer('a3', 'third answer')]),
    turn(`turn-${id(4, '').split('-')[1]}`, [ask(id(4, 'user'), 'fourth ask'), answer('a4', 'fourth answer')]),
  ] }
  const next = makeRuntime(true)
  next.readSession = async () => { next.emit({ type: 'session/started', session: replay }); return structuredClone(replay) }
  const after = await makeHost(t, dir, next)
  const read = await after.call('session/read', { runtime: next.info.id, sessionId: sid }) as Session
  assert.notEqual(read.historyPending, true, 'the summary is no ask the replay has to hold')
  const shown = ['first ask', 'first answer', summary, 'second answer', 'third ask', 'third answer', 'fourth ask', 'fourth answer']
  assert.deepEqual(words(read.turns), shown)
  await after.dispose()
  assert.deepEqual(words(storedTurns(dir, next, sid)), shown)
})
