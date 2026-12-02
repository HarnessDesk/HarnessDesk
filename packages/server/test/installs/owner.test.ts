import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { RuntimeId } from '@harnessdesk/protocol'
import { AgentDirectory, AgentRegistryStore } from '../../src/agent-registry.js'
import { Host, Logger, StateStore } from '../../src/index.js'
import { InstallService } from '../../src/installs/service.js'
import { FakeRuntime } from '../fixtures/fake-runtime.js'

const id = 'fixture-reused' as RuntimeId
for (const operation of ['describe', 'launch'] as const) {
  test(`a held ${operation} scan follows a registry release changed under the same owner`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-install-release-'))
    const store = new AgentRegistryStore(join(dir, 'agents.json'))
    const id = 'codebuddy-code'
    const retired = join(dir, 'acp-agents', id, '1.0.0', 'old-binary')
    const provenance = (version: string) => ({ id, version })
    store.add({ id, name: 'Fixture', command: retired, args: ['--acp'], cwd: dir, registry: provenance('1.0.0') })
    const started = deferred()
    const finish = deferred()
    const config = store.configs()[0]!
    const owner = {}
    const service = new InstallService({ stateDir: dir, store, locate: {
      home: dir, env: { PATH: '' }, exists: path => path === retired, realpath: path => path,
      probe: async () => { started.resolve(null); await finish.promise; return '1.0.0' },
    } })
    service.register(id, owner)
    t.after(async () => { finish.resolve(null); await rm(dir, { recursive: true, force: true }) })
    const pending = operation === 'describe' ? service.describe(config, undefined, owner) : service.launchFor(config, 'start', owner)
    await started.promise
    const next = { command: 'npx', args: ['-y', 'fixture@2.0.0', '--acp'], version: '2.0.0' }
    store.patch(id, { command: next.command, args: next.args, cwd: undefined, registry: provenance(next.version) })
    assert.deepEqual(await service.launchFor(config, 'recheck', owner), next)
    const latest = await service.describe(config, undefined, owner)
    assert.equal(latest?.chosen, null)
    assert.equal(latest?.fallback?.version, '2.0.0')
    finish.resolve(null)
    const settled = await pending
    if (operation === 'launch') assert.deepEqual(settled, next)
    else assert.ok(settled && 'fallback' in settled && settled.fallback?.version === '2.0.0' && settled.chosen === null)
    assert.deepEqual(service.last(id)?.fallback, latest?.fallback)
    assert.equal(service.last(id)?.chosen, null)
  })
}
const empty = { chosen: null, copies: [] }
const deferred = () => {
  let resolve!: (value: string | null) => void
  const promise = new Promise<string | null>((done) => { resolve = done })
  return { promise, resolve }
}

for (const change of ['pin', 'installed version'] as const) {
  test(`a managed bridge recheck keeps the active scan for a changed ${change}`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-bridge-pin-'))
    const store = new AgentRegistryStore(join(dir, 'agents.json'))
    const runtime = new FakeRuntime({ id: 'pi-acp' as RuntimeId })
    const runtimeId = runtime.info.id
    const agents = new AgentDirectory({ store, build: () => runtime, usageFor: () => null, which: async () => null })
    const first = '/fixture/first/pi', second = '/fixture/second/pi'
    const row = (version: string) => ({ args: ['-y', `pi-acp@${version}`], registry: { id: 'pi-acp', version } })
    store.add({ id: runtimeId, name: 'Fixture', command: 'npx', ...row('1.0.0') })
    const config = store.configs()[0]!
    const entered = deferred(), release = deferred()
    let held = false, newerSecondCopy = false
    const installs = new InstallService({ stateDir: dir, store, locate: {
      home: dir, env: { PATH: '/fixture/first:/fixture/second' }, exists: path => path === first || path === second,
      realpath: path => path, probe: async path => {
        if (held) { entered.resolve(null); await release.promise }
        return path === first ? '2.0.0' : newerSecondCopy ? '3.0.0' : '1.0.0'
      },
    } })
    const host = new Host({ logger: new Logger('test', { level: 'error', console: false }), state: new StateStore(join(dir, 'state.json')), agents, installs, catalogRefreshMs: 0 })
    t.after(async () => { release.resolve(null); await host.dispose(); await rm(dir, { recursive: true, force: true }) })
    host.register(runtime)
    assert.equal((await host.call('runtime/installs', { runtime: runtimeId })).chosen?.path, first)
    store.patch(runtimeId, row('2.0.0'))
    held = true
    newerSecondCopy = change === 'installed version'
    const selection = change === 'pin' ? host.call('runtime/installs/use', { runtime: runtimeId, path: second }) : host.call('runtime/installs', { runtime: runtimeId })
    await entered.promise
    assert.deepEqual(await installs.launchFor(config, 'recheck', runtime), { command: 'npx', args: ['-y', 'pi-acp@2.0.0'], version: '2.0.0' })
    release.resolve(null)
    const selected = await selection
    assert.equal(selected.chosen?.path, second)
    assert.equal(selected.chosen?.standing, change === 'pin' ? 'pinned' : 'chosen')
    assert.equal(selected.fallback?.version, '2.0.0')
    assert.deepEqual(installs.last(runtimeId), selected)
  })
}

for (const row of ['first managed', 'cached deferred'] as const) {
  for (const firstToFinish of ['old', 'new'] as const) {
    test(`a pin wins overlapping descriptions of a ${row} registration when the ${firstToFinish} lookup finishes first`, async (t) => {
      const dir = await mkdtemp(join(tmpdir(), 'hd-install-pin-race-'))
      const store = new AgentRegistryStore(join(dir, 'agents.json'))
      const runtime = new FakeRuntime({ id })
      const agents = new AgentDirectory({ store, build: () => runtime, usageFor: () => null, which: async () => null })
      const newest = '/fixture/new/codebuddy'
      const pinned = '/fixture/pin/codebuddy'
      const deferredRow = row === 'cached deferred'
      store.add({ id, name: 'Fixture', agent: 'codebuddy-code', command: deferredRow ? newest : 'npx',
        registry: { id: 'codebuddy-code', version: '1.0.0', ...(deferredRow ? { deferred: true } : {}) } })
      const arrived = [deferred(), deferred()]
      const answers = [deferred(), deferred()]
      let hold = false, requests = 0
      const installs = new InstallService({ stateDir: dir, store, locate: {
        home: dir, env: { PATH: '/fixture/new:/fixture/pin' }, exists: path => path === newest || path === pinned,
        realpath: path => path, probe: async path => path === newest ? '2.0.0' : '1.0.0',
      }, registryVersion: async () => {
        if (!hold) return '1.0.0'
        const index = requests++
        arrived[index]!.resolve(null)
        return answers[index]!.promise
      } })
      const host = new Host({ logger: new Logger('test', { level: 'error', console: false }), state: new StateStore(join(dir, 'state.json')), agents, installs, catalogRefreshMs: 0 })
      t.after(async () => { for (const gate of answers) gate.resolve(null); await host.dispose(); await rm(dir, { recursive: true, force: true }) })
      host.register(runtime)
      if (deferredRow) assert.equal((await host.call('runtime/installs', { runtime: id })).chosen?.path, newest)
      hold = true
      const before = host.call('runtime/installs', { runtime: id })
      await arrived[0]!.promise
      const after = host.call('runtime/installs/use', { runtime: id, path: pinned })
      await arrived[1]!.promise
      const first = firstToFinish === 'old' ? 0 : 1
      answers[first]!.resolve(first === 0 ? '2.0.0' : '3.0.0')
      await new Promise(resolve => setImmediate(resolve))
      answers[1 - first]!.resolve(first === 0 ? '3.0.0' : '2.0.0')
      const [oldReply, pinReply] = await Promise.all([before, after])
      assert.equal(pinReply.chosen?.path, pinned)
      assert.equal(pinReply.chosen?.standing, 'pinned')
      assert.deepEqual(pinReply.registryUpdate, { version: '3.0.0' })
      assert.deepEqual(installs.last(id), pinReply)
      assert.deepEqual(oldReply, pinReply)
    })
  }
}

test('an earlier launch waiting on preflight returns and describes the newly pinned executable', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-install-pinned-launch-'))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  store.add({ id, name: 'Fixture', agent: 'openclaw', command: 'openclaw' })
  const original = '/fixture/new/openclaw', pinned = '/fixture/pin/openclaw'
  const entered = deferred(), finish = deferred()
  const installs = new InstallService({ stateDir: dir, store, locate: {
    home: dir, env: { PATH: '/fixture/new:/fixture/pin' }, exists: path => path === original || path === pinned,
    realpath: path => path, probe: async path => path === original ? '2026.10.1' : '2026.9.1',
  }, check: async spec => {
    if (spec.command === original) { entered.resolve(null); await finish.promise }
    return { ok: true, output: '' }
  } })
  const owner = {}, config = store.configs()[0]!
  installs.register(id, owner)
  t.after(async () => { finish.resolve(null); await rm(dir, { recursive: true, force: true }) })
  const pending = installs.launchFor(config, 'start', owner)
  await entered.promise
  installs.pin(id, pinned)
  assert.equal((await installs.describe(config, undefined, owner))?.chosen?.path, pinned)
  finish.resolve(null)
  const launch = await pending
  assert.equal(launch && 'command' in launch ? launch.command : null, pinned)
  assert.equal(installs.last(id)?.chosen?.standing, 'pinned')
})

for (const oldFinishesFirst of [true, false]) {
  test(`install metadata follows its registration when old work finishes ${oldFinishesFirst ? 'first' : 'last'}`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-install-owner-'))
    const store = new AgentRegistryStore(join(dir, 'agents.json'))
    const oldVersion = deferred()
    const newVersion = deferred()
    const agents = new AgentDirectory({ store, build: (config) => new FakeRuntime({ id: config.id as RuntimeId }), usageFor: () => null, which: async () => null })
    let clock = 0
    const installs = new InstallService({
      stateDir: dir, store, now: () => ++clock,
      locate: { home: dir, env: { PATH: '/fixture/bin' }, exists: (path) => path === '/fixture/bin/gemini', realpath: (path) => path, probe: async () => '1.2.3' },
      registryVersion: (registryId) => registryId === 'old' ? oldVersion.promise : newVersion.promise,
    })
    const host = new Host({ logger: new Logger('test', { level: 'error', console: false }), state: new StateStore(join(dir, 'state.json')), agents, installs, catalogRefreshMs: 0 })
    t.after(async () => { oldVersion.resolve(null); newVersion.resolve(null); await host.dispose(); await rm(dir, { recursive: true, force: true }) })
    const add = (name: string) => store.add({ id, name, agent: 'gemini', command: 'gemini' })
    const info = () => host.syncPayload().params.runtimes.find((runtime) => runtime.id === id)
    add('Previous program')
    const oldOwner = new FakeRuntime({ id, name: 'Previous program', version: 'unknown' })
    host.register(oldOwner)
    const oldConfig = store.configs()[0]!
    // An ordinary completed description remains visible to its owner.
    const original = await installs.describe({ ...oldConfig }, undefined, oldOwner)
    assert.ok(original)
    assert.equal(original.chosen?.version, '1.2.3')
    assert.deepEqual(info()?.install, original)
    assert.equal(info()?.version, '1.2.3')
    store.patch(id, { registry: { id: 'old', version: '1.0.0' } })
    const oldPending = installs.describe(oldConfig, empty, oldOwner)
    await host.call('acp/remove', { runtime: id })
    assert.equal(store.entry(id), null)
    const newOwner = new FakeRuntime({ id, name: 'Replacement program', version: 'unknown' })
    host.register(newOwner)
    assert.equal(info()?.install, undefined)
    assert.equal(info()?.version, 'unknown')
    await assert.rejects(host.call('runtime/installs', { runtime: id }), /no install knowledge/)
    add('Replacement program')
    store.patch(id, { registry: { id: 'new', version: '1.0.0' } })
    const newPending = installs.describe(store.configs()[0]!, empty, newOwner)
    if (oldFinishesFirst) {
      oldVersion.resolve('2.0.0')
      assert.equal(await oldPending, null)
      assert.equal(info()?.install, undefined, 'old work cannot publish while the new owner is pending')
      newVersion.resolve('3.0.0')
      const current = await newPending
      assert.deepEqual(info()?.install, current)
    } else {
      newVersion.resolve('3.0.0')
      const current = await newPending
      assert.deepEqual(info()?.install, current)
      oldVersion.resolve('2.0.0')
      assert.equal(await oldPending, null)
      assert.deepEqual(info()?.install, current, 'old work cannot overwrite the new owner')
    }
    const explicit = await host.call('runtime/installs', { runtime: id })
    assert.equal(explicit.chosen?.version, '1.2.3')
    assert.deepEqual(explicit.registryUpdate, { version: '3.0.0' })
    assert.deepEqual(info()?.install, explicit)
  })
}

for (const operation of ['launch', 'executable'] as const) {
  test(`an old ${operation} scan cannot describe a replacement after removal`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-install-scan-owner-'))
    const store = new AgentRegistryStore(join(dir, 'agents.json'))
    const probe = deferred()
    let probes = 0
    const installs = new InstallService({ stateDir: dir, store, locate: {
      home: dir, env: { PATH: '/fixture/bin' }, exists: (path) => path === '/fixture/bin/gemini',
      realpath: (path) => path, probe: () => { probes++; return probe.promise },
    } })
    const agents = new AgentDirectory({ store, build: (config) => new FakeRuntime({ id: config.id as RuntimeId }), usageFor: () => null, which: async () => null })
    const host = new Host({ logger: new Logger('test', { level: 'error', console: false }), state: new StateStore(join(dir, 'state.json')), agents, installs, catalogRefreshMs: 0 })
    t.after(async () => { probe.resolve(null); await host.dispose(); await rm(dir, { recursive: true, force: true }) })
    store.add({ id, name: 'Previous program', agent: 'gemini', command: 'gemini' })
    const owner = new FakeRuntime({ id })
    host.register(owner)
    const config = store.configs()[0]!
    const pending = operation === 'launch' ? installs.launchFor(config, 'start', owner) : installs.executableFor(config, { command: 'gemini', env: 'FIXTURE_EXECUTABLE' }, owner)
    assert.equal(probes, 1)
    await host.call('acp/remove', { runtime: id })
    const missing = undefined as unknown as object
    assert.equal(await installs.describe(config, empty, missing), null)
    assert.equal(await installs.launchFor(config, 'start', missing), null)
    assert.equal(await installs.executableFor(config, { command: 'gemini', env: 'FIXTURE_EXECUTABLE' }, missing), null)
    assert.equal(installs.last(id), null)
    host.register(new FakeRuntime({ id, name: 'Replacement program' }))
    probe.resolve(null)
    assert.equal(await pending, null, 'a retired scan returns no decision')
    assert.equal(host.syncPayload().params.runtimes.find((runtime) => runtime.id === id)?.install, undefined)
    assert.equal(await installs.describe(config, empty, owner), null, 'a retired description is refused at entry')
    assert.equal(await installs.launchFor(config, 'start', owner), null, 'a retired launch is refused at entry')
    assert.equal(await installs.executableFor(config, { command: 'gemini', env: 'FIXTURE_EXECUTABLE' }, owner), null, 'a retired executable is refused at entry')
    assert.equal(probes, 1, 'retired calls do not start a scan')
  })
}

for (const heldCheck of ['preflight', 'daemon'] as const) {
  test(`a retired launch returns no decision after a held ${heldCheck} check`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-install-check-owner-'))
    const store = new AgentRegistryStore(join(dir, 'agents.json'))
    const entered = deferred()
    let release!: (result: { ok: boolean; output: string }) => void
    const gate = new Promise<{ ok: boolean; output: string }>((resolve) => { release = resolve })
    const checks: string[] = []
    const installs = new InstallService({ stateDir: dir, store, locate: {
      home: dir, env: { PATH: '/fixture/bin' }, exists: (path) => path === '/fixture/bin/openclaw',
      realpath: (path) => path, probe: async () => '2026.10.1',
    }, check: async (spec) => {
      const kind = spec.args?.[0] === 'config' ? 'preflight' : 'daemon'
      checks.push(kind)
      if (kind === heldCheck) { entered.resolve(null); return gate }
      return { ok: true, output: '' }
    } })
    t.after(async () => { release({ ok: false, output: 'fixture refused' }); await rm(dir, { recursive: true, force: true }) })
    store.add({ id, name: 'Previous program', agent: 'openclaw', command: 'old-fallback' })
    const oldConfig = store.configs()[0]!
    const oldOwner = {}
    installs.register(id, oldOwner)
    const pending = installs.launchFor(oldConfig, 'start', oldOwner)
    await entered.promise
    assert.deepEqual(checks, heldCheck === 'preflight' ? ['preflight'] : ['preflight', 'daemon'])
    installs.forget(id)
    assert.equal(installs.last(id), null)
    store.patch(id, { command: 'new-fallback' })
    const newOwner = {}
    installs.register(id, newOwner)
    const current = await installs.describe(store.configs()[0]!, empty, newOwner)
    assert.equal(current?.fallback?.command, 'new-fallback')
    release({ ok: false, output: 'fixture refused' })
    assert.equal(await pending, null, 'a retired check cannot return a launch decision')
    assert.deepEqual(installs.last(id), current, 'a retired check cannot replace current metadata')
    assert.deepEqual(checks, heldCheck === 'preflight' ? ['preflight'] : ['preflight', 'daemon'])
  })
}

test('a real retired ACP start cannot publish its late first executable scan', async (t) => {
  const { AcpRuntime } = await import('@harnessdesk/adapter-acp')
  const dir = await mkdtemp(join(tmpdir(), 'hd-install-late-first-'))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  const cli = join(dir, 'hermes')
  const peer = fileURLToPath(new URL('../../../../adapter-acp/test/fixtures/fake-acp-agent.mjs', import.meta.url))
  await writeFile(cli, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(peer)}\n`, { mode: 0o755 })
  const gate = deferred()
  const entered = deferred()
  let hold = true
  let executableCalls = 0
  const installs = new InstallService({ stateDir: dir, store, locate: {
    home: dir, env: { PATH: dir }, exists: (path) => path === cli,
    realpath: (path) => path, probe: async () => {
      if (hold) { entered.resolve(null); await gate.promise }
      return '1.2.3'
    },
  } })
  const build = (config: ReturnType<typeof store.configs>[number]) => {
    const runtime = new AcpRuntime({
      ...config,
      resolveLaunch: (occasion) => installs.launchFor(config, occasion, runtime),
      resolveExecutable: (spec) => { executableCalls++; return installs.executableFor(config, spec, runtime) },
    })
    return runtime
  }
  const agents = new AgentDirectory({ store, build, usageFor: () => null, which: async () => null })
  const host = new Host({ logger: new Logger('test', { level: 'error', console: false }), state: new StateStore(join(dir, 'state.json')), agents, installs, catalogRefreshMs: 0 })
  t.after(async () => { gate.resolve(null); await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  const add = (command: string, home: string) => store.add({ id, name: command, agent: 'hermes', command, env: { HOME: dir, HERMES_HOME: home, FAKE_ACP_STORE: join(dir, 'fake-store') }, executable: { command: 'hermes', env: 'FIXTURE_EXECUTABLE' } })
  const info = () => host.syncPayload().params.runtimes.find((runtime) => runtime.id === id)!
  add('old-fallback', join(dir, 'old-home'))
  const old = build(store.configs()[0]!)
  host.register(old)
  const start = old.start().then(() => null, (error: Error) => error)
  await entered.promise
  assert.equal(executableCalls, 0)
  await host.call('acp/remove', { runtime: id })
  add('new-fallback', join(dir, 'new-home'))
  const replacement = build(store.configs()[0]!)
  host.register(replacement)
  hold = false
  const current = await host.call('runtime/installs', { runtime: id })
  assert.equal(current.fallback?.command, 'new-fallback')
  assert.match(current.signIn?.terminal ?? '', /new-home/)
  gate.resolve(null)
  assert.ok(await start)
  assert.equal(executableCalls, 1, 'the retired runtime reached its first executable callback after removal')
  assert.deepEqual(info().install, current)
  assert.equal(info().version, '1.2.3')
  assert.equal(info().install?.fallback?.command, 'new-fallback')
  assert.match(info().install?.signIn?.terminal ?? '', /new-home/)
  await replacement.start()
  assert.equal(replacement.health().state, 'ready', 'the live owner can start the scripted ACP peer')
  assert.equal(info().install?.fallback?.command, 'new-fallback')
  assert.match(info().install?.signIn?.terminal ?? '', /new-home/)
})

test('a delayed pin cannot describe a retired runtime while its row is being removed', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-install-late-describe-'))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  const check = deferred()
  const disposing = deferred()
  const disposalEntered = deferred()
  class HeldRuntime extends FakeRuntime {
    async checkInstallation() { await check.promise; return { changed: false as const, restarted: false } }
    override async dispose() { disposalEntered.resolve(null); await disposing.promise; await super.dispose() }
  }
  const installs = new InstallService({ stateDir: dir, store, locate: {
    home: dir, env: { PATH: '/fixture/bin' }, exists: (path) => path === '/fixture/bin/gemini',
    realpath: (path) => path, probe: async () => '1.2.3',
  } })
  const agents = new AgentDirectory({ store, build: (config) => new FakeRuntime({ id: config.id as RuntimeId }), usageFor: () => null, which: async () => null })
  const host = new Host({ logger: new Logger('test', { level: 'error', console: false }), state: new StateStore(join(dir, 'state.json')), agents, installs, catalogRefreshMs: 0 })
  t.after(async () => { check.resolve(null); disposing.resolve(null); await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  store.add({ id, name: 'Previous program', agent: 'gemini', command: 'gemini' })
  host.register(new HeldRuntime({ id }))
  const pending = host.call('runtime/installs/use', { runtime: id, path: null }).then(() => null, (error: Error) => error)
  const removing = host.call('acp/remove', { runtime: id })
  await disposalEntered.promise
  check.resolve(null)
  assert.ok(await pending, 'a retired request is refused')
  assert.equal(installs.last(id), null, 'the old row cannot recreate install metadata after forget')
  disposing.resolve(null)
  await removing
})
