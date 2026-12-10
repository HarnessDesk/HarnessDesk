// What a fork keeps of the limits its source was held to, what a switch refuses while limits are set, and what a backup brings back of
// them. The first four cases are the plan's own (its fifth, a backup carrying no limit, was replaced by the restore cases at the end
// when the owner ruled that a restore carries them); the rest are the pins its carry-overs ask for, each a guard something else leans on.
import assert from 'node:assert/strict'
import { mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import { NO_LIMITS, UNREADABLE_GRANT, runtimeId, sessionId, type BackupFile, type CapabilityGrant, type Session, type UserContent } from '@harnessdesk/protocol'

import { ConversationSegments } from '../src/conversation-segments.js'
import { openSessionDatabase } from '../src/session-database.js'
import { FAKE_RUNTIME_ID, FakeRuntime } from './fixtures/fake-runtime.js'
import { start, stop, until, type Harness } from './fixtures/harness.js'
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
  assert.deepEqual(await viewOf(h, fork.id), { grant: null, source: 'none', editable: true, pending: false, dims: {} })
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
  assert.deepEqual(await viewOf(h, fork.id), { grant: null, source: 'none', editable: true, pending: false, dims: {} })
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

/** A chat that has said something, so that the desk keeps its transcript and a backup carries it. */
const spoken = async (h: Harness, work: string): Promise<Session> => {
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, input: typed('Describe the layout') })
  h.runtime.sessions.get(String(chat.id))!.finish('It is small.')
  await until(() => h.host.registry.get(h.runtime.info.id, chat.id)?.session.turns.at(-1)?.status === 'completed', 5_000, 'the turn to complete')
  return chat
}

/** A backup with what it says of the chats named changed, as a hand-edited or damaged file would say it. */
const saying = (backup: BackupFile, changes: Readonly<Record<string, Record<string, unknown>>>): BackupFile =>
  ({ ...backup, transcripts: backup.transcripts.map((entry) => (changes[entry.id] ? { ...entry, ...changes[entry.id] } : entry)) }) as BackupFile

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
  const entry = (id: Session['id']) => backup.transcripts.find((one) => one.id === String(id))
  assert.deepEqual(entry(parent.id)?.grant, { grant: above, source: 'person' })
  assert.deepEqual(entry(helper.id)?.parent, { runtime: FAKE_RUNTIME_ID, id: 'fake-session-1' })
  assert.deepEqual(Object.keys(entry(free.id) ?? {}).sort(), ['data', 'id', 'runtime'], 'a conversation held to nothing and recorded under none brings neither')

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
  // Since the backup each was narrowed: the first in every way, the second in its level alone.
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: inner.id, grant: { ...NO_LIMITS, level: 'read', write: [] } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: mixed.id, grant: { ...NO_LIMITS, level: 'read' } })
  const before = storedRow(stateDir, 'fake-session-1')
  assert.equal(before?.source, 'person')
  // The file says the helper was under the second chat; it is under the first, and the first parent stands.
  const report = await h.host.call('backup/import', { backup: saying(backup, { 'fake-session-3': { parent: { runtime: FAKE_RUNTIME_ID, id: 'fake-session-2' } } }) })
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
  const damaged = saying(backup, Object.fromEntries(chats.map((chat, index) => [String(chat.id), { grant: unread[index]![1] }])))
  const to = await start()
  t.after(() => stop(to))
  assert.equal((await to.host.call('backup/import', { backup: damaged })).transcripts.restored, unread.length)
  for (const [index, [what]] of unread.entries()) {
    const chat = chats[index]!
    assert.deepEqual((await viewOf(to, chat.id)).grant, UNREADABLE_GRANT, what)
    assert.deepEqual(JSON.parse(storedRow(to.stateDir, String(chat.id))?.body ?? 'null'), UNREADABLE_GRANT, what)
  }
})

test('a restore writes no limit for a conversation it did not restore and none that limits nothing, reads no edge it cannot, and takes a source it does not know as carried', async (t) => {
  const from = await start()
  t.after(() => stop(from))
  const work = await realpath(tempDir('grant-backup-skip-work-'))
  const refused = await spoken(from, work)
  const open = await spoken(from, work)
  const odd = await spoken(from, work)
  const odder = await spoken(from, work)
  const oddest = await spoken(from, work)
  const seated = await spoken(from, work)
  const backup = await from.host.call('backup/export', {})
  const read: CapabilityGrant = { ...NO_LIMITS, level: 'read' }
  const changed = saying(backup, {
    // Not a transcript, so not a conversation the desk has: it has no limits to hold, and no place under another.
    [String(refused.id)]: { data: {}, grant: { grant: read, source: 'person' }, parent: { runtime: FAKE_RUNTIME_ID, id: 'fake-session-1' } },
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
  assert.deepEqual(report.transcripts, { restored: 5, skipped: 1 })
  assert.equal(storedRow(to.stateDir, String(refused.id)), null)
  assert.equal(storedParent(to.stateDir, String(refused.id)), null)
  assert.equal(storedRow(to.stateDir, String(open.id)), null, 'a limit that limits nothing is not written')
  for (const chat of [odd, odder, oddest]) assert.equal(storedParent(to.stateDir, String(chat.id)), null, 'an edge that is not two strings is not an edge')
  const view = await viewOf(to, seated.id)
  assert.deepEqual([view.source, view.grant], ['carried', { ...NO_LIMITS, level: 'edit' }])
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
  const changed = saying(backup, {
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

test('what a restore writes for one conversation is written together: an edge that cannot be written leaves no limit behind, and the two written one after the other keep both', (t) => {
  const db = openSessionDatabase(':memory:')
  t.after(() => db.close())
  const store = new ConversationSegments(db, () => {})
  const here = { runtime: runtimeId('fake'), sessionId: sessionId('s1') }
  const above = { runtime: runtimeId('fake'), sessionId: sessionId('above') }
  const limits: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: ['/w'] }
  assert.throws(() => store.restoreLimits(here, { grant: { grant: limits, source: 'person' }, parent: { runtime: {}, sessionId: sessionId('above') } as never }, 1), /cannot be bound/)
  assert.equal(store.grant(here), null, 'the limit that was written first is rolled back with the edge that failed')
  store.restoreLimits(here, { grant: { grant: limits, source: 'person' }, parent: above }, 1)
  assert.deepEqual(store.grant(here), { grant: limits, source: 'person', setAt: 1 })
  assert.deepEqual(store.parentOf(here.runtime, here.sessionId), above)
  store.restoreLimits(here, { grant: null, parent: { runtime: runtimeId('fake'), sessionId: sessionId('elsewhere') } }, 2)
  assert.deepEqual(store.parentOf(here.runtime, here.sessionId), above, 'the first parent stands')
})
