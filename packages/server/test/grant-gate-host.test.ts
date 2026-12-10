// The desk-tool gate through the host: a helper held to what is above it however the desk came to know where it is placed, a helper
// nobody places, a call with no folder of its own, and what a fork of a Seat carries. The unit cases are in grant-gate.test.ts; the plan's
// own host case, a helper that calls before its spawn item arrives, is in ceiling-tools.test.ts, and what a message carries of its
// sender's folders is in ceiling-message.test.ts.
import assert from 'node:assert/strict'
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { DatabaseSync } from 'node:sqlite'

import { ExtensionKernel, type HarnessPlugin } from '@harnessdesk/cordis-host'
import { NO_LIMITS, itemId, sessionId, turnId, type CapabilityGrant, type ScopeQuery, type Session, type ToolResult } from '@harnessdesk/protocol'

import { CARRIED_SUFFIX, GatedRegistry, notPlacedRefusal, refusalOf, writeScopeRefusal } from '../src/ceilings/gate.js'
import { Host, StateStore, type HostOptions } from '../src/index.js'
import { openSessionDatabase } from '../src/session-database.js'
import { FAKE_RUNTIME_ID, FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))

const stand = (id: string, names: readonly string[], ran: string[]): HarnessPlugin => ({
  manifest: { id, name: id },
  plugin: {
    name: id, inject: ['tools'],
    apply(ctx: { tools: { register(spec: unknown): void } }) {
      for (const name of names) ctx.tools.register({ name, description: name, inputSchema: { type: 'object', properties: {} }, execute: () => { ran.push(name); return `${name} ran` } })
    },
  } as never,
})

/** A grant row and an edge, written straight into the index, as a backup or an older desk leaves them. */
const rowFor = (db: DatabaseSync, id: string, grant: CapabilityGrant, source: 'person' | 'carried' = 'person'): void => {
  db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(String(FAKE_RUNTIME_ID), id, JSON.stringify(grant), source, 0)
}
const edgeFor = (db: DatabaseSync, id: string, parent: string): void => {
  db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), id, String(FAKE_RUNTIME_ID), parent)
}

/** A desk with the desk tools these cases need: two that read or publish (`git`), and one that changes files (`tests`). `seed` writes the index before the desk opens it. */
const desk = async (t: TestContext, options: Partial<HostOptions> = {}, seed?: (db: DatabaseSync, work: string) => void) => {
  const stateDir = tempDir('hd-gate-host-state-')
  const work = await realpath(tempDir('hd-gate-host-work-'))
  const index = (write: (db: DatabaseSync) => void): void => {
    const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
    try { write(db) } finally { db.close() }
  }
  if (seed) index((db) => seed(db, work))
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), builtinAgents: tempDir('hd-gate-host-builtins-'), catalogRefreshMs: 0, ...options })
  const runtime = new FakeRuntime()
  host.register(runtime)
  await host.start()
  const kernel = new ExtensionKernel()
  t.after(async () => { await kernel.dispose(); await host.dispose() })
  const ran: string[] = []
  await kernel.load(stand('git', ['git_status', 'pr_create'], ran))
  await kernel.load(stand('tests', ['run_tests'], ran))
  await settle()
  const gated = new GatedRegistry(kernel, () => host.ceilingGate)
  await host.call('workspace/open', { path: work })
  const call = (name: string, scope: ScopeQuery): Promise<ToolResult> => {
    const tool = kernel.list('tool').find((one) => one.name === name)
    assert.ok(tool, name)
    return gated.invokeTool(tool.id, {}, scope)
  }
  const chat = async (cwd = work): Promise<Session> => (await host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd } })) as Session
  const limit = (session: Session, grant: unknown) => host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, grant } as never)
  /** The chat reports a helper, as its agent does when it starts one. */
  const report = async (session: Session, helper: string, item: string) => {
    const turn = host.registry.get(FAKE_RUNTIME_ID, session.id)?.session.turns.at(-1)
    assert.ok(turn, 'the chat has a turn to report in')
    runtime.emit({
      type: 'item/completed', sessionId: session.id, turnId: turnId(String(turn.id)),
      item: { id: itemId(item), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: helper }] },
    })
  }
  const start = (session: Session) => host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: [{ type: 'text', text: 'Start a helper' }] })
  return { host, runtime, ran, call, work, stateDir, chat, limit, report, start, index }
}

const scopeOf = (session: Session): ScopeQuery => ({ runtime: FAKE_RUNTIME_ID, sessionId: session.id })
const helperScope = (id: string, workspaceRoot?: string): ScopeQuery => ({ runtime: FAKE_RUNTIME_ID, sessionId: sessionId(id), ...(workspaceRoot ? { workspaceRoot } : {}) })
const refusedForFolders = { ok: false, error: writeScopeRefusal } as const

test('a helper recorded under a wider conversation than the one that started it is held to the one that started it, however it was placed', async (t) => {
  // What a restored list can say: the helper is recorded under a conversation this desk does not hold, which holds a wide limit.
  const d = await desk(t, {}, (db, work) => {
    rowFor(db, 'ghost-wide', { ...NO_LIMITS, write: [work] })
    edgeFor(db, 'late-helper', 'ghost-wide')
  })
  const narrow = join(d.work, 'narrow')
  await mkdir(narrow)
  const chat = await d.chat()
  await d.start(chat)
  // The chat reports the helper before it limits anything, so nothing is written for the helper; the limit comes after.
  await d.report(chat, 'late-helper', 'spawn-late')
  await settle()
  await d.limit(chat, { ...NO_LIMITS, write: [narrow] })
  const inside = await d.call('run_tests', helperScope('late-helper', narrow))
  assert.equal(inside.ok, true, 'what the chat that started it may change, it may change')
  const wide = await d.call('run_tests', helperScope('late-helper', join(d.work, 'elsewhere')))
  assert.deepEqual(wide, refusedForFolders, 'what only the stored place allows, it may not')
  assert.deepEqual(d.ran, ['run_tests'])
})

test('a helper recorded under a conversation that holds no limit is held to the one that started it', async (t) => {
  const d = await desk(t)
  const narrow = join(d.work, 'narrow')
  await mkdir(narrow)
  const free = await d.chat()
  const chat = await d.chat()
  d.index((db) => edgeFor(db, 'free-helper', String(free.id)))
  await d.start(chat)
  await d.report(chat, 'free-helper', 'spawn-free')
  await settle()
  await d.limit(chat, { ...NO_LIMITS, write: [narrow] })
  assert.equal((await d.call('run_tests', helperScope('free-helper', narrow))).ok, true)
  assert.deepEqual(await d.call('run_tests', helperScope('free-helper', d.work)), refusedForFolders)
  assert.deepEqual(d.ran, ['run_tests'])
})

test('a helper that stores a limit of its own is held to it as well as to the chat that started it, whichever is narrower', async (t) => {
  // What a restored list can say: the helper stores a narrow list, and the chat that started it holds a wider one.
  const d = await desk(t, {}, (db, work) => {
    rowFor(db, 'own-limit-helper', { ...NO_LIMITS, write: [join(work, 'narrow')] })
  })
  const narrow = join(d.work, 'narrow')
  await mkdir(narrow)
  await mkdir(join(d.work, 'wide'))
  const chat = await d.chat()
  await d.start(chat)
  await d.report(chat, 'own-limit-helper', 'spawn-own-limit')
  await settle()
  await d.limit(chat, { ...NO_LIMITS, write: [d.work] })
  assert.equal((await d.call('run_tests', helperScope('own-limit-helper', narrow))).ok, true, 'what both allow')
  assert.deepEqual(await d.call('run_tests', helperScope('own-limit-helper', join(d.work, 'wide'))), refusedForFolders, 'what only the chat allows, the helper may not')
  assert.deepEqual(d.ran, ['run_tests'])
})

test('a helper that cannot be placed under what holds it is not judged by the other side alone: it waits, and is refused', async (t) => {
  const d = await desk(t, { holdWaitMs: 300 })
  const free = await d.chat()
  const healthy = await d.chat()
  const cutShort = await d.chat()
  // `cut-short-helper` is recorded under a conversation nobody placed, `free-helper` under one that holds no limit, and each is
  // reported by a chat that holds nothing yet: so nothing is written for either, and each keeps the place it was recorded under.
  d.index((db) => {
    edgeFor(db, 'cut-short-helper', 'ghost-unplaced')
    edgeFor(db, 'free-helper', String(free.id))
  })
  await d.start(healthy)
  await d.start(cutShort)
  await d.report(healthy, 'cut-short-helper', 'spawn-cut')
  await d.report(cutShort, 'free-helper', 'spawn-free-pending')
  await settle()
  // Now the chat of the first limits itself, and the chat of the second is cut short of its own top.
  await d.limit(healthy, { ...NO_LIMITS, write: [d.work] })
  d.index((db) => {
    rowFor(db, String(cutShort.id), { ...NO_LIMITS, write: [d.work] })
    edgeFor(db, String(cutShort.id), 'ghost-above')
  })
  assert.deepEqual(await d.call('run_tests', helperScope('cut-short-helper', d.work)), { ok: false, error: notPlacedRefusal }, 'its own place is cut short')
  assert.deepEqual(await d.call('run_tests', helperScope('free-helper', d.work)), { ok: false, error: notPlacedRefusal }, 'what started it is cut short')
  assert.deepEqual(d.ran, [])
})

test('a helper that arrives before its spawn item is, once placed, held to the folders of the chat that started it', async (t) => {
  const d = await desk(t)
  const narrow = join(d.work, 'narrow')
  await mkdir(narrow)
  const chat = await d.chat()
  await d.limit(chat, { ...NO_LIMITS, write: [narrow] })
  await d.start(chat)
  const early = d.call('run_tests', helperScope('early-helper', d.work))
  await d.report(chat, 'early-helper', 'spawn-early-folders')
  assert.deepEqual(await early, refusedForFolders)
  assert.equal((await d.call('run_tests', helperScope('early-helper', narrow))).ok, true)
  assert.deepEqual(d.ran, ['run_tests'])
})

test('a helper nobody places is waited for, and then refused: where a desk stores limits, it is not let through on a guess', async (t) => {
  const d = await desk(t, { holdWaitMs: 1_500 })
  const stranger = helperScope('nobody-placed')
  assert.equal((await d.call('git_status', stranger)).ok, true, 'with no limit stored anywhere it is what it always was')
  const chat = await d.chat()
  await d.limit(chat, { ...NO_LIMITS, level: 'read' })
  const started = Date.now()
  const waiting = d.call('git_status', stranger)
  let settled = false
  void waiting.then(() => { settled = true })
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.equal(settled, false, 'it waits for a place before it says anything')
  assert.deepEqual(await waiting, { ok: false, error: notPlacedRefusal })
  assert.ok(Date.now() - started < 8_000, 'the wait is the hold bound the host was given, not a longer one')
  assert.deepEqual(d.ran, ['git_status'], 'only the call made before any limit was stored ran')
})

test('a call with no folder of its own is judged at the folder the conversation works in', async (t) => {
  const d = await desk(t)
  const sub = join(d.work, 'sub')
  await mkdir(sub)
  const chat = await d.chat()
  await d.limit(chat, { ...NO_LIMITS, write: [d.work] })
  assert.equal((await d.call('run_tests', scopeOf(chat))).ok, true, 'its folder is inside what it may change')
  await d.limit(chat, { ...NO_LIMITS, write: [sub] })
  assert.deepEqual(await d.call('run_tests', scopeOf(chat)), refusedForFolders, 'its folder is outside it')
  assert.equal((await d.call('run_tests', { ...scopeOf(chat), workspaceRoot: sub })).ok, true, 'a call that names its own folder is judged there')
  assert.equal((await d.call('git_status', scopeOf(chat))).ok, true, 'reading is not narrowed')
  assert.deepEqual(d.ran, ['run_tests', 'run_tests', 'git_status'])
})

test('the checkout the desk gave a conversation says where it works, before the folder it was opened in', async (t) => {
  const d = await desk(t)
  const inside = join(d.work, 'inside')
  const outside = join(d.work, 'outside')
  await mkdir(inside)
  await mkdir(outside)
  const chat = await d.chat()
  await d.limit(chat, { ...NO_LIMITS, write: [inside] })
  const record = d.host.registry.get(FAKE_RUNTIME_ID, chat.id)
  assert.ok(record)
  assert.deepEqual(await d.call('run_tests', scopeOf(chat)), refusedForFolders, 'opened above the list, and no checkout yet')
  record.shellCheckout = { project: d.work, cwd: inside, source: 'own' }
  assert.equal((await d.call('run_tests', scopeOf(chat))).ok, true, 'the checkout is inside, whatever it was opened in')
  record.shellCheckout = { project: d.work, cwd: outside, source: 'own' }
  ;(record.session as { cwd: string }).cwd = inside
  assert.deepEqual(await d.call('run_tests', scopeOf(chat)), refusedForFolders, 'and outside, whatever it says of itself')
})

test('the folder a conversation works in is read as the real folder it is: a spelling that leaves the list with ".." is outside it', async (t) => {
  const d = await desk(t)
  const inside = join(d.work, 'inside')
  await mkdir(inside)
  await mkdir(join(d.work, 'other'))
  const chat = await d.chat()
  await d.limit(chat, { ...NO_LIMITS, write: [inside] })
  const record = d.host.registry.get(FAKE_RUNTIME_ID, chat.id)
  assert.ok(record)
  // What a runtime can say of where it works: a spelling that reads as inside the list and is not.
  ;(record.session as { cwd: string }).cwd = `${inside}/../other`
  assert.deepEqual(await d.call('run_tests', scopeOf(chat)), refusedForFolders)
  ;(record.session as { cwd: string }).cwd = `${inside}/../inside`
  assert.equal((await d.call('run_tests', scopeOf(chat))).ok, true, 'the same folder spelled the long way is still inside')
  // A name that is not a full path is read against nothing: were it read against the folder the desk itself is in, this one would be
  // the folder in the list, so the desk is put there for the call.
  const before = process.cwd()
  process.chdir(d.work)
  try {
    ;(record.session as { cwd: string }).cwd = 'inside'
    assert.deepEqual(await d.call('run_tests', scopeOf(chat)), refusedForFolders, 'a folder that is not a full path is no folder')
  } finally {
    process.chdir(before)
  }
})

test('a folder inside the list that is a link out of it is outside it', async (t) => {
  const d = await desk(t)
  const inside = join(d.work, 'inside')
  const elsewhere = join(d.work, 'elsewhere')
  await mkdir(inside)
  await mkdir(elsewhere)
  await symlink(elsewhere, join(inside, 'door'))
  const chat = await d.chat()
  await d.limit(chat, { ...NO_LIMITS, write: [inside] })
  const record = d.host.registry.get(FAKE_RUNTIME_ID, chat.id)
  assert.ok(record)
  ;(record.session as { cwd: string }).cwd = join(inside, 'door')
  assert.deepEqual(await d.call('run_tests', scopeOf(chat)), refusedForFolders)
  ;(record.session as { cwd: string }).cwd = inside
  assert.equal((await d.call('run_tests', scopeOf(chat))).ok, true, 'the control: the folder itself')
})

test('a fork of a Seat that may edit cannot publish and is told how to lift it; the Seat is told without that (R2-5)', async (t) => {
  const d = await desk(t)
  await mkdir(join(d.stateDir, 'agents', 'editor'), { recursive: true })
  await writeFile(join(d.stateDir, 'agents', 'editor', 'AGENT.md'), '---\nname: editor\nceiling: edit\nprefer: [fake]\n---\nEdit.\n', 'utf8')
  const seat = (await d.host.call('agent/seat', { id: 'editor', cwd: d.work })) as Session
  const fork = (await d.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: seat.id })) as Session
  const refusal = refusalOf('pr_create', 'publish', 'edit')
  assert.deepEqual(await d.call('pr_create', scopeOf(seat)), { ok: false, error: refusal })
  assert.deepEqual(await d.call('pr_create', scopeOf(fork)), { ok: false, error: refusal + CARRIED_SUFFIX })
  assert.deepEqual(d.ran, [])
})

test('a helper of a fork that carries limits is told how to lift them, as the fork is; one of a conversation a person limited is not', async (t) => {
  const d = await desk(t)
  const chat = await d.chat()
  await d.limit(chat, { ...NO_LIMITS, level: 'edit' })
  const fork = (await d.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })) as Session
  await d.start(fork)
  await d.start(chat)
  await d.report(fork, 'fork-helper', 'spawn-fork-helper')
  await d.report(chat, 'chat-helper', 'spawn-chat-helper')
  await settle()
  const refusal = refusalOf('pr_create', 'publish', 'edit')
  assert.deepEqual(await d.call('pr_create', helperScope('fork-helper')), { ok: false, error: refusal + CARRIED_SUFFIX })
  assert.deepEqual(await d.call('pr_create', helperScope('chat-helper')), { ok: false, error: refusal })
})
