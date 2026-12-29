import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { COMPACTION_NOTICE, deskContextContent, itemId, sessionId, turnId, wrapContext, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { TranscriptDatabase } from '../src/transcript-database.js'
import { TranscriptStore } from '../src/transcripts.js'
import { adoptNativeReplay, HISTORY_DIFFERS, replayCoversPeople } from '../src/adopt-replay.js'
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

test('a complete replay is never adopted mid-turn, and is once the turn ends', async t => {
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
  // The next full replay is adopted.
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: native() } })
  assert.equal(held.transcriptIncomplete, false)
  assert.deepEqual(words(held.session.turns), adoptedWords)
  const read = await host.call('session/read', { runtime: runtime.info.id, sessionId: created.id }) as Session
  assert.notEqual(read.historyPending, true)
  assert.deepEqual(words(read.turns), adoptedWords)
  await flush()
  assert.deepEqual(words(storedTurns(dir, runtime, created.id)), adoptedWords)
})

test('a complete replay missing an ask the desk holds is adopted around it', async t => {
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
  const without = adoptNativeReplay({ ...read, turns: [turn('n2', [ask('n-u2', 'next ask')])] }, { turns: held })
  assert.deepEqual(without?.turns.map(one => [String(one.id), one.items.map(item => String(item.id))]), [
    ['notice:start', ['before-all']],
    ['one', ['carry', 'u1', 'a1', 'after-1']],
    ['n2', ['n-u2', 'orphan-note']],
  ], 'an ask it lacks keeps its turn')
})

test('an ask is the same ask when the replay counts a stop as a turn and hands its context back beside the words', () => {
  const runtime = makeRuntime(true)
  const base: Session = { ...new FakeSession(runtime, sessionId('stopped'), { cwd: '/synthetic', model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const stopped = { label: 'Where the stopped reply ended', text: 'The reply stopped after the second step.' }
  const sent: AgentItem = { id: itemId('turn-2-user'), type: 'userMessage', content: [deskContextContent(wrapContext(stopped.label, stopped.text)), { type: 'text', text: 'Continue', deskContext: { prefixLength: 0 } }] }
  const held: Turn[] = [
    turn('turn-1', [ask('turn-1-user', 'Mend the login'), answer('a1', 'Reading it.')]),
    turn('turn-2', [sent, answer('a2', 'Done.')]),
    turn('turn-3', [ask('turn-3-user', 'Good work'), answer('a3', 'Thank you.')]),
  ]
  const replay = (last: string): Session => ({ ...base, turns: [
    turn('turn-1', [ask('turn-1-user', 'Mend the login'), answer('n1', 'Reading it.')]),
    turn('turn-2', [{ id: itemId('turn-2-notice'), type: 'notice', text: 'Interrupted' }]),
    turn('turn-3', [{ id: itemId('turn-3-user'), type: 'userMessage', content: [{ type: 'text', text: 'Continue' }], context: [stopped] }, answer('n2', 'Done.')]),
    turn('turn-4', [ask('turn-4-user', last), answer('n3', 'Thank you.')]),
    turn('turn-5', [ask('turn-5-user', 'Now the logout'), answer('n4', 'Mended.')]),
  ] })
  const adopted = adoptNativeReplay(replay('Good work'), { turns: held })
  assert.ok(adopted, 'the later turns are not held aside')
  assert.deepEqual(adopted.turns.map(one => String(one.id)), ['turn-1', 'turn-2', 'turn-3', 'turn-4', 'turn-5'])
  const resumed = adopted.turns[2]!.items[0]!
  assert.ok(resumed.type === 'userMessage' && sent.type === 'userMessage')
  assert.deepEqual([resumed.id, resumed.content, resumed.context], [itemId('turn-3-user'), sent.content, undefined], 'what the desk sent is kept as it was sent')
  const other = words(adoptNativeReplay(replay('Good job'), { turns: held })!.turns)
  assert.ok(other.some(text => text.includes('Good job')) && other.some(text => text.includes('Good work')), 'other words are still another ask, and both stay')
})

test('an ask saved with its spacing closed up is the ask the agent has as it was typed', () => {
  const runtime = makeRuntime(true)
  const base: Session = { ...new FakeSession(runtime, sessionId('spaced'), { cwd: '/synthetic', model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const typed = 'Use this:\n\n\n  if (a) {\n    b()\n  }\n\nname    kind\nid      number'
  const held = [turn('turn-1', [ask('turn-1-user', typed.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n')), answer('a1', 'Used.')])]
  const adopted = adoptNativeReplay({ ...base, turns: [turn('turn-1', [ask('turn-1-user', typed), answer('n1', 'Used.')])] }, { turns: held })
  assert.ok(adopted)
  assert.deepEqual(words(adopted.turns), [typed, 'Used.'], 'as it was typed')
})

test('a standing order the replay counts one turn later stays an order, once, and never takes the place of an ask', () => {
  const runtime = makeRuntime(true)
  const base: Session = { ...new FakeSession(runtime, sessionId('orders'), { cwd: '/synthetic', model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const order = (id: string, text: string, kind?: string): AgentItem => ({ id: itemId(id), type: 'notice', text, ...(kind ? { kind } : {}) })
  const held: Turn[] = [
    turn('turn-1', [order('turn-1-user', 'You review a change.', 'agentBrief'), answer('a1', 'Ready.')]),
    turn('turn-2', [order('turn-2-user', 'Card 1 is yours.'), answer('a2', 'Reading.')]),
    turn('turn-3', [order('turn-3-user', 'Card 2 is yours.'), answer('a3', 'Reviewed.')]),
  ]
  const read: Session = { ...base, turns: [
    turn('turn-1', [order('turn-1-notice', 'Interrupted')]),
    turn('turn-2', [ask('turn-2-user', 'You review a change.'), answer('n1', 'Ready.')]),
    turn('turn-3', [ask('turn-3-user', 'Card 1 is yours.'), answer('n2', 'Reading.')]),
    turn('turn-4', [ask('turn-4-user', 'Card 2 is yours.'), answer('n3', 'Reviewed.')]),
    turn('turn-5', [ask('turn-5-user', 'What did you find?'), answer('n4', 'Nothing.')]),
  ] }
  const adopted = adoptNativeReplay(read, { turns: held })
  assert.ok(adopted)
  assert.deepEqual(words(adopted.turns), ['notice: Interrupted', 'notice: You review a change.', 'Ready.', 'notice: Card 1 is yours.', 'Reading.',
    'notice: Card 2 is yours.', 'Reviewed.', 'What did you find?', 'Nothing.'])
})

test('words the person typed stay theirs when a line of the desk says the same', () => {
  const runtime = makeRuntime(true)
  const base: Session = { ...new FakeSession(runtime, sessionId('same-words'), { cwd: '/synthetic', model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const line = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'notice', text })
  const held: Turn[] = [
    turn('turn-1', [line('turn-1-user', 'Go on'), answer('a1', 'Going on.')]),
    turn('turn-2', [line('turn-2-notice', 'Interrupted')]),
    turn('turn-3', [ask('turn-3-user', 'Go on'), answer('a3', 'Done.')]),
  ]
  const read: Session = { ...base, turns: [
    turn('turn-1', [ask('turn-1-user', 'Go on'), answer('n1', 'Going on.')]),
    turn('turn-2', [line('turn-2-notice', 'Interrupted')]),
    turn('turn-3', [ask('turn-3-user', 'Go on'), answer('n3', 'Done.')]),
    turn('turn-4', [ask('turn-4-user', 'Interrupted'), answer('n4', 'By whom?')]),
    turn('turn-5', [ask('turn-5-user', 'Go on'), answer('n5', 'Done again.')]),
  ] }
  const adopted = adoptNativeReplay(read, { turns: held })
  assert.ok(adopted)
  assert.deepEqual(words(adopted.turns), ['notice: Go on', 'Going on.', 'notice: Interrupted', 'Go on', 'Done.', 'Interrupted', 'By whom?', 'Go on', 'Done again.'])
})

test('a person\'s ask and an order of the same words stay whose they are when the replay counts one turn more', () => {
  const runtime = makeRuntime(true)
  const base: Session = { ...new FakeSession(runtime, sessionId('same-words-moved'), { cwd: '/synthetic', model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const held: Turn[] = [
    turn('turn-1', [ask('turn-1-user', 'Run the tests.'), answer('a1', 'They pass.')]),
    turn('turn-2', [{ id: itemId('turn-2-user'), type: 'notice', text: 'Run the tests.' }, answer('a2', 'They still pass.')]),
  ]
  const read: Session = { ...base, turns: [
    turn('turn-1', [{ id: itemId('turn-1-notice'), type: 'notice', text: 'Interrupted' }]),
    turn('turn-2', [ask('turn-2-user', 'Run the tests.'), answer('n1', 'They pass.')]),
    turn('turn-3', [ask('turn-3-user', 'Run the tests.'), answer('n2', 'They still pass.')]),
  ] }
  const adopted = adoptNativeReplay(read, { turns: held })
  assert.ok(adopted)
  assert.deepEqual(words(adopted.turns), ['notice: Interrupted', 'Run the tests.', 'They pass.', 'notice: Run the tests.', 'They still pass.'])
})

test('an ask that opens like an agent\'s summary is not taken for one the replay does not name', () => {
  const runtime = makeRuntime(true)
  const base: Session = { ...new FakeSession(runtime, sessionId('like-a-summary'), { cwd: '/synthetic', model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const typed = 'This session is being continued from a previous conversation. Please compare the two summaries.'
  const named: AgentItem = { id: itemId('named'), type: 'notice', text: COMPACTION_NOTICE }
  const read = (...first: AgentItem[]): Session => ({ ...base, turns: [turn('turn-1', [...first, ask('turn-1-user', 'Which file changed?'), answer('n1', 'None.')])] })
  const held = (...first: AgentItem[]) => [turn('turn-1', [...first, ask('turn-1-user', typed), answer('a1', 'They agree.')])]
  const keeps = (record: Session, desk: { turns: Turn[] }) => words(adoptNativeReplay(record, desk)!.turns).includes(typed)
  assert.ok(keeps(read(), { turns: held() }))
  assert.equal(replayCoversPeople(read(), [{ turns: [] }], [ask('turn-1-user', typed)]), false)
  assert.ok(keeps(read(named), { turns: held(named) }), 'the desk has that one already')
  const later = (...items: AgentItem[]): Session => ({ ...base, turns: [turn('turn-2', [...items, ask('turn-2-user', 'Keep working.'), answer('n2', 'Working.'), { ...named, id: itemId('later') }])] })
  const both = (...first: AgentItem[]) => ({ turns: [...held(...first), turn('turn-2', [ask('turn-2-user', 'Keep working.'), answer('a2', 'Working.')])] })
  assert.ok(keeps(later(), both()), 'one the replay names after the next ask stands for something else')
  assert.ok(keeps(later(named), both(named)), 'also beside one the desk has')
  assert.ok(adoptNativeReplay({ ...base, turns: [turn('turn-1', [ask('turn-1-user', typed), answer('n1', 'They agree.')])] }, { turns: held() }), 'and is itself where the replay has it')
})

test('the context the desk sent goes back around the words as they were typed', () => {
  const runtime = makeRuntime(true)
  const base: Session = { ...new FakeSession(runtime, sessionId('spaced-context'), { cwd: '/synthetic', model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const typed = 'Keep this:\n\n    x =  1', git = wrapContext('Git', 'On branch main.')
  const held: Turn[] = [turn('turn-1', [{ id: itemId('turn-1-user'), type: 'userMessage',
    content: [{ type: 'text', text: `${git}\n\nKeep this:\n x = 1`, deskContext: { prefixLength: git.length } }] }, answer('a1', 'Kept.')])]
  const adopted = adoptNativeReplay({ ...base, turns: [turn('turn-9', [
    { id: itemId('turn-9-user'), type: 'userMessage', content: [{ type: 'text', text: typed }], context: [{ label: 'Git', text: 'On branch main.' }] }, answer('n1', 'Kept.')])] }, { turns: held })
  assert.ok(adopted)
  const kept = adopted.turns[0]!.items[0]!
  assert.ok(kept.type === 'userMessage')
  assert.deepEqual([kept.content, kept.context], [[{ type: 'text', text: `${git}\n\n${typed}`, deskContext: { prefixLength: git.length } }], undefined])
  // Words in two parts, and an indent the desk's copy lost while its number stayed.
  const again = (id: string, content: Extract<AgentItem, { type: 'userMessage' }>['content'], said: string) => {
    const one = adoptNativeReplay({ ...base, turns: [turn('turn-1', [{ id: itemId(id), type: 'userMessage', content: [{ type: 'text', text: said }], context: [{ label: 'Git', text: 'On branch main.' }] }])] },
      { turns: [turn('turn-1', [{ id: itemId('turn-1-user'), type: 'userMessage', content }])] })!.turns[0]!.items[0]!
    return one.type === 'userMessage' ? one.content : null
  }
  const context = deskContextContent(git), plain = (text: string) => ({ type: 'text' as const, text, deskContext: { prefixLength: 0 } })
  assert.deepEqual(again('turn-9-user', [context, plain('Use this:'), plain(' x = 1')], 'Use this:\n\n    x =  1'), [context, plain('Use this:\n\n    x =  1')])
  assert.deepEqual(again('turn-1-user', [context, plain('x = 1')], '    x = 1'), [context, plain('    x = 1')])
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

for (const numbered of ['the same', 'otherwise'] as const) test(`a copy that saved the agent's summary as an ask takes the replay that names it, with turns numbered ${numbered}`, async t => {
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
  const shown = ['first ask', 'first answer', ...(numbered === 'otherwise' ? ['notice: Interrupted'] : []), 'notice: Continued from a previous conversation', 'second answer', 'third ask', 'third answer', 'fourth ask', 'fourth answer']
  assert.deepEqual(words(read.turns), shown)
  await after.dispose()
  assert.deepEqual(words(storedTurns(dir, next, sid)), shown)
})
