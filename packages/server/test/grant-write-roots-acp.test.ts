// packages/server/test/grant-write-roots-acp.test.ts
import assert from 'node:assert/strict'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { test as run, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { NO_LIMITS, type GrantView } from '@harnessdesk/protocol'

import { type FakeRuntime } from './fixtures/fake-runtime.js'
import { start, stop, type Harness } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/** A test here drives a desk over a real adapter and a scripted agent process: one that hangs is stopped and fails, and the rest still run. */
const test = (name: string, body: (t: TestContext) => void | Promise<void>): Promise<void> => run(name, { timeout: 30_000 }, body)

/**
 * An agent that guards the folders a conversation may change is told them in the request that opens it, and says which it holds in
 * the reply. The desk says them at an open that reopens a conversation, as the limits a person stored name them, and says nothing of
 * them where no limits are stored, where they leave writes alone, or where it cannot read them. A list set on a conversation that is
 * open is stored, and is read back as asked until the conversation is next opened, which tells its agent: nothing is reopened for
 * it. Nothing in what a person reads of it names the agent.
 */

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const VENDOR = /codex|openai|claude|cursor/i
const UNCONFIRMED = 'The agent did not confirm the folders it was given; they apply when the conversation is next opened.'

interface Rig {
  readonly h: Harness
  readonly runtime: AcpRuntime
  readonly log: string
}

/** A desk over an agent of the ACP kind that keeps its conversations, takes folders, and plays the guard the way `env` says. */
const deskOn = async (t: TestContext, env: Record<string, string> = {}): Promise<Rig> => {
  const dir = tempDir('grant-write-roots-')
  const log = join(dir, 'opens.jsonl')
  const runtime = new AcpRuntime({
    id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [PEER],
    env: { FAKE_ACP_NO_AUTO_APPROVE: '1', FAKE_ACP_STORE: join(dir, 'sessions.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_OPENS: log, FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', FAKE_ACP_WRITE_ROOTS: '1', ...env },
  })
  const h = await start({}, undefined, runtime as unknown as FakeRuntime)
  t.after(() => stop(h))
  return { h, runtime, log }
}

/** Each open of one conversation the agent was asked for, as the verb it came by and the folders it was told the conversation may change. */
const told = async (log: string, id: string): Promise<Array<readonly [string, unknown]>> =>
  (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean)
    .map((line) => JSON.parse(line) as { method: string; sessionId: string; writeRoots?: unknown })
    .filter((open) => open.sessionId === id)
    .map((open) => [open.method, open.writeRoots ?? null] as const)

const eventually = async <T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, timeoutMs = 5_000): Promise<T> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (done(value)) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const textOf = (view: GrantView): string => `${view.dims.write?.how ?? ''} ${view.dims.write?.why ?? ''}`

test('through the host: a conversation reopened with a write list a person stored is opened with it, and is held once its agent says so', async (t) => {
  const { h, runtime, log } = await deskOn(t)
  const work = await realpath(tempDir('grant-wr-work-'))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  await h.host.call('session/close', at)
  // Stored while nothing of it is open: there is no handle to hold it on, and nothing to tell.
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  await h.host.call('session/resume', at)
  assert.deepEqual(await told(log, chat.id), [['session/new', null], ['session/load', [work]]], 'the open names the folders the limits name, and no others')
  const view = await eventually(() => h.host.call('session/grant', at), (now) => now.dims.write?.hold === 'held', 'the list to be read back as held')
  assert.equal(view.dims.write?.why, null)
  assert.doesNotMatch(textOf(view), VENDOR)
  // And it is told as often as the conversation is opened.
  await h.host.call('session/close', at)
  await h.host.call('session/resume', at)
  assert.deepEqual((await told(log, chat.id)).slice(2), [['session/load', [work]]])
})

test('through the host: a list set on a conversation that is open is stored and read back as asked, nothing is reopened for it, and it is told when the conversation is next opened', async (t) => {
  const { h, runtime, log } = await deskOn(t)
  const work = await realpath(tempDir('grant-wr-live-'))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  // Setting it is no failure for an agent that takes its folders only when a conversation is opened: it is told then.
  const set = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  assert.deepEqual(set.grant?.write, [work], 'stored')
  assert.equal(set.dims.write?.hold, 'asked', 'and not claimed as held')
  assert.equal(set.dims.write?.why, UNCONFIRMED)
  assert.doesNotMatch(textOf(set), VENDOR)
  assert.deepEqual(await told(log, chat.id), [['session/new', null]], 'the conversation was not opened again to be told')
  const view = await h.host.call('session/grant', at)
  assert.deepEqual(view.grant?.write, [work], 'it stays stored')
  assert.equal(view.dims.write?.hold, 'asked')
  // The person reopens it, and it is held.
  await h.host.call('session/close', at)
  await h.host.call('session/resume', at)
  assert.deepEqual(await told(log, chat.id), [['session/new', null], ['session/load', [work]]])
  await eventually(() => h.host.call('session/grant', at), (now) => now.dims.write?.hold === 'held', 'the list to be read back as held once it is told')
})

test('through the host: a conversation nothing narrows, or whose limits leave writes alone, is opened with no list', async (t) => {
  const { h, runtime, log } = await deskOn(t)
  const work = await realpath(tempDir('grant-wr-none-'))
  const free = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const limited = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = (id: typeof free.id) => ({ runtime: runtime.info.id, sessionId: id })
  // Delegation is narrowed and writes are not: the conversation is narrowed, and names no folders.
  await h.host.call('session/grant/set', { ...at(limited.id), grant: { ...NO_LIMITS, delegate: [] } })
  for (const chat of [free, limited]) {
    await h.host.call('session/close', at(chat.id))
    await h.host.call('session/resume', at(chat.id))
  }
  for (const chat of [free, limited]) assert.deepEqual(await told(log, chat.id), [['session/new', null], ['session/load', null]])
  // And limits that are gone take the list away from a conversation that was given one.
  await h.host.call('session/grant/set', { ...at(limited.id), grant: { ...NO_LIMITS, write: [work] } })
  await h.host.call('session/close', at(limited.id))
  await h.host.call('session/resume', at(limited.id))
  await h.host.call('session/grant/set', { ...at(limited.id), grant: null })
  await h.host.call('session/close', at(limited.id))
  await h.host.call('session/resume', at(limited.id))
  assert.deepEqual((await told(log, limited.id)).slice(-2), [['session/load', [work]], ['session/load', null]])
})

test('through the host: limits that cannot be read when a conversation is reopened leave it told no list, and it is still reopened and never held', async (t) => {
  const { h, runtime, log } = await deskOn(t)
  const work = await realpath(tempDir('grant-wr-unread-'))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  await h.host.call('session/close', at)
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  // What the desk holds cannot be read at the one moment the open decides which folders to tell its agent; every other read is as it was.
  const get = h.host.registry.get.bind(h.host.registry)
  let unread = 0
  const reading = t.mock.method(h.host.registry, 'get', (...args: Parameters<typeof get>) => {
    const depth = Error.stackTraceLimit
    Error.stackTraceLimit = 64
    const where = new Error().stack ?? ''
    Error.stackTraceLimit = depth
    if (where.includes('writeListAtOpen')) {
      unread += 1
      throw new Error('the desk could not read what limits this conversation')
    }
    return get(...args)
  })
  try { await h.host.call('session/resume', at) } finally { reading.mock.restore() }
  assert.ok(unread > 0, 'the premise: the read of the list failed')
  assert.deepEqual(await told(log, chat.id), [['session/new', null], ['session/load', null]], 'its agent was told no folders: what could not be read is not guessed at')
  const view = await h.host.call('session/grant', at)
  assert.deepEqual(view.grant?.write, [work], 'what the person stored is still stored')
  assert.equal(view.dims.write?.hold, 'asked', 'and is not claimed as held')
  assert.doesNotMatch(textOf(view), VENDOR)
})

test('through the host: an agent that never said it guards folders is told none, and a list for it is asked in the desk\'s own words', async (t) => {
  const { h, runtime, log } = await deskOn(t, { FAKE_ACP_WRITE_ROOTS: 'undeclared' })
  const work = await realpath(tempDir('grant-wr-undeclared-'))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const set = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  assert.equal(set.dims.write?.hold, 'asked')
  assert.notEqual(set.dims.write?.why, UNCONFIRMED, 'it never took a list, so it is not said to be waiting for one')
  await h.host.call('session/close', at)
  await h.host.call('session/resume', at)
  assert.deepEqual(await told(log, chat.id), [['session/new', null], ['session/load', null]], 'no behaviour changes for an agent that does not take the list')
  assert.equal((await h.host.call('session/grant', at)).dims.write?.hold, 'asked')
})

test('through the host: an agent whose reopenings the desk does not coordinate is told the list at its reopen as well', async (t) => {
  const { h, runtime, log } = await deskOn(t)
  // One with neither verb, as the host's `session/resume` takes it: it opens the conversation by the other way.
  for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(runtime, verb, { value: undefined, configurable: true })
  const work = await realpath(tempDir('grant-wr-direct-'))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  await h.host.call('session/close', at)
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  await h.host.call('session/resume', at)
  assert.deepEqual(await told(log, chat.id), [['session/new', null], ['session/load', [work]]])
  await eventually(() => h.host.call('session/grant', at), (now) => now.dims.write?.hold === 'held', 'the list to be read back as held')
  // And a conversation the person's limits no longer narrow is told none, by this way as by the other.
  await h.host.call('session/close', at)
  await h.host.call('session/grant/set', { ...at, grant: null })
  await h.host.call('session/resume', at)
  assert.deepEqual((await told(log, chat.id)).slice(2), [['session/load', null]])
})

test('through the host: limits that stop narrowing writes while still narrowing something else take the list away from the agent, and it is not given back at the next open', async (t) => {
  const { h, runtime, log } = await deskOn(t)
  const work = await realpath(tempDir('grant-wr-widened-'))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  await h.host.call('session/close', at)
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  await h.host.call('session/resume', at)
  await eventually(() => h.host.call('session/grant', at), (now) => now.dims.write?.hold === 'held', 'the list to be read back as held')
  // A person lets it write anywhere again but still narrows who it may hand work to.
  await h.host.call('session/close', at)
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, delegate: [] } })
  await h.host.call('session/resume', at)
  assert.deepEqual((await told(log, chat.id)).slice(2), [['session/load', null]], 'the folders it was given are not told again, though the conversation is narrowed')
  const view = await h.host.call('session/grant', at)
  assert.equal(view.grant?.write, 'any', 'what the person sees is writes that are not limited')
  assert.notEqual(view.dims.write?.hold, 'held', 'and nothing says a list is held')
  // And it stays so at every open after.
  await h.host.call('session/close', at)
  await h.host.call('session/resume', at)
  assert.deepEqual((await told(log, chat.id)).slice(3), [['session/load', null]])
})
