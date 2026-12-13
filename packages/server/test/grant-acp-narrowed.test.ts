// packages/server/test/grant-acp-narrowed.test.ts
import assert from 'node:assert/strict'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test as run, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import {
  HOST_APPROVALS_LIMITS_REFUSAL, HOST_APPROVALS_OPTION_ID, NO_LIMITS, findOption, runtimeId, sessionId,
  type AgentEvent, type AgentSession, type BackupFile, type CapabilityGrant, type OptionValue, type RuntimeId, type RuntimeResumeAttempt, type Session, type SessionId, type SessionOptions,
} from '@harnessdesk/protocol'

import type { AuditEntry } from '../src/audit.js'
import { LIMITS_AGENT_CANNOT_BE_TOLD, SEAT_LIMITS_AGENT_CANNOT_BE_TOLD } from '../src/grants/approvals.js'
import { openSessionDatabase } from '../src/session-database.js'
import { SessionPicks } from '../src/session-picks.js'
import { FAKE_RUNTIME_ID, FakeRuntime, type FakeSession } from './fixtures/fake-runtime.js'
import { halt, start, stop, until, type Harness } from './fixtures/harness.js'
import { HoldFake } from './fixtures/hold-runtime.js'
import { tempDir } from './scratch.js'

/** A test here drives a desk, and most of them a real agent process: one that hangs is stopped and fails, and the rest still run. */
const test = (name: string, body: (t: TestContext) => void | Promise<void>): Promise<void> => run(name, { timeout: 30_000 }, body)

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

/**
 * The scripted agent asks for this permission, and says what it was told: the outcome, as the agent received it. With a `gate` it asks only
 * once that file exists, so that a turn can be running while the desk does something to its conversation.
 */
const permission = (toolCall: Record<string, unknown>, gate?: string) => `ceiling permission ${JSON.stringify({ toolCall, reportOutcome: true, ...(gate ? { gate } : {}) })}`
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

/** Waits for a condition only the desk can make true, asked of it over the wire. */
const eventually = async (check: () => Promise<boolean>, what: string, timeoutMs = 5_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** What the desk has written down of one conversation's Approvals choice, or undefined where it has written none. */
const savedApprovals = async (stateDir: string, id: SessionId): Promise<string | undefined> => {
  const saved = JSON.parse(await readFile(join(stateDir, 'session-picks.json'), 'utf8').catch(() => '{"entries":[]}')) as { entries: { sessionId: string; picks: Record<string, string> }[] }
  return saved.entries.find((entry) => entry.sessionId === String(id))?.picks[HOST_APPROVALS_OPTION_ID]
}

/** A conversation recorded under another, as an earlier desk left it: written to the desk's index, which the desk reads as it goes. */
const recordedUnder = (stateDir: string, child: At, parent: At): void => {
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(String(child.runtime), String(child.sessionId), String(parent.runtime), String(parent.sessionId))
  } finally { db.close() }
}

/** A desk started again on the state another left, over an agent that is a new process. */
const deskAgain = async (t: TestContext, stateDir: string, runtime: AcpRuntime): Promise<Harness> => {
  const h = await start({}, stateDir, runtime as unknown as FakeRuntime)
  t.after(() => stop(h))
  return h
}

/** A backup that says exactly this of what conversations are held to, whatever else it carries. */
const listing = (backup: BackupFile, limits: unknown): BackupFile => ({ ...backup, limits }) as unknown as BackupFile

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

  // Limits that are gone are no limits: the adapter is told, Allow is open again to choose, and it is not on. What the conversation
  // was turned back to when the limits came is what it stays at, so nothing here brings Allow back by itself.
  await h.host.call('session/grant/set', { ...at, grant: null })
  assert.equal(runtime.standsNarrowed(chat.id), false, 'the adapter was told they are gone')
  assert.deepEqual(allowOf(live), { value: 'ask', refused: undefined })
  const stillAsked = turn(h, runtime, at, permission(SHELL))
  await stillAsked.sent
  await until(() => record.approvals.size === 1, 5_000, 'the request to reach the person')
  assert.equal(requests.count, 2, 'with nothing narrowing it and Allow off, the next request is still the person\'s')
  await h.host.call('approval/respond', { ...at, approvalId: [...record.approvals.values()][0]!.id, decision: { type: 'option', optionId: 'yes' } })
  await stillAsked.done
  // The person may choose Allow again, and then it answers as it did before any limit.
  await turnAllowOn(h, at)
  const free = turn(h, runtime, at, permission(SHELL))
  await free.sent
  assert.deepEqual(await free.done, [told('yes')])
  assert.equal(requests.count, 2, 'and the desk is not asked')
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
  // The Allow that was taken back stays taken back when the limits go: Allow is open to choose, and it is not on.
  await h.host.call('session/grant/set', { ...at, grant: null })
  assert.deepEqual(allowOf(live), { value: 'ask', refused: undefined }, 'a lift does not bring Allow back')
  const free = turn(h, runtime, at, permission(SHELL))
  await free.sent
  await until(() => record.approvals.size === 1, 5_000, 'the request to reach the person')
  assert.equal(requests.count, 2, 'and the next request is still the person\'s')
  await h.host.call('approval/respond', { ...at, approvalId: [...record.approvals.values()][0]!.id, decision: { type: 'option', optionId: 'yes' } })
  await free.done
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

test('through the host: a mark nothing stores is not left standing: the desk says what it stores whenever limits are set or cleared, and the adapter works nothing out', async (t) => {
  const { h, runtime } = await deskOn(t)
  const work = await realpath(tempDir('grant-acp-stale-'))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  // A mark the desk has no limits for: left from before, or put there by anything but the desk.
  runtime.narrowSession(chat.id, true)
  assert.equal(runtime.standsNarrowed(chat.id), true, 'the premise')
  await h.host.call('session/grant/set', { ...at, grant: null })
  assert.equal(runtime.standsNarrowed(chat.id), false, 'nothing is stored for it, and the adapter is told so')
  assert.deepEqual(allowOf(h.host.registry.get(runtime.info.id, chat.id)!.live!), { value: 'ask', refused: undefined })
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

test('through the host: an Allow saved for a conversation that limits then held asking is not left saved: once the limits are gone and the desk is started again, it reopens asking, not on Allow by itself', async (t) => {
  const store = join(tempDir('grant-acp-saved-allow-store-'), 'sessions.json')
  const env = { FAKE_ACP_STORE: store, FAKE_ACP_STORE_DRAFTS: '1' }
  const stateDir = tempDir('grant-acp-saved-allow-state-')
  const work = await realpath(tempDir('grant-acp-saved-allow-'))
  const first = await start({}, stateDir, peer(env) as unknown as FakeRuntime)
  let firstUp = true
  t.after(async () => { if (firstUp) await halt(first) })
  const chat = await first.host.call('session/create', { runtime: runtimeId('fake-acp'), options: { cwd: work } })
  const at = { runtime: runtimeId('fake-acp'), sessionId: chat.id }
  await turnAllowOn(first, at)
  await eventually(async () => (await savedApprovals(stateDir, chat.id)) === 'allow', 'Allow to be saved: the premise')
  // The pane is closed on Allow, and limits are stored for it while it is: the reopen sets the saved Allow aside.
  await first.host.call('session/close', at)
  await first.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  await first.host.call('session/resume', { ...at, options: { cwd: work } })
  const limited = first.host.registry.get(at.runtime, at.sessionId)!.live!
  assert.deepEqual(allowOf(limited), { value: 'ask', refused: HOST_APPROVALS_LIMITS_REFUSAL }, 'the premise: the Allow that was saved is set aside, and it asks')
  // The limits are cleared, and the desk is stopped before the conversation runs a turn that would write down what it is on.
  await first.host.call('session/grant/set', { ...at, grant: null })
  firstUp = false
  await halt(first)
  const again = await deskAgain(t, stateDir, peer(env))
  await again.host.call('session/resume', { ...at, options: { cwd: work } })
  assert.equal(storedFor(stateDir, at), null, 'the premise: nothing limits it now')
  const freed = again.host.registry.get(at.runtime, at.sessionId)!.live!
  assert.deepEqual(allowOf(freed), { value: 'ask', refused: undefined }, 'it comes back asking, with Allow the person\'s to choose: what limits set aside is not saved to come back')
})

test('through the host: a conversation stood narrowed has nothing written of its Approvals choice unless Allow was saved for it: telling it is not a write', async (t) => {
  const writes = t.mock.method(SessionPicks.prototype, 'set')
  const { h, runtime } = await deskOn(t)
  const work = await realpath(tempDir('grant-acp-unwritten-'))
  // One that has never had a choice written, and one whose saved choice is asking.
  const fresh = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const asking = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const atFresh = { runtime: runtime.info.id, sessionId: fresh.id }
  const atAsking = { runtime: runtime.info.id, sessionId: asking.id }
  await turnAllowOn(h, atAsking)
  await h.host.call('session/options/set', { ...atAsking, optionId: HOST_APPROVALS_OPTION_ID, value: 'ask' })
  await eventually(async () => (await savedApprovals(h.stateDir, asking.id)) === 'ask', 'asking to be saved: the premise')
  const written = writes.mock.callCount()
  await h.host.call('session/grant/set', { ...atFresh, grant: { ...NO_LIMITS, write: [work] } })
  await h.host.call('session/grant/set', { ...atAsking, grant: { ...NO_LIMITS, write: [work] } })
  assert.equal(runtime.standsNarrowed(fresh.id) && runtime.standsNarrowed(asking.id), true, 'the premise: both were told')
  assert.equal(writes.mock.callCount(), written, 'told they are narrowed, neither had its choice written down again: there was no Allow saved to leave behind')
  assert.equal(await savedApprovals(h.stateDir, fresh.id), undefined)
})

test('through the host: a conversation that no limits narrow keeps the Allow saved for it when limits set elsewhere find it asking: only one they narrow has its saved choice written over', async (t) => {
  const writes = t.mock.method(SessionPicks.prototype, 'set')
  const { h, runtime } = await deskOn(t)
  const work = await realpath(tempDir('grant-acp-bystander-'))
  const bystander = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const limited = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const atBystander = { runtime: runtime.info.id, sessionId: bystander.id }
  const atLimited = { runtime: runtime.info.id, sessionId: limited.id }
  // Allow is saved for the first, and its handle asks: it was set back by something that wrote nothing down. The choice saved is the
  // person's, and a handle that is not on it does not make it the desk's to take back.
  await turnAllowOn(h, atBystander)
  await eventually(async () => (await savedApprovals(h.stateDir, bystander.id)) === 'allow', 'Allow to be saved: the premise')
  const live = h.host.registry.get(atBystander.runtime, atBystander.sessionId)!.live!
  await live.setOption(HOST_APPROVALS_OPTION_ID, 'ask')
  assert.deepEqual(allowOf(live), { value: 'ask', refused: undefined }, 'the premise: it asks, with Allow the person\'s to choose')
  const written = writes.mock.callCount()
  await h.host.call('session/grant/set', { ...atLimited, grant: { ...NO_LIMITS, write: [work] } })
  assert.equal(runtime.standsNarrowed(limited.id), true, 'the premise: the conversation the limits are for stands narrowed')
  assert.equal(runtime.standsNarrowed(bystander.id), false, 'and the other, which every open conversation is told of, is not narrowed by them')
  assert.equal(writes.mock.callCount(), written, 'told so, it had nothing written down')
  assert.equal(await savedApprovals(h.stateDir, bystander.id), 'allow', 'and the Allow saved for it is still saved')
})

test('through the host: an Allow that lands while limits are being set, and is not yet written down when they are stored, is not what ends up saved: asking is', async (t) => {
  // A choice is written once the picks file has been read, which takes an await: limits stored in that time find nothing saved for the
  // conversation yet, and the choice lands after them. Here the read is kept waiting for as long as the test says.
  const read = SessionPicks.prototype.load
  let waiting: Promise<void> | null = null
  t.mock.method(SessionPicks.prototype, 'load', function (this: SessionPicks) { return waiting ? waiting.then(() => read.call(this)) : read.call(this) })
  const writes = t.mock.method(SessionPicks.prototype, 'set')
  const { h, runtime } = await deskOn(t)
  const work = await realpath(tempDir('grant-acp-unwritten-allow-'))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const live = h.host.registry.get(at.runtime, at.sessionId)!.live!
  let release!: () => void
  waiting = new Promise<void>((resolve) => { release = resolve })
  try {
    await turnAllowOn(h, at)
    assert.equal(allowOf(live).value, 'allow', 'the premise: the choice is made')
    assert.equal(await savedApprovals(h.stateDir, chat.id), undefined, 'the premise: and nothing is written down of it yet')
    // The desk turns the conversation back to asking before it stores anything, and a person's Allow can arrive in between: the
    // conversation is on Allow when the limits are stored, and only what tells it so ends that.
    const setOption = live.setOption.bind(live)
    t.mock.method(live, 'setOption', async (id: string, value: OptionValue) => {
      await setOption(id, value)
      if (id === HOST_APPROVALS_OPTION_ID && value === 'ask') await setOption(HOST_APPROVALS_OPTION_ID, 'allow')
    })
    await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
    assert.deepEqual(allowOf(live), { value: 'ask', refused: HOST_APPROVALS_LIMITS_REFUSAL }, 'the premise: the limits hold it asking')
    assert.equal(await savedApprovals(h.stateDir, chat.id), undefined, 'the premise: and still nothing is written down')
  } finally { waiting = null; release() }
  await Promise.allSettled(writes.mock.calls.map((call) => call.result))
  assert.equal(await savedApprovals(h.stateDir, chat.id), 'ask', 'the Allow that was waiting to be written did not land after the limits: the conversation is saved as it is held')
})

// ---------------------------------------------------------------------------------------------------- a branch is a conversation of its own

test('through the host: a branch of a conversation whose limits were cleared is held to nothing: narrow, clear, then fork leaves Allow open on the branch', async (t) => {
  const { h, runtime } = await deskOn(t, peer({ FAKE_ACP_FORK: '1' }))
  const work = await realpath(tempDir('grant-acp-fork-cleared-'))
  const source = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: source.id }
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  assert.equal(runtime.standsNarrowed(source.id), true, 'the premise: it was stood narrowed')
  await h.host.call('session/grant/set', { ...at, grant: null })
  assert.equal(runtime.standsNarrowed(source.id), false, 'the premise: and is no longer')
  const branch = await h.host.call('session/fork', { ...at, options: { cwd: work } })
  const onBranch = { runtime: runtime.info.id, sessionId: branch.id }
  assert.equal(storedFor(h.stateDir, onBranch), null, 'nothing is stored for the branch')
  assert.equal(runtime.standsNarrowed(branch.id), false, 'so the branch is not stood narrowed')
  const live = h.host.registry.get(runtime.info.id, branch.id)!.live!
  assert.deepEqual(allowOf(live), { value: 'ask', refused: undefined }, 'and Allow is open to choose')
  await turnAllowOn(h, onBranch)
  const requests = counting(runtime)
  const said = turn(h, runtime, onBranch, permission(SHELL))
  await said.sent
  assert.deepEqual(await said.done, [told('yes')], 'on Allow it answers for itself, as a conversation held to nothing does')
  assert.equal(requests.count, 0)
})

test('through the host: a branch of a limited conversation is narrowed because limits are stored for it, whatever it asked for on its way in: Allow is greyed and its first request is the person\'s', async (t) => {
  const { h, runtime } = await deskOn(t, peer({ FAKE_ACP_FORK: '1' }))
  const work = await realpath(tempDir('grant-acp-fork-limited-'))
  const source = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: runtime.info.id, sessionId: source.id, grant: { ...NO_LIMITS, write: [work] } })
  const requests = counting(runtime)
  const branch = await h.host.call('session/fork', { runtime: runtime.info.id, sessionId: source.id, options: { cwd: work, options: { [HOST_APPROVALS_OPTION_ID]: 'allow' } } })
  const onBranch = { runtime: runtime.info.id, sessionId: branch.id }
  assert.notEqual(storedFor(h.stateDir, onBranch), null, 'limits are stored for it: carried from its source')
  assert.equal(runtime.standsNarrowed(branch.id), true, 'it was told so')
  const record = h.host.registry.get(runtime.info.id, branch.id)!
  assert.deepEqual(allowOf(record.live!), { value: 'ask', refused: HOST_APPROVALS_LIMITS_REFUSAL }, 'Allow, asked for on its way in, is not what it is on')
  assert.equal(findOption(branch.options ?? [], HOST_APPROVALS_OPTION_ID)?.currentValue, 'ask', 'and it is handed back asking')
  const request = turn(h, runtime, onBranch, permission(SHELL))
  await request.sent
  await until(() => record.approvals.size === 1, 5_000, 'the request to reach the person')
  assert.equal(requests.count, 1, 'it was put to the desk')
  await h.host.call('approval/respond', { ...onBranch, approvalId: [...record.approvals.values()][0]!.id, decision: { type: 'option', optionId: 'yes' } })
  assert.deepEqual(await request.done, [told('yes')])
})

test('through the host: a branch is narrowed by what the desk stores for it and by nothing else: what the adapter happens to hold of its source is not inherited', async (t) => {
  const { h, runtime } = await deskOn(t, peer({ FAKE_ACP_FORK: '1' }))
  const work = await realpath(tempDir('grant-acp-fork-stale-'))
  const source = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  // The adapter stands the source narrowed, though the desk stores nothing for it.
  runtime.narrowSession(source.id, true)
  const branch = await h.host.call('session/fork', { runtime: runtime.info.id, sessionId: source.id, options: { cwd: work } })
  const onBranch = { runtime: runtime.info.id, sessionId: branch.id }
  assert.equal(storedFor(h.stateDir, onBranch), null)
  assert.equal(runtime.standsNarrowed(branch.id), false, 'the branch does not take the mark of its source')
  assert.deepEqual(allowOf(h.host.registry.get(runtime.info.id, branch.id)!.live!), { value: 'ask', refused: undefined })
})

test('through the host: the handle of a branch is told that limits are stored for it before anything is asked of its agent', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-fork-'))
  const source = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: source.id, grant: { ...NO_LIMITS, write: [work] } })
  const said: string[] = []
  const forkSession = h.runtime.forkSession.bind(h.runtime)
  t.mock.method(h.runtime, 'forkSession', async (...args: Parameters<FakeRuntime['forkSession']>) => {
    const branch = await forkSession(...args)
    const setOption = branch.setOption.bind(branch)
    t.mock.method(branch, 'setOption', async (id: string, value: OptionValue) => { said.push(`${id}=${String(value)}`); return setOption(id, value) })
    branch.standNarrowed = (narrowed: boolean) => { said.push(`narrowed=${narrowed}/stored=${storedFor(h.stateDir, { runtime: FAKE_RUNTIME_ID, sessionId: branch.id }) !== null}`) }
    return branch
  })
  await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: source.id, options: { cwd: work, options: { [HOST_APPROVALS_OPTION_ID]: 'allow' } } })
  assert.equal(said[0], 'narrowed=true/stored=true', 'told first, with the limits stored: nothing the agent is asked comes before it')
  assert.ok(said.includes(`${HOST_APPROVALS_OPTION_ID}=ask`), 'and its agent is then asked to go back to asking, which it was on')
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

test('through the host: a conversation reopened with limits a person stored is told it is narrowed, and one with none is told it is not, though another conversation of the runtime is limited', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-reopen-'))
  const free = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const limited = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, grant: { ...NO_LIMITS, write: [work] } })
  assert.equal((await reopened(t, h, h.runtime, free, work)).narrowed, false, 'a conversation nothing limits is told so, though the runtime stores limits: what it was told before is not left to be inferred')
  assert.equal((await reopened(t, h, h.runtime, limited, work)).narrowed, true)
  // And what a person stored for it is what it is told, as often as it is opened.
  assert.equal((await reopened(t, h, h.runtime, limited, work)).narrowed, true)
})

test('through the host: a conversation with nothing stored anywhere in its runtime is told it is not narrowed when it is reopened', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-reopen-none-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  assert.equal((await reopened(t, h, h.runtime, chat, work)).narrowed, false)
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

test('through the host: limits a person stored that narrow nothing are no limits: the conversation is told it is not narrowed when it is reopened', async (t) => {
  const holds = new HoldFake()
  const h = await deskStoring(t, holds, { rows: [['hold-session-1', body({})]] })
  const work = await realpath(tempDir('grant-reopen-unnarrowed-'))
  const chat = await h.host.call('session/create', { runtime: holds.info.id, options: { cwd: work } })
  const view = await h.host.call('session/grant', { runtime: holds.info.id, sessionId: chat.id })
  assert.equal(view.pending, false)
  assert.equal(view.grant !== null && view.grant.level, 'any', 'a row is stored, and it narrows nothing')
  assert.equal((await reopened(t, h, holds, chat, work)).narrowed, false)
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

test('through the host: a Seat held only to the ceiling it was opened at is reopened as it was and is told it is not narrowed: no person stored a limit for it', async (t) => {
  const { h, chat, work } = await seated(t)
  const view = await h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  assert.equal(view.source, 'seat')
  assert.equal(view.grant?.level, 'read', 'it is held to limits of its own, which narrow')
  assert.equal((await reopened(t, h, h.runtime, chat, work)).narrowed, false, 'which are the Seat\'s, and the agent holds that ceiling its own way')
})

test('through the host: a Seat that carries a grant of its own is a conversation limits are stored for, and is told it is narrowed when it is reopened', async (t) => {
  const { h, chat, work } = await seated(t, { ...NO_LIMITS, level: 'read' })
  const view = await h.host.call('session/grant', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  assert.equal(view.source, 'seat')
  assert.equal(view.grant?.level, 'read')
  assert.equal((await reopened(t, h, h.runtime, chat, work)).narrowed, true)
})

test('through the host: a resume of a conversation that is already open hands its runtime what the desk stores for it, whether or not it stores limits, and never what the caller says', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-resume-open-'))
  const free = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const limited = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, grant: { ...NO_LIMITS, write: [work] } })
  for (const [chat, stored] of [[limited, true], [free, false]] as const) {
    h.runtime.lastResumeOptions = null
    await h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, options: { cwd: work, narrowed: !stored } as never })
    assert.ok(h.runtime.lastResumeOptions, 'the runtime was handed the reopening')
    assert.equal((h.runtime.lastResumeOptions as Partial<SessionOptions>).narrowed, stored, stored ? 'told that limits are stored' : 'told that none are, though the caller said otherwise')
  }
})

test('through the host: a resume that its agent does not coordinate hands its runtime what the desk stores too, said whether or not limits are stored', async (t) => {
  const runtime = new FakeRuntime()
  for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(runtime, verb, { value: undefined, configurable: true })
  const h = await start({}, undefined, runtime)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-resume-plain-'))
  const free = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const limited = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: limited.id, grant: { ...NO_LIMITS, write: [work] } })
  for (const [chat, stored] of [[limited, true], [free, false]] as const) {
    runtime.lastResumeOptions = null
    await h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, options: { cwd: work, narrowed: !stored } as never })
    assert.ok(runtime.lastResumeOptions, 'the runtime was handed the reopening')
    assert.equal((runtime.lastResumeOptions as Partial<SessionOptions>).narrowed, stored, stored ? 'told that limits are stored' : 'told that none are, though the caller said otherwise')
  }
})

test('through the host: a conversation the desk has no place for is held when it is opened, where another conversation of its runtime stores a limit, and told it is not narrowed once the desk has a place for it', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-resume-cold-'))
  const other = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: other.id, grant: { ...NO_LIMITS, write: [work] } })
  // A conversation of the agent's own, which the desk has never held.
  const cold = sessionId('cold-1')
  assert.equal(h.host.registry.get(FAKE_RUNTIME_ID, cold), undefined, 'the premise: the desk has no place for it')
  const calls: boolean[] = []
  const resumeSession = h.runtime.resumeSession.bind(h.runtime)
  t.mock.method(h.runtime, 'resumeSession', async (id: SessionId, options?: Partial<SessionOptions>) => {
    const live = await resumeSession(id, options)
    live.standNarrowed = (narrowed: boolean) => { calls.push(narrowed) }
    return live
  })
  h.runtime.lastResumeOptions = null
  await h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: cold, options: { cwd: work } })
  assert.equal((h.runtime.lastResumeOptions as Partial<SessionOptions> | null)?.narrowed, true, 'at the door it may lie under a limit the desk does not know of, and is held')
  assert.deepEqual(calls, [false], 'and once the desk has a place for it, it is told that nothing narrows it: the first reading is not what it stays at')
})

test('through the host: a conversation opened by name that the desk has no place for yet is stood narrowed only until it has one: the mark is not locked in by what is known at the door', async (t) => {
  const store = join(tempDir('grant-acp-cold-store-'), 'sessions.json')
  const env = { FAKE_ACP_STORE: store, FAKE_ACP_STORE_DRAFTS: '1' }
  const work = await realpath(tempDir('grant-acp-cold-'))
  // Another desk made the conversation; this one has never heard of it.
  const elsewhere = await start({}, undefined, peer(env) as unknown as FakeRuntime)
  const made = await elsewhere.host.call('session/create', { runtime: runtimeId('fake-acp'), options: { cwd: work } })
  await stop(elsewhere)
  const runtime = peer(env)
  const { h } = await deskOn(t, runtime)
  // Another conversation of this runtime stores a limit, so one the desk has no place for may lie under it, and is held until it has.
  const other = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: runtime.info.id, sessionId: other.id, grant: { ...NO_LIMITS, write: [work] } })
  const at = { runtime: runtime.info.id, sessionId: made.id }
  assert.equal(h.host.registry.get(at.runtime, at.sessionId), undefined, 'the premise: the desk has no place for it')
  const narrowing = t.mock.method(runtime, 'narrowSession')
  await h.host.call('session/resume', { ...at, options: { cwd: work } })
  const told = narrowing.mock.calls.filter((call) => call.arguments[0] === made.id).map((call) => call.arguments[1])
  assert.deepEqual(told, [true, false], 'held as it was opened, and then told nothing narrows it, as the desk has a place for it by then')
  assert.equal(runtime.standsNarrowed(made.id), false, 'the reading at the door is not what it stays at')
  const live = h.host.registry.get(at.runtime, at.sessionId)!.live!
  assert.deepEqual(allowOf(live), { value: 'ask', refused: undefined }, 'and Allow is open to choose')
  await turnAllowOn(h, at)
  assert.equal(allowOf(live).value, 'allow')
})

/**
 * What a runtime's `standsNarrowed` says of a conversation at the moment it hands the host its handle: said by the open itself, by
 * whichever way the desk reopens it, before the host holds anything. A runtime whose agent does not coordinate its reopenings is
 * one with neither verb, as the host's `session/resume` takes it. The open is kept from finishing for as long as `held` says, with
 * the handle handed over and nothing of the host's done with it yet.
 */
const atHandOver = (t: TestContext, runtime: AcpRuntime, coordinated: boolean, held: Promise<void> = Promise.resolve()) => {
  const seen = { marked: [] as boolean[] }
  const handed = (id: SessionId, live: AgentSession) => async (): Promise<AgentSession> => {
    seen.marked.push(runtime.standsNarrowed(id))
    await held
    return live
  }
  if (coordinated) {
    const begin = runtime.beginResumeAttempt.bind(runtime)
    t.mock.method(runtime, 'beginResumeAttempt', (id: SessionId, options: Partial<SessionOptions>, token: object) => {
      const attempt = begin(id, options, token)
      return { ...attempt, result: attempt.result.then((live) => handed(id, live)()) }
    })
    return seen
  }
  for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(runtime, verb, { value: undefined, configurable: true })
  const resumeSession = runtime.resumeSession.bind(runtime)
  t.mock.method(runtime, 'resumeSession', async (id: SessionId, options?: Partial<SessionOptions>) => handed(id, await resumeSession(id, options))())
  return seen
}

for (const coordinated of [true, false]) {
  const how = coordinated ? 'coordinates' : 'does not coordinate'

  test(`through the host: a conversation that stores limits is stood narrowed by the time its runtime hands the handle over, when its agent ${how} its reopenings`, async (t) => {
    const store = join(tempDir('grant-acp-plain-store-'), 'sessions.json')
    const env = { FAKE_ACP_STORE: store, FAKE_ACP_STORE_DRAFTS: '1' }
    const work = await realpath(tempDir('grant-acp-plain-'))
    const first = await start({}, undefined, peer(env) as unknown as FakeRuntime)
    const chat = await first.host.call('session/create', { runtime: runtimeId('fake-acp'), options: { cwd: work } })
    await first.host.call('session/grant/set', { runtime: runtimeId('fake-acp'), sessionId: chat.id, grant: { ...NO_LIMITS, write: [work] } })
    await halt(first)
    const runtime = peer(env)
    const seen = atHandOver(t, runtime, coordinated)
    const again = await deskAgain(t, first.stateDir, runtime)
    const at = { runtime: runtime.info.id, sessionId: chat.id }
    await again.host.call('session/resume', { ...at, options: { cwd: work } })
    assert.deepEqual(seen.marked, [true], 'the adapter stood it narrowed before the desk had the handle, not when the desk got round to holding it')
    assert.deepEqual(allowOf(again.host.registry.get(at.runtime, at.sessionId)!.live!), { value: 'ask', refused: HOST_APPROVALS_LIMITS_REFUSAL })
  })

  test(`through the host: a request that comes while an open conversation on Allow is being opened again, after limits were recorded for it by a writer that told nobody, is the person's: its agent ${how} its reopenings`, async (t) => {
    const store = join(tempDir('grant-acp-open-race-store-'), 'sessions.json')
    const work = await realpath(tempDir('grant-acp-open-race-'))
    const runtime = peer({ FAKE_ACP_STORE: store, FAKE_ACP_STORE_DRAFTS: '1' })
    let release!: () => void
    const seen = atHandOver(t, runtime, coordinated, new Promise<void>((resolve) => { release = resolve }))
    const { h } = await deskOn(t, runtime)
    const parent = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
    const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
    const above = { runtime: runtime.info.id, sessionId: parent.id }
    const at = { runtime: runtime.info.id, sessionId: chat.id }
    await h.host.call('session/grant/set', { ...above, grant: { ...NO_LIMITS, write: [work] } })
    await turnAllowOn(h, at)
    // Another writer records the conversation under the limited one. Nobody is told: the conversation is open, on Allow, and held.
    recordedUnder(h.stateDir, at, above)
    assert.equal(runtime.standsNarrowed(chat.id), false, 'the premise: the adapter has not been told')
    assert.equal(allowOf(h.host.registry.get(at.runtime, at.sessionId)!.live!).value, 'allow', 'the premise: it is on Allow')
    const requests = counting(runtime)
    const record = h.host.registry.get(at.runtime, at.sessionId)!
    // A turn is running, and will ask for something once the gate is opened.
    const gate = join(tempDir('grant-acp-open-race-gate-'), 'go')
    const request = turn(h, runtime, at, permission(SHELL, gate))
    await request.sent
    const resumed = h.host.call('session/resume', { ...at, options: { cwd: work } })
    await until(() => seen.marked.length === 1, 5_000, 'the open to have its handle')
    // The open has its handle and the desk has done nothing with it yet: the turn that is running asks.
    await writeFile(gate, 'go')
    await until(() => record.approvals.size === 1, 5_000, 'the request to reach the person')
    assert.equal(requests.count, 1, 'it was put to the desk: nothing answered it for the person')
    // The open is let finish, and the person answers: the agent is told what they said.
    release()
    await resumed
    assert.deepEqual(seen.marked, [true], 'the adapter stood it narrowed by the time its runtime handed the handle over')
    assert.deepEqual(allowOf(record.live!), { value: 'ask', refused: HOST_APPROVALS_LIMITS_REFUSAL })
    await h.host.call('approval/respond', { ...at, approvalId: [...record.approvals.values()][0]!.id, decision: { type: 'option', optionId: 'yes' } })
    assert.deepEqual(await request.done, [told('yes')], 'the agent was told what the person said')
  })
}

/**
 * An open whose runtime is kept from starting its part of it for as long as `held` says, so that what the desk worked out as the open
 * began is what the runtime is handed once the conversation may have changed under it. What the runtime stood the conversation on
 * when it handed the handle over is kept, and how many opens it was handed.
 */
const lateOpen = (t: TestContext, runtime: AcpRuntime, coordinated: boolean, held: Promise<void>) => {
  const seen = { begun: 0, marked: [] as boolean[] }
  const handed = (id: SessionId, live: AgentSession): AgentSession => { seen.marked.push(runtime.standsNarrowed(id)); return live }
  if (coordinated) {
    const begin = runtime.beginResumeAttempt.bind(runtime)
    t.mock.method(runtime, 'beginResumeAttempt', (id: SessionId, options: Partial<SessionOptions>, token: object): RuntimeResumeAttempt => {
      seen.begun += 1
      let attempt: RuntimeResumeAttempt | undefined
      const result = held.then(() => { attempt = begin(id, options, token); return attempt.result }).then((live) => handed(id, live))
      return {
        result,
        ownsHandle: (handle) => attempt?.ownsHandle?.(handle) === true,
        retire: async (state) => { await result.catch(() => undefined); await attempt?.retire(state) },
      }
    })
    return seen
  }
  for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(runtime, verb, { value: undefined, configurable: true })
  const resumeSession = runtime.resumeSession.bind(runtime)
  t.mock.method(runtime, 'resumeSession', async (id: SessionId, options?: Partial<SessionOptions>) => {
    seen.begun += 1
    await held
    return handed(id, await resumeSession(id, options))
  })
  return seen
}

for (const coordinated of [true, false]) {
  const how = coordinated ? 'coordinates' : 'does not coordinate'

  test(`through the host: a mark a set puts on a conversation that is open is not lifted by an open of it that worked out, before the set, that nothing narrows it: its agent ${how} its reopenings`, async (t) => {
    const store = join(tempDir('grant-acp-stale-open-store-'), 'sessions.json')
    const work = await realpath(tempDir('grant-acp-stale-open-'))
    const runtime = peer({ FAKE_ACP_STORE: store, FAKE_ACP_STORE_DRAFTS: '1' })
    let release!: () => void
    const seen = lateOpen(t, runtime, coordinated, new Promise<void>((resolve) => { release = resolve }))
    const { h } = await deskOn(t, runtime)
    const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
    const at = { runtime: runtime.info.id, sessionId: chat.id }
    assert.equal(storedFor(h.stateDir, at), null, 'the premise: nothing is stored, so the open works out that nothing narrows it')
    // The open begins and its runtime is kept from starting: what the desk worked out as it began is what the runtime will be handed.
    const resumed = h.host.call('session/resume', { ...at, options: { cwd: work } })
    try {
      await until(() => seen.begun === 1, 5_000, 'the open to be handed to its runtime')
      // Limits are set on the conversation meanwhile. It is open, so it is told, and stands narrowed.
      await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
      assert.equal(runtime.standsNarrowed(chat.id), true, 'the premise: the set stood it narrowed')
    } finally { release() }
    await resumed
    assert.deepEqual(seen.marked, [true], 'what the open worked out before the set is not what the conversation stands on: the runtime did not lift the mark')
    assert.equal(runtime.standsNarrowed(chat.id), true)
    assert.deepEqual(allowOf(h.host.registry.get(at.runtime, at.sessionId)!.live!), { value: 'ask', refused: HOST_APPROVALS_LIMITS_REFUSAL }, 'and Allow stays refused')
  })
}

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
const listening = (live: AgentSession, stateDir: string, at: At): { readonly narrowed: boolean; readonly stored: boolean }[] => {
  const calls: { readonly narrowed: boolean; readonly stored: boolean }[] = []
  live.standNarrowed = (narrowed: boolean) => { calls.push({ narrowed, stored: storedFor(stateDir, at) !== null }) }
  return calls
}

/** What every window is told, from here on, and the notices of one conversation among it: what a person is told of it when nothing else would. */
const listeningIn = (h: Harness): AgentEvent[] => {
  const told: AgentEvent[] = []
  h.host.addBroadcaster((message) => { if (message.method === 'event') told.push(message.params.event) })
  return told
}
const noticesIn = (told: readonly AgentEvent[], id: SessionId) =>
  told.flatMap((event) => event.type === 'notice' && event.sessionId === id ? [{ class: event.class, level: event.level, message: event.message }] : [])

test('through the host: the handle is told once, and only after the limits are stored', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const calls = listening(h.runtime.sessions.get(String(chat.id)) as FakeSession, h.stateDir, at)
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  assert.deepEqual(calls, [{ narrowed: true, stored: true }], 'told once, and what it was told of was already stored')
})

test('through the host: the handle is told they are not narrowing when limits are cleared, or set that narrow nothing', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-nothing-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const calls = listening(h.runtime.sessions.get(String(chat.id)) as FakeSession, h.stateDir, at)
  await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS } })
  await h.host.call('session/grant/set', { ...at, grant: null })
  // Said each time, as the desk decides it each time: a mark is never left to be worked out from what the handle was told before.
  assert.deepEqual(calls, [{ narrowed: false, stored: false }, { narrowed: false, stored: false }], 'told each time that nothing narrows it: limits that narrow nothing are stored as none')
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

test('through the host: a handle that cannot be told limits narrow its conversation is closed, as one that will not go back to asking is, and the walk goes on to every other that is open: setting the limits neither fails nor unstores them', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-closed-'))
  const parent = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  // Three conversations recorded under it, held by its limits with none of their own. The second cannot be told, and the desk walks the
  // conversations it has in the order it made them: so the one that fails comes before the one after it.
  const before = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const failing = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const after = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const atParent = { runtime: FAKE_RUNTIME_ID, sessionId: parent.id }
  const atBefore = { runtime: FAKE_RUNTIME_ID, sessionId: before.id }
  const atFailing = { runtime: FAKE_RUNTIME_ID, sessionId: failing.id }
  const atAfter = { runtime: FAKE_RUNTIME_ID, sessionId: after.id }
  for (const child of [atBefore, atFailing, atAfter]) recordedUnder(h.stateDir, child, atParent)
  const onParent = listening(h.runtime.sessions.get(String(parent.id)) as FakeSession, h.stateDir, atParent)
  const onBefore = listening(h.runtime.sessions.get(String(before.id)) as FakeSession, h.stateDir, atBefore)
  const onAfter = listening(h.runtime.sessions.get(String(after.id)) as FakeSession, h.stateDir, atAfter)
  const live: AgentSession = h.runtime.sessions.get(String(failing.id))!
  const said: boolean[] = []
  live.standNarrowed = (narrowed: boolean) => { said.push(narrowed); throw new Error('the agent could not be told') }
  const closed = t.mock.method(live, 'close')
  const told = listeningIn(h)
  const view = await h.host.call('session/grant/set', { ...atParent, grant: { ...NO_LIMITS, write: [work] } })
  assert.deepEqual(view.grant?.write, [work], 'what a person stored is stored, though a handle could not be told of it')
  assert.notEqual(storedFor(h.stateDir, atParent), null, 'and it stays stored')
  assert.deepEqual(said, [true], 'it was asked, and what it did not do is its own')
  await eventually(async () => (h.host.registry.get(FAKE_RUNTIME_ID, failing.id)?.live ?? null) === null, 'the handle that could not be told to be let go')
  assert.equal(closed.mock.callCount(), 1, 'it was closed, once: an agent that may answer for itself is not left running')
  assert.deepEqual(noticesIn(told, failing.id), [{ class: 'conversation', level: 'warning', message: LIMITS_AGENT_CANNOT_BE_TOLD }], 'the person is told in the conversation that was closed')
  for (const quiet of [parent, before, after]) assert.deepEqual(noticesIn(told, quiet.id), [], 'and in none that was told')
  assert.deepEqual(onParent, [{ narrowed: true, stored: true }])
  assert.deepEqual(onBefore, [{ narrowed: true, stored: false }])
  assert.deepEqual(onAfter, [{ narrowed: true, stored: false }], 'the one after the handle that failed was told too: one handle\'s failure does not stop the walk')
})

test('through the host: the handle of the conversation limits are set for is closed when it cannot be told of them, and setting them neither fails nor unstores them', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-throws-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const live: AgentSession = h.runtime.sessions.get(String(chat.id))!
  const said: boolean[] = []
  live.standNarrowed = (narrowed: boolean) => { said.push(narrowed); throw new Error('the agent could not be told') }
  const closed = t.mock.method(live, 'close')
  const told = listeningIn(h)
  const view = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
  assert.deepEqual(view.grant?.write, [work], 'what a person stored is stored, though the handle could not be told of it')
  assert.deepEqual(said, [true], 'it was asked, and its failure is the handle\'s own, not the set\'s')
  assert.notEqual(storedFor(h.stateDir, at), null, 'and it stays stored')
  await eventually(async () => (h.host.registry.get(FAKE_RUNTIME_ID, chat.id)?.live ?? null) === null, 'the handle that could not be told to be let go')
  assert.equal(closed.mock.callCount(), 1, 'closed, since an agent that was not stood down may still answer for the person')
  assert.deepEqual(noticesIn(told, chat.id), [{ class: 'conversation', level: 'warning', message: LIMITS_AGENT_CANNOT_BE_TOLD }],
    'and the person is told in the conversation: nothing waits on this close to fail with the reason, and a handle let go with no word is a conversation that stopped for nothing (final review M9)')
  await h.host.call('session/grant/set', { ...at, grant: null })
  assert.equal(storedFor(h.stateDir, at), null, 'and cleared as any are: there is no handle left to tell')
})

test('through the host: a Seat whose handle cannot be told it is narrowed is closed, and told so in the words for a Seat, which send nobody to Access to clear limits it cannot change', async (t) => {
  const { h, chat, work } = await seated(t, { ...NO_LIMITS, level: 'read' })
  const other = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const live: AgentSession = h.runtime.sessions.get(String(chat.id))!
  live.standNarrowed = () => { throw new Error('the agent could not be told') }
  const closed = t.mock.method(live, 'close')
  const told = listeningIn(h)
  // What is stored for another conversation walks every handle that is open: the Seat's is told it is narrowed, and cannot be.
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: other.id, grant: { ...NO_LIMITS, write: [work] } })
  await eventually(async () => (h.host.registry.get(FAKE_RUNTIME_ID, chat.id)?.live ?? null) === null, 'the handle of the Seat that could not be told to be let go')
  assert.equal(closed.mock.callCount(), 1)
  assert.deepEqual(noticesIn(told, chat.id), [{ class: 'conversation', level: 'warning', message: SEAT_LIMITS_AGENT_CANNOT_BE_TOLD }])
  assert.deepEqual(noticesIn(told, other.id), [])
})

test('through the host: a handle that cannot be told limits are gone is left open, and clearing them neither fails nor keeps them: standing down what limited it is not a reason to close it', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-lift-throws-'))
  const parent = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const failing = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const after = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const atParent = { runtime: FAKE_RUNTIME_ID, sessionId: parent.id }
  const atFailing = { runtime: FAKE_RUNTIME_ID, sessionId: failing.id }
  const atAfter = { runtime: FAKE_RUNTIME_ID, sessionId: after.id }
  for (const child of [atFailing, atAfter]) recordedUnder(h.stateDir, child, atParent)
  const onAfter = listening(h.runtime.sessions.get(String(after.id)) as FakeSession, h.stateDir, atAfter)
  const live: AgentSession = h.runtime.sessions.get(String(failing.id))!
  const said: boolean[] = []
  live.standNarrowed = (narrowed: boolean) => { said.push(narrowed); if (!narrowed) throw new Error('the agent could not be told') }
  const closed = t.mock.method(live, 'close')
  await h.host.call('session/grant/set', { ...atParent, grant: { ...NO_LIMITS, write: [work] } })
  await h.host.call('session/grant/set', { ...atParent, grant: null })
  assert.equal(storedFor(h.stateDir, atParent), null, 'what was stored is cleared, though a handle could not be told')
  assert.deepEqual(said, [true, false], 'it was asked each time')
  assert.deepEqual(onAfter, [{ narrowed: true, stored: false }, { narrowed: false, stored: false }], 'and the one after it was told both')
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.notEqual(h.host.registry.get(FAKE_RUNTIME_ID, failing.id)?.live ?? null, null, 'the handle is still open')
  assert.equal(closed.mock.callCount(), 0, 'and not closed: nothing narrows it any more')
})

for (const coordinated of [true, false]) {
  const how = coordinated ? 'coordinates' : 'does not coordinate'

  test(`through the host: a conversation that stores limits is not left open on a handle that cannot be told so as it is opened: the open fails with the reason, and the handle is closed: its agent ${how} its reopenings`, async (t) => {
    const runtime = approving()
    // An agent that does not coordinate its reopenings gives an open no coordinated attempt to be failed through, so what opened the handle
    // can only fail with the reason by waiting on the close of it.
    if (!coordinated) for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(runtime, verb, { value: undefined, configurable: true })
    const h = await start({}, undefined, runtime)
    t.after(() => stop(h))
    const work = await realpath(tempDir('grant-told-open-throws-'))
    const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
    const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
    await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, write: [work] } })
    await h.host.call('session/close', at)
    const resumeSession = h.runtime.resumeSession.bind(h.runtime)
    let closed: { readonly mock: { callCount(): number } } | undefined
    t.mock.method(h.runtime, 'resumeSession', async (id: SessionId, options?: Partial<SessionOptions>) => {
      const live = await resumeSession(id, options)
      live.standNarrowed = () => { throw new Error('the agent could not be told') }
      closed = t.mock.method(live, 'close')
      return live
    })
    const told = listeningIn(h)
    await assert.rejects(h.host.call('session/resume', { ...at, options: { cwd: work } }), (error) => error instanceof Error && error.message === LIMITS_AGENT_CANNOT_BE_TOLD)
    assert.ok(closed && closed.mock.callCount() >= 1, 'the handle was closed')
    assert.equal(h.host.registry.get(FAKE_RUNTIME_ID, chat.id)?.live ?? null, null, 'and the conversation is not left running on it')
    assert.deepEqual(noticesIn(told, chat.id), [], 'what opened it fails with the reason, which is not said again in the conversation')
  })
}

// ---------------------------------------------------------------------------------------------------- limits stored by anything but a person's own set

test('through the host: limits a restore stores over a conversation that is on Allow stand it narrowed at once, though an earlier set is still being held on it: a request that arrives meanwhile is the person\'s', async (t) => {
  const { h, runtime } = await deskOn(t)
  const work = await realpath(tempDir('grant-acp-restore-'))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const record = h.host.registry.get(runtime.info.id, chat.id)!
  const live = record.live!
  const requests = counting(runtime)
  await turnAllowOn(h, at)
  // A set is being held on this handle, and its agent has not yet answered the turn back to asking: nothing else is held on the
  // handle until it has, and until then the conversation is on Allow, answering for itself.
  let reached = false
  let release = () => {}
  const answer = new Promise<void>((resolve) => { release = resolve })
  const setOption = live.setOption.bind(live)
  t.mock.method(live, 'setOption', async (id: string, value: OptionValue) => {
    if (id === HOST_APPROVALS_OPTION_ID && value === 'ask') { reached = true; await answer }
    return setOption(id, value)
  })
  const setting = h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  setting.catch(() => {})
  try {
    await until(() => reached, 5_000, 'the desk to be turning the conversation back to asking')
    assert.equal(allowOf(live).value, 'allow', 'the premise: it is on Allow, answering for itself')
    // A backup restores limits for it meanwhile.
    const listed = [{ runtime: String(runtime.info.id), id: String(chat.id), grant: { grant: { ...NO_LIMITS, write: [work] }, source: 'person' } }]
    await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
    assert.equal(runtime.standsNarrowed(chat.id), true, 'it was told as the limits were stored, not when the hold behind the earlier set could be run')
    assert.deepEqual(allowOf(live), { value: 'ask', refused: HOST_APPROVALS_LIMITS_REFUSAL })
    // The request that arrives meanwhile is the person's, and nothing answers for them.
    const request = turn(h, runtime, at, permission(SHELL))
    await request.sent
    await until(() => record.approvals.size === 1, 5_000, 'the request to reach the person')
    assert.equal(requests.count, 1, 'it was put to the desk')
    await h.host.call('approval/respond', { ...at, approvalId: [...record.approvals.values()][0]!.id, decision: { type: 'option', optionId: 'yes' } })
    assert.deepEqual(await request.done, [told('yes')])
  } finally { release() }
  await setting
  assert.equal(runtime.standsNarrowed(chat.id), true, 'and the set that was waiting ends as the limits stand')
})

test('through the host: a conversation recorded under another is stood narrowed when that one is given limits, though it has no row of its own, and it is lifted when they are cleared', async (t) => {
  const { h, runtime } = await deskOn(t)
  const work = await realpath(tempDir('grant-acp-edge-'))
  const parent = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const child = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: work } })
  const atParent = { runtime: runtime.info.id, sessionId: parent.id }
  const atChild = { runtime: runtime.info.id, sessionId: child.id }
  const record = h.host.registry.get(runtime.info.id, child.id)!
  const live = record.live!
  const requests = counting(runtime)
  // The child was recorded under the parent before it was opened as a conversation of its own.
  recordedUnder(h.stateDir, atChild, atParent)
  await turnAllowOn(h, atChild)
  assert.equal(allowOf(live).value, 'allow', 'the premise: nothing limits the parent yet, so the child is on Allow')
  assert.equal(runtime.standsNarrowed(child.id), false)

  await h.host.call('session/grant/set', { ...atParent, grant: { ...NO_LIMITS, write: [work] } })
  assert.equal(storedFor(h.stateDir, atChild), null, 'the premise: nothing is stored for the child itself')
  assert.equal(runtime.standsNarrowed(child.id), true, 'it was told, though only what it is recorded under was given limits')
  assert.deepEqual(allowOf(live), { value: 'ask', refused: HOST_APPROVALS_LIMITS_REFUSAL }, 'and its Allow is back to asking')
  await eventually(async () => (await savedApprovals(h.stateDir, child.id)) === 'ask', 'the choice to be remembered as asking, so that a reopen does not bring Allow back')
  const request = turn(h, runtime, atChild, permission(SHELL))
  await request.sent
  await until(() => record.approvals.size === 1, 5_000, 'the request to reach the person')
  assert.equal(requests.count, 1, 'the child\'s next request is the person\'s')
  await h.host.call('approval/respond', { ...atChild, approvalId: [...record.approvals.values()][0]!.id, decision: { type: 'option', optionId: 'yes' } })
  await request.done

  // Limits of its own that are then cleared leave it held by the one it is recorded under: they were never what held it.
  await h.host.call('session/grant/set', { ...atChild, grant: { ...NO_LIMITS, write: [work] } })
  await h.host.call('session/grant/set', { ...atChild, grant: null })
  assert.equal(runtime.standsNarrowed(child.id), true, 'cleared of its own limits, it is still held by its parent\'s')
  assert.deepEqual(allowOf(live), { value: 'ask', refused: HOST_APPROVALS_LIMITS_REFUSAL })

  // The parent's limits are cleared: nothing narrows the child any more, and it is told so, though it holds none of its own.
  await h.host.call('session/grant/set', { ...atParent, grant: null })
  assert.equal(runtime.standsNarrowed(child.id), false, 'told that nothing narrows it')
  assert.deepEqual(allowOf(live), { value: 'ask', refused: undefined }, 'Allow is open to choose, and is not on')
  await turnAllowOn(h, atChild)
  assert.equal(allowOf(live).value, 'allow')
})

test('through the host: limits a backup restores for a conversation stand narrowed the open conversations recorded under it', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-restore-'))
  const child = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const atChild = { runtime: FAKE_RUNTIME_ID, sessionId: child.id }
  const parent = { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('parent-1') }
  recordedUnder(h.stateDir, atChild, parent)
  const calls = listening(h.runtime.sessions.get(String(child.id)) as FakeSession, h.stateDir, atChild)
  const listed = [{ runtime: String(FAKE_RUNTIME_ID), id: 'parent-1', grant: { grant: { ...NO_LIMITS, write: [work] }, source: 'person' } }]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  assert.deepEqual(calls, [{ narrowed: true, stored: false }], 'told once, with nothing stored for it: what it is recorded under was given limits')
})

test('through the host: a restore that stores limits over a conversation whose handle cannot be told it is narrowed closes it, and tells the person in the conversation once, though two things try to tell it (final review M9)', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-restore-closed-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const live: AgentSession = h.runtime.sessions.get(String(chat.id))!
  const said: boolean[] = []
  live.standNarrowed = (narrowed: boolean) => { said.push(narrowed); throw new Error('the agent could not be told') }
  const told = listeningIn(h)
  // The restore holds what it wrote on the handle, which tells it, and then tells every conversation that is open what is stored for
  // it, which tells it again: it is closed by whichever comes first, and the person is not told twice of one handle.
  const listed = [{ runtime: String(FAKE_RUNTIME_ID), id: String(chat.id), grant: { grant: { ...NO_LIMITS, write: [work] }, source: 'person' } }]
  await h.host.call('backup/import', { backup: listing(await h.host.call('backup/export', {}), listed) })
  await eventually(async () => (h.host.registry.get(FAKE_RUNTIME_ID, chat.id)?.live ?? null) === null, 'the handle that could not be told to be let go')
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.ok(said.length >= 2, 'the premise: it was asked more than once')
  assert.notEqual(storedFor(h.stateDir, at), null, 'and what was restored stays stored')
  assert.deepEqual(noticesIn(told, chat.id), [{ class: 'conversation', level: 'warning', message: LIMITS_AGENT_CANNOT_BE_TOLD }], 'the person is told once')
})

test('through the host: a conversation that comes back recorded under a limited conversation, on Allow remembered, is asking again before anything is said of it', async (t) => {
  const stateDir = tempDir('grant-allow-edge-restart-')
  const work = await realpath(tempDir('grant-allow-edge-restart-work-'))
  const first = await start({}, stateDir, approving())
  const chat = await first.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await turnAllowOn(first, { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  await halt(first)
  // While the desk is down, the conversation is recorded under another, which stores limits, as a restored list leaves them.
  const db = openSessionDatabase(join(stateDir, 'sessions.sqlite'))
  try {
    db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(FAKE_RUNTIME_ID, String(chat.id), FAKE_RUNTIME_ID, 'parent-1')
    db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(FAKE_RUNTIME_ID, 'parent-1', body({ write: [work] }), 'person', 0)
  } finally { db.close() }
  const second = await start({}, stateDir, approving())
  t.after(() => stop(second))
  const resumed = await second.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  assert.equal(storedFor(stateDir, { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }), null, 'the premise: nothing is stored for it itself')
  assert.equal((second.runtime.lastResumeOptions as Partial<SessionOptions> | null)?.narrowed, true, 'its agent was told when it was opened that what it is recorded under limits it, though nothing is stored for it')
  assert.equal(allowOf(second.runtime.sessions.get(String(chat.id))!).value, 'ask', 'the agent is asking: what limits it is what it is recorded under')
  assert.equal(findOption(resumed.options ?? [], HOST_APPROVALS_OPTION_ID)?.currentValue, 'ask', 'and so is what the window is handed')
})

test('through the host: a conversation whose place cannot be read when limits are set is stood narrowed: the desk never stands down what it could not read', async (t) => {
  const h = await start({}, undefined, approving())
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-told-unread-'))
  const parent = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const other = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const atOther = { runtime: FAKE_RUNTIME_ID, sessionId: other.id }
  const calls = listening(h.runtime.sessions.get(String(other.id)) as FakeSession, h.stateDir, atOther)
  // What the desk holds of this one cannot be read while the limits are set.
  const get = h.host.registry.get.bind(h.host.registry)
  const reading = t.mock.method(h.host.registry, 'get', (runtime: RuntimeId, id: SessionId) => {
    if (String(id) === String(other.id)) throw new Error('the desk could not read what it holds of this conversation')
    return get(runtime, id)
  })
  const view = await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: parent.id, grant: { ...NO_LIMITS, write: [work] } })
  reading.mock.restore()
  assert.deepEqual(view.grant?.write, [work], 'the set is not undone for it: what was asked of the person is stored')
  assert.deepEqual(calls, [{ narrowed: true, stored: false }], 'and the one that could not be read is held, never stood down')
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
