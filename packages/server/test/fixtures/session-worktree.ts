import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rename, rm, symlink, writeFile, access, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Host } from '../../src/host.js'
import { StateStore } from '../../src/state.js'
import { Logger } from '../../src/log.js'
import { remove, Worktrees } from '../../src/worktree.js'
import { FakeRuntime } from './fake-runtime.js'

/**
 * A desk with one conversation in a worktree of its own, and what the tests of such worktrees do to it.
 */

// On macOS /usr/bin/git launches the developer-tool shim for every probe.
// Use the same installed Git directly in this isolated test process.
if (process.platform === 'darwin') {
  const binary = execFileSync('xcrun', ['--find', 'git'], { encoding: 'utf8' }).trim()
  process.env.PATH = `${dirname(binary)}${delimiter}${process.env.PATH ?? ''}`
}

export const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Jane Doe', GIT_AUTHOR_EMAIL: 'dev@example.com',
    GIT_COMMITTER_NAME: 'Jane Doe', GIT_COMMITTER_EMAIL: 'dev@example.com' },
}).trim()
export const exists = async (path: string) => access(path).then(() => true, () => false)
export async function fixture(t: { after(fn: () => Promise<void>): void }, detached = false, linkedHome = false, runtime = new FakeRuntime(), leadEnabled = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hd-session-trees-')))
  const repo = join(root, 'repo'), home = join(root, 'home')
  if (linkedHome) { await mkdir(join(root, 'data')); await symlink(join(root, 'data'), home, 'junction') }
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  await writeFile(join(repo, 'tracked.txt'), 'original\n')
  await writeFile(join(repo, 'package.json'), '{}\n')
  await writeFile(join(repo, '.gitignore'), '.env\nignored/\nnode_modules/\n')
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Synthetic initial commit')
  const host = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'),
    libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }), ...(leadEnabled ? { leadEnabled } : {}) })
  host.register(runtime)
  // A worktree given up is emptied in the background, and that may still go on: a folder it fills or empties meanwhile takes another try.
  t.after(async () => { await host.dispose(); await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }) })
  await host.start()
  const worktrees = new Worktrees(home)
  const tree = await worktrees.create(repo, { name: 'Synthetic task' })
  if (detached) await detachCommit(tree.path)
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })
  const pointer = { runtime: runtime.info.id, sessionId: session.id }
  return { root, repo, home, host, runtime, worktrees, tree, session, pointer }
}

/** A file in installed packages: with only such files in it, the batch may take a worktree. */
export const PACKAGE = join('node_modules', 'some', 'index.js')
/** Archived when it held an `.env`, so it was kept; by now there are only packages in it. */
export const keepWithPackages = async (host: Host, pointer: { runtime: never; sessionId: never } | Record<string, unknown>, path: string, text = 'synthetic package') => {
  await writeFile(join(path, '.env'), 'synthetic value')
  await host.call('session/archive', { ...pointer, archived: true } as never)
  await rm(join(path, '.env'))
  await mkdir(dirname(join(path, PACKAGE)), { recursive: true })
  await writeFile(join(path, PACKAGE), text)
}

export async function detachCommit(path: string) {
  git(path, 'checkout', '--detach')
  await writeFile(join(path, 'tracked.txt'), 'synthetic detached commit\n')
  git(path, 'commit', '-am', 'Keep synthetic detached work')
}

/** A second conversation, still open, with uncommitted work in its own worktree. */
export async function openNeighbour({ host, worktrees, repo, runtime }: Awaited<ReturnType<typeof fixture>>, dirty = true) {
  const tree = await worktrees.create(repo, { name: 'Neighbour task' })
  if (dirty) await writeFile(join(tree.path, 'unsaved.txt'), 'uncommitted neighbour work\n')
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })
  return { tree, id: session.id, survives: async (at = tree.path) => {
    if (dirty) assert.equal(await readFile(join(at, 'unsaved.txt'), 'utf8'), 'uncommitted neighbour work\n')
    assert.equal(await exists(join(at, 'tracked.txt')), true)
    assert.ok(git(repo, 'worktree', 'list', '--porcelain').split('\n').includes(`branch refs/heads/${tree.branch}`), 'the registration stays')
    assert.equal(git(at, 'branch', '--show-current'), tree.branch)
    assert.ok((await host.call('session/index', {})).data.some(row => row.id === session.id), 'the conversation stays open')
  } }
}

/** Bring it back as the window does it: the question first. */
export const bringBack = async (host: Host, path: string) =>
  host.call('worktree/bringHome', { path, expect: (await host.call('worktree/changes', { path })).stateId! })

/** Moves a worktree out of its saved path, through Git or behind its back. */
export async function moveAside(repo: string, path: string, to: string, by: 'git' | 'hand') {
  if (by === 'git') git(repo, 'worktree', 'move', path, to)
  else await rename(path, to)
}

export const NOT_OURS = 'HarnessDesk cannot confirm that this folder is this conversation’s worktree, so nothing was deleted. To remove a worktree, use Remove in History’s worktree list.'
export const LINKED = 'This path no longer leads to the worktree’s own folder, so nothing was deleted. If a link stands there, delete the link and use Remove again in History’s worktree list.'

/** The way out a refusal names: History's own Remove, on the folder's row. */
export async function removeInHistory(host: Host, repo: string, path: string) {
  await host.call('workspace/open', { path: repo })
  const { stateId } = await host.call('git/worktreeInventory', { root: repo, path })
  await host.call('git/worktreeRemove', { root: repo, path, force: true, expect: stateId })
  assert.equal(await exists(path), false)
}
export const discard = async (host: Host, pointer: { runtime: import('@harnessdesk/protocol').RuntimeId; sessionId: import('@harnessdesk/protocol').SessionId }) => {
  const { stamp } = await host.call('session/worktreePreview', pointer)
  return host.call('session/discardWorktree', { ...pointer, stamp })
}
/** Git's own entry for a worktree, and the file in it that says whose it is. */
export const markOf = async (path: string) => join(resolve(path, (await readFile(join(path, '.git'), 'utf8')).replace('gitdir: ', '').trim()), 'harnessdesk')
export const recordOf = (home: string, id: string) => {
  const db = new DatabaseSync(join(home, 'sessions.sqlite'))
  try { return { ...db.prepare('SELECT branch,state FROM session_worktrees WHERE id=?').get(id) } } finally { db.close() }
}
export const saved = (home: string, sql: string, ...values: string[]) => {
  const db = new DatabaseSync(join(home, 'sessions.sqlite'))
  try { db.prepare(sql).run(...values) } finally { db.close() }
}
