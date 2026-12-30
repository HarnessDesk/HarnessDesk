import assert from 'node:assert/strict'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { itemId, sessionId, turnId, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'
import { adoptNativeReplay } from '../src/adopt-replay.js'
import { CLOSED_CUT_MESSAGE, cutTurn, isCutOff, QUIT_CUT_MESSAGE } from '../src/cut-turn.js'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { TranscriptDatabase } from '../src/transcript-database.js'
import { saveWait, TranscriptStore } from '../src/transcripts.js'
import { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'

/*
 * How a turn ended is the desk's to say, also where its copy is joined with the
 * agent's record (decisions, "A turn the quit cut is recorded as cut"). A record
 * keeps no such ending: it calls every turn completed.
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
/** The two joined, and that joining the result again changes nothing. */
const joined = (record: Turn[], held: Turn[], savedAt: number | null = END): readonly Turn[] => {
  const read = { ...base(), turns: record }, first = adoptNativeReplay(read, { turns: held }, savedAt)
  assert.ok(first)
  const ids = first.turns.flatMap(one => [String(one.id), ...one.items.map(item => String(item.id))])
  assert.equal(new Set(ids).size, ids.length, 'no two rows share an ID')
  assert.deepEqual(adoptNativeReplay(structuredClone(read), { turns: first.turns }, END + 5_000)?.turns, first.turns, 'the next opening gives the same')
  return first.turns
}
const said = (one: Turn) => one.items.map(item => item.type === 'userMessage' ? item.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('') : 'text' in item ? item.text : String(item.id)).join(' | ')
/** Each turn as it reads: what is in it, and how it ended. */
const read = (turns: readonly Turn[]) => turns.map(one => [said(one), isCutOff(one) ? one.error?.message === QUIT_CUT_MESSAGE ? 'cut' : 'closed' : one.status, one.completedAt ?? null])
const first = turn('turn-1', [ask('turn-1-user', 'first'), answer('a1', 'one')]), theirs = turn('turn-1', [ask('turn-1-user', 'first'), answer('b1', 'one')])
const HALF = 'Half of the ans'

for (const [name, end, reads] of [['Quit', quit, 'cut'], ['a crash', running, 'closed'], ['Stop', stop, 'interrupted']] as const) test(`a turn that ${name} ended has that ending in the join, however its ask is matched`, () => {
  const joins = (record: Turn[], held: Turn[]) => read(joined(record, held))
  assert.deepEqual(joins([theirs, turn('turn-2', [ask('turn-2-user', 'go'), answer('b2', HALF)])], [first, end('turn-2', [ask('turn-2-user', 'go'), answer('a2', HALF)])]),
    [['first | one', 'completed', null], [`go | ${HALF}`, reads, END]], 'the same ask')
  assert.deepEqual(joins([theirs, turn('turn-2', [ask('n', 'go'), answer('b2', HALF)], { completedAt: END + 900_000, durationMs: 900_000 })], [first, end('turn-2', [ask('turn-2-user', 'go'), answer('a2', HALF)])]).at(-1),
    [`go | ${HALF}`, reads, END], 'a record with a time of its own')
  assert.deepEqual(joins([theirs, turn('turn-2', [ask('n', 'go')])], [first, end('turn-2', [ask('turn-2-user', 'go'), answer('a2', HALF)])]).at(-1), [`go | ${HALF}`, reads, END], 'a record with no answer at all')
  assert.deepEqual(joins([turn('turn-1', [ask('n', 'Expanded words'), command('toolu_1'), answer('b2', HALF)])], [end('turn-1', [ask('u', '/review'), command('toolu_1'), answer('a2', HALF)])]),
    [[`/review | toolu_1 | ${HALF}`, reads, END]], 'known by its step')
  const long = 'The review found nothing that stops the release. '.repeat(6).trim()
  assert.deepEqual(joins([turn('turn-1', [ask('n', 'Expanded words'), answer('b2', long)])], [end('turn-1', [ask('u', '/review'), answer('a2', long)])]), [[`/review | ${long}`, reads, END]], 'known by its long answer')
  assert.deepEqual(joins([turn('turn-1', [ask('n', 'Look at "this"...'), answer('b2', HALF)])], [end('turn-1', [ask('u', 'Look at “this”…'), answer('a2', HALF)])]), [[`Look at “this”… | ${HALF}`, reads, END]], 'told in other words')
  // The record numbers its turns in its own way.
  assert.deepEqual(joins([turn('turn-1', [ask('n1', 'first'), answer('b1', 'one'), ask('n2', 'go'), answer('b2', HALF)])], [first, end('turn-2', [ask('turn-2-user', 'go'), answer('a2', HALF)])]),
    [[`first | one | go | ${HALF}`, reads, END]], 'last in a turn of the record')
  assert.deepEqual(joins([turn('turn-1', [ask('n1', 'go'), command('toolu_1')]), turn('turn-2', [ask('n2', 'and quickly'), answer('b2', HALF)])], [end('turn-1', [ask('u1', 'go'), command('toolu_1'), ask('u2', 'and quickly'), answer('a2', HALF)])]),
    [['go | toolu_1', 'completed', null], [`and quickly | ${HALF}`, reads, END]], 'the last of two turns of the record')
  // An ask that nobody typed: a standing order, and what the agent went back to work for.
  assert.deepEqual(joins([theirs, turn('turn-3', [ask('turn-3-user', 'Do the review'), answer('b2', HALF)])], [first, end('turn-2', [order('turn-2-user'), answer('a2', HALF)])]).at(-1), [`Do the review | ${HALF}`, reads, END], 'a standing order')
  assert.deepEqual(joins([turn('turn-1', [ask('n1', 'Do the review'), answer('b1', 'Done.')]), turn('turn-2', [ask('n2', 'Do the review'), answer('b2', HALF)])], [turn('turn-1', [order('o1'), answer('a1', 'Done.')]), end('turn-2', [order('o2'), answer('a2', HALF)])]),
    [['Do the review | Done.', 'completed', null], [`Do the review | ${HALF}`, reads, END]], 'the second of two orders in the same words')
  assert.deepEqual(joins([theirs, turn('turn-3', [line('turn-3-notice', 'The tests are done.'), answer('b2', HALF)])], [first, end('turn-2', [line('turn-2-notice', 'The tests are done.'), answer('a2', HALF)])]).at(-1), [`The tests are done. | ${HALF}`, reads, END], 'a turn of the agent’s own')
  assert.deepEqual(joins([theirs, turn('turn-3', [line('turn-3-notice', 'A report.'), command('toolu_1'), answer('b2', HALF)])], [first, end('turn-2', [command('toolu_1'), answer('a2', HALF)])]).at(-1), [`A report. | toolu_1 | ${HALF}`, reads, END], 'a turn with nothing but its step to know it by')
  // Only the desk has it.
  assert.deepEqual(joins([theirs], [first, end('turn-2', [ask('turn-2-user', 'go'), answer('a2', HALF)])]).at(-1), [`go | ${HALF}`, reads, END], 'a turn the record lacks')
  assert.deepEqual(joins([theirs], [end('turn-1', [ask('turn-1-user', 'first'), answer('a1', 'one'), ask('u2', 'and quickly'), answer('a2', HALF)])]),
    [['first | one', 'completed', null], [`and quickly | ${HALF}`, reads, END]], 'an ask the record lacks, last in its turn')
})

test('the steps an end cut are named with it, and what the record says of an end of its own is not mixed in', () => {
  const held = [quit('turn-1', [ask('u', 'go'), command('toolu_1', 'inProgress')])]
  const own = { status: 'failed', error: { message: 'Stopped before it finished.', code: 'interrupted' }, interruptedItems: ['toolu_1'] } as const
  for (const extra of [{}, { status: 'interrupted' } as const, own]) {
    const [one] = joined([turn('turn-1', [ask('n', 'go'), command('toolu_1', 'failed')], extra)], held)
    assert.deepEqual([one!.status, one!.error?.message, one!.interruptedItems, one!.completedAt, one!.durationMs], ['failed', QUIT_CUT_MESSAGE, ['toolu_1'], END, 33_000])
  }
  const [stopped] = joined([turn('turn-1', [ask('n', 'go'), command('toolu_1', 'failed')], own)], [{ ...stop('turn-1', [ask('u', 'go'), command('toolu_1', 'inProgress')]), interruptedItems: ['toolu_1'] }])
  assert.deepEqual([stopped!.status, stopped!.error, stopped!.interruptedItems], ['interrupted', undefined, ['toolu_1']])
  const limit = { status: 'failed', error: { message: 'The limit is reached.' } } as const
  assert.equal(joined([turn('turn-1', [ask('n', 'go')], limit)], held)[0]!.error?.message, limit.error.message, 'a failure the agent names stays')
})

test('a turn the agent went on with is not cut, and one that only has more of the same words is', () => {
  for (const end of [quit, running, stop]) {
    const after = (items: AgentItem[], seen: AgentItem[] = [answer('a1', HALF)]) => joined([turn('turn-1', [ask('n', 'go'), ...items])], [end('turn-1', [ask('u', 'go'), ...seen])])[0]!
    for (const went of [after([answer('b1', HALF), command('toolu_2'), answer('b2', 'All done.')]), after([answer('b1', HALF), answer('b2', 'And the rest.')]), after([answer('b1', 'All of it.')], []),
      // The desk saw one letter; what stands after steps it never saw is another answer.
      after([answer('b1', 'I look first.'), command('toolu_2'), command('toolu_3'), answer('b2', 'It is done.')], [answer('a1', 'I')])]) {
      assert.deepEqual([went.status, went.error, went.completedAt, went.durationMs, went.startedAt], ['completed', undefined, undefined, undefined, T0], 'finished, and not at the time of the cut')
    }
    const reads = end === stop ? 'interrupted' : 'failed'
    // The agent wrote down the whole of the message it was in, or the step it was about to take.
    assert.equal(after([answer('b1', `${HALF}wer.`)]).status, reads)
    assert.equal(after([answer('b1', HALF), command('toolu_2', 'failed')]).status, reads)
    assert.equal(after([answer('b1', HALF), command('toolu_2')]).status, reads)
    assert.equal(after([command('toolu_2'), answer('b1', `${HALF}wer.`)]).status, reads, 'a step before the words the desk saw')
    assert.equal(after([answer('b1', HALF), answer('b2', 'No response requested.')]).status, reads, 'the line an agent fills an unanswered turn with')
  }
})

test('a turn that finished stays finished, beside one that was cut', () => {
  const record = [theirs, turn('turn-2', [ask('n2', 'go'), answer('b2', HALF)]), turn('turn-3', [ask('n3', 'go'), answer('b3', 'All of it.')])]
  assert.deepEqual(read(joined(record, [{ ...first, completedAt: T0 }, quit('turn-2', [ask('u2', 'go'), answer('a2', HALF)]), turn('turn-3', [ask('u3', 'go'), answer('a3', 'All of it.')], { completedAt: END + 9 })])),
    [['first | one', 'completed', T0], [`go | ${HALF}`, 'cut', END], ['go | All of it.', 'completed', END + 9]])
})

test('of asks in the same words, the one with the same answer has the ending', () => {
  const record = [theirs, turn('turn-2', [ask('n2', 'Continue'), answer('b2', 'Only there.')]), turn('turn-3', [ask('n3', 'Continue'), answer('b3', HALF)])]
  assert.deepEqual(read(joined(record, [first, quit('turn-2', [ask('u2', 'Continue'), answer('a2', HALF)])])),
    [['first | one', 'completed', null], ['Continue | Only there.', 'completed', null], [`Continue | ${HALF}`, 'cut', END]])
})

const will = 'I’ll continue.'
for (const [name, later] of [['finished', [command('toolu_2'), answer('b4', 'All done.')]], ['was stopped too', [command('toolu_2', 'failed')]]] as const) test(`the step says which ask was stopped before the words do, where the same ask was typed in a terminal later and ${name}`, () => {
  const held = [stop('turn-1', [ask('u1', 'go'), answer('a1', 'Half')]), { ...stop('turn-2', [ask('u2', 'Continue'), answer('a2', will), command('toolu_1', 'failed')]), completedAt: END + 7 }]
  const record = [turn('turn-1', [ask('n1', 'go'), answer('b1', HALF)]), turn('turn-2', [ask('n2', 'Continue'), answer('b2', will), command('toolu_1', 'failed')]), turn('turn-3', [ask('n3', 'Continue'), answer('b3', will), ...later])]
  assert.deepEqual(joined(record, held).map(one => [one.status, one.completedAt ?? null]), [['interrupted', END], ['interrupted', END + 7], ['completed', null]])
})

test('where nothing was cut, a card and an end time stay with the step they came after', () => {
  const card = { id: itemId('card'), type: 'publication', title: 'PR 1' } as unknown as AgentItem
  const passed = (n: number) => turn(`turn-${n}`, [ask(`n${n}`, 'test'), command(`toolu_${n}`), answer(`b${n}`, 'Passed.')])
  const turns = joined([turn('turn-1', [ask('n1', 'go'), answer('b1', 'Other words')]), passed(2), passed(3)],
    [turn('turn-1', [ask('u1', 'go'), answer('a1', 'One')]), turn('turn-2', [ask('u2', 'test'), command('toolu_2'), answer('a2', 'Passed.'), card], { completedAt: END })])
  assert.deepEqual(turns.map(one => [one.items.some(item => item.type === 'publication'), one.completedAt ?? null]), [[false, null], [true, END], [false, null]])
})

test('a turn of the record that goes on with a later ask stays as the record has it', () => {
  for (const end of [quit, running, stop]) {
    const [one, ...more] = joined([turn('turn-1', [ask('n1', 'go'), answer('b1', HALF), ask('n2', 'Continue'), answer('b2', 'The rest.')])], [end('turn-1', [ask('u1', 'go'), answer('a1', HALF)]), turn('turn-2', [ask('u2', 'Continue'), answer('a2', 'The rest.')])])
    assert.deepEqual([one!.status, one!.error, one!.completedAt, one!.durationMs, more.length], ['completed', undefined, undefined, undefined, 0])
  }
})

test('whatever the two histories are, each cut is told once, on its own ask', () => {
  let seed = 20_261_229
  const next = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor(seed / 65_536) % n }
  const words = ['go on', 'why?', 'fix it', 'yes']
  let cuts = 0
  for (let round = 0; round < 600; round++) {
    const truth = Array.from({ length: 1 + next(8) }, (_, i) => ({ text: words[next(words.length)]!, reply: `answer ${i}`, cut: next(3) === 0 }))
    // One of the two lacks some. Where each lacks another ask in the same words, nothing tells the two apart.
    const lacks = next(2) ? 'desk' : 'record'
    const held = truth.map((one, i) => { const items = [ask(`turn-${i + 1}-user`, one.text), answer(`a${i}`, one.reply)]; return one.cut ? quit(`turn-${i + 1}`, items, END + i) : turn(`turn-${i + 1}`, items) }).filter(() => lacks === 'record' || next(4) > 0)
    const record: Turn[] = []
    truth.forEach((one, i) => {
      if (lacks === 'record' && next(4) === 0) return
      record.push(turn(`turn-${record.length + 1}`, [ask(`n${i}`, one.text), answer(`b${i}`, one.reply)]))
    })
    if (!record.length || !held.length) continue
    const out = joined(record, held)
    const ended = held.filter(one => one.error)
    for (const one of ended) {
      cuts++
      const told = out.filter(other => other.completedAt === one.completedAt)
      assert.equal(told.length, 1, `round ${round}: told ${told.length} times`)
      assert.ok(told[0]!.error?.message === QUIT_CUT_MESSAGE && said(told[0]!).endsWith(said(one)), `round ${round}: ${said(told[0]!)} has the end of ${said(one)}`)
    }
    assert.equal(out.filter(one => one.status !== 'completed').length, ended.length, `round ${round}`)
  }
  assert.ok(cuts > 300)
})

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

for (const joins of [true, false]) test(`a desk killed while an answer is being written has what was on screen, and says why it ends there, for an agent whose record is ${joins ? 'joined' : 'only read'}`, async t => {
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
