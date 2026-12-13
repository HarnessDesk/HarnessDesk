import assert from 'node:assert/strict'
import fsPromises, { realpath } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { CONSULT_GRANT, NO_LIMITS, UNREADABLE_GRANT, grantOfCeiling, sessionId, type AgentEvent, type AgentSession, type CapabilityGrant, type ConfigOption, type GrantControl, type OptionValue, type RuntimeInfo, type SeatCeiling, type SessionId, type SessionOptions, type WriteRootsReadback } from '@harnessdesk/protocol'

import { UNSETTLED, askedHold, currentSettings, firstUnheld, holdGrant, restoreSettings, setAndReadBack, type GrantHold } from '../src/ceilings/hold.js'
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
/** Real folders for a hold run directly: the folders a runtime reports are read on the disk, so a test that names one makes it. `at('w')` is `<a temp folder>/w`. */
const folders = async (...names: string[]): Promise<(name: string) => string> => {
  const base = await realpath(tempDir('grant-hold-folders-'))
  for (const name of names) await fsPromises.mkdir(join(base, name), { recursive: true })
  return (name) => join(base, name)
}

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
  const at = await folders('w', 'elsewhere')
  const w = at('w')
  assert.deepEqual((await holdGrant(session(roots({ roots: [w] })), writes(w), { write: CONTROL }, w)).write,
    { hold: 'held', how: 'Workspace sandbox', why: null, temporary: true })
  assert.deepEqual((await holdGrant(session(roots({ roots: [w, at('elsewhere')] })), writes(w), { write: CONTROL }, w)).write,
    { hold: 'asked', how: null, why: `It may also change ${at('elsewhere')}.` })
  assert.equal((await holdGrant(session(roots({ why: 'A permission profile is active.' })), writes(w), { write: CONTROL }, w)).write?.why,
    'A permission profile is active.')
  assert.equal((await holdGrant(session(roots({ helpers: 'unknown' })), writes(w), { write: CONTROL }, w)).write?.why,
    'Helpers this agent starts may not keep these folders.')
  assert.equal((await holdGrant(session('absent'), writes(w), { write: CONTROL }, w)).write?.why,
    'This agent does not say which folders it may change.')
  assert.equal((await holdGrant(session(roots()), writes(w), {}, w)).write?.why,
    'This agent is told its folders, and nothing reads them back.')
  assert.equal((await holdGrant(session(roots()), writes(at('elsewhere')), { write: CONTROL }, w)).write?.why,
    'The folder this agent works in is not one it may change.')
  assert.equal((await holdGrant(session(roots(), 'settlesElsewhere'), writes(w), { write: CONTROL }, w)).write?.why,
    'Sandbox reads back as Full access, not Workspace')
})

test('firstUnheld names the first dimension that is only asked', async () => {
  const at = await folders('w', 'x')
  const hold = await holdGrant(session(roots({ roots: [at('w'), at('x')] })), { ...writes(at('w')), level: 'edit' }, { ceiling: HOLD_CEILINGS.edit, write: CONTROL }, at('w'))
  assert.deepEqual(firstUnheld(hold), { dim: 'write', why: `It may also change ${at('x')}.` })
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
  const at = await folders('w', 'w/sub', 'wx', 'x')
  const w = at('w')
  const ask = async (readback: Parameters<typeof session>[0], allowed: string[], cwd = w, control: GrantControl = CONTROL, habit?: Parameters<typeof session>[1]) =>
    (await holdGrant(session(readback, habit), writes(...allowed), { write: control }, cwd)).write
  assert.deepEqual(await ask('throws', [w]), { hold: 'asked', how: null, why: 'Its folders could not be read back: a write readback was asked for' })
  assert.deepEqual(await ask(roots(), [w], w, CONTROL, 'refuses'), { hold: 'asked', how: null, why: 'Sandbox could not be set to Workspace: a managed configuration forbids it' })
  // `kept` is the runtime's proof that helpers keep the folders; `temporary: false` is said as it is.
  assert.deepEqual(await ask(roots({ roots: [w], helpers: 'kept', temporary: false }), [w]), { hold: 'held', how: 'Workspace sandbox', why: null, temporary: false })
  // A folder inside one it may change is inside it, and a lookalike name is not: the direction of the comparison is the point.
  assert.equal((await ask(roots({ roots: [at('w/sub')] }), [w]))?.hold, 'held')
  assert.equal((await ask(roots({ roots: [at('wx')] }), [w]))?.why, `It may also change ${at('wx')}.`)
  // The folder it works in may lie inside a folder it may change; and a list its runtime does not add the folder to is judged by what is read back alone.
  assert.equal((await ask(roots({ roots: [w] }), [w], at('w/sub')))?.hold, 'held')
  assert.equal((await ask(roots({ roots: [at('x')] }), [at('x')], w, { ...CONTROL, includesCwd: false }))?.hold, 'held')
})

test('a held read level is not given the write control on top of it: the sandbox it was read back at stays', async () => {
  const held = session('throws')
  await holdGrant(held, { ...writes('/w'), level: 'read' }, { ceiling: HOLD_CEILINGS.read, write: CONTROL }, '/w')
  assert.equal(sandboxOf(held), 'read-only')
})

test('a read level that is only asked bars no write: the folders are judged by what their runtime reads back', async () => {
  const at = await folders('w', 'x')
  const w = at('w')
  const asked = await holdGrant(session(roots({ roots: [w, at('x')] })), { ...writes(w), level: 'read' }, { write: CONTROL }, w)
  assert.equal(asked.level?.ceiling.hold, 'asked')
  assert.equal(asked.write?.why, `It may also change ${at('x')}.`)
  const taken = await holdGrant(session(roots({ roots: [w] })), { ...writes(w), level: 'read' }, { write: CONTROL }, w)
  assert.equal(taken.level?.ceiling.hold, 'asked')
  assert.equal(taken.write?.hold, 'held')
})

test('a level its runtime has no control for is only asked, and the folders are held on their own proof', async () => {
  const w = (await folders('w'))('w')
  const hold = await holdGrant(session(roots({ roots: [w] })), { ...writes(w), level: 'edit' }, { write: CONTROL }, w)
  assert.deepEqual(hold.level, { ceiling: { level: 'edit', hold: 'asked' }, how: null, why: null })
  assert.equal(hold.write?.hold, 'held')
})

test('the level is named before the folders when neither is held, and a hold with nothing asked names nothing', async () => {
  const at = await folders('w', 'x')
  const w = at('w')
  const both = await holdGrant(session(roots({ roots: [w, at('x')] })), { ...writes(w), level: 'edit' }, { write: CONTROL }, w)
  assert.deepEqual(firstUnheld(both), { dim: 'level', why: 'Its level is only asked of it.' })
  assert.deepEqual(firstUnheld({ level: null, write: { hold: 'asked', how: null, why: null } }), { dim: 'write', why: 'Its folders are only asked of it.' })
  assert.equal(firstUnheld({ level: null, write: null }), null)
  assert.equal(firstUnheld(await holdGrant(session(roots({ roots: [w] })), { ...writes(w), level: 'edit' }, { ceiling: HOLD_CEILINGS.edit, write: CONTROL }, w)), null)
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
const deskStoring = async (t: TestContext, holds: HoldFake, stored: { readonly rows: ReadonlyArray<readonly [id: string, body: string]>; readonly edges?: ReadonlyArray<readonly [child: string, parent: string]>; readonly seats?: ReadonlyArray<ReturnType<typeof ledgerSeat>> }, options: Parameters<typeof start>[0] = {}) => {
  const stateDir = tempDir('grant-hold-desk-')
  if (stored.seats?.length) await new EvidenceStore(join(stateDir, 'evidence')).append('/work/repo', 'seats', [...stored.seats])
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    for (const [child, parent] of stored.edges ?? []) db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(holds.info.id, child, holds.info.id, parent)
    for (const [id, body] of stored.rows) db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(holds.info.id, id, body, 'person', 0)
  } finally { db.close() }
  const h = await start(options, stateDir, holds)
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
  const elsewhere = await realpath(tempDir('grant-hold-elsewhere-'))
  reports({ roots: [work, elsewhere] })
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: writes(work) }), (error: unknown) =>
    error instanceof Error && error.message.includes(`cannot hold these limits here: It may also change ${elsewhere}.`))
  const after = await h.host.call('session/grant', at)
  assert.deepEqual(after.grant, writes(work), 'and what was stored stays')
  assert.deepEqual(after.dims, { write: { hold: 'asked', how: null, why: `It may also change ${elsewhere}.` } }, 'but what the earlier hold claimed is claimed again only as it is proved again, on the handle the attempt has since set: it reports the other folder now')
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

test('a conversation that has no limits stored is opened again as it always was, a damaged row is held at the narrowest there is, and the agent of a Seat is not set to the limits of a row, which only narrow what the Seat is held to', async (t) => {
  const holds = new OpensAgain()
  const work = await realpath(tempDir('grant-reopen-kinds-'))
  const h = await deskStoring(t, holds, { rows: [['c-damaged', '{"v":9}'], ['c-seat', body({ level: 'read' })]], seats: [ledgerSeat(String(holds.info.id), 'c-seat', 'edit')] })
  const open = (id: string) => h.host.call('session/resume', { runtime: holds.info.id, sessionId: sessionId(id), options: { cwd: work } })
  await open('c-plain')
  assert.equal(holds.held.at(-1)!.sandbox, 'full', 'nothing stored, nothing set')
  assert.deepEqual((await grantOf(h, 'c-plain')).dims, {})
  await open('c-damaged')
  assert.equal(holds.held.at(-1)!.sandbox, 'read-only')
  assert.deepEqual(await grantOf(h, 'c-damaged'), { grant: UNREADABLE_GRANT, source: 'person', editable: true, folders: [work], pending: false, dims: { level: { hold: 'held', how: 'Read-only sandbox', why: null }, write: { hold: 'held', how: 'Read-only sandbox', why: null } } })
  // A conversation a row was stored for that is a Seat keeps what the Seat was opened with, narrowed by its row, which can only take
  // more away. Nothing of the row is set on the Seat's own agent, so the narrower level is read as asked, and the gate holds it to it.
  await open('c-seat')
  assert.equal(holds.held.at(-1)!.sandbox, 'full', 'the Seat\'s own control is not set to a row\'s level')
  assert.deepEqual(await grantOf(h, 'c-seat'), { grant: grantOfCeiling('read'), source: 'seat', editable: false, pending: false, dims: {} })
  assert.deepEqual(told(h, 'c-seat'), { level: 'read', hold: 'asked' })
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
  const sets: string[] = []
  handle.setOption = async (id: string, value: OptionValue) => { reached = true; sets.push(String(value)); await answer; return original(id, value) }
  const setting = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit' } })
  setting.catch(() => {})
  await until(() => reached, 5_000, 'the host to be setting the limits')
  h.host.registry.seatAs(holds.info.id, chat.id, { agent: 'writer', name: 'Writer', briefDigest: 'digest', standing: { kind: 'permission', permission: 'read' }, seatLabel: 'Hold Fake', passedOver: [], ceiling: { level: 'read', hold: 'asked' }, ceilingNote: null })
  release()
  await assert.rejects(setting, /A seat keeps the limits it was opened with/)
  assert.deepEqual(sets, ['workspace', 'read-only'], 'the attempt did set the control, and then put it back to what it was')
  assert.equal(handle.sandbox, 'read-only')
  assert.deepEqual(await h.host.call('session/grant', at), { grant: grantOfCeiling('read'), source: 'seat', editable: false, pending: false, dims: {} }, 'the Seat is not said to hold what the first set read back: the handle has been set to something else since')
})

// ------------------------------------------------------------------------------- the folders a runtime reports are judged where they lead

test('a folder the runtime reports is judged where a ".." leads: one that leaves the grant is outside it, and one that comes back is inside', async () => {
  const at = await folders('w', 'w/sub', 'x')
  const w = at('w')
  const ask = async (reported: string) => (await holdGrant(session(roots({ roots: [reported] })), writes(w), { write: CONTROL }, w)).write
  // Spelled inside the folder it may change, and leading to its sibling: by its prefix it is inside, by where it leads it is not.
  assert.deepEqual(await ask(`${w}/../x`), { hold: 'asked', how: null, why: `It may also change ${at('x')}.` })
  // Spelled outside it, and leading back in.
  assert.equal((await ask(`${at('x')}/../w/sub`))?.hold, 'held')
})

test('a link the runtime reports is judged where it leads: one inside the grant that leaves it is outside it, and one outside it that comes back is inside', async () => {
  const at = await folders('w', 'w/sub', 'elsewhere')
  const w = at('w')
  await fsPromises.symlink(at('elsewhere'), join(w, 'out'))
  await fsPromises.symlink(join(w, 'sub'), at('door'))
  const ask = async (reported: string) => (await holdGrant(session(roots({ roots: [reported] })), writes(w), { write: CONTROL }, w)).write
  assert.deepEqual(await ask(join(w, 'out')), { hold: 'asked', how: null, why: `It may also change ${at('elsewhere')}.` })
  assert.equal((await ask(at('door')))?.hold, 'held')
})

test('a folder the runtime reports that cannot be followed is only asked, never held: one that is not there, a link that leads nowhere, and one that is not a full path', async () => {
  const at = await folders('w')
  const w = at('w')
  await fsPromises.symlink(join(w, 'nowhere'), join(w, 'dangling'))
  const ask = async (reported: string, allowed = w) => (await holdGrant(session(roots({ roots: [reported] })), writes(allowed), { write: CONTROL }, allowed)).write
  const unchecked = (root: string) => ({ hold: 'asked', how: null, why: `It may change ${root}, which could not be checked.` })
  assert.deepEqual(await ask(join(w, 'missing')), unchecked(join(w, 'missing')))
  assert.deepEqual(await ask(join(w, 'dangling')), unchecked(join(w, 'dangling')))
  // A relative path is read by the disk against this process's own folder, which nobody chose: a grant at that folder would otherwise hold a ".".
  const here = await realpath(process.cwd())
  assert.deepEqual(await ask('.', here), unchecked('.'))
})

test('a folder the runtime reports that is not text is only asked, never held and never a throw: what a runtime answers is read as a path only when it is one (final review T4c)', async () => {
  const at = await folders('w')
  const w = at('w')
  const unread = { hold: 'asked', how: null, why: 'It may change a folder that was not given as a path, so it could not be checked.' }
  // Each of these reaches `isAbsolute`, which refuses what is not text: the last two would read as a path if they were turned to one.
  for (const odd of [null, undefined, 7, {}, ['x'], { toString: () => w }]) {
    const held = await holdGrant(session(roots({ roots: [odd as unknown as string] })), writes(w), { write: CONTROL }, w)
    assert.deepEqual(held.write, unread, `${typeof odd}: ${JSON.stringify(odd) ?? 'undefined'}`)
  }
  // Among folders that are fine, one that is not text still keeps the list from being held, and what is said does not print it.
  const among = await holdGrant(session(roots({ roots: [w, 7 as unknown as string] })), writes(w), { write: CONTROL }, w)
  assert.deepEqual(among.write, unread)
  assert.equal((await holdGrant(session(roots({ roots: [w] })), writes(w), { write: CONTROL }, w)).write?.hold, 'held', 'the control: the same list with only text is held')
})

// ------------------------------------------------------------------------------------------- one hold at a time on a handle

/** Lets everything that can run without waiting on the outside run, a few turns of the event loop over: a hold that is not held up has reached the runtime by then. */
const settle = async (): Promise<void> => { for (let turn = 0; turn < 5; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve)) }

/** Makes the first control set on a handle wait until `release()`, and records every value the handle is asked to take. */
const holdingFirst = (handle: HoldSession) => {
  const asked: string[] = []
  let release = () => {}
  const answer = new Promise<void>((resolve) => { release = resolve })
  const original = handle.setOption.bind(handle)
  handle.setOption = async (id: string, value: OptionValue) => {
    asked.push(String(value))
    if (asked.length === 1) await answer
    return original(id, value)
  }
  return { asked, release: () => release() }
}

test('two sets of limits on one conversation do not overlap on its handle: the second waits for the first, however late the runtime answers it, and what is published is the second', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-overlap-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  const handle = holds.held[0]!
  const { asked, release } = holdingFirst(handle)
  const first = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  first.catch(() => {})
  await until(() => asked.length === 1, 5_000, 'the host to be setting the first limits')
  const second = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit' } })
  second.catch(() => {})
  await settle()
  assert.deepEqual(asked, ['read-only'], 'the runtime is not asked for the second while the first is unanswered')
  release()
  await Promise.all([first, second])
  assert.deepEqual(asked, ['read-only', 'workspace'])
  assert.equal(handle.sandbox, 'workspace')
  const view = await h.host.call('session/grant', at)
  assert.equal(view.grant?.level, 'edit', 'what is stored is the second')
  assert.deepEqual(view.dims, { level: { hold: 'held', how: 'Workspace sandbox', why: null } }, 'and what is claimed of the handle is what it reads back now')
  assert.deepEqual(told(h, String(chat.id)), { level: 'edit', hold: 'held' })
})

test('an open that holds the limits a conversation stores waits for a set of them still being held on its handle, and holds what that set stored', async (t) => {
  const holds = new OpensAgain()
  for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(holds, verb, { value: undefined, configurable: true })
  const work = await realpath(tempDir('grant-open-waits-'))
  const h = await deskStoring(t, holds, { rows: [['c-waits', body({ level: 'read' })]] })
  const at = { runtime: holds.info.id, sessionId: sessionId('c-waits') }
  const open = () => h.host.call('session/resume', { ...at, options: { cwd: work } })
  await open()
  const handle = holds.held.at(-1)!
  assert.equal(handle.sandbox, 'read-only', 'the first open held the row it found')
  const { asked, release } = holdingFirst(handle)
  const setting = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit' } })
  setting.catch(() => {})
  await until(() => asked.length === 1, 5_000, 'the host to be setting the limits')
  const opening = open()
  opening.catch(() => {})
  await settle()
  assert.deepEqual(asked, ['workspace'], 'the runtime is not asked for the open while the set is unanswered')
  release()
  await Promise.all([setting, opening])
  assert.deepEqual(asked, ['workspace', 'workspace'], 'and what the open holds is what the set stored, not the row it found before it')
  assert.equal(handle.sandbox, 'workspace')
  assert.deepEqual((await grantOf(h, 'c-waits')).dims, { level: { hold: 'held', how: 'Workspace sandbox', why: null } })
})

test('an open of a conversation that stores no limits waits for nothing: a set of them that is still being held is not its business', async (t) => {
  const holds = new OpensAgain()
  for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(holds, verb, { value: undefined, configurable: true })
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-open-none-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  const { asked, release } = holdingFirst(holds.held[0]!)
  const setting = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit' } })
  setting.catch(() => {})
  await until(() => asked.length === 1, 5_000, 'the host to be setting the limits')
  let opened = false
  const opening = h.host.call('session/resume', { ...at, options: { cwd: work } }).then(() => { opened = true })
  opening.catch(() => {})
  await until(() => opened, 5_000, 'the open to finish while the set is still unanswered')
  release()
  await Promise.all([setting, opening])
})

test('a set that fails leaves the one queued behind it on the handle its turn', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-fails-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  const handle = holds.held[0]!
  const set = handle.setOption.bind(handle)
  const read = handle.options.bind(handle)
  let reached = false
  let unreadable = false
  let release = () => {}
  const answer = new Promise<void>((resolve) => { release = resolve })
  // The first set is answered late, and then its controls cannot be read back; the second finds the agent as it always was.
  handle.setOption = async (id: string, value: OptionValue) => {
    if (reached) return set(id, value)
    reached = true
    await answer
    await set(id, value)
    unreadable = true
  }
  handle.options = () => {
    if (unreadable) { unreadable = false; throw new Error('the options could not be read') }
    return read()
  }
  const failing = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  const refused = assert.rejects(failing, /the options could not be read/)
  await until(() => reached, 5_000, 'the host to be setting the first limits')
  const next = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit' } })
  next.catch(() => {})
  await settle()
  release()
  await refused
  const view = await next
  assert.equal(view.grant?.level, 'edit')
  assert.deepEqual(view.dims, { level: { hold: 'held', how: 'Workspace sandbox', why: null } })
  assert.equal(handle.sandbox, 'workspace')
})

test('a set on one conversation does not wait for a set on another', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-two-'))
  const slow = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const quick = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const { asked, release } = holdingFirst(holds.held[0]!)
  const waiting = h.host.call('session/grant/set', { runtime: holds.info.id, sessionId: slow.id, grant: { ...NO_LIMITS, level: 'read' } })
  waiting.catch(() => {})
  await until(() => asked.length === 1, 5_000, 'the host to be setting the limits of the first conversation')
  let answered = false
  const other = h.host.call('session/grant/set', { runtime: holds.info.id, sessionId: quick.id, grant: { ...NO_LIMITS, level: 'read' } }).then((view) => { answered = true; return view })
  other.catch(() => {})
  await until(() => answered, 5_000, 'the set on the other conversation to be answered while the first is not')
  assert.equal((await other).dims.level?.hold, 'held')
  release()
  await waiting
})

test('limits cleared while a set of them is still being held stay cleared', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-clear-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  const { asked, release } = holdingFirst(holds.held[0]!)
  const setting = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  setting.catch(() => {})
  await until(() => asked.length === 1, 5_000, 'the host to be setting the limits')
  const clearing = h.host.call('session/grant/set', { ...at, grant: null })
  clearing.catch(() => {})
  await settle()
  release()
  await Promise.all([setting, clearing])
  const view = await h.host.call('session/grant', at)
  assert.equal(view.grant, null, 'the set that was asked first does not put back what the clear that was asked last took away')
  assert.equal(view.source, 'none')
  assert.deepEqual(view.dims, {})
})

test('limits set on a conversation that has no handle are stored and only asked, and take no turn behind anything', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-no-handle-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  await h.host.call('session/close', at)
  const view = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  assert.equal(view.grant?.level, 'read')
  assert.equal(view.source, 'person')
  assert.deepEqual(view.dims, {}, 'nothing was set on a handle, so nothing is claimed of one')
})

// -------------------------------------------------------------------- the folder an agent works in is judged where it leads

test('the folder an agent works in is judged where it leads, as the folders it reports are: a ".." or a link inside the grant that leaves it is outside it, one outside that comes back is inside, and one that cannot be followed is only asked', async () => {
  const at = await folders('w', 'w/sub', 'x')
  const w = at('w')
  await fsPromises.symlink(at('x'), join(w, 'out'))
  await fsPromises.symlink(join(w, 'sub'), at('door'))
  const ask = async (cwd: string) => (await holdGrant(session(roots({ roots: [w] })), writes(w), { write: CONTROL }, cwd)).write
  const outside = { hold: 'asked', how: null, why: 'The folder this agent works in is not one it may change.' }
  assert.deepEqual(await ask(`${w}/../x`), outside, 'spelled inside the folder it may change, and leading to its sibling')
  assert.deepEqual(await ask(join(w, 'out')), outside, 'a link inside it that leaves it')
  assert.equal((await ask(`${at('x')}/../w/sub`))?.hold, 'held', 'spelled outside it, and leading back in')
  assert.equal((await ask(at('door')))?.hold, 'held', 'a link outside it that leads in')
  const unchecked = { hold: 'asked', how: null, why: 'The folder this agent works in could not be checked.' }
  assert.deepEqual(await ask(join(w, 'missing')), unchecked, 'one that is not there')
  assert.deepEqual(await ask('w'), unchecked, 'one that is not a full path')
  assert.deepEqual(await ask(''), unchecked, 'and no folder at all')
  // A runtime that does not add its folder to the list is judged by what it reads back alone, so the folder says nothing either way.
  assert.equal((await holdGrant(session(roots({ roots: [w] })), writes(w), { write: { ...CONTROL, includesCwd: false } }, join(w, 'missing'))).write?.hold, 'held')
})

// ----------------------------------------------------------------------------------- nothing is held against a conversation with no agent

test('limits set on a conversation with no handle are only asked, even where nothing would read back: a control with nothing to set is not held against no agent, and "refuse" turns the set away', async (t) => {
  const holds = new HoldFake()
  // A runtime that names a read control with no settings: set against a handle that reads back nothing, nothing disagrees with it.
  ;(holds as { info: RuntimeInfo }).info = { ...holds.info, ceilings: { ...HOLD_CEILINGS, read: { settings: [], how: 'Nothing to set' } } }
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  await h.host.call('app/state/set', { patch: { unheldCeilings: { watched: 'refuse' } } })
  const work = await realpath(tempDir('grant-hold-stub-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'held', 'with an agent running, a control with nothing to set is as held as it can be read back')
  await h.host.call('session/grant/set', { ...at, grant: null })
  await h.host.call('session/close', at)
  await assert.rejects(
    h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } }),
    /cannot hold these limits here: This conversation has no agent running to hold them on\./,
  )
  assert.equal((await h.host.call('session/grant', at)).source, 'none', 'and nothing is stored')
})

// ---------------------------------------------------------------------------------------------------- a hold waits a bounded time

test('a hold waits for its agent a bounded time: past it every dimension the grant narrows is only asked, and an attempt that was given up on is not set anything more', { timeout: 10_000 }, async () => {
  let release = () => {}
  const unanswered = new Promise<void>((resolve) => { release = resolve })
  const calls: string[] = []
  const inner = session('absent')
  const slow = {
    options: inner.options,
    setOption: async (id: string, value: OptionValue) => {
      calls.push(`${id}=${String(value)}`)
      if (calls.length === 1) await unanswered
      return inner.setOption(id, value)
    },
  }
  const control = { settings: [{ option: 'sandbox', value: 'read-only' }, { option: 'network', value: false }], how: 'Read-only sandbox' }
  const unanswer = 'This agent did not answer in time.'
  const hold = await holdGrant(slow, { ...NO_LIMITS, level: 'read' }, { ceiling: control }, '/w', 30)
  assert.deepEqual(hold, { level: { ceiling: { level: 'read', hold: 'asked' }, how: null, why: unanswer }, write: null })
  release()
  await settle()
  assert.deepEqual(calls, ['sandbox=read-only'], 'the attempt that was given up on sets nothing more when its agent does answer')
  // Folders as well as the level: both are asked, for the same reason.
  const at = await folders('w')
  const both = await holdGrant({ options: inner.options, setOption: () => new Promise<void>(() => {}) }, { ...writes(at('w')), level: 'edit' }, { ceiling: HOLD_CEILINGS.edit, write: CONTROL }, at('w'), 30)
  assert.deepEqual(both, { level: { ceiling: { level: 'edit', hold: 'asked' }, how: null, why: unanswer }, write: { hold: 'asked', how: null, why: unanswer } })
})

test('a conversation whose agent never answers a hold has the limits stored and only asked, and the set that waited behind it gets its turn', { timeout: 10_000 }, async (t) => {
  const holds = new HoldFake()
  const h = await start({ holdWaitMs: 50 }, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-bounded-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  const handle = holds.held[0]!
  const set = handle.setOption.bind(handle)
  let heard = 0
  handle.setOption = (id: string, value: OptionValue) => (heard++ === 0 ? new Promise<void>(() => {}) : set(id, value))
  const first = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  first.catch(() => {})
  const second = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit' } })
  second.catch(() => {})
  const view = await first
  assert.equal(view.grant?.level, 'read', 'what the person set is stored')
  assert.deepEqual(view.dims, { level: { hold: 'asked', how: null, why: 'This agent did not answer in time.' } })
  const next = await second
  assert.equal(next.grant?.level, 'edit', 'the set behind it ran')
  assert.equal(handle.sandbox, 'workspace')
})

// ------------------------------------------------------------ an attempt that was given up on is told of, once it has ended at last

/** How a control that was asked for, and not answered in time, is answered in the end: it takes, or the agent turns it away. */
type Ending = 'lands' | 'refuses'
const ENDINGS: readonly Ending[] = ['lands', 'refuses']

/** An agent whose `nth` control (the first, unless said) is not answered until `answer(ending)`; every other is taken at once. It records what it is asked. */
const answeringLate = (options: () => readonly ConfigOption[], apply: (id: string, value: OptionValue) => Promise<void>, nth = 1) => {
  const asked: string[] = []
  let answer: (ending: Ending) => void = () => {}
  const late = new Promise<Ending>((resolve) => { answer = resolve })
  return {
    asked,
    answer: (ending: Ending = 'lands') => answer(ending),
    options,
    setOption: async (id: string, value: OptionValue): Promise<void> => {
      asked.push(`${id}=${String(value)}`)
      if (asked.length === nth && (await late) === 'refuses') throw new Error('the agent turned it away late')
      return apply(id, value)
    },
  }
}
/** The same on a handle of the desk: its `nth` control waits for `answer`, and the others are set as they are asked. */
const lateOn = (handle: HoldSession, nth = 1) => {
  const agent = answeringLate(() => handle.options(), handle.setOption.bind(handle), nth)
  handle.setOption = agent.setOption
  return agent
}
/**
 * An agent whose `nth` control (the first, unless said) is taken at once and not replied to until `reply()`: the write is done, and
 * what says so comes late, as an agent that applies a write before it answers does. Every other is taken and replied to as it is
 * asked. It records what it is asked.
 */
const replyingLate = (apply: (id: string, value: OptionValue) => Promise<void>, nth = 1) => {
  const asked: string[] = []
  let reply = () => {}
  const replied = new Promise<void>((resolve) => { reply = resolve })
  return {
    asked,
    reply: () => reply(),
    setOption: async (id: string, value: OptionValue): Promise<void> => {
      asked.push(`${id}=${String(value)}`)
      await apply(id, value)
      if (asked.length === nth) await replied
    },
  }
}
/** The same on a handle of the desk. */
const replyingLateOn = (handle: HoldSession, nth = 1) => {
  const agent = replyingLate(handle.setOption.bind(handle), nth)
  handle.setOption = agent.setOption
  return agent
}
/** What the last settings event a window was told of a conversation says of how its level is held; none when nothing is claimed of it. */
const claimedTo = (client: Client, id: SessionId): 'held' | 'asked' | undefined =>
  client.events.filter((event): event is Extract<AgentEvent, { type: 'session/settings' }> => event.type === 'session/settings' && event.sessionId === id).at(-1)?.settings.grant?.dims.level?.hold

for (const ending of ENDINGS) {
  test(`a hold that was given up on is told of once its agent has answered at last, whether the control ${ending === 'lands' ? 'took' : 'was turned away'}: the limits it read back may have been undone by then`, { timeout: 10_000 }, async () => {
    const inner = session('absent')
    const agent = answeringLate(inner.options, inner.setOption)
    let ended = 0
    const control = { settings: [{ option: 'sandbox', value: 'read-only' }, { option: 'network', value: false }], how: 'Read-only sandbox' }
    const hold = await holdGrant(agent, { ...NO_LIMITS, level: 'read' }, { ceiling: control }, '/w', 30, () => { ended += 1 })
    assert.deepEqual(hold, { level: { ceiling: { level: 'read', hold: 'asked' }, how: null, why: 'This agent did not answer in time.' }, write: null })
    await settle()
    assert.equal(ended, 0, 'nothing has ended while the agent has not answered')
    agent.answer(ending)
    await settle()
    assert.equal(ended, 1, 'and once it has, whoever asked is told, once')
    assert.deepEqual(agent.asked, ['sandbox=read-only'], 'the attempt that was given up on sets nothing more')
  })
}

test('a hold that ended inside the time it waits has nothing to tell of, and neither has one whose agent never answers', { timeout: 10_000 }, async () => {
  let ended = 0
  const tell = () => { ended += 1 }
  const control = { settings: [{ option: 'sandbox', value: 'read-only' }], how: 'Read-only sandbox' }
  const kept = await holdGrant(session('absent'), { ...NO_LIMITS, level: 'read' }, { ceiling: control }, '/w', 1_000, tell)
  assert.equal(kept.level?.ceiling.hold, 'held', 'it answered in time')
  const refused = await holdGrant(session('absent', 'refuses'), { ...NO_LIMITS, level: 'read' }, { ceiling: control }, '/w', 1_000, tell)
  assert.equal(refused.level?.ceiling.hold, 'asked', 'it was turned away in time')
  const never = await holdGrant({ options: session('absent').options, setOption: () => new Promise<void>(() => {}) }, { ...NO_LIMITS, level: 'read' }, { ceiling: control }, '/w', 30, tell)
  assert.equal(never.level?.why, 'This agent did not answer in time.')
  await settle()
  assert.equal(ended, 0)
})

test('a notice that fails when a hold that was given up on is told of does not become an unhandled rejection, and the hold is still told of once', { timeout: 10_000 }, async () => {
  const unhandled: unknown[] = []
  const listen = (reason: unknown) => { unhandled.push(reason) }
  process.on('unhandledRejection', listen)
  try {
    const inner = session('absent')
    const agent = answeringLate(inner.options, inner.setOption)
    let ended = 0
    await holdGrant(agent, { ...NO_LIMITS, level: 'read' }, { ceiling: { settings: [{ option: 'sandbox', value: 'read-only' }], how: 'Read-only sandbox' } }, '/w', 30, () => { ended += 1; throw new Error('the notice failed') })
    agent.answer('lands')
    await settle()
    assert.equal(ended, 1)
    assert.deepEqual(unhandled, [])
  } finally { process.off('unhandledRejection', listen) }
})

test('a hold that was given up on and then ends in an error, its agent not being readable once it has answered, is told of once, and the error is not an unhandled rejection', { timeout: 10_000 }, async () => {
  const unhandled: unknown[] = []
  const listen = (reason: unknown) => { unhandled.push(reason) }
  process.on('unhandledRejection', listen)
  try {
    const inner = session('absent')
    const agent = answeringLate(inner.options, inner.setOption)
    let readable = true
    // The control is taken at last, and what the agent reports after it cannot be read: the read-back of the attempt that was given up on throws.
    const unreadable = {
      options: (): readonly ConfigOption[] => { if (!readable) throw new Error('the options could not be read'); return agent.options() },
      setOption: async (id: string, value: OptionValue): Promise<void> => { await agent.setOption(id, value); readable = false },
    }
    let ended = 0
    const hold = await holdGrant(unreadable, { ...NO_LIMITS, level: 'read' }, { ceiling: { settings: [{ option: 'sandbox', value: 'read-only' }], how: 'Read-only sandbox' } }, '/w', 30, () => { ended += 1 })
    assert.equal(hold.level?.why, 'This agent did not answer in time.')
    await settle()
    assert.equal(ended, 0, 'nothing has ended while the agent has not answered')
    agent.answer('lands')
    await settle()
    assert.equal(ended, 1, 'an attempt that ends in an error is told of too')
    assert.deepEqual(unhandled, [])
  } finally { process.off('unhandledRejection', listen) }
})

// ------------------------------------------------------------ a hold says so when it gives up, while the call it gave up on is not over

test('a hold that gives up on its agent says so, once, as it gives up and before it answers: the call it gave up on is not over, and may yet change what it read back', { timeout: 10_000 }, async () => {
  const inner = session('absent')
  const agent = answeringLate(inner.options, inner.setOption)
  const told: string[] = []
  const control = { settings: [{ option: 'sandbox', value: 'read-only' }, { option: 'network', value: false }], how: 'Read-only sandbox' }
  const hold = await holdGrant(agent, { ...NO_LIMITS, level: 'read' }, { ceiling: control }, '/w', 30, () => { told.push('ended') }, () => { told.push('gave up') })
  assert.equal(hold.level?.why, 'This agent did not answer in time.')
  assert.deepEqual(told, ['gave up'], 'whoever asked knew before the hold came back, and the call has not ended')
  await settle()
  assert.deepEqual(told, ['gave up'], 'once, however long the agent takes')
  agent.answer('lands')
  await settle()
  assert.deepEqual(told, ['gave up', 'ended'], 'and the end of the call is told of after it')
})

for (const ending of ENDINGS) {
  test(`a hold that ended inside the time it waits never says it gave up, whether its agent took the control or turned it away (${ending})`, { timeout: 10_000 }, async () => {
    let gaveUp = 0
    const control = { settings: [{ option: 'sandbox', value: 'read-only' }], how: 'Read-only sandbox' }
    const hold = await holdGrant(session('absent', ending === 'lands' ? 'takes' : 'refuses'), { ...NO_LIMITS, level: 'read' }, { ceiling: control }, '/w', 1_000, undefined, () => { gaveUp += 1 })
    assert.equal(hold.level?.ceiling.hold, ending === 'lands' ? 'held' : 'asked')
    await settle()
    assert.equal(gaveUp, 0)
  })
}

test('a notice of giving up that fails does not stop the hold from answering, and is not an unhandled error', { timeout: 10_000 }, async () => {
  const unhandled: unknown[] = []
  const listen = (reason: unknown) => { unhandled.push(reason) }
  process.on('unhandledRejection', listen)
  process.on('uncaughtException', listen)
  try {
    const inner = session('absent')
    const agent = answeringLate(inner.options, inner.setOption)
    let tried = 0
    const hold = await holdGrant(agent, { ...NO_LIMITS, level: 'read' }, { ceiling: { settings: [{ option: 'sandbox', value: 'read-only' }], how: 'Read-only sandbox' } }, '/w', 30, undefined, () => { tried += 1; throw new Error('the notice failed') })
    assert.equal(hold.level?.why, 'This agent did not answer in time.', 'it answered as a hold that gave up answers')
    assert.equal(tried, 1)
    agent.answer('lands')
    await settle()
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', listen)
    process.off('uncaughtException', listen)
  }
})

const HELD_BOTH: GrantHold = {
  level: { ceiling: { level: 'edit', hold: 'held' }, how: 'Workspace sandbox', why: null },
  write: { hold: 'held', how: 'Workspace sandbox', why: null, temporary: true },
}

test('askedHold keeps nothing of a hold but what it asked: every dimension it called held is only asked, with no way it was held, and says why; one that was asked already, or was never narrowed, is left as it was', () => {
  const why = 'Something was not settled.'
  assert.deepEqual(askedHold(HELD_BOTH, why), { level: { ceiling: { level: 'edit', hold: 'asked' }, how: null, why }, write: { hold: 'asked', how: null, why } })
  const mixed: GrantHold = { level: HELD_BOTH.level, write: { hold: 'asked', how: null, why: 'It may also change /elsewhere.' } }
  assert.deepEqual(askedHold(mixed, why), { level: { ceiling: { level: 'edit', hold: 'asked' }, how: null, why }, write: { hold: 'asked', how: null, why: 'It may also change /elsewhere.' } }, 'the reason a dimension was only asked is not replaced')
  assert.deepEqual(askedHold({ level: null, write: HELD_BOTH.write }, why), { level: null, write: { hold: 'asked', how: null, why } }, 'a level the grant does not narrow stays none')
  assert.deepEqual(askedHold({ level: HELD_BOTH.level, write: null }, why), { level: { ceiling: { level: 'edit', hold: 'asked' }, how: null, why }, write: null })
  assert.deepEqual(askedHold({ level: null, write: null }, why), { level: null, write: null })
  assert.equal(HELD_BOTH.level?.ceiling.hold, 'held', 'what it was given is not changed')
  assert.match(UNSETTLED, /slow to answer an earlier request/)
})

// ------------------------------------------------------------------------------------- a set that is refused leaves the controls as they were

/** A desk whose runtime holds levels by a sandbox control and whose watched chats refuse limits that cannot be held, and a chat of it. */
const refusing = async (t: TestContext, options: Parameters<typeof start>[0] = {}, holds: HoldFake = new HoldFake()) => {
  const h = await start(options, undefined, holds)
  t.after(() => stop(h))
  await h.host.call('app/state/set', { patch: { unheldCeilings: { watched: 'refuse' } } })
  const work = await realpath(tempDir('grant-hold-put-back-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  return { holds, h, work, chat, at: { runtime: holds.info.id, sessionId: chat.id }, handle: holds.held[0]! }
}

test('a set that is refused after its level was set leaves the controls and the claim of the limits stored as they were: a held read level stays held, and the sandbox stays read only', { timeout: 10_000 }, async (t) => {
  const { h, work, chat, at, handle } = await refusing(t)
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'held')
  assert.equal(handle.sandbox, 'read-only')
  // The level it asks for is set on the runtime before its folders turn out not to be held, and the policy then refuses the whole set.
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } }), /cannot hold these limits here/)
  assert.equal(handle.sandbox, 'read-only', 'the control is where the stored limits had it')
  const view = await h.host.call('session/grant', at)
  assert.equal(view.grant?.level, 'read', 'what is stored is what was stored')
  assert.deepEqual(view.dims, { level: { hold: 'held', how: 'Read-only sandbox', why: null } }, 'and it is held, as it is proved again on the handle')
  assert.deepEqual(told(h, String(chat.id)), { level: 'read', hold: 'held' })
})

test('a set that is refused on a conversation with nothing stored puts the options back to the values they had, and claims nothing', { timeout: 10_000 }, async (t) => {
  const { h, work, at, handle } = await refusing(t)
  assert.equal(handle.sandbox, 'full')
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } }), /cannot hold these limits here/)
  assert.equal(handle.sandbox, 'full', 'the control is where the agent had it')
  assert.deepEqual(await h.host.call('session/grant', at), { grant: null, source: 'none', editable: true, folders: [work], pending: false, dims: {} })
})

test('a set that is refused tells every window what the host now claims of the limits stored, as it proves them again', { timeout: 10_000 }, async (t) => {
  const { holds, h, work, chat, at } = await refusing(t)
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'held')
  const claimed = () => client.events.filter((event): event is Extract<AgentEvent, { type: 'session/settings' }> => event.type === 'session/settings' && event.sessionId === chat.id).at(-1)?.settings.grant?.dims.level?.hold
  await until(() => claimed() === 'held', 5_000, 'the window to be told the limits are held')
  // The runtime now answers elsewhere: the set is refused, and what is stored can no longer be proved on the handle.
  holds.habit = 'settlesElsewhere'
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } }), /cannot hold these limits here/)
  assert.equal((await h.host.call('session/grant', at)).dims.level?.hold, 'asked')
  await until(() => claimed() === 'asked', 5_000, 'the window to be told the limits are only asked now')
})

// ----------------------------------------------------------------------------- a set is queued on the handle the conversation has when it runs

/**
 * `holdingFirst` for what is set once the conversation holds the handle: what an open sets on it before that, to put the options
 * a conversation had back, is not the hold, and is neither waited on nor counted.
 */
const holdingPublished = (handle: HoldSession, published: () => boolean) => {
  const asked: string[] = []
  let release = () => {}
  const answer = new Promise<void>((resolve) => { release = resolve })
  const original = handle.setOption.bind(handle)
  handle.setOption = async (id: string, value: OptionValue) => {
    if (!published()) return original(id, value)
    asked.push(String(value))
    if (asked.length === 1) await answer
    return original(id, value)
  }
  return { asked, release: () => release() }
}

/**
 * A conversation whose first handle is held up in the middle of setting its second limits, with one more request queued behind
 * that on the same handle, and which is then opened again: the open is held up on the new handle, in the middle of holding the
 * limits that were stored when it began. `letGo` ends every wait, so that a test that fails does not leave the desk waiting on one.
 */
const replaced = async (t: TestContext, next: CapabilityGrant | null) => {
  const holds = new OpensAgain()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-replaced-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'held')
  const first = holds.held[0]!
  const onFirst = holdingFirst(first)
  const onReopened: Array<ReturnType<typeof holdingPublished>> = []
  const letGo = () => { onFirst.release(); for (const one of onReopened) one.release() }
  try {
    const second = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit' } })
    second.catch(() => {})
    await until(() => onFirst.asked.length === 1, 5_000, 'the host to be setting the second limits on the first handle')
    const third = h.host.call('session/grant/set', { ...at, grant: next })
    third.catch(() => {})
    await settle()
    holds.opened = (handle) => { onReopened.push(holdingPublished(handle, () => h.host.registry.get(holds.info.id, chat.id)?.live != null)) }
    await h.host.call('session/close', at)
    holds.sessions.delete(String(chat.id))
    const reopening = h.host.call('session/resume', at)
    reopening.catch(() => {})
    await until(() => onReopened.length === 1 && onReopened[0]!.asked.length === 1, 5_000, 'the host to be holding the stored limits on the new handle')
    return { h, work, at, first, onFirst, second, third, reopening, onReopened: onReopened[0]!, replacement: holds.held.at(-1)!, letGo }
  } catch (error) {
    letGo()
    throw error
  }
}

test('a set that waited its turn on a handle that has since been replaced is queued again on the handle the conversation has, behind what is being held on it', { timeout: 15_000 }, async (t) => {
  const { h, at, first, onFirst, second, third, reopening, onReopened: held, replacement, letGo } = await replaced(t, { ...NO_LIMITS, level: 'edit' })
  try {
    assert.notEqual(replacement, first)
    assert.deepEqual(held.asked, ['read-only'], 'what the open holds is what was stored when it began')
    onFirst.release()
    await second
    await settle()
    assert.deepEqual(held.asked, ['read-only'], 'the set that waited is not run on the new handle while the open is still holding it')
    held.release()
    await Promise.all([reopening, third])
    assert.deepEqual(held.asked, ['read-only', 'workspace'], 'it runs there once the open is done, and so is the last to have set the controls')
    assert.equal(replacement.sandbox, 'workspace')
    const view = await h.host.call('session/grant', at)
    assert.equal(view.grant?.level, 'edit', 'what is stored is the last that was asked')
    assert.deepEqual(view.dims, { level: { hold: 'held', how: 'Workspace sandbox', why: null } }, 'and what is claimed of the handle is what was proved of it last')
  } finally { letGo() }
})

test('a clear that waited its turn on a handle that has since been replaced is run behind what is being held on the handle the conversation has', { timeout: 15_000 }, async (t) => {
  const { h, work, at, onFirst, second, third: clear, reopening, onReopened: held, letGo } = await replaced(t, null)
  try {
    onFirst.release()
    await second
    await settle()
    assert.equal((await h.host.call('session/grant', at)).grant?.level, 'edit', 'the clear has not run: the open is still holding the handle it waits on')
    held.release()
    await Promise.all([reopening, clear])
    assert.deepEqual(await h.host.call('session/grant', at), { grant: null, source: 'none', editable: true, folders: [work], pending: false, dims: {} }, 'and then it has')
  } finally { letGo() }
})

test('a set that was reading the disk for its folders when the conversation got a new handle is queued again on that handle, behind what is being held on it', { timeout: 15_000 }, async (t) => {
  const holds = new OpensAgain()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-hold-replaced-disk-'))
  const sub = join(work, 'sub')
  await fsPromises.mkdir(sub)
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'held')
  let reached = false
  let letDiskGo = () => {}
  const disk = new Promise<void>((resolve) => { letDiskGo = resolve })
  const real = fsPromises.realpath
  const hook = t.mock.method(fsPromises, 'realpath', async (...args: Parameters<typeof real>) => {
    if (!reached && String(args[0]) === sub) { reached = true; await disk }
    return real(...args)
  })
  syncBuiltinESMExports()
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports() })
  const onReopened: Array<ReturnType<typeof holdingPublished>> = []
  const letGo = () => { letDiskGo(); for (const one of onReopened) one.release() }
  try {
    const setting = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [sub] } })
    setting.catch(() => {})
    await until(() => reached, 5_000, 'the host to be reading the disk for the grant\'s folder')
    holds.opened = (handle) => { onReopened.push(holdingPublished(handle, () => h.host.registry.get(holds.info.id, chat.id)?.live != null)) }
    await h.host.call('session/close', at)
    holds.sessions.delete(String(chat.id))
    const reopening = h.host.call('session/resume', at)
    reopening.catch(() => {})
    await until(() => onReopened.length === 1 && onReopened[0]!.asked.length === 1, 5_000, 'the host to be holding the stored limits on the new handle')
    const held = onReopened[0]!
    letDiskGo()
    await settle()
    assert.deepEqual(held.asked, ['read-only'], 'the set is not run on the new handle while the open is still holding it')
    held.release()
    await Promise.all([reopening, setting])
    assert.deepEqual(held.asked, ['read-only', 'workspace'], 'it runs there once the open is done')
    assert.deepEqual((await h.host.call('session/grant', at)).grant, { ...NO_LIMITS, level: 'edit', write: [sub] })
  } finally { letGo() }
})

test('a put-back waits on its agent a bounded time too: a set that is refused is still refused when the agent will not take its options back', { timeout: 10_000 }, async (t) => {
  const { h, work, at, handle } = await refusing(t, { holdWaitMs: 50 })
  const set = handle.setOption.bind(handle)
  let heard = 0
  handle.setOption = (id: string, value: OptionValue) => (heard++ === 0 ? set(id, value) : new Promise<void>(() => {}))
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } }), /cannot hold these limits here/)
  assert.equal(heard, 2, 'the options were asked to go back, and the refusal was not held up by the agent that did not answer')
})

test('a set that is refused puts back what is stored when it is turned away, not what was stored when it began: a helper left narrower limits meanwhile, by the deletion of its parent, is held to them', { timeout: 15_000 }, async (t) => {
  const holds = new OpensAgain()
  const work = await realpath(tempDir('grant-put-back-carried-'))
  const h = await deskStoring(t, holds, { rows: [['c-parent', body({ level: 'read' })], ['c-helper', body({ level: 'edit' })]], edges: [['c-helper', 'c-parent']] })
  await h.host.call('app/state/set', { patch: { unheldCeilings: { watched: 'refuse' } } })
  const at = { runtime: holds.info.id, sessionId: sessionId('c-helper') }
  await h.host.call('session/resume', { ...at, options: { cwd: work } })
  const handle = holds.held.at(-1)!
  const { asked, release } = holdingFirst(handle)
  try {
    const setting = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
    setting.catch(() => {})
    await until(() => asked.length === 1, 5_000, 'the host to be setting the helper\'s limits')
    // While the agent is being asked, its parent is deleted: the helper is left what the parent held it to, as a row of its own.
    await h.host.call('session/delete', { runtime: holds.info.id, sessionId: sessionId('c-parent') })
    assert.equal((await grantOf(h, 'c-helper')).grant?.level, 'read', 'the helper was left the limits its parent held')
    release()
    await assert.rejects(setting, /cannot hold these limits here/)
    assert.deepEqual(asked, ['workspace', 'read-only'], 'the controls were then put to what is stored now')
    assert.equal(handle.sandbox, 'read-only', 'a helper is not left on the wider controls it had when its set began')
    const view = await grantOf(h, 'c-helper')
    assert.equal(view.source, 'carried')
    assert.deepEqual(view.dims, { level: { hold: 'held', how: 'Read-only sandbox', why: null } }, 'and they are claimed, as they are proved again')
    assert.deepEqual(told(h, 'c-helper'), { level: 'read', hold: 'held' })
  } finally { release() }
})

test('a set that is refused is refused for its own reason when its controls cannot be put back either: nothing is claimed of them, and what is stored stays as it was', { timeout: 10_000 }, async (t) => {
  const { h, work, chat, at, handle } = await refusing(t)
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'held')
  const set = handle.setOption.bind(handle)
  const read = handle.options.bind(handle)
  // The second set is read back as every set is. The agent then stops answering, as it is asked to take its options back.
  let stage: 'asking' | 'set' | 'gone' = 'asking'
  handle.setOption = async (id: string, value: OptionValue) => { await set(id, value); stage = 'set' }
  handle.options = () => {
    if (stage === 'gone') throw new Error('the agent went away')
    const reported = read()
    if (stage === 'set') stage = 'gone'
    return reported
  }
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } }), /cannot hold these limits here/)
  assert.equal(stage, 'gone', 'the controls were asked to go back, and the agent could not be read')
  assert.equal(handle.sandbox, 'workspace', 'so they stay where the refused set put them')
  const view = await h.host.call('session/grant', at)
  assert.equal(view.grant?.level, 'read', 'what is stored is what was stored')
  assert.deepEqual(view.dims, {}, 'and nothing is claimed of a handle that cannot be read')
  assert.deepEqual(told(h, String(chat.id)), { level: 'read', hold: 'asked' })
})

// -------------------------------------------------------- what an attempt that was given up on does to a claim a later hold has made

for (const ending of ENDINGS) {
  test(`a control that an attempt given up on ${ending === 'lands' ? 'sets' : 'is turned away for'} after a later hold read the handle back leaves nothing claimed of it, in the view and for the gate, and every window is told: until then the later hold is only asked`, { timeout: 10_000 }, async (t) => {
    const holds = new HoldFake()
    const h = await start({ holdWaitMs: 50 }, undefined, holds)
    t.after(() => stop(h))
    const work = await realpath(tempDir('grant-late-hold-'))
    const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
    const at = { runtime: holds.info.id, sessionId: chat.id }
    const client = await Client.connect(h.server)
    t.after(() => client.close())
    const handle = holds.held[0]!
    const agent = lateOn(handle)
    try {
      // The agent does not answer the first set in time: what was asked is stored and only asked, and the hold is given up on.
      const first = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
      assert.equal(first.dims.level?.hold, 'asked')
      // The second set has its turn and reads the handle back as it set it. But the first control is not over, and may still change
      // the handle, so what the second read is not known to be where it stays: it is only asked, and says why.
      const second = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit' } })
      assert.deepEqual(second.dims, { level: { hold: 'asked', how: null, why: UNSETTLED } })
      assert.deepEqual(told(h, String(chat.id)), { level: 'edit', hold: 'asked' })
      await until(() => claimedTo(client, chat.id) === 'asked', 5_000, 'the window to be told the limits are only asked')
      assert.deepEqual(agent.asked, ['sandbox=read-only', 'sandbox=workspace'])
      // The agent answers the first at last. What it read back of the handle in between is no longer known to be true of it.
      agent.answer(ending)
      await until(() => claimedTo(client, chat.id) === undefined, 5_000, 'the window to be told nothing is claimed any more')
      const view = await h.host.call('session/grant', at)
      assert.equal(view.grant?.level, 'edit', 'what is stored is what was asked last')
      assert.deepEqual(view.dims, {}, 'and nothing is claimed of a handle an earlier attempt may have set since')
      assert.deepEqual(told(h, String(chat.id)), { level: 'edit', hold: 'asked' })
      assert.equal(handle.sandbox, ending === 'lands' ? 'read-only' : 'workspace', 'the control is where the agent left it')
    } finally { agent.answer() }
  })

  test(`a put-back that was given up on and ${ending === 'lands' ? 'sets' : 'is turned away for'} its control after a later hold read the handle back leaves nothing claimed of it either`, { timeout: 10_000 }, async (t) => {
    const { h, work, chat, at, handle } = await refusing(t, { holdWaitMs: 50 })
    const client = await Client.connect(h.server)
    t.after(() => client.close())
    // The refused set's own control is the first the agent is asked for, and the put-back's is the second: that is the one it does not answer in time.
    const agent = lateOn(handle, 2)
    try {
      await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } }), /cannot hold these limits here/)
      assert.deepEqual(agent.asked, ['sandbox=workspace', 'sandbox=full'], 'the options were asked to go back, and the refusal was not held up by the agent that did not answer')
      // A watched chat that stores limits it cannot prove is the default (this desk was told to refuse them): the next set is stored, and says why it is only asked.
      await h.host.call('app/state/set', { patch: { unheldCeilings: { watched: 'seat' } } })
      const second = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
      assert.deepEqual(second.dims, { level: { hold: 'asked', how: null, why: UNSETTLED } }, 'the put-back is not over, so what it read back is not known to be where it stays')
      assert.deepEqual(told(h, String(chat.id)), { level: 'read', hold: 'asked' })
      await until(() => claimedTo(client, chat.id) === 'asked', 5_000, 'the window to be told the limits are only asked')
      agent.answer(ending)
      await until(() => claimedTo(client, chat.id) === undefined, 5_000, 'the window to be told nothing is claimed any more')
      const view = await h.host.call('session/grant', at)
      assert.equal(view.grant?.level, 'read', 'what is stored is what was asked last')
      assert.deepEqual(view.dims, {})
      assert.deepEqual(told(h, String(chat.id)), { level: 'read', hold: 'asked' })
      assert.equal(handle.sandbox, ending === 'lands' ? 'full' : 'read-only', 'the control is where the agent left it')
    } finally { agent.answer() }
  })

  test(`a put-back whose restore was given up on and ${ending === 'lands' ? 'sets' : 'is turned away for'} its control after the limits stored were held again leaves nothing claimed of them: until then they are only asked`, { timeout: 10_000 }, async (t) => {
    const { h, work, chat, at, handle } = await refusing(t, { holdWaitMs: 50 })
    const client = await Client.connect(h.server)
    t.after(() => client.close())
    assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'held')
    handle.sandbox = 'full'
    // From here the agent is asked for the refused set's own control, then for what puts it back, which it does not answer in time, and then for what is stored.
    const agent = lateOn(handle, 2)
    try {
      await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } }), /cannot hold these limits here/)
      assert.deepEqual(agent.asked, ['sandbox=workspace', 'sandbox=full', 'sandbox=read-only'], 'what is stored is held again, on top of what was asked to go back')
      assert.deepEqual((await h.host.call('session/grant', at)).dims, { level: { hold: 'asked', how: null, why: UNSETTLED } }, 'it read back as it was set, and the restore is not over: that is not known to be where it stays')
      assert.deepEqual(told(h, String(chat.id)), { level: 'read', hold: 'asked' })
      await until(() => claimedTo(client, chat.id) === 'asked', 5_000, 'the window to be told the limits are only asked')
      agent.answer(ending)
      await until(() => claimedTo(client, chat.id) === undefined, 5_000, 'the window to be told nothing is claimed any more')
      assert.deepEqual((await h.host.call('session/grant', at)).dims, {})
      assert.deepEqual(told(h, String(chat.id)), { level: 'read', hold: 'asked' })
      assert.equal(handle.sandbox, ending === 'lands' ? 'full' : 'read-only', 'the control is where the agent left it')
    } finally { agent.answer() }
  })
}

// ----------------------------------------- a hold is held only where no call that was given up on can still change what it read back

test('a hold that runs while an earlier control, given up on, has been taken by its agent and not yet replied to is only asked, in the view and for the gate: it reads held again once the agent has replied and a hold has since proved the handle', { timeout: 10_000 }, async (t) => {
  const holds = new HoldFake()
  const h = await start({ holdWaitMs: 50 }, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-unsettled-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  const handle = holds.held[0]!
  const agent = replyingLateOn(handle)
  try {
    // The agent takes the first control and says so late: the hold is given up on, and the handle is where it was set.
    const first = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
    assert.deepEqual(first.dims, { level: { hold: 'asked', how: null, why: 'This agent did not answer in time.' } })
    assert.equal(handle.sandbox, 'read-only', 'the control was taken')
    // A later hold reads the handle back as it set it. The call before it is not over, though, and an agent can apply a write before
    // it replies: that read is not known to be where the handle stays, and is only asked.
    const second = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit' } })
    assert.deepEqual(agent.asked, ['sandbox=read-only', 'sandbox=workspace'])
    assert.equal(handle.sandbox, 'workspace', 'and it did read back as it was set')
    assert.deepEqual(second.dims, { level: { hold: 'asked', how: null, why: UNSETTLED } })
    assert.deepEqual(told(h, String(chat.id)), { level: 'edit', hold: 'asked' })
    await until(() => claimedTo(client, chat.id) === 'asked', 5_000, 'the window to be told the limits are only asked')
    // The agent replies at last: nothing is claimed until a hold proves the handle again.
    agent.reply()
    await until(() => claimedTo(client, chat.id) === undefined, 5_000, 'the window to be told nothing is claimed any more')
    assert.deepEqual((await h.host.call('session/grant', at)).dims, {})
    assert.deepEqual(told(h, String(chat.id)), { level: 'edit', hold: 'asked' })
    // A hold that runs after that reads as it is read: nothing is outstanding on the handle.
    const third = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
    assert.deepEqual(third.dims, { level: { hold: 'held', how: 'Read-only sandbox', why: null } })
    assert.deepEqual(told(h, String(chat.id)), { level: 'read', hold: 'held' })
    await until(() => claimedTo(client, chat.id) === 'held', 5_000, 'the window to be told the limits are held again')
  } finally { agent.reply() }
})

test('a hold that was running when an earlier control, given up on, was taken at last is only asked, though nothing is outstanding when it ends: what it read back may be what that control then changed', { timeout: 20_000 }, async (t) => {
  const holds = new OpensAgain(true)
  // This test holds its second hold up for a few turns, while the first call ends, so the hold's own wait is longer than the other tests' 50 ms: a slow machine must not make it give up on itself.
  const h = await start({ holdWaitMs: 400 }, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-unsettled-epoch-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  const handle = holds.held[0]!
  // The second hold is held up on the folders its agent reports, which is after it has set and read back its level.
  let gated = false
  let release = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  let waiting = () => {}
  const waited = new Promise<void>((resolve) => { waiting = resolve })
  Object.assign(handle, { writeRoots: async () => { if (gated) { waiting(); await gate } return roots({ roots: [work] }) } })
  const agent = lateOn(handle)
  try {
    const first = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
    assert.equal(first.dims.level?.hold, 'asked')
    gated = true
    const second = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
    second.catch(() => {})
    await Promise.race([waited, new Promise((_, reject) => setTimeout(() => reject(new Error('the second hold never reached the folders')), 10_000))])
    assert.equal(handle.sandbox, 'workspace', 'the second hold has set its level, and read it back')
    // The first control is taken at last, over the level the second hold set and read back: it now holds the handle at the first's level.
    agent.answer('lands')
    await settle()
    assert.equal(handle.sandbox, 'read-only', 'the late control took')
    release()
    const view = await second
    assert.deepEqual(view.dims, {
      level: { hold: 'asked', how: null, why: UNSETTLED },
      write: { hold: 'asked', how: null, why: UNSETTLED },
    }, 'it was not outstanding when it ended, but it had begun while it was, and the level it read back is not where the handle is')
    assert.deepEqual(told(h, String(chat.id)), { level: 'edit', hold: 'asked' })
    // The next hold begins after the reply, and reads as it is read.
    gated = false
    const third = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
    assert.equal(third.dims.level?.hold, 'held')
    assert.equal(third.dims.write?.hold, 'held')
    assert.deepEqual(told(h, String(chat.id)), { level: 'edit', hold: 'held' })
  } finally { agent.answer(); release() }
})

test('where limits that cannot be held are refused, a set that runs while an earlier control is not over is turned away, for it cannot prove them, and what is stored stays: it is held when it is run again after the reply', { timeout: 10_000 }, async (t) => {
  const { h, work, chat, at, handle } = await refusing(t, { holdWaitMs: 50 })
  const agent = replyingLateOn(handle)
  try {
    // The first set is turned away because its agent did not answer in time, and its put-back is the second control it is asked for.
    await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } }), /cannot hold these limits here: This agent did not answer in time\./)
    assert.deepEqual(await h.host.call('session/grant', at), { grant: null, source: 'none', editable: true, folders: [work], pending: false, dims: {} })
    await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } }), (error: unknown) =>
      error instanceof Error && error.message.includes(`cannot hold these limits here: ${UNSETTLED}`))
    assert.deepEqual(await h.host.call('session/grant', at), { grant: null, source: 'none', editable: true, folders: [work], pending: false, dims: {} }, 'nothing was stored by it')
    assert.equal(told(h, String(chat.id)), null)
    agent.reply()
    await settle()
    const stored = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
    assert.deepEqual(stored.dims, { level: { hold: 'held', how: 'Read-only sandbox', why: null } })
  } finally { agent.reply() }
})

test('the limits a conversation stores are held again on a handle it is resumed on while an earlier control on that handle is not over: they are only asked then, and held again by a resume after the reply', { timeout: 15_000 }, async (t) => {
  const holds = new OpensAgain()
  const work = await realpath(tempDir('grant-unsettled-open-'))
  const h = await deskStoring(t, holds, { rows: [['c-open', body({ level: 'read' })]] }, { holdWaitMs: 50 })
  const at = { runtime: holds.info.id, sessionId: sessionId('c-open') }
  const resume = () => h.host.call('session/resume', { ...at, options: { cwd: work } })
  const opened = await resume()
  assert.equal(opened.settings?.grant?.dims.level?.hold, 'held', 'a handle nothing is outstanding on')
  const handle = holds.held.at(-1)!
  const agent = replyingLateOn(handle)
  try {
    // A set whose agent takes the control and does not reply in time.
    const set = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
    assert.deepEqual(set.dims, { level: { hold: 'asked', how: null, why: 'This agent did not answer in time.' } })
    // The conversation is resumed on the handle it has: the limits it stores are held again, and read back as they were set.
    const again = await resume()
    assert.equal(holds.held.at(-1), handle, 'the same handle')
    assert.deepEqual(agent.asked, ['sandbox=read-only', 'sandbox=read-only'])
    assert.deepEqual(again.settings?.grant?.dims, { level: { hold: 'asked', how: null, why: UNSETTLED } })
    assert.deepEqual(told(h, 'c-open'), { level: 'read', hold: 'asked' })
    agent.reply()
    await settle()
    assert.deepEqual((await grantOf(h, 'c-open')).dims, {}, 'nothing is claimed once the agent has replied, until a hold proves the handle')
    const last = await resume()
    assert.deepEqual(last.settings?.grant?.dims, { level: { hold: 'held', how: 'Read-only sandbox', why: null } })
    assert.deepEqual(told(h, 'c-open'), { level: 'read', hold: 'held' })
  } finally { agent.reply() }
})

test('what an agent has not replied to is outstanding on its own handle: another conversation, and the same conversation on a handle it is opened on again, are held as they were', { timeout: 15_000 }, async (t) => {
  const holds = new OpensAgain()
  const h = await start({ holdWaitMs: 50 }, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-unsettled-handles-'))
  const open = () => h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const [stuck, other] = [await open(), await open()]
  const stuckAt = { runtime: holds.info.id, sessionId: stuck.id }
  const agent = replyingLateOn(holds.held[0]!)
  try {
    assert.equal((await h.host.call('session/grant/set', { ...stuckAt, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'asked', 'its agent did not reply in time')
    const elsewhere = await h.host.call('session/grant/set', { runtime: holds.info.id, sessionId: other.id, grant: { ...NO_LIMITS, level: 'read' } })
    assert.deepEqual(elsewhere.dims, { level: { hold: 'held', how: 'Read-only sandbox', why: null } }, 'another conversation has nothing outstanding')
    // The same conversation, opened again on a new handle: what an earlier handle was not replied to says nothing of this one.
    await h.host.call('session/close', stuckAt)
    holds.sessions.delete(String(stuck.id))
    const reopened = await h.host.call('session/resume', { ...stuckAt, options: { cwd: work } })
    assert.notEqual(holds.held.at(-1), holds.held[0], 'a handle of its own')
    assert.deepEqual(reopened.settings?.grant?.dims, { level: { hold: 'held', how: 'Read-only sandbox', why: null } })
  } finally { agent.reply() }
})

// ----------------------------------------------------- what a set that is turned away puts back, and in what order, and where it is not held

test('a set that is turned away puts back everything it set before it holds what is stored again: an option it changed that those limits do not name is back where it was, and what they name is held on top of it', { timeout: 10_000 }, async (t) => {
  const holds = new HoldFake()
  // The level an edit set holds is two controls, and the read level stored holds only the first.
  ;(holds as { info: RuntimeInfo }).info = { ...holds.info, ceilings: { ...HOLD_CEILINGS, edit: { settings: [{ option: 'sandbox', value: 'workspace' }, { option: 'uppercase', value: true }], how: 'Workspace sandbox' } } }
  const { h, work, chat, at, handle } = await refusing(t, {}, holds)
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'held')
  // Someone with the agent loosens its sandbox: what is stored is not what the handle is at, and what a put-back restores is that.
  handle.sandbox = 'full'
  const asked: string[] = []
  const original = handle.setOption.bind(handle)
  handle.setOption = async (id: string, value: OptionValue) => { asked.push(`${id}=${String(value)}`); return original(id, value) }
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } }), /cannot hold these limits here/)
  assert.deepEqual(asked, ['sandbox=workspace', 'uppercase=true', 'sandbox=full', 'uppercase=false', 'sandbox=read-only'], 'what the set changed goes back first, and the limits stored are held after it')
  assert.equal(handle.options().find((option) => option.id === 'uppercase')?.currentValue, false, 'the option the stored limits do not name is where it was')
  assert.equal(handle.sandbox, 'read-only', 'the stored limits are what the sandbox is held at')
  assert.deepEqual((await h.host.call('session/grant', at)).dims, { level: { hold: 'held', how: 'Read-only sandbox', why: null } })
  assert.deepEqual(told(h, String(chat.id)), { level: 'read', hold: 'held' })
})

test('a set that is turned away on a conversation that became a Seat meanwhile puts its controls back to what they were, and holds nothing of what is stored: a Seat keeps the limits it was opened with', { timeout: 10_000 }, async (t) => {
  const { holds, h, work, chat, at, handle } = await refusing(t)
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'held')
  handle.sandbox = 'full'
  const asked: string[] = []
  let reached = false
  let release = () => {}
  const answer = new Promise<void>((resolve) => { release = resolve })
  const original = handle.setOption.bind(handle)
  handle.setOption = async (id: string, value: OptionValue) => {
    asked.push(`${id}=${String(value)}`)
    if (asked.length === 1) { reached = true; await answer }
    return original(id, value)
  }
  const setting = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
  setting.catch(() => {})
  await until(() => reached, 5_000, 'the host to be setting the limits')
  h.host.registry.seatAs(holds.info.id, chat.id, { agent: 'writer', name: 'Writer', briefDigest: 'digest', standing: { kind: 'permission', permission: 'read' }, seatLabel: 'Hold Fake', passedOver: [], ceiling: { level: 'read', hold: 'asked' }, ceilingNote: null })
  release()
  await assert.rejects(setting, /A seat keeps the limits it was opened with/)
  assert.deepEqual(asked, ['sandbox=workspace', 'sandbox=full'], 'the control was put back to what it was, and what is stored was not set on a Seat')
  assert.equal(handle.sandbox, 'full')
  assert.deepEqual(await h.host.call('session/grant', at), { grant: grantOfCeiling('read'), source: 'seat', editable: false, pending: false, dims: {} })
  assert.deepEqual(told(h, String(chat.id)), { level: 'read', hold: 'asked' })
})

test('a set that is turned away on a conversation that became a Seat while the limits stored were being held again does not claim them: a Seat keeps the limits it was opened with', { timeout: 10_000 }, async (t) => {
  const { holds, h, work, chat, at, handle } = await refusing(t)
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'held')
  handle.sandbox = 'full'
  const asked: string[] = []
  let reached = false
  let release = () => {}
  const answer = new Promise<void>((resolve) => { release = resolve })
  const original = handle.setOption.bind(handle)
  handle.setOption = async (id: string, value: OptionValue) => {
    asked.push(`${id}=${String(value)}`)
    // The third is the hold of what is stored: after the set's own control, and after its put-back.
    if (asked.length === 3) { reached = true; await answer }
    return original(id, value)
  }
  const setting = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: [work] } })
  setting.catch(() => {})
  await until(() => reached, 5_000, 'the host to be holding what is stored again')
  h.host.registry.seatAs(holds.info.id, chat.id, { agent: 'writer', name: 'Writer', briefDigest: 'digest', standing: { kind: 'permission', permission: 'read' }, seatLabel: 'Hold Fake', passedOver: [], ceiling: { level: 'read', hold: 'asked' }, ceilingNote: null })
  release()
  await assert.rejects(setting, /cannot hold these limits here/)
  assert.deepEqual(asked, ['sandbox=workspace', 'sandbox=full', 'sandbox=read-only'], 'the stored limits were being held when the conversation became a Seat')
  // The Seat's level is the stored one, so a claim that was kept would read as held: the Seat is not said to hold what a person stored.
  assert.deepEqual(await h.host.call('session/grant', at), { grant: grantOfCeiling('read'), source: 'seat', editable: false, pending: false, dims: {} })
  assert.deepEqual(told(h, String(chat.id)), { level: 'read', hold: 'asked' })
})

// ---------------------------------------------------------------------- what is remembered of a handle's options, and how they are put back

/** An agent whose options are `values`, each a choice of a, b or c: it records what it is asked to take, and `onSet` may make it slow or refuse. */
const choosing = (values: Record<string, string>, onSet?: (id: string, value: OptionValue) => Promise<void>) => {
  const asked: string[] = []
  return {
    asked,
    options: (): ConfigOption[] => Object.entries(values).map(([id, currentValue]) => ({
      type: 'select', id, label: id, currentValue, choices: ['a', 'b', 'c'].map((value) => ({ value, label: value })),
    })),
    setOption: async (id: string, value: OptionValue) => {
      asked.push(`${id}=${String(value)}`)
      if (onSet) await onSet(id, value)
      values[id] = String(value)
    },
  }
}

test('currentSettings remembers each option its controls name that the agent reports, once, and none that it does not report', () => {
  const agent = choosing({ sandbox: 'c' })
  const named = {
    ceiling: { settings: [{ option: 'sandbox', value: 'a' }, { option: 'network', value: false }], how: 'Read-only sandbox' },
    write: { ...CONTROL, settings: [{ option: 'sandbox', value: 'b' }] },
  }
  assert.deepEqual(currentSettings(agent, named), [{ option: 'sandbox', value: 'c' }], 'the one it reports, as it is now and once, though both controls name it; "network" is not one it reports')
  assert.deepEqual(currentSettings(agent, {}), [], 'controls that name nothing remember nothing')
})

test('restoreSettings sets back an option that is not at its value, and does not touch one that is', async () => {
  const agent = choosing({ sandbox: 'a', mode: 'b' })
  await restoreSettings(agent, [{ option: 'sandbox', value: 'a' }, { option: 'mode', value: 'c' }])
  assert.deepEqual(agent.asked, ['mode=c'])
})

test('restoreSettings goes on past an option its agent will not take, and says nothing of it', async () => {
  const agent = choosing({ sandbox: 'a', mode: 'a' }, async (id) => { if (id === 'sandbox') throw new Error('a managed configuration forbids it') })
  await restoreSettings(agent, [{ option: 'sandbox', value: 'b' }, { option: 'mode', value: 'c' }])
  assert.deepEqual(agent.asked, ['sandbox=b', 'mode=c'])
})

test('restoreSettings waits for an agent that does not answer no longer than a hold does, and sets nothing more once it has given up', { timeout: 10_000 }, async () => {
  let release = () => {}
  const unanswered = new Promise<void>((resolve) => { release = resolve })
  const agent = choosing({ sandbox: 'a', mode: 'a' }, async (id) => { if (id === 'sandbox') await unanswered })
  try {
    await restoreSettings(agent, [{ option: 'sandbox', value: 'b' }, { option: 'mode', value: 'c' }], 30)
    assert.deepEqual(agent.asked, ['sandbox=b'], 'it was given up on at the first option')
  } finally { release() }
  await settle()
  assert.deepEqual(agent.asked, ['sandbox=b'], 'and it sets nothing more when the agent does answer')
})

test('restoreSettings says it gave up, once, as it gives up and before it answers, and says it has ended at last when its agent does answer', { timeout: 10_000 }, async () => {
  let release = () => {}
  const unanswered = new Promise<void>((resolve) => { release = resolve })
  const agent = choosing({ sandbox: 'a', mode: 'a' }, async (id) => { if (id === 'sandbox') await unanswered })
  const told: string[] = []
  try {
    await restoreSettings(agent, [{ option: 'sandbox', value: 'b' }, { option: 'mode', value: 'c' }], 30, () => { told.push('ended') }, () => { told.push('gave up') })
    assert.deepEqual(told, ['gave up'])
  } finally { release() }
  await settle()
  assert.deepEqual(told, ['gave up', 'ended'])
  assert.deepEqual(agent.asked, ['sandbox=b'], 'and it set nothing more')
  const prompt = choosing({ sandbox: 'a' })
  await restoreSettings(prompt, [{ option: 'sandbox', value: 'b' }], 1_000, () => { told.push('late') }, () => { told.push('never') })
  await settle()
  assert.deepEqual(told, ['gave up', 'ended'], 'a restore that was answered in time says nothing')
})
