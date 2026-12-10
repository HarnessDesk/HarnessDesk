// What a fork keeps of the limits its source was held to, and what a switch refuses while limits are set. The first five cases are the
// plan's own; the rest are the pins its carry-overs ask for, each a guard something else leans on.
import assert from 'node:assert/strict'
import { mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import { NO_LIMITS, runtimeId, sessionId, type CapabilityGrant, type Session, type UserContent } from '@harnessdesk/protocol'

import { openSessionDatabase } from '../src/session-database.js'
import { FAKE_RUNTIME_ID, FakeRuntime } from './fixtures/fake-runtime.js'
import { start, stop, until } from './fixtures/harness.js'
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

test('a backup carries no grant: rows are live state, like approvals', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-backup-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: { ...NO_LIMITS, write: [work] } })
  const backup = await h.host.call('backup/export', {})
  assert.equal(JSON.stringify(backup).includes('"approvers"'), false)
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
