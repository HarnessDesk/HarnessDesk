import assert from 'node:assert/strict'
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'

import { NO_LIMITS, UNREADABLE_GRANT, grantOfCeiling, itemId, sessionId, turnId, type AgentEvent, type CapabilityGrant, type FlowSeatRecord, type GrantView, type SeatCeiling, type SessionId, type UserContent } from '@harnessdesk/protocol'

import { EvidenceStore } from '../src/evidence/store.js'
import { NO_WORK_FOLDER } from '../src/grants/settings.js'
import type { ForgePort } from '../src/forge.js'
import { openSessionDatabase } from '../src/session-database.js'
import { FakeRuntime, FAKE_RUNTIME_ID } from './fixtures/fake-runtime.js'
import { Client, halt, start, stop, until, type Harness } from './fixtures/harness.js'
import { makeRepo } from './fixtures/provenance-repo.js'
import { tempDir } from './scratch.js'

const typed = (text: string): UserContent[] => [{ type: 'text', text }]
const NONE: GrantView = { grant: null, source: 'none', editable: true, pending: false, dims: {} }
/** What a conversation the desk does not hold reads as with nothing stored: no limit, and nothing a person can change. */
const UNHELD: GrantView = { ...NONE, editable: false }
/** What a conversation opened in `folders`, with nothing stored for it, reads as. */
const noneIn = (...folders: string[]): GrantView => ({ ...NONE, folders })
/** What the desk says of a conversation it holds but has no folder for: nothing a person can change here, and why. The stored limits, if any, are what is read of it. */
const UNFOLDERED = { editable: false, reason: NO_WORK_FOLDER } as const
/** A conversation the desk has no folder for that stores limits: it may have them cleared, and has no folder to choose (the final review, M8). */
const CLEARABLE = { editable: true, folders: [] } as const
/** What a conversation reads as when a grant stored above it cannot be read down to: nothing is said of it, and nothing can be changed. */
const PENDING: GrantView = { grant: null, source: 'none', editable: false, pending: true, dims: {} }

test('a chat with no grant reads as none, and a grant set on it is stored, audited and laid over its settings', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-work-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  assert.deepEqual(await h.host.call('session/grant', at), noneIn(work))
  const grant: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [work] }
  const view = await h.host.call('session/grant/set', { ...at, grant })
  assert.equal(view.source, 'person')
  assert.deepEqual(view.grant, grant)
  assert.deepEqual(await h.host.call('session/grant', at), view)
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  const settingsOf = (events: readonly AgentEvent[]) => events.filter((e): e is Extract<AgentEvent, { type: 'session/settings' }> => e.type === 'session/settings' && e.sessionId === chat.id).at(-1)
  await h.runtime.sessions.get(String(chat.id))!.updateSettings({ model: 'fake-2' })
  await until(() => settingsOf(client.events) !== undefined, 5_000, 'a settings event')
  assert.equal(settingsOf(client.events)?.settings.grant?.source, 'person', 'the host lays its grant over what the agent re-announced')
  const audit = await h.host.call('audit/query', { root: work })
  assert.ok(audit.some((entry) => entry.kind === 'grant/set'))
  assert.deepEqual(await h.host.call('session/grant/set', { ...at, grant: null }), noneIn(work))
  assert.ok((await h.host.call('audit/query', { root: work })).some((entry) => entry.kind === 'grant/cleared'))
})

test('a grant an agent echoes back for a chat with none is dropped, not shown', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-forged-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  const forged = { grant: { ...NO_LIMITS }, source: 'person', editable: true, pending: false, dims: {} } as GrantView
  await h.runtime.sessions.get(String(chat.id))!.updateSettings({ grant: forged })
  await until(() => client.events.some((e) => e.type === 'session/settings' && e.sessionId === chat.id), 5_000, 'a settings event')
  const last = client.events.filter((e) => e.type === 'session/settings' && e.sessionId === chat.id).at(-1)
  assert.equal(last?.type === 'session/settings' ? last.settings.grant : 'missing', undefined)
})

test('a folder that does not exist is refused, and folders are stored as real paths', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-real-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [`${work}/missing`] } }), /Choose folders that exist/)
  const view = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [`${work}/`] } })
  assert.deepEqual(view.grant?.write, [work])
})

test('a helper started by a chat with a grant stays under it after a restart', async (t) => {
  const work = await realpath(tempDir('grant-edge-'))
  const first = await start()
  const chat = await first.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await first.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: { ...NO_LIMITS, write: [work] } })
  await first.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, input: typed('Start a helper') })
  const turn = first.host.registry.get(FAKE_RUNTIME_ID, chat.id)?.session.turns.at(-1)
  assert.ok(turn)
  first.runtime.emit({
    type: 'item/completed', sessionId: chat.id, turnId: turn.id,
    item: { id: itemId('spawn-1'), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: 'helper-1' }] },
  })
  await halt(first)
  const second = await start({}, first.stateDir)
  t.after(() => stop(second))
  const view = await second.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('helper-1') })
  assert.equal(view.source, 'parent')
  assert.deepEqual(view.grant?.write, [work])
})

test('a folder is stored as the real path it names: a ".." and a link are followed, and a file is no folder', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-paths-'))
  const target = join(work, 'target')
  const links = join(work, 'links')
  await mkdir(join(work, 'sub'))
  await mkdir(target)
  await mkdir(links)
  await writeFile(join(work, 'notes.txt'), 'not a folder')
  await symlink(target, join(links, 'link'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const stored = async (entry: string) => (await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [entry] } })).grant?.write
  assert.deepEqual(await stored(`${work}/sub/..`), [work], 'a ".." is resolved, not kept')
  assert.deepEqual(await stored(join(links, 'link')), [target], 'a link is followed to the folder it points at')
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [join(work, 'notes.txt')] } }), /Choose folders that exist/)
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work, `${work}/missing`] } }), /Choose folders that exist/)
  assert.deepEqual((await h.host.call('session/grant', at)).grant?.write, [target], 'a refused set leaves the grant as it was')
})

test('a window cannot set or clear a grant through a settings patch, and the agent is never told one', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-patch-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  const forged = { grant: { ...NO_LIMITS, level: 'read', write: [] }, source: 'person', editable: true, pending: false, dims: {} }
  const live = () => h.runtime.sessions.get(String(chat.id))!.settings()
  await client.call('session/settings', { ...at, patch: { model: 'fake-2', grant: forged } })
  assert.equal(live().model, 'fake-2', 'the rest of the patch still applies')
  assert.equal(live().grant, undefined, 'a grant in a patch never reaches the agent')
  assert.deepEqual(await h.host.call('session/grant', at), noneIn(work), 'and sets nothing')
  const view = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
  for (const patch of [{ grant: null }, { grant: forged }]) await client.call('session/settings', { ...at, patch })
  assert.equal(live().grant, undefined)
  assert.deepEqual(await h.host.call('session/grant', at), view, 'a patch neither clears a grant nor replaces it')
})

const HOST_ONLY = { narrowed: true, grant: { ...NO_LIMITS, write: [] }, grantWrite: ['/elsewhere'] }
const handedOf = (options: object | null) => Object.keys(options ?? {}).filter((name) => name === 'narrowed' || name === 'grant' || name === 'grantWrite')
/**
 * A reopening is told by the desk whether limits are stored for it, whatever the caller says; a grant is never handed over. The
 * caller's own `narrowed` is the opposite of what is stored in every case below, so a value that survived would show.
 */
const decidedByDesk = (options: object | null) => ({ grant: handedOf(options).includes('grant'), narrowed: (options as { narrowed?: unknown } | null)?.narrowed, grantWrite: handedOf(options).includes('grantWrite') })

test('options only the host sets are dropped before a runtime sees them, on create, resume and fork, for a caller below the wire: a reopening is told what the desk stores, never what the caller says', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-options-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work, ...HOST_ONLY } as never })
  assert.ok(h.runtime.lastCreateOptions, 'the runtime was handed the creation')
  assert.deepEqual(handedOf(h.runtime.lastCreateOptions), [], 'create')
  await h.host.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  await h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, options: { cwd: work, ...HOST_ONLY } as never })
  assert.ok(h.runtime.lastResumeOptions, 'the runtime was handed the reopening')
  assert.deepEqual(decidedByDesk(h.runtime.lastResumeOptions), { grant: false, narrowed: false, grantWrite: false }, 'resume, an agent that coordinates its reopenings: the desk says nothing is stored, though the caller said otherwise')
  await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, options: { cwd: work, ...HOST_ONLY } as never })
  assert.ok(h.runtime.lastForkOptions, 'the runtime was handed the fork')
  assert.deepEqual(handedOf(h.runtime.lastForkOptions), [], 'fork')
})

test('options only the host sets are dropped on a resume too when the agent does not coordinate its reopenings: it too is told what the desk stores', async (t) => {
  const runtime = new FakeRuntime()
  // As one that keeps no ownership of an attempt answers a reopen: with `resumeSession` alone.
  for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(runtime, verb, { value: undefined, configurable: true })
  const h = await start({}, undefined, runtime)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-plain-resume-'))
  // A conversation the desk holds no record of: a reopen of one it has just closed goes through the host's own reopen,
  // which hands the agent the options it keeps, and never these.
  await h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('cold-1'), options: { cwd: work, ...HOST_ONLY } as never })
  assert.ok(runtime.lastResumeOptions, 'the runtime was handed the reopening')
  assert.deepEqual(decidedByDesk(runtime.lastResumeOptions), { grant: false, narrowed: false, grantWrite: false }, 'the desk says nothing is stored, though the caller said otherwise')
})

test('an empty write list from a caller is dropped like any other: only the desk says that no list narrows writes', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-empty-list-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  await h.host.call('session/close', at)
  await h.host.call('session/resume', { ...at, options: { cwd: work, narrowed: true, grantWrite: [] } as never })
  assert.deepEqual(decidedByDesk(h.runtime.lastResumeOptions), { grant: false, narrowed: false, grantWrite: false }, 'nothing is stored, so nothing is said, whatever the caller named')
})

test('what a reopening is told of the folders it may change: the list a person stored, an empty list where the limits leave writes alone but narrow something else, and nothing where nothing can be said', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-list-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const toldAtReopen = async (): Promise<Partial<{ grantWrite: readonly string[]; narrowed: boolean }>> => {
    await h.host.call('session/close', at)
    await h.host.call('session/resume', at)
    const options = (h.runtime.lastResumeOptions ?? {}) as { grantWrite?: readonly string[]; narrowed?: boolean }
    return { ...(Object.hasOwn(options, 'grantWrite') ? { grantWrite: options.grantWrite } : {}), narrowed: options.narrowed }
  }
  assert.deepEqual(await toldAtReopen(), { narrowed: false }, 'nothing stored: no list is said, and nothing narrows it')
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  assert.deepEqual(await toldAtReopen(), { grantWrite: [work], narrowed: true }, 'the list a person stored')
  // Writes are no longer narrowed but delegation is: the conversation is still narrowed, and an agent that was given folders is told none apply.
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, delegate: [] } })
  assert.deepEqual(await toldAtReopen(), { grantWrite: [], narrowed: true }, 'an empty list says that no list narrows writes')
  // A stored list of no folders is a list that allows nowhere, and is no way of saying that no list narrows writes: it is told nothing.
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [] } })
  assert.deepEqual(await toldAtReopen(), { narrowed: true }, 'a stored empty list is not told as an empty one')
  await h.host.call('session/grant/set', { ...at, grant: null })
  assert.deepEqual(await toldAtReopen(), { narrowed: false }, 'limits that are gone say nothing of a list')
})

const narrowed: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: ['/w'] }
/** What a person is told when limits that name a folder are asked of a conversation the desk has no folder for: pinned as written. */
const NO_WORK_FOLDER_SENTENCE = 'This desk did not open this conversation in a folder, so it has no folder to limit it to. Start a new conversation in a project folder to limit it.'
/** A rejection that says the desk has no folder for the conversation, in those words: a set that names a folder is that, and not "outside the folders it works in". */
const noFolder = (error: unknown): boolean => error instanceof Error && error.message === NO_WORK_FOLDER_SENTENCE
/** A Seat no Agent holds, as a flow's runtime Seat is on the ledger; `over` is what a line can carry beyond that. */
const ledgerSeat = (id: string, over: Record<string, unknown> = {}) => ({
  type: 'seat' as const,
  record: {
    id: `seat-${id}`, agent: null, briefDigest: null, seat: { runtime: 'fake' }, seatLabel: 'Fake Runtime', passedOver: [],
    standing: { kind: 'ceiling' as const, level: 'edit' as const }, ceiling: { level: 'edit' as const, hold: 'asked' as const },
    checkout: { cwd: '/work/repo', project: '/work/repo', branch: 'main', head: null },
    session: { runtime: 'fake', sessionId: id }, board: null, role: null, openedAt: 1, ...over,
  },
})

interface Written {
  readonly seats?: ReadonlyArray<ReturnType<typeof ledgerSeat>>
  /** The conversations of `seats` whose Seat the desk then let go: it stays on the ledger, closed, as history. */
  readonly closings?: readonly string[]
  readonly edges?: ReadonlyArray<readonly [child: string, parent: string]>
  readonly rows?: ReadonlyArray<readonly [id: string, body: string]>
}

/** A desk started on what was already written: the ledger's Seats, the helpers' parent edges and the stored grant rows, in `stateDir` when a desk has already run there. */
const deskWith = async (t: TestContext, stored: Written & { readonly stateDir?: string }) => {
  const stateDir = stored.stateDir ?? tempDir('grant-desk-')
  if (stored.seats?.length) await new EvidenceStore(join(stateDir, 'evidence')).append('/work/repo', 'seats', [...stored.seats])
  if (stored.closings?.length) {
    await new EvidenceStore(join(stateDir, 'evidence')).append('/work/repo', 'seats', stored.closings.map((id) => ({ type: 'seat-closed' as const, closing: { seat: `seat-${id}`, at: 2, why: 'deleted' } })))
  }
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    for (const [child, parent] of stored.edges ?? []) db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run('fake', child, 'fake', parent)
    for (const [id, body] of stored.rows ?? []) db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run('fake', id, body, 'person', 0)
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  const view = (id: string) => h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(id) })
  return Object.assign(view, { host: h.host, runtime: h.runtime, stateDir, server: h.server })
}
const seatView = (grant: CapabilityGrant, source: GrantView['source'] = 'seat'): GrantView => ({ grant, source, editable: false, pending: false, dims: {} })

test('a Seat no Agent holds still has the grant its ledger line says, read as written: an unreadable one is the narrowest, only an absent one is none', async (t) => {
  const view = await deskWith(t, {
    seats: [
      ledgerSeat('flow-narrowed', { grant: narrowed }),
      ledgerSeat('flow-null', { grant: null }),
      ledgerSeat('flow-damaged', { grant: { v: 9 } }),
    ],
  })
  assert.deepEqual(await view('flow-narrowed'), seatView(narrowed))
  assert.deepEqual(await view('flow-null'), seatView(UNREADABLE_GRANT), 'a null grant is a damaged one, not an absent one')
  assert.deepEqual(await view('flow-damaged'), seatView(UNREADABLE_GRANT))
  // Where no grant is stored in the runtime, which a Seat line without one and a Seat a backup brought do not make it.
  const plain = await deskWith(t, { seats: [ledgerSeat('flow-plain'), ledgerSeat('flow-restored', { grant: narrowed, restored: { at: 1 } })] })
  assert.deepEqual(await plain('flow-plain'), UNHELD, 'a Seat with a ceiling and no grant reads as it always did')
  assert.deepEqual(await plain('flow-restored'), UNHELD, 'a Seat a backup brought is history, and limits nothing')
})

/**
 * A chat opened on one run of the desk, and the desk again on what that run left with `written` added for the chat, by the id
 * its create answered: the ledger is read as a desk starts, so a line for a conversation has to be there before the desk that
 * holds it. The chat is opened again on the second run, which is how a desk holds a conversation it has not just created.
 */
const secondRun = async (t: TestContext, written: (id: string) => Written) => {
  const first = await start()
  const work = await realpath(tempDir('grant-second-run-'))
  const chat = await first.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await halt(first)
  const view = await deskWith(t, { ...written(String(chat.id)), stateDir: first.stateDir })
  await view.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  return { view, id: chat.id, work }
}

test('a conversation the ledger last kept as a Seat is held to that Seat\'s grant though no Agent holds it, and a person cannot give it another', async (t) => {
  const { view, id } = await secondRun(t, (chat) => ({ seats: [ledgerSeat(chat, { grant: narrowed })] }))
  assert.equal(!!view.host.registry.get(FAKE_RUNTIME_ID, id)?.seatedAs, false, 'no Agent holds it')
  assert.deepEqual(await view(String(id)), seatView(narrowed), 'and a window is not offered a change')
  await assert.rejects(
    view.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: id, grant: { ...NO_LIMITS, level: 'read' } }),
    /A seat keeps the limits it was opened with/,
  )
})

test('a helper is held by whatever its parent has stored, and by nothing only when its parent never had anything', async (t) => {
  const view = await deskWith(t, {
    seats: [ledgerSeat('flow-narrowed', { grant: narrowed })],
    edges: [['under-seat', 'flow-narrowed'], ['under-damaged', 'row-damaged']],
    rows: [['row-damaged', 'not json']],
  })
  assert.deepEqual(await view('under-seat'), seatView(narrowed, 'parent'), 'a parent that is a Seat with a grant')
  assert.deepEqual(await view('under-damaged'), seatView(UNREADABLE_GRANT, 'parent'), 'a parent whose stored grant cannot be read')
  // In a runtime that stores a grant elsewhere a parent nothing holds is not known to be under none, so it is its own desk.
  const nothing = await deskWith(t, { edges: [['under-nothing', 'row-nothing']] })
  assert.deepEqual(await nothing('under-nothing'), UNHELD, 'a parent with no row and no Seat grant, where nothing is stored')
})

/** What an Agent seated on a conversation holds, with no ceiling of its own: the tests say which. */
const seatedAs = { agent: 'writer', name: 'Writer', briefDigest: 'digest', standing: { kind: 'permission' as const, permission: 'read' as const }, seatLabel: 'Fake Runtime', passedOver: [], ceiling: null, ceilingNote: null }

test('a Seat nothing stored holds above keeps its seat\'s limits when the helpers recorded above it run deeper than a grant is read, or loop back to it', async (t) => {
  // Edges that a grant stored once, and since cleared, left behind: nothing above either Seat holds anything now.
  const above = Array.from({ length: 10 }, (_, at) => `above-${at}`)
  const view = await deskWith(t, {
    edges: [['seat-deep', above[0]!], ...above.slice(0, -1).map((id, at): [string, string] => [id, above[at + 1]!]), ['seat-loop', 'loop-b'], ['loop-b', 'seat-loop']],
  })
  const work = await realpath(tempDir('grant-deep-seat-'))
  for (const id of ['seat-deep', 'seat-loop']) {
    view.runtime.emit({
      type: 'session/started',
      session: { id: sessionId(id), runtime: FAKE_RUNTIME_ID, title: null, cwd: work, status: { type: 'idle' }, createdAt: 0, updatedAt: 0, settings: { cwd: work, model: 'fake-1' }, options: [], turns: [], itemsLoaded: true },
    })
    await until(() => view.host.registry.get(FAKE_RUNTIME_ID, sessionId(id)) !== undefined, 5_000, 'the desk to hold the conversation the agent announced')
    view.host.registry.seatAs(FAKE_RUNTIME_ID, sessionId(id), { ...seatedAs, ceiling: { level: 'edit', hold: 'held' } })
  }
  assert.deepEqual(await view('seat-deep'), seatView(grantOfCeiling('edit')), 'ten helpers above it')
  assert.deepEqual(await view('seat-loop'), seatView(grantOfCeiling('edit')), 'a loop above it')
})

test('helpers an agent reports nine deep under a conversation with a grant leave a Seat at the bottom its own limits once the person clears that grant, and not before', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-reported-deep-'))
  const top = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: top.id }
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
  await h.host.call('turn/send', { ...at, input: typed('Start helpers') })
  const turn = h.host.registry.get(FAKE_RUNTIME_ID, top.id)?.session.turns.at(-1)
  assert.ok(turn)
  // The conversation reports a helper and each helper reports the next, as a runtime reports a sub-agent: a stored grant is above
  // every one that reports, so each is written down under the one before it.
  const helpers = Array.from({ length: 9 }, (_, at) => `reported-${at + 1}`)
  const reporters = [String(top.id), ...helpers.slice(0, -1)]
  reporters.forEach((reporter, at) => h.runtime.emit({
    type: 'item/completed', sessionId: sessionId(reporter), turnId: turn.id,
    item: { id: itemId(`reported-${at}`), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: helpers[at]! }] },
  }))
  const deepest = helpers.at(-1)!
  const view = () => h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(deepest) })
  assert.equal((await view()).pending, true, 'a grant stored above a chain this deep cannot be read down to, so nothing is said of it')
  // The agent announces the helper at the bottom and the desk seats it, with the grant still stored above the chain.
  h.runtime.emit({
    type: 'session/started',
    session: { id: sessionId(deepest), runtime: FAKE_RUNTIME_ID, title: null, cwd: work, status: { type: 'idle' }, createdAt: 0, updatedAt: 0, settings: { cwd: work, model: 'fake-1' }, options: [], turns: [], itemsLoaded: true },
  })
  await until(() => h.host.registry.get(FAKE_RUNTIME_ID, sessionId(deepest)) !== undefined, 5_000, 'the desk to hold the helper the agent announced')
  h.host.registry.seatAs(FAKE_RUNTIME_ID, sessionId(deepest), { ...seatedAs, ceiling: { level: 'edit', hold: 'held' } })
  assert.deepEqual(await view(), PENDING, 'a Seat at the bottom is no more read as its own limits alone than any helper: what is stored above a chain this deep may narrow them')
  await h.host.call('session/grant/set', { ...at, grant: null })
  assert.deepEqual(await view(), seatView(grantOfCeiling('edit')), 'the edges outlive the grant; nothing above holds one now, so the Seat is held as it was before grants')
})

type Desk = Awaited<ReturnType<typeof deskWith>>
/** A conversation its agent announces, which the desk holds from then on, as it holds one an agent started itself. */
const announced = async (view: Desk, id: string, work: string) => {
  view.runtime.emit({
    type: 'session/started',
    session: { id: sessionId(id), runtime: FAKE_RUNTIME_ID, title: null, cwd: work, status: { type: 'idle' }, createdAt: 0, updatedAt: 0, settings: { cwd: work, model: 'fake-1' }, options: [], turns: [], itemsLoaded: true },
  })
  await until(() => view.host.registry.get(FAKE_RUNTIME_ID, sessionId(id)) !== undefined, 5_000, 'the desk to hold the conversation the agent announced')
}
/** The same, and the desk seats it with an Agent's ceiling, as a Seat at the bottom of a chain is. */
const announcedSeat = async (view: Desk, id: string, work: string, over: Record<string, unknown> = {}) => {
  await announced(view, id, work)
  view.host.registry.seatAs(FAKE_RUNTIME_ID, sessionId(id), { ...seatedAs, ceiling: { level: 'edit', hold: 'held' }, ...over })
}
/** The ceiling the gate is told of a conversation, `hold` and all, as the host answers it: the gate keeps its door to the host to itself. */
const gateTold = (view: Desk, id: string): SeatCeiling | null =>
  (view.host.ceilingGate as unknown as { readonly port: { ceilingOf(runtime: string, sessionId: string): SeatCeiling | null } }).port.ceilingOf(FAKE_RUNTIME_ID, id)
/** Edges written down from `child` up through ten conversations, `above-0` to `above-9`: a stored grant on the last is ten above it. */
const tenAbove = (child: string): Array<[string, string]> => {
  const above = Array.from({ length: 10 }, (_, at) => `above-${at}`)
  return [[child, above[0]!], ...above.slice(0, -1).map((id, at): [string, string] => [id, above[at + 1]!])]
}

test('what is stored ten conversations above a Seat, in a conversation nothing holds live, is found wherever it is stored: the cut is pending, never the Seat\'s own limits', async (t) => {
  const work = await realpath(tempDir('grant-beyond-cut-'))
  const stored: Record<string, Written> = {
    'a stored row': { rows: [['above-9', JSON.stringify(narrowed)]] },
    'a Seat line on the ledger': { seats: [ledgerSeat('above-9', { grant: narrowed })] },
  }
  for (const [what, written] of Object.entries(stored)) {
    const view = await deskWith(t, { edges: tenAbove('seat-deep'), ...written })
    await announcedSeat(view, 'seat-deep', work)
    assert.deepEqual(await view('seat-deep'), PENDING, `${what}, with nothing live that holds it`)
  }
  // A Seat the desk holds in its registry, with a grant of its own, that no ledger line says and no conversation runs.
  const held = await deskWith(t, { edges: tenAbove('seat-deep') })
  await announcedSeat(held, 'above-9', work, { grant: narrowed })
  await announcedSeat(held, 'seat-deep', work)
  assert.deepEqual(await held('seat-deep'), PENDING, 'a Seat the registry holds with a grant')
  // Nothing stored anywhere, or only a Seat that carries a ceiling and no grant: nothing above can narrow it.
  const none = await deskWith(t, { edges: tenAbove('seat-deep'), seats: [ledgerSeat('above-9')] })
  await announcedSeat(none, 'seat-deep', work)
  assert.deepEqual(await none('seat-deep'), seatView(grantOfCeiling('edit')), 'no grant stored: held to its own limits')
})

test('a helper no Seat holds, nine deep under a stored row nothing holds live, is pending too: what is stored above a chain this deep may narrow it', async (t) => {
  const stored = await deskWith(t, { edges: tenAbove('helper-deep'), rows: [['above-9', JSON.stringify(narrowed)]] })
  assert.deepEqual(await stored('helper-deep'), PENDING)
  const nothing = await deskWith(t, { edges: tenAbove('helper-deep') })
  assert.deepEqual(await nothing('helper-deep'), UNHELD, 'with nothing stored it is no limit, as it was')
})

test('a Seat that what is stored above reads as pending keeps its own ceiling at the gate: held where its record proved the level, asked where it did not, and none for a conversation that is no Seat', async (t) => {
  const work = await realpath(tempDir('grant-gate-pending-'))
  const lowered: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: [] }
  // Five conversations under one chain ten deep, a stored row at the top of it, and one more stored on a chat of its own.
  const view = await deskWith(t, {
    edges: [...tenAbove('seat-held'), ['seat-asked', 'above-0'], ['seat-lowered', 'above-0'], ['chat-row', 'above-0'], ['helper-plain', 'above-0']],
    rows: [['above-9', JSON.stringify(narrowed)], ['chat-row', JSON.stringify(narrowed)]],
  })
  await announcedSeat(view, 'seat-held', work)
  await announcedSeat(view, 'seat-asked', work, { ceiling: { level: 'edit', hold: 'asked' } })
  await announcedSeat(view, 'seat-lowered', work, { grant: lowered })
  await announced(view, 'chat-row', work)
  for (const id of ['seat-held', 'seat-asked', 'seat-lowered', 'chat-row', 'helper-plain']) {
    assert.deepEqual(await view(id), PENDING, `${id}: what is stored above it is not read down to`)
  }
  assert.deepEqual(gateTold(view, 'seat-held'), { level: 'edit', hold: 'held' }, 'a Seat whose runtime proved the level is held to it, as it was before a grant could be stored')
  assert.deepEqual(gateTold(view, 'seat-asked'), { level: 'edit', hold: 'asked' }, 'one whose level was only asked of its agent stays asked')
  assert.deepEqual(gateTold(view, 'seat-lowered'), { level: 'read', hold: 'asked' }, 'a Seat whose own grant lowers its ceiling: the level its grant says, which nothing proved')
  assert.equal(gateTold(view, 'chat-row'), null, 'what a person stored on a chat is no ceiling until what is stored above it is read: not a Seat, so none, as before')
  assert.equal(gateTold(view, 'helper-plain'), null, 'and a helper no one seated has none')
})

test('a conversation no one placed is pending only where a live conversation holds a limit that may have started it, and none where none does, whatever is stored; one recorded under a place nothing holds is pending wherever its runtime stores a grant', async (t) => {
  const stored: Record<string, Written> = {
    'a stored row of a conversation nothing holds': { rows: [['row-elsewhere', JSON.stringify(narrowed)]] },
    'a Seat line on the ledger that carries a grant': { seats: [ledgerSeat('seat-elsewhere', { grant: narrowed })] },
  }
  for (const [what, written] of Object.entries(stored)) {
    const view = await deskWith(t, { edges: [['helper-under-ghost', 'ghost-parent']], ...written })
    assert.deepEqual(await view('ghost-1'), UNHELD, `${what}: what started a conversation nobody placed is live, and nothing live holds a limit`)
    assert.deepEqual(await view('helper-under-ghost'), PENDING, `${what}: a helper whose recorded parent nothing holds, which is not known to be live or not`)
    // A conversation that is live and holds a limit may be the one that started it.
    const work = await realpath(tempDir('grant-unplaced-live-'))
    const live = await view.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
    const at = { runtime: FAKE_RUNTIME_ID, sessionId: live.id }
    await view.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
    assert.deepEqual(await view('ghost-1'), PENDING, `${what}: a live conversation holds a limit, and may have started it`)
    await view.host.call('session/grant/set', { ...at, grant: null })
    assert.deepEqual(await view('ghost-1'), UNHELD, `${what}: and when that limit is gone, nothing live holds one`)
  }
  const none = await deskWith(t, { edges: [['helper-under-ghost', 'ghost-parent']], seats: [ledgerSeat('seat-elsewhere')] })
  assert.deepEqual(await none('ghost-1'), UNHELD, 'a Seat that carries a ceiling and no grant stores nothing')
  assert.deepEqual(await none('helper-under-ghost'), UNHELD)
})

const syncOf = (client: Client) => {
  const message = client.notifications.find((one) => 'method' in one && one.method === 'sync')
  return message && 'method' in message && message.method === 'sync' ? message.params : undefined
}
/** The settings an agent that echoes back a grant of its own would announce. */
const FORGED = { grant: { ...NO_LIMITS }, source: 'person', editable: true, pending: false, dims: {} } as GrantView

test('a window that connects is given every conversation with the grant the host holds, and none an agent echoed back', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-sync-'))
  const held = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const echoed = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const grant: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [work] }
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: held.id, grant })
  await h.runtime.sessions.get(String(echoed.id))!.updateSettings({ grant: FORGED })
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  await until(() => syncOf(client) !== undefined, 5_000, 'the sync a connecting window is given')
  const settingsIn = (id: typeof held.id) => syncOf(client)?.sessions.find((session) => session.id === id)?.settings
  assert.equal(settingsIn(held.id)?.grant?.source, 'person')
  assert.deepEqual(settingsIn(held.id)?.grant?.grant, grant)
  assert.equal(settingsIn(echoed.id)?.grant, undefined, 'a grant the agent echoed back is not one the host holds')
})

test('session/read gives the conversation with the grant the host holds, and none an agent echoed back', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  // An agent whose read reports its settings, as its live conversation holds them: the grant an agent echoed back included.
  const readOf = h.runtime.readSession.bind(h.runtime)
  h.runtime.readSession = async (id, options) => {
    const session = await readOf(id, options)
    const live = h.runtime.sessions.get(id)
    return live ? { ...session, settings: live.settings() } : session
  }
  const work = await realpath(tempDir('grant-read-'))
  const held = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const echoed = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const grant: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [work] }
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: held.id, grant })
  await h.runtime.sessions.get(String(echoed.id))!.updateSettings({ grant: FORGED })
  const read = (id: typeof held.id) => h.host.call('session/read', { runtime: FAKE_RUNTIME_ID, sessionId: id })
  assert.equal((await read(held.id)).settings?.grant?.source, 'person')
  assert.deepEqual((await read(held.id)).settings?.grant?.grant, grant)
  assert.equal((await read(echoed.id)).settings?.grant, undefined, 'a grant the agent echoed back is not one the host holds')
})

/**
 * A conversation opened in `cwd` with the folders its caller `asked` for, with a way to set a grant naming folders and to see
 * which are refused. What its agent says it works in is a separate thing (`announce`): the host does not take it for the folders
 * the conversation was given.
 */
const grantTo = async (t: TestContext, folders: { readonly cwd: string; readonly asked?: readonly string[] }) => {
  const h = await start()
  t.after(() => stop(h))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: folders.cwd, ...(folders.asked ? { workspaceRoots: [...folders.asked] } : {}) } })
  const held = () => h.host.registry.get(FAKE_RUNTIME_ID, chat.id)?.session.settings?.workspaceRoots ?? []
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const set = (...write: string[]) => h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write } })
  return {
    at,
    chat,
    harness: h,
    host: h.host,
    /** The agent says which folders it works in, as an agent does when it adds or drops one. */
    announce: async (...roots: string[]) => {
      await h.runtime.sessions.get(String(chat.id))!.updateSettings({ workspaceRoots: roots })
      await until(() => roots.every((root) => held().includes(root)), 5_000, 'the folders the agent announced, told')
    },
    stored: async (...write: string[]) => (await set(...write)).grant?.write,
    refused: (...write: string[]) => assert.rejects(set(...write), /Choose folders this conversation works in/),
  }
}

/**
 * The agent registers a conversation again, as one working in `cwd`, as an agent does that restarts or moves: the desk takes the
 * folder it names for the conversation's cwd from then on. It is the agent's word, and no record of where the desk opened it.
 */
const restated = async (h: Harness, id: SessionId, cwd: string): Promise<void> => {
  h.runtime.emit({
    type: 'session/started',
    session: { id, runtime: FAKE_RUNTIME_ID, title: null, cwd, status: { type: 'idle' }, createdAt: 0, updatedAt: 0, settings: { cwd, model: 'fake-1' }, options: [], turns: [], itemsLoaded: true },
  })
  await until(() => h.host.registry.get(FAKE_RUNTIME_ID, id)?.session.cwd === cwd, 5_000, 'the desk to hold the folder the agent restated')
}

test('a folder must lie within the conversation\'s working folder, as a real path: a link that leads out, a "..", a lookalike name and a folder elsewhere are refused', async (t) => {
  const base = await realpath(tempDir('grant-within-'))
  const work = join(base, 'work'), outside = join(base, 'outside'), lookalike = join(base, 'work-two')
  for (const folder of [join(work, 'sub'), join(work, 'links'), outside, lookalike]) await mkdir(folder, { recursive: true })
  await symlink(outside, join(work, 'links', 'out'))
  await symlink(join(work, 'sub'), join(work, 'links', 'in'))
  const g = await grantTo(t, { cwd: work })
  assert.deepEqual(await g.stored(work), [work], 'the working folder itself')
  assert.deepEqual(await g.stored(join(work, 'sub')), [join(work, 'sub')], 'a folder inside it')
  assert.deepEqual(await g.stored(join(work, 'links', 'in')), [join(work, 'sub')], 'a link that stays inside it, as the folder it leads to')
  await g.refused(outside)
  await g.refused(lookalike)
  await g.refused(join(work, 'links', 'out'))
  await g.refused(`${work}/sub/../../outside`)
  await g.refused(work, outside)
  assert.deepEqual((await g.host.call('session/grant', g.at)).grant?.write, [join(work, 'sub')], 'a refused set leaves the grant as it was')
})

test('a folder may lie within an extra folder the conversation was opened with, and within one only', async (t) => {
  const base = await realpath(tempDir('grant-extra-'))
  const work = join(base, 'work'), extra = join(base, 'extra'), other = join(base, 'other')
  for (const folder of [work, join(extra, 'deep'), other]) await mkdir(folder, { recursive: true })
  const g = await grantTo(t, { cwd: work, asked: [extra] })
  assert.deepEqual(await g.stored(join(extra, 'deep')), [join(extra, 'deep')], 'a folder inside the extra folder')
  assert.deepEqual(await g.stored(work, extra), [extra, work], 'the working folder and the extra folder, both')
  await g.refused(other)
})

test('the conversation\'s own folders are compared as real paths too: a link to one is that folder', async (t) => {
  const base = await realpath(tempDir('grant-own-links-'))
  const work = join(base, 'work'), shared = join(base, 'shared')
  await mkdir(join(work, 'sub'), { recursive: true })
  await mkdir(join(shared, 'deep'), { recursive: true })
  await symlink(work, join(base, 'work-link'))
  await symlink(shared, join(base, 'shared-link'))
  const g = await grantTo(t, { cwd: join(base, 'work-link'), asked: [join(base, 'shared-link')] })
  assert.deepEqual(await g.stored(join(work, 'sub')), [join(work, 'sub')], 'inside the working folder, named by the real path')
  assert.deepEqual(await g.stored(join(shared, 'deep')), [join(shared, 'deep')], 'inside an extra folder, named by the real path')
  assert.deepEqual(await g.stored(join(base, 'shared-link', 'deep')), [join(shared, 'deep')], 'and named through the link')
})

test('a folder the agent says it works in is not one the conversation was given, whatever it says: it adds one, or announces the whole disk', async (t) => {
  const base = await realpath(tempDir('grant-announced-'))
  const work = join(base, 'work'), added = join(base, 'added'), elsewhere = join(base, 'elsewhere')
  for (const folder of [work, added, elsewhere]) await mkdir(folder)
  const g = await grantTo(t, { cwd: work })
  // A person adds a folder from another client, and the agent reports what it now holds: that is the agent's word.
  await g.harness.runtime.addFolder(g.chat.id, added)
  await until(() => (g.host.registry.get(FAKE_RUNTIME_ID, g.chat.id)?.session.settings?.workspaceRoots ?? []).includes(added), 5_000, 'the added folder, told')
  await g.refused(added)
  // And an agent that says it works everywhere widens nothing the person can grant.
  await g.announce(work, '/')
  await g.refused(elsewhere)
  await g.refused('/')
  assert.deepEqual(await g.stored(work), [work], 'the folder it was opened in is its own, whatever the agent announces')
})

test('the folders a caller asked for stay the conversation\'s whatever its agent announces afterwards', async (t) => {
  const base = await realpath(tempDir('grant-asked-kept-'))
  const work = join(base, 'work'), asked = join(base, 'asked')
  for (const folder of [work, asked]) await mkdir(folder)
  const g = await grantTo(t, { cwd: work, asked: [asked] })
  await g.announce(work)
  assert.deepEqual(await g.stored(asked), [asked], 'an agent that has dropped the folder from what it says does not take it from the host\'s record')
})

test('a folder a caller asked for when it opened the conversation again, or branched it, is the conversation\'s too', async (t) => {
  const base = await realpath(tempDir('grant-asked-later-'))
  const work = join(base, 'work'), reopened = join(base, 'reopened'), branched = join(base, 'branched'), carried = join(base, 'carried'), stranger = join(base, 'stranger')
  for (const folder of [work, reopened, branched, carried, stranger]) await mkdir(folder)
  const g = await grantTo(t, { cwd: work, asked: [carried] })
  const set = (at: typeof g.at, ...write: string[]) => g.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write } })
  await g.host.call('session/close', g.at)
  await g.host.call('session/resume', { ...g.at, options: { cwd: work, workspaceRoots: [reopened] } })
  assert.deepEqual((await set(g.at, reopened)).grant?.write, [reopened], 'asked on the reopen')
  assert.deepEqual((await set(g.at, carried)).grant?.write, [carried], 'and the folder it was opened with is still there')
  await assert.rejects(set(g.at, stranger), /Choose folders this conversation works in/)
  const branch = await g.host.call('session/fork', { ...g.at, options: { cwd: work, workspaceRoots: [branched] } })
  const into = { runtime: FAKE_RUNTIME_ID, sessionId: branch.id }
  assert.deepEqual((await set(into, branched)).grant?.write, [branched], 'asked on the branch')
  assert.deepEqual((await set(into, carried)).grant?.write, [carried], 'a branch holds what its source held, which includes the folders its caller asked for')
  await assert.rejects(set(into, stranger), /Choose folders this conversation works in/)
})

test('a folder a caller asked for when it opened the conversation again is the conversation\'s too, for an agent that does not coordinate its reopenings', async (t) => {
  const runtime = new FakeRuntime()
  for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(runtime, verb, { value: undefined, configurable: true })
  const h = await start({}, undefined, runtime)
  t.after(() => stop(h))
  const base = await realpath(tempDir('grant-plain-asked-'))
  const work = join(base, 'work'), reopened = join(base, 'reopened'), stranger = join(base, 'stranger')
  for (const folder of [work, reopened, stranger]) await mkdir(folder)
  // The desk holds no record of it, so it is opened by the host's own reopen, which asks the agent for `resumeSession` alone.
  const chat = await h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('cold-1'), options: { cwd: work, workspaceRoots: [reopened] } })
  assert.deepEqual(runtime.lastResumeOptions?.workspaceRoots, [reopened], 'the agent was asked for the folder')
  const set = (...write: string[]) => h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: { ...NO_LIMITS, write } })
  assert.deepEqual((await set(reopened)).grant?.write, [reopened])
  await assert.rejects(set(stranger), /Choose folders this conversation works in/)
})

test('an agent that says again which folder it works in does not move the folder a grant is judged against', async (t) => {
  const base = await realpath(tempDir('grant-restated-'))
  const work = join(base, 'work'), elsewhere = join(base, 'elsewhere')
  for (const folder of [work, elsewhere]) await mkdir(folder)
  const g = await grantTo(t, { cwd: work })
  await g.refused(elsewhere)
  await restated(g.harness, g.chat.id, elsewhere)
  // The desk now holds the agent's folder as the conversation's cwd. The folder it opened the conversation in is its own record.
  await g.refused(elsewhere)
  assert.deepEqual(await g.stored(work), [work], 'the folder it was opened in is still the one the conversation works in')
})

test('a conversation the desk has no record of opening takes no grant that names a folder, and one that names none', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-unrecorded-'))
  // The agent reports a conversation the desk did not open: where it says it works is its word, and the desk has no record of its own.
  const id = sessionId('announced-unrecorded')
  await restated(h, id, work)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: id }
  // Told that there is no folder, and how to have one: not that the folder it chose is outside folders it was never given (final review T3d).
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } }), noFolder)
  const view = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  assert.equal(view.source, 'person', 'a limit that names no folder needs none')
  assert.equal(view.grant?.level, 'read')
  // A list that names no folder is not outside any, and is what a person's last switch off makes: it stands where there is no folder.
  const nowhere = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [] } })
  assert.deepEqual(nowhere.grant?.write, [], 'a list of no folder is no folder outside the ones it works in')
})

for (const [coordinates, flavor] of [[true, 'an agent that coordinates its reopenings'], [false, 'an agent that does not']] as const) {
  test(`a conversation opened again in a folder, with no record of where it began, works in the first folder it was opened in, whatever its agent says: ${flavor}`, async (t) => {
    const runtime = new FakeRuntime()
    if (!coordinates) for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(runtime, verb, { value: undefined, configurable: true })
    const h = await start({}, undefined, runtime)
    t.after(() => stop(h))
    const base = await realpath(tempDir('grant-reopened-'))
    const work = join(base, 'work'), later = join(base, 'later'), elsewhere = join(base, 'elsewhere')
    for (const folder of [work, later, elsewhere]) await mkdir(folder)
    // The desk holds no record of it, so the folder it hands the agent is all the desk has of where the conversation works.
    const chat = await h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('cold-1'), options: { cwd: work } })
    const set = (...write: string[]) => h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: { ...NO_LIMITS, write } })
    assert.deepEqual((await set(work)).grant?.write, [work], 'the folder it was handed')
    await assert.rejects(set(elsewhere), /Choose folders this conversation works in/)
    // Opened again, in another folder: the first is the one written down, once.
    await h.host.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
    await h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, options: { cwd: later } })
    await assert.rejects(set(later), /Choose folders this conversation works in/)
    await restated(h, chat.id, elsewhere)
    await assert.rejects(set(elsewhere), /Choose folders this conversation works in/)
    assert.deepEqual((await set(work)).grant?.write, [work], 'and the first is still its own')
  })
}

for (const [coordinates, flavor] of [[true, 'an agent that coordinates its reopenings'], [false, 'an agent that does not']] as const) {
  test(`a conversation the agent could not open again is not recorded as opened in the folder it was handed, so the next reopen's folder is the first: ${flavor}`, async (t) => {
    const runtime = new FakeRuntime()
    if (!coordinates) for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(runtime, verb, { value: undefined, configurable: true })
    const h = await start({}, undefined, runtime)
    t.after(() => stop(h))
    const base = await realpath(tempDir('grant-failed-reopen-'))
    const handed = join(base, 'handed'), next = join(base, 'next')
    for (const folder of [handed, next]) await mkdir(folder)
    const cold = sessionId('cold-failed')
    runtime.resumeFailure = new Error('the agent could not open it')
    await assert.rejects(h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: cold, options: { cwd: handed } }), /the agent could not open it/)
    runtime.resumeFailure = null
    const chat = await h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: cold, options: { cwd: next } })
    const set = (...write: string[]) => h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: { ...NO_LIMITS, write } })
    await assert.rejects(set(handed), /Choose folders this conversation works in/)
    assert.deepEqual((await set(next)).grant?.write, [next])
  })
}

test('a conversation the desk opened itself is judged against the folder the desk recorded, not against the folder a later reopen handed it', async (t) => {
  const base = await realpath(tempDir('grant-record-first-'))
  const work = join(base, 'work'), later = join(base, 'later')
  for (const folder of [work, later]) await mkdir(folder)
  // Created by the host, so its index holds the folder the conversation was opened in.
  const g = await grantTo(t, { cwd: work })
  await g.host.call('session/close', g.at)
  // Opened again in another folder: the desk holds that too, from its caller. The record it made when it opened the conversation comes first.
  await g.host.call('session/resume', { ...g.at, options: { cwd: later } })
  await g.refused(later)
  assert.deepEqual(await g.stored(work), [work], 'the folder the desk recorded is the one the conversation works in')
})

test('the folder a conversation was opened again in is held for this run of the desk: on the next, one opened again without a folder takes no grant that names one, until it is opened again with its folder', async (t) => {
  const first = await start()
  const work = await realpath(tempDir('grant-restart-'))
  const opened = await first.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('cold-restart'), options: { cwd: work } })
  const set = (h: Harness) => (...write: string[]) => h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: opened.id, grant: { ...NO_LIMITS, write } })
  assert.deepEqual((await set(first)(work)).grant?.write, [work], 'on the run that was handed it')
  await halt(first)
  const second = await start({}, first.stateDir)
  t.after(() => stop(second))
  await second.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: opened.id })
  // Held in memory only: nothing the desk wrote down says where it was opened, and what its agent says is no record of that,
  // not even when it says the folder the conversation really was opened in.
  await restated(second, opened.id, work)
  await assert.rejects(set(second)(work), noFolder)
  await second.host.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: opened.id })
  await second.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: opened.id, options: { cwd: work } })
  assert.deepEqual((await set(second)(work)).grant?.write, [work], 'handed its folder again, the desk holds it again')
})

/**
 * What the desk holds of the folders its caller handed a conversation (`#openedIn`, `#askedFolders`) belongs to that conversation's
 * life: one that is deleted or removed is gone, and one opened again under the same id is a new one, whose folders are the ones
 * its caller hands it then. Held on, the first folder it was ever opened in would stay the folder a grant is judged against, and a
 * folder once asked for would stay one a grant may name, for a conversation nobody asked it for.
 */
for (const ended of ['removed', 'deleted'] as const) {
  test(`a conversation that was ${ended} and is opened again works in the folders it is then handed, not in those it was handed before`, async (t) => {
    const h = await start()
    t.after(() => stop(h))
    const base = await realpath(tempDir(`grant-${ended}-`))
    const work = join(base, 'work'), asked = join(base, 'asked'), later = join(base, 'later')
    for (const folder of [work, asked, later]) await mkdir(folder)
    const at = { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(`cold-${ended}`) }
    const other = { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(`cold-${ended}-other`) }
    // Opened again by their caller, which the desk has no other record of: the folders they were handed are held in memory alone.
    for (const opened of [at, other]) await h.host.call('session/resume', { ...opened, options: { cwd: work, workspaceRoots: [asked] } })
    const set = (of: typeof at) => (...write: string[]) => h.host.call('session/grant/set', { ...of, grant: { ...NO_LIMITS, write } })
    assert.deepEqual((await set(at)(work, asked)).grant?.write, [asked, work], 'the folder it was opened in, and the folder asked for it')
    if (ended === 'removed') await h.host.call('session/remove', { ...at, removed: true })
    else await h.host.call('session/delete', at)
    await h.host.call('session/resume', { ...at, options: { cwd: later } })
    assert.deepEqual((await set(at)(later)).grant?.write, [later], 'the folder it is opened in now is the one it works in')
    await assert.rejects(set(at)(work), /Choose folders this conversation works in/)
    await assert.rejects(set(at)(asked), /Choose folders this conversation works in/)
    assert.deepEqual((await set(other)(work, asked)).grant?.write, [asked, work], 'a conversation nothing happened to keeps the folders it was handed')
  })
}

test('a conversation its agent put in another folder than the one the host asked for takes no grant that names either', async (t) => {
  const runtime = new FakeRuntime()
  const base = await realpath(tempDir('grant-misplaced-'))
  const work = join(base, 'work'), placed = join(base, 'placed')
  for (const folder of [work, placed]) await mkdir(folder)
  // The agent opens it where it likes, whatever it was asked. The host's record of the folder is the one it checked against what it
  // asked for, and this fails the check: what it asked for is no proof of where the conversation works.
  const open = runtime.createSession.bind(runtime)
  runtime.createSession = (options) => open({ ...options, cwd: placed })
  const h = await start({}, undefined, runtime)
  t.after(() => stop(h))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const set = (...write: string[]) => h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: { ...NO_LIMITS, write } })
  await assert.rejects(set(work), noFolder)
  await assert.rejects(set(placed), noFolder)
})

test('a folder a caller asked for by a relative path is no folder the conversation works in', async (t) => {
  const base = await realpath(tempDir('grant-relative-root-'))
  const work = join(base, 'work'), elsewhere = join(base, 'elsewhere')
  await mkdir(work)
  await mkdir(elsewhere)
  // Read against the host's own working folder, this spelling names `elsewhere`: it is a folder nobody gave the conversation.
  const spelled = relative(process.cwd(), elsewhere)
  assert.equal(isAbsolute(spelled), false)
  const g = await grantTo(t, { cwd: work, asked: [spelled] })
  await g.refused(elsewhere)
  assert.deepEqual(await g.stored(work), [work], 'the folder it was opened in is still its own')
})

test('a folder a caller asked for that cannot be read to its end holds nothing, however its path is spelled', async (t) => {
  const base = await realpath(tempDir('grant-dangling-'))
  const work = join(base, 'work'), outside = join(base, 'outside')
  await mkdir(join(work, 'real'), { recursive: true })
  await mkdir(outside)
  await symlink(join(work, 'nowhere'), join(work, 'dangling'))
  // Read as a string, the ".." after the link that leads nowhere is the folder above `work`, which holds `outside`; no real folder is
  // spelled this way, because the disk cannot say what lies beyond the link. It is built by hand: `join` would take the ".." out.
  const spelled = `${work}/dangling/../..`
  const g = await grantTo(t, { cwd: work, asked: [spelled] })
  await g.refused(outside)
  assert.deepEqual(await g.stored(work), [work], 'the folder it was opened in is still its own')
})

test('a folder the host gave the conversation from its project\'s links is one it works in, though no caller asked for it', async (t) => {
  const base = await realpath(tempDir('grant-project-'))
  const anchor = join(base, 'acme'), elsewhere = join(base, 'elsewhere')
  await mkdir(join(anchor, 'web', '.git'), { recursive: true })
  await mkdir(elsewhere)
  const linked = await makeRepo()
  const runtime = new FakeRuntime({ capabilities: { workspaceRoots: true } })
  // Like Codex, it reports the folders it was given, so the host can tell which of them it gave.
  runtime.echoesAtCreate = true
  const h = await start({}, undefined, runtime)
  t.after(() => stop(h))
  await h.host.call('workspace/open', { path: anchor })
  await h.host.call('workspace/repositories/set', { root: anchor, paths: [join(anchor, 'web'), linked.dir] })
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: anchor } })
  assert.deepEqual(runtime.lastCreateOptions?.workspaceRoots, [anchor, linked.dir], 'the repository outside the folder was given')
  const record = () => h.host.registry.get(FAKE_RUNTIME_ID, chat.id)
  await until(() => record()?.rootsGiven.includes(linked.dir) === true, 5_000, 'the host to judge the folder it gave')
  const grant = (...write: string[]) => h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: { ...NO_LIMITS, write } })
  assert.deepEqual((await grant(linked.dir)).grant?.write, [await realpath(linked.dir)])
  // One the agent adds beside it is the agent's word, and still no folder it was given.
  await runtime.addFolder(chat.id, elsewhere)
  await until(() => (record()?.session.settings?.workspaceRoots ?? []).includes(elsewhere), 5_000, 'the added folder, told')
  await assert.rejects(grant(elsewhere), /Choose folders this conversation works in/)
})

test('a folder named by a relative path is refused before the disk is asked, for a caller the wire\'s validator never reaches', async (t) => {
  const work = await realpath(tempDir('grant-relative-'))
  const g = await grantTo(t, { cwd: work })
  // Resolved against the host's own working folder, this names the conversation's folder exactly: only its spelling is wrong.
  const spelled = relative(process.cwd(), work)
  assert.equal(isAbsolute(spelled), false)
  await assert.rejects(g.host.call('session/grant/set', { ...g.at, grant: { ...NO_LIMITS, write: [spelled] } }), /Choose folders by their full path/)
  assert.deepEqual(await g.host.call('session/grant', g.at), noneIn(work), 'and nothing was stored')
})

test('session/grant says a grant can be changed only where session/grant/set would take it', async (t) => {
  const view = await deskWith(t, { rows: [['row-ghost', JSON.stringify(narrowed)]] })
  const ghost = { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('row-ghost') }
  assert.deepEqual(await view('row-ghost'), { grant: narrowed, source: 'person', editable: false, pending: false, dims: {} }, 'a grant stored for a conversation the desk does not hold is shown, and is not one to change')
  await assert.rejects(view.host.call('session/grant/set', { ...ghost, grant: null }), /There is no such conversation on this desk/)
  const work = await realpath(tempDir('grant-editable-'))
  const chat = await view.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  assert.equal((await view(String(chat.id))).editable, true, 'a chat the desk holds')
  const set = await view.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
  assert.equal(set.editable, true, 'and one it holds a grant of the person\'s for')
})

/** The index as the desk leaves it on disk, read beside the desk that holds it open. */
const indexOf = <T>(stateDir: string, read: (db: DatabaseSync) => T): T => {
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try { return read(db) } finally { db.close() }
}
const storedRows = (stateDir: string) => indexOf(stateDir, (db) => db.prepare('SELECT id FROM conversation_grants ORDER BY id').all().map((row) => String(row.id)))
const storedEdges = (stateDir: string) => indexOf(stateDir, (db) => db.prepare('SELECT id,parent_id FROM conversation_parents ORDER BY id').all().map((row) => `${String(row.id)}>${String(row.parent_id)}`))

test('a conversation that is deleted takes its stored grant and the helper edges it was on with it, as the helper and as the parent, and nothing of any other conversation', async (t) => {
  const stateDir = tempDir('grant-forget-')
  const desk = await deskWith(t, { stateDir })
  const work = await realpath(tempDir('grant-forget-work-'))
  const open = () => desk.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const [parent, other] = [await open(), await open()]
  const grant: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [work] }
  for (const chat of [parent, other]) await desk.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant })
  // Each reports a helper, which the agent announces afterwards, as an agent announces what it started: the edge is written when
  // the helper is reported, while nothing holds it, and the helper is a conversation the desk holds from its announcement.
  for (const [chat, helper] of [[parent, 'helper-of-parent'], [other, 'helper-of-other']] as const) {
    await desk.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, input: typed('Start a helper') })
    const turn = desk.host.registry.get(FAKE_RUNTIME_ID, chat.id)?.session.turns.at(-1)
    assert.ok(turn)
    desk.runtime.emit({
      type: 'item/completed', sessionId: chat.id, turnId: turn.id,
      item: { id: itemId(`spawn-${helper}`), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: helper }] },
    })
    await until(() => storedEdges(stateDir).some((edge) => edge.startsWith(`${helper}>`)), 5_000, 'the helper\'s edge to be written')
    await announced(desk, helper, work)
  }
  const [parentId, otherId] = [String(parent.id), String(other.id)]
  assert.deepEqual(storedRows(stateDir), [parentId, otherId].sort())
  assert.deepEqual(storedEdges(stateDir), [`helper-of-other>${otherId}`, `helper-of-parent>${parentId}`])
  await desk.host.call('session/delete', { runtime: FAKE_RUNTIME_ID, sessionId: parent.id })
  assert.deepEqual(storedRows(stateDir), ['helper-of-parent', otherId].sort(), 'the grant of the conversation that was deleted is gone, the other\'s is not, and the helper it started holds what it held, as a row of its own')
  assert.deepEqual(storedEdges(stateDir), [`helper-of-other>${otherId}`], 'the edge of the helper it started, whose parent is gone, is gone')
  assert.deepEqual(await desk('helper-of-parent'), { grant, source: 'carried', ...CLEARABLE, pending: false, dims: {} })
  await desk.host.call('session/delete', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('helper-of-other') })
  assert.deepEqual(storedEdges(stateDir), [], 'and the edge a deleted helper was on, which is the helper\'s own')
  assert.deepEqual(storedRows(stateDir), ['helper-of-parent', otherId].sort(), 'a helper that is deleted leaves its parent\'s grant alone, and its own is gone with it (it had none)')
})

/** A chat opened by an earlier run, the desk again on what `written` adds for it, and the helpers it names announced: as a desk finds what an earlier run left. */
const withHelpers = async (t: TestContext, written: (chat: string) => Written, helpers: readonly string[]) => {
  const { view, id, work } = await secondRun(t, written)
  for (const helper of helpers) await announced(view, helper, work)
  return { view, id, work, stateDir: view.stateDir }
}
const deleteChat = (view: Desk, id: string) => view.host.call('session/delete', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(id) })

test('a conversation that is deleted leaves the helpers recorded under it the limits it held, so deleting it takes none from them: they read as it did, in the view and for the gate', async (t) => {
  const { view, id, stateDir } = await withHelpers(t, (chat) => ({ rows: [[chat, JSON.stringify(narrowed)]], edges: [['helper-a', chat], ['helper-b', chat]] }), ['helper-a', 'helper-b'])
  const asked = { level: 'edit', hold: 'asked' }
  for (const helper of ['helper-a', 'helper-b']) {
    assert.deepEqual(await view(helper), seatView(narrowed, 'parent'), `${helper}: held by its parent while it is there`)
    assert.deepEqual(gateTold(view, helper), asked)
  }
  await deleteChat(view, String(id))
  for (const helper of ['helper-a', 'helper-b']) {
    assert.deepEqual(await view(helper), { grant: narrowed, source: 'carried', ...CLEARABLE, pending: false, dims: {} }, `${helper}: held to what its parent held, as a row of its own`)
    assert.deepEqual(gateTold(view, helper), asked, `${helper}: and so it is at the gate`)
  }
  assert.deepEqual(storedRows(stateDir), ['helper-a', 'helper-b'], 'the parent\'s own row is gone, and the helpers\' rows are all that is stored')
  assert.deepEqual(storedEdges(stateDir), [], 'and no edge is left on the parent')
})

test('limits a helper holds, which the desk has no folder to offer it, may be cleared: the view offers the clear, and the clear is taken (final review M8)', async (t) => {
  const { view, id, stateDir } = await withHelpers(t, (chat) => ({ rows: [[chat, JSON.stringify(narrowed)]], edges: [['helper-m8', chat]] }), ['helper-m8'])
  await deleteChat(view, String(id))
  assert.deepEqual(await view('helper-m8'), { grant: narrowed, source: 'carried', ...CLEARABLE, pending: false, dims: {} }, 'held to what its parent held, and offered the clear, with nothing to choose from')
  assert.deepEqual(gateTold(view, 'helper-m8'), { level: 'edit', hold: 'asked' })
  const cleared = await view.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('helper-m8'), grant: null })
  assert.deepEqual(cleared, { ...NONE, ...UNFOLDERED }, 'cleared: nothing holds it now, and it has no folder to offer for a new limit')
  assert.deepEqual(await view('helper-m8'), cleared)
  assert.deepEqual(gateTold(view, 'helper-m8'), null, 'and the gate holds it to nothing')
  assert.deepEqual(storedRows(stateDir), [], 'its row is gone')
})

test('a conversation that is deleted when nothing is stored anywhere leaves its helpers as they were: no row is written for them', async (t) => {
  const { view, id, stateDir } = await withHelpers(t, (chat) => ({ edges: [['helper-n', chat]] }), ['helper-n'])
  assert.deepEqual(await view('helper-n'), { ...NONE, ...UNFOLDERED })
  await deleteChat(view, String(id))
  assert.deepEqual(await view('helper-n'), { ...NONE, ...UNFOLDERED }, 'nothing held it, and nothing does')
  assert.deepEqual(gateTold(view, 'helper-n'), null)
  assert.deepEqual(storedRows(stateDir), [], 'nothing is written where there was nothing to carry')
  assert.deepEqual(storedEdges(stateDir), [])
})

test('a conversation that is deleted while its stored limits narrow nothing leaves its helpers no row either: there is nothing to carry', async (t) => {
  const { view, id, stateDir } = await withHelpers(t, (chat) => ({ rows: [[chat, JSON.stringify(NO_LIMITS)]], edges: [['helper-u', chat]] }), ['helper-u'])
  await deleteChat(view, String(id))
  assert.deepEqual(await view('helper-u'), { ...NONE, ...UNFOLDERED })
  assert.deepEqual(storedRows(stateDir), [])
})

test('a conversation that is deleted while what lies above it cannot be read leaves its helper the narrowest limits there are, not none', async (t) => {
  const work = await realpath(tempDir('grant-carry-pending-'))
  const view = await deskWith(t, { edges: [...tenAbove('p-deep'), ['kid', 'p-deep']], rows: [['above-9', JSON.stringify(narrowed)]] })
  await announced(view, 'p-deep', work)
  await announced(view, 'kid', work)
  assert.deepEqual(await view('kid'), PENDING, 'a grant stored above a chain this deep may narrow it, and cannot be read down to')
  await deleteChat(view, 'p-deep')
  assert.deepEqual(await view('kid'), { grant: UNREADABLE_GRANT, source: 'carried', ...CLEARABLE, pending: false, dims: {} }, 'what could not be read is read as the narrowest, and kept so')
  assert.deepEqual(storedRows(view.stateDir), ['above-9', 'kid'])
})

test('what deleting a conversation leaves the helpers recorded under it is audited as any carry is: once for each helper whose row was written, and not for one it left as it was (final review T4d)', async (t) => {
  const wide: CapabilityGrant = { ...NO_LIMITS, level: 'read' }
  const held: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: ['/w'] }
  const { view, id, work } = await withHelpers(t, (chat) => ({
    // `helper-none` has no row, `helper-wide` has one the parent's folders narrow, and `helper-held` has one that is already as narrow as the parent's.
    rows: [[chat, JSON.stringify(narrowed)], ['helper-wide', JSON.stringify(wide)], ['helper-held', JSON.stringify(held)]],
    edges: [['helper-none', chat], ['helper-wide', chat], ['helper-held', chat]],
  }), ['helper-none', 'helper-wide', 'helper-held'])
  const carriedLines = async () => (await view.host.call('audit/query', {})).filter((entry) => entry.kind === 'grant/set' || entry.kind === 'grant/cleared')
  assert.deepEqual(await carriedLines(), [], 'nothing was audited before: what a desk was started on is not a set')
  await deleteChat(view, String(id))
  const lines = (await carriedLines()).map((entry) => ({ sessionId: entry.sessionId, kind: entry.kind, detail: entry.detail, cwd: entry.cwd }))
  lines.sort((a, b) => String(a.sessionId).localeCompare(String(b.sessionId)))
  assert.deepEqual(lines, [
    { sessionId: 'helper-none', kind: 'grant/set', detail: 'carried', cwd: work },
    { sessionId: 'helper-wide', kind: 'grant/set', detail: 'carried', cwd: work },
  ], 'a row written for a helper is audited as a carry, with the folder the helper works in; the one left as it was, and the conversation deleted, are not')
  assert.deepEqual([(await view('helper-held')).source, (await view('helper-wide')).source], ['person', 'carried'], 'the row that was left is read as it was written, a person\'s; the one that was narrowed is a carried copy')
})

test('a helper that has limits of its own keeps the narrower of them and its parent\'s when the parent is deleted', async (t) => {
  const low: CapabilityGrant = { ...NO_LIMITS, level: 'read' }
  const folder: CapabilityGrant = { ...NO_LIMITS, write: ['/w/sub'] }
  const { view, id } = await withHelpers(t, (chat) => ({
    rows: [[chat, JSON.stringify(narrowed)], ['helper-low', JSON.stringify(low)], ['helper-folder', JSON.stringify(folder)]],
    edges: [['helper-low', chat], ['helper-folder', chat]],
  }), ['helper-low', 'helper-folder'])
  const before = { low: (await view('helper-low')).grant, folder: (await view('helper-folder')).grant }
  assert.deepEqual(before, { low: { ...NO_LIMITS, level: 'read', write: ['/w'] }, folder: { ...NO_LIMITS, level: 'edit', write: ['/w/sub'] } })
  await deleteChat(view, String(id))
  assert.deepEqual({ low: (await view('helper-low')).grant, folder: (await view('helper-folder')).grant }, before, 'each is held to what it was held to')
  assert.equal((await view('helper-low')).source, 'carried')
})

test('the helpers of a helper are left the limits it was held to, its parent\'s included, when it is deleted, and its parent keeps its own', async (t) => {
  const { view, stateDir } = await withHelpers(t, (chat) => ({ rows: [[chat, JSON.stringify(narrowed)]], edges: [['middle', chat], ['bottom', 'middle']] }), ['middle', 'bottom'])
  assert.deepEqual((await view('bottom')).grant, narrowed, 'held by the conversation two above it')
  await deleteChat(view, 'middle')
  assert.deepEqual(await view('bottom'), { grant: narrowed, source: 'carried', ...CLEARABLE, pending: false, dims: {} })
  assert.equal(storedRows(stateDir).length, 2, 'the conversation above keeps its row, and the helper has one')
})

for (const kind of ['a Seat the desk holds', 'a Seat only the ledger keeps'] as const) {
  test(`${kind}, recorded under a conversation that is deleted, keeps the limits that conversation held it to, in the view and for the gate`, async (t) => {
    const read: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: ['/w'] }
    const asked = { level: 'read', hold: 'asked' }
    const ledgered = kind === 'a Seat only the ledger keeps'
    const { view, id, work } = await secondRun(t, (chat) => ({
      rows: [[chat, JSON.stringify(read)]],
      edges: [['seat-helper', chat]],
      ...(ledgered ? { seats: [ledgerSeat('seat-helper', { grant: { ...NO_LIMITS, level: 'edit', write: ['/w', '/x'] } })] } : {}),
    }))
    if (!ledgered) await announcedSeat(view, 'seat-helper', work)
    assert.deepEqual(await view('seat-helper'), seatView(read), 'held to what its parent holds it to while the parent is there')
    assert.deepEqual(gateTold(view, 'seat-helper'), asked, 'and so at the gate')
    await deleteChat(view, String(id))
    assert.deepEqual(await view('seat-helper'), seatView(read), 'and to the same once the parent is gone: a Seat keeps what it was opened with, and is narrowed by the row it was left')
    assert.deepEqual(gateTold(view, 'seat-helper'), asked, 'at the gate too')
    assert.deepEqual(storedRows(view.stateDir), ['seat-helper'], 'the parent\'s own row is gone, and the Seat has the one it was left')
    assert.equal(indexOf(view.stateDir, (db) => db.prepare('SELECT source FROM conversation_grants WHERE id = ?').get('seat-helper')?.source), 'carried')
    assert.deepEqual(storedEdges(view.stateDir), [], 'and no edge is left on the parent')
  })
}

test('a Seat that has no row of its own reads exactly as it always did when a conversation above it is deleted: what it was opened with, and nothing is written for it', async (t) => {
  const { view, id, work } = await secondRun(t, (chat) => ({ edges: [['seat-plain', chat]] }))
  await announcedSeat(view, 'seat-plain', work)
  const opened = seatView(grantOfCeiling('edit'))
  assert.deepEqual(await view('seat-plain'), opened)
  assert.deepEqual(gateTold(view, 'seat-plain'), { level: 'edit', hold: 'held' })
  await deleteChat(view, String(id))
  assert.deepEqual(await view('seat-plain'), opened, 'a conversation above it that held nothing leaves it as it was')
  assert.deepEqual(gateTold(view, 'seat-plain'), { level: 'edit', hold: 'held' })
  assert.deepEqual(storedRows(view.stateDir), [], 'nothing to carry, so nothing is stored for it')
  assert.deepEqual(storedEdges(view.stateDir), [])
})

test('a helper an agent reports from a Seat that has a row is written down under it, as one reported from any conversation with a stored limit is, so a restart leaves it held to the Seat\'s narrower limits; one reported from a Seat that has none is not, as before', async (t) => {
  const read: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: ['/w'] }
  const desk = await deskWith(t, { rows: [['seat-limited', JSON.stringify(read)]] })
  const work = await realpath(tempDir('grant-seat-edge-'))
  for (const seat of ['seat-limited', 'seat-plain']) await announcedSeat(desk, seat, work)
  const reports = (from: string, helper: string) => desk.runtime.emit({
    type: 'item/completed', sessionId: sessionId(from), turnId: turnId('turn-1'),
    item: { id: itemId(`spawn-${helper}`), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: helper }] },
  })
  // The agent's events are taken in the order they come: once the second report is written down, the first has been dealt with.
  reports('seat-plain', 'helper-of-plain')
  reports('seat-limited', 'helper-of-limited')
  await until(() => storedEdges(desk.stateDir).length > 0, 5_000, 'the edge of the helper of the Seat that has a row to be written')
  assert.deepEqual(storedEdges(desk.stateDir), ['helper-of-limited>seat-limited'], 'only a limit that is stored is kept for a helper: the Seat with a row has one, the Seat with none does not')
})

test('a conversation held to nothing but the ceiling it was seated with leaves its helpers nothing when it is deleted: what was never stored is not written down for them, though the edge outlived the grant that was cleared', async (t) => {
  const { view, id, stateDir } = await withHelpers(t, (chat) => ({ rows: [[chat, JSON.stringify(narrowed)]], edges: [['helper-c', chat]] }), ['helper-c'])
  assert.deepEqual(await view('helper-c'), seatView(narrowed, 'parent'), 'held by what its parent stored')
  // The person clears the grant, and the edge to the helper outlives it. The conversation is then seated with a ceiling and no grant of its own.
  await view.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: id, grant: null })
  view.host.registry.seatAs(FAKE_RUNTIME_ID, id, { ...seatedAs, ceiling: { level: 'edit', hold: 'held' } })
  assert.deepEqual(await view('helper-c'), seatView(grantOfCeiling('edit'), 'parent'), 'while it is there, its helper is held to its ceiling')
  assert.deepEqual(storedRows(stateDir), [])
  assert.deepEqual(storedEdges(stateDir), [`helper-c>${String(id)}`])
  await deleteChat(view, String(id))
  assert.deepEqual(await view('helper-c'), { ...NONE, ...UNFOLDERED }, 'a ceiling nothing stored is not left to a helper: no row is written down for it')
  assert.deepEqual(gateTold(view, 'helper-c'), null)
  assert.deepEqual(storedRows(stateDir), [], 'nothing is written where nothing was stored')
  assert.deepEqual(storedEdges(stateDir), [], 'and the edge it was on is gone, as a delete takes it')
})

/** A removal as `SessionIndex.remove` leaves it, written before the desk that reads it starts: the conversation is hidden from `at` on. */
const removedAt = (stateDir: string, id: string, at: number): void => {
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    db.prepare(`INSERT INTO sessions(runtime,id,origin,cwd,created_at,updated_at,removed_at) VALUES (?,?,'imported','',0,0,?)
      ON CONFLICT(runtime,id) DO UPDATE SET origin='imported',removed_at=excluded.removed_at`).run('fake', id, at)
  } finally { db.close() }
}

/** What a removal does while its Undo window runs out on a desk that is running: the window's end is reached, and the sweep that follows it has run. */
const windowEnds = async (t: TestContext, view: Desk, id: string): Promise<void> => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  try {
    await view.host.call('session/remove', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(id), removed: true })
    t.mock.timers.tick(8_000)
    await new Promise((resolve) => setImmediate(resolve))
  } finally { t.mock.timers.reset() }
}

test('a removal whose Undo window has ended keeps what the conversation stored, and the helpers recorded under it stay held by it: only a delete forgets them, so a conversation opened again after its window has its own limits', async (t) => {
  const { view, id, stateDir } = await withHelpers(t, (chat) => ({
    rows: [[chat, JSON.stringify(narrowed)], ['active-chat', JSON.stringify(narrowed)]],
    edges: [['helper-a', chat], ['helper-b', chat], ['helper-o', 'active-chat']],
  }), ['helper-a', 'helper-b', 'helper-o'])
  const chat = String(id)
  await windowEnds(t, view, chat)
  assert.deepEqual(storedRows(stateDir), ['active-chat', chat].sort(), 'the window has ended, and a removal is not a delete: it keeps its grant')
  assert.deepEqual(storedEdges(stateDir), [`helper-a>${chat}`, `helper-b>${chat}`, 'helper-o>active-chat'], 'and the edges of the helpers it started')
  for (const helper of ['helper-a', 'helper-b']) {
    assert.deepEqual(await view(helper), seatView(narrowed, 'parent'), `${helper}: held by its parent still`)
    assert.deepEqual(gateTold(view, helper), { level: 'edit', hold: 'asked' }, `${helper}: and so at the gate`)
  }
  // It is opened again after its window, as a removal can be at any time: it is held to the limits it stored.
  await view.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: id })
  const reopened = await view(chat)
  assert.equal(reopened.source, 'person')
  assert.deepEqual(reopened.grant, narrowed, 'the conversation reads its own row')
  assert.deepEqual(gateTold(view, chat), { level: 'edit', hold: 'asked' })
  for (const helper of ['helper-a', 'helper-b']) assert.deepEqual(await view(helper), seatView(narrowed, 'parent'), `${helper}: and its helper still reads its parent's limits`)
  assert.deepEqual(await view('helper-o'), seatView(narrowed, 'parent'), 'as a helper of a conversation that was not removed does')
})

test('a desk started after a removal\'s Undo window ended keeps what the conversation stored, as one started inside it does, and the removal has its limits when it is opened again', async (t) => {
  const stateDir = tempDir('grant-removed-launch-')
  removedAt(stateDir, 'gone-chat', Date.now() - 60_000)
  removedAt(stateDir, 'kept-chat', Date.now() - 1_000)
  removedAt(stateDir, 'gone-helper', Date.now() - 60_000)
  const desk = await deskWith(t, {
    stateDir,
    rows: [['gone-chat', JSON.stringify(narrowed)], ['kept-chat', JSON.stringify(narrowed)], ['active-chat', JSON.stringify(narrowed)]],
    edges: [['helper-a', 'gone-chat'], ['helper-k', 'kept-chat'], ['helper-o', 'active-chat'], ['gone-helper', 'active-chat']],
  })
  assert.deepEqual(storedRows(stateDir), ['active-chat', 'gone-chat', 'kept-chat'], 'a removal keeps its grant, whether its window has ended or not')
  assert.deepEqual(storedEdges(stateDir), ['gone-helper>active-chat', 'helper-a>gone-chat', 'helper-k>kept-chat', 'helper-o>active-chat'], 'and the edges of its helpers, and the edge of one that is itself a removal')
  const work = await realpath(tempDir('grant-removed-launch-work-'))
  await announced(desk, 'helper-a', work)
  assert.deepEqual(await desk('helper-a'), seatView(narrowed, 'parent'), 'the helper of a removal whose window ended is held by it still')
  await desk.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('gone-chat'), options: { cwd: work } })
  const reopened = await desk('gone-chat')
  assert.equal(reopened.source, 'person')
  assert.deepEqual(reopened.grant, narrowed, 'the removal reads its own row when it is opened again')
  assert.deepEqual(await desk('helper-a'), seatView(narrowed, 'parent'))
})

test('a conversation that is deleted after it was removed and its window ended, whether or not it was opened again in between, leaves its helpers the limits it held: the delete is what forgets, and nothing before it does', async (t) => {
  for (const how of ['while it is removed', 'after it was opened again'] as const) {
    const { view, id, stateDir } = await withHelpers(t, (chat) => ({ rows: [[chat, JSON.stringify(narrowed)]], edges: [['helper-a', chat], ['helper-b', chat]] }), ['helper-a', 'helper-b'])
    const chat = String(id)
    await windowEnds(t, view, chat)
    if (how === 'after it was opened again') await view.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: id })
    assert.deepEqual(storedRows(stateDir), [chat], `${how}: its grant is stored until it is deleted`)
    await deleteChat(view, chat)
    assert.deepEqual(storedRows(stateDir), ['helper-a', 'helper-b'], `${how}: the delete forgets its grant, and the helpers it started hold what it held, as rows of their own`)
    assert.deepEqual(storedEdges(stateDir), [], `${how}: and no edge is left on it`)
    for (const helper of ['helper-a', 'helper-b']) {
      assert.deepEqual(await view(helper), { grant: narrowed, source: 'carried', ...CLEARABLE, pending: false, dims: {} }, `${how}: ${helper} is held to what its parent held`)
      assert.deepEqual(gateTold(view, helper), { level: 'edit', hold: 'asked' }, `${how}: and so at the gate`)
    }
  }
})

/** The settings events a window has been told of a conversation, in the order it was told them. */
const settingsTold = (client: Client, id: string) =>
  client.events.filter((event): event is Extract<AgentEvent, { type: 'session/settings' }> => event.type === 'session/settings' && event.sessionId === sessionId(id))

test('a window that shows a helper is told the limits it is held to once the conversation it started under is deleted: they are the ones it was left, and their source is no longer its parent; a helper the desk holds no handle for has no window to tell', async (t) => {
  const { view, id, work } = await withHelpers(t, (chat) => ({ rows: [[chat, JSON.stringify(narrowed)]], edges: [['helper-a', chat], ['helper-x', chat]] }), ['helper-a'])
  // The helper is open on this desk, as one a window shows is: the desk holds a handle for it.
  await view.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('helper-a'), options: { cwd: work } })
  const client = await Client.connect(view.server)
  t.after(() => client.close())
  assert.equal((await view('helper-a')).source, 'parent', 'held by its parent while it is there')
  assert.equal((await view('helper-x')).source, 'parent', 'as is one the desk holds no handle for')
  const before = settingsTold(client, 'helper-a').length
  await deleteChat(view, String(id))
  assert.deepEqual(await view('helper-x'), { grant: narrowed, source: 'carried', editable: false, pending: false, dims: {} }, 'a helper the desk holds no handle for is held to what it was left all the same')
  await until(() => settingsTold(client, 'helper-a').length > before, 5_000, 'the window to be told what the helper is held to now')
  assert.equal(settingsTold(client, 'helper-a').at(-1)?.settings.grant?.source, 'carried', 'it is held to what it was left')
  assert.deepEqual(settingsTold(client, 'helper-a').at(-1)?.settings.grant?.grant, narrowed)
  assert.equal(settingsTold(client, 'helper-x').length, 0, 'and a helper the desk holds no handle for has no window to tell')
})

test('a window that shows a helper is told it is held to nothing once what it was held to by its parent is not written down for it: a ceiling is not carried', async (t) => {
  const { view, id, work } = await withHelpers(t, (chat) => ({ rows: [[chat, JSON.stringify(narrowed)]], edges: [['helper-c', chat]] }), ['helper-c'])
  await view.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('helper-c'), options: { cwd: work } })
  const client = await Client.connect(view.server)
  t.after(() => client.close())
  await view.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: id, grant: null })
  view.host.registry.seatAs(FAKE_RUNTIME_ID, id, { ...seatedAs, ceiling: { level: 'edit', hold: 'held' } })
  assert.deepEqual(await view('helper-c'), seatView(grantOfCeiling('edit'), 'parent'), 'while it is there, its helper is held to its ceiling')
  const before = settingsTold(client, 'helper-c').length
  await deleteChat(view, String(id))
  assert.deepEqual(await view('helper-c'), noneIn(work), 'nothing was left to it')
  await until(() => settingsTold(client, 'helper-c').length > before, 5_000, 'the window to be told the helper is held to nothing now')
  assert.equal(settingsTold(client, 'helper-c').at(-1)?.settings.grant, undefined)
})

test('a deleted conversation stops making the conversations recorded under a place nothing holds pending; one that is only removed does not, because it can be opened again with its limits', async (t) => {
  for (const how of ['removed', 'deleted'] as const) {
    // A helper recorded under a conversation nothing holds: what started it is not known to be live or not, so it is pending
    // wherever its runtime stores a grant, and none only when nothing is stored.
    const desk = await deskWith(t, { edges: [['ghost-helper', 'ghost-parent']] })
    const work = await realpath(tempDir(`grant-${how}-stored-`))
    const chat = await desk.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
    const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
    await desk.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
    assert.deepEqual(await desk('ghost-helper'), PENDING, `${how}: a grant is stored in the runtime, and what lies above this helper may hold it`)
    if (how === 'removed') await desk.host.call('session/remove', { ...at, removed: true })
    else await desk.host.call('session/delete', at)
    if (how === 'deleted') {
      assert.deepEqual(await desk('ghost-helper'), UNHELD, 'what a conversation that is gone stored is not stored any more')
      continue
    }
    assert.deepEqual(await desk('ghost-helper'), PENDING, 'a removed conversation can still be opened again, so what it stored stays stored')
    await desk.host.call('session/remove', { ...at, removed: false })
    assert.equal((await desk(String(chat.id))).source, 'person', 'and it comes back with the grant it had')
  }
})

test('a Seat the desk let go carries a grant nobody is held to any more: it stops making the conversations recorded under a place nothing holds pending, and its own conversation keeps the limits it was opened with', async (t) => {
  const under: ReadonlyArray<readonly [string, string]> = [['ghost-helper', 'ghost-parent']]
  const open = await deskWith(t, { edges: under, seats: [ledgerSeat('flow-narrowed', { grant: narrowed })] })
  assert.deepEqual(await open('ghost-helper'), PENDING, 'a Seat that carries a grant is a grant stored in the runtime')
  const closed = await deskWith(t, { edges: under, seats: [ledgerSeat('flow-narrowed', { grant: narrowed })], closings: ['flow-narrowed'] })
  assert.deepEqual(await closed('ghost-helper'), UNHELD, 'a Seat the desk let go is history')
  assert.deepEqual(await closed('flow-narrowed'), seatView(narrowed), 'and the conversation it was opened on is held to it as ever')
  // Its conversation is live and held to what it carried all the same, and that is no grant stored here: it makes nothing pending, as it did not.
  const live = await deskWith(t, { seats: [ledgerSeat('fake-session-1', { grant: narrowed })], closings: ['fake-session-1'] })
  const work = await realpath(tempDir('grant-let-go-live-'))
  const chat = await live.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  assert.equal(String(chat.id), 'fake-session-1', 'the premise: the conversation is the one the ledger holds a closed Seat line for')
  live.host.registry.seatAs(FAKE_RUNTIME_ID, chat.id, { ...seatedAs, ceiling: { level: 'edit', hold: 'held' }, grant: narrowed })
  assert.equal((await live(String(chat.id))).source, 'seat', 'the premise: it is held to the grant its Seat carried')
  assert.deepEqual(await live('ghost-1'), UNHELD, 'and a conversation nobody placed is none')
})

test('a Seat the desk held and passed over carries no grant any more: its record is out of the registry, and what it carried stops making the conversations recorded under a place nothing holds pending', async (t) => {
  const desk = await deskWith(t, { edges: [['ghost-helper', 'ghost-parent']] })
  const work = await realpath(tempDir('grant-passed-over-'))
  await announcedSeat(desk, 'seat-passed-over', work, { grant: narrowed })
  assert.deepEqual(await desk('ghost-helper'), PENDING, 'a Seat the registry holds with a grant is a grant stored in the runtime')
  // What `#discardSeat` does to a conversation the seating opened and passed over.
  desk.host.registry.delete(FAKE_RUNTIME_ID, sessionId('seat-passed-over'))
  assert.deepEqual(await desk('ghost-helper'), UNHELD)
})

/** The three checks the Git plugin's `pr_merge` asks of the host before it merges, reached where the forge plane keeps its port. */
const mergeChecksOf = (desk: Desk) => (desk.host.forgePlane as unknown as { readonly port: Required<Pick<ForgePort, 'mergeFence' | 'mergeAuthority' | 'mergeStep'>> }).port
const MERGE_TARGET = { repository: 'acme/widgets', number: 7, head: 'a'.repeat(40) }
const MERGE_BINDING = { ...MERGE_TARGET, baseRef: 'main', baseTip: 'b'.repeat(40) }

test('a merge step is not admitted to a Seat or a Flow seat held at merge while what lies above it cannot be read: a merge cannot be taken back, and a grant above it may narrow it', async (t) => {
  const work = await realpath(tempDir('grant-merge-'))
  for (const kind of ['an Agent Seat', 'a Flow seat'] as const) {
    // The merger's chain runs into a conversation nothing holds, which a grant stored elsewhere in the runtime may sit above.
    const desk = await deskWith(t, {
      seats: [ledgerSeat('merger-1', { board: 'room-1', ceiling: { level: 'merge', hold: 'asked' }, standing: { kind: 'ceiling', level: 'merge' } })],
      edges: [['merger-1', 'ghost-parent']],
    })
    if (kind === 'an Agent Seat') await announcedSeat(desk, 'merger-1', work, { ceiling: { level: 'merge', hold: 'held' } })
    else await announced(desk, 'merger-1', work)
    const chat = await desk.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
    const store = (grant: CapabilityGrant | null) => desk.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant })
    // What the Flow side says of the merger, which is no part of what these checks decide: the card is its own, and a merge step.
    const team = desk.host.teamPlane as unknown as Record<string, unknown>
    const flows = desk.host.flowsPlane as unknown as Record<string, unknown>
    const seatOf = desk.host.flowsPlane.seatOf.bind(desk.host.flowsPlane)
    let asked = 0
    team['stateFor'] = () => ({ intents: [{ id: 1, state: 'claimed', claim: { runtime: FAKE_RUNTIME_ID, sessionId: 'merger-1' } }] })
    flows['isMergeStep'] = () => true
    flows['isGuardedMergeStep'] = () => true
    flows['mergeAuthority'] = async () => { asked += 1; return MERGE_BINDING }
    if (kind === 'a Flow seat') flows['seatOf'] = (runtime: string, id: string) => (id === 'merger-1' ? { permission: 'merge' } as unknown as FlowSeatRecord : seatOf(runtime, id))
    try {
      const checks = mergeChecksOf(desk)
      const scope = { runtime: FAKE_RUNTIME_ID, sessionId: 'merger-1' }
      const decided = async () => ({ fence: checks.mergeFence(scope, MERGE_TARGET), authority: await checks.mergeAuthority(scope, MERGE_TARGET), step: checks.mergeStep(scope, MERGE_TARGET) })
      // Nothing is stored anywhere in the runtime, so nothing above the merger can narrow it: it is held at merge, and admitted.
      const before = await decided()
      assert.equal(typeof before.fence, 'string', `${kind}: the fence is the merger's own`)
      assert.deepEqual(before.authority, MERGE_BINDING, `${kind}: its authority`)
      assert.equal(before.step, true, `${kind}: its step`)
      assert.equal(asked, 1)
      // A grant is stored: what lies above the merger can no longer be read, so nothing is said of it, and it is no merger.
      await store({ ...NO_LIMITS, level: 'edit', write: [work] })
      assert.deepEqual(await desk('merger-1'), PENDING, `${kind}: its resolution is pending`)
      assert.deepEqual(await decided(), { fence: null, authority: null, step: false }, `${kind}: all three checks refuse it`)
      assert.equal(asked, 1, `${kind}: the engine is not asked for the authority of a merger that is not held at merge`)
      // Read again once nothing is stored: the same merger is admitted, so it was what lies above it that refused it.
      await store(null)
      assert.equal((await decided()).step, true, `${kind}: admitted again`)
      // And one that becomes pending while its authority is being read is refused when it is answered: the authority is taken from the engine, which
      // is awaited, and what the merger is held to is read once more after it.
      flows['mergeAuthority'] = async () => { asked += 1; await store({ ...NO_LIMITS, level: 'edit', write: [work] }); return MERGE_BINDING }
      assert.equal(await checks.mergeAuthority(scope, MERGE_TARGET), null, `${kind}: a merger that stopped being held at merge while its authority was read is not given it`)
    } finally {
      for (const name of ['stateFor']) delete team[name]
      for (const name of ['isMergeStep', 'isGuardedMergeStep', 'mergeAuthority', 'seatOf']) delete flows[name]
    }
  }
})
