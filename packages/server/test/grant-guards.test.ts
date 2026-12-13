// What a person can and cannot do to a conversation's grant, beyond the first cases in `grant-wire.test.ts`: which conversations
// refuse one, what clears one, who is told, and what a Seat's grant is read as. Each case is a guard something else leans on.
import assert from 'node:assert/strict'
import fsPromises, { mkdir, realpath, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { NO_LIMITS, grantOfCeiling, itemId, runtimeId, sessionId, type AgentEvent, type CapabilityGrant, type FlowRun, type GrantView, type SeatCeiling, type Session, type SessionId, type UserContent } from '@harnessdesk/protocol'

import { EvidenceStore } from '../src/evidence/store.js'
import { NO_WORK_FOLDER } from '../src/grants/settings.js'
import type { SeatedAs } from '../src/registry.js'
import { openSessionDatabase } from '../src/session-database.js'
import { FakeRuntime, FAKE_RUNTIME_ID } from './fixtures/fake-runtime.js'
import { Client, start, stop, until, type Harness } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const NONE: GrantView = { grant: null, source: 'none', editable: true, pending: false, dims: {} }
/** What a conversation the desk does not hold reads as: no limit, and nothing a person can change. */
const UNHELD: GrantView = { ...NONE, editable: false }
/** What a conversation opened in `folders`, with nothing stored for it, reads as. */
const noneIn = (...folders: string[]): GrantView => ({ ...NONE, folders })
/** What a conversation the desk holds but has no folder for reads as, with nothing stored for it: nothing a person can change, and why. */
const UNFOLDERED: GrantView = { ...NONE, editable: false, reason: NO_WORK_FOLDER }
const edit =(work: string): CapabilityGrant => ({ ...NO_LIMITS, level: 'edit', write: [work] })

test('a Seat keeps the limits it was opened with, so a person cannot set a grant on it, and a refusal changes nothing', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-seat-'))
  await h.host.call('workspace/open', { path: work })
  await mkdir(join(h.stateDir, 'agents', 'reviewer'), { recursive: true })
  await writeFile(join(h.stateDir, 'agents', 'reviewer', 'AGENT.md'), '---\nname: reviewer\nceiling: read\nprefer: [fake]\n---\nWork.\n', 'utf8')
  const seat = (await h.host.call('agent/seat', { id: 'reviewer', cwd: work })) as Session
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: seat.id }
  const before = await h.host.call('session/grant', at)
  assert.equal(before.source, 'seat')
  assert.equal(before.editable, false)
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: edit(work) }), /A seat keeps the limits it was opened with/)
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: null }), /A seat keeps the limits it was opened with/)
  assert.deepEqual(await h.host.call('session/grant', at), before)
})

test("a Flow's seat keeps the limits it was opened with too", async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-flow-'))
  await h.host.call('workspace/open', { path: work })
  const room = await h.host.teamPlane.createRoom(work, 'Grant room')
  const source = `
name: Grant check
roles:
  worker:
    kind: agent
    seat: fake
    permission: read
    outcomes: [done]
    order: Do the one thing.
seed:
  role: worker
  title: The one thing
`
  const run = (await h.host.call('flow/start', { room: room.id, source })) as FlowRun
  const [seat] = run.seats
  assert.ok(seat)
  const at = { runtime: runtimeId(seat.runtime), sessionId: sessionId(seat.sessionId) }
  assert.equal((await h.host.call('session/grant', at)).editable, false, 'a window is not offered what the host will turn away')
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: edit(work) }), /A seat keeps the limits it was opened with/)
  await h.host.call('flow/stop', { run: run.id })
})

test('a grant cannot be set on a conversation the desk does not hold', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  await assert.rejects(h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('nobody'), grant: edit('/w') }), /There is no such conversation on this desk/)
})

test('a grant that narrows nothing clears the one a chat had, and is audited as cleared', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-clear-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: edit(work) })).source, 'person')
  assert.deepEqual(await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS } }), noneIn(work))
  assert.deepEqual(await h.host.call('session/grant', at), noneIn(work))
  const audit = await h.host.call('audit/query', { root: work })
  assert.deepEqual(audit.filter((entry) => entry.kind === 'grant/cleared').map((entry) => entry.detail), ['person'])
  // Clearing what is not there writes nothing.
  await h.host.call('session/grant/set', { ...at, grant: null })
  assert.equal((await h.host.call('audit/query', { root: work })).filter((entry) => entry.kind === 'grant/cleared').length, 1)
})

test('a conversation the desk cannot place, on a runtime with a narrowed chat, reads as pending rather than none', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-pending-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const ghost = { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('ghost-1') }
  assert.deepEqual(await h.host.call('session/grant', ghost), UNHELD, 'nothing narrowed: no limit')
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: edit(work) })
  assert.deepEqual(await h.host.call('session/grant', ghost), { grant: null, source: 'none', editable: false, pending: true, dims: {} })
  assert.equal((await h.host.call('session/grant', { runtime: runtimeId('other'), sessionId: sessionId('ghost-1') })).pending, false, 'another runtime is not affected')
})

const ledgerSeat = (id: string, over: Record<string, unknown> = {}) => ({
  type: 'seat' as const,
  record: {
    id: `seat-${id}`, agent: null, briefDigest: null, seat: { runtime: 'fake' }, seatLabel: 'Fake Runtime', passedOver: [],
    standing: { kind: 'ceiling' as const, level: 'edit' as const }, ceiling: { level: 'edit' as const, hold: 'asked' as const },
    checkout: { cwd: '/work/repo', project: '/work/repo', branch: 'main', head: null },
    session: { runtime: 'fake', sessionId: id }, board: null, role: null, openedAt: 1, ...over,
  },
})
const deskWith = async (t: TestContext, seats: ReadonlyArray<ReturnType<typeof ledgerSeat>>) => {
  const stateDir = tempDir('grant-desk-')
  await new EvidenceStore(join(stateDir, 'evidence')).append('/work/repo', 'seats', [...seats])
  openSessionDatabase(join(stateDir, 'sessions.sqlite')).close()
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  return (id: string) => h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(id) })
}

test('a Seat that carries a grant is held to it whether or not its line names a ceiling', async (t) => {
  const narrowed: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: ['/w'] }
  const view = await deskWith(t, [ledgerSeat('no-ceiling', { grant: narrowed, ceiling: null })])
  assert.deepEqual(await view('no-ceiling'), { grant: narrowed, source: 'seat', editable: false, pending: false, dims: {} })
})

const settingsOf = (events: readonly AgentEvent[], id: unknown) =>
  events.filter((e): e is Extract<AgentEvent, { type: 'session/settings' }> => e.type === 'session/settings' && e.sessionId === id).at(-1)

test('every window is told the grant at once when a person sets or clears it, with no agent activity', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: edit(work) })
  await until(() => settingsOf(client.events, chat.id)?.settings.grant?.source === 'person', 5_000, 'the grant, told')
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: null })
  await until(() => settingsOf(client.events, chat.id)?.settings.grant === undefined, 5_000, 'the grant, withdrawn')
})

test('a conversation reopened shows the grant the host holds for it', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-reopen-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: edit(work) })
  await h.host.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  await h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  await until(() => settingsOf(client.events, chat.id) !== undefined, 5_000, 'a settings event on the reopen')
  assert.equal(settingsOf(client.events, chat.id)?.settings.grant?.source, 'person')
})


// ------------------------------------------------------------------------- a Seat with nothing to hold it to is no limit

const bareSeat = { agent: 'writer', name: 'Writer', briefDigest: 'digest', standing: { kind: 'permission' as const, permission: 'read' as const }, seatLabel: 'Fake Runtime', passedOver: [], ceiling: null, ceilingNote: null }

test('a conversation seated with neither a ceiling nor a grant is held to nothing, and is still no conversation a person gives a grant', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-bare-seat-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  h.host.registry.seatAs(FAKE_RUNTIME_ID, chat.id, bareSeat)
  assert.deepEqual(await h.host.call('session/grant', at), { grant: null, source: 'none', editable: false, pending: false, dims: {} })
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: edit(work) }), /A seat keeps the limits it was opened with/)
})

// ------------------------------------------------- a helper that is a conversation of its own is its own root, as it always was

const said = (text: string): UserContent[] => [{ type: 'text', text }]

test("a helper the desk holds as a conversation of its own is not held to its parent's Seat ceiling by the in-memory delegation", async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-own-root-'))
  const parent = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const helper = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: parent.id, input: said('Start a helper') })
  const turn = h.host.registry.get(FAKE_RUNTIME_ID, parent.id)?.session.turns.at(-1)
  assert.ok(turn)
  h.host.registry.seatAs(FAKE_RUNTIME_ID, parent.id, { ...bareSeat, ceiling: { level: 'read', hold: 'asked' } })
  h.runtime.emit({
    type: 'item/completed', sessionId: parent.id, turnId: turn.id,
    item: { id: itemId('spawn-own'), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: String(helper.id) }] },
  })
  const parentView = await h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: parent.id })
  assert.deepEqual(parentView, { grant: grantOfCeiling('read'), source: 'seat', editable: false, pending: false, dims: {} })
  assert.deepEqual(await h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: helper.id }), noneIn(work), 'its own root: nothing was stored, so nothing limits it')
})

// ------------------------------------------------------------- a retired segment of a switched conversation takes no grant

test('a retired segment of a switched conversation takes no grant, as it takes no other setting', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const second = new FakeRuntime({ id: runtimeId('second') })
  h.host.register(second)
  const work = await realpath(tempDir('grant-switched-'))
  const original = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const source = { runtime: FAKE_RUNTIME_ID, sessionId: original.id }
  await h.host.call('turn/send', { ...source, input: said('Keep the original request') })
  h.runtime.sessions.get(original.id)!.finish('I have read the source.')
  const line = await h.host.call('session/switchAgent', { ...source, targetRuntime: second.info.id, attemptId: 'grant-switch' })
  const active = line.segments[1]!
  assert.equal((await h.host.call('session/grant', source)).editable, false, 'a window is not offered what the host will turn away')
  assert.equal((await h.host.call('session/grant', active)).editable, true)
  await assert.rejects(h.host.call('session/settings', { ...source, patch: { model: 'fake-2' } }), /switched agents/)
  await assert.rejects(h.host.call('session/grant/set', { ...source, grant: edit(work) }), /switched agents/)
  assert.equal((await h.host.call('session/grant/set', { ...active, grant: edit(work) })).source, 'person', 'the active segment takes it')
})

test('a retired segment is read with the grant the host holds for it, as the active one is', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const second = new FakeRuntime({ id: runtimeId('second') })
  h.host.register(second)
  const work = await realpath(tempDir('grant-switched-read-'))
  const original = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const source = { runtime: FAKE_RUNTIME_ID, sessionId: original.id }
  const grant = edit(work)
  await h.host.call('turn/send', { ...source, input: said('Keep the original request') })
  h.runtime.sessions.get(original.id)!.finish('I have read the source.')
  await until(() => h.host.registry.get(FAKE_RUNTIME_ID, original.id)?.session.settings !== undefined, 5_000, 'the settings the registry holds')
  await h.host.call('session/switchAgent', { ...source, targetRuntime: second.info.id, attemptId: 'grant-switch-read' })
  // A chat with limits is no longer switched (grant-carry.test.ts), so the host never leaves a retired segment a row of its own; one it
  // was left by a desk that did, is put there, and no hold was ever run for it.
  const db = openSessionDatabase(join(h.stateDir, 'sessions.sqlite'))
  try { db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(String(FAKE_RUNTIME_ID), String(original.id), JSON.stringify(grant), 'person', 0) } finally { db.close() }
  const read = await h.host.call('session/read', source)
  assert.deepEqual(read.settings?.grant, { grant, source: 'person', editable: false, pending: false, dims: {} }, 'what the host holds for it, and no longer one a person can change')
})

// ----------------------------------------------------- a Seat that carries a grant is held to it, as to its ceiling

test('a conversation seated with a grant is held to it, and a person cannot change it', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-seat-carries-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const carried: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [work] }
  h.host.registry.seatAs(FAKE_RUNTIME_ID, chat.id, { ...bareSeat, ceiling: { level: 'edit', hold: 'held' }, grant: carried })
  assert.deepEqual(await h.host.call('session/grant', at), { grant: carried, source: 'seat', editable: false, pending: false, dims: {} })
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: null }), /A seat keeps the limits it was opened with/)
})

// ------------------------------------------- a Seat's `held` is the proof of the level it was read back at, and of no other

/**
 * The ceiling the gate is told of a conversation, `hold` and all. The gate keeps its door to the host to itself, and nothing
 * else in the product reads `hold` yet, so this is the one place it shows.
 */
const gateTold = (h: Harness, id: string): SeatCeiling | null =>
  (h.host.ceilingGate as unknown as { readonly port: { ceilingOf(runtime: string, sessionId: string): SeatCeiling | null } }).port.ceilingOf(FAKE_RUNTIME_ID, id)

/** The agent reports a conversation the desk was not holding, as one it started itself is reported: the desk holds it from then on. */
const announced = async (h: Harness, id: string, cwd: string): Promise<void> => {
  h.runtime.emit({
    type: 'session/started',
    session: { id: sessionId(id), runtime: FAKE_RUNTIME_ID, title: null, cwd, status: { type: 'idle' }, createdAt: 0, updatedAt: 0, settings: { cwd, model: 'fake-1' }, options: [], turns: [], itemsLoaded: true },
  })
  await until(() => h.host.registry.get(FAKE_RUNTIME_ID, sessionId(id)) !== undefined, 5_000, 'the desk to hold the conversation the agent announced')
}

/** A conversation reports that it started helpers, each named by the id its agent gave it, as a runtime reports a sub-agent. */
const spawned = async (h: Harness, parent: SessionId, ...members: string[]): Promise<void> => {
  if (!h.host.registry.get(FAKE_RUNTIME_ID, parent)?.session.turns.at(-1)) await h.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: parent, input: said('Start helpers') })
  const turn = h.host.registry.get(FAKE_RUNTIME_ID, parent)?.session.turns.at(-1)
  assert.ok(turn)
  h.runtime.emit({
    type: 'item/completed', sessionId: parent, turnId: turn.id,
    item: { id: itemId(`spawn-${members.join('-')}`), type: 'subagent', action: 'spawn', status: 'completed', members: members.map((member) => ({ sessionId: member })) },
  })
}

test('a Seat is held at the level its ceiling was read back at and at no other: a grant that lowers it leaves the lower level asked, not held', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-'))
  const seated = async (over: Partial<SeatedAs>): Promise<string> => {
    const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
    h.host.registry.seatAs(FAKE_RUNTIME_ID, chat.id, { ...bareSeat, ceiling: { level: 'edit', hold: 'held' }, ...over })
    return String(chat.id)
  }
  assert.deepEqual(gateTold(h, await seated({})), { level: 'edit', hold: 'held' }, 'the level the runtime proved, and nothing lowered it')
  assert.deepEqual(gateTold(h, await seated({ grant: edit(work) })), { level: 'edit', hold: 'held' }, 'a grant that says the same level')
  assert.deepEqual(gateTold(h, await seated({ grant: { ...NO_LIMITS, level: 'read', write: [] } })), { level: 'read', hold: 'asked' }, 'a grant that lowers it: nothing proved read')
  assert.deepEqual(gateTold(h, await seated({ ceiling: { level: 'edit', hold: 'asked' }, grant: edit(work) })), { level: 'edit', hold: 'asked' }, 'a ceiling that was only asked of the agent stays asked')
})

test('a Seat held at one level, under a conversation whose stored grant lowers it, is asked at the lower level, and held where that grant does not lower it', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-above-'))
  const above = async (level: 'read' | 'edit', helper: string) => {
    const parent = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
    await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: parent.id, grant: { ...NO_LIMITS, level, write: [work] } })
    // The parent starts a helper no conversation holds, which writes the edge; its agent reports the helper as a conversation of its own later, and the desk seats it.
    await spawned(h, parent.id, helper)
    await announced(h, helper, work)
    h.host.registry.seatAs(FAKE_RUNTIME_ID, sessionId(helper), { ...bareSeat, ceiling: { level: 'edit', hold: 'held' } })
  }
  await above('read', 'helper-under-read')
  await above('edit', 'helper-under-edit')
  assert.equal((await h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('helper-under-read') })).source, 'seat', 'it is still the Seat that is read')
  assert.deepEqual(gateTold(h, 'helper-under-read'), { level: 'read', hold: 'asked' })
  assert.deepEqual(gateTold(h, 'helper-under-edit'), { level: 'edit', hold: 'held' })
})

// -------------------------------------------- an agent cannot name a conversation of its own into the place of its helper

test('an agent that names a chat the desk holds as its helper does not place that chat under its grant, and a helper no chat holds stays under it', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-name-'))
  const parent = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const other = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: parent.id, grant: edit(work) })
  await spawned(h, parent.id, String(other.id), 'helper-new')
  assert.deepEqual(await h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: other.id }), noneIn(work), 'a conversation of its own is not a helper of the one that named it')
  const helper = await h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('helper-new') })
  assert.equal(helper.source, 'parent')
  assert.deepEqual(helper.grant, edit(work))
})

test("a helper no chat held when its Seat reported it, and the desk holds since, is not held to that Seat's ceiling: nothing stored sat above it, so no place was written down", async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-own-root-late-'))
  const parent = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  h.host.registry.seatAs(FAKE_RUNTIME_ID, parent.id, { ...bareSeat, ceiling: { level: 'read', hold: 'asked' } })
  await spawned(h, parent.id, 'helper-late')
  // Nothing stored sits above it, so the edge the in-memory delegation holds for it is not written down; the agent then announces it as a conversation of its own.
  await announced(h, 'helper-late', work)
  assert.deepEqual(await h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('helper-late') }), UNFOLDERED, 'its own root once the desk holds it, as it always was: though the desk has no folder for it')
})

// ----------------------------------------------- a conversation that stops being one a person may change takes no grant

test('a grant is not stored for a conversation that became a Seat while the host was reading the disk for its folders', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-race-'))
  const sub = join(work, 'sub')
  await mkdir(sub)
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  // The disk answers late for the one folder the grant names, which only the check of the grant's own folders reads: by then the host has already agreed to take a grant for the chat.
  let reached = false
  let release = () => {}
  const answer = new Promise<void>((resolve) => { release = resolve })
  const real = fsPromises.realpath
  const hook = t.mock.method(fsPromises, 'realpath', async (...args: Parameters<typeof real>) => {
    if (!reached && String(args[0]) === sub) { reached = true; await answer }
    return real(...args)
  })
  syncBuiltinESMExports()
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports() })
  const setting = h.host.call('session/grant/set', { ...at, grant: edit(sub) })
  setting.catch(() => {})
  await until(() => reached, 5_000, 'the host to be reading the disk for the grant\'s folder')
  h.host.registry.seatAs(FAKE_RUNTIME_ID, chat.id, { ...bareSeat, ceiling: { level: 'read', hold: 'asked' } })
  release()
  await assert.rejects(setting, /A seat keeps the limits it was opened with/)
  assert.equal((await h.host.call('audit/query', { root: work })).some((entry) => entry.kind === 'grant/set'), false, 'and nothing is recorded as set')
})
