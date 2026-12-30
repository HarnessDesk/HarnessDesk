import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { CodexRuntime } from '@harnessdesk/adapter-codex'
import { NO_LIMITS, approvalId, itemId, sessionId, turnId, type AgentEvent, type GoalView, type HostToClient, type Page, type Session, type SessionSummary, type WireNotification } from '@harnessdesk/protocol'

import { Host } from '../src/host.js'
import { SessionIndex } from '../src/session-index.js'
import { ConversationSegments } from '../src/conversation-segments.js'
import { StateStore } from '../src/state.js'
import { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { Client, silent, start, stop, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

test('host-only history reports a live conversation idle after completion and active during a turn', async (t) => {
  const base = tempDir('hd-history-status-')
  const host = new Host({
    logger: silent,
    state: new StateStore(join(base, 'state.json')),
    builtinAgents: join(base, 'agents'),
    libraryHome: join(base, 'library'),
  })
  const runtime = new FakeRuntime()
  host.register(runtime)
  t.after(() => host.dispose())
  const live = new FakeSession(runtime, sessionId('finished-conversation'), { cwd: base, model: 'fake-1' }, {})
  runtime.emit({ type: 'session/started', session: live.snapshot() })
  const record = host.registry.upsert(live.snapshot(), live)
  const list = () => host.call('session/list', { runtime: runtime.info.id, cwd: base })
  const status = async () => {
    const page = await list()
    assert.equal(page.data.length, 1)
    assert.equal(page.data[0]!.id, live.id)
    return page.data[0]!.status
  }
  assert.equal(runtime.history.length, 0, 'the runtime page omits this conversation')

  await live.send([{ type: 'text', text: 'Finish the synthetic task' }])
  live.finish('Done')
  assert.equal(record.session.turns.at(-1)?.status, 'completed')
  assert.equal(record.running.size, 0)
  assert.equal(record.tasks.length, 0)
  assert.ok(record.live, 'opening the conversation retains its handle')
  assert.deepEqual(await status(), { type: 'idle' })

  await live.send([{ type: 'text', text: 'Start another synthetic task' }])
  assert.equal(record.running.size, 1)
  assert.deepEqual(await status(), { type: 'active' })
  live.finish('Done again')
  assert.deepEqual(await status(), { type: 'idle' })

  await host.call('session/close', { runtime: runtime.info.id, sessionId: live.id })
  assert.equal(record.live, null)
  assert.deepEqual(await status(), { type: 'notLoaded' })
})


const minute = 60_000

function quietClock() {
  let now = 1000
  let alarm: { at: number; fire: () => void } | undefined
  return {
    now: () => now,
    schedule: (delay: number, fire: () => void) => { alarm = { at: now + delay, fire }; return () => { alarm = undefined } },
    advance: (ms: number) => {
      const until = now + ms
      while (alarm && alarm.at <= until) {
        const { at, fire } = alarm
        now = Math.max(now, at)
        alarm = undefined
        fire()
      }
      now = until
    },
    armed: () => alarm !== undefined,
    sleep: (ms: number) => { now += ms },
  }
}

const quietTransitions = (messages: readonly HostToClient[], id: string) => messages.flatMap(message => {
  if (!('method' in message) || message.method !== 'session/quietChanged') return []
  return message.params.sessionId === id ? [message.params.quietSince] : []
})

test('quiet is projected into a fresh session read and the index until Keep waiting or Stop', async (t) => {
  const base = tempDir('hd-history-quiet-')
  const time = quietClock()
  const host = new Host({
    logger: silent,
    state: new StateStore(join(base, 'state.json')),
    builtinAgents: join(base, 'agents'),
    libraryHome: join(base, 'library'),
    quietRunClock: time,
  })
  const runtime = new FakeRuntime()
  host.register(runtime)
  t.after(() => host.dispose())
  await host.start()
  const live = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: base } })
  const at = { runtime: live.runtime, sessionId: live.id }
  const notifications: WireNotification[] = []
  host.addBroadcaster(event => notifications.push(event))
  const transitions = () => quietTransitions(notifications, live.id)
  const indexed = async () => (await host.call('session/index', {})).data.find(row => row.id === live.id)?.quietSince

  await host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Work on this fixture' }] })
  notifications.length = 0
  time.advance(5 * minute)
  assert.equal(await indexed(), 1000)
  assert.equal((await host.call('session/read', at)).quietSince, 1000)
  assert.deepEqual(transitions(), [1000])
  await host.call('session/keepWaiting', { ...at, quietSince: 1000 })
  assert.equal(await indexed(), undefined)
  assert.deepEqual(transitions(), [1000, null])

  const current = host.registry.get(at.runtime, at.sessionId)!.session.turns.at(-1)!
  runtime.emit({ type: 'turn/plan', sessionId: at.sessionId, turnId: current.id, steps: [] })
  time.advance(5 * minute)
  assert.equal(await indexed(), 1000 + 5 * minute)
  await host.call('turn/interrupt', at)
  assert.equal(await indexed(), undefined)
  assert.deepEqual(transitions(), [1000, null, 1000 + 5 * minute, null])
  assert.equal(time.armed(), false)
})

test('quiet-only changes leave the first index page and phone refresh feed alone', async (t) => {
  const time = quietClock()
  const rig = await start({ quietRunClock: time })
  t.after(() => stop(rig))
  const { host, runtime, stateDir } = rig
  const live = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: stateDir } })
  const at = { runtime: live.runtime, sessionId: live.id }
  await host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Work on this fixture' }] })
  await new Promise<void>(resolve => setImmediate(resolve))
  const pages = t.mock.method(SessionIndex.prototype, 'list')
  const messages: WireNotification[] = []
  host.addBroadcaster(event => messages.push(event))
  time.advance(5 * minute)
  await host.call('session/keepWaiting', { ...at, quietSince: 1000 })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(pages.mock.callCount(), 0)
  assert.equal(messages.some(message => message.method === 'session/indexChanged'), false)
  assert.deepEqual(quietTransitions(messages, live.id), [1000, null])
})

test('two connected windows on a Team seat receive one raw set and clear without adding it to personal history', async (t) => {
  const time = quietClock()
  const rig = await start({ quietRunClock: time })
  const writer = await Client.connect(rig.server)
  const reader = await Client.connect(rig.server)
  t.after(async () => { writer.close(); reader.close(); await stop(rig) })
  const { runtime, stateDir } = rig
  await writer.call('workspace/open', { path: stateDir })
  const { goal } = await writer.call('goal/create', { root: stateDir, sentence: 'Check quiet delivery' }) as GoalView
  const { id: card } = await writer.call('team/add', { room: goal.id, title: 'Review' }) as { id: number }
  const live = await writer.call('session/create', { runtime: runtime.info.id, options: { cwd: stateDir } }) as Session
  const at = { runtime: live.runtime, sessionId: live.id }
  await writer.call('goal/assign', { goal: goal.id, card, session: at })
  await writer.call('turn/send', { ...at, input: [{ type: 'text', text: 'Work on this fixture' }] })
  assert.equal((await reader.call('session/read', at) as Session).quietSince, undefined)
  time.advance(5 * minute)
  assert.equal((await reader.call('session/read', at) as Session).quietSince, 1000)
  assert.equal(rig.host.syncPayload().params.sessions.find(session => session.id === live.id)?.quietSince, 1000)
  const assertPersonalIndex = async () => {
    const page = await writer.call('session/index', {}) as Page<SessionSummary>
    assert.equal(page.data.some(row => row.id === live.id), false)
  }
  await assertPersonalIndex()
  await writer.call('session/keepWaiting', { ...at, quietSince: 1000 })
  assert.equal((await reader.call('session/read', at) as Session).quietSince, undefined)
  await assertPersonalIndex()
  for (const client of [writer, reader]) assert.deepEqual(quietTransitions(client.notifications, live.id), [1000, null])
})

test('a second reporter cannot take quiet activity from the first parent', async (t) => {
  const time = quietClock()
  const rig = await start({ quietRunClock: time })
  t.after(() => stop(rig))
  const { host, runtime, stateDir } = rig
  const create = () => host.call('session/create', { runtime: runtime.info.id, options: { cwd: stateDir } })
  const [first, second] = [await create(), await create()]
  const addr = (session: Session) => ({ runtime: session.runtime, sessionId: session.id })
  const send = (session: Session) => host.call('turn/send', { ...addr(session), input: [{ type: 'text', text: 'Work on this fixture' }] })
  const helper = sessionId('shared-helper')
  const report = (session: Session) => runtime.emit({ type: 'item/completed', sessionId: session.id,
    turnId: host.registry.get(session.runtime, session.id)!.session.turns.at(-1)!.id,
    item: { id: itemId('delegate'), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: helper, state: 'running' }] } })
  await send(first)
  report(first)
  time.advance(14 * minute)
  await send(second)
  await host.call('session/grant/set', { ...addr(second), grant: { ...NO_LIMITS, level: 'edit', write: [stateDir] } })
  const question = approvalId('helper-question')
  runtime.emit({ type: 'approval/requested', approval: { id: question, type: 'userInput', sessionId: helper,
    turnId: turnId('helper-turn'), requestedAt: time.now(), tool: 'ask', questions: [] } })
  report(second)
  const secondActivity = time.now()
  time.advance(30_000)
  report(second)
  runtime.emit({ type: 'turn/completed', sessionId: helper, turn: { id: turnId('helper-turn'), status: 'completed', items: [] } })
  runtime.emit({ type: 'approval/resolved', sessionId: helper, approvalId: question, resolution: { outcome: 'abandoned', reason: 'Answered' } })
  const firstActivity = time.now()
  time.advance(5 * minute)
  assert.equal((await host.call('session/read', addr(first))).quietSince, firstActivity)
  assert.equal((await host.call('session/read', addr(second))).quietSince, secondActivity)
})

test('a helper linked without a reported status still counts as running for the next parent turn', async (t) => {
  const time = quietClock()
  const rig = await start({ quietRunClock: time })
  t.after(() => stop(rig))
  const { host, runtime, stateDir } = rig
  const parent = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: stateDir } })
  const at = { runtime: parent.runtime, sessionId: parent.id }
  const send = () => host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Work on this fixture' }] })
  const helper = sessionId('early-helper')
  const helperTurn = { id: turnId('helper-turn'), status: 'inProgress', items: [] } as const
  runtime.emit({ type: 'turn/started', sessionId: helper, turn: helperTurn })
  await send()
  const live = runtime.sessions.get(parent.id)!
  runtime.emit({ type: 'item/completed', sessionId: parent.id, turnId: host.registry.get(parent.runtime, parent.id)!.session.turns.at(-1)!.id,
    item: { id: itemId('delegate'), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: helper, state: null }] } })
  live.finish('Done')
  await send()
  time.advance(5 * minute)
  assert.equal((await host.call('session/read', at)).quietSince, undefined)
  time.advance(10 * minute)
  assert.equal((await host.call('session/read', at)).quietSince, 1000)
})

test('desktop sockets see the parent Quiet transition without an unregistered helper ID', async (t) => {
  const time = quietClock()
  const rig = await start({ quietRunClock: time })
  const client = await Client.connect(rig.server)
  t.after(async () => { client.close(); await stop(rig) })
  const { host, runtime, stateDir } = rig
  const parent = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: stateDir } })
  const at = { runtime: parent.runtime, sessionId: parent.id }
  const helper = sessionId('unregistered-helper')
  await host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Work on this fixture' }] })
  runtime.emit({ type: 'item/completed', sessionId: parent.id, turnId: host.registry.get(parent.runtime, parent.id)!.session.turns.at(-1)!.id,
    item: { id: itemId('delegate'), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: helper, state: 'running' }] } })
  runtime.emit({ type: 'turn/started', sessionId: helper, turn: { id: turnId('helper-turn'), status: 'inProgress', items: [] } })
  time.advance(15 * minute)
  await client.call('session/read', at)
  assert.deepEqual(quietTransitions(client.notifications, helper), [])
  assert.deepEqual(quietTransitions(client.notifications, parent.id), [1000])
})

test('retiring a handle that closes silently ends its tasks before reopening', async (t) => {
  const time = quietClock()
  const rig = await start({ quietRunClock: time })
  t.after(() => stop(rig))
  const { host, runtime, stateDir } = rig
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: stateDir } })
  const at = { runtime: session.runtime, sessionId: session.id }
  const send = () => host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Work on this fixture' }] })
  const live = runtime.sessions.get(session.id)!
  await send()
  runtime.emit({ type: 'session/tasks', sessionId: session.id,
    tasks: [{ id: 'retired-job', kind: 'command', state: 'running', label: 'Build', stoppable: true }] })
  live.finish('Done')
  t.mock.method(live, 'close', async () => { runtime.sessions.delete(session.id) })
  await host.call('session/close', at)
  // What was cut short stays listed as stopped, so that the person can see it ended with its agent.
  assert.deepEqual(host.syncPayload().params.tasks.filter(entry => entry.sessionId === session.id)
    .flatMap(entry => entry.tasks.map(task => [task.id, task.state])), [['retired-job', 'stopped']])
  await host.call('session/resume', at)
  await send()
  time.advance(5 * minute)
  assert.equal((await host.call('session/read', at)).quietSince, 1000)
})

test('a due timer cannot send a Quiet change before the initial desktop sync', async (t) => {
  const time = quietClock()
  const rig = await start({ quietRunClock: time })
  t.after(() => stop(rig))
  const { host, runtime, stateDir } = rig
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: stateDir } })
  const at = { runtime: session.runtime, sessionId: session.id }
  await host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Work on this fixture' }] })
  time.sleep(5 * minute)
  const client = await Client.connect(rig.server)
  t.after(() => client.close())
  await client.call('session/read', at)
  const first = client.notifications[0]
  assert.equal(first && 'method' in first ? first.method : null, 'sync')
  time.advance(0)
  await client.call('session/read', at)
  assert.deepEqual(quietTransitions(client.notifications, session.id), [1000])
})

test('streaming helper activity does not query stored parent edges', async (t) => {
  const rig = await start({ quietRunClock: quietClock() })
  t.after(() => stop(rig))
  const { host, runtime, stateDir } = rig
  const parent = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: stateDir } })
  const at = { runtime: parent.runtime, sessionId: parent.id }
  await host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Work on this fixture' }] })
  const helper = sessionId('streaming-helper')
  const turn = host.registry.get(parent.runtime, parent.id)!.session.turns.at(-1)!.id
  runtime.emit({ type: 'item/completed', sessionId: parent.id, turnId: turn,
    item: { id: itemId('delegate'), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: helper, state: 'running' }] } })
  const lookup = t.mock.method(ConversationSegments.prototype, 'parentOf')
  const delta: AgentEvent = { type: 'item/delta', sessionId: helper, turnId: turnId('helper-turn'),
    itemId: itemId('text'), delta: { kind: 'assistantText', text: 'More' } }
  for (let i = 0; i < 20; i++) runtime.emit(delta)
  assert.equal(lookup.mock.callCount(), 0)
})

test('a mapped web search extends silence to fifteen minutes until it completes', async (t) => {
  const time = quietClock()
  const base = tempDir('hd-search-quiet-')
  const runtime = new CodexRuntime({
    binaryPath: fileURLToPath(new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url)),
    codexHome: base,
    env: { FAKE_CODEX_MODE: 'web-search' },
  })
  const rig = await start({ quietRunClock: time })
  t.after(() => stop(rig))
  const { host } = rig
  host.register(runtime)
  const events: WireNotification[] = []
  host.addBroadcaster(event => events.push(event))
  const live = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: base } })
  const at = { runtime: live.runtime, sessionId: live.id }
  const input = [{ type: 'text' as const, text: 'Search the fixture documentation' }]
  const searchIs = (type: 'item/started' | 'item/completed', status: string) => events.some(message => message.method === 'event' &&
    message.params.event.type === type && message.params.event.item.type === 'webSearch' && message.params.event.item.status === status)
  await host.call('turn/send', { ...at, input })
  await until(() => searchIs('item/started', 'inProgress'))
  time.advance(5 * minute)
  assert.equal((await host.call('session/read', at)).quietSince, undefined)
  time.advance(10 * minute)
  assert.equal((await host.call('session/read', at)).quietSince, 1000)
  await host.call('turn/steer', { ...at, input })
  await until(() => searchIs('item/completed', 'completed'))
  time.advance(5 * minute)
  assert.equal((await host.call('session/read', at)).quietSince, 1000 + 15 * minute)
})
