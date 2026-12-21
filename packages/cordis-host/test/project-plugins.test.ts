import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  ExtensionKernel,
  ManifestError,
  checkConfig,
  forgetProjectPluginReads,
  machineMeetsRequirements,
  machineRequirementsProblem,
  parseManifest,
  pinProjectPlugin,
  projectConfig,
  projectInstallRefusal,
  projectRefusal,
  readRequirements,
  satisfiesRange,
  standProjectPlugins,
  versionRangeProblem,
  type HarnessContext,
  type InstalledPluginFacts,
} from '../src/index.js'

/**
 * A project's plugins (`.harnessdesk/plugins.json`), the settings `ctx.config`
 * answers from it, and what a plugin's manifest says it needs of a computer.
 * Every project here is a temporary folder; no network, no real installs.
 */

const DIGEST = 'ab'.repeat(32)
const OTHER = 'cd'.repeat(32)

const project = async (t: { after(fn: () => Promise<void>): void }, file?: unknown): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'hd-project-plugins-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  if (file !== undefined) await writePlugins(root, file)
  return root
}

const writePlugins = async (root: string, file: unknown): Promise<void> => {
  await mkdir(join(root, '.harnessdesk'), { recursive: true })
  await writeFile(join(root, '.harnessdesk', 'plugins.json'), typeof file === 'string' ? file : JSON.stringify(file))
  forgetProjectPluginReads()
}

const releaseSchema = {
  type: 'object',
  properties: {
    scheme: { type: 'string', minLength: 1 },
    track: { enum: ['beta', 'stable'], default: 'beta' },
    retries: { type: 'integer', minimum: 0, maximum: 5 },
  },
  required: ['scheme'],
  additionalProperties: false,
} as const

const installed = (facts: Partial<InstalledPluginFacts> = {}): InstalledPluginFacts =>
  ({ version: '2.1.4', digest: DIGEST, configSchema: releaseSchema, ...facts })

// ------------------------------------------------------------ version ranges

test('version ranges read the way npm reads them, prereleases included', () => {
  const yes: [string, string][] = [
    ['1.2.3', '1.2.3'], ['1.2.3', '=1.2.3'], ['1.4.0', '^1.2'], ['1.2.9', '~1.2.3'], ['1.9.0', '1.x'],
    ['3.0.0', '*'], ['1.5.0', '>=1.2.0 <2.0.0'], ['0.2.5', '^0.2.3'], ['2.0.0', '^1.0.0 || ^2.0.0'],
    ['1.2.0', '>= 1.2'], ['2.0.0-beta.2', '^2.0.0-beta.1'], ['1.3.0', '>1.2'], ['1.2.9', '<=1.2'],
    ['1.2.3+build.1', '^1.2.3+build.1'], ['1.2.3', '=1.2.3+build.7'], ['1.4.0+sha.5114f85', '^1.2'],
  ]
  for (const [version, range] of yes) assert.equal(satisfiesRange(version, range), true, `${version} in ${range}`)
  const no: [string, string][] = [
    ['2.0.0', '^1.2'], ['1.3.0', '~1.2.3'], ['0.3.0', '^0.2.3'], ['1.4.0-beta.1', '^1.0.0'],
    ['2.1.0-beta.1', '^2.0.0-beta.1'], ['1.2.9', '>1.2'], ['1.3.0', '<=1.2'], ['not-a-version', '*'],
  ]
  for (const [version, range] of no) assert.equal(satisfiesRange(version, range), false, `${version} not in ${range}`)
  assert.equal(versionRangeProblem('^1.2.0'), null)
  assert.equal(versionRangeProblem('^1.2.3+build.1'), null, 'build metadata reads, and has no say in the order')
  assert.match(versionRangeProblem('^1.2+build') ?? '', /is not a version range/, 'only a full version carries build metadata')
  assert.match(versionRangeProblem('1.0.0 - 2.0.0') ?? '', /is not a version range/, 'a hyphen range is not read')
  assert.match(versionRangeProblem('latest') ?? '', /is not a version range/)
  assert.equal(satisfiesRange('1.0.0', 'latest'), false, 'a range that does not read accepts nothing')
})

// ------------------------------------------------------------ settings

test('settings are held to the schema, with defaults filled in, and refused with a message naming the setting', () => {
  assert.deepEqual(checkConfig(releaseSchema, { scheme: 'Notes' }), { ok: true, value: { scheme: 'Notes', track: 'beta' } })
  const refused = (settings: unknown) => {
    const checked = checkConfig(releaseSchema, settings)
    return checked.ok ? null : checked.problem
  }
  assert.equal(refused({}), 'settings.scheme is required')
  assert.equal(refused({ scheme: 7 }), 'settings.scheme must be text, not a number')
  assert.equal(refused({ scheme: 'Notes', track: 'nightly' }), 'settings.track must be one of "beta", "stable"')
  assert.equal(refused({ scheme: 'Notes', retries: 9 }), 'settings.retries must be at most 5')
  assert.equal(refused({ scheme: 'Notes', retries: 1.5 }), 'settings.retries must be a whole number')
  assert.equal(refused({ scheme: 'Notes', colour: 'red' }), 'settings.colour is not a setting this plugin has')
  assert.equal(refused([]), 'settings must be an object, not a list')
  assert.deepEqual(checkConfig(undefined, { anything: true }), { ok: true, value: { anything: true } }, 'no schema takes any object')
})

// ------------------------------------------------------------ the project file

test('a project pins a plugin by range and digest, and an installed copy inside both is ready', async (t) => {
  const root = await project(t, { plugins: { release: { version: '^2.1.0', from: '@acme/harnessdesk-release', digest: `sha256:${DIGEST}`, settings: { scheme: 'Notes' } } } })
  const stood = await standProjectPlugins(root, (id) => (id === 'release' ? installed() : undefined))
  assert.equal(stood.exists, true)
  assert.equal(stood.problem, undefined)
  assert.deepEqual(stood.plugins, [{
    id: 'release', version: '^2.1.0', from: '@acme/harnessdesk-release', digest: `sha256:${DIGEST}`, installedVersion: '2.1.4', state: 'ready',
  }])
  assert.equal(await projectRefusal(root, 'release', installed()), null)
  assert.deepEqual(await projectConfig(root, 'release', installed()), { scheme: 'Notes', track: 'beta' })
})

test('a missing plugin, one outside the range, and one that is not the pinned build each say why, with what to install', async (t) => {
  const root = await project(t, { plugins: { release: { version: '^2.1.0', from: './tools/release', digest: `sha256:${DIGEST}`, settings: { scheme: 'Notes' } } } })
  const folder = join(root, 'tools', 'release')

  const missing = (await standProjectPlugins(root, () => undefined)).plugins[0]!
  assert.deepEqual([missing.state, missing.reason, missing.install], ['missing', 'it is not installed', folder])

  const old = (await standProjectPlugins(root, () => installed({ version: '1.9.0' }))).plugins[0]!
  assert.deepEqual([old.state, old.reason, old.install], ['outOfRange', '1.9.0 is installed; this project accepts ^2.1.0', folder])

  const other = (await standProjectPlugins(root, () => installed({ digest: OTHER }))).plugins[0]!
  assert.equal(other.state, 'mismatch')
  assert.match(other.reason ?? '', /^the installed copy is not the build this project pins \(sha256:abababababab…\); install the pinned build$/)
  assert.equal(other.install, folder)

  assert.equal(await projectRefusal(root, 'release', installed({ digest: OTHER })),
    `Refused in this project (release): ${other.reason}. See .harnessdesk/plugins.json.`)
  await assert.rejects(projectConfig(root, 'release', installed({ version: '1.9.0' })), /Refused in this project \(release\): 1\.9\.0 is installed; this project accepts \^2\.1\.0/)
})

test('settings the schema refuses leave the plugin refused in that project, with the validation message', async (t) => {
  const root = await project(t, { plugins: { release: { settings: { scheme: 'Notes', track: 'nightly' } } } })
  const stood = (await standProjectPlugins(root, () => installed())).plugins[0]!
  assert.deepEqual([stood.state, stood.reason], ['refused', 'settings.track must be one of "beta", "stable"'])
  assert.equal(await projectRefusal(root, 'release', installed()), 'Refused in this project (release): settings.track must be one of "beta", "stable". See .harnessdesk/plugins.json.')
  await assert.rejects(projectConfig(root, 'release', installed()), /settings\.track must be one of/)
})

test('an entry the host cannot read is refused by itself; a file that does not read refuses nothing but answers no settings', async (t) => {
  const root = await project(t, { plugins: {
    extra: { version: '^1', colour: 'red' },
    climber: { from: '../elsewhere' },
    absolute: { from: '/opt/plugin' },
    url: { from: 'https://example.com/plugin.tgz' },
    pin: { digest: DIGEST },
    Bad_Id: {},
  } })
  const reasons = Object.fromEntries((await standProjectPlugins(root, () => installed())).plugins.map((one) => [one.id, `${one.state}: ${one.reason}`]))
  assert.deepEqual(reasons, {
    extra: 'refused: its entry has no field "colour"; it takes version, from, digest and settings',
    climber: 'refused: from must be a folder inside the project; it may not climb out with ..',
    absolute: 'refused: from must be a folder inside the project, written from the project (./tools/plugin), not an absolute path',
    url: 'refused: from "https://example.com/plugin.tgz" is neither an npm package name nor a folder inside the project (./tools/plugin)',
    pin: 'refused: digest must be "sha256:" and 64 lowercase hex digits: the digest the plugin\'s install showed',
    Bad_Id: 'refused: "Bad_Id" is not a plugin id',
  })

  await writePlugins(root, '{ "plugins": { "release": ')
  const broken = await standProjectPlugins(root, () => installed())
  assert.deepEqual([broken.problem, broken.plugins], ['.harnessdesk/plugins.json is not valid JSON', []])
  assert.equal(await projectRefusal(root, 'release', installed()), null, 'tools are not refused for a file that does not read')
  await assert.rejects(projectConfig(root, 'release', installed()), /This project's \.harnessdesk\/plugins\.json is not valid JSON, so its settings cannot be read\./)
})

test('a plugins.json the desk cannot reach is a problem, not a project that names nothing', { skip: process.getuid?.() === 0 ? 'root reads any folder' : false }, async (t) => {
  const root = await project(t, { plugins: { release: { settings: { scheme: 'App' } } } })
  const folder = join(root, '.harnessdesk')
  await chmod(folder, 0o000)
  try {
    forgetProjectPluginReads()
    const stood = await standProjectPlugins(root, () => installed())
    assert.deepEqual([stood.exists, stood.problem], [true, '.harnessdesk/plugins.json cannot be read (EACCES)'])
    await assert.rejects(projectConfig(root, 'release', installed()), /This project's \.harnessdesk\/plugins\.json cannot be read \(EACCES\), so its settings cannot be read\./,
      'never the defaults in place of settings it could not read')
  } finally {
    // Before the folder is removed, which needs to read it.
    await chmod(folder, 0o755)
  }
})

test('a plugins.json linked from outside the project is not read', async (t) => {
  const root = await project(t)
  const outside = await project(t, { plugins: { release: { settings: { scheme: 'Elsewhere' } } } })
  await mkdir(join(root, '.harnessdesk'))
  await symlink(join(outside, '.harnessdesk', 'plugins.json'), join(root, '.harnessdesk', 'plugins.json'))
  forgetProjectPluginReads()
  assert.equal((await standProjectPlugins(root, () => installed())).problem, '.harnessdesk/plugins.json is a link to somewhere outside the project')
})

test('a pin writes the range, the source and the build, keeps the settings, and writes only inside the project', async (t) => {
  const root = await realpath(await project(t, { $schema: 'x', plugins: { release: { settings: { scheme: 'App' } }, notes: { version: '^1.0.0' } } }))
  await pinProjectPlugin(root, 'release', { version: '1.4.2', digest: DIGEST, source: { kind: 'npm', specifier: '@acme/harnessdesk-release@latest', version: '1.4.2' } })
  await pinProjectPlugin(root, 'tools-notes', { version: '0.3.0', digest: OTHER, source: { kind: 'local', path: join(root, 'tools', 'notes') } })
  await pinProjectPlugin(root, 'elsewhere', { digest: OTHER, source: { kind: 'local', path: join(tmpdir(), 'elsewhere') } })
  await pinProjectPlugin(root, 'tagged', { version: '2.0.0+build.3', digest: DIGEST, source: { kind: 'npm', specifier: 'acme-tagged@^2', version: '2.0.0+build.3' } })
  await pinProjectPlugin(root, 'unreported', { version: '0.1.0', digest: DIGEST, source: { kind: 'npm', specifier: 'acme-unreported@next' } })
  await pinProjectPlugin(root, 'in-progress', { version: 'dev', digest: OTHER, source: { kind: 'local', path: join(root, 'tools', 'in-progress') } })
  // A folder in the project that is a link to one outside it is outside it, as the reader holds it.
  const away = await realpath(await project(t))
  await mkdir(join(root, 'tools', 'vendored'), { recursive: true })
  await symlink(away, join(root, 'tools', 'vendored', 'linked'))
  await pinProjectPlugin(root, 'linked-out', { version: '1.0.0', digest: OTHER, source: { kind: 'local', path: join(root, 'tools', 'vendored', 'linked') } })
  const file = JSON.parse(await readFile(join(root, '.harnessdesk', 'plugins.json'), 'utf8')) as Record<string, unknown>
  assert.deepEqual(file, {
    $schema: 'x',
    plugins: {
      release: { version: '^1.4.2', from: '@acme/harnessdesk-release@1.4.2', digest: `sha256:${DIGEST}`, settings: { scheme: 'App' } },
      notes: { version: '^1.0.0' },
      'tools-notes': { version: '^0.3.0', from: './tools/notes', digest: `sha256:${OTHER}` },
      elsewhere: { digest: `sha256:${OTHER}` },
      tagged: { version: '^2.0.0+build.3', from: 'acme-tagged@2.0.0+build.3', digest: `sha256:${DIGEST}` },
      unreported: { version: '^0.1.0', from: 'acme-unreported@next', digest: `sha256:${DIGEST}` },
      'in-progress': { from: './tools/in-progress', digest: `sha256:${OTHER}` },
      'linked-out': { version: '^1.0.0', digest: `sha256:${OTHER}` },
    },
  }, 'a tag or range is pinned at the version npm installed; no range for a version that is not one; a folder outside the project, links followed, is not written as a source')
  const stood = await standProjectPlugins(root, (id) => id === 'release' ? installed({ version: '1.4.2' })
    : id === 'tagged' ? { version: '2.0.0+build.3', digest: DIGEST }
    : id === 'in-progress' ? { version: 'dev', digest: OTHER }
    : id === 'linked-out' ? { version: '1.0.0', digest: OTHER } : undefined)
  assert.equal(stood.plugins.find((one) => one.id === 'release')?.state, 'ready', 'what was pinned reads back as ready')
  assert.equal(stood.plugins.find((one) => one.id === 'tagged')?.state, 'ready', 'a version with build metadata reads back as ready')
  assert.equal(stood.plugins.find((one) => one.id === 'in-progress')?.state, 'ready', 'a copy whose version is not one is pinned by its build alone')
  assert.equal(stood.plugins.find((one) => one.id === 'linked-out')?.state, 'ready', 'a copy from a folder linked out of the project is pinned, never refused by its own pin')

  const bare = await realpath(await project(t))
  const outside = await project(t)
  await symlink(outside, join(bare, '.harnessdesk'))
  await assert.rejects(pinProjectPlugin(bare, 'release', { digest: DIGEST, source: { kind: 'npm', specifier: 'release' } }), /is a link to somewhere outside the project; nothing was written/)
  assert.equal(await readFile(join(outside, 'plugins.json'), 'utf8').then(() => true, () => false), false)

  const broken = await project(t, '{ "plugins": ')
  await assert.rejects(pinProjectPlugin(broken, 'release', { digest: DIGEST, source: { kind: 'npm', specifier: 'release' } }), /is not valid JSON; put it right before pinning/)

  // Pins that overlap each take their turn, so neither writes over the other.
  const busy = await realpath(await project(t, { plugins: {} }))
  const ids = ['alpha', 'beta', 'gamma', 'delta', 'epsilon']
  await Promise.all(ids.map((id) => pinProjectPlugin(busy, id, { version: '1.0.0', digest: DIGEST, source: { kind: 'npm', specifier: `acme-${id}` } })))
  const all = JSON.parse(await readFile(join(busy, '.harnessdesk', 'plugins.json'), 'utf8')) as { plugins: Record<string, unknown> }
  assert.deepEqual(Object.keys(all.plugins).sort(), [...ids].sort())
})

test('an Install the project started is held to the id, range and build it names', async (t) => {
  const root = await project(t, { plugins: { release: { version: '^1.4.0', digest: `sha256:${DIGEST}` }, other: { version: '^9.0.0' } } })
  assert.equal(await projectInstallRefusal(root, 'release', { id: 'release', version: '1.4.2', manifestDigest: DIGEST }), null)
  assert.equal(await projectInstallRefusal(root, 'release', { id: 'release', version: '1.3.0', manifestDigest: DIGEST }),
    'This package is release 1.3.0, and this project accepts ^1.4.0. Nothing was installed.')
  assert.equal(await projectInstallRefusal(root, 'release', { id: 'release', version: '1.4.2', manifestDigest: OTHER }),
    `This package is not the build of release this project pins (sha256:${'ab'.repeat(6)}…). Nothing was installed.`)
  assert.equal(await projectInstallRefusal(root, 'other', { id: 'release', version: '1.4.2', manifestDigest: DIGEST }),
    "This package is release, not other, the plugin this project's row is for. Nothing was installed.",
    'a row is held to its own plugin, even when the package is one the project names elsewhere')
  assert.match(await projectInstallRefusal(root, 'notes', { id: 'notes', version: '1.0.0', manifestDigest: OTHER }) ?? '', /does not name notes/)
})

test('a project that names no plugins touches none, and ctx.config answers the defaults', async (t) => {
  const bare = await project(t)
  const schema = { type: 'object', properties: { track: { type: 'string', default: 'beta' } } }
  assert.deepEqual(await standProjectPlugins(bare, () => installed()), { root: bare, exists: false, plugins: [] })
  assert.equal(await projectRefusal(bare, 'release', installed()), null)
  assert.deepEqual(await projectConfig(bare, 'release', installed({ configSchema: schema })), { track: 'beta' })
  assert.deepEqual(await projectConfig(undefined, 'release', installed({ configSchema: schema })), { track: 'beta' })
  await assert.rejects(projectConfig(bare, 'release', installed()), /release has no settings in this project, and it needs some: settings\.scheme is required/)
})

test('a built-in is never installed or pinned by a project; only its settings are read', async (t) => {
  const root = await project(t, { plugins: { git: { settings: {} }, browser: { version: '^1' } } })
  const stood = await standProjectPlugins(root, () => ({ builtin: true }))
  assert.deepEqual(stood.plugins.map((one) => [one.id, one.state]), [['git', 'builtin'], ['browser', 'refused']])
  assert.match(stood.plugins[1]!.reason ?? '', /built into HarnessDesk/)
})

// ------------------------------------------------------------ requirements

test('a manifest\'s requires reads, and one that does not read refuses the manifest', () => {
  const at = { path: '/plugins/demo/harnessdesk.plugin.json', directory: '/plugins/demo', source: { kind: 'local' as const, path: '/plugins/demo' } }
  assert.deepEqual(parseManifest({ id: 'demo', requires: { os: ['darwin', 'macos'], programs: ['xcodebuild', 'git'] } }, at).manifest.requires,
    { os: ['macos'], programs: ['xcodebuild', 'git'] })
  assert.equal(parseManifest({ id: 'demo', requires: {} }, at).manifest.requires, undefined)
  assert.throws(() => parseManifest({ id: 'demo', requires: { programs: ['/usr/local/bin/tool'] } }, at),
    (error: unknown) => error instanceof ManifestError && /requires\.programs names "\/usr\/local\/bin\/tool"; write a command name/.test(error.message))
  assert.throws(() => parseManifest({ id: 'demo', requires: { os: ['beos'] } }, at), /requires\.os names "beos"/)
  assert.deepEqual(readRequirements({ arch: 'arm64' }), { problem: 'requires has no field "arch"; it takes "os" and "programs"' })
})

test('the host-side check answers for a machine: a missing program, another system, and a machine that has it all', () => {
  const requires = { os: ['macos' as const], programs: ['xcodebuild', 'git'] }
  const mac = (has: readonly string[]) => ({ platform: 'darwin', hasProgram: (name: string) => has.includes(name) })
  assert.equal(machineRequirementsProblem(requires, mac(['git'])), "needs xcodebuild, which is not on this computer's PATH")
  assert.equal(machineRequirementsProblem(requires, mac([])), "needs xcodebuild, git, which are not on this computer's PATH")
  assert.equal(machineRequirementsProblem(requires, { platform: 'linux', hasProgram: () => true }), 'runs only on macOS')
  assert.equal(machineRequirementsProblem(requires, mac(['git', 'xcodebuild'])), null)
  assert.equal(machineMeetsRequirements(requires, mac(['git', 'xcodebuild'])), true)
  assert.equal(machineMeetsRequirements(requires, { platform: 'win32', hasProgram: () => true }), false)
  assert.equal(machineMeetsRequirements(undefined), true, 'a plugin that needs nothing runs anywhere')
  // The host's own PATH, walked by the host: an empty PATH has nothing on it.
  const saved = process.env['PATH']
  process.env['PATH'] = ''
  try {
    assert.equal(machineRequirementsProblem({ programs: ['git'] }), "needs git, which is not on this computer's PATH")
  } finally {
    process.env['PATH'] = saved
  }
})

test('a built-in whose requirements this computer does not meet is listed as failed with the reason', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  let applied = false
  await kernel.load({
    manifest: { id: 'needs-nothing-here', name: 'Probe', requires: { programs: ['hd-no-such-program-anywhere'] } },
    plugin: { name: 'needs-nothing-here', apply() { applied = true } },
  })
  const state = kernel.plugins().find((plugin) => plugin.identity.id === 'needs-nothing-here')?.state
  assert.deepEqual(state, { type: 'failed', message: "Probe needs hd-no-such-program-anywhere, which is not on this computer's PATH." })
  assert.equal(applied, false, 'nothing of it ran')
})

// ------------------------------------------------------------ ctx.config

test('ctx.config is there only for a plugin that names the proposal, and answers its project settings', async (t) => {
  const root = await project(t, { plugins: { reader: { settings: { scheme: 'Notes' } } } })
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())
  kernel.setWorkspace({ root, branch: null })
  const seen: Record<string, HarnessContext> = {}
  const keeper = (id: string, proposedApi?: readonly string[]) => ({
    manifest: { id, name: id, configSchema: releaseSchema, ...(proposedApi ? { proposedApi } : {}) },
    plugin: { name: id, apply(ctx: HarnessContext) { seen[id] = ctx } },
  })
  await kernel.load(keeper('reader', ['config']))
  await kernel.load(keeper('plain'))

  const reader = seen['reader'] as unknown as { config: { get(): Promise<unknown> } }
  assert.deepEqual(await reader.config.get(), { scheme: 'Notes', track: 'beta' })
  assert.throws(() => (seen['plain'] as unknown as { config: unknown }).config,
    /ctx\.config is a proposed API\. Add "config" to proposedApi in harnessdesk\.plugin\.json to use it\./)

  await writePlugins(root, { plugins: { reader: { settings: { scheme: '' } } } })
  await assert.rejects(reader.config.get(), /Refused in this project \(reader\): settings\.scheme must be at least 1 character\b/)
})
