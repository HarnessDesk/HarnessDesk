// packages/server/test/grant-acp-narrowed.test.ts
import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import {
  HOST_APPROVALS_LIMITS_REFUSAL, HOST_APPROVALS_OPTION_ID, NO_LIMITS, findOption,
  type AgentSession, type CapabilityGrant, type OptionValue, type RuntimeId, type Session, type SessionId, type SessionOptions,
} from '@harnessdesk/protocol'

import type { AuditEntry } from '../src/audit.js'
import { openSessionDatabase } from '../src/session-database.js'
import { FAKE_RUNTIME_ID, FakeRuntime, type FakeSession } from './fixtures/fake-runtime.js'
import { start, stop, until, type Harness } from './fixtures/harness.js'
import { HoldFake } from './fixtures/hold-runtime.js'
import { tempDir } from './scratch.js'

/**
 * An agent of the ACP kind answers its own requests when its conversation is on Allow, before the desk sees them. A conversation
 * that stores limits is never answered for: the adapter is told so when the conversation opens or reopens with limits stored, and
 * when limits are set on one that is open. These tests stand a real adapter and a scripted agent under the desk, so what the agent
 * is told, and what reaches the person, is what the desk's own wire says.
 */

type At = { readonly runtime: RuntimeId; readonly sessionId: SessionId }

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))

/** An ACP agent that asks before every call and declares no permission control of its own, so that the desk's Approvals control stands in its place. */
const peer = (env: Record<string, string> = {}): AcpRuntime =>
  new AcpRuntime({ id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [PEER], env: { FAKE_ACP_NO_AUTO_APPROVE: '1', ...env } })

const deskOn = async (t: TestContext, runtime: AcpRuntime = peer()) => {
  const h = await start({}, undefined, runtime as unknown as FakeRuntime)
  t.after(() => stop(h))
  return { h, runtime }
}

/** The scripted agent asks for this permission, and says what it was told: the outcome, as the agent received it. */
const permission = (toolCall: Record<string, unknown>) => `ceiling permission ${JSON.stringify({ toolCall, reportOutcome: true })}`
const SHELL = { toolCallId: 'npm-dev', title: '`npm run dev`', kind: 'execute' }
const writing = (path: string) => ({ toolCallId: 'write-out', title: 'Write a.ts', kind: 'edit', locations: [{ path }] })
const told = (optionId: string): string => JSON.stringify({ outcome: 'selected', optionId })

/** A turn the agent spends on one request: sent now, and what the agent was told once it is over. */
const turn = (h: Harness, runtime: AcpRuntime, at: At, text: string) => {
  const done = new Promise<string[]>((resolve) => {
    const off = runtime.subscribe((event) => {
      if (event.type === 'turn/completed' && event.sessionId === at.sessionId) {
        off()
        resolve(event.turn.items.flatMap((item) => item.type === 'assistantMessage' ? [item.text] : []))
      }
    })
  })
  return { sent: h.host.call('turn/send', { ...at, input: [{ type: 'text', text }] }), done }
}

/** How many requests the adapter put to the desk, rather than answering them itself. */
const counting = (runtime: AcpRuntime): { readonly count: number } => {
  const seen = { count: 0 }
  runtime.subscribe((event) => { if (event.type === 'approval/requested') seen.count += 1 })
  return seen
}

const turnAllowOn = (h: Harness, at: At) => h.host.call('session/options/set', { ...at, optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' })
const allowOf = (live: AgentSession) => {
  const option = findOption(live.options(), HOST_APPROVALS_OPTION_ID)
  assert.ok(option?.type === 'select', 'the desk holds the Approvals control')
  return { value: option.currentValue, refused: option.choices.find((choice) => choice.value === 'allow')?.disabled }
}
const refusedWith = (words: string) => (error: unknown): boolean => error instanceof Error && error.message === words

// ---------------------------------------------------------------------------------------------------- limits set on a conversation that is open

test('through the host: limits set on an ACP conversation that answers for itself stop it: Allow is greyed in the limits\' words, and the next request is the person\'s', async (t) => {
  const { h, runtime } = await deskOn(t)
  const work = await realpath(tempDir('grant-acp-live-'))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const record = h.host.registry.get(runtime.info.id, chat.id)!
  const live = record.live!
  const requests = counting(runtime)
  await turnAllowOn(h, at)
  // Today: the adapter answers for the person, and the desk never sees the request.
  const before = turn(h, runtime, at, permission(SHELL))
  await before.sent
  assert.deepEqual(await before.done, [told('yes')])
  assert.equal(requests.count, 0, 'no request was put to the desk')
  assert.equal(runtime.standsNarrowed(chat.id), false)

  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  assert.equal(runtime.standsNarrowed(chat.id), true, 'the adapter was told')
  assert.deepEqual(allowOf(live), { value: 'ask', refused: HOST_APPROVALS_LIMITS_REFUSAL })
  // The adapter refuses it by itself, whoever asks: the host's own refusal is not the only one.
  await assert.rejects(live.setOption(HOST_APPROVALS_OPTION_ID, 'allow'), refusedWith(HOST_APPROVALS_LIMITS_REFUSAL))
  // The request that comes after is the desk's to judge: this one is the person's.
  const after = turn(h, runtime, at, permission(SHELL))
  await after.sent
  await until(() => record.approvals.size === 1, 5_000, 'the request to reach the person')
  assert.equal(requests.count, 1, 'it was put to the desk')
  const asked = [...record.approvals.values()][0]!
  await h.host.call('approval/respond', { ...at, approvalId: asked.id, decision: { type: 'option', optionId: 'yes' } })
  assert.deepEqual(await after.done, [told('yes')], 'and the agent was told what the person said')

  // Clearing the limits does not stand it down: Allow stays greyed, which is the safe direction.
  await h.host.call('session/grant/set', { ...at, grant: null })
  assert.equal(runtime.standsNarrowed(chat.id), true)
  assert.equal(allowOf(live).refused, HOST_APPROVALS_LIMITS_REFUSAL)
})

test('through the host: a change outside the folders, asked by an ACP conversation that had been on Allow, is refused by the desk once limits are set', async (t) => {
  const { h, runtime } = await deskOn(t)
  const work = await realpath(tempDir('grant-acp-decline-'))
  const outside = join(await realpath(tempDir('grant-acp-decline-outside-')), 'a.ts')
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const record = h.host.registry.get(runtime.info.id, chat.id)!
  await turnAllowOn(h, at)
  const free = turn(h, runtime, at, permission(writing(outside)))
  await free.sent
  assert.deepEqual(await free.done, [told('yes')], 'held to nothing, the adapter allows it, as it always did')

  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  const refused = turn(h, runtime, at, permission(writing(outside)))
  await refused.sent
  assert.deepEqual(await refused.done, [told('no')], 'held to folders, it is refused, and the agent is told no')
  assert.equal(record.approvals.size, 0, 'the person was not asked')
  const audit = (await h.host.call('audit/query', { root: work })) as AuditEntry[]
  assert.ok(audit.some((entry) => entry.kind === 'approval/autoDecided' && entry.sessionId === String(chat.id) && entry.decision === 'deny' && entry.rule === 'Access limits'), 'and it is in the log')
})

test('through the host: an Allow that lands while limits are being set is taken back when they are stored, and nothing answers after it', async (t) => {
  const { h, runtime } = await deskOn(t)
  const work = await realpath(tempDir('grant-acp-race-'))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const record = h.host.registry.get(runtime.info.id, chat.id)!
  const live = record.live!
  const requests = counting(runtime)
  await turnAllowOn(h, at)
  // The desk turns the conversation back to asking before it stores anything, and nothing refuses Allow until the limits are stored:
  // a person's Allow can arrive in between. The conversation is then on Allow while it stores limits, which nothing else would end.
  const setOption = live.setOption.bind(live)
  t.mock.method(live, 'setOption', async (id: string, value: OptionValue) => {
    await setOption(id, value)
    if (id === HOST_APPROVALS_OPTION_ID && value === 'ask') await setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  })
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  assert.deepEqual(allowOf(live), { value: 'ask', refused: HOST_APPROVALS_LIMITS_REFUSAL })
  const request = turn(h, runtime, at, permission(SHELL))
  await request.sent
  await until(() => record.approvals.size === 1, 5_000, 'the request to reach the person')
  assert.equal(requests.count, 1)
  await h.host.call('approval/respond', { ...at, approvalId: [...record.approvals.values()][0]!.id, decision: { type: 'option', optionId: 'yes' } })
  await request.done
})

test('through the host: limits that narrow nothing leave an ACP conversation answering for itself, as it was', async (t) => {
  const { h, runtime } = await deskOn(t)
  const work = await realpath(tempDir('grant-acp-unlimited-'))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const requests = counting(runtime)
  await turnAllowOn(h, at)
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS } })
  assert.equal(runtime.standsNarrowed(chat.id), false, 'there is nothing to be held to')
  assert.equal(allowOf(h.host.registry.get(runtime.info.id, chat.id)!.live!).value, 'allow')
  const said = turn(h, runtime, at, permission(SHELL))
  await said.sent
  assert.deepEqual(await said.done, [told('yes')])
  assert.equal(requests.count, 0)
})

test('through the host: limits that could not be stored leave an ACP conversation on Allow, and the adapter is not told it is limited', async (t) => {
  const { h, runtime } = await deskOn(t)
  const work = await realpath(tempDir('grant-acp-turned-away-'))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const live = h.host.registry.get(runtime.info.id, chat.id)!.live!
  const requests = counting(runtime)
  await turnAllowOn(h, at)
  const setOption = live.setOption.bind(live)
  t.mock.method(live, 'setOption', async (id: string, value: OptionValue) => {
    if (id === HOST_APPROVALS_OPTION_ID && value === 'ask') throw new Error('the agent would not go back to asking')
    return setOption(id, value)
  })
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } }), /would not go back to asking/)
  assert.equal(runtime.standsNarrowed(chat.id), false, 'nothing was stored, so nothing is held')
  assert.deepEqual((await h.host.call('session/grant', at)).grant, null)
  const said = turn(h, runtime, at, permission(SHELL))
  await said.sent
  assert.deepEqual(await said.done, [told('yes')], 'it answers as it did')
  assert.equal(requests.count, 0)
})

// ---------------------------------------------------------------------------------------------------- a conversation that is opened again

test('through the host: an ACP conversation reopened with limits stored comes back standing narrowed, though Allow was remembered, and its first request is the person\'s', async (t) => {
  const store = join(tempDir('grant-acp-reopen-store-'), 'sessions.json')
  const { h, runtime } = await deskOn(t, peer({ FAKE_ACP_STORE: store, FAKE_ACP_STORE_DRAFTS: '1' }))
  const work = await realpath(tempDir('grant-acp-reopen-'))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const record = h.host.registry.get(runtime.info.id, chat.id)!
  const requests = counting(runtime)
  await turnAllowOn(h, at)
  // The pane is closed, which keeps what the conversation was set to: Allow.
  await h.host.call('session/close', at)
  assert.equal(record.live, null)
  // Limits are stored while nothing of it is open: there is no handle to tell.
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  assert.equal(runtime.standsNarrowed(chat.id), false, 'the adapter has not been told: nothing of it is open')
  const reopened = await h.host.call('session/resume', at)
  assert.equal(runtime.standsNarrowed(chat.id), true, 'it was told as the conversation was opened')
  const live = record.live!
  assert.deepEqual(allowOf(live), { value: 'ask', refused: HOST_APPROVALS_LIMITS_REFUSAL }, 'a remembered Allow has no place under limits')
  assert.equal(findOption(reopened.options ?? [], HOST_APPROVALS_OPTION_ID)?.currentValue, 'ask', 'and so the window is handed')
  const request = turn(h, runtime, at, permission(SHELL))
  await request.sent
  await until(() => record.approvals.size === 1, 5_000, 'the request to reach the person')
  assert.equal(requests.count, 1)
  await h.host.call('approval/respond', { ...at, approvalId: [...record.approvals.values()][0]!.id, decision: { type: 'option', optionId: 'yes' } })
  await request.done
})

// ---------------------------------------------------------------------------------------------------- what the desk tells a runtime when it opens a conversation again

/**
 * A conversation closed and opened again, and the options its runtime was handed to open it. A pane that is closed keeps the
 * picks it was set to, and the host reopens it, through the one reopen it has for a conversation it holds the picks of: the
 * runtime's own attempt is counted, so that a test of what that reopen hands cannot pass by a road that hands nothing.
 */
const reopened = async (t: TestContext, h: Harness, runtime: FakeRuntime, chat: Session, work: string): Promise<Partial<SessionOptions>> => {
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const attempt = t.mock.method(runtime, 'beginResumeAttempt')
  runtime.lastResumeOptions = null
  try {
    await h.host.call('session/close', at)
    await h.host.call('session/resume', { ...at, options: { cwd: work } })
    assert.equal(attempt.mock.callCount(), 1, 'the host reopened it as it reopens a conversation whose picks it holds')
  } finally { attempt.mock.restore() }
  const handed = runtime.lastResumeOptions as Partial<SessionOptions> | null
  assert.ok(handed, 'the runtime was handed the reopening')
  return handed
}

test('through the host: a conversation reopened with limits a person stored is told it is narrowed, and one with none is told nothing, though another conversation of the runtime is limited', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-reopen-'))
  const free = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const limited = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, grant: { ...NO_LIMITS, write: [work] } })
  assert.equal('narrowed' in await reopened(t, h, h.runtime, free, work), false, 'a conversation nothing limits is told nothing, though the runtime stores limits')
  assert.equal((await reopened(t, h, h.runtime, limited, work)).narrowed, true)
  // And what a person stored for it is what it is told, as often as it is opened.
  assert.equal((await reopened(t, h, h.runtime, limited, work)).narrowed, true)
})

test('through the host: a conversation with nothing stored anywhere in its runtime is told nothing when it is reopened', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-reopen-none-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  assert.equal('narrowed' in await reopened(t, h, h.runtime, chat, work), false)
})

/** A desk whose index already holds these rows and helper edges, as a desk that was started before has left them. */
const deskStoring = async (t: TestContext, holds: HoldFake, stored: { readonly rows: ReadonlyArray<readonly [id: string, body: string]>; readonly edges?: ReadonlyArray<readonly [child: string, parent: string]> }): Promise<Harness> => {
  const stateDir = tempDir('grant-acp-narrowed-desk-')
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

test('through the host: a conversation whose limits cannot be read to the top is told it is narrowed when it is reopened: the desk does not stand it down', async (t) => {
  const holds = new HoldFake()
  // The first chat this desk opens is `hold-session-1`; it is recorded under a conversation nothing knows, in a desk that stores a limit.
  const h = await deskStoring(t, holds, { rows: [['elsewhere', body({ level: 'read' })]], edges: [['hold-session-1', 'nobody-knows']] })
  const work = await realpath(tempDir('grant-reopen-pending-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  assert.equal((await h.host.call('session/grant', { runtime: holds.info.id, sessionId: chat.id })).pending, true, 'its chain is cut short')
  assert.equal((await reopened(t, h, holds, chat, work)).narrowed, true)
})

test('through the host: limits a person stored that narrow nothing are no limits: the conversation is told nothing when it is reopened', async (t) => {
  const holds = new HoldFake()
  const h = await deskStoring(t, holds, { rows: [['hold-session-1', body({})]] })
  const work = await realpath(tempDir('grant-reopen-unnarrowed-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const view = await h.host.call('session/grant', { runtime: holds.info.id, sessionId: chat.id })
  assert.equal(view.pending, false)
  assert.equal(view.grant !== null && view.grant.level, 'any', 'a row is stored, and it narrows nothing')
  assert.equal('narrowed' in await reopened(t, h, holds, chat, work), false)
})

/** A conversation of the fake runtime that the desk has seated as an Agent, held to the ceiling it was seated at and to a grant if it carries one. */
const seated = async (t: TestContext, grant?: CapabilityGrant) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-reopen-seat-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  h.host.registry.seatAs(FAKE_RUNTIME_ID, chat.id, {
    agent: 'scout', name: 'Scout', briefDigest: 'digest', standing: { kind: 'permission', permission: 'read' }, seatLabel: 'Fake', passedOver: [],
    ceiling: { level: 'read', hold: 'asked' }, ceilingNote: null, ...(grant ? { grant } : {}),
  })
  return { h, chat, work }
}

test('through the host: a Seat held only to the ceiling it was opened at is reopened as it was and is not told it is narrowed: no person stored a limit for it', async (t) => {
  const { h, chat, work } = await seated(t)
  const view = await h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  assert.equal(view.source, 'seat')
  assert.equal(view.grant?.level, 'read', 'it is held to limits of its own, which narrow')
  assert.equal('narrowed' in await reopened(t, h, h.runtime, chat, work), false, 'which are the Seat\'s, and the agent holds that ceiling its own way')
})

test('through the host: a Seat that carries a grant of its own is a conversation limits are stored for, and is told it is narrowed when it is reopened', async (t) => {
  const { h, chat, work } = await seated(t, { ...NO_LIMITS, level: 'read' })
  const view = await h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  assert.equal(view.source, 'seat')
  assert.equal(view.grant?.level, 'read')
  assert.equal((await reopened(t, h, h.runtime, chat, work)).narrowed, true)
})

// ---------------------------------------------------------------------------------------------------- what the desk tells the handle, and when

/** The reading of the stored limits, as a second connection to the index has it. */
const storedFor = (stateDir: string, at: At): string | null => {
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try { return (db.prepare('SELECT body FROM conversation_grants WHERE runtime=? AND id=?').get(String(at.runtime), String(at.sessionId))?.body as string | undefined) ?? null } finally { db.close() }
}

/** A runtime whose agent has no permission control of its own, so that the desk offers its Approvals control. */
const approving = (): FakeRuntime => {
  const runtime = new FakeRuntime()
  runtime.hostApprovalsOffered = true
  return runtime
}

/** What the handle of a conversation is told of limits, and whether they were already stored when it was told. */
const listening = (live: AgentSession, stateDir: string, at: At): boolean[] => {
  const calls: boolean[] = []
  live.standNarrowed = () => { calls.push(storedFor(stateDir, at) !== null) }
  return calls
}

test('through the host: the handle is told once, and only after the limits are stored', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const calls = listening(h.runtime.sessions.get(String(chat.id)) as FakeSession, h.stateDir, at)
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  assert.deepEqual(calls, [true], 'told once, and what it was told of was already stored')
})

test('through the host: the handle is told nothing when limits are cleared, or set that narrow nothing', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-nothing-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const calls = listening(h.runtime.sessions.get(String(chat.id)) as FakeSession, h.stateDir, at)
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS } })
  await h.host.call('session/grant/set', { ...at, grant: null })
  assert.deepEqual(calls, [])
})

test('through the host: the handle is told nothing of limits that were turned away', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-turned-away-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const live = h.runtime.sessions.get(String(chat.id)) as FakeSession
  const calls = listening(live, h.stateDir, at)
  await turnAllowOn(h, at)
  const turnBack = live.setOption.bind(live)
  t.mock.method(live, 'setOption', async (id: string, value: OptionValue) => {
    if (id === HOST_APPROVALS_OPTION_ID && value === 'ask') throw new Error('the agent would not go back to asking')
    return turnBack(id, value)
  })
  await assert.rejects(h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } }), /would not go back to asking/)
  assert.deepEqual(calls, [], 'nothing was stored, so nothing is held')
})

test('through the host: the handle is told nothing of limits for a conversation that became a Seat while its agent was being turned back to asking', async (t) => {
  const holds = new HoldFake()
  holds.hostApprovalsOffered = true
  const h = await start({}, undefined, holds)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-seat-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const at = { runtime: holds.info.id, sessionId: chat.id }
  const live = holds.held[0]!
  const calls = listening(live, h.stateDir, at)
  await turnAllowOn(h, at)
  let reached = false
  let release = () => {}
  const answer = new Promise<void>((resolve) => { release = resolve })
  const turnBack = live.setOption.bind(live)
  t.mock.method(live, 'setOption', async (id: string, value: OptionValue) => {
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
  assert.deepEqual(calls, [], 'nothing was stored for it, so nothing is held')
})

test('through the host: limits are stored for a conversation whose handle has no way to be told of them, and setting them does not fail', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-nobody-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const live: AgentSession = h.runtime.sessions.get(String(chat.id))!
  assert.equal(live.standNarrowed, undefined, 'this handle has no such call')
  const view = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  assert.deepEqual(view.grant?.write, [work])
})

// ---------------------------------------------------------------------------------------------------- one text

test('through the host: Allow is refused for a limited conversation in the words the adapter greys it with, from one source', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-words-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  await assert.rejects(turnAllowOn(h, at), refusedWith(HOST_APPROVALS_LIMITS_REFUSAL))
})
