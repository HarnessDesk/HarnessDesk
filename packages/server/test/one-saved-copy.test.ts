import assert from 'node:assert/strict'
import { cp, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { itemId, sessionId, turnId, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { TranscriptDatabase } from '../src/transcript-database.js'
import { TranscriptStore } from '../src/transcripts.js'
import { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { silent, until } from './fixtures/harness.js'

/*
 * What the desk has of a chat is decided in one place and saved in one way
 * (decisions, 2026-12-30): whatever comes between a reading and its saving, and
 * whichever way the chat is opened, nothing said in it is gone from the disk.
 */

const ID = sessionId('chat')
const as = (item: object): AgentItem => item as unknown as AgentItem
const ask = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'userMessage', content: [{ type: 'text', text }] })
const answer = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'assistantMessage', text })
const step = (id: string, command: string): AgentItem => as({ id: itemId(id), type: 'command', command, cwd: '/synthetic', origin: 'agent', actions: [], output: 'ok', status: 'completed', exitCode: 0 })
const turn = (id: string, items: AgentItem[], extra: Partial<Turn> = {}): Turn => ({ id: turnId(id), status: 'completed', items, ...extra })
const words = (turns: readonly Turn[]) => turns.map(one => one.items.map(item => item.type === 'userMessage' ? item.content.map(part => part.type === 'text' ? part.text : '').join('')
  : item.type === 'command' ? `$ ${item.command}` : 'text' in item ? item.text : item.type).join(' | '))
/** The same chat as the agent's record has it: under its own numbers, without times. */
const FIRST = turn('turn-1', [ask('turn-1-user', 'Go'), answer('turn-1-a1', 'Started.')]), MORE = turn('turn-2', [ask('turn-2-user', 'And the notes?'), answer('turn-2-a1', 'Written.')])

interface Desk { readonly dir: string; readonly host: Host; readonly runtime: FakeRuntime; readonly store: () => TranscriptStore }
interface Rig { readonly dir: string; launch(at?: string): Promise<Desk> }

/** A chat with `desk` in it, saved. The agent tells `record` of it, and names a file behind it unless `file` is false. */
const rig = async (t: TestContext, desk: Turn[], record: { turns: Turn[] }, { file = true, complete = true } = {}): Promise<Rig> => {
  const root = await mkdtemp(join(tmpdir(), 'hd-one-copy-')), dir = join(root, 'desk'), started: Host[] = [], path = join(root, 'record.jsonl')
  t.after(async () => { for (const host of started) await host.dispose().catch(() => {}); await rm(root, { recursive: true, force: true }) })
  await writeFile(path, 'as it was')
  let last: TranscriptStore | undefined
  const recovering = TranscriptStore.prototype.recoverSaved
  t.mock.method(TranscriptStore.prototype, 'recoverSaved', function (this: TranscriptStore, ...args: Parameters<typeof recovering>) { last = this; return recovering.apply(this, args) })
  const launch = async (at = dir): Promise<Desk> => {
    const runtime = new FakeRuntime({ capabilities: { ...(complete ? { completeReplay: true } : {}), ...(file ? { sourceTranscript: true } : {}) } })
    const told = (): Session => ({ ...new FakeSession(runtime, ID, { cwd: root, model: 'fake-1' }, {}).snapshot(), createdAt: Date.now(), updatedAt: Date.now(), itemsLoaded: true, turns: structuredClone(record.turns) })
    if (file) Object.assign(runtime, { sourceOf: async () => { const { mtimeMs, size } = await stat(path); return { path, mtimeMs, size } } })
    runtime.resumeSession = async () => {
      const live = new FakeSession(runtime, ID, { cwd: root, model: 'fake-1' }, {})
      runtime.sessions.set(ID, live); runtime.emit({ type: 'session/started', session: told() })
      return live
    }
    runtime.readSession = async () => told()
    const host = new Host({ logger: silent, state: new StateStore(join(at, 'state.json')), builtinAgents: at, catalogRefreshMs: 0, idleStopMs: 0 })
    started.push(host); host.register(runtime); await host.start()
    return { dir: at, host, runtime, store: () => last! }
  }
  const { host, runtime } = await launch()
  runtime.emit({ type: 'session/started', session: { ...new FakeSession(runtime, ID, { cwd: root, model: 'fake-1' }, {}).snapshot(), createdAt: 10, updatedAt: 100, itemsLoaded: true, turns: structuredClone(desk) } })
  await host.dispose()
  return { dir, launch }
}
const RUNTIME = new FakeRuntime().info.id, CHAT = { runtime: RUNTIME, sessionId: ID }
const saved = (dir: string): readonly Turn[] => { const db = new TranscriptDatabase(join(dir, 'sessions.sqlite')); try { return db.read(RUNTIME, ID)!.turns } finally { db.close() } }
const savedAt = (dir: string): number => { const db = new DatabaseSync(join(dir, 'sessions.sqlite'), { readOnly: true }); try { return db.prepare('SELECT saved_at FROM sessions WHERE id=?').get(ID)!['saved_at'] as number } finally { db.close() } }
const say = (runtime: FakeRuntime, one: Turn): void => {
  runtime.emit({ type: 'turn/started', sessionId: ID, turn: { ...one, status: 'inProgress', items: [] } })
  for (const item of one.items) runtime.emit({ type: 'item/completed', sessionId: ID, turnId: one.id, item })
  runtime.emit({ type: 'turn/completed', sessionId: ID, turn: one })
}
const LATER = turn('turn-9', [ask('turn-9-user', 'thanks'), answer('turn-9-a1', 'You are welcome.')])
const NO_NET = 'The agent could not reach its service.'

for (const [what, second] of [
  ['a line of the desk’s own that has the number of a message', turn('turn-2', [as({ id: itemId('turn-2-user'), type: 'notice', kind: 'conversation:warning', text: 'The model was changed.' }), ask('turn-2-user', 'Ship it')])],
  ['a failure that also stands in a row of its own', turn('turn-2', [ask('turn-2-user', 'Ship it'), as({ id: itemId('gave-up'), type: 'error', message: NO_NET })], { status: 'failed', error: { message: NO_NET } })],
] as const) test(`a chat that is read again while it is open, its file unchanged, keeps ${what}`, async t => {
  const { dir, launch } = await rig(t, [FIRST, second], { turns: [FIRST, turn('turn-2', [ask('turn-2-user', 'Ship it')])] })
  const { host, runtime } = await launch()
  await host.call('session/resume', CHAT)
  const read = await host.call('session/read', CHAT) as Session
  assert.deepEqual(read.turns, [FIRST, second], 'as it is read')
  say(runtime, LATER)
  await host.dispose()
  assert.deepEqual(saved(dir), [FIRST, second, saved(dir).at(-1)], 'and saved')
  assert.deepEqual(words(saved(dir)).at(-1), 'thanks | You are welcome.')
})

test('a chat that is read while its agent is down, which then no longer says what its record is, stays as it is', async t => {
  const second = turn('turn-2', [as({ id: itemId('turn-2-user'), type: 'notice', kind: 'conversation:warning', text: 'The model was changed.' }), ask('turn-2-user', 'Ship it')])
  const { dir, launch } = await rig(t, [FIRST, second], { turns: [FIRST, turn('turn-2', [ask('turn-2-user', 'Ship it')])] })
  const { host, runtime } = await launch(), able = runtime.info.capabilities as { completeReplay?: boolean; sourceTranscript?: boolean }
  await host.call('session/resume', CHAT)
  runtime.health = () => ({ state: 'unavailable', reason: 'exited', message: 'It stopped.' }) as unknown as ReturnType<FakeRuntime['health']>
  runtime.emit({ type: 'session/detached', sessionId: ID } as Parameters<FakeRuntime['emit']>[0])
  Object.assign(able, { completeReplay: undefined, sourceTranscript: undefined })
  assert.deepEqual((await host.call('session/read', CHAT) as Session).turns, [FIRST, second], 'as it is read')
  runtime.health = () => ({ state: 'ready' })
  Object.assign(able, { completeReplay: true, sourceTranscript: true })
  await host.call('session/resume', CHAT)
  say(runtime, LATER)
  await host.dispose()
  assert.deepEqual(saved(dir).slice(0, 2), [FIRST, second], 'and saved')
  assert.equal(words(saved(dir)).at(-1), 'thanks | You are welcome.')
})

/** Puts a newer copy of the chat in the store, as restoring a backup does. */
const restore = async ({ store }: Desk, turns: Turn[], at = Date.now() + 1_000): Promise<string> => {
  const [kept] = await store().exportAll()
  return store().importOne(kept!.runtime, kept!.id, { ...kept!.data as object, savedAt: at, turns })
}
for (const file of [true, false]) test(`a restored turn stays where the desk held another under its number (${file ? 'with' : 'without'} a file)`, async t => {
  const old = turn('turn-1', [ask('turn-1-user', 'Go'), step('toolu_01list', 'ls'), answer('turn-1-a2', 'Old answer')])
  const { dir, launch } = await rig(t, [old], { turns: [old] }, { file })
  const desk = await launch(), { host, runtime } = desk
  await host.call('session/resume', CHAT)
  assert.equal(await restore(desk, [turn('turn-1', [ask('turn-1-user', 'Go'), answer('turn-1-a1', 'Only in the backup')])]), 'restored')
  const all = ['Go | Only in the backup', '$ ls | Old answer']
  assert.deepEqual(words((await host.call('session/read', CHAT) as Session).turns), all, 'the backup, and what the agent has beside it')
  say(runtime, turn('turn-10', [ask('turn-10-user', 'and now?'), answer('turn-10-a1', 'Nothing.')]))
  await host.dispose()
  assert.deepEqual(words(saved(dir)), [...all, 'and now? | Nothing.'])
})

for (const route of ['session/read', 'session/resume'] as const) for (const file of [true, false]) for (const grew of [false, true]) for (const copy of [true, false]) {
  test(`what is asked after a reading and before its saving stays on the disk (${route}, ${file ? 'with' : 'without'} a file, the record ${grew ? 'went on' : 'as it was'}${copy ? '' : ', and another opening gave the desk its first copy meanwhile'})`, async t => {
    const record = [FIRST, ...(grew ? [MORE] : [])], { dir, launch } = await rig(t, copy ? [FIRST] : [], { turns: record }, { file })
    const { host, runtime, store } = await launch()
    const begin = (): void => {
      if (!copy) runtime.emit({ type: 'session/started', session: { ...new FakeSession(runtime, ID, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true, turns: structuredClone(record) } })
      runtime.emit({ type: 'turn/started', sessionId: ID, turn: running })
    }
    const running = turn('turn-9', [ask('turn-9-user', 'and this?')], { status: 'inProgress' })
    // Whatever the reading waits for once it has its body, the turn begins there, and is saved.
    let began = false
    for (const wait of ['enrichForRefresh', 'refresh', 'noteSource'] as const) {
      const proto = TranscriptStore.prototype as unknown as Record<string, ((...args: unknown[]) => Promise<unknown>) | undefined>, original = proto[wait]
      if (original) t.mock.method(proto as Record<string, (...args: unknown[]) => Promise<unknown>>, wait, async function (this: TranscriptStore, ...args: unknown[]) {
        if (!began) { began = true; begin() }
        return original.apply(this, args)
      })
    }
    await host.call(route, CHAT)
    if (!began) begin()
    await until(() => { try { return words(saved(dir)).includes('and this?') } catch { return false } }, 4_000, 'the question on the disk')
    await store()?.flush().catch(() => {})
    // The desk is killed: only what is on the disk is left, and the agent never wrote the question down.
    const killed = `${dir}-killed`
    await cp(dir, killed, { recursive: true, filter: path => path === dir || path.includes('sessions.sqlite') })
    assert.deepEqual(words(saved(killed)), ['Go | Started.', ...(grew ? ['And the notes? | Written.'] : []), 'and this?'])
  })
}

for (const file of [true, false]) test(`what was added behind a restored backup is there after a quit, also when the record is shorter then (${file ? 'with' : 'without'} a file)`, async t => {
  const record = { turns: [FIRST] }
  const { dir, launch } = await rig(t, [FIRST], record, { file })
  const desk = await launch()
  await desk.host.call('session/resume', CHAT)
  assert.equal(await restore(desk, [FIRST, turn('elsewhere', [ask('e-user', 'asked on the other desk'), answer('e-a1', 'and answered')])]), 'restored')
  record.turns = [FIRST, MORE]
  const all = ['Go | Started.', 'asked on the other desk | and answered', 'And the notes? | Written.']
  assert.deepEqual(words((await desk.host.call('session/read', CHAT) as Session).turns), all)
  await desk.host.dispose()
  assert.deepEqual(words(saved(dir)), all, 'saved as the desk quit')
  record.turns = [FIRST]
  const again = await launch()
  assert.deepEqual(words((await again.host.call('session/read', CHAT) as Session).turns), all, 'and there the next time')
})

for (const [how, reads] of [['once', 1], ['twice, let go of in between', 2]] as const) for (const file of [true, false]) for (const cold of [false, true]) {
  test(`a chat read ${how} that got nothing more is no newer than the backup of it (${file ? 'its file touched' : 'without a file'}${cold ? ', an agent that says what it can only once it runs' : ''})`, async t => {
    const { dir, launch } = await rig(t, [FIRST], { turns: [FIRST] }, { file })
    const before = savedAt(dir), desk = await launch()
    if (cold) {
      const able = desk.runtime.info.capabilities as { completeReplay?: boolean; sourceTranscript?: boolean }, read = desk.runtime.readSession
      Object.assign(able, { completeReplay: undefined, sourceTranscript: undefined })
      desk.runtime.health = () => able.completeReplay ? { state: 'ready' } : { state: 'idle' } as ReturnType<FakeRuntime['health']>
      desk.runtime.readSession = async id => { await new Promise(resolve => setTimeout(resolve, 1_200)); Object.assign(able, { completeReplay: true, ...(file ? { sourceTranscript: true } : {}) }); return read(id) }
    }
    for (let n = 0; n < reads; n++) assert.deepEqual((await desk.host.call('session/read', CHAT) as Session).turns, [FIRST])
    assert.equal(savedAt(dir), before, 'the version of what is saved')
    const other = turn('elsewhere', [ask('e-user', 'asked on the other desk'), answer('e-a1', 'and answered')])
    const store = new TranscriptStore(join(dir, 'transcripts'))
    try { assert.equal(await store.importOne(RUNTIME, String(ID), { version: 1, runtime: RUNTIME, id: ID, savedAt: before + 1, turns: [FIRST, other] }), 'restored') } finally { await store.close() }
  })
}

test('an agent without a whole record that tells an earlier message with more spacing still brings the running answer', async t => {
  const first = turn('turn-1', [ask('turn-1-user', 'check this'), answer('turn-1-a1', 'Checked.')]), running = turn('turn-2', [ask('turn-2-user', 'and now?')], { status: 'inProgress' })
  const { dir, launch } = await rig(t, [first], { turns: [first] }, { file: false, complete: false }), { host, runtime } = await launch()
  const session = await host.call('session/read', CHAT) as Session
  assert.deepEqual(words(saved(dir)), ['check this | Checked.'])
  runtime.emit({ type: 'turn/started', sessionId: ID, turn: running })
  await until(() => saved(dir).length === 2, 4_000, 'the question on the disk')
  runtime.emit({ type: 'session/started', session: { ...session, turns: [turn('turn-1', [ask('turn-1-user', 'check  this'), answer('turn-1-a1', 'Checked.')]), { ...running, items: [...running.items, answer('turn-2-a1', 'It is fine.')] }] } })
  assert.equal(words(host.registry.get(RUNTIME, ID)!.session.turns).at(-1), 'and now? | It is fine.')
})
