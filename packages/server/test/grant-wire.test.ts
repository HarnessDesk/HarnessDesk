import assert from 'node:assert/strict'
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { NO_LIMITS, UNREADABLE_GRANT, itemId, sessionId, type AgentEvent, type CapabilityGrant, type GrantView, type UserContent } from '@harnessdesk/protocol'

import { EvidenceStore } from '../src/evidence/store.js'
import { openSessionDatabase } from '../src/session-database.js'
import { FakeRuntime, FAKE_RUNTIME_ID } from './fixtures/fake-runtime.js'
import { Client, halt, start, stop, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const typed = (text: string): UserContent[] => [{ type: 'text', text }]
const NONE: GrantView = { grant: null, source: 'none', editable: true, pending: false, dims: {} }

test('a chat with no grant reads as none, and a grant set on it is stored, audited and laid over its settings', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-work-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  assert.deepEqual(await h.host.call('session/grant', at), NONE)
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
  assert.deepEqual(await h.host.call('session/grant/set', { ...at, grant: null }), NONE)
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
  const target = await realpath(tempDir('grant-target-'))
  const links = await realpath(tempDir('grant-links-'))
  await mkdir(join(work, 'sub'))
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
  assert.deepEqual(await h.host.call('session/grant', at), NONE, 'and sets nothing')
  const view = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
  for (const patch of [{ grant: null }, { grant: forged }]) await client.call('session/settings', { ...at, patch })
  assert.equal(live().grant, undefined)
  assert.deepEqual(await h.host.call('session/grant', at), view, 'a patch neither clears a grant nor replaces it')
})

const HOST_ONLY = { narrowed: true, grant: { ...NO_LIMITS, write: [] } }
const handedOf = (options: object | null) => Object.keys(options ?? {}).filter((name) => name === 'narrowed' || name === 'grant')

test('options only the host sets are dropped before a runtime sees them, on create, resume and fork, for a caller below the wire', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-options-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work, ...HOST_ONLY } as never })
  assert.ok(h.runtime.lastCreateOptions, 'the runtime was handed the creation')
  assert.deepEqual(handedOf(h.runtime.lastCreateOptions), [], 'create')
  await h.host.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  await h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, options: { cwd: work, ...HOST_ONLY } as never })
  assert.ok(h.runtime.lastResumeOptions, 'the runtime was handed the reopening')
  assert.deepEqual(handedOf(h.runtime.lastResumeOptions), [], 'resume, an agent that coordinates its reopenings')
  await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, options: { cwd: work, ...HOST_ONLY } as never })
  assert.ok(h.runtime.lastForkOptions, 'the runtime was handed the fork')
  assert.deepEqual(handedOf(h.runtime.lastForkOptions), [], 'fork')
})

test('options only the host sets are dropped on a resume too when the agent does not coordinate its reopenings', async (t) => {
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
  assert.deepEqual(handedOf(runtime.lastResumeOptions), [])
})

const narrowed: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: ['/w'] }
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

/** A desk started on what was already written: the ledger's Seats, the helpers' parent edges and the stored grant rows. */
const deskWith = async (t: TestContext, stored: {
  readonly seats?: ReadonlyArray<ReturnType<typeof ledgerSeat>>
  readonly edges?: ReadonlyArray<readonly [child: string, parent: string]>
  readonly rows?: ReadonlyArray<readonly [id: string, body: string]>
}) => {
  const stateDir = tempDir('grant-desk-')
  if (stored.seats?.length) await new EvidenceStore(join(stateDir, 'evidence')).append('/work/repo', 'seats', [...stored.seats])
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    for (const [child, parent] of stored.edges ?? []) db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run('fake', child, 'fake', parent)
    for (const [id, body] of stored.rows ?? []) db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run('fake', id, body, 'person', 0)
  } finally { db.close() }
  const h = await start({}, stateDir)
  t.after(() => stop(h))
  return (id: string) => h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(id) })
}
const seatView = (grant: CapabilityGrant, source: GrantView['source'] = 'seat'): GrantView => ({ grant, source, editable: false, pending: false, dims: {} })

test('a Seat no Agent holds still has the grant its ledger line says, read as written: an unreadable one is the narrowest, only an absent one is none', async (t) => {
  const view = await deskWith(t, {
    seats: [
      ledgerSeat('flow-narrowed', { grant: narrowed }),
      ledgerSeat('flow-null', { grant: null }),
      ledgerSeat('flow-damaged', { grant: { v: 9 } }),
      ledgerSeat('flow-plain'),
      ledgerSeat('flow-restored', { grant: narrowed, restored: { at: 1 } }),
    ],
  })
  assert.deepEqual(await view('flow-narrowed'), seatView(narrowed))
  assert.deepEqual(await view('flow-null'), seatView(UNREADABLE_GRANT), 'a null grant is a damaged one, not an absent one')
  assert.deepEqual(await view('flow-damaged'), seatView(UNREADABLE_GRANT))
  assert.deepEqual(await view('flow-plain'), NONE, 'a Seat with a ceiling and no grant reads as it always did')
  assert.deepEqual(await view('flow-restored'), NONE, 'a Seat a backup brought is history, and limits nothing')
})

test('a helper is held by whatever its parent has stored, and by nothing only when its parent never had anything', async (t) => {
  const view = await deskWith(t, {
    seats: [ledgerSeat('flow-narrowed', { grant: narrowed })],
    edges: [['under-seat', 'flow-narrowed'], ['under-damaged', 'row-damaged'], ['under-nothing', 'row-nothing']],
    rows: [['row-damaged', 'not json']],
  })
  assert.deepEqual(await view('under-seat'), seatView(narrowed, 'parent'), 'a parent that is a Seat with a grant')
  assert.deepEqual(await view('under-damaged'), seatView(UNREADABLE_GRANT, 'parent'), 'a parent whose stored grant cannot be read')
  assert.deepEqual(await view('under-nothing'), NONE, 'a parent with no row and no Seat grant')
})
