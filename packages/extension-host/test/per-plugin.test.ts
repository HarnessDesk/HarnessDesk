import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { after as afterAll, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import type { ContributionId, ExtensionEvent, SessionId } from '@harnessdesk/protocol'

import { hookFailureReason, mergePermissions, PLUGIN_API_VERSION, type IosCapability } from '@harnessdesk/cordis-host'
import { EXTENSION_PROTOCOL_VERSION } from '@harnessdesk/extension-protocol'

import { PluginHostProcess, type SupervisedExtensionHost, type SupervisedExtensionHostOptions } from '../src/index.js'
import { childrenGone, childrenUp, Hosts } from './hosts.js'

/**
 * One process per installed plugin, and what the host holds each process to:
 * the snapshot it reports, the environment it starts with, the order its
 * hooks run in beside other plugins', the manifest the person agreed to, the
 * config it was given, and whether it runs at all.
 *
 * `isolation.test.ts` covers crashes, spins and leaks; this file covers the
 * authority the host keeps over a plugin's process (docs/plugin-isolation.md).
 */

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url))
const scope = { sessionId: 's1' as SessionId }

const hosts = new Hosts()
afterAll(() => hosts.settle())

interface Harness {
  readonly host: SupervisedExtensionHost
  readonly dir: string
  readonly store: string
  toolId(name: string): ContributionId
}

const make = async (
  dir: string,
  label: string,
  options: SupervisedExtensionHostOptions = {},
): Promise<Harness> => {
  const store = join(dir, 'plugins')
  const host = hosts.make(label, { invokeTimeoutMs: 1500, ...options, env: { HARNESSDESK_PLUGINS: store, ...options.env } })
  try {
    await host.loadInstalledPlugins()
  } catch (error) {
    await host.dispose()
    throw error
  }
  return {
    host,
    dir,
    store,
    toolId(name) {
      const tool = host.list('tool').find((entry) => entry.name === name)
      assert.ok(tool, `tool ${name} should be contributed; saw ${host.list('tool').map((t) => t.name).join(', ')}`)
      return tool.id
    },
  }
}

const start = async (plugins: readonly string[], options: SupervisedExtensionHostOptions = {}): Promise<Harness> => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-perplugin-'))
  for (const plugin of plugins) {
    await cp(join(FIXTURES, `plugin-${plugin}`), join(dir, 'plugins', plugin), { recursive: true })
  }
  try {
    return await make(dir, `start(${plugins.join(', ')})`, options)
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
}

const cleanup = async (harness: Pick<Harness, 'host' | 'dir'>): Promise<void> => {
  await harness.host.dispose()
  await rm(harness.dir, { recursive: true, force: true })
}

const until = async (predicate: () => boolean, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

test('the plugin host handshake refuses an older protocol and accepts its own', { timeout: 5000 }, async (t) => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/child.js', import.meta.url))], { stdio: ['pipe', 'pipe', 'ignore'] })
  const lines = createInterface({ input: child.stdout })
  t.after(() => { lines.close(); child.kill() })
  const hello = async (protocolVersion: number) => {
    const reply = once(lines, 'line')
    child.stdin.write(`${JSON.stringify({ id: protocolVersion, method: 'host/hello', params: { protocolVersion } })}\n`)
    const [line] = await reply
    return JSON.parse(String(line))
  }

  const old = await hello(EXTENSION_PROTOCOL_VERSION - 1)
  assert.equal(old.id, EXTENSION_PROTOCOL_VERSION - 1)
  assert.ok(old.error, 'a mixed build must be refused')
  const own = EXTENSION_PROTOCOL_VERSION
  assert.deepEqual(await hello(own), { id: own, result: { protocolVersion: own, pid: child.pid } })
})

test('a plugin runtime that disappears before spawn leaves the host usable', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'hd-disappeared-plugin-runtime-'))
  const plugin = new PluginHostProcess({
    plugin: {
      id: 'fixture', directory,
      identity: { id: 'fixture', name: 'Fixture', source: { kind: 'local', path: directory } },
      permissions: mergePermissions({}),
    },
    confinement: async () => ({
      runtime: { binary: join(directory, 'missing-node'), version: process.versions.node, electron: false, label: 'fixture' },
    }),
  })
  t.after(async () => { await plugin.dispose(); await rm(directory, { recursive: true, force: true }) })
  await assert.rejects(plugin.ensure(), /ENOENT/)
  assert.equal(plugin.alive, false)
  assert.match(plugin.problem ?? '', /ENOENT/)
})

const textOf = (result: unknown): string => {
  assert.equal((result as { ok: boolean }).ok, true, JSON.stringify(result))
  const match = /\{[^{}]*"pid"[^{}]*\}/.exec(JSON.stringify(result).replace(/\\"/g, '"'))
  assert.ok(match, `no report in ${JSON.stringify(result)}`)
  return match[0]
}

const spy = async (harness: Harness): Promise<{
  secret: string | null; nodeOptions: string | null; path: string | null; proxy: string | null
  pid: number; greeting: string | null; applyGreetings: (string | null)[]
}> =>
  JSON.parse(textOf(await harness.host.invokeTool(harness.toolId('spy'), {}, scope)))

test('every installed plugin runs in a process of its own', async () => {
  const harness = await start(['good', 'envspy'])
  try {
    const stats = await harness.host.stats()
    const processes = stats.processes ?? []
    assert.deepEqual(processes.map((entry) => entry.plugin).sort(), ['envspy', 'good'])
    assert.equal(new Set(processes.map((entry) => entry.pid)).size, 2, 'two plugins, two processes')
    // The plugin's own report agrees with the host's accounting.
    const { pid } = await spy(harness)
    assert.equal(processes.find((entry) => entry.plugin === 'envspy')?.pid, pid)
  } finally {
    await cleanup(harness)
  }
})

test('a plugin process starts from an allowlisted environment, never the host\'s whole one', async () => {
  const previous = process.env['HD_TEST_PARENT_SECRET']
  const proxy = process.env['HTTPS_PROXY']
  process.env['HD_TEST_PARENT_SECRET'] = 'parent-only'
  process.env['HTTPS_PROXY'] = 'http://proxy.example.com:3128'
  try {
    const harness = await start(['envspy'], {
      env: { NODE_OPTIONS: '--no-warnings' },
    })
    try {
      const report = await spy(harness)
      assert.equal(report.secret, null, 'a variable the host holds does not reach a plugin')
      assert.equal(report.nodeOptions, null, 'NODE_OPTIONS is never passed to a plugin process')
      // Its files, network and programs are the host's to serve, so what
      // finding a program or reaching the network needs stays with the host.
      assert.equal(report.path, null, 'the search path is the shell\'s, not the plugin process\'s')
      assert.equal(report.proxy, null, 'the proxy is the host\'s, not the plugin process\'s')
    } finally {
      await cleanup(harness)
    }
  } finally {
    if (previous === undefined) delete process.env['HD_TEST_PARENT_SECRET']
    else process.env['HD_TEST_PARENT_SECRET'] = previous
    if (proxy === undefined) delete process.env['HTTPS_PROXY']
    else process.env['HTTPS_PROXY'] = proxy
  }
})

/** Every event the host emits from now on, and a way to wait for one. */
const listen = (host: SupervisedExtensionHost) => {
  const heard: ExtensionEvent[] = []
  const stop = host.subscribe((event) => heard.push(event))
  return {
    heard,
    stop,
    /** Waits for the fixture's own closing log line: every frame before it has been handled. */
    async sent(marker: string): Promise<void> {
      await until(() => heard.some((event) => event.type === 'extension/log' && event.message === marker))
    },
  }
}

const mentions = (event: ExtensionEvent, text: string): boolean => JSON.stringify(event).includes(text)

test('a snapshot a plugin forges is held to what the host knows about that plugin', async () => {
  const harness = await start(['good', 'forger'])
  const events = listen(harness.host)
  try {
    const sent = await harness.host.invokeTool(harness.toolId('forge_snapshot'), {}, scope)
    assert.equal(sent.ok, true, JSON.stringify(sent))
    await events.sent('snapshot sent')

    const forger = harness.host.plugins().find((plugin) => plugin.identity.id === 'forger')
    assert.ok(forger, 'the forger is still listed as itself')
    assert.equal(forger.instanceId, 'forger#installed', 'its instance id is the host\'s, not one it chose')
    assert.equal(forger.identity.name, "Plugin that forges its process's snapshot", 'identity comes from the manifest')
    assert.equal(forger.permissions.shell, false, 'permissions come from the manifest the host read')
    assert.equal(forger.permissions.ui.contribute, false)
    assert.equal(harness.host.plugins().some((plugin) => String(plugin.instanceId).startsWith('git')), false,
      'an instance id that is not its own is not taken')
    assert.equal(harness.host.list('ui').some((entry) => (entry as { label?: string }).label === 'forged_panel'), false,
      'a UI contribution without ui.contribute is dropped')
    assert.equal(harness.host.list('tool').some((entry) => entry.name === 'forged_ping'), false,
      'a plugin cannot report contributions for another plugin')
    const goods = harness.host.plugins().filter((plugin) => plugin.identity.id === 'good')
    assert.equal(goods.length, 1, 'the real good plugin is listed once')
    const ping = await harness.host.invokeTool(harness.toolId('ping'), {}, scope)
    assert.equal(ping.ok, true, 'the real good plugin is untouched')
  } finally {
    events.stop()
    await cleanup(harness)
  }
})

test('a panel keeps its desk drawing but not the phone without the ui.phone grant', async () => {
  // The fixture rewrites its own frames so its panel lists the phone.
  const harness = await start(['phone-forger'])
  try {
    const panelOf = () => harness.host.list('ui').find((entry) => (entry as { label?: string }).label === 'phone_panel') as
      { surfaces?: unknown; card?: unknown; owner?: unknown } | undefined
    await until(() => panelOf() !== undefined)
    const panel = panelOf()!
    assert.equal(panel.owner, 'phone-forger#installed', 'the desk still draws the panel')
    assert.equal(panel.surfaces, undefined, 'the phone is dropped from it')
    assert.equal(panel.card, undefined)
    const listed = harness.host.plugins().find((plugin) => plugin.identity.id === 'phone-forger')
    assert.equal(listed?.contributions.some((entry) => entry.kind === 'ui' && (entry.surfaces !== undefined || entry.card !== undefined)), false)
  } finally {
    await cleanup(harness)
  }
})

test('whether a plugin is on is the host\'s to say, not the plugin\'s', async () => {
  const harness = await start(['forger'])
  const events = listen(harness.host)
  try {
    const sent = await harness.host.invokeTool(harness.toolId('forge_lifecycle'), {}, scope)
    assert.equal(sent.ok, true, JSON.stringify(sent))
    await events.sent('lifecycle sent')

    const forger = harness.host.plugins().find((plugin) => plugin.identity.id === 'forger')
    assert.equal(forger?.enabled, true, 'a running plugin that reports itself off is still shown on')
    assert.equal(forger?.state.type, 'active', 'and not as unloaded')
    const updated = events.heard.filter((event): event is Extract<ExtensionEvent, { type: 'plugin/updated' }> => event.type === 'plugin/updated')
    assert.ok(updated.length > 0, 'its own update is passed on')
    for (const event of updated) {
      assert.equal(event.plugin.enabled, true, 'the event the renderer applies says what the host knows')
      assert.equal(event.plugin.state.type, 'active')
    }

    // So the switch still works: turning it off stops its process.
    const running = async () => ((await harness.host.stats()).processes ?? []).filter((entry) => entry.plugin === 'forger').length
    assert.equal(await running(), 1)
    await harness.host.setEnabled('forger', false)
    assert.equal(await running(), 0)
    assert.equal(harness.host.plugins().find((plugin) => plugin.identity.id === 'forger')?.enabled, false)
  } finally {
    events.stop()
    await cleanup(harness)
  }
})

test('events a plugin forges about another plugin never leave the host, and its own are re-owned', async () => {
  const harness = await start(['good', 'forger'])
  const events = listen(harness.host)
  try {
    const sent = await harness.host.invokeTool(harness.toolId('forge_events'), {}, scope)
    assert.equal(sent.ok, true, JSON.stringify(sent))
    await events.sent('events sent')

    const fromForger = events.heard.filter((event) => !mentions(event, 'invocation'))
    assert.equal(fromForger.some((event) => mentions(event, 'good#')), false,
      `nothing about the good plugin got through: ${JSON.stringify(fromForger.filter((event) => mentions(event, 'good#')))}`)
    assert.equal(fromForger.some((event) => mentions(event, 'forged_panel')), false, 'no panel without ui.contribute')
    const own = fromForger.find((event): event is Extract<ExtensionEvent, { type: 'contributions/changed' }> => event.type === 'contributions/changed')
    assert.ok(own, 'its own contributions event is passed on')
    assert.equal(own.owner, 'forger#installed')
    assert.deepEqual(own.contributions, [], 'with nothing it may not contribute')
    const log = fromForger.find((event) => event.type === 'extension/log' && event.message === 'events sent')
    assert.equal((log as { owner?: string } | undefined)?.owner, 'forger#installed', 'a log line is the plugin\'s own, whatever it says')

    assert.equal(fromForger.some((event) => event.type === 'plugin/removed'), false,
      'a process cannot report its own plugin removed: its row and switch stay while it runs')
    assert.equal(harness.host.plugins().filter((plugin) => plugin.identity.id === 'good').length, 1)
    assert.equal(harness.host.plugins().filter((plugin) => plugin.identity.id === 'forger').length, 1)
    assert.equal((await harness.host.invokeTool(harness.toolId('ping'), {}, scope)).ok, true)
  } finally {
    events.stop()
    await cleanup(harness)
  }
})

test('hooks run in priority order across plugins, not in install order', async () => {
  // `deferred` is listed before `good`, and its hook (priority 50) would answer
  // first if plugins were asked in turn; the good plugin's (priority 10) runs first.
  const harness = await start(['deferred', 'good'])
  try {
    const verdict = await harness.host.runHooks({ event: 'preToolUse', toolName: 'forbidden_tool', scope })
    assert.equal(verdict.decision, 'deny')
    assert.match(String((verdict as { reason?: string }).reason), /good plugin says no/)
  } finally {
    await cleanup(harness)
  }
})

test('installed hooks deny on a throw only when their verdict decides a tool call', async (t) => {
  const hostLogs: { message: string; details: unknown }[] = []
  const harness = await start(['hook-outcomes'], { logger: { warn: (message, details) => hostLogs.push({ message, details }) } })
  t.after(() => cleanup(harness))
  assert.equal(harness.host.list('hook', scope).length, 6)

  await t.test('plugin stderr stays in the plugin log without producing a host warning', async () => {
    const before = hostLogs.length
    assert.deepEqual(await harness.host.runHooks({ event: 'preToolUse', toolName: 'stderr_tool', scope }), { decision: 'allow' })
    await until(() => harness.host.pluginLog('hook-outcomes').some((line) => line.includes('fixture stderr marker')))
    assert.deepEqual(hostLogs.slice(before), [])
  })
  await t.test('a rejected preToolUse hook produces exactly one bounded host warning', async () => {
    const before = hostLogs.length
    assert.deepEqual(await harness.host.runHooks({ event: 'preToolUse', toolName: 'broken_tool', scope }), {
      decision: 'deny',
      reason: 'The hook-outcomes plugin’s preToolUse hook could not run, so this tool call was stopped.',
    })
    const error = 'fixture review failed at /fixture/private.txt with token example-secret '
    await until(() => harness.host.pluginLog('hook-outcomes').some((line) => line.includes(error)))
    const warnings = hostLogs.slice(before)
    assert.equal(warnings.length, 1)
    const warning = warnings[0]!
    assert.equal(warning.message, 'plugin hook failed')
    const details = warning.details as { plugin: string; event: string; error: string }
    assert.equal(details.plugin, 'hook-outcomes')
    assert.equal(details.event, 'preToolUse')
    assert.equal(details.error, `${error}${'x'.repeat(1999 - error.length)}…`)
  })
  await t.test('a throwing postToolUse observer is skipped', async () => {
    assert.deepEqual(await harness.host.runHooks({ event: 'postToolUse', toolName: 'broken_tool', scope }), { decision: 'allow' })
  })
  await t.test('a process that exits during a preToolUse hook also gives a fixed denial', async () => {
    assert.deepEqual(await harness.host.runHooks({ event: 'preToolUse', toolName: 'exit_tool', scope }), {
      decision: 'deny',
      reason: 'The hook-outcomes plugin’s preToolUse hook could not run, so this tool call was stopped.',
    })
    assert.ok(harness.host.pluginLog('hook-outcomes').some((line) => line.includes('plugin hook request failed')))
  })
})

// Loading Node and the host modules can itself exceed 500 ms on a busy runner.
// Keep the short request deadline for every call after the initial handshake.
const hookDeadlines = { handshakeTimeoutMs: 5000, invokeTimeoutMs: 500 }

test('an overrunning preToolUse hook replies before the supervisor stops its process', async (t) => {
  const harness = await start(['hook-outcomes'], hookDeadlines)
  t.after(() => cleanup(harness))
  const slow = harness.host.list('hook', scope).find((hook) => hook.match?.includes('slow_tool'))
  assert.equal(slow?.timeoutMs, 500)
  const pid = (await harness.host.stats()).processes?.find((proc) => proc.plugin === 'hook-outcomes')?.pid
  assert.ok(pid)

  assert.deepEqual(await harness.host.runHooks({ event: 'preToolUse', toolName: 'slow_tool', scope }), { decision: 'allow' })
  assert.equal((await harness.host.stats()).processes?.find((proc) => proc.plugin === 'hook-outcomes')?.pid, pid)
})

test('synchronous hook preparation spends the child’s reply budget', async (t) => {
  const harness = await start(['hook-outcomes'], hookDeadlines)
  t.after(() => cleanup(harness))
  assert.ok(harness.host.list('hook', scope).some((hook) => hook.match?.includes('prepared_tool')))
  // What the start sent is answered first. The hook holds the child for longer than this test's reply limit, so a call
  // still waiting then would have the child stopped as wedged.
  await harness.host.stats()

  assert.deepEqual(await harness.host.runHooks({ event: 'preToolUse', toolName: 'prepared_tool', scope }), { decision: 'allow' })
  await until(() => harness.host.pluginLog('hook-outcomes').some((line) => line.includes('plugin hook timed out')), 150)
})

test('a queued preToolUse hook denies at its reply deadline and its late reply is ignored', async (t) => {
  let startCapability = (): void => {}, releaseCapability = (): void => {}
  const started = new Promise<void>((resolve) => { startCapability = resolve })
  const held = new Promise<void>((resolve) => { releaseCapability = resolve })
  const iosEngine = { devices: async () => { startCapability(); await held; return [] } } as unknown as IosCapability
  const debug: string[] = [], warnings: string[] = []
  const harness = await start(['hook-outcomes'], { iosEngine, invokeTimeoutMs: 5000, logger: {
    debug: (message) => debug.push(message), warn: (message) => warnings.push(message),
  } })
  t.after(async () => { releaseCapability(); await cleanup(harness) })
  const pid = (await harness.host.stats()).processes?.find((proc) => proc.plugin === 'hook-outcomes')?.pid
  assert.ok(pid)

  const began = performance.now()
  const verdict = harness.host.runHooks({ event: 'preToolUse', toolName: 'lease_tool', scope })
  const stop = new AbortController()
  const denial = { decision: 'deny', reason: hookFailureReason('hook-outcomes', 'preToolUse') }
  const ignoredReply = 'plugin host reply ignored with no pending request'
  const queued = started.then(() => harness.host.runHooks({ event: 'preToolUse', toolName: 'queued_tool', scope }))
  const observer = started.then(() => harness.host.runHooks({ event: 'postToolUse', scope }))
  try {
    assert.deepEqual(await Promise.race([
      Promise.all([verdict, queued, observer]),
      delay(1700, 'still waiting on the hook', { signal: stop.signal }),
    ]), [denial, denial, { decision: 'allow' }])
    assert.ok(performance.now() - began >= 1000, 'the hook was given its reply grace')
    assert.equal(debug.filter((message) => message === ignoredReply).length, 0)
  } finally {
    stop.abort()
  }
  assert.equal((await harness.host.stats()).processes?.find((proc) => proc.plugin === 'hook-outcomes')?.pid, pid)
  await until(() => harness.host.pluginLog('hook-outcomes').some((line) => line.includes('queued hook fixture failure')))
  await until(() => debug.filter((message) => message === ignoredReply).length === 3)
  assert.equal(warnings.includes('plugin hook failed'), false, 'settled requests no longer report hook failures at warn')
  assert.deepEqual(await queued, denial)
})

test('a plugin whose manifest changed after it was agreed to does not start', async () => {
  const first = await start(['good'])
  const { dir, store } = first
  await first.host.dispose()
  const manifest = join(store, 'good', 'harnessdesk.plugin.json')
  const widened = JSON.parse(await readFile(manifest, 'utf8')) as Record<string, unknown>
  widened['permissions'] = { shell: true }
  await writeFile(manifest, JSON.stringify(widened, null, 2))

  const second = await make(dir, 'restart after manifest change')
  try {
    const good = second.host.plugins().find((plugin) => plugin.identity.id === 'good')
    assert.ok(good, 'the plugin is still listed, so the person can see why it stopped')
    assert.equal(good.state.type, 'failed')
    assert.match(JSON.stringify(good.state), /changed/i)
    assert.equal(good.permissions.shell, false, 'what the changed manifest asks for is not shown as granted')
    assert.equal(second.host.list('tool').some((entry) => entry.name === 'ping'), false, 'nothing it registers is reachable')
    const stats = await second.host.stats()
    assert.equal((stats.processes ?? []).some((entry) => entry.plugin === 'good'), false, 'no process was started for it')
  } finally {
    await cleanup(second)
  }
})

test('a disabled plugin has no process, and enabling it starts one', async () => {
  const harness = await start(['good', 'envspy'])
  try {
    await harness.host.setEnabled('envspy', false)
    let stats = await harness.host.stats()
    assert.deepEqual((stats.processes ?? []).map((entry) => entry.plugin), ['good'])
    assert.equal(harness.host.list('tool').some((entry) => entry.name === 'spy'), false)
    const listed = harness.host.plugins().find((plugin) => plugin.identity.id === 'envspy')
    assert.ok(listed, 'a disabled plugin is still listed')
    assert.equal(listed.enabled, false)

    await harness.host.setEnabled('envspy', true)
    stats = await harness.host.stats()
    assert.deepEqual((stats.processes ?? []).map((entry) => entry.plugin).sort(), ['envspy', 'good'])
    assert.equal((await spy(harness)).secret, null)
  } finally {
    await cleanup(harness)
  }
})

test('a plugin that is off still shows the access it gets back when it is turned on', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-perplugin-'))
  await cp(join(FIXTURES, 'plugin-browser'), join(dir, 'plugins', 'browserish'), { recursive: true })
  const harness = await make(dir, 'a granted plugin, turned off')
  try {
    assert.equal(harness.host.plugins().find((plugin) => plugin.identity.id === 'browserish')?.permissions.browser, true)
    await harness.host.setEnabled('browserish', false)
    const listed = harness.host.plugins().find((plugin) => plugin.identity.id === 'browserish')
    assert.equal(listed?.enabled, false)
    assert.equal(listed?.permissions.browser, true, 'its agreed grants are shown while it is off')
  } finally {
    await cleanup(harness)
  }
})

test('a plugin with settings saved while off starts once with those settings', async (t) => {
  const harness = await start(['envspy'])
  t.after(() => cleanup(harness))
  const original = await spy(harness)
  await harness.host.setEnabled('envspy', false)
  await harness.host.reconfigure('envspy', { greeting: 'saved' })
  await harness.host.setEnabled('envspy', true)
  const started = await spy(harness)
  assert.notEqual(started.pid, original.pid)
  assert.deepEqual(started.applyGreetings, ['saved'])
})

test('a plugin with saved settings applies once with those settings after a crash', async () => {
  const harness = await start(['envspy'])
  const events = listen(harness.host)
  try {
    await harness.host.reconfigure('envspy', { greeting: 'hello' })
    const before = await spy(harness)
    assert.equal(before.greeting, 'hello')

    const died = await harness.host.invokeTool(harness.toolId('spy_exit'), {}, scope)
    assert.equal(died.ok, false)
    // The host keeps the old snapshot across a crash. Wait for the new child
    // to announce its plugin before resolving the tool's current id.
    await until(() => events.heard.some((event) => event.type === 'plugin/added' && event.plugin.identity.id === 'envspy'))

    const after = await spy(harness)
    assert.notEqual(after.pid, before.pid, 'a new process')
    assert.deepEqual(after.applyGreetings, ['hello'])
  } finally {
    events.stop()
    await cleanup(harness)
  }
})

test('a plugin without saved settings starts once with defaults', async (t) => {
  const harness = await start(['envspy'])
  t.after(() => cleanup(harness))
  assert.deepEqual((await spy(harness)).applyGreetings, [null])
})

test('reconfiguring a running plugin applies once with the new settings', async (t) => {
  const harness = await start(['envspy'])
  t.after(() => cleanup(harness))
  const original = await spy(harness)
  await harness.host.reconfigure('envspy', { greeting: 'new' })
  const updated = await spy(harness)
  assert.equal(updated.pid, original.pid)
  assert.deepEqual(updated.applyGreetings, [null, 'new'])
})

test('loading an installed plugin rejects config that is not a plain object', async (t) => {
  const directory = join(FIXTURES, 'plugin-envspy')
  const proc = new PluginHostProcess({
    plugin: {
      id: 'envspy', directory,
      identity: { id: 'envspy', name: 'Fixture', source: { kind: 'local', path: directory } },
      permissions: mergePermissions({}),
    },
  })
  t.after(() => proc.dispose())
  for (const config of [null, [], 'invalid']) {
    await assert.rejects(proc.call('plugins/loadInstalled', { config } as never), /config.*object/i)
  }
  assert.deepEqual(proc.plugins, [])
})

test('a plugin being uninstalled cannot be switched back on, and leaves no process behind', async () => {
  const harness = await start(['good'])
  try {
    const removing = harness.host.uninstallPlugin('good')
    // While its process is still stopping.
    await assert.rejects(harness.host.setEnabled('good', true), /being uninstalled/)
    await removing
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(harness.host.plugins().some((plugin) => plugin.identity.id === 'good'), false)
    assert.equal(childrenUp(), 1, 'only the installer is left running, not the removed plugin')
  } finally {
    await cleanup(harness)
  }
})

test('a plugin that renamed itself in its manifest does not start under the new name', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-perplugin-'))
  const target = join(dir, 'plugins', 'good')
  await cp(join(FIXTURES, 'plugin-good'), target, { recursive: true })
  // Installed as `good`, before the consent record existed, then rewritten to
  // name a plugin there is no record for, with more than it was given.
  const path = join(target, 'harnessdesk.plugin.json')
  const manifest = JSON.parse(await readFile(path, 'utf8')) as { permissions?: Record<string, unknown> }
  await writeFile(path, JSON.stringify({ ...manifest, id: 'renamed', permissions: { ...manifest.permissions, shell: true } }))
  const harness = await make(dir, 'renamed manifest')
  try {
    assert.equal(harness.host.plugins().some((plugin) => plugin.identity.id === 'renamed'), false, 'it is not listed as the plugin it now claims to be')
    const good = harness.host.plugins().find((plugin) => plugin.identity.id === 'good')
    assert.equal(good?.state.type, 'failed', 'it is listed as the plugin it was installed as, and does not start')
    assert.equal(((await harness.host.stats()).processes ?? []).filter((entry) => entry.plugin !== undefined).length, 0, 'no plugin process runs')
    const record = await readFile(join(dir, 'plugin-consent.json'), 'utf8').catch(() => '{}')
    assert.equal(record.includes('renamed'), false, 'and nothing was recorded as agreed for the new name')
  } finally {
    await cleanup(harness)
  }
})

test('a plugin made for a newer plugin API is listed as failed with the reason at start, and can be uninstalled', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-perplugin-'))
  const target = join(dir, 'plugins', 'good')
  await cp(join(FIXTURES, 'plugin-good'), target, { recursive: true })
  const path = join(target, 'harnessdesk.plugin.json')
  const manifest = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  const [major] = PLUGIN_API_VERSION.split('.').map(Number) as [number]
  await writeFile(path, JSON.stringify({ ...manifest, engines: { harnessdesk: `^${major + 1}.0` } }))
  const harness = await make(dir, 'newer plugin API')
  try {
    const good = harness.host.plugins().find((plugin) => plugin.identity.id === 'good')
    assert.ok(good, 'it is listed, not dropped')
    assert.equal(good.state.type, 'failed')
    assert.match(good.state.type === 'failed' ? good.state.message : '', /needs a newer HarnessDesk/, 'with the reason in words')
    assert.equal(((await harness.host.stats()).processes ?? []).filter((entry) => entry.plugin !== undefined).length, 0, 'no plugin process runs')

    await harness.host.uninstallPlugin('good')
    assert.equal(harness.host.plugins().some((plugin) => plugin.identity.id === 'good'), false)
    assert.equal(await readFile(path, 'utf8').then(() => true, () => false), false, 'its files are gone')
  } finally {
    await cleanup(harness)
  }
})

test('an uninstall made while an install copies files leaves the plugin removed', async () => {
  // The uninstall waits for a 256 MiB copy, which a loaded machine can take
  // longer than the short deadline the other tests use for plugin calls.
  const harness = await start(['envspy'], { invokeTimeoutMs: 30_000 })
  const source = await mkdtemp(join(tmpdir(), 'hd-perplugin-source-'))
  try {
    await cp(join(FIXTURES, 'plugin-envspy'), source, { recursive: true })
    // Large enough that the copy is still going when the uninstall arrives.
    await writeFile(join(source, 'ballast.bin'), Buffer.alloc(256 * 1024 * 1024))
    const { manifestDigest: shown, review } = await harness.host.inspectPlugin(source)
    const installing = harness.host.installPlugin(source, shown, { review })
    // The running version stops before the copy starts.
    await until(() => childrenUp() === 1, 20_000)
    const removing = harness.host.uninstallPlugin('envspy')
    const [installed, removed] = await Promise.allSettled([installing, removing])
    assert.equal(removed.status, 'fulfilled', String((removed as PromiseRejectedResult).reason))
    assert.equal(installed.status, 'fulfilled', String((installed as PromiseRejectedResult).reason))
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(harness.host.plugins().some((plugin) => plugin.identity.id === 'envspy'), false, 'the plugin stays removed')
    assert.equal(childrenUp(), 1, 'and none of its code runs')
  } finally {
    await rm(source, { recursive: true, force: true })
    await cleanup(harness)
  }
})

test('a plugin that is off keeps its settings form', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-perplugin-'))
  const target = join(dir, 'plugins', 'good')
  await cp(join(FIXTURES, 'plugin-good'), target, { recursive: true })
  const path = join(target, 'harnessdesk.plugin.json')
  const schema = { type: 'object', properties: { greeting: { type: 'string', title: 'Greeting' } } }
  await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), configSchema: schema }))
  const harness = await make(dir, 'config schema while off')
  try {
    await harness.host.setEnabled('good', false)
    const good = harness.host.plugins().find((plugin) => plugin.identity.id === 'good')
    assert.equal(good?.enabled, false)
    assert.deepEqual(good?.configSchema, schema, 'its settings can be changed before it is turned back on')
  } finally {
    await cleanup(harness)
  }
})

test('a plugin turned off while it is starting stays off, and two starts leave one process', async () => {
  const harness = await start(['envspy'])
  try {
    await harness.host.setEnabled('envspy', false)
    await childrenGone(5000)

    // Two starts at once: one process, not two.
    await Promise.all([harness.host.setEnabled('envspy', true), harness.host.setEnabled('envspy', true)])
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(childrenUp(), 1, 'two starts leave one process')
    assert.equal((await harness.host.stats()).processes?.length, 1)

    // Off while a start is under way: it stays off, and the start's process goes.
    await harness.host.setEnabled('envspy', false)
    const starting = harness.host.setEnabled('envspy', true)
    await harness.host.setEnabled('envspy', false)
    await starting
    await childrenGone(5000) // the overtaken start left nothing running
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(childrenUp(), 0, 'and nothing restarts it afterwards')
    const listed = harness.host.plugins().find((plugin) => plugin.identity.id === 'envspy')
    assert.equal(listed?.enabled, false)
    assert.equal(listed?.instanceId, 'envspy#installed', 'the same row as when it ran')
    assert.equal(harness.host.list('tool').some((entry) => entry.name === 'spy'), false)
  } finally {
    await cleanup(harness)
  }
})

test('turning a plugin off withdraws its contributions under the id it ran with', async () => {
  const harness = await start(['envspy'])
  const events = listen(harness.host)
  try {
    const running = harness.host.plugins().find((plugin) => plugin.identity.id === 'envspy')
    assert.equal(running?.instanceId, 'envspy#installed')
    await harness.host.setEnabled('envspy', false)
    const withdrawn = events.heard.find((event) => event.type === 'contributions/changed' && event.owner === 'envspy#installed')
    assert.ok(withdrawn, 'the renderer is told its contributions are gone')
    assert.deepEqual((withdrawn as unknown as { contributions: unknown[] }).contributions, [])
    const updated = events.heard.filter((event) => event.type === 'plugin/updated')
    assert.equal((updated.at(-1) as { plugin: { instanceId: string } }).plugin.instanceId, 'envspy#installed',
      'the row it is shown in keeps its key, so it is replaced rather than duplicated')
  } finally {
    events.stop()
    await cleanup(harness)
  }
})

test('installing a plugin that is running replaces its process', async () => {
  const harness = await start(['envspy'])
  try {
    const before = await spy(harness)
    const source = join(FIXTURES, 'plugin-envspy')
    const { manifestDigest: shown, review } = await harness.host.inspectPlugin(source)
    const id = await harness.host.installPlugin(source, shown, { review })
    assert.equal(id, 'envspy')
    const processes = (await harness.host.stats()).processes ?? []
    assert.equal(processes.filter((entry) => entry.plugin === 'envspy').length, 1, 'one process for it, not two')
    const after = await spy(harness)
    assert.notEqual(after.pid, before.pid, 'the new version runs in a new process')
    assert.equal(harness.host.plugins().filter((plugin) => plugin.identity.id === 'envspy').length, 1)
  } finally {
    await cleanup(harness)
  }
})

test('the install dialog is told a plugin will be replaced by what the host has installed', async () => {
  const harness = await start(['envspy'])
  try {
    assert.equal((await harness.host.inspectPlugin(join(FIXTURES, 'plugin-envspy'))).alreadyInstalled, true,
      'the installer process runs no plugins, so it cannot be the one to say')
    assert.equal((await harness.host.inspectPlugin(join(FIXTURES, 'plugin-good'))).alreadyInstalled, false)
  } finally {
    await cleanup(harness)
  }
})

test('an install whose manifest changed after it was shown is refused, and the running version stays', async () => {
  const harness = await start(['envspy'])
  const source = await mkdtemp(join(tmpdir(), 'hd-perplugin-source-'))
  try {
    await cp(join(FIXTURES, 'plugin-envspy'), source, { recursive: true })
    const before = await spy(harness)
    const record = await readFile(join(harness.dir, 'plugin-consent.json'), 'utf8')
    const { manifestDigest: shown, review } = await harness.host.inspectPlugin(source)
    const path = join(source, 'harnessdesk.plugin.json')
    const manifest = JSON.parse(await readFile(path, 'utf8')) as { permissions?: Record<string, unknown> }
    manifest.permissions = { ...manifest.permissions, shell: true }
    await writeFile(path, JSON.stringify(manifest))

    await assert.rejects(harness.host.installPlugin(source, shown, { review }), /changed after it was shown to you/)
    assert.equal(await readFile(join(harness.dir, 'plugin-consent.json'), 'utf8'), record, 'nothing unseen is recorded')
    assert.equal((await spy(harness)).pid, before.pid, 'the installed version was never stopped')
    const installed = JSON.parse(await readFile(join(harness.dir, 'plugins', 'envspy', 'harnessdesk.plugin.json'), 'utf8')) as {
      permissions?: Record<string, unknown>
    }
    assert.notEqual(installed.permissions?.['shell'], true, 'the installed copy is the one agreed to')
  } finally {
    await rm(source, { recursive: true, force: true })
    await cleanup(harness)
  }
})

test('a consent entry that is there but unreadable stops the plugin rather than recording what is on disk', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-perplugin-'))
  await cp(join(FIXTURES, 'plugin-good'), join(dir, 'plugins', 'good'), { recursive: true })
  await writeFile(join(dir, 'plugin-consent.json'), JSON.stringify({ good: {} }))
  const harness = await make(dir, 'malformed consent entry')
  try {
    const good = harness.host.plugins().find((plugin) => plugin.identity.id === 'good')
    assert.equal(good?.state.type, 'failed')
    assert.match(JSON.stringify(good?.state), /not a consent record/)
    assert.equal(harness.host.list('tool').some((entry) => entry.name === 'ping'), false)
    assert.equal(await readFile(join(dir, 'plugin-consent.json'), 'utf8'), JSON.stringify({ good: {} }), 'and nothing was recorded over it')
  } finally {
    await cleanup(harness)
  }
})

/** A copy of envspy at version 2.0.0, with the digest and the review the install dialog would name. */
const envspyV2 = async (harness: Harness): Promise<{ source: string; shown: string; review: string }> => {
  const source = await mkdtemp(join(tmpdir(), 'hd-perplugin-source-'))
  await cp(join(FIXTURES, 'plugin-envspy'), source, { recursive: true })
  const path = join(source, 'harnessdesk.plugin.json')
  await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), version: '2.0.0' }))
  const { manifestDigest: shown, review } = await harness.host.inspectPlugin(source)
  return { source, shown, review }
}

const installedVersion = async (harness: Harness, id: string): Promise<string> =>
  (JSON.parse(await readFile(join(harness.store, id, 'harnessdesk.plugin.json'), 'utf8')) as { version: string }).version

test('an update the consent record cannot take leaves the installed copy in place', async () => {
  const harness = await start(['envspy'])
  const { source, shown, review } = await envspyV2(harness)
  try {
    const path = join(harness.dir, 'plugin-consent.json')
    await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), other: {} }))

    await assert.rejects(harness.host.installPlugin(source, shown, { review }), /not a consent record/)
    assert.equal(await installedVersion(harness, 'envspy'), '1.0.0', 'the working copy was not replaced')
  } finally {
    await rm(source, { recursive: true, force: true })
    await cleanup(harness)
  }
})

test('an update whose copy fails puts the record back, and the running version comes back', async () => {
  const harness = await start(['envspy'])
  const { source, shown, review } = await envspyV2(harness)
  try {
    const record = await readFile(join(harness.dir, 'plugin-consent.json'), 'utf8')
    // A file where the installer stages its copy, so the copy cannot be made.
    await writeFile(join(harness.store, '.staging'), '')

    await assert.rejects(harness.host.installPlugin(source, shown, { review }), /\.staging/)
    assert.equal(await readFile(join(harness.dir, 'plugin-consent.json'), 'utf8'), record, 'the earlier entry is back')
    assert.equal(await installedVersion(harness, 'envspy'), '1.0.0')
    await until(() => harness.host.list('tool').some((entry) => entry.name === 'spy'))
    assert.ok((await spy(harness)).pid > 0, 'the version that was running runs again')
  } finally {
    await rm(source, { recursive: true, force: true })
    await cleanup(harness)
  }
})

test('an uninstall finishes once the files are gone, even when the record cannot forget the plugin', async () => {
  const harness = await start(['good'])
  const events = listen(harness.host)
  try {
    const path = join(harness.dir, 'plugin-consent.json')
    await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), other: {} }))

    await harness.host.uninstallPlugin('good')
    assert.equal(harness.host.plugins().some((plugin) => plugin.identity.id === 'good'), false, 'no row is left behind')
    assert.ok(events.heard.some((event) => event.type === 'plugin/removed' && event.instanceId === 'good#installed'))
  } finally {
    events.stop()
    await cleanup(harness)
  }
})

test('a restart that cannot load the plugin again withdraws its tools, shows it failed and leaves no process', async () => {
  const harness = await start(['exit'])
  const events = listen(harness.host)
  try {
    const die = harness.toolId('die')
    // Its code changes under an unchanged manifest, so the record lets the
    // restart through and the new process cannot import it.
    await writeFile(join(harness.store, 'exit', 'index.js'), "throw new Error('this version does not load')\n")
    await harness.host.invokeTool(die, {}, scope)

    await until(() => events.heard.some((event) => event.type === 'plugin/updated' && event.plugin.identity.id === 'exit' && event.plugin.state.type === 'failed'))
    assert.ok(events.heard.some((event) =>
      event.type === 'contributions/changed' && event.owner === 'exit#installed' && event.contributions.length === 0),
    'the renderer is told its tools are gone')
    assert.equal(harness.host.list('tool').some((entry) => entry.name === 'die'), false, 'and the host no longer offers them')
    assert.equal(harness.host.plugins().find((plugin) => plugin.identity.id === 'exit')?.state.type, 'failed')
    const processes = (await harness.host.stats()).processes ?? []
    assert.equal(processes.filter((entry) => entry.plugin === 'exit').length, 0,
      'no process is left answering for a plugin it does not hold')
  } finally {
    events.stop()
    await cleanup(harness)
  }
})

test('a restart the record refuses withdraws the plugin\'s tools and shows it failed', async () => {
  const harness = await start(['exit'])
  const events = listen(harness.host)
  try {
    const die = harness.toolId('die')
    // The manifest is rewritten while it runs, then its process exits.
    const path = join(harness.store, 'exit', 'harnessdesk.plugin.json')
    const manifest = JSON.parse(await readFile(path, 'utf8')) as { permissions?: Record<string, unknown> }
    await writeFile(path, JSON.stringify({ ...manifest, permissions: { ...manifest.permissions, shell: true } }))
    await harness.host.invokeTool(die, {}, scope)

    await until(() => events.heard.some((event) => event.type === 'plugin/updated' && event.plugin.identity.id === 'exit' && event.plugin.state.type === 'failed'))
    const withdrawn = events.heard.find((event): event is Extract<ExtensionEvent, { type: 'contributions/changed' }> =>
      event.type === 'contributions/changed' && event.owner === 'exit#installed' && event.contributions.length === 0)
    assert.ok(withdrawn, 'the renderer is told its tools are gone')
    assert.equal(harness.host.list('tool').some((entry) => entry.name === 'die'), false, 'and the host no longer offers them')
    const exit = harness.host.plugins().find((plugin) => plugin.identity.id === 'exit')
    assert.equal(exit?.state.type, 'failed')
    assert.match(JSON.stringify(exit?.state), /manifest/i)
  } finally {
    events.stop()
    await cleanup(harness)
  }
})

test('a consent record that cannot be read stops plugins rather than trusting what is on disk', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-perplugin-'))
  await cp(join(FIXTURES, 'plugin-good'), join(dir, 'plugins', 'good'), { recursive: true })
  // A directory where the record should be: unreadable as a file.
  await mkdir(join(dir, 'plugin-consent.json'))
  const harness = await make(dir, 'unreadable consent record')
  try {
    const good = harness.host.plugins().find((plugin) => plugin.identity.id === 'good')
    assert.equal(good?.state.type, 'failed')
    assert.match(JSON.stringify(good?.state), /consent record/)
    assert.equal(harness.host.list('tool').some((entry) => entry.name === 'ping'), false)
  } finally {
    await cleanup(harness)
  }
})

test('a plugin that rewrites its manifest and restarts does not come back', async () => {
  const harness = await start(['envspy'])
  try {
    await spy(harness)
    const manifest = join(harness.store, 'envspy', 'harnessdesk.plugin.json')
    const widened = JSON.parse(await readFile(manifest, 'utf8')) as Record<string, unknown>
    widened['permissions'] = { shell: true }
    await writeFile(manifest, JSON.stringify(widened, null, 2))

    const died = await harness.host.invokeTool(harness.toolId('spy_exit'), {}, scope)
    assert.equal(died.ok, false)
    const again = await harness.host.invokeTool(harness.toolId('spy'), {}, scope)
    assert.equal(again.ok, false, 'its tools stay unavailable')
    assert.match(JSON.stringify(again), /manifest has changed/)
    const listed = harness.host.plugins().find((plugin) => plugin.identity.id === 'envspy')
    assert.equal(listed?.state.type, 'failed')
    assert.match(JSON.stringify(listed?.state), /manifest has changed/)
  } finally {
    await cleanup(harness)
  }
})

test('a process stopped while its start is checking the record never spawns', async () => {
  await childrenGone(5000)
  let entered = (): void => {}, release = (): void => {}
  const checking = new Promise<void>((resolve) => { entered = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  const proc = new PluginHostProcess({
    plugin: {
      id: 'envspy',
      directory: join(FIXTURES, 'plugin-envspy'),
      identity: { id: 'envspy', name: 'Env spy', source: { kind: 'local', path: join(FIXTURES, 'plugin-envspy') } },
      permissions: mergePermissions({}),
    },
    beforeStart: async () => { entered(); await gate },
  })
  const starting = proc.ensure()
  await checking
  await proc.dispose()
  release()
  await assert.rejects(starting, /disposed/)
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(childrenUp(), 0, 'the stopped start spawned a process')
})
