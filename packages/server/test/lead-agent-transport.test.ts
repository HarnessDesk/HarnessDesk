import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ManagerError, type ManagerCallResult, type ManagerFailure, type ManagerSession, type ManagerSessionOptions } from '@harnessdesk/protocol'
import { LEAD_DESK_STUB_PREFIX, leadToolDefinitions, parseLeadMessagesBody } from '@harnessdesk/lead'
import { LeadAgentTransport, type LeadAgentEvent, type LeadManagerChoice } from '../src/lead/agent-transport.js'

type Step = (session: Fake, text: string, signal: AbortSignal) => Promise<string>
/** One agent session that plays a script: a step for each turn it is given. */
class Fake implements ManagerSession {
  readonly model = 'scripted-model'
  ended: ManagerError | null = null
  closed = 0
  readonly heard: string[] = []
  readonly answers: ManagerCallResult[] = []
  #count = 0
  constructor(readonly options: ManagerSessionOptions, private readonly steps: Step[]) {}
  usage() { return { inputTokens: 100, cachedInputTokens: 40, outputTokens: 7 } }
  async turn(text: string, signal: AbortSignal) {
    this.heard.push(text)
    const step = this.steps.shift()
    if (!step) throw new ManagerError('failed', 'The script is over.')
    return { text: await step(this, text, signal) }
  }
  async call(tool: string, input: unknown = {}): Promise<ManagerCallResult> {
    const answer = await this.options.call({ id: `agent-${++this.#count}`, tool, input }, new AbortController().signal)
    this.answers.push(answer)
    return answer
  }
  async close() { this.closed++; this.ended ??= new ManagerError('stopped', 'Closed.') }
}
const say = (text: string): Step => async () => text
const fail = (failure: ManagerFailure): Step => async session => { throw session.ended = new ManagerError(failure, failure, failure === 'breach' ? 'commandExecution' : null) }

const text = (value: string) => ({ type: 'text' as const, text: value })
const user = (...content: object[]) => ({ role: 'user' as const, content }), assistant = (...content: object[]) => ({ role: 'assistant' as const, content })
const result = (id: string | undefined, content: string, failed = false) => ({ type: 'tool_result', tool_use_id: id, content, is_error: failed })
const body = (messages: object[], system = 'You manage.') => JSON.stringify({ model: 'synthetic', max_tokens: 1024, stream: false, system: [text(system)], messages, tools: leadToolDefinitions })

const rig = (scripts: Record<string, Step[][]>, options: { choose?: () => LeadManagerChoice; mayWork?: (agent: string) => boolean; spent?: (agent: string) => boolean; opening?: () => Promise<void>; idleMs?: number; replyMs?: number; now?: () => number } = {}) => {
  const sessions: Record<string, Fake[]> = Object.fromEntries(Object.keys(scripts).map(id => [id, []])), events: LeadAgentEvent[] = []
  const agents = Object.keys(scripts).map(id => ({ id, open: async (settings: ManagerSessionOptions) => {
    const steps = scripts[id]!.shift()
    if (!steps) throw new ManagerError('failed', 'No more sessions.')
    await options.opening?.()
    const session = new Fake(settings, steps)
    sessions[id]!.push(session)
    return session
  } }))
  const transport = new LeadAgentTransport({ choose: async () => options.choose?.() ?? { agents }, cwd: async () => '/desk/lead/room', report: event => events.push(event),
    ...(options.mayWork ? { mayWork: async agent => options.mayWork!(agent) } : {}), ...(options.spent ? { spent: options.spent } : {}), ...(options.now ? { now: options.now } : {}), ...(options.idleMs ? { idleMs: options.idleMs } : {}), ...(options.replyMs ? { replyMs: options.replyMs } : {}) })
  let count = 0
  const send = async (messages: object[], settings: { system?: string; signal?: AbortSignal } = {}) => {
    const response = await transport.send({ requestId: `request-${++count}`, origin: 'https://api.anthropic.com', path: '/v1/messages', method: 'POST', body: body(messages, settings.system), headers: {} as never,
      maxResponseBytes: 1_048_576, signal: settings.signal ?? new AbortController().signal })
    const value = JSON.parse(response.body) as { content?: { type: string; id?: string; name?: string; input?: unknown; text?: string }[]; stop_reason?: string; usage?: { input_tokens: number }; error?: { message: string } }
    return { ...response, value, content: value.content ?? [] }
  }
  return { transport, sessions, events, send, agents }
}
const kindOf = (kind: string) => (error: unknown) => (error as { leadTransport?: string }).leadTransport === kind

test('a reply comes from the agent, which is told the instructions once and given only the desk tools', async () => {
  const r = rig({ one: [[say('Hello.'), say('Still here.')]] })
  const first = await r.send([user(text('Hi'))])
  assert.equal(first.status, 200)
  assert.deepEqual(first.content, [text('Hello.')])
  assert.equal(first.value.stop_reason, 'end_turn')
  assert.ok(first.value.usage!.input_tokens > 0)
  const session = r.sessions['one']![0]!
  assert.match(session.options.instructions, /^You manage\./)
  assert.equal(session.options.cwd, '/desk/lead/room')
  assert.deepEqual(session.options.tools.map(tool => tool.name), leadToolDefinitions.map(tool => tool.name))
  assert.deepEqual(session.heard, ['Hi'])
  // The next request carries the whole conversation; the session hears only what is new.
  const second = await r.send([user(text('Hi')), assistant(text('Hello.')), user(text('Anything new?'))])
  assert.deepEqual(second.content, [text('Still here.')])
  assert.deepEqual(session.heard, ['Hi', 'Anything new?'])
  assert.equal(r.sessions['one']!.length, 1)
  await r.transport.reset()
  assert.deepEqual(r.events.map(event => event.type), ['opened', 'closed'])
})

test('a tool the agent calls is given to the Lead, and its answer goes back to the waiting call', async () => {
  const r = rig({ one: [[async session => {
    const [summary, started] = await Promise.all([session.call('desk_summary'), session.call('chat_start', { text: 'Fix it' })])
    return `${summary.ok}:${summary.text}|${started.ok}:${started.text}`
  }]] })
  const asked = await r.send([user(text('What is on?'))])
  assert.equal(asked.value.stop_reason, 'tool_use')
  assert.deepEqual(asked.content.map(block => [block.name, block.input]), [['desk_summary', {}], ['chat_start', { text: 'Fix it' }]], 'calls made together arrive together')
  // The desk's own reader takes the reply, so the ids are ones it accepts.
  const turns = [user(text('What is on?')), assistant(...asked.content)]
  parseLeadMessagesBody(body([...turns, user(result(asked.content[0]!.id, 'x'), result(asked.content[1]!.id, 'y'))]))
  const done = await r.send([...turns, user(result(asked.content[0]!.id, 'Two projects'),
    result(asked.content[1]!.id, 'refused', true), text('It is 3:40 PM.'))])
  assert.deepEqual(done.content, [text('true:Two projects|false:refused\n\n[from the desk]\nIt is 3:40 PM.')])
  assert.equal(r.sessions['one']![0]!.heard.length, 1, 'a result is an answer, not another turn')
})

test('a second round of calls within one turn is asked for in its own reply', async () => {
  const r = rig({ one: [[async session => { await session.call('desk_summary'); await session.call('chat_start', { text: 'Go' }); return 'Started.' }]] })
  const messages: object[] = [user(text('Start it'))], seen: string[] = []
  for (;;) {
    const reply = await r.send(messages)
    messages.push(assistant(...reply.content))
    if (reply.value.stop_reason === 'end_turn') break
    seen.push(...reply.content.map(block => block.name!))
    messages.push(user(...reply.content.map(block => result(block.id, 'ok'))))
  }
  assert.deepEqual(seen, ['desk_summary', 'chat_start'])
  assert.equal(r.sessions['one']!.length, 1)
})

test('a conversation the session does not know opens a new one from what the desk kept', async () => {
  const r = rig({ one: [[say('First.')], [say('Second.')], [say('Third.')]] })
  await r.send([user(text('One'))])
  // The desk summarised: the conversation now opens with other words.
  const kept = [user(text('Summary: the person asked One.')), assistant({ type: 'tool_use', id: 'toolu_old', name: 'desk_summary', input: {} }), user(result('toolu_old', 'Two projects')), assistant(text('Two.')), user(text('And now?'))]
  await r.send(kept)
  const [first, second] = r.sessions['one']!
  assert.equal(first!.closed, 1)
  const told = second!.heard[0]!
  for (const part of ['Summary: the person asked One.', '[you used desk_summary]', '[result: desk_summary]\nTwo projects', '[you]\nTwo.', 'This has just come in. Answer it:\n\nAnd now?']) assert.ok(told.includes(part), part)
  assert.ok(told.indexOf('</conversation>') < told.indexOf('And now?'), 'what just came in is outside the record')
  // Other instructions are another conversation too.
  await r.send([...kept, assistant(text('Second.')), user(text('Go on'))], { system: 'You manage differently.' })
  assert.match(r.sessions['one']![2]!.options.instructions, /^You manage differently\./)
})

test('a quiet reply the desk does not keep does not cost the session', async () => {
  const r = rig({ one: [[say('Hello.'), say('[quiet]'), say('Here.')]] })
  await r.send([user(text('Hi'))])
  const known = [user(text('Hi')), assistant(text('Hello.'))]
  await r.send([...known, user(text('A chat moved.'))])
  await r.send([...known, user(text('You there?'))])
  assert.deepEqual(r.sessions['one']!.map(session => session.heard), [['Hi', 'A chat moved.', 'You there?']])
})

test('a reply that was said but is missing from the conversation is not gone on from', async () => {
  const r = rig({ one: [[say('Hello.'), say('Something real.')], [say('Here.')]] })
  await r.send([user(text('Hi'))])
  const known = [user(text('Hi')), assistant(text('Hello.'))]
  await r.send([...known, user(text('A chat moved.'))])
  await r.send([...known, user(text('You there?'))])
  assert.equal(r.sessions['one']!.length, 2)
})

test('an agent that ran out hands over to the next one, with the conversation', async () => {
  const r = rig({ one: [[say('Hello.'), fail('limit')]], two: [[say('I have it.')]] })
  await r.send([user(text('Hi'))])
  const reply = await r.send([user(text('Hi')), assistant(text('Hello.')), user(text('Go on'))])
  assert.deepEqual(reply.content, [text('I have it.')])
  assert.ok(r.sessions['two']![0]!.heard[0]!.includes('[you]\nHello.'))
  assert.equal(r.transport.agent, 'two')
  assert.equal(r.transport.resting('one')?.failure, 'limit')
  assert.deepEqual(r.events.filter(event => event.type === 'opened').map(event => [event.agent, event.type === 'opened' && event.after]), [['one', null], ['two', 'limit']])
})

test('with every agent out, the send says so and when there is room again', async () => {
  const at = Date.now() + 3_600_000
  const r = rig({ one: [[fail('limit')]] })
  await assert.rejects(r.send([user(text('Hi'))]), kindOf('agent-limit'))
  const empty = rig({}, { choose: () => ({ agents: [], retryAt: at }) })
  await assert.rejects(empty.send([user(text('Hi'))]), (error: any) => error.leadTransport === 'agent-limit' && error.retryAt === at)
  await assert.rejects(rig({}).send([user(text('Hi'))]), kindOf('agent-missing'))
})

test('an agent that reaches past its tools is never asked again', async () => {
  const r = rig({ one: [[fail('breach')], [say('Trust me.')]] })
  await assert.rejects(r.send([user(text('Hi'))]), kindOf('agent-breach'))
  r.transport.forgive('one')
  await assert.rejects(r.send([user(text('Hi'))]), kindOf('agent-breach'), 'choosing it again does not lift it')
  assert.equal(r.sessions['one']!.length, 1)
  assert.deepEqual(r.events.find(event => event.type === 'failed'), { type: 'failed', agent: 'one', failure: 'breach', what: 'commandExecution', message: 'breach' })
})

test('a failed session is tried once more, then left alone for a while', async () => {
  let now = 1000
  const again = rig({ one: [[fail('failed')], [say('Back.')]] })
  assert.deepEqual((await again.send([user(text('Hi'))])).content, [text('Back.')])
  const r = rig({ one: [[fail('failed')], [fail('failed')], [say('Later.')]] }, { now: () => now })
  await assert.rejects(r.send([user(text('Hi'))]), kindOf('agent-failed'))
  assert.equal(r.sessions['one']!.length, 2)
  await assert.rejects(r.send([user(text('Hi'))]), kindOf('agent-failed'), 'nothing is started while it rests')
  assert.equal(r.sessions['one']!.length, 2)
  now += 5 * 60_000
  assert.deepEqual((await r.send([user(text('Hi'))])).content, [text('Later.')])
})

test('a busy service and a conversation too long are the answers the Lead already knows', async () => {
  const busy = await rig({ one: [[fail('busy')]] }).send([user(text('Hi'))])
  assert.deepEqual([busy.status, busy.processing, busy.retryAfter], [529, 'not-started', '5'])
  const long = await rig({ one: [[fail('too-long')]] }).send([user(text('Hi'))])
  assert.deepEqual([long.status, long.processing, long.value.error!.message], [400, 'not-started', 'prompt is too long'])
})

test('a tool, then a reply that said nothing, does not cost the session either', async () => {
  const looked: Step = async session => { await session.call('desk_summary'); return '[quiet]' }
  const r = rig({ one: [[looked, say('Here.')]] })
  const wake = user(text('A chat ended.')), used = await r.send([wake]), id = used.content[0]!.id
  const quiet = await r.send([wake, assistant(...used.content), user(result(id, 'Nothing.'), text('Desk clock.'))])
  assert.deepEqual(quiet.content, [text('[quiet]')])
  // The desk keeps the tool and its answer, and nothing of the reply that said nothing.
  for (const messages of [
    [wake, assistant(...used.content), user(result(id, 'Nothing.'), text('Desk clock.')), user(text('Hello?'))],
  ]) assert.deepEqual((await r.send(messages)).content, [text('Here.')])
  assert.equal(r.sessions['one']!.length, 1, 'one session heard it all')
  assert.deepEqual(r.sessions['one']![0]!.heard, ['A chat ended.', 'Hello?'], 'and no answer or word of the desk twice')
})

test('an agent that goes quiet is given up on; one that works is waited for', async () => {
  const hang: Step = (_session, _text, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new ManagerError('stopped', 'Stopped.'))))
  const r = rig({ one: [[hang], [hang]] }, { idleMs: 40 })
  await assert.rejects(r.send([user(text('Hi'))]), kindOf('agent-failed'))
  assert.deepEqual(r.sessions['one']!.map(session => session.closed), [1, 1])
  const busy: Step = async session => { for (let i = 0; i < 8; i++) { await new Promise(resolve => setTimeout(resolve, 20)); session.options.onActivity!() } return 'Done thinking.' }
  assert.deepEqual((await rig({ one: [[busy]] }, { idleMs: 60 }).send([user(text('Hi'))])).content, [text('Done thinking.')])
})

test('a stop ends the session and answers whatever it was waiting for', async () => {
  const r = rig({ one: [[async session => (await session.call('desk_summary')).text]] })
  const asked = await r.send([user(text('Hi'))])
  assert.equal(asked.value.stop_reason, 'tool_use')
  await r.transport.reset()
  assert.deepEqual(r.sessions['one']![0]!.answers, [{ ok: false, text: 'Stopped.' }])
  assert.equal(r.sessions['one']![0]!.closed, 1)
  const stop = new AbortController()
  const slow = rig({ one: [[(_session, _text, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new ManagerError('stopped', 'Stopped.'))))]] })
  const pending = slow.send([user(text('Hi'))], { signal: stop.signal })
  await new Promise(resolve => setTimeout(resolve, 20))
  stop.abort()
  await assert.rejects(pending, kindOf('agent-failed'))
  assert.equal(slow.sessions['one']![0]!.closed, 1)
})

test('results that are not the ones asked for never reach the agent', async () => {
  const r = rig({ one: [[async session => (await session.call('desk_summary')).text], [say('New.')]] })
  const asked = await r.send([user(text('Hi'))])
  // The desk ran the call, stored it, and lost the session's place: another conversation with the same opening.
  const other = { ...asked.content[0]!, id: 'toolu_elsewhere' }
  const reply = await r.send([user(text('Hi')), assistant(other), user(result('toolu_elsewhere', 'Two projects'))])
  assert.deepEqual(reply.content, [text('New.')])
  assert.deepEqual(r.sessions['one']![0]!.answers, [{ ok: false, text: 'Stopped.' }])
})

test('long prose is cut where the reader stops; an envelope is passed on whole', async () => {
  const r = rig({ one: [[say('a'.repeat(20_000)), say(`{"text":"${'b'.repeat(16_500)}"}`)]] })
  const long = await r.send([user(text('Hi'))])
  assert.equal(long.content[0]!.text!.length, 16_001)
  const whole = await r.send([user(text('Hi')), assistant(...long.content), user(text('More'))])
  assert.ok(whole.content[0]!.text!.endsWith('"}'))
})

test('a session is put down once its agent may not work, and hears nothing more', async () => {
  const allowed = new Set(['one', 'two'])
  const r = rig({ one: [[say('Hello.'), say('Never said.')]], two: [[say('I took over.')]] }, { mayWork: agent => allowed.has(agent), choose: () => ({ agents: r.agents.filter(agent => allowed.has(agent.id)), away: allowed.size < 2 }) })
  await r.send([user(text('Hi'))])
  allowed.delete('one')
  const next = [user(text('Hi')), assistant(text('Hello.')), user(text('A chat finished.'))]
  assert.deepEqual((await r.send(next)).content, [text('I took over.')])
  assert.deepEqual([r.sessions['one']![0]!.heard, r.sessions['one']![0]!.closed], [['Hi'], 1])
  allowed.delete('two')
  await assert.rejects(r.send([...next, assistant(text('I took over.')), user(text('Another one.'))]), kindOf('agent-away'))
  assert.equal(r.sessions['two']![0]!.heard.length, 1)
})

test('an agent that reaches past its tools while the desk works for it is never asked again', async () => {
  // It called a desk tool, and broke its limits before the answer came.
  const broke = (session: Fake) => { session.ended = new ManagerError('breach', 'x', 'commandExecution') }
  const r = rig({ one: [[async session => { await session.call('desk_summary'); return 'x' }], [say('Back again.')]], two: [[say('Two answers.')]] })
  const asked = await r.send([user(text('Go'))])
  broke(r.sessions['one']![0]!)
  const answered = [user(text('Go')), assistant(...asked.content), user(result(asked.content[0]!.id, 'ok'))]
  assert.deepEqual((await r.send(answered)).content, [text('Two answers.')])
  assert.equal(r.transport.resting('one')?.failure, 'breach')
  assert.deepEqual(r.events.flatMap(event => event.type === 'failed' ? [[event.agent, event.failure, event.what]] : []), [['one', 'breach', 'commandExecution']])
  // In the same breath as the call: the call is not run either.
  const at = rig({ one: [[async session => { void session.call('chat_start', { text: 'x' }); await new Promise(resolve => setTimeout(resolve, 5)); broke(session); throw session.ended }]], two: [[say('Two answers.')]] })
  assert.deepEqual((await at.send([user(text('Go'))])).content, [text('Two answers.')])
  // One nobody was waiting for is remembered when the session is put down.
  const idle = rig({ one: [[say('Hello.')]] })
  await idle.send([user(text('Hi'))]); broke(idle.sessions['one']![0]!); await idle.transport.reset()
  assert.equal(idle.transport.resting('one')?.failure, 'breach')
})

test('a stop, or another choice, while a session opens: nothing is sent to it', async () => {
  let release!: () => void
  const held = () => new Promise<void>(resolve => { release = resolve }), order: { first: string } = { first: 'one' }
  const agents = () => ({ agents: [...r.agents].sort((a, b) => Number(b.id === order.first) - Number(a.id === order.first)) })
  let wait = true
  const r = rig({ one: [[say('One.')], [say('One.')]], two: [[say('Two.')]] }, { choose: agents, opening: () => wait ? held() : Promise.resolve() })
  const soon = () => new Promise(resolve => setTimeout(resolve, 5))
  const stopped = r.send([user(text('Hi'))]), queued = r.send([user(text('Hi again'))])
  await soon(); assert.equal(r.transport.opening, 'one')
  await r.transport.reset(); release()
  await Promise.all([assert.rejects(stopped, kindOf('agent-failed')), assert.rejects(queued, kindOf('agent-failed'), 'one that waited behind it is called off too')])
  assert.deepEqual([r.sessions['one']![0]!.heard, r.sessions['one']![0]!.closed], [[], 1])
  const chosen = r.send([user(text('Hi'))])
  await soon(); order.first = 'two'; r.transport.retire(); wait = false; release()
  assert.deepEqual((await chosen).content, [text('Two.')])
  assert.deepEqual([r.sessions['one']![1]!.heard, r.sessions['one']![1]!.closed], [[], 1])
})

test('the same answer after other words is another conversation, and words the desk only shortened are not', async () => {
  const r = rig({ one: [[say('OK'), say('Done'), say('Going on.')], [say('About B.')]] })
  const turns = (work: string) => [user(text('Hi')), assistant(text('OK')), user(text(work)), assistant(text('Done')), user(text('Continue'))]
  await r.send(turns('Work on A').slice(0, 1)); await r.send(turns('Work on A').slice(0, 3))
  const kept = [user(text('Hi')), assistant(text('OK')), user(text('Work on A'), text(`${LEAD_DESK_STUB_PREFIX}: Work]`)), assistant(text('Done')), user(text('Continue'))]
  assert.deepEqual((await r.send(kept)).content, [text('Going on.')])
  assert.equal(r.sessions['one']!.length, 1)
  assert.deepEqual((await r.send(turns('Work on B'))).content, [text('About B.')])
  assert.match(r.sessions['one']![1]!.heard[0]!, /Work on B/)
})

test('the same words in another order are another conversation', async () => {
  const r = rig({ one: [[say('OK'), say('OK'), say('Done'), say('Never said.')], [say('Read again.')]] })
  const talk = (first: string, second: string) => [user(text('Hi')), assistant(text('OK')), user(text(first)), assistant(text('OK')), user(text(second)), assistant(text('Done')), user(text('Continue'))]
  for (const upTo of [1, 3, 5]) await r.send(talk('Work on A', 'Work on B').slice(0, upTo))
  assert.deepEqual((await r.send(talk('Work on B', 'Work on A'))).content, [text('Read again.')])
  assert.equal(r.sessions['one']!.length, 2)
  // Words the desk has left out since do not make it another one.
  const kept = rig({ one: [[say('OK'), say('OK'), say('Done'), say('Going on.')]] })
  for (const upTo of [1, 3, 5]) await kept.send(talk('Work on A', 'Work on B').slice(0, upTo))
  assert.deepEqual((await kept.send(talk('Work on A', 'Work on B').filter((_turn, index) => index < 2 || index > 3))).content, [text('Going on.')])
})

test('everybody leaves while a session opens: nothing is sent to an agent that may not work alone', async () => {
  let here = true
  const r = rig({ one: [[say('Never said.')]], two: [[say('I may.')]] }, { mayWork: agent => here || agent === 'two', opening: async () => { here = false },
    choose: () => here ? { agents: r.agents } : { agents: r.agents.filter(agent => agent.id === 'two'), away: true } })
  assert.deepEqual((await r.send([user(text('A chat finished.'))])).content, [text('I may.')])
  assert.deepEqual([r.sessions['one']![0]!.heard, r.sessions['one']![0]!.closed], [[], 1])
})

test('everybody leaves while an agent looks at itself before a turn: it is not a failure of its, and the send says nobody is there', async () => {
  let here = true
  const asks: Step = async session => { here = false; if (!await session.options.mayBegin!()) throw session.ended = new ManagerError('stopped', 'Stopped.', 'away'); return 'Never said.' }
  const r = rig({ one: [[asks], [say('Back.')]] }, { mayWork: () => here, choose: () => here ? { agents: r.agents } : { agents: [], away: true } })
  await assert.rejects(r.send([user(text('A chat finished.'))]), kindOf('agent-away'))
  assert.deepEqual([r.sessions['one']![0]!.closed, r.events.filter(event => event.type === 'failed')], [1, []])
  here = true
  assert.deepEqual((await r.send([user(text('Hi'))])).content, [text('Back.')])
  // An agent that reached for something it calls "away" broke out, whatever the word is.
  const out = rig({ one: [[async session => { throw session.ended = new ManagerError('breach', 'Outside.', 'away') }]] })
  await assert.rejects(out.send([user(text('Hi'))]), kindOf('agent-breach'))
  assert.equal(out.sessions['one']!.length, 1)
})

test('an open session whose agent has used up its allowance finishes what it began, and is asked nothing new', async () => {
  let spent = false
  const calls: Step = async session => { await session.call('desk_summary'); return 'One chat is running.' }
  const r = rig({ one: [[calls, say('Never said.')]], two: [[say('I took over.')]] }, { spent: agent => spent && agent === 'one', choose: () => ({ agents: r.agents.filter(agent => !spent || agent.id === 'two') }) })
  const first = await r.send([user(text('Hi'))]), call = first.content[0]!
  spent = true
  const said = [user(text('Hi')), assistant({ type: 'tool_use', id: call.id, name: call.name, input: call.input }), user(result(call.id, 'one chat'))]
  assert.deepEqual((await r.send(said)).content, [text('One chat is running.')])
  assert.deepEqual((await r.send([...said, assistant(text('One chat is running.')), user(text('And now?'))])).content, [text('I took over.')])
  assert.deepEqual([r.sessions['one']![0]!.heard, r.sessions['one']![0]!.closed], [['Hi'], 1])
})
