import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Interface } from 'node:readline'
import { after, test } from 'node:test'

import { EXTENSION_PROTOCOL_VERSION } from '@harnessdesk/extension-protocol'

import { PluginHostProcess } from '../src/supervisor.js'
import { Hosts } from './hosts.js'

test('an extension peer predating command registration binding cannot negotiate a Flow session', () => {
  const input = JSON.stringify({ id: 1, method: 'host/hello', params: { protocolVersion: 35 } }) + '\n'
  const out = execFileSync(process.execPath, [fileURLToPath(new URL('../src/child.js', import.meta.url))], { input, encoding: 'utf8' })
  const hello = out.trim().split('\n').map(line => JSON.parse(line)).find(message => message.id === 1)
  assert.match(hello?.error?.message ?? '', new RegExp(`extension protocol ${EXTENSION_PROTOCOL_VERSION}, not 35`))
})

for (const mismatch of ['refusal', 'version'] as const) test(`the parent retires a child after a hello ${mismatch} and negotiates again`, async t => {
  let starts = 0
  let firstPid: number | undefined
  const host = new PluginHostProcess({ beforeStart: async () => { starts++ } })
  t.after(() => host.dispose())
  const emit = Interface.prototype.emit
  t.mock.method(Interface.prototype, 'emit', function (this: Interface, event: string, ...args: unknown[]) {
    if (event === 'line' && typeof args[0] === 'string' && args[0].startsWith('{')) {
      const frame = JSON.parse(args[0])
      if (frame.result?.protocolVersion === EXTENSION_PROTOCOL_VERSION && firstPid === undefined) {
        firstPid = frame.result.pid
        args[0] = JSON.stringify(mismatch === 'version' ? { ...frame, result: { ...frame.result, protocolVersion: 35 } }
          : { id: frame.id, error: { message: 'Unsupported extension protocol.' } })
      }
    }
    return Reflect.apply(emit, this, [event, ...args])
  })
  const opening = host.ensure()
  const earlyCall = host.call('host/stats', {})
  await Promise.all([assert.rejects(opening, /protocol/i), assert.rejects(earlyCall, /protocol/i)])
  assert.equal(host.alive, false)
  const running = await host.call('host/stats', {})
  assert.equal(host.alive, true)
  assert.equal(starts, 2)
  assert.notEqual(running.pid, firstPid)
})

const hosts = new Hosts()
after(() => hosts.settle())

// Alter the actual child frames, independently of the kernel's validation.
const plugin = `export const plugin = { name: 'demo', inject: ['tools'], apply(ctx) {
  const send = process.stdout.write.bind(process.stdout)
  process.stdout.write = line => {
    const message = JSON.parse(line)
    const snapshot = message.notification
    if (snapshot?.kind === 'snapshot' && snapshot.plugins.length) {
      const owner = snapshot.plugins[0].instanceId
      const flow = { kind: 'flow', name: 'extra', owner, revision: 1, scope: { kind: 'global' }, source: 'version: 2' }
      const tools = snapshot.contributions.filter(entry => entry.kind === 'tool' && entry.name.endsWith('_fixture'))
      if (tools.length === 2) {
        snapshot.contributions.unshift({ ...flow, id: tools[0].id, name: 'before-tool' })
        snapshot.contributions.push({ ...flow, id: tools[1].id, name: 'after-tool' })
      }
      const job = snapshot.contributions.find(entry => entry.kind === 'job')
      if (job) snapshot.contributions.push(
        { ...job, name: 'undeclared', id: 'c110', flowAction: 'not-declared' },
        { ...job, name: 'malformed', id: 'c111', flowAction: false },
      )
      snapshot.contributions.push(
        { ...flow, id: 'c101', owner: 'other#1' },
        { ...flow, id: 'c102', source: {} },
        { ...flow, id: 'c103', source: 'é'.repeat(131073) },
        { ...flow, id: 'c104', name: '../bad' },
        { ...flow, id: 'c105', name: 'sample' },
        { ...flow, id: 'c106', scope: null },
        { ...flow, id: null },
      )
      snapshot.plugins[0].contributions = snapshot.contributions
    }
    return send(JSON.stringify(message) + '\\n')
  }
  ctx.tools.register({ name: 'stop_fixture', description: 'Stop this fixture', inputSchema: { type: 'object' },
    execute() { process.exit(1) } })
  ctx.tools.register({ name: 'keep_fixture', description: 'Keep this fixture', inputSchema: { type: 'object' },
    execute() { return 'ok' } })
  ctx.jobs.define('sample_job', { title: 'Sample', run: async () => 'done' })
  if ('flows' in ctx) ctx.flows.define('sample', { source: 'version: 2\\nname: Sample' })
} }`

for (const granted of [true, false]) test(`the parent checks Flow frames with proposal granted = ${granted}`, async t => {
  const root = await mkdtemp(join(tmpdir(), 'hd-child-flow-'))
  const store = join(root, 'plugins')
  const directory = join(store, 'demo')
  const host = hosts.make('flows', { env: { HARNESSDESK_PLUGINS: store }, proposedApiAllowed: () => true })
  t.after(async () => {
    await host.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'demo', name: 'Demo', version: '1.0.0', main: './index.js', proposedApi: granted ? ['jobs', 'flows'] : ['jobs'],
  }))
  await writeFile(join(directory, 'index.js'), plugin)
  // Keep the old pipe's real callback so a delayed frame can be delivered
  // deterministically after the replacement has registered its own snapshot.
  let replay: (() => void) | undefined
  const emit = Interface.prototype.emit
  const capture = t.mock.method(Interface.prototype, 'emit', function (this: Interface, event: string, ...args: unknown[]) {
    const [line] = args
    if (event === 'line' && typeof line === 'string' && line.includes('"kind":"snapshot"') && line.includes('"sample_job"')) {
      const listeners = this.listeners('line')
      replay = () => { for (const listener of listeners) listener.call(this, line) }
    }
    return Reflect.apply(emit, this, [event, ...args])
  })
  await host.loadInstalledPlugins()
  capture.mock.restore()
  assert.ok(replay)
  const instance = host.plugins().find(one => one.identity.id === 'demo')!
  assert.equal(instance.state.type, 'active', JSON.stringify(instance.state))
  assert.deepEqual(instance.contributions.flatMap(one => one.kind === 'tool' && one.name.endsWith('_fixture') ? [one.name] : []).sort(),
    ['keep_fixture', 'stop_fixture'])
  const entries = host.list('flow')
  assert.deepEqual(entries.map(one => [one.name, one.owner, one.source]),
    granted ? [['sample', instance.instanceId, 'version: 2\nname: Sample']] : [])
  assert.deepEqual(instance.contributions.filter(one => one.kind === 'flow'), entries)
  assert.equal(host.definesJob('demo', 'sample_job'), true)
  assert.deepEqual(host.list('job').map(entry => entry.name), ['sample_job'])
  const updates: string[] = []
  const unsubscribe = host.subscribe(event => {
    if (event.type === 'plugin/updated' && event.plugin.identity.id === 'demo') updates.push(event.plugin.state.type)
  })
  t.after(unsubscribe)
  const stop = host.list('tool').find(one => one.name === 'stop_fixture')!
  await host.invokeTool(stop.id, {}, {})
  assert.deepEqual(host.list('flow'), [], 'a dead process cannot advertise a previous generation of flows')
  const state = host.plugins().find(one => one.identity.id === 'demo')?.state
  assert.equal(state?.type, 'loading')
  assert.match(state.message ?? '', /Demo exited .*code 1/)
  assert.equal(updates.at(-1), 'loading', 'even a provider with only jobs reports its exit')
  assert.equal(host.definesJob('demo', 'sample_job'), false)
  assert.deepEqual(host.list('job'), [])
  // The replacement defines no job. A queued request cannot use the old registration.
  await writeFile(join(directory, 'index.js'), "export const plugin = { name: 'demo', apply() {} }")
  await assert.rejects(host.runJob({
    plugin: 'demo', kind: 'sample_job', jobId: 'queued', input: {}, scope: {}, workDir: root, startedBy: 'person',
  }, new AbortController().signal), /no longer defines/)
  assert.equal(host.plugins().find(one => one.identity.id === 'demo')?.state.type, 'active')
  replay()
  assert.equal(host.definesJob('demo', 'sample_job'), false)
  assert.deepEqual(host.list('flow'), [])
  await host.setEnabled('demo', false)
  assert.deepEqual(host.list('flow'), [])
})

test('a queued job arriving while the replacement loads waits for its new definition', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hd-job-restart-'))
  const store = join(root, 'plugins')
  const directory = join(store, 'demo')
  const host = hosts.make('job restart', { env: { HARNESSDESK_PLUGINS: store }, proposedApiAllowed: () => true })
  t.after(async () => {
    await host.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'demo', name: 'Demo', version: '1.0.0', main: './index.js', proposedApi: ['jobs'],
  }))
  await writeFile(join(directory, 'index.js'), `export const plugin = { name: 'demo', inject: ['tools'], apply(ctx) {
    ctx.jobs.define('sample_job', { title: 'Sample', run: async () => 'old' })
    ctx.tools.register({ name: 'stop_fixture', description: 'Stop this fixture', inputSchema: { type: 'object' },
      execute() { process.exit(1) } })
  } }`)
  await host.loadInstalledPlugins()
  assert.equal(host.definesJob('demo', 'sample_job'), true)
  await writeFile(join(directory, 'index.js'), `export const plugin = { name: 'demo', async apply(ctx) {
    process.stderr.write('replacement loading\\n')
    await new Promise(resolve => setTimeout(resolve, 500))
    ctx.jobs.define('sample_job', { title: 'Sample', run: async () => 'new' })
  } }`)
  await host.invokeTool(host.list('tool').find(one => one.name === 'stop_fixture')!.id, {}, {})
  const deadline = Date.now() + 5000
  while (!host.pluginLog('demo').some(line => line.includes('replacement loading'))) {
    assert.ok(Date.now() < deadline, 'replacement never started')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(host.definesJob('demo', 'sample_job'), false)
  assert.equal(await host.runJob({
    plugin: 'demo', kind: 'sample_job', jobId: 'queued', input: {}, scope: {}, workDir: root, startedBy: 'person',
  }, new AbortController().signal), 'new')
})

test('a command admitted before a process exits cannot run the replacement registration', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hd-command-restart-'))
  const store = join(root, 'plugins')
  const directory = join(store, 'demo')
  const host = hosts.make('command restart', { env: { HARNESSDESK_PLUGINS: store } })
  t.after(async () => { await host.dispose(); await rm(root, { recursive: true, force: true }) })
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'demo', name: 'Demo', version: '1.0.0', main: './index.js',
    actions: [{ id: 'publish', sentence: 'Publish a report', undoable: false }],
  }))
  await writeFile(join(directory, 'index.js'), `export const plugin = { name: 'demo', inject: ['tools', 'commands'], apply(ctx) {
    ctx.commands.register({ name: 'publish', description: 'Publish', action: 'publish', run: () => {} })
    ctx.tools.register({ name: 'stop_fixture', description: 'Stop this fixture', inputSchema: {},
      execute() { process.exit(1) } })
  } }`)
  await host.loadInstalledPlugins()
  const held = host.commandFor('publish', {})
  assert.ok(held)
  const stopped = host.list('tool').find(tool => tool.name === 'stop_fixture')!
  await host.invokeTool(stopped.id, {}, {})
  const deadline = Date.now() + 8_000
  while (host.plugins().find(plugin => plugin.identity.id === 'demo')?.state.type !== 'active') {
    assert.ok(Date.now() < deadline, 'replacement did not start')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  const replacement = host.commandFor('publish', {})
  assert.ok(replacement)
  assert.equal(await host.runCommand('publish', '', {}, String(held.owner), held), false)
  assert.notEqual(replacement.id, held.id)
  assert.equal(await host.runCommand('publish', '', {}, String(replacement.owner), replacement), true)
})

test('an installed deny takes precedence over asks from either kernel', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hd-hook-order-'))
  const store = join(root, 'plugins')
  const directory = join(store, 'demo')
  const host = hosts.make('hook order', { env: { HARNESSDESK_PLUGINS: store } })
  t.after(async () => { await host.dispose(); await rm(root, { recursive: true, force: true }) })
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'demo', name: 'Demo', version: '1.0.0', main: './index.js',
  }))
  await writeFile(join(directory, 'index.js'), `export const plugin = { name: 'demo', inject: ['hooks'], apply(ctx) {
    ctx.hooks.register({ event: 'preToolUse', priority: 1, handle: () => ({ decision: 'ask', reason: 'Installed ask' }) })
    ctx.hooks.register({ event: 'preToolUse', priority: 2, handle: () => ({ decision: 'deny', reason: 'Installed deny' }) })
  } }`)
  await host.loadBuiltin({
    manifest: { id: 'guard', name: 'Guard' },
    plugin: { name: 'guard', inject: ['hooks'], apply(ctx: import('@harnessdesk/cordis-host').HarnessContext) {
      ctx.hooks.register({ event: 'preToolUse', handle: () => ({ decision: 'ask', reason: 'Built-in ask' }) })
    } },
  })
  await host.loadInstalledPlugins()
  const invocation = { event: 'preToolUse', toolName: 'check_build', scope: {} } as const
  assert.deepEqual(await host.runHooks(invocation), { decision: 'deny', reason: 'Installed deny' })
  await host.setEnabled('guard', false)
  assert.deepEqual(await host.runHooks(invocation), { decision: 'deny', reason: 'Installed deny' })
})
