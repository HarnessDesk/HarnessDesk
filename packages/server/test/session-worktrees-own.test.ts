import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, readFile, rename, rm, symlink, writeFile, mkdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { remove } from '../src/worktree.js'
import { SessionWorktrees } from '../src/session-worktrees.js'
import { SessionIndex } from '../src/session-index.js'
import { git, exists, fixture, openNeighbour, bringBack, moveAside, NOT_OURS, removeInHistory, discard, markOf, recordOf, saved } from './fixtures/session-worktree.js'

// Each case owns its repository and desk. Tests with global mocks run after this suite has closed every fixture.
describe('whose worktree a path leads to', { concurrency: 4 }, () => {
  test('another worktree moved to the saved path is never taken for the conversation’s own', async t => {
    for (const verb of ['Discard', 'Bring back'] as const) for (const known of ['folder saved', 'no folder saved', 'opened in a subfolder'] as const) for (const by of ['git', 'hand'] as const) await t.test(`${verb}, ${known}, moved by ${by}`, async t => {
      const fixed = await fixture(t)
      const { host, tree, repo, root, home, runtime } = fixed
      let { pointer } = fixed
      await host.call('storage/kept', {}) // Recorded by now, as an older one is.
      if (known === 'no folder saved') saved(home, 'UPDATE session_folders SET identity=NULL')
      if (known === 'opened in a subfolder') {
        const cwd = join(tree.path, 'ignored')
        await mkdir(cwd)
        const inner = await host.call('session/create', { runtime: runtime.info.id, options: { cwd } })
        await host.call('session/archive', { ...pointer, archived: true })
        // As if the subfolder's conversation were the only one: nothing saved knows the top folder.
        saved(home, 'DELETE FROM session_folders WHERE id=?', pointer.sessionId)
        pointer = { ...pointer, sessionId: inner.id }
      }
      await writeFile(join(tree.path, '.env'), 'kept value')
      if (verb === 'Discard') await host.call('session/archive', { ...pointer, archived: true })
      else await host.call('workspace/open', { path: repo })
      const neighbour = await openNeighbour(fixed, verb === 'Discard')
      const aside = join(root, 'moved-aside')
      await moveAside(repo, tree.path, aside, by)
      await moveAside(repo, neighbour.tree.path, tree.path, by)
      const refused = await (verb === 'Discard' ? discard(host, pointer) : host.call('worktree/bringHome', { path: tree.path }))
        .then(() => null, (error: Error) => error)
      await neighbour.survives(tree.path)
      assert.equal(refused?.message, NOT_OURS)
      assert.equal(await readFile(join(aside, '.env'), 'utf8'), 'kept value')
      if (by === 'git') await removeInHistory(host, repo, aside)
    })
  })

  test('a conversation never signs the mark of a worktree swapped in right after it started', async t => {
    for (const when of ['before it was recorded', 'at once'] as const) await t.test(when, async t => {
      const fixed = await fixture(t)
      const { host, pointer, tree, repo, root, home, worktrees, runtime } = fixed
      const neighbour = await openNeighbour(fixed)
      await host.call('storage/kept', {})
      const late = await worktrees.create(repo, { name: 'Late task' })
      const own = { ...pointer, sessionId: (await host.call('session/create', { runtime: runtime.info.id, options: { cwd: late.path } })).id }
      if (when === 'before it was recorded') {
        await host.call('storage/kept', {})
        saved(home, 'DELETE FROM session_worktrees WHERE id=?', own.sessionId)
        await writeFile(await markOf(late.path), '')
      }
      git(repo, 'worktree', 'move', late.path, join(root, 'moved-aside'))
      git(repo, 'worktree', 'move', neighbour.tree.path, late.path)
      await host.call('session/archive', { ...own, archived: true })
      await host.call('session/archive', { ...own, sessionId: neighbour.id, archived: true })
      await assert.rejects(discard(host, own))
      assert.equal(await readFile(await markOf(late.path), 'utf8'), `${JSON.stringify([own.runtime, neighbour.id])}\n`)
      assert.equal(await readFile(join(late.path, 'unsaved.txt'), 'utf8'), 'uncommitted neighbour work\n')
      assert.equal(await exists(tree.path), true)
    })
  })

  test('archiving again never takes the branch of another worktree moved to the saved path', async t => {
    for (const state of ['archived with changes', 'open and clean', 'open and clean, before this one was recorded'] as const) await t.test(`the other one ${state}`, async t => {
      const fixed = await fixture(t)
      const { host, pointer, tree, repo, root, home } = fixed
      const archive = (sessionId = pointer.sessionId) => host.call('session/archive', { ...pointer, sessionId, archived: true })
      const neighbour = await openNeighbour(fixed, state === 'archived with changes')
      if (state === 'archived with changes') {
        await writeFile(join(tree.path, '.env'), 'kept value')
        await archive(); await archive(neighbour.id)
      }
      git(repo, 'worktree', 'move', tree.path, join(root, 'moved-aside'))
      git(repo, 'worktree', 'move', neighbour.tree.path, tree.path)
      const unrecorded = state === 'open and clean, before this one was recorded'
      await host.call('storage/kept', {}) // Both are recorded by now.
      if (unrecorded) saved(home, 'DELETE FROM session_worktrees WHERE id=?', pointer.sessionId)
      assert.match((await archive())?.warning ?? '', /session’s worktree was kept/)
      assert.equal(recordOf(home, pointer.sessionId)['branch'], unrecorded ? undefined : tree.branch)
      const refused = await discard(host, pointer).then(() => null, (error: Error) => error)
      assert.equal(await exists(join(tree.path, state === 'archived with changes' ? 'unsaved.txt' : 'tracked.txt')), true)
      assert.equal(git(tree.path, 'branch', '--show-current'), neighbour.tree.branch)
      assert.equal(refused?.message, unrecorded ? 'That conversation has no kept worktree.' : NOT_OURS)
    })
  })

  test('only Git’s own entry for the worktree counts, whatever else stands at the path', async t => {
    for (const what of ['the same name in another repository', 'a copy of the worktree', 'a .git that is a link', 'no .git', 'a Git entry that cannot be read'] as const) await t.test(what, async t => {
      const { host, pointer, tree, repo, root } = await fixture(t)
      await writeFile(join(tree.path, '.env'), 'kept value')
      await host.call('session/archive', { ...pointer, archived: true })
      const aside = join(root, 'moved-aside'), dotGit = join(tree.path, '.git')
      if (what === 'the same name in another repository') {
        const other = join(root, 'other'), theirs = join(root, basename(tree.path))
        execFileSync('git', ['clone', '-q', repo, other])
        git(other, 'worktree', 'add', '-q', '-b', tree.branch!, theirs)
        await rename(tree.path, aside)
        git(other, 'worktree', 'move', theirs, tree.path)
      } else if (what === 'a copy of the worktree') {
        git(repo, 'worktree', 'move', tree.path, aside)
        await cp(aside, tree.path, { recursive: true })
      } else if (what === 'a .git that is a link') { await rename(dotGit, join(root, 'dot-git')); await symlink(join(root, 'dot-git'), dotGit) }
      else if (what === 'no .git') await rm(dotGit)
      else await rm(join(repo, '.git', 'worktrees', basename(tree.path), 'gitdir'))
      await assert.rejects(discard(host, pointer), { message: NOT_OURS })
      assert.equal(await exists(join(tree.path, 'tracked.txt')), true)
    })
  })

  test('a worktree made while Git has its name for another one is still the conversation’s own', async t => {
    const { host, tree, repo, root, worktrees, runtime } = await fixture(t)
    git(repo, 'worktree', 'add', '-q', '-b', 'person-work', join(root, 'taken'))
    const made = await worktrees.create(repo, { name: 'Taken' })
    const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: made.path } })
    await writeFile(join(made.path, '.env'), 'own value')
    const pointer = { runtime: runtime.info.id, sessionId: session.id }
    await host.call('session/archive', { ...pointer, archived: true })
    assert.equal((await discard(host, pointer)).discarded, true)
    assert.equal(await exists(join(root, 'taken')), true)
    assert.equal(await exists(tree.path), true)
  })

  test('the conversation’s own worktree is known after a restore, a branch switch, or both', async t => {
    const change = async (path: string, what: string) => {
      if (what !== 'restore') git(path, 'checkout', '-q', '-b', 'switched-by-agent')
      if (what === 'switch') return
      await cp(path, `${path}.copy`, { recursive: true }); await rm(path, { recursive: true }); await rename(`${path}.copy`, path)
    }
    for (const what of ['restore', 'switch', 'both'] as const) for (const verb of ['Discard', 'Archive', 'Storage', 'Bring back'] as const) await t.test(`${verb} after ${what}`, async t => {
      const { host, pointer, tree, repo, home } = await fixture(t)
      await host.call('workspace/open', { path: repo })
      await host.call('storage/kept', {}) // The conversation's worktree is recorded by now.
      if (verb === 'Discard') {
        await writeFile(join(tree.path, '.env'), 'own value')
        await host.call('session/archive', { ...pointer, archived: true })
      }
      await change(tree.path, what)
      if (verb === 'Discard') assert.equal((await discard(host, pointer)).discarded, true)
      else if (verb === 'Archive') assert.equal((await host.call('session/archive', { ...pointer, archived: true }))?.warning, undefined)
      else if (verb === 'Bring back') await bringBack(host, tree.path)
      else {
        saved(home, 'UPDATE sessions SET updated_at=1')
        const index = new SessionIndex(join(home, 'sessions.sqlite'))
        try {
          const trees = new SessionWorktrees(index, home, () => []), params = { olderThanDays: 30 as const, exclude: [] }
          const { inventoryToken } = await trees.cleanupPreview(params)
          assert.equal((await trees.cleanupInactive({ ...params, inventoryToken, includeDirty: false })).removed, 1)
        } finally { index.close() }
      }
      assert.equal(await exists(tree.path), false)
    })
  })

  test('a worktree is unused since the last turn of its conversation, not since that was opened', async t => {
    const { host, tree, repo, home } = await fixture(t)
    await host.call('workspace/open', { path: repo })
    await host.call('storage/kept', {}) // The conversation's worktree is recorded by now.
    const day = 86_400_000, params = { olderThanDays: 30 as const, exclude: [] }
    const cleanUp = async () => {
      const index = new SessionIndex(join(home, 'sessions.sqlite'))
      try {
        const trees = new SessionWorktrees(index, home, () => []), { inventoryToken } = await trees.cleanupPreview(params)
        return (await trees.cleanupInactive({ ...params, inventoryToken, includeDirty: false })).removed
      } finally { index.close() }
    }
    saved(home, `UPDATE sessions SET updated_at=${Date.now() - 40 * day}, last_completed_at=${Date.now() - day}`)
    assert.equal(await cleanUp(), 0, 'opened 40 days ago and gone on with yesterday')
    assert.equal(await exists(tree.path), true)
    saved(home, `UPDATE sessions SET last_completed_at=${Date.now() - 35 * day}`)
    assert.equal(await cleanUp(), 1)
    assert.equal(await exists(tree.path), false)
  })

  test('a later worktree with the same name and path is never the earlier conversation’s', async t => {
    for (const how of ['removed in History', 'removed with git', 'both made before there were marks'] as const) await t.test(how, async t => {
      const { host, pointer, tree, repo, home, runtime } = await fixture(t)
      const sharer = { ...pointer, sessionId: (await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })).id }
      await writeFile(join(tree.path, '.env'), 'first value')
      for (const one of [pointer, sharer]) await host.call('session/archive', { ...one, archived: true })
      if (how === 'removed with git') git(repo, 'worktree', 'remove', '--force', tree.path)
      else await removeInHistory(host, repo, tree.path)
      if (how === 'removed in History') for (const one of [pointer, sharer]) assert.deepEqual(recordOf(home, one.sessionId), { branch: tree.branch, state: 'removed' })
      git(repo, 'branch', '-qD', tree.branch!)

      await host.call('workspace/open', { path: repo })
      const later = await host.call('worktree/create', { root: repo, name: 'Synthetic task' })
      assert.deepEqual([later.path, later.branch], [tree.path, tree.branch])
      const second = { ...pointer, sessionId: (await host.call('session/create', { runtime: runtime.info.id, options: { cwd: later.path } })).id }
      await writeFile(join(later.path, 'unsaved.txt'), 'later work\n')
      await host.call('session/archive', { ...second, archived: true })
      if (how === 'both made before there were marks') {
        await rm(await markOf(later.path))
        saved(home, "UPDATE session_worktrees SET state='kept',branch=?", tree.branch!)
      }
      for (const one of [pointer, sharer]) {
        await assert.rejects(discard(host, one), { message: how === 'both made before there were marks' ? NOT_OURS : 'That conversation has no kept worktree.' })
        await host.call('session/archive', { ...one, archived: false }).catch(() => {})
        await host.call('session/archive', { ...one, archived: true })
        await assert.rejects(discard(host, one))
      }
      assert.equal(await readFile(join(later.path, 'unsaved.txt'), 'utf8'), 'later work\n')
      if (how === 'both made before there were marks') return removeInHistory(host, repo, later.path)
      assert.equal((await discard(host, second)).discarded, true)
      // Put back, it is the later conversation's again, and still nobody else's.
      await host.call('session/archive', { ...second, archived: false })
      assert.deepEqual((await readFile(await markOf(later.path), 'utf8')).split('\n'), [JSON.stringify([second.runtime, second.sessionId]), ''])
    })
  })

  test('a worktree Git gave a number comes back on its own branch', async t => {
    const { host, pointer, tree, repo, root, home, runtime } = await fixture(t)
    git(repo, 'worktree', 'add', '-q', '-b', 'person-work', join(root, 'taken'))
    const path = join(dirname(tree.path), 'taken')
    git(repo, 'worktree', 'add', '-q', '-b', 'harnessdesk/taken', path)
    const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: path } })
    const own = { ...pointer, sessionId: session.id }
    // No mark and another name in Git: it is kept, and what is known of it stays.
    assert.match((await host.call('session/archive', { ...own, archived: true }))?.warning ?? '', /was kept\./)
    assert.deepEqual(recordOf(home, own.sessionId), { branch: 'harnessdesk/taken', state: 'kept' })
    await assert.rejects(discard(host, own), { message: NOT_OURS })
    await removeInHistory(host, repo, path)
    assert.equal(await host.call('session/archive', { ...own, archived: false }), null)
    assert.equal(git(path, 'branch', '--show-current'), 'harnessdesk/taken')
    // HarnessDesk made this one, so now it is known.
    await writeFile(join(path, '.env'), 'own value')
    await host.call('session/archive', { ...own, archived: true })
    assert.equal((await discard(host, own)).discarded, true)
  })

  test('a worktree put back while Git has its name for another one is still the conversation’s own', async t => {
    for (const verb of ['Discard', 'Bring back'] as const) await t.test(verb, async t => {
      const { host, pointer, tree, repo, root } = await fixture(t)
      await host.call('session/archive', { ...pointer, archived: true })
      git(repo, 'worktree', 'add', '-q', '-b', 'person-work', join(root, basename(tree.path)))
      await host.call('session/archive', { ...pointer, archived: false })
      assert.notEqual(basename(dirname(await markOf(tree.path))), basename(tree.path))
      await host.call('workspace/open', { path: repo })
      if (verb === 'Bring back') await bringBack(host, tree.path)
      else {
        await writeFile(join(tree.path, '.env'), 'own value')
        await host.call('session/archive', { ...pointer, archived: true })
        assert.equal((await discard(host, pointer)).discarded, true)
      }
      assert.equal(await exists(tree.path), false)
      assert.equal(await exists(join(root, basename(tree.path))), true)
    })
  })

  test('after the project folder moved, every refusal says so and Git’s worktree repair is the way out', async t => {
    const { host, pointer, tree, repo, root, home } = await fixture(t)
    await writeFile(join(tree.path, '.env'), 'own value')
    await host.call('session/archive', { ...pointer, archived: true })
    const moved = join(root, 'moved-project')
    await rename(repo, moved)
    await host.call('workspace/open', { path: moved })
    const message = `Nothing was deleted, because the project folder was moved or is gone; if it was moved, running git worktree repair ${JSON.stringify(tree.path)} in it joins them again.`
    await assert.rejects(discard(host, pointer), { message })
    await assert.rejects(host.call('git/worktreeInventory', { root: moved, path: tree.path }), { message })
    await assert.rejects(host.call('git/worktreeRemove', { root: moved, path: tree.path, force: true }), { message })
    assert.equal(await readFile(join(tree.path, '.env'), 'utf8'), 'own value')
    git(moved, 'worktree', 'repair', tree.path)
    // The conversation still has the project's old place, so Discard sends the person to Remove, which works now.
    await assert.rejects(discard(host, pointer), { message: NOT_OURS })
    await removeInHistory(host, moved, tree.path)
    assert.equal(recordOf(home, pointer.sessionId)['state'], 'removed')
  })
})
