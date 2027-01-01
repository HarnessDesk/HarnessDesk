import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { CodexRuntime } from '@harnessdesk/adapter-codex'
import { itemId, runtimeId, sessionId, turnElapsedMs, turnId, type AgentEvent, type AgentItem, type PhoneWorkTurn, type Session, type Turn } from '@harnessdesk/protocol'

import { CLOSED_CUT_MESSAGE } from '../src/cut-turn.js'
import { HeardSince } from '../src/heard-since.js'
import { buildThread } from '../src/phone-thread.js'
import { reconcileProseReplay } from '../src/reconcile-prose.js'
import { TranscriptStore } from '../src/transcripts.js'
import type { FakeRuntime } from './fixtures/fake-runtime.js'
import { Client, halt, start, stop, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * Minutes without a network are not work: the desk records on each turn when
 * the connection went and when it came back, keeps that through a restart, and
 * the phone's figures leave it out.
 */

const FAKE = fileURLToPath(new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url))
const CODEX = runtimeId('codex')

const offlineTurn = async (t: TestContext, ending?: 'gaveUp') => {
  const dir = tempDir('hd-offline-')
  const codexHome = join(dir, 'codex-home'), cwd = join(dir, 'work')
  await mkdir(codexHome, { recursive: true })
  await mkdir(cwd, { recursive: true })
  // The scripted Codex keeps its threads in this folder, so the one a restarted desk starts still has the conversation.
  const env = { FAKE_CODEX_MODE: 'offline', HARNESSDESK_CODEX_PROCESS_GROUP: randomUUID(), FAKE_CODEX_MCP_CHILDREN: join(dir, 'children.ndjson'), ...(ending ? { FAKE_CODEX_OFFLINE: ending } : {}) }
  const codex = () => new CodexRuntime({ id: CODEX, codexHome, binaryPath: FAKE, env }) as unknown as FakeRuntime
  const desk = await start({}, undefined, codex())
  const client = await Client.connect(desk.server)
  // Registered before anything can fail, so a failed assertion still closes the desk; stopping it twice is harmless.
  let halted = false
  const halting = async () => { if (halted) return; halted = true; client.close(); await halt(desk) }
  t.after(halting)
  const { id } = await client.call('session/create', { runtime: CODEX, options: { cwd } }) as Session
  await client.call('turn/send', { runtime: CODEX, sessionId: id, input: [{ type: 'text', text: 'Does the build pass?' }] })
  await until(() => client.events.some(event => event.type === 'turn/completed'), 10_000, 'the turn to end')
  return { desk, client, id, codex, halting }
}

for (const [name, ending, key] of [
  ['the connection came back', undefined, 'backAt'],
  ['the turn ended without it', 'gaveUp', 'endedAt'],
] as const) test(`a turn keeps when the connection went and that ${name}, through a restart of the desk`, async t => {
  const { desk, client, id, codex, halting } = await offlineTurn(t, ending)
  const told = client.events.flatMap(event => event.type === 'turn/connection' ? [event.gaps] : [])
  assert.ok(told.length >= 2, 'the window hears it go, and hears how it ended')
  assert.deepEqual(Object.keys(told[0]![0]!), ['wentAt'])
  const held = desk.host.registry.get(CODEX, id)!.session.turns.at(-1)!
  assert.equal(held.connectionGaps?.length, 1, 'two tries are one stretch')
  assert.deepEqual(Object.keys(held.connectionGaps![0]!).sort(), ['wentAt', key].sort())
  await halting()

  const again = await start({}, desk.stateDir, codex())
  const window = await Client.connect(again.server)
  t.after(async () => { window.close(); await stop(again) })
  const read = await window.call('session/read', { runtime: CODEX, sessionId: id }) as Session
  assert.equal(read.turns.at(-1)!.id, held.id, 'the same turn, read back from the agent')
  assert.deepEqual(read.turns.at(-1)!.connectionGaps, held.connectionGaps)
})

const T0 = Date.UTC(2026, 11, 30, 12)
const MIN = 60_000
const item = (id: string, type: string, extra: object = {}): AgentItem =>
  ({ id: itemId(id), type, text: 'x', command: 'ls', cwd: '/repo', origin: 'agent', actions: [], content: [{ type: 'text', text: 'x' }], summary: [], status: 'completed', ...extra }) as unknown as AgentItem
const turn = (items: AgentItem[], extra: Partial<Turn> = {}): Turn => ({ id: turnId('t1'), items, status: 'completed', startedAt: T0, completedAt: T0 + 6 * MIN, durationMs: 6 * MIN, ...extra })
const session = (turns: Turn[]): Session => ({
  id: sessionId('s1'), runtime: CODEX, cwd: '/repo', status: { type: 'idle' }, createdAt: 1, updatedAt: 2, turns, itemsLoaded: true,
})
const gaps = [{ wentAt: T0 + MIN, backAt: T0 + 5 * MIN }]
const items = [item('u', 'userMessage'), item('c', 'command', { startedAt: T0, completedAt: T0 + 10_000, durationMs: 10_000 }), item('a', 'assistantMessage')]

const withStore = async (fn: (store: TranscriptStore) => Promise<void>): Promise<void> => {
  const directory = join(tempDir('hd-offline-store-'), 'transcripts')
  await mkdir(directory)
  const store = new TranscriptStore(directory)
  try { await fn(store) } finally { await store.close() }
}

test('a replay that has never heard of the waits keeps them', async () => {
  await withStore(async (store) => {
    store.record(session([turn(items, { connectionGaps: gaps })]), { now: true })
    await store.flush()
    for (const replayed of [items, [items[0]!, items[2]!]]) {
      const read = await store.enrich(session([turn(replayed, { durationMs: null })]))
      assert.deepEqual(read.turns[0]!.connectionGaps, gaps)
      assert.equal(turnElapsedMs(read.turns[0]!, T0), 2 * MIN)
    }
  })
})

test('a desk that died with the connection away ends the wait at its last save', async () => {
  await withStore(async (store) => {
    const wentAt = Date.now() - 10
    store.record(session([turn(items, { status: 'inProgress', startedAt: wentAt - MIN, completedAt: null, durationMs: null, connectionGaps: [{ wentAt }] })]), { now: true })
    await store.flush()
    const read = (await store.enrich(session([turn(items, { startedAt: wentAt - MIN, completedAt: null, durationMs: null })]))).turns[0]!
    assert.equal(read.error?.message, CLOSED_CUT_MESSAGE)
    assert.equal(read.connectionGaps![0]!.endedAt, read.completedAt)
    const worked = turnElapsedMs(read, Date.now())!
    assert.ok(worked >= MIN - 100 && worked <= MIN + 100, String(worked))
  })
})

const phone = (turns: Turn[]) => buildThread({
  id: 'codex:s1', session: session(turns), running: turns.some(one => one.status === 'inProgress'), project: 'project', pending: [], decided: [],
}, { home: '/Users/jane', seat: 'Agent' })
const folds = (turns: Turn[]) => phone(turns).turns.filter((row): row is Extract<PhoneWorkTurn, { type: 'work' }> => row.type === 'work')

test("the phone's seconds leave the wait out, and its words say it", () => {
  const [before] = folds([turn(items)])
  assert.equal(before!.seconds, 360)
  const [fold] = folds([turn(items, { connectionGaps: gaps })])
  assert.equal(fold!.seconds, 120)
  assert.equal(fold!.summary, `4m 0s without a connection · ${before!.summary}`)
  // A blip is taken off and not remarked on.
  const [blip] = folds([turn(items, { connectionGaps: [{ wentAt: T0 + MIN, backAt: T0 + MIN + 5_000 }] })])
  assert.equal(blip!.seconds, 355)
  assert.equal(blip!.summary, before!.summary)
  // A turn that only answered counts nothing: the wait is all there is to say beside its time.
  const [answer] = folds([turn([items[0]!, items[2]!], { connectionGaps: gaps })])
  assert.deepEqual([answer!.seconds, answer!.summary], [120, '4m 0s without a connection'])
})

// The iPhone knows a stopped fold by its words: "Stopped" first, or ", then stopped" last. The wait goes between.
test('a stopped turn still says it stopped where the phone looks for it', () => {
  const stopped = (list: AgentItem[], waits = gaps) => folds([turn(list, { status: 'interrupted', ...(waits.length ? { connectionGaps: waits } : {}) })]).at(-1)!.summary
  const thought = item('r', 'reasoning', { summary: ['Thinking'] })
  const edit = item('f', 'fileChange', { changes: [{ path: '/repo/a.ts', kind: { type: 'update' }, diff: '' }] })
  const nothing = [items[0]!, thought]
  const changed = [items[0]!, edit, items[2]!, thought]
  assert.equal(stopped(nothing, []), 'Stopped, nothing was written')
  assert.equal(stopped(nothing), 'Stopped, 4m 0s without a connection, nothing was written')
  assert.equal(stopped(changed, []), 'Stopped')
  assert.equal(stopped(changed), 'Stopped, 4m 0s without a connection')
  const counted = [items[0]!, items[1]!]
  assert.match(stopped(counted, []), /, then stopped$/)
  assert.equal(stopped(counted), `4m 0s without a connection · ${stopped(counted, [])}`)
})

test('a stretch of work that was all wait does not get the wait back from its steps', () => {
  const list = [
    items[0]!, items[1]!, item('a1', 'assistantMessage'),
    item('r', 'reasoning', { summary: ['Thinking'], startedAt: T0 + MIN, completedAt: T0 + 5 * MIN, durationMs: 4 * MIN }),
    item('a2', 'assistantMessage'),
  ]
  assert.deepEqual(folds([turn(list, { connectionGaps: gaps })]).map(fold => fold.seconds), [10, 0])
})

test('waits heard while the saved copy could not be read are laid on it, and take none away', () => {
  const connection = (told: Turn['connectionGaps']): AgentEvent => ({ type: 'turn/connection', sessionId: sessionId('s1'), turnId: turnId('t1'), gaps: told! })
  const laid = (saved: Turn, ...events: AgentEvent[]) => {
    const heard = new HeardSince({ ...session([]), itemsLoaded: false })
    for (const event of events) heard.hear(event)
    return heard.on(session([saved])).turns[0]!
  }
  const open = [{ wentAt: T0 + MIN }], two = [...gaps, { wentAt: T0 + 5.5 * MIN, endedAt: T0 + 6 * MIN }]
  // The copy has none, and its turn has ended: the wait is the desk's own, so it is kept with the turn all the same.
  assert.deepEqual(laid(turn(items), connection(open), connection(gaps)).connectionGaps, gaps)
  // What the copy has is never shortened or opened again.
  assert.deepEqual(laid(turn(items, { connectionGaps: two }), connection(gaps)).connectionGaps, two)
  assert.deepEqual(laid(turn(items, { connectionGaps: gaps }), connection(open)).connectionGaps, gaps)
  assert.deepEqual(laid(turn(items, { connectionGaps: gaps }), connection(two)).connectionGaps, two)
  // The rest of the turn is as it was saved.
  assert.deepEqual(laid(turn(items), connection(gaps)), turn(items, { connectionGaps: gaps }))
})

test('a replay that renames a turn and adds to it keeps the waits it was watched with', () => {
  const user = item('u', 'userMessage'), answer = item('a', 'assistantMessage', { text: 'First.' })
  const held = session([turn([user, answer], { connectionGaps: gaps })])
  const renamed: Turn = { id: turnId('r1'), status: 'completed', items: [user, answer, item('a2', 'assistantMessage', { text: 'More.' })] }
  const result = reconcileProseReplay(session([renamed]), held)
  assert.equal(result.kind, 'reconciled')
  assert.deepEqual(result.kind === 'reconciled' ? result.session.turns[0]!.connectionGaps : null, gaps)
  // Split apart, nothing says which half waited: neither claims it.
  const split = reconcileProseReplay(session([
    { id: turnId('r1'), status: 'completed', items: [user] },
    { id: turnId('r2'), status: 'completed', durationMs: 1000, items: [answer] },
  ]), held)
  assert.equal(split.kind, 'reconciled')
  assert.ok(split.kind === 'reconciled' && split.session.turns.every(one => one.connectionGaps === undefined))
})
