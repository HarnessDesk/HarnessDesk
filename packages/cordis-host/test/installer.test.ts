import assert from 'node:assert/strict'
import { chmod, cp, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, stat, symlink, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import {
  PLUGIN_API_VERSION,
  pluginApiMismatch,
  ExtensionKernel,
  MANIFEST_FILENAME,
  ManifestError,
  copyOnDisk,
  describePermissions,
  folderFingerprint,
  install,
  installedFrom,
  inspect,
  listInstalled,
  loadInstalled,
  manifestDigest,
  npmPackResult,
  parseManifest,
  previousCopy,
  readPermissions,
  redactCredentials,
  sanitise,
  uninstall,
} from '../src/index.js'

/**
 * Installing plugins from outside the repository.
 *
 * The fixture is a real directory with a real manifest and a real ES module, so
 * these exercise the path a third-party plugin actually takes: read the manifest,
 * show what it asks for, copy it in, import it, hold it to its manifest.
 */

const FIXTURE = fileURLToPath(new URL('./fixtures/sample-plugin', import.meta.url))
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))

/** Points the installer at a scratch plugins directory for the duration of a test. */
const withPluginsRoot = async (
  t: { after: (fn: () => unknown) => void },
): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-plugins-'))
  const previous = process.env['HARNESSDESK_PLUGINS']
  process.env['HARNESSDESK_PLUGINS'] = dir
  t.after(async () => {
    if (previous === undefined) delete process.env['HARNESSDESK_PLUGINS']
    else process.env['HARNESSDESK_PLUGINS'] = previous
    await rm(dir, { recursive: true, force: true })
  })
  return dir
}

// -------------------------------------------------------------- manifest

test('a well-formed manifest parses', () => {
  const pkg = parseManifest(
    { id: 'demo', name: 'Demo', main: './main.js', permissions: { shell: true } },
    { path: '/p/harnessdesk.plugin.json', directory: '/p', source: { kind: 'local', path: '/p' } },
  )
  assert.equal(pkg.manifest.id, 'demo')
  assert.equal(pkg.entry, './main.js')
  assert.equal(pkg.manifest.permissions?.shell, true)
})

test('the id must be safe as a directory name and a tool namespace', () => {
  const at = { path: '/p/m.json', directory: '/p', source: { kind: 'local' as const, path: '/p' } }
  for (const id of ['../escape', 'Has Spaces', 'UPPER', '', '-leading', 'a'.repeat(80)]) {
    assert.throws(() => parseManifest({ id, name: 'x' }, at), ManifestError, `accepted ${id}`)
  }
  assert.doesNotThrow(() => parseManifest({ id: 'good-one-2', name: 'x' }, at))
})

test('a manifest says which plugin API it was made for, and the host refuses one it does not satisfy', () => {
  const at = { path: '/p/m.json', directory: '/p', source: { kind: 'local' as const, path: '/p' } }
  const [major, minor] = PLUGIN_API_VERSION.split('.').map(Number) as [number, number]
  const parsed = parseManifest({ id: 'demo', engines: { harnessdesk: `^${major}.${minor}` } }, at)
  assert.deepEqual(parsed.manifest.engines, { harnessdesk: `^${major}.${minor}` })
  assert.doesNotThrow(() => parseManifest({ id: 'demo', engines: { harnessdesk: `^${major}` } }, at))
  // Written before the version existed: accepted as it always was.
  assert.equal(parseManifest({ id: 'demo' }, at).manifest.engines, undefined)
  assert.throws(
    () => parseManifest({ id: 'demo', engines: { harnessdesk: `^${major}.${minor + 1}` } }, at),
    (error: unknown) => error instanceof ManifestError && /needs a newer HarnessDesk/.test(error.message),
  )
  assert.throws(
    () => parseManifest({ id: 'demo', engines: { harnessdesk: `^${major + 1}.0` } }, at),
    (error: unknown) => error instanceof ManifestError && /needs a newer HarnessDesk/.test(error.message),
  )
  for (const range of ['>=1.0', '1.0', '^x', '*', '']) {
    assert.throws(
      () => parseManifest({ id: 'demo', engines: { harnessdesk: range } }, at),
      (error: unknown) => error instanceof ManifestError && /caret range/.test(error.message),
      `accepted ${range}`,
    )
  }
  assert.throws(() => parseManifest({ id: 'demo', engines: { harnessdesk: 1 } }, at), ManifestError)
  // Null says nothing, as absent does.
  assert.equal(parseManifest({ id: 'demo', engines: { harnessdesk: null } }, at).manifest.engines, undefined)
  // Spaces around the range or after the caret are not a different range.
  assert.deepEqual(parseManifest({ id: 'demo', engines: { harnessdesk: ` ^${major}.${minor} ` } }, at).manifest.engines, { harnessdesk: `^${major}.${minor}` })
  assert.doesNotThrow(() => parseManifest({ id: 'demo', engines: { harnessdesk: `^ ${major}.${minor}` } }, at))
  // A leading zero is read as the number it spells.
  assert.doesNotThrow(() => parseManifest({ id: 'demo', engines: { harnessdesk: `^0${major}.${minor}` } }, at))
  // An older major is a different message from a newer one, through the manifest too.
  assert.throws(
    () => parseManifest({ id: 'demo', engines: { harnessdesk: `^${major - 1}.9` } }, at),
    (error: unknown) => error instanceof ManifestError && /was made for an older HarnessDesk/.test(error.message),
  )
})

test('a plugin made for an older major plugin API is told so', () => {
  assert.equal(pluginApiMismatch('^1.0', '1.4.2'), null)
  assert.equal(pluginApiMismatch('^1.4.2', '1.4.2'), null)
  assert.match(pluginApiMismatch('^1.4.3', '1.4.2') ?? '', /needs a newer HarnessDesk/)
  assert.match(pluginApiMismatch('^1.0', '2.0.0') ?? '', /was made for an older HarnessDesk/)
})

test('the entry point cannot escape the plugin directory', () => {
  assert.throws(
    () =>
      parseManifest(
        { id: 'demo', name: 'Demo', main: '../../etc/evil.js' },
        { path: '/p/m.json', directory: '/p', source: { kind: 'local', path: '/p' } },
      ),
    ManifestError,
  )
})

test('a malformed permissions block grants nothing', () => {
  // Being generous with a broken grant is how a permission system becomes
  // decorative.
  for (const value of [undefined, null, 'shell', 42, [], { workspace: 'yes' }]) {
    const permissions = readPermissions(value)
    assert.equal(permissions.workspace.read, false)
    assert.equal(permissions.workspace.write, false)
    assert.equal(permissions.shell, false)
    assert.deepEqual(permissions.network.hosts, [])
    assert.equal(permissions.ui.contribute, false)
  }
})

test('permissions are described in terms a person can judge', () => {
  const described = describePermissions(
    readPermissions({
      workspace: { read: true, write: true },
      shell: true,
      network: { hosts: ['api.example.com'] },
    }),
  )
  assert.ok(described.some((line) => /Read files/.test(line)))
  assert.ok(described.some((line) => /Change files/.test(line)))
  assert.ok(described.some((line) => /Run programs/.test(line)))
  assert.ok(described.some((line) => /api\.example\.com/.test(line)))

  assert.match(describePermissions(readPermissions({}))[0] ?? '', /Nothing beyond/)
  assert.ok(
    describePermissions(readPermissions({ network: { hosts: ['*'] } })).some((line) =>
      /any host/.test(line),
    ),
  )
})

// ------------------------------------------------------------- installing

test('a plugin can be inspected before any of its code is imported', async (t) => {
  await withPluginsRoot(t)
  const pkg = await inspect(FIXTURE)
  assert.equal(pkg.manifest.id, 'sample')
  assert.equal(pkg.manifest.version, '1.0.0')
  assert.deepEqual(describePermissions(pkg.manifest.permissions as never), [
    'Read files in the open project',
  ])
})

test('npm fetch failure error does not leak credentials in package specifiers', async (t) => {
  await withPluginsRoot(t)
  const token = 'ghp_secretToken12345678' // hd-secrets-ok
  const specifier = `git+https://${token}@example.invalid/repo.git` // hd-secrets-ok
  await assert.rejects(
    async () => inspect(specifier),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.ok(!error.message.includes(token), `message leaked credential: ${error.message}`)
      // A git address is fetched by the host's own git, never npm, and only without credentials.
      assert.match(error.message, /Leave the user name and password out/)
      return true
    },
  )

  const userPassSpecifier = 'git+https://myuser:secretpassword123@example.invalid/repo.git'
  await assert.rejects(
    async () => inspect(userPassSpecifier),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.ok(!error.message.includes('secretpassword123'), `message leaked password: ${error.message}`)
      assert.match(error.message, /Leave the user name and password out/)
      return true
    },
  )

  const fineGrainedToken = 'github_pat_11ABCDEFG0abcdefghijklmn_NOPQRSTUVWXYZ0123456789abcdefghij' // hd-secrets-ok
  const patSpecifier = `invalid-pkg-${fineGrainedToken}` // hd-secrets-ok
  await assert.rejects(
    async () => inspect(patSpecifier),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.ok(!error.message.includes(fineGrainedToken), `message leaked pat: ${error.message}`)
      assert.match(error.message, /\[redacted\]/)
      assert.match(error.message, /Could not fetch invalid-pkg-\[redacted\] from npm/)
      return true
    },
  )
})

test('sanitise strips credential fragments from staging directory names', () => {
  // URLs with auth token
  const tokenSpecifier = 'git+https://ghp_secretToken12345678@example.test/private/plugin.git' // hd-secrets-ok
  const sanitisedToken = sanitise(tokenSpecifier)
  assert.ok(!sanitisedToken.includes('ghp_secretToken12345678'), `staging directory leaked token: ${sanitisedToken}`) // hd-secrets-ok

  // URLs with username and password
  const userPassSpecifier = 'git+https://myuser:secretpassword123@example.test/repo.git'
  const sanitisedUserPass = sanitise(userPassSpecifier)
  assert.ok(!sanitisedUserPass.includes('secretpassword123'), `staging directory leaked password: ${sanitisedUserPass}`)

  // SCP syntax with credentials
  const scpSpecifier = 'myuser:secretpassword123@github.com:org/repo.git'
  const sanitisedScp = sanitise(scpSpecifier)
  assert.ok(!sanitisedScp.includes('secretpassword123'), `staging directory leaked scp credential: ${sanitisedScp}`)
  assert.equal(sanitisedScp, '_redacted__github.com_org_repo.git')

  // Query parameter with signature/token
  const querySpecifier = 'https://example.test/pkg.tgz?sig=secret12345'
  const sanitisedQuery = sanitise(querySpecifier)
  assert.ok(!sanitisedQuery.includes('secret12345'), `staging directory leaked query credential: ${sanitisedQuery}`)

  // Standard packages retain their package identity
  assert.equal(sanitise('@acme/sample@1.2.0'), '_acme_sample_1.2.0')
  assert.equal(sanitise('lodash@^4.17.21'), 'lodash__4.17.21')
})

test('redactCredentials scrubs SCP credentials embedded in error messages', () => {
  const specifier = 'myuser:secretpassword123@github.com:org/repo.git'
  const message = `npm pack ${specifier} failed: code 1`
  const redacted = redactCredentials(message)
  assert.ok(!redacted.includes('secretpassword123'), `error message leaked password: ${redacted}`)
  assert.equal(redacted, 'npm pack [redacted]@github.com:org/repo.git failed: code 1')

  const userOnlySpecifier = 'myuser@github.com:org/repo.git'
  const userOnlyRedacted = redactCredentials(`npm pack ${userOnlySpecifier} failed: code 1`)
  assert.ok(!userOnlyRedacted.includes('myuser'), `error message leaked user: ${userOnlyRedacted}`)
  assert.equal(userOnlyRedacted, 'npm pack [redacted]@github.com:org/repo.git failed: code 1')
})

test('redactCredentials scrubs OAT02 runner credentials but keeps ordinary prefix words', () => {
  const runnerToken = 'oat02-' + 'EXAMPLE'.repeat(3)
  assert.equal(redactCredentials(`runner ${runnerToken}`), 'runner [redacted]')
  assert.equal(redactCredentials(`runner ${'sk-ant-oat01-' + 'EXAMPLE'.repeat(3)}`), 'runner [redacted]')
  assert.equal(redactCredentials(`runner ${'sk-ant-oat02-' + 'EXAMPLE'.repeat(3)}`), 'runner [redacted]')
  assert.equal(redactCredentials('runner oat02-mode'), 'runner oat02-mode')
})

test('installing copies the plugin into HarnessDesk’s own directory', async (t) => {
  const root = await withPluginsRoot(t)
  const installed = await install(FIXTURE)

  assert.equal(installed.id, 'sample')
  assert.equal(installed.directory, join(root, 'sample'))
  // Loading in place would let the plugin change under the app whenever its
  // source directory changed.
  assert.notEqual(installed.directory, FIXTURE)
  assert.ok(await readFile(join(installed.directory, 'index.js'), 'utf8'))

  assert.deepEqual(
    (await listInstalled()).map((entry) => entry.id),
    ['sample'],
  )
})

test('an install is held to the manifest that was shown, and a refused one leaves the installed copy', async (t) => {
  const root = await withPluginsRoot(t)
  const shown = (await inspect(FIXTURE)).manifestDigest
  assert.equal(shown, manifestDigest(await readFile(join(FIXTURE, 'harnessdesk.plugin.json'))))
  assert.equal((await install(FIXTURE, shown)).id, 'sample')
  const copy = await readFile(join(root, 'sample', 'index.js'), 'utf8')

  await assert.rejects(install(FIXTURE, 'f'.repeat(64)), /changed after it was shown to you/)
  assert.equal(await readFile(join(root, 'sample', 'index.js'), 'utf8'), copy, 'the version already installed stays')
  assert.deepEqual(await readdir(join(root, '.staging')).catch(() => []), [], 'no half-made copy is left behind')
  assert.deepEqual((await listInstalled()).map((entry) => entry.id), ['sample'])
})

test('a package with a link leading outside it is refused, and one that stays inside installs as written', async (t) => {
  const root = await withPluginsRoot(t)
  const work = await mkdtemp(join(tmpdir(), 'harnessdesk-work-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  await writeFile(join(work, 'secret.txt'), 'outside')

  // A confined plugin may read its own directory, and Node follows a link
  // wherever it points: these would read past that grant.
  for (const [name, target] of [
    ['absolute', join(work, 'secret.txt')],
    ['relative', '../../secret.txt'],
    ['dangling', '../../../nowhere'],
  ] as const) {
    const source = join(work, `pkg-${name}`)
    await cp(FIXTURE, source, { recursive: true })
    await mkdir(join(source, 'data'))
    await symlink(target, join(source, 'data', 'link'))
    await assert.rejects(install(source), /data\/link is a link that leads outside the plugin/, name)
    assert.deepEqual(await listInstalled(), [], `${name}: nothing was installed`)
    assert.deepEqual(await readdir(join(root, '.staging')).catch(() => []), [], `${name}: no half-made copy`)
  }

  const inside = join(work, 'pkg-inside')
  await cp(FIXTURE, inside, { recursive: true })
  await symlink('index.js', join(inside, 'alias.js'))
  const installed = await install(inside)
  assert.equal(await readlink(join(installed.directory, 'alias.js')), 'index.js', 'copied as written, not pointed back at the source')
})

test('a local source is never removed, whatever its path contains', async (t) => {
  await withPluginsRoot(t)
  const work = await mkdtemp(join(tmpdir(), 'harnessdesk-work-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  // A developer's folder whose path happens to look like a staging copy.
  const source = join(work, 'plugins.staging', 'sample')
  await cp(FIXTURE, source, { recursive: true })

  await assert.rejects(install(source, 'f'.repeat(64)), /changed after it was shown to you/)
  assert.ok((await stat(join(source, 'harnessdesk.plugin.json'))).isFile(), 'a refused install leaves the source')
  await install(source, (await inspect(source)).manifestDigest)
  assert.ok((await stat(join(source, 'index.js'))).isFile(), 'and so does one that succeeds')
})

test('an installed plugin loads, registers, and runs', async (t) => {
  await withPluginsRoot(t)
  const installed = await install(FIXTURE)
  const definition = await loadInstalled(installed.directory)

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load({ ...definition, config: { greeting: 'Hi' } })
  await settle()

  const plugin = kernel.plugins()[0]
  assert.equal(plugin?.state.type, 'active')
  assert.equal(plugin?.identity.name, 'Sample plugin')

  const greet = kernel.list('tool').find((entry) => entry.name === 'greet')
  assert.ok(greet)
  const result = await kernel.invokeTool(greet.id, { who: 'there' }, {})
  assert.equal(result.ok && result.content[0]?.type === 'text' && result.content[0].text, 'Hi, there')
})

test('an installed plugin is held to its manifest, not to what it tries', async (t) => {
  await withPluginsRoot(t)
  const installed = await install(FIXTURE)
  const definition = await loadInstalled(installed.directory)

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  kernel.setWorkspace({ root: installed.directory, branch: null })
  await kernel.load(definition)
  await settle()

  // The fixture asks for workspace read, then reaches for /etc/hosts anyway.
  const peek = kernel.list('tool').find((entry) => entry.name === 'peek_outside')
  const result = await kernel.invokeTool(peek!.id, {}, {})
  assert.equal(result.ok, false)
  assert.match(result.ok === false ? result.error : '', /outside the open workspace/)
})

test('a plugin exporting nothing usable fails with a readable message', async (t) => {
  const root = await withPluginsRoot(t)
  const broken = join(root, '..', 'broken-src')
  await mkdir(broken, { recursive: true })
  t.after(() => rm(broken, { recursive: true, force: true }))
  await writeFile(
    join(broken, 'harnessdesk.plugin.json'),
    JSON.stringify({ id: 'broken', name: 'Broken' }),
  )
  await writeFile(join(broken, 'index.js'), 'export const somethingElse = 1\n')

  const installed = await install(broken)
  await assert.rejects(() => loadInstalled(installed.directory), /exports neither/)
})

test('a plugin made for a newer plugin API is refused before it is copied in', async (t) => {
  const root = await withPluginsRoot(t)
  const newer = join(root, '..', 'newer-src')
  await mkdir(newer, { recursive: true })
  t.after(() => rm(newer, { recursive: true, force: true }))
  const [major] = PLUGIN_API_VERSION.split('.').map(Number) as [number]
  await writeFile(
    join(newer, 'harnessdesk.plugin.json'),
    JSON.stringify({ id: 'newer', name: 'Newer', engines: { harnessdesk: `^${major + 1}.0` } }),
  )
  await writeFile(join(newer, 'index.js'), 'export const plugin = { name: "newer", apply() {} }\n')

  await assert.rejects(() => inspect(newer), /needs a newer HarnessDesk/)
  await assert.rejects(() => install(newer), /needs a newer HarnessDesk/)
  assert.deepEqual(await readdir(root), [])
})

test('an installed plugin whose manifest stops reading stays listed with the reason, and can be removed', async (t) => {
  const root = await withPluginsRoot(t)
  await install(FIXTURE)
  // Installed, then its manifest changed under it: an update made for a newer
  // HarnessDesk copied over by hand, say.
  const path = join(root, 'sample', 'harnessdesk.plugin.json')
  const [major] = PLUGIN_API_VERSION.split('.').map(Number) as [number]
  await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), engines: { harnessdesk: `^${major + 1}.0` } }))
  // None of these was put here by an install: a name that is not an id, a
  // hidden directory, and the person's own folder that happens to look like one.
  await mkdir(join(root, 'Not An Id'))
  await mkdir(join(root, '.cache'))
  await mkdir(join(root, 'backup'))
  await writeFile(join(root, 'backup', 'notes.txt'), 'mine')

  const listed = await listInstalled()
  assert.deepEqual(listed.map((entry) => entry.id), ['sample'])
  assert.equal(listed[0]?.directory, join(root, 'sample'))
  assert.match(listed[0]?.problem ?? '', /needs a newer HarnessDesk/)

  await uninstall('sample')
  assert.deepEqual(await listInstalled(), [])
})

test('a directory with no manifest is refused', async (t) => {
  const root = await withPluginsRoot(t)
  await assert.rejects(() => inspect(root), /needs one at its root/)
})

test('uninstalling removes it and refuses to escape the plugins directory', async (t) => {
  await withPluginsRoot(t)
  await install(FIXTURE)
  assert.equal((await listInstalled()).length, 1)

  await uninstall('sample')
  assert.equal((await listInstalled()).length, 0)

  await assert.rejects(() => uninstall('../../etc'), /outside the plugins directory/)
})

test('an uninstall that is cut short leaves the whole plugin, and never only the copy kept for a rollback', async (t) => {
  const root = await withPluginsRoot(t)
  await install(FIXTURE)
  await install(FIXTURE)
  assert.equal(await copyOnDisk('sample'), join(root, 'sample'))
  const whole = (await readdir(join(root, 'sample'))).sort()
  const failing = (path: string) => ({ rename: (from: string, to: string) => from === path ? Promise.reject(new Error('the disk went away')) : rename(from, to) })
  await assert.rejects(uninstall('sample', failing(previousCopy('sample'))), /the disk went away/)
  assert.deepEqual([existsSync(previousCopy('sample')), (await readdir(join(root, 'sample'))).sort()], [true, whole])
  await assert.rejects(uninstall('sample', failing(join(root, 'sample'))), /the disk went away/)
  assert.deepEqual((await readdir(join(root, 'sample'))).sort(), whole)
  assert.equal(existsSync(previousCopy('sample')), false, 'the kept copy goes first')

  await uninstall('sample')
  assert.equal(await copyOnDisk('sample'), null)
  assert.deepEqual(await readdir(join(root, '.staging')), [])

  // An update cut short between its two moves leaves only the kept one.
  await mkdir(previousCopy('sample'), { recursive: true })
  assert.equal(await copyOnDisk('sample'), previousCopy('sample'))
})

test('an update is done once the new copy is in its place, though the one it leaves behind will not go', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
  const root = await withPluginsRoot(t)
  await install(FIXTURE)
  const fixed = join(root, 'sample', 'fixed')
  await mkdir(fixed)
  await writeFile(join(fixed, 'one.txt'), 'one')
  await chmod(fixed, 0o555)
  await install(FIXTURE)
  try {
    // The copy with the folder that will not go is the one kept, and this update replaces it.
    assert.equal((await install(FIXTURE)).id, 'sample')
    assert.deepEqual([existsSync(fixed), existsSync(join(previousCopy('sample'), 'fixed'))], [false, false])
  } finally {
    for (const left of await readdir(join(root, '.staging'))) await chmod(join(root, '.staging', left, 'fixed'), 0o755)
  }
})

test('the installed copy remembers where it came from, and updates reload fresh code', async (t) => {
  await withPluginsRoot(t)
  // A "developer directory" the plugin is edited in.
  const dev = await mkdtemp(join(tmpdir(), 'hd-dev-plugin-'))
  t.after(() => rm(dev, { recursive: true, force: true }))
  await writeFile(
    join(dev, 'harnessdesk.plugin.json'),
    JSON.stringify({ id: 'dev-loop', name: 'Dev loop', main: './index.js', permissions: {} }),
  )
  const entry = (marker: string): string =>
    `export const plugin = { name: 'dev-loop', inject: ['tools'], apply(ctx) {
       ctx.tools.register({ name: 'marker', description: 'm', inputSchema: { type: 'object', properties: {} }, execute: () => '${marker}' })
     } }`
  await writeFile(join(dev, 'index.js'), entry('first'))

  const installed = await install(dev)
  const definition = await loadInstalled(installed.directory)
  // The origin survives the copy — this is what Update from source uses.
  assert.deepEqual(definition.manifest.source, { kind: 'local', path: dev })

  const kernel = new ExtensionKernel()
  await kernel.load(definition)
  await settle()
  const tool = kernel.list('tool').find((entry) => entry.name === 'marker')!
  assert.match(JSON.stringify(await kernel.invokeTool(tool.id, {}, {})), /first/)

  // The developer edits and updates. The reinstalled module must be the NEW
  // code — module caching by URL would silently serve the old one.
  await writeFile(join(dev, 'index.js'), entry('second'))
  const again = await install(dev)
  await kernel.unload('dev-loop')
  await kernel.load(await loadInstalled(again.directory))
  await settle()
  const fresh = kernel.list('tool').find((entry) => entry.name === 'marker')!
  assert.match(JSON.stringify(await kernel.invokeTool(fresh.id, {}, {})), /second/)

  // Installing the installed copy onto itself is refused with directions.
  await assert.rejects(install(installed.directory), /already the installed copy/)
  await kernel.dispose()
})

// ------------------------------------------------------- uninstall's guard

test('uninstall refuses an id that resolves to the plugins directory itself', async (t) => {
  const root = await withPluginsRoot(t)
  await install(FIXTURE)
  assert.equal((await listInstalled()).length, 1, 'installed to begin with')

  // Each of these makes `join(pluginsRoot(), id)` equal the plugins root, which
  // the old guard admitted — and `rm(recursive)` on the root takes every
  // installed plugin, not the one asked for.
  for (const id of ['', '.', './', 'demo/..']) {
    await assert.rejects(() => uninstall(id), /not an installed plugin/i, `uninstall(${JSON.stringify(id)})`)
  }
  assert.equal((await listInstalled()).length, 1, 'nothing was removed')
  await rm(join(root, 'unused'), { recursive: true, force: true })
})

test('uninstall refuses an id that escapes the plugins directory', async (t) => {
  const root = await withPluginsRoot(t)
  // A sibling whose path merely *starts with* the plugins root: the old guard
  // compared strings with no separator between them, so `<root>-backup` passed.
  const sibling = `${root}-backup`
  const witness = join(sibling, 'victim', 'keep.txt')
  await mkdir(dirname(witness), { recursive: true })
  await writeFile(witness, 'untouched', 'utf8')
  t.after(() => rm(sibling, { recursive: true, force: true }))

  await assert.rejects(() => uninstall(`../${basename(sibling)}/victim`), /outside the plugins directory/i)
  await assert.rejects(() => uninstall('../..'), /outside the plugins directory/i)

  // Read the witness back rather than asking whether the directory exists:
  // `mkdir(recursive)` succeeds either way, so it can never fail and proves
  // nothing. The file's *contents* only survive if nothing removed the tree.
  assert.equal(await readFile(witness, 'utf8'), 'untouched', 'the sibling survived intact')
})

test('uninstall refuses an id that traverses to another plugin', async (t) => {
  const root = await withPluginsRoot(t)
  await install(FIXTURE)
  await mkdir(join(root, 'other'), { recursive: true })
  await writeFile(join(root, 'other', 'keep.txt'), 'untouched', 'utf8')

  /* `sample/../other` stays inside the plugins root, so containment admits it —
     and it removes a plugin the caller did not name. An id is a directory name,
     not a path, so the traversal is refused on that ground rather than on
     containment. */
  await assert.rejects(() => uninstall('sample/../other'), /plugin id|not an installed plugin|separator/i)
  assert.equal(await readFile(join(root, 'other', 'keep.txt'), 'utf8'), 'untouched', 'the other plugin survived')
})

test('an installed plugin cannot point its entry at a lookalike sibling directory', async (t) => {
  const root = await withPluginsRoot(t)
  // `<root>/demo-ext` starts with `<root>/demo` as a string and is a different
  // directory as a path — the same mistake `uninstall` had, one function down.
  await mkdir(join(root, 'demo-ext'), { recursive: true })
  await writeFile(join(root, 'demo-ext', 'outside.js'), 'export const plugin = { name: "outside" }\n', 'utf8')
  await mkdir(join(root, 'demo'), { recursive: true })
  await writeFile(
    join(root, 'demo', MANIFEST_FILENAME),
    // Absolute, so it carries no `..` — the manifest's own escape check is a
    // textual `entry.includes('..')` and passes this straight through to the
    // containment guard below it, which is the one under test.
    JSON.stringify({ id: 'demo', name: 'Demo', version: '1.0.0', main: join(root, 'demo-ext', 'outside.js') }),
    'utf8',
  )

  await assert.rejects(() => loadInstalled(join(root, 'demo')), /points outside its own directory/)
})

test('the listing says where each plugin was installed from, as loading does', async (t) => {
  // #45: listInstalled called every plugin a local one, at its own installed copy.
  const root = await withPluginsRoot(t)
  await install(FIXTURE)
  assert.deepEqual((await listInstalled())[0]?.source, { kind: 'local', path: FIXTURE })
  const record = join(root, 'sample', '.harnessdesk-source.json')
  await writeFile(record, JSON.stringify({ kind: 'npm', specifier: '@acme/sample@1.2.0' }))
  assert.deepEqual((await listInstalled())[0]?.source, { kind: 'npm', specifier: '@acme/sample@1.2.0' })
  // A record that is not one knows only the copy, as one from before records did.
  await writeFile(record, 'null')
  assert.deepEqual((await listInstalled())[0]?.source, { kind: 'local', path: join(root, 'sample') })
})

test('a record is taken only whole, and loading reads the same one the listing does', async (t) => {
  // Round 1 of #160: a record of the right kind with nothing in it was taken as it stood.
  const root = await withPluginsRoot(t)
  await install(FIXTURE)
  const record = join(root, 'sample', '.harnessdesk-source.json')
  const copy = { kind: 'local', path: join(root, 'sample') }
  // #172: and one whose path or specifier is only spaces.
  for (const partial of [
    { kind: 'local' },
    { kind: 'npm' },
    { kind: 'npm', specifier: '' },
    { kind: 'git', url: 'x' },
    { kind: 'local', path: '   ' },
    { kind: 'npm', specifier: ' ' },
  ]) {
    await writeFile(record, JSON.stringify(partial))
    assert.deepEqual((await listInstalled())[0]?.source, copy, JSON.stringify(partial))
  }
  await writeFile(record, JSON.stringify({ kind: 'npm', specifier: '@acme/sample@1.2.0' }))
  assert.deepEqual((await loadInstalled(join(root, 'sample'))).manifest.source, { kind: 'npm', specifier: '@acme/sample@1.2.0' })
})

test('a copy from npm records the version and integrity npm packed, and keeps them when the record is read back', async (t) => {
  assert.deepEqual(
    npmPackResult(JSON.stringify([{ filename: '@acme/sample-1.2.0.tgz', version: '1.2.0', integrity: 'sha512-abc', files: [] }])),
    { tarball: 'acme-sample-1.2.0.tgz', version: '1.2.0', integrity: 'sha512-abc' },
  )
  assert.deepEqual(npmPackResult('npm notice\nacme-sample-1.2.0.tgz\n'), { tarball: 'acme-sample-1.2.0.tgz' }, 'an npm too old for --json')
  assert.deepEqual(npmPackResult(JSON.stringify([{ filename: '../a.tgz', version: ' ', integrity: 7 }])), { tarball: 'a.tgz' })
  const root = await withPluginsRoot(t)
  await install(FIXTURE)
  const record = join(root, 'sample', '.harnessdesk-source.json')
  await writeFile(record, JSON.stringify({ kind: 'npm', specifier: '@acme/sample@^1', version: '1.2.0', integrity: 'sha512-abc', extra: 'dropped' }))
  assert.deepEqual((await listInstalled())[0]?.source, { kind: 'npm', specifier: '@acme/sample@^1', version: '1.2.0', integrity: 'sha512-abc' })
  await writeFile(record, JSON.stringify({ kind: 'npm', specifier: '@acme/sample@^1', version: '', integrity: 5 }))
  assert.deepEqual((await listInstalled())[0]?.source, { kind: 'npm', specifier: '@acme/sample@^1' })
})

test('an install from a folder records its real path, which only the reload door reads', async (t) => {
  const root = await withPluginsRoot(t)
  const work = await mkdtemp(join(tmpdir(), 'harnessdesk-source-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  await cp(FIXTURE, join(work, 'plugin'), { recursive: true })
  await symlink(join(work, 'plugin'), join(work, 'named'))
  await install(join(work, 'named'))
  const real = await realpath(join(work, 'plugin'))
  assert.deepEqual(await installedFrom(join(root, 'sample')), { path: join(work, 'named'), real })
  assert.deepEqual((await listInstalled())[0]?.source, { kind: 'local', path: join(work, 'named') }, 'a page shows the path as it was named')
  const record = join(root, 'sample', '.harnessdesk-source.json')
  await writeFile(record, JSON.stringify({ kind: 'local', path: join(work, 'named') }))
  assert.deepEqual(await installedFrom(join(root, 'sample')), { path: join(work, 'named'), real: null }, 'an older record has no real path')
  await writeFile(record, JSON.stringify({ kind: 'local', path: join(work, 'named'), real: 'relative/path' }))
  assert.deepEqual(await installedFrom(join(root, 'sample')), { path: join(work, 'named'), real: null }, 'nor one that is not absolute')
  await writeFile(record, JSON.stringify({ kind: 'npm', specifier: '@acme/sample@1.2.0' }))
  assert.equal(await installedFrom(join(root, 'sample')), null, 'a copy from npm was installed from no folder')
})

test('a folder fingerprint changes with every write, and not with the folder\'s history', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'harnessdesk-fingerprint-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  await cp(FIXTURE, work, { recursive: true })
  const first = await folderFingerprint(work)
  assert.match(first, /^[0-9a-f]{64}$/)
  assert.equal(await folderFingerprint(work), first, 'a folder left alone keeps its fingerprint')
  await mkdir(join(work, '.git'), { recursive: true })
  await writeFile(join(work, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  assert.equal(await folderFingerprint(work), first, 'its .git is not part of it')
  const steps: Array<() => Promise<unknown>> = [
    () => writeFile(join(work, 'notes.txt'), 'one'),
    () => writeFile(join(work, 'notes.txt'), 'one more'),
    () => mkdir(join(work, 'lib')),
    () => symlink('notes.txt', join(work, 'link')),
    () => rm(join(work, 'link')).then(() => symlink('index.js', join(work, 'link'))),
  ]
  const seen = new Set([first])
  for (const step of steps) {
    await step()
    const now = await folderFingerprint(work)
    assert.ok(!seen.has(now), 'each write gives a new fingerprint')
    seen.add(now)
  }
})

test('a record calling an installed plugin built in is not taken', async (t) => {
  // Round 2 of #160: install() never writes `builtin`, and taking it hid the plugin's Uninstall.
  const root = await withPluginsRoot(t)
  await install(FIXTURE)
  await writeFile(join(root, 'sample', '.harnessdesk-source.json'), JSON.stringify({ kind: 'builtin' }))
  const copy = { kind: 'local', path: join(root, 'sample') }
  assert.deepEqual((await listInstalled())[0]?.source, copy)
  assert.deepEqual((await loadInstalled(join(root, 'sample'))).manifest.source, copy)
})
