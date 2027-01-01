import assert from 'node:assert/strict'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import type { AgentSession, SessionOptions } from '@harnessdesk/protocol'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { exists, fixture, PACKAGES, RealTerminals, TASK, until } from './fixtures/tidy-desk.js'

/*
 * What only begins, and what only waits: a removal without a question never
 * passes something that is starting in the folder, and what does not work is
 * not said to be working.
 */
const text = (words: string) => [{ type: 'text' as const, text: words }]
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Holds the next start back until the test lets it go. */
const gate = () => {
  let open = (): void => {}, reached = (): void => {}
  const opened = new Promise<void>(resolve => { open = resolve }), came = new Promise<void>(resolve => { reached = resolve })
  return { open: () => open(), came, wait: async () => { reached(); await opened } }
}
class SlowStarts extends FakeRuntime {
  chat: ReturnType<typeof gate> | null = null
  terminal: ReturnType<typeof gate> | null = null
  override async createSession(options: SessionOptions): Promise<AgentSession> {
    await this.chat?.wait()
    return super.createSession(options)
  }
  constructor() {
    super()
    const { spawn } = this.processes
    Object.assign(this.processes, { spawn: async (options: Parameters<typeof spawn>[0]) => { await this.terminal?.wait(); return spawn(options) } })
  }
}

test('a message that was just sent keeps the worktree before its turn shows', async t => {
  const { host, runtime, open } = await fixture(t)
  const { tree, chat } = await open('Sent', PACKAGES)
  runtime.sessions.get(chat.sessionId)!.sendDelayMs = 1_500
  const sent = host.call('turn/send', { ...chat, input: text('Fix the shelf') })
  const result = await host.call('session/archive', { ...chat, archived: true })
  assert.deepEqual(result, { running: 'It is still working.', runs: { kind: 'working' }, warning: 'Its worktree stays.', worktree: { folder: 'stays', branch: tree.branch, why: 'running' } })
  await sent
  assert.equal(await exists(join(tree.path, 'node_modules')), true)
  const stopped = await host.call('session/archive', { ...chat, archived: true, stop: true })
  assert.match(stopped?.went ?? '', /packages and build output/)
})

test('Stop waits for the turn of a message that is on its way, and ends it', async t => {
  const { host, runtime, open } = await fixture(t)
  const { tree, chat } = await open('Sent', PACKAGES)
  runtime.sessions.get(chat.sessionId)!.sendDelayMs = 600
  const sent = host.call('turn/send', { ...chat, input: text('Fix the shelf') })
  await host.call('session/archive', { ...chat, archived: true })
  assert.match((await host.call('session/archive', { ...chat, archived: true, stop: true }))?.went ?? '', /packages and build output/)
  await sent.catch(() => {})
  assert.equal(runtime.sessions.get(chat.sessionId)!.busy, false)
  assert.equal(await exists(tree.path), false)
})

test('a conversation or a terminal that is only starting keeps the worktree', async t => {
  await t.test('a conversation', async t => {
    const runtime = new SlowStarts(), { host, open, talk } = await fixture(t, runtime)
    const { tree, chat } = await open('Shared', PACKAGES)
    const slow = runtime.chat = gate(), starting = talk(tree.path)
    await slow.came
    const { warning } = await host.call('session/archive', { ...chat, archived: true }) ?? {}
    assert.match(warning ?? '', /because another session still uses it/)
    slow.open()
    await starting
    assert.equal(await exists(join(tree.path, 'node_modules')), true)
  })
  await t.test('a terminal', async t => {
    const runtime = new SlowStarts(), { host, open } = await fixture(t, runtime)
    const { tree, chat } = await open('Shell', PACKAGES)
    const slow = runtime.terminal = gate()
    const opening = host.call('terminal/open', { ...chat, cwd: tree.path, size: { cols: 80, rows: 24 } })
    await slow.came
    const result = await host.call('session/archive', { ...chat, archived: true })
    assert.equal(result?.running, 'A terminal is just opening.')
    slow.open()
    await opening
    assert.equal(await exists(join(tree.path, 'node_modules')), true)
  })
})

test('a start while the folder goes waits for the end, and is refused in plain words', async t => {
  const { host, open, talk, runtime } = await fixture(t)
  const { tree, chat } = await open('Going', { ...PACKAGES, ...Object.fromEntries(Array.from({ length: 400 }, (_, at) => [`node_modules/p${at}/index.js`, 'one'])) })
  // Started at every moment of the removal; whichever way each goes, no conversation is left without its folder.
  const archived = host.call('session/archive', { ...chat, archived: true })
  const starts: Promise<string>[] = []
  let over = false
  void archived.finally(() => { over = true })
  while (!over && starts.length < 60) { starts.push(talk(tree.path).then(() => 'started', (error: Error) => error.message)); await pause(15) }
  const outcome = await archived, said = await Promise.all(starts)
  const there = await exists(tree.path)
  if (there) {
    assert.match(outcome?.warning ?? '', /was kept/)
    assert.equal(await readFile(join(tree.path, 'tracked.txt'), 'utf8'), 'original\n')
    assert.ok(said.includes('started'))
  } else {
    assert.equal(said.includes('started'), false, said.join('\n'))
    assert.equal(runtime.sessions.size, 1)
  }
})

test('once the folder went under a start that waited, the sentence says so', async t => {
  const { StillRunning } = await import('../src/still-running.js'), { whileRemoving } = await import('../src/worktree-removal.js')
  const { open } = await fixture(t), { tree } = await open('Going')
  const running = new StillRunning(() => [], { openedIn: () => [], activity: async () => ({ ids: [] }) })
  let begun = false
  const slow = gate(), removal = whileRemoving(tree.path, async () => { await slow.wait(); await rm(tree.path, { recursive: true }) })
  await slow.came
  const start = running.starting(tree.path, null, async () => { begun = true })
  assert.deepEqual(running.in(tree.path), [{ kind: 'working', chat: null }], 'the removal sees it, too')
  slow.open()
  await assert.rejects(start, /has just been removed, so nothing can start in it\. Restore its conversation from the archive, or choose another folder\./)
  await removal
  assert.equal(begun, false)
  assert.deepEqual(running.in(tree.path), [])
  await running.starting(tree.path, null, async () => { begun = true })
  assert.equal(begun, true, 'with no removal about, nothing is asked of the disk')
})

test('Stop on an archived conversation that waits for an answer takes the question back', async t => {
  const { host, runtime, open } = await fixture(t)
  const { tree, chat } = await open('Asking', PACKAGES), session = runtime.sessions.get(chat.sessionId)!
  await host.call('turn/send', { ...chat, input: text('Clean up') })
  let answer: unknown
  void session.askApproval('a1' as never).then(given => { answer = given })
  await until('the question', () => host.registry.get(chat.runtime, chat.sessionId)!.approvals.size > 0)
  assert.deepEqual(await host.call('session/archive', { ...chat, archived: true }), { running: 'It waits for your answer.', runs: { kind: 'waits' }, warning: 'Its worktree stays.', worktree: { folder: 'stays', branch: tree.branch, why: 'running' } })
  const [row] = await host.call('session/archivedRunning', {})
  assert.deepEqual([row?.title, row?.runs, row?.detail], ['Clean up', { kind: 'waits' }, undefined])
  const { usedBy } = await host.call('session/keptWorktreeReview', chat)
  assert.deepEqual(usedBy, [{ ...chat, title: 'Clean up', archived: true, runs: { kind: 'waits' } }])
  await assert.rejects(host.call('session/worktreePreview', chat), /waits for your answer\. Answer it or stop it before discarding\./)
  assert.match((await host.call('session/archive', { ...chat, archived: true, stop: true }))?.went ?? '', /packages and build output/)
  await until('the agent was told', () => answer !== undefined)
  assert.deepEqual([answer, host.registry.get(chat.runtime, chat.sessionId)?.approvals.size ?? 0, await exists(tree.path)], [{ type: 'cancel' }, 0, false])
  assert.deepEqual(await host.call('session/archivedRunning', {}), [])
})

test('a question that outlives its turn goes with Stop as well', async t => {
  const { host, runtime, open } = await fixture(t)
  const { tree, chat } = await open('Asked', PACKAGES), session = runtime.sessions.get(chat.sessionId)!
  await host.call('turn/send', { ...chat, input: text('Clean up') })
  void session.askApproval('a1' as never).catch(() => {})
  await until('the question', () => host.registry.get(chat.runtime, chat.sessionId)!.approvals.size > 0)
  session.finish('done')
  await host.call('session/archive', { ...chat, archived: true })
  await host.call('session/archive', { ...chat, archived: true, stop: true })
  assert.deepEqual(await host.call('session/archivedRunning', {}), [])
  assert.equal(await exists(tree.path), false)
})

test('a message set for later is told as that, with its time, and Stop holds it', async t => {
  const { host, open } = await fixture(t), at = Date.now() + 60_000
  const { tree, chat } = await open('Later', PACKAGES)
  await host.call('turn/queue', { ...chat, input: text('Run the tests again'), sendAt: at })
  assert.deepEqual(await host.call('session/archive', { ...chat, archived: true }), { running: 'It has a message set for later.', runs: { kind: 'later', at }, warning: 'Its worktree stays.', worktree: { folder: 'stays', branch: tree.branch, why: 'running' } })
  assert.equal(await exists(join(tree.path, 'node_modules')), true)
  assert.deepEqual((await host.call('session/archivedRunning', {})).map(({ runs }) => runs), [{ kind: 'later', at }])
  assert.deepEqual((await host.call('session/keptWorktreeReview', chat)).usedBy.map(({ runs }) => runs), [{ kind: 'later', at }])
  await host.call('session/archive', { ...chat, archived: true, stop: true })
  assert.deepEqual(await host.call('session/archivedRunning', {}), [])
  assert.equal(await exists(tree.path), false)
  const [message] = host.registry.get(chat.runtime, chat.sessionId)!.queue.messages
  assert.equal(message?.held, 'It was stopped in the archive.', 'it is kept, and waits for the person')
})

test('Stop in the archive holds a message set for later that had been let go with the others', async t => {
  const { host, runtime, open } = await fixture(t)
  const { chat } = await open('Let go', PACKAGES), session = runtime.sessions.get(chat.sessionId)!
  await host.call('turn/send', { ...chat, input: text('Clean up') })
  await host.call('turn/queue', { ...chat, input: text('Then lint') })
  await host.call('turn/queue', { ...chat, input: text('Run the tests again'), sendAt: Date.now() + 60_000 })
  await host.call('turn/interrupt', chat)
  const queue = () => host.registry.get(chat.runtime, chat.sessionId)!.queue
  await until('the hold', () => queue().status === 'paused')
  await host.call('turn/queue/flush', chat)
  session.finish('done')
  await until('the reply to go', () => queue().messages.length === 1)
  assert.equal(queue().messages[0]?.held, null)
  await host.call('session/archive', { ...chat, archived: true })
  await host.call('session/archive', { ...chat, archived: true, stop: true })
  assert.equal(queue().messages[0]?.held, 'It was stopped in the archive.')
  assert.deepEqual(await host.call('session/archivedRunning', {}), [])
})

test('Stop in the archive holds a message set for later also when one was on its way into the turn', async t => {
  const { host, runtime, open } = await fixture(t)
  const { chat } = await open('On its way', PACKAGES), session = runtime.sessions.get(chat.sessionId)!
  await host.call('turn/send', { ...chat, input: text('Clean up') })
  const { queuedId } = await host.call('turn/queue', { ...chat, input: text('Then lint') })
  await host.call('turn/queue', { ...chat, input: text('Run the tests again'), sendAt: Date.now() + 60_000 })
  let arrived = () => {}
  const steer = session.steer.bind(session)
  const reached = new Promise<void>(resolve => {
    session.steer = async (...args) => { await steer(...args); await new Promise<void>(done => { arrived = done; resolve() }) }
  })
  const sending = host.call('turn/queue/now', { ...chat, id: queuedId! })
  await reached
  await host.call('session/archive', { ...chat, archived: true })
  await host.call('session/archive', { ...chat, archived: true, stop: true })
  // The agent had taken it, and says so only now.
  arrived()
  await sending
  const left = host.registry.get(chat.runtime, chat.sessionId)!.queue.messages
  assert.deepEqual(left.map(message => message.held), ['It was stopped in the archive.'])
})

test('a task beside a message set for later is work', async t => {
  const { host, runtime, open } = await fixture(t)
  const { chat } = await open('Both', PACKAGES)
  await host.call('turn/queue', { ...chat, input: text('Run the tests again'), sendAt: Date.now() + 60_000 })
  runtime.tasks.put(chat.sessionId, [TASK])
  assert.deepEqual((await host.call('session/archive', { ...chat, archived: true }))?.runs, { kind: 'working' })
  assert.deepEqual((await host.call('session/keptWorktreeReview', chat)).usedBy.map(({ runs }) => runs), [{ kind: 'working' }])
})

test('a conversation without a title is called by its first message, wherever a worktree names it', async t => {
  const { host, open } = await fixture(t)
  const { chat } = await open('Unnamed', { ...PACKAGES, 'server.log': 'a line' })
  await host.call('turn/send', { ...chat, input: text('Paint the shelf\nin green') })
  await host.call('session/archive', { ...chat, archived: true })
  assert.equal((await host.call('session/archivedRunning', {}))[0]?.title, 'Paint the shelf')
  assert.equal((await host.call('session/keptWorktreeReview', chat)).usedBy[0]?.title, 'Paint the shelf')
  await host.call('session/archive', { ...chat, archived: true, stop: true })
  await host.call('session/remove', { ...chat, removed: true })
  await pause(5)
  assert.deepEqual((await host.call('storage/cleanupPreview', { olderThanDays: 0 as 30, exclude: [] })).candidates.map(({ title }) => title), ['Paint the shelf'])
})

test('a terminal at its prompt is not work, and the review says what closing it does', { skip: process.platform === 'win32' }, async t => {
  const { host, keep } = await fixture(t, new RealTerminals())
  const { tree, chat } = await keep('Shell', PACKAGES)
  const { terminalId } = await host.call('terminal/open', { ...chat, cwd: tree.path, size: { cols: 80, rows: 24 } } as never) as { terminalId: string }
  const type = (words: string) => host.call('terminal/write', { terminalId, data: Buffer.from(words).toString('base64') })
  const shows = (words: string) => until(words, async () => Buffer.from((await host.call('terminal/attach', { terminalId })).scrollback, 'base64').toString().includes(words))
  await type('echo re""ady\n'); await shows('ready')
  const idle = await host.call('session/keptWorktreeReview', chat)
  assert.deepEqual([idle.usedBy, idle.terminal, idle.stamp], [[], { goes: true }, null])
  await host.call('app/state/set', { patch: { archiveWorktree: 'keep' } })
  assert.deepEqual((await host.call('session/keptWorktreeReview', chat)).terminal, { goes: false }, 'Archive leaves folders alone, and so does Stop')
  await type('echo wor""king; sleep 64\n'); await shows('working')
  const busy = await host.call('session/keptWorktreeReview', chat)
  assert.deepEqual([busy.usedBy.map(({ runs }) => runs), busy.terminal], [[{ kind: 'working' }], undefined])
})
