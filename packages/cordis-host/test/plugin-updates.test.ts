import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { test } from 'node:test'

import { gitSpecifier, type PluginIndexEntry } from '@harnessdesk/protocol'

import {
  ConsentRecord,
  ExtensionKernel,
  MANIFEST_FILENAME,
  checkInstalled,
  checkUpdates,
  consentPath,
  fetchPluginIndex,
  grantChanges,
  install,
  inspect,
  manifestDigest,
  packageDigest,
  parseManifest,
  parsePluginIndex,
  parseTags,
  previousCopy,
  readInstallRecord,
  readInstalledForReview,
  rollback,
  updateReview,
  type SwapFs,
  type UpdateSources,
} from '../src/index.js'

/**
 * Installing from git and the index, checking for updates, and rolling back.
 *
 * The repositories here are real ones made in a scratch folder and fetched
 * over `file://`, so a git install runs the same commands it runs against a
 * forge, with no network. Identities are placeholders.
 */

const run = promisify(execFile)
const FIXTURE = fileURLToPath(new URL('./fixtures/sample-plugin', import.meta.url))

const git = (cwd: string, ...args: string[]): Promise<{ stdout: string }> =>
  run('git', [
    '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'init.defaultBranch=main',
    ...args,
  ], { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } })

const scratch = async (t: { after: (fn: () => unknown) => void }, name: string): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), `harnessdesk-${name}-`))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** Points the installer at a scratch plugins directory for the duration of a test. */
const withPluginsRoot = async (t: { after: (fn: () => unknown) => void }): Promise<string> => {
  const dir = join(await scratch(t, 'plugins'), 'store')
  await mkdir(dir)
  const previous = process.env['HARNESSDESK_PLUGINS']
  process.env['HARNESSDESK_PLUGINS'] = dir
  t.after(() => {
    if (previous === undefined) delete process.env['HARNESSDESK_PLUGINS']
    else process.env['HARNESSDESK_PLUGINS'] = previous
  })
  return dir
}

type Manifest = Record<string, unknown>
const SAMPLE: Manifest = JSON.parse(await readFile(join(FIXTURE, MANIFEST_FILENAME), 'utf8')) as Manifest

/** A repository holding the sample plugin under `plugins/sample`, with a commit and a tag for each manifest given. */
const repository = async (
  t: { after: (fn: () => unknown) => void },
  releases: readonly { readonly tag: string; readonly manifest: Manifest }[],
): Promise<{ readonly url: string; readonly commits: Readonly<Record<string, string>>; readonly dir: string }> => {
  const dir = await scratch(t, 'repo')
  await git(dir, 'init', '--quiet')
  await writeFile(join(dir, 'README.md'), '# Plugins\n')
  const folder = join(dir, 'plugins', 'sample')
  await mkdir(folder, { recursive: true })
  await cp(join(FIXTURE, 'index.js'), join(folder, 'index.js'))
  const commits: Record<string, string> = {}
  for (const { tag, manifest } of releases) {
    await writeFile(join(folder, MANIFEST_FILENAME), `${JSON.stringify(manifest, null, 2)}\n`)
    await git(dir, 'add', '-A')
    await git(dir, 'commit', '--quiet', '--allow-empty', '-m', `Release ${tag}`)
    await git(dir, 'tag', '-a', tag, '-m', tag)
    commits[tag] = (await git(dir, 'rev-parse', 'HEAD')).stdout.trim()
  }
  return { url: pathToFileURL(dir).href, commits, dir }
}

const at = (url: string, ref: string): string => gitSpecifier({ url, ref, directory: 'plugins/sample' })

const V1: Manifest = { ...SAMPLE, version: '1.0.0' }
const V2: Manifest = {
  ...SAMPLE,
  version: '1.1.0',
  permissions: { workspace: { read: true, write: true }, network: { hosts: ['api.example.com'] } },
  requires: { programs: ['ffmpeg'] },
}

/** Every file and link under `dir`, with its bytes or its target: what "byte for byte" compares. */
const snapshot = async (dir: string): Promise<Map<string, string>> => {
  const out = new Map<string, string>()
  const walk = async (here: string, prefix: string): Promise<void> => {
    for (const entry of (await readdir(here, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(here, entry.name)
      const name = `${prefix}${entry.name}`
      if (entry.isSymbolicLink()) out.set(name, `link:${await readlink(path)}`)
      else if (entry.isDirectory()) await walk(path, `${name}/`)
      else out.set(name, (await readFile(path)).toString('base64'))
    }
  }
  await walk(dir, '')
  return out
}

const staged = async (root: string): Promise<string[]> => readdir(join(root, '.staging')).catch(() => [])

// -------------------------------------------------------------- git source

test('a plugin installs from a git tag and a folder inside the repository, and records the commit it read', async (t) => {
  const root = await withPluginsRoot(t)
  const repo = await repository(t, [{ tag: 'v1.0.0', manifest: V1 }])

  const installed = await install(at(repo.url, 'v1.0.0'))

  assert.deepEqual(installed.source, { kind: 'git', url: repo.url, ref: 'v1.0.0', commit: repo.commits['v1.0.0'], directory: 'plugins/sample' })
  const target = join(root, 'sample')
  assert.deepEqual(JSON.parse(await readFile(join(target, '.harnessdesk-source.json'), 'utf8')), installed.source)
  // Only the plugin's folder: nothing else of the repository, and no .git.
  assert.deepEqual((await readdir(target)).sort(), ['.harnessdesk-install.json', '.harnessdesk-source.json', 'harnessdesk.plugin.json', 'index.js'])
  // The digest recorded is the installed copy's own, which the records beside it do not change.
  const record = await readInstallRecord('sample')
  assert.equal(record.digest, await packageDigest(target))
  assert.equal(record.previous, undefined)
  assert.deepEqual(await staged(root), [])
})

test('a git install at the same commit installs the same bytes', async (t) => {
  await withPluginsRoot(t)
  const repo = await repository(t, [{ tag: 'v1.0.0', manifest: V1 }])
  const byTag = await inspect(at(repo.url, 'v1.0.0'))
  const byCommit = await inspect(at(repo.url, repo.commits['v1.0.0']!))
  assert.equal(byTag.packageDigest, byCommit.packageDigest)
  assert.equal(byTag.manifestDigest, byCommit.manifestDigest)
  await rm(byTag.directory, { recursive: true, force: true })
  await rm(byCommit.directory, { recursive: true, force: true })
})

test('a branch is not installed from git, and a refused fetch leaves nothing behind', async (t) => {
  const root = await withPluginsRoot(t)
  const repo = await repository(t, [{ tag: 'v1.0.0', manifest: V1 }])
  await assert.rejects(install(at(repo.url, 'main')), /has no tag main.*a branch moves/)
  await assert.rejects(install(gitSpecifier({ url: repo.url, ref: 'v1.0.0', directory: 'plugins/missing' })), /plugins\/missing is not a folder/)
  await assert.rejects(install(`git+${repo.url}#abc1234:plugins/sample`), /full commit/)
  await assert.rejects(install(`git+https://jane:secret@example.com/acme/plugins.git#v1.0.0`), /Leave the user name and password out/)
  assert.deepEqual((await readdir(root)).filter((name) => name !== '.staging'), [])
  assert.deepEqual(await staged(root), [])
})

test('tag listings read annotated tags by the commit they name', () => {
  const tag = 'a'.repeat(40), commit = 'b'.repeat(40), light = 'c'.repeat(40)
  const tags = parseTags(`${tag}\trefs/tags/v1.0.0\n${commit}\trefs/tags/v1.0.0^{}\n${light}\trefs/tags/v0.9.0\nnot-a-line\n`)
  assert.equal(tags.get('v1.0.0'), commit)
  assert.equal(tags.get('v0.9.0'), light)
  assert.equal(tags.size, 2)
})

// -------------------------------------------------------------- update check

test('an update check finds a newer tag of a git install, and the review shows only what its grants change', async (t) => {
  const root = await withPluginsRoot(t)
  const repo = await repository(t, [{ tag: 'v1.0.0', manifest: V1 }, { tag: 'v1.1.0', manifest: V2 }, { tag: 'docs-2', manifest: V2 }])
  await install(at(repo.url, 'v1.0.0'))
  await new ConsentRecord(consentPath(root)).record('sample', manifestDigest(await readFile(join(root, 'sample', MANIFEST_FILENAME))))

  const [update] = await checkInstalled(['sample'], null)
  assert.deepEqual(update, {
    pluginId: 'sample',
    installed: { version: '1.0.0', commit: repo.commits['v1.0.0'] },
    available: { version: '1.1.0', commit: repo.commits['v1.1.0'], specifier: at(repo.url, 'v1.1.0') },
  })

  const next = await inspect(update!.available!.specifier)
  t.after(() => rm(next.directory, { recursive: true, force: true }))
  const installed = await readInstalledForReview('sample')
  const review = updateReview(installed!, { manifest: next.manifest, bytes: await readFile(join(next.directory, MANIFEST_FILENAME)) })
  assert.deepEqual(review.from, { version: '1.0.0', commit: repo.commits['v1.0.0'] })
  // What stayed the same (reading the workspace) is not shown again.
  assert.deepEqual(review.changes.map(({ area, change }) => `${area}:${change}`).sort(), [
    'permission:added', 'permission:added', 'requirement:added',
  ])
  assert.ok(review.changes.some((change) => change.line.includes('api.example.com')))
  assert.ok(review.changes.some((change) => change.line === 'Needs ffmpeg on this computer'))
  assert.equal(review.apiStep, undefined)
})

test('update review shows the shell grant when the installed manifest added it after consent', async (t) => {
  const root = await withPluginsRoot(t)
  const source = await scratch(t, 'review-source')
  await cp(FIXTURE, source, { recursive: true })
  await install(source)
  const installedManifest = join(root, 'sample', MANIFEST_FILENAME)
  const consent = new ConsentRecord(consentPath(root))
  await consent.record('sample', manifestDigest(await readFile(installedManifest)))

  const edited = Buffer.from(JSON.stringify({ ...SAMPLE, permissions: { shell: true } }))
  await writeFile(installedManifest, edited)
  await writeFile(join(source, MANIFEST_FILENAME), edited)
  const next = await inspect(source)

  const review = async () => updateReview((await readInstalledForReview('sample'))!, { manifest: next.manifest, bytes: edited })
  const shellWasShown = (result: Awaited<ReturnType<typeof review>>) =>
    result.changes.some(({ change, line }) => change === 'added' && /Run programs/.test(line))
  assert.ok(shellWasShown(await review()), 'an edited manifest is no baseline')
  await consent.forget('sample')
  assert.ok(shellWasShown(await review()), 'a manifest without consent is no baseline')
})

test('a major plugin API step in an update links to that step’s upgrade guide', () => {
  const source = { kind: 'local' as const, path: '/work/sample' }
  const was = { ...V1, engines: { harnessdesk: '^1.2' } }
  const now = { ...V1, engines: { harnessdesk: '^2.0' } }
  const bytes = (manifest: Manifest): Uint8Array => Buffer.from(JSON.stringify(manifest))
  const review = updateReview(
    { manifest: { id: 'sample', name: 'Sample plugin' }, bytes: bytes(was), source },
    { manifest: { id: 'sample', name: 'Sample plugin' }, bytes: bytes(now) },
  )
  assert.equal(review.apiStep?.from, 1)
  assert.equal(review.apiStep?.to, 2)
  assert.match(review.apiStep!.guide, /docs\/plugin-api\/upgrades\/2\.0\.0\.md$/)
})

test('a grant change names actions, proposals and requirements one by one, and an unchanged manifest names none', () => {
  const action = { id: 'publish', sentence: 'Publish the build', undoable: false }
  const was = { id: 'sample', name: 'Sample', actions: [action], proposedApi: ['jobs'] }
  const now = {
    id: 'sample', name: 'Sample',
    actions: [{ ...action, undoable: true }, { id: 'notify', sentence: 'Post to the team channel' }],
    proposedApi: ['screens'],
  }
  const raw = (manifest: Manifest): Uint8Array => Buffer.from(JSON.stringify(manifest))
  const changes = grantChanges(
    { manifest: was as never, bytes: raw({ ...was, requires: { os: ['darwin'] } }) },
    { manifest: now as never, bytes: raw({ ...now, requires: { os: ['darwin', 'linux'] } }) },
  )
  assert.deepEqual(changes, [
    { area: 'action', change: 'changed', line: 'Publish the build', note: 'It can now be undone', step: { id: 'publish', was: 'ask', now: 'ask' } },
    { area: 'action', change: 'added', line: 'Post to the team channel', step: { id: 'notify', now: 'ask' } },
    { area: 'proposal', change: 'added', line: 'Uses the proposed API screens' },
    { area: 'proposal', change: 'removed', line: 'Uses the proposed API jobs' },
    { area: 'requirement', change: 'changed', line: 'Runs only on Linux, macOS', was: 'Runs only on macOS' },
  ])
  assert.deepEqual(grantChanges({ manifest: was as never, bytes: raw(was) }, { manifest: was as never, bytes: raw(was) }), [])
})

test('a step whose default changes only in effect is a change, and one the host holds as before is none', () => {
  const step = { id: 'upload', sentence: 'Upload the build', undoable: true, default: 'act', fromNowOn: false }
  const steps = (...actions: object[]) => ({ manifest: { id: 'sample', name: 'Sample', actions } as never, bytes: Buffer.from('{}') })
  const changes = (was: object[], now: object[]) => grantChanges(steps(...was), steps(...now))
  // Act with no lasting yes allowed is held to Ask, so allowing one is what makes the step start by itself.
  assert.deepEqual(changes([step], [{ ...step, fromNowOn: true }]), [
    { area: 'action', change: 'changed', line: 'Upload the build', note: 'It now offers From now on', step: { id: 'upload', was: 'ask', now: 'act' } },
  ])
  // A public step that cannot be undone is asked about whatever it declares: nothing changes for the person.
  const release = { id: 'release', sentence: 'Release the build', undoable: false }
  assert.deepEqual(changes([release], [{ ...release, default: 'act', fromNowOn: true }]), [])
  assert.deepEqual(changes([{ ...step, fromNowOn: true }], []), [{ area: 'action', change: 'removed', line: 'Upload the build', step: { id: 'upload', was: 'act' } }])
})

test('an update check asks npm for the newest version, and a source that does not answer says why without stopping the rest', async () => {
  const sources: UpdateSources = {
    npmLatest: async (name) => (name === '@acme/broken' ? Promise.reject(new Error('npm view failed: E404\nmore')) : '2.1.0'),
    gitTags: async () => new Map(),
  }
  const updates = await checkUpdates([
    { id: 'studio', version: '2.0.0', source: { kind: 'npm', specifier: '@acme/studio@2.0.0', version: '2.0.0' } },
    { id: 'current', version: '2.1.0', source: { kind: 'npm', specifier: 'current-plugin', version: '2.1.0' } },
    { id: 'broken', version: '1.0.0', source: { kind: 'npm', specifier: '@acme/broken' } },
    { id: 'folder', version: '1.0.0', source: { kind: 'local', path: '/work/folder' } },
  ], null, sources)
  assert.deepEqual(updates, [
    { pluginId: 'studio', installed: { version: '2.0.0' }, available: { version: '2.1.0', specifier: '@acme/studio@2.1.0' } },
    { pluginId: 'current', installed: { version: '2.1.0' } },
    { pluginId: 'broken', installed: { version: '1.0.0' }, problem: 'npm view failed: E404' },
  ])
})

test('a specifier that takes a package from elsewhere is not looked up by the name in front of it', async () => {
  const looked: string[] = []
  const elsewhere = ['word-count@npm:other-count@1.0.0', 'word-count@word-count-2.0.0.tgz', 'word-count@../word-count', 'word-count@file:../word-count', 'word-count.tgz'] // package names, not addresses: hd-secrets-ok
  const found = await checkUpdates(elsewhere.map((specifier, at) => ({ id: `p${at}`, version: '1.0.0', source: { kind: 'npm' as const, specifier } })), null, {
    npmLatest: async (name) => { looked.push(name); return '9.0.0' },
    gitTags: async () => new Map(),
  })
  assert.deepEqual(looked, [])
  for (const [at, one] of found.entries()) {
    assert.equal(one.available, undefined, elsewhere[at] ?? '')
    assert.match(one.problem ?? '', /names no package in the registry/)
  }
})

test('an update check of a git install notices a tag that moved to another commit', async () => {
  const installed = 'a'.repeat(40), moved = 'b'.repeat(40)
  const source = { kind: 'git' as const, url: 'https://example.com/acme/plugins.git', ref: 'v1.0.0', commit: installed }
  const [update] = await checkUpdates([{ id: 'sample', version: '1.0.0', source }], null, {
    npmLatest: async () => null,
    gitTags: async () => new Map([['v1.0.0', moved], ['release-9', moved]]),
  })
  assert.equal(update?.available?.moved, true)
  assert.equal(update?.available?.commit, moved)
  assert.equal(update?.available?.specifier, 'git+https://example.com/acme/plugins.git#v1.0.0')
})

// -------------------------------------------------------------- a refused update and rollback

test('a refused update leaves the installed copy exactly as it was', async (t) => {
  const root = await withPluginsRoot(t)
  const repo = await repository(t, [{ tag: 'v1.0.0', manifest: V1 }, { tag: 'v1.1.0', manifest: V2 }])
  await install(at(repo.url, 'v1.0.0'))
  const before = await snapshot(root)

  // Shown one manifest, offered another: refused before anything moves.
  await assert.rejects(
    install(at(repo.url, 'v1.1.0'), manifestDigest(Buffer.from('{}')), { gitCommit: repo.commits['v1.1.0']! }),
    /changed after it was shown to you/,
  )
  // Held to a digest it does not have: the one shown, or the one an index lists.
  const other = `sha256:${'0'.repeat(64)}`
  await assert.rejects(install(at(repo.url, 'v1.1.0'), undefined, { packageDigest: other }), /not the one you were shown/)
  await assert.rejects(install(at(repo.url, 'v1.1.0'), undefined, { packageDigest: other, index: 'file:///work/plugins.json' }), /digest differs/)

  assert.deepEqual(await snapshot(root), before)
})

test('an update keeps the copy it replaced, and rollback puts it back in one step, both ways', async (t) => {
  const root = await withPluginsRoot(t)
  const repo = await repository(t, [{ tag: 'v1.0.0', manifest: V1 }, { tag: 'v1.1.0', manifest: V2 }])
  await install(at(repo.url, 'v1.0.0'))
  const v1 = await snapshot(join(root, 'sample'))
  const v1Manifest = manifestDigest(await readFile(join(root, 'sample', MANIFEST_FILENAME)))
  await install(at(repo.url, 'v1.1.0'))
  const v2 = await snapshot(join(root, 'sample'))
  const v2Manifest = manifestDigest(await readFile(join(root, 'sample', MANIFEST_FILENAME)))

  assert.deepEqual(await snapshot(previousCopy('sample')), v1)
  assert.deepEqual((await readInstallRecord('sample')).previous, { version: '1.0.0', commit: repo.commits['v1.0.0'] })

  // Not the manifest agreed to for the kept copy: nothing moves.
  await assert.rejects(rollback('sample', v2Manifest), /no longer the one you agreed to/)
  assert.deepEqual(await snapshot(join(root, 'sample')), v2)

  assert.deepEqual(await rollback('sample', v1Manifest), { manifestDigest: v1Manifest })
  assert.deepEqual(await snapshot(join(root, 'sample')), v1)
  assert.deepEqual(await snapshot(previousCopy('sample')), v2)
  // A second rollback undoes the first.
  await rollback('sample', v2Manifest)
  assert.deepEqual(await snapshot(join(root, 'sample')), v2)
  assert.deepEqual(await snapshot(previousCopy('sample')), v1)
  assert.deepEqual(await staged(root), [])
})

test('a rollback that fails part way puts both copies back', async (t) => {
  const root = await withPluginsRoot(t)
  const repo = await repository(t, [{ tag: 'v1.0.0', manifest: V1 }, { tag: 'v1.1.0', manifest: V2 }])
  await install(at(repo.url, 'v1.0.0'))
  const v1Manifest = manifestDigest(await readFile(join(root, 'sample', MANIFEST_FILENAME)))
  await install(at(repo.url, 'v1.1.0'))
  const before = await snapshot(root)
  const { rename } = await import('node:fs/promises')
  const failing: SwapFs = {
    rename: async (from, to) => {
      if (from === previousCopy('sample')) throw new Error('the disk went away')
      await rename(from, to)
    },
  }
  await assert.rejects(rollback('sample', v1Manifest, failing), /the disk went away/)
  assert.deepEqual(await snapshot(root), before)
})

test('a rollback that cannot keep the copy it replaces puts both copies back and fails', async (t) => {
  const root = await withPluginsRoot(t)
  const repo = await repository(t, [{ tag: 'v1.0.0', manifest: V1 }, { tag: 'v1.1.0', manifest: V2 }])
  await install(at(repo.url, 'v1.0.0'))
  const v1Manifest = manifestDigest(await readFile(join(root, 'sample', MANIFEST_FILENAME)))
  await install(at(repo.url, 'v1.1.0'))
  const before = await snapshot(root)
  const { rename } = await import('node:fs/promises')
  let renames = 0
  const failing: SwapFs = {
    rename: async (from, to) => {
      // The third rename keeps the replaced copy.
      if (++renames === 3) throw new Error('the disk went away')
      await rename(from, to)
    },
  }
  await assert.rejects(rollback('sample', v1Manifest, failing), /the disk went away/)
  assert.deepEqual(await snapshot(root), before)
  // Nothing was lost, so the rollback can still happen.
  assert.deepEqual(await rollback('sample', v1Manifest), { manifestDigest: v1Manifest })
})

test('the review of an install names the proposed APIs the plugin uses, and of one that uses none, nothing', async (t) => {
  await withPluginsRoot(t)
  const folder = async (manifest: Manifest): Promise<string> => {
    const dir = await scratch(t, 'proposing')
    await cp(FIXTURE, dir, { recursive: true })
    await writeFile(join(dir, MANIFEST_FILENAME), JSON.stringify(manifest))
    return dir
  }
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  const proposing = await kernel.inspectPlugin(await folder({ ...SAMPLE, proposedApi: ['consent', 'app'] }))
  assert.deepEqual(proposing.proposedApi, ['app', 'consent'])
  const plain = await kernel.inspectPlugin(await folder(SAMPLE))
  assert.equal(plain.proposedApi, undefined)
  assert.equal(plain.secrets, undefined)
  // The secrets it declares come with it, so the host can say which kept ones it would sign with: name, label and kind only.
  const signing = await kernel.inspectPlugin(await folder({
    ...SAMPLE,
    proposedApi: ['secrets'],
    permissions: { network: { hosts: ['api.example.com'] }, secrets: [{ name: 'deploy', label: 'Deploy token', kind: 'bearer', hosts: ['api.example.com'] }] },
  }))
  assert.deepEqual(signing.secrets, [{ name: 'deploy', label: 'Deploy token', kind: 'bearer' }])
})

test('the review of a first install names the steps the plugin declares, with the default the host holds each to', async (t) => {
  await withPluginsRoot(t)
  const dir = await scratch(t, 'stepping')
  await cp(FIXTURE, dir, { recursive: true })
  const actions = [
    { id: 'release', sentence: 'Release {build} to everyone', undoable: false },
    { id: 'upload', sentence: 'Upload {build} for testing', undoable: true, audience: 'private', default: 'act', fromNowOn: true },
    // A public step that cannot be undone never starts at Act, whatever its manifest says.
    { id: 'post', sentence: 'Post {text}', undoable: false, default: 'act', fromNowOn: true },
  ]
  await writeFile(join(dir, MANIFEST_FILENAME), JSON.stringify({ ...SAMPLE, actions }))
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  const shown = await kernel.inspectPlugin(dir)
  assert.deepEqual(shown.actions?.map(({ id, defaultMode }) => [id, defaultMode]), [['release', 'ask'], ['upload', 'act'], ['post', 'ask']])
  // An update that adds them carries the same defaults.
  const next = parseManifest({ ...SAMPLE, actions }, { path: join(dir, MANIFEST_FILENAME), directory: dir, source: { kind: 'local', path: dir } }).manifest
  const changes = grantChanges({ manifest: null, bytes: null }, { manifest: next, bytes: Buffer.from('{}') })
  assert.deepEqual(changes.filter((one) => one.area === 'action').map((one) => one.step), [{ id: 'release', now: 'ask' }, { id: 'upload', now: 'act' }, { id: 'post', now: 'ask' }])
  // A list with one thing the host cannot read is no list, and the review says that rather than that its steps are gone.
  const broken = { ...SAMPLE, actions: [...actions, { ...actions[0], id: 'later', urgent: true }] }
  await writeFile(join(dir, MANIFEST_FILENAME), JSON.stringify(broken))
  const unread = await kernel.inspectPlugin(dir)
  assert.deepEqual([shown.stepsUnread, unread.stepsUnread, unread.actions], [undefined, true, undefined])
  const after = parseManifest(broken, { path: join(dir, MANIFEST_FILENAME), directory: dir, source: { kind: 'local', path: dir } }).manifest
  assert.deepEqual(grantChanges({ manifest: next, bytes: Buffer.from('{}') }, { manifest: after, bytes: Buffer.from('{}') }).filter((one) => one.area === 'action'), [])
})

test('with nothing kept there is nothing to roll back to', async (t) => {
  await withPluginsRoot(t)
  const repo = await repository(t, [{ tag: 'v1.0.0', manifest: V1 }])
  await install(at(repo.url, 'v1.0.0'))
  await assert.rejects(rollback('sample', 'a'.repeat(64)), /no earlier copy/)
  await assert.rejects(rollback('../escape', 'a'.repeat(64)), /not a plugin id/)
})

// -------------------------------------------------------------- a failure in the middle

test('an update that fails while moving into place restores the installed copy and the kept one byte for byte', async (t) => {
  const root = await withPluginsRoot(t)
  const repo = await repository(t, [
    { tag: 'v1.0.0', manifest: V1 },
    { tag: 'v1.1.0', manifest: V2 },
    { tag: 'v1.2.0', manifest: { ...V2, version: '1.2.0' } },
  ])
  await install(at(repo.url, 'v1.0.0'))
  await install(at(repo.url, 'v1.1.0'))
  const before = await snapshot(root)
  assert.ok(before.has('.previous/sample/harnessdesk.plugin.json'))
  const { rename } = await import('node:fs/promises')
  const target = join(root, 'sample')
  for (const step of ['incoming', 'target'] as const) {
    let failed = false
    const failing: SwapFs = {
      rename: async (from, to) => {
        // `incoming`: the new copy cannot take the installed one's place, after the installed one was moved aside.
        // `target`: the installed copy cannot be moved aside, after the kept one was.
        // Once: the renames that put things back then work, as they would after a passing fault.
        if (!failed && (step === 'incoming' ? to === target && !from.startsWith(join(root, '.previous')) : from === target)) {
          failed = true
          throw new Error(`no space left on the disk (${step})`)
        }
        await rename(from, to)
      },
    }
    await assert.rejects(install(at(repo.url, 'v1.2.0'), undefined, { fs: failing }), new RegExp(`no space left on the disk \\(${step}\\)`))
    assert.deepEqual(await snapshot(root), before, `after a failure moving ${step}`)
    assert.deepEqual(await staged(root), [])
  }
})

test('an install that fails while copying leaves the installed copy as it was', async (t) => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('file modes do not refuse a read here')
  const root = await withPluginsRoot(t)
  const source = await scratch(t, 'source')
  await cp(FIXTURE, source, { recursive: true })
  await install(source)
  const before = await snapshot(root)

  await writeFile(join(source, MANIFEST_FILENAME), JSON.stringify({ ...SAMPLE, version: '2.0.0' }))
  const unreadable = join(source, 'data.bin')
  await writeFile(unreadable, 'secret')
  await chmod(unreadable, 0o000)
  t.after(() => chmod(unreadable, 0o644).catch(() => {}))

  await assert.rejects(install(source))
  assert.deepEqual(await snapshot(root), before)
  assert.deepEqual(await staged(root), [])
})

// -------------------------------------------------------------- the index

const digestOf = async (specifier: string): Promise<string> => {
  const inspected = await inspect(specifier)
  await rm(inspected.directory, { recursive: true, force: true })
  return inspected.packageDigest!
}

test('an index lists ids, versions, engines, a source and a digest, and one bad entry refuses the whole index', () => {
  const commit = 'a'.repeat(40)
  const digest = `sha256:${'b'.repeat(64)}`
  const entries = parsePluginIndex(JSON.stringify({
    plugins: [
      { id: 'video-studio', name: 'Video studio', version: '1.2.0', engines: { harnessdesk: '^1.0' }, source: { kind: 'npm', specifier: '@acme/video-studio@1.2.0' }, digest },
      { id: 'release-notes', version: '0.3.0', source: { kind: 'git', url: 'https://example.com/acme/plugins.git', commit, directory: 'release-notes' }, digest },
      { id: 'far-future', version: '9.0.0', engines: { harnessdesk: '^99.0' }, source: { kind: 'npm', specifier: 'far-future@9.0.0' }, digest },
    ],
  }))
  assert.deepEqual(entries[0], {
    id: 'video-studio', name: 'Video studio', version: '1.2.0', engines: { harnessdesk: '^1.0' },
    source: { kind: 'npm', specifier: '@acme/video-studio@1.2.0' }, digest,
  })
  assert.deepEqual(entries[1]?.source, { kind: 'git', url: 'https://example.com/acme/plugins.git', commit, directory: 'release-notes' })
  assert.match(entries[2]?.unavailable ?? '', /^It /)

  const bad = (plugin: Record<string, unknown>): void => {
    assert.throws(() => parsePluginIndex(JSON.stringify({ plugins: [plugin] })))
  }
  bad({ id: 'x', version: '1.0.0', source: { kind: 'npm', specifier: 'x' } })
  bad({ id: 'x', version: '1.0.0', source: { kind: 'npm', specifier: 'x' }, digest: 'md5:abc' })
  bad({ id: 'x', version: '1.0.0', source: { kind: 'git', url: 'https://example.com/a.git', commit: 'main' }, digest })
  bad({ id: 'x', version: '1.0.0', source: { kind: 'git', url: 'ssh://example.com/a.git', commit }, digest })
  bad({ id: 'x', version: '1.0.0', source: { kind: 'tarball', url: 'https://example.com/x.tgz' }, digest })
  bad({ id: '../x', version: '1.0.0', source: { kind: 'npm', specifier: 'x' }, digest })
  bad({ id: 'x', version: '1.0.0', source: { kind: 'npm', specifier: 'x@npm:y@1.0.0' }, digest })
  bad({ id: 'x', version: '1.0.0', source: { kind: 'npm', specifier: 'x@y-1.0.0.tgz' }, digest }) // a package name, not an address: hd-secrets-ok
  assert.throws(() => parsePluginIndex(JSON.stringify({ plugins: [
    { id: 'x', version: '1.0.0', source: { kind: 'npm', specifier: 'x' }, digest },
    { id: 'x', version: '1.0.0', source: { kind: 'npm', specifier: 'x' }, digest },
  ] })), /listed twice/)
  assert.throws(() => parsePluginIndex('not json'))
  assert.throws(() => parsePluginIndex(JSON.stringify({ plugins: 'none' })))
})

for (const [field, limit] of [['name', 80], ['description', 300]] as const) {
  test(`an index refuses an invalid ${field} and says which entry and limit`, () => {
    const plugin = {
      id: 'word-count', version: '1.0.0', source: { kind: 'npm', specifier: 'word-count@1.0.0' },
      digest: `sha256:${'b'.repeat(64)}`,
    }
    const parse = (value: unknown): PluginIndexEntry[] => parsePluginIndex(JSON.stringify({
      plugins: [plugin, { ...plugin, version: '1.1.0', [field]: value }],
    }))

    assert.throws(() => parse('x'.repeat(limit + 1)), {
      name: 'PluginIndexError', message: `Entry 2 (word-count): ${field} must be at most ${limit} characters.`,
    })
    for (const value of ['', '  ', 123, null]) {
      assert.throws(() => parse(value), {
        name: 'PluginIndexError', message: `Entry 2 (word-count): ${field} must be non-empty text of at most ${limit} characters.`,
      })
    }

    const text = 'x'.repeat(limit)
    const [omitted, present] = parse(text)
    assert.equal(omitted?.[field], undefined)
    assert.equal(present?.[field], text)
  })
}

test('an index is read from a file address, and an address it does not take is refused', async (t) => {
  const dir = await scratch(t, 'index')
  const file = join(dir, 'plugins.json')
  await writeFile(file, JSON.stringify({ plugins: [] }))
  assert.deepEqual(await fetchPluginIndex(pathToFileURL(file).href), [])
  await assert.rejects(fetchPluginIndex('http://example.com/plugins.json'))
  await assert.rejects(fetchPluginIndex('https://jane:secret@example.com/plugins.json'))
})

test('an install from the index is held to the digest the index lists', async (t) => {
  const root = await withPluginsRoot(t)
  const repo = await repository(t, [{ tag: 'v1.0.0', manifest: V1 }, { tag: 'v1.1.0', manifest: V2 }])
  const listed: PluginIndexEntry = {
    id: 'sample', version: '1.0.0',
    source: { kind: 'git', url: repo.url, commit: repo.commits['v1.0.0']!, directory: 'plugins/sample' },
    digest: await digestOf(at(repo.url, repo.commits['v1.0.0']!)),
  }
  // The index lists the digest of 1.0.0; the package at 1.1.0 does not have it.
  const wrong = at(repo.url, repo.commits['v1.1.0']!)
  await assert.rejects(inspect(wrong, { packageDigest: listed.digest }), /digest differs, so nothing was installed/)
  await assert.rejects(install(wrong, undefined, { packageDigest: listed.digest, index: 'https://example.com/plugins.json' }), /digest differs/)
  assert.deepEqual((await readdir(root)).filter((name) => name !== '.staging'), [])
  assert.deepEqual(await staged(root), [])

  await install(at(repo.url, repo.commits['v1.0.0']!), undefined, { packageDigest: listed.digest, index: 'https://example.com/plugins.json' })
  const record = await readInstallRecord('sample')
  assert.equal(record.digest, listed.digest)
  assert.equal(record.fromIndex, true)

  // An install from the index checks that index for its updates.
  const [update] = await checkInstalled(['sample'], [listed, { ...listed, version: '1.1.0', digest: `sha256:${'c'.repeat(64)}` }], {
    npmLatest: async () => null,
    gitTags: async () => { throw new Error('the index answers first') },
  })
  assert.equal(update?.available?.specifier, 'index:sample@1.1.0')
})

test('the records an install writes are left out of the package digest', async (t) => {
  const root = await withPluginsRoot(t)
  const digest = await packageDigest(FIXTURE)
  await install(FIXTURE)
  assert.equal(await packageDigest(join(root, 'sample')), digest)
  assert.ok((await lstat(join(root, 'sample', '.harnessdesk-install.json'))).isFile())
})
