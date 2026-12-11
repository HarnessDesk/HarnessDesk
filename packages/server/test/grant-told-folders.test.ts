// What a write list is told to its agent as, and what the host holds once it has been: the folders a grant names are told to a
// runtime that holds lists as the ones its agent works in (the caller-asked path), before they are read back, and an agent that
// takes its folders with its next turn is read back again once that turn has ended. Nothing is told for a conversation that has no
// list stored, or to a runtime that holds none.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { CodexRuntime } from '@harnessdesk/adapter-codex'
import { NO_LIMITS, runtimeId, sessionId, type AgentSession, type CapabilityGrant, type ConfigOption, type GrantControl, type GrantView, type OptionValue, type RuntimeId, type RuntimeInfo, type SessionId, type SessionOptions, type SessionSettings, type UserContent, type WriteRootsReadback } from '@harnessdesk/protocol'

import { UNSETTLED, askedHold, holdGrant } from '../src/ceilings/hold.js'
import { Host, StateStore } from '../src/index.js'
import { openSessionDatabase } from '../src/session-database.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent, start, stop } from './fixtures/harness.js'
import { HoldFake, HoldSession } from './fixtures/hold-runtime.js'
import { tempDir } from './scratch.js'

const CONTROL: GrantControl = {
  settings: [{ option: 'sandbox', value: 'workspace' }],
  how: 'Workspace sandbox',
  includesCwd: true,
  folderOff: 'Turning this off removes this folder for this agent.',
}

/** What Codex's adapter says of a thread whose folders are told and have not been carried by a turn yet. */
const NEXT_TURN = 'Its folders change at its next turn, and are not read back until then.'

/**
 * An agent that takes its folders with its next turn, as Codex does: what it is told of them it reports at once, and what it reads
 * back of them is its sandbox, which stays as it was until a turn has carried them.
 */
class ToldSession extends HoldSession {
  /** Every list this handle was told as its folders, in order. */
  readonly told: string[][] = []
  /** Whether a told list waits for the next turn. */
  queued = false
  /** What it says of folders that wait for a turn: in what words, and whether it says outright that they wait (`queued`). */
  waiting: { readonly why: string; readonly queued: boolean } = { why: NEXT_TURN, queued: true }
  /** The folders its sandbox reports. */
  kept: string[]
  /** How many times the folders were read back. */
  reads = 0
  /** When set, a list of folders is not taken. */
  refuses: Error | null = null

  constructor(fake: ToldFake, id: SessionId, settings: SessionSettings, values: Record<string, OptionValue>) {
    super(fake, id, settings, values, fake)
    this.kept = [...(settings.workspaceRoots ?? [settings.cwd])]
  }

  override async updateSettings(patch: Partial<SessionSettings>): Promise<void> {
    if (patch.workspaceRoots !== undefined) {
      if (this.refuses) throw this.refuses
      this.told.push([...patch.workspaceRoots])
      this.queued = true
    }
    await super.updateSettings(patch)
  }

  /** A turn carries what was told, and the sandbox is then as told. */
  override async send(...args: Parameters<HoldSession['send']>): ReturnType<HoldSession['send']> {
    if (this.queued) {
      this.kept = [...(this.settings().workspaceRoots ?? [])]
      this.queued = false
    }
    return super.send(...args)
  }

  writeRoots = async (): Promise<WriteRootsReadback> => {
    this.reads += 1
    return this.queued
      ? { roots: [], temporary: false, helpers: 'none', why: this.waiting.why, ...(this.waiting.queued ? { queued: true } : {}) }
      : { roots: this.kept, temporary: true, helpers: 'none', why: null }
  }
}

/** A runtime that holds a write list by the sandbox control and the folders it reads back, whose conversations are `ToldSession`s. */
class ToldFake extends HoldFake {
  #made = 0
  /** When set, the next conversation opened refuses the folders it is told. */
  refuseNext: Error | null = null

  constructor() {
    super('toldfake')
    ;(this as { info: RuntimeInfo }).info = { ...this.info, grantControls: { write: CONTROL } }
  }

  /** A handle for a conversation that works in its folder, and in the others it was opened with. */
  #open(id: SessionId, cwd: string, roots: readonly string[] | undefined): ToldSession {
    const folders = [cwd, ...(roots ?? []).filter((root) => root !== cwd)]
    const session = new ToldSession(this, id, { cwd, workspaceRoots: folders, model: 'fake-1' }, { model: 'fake-1', tone: 'plain', uppercase: false })
    this.sessions.set(String(id), session)
    this.minted.set(String(id), cwd)
    this.held.push(session)
    session.refuses = this.refuseNext
    this.refuseNext = null
    return session
  }

  handle(at: number): ToldSession {
    return this.held[at] as ToldSession
  }

  /** What a conversation here opens on, which a switch holds the conversation to: its sandbox at the value it starts on. */
  override async defaultSessionOptions(...args: Parameters<FakeRuntime['defaultSessionOptions']>): Promise<readonly ConfigOption[]> {
    return [...await super.defaultSessionOptions(...args), {
      type: 'select', id: 'sandbox', category: '_permissions', label: 'Sandbox', currentValue: 'full',
      choices: [{ value: 'read-only', label: 'Read only' }, { value: 'workspace', label: 'Workspace' }, { value: 'full', label: 'Full access' }],
    }]
  }

  override async createSession(options: SessionOptions): Promise<AgentSession> {
    this.createOptions.push(options)
    this.#made += 1
    const session = this.#open(sessionId(`told-session-${this.#made}`), options.cwd, options.workspaceRoots)
    this.emit({ type: 'session/started', session: session.snapshot() })
    return session
  }

  override async resumeSession(id: SessionId, options?: Partial<SessionOptions>): Promise<AgentSession> {
    if (!this.sessions.has(String(id))) this.#open(id, options?.cwd ?? '/', options?.workspaceRoots)
    return super.resumeSession(id, options)
  }
}

const writes = (...paths: string[]): CapabilityGrant => ({ ...NO_LIMITS, write: paths })
const body = (grant: Partial<CapabilityGrant>): string => JSON.stringify({ ...NO_LIMITS, ...grant })
const typed = (text: string): UserContent[] => [{ type: 'text', text }]
/** The same folders in one order, for lists whose order is the grant's own. */
const sorted = (folders: readonly string[] | undefined): string[] => [...(folders ?? [])].sort()

/** Polls a reading until it says what is wanted, or fails with what was wanted after five seconds. */
const eventually = async <T>(read: () => Promise<T>, wanted: (value: T) => boolean, what: string): Promise<T> => {
  const deadline = Date.now() + 5_000
  for (;;) {
    const value = await read()
    if (wanted(value)) return value
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}; the last reading was ${JSON.stringify(value)}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
/** Gives what has been set going a moment to happen, for a thing that should not. */
const quiet = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 100))

/** What the host wrote down of a conversation's folders: that it is restricted, and that a caller asked for them. */
const marksOf = (stateDir: string, runtime: string, id: string): { restricted: boolean; asked: boolean } => {
  const db = new DatabaseSync(join(stateDir, 'sessions.sqlite'), { readOnly: true })
  try {
    const has = (table: string): boolean => !!db.prepare(`SELECT 1 FROM ${table} WHERE runtime=? AND id=?`).get(runtime, id)
    return { restricted: has('conversation_restrictions'), asked: has('conversation_asked_folders') }
  } finally { db.close() }
}

/**
 * A desk on a runtime that takes its folders with its next turn, and a conversation that works in a folder and in another it was
 * opened with: a list that names only the first narrows what its agent was told, and one that names both is what it already holds.
 */
const desk = async (t: TestContext) => {
  const told = new ToldFake()
  const h = await start({}, undefined, told)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-'))
  const extra = await realpath(tempDir('grant-told-extra-'))
  const chat = await h.host.call('session/create', { runtime: told.info.id, options: { cwd: work, workspaceRoots: [work, extra] } })
  const at = { runtime: told.info.id, sessionId: chat.id }
  const view = (): Promise<GrantView> => h.host.call('session/grant', at)
  const turn = async (what: string): Promise<void> => {
    await h.host.call('turn/send', { ...at, input: typed(what) })
    told.handle(0).finish('Done.')
  }
  return { h, told, work, extra, at, chat, handle: told.handle(0), view, turn }
}

/**
 * A desk on the same runtime, and a plain conversation on it: opened in its folder alone, so that nothing a caller named for it is
 * written down yet, as for any chat that nothing limits.
 */
const plain = async (t: TestContext) => {
  const told = new ToldFake()
  const h = await start({}, undefined, told)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-plain-'))
  const extra = await realpath(tempDir('grant-told-plain-extra-'))
  const chat = await h.host.call('session/create', { runtime: told.info.id, options: { cwd: work } })
  const at = { runtime: told.info.id, sessionId: chat.id }
  const marks = () => marksOf(h.stateDir, String(told.info.id), String(chat.id))
  return { h, told, work, extra, at, handle: told.handle(0), marks }
}

test('a write list is told to its agent as the folders it works in, and read back as taken once the turn that carries them has ended', async (t) => {
  const { h, work, extra, at, handle, view, turn } = await desk(t)
  assert.deepEqual(handle.settings().workspaceRoots, [work, extra], 'the conversation was opened in both folders')
  assert.deepEqual(handle.told, [], 'and nothing is told a conversation that nothing limits')
  const set = await h.host.call('session/grant/set', { ...at, grant: writes(work) })
  assert.deepEqual(handle.told, [[work]], 'the list is its folders, whole')
  assert.deepEqual(set.dims, { write: { hold: 'asked', how: null, why: NEXT_TURN } }, 'and what it takes with its next turn is only asked until then')

  await turn('Describe the layout')
  const held = await eventually(view, (now) => now.dims.write?.hold === 'held', 'the folders to be read back as held after the turn')
  assert.deepEqual(held.dims, { write: { hold: 'held', how: CONTROL.how, why: null, temporary: true } })
  assert.deepEqual(handle.told, [[work]], 'told once: the hold that follows the turn does not tell them again')
})

test('a list its agent already holds is not told to it, and reads back at once', async (t) => {
  const { h, work, extra, at, handle } = await desk(t)
  const set = await h.host.call('session/grant/set', { ...at, grant: writes(work, extra) })
  assert.deepEqual(handle.told, [], 'its folders are the list')
  assert.deepEqual(set.dims, { write: { hold: 'held', how: CONTROL.how, why: null, temporary: true } })
})

test('a list set again is told again only when it is another list, and one set before a turn has carried the last still waits for it', async (t) => {
  const { h, work, extra, at, handle, view, turn } = await desk(t)
  await h.host.call('session/grant/set', { ...at, grant: writes(work) })
  const again = await h.host.call('session/grant/set', { ...at, grant: writes(work) })
  assert.deepEqual(handle.told, [[work]], 'the same list is not told twice')
  assert.equal(again.dims.write?.why, NEXT_TURN, 'and the turn it is waiting for is still to come')
  await turn('Describe the layout')
  await eventually(view, (now) => now.dims.write?.hold === 'held', 'the list to be held')

  // Another list is told, and waits for a turn of its own.
  const wider = await h.host.call('session/grant/set', { ...at, grant: writes(work, extra) })
  assert.equal(handle.told.length, 2)
  assert.deepEqual(sorted(handle.told[1]), sorted([work, extra]))
  assert.equal(wider.dims.write?.why, NEXT_TURN)
  await turn('And once more')
  await eventually(view, (now) => now.dims.write?.hold === 'held', 'the other list to be held')
  assert.equal(handle.told.length, 2, 'and no turn tells a list again')
})

test('nothing is told for a grant that narrows no folders, for a conversation that stores no list, or to a runtime that holds none', async (t) => {
  const { h, work, told, at, handle } = await desk(t)
  // A level alone says nothing of folders.
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  assert.deepEqual(handle.told, [])
  // A conversation with nothing stored is as it always was: its turns tell it nothing, and nothing is written down of its folders.
  const plain = await h.host.call('session/create', { runtime: told.info.id, options: { cwd: work } })
  await h.host.call('turn/send', { runtime: told.info.id, sessionId: plain.id, input: typed('Describe the layout') })
  told.handle(1).finish('It is small.')
  await quiet()
  assert.deepEqual(told.handle(1).told, [])
  assert.deepEqual(marksOf(h.stateDir, String(told.info.id), String(plain.id)), { restricted: false, asked: false })

  // A runtime that names no control for folders is asked nothing of them, and told none.
  const bare = new HoldFake()
  const other = await start({}, undefined, bare)
  t.after(() => stop(other))
  const chat = await other.host.call('session/create', { runtime: bare.info.id, options: { cwd: work } })
  const view = await other.host.call('session/grant/set', { runtime: bare.info.id, sessionId: chat.id, grant: writes(work) })
  assert.equal(bare.held[0]!.settings().workspaceRoots, undefined, 'it was never told its folders')
  assert.equal(view.dims.write?.why, 'This agent is told its folders, and nothing reads them back.')
  assert.deepEqual(marksOf(other.stateDir, String(bare.info.id), String(chat.id)), { restricted: false, asked: false })
})

test('the folders a list tells are the ones a caller asked for: the conversation is written down as having them', async (t) => {
  const { h, work, told } = await desk(t)
  const plain = await h.host.call('session/create', { runtime: told.info.id, options: { cwd: work } })
  const at = { runtime: told.info.id, sessionId: plain.id }
  assert.deepEqual(marksOf(h.stateDir, String(told.info.id), String(plain.id)), { restricted: false, asked: false }, 'before it')
  await h.host.call('session/grant/set', { ...at, grant: writes(work) })
  assert.deepEqual(marksOf(h.stateDir, String(told.info.id), String(plain.id)), { restricted: true, asked: true }, 'and after')
})

test('a set that is turned away writes nothing down of the conversation: it is not restricted, and its agent can still be switched', async (t) => {
  const { h, work, at, handle, marks } = await plain(t)
  const elsewhere = await realpath(tempDir('grant-told-elsewhere-'))
  await h.host.call('app/state/set', { patch: { unheldCeilings: { watched: 'refuse' } } })
  // Its sandbox reaches a folder the list does not: the list is not held, and a set that is not held is turned away.
  handle.kept = [work, elsewhere]
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: writes(work) }), new RegExp(`It may also change ${elsewhere}`))
  assert.equal((await h.host.call('session/grant', at)).grant, null, 'nothing is stored')
  assert.deepEqual(marks(), { restricted: false, asked: false }, 'and nothing is written down of its folders, which a chat nothing limits has no use for')
  // It is as ordinary as it was: another agent can still take it over.
  const target = new FakeRuntime({ id: runtimeId('second') })
  h.host.register(target)
  await h.host.call('turn/send', { ...at, input: typed('Describe the layout') })
  handle.finish('It is small.')
  const switched = await h.host.call('session/switchAgent', { ...at, targetRuntime: target.info.id, attemptId: 'switch-one' })
  assert.equal(switched.segments.length, 2, 'it was switched')
})

test('an agent that will not take the folders it is told leaves nothing written down of the conversation either', async (t) => {
  const { h, work, extra, at, handle, marks } = await plain(t)
  // Its agent works in another folder too, so a list of the first alone is told to it, and it will not take it.
  await handle.updateSettings({ workspaceRoots: [work, extra] })
  handle.told.length = 0
  handle.queued = false
  handle.refuses = new Error('the agent would not take the folders')
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: writes(work) }), /would not take the folders/)
  assert.equal((await h.host.call('session/grant', at)).grant, null, 'nothing is stored')
  assert.deepEqual(marks(), { restricted: false, asked: false }, 'and nothing is written down of its folders')
})

test('the folders of a conversation are written down only for a list that was stored and told: not for a level alone, nor where there is no agent running to tell', async (t) => {
  const { h, work, at, marks } = await plain(t)
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  assert.deepEqual(marks(), { restricted: false, asked: false }, 'a level says nothing of folders')
  await h.host.call('session/grant/set', { ...at, grant: null })
  await h.host.call('session/close', at)
  const set = await h.host.call('session/grant/set', { ...at, grant: writes(work) })
  assert.deepEqual(set.grant?.write, [work], 'a list is stored for a conversation with no agent running')
  assert.deepEqual(marks(), { restricted: false, asked: false }, 'and, with no agent to tell it to, nothing is written down of its folders')
})

test('an agent that will not take the folders it is told turns the set away, and nothing is stored', async (t) => {
  const { h, work, at, handle, view } = await desk(t)
  handle.refuses = new Error('the agent would not take the folders')
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: writes(work) }), /would not take the folders/)
  const after = await view()
  assert.equal(after.grant, null, 'no limit is stored for folders that were not told')
  assert.deepEqual(after.dims, {})
})

test('a set that is turned away leaves the folders as it found them', async (t) => {
  const { h, work, extra, at, handle, view } = await desk(t)
  await h.host.call('app/state/set', { patch: { unheldCeilings: { watched: 'refuse' } } })
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: writes(work) }),
    (error: unknown) => error instanceof Error && error.message.includes(`cannot hold these limits here: ${NEXT_TURN}`))
  assert.deepEqual(handle.told, [[work], [work, extra]], 'the folders it was told are told back as it found them')
  assert.deepEqual(handle.settings().workspaceRoots, [work, extra])
  const after = await view()
  assert.equal(after.grant, null)
  assert.deepEqual(after.dims, {})
})

test('a set that is turned away while another list stands leaves the folders of the one that stands', async (t) => {
  const { h, work, extra, at, handle, view, turn } = await desk(t)
  await h.host.call('session/grant/set', { ...at, grant: writes(work) })
  await turn('Describe the layout')
  await eventually(view, (now) => now.dims.write?.hold === 'held', 'the list to be held')
  await h.host.call('app/state/set', { patch: { unheldCeilings: { watched: 'refuse' } } })
  // A wider list that cannot be held until a turn has carried it is turned away, and what stands is held again on top of what
  // was put back.
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: writes(work, extra) }), /cannot hold these limits here/)
  assert.deepEqual(handle.settings().workspaceRoots, [work], 'the folders are those of the list that stands')
  assert.deepEqual((await view()).grant?.write, [work])
})

test('a set that is turned away with nothing told puts nothing back', async (t) => {
  const { h, work, extra, at, handle } = await desk(t)
  const elsewhere = await realpath(tempDir('grant-told-elsewhere-'))
  await h.host.call('app/state/set', { patch: { unheldCeilings: { watched: 'refuse' } } })
  // Its sandbox reaches a folder the list does not: the list is what it already holds, so it is told nothing, and it is not held.
  handle.kept = [work, extra, elsewhere]
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: writes(work, extra) }), new RegExp(`It may also change ${elsewhere}`))
  assert.deepEqual(handle.told, [], 'nothing was told, and nothing is told back')
})

test('what a person changes of the folders while a set is turned away is not undone by it', async (t) => {
  const { h, work, extra, at, handle } = await desk(t)
  await h.host.call('app/state/set', { patch: { unheldCeilings: { watched: 'refuse' } } })
  // The agent takes the list, and then another change of its folders lands before the set is put back.
  const settle = handle.updateSettings.bind(handle)
  handle.updateSettings = async (patch) => {
    await settle(patch)
    if (patch.workspaceRoots?.length === 1) await settle({ workspaceRoots: [extra] })
  }
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: writes(work) }), /cannot hold these limits here/)
  assert.deepEqual(handle.settings().workspaceRoots, [extra], 'the folders are as the person left them')
})

test('the limits a conversation stores are told and held on the handle it is opened again on', async (t) => {
  const told = new ToldFake()
  const work = await realpath(tempDir('grant-told-reopen-'))
  const extra = await realpath(tempDir('grant-told-reopen-extra-'))
  const stateDir = tempDir('grant-told-reopen-desk-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(told.info.id, 'c-stored', body({ write: [work] }), 'person', 0)
  } finally { db.close() }
  const h = await start({}, stateDir, told)
  t.after(() => stop(h))
  const at = { runtime: told.info.id, sessionId: sessionId('c-stored') }
  await h.host.call('session/resume', { ...at, options: { cwd: work, workspaceRoots: [work, extra] } })
  const handle = told.handle(0)
  assert.deepEqual(handle.told, [[work]], 'a new handle is told what is stored for its conversation, before it is held')
  assert.equal((await h.host.call('session/grant', at)).dims.write?.why, NEXT_TURN)
  await h.host.call('turn/send', { ...at, input: typed('Describe the layout') })
  handle.finish('Done.')
  await eventually(() => h.host.call('session/grant', at), (now) => now.dims.write?.hold === 'held', 'the stored list to be held after the turn')
})

test('a stored list is written down as folders a caller named when its conversation is opened again, as it was when it was set', async (t) => {
  const told = new ToldFake()
  const work = await realpath(tempDir('grant-told-open-'))
  const stateDir = tempDir('grant-told-open-desk-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(told.info.id, 'c-stored', body({ write: [work] }), 'person', 0)
  } finally { db.close() }
  const h = await start({}, stateDir, told)
  t.after(() => stop(h))
  const at = { runtime: told.info.id, sessionId: sessionId('c-stored') }
  assert.deepEqual(marksOf(stateDir, String(at.runtime), String(at.sessionId)), { restricted: false, asked: false }, 'before it is opened')
  await h.host.call('session/resume', { ...at, options: { cwd: work } })
  assert.deepEqual(told.handle(0).told, [], 'its agent already works in the list: it is not told')
  assert.deepEqual(marksOf(h.stateDir, String(at.runtime), String(at.sessionId)), { restricted: true, asked: true }, 'and the list it stores is written down all the same')
})

test('a conversation whose stored list its agent will not take is still opened, and claims nothing of it', async (t) => {
  const told = new ToldFake()
  const work = await realpath(tempDir('grant-told-refused-'))
  const extra = await realpath(tempDir('grant-told-refused-extra-'))
  const stateDir = tempDir('grant-told-refused-desk-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(told.info.id, 'c-stored', body({ write: [work] }), 'person', 0)
  } finally { db.close() }
  told.refuseNext = new Error('the agent would not take the folders')
  const h = await start({}, stateDir, told)
  t.after(() => stop(h))
  const at = { runtime: told.info.id, sessionId: sessionId('c-stored') }
  await h.host.call('session/resume', { ...at, options: { cwd: work, workspaceRoots: [work, extra] } })
  assert.deepEqual(told.handle(0).told, [], 'nothing was taken')
  const view = await h.host.call('session/grant', at)
  assert.deepEqual(view.grant?.write, [work], 'what is stored stands')
  assert.notEqual(view.dims.write?.hold, 'held', 'and is not claimed as held')
})

test('a list that waits for a turn is said to wait outright, in whatever words: a turn that ends reads it again', async (t) => {
  const { h, work, at, handle, view, turn } = await desk(t)
  handle.waiting = { why: 'The agent takes these folders along with the message after this one.', queued: true }
  const set = await h.host.call('session/grant/set', { ...at, grant: writes(work) })
  assert.equal(set.dims.write?.hold, 'asked')
  assert.equal(set.dims.write?.why, handle.waiting.why, 'the words are the agent\'s own')
  await turn('Describe the layout')
  await eventually(view, (now) => now.dims.write?.hold === 'held', 'the folders to be read again, and held, after the turn')
})

test('the words of a reason do not make a list wait: a turn that ends does not read again what was not said to wait', async (t) => {
  const { h, work, at, handle, view, turn } = await desk(t)
  handle.waiting = { why: NEXT_TURN, queued: false }
  await h.host.call('session/grant/set', { ...at, grant: writes(work) })
  const before = handle.reads
  await turn('Describe the layout')
  await quiet()
  assert.equal(handle.reads, before, 'nothing is read again')
  assert.equal((await view()).dims.write?.hold, 'asked', 'and it stays only asked')
})

const FOLDER_WAITS = { roots: [] as string[], temporary: false, helpers: 'none' as const, why: NEXT_TURN, queued: true }

/** An agent that is asked for what its sandbox is, and keeps the settings a write list is held by. */
const sandboxed = (readback: WriteRootsReadback) => {
  const options = (): ConfigOption[] => [{
    type: 'select', id: 'sandbox', label: 'Sandbox', currentValue: 'workspace',
    choices: [{ value: 'read-only', label: 'Read only' }, { value: 'workspace', label: 'Workspace' }, { value: 'full', label: 'Full access' }],
  }]
  return { options, setOption: async () => undefined, writeRoots: async (): Promise<WriteRootsReadback> => readback }
}

test('a hold says outright that a list waits for a turn, goes on saying it as it is made only asked, and never calls a list held that says it waits', async () => {
  const base = await realpath(tempDir('grant-told-hold-'))
  const hold = await holdGrant(sandboxed(FOLDER_WAITS), writes(base), { write: CONTROL }, base)
  assert.equal(hold.queued, true)
  assert.deepEqual(hold.write, { hold: 'asked', how: null, why: NEXT_TURN })
  assert.equal(askedHold(hold, UNSETTLED).queued, true, 'a hold that cannot be relied on still waits for its turn')
  assert.deepEqual(askedHold(hold, UNSETTLED).write, { hold: 'asked', how: null, why: NEXT_TURN }, 'with the reason it had')

  // A list that is read back says nothing of waiting, and nor does one that is asked for another reason.
  const taken = await holdGrant(sandboxed({ roots: [base], temporary: true, helpers: 'none', why: null }), writes(base), { write: CONTROL }, base)
  assert.equal(taken.write?.hold, 'held')
  assert.equal('queued' in taken, false)
  assert.equal('queued' in askedHold(taken, UNSETTLED), false)
  const other = await holdGrant(sandboxed({ roots: [], temporary: false, helpers: 'none', why: NEXT_TURN }), writes(base), { write: CONTROL }, base)
  assert.equal(other.write?.hold, 'asked')
  assert.equal('queued' in other, false, 'the words of its reason are not what says it waits')

  // One that says outright that it does not wait is a reading like any other.
  const said = await holdGrant(sandboxed({ roots: [base], temporary: true, helpers: 'none', why: null, queued: false }), writes(base), { write: CONTROL }, base)
  assert.equal(said.write?.hold, 'held')
  assert.equal('queued' in said, false)

  // One that says it waits and gives no reason is not one that was read back.
  const bare = await holdGrant(sandboxed({ roots: [base], temporary: true, helpers: 'none', why: null, queued: true }), writes(base), { write: CONTROL }, base)
  assert.equal(bare.write?.hold, 'asked')
  assert.equal(bare.queued, true)
  assert.ok(bare.write?.why, 'and says why it is only asked')
})

test('a turn that ends re-reads only a list that was waiting for it', async (t) => {
  const { h, work, extra, at, handle, view, turn } = await desk(t)
  const elsewhere = await realpath(tempDir('grant-told-elsewhere-'))
  // Held: nothing waits, and a turn that ends reads nothing back again.
  await h.host.call('session/grant/set', { ...at, grant: writes(work, extra) })
  assert.equal((await view()).dims.write?.hold, 'held')
  const before = handle.reads
  await turn('Describe the layout')
  await quiet()
  assert.equal(handle.reads, before, 'a hold that is proved is not proved again by a turn')
  // Asked for another reason: a turn does not change what the agent reports, so it is not asked again either.
  handle.kept = [work, extra, elsewhere]
  await h.host.call('session/grant/set', { ...at, grant: writes(work, extra) })
  assert.equal((await view()).dims.write?.why, `It may also change ${elsewhere}.`)
  const asked = handle.reads
  await turn('And once more')
  await quiet()
  assert.equal(handle.reads, asked)
})

// ---------------------------------------------------------------------------------------------------------- over Codex

const CODEX_FAKE = fileURLToPath(new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url))

/** A desk with the real Codex adapter on it, over the adapter's own fake, which keeps a real folder as its workspace and completes a turn as it starts one. */
const codexDesk = async (t: TestContext) => {
  const stateDir = tempDir('grant-told-codex-state-')
  const work = await realpath(tempDir('grant-told-codex-work-'))
  const extra = await realpath(tempDir('grant-told-codex-extra-'))
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), version: '9.9.9', pickDirectory: async () => stateDir })
  const runtime = new CodexRuntime({
    binaryPath: CODEX_FAKE,
    clientName: 'harnessdesk-test',
    env: { HARNESSDESK_CODEX_PROCESS_GROUP: randomUUID(), HARNESSDESK_CODEX_GENERATION: '0', OPENAI_BASE_URL: '', OPENAI_API_BASE: '', FAKE_CODEX_WORKSPACE: work, FAKE_CODEX_COMPLETE_ON_START: '1' },
  })
  host.register(runtime)
  await host.start()
  t.after(() => host.dispose())
  await host.call('workspace/open', { path: work })
  return { host, runtime, work, extra }
}

/**
 * The parameters of every `turn/start` the live handle of a conversation writes to the app-server while the test runs. The app-server
 * does not take the first `lose` of them: it is never asked, and the turn that was to start does not.
 */
const turnStartsOf = (host: Host, runtime: RuntimeId, id: SessionId, t: TestContext, lose = 0): Record<string, unknown>[] => {
  const live = host.registry.get(runtime, id)?.live
  assert.ok(live, 'the conversation has a handle')
  const server = (live as unknown as { deps: { server: { request: (method: string, ...rest: unknown[]) => Promise<unknown> } } }).deps.server
  const original = server.request
  const seen: Record<string, unknown>[] = []
  server.request = function (this: unknown, method: string, ...rest: unknown[]) {
    if (method === 'turn/start') {
      seen.push(rest[0] as Record<string, unknown>)
      if (seen.length <= lose) return Promise.reject(new Error('the app-server did not start the turn'))
    }
    return original.call(this, method, ...rest)
  }
  t.after(() => { server.request = original })
  return seen
}

test('over Codex: the folders of a write list ride on its next turn, are read back from the sandbox it keeps once that turn has ended, and ride on no other', async (t) => {
  const { host, runtime, work, extra } = await codexDesk(t)
  const chat = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: work, workspaceRoots: [work, extra] } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const starts = turnStartsOf(host, at.runtime, at.sessionId, t)
  const view = (): Promise<GrantView> => host.call('session/grant', at)

  const set = await host.call('session/grant/set', { ...at, grant: writes(work) })
  assert.equal(set.dims.write?.hold, 'asked')
  assert.match(set.dims.write?.why ?? '', /next turn/, 'Codex takes its folders with a turn, and reports none of its own')
  assert.deepEqual(starts, [], 'no turn has carried them yet')

  await host.call('turn/send', { ...at, input: typed('Describe the layout') })
  const held = await eventually(view, (now) => now.dims.write?.hold === 'held', 'the folders to be read back as held after the turn that carries them')
  assert.equal(held.dims.write?.how, runtime.info.grantControls?.write?.how)
  assert.deepEqual(starts.map((start) => start['runtimeWorkspaceRoots']), [[work]], 'that turn carried them')

  await host.call('turn/send', { ...at, input: typed('And once more') })
  await eventually(async () => starts.length, (count) => count === 2, 'the second turn')
  await quiet()
  assert.deepEqual(starts.map((start) => start['runtimeWorkspaceRoots']), [[work], undefined], 'and no other does')
  assert.equal((await view()).dims.write?.hold, 'held', 'what was read back stays read back')
})

test('over Codex: a list the thread already has is not told, and a sandbox that keeps the folder it was started in is read back at once', async (t) => {
  const { host, runtime, work, extra } = await codexDesk(t)
  const chat = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: work, workspaceRoots: [work, extra] } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const starts = turnStartsOf(host, at.runtime, at.sessionId, t)
  const set = await host.call('session/grant/set', { ...at, grant: writes(work, extra) })
  assert.equal(set.dims.write?.hold, 'held')
  await host.call('turn/send', { ...at, input: typed('Describe the layout') })
  await eventually(async () => starts.length, (count) => count === 1, 'the turn')
  assert.deepEqual(starts.map((start) => start['runtimeWorkspaceRoots']), [undefined])
})

test('over Codex: a conversation that stores no list, or only a level, is told no folders', async (t) => {
  const { host, runtime, work } = await codexDesk(t)
  const chat = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const starts = turnStartsOf(host, at.runtime, at.sessionId, t)
  await host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  await host.call('turn/send', { ...at, input: typed('Describe the layout') })
  await eventually(async () => starts.length, (count) => count === 1, 'the turn')
  assert.deepEqual(starts.map((start) => start['runtimeWorkspaceRoots']), [undefined])
})

test('over Codex: folders that a lost turn did not carry are still waiting, so setting the list again does not read them as held', async (t) => {
  const { host, runtime, work, extra } = await codexDesk(t)
  const chat = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: work, workspaceRoots: [work, extra] } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const starts = turnStartsOf(host, at.runtime, at.sessionId, t, 1)
  const view = (): Promise<GrantView> => host.call('session/grant', at)

  const set = await host.call('session/grant/set', { ...at, grant: writes(work) })
  assert.equal(set.dims.write?.hold, 'asked')
  await assert.rejects(host.call('turn/send', { ...at, input: typed('Describe the layout') }), /did not start the turn/)
  assert.deepEqual(starts.map((start) => start['runtimeWorkspaceRoots']), [[work]], 'the turn that was lost was to carry them')

  // What the thread reports of its folders is what it was told, and its sandbox is what it started with: neither says the folders reached Codex.
  const again = await host.call('session/grant/set', { ...at, grant: writes(work) })
  assert.equal(again.dims.write?.hold, 'asked', 'no turn has carried them')
  assert.match(again.dims.write?.why ?? '', /next turn/)

  await host.call('turn/send', { ...at, input: typed('And once more') })
  await eventually(view, (now) => now.dims.write?.hold === 'held', 'the folders to be read back as held after the turn that carries them')
  assert.deepEqual(starts.map((start) => start['runtimeWorkspaceRoots']), [[work], [work]], 'the next turn carried them')
})
