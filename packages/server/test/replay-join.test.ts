import assert from 'node:assert/strict'
import { replayDifferences } from '../src/reconcile-prose.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { itemId, sessionId, turnId, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { TranscriptDatabase } from '../src/transcript-database.js'
import { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'

/*
 * A conversation the desk and the agent tell differently goes on being saved
 * (decisions, 2026-12-28 and 2026-12-30). It used to be set aside: what was
 * written from then on was in memory only, and the next restart lost it.
 */

const ask = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'userMessage', content: [{ type: 'text', text }] })
const answer = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'assistantMessage', text })
const command = (id: string, line: string): AgentItem => ({ id: itemId(id), type: 'command', command: line, cwd: '/synthetic', origin: 'agent', actions: [], output: 'ok', status: 'completed', exitCode: 0 } as unknown as AgentItem)
const note = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'notice', kind: 'conversation:warning', text })
const turn = (id: string, items: AgentItem[], extra: Partial<Turn> = {}): Turn => ({ id: turnId(id), status: 'completed', items, ...extra })
const words = (turns: readonly Turn[]) => turns.flatMap(one => one.items.flatMap(item => item.type === 'userMessage'
  ? item.content.flatMap(part => part.type === 'text' ? [part.text] : [])
  : item.type === 'assistantMessage' ? [item.text] : item.type === 'command' ? [`$ ${item.command}`] : item.type === 'notice' ? [`notice: ${item.text}`] : []))
const DIFFERS = 'The agent’s own history of this chat is different. HarnessDesk keeps showing and saving this copy.'

test('a copy that differs only in spacing or in what a picture is called is not said to be different', () => {
  const picture = (name?: string): AgentItem => ({ id: itemId('turn-2-user'), type: 'userMessage', content: [{ type: 'image', url: 'data:image/png;base64,AAA', ...(name ? { name } : {}) }] })
  const differs = (desk: AgentItem, record: AgentItem) => { const found = replayDifferences([turn('turn-2', [desk])], [turn('turn-2', [record])]); return [found.deskItems, found.replayItems] }
  assert.deepEqual(differs(ask('turn-2-user', 'if a:\n    b()'), ask('turn-2-user', 'if a: b()')), [{}, {}])
  assert.deepEqual(differs(picture('Pasted image'), picture()), [{}, {}])
  assert.deepEqual(differs(ask('turn-2-user', 'if a: b()'), ask('turn-2-user', 'if a: c()')), [{ userMessage: 1 }, { userMessage: 1 }])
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

for (const complete of [true, false]) for (const renumbered of [true, false]) test(`a file, a picture and an indent are shown once and saved as they were sent (${complete ? 'complete' : 'lossy'} record, ${renumbered ? 'other' : 'the same'} numbers)`, async t => {
  type Content = Extract<AgentItem, { type: 'userMessage' }>['content']
  const dir = await scratch(t), sid = sessionId('attached'), first = make(complete), before = await makeHost(t, dir, first)
  const text = (said: string) => ({ type: 'text' as const, text: said }), png = { type: 'image' as const, url: 'data:image/png;base64,AAA' }
  const history = (id: string, told: readonly Content[]) => told.map((content, i) => turn(`${id}${i}`, [{ id: itemId(`${id}u${i}`), type: 'userMessage', content }, answer(`${id}a${i}`, `Answer ${i}.`)]))
  const sent: Content[] = [[text('first')], [{ ...png, name: 'Pasted image' }], [{ type: 'mention', name: 'a.ts', path: '/w/a.ts' }, text('explain')], [text('if a:\n    b()')]]
  const told: Content[] = [[text('first')], [png], [text('[@a.ts](file:///w/a.ts)'), text('explain')], [text('if a: b()')]]
  const start: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  first.emit({ type: 'session/started', session: { ...start, turns: history('t', sent) } })
  await before.dispose()
  const asked = (turns: readonly Turn[]) => turns.flatMap(one => one.items.flatMap((item): readonly unknown[] => item.type === 'userMessage' ? [item.content] : item.type === 'notice' ? [item.text] : []))
  for (const opening of ['first', 'second']) {
    const runtime = make(complete), record: Session = { ...start, turns: history(renumbered ? 'r' : 't', told) }
    runtime.readSession = async () => { runtime.emit({ type: 'session/started', session: structuredClone(record) }); return structuredClone(record) }
    const host = await makeHost(t, dir, runtime), read = await host.call('session/read', { runtime: runtime.info.id, sessionId: sid }) as Session
    await host.dispose()
    assert.deepEqual([asked(read.turns), asked(stored(dir, sid))], [sent, sent], `the ${opening} opening`)
  }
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

test('a turn that starts while the record is read costs nothing the desk holds', async t => {
  const dir = await scratch(t), sid = sessionId('meanwhile')
  const first = make(true), before = await makeHost(t, dir, first)
  const start: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const known = turn('turn-1', [ask('turn-1-user', 'first'), answer('a1', 'one')])
  first.emit({ type: 'session/started', session: { ...start, turns: [known, turn('turn-2', [ask('turn-2-user', 'only on the desk'), answer('a2', 'saw this')])] } })
  await before.dispose()
  const next = make(true), host = await makeHost(t, dir, next), runtime = next.info.id
  let answerRead = (): void => {}
  const slow = new Promise<void>(resolve => { answerRead = resolve })
  let reads = 0
  next.readSession = async () => { if (++reads === 1) await slow; return structuredClone({ ...start, turns: [known] }) }
  const reading = host.call('session/read', { runtime, sessionId: sid }) as Promise<Session>
  while (reads === 0) await new Promise(resolve => setTimeout(resolve, 5))
  await host.call('session/resume', { runtime, sessionId: sid })
  const third = turn('turn-r-2', [ask('turn-r-2-user', 'third'), answer('a3', 'done')])
  next.emit({ type: 'turn/started', sessionId: sid, turn: { ...third, status: 'inProgress', items: [third.items[0]!] } })
  answerRead()
  const shown = ['first', 'one', 'only on the desk', 'saw this', 'third']
  assert.deepEqual(words((await reading).turns), shown)
  // The agent announces the chat again while the turn goes on.
  next.emit({ type: 'session/started', session: structuredClone({ ...start, turns: [known, { ...third, status: 'inProgress', items: [third.items[0]!] }] }) })
  assert.deepEqual(words(host.registry.get(runtime, sid)!.session.turns), shown)
  next.emit({ type: 'item/completed', sessionId: sid, turnId: third.id, item: third.items[1]! })
  next.emit({ type: 'turn/completed', sessionId: sid, turn: third })
  await host.dispose()
  assert.deepEqual(words(stored(dir, sid)), [...shown, 'done'])
})

test('a standing order the agent never got is there at every opening, with what followed it', async t => {
  const dir = await scratch(t), sid = sessionId('order')
  const first = make(true), before = await makeHost(t, dir, first)
  const start: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const order = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'notice', kind: 'agentBrief', text })
  const known = turn('turn-1', [ask('turn-1-user', 'first'), answer('a1', 'one')]), mine = [ask('turn-2-user', 'my question'), answer('a2', 'my answer')]
  first.emit({ type: 'session/started', session: { ...start, turns: [known, turn('turn-2', [order('turn-2-user', 'Do the review')]), turn('turn-r-2', [ask('turn-r-2-user', 'my question'), mine[1]!]), turn('turn-4', [order('turn-4-user', 'Do it again'), note('n', 'The agent stopped.')])] } })
  const expected = ['first', 'one', 'notice: Do the review', 'my question', 'my answer', 'notice: Do it again', 'notice: The agent stopped.']
  await before.dispose()
  for (let opening = 1; opening <= 3; opening++) {
    const next = make(true), host = await makeHost(t, dir, next)
    // Slow enough that nothing of the desk's copy is still waiting to be saved.
    next.readSession = async () => { await new Promise(resolve => setTimeout(resolve, 1_500)); return structuredClone({ ...start, turns: [known, turn('turn-2', mine)] }) }
    assert.deepEqual(words((await host.call('session/read', { runtime: next.info.id, sessionId: sid }) as Session).turns), expected, `opening ${opening}`)
    await host.dispose()
    assert.deepEqual(words(stored(dir, sid)), expected, `saved after opening ${opening}`)
  }
})

test('a steer in the running turn stays when a record without it is read meanwhile', async t => {
  const dir = await scratch(t), runtime = make(true), host = await makeHost(t, dir, runtime)
  const created = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as Session
  await host.call('session/close', { runtime: created.runtime, sessionId: created.id }).catch(() => {})
  let answerRead = (): void => {}
  const slow = new Promise<void>(resolve => { answerRead = resolve })
  let reads = 0
  runtime.readSession = async () => { reads++; await slow; return { ...created, itemsLoaded: true, turns: [{ ...turn('t1', [ask('u1', 'first'), command('c1', 'ls'), command('c2', 'ls'), answer('a1', 'one')]), status: 'inProgress' }] } }
  const reading = host.call('session/read', { runtime: created.runtime, sessionId: created.id }) as Promise<Session>
  while (reads === 0) await new Promise(resolve => setTimeout(resolve, 5))
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: [] } })
  runtime.emit({ type: 'turn/started', sessionId: created.id, turn: { ...turn('t1', [ask('u1', 'first')]), status: 'inProgress' } })
  runtime.emit({ type: 'item/completed', sessionId: created.id, turnId: turnId('t1'), item: ask('steer', 'and quickly') })
  answerRead()
  assert.ok(words((await reading).turns).includes('and quickly'))
  assert.ok(words(host.registry.get(created.runtime, created.id)!.session.turns).includes('and quickly'))
})

test('two long histories with nothing in common keep the desk\'s copy, and the chat says so', async t => {
  const dir = await scratch(t), sid = sessionId('too-long'), size = 3_001
  const first = make(true), before = await makeHost(t, dir, first)
  const start: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const many = (side: string) => Array.from({ length: size }, (_, i) => turn(`${side}${i}`, [ask(`${side}u${i}`, `${side} ask ${i}`)]))
  first.emit({ type: 'session/started', session: { ...start, turns: many('desk') } })
  await before.dispose()
  const next = make(true), after = await makeHost(t, dir, next)
  // Slow enough that nothing of the desk's copy is still waiting to be saved.
  next.readSession = async () => { await new Promise(resolve => setTimeout(resolve, 2_000)); return { ...start, turns: many('agent') } }
  const read = await after.call('session/read', { runtime: next.info.id, sessionId: sid }) as Session
  const expected = [...words(many('desk')), `notice: ${DIFFERS}`]
  assert.deepEqual(words(read.turns), expected)
  await after.dispose()
  assert.deepEqual(words(stored(dir, sid)), expected)
})

test('a record that differs in its timings only is not said to be different', async t => {
  const dir = await scratch(t), runtime = make(false), host = await makeHost(t, dir, runtime)
  const created = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as Session
  const done = turn('t1', [ask('u1', 'first'), { ...command('c1', 'ls'), durationMs: 12, completedAt: 5 } as AgentItem, answer('a1', 'one')])
  say(runtime, created.id, done)
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: [turn('t1', [ask('u1', 'first'), command('c1', 'ls'), answer('a1', 'one')])] } })
  assert.deepEqual(words(host.registry.get(created.runtime, created.id)!.session.turns), ['first', '$ ls', 'one'])
  await host.dispose()
  assert.deepEqual(words(stored(dir, created.id)), ['first', '$ ls', 'one'])
})
