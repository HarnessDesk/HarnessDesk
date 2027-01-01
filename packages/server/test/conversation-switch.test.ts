import { join } from 'node:path'
import { realpath } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HOST_APPROVALS_OPTION_ID, runtimeId, sessionId, turnId, itemId, deskContextContent, splitContextContent, type UserContent, type Turn, type ConfigOption } from '@harnessdesk/protocol'
import { ConversationSegments } from '../src/conversation-segments.js'
import { openSessionDatabase } from '../src/session-database.js'
import { carryOnPacket } from '../src/carry-on/handoff.js'
import { tempDir } from './scratch.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { halt, start, stop } from './fixtures/harness.js'
import { REFUSALS, refuseReplies } from './fixtures/unwritten-replies.js'

const typed = (text: string): UserContent[] => [{ type: 'text', text }]

/**
 * What `attempt` answers, asked again for as long as it is refused for a continuation still being decided: a turn that
 * failed with no reason given opens a carry-on decision, which settles when the host has read the meter and said it is
 * not a limit, and how soon that is depends on the machine. A refusal comes before anything is done, so asking again is
 * safe; any other refusal is the answer, and so is this one if it has not settled in five seconds.
 */
const whenContinuationDecided = async <T>(attempt: () => Promise<T>): Promise<T> => {
  const stop = Date.now() + 5_000
  for (;;) {
    try { return await attempt() } catch (error) {
      if (!/pending continuation/.test(error instanceof Error ? error.message : String(error)) || Date.now() >= stop) throw error
    }
    await new Promise(done => setTimeout(done, 10))
  }
}

test('a switch links native sessions once, fences the previous writer, and gives context only with the next message', async t => {
  const h = await start()
  let desk = h
  t.after(() => stop(desk))
  const target = new FakeRuntime({ id: runtimeId('second') })
  h.host.register(target)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const source = { runtime, sessionId: original.id }
  await h.host.call('turn/send', { ...source, input: typed('Describe the project layout') })
  const request = { ...source, targetRuntime: target.info.id, attemptId: 'switch-one' }
  await assert.rejects(h.host.call('session/switchAgent', request), /idle|finish/i)
  h.runtime.sessions.get(original.id)!.finish('The main package is under src.')
  const [first, duplicate] = await Promise.all([h.host.call('session/switchAgent', request), h.host.call('session/switchAgent', request)])
  assert.deepEqual(first, duplicate)
  assert.equal(target.sessions.size, 1)
  assert.deepEqual(first.segments[0], source)
  const active = first.segments[1]!
  assert.equal(target.lastCreateOptions?.cwd, await realpath(original.cwd))
  assert.equal(target.sessions.get(active.sessionId)?.busy, false)
  assert.deepEqual(await h.host.call('session/conversation', active), first)
  await assert.rejects(h.host.call('turn/send', { ...source, input: typed('stale') }), /active segment|switched/i)
  await assert.rejects(h.host.call('session/rollback', { ...source, turns: 1 }), /active segment|switched/i)
  await assert.rejects(h.host.call('session/switchAgent', { ...request, attemptId: 'other' }), /active segment|switched/i)
  const captured: (readonly UserContent[])[] = []
  const live = target.sessions.get(active.sessionId)!
  const send = live.send.bind(live)
  live.send = input => { captured.push(input); return send(input) }
  await h.host.call('turn/send', { ...active, input: typed('Explain src now') })
  const next = splitContextContent(captured[0]!)
  assert.deepEqual(active.handoff, { state: 'ready', characters: [...next.injections[0]!.text].length, recentTurns: 1 })
  assert.equal(await h.host.call('session/handoffText', active), next.injections[0]!.text)
  assert.equal(next.text.trim(), 'Explain src now')
  assert.match(next.injections[0]!.text, /Describe the project layout/)
  assert.doesNotMatch(next.injections[0]!.text, /usage limit|did not finish/)
  live.finish('Done')
  await h.host.call('turn/send', { ...active, input: typed('Thanks') })
  assert.equal(splitContextContent(captured[1]!).injections.length, 0)
  await halt(h)
  desk = await start({}, h.stateDir, new FakeRuntime({ id: runtimeId('other-agent') }))
  const historical = await desk.host.call('session/read', source)
  assert.ok(historical.turns.some(turn => turn.items.some(item => item.type === 'userMessage' && splitContextContent(item.content).text.includes('project layout'))))
  await desk.host.call('session/setTitle', { ...source, title: 'Kept conversation' })
  assert.equal((await desk.host.call('session/read', source)).title, 'Kept conversation')
  assert.equal(desk.host.chatTitle(runtimeId(active.runtime), sessionId(active.sessionId)), 'Kept conversation', 'a notification of its new agent says so too')
  const reopened = await desk.host.call('session/conversation', source)
  assert.deepEqual(reopened?.segments[1]?.handoff, { ...active.handoff, state: 'sent' })
  assert.deepEqual(await desk.host.call('session/switchAgent', request), reopened)
  assert.equal(await desk.host.call('session/handoffText', active), next.injections[0]!.text)
  await assert.rejects(desk.host.call('turn/send', { ...source, input: typed('stale again') }), /active segment|switched/i)
})

test('an uncertain allocation cannot be repeated by a new request or after relaunch', async t => {
  const h = await start()
  let desk = h
  t.after(() => stop(desk))
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const target = new FakeRuntime({ id: runtimeId('second') })
  const allocate = target.createSession.bind(target)
  target.createSession = async options => {
    await allocate(options)
    throw new Error('Lost the allocation response')
  }
  h.host.register(target)
  const source = { runtime, sessionId: original.id }
  const request = { ...source, targetRuntime: target.info.id, attemptId: 'lost' }
  await assert.rejects(h.host.call('session/switchAgent', request), /lost the allocation/i)
  await assert.rejects(h.host.call('session/switchAgent', { ...request, attemptId: 'new-id' }), /unconfirmed/i)
  assert.equal(target.sessions.size, 1)
  assert.equal(await h.host.call('session/conversation', source), null)
  await h.host.call('turn/send', { ...source, input: typed('Continue here') })
  await halt(h)
  desk = await start({}, h.stateDir)
  await assert.rejects(desk.host.call('session/switchAgent', request), /could not confirm/i)
})

test('switching twice before sending preserves the original brief on the third agent', async t => {
  const h = await start()
  t.after(() => stop(h))
  const second = new FakeRuntime({ id: runtimeId('second') })
  const third = new FakeRuntime({ id: runtimeId('third') })
  h.host.register(second)
  h.host.register(third)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const source = { runtime, sessionId: original.id }
  await h.host.call('turn/send', { ...source, input: typed('Keep the original request') })
  h.runtime.sessions.get(original.id)!.finish('I have read the source.')
  const first = await h.host.call('session/switchAgent', { ...source, targetRuntime: second.info.id, attemptId: 'first' })
  const secondRef = first.segments[1]!
  const line = await h.host.call('session/switchAgent', { ...secondRef, targetRuntime: third.info.id, attemptId: 'second' })
  assert.equal(line.conversationId, first.conversationId)
  assert.equal(line.segments.length, 3)
  assert.equal(line.segments[1]?.handoff?.state, 'skipped')
  assert.deepEqual(line.segments[2]?.handoff, secondRef.handoff)
  for (const member of line.segments) {
    await assert.rejects(h.host.call('session/remove', { ...member, removed: true }), /can’t be removed yet/)
    await assert.rejects(h.host.call('session/archive', { ...member, archived: true }), /can’t be archived yet/)
    await assert.rejects(h.host.call('session/delete', member), /can’t be deleted yet/)
  }
  let input: readonly UserContent[] = []
  const active = line.segments[2]!
  const live = third.sessions.get(active.sessionId)!
  const send = live.send.bind(live)
  live.send = parts => { input = parts; return send(parts) }
  await h.host.call('turn/queue', { ...active, input: typed('Continue') })
  assert.equal(splitContextContent(input).injections.length, 1)
  assert.match(splitContextContent(input).injections[0]!.text, /Keep the original request/)
  assert.equal(second.sessions.get(secondRef.sessionId)!.busy, false)
})

test('a first send whose acceptance was lost is never automatically sent again', async t => {
  const h = await start()
  t.after(() => stop(h))
  const second = new FakeRuntime({ id: runtimeId('second') })
  h.host.register(second)
  const runtime = h.runtime.info.id
  const source = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const line = await h.host.call('session/switchAgent', { runtime, sessionId: source.id, targetRuntime: second.info.id, attemptId: 'lost-send' })
  const active = line.segments[1]!
  const live = second.sessions.get(active.sessionId)!
  let calls = 0
  live.send = async () => { calls++; throw new Error('No answer') }
  await assert.rejects(h.host.call('turn/send', { ...active, input: typed('Check the changelog') }), /No answer/)
  await assert.rejects(h.host.call('turn/send', { ...active, input: typed('Try another message') }), /has not confirmed/)
  assert.equal(calls, 1)
  assert.equal((await h.host.call('session/conversation', active))?.segments[1]?.handoff?.state, 'unconfirmed')
})

for (const how of REFUSALS) test(`a first message the disk will not let go keeps the context of the switch for when it does go (${how} fails)`, async t => {
  const h = await start()
  t.after(() => stop(h))
  const second = new FakeRuntime({ id: runtimeId('second') })
  h.host.register(second)
  const runtime = h.runtime.info.id
  const source = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  await h.host.call('turn/send', { runtime, sessionId: source.id, input: typed('Describe the project layout') })
  h.runtime.sessions.get(source.id)!.finish('The main package is under src.')
  const line = await h.host.call('session/switchAgent', { runtime, sessionId: source.id, targetRuntime: second.info.id, attemptId: 'unwritten' })
  const active = line.segments[1]!, live = second.sessions.get(active.sessionId)!, send = live.send.bind(live)
  const captured: (readonly UserContent[])[] = []
  live.send = input => { captured.push(input); return send(input) }
  const { queuedId } = await h.host.call('turn/queue', { ...active, input: typed('Explain src'), sendAt: Date.now() + 3_600_000 })
  const handoff = async () => (await h.host.call('session/conversation', active))?.segments[1]?.handoff?.state
  const before = await handoff()
  const disk = refuseReplies(h.stateDir, how)
  await h.host.call('turn/queue/now', { ...active, id: queuedId! })
  assert.deepEqual([captured.length, await handoff()], [0, before], 'nothing went, and nothing says it might have')
  const { queue } = h.host.registry.queues().find(one => one.sessionId === active.sessionId)!
  assert.deepEqual([queue.status, queue.reason], ['paused', 'HarnessDesk could not write to the disk.'])
  disk.let()
  await h.host.call('turn/queue/now', { ...active, id: queuedId! })
  assert.deepEqual([captured.length, splitContextContent(captured[0]!).injections.length, await handoff()], [1, 1, 'sent'])
})

test('a completed first exchange with a lost acceptance is included in the next switch', async t => {
  const h = await start()
  t.after(() => stop(h))
  const middle = new FakeRuntime({ id: runtimeId('middle') })
  const last = new FakeRuntime({ id: runtimeId('last') })
  h.host.register(middle)
  h.host.register(last)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const line = await h.host.call('session/switchAgent', { runtime, sessionId: original.id, targetRuntime: middle.info.id, attemptId: 'middle' })
  const active = line.segments[1]!
  const live = middle.sessions.get(active.sessionId)!
  const send = live.send.bind(live)
  live.send = async input => {
    const id = await send(input)
    middle.emit({ type: 'item/completed', sessionId: active.sessionId, turnId: id, item: {
      id: itemId('release-script'), type: 'assistantMessage', text: 'I changed the release script to preserve the lockfile.',
    } })
    live.finish()
    throw new Error('Acceptance response lost')
  }
  await assert.rejects(h.host.call('turn/send', { ...active, input: typed('Preserve the lockfile when releasing') }), /lost/)
  const next = await h.host.call('session/switchAgent', { ...active, targetRuntime: last.info.id, attemptId: 'last' })
  assert.equal(next.segments[1]?.handoff?.state, 'sent')
  const context = await h.host.call('session/handoffText', next.segments[2]!)
  assert.match(context!, /Preserve the lockfile when releasing/)
  assert.match(context!, /changed the release script/)
})

test('unconfirmed allocation recovery is explicit, durable, and never replays the abandoned attempt', async t => {
  let h = await start()
  t.after(() => stop(h))
  const target = new FakeRuntime({ id: runtimeId('target') })
  const allocate = target.createSession.bind(target)
  target.createSession = async options => { await allocate(options); throw new Error('No allocation response') }
  h.host.register(target)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const source = { runtime, sessionId: original.id }
  const request = { ...source, targetRuntime: target.info.id, attemptId: 'unknown' }
  await assert.rejects(h.host.call('session/switchAgent', request), error => {
    assert.equal((error as { wireCode?: string }).wireCode, 'switchUnconfirmed')
    return true
  })
  await h.host.call('session/switchRecovery', { ...source, action: 'releaseAllocation', attemptId: 'unknown' })
  assert.equal(target.sessions.size, 1, 'recovery creates and sends nothing')
  const stateDir = h.stateDir
  await halt(h)
  h = await start({}, stateDir)
  const reopened = new FakeRuntime({ id: target.info.id })
  // As any agent, it never gives out an id again: the unconfirmed chat keeps its own.
  reopened.reserveSessionIds(target.sessions.size)
  h.host.register(reopened)
  await assert.rejects(h.host.call('session/switchAgent', request), /abandoned/)
  await h.host.call('session/resume', source)
  await h.runtime.sessions.get(source.sessionId)!.updateSettings({ cwd: await realpath(stateDir) })
  await h.host.call('session/switchAgent', { ...request, attemptId: 'fresh' })
  assert.equal(reopened.sessions.size, 1)
})

test('explicitly skipping an uncertain handoff permits fresh text without replaying the unknown message', async t => {
  const h = await start()
  t.after(() => stop(h))
  const target = new FakeRuntime({ id: runtimeId('target') })
  h.host.register(target)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const line = await h.host.call('session/switchAgent', { runtime, sessionId: original.id, targetRuntime: target.info.id, attemptId: 'send' })
  const active = line.segments[1]!
  const live = target.sessions.get(active.sessionId)!
  const send = live.send.bind(live)
  live.send = async () => { throw new Error('Connection closed') }
  await assert.rejects(h.host.call('turn/send', { ...active, input: typed('Unknown command') }), /closed/)
  await h.host.call('session/switchRecovery', { ...active, action: 'skipHandoff' })
  let delivered: readonly UserContent[] = []
  live.send = input => { delivered = input; return send(input) }
  await h.host.call('turn/send', { ...active, input: typed('Check status before doing anything') })
  assert.equal(splitContextContent(delivered).text, 'Check status before doing anything')
  assert.deepEqual(splitContextContent(delivered).injections, [])
  assert.equal((await h.host.call('session/conversation', active))?.segments[1]?.handoff?.state, 'dismissed')
})

test('pending handoff permission and mode controls are refused before mutation', async t => {
  const h = await start()
  t.after(() => stop(h))
  const target = new FakeRuntime({ id: runtimeId('target') })
  const mode = (value: string): ConfigOption => ({ id: 'mode', label: 'Mode', category: 'mode', type: 'select', currentValue: value,
    choices: [{ value: 'normal', label: 'Normal' }, { value: 'plan', label: 'Plan' }] })
  target.defaultSessionOptions = async () => [mode('normal')]
  const allocate = target.createSession.bind(target)
  target.createSession = async options => {
    const session = await allocate({ ...options, options: {} })
    session.options = () => [mode('normal')]
    return session
  }
  h.host.register(target)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const line = await h.host.call('session/switchAgent', { runtime, sessionId: original.id, targetRuntime: target.info.id, attemptId: 'mode' })
  const active = line.segments[1]!
  let changes = 0
  const live = target.sessions.get(active.sessionId)!
  live.setOption = async () => { changes++ }
  await assert.rejects(h.host.call('session/options/set', { ...active, optionId: 'mode', value: 'plan' }), /first message|handoff/)
  assert.equal(changes, 0)
  await h.host.call('turn/send', { ...active, input: typed('Start') })
  live.finish('Done')
  await h.host.call('session/options/set', { ...active, optionId: 'mode', value: 'plan' })
  assert.equal(changes, 1)
})

test('post-allocation validation failures identify the unused target and allow a fresh attempt', async t => {
  const h = await start()
  t.after(() => stop(h))
  const target = new FakeRuntime({ id: runtimeId('target') })
  const allocate = target.createSession.bind(target)
  target.createSession = async options => {
    const session = await allocate(options)
    await session.updateSettings({ workspaceRoots: [options.cwd, '/'] })
    return session
  }
  h.host.register(target)
  const runtime = h.runtime.info.id
  const source = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const request = { runtime, sessionId: source.id, targetRuntime: target.info.id, attemptId: 'failed' }
  await assert.rejects(h.host.call('session/switchAgent', request), error => {
    assert.equal((error as { wireCode?: string }).wireCode, 'switchFailed')
    assert.equal((error as { wireData?: { sessionId?: string } }).wireData?.sessionId, [...target.sessions.keys()][0])
    return true
  })
  await assert.rejects(h.host.call('session/switchAgent', request), error => (error as { wireCode?: string }).wireCode === 'switchFailed')
  target.createSession = allocate
  await h.host.call('session/switchAgent', { ...request, attemptId: 'fresh' })
  assert.equal(target.sessions.size, 2)
})

test('a target returning an id from cold history cannot adopt an existing conversation', async t => {
  let h = await start()
  t.after(() => stop(h))
  const targetId = runtimeId('old-target')
  h.host.register(new FakeRuntime({ id: targetId }))
  const prior = await h.host.call('session/create', { runtime: targetId, options: { cwd: h.stateDir } })
  await h.host.call('session/setTitle', { runtime: targetId, sessionId: prior.id, title: 'Independent conversation' })
  const directory = h.stateDir
  await halt(h)
  h = await start({}, directory)
  h.host.register(new FakeRuntime({ id: targetId }))
  const runtime = h.runtime.info.id
  const source = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  await assert.rejects(h.host.call('session/switchAgent', {
    runtime, sessionId: source.id, targetRuntime: targetId, attemptId: 'collision',
  }), /unused idle chat/)
  assert.equal(await h.host.call('session/conversation', { runtime: targetId, sessionId: prior.id }), null)
})

test('the first message waits for its approved working directory after resume', async t => {
  const h = await start()
  t.after(() => stop(h))
  const second = new FakeRuntime({ id: runtimeId('second') })
  h.host.register(second)
  const runtime = h.runtime.info.id
  const source = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const line = await h.host.call('session/switchAgent', { runtime, sessionId: source.id, targetRuntime: second.info.id, attemptId: 'folder' })
  const active = line.segments[1]!
  const live = second.sessions.get(active.sessionId)!
  const confirmed = live.settings()
  await live.updateSettings({ cwd: '/' })
  await assert.rejects(h.host.call('turn/send', { ...active, input: typed('Read the project') }), /folder changed/)
  assert.equal(live.busy, false)
  await live.updateSettings(confirmed)
  await h.host.call('turn/send', { ...active, input: typed('Read the project') })
  assert.equal(live.busy, true)
})

test('native replay of a peeled context settles an uncertain send after restart and preserves the original request on another hop', async t => {
  const file = join(tempDir('conversation-lineage-'), 'sessions.sqlite')
  const request = { runtime: runtimeId('source'), sessionId: sessionId('initial'), targetRuntime: runtimeId('middle'), attemptId: 'one' }
  let db = openSessionDatabase(file)
  t.after(() => db.close())
  let store = new ConversationSegments(db, () => {})
  const packet = carryOnPacket([{ id: turnId('first'), status: 'completed', items: [
    { id: itemId('ask'), type: 'userMessage', content: typed('Describe the renderer') },
  ] }], { fromName: 'First', title: 'Project', at: 0, manualSwitch: true })
  store.reserve(request)
  const line = store.link(request, sessionId('middle'), { text: packet }, { permissions: {}, folder: { path: '/' } })
  const active = line.segments[1]!
  assert.equal(store.beginSend(active, []), packet)
  db.close()
  db = openSessionDatabase(file)
  store = new ConversationSegments(db, () => {})
  assert.throws(() => store.beginSend(active, []), /has not confirmed/)
  const turn: Turn = { id: turnId('second'), status: 'completed', items: [
    { id: itemId('next'), type: 'userMessage', content: typed('Explain the components'), context: splitContextContent([deskContextContent(packet)]).injections },
  ] }
  assert.equal(store.beginSend(active, [turn]), undefined)
  assert.equal(store.pending(active), undefined)
  const next = carryOnPacket([turn], { fromName: 'Middle', title: 'Project', at: 0, manualSwitch: true })
  assert.match(next, /The request:\n> Describe the renderer/)
  assert.match(next, /Explain the components/)
})

test('a switch refuses custom source access, a target with no ordinary choice and a target with extra roots', async t => {
  const h = await start()
  t.after(() => stop(h))
  const target = new FakeRuntime({ id: runtimeId('next') })
  const access = (currentValue: string): ConfigOption => ({ id: 'access', label: 'Access', category: '_permissions', type: 'select',
    currentValue, recommendedValue: 'ask', choices: [{ value: 'ask', label: 'Ask' }, { value: 'read', label: 'Read' },
      { value: 'full', label: 'Full', risk: 'high' }] })
  h.runtime.defaultSessionOptions = async () => [access('ask')]
  // A target whose only choice is elevated has nothing ordinary to open on.
  target.defaultSessionOptions = async () => [{ ...access('full'), recommendedValue: 'full', choices: [{ value: 'full', label: 'Full', risk: 'high' }] }]
  h.host.register(target)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const live = h.runtime.sessions.get(original.id)!
  live.options = () => [access('read')]
  const request = { runtime, sessionId: original.id, targetRuntime: target.info.id, attemptId: 'permission-check' }
  await assert.rejects(h.host.call('session/switchAgent', request), /Access is Read\. Set it to Ask before switching agents\./)
  assert.equal(target.sessions.size, 0)
  live.options = () => [access('ask')]
  await assert.rejects(h.host.call('session/switchAgent', request), /offers no ordinary choice for Access/)
  assert.equal(target.sessions.size, 0)
  target.defaultSessionOptions = async () => []
  const allocate = target.createSession.bind(target)
  target.createSession = async options => {
    const session = await allocate(options)
    await session.updateSettings({ workspaceRoots: [options.cwd, '/'] })
    return session
  }
  await assert.rejects(h.host.call('session/switchAgent', request), /extra workspace folders/)
  assert.equal(await h.host.call('session/conversation', { runtime, sessionId: original.id }), null)
})

test('a conversation on Allow without asking is not carried to another agent', async t => {
  const h = await start()
  t.after(() => stop(h))
  h.runtime.hostApprovalsOffered = true
  const target = new FakeRuntime({ id: runtimeId('next') })
  target.hostApprovalsOffered = true
  h.host.register(target)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  await h.host.call('session/options/set', { runtime, sessionId: original.id, optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' })
  const request = { runtime, sessionId: original.id, targetRuntime: target.info.id, attemptId: 'approvals-check' }
  await assert.rejects(h.host.call('session/switchAgent', request), /Approvals is Allow without asking\. Set it to Ask me before switching agents\./)
  assert.equal(target.sessions.size, 0)
})

test('a conversation whose first turn failed can be switched to another agent', async t => {
  const h = await start()
  t.after(() => stop(h))
  const target = new FakeRuntime({ id: runtimeId('second') })
  h.host.register(target)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const source = { runtime, sessionId: original.id }
  await h.host.call('turn/send', { ...source, input: typed('Describe the project layout') })
  h.runtime.sessions.get(original.id)!.fail('Invalid API key', 'unknown')
  h.runtime.emit({ type: 'error', sessionId: original.id, error: { message: 'Invalid API key', code: 'unknown' } })
  assert.equal(h.host.registry.get(runtime, original.id)?.session.status.type, 'error')
  const conversation = await whenContinuationDecided(() => h.host.call('session/switchAgent', { ...source, targetRuntime: target.info.id, attemptId: 'after-failure' }))
  assert.equal(conversation.segments.length, 2)
})

test('an error that arrives while a turn is still running does not open the switch', async t => {
  const h = await start()
  t.after(() => stop(h))
  const target = new FakeRuntime({ id: runtimeId('second') })
  h.host.register(target)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  await h.host.call('turn/send', { runtime, sessionId: original.id, input: typed('Keep going') })
  h.runtime.emit({ type: 'error', sessionId: original.id, error: { message: 'Stream hiccup', code: 'network' } })
  assert.equal(h.host.registry.get(runtime, original.id)?.session.status.type, 'error')
  await assert.rejects(h.host.call('session/switchAgent', { runtime, sessionId: original.id, targetRuntime: target.info.id, attemptId: 'mid-turn' }), /idle|finish/i)
})
