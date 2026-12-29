import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile, access, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import type { AgentRuntime, SessionSummary } from '@harnessdesk/protocol'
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
const ACP_PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))

async function fixture(t: { after(fn: () => Promise<void>): void }, makeRuntime: (home: string) => AgentRuntime = () => new FakeRuntime()) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hd-session-lifecycle-')))
  const repo = join(root, 'repo'), home = join(root, 'home')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  await writeFile(join(repo, 'tracked.txt'), 'original\n')
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Synthetic initial commit')
  const state = new StateStore(join(home, 'state.json'))
  const host = new Host({ state, builtinAgents: join(home, 'agents'),
    libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }) })
  const runtime = makeRuntime(home)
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

async function recreateAcpWorktree(t: { after(fn: () => Promise<void>): void }) {
  const { home, host, repo, runtime, tree } = await fixture(t, home => new AcpRuntime({
    id: 'fixture-acp', name: 'Fixture ACP', command: process.execPath, args: [ACP_PEER],
    env: { FAKE_ACP_STORE: join(home, 'acp.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_OPENS: join(home, 'acp-opens.jsonl') },
  }))
  const empty = join(tree.path, 'empty-working-folder')
  await mkdir(empty)
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: empty } })
  const pointer = { runtime: runtime.info.id, sessionId: session.id }
  await rowOf(host, pointer, row => row.worktree?.state === 'present')
  git(repo, 'worktree', 'remove', tree.path)
  await rowOf(host, pointer, row => row.folderGone === true)
  const restored = await host.call('session/restoreWorktree', pointer)
  assert.equal(restored.cwd, tree.path)
  assert.equal(await exists(restored.cwd), true)
  const loadedFolders = async () => (await readFile(join(home, 'acp-opens.jsonl'), 'utf8')).trim().split('\n')
    .map(line => JSON.parse(line))
    .filter(open => open.method === 'session/load' && open.sessionId === session.id)
    .map(open => open.cwd)
  return { host, repo, tree, pointer, loadedFolders }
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

  test('its row says when the branch is gone too, once the conversation is read', async t => {
    const { host, repo, tree, pointer } = await fixture(t)
    const read = async () => {
      await host.call('session/read', pointer)
      return (await rowOf(host, pointer, () => true)).worktree
    }
    git(repo, 'worktree', 'remove', tree.path)
    await rowOf(host, pointer, one => one.folderGone === true)
    assert.equal((await read())?.branchGone, undefined)
    git(repo, 'branch', '-D', tree.branch!)
    assert.equal((await read())?.branchGone, true)
    git(repo, 'branch', tree.branch!)
    assert.equal((await read())?.branchGone, undefined)
  })

  test('Recreate says that something else stands where the worktree was, and leaves it', async t => {
    const { host, repo, tree, pointer } = await fixture(t)
    const message = `The worktree cannot be recreated, because something else stands at ${tree.path}. Move it, then try again.`
    git(repo, 'worktree', 'remove', tree.path)
    await writeFile(tree.path, 'an ordinary file\n')
    await assert.rejects(host.call('session/restoreWorktree', pointer), { message })
    assert.equal(await readFile(tree.path, 'utf8'), 'an ordinary file\n')
    await rm(tree.path)
    await mkdir(tree.path)
    await writeFile(join(tree.path, 'notes.txt'), 'someone else’s\n')
    await assert.rejects(host.call('session/restoreWorktree', pointer), { message })
    assert.equal(await readFile(join(tree.path, 'notes.txt'), 'utf8'), 'someone else’s\n')
    await rm(tree.path, { recursive: true })
    assert.equal((await host.call('session/restoreWorktree', pointer)).cwd, tree.path)
  })

  test('Recreate reopens ACP in the worktree root when the old subfolder is gone', async t => {
    const { host, repo, tree, pointer, loadedFolders } = await recreateAcpWorktree(t)
    await assert.rejects(host.call('session/resume', { ...pointer, options: { cwd: repo } }), /folder no longer exists/)
    const resumed = await host.call('session/resume', { ...pointer, options: { cwd: tree.path } })
    assert.equal(resumed.settings?.cwd, tree.path)
    assert.equal((await rowOf(host, pointer, row => row.cwd === tree.path && row.folderGone !== true)).cwd, tree.path)
    await host.call('session/close', pointer)
    const reopened = await host.call('session/resume', pointer)
    assert.equal(reopened.settings?.cwd, tree.path)
    await host.call('session/close', pointer)
    git(tree.path, 'switch', '-c', 'synthetic-follow-up')
    const switched = await host.call('session/resume', pointer)
    assert.equal(switched.settings?.cwd, tree.path)
    assert.deepEqual(await loadedFolders(), [tree.path, tree.path, tree.path])
  })

  test('reopens a recreated checkout with a recorded alias for its parent', async t => {
    const { root, home, host, repo, tree, pointer } = await fixture(t)
    await host.call('session/close', pointer)
    const alias = join(root, 'saved-worktrees')
    await symlink(dirname(tree.path), alias, 'junction')
    const saved = join(alias, basename(tree.path))
    const db = new DatabaseSync(join(home, 'sessions.sqlite'))
    try {
      db.prepare('UPDATE sessions SET cwd=?,worktree_path=? WHERE runtime=? AND id=?').run(saved, saved, pointer.runtime, pointer.sessionId)
      db.prepare('UPDATE session_folders SET cwd=? WHERE runtime=? AND id=?').run(saved, pointer.runtime, pointer.sessionId)
      db.prepare('UPDATE session_worktrees SET path=? WHERE runtime=? AND id=?').run(saved, pointer.runtime, pointer.sessionId)
    } finally { db.close() }
    git(repo, 'worktree', 'remove', tree.path)
    await host.call('session/restoreWorktree', pointer)
    await host.call('session/resume', pointer)
    assert.equal(await realpath(saved), tree.path)
    await host.call('session/close', pointer)
    git(repo, 'worktree', 'remove', tree.path)
    const other = await new Worktrees(home).create(repo, { name: 'Other task' })
    await symlink(other.path, tree.path, 'junction')
    await assert.rejects(host.call('session/resume', pointer), /managed worktree could not be verified/)
  })

  test('Recreate does not authorize ACP to open a replacement directory at the old worktree path', async t => {
    const { host, tree, pointer, loadedFolders } = await recreateAcpWorktree(t)
    // Remove the files while leaving Git's worktree registration behind.
    await rm(tree.path, { recursive: true })
    // The stale directory in the agent's listing also exists in the replacement.
    await mkdir(join(tree.path, 'empty-working-folder'), { recursive: true })
    await assert.rejects(host.call('session/resume', { ...pointer, options: { cwd: tree.path } }), /managed worktree could not be verified/)
    await assert.rejects(host.call('session/resume', pointer), /managed worktree could not be verified/)
    assert.deepEqual(await loadedFolders(), [])
  })

  test('going back to an archived conversation returns the recreated worktree identity', async t => {
    const { host, tree, pointer } = await fixture(t)
    const initial = await rowOf(host, pointer, row => !!row.folderBinding?.identity)
    await host.call('session/archive', { ...pointer, archived: true })
    // Only shown, it is read where it is: the worktree stays removed, as its archive left it.
    assert.equal((await host.call('session/read', pointer)).keptArchived, true)
    assert.equal(await exists(tree.path), false)
    const first = await host.call('session/read', { ...pointer, reopen: true })
    const reopened = await rowOf(host, pointer, row => row.worktree?.state === 'present')
    assert.ok(reopened.folderBinding?.identity)
    assert.notEqual(reopened.folderBinding.identity, initial.folderBinding?.identity)
    assert.deepEqual(first.folderBinding, reopened.folderBinding)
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

describe('session branches left behind (#2447)', { concurrency: 4 }, () => {
  /** A conversation in its own worktree with one commit on its branch, merged into main or not. */
  async function worked(f: Awaited<ReturnType<typeof fixture>>, name: string, merged: boolean) {
    const made = await f.conversation(name)
    await rowOf(f.host, made.pointer, one => one.worktree?.state === 'present')
    await writeFile(join(made.tree.path, `${made.tree.branch!.split('/')[1]}.txt`), `${name}\n`)
    git(made.tree.path, 'add', '.'); git(made.tree.path, 'commit', '-qm', `Synthetic ${name}`)
    if (merged) git(f.repo, 'merge', '-q', '--no-edit', made.tree.branch!)
    return { ...made, tip: git(made.tree.path, 'rev-parse', 'HEAD') }
  }
  const archive = (f: Awaited<ReturnType<typeof fixture>>, pointer: { runtime: string; sessionId: string }) =>
    f.host.call('session/archive', { ...pointer, archived: true } as never)
  const branchesOf = async (f: Awaited<ReturnType<typeof fixture>>) => {
    await f.host.call('workspace/open', { path: f.repo })
    return f.host.call('worktree/sessionBranches', { root: f.repo })
  }

  test('lists only session branches no worktree has out, and says which main already has', async t => {
    const f = await fixture(t)
    const merged = await worked(f, 'Merged task', true)
    const open = await worked(f, 'Open task', false)
    await archive(f, merged.pointer); await archive(f, open.pointer)
    // A branch the person made, even under the same prefix, is never a session branch.
    git(f.repo, 'branch', 'harnessdesk/made-by-hand'); git(f.repo, 'branch', 'feature/own')
    const listed = await branchesOf(f)
    assert.equal(listed.base, 'main')
    assert.deepEqual(listed.branches.map(branch => [branch.name, branch.merged, branch.tip]).sort(), [
      [merged.tree.branch, true, merged.tip], [open.tree.branch, false, open.tip],
    ].sort())
    // The first conversation's worktree is still there, so its branch is not listed.
    assert.equal(listed.branches.some(branch => branch.name === f.tree.branch), false)
  })

  test('deletes a merged branch as git branch -d would, and refuses in words what it must not delete', async t => {
    const f = await fixture(t)
    const merged = await worked(f, 'Merged task', true)
    const open = await worked(f, 'Open task', false)
    await archive(f, merged.pointer); await archive(f, open.pointer)
    git(f.repo, 'config', `branch.${merged.tree.branch}.remote`, 'origin')
    git(f.repo, 'branch', 'harnessdesk/made-by-hand')
    await branchesOf(f)
    const result = await f.host.call('worktree/deleteSessionBranches', { root: f.repo, branches: [
      { name: merged.tree.branch!, tip: merged.tip },
      { name: open.tree.branch!, tip: open.tip },
      { name: f.tree.branch!, tip: git(f.repo, 'rev-parse', f.tree.branch!) },
      { name: 'harnessdesk/made-by-hand', tip: git(f.repo, 'rev-parse', 'harnessdesk/made-by-hand') },
      { name: 'main', tip: git(f.repo, 'rev-parse', 'main') },
    ] })
    assert.deepEqual(result.deleted, [merged.tree.branch])
    const reasons = new Map(result.refused.map(row => [row.branch, row.reason]))
    assert.match(reasons.get(open.tree.branch!)!, /has commits main does not have/)
    assert.match(reasons.get(f.tree.branch!)!, /is checked out in/)
    assert.match(reasons.get('harnessdesk/made-by-hand')!, /is not a branch a conversation's worktree was cut on/)
    assert.match(reasons.get('main')!, /is not a branch a conversation's worktree was cut on/)
    assert.equal(git(f.repo, 'branch', '--list', merged.tree.branch!), '')
    assert.throws(() => git(f.repo, 'config', '--get', `branch.${merged.tree.branch}.remote`), 'its configuration went with it')
    // The conversation no longer offers to restore from a branch that is gone.
    const row = await rowOf(f.host, merged.pointer, () => true, 'only')
    assert.equal(row.worktree?.branch ?? null, null)
    for (const name of [open.tree.branch!, f.tree.branch!, 'harnessdesk/made-by-hand', 'main']) assert.notEqual(git(f.repo, 'branch', '--list', name), '')
  })

  test('an unmerged branch goes only on the confirmed force, and only at the commit that was shown', async t => {
    const f = await fixture(t)
    const open = await worked(f, 'Open task', false)
    await archive(f, open.pointer)
    await branchesOf(f)
    const moved = await f.host.call('worktree/deleteSessionBranches', { root: f.repo, force: true,
      branches: [{ name: open.tree.branch!, tip: git(f.repo, 'rev-parse', 'main') }] })
    assert.match(moved.refused[0]!.reason, /has moved since the list was read/)
    const forced = await f.host.call('worktree/deleteSessionBranches', { root: f.repo, force: true,
      branches: [{ name: open.tree.branch!, tip: open.tip }] })
    assert.deepEqual(forced, { deleted: [open.tree.branch], refused: [] })
    assert.equal(git(f.repo, 'branch', '--list', open.tree.branch!), '')
  })

  test('the archive setting: keep leaves the worktree, remove keeps the branch, and the third drops a merged branch only', async t => {
    const f = await fixture(t)
    const setMode = (mode: string) => f.host.call('app/state/set', { patch: { archiveWorktree: mode } })

    await setMode('keep')
    const kept = await worked(f, 'Kept task', true)
    await archive(f, kept.pointer)
    assert.equal(await exists(kept.tree.path), true)
    assert.equal((await rowOf(f.host, kept.pointer, () => true, 'only')).worktree?.state, 'present')

    await setMode('remove')
    const removed = await worked(f, 'Removed task', true)
    await archive(f, removed.pointer)
    assert.equal(await exists(removed.tree.path), false)
    assert.notEqual(git(f.repo, 'branch', '--list', removed.tree.branch!), '')

    await setMode('removeAndDeleteMerged')
    const dropped = await worked(f, 'Dropped task', true)
    const unmerged = await worked(f, 'Unmerged task', false)
    await archive(f, dropped.pointer); await archive(f, unmerged.pointer)
    assert.equal(await exists(dropped.tree.path), false)
    assert.equal(git(f.repo, 'branch', '--list', dropped.tree.branch!), '')
    assert.equal(await exists(unmerged.tree.path), false)
    assert.notEqual(git(f.repo, 'branch', '--list', unmerged.tree.branch!), '', 'an unmerged branch always stays')

    // Unarchiving the conversation whose branch went opens it in the main checkout, and says so.
    const back = await f.host.call('session/archive', { ...dropped.pointer, archived: false } as never) as { warning?: string } | null
    assert.ok(back?.warning)
  })

  test('keep: a worktree removed by hand before Archive comes back when the conversation returns', async t => {
    const f = await fixture(t)
    await f.host.call('app/state/set', { patch: { archiveWorktree: 'keep' } })
    const kept = await worked(f, 'Kept task', true)
    git(f.repo, 'worktree', 'remove', kept.tree.path)
    await archive(f, kept.pointer)
    assert.equal((await rowOf(f.host, kept.pointer, () => true, 'only')).worktree?.state, 'removed')
    await f.host.call('session/archive', { ...kept.pointer, archived: false } as never)
    assert.equal(await exists(kept.tree.path), true, 'the return put it back from its branch')
  })

  test('a merged branch another open conversation still uses stays, even when its worktree was removed by hand', async t => {
    const f = await fixture(t)
    await f.host.call('app/state/set', { patch: { archiveWorktree: 'removeAndDeleteMerged' } })
    const first = await worked(f, 'Shared task', true)
    const second = await f.host.call('session/create', { runtime: f.runtime.info.id, options: { cwd: first.tree.path } })
    const other = { runtime: f.runtime.info.id, sessionId: second.id }
    await rowOf(f.host, other, one => one.worktree?.state === 'present')
    git(f.repo, 'worktree', 'remove', first.tree.path)
    await archive(f, first.pointer)
    assert.notEqual(git(f.repo, 'branch', '--list', first.tree.branch!), '', 'the other conversation still needs it to come back')
    assert.equal((await rowOf(f.host, other, () => true)).worktree?.branch, first.tree.branch)
    // Once no open conversation uses it, the setting applies.
    await archive(f, other)
    assert.equal(git(f.repo, 'branch', '--list', first.tree.branch!), '')
  })
})
