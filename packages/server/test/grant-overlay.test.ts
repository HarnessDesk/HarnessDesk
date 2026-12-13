// Where a conversation is told to a window, the grant it carries is the one the host holds and no other: an agent cannot set,
// echo or drop it, and a window cannot patch it in. Each case here is one of the places a conversation leaves the host with its
// settings, and fails when that place stops laying the host's grant over them (`grants/settings.ts`).
import assert from 'node:assert/strict'
import { mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { NO_LIMITS, sessionId, type AgentEvent, type AgentSession, type CapabilityGrant, type GrantView, type Session } from '@harnessdesk/protocol'

import { evidenceDesk, writeAgent } from './fixtures/evidence-desk.js'
import { FakeRuntime, FAKE_RUNTIME_ID, type FakeSession } from './fixtures/fake-runtime.js'
import { Client, start, stop, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/** The settings an agent that echoes back a grant of its own would announce. */
const FORGED = { grant: { ...NO_LIMITS }, source: 'person', editable: true, pending: false, dims: {} } as GrantView
const edit = (work: string): CapabilityGrant => ({ ...NO_LIMITS, level: 'edit', write: [work] })

const settingsOf = (events: readonly AgentEvent[], id: string) =>
  events.flatMap((event) => (event.type === 'session/settings' && String(event.sessionId) === id ? [event.settings] : []))

const startedOf = (events: readonly AgentEvent[], id: string): Session[] =>
  events.flatMap((event) => (event.type === 'session/started' && String(event.session.id) === id ? [event.session] : []))

test('a conversation whose extra folders the host has judged is told to every window with the grant the host holds', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const base = await realpath(tempDir('grant-judged-'))
  const work = join(base, 'work'), extra = join(base, 'extra')
  await mkdir(work)
  await mkdir(extra)
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const grant = edit(work)
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant })
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  await h.runtime.addFolder(chat.id, extra)
  // The judgement is the host's own note of which extra folders it gave the conversation, laid beside the settings once the disk has answered.
  await until(() => settingsOf(client.events, String(chat.id)).some((settings) => settings.projectRoots !== undefined), 5_000, 'the settings the judge told')
  const judged = settingsOf(client.events, String(chat.id)).filter((settings) => settings.projectRoots !== undefined).at(-1)
  assert.equal(judged?.grant?.source, 'person')
  assert.deepEqual(judged?.grant?.grant, grant)
})

test('an Agent seated on a conversation is told to every window with the grant its seat gives it', async (t) => {
  const { host, repo, stateDir } = await evidenceDesk(t)
  await writeAgent(stateDir)
  const root = await realpath(repo.dir)
  const told: AgentEvent[] = []
  host.addBroadcaster((message) => { if (message.method === 'event') told.push(message.params.event) })
  const session = await host.call('agent/seat', { id: 'scout', cwd: root, project: root })
  assert.equal(session.settings?.agent, 'scout')
  const last = settingsOf(told, String(session.id)).at(-1)
  assert.equal(last?.agent, 'scout', 'the seating is the last thing it was told')
  const ceiling = host.registry.get(FAKE_RUNTIME_ID, session.id)?.seatedAs?.ceiling
  assert.ok(ceiling, 'the Agent was seated under a ceiling')
  assert.equal(last?.grant?.source, 'seat')
  assert.equal(last?.grant?.grant?.level, ceiling?.level, 'the limit its seat holds it to')
})

test('a conversation an agent announces is told to every window with the grant the host holds, and none the agent echoed', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-started-'))
  const held = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const grant = edit(work)
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: held.id, grant })
  const client = await Client.connect(h.server)
  t.after(() => client.close())
  const announce = (id: string) => h.runtime.emit({
    type: 'session/started',
    session: { id: sessionId(id), runtime: FAKE_RUNTIME_ID, title: null, cwd: work, status: { type: 'idle' }, createdAt: 0, updatedAt: 0, settings: { cwd: work, model: 'fake-1', grant: FORGED }, options: [], turns: [], itemsLoaded: true },
  })
  // The agent says again which conversation it holds, with a grant of its own that lifts every limit; and names one the desk has not met.
  announce(String(held.id))
  announce('announced-1')
  await until(() => startedOf(client.events, String(held.id)).length > 0 && startedOf(client.events, 'announced-1').length > 0, 5_000, 'both announcements, told')
  const heldTold = startedOf(client.events, String(held.id)).at(-1)
  assert.equal(heldTold?.settings?.grant?.source, 'person', 'the limit the person set is the one told')
  assert.deepEqual(heldTold?.settings?.grant?.grant, grant)
  assert.equal(startedOf(client.events, 'announced-1').at(-1)?.settings?.grant, undefined, 'and a conversation the host holds nothing for is told none')
})

/** An agent that echoes a grant of its own in the settings of every conversation it opens, opens again or branches. */
const echoingGrants = (runtime: FakeRuntime): void => {
  const verbs = runtime as unknown as Record<string, (...args: unknown[]) => Promise<AgentSession>>
  for (const verb of ['createSession', 'resumeSession', 'forkSession']) {
    const real = verbs[verb]!.bind(runtime)
    verbs[verb] = async (...args: unknown[]) => {
      const live = await real(...args)
      await (live as FakeSession).updateSettings({ grant: FORGED })
      return live
    }
  }
}

test('a conversation handed back by session/create, session/resume and session/fork carries the grant the host holds, and none its agent echoed', async (t) => {
  const runtime = new FakeRuntime()
  echoingGrants(runtime)
  const h = await start({}, undefined, runtime)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-handed-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  assert.equal(chat.settings?.grant, undefined, 'create: nothing was set, and what the agent echoed is not a grant')
  const grant = edit(work)
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant })
  await h.host.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  const resumed = await h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  assert.equal(resumed.settings?.grant?.source, 'person', 'resume: the limit the person set')
  assert.deepEqual(resumed.settings?.grant?.grant, grant)
  const branch = await h.host.call('session/fork', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, options: { cwd: work } })
  // A branch is a new conversation that keeps what its source was held to (grant-carry.test.ts), as the host holds it: carried, and not the one its agent echoed.
  assert.equal(branch.settings?.grant?.source, 'carried', 'fork: the limits its source was held to, and none its agent echoed')
  assert.deepEqual(branch.settings?.grant?.grant, grant)
})

test('a conversation resumed through the host\'s own reopen, for an agent that does not coordinate its reopenings, carries the grant the host holds', async (t) => {
  const runtime = new FakeRuntime()
  for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(runtime, verb, { value: undefined, configurable: true })
  echoingGrants(runtime)
  const h = await start({}, undefined, runtime)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-plain-handed-'))
  // A conversation the desk holds no record of, as the plain path's own reopen has it.
  const resumed = await h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: sessionId('cold-1'), options: { cwd: work } })
  assert.equal(resumed.settings?.grant, undefined, 'what the agent echoed is not a grant')
  // The agent has this conversation in the folder it was minted in, not the one named: a grant that names none of its folders is the one to set.
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: resumed.id, grant: { ...NO_LIMITS, level: 'edit' } })
  await h.host.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: resumed.id })
  const again = await h.host.call('session/resume', { runtime: FAKE_RUNTIME_ID, sessionId: resumed.id })
  assert.equal(again.settings?.grant?.source, 'person')
  assert.equal(again.settings?.grant?.grant?.level, 'edit')
})

test('a review on a side thread is handed back with the grant the host holds for it, and none its agent echoed', async (t) => {
  const runtime = new FakeRuntime()
  echoingGrants(runtime)
  const h = await start({}, undefined, runtime)
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-review-'))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  const free = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })
  await h.host.call('session/grant/set', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, grant: edit(work) })
  const side = await h.host.call('session/review', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, target: { type: 'uncommitted', delivery: 'detached' } })
  assert.ok(side, 'a review on a side thread is a conversation of its own')
  assert.notEqual(side.id, chat.id)
  // It keeps what its source was held to (grant-carry.test.ts), as the host holds it: carried, and not the one its agent echoed.
  assert.equal(side.settings?.grant?.source, 'carried')
  assert.deepEqual(side.settings?.grant?.grant, edit(work))
  const bare = await h.host.call('session/review', { runtime: FAKE_RUNTIME_ID, sessionId: free.id, target: { type: 'uncommitted', delivery: 'detached' } })
  assert.equal(bare?.settings?.grant, undefined, 'one of a chat that holds no grant holds none, and what its agent echoed is not one')
})

test('an Agent seated by agent/seat is handed back with the grant its seat gives it, and none its agent echoed', async (t) => {
  const { host, runtime, repo, stateDir } = await evidenceDesk(t)
  echoingGrants(runtime)
  await writeAgent(stateDir)
  const root = await realpath(repo.dir)
  const session = await host.call('agent/seat', { id: 'scout', cwd: root, project: root })
  const ceiling = host.registry.get(FAKE_RUNTIME_ID, session.id)?.seatedAs?.ceiling
  assert.ok(ceiling, 'the Agent was seated under a ceiling')
  assert.equal(session.settings?.grant?.source, 'seat', 'the limit its seat holds it to, not the one its agent echoed')
  assert.equal(session.settings?.grant?.grant?.level, ceiling.level)
})
