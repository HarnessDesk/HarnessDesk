// The desk-tool gate through the host: a helper held to what is above it however the desk came to know where it is placed, a helper
// nobody places (or one only a stored edge places), a call judged where the desk runs it, the level a helper's own row holds it to, and
// what a fork of a Seat carries. The unit cases are in grant-gate.test.ts; the plan's own host case, a helper that calls before its
// spawn item arrives, is in ceiling-tools.test.ts, and what a message carries of its sender's folders is in ceiling-message.test.ts.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, realpath, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'
import type { DatabaseSync } from 'node:sqlite'

import { ExtensionKernel, withToolCallSignal, type HarnessContext, type HarnessPlugin } from '@harnessdesk/cordis-host'
import { NO_LIMITS, itemId, sessionId, turnId, type CapabilityGrant, type NoticeItem, type PermissionApproval, type ScopeQuery, type Session, type ToolResult } from '@harnessdesk/protocol'

import { CARRIED_SUFFIX, GatedRegistry, beyondFoldersWords, noFolderRefusal, notPlacedRefusal, refusalOf, writeScopeRefusal } from '../src/ceilings/gate.js'
import { EvidenceStore } from '../src/evidence/store.js'
import { Host, StateStore, type HostOptions } from '../src/index.js'
import { openSessionDatabase } from '../src/session-database.js'
import { invokeForBridge } from '../src/tool-gateway.js'
import { managedWorktreePath } from '../src/worktree.js'
import { FAKE_RUNTIME_ID, FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const run = promisify(execFile)
const inRepo = async (cwd: string, ...args: string[]) => (await run('git', ['-C', cwd, ...args], {
  env: { ...process.env, GIT_AUTHOR_NAME: 'Jane Doe', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Jane Doe', GIT_COMMITTER_EMAIL: 'dev@example.com' },
})).stdout

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))

/** A desk tool, as a plugin offers it: it records that it ran, and the folder the desk ran it in. */
const stand = (id: string, names: readonly string[], ran: string[], roots: (string | null)[]): HarnessPlugin => ({
  manifest: { id, name: id },
  plugin: {
    name: id, inject: ['tools'],
    apply(ctx: { tools: { register(spec: unknown): void } }) {
      for (const name of names) {
        ctx.tools.register({
          name, description: name, inputSchema: { type: 'object', properties: {} },
          execute: (_args: unknown, scope: ScopeQuery) => { ran.push(name); roots.push(scope.workspaceRoot ?? null); return `${name} ran` },
        })
      }
    },
  } as never,
})

/** A grant row and an edge, written straight into the index, as a backup or an older desk leaves them. */
const rowFor = (db: DatabaseSync, id: string, grant: CapabilityGrant, source: 'person' | 'carried' = 'person'): void => {
  db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(String(FAKE_RUNTIME_ID), id, JSON.stringify(grant), source, 0)
}
const edgeFor = (db: DatabaseSync, id: string, parent: string): void => {
  db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(FAKE_RUNTIME_ID), id, String(FAKE_RUNTIME_ID), parent)
}
/** A chat's row, replaced: a list the app does not let a person set (a folder outside the ones the chat works in), as a backup can leave it. */
const restated = (db: DatabaseSync, id: string, grant: CapabilityGrant): void => {
  db.prepare('UPDATE conversation_grants SET body=? WHERE runtime=? AND id=?').run(JSON.stringify(grant), String(FAKE_RUNTIME_ID), id)
}

/** A Seat as the desk's ledger keeps it: for a conversation the desk may not hold, with the limits it was opened with. */
const ledgerSeat = (id: string, over: Record<string, unknown> = {}) => ({
  type: 'seat' as const,
  record: {
    id: `seat-${id}`, agent: null, briefDigest: null, seat: { runtime: String(FAKE_RUNTIME_ID) }, seatLabel: 'Fake Runtime', passedOver: [],
    standing: { kind: 'ceiling' as const, level: 'edit' as const }, ceiling: { level: 'edit' as const, hold: 'asked' as const },
    checkout: { cwd: '/work/repo', project: '/work/repo', branch: 'main', head: null },
    session: { runtime: String(FAKE_RUNTIME_ID), sessionId: id }, board: null, role: null, openedAt: 1, ...over,
  },
})

/**
 * A desk with the desk tools these cases need: two that read or publish (`git`), and one that changes files in the folder the desk runs it
 * in (`checkpoint`), which is what a list of folders judges. Beside them, one tool of each family that acts beyond any folder (`tests`,
 * `browser`, `computer`, `simulator`, `android`), each with the read that sits next to it. The kernel is the desk's own, as the app wires
 * it, so a tool runs in the folder the desk resolves for it and a call that names another folder does not move it. `seed` writes the
 * index before the desk opens it; `repository` makes the project a git repository; `seats` are the lines the desk's ledger holds of Seats
 * before it opens.
 */
const desk = async (t: TestContext, options: Partial<HostOptions> = {}, seed?: (db: DatabaseSync, work: string) => void, repository = false, seats: ReadonlyArray<ReturnType<typeof ledgerSeat>> = []) => {
  const stateDir = await realpath(tempDir('hd-gate-host-state-'))
  const work = await realpath(tempDir('hd-gate-host-work-'))
  if (repository) {
    await run('git', ['init', '-q', '-b', 'main', work])
    await writeFile(join(work, 'file.txt'), 'original\n')
    await inRepo(work, 'add', '.')
    await inRepo(work, 'commit', '-qm', 'Initial fixture')
  }
  const index = (write: (db: DatabaseSync) => void): void => {
    const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
    try { write(db) } finally { db.close() }
  }
  if (seed) index((db) => seed(db, work))
  if (seats.length > 0) await new EvidenceStore(join(stateDir, 'evidence')).append('/work/repo', 'seats', [...seats])
  const kernel = new ExtensionKernel()
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), builtinAgents: tempDir('hd-gate-host-builtins-'), catalogRefreshMs: 0, extensions: kernel, ...options })
  // The desk answers a tool call from a conversation it has never seen with a refusal on browser grounds, before any plugin runs. That
  // is not what these cases are about, so the kernel keeps its own answer for it; where a tool runs stays the desk's, as the app wires it.
  kernel.setBrowserResolver(() => 'default')
  const runtime = new FakeRuntime()
  host.register(runtime)
  t.after(async () => { await host.dispose(); await kernel.dispose() })
  await host.start()
  const ran: string[] = []
  const roots: (string | null)[] = []
  await kernel.load(stand('git', ['git_status', 'pr_create'], ran, roots))
  await kernel.load(stand('checkpoint', ['create_checkpoint'], ran, roots))
  await kernel.load(stand('tests', ['run_tests'], ran, roots))
  await kernel.load(stand('browser', ['browser_click', 'browser_screenshot'], ran, roots))
  await kernel.load(stand('computer', ['computer_click', 'computer_screenshot'], ran, roots))
  await kernel.load(stand('simulator', ['ios_tap', 'ios_screenshot'], ran, roots))
  await kernel.load(stand('android', ['android_tap', 'android_screenshot'], ran, roots))
  await settle()
  const gated = new GatedRegistry(kernel, () => host.ceilingGate)
  await host.call('workspace/open', { path: work })
  const call = (name: string, scope: ScopeQuery): Promise<ToolResult> => {
    const tool = kernel.list('tool').find((one) => one.name === name)
    assert.ok(tool, name)
    return gated.invokeTool(tool.id, {}, scope)
  }
  const chat = async (cwd = work): Promise<Session> => (await host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd } })) as Session
  const limit = (session: Session, grant: unknown) => host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, grant } as never)
  /** The chat reports a helper, as its agent does when it starts one. */
  const report = async (session: Session, helper: string, item: string) => {
    const turn = host.registry.get(FAKE_RUNTIME_ID, session.id)?.session.turns.at(-1)
    assert.ok(turn, 'the chat has a turn to report in')
    runtime.emit({
      type: 'item/completed', sessionId: session.id, turnId: turnId(String(turn.id)),
      item: { id: itemId(item), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: helper }] },
    })
  }
  const start = (session: Session) => host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: [{ type: 'text', text: 'Start a helper' }] })
  /** What the desk has put to the person on a chat's behalf and nobody has answered. */
  const waiting = (session: Session): PermissionApproval[] =>
    [...(host.registry.get(FAKE_RUNTIME_ID, session.id)?.approvals.values() ?? [])].filter((one): one is PermissionApproval => one.type === 'permission')
  /** The person answers the question a call is waiting on: it is allowed once, or refused. */
  const answer = (session: Session, approval: PermissionApproval, optionId: 'allow' | 'refuse') =>
    host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, approvalId: approval.id, decision: { type: 'option', optionId } })
  /** What the desk said into a chat, in order. */
  const said = (session: Session): string[] => (host.registry.get(FAKE_RUNTIME_ID, session.id)?.session.turns ?? []).flatMap((turn) => turn.items)
    .filter((item): item is NoticeItem => item.type === 'notice').map((item) => item.text)
  return { host, kernel, runtime, ran, roots, call, work, stateDir, chat, limit, report, start, index, waiting, answer, said }
}

/** Waits for something the desk does on its own time, as long as a slow disk needs and no longer. */
const until = async <T>(read: () => T | null | undefined, what: string, ms = 5_000): Promise<T> => {
  const deadline = Date.now() + ms
  for (;;) {
    const value = read()
    if (value !== null && value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`waited ${ms}ms for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const scopeOf = (session: Session): ScopeQuery => ({ runtime: FAKE_RUNTIME_ID, sessionId: session.id })
const helperScope = (id: string): ScopeQuery => ({ runtime: FAKE_RUNTIME_ID, sessionId: sessionId(id) })
const refusedForFolders = { ok: false, error: writeScopeRefusal } as const

test('a helper recorded under a wider conversation than the one that started it is held to the one that started it, however it was placed', async (t) => {
  // What a restored list can say: the helper is recorded under a conversation this desk does not hold, which holds a wide limit.
  const d = await desk(t, {}, (db, work) => {
    rowFor(db, 'ghost-wide', { ...NO_LIMITS, write: [work] })
    edgeFor(db, 'late-helper', 'ghost-wide')
  })
  const narrow = join(d.work, 'narrow')
  await mkdir(narrow)
  const chat = await d.chat()
  await d.start(chat)
  // The chat reports the helper before it limits anything, so nothing is written for the helper; the limit comes after.
  await d.report(chat, 'late-helper', 'spawn-late')
  await settle()
  await d.limit(chat, { ...NO_LIMITS, write: [narrow] })
  // The desk runs the helper's tools in the project, which is not inside what the chat that started it may change.
  assert.deepEqual(await d.call('create_checkpoint', helperScope('late-helper')), refusedForFolders, 'what only the stored place allows, it may not')
  await d.limit(chat, { ...NO_LIMITS, write: [d.work] })
  assert.equal((await d.call('create_checkpoint', helperScope('late-helper'))).ok, true, 'what the chat that started it may change, it may change')
  assert.deepEqual(d.ran, ['create_checkpoint'])
})

test('a helper recorded under a conversation that holds no limit is held to the one that started it', async (t) => {
  const d = await desk(t)
  const narrow = join(d.work, 'narrow')
  await mkdir(narrow)
  const free = await d.chat()
  const chat = await d.chat()
  d.index((db) => edgeFor(db, 'free-helper', String(free.id)))
  await d.start(chat)
  await d.report(chat, 'free-helper', 'spawn-free')
  await settle()
  await d.limit(chat, { ...NO_LIMITS, write: [narrow] })
  assert.deepEqual(await d.call('create_checkpoint', helperScope('free-helper')), refusedForFolders)
  await d.limit(chat, { ...NO_LIMITS, write: [d.work] })
  assert.equal((await d.call('create_checkpoint', helperScope('free-helper'))).ok, true)
  assert.deepEqual(d.ran, ['create_checkpoint'])
})

test('a helper that stores a limit of its own is held to it as well as to the chat that started it, whichever is narrower', async (t) => {
  // What a restored list can say: one helper stores a narrow list, another a list as wide as the project, and the chat that started
  // them holds the project's.
  const d = await desk(t, {}, (db, work) => {
    rowFor(db, 'own-limit-helper', { ...NO_LIMITS, write: [join(work, 'narrow')] })
    rowFor(db, 'roomy-helper', { ...NO_LIMITS, write: [work] })
  })
  await mkdir(join(d.work, 'narrow'))
  const chat = await d.chat()
  await d.start(chat)
  await d.report(chat, 'own-limit-helper', 'spawn-own-limit')
  await d.report(chat, 'roomy-helper', 'spawn-roomy')
  await settle()
  await d.limit(chat, { ...NO_LIMITS, write: [d.work] })
  assert.equal((await d.call('create_checkpoint', helperScope('roomy-helper'))).ok, true, 'what both allow')
  assert.deepEqual(await d.call('create_checkpoint', helperScope('own-limit-helper')), refusedForFolders, 'what only the chat allows, the helper may not')
  assert.deepEqual(d.ran, ['create_checkpoint'])
})

test('a helper that cannot be placed under what holds it is not judged by the other side alone: it waits, and is refused', async (t) => {
  const d = await desk(t, { holdWaitMs: 300 })
  const free = await d.chat()
  const healthy = await d.chat()
  const cutShort = await d.chat()
  // `cut-short-helper` is recorded under a conversation nobody placed, `free-helper` under one that holds no limit, and each is
  // reported by a chat that holds nothing yet: so nothing is written for either, and each keeps the place it was recorded under.
  d.index((db) => {
    edgeFor(db, 'cut-short-helper', 'ghost-unplaced')
    edgeFor(db, 'free-helper', String(free.id))
  })
  await d.start(healthy)
  await d.start(cutShort)
  await d.report(healthy, 'cut-short-helper', 'spawn-cut')
  await d.report(cutShort, 'free-helper', 'spawn-free-pending')
  await settle()
  // Now the chat of the first limits itself, and the chat of the second is cut short of its own top.
  await d.limit(healthy, { ...NO_LIMITS, write: [d.work] })
  d.index((db) => {
    rowFor(db, String(cutShort.id), { ...NO_LIMITS, write: [d.work] })
    edgeFor(db, String(cutShort.id), 'ghost-above')
  })
  assert.deepEqual(await d.call('create_checkpoint', helperScope('cut-short-helper')), { ok: false, error: notPlacedRefusal }, 'its own place is cut short')
  assert.deepEqual(await d.call('create_checkpoint', helperScope('free-helper')), { ok: false, error: notPlacedRefusal }, 'what started it is cut short')
  assert.deepEqual(d.ran, [])
})

test('a helper that arrives before its spawn item is, once placed, held to the folders of the chat that started it', async (t) => {
  const d = await desk(t)
  const narrow = join(d.work, 'narrow')
  await mkdir(narrow)
  const chat = await d.chat()
  await d.limit(chat, { ...NO_LIMITS, write: [narrow] })
  await d.start(chat)
  const early = d.call('create_checkpoint', helperScope('early-helper'))
  await d.report(chat, 'early-helper', 'spawn-early-folders')
  assert.deepEqual(await early, refusedForFolders)
  await d.limit(chat, { ...NO_LIMITS, write: [d.work] })
  assert.equal((await d.call('create_checkpoint', helperScope('early-helper'))).ok, true)
  assert.deepEqual(d.ran, ['create_checkpoint'])
})

test('a helper that is not yet reported is not judged by the place stored for it: it waits for the conversation that started it, as one nobody has recorded does', async (t) => {
  // What a restored list can say: two helpers are recorded under a conversation this desk does not hold, which may publish.
  const d = await desk(t, { holdWaitMs: 300 }, (db) => {
    rowFor(db, 'ghost-wide', { ...NO_LIMITS, level: 'publish' })
    edgeFor(db, 'early-helper', 'ghost-wide')
    edgeFor(db, 'early-outer', 'ghost-wide')
  })
  const chat = await d.chat()
  // The chat that may only read is live, so it may be the one that started a helper nobody has placed (and one that no chat is limited
  // to read is another case: the next test).
  await d.limit(chat, { ...NO_LIMITS, level: 'read' })
  await d.start(chat)
  // The call comes before the chat has said it started the helper: nothing says who did, and the stored place is not its place yet.
  const started = Date.now()
  assert.deepEqual(await d.call('pr_create', helperScope('early-helper')), { ok: false, error: notPlacedRefusal })
  assert.ok(Date.now() - started >= 250, 'it waited for a place, as one nobody recorded does')
  assert.deepEqual(d.ran, [])
  // The report comes, to a chat that may only read: that is what holds it from then on, whatever the stored place allows.
  await d.report(chat, 'early-helper', 'spawn-early-ghost')
  await settle()
  assert.deepEqual(await d.call('pr_create', helperScope('early-helper')), { ok: false, error: refusalOf('pr_create', 'publish', 'read') })
  assert.equal((await d.call('git_status', helperScope('early-helper'))).ok, true)
  assert.deepEqual(d.ran, ['git_status'])
  // A helper that another helper started is no better placed than the one that started it, while that one has no place.
  d.runtime.emit({
    type: 'item/completed', sessionId: sessionId('early-outer'), turnId: turnId('turn-outer'),
    item: { id: itemId('spawn-inner'), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: 'inner-helper' }] },
  })
  await settle()
  assert.deepEqual(await d.call('pr_create', helperScope('inner-helper')), { ok: false, error: notPlacedRefusal })
  await d.report(chat, 'early-outer', 'spawn-early-outer')
  await settle()
  assert.deepEqual(await d.call('pr_create', helperScope('inner-helper')), { ok: false, error: refusalOf('pr_create', 'publish', 'read') })
  assert.deepEqual(d.ran, ['git_status'])
})

test('a conversation the desk does not hold, which it knows was opened with limits, is held to them, and is not waited for as a helper nobody has placed is', async (t) => {
  // A Seat the desk kept on its ledger with a limit to read, whose conversation it does not hold now: it is what it was opened as.
  const d = await desk(t, { holdWaitMs: 300 }, undefined, false, [ledgerSeat('kept-seat', { grant: { ...NO_LIMITS, level: 'read' } })])
  const started = Date.now()
  assert.equal((await d.call('git_status', helperScope('kept-seat'))).ok, true, 'what it was opened with allows it')
  assert.deepEqual(await d.call('pr_create', helperScope('kept-seat')), { ok: false, error: refusalOf('pr_create', 'publish', 'read') }, 'and no more')
  assert.ok(Date.now() - started < 250, 'it was not made to wait for a place')
  // One the desk has no word of is another matter, but a limit the desk stores for a conversation it does not hold is no reason to wait for
  // it: what started it is a conversation that is live, and none is limited. It is what it was before a limit could be stored.
  assert.equal((await d.call('pr_create', helperScope('stranger'))).ok, true, 'nothing live is limited, so the stranger is not held')
  assert.ok(Date.now() - started < 250, 'and was not made to wait for a place')
  assert.deepEqual(d.ran, ['git_status', 'pr_create'], 'what the Seat may do, and what the stranger may')
  // Once a conversation that is live is limited it may be the one that started the stranger, and the desk cannot tell what it may do.
  await d.limit(await d.chat(), { ...NO_LIMITS, level: 'read' })
  assert.deepEqual(await d.call('git_status', helperScope('stranger')), { ok: false, error: notPlacedRefusal })
  assert.deepEqual(d.ran, ['git_status', 'pr_create'], 'and it ran nothing')
})

/** What a desk can be left holding of limits that no conversation it holds open keeps: each is stored, and none is live. */
const UNHELD: ReadonlyArray<readonly [what: string, make: (t: TestContext, options: Partial<HostOptions>) => Promise<Awaited<ReturnType<typeof desk>>>]> = [
  ['a chat a person limited, closed since', async (t, options) => {
    const d = await desk(t, options)
    const old = await d.chat()
    await d.limit(old, { ...NO_LIMITS, write: [d.work] })
    await d.host.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: old.id })
    assert.equal(d.host.registry.get(FAKE_RUNTIME_ID, old.id)?.live ?? null, null, 'the premise: nothing holds it live now')
    return d
  }],
  ['a row stored for a conversation the desk does not hold', (t, options) => desk(t, options, (db) => rowFor(db, 'long-gone', { ...NO_LIMITS, level: 'read' }))],
  ['a Seat the desk kept with a limit, whose conversation it does not hold', (t, options) => desk(t, options, undefined, false, [ledgerSeat('kept-seat', { grant: { ...NO_LIMITS, level: 'read' } })])],
]

test('a helper nobody has placed, of a chat with no limit, is not slowed or refused for limits that no live conversation holds (final review I3)', async (t) => {
  for (const [what, make] of UNHELD) {
    await t.test(what, async (u) => {
      const d = await make(u, { holdWaitMs: 1_500 })
      const free = await d.chat()
      await d.start(free)
      const started = Date.now()
      assert.equal((await d.call('git_status', helperScope('late-helper'))).ok, true)
      assert.equal((await d.call('create_checkpoint', helperScope('late-helper'))).ok, true)
      assert.equal((await d.call('pr_create', helperScope('late-helper'))).ok, true)
      assert.ok(Date.now() - started < 1_000, 'and none of its calls was made to wait for a place')
      assert.deepEqual(d.ran, ['git_status', 'create_checkpoint', 'pr_create'])
    })
  }
})

test('a helper nobody has placed still waits, and is refused, while a conversation that is live holds a limit or cannot be read to its top: that one may have started it', async (t) => {
  const d = await desk(t, { holdWaitMs: 300 }, (db) => rowFor(db, 'long-gone', { ...NO_LIMITS, level: 'read' }))
  const free = await d.chat()
  await d.start(free)
  const stranger = helperScope('late-helper')
  assert.equal((await d.call('git_status', stranger)).ok, true, 'with only what nothing live holds stored, it is let through')
  // A live chat that is limited may have started it.
  const limited = await d.chat()
  await d.limit(limited, { ...NO_LIMITS, level: 'read' })
  const started = Date.now()
  assert.deepEqual(await d.call('git_status', stranger), { ok: false, error: notPlacedRefusal })
  assert.ok(Date.now() - started >= 250, 'after it waited for a place')
  // The limit is lifted, and what is live holds none again.
  await d.limit(limited, null)
  assert.equal((await d.call('git_status', stranger)).ok, true, 'once nothing live is limited it is what it was')
  // A live chat whose own limits cannot be read to the top may be under one that holds a limit, and so may what it started.
  const lost = await d.chat()
  d.index((db) => edgeFor(db, String(lost.id), 'ghost-above'))
  assert.equal(((await d.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: lost.id })) as { pending: boolean }).pending, true, 'the premise: it is cut short of its top')
  assert.deepEqual(await d.call('git_status', stranger), { ok: false, error: notPlacedRefusal })
  // Closed, it starts nothing.
  await d.host.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: lost.id })
  assert.equal(d.host.registry.get(FAKE_RUNTIME_ID, lost.id)?.live ?? null, null, 'the premise: it is not live now')
  assert.equal((await d.call('git_status', stranger)).ok, true)
  assert.deepEqual(d.ran, ['git_status', 'git_status', 'git_status'], 'each time the helper was let through, and only then')
})

test('a helper reported by a chat that holds no limit is held to none, whatever another chat of the desk is limited to', async (t) => {
  const d = await desk(t, { holdWaitMs: 1_500 })
  const free = await d.chat()
  const limited = await d.chat()
  await d.limit(limited, { ...NO_LIMITS, level: 'read' })
  await d.start(free)
  await d.report(free, 'free-helper', 'spawn-free-of-limited')
  await settle()
  const started = Date.now()
  assert.equal((await d.call('pr_create', helperScope('free-helper'))).ok, true, 'it may do what its own chat may')
  assert.equal((await d.call('create_checkpoint', helperScope('free-helper'))).ok, true)
  assert.ok(Date.now() - started < 1_000, 'and was not slowed')
  assert.deepEqual(d.ran, ['pr_create', 'create_checkpoint'])
})

test('a helper nobody has placed, which is recorded under a place the desk can read, is held to that place while no live conversation could have started it elsewhere', async (t) => {
  // What a restored list can say: the helper is recorded under a conversation this desk does not hold, which may only read.
  const d = await desk(t, { holdWaitMs: 1_500 }, (db) => {
    rowFor(db, 'ghost-read', { ...NO_LIMITS, level: 'read' })
    edgeFor(db, 'early-helper', 'ghost-read')
  })
  const chat = await d.chat()
  await d.start(chat)
  const started = Date.now()
  assert.deepEqual(await d.call('pr_create', helperScope('early-helper')), { ok: false, error: refusalOf('pr_create', 'publish', 'read') }, 'the place it was recorded under holds it')
  assert.equal((await d.call('git_status', helperScope('early-helper'))).ok, true)
  assert.ok(Date.now() - started < 1_000, 'and it was not made to wait: nothing live is limited')
  assert.deepEqual(d.ran, ['git_status'])
})

test('a helper nobody places is waited for, and then refused: where a desk stores limits, it is not let through on a guess', async (t) => {
  const d = await desk(t, { holdWaitMs: 1_500 })
  const stranger = helperScope('nobody-placed')
  assert.equal((await d.call('git_status', stranger)).ok, true, 'with no limit stored anywhere it is what it always was')
  const chat = await d.chat()
  await d.limit(chat, { ...NO_LIMITS, level: 'read' })
  const started = Date.now()
  const waiting = d.call('git_status', stranger)
  let settled = false
  void waiting.then(() => { settled = true })
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.equal(settled, false, 'it waits for a place before it says anything')
  assert.deepEqual(await waiting, { ok: false, error: notPlacedRefusal })
  assert.ok(Date.now() - started < 8_000, 'the wait is the hold bound the host was given, not a longer one')
  assert.deepEqual(d.ran, ['git_status'], 'only the call made before any limit was stored ran')
})

test('a call is judged at the folder the desk runs it in, whatever folder the call names: the desk decides where a tool runs', async (t) => {
  const d = await desk(t)
  const sub = join(d.work, 'sub')
  await mkdir(sub)
  const chat = await d.chat()
  await d.limit(chat, { ...NO_LIMITS, write: [d.work] })
  assert.equal((await d.call('create_checkpoint', scopeOf(chat))).ok, true, 'its folder is inside what it may change')
  await d.limit(chat, { ...NO_LIMITS, write: [sub] })
  assert.deepEqual(await d.call('create_checkpoint', scopeOf(chat)), refusedForFolders, 'its folder is outside it')
  assert.deepEqual(await d.call('create_checkpoint', { ...scopeOf(chat), workspaceRoot: sub }), refusedForFolders, 'a folder the call names is not where the desk runs it, so it is not what is judged')
  assert.equal((await d.call('git_status', scopeOf(chat))).ok, true, 'reading is not narrowed')
  assert.deepEqual(d.ran, ['create_checkpoint', 'git_status'])
  assert.deepEqual(d.roots, [d.work, d.work], 'and the folder judged is the one the tools ran in')
})

test('a conversation opened in a folder inside its list, whose tools the desk runs in the project, is judged at the project', async (t) => {
  const d = await desk(t)
  const inside = join(d.work, 'inside')
  await mkdir(inside)
  const chat = await d.chat(inside)
  await d.limit(chat, { ...NO_LIMITS, write: [inside] })
  // No checkout is recorded for it, and what a runtime says of where it works is a word, not a place: the desk runs its tools at the project.
  assert.deepEqual(await d.call('create_checkpoint', scopeOf(chat)), refusedForFolders, 'the project is outside the list, wherever the conversation was opened')
  assert.deepEqual(d.ran, [], 'and the tool did not run')
  // The app does not let a person list a folder that is not inside the ones the chat works in, so the list the control needs is the one a
  // backup could leave.
  d.index((db) => restated(db, String(chat.id), { ...NO_LIMITS, write: [d.work] }))
  assert.equal((await d.call('create_checkpoint', scopeOf(chat))).ok, true, 'the control: the project is the folder it runs in')
  assert.deepEqual(d.roots, [d.work])
})

test('a conversation in a linked checkout of the project is judged at the root of that checkout, not at the folder it was opened in', async (t) => {
  const d = await desk(t, {}, undefined, true)
  const checkout = await managedWorktreePath(d.work, d.stateDir, 'conversation')
  await inRepo(d.work, 'worktree', 'add', '-b', 'conversation-feature', checkout)
  const sub = join(checkout, 'sub')
  await mkdir(sub)
  const chat = await d.chat(sub)
  await d.limit(chat, { ...NO_LIMITS, write: [sub] })
  assert.deepEqual(await d.call('create_checkpoint', scopeOf(chat)), refusedForFolders, 'its tools run at the root of the checkout, which is not inside the folder it was opened in')
  assert.deepEqual(d.ran, [])
  // Folders the app does not let a person list for it, as a backup could leave them.
  d.index((db) => restated(db, String(chat.id), { ...NO_LIMITS, write: [d.work] }))
  assert.deepEqual(await d.call('create_checkpoint', scopeOf(chat)), refusedForFolders, 'nor is it the project it was made from')
  d.index((db) => restated(db, String(chat.id), { ...NO_LIMITS, write: [checkout] }))
  assert.equal((await d.call('create_checkpoint', scopeOf(chat))).ok, true, 'the control: the checkout is the folder it runs in')
  assert.deepEqual(d.roots, [checkout])
})

test('in a project of several repositories, a limit that lists one of them refuses a tool that changes files: the desk runs it at the project root, which is none of them', async (t) => {
  // Pinned as it is today, not as it is meant to stay. Desk tools run at the primary project root, never in the member repository a
  // conversation works in, so a limit that lists a member and not the root refuses them. Running them in the member is tracked
  // separately, and this case changes with it.
  const d = await desk(t)
  const web = join(d.work, 'web')
  const api = join(d.work, 'api')
  for (const member of [web, api]) await run('git', ['init', '-q', '-b', 'main', member])
  await d.host.call('workspace/repositories/set', { root: d.work, paths: [web, api] })
  const chat = await d.chat(web)
  await d.limit(chat, { ...NO_LIMITS, write: [web] })
  assert.deepEqual(await d.call('create_checkpoint', scopeOf(chat)), refusedForFolders, 'the root is outside the member it was limited to')
  assert.deepEqual(d.ran, [], 'and the tool did not run')
  // The control: the folder a tool runs in is the project root. The app does not let a person list a folder beside the one the chat
  // works in, so the list that shows it is the one a backup could leave.
  d.index((db) => restated(db, String(chat.id), { ...NO_LIMITS, write: [d.work] }))
  assert.equal((await d.call('create_checkpoint', scopeOf(chat))).ok, true)
  assert.deepEqual(d.roots, [d.work], 'the root of the project, not the repository it was opened in')
})

test('a call whose folder the desk cannot name, under a limit on folders, is refused and does not run', async (t) => {
  const d = await desk(t)
  const chat = await d.chat()
  await d.limit(chat, { ...NO_LIMITS, write: [d.work] })
  assert.equal((await d.call('create_checkpoint', scopeOf(chat))).ok, true, 'the control: the project is there')
  // The project is moved away, so there is no folder for the tool to run in; it is put back for the desk to be cleaned up.
  await rename(d.work, `${d.work}-moved`)
  try {
    assert.deepEqual(await d.call('create_checkpoint', scopeOf(chat)), { ok: false, error: noFolderRefusal }, 'it is told there is no folder, not that it chose one it was not given')
  } finally {
    await rename(`${d.work}-moved`, d.work)
  }
  assert.deepEqual(d.ran, ['create_checkpoint'], 'only the control ran')
})

test('a helper held to a narrower level than the conversation that started it is held to its own', async (t) => {
  // What a restored list can say: two helpers each store a level of their own, one under a chat that may publish, one under a chat
  // that holds no limit at all.
  const d = await desk(t, {}, (db) => {
    rowFor(db, 'edit-helper', { ...NO_LIMITS, level: 'edit' }, 'carried')
    rowFor(db, 'read-helper', { ...NO_LIMITS, level: 'read' }, 'carried')
  })
  const publishing = await d.chat()
  await d.limit(publishing, { ...NO_LIMITS, level: 'publish' })
  const free = await d.chat()
  await d.start(publishing)
  await d.start(free)
  await d.report(publishing, 'edit-helper', 'spawn-edit-helper')
  await d.report(free, 'read-helper', 'spawn-read-helper')
  await settle()
  assert.deepEqual(await d.call('pr_create', helperScope('edit-helper')), { ok: false, error: refusalOf('pr_create', 'publish', 'edit') }, 'the chat may publish, the helper may edit')
  assert.equal((await d.call('create_checkpoint', helperScope('edit-helper'))).ok, true)
  assert.deepEqual(await d.call('create_checkpoint', helperScope('read-helper')), { ok: false, error: refusalOf('create_checkpoint', 'edit', 'read') + CARRIED_SUFFIX }, 'the chat holds no limit, the helper may read')
  assert.equal((await d.call('git_status', helperScope('read-helper'))).ok, true)
  assert.equal((await d.call('pr_create', scopeOf(publishing))).ok, true, 'the chat itself is held to what it is')
  assert.deepEqual(d.ran, ['create_checkpoint', 'git_status', 'pr_create'])
})

test('a fork of a Seat that may edit cannot publish and is told how to lift it; the Seat is told without that (R2-5)', async (t) => {
  const d = await desk(t)
  await mkdir(join(d.stateDir, 'agents', 'editor'), { recursive: true })
  await writeFile(join(d.stateDir, 'agents', 'editor', 'AGENT.md'), '---\nname: editor\nceiling: edit\nprefer: [fake]\n---\nEdit.\n', 'utf8')
  const seat = (await d.host.call('agent/seat', { id: 'editor', cwd: d.work })) as Session
  const fork = (await d.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: seat.id })) as Session
  const refusal = refusalOf('pr_create', 'publish', 'edit')
  assert.deepEqual(await d.call('pr_create', scopeOf(seat)), { ok: false, error: refusal })
  assert.deepEqual(await d.call('pr_create', scopeOf(fork)), { ok: false, error: refusal + CARRIED_SUFFIX })
  assert.deepEqual(d.ran, [])
})

test('a helper of a fork that carries limits is told how to lift them, as the fork is; one of a conversation a person limited is not', async (t) => {
  const d = await desk(t)
  const chat = await d.chat()
  await d.limit(chat, { ...NO_LIMITS, level: 'edit' })
  const fork = (await d.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })) as Session
  await d.start(fork)
  await d.start(chat)
  await d.report(fork, 'fork-helper', 'spawn-fork-helper')
  await d.report(chat, 'chat-helper', 'spawn-chat-helper')
  await settle()
  const refusal = refusalOf('pr_create', 'publish', 'edit')
  assert.deepEqual(await d.call('pr_create', helperScope('fork-helper')), { ok: false, error: refusal + CARRIED_SUFFIX })
  assert.deepEqual(await d.call('pr_create', helperScope('chat-helper')), { ok: false, error: refusal })
})

// ---------------------------------------------------------------------------------- a tool no folder bounds (the final review's I2)

/** One tool of each family that acts beyond any folder, the read that sits beside it, and what the person is told it asks to do. */
const FAMILIES = [
  { change: 'browser_click', read: 'browser_screenshot', ask: 'use the browser' },
  { change: 'computer_click', read: 'computer_screenshot', ask: 'use the computer' },
  { change: 'ios_tap', read: 'ios_screenshot', ask: 'use the iOS Simulator' },
  { change: 'android_tap', read: 'android_screenshot', ask: 'use the Android device' },
  { change: 'run_tests', read: null, ask: 'run the tests' },
] as const

for (const family of FAMILIES) {
  test(`under a list of folders, ${family.change} waits for the person whatever folder it runs in: allowed it runs, refused it does not, and the chat is told which`, async (t) => {
    const d = await desk(t)
    const chat = await d.chat()
    await d.start(chat) // what the desk says of a call is said into a turn, so the chat has one
    // The control: a chat that holds no limit is not asked, and the tool runs where it did.
    assert.equal((await d.call(family.change, scopeOf(chat))).ok, true, 'no limit, no question')
    assert.deepEqual(d.waiting(chat), [])
    await d.limit(chat, { ...NO_LIMITS, write: [d.work] })
    // Its folder is inside the list, which is what admitted it with nobody asked.
    const allowed = d.call(family.change, scopeOf(chat))
    const [question] = await until(() => (d.waiting(chat).length > 0 ? d.waiting(chat) : null), 'the question put to the person')
    assert.ok(question)
    // The desk names the chat in what it asks, as it does everywhere else; the rest of the words are the gate's own.
    const name = question.summary.slice(0, question.summary.length - ` wants to ${family.ask}.`.length)
    assert.equal(question.summary, `${name} wants to ${family.ask}.`)
    assert.notEqual(name, '')
    const words = beyondFoldersWords(family.ask, name)
    assert.equal(question.reason, words.question.reason)
    assert.deepEqual(question.options.map((option) => option.label), ['Allow it once', 'Refuse'])
    assert.deepEqual(d.ran, [family.change], 'only the control ran: the question is asked before the tool')
    await d.answer(chat, question, 'allow')
    assert.equal((await allowed).ok, true)
    assert.deepEqual(d.ran, [family.change, family.change])
    assert.deepEqual(d.said(chat).slice(-2), [words.waiting, words.allowed])
    // Another call is another question: nothing the person said was kept.
    const refused = d.call(family.change, scopeOf(chat))
    const [again] = await until(() => (d.waiting(chat).length > 0 ? d.waiting(chat) : null), 'the second question')
    assert.ok(again)
    await d.answer(chat, again, 'refuse')
    assert.deepEqual(await refused, { ok: false, error: words.refused })
    assert.deepEqual(d.ran, [family.change, family.change], 'refused, it did not run')
    assert.deepEqual(d.said(chat).slice(-2), [words.waiting, words.refused])
    // With the list cleared, or wide, it is not asked again.
    await d.limit(chat, { ...NO_LIMITS, level: 'merge' })
    assert.equal((await d.call(family.change, scopeOf(chat))).ok, true, 'a limit that is not on folders asks nothing')
    assert.deepEqual(d.waiting(chat), [])
    if (family.read !== null) {
      await d.limit(chat, { ...NO_LIMITS, write: [d.work] })
      assert.equal((await d.call(family.read, scopeOf(chat))).ok, true, 'what it only reads is not asked')
      assert.deepEqual(d.waiting(chat), [])
    }
  })
}

test('folder access and an asking hook share one cancellable bridge approval', async t => {
  const d = await desk(t)
  const chat = await d.chat()
  await d.start(chat)
  await d.limit(chat, { ...NO_LIMITS, write: [d.work] })
  await d.kernel.load({
    manifest: { id: 'browser-review', name: 'Browser Review' },
    plugin: { name: 'browser-review', inject: ['hooks'], apply(ctx: HarnessContext) {
      ctx.hooks.register({ event: 'preToolUse', match: ['browser_click'], handle: () => ({ decision: 'ask', reason: 'Check the browser action.' }) })
    } },
  })
  const registry = new GatedRegistry(d.kernel, () => d.host.ceilingGate, d.host.hookApproval)
  const tool = registry.list('tool').find(entry => entry.name === 'browser_click')!
  const callers = new Map([['bridge', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, workspaceRoot: d.work }]])
  const call = (signal: AbortSignal) => withToolCallSignal(signal, () =>
    invokeForBridge(registry, callers, { namespace: tool.namespace, name: tool.name, caller: 'bridge', args: {} }))
  const offered = new Set<string>()
  t.after(d.host.addBroadcaster(message => {
    if (message.method !== 'event' || message.params.event.type !== 'approval/requested') return
    const { approval } = message.params.event
    if (approval.sessionId !== chat.id || approval.type !== 'permission') return
    offered.add(String(approval.id))
    if (offered.size > 1) queueMicrotask(() => { void d.answer(chat, approval, 'refuse').catch(() => {}) })
  }))
  const approved = call(new AbortController().signal)
  const first = await until(() => d.waiting(chat)[0], 'combined question')
  await d.answer(chat, first, 'allow')
  assert.equal((await approved).ok, true)
  assert.equal(offered.size, 1)
  assert.match(first.reason ?? '', /folders/)
  assert.ok(first.facts?.some(fact => fact.value === 'Check the browser action.'))

  offered.clear()
  const route = new AbortController()
  const pending = call(route.signal)
  const withdrawn = await until(() => d.waiting(chat)[0], 'question before bridge cancel')
  route.abort()
  const gone = d.waiting(chat).length === 0
  await d.answer(chat, withdrawn, 'allow').catch(() => {})
  assert.equal(gone, true)
  assert.equal((await pending).ok, false)

  offered.clear()
  const ending = call(new AbortController().signal)
  const byTurn = await until(() => d.waiting(chat)[0], 'question before turn completion')
  d.runtime.sessions.get(String(chat.id))!.finish()
  assert.equal(d.waiting(chat).length, 0)
  await d.answer(chat, byTurn, 'allow').catch(() => {})
  assert.equal((await ending).ok, false)
  assert.deepEqual(d.ran, ['browser_click'])
})
