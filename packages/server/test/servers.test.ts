import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { realpath, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { ExtensionKernel } from '@harnessdesk/cordis-host'
import { builtinPlugins } from '@harnessdesk/plugins'
import type { RuntimeProcesses, SessionId } from '@harnessdesk/protocol'
import { Host, StateStore } from '../src/index.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const serve = 'node serve.cjs'
const gone = (pid: number) => {
  try { process.kill(pid, 0); return false } catch { return true }
}

async function rig(t: TestContext, granted = true) {
  const plugin = builtinPlugins.find(entry => entry.manifest.id === 'servers')
  assert.ok(plugin, 'servers ships with the built-in plugins')
  const cwd = await realpath(tempDir('hd-servers-'))
  await writeFile(join(cwd, 'serve.cjs'), `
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
  const kernel = new ExtensionKernel()
  const host = new Host({ logger: silent, state: new StateStore(join(tempDir('hd-server-state-'), 'state.json')), extensions: kernel })
  const runtime = new FakeRuntime()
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
  const owner = await open()
  const invoke = async (name: string, args = {}, who = owner) => {
    const result = await kernel.invokeTool(kernel.list('tool').find(tool => tool.name === 'server_' + name)!.id, args, who)
    if (!result.ok) throw new Error(result.error)
    const part = result.content[0]!
    assert.equal(part.type, 'text')
    return JSON.parse(part.text)
  }
  const tasks = (id: SessionId = owner.sessionId) => host.registry.get(runtime.info.id, id)?.tasks ?? []
  return { host, runtime, owner, open, cwd, invoke, starts, tasks }
}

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
