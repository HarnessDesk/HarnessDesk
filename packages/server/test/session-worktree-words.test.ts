import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { SessionIndex } from '../src/session-index.js'
import { SessionWorktrees } from '../src/session-worktrees.js'
import { remove } from '../src/worktree.js'
import { HoldFake } from './fixtures/hold-runtime.js'
import { exists, fixture, git } from './fixtures/session-worktree.js'

type Desk = Awaited<ReturnType<typeof fixture>>
/** What stands in a worktree, and what the desk is to find there. */
const HOLDS: readonly (readonly [string, (d: Desk) => Promise<void>, object, { readonly onNoBranch?: boolean }?])[] = [
  ['nothing of its own', async () => {}, { nothingToLose: true }],
  ['uncommitted work', d => writeFile(join(d.tree.path, 'tracked.txt'), 'synthetic work\n'), { uncommitted: true }],
  ['a file Git ignores', d => writeFile(join(d.tree.path, '.env'), 'synthetic value\n'), { files: true }],
  ['a repository inside it', async d => {
    await mkdir(join(d.tree.path, 'ignored', 'nested'), { recursive: true })
    execFileSync('git', ['init', '-q', join(d.tree.path, 'ignored', 'nested')])
    await writeFile(join(d.tree.path, 'ignored', 'nested', 'note.txt'), 'synthetic\n')
  }, { files: true }],
  ['a commit on no branch', async d => {
    git(d.tree.path, 'checkout', '--detach')
    await writeFile(join(d.tree.path, 'tracked.txt'), 'synthetic detached commit\n')
    git(d.tree.path, 'commit', '-qam', 'Keep synthetic detached work')
  }, { commits: true }, { onNoBranch: true }],
  ['no branch, at a commit the main branch has', async d => { git(d.tree.path, 'checkout', '-q', '--detach') }, { nothingToLose: true }, { onNoBranch: true }],
]

/** What the desk tells a window about a conversation's worktree as the conversation is put away. */
describe('what becomes of a worktree, as it is told', { concurrency: 2 }, () => {
  test('Remove answers without looking, and the look that follows says what the folder has', async t => {
    for (const [name, put, holds, how] of HOLDS) await t.test(name, async t => {
      const d = await fixture(t)
      await put(d)
      const answer = await d.host.call('session/remove', { ...d.pointer, removed: true })
      assert.deepEqual(Object.keys(answer).sort(), ['undoUntil', 'worktree'])
      assert.equal(answer.worktree, true)
      assert.deepEqual(await d.host.call('session/worktreeAfterRemove', d.pointer), {
        project: d.repo, branch: how?.onNoBranch ? null : d.tree.branch,
        folder: 'nothingToLose' in holds && !how?.onNoBranch ? 'goes' : 'stays', ...holds,
      })
      assert.equal(await exists(d.tree.path), true)
      assert.equal(git(d.repo, 'rev-parse', d.tree.branch!), d.tree.head)
    })
  })

  // The notice's link asks for that project's list while another folder may be the one open.
  test('the project Remove names still lists the worktree once another folder is open', async t => {
    const { host, pointer, tree, repo, root } = await fixture(t)
    await host.call('workspace/open', { path: repo })
    const elsewhere = join(root, 'elsewhere')
    await mkdir(elsewhere)
    await host.call('workspace/open', { path: elsewhere })
    await writeFile(join(tree.path, 'tracked.txt'), 'synthetic work\n')
    await host.call('session/remove', { ...pointer, removed: true })
    const after = await host.call('session/worktreeAfterRemove', pointer)
    const listed = await host.call('worktree/list', { root: after!.project })
    assert.ok(listed.some(one => one.path === tree.path && one.managed))
  })

  test('Remove says a worktree another conversation works in stays for that', async t => {
    const { host, pointer, tree, runtime } = await fixture(t)
    await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })
    await host.call('session/remove', { ...pointer, removed: true })
    const after = await host.call('session/worktreeAfterRemove', pointer)
    assert.deepEqual([after?.folder, after?.why, after?.nothingToLose], ['stays', 'shared', true])
  })

  test('Remove says nothing of a worktree that is not there, nor for a conversation with none', async t => {
    const { host, pointer, tree, repo, runtime } = await fixture(t)
    const plain = { runtime: runtime.info.id, sessionId: (await host.call('session/create', { runtime: runtime.info.id, options: { cwd: repo } })).id }
    assert.equal((await host.call('session/remove', { ...plain, removed: true })).worktree, undefined)
    assert.equal(await host.call('session/worktreeAfterRemove', plain), null)
    await rm(tree.path, { recursive: true, force: true })
    await host.call('session/remove', { ...pointer, removed: true })
    assert.equal(await host.call('session/worktreeAfterRemove', pointer), null)
  })

  test('the look after Remove is bounded, a terminal that does not answer included', async t => {
    const { host, home, pointer, tree } = await fixture(t)
    await host.call('session/remove', { ...pointer, removed: true })
    const index = new SessionIndex(join(home, 'sessions.sqlite'))
    t.after(async () => index.close())
    const worktrees = new SessionWorktrees(index, home, () => [{ kind: 'terminal' }] as never, () => false, remove, () => false,
      { idle: () => new Promise<boolean>(() => {}), closingTakesFolder: () => false })
    const began = Date.now()
    const after = await worktrees.afterRemove(pointer.runtime, pointer.sessionId)
    assert.ok(Date.now() - began < 6_000)
    assert.deepEqual([after?.folder, after?.branch], ['unknown', tree.branch])
  })

  test('Archive says what it did with each worktree', async t => {
    for (const [name, put, holds, how] of HOLDS) await t.test(name, async t => {
      const d = await fixture(t)
      await put(d)
      const answer = await d.host.call('session/archive', { ...d.pointer, archived: true })
      const goes = 'nothingToLose' in holds && !how?.onNoBranch
      assert.deepEqual(answer?.worktree, goes ? { folder: 'removed', branch: d.tree.branch }
        : { folder: 'stays', branch: how?.onNoBranch ? null : d.tree.branch, ...holds })
      assert.equal(await exists(d.tree.path), !goes)
    })
  })

  test('Archive says that Settings kept the worktree, whatever the setting was before', async t => {
    const { host, pointer, tree } = await fixture(t)
    await host.call('app/state/set', { patch: { archiveWorktree: 'keep' } })
    assert.deepEqual((await host.call('session/archive', { ...pointer, archived: true }))?.worktree,
      { folder: 'stays', branch: tree.branch, why: 'setting' })
    assert.equal(await exists(tree.path), true)
  })

  test('Archive says when the merged branch went with the worktree', async t => {
    const { host, pointer, tree } = await fixture(t)
    await host.call('app/state/set', { patch: { archiveWorktree: 'removeAndDeleteMerged' } })
    assert.deepEqual((await host.call('session/archive', { ...pointer, archived: true }))?.worktree,
      { folder: 'removed', branch: tree.branch, branchDeleted: true })
  })

  test('the desk says where each worktree stands now, and which it knows to be clean', async t => {
    const { host, tree, home } = await fixture(t)
    const asked = { paths: [tree.path, join(home, 'elsewhere')] }
    const none = { clean: [], branched: [], detached: [], tests: [], changed: [] }
    assert.deepEqual(await host.call('session/worktreeFacts', asked), { ...none, branched: [tree.path] })
    const index = new SessionIndex(join(home, 'sessions.sqlite'))
    try { index.setWorktreeWork(tree.path, { clean: tree.head }) } finally { index.close() }
    git(tree.path, 'checkout', '-q', '--detach')
    assert.deepEqual(await host.call('session/worktreeFacts', asked), { ...none, clean: [tree.path], detached: [tree.path] })
  })

  test('a branch checked out in a worktree that began on none is what counts', async t => {
    const { host, tree } = await fixture(t, true)
    git(tree.path, 'checkout', '-q', '-b', 'synthetic-later')
    assert.deepEqual((await host.call('session/worktreeFacts', { paths: [tree.path] })).branched, [tree.path])
  })

  test('a Test checkout is told apart: at its commit it goes, and once it has left it it stays', async t => {
    const { host, repo, runtime } = await fixture(t, false, false, new HoldFake())
    await host.call('workspace/open', { path: repo })
    const start = async () => host.call('session/create', { runtime: runtime.info.id, mode: 'test', commit: git(repo, 'rev-parse', 'HEAD'), options: { cwd: repo } })
    const asIs = await start()
    assert.deepEqual(await host.call('session/worktreeFacts', { paths: [asIs.cwd] }),
      { clean: [], branched: [], detached: [], tests: [asIs.cwd], changed: [] })
    git(asIs.cwd, 'checkout', '-q', '-b', 'synthetic-tried')
    assert.deepEqual(await host.call('session/worktreeFacts', { paths: [asIs.cwd] }),
      { clean: [], branched: [], detached: [], tests: [], changed: [asIs.cwd] })
  })

  test('Archive keeps by the setting, and says so, also while something runs', async t => {
    const { host, pointer, tree } = await fixture(t, false, false, new HoldFake())
    await host.call('app/state/set', { patch: { archiveWorktree: 'keep' } })
    await host.call('turn/send', { ...pointer, input: [{ type: 'text', text: 'Keep working' }] })
    const answer = await host.call('session/archive', { ...pointer, archived: true })
    assert.equal(answer?.runs?.kind, 'working')
    assert.deepEqual(answer?.worktree, { folder: 'stays', branch: tree.branch, why: 'setting' })
  })
})

/** Stands in for a disk that fails once: the first read of a worktree's HEAD. Not inside the suite above, which runs several at once. */
test('a HEAD that could not be read leaves it unknown, not clean', async t => {
  const d = await fixture(t)
  git(d.tree.path, 'checkout', '--detach')
  await writeFile(join(d.tree.path, 'tracked.txt'), 'synthetic detached commit\n')
  git(d.tree.path, 'commit', '-qam', 'Keep synthetic detached work')
  await d.host.call('session/remove', { ...d.pointer, removed: true })
  const read = fs.readFile.bind(fs)
  let failed = false
  t.mock.method(fs, 'readFile', (async (path: Parameters<typeof read>[0], ...rest: unknown[]) => {
    if (!failed && /[\\/]HEAD$/.test(String(path))) { failed = true; throw new Error('synthetic read failure') }
    return read(path, ...rest as [])
  }) as typeof fs.readFile)
  const after = await d.host.call('session/worktreeAfterRemove', d.pointer)
  assert.equal(failed, true)
  assert.equal(after?.nothingToLose, undefined)
  assert.notEqual(after?.folder, 'goes')
})
