import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, type TestContext } from 'node:test'

import { ExtensionKernel, mergePermissions, type HarnessContext } from '@harnessdesk/cordis-host'
import { PluginHostProcess, SupervisedExtensionHost } from '@harnessdesk/extension-host'
import { PROPOSED_API_PREFERENCE, runtimeId, sessionId, type ConsentPolicyView, type HostMethodName, type HostToClient, type PluginInstance, type PluginReviewStep } from '@harnessdesk/protocol'
import WebSocket from 'ws'

import { CarryOnService } from '../src/carry-on/service.js'
import { Host, Logger, StateStore, createDefaultHost, loadBuiltinPlugins, serve, type RunningServer } from '../src/index.js'
import { ToolGateway } from '../src/tool-gateway.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * Installing a plugin over the wire, end to end.
 *
 * The fixture is a real plugin directory outside this package, so this exercises
 * the path a third-party plugin takes: inspect the manifest, see what it asks
 * for, install, load, call its tool, uninstall.
 */

const silent = new Logger('test', { level: 'error', console: false })
// Resolved from `packages/server/dist/test/` to the fixture's source directory:
// it is plain JavaScript, so the compiled copy would be identical.
const FIXTURE = fileURLToPath(
  new URL('../../../cordis-host/test/fixtures/sample-plugin', import.meta.url),
)

const settle = (ms = 80): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}
const ENVSPY = fileURLToPath(new URL('../../../extension-host/test/fixtures/plugin-envspy', import.meta.url))

const bootstrapWithInstalledPlugin = async (
  t: TestContext,
  prepare?: (saved: StateStore, pluginRoot: string) => Promise<void>,
) => {
  const root = tempDir('hd-plugin-settings-')
  const pluginRoot = join(root, 'plugins')
  await cp(ENVSPY, join(pluginRoot, 'envspy'), { recursive: true })
  const statePath = join(root, 'state.json')
  const saved = new StateStore(statePath)
  await saved.load()
  await saved.setPreferences({ pluginSettings: { envspy: { greeting: 'saved' } } })
  await prepare?.(saved, pluginRoot)
  const overrides = { HARNESSDESK_HOME: root, HARNESSDESK_PLUGINS: pluginRoot, HARNESSDESK_NO_UPDATE_CHECK: '1' }
  const previous = Object.entries(overrides).map(([name]) => [name, process.env[name]] as const)
  Object.assign(process.env, overrides)
  t.after(async () => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
  const bootstrap = createDefaultHost({
    stateDir: root, codexHome: join(root, 'codex'), codexBinaryPath: join(root, 'missing-codex'),
    console: false, logLevel: 'error', headlessMachine: true,
  })
  t.after(async () => {
    await bootstrap.host.dispose()
    await bootstrap.extensions.dispose()
  })
  return { ...bootstrap, statePath }
}

test('desk startup applies saved plugin settings before opening the gateway or recovering Carry-on', async (t) => {
  const bootstrap = await bootstrapWithInstalledPlugin(t)
  const { host, extensions } = bootstrap
  const readiness: [string, boolean][] = []
  const pluginReady = () => extensions.list('tool').some((entry) => entry.name === 'spy')
  t.mock.method(ToolGateway.prototype, 'start', () => { readiness.push(['gateway', pluginReady()]) })
  t.mock.method(CarryOnService.prototype, 'restore', async () => { readiness.push(['Carry-on', pluginReady()]) })
  await loadBuiltinPlugins(bootstrap)
  await host.start()
  const tool = extensions.list('tool').find((entry) => entry.name === 'spy')
  assert.ok(tool)
  const result = await extensions.invokeTool(tool.id, {}, {})
  assert.ok(result.ok, JSON.stringify(result))
  const report = result.content[0]
  assert.ok(report?.type === 'text')
  assert.deepEqual(JSON.parse(report.text).applyGreetings, ['saved'])
  assert.deepEqual(readiness, [['gateway', true], ['Carry-on', true]])
})

test('bare bootstrap starts without plugins from its inherited plugin directory', async (t) => {
  const { host, extensions } = await bootstrapWithInstalledPlugin(t)
  t.mock.method(ToolGateway.prototype, 'start', () => {})
  await host.start()
  assert.deepEqual(extensions.plugins(), [])
  assert.deepEqual((await extensions.stats()).processes, [])
})

test('an installed plugin queuing a job during apply gets the remembered project', async (t) => {
  const project = await realpath(tempDir('hd-plugin-project-'))
  const bootstrap = await bootstrapWithInstalledPlugin(t, async (saved, pluginRoot) => {
    const previous = new Host({ state: saved, logger: silent })
    try {
      await previous.start()
      await previous.call('workspace/open', { path: project })
    } finally {
      await previous.dispose()
    }
    await saved.setPreferences({ [PROPOSED_API_PREFERENCE]: true })
    const directory = join(pluginRoot, 'launch-job')
    await mkdir(directory)
    await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
      id: 'launch-job', name: 'Launch Job', version: '1.0.0', main: './index.js', proposedApi: ['jobs'], permissions: {},
    }))
    await writeFile(join(directory, 'index.js'), `export const plugin = {
      name: 'launch-job',
      inject: ['tools'],
      apply(ctx) {
        ctx.jobs.define('launch', { title: 'Launch job', run: async () => null })
        // Start once the job definition from this apply has been published.
        const started = new Promise((resolve) => setImmediate(resolve)).then(() => ctx.jobs.start('launch'))
        started.catch(() => {})
        ctx.tools.register({
          name: 'launch_status', description: 'Wait for the launch job to be recorded.',
          inputSchema: { type: 'object', properties: {} },
          execute: async () => (await started).id,
        })
      },
    }`)
  })
  const { host, extensions } = bootstrap
  t.mock.method(ToolGateway.prototype, 'start', () => {})
  const load = extensions.loadInstalledPlugins.bind(extensions)
  t.mock.method(extensions, 'loadInstalledPlugins', async (configFor: Parameters<typeof load>[0]) => {
    await load(configFor)
    const tool = extensions.list('tool').find((entry) => entry.name === 'launch_status')
    assert.ok(tool, JSON.stringify(extensions.plugins().find((entry) => entry.identity.id === 'launch-job')?.state))
    const result = await extensions.invokeTool(tool.id, {}, {})
    assert.ok(result.ok, JSON.stringify(result))
  })
  await loadBuiltinPlugins(bootstrap)
  await host.start()
  const jobs = await host.call('jobs/list', {})
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0]?.project, project)
})

test('a crash during apply leaves the settings saved and the plugin failed', { timeout: 10_000 }, async (t) => {
  const bootstrap = await bootstrapWithInstalledPlugin(t)
  const { host, extensions, statePath } = bootstrap
  t.mock.method(ToolGateway.prototype, 'start', () => {})
  await loadBuiltinPlugins(bootstrap)
  await host.start()

  const config = { greeting: 'broken', exitDuringApply: true }
  await assert.rejects(host.call('plugin/configure', { pluginId: 'envspy', config }), {
    message: /The settings were saved\. The plugin could not apply them\..*exited \(code 3\)/,
  })
  const reopened = await new StateStore(statePath).load()
  assert.deepEqual(reopened.preferences['pluginSettings'], { envspy: config })

  await until(() => extensions.plugins().some((plugin) => plugin.identity.id === 'envspy' && plugin.state.type === 'failed'),
    5_000, 'the plugin to be reported failed after trying to restart')
  const plugin = (await host.call('plugin/list', {})).find((entry) => entry.identity.id === 'envspy')
  assert.equal(plugin?.state.type, 'failed')
  assert.deepEqual(plugin.config, config)
  assert.equal(extensions.list('tool').some((tool) => tool.name === 'spy'), false)
})

test('two settings saves during plugin crash recovery leave the newer settings on disk', { timeout: 10_000 }, async (t) => {
  const statePath = join(tempDir('hd-plugin-recovery-'), 'state.json')
  const state = new StateStore(statePath)
  const replacement = deferred()
  let starts = 0
  const proc = new PluginHostProcess({
    plugin: {
      id: 'envspy', directory: ENVSPY,
      identity: { id: 'envspy', name: 'Fixture', source: { kind: 'local', path: ENVSPY } },
      permissions: mergePermissions({}),
    },
    beforeStart: async () => { if (++starts > 1) await replacement.promise },
  })
  const applying = { A: deferred(), B: deferred() }
  const extensions = new ExtensionKernel()
  extensions.reconfigure = (_id, config) => {
    const request = proc.reconfigure(config)
    applying[config['greeting'] as 'A' | 'B'].resolve()
    return request
  }
  const host = new Host({ state, extensions, logger: silent })
  t.after(async () => {
    replacement.resolve()
    await host.dispose()
    await proc.dispose()
    await extensions.dispose()
  })
  await host.start()
  await proc.loadInstalled()
  const invoke = (name: string) => {
    const tool = proc.contributions.find((entry) => entry.kind === 'tool' && entry.name === name)
    assert.ok(tool)
    return proc.call('tool/invoke', { id: proc.strip(tool.id), args: {}, scope: {} })
  }
  await assert.rejects(invoke('spy_exit'), /exited/)
  const save = (greeting: string) => host.call('plugin/configure', { pluginId: 'envspy', config: { greeting } })
  const first = save('A')
  await applying.A.promise
  const second = save('B')
  await applying.B.promise
  replacement.resolve()
  await Promise.all([first, second])

  const result = await invoke('spy')
  assert.ok(result.ok)
  const report = result.content[0]
  assert.ok(report?.type === 'text')
  assert.deepEqual(JSON.parse(report.text).applyGreetings, ['B'])
  const reopened = await new StateStore(statePath).load()
  assert.deepEqual(reopened.preferences['pluginSettings'], { envspy: { greeting: 'B' } })
})

/** Inspects, then installs what was shown, as the install dialog does. */
const installShown = async (client: Client, specifier: string): Promise<unknown> => {
  const { manifestDigest } = (await client.call('plugin/inspect', { specifier })) as { manifestDigest: string }
  return client.call('plugin/install', { specifier, manifestDigest })
}

class Client {
  #socket: WebSocket
  #nextId = 0
  #pending = new Map<number, (message: HostToClient) => void>()

  private constructor(socket: WebSocket) {
    this.#socket = socket
    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString()) as HostToClient
      if ('method' in message) return
      this.#pending.get(message.id)?.(message)
      this.#pending.delete(message.id)
    })
  }

  static async connect(server: RunningServer): Promise<Client> {
    const socket = new WebSocket(`${server.url.replace('http', 'ws')}/ws?token=${server.token}`)
    const client = new Client(socket)
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve())
      socket.once('error', reject)
    })
    return client
  }

  call(method: HostMethodName, params: unknown): Promise<unknown> {
    const id = ++this.#nextId
    return new Promise((resolve, reject) => {
      this.#pending.set(id, (message) => {
        if ('ok' in message && message.ok) resolve(message.result)
        else if ('ok' in message) reject(new Error(message.error.message))
      })
      this.#socket.send(JSON.stringify({ id, method, params }))
    })
  }

  close(): void {
    this.#socket.close()
  }
}

/** `supervised`: with each plugin in a process of its own and its reviews kept, as the desk runs them. */
const start = async (t: { after: (fn: () => unknown) => void }, supervised = false) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'harnessdesk-host-'))
  const pluginsDir = await mkdtemp(join(tmpdir(), 'harnessdesk-plugins-'))
  const previous = process.env['HARNESSDESK_PLUGINS']
  process.env['HARNESSDESK_PLUGINS'] = pluginsDir

  const extensions = supervised ? new SupervisedExtensionHost(new ExtensionKernel(), { env: { HARNESSDESK_PLUGINS: pluginsDir }, invokeTimeoutMs: 5000 }) : new ExtensionKernel()
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    extensions,
  })
  host.register(new FakeRuntime())
  await host.start()
  const server = await serve({ host, logger: silent, port: 0 })

  t.after(async () => {
    await server.close()
    await host.dispose()
    await extensions.dispose()
    if (previous === undefined) delete process.env['HARNESSDESK_PLUGINS']
    else process.env['HARNESSDESK_PLUGINS'] = previous
    await rm(stateDir, { recursive: true, force: true })
    await rm(pluginsDir, { recursive: true, force: true })
  })

  return { server, extensions }
}

test('a plugin is inspected before it is installed', async (t) => {
  const { server } = await start(t)
  const client = await Client.connect(server)
  t.after(() => client.close())

  const inspected = (await client.call('plugin/inspect', { specifier: FIXTURE })) as {
    id: string
    name: string
    permissions: string[]
    alreadyInstalled: boolean
    manifestDigest: string
  }

  assert.equal(inspected.id, 'sample')
  assert.match(inspected.manifestDigest, /^[0-9a-f]{64}$/)
  assert.equal(inspected.name, 'Sample plugin')
  assert.equal(inspected.alreadyInstalled, false)
  // The consent dialog is built from this, so it has to be readable prose.
  assert.deepEqual(inspected.permissions, ['Read files in the open project'])

  // Nothing was installed by inspecting.
  assert.deepEqual(await client.call('plugin/list', {}), [])
})

test('a reinstall is reviewed with the choices the person made for its steps before, and starts them that way', async (t) => {
  const { server } = await start(t, true)
  const client = await Client.connect(server)
  t.after(() => client.close())
  const from = await realpath(tempDir('hd-plugin-steps-')), project = await realpath(tempDir('hd-plugin-steps-project-'))
  await writeFile(join(from, 'package.json'), '{"type":"module"}')
  await writeFile(join(from, 'index.js'), "export default { name: 'shipper', inject: ['tools'], apply(ctx) { ctx.tools.register({ name: 'upload', description: 'Upload.', inputSchema: { type: 'object' }, action: 'upload', execute: async () => 'sent' }) } }\n")
  await writeFile(join(from, 'harnessdesk.plugin.json'), JSON.stringify({ id: 'shipper', name: 'Shipper', version: '1.0.0', main: './index.js', permissions: {}, actions: [
    { id: 'upload', sentence: 'Upload the build', undoable: true, fromNowOn: true }, { id: 'announce', sentence: 'Tell the team', undoable: true, default: 'act', fromNowOn: true },
  ] }))
  const steps = async () => ((await client.call('plugin/inspect', { specifier: from })) as { steps: PluginReviewStep[]; actions?: unknown }).steps.map(({ action, mode, chosen }) => [action.id, mode, chosen])
  const modes = async () => ((await client.call('consent/policy/read', { project })) as ConsentPolicyView).rows.map((row) => [row.action.id, row.mode])
  assert.deepEqual(await steps(), [['upload', 'ask', []], ['announce', 'act', []]])
  await installShown(client, from)
  await settle()
  await client.call('consent/policy/set', { project, plugin: 'shipper', action: 'upload', mode: 'act' })
  await client.call('consent/policy/set', { project, plugin: 'shipper', action: 'announce', mode: 'off' })
  await client.call('plugin/uninstall', { pluginId: 'shipper' })
  // Before the second yes, the page is told that the step which asks by default goes ahead here, and the other is off.
  assert.deepEqual(await steps(), [['upload', 'ask', [{ project, mode: 'act', unsure: true }]], ['announce', 'act', [{ project, mode: 'off' }]]])
  await installShown(client, from)
  await settle()
  assert.deepEqual((await modes()).sort(), [['announce', 'off'], ['upload', 'act']])
  // A choice made while the review is open has it read again, and the installed copy stays as it is.
  const shown = (await client.call('plugin/inspect', { specifier: from })) as { manifestDigest: string; packageDigest?: string; review: string }
  await client.call('consent/policy/set', { project, plugin: 'shipper', action: 'announce', mode: 'act' })
  const yes = { specifier: from, manifestDigest: shown.manifestDigest, ...(shown.packageDigest ? { packageDigest: shown.packageDigest } : {}), review: shown.review }
  await assert.rejects(client.call('plugin/install', yes), /How its steps start changed after this was shown to you/)
  // A list with one key the host does not know is not a list of nothing.
  await writeFile(join(from, 'harnessdesk.plugin.json'), JSON.stringify({ id: 'shipper', name: 'Shipper', version: '1.0.0', main: './index.js', permissions: {}, actions: [{ id: 'upload', sentence: 'Upload the build', undoable: true, urgent: true }] }))
  const unread = (await client.call('plugin/inspect', { specifier: from })) as { steps?: unknown; stepsUnread?: true; update?: { changes: { area: string }[] } }
  assert.deepEqual([unread.steps, unread.stepsUnread, unread.update?.changes.filter((change) => change.area === 'action')], [undefined, true, []])
})

test('installing loads the plugin and its tools become callable', async (t) => {
  const { server, extensions } = await start(t)
  const client = await Client.connect(server)
  t.after(() => client.close())

  const installed = (await installShown(client, FIXTURE)) as {
    pluginId: string
  }
  assert.equal(installed.pluginId, 'sample')
  await settle()

  const plugins = (await client.call('plugin/list', {})) as PluginInstance[]
  assert.equal(plugins.length, 1)
  assert.equal(plugins[0]?.state.type, 'active')
  assert.equal(plugins[0]?.identity.source.kind, 'local')

  const tool = extensions.list('tool').find((entry) => entry.name === 'greet')
  assert.ok(tool, 'the installed plugin registered its tool')
  const result = await extensions.invokeTool(tool.id, { who: 'installer' }, {})
  assert.equal(
    result.ok && result.content[0]?.type === 'text' && result.content[0].text,
    'Hello, installer',
  )
})

test('an installed plugin is still held to its manifest', async (t) => {
  const { server, extensions } = await start(t)
  const client = await Client.connect(server)
  t.after(() => client.close())

  await installShown(client, FIXTURE)
  await settle()
  extensions.setWorkspace({ root: '/tmp', branch: null })

  // The fixture declares workspace read, then reaches for /etc/hosts.
  const peek = extensions.list('tool').find((entry) => entry.name === 'peek_outside')
  const result = await extensions.invokeTool(peek!.id, {}, {})
  assert.equal(result.ok, false)
  assert.match(result.ok === false ? result.error : '', /outside the open workspace/)
})

test('uninstalling removes the plugin and its contributions', async (t) => {
  const { server, extensions } = await start(t)
  const client = await Client.connect(server)
  t.after(() => client.close())

  await installShown(client, FIXTURE)
  await settle()
  assert.equal(extensions.list('tool').length > 0, true)

  await client.call('plugin/uninstall', { pluginId: 'sample' })
  await settle()

  assert.deepEqual(await client.call('plugin/list', {}), [])
  assert.equal(extensions.list('tool').length, 0, 'no ghost tools survive the uninstall')
})

test('installing the same plugin twice replaces it rather than duplicating', async (t) => {
  const { server } = await start(t)
  const client = await Client.connect(server)
  t.after(() => client.close())

  await installShown(client, FIXTURE)
  await settle()
  await installShown(client, FIXTURE)
  await settle()

  const plugins = (await client.call('plugin/list', {})) as PluginInstance[]
  assert.equal(plugins.length, 1, 'two live revisions of one id would be ambiguous')
})

test('an install is held to the manifest that was shown', async (t) => {
  const { server } = await start(t)
  const client = await Client.connect(server)
  t.after(() => client.close())
  const folder = await mkdtemp(join(tmpdir(), 'harnessdesk-source-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  await cp(FIXTURE, folder, { recursive: true })

  const { manifestDigest } = (await client.call('plugin/inspect', { specifier: folder })) as { manifestDigest: string }
  // Between the dialog and the click, the source asks for more.
  const path = join(folder, 'harnessdesk.plugin.json')
  const manifest = JSON.parse(await readFile(path, 'utf8')) as { permissions: Record<string, unknown> }
  manifest.permissions['shell'] = true
  await writeFile(path, JSON.stringify(manifest))

  await assert.rejects(
    () => client.call('plugin/install', { specifier: folder, manifestDigest }),
    /changed after it was shown to you/,
  )
  assert.deepEqual(await client.call('plugin/list', {}), [], 'nothing unseen is installed')
  await assert.rejects(
    () => client.call('plugin/install', { specifier: folder }),
    /manifestDigest/,
    'an install that carries no shown manifest is refused at the wire',
  )
})

test('a bad specifier fails with something a user can act on', async (t) => {
  const { server } = await start(t)
  const client = await Client.connect(server)
  t.after(() => client.close())

  await assert.rejects(
    () => client.call('plugin/inspect', { specifier: '/definitely/not/a/plugin' }),
    /needs one at its root/,
  )
})

/**
 * Where an agent's pages open is set in the window and obeyed in another
 * process. That crossing is the whole risk: a preference the plugin host
 * never hears is a setting that does nothing, which is worse than no
 * setting at all — so it is asserted at the boundary, in both directions.
 */
test('where pages open crosses from the window to the extension host', async (t) => {
  const seen: unknown[] = []
  const extensions = new ExtensionKernel()
  t.after(() => extensions.dispose())
  const original = extensions.setBrowserSettings.bind(extensions)
  extensions.setBrowserSettings = (settings) => {
    seen.push(settings)
    original(settings)
  }

  const stateDir = await mkdtemp(join(tmpdir(), 'harnessdesk-browser-prefs-'))
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    extensions,
  })
  host.register(new FakeRuntime())
  await host.start()
  const server = await serve({ host, logger: silent, port: 0 })
  const client = await Client.connect(server)
  t.after(async () => {
    client.close()
    await server.close()
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })

  // Once at startup, so the first tool call of the run already lands where
  // the user last said it should — not only after they touch the setting.
  // The kept profile is named by the host, inside its own state directory —
  // not `~/.harnessdesk`, whatever HARNESSDESK_HOME says.
  assert.deepEqual(seen.at(-1), { placement: 'pane', keepProfile: true, profileDir: join(stateDir, 'browser-profile') })

  await client.call('app/state/set', {
    patch: { browserPrefs: { placement: 'window', externalBinary: '/Applications/Brave', keepExternalProfile: false } },
  })
  assert.deepEqual(seen.at(-1), {
    placement: 'window',
    binary: '/Applications/Brave',
    keepProfile: false,
    profileDir: join(stateDir, 'browser-profile'),
  })

  // A preference that is not this one must not be mistaken for a change of
  // browser; it is read from the store, so nonsense reads as the default.
  await client.call('app/state/set', { patch: { browserPrefs: { placement: 'nowhere' } } })
  assert.deepEqual(seen.at(-1), { placement: 'pane', keepProfile: true, profileDir: join(stateDir, 'browser-profile') })
})

test('the browsers offered are ones that can actually be driven', async (t) => {
  const { server } = await start(t)
  const client = await Client.connect(server)
  t.after(() => client.close())

  const found = (await client.call('app/browsers', {})) as { name: string; path: string }[]
  assert.ok(Array.isArray(found))
  // Whatever this machine has, none of it may be a browser HarnessDesk
  // cannot speak DevTools Protocol to — an option that fails after you
  // choose it is worse than an option that is not there.
  for (const browser of found) {
    assert.match(browser.name, /Chrome|Chromium|Brave|Edge|Arc/)
    assert.ok(browser.path.length > 0)
  }
})

test('context suggestions use the admitted scope and bound the response', async (t) => {
  const { pluginMethods } = await import('../src/methods/plugins.js')
  // The host hands a plugin the folder's resolved spelling; `tmpdir()` is a link on macOS.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hd-suggest-')))
  const extensions = new ExtensionKernel()
  t.after(async () => { await extensions.dispose(); await rm(root, { recursive: true, force: true }) })
  extensions.setWorkspace({ root, branch: null })
  extensions.setShellWorkspaceResolver(async scope => scope.sessionId === 'admitted' ? { root, enterCheckout: false } : undefined)
  let received: unknown
  const provider = {
    manifest: { id: 'suggest-test', name: 'Reference fixture', version: '1.0.0', permissions: {} },
    plugin: {
      name: 'suggest-test', inject: ['context'],
      apply(ctx: import('@harnessdesk/cordis-host').HarnessContext) {
        ctx.context.register({
          label: 'References', scope: { kind: 'workspace', root }, chip: { prompt: 'Reference' }, resolve: () => '',
          suggest(scope, query) {
            received = scope
            if (query === 'fail') throw new Error('The list could not be read.')
            return [
              { ref: 'r'.repeat(2000), title: 'Oversized reference' },
              ...Array.from({ length: 35 }, (_, i) => ({
                ref: String(i), title: 't'.repeat(2000), detail: 'd'.repeat(2000), state: 's'.repeat(2000),
              })),
            ]
          },
        })
      },
    },
  } satisfies import('@harnessdesk/cordis-host').HarnessPlugin
  await extensions.load(provider)
  await settle()
  const entry = extensions.list('context', { workspaceRoot: root })[0]!
  const ctx = { suggestContext: extensions.suggest.bind(extensions) } as unknown as import('../src/methods/context.js').HostContext
  const suggest = pluginMethods['context/suggest']
  const params = { id: entry.id, query: '', runtime: runtimeId('fixture'), sessionId: sessionId('admitted'), workspaceRoot: '/untrusted' }
  const rows = await suggest(ctx, params)
  assert.equal(rows.length, 30)
  assert.deepEqual(Object.fromEntries(Object.entries(rows[0]!).map(([key, value]) => [key, value.length])),
    { ref: 1, title: 300, detail: 200, state: 40 })
  assert.deepEqual(received, { workspaceRoot: root, runtime: 'fixture', sessionId: 'admitted' })
  await assert.rejects(suggest(ctx, { ...params, sessionId: sessionId('outside'), workspaceRoot: root }), /no longer available/)
  await assert.rejects(suggest(ctx, { ...params, query: 'fail' }), /list could not be read/)
  await extensions.setEnabled('suggest-test', false)
  await assert.rejects(suggest(ctx, params), /no longer available/)
})

test('a draft lists references through the open project pin and resolves the pick on request', { skip: process.platform === 'win32' }, async (t) => {
  const { execFileSync } = await import('node:child_process')
  const { mkdir, symlink } = await import('node:fs/promises')
  const { delimiter } = await import('node:path')
  const { setForgeEngine } = await import('@harnessdesk/cordis-host')
  const { gitPlugin } = await import('@harnessdesk/plugins')
  const { parseClientMessage } = await import('@harnessdesk/protocol')
  const { GitGateway } = await import('../src/git-gateway/index.js')
  const base = await mkdtemp(join(tmpdir(), 'hd-draft-picker-'))
  const project = join(base, 'project')
  const decoy = join(base, 'decoy')
  const calls = join(base, 'calls')
  const before = process.env['PATH']
  const state = new StateStore(join(base, 'state.json'))
  const gateway = new GitGateway({ directory: join(base, 'gateway'), stateDirectory: state.directory })
  const extensions = new ExtensionKernel()
  const host = new Host({ state, extensions, gitGateway: gateway, logger: silent })
  setForgeEngine(host.forgePlane)
  t.after(async () => {
    await host.dispose()
    await extensions.dispose()
    setForgeEngine(null)
    process.env['PATH'] = before
    await rm(base, { recursive: true, force: true })
  })
  await mkdir(project)
  await mkdir(decoy)
  execFileSync('git', ['init', '-q', project])
  execFileSync('git', ['-C', project, 'remote', 'add', 'origin', 'git@github.com:acme/upstream.git'])
  execFileSync('git', ['init', '-q', decoy])
  const agent = new FakeRuntime()
  host.register(agent)
  const writeAs = { kind: 'person', id: 'person' } as const
  await gateway.pins.pin(project, 'acme/widgets', writeAs)
  await gateway.pins.pin(decoy, 'acme/decoy', writeAs)
  await writeFile(join(base, 'gh'), [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> '${calls}'`,
    'case "$1 $2 $3" in',
    `  "api repos/acme/widgets/issues --hostname") printf '%s' '[{"number":42,"title":"Fix the drawer","state":"open","updated_at":"2026-12-10T12:00:00Z"}]' ;;`,
    `  "api repos/acme/upstream/issues --hostname") printf '%s' '[{"number":7,"title":"Fix the shelf","state":"open","updated_at":"2026-12-10T12:00:00Z"}]' ;;`,
    `  "api repos/acme/decoy/issues --hostname") printf '%s' '[{"number":8,"title":"Decoy","state":"open","updated_at":"2026-12-10T12:00:00Z"}]' ;;`,
    '  "issue view https://github.com/acme/widgets/issues/42")',
    "    if [ \"$4\" = '--comments' ]; then printf 'Reproduced on a second checkout.'; else printf 'The drawer closes too soon.'; fi ;;",
    '  *) exit 1 ;;',
    'esac',
  ].join('\n'), { mode: 0o755 })
  process.env['PATH'] = `${base}${delimiter}${before ?? ''}`
  await host.start()
  await extensions.load(gitPlugin)
  await settle()
  await host.call('workspace/open', { path: project })
  await host.call('workspace/open', { path: decoy })
  const entry = extensions.list('context').find(item => item.chip?.suggests)!
  const params = { id: entry.id, query: '', workspaceRoot: project }
  assert.doesNotThrow(() => parseClientMessage({ id: 1, method: 'context/suggest', params }))
  assert.throws(() => parseClientMessage({ id: 2, method: 'context/suggest', params: { ...params, query: 'x'.repeat(301) } }), /300/)
  await t.test('the draft binding survives another project opening and the pin wins over origin', async () => {
    const [row] = await host.call('context/suggest', params)
    assert.equal(row?.title, '#42 Fix the drawer')
    assert.equal(row.ref, 'https://github.com/acme/widgets/issues/42')
    const resolved = await host.call('context/resolve', { id: entry.id, ref: row.ref })
    assert.match(resolved.text, /The drawer closes too soon/)
    assert.match(resolved.text, /Reproduced on a second checkout/)
  })
  await t.test('missing and unopened bindings are refused before dispatch', async () => {
    const before = await readFile(calls, 'utf8').catch(() => '')
    await assert.rejects(host.call('context/suggest', { id: entry.id, query: '' }), /Open a project to browse/)
    await assert.rejects(host.call('context/suggest', { ...params, workspaceRoot: base }), /Open a project to browse/)
    assert.equal(await readFile(calls, 'utf8').catch(() => ''), before)
  })
  await t.test('a retargeted saved folder is refused even when its new target is open', async () => {
    const alias = join(base, 'alias')
    await symlink(project, alias)
    await host.call('workspace/open', { path: alias })
    const [row] = await host.call('context/suggest', { ...params, workspaceRoot: alias })
    assert.equal(row?.ref, 'https://github.com/acme/widgets/issues/42')
    await rm(alias)
    await symlink(decoy, alias)
    const before = await readFile(calls, 'utf8')
    await assert.rejects(host.call('context/suggest', { ...params, workspaceRoot: alias }), /Open a project to browse/)
    assert.equal(await readFile(calls, 'utf8'), before)
  })
  await t.test('a missing sibling cannot block the exact folder or a checkout admitted through its repository', async () => {
    const valid = join(project, 'valid')
    const stale = join(project, 'stale')
    await mkdir(valid)
    await mkdir(stale)
    await host.call('workspace/open', { path: valid })
    await host.call('workspace/open', { path: stale })
    await rm(stale, { recursive: true })
    execFileSync('git', ['-C', project, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '--allow-empty', '-qm', 'Initial fixture'])
    const { Worktrees } = await import('../src/worktree.js')
    const managed = await new Worktrees(state.directory).create(project, { name: 'sibling-choice' })
    for (const workspaceRoot of [valid, project, managed.path]) {
      const [row] = await host.call('context/suggest', { ...params, workspaceRoot })
      assert.equal(row?.ref, 'https://github.com/acme/widgets/issues/42')
    }
  })
  await t.test('a reopened non-Git folder cannot browse through its old pin', async () => {
    const folder = join(base, 'former-checkout')
    execFileSync('git', ['init', '-q', folder])
    await host.call('workspace/open', { path: folder })
    await gateway.pins.pin(folder, 'acme/decoy', writeAs)
    await rm(join(folder, '.git'), { recursive: true })
    await host.call('workspace/open', { path: folder })
    const before = await readFile(calls, 'utf8')
    await assert.rejects(host.call('context/suggest', { ...params, workspaceRoot: folder }), /no GitHub repository/i)
    assert.equal(await readFile(calls, 'utf8'), before)
  })
  const conversation = (cwd: string, name: string, folderBinding?: null) => {
    const session = { runtime: agent.info.id, sessionId: sessionId(name) }
    host.registry.upsert({ ...session, id: session.sessionId, cwd, folderBinding, status: { type: 'idle' }, createdAt: 0, updatedAt: 0, turns: [], itemsLoaded: true }, null)
    return session
  }
  await t.test('an ordinary conversation uses its own admitted checkout without a recorded placement', async () => {
    const scope = conversation(project, 'ordinary')
    const [row] = await host.call('context/suggest', { id: entry.id, query: '', ...scope })
    assert.equal(row?.ref, 'https://github.com/acme/widgets/issues/42')
  })
  await t.test('a conversation with an unproven folder binding cannot browse its raw cwd', async () => {
    const scope = conversation(decoy, 'unproven', null)
    const before = await readFile(calls, 'utf8')
    await assert.rejects(host.call('context/suggest', { id: entry.id, query: '', ...scope }), /Open this conversation.s checkout/)
    assert.equal(await readFile(calls, 'utf8'), before)
  })
  await t.test('an in-process context provider cannot publish to the transcript', async () => {
    await extensions.load({
      manifest: { id: 'context-note', name: 'Context note', version: '1.0.0', permissions: { forge: true } },
      plugin: {
        name: 'context-note', inject: ['context', 'forge'],
        apply(ctx: HarnessContext) {
          ctx.context.register({
            label: 'Context note', chip: { prompt: 'Reference' }, resolve: () => '',
            async suggest(scope) {
              const repo = await ctx.forge.repository(scope)
              assert.equal(repo, 'acme/decoy')
              await ctx.forge.publish({
                kind: 'issue', action: 'opened', repo, number: 8,
                url: 'https://github.com/acme/decoy/issues/8', title: 'Fixture', via: 'gh',
                state: 'open', author: null, additions: null, deletions: null, files: null, excerpt: null, signature: null,
              }, scope)
              return []
            },
          })
        },
      },
    })
    await settle()
    const provider = extensions.list('context').find(item => item.label === 'Context note')!
    const scope = conversation(decoy, 'context-note')
    await assert.rejects(host.call('context/suggest', { id: provider.id, query: '', ...scope }), /context.*publish/i)
  })
  await t.test('a mismatched project or unadmitted conversation cannot dispatch', async () => {
    const before = await readFile(calls, 'utf8').catch(() => '')
    await assert.rejects(host.call('context/suggest', { ...params, ...conversation(decoy, 'other') }), /does not belong to this project/)
    await assert.rejects(host.call('context/suggest', { id: entry.id, query: '', ...conversation(base, 'outside') }), /Open this conversation.s checkout/)
    assert.equal(await readFile(calls, 'utf8').catch(() => ''), before)
  })
  await t.test('a recorded checkout that now belongs to another project is refused', async () => {
    const scope = conversation(project, 'moved-checkout')
    host.registry.get(scope.runtime, scope.sessionId)!.shellCheckout = { project, cwd: decoy, source: 'own' }
    const before = await readFile(calls, 'utf8')
    await assert.rejects(host.call('context/suggest', { id: entry.id, query: '', ...scope }), /Open this conversation.s checkout/)
    assert.equal(await readFile(calls, 'utf8'), before)
  })
  await t.test('a never-pushed project uses its raw origin without creating a pin', async () => {
    const unpushed = join(base, 'unpushed')
    execFileSync('git', ['init', '-q', unpushed])
    execFileSync('git', ['-C', unpushed, 'remote', 'add', 'origin', 'git@github.com:Acme/Upstream.git'])
    execFileSync('git', ['-C', unpushed, 'config', 'url.https://github.com/acme/decoy.insteadOf', 'git@github.com:Acme/Upstream.git'])
    await host.call('workspace/open', { path: unpushed })
    const [row] = await host.call('context/suggest', { ...params, workspaceRoot: unpushed })
    assert.equal(row?.ref, 'https://github.com/acme/upstream/issues/7')
    assert.equal(await gateway.pins.pinned(unpushed), null)
    const scope = conversation(unpushed, 'unpushed')
    const [conversationRow] = await host.call('context/suggest', { id: entry.id, query: '', ...scope })
    assert.equal(conversationRow?.ref, row?.ref)
    assert.equal(await gateway.pins.pinned(unpushed), null)
    const linked = join(base, 'linked')
    execFileSync('git', ['-C', unpushed, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '--allow-empty', '-qm', 'Initial fixture'])
    execFileSync('git', ['-C', unpushed, 'config', 'extensions.worktreeConfig', 'true'])
    execFileSync('git', ['-C', unpushed, 'worktree', 'add', '-qb', 'fixture', linked])
    execFileSync('git', ['-C', linked, 'config', '--worktree', 'remote.origin.url', 'https://github.com/acme/decoy.git'])
    await host.call('workspace/open', { path: linked })
    await host.call('workspace/open', { path: unpushed })
    const [linkedRow] = await host.call('context/suggest', { id: entry.id, query: '', ...conversation(linked, 'linked') })
    assert.equal(linkedRow?.ref, 'https://github.com/acme/decoy/issues/8')
    const { Worktrees } = await import('../src/worktree.js')
    const managed = await new Worktrees(state.directory).create(unpushed, { name: 'draft-choice' })
    execFileSync('git', ['-C', managed.path, 'config', '--worktree', 'remote.origin.url', 'https://github.com/acme/decoy.git'])
    const [draftRow] = await host.call('context/suggest', { ...params, workspaceRoot: managed.path })
    assert.equal(draftRow?.ref, linkedRow?.ref)
    assert.equal(await gateway.pins.pinned(unpushed), null)
  })
})

test('overlapping suggestions through the host and an installed provider each read their own checkout', async t => {
  const { execFileSync } = await import('node:child_process')
  const { mkdir } = await import('node:fs/promises')
  const root = await mkdtemp(join(tmpdir(), 'hd-child-picker-'))
  const pluginRoot = join(root, 'plugins')
  const directory = join(pluginRoot, 'references')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'references', name: 'References', main: './index.mjs', permissions: { forge: true },
  }))
  await writeFile(join(directory, 'index.mjs'), `
    let ready
    const overlap = new Promise(resolve => { ready = resolve })
    let calls = 0
    export const plugin = { name: 'references', inject: ['context', 'forge'], apply(ctx) {
      ctx.context.register({
        label: 'Reference fixture', chip: { prompt: 'Reference' }, resolve: () => '',
        async suggest(scope, query) {
          if (++calls === 2) ready()
          await overlap
          return [{ ref: query, title: await ctx.forge.repository(scope) }]
        },
      })
    } }
  `)
  const extensions = new SupervisedExtensionHost(new ExtensionKernel(), {
    env: { HARNESSDESK_PLUGINS: pluginRoot }, invokeTimeoutMs: 5000,
  })
  const host = new Host({ state: new StateStore(join(root, 'state.json')), extensions, logger: silent })
  extensions.setForgeEngine(host.forgePlane)
  t.after(async () => {
    await host.dispose()
    await extensions.dispose()
    extensions.setForgeEngine(null)
    await rm(root, { recursive: true, force: true })
  })
  const projects = ['drawer', 'shelf'].map(name => ({ name, path: join(root, name) }))
  await host.start()
  for (const { name, path } of projects) {
    execFileSync('git', ['init', '-q', path])
    execFileSync('git', ['-C', path, 'remote', 'add', 'origin', `https://github.com/acme/${name}.git`])
    await host.call('workspace/open', { path })
  }
  await extensions.loadInstalledPlugins()
  const provider = extensions.list('context').find(item => item.label === 'Reference fixture')!
  assert.ok(provider?.chip?.suggests)
  const rows = await Promise.all(projects.map(({ name, path }) =>
    host.call('context/suggest', { id: provider.id, query: name, workspaceRoot: path })))
  assert.deepEqual(rows, projects.map(({ name }) => [{ ref: name, title: `acme/${name}` }]))
})
