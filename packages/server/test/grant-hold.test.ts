import assert from 'node:assert/strict'
import fsPromises, { realpath } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { CONSULT_GRANT, NO_LIMITS, UNREADABLE_GRANT, grantOfCeiling, sessionId, type AgentSession, type CapabilityGrant, type ConfigOption, type GrantControl, type OptionValue, type RuntimeInfo, type SeatCeiling, type SessionId, type SessionOptions, type WriteRootsReadback } from '@harnessdesk/protocol'

import { firstUnheld, holdGrant, setAndReadBack } from '../src/ceilings/hold.js'
import { HeldRefusal, NOT_HELD, keepHeldSeat } from '../src/ceilings/held-seat.js'
import { EvidenceStore } from '../src/evidence/store.js'
import { openSessionDatabase } from '../src/session-database.js'
import { Client, start, stop, until, type Harness } from './fixtures/harness.js'
import { HOLD_CEILINGS, HoldFake, HoldSession } from './fixtures/hold-runtime.js'
import { tempDir } from './scratch.js'

const CONTROL: GrantControl = {
  settings: [{ option: 'sandbox', value: 'workspace' }],
  how: 'Workspace sandbox',
  includesCwd: true,
  folderOff: 'Turning this off removes this folder for this agent.',
}

const session = (readback: WriteRootsReadback | 'throws' | 'absent', habit: 'takes' | 'settlesElsewhere' | 'refuses' = 'takes') => {
  let sandbox = 'full'
  const options = (): ConfigOption[] => [{
    type: 'select', id: 'sandbox', label: 'Sandbox', currentValue: sandbox,
    choices: [{ value: 'read-only', label: 'Read only' }, { value: 'workspace', label: 'Workspace' }, { value: 'full', label: 'Full access' }],
  }]
  const setOption = async (_id: string, value: OptionValue) => {
    if (habit === 'refuses') throw new Error('a managed configuration forbids it')
    sandbox = habit === 'settlesElsewhere' ? 'full' : String(value)
  }
  if (readback === 'absent') return { options, setOption }
  return {
    options, setOption,
    writeRoots: async (): Promise<WriteRootsReadback> => {
      if (readback === 'throws') throw new Error('a write readback was asked for')
      return readback
    },
  }
}
const writes = (...paths: string[]): CapabilityGrant => ({ ...NO_LIMITS, write: paths })
const roots = (over: Partial<WriteRootsReadback> = {}): WriteRootsReadback => ({ roots: ['/w'], temporary: true, helpers: 'none', why: null, ...over })
const sandboxOf = (held: { options(): readonly ConfigOption[] }): string => String(held.options()[0]?.currentValue)

test('a consult holds its read level and is never asked to read back a write list (R2-1)', async () => {
  const hold = await holdGrant(session('throws'), CONSULT_GRANT, { ceiling: HOLD_CEILINGS.read, write: CONTROL }, '/w')
  assert.equal(hold.level?.ceiling.hold, 'held')
  assert.equal(hold.write, null)
  assert.equal(firstUnheld(hold), null)
})

test('a grant that narrows no folders is not asked about them, whatever its level is', async () => {
  const hold = await holdGrant(session('throws'), { ...NO_LIMITS, level: 'edit' }, { ceiling: HOLD_CEILINGS.edit, write: CONTROL }, '/w')
  assert.equal(hold.level?.ceiling.hold, 'held')
  assert.equal(hold.write, null)
  assert.equal(firstUnheld(hold), null)
  assert.deepEqual(await holdGrant(session('throws'), NO_LIMITS, { ceiling: HOLD_CEILINGS.edit, write: CONTROL }, '/w'), { level: null, write: null })
})

test('a write list is held only when every folder the runtime reports lies inside it', async () => {
  assert.deepEqual((await holdGrant(session(roots()), writes('/w'), { write: CONTROL }, '/w')).write,
    { hold: 'held', how: 'Workspace sandbox', why: null, temporary: true })
  assert.deepEqual((await holdGrant(session(roots({ roots: ['/w', '/elsewhere'] })), writes('/w'), { write: CONTROL }, '/w')).write,
    { hold: 'asked', how: null, why: 'It may also change /elsewhere.' })
  assert.equal((await holdGrant(session(roots({ why: 'A permission profile is active.' })), writes('/w'), { write: CONTROL }, '/w')).write?.why,
    'A permission profile is active.')
  assert.equal((await holdGrant(session(roots({ helpers: 'unknown' })), writes('/w'), { write: CONTROL }, '/w')).write?.why,
    'Helpers this agent starts may not keep these folders.')
  assert.equal((await holdGrant(session('absent'), writes('/w'), { write: CONTROL }, '/w')).write?.why,
    'This agent does not say which folders it may change.')
  assert.equal((await holdGrant(session(roots()), writes('/w'), {}, '/w')).write?.why,
    'This agent is told its folders, and nothing reads them back.')
  assert.equal((await holdGrant(session(roots()), writes('/x'), { write: CONTROL }, '/w')).write?.why,
    'The folder this agent works in is not one it may change.')
  assert.equal((await holdGrant(session(roots(), 'settlesElsewhere'), writes('/w'), { write: CONTROL }, '/w')).write?.why,
    'Sandbox reads back as Full access, not Workspace')
})

test('firstUnheld names the first dimension that is only asked', async () => {
  const hold = await holdGrant(session(roots({ roots: ['/w', '/x'] })), { ...writes('/w'), level: 'edit' }, { ceiling: HOLD_CEILINGS.edit, write: CONTROL }, '/w')
  assert.deepEqual(firstUnheld(hold), { dim: 'write', why: 'It may also change /x.' })
})

test('a held read level bars every write, so a write list under it is held without a write readback', async () => {
  const hold = await holdGrant(session('throws'), { ...writes('/w'), level: 'read' }, { ceiling: HOLD_CEILINGS.read, write: CONTROL }, '/w')
  assert.deepEqual(hold.write, { hold: 'held', how: 'Read-only sandbox', why: null })
})

test('a Seat whose grant is not held everywhere is refused and closed, and the refusal says why', async () => {
  let closed = false
  await assert.rejects(keepHeldSeat({
    open: async () => 'seat',
    ceiling: () => ({ level: 'edit', hold: 'held' }),
    unheld: () => 'It may also change /x.',
    close: async () => { closed = true },
    keep: async () => assert.fail('kept'),
  }, 'edit'), (error: unknown) => error instanceof HeldRefusal && /It may also change \/x\./.test(error.message))
  assert.equal(closed, true)
})

test('through the host: a chat grant reports how each narrowed dimension is held', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  const read = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  assert.equal(read.dims.level?.hold, 'held')
  const listed = await h.host.call('session/grant/set', { ...at, grant: writes(work) })
  assert.deepEqual(listed.dims.write, { hold: 'asked', how: null, why: 'This agent is told its folders, and nothing reads them back.' })
})

test('through the host: with "refuse" for watched chats, limits that cannot be held are not set', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  await h.host.call('app/state/set', { patch: { unheldCeilings: { watched: 'refuse' } } })
  const work = await realpath(tempDir('grant-refuse-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: writes(work) }), /cannot hold these limits here/)
  assert.equal((await h.host.call('session/grant', at)).source, 'none')
})

// ---------------------------------------------------------------------------------- pins the plan's tests leave open

test('setAndReadBack says nothing when every setting takes, and otherwise what did not, in the words a ceiling has always used', async () => {
  const setting = [{ option: 'sandbox', value: 'workspace' }]
  assert.equal(await setAndReadBack(session('absent'), setting), null)
  assert.equal(await setAndReadBack(session('absent', 'settlesElsewhere'), setting), 'Sandbox reads back as Full access, not Workspace')
  assert.equal(await setAndReadBack(session('absent', 'refuses'), setting), 'Sandbox could not be set to Workspace: a managed configuration forbids it')
  assert.equal(await setAndReadBack(session('absent'), [{ option: 'network', value: true }]), 'network is not a control this conversation reports any more')
})

test('a write list a runtime holds must be read back as lying inside it, from a runtime that says so, and in no other case', async () => {
  const ask = async (readback: Parameters<typeof session>[0], allowed: string[], cwd = '/w', control: GrantControl = CONTROL, habit?: Parameters<typeof session>[1]) =>
    (await holdGrant(session(readback, habit), writes(...allowed), { write: control }, cwd)).write
  assert.deepEqual(await ask('throws', ['/w']), { hold: 'asked', how: null, why: 'Its folders could not be read back: a write readback was asked for' })
  assert.deepEqual(await ask(roots(), ['/w'], '/w', CONTROL, 'refuses'), { hold: 'asked', how: null, why: 'Sandbox could not be set to Workspace: a managed configuration forbids it' })
  // `kept` is the runtime's proof that helpers keep the folders; `temporary: false` is said as it is.
  assert.deepEqual(await ask(roots({ helpers: 'kept', temporary: false }), ['/w']), { hold: 'held', how: 'Workspace sandbox', why: null, temporary: false })
  // A folder inside one it may change is inside it, and a lookalike name is not: the direction of the comparison is the point.
  assert.equal((await ask(roots({ roots: ['/w/sub'] }), ['/w']))?.hold, 'held')
  assert.equal((await ask(roots({ roots: ['/wx'] }), ['/w']))?.why, 'It may also change /wx.')
  // The folder it works in may lie inside a folder it may change; and a list its runtime does not add the folder to is judged by what is read back alone.
  assert.equal((await ask(roots(), ['/w'], '/w/sub'))?.hold, 'held')
  assert.equal((await ask(roots({ roots: ['/x'] }), ['/x'], '/w', { ...CONTROL, includesCwd: false }))?.hold, 'held')
})

test('a held read level is not given the write control on top of it: the sandbox it was read back at stays', async () => {
  const held = session('throws')
  await holdGrant(held, { ...writes('/w'), level: 'read' }, { ceiling: HOLD_CEILINGS.read, write: CONTROL }, '/w')
  assert.equal(sandboxOf(held), 'read-only')
})

test('a read level that is only asked bars no write: the folders are judged by what their runtime reads back', async () => {
  const asked = await holdGrant(session(roots({ roots: ['/w', '/x'] })), { ...writes('/w'), level: 'read' }, { write: CONTROL }, '/w')
  assert.equal(asked.level?.ceiling.hold, 'asked')
  assert.equal(asked.write?.why, 'It may also change /x.')
  const taken = await holdGrant(session(roots()), { ...writes('/w'), level: 'read' }, { write: CONTROL }, '/w')
  assert.equal(taken.level?.ceiling.hold, 'asked')
  assert.equal(taken.write?.hold, 'held')
})

test('a level its runtime has no control for is only asked, and the folders are held on their own proof', async () => {
  const hold = await holdGrant(session(roots()), { ...writes('/w'), level: 'edit' }, { write: CONTROL }, '/w')
  assert.deepEqual(hold.level, { ceiling: { level: 'edit', hold: 'asked' }, how: null, why: null })
  assert.equal(hold.write?.hold, 'held')
})

test('the level is named before the folders when neither is held, and a hold with nothing asked names nothing', async () => {
  const both = await holdGrant(session(roots({ roots: ['/w', '/x'] })), { ...writes('/w'), level: 'edit' }, { write: CONTROL }, '/w')
  assert.deepEqual(firstUnheld(both), { dim: 'level', why: 'Its level is only asked of it.' })
  assert.deepEqual(firstUnheld({ level: null, write: { hold: 'asked', how: null, why: null } }), { dim: 'write', why: 'Its folders are only asked of it.' })
  assert.equal(firstUnheld({ level: null, write: null }), null)
  assert.equal(firstUnheld(await holdGrant(session(roots()), { ...writes('/w'), level: 'edit' }, { ceiling: HOLD_CEILINGS.edit, write: CONTROL }, '/w')), null)
})

test('a Seat is kept when its grant is held everywhere, refused for its level before its folders, and the refusal keeps both what it was and why', async () => {
  const port = (over: { ceiling?: SeatCeiling | null; unheld?: () => string | null }) => {
    const calls = { closed: 0, kept: 0, asked: 0 }
    return {
      calls,
      port: {
        open: async () => 'seat',
        ceiling: () => over.ceiling === undefined ? { level: 'edit' as const, hold: 'held' as const } : over.ceiling,
        ...(over.unheld ? { unheld: () => { calls.asked += 1; return over.unheld!() } } : {}),
        close: async () => { calls.closed += 1 },
        keep: async () => { calls.kept += 1 },
      },
    }
  }
  const kept = port({ unheld: () => null })
  assert.equal(await keepHeldSeat(kept.port, 'edit'), 'seat')
  assert.deepEqual(kept.calls, { closed: 0, kept: 1, asked: 1 })
  const plain = port({})
  assert.equal(await keepHeldSeat(plain.port, 'edit'), 'seat')
  assert.deepEqual(plain.calls, { closed: 0, kept: 1, asked: 0 }, 'a Seat with no grant has nothing to ask')
  const level = port({ ceiling: { level: 'edit', hold: 'asked' }, unheld: () => 'It may also change /x.' })
  await assert.rejects(keepHeldSeat(level.port, 'edit'), (error: unknown) => error instanceof HeldRefusal && error.message === NOT_HELD && error.why === null)
  assert.deepEqual(level.calls, { closed: 1, kept: 0, asked: 0 }, 'the level is judged first, and the folders are not asked after it failed')
  const folders = port({ unheld: () => 'It may also change /x.' })
  await assert.rejects(keepHeldSeat(folders.port, 'edit'), (error: unknown) =>
    error instanceof HeldRefusal && error.why === 'It may also change /x.' && error.actual?.level === 'edit' && error.actual.hold === 'held')
})

// -------------------------------------------------------------------------------------------- through the host, more

/** A runtime that hands an open of a conversation it has no handle for a handle of its own, as an agent that has restarted does. */
class RootsSession extends HoldSession {
  /** What this handle says of the folders it may change. */
  reading: WriteRootsReadback = roots()
  writeRoots = async (): Promise<WriteRootsReadback> => this.reading

  /** When set, the first read of the options after the sandbox is set throws, once: an agent whose answer cannot be read. */
  flaky = false
  #armed = false
  override async setOption(id: string, value: OptionValue): Promise<void> {
    await super.setOption(id, value)
    if (this.flaky && id === 'sandbox') this.#armed = true
  }
  override options(): readonly ConfigOption[] {
    if (this.#armed) { this.#armed = false; throw new Error('the options could not be read') }
    return super.options()
  }
}
class OpensAgain extends HoldFake {
  /** What each conversation, by id, says of its folders when it is opened again. */
  readonly said = new Map<string, WriteRootsReadback>()
  /** Whether the handles it opens again cannot always be read after a control is set on them. */
  flaky = false
  /** Told of each handle it opens again, before it is handed out. */
  opened: ((handle: RootsSession) => void) | null = null

  /** `withWrite`: the runtime also takes a write list, by the sandbox control, and reads the folders back. */
  constructor(withWrite = false) {
    super()
    if (withWrite) (this as { info: RuntimeInfo }).info = { ...this.info, grantControls: { write: CONTROL } }
  }

  override async resumeSession(id: SessionId, options?: Partial<SessionOptions>): Promise<AgentSession> {
    if (!this.sessions.has(String(id))) {
      const cwd = options?.cwd ?? '/'
      const fresh = new RootsSession(this, id, { cwd, model: 'fake-1' }, { model: 'fake-1', tone: 'plain', uppercase: false }, this)
      fresh.reading = this.said.get(String(id)) ?? fresh.reading
      fresh.flaky = this.flaky
      this.opened?.(fresh)
      this.sessions.set(String(id), fresh)
      this.minted.set(String(id), cwd)
      this.held.push(fresh)
    }
    return super.resumeSession(id, options)
  }
}

const told = (h: Harness, id: string): SeatCeiling | null =>
  (h.host.ceilingGate as unknown as { readonly port: { ceilingOf(runtime: string, sessionId: string): SeatCeiling | null } }).port.ceilingOf(String(h.runtime.info.id), id)
const grantOf = (h: Harness, id: string) => h.host.call('session/grant', { runtime: h.runtime.info.id, sessionId: sessionId(id) })

/** A Seat no Agent holds that carries a grant, as the ledger keeps one for a conversation of `runtime`: it is held at `level`, asked. */
const ledgerSeat = (runtime: string, id: string, level: 'read' | 'edit') => ({
  type: 'seat' as const,
  record: {
    id: `seat-${id}`, agent: null, briefDigest: null, seat: { runtime }, seatLabel: 'Hold Fake', passedOver: [],
    standing: { kind: 'ceiling' as const, level }, ceiling: { level, hold: 'asked' as const }, grant: grantOfCeiling(level),
    checkout: { cwd: '/work/repo', project: '/work/repo', branch: 'main', head: null },
    session: { runtime, sessionId: id }, board: null, role: null, openedAt: 1,
  },
})

/** A desk whose index already holds these rows, helper edges and ledger Seats, as a desk that was started before has left them. */
const deskStoring = async (t: TestContext, holds: HoldFake, stored: { readonly rows: ReadonlyArray<readonly [id: string, body: string]>; readonly edges?: ReadonlyArray<readonly [child: string, parent: string]>; readonly seats?: ReadonlyArray<ReturnType<typeof ledgerSeat>> }) => {
  const stateDir = tempDir('grant-hold-desk-')
  if (stored.seats?.length) await new EvidenceStore(join(stateDir, 'evidence')).append('/work/repo', 'seats', [...stored.seats])
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    for (const [child, parent] of stored.edges ?? []) db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(holds.info.id, child, holds.info.id, parent)
    for (const [id, body] of stored.rows) db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(holds.info.id, id, body, 'person', 0)
  } finally { db.close() }
  const h = await start({}, stateDir, holds)
  t.after(() => stop(h))
  return h
}
const body = (grant: Partial<CapabilityGrant>): string => JSON.stringify({ ...NO_LIMITS, ...grant })

test('a write list is held through the host by the control the runtime names and the folders it reads back, and a refused one says which folder it also reaches', async (t) => {
  const holds = new OpensAgain(true)
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-write-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  const handle = holds.held[0]!
  const reports = (over: Partial<WriteRootsReadback>) => Object.assign(handle, { writeRoots: async () => roots({ roots: [work], ...over }) })
  reports({})
  const view = await h.host.call('session/grant/set', { ...at, grant: writes(work) })
  assert.deepEqual(view.dims, { write: { hold: 'held', how: 'Workspace sandbox', why: null, temporary: true } })
  assert.equal(handle.sandbox, 'workspace', 'the control the runtime names is what was set on the conversation')
  assert.deepEqual(await h.host.call('session/grant', at), view)
  // Under "refuse" a list read back as reaching further is not set, and the reason is the runtime's own.
  await h.host.call('app/state/set', { patch: { unheldCeilings: { watched: 'refuse' } } })
  reports({ roots: [work, '/elsewhere'] })
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: writes(work) }), /cannot hold these limits here: It may also change \/elsewhere\./)
  const after = await h.host.call('session/grant', at)
  assert.deepEqual(after.grant, writes(work), 'and what was stored stays')
  assert.deepEqual(after.dims, {}, 'but what the earlier hold claimed is not claimed of a handle the attempt has since set')
})

for (const flavor of ['coordinates', 'does not coordinate'] as const) {
  test(`a conversation opened again on a new handle has the limits it stores held again on it, and handed back so, for an agent that ${flavor} its reopenings`, async (t) => {
    const holds = new OpensAgain()
    if (flavor === 'does not coordinate') for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(holds, verb, { value: undefined, configurable: true })
    const h = await start({}, undefined, holds)
    t.after(() => stop(h))
    const work = await realpath(tempDir('grant-reopen-'))
    const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
    const at = { runtime: holds.info.id, sessionId: chat.id }
    await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
    const first = holds.held[0]!
    assert.equal(first.sandbox, 'read-only')
    await h.host.call('session/close', at)
    assert.deepEqual((await h.host.call('session/grant', at)).dims, {}, 'a handle that is closed proves nothing of the one that opens after it')
    holds.sessions.delete(String(chat.id))
    const resumed = await h.host.call('session/resume', at)
    const second = holds.held.at(-1)!
    assert.notEqual(second, first, 'a handle of its own')
    assert.equal(second.sandbox, 'read-only', 'the control is set again on it')
    assert.equal(resumed.settings?.grant?.dims.level?.hold, 'held', 'and it is handed back with the hold it now has')
    assert.equal((await h.host.call('session/grant', at)).dims.level?.hold, 'held')
    assert.deepEqual(told(h, String(chat.id)), { level: 'read', hold: 'held' })
  })
}

test('a conversation the desk holds no record of, opened by a plain resume, has the limits it stores held on the handle it is given', async (t) => {
  const holds = new OpensAgain()
  // As an agent that keeps no ownership of an attempt answers a reopen: with `resumeSession` alone. The desk has no record of this
  // conversation, so the host's own reopen is not the way in either: the resume handler is.
  for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(holds, verb, { value: undefined, configurable: true })
  const work = await realpath(tempDir('grant-plain-held-'))
  const h = await deskStoring(t, holds, { rows: [['c-plain', body({ level: 'read' })]] })
  const opened = await h.host.call('session/resume', { runtime: holds.info.id, sessionId: sessionId('c-plain'), options: { cwd: work } })
  assert.equal(holds.held.at(-1)!.sandbox, 'read-only', 'the control is set on the handle it was given')
  assert.equal(opened.settings?.grant?.dims.level?.hold, 'held', 'and it is handed back with the hold it now has')
  assert.deepEqual(told(h, 'c-plain'), { level: 'read', hold: 'held' })
})

test('a conversation that has no limits stored is opened again as it always was, a damaged row is held at the narrowest there is, and a Seat is not given the limits of a row', async (t) => {
  const holds = new OpensAgain()
  const work = await realpath(tempDir('grant-reopen-kinds-'))
  const h = await deskStoring(t, holds, { rows: [['c-damaged', '{"v":9}'], ['c-seat', body({ level: 'read' })]], seats: [ledgerSeat(String(holds.info.id), 'c-seat', 'edit')] })
  const open = (id: string) => h.host.call('session/resume', { runtime: holds.info.id, sessionId: sessionId(id), options: { cwd: work } })
  await open('c-plain')
  assert.equal(holds.held.at(-1)!.sandbox, 'full', 'nothing stored, nothing set')
  assert.deepEqual((await grantOf(h, 'c-plain')).dims, {})
  await open('c-damaged')
  assert.equal(holds.held.at(-1)!.sandbox, 'read-only')
  assert.deepEqual(await grantOf(h, 'c-damaged'), { grant: UNREADABLE_GRANT, source: 'person', editable: true, pending: false, dims: { level: { hold: 'held', how: 'Read-only sandbox', why: null }, write: { hold: 'held', how: 'Read-only sandbox', why: null } } })
  // A conversation a row was stored for that is a Seat keeps what the Seat was opened with: its row is read by nothing.
  await open('c-seat')
  assert.equal(holds.held.at(-1)!.sandbox, 'full', 'the Seat\'s own control is not set to a row\'s level')
  assert.deepEqual(await grantOf(h, 'c-seat'), { grant: grantOfCeiling('edit'), source: 'seat', editable: false, pending: false, dims: {} })
})

test('a hold is claimed only for the limit it was proved for: what a conversation above narrows, below what was held, is only asked', async (t) => {
  const holds = new OpensAgain(true)
  const work = await realpath(tempDir('grant-above-'))
  const other = await realpath(tempDir('grant-above-other-'))
  const own = body({ level: 'edit', write: [work] })
  for (const id of ['c-level', 'c-write', 'c-same', 'c-drop']) holds.said.set(id, roots({ roots: [work] }))
  const h = await deskStoring(t, holds, {
    rows: [['c-level', own], ['c-write', own], ['c-same', own], ['c-drop', body({ level: 'edit', write: [work, other] })],
      ['up-level', body({ level: 'read' })], ['up-write', body({ write: [join(work, 'sub')] })], ['up-same', body({ level: 'edit' })], ['up-drop', body({ write: [work] })]],
    edges: [['c-level', 'up-level'], ['c-write', 'up-write'], ['c-same', 'up-same'], ['c-drop', 'up-drop']],
  })
  for (const id of ['c-level', 'c-write', 'c-same', 'c-drop']) await h.host.call('session/resume', { runtime: holds.info.id, sessionId: sessionId(id), options: { cwd: work } })
  const held = (how: string) => ({ hold: 'held', how, why: null })
  // The level a conversation above lowers is one nothing proved; its folders are as they were held.
  const lowered = await grantOf(h, 'c-level')
  assert.equal(lowered.grant?.level, 'read')
  assert.deepEqual(lowered.dims, { write: { ...held('Workspace sandbox'), temporary: true } })
  assert.deepEqual(told(h, 'c-level'), { level: 'read', hold: 'asked' })
  // The folders a conversation above narrows are ones nothing proved; its level is as it was held.
  const narrowed = await grantOf(h, 'c-write')
  assert.deepEqual(narrowed.grant?.write, [join(work, 'sub')])
  assert.deepEqual(narrowed.dims, { level: held('Workspace sandbox') })
  assert.deepEqual(told(h, 'c-write'), { level: 'edit', hold: 'held' })
  // One above that takes a folder out of the list leaves a list nothing proved either: the runtime was read back against both folders, and what it reported lay inside them, not necessarily inside the one left.
  const dropped = await grantOf(h, 'c-drop')
  assert.deepEqual(dropped.grant?.write, [work])
  assert.deepEqual(dropped.dims, { level: held('Workspace sandbox') })
  // One above that narrows nothing leaves both as proved.
  const same = await grantOf(h, 'c-same')
  assert.deepEqual(same.dims, { level: held('Workspace sandbox'), write: { ...held('Workspace sandbox'), temporary: true } })
  assert.deepEqual(told(h, 'c-same'), { level: 'edit', hold: 'held' })
})

test('clearing a conversation\'s own limits takes back what was claimed of its handle, whatever limits come from above', async (t) => {
  const holds = new HoldFake()
  // The chat this desk is about to open is its first, `hold-session-1`; a conversation above it stores a read level.
  const h = await deskStoring(t, holds, { rows: [['up-above', body({ level: 'read' })]], edges: [['hold-session-1', 'up-above']] })
  const work = await realpath(tempDir('grant-clear-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  assert.equal(String(chat.id), 'hold-session-1')
  const at = { runtime: holds.info.id, sessionId: chat.id }
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  assert.equal((await h.host.call('session/grant', at)).dims.level?.hold, 'held')
  await h.host.call('session/grant/set', { ...at, grant: null })
  // The person loosens the control afterwards. What is left is the read level of the conversation above, which nothing proved.
  await holds.held[0]!.setOption('sandbox', 'full')
  const left = await h.host.call('session/grant', at)
  assert.equal(left.source, 'parent')
  assert.equal(left.grant?.level, 'read')
  assert.deepEqual(left.dims, {})
  assert.deepEqual(told(h, String(chat.id)), { level: 'read', hold: 'asked' })
})

test('an open does not fail for a hold that could not be run, and claims nothing of it', async (t) => {
  const holds = new OpensAgain()
  holds.flaky = true
  const work = await realpath(tempDir('grant-flaky-'))
  const h = await deskStoring(t, holds, { rows: [['c-flaky', body({ level: 'read' })]] })
  const opened = await h.host.call('session/resume', { runtime: holds.info.id, sessionId: sessionId('c-flaky'), options: { cwd: work } })
  assert.equal(String(opened.id), 'c-flaky')
  assert.deepEqual((await grantOf(h, 'c-flaky')).dims, {})
  assert.deepEqual(told(h, 'c-flaky'), { level: 'read', hold: 'asked' })
})

test('a level its runtime has no control for is only asked, in the view and for the gate, and is refused where watched chats refuse', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-merge-asked-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  const view = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'merge' } })
  assert.deepEqual(view.dims, { level: { hold: 'asked', how: null, why: null } })
  assert.deepEqual(told(h, String(chat.id)), { level: 'merge', hold: 'asked' })
  await h.host.call('app/state/set', { patch: { unheldCeilings: { watched: 'refuse' } } })
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'merge', delegate: [] } }), /cannot hold these limits here: Its level is only asked of it\./)
})

test('a conversation that became a Seat while its open was setting the limits is not claimed to hold them', async (t) => {
  const holds = new OpensAgain()
  const work = await realpath(tempDir('grant-open-race-'))
  const h = await deskStoring(t, holds, { rows: [['c-race', body({ level: 'read' })]] })
  let reached = false
  let release = () => {}
  const answer = new Promise<void>((resolve) => { release = resolve })
  holds.opened = (handle) => {
    const original = handle.setOption.bind(handle)
    handle.setOption = async (id: string, value: OptionValue) => { reached = true; await answer; return original(id, value) }
  }
  const opening = h.host.call('session/resume', { runtime: holds.info.id, sessionId: sessionId('c-race'), options: { cwd: work } })
  opening.catch(() => {})
  await until(() => reached, 5_000, 'the host to be setting the limits of the conversation it opened')
  h.host.registry.seatAs(holds.info.id, sessionId('c-race'), { agent: 'writer', name: 'Writer', briefDigest: 'digest', standing: { kind: 'permission', permission: 'read' }, seatLabel: 'Hold Fake', passedOver: [], ceiling: { level: 'read', hold: 'asked' }, ceilingNote: null })
  release()
  await opening
  assert.deepEqual(await grantOf(h, 'c-race'), { grant: grantOfCeiling('read'), source: 'seat', editable: false, pending: false, dims: {} })
})

test('a grant is not stored for a conversation that became a Seat while its runtime was setting the limits, and what was set on it is not claimed', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-race-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  const handle = holds.held[0]!
  // The runtime answers late for the one control the hold sets, by which time the host has already agreed to take a grant for the chat.
  let reached = false
  let release = () => {}
  const answer = new Promise<void>((resolve) => { release = resolve })
  const original = handle.setOption.bind(handle)
  handle.setOption = async (id: string, value: OptionValue) => { reached = true; await answer; return original(id, value) }
  const setting = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  setting.catch(() => {})
  await until(() => reached, 5_000, 'the host to be setting the limits')
  h.host.registry.seatAs(holds.info.id, chat.id, { agent: 'writer', name: 'Writer', briefDigest: 'digest', standing: { kind: 'permission', permission: 'read' }, seatLabel: 'Hold Fake', passedOver: [], ceiling: { level: 'read', hold: 'asked' }, ceilingNote: null })
  release()
  await assert.rejects(setting, /A seat keeps the limits it was opened with/)
  assert.equal((await h.host.call('audit/query', { root: work })).some((entry) => entry.kind === 'grant/set'), false, 'and nothing is recorded as set')
  assert.deepEqual(await h.host.call('session/grant', at), { grant: grantOfCeiling('read'), source: 'seat', editable: false, pending: false, dims: {} }, 'the Seat reads as it did, and is not said to hold what was set for the grant')
})

test('a grant is not stored for a conversation that became a Seat while the host was reading the disk, and its runtime is not touched', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-disk-'))
  const sub = join(work, 'sub')
  await fsPromises.mkdir(sub)
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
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
  const setting = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read', write: [sub] } })
  setting.catch(() => {})
  await until(() => reached, 5_000, 'the host to be reading the disk for the grant\'s folder')
  h.host.registry.seatAs(holds.info.id, chat.id, { agent: 'writer', name: 'Writer', briefDigest: 'digest', standing: { kind: 'permission', permission: 'read' }, seatLabel: 'Hold Fake', passedOver: [], ceiling: { level: 'read', hold: 'asked' }, ceilingNote: null })
  release()
  await assert.rejects(setting, /A seat keeps the limits it was opened with/)
  assert.equal(holds.held[0]!.sandbox, 'full', 'nothing was set on a conversation the host then found it could not take a grant for')
})

test('an open withdrawn while its limits are being held says nothing more of the conversation', async (t) => {
  const holds = new OpensAgain()
  const work = await realpath(tempDir('grant-withdrawn-'))
  const h = await deskStoring(t, holds, { rows: [['c-withdrawn', body({ level: 'read' })]] })
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  let reached = false
  let release = () => {}
  const answer = new Promise<void>((resolve) => { release = resolve })
  holds.opened = (handle) => {
    const original = handle.setOption.bind(handle)
    handle.setOption = async (id: string, value: OptionValue) => { reached = true; await answer; return original(id, value) }
  }
  const opening = h.host.call('session/resume', { runtime: holds.info.id, sessionId: sessionId('c-withdrawn'), options: { cwd: work } })
  const refused = assert.rejects(opening, /still finishing an earlier open/)
  await until(() => reached, 5_000, 'the host to be setting the limits of the conversation it opened')
  // The agent that was opening it is gone while the host waits for its answer: whoever asked has been told so, and the open is no longer anyone's.
  holds.dieResumeOwner(sessionId('c-withdrawn'))
  release()
  await refused
  await until(() => holds.held.at(-1)!.sandbox === 'read-only', 5_000, 'the host to have set the limits it was waiting on')
  // Whatever the open said of the conversation after that would reach a window ahead of this: nothing is said of one nobody opened.
  const marker = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: holds.info.id, sessionId: marker.id, grant: { ...NO_LIMITS, level: 'read' } })
  await until(() => client.events.some((event) => event.type === 'session/settings' && event.sessionId === marker.id && event.settings.grant?.source === 'person'), 5_000, 'a later word to a window')
  assert.deepEqual(client.events.filter((event) => (event.type === 'session/settings' || event.type === 'session/options') && String(event.sessionId) === 'c-withdrawn'), [])
})

test('an attempt that sets the controls of a handle and cannot read them back leaves no claim of an earlier hold on it, in the view or for the gate', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-unreadable-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'held')
  const handle = holds.held[0]!
  const set = handle.setOption.bind(handle)
  const read = handle.options.bind(handle)
  let unreadable = false
  handle.setOption = async (id: string, value: OptionValue) => { await set(id, value); unreadable = true }
  handle.options = () => { if (unreadable) throw new Error('the options could not be read'); return read() }
  // The control is set to the new level, and the agent then cannot say what it reads back.
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit' } }), /the options could not be read/)
  assert.equal(handle.sandbox, 'workspace', 'the attempt did set the control')
  const view = await h.host.call('session/grant', at)
  assert.equal(view.grant?.level, 'read', 'what is stored is what was stored')
  assert.deepEqual(view.dims, {}, 'but the handle is no longer as the first set read it back, and nothing is claimed of it')
  assert.deepEqual(told(h, String(chat.id)), { level: 'read', hold: 'asked' })
})

test('a conversation that became a Seat while a second set was setting its limits keeps no claim of the first, which that attempt has since changed', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-race-twice-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'held')
  const handle = holds.held[0]!
  let reached = false
  let release = () => {}
  const answer = new Promise<void>((resolve) => { release = resolve })
  const original = handle.setOption.bind(handle)
  handle.setOption = async (id: string, value: OptionValue) => { reached = true; await answer; return original(id, value) }
  const setting = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit' } })
  setting.catch(() => {})
  await until(() => reached, 5_000, 'the host to be setting the limits')
  h.host.registry.seatAs(holds.info.id, chat.id, { agent: 'writer', name: 'Writer', briefDigest: 'digest', standing: { kind: 'permission', permission: 'read' }, seatLabel: 'Hold Fake', passedOver: [], ceiling: { level: 'read', hold: 'asked' }, ceilingNote: null })
  release()
  await assert.rejects(setting, /A seat keeps the limits it was opened with/)
  assert.equal(handle.sandbox, 'workspace', 'the attempt did set the control')
  assert.deepEqual(await h.host.call('session/grant', at), { grant: grantOfCeiling('read'), source: 'seat', editable: false, pending: false, dims: {} }, 'the Seat is not said to hold what the first set read back: the handle has been set to something else since')
})
