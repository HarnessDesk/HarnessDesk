import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cp, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { after as afterAll, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { consentPath } from '@harnessdesk/cordis-host'

import type { SupervisedExtensionHost } from '../src/index.js'
import { Hosts } from './hosts.js'

/**
 * Updates as the host runs them: the update the installer checks for, the
 * review it shows, the consent record that follows an update and a rollback,
 * and an install from the index, which is held to the digest the index lists.
 * Repositories and indexes are scratch files read over `file://`.
 */

const run = promisify(execFile)
const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url))
const hosts = new Hosts()
afterAll(() => hosts.settle())

const git = (cwd: string, ...args: string[]): Promise<{ stdout: string }> =>
  run('git', [
    '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'init.defaultBranch=main',
    ...args,
  ], { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } })

interface Desk {
  readonly host: SupervisedExtensionHost
  readonly dir: string
  readonly store: string
  readonly repo: string
  readonly commits: Readonly<Record<string, string>>
}

const GOOD = JSON.parse(await readFile(join(FIXTURES, 'plugin-good', 'harnessdesk.plugin.json'), 'utf8')) as Record<string, unknown>

/** A host with no plugins, and a repository holding the good plugin at v1.0.0 and at v1.1.0, which asks for more. */
const desk = async (label: string): Promise<Desk> => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-updates-'))
  const repo = join(dir, 'repo')
  await cp(join(FIXTURES, 'plugin-good'), repo, { recursive: true })
  await git(repo, 'init', '--quiet')
  const commits: Record<string, string> = {}
  for (const [tag, manifest] of [
    ['v1.0.0', GOOD],
    ['v1.1.0', { ...GOOD, version: '1.1.0', permissions: { workspace: { read: true } } }],
  ] as const) {
    await writeFile(join(repo, 'harnessdesk.plugin.json'), JSON.stringify(manifest, null, 2))
    await git(repo, 'add', '-A')
    await git(repo, 'commit', '--quiet', '-m', tag)
    await git(repo, 'tag', tag)
    commits[tag] = (await git(repo, 'rev-parse', 'HEAD')).stdout.trim()
  }
  const store = join(dir, 'plugins')
  const host = hosts.make(label, { invokeTimeoutMs: 30_000, env: { HARNESSDESK_PLUGINS: store } })
  await host.loadInstalledPlugins()
  return { host, dir, store, repo: pathToFileURL(repo).href, commits }
}

const cleanup = async (d: Desk): Promise<void> => {
  await d.host.dispose()
  await rm(d.dir, { recursive: true, force: true })
}

const agreed = async (d: Desk): Promise<{ manifest: string; previous?: string } | undefined> => {
  const entry = (JSON.parse(await readFile(consentPath(d.store), 'utf8')) as Record<string, { manifest: string; previous?: string }>)['good']
  return entry && { manifest: entry.manifest, ...(entry.previous !== undefined ? { previous: entry.previous } : {}) }
}

const installed = (d: Desk) => d.host.plugins().find((plugin) => plugin.identity.id === 'good')

const reviewedCommit = (shown: Awaited<ReturnType<SupervisedExtensionHost['inspectPlugin']>>): string => {
  assert.equal(shown.source.kind, 'git')
  return shown.source.commit
}

test('an update found by the check is reviewed as a change of grants, and rollback goes back to what was agreed for the copy before', async () => {
  const d = await desk('update and rollback')
  try {
    const v1 = `git+${d.repo}#v1.0.0`
    const initial = await d.host.inspectPlugin(v1)
    await d.host.installPlugin(v1, initial.manifestDigest, { gitCommit: reviewedCommit(initial) })
    const first = await agreed(d)
    assert.equal(installed(d)?.identity.source.kind, 'git')
    assert.equal(installed(d)?.installed?.previous, undefined)

    const check = await d.host.checkPluginUpdates({ index: null })
    const [update] = check.updates
    assert.equal(update?.available?.version, '1.1.0')
    assert.equal(update?.available?.commit, d.commits['v1.1.0'])

    const shown = await d.host.inspectPlugin(update!.available!.specifier)
    assert.equal(shown.alreadyInstalled, true)
    assert.deepEqual(shown.update?.from, { version: '1.0.0', commit: d.commits['v1.0.0'] })
    assert.deepEqual(shown.update?.changes.map((change) => [change.area, change.change]), [['permission', 'added']])

    await d.host.installPlugin(update!.available!.specifier, shown.manifestDigest, { gitCommit: reviewedCommit(shown) })
    assert.equal(installed(d)?.identity.version, '1.1.0')
    assert.deepEqual(installed(d)?.installed?.previous, { version: '1.0.0', commit: d.commits['v1.0.0'] })
    assert.deepEqual(await agreed(d), { manifest: shown.manifestDigest, previous: first!.manifest })

    await d.host.rollbackPlugin('good')
    assert.equal(installed(d)?.identity.version, '1.0.0')
    assert.equal(installed(d)?.state.type, 'active')
    assert.deepEqual(await agreed(d), { manifest: first!.manifest, previous: shown.manifestDigest })
    assert.deepEqual(installed(d)?.installed?.previous, { version: '1.1.0', commit: d.commits['v1.1.0'] })
  } finally {
    await cleanup(d)
  }
})

test('an update is reviewed against the manifest agreed to: an installed copy edited since gets every grant shown instead', async () => {
  const d = await desk('review baseline')
  try {
    const v1 = `git+${d.repo}#v1.0.0`
    const initial = await d.host.inspectPlugin(v1)
    await d.host.installPlugin(v1, initial.manifestDigest, { gitCommit: reviewedCommit(initial) })
    const v11 = `git+${d.repo}#v1.1.0`

    const reviewed = await d.host.inspectPlugin(v11)
    assert.deepEqual(reviewed.update?.changes.map((change) => [change.area, change.change]), [['permission', 'added']])
    assert.equal('baselineDigest' in reviewed, false, 'the digest the review compared with stays in the host')

    // The installed manifest now asks for what the update adds, so a review against it would list no change.
    await writeFile(
      join(d.store, 'good', 'harnessdesk.plugin.json'),
      JSON.stringify({ ...GOOD, permissions: { workspace: { read: true } } }, null, 2),
    )
    const shown = await d.host.inspectPlugin(v11)
    assert.equal(shown.alreadyInstalled, true)
    assert.equal(shown.update, undefined)
    assert.equal('baselineDigest' in shown, false)
    assert.deepEqual(shown.permissions, reviewed.permissions)
    assert.ok(shown.permissions.length > 0)
  } finally {
    await cleanup(d)
  }
})

test('a package from another place than the installed one says where that one came from, and a new version from the same place does not', async () => {
  const d = await desk('another place')
  try {
    const v1 = `git+${d.repo}#v1.0.0`
    const initial = await d.host.inspectPlugin(v1)
    assert.equal(initial.replaces, undefined, 'nothing is installed yet')
    await d.host.installPlugin(v1, initial.manifestDigest, { gitCommit: reviewedCommit(initial) })
    assert.equal((await d.host.inspectPlugin(`git+${d.repo}#v1.1.0`)).replaces, undefined, 'the same repository and folder')

    // The same manifest from a folder: it asks for nothing new, and is another package all the same.
    const folder = join(d.dir, 'elsewhere')
    await cp(join(FIXTURES, 'plugin-good'), folder, { recursive: true })
    await writeFile(join(folder, 'harnessdesk.plugin.json'), JSON.stringify(GOOD, null, 2))
    const other = await d.host.inspectPlugin(folder)
    assert.deepEqual(other.update?.changes, [])
    assert.deepEqual(other.source, { kind: 'local', path: folder })
    assert.deepEqual(other.replaces, { source: initial.source })

    // Agreed to, it is what a later version is compared with.
    await d.host.installPlugin(folder, other.manifestDigest, { review: other.review })
    assert.equal((await d.host.inspectPlugin(folder)).replaces, undefined)
    assert.deepEqual((await d.host.inspectPlugin(v1)).replaces, { source: { kind: 'local', path: folder } })

    // An installed copy with no record of its source cannot be told to be the same package.
    await rm(join(d.store, 'good', '.harnessdesk-source.json'))
    assert.deepEqual((await d.host.inspectPlugin(folder)).replaces, {})
  } finally { await cleanup(d) }
})

test('a link that leads to another folder than it did at the install is another place', { skip: process.platform === 'win32' }, async () => {
  const d = await desk('through a link')
  try {
    const link = join(d.dir, 'current')
    const lead = async (folder: string): Promise<void> => { await symlink(folder, `${link}.next`); await rename(`${link}.next`, link) }
    const [one, two] = ['one', 'two'].map((name) => join(d.dir, name)) as [string, string]
    for (const folder of [one, two]) {
      await cp(join(FIXTURES, 'plugin-good'), folder, { recursive: true })
      await writeFile(join(folder, 'harnessdesk.plugin.json'), JSON.stringify(GOOD, null, 2))
    }
    await lead(one)
    const install = async (): Promise<unknown> => { const shown = await d.host.inspectPlugin(link); return d.host.installPlugin(link, shown.manifestDigest, { review: shown.review }) }
    await install()
    const before = await d.host.inspectPlugin(link)
    assert.equal(before.replaces, undefined)
    await lead(two)
    // Led there after the review: the same package word for word, and not the place that was shown.
    await assert.rejects(d.host.installPlugin(link, before.manifestDigest, { review: before.review }), /The folder Well-behaved plugin \(good\) would be installed from is not the one you were shown, so nothing was installed\. Read it again before installing\./)
    assert.deepEqual((await d.host.inspectPlugin(link)).replaces, { source: { kind: 'local', path: await realpath(one) } })
    await lead(one)
    assert.equal((await d.host.inspectPlugin(link)).replaces, undefined)
  } finally { await cleanup(d) }
})

test('a package is not put over an installed copy its review did not know of', async () => {
  const d = await desk('replaced meanwhile')
  try {
    const folder = join(d.dir, 'elsewhere')
    await cp(join(FIXTURES, 'plugin-good'), folder, { recursive: true })
    await writeFile(join(folder, 'harnessdesk.plugin.json'), JSON.stringify(GOOD, null, 2))
    const first = await d.host.inspectPlugin(folder)
    assert.equal(first.replaces, undefined, 'nothing is installed yet')

    // Another window installs the same id from somewhere else before the person answers.
    const v1 = `git+${d.repo}#v1.0.0`
    const other = await d.host.inspectPlugin(v1)
    await d.host.installPlugin(v1, other.manifestDigest, { gitCommit: reviewedCommit(other) })
    await assert.rejects(d.host.installPlugin(folder, first.manifestDigest, { review: first.review }), /installed copy of Well-behaved plugin.*changed after this was shown to you, so nothing was installed\. Read it again/)
    assert.equal(d.host.plugins().find((plugin) => plugin.identity.id === 'good')?.identity.source.kind, 'git')

    // Read again it says so, and is installed as shown.
    const again = await d.host.inspectPlugin(folder)
    assert.deepEqual(again.replaces, { source: other.source })
    await d.host.installPlugin(folder, again.manifestDigest, { review: again.review })
    assert.equal(d.host.plugins().find((plugin) => plugin.identity.id === 'good')?.identity.source.kind, 'local')
    // One version after another from the same place needs nothing more than its own review.
    const read = async (version: string) => {
      await writeFile(join(folder, 'harnessdesk.plugin.json'), JSON.stringify({ ...GOOD, version }, null, 2))
      return d.host.inspectPlugin(folder)
    }
    for (const version of ['1.2.0', '1.3.0']) {
      const next = await read(version)
      await d.host.installPlugin(folder, next.manifestDigest, { review: next.review })
    }
    // A review that said what would change from 1.3.0 is not one of a change from 1.5.0, though both come from the same place.
    const early = await read('1.4.0'), later = await read('1.5.0')
    await d.host.installPlugin(folder, later.manifestDigest, { review: later.review })
    assert.equal((await read('1.4.0')).manifestDigest, early.manifestDigest)
    await assert.rejects(d.host.installPlugin(folder, early.manifestDigest, { review: early.review }), /installed copy of Well-behaved plugin.*changed after this was shown to you, so nothing was installed/)
    assert.equal(d.host.plugins().find((plugin) => plugin.identity.id === 'good')?.identity.version, '1.5.0')
  } finally { await cleanup(d) }
})

test('a review the person left without answering is in the way of no later one', async () => {
  const d = await desk('left unanswered')
  try {
    const folder = join(d.dir, 'elsewhere')
    const version = async (at: string) => {
      await cp(join(FIXTURES, 'plugin-good'), folder, { recursive: true })
      await writeFile(join(folder, 'harnessdesk.plugin.json'), JSON.stringify({ ...GOOD, version: at }, null, 2))
      return d.host.inspectPlugin(folder)
    }
    const install = (shown: { readonly manifestDigest: string; readonly review: string }) => d.host.installPlugin(folder, shown.manifestDigest, { review: shown.review })
    const installed = () => d.host.plugins().find((plugin) => plugin.identity.id === 'good')?.identity.version
    await install(await version('1.0.0'))
    // Read and left, then uninstalled: the same package is read again and installed.
    await version('1.0.0')
    await d.host.uninstallPlugin('good')
    await install(await version('1.0.0'))
    assert.equal(installed(), '1.0.0')
    // Read and left, with another version installed in between.
    await version('2.0.0')
    await install(await version('1.5.0'))
    await install(await version('2.0.0'))
    assert.equal(installed(), '2.0.0')
  } finally { await cleanup(d) }
})

test('a desk started since the review still does not put a package over a copy from another place', async () => {
  const d = await desk('restarted meanwhile')
  try {
    const v1 = `git+${d.repo}#v1.0.0`
    const shown = await d.host.inspectPlugin(v1)
    await d.host.installPlugin(v1, shown.manifestDigest, { gitCommit: reviewedCommit(shown) })
    const folder = join(d.dir, 'elsewhere')
    await cp(join(FIXTURES, 'plugin-good'), folder, { recursive: true })
    await writeFile(join(folder, 'harnessdesk.plugin.json'), JSON.stringify(GOOD, null, 2))
    const { manifestDigest } = await d.host.inspectPlugin(folder)
    await d.host.dispose()
    const later = hosts.make('restarted later', { invokeTimeoutMs: 30_000, env: { HARNESSDESK_PLUGINS: d.store } })
    try {
      await later.loadInstalledPlugins()
      await assert.rejects(later.installPlugin(folder, manifestDigest), /Read it again before installing/)
      const read = await later.inspectPlugin(folder)
      await later.installPlugin(folder, read.manifestDigest, { review: read.review })
    } finally { await later.dispose() }
  } finally { await cleanup(d) }
})

test('an install from the index goes through the same review, and a package without the listed digest is refused', async () => {
  const d = await desk('index install')
  try {
    const listed = (await d.host.inspectPlugin(`git+${d.repo}#${d.commits['v1.0.0']}`)).packageDigest
    assert.match(listed ?? '', /^sha256:[0-9a-f]{64}$/)
    const index = join(d.dir, 'plugins.json')
    const entry = (version: string, commit: string, digest: string) =>
      ({ id: 'good', name: 'Well-behaved plugin', version, source: { kind: 'git', url: d.repo, commit }, digest })
    await writeFile(index, JSON.stringify({ plugins: [
      entry('1.0.0', d.commits['v1.0.0']!, listed!),
      // Listed with the 1.0.0 digest, which the package at 1.1.0 does not have.
      entry('1.1.0', d.commits['v1.1.0']!, listed!),
    ] }))
    const url = pathToFileURL(index).href

    const state = await d.host.readPluginIndex(url, true)
    assert.deepEqual(state.entries.map((e) => e.version), ['1.0.0', '1.1.0'])
    assert.equal(state.problem, undefined)

    await assert.rejects(d.host.inspectPlugin('index:good@1.1.0', { index: url }), /digest differs/)
    await assert.rejects(d.host.inspectPlugin('index:good@1.0.0', { index: null }), /No plugin index is set/)
    await assert.rejects(d.host.inspectPlugin('index:good@9.0.0', { index: url }), /does not list good 9\.0\.0/)
    assert.equal(installed(d), undefined)

    const shown = await d.host.inspectPlugin('index:good@1.0.0', { index: url })
    assert.equal(shown.packageDigest, listed)
    await d.host.installPlugin('index:good@1.0.0', shown.manifestDigest, { index: url, gitCommit: reviewedCommit(shown) })
    assert.equal(installed(d)?.installed?.fromIndex, true)
    assert.equal(installed(d)?.installed?.digest, listed)

    // An install from the index checks that index for its updates first.
    const check = await d.host.checkPluginUpdates({ index: url })
    assert.equal(check.updates[0]?.available?.specifier, 'index:good@1.1.0')
    // And the update it offers is refused, with the copy installed left running.
    await assert.rejects(d.host.installPlugin('index:good@1.1.0', shown.manifestDigest, { index: url, gitCommit: d.commits['v1.1.0']! }), /digest differs/)
    assert.equal(installed(d)?.identity.version, '1.0.0')
    assert.equal(installed(d)?.state.type, 'active')
  } finally {
    await cleanup(d)
  }
})

test('an install is held to the package shown even when the commit and manifest match', async () => {
  const d = await desk('moved tag')
  try {
    const v1 = `git+${d.repo}#v1.0.0`
    const shown = await d.host.inspectPlugin(v1)
    assert.match(shown.packageDigest ?? '', /^sha256:[0-9a-f]{64}$/)
    // The tag moves to a commit with the same manifest and different code.
    const repo = fileURLToPath(d.repo)
    await writeFile(join(repo, 'harnessdesk.plugin.json'), JSON.stringify(GOOD, null, 2))
    await writeFile(join(repo, 'index.js'), `${await readFile(join(repo, 'index.js'), 'utf8')}\n// moved\n`)
    await git(repo, 'add', '-A')
    await git(repo, 'commit', '--quiet', '-m', 'moved')
    await git(repo, 'tag', '-f', 'v1.0.0')
    const again = await d.host.inspectPlugin(v1)
    assert.equal(again.manifestDigest, shown.manifestDigest)

    await assert.rejects(
      d.host.installPlugin(v1, shown.manifestDigest, { packageDigest: shown.packageDigest!, gitCommit: reviewedCommit(again) }),
      /package of good changed after it was shown to you/,
    )
    assert.equal(installed(d), undefined)
    // Read again, it installs, and records the commit read.
    await d.host.installPlugin(v1, again.manifestDigest, { packageDigest: again.packageDigest!, gitCommit: reviewedCommit(again) })
    assert.equal(installed(d)?.installed?.digest, again.packageDigest)
  } finally {
    await cleanup(d)
  }
})

test('an install answers a review of the same source: one commit under another name is read again', async () => {
  const d = await desk('one source')
  try {
    // A lasting yes to a step is for a source with its tag, so a review that said it ended there says nothing of the commit alone.
    const byTag = `git+${d.repo}#v1.0.0`, byCommit = `git+${d.repo}#${d.commits['v1.0.0']}`
    const shown = await d.host.inspectPlugin(byTag)
    const yes = { gitCommit: reviewedCommit(shown), packageDigest: shown.packageDigest!, review: shown.review }
    await assert.rejects(d.host.installPlugin(byCommit, shown.manifestDigest, yes), /no longer has the review you answered, so nothing was installed\. Read it again/)
    assert.equal(installed(d), undefined)
    await d.host.installPlugin(byTag, shown.manifestDigest, yes)
    assert.deepEqual(installed(d)?.identity.source, shown.source)
  } finally {
    await cleanup(d)
  }
})

test('a moved tag installs the commit reviewed, even when both commits hold the same package', async () => {
  const d = await desk('reviewed commit')
  try {
    const specifier = `git+${d.repo}#v1.0.0`
    const shown = await d.host.inspectPlugin(specifier)
    assert.equal(shown.source.kind, 'git')
    const options = { gitCommit: shown.source.commit, packageDigest: shown.packageDigest! }
    const repo = fileURLToPath(d.repo)
    const moved = (await git(repo, 'commit-tree', `${shown.source.commit}^{tree}`, '-p', shown.source.commit,
      '-m', 'Move tag without changing the package')).stdout.trim()
    await git(repo, 'tag', '-f', 'v1.0.0', moved)
    const atMovedTag = await d.host.inspectPlugin(specifier)
    assert.equal(atMovedTag.packageDigest, shown.packageDigest)
    assert.equal(atMovedTag.source.kind === 'git' && atMovedTag.source.commit, moved)
    assert.deepEqual((await d.host.inspectPlugin(specifier, { gitCommit: shown.source.commit })).source, shown.source)

    await d.host.installPlugin(specifier, shown.manifestDigest, options)
    assert.deepEqual(installed(d)?.identity.source, shown.source)
    const record = JSON.parse(await readFile(join(d.store, 'good', '.harnessdesk-source.json'), 'utf8'))
    assert.equal(record.commit, shown.source.commit)

    await assert.rejects(d.host.installPlugin(specifier, shown.manifestDigest), /reviewed commit can be used/)
    await assert.rejects(
      d.host.installPlugin(specifier, shown.manifestDigest, { ...options, gitCommit: 'f'.repeat(40) }),
      { message: 'The reviewed commit could not be fetched. Check the repository and review the plugin again.' },
    )
    assert.deepEqual(installed(d)?.identity.source, shown.source)
  } finally {
    await cleanup(d)
  }
})

test('an update check keeps both results when npm answers past the scaled invoke watchdog', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-slow-updates-'))
  const store = join(dir, 'plugins')
  const scale = 0.02
  const host = hosts.make('slow npm updates', {
    invokeTimeoutMs: 30_000 * scale,
    requestTimeoutScale: scale,
    env: { HARNESSDESK_PLUGINS: store, PATH: `${dir}${delimiter}${process.env['PATH'] ?? ''}` },
  })
  t.after(async () => {
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  for (const id of ['slow', 'quick']) {
    const target = join(store, id)
    await cp(join(FIXTURES, 'plugin-good'), target, { recursive: true })
    await writeFile(join(target, 'harnessdesk.plugin.json'), JSON.stringify({ ...GOOD, id, version: '1.0.0' }))
    await writeFile(join(target, '.harnessdesk-source.json'), JSON.stringify({ kind: 'npm', specifier: id, version: '1.0.0' }))
  }
  await writeFile(join(dir, 'npm'), '#!/bin/sh\nif [ "$2" = slow@latest ]; then sleep 0.9; fi\necho \'"1.1.0"\'\n', { mode: 0o755 })
  await host.loadInstalledPlugins()

  const { updates } = await host.checkPluginUpdates({ index: null })
  assert.deepEqual(updates.map(({ pluginId, available }) => [pluginId, available?.version]).sort(), [
    ['quick', '1.1.0'],
    ['slow', '1.1.0'],
  ])
})

test('the copy npm fetches for the install is the one reviewed, by its integrity too', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-npm-source-'))
  const store = join(dir, 'plugins')
  const host = hosts.make('npm source', { invokeTimeoutMs: 30_000, env: { HARNESSDESK_PLUGINS: store, PATH: `${dir}${delimiter}${process.env['PATH'] ?? ''}` } })
  t.after(async () => {
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  await cp(join(FIXTURES, 'plugin-good'), join(dir, 'package'), { recursive: true })
  await run('tar', ['-czf', join(dir, 'good.tgz'), '-C', dir, 'package'])
  // An npm that packs one content each time, and names the archive from the first line left in a list.
  const served = join(dir, 'served')
  await writeFile(join(dir, 'npm'), `#!/bin/sh
for to; do :; done
cp '${dir}/good.tgz' "$to/good.tgz"
printf '[{"filename":"good.tgz","version":"1.0.0","integrity":"%s"}]' "$(head -n 1 '${served}')"
sed 1d '${served}' > '${served}.left' && mv '${served}.left' '${served}'
`, { mode: 0o755 })
  await host.loadInstalledPlugins()
  const serve = (...archives: string[]) => writeFile(served, archives.map((one) => `sha512-${one}\n`).join(''))

  // Shown, read again, and then another archive of the same files: a yes given to that one before would hold again.
  await serve('B', 'B', 'A')
  const shown = await host.inspectPlugin('good')
  assert.deepEqual(shown.source, { kind: 'npm', specifier: 'good', version: '1.0.0', integrity: 'sha512-B' })
  await assert.rejects(host.installPlugin('good', shown.manifestDigest, { review: shown.review }), /not the one you were shown.*Read it again/)
  assert.deepEqual(host.plugins().filter((plugin) => plugin.identity.id === 'good'), [])

  await serve('B', 'B', 'B')
  const again = await host.inspectPlugin('good')
  await host.installPlugin('good', again.manifestDigest, { review: again.review })
  assert.deepEqual(host.plugins().find((plugin) => plugin.identity.id === 'good')?.identity.source, again.source)
})

test('a check for updates reads the index again, so a version it lists since is found', async () => {
  const d = await desk('index refresh')
  try {
    const at = (commit: string) => `git+${d.repo}#${commit}`
    const digest = async (commit: string) => (await d.host.inspectPlugin(at(commit))).packageDigest!
    const entry = async (version: string, commit: string) =>
      ({ id: 'good', version, source: { kind: 'git', url: d.repo, commit }, digest: await digest(commit) })
    const index = join(d.dir, 'plugins.json')
    await writeFile(index, JSON.stringify({ plugins: [await entry('1.0.0', d.commits['v1.0.0']!)] }))
    const url = pathToFileURL(index).href
    const shown = await d.host.inspectPlugin('index:good@1.0.0', { index: url })
    await d.host.installPlugin('index:good@1.0.0', shown.manifestDigest, { index: url, gitCommit: reviewedCommit(shown) })
    assert.equal((await d.host.checkPluginUpdates({ index: url })).updates[0]?.available, undefined)

    await writeFile(index, JSON.stringify({ plugins: [await entry('1.0.0', d.commits['v1.0.0']!), await entry('1.1.0', d.commits['v1.1.0']!)] }))
    const check = await d.host.checkPluginUpdates({ index: url })
    assert.equal(check.updates[0]?.available?.specifier, 'index:good@1.1.0')
    assert.deepEqual((await d.host.readPluginIndex(url)).entries.map((e) => e.version), ['1.0.0', '1.1.0'])
  } finally {
    await cleanup(d)
  }
})

test('an index that does not read says why, and offers nothing', async () => {
  const d = await desk('bad index')
  try {
    const index = join(d.dir, 'plugins.json')
    await writeFile(index, JSON.stringify({ plugins: [{ id: 'good', version: '1.0.0', source: { kind: 'npm', specifier: 'good' } }] }))
    const state = await d.host.readPluginIndex(pathToFileURL(index).href, true)
    assert.deepEqual(state.entries, [])
    assert.match(state.problem ?? '', /digest must be sha256/)
    assert.deepEqual(await d.host.readPluginIndex(null), { url: null, entries: [] })
  } finally {
    await cleanup(d)
  }
})
