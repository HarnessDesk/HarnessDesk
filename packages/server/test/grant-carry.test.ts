// What a fork keeps of the limits its source was held to, what a switch refuses while limits are set, and what a backup brings back of
// them. The first four cases are the plan's own (its fifth, a backup carrying no limit, was replaced by the restore cases at the end
// when the owner ruled that a restore carries them); the rest are the pins its carry-overs ask for, each a guard something else leans on.
import assert from 'node:assert/strict'
import { mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import { NO_LIMITS, UNREADABLE_GRANT, grantOfCeiling, itemId, runtimeId, sessionId, turnId, type AgentEvent, type BackupFile, type CapabilityGrant, type Session, type UserContent } from '@harnessdesk/protocol'

import { ConversationSegments } from '../src/conversation-segments.js'
import { Host, Logger, StateStore } from '../src/index.js'
import { openSessionDatabase } from '../src/session-database.js'
import { FAKE_RUNTIME_ID, FakeRuntime } from './fixtures/fake-runtime.js'
import { Client, silent, start, stop, until, type Harness } from './fixtures/harness.js'
import { HoldFake, type HoldSession } from './fixtures/hold-runtime.js'
import { tempDir } from './scratch.js'

const typed = (text: string): UserContent[] => [{ type: 'text', text }]

test('a fork of a chat with a grant keeps it as carried, and the person may clear it, audited', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const grant: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [work] }
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant })
  const fork = await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: fork.id }
  const view = await h.host.call('session/grant', at)
  assert.equal(view.source, 'carried')
  assert.deepEqual(view.grant, grant)
  assert.equal(view.editable, true)
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: null })).source, 'none')
  const audit = await h.host.call('audit/query', { root: work })
  assert.ok(audit.some((entry) => entry.kind === 'grant/cleared' && entry.sessionId === String(fork.id) && entry.detail === 'carried'))
})

test('a fork of a chat with no grant has none, exactly as before', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-none-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const fork = await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  assert.equal((await h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: fork.id })).source, 'none')
})

test('a fork of a read Seat keeps read, so the copy cannot do what the Seat could not', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-seat-'))
  await h.host.call('workspace/open', { path: work })
  await mkdir(join(h.stateDir, 'agents', 'reviewer'), { recursive: true })
  await writeFile(join(h.stateDir, 'agents', 'reviewer', 'AGENT.md'), '---\nname: reviewer\nceiling: read\nprefer: [fake]\n---\nRead.\n', 'utf8')
  const seat = (await h.host.call('agent/seat', { id: 'reviewer', cwd: work })) as Session
  const fork = await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: seat.id })
  const view = await h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: fork.id })
  assert.equal(view.source, 'carried')
  assert.equal(view.grant?.level, 'read')
})

test('switching agents in a chat with a grant is refused, and a chat without one switches as before', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const target = new FakeRuntime({ id: runtimeId('second') })
  h.host.register(target)
  const work = await realpath(tempDir('grant-switch-'))
  const limited = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, grant: { ...NO_LIMITS, write: [work] } })
  await h.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, input: typed('Describe the layout') })
  h.runtime.sessions.get(String(limited.id))!.finish('It is small.')
  await assert.rejects(
    h.host.call('session/switchAgent', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, targetRuntime: target.info.id, attemptId: 'grant-1' }),
    /Switching keeps no access limits yet/,
  )
})

// ---------------------------------------------------------------------------------------- the pins the carry-overs ask for

const viewOf = (h: Awaited<ReturnType<typeof start>>, id: Session['id']) => h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: id })

/** What a chat's limits are stored as, read by a second connection to the desk's index: the moment it is read is the point. */
const storedSource = (stateDir: string, id: string): string | null => {
  const db = new DatabaseSync(join(stateDir, 'sessions.sqlite'), { readOnly: true })
  try { return (db.prepare('SELECT source FROM conversation_grants WHERE runtime=? AND id=?').get(String(FAKE_RUNTIME_ID), id)?.['source'] as string | undefined) ?? null } finally { db.close() }
}

test('a chat without a grant still switches agents as before, on a desk where another chat has one', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const target = new FakeRuntime({ id: runtimeId('second') })
  h.host.register(target)
  const work = await realpath(tempDir('grant-switch-free-'))
  const limited = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, grant: { ...NO_LIMITS, write: [work] } })
  const free = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: free.id, input: typed('Describe the layout') })
  h.runtime.sessions.get(String(free.id))!.finish('It is small.')
  const switched = await h.host.call('session/switchAgent', { runtime: FAKE_RUNTIME_ID, sessionId: free.id, targetRuntime: target.info.id, attemptId: 'free-1' })
  assert.equal(switched.segments.length, 2)
  assert.equal(target.sessions.size, 1)
})

test('a switch is refused too while the chat cannot be read to the top of its limits, and the new agent is asked for nothing', async (t) => {
  const stateDir = tempDir('grant-switch-pending-desk-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    // A chat the desk will open as `fake-session-1`, recorded under a conversation it cannot place, on a runtime that stores a limit somewhere.
    db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'elsewhere', JSON.stringify({ ...NO_LIMITS, level: 'read' }), 'person', 0)
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'fake-session-1', String(FAKE_RUNTIME_ID), 'ghost-parent')
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  const target = new FakeRuntime({ id: runtimeId('second') })
  h.host.register(target)
  const work = await realpath(tempDir('grant-switch-pending-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  assert.equal(chat.id, 'fake-session-1')
  assert.equal((await viewOf(h, chat.id)).pending, true)
  await h.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, input: typed('Describe the layout') })
  h.runtime.sessions.get(String(chat.id))!.finish('It is small.')
  await assert.rejects(
    h.host.call('session/switchAgent', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, targetRuntime: target.info.id, attemptId: 'grant-2' }),
    /Switching keeps no access limits yet/,
  )
  assert.equal(target.sessions.size, 0, 'the refusal comes before the new agent is asked for anything')
})

test('a Seat is refused a switch with the words it always had: what it was opened with is no limit stored, and none to clear in Access', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const target = new FakeRuntime({ id: runtimeId('second') })
  h.host.register(target)
  const work = await realpath(tempDir('grant-switch-seat-'))
  await h.host.call('workspace/open', { path: work })
  await mkdir(join(h.stateDir, 'agents', 'reviewer'), { recursive: true })
  await writeFile(join(h.stateDir, 'agents', 'reviewer', 'AGENT.md'), '---\nname: reviewer\nceiling: read\nprefer: [fake]\n---\nRead.\n', 'utf8')
  const seat = (await h.host.call('agent/seat', { id: 'reviewer', cwd: work })) as Session
  assert.equal((await viewOf(h, seat.id)).source, 'seat')
  h.runtime.sessions.get(String(seat.id))!.finish('Reviewed.')
  await assert.rejects(
    h.host.call('session/switchAgent', { runtime: FAKE_RUNTIME_ID, sessionId: seat.id, targetRuntime: target.info.id, attemptId: 'seat-1' }),
    /Agent switching is available in an ordinary, unarchived chat/,
  )
})

test('a fork of a conversation with no limits writes nothing: no row, none that limits nothing, and no audit line', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-nothing-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const fork = await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  assert.deepEqual(await viewOf(h, fork.id), { grant: null, source: 'none', editable: true, folders: [work], pending: false, dims: {} })
  assert.equal(storedSource(h.stateDir, String(fork.id)), null, 'no row at all')
  assert.deepEqual((await h.host.call('audit/query', { root: work })).filter((entry) => entry.kind === 'grant/set' || entry.kind === 'grant/cleared'), [])
})

test('a fork of a conversation whose stored limits narrow nothing gets no row, not one that limits nothing', async (t) => {
  const stateDir = tempDir('grant-fork-open-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'open-1', JSON.stringify(NO_LIMITS), 'person', 0)
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-open-work-'))
  const source = { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('open-1') }
  const held = await h.host.call('session/grant', source)
  assert.deepEqual([held.source, held.grant], ['person', NO_LIMITS], 'the source does hold a row, and it limits nothing')
  const fork = await h.host.call('session/fork', { ...source, options: { cwd: work } })
  assert.deepEqual(await viewOf(h, fork.id), { grant: null, source: 'none', editable: true, folders: [work], pending: false, dims: {} })
  assert.equal(storedSource(stateDir, String(fork.id)), null)
})

test('a carried row is audited as a set, marked carried, in the folder the fork works in', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-audit-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: { ...NO_LIMITS, write: [work] } })
  const fork = await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  const lines = (await h.host.call('audit/query', { root: work })).filter((entry) => entry.kind === 'grant/set')
  const own = lines.find((entry) => entry.sessionId === String(chat.id))
  const carried = lines.find((entry) => entry.sessionId === String(fork.id))
  assert.equal(own?.detail, undefined, 'the person set the first, and it says nothing more')
  assert.equal(carried?.detail, 'carried')
  assert.equal(carried?.runtime, FAKE_RUNTIME_ID)
  assert.equal(lines.length, 2)
})

test('a folder the limits name that is gone, or is no longer a folder, is dropped from the copy and never kept as written', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-gone-'))
  const [kept, vanished, replaced] = ['kept', 'vanished', 'replaced'].map((name) => join(work, name)) as [string, string, string]
  for (const folder of [kept, vanished, replaced]) await mkdir(folder)
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const own: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [kept, vanished, replaced] }
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: own })
  await rm(vanished, { recursive: true })
  await rm(replaced, { recursive: true })
  await writeFile(replaced, 'now a file')
  const fork = await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  const view = await viewOf(h, fork.id)
  assert.equal(view.source, 'carried')
  assert.deepEqual(view.grant, { ...own, write: [kept] }, 'what is gone is not carried, the rest is, and nothing else changes')
  assert.deepEqual((await viewOf(h, chat.id)).grant?.write, [kept, replaced, vanished], 'the source is not touched')
  // With none of them left the copy may change nowhere: an empty list, which is the narrowest, not no list.
  await rm(kept, { recursive: true })
  const bare = await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  assert.deepEqual((await viewOf(h, bare.id)).grant, { ...own, write: [] })
})

test('a folder the limits name that has since become a link leading elsewhere is dropped, not followed: the copy reaches no further than its source did', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-link-'))
  const outside = await realpath(tempDir('grant-fork-outside-'))
  const [kept, linked] = ['kept', 'linked'].map((name) => join(work, name)) as [string, string]
  await mkdir(kept)
  await mkdir(linked)
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: { ...NO_LIMITS, level: 'edit', write: [kept, linked] } })
  await rm(linked, { recursive: true })
  await symlink(outside, linked)
  const fork = await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  const write = (await viewOf(h, fork.id)).grant?.write
  assert.deepEqual(write, [kept])
  assert.ok(!JSON.stringify(write).includes(outside), 'the folder the link leads to was never one it was given')
})

test('a fork of a helper the desk cannot place yet is refused before the agent is asked to copy it', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-pending-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: { ...NO_LIMITS, write: [work] } })
  const ghost = sessionId('ghost-1')
  assert.equal((await viewOf(h, ghost)).pending, true)
  await assert.rejects(
    h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: ghost }),
    /This helper is not yet placed under its conversation\. Fork it once it is\./,
  )
  assert.equal(h.runtime.lastForkOptions, null, 'the agent was never asked to copy it')
  assert.equal(h.runtime.sessions.size, 1, 'and no copy is left running')
})

test('a source that turns unreadable while the agent copies it is refused, and the copy is closed rather than left running', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-race-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const ghost = sessionId('ghost-race')
  assert.equal((await viewOf(h, ghost)).pending, false, 'nothing is narrowed yet: the desk reads no limit')
  const closed: string[] = []
  let copied: string | null = null
  const copy = h.runtime.forkSession.bind(h.runtime)
  h.runtime.forkSession = async (...args) => {
    const live = await copy(...args)
    copied = String(live.id)
    const close = live.close.bind(live)
    live.close = async () => { closed.push(String(live.id)); await close() }
    // While the agent was copying, a person narrowed a chat: the conversation that cannot be placed may be under it.
    await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: { ...NO_LIMITS, write: [work] } })
    return live
  }
  await assert.rejects(h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: ghost }), /This helper is not yet placed under its conversation/)
  assert.deepEqual(closed, [copied], 'the copy the agent made was closed')
  assert.equal(h.host.registry.get(h.runtime.info.id, sessionId(copied!))?.live ?? null, null, 'and the desk holds no handle for it')
  // Closed, not gone: the agent made it and the desk's index has it, so it can be opened again, and a copy nothing was written for opens
  // as a conversation with no limits. It is left at the narrowest there is instead, which the person may clear, and it is audited as a carry is.
  const copyId = String(copied)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(copyId) }
  const left = await h.host.call('session/grant', at)
  assert.deepEqual([left.source, left.grant], ['carried', UNREADABLE_GRANT])
  assert.equal(storedSource(h.stateDir, copyId), 'carried')
  const audited = (await h.host.call('audit/query', {})).filter((entry) => entry.kind === 'grant/set' && entry.sessionId === copyId)
  assert.deepEqual(audited.map((entry) => entry.detail), ['carried'])
  const reopened = await h.host.call('session/resume', { ...at, options: { cwd: work } })
  assert.deepEqual([reopened.settings?.grant?.source, reopened.settings?.grant?.grant], ['carried', UNREADABLE_GRANT], 'it opens closed')
  assert.deepEqual((await h.host.call('session/grant', at)).grant, UNREADABLE_GRANT)
})

test('the limits are stored before the fork call attaches the copy, so nothing is handed one that has none', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-order-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: { ...NO_LIMITS, write: [work] } })
  const atAttach: Array<string | null> = []
  const copy = h.runtime.forkSession.bind(h.runtime)
  h.runtime.forkSession = async (...args) => {
    const live = await copy(...args)
    // Each time the desk takes the copy's handle, what is stored for it at that moment is what is read. The host's own runtime takes it
    // once as the agent answers, with nothing awaited between that and the carry; the fork call takes it last, as it hands the copy on.
    const record = h.host.registry.get(h.runtime.info.id, live.id)!
    let handle = record.live
    Object.defineProperty(record, 'live', { configurable: true, enumerable: true, get: () => handle, set: (next) => { atAttach.push(storedSource(h.stateDir, String(live.id))); handle = next } })
    return live
  }
  await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  assert.equal(atAttach.at(-1), 'carried', 'the last time the desk took the copy, its limits were already stored')
})

test('the limits a fork carries are held on its own handle and read back, before the fork is handed back', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-hold-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: holds.info.id, sessionId: chat.id, grant: { ...NO_LIMITS, level: 'read' } })
  const fork = await h.host.call('session/fork', { runtime: holds.info.id, sessionId: chat.id })
  const handle = holds.sessions.get(String(fork.id)) as HoldSession
  assert.equal(handle.sandbox, 'read-only', 'the control the runtime names was set on the copy, which opened as the runtime opens one')
  const view = await h.host.call('session/grant', { runtime: holds.info.id, sessionId: fork.id })
  assert.equal(view.source, 'carried')
  assert.equal(view.dims.level?.hold, 'held')
  assert.deepEqual(fork.settings?.grant, view, 'and the fork it was handed back says how')
})

test('a fork is not handed back while the agent has yet to take the limits it carries', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-wait-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: holds.info.id, sessionId: chat.id, grant: { ...NO_LIMITS, level: 'read' } })
  let open!: () => void
  const gate = new Promise<void>((resolve) => { open = resolve })
  let asked = 0
  const copy = holds.forkSession.bind(holds)
  holds.forkSession = async (...args) => {
    const live = (await copy(...args)) as HoldSession
    const set = live.setOption.bind(live)
    live.setOption = async (id, value) => { asked += 1; await gate; await set(id, value) }
    return live
  }
  let handedBack = false
  const forking = h.host.call('session/fork', { runtime: holds.info.id, sessionId: chat.id }).then((fork) => { handedBack = true; return fork })
  await until(() => asked > 0, 5_000, 'the agent to be asked for the limits')
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(handedBack, false)
  open()
  const fork = await forking
  assert.equal((holds.sessions.get(String(fork.id)) as HoldSession).sandbox, 'read-only')
})

test('the limits are asked of the agent twice for a fork: as they are written, and again as it is handed back', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-twice-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: holds.info.id, sessionId: chat.id, grant: { ...NO_LIMITS, level: 'read' } })
  const sets: string[] = []
  const copy = holds.forkSession.bind(holds)
  holds.forkSession = async (...args) => {
    const live = (await copy(...args)) as HoldSession
    const set = live.setOption.bind(live)
    live.setOption = async (id, value) => { sets.push(`${id}=${String(value)}`); await set(id, value) }
    return live
  }
  const fork = await h.host.call('session/fork', { runtime: holds.info.id, sessionId: chat.id })
  assert.equal((await h.host.call('session/grant', { runtime: holds.info.id, sessionId: fork.id })).dims.level?.hold, 'held')
  assert.deepEqual(sets, ['sandbox=read-only', 'sandbox=read-only'])
})

// ---------------------------------------------------------------------------------------- a review in a conversation of its own

/** A review that runs in a conversation of its own, which the one it was asked from never hears about: a new conversation made from it. */
const SIDE = { type: 'uncommitted', delivery: 'detached' } as const

test('a review on a side thread keeps the limits its source is held to, and one of a chat with none starts with none (final review I5)', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-review-carry-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const free = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const grant: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [work] }
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant })
  const side = await h.host.call('session/review', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, target: SIDE })
  assert.ok(side, 'a review on a side thread is a conversation of its own')
  const view = await viewOf(h, side.id)
  assert.deepEqual([view.source, view.grant], ['carried', grant], 'it runs with no more than what its source was held to')
  assert.equal(storedSource(h.stateDir, String(side.id)), 'carried')
  assert.deepEqual(side.settings?.grant, view, 'and the conversation it is handed back as says so')
  const audited = (await h.host.call('audit/query', {})).filter((entry) => entry.kind === 'grant/set' && entry.sessionId === String(side.id))
  assert.deepEqual(audited.map((entry) => entry.detail), ['carried'], 'audited as a fork\'s carry is')
  assert.equal((await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: side.id, grant: null })).source, 'none', 'and the person may clear it, as a fork\'s')
  // A chat held to nothing has a review held to nothing, with no row written for it: no stored limit, no change.
  const bare = await h.host.call('session/review', { runtime: FAKE_RUNTIME_ID, sessionId: free.id, target: SIDE })
  assert.ok(bare)
  assert.deepEqual([(await viewOf(h, bare.id)).source, storedSource(h.stateDir, String(bare.id)), bare.settings?.grant], ['none', null, undefined])
  // A review in the chat's own thread makes no conversation, so nothing is carried and nothing is made.
  const before = h.runtime.sessions.size
  assert.equal(await h.host.call('session/review', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, target: { type: 'uncommitted' } }), null)
  assert.equal(h.runtime.sessions.size, before)
})

test('a review on a side thread of a chat that cannot be read to the top of its limits is refused before the agent is asked to start it, and one in its own thread is not', async (t) => {
  const stateDir = tempDir('grant-review-pending-desk-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    // A chat the desk will open as `fake-session-1`, recorded under a conversation it cannot place, on a runtime that stores a limit somewhere.
    db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'elsewhere', JSON.stringify({ ...NO_LIMITS, level: 'read' }), 'person', 0)
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'fake-session-1', String(FAKE_RUNTIME_ID), 'ghost-parent')
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-review-pending-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  assert.equal(chat.id, 'fake-session-1')
  assert.equal((await viewOf(h, chat.id)).pending, true, 'the premise: what it is held to is not yet known')
  await assert.rejects(
    h.host.call('session/review', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, target: SIDE }),
    /This helper is not yet placed under its conversation\. Review it once it is\./,
  )
  assert.equal(h.runtime.sessions.size, 1, 'the agent was never asked to start it, and no review is left running')
  assert.equal(await h.host.call('session/review', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, target: { type: 'uncommitted' } }), null, 'a review in its own thread starts no conversation, and is as it was')
})

test('a source that turns unreadable while the agent starts its review is refused, and the conversation the agent made is closed rather than left running', async (t) => {
  const stateDir = tempDir('grant-review-race-desk-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    // A chat the desk will open as `fake-session-1`, recorded under a conversation it cannot place. Nothing is limited yet, so that is no limit to wait for.
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'fake-session-1', String(FAKE_RUNTIME_ID), 'ghost-parent')
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-review-race-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const other = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  assert.equal(chat.id, 'fake-session-1')
  assert.equal((await viewOf(h, chat.id)).pending, false, 'the premise: nothing is limited yet')
  const closed: string[] = []
  let made: string | null = null
  const source = h.runtime.sessions.get(String(chat.id))!
  const review = source.review.bind(source)
  source.review = async (target) => {
    const side = await review(target)
    made = String(side!.id)
    const close = side!.close.bind(side)
    side!.close = async () => { closed.push(String(side!.id)); await close() }
    // While the agent was starting it, a person limited a chat: the conversation the source is recorded under may be held by it.
    await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: other.id, grant: { ...NO_LIMITS, write: [work] } })
    return side
  }
  await assert.rejects(h.host.call('session/review', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, target: SIDE }), /This helper is not yet placed under its conversation\. Review it once it is\./)
  assert.ok(made, 'the premise: the agent had started it')
  assert.deepEqual(closed, [made], 'the conversation the agent made was closed')
  assert.equal(h.host.registry.get(h.runtime.info.id, sessionId(made!))?.live ?? null, null, 'and the desk holds no handle for it')
  // Closed, not gone: the agent made it and the desk's index has it. It is left at the narrowest there is, which the person may clear, as a fork's copy is.
  const left = await h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(made!) })
  assert.deepEqual([left.source, left.grant], ['carried', UNREADABLE_GRANT])
  assert.equal(storedSource(h.stateDir, made!), 'carried')
})

test('the limits a review on a side thread carries are held on its own handle and read back, and it is not handed back before they are', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-review-hold-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: holds.info.id, sessionId: chat.id, grant: { ...NO_LIMITS, level: 'read' } })
  let open!: () => void
  const gate = new Promise<void>((resolve) => { open = resolve })
  let asked = 0
  const source = holds.sessions.get(String(chat.id)) as HoldSession
  const review = source.review.bind(source)
  source.review = async (target) => {
    const side = (await review(target)) as HoldSession
    const set = side.setOption.bind(side)
    side.setOption = async (id, value) => { asked += 1; await gate; await set(id, value) }
    return side
  }
  let handedBack = false
  const reviewing = h.host.call('session/review', { runtime: holds.info.id, sessionId: chat.id, target: SIDE }).then((side) => { handedBack = true; return side })
  await until(() => asked > 0, 5_000, 'the agent to be asked for the limits')
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(handedBack, false, 'not handed back while the agent has yet to take the limits it carries')
  open()
  const side = (await reviewing)!
  assert.equal((holds.sessions.get(String(side.id)) as HoldSession).sandbox, 'read-only', 'the control the runtime names was set on the side thread')
  const view = await h.host.call('session/grant', { runtime: holds.info.id, sessionId: side.id })
  assert.equal(view.source, 'carried')
  assert.equal(view.dims.level?.hold, 'held')
  assert.deepEqual(side.settings?.grant, view, 'and the conversation it is handed back as says how')
})

// ---------------------------------------------------------------------------------------- a fork the desk already holds limits for

test('a fork whose id the desk already holds limits for meets them and never replaces them, and a row the carry does not narrow is left as it was', async (t) => {
  const stateDir = tempDir('grant-fork-held-')
  const work = await realpath(tempDir('grant-fork-held-work-'))
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    const put = (id: string, grant: CapabilityGrant) => db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(String(FAKE_RUNTIME_ID), id, JSON.stringify(grant), 'person', 7)
    // The ids the desk mints for its first two forks, each held to something already: the first narrower in its level and wider in its folders
    // than what is carried, the second narrower in both.
    put('fake-session-2', { ...NO_LIMITS, level: 'read' })
    put('fake-session-3', { ...NO_LIMITS, level: 'read', write: [work] })
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  assert.equal(chat.id, 'fake-session-1')
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
  const met = await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  const kept = await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  assert.deepEqual([met.id, kept.id], ['fake-session-2', 'fake-session-3'])
  const view = await viewOf(h, met.id)
  assert.deepEqual([view.source, view.grant], ['carried', { ...NO_LIMITS, level: 'read', write: [work] }], 'met: read from the row it had, the folders from the limits carried; never the edit the source holds')
  const untouched = storedRow(stateDir, 'fake-session-3')
  assert.deepEqual([untouched?.source, untouched?.setAt, JSON.parse(untouched?.body ?? 'null')], ['person', 7, { ...NO_LIMITS, level: 'read', write: [work] }], 'a row the carried limits do not narrow is left exactly as it is: its source and its time too')
  const lines = (await h.host.call('audit/query', { root: work })).filter((entry) => entry.kind === 'grant/set')
  assert.deepEqual(lines.filter((entry) => entry.sessionId === 'fake-session-2').map((entry) => entry.detail), ['carried'])
  assert.deepEqual(lines.filter((entry) => entry.sessionId === 'fake-session-3'), [], 'and nothing was written for it, so nothing is said')
})
// ---------------------------------------------------------------------------------------- what a backup brings back

/** What a chat's limits are stored as, with who set them and when, read by a second connection to the desk's index. */
const storedRow = (stateDir: string, id: string): { body: string; source: string; setAt: number } | null => {
  const db = new DatabaseSync(join(stateDir, 'sessions.sqlite'), { readOnly: true })
  try {
    const row = db.prepare('SELECT body,source,set_at FROM conversation_grants WHERE runtime=? AND id=?').get(String(FAKE_RUNTIME_ID), id)
    return row ? { body: String(row['body']), source: String(row['source']), setAt: Number(row['set_at']) } : null
  } finally { db.close() }
}

/** The conversation a chat is recorded under, as the desk's index has it. */
const storedParent = (stateDir: string, id: string): { runtime: string; id: string } | null => {
  const db = new DatabaseSync(join(stateDir, 'sessions.sqlite'), { readOnly: true })
  try {
    const row = db.prepare('SELECT parent_runtime,parent_id FROM conversation_parents WHERE runtime=? AND id=?').get(String(FAKE_RUNTIME_ID), id)
    return row ? { runtime: String(row['parent_runtime']), id: String(row['parent_id']) } : null
  } finally { db.close() }
}

/** How many rows the desk's index holds of limits and of places, whatever runtime and conversation they are for. */
const heldRows = (stateDir: string): { grants: number; parents: number } => {
  const db = new DatabaseSync(join(stateDir, 'sessions.sqlite'), { readOnly: true })
  try {
    const count = (table: string) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.['n'])
    return { grants: count('conversation_grants'), parents: count('conversation_parents') }
  } finally { db.close() }
}

/** A chat that has said something, so that the desk keeps its transcript and a backup carries it. */
const spoken = async (h: Harness, work: string): Promise<Session> => {
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, input: typed('Describe the layout') })
  h.runtime.sessions.get(String(chat.id))!.finish('It is small.')
  await until(() => h.host.registry.get(h.runtime.info.id, chat.id)?.session.turns.at(-1)?.status === 'completed', 5_000, 'the turn to complete')
  return chat
}

/** The entry a backup's limits list has for a conversation. */
const limitsOf = (backup: BackupFile, id: Session['id'] | string) => backup.limits?.find((one) => one.id === String(id))

/**
 * A backup with what its limits list says of the conversations named changed, or said of one it never named, as a hand-edited or
 * damaged file would say it. A change of `null` leaves the conversation out of the list.
 */
const sayingLimits = (backup: BackupFile, changes: Readonly<Record<string, Record<string, unknown> | null>>): BackupFile => {
  const kept = (backup.limits ?? []).filter((entry) => changes[entry.id] !== null)
  const changed = kept.map((entry) => ({ ...entry, ...changes[entry.id] }))
  const added = Object.entries(changes)
    .filter(([id, change]) => change !== null && !kept.some((entry) => entry.id === id))
    .map(([id, change]) => ({ runtime: FAKE_RUNTIME_ID, id, ...change }))
  return { ...backup, limits: [...changed, ...added] } as unknown as BackupFile
}

/** A conversation reports, as its agent does while it works, that it started helpers; each is named by the id its agent gave it. */
const reported = (h: Harness, by: Session['id'], ...members: string[]): void => {
  h.runtime.emit({
    type: 'item/completed', sessionId: by, turnId: turnId('turn'),
    item: { id: itemId(`spawn-${members.join('-')}`), type: 'subagent', action: 'spawn', status: 'completed', members: members.map((member) => ({ sessionId: member })) },
  })
}

/** A backup that says exactly this of what conversations are held to, whatever shape it is in. */
const listing = (backup: BackupFile, limits: unknown): BackupFile => ({ ...backup, limits }) as unknown as BackupFile

/** Ten conversations, each recorded under the next: one more than any chain is read to, counting the one it starts from. */
const LONG_CHAIN = Array.from({ length: 10 }, (_, index) => `link-${index + 1}`)

/** Every conversation of a chain, each recorded under the next, the last under none. */
const chainOf = (names: readonly string[]): unknown[] =>
  names.map((id, index) => ({ runtime: FAKE_RUNTIME_ID, id, ...(index + 1 < names.length ? { parent: { runtime: FAKE_RUNTIME_ID, id: names[index + 1] } } : {}) }))

/** A logger that keeps what it is told, with the details it was told it with, across its children. */
class Heard extends Logger {
  constructor(readonly warned: { message: string; details: unknown }[] = [], readonly told: { message: string; details: unknown }[] = []) {
    super('test', { level: 'error', console: false })
  }

  override child(): Logger { return new Heard(this.warned, this.told) }
  override warn(message: string, details?: unknown): void { this.warned.push({ message, details }) }
  override info(message: string, details?: unknown): void { this.told.push({ message, details }) }
}

test('a backup restored on a fresh desk keeps what each conversation was held to and the conversation it was recorded under, and brings nothing for one held to nothing', async (t) => {
  const stateDir = tempDir('grant-backup-desk-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    // The desk's second chat is a helper recorded under its first.
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'fake-session-2', String(FAKE_RUNTIME_ID), 'fake-session-1')
  } finally { db.close() }
  const from = await start({}, stateDir)
  t.after(() => stop(from))
  const work = await realpath(tempDir('grant-backup-work-'))
  const parent = await spoken(from, work)
  const helper = await spoken(from, work)
  const free = await spoken(from, work)
  assert.deepEqual([parent.id, helper.id, free.id], ['fake-session-1', 'fake-session-2', 'fake-session-3'])
  const above: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [work] }
  await from.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: parent.id, grant: above })
  await from.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: helper.id, grant: { ...NO_LIMITS, level: 'read' } })
  const backup = await from.host.call('backup/export', {})
  assert.deepEqual(limitsOf(backup, parent.id)?.grant, { grant: above, source: 'person' })
  assert.deepEqual(limitsOf(backup, helper.id)?.parent, { runtime: FAKE_RUNTIME_ID, id: 'fake-session-1' })
  assert.equal(limitsOf(backup, free.id), undefined, 'a conversation held to nothing and recorded under none brings no entry')
  assert.deepEqual(Object.keys(limitsOf(backup, parent.id) ?? {}).sort(), ['grant', 'id', 'runtime'], 'one recorded under none brings no parent')
  for (const one of backup.transcripts) assert.deepEqual(Object.keys(one).sort(), ['data', 'id', 'runtime'], 'a transcript carries its body and nothing of what its conversation is held to')

  const to = await start()
  t.after(() => stop(to))
  const report = await to.host.call('backup/import', { backup })
  assert.equal(report.transcripts.restored, 3)
  const restored = await viewOf(to, parent.id)
  assert.deepEqual([restored.source, restored.grant], ['person', above])
  assert.deepEqual((await viewOf(to, helper.id)).grant, { ...NO_LIMITS, level: 'read', write: [work] }, 'its own limit, met with the one above it through the edge the backup brought')
  assert.deepEqual(storedParent(to.stateDir, 'fake-session-2'), { runtime: FAKE_RUNTIME_ID, id: 'fake-session-1' })
  assert.equal(storedRow(to.stateDir, 'fake-session-3'), null, 'nothing is stored for the one held to nothing')
  assert.equal(storedParent(to.stateDir, 'fake-session-3'), null)
})

test('a conversation limited before it said anything, which no transcript carries, comes back limited, and is opened limited', async (t) => {
  const from = await start()
  t.after(() => stop(from))
  const work = await realpath(tempDir('grant-backup-bodiless-work-'))
  const chat = await from.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const limits: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [work] }
  await from.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: limits })
  const backup = await from.host.call('backup/export', {})
  assert.deepEqual(backup.transcripts, [], 'it has said nothing, so the desk keeps no body for it')
  assert.deepEqual(backup.limits, [{ runtime: FAKE_RUNTIME_ID, id: String(chat.id), grant: { grant: limits, source: 'person' } }], 'and its limits are carried all the same')

  const to = await start()
  t.after(() => stop(to))
  const report = await to.host.call('backup/import', { backup })
  assert.deepEqual(report.transcripts, { restored: 0, skipped: 0 })
  const restored = await viewOf(to, chat.id)
  assert.deepEqual([restored.source, restored.grant], ['person', limits])
  await to.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  const opened = await viewOf(to, chat.id)
  // Opened with no folder, on a desk that was never told where it works: held to what it was. It has no folder to choose from, but
  // the limits it stores may be cleared all the same (the final review, M8).
  assert.deepEqual([opened.source, opened.grant, opened.editable, opened.folders], ['person', limits, true, []], 'opened, it is held to what it was, and may have that cleared')
})

test('a conversation whose cached body was evicted, which no transcript carries either, comes back limited all the same', async (t) => {
  const root = tempDir('grant-backup-evicted-')
  const host = new Host({ logger: silent, state: new StateStore(join(root, 'state.json')), builtinAgents: join(root, 'agents'), libraryHome: join(root, 'library') })
  t.after(() => host.dispose())
  const runtime = new FakeRuntime({ capabilities: { archiveHistory: false } })
  const external = await runtime.createSession({ cwd: root })
  runtime.stored.set(external.id, [{ id: turnId('turn'), status: 'completed', items: [{ type: 'assistantMessage', id: itemId('answer'), text: 'Synthetic cached body' }] }])
  host.register(runtime)
  await host.start()
  await host.call('session/read', { runtime: runtime.info.id, sessionId: external.id })
  const limits: CapabilityGrant = { ...NO_LIMITS, level: 'read' }
  await host.call('session/grant/set', { runtime: runtime.info.id, sessionId: external.id, grant: limits })
  assert.equal((await host.call('history/clearCached', {})).count, 1, 'the body the desk kept of it is gone')
  const backup = await host.call('backup/export', {})
  assert.deepEqual(backup.transcripts, [], 'so no transcript carries it')
  assert.deepEqual(backup.limits, [{ runtime: String(runtime.info.id), id: String(external.id), grant: { grant: limits, source: 'person' } }])

  const to = await start()
  t.after(() => stop(to))
  await to.host.call('backup/import', { backup })
  assert.deepEqual((await viewOf(to, external.id)).grant, limits)
  await to.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: external.id })
  assert.deepEqual((await viewOf(to, external.id)).grant, limits, 'and it is held to them when it is next opened')
})

test('a helper recorded under a limited conversation comes back under its limits though no transcript carries either, and so does the helper of a helper, in whatever order the file lists them', async (t) => {
  const from = await start()
  t.after(() => stop(from))
  const work = await realpath(tempDir('grant-backup-helpers-work-'))
  const root = await from.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const limits: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: [work] }
  await from.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: root.id, grant: limits })
  // The conversation reports a helper, and the helper one of its own: each is recorded under what reported it, as the desk records a helper it hears of.
  reported(from, root.id, 'helper-1')
  reported(from, sessionId('helper-1'), 'helper-2')
  assert.deepEqual(storedParent(from.stateDir, 'helper-2'), { runtime: FAKE_RUNTIME_ID, id: 'helper-1' })
  const backup = await from.host.call('backup/export', {})
  assert.deepEqual(backup.transcripts, [])
  assert.deepEqual((backup.limits ?? []).map((entry) => entry.id).sort(), ['fake-session-1', 'helper-1', 'helper-2'])

  const to = await start()
  t.after(() => stop(to))
  // The helper of the helper first, the root last: no helper's parent is placed when its turn comes in the file.
  await to.host.call('backup/import', { backup: listing(backup, [...(backup.limits ?? [])].reverse()) })
  assert.deepEqual(storedParent(to.stateDir, 'helper-1'), { runtime: FAKE_RUNTIME_ID, id: 'fake-session-1' })
  assert.deepEqual(storedParent(to.stateDir, 'helper-2'), { runtime: FAKE_RUNTIME_ID, id: 'helper-1' })
  for (const id of ['helper-1', 'helper-2']) assert.deepEqual((await viewOf(to, sessionId(id))).grant, limits, id)
})

test('a restore over limits the desk already holds only narrows them: a row it does not narrow is left as it was, one it does is met, and a helper keeps the parent it has', async (t) => {
  const stateDir = tempDir('grant-backup-over-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    // The desk's third chat is a helper recorded under its first.
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'fake-session-3', String(FAKE_RUNTIME_ID), 'fake-session-1')
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-backup-over-work-'))
  const inner = await spoken(h, work)
  const mixed = await spoken(h, work)
  const helper = await spoken(h, work)
  assert.deepEqual([inner.id, mixed.id, helper.id], ['fake-session-1', 'fake-session-2', 'fake-session-3'])
  const wide: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [work] }
  for (const chat of [inner, mixed]) await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: wide })
  const backup = await h.host.call('backup/export', {})
  assert.deepEqual(limitsOf(backup, helper.id)?.parent, { runtime: FAKE_RUNTIME_ID, id: 'fake-session-1' }, 'the backup carries the helper\'s place in its list of limits')
  // Since the backup each was narrowed: the first in every way, the second in its level alone.
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: inner.id, grant: { ...NO_LIMITS, level: 'read', write: [] } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: mixed.id, grant: { ...NO_LIMITS, level: 'read' } })
  const before = storedRow(stateDir, 'fake-session-1')
  assert.equal(before?.source, 'person')
  // The file says the helper was under the second chat; it is under the first, and the first parent stands.
  const report = await h.host.call('backup/import', { backup: sayingLimits(backup, { 'fake-session-3': { parent: { runtime: FAKE_RUNTIME_ID, id: 'fake-session-2' } } }) })
  assert.deepEqual(report.transcripts, { restored: 0, skipped: 3 }, 'every conversation is here already, and none is rolled back')
  assert.deepEqual(storedRow(stateDir, 'fake-session-1'), before, 'a row the backup does not narrow is left exactly as it was: its source and its time too')
  const met = await viewOf(h, mixed.id)
  assert.deepEqual(met.grant, { ...NO_LIMITS, level: 'read', write: [work] }, 'a row it does narrow is met with it, in each way, and is wider in none')
  assert.equal(storedRow(stateDir, 'fake-session-2')?.source, 'carried')
  assert.deepEqual(storedParent(stateDir, 'fake-session-3'), { runtime: FAKE_RUNTIME_ID, id: 'fake-session-1' })
})

test('a limit in a backup that cannot be read is restored as the narrowest there is, never as none', async (t) => {
  const from = await start()
  t.after(() => stop(from))
  const work = await realpath(tempDir('grant-backup-bad-work-'))
  const unread: Array<readonly [string, unknown]> = [
    ['another version', { grant: { ...NO_LIMITS, v: 2 }, source: 'person' }],
    ['a key the grant does not have', { grant: { ...NO_LIMITS, level: 'edit', extra: true }, source: 'person' }],
    ['a prototype slipped in', { grant: JSON.parse('{"v":1,"level":"any","write":"any","read":"any","delegate":"any","approvers":["person"],"__proto__":{"level":"read"}}'), source: 'person' }],
    ['a folder that is not a full path', { grant: { ...NO_LIMITS, write: ['not/a/full/path'] }, source: 'person' }],
    ['no grant in it', { grant: null, source: 'person' }],
    ['no more than a word', 'read everything'],
  ]
  const chats: Session[] = []
  for (const _ of unread) chats.push(await spoken(from, work))
  const backup = await from.host.call('backup/export', {})
  const damaged = sayingLimits(backup, Object.fromEntries(chats.map((chat, index) => [String(chat.id), { grant: unread[index]![1] }])))
  const to = await start()
  t.after(() => stop(to))
  assert.equal((await to.host.call('backup/import', { backup: damaged })).transcripts.restored, unread.length)
  for (const [index, [what]] of unread.entries()) {
    const chat = chats[index]!
    assert.deepEqual((await viewOf(to, chat.id)).grant, UNREADABLE_GRANT, what)
    assert.deepEqual(JSON.parse(storedRow(to.stateDir, String(chat.id))?.body ?? 'null'), UNREADABLE_GRANT, what)
  }
})

test('a restore writes none that limits nothing, reads no edge it cannot, takes a source it does not know as carried, and skips what is not an entry', async (t) => {
  const from = await start()
  t.after(() => stop(from))
  const work = await realpath(tempDir('grant-backup-skip-work-'))
  const open = await spoken(from, work)
  const odd = await spoken(from, work)
  const odder = await spoken(from, work)
  const oddest = await spoken(from, work)
  const seated = await spoken(from, work)
  const backup = await from.host.call('backup/export', {})
  assert.equal('limits' in backup, false, 'a desk that holds no limits writes no list at all, so what it exports is what it was')
  const changed = sayingLimits(backup, {
    [String(open.id)]: { grant: { grant: NO_LIMITS, source: 'person' } },
    // An edge is two strings. A number is one the database would take as text, and so would the wrong place; the others it would not take at all.
    [String(odd.id)]: { parent: { runtime: 7, id: 'fake-session-1' } },
    [String(odder.id)]: { parent: { runtime: FAKE_RUNTIME_ID, id: null } },
    [String(oddest.id)]: { parent: 'fake-session-1' },
    [String(seated.id)]: { grant: { grant: { ...NO_LIMITS, level: 'edit' }, source: 'seat' } },
  })
  const to = await start()
  t.after(() => stop(to))
  const report = await to.host.call('backup/import', { backup: changed })
  assert.deepEqual(report.transcripts, { restored: 5, skipped: 0 })
  assert.equal(storedRow(to.stateDir, String(open.id)), null, 'a limit that limits nothing is not written')
  for (const chat of [odd, odder, oddest]) assert.equal(storedParent(to.stateDir, String(chat.id)), null, 'an edge that is not two strings is not an edge')
  const view = await viewOf(to, seated.id)
  assert.deepEqual([view.source, view.grant], ['carried', { ...NO_LIMITS, level: 'edit' }])

  // What is not a list, and what in a list is not an entry, is nothing: it stops nothing, and writes nothing.
  const alien = await start()
  t.after(() => stop(alien))
  for (const limits of ['everything', 7, { runtime: FAKE_RUNTIME_ID, id: 'x' }, null]) await alien.host.call('backup/import', { backup: listing(backup, limits) })
  const hostile = [null, 7, 'x', [], { runtime: 7, id: 'fake-session-1', grant: { grant: { ...NO_LIMITS, level: 'read' }, source: 'person' } }, { runtime: FAKE_RUNTIME_ID, id: 9, grant: { grant: { ...NO_LIMITS, level: 'read' }, source: 'person' } }, { runtime: FAKE_RUNTIME_ID }, { id: 'fake-session-2', grant: { grant: { ...NO_LIMITS, level: 'read' }, source: 'person' } }]
  await alien.host.call('backup/import', { backup: listing(backup, hostile) })
  assert.deepEqual(heldRows(alien.stateDir), { grants: 0, parents: 0 }, 'not one row, for any runtime or id')
})

test('a restore keeps only the folders that are still the real folders they were saved as: one that is gone, a file, a link and a path through .. are dropped, and a list that empties is [], never any', async (t) => {
  const from = await start()
  t.after(() => stop(from))
  const work = await realpath(tempDir('grant-backup-folders-'))
  const outside = await realpath(tempDir('grant-backup-outside-'))
  const [kept, file, linked, sub, target, gone] = ['kept', 'file', 'linked', 'sub', 'target', 'gone'].map((name) => join(work, name)) as [string, string, string, string, string, string]
  for (const folder of [kept, sub, target]) await mkdir(folder)
  await writeFile(file, 'not a folder')
  await symlink(outside, linked)
  const some = await spoken(from, work)
  const none = await spoken(from, work)
  const backup = await from.host.call('backup/export', {})
  const changed = sayingLimits(backup, {
    // `..` leads to a folder that exists, and a link leads to one: following either is a folder the person never gave.
    [String(some.id)]: { grant: { grant: { ...NO_LIMITS, level: 'edit', write: [kept, gone, file, linked, `${sub}/../target`] }, source: 'person' } },
    [String(none.id)]: { grant: { grant: { ...NO_LIMITS, level: 'edit', write: [gone] }, source: 'person' } },
  })
  const to = await start()
  t.after(() => stop(to))
  await to.host.call('backup/import', { backup: changed })
  assert.deepEqual((await viewOf(to, some.id)).grant, { ...NO_LIMITS, level: 'edit', write: [kept] })
  const body = storedRow(to.stateDir, String(some.id))?.body ?? ''
  assert.ok(!body.includes(outside) && !body.includes(target), 'what a link or a .. led to was never kept')
  assert.deepEqual((await viewOf(to, none.id)).grant, { ...NO_LIMITS, level: 'edit', write: [] }, 'a conversation whose folders have all gone may change nowhere, not anywhere')
})

test('an edge a restore writes also writes what its parent is held to into the helper, so the helper keeps it were the edge ever gone, and one the helper already has is left alone', async (t) => {
  const stateDir = tempDir('grant-backup-meet-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    // A helper the desk already has under a first parent it holds no limits for, and a second conversation it holds limits for.
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'placed', String(FAKE_RUNTIME_ID), 'elsewhere')
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-backup-meet-work-'))
  const limits: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: [work] }
  const listed = [
    { runtime: FAKE_RUNTIME_ID, id: 'parent', grant: { grant: limits, source: 'person' } },
    { runtime: FAKE_RUNTIME_ID, id: 'helper', parent: { runtime: FAKE_RUNTIME_ID, id: 'parent' } },
    { runtime: FAKE_RUNTIME_ID, id: 'placed', parent: { runtime: FAKE_RUNTIME_ID, id: 'parent' } },
  ]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  const own = storedRow(stateDir, 'helper')
  assert.deepEqual([own?.source, JSON.parse(own?.body ?? 'null')], ['carried', limits], 'the limits its parent is held to are its own now')
  assert.deepEqual(limitsOf(await h.host.call('backup/export', {}), 'helper')?.grant, { grant: limits, source: 'carried' }, 'and a backup of this desk says they are carried, not the person\'s')
  const db2 = new DatabaseSync(join(stateDir, 'sessions.sqlite'))
  try {
    db2.prepare('DELETE FROM conversation_parents WHERE runtime=? AND id=?').run(String(FAKE_RUNTIME_ID), 'helper')
  } finally { db2.close() }
  assert.deepEqual((await viewOf(h, sessionId('helper'))).grant, limits, 'with the edge gone it is still held to them')
  assert.deepEqual(storedParent(stateDir, 'placed'), { runtime: FAKE_RUNTIME_ID, id: 'elsewhere' }, 'the first parent stands')
  assert.equal(storedRow(stateDir, 'placed'), null, 'and what the parent the file names is held to is not taken from it')
})

test('what a parent is held to is written into a restored helper only as far as its folders are still the real folders they were stored as', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-backup-snapshot-work-'))
  const outside = await realpath(tempDir('grant-backup-snapshot-outside-'))
  const [kept, linked] = ['kept', 'linked'].map((name) => join(work, name)) as [string, string]
  await mkdir(kept)
  await mkdir(linked)
  const parent = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: parent.id, grant: { ...NO_LIMITS, level: 'edit', write: [kept, linked] } })
  // Since it was set, one of its folders has become a link that leads elsewhere.
  await rm(linked, { recursive: true })
  await symlink(outside, linked)
  const listed = [{ runtime: FAKE_RUNTIME_ID, id: 'helper', parent: { runtime: FAKE_RUNTIME_ID, id: String(parent.id) } }]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  const own = storedRow(h.stateDir, 'helper')
  assert.equal(own?.source, 'carried')
  assert.deepEqual((JSON.parse(own?.body ?? 'null') as CapabilityGrant | null)?.write, [kept], 'the folder that now leads elsewhere is not one the helper is given')
  assert.ok(!(own?.body ?? '').includes(outside), 'nor is the folder it leads to')
})

test('a backup places no helper under a conversation that cannot be read to the top of its limits: the helper is left as one nobody placed is, closed, and the end of the chain, which reads, is as it was', async (t) => {
  const from = await start()
  t.after(() => stop(from))
  const work = await realpath(tempDir('grant-backup-deep-work-'))
  const read: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: [work] }
  // Ten conversations that each hold limits, each recorded under the next: the first is under more than any chain is read to.
  const links = LONG_CHAIN.map((id, index) => ({
    runtime: FAKE_RUNTIME_ID, id, grant: { grant: read, source: 'person' },
    ...(index + 1 < LONG_CHAIN.length ? { parent: { runtime: FAKE_RUNTIME_ID, id: LONG_CHAIN[index + 1] } } : {}),
  }))
  const listed = [...links, { runtime: FAKE_RUNTIME_ID, id: 'below', parent: { runtime: FAKE_RUNTIME_ID, id: LONG_CHAIN[0] } }]
  await from.host.call('backup/import', { backup: listing(await from.host.call('backup/export', {}), listed) })
  assert.equal((await viewOf(from, sessionId(LONG_CHAIN[0]!))).pending, true, 'the head of the chain cannot be read to its top')
  // A place is written where a report of the helper would write it (`#noteDelegation`), which is under a conversation that is read to a stored limit.
  assert.equal(storedParent(from.stateDir, 'below'), null, 'so it is not placed under the one that cannot be read')
  assert.equal(storedRow(from.stateDir, 'below'), null, 'and nothing of what that conversation holds is written into it')
  const view = await viewOf(from, sessionId('below'))
  assert.deepEqual([view.pending, view.grant], [false, null], 'it reads as every helper nobody placed does: as none, while nothing live holds a limit that could have started it')
  // Once a conversation that is live holds one, it may be the one that started it, and it is closed, until a report of it places it.
  const live = await from.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await from.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: live.id, grant: { ...NO_LIMITS, level: 'read' } })
  const closed = await viewOf(from, sessionId('below'))
  assert.deepEqual([closed.pending, closed.grant], [true, null], 'and closed while one does')
  assert.deepEqual(JSON.parse(storedRow(from.stateDir, LONG_CHAIN[9]!)?.body ?? 'null'), read, 'and the end of the chain, which reads, is as it was')
  assert.deepEqual(storedParent(from.stateDir, LONG_CHAIN[0]!), { runtime: FAKE_RUNTIME_ID, id: LONG_CHAIN[1]! }, 'the places within the chain, each of which reads, are written')
})

test('one conversation whose limits cannot be written does not stop the import: the rest are restored, nothing is placed under it, and it is said', async (t) => {
  const stateDir = tempDir('grant-backup-throws-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    // A disk that fills up as one conversation's limits are written.
    db.exec("CREATE TRIGGER grant_cannot_be_written BEFORE INSERT ON conversation_grants WHEN NEW.id = 'broken' BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END")
    // And another conversation's place cannot be written, though nothing is the matter with its limits.
    db.exec("CREATE TRIGGER place_cannot_be_written BEFORE INSERT ON conversation_parents WHEN NEW.id = 'unplaceable' BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END")
  } finally { db.close() }
  const heard = new Heard()
  const h = await start({ logger: heard }, stateDir)
  t.after(() => stop(h))
  const read = { grant: { ...NO_LIMITS, level: 'read' }, source: 'person' }
  const listed = [
    { runtime: FAKE_RUNTIME_ID, id: 'before', grant: read },
    { runtime: FAKE_RUNTIME_ID, id: 'broken', grant: read, parent: { runtime: FAKE_RUNTIME_ID, id: 'before' } },
    { runtime: FAKE_RUNTIME_ID, id: 'under-broken', parent: { runtime: FAKE_RUNTIME_ID, id: 'broken' } },
    { runtime: FAKE_RUNTIME_ID, id: 'unplaceable', parent: { runtime: FAKE_RUNTIME_ID, id: 'before' } },
    { runtime: FAKE_RUNTIME_ID, id: 'under-before', parent: { runtime: FAKE_RUNTIME_ID, id: 'before' } },
    { runtime: FAKE_RUNTIME_ID, id: 'after', grant: read },
  ]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  assert.equal(storedRow(stateDir, 'before')?.source, 'person')
  assert.equal(storedRow(stateDir, 'after')?.source, 'person', 'the one after it was restored too')
  assert.equal(storedRow(stateDir, 'broken'), null)
  assert.equal(storedParent(stateDir, 'broken'), null, 'a conversation whose own limits were not written is not placed under another')
  assert.equal(storedParent(stateDir, 'under-broken'), null, 'and nothing is placed under one that holds none')
  assert.deepEqual(storedParent(stateDir, 'under-before'), { runtime: FAKE_RUNTIME_ID, id: 'before' }, 'while one under a conversation that was written is placed as ever')
  assert.equal(storedParent(stateDir, 'unplaceable'), null, 'a place that cannot be written is not half written')
  assert.equal(storedRow(stateDir, 'unplaceable'), null, 'and leaves nothing of what its parent holds behind')
  assert.deepEqual(heard.warned.filter((one) => /limits from a backup/.test(one.message)).map((one) => one.message), Array(2).fill('limits from a backup could not be restored'), 'each is said')
  const said = heard.told.find((one) => one.message === 'backup restored')?.details as { limits?: unknown } | undefined
  assert.deepEqual(said?.limits, { rows: 3, edges: 1, failed: 2 }, 'what was restored and what was not is counted: three rows, one place, two conversations that failed')
})

test('a restore says each row it writes or narrows once, as restored, and says nothing of a row it leaves as it was', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-backup-audit-work-'))
  const old = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const wide = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: old.id, grant: { ...NO_LIMITS, level: 'read', write: [work] } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: wide.id, grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
  const said = (grant: CapabilityGrant) => ({ grant, source: 'person' })
  const at = { runtime: FAKE_RUNTIME_ID }
  const listed = [
    { ...at, id: String(old.id), grant: said({ ...NO_LIMITS, level: 'edit', write: [work] }) },
    { ...at, id: String(wide.id), grant: said({ ...NO_LIMITS, level: 'read' }) },
    { ...at, id: 'new', grant: said({ ...NO_LIMITS, level: 'edit' }), parent: { ...at, id: String(wide.id) } },
    { ...at, id: 'helper', parent: { ...at, id: String(wide.id) } },
    { ...at, id: 'none', grant: said(NO_LIMITS) },
  ]
  const before = (await h.host.call('audit/query', {})).filter((entry) => entry.kind === 'grant/set').length
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  const lines = (await h.host.call('audit/query', {})).filter((entry) => entry.kind === 'grant/set')
  const restored = lines.filter((entry) => entry.detail === 'restored').map((entry) => entry.sessionId).sort()
  assert.deepEqual(restored, [String(wide.id), 'helper', 'new'].sort(), 'one for each row it wrote or narrowed, and for the one it wrote twice, one')
  assert.equal(lines.length - before, 3, 'and nothing else was said')
  const folderOf = (id: string) => lines.find((entry) => entry.detail === 'restored' && entry.sessionId === id)?.cwd
  assert.equal(folderOf(String(wide.id)), work, 'a conversation the desk holds is said with the folder it works in')
  assert.equal(folderOf('helper'), undefined, 'one it does not hold has no folder to name')
})

// ------------------------------------------------------------------------------- a backup cannot place a conversation where it widens it

const bareSeat = { agent: 'writer', name: 'Writer', briefDigest: 'digest', standing: { kind: 'permission' as const, permission: 'read' as const }, seatLabel: 'Fake Runtime', passedOver: [], ceiling: null, ceilingNote: null }

/**
 * A Seat held to read, and a helper its agent reported that no conversation holds: the desk holds the helper to the Seat's ceiling
 * through its own memory of who named it, and nothing is stored for it, for the Seat or for any conversation above it.
 */
const seatedWithHelper = async (h: Harness, work: string, helper: string): Promise<void> => {
  const seat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  h.host.registry.seatAs(FAKE_RUNTIME_ID, seat.id, { ...bareSeat, ceiling: { level: 'read', hold: 'asked' } })
  reported(h, seat.id, helper)
  const view = await viewOf(h, sessionId(helper))
  assert.deepEqual([view.source, view.grant], ['parent', grantOfCeiling('read')])
}

test('a helper a Seat holds to its ceiling is not placed by a backup under a conversation that holds no limits, under itself, or at the head of a chain longer than any is read to', async (t) => {
  const cases: Array<readonly [string, (helper: string, free: string) => unknown[]]> = [
    ['a conversation that holds no limits', (helper, free) => [{ runtime: FAKE_RUNTIME_ID, id: helper, parent: { runtime: FAKE_RUNTIME_ID, id: free } }]],
    ['itself', (helper) => [{ runtime: FAKE_RUNTIME_ID, id: helper, parent: { runtime: FAKE_RUNTIME_ID, id: helper } }]],
    ['a chain longer than any is read to', (helper) => [{ runtime: FAKE_RUNTIME_ID, id: helper, parent: { runtime: FAKE_RUNTIME_ID, id: LONG_CHAIN[0] } }, ...chainOf(LONG_CHAIN)]],
  ]
  for (const [what, entries] of cases) {
    await t.test(what, async (u) => {
      const h = await start()
      u.after(() => stop(h))
      const work = await realpath(tempDir('grant-backup-seat-work-'))
      await seatedWithHelper(h, work, 'helper-seated')
      const free = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
      await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), entries('helper-seated', String(free.id))) })
      const view = await viewOf(h, sessionId('helper-seated'))
      assert.deepEqual([view.source, view.grant, view.pending], ['parent', grantOfCeiling('read'), false], 'it is held to its Seat still, not to none')
      assert.equal(storedParent(h.stateDir, 'helper-seated'), null, 'no place was written for it')
    })
  }
})

test('a helper a Seat holds to its ceiling is not placed by a backup under a conversation that holds wider limits than the Seat does', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-backup-seat-wider-work-'))
  await seatedWithHelper(h, work, 'helper-seated')
  const wider = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: wider.id, grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
  const listed = [{ runtime: FAKE_RUNTIME_ID, id: 'helper-seated', parent: { runtime: FAKE_RUNTIME_ID, id: String(wider.id) } }]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  const view = await viewOf(h, sessionId('helper-seated'))
  assert.deepEqual([view.source, view.grant], ['parent', grantOfCeiling('read')], 'a place under a conversation that allows more is not one that holds it to less')
  assert.equal(storedParent(h.stateDir, 'helper-seated'), null)
})

test('what a backup says of where a conversation is placed does not wait on what became of its transcript: the desk already holds a copy of one, and a Seat\'s helper is still not placed', async (t) => {
  const from = await start()
  t.after(() => stop(from))
  const fromWork = await realpath(tempDir('grant-backup-skipped-from-'))
  for (let count = 0; count < 3; count += 1) await spoken(from, fromWork)
  const exported = await from.host.call('backup/export', {})
  // Only the third conversation's transcript: its id is the one the Seat below will report as its helper.
  const base: BackupFile = { ...exported, transcripts: exported.transcripts.filter((entry) => entry.id === 'fake-session-3') }
  assert.equal(base.transcripts.length, 1)

  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-backup-skipped-work-'))
  // The desk's Seat reports 'fake-session-3' as its helper; no conversation of this desk has that id, but the desk comes to hold a transcript for it.
  await seatedWithHelper(h, work, 'fake-session-3')
  assert.equal((await h.host.call('backup/import', { backup: base })).transcripts.restored, 1)
  const free = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const placed = listing(base, [{ runtime: FAKE_RUNTIME_ID, id: 'fake-session-3', parent: { runtime: FAKE_RUNTIME_ID, id: String(free.id) } }])
  const report = await h.host.call('backup/import', { backup: placed })
  assert.deepEqual(report.transcripts, { restored: 0, skipped: 1 }, 'its transcript is skipped: the desk holds one as new')
  const view = await viewOf(h, sessionId('fake-session-3'))
  assert.deepEqual([view.source, view.grant, view.pending], ['parent', grantOfCeiling('read'), false], 'it is held to its Seat still, not to none')
  assert.equal(storedParent(h.stateDir, 'fake-session-3'), null)
})

test('a conversation the desk holds is not placed under another by a backup, and a conversation recorded under itself is read as it was', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-backup-held-work-'))
  const limited = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, grant: { ...NO_LIMITS, level: 'read' } })
  const held = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const read = { grant: { ...NO_LIMITS, level: 'read' }, source: 'person' }
  const listed = [
    { runtime: FAKE_RUNTIME_ID, id: String(held.id), parent: { runtime: FAKE_RUNTIME_ID, id: String(limited.id) } },
    { runtime: FAKE_RUNTIME_ID, id: 'alone', grant: read, parent: { runtime: FAKE_RUNTIME_ID, id: 'alone' } },
  ]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  assert.equal(storedParent(h.stateDir, String(held.id)), null, 'it is a conversation of its own, with a place nobody here gave it')
  assert.deepEqual((await viewOf(h, held.id)).grant, null)
  assert.equal(storedParent(h.stateDir, 'alone'), null)
  const alone = await viewOf(h, sessionId('alone'))
  assert.deepEqual([alone.grant, alone.pending], [{ ...NO_LIMITS, level: 'read' }, false], 'a conversation that would be its own parent is held to its own limits, not set aside as one that cannot be read')
})

test('a place a backup gives a helper that no conversation holds yet does not stand in the way of the one its parent gives it when it reports the helper', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-backup-preempt-work-'))
  const root = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const limits: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: [work] }
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: root.id, grant: limits })
  const free = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const under = (id: string, parent: string) => ({ runtime: FAKE_RUNTIME_ID, id, parent: { runtime: FAKE_RUNTIME_ID, id: parent } })
  const listed = [under('to-free', String(free.id)), under('to-itself', 'to-itself'), under('to-chain', 'link-1'), ...chainOf(LONG_CHAIN)]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  for (const id of ['to-free', 'to-itself', 'to-chain']) assert.equal(storedParent(h.stateDir, id), null, id)
  reported(h, root.id, 'to-free', 'to-itself', 'to-chain')
  for (const id of ['to-free', 'to-itself', 'to-chain']) {
    assert.deepEqual(storedParent(h.stateDir, id), { runtime: FAKE_RUNTIME_ID, id: String(root.id) }, `${id}: the place its parent gave it is the one it has`)
    const view = await viewOf(h, sessionId(id))
    assert.deepEqual([view.source, view.grant], ['parent', limits], id)
  }
})

// ------------------------------------------- a helper placed under one conversation is held to every conversation that reports it

/**
 * A helper's first place stands: a conversation that reports it later does not move it, as nothing ever has. But the place was
 * written first by something else (a restore, an earlier report), and a helper held to that alone would be held to wider limits
 * than the conversation that started it holds. So the one that reports it is held to as well: what it is held to is met into the
 * helper's own row, which can only narrow the helper.
 */
const limitedChat = async (h: Harness, work: string, grant: CapabilityGrant): Promise<Session> => {
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant })
  return chat
}

/** The lines the desk's audit log holds of one conversation's limits being set, as what each says of how, in the order they are sorted. */
const setLines = async (h: Harness, id: string): Promise<(string | undefined)[]> =>
  (await h.host.call('audit/query', {})).filter((entry) => entry.sessionId === id && entry.kind === 'grant/set').map((entry) => entry.detail).sort()

test('a helper a backup placed under a wide conversation is also held to the narrower Seat that reports it afterwards, and the place the file gave it stands', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-both-work-'))
  const wider: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [work] }
  const wide = await limitedChat(h, work, wider)
  const listed = [{ runtime: FAKE_RUNTIME_ID, id: 'helper-late', parent: { runtime: FAKE_RUNTIME_ID, id: String(wide.id) } }]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  const place = { runtime: FAKE_RUNTIME_ID, id: String(wide.id) }
  assert.deepEqual(storedParent(h.stateDir, 'helper-late'), place, 'the file placed it')
  assert.deepEqual((await viewOf(h, sessionId('helper-late'))).grant, wider, 'and until its Seat reports it, it is held to what it is placed under')
  // A Seat whose limits are narrower reports it as its own helper: only now does the desk hear who started it.
  const narrower: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: [work] }
  const seat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  h.host.registry.seatAs(FAKE_RUNTIME_ID, seat.id, { ...bareSeat, grant: narrower })
  reported(h, seat.id, 'helper-late')
  assert.deepEqual(storedParent(h.stateDir, 'helper-late'), place, 'the first place stands: it is not moved under the Seat')
  const view = await viewOf(h, sessionId('helper-late'))
  assert.deepEqual([view.grant, view.source, view.pending], [narrower, 'carried', false], 'it reads the Seat\'s limits, never those of the conversation the file placed it under alone')
  const row = storedRow(h.stateDir, 'helper-late')
  assert.deepEqual([JSON.parse(row?.body ?? 'null'), row?.source], [narrower, 'carried'], 'as a row of its own, carried and not set by a person')
  assert.deepEqual(await setLines(h, 'helper-late'), ['carried', 'restored'], 'the restore said the row it wrote, and the report says this one')
  reported(h, seat.id, 'helper-late')
  assert.deepEqual(await setLines(h, 'helper-late'), ['carried', 'restored'], 'a report said again changes nothing and says nothing')
  assert.deepEqual(storedRow(h.stateDir, 'helper-late'), row, 'the row is as it was, with the time it was written')
})

test('a helper a bare place holds, with no row of its own, is held to the narrower of two conversations that report it, whichever reported it first, and stays under the first', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-two-reporters-work-'))
  const wider: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [work] }
  const narrower: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: [work] }
  const [wide, narrow] = [await limitedChat(h, work, wider), await limitedChat(h, work, narrower)]
  const under = (chat: Session) => ({ runtime: FAKE_RUNTIME_ID, id: String(chat.id) })

  reported(h, wide.id, 'wide-first')
  assert.deepEqual(storedParent(h.stateDir, 'wide-first'), under(wide))
  assert.equal(storedRow(h.stateDir, 'wide-first'), null, 'reported by one conversation it is held to it through its place, and has no row of its own')
  assert.deepEqual((await viewOf(h, sessionId('wide-first'))).grant, wider)
  reported(h, narrow.id, 'wide-first')
  assert.deepEqual(storedParent(h.stateDir, 'wide-first'), under(wide), 'the first parent stands')
  const view = await viewOf(h, sessionId('wide-first'))
  assert.deepEqual([view.grant, view.source], [narrower, 'carried'], 'and the narrower conversation that reported it too holds it')
  // A third that holds more than the second does takes nothing the second took: what is written only narrows.
  const row = storedRow(h.stateDir, 'wide-first')
  reported(h, (await limitedChat(h, work, wider)).id, 'wide-first')
  assert.deepEqual((await viewOf(h, sessionId('wide-first'))).grant, narrower, 'a conversation that holds more does not widen it')
  assert.deepEqual(storedRow(h.stateDir, 'wide-first'), row, 'and leaves the row as it was, with the time it was written')

  reported(h, narrow.id, 'narrow-first')
  reported(h, wide.id, 'narrow-first')
  assert.deepEqual(storedParent(h.stateDir, 'narrow-first'), under(narrow), 'the first parent stands')
  assert.deepEqual((await viewOf(h, sessionId('narrow-first'))).grant, narrower, 'a wider one that reports it after takes nothing from it')
})

test('a helper reported again by the conversation it is already placed under gets no row of its own, and nothing is said', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-same-parent-work-'))
  const limits: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: [work] }
  const root = await limitedChat(h, work, limits)
  const rootRows = heldRows(h.stateDir)
  for (let report = 0; report < 3; report += 1) reported(h, root.id, 'helper-once')
  assert.deepEqual(storedParent(h.stateDir, 'helper-once'), { runtime: FAKE_RUNTIME_ID, id: String(root.id) })
  assert.equal(storedRow(h.stateDir, 'helper-once'), null, 'it is held to its parent through its place, and a row of its own would say the same twice')
  assert.deepEqual(heldRows(h.stateDir), { grants: rootRows.grants, parents: rootRows.parents + 1 }, 'one place, and no row')
  assert.deepEqual(await setLines(h, 'helper-once'), [])
  assert.deepEqual((await viewOf(h, sessionId('helper-once'))).grant, limits)
})

test('a helper placed under one conversation and reported by one that cannot be read to its top is held to the narrowest there is, and a helper nothing placed is left for its place to be written', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-pending-reporter-work-'))
  const wide = await limitedChat(h, work, { ...NO_LIMITS, level: 'edit', write: [work] })
  const listed = [{ runtime: FAKE_RUNTIME_ID, id: 'helper-placed', parent: { runtime: FAKE_RUNTIME_ID, id: String(wide.id) } }]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  // The desk holds no conversation of this id and nothing placed it, in a runtime where limits are stored: it cannot be read to its top.
  const ghost = sessionId('ghost-reporter')
  assert.equal((await viewOf(h, ghost)).pending, true)
  reported(h, ghost, 'helper-placed', 'helper-free')
  const placed = await viewOf(h, sessionId('helper-placed'))
  assert.deepEqual([placed.grant, placed.source, placed.pending], [UNREADABLE_GRANT, 'carried', false], 'what it cannot be read to hold is the narrowest there is, never none, as everything else reads it')
  assert.deepEqual(storedParent(h.stateDir, 'helper-placed'), { runtime: FAKE_RUNTIME_ID, id: String(wide.id) }, 'and its place stands')
  assert.deepEqual(await setLines(h, 'helper-placed'), ['carried', 'restored'])
  assert.equal(storedRow(h.stateDir, 'helper-free'), null, 'a helper that is under no place has nothing written for it, from a conversation that cannot be read')
  assert.equal(storedParent(h.stateDir, 'helper-free'), null)
  assert.deepEqual(await setLines(h, 'helper-free'), [])
})

test('a conversation whose stored limits narrow nothing writes no row into a helper it reports that is placed elsewhere, as nothing else writes one that limits nothing', async (t) => {
  const stateDir = tempDir('grant-open-reporter-desk-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    // A stored row that narrows nothing, as an older desk left it; and a helper placed under a conversation that holds a real one.
    const grant = db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)')
    grant.run(String(FAKE_RUNTIME_ID), 'open-1', JSON.stringify(NO_LIMITS), 'person', 0)
    grant.run(String(FAKE_RUNTIME_ID), 'elsewhere', JSON.stringify({ ...NO_LIMITS, level: 'edit' }), 'person', 0)
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'helper', String(FAKE_RUNTIME_ID), 'elsewhere')
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  const reporter = await viewOf(h, sessionId('open-1'))
  assert.deepEqual([reporter.grant, reporter.source], [NO_LIMITS, 'person'], 'the reporter does hold a row, and it limits nothing')
  reported(h, sessionId('open-1'), 'helper')
  assert.equal(storedRow(stateDir, 'helper'), null, 'nothing is written into the helper')
  assert.deepEqual(storedParent(stateDir, 'helper'), { runtime: FAKE_RUNTIME_ID, id: 'elsewhere' })
  assert.deepEqual(await setLines(h, 'helper'), [])
})

test('a Seat held only to the ceiling it was seated with writes no row into a helper that is placed elsewhere: what was never stored is not written down', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-ceiling-reporter-work-'))
  const wider: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [work] }
  const wide = await limitedChat(h, work, wider)
  const listed = [{ runtime: FAKE_RUNTIME_ID, id: 'helper-late', parent: { runtime: FAKE_RUNTIME_ID, id: String(wide.id) } }]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  const before = storedRow(h.stateDir, 'helper-late')
  const seat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  h.host.registry.seatAs(FAKE_RUNTIME_ID, seat.id, { ...bareSeat, ceiling: { level: 'read', hold: 'asked' } })
  reported(h, seat.id, 'helper-late')
  assert.deepEqual(storedRow(h.stateDir, 'helper-late'), before, 'the row is what the restore wrote, as it was')
  assert.deepEqual(storedParent(h.stateDir, 'helper-late'), { runtime: FAKE_RUNTIME_ID, id: String(wide.id) })
  assert.deepEqual(await setLines(h, 'helper-late'), ['restored'])
})

test('a conversation the desk holds that an agent names as its helper is not written a row, though it has a place of its own', async (t) => {
  const stateDir = tempDir('grant-named-held-desk-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    // A chat the desk will open as `fake-session-1`, recorded under a conversation that holds a real limit.
    db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'elsewhere', JSON.stringify({ ...NO_LIMITS, level: 'edit' }), 'person', 0)
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'fake-session-1', String(FAKE_RUNTIME_ID), 'elsewhere')
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-named-held-work-'))
  const held = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  assert.equal(held.id, 'fake-session-1')
  const narrow = await limitedChat(h, work, { ...NO_LIMITS, level: 'read', write: [work] })
  reported(h, narrow.id, String(held.id))
  assert.equal(storedRow(stateDir, String(held.id)), null, 'a conversation of its own is not held to the one that named it, in a row or in a place')
  assert.deepEqual(storedParent(stateDir, String(held.id)), { runtime: FAKE_RUNTIME_ID, id: 'elsewhere' })
  assert.deepEqual(await setLines(h, String(held.id)), [])
})

test('a helper placed under a conversation of another runtime that has the id of the one that reports it is held to the one that reports it too', async (t) => {
  const stateDir = tempDir('grant-other-runtime-desk-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    // A helper recorded under a conversation of another runtime whose id is the one the desk will give the chat below.
    db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run('second', 'fake-session-1', JSON.stringify({ ...NO_LIMITS, level: 'edit' }), 'person', 0)
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'helper', 'second', 'fake-session-1')
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-other-runtime-work-'))
  const narrower: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: [work] }
  const chat = await limitedChat(h, work, narrower)
  assert.equal(chat.id, 'fake-session-1')
  reported(h, chat.id, 'helper')
  assert.deepEqual(storedParent(stateDir, 'helper'), { runtime: 'second', id: 'fake-session-1' }, 'its first place stands: the conversation of the other runtime')
  const row = storedRow(stateDir, 'helper')
  assert.deepEqual([JSON.parse(row?.body ?? 'null'), row?.source], [narrower, 'carried'], 'the chat that reports it is not the one it is placed under, though the id is the same')
})

test('what the store lists of the limits it holds is every row and every edge, each conversation once, a row that cannot be read as the narrowest there is', (t) => {
  const db = openSessionDatabase(':memory:')
  t.after(() => db.close())
  const store = new ConversationSegments(db, () => {})
  const at = (id: string) => ({ runtime: runtimeId('fake'), sessionId: sessionId(id) })
  const read: CapabilityGrant = { ...NO_LIMITS, level: 'read' }
  store.setGrant(at('b'), read, 'person', 5)
  store.setGrant(at('a'), { ...NO_LIMITS, level: 'edit', write: ['/w'] }, 'carried', 6)
  store.noteParent(at('b'), at('a'))
  store.noteParent(at('c'), at('a'))
  db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run('fake', 'd', '{"v":2}', 'person', 7)
  store.setGrant({ runtime: runtimeId('other'), sessionId: sessionId('a') }, read, 'person', 8)
  assert.deepEqual(store.limits(), [
    { at: at('a'), grant: { grant: { ...NO_LIMITS, level: 'edit', write: ['/w'] }, source: 'carried', setAt: 6 }, parent: null },
    { at: at('b'), grant: { grant: read, source: 'person', setAt: 5 }, parent: at('a') },
    { at: at('c'), grant: null, parent: at('a') },
    { at: at('d'), grant: { grant: UNREADABLE_GRANT, source: 'person', setAt: 7 }, parent: null },
    { at: { runtime: runtimeId('other'), sessionId: sessionId('a') }, grant: { grant: read, source: 'person', setAt: 8 }, parent: null },
  ])
})

test('what a restore writes of the place of one conversation is written together: an edge that cannot be written leaves nothing behind, one the helper has is not written again, and what its parent holds is met into it', (t) => {
  const db = openSessionDatabase(':memory:')
  t.after(() => db.close())
  const store = new ConversationSegments(db, () => {})
  const here = { runtime: runtimeId('fake'), sessionId: sessionId('s1') }
  const above = { runtime: runtimeId('fake'), sessionId: sessionId('above') }
  const limits: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: ['/w'] }
  // The edge is written first, and what is met into the helper after it cannot be: the edge goes too.
  assert.throws(() => store.restoreEdge(here, above, { ...NO_LIMITS, level: 1n } as never, 1), /BigInt/)
  assert.equal(store.parentOf(here.runtime, here.sessionId), null, 'the edge that was written first is rolled back with the limit that failed')
  assert.equal(store.grant(here), null)
  assert.throws(() => store.restoreEdge(here, { runtime: {}, sessionId: sessionId('above') } as never, limits, 1), /cannot be bound/)
  assert.equal(store.grant(here), null, 'and an edge that cannot be written leaves no limit behind')
  assert.deepEqual(store.restoreEdge(here, above, limits, 1), { edge: true, row: true })
  assert.deepEqual(store.grant(here), { grant: limits, source: 'carried', setAt: 1 })
  assert.deepEqual(store.parentOf(here.runtime, here.sessionId), above)
  // The first parent stands, and what the one the file names holds is not taken from it.
  const other = { runtime: runtimeId('fake'), sessionId: sessionId('other') }
  assert.deepEqual(store.restoreEdge(here, other, { ...NO_LIMITS, level: 'read' }, 2), { edge: false, row: false })
  assert.deepEqual(store.parentOf(here.runtime, here.sessionId), above)
  assert.deepEqual(store.grant(here), { grant: limits, source: 'carried', setAt: 1 })
  // A parent that holds no limits writes the edge and no row.
  const bare = { runtime: runtimeId('fake'), sessionId: sessionId('bare') }
  assert.deepEqual(store.restoreEdge(bare, above, null, 3), { edge: true, row: false })
  assert.equal(store.grant(bare), null)
})

// ------------------------------------------------------------------------------ what a restore may and may not do (the carry-overs of its review)

/** The settings the desk last told its windows of a conversation. */
const settingsOf = (events: readonly AgentEvent[], id: unknown) =>
  events.filter((e): e is Extract<AgentEvent, { type: 'session/settings' }> => e.type === 'session/settings' && e.sessionId === id).at(-1)

test('a backup places a helper under a conversation that holds limits only through the conversation it is recorded under, as a report of the helper would, and writes into it what that conversation is held to', async (t) => {
  const stateDir = tempDir('grant-place-through-desk-')
  const work = await realpath(tempDir('grant-place-through-work-'))
  const read: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: [work] }
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'top', JSON.stringify(read), 'person', 0)
    // `mid` holds no row of its own: it is a helper the desk placed under `top` when `top` reported it.
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'mid', String(FAKE_RUNTIME_ID), 'top')
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  assert.equal(storedRow(stateDir, 'mid'), null)
  assert.deepEqual((await viewOf(h, sessionId('mid'))).grant, read, 'it is held to what lies above it')
  const listed = [{ runtime: FAKE_RUNTIME_ID, id: 'deep', parent: { runtime: FAKE_RUNTIME_ID, id: 'mid' } }]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  assert.deepEqual(storedParent(stateDir, 'deep'), { runtime: FAKE_RUNTIME_ID, id: 'mid' }, 'a report of it by `mid` would place it there')
  const own = storedRow(stateDir, 'deep')
  assert.deepEqual([own?.source, JSON.parse(own?.body ?? 'null')], ['carried', read], 'and it is held to what `mid` is held to, written into it')
  assert.equal(storedRow(stateDir, 'mid'), null, 'the conversation it is under is given no row it never had')
})

test('a backup places no helper under a conversation whose chain is cut short of its top, as a report of the helper would place none: it reads as closed, and nothing narrower is written', async (t) => {
  const stateDir = tempDir('grant-place-cut-desk-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    // A conversation that holds a limit and is recorded under one nobody holds and no row says anything of: what lies above is not known.
    db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'cut', JSON.stringify({ ...NO_LIMITS, level: 'read' }), 'person', 0)
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'cut', String(FAKE_RUNTIME_ID), 'ghost-above')
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  assert.equal((await viewOf(h, sessionId('cut'))).pending, true, 'the premise: it cannot be read to its top')
  const listed = [{ runtime: FAKE_RUNTIME_ID, id: 'helper', parent: { runtime: FAKE_RUNTIME_ID, id: 'cut' } }]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  assert.equal(storedParent(stateDir, 'helper'), null, 'no place was written')
  assert.equal(storedRow(stateDir, 'helper'), null, 'and no row: the narrowest limits are not stored for what a report would have left unwritten')
  const view = await viewOf(h, sessionId('helper'))
  assert.deepEqual([view.pending, view.grant], [false, null], 'it reads as every helper nobody placed does: as none, while nothing live holds a limit that could have started it')
  const work = await realpath(tempDir('grant-place-cut-live-'))
  const live = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: live.id, grant: { ...NO_LIMITS, level: 'read' } })
  const closed = await viewOf(h, sessionId('helper'))
  assert.deepEqual([closed.pending, closed.grant], [true, null], 'and closed while a conversation that is live holds one')
})

test('a backup places no helper under a Seat that is held only to the ceiling it was opened with: nothing is stored there for the helper to keep', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-place-seat-work-'))
  const seat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  h.host.registry.seatAs(FAKE_RUNTIME_ID, seat.id, { ...bareSeat, ceiling: { level: 'read', hold: 'asked' } })
  const held = await viewOf(h, seat.id)
  assert.deepEqual([held.source, held.grant], ['seat', grantOfCeiling('read')], 'the premise: it is held to a ceiling, and no row says so')
  const listed = [{ runtime: FAKE_RUNTIME_ID, id: 'under-seat', parent: { runtime: FAKE_RUNTIME_ID, id: String(seat.id) } }]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  assert.equal(storedParent(h.stateDir, 'under-seat'), null, 'a report of a helper by a Seat writes no place, and neither does a file')
  assert.equal(storedRow(h.stateDir, 'under-seat'), null)
})

test('a restore narrows a conversation the desk already holds as carried, and takes the source the file names only for one new to the desk', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-restore-source-work-'))
  const held = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const person = { grant: { ...NO_LIMITS, level: 'read' }, source: 'person' }
  const listed = [
    { runtime: FAKE_RUNTIME_ID, id: String(held.id), grant: person },
    { runtime: FAKE_RUNTIME_ID, id: 'new-to-the-desk', grant: person },
  ]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  assert.deepEqual(JSON.parse(storedRow(h.stateDir, String(held.id))?.body ?? 'null'), { ...NO_LIMITS, level: 'read' }, 'it is narrowed all the same')
  assert.equal(storedRow(h.stateDir, String(held.id))?.source, 'carried', 'who set it is taken from the file only for a conversation the desk has not seen')
  assert.equal(storedRow(h.stateDir, 'new-to-the-desk')?.source, 'person', 'a conversation the desk has not seen is as the file says')
})

test('a conversation the desk knows from its index alone is held as one it already has: a restore narrows it as carried, whatever source the file names', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-restore-index-work-'))
  const known = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const indexed = (id: string): boolean => {
    const db = new DatabaseSync(join(h.stateDir, 'sessions.sqlite'), { readOnly: true })
    try { return db.prepare('SELECT 1 AS found FROM sessions WHERE runtime=? AND id=?').get(String(FAKE_RUNTIME_ID), id) !== undefined } finally { db.close() }
  }
  assert.equal(indexed(String(known.id)), true, 'the premise: the desk indexed the conversation when it was made')
  // No longer open in this desk, but still one of the conversations it lists: what the person has, not what a file brings.
  h.host.registry.delete(FAKE_RUNTIME_ID, known.id)
  assert.equal(h.host.registry.get(FAKE_RUNTIME_ID, known.id), undefined)
  const person = { grant: { ...NO_LIMITS, level: 'read' }, source: 'person' }
  const listed = [{ runtime: FAKE_RUNTIME_ID, id: String(known.id), grant: person }, { runtime: FAKE_RUNTIME_ID, id: 'new-to-the-desk', grant: person }]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  assert.equal(storedRow(h.stateDir, String(known.id))?.source, 'carried', 'indexed is held, open or not')
  assert.equal(storedRow(h.stateDir, 'new-to-the-desk')?.source, 'person', 'and one the desk knows nowhere is as the file says')
})

test('a list of folders in a backup is read to the same bound everywhere: a list within it is restored as it was, one beyond it is the narrowest there is', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-restore-bound-work-'))
  const folders = await Promise.all(Array.from({ length: 65 }, async (_, index) => {
    const folder = join(work, `folder-${String(index).padStart(2, '0')}`)
    await mkdir(folder)
    return folder
  }))
  const said = (id: string, write: readonly string[]) => ({ runtime: FAKE_RUNTIME_ID, id, grant: { grant: { ...NO_LIMITS, level: 'edit', write }, source: 'person' } })
  const listed = [said('within-bound', folders.slice(0, 64)), said('beyond-bound', folders)]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  const within = JSON.parse(storedRow(h.stateDir, 'within-bound')?.body ?? 'null')
  assert.deepEqual([within.level, within.write.length], ['edit', 64], 'every folder of a list within the bound is kept')
  assert.deepEqual(JSON.parse(storedRow(h.stateDir, 'beyond-bound')?.body ?? 'null'), UNREADABLE_GRANT, 'a list beyond it cannot be read, and is held to the narrowest, never to none')
})

/** A backup carrying the preferences and the feature choices that a refused restore must not have applied, and these limits. */
const withSideEffects = (backup: BackupFile, limits: unknown): BackupFile =>
  ({ ...backup, preferences: { theme: 'dark' }, features: { version: 1, choices: { lead: false } }, limits }) as unknown as BackupFile

/** What a restore that is refused whole leaves: the desk exactly as it was, in every part a restore writes before it reads the limits. */
const untouchedBy = async (h: Harness): Promise<void> => {
  assert.deepEqual(heldRows(h.stateDir), { grants: 0, parents: 0 }, 'no row and no place')
  assert.equal((await h.host.call('app/state/get', {}))['theme'], undefined, 'no preference')
  assert.deepEqual((await h.host.call('backup/export', {})).features?.choices, {}, 'no feature choice')
}

test('limits in a backup that are more than any desk holds refuse the whole restore before anything is written, and what is within the cap is read as it was', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const base = await h.host.call('backup/export', {})
  const nothing = { grant: NO_LIMITS, source: 'person' }
  const entries = (count: number) => Array.from({ length: count }, (_, index) => ({ runtime: FAKE_RUNTIME_ID, id: `many-${index}`, grant: nothing }))
  await assert.rejects(h.host.call('backup/import', { backup: withSideEffects(base, entries(10_001)) }), /limits in that backup are too many to restore, so nothing was restored/)
  await untouchedBy(h)
  // At the cap it is read, and what it holds is restored with the rest of the backup.
  await h.host.call('backup/import', { backup: withSideEffects(base, entries(10_000)) })
  assert.equal((await h.host.call('app/state/get', {}))['theme'], 'dark', 'the same backup, within the cap, is restored')
})

test('limits in a backup that are too large in bytes, or that cannot be read as text, refuse the whole restore before anything is written', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const base = await h.host.call('backup/export', {})
  const big = [{ runtime: FAKE_RUNTIME_ID, id: 'big', grant: { grant: NO_LIMITS, source: 'person' }, note: 'x'.repeat(65 * 1024 * 1024) }]
  await assert.rejects(h.host.call('backup/import', { backup: withSideEffects(base, big) }), /limits in that backup are too large to restore, so nothing was restored/)
  await untouchedBy(h)
  const loop: Record<string, unknown> = { runtime: FAKE_RUNTIME_ID, id: 'loop' }
  loop['grant'] = loop
  await assert.rejects(h.host.call('backup/import', { backup: withSideEffects(base, [loop]) }), /limits in that backup cannot be read, so nothing was restored/)
  await untouchedBy(h)
})

test('a restore that narrows a conversation that is open holds the limits on the handle it has and tells every window, at once and again once the agent has taken them', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-restore-live-work-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const left = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  const handle = holds.sessions.get(String(chat.id)) as HoldSession
  const untouched = holds.sessions.get(String(left.id)) as HoldSession
  assert.deepEqual([handle.sandbox, untouched.sandbox], ['full', 'full'])
  // The agent takes a control only when it is let: the limits are asked of it, and stored, before it has answered.
  let release!: () => void
  const letGo = new Promise<void>((resolve) => { release = resolve })
  const take = handle.setOption.bind(handle)
  handle.setOption = async (option, value) => { await letGo; return take(option, value) }
  const said = (id: Session['id'], grant: CapabilityGrant) => ({ runtime: holds.info.id, id: String(id), grant: { grant, source: 'person' } })
  const listed = [said(chat.id, { ...NO_LIMITS, level: 'read' }), said(left.id, NO_LIMITS)]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  await until(() => settingsOf(client.events, chat.id)?.settings.grant?.source === 'carried', 5_000, 'every window told of the limits at once')
  assert.notEqual(settingsOf(client.events, chat.id)?.settings.grant?.dims.level?.hold, 'held', 'as asked of the agent, not as held by it')
  assert.equal(handle.sandbox, 'full', 'the agent has not taken them yet')
  release()
  await until(() => handle.sandbox === 'read-only', 5_000, 'the limits held on the handle')
  await until(() => settingsOf(client.events, chat.id)?.settings.grant?.dims.level?.hold === 'held', 5_000, 'every window told again what the agent holds')
  assert.equal(untouched.sandbox, 'full', 'a conversation the restore did not narrow is left as it is')
  assert.equal(settingsOf(client.events, left.id)?.settings.grant, undefined, 'and is told nothing')
})

test('a conversation that stores no limit is not asked where a helper it reports is placed, as nothing it could write depends on the answer; one that stores a limit is', async (t) => {
  const stateDir = tempDir('grant-report-free-desk-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    // A helper that has a place elsewhere already: the one case where a report of it asks the store anything of the helper.
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), 'helper-placed', String(FAKE_RUNTIME_ID), 'elsewhere')
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-report-free-work-'))
  const asked: string[] = []
  const parentOf = ConversationSegments.prototype.parentOf
  t.mock.method(ConversationSegments.prototype, 'parentOf', function (this: ConversationSegments, runtime: Parameters<typeof parentOf>[0], id: Parameters<typeof parentOf>[1]) {
    asked.push(String(id))
    return parentOf.call(this, runtime, id)
  })
  const free = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  reported(h, free.id, 'helper-placed')
  assert.deepEqual(asked.filter((id) => id === 'helper-placed'), [], 'nothing was asked of where the helper is')
  assert.equal(storedRow(stateDir, 'helper-placed'), null, 'and nothing was written')
  // A conversation that stores a limit is: its limit is written into a helper that has another place.
  const limited = await limitedChat(h, work, { ...NO_LIMITS, level: 'read', write: [work] })
  reported(h, limited.id, 'helper-placed')
  assert.deepEqual(asked.filter((id) => id === 'helper-placed'), ['helper-placed'], 'it is asked once')
  assert.equal(storedRow(stateDir, 'helper-placed')?.source, 'carried')
})
