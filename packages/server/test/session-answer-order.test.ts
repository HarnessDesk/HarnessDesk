import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import {
  itemId, mergeRead, reduceSession, sessionId, turnId,
  type AgentEvent, type AgentSession, type HostMethodName, type Session, type SessionId, type SessionOptions, type TurnId,
} from '@harnessdesk/protocol'

import { writeAgent } from './fixtures/evidence-desk.js'
import { FAKE_RUNTIME_ID, FakeRuntime, type FakeSession } from './fixtures/fake-runtime.js'
import { Client, start, stop, until, type Harness } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * A person opens a conversation while it is answering.
 *
 * The host has things to look up before it can answer: the folder on disk,
 * whether the desk's tools work there, the limits it is held to. The agent does
 * not wait for that. Every piece it writes meanwhile is pushed to the window
 * first, so an answer whose body was taken before the wait is older than what
 * the window shows, and the window takes an answer's text over its own: words
 * went missing in the middle, and stayed missing with an agent that never sends
 * its text whole.
 */

const runtime = FAKE_RUNTIME_ID

/** Writes one piece on every turn of the event loop, through whatever the host is waiting for. */
class Writer {
  readonly pieces: string[] = []
  #on = true
  constructor(private readonly agent: FakeRuntime, private readonly at: { readonly sessionId: SessionId; readonly turnId: TurnId; readonly itemId: ReturnType<typeof itemId> }) {
    const next = (): void => {
      if (!this.#on) return
      const text = `${this.pieces.length} `
      this.pieces.push(text)
      this.agent.emit({ type: 'item/delta', ...this.at, delta: { kind: 'assistantText', text } })
      setImmediate(next)
    }
    setImmediate(next)
  }
  stop(): void { this.#on = false }
}

/** The agent's own first turn in a conversation, which it starts and writes in without being asked. */
const writeIn = (agent: FakeRuntime, id: SessionId, turn = turnId('own')): Writer => {
  const item = itemId(`${turn}-reply`)
  agent.emit({ type: 'turn/started', sessionId: id, turn: { id: turn, status: 'inProgress', items: [] } })
  agent.emit({ type: 'item/started', sessionId: id, turnId: turn, item: { id: item, type: 'assistantMessage', text: '' } })
  return new Writer(agent, { sessionId: id, turnId: turn, itemId: item })
}

/** An agent whose new conversations begin to write at once, as a review does. */
class EagerRuntime extends FakeRuntime {
  eager = false
  readonly writers: Writer[] = []
  override async createSession(options: SessionOptions): Promise<AgentSession> {
    const session = await super.createSession(options)
    if (this.eager) this.writers.push(writeIn(this, session.id))
    return session
  }
}

/**
 * The conversation as a window holds it: every message in the order it came,
 * events folded in and the answer merged over them, as the window's store does.
 */
const shown = (client: Client, id: SessionId, answer: unknown): Session => {
  let held: Session | undefined
  const take = (body: Session): void => { held = held ? mergeRead(held, body) : body }
  for (const message of client.notifications) {
    if ('ok' in message) {
      if (message.ok && message.result === answer) take(answer as Session)
      continue
    }
    if (message.method === 'sync') {
      const body = message.params.sessions.find(one => one.id === id)
      if (body) held = body
    }
    if (message.method !== 'event') continue
    const event: AgentEvent = message.params.event
    if (event.type === 'session/started') { if (event.session.id === id) take(event.session) }
    else if (held) held = reduceSession(held, event)
  }
  assert.ok(held, 'the window holds the conversation')
  return held
}

const textOf = (session: Session, turn: string): string =>
  (session.turns.find(one => one.id === turn)?.items ?? []).flatMap(item => item.type === 'assistantMessage' ? [item.text] : []).join('')

const desk = async (t: TestContext, agent = new EagerRuntime()): Promise<Harness & { readonly runtime: FakeRuntime; readonly work: string; readonly agent: EagerRuntime }> => {
  const harness = await start({}, undefined, agent)
  t.after(async () => { for (const writer of agent.writers) writer.stop(); await stop(harness) })
  const work = tempDir('hd-answer-order-')
  await harness.host.call('workspace/open', { path: work })
  return { ...harness, work, agent }
}

/** Asks while the agent writes, lets it write a little past the answer, and says what the window then shows. */
const ask = async (client: Client, method: HostMethodName, params: unknown, writer: () => Writer): Promise<{ answer: Session; pieces: readonly string[] }> => {
  const answer = await client.call(method, params) as Session
  const before = writer().pieces.length
  await until(() => writer().pieces.length > before + 3, 5_000, 'the agent to go on writing')
  writer().stop()
  const { pieces } = writer()
  const last = pieces.at(-1)
  await until(() => client.events.some(event => event.type === 'item/delta' && event.delta.kind === 'assistantText' && event.delta.text === last), 5_000, 'the last piece')
  return { answer, pieces }
}

for (const [how, coordinated] of [['', true], [', for an agent whose opens the host does not coordinate', false]] as const) {
  test(`opening a conversation while it answers loses none of its words${how}`, async t => {
    const d = await desk(t)
    if (!coordinated) Object.assign(d.agent, { resumeOwner: undefined, beginResumeAttempt: undefined })
    const chat = await d.host.call('session/create', { runtime, options: { cwd: d.work } })
    await d.host.call('turn/send', { runtime, sessionId: chat.id, input: [{ type: 'text', text: 'Hello' }] })
    const window = await Client.connect(d.server)
    t.after(() => window.close())
    const writer = new Writer(d.agent, { sessionId: chat.id, turnId: turnId('fake-turn-1'), itemId: itemId('a-1') })
    t.after(() => writer.stop())

    const { answer, pieces } = await ask(window, 'session/resume', { runtime, sessionId: chat.id }, () => writer)

    assert.equal(textOf(shown(window, chat.id, answer), 'fake-turn-1'), `echo: Hello${pieces.join('')}`)
    // An agent that says only that its turn is over leaves the window with what it holds.
    ;(d.agent.sessions.get(chat.id) as FakeSession).finish()
    await window.until(() => window.events.some(event => event.type === 'turn/completed'), 5_000, 'the end of the turn')
    assert.equal(textOf(shown(window, chat.id, answer), 'fake-turn-1'), `echo: Hello${pieces.join('')}`)
  })
}

test('reading a conversation while it answers loses none of its words', async t => {
  const d = await desk(t)
  const chat = await d.host.call('session/create', { runtime, options: { cwd: d.work } })
  await d.host.call('turn/send', { runtime, sessionId: chat.id, input: [{ type: 'text', text: 'Hello' }] })
  const window = await Client.connect(d.server)
  t.after(() => window.close())
  const writer = new Writer(d.agent, { sessionId: chat.id, turnId: turnId('fake-turn-1'), itemId: itemId('a-1') })
  t.after(() => writer.stop())
  const { answer, pieces } = await ask(window, 'session/read', { runtime, sessionId: chat.id }, () => writer)
  assert.equal(textOf(shown(window, chat.id, answer), 'fake-turn-1'), `echo: Hello${pieces.join('')}`)
})

test('a new conversation that writes while the host looks at its folder loses none of its words', async t => {
  const agent = new EagerRuntime({ capabilities: { pluginTools: true } })
  // Whether the desk's tools work in a folder is read from the disk.
  Object.assign(agent, { pluginToolsAvailableAt: async () => { await new Promise(resolve => setTimeout(resolve, 30)); return true } })
  const d = await desk(t, agent)
  const window = await Client.connect(d.server)
  t.after(() => window.close())
  agent.eager = true
  const { answer, pieces } = await ask(window, 'session/create', { runtime, options: { cwd: d.work } }, () => agent.writers[0]!)
  assert.equal(textOf(shown(window, answer.id, answer), 'own'), pieces.join(''))
})

// Putting a body away waits for no file today, so no piece can come in between; this is red the day it does.
test('reading a closed conversation loses none of the words that arrive while its messages are put away', async t => {
  const d = await desk(t)
  const id = sessionId('closed'), turn = turnId('done'), item = itemId('done-reply')
  d.agent.minted.set(id, d.work)
  d.agent.stored.set(id, [{ id: turn, status: 'completed', items: [{ id: item, type: 'assistantMessage', text: 'Start ' }] }])
  const window = await Client.connect(d.server)
  t.after(() => window.close())
  // The last fold of the read is where the host begins to put the body away.
  let writer: Writer | undefined
  t.after(() => writer?.stop())
  const upsert = d.host.registry.upsert.bind(d.host.registry)
  d.host.registry.upsert = (session, live) => {
    const record = upsert(session, live)
    if (session.id === id) writer ??= new Writer(d.agent, { sessionId: id, turnId: turn, itemId: item })
    return record
  }
  const { answer, pieces } = await ask(window, 'session/read', { runtime, sessionId: id }, () => writer!)
  // The window did not hold it before: what the answer carries, and every piece after it.
  assert.equal(textOf(shown(window, id, answer), 'done'), `Start ${pieces.join('')}`)
})

test('agent/seat hands back a conversation that is already writing with every word', async t => {
  const d = await desk(t)
  await writeAgent(d.stateDir)
  const window = await Client.connect(d.server)
  t.after(() => window.close())
  d.agent.eager = true
  const { answer, pieces } = await ask(window, 'agent/seat', { id: 'scout', cwd: d.work, project: d.work }, () => d.agent.writers[0]!)
  assert.equal(textOf(shown(window, answer.id, answer), 'own'), pieces.join(''))
})

for (const [method, more] of [['session/fork', {}], ['session/review', { target: { type: 'uncommitted', delivery: 'detached' } }]] as const) {
  test(`${method} hands back a conversation that is already writing with every word`, async t => {
    const d = await desk(t)
    const chat = await d.host.call('session/create', { runtime, options: { cwd: d.work } })
    const window = await Client.connect(d.server)
    t.after(() => window.close())
    d.agent.eager = true
    const { answer, pieces } = await ask(window, method, { runtime, sessionId: chat.id, ...more }, () => d.agent.writers[0]!)
    assert.notEqual(answer.id, chat.id)
    assert.equal(textOf(shown(window, answer.id, answer), 'own'), pieces.join(''))
  })
}
