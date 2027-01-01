import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { itemId, sessionId, turnId, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { TranscriptStore } from '../src/transcripts.js'
import { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'

/*
 * A turn that gave up for want of a connection. The agent's own record says it
 * in the answer's place, and calls the turn completed: its bridge puts the
 * desk's sentence there, and the failure the desk saw is what stands.
 */

const LINE = 'No connection. Claude Code stopped trying.'
const ask = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'userMessage', content: [{ type: 'text', text }] })
const answer = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'assistantMessage', text })
const turn = (id: string, items: AgentItem[], extra: Partial<Turn> = {}): Turn => ({ id: turnId(id), status: 'completed', items, ...extra })
const gaveUp = { status: 'failed', error: { message: LINE, code: 'network', providerReason: 'Connection refused' } } as const
const base = (): Session => ({ ...new FakeSession(new FakeRuntime(), sessionId('net'), { cwd: '/synthetic', model: 'fake-1' }, {}).snapshot(), itemsLoaded: true })

const reopened = async (t: TestContext, held: Turn[], record: Turn[]) => {
  const root = await mkdtemp(join(tmpdir(), 'hd-gave-up-')), store = new TranscriptStore(join(root, 'transcripts'))
  t.after(async () => { await rm(root, { recursive: true, force: true }) })
  return store.enrichReplay({ ...base(), turns: record }, { ...base(), turns: held }).turns
}
const read = (turns: readonly Turn[]) => turns.map((one) => [one.status, one.error?.message ?? null, ...one.items.map((item) => item.type === 'userMessage' ? item.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('') : 'text' in item ? item.text : item.type)])

test('a turn that gave up before it said anything comes back failed, with its reason', async (t) => {
  const turns = await reopened(t,
    [turn('turn-1', [ask('turn-1-user', 'fix the build')], gaveUp), turn('turn-2', [ask('turn-2-user', 'try the tests'), answer('a2', 'They pass.')])],
    [turn('turn-1', [ask('turn-1-user', 'fix the build'), answer('turn-1-a1', LINE)]), turn('turn-2', [ask('turn-2-user', 'try the tests'), answer('a2', 'They pass.')])])
  assert.deepEqual(read(turns), [['failed', LINE, 'fix the build'], ['completed', null, 'try the tests', 'They pass.']])
  assert.equal(turns[0]?.error?.providerReason, 'Connection refused')
})

test('what it had said before it gave up stays, under the same failure', async (t) => {
  const turns = await reopened(t,
    [turn('turn-1', [ask('turn-1-user', 'fix the build'), answer('a1', 'I read the first file.')], gaveUp)],
    [turn('turn-1', [ask('turn-1-user', 'fix the build'), answer('a1', 'I read the first file.'), answer('turn-1-a2', LINE)])])
  assert.deepEqual(read(turns), [['failed', LINE, 'fix the build', 'I read the first file.']])
})

test('a turn that gave up on a slow service comes back failed too', async (t) => {
  const line = 'No answer in time. Claude Code stopped trying.'
  const turns = await reopened(t,
    [turn('turn-1', [ask('turn-1-user', 'fix the build')], { status: 'failed', error: { message: line, code: 'network' } })],
    [turn('turn-1', [ask('turn-1-user', 'fix the build'), answer('turn-1-a1', line)])])
  assert.deepEqual(read(turns), [['failed', line, 'fix the build']])
})

test('the sentence is left alone where the desk saw no such failure', async (t) => {
  const turns = await reopened(t,
    [turn('turn-1', [ask('turn-1-user', 'say it'), answer('a1', LINE)])],
    [turn('turn-1', [ask('turn-1-user', 'say it'), answer('a1', LINE)])])
  assert.deepEqual(read(turns), [['completed', null, 'say it', LINE]])
})

test('after a restart the whole desk shows the failure, the next ask on its own, and nothing about histories differing', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-gave-up-host-')), hosts: Host[] = []
  t.after(async () => { for (const host of hosts) await host.dispose().catch(() => {}); await rm(dir, { recursive: true, force: true }) })
  const make = () => new FakeRuntime({ capabilities: { completeReplay: true } })
  const open = async (runtime: FakeRuntime) => {
    const host = new Host({ logger: silent, state: new StateStore(join(dir, 'state.json')), builtinAgents: dir, catalogRefreshMs: 0, idleStopMs: 0 })
    hosts.push(host)
    host.register(runtime)
    await host.start()
    return host
  }
  const runtime = make(), before = await open(runtime), sid = sessionId('net')
  const start: Session = { ...new FakeSession(runtime, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  runtime.emit({ type: 'session/started', session: start })
  const run = (live: Turn, ended: Partial<Turn>) => {
    runtime.emit({ type: 'turn/started', sessionId: sid, turn: { ...live, status: 'inProgress', startedAt: Date.now() - 1_000 } })
    runtime.emit({ type: 'turn/completed', sessionId: sid, turn: { ...live, startedAt: Date.now() - 1_000, completedAt: Date.now(), durationMs: 1_000, ...ended } })
  }
  run(turn('turn-1', [ask('turn-1-user', 'fix the build')]), gaveUp)
  run(turn('turn-2', [ask('turn-2-user', 'try the tests'), answer('a2', 'They pass.')]), { status: 'completed' })
  await before.dispose()
  const record: Session = { ...start, turns: [turn('turn-1', [ask('turn-1-user', 'fix the build'), answer('turn-1-a1', LINE)]), turn('turn-2', [ask('turn-2-user', 'try the tests'), answer('a2', 'They pass.')])] }
  for (const opening of ['first', 'second']) {
    const again = make()
    again.readSession = async () => { again.emit({ type: 'session/started', session: structuredClone(record) }); return structuredClone(record) }
    const host = await open(again), body = await host.call('session/read', { runtime: again.info.id, sessionId: sid }) as Session
    await host.dispose()
    assert.deepEqual(read(body.turns), [['failed', LINE, 'fix the build'], ['completed', null, 'try the tests', 'They pass.']], `the ${opening} opening`)
    assert.equal(body.turns[0]?.error?.providerReason, 'Connection refused', `the ${opening} opening`)
  }
})
