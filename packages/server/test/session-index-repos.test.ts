import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rename, rmdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { runtimeId, sessionId } from '@harnessdesk/protocol'
import { SessionIndexRepos } from '../src/session-index-repos.js'
import { SessionIndex, type CachedSessionRepo, type SessionIndexChange } from '../src/session-index.js'
import { readWorkspaceFolder } from '../src/workspace.js'
import { HARDENED_GIT_CONFIG } from '../src/git-hardening.js'

const run = promisify(execFile)
const memoryIndex = () => {
  const values = new Map<string, CachedSessionRepo>()
  return { repo: (cwd: string) => values.get(cwd) ?? null, putRepo: (cwd: string, value: CachedSessionRepo) => { values.set(cwd, value) } }
}

// Fixtures stay in a throwaway folder. No account configuration is read by Git.
const fixture = async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'harnessdesk-index-repos-')))
  const home = join(base, 'home')
  await mkdir(home)
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), HOME: home,
    XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Jane Doe',
    GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Jane Doe', GIT_COMMITTER_EMAIL: 'dev@example.com' }
  const git = async (cwd: string, ...args: string[]) => (await run('git', ['-C', cwd, ...args], { env })).stdout
  const repo = join(base, 'repo')
  await mkdir(repo)
  await git(repo, 'init', '-q', '-b', 'main')
  await git(repo, 'commit', '--allow-empty', '-q', '-m', 'fixture')
  const calls: string[][] = []
  const execute = async (args: readonly string[], supplied: NodeJS.ProcessEnv) => {
    calls.push([...args])
    return (await run('git', [...args], { env: { ...supplied, HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, '.gitconfig') } })).stdout
  }
  return { base, repo, git, calls, execute, env: { HOME: home, XDG_CONFIG_HOME: home } }
}

test('cache misses return before any resolver starts and duplicate reads resolve once', async () => {
  const index = memoryIndex()
  let calls = 0
  const observed: string[] = []
  const repos = new SessionIndexRepos(index, { resolve: async (cwd) => { calls++; return { root: cwd, worktree: false } }, now: () => 42,
    onResolved: (cwd) => { observed.push(cwd) } })
  assert.equal(repos.read('/synthetic/project'), null)
  assert.equal(repos.read('/synthetic/project'), null)
  assert.equal(calls, 0)
  await repos.flush()
  assert.equal(calls, 1)
  assert.deepEqual(repos.read('/synthetic/project'), { root: '/synthetic/project', worktree: false })
  assert.deepEqual(index.repo('/synthetic/project'), { repo: { root: '/synthetic/project', worktree: false }, exists: true, checkedAt: 42 })
  assert.deepEqual(observed, ['/synthetic/project'])
})

test('at most four background resolutions run at once, and flush drains the whole queue', async () => {
  let active = 0
  let maximum = 0
  let calls = 0
  const releases: (() => void)[] = []
  const repos = new SessionIndexRepos(memoryIndex(), { resolve: async () => {
    active++; maximum = Math.max(maximum, active); calls++
    await new Promise<void>((resolve) => releases.push(resolve))
    active--; return null
  } })
  for (let i = 0; i < 11; i++) repos.read(`/synthetic/project-${i}`)
  const flushed = repos.flush()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(calls, 4)
  while (calls < 11 || active > 0) {
    releases.splice(0).forEach((release) => release())
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  await flushed
  assert.equal(maximum, 4)
  assert.equal(calls, 11)
})

test('resolver failures retain no false negative and can be retried on refresh', async () => {
  let calls = 0
  const index = memoryIndex()
  const repos = new SessionIndexRepos(index, { resolve: async () => { calls++; throw new Error('unreadable fixture') } })
  repos.read('/synthetic/unreadable')
  await repos.flush()
  assert.equal(index.repo('/synthetic/unreadable'), null)
  repos.read('/synthetic/unreadable', true)
  await repos.flush()
  assert.equal(calls, 2)
  await repos.close()
})

test('closing drains pending writes and prevents later misses from starting work', async () => {
  const resolved: string[] = []
  const repos = new SessionIndexRepos(memoryIndex(), { resolve: async (cwd) => { resolved.push(cwd); return null } })
  repos.read('/synthetic/pending')
  await repos.close()
  repos.read('/synthetic/later')
  await repos.flush()
  assert.deepEqual(resolved, ['/synthetic/pending'])
})

test('main checkout, subfolders and linked worktrees share a root with one Git process per folder', async () => {
  const f = await fixture()
  const linked = join(f.base, 'linked')
  await f.git(f.repo, 'worktree', 'add', '-q', '-b', 'side', linked)
  const nested = join(f.repo, 'packages')
  const linkedNested = join(linked, 'packages')
  await mkdir(nested); await mkdir(linkedNested)
  const index = memoryIndex()
  const repos = new SessionIndexRepos(index, { execute: f.execute, env: f.env })
  for (const cwd of [f.repo, nested, linked, linkedNested]) assert.equal(repos.read(cwd), null)
  assert.equal(f.calls.length, 0)
  await repos.flush()
  assert.equal(f.calls.length, 4)
  for (const cwd of [f.repo, nested]) assert.deepEqual(repos.read(cwd), { root: f.repo, worktree: false })
  for (const cwd of [linked, linkedNested]) assert.deepEqual(repos.read(cwd), { root: f.repo, worktree: true })
  const second = new SessionIndexRepos(index, { execute: f.execute, env: f.env })
  for (const cwd of [f.repo, nested, linked, linkedNested]) second.read(cwd)
  await second.flush()
  assert.equal(f.calls.length, 4, 'second launch reads stored answers without Git')
})

test('origin identity reads repository config, removes credentials and applies the longest URL rewrite', async () => {
  const f = await fixture()
  await f.git(f.repo, 'remote', 'add', 'origin', 'gh:Acme/Widgets.git')
  await f.git(f.repo, 'config', 'url.https://wrong.acme.dev/.insteadOf', 'gh:')
  await f.git(f.repo, 'config', 'url.https://jane:placeholder@github.com/Acme/.insteadOf', 'gh:Acme/')
  const repos = new SessionIndexRepos(memoryIndex(), { execute: f.execute, env: f.env })
  repos.read(f.repo)
  await repos.flush()
  assert.deepEqual(repos.read(f.repo), { root: f.repo, worktree: false, origin: 'github.com/acme/widgets' })
  assert.equal(f.calls.length, 1)
})

test('origin chooses the first fetch URL when a remote has several URLs', async () => {
  const f = await fixture()
  await f.git(f.repo, 'remote', 'add', 'origin', 'https://github.com/Acme/First.git')
  await f.git(f.repo, 'config', '--add', 'remote.origin.url', 'https://github.com/Acme/Second.git')
  const repos = new SessionIndexRepos(memoryIndex(), { execute: f.execute, env: f.env })
  repos.read(f.repo); await repos.flush()
  assert.equal(repos.read(f.repo)?.origin, 'github.com/acme/first')
})

test('Git-directory conditional includes preserve origin grouping for main and linked checkouts', async () => {
  const f = await fixture()
  const linked = join(f.base, 'linked')
  await f.git(f.repo, 'worktree', 'add', '-q', '-b', 'side', linked)
  await f.git(f.repo, 'remote', 'add', 'origin', 'gh:Acme/Widgets.git')
  const included = join(f.base, 'identity.config')
  const ignored = join(f.base, 'ignored.config')
  await writeFile(included, '[url "https://github.com/"]\n  insteadOf = gh:\n')
  await writeFile(ignored, '[url "https://wrong.acme.dev/"]\n  insteadOf = gh:Acme/\n')
  await writeFile(join(f.env.HOME, '.gitconfig'),
    `[includeIf "gitdir:${f.repo}/"]\n  path = ${included}\n[includeIf "gitdir:${f.base}/other/"]\n  path = ${ignored}\n`)
  for (const cwd of [f.repo, linked]) {
    assert.equal((await f.execute(['-C', cwd, ...HARDENED_GIT_CONFIG, 'remote', 'get-url', 'origin'], f.env)).trim(), 'https://github.com/Acme/Widgets.git')
  }
  f.calls.length = 0
  const repos = new SessionIndexRepos(memoryIndex(), { execute: f.execute, env: f.env })
  repos.read(f.repo); repos.read(linked)
  await repos.flush()
  assert.deepEqual(repos.read(f.repo), { root: f.repo, worktree: false, origin: 'github.com/acme/widgets' })
  assert.deepEqual(repos.read(linked), { root: f.repo, worktree: true, origin: 'github.com/acme/widgets' })
  assert.equal(f.calls.length, 2)
})

test('Git-directory include patterns support relative paths and case-insensitive glob matching', async () => {
  const f = await fixture()
  const configs = join(f.base, 'configs')
  await mkdir(configs)
  const parent = join(f.base, 'conditional.config')
  const origin = join(configs, 'origin.config')
  const rewrite = join(configs, 'rewrite.config')
  await writeFile(origin, '[remote "origin"]\n  url = gh:Acme/Widgets.git\n')
  await writeFile(rewrite, '[url "https://github.com/"]\n  insteadOf = gh:\n')
  await writeFile(parent, '[includeIf "gitdir:./repo/.git"]\n  path = configs/origin.config\n[includeIf "gitdir/i:**/RE?O/.git"]\n  path = configs/rewrite.config\n')
  await f.git(f.repo, 'config', 'include.path', parent)
  assert.equal((await f.execute(['-C', f.repo, ...HARDENED_GIT_CONFIG, 'remote', 'get-url', 'origin'], f.env)).trim(), 'https://github.com/Acme/Widgets.git')
  f.calls.length = 0
  const repos = new SessionIndexRepos(memoryIndex(), { execute: f.execute, env: f.env })
  repos.read(f.repo); await repos.flush()
  assert.equal(repos.read(f.repo)?.origin, 'github.com/acme/widgets')
  assert.equal(f.calls.length, 1)
})

test('repository answers survive closing and reopening SQLite with zero processes on the second launch', async () => {
  const f = await fixture()
  const linked = join(f.base, 'linked')
  const nested = join(f.repo, 'packages')
  await f.git(f.repo, 'worktree', 'add', '-q', '-b', 'side', linked)
  await f.git(f.repo, 'remote', 'add', 'origin', 'https://github.com/Acme/Widgets.git')
  await mkdir(nested)
  const folders = [f.repo, nested, linked, f.base, join(f.base, 'missing')]
  const database = join(f.base, 'state', 'sessions.sqlite')
  let index = new SessionIndex(database)
  let repos = new SessionIndexRepos(index, { execute: f.execute, env: f.env, now: () => 101 })
  for (const cwd of folders) assert.equal(repos.read(cwd), null)
  assert.equal(f.calls.length, 0)
  await repos.close()
  assert.equal(f.calls.length, 4)
  const stored = folders.map((cwd) => index.repo(cwd))
  index.close()
  index = new SessionIndex(database)
  repos = new SessionIndexRepos(index, { execute: f.execute, env: f.env })
  assert.deepEqual(folders.map((cwd) => index.repo(cwd)), stored)
  for (const cwd of folders) repos.read(cwd)
  await repos.close()
  assert.equal(f.calls.length, 4, 'durable positive and negative answers spawn zero on restart')
  index.close()
})

test('missing folders never spawn Git, and non-repositories persist negative answers', async () => {
  const f = await fixture()
  const index = memoryIndex()
  const repos = new SessionIndexRepos(index, { execute: f.execute, env: f.env, now: () => 73 })
  const missing = join(f.base, 'missing')
  repos.read(missing); repos.read(f.base)
  await repos.flush()
  assert.equal(f.calls.length, 1)
  assert.deepEqual(index.repo(missing), { repo: null, exists: false, checkedAt: 73, identity: index.repo(missing)?.identity })
  assert.equal(typeof index.repo(missing)?.identity, 'string')
  assert.deepEqual(index.repo(f.base), { repo: null, exists: true, checkedAt: 73, folder: await readWorkspaceFolder(f.base), identity: index.repo(f.base)?.identity })
  assert.equal(typeof index.repo(f.base)?.identity, 'string')
  const second = new SessionIndexRepos(index, { execute: f.execute, env: f.env })
  second.read(missing); second.read(f.base)
  await second.flush()
  assert.equal(f.calls.length, 1)
})

test('a folder removed while it is being measured is measured again on the next refresh', async () => {
  const f = await fixture()
  const cwd = join(f.repo, 'work')
  await mkdir(cwd)
  const index = memoryIndex()
  let removed = false
  // The folder goes away just after Git answered for it, as a hand
  // `git worktree remove` can land between the probe and the identity.
  const execute = async (args: readonly string[], env: NodeJS.ProcessEnv) => {
    const out = await f.execute(args, env)
    if (!removed) { removed = true; await rename(cwd, join(f.base, 'moved-away')) }
    return out
  }
  const repos = new SessionIndexRepos(index, { execute, env: f.env })
  repos.read(cwd); await repos.flush()
  assert.equal(index.repo(cwd)?.exists, true, 'the first answer was taken while the folder was there')
  repos.read(cwd, true); await repos.flush()
  assert.equal(index.repo(cwd)?.exists, false, 'the refresh saw the removal')
})

test('a cwd replaced by a file is a missing folder and never spawns Git', async () => {
  const f = await fixture()
  const cwd = join(f.base, 'replaced-folder')
  await writeFile(cwd, 'synthetic file\n')
  const index = memoryIndex()
  const repos = new SessionIndexRepos(index, { execute: f.execute, env: f.env, now: () => 79 })
  repos.read(cwd); await repos.flush()
  assert.deepEqual(index.repo(cwd), { repo: null, exists: false, checkedAt: 79, identity: index.repo(cwd)?.identity })
  assert.equal(typeof index.repo(cwd)?.identity, 'string')
  assert.equal(f.calls.length, 0)
})

test('newline paths use separate identity payloads without trimming path whitespace', async () => {
  const f = await fixture()
  const newlineRepo = join(f.base, 'repo\nwith space ')
  await rename(f.repo, newlineRepo)
  const repos = new SessionIndexRepos(memoryIndex(), { execute: f.execute, env: f.env })
  repos.read(newlineRepo)
  await repos.flush()
  assert.deepEqual(repos.read(newlineRepo), { root: newlineRepo, worktree: false })
  assert.equal(f.calls.length, 4, 'one combined query then three unambiguous payloads')
})

test('identity probes carry the hardened config, strip inherited Git authority and disable optional locks', async () => {
  const f = await fixture()
  const hook = join(f.base, 'hook')
  const marker = join(f.base, 'ran')
  await writeFile(hook, `#!/bin/sh\necho ran > '${marker}'\n`, { mode: 0o755 })
  await f.git(f.repo, 'config', 'core.fsmonitor', hook)
  await f.git(f.repo, 'config', 'core.hooksPath', f.base)
  const repos = new SessionIndexRepos(memoryIndex(), { env: { ...f.env, GIT_DIR: join(f.base, 'wrong'), GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.worktree', GIT_CONFIG_VALUE_0: join(f.base, 'wrong') }, execute: async (args, env) => {
    assert.equal(env.GIT_DIR, undefined)
    assert.equal(env.GIT_OPTIONAL_LOCKS, '0')
    assert.deepEqual(Object.keys(env).filter((key) => key.startsWith('GIT_')), ['GIT_OPTIONAL_LOCKS'])
    assert.deepEqual(args.slice(2, 2 + HARDENED_GIT_CONFIG.length), HARDENED_GIT_CONFIG)
    return f.execute(args, env)
  } })
  repos.read(f.repo)
  await repos.flush()
  assert.deepEqual(repos.read(f.repo), { root: f.repo, worktree: false })
  await assert.rejects(readFile(marker), { code: 'ENOENT' })
})

test('submodules and their linked checkouts use the recorded working folder, not .git/modules', async () => {
  const f = await fixture()
  const superRepo = join(f.base, 'super')
  await mkdir(superRepo)
  await f.git(superRepo, 'init', '-q', '-b', 'main')
  await f.git(superRepo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', f.repo, 'vendor/child')
  const inside = join(superRepo, 'vendor', 'child')
  const linked = join(f.base, 'child-linked')
  await f.git(inside, 'worktree', 'add', '-q', '-b', 'side', linked)
  const repos = new SessionIndexRepos(memoryIndex(), { execute: f.execute, env: f.env })
  repos.read(inside); repos.read(linked)
  await repos.flush()
  assert.deepEqual(repos.read(inside), { root: inside, worktree: false })
  assert.deepEqual(repos.read(linked), { root: inside, worktree: true })
  assert.equal(f.calls.length, 2)
})

test('a linked checkout refuses a missing or replaced recorded main folder', async () => {
  const f = await fixture()
  const separate = join(f.base, 'metadata')
  const main = join(f.base, 'main')
  await mkdir(main)
  await f.git(main, 'init', '-q', '-b', 'main', `--separate-git-dir=${separate}`)
  await f.git(main, 'config', 'core.worktree', main)
  await f.git(main, 'commit', '--allow-empty', '-q', '-m', 'fixture')
  const linked = join(f.base, 'linked')
  await f.git(main, 'worktree', 'add', '-q', '-b', 'side', linked)
  await rename(main, join(f.base, 'main-moved'))
  let repos = new SessionIndexRepos(memoryIndex(), { execute: f.execute, env: f.env })
  repos.read(linked); await repos.flush()
  assert.equal(repos.read(linked), null)
  await mkdir(main)
  await f.git(main, 'init', '-q', '-b', 'main')
  repos = new SessionIndexRepos(memoryIndex(), { execute: f.execute, env: f.env })
  repos.read(linked); await repos.flush()
  assert.equal(repos.read(linked), null)
})

test('a new launch revalidates cached config and a missing folder without blocking reads', async () => {
  const f = await fixture()
  await f.git(f.repo, 'remote', 'add', 'origin', 'https://example.com/acme/first.git')
  const index = memoryIndex()
  const first = new SessionIndexRepos(index, { execute: f.execute, env: f.env })
  first.read(f.repo); await first.flush(); await first.close()
  await f.git(f.repo, 'remote', 'set-url', 'origin', 'https://example.com/acme/second.git')
  const second = new SessionIndexRepos(index, { execute: f.execute, env: f.env })
  assert.equal(second.read(f.repo)?.origin, 'example.com/acme/first')
  await second.flush()
  assert.equal(second.read(f.repo)?.origin, 'example.com/acme/second')
  await second.close()
  await rename(f.repo, join(f.base, 'moved'))
  const missing = new SessionIndexRepos(index, { execute: f.execute, env: f.env })
  assert.ok(missing.read(f.repo))
  await missing.flush()
  assert.equal(index.repo(f.repo)?.exists, false)
  assert.equal(missing.read(f.repo), null)
  await missing.close()
})

test('a failed background revalidation retains the last repository answer and retries on a later read', async () => {
  const f = await fixture()
  const index = memoryIndex()
  const first = new SessionIndexRepos(index, { execute: f.execute, env: f.env })
  first.read(f.repo); await first.flush(); await first.close()
  await f.git(f.repo, 'config', 'remote.origin.url', 'https://example.com/acme/changed.git')
  const refresh = new SessionIndexRepos(index, { execute: async () => { throw new Error('Synthetic read failure') }, env: f.env })
  assert.ok(refresh.read(f.repo))
  await refresh.flush()
  assert.deepEqual(refresh.read(f.repo), { root: f.repo, worktree: false })
  await refresh.close()
  const retry = new SessionIndexRepos(index, { execute: f.execute, env: f.env })
  retry.read(f.repo); await retry.flush()
  assert.equal(retry.read(f.repo)?.origin, 'example.com/acme/changed')
  await retry.close()
})

test('a later refresh resolves a retargeted folder from its new canonical identity', async () => {
  const f = await fixture()
  const other = join(f.base, 'other')
  await mkdir(other)
  await f.git(other, 'init', '-q', '-b', 'main')
  const alias = join(f.base, 'alias')
  await symlink(f.repo, alias)
  const index = memoryIndex()
  const repos = new SessionIndexRepos(index, { execute: f.execute, env: f.env })
  repos.read(alias); await repos.flush()
  assert.equal(repos.read(alias)?.root, f.repo)
  // Only remove the synthesized symlink belonging to this fixture.
  await unlink(alias); await symlink(other, alias)
  assert.equal(repos.read(alias, true)?.root, f.repo)
  await repos.flush()
  assert.equal(repos.read(alias)?.root, other)
  assert.equal(f.calls.length, 2)
  await repos.close()
})

test('a lost workspace alias keeps only a verified physical project, including after restart and recent eviction', async () => {
  const f = await fixture()
  const folder = join(f.base, 'alpha'), alias = join(f.base, 'chosen-folder'), db = join(f.base, 'sessions.sqlite')
  await mkdir(folder)
  await symlink(folder, alias, 'junction')
  const runtime = runtimeId('demo'), id = sessionId('note')
  let index = new SessionIndex(db)
  index.upsert({ runtime, id, cwd: alias, createdAt: 1, updatedAt: 1, status: { type: 'idle' } }, { origin: 'desk' })
  const binding = await readWorkspaceFolder(folder)
  let repos = new SessionIndexRepos(index, { savedFolder: () => binding, env: f.env })
  const measure = async () => { repos.read(alias, true); await repos.flush(); return index.get(runtime, id) }
  await measure()
  await repos.close()
  index.close()
  await unlink(alias)
  index = new SessionIndex(db)
  repos = new SessionIndexRepos(index, { env: f.env })
  const missing = await measure()
  assert.equal(missing?.cwd, alias)
  assert.equal(missing?.folderGone, true)
  assert.equal(missing?.availableProjectFolder, folder)
  await rmdir(folder)
  assert.equal((await measure())?.availableProjectFolder, undefined)
  await symlink(f.repo, folder, 'junction')
  assert.equal((await measure())?.availableProjectFolder, undefined, 'a different directory at the old physical path is not this project')
  await unlink(folder)
  await writeFile(folder, 'ordinary file')
  assert.equal((await measure())?.availableProjectFolder, undefined)
  await unlink(folder)
  // This is another existing directory, so filesystem inode reuse cannot make the
  // replacement test pass accidentally.
  const replacement = join(f.base, 'replacement')
  await mkdir(replacement)
  await rename(replacement, folder)
  assert.equal((await measure())?.availableProjectFolder, undefined, 'a new directory does not inherit the captured identity')
  await repos.close()
  index.close()
})

test('an already missing alias needs a saved workspace binding, and adopts a new target only after explicit selection', async () => {
  const f = await fixture(), alias = join(f.base, 'old-link')
  const other = join(f.base, 'other')
  await mkdir(other)
  const index = memoryIndex()
  let saved: Awaited<ReturnType<typeof readWorkspaceFolder>> | undefined
  const repos = new SessionIndexRepos(index, { savedFolder: () => saved, env: f.env })
  const refresh = async () => { repos.read(alias, true); await repos.flush(); return index.repo(alias) }
  assert.equal((await refresh())?.availableProjectFolder, undefined)
  saved = { path: f.repo }
  assert.equal((await refresh())?.availableProjectFolder, undefined, 'a legacy path cannot identify a replacement')
  saved = await readWorkspaceFolder(f.repo)
  assert.equal((await refresh())?.availableProjectFolder, f.repo)
  await symlink(other, alias, 'junction')
  assert.equal((await refresh())?.availableProjectFolder, f.repo)
  saved = await readWorkspaceFolder(other)
  assert.equal((await refresh())?.availableProjectFolder, other)
  await repos.close()
})

test('a missing-folder recovery follows an older in-flight check with a fresh same-folder check', async () => {
  const cwd = '/synthetic/missing-recovery', index = memoryIndex()
  index.putRepo(cwd, { repo: null, exists: false, checkedAt: 1 })
  let calls = 0, release!: () => void, entered!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  const repos = new SessionIndexRepos(index, { resolve: async () => {
    calls++
    if (calls === 1) { entered(); await held }
    return { root: cwd, worktree: false }
  } })
  try {
    repos.read(cwd, true)
    await started
    let finished = false
    const first = repos.refreshMissing(cwd).then(() => { finished = true })
    const second = repos.refreshMissing(cwd)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(finished, false)
    assert.equal(calls, 1)
    release()
    await Promise.all([first, second])
    assert.equal(calls, 2, 'concurrent recoveries share one new check after the old one')
    assert.equal(index.repo(cwd)?.exists, true)
  } finally { release(); await repos.close() }
})

test('a failed missing-folder recovery preserves the measured negative and closes cleanly', async () => {
  const cwd = '/synthetic/failed-recovery', index = memoryIndex()
  const old = { repo: null, exists: false, checkedAt: 1 }
  index.putRepo(cwd, old)
  let calls = 0
  const repos = new SessionIndexRepos(index, { resolve: async () => { calls++; throw new Error('Synthetic failure') } })
  try {
    await repos.refreshMissing(cwd)
    assert.equal(calls, 1)
    assert.deepEqual(index.repo(cwd), old)
  } finally { await repos.close() }
})

test('a close during pending missing-folder recovery drains without starting a later check', async () => {
  const cwd = '/synthetic/closing-recovery', index = memoryIndex()
  index.putRepo(cwd, { repo: null, exists: false, checkedAt: 1 })
  let calls = 0, release!: () => void, entered!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  const repos = new SessionIndexRepos(index, { resolve: async () => { calls++; entered(); await held; return null } })
  try {
    repos.read(cwd, true)
    await started
    const recovery = repos.refreshMissing(cwd)
    const closing = repos.close()
    release()
    await Promise.all([recovery, closing])
    assert.equal(calls, 1)
  } finally { release(); await repos.close() }
})

test('recovery leaves known-present, unknown and other folders untouched', async () => {
  const index = memoryIndex(), present = '/synthetic/present', other = '/synthetic/other'
  const available = { repo: null, exists: true, checkedAt: 1 }
  const missing = { repo: null, exists: false, checkedAt: 2 }
  index.putRepo(present, available); index.putRepo(other, missing)
  let calls = 0
  const repos = new SessionIndexRepos(index, { resolve: async () => { calls++; return null } })
  try {
    await repos.refreshMissing(present)
    await repos.refreshMissing('/synthetic/unknown')
    assert.equal(calls, 0)
    assert.deepEqual(index.repo(present), available)
    assert.deepEqual(index.repo(other), missing)
  } finally { await repos.close() }
})


test('capturing a creation folder publishes no removal before the conversation has a row', async () => {
  const changes: SessionIndexChange[] = []
  const index = new SessionIndex(':memory:', change => changes.push(change))
  const runtime = runtimeId('demo'), id = sessionId('new'), cwd = '/synthetic/project'
  try {
    index.captureFolder(runtime, id, cwd, { path: cwd })
    await Promise.resolve()
    assert.equal(changes.length, 0)
    index.upsert({ runtime, id, cwd, createdAt: 1, updatedAt: 1, status: { type: 'idle' } })
    await Promise.resolve()
    assert.deepEqual(changes.map(change => change.upserted.map(row => row.id)), [[id]])
    assert.deepEqual(changes.flatMap(change => change.removed), [])
    index.captureFolder(runtime, id, cwd, { path: cwd })
    await Promise.resolve()
    assert.equal(changes.length, 1)
  } finally { index.close() }
})

test('two conversations retain their own directory and checkout facts across alias reuse, replacement and restart', async () => {
  const f = await fixture(), alias = join(f.base, 'chosen'), beta = join(f.base, 'beta'), db = join(f.base, 'bindings.sqlite')
  await mkdir(beta)
  await symlink(f.repo, alias, 'junction')
  const runtime = runtimeId('demo'), old = sessionId('original'), later = sessionId('later')
  let index = new SessionIndex(db), repos = new SessionIndexRepos(index, { env: f.env })
  const row = (id: typeof old) => ({ runtime, id, cwd: alias, createdAt: 1, updatedAt: 1, status: { type: 'idle' as const } })
  const capture = async (id: typeof old) => {
    const folder = await readWorkspaceFolder(alias)
    index.captureFolder(runtime, id, alias, folder)
    index.upsert(row(id))
    return folder
  }
  const alpha = await capture(old)
  await unlink(alias); await symlink(beta, alias, 'junction')
  await capture(later)
  const refresh = async () => {
    for (const path of [alias, f.repo, beta]) repos.read(path, true)
    await repos.flush()
  }
  try {
    await refresh()
    assert.equal(index.get(runtime, old)?.repo?.root, f.repo)
    assert.equal(index.get(runtime, old)?.availableProjectFolder, f.repo)
    assert.equal(index.get(runtime, later)?.repo, null)
    assert.equal(index.get(runtime, later)?.availableProjectFolder, beta)
    await unlink(alias)
    await refresh()
    assert.equal(index.repo(alias)?.exists, false)
    assert.deepEqual(index.list().data.map(row => [row.id, row.folderGone]).sort(), [[later, false], [old, false]])
    await repos.close(); index.close()
    index = new SessionIndex(db); repos = new SessionIndexRepos(index, { env: f.env })
    assert.equal(index.get(runtime, old)?.folderGone, false)
    assert.equal(index.get(runtime, later)?.folderGone, false)
    const replacement = join(f.base, 'replacement')
    await mkdir(replacement); await rename(f.repo, join(f.base, 'moved')); await rename(replacement, f.repo)
    await refresh()
    assert.deepEqual(index.folder(runtime, old), { cwd: alias, binding: alpha })
    assert.equal(index.get(runtime, old)?.availableProjectFolder, undefined)
    assert.equal(index.get(runtime, old)?.folderGone, true)
    assert.equal(index.get(runtime, later)?.folderGone, false)
    assert.equal(index.get(runtime, old)?.repo, null)
    assert.equal(index.get(runtime, later)?.availableProjectFolder, beta)
  } finally { await repos.close(); index.close() }
})
