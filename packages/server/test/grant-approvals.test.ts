// packages/server/test/grant-approvals.test.ts
import assert from 'node:assert/strict'
import { mkdir, readFile, realpath, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { test as run, type TestContext, type TestOptions } from 'node:test'

import { createLeadJournal, reduceLeadRecord } from '@harnessdesk/lead'
import {
  HOST_APPROVALS_CEILING_REFUSAL, HOST_APPROVALS_OPTION_ID, NO_LIMITS, approvalId, grantOfCeiling, itemId, parseLeadAcceptanceContract, sessionId, turnId,
  type AgentEvent, type AgentSession, type Approval, type ApprovalDecision, type ApprovalOption, type CapabilityGrant, type ConfigOption, type GrantControl, type OptionValue, type RuntimeId, type RuntimeInfo, type Session, type SessionId, type SessionOptions, type SessionSettings,
} from '@harnessdesk/protocol'

import type { AuditEntry } from '../src/audit.js'
import { judgeApproval, unaskedSentence } from '../src/grants/approvals.js'
import type { GrantResolution } from '../src/grants/resolve.js'
import { UNSETTLED } from '../src/ceilings/hold.js'
import { openSessionDatabase } from '../src/session-database.js'
import { evidenceDesk, makeRepo, writeAgent } from './fixtures/evidence-desk.js'
import { FAKE_RUNTIME_ID, FakeRuntime, type FakeSession } from './fixtures/fake-runtime.js'
import { Client, halt, start, stop, until, type Harness } from './fixtures/harness.js'
import { HoldFake, HoldSession } from './fixtures/hold-runtime.js'
import { tempDir } from './scratch.js'

type Body = (t: TestContext) => void | Promise<void>

/**
 * A test here drives a desk, and some of them a runtime that is made to answer late or never: one that hangs is stopped at its limit
 * and fails, and the rest still run. A test that names a limit of its own keeps it.
 */
function test(name: string, body: Body): Promise<void>
function test(name: string, options: TestOptions, body: Body): Promise<void>
function test(name: string, second: TestOptions | Body, third?: Body): Promise<void> {
  return typeof second === 'function' ? run(name, { timeout: 30_000 }, second) : run(name, { timeout: 30_000, ...second }, third!)
}

const base = { id: approvalId('a1'), sessionId: sessionId('s1'), requestedAt: 0 }
const deny = [{ id: 'no', label: 'Deny', intent: 'deny' as const }]
const command: Approval = { ...base, type: 'command', command: 'rm -rf build', cwd: '/w', actions: [], options: deny }
const change = (path: string): Approval => ({ ...base, type: 'fileChange', changes: [{ path, kind: { type: 'update' }, diff: '' }], options: deny } as Approval)
const permission = (file: string): Approval => ({ ...base, type: 'permission', summary: 'Write a file', facts: [{ label: 'File', value: file }], options: deny })
const granted = (grant: CapabilityGrant): GrantResolution => ({ kind: 'grant', grant, source: 'person', stored: true })
const inW = granted({ ...NO_LIMITS, write: ['/w'] })

test('with no grant, or one that narrows nothing, approvals take today\'s path', () => {
  assert.deepEqual(judgeApproval(command, { kind: 'none' }, '/w'), { kind: 'rules' })
  assert.deepEqual(judgeApproval(command, granted(NO_LIMITS), '/w'), { kind: 'rules' })
})

test('a narrowed conversation\'s commands and permissions go to the person; no approve rule answers them', () => {
  assert.deepEqual(judgeApproval(command, inW, '/w'), { kind: 'person' })
  assert.deepEqual(judgeApproval(permission('/w/a.ts'), inW, '/w'), { kind: 'person' })
  assert.deepEqual(judgeApproval(change('/w/a.ts'), inW, '/w'), { kind: 'person' })
  assert.deepEqual(judgeApproval(command, { kind: 'pending' }, null), { kind: 'person' }, 'an unplaced helper is the person\'s too')
})

test('a change outside the write list is declined, whether the agent names it as a change or as a permission fact', () => {
  assert.deepEqual(judgeApproval(change('/x/a.ts'), inW, '/w'), { kind: 'decline', reason: '/x/a.ts is outside the folders this conversation may change.' })
  assert.deepEqual(judgeApproval(permission('/x/a.ts'), inW, '/w'), { kind: 'decline', reason: '/x/a.ts is outside the folders this conversation may change.' })
  assert.deepEqual(judgeApproval(change('src/a.ts'), inW, '/w'), { kind: 'person' }, 'relative to the conversation folder')
  assert.equal(judgeApproval(change('src/a.ts'), inW, null).kind, 'decline', 'relative with no folder to resolve against')
  assert.equal(judgeApproval(change('/w/a.ts'), granted(grantOfCeiling('read')), '/w').kind, 'decline', 'a read level changes nothing')
})

test('a conversation held only to what it was opened with, which nothing stored, takes today\'s path at every level', () => {
  for (const level of ['read', 'edit', 'publish', 'merge'] as const) {
    const opened: GrantResolution = { kind: 'grant', grant: grantOfCeiling(level), source: 'seat', stored: false }
    assert.deepEqual(judgeApproval(command, opened, '/w'), { kind: 'rules' }, `a command, at ${level}`)
    assert.deepEqual(judgeApproval(permission('/w/a.ts'), opened, '/w'), { kind: 'rules' }, `a permission, at ${level}`)
    assert.deepEqual(judgeApproval(change('/x/a.ts'), opened, '/w'), { kind: 'rules' }, `a change, at ${level}`)
  }
  assert.deepEqual(judgeApproval(command, { kind: 'grant', grant: grantOfCeiling('read'), source: 'consult', stored: false }, '/w'), { kind: 'rules' }, 'a consult is held as it was')
  assert.equal(judgeApproval(command, granted(grantOfCeiling('merge')), '/w').kind, 'person', 'the same level, once a person stored it, is a limit')
})

test('through the host: an approve rule answers a command in a chat with no grant, and not in one with a grant', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  await h.host.call('app/state/set', { patch: { permissionPolicy: [{ id: 'r1', name: 'Allow cleanup', match: { type: 'command', pattern: 'rm -rf' }, action: 'approve' }] } })
  const work = await realpath(tempDir('grant-approve-'))
  const plain = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const answered = await (h.runtime.sessions.get(String(plain.id)) as FakeSession).askApproval(approvalId('ap-plain'))
  assert.deepEqual(answered, { type: 'option', optionId: 'opt-0' }, 'today: the rule approves')
  const limited = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, grant: { ...NO_LIMITS, write: [work] } })
  const waiting = (h.runtime.sessions.get(String(limited.id)) as FakeSession).askApproval(approvalId('ap-limited'))
  await until(() => (h.host.registry.get(FAKE_RUNTIME_ID, limited.id)?.approvals.size ?? 0) === 1, 5_000, 'the approval to reach the person')
  await h.host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, approvalId: approvalId('ap-limited'), decision: { type: 'option', optionId: 'opt-1' } })
  assert.deepEqual(await waiting, { type: 'option', optionId: 'opt-1' }, 'the person answered, not the rule')
})

test('the copy an unloaded chat is put back from says the limits it is held to', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-copy-'))
  const limited = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } }), at = { runtime: FAKE_RUNTIME_ID, sessionId: limited.id }
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  h.runtime.emit({ type: 'session/settings', sessionId: limited.id, settings: { cwd: work, model: 'fake-1' } })
  const told = await h.host.call('session/grant', at)
  assert.deepEqual(told.grant?.write, [work])
  assert.deepEqual((await h.host.call('session/cache-snapshot', at))?.session.settings?.grant, told)
})

test('through the host: a deny rule still answers in a chat with a grant', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  await h.host.call('app/state/set', { patch: { permissionPolicy: [{ id: 'r1', name: 'No rm -rf', match: { type: 'command', pattern: 'rm -rf' }, action: 'deny' }] } })
  const work = await realpath(tempDir('grant-deny-'))
  const limited = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, grant: { ...NO_LIMITS, write: [work] } })
  assert.deepEqual(await (h.runtime.sessions.get(String(limited.id)) as FakeSession).askApproval(approvalId('ap-deny')), { type: 'option', optionId: 'opt-1' })
})

test('through the host: an approve rule still answers a Seat that is held only to what it was opened with, and not one that a stored limit narrows', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  await h.host.call('app/state/set', { patch: { permissionPolicy: [{ id: 'r1', name: 'Allow cleanup', match: { type: 'command', pattern: 'rm -rf' }, action: 'approve' }] } })
  const work = await realpath(tempDir('grant-seat-rule-'))
  const seat = { agent: 'writer', name: 'Writer', briefDigest: 'digest', standing: { kind: 'permission', permission: 'merge' }, seatLabel: 'Fake', passedOver: [], ceiling: { level: 'merge', hold: 'asked' }, ceilingNote: null } as const
  const plain = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  h.host.registry.seatAs(FAKE_RUNTIME_ID, plain.id, seat)
  assert.deepEqual((await h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: plain.id })).grant, grantOfCeiling('merge'), 'the premise: it is held to its level, and nothing is stored')
  const asked = (h.runtime.sessions.get(String(plain.id)) as FakeSession).askApproval(approvalId('ap-seat'))
  const answered = await Promise.race([asked, new Promise<string>((resolve) => { setTimeout(() => resolve('left waiting'), 3_000).unref() })])
  assert.deepEqual(answered, { type: 'option', optionId: 'opt-0' }, 'the rule approves, as it did')
  // A limit a person stored for the conversation before it was seated is met with what it was opened with, and is theirs to answer for.
  const limited = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, grant: { ...NO_LIMITS, write: [work] } })
  h.host.registry.seatAs(FAKE_RUNTIME_ID, limited.id, seat)
  const waiting = (h.runtime.sessions.get(String(limited.id)) as FakeSession).askApproval(approvalId('ap-limited-seat'))
  await until(() => (h.host.registry.get(FAKE_RUNTIME_ID, limited.id)?.approvals.size ?? 0) === 1, 5_000, 'the approval to reach the person')
  await h.host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, approvalId: approvalId('ap-limited-seat'), decision: { type: 'option', optionId: 'opt-1' } })
  assert.deepEqual(await waiting, { type: 'option', optionId: 'opt-1' }, 'the person answered, not the rule')
})

test('through the host: a held setting cannot be changed, and Allow is reset to asking when a chat is narrowed', async (t) => {
  const holds = new HoldFake()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-options-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const live = holds.sessions.get(String(chat.id))!
  const set: [string, unknown][] = []
  const approvals: ConfigOption = {
    type: 'select', id: HOST_APPROVALS_OPTION_ID, category: '_permissions', label: 'Approvals', currentValue: 'allow',
    choices: [{ value: 'ask', label: 'Ask' }, { value: 'allow', label: 'Allow' }],
  }
  const realOptions = live.options.bind(live)
  const realSet = live.setOption.bind(live)
  t.mock.method(live, 'options', () => [...realOptions(), approvals])
  t.mock.method(live, 'setOption', async (id: string, value: string) => { set.push([id, value]); if (id !== HOST_APPROVALS_OPTION_ID) await realSet(id, value) })
  await h.host.call('session/grant/set', { runtime: holds.info.id, sessionId: chat.id, grant: { ...NO_LIMITS, level: 'read' } })
  assert.ok(set.some(([id, value]) => id === HOST_APPROVALS_OPTION_ID && value === 'ask'), 'Allow was reset to asking')
  await assert.rejects(h.host.call('session/options/set', { runtime: holds.info.id, sessionId: chat.id, optionId: 'sandbox', value: 'full' }), /limits hold this setting/)
  await assert.rejects(h.host.call('session/options/set', { runtime: holds.info.id, sessionId: chat.id, optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' }), /put every request to you/)
})

// ---------------------------------------------------------------------------------------------------- beyond the plan's tests

const approveCleanup = { id: 'r-cleanup', name: 'Allow cleanup', match: { type: 'command', pattern: 'rm -rf' }, action: 'approve' }
const approvePermissions = { id: 'r-permission', name: 'Allow edits', match: { type: 'permission' }, action: 'approve' }
const ASKS: readonly ApprovalOption[] = [{ id: 'ok', label: 'Allow', intent: 'approve' }, { id: 'no', label: 'Deny', intent: 'deny' }]
/** Lets what the host does a moment after an event, not within it, be done. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 40))
/** Waits for a condition only the desk can make true, asked of it over the wire. */
const eventually = async (check: () => Promise<boolean>, what: string, timeoutMs = 5_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
/** The notices a window was told of one conversation: what a person is told in it when nothing else would. */
const noticesOf = (client: Client, id: SessionId) =>
  client.events.flatMap((event: AgentEvent) => event.type === 'notice' && event.sessionId === id ? [{ class: event.class, level: event.level, message: event.message }] : [])
const raise = (h: Harness, runtimeSays: HoldFake | Harness['runtime'], chat: SessionId, id: string, over: Record<string, unknown>): void =>
  runtimeSays.emit({ type: 'approval/requested', approval: { id: approvalId(id), sessionId: chat, requestedAt: 0, ...over } as Approval })
const editing = (file: string, options: readonly ApprovalOption[] = ASKS): Record<string, unknown> =>
  ({ type: 'permission', summary: 'Write a file', facts: [{ label: 'File', value: file }], options })

/** A chat of `h` held to `grant`, with what the host says to its agent recorded instead of done. */
const limited = async (t: TestContext, h: Harness, grant: CapabilityGrant, cwd: string) => {
  const chat = await h.host.call('session/create', { runtime: h.runtime.info.id, options: { cwd } })
  await h.host.call('session/grant/set', { runtime: h.runtime.info.id, sessionId: chat.id, grant })
  const live = h.runtime.sessions.get(String(chat.id)) as FakeSession
  const told: { readonly id: string; readonly decision: ApprovalDecision }[] = []
  t.mock.method(live, 'respondToApproval', async (id: string, decision: ApprovalDecision) => { told.push({ id: String(id), decision }) })
  return { chat, live, told }
}

test('through the host: a change outside the folders is refused at once, even where a rule would approve it; it is said, audited, and counted as a denial', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  await h.host.call('app/state/set', { patch: { permissionPolicy: [approvePermissions] } })
  const work = await realpath(tempDir('grant-decline-'))
  const outside = join(await realpath(tempDir('grant-decline-outside-')), 'a.ts')
  const { chat, told } = await limited(t, h, { ...NO_LIMITS, write: [work] }, work)
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  const denials: string[] = []
  const team = h.host.teamPlane
  const noted = team.noteDenial.bind(team)
  team.noteDenial = (runtime, id) => { denials.push(id); noted(runtime, id) }
  raise(h, h.runtime, chat.id, 'ap-out', editing(outside))
  await until(() => told.length === 1, 5_000, 'the agent to be answered')
  assert.deepEqual(told, [{ id: 'ap-out', decision: { type: 'option', optionId: 'no' } }], 'the agent was told no, not yes')
  const record = h.host.registry.get(FAKE_RUNTIME_ID, chat.id)!
  assert.equal(record.approvals.size, 0, 'it never reached the person')
  assert.deepEqual(denials, [String(chat.id)], 'the relay guard is armed, as it is for a rule that denies')
  const said = `Refused by this conversation's limits: ${outside} is outside the folders this conversation may change.`
  await until(() => client.events.some((event: AgentEvent) => event.type === 'notice' && event.sessionId === chat.id && event.message === said), 5_000, 'the refusal to be said in the conversation')
  const audit = (await h.host.call('audit/query', { root: work })) as AuditEntry[]
  assert.ok(audit.some((entry) => entry.kind === 'approval/autoDecided' && entry.sessionId === String(chat.id) && entry.decision === 'deny' && entry.rule === 'Access limits' && entry.approvalType === 'permission'), 'and it is in the log')
  // A change inside the folders is the person's to allow, and the rule that approves permissions does not answer it.
  raise(h, h.runtime, chat.id, 'ap-in', editing(join(work, 'a.ts')))
  await until(() => record.approvals.size === 1, 5_000, 'the change inside the folders to reach the person')
  await settle()
  assert.equal(told.length, 1, 'no rule answered it')
  // A change the agent names relative to the conversation's folder is judged where that folder puts it.
  raise(h, h.runtime, chat.id, 'ap-relative', editing('src/b.ts'))
  await until(() => record.approvals.size === 2 || told.length === 2, 5_000, 'the change named relative to the folder to be answered')
  assert.equal(record.approvals.size, 2, 'it falls inside the folders, so it reaches the person')
  assert.equal(told.length, 1, 'and is not refused')
})

test('through the host: a refusal by the limits picks the deny that is for this once, and cancels where the agent offers no deny', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-decline-options-'))
  const outside = join(await realpath(tempDir('grant-decline-options-outside-')), 'a.ts')
  const { chat, told } = await limited(t, h, { ...NO_LIMITS, write: [work] }, work)
  raise(h, h.runtime, chat.id, 'ap-forever', editing(outside, [{ id: 'never', label: 'Never allow', intent: 'deny', once: false }, { id: 'once', label: 'Deny', intent: 'deny' }]))
  raise(h, h.runtime, chat.id, 'ap-none', editing(outside, [{ id: 'ok', label: 'Allow', intent: 'approve' }]))
  await until(() => told.length === 2, 5_000, 'both to be answered')
  assert.deepEqual(told, [
    { id: 'ap-forever', decision: { type: 'option', optionId: 'once' } },
    { id: 'ap-none', decision: { type: 'cancel' } },
  ])
})

/** A desk whose index already holds these rows and helper edges, as a desk that was started before has left them. */
const deskStoring = async (t: TestContext, holds: HoldFake, stored: { readonly rows: ReadonlyArray<readonly [id: string, body: string]>; readonly edges?: ReadonlyArray<readonly [child: string, parent: string]> }, options: Parameters<typeof start>[0] = {}): Promise<Harness> => {
  const stateDir = tempDir('grant-approvals-desk-')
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

test('through the host: a conversation whose limits cannot be read to the top is the person\'s to answer, and no rule approves for it', async (t) => {
  const holds = new HoldFake()
  // The first chat this desk opens is `hold-session-1`; it is recorded under a conversation nothing knows, in a desk that stores a limit.
  const h = await deskStoring(t, holds, { rows: [['elsewhere', body({ level: 'read' })]], edges: [['hold-session-1', 'nobody-knows']] })
  await h.host.call('app/state/set', { patch: { permissionPolicy: [approveCleanup] } })
  const work = await realpath(tempDir('grant-pending-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  assert.equal(String(chat.id), 'hold-session-1')
  assert.equal((await h.host.call('session/grant', { runtime: holds.info.id, sessionId: chat.id })).pending, true, 'its chain is cut short')
  const waiting = holds.held[0]!.askApproval(approvalId('ap-pending'))
  await until(() => (h.host.registry.get(holds.info.id, chat.id)?.approvals.size ?? 0) === 1, 5_000, 'the approval to reach the person')
  await h.host.call('approval/respond', { runtime: holds.info.id, sessionId: chat.id, approvalId: approvalId('ap-pending'), decision: { type: 'option', optionId: 'opt-1' } })
  assert.deepEqual(await waiting, { type: 'option', optionId: 'opt-1' }, 'the person answered, not the rule')
})

test('through the host: a caller the desk has no place for is judged as the gate judges it, not by the row stored under its name, while a live conversation holds a limit that may have started it', async (t) => {
  const holds = new HoldFake()
  const work = await realpath(tempDir('grant-unplaced-'))
  const elsewhere = join(await realpath(tempDir('grant-unplaced-elsewhere-')), 'a.ts')
  // A row is only written down for it: it is no conversation of this desk, and nobody has reported it as a helper.
  const h = await deskStoring(t, holds, { rows: [['c-ghost', body({ write: [work] })]] })
  // What started a caller nobody places is a conversation that is live: here one holds a limit, and may be the one.
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: holds.info.id, sessionId: chat.id, grant: { ...NO_LIMITS, write: [work] } })
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  raise(h, holds, sessionId('c-ghost'), 'ap-ghost', editing(elsewhere))
  // Whatever the desk would say of it is said by now: it is said as the approval is folded.
  await client.call('session/grant', { runtime: holds.info.id, sessionId: 'c-ghost' })
  assert.equal(client.events.some((event: AgentEvent) => event.type === 'notice' && /Refused by this conversation/.test(event.message)), false, 'nothing is refused for a caller the desk cannot place')
  const audit = (await h.host.call('audit/query', {})) as AuditEntry[]
  assert.equal(audit.some((entry) => entry.kind === 'approval/autoDecided' && entry.rule === 'Access limits'), false, 'and nothing is audited as refused')
})

test('through the host: where no live conversation holds a limit, a caller the desk has no place for is judged by the row stored under its name, as any is', async (t) => {
  const holds = new HoldFake()
  const work = await realpath(tempDir('grant-unplaced-row-'))
  const elsewhere = join(await realpath(tempDir('grant-unplaced-row-elsewhere-')), 'a.ts')
  const h = await deskStoring(t, holds, { rows: [['c-ghost', body({ write: [work] })]] })
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  raise(h, holds, sessionId('c-ghost'), 'ap-ghost', editing(elsewhere))
  const said = `Refused by this conversation's limits: ${elsewhere} is outside the folders this conversation may change.`
  await until(() => client.events.some((event: AgentEvent) => event.type === 'notice' && event.sessionId === sessionId('c-ghost') && event.message === said), 5_000, 'the refusal to be said in the conversation')
  const audit = (await h.host.call('audit/query', {})) as AuditEntry[]
  assert.ok(audit.some((entry) => entry.kind === 'approval/autoDecided' && entry.sessionId === 'c-ghost' && entry.rule === 'Access limits'), 'and it is in the log')
})

test('through the host: a conversation of another runtime that is live and cannot be read to its top makes no caller nobody placed here pending', async (t) => {
  const holds = new HoldFake()
  const stateDir = tempDir('grant-approvals-other-runtime-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    // Each runtime stores a limit for a conversation nothing holds, and the first chat of the other is recorded under one nobody knows.
    db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(FAKE_RUNTIME_ID, 'row-elsewhere', body({ level: 'read' }), 'person', 0)
    db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(holds.info.id, 'row-elsewhere', body({ level: 'read' }), 'person', 0)
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(holds.info.id, 'hold-session-1', holds.info.id, 'nobody-knows')
  } finally { db.close() }
  const h = await start({}, stateDir, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-other-runtime-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  assert.equal(String(chat.id), 'hold-session-1')
  const view = (runtime: RuntimeId, id: string) => h.host.call('session/grant', { runtime, sessionId: sessionId(id) })
  assert.equal((await view(holds.info.id, 'hold-session-1')).pending, true, 'the premise: a conversation that is live cannot be read to its top')
  assert.equal((await view(holds.info.id, 'ghost-1')).pending, true, 'a caller nobody placed in its runtime may be under it')
  assert.equal((await view(FAKE_RUNTIME_ID, 'ghost-1')).pending, false, 'and none in a runtime where nothing live is limited')
})

test('through the host: a helper started by a narrowed chat is judged as that chat is held, though it is recorded under a conversation that holds more', async (t) => {
  const holds = new HoldFake()
  const work = await realpath(tempDir('grant-helper-'))
  const narrow = join(work, 'narrow')
  await mkdir(narrow)
  // What a restored list can say: the helper is recorded under a conversation this desk does not hold, which may change the whole project.
  const h = await deskStoring(t, holds, { rows: [['ghost-wide', body({ write: [work] })]], edges: [['late-helper', 'ghost-wide']] })
  const at = { runtime: holds.info.id, sessionId: (await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })).id }
  await h.host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Start a helper' }] })
  const turn = h.host.registry.get(holds.info.id, at.sessionId)?.session.turns.at(-1)
  assert.ok(turn, 'the chat has a turn to report in')
  holds.emit({ type: 'item/completed', sessionId: at.sessionId, turnId: turnId(String(turn.id)), item: { id: itemId('spawn-late'), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: 'late-helper' }] } })
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [narrow] } })
  raise(h, holds, sessionId('late-helper'), 'ap-helper', editing(join(work, 'a.ts')))
  const audit = (await h.host.call('audit/query', {})) as AuditEntry[]
  assert.ok(audit.some((entry) => entry.kind === 'approval/autoDecided' && entry.sessionId === 'late-helper' && entry.rule === 'Access limits'),
    'the folder is the project\'s, which the chat that started the helper may not change')
})


// ---------------------------------------------------------------------------------------------------- the settings the limits hold

const CONTROL: GrantControl = {
  settings: [{ option: 'sandbox', value: 'workspace' }],
  how: 'Workspace sandbox',
  includesCwd: true,
  folderOff: 'Turning this off removes this folder for this agent.',
}

/** A desk on a runtime that holds a level by its sandbox, with one chat open in a folder of its own. */
const sandboxed = async (t: TestContext, options: Parameters<typeof start>[0] = {}, holds = new HoldFake()) => {
  const h = await start(options, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-sandboxed-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  const change = (value = 'full') => h.host.call('session/options/set', { ...at, optionId: 'sandbox', value })
  return { h, holds, work, chat, at, change, handle: holds.held[0]! }
}

/** How the level of a conversation is held, as the last settings event a window was told of it says; none when nothing is claimed. */
const claimedTo = (client: Client, id: SessionId): 'held' | 'asked' | undefined =>
  client.events.filter((event): event is Extract<AgentEvent, { type: 'session/settings' }> => event.type === 'session/settings' && event.sessionId === id).at(-1)?.settings.grant?.dims.level?.hold

/** An agent whose `nth` control is not answered until `answer()`; every other is taken at once. */
const lateOn = (handle: HoldSession, nth = 1) => {
  const asked: string[] = []
  let answer: () => void = () => {}
  const late = new Promise<void>((resolve) => { answer = resolve })
  const apply = handle.setOption.bind(handle)
  handle.setOption = async (id: string, value: OptionValue): Promise<void> => {
    asked.push(`${id}=${String(value)}`)
    if (asked.length === nth) await late
    return apply(id, value)
  }
  return { asked, answer: () => answer() }
}

/** An agent whose `nth` control is taken at once and not replied to until `reply()`: the write is done and what says so comes late. */
const replyingLateOn = (handle: HoldSession, nth = 1) => {
  const asked: string[] = []
  let reply: () => void = () => {}
  const replied = new Promise<void>((resolve) => { reply = resolve })
  const apply = handle.setOption.bind(handle)
  handle.setOption = async (id: string, value: OptionValue): Promise<void> => {
    asked.push(`${id}=${String(value)}`)
    await apply(id, value)
    if (asked.length === nth) await replied
  }
  return { asked, reply: () => reply() }
}

/** A runtime that hands an open of a conversation it has no handle for a handle of its own, as an agent that has restarted does. */
class OpensAgain extends HoldFake {
  /** Told of each handle it opens again, before it is handed out. */
  opened: ((handle: HoldSession) => void) | null = null

  override async resumeSession(id: SessionId, options?: Partial<SessionOptions>): Promise<AgentSession> {
    if (!this.sessions.has(String(id))) {
      const cwd = options?.cwd ?? '/'
      const fresh = new HoldSession(this, id, { cwd, model: 'fake-1' }, { model: 'fake-1', tone: 'plain', uppercase: false }, this)
      this.opened?.(fresh)
      this.sessions.set(String(id), fresh)
      this.minted.set(String(id), cwd)
      this.held.push(fresh)
    }
    return super.resumeSession(id, options)
  }
}

test('through the host: the person is kept from changing only what the limits are proved to hold, and what was held is theirs again once the limits are cleared', async (t) => {
  const { h, holds, at, change } = await sandboxed(t)
  holds.habit = 'settlesElsewhere'
  const asked = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  assert.equal(asked.dims.level?.hold, 'asked', 'its agent did not put the sandbox where it was asked')
  assert.equal(await change(), null, 'nothing is proved held, so nothing is kept from them')
  holds.habit = 'takes'
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'held')
  await assert.rejects(change(), /limits hold this setting/)
  await h.host.call('session/grant/set', { ...at, grant: null })
  assert.equal(await change(), null, 'limits that are cleared hold nothing')
})

test('through the host: what the limits were proved to hold is kept from the person on the handle it was proved on, and not on one put in its place that nothing has proved', async (t) => {
  const { h, holds, work, chat, at, change } = await sandboxed(t)
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  await assert.rejects(change(), /limits hold this setting/)
  // The conversation is handed another handle, with no hold kept for it: what a reopen has until it has been held.
  const replacement = new HoldSession(holds, chat.id, { cwd: work, model: 'fake-1' }, { model: 'fake-1', tone: 'plain', uppercase: false }, holds)
  h.host.registry.upsert(h.host.registry.get(holds.info.id, chat.id)!.session, replacement)
  assert.equal(await change(), null, 'what one handle was proved to hold is not claimed of the one that replaces it')
  assert.equal(replacement.sandbox, 'full', 'and it is where the person put it')
})

test('through the host: a hold that read back as held while an earlier control on the handle is not over is only asked, and keeps the person from nothing', { timeout: 15_000 }, async (t) => {
  const { h, at, change, handle } = await sandboxed(t, { holdWaitMs: 50 })
  const agent = lateOn(handle)
  try {
    assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'asked', 'the agent did not answer in time')
    // The second set reads the handle back as it set it. The first control is not over, and may still change the handle, so what it
    // read is not known to stay where it is: it is only asked, and so it keeps nothing from the person.
    const second = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit' } })
    assert.deepEqual(second.dims, { level: { hold: 'asked', how: null, why: UNSETTLED } })
    assert.equal(await change(), null)
  } finally { agent.answer() }
})

test('through the host: the setting a held list of folders is kept by is held by the limits too', async (t) => {
  const holds = new HoldFake()
  ;(holds as { info: RuntimeInfo }).info = { ...holds.info, grantControls: { write: CONTROL } }
  const { h, work, at, change, handle } = await sandboxed(t, {}, holds)
  Object.assign(handle, { writeRoots: async () => ({ roots: [work], temporary: true, helpers: 'none', why: null }) })
  const view = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  assert.equal(view.dims.write?.hold, 'held')
  assert.equal(view.dims.level, undefined, 'no level is asked, so the sandbox is held for the folders alone')
  await assert.rejects(change(), /limits hold this setting/)
})

test('through the host: Allow is refused for a conversation whose limits cannot be read to the top, as for one that is narrowed; a conversation held to nothing turns it on', async (t) => {
  const holds = new HoldFake()
  holds.hostApprovalsOffered = true
  const h = await deskStoring(t, holds, { rows: [['elsewhere', body({ level: 'read' })]], edges: [['hold-session-1', 'nobody-knows']] })
  const work = await realpath(tempDir('grant-allow-pending-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const free = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  assert.equal((await h.host.call('session/grant', { runtime: holds.info.id, sessionId: chat.id })).pending, true, 'its chain is cut short')
  const allow = (id: SessionId) => h.host.call('session/options/set', { runtime: holds.info.id, sessionId: id, optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' })
  await assert.rejects(allow(chat.id), /put every request to you/)
  assert.equal(await allow(free.id), null, 'one that nothing limits may')
})

test('through the host: limits stored for a conversation that narrow nothing limit nothing, so Allow may be turned on there', async (t) => {
  const holds = new HoldFake()
  holds.hostApprovalsOffered = true
  // What an older desk, or a hand, can leave in the index: a row that says no more than no row does.
  const h = await deskStoring(t, holds, { rows: [['hold-session-1', body({})]] })
  const work = await realpath(tempDir('grant-allow-unnarrowed-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  assert.equal(String(chat.id), 'hold-session-1')
  const view = await h.host.call('session/grant', { runtime: holds.info.id, sessionId: chat.id })
  assert.equal(view.pending, false)
  assert.equal(view.grant !== null && view.grant.level, 'any', 'a row is stored, and it narrows nothing')
  assert.equal(await h.host.call('session/options/set', { runtime: holds.info.id, sessionId: chat.id, optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' }), null)
})

test('through the host: a Seat that is held to its own limits is given the Seat\'s refusal of Allow, and not the refusal for limits a person stored', async (t) => {
  const { host, repo, stateDir } = await evidenceDesk(t)
  await writeAgent(stateDir)
  const root = await realpath(repo.dir)
  const seat = await host.call('agent/seat', { id: 'scout', cwd: root, project: root })
  assert.equal((await host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: seat.id })).source, 'seat')
  await assert.rejects(
    host.call('session/options/set', { runtime: FAKE_RUNTIME_ID, sessionId: seat.id, optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' }),
    (error: Error) => error.message === HOST_APPROVALS_CEILING_REFUSAL,
  )
})

test('through the host: a change of another permission that leaves the limits not held is found out: the claim is withdrawn, and every window is told', async (t) => {
  const holds = new HoldFake()
  holds.hostApprovalsOffered = true
  const { h, at } = await sandboxed(t, {}, holds)
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'held')
  holds.habit = 'settlesElsewhere' // From now on its agent puts the sandbox elsewhere when it is set.
  // A setting that is no permission leaves the limits as they were proved.
  await h.host.call('session/options/set', { ...at, optionId: 'model', value: 'fake-2' })
  await settle()
  assert.equal((await h.host.call('session/grant', at)).dims.level?.hold, 'held', 'nothing was asked of the sandbox again')
  await h.host.call('session/options/set', { ...at, optionId: HOST_APPROVALS_OPTION_ID, value: 'ask' })
  await eventually(async () => (await h.host.call('session/grant', at)).dims.level?.hold === 'asked', 'the limits to be found no longer held')
  await until(() => claimedTo(client, at.sessionId) === 'asked', 5_000, 'the window to be told')
})

test('through the host: what a handle that is gone was told late does not undo what the conversation is held to on the handle it has now', { timeout: 15_000 }, async (t) => {
  const holds = new OpensAgain()
  const work = await realpath(tempDir('grant-stale-handle-'))
  const h = await deskStoring(t, holds, { rows: [['c-open', body({ level: 'read' })]] }, { holdWaitMs: 50 })
  const at = { runtime: holds.info.id, sessionId: sessionId('c-open') }
  const resume = () => h.host.call('session/resume', { ...at, options: { cwd: work } })
  const change = () => h.host.call('session/options/set', { ...at, optionId: 'sandbox', value: 'full' })
  await resume()
  const old = holds.held.at(-1)!
  const agent = replyingLateOn(old)
  try {
    // A set whose agent takes the control and does not reply in time: the hold is given up on, and its reply is still to come.
    assert.equal((await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })).dims.level?.hold, 'asked')
    // The conversation is opened again, on a handle of its own, and the limits it stores are held on that one.
    await h.host.call('session/close', at)
    holds.sessions.delete('c-open')
    await resume()
    assert.notEqual(holds.held.at(-1), old, 'a handle of its own')
    await assert.rejects(change(), /limits hold this setting/)
    // The old handle's agent replies at last. What that says of the old handle is not for this one.
    agent.reply()
    await settle()
    await assert.rejects(change(), /limits hold this setting/, 'still held on the handle it has now')
  } finally { agent.reply() }
})

test('through the host: what a handle that has been replaced is read back to hold, when its agent answers at last, is not claimed of the handle that replaced it', { timeout: 15_000 }, async (t) => {
  const { h, holds, work, chat, at, change, handle } = await sandboxed(t)
  const agent = lateOn(handle)
  const limits = { ...NO_LIMITS, level: 'read' as const }
  try {
    // A set on the handle the conversation has, whose agent has not yet answered the control it was asked for.
    const first = h.host.call('session/grant/set', { ...at, grant: limits })
    await until(() => agent.asked.length === 1, 5_000, 'the agent to be asked for the sandbox')
    // The conversation is handed another handle, whose agent does not put the sandbox where it is asked: its limits are only asked.
    const replacement = new HoldSession(holds, chat.id, { cwd: work, model: 'fake-1' }, { model: 'fake-1', tone: 'plain', uppercase: false }, holds)
    h.host.registry.upsert(h.host.registry.get(holds.info.id, chat.id)!.session, replacement)
    holds.habit = 'settlesElsewhere'
    assert.equal((await h.host.call('session/grant/set', { ...at, grant: limits })).dims.level?.hold, 'asked')
    // The first handle's agent answers at last, and read back, it holds. That is of the first handle.
    holds.habit = 'takes'
    agent.answer()
    await first
    assert.equal(await change(), null, 'nothing proved of the handle that is gone is kept from the person on the one that replaced it')
  } finally { agent.answer() }
})


// ---------------------------------------------------------------------------------------------------- Allow is asked again, wherever limits are put on

/** A runtime whose agent has no permission control of its own, so that the host offers its Approvals control. */
const approving = (): FakeRuntime => {
  const runtime = new FakeRuntime()
  runtime.hostApprovalsOffered = true
  return runtime
}
const approvalsOn = (live: { options(): readonly ConfigOption[] } | undefined): unknown =>
  live?.options().find((option) => option.id === HOST_APPROVALS_OPTION_ID)?.currentValue
const approvalsOf = (session: Session): unknown =>
  session.options?.find((option) => option.id === HOST_APPROVALS_OPTION_ID)?.currentValue
/** What the desk has written down of one conversation's Approvals choice, or undefined where it has written none. */
const savedApprovals = async (stateDir: string, id: SessionId): Promise<string | undefined> => {
  const saved = JSON.parse(await readFile(join(stateDir, 'session-picks.json'), 'utf8').catch(() => '{"entries":[]}')) as { entries: { sessionId: string; picks: Record<string, string> }[] }
  return saved.entries.find((entry) => entry.sessionId === String(id))?.picks[HOST_APPROVALS_OPTION_ID]
}
/** The Approvals choice the last `session/options` event told the windows of a conversation. */
const toldApprovals = (client: Client, id: SessionId): unknown =>
  client.events.filter((event): event is Extract<AgentEvent, { type: 'session/options' }> => event.type === 'session/options' && event.sessionId === id)
    .at(-1)?.options.find((option) => option.id === HOST_APPROVALS_OPTION_ID)?.currentValue
const turnAllowOn = (h: Harness, at: { readonly runtime: RuntimeId; readonly sessionId: SessionId }) =>
  h.host.call('session/options/set', { ...at, optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' })

test('through the host: narrowing a conversation that is on Allow turns it back to asking, and asking is what it is remembered as', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-allow-reset-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const live = h.runtime.sessions.get(String(chat.id)) as FakeSession
  await turnAllowOn(h, at)
  assert.equal(approvalsOn(live), 'allow', 'a conversation held to nothing may')
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  assert.equal(approvalsOn(live), 'ask', 'once it is limited, every request is the person\'s')
  await eventually(async () => (await savedApprovals(h.stateDir, chat.id)) === 'ask', 'the choice to be remembered as asking')
})

test('through the host: a conversation that comes back with limits stored and Allow remembered is asking again before anything is said of it', async (t) => {
  const stateDir = tempDir('grant-allow-restart-')
  const work = await realpath(tempDir('grant-allow-restart-work-'))
  const first = await start({}, stateDir, approving())
  const chat = await first.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await turnAllowOn(first, { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  await halt(first)
  // The limits are stored while the desk is down, as a restored list leaves them.
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try { db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(FAKE_RUNTIME_ID, String(chat.id), body({ write: [work] }), 'person', 0) } finally { db.close() }
  const second = await start({}, stateDir, approving())
  t.after(() => stop(second))
  const resumed = await second.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  assert.equal(approvalsOn(second.runtime.sessions.get(String(chat.id))), 'ask', 'the agent is asking')
  assert.equal(approvalsOf(resumed), 'ask', 'and so is what the window is handed')
})

test('through the host: a fork of a conversation on Allow does not inherit it, whether or not the source is limited', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-allow-fork-'))
  const free = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await turnAllowOn(h, { runtime: FAKE_RUNTIME_ID, sessionId: free.id })
  const copy = await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: free.id, options: { cwd: work } })
  assert.equal(approvalsOn(h.runtime.sessions.get(String(copy.id))), 'ask', 'a choice made in one conversation was made there')
  // A caller that hands a fork the choice it wants is held to the limits it carries, as the source is.
  const limited = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, grant: { ...NO_LIMITS, write: [work] } })
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  const pushed = await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, options: { cwd: work, options: { [HOST_APPROVALS_OPTION_ID]: 'allow' } } })
  assert.equal(approvalsOn(h.runtime.sessions.get(String(pushed.id))), 'ask', 'it carries the limits, so it asks')
  await until(() => toldApprovals(client, pushed.id) === 'ask', 5_000, 'the windows to be told that the fork asks')
  await eventually(async () => (await savedApprovals(h.stateDir, pushed.id)) === 'ask', 'the fork to be remembered as asking')
})

test('through the host: a restored backup does not bring Allow back, and limits it restores over a conversation on Allow put it back to asking', async (t) => {
  const from = await start({}, undefined, approving())
  t.after(() => stop(from))
  const work = await realpath(tempDir('grant-allow-backup-'))
  const chat = await from.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  await turnAllowOn(from, at)
  const plain = await from.host.call('backup/export', {})
  assert.doesNotMatch(JSON.stringify(plain), /harnessdesk\.approvals/, 'what a conversation was turned to is not in the backup')
  await from.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  const limited = await from.host.call('backup/export', {})
  assert.doesNotMatch(JSON.stringify(limited), /harnessdesk\.approvals/)

  // A desk that has never seen the conversation opens it on asking.
  const fresh = await start({}, undefined, approving())
  t.after(() => stop(fresh))
  await fresh.host.call('backup/import', { backup: plain })
  await fresh.host.call('session/resume', at)
  assert.equal(approvalsOn(fresh.runtime.sessions.get(String(chat.id))), 'ask')

  // A desk that holds a conversation of that name on Allow is told its limits, and the conversation asks from then on.
  const over = await start({}, undefined, approving())
  t.after(() => stop(over))
  const mine = await over.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  assert.equal(String(mine.id), String(chat.id), 'the same name, on a desk of its own')
  await turnAllowOn(over, { runtime: FAKE_RUNTIME_ID, sessionId: mine.id })
  await over.host.call('backup/import', { backup: limited })
  await eventually(async () => approvalsOn(over.runtime.sessions.get(String(mine.id))) === 'ask', 'the restored limits to put it back to asking')
})


// ---------------------------------------------------------------------------------------------------- a path is read as it lands

test('a path that climbs out of a folder the conversation may change is outside it, however it is spelled', () => {
  const outside = (path: string) => ({ kind: 'decline', reason: `${path} is outside the folders this conversation may change.` })
  assert.deepEqual(judgeApproval(change('/w/../x/a.ts'), inW, '/w'), outside('/w/../x/a.ts'), 'named whole, as a change')
  assert.deepEqual(judgeApproval(permission('/w/sub/../../x/a.ts'), inW, '/w'), outside('/w/sub/../../x/a.ts'), 'named whole, as a fact of a permission')
  assert.deepEqual(judgeApproval(change('../x/a.ts'), inW, '/w'), outside('../x/a.ts'), 'named relative to the folder of the conversation')
  // A climb that stays inside is the person's to allow, as the same file named plainly is.
  assert.deepEqual(judgeApproval(change('/w/sub/../a.ts'), inW, '/w'), { kind: 'person' })
  assert.deepEqual(judgeApproval(change('/w/./a.ts'), inW, '/w'), { kind: 'person' })
})

test('a path is judged by where its file lands, a link followed, and not by how the agent spelled it (final review M3)', async () => {
  const base = await realpath(tempDir('grant-approvals-links-'))
  const [root, elsewhere, deep] = [join(base, 'root'), join(base, 'elsewhere'), join(base, 'deep', 'dir')]
  for (const dir of [join(root, 'src'), elsewhere, deep, join(base, 'deep', 'x')]) await mkdir(dir, { recursive: true })
  await symlink(elsewhere, join(root, 'out'))
  await symlink(deep, join(root, 'climb'))
  await symlink(join(base, 'nowhere'), join(root, 'dangling'))
  await symlink(root, join(base, 'alias'))
  const limited = granted({ ...NO_LIMITS, write: [root] })
  const outside = (path: string) => ({ kind: 'decline', reason: `${path} is outside the folders this conversation may change.` })
  const person = { kind: 'person' }

  // A link inside the folder that leads out of it: the file is made where the link points.
  assert.deepEqual(judgeApproval(change(join(root, 'out', 'a.ts')), limited, root), outside(join(root, 'out', 'a.ts')), 'a link that leads out, as a change')
  assert.deepEqual(judgeApproval(permission(join(root, 'out', 'new', 'a.ts')), limited, root), outside(join(root, 'out', 'new', 'a.ts')), 'and a file not made yet below it, as a permission')
  assert.deepEqual(judgeApproval(change('out/a.ts'), limited, root), outside('out/a.ts'), 'and named relative to the folder of the conversation')
  // A spelling that goes through a link to the folder is inside it.
  assert.deepEqual(judgeApproval(change(join(base, 'alias', 'src', 'a.ts')), limited, root), person, 'a link to the folder')
  assert.deepEqual(judgeApproval(change(join(base, 'alias', 'src', 'new', 'a.ts')), limited, root), person, 'and a file not made yet below it')
  assert.deepEqual(judgeApproval(change(join(root, 'src', 'a.ts')), limited, join(base, 'alias')), person, 'a conversation opened through a link, with a file named plainly')
  assert.deepEqual(judgeApproval(change('src/a.ts'), limited, join(base, 'alias')), person, 'and one named relative to it')
  // The file system follows a link before it goes up a `..`, and a string goes up first: a path is inside only if it is inside both ways.
  const climb = `${root}/climb/../x/a.ts`
  assert.deepEqual(judgeApproval(change(climb), limited, root), outside(climb), 'where a `..` after a link leads')
  assert.deepEqual(judgeApproval(change(`${root}/src/../src/a.ts`), limited, root), person, 'and a climb that stays inside either way is the person\'s')
  // A link that leads nowhere is not a place, and a file made through it lands wherever it comes to point.
  assert.deepEqual(judgeApproval(change(join(root, 'dangling', 'a.ts')), limited, root), outside(join(root, 'dangling', 'a.ts')), 'a link that leads nowhere')
  // A folder is a place too: a list that names it through a link holds the file that is there.
  assert.deepEqual(judgeApproval(change(join(root, 'src', 'a.ts')), granted({ ...NO_LIMITS, write: [join(base, 'alias')] }), root), person, 'a folder named through a link')
  assert.deepEqual(judgeApproval(change(join(elsewhere, 'a.ts')), granted({ ...NO_LIMITS, write: [join(base, 'alias')] }), root), outside(join(elsewhere, 'a.ts')), 'and still only that folder')
  // Limits that name no folder have none for a file to be outside of, and what a link leads to is of no account.
  const noList = granted({ ...NO_LIMITS, level: 'publish' })
  assert.deepEqual(judgeApproval(change(join(root, 'dangling', 'a.ts')), noList, root), person, 'a link that leads nowhere, with no list of folders')
  assert.deepEqual(judgeApproval(change(join(root, 'out', 'a.ts')), noList, root), person, 'a link that leads out, with no list of folders')
  assert.deepEqual(judgeApproval(change('a.ts'), noList, null), outside('a.ts'), 'but a name that cannot be placed at all is still refused')
  // A folder the conversation is said to be in that is not a full path places nothing: read against the host's own working folder it
  // would name a folder nobody chose, which may be one the list holds.
  const hostFolder = granted({ ...NO_LIMITS, write: [await realpath(process.cwd())] })
  assert.deepEqual(judgeApproval(change('a.ts'), hostFolder, 'relative/folder'), outside('a.ts'), 'a conversation folder that is not a full path')
  // The plain case, and where nothing exists on the disk, are as they were.
  assert.deepEqual(judgeApproval(change(join(root, 'src', 'a.ts')), limited, root), person)
  assert.deepEqual(judgeApproval(change('/w/a.ts'), inW, '/w'), person, 'a folder the disk has not got')
})


// ---------------------------------------------------------------------------------------------------- a conversation is handed back as it is held

/** An agent that tells of a change to the sandbox it is put in, as one that reports each change of its controls does. */
class ReportingSession extends HoldSession {
  constructor(private readonly home: ReportingFake, id: SessionId, settings: SessionSettings, values: Record<string, OptionValue>) {
    super(home, id, settings, values, home)
  }

  override async setOption(id: string, value: OptionValue): Promise<void> {
    if (id === HOST_APPROVALS_OPTION_ID && value === 'ask') {
      this.home.turnedBack += 1
      await this.home.gateAsk
      if (this.home.refusesAsk) throw new Error('the agent would not go back to asking')
    }
    await super.setOption(id, value)
    if (id === 'sandbox') this.home.emit({ type: 'session/options', sessionId: this.id, options: this.options() })
  }
}

/**
 * A runtime whose conversations report the sandbox they are put in, are opened on the Approvals choice they are handed, and, when it
 * is asked to, come back from a restart on Allow, and will not go back to asking, or not before a gate is opened.
 */
class ReportingFake extends HoldFake {
  /** Whether a conversation this runtime has no handle for is opened on Allow, as an agent that keeps no memory of the choice is. */
  opensOnAllow = false
  /** Whether a handle refuses to be put back to asking. */
  refusesAsk = false
  /** When set, a handle is not put back to asking until it is answered. */
  gateAsk: Promise<void> | null = null
  /** How many times a handle was asked to go back to asking. */
  turnedBack = 0
  #made = 0

  override async createSession(options: SessionOptions): Promise<AgentSession> {
    this.#made += 1
    const id = sessionId(`report-session-${this.#made}`)
    const model = options.model ?? 'fake-1'
    const values: Record<string, OptionValue> = { model, tone: 'plain', uppercase: false }
    const approvals = options.options?.[HOST_APPROVALS_OPTION_ID]
    if (approvals !== undefined) values[HOST_APPROVALS_OPTION_ID] = approvals
    const session = new ReportingSession(this, id, { cwd: options.cwd, model }, values)
    this.sessions.set(String(id), session)
    this.minted.set(String(id), options.cwd)
    this.held.push(session)
    this.emit({ type: 'session/started', session: session.snapshot() })
    return session
  }

  override async resumeSession(id: SessionId, options?: Partial<SessionOptions>): Promise<AgentSession> {
    if (!this.sessions.has(String(id))) {
      const cwd = options?.cwd ?? '/'
      const values: Record<string, OptionValue> = { model: 'fake-1', tone: 'plain', uppercase: false, ...(this.opensOnAllow ? { [HOST_APPROVALS_OPTION_ID]: 'allow' } : {}) }
      const fresh = new ReportingSession(this, id, { cwd, model: 'fake-1' }, values)
      this.sessions.set(String(id), fresh)
      this.minted.set(String(id), cwd)
      this.held.push(fresh)
    }
    return super.resumeSession(id, options)
  }
}

const reporting = (): ReportingFake => {
  const holds = new ReportingFake()
  holds.hostApprovalsOffered = true
  return holds
}
const optionOf = (session: Session, id: string): unknown => session.options?.find((option) => option.id === id)?.currentValue
const withoutCoordination = (holds: FakeRuntime): void => {
  for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(holds, verb, { value: undefined, configurable: true })
}

test('through the host: a fork is handed back as it is held, in the sandbox the limits put it in and asking, though its agent opened it on Allow', async (t) => {
  const holds = reporting()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-fork-response-'))
  const source = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: holds.info.id, sessionId: source.id, grant: { ...NO_LIMITS, level: 'read' } })
  const fork = await h.host.call('session/fork', { runtime: holds.info.id, sessionId: source.id, options: { cwd: work, options: { [HOST_APPROVALS_OPTION_ID]: 'allow' } } })
  const live = holds.sessions.get(String(fork.id)) as HoldSession
  assert.equal(live.sandbox, 'read-only', 'the premise: it is held')
  assert.equal(approvalsOn(live), 'ask', 'and it asks')
  assert.equal(optionOf(fork, 'sandbox'), 'read-only', 'what it is handed back as says the sandbox it is in')
  assert.equal(approvalsOf(fork), 'ask', 'and that it asks')
})

for (const flavor of ['coordinates', 'does not coordinate'] as const) {
  test(`through the host: a conversation opened again on Allow, with limits stored, is handed back as it is held, for an agent that ${flavor} its reopenings`, async (t) => {
    const holds = reporting()
    holds.opensOnAllow = true
    if (flavor === 'does not coordinate') withoutCoordination(holds)
    const work = await realpath(tempDir('grant-resume-response-'))
    const h = await deskStoring(t, holds, { rows: [['c-open', body({ level: 'read' })]] })
    const opened = await h.host.call('session/resume', { runtime: holds.info.id, sessionId: sessionId('c-open'), options: { cwd: work } })
    const live = holds.sessions.get('c-open') as HoldSession
    assert.equal(live.sandbox, 'read-only', 'the premise: it is held')
    assert.equal(approvalsOn(live), 'ask', 'and it asks')
    assert.equal(optionOf(opened, 'sandbox'), 'read-only', 'what it is handed back as says the sandbox it is in')
    assert.equal(approvalsOf(opened), 'ask', 'and that it asks')
  })
}


// ---------------------------------------------------------------------------------------------------- limits are never stored on a conversation that answers for itself

test('through the host: limits that could not turn a conversation on Allow back to asking are not stored, and nothing is held that was not stored', async (t) => {
  const holds = new HoldFake()
  holds.hostApprovalsOffered = true
  const { h, work, at, change, handle } = await sandboxed(t, {}, holds)
  await turnAllowOn(h, at)
  const turnBack = handle.setOption.bind(handle)
  t.mock.method(handle, 'setOption', async (id: string, value: OptionValue) => {
    if (id === HOST_APPROVALS_OPTION_ID && value === 'ask') throw new Error('the agent would not go back to asking')
    return turnBack(id, value)
  })
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } }), /would not go back to asking/)
  assert.equal(approvalsOn(handle), 'allow', 'it is on Allow still')
  assert.deepEqual(await h.host.call('session/grant', at), { grant: null, source: 'none', editable: true, folders: [work], pending: false, dims: {} }, 'and it is held to nothing: no row says otherwise')
  assert.equal(handle.sandbox, 'full', 'the sandbox is where it was')
  assert.equal(await change(), null, 'nothing is held of a conversation that is held to nothing')
  assert.equal(((await h.host.call('audit/query', {})) as AuditEntry[]).some((entry) => entry.kind === 'grant/set'), false, 'and no grant is said to have been set')
})

test('through the host: limits are not stored for a conversation that became a Seat while its agent was being turned back to asking', async (t) => {
  const holds = new HoldFake()
  holds.hostApprovalsOffered = true
  const { h, at, handle } = await sandboxed(t, {}, holds)
  await turnAllowOn(h, at)
  let reached = false
  let release = () => {}
  const answer = new Promise<void>((resolve) => { release = resolve })
  const turnBack = handle.setOption.bind(handle)
  t.mock.method(handle, 'setOption', async (id: string, value: OptionValue) => {
    if (id === HOST_APPROVALS_OPTION_ID && value === 'ask') { reached = true; await answer }
    return turnBack(id, value)
  })
  const setting = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  setting.catch(() => {})
  await until(() => reached, 5_000, 'the host to be turning the conversation back to asking')
  // By the time its agent answers, the conversation is a Seat, which takes no grant: a Seat keeps the limits it was opened with.
  h.host.registry.seatAs(holds.info.id, at.sessionId, { agent: 'writer', name: 'Writer', briefDigest: 'digest', standing: { kind: 'permission', permission: 'publish' }, seatLabel: 'Hold Fake', passedOver: [], ceiling: { level: 'publish', hold: 'asked' }, ceilingNote: null })
  release()
  await assert.rejects(setting, /A seat keeps the limits it was opened with/)
  assert.equal(((await h.host.call('audit/query', {})) as AuditEntry[]).some((entry) => entry.kind === 'grant/set'), false, 'nothing is recorded as set')
  // A grant stored for it would be met with what it was opened with: it reads as `publish` only if nothing was stored.
  assert.deepEqual((await h.host.call('session/grant', at)).grant, grantOfCeiling('publish'), 'and nothing is stored: the Seat reads as it was opened')
})

test('through the host: limits stored for a conversation whose agent would not go back to asking are kept where they were, and its Allow is not what a person has left', async (t) => {
  const holds = new HoldFake()
  holds.hostApprovalsOffered = true
  const { h, at, handle } = await sandboxed(t, {}, holds)
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  const kept = await h.host.call('session/grant', at)
  assert.equal(kept.dims.level?.hold, 'held')
  // The person widens the limits to something else while the agent is on Allow behind the host's back, and the reset is refused.
  const turnBack = handle.setOption.bind(handle)
  t.mock.method(handle, 'setOption', async (id: string, value: OptionValue) => {
    if (id === HOST_APPROVALS_OPTION_ID && value === 'ask') throw new Error('the agent would not go back to asking')
    return turnBack(id, value)
  })
  await turnBack(HOST_APPROVALS_OPTION_ID, 'allow')
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit' } }), /would not go back to asking/)
  const after = await h.host.call('session/grant', at)
  assert.deepEqual(after.grant, kept.grant, 'what was stored stays what was stored')
})

for (const flavor of ['coordinates', 'does not coordinate'] as const) {
  test(`through the host: a conversation with limits stored whose agent comes back on Allow and will not go back to asking is closed and refused, not left running, for an agent that ${flavor} its reopenings`, async (t) => {
    const holds = reporting()
    holds.opensOnAllow = true
    if (flavor === 'does not coordinate') withoutCoordination(holds)
    const work = await realpath(tempDir('grant-reopen-refused-'))
    const h = await deskStoring(t, holds, { rows: [['c-open', body({ level: 'read' })]] })
    const client = await Client.connect(h.server)
    t.after(() => client.close())
    const at = { runtime: holds.info.id, sessionId: sessionId('c-open') }
    holds.refusesAsk = true
    await assert.rejects(h.host.call('session/resume', { ...at, options: { cwd: work } }), /would not go back to asking/)
    assert.deepEqual(noticesOf(client, at.sessionId), [], 'what opened it fails with the reason, which is not said again in the conversation (final review M9)')
    const stuck = holds.sessions.get('c-open') as HoldSession
    assert.equal(approvalsOn(stuck), 'allow', 'the premise: it is on Allow still')
    assert.equal(h.host.registry.get(holds.info.id, at.sessionId)?.live ?? null, null, 'it is not left running')
    // Nor can a message reach it: whatever opens it again meets the same refusal. (While the open that closed it is still being
    // retired, an attempt is turned away with that, which is the same turning away.)
    const send = t.mock.method(stuck, 'send')
    const said = (): Promise<string> => h.host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Go on' }] }).then(() => 'sent', (error: unknown) => String(error))
    await eventually(async () => /would not go back to asking/.test(await said()), 'a message to be refused with the reason')
    assert.equal(send.mock.callCount(), 0, 'nothing was said to an agent that answers its own requests')
    // Once the agent will do as it is asked, the conversation opens, and asks.
    holds.refusesAsk = false
    holds.sessions.delete('c-open')
    let reopened: Session | null = null
    await eventually(async () => {
      try { reopened = await h.host.call('session/resume', { ...at, options: { cwd: work } }); return true } catch (error) {
        if (error instanceof Error && error.name === 'OpenUnavailableError') return false
        throw error
      }
    }, 'the conversation to open again')
    assert.equal(approvalsOf(reopened!), 'ask')
    assert.equal(approvalsOn(holds.sessions.get('c-open') as HoldSession), 'ask')
  })
}

test('through the host: a fork of a limited conversation whose agent opens it on Allow and will not go back to asking is not handed back running', async (t) => {
  const holds = reporting()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  const work = await realpath(tempDir('grant-fork-refused-'))
  const source = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: holds.info.id, sessionId: source.id, grant: { ...NO_LIMITS, level: 'read' } })
  holds.refusesAsk = true
  await assert.rejects(
    h.host.call('session/fork', { runtime: holds.info.id, sessionId: source.id, options: { cwd: work, options: { [HOST_APPROVALS_OPTION_ID]: 'allow' } } }),
    /would not go back to asking/,
  )
  const fork = holds.held.find((one) => String(one.id) !== String(source.id)) as HoldSession
  await settle()
  assert.deepEqual(noticesOf(client, fork.id), [], 'the fork request fails with the reason, which is not said again in a conversation that was never handed back (final review M9)')
  assert.equal(approvalsOn(fork), 'allow', 'the premise: the fork is on Allow still')
  assert.equal(h.host.registry.get(holds.info.id, fork.id)?.live ?? null, null, 'and it is not left running')
})

test('through the host: a restore that stores limits over a conversation on Allow whose agent will not go back to asking closes it, and tells the person in the conversation: nothing waits on a restore to fail with the reason (final review M9)', async (t) => {
  const holds = reporting()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  const work = await realpath(tempDir('grant-restore-unasked-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  await turnAllowOn(h, at)
  holds.refusesAsk = true
  const handle = holds.held[0] as HoldSession
  assert.equal(approvalsOn(handle), 'allow', 'the premise: it is on Allow')
  const limits = [{ runtime: String(holds.info.id), id: String(chat.id), grant: { grant: { ...NO_LIMITS, write: [work] }, source: 'person' } }]
  await h.host.call('backup/import', { backup: { ...(await h.host.call('backup/export', {})), limits } as never })
  await eventually(async () => noticesOf(client, chat.id).length > 0, 'the person to be told in the conversation')
  await settle()
  assert.deepEqual(noticesOf(client, chat.id), [{ class: 'conversation', level: 'warning', message: unaskedSentence('ask', false) }], 'told once, in the words for a conversation')
  assert.equal(h.host.registry.get(holds.info.id, chat.id)?.live ?? null, null, 'and it is not left running, answering for itself')
})

test('through the host: limits held again after a person changed a permission, on a conversation whose agent came back on Allow and will not go back to asking, close it and tell the person in the conversation: nothing waits on a rehold to fail with the reason (final review M9)', async (t) => {
  const holds = reporting()
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  const work = await realpath(tempDir('grant-rehold-unasked-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  const handle = holds.held[0] as HoldSession
  // The agent comes back on Allow by itself, and will not go back to asking.
  await handle.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  holds.refusesAsk = true
  assert.equal(approvalsOn(handle), 'allow', 'the premise: it is on Allow')
  // The person changes a permission the limits do not hold: the limits are held again on the handle, as an open holds them.
  await h.host.call('session/options/set', { ...at, optionId: 'sandbox', value: 'workspace' })
  await eventually(async () => noticesOf(client, chat.id).length > 0, 'the person to be told in the conversation')
  await settle()
  assert.deepEqual(noticesOf(client, chat.id), [{ class: 'conversation', level: 'warning', message: unaskedSentence('ask', false) }], 'told once, in the words for a conversation')
  assert.equal(h.host.registry.get(holds.info.id, chat.id)?.live ?? null, null, 'and it is not left running, answering for itself')
})

for (const flavor of ['coordinates', 'does not coordinate'] as const) {
  test(`through the host: a message sent while a conversation with limits stored is being opened again on a remembered Allow waits until it asks, for an agent that ${flavor} its reopenings`, { timeout: 15_000 }, async (t) => {
    const holds = reporting()
    if (flavor === 'does not coordinate') withoutCoordination(holds)
    const h = await start({}, undefined, holds)
    t.after(() => stop(h))
    const work = await realpath(tempDir('grant-reopen-race-'))
    const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
    const at = { runtime: holds.info.id, sessionId: chat.id }
    await turnAllowOn(h, at)
    // The conversation is closed on Allow, and limits are stored for it while it is: a reopen puts Allow back before it holds them.
    await h.host.call('session/close', at)
    await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
    const live = holds.sessions.get(String(chat.id)) as HoldSession
    const seen: unknown[] = []
    const send = live.send.bind(live)
    t.mock.method(live, 'send', async (input: Parameters<typeof live.send>[0], opts?: Parameters<typeof live.send>[1]) => { seen.push(approvalsOn(live)); return send(input, opts) })
    let open: () => void = () => {}
    holds.gateAsk = new Promise<void>((resolve) => { open = resolve })
    const typed = (text: string) => [{ type: 'text' as const, text }]
    try {
      const first = h.host.call('turn/send', { ...at, input: typed('One') })
      await until(() => holds.turnedBack === 1, 5_000, 'the reopen to ask its agent to go back to asking')
      const second = h.host.call('turn/send', { ...at, input: typed('Two') })
      await settle()
      await settle()
      assert.deepEqual(seen, [], 'nothing is sent while the agent is on Allow')
      open()
      await Promise.allSettled([first, second])
      assert.ok(seen.length >= 1, 'the message was sent in the end')
      assert.deepEqual([...new Set(seen)], ['ask'], 'and every one that was sent found it asking')
    } finally { open() }
  })
}

for (const flavor of ['coordinates', 'does not coordinate'] as const) {
  test(`through the host: a message sent while a conversation with limits stored is being resumed on a remembered Allow waits until it asks, for an agent that ${flavor} its reopenings`, { timeout: 15_000 }, async (t) => {
    const holds = reporting()
    holds.opensOnAllow = true
    if (flavor === 'does not coordinate') withoutCoordination(holds)
    const work = await realpath(tempDir('grant-resume-race-'))
    const h = await deskStoring(t, holds, { rows: [['c-open', body({ level: 'read' })]] })
    const at = { runtime: holds.info.id, sessionId: sessionId('c-open') }
    let open: () => void = () => {}
    holds.gateAsk = new Promise<void>((resolve) => { open = resolve })
    const seen: unknown[] = []
    try {
      const resumed = h.host.call('session/resume', { ...at, options: { cwd: work } })
      await until(() => holds.turnedBack === 1, 5_000, 'the resume to ask its agent to go back to asking')
      // The handle is the agent's, opened on Allow, and the person's message arrives while the resume has not yet held what it stores.
      const live = holds.sessions.get('c-open') as HoldSession
      const send = live.send.bind(live)
      t.mock.method(live, 'send', async (input: Parameters<typeof live.send>[0], opts?: Parameters<typeof live.send>[1]) => { seen.push(approvalsOn(live)); return send(input, opts) })
      const sent = h.host.call('turn/send', { ...at, input: [{ type: 'text', text: 'One' }] })
      await settle()
      await settle()
      assert.deepEqual(seen, [], 'nothing is sent while the agent is on Allow')
      open()
      await Promise.allSettled([resumed, sent])
      assert.ok(seen.length >= 1, 'the message was sent in the end')
      assert.deepEqual([...new Set(seen)], ['ask'], 'and every one that was sent found it asking')
    } finally { open() }
  })
}


// ---------------------------------------------------------------------------------------------------- a goal's saved yes is not a way round the limits

/**
 * A desk with the Lead on and one Seat of a goal the Lead owns, made as the Lead's own tests make one. The person has answered the
 * Seat's first request, choosing "yes for this goal", so the desk holds a rule that answers a request of the same kind from that goal's
 * Seat. `stored` is what the desk's index holds of limits as it starts, as a desk that was started before leaves it.
 */
const leadSeat = async (t: TestContext, stored: { readonly rows?: ReadonlyArray<readonly [id: string, body: string]>; readonly edges?: ReadonlyArray<readonly [child: string, parent: string]> } = {}) => {
  const repo = await makeRepo()
  const stateDir = tempDir('grant-approvals-lead-')
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    for (const [child, parent] of stored.edges ?? []) db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(FAKE_RUNTIME_ID, child, FAKE_RUNTIME_ID, parent)
    for (const [id, text] of stored.rows ?? []) db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(FAKE_RUNTIME_ID, id, text, 'person', 0)
  } finally { db.close() }
  await writeAgent(stateDir)
  const { host, runtime } = await evidenceDesk(t, { leadEnabled: true }, { stateDir, repo })
  const goal = await host.call('goal/create', { root: repo.dir, sentence: 'Inspect demo' })
  const card = await host.call('team/add', { room: goal.goal.id, title: 'Inspect demo' })
  const seat = await host.call('goal/seat', { goal: goal.goal.id, card: card.id, agent: 'scout' })
  const contract = parseLeadAcceptanceContract({ version: 1, revision: 1, digest: 'a'.repeat(64), goal: 'Inspect demo', project: { id: 'demo', path: repo.dir }, policyRevision: 1,
    steps: [{ id: 'work', title: 'Inspect', flow: 'lead-reviewed-result', sourceRevision: 'recipe-1', variables: {}, attendance: 'attended', assignments: [{ role: 'implement', agent: 'scout', seat: { runtime: 'fake' }, ceiling: 'read' }] }],
    assertions: [{ id: 'diff', kind: 'diff', description: 'Reviewed' }], caps: { usdMicros: 1000000, rounds: 3 } })
  const base = await createLeadJournal({ read: async () => [], append: async () => {} })
  await base.setPolicy({ version: 1, revision: 1, mode: 'default', rules: [] })
  await base.updateBudget({ version: 1, type: 'initialize', now: Date.now(), logicalGoalId: 'rule-test', caps: contract.caps, freshnessMs: 60000 })
  await base.offerCard({ version: 1, id: 'plan', revision: 1, type: 'plan', contractDigest: contract.digest, contract })
  await base.decideCard({ version: 1, cardId: 'plan', cardType: 'plan', expectedRevision: 1, contractDigest: contract.digest, choice: 'approve' }, Date.now() + 60000)
  let state = base.state
  for (const event of [
    { type: 'attempt', id: 'start', correlationId: 'start', method: 'flow/start-goal', action: null, arguments: { type: 'object', size: 0, fields: [] }, kind: 'mutation', stepId: 'work', policyRevision: 1, projectPolicyRevision: null, contractRevision: 1 },
    { type: 'decision', id: 'start', effect: 'allow', reason: 'policy', rule: null }, { type: 'dispatch-start', id: 'start', dispatched: true },
    { type: 'result', id: 'start', outcome: 'succeeded', identity: { correlationId: 'start', runId: 'owned-run', teamId: goal.goal.id } },
  ] as const) state = reduceLeadRecord(state, { version: 1, seq: state.seq + 1, ...event } as never)
  const journal = await createLeadJournal({ read: async () => [], append: async () => {}, checkpoint: () => state })
  t.mock.method(host.credentials, 'leadStatus', async () => ({ configured: false, protection: 'synthetic cipher' }))
  const service = host.createLeadService({ journal, project: contract.project, prices: {}, resolveTool: async () => { throw Error('unused') }, freezePlan: async (value: never) => value,
    readEvidence: async () => { throw Error('unused') }, createSupervisor: () => ({ live: false, ensure: async () => {}, send: async () => ({ status: 'completed', text: '' }), stop: async () => {}, ownershipWithdrawn() {} }) } as never)
  t.after(() => service.close())
  const sessionKey = seat.session.sessionId
  const live = runtime.sessions.get(sessionKey) as FakeSession
  const ask = (name: string) => live.askPermission(approvalId(name), 'get_team_status', { server: 'harnessdesk', tool: 'get_team_status' })
  const first = ask('first-tool')
  const initial = await host.call('lead/thread/read', {})
  const action = initial.personActions!.find((one) => one.kind === 'worker-approval')!
  assert.ok(action.kind === 'worker-approval' && action.choices.includes('yes-goal'), 'the person is offered "yes for this goal"')
  await host.call('lead/action/perform', { id: action.id, contractDigest: contract.digest, choice: 'yes-goal' })
  await first
  const person = (name: string, optionId: string) =>
    host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(sessionKey), approvalId: approvalId(name), decision: { type: 'option', optionId } })
  const waiting = (name: string): boolean => host.registry.hasApproval(FAKE_RUNTIME_ID, sessionId(sessionKey), approvalId(name))
  return { host, live, sessionKey, ask, person, waiting }
}

/** What the person is left to answer: the request is waiting for them, and nothing has answered it. */
const leftToThePerson = async (lead: Awaited<ReturnType<typeof leadSeat>>, name: string, request: Promise<ApprovalDecision>): Promise<void> => {
  let answered: ApprovalDecision | null = null
  void request.then((decision) => { answered = decision })
  await until(() => lead.waiting(name), 5_000, 'the request to be waiting for the person')
  await settle()
  assert.equal(answered, null, 'no saved rule answered it')
  await lead.person(name, 'reject')
  assert.deepEqual(await request, { type: 'option', optionId: 'reject' }, 'the person did')
}

test('through the host: a goal\'s saved yes does not answer a Seat that a limit stored for it narrows; the request is left to the person', async (t) => {
  const lead = await leadSeat(t, { rows: [['fake-session-1', body({ level: 'read' })]] })
  assert.equal(lead.sessionKey, 'fake-session-1', 'the premise: the limit is stored for the Seat')
  assert.equal((await lead.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(lead.sessionKey) })).source, 'seat')
  await leftToThePerson(lead, 'second-tool', lead.ask('second-tool'))
})

test('through the host: a goal\'s saved yes does not answer a Seat whose limits cannot be read to the top; the request is left to the person', async (t) => {
  const lead = await leadSeat(t, { rows: [['elsewhere', body({ level: 'read' })]], edges: [['fake-session-1', 'ghost-parent']] })
  assert.equal(lead.sessionKey, 'fake-session-1', 'the premise: the Seat is the conversation that was recorded under one nothing knows')
  assert.equal((await lead.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(lead.sessionKey) })).pending, true, 'its chain is cut short')
  await leftToThePerson(lead, 'second-tool', lead.ask('second-tool'))
})

test('through the host: a goal\'s saved yes still answers a Seat that is held only to what it was admitted on, as it did before limits could be stored', async (t) => {
  const lead = await leadSeat(t)
  assert.deepEqual(await lead.ask('second-tool'), { type: 'option', optionId: 'allow-once' })
})

test('through the host: a goal\'s saved yes does not answer a Seat that was opened with limits of its own; the request is left to the person', async (t) => {
  const lead = await leadSeat(t)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: sessionId(lead.sessionKey) }
  const seated = lead.host.registry.get(at.runtime, at.sessionId)?.seatedAs
  assert.ok(seated, 'the premise: the Lead\'s worker is a Seat')
  // No limit is stored for it by anyone: what narrows it is what it was opened with, as a Seat the desk kept with limits is.
  const carried: CapabilityGrant = { ...NO_LIMITS, level: 'read' }
  lead.host.registry.seatAs(at.runtime, at.sessionId, { ...seated, grant: carried })
  const view = await lead.host.call('session/grant', at)
  assert.deepEqual([view.source, view.grant, view.editable, view.pending], ['seat', carried, false, false], 'the premise: its limits are its own, and nothing else holds it')
  await leftToThePerson(lead, 'second-tool', lead.ask('second-tool'))
})

test('what a person is told of a conversation closed because its agent could not be held to its limits says why, and sends only a conversation to Access: a Seat keeps the limits it was opened with (final review M9)', () => {
  assert.equal(unaskedSentence('ask', false), 'This conversation is held to limits, and its agent would not go back to asking before each request, so it was closed. Clear the limits in Access to open it without them.')
  assert.equal(unaskedSentence('tell', false), 'This conversation is held to limits, and its agent could not be told to ask before each request, so it was closed. Clear the limits in Access to open it without them.')
  assert.equal(unaskedSentence('ask', true), 'This seat is held to limits, and its agent would not go back to asking before each request, so it was closed. A seat keeps the limits it was opened with.')
  assert.equal(unaskedSentence('tell', true), 'This seat is held to limits, and its agent could not be told to ask before each request, so it was closed. A seat keeps the limits it was opened with.')
})
