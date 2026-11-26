import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import type { SessionSummary } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { Logger } from '../src/log.js'
import { Worktrees } from '../src/worktree.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'

// On macOS /usr/bin/git launches the developer-tool shim for every probe.
if (process.platform === 'darwin') {
  const binary = execFileSync('xcrun', ['--find', 'git'], { encoding: 'utf8' }).trim()
  process.env.PATH = `${dirname(binary)}${delimiter}${process.env.PATH ?? ''}`
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Jane Doe', GIT_AUTHOR_EMAIL: 'dev@example.com',
    GIT_COMMITTER_NAME: 'Jane Doe', GIT_COMMITTER_EMAIL: 'dev@example.com' },
}).trim()
const exists = async (path: string) => access(path).then(() => true, () => false)

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hd-session-lifecycle-')))
  const repo = join(root, 'repo'), home = join(root, 'home')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  await writeFile(join(repo, 'tracked.txt'), 'original\n')
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Synthetic initial commit')
  const state = new StateStore(join(home, 'state.json'))
  const host = new Host({ state, builtinAgents: join(home, 'agents'),
    libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }) })
  const runtime = new FakeRuntime()
  host.register(runtime)
  t.after(async () => { await host.dispose(); await rm(root, { recursive: true, force: true }) })
  await host.start()
  const worktrees = new Worktrees(home)
  const conversation = async (name: string) => {
    const tree = await worktrees.create(repo, { name })
    const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })
    return { tree, pointer: { runtime: runtime.info.id, sessionId: session.id } }
  }
  const { tree, pointer } = await conversation('Synthetic task')
  // The host records a conversation's own worktree just after it starts;
  // every case here removes it later than that, as a person would.
  await rowOf(host, pointer, one => one.worktree?.state === 'present')
  return { root, repo, home, host, runtime, state, tree, pointer, conversation }
}


/** The index measures folders in the background; wait for the row to say what it measured. */
async function rowOf(host: Host, pointer: { runtime: string; sessionId: string }, until: (row: SessionSummary) => boolean, archived?: 'only'): Promise<SessionSummary> {
  for (let i = 0; i < 250; i++) {
    const row = (await host.call('session/index', archived ? { archived } : {})).data.find(one => one.id === pointer.sessionId)
    if (row && until(row)) return row
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('Timed out waiting for the conversation row')
}

describe('a session worktree removed by hand (#2443)', { concurrency: 4 }, () => {
  test('keeps its conversation under the project it came from and names the branch still there', async t => {
    const { host, repo, tree, pointer } = await fixture(t)
    git(repo, 'worktree', 'remove', tree.path)
    const row = await rowOf(host, pointer, one => one.folderGone === true)
    // Measured as gone, the folder no longer answers git; the conversation's
    // own worktree record still knows the repository it was cut from.
    assert.equal(row.repo?.root, repo)
    assert.equal(row.repo?.worktree, true)
    assert.equal(row.worktree?.branch, tree.branch)
  })

  test('reading the conversation does not put the worktree back on its own; Recreate does, from its branch', async t => {
    const { host, repo, tree, pointer } = await fixture(t)
    await writeFile(join(tree.path, 'tracked.txt'), 'committed on the branch\n')
    git(tree.path, 'commit', '-qam', 'Synthetic work on the branch')
    const tip = git(tree.path, 'rev-parse', 'HEAD')
    git(repo, 'worktree', 'remove', tree.path)
    await rowOf(host, pointer, one => one.folderGone === true)
    await host.call('session/read', pointer)
    assert.equal(await exists(tree.path), false, 'a removal the person made is not undone by opening the conversation')

    const restored = await host.call('session/restoreWorktree', pointer)
    assert.equal(restored.cwd, tree.path)
    assert.equal(await exists(tree.path), true)
    assert.equal(git(tree.path, 'branch', '--show-current'), tree.branch)
    assert.equal(git(tree.path, 'rev-parse', 'HEAD'), tip)
    const row = await rowOf(host, pointer, one => one.folderGone === false)
    assert.equal(row.cwd, tree.path)
    assert.equal(row.worktree?.state, 'present')
  })

  test('Recreate refuses, in words, when the branch is gone or the worktree is still there', async t => {
    const { host, repo, tree, pointer } = await fixture(t)
    await assert.rejects(host.call('session/restoreWorktree', pointer), /worktree is already there/)
    git(repo, 'worktree', 'remove', tree.path)
    git(repo, 'branch', '-D', tree.branch!)
    await assert.rejects(host.call('session/restoreWorktree', pointer), new RegExp(`branch ${tree.branch} is gone`))
    assert.equal(await exists(tree.path), false)
  })

  test('Archive after a hand removal lands where Archive alone would: removed, and Unarchive puts it back', async t => {
    const { host, repo, tree, pointer } = await fixture(t)
    git(repo, 'worktree', 'remove', tree.path)
    const archived = await host.call('session/archive', { ...pointer, archived: true })
    assert.equal(archived, null, 'no "worktree stayed" warning for a folder that is already gone')
    const row = await rowOf(host, pointer, () => true, 'only')
    assert.equal(row.worktree?.state, 'removed')
    await host.call('session/archive', { ...pointer, archived: false })
    assert.equal(await exists(tree.path), true)
    assert.equal(git(tree.path, 'branch', '--show-current'), tree.branch)
  })
})
