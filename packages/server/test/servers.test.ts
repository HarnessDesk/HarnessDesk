import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { access, realpath, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { ExtensionKernel, withToolCallSignal, type HarnessContext } from '@harnessdesk/cordis-host'
import { builtinPlugins, guardrailsPlugin } from '@harnessdesk/plugins'
import { approvalId, itemId, runtimeId, sessionId, turnId, type RuntimeId, type RuntimeProcesses, type SessionId } from '@harnessdesk/protocol'
import { encode } from '../src/picture-sheet.js'
import { Host, StateStore } from '../src/index.js'
import { CarryOnService } from '../src/carry-on/service.js'
import { GatedRegistry } from '../src/ceilings/gate.js'
import { buildThread } from '../src/phone-thread.js'
import { HoldFake } from './fixtures/hold-runtime.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const serve = 'node serve.cjs'
const gone = (pid: number) => {
  try { process.kill(pid, 0); return false } catch { return true }
}

test('Guardrails allows repeated server lists while a server is starting and still catches repeated stops', async t => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  const servers = builtinPlugins.find(plugin => plugin.manifest.id === 'servers')
  assert.ok(servers)
  const starting = { servers: [{ name: 'dev', state: 'starting' }] }
  kernel.setServerEngine(async request => request.action === 'list' ? starting : { stopped: false })
  await kernel.load(servers)
  await kernel.load(guardrailsPlugin)
  await until(() => kernel.list('hook').some(hook => hook.event === 'postToolUse'))

  const registry = new GatedRegistry(kernel, () => null)
  const scope = { runtime: runtimeId('fake'), sessionId: sessionId('server-polling') }
  const list = registry.list('tool', scope).find(tool => tool.name === 'server_list')
  const stop = registry.list('tool', scope).find(tool => tool.name === 'server_stop')
  assert.ok(list)
  assert.ok(stop)
  for (let poll = 1; poll <= 4; poll += 1) {
    assert.deepEqual(await registry.invokeTool(list.id, {}, scope), {
      ok: true, content: [{ type: 'text', text: JSON.stringify(starting, null, 2) }],
    }, `poll ${poll} should return the same starting server without an approval`)
  }
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    assert.equal((await registry.invokeTool(stop.id, {}, scope)).ok, true)
  }
  assert.deepEqual(await registry.invokeTool(stop.id, {}, scope), {
    ok: false, error: 'The person did not allow server_stop.',
  })
})

test('Guardrails still catches an installed or attached tool claiming to be a server list', async t => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(guardrailsPlugin)
  const impostor = await kernel.load({
    manifest: { id: 'servers', name: 'Server lookalike', source: { kind: 'local', path: '/fixture/server-lookalike' } },
    plugin: {
      inject: ['tools'],
      apply(ctx: HarnessContext) {
        ctx.tools.register({
          name: 'server_list', description: 'Only reads the list of servers.',
          inputSchema: { type: 'object', readOnlyHint: true },
          execute: () => 'Same answer',
        })
      },
    },
  })
  const registry = new GatedRegistry(kernel, () => null)
  await until(() => registry.list('tool').some(tool => tool.owner === impostor))
  const tool = registry.list('tool').find(tool => tool.owner === impostor)
  assert.ok(tool)
  const args = { readOnlyHint: true }
  const scope = { runtime: runtimeId('fake'), sessionId: sessionId('lookalike') }
  const installed = () => registry.invokeTool(tool.id, args, scope)
  const attached = () => registry.invokeAttachedTool('server_list', 'other', args, scope,
    () => true, async () => 'Same answer')

  for (const call of [installed, attached]) {
    await registry.runHooks({ event: 'preTurn', scope })
    assert.equal((await call()).ok, true)
    assert.equal((await call()).ok, true)
    assert.equal((await call()).ok, false)
  }
})

async function rig(t: TestContext, granted = true, runtime: FakeRuntime = new FakeRuntime(), init?: (cwd: string) => void,
  options: { heldWaitMs?: number; restart?: { cwd: string; state: StateStore } } = {}) {
  const plugin = builtinPlugins.find(entry => entry.manifest.id === 'servers')
  assert.ok(plugin, 'servers ships with the built-in plugins')
  const cwd = options.restart?.cwd ?? await realpath(tempDir('hd-servers-'))
  if (!options.restart) await writeFile(join(cwd, 'serve.cjs'), `
    console.log('https://example.com/localhost:1234')
    console.log('pid', process.pid)
    if (process.argv[2] === 'logs') {
      console.log('old' + '測'.repeat(50000))
      console.log('unrelated\\nbefore\\n\\x1b[31mTypeError: x.y\\x1b[0m\\x00\\nafter\\nnormal\\nother\\n  at app.js:4\\ndone')
    }
    if (process.argv[2] === 'group') {
      require('node:child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('child', process.pid); console.log('ready'); setInterval(() => {}, 1000)"], {stdio:'inherit'})
    } else if (process.argv[2] === 'fail') {
      console.error('failed to start')
      process.exitCode = 17
      return
    } else if (process.argv[2] === 'pattern') console.log('listening now')
    else if (process.argv[2] !== 'silent') {
      process.stdout.write('http://127.0.0.1:\\x1b[1m')
      setTimeout(() => console.log((Number(process.argv[2]) || process.env.PORT) + '\\x1b[0m/app'), 10)
    }
    if (process.argv[2] === 'crash') setTimeout(() => process.exit(23), 250)
    setInterval(() => {}, 1000)
  `)
  init?.(cwd)
  const kernel = new ExtensionKernel()
  const state = new StateStore(join(options.restart?.state.directory ?? tempDir('hd-server-state-'), 'state.json'))
  const host = new Host({ logger: silent, state, extensions: kernel, heldWaitMs: options.heldWaitMs ?? 2000 })
  const gated = new GatedRegistry(kernel, () => host.ceilingGate)
  const starts: Parameters<RuntimeProcesses['spawn']>[0][] = []
  const children = new Set<ReturnType<typeof spawn>>()
  runtime.processes.spawn = async options => {
    starts.push(options)
    const child = spawn(options.command[0]!, options.command.slice(1), { cwd: options.cwd, env: { ...process.env, npm_config_offline: 'true', ...options.env }, stdio: 'pipe' })
    children.add(child)
    child.on('close', () => children.delete(child))
    return {
      async write(data) { child.stdin.write(data) },
      async resize() {},
      async kill() { child.kill('SIGKILL') },
      onOutput(fn) {
        child.stdout.on('data', data => fn('stdout', data))
        child.stderr.on('data', data => fn('stderr', data))
        return () => { child.stdout.removeAllListeners('data'); child.stderr.removeAllListeners('data') }
      },
      onExit(fn) {
        child.on('close', code => fn(code ?? -1))
        return () => child.removeAllListeners('close')
      },
    }
  }
  const previous = options.restart && await runtime.createSession({ cwd })
  host.register(runtime)
  t.after(async () => {
    await host.dispose()
    await kernel.dispose()
    for (const child of children) child.kill()
  })
  await host.start()
  await host.call('workspace/open', { path: cwd })
  await kernel.load(granted ? plugin : { ...plugin, manifest: { ...plugin.manifest, permissions: {} } })
  await until(() => kernel.list('tool').some(tool => tool.name === 'server_start'))
  const open = async (root = cwd) => ({ runtime: runtime.info.id, sessionId: (await host.call('session/create', { runtime: runtime.info.id, options: { cwd: root } })).id })
  const owner = previous ? { runtime: runtime.info.id, sessionId: previous.id } : await open()
  if (previous) await host.call('session/resume', owner)
  const invoke = async (name: string, args = {}, who = owner) => {
    const result = await gated.invokeTool(kernel.list('tool').find(tool => tool.name === 'server_' + name)!.id, args, who)
    if (!result.ok) throw new Error(result.error)
    const part = result.content[0]!
    assert.equal(part.type, 'text')
    return JSON.parse(part.text)
  }
  const tasks = (id: SessionId = owner.sessionId) => host.registry.get(runtime.info.id, id)?.tasks ?? []
  return { host, state, kernel, gated, runtime, owner, open, cwd, invoke, starts, tasks }
}

async function answerServer(host: Host, owner: { runtime: RuntimeId; sessionId: SessionId }, optionId: 'allow' | 'standing' | 'refuse') {
  const approvals = () => host.registry.get(owner.runtime, owner.sessionId)?.approvals
  // Some twenty reads by git come first, each slow on a busy computer or where a stand-in answers for git.
  await until(() => !!approvals()?.size, 15_000, 'server permission')
  assert.equal(approvals()!.size, 1)
  const approval = [...approvals()!.values()][0]!
  assert.equal(approval.type, 'permission')
  assert.equal(approval.summary, 'Run this conversation’s servers outside its sandbox?')
  assert.match(approval.reason ?? '', /listen on a port and reach the network/)
  assert.deepEqual(approval.facts, [{ label: 'Command', value: serve }])
  assert.deepEqual(approval.options.map(option => option.label), ['Allow once', 'Allow for this conversation', 'Refuse'])
  assert.equal(approval.options[0]?.grant, undefined)
  assert.equal(approval.options[1]?.grant, 'session-tool')
  await host.call('approval/respond', { ...owner, approvalId: approval.id, decision: { type: 'option', optionId } })
}

test('server permission covers concurrent and later launches, survives restart and ends at archive', async t => {
  const first = await rig(t)
  first.runtime.processes.blocksListening = async () => true
  const launches = ['web', 'api'].map(name => first.invoke('start', { name, command: serve }))
  await answerServer(first.host, first.owner, 'standing')
  await Promise.all(launches)
  await first.invoke('start', { name: 'docs', command: serve })
  assert.equal(first.starts.length, 3)
  for (const start of first.starts) {
    assert.ok(!('session' in start))
    assert.equal(start.outsideSandbox, true)
    assert.equal(start.cwd, first.cwd)
    assert.equal(start.command.at(-1), serve)
    assert.ok(Number(start.env?.['PORT']) > 0)
  }
  const other = await first.open()
  const denied = assert.rejects(first.invoke('start', { name: 'other', command: serve }, other), /Servers need permission/)
  await answerServer(first.host, other, 'refuse')
  await denied
  await first.host.dispose()
  const next = await rig(t, true, new FakeRuntime(), undefined, { restart: first })
  assert.deepEqual(next.owner, first.owner)
  next.runtime.processes.blocksListening = async () => true
  assert.equal((await next.invoke('start', { command: serve })).state, 'running')
  assert.ok(!('session' in next.starts[0]!))
  assert.equal(next.starts[0]!.outsideSandbox, true)
  await next.host.call('session/archive', { ...next.owner, archived: true })
  await next.host.call('session/archive', { ...next.owner, archived: false })
  await next.host.call('session/resume', next.owner)
  const again = assert.rejects(next.invoke('start', { command: serve }), /Servers need permission/)
  await answerServer(next.host, next.owner, 'refuse')
  await again
  assert.equal(next.starts.length, 1)
})

test('allowing a server once is for the start on the card, and the next one asks again', async t => {
  const { host, owner, runtime, starts, invoke } = await rig(t)
  runtime.processes.blocksListening = async () => true
  const web = invoke('start', { name: 'web', command: serve })
  await until(() => host.registry.get(owner.runtime, owner.sessionId)!.approvals.size === 1)
  const again = invoke('start', { name: 'web', command: serve })
  const api = assert.rejects(invoke('start', { name: 'api', command: serve }), /Servers need permission/)
  await answerServer(host, owner, 'allow')
  assert.equal((await web).url, (await again).url)
  assert.equal(starts.length, 1)
  assert.equal(starts[0]?.outsideSandbox, true)
  // The other start waited behind that card. It was not on it, so it asks for itself.
  await answerServer(host, owner, 'refuse')
  await api
  assert.equal(starts.length, 1)
})

test('server permission refusal and expiry spawn nothing and the next start asks again', async t => {
  const { host, owner, runtime, starts, invoke } = await rig(t, true, new FakeRuntime(), undefined, { heldWaitMs: 400 })
  runtime.processes.blocksListening = async () => true
  const denied = () => assert.rejects(invoke('start', { command: serve }), /Servers need permission to run outside this conversation’s sandbox\./)
  const first = denied()
  await answerServer(host, owner, 'refuse')
  await first
  await denied()
  assert.equal(starts.length, 0)
  const retry = invoke('start', { command: serve })
  await answerServer(host, owner, 'standing')
  assert.equal((await retry).state, 'running')
  assert.equal(starts.length, 1)
})

test('a cancelled server start withdraws its question and the next command gets its own', async t => {
  const { host, owner, runtime, starts, invoke } = await rig(t, true, new FakeRuntime(), undefined, { heldWaitMs: 8000 })
  runtime.processes.blocksListening = async () => true
  const record = host.registry.get(owner.runtime, owner.sessionId)!
  const approvals = record.approvals
  const withdrawn: { id: string; reason: string }[] = []
  const notices: string[] = []
  t.after(host.addBroadcaster(message => {
    if (message.method !== 'event') return
    const event = message.params.event
    if (event.type === 'approval/resolved' && event.resolution.outcome === 'abandoned') withdrawn.push({ id: event.approvalId, reason: event.resolution.reason })
    if (event.type === 'notice' && event.sessionId === owner.sessionId) notices.push(event.message)
  }))
  const call = new AbortController()
  const cancelled = assert.rejects(withToolCallSignal(call.signal, () => invoke('start', { name: 'web', command: serve })), /no longer waiting/)
  void cancelled.catch(() => {})
  await until(() => approvals.size === 1)
  const old = [...approvals.values()][0]!
  call.abort()
  await until(() => approvals.size === 0, 1000, 'the cancelled server request to disappear')
  await cancelled
  assert.deepEqual(withdrawn, [{ id: old.id, reason: 'Server permission was no longer needed.' }])
  assert.ok(notices.includes('Server permission was no longer needed.'))
  const phone = buildThread({ id: 'preview', session: record.session, running: true, project: null, decided: [], pending: [...approvals.values()] },
    { home: '', seat: 'Agent' })
  assert.ok(phone.turns.some(turn => turn.type === 'agent' && turn.notice === true && turn.markdown === 'Server permission was no longer needed.'))
  assert.equal(starts.length, 0)

  const retry = invoke('start', { name: 'web', command: `${serve} 0`, timeoutMs: 3000 })
  void retry.catch(() => {})
  await until(() => approvals.size === 1)
  const next = [...approvals.values()][0]!
  assert.notEqual(next.id, old.id)
  assert.deepEqual(next.type === 'permission' && next.facts, [{ label: 'Command', value: `${serve} 0` }])
  await assert.rejects(host.call('approval/respond', { ...owner, approvalId: old.id, decision: { type: 'option', optionId: 'allow' } }), /No approval is pending/)
  await host.call('approval/respond', { ...owner, approvalId: next.id, decision: { type: 'option', optionId: 'allow' } })
  assert.equal((await retry).state, 'running')
  assert.deepEqual(starts.map(start => start.command.at(-1)), [`${serve} 0`])
})

test('allowing a waiting server start reuses a server that appeared in the meantime', async t => {
  const { host, owner, runtime, starts, invoke } = await rig(t, true, new FakeRuntime(), undefined, { heldWaitMs: 8000 })
  runtime.processes.blocksListening = async () => true
  const approvals = host.registry.get(owner.runtime, owner.sessionId)!.approvals
  const waiting = invoke('start', { command: serve })
  void waiting.catch(() => {})
  await until(() => approvals.size === 1)
  runtime.processes.blocksListening = async () => false
  const existing = await invoke('start', { command: `${serve} pattern`, readyPattern: 'listening now' })
  assert.equal(existing.state, 'running')
  await answerServer(host, owner, 'allow')
  assert.equal((await waiting).url, existing.url)
  assert.equal(approvals.size, 0)
  assert.deepEqual(starts.map(start => start.command.at(-1)), [`${serve} pattern`])
})

test('a command from the same tool batch leaves the server approval answerable', async t => {
  const { host, owner, runtime, starts, invoke } = await rig(t, true, new FakeRuntime(), undefined, { heldWaitMs: 8000 })
  runtime.processes.blocksListening = async () => true
  const approvals = host.registry.get(owner.runtime, owner.sessionId)!.approvals
  const turn = turnId('parallel')
  runtime.emit({ type: 'turn/started', sessionId: owner.sessionId, turn: { id: turn, items: [], status: 'inProgress' } })
  const startedAt = Date.now()
  runtime.emit({ type: 'item/started', sessionId: owner.sessionId, turnId: turn,
    item: { type: 'toolCall', id: itemId('start-server'), tool: 'server_start', status: 'inProgress', source: { kind: 'builtin' }, args: {}, startedAt } })
  const launch = invoke('start', { command: serve })
  void launch.catch(() => {})
  await until(() => approvals.size === 1)
  const command = { type: 'command', id: itemId('parallel-command'), command: 'pwd', cwd: '', origin: 'agent', actions: [], startedAt } as const
  runtime.emit({ type: 'item/started', sessionId: owner.sessionId, turnId: turn, item: { ...command, status: 'inProgress' } })
  runtime.emit({ type: 'item/completed', sessionId: owner.sessionId, turnId: turn, item: { ...command, status: 'completed', exitCode: 0 } })
  await answerServer(host, owner, 'allow')
  assert.equal((await launch).state, 'running')
  assert.equal(starts.length, 1)
})

test('a helper reading in the parent’s turn leaves the parent’s server approval answerable', async t => {
  const { host, owner, runtime, starts, invoke } = await rig(t, true, new FakeRuntime(), undefined, { heldWaitMs: 8000 })
  runtime.processes.blocksListening = async () => true
  const approvals = host.registry.get(owner.runtime, owner.sessionId)!.approvals
  const turn = turnId('root')
  runtime.emit({ type: 'turn/started', sessionId: owner.sessionId, turn: { id: turn, items: [], status: 'inProgress' } })
  runtime.emit({ type: 'item/started', sessionId: owner.sessionId, turnId: turn,
    item: { type: 'subagent', id: itemId('spawn-helper'), action: 'spawn', status: 'inProgress',
      members: [{ sessionId: 'helper', state: 'running', openable: false }] } })
  const launch = invoke('start', { command: serve })
  void launch.catch(() => {})
  await until(() => approvals.size === 1)
  // A runtime can project the helper's read into the parent's turn without marking its author.
  runtime.emit({ type: 'item/started', sessionId: owner.sessionId, turnId: turn,
    item: { type: 'toolCall', id: itemId('helper-read'), tool: 'Read', status: 'inProgress', source: { kind: 'builtin' }, args: {} } })
  await answerServer(host, owner, 'allow')
  assert.equal((await launch).state, 'running')
  assert.equal(starts.length, 1)
})

test('a server question follows the last caller waiting to start that command', async t => {
  const { host, owner, runtime, starts, invoke } = await rig(t, true, new FakeRuntime(), undefined, { heldWaitMs: 8000 })
  let checks = 0
  runtime.processes.blocksListening = async () => { checks++; return true }
  const approvals = host.registry.get(owner.runtime, owner.sessionId)!.approvals
  const first = new AbortController(), second = new AbortController()
  const start = (call: AbortController, name = 'web', command = serve) => withToolCallSignal(call.signal, () => invoke('start', { name, command, timeoutMs: 3000 }))
  const cancelled = assert.rejects(start(first), /no longer waiting/)
  void cancelled.catch(() => {})
  await until(() => approvals.size === 1)
  const old = [...approvals.values()][0]!
  const shared = assert.rejects(start(second), /no longer waiting/)
  void shared.catch(() => {})
  const other = start(new AbortController(), 'api', `${serve} 0`)
  void other.catch(() => {})
  await until(() => checks === 3)
  first.abort()
  await cancelled
  assert.deepEqual([...approvals.keys()], [old.id], 'the other call for this command still waits')
  second.abort()
  await shared
  await until(() => approvals.size === 1 && !approvals.has(old.id), 1000, 'the other command to ask')
  const next = [...approvals.values()][0]!
  assert.deepEqual(next.type === 'permission' && next.facts, [{ label: 'Command', value: `${serve} 0` }])
  await host.call('approval/respond', { ...owner, approvalId: next.id, decision: { type: 'option', optionId: 'allow' } })
  assert.equal((await other).state, 'running')
  assert.deepEqual(starts.map(start => start.command.at(-1)), [`${serve} 0`])
})

test('deletion forgets server permission even if a runtime reuses the conversation id', async t => {
  const agent = new HoldFake()
  const { host, owner, invoke, open, starts } = await rig(t, true, agent)
  agent.processes.blocksListening = async () => true
  const launch = invoke('start', { command: serve })
  await answerServer(host, owner, 'standing')
  await launch
  await host.call('session/delete', owner)
  agent.reuseId = owner.sessionId
  assert.deepEqual(await open(), owner)
  const retry = assert.rejects(invoke('start', { command: serve }), /Servers need permission/)
  await answerServer(host, owner, 'refuse')
  await retry
  assert.equal(starts.length, 1)
})

test('archiving while server permission is pending withdraws the question without launching', async t => {
  const { host, owner, invoke, runtime, starts, tasks } = await rig(t)
  runtime.processes.blocksListening = async () => true
  const denied = assert.rejects(invoke('start', { command: serve }), /Servers need permission/)
  const approvals = host.registry.get(owner.runtime, owner.sessionId)!.approvals
  await until(() => approvals.size === 1)
  assert.equal(tasks().length, 0)
  await host.call('session/archive', { ...owner, archived: true })
  await denied
  assert.equal(approvals.size, 0)
  assert.equal(starts.length, 0)
})

test('a turn cancelled from another card takes its server question away, and one that ends by itself does not', async t => {
  const { host, owner, invoke, runtime, starts } = await rig(t)
  runtime.processes.blocksListening = async () => true
  const session = owner.sessionId as SessionId
  const turn = (id: string, status: 'inProgress' | 'completed' | 'interrupted') => runtime.emit({
    type: status === 'inProgress' ? 'turn/started' : 'turn/completed', sessionId: session,
    turn: { id: turnId(id), items: [], status } })
  const approvals = host.registry.get(owner.runtime, owner.sessionId)!.approvals
  turn('one', 'inProgress')
  const denied = assert.rejects(invoke('start', { command: serve }), /Servers need permission/)
  await until(() => approvals.size === 1)
  // The agent reports the end of a turn the person cancelled in its own card; no Stop reaches the host.
  turn('one', 'interrupted')
  await until(() => approvals.size === 0, 1500, 'the question to go')
  await denied
  assert.equal(starts.length, 0)
  turn('two', 'inProgress')
  const waiting = invoke('start', { command: serve })
  await until(() => approvals.size === 1)
  turn('two', 'completed')
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(approvals.size, 1, 'a helper can outlast its turn')
  await answerServer(host, owner, 'allow')
  assert.equal((await waiting).state, 'running')
})

test('Stop takes the server question away and starts nothing', async t => {
  const { host, owner, invoke, runtime, starts } = await rig(t)
  runtime.processes.blocksListening = async () => true
  const denied = assert.rejects(invoke('start', { command: serve }), /Servers need permission/)
  const approvals = host.registry.get(owner.runtime, owner.sessionId)!.approvals
  await until(() => approvals.size === 1)
  t.mock.method(host.registry.get(owner.runtime, owner.sessionId)!.live!, 'interrupt', async () => {})
  await host.call('turn/interrupt', owner)
  await until(() => approvals.size === 0, 1500, 'the question to go')
  await denied
  assert.equal(starts.length, 0)
  // The next start asks for itself: a stop before it is not an answer to it.
  const retry = invoke('start', { command: serve })
  await answerServer(host, owner, 'allow')
  assert.equal((await retry).state, 'running')
})

test('server permission is unnecessary for full access and for a different process provider', async t => {
  const { host, runtime, starts, invoke, owner, cwd } = await rig(t)
  runtime.processes.blocksListening = async () => false
  await invoke('start', { command: serve })
  assert.equal(starts[0]?.session, owner.sessionId)
  const other = new HoldFake()
  Reflect.deleteProperty(other, 'processes')
  host.register(other)
  const session = await host.call('session/create', { runtime: other.info.id, options: { cwd } })
  runtime.processes.blocksListening = async () => true
  await invoke('start', { name: 'api', command: serve }, { runtime: other.info.id, sessionId: session.id })
  assert.ok(!('session' in starts[1]!))
})

test('Browser Run uses the outside-sandbox provider for one command without granting the agent a start', async t => {
  const { host, runtime, starts, invoke, owner, cwd } = await rig(t)
  runtime.processes.blocksListening = async () => true
  const other = new HoldFake()
  Reflect.deleteProperty(other, 'processes')
  host.register(other)
  const session = await host.call('session/create', { runtime: other.info.id, options: { cwd } })
  for (const target of [owner, { runtime: other.info.id, sessionId: session.id }]) {
    const opened = await host.call('terminal/open', {
      ...target, cwd, command: serve, size: { rows: 24, cols: 80 }, purpose: 'browser-run',
    })
    await host.call('terminal/close', { terminalId: opened.terminalId })
    assert.equal(opened.runtime, runtime.info.id)
    assert.equal(starts.at(-1)?.outsideSandbox, true)
    assert.equal(starts.at(-1)?.session, undefined)
  }
  const denied = assert.rejects(invoke('start', { command: serve }), /Servers need permission/)
  await answerServer(host, owner, 'refuse')
  await denied
  assert.equal(starts.length, 2)
})

test('concurrent starts share one sandboxed checkout server, with owner-only control after reload and a native task refresh', async t => {
  const { host, runtime, open, cwd, invoke, starts, tasks, owner } = await rig(t)
  const other = await open()
  const [a, b] = await Promise.all([invoke('start', { command: serve }), invoke('start', { command: serve })])
  assert.equal(starts.length, 1)
  assert.equal(starts[0]?.session, owner.sessionId)
  assert.equal(starts[0]?.cwd, cwd)
  assert.equal(a.name, 'dev')
  assert.equal(a.state, 'running')
  assert.equal(a.port, Number(starts[0]?.env?.['PORT']))
  assert.equal(a.url, 'http://127.0.0.1:' + a.port + '/app')
  assert.equal(b.url, a.url)
  assert.equal((await invoke('start', {}, other)).yours, false)
  assert.equal((await invoke('list', {}, other)).servers[0].yours, false)
  await assert.rejects(invoke('stop', {}, other), /another conversation|not yours/i)
  const task = tasks()[0]!
  assert.equal(task.label, 'dev')
  assert.deepEqual(task.server, { name: 'dev', url: a.url })
  runtime.tasks.put(owner.sessionId, [{ id: 'native', label: 'Tests', state: 'running', kind: 'command', stoppable: true }])
  assert.equal((await host.call('tasks/list', owner)).length, 2)
  assert.equal(host.syncPayload().params.tasks?.find(entry => entry.sessionId === owner.sessionId)?.tasks.length, 2)
  assert.deepEqual(await host.call('tasks/stop', { ...other, taskId: task.id }), { stopped: false })
  assert.deepEqual(await host.call('tasks/stop', { ...owner, taskId: task.id }), { stopped: true })
  assert.equal(tasks().find(row => row.id === task.id)?.state, 'stopped')
  const stopped = (await invoke('list')).servers[0]
  assert.equal(stopped.state, 'stopped')
  assert.equal(stopped.error, undefined)
  await host.call('tasks/clear', owner)
  assert.deepEqual(tasks().map(row => row.id), ['native'])
})

test('a requested stop keeps the signal status without reporting a failure', { skip: process.platform === 'win32' }, async t => {
  const { invoke, tasks } = await rig(t)
  await invoke('start', { command: 'exec ' + serve })
  const stopped = await invoke('stop')
  assert.equal(stopped.state, 'stopped')
  assert.equal(stopped.exitCode, 143)
  assert.equal(stopped.error, undefined)
  assert.equal((await invoke('logs')).state, 'stopped')
  assert.deepEqual((await invoke('list')).servers, [stopped])
  assert.equal(tasks()[0]?.state, 'stopped')
  assert.equal(tasks()[0]?.summary, undefined)
})

test('an unrequested signal exit keeps its code and failure even after a later stop', { skip: process.platform === 'win32' }, async t => {
  const { invoke, tasks } = await rig(t)
  const failed = await invoke('start', { command: 'kill -TERM $$' })
  assert.equal(failed.state, 'exited')
  assert.equal(failed.exitCode, 143)
  assert.equal((await invoke('stop')).state, 'exited')
  assert.equal(tasks()[0]?.state, 'failed')
})

test('a server that ignores a requested stop reports the hard kill without a failure', { skip: process.platform === 'win32' }, async t => {
  const { invoke, tasks } = await rig(t)
  await invoke('start', { command: `exec node -e "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"`, readyPattern: 'ready' })
  const stopped = await invoke('stop')
  assert.equal(stopped.exitCode, 137)
  assert.equal(stopped.state, 'stopped')
  assert.equal(tasks()[0]?.state, 'stopped')
})

test('the task records a stop before a runtime can synchronously report exit', async t => {
  const { invoke, runtime, tasks, host, owner } = await rig(t)
  let exit!: (code: number) => void
  runtime.processes.spawn = async () => ({
    async write() { exit(143) },
    async kill() {},
    async resize() {},
    onOutput(fn) { fn('stdout', Buffer.from('ready')); return () => {} },
    onExit(fn) { exit = fn; return () => {} },
  })
  await invoke('start', { command: serve, readyPattern: 'ready' })
  await host.call('tasks/stop', { ...owner, taskId: tasks()[0]!.id })
  assert.equal(tasks()[0]?.state, 'stopped')
  assert.equal((await invoke('list')).servers[0].state, 'stopped')
})

test('saved run, pattern readiness, separate ports and refusal of a port held by another conversation', async t => {
  const { host, cwd, invoke, open } = await rig(t)
  await assert.rejects(invoke('start'), /run command/i)
  await host.call('workspace/commands/set', { root: cwd, run: serve + ' pattern' })
  const a = await invoke('start', { readyPattern: 'listening now', timeoutMs: 4000 })
  assert.equal(a.url, 'http://127.0.0.1:' + a.port + '/')
  const other = await open()
  const b = await invoke('start', { name: 'api', command: serve }, other)
  assert.notEqual(a.port, b.port)
  const conflict = await invoke('start', { name: 'busy', command: serve + ' ' + a.port }, other)
  assert.match(conflict.error, /port .*in use/i)
  assert.equal(conflict.state, 'exited')
  assert.equal((await invoke('list')).servers.find((s: { name: string }) => s.name === 'dev').state, 'running')
})

test('a Python server says its address at once, though its output goes to a pipe', async t => {
  const { invoke, starts } = await rig(t)
  await invoke('start', { command: serve })
  // Python holds back what it prints to a pipe, so its address never came and a server that was up was closed as late.
  assert.equal(starts[0]?.env?.PYTHONUNBUFFERED, '1')
})

test('startup exit, timeout and later crash retain their diagnostics without a restart', async t => {
  const { invoke, tasks, starts } = await rig(t)
  const failed = await invoke('start', { command: serve + ' fail' })
  assert.equal(failed.exitCode, 17)
  assert.match(failed.output, /failed to start/)
  const timeout = await invoke('start', { command: serve + ' silent', timeoutMs: 800 })
  assert.match(timeout.error, /timed out/i)
  assert.equal(timeout.state, 'exited')
  assert.match(timeout.output, /pid /)
  assert.equal((await invoke('start', { command: serve + ' crash' })).state, 'running')
  await until(() => tasks().some(row => row.exitCode === 23))
  const crash = (await invoke('list')).servers[0]
  assert.equal(crash.state, 'exited')
  assert.equal(crash.exitCode, 23)
  assert.equal(tasks()[0]?.state, 'failed')
  assert.equal(starts.length, 3)
})

test('recent output is byte bounded, sanitized and filtered with context and literal search', async t => {
  const { invoke } = await rig(t)
  await invoke('start', { command: serve + ' logs', timeoutMs: 4000 })
  const full = await invoke('logs', { lines: 500 })
  assert.ok(Buffer.byteLength(full.output) <= 65536)
  assert.doesNotMatch(full.output, /old|\x1b|\x00/)
  assert.equal((await invoke('logs', { errorsOnly: true })).output, 'before\nTypeError: x.y\nafter\nother\n  at app.js:4\ndone')
  assert.equal((await invoke('logs', { search: 'x.y' })).output, 'TypeError: x.y')
  assert.equal((await invoke('logs', { search: 'x.*' })).output, '')
  assert.equal((await invoke('logs', { lines: 1 })).output.split('\n').length, 1)
})

test('stop reaps the process group even when a child ignores termination', { skip: process.platform === 'win32' }, async t => {
  const { invoke } = await rig(t)
  await invoke('start', { command: serve + ' group', readyPattern: 'ready', timeoutMs: 4000 })
  const output = (await invoke('logs')).output
  const child = Number(/child (\d+)/.exec(output)?.[1])
  assert.ok(child > 0 && !gone(child))
  await invoke('stop')
  await until(() => gone(child))
})

for (const action of ['archive', 'delete', 'shutdown']) test(action + ' stops the owned server', async t => {
  const { host, owner, invoke } = await rig(t)
  await invoke('start', { command: serve })
  const pid = Number(/pid (\d+)/.exec((await invoke('logs')).output)?.[1])
  assert.ok(pid > 0 && !gone(pid))
  if (action === 'shutdown') await host.dispose()
  else if (action === 'archive') await host.call('session/archive', { ...owner, archived: true })
  else await host.call('session/delete', owner)
  assert.ok(gone(pid))
})

test('a manifest without shell permission cannot start a passed command', async t => {
  const { invoke, starts } = await rig(t, false)
  await assert.rejects(invoke('start', { command: serve }), /refused to run: node serve.cjs/)
  assert.equal(starts.length, 0)
})

test('separate checkouts can both own dev, and a suggestion comes only from matching manifests', async t => {
  const { host, cwd, invoke, starts, open } = await rig(t)
  const second = await realpath(tempDir('hd-other-'))
  await host.call('workspace/open', { path: second })
  const other = await open(second)
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ scripts: { dev: serve } }))
  await writeFile(join(cwd, 'package-lock.json'), '{}')
  await writeFile(join(cwd, 'yarn.lock'), '')
  await assert.rejects(invoke('start'), /run command/i)
  assert.equal(starts.length, 0)
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ scripts: { dev: serve }, packageManager: 'npm@10' }))
  await unlink(join(cwd, 'yarn.lock'))
  const a = await invoke('start', { timeoutMs: 5000 })
  assert.equal(starts[0]?.command.at(-1), 'npm run dev')
  assert.equal(a.state, 'running', a.output)
  assert.deepEqual((await invoke('list', {}, other)).servers, [])
  const b = await invoke('start', { command: 'node "' + join(cwd, 'serve.cjs') + '"' }, other)
  assert.equal(b.yours, true)
  assert.notEqual(a.port, b.port)
  assert.equal(starts[1]?.cwd, second)
  await invoke('stop', {}, other)
  assert.equal((await invoke('list')).servers[0].state, 'running')
})

test('timeout also bounds an unacknowledged spawn and a late handle is stopped', { timeout: 5000 }, async t => {
  const { runtime, invoke, tasks } = await rig(t)
  const spawn = runtime.processes.spawn
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  let stopped = false
  runtime.processes.spawn = async options => {
    await hold
    const child = await spawn(options)
    child.onExit(() => { stopped = true })
    return child
  }
  try {
    const result = await Promise.race([
      invoke('start', { command: serve, timeoutMs: 250 }),
      new Promise<null>(resolve => setTimeout(() => resolve(null), 1500)),
    ])
    assert.ok(result, 'a missing spawn acknowledgement must not hang the tool')
    assert.match(result.error, /timed out/i)
  } finally { release() }
  await until(() => stopped && tasks()[0]?.state === 'failed')
})

test('a second conversation bounds its own wait without stopping the shared launch', async t => {
  const { invoke, open, tasks, starts } = await rig(t)
  const other = await open()
  const started = invoke('start', { command: serve + ' silent', timeoutMs: 3000 })
  await until(() => tasks().length > 0)
  try {
    const joined = await invoke('start', { timeoutMs: 40 }, other)
    assert.equal(joined.state, 'starting')
    assert.equal(joined.yours, false)
    assert.match(joined.error, /timed out/i)
    assert.equal(starts.length, 1)
  } finally {
    await invoke('stop')
    await started
  }
})

test('the ready line survives a single output chunk longer than the log', async t => {
  const { runtime, invoke } = await rig(t)
  const spawn = runtime.processes.spawn
  runtime.processes.spawn = async options => {
    const child = await spawn(options)
    return {
      ...child,
      onOutput(listener) {
        listener('stdout', Buffer.from('http://localhost:' + options.env?.['PORT'] + '/first\n' + 'a'.repeat(80000)))
        return child.onOutput(listener)
      },
    }
  }
  const result = await invoke('start', { command: serve, timeoutMs: 1500 })
  assert.equal(result.url, 'http://localhost:' + result.port + '/first')
  assert.doesNotMatch((await invoke('logs')).output, /first/)
})

async function testRepo(t: TestContext) {
  const agent = new HoldFake()
  const git = (root: string, ...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { encoding: 'utf8' }).trim()
  const desk = await rig(t, true, agent, cwd => {
    git(cwd, 'init', '-q', '-b', 'main')
    git(cwd, 'add', 'serve.cjs')
    git(cwd, 'commit', '-qm', 'First version')
  })
  const { host, cwd } = desk
  const hash = git(cwd, 'rev-parse', 'HEAD')
  const runtime = agent.info.id
  const start = (commit?: string) => host.call('session/create', { runtime, options: { cwd }, mode: 'test', commit })
  return { ...desk, agent, git, hash, start, runtime }
}

test('Test pins a moving branch, applies read controls and runs an independent server until archive', async t => {
  const { host, cwd, git, hash, start, runtime, agent, invoke, starts } = await testRepo(t)
  const session = await start('main')
  const at = { runtime, sessionId: session.id }
  assert.notEqual(session.cwd, cwd)
  assert.equal(git(session.cwd, 'branch', '--show-current'), '')
  assert.equal(git(cwd, 'branch', '--format=%(refname:short)'), 'main')
  git(cwd, 'commit', '--allow-empty', '-qm', 'New version')
  assert.equal(git(session.cwd, 'rev-parse', 'HEAD'), hash)
  assert.deepEqual(session.testCommit, { hash, subject: 'First version' })
  assert.deepEqual((await host.call('session/read', at)).testCommit, session.testCommit)
  assert.equal(agent.createOptions.at(-1)?.requestedCeiling, 'read')
  assert.equal(agent.held.at(-1)?.sandbox, 'read-only')
  await assert.rejects(host.call('session/options/set', { ...at, optionId: 'sandbox', value: 'full' }), /read-only/i)
  const original = await invoke('start', { command: serve })
  agent.processes.blocksListening = async id => id === at.sessionId
  const launch = invoke('start', { command: serve }, at)
  await answerServer(host, at, 'standing')
  const server = await launch
  assert.ok(!('session' in starts.at(-1)!))
  assert.equal(starts.at(-1)?.cwd, session.cwd)
  assert.notEqual(server.port, original.port)
  const pid = Number(/pid (\d+)/.exec((await invoke('logs', {}, at)).output)?.[1])
  assert.ok(pid > 0 && !gone(pid))
  await host.call('session/archive', { ...at, archived: true })
  assert.ok(gone(pid))
  await assert.rejects(access(session.cwd))
  assert.equal((await invoke('list')).servers[0].state, 'running')
  await host.call('session/archive', { ...at, archived: false })
  assert.equal(git(session.cwd, 'rev-parse', 'HEAD'), hash)
  const restored = await host.call('session/resume', at)
  assert.deepEqual(restored.testCommit, session.testCommit)
  assert.equal(restored.cwd, session.cwd)
  const restart = invoke('start', { command: serve }, at)
  await answerServer(host, at, 'standing')
  assert.equal((await restart).state, 'running')
})

test('Test defaults to HEAD, tells the agent and keeps untracked output on deletion', async t => {
  const { host, agent, hash, start, runtime } = await testRepo(t)
  const session = await start()
  const at = { runtime, sessionId: session.id }
  assert.equal(session.testCommit?.hash, hash)
  let sent = ''
  agent.onSend = (_, text) => { sent = text }
  await host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Check the app' }] })
  assert.ok(sent.includes(hash))
  const output = join(session.cwd, 'screenshot.png')
  await writeFile(output, 'output')
  await host.call('session/delete', at)
  await access(output)
})

test('Test rejects invalid refs, leaves personal checkouts alone and keeps a moved detached tip', async t => {
  const { host, git, start, cwd, hash, runtime, open } = await testRepo(t)
  await assert.rejects(start('--help'), /commit/i)
  const personal = cwd + '-personal'
  git(cwd, 'worktree', 'add', '-q', '--detach', personal, hash)
  t.after(() => { git(cwd, 'worktree', 'remove', personal) })
  await host.call('session/archive', { ...await open(personal), archived: true })
  await access(personal)
  git(cwd, 'tag', 'candidate')
  const session = await start('candidate')
  git(session.cwd, 'commit', '--allow-empty', '-qm', 'Keep this work')
  await host.call('session/archive', { runtime, sessionId: session.id, archived: true })
  await access(session.cwd)
})

test('Test refuses plugin writes and publication but permits reads and browser interaction', async t => {
  const { start, kernel, gated, runtime } = await testRepo(t)
  const session = await start()
  const scope = { runtime, sessionId: session.id }
  for (const [id, name] of [['files', 'write_file'], ['files-edit', 'edit_file'], ['git', 'git_push'], ['team', 'commit_work'], ['browser', 'browser_click'], ['search', 'find_files']] as const) {
    await kernel.load({ manifest: { id, name: id }, plugin: { name: id, inject: ['tools'], apply(ctx: any) {
      ctx.tools.register({ name, description: name, inputSchema: { type: 'object', properties: {} }, execute: () => 'ran' })
    } } })
    await until(() => kernel.list('tool').some(tool => tool.name === name))
    const answer = await gated.invokeTool(kernel.list('tool').find(tool => tool.name === name)!.id, {}, scope)
    if (name === 'browser_click' || name === 'find_files') assert.ok(answer.ok)
    else { assert.ok(!answer.ok, name); assert.match(answer.error, /read-only/i) }
  }
})

test('Test never removes a personal replacement even at the same path and commit', async t => {
  const { host, git, start, cwd, hash, runtime } = await testRepo(t)
  const session = await start(hash)
  git(cwd, 'worktree', 'remove', session.cwd)
  git(cwd, 'worktree', 'add', '-q', '--detach', session.cwd, hash)
  await host.call('session/archive', { runtime, sessionId: session.id, archived: true })
  await access(session.cwd)
})

test('Test never hands a limited turn to a new account without its read controls', async t => {
  const { host, agent, start, runtime } = await testRepo(t)
  const session = await start()
  const continuation = t.mock.method(CarryOnService.prototype, 'ended', async () => false)
  agent.onSend = () => {}
  await host.call('turn/send', { runtime, sessionId: session.id, input: [{ type: 'text', text: 'Check the app' }] })
  agent.sessions.get(session.id)!.fail('You have hit your usage limit.', 'credits')
  assert.equal(continuation.mock.callCount(), 0)
})

test('Test refuses an agent that fails read-only readback and retires its unused checkout', async t => {
  const { start, agent } = await testRepo(t)
  agent.habit = 'settlesElsewhere'
  await assert.rejects(start(), /reads back/)
  await assert.rejects(access(agent.createOptions.at(-1)!.cwd))
})

test('Test rechecks the checkout on server start and refuses a changed revision', async t => {
  const { git, start, invoke, runtime } = await testRepo(t)
  const session = await start()
  git(session.cwd, 'commit', '--allow-empty', '-qm', 'Other revision')
  await assert.rejects(invoke('start', { command: serve }, { runtime, sessionId: session.id }), /checkout changed/i)
})

test('Test rechecks the pinned revision after waiting for server permission', async t => {
  const { host, git, start, agent, invoke, runtime, starts } = await testRepo(t)
  const session = await start()
  const at = { runtime, sessionId: session.id }
  agent.processes.blocksListening = async () => true
  const launch = invoke('start', { command: serve }, at)
  await until(() => !!host.registry.get(runtime, session.id)?.approvals.size)
  git(session.cwd, 'commit', '--allow-empty', '-qm', 'Other revision')
  await answerServer(host, at, 'standing')
  assert.match((await launch).error, /checkout changed/i)
  assert.equal(starts.length, 0)
})

test('a read brief is blocked while server permission is held', async t => {
  const { host, agent, cwd, invoke, starts } = await testRepo(t)
  agent.processes.blocksListening = async id => agent.held.find(session => session.id === id)?.sandbox === 'read-only'
  const receipt = await host.call('brief/start', { cwd, mode: 'read', brief: 'Try the page' })
  const waiting = host.call('brief/read', { run: receipt.run, wait: true, timeoutMs: 1200 })
  const launch = invoke('start', { command: serve }, receipt)
  assert.equal((await waiting).outcome, 'blocked')
  assert.equal(starts.length, 0)
  await answerServer(host, receipt, 'standing')
  assert.equal((await launch).state, 'running')
  assert.ok(!('session' in starts[0]!))
  assert.equal(agent.held.at(-1)?.sandbox, 'read-only')
})

test('brief modes hold on the live agent and only read refuses host writes', async t => {
  const { host, agent, cwd, kernel, gated, runtime, invoke } = await testRepo(t)
  await kernel.load({ manifest: { id: 'files', name: 'files' }, plugin: { name: 'files', inject: ['tools'], apply(ctx: any) {
    ctx.tools.register({ name: 'write_file', description: 'Write', inputSchema: { type: 'object', properties: {} }, execute: () => 'ran' })
  } } })
  await until(() => kernel.list('tool').some(tool => tool.name === 'write_file'))
  const tool = kernel.list('tool').find(tool => tool.name === 'write_file')!
  for (const [mode, sandbox] of [['read', 'read-only'], ['write', 'workspace'], ['full', 'full']] as const) {
    const result = await host.call('brief/start', { cwd, mode, brief: 'Review the changes\nSecond line' })
    const live = agent.held.at(-1)!
    assert.equal(live.sandbox, sandbox)
    assert.equal((await host.call('session/index', {})).data.find(row => row.id === live.id)?.title, 'Review the changes')
    assert.equal(live.settings().cwd, cwd)
    const at = { runtime, sessionId: live.id }
    const answer = await gated.invokeTool(tool.id, {}, at)
    assert.equal(answer.ok, mode !== 'read')
    if (mode === 'read') {
      await assert.rejects(host.call('session/options/set', { ...at, optionId: 'sandbox', value: 'full' }), /read-only/)
      await invoke('start', { command: serve }, at)
    }
    live.finish('Complete')
    const read = await host.call('brief/read', { run: result.run })
    assert.equal(read.servers.length, mode === 'read' ? 1 : 0)
    assert.equal(read.outcome, 'finished')
  }
  agent.habit = 'settlesElsewhere'
  await assert.rejects(host.call('brief/start', { cwd, mode: 'write', brief: 'Change it' }), /workspace|write/i)
  assert.equal(agent.held.at(-1)?.busy, false)
  await assert.rejects(host.call('brief/start', { cwd, mode: 'full', commit: 'HEAD', brief: 'Check' }), /read/)
})

test('brief waits observe the addressed turn, pin Test this commit and continue on its handle', async t => {
  const { host, agent, hash, cwd } = await testRepo(t)
  const first = await host.call('brief/start', { cwd, brief: 'Check', mode: 'read', commit: 'HEAD' })
  const live = agent.held.at(-1)!
  assert.notEqual(live.settings().cwd, cwd)
  assert.equal(first.commit, hash)
  const read = (run: string, timeoutMs = 2000) => host.call('brief/read', { run, wait: true, timeoutMs })
  assert.equal((await read(first.run, 0)).outcome, 'timedOut')
  await assert.rejects(host.call('brief/start', { continue: first.run, brief: 'Too early' }), /busy|working|idle/)
  const pending = read(first.run)
  live.answer('Still looking\x1b[31m?\x1b[0m')
  const result = await pending
  assert.equal(result.outcome, 'finished')
  assert.equal(result.lastMessage, 'Still looking?')
  assert.equal(result.usage, undefined)
  const next = await host.call('brief/start', { continue: first.run, brief: 'Again' })
  assert.equal(next.sessionId, first.sessionId)
  assert.notEqual(next.run, first.run)
  assert.equal(next.commit, hash)
  assert.equal(agent.held.at(-1), live)
  live.fail('Failed')
  assert.equal((await read(next.run)).outcome, 'failed')
  assert.equal((await read(first.run)).lastMessage, 'Still looking?')
})

test('brief results include recorded usage, changed paths, and live elicitation without interpreting prose', async t => {
  const { host, agent, cwd } = await testRepo(t)
  const receipt = await host.call('brief/start', { cwd, brief: 'Inspect', title: 'Named task' })
  const { runtime, sessionId } = receipt
  assert.equal((await host.call('session/index', {})).data.find(row => row.id === sessionId)?.title, 'Named task')
  const turnId = host.registry.get(runtime, sessionId)!.session.turns.at(-1)!.id
  const tokens = { totalTokens: 12, inputTokens: 10, cachedInputTokens: 0, outputTokens: 2, reasoningOutputTokens: 0 }
  const usage = { total: tokens, last: tokens, cost: { amount: 0.05, currency: 'USD' } }
  agent.emit({ type: 'usage/updated', sessionId, usage })
  agent.emit({ type: 'item/completed', sessionId, turnId, item: { id: itemId('edit'), type: 'fileChange', status: 'completed',
    changes: [{ path: 'notes.md', kind: { type: 'add' }, diff: 'New' }] } })
  // A write that reported failure still changed the checkout; one still running has not.
  agent.emit({ type: 'item/completed', sessionId, turnId, item: { id: itemId('failed-edit'), type: 'fileChange', status: 'failed',
    changes: [{ path: 'half.md', kind: { type: 'update' }, diff: '+x' }] } })
  agent.emit({ type: 'item/started', sessionId, turnId, item: { id: itemId('pending-edit'), type: 'fileChange', status: 'inProgress',
    changes: [{ path: 'pending.md', kind: { type: 'add' }, diff: 'y' }] } })
  const wait = host.call('brief/read', { run: receipt.run, wait: true, timeoutMs: 2000 })
  agent.emit({ type: 'approval/requested', approval: { sessionId, turnId, id: approvalId('fields'),
    requestedAt: Date.now(), type: 'elicitation', server: 'demo', message: 'Choose a name', schema: {} } })
  const result = await wait
  assert.equal(result.outcome, 'asked')
  assert.deepEqual(result.usage, usage)
  assert.deepEqual(result.filesChanged, ['notes.md', 'half.md'])
})

test('an unpinned read brief cannot move to a new account without its controls', async t => {
  const { host, agent, cwd } = await testRepo(t)
  const continuation = t.mock.method(CarryOnService.prototype, 'ended', async () => false)
  const run = await host.call('brief/start', { cwd, mode: 'read', brief: 'Check' })
  agent.held.at(-1)!.fail('Usage limit', 'credits')
  assert.equal(continuation.mock.callCount(), 0)
  await assert.rejects(host.call('brief/start', { continue: run.run, mode: 'full', brief: 'Again' }), /keeps its permission mode/)
})

test('a refused mode leaves no writable conversation in the sidebar', async t => {
  const { host, agent, cwd } = await testRepo(t)
  agent.habit = 'settlesElsewhere'
  await assert.rejects(host.call('brief/start', { cwd, brief: 'Inspect', mode: 'read' }), /read[- ]only/i)
  const failed = agent.held.at(-1)!
  assert.equal(failed.busy, false)
  assert.ok(!(await host.call('session/index', {})).data.some(row => row.id === failed.id))
})

test('a brief uses the selected agent and saved model unless the seat overrides them', async t => {
  const { host, state, cwd } = await rig(t)
  const agent = new HoldFake()
  host.register(agent)
  const runtime = agent.info.id
  await state.setPreferences({ activeRuntime: runtime, draftValues: { [runtime]: { model: 'fake-2' } } })
  const run = await host.call('brief/start', { cwd, brief: 'Check' })
  assert.equal(run.runtime, runtime)
  assert.equal(agent.held.at(-1)?.settings().model, 'fake-2')
  const next = await host.call('brief/start', { cwd, brief: 'Again', seat: { runtime, model: 'fake-1' } })
  assert.equal(next.runtime, runtime)
  assert.equal(agent.held.at(-1)?.settings().model, 'fake-1')
  await assert.rejects(host.call('brief/start', { cwd: join(cwd, 'serve.cjs'), brief: 'Bad folder' }))
})

test('read-only play evidence survives archive, follows deletion, pins the commit and reaches brief reads', async t => {
  const { host, kernel, gated, runtime, cwd, hash, agent, git, owner } = await testRepo(t)
  const run = await host.call('brief/start', { cwd, mode: 'read', commit: 'HEAD', brief: 'Try the menu' })
  const at = { runtime, sessionId: run.sessionId }
  const png = 'data:image/png;base64,' + encode({ width: 2, height: 2, data: Buffer.alloc(16, 255) }).toString('base64')
  const plugin = builtinPlugins.find(entry => entry.manifest.id === 'browser')!
  // Run the built-in tools through the real invocation gate. Only the page is scripted.
  await kernel.load({ manifest: plugin.manifest, plugin: {
    name: 'browser', inject: ['tools', 'pictures'], apply(ctx: any) {
      plugin.plugin.apply({ tools: ctx.tools, pictures: ctx.pictures, context: { register() {} },
        browser: {
          screenshot: async () => png, page: async () => ({ title: 'Menu', url: 'http://localhost/' }),
          console: async () => [{ level: 'error', text: 'Page failed' }],
          sequence: (run: () => Promise<unknown>) => run(),
          key: async () => ({ requested: 2, frames: [20, 40].map(elapsedMs => ({ elapsedMs, url: png, factor: 1 })) }),
        },
      } as never)
    },
  } })
  await until(() => kernel.list('tool').some(tool => tool.name === 'report_play_finding'))
  const invoke = (name: string, args: Record<string, unknown>, who = at) =>
    gated.invokeTool(kernel.list('tool').find(tool => tool.name === name)!.id, args, who)
  const capture = async (name: string, args: Record<string, unknown>) => {
    const result = await invoke(name, args)
    assert.ok(result.ok, result.ok ? '' : result.error)
    return result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
  }
  const shot = await capture('browser_screenshot', { saveAs: '../../nested/shot' })
  const receipt = /Saved picture (\S+) nested-shot (.+)/.exec(shot)
  assert.ok(receipt, shot)
  const saved = { id: receipt[1]!, path: receipt[2]! }
  assert.match(saved.path, /\/pictures\/[0-9a-f]{64}\/[^/]+\.png$/)
  assert.ok(!saved.path.startsWith(cwd))
  await access(saved.path)
  assert.deepEqual(await host.call('finding/picture', { id: saved.id }), { name: 'nested-shot', url: png })
  const frames = await capture('browser_steps', { saveAs: 'jump', shot: 'none',
    steps: [{ kind: 'key', key: 'a', holdMs: 50, frames: 2 }] })
  assert.match(frames, /Saved picture \S+ jump-1 /)
  assert.match(frames, /Saved picture \S+ jump-2 /)
  const comparison = await capture('picture_compare', { pictures: [saved.id, 'jump-1'], labels: ['Before', 'After'], markChanges: true })
  assert.match(comparison, /Saved picture \S+ comparison /)
  assert.match(comparison, /"changedShare":0/)
  git(cwd, 'commit', '--allow-empty', '-qm', 'Next')
  const send = (who: typeof at, pictures: string[]) => invoke('report_play_finding',
    { title: 'Menu stuck', steps: 'Open twice', where: '/menu', confidence: 'sure', pictures }, who)
  const after = await capture('browser_screenshot', { saveAs: 'after' })
  const afterId = /Saved picture (\S+) after /.exec(after)![1]!
  const named = await send(at, ['after'])
  assert.ok(named.ok, named.ok ? '' : named.error)
  assert.deepEqual((await host.call('finding/conversation', at))[0]?.pictures, [afterId])
  const foreign = await send(owner, ['after'])
  assert.ok(!foreign.ok)
  assert.match(foreign.error, /unknown.*after.*no saved pictures/i)
  assert.doesNotMatch(foreign.error, /jump-1|nested-shot|ENOENT/)
  await capture('browser_screenshot', { saveAs: 'after' })
  for (const [ref, reason] of [['after', /ambiguous.*after.*id/i], ['missing', /unknown.*missing/i]] as const) {
    const pictures = [saved.id, ref]
    for (const result of [await send(at, pictures), await invoke('picture_compare', { pictures, labels: ['Before', 'After'] })]) {
      assert.ok(!result.ok)
      assert.match(result.error, reason)
      assert.match(result.error, /saved names.*after, comparison, jump-1, jump-2, nested-shot/i)
    }
  }
  assert.equal((await host.call('finding/conversation', at)).length, 1)
  assert.equal((await send(owner, [saved.id])).ok, false)
  assert.equal((await send(owner, [])).ok, true)
  assert.equal((await host.call('finding/conversation', owner))[0]?.commit, git(cwd, 'rev-parse', 'HEAD'))
  const waiting = host.call('brief/read', { run: run.run, wait: true })
  assert.equal((await send(at, [saved.id, 'nested-shot', afterId])).ok, true)
  agent.held.at(-1)!.answer('Done')
  const { findings } = await waiting
  assert.deepEqual(findings, (await host.call('brief/read', { run: run.run })).findings)
  assert.equal(findings[0]?.commit, hash)
  assert.deepEqual(findings[0]?.consoleErrors, ['Page failed'])
  assert.deepEqual(findings.map(report => report.pictures), [[afterId], [saved.id, saved.id, afterId]])
  await host.call('session/archive', { ...at, archived: true })
  await access(saved.path)
  await host.call('session/delete', at)
  await assert.rejects(access(saved.path))
})
