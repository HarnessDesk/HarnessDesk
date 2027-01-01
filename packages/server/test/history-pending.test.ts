import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { itemId, turnId, type AgentItem, type PhoneWorkThread, type Session, type Turn } from '@harnessdesk/protocol'

import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { TranscriptDatabase } from '../src/transcript-database.js'
import { TranscriptStore } from '../src/transcripts.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/*
 * A conversation whose saved history cannot be joined to what comes in, whatever the reason: it is never silent, and
 * nothing the desk heard is thrown away for it.
 */

const answer = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'assistantMessage', text })
const words = (turns: readonly Turn[]) => turns.map(turn => turn.items.map(item => item.type === 'assistantMessage' ? item.text : item.type))

async function letGo(t: TestContext, first: readonly (readonly [string, ...AgentItem[]])[] = [['one', answer('one-a', 'the first answer')]], name?: string, whole = false) {
  const root = tempDir('hd-history-pending-')
  const host = new Host({ logger: silent, state: new StateStore(join(root, 'state.json')), builtinAgents: root, catalogRefreshMs: 0 })
  let ended: Promise<void> | undefined
  const end = () => ended ??= host.dispose()
  t.after(() => end().catch(() => {}))
  const runtime = new FakeRuntime(whole ? { capabilities: { completeReplay: true } } : {})
  host.register(runtime)
  await host.start()
  const { id } = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: root } }) as Session
  const address = { runtime: runtime.info.id, sessionId: id }
  const turn = (name: string, ...items: AgentItem[]) => {
    runtime.emit({ type: 'turn/started', sessionId: id, turn: { id: turnId(name), status: 'inProgress', items: [] } })
    for (const item of items) runtime.emit({ type: 'item/completed', sessionId: id, turnId: turnId(name), item })
  }
  const over = (name: string) => runtime.emit({ type: 'turn/completed', sessionId: id, turn: { id: turnId(name), status: 'completed', items: [] } })
  if (name) runtime.emit({ type: 'session/title', sessionId: id, title: name })
  for (const [name, ...items] of first) { turn(name, ...items); over(name) }
  await host.call('session/close', address)
  const record = host.registry.get(address.runtime, id)!
  assert.equal(record.session.itemsLoaded, false, 'the desk let go of it')
  const db = <T>(work: (db: TranscriptDatabase) => T): T => { const at = new TranscriptDatabase(join(root, 'sessions.sqlite')); try { return work(at) } finally { at.close() } }
  const told: Session[] = []
  host.addBroadcaster(one => { if (one.method === 'event' && one.params.event.type === 'session/started') told.push(one.params.event.session) })
  let warned = 0
  host.addBroadcaster(one => { if (one.method === 'event' && one.params.event.type === 'notice' && /could not be saved/.test(one.params.event.message)) warned++ })
  return { host, address, record, turn, over, end, told, warned: () => warned,
    /** Another writer brings the copy on: a turn the desk did not hear. */
    moveOn: () => db(at => { const kept = at.read(address.runtime, id)!; at.write({ ...kept, turns: [...kept.turns, { id: turnId('two'), status: 'completed', items: [answer('two-a', 'an answer from elsewhere')] }] }) }),
    /** Another writer puts other turns in the copy. */
    moveTo: (turns: (kept: readonly Turn[]) => readonly Turn[]) => db(at => { const kept = at.read(address.runtime, id)!; at.write({ ...kept, turns: turns(kept.turns) }) }),
    /** The agent, opened again, tells its record of the past. */
    tellsAgain: (turns: readonly Turn[]) => runtime.emit({ type: 'session/started', session: { ...record.session, turns, itemsLoaded: true } }),
    item: (name: string, item: AgentItem) => runtime.emit({ type: 'item/completed', sessionId: id, turnId: turnId(name), item }),
    /** The agent tries again: with no connection, or for another reason, which says that it is back. */
    retries: (offline: boolean) => runtime.emit({ type: 'error', sessionId: id, error: { code: 'unknown', message: 'Trying again', retrying: true, retry: offline ? { offline: true } : {} } }),
    warns: (message: string) => runtime.emit({ type: 'notice', class: 'conversation', level: 'warning', sessionId: id, message }),
    kept: () => db(at => at.read(address.runtime, id))!.turns,
    names: (title: string) => runtime.emit({ type: 'session/title', sessionId: id, title }),
    name: () => db(at => at.read(address.runtime, id))!.title,
    saved: () => words(db(at => at.read(address.runtime, id))?.turns ?? []),
    read: () => host.call('session/read', address) as Promise<Session>,
    thread: () => host.call('workspace/thread/read', { id: `${address.runtime}:${id}` }) as Promise<PhoneWorkThread>,
  }
}
/** No copy can be read as the first words come in, as while a read is writing one. Answers how to end that. */
const unreadable = (t: TestContext, ...also: ('recover' | 'recoverSaved')[]) => {
  const mocks = [t.mock.method(TranscriptStore.prototype, 'readRetainedTurnsAtBase', () => null), t.mock.method(TranscriptStore.prototype, 'readOtherBody', () => null),
    ...also.map(name => t.mock.method(TranscriptStore.prototype, name, async () => null))]
  return () => { for (const mock of mocks) mock.mock.restore() }
}
const shown = (thread: PhoneWorkThread) => thread.turns.flatMap(row => row.type === 'agent' ? [row.markdown] : [])

test('what comes in is shown on a saved copy that moved on, and is joined and saved once it can be', async t => {
  const chat = await letGo(t), ready = unreadable(t)
  chat.moveOn()
  chat.turn('three', answer('three-a', 'the words of now'))
  assert.equal(chat.record.transcriptIncomplete, true)
  const all = [['the first answer'], ['an answer from elsewhere'], ['the words of now']]
  const window = await chat.read(), phone = await chat.thread()
  assert.deepEqual(words(window.turns), all); assert.equal(window.historyPending, true)
  assert.deepEqual(shown(phone), all.flat()); assert.equal(phone.historyPending, true)
  await until(() => chat.told.some(session => session.historyPending === true && words(session.turns).at(-1)?.[0] === 'the words of now'), 5_000, 'a window to be told without asking')
  assert.deepEqual(chat.saved(), all.slice(0, 2), 'nothing is written over a copy that could not be read')
  ready()
  chat.over('three')
  assert.equal(chat.record.transcriptIncomplete, false)
  assert.deepEqual(words(chat.record.session.turns), all)
  await until(() => chat.saved().length === 3, 5_000, 'the words to be saved')
  assert.deepEqual(chat.saved(), all)
  await until(() => chat.told.at(-1)?.historyPending === undefined, 5_000, 'the windows to be told it is whole')
  assert.equal((await chat.read()).historyPending, undefined); assert.equal((await chat.thread()).historyPending, undefined)
  await chat.end()
})

test('the minutes without a connection that were heard meanwhile are saved with their turn, and read after a restart', async t => {
  const chat = await letGo(t), ready = unreadable(t)
  chat.moveOn()
  chat.turn('three', answer('three-a', 'the words of now'))
  chat.retries(true)
  assert.equal(chat.record.transcriptIncomplete, true)
  chat.retries(false)
  chat.retries(true)
  chat.over('three')
  assert.equal(chat.record.transcriptIncomplete, true, 'the turn is over and the copy still cannot be read')
  const heard = (await chat.read()).turns.at(-1)!.connectionGaps!
  assert.deepEqual(heard.map(gap => Object.keys(gap).sort()), [['backAt', 'wentAt'], ['backAt', 'wentAt']])
  ready()
  await chat.end()
  // The file is all that a desk started again has of it.
  assert.deepEqual(chat.kept().map(turn => [String(turn.id), turn.connectionGaps]), [['one', undefined], ['two', undefined], ['three', heard]])
})

test('opening it is enough to join it, with no more words from the agent', async t => {
  const chat = await letGo(t), ready = unreadable(t)
  chat.moveOn()
  chat.turn('three', answer('three-a', 'the words of now')); chat.over('three')
  assert.equal(chat.record.transcriptIncomplete, true)
  ready()
  const all = [['the first answer'], ['an answer from elsewhere'], ['the words of now']]
  assert.deepEqual(words((await chat.read()).turns), all)
  assert.equal((await chat.read()).historyPending, undefined)
  assert.deepEqual(chat.saved(), all)
  await chat.end()
})

test('a quit saves what came in, with the turn it cut', async t => {
  const chat = await letGo(t), ready = unreadable(t)
  chat.moveOn()
  chat.turn('three', answer('three-a', 'the words of now'))
  assert.equal(chat.record.transcriptIncomplete, true)
  ready()
  await chat.end()
  assert.deepEqual(chat.saved(), [['the first answer'], ['an answer from elsewhere'], ['the words of now']])
})

test('with nothing saved to be read at all, what comes in is shown by itself, and says that some is not', async t => {
  const chat = await letGo(t), ready = unreadable(t, 'recover', 'recoverSaved')
  chat.turn('two', answer('two-a', 'the words of now'))
  assert.equal(chat.record.transcriptIncomplete, true)
  const phone = await chat.thread()
  assert.deepEqual(shown(phone), ['the words of now']); assert.equal(phone.historyPending, true)
  await until(() => chat.told.some(session => session.historyPending === true && session.partialHistory === true), 5_000, 'a window to be told without asking')
  ready()
  chat.over('two')
  const all = [['the first answer'], ['the words of now']]
  assert.deepEqual(words(chat.record.session.turns), all)
  await until(() => chat.saved().length === 2, 5_000, 'the words to be saved')
  assert.deepEqual(shown(await chat.thread()), all.flat())
  await chat.end()
})

/** The disk takes nothing for a while. Answers how to end that. */
const fullDisk = (t: TestContext) => {
  const mock = t.mock.method(TranscriptDatabase.prototype, 'write', () => { throw new Error('The disk is full') })
  return () => mock.mock.restore()
}

for (const next of ['the next words', 'an opening', 'the quit'] as const) test(`a save that failed is made again with ${next}`, async t => {
  const chat = await letGo(t), space = fullDisk(t)
  chat.turn('two', answer('two-a', 'words on a full disk')); chat.over('two')
  chat.turn('three', answer('three-a', 'more of them')); chat.over('three')
  await until(() => chat.warned() > 0, 5_000, 'the person to be told')
  assert.equal((await chat.thread()).historyPending, true)
  assert.deepEqual(shown(await chat.thread()), ['the first answer', 'words on a full disk', 'more of them'])
  assert.deepEqual(chat.saved(), [['the first answer']])
  space()
  const all = [['the first answer'], ['words on a full disk'], ['more of them']]
  if (next === 'the next words') { chat.turn('four', answer('four-a', 'and the last')); chat.over('four'); all.push(['and the last']) }
  if (next === 'an opening') assert.equal((await chat.read()).historyPending, undefined)
  if (next === 'the quit') await chat.end()
  await until(() => chat.saved().length === all.length, 5_000, 'all of it to be saved')
  assert.deepEqual(chat.saved(), all)
  assert.equal(chat.warned(), 1, 'told once, however often it was tried')
  await chat.end()
})

const step = (id: string, command: string, output?: string, status: 'completed' | 'inProgress' = 'completed'): AgentItem => ({ id: itemId(id), type: 'command', command, cwd: '/w', origin: 'agent', actions: [], status,
  ...(output === undefined ? {} : { output }) })
const ended = (name: string, ...items: AgentItem[]): Turn => ({ id: turnId(name), status: 'completed', items })
/** Each row in a few words, turn by turn. */
const rows = (turns: readonly Turn[]) => turns.map(one => [String(one.id), ...one.items.map(item => item.type === 'command' ? `$ ${item.command}: ${item.output ?? 'no output'}` : item.type === 'notice' || item.type === 'assistantMessage' ? item.text : item.type)])

// An agent counts its steps anew in every turn, so the same number names another step in each.
const PUSHES = [['T1', step('call_1', 'ls', 'a.txt'), answer('t1-m', 'Listed')], ['T2', step('call_1', 'git push'), answer('t2-m', 'Pushed')]] as const
const FORCED = ended('T3', step('call_1', 'git push --force', 'forced update main'), answer('t3-m', 'Forced'))

for (const [name, late, where] of [
  ['a step that ends late', chat => chat.item('T2', step('call_2', 'sleep 60', 'late')), ['T2', '$ sleep 60: late']],
  ['a late warning', chat => chat.warns('The agent warns.'), ['T3', 'The agent warns.']],
] as const satisfies readonly (readonly [string, (chat: Awaited<ReturnType<typeof letGo>>) => void, readonly [string, string]])[]) {
  test(`${name} takes no row of another turn with it, and changes none that is saved`, async t => {
    const chat = await letGo(t, PUSHES), ready = unreadable(t)
    chat.moveTo(kept => [...kept, FORCED])
    late(chat)
    assert.equal(chat.record.transcriptIncomplete, true)
    const all = [['T1', '$ ls: a.txt', 'Listed'], ['T2', '$ git push: no output', 'Pushed'], ['T3', '$ git push --force: forced update main', 'Forced']]
      .map(one => one[0] === where[0] ? [...one, where[1]] : one)
    assert.deepEqual(rows((await chat.read()).turns), all, 'as it is shown')
    ready()
    await chat.read(); await chat.end()
    assert.deepEqual(rows(chat.kept()), all, 'as it is saved')
  })
}

test('a late row of a turn that is not in the copy brings none of its old rows', async t => {
  const chat = await letGo(t, [['T1', answer('m1', 'first?'), answer('m2', 'the first answer')]]), ready = unreadable(t)
  chat.moveTo(([one]) => [{ ...one!, id: turnId('R1') }])
  chat.item('T1', answer('m3', 'a late row'))
  chat.over('T1')
  const all = [['R1', 'first?', 'the first answer'], ['T1', 'a late row']]
  assert.deepEqual(rows((await chat.read()).turns), all)
  ready()
  await chat.read(); await chat.end()
  assert.deepEqual(rows(chat.kept()), all)
})

test('of a saved turn only the row that was running is heard to its end', async t => {
  const chat = await letGo(t, [['T1', step('build', 'make', 'as it was'), step('serve', 'npm start', 'started', 'inProgress')]]), ready = unreadable(t)
  chat.moveTo(kept => [...kept, FORCED])
  chat.item('T1', step('build', 'make', 'as it was, told again with more'))
  chat.item('T1', step('serve', 'npm start', 'started, then stopped'))
  chat.item('T1', step('call_1', 'a new step', 'done'))
  const all = [['T1', '$ make: as it was', '$ npm start: started, then stopped', '$ a new step: done'], ['T3', '$ git push --force: forced update main', 'Forced']]
  assert.deepEqual(rows((await chat.read()).turns), all)
  ready()
  await chat.read(); await chat.end()
  assert.deepEqual(rows(chat.kept()), all)
})

for (const readable of [true, false]) test(`what the agent told of the past as it opened counts the same whether the copy could ${readable ? '' : 'not '}be read then, and what was said since is whole behind it`, async t => {
  const chat = await letGo(t, PUSHES), ready = readable ? () => {} : unreadable(t)
  chat.moveTo(kept => [...kept, FORCED])
  // An agent that vouches for no record of its own: a turn that its record leaves out was taken back there.
  chat.tellsAgain([ended('X1', step('call_1', 'ls', 'a.txt')), ended('T2', step('call_9', 'git push', 'told otherwise'), answer('t2-x', 'Pushed'), answer('t2-y', 'told, not heard'))])
  chat.turn('T4', step('call_1', 'git log', 'the last commits'))
  chat.warns('The agent warns.')
  chat.item('T4', answer('t4-m', 'Done'))
  chat.over('T4')
  assert.equal(chat.record.transcriptIncomplete, !readable)
  ready()
  await chat.read(); await chat.end()
  assert.deepEqual(rows(chat.kept()), [['X1', '$ ls: a.txt'], ['T2', '$ git push: told otherwise', 'Pushed', 'told, not heard'], ['T4', '$ git log: the last commits', 'The agent warns.', 'Done']])
  assert.equal(chat.kept().at(-1)!.status, 'completed')
})

for (const whole of [false, true]) for (const readable of [true, false]) test(`the name an agent${whole ? ' with a whole record' : ''} gave a chat after it was let go of is the one that is saved with its next words${readable ? '' : ', also when they could not be joined at once'}`, async t => {
  const chat = await letGo(t, undefined, 'The old name', whole), ready = readable ? () => {} : unreadable(t)
  chat.moveOn()
  assert.equal(chat.name(), 'The old name')
  chat.names('The new name')
  chat.turn('three', answer('three-a', 'the words of now'))
  assert.equal(chat.record.transcriptIncomplete, !readable)
  ready()
  chat.over('three')
  await until(() => chat.saved().length === 3, 5_000, 'the words to be saved')
  assert.equal(chat.name(), 'The new name')
  await chat.end()
})
