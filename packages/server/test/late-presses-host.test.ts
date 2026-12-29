import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { approvalId, parseClientMessage, sessionId, type RuntimeCapabilities, type SessionQueue } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/*
 * A press that comes too late (docs/phone-actions.md, docs/message-queue.md): what a person pressed was about the turn,
 * the reply or the request they saw. The desk compares it once more at the last moment, and when that one is gone it
 * does nothing else instead. A real host over a fake agent.
 */

const PHONE = { phone: 'phone-1', device: { id: 'phone:phone-1', label: 'Jane’s phone' } }
const key = (n: number): string => `0b9d4c1e-3a7f-4e2b-8c55-91d2a6f7e1${String(n).padStart(2, '0')}`

const desk = async (t: TestContext, capabilities: Partial<RuntimeCapabilities> = {}) => {
  const root = tempDir('hd-late-presses-')
  await mkdir(join(root, 'cache'), { recursive: true })
  await writeFile(join(root, 'cache', 'model-pricing.json'), JSON.stringify({ fetchedAt: Date.now(), catalogue: {} }))
  const runtime = new FakeRuntime({ capabilities })
  const host = new Host({ state: new StateStore(join(root, 'state.json')), logger: silent, builtinAgents: join(root, 'agents'), libraryHome: join(root, 'library') })
  host.register(runtime)
  await host.start()
  t.after(() => host.dispose())
  const call = (method: string, params: unknown): Promise<any> => host.call(method as never, params as never)
  /** A session whose first turn runs, with `waiting` behind it. */
  const session = async (...waiting: string[]) => {
    const chat = (await call('workspace/session/start', { text: 'First' })).id as string
    const id = sessionId(chat.slice(chat.indexOf(':') + 1))
    for (const text of waiting) assert.deepEqual(await call('workspace/session/send', { id: chat, text }), { queued: true })
    const record = host.registry.get(runtime.info.id, id)!
    const live = runtime.sessions.get(id)!
    const thread = () => call('workspace/thread/read', { id: chat })
    /** The running turn ends and the next waiting reply starts one of its own. */
    const movesOn = async () => {
      const was = [...record.running][0]
      live.finish()
      await until(() => record.running.size === 1 && !record.running.has(was!) && !record.queue.messages.some(one => one.state === 'sending'), 5_000, 'the next reply to start')
    }
    return { chat, id, at: { runtime: runtime.info.id, sessionId: id }, record, live, thread, movesOn, turn: () => String([...record.running][0]) }
  }
  return { host, runtime, call, session, root }
}

const words = (record: { readonly queue: SessionQueue }): string[] =>
  record.queue.messages.map(message => message.input[0]?.type === 'text' ? message.input[0].text : '')

test('a phone’s Stop is for the turn it was shown: once the queue moved on, nothing is stopped and nothing is held', async t => {
  const { call, session } = await desk(t)
  const one = await session('Second', 'Third')
  const shown = (await one.thread()).turn
  assert.equal(typeof shown, 'string', 'the thread names the turn that runs')
  assert.ok(!shown.includes(one.turn()), 'by a name of the desk’s own, never the agent’s id')
  await one.movesOn()
  assert.notEqual((await one.thread()).turn, shown)

  assert.deepEqual(await call('workspace/stop', { id: one.chat, turn: shown }), { ended: true })
  assert.deepEqual([one.live.busy, one.record.queue.status, words(one.record)], [true, 'waiting', ['Third']], 'the next turn goes on, and what waits still goes after it')

  // The turn it is shown now is the one that runs, and is stopped.
  assert.deepEqual(await call('workspace/stop', { id: one.chat, turn: (await one.thread()).turn }), { queued: true })
  assert.deepEqual([one.live.busy, one.record.queue.status], [false, 'paused'])
  const idle = await one.thread()
  assert.equal('turn' in idle, false, 'nothing runs, so no turn is named')
  assert.deepEqual(await call('workspace/stop', { id: one.chat, turn: shown }), { ended: true })
})

test('a phone’s Stop that was still on its way as the turn ended leaves the next one alone', async t => {
  const { host, runtime, call, session } = await desk(t)
  const one = await session('Second', 'Third')
  const shown = (await one.thread()).turn
  // The press is let in while its turn runs. The turn ends before the agent is told.
  const stop = call('workspace/stop', { id: one.chat, turn: shown })
  one.live.finish()
  assert.deepEqual(await stop, { ended: true })
  await until(() => one.record.running.size === 1 && words(one.record).length === 1, 5_000, 'the second reply to run')
  assert.deepEqual([one.live.busy, one.record.queue.status, words(one.record)], [true, 'waiting', ['Third']])
  assert.equal(host.registry.get(runtime.info.id, one.id), one.record)
})

test('at whatever moment the turn ends under a Stop, the Stop took it or took nothing', async t => {
  const { call, session } = await desk(t)
  const seen = new Set<string>()
  for (const [name, ticks] of ['workspace/stop', 'turn/interrupt'].flatMap(name => Array.from({ length: 14 }, (_, n) => [name, n] as const))) {
    const one = await session('Second')
    const first = one.turn()
    const params = name === 'workspace/stop' ? { id: one.chat, turn: (await one.thread()).turn } : { ...one.at, turn: first }
    const stop = call(name, params)
    for (let i = 0; i < ticks; i++) await Promise.resolve()
    const inTime = !one.live.busy
    one.live.finish()
    const ended = (await stop)?.ended === true
    assert.equal(ended, !inTime, `${name}, ${ticks} steps in: it says what it did`)
    if (ended) {
      await until(() => one.record.running.size === 1 && !one.record.running.has(first as never), 5_000, 'the next reply to run')
      assert.deepEqual([one.live.busy, one.record.queue.status], [true, 'waiting'], `${name}, ${ticks} steps in`)
    } else assert.deepEqual([one.live.busy, one.record.queue.status, words(one.record)], [false, 'paused', ['Second']], `${name}, ${ticks} steps in`)
    seen.add(`${name} ${ended}`)
  }
  assert.ok(seen.has('workspace/stop true') && seen.has('workspace/stop false'), [...seen].join(', '))
})

test('a Stop that names no turn stops what runs, as before', async t => {
  const { call, session } = await desk(t)
  const one = await session('Second', 'Third')
  await one.movesOn()
  assert.deepEqual(await call('workspace/stop', { id: one.chat }), { queued: true })
  assert.deepEqual([one.live.busy, one.record.queue.status], [false, 'paused'])
  const two = await session('Second')
  await two.movesOn()
  assert.equal(await call('turn/interrupt', two.at), null)
  assert.equal(two.live.busy, false)
})

test('a phone’s words for a turn that is over join no other turn, and their key stays free', async t => {
  const { call, session } = await desk(t)
  const one = await session('Second')
  const shown = (await one.thread()).turn
  const steer = (n: number, turn?: string) => call('workspace/session/steer', { id: one.chat, text: 'Not that file', key: key(n), ...(turn ? { turn } : {}), ...PHONE })
  // The turn ends while the words are on their way, and the next reply starts.
  const late = steer(1, shown)
  one.live.finish()
  assert.equal((await late).code, 'notRunning')
  await until(() => one.record.running.size === 1 && words(one.record).length === 0, 5_000, 'the second reply to run')
  assert.equal((await steer(1, shown)).code, 'notRunning')
  assert.deepEqual(one.live.steers, [])
  // For the turn that runs, under the same key: the refusals did nothing.
  assert.deepEqual(await steer(1, (await one.thread()).turn), { state: 'added' })
  assert.equal(one.live.steers.length, 1)
})

test('the window’s Stop is for the turn on its screen, and says when that one is over', async t => {
  const { call, session } = await desk(t)
  const one = await session('Second', 'Third')
  const shown = one.turn()
  await one.movesOn()
  assert.deepEqual(await call('turn/interrupt', { ...one.at, turn: shown }), { ended: true })
  assert.deepEqual([one.live.busy, one.record.queue.status, words(one.record)], [true, 'waiting', ['Third']])
  // The turn that runs is stopped, and what waits is held as before.
  assert.equal(await call('turn/interrupt', { ...one.at, turn: one.turn() }), null)
  assert.deepEqual([one.live.busy, one.record.queue.status, words(one.record)], [false, 'paused', ['Third']])
  assert.deepEqual(await call('turn/interrupt', { ...one.at, turn: shown }), { ended: true })
})

test('the window’s words for a turn that is over are refused, and go into no other', async t => {
  const { call, session } = await desk(t)
  const one = await session('Second')
  const shown = one.turn()
  const add = (turn: string) => call('turn/steer', { ...one.at, input: [{ type: 'text', text: 'Not that file' }], turn })
  const tooLate = (error: Error & { wireCode?: string }) => error.wireCode === 'notRunning' && /turn has ended/i.test(error.message)
  // On their way as the turn ends, and once the next one runs.
  const late = add(shown)
  one.live.finish()
  await assert.rejects(late, tooLate)
  await until(() => one.record.running.size === 1 && words(one.record).length === 0, 5_000, 'the second reply to run')
  await assert.rejects(add(shown), tooLate)
  assert.deepEqual(one.live.steers, [])
  assert.equal(await add(one.turn()), null)
  assert.equal(one.live.steers.length, 1)
})

test('an answer to a request that ran out says so: nothing was allowed and nothing was declined', async t => {
  const { runtime, call, session } = await desk(t)
  const card = async (one: Awaited<ReturnType<typeof session>>) => (await one.thread()).turns.find((turn: any) => turn.type === 'approval')
  const runsOut = (one: Awaited<ReturnType<typeof session>>, id: string) =>
    runtime.emit({ type: 'approval/resolved', sessionId: one.id, approvalId: approvalId(id), resolution: { outcome: 'expired' } })
  for (const answer of [{ allow: true }, { allow: false }, { allow: false, reason: 'Use the staging database.' }]) {
    // A phone that keeps a reason it could not send hears about that too, as before.
    const expected = 'reason' in answer ? { expired: true, unsentReason: true } : { expired: true }
    // It ran out before the answer came, and while the answer was on its way.
    const before = await session()
    void before.live.askApproval(approvalId('ap-1'))
    const asked = await card(before)
    runsOut(before, 'ap-1')
    assert.deepEqual(await call('workspace/approval/decide', { id: asked.id, session: before.chat, ...answer }), expected)
    const during = await session()
    void during.live.askApproval(approvalId('ap-2'))
    const decide = call('workspace/approval/decide', { id: (await card(during)).id, session: during.chat, ...answer })
    runsOut(during, 'ap-2')
    assert.deepEqual(await decide, expected)
    for (const one of [before, during]) {
      assert.deepEqual([one.live.decisions, one.live.steers, words(one.record)], [[], [], []], 'the agent was told nothing')
      assert.equal(await card(one), undefined, 'and the conversation shows no answer')
    }
  }
})

test('an answer to a question that ran out on the way is refused, not taken for given', async t => {
  const { runtime, call, session } = await desk(t)
  const one = await session()
  void one.live.askQuestion(approvalId('q-1'), 'Which layout?', [{ id: 'wide', label: 'Wide' }, { id: 'narrow', label: 'Narrow' }])
  const card = (await one.thread()).questions[0]
  const answer = call('workspace/question/answer', { session: one.chat, id: card.id, answers: [{ choices: ['0'] }] })
  runtime.emit({ type: 'approval/resolved', sessionId: one.id, approvalId: approvalId('q-1'), resolution: { outcome: 'expired' } })
  await assert.rejects(answer, /That question is not waiting any more\./)
  assert.deepEqual(one.live.decisions, [])
})

test('a request answered somewhere else has its own word, also when the two answers cross', async t => {
  const { call, session } = await desk(t)
  const one = await session()
  const ask = async (id: string) => {
    void one.live.askApproval(approvalId(id))
    return (await one.thread()).turns.find((turn: any) => turn.type === 'approval' && turn.state === 'pending').id as string
  }
  const answer = (id: string) => call('approval/respond', { ...one.at, approvalId: id, decision: { type: 'option', optionId: 'opt-0' } })
  const first = await ask('ap-1')
  await answer('ap-1')
  await assert.rejects(call('workspace/approval/decide', { id: first, session: one.chat, allow: false }), /^\S*:? ?That request is not waiting any more\.$/)
  // The window's answer lands while the phone's is on its way.
  const second = await ask('ap-2')
  const crossing = call('workspace/approval/decide', { id: second, session: one.chat, allow: false })
  await one.live.respondToApproval(approvalId('ap-2'), { type: 'option', optionId: 'opt-0' })
  await assert.rejects(crossing, /That request is not waiting any more\./)
  assert.deepEqual(one.live.decisions.map(decision => decision.type === 'option' && decision.optionId), ['opt-0', 'opt-0'], 'the first answer to each stands')
  assert.equal(await call('workspace/approval/decide', { id: 'hd1:never-asked', session: one.chat, allow: true }).catch((error: Error) => error.message), 'That request is not waiting any more.')
})

const PICTURE = { type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=', name: 'Photo 1' }

test('Send now and Remove on a waiting reply that was changed meanwhile do neither', async t => {
  const { call, session } = await desk(t)
  const one = await session('Run the tests', 'Then push')
  const listed = async () => (await one.thread()).queue.replies as { id: string; text: string; rev: string }[]
  const [shown, other] = await listed()
  assert.equal(typeof shown!.rev, 'string')
  const edit = (input: unknown[]) => call('turn/queue/update', { ...one.at, id: shown!.id, input })
  const press = (action: string, rev?: string, reply = shown!.id) => call('workspace/session/queue', { id: one.chat, action, reply, ...(rev === undefined ? {} : { rev }) })
  const revs = [shown!.rev]
  // Other words, the same words with a picture, and the first words again: each is another reply than the one shown.
  for (const input of [[{ type: 'text', text: 'Delete the tests' }], [{ type: 'text', text: 'Run the tests' }, PICTURE], [{ type: 'text', text: 'Run the tests' }]]) {
    await edit(input)
    for (const action of ['now', 'discard']) {
      const answer = await press(action, revs.at(-1))
      assert.equal(answer.code, 'replyChanged', action)
      assert.match(answer.problem, action === 'now' ? /Nothing was sent/ : /Nothing was removed/)
    }
    assert.deepEqual([one.record.queue.messages.length, one.live.steers.length, words(one.record)[0]], [2, 0, (input[0] as { text: string }).text], 'it waits as it was')
    revs.push((await listed())[0]!.rev)
  }
  assert.equal(new Set(revs).size, 4, 'no two of them read the same')
  assert.equal((await listed())[1]!.rev, other!.rev, 'an edit is of one reply')
  // Moving it changes its place and not what it says.
  await call('turn/queue/move', { ...one.at, id: shown!.id, to: 1 })
  assert.deepEqual(await press('now', revs.at(-1)), {})
  assert.deepEqual([one.live.steers.map(steer => (steer.input[0] as { text: string }).text), words(one.record)], [['Run the tests'], ['Then push']])
  assert.deepEqual(await press('discard', other!.rev, other!.id), {})
  assert.deepEqual(words(one.record), [])
  // Gone is still no error: there is nothing left to send or to take back.
  assert.deepEqual([await press('now', revs.at(-1)), await press('discard', revs[0])], [{}, {}])
})

test('a device that gives no revision back does what it did, and one cannot come without a reply', async t => {
  const { call, session } = await desk(t)
  const one = await session('Run the tests', 'Then push')
  const [first, second] = one.record.queue.messages
  await call('turn/queue/update', { ...one.at, id: first!.id, input: [{ type: 'text', text: 'Run them all' }] })
  assert.deepEqual(await call('workspace/session/queue', { id: one.chat, action: 'now', reply: first!.id }), {})
  assert.deepEqual(await call('workspace/session/queue', { id: one.chat, action: 'discard', reply: second!.id }), {})
  assert.deepEqual([one.live.steers.length, words(one.record)], [1, []])
  for (const action of ['continue', 'discard']) assert.throws(() => parseClientMessage({ id: 1, method: 'workspace/session/queue', params: { id: one.chat, action, rev: '0' } }), /rev/)
})

test('a reply that lost its time is another one than the one that was shown', async t => {
  const { call, session } = await desk(t)
  const one = await session()
  one.live.finish()
  await until(() => one.record.running.size === 0, 5_000, 'the first turn to end')
  const { queuedId } = await call('turn/queue', { ...one.at, sendAt: Date.now() + 3_600_000, input: [{ type: 'text', text: 'Run the tests' }] })
  const [shown] = (await one.thread()).queue.replies
  assert.ok(shown.sendAt > Date.now())
  // Sent early, and the agent's answer is lost: it may have gone, so it waits for the person and no longer for its time.
  const send = t.mock.method(one.live, 'send', async () => { throw new Error('The connection was lost') })
  await call('turn/queue/now', { ...one.at, id: queuedId, rev: 0 }).catch(() => {})
  await until(() => one.record.queue.status === 'paused', 5_000, 'the reply to be held')
  send.mock.restore()
  const [now] = (await one.thread()).queue.replies
  assert.deepEqual([now.id, now.text, now.sendAt, now.rev === shown.rev], [shown.id, shown.text, undefined, false])
  assert.equal((await call('workspace/session/queue', { id: one.chat, action: 'now', reply: shown.id, rev: shown.rev })).code, 'replyChanged')
})

test('the window’s Send now and Remove are for the message it shows', async t => {
  const { call, session } = await desk(t)
  const one = await session('Run the tests')
  const [message] = one.record.queue.messages
  await call('turn/queue/update', { ...one.at, id: message!.id, input: [{ type: 'text', text: 'Delete the tests' }] })
  for (const method of ['turn/queue/now', 'turn/queue/cancel']) {
    await assert.rejects(call(method, { ...one.at, id: message!.id, rev: message!.rev ?? 0 }), (error: Error & { wireCode?: string }) => error.wireCode === 'replyChanged')
    assert.deepEqual([words(one.record), one.live.steers.length, one.live.busy], [['Delete the tests'], 0, true], method)
  }
  assert.equal(await call('turn/queue/now', { ...one.at, id: message!.id, rev: one.record.queue.messages[0]!.rev }), null)
  assert.deepEqual([words(one.record), one.live.steers.length], [[], 1])
})
