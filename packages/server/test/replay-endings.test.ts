import assert from 'node:assert/strict'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { itemId, sessionId, turnId, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'
import { CLOSED_CUT_MESSAGE, cutTurn, isCutOff, QUIT_CUT_MESSAGE } from '../src/cut-turn.js'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { TranscriptDatabase } from '../src/transcript-database.js'
import { saveWait, TranscriptStore } from '../src/transcripts.js'
import { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'

/*
 * How a turn ended is the desk's to say (decisions, "A turn the quit cut is
 * recorded as cut"). A record keeps no such ending: it calls every turn completed.
 */

const T0 = 1_000_000, END = T0 + 33_000
const ask = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'userMessage', content: [{ type: 'text', text }] })
const answer = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'assistantMessage', text })
const command = (id: string, status = 'completed'): AgentItem => ({ id: itemId(id), type: 'command', command: 'ls', cwd: '/synthetic', origin: 'agent', actions: [], status, ...(status === 'completed' ? { output: 'ok', exitCode: 0 } : {}) } as unknown as AgentItem)
const order = (id: string, text = 'Do the review'): AgentItem => ({ id: itemId(id), type: 'notice', kind: 'agentBrief', text })
const line = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'notice', text })
const turn = (id: string, items: AgentItem[], extra: Partial<Turn> = {}): Turn => ({ id: turnId(id), status: 'completed', items, ...extra })
const running = (id: string, items: AgentItem[]) => turn(id, items, { status: 'inProgress', startedAt: T0 })
const quit = (id: string, items: AgentItem[], at = END) => cutTurn(running(id, items), at)
const stop = (id: string, items: AgentItem[]) => turn(id, items, { status: 'interrupted', startedAt: T0, completedAt: END, durationMs: 33_000 })

const base = (): Session => ({ ...new FakeSession(new FakeRuntime(), sessionId('ends'), { cwd: '/synthetic', model: 'fake-1' }, {}).snapshot(), itemsLoaded: true })
const said = (one: Turn) => one.items.map(item => item.type === 'userMessage' ? item.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('') : 'text' in item ? item.text : String(item.id)).join(' | ')
const HALF = 'Half of the ans'

const hosts = new WeakMap<TestContext, Host[]>()
async function makeHost(t: TestContext, dir: string, runtime: FakeRuntime): Promise<Host> {
  const host = new Host({ logger: silent, state: new StateStore(join(dir, 'state.json')), builtinAgents: dir, catalogRefreshMs: 0, idleStopMs: 0 })
  hosts.get(t)?.push(host)
  host.register(runtime); await host.start()
  return host
}
async function scratch(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'hd-ends-')), started: Host[] = []
  hosts.set(t, started)
  t.after(async () => { for (const host of started) await host.dispose().catch(() => {}); await rm(dir, { recursive: true, force: true }) })
  return dir
}
const stored = (dir: string, id: Session['id']): readonly Turn[] => {
  const db = new TranscriptDatabase(join(dir, 'sessions.sqlite'))
  try { return db.read(new FakeRuntime().info.id, id)!.turns } finally { db.close() }
}

type Ending = 'Quit' | 'Stop' | 'a crash' | 'the agent'
for (const [ending, file, announces] of [
  ['Quit', true, true], ['Quit', true, false], ['Stop', true, true], ['Stop', true, false], ['a crash', true, true], ['a crash', true, false], ['the agent', true, false],
  ['Quit', false, false], ['Stop', false, false], ['a crash', false, false], ['a crash', false, true], ['the agent', false, false],
] as readonly (readonly [Ending, boolean, boolean])[]) test(`a turn that ${ending} ended reads and is saved so after a restart, in a chat ${file ? 'with' : 'without'} a file (${announces ? 'announced' : 'silent'} read)`, async t => {
  const root = await scratch(t), dir = join(root, 'before'), after = join(root, 'after'), sid = sessionId('ends')
  const make = () => new FakeRuntime({ capabilities: { completeReplay: true } })
  const runtime = make(), before = await makeHost(t, dir, runtime)
  const start: Session = { ...new FakeSession(runtime, sid, { cwd: root, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const opening = (id: string, sent: boolean): AgentItem => ({ id: itemId(id), type: 'userMessage', content: [...(file ? [sent ? { type: 'mention' as const, name: 'a.ts', path: '/w/a.ts' } : { type: 'text' as const, text: '[@a.ts](file:///w/a.ts)' }] : []), { type: 'text', text: 'explain' }] })
  runtime.emit({ type: 'session/started', session: { ...start, turns: [turn('turn-1', [opening('turn-1-user', true), answer('a1', 'one')], { startedAt: 1_000, completedAt: 2_000, durationMs: 1_000 })] } })
  const began = Date.now() - 5_000, live: Turn = { ...running('turn-2', [ask('turn-2-user', 'go')]), startedAt: began }
  runtime.emit({ type: 'turn/started', sessionId: sid, turn: live })
  runtime.emit({ type: 'item/completed', sessionId: sid, turnId: live.id, item: answer('a2', HALF) })
  if (ending === 'Stop' || ending === 'the agent') runtime.emit({ type: 'turn/completed', sessionId: sid, turn: { ...live, status: ending === 'Stop' ? 'interrupted' : 'completed', completedAt: began + 5_000, durationMs: 5_000, items: [...live.items, answer('a2', HALF)] } })
  if (ending === 'a crash') {
    // What the desk had on disk when its process went; the lock is that process's.
    for (let i = 0; i < 100; i++) { await new Promise(resolve => setTimeout(resolve, 50)); try { if (stored(dir, sid).at(-1)?.items.length === 2) break } catch { /* Not written yet. */ } }
    await cp(dir, after, { recursive: true, filter: path => !path.includes('desk-writer') })
    await before.dispose()
  } else { await before.dispose(); await cp(dir, after, { recursive: true }) }
  const saved = stored(after, sid).at(-1)!
  assert.equal(saved.status, { Quit: 'failed', Stop: 'interrupted', 'a crash': 'inProgress', 'the agent': 'completed' }[ending])
  const record: Session = { ...start, turns: [turn('turn-1', [opening('turn-1-user', false), answer('b1', 'one')]), turn('turn-2', [ask('turn-2-user', 'go'), answer('b2', HALF)])] }
  let shown: readonly Turn[] | undefined
  for (const opened of ['first', 'second']) {
    const again = make()
    again.readSession = async () => { if (announces) again.emit({ type: 'session/started', session: structuredClone(record) }); return structuredClone(record) }
    const host = await makeHost(t, after, again), body = await host.call('session/read', { runtime: again.info.id, sessionId: sid }) as Session
    await host.dispose()
    const last = body.turns.at(-1)!, label = `the ${opened} opening`
    assert.deepEqual(body.turns.map(said).at(-1), `go | ${HALF}`, label)
    assert.deepEqual([last.status, last.error?.message], ending === 'Stop' ? ['interrupted', undefined] : ending === 'the agent' ? ['completed', undefined] : ['failed', ending === 'a crash' ? CLOSED_CUT_MESSAGE : QUIT_CUT_MESSAGE], label)
    assert.equal(body.turns[0]!.status, 'completed')
    if (ending === 'a crash') assert.ok(last.completedAt! >= began + 5_000 && last.completedAt! <= Date.now() && last.durationMs === last.completedAt! - began, `${label}: ended at the last save`)
    else assert.deepEqual([last.completedAt, last.durationMs], [saved.completedAt, saved.durationMs], label)
    assert.deepEqual(stored(after, sid), body.turns, `${label}: what is saved is what is shown`)
    if (shown) assert.deepEqual(body.turns, shown, 'opening it again changes nothing')
    shown = body.turns
  }
})

for (const joins of [true, false]) test(`a desk killed while an answer is being written has what was on screen, and says why it ends there, for an agent whose record is ${joins ? 'whole' : 'only read'}`, async t => {
  const root = await scratch(t), dir = join(root, 'before'), after = join(root, 'after'), sid = sessionId('ends')
  const make = () => new FakeRuntime({ capabilities: { completeReplay: joins } })
  const runtime = make(), before = await makeHost(t, dir, runtime)
  const start: Session = { ...new FakeSession(runtime, sid, { cwd: root, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  runtime.emit({ type: 'session/started', session: start })
  const live: Turn = { ...running('turn-1', [ask('turn-1-user', 'go')]), startedAt: Date.now() }
  runtime.emit({ type: 'turn/started', sessionId: sid, turn: live })
  runtime.emit({ type: 'item/started', sessionId: sid, turnId: live.id, item: answer('a1', '') })
  // Word after word, never with the pause that a save waits for.
  let words = 0
  const writing = setInterval(() => runtime.emit({ type: 'item/delta', sessionId: sid, turnId: live.id, itemId: itemId('a1'), delta: { kind: 'assistantText', text: `w${++words} ` } }), 50)
  t.after(() => clearInterval(writing))
  await new Promise(resolve => setTimeout(resolve, 6_000))
  await cp(dir, after, { recursive: true, filter: path => !path.includes('desk-writer') })
  const shown = words
  clearInterval(writing)
  await before.dispose()
  // The agent kept the ask, and calls its own cut answer stopped.
  const again = make(), record: Session = { ...start, turns: [turn('turn-1', [ask('turn-1-user', 'go')], { status: 'interrupted' })] }
  again.readSession = async () => structuredClone(record)
  const host = await makeHost(t, after, again), last = (await host.call('session/read', { runtime: again.info.id, sessionId: sid }) as Session).turns.at(-1)!
  const kept = Number(/w(\d+) $/.exec(said(last))?.[1] ?? 0)
  assert.ok(kept > shown / 3, `${kept} of ${shown} words`)
  assert.deepEqual([last.status, last.error], ['failed', { code: 'interrupted', message: 'HarnessDesk closed unexpectedly. Send a message to continue.' }])
})

test('several answers saved at once leave the host a turn between them', async t => {
  const root = await scratch(t), store = new TranscriptStore(join(root, 'transcripts'))
  for (let n = 0; n < 4; n += 1) store.record({ ...base(), id: sessionId(`at-once-${n}`), turns: [running('t1', [ask('u1', 'go')])] }, { now: true })
  const db = new DatabaseSync(join(root, 'sessions.sqlite'), { readOnly: true }), seen = new Set<number>()
  const count = db.prepare("SELECT count(DISTINCT id) AS n FROM turns WHERE id LIKE 'at-once-%'")
  for (const until = Date.now() + 20_000; !seen.has(4) && Date.now() < until;) {
    await new Promise(resolve => setImmediate(resolve))
    seen.add(count.get()!['n'] as number)
  }
  db.close()
  assert.deepEqual([...seen].filter(n => n > 0), [1, 2, 3, 4])
  await store.close()
})

test('an answer being written is saved after two seconds, a slow one later, and none later than thirty', () => {
  assert.deepEqual([undefined, 40, 500, 60_000].map(saveWait), [2_000, 2_000, 5_000, 30_000])
})
