import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { ComputerEngine, ExtensionKernel, withCallingPlugin, withComputerInvocation, type ComputerControl as ComputerLease, type ComputerHelperTransport } from '@harnessdesk/cordis-host'
import { computerPlugin } from '@harnessdesk/plugins'
import { type Session, type ScopeQuery, type ToolResult } from '@harnessdesk/protocol'
import { Host, StateStore } from '../src/index.js'
import { ComputerControl } from '../src/computer-control.js'
import { ComputerRegistry } from '../src/computer-registry.js'
import { ComputerSettingsStore } from '../src/computer-settings.js'
import { invokeForBridge } from '../src/tool-gateway.js'
import { FakeRuntime, FAKE_RUNTIME_ID } from './fixtures/fake-runtime.js'
import { silent, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

async function rig(t: TestContext, heldWaitMs?: number) {
  const dir = tempDir('hd-computer-life-'), controls: (ComputerLease | null)[] = [], calls: string[] = []
  const settings = new ComputerSettingsStore(join(dir, 'computer.json'))
  await settings.write({ enabled: true, alwaysAllow: [], alwaysDeny: [] })
  let hold = false, host: Host
  const helper: ComputerHelperTransport = { async request(request, signal) {
    calls.push(String(request['operation']))
    if (signal?.aborted) throw new Error('Stopped by the person.')
    switch (request['operation']) {
      case 'permissions': return { accessibility: true, screenRecording: true }
      case 'resolve': return { app: { name: 'Example Notes', bundleId: 'com.example.Notes', pid: 123, frontmost: true } }
      case 'screenshot':
        if (hold) await new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('Stopped by the person.')), { once: true }))
        return { app: 'com.example.Notes', url: 'data:image/png;base64,AA==', width: 100, height: 100, scale: 2 }
      case 'apps': return { apps: [] }
      default: return {}
    }
  } }
  const engine = new ComputerEngine({ helper, getSettings: () => settings.read(), approve: request => host.approveComputer(request), onControl: c => controls.push(c) })
  const kernel = new ExtensionKernel({ computerEngine: engine })
  await kernel.load(computerPlugin)
  host = new Host({ heldWaitMs, logger: silent, state: new StateStore(join(dir, 'state.json')), computer: new ComputerControl(engine, settings), builtinAgents: tempDir('hd-computer-agents-'), catalogRefreshMs: 0 })
  const runtime = new FakeRuntime()
  host.register(runtime)
  await host.start()
  const registry = new ComputerRegistry(kernel, scope => host.computerInvocation(scope))
  t.after(async () => { await kernel.dispose(); await host.dispose() })
  const create = async () => {
    const session = await host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: dir } }) as Session
    await host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: [{ type: 'text', text: 'Use the example app.' }] })
    return session
  }
  const tool = registry.list('tool').find((entry) => entry.name === 'computer_screenshot')
  assert.ok(tool)
  const call = (session: Session): Promise<ToolResult> => invokeForBridge(registry, new Map([['demo-caller', { runtime: String(FAKE_RUNTIME_ID), sessionId: String(session.id) }]]), { namespace: tool.namespace, name: tool.name, args: { app: 'Example Notes' }, caller: 'demo-caller' })
  const approve = async (session: Session) => {
    await until(() => !!host.registry.get(FAKE_RUNTIME_ID, session.id)?.approvals.size)
    const approval = [...host.registry.get(FAKE_RUNTIME_ID, session.id)!.approvals.values()][0]!
    assert.equal(approval.type, 'permission')
    if (approval.type !== 'permission') throw new Error('Expected app approval')
    assert.ok(approval.facts?.some(f => f.label === 'Access' && f.value === 'Full'))
    assert.equal(approval.options[0]?.label, 'Allow for this conversation')
    assert.equal(approval.options[0]?.lasts, 'conversation', 'it says that it goes on')
    await host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, approvalId: approval.id, decision: { type: 'option', optionId: 'allow' } })
  }
  return { host, engine, kernel, settings, runtime, registry, controls, calls, create, call, approve, hold: () => { hold = true } }
}

test('moving a simulator to a conversation says that it stays there', async t => {
  const r = await rig(t), first = await r.create(), second = await r.create()
  const of = (session: Session) => r.host.simulatorClaims({ runtime: FAKE_RUNTIME_ID, sessionId: session.id } as ScopeQuery)
  const device = { udid: '00000000-0000-4000-8000-000000000001', name: 'Example Phone' }
  of(first).hold(device)
  const moving = of(second).request(device)
  await until(() => !!r.host.registry.get(FAKE_RUNTIME_ID, second.id)?.approvals.size)
  const card = [...r.host.registry.get(FAKE_RUNTIME_ID, second.id)!.approvals.values()][0]!
  assert.ok(card.type === 'permission')
  assert.deepEqual(card.options.map((option) => [option.label, option.lasts]), [['Move simulator', 'conversation'], ['Refuse', undefined]])
  await r.host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: second.id, approvalId: card.id, decision: { type: 'option', optionId: 'allow' } })
  await moving
  assert.deepEqual(of(second).held(), [device.udid])
})

test('bridge tools use host approval once per app and release ownership at turn end and close', async t => {
  const r = await rig(t), first = await r.create(), second = await r.create()
  const initial = r.call(first)
  await r.approve(first)
  assert.equal((await initial).ok, true)
  assert.equal((await r.call(first)).ok, true)
  assert.deepEqual(await r.call(second), { ok: false, error: 'The computer is busy with another conversation.' })
  r.runtime.sessions.get(String(first.id))!.finish()
  assert.equal(r.controls.at(-1), null)
  assert.equal(r.host.computerInvocation({ runtime: FAKE_RUNTIME_ID, sessionId: first.id }), undefined)
  const next = r.call(second)
  await r.approve(second)
  assert.equal((await next).ok, true)
  await r.host.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: second.id })
  assert.equal(r.controls.at(-1), null)
  const tool = r.registry.list('tool').find(t => t.name === 'computer_screenshot')!
  assert.deepEqual(await r.registry.invokeTool(tool.id, { app: 'Example Notes' }, {} as ScopeQuery), { ok: false, error: 'Computer use requires a live conversation invocation.' })
})

test('a hook reviewing a live turn holds that turn\'s computer authority, and nothing outside a turn', async t => {
  const r = await rig(t), session = await r.create()
  const seen: string[] = []
  await r.kernel.load({
    manifest: { id: 'computer-hook', name: 'Computer hook', permissions: { computer: true } },
    plugin: { name: 'computer-hook', inject: ['hooks', 'computer'], apply(ctx: any) {
      ctx.hooks.register({ event: 'preToolUse', priority: 1, handle: async () => {
        try { await ctx.computer.apps(); seen.push('listed') } catch (error) { seen.push(error instanceof Error ? error.message : String(error)) }
      } })
    } },
  } as never)
  await new Promise(resolve => setTimeout(resolve, 60))
  const scope = { runtime: FAKE_RUNTIME_ID, sessionId: session.id } as ScopeQuery
  assert.deepEqual(await r.registry.runHooks({ event: 'preToolUse', toolName: 'shell', scope }), { decision: 'allow' })
  r.runtime.sessions.get(String(session.id))!.finish()
  await r.registry.runHooks({ event: 'preToolUse', toolName: 'shell', scope })
  assert.deepEqual(seen, ['listed', 'Computer use requires a live conversation invocation.'])
})

test('Stop, global Esc and closing a conversation cancel in-flight work with the same readable result', async t => {
  for (const stopping of ['stop', 'escape', 'close'] as const) {
    const r = await rig(t), session = await r.create()
    const initial = r.call(session); await r.approve(session); assert.equal((await initial).ok, true)
    r.hold()
    const work = r.call(session)
    await until(() => r.calls.filter(c => c === 'screenshot').length === 2)
    if (stopping === 'escape') await r.host.stopComputerUse(JSON.stringify([String(FAKE_RUNTIME_ID), String(session.id)]))
    else await r.host.call(stopping === 'stop' ? 'turn/interrupt' : 'session/close', { runtime: FAKE_RUNTIME_ID, sessionId: session.id })
    assert.deepEqual(await work, { ok: false, error: 'Stopped by the person.' })
    assert.equal(r.controls.at(-1), null)
  }
})

test('a Stop for a turn that is over leaves the computer with the turn that runs', async t => {
  const r = await rig(t), session = await r.create()
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const record = r.host.registry.get(FAKE_RUNTIME_ID, session.id)!
  const over = String([...record.running][0])
  const shown = (await r.host.call('workspace/thread/read', { id: `${FAKE_RUNTIME_ID}:${session.id}` })).turn!
  r.runtime.sessions.get(String(session.id))!.finish()
  await r.host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Now the other app.' }] })
  const initial = r.call(session); await r.approve(session); assert.equal((await initial).ok, true)
  r.hold()
  const work = r.call(session)
  await until(() => r.calls.filter(c => c === 'screenshot').length === 2)
  assert.deepEqual(await r.host.call('turn/interrupt', { ...at, turn: over }), { ended: true })
  assert.deepEqual(await r.host.call('workspace/stop', { id: `${FAKE_RUNTIME_ID}:${session.id}`, turn: shown }), { ended: true })
  assert.notEqual(r.controls.at(-1), null, 'the new turn still has the app')
  // For the turn that runs it stops the computer with it, at once.
  assert.equal(await r.host.call('turn/interrupt', { ...at, turn: String([...record.running][0]) }), null)
  assert.deepEqual(await work, { ok: false, error: 'Stopped by the person.' })
  assert.equal(r.controls.at(-1), null)
})

test('global Esc stops the indicator owner while another conversation can finish asking for access', async t => {
  const r = await rig(t), first = await r.create(), second = await r.create()
  const waiting = r.call(second)
  await until(() => !!r.host.registry.get(FAKE_RUNTIME_ID, second.id)?.approvals.size)
  const firstWork = r.call(first)
  await r.approve(first)
  assert.equal((await firstWork).ok, true)
  await r.host.stopComputerUse(JSON.stringify([String(FAKE_RUNTIME_ID), String(first.id)]))
  await r.approve(second)
  assert.equal((await waiting).ok, true)
})

test('Stop revokes new computer calls while the runtime is still acknowledging the interrupt', async t => {
  const r = await rig(t), session = await r.create()
  const initial = r.call(session); await r.approve(session); assert.equal((await initial).ok, true)
  const live = r.runtime.sessions.get(String(session.id))!
  const interrupt = live.interrupt.bind(live)
  let acknowledge!: () => void
  live.interrupt = async () => { await new Promise<void>(resolve => { acknowledge = resolve }); await interrupt() }
  const stopping = r.host.call('turn/interrupt', { runtime: FAKE_RUNTIME_ID, sessionId: session.id })
  await until(() => acknowledge !== undefined)
  assert.equal(live.busy, true)
  assert.deepEqual(await r.call(session), { ok: false, error: 'Stopped by the person.' })
  acknowledge(); await stopping
})

test('a still-pending tool cannot borrow a new turn after its host turn has ended', async t => {
  const r = await rig(t), session = await r.create()
  const authority = r.host.computerInvocation({ runtime: FAKE_RUNTIME_ID, sessionId: session.id })!
  let proceed!: () => void
  const work = withComputerInvocation(authority, async () => {
    await new Promise<void>(resolve => { proceed = resolve })
    return r.engine.apps()
  })
  r.runtime.sessions.get(String(session.id))!.finish()
  await r.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: [{ type: 'text', text: 'A different turn.' }] })
  proceed()
  await assert.rejects(work, /live conversation invocation/)
  assert.deepEqual(r.controls, [])
  assert.deepEqual(r.calls, [])
})

test('acknowledging Off stops a replacement owner acquired while the settings write was pending', async t => {
  const r = await rig(t), first = await r.create(), second = await r.create()
  const initial = r.call(first); await r.approve(first); assert.equal((await initial).ok, true)
  const save = r.settings.write.bind(r.settings)
  let commit!: () => void
  r.settings.write = async settings => { await new Promise<void>(resolve => { commit = resolve }); await save(settings) }
  const configuring = r.host.call('computer/configure', { settings: { enabled: false, alwaysAllow: [], alwaysDeny: [] } })
  await until(() => commit !== undefined)
  r.hold()
  const replacement = r.call(second)
  await r.approve(second)
  await until(() => r.calls.filter(c => c === 'screenshot').length === 2)
  commit()
  assert.equal((await configuring).settings.enabled, false)
  assert.equal(r.controls.at(-1), null)
  assert.deepEqual(await replacement, { ok: false, error: 'Stopped by the person.' })
})

test('an idle-before-completion retires native authority until a new turn starts', async t => {
  const r = await rig(t), session = await r.create()
  const initial = r.call(session); await r.approve(session); assert.equal((await initial).ok, true)
  r.engine.stop(JSON.stringify([String(FAKE_RUNTIME_ID), String(session.id)]))
  r.runtime.emit({ type: 'session/status', sessionId: session.id, status: { type: 'idle' } })
  assert.equal(r.host.registry.get(FAKE_RUNTIME_ID, session.id)!.running.size, 1)
  assert.deepEqual(await r.call(session), { ok: false, error: 'Computer use requires a live conversation invocation.' })
  r.runtime.sessions.get(String(session.id))!.finish()
  await r.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: [{ type: 'text', text: 'Continue in a new turn.' }] })
  assert.equal((await r.call(session)).ok, true)
})

test('idle then a new turn cannot resurrect old authority while the old completion is delayed', async t => {
  const r = await rig(t), session = await r.create()
  const authority = r.host.computerInvocation({ runtime: FAKE_RUNTIME_ID, sessionId: session.id })!
  let proceed!: () => void
  const work = withComputerInvocation(authority, async () => { await new Promise<void>(resolve => { proceed = resolve }); return r.engine.apps() })
  r.runtime.emit({ type: 'session/status', sessionId: session.id, status: { type: 'idle' } })
  r.runtime.emit({ type: 'turn/started', sessionId: session.id, turn: { id: 'later-turn' as never, status: 'inProgress', items: [] } })
  assert.equal(r.host.registry.get(FAKE_RUNTIME_ID, session.id)!.running.size, 2)
  assert.ok(r.host.computerInvocation({ runtime: FAKE_RUNTIME_ID, sessionId: session.id }))
  proceed()
  await assert.rejects(work, /live conversation invocation/)
  assert.deepEqual(r.controls, [])
  assert.deepEqual(r.calls, [])
})


test('Stop on an idle conversation does not poison its next computer turn', async t => {
  const r = await rig(t), session = await r.create()
  r.runtime.sessions.get(String(session.id))!.finish()
  await assert.rejects(r.host.call('turn/interrupt', { runtime: FAKE_RUNTIME_ID, sessionId: session.id }), /no turn is currently running/)
  await r.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: [{ type: 'text', text: 'Start a fresh turn.' }] })
  const work = r.call(session)
  await r.approve(session)
  assert.equal((await work).ok, true)
})

test('a new turn clears Stop even without an intervening idle or completion event', async t => {
  const r = await rig(t), session = await r.create()
  const initial = r.call(session); await r.approve(session); assert.equal((await initial).ok, true)
  r.engine.stop(JSON.stringify([String(FAKE_RUNTIME_ID), String(session.id)]))
  assert.deepEqual(await r.call(session), { ok: false, error: 'Stopped by the person.' })
  r.runtime.emit({ type: 'turn/started', sessionId: session.id, turn: { id: 'fresh-turn' as never, status: 'inProgress', items: [] } })
  assert.equal((await r.call(session)).ok, true)
})

test('an unanswered app approval asks again, while an explicit Deny is remembered', async t => {
  const r = await rig(t, 100), session = await r.create()
  const unanswered = await r.call(session)
  assert.equal(unanswered.ok, false)
  if (!unanswered.ok) assert.match(unanswered.error, /unanswered|timed out/i)
  const retry = r.call(session)
  await until(() => !!r.host.registry.get(FAKE_RUNTIME_ID, session.id)?.approvals.size)
  const approval = [...r.host.registry.get(FAKE_RUNTIME_ID, session.id)!.approvals.values()][0]!
  await r.host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, approvalId: approval.id, decision: { type: 'option', optionId: 'refuse' } })
  const denied = await retry
  assert.equal(denied.ok, false)
  if (!denied.ok) assert.match(denied.error, /denied/i)
  const again = await r.call(session)
  assert.deepEqual(again, denied)
  assert.equal(r.host.registry.get(FAKE_RUNTIME_ID, session.id)!.approvals.size, 0)
})


test('Stop during a running turn revokes computer access before its first tool', async t => {
  const r = await rig(t), session = await r.create()
  const live = r.runtime.sessions.get(String(session.id))!
  const interrupt = live.interrupt.bind(live)
  let acknowledge!: () => void
  live.interrupt = async () => { await new Promise<void>(resolve => { acknowledge = resolve }); await interrupt() }
  const stopping = r.host.call('turn/interrupt', { runtime: FAKE_RUNTIME_ID, sessionId: session.id })
  await until(() => acknowledge !== undefined)
  assert.deepEqual(await r.call(session), { ok: false, error: 'Stopped by the person.' })
  assert.deepEqual(r.calls, [])
  assert.deepEqual(r.controls, [])
  acknowledge(); await stopping
})

test('a plugin’s tool that uses the computer for another plugin asks by both names, for that call, and its card goes with the call', async t => {
  const r = await rig(t), session = await r.create()
  const tool = r.registry.list('tool').find((entry) => entry.name === 'computer_screenshot')!
  const cards = () => [...r.host.registry.get(FAKE_RUNTIME_ID, session.id)!.approvals.values()]
  const forPlugin = (signal?: AbortSignal) => withCallingPlugin({ id: 'release', name: 'Release' },
    () => r.registry.invokeTool(tool.id, { app: 'Example Notes' }, { runtime: FAKE_RUNTIME_ID, sessionId: session.id } as ScopeQuery),
    { called: { id: 'word-count', name: 'Word count' }, ...(signal ? { signal } : {}) })
  // The agent itself is allowed this app for the conversation.
  const own = r.call(session); await r.approve(session); assert.equal((await own).ok, true)

  const work = forPlugin()
  await until(() => cards().length === 1)
  const card = cards()[0]!
  assert.ok(card.type === 'permission')
  assert.equal(card.summary, 'Allow computer use of Example Notes?')
  assert.equal(card.reason, 'Asked by Release, through Word count. This agent can see and operate this app on your Mac. Access lasts for this call only.')
  assert.deepEqual(card.options.map((option) => [option.label, option.lasts]), [['Allow once', undefined], ['Deny', undefined]])
  await r.host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, approvalId: card.id, decision: { type: 'option', optionId: 'allow' } })
  assert.equal((await work).ok, true)

  const stop = new AbortController(), stopped = forPlugin(stop.signal)
  await until(() => cards().length === 1)
  stop.abort()
  assert.equal((await stopped).ok, false)
  await until(() => cards().length === 0)
  assert.equal((await r.call(session)).ok, true, 'the agent goes on as it was, without a question')
})
