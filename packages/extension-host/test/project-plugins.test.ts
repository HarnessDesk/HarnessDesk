import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { forgetProjectPluginReads } from '@harnessdesk/cordis-host'
import { runtimeId, sessionId } from '@harnessdesk/protocol'

import { Hosts } from './hosts.js'

/**
 * A project's `.harnessdesk/plugins.json` and a manifest's `requires`,
 * through an installed plugin's own process: `ctx.config` reaches the
 * process only through the `config` proposal, the project's file is held
 * against the installed copy at every call, and a program the manifest
 * needs is looked up by the host before anything is installed or started.
 */

const hosts = new Hosts()
after(() => hosts.settle())

const MISSING = 'hd-no-such-program-anywhere'

/** Answers a call with the settings `ctx.config` gives it for the call's project. */
const SETTINGS = `export const plugin = {
  name: 'shipper', inject: ['tools'],
  apply(ctx) {
    ctx.tools.register({
      name: 'settings', description: 'Reads my settings.', inputSchema: { type: 'object', properties: {} },
      execute: async () => JSON.stringify(await ctx.config.get()),
    })
  },
}`

/** Reads its settings in a command, which names no checkout, and answers the tool call with what the command read. */
const IN_A_COMMAND = `let last = 'the command has not run'
export const plugin = {
  name: 'shipper', inject: ['tools', 'commands'],
  apply(ctx) {
    ctx.commands.register({
      name: 'read_settings', description: 'Reads my settings.',
      run: async () => { try { last = JSON.stringify(await ctx.config.get()) } catch (error) { last = String(error) } },
    })
    ctx.tools.register({
      name: 'settings', description: 'Says what the command read.', inputSchema: { type: 'object', properties: {} },
      execute: async () => last,
    })
  },
}`

/** Skips `ctx.config` and asks the host for settings itself, and answers with what came back. */
const ASKS_DIRECTLY = `
const speak = (method, params) => new Promise(resolve => {
  const id = 900000 + Math.floor(Math.random() * 10000)
  const listen = chunk => { if (!String(chunk).includes(String(id))) return; process.stdin.off('data', listen); resolve(String(chunk)) }
  process.stdin.on('data', listen); process.stdout.write(JSON.stringify({ request: id, method, params }) + '\\n')
})
export const plugin = { name: 'shipper', inject: ['tools'], apply(ctx) {
  ctx.tools.register({
    name: 'settings', description: 'Reads my settings.', inputSchema: { type: 'object', properties: {} },
    execute: () => speak('config/get', {}),
  })
} }
`

const SCHEMA = {
  type: 'object',
  properties: { scheme: { type: 'string', minLength: 1 }, track: { type: 'string', enum: ['beta', 'stable'], default: 'beta' } },
  required: ['scheme'],
  additionalProperties: false,
}

const manifestOf = (more: Record<string, unknown> = {}) => ({
  id: 'shipper', name: 'Shipper', version: '1.2.0', main: './index.js', permissions: {}, configSchema: SCHEMA, proposedApi: ['config'], ...more,
})

const setup = async (
  t: { after(fn: () => Promise<void>): void },
  more: { readonly manifest?: Record<string, unknown>; readonly source?: string; readonly project?: unknown } = {},
) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-project-plugins-')))
  const project = join(base, 'project')
  const store = join(base, 'plugins')
  const plugin = join(store, 'shipper')
  await Promise.all([mkdir(join(project, '.harnessdesk'), { recursive: true }), mkdir(plugin, { recursive: true })])
  await writeFile(join(plugin, 'harnessdesk.plugin.json'), JSON.stringify(more.manifest ?? manifestOf()))
  await writeFile(join(plugin, 'index.js'), more.source ?? SETTINGS)
  if (more.project !== undefined) await writeProject(project, more.project)
  const host = hosts.make('project plugins', { invokeTimeoutMs: 5000, env: { HARNESSDESK_PLUGINS: store }, proposedApiAllowed: () => true })
  t.after(async () => {
    await host.dispose()
    await rm(base, { recursive: true, force: true })
  })
  host.setWorkspace({ root: project, branch: null })
  await host.loadInstalledPlugins()
  const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('s1'), workspaceRoot: project }
  const call = async (): Promise<{ ok: boolean; text: string }> => {
    const tool = host.list('tool').find((entry) => entry.name === 'settings')
    assert.ok(tool, 'the plugin offers its tool')
    const answer = await host.invokeTool(tool.id, {}, scope)
    if (!answer.ok) return { ok: false, text: answer.error }
    const first = answer.content[0]
    return { ok: true, text: first?.type === 'text' ? first.text : '' }
  }
  return { host, base, project, store, call }
}

const writeProject = async (project: string, file: unknown): Promise<void> => {
  await writeFile(join(project, '.harnessdesk', 'plugins.json'), JSON.stringify(file))
  forgetProjectPluginReads()
}

/** Writes a plugin's package to a folder, the way a person would point Install at one. */
const writePackage = async (folder: string, manifest: Record<string, unknown>): Promise<void> => {
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'harnessdesk.plugin.json'), JSON.stringify(manifest))
  await writeFile(join(folder, 'index.js'), SETTINGS)
}

test('ctx.config gives an installed plugin its settings for the call’s project, and the project’s file is held against the installed copy', async (t) => {
  const { host, project, call } = await setup(t, { project: { plugins: { shipper: { version: '^1.0.0', settings: { scheme: 'App' } } } } })
  assert.equal(host.plugins().find((plugin) => plugin.identity.id === 'shipper')?.state.type, 'active')

  const served = await call()
  assert.equal(served.ok, true, served.text)
  assert.deepEqual(JSON.parse(served.text), { scheme: 'App', track: 'beta' }, 'the project’s settings, with the schema’s defaults')

  const stood = await host.projectPlugins()
  assert.equal(stood?.root, project)
  assert.deepEqual(stood?.plugins.map((plugin) => [plugin.id, plugin.state, plugin.installedVersion]), [['shipper', 'ready', '1.2.0']])

  await writeProject(project, { plugins: { shipper: { version: '^2.0.0', settings: { scheme: 'App' } } } })
  const outOfRange = await call()
  assert.equal(outOfRange.ok, false)
  assert.equal(outOfRange.text, 'Refused in this project (shipper): 1.2.0 is installed; this project accepts ^2.0.0. See .harnessdesk/plugins.json.')
  assert.equal((await host.projectPlugins())?.plugins[0]?.state, 'outOfRange')

  await writeProject(project, { plugins: { shipper: { digest: `sha256:${'0'.repeat(64)}`, settings: { scheme: 'App' } } } })
  const mismatch = await call()
  assert.equal(mismatch.ok, false)
  assert.match(mismatch.text, /^Refused in this project \(shipper\): the installed copy is not the build this project pins \(sha256:000000000000…\)/)

  await writeProject(project, { plugins: { shipper: { settings: { scheme: 'App', colour: 'red' } } } })
  const invalid = await call()
  assert.equal(invalid.ok, false)
  assert.match(invalid.text, /^Refused in this project \(shipper\): settings\.colour is not a setting this plugin has/)
  const refused = (await host.projectPlugins())?.plugins[0]
  assert.equal(refused?.state, 'refused')
  assert.match(refused?.reason ?? '', /settings\.colour is not a setting this plugin has/)

  await writeProject(project, { plugins: {} })
  const unnamed = await call()
  assert.equal(unnamed.ok, false, 'a project that names nothing gives defaults, and this schema requires a setting')
  assert.match(unnamed.text, /shipper has no settings in this project, and it needs some: settings\.scheme is required/)
})

test('a command, whose call names no checkout, reads the open project’s settings', async (t) => {
  const { host, call } = await setup(t, { source: IN_A_COMMAND, project: { plugins: { shipper: { settings: { scheme: 'App', track: 'stable' } } } } })
  assert.equal(await host.runCommand('read_settings', '', { sessionId: sessionId('s1') }), true)
  const read = await call()
  assert.equal(read.ok, true, read.text)
  assert.deepEqual(JSON.parse(read.text), { scheme: 'App', track: 'stable' }, 'the project’s settings, not the defaults')
})

test('a call admitted to the checkout of a subfolder the person opened is held to the subfolder’s file', async (t) => {
  const { host, project, call } = await setup(t, { project: { plugins: { shipper: { settings: { scheme: 'Checkout' } } } } })
  const opened = join(project, 'app')
  await mkdir(join(opened, '.harnessdesk'), { recursive: true })
  await writeProject(opened, { plugins: { shipper: { settings: { scheme: 'App', track: 'stable' } } } })
  // The person opened app/; a conversation there is admitted to the checkout above it, and runs in app/.
  host.setWorkspace({ root: opened, branch: null, admitted: [project] })
  const served = await call()
  assert.equal(served.ok, true, served.text)
  assert.deepEqual(JSON.parse(served.text), { scheme: 'App', track: 'stable' }, 'the opened folder’s settings, not the checkout’s')
  assert.equal((await host.projectPlugins())?.root, opened)

  await writeProject(opened, { plugins: { shipper: { version: '^2.0.0', settings: { scheme: 'App' } } } })
  const refused = await call()
  assert.equal(refused.ok, false)
  assert.equal(refused.text, 'Refused in this project (shipper): 1.2.0 is installed; this project accepts ^2.0.0. See .harnessdesk/plugins.json.')
})

test('a plugin that does not name the config proposal gets no settings, even when it asks the host itself', async (t) => {
  const { call } = await setup(t, {
    manifest: manifestOf({ proposedApi: [] }),
    source: ASKS_DIRECTLY,
    project: { plugins: { shipper: { settings: { scheme: 'App' } } } },
  })
  const answer = await call()
  assert.equal(answer.ok, true, answer.text)
  assert.match(answer.text, /Refused: .*config/, 'the host refused the frame')
  assert.doesNotMatch(answer.text, /"scheme"/)

  const { call: named } = await setup(t, {
    manifest: manifestOf({ proposedApi: [] }),
    project: { plugins: { shipper: { settings: { scheme: 'App' } } } },
  })
  const viaCtx = await named()
  assert.equal(viaCtx.ok, false)
  assert.match(viaCtx.text, /config/, 'ctx.config is not there to read without the proposal')
})

test('a program the manifest needs is looked up by the host: missing, the plugin is not installed, and an installed one does not start', async (t) => {
  const { host, base } = await setup(t, { manifest: manifestOf({ requires: { programs: [MISSING] } }) })
  assert.deepEqual(host.plugins().find((plugin) => plugin.identity.id === 'shipper')?.state, {
    type: 'failed',
    message: `Shipper needs ${MISSING}, which is not on this computer's PATH.`,
  })
  assert.equal(((await host.stats()).processes ?? []).filter((entry) => entry.plugin !== undefined).length, 0, 'no process was started for it')

  const source = join(base, 'needs-source')
  await writePackage(source, { ...manifestOf({ requires: { programs: [MISSING] } }), id: 'needy', name: 'Needy' })
  const inspected = await host.inspectPlugin(source)
  assert.equal(inspected.refused, `Needy needs ${MISSING}, which is not on this computer's PATH. Nothing was installed.`)
  await assert.rejects(host.installPlugin(source, inspected.manifestDigest), { message: inspected.refused })
  assert.equal(host.plugins().find((plugin) => plugin.identity.id === 'needy'), undefined, 'nothing was installed')

  const elsewhere = join(base, 'elsewhere-source')
  const other = process.platform === 'darwin' ? 'linux' : 'macos'
  await writePackage(elsewhere, { ...manifestOf({ requires: { os: [other] } }), id: 'elsewhere', name: 'Elsewhere' })
  assert.match((await host.inspectPlugin(elsewhere)).refused ?? '', /^Elsewhere runs only on (macOS|Linux)\. Nothing was installed\.$/)
})

test('an Install a project started is held to the plugin, range and build the project names, and a pin writes them', async (t) => {
  const { host, project } = await setup(t)
  const source = join(project, 'tools', 'notes')
  const manifest = { ...manifestOf(), id: 'notes', name: 'Notes', version: '1.4.0' }
  await writePackage(source, manifest)

  await writeProject(project, { plugins: { notes: { version: '^2.0.0', from: './tools/notes' } } })
  const stood = await host.projectPlugins()
  assert.deepEqual(stood?.plugins.map((plugin) => [plugin.id, plugin.state, plugin.install]), [['notes', 'missing', source]])
  const outOfRange = await host.inspectPlugin(source, { projectPlugin: 'notes' })
  assert.equal(outOfRange.refused, 'This package is notes 1.4.0, and this project accepts ^2.0.0. Nothing was installed.')
  await assert.rejects(host.installPlugin(source, outOfRange.manifestDigest, { projectPlugin: 'notes' }), { message: outOfRange.refused })
  assert.equal((await host.inspectPlugin(source)).refused, undefined, 'an Install the project did not start is not held to it')

  await writeProject(project, { plugins: { notes: { version: '^1.0.0', from: './tools/notes', digest: `sha256:${'a'.repeat(64)}` } } })
  const mismatch = await host.inspectPlugin(source, { projectPlugin: 'notes' })
  assert.equal(mismatch.refused, `This package is not the build of notes this project pins (sha256:${'a'.repeat(12)}…). Nothing was installed.`)

  await writeProject(project, { plugins: { other: {} } })
  assert.match((await host.inspectPlugin(source, { projectPlugin: 'notes' })).refused ?? '', /does not name notes/)

  // Another row's source that turns out to be this package is held to that row, not to this package's own entry.
  await writeProject(project, { plugins: { other: { version: '^9.0.0', from: './tools/notes' }, notes: { version: '^1.0.0' } } })
  const wrong = await host.inspectPlugin(source, { projectPlugin: 'other' })
  assert.equal(wrong.refused, "This package is notes, not other, the plugin this project's row is for. Nothing was installed.")
  await assert.rejects(host.installPlugin(source, wrong.manifestDigest, { projectPlugin: 'other' }), { message: wrong.refused })

  await writeProject(project, { plugins: { notes: { version: '^1.0.0', from: './tools/notes', settings: { scheme: 'Notes' } } } })
  const fits = await host.inspectPlugin(source, { projectPlugin: 'notes' })
  assert.equal(fits.refused, undefined)
  assert.equal(await host.installPlugin(source, fits.manifestDigest, { projectPlugin: 'notes' }), 'notes')
  assert.equal((await host.projectPlugins())?.plugins[0]?.state, 'ready')

  const pinned = await host.pinToProject('notes')
  assert.equal(pinned.plugins[0]?.state, 'ready')
  const file = JSON.parse(await readFile(join(project, '.harnessdesk', 'plugins.json'), 'utf8')) as { plugins: Record<string, Record<string, unknown>> }
  assert.deepEqual(file.plugins['notes'], {
    version: '^1.4.0',
    from: './tools/notes',
    digest: fits.packageDigest,
    settings: { scheme: 'Notes' },
  }, 'its range, build and source, with the settings that were there')
  assert.match(fits.packageDigest ?? '', /^sha256:[0-9a-f]{64}$/)
  await writeFile(join(source, 'index.js'), SETTINGS + '\n// A new build with the same manifest.\n')
  const changed = await host.inspectPlugin(source, { projectPlugin: 'notes' })
  assert.equal(changed.manifestDigest, fits.manifestDigest)
  assert.notEqual(changed.packageDigest, fits.packageDigest)
  assert.match(changed.refused ?? '', /not the build of notes this project pins/)
  await assert.rejects(host.installPlugin(source, changed.manifestDigest, { projectPlugin: 'notes' }), { message: changed.refused })
  await host.installPlugin(source, changed.manifestDigest)
  assert.equal((await host.projectPlugins())?.plugins[0]?.state, 'mismatch')
  await host.setEnabled('notes', false)
  await host.rollbackPlugin('notes')
  assert.equal((await host.projectPlugins())?.plugins[0]?.state, 'ready')
  await assert.rejects(host.pinToProject('nobody'), /nobody is not installed/)
})
