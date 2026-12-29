import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { COMPACTION_NOTICE, itemId, sessionId, turnId, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { TranscriptDatabase } from '../src/transcript-database.js'
import { adoptNativeReplay } from '../src/adopt-replay.js'
import { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'

/*
 * A conversation the desk and the agent tell differently goes on being saved
 * (decisions, 2026-12-12, extended 2026-12-28). It used to be set aside: what
 * was written from then on was in memory only, and the next restart lost it.
 */

const ask = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'userMessage', content: [{ type: 'text', text }] })
const answer = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'assistantMessage', text })
const command = (id: string, line: string): AgentItem => ({ id: itemId(id), type: 'command', command: line, cwd: '/synthetic', origin: 'agent', actions: [], output: 'ok', status: 'completed', exitCode: 0 } as unknown as AgentItem)
const note = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'notice', kind: 'conversation:warning', text })
const turn = (id: string, items: AgentItem[], extra: Partial<Turn> = {}): Turn => ({ id: turnId(id), status: 'completed', items, ...extra })
const words = (turns: readonly Turn[]) => turns.flatMap(one => one.items.flatMap(item => item.type === 'userMessage'
  ? item.content.flatMap(part => part.type === 'text' ? [part.text] : [])
  : item.type === 'assistantMessage' ? [item.text] : item.type === 'command' ? [`$ ${item.command}`] : item.type === 'notice' ? [`notice: ${item.text}`] : []))
const ids = (turns: readonly Turn[]) => turns.flatMap(one => [String(one.id), ...one.items.map(item => String(item.id))])
const DIFFERS = 'The agent’s own history of this chat is different. HarnessDesk keeps showing and saving this copy.'

const base = (): Session => ({ ...new FakeSession(new FakeRuntime(), sessionId('join'), { cwd: '/synthetic', model: 'fake-1' }, {}).snapshot(), itemsLoaded: true })
/** What the desk shows once it has read the agent's record, and that reading it again changes nothing. */
const joined = (record: Turn[], held: Turn[]): readonly Turn[] => {
  const read = { ...base(), turns: record }, first = adoptNativeReplay(read, { turns: held })
  assert.ok(first, 'the two are joined')
  assert.equal(new Set(ids(first.turns)).size, ids(first.turns).length, 'no two rows share an ID')
  const again = adoptNativeReplay(structuredClone(read), { turns: first.turns })
  assert.deepEqual(again?.turns, first.turns, 'the next opening gives the same')
  return first.turns
}

test('a message only the desk holds stays where it was, with its answer, and the rest is the record\'s', () => {
  const held = [
    turn('turn-1', [ask('turn-1-user', 'first'), answer('a1', 'one')]),
    turn('turn-2', [ask('turn-2-user', 'never reached the agent'), note('n', 'The agent stopped.')], { startedAt: 5 }),
    turn('turn-3', [ask('turn-3-user', 'third'), answer('a3', 'three')]),
  ]
  const record = [
    turn('turn-1', [ask('turn-1-user', 'first'), answer('b1', 'one')]),
    turn('turn-2', [ask('turn-2-user', 'third'), answer('b2', 'three')]),
    turn('turn-3', [ask('turn-3-user', 'fourth'), answer('b3', 'four')]),
  ]
  const turns = joined(record, held)
  assert.deepEqual(words(turns), ['first', 'one', 'never reached the agent', 'notice: The agent stopped.', 'third', 'three', 'fourth', 'four'])
  assert.equal(turns[1]!.startedAt, 5)
  assert.deepEqual(turns.map(one => String(one.id)).filter(id => id.startsWith('turn-') && !id.includes('desk')), ['turn-1', 'turn-2', 'turn-3'], 'the record\'s turns keep their IDs')
})

test('a message only the desk holds stays when it stood first, last, or inside a turn', () => {
  const record = [turn('turn-1', [ask('turn-1-user', 'kept'), answer('b1', 'one')])]
  assert.deepEqual(words(joined(record, [turn('turn-1', [ask('turn-1-user', 'before')]), turn('turn-2', [ask('turn-2-user', 'kept'), answer('a2', 'one')])])), ['before', 'kept', 'one'])
  assert.deepEqual(words(joined(record, [turn('turn-1', [ask('turn-1-user', 'kept'), answer('a1', 'one')]), turn('turn-2', [ask('turn-2-user', 'after'), answer('a2', 'two')])])), ['kept', 'one', 'after', 'two'])
  assert.deepEqual(words(joined(record, [turn('turn-1', [ask('turn-1-user', 'kept'), answer('a1', 'one'), ask('steer', 'and quickly'), answer('a2', 'Yes.')])])), ['kept', 'one', 'and quickly', 'Yes.'])
})

test('a word said many times is matched in its place, so no turn is shown twice', () => {
  const held = [
    turn('turn-1', [ask('u1', 'start'), answer('a1', 'one')]),
    turn('turn-2', [ask('u2', 'go on')]),
    turn('turn-3', [ask('u3', 'check it'), answer('a3', 'three')]),
    turn('turn-4', [ask('u4', 'ship it'), answer('a4', 'four')]),
  ]
  const record = [
    turn('turn-1', [ask('n1', 'start'), answer('b1', 'one')]),
    turn('turn-2', [ask('n2', 'check it'), answer('b2', 'three')]),
    turn('turn-3', [ask('n3', 'ship it'), answer('b3', 'four')]),
    turn('turn-4', [ask('n4', 'go on'), answer('b4', 'five')]),
  ]
  assert.deepEqual(words(joined(record, held)), ['start', 'one', 'go on', 'check it', 'three', 'ship it', 'four', 'go on', 'five'])
})

test('the same turn told in other words is shown once, in the words the person wrote', () => {
  const held = [turn('turn-1', [ask('u1', 'Look at “this”, please…'), command('toolu_1', 'ls'), answer('a1', 'Done.')]), turn('turn-2', [ask('u2', 'next'), answer('a2', 'two')])]
  // The marks only: letter for letter the same words.
  assert.deepEqual(words(joined([turn('turn-1', [ask('n1', 'Look at "this", please...'), answer('b1', 'Finished.')]), turn('turn-2', [ask('n2', 'next'), answer('b2', 'two')])], held)),
    ['Look at “this”, please…', 'Finished.', 'next', 'two'])
  // Other words, but the agent ran the very same step for them.
  assert.deepEqual(words(joined([turn('turn-1', [ask('n1', 'Expanded command text'), command('toolu_1', 'ls'), answer('b1', 'Done.')]), turn('turn-2', [ask('n2', 'next'), answer('b2', 'two')])], held)),
    ['Look at “this”, please…', '$ ls', 'Done.', 'next', 'two'])
})

test('an answer the record does not have at all stays under its question', () => {
  const held = [turn('turn-1', [ask('u1', 'first'), command('toolu_1', 'ls'), answer('a1', 'half an ans')]), turn('turn-2', [ask('u2', 'lost'), answer('a2', 'kept too')])]
  assert.deepEqual(words(joined([turn('turn-1', [ask('n1', 'first')])], held)), ['first', '$ ls', 'half an ans', 'lost', 'kept too'])
  // Where the record tells the work under the next question, it is not told twice.
  const queued = [turn('turn-1', [ask('u1', 'first'), command('toolu_1', 'ls'), ask('u2', 'second'), answer('a1', 'both done')]), turn('turn-2', [ask('u3', 'lost')])]
  assert.deepEqual(words(joined([turn('turn-1', [ask('n1', 'first'), ask('n2', 'second'), command('toolu_1', 'ls'), answer('b1', 'both done')])], queued)), ['first', 'second', '$ ls', 'both done', 'lost'])
})

test('the same short words written twice are told apart by the work after them', () => {
  const held = [turn('turn-1', [ask('u1', 'go on'), command('step-1', 'ls'), answer('a1', 'one')]), turn('turn-2', [ask('u2', 'go on'), note('n', 'The agent stopped.')]), turn('turn-3', [ask('u3', 'go on'), answer('a3', 'three')]), turn('turn-4', [ask('u4', 'thanks')])]
  const record = [turn('turn-1', [ask('v1', 'go on'), command('step-1', 'ls'), answer('b1', 'one')]), turn('turn-2', [ask('v3', 'go on'), answer('b3', 'three')])]
  assert.deepEqual(words(joined(record, held)), ['go on', '$ ls', 'one', 'go on', 'notice: The agent stopped.', 'go on', 'three', 'thanks'])
  assert.deepEqual(words(joined(record.slice(1), held)), ['go on', '$ ls', 'one', 'go on', 'notice: The agent stopped.', 'go on', 'three', 'thanks'])
})

test('what the agent did for a question the record has no answer to stays before the next question', () => {
  const held = [turn('turn-1', [ask('u1', 'first'), command('step-1', 'ls'), answer('a1', 'one'), ask('u2', 'second'), answer('a2', 'two')]), turn('turn-2', [ask('u3', 'only here')])]
  const record = [turn('turn-1', [ask('v1', 'first'), ask('v2', 'second'), answer('b2', 'two')])]
  assert.deepEqual(words(joined(record, held)), ['first', '$ ls', 'one', 'second', 'two', 'only here'])
})

test('a summary of the agent\'s own is no message of the person\'s, also beside one only the desk holds', () => {
  const summary = 'This session is being continued from a previous conversation that ran out of context.\n\nSummary:\n1. Primary Request…'
  const held = [turn('turn-1', [ask('u1', 'first'), answer('a1', 'one')]), turn('turn-2', [ask('u2', summary), answer('a2', 'two')]), turn('turn-3', [ask('u3', 'only here')]), turn('turn-4', [ask('u4', 'last'), answer('a4', 'four')])]
  const record = [turn('turn-1', [ask('n1', 'first'), answer('b1', 'one')]), turn('turn-2', [{ id: itemId('n2'), type: 'notice', text: COMPACTION_NOTICE }, answer('b2', 'two')]), turn('turn-3', [ask('n3', 'last'), answer('b3', 'four')])]
  assert.deepEqual(words(joined(record, held)), ['first', 'one', `notice: ${COMPACTION_NOTICE}`, 'two', 'only here', 'last', 'four'])
})

test('whatever the two histories are, nothing written is missing, nothing is there twice, and a second opening changes nothing', () => {
  let seed = 20_261_228
  const next = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed % n }
  const said = ['go on', 'why?', 'fix it', 'and the tests?', 'yes', 'ship it']
  for (let round = 0; round < 600; round++) {
    // One true history: its asks may be said again. Each side lacks some of it and numbers it in its own way.
    const truth = Array.from({ length: 1 + next(8) }, (_, i) => ({ text: said[next(said.length)]!, answer: `answer ${i}`, steer: next(5) === 0 }))
    const side = (mark: string, drop: number) => {
      const turns: Turn[] = []
      truth.forEach((one, i) => {
        if (next(10) < drop) return
        const items = [ask(`turn-${turns.length + 1}-user-${i}`, one.text), ...(next(6) ? [answer(`${mark}${i}`, one.answer)] : [])]
        const last = turns.at(-1)
        if (one.steer && last) turns[turns.length - 1] = { ...last, items: [...last.items, ...items] }
        else turns.push(turn(`turn-${turns.length + 1}`, items))
      })
      return turns
    }
    const held = side('a', 3), record = side('b', 3)
    if (!record.length) continue
    const count = (turns: readonly Turn[], text: string) => words(turns).filter(one => one === text).length
    const both = joined(record, held)
    for (const text of said) {
      assert.ok(count(both, text) >= Math.max(count(held, text), count(record, text)), `round ${round}: “${text}” is missing`)
      assert.ok(count(both, text) <= count(truth.map((one, i) => turn(`${i}`, [ask(`${i}`, one.text)])), text) + Math.min(count(held, text), count(record, text)), `round ${round}: “${text}” is there too often`)
    }
    for (const one of truth) assert.ok(count(both, one.answer) <= 1, `round ${round}: ${one.answer} is there twice`)
    for (const one of words(record)) assert.ok(words(both).includes(one))
  }
})

const hosts = new WeakMap<TestContext, Host[]>()
async function makeHost(t: TestContext, dir: string, runtime: FakeRuntime): Promise<Host> {
  const host = new Host({ logger: silent, state: new StateStore(join(dir, 'state.json')), builtinAgents: dir, catalogRefreshMs: 0, idleStopMs: 0 })
  hosts.get(t)?.push(host)
  host.register(runtime); await host.start()
  return host
}
async function scratch(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'hd-join-')), started: Host[] = []
  hosts.set(t, started)
  t.after(async () => { for (const host of started) await host.dispose().catch(() => {}); await rm(dir, { recursive: true, force: true }) })
  return dir
}
const stored = (dir: string, id: Session['id']): readonly Turn[] => {
  const db = new TranscriptDatabase(join(dir, 'sessions.sqlite'))
  try { return db.read(new FakeRuntime().info.id, id)!.turns } finally { db.close() }
}
const say = (runtime: FakeRuntime, id: Session['id'], one: Turn) => {
  runtime.emit({ type: 'turn/started', sessionId: id, turn: { ...one, status: 'inProgress', items: [] } })
  for (const item of one.items) runtime.emit({ type: 'item/completed', sessionId: id, turnId: one.id, item })
  runtime.emit({ type: 'turn/completed', sessionId: id, turn: one })
}
const make = (complete: boolean) => new FakeRuntime({ capabilities: complete ? { completeReplay: true } : {} })
const deskTurns = () => [turn('t1', [ask('u1', 'first'), answer('a1', 'one')]), turn('t2', [ask('u2', 'only here'), answer('a2', 'two')])]
const agentTurns = () => [turn('r1', [ask('n1', 'first'), answer('b1', 'one')]), turn('r2', [ask('n2', 'only there'), answer('b2', 'three')])]

for (const complete of [true, false]) for (const announces of [true, false]) test(`a chat the ${complete ? 'complete' : 'lossy'} record tells otherwise saves what comes after a restart (${announces ? 'announced' : 'silent'} read)`, async t => {
  const dir = await scratch(t), sid = sessionId('restart')
  const first = make(complete), before = await makeHost(t, dir, first)
  const start: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  first.emit({ type: 'session/started', session: { ...start, turns: deskTurns() } })
  await before.dispose()
  const record: Session = { ...start, turns: agentTurns() }
  const shown = complete ? ['first', 'one', 'only here', 'two', 'only there', 'three'] : ['first', 'one', 'only here', 'two', `notice: ${DIFFERS}`]
  const open = async (): Promise<{ host: Host; runtime: FakeRuntime; read: Session }> => {
    const runtime = make(complete)
    runtime.readSession = async () => { if (announces) runtime.emit({ type: 'session/started', session: structuredClone(record) }); return structuredClone(record) }
    const host = await makeHost(t, dir, runtime)
    return { host, runtime, read: await host.call('session/read', { runtime: runtime.info.id, sessionId: sid }) as Session }
  }
  const second = await open()
  assert.notEqual(second.read.historyPending, true)
  assert.deepEqual(words(second.read.turns), shown)
  say(second.runtime, sid, turn('t9', [ask('u9', 'after the restart'), answer('a9', 'saved')]))
  await second.host.dispose()
  assert.deepEqual(words(stored(dir, sid)), [...shown, 'after the restart', 'saved'], 'what came after is saved')
  // The agent has the new turn too, under its own numbers.
  ;(record as { turns: readonly Turn[] }).turns = [...agentTurns(), turn('r3', [ask('n3', 'after the restart'), answer('b3', 'saved')])]
  const third = await open()
  assert.deepEqual(words(third.read.turns), [...shown, 'after the restart', 'saved'], 'nothing twice, nothing gone')
  await third.host.dispose()
  assert.deepEqual(words(stored(dir, sid)), [...shown, 'after the restart', 'saved'])
})

test('a record that comes while a turn runs does not stop the saving', async t => {
  const dir = await scratch(t), runtime = make(false), host = await makeHost(t, dir, runtime)
  const created = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as Session
  runtime.emit({ type: 'session/started', session: { ...created, turns: deskTurns(), itemsLoaded: true } })
  const running = turn('t3', [ask('u3', 'third'), answer('a3', 'four')])
  runtime.emit({ type: 'turn/started', sessionId: created.id, turn: { ...running, status: 'inProgress', items: [running.items[0]!] } })
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: [...agentTurns(), turn('t3', [ask('u3', 'something else')])] } })
  runtime.emit({ type: 'item/completed', sessionId: created.id, turnId: running.id, item: running.items[1]! })
  runtime.emit({ type: 'turn/completed', sessionId: created.id, turn: running })
  assert.deepEqual(words(host.registry.get(created.runtime, created.id)!.session.turns), ['first', 'one', 'only here', 'two', 'third', 'four'])
  await host.dispose()
  assert.deepEqual(words(stored(dir, created.id)), ['first', 'one', 'only here', 'two', 'third', 'four'])
})

for (const announces of [true, false]) test(`a message the complete record lacks is not dropped where all else agrees (${announces ? 'announced' : 'silent'} read)`, async t => {
  const dir = await scratch(t), sid = sessionId('lacks')
  const first = make(true), before = await makeHost(t, dir, first)
  const start: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const answered = turn('turn-1', [ask('turn-1-user', 'first'), answer('a1', 'one')])
  first.emit({ type: 'session/started', session: { ...start, turns: [answered, turn('turn-2', [ask('turn-2-user', 'never reached the agent')])] } })
  await before.dispose()
  const next = make(true), record: Session = { ...start, turns: [answered] }
  next.readSession = async () => { if (announces) next.emit({ type: 'session/started', session: structuredClone(record) }); return structuredClone(record) }
  const after = await makeHost(t, dir, next)
  const read = await after.call('session/read', { runtime: next.info.id, sessionId: sid }) as Session
  assert.deepEqual(words(read.turns), ['first', 'one', 'never reached the agent'])
  await after.dispose()
  assert.deepEqual(words(stored(dir, sid)), ['first', 'one', 'never reached the agent'])
})
