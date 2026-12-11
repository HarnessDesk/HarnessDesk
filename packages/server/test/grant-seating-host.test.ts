import assert from 'node:assert/strict'
import { mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { NO_LIMITS, UNREADABLE_GRANT, sessionId, type AgentEvent, type CapabilityGrant, type GrantControl, type RuntimeInfo, type SeatCeiling, type SeatRecord, type Session, type SessionSettings, type WriteRootsReadback } from '@harnessdesk/protocol'

import { EvidenceStore } from '../src/evidence/store.js'
import { Host, StateStore, type HostOptions } from '../src/index.js'
import { openSessionDatabase } from '../src/session-database.js'
import { FAKE_RUNTIME_ID, FakeRuntime } from './fixtures/fake-runtime.js'
import { silent, start, stop, until } from './fixtures/harness.js'
import { HoldFake, HoldSession } from './fixtures/hold-runtime.js'
import { tempDir } from './scratch.js'

/*
 * A Seat's limits on a real desk: what a conversation that is adopted keeps of them, and what a person's own limits stored before
 * (or beside) a Seat's can and cannot do. The Seat's own seating is `grant-seating.test.ts`, the ledger it is kept on is read by the
 * gate in `grant-gate-host.test.ts`, and a reseat that carries limits has no producer yet in phase A, so what the desk does with a
 * Seat that already carries them is set up here directly: a line on the ledger, or a registry Seat, as `grant-carry.test.ts` does.
 */

/** A Seat as the desk's ledger keeps it, with the limits it was opened with. */
const ledgerSeat = (id: string, over: Record<string, unknown> = {}) => ({
  type: 'seat' as const,
  record: {
    id: `seat-${id}`, agent: null, briefDigest: null, seat: { runtime: String(FAKE_RUNTIME_ID) }, seatLabel: 'Fake Runtime', passedOver: [],
    standing: { kind: 'ceiling' as const, level: 'edit' as const }, ceiling: { level: 'edit' as const, hold: 'asked' as const },
    checkout: { cwd: '/work/repo', project: '/work/repo', branch: 'main', head: null },
    session: { runtime: String(FAKE_RUNTIME_ID), sessionId: id }, board: null, role: null, openedAt: 1, ...over,
  },
})

/** A desk whose ledger already holds `seats` before it opens, with one folder it works in. */
const desk = async (t: TestContext, seats: ReadonlyArray<ReturnType<typeof ledgerSeat>> = [], options: Partial<HostOptions> = {}) => {
  const stateDir = await realpath(tempDir('grant-seating-host-state-'))
  const work = await realpath(tempDir('grant-seating-host-work-'))
  if (seats.length > 0) await new EvidenceStore(join(stateDir, 'evidence')).append('/work/repo', 'seats', [...seats])
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), builtinAgents: tempDir('grant-seating-host-builtins-'), catalogRefreshMs: 0, ...options })
  const runtime = new FakeRuntime()
  host.register(runtime)
  t.after(async () => { await host.dispose() })
  await host.start()
  await host.call('workspace/open', { path: work })
  const chat = async (): Promise<Session> => (await host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })) as Session
  const view = (session: Session) => host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: session.id })
  return { host, runtime, stateDir, work, chat, view }
}

/** The conversation a ledger Seat line is kept for, adopted by a Goal: the Seat line the adoption writes, and what the desk reads of the conversation before and after. */
const adopt = async (d: Awaited<ReturnType<typeof desk>>) => {
  const chat = await d.chat()
  assert.equal(String(chat.id), 'fake-session-1', 'the premise: the conversation is the one the ledger holds a Seat line for')
  const before = await d.view(chat)
  const goal = await d.host.call('goal/create', { root: d.work, sentence: 'Adopt it', checkout: 'shared' })
  const card = await d.host.call('team/add', { room: goal.goal.id, title: 'Take over' }) as { id: number }
  const adopted = await d.host.call('goal/assign', { goal: goal.goal.id, card: card.id, session: { runtime: FAKE_RUNTIME_ID, sessionId: chat.id } }) as SeatRecord
  return { adopted, before, after: await d.view(chat) }
}

test('a conversation adopted by a Goal keeps the limits its last Seat carried: the new line says them, so the adoption does not free it', async (t) => {
  const work = await realpath(tempDir('grant-seating-host-folder-'))
  const limits: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: [work] }
  const { adopted, before, after } = await adopt(await desk(t, [ledgerSeat('fake-session-1', { grant: limits })]))
  const held = { grant: limits, source: 'seat', editable: false, pending: false, dims: {} }
  assert.deepEqual(before, held, 'the premise: it is held to what its Seat carried')
  assert.deepEqual(adopted.grant, limits, 'the line the adoption writes carries them')
  assert.deepEqual(after, held, 'and the conversation is held to them still')
})

test('limits a Seat carried that cannot be read are carried on by an adoption as they were written: the narrowest there are, not none', async (t) => {
  const { adopted, before, after } = await adopt(await desk(t, [ledgerSeat('fake-session-1', { grant: null })]))
  const narrowest = { grant: UNREADABLE_GRANT, source: 'seat', editable: false, pending: false, dims: {} }
  assert.deepEqual(before, narrowest, 'the premise: a line whose limits cannot be read holds its conversation to the narrowest')
  assert.equal(adopted.grant, null, 'the adoption does not drop what it could not read')
  assert.deepEqual(after, narrowest, 'and the conversation is not freed by it')
})

test('a conversation whose last Seat carried no limits is adopted with none: nothing is written that was not there', async (t) => {
  const { adopted, after } = await adopt(await desk(t, [ledgerSeat('fake-session-1')]))
  assert.equal('grant' in adopted, false)
  assert.equal(after.grant, null)
})

// ------------------------------------------------------------------------- what a person's limits were held for is no Seat's proof

const CONTROL: GrantControl = {
  settings: [{ option: 'sandbox', value: 'workspace' }],
  how: 'Workspace sandbox',
  includesCwd: true,
  folderOff: 'Turning this off removes this folder for this agent.',
}
const bareSeat = { agent: 'writer', name: 'Writer', briefDigest: 'digest', standing: { kind: 'permission' as const, permission: 'read' as const }, seatLabel: 'Hold Fake', passedOver: [], ceiling: null, ceilingNote: null }

/** A desk on a runtime that holds a level and a write list, and reads the folders back as the handle says they are. */
const holding = async (t: TestContext) => {
  const holds = new HoldFake()
  ;(holds as { info: RuntimeInfo }).info = { ...holds.info, grantControls: { write: CONTROL } }
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-seating-claim-'))
  const reading = (handle: (typeof holds.held)[number], over: Partial<WriteRootsReadback> = {}) =>
    Object.assign(handle, { writeRoots: async (): Promise<WriteRootsReadback> => ({ roots: [work], temporary: true, helpers: 'none', why: null, ...over }) })
  const index = (write: (db: ReturnType<typeof openSessionDatabase>) => void): void => {
    const db = openSessionDatabase(join(h.stateDir, 'sessions.sqlite'))
    try { write(db) } finally { db.close() }
  }
  const ceilingOf = (id: string): SeatCeiling | null =>
    (h.host.ceilingGate as unknown as { readonly port: { ceilingOf(runtime: string, sessionId: string): SeatCeiling | null } }).port.ceilingOf(String(holds.info.id), id)
  return { h, holds, work, reading, index, ceilingOf }
}

test('limits a person stored and held for a conversation are not what a Seat of that conversation is said to have held: it reports no claim for its own', async (t) => {
  const d = await holding(t)
  const chat = await d.h.host.call('session/create', { runtime: d.holds.info.id, options: { cwd: d.work } })
  const at = { runtime: d.holds.info.id, sessionId: chat.id }
  d.reading(d.holds.held[0]!)
  const limits: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [d.work] }
  const stored = await d.h.host.call('session/grant/set', { ...at, grant: limits })
  assert.deepEqual(Object.keys(stored.dims).sort(), ['level', 'write'], 'the premise: both of what the person set are held, and said to be')
  // It is seated afterwards, with a list that is wider than the person's: met with it, it is the person's list, which the hold was run for.
  const elsewhere = await realpath(tempDir('grant-seating-claim-elsewhere-'))
  d.h.host.registry.seatAs(d.holds.info.id, chat.id, { ...bareSeat, ceiling: { level: 'edit', hold: 'asked' }, grant: { ...NO_LIMITS, level: 'edit', write: [d.work, elsewhere] } })
  const view = await d.h.host.call('session/grant', at)
  assert.deepEqual(view, { grant: limits, source: 'seat', editable: false, pending: false, dims: {} },
    'it is held to what the person stored, as a Seat is, and nothing the person\'s hold proved is claimed for it')
  // Its agent tells it again, as one does: what every window is then told of its settings is how the host holds it, never the record of the limits it carries.
  const told: AgentEvent[] = []
  d.h.host.addBroadcaster((message) => { if (message.method === 'event') told.push(message.params.event) })
  d.holds.emit({ type: 'session/settings', sessionId: chat.id, settings: { cwd: d.work, model: 'fake-1' } })
  const settingsOf = () => told.flatMap((event) => (event.type === 'session/settings' && String(event.sessionId) === String(chat.id) ? [event.settings] : []))
  await until(() => settingsOf().length > 0, 5_000, 'the settings every window is told')
  assert.deepEqual(settingsOf().at(-1)?.grant, view)
})

test('a hold made for a conversation\'s own row is claimed for that row and for nothing it comes to be held by instead', async (t) => {
  const d = await holding(t)
  const above = await d.h.host.call('session/create', { runtime: d.holds.info.id, options: { cwd: d.work } })
  const below = await d.h.host.call('session/create', { runtime: d.holds.info.id, options: { cwd: d.work } })
  const at = { runtime: d.holds.info.id, sessionId: below.id }
  const read: CapabilityGrant = { ...NO_LIMITS, level: 'read' }
  await d.h.host.call('session/grant/set', { runtime: d.holds.info.id, sessionId: above.id, grant: read })
  const own = await d.h.host.call('session/grant/set', { ...at, grant: read })
  assert.deepEqual(own.dims.level?.hold, 'held', 'the premise: its own row is held on its handle')
  assert.deepEqual(d.ceilingOf(String(below.id)), { level: 'read', hold: 'held' }, 'and the gate is told so')
  // Its row goes, as a restored backup can take it away, and it is recorded under the other: it is held by what that one stores, which nothing was held for on its handle.
  d.index((db) => {
    db.prepare('DELETE FROM conversation_grants WHERE runtime=? AND id=?').run(String(d.holds.info.id), String(below.id))
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(d.holds.info.id), String(below.id), String(d.holds.info.id), String(above.id))
  })
  const held = await d.h.host.call('session/grant', at)
  assert.deepEqual([held.source, held.grant], ['parent', read], 'the premise: it is held by the conversation above it now')
  assert.deepEqual(held.dims, {}, 'no hold is claimed for it')
  assert.deepEqual(d.ceilingOf(String(below.id)), { level: 'read', hold: 'asked' }, 'and the gate is told its level is only asked')
})

test('limits a person stored for a conversation before it was seated still narrow it as a Seat, and no wire lifts them', async (t) => {
  const d = await holding(t)
  const chat = await d.h.host.call('session/create', { runtime: d.holds.info.id, options: { cwd: d.work } })
  const at = { runtime: d.holds.info.id, sessionId: chat.id }
  const stored: CapabilityGrant = { ...NO_LIMITS, level: 'read' }
  await d.h.host.call('session/grant/set', { ...at, grant: stored })
  const carried: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [d.work] }
  d.h.host.registry.seatAs(d.holds.info.id, chat.id, { ...bareSeat, ceiling: { level: 'edit', hold: 'asked' }, grant: carried })
  const narrowed = { grant: { ...carried, level: 'read' }, source: 'seat', editable: false, pending: false, dims: {} }
  assert.deepEqual(await d.h.host.call('session/grant', at), narrowed, 'it is held to the narrower of what it was seated with and what the person stored')
  for (const grant of [null, NO_LIMITS, { ...NO_LIMITS, level: 'edit' as const }]) {
    await assert.rejects(d.h.host.call('session/grant/set', { ...at, grant }), /A seat keeps the limits it was opened with/)
  }
  assert.deepEqual(await d.h.host.call('session/grant', at), narrowed, 'and what the person stored is still there')
})

// -------------------------------------------------------------------------------- what limits hold, a settings patch does not move

const FOLDERS_HELD = /limits hold its folders\. Change the limits in Access first/
/** A Seat keeps the limits it was opened with: it is not told to change them in Access, which it cannot. */
const SEAT_FOLDERS_HELD = /This seat's limits hold its folders\. A seat keeps the limits it was opened with/

/** Lets everything that needs no wait go on to its end: some turns of the event loop, not a stretch of time. */
const flush = async (): Promise<void> => { for (let turn = 0; turn < 10; turn++) await new Promise<void>((resolve) => setImmediate(resolve)) }

/** What the conversation's own handle says of its folders, as the agent has it. */
const foldersOf = (h: Awaited<ReturnType<typeof start>>, id: string) => {
  const settings = h.runtime.sessions.get(sessionId(id))!.settings()
  return { cwd: settings.cwd, workspaceRoots: settings.workspaceRoots }
}

test('a patch that moves the folders of a conversation whose limits narrow it is turned away whole, and moves them again once the limits are gone', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-folders-'))
  const elsewhere = await realpath(tempDir('grant-folders-elsewhere-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  await h.host.call('session/settings', { ...at, patch: { cwd: elsewhere } })
  assert.equal(foldersOf(h, chat.id).cwd, elsewhere, 'the premise: with no limits stored, a patch moves it, as it always did')
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  for (const patch of [{ cwd: work }, { workspaceRoots: [work] }, { cwd: work, workspaceRoots: [work], model: 'fake-2' }]) {
    await assert.rejects(h.host.call('session/settings', { ...at, patch }), FOLDERS_HELD, JSON.stringify(Object.keys(patch)))
  }
  assert.deepEqual(foldersOf(h, chat.id), { cwd: elsewhere, workspaceRoots: undefined }, 'and nothing of a refused patch was applied')
  assert.notEqual(h.runtime.sessions.get(chat.id)!.settings().model, 'fake-2', 'not what it named beside the folders either')
  await h.host.call('session/settings', { ...at, patch: { model: 'fake-2' } })
  assert.equal(h.runtime.sessions.get(chat.id)!.settings().model, 'fake-2', 'a patch that names no folder stands, limits or not')
  await h.host.call('session/grant/set', { ...at, grant: null })
  await h.host.call('session/settings', { ...at, patch: { cwd: work } })
  assert.equal(foldersOf(h, chat.id).cwd, work, 'the limits are the person\'s to take off, and then the folders are theirs to move')
})

test('a Seat that carries limits of its own cannot be moved by a patch, and one that carries none, or none that narrow it, can', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-folders-seat-'))
  const elsewhere = await realpath(tempDir('grant-folders-seat-elsewhere-'))
  const seated = async (over: { readonly grant?: CapabilityGrant }) => {
    const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
    h.host.registry.seatAs(FAKE_RUNTIME_ID, chat.id, { agent: 'writer', name: 'Writer', briefDigest: 'digest', standing: { kind: 'ceiling', level: 'edit' }, seatLabel: 'Fake Runtime', passedOver: [], ceiling: { level: 'edit', hold: 'asked' }, ceilingNote: null, ...over })
    return { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  }
  const carries = await seated({ grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
  await assert.rejects(h.host.call('session/settings', { ...carries, patch: { cwd: elsewhere } }), SEAT_FOLDERS_HELD, 'and is told it keeps them, not to change them in Access')
  await assert.rejects(h.host.call('session/settings', { ...carries, patch: { workspaceRoots: [elsewhere] } }), SEAT_FOLDERS_HELD)
  assert.equal(foldersOf(h, carries.sessionId).cwd, work, 'it stays where it was seated')
  const narrowsNothing = await seated({ grant: NO_LIMITS })
  await h.host.call('session/settings', { ...narrowsNothing, patch: { cwd: elsewhere } })
  assert.equal(foldersOf(h, narrowsNothing.sessionId).cwd, elsewhere, 'limits that narrow nothing hold nothing')
  const none = await seated({})
  await h.host.call('session/settings', { ...none, patch: { cwd: elsewhere } })
  assert.equal(foldersOf(h, none.sessionId).cwd, elsewhere, 'a Seat held to what it was admitted on and nothing stored takes a patch as it did before limits could be stored')
})

test('a patch that moves the folders of a conversation whose limits cannot be read to the top is turned away: they may narrow it', async (t) => {
  const d = await holding(t)
  const elsewhere = await realpath(tempDir('grant-folders-top-'))
  const chat = await d.h.host.call('session/create', { runtime: d.holds.info.id, options: { cwd: d.work } })
  const at = { runtime: d.holds.info.id, sessionId: chat.id }
  // The runtime stores limits for another conversation, and this one was recorded under a conversation nothing knows.
  const other = await d.h.host.call('session/create', { runtime: d.holds.info.id, options: { cwd: d.work } })
  await d.h.host.call('session/grant/set', { runtime: d.holds.info.id, sessionId: other.id, grant: { ...NO_LIMITS, level: 'read' } })
  d.index((db) => db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(d.holds.info.id), String(chat.id), String(d.holds.info.id), 'ghost-parent'))
  assert.equal((await d.h.host.call('session/grant', at)).pending, true, 'the premise: what lies above it cannot be read')
  await assert.rejects(d.h.host.call('session/settings', { ...at, patch: { cwd: elsewhere } }), FOLDERS_HELD)
  assert.equal(foldersOf(d.h, chat.id).cwd, d.work, 'and it stays')
})

test('a patch that names the folders a limited conversation already has moves nothing and stands; one that names others, or values that cannot be compared, is turned away whole (final review M7)', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const base = await realpath(tempDir('grant-folders-same-'))
  const work = join(base, 'work'), extra = join(base, 'extra'), other = join(base, 'other')
  for (const folder of [work, extra, other]) await mkdir(folder)
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  // Its agent announces the folders it works in, as one does.
  await h.runtime.sessions.get(chat.id)!.updateSettings({ workspaceRoots: [work, extra] })
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  const model = () => h.runtime.sessions.get(chat.id)!.settings().model
  const patched = (patch: Readonly<Record<string, unknown>>) => h.host.call('session/settings', { ...at, patch: patch as Partial<SessionSettings> })
  for (const patch of [{ cwd: work }, { workspaceRoots: [work, extra] }, { workspaceRoots: [extra, work] }, { cwd: work, workspaceRoots: [work, extra], model: 'fake-2' }]) {
    assert.equal(await patched(patch), null, JSON.stringify(patch))
  }
  assert.equal(model(), 'fake-2', 'a patch that moved nothing stood whole, what it named beside the folders too')
  assert.deepEqual(foldersOf(h, chat.id), { cwd: work, workspaceRoots: [work, extra] }, 'and the folders are where they were')
  const turnedAway: ReadonlyArray<Readonly<Record<string, unknown>>> = [
    { cwd: other }, { workspaceRoots: [work] }, { workspaceRoots: [] }, { workspaceRoots: [work, extra, other] },
    { cwd: work, workspaceRoots: [other], model: 'fake-3' },
    // What cannot be compared is read as a move: a patch is any JSON a caller sends.
    { workspaceRoots: 'work' }, { workspaceRoots: [work, 5] }, { workspaceRoots: null }, { workspaceRoots: { 0: work } }, { cwd: 5 }, { cwd: null }, { cwd: [work] },
  ]
  for (const patch of turnedAway) await assert.rejects(patched(patch), FOLDERS_HELD, JSON.stringify(patch))
  assert.equal(model(), 'fake-2', 'a patch that is turned away applied nothing of what it named beside the folders')
  assert.deepEqual(foldersOf(h, chat.id), { cwd: work, workspaceRoots: [work, extra] })
})

// ----------------------------------------------------------------- a change of folders and a set of limits take turns on the handle

test('a patch that moves the folders waits for a set of limits that is being held, and is then turned away: it is not applied under the hold (final review I4)', async (t) => {
  const d = await holding(t)
  const elsewhere = await realpath(tempDir('grant-folders-race-a-'))
  const chat = await d.h.host.call('session/create', { runtime: d.holds.info.id, options: { cwd: d.work } })
  const at = { runtime: d.holds.info.id, sessionId: chat.id }
  const live = d.holds.held[0]!
  d.reading(live)
  // Its agent does not answer the control the hold sets until it is let: what a hold waits on is the agent.
  const asked: string[] = []
  let answer: () => void = () => {}
  const late = new Promise<void>((resolve) => { answer = resolve })
  const setOption = live.setOption.bind(live)
  live.setOption = async (id, value) => { asked.push(id); if (id === 'sandbox') await late; return setOption(id, value) }
  const limiting = d.h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  await until(() => asked.includes('sandbox'), 5_000, 'the hold to reach the agent')
  // Nothing is stored yet: the limits are being held, and a patch that comes now is not to be judged as though there were none.
  const moving = d.h.host.call('session/settings', { ...at, patch: { cwd: elsewhere } })
  moving.catch(() => undefined)
  await flush()
  assert.equal(foldersOf(d.h, chat.id).cwd, d.work, 'it waits for its turn behind the hold, and is not applied while the limits are not yet stored')
  answer()
  await limiting
  await assert.rejects(moving, FOLDERS_HELD, 'once they are stored it is turned away, as it would have been had it come after')
  assert.equal(foldersOf(d.h, chat.id).cwd, d.work, 'and nothing of it was applied')
  assert.equal((await d.h.host.call('session/grant', at)).dims.level?.hold, 'held', 'the limits were held on the folders the handle has')
})

test('a set of limits waits for a change of folders that is under way: the hold proves the handle as it is after the change, not as it was before (final review I4)', async (t) => {
  const d = await holding(t)
  const elsewhere = await realpath(tempDir('grant-folders-race-b-'))
  const chat = await d.h.host.call('session/create', { runtime: d.holds.info.id, options: { cwd: d.work } })
  const at = { runtime: d.holds.info.id, sessionId: chat.id }
  const live = d.holds.held[0]!
  d.reading(live)
  let applying = false
  let answer: () => void = () => {}
  const late = new Promise<void>((resolve) => { answer = resolve })
  const updateSettings = live.updateSettings.bind(live)
  live.updateSettings = async (patch) => { applying = true; await late; return updateSettings(patch) }
  const moving = d.h.host.call('session/settings', { ...at, patch: { cwd: elsewhere } })
  await until(() => applying, 5_000, 'the change to reach the agent')
  const limiting = d.h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  await flush()
  assert.equal(live.sandbox, 'full', 'the hold does not touch the agent while a change of its folders is under way')
  answer()
  await moving
  await limiting
  assert.equal(foldersOf(d.h, chat.id).cwd, elsewhere, 'the change was made')
  assert.equal(live.sandbox, 'read-only', 'and the limits were held after it')
  assert.equal((await d.h.host.call('session/grant', at)).dims.level?.hold, 'held')
})

test('a patch that waited on a handle the conversation has lost since is applied to the one it has now, never to the one that is gone (final review I4)', async (t) => {
  const d = await holding(t)
  const [one, two] = [await realpath(tempDir('grant-folders-race-d1-')), await realpath(tempDir('grant-folders-race-d2-'))]
  const chat = await d.h.host.call('session/create', { runtime: d.holds.info.id, options: { cwd: d.work } })
  const at = { runtime: d.holds.info.id, sessionId: chat.id }
  const first = d.holds.held[0]!
  let applying = false
  let answer: () => void = () => {}
  const late = new Promise<void>((resolve) => { answer = resolve })
  const updateSettings = first.updateSettings.bind(first)
  first.updateSettings = async (patch) => { applying = true; await late; return updateSettings(patch) }
  const moving = d.h.host.call('session/settings', { ...at, patch: { cwd: one } })
  await until(() => applying, 5_000, 'the first change to reach the agent')
  // Another waits behind it, and while it waits the conversation is handed another handle.
  const then = d.h.host.call('session/settings', { ...at, patch: { workspaceRoots: [two] } })
  await flush()
  const second = new HoldSession(d.holds, chat.id, { cwd: d.work, model: 'fake-1' }, { model: 'fake-1', tone: 'plain', uppercase: false }, d.holds)
  d.h.host.registry.upsert(d.h.host.registry.get(d.holds.info.id, chat.id)!.session, second)
  answer()
  await moving
  await then
  assert.deepEqual([first.settings().cwd, first.settings().workspaceRoots], [one, undefined], 'the handle that is gone had the change that was under way, and nothing of the one that waited')
  assert.deepEqual([second.settings().cwd, second.settings().workspaceRoots], [d.work, [two]], 'the one the conversation has was given the change that waited')
})

test('a change of folders for a conversation with no handle that stores limits is turned away without opening it, and a patch that names no folder is not held up by them (final review I4)', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-folders-race-c-'))
  const elsewhere = await realpath(tempDir('grant-folders-race-c2-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  await h.host.call('session/close', at)
  assert.equal(h.host.registry.get(FAKE_RUNTIME_ID, chat.id)?.live ?? null, null, 'the premise: it has no handle now')
  await assert.rejects(h.host.call('session/settings', { ...at, patch: { cwd: elsewhere } }), FOLDERS_HELD, 'its limits are stored, and a patch that moves its folders is turned away')
  assert.equal(h.host.registry.get(FAKE_RUNTIME_ID, chat.id)?.live ?? null, null, 'without opening a conversation only to refuse it')
  await h.host.call('session/settings', { ...at, patch: { model: 'fake-2' } })
  assert.equal(h.runtime.sessions.get(chat.id)!.settings().model, 'fake-2', 'a patch that names no folder stands')
  assert.equal(foldersOf(h, chat.id).cwd, work)
})

test('a Seat is not told to change its limits in Access, which it cannot: what holds a setting says that it keeps the limits it was opened with (final review T9)', async (t) => {
  const d = await holding(t)
  const chat = await d.h.host.call('session/create', { runtime: d.holds.info.id, options: { cwd: d.work } })
  const at = { runtime: d.holds.info.id, sessionId: chat.id }
  d.reading(d.holds.held[0]!)
  const limits: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [d.work] }
  const view = await d.h.host.call('session/grant/set', { ...at, grant: limits })
  assert.equal(view.dims.level?.hold, 'held', 'the premise: the sandbox is held, so a change of it is refused')
  const change = () => d.h.host.call('session/options/set', { ...at, optionId: 'sandbox', value: 'full' })
  await assert.rejects(change(), /This conversation's limits hold this setting\. Change the limits in Access first/, 'a conversation is told where its limits are changed')
  d.h.host.registry.seatAs(d.holds.info.id, chat.id, { ...bareSeat, ceiling: { level: 'edit', hold: 'asked' }, grant: limits })
  await assert.rejects(change(), /This seat's limits hold this setting\. A seat keeps the limits it was opened with/, 'a Seat is told what is so')
})
