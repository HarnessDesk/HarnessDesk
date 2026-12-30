import assert from 'node:assert/strict'
import { readFile, realpath, rename, rm, symlink, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { Logger } from '../src/log.js'
import { remove } from '../src/worktree.js'
import { SessionWorktrees } from '../src/session-worktrees.js'
import { SessionIndex } from '../src/session-index.js'
import { git, exists, fixture, openNeighbour, bringBack, moveAside, NOT_OURS, LINKED, removeInHistory, discard, markOf, recordOf, saved } from './fixtures/session-worktree.js'

// Each case owns its repository and desk. Tests with global mocks run after this suite has closed every fixture.
describe('worktrees whose project, conversation or folder moved', { concurrency: 4 }, () => {
  test('the desk commits the files a press names and merges them, and takes no work the press was not made for', async t => {
    const { host, tree, repo } = await fixture(t)
    await host.call('workspace/open', { path: repo })
    git(repo, 'config', 'user.name', 'Jane Doe')
    git(repo, 'config', 'user.email', 'dev@example.com')
    await writeFile(join(tree.path, 'notes.md'), 'an afternoon of work')
    const { branch, tip, mergeHead, uncommitted } = await host.call('worktree/mergeState', { path: tree.path })
    const press = { path: tree.path, base: 'main', commit: { files: uncommitted, message: 'Notes' } }
    await assert.rejects(host.call('worktree/mergeBack', press), /^Error: Nothing was committed or merged: this window did not say/)
    await assert.rejects(host.call('worktree/mergeBack', { ...press, seen: { branch: branch!, tip: 'f'.repeat(40), mergeHead } }), /has changed since this was shown/)
    assert.equal((await host.call('worktree/mergeBack', { ...press, seen: { branch: branch!, tip: tip!, mergeHead } })).kind, 'merged')
    assert.equal(await readFile(join(repo, 'notes.md'), 'utf8'), 'an afternoon of work')
  })

  test('the project folder moved or went from under a chat in a worktree: it says so, offers no merge, and keeps every file', async t => {
    for (const how of ['moved', 'its Git folder deleted'] as const) await t.test(how, async t => {
      const { host, pointer, tree, repo, root } = await fixture(t)
      await host.call('workspace/open', { path: repo })
      const ask = () => host.call('worktree/mergeState', { path: tree.path }), notes = join(tree.path, 'notes.md')
      await writeFile(notes, 'an afternoon of work')
      assert.deepEqual((await ask()).uncommitted, ['notes.md'])
      const from = how === 'moved' ? repo : join(repo, '.git'), to = join(root, 'elsewhere')
      await rename(from, to)

      const state = await ask()
      assert.equal(state.projectGone, from)
      assert.equal(state.base, null)
      const says = { message: `Nothing was committed or merged: the project is no longer at ${from}. This chat’s files are still in ${tree.path}.` }
      await assert.rejects(host.call('worktree/mergeBack', { path: tree.path, base: 'main', commit: { files: ['notes.md'], message: 'Notes' } }), says)
      // Archived and brought back, the files are where they were.
      await host.call('session/archive', { ...pointer, archived: true })
      assert.equal(await readFile(notes, 'utf8'), 'an afternoon of work')
      await host.call('session/archive', { ...pointer, archived: false })
      assert.equal(await readFile(notes, 'utf8'), 'an afternoon of work')

      // Put back where it was, everything is as before.
      await rename(to, from)
      const back = await ask()
      assert.equal(back.projectGone, undefined)
      assert.deepEqual([back.base, back.uncommitted], ['main', ['notes.md']])
    })
  })

  test('a chat reopened in a worktree whose project is gone is told that, with where its files are', async t => {
    const { host, home, tree, repo, root, pointer, runtime } = await fixture(t)
    await writeFile(join(tree.path, 'notes.md'), 'an afternoon of work')
    await host.call('storage/kept', {}) // It is recorded and marked by now.
    await rename(repo, join(root, 'elsewhere'))
    const index = new SessionIndex(join(home, 'sessions.sqlite'))
    t.after(async () => index.close())
    await assert.rejects(new SessionWorktrees(index, home, () => []).prepare(pointer.runtime as never, pointer.sessionId as never, undefined, { cwd: tree.path }),
      { message: `The project is no longer at ${repo}. This chat’s files are still in ${tree.path}.` })
    // After a restart the card can still be asked for, and its Show files opens the folder.
    await host.dispose()
    const revealed: string[] = []
    const next = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'), libraryHome: join(home, 'library'),
      logger: new Logger('test', { level: 'error', console: false }), revealPath: async path => { revealed.push(path) } })
    next.register(runtime)
    t.after(async () => next.dispose())
    await next.start()
    assert.equal((await next.call('worktree/mergeState', { path: tree.path })).projectGone, repo)
    await next.call('workspace/reveal', { path: tree.path })
    assert.deepEqual(revealed, [tree.path])
  })

  test('a worktree from before there were marks is the conversation’s own while no other one is recorded there', async t => {
    for (const what of ['alone', 'another recorded there', 'a later conversation starts in it', 'a mark for another', 'a mark that cannot be read', 'a mark naming nobody'] as const) await t.test(what, async t => {
      const { host, pointer, tree, repo, runtime } = await fixture(t)
      const open = async () => ({ ...pointer, sessionId: (await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })).id })
      await host.call('storage/kept', {}) // It is recorded and marked by now.
      const mark = await markOf(tree.path), both = [pointer]
      if (what === 'another recorded there') both.push(await open())
      await host.call('storage/kept', {})
      await rm(mark)
      if (what === 'a later conversation starts in it') both.push(await open())
      await host.call('storage/kept', {})
      if (what === 'a mark for another') await writeFile(mark, `${JSON.stringify([pointer.runtime, 'another'])}\n`)
      if (what === 'a mark that cannot be read') await writeFile(mark, 'not a conversation\n')
      if (what === 'a mark naming nobody') await writeFile(mark, '')
      await writeFile(join(tree.path, '.env'), 'own value')
      for (const one of both) await host.call('session/archive', { ...one, archived: true })
      if (what === 'alone' || what === 'a later conversation starts in it') {
        assert.equal((await discard(host, pointer)).discarded, true)
        assert.equal(await exists(tree.path), false)
        return
      }
      for (const one of both) await assert.rejects(discard(host, one), { message: NOT_OURS })
      assert.equal(await readFile(join(tree.path, '.env'), 'utf8'), 'own value')
      await removeInHistory(host, repo, tree.path)
    })
  })

  test('a conversation whose signing failed signs later, and is never retired by one that starts beside it', async t => {
    for (const next of ['the next record', 'Archive', 'another conversation starts'] as const) await t.test(next, async t => {
      const { host, pointer, repo, home, worktrees, runtime } = await fixture(t)
      const tree = await worktrees.create(repo, { name: 'Unsigned' })
      const open = async () => ({ ...pointer, sessionId: (await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })).id })
      const mark = await markOf(tree.path), line = (one: typeof pointer) => JSON.stringify([one.runtime, one.sessionId])
      await rm(mark); await mkdir(mark) // Nothing can be written there.
      const all = [await open()]
      await host.call('storage/kept', {})
      await rm(mark, { recursive: true }); await writeFile(mark, '')
      assert.deepEqual(recordOf(home, all[0]!.sessionId), { branch: tree.branch, state: 'present' })
      if (next === 'the next record') {
        const index = new SessionIndex(join(home, 'sessions.sqlite'))
        try { await new SessionWorktrees(index, home, () => []).remember(all[0]!.runtime, all[0]!.sessionId) } finally { index.close() }
        assert.equal(await readFile(mark, 'utf8'), `${line(all[0]!)}\n`)
      }
      if (next === 'another conversation starts') all.push(await open())
      await host.call('storage/kept', {})
      await writeFile(join(tree.path, '.env'), 'own value')
      for (const one of all) await host.call('session/archive', { ...one, archived: true })
      assert.deepEqual((await readFile(mark, 'utf8')).split('\n').filter(Boolean).sort(), all.map(line).sort())
      assert.equal((await discard(host, all[0]!)).discarded, true)
      for (const one of all) {
        assert.equal(await host.call('session/archive', { ...one, archived: false }), null)
        assert.deepEqual(recordOf(home, one.sessionId), { branch: tree.branch, state: 'present' })
      }
      assert.equal(git(tree.path, 'branch', '--show-current'), tree.branch)
    })
  })

  test('on a disk that gives folders no identity a new worktree is signed, or kept and listed', async t => {
    for (const what of ['signed', 'Git has its name for another one', 'signed by another'] as const) await t.test(what, async t => {
      const { host, pointer, repo, root, home, worktrees, runtime } = await fixture(t)
      if (what === 'Git has its name for another one') git(repo, 'worktree', 'add', '-q', '-b', 'person-work', join(root, 'plain-disk'))
      const tree = await worktrees.create(repo, { name: 'Plain disk' })
      const own = { ...pointer, sessionId: (await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })).id }
      await host.call('storage/kept', {})
      // What such a disk leaves: no identity saved, so nothing signed or recorded.
      saved(home, 'UPDATE session_folders SET identity=NULL WHERE id=?', own.sessionId)
      saved(home, 'DELETE FROM session_worktrees WHERE id=?', own.sessionId)
      await writeFile(await markOf(tree.path), what === 'signed by another' ? `${JSON.stringify([own.runtime, 'another'])}\n` : '')
      await writeFile(join(tree.path, '.env'), 'own value')
      assert.match((await host.call('session/archive', { ...own, archived: true }))?.warning ?? '', /was kept/)
      assert.deepEqual(recordOf(home, own.sessionId), { branch: tree.branch, state: 'kept' })
      if (what === 'signed') return assert.equal((await discard(host, own)).discarded, true)
      await assert.rejects(discard(host, own), { message: NOT_OURS })
      await host.call('session/delete', own)
      assert.equal((await host.call('storage/kept', {})).some(row => row.sessionId === own.sessionId), true)
      await assert.rejects(host.call('session/keptWorktreeReview', own), { message: NOT_OURS })
      assert.equal(await readFile(join(tree.path, '.env'), 'utf8'), 'own value')
      await removeInHistory(host, repo, tree.path)
      assert.deepEqual((await host.call('storage/kept', {})).filter(row => row.sessionId === own.sessionId), [])
    })
  })

  test('a deleted conversation no longer shares a worktree from before there were marks', async t => {
    const { host, pointer, tree, runtime } = await fixture(t)
    const second = { ...pointer, sessionId: (await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })).id }
    await host.call('storage/kept', {})
    await rm(await markOf(tree.path))
    await writeFile(join(tree.path, '.env'), 'own value')
    await host.call('session/delete', pointer)
    await host.call('session/archive', { ...second, archived: true })
    assert.equal((await discard(host, second)).discarded, true)
    assert.equal(await exists(tree.path), false)
  })

  test('Bring back takes a worktree no conversation started in, but not one moved there', async t => {
    const { host, tree, repo, worktrees } = await fixture(t)
    await host.call('workspace/open', { path: repo })
    const [unused, moved] = [await worktrees.create(repo, { name: 'Unused' }), await worktrees.create(repo, { name: 'Moved' })]
    const other = join(dirname(tree.path), 'elsewhere')
    git(repo, 'worktree', 'move', moved.path, other)
    await assert.rejects(host.call('worktree/bringHome', { path: other }), { message: NOT_OURS })
    await bringBack(host, unused.path)
    assert.deepEqual([await exists(other), await exists(unused.path)], [true, false])
  })

  test('conversations that share a worktree are all named in its mark, also after a refused Bring back', async t => {
    const { host, pointer, tree, repo, runtime } = await fixture(t)
    const second = { ...pointer, sessionId: (await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })).id }
    await host.call('storage/kept', {})
    const names = [pointer, second].map(one => `${JSON.stringify([one.runtime, one.sessionId])}\n`).join('')
    assert.equal(await readFile(await markOf(tree.path), 'utf8'), names)
    await writeFile(join(tree.path, 'tracked.txt'), 'changed on the branch\n')
    git(tree.path, 'commit', '-qam', 'Synthetic change')
    // The switch fails for something nobody can know before it: a filter that writes the file in a worktree only.
    await mkdir(join(repo, '.git', 'info'), { recursive: true })
    await writeFile(join(repo, '.git', 'info', 'attributes'), 'tracked.txt filter=picky\n')
    for (const [key, value] of [['clean', 'cat'], ['smudge', 'test -f .git && cat'], ['required', 'true']] as const) git(repo, 'config', `filter.picky.${key}`, value)
    await host.call('workspace/open', { path: repo })
    await assert.rejects(bringBack(host, tree.path), /so the worktree stays as it was/)
    assert.equal(await readFile(await markOf(tree.path), 'utf8'), names)
    await writeFile(join(tree.path, '.env'), 'own value')
    for (const one of [pointer, second]) await host.call('session/archive', { ...one, archived: true })
    assert.equal((await discard(host, second)).discarded, true)
  })

  test('Discard works through a link higher up, and sees a conversation opened under the real path', async t => {
    for (const shared of [false, true]) await t.test(shared ? 'shared' : 'unused', async t => {
      const { host, pointer, tree, repo, root, home, runtime } = await fixture(t)
      await writeFile(join(tree.path, '.env'), 'kept value')
      await host.call('session/archive', { ...pointer, archived: true })
      // The data folder moved to another place and a link was left behind.
      const data = join(root, 'data')
      await rename(home, data); await symlink(data, home, 'junction')
      const real = await realpath(tree.path)
      assert.notEqual(real, tree.path)
      git(repo, 'worktree', 'repair', real)
      if (shared) await host.call('session/create', { runtime: runtime.info.id, options: { cwd: real } })
      const discard = host.call('session/worktreePreview', pointer)
        .then(({ stamp }) => host.call('session/discardWorktree', { ...pointer, stamp }))
      if (shared) await assert.rejects(discard, /still uses this worktree/)
      else assert.equal((await discard).discarded, true)
      assert.equal(await exists(real), shared)
    })
  })

  test('Archive keeps the worktree a link at the saved path leads to', async t => {
    const fixed = await fixture(t)
    const { host, pointer, tree, repo, root } = fixed
    const neighbour = await openNeighbour(fixed, false)
    git(repo, 'worktree', 'move', tree.path, join(root, 'moved-aside'))
    await symlink(neighbour.tree.path, tree.path, 'junction')
    const outcome = await host.call('session/archive', { ...pointer, archived: true })
    await neighbour.survives()
    assert.match(outcome?.warning ?? '', /session’s worktree was kept/)
    await host.call('session/delete', pointer)
    // It is listed, and its review says why and never lists the other worktree's files.
    assert.equal((await host.call('storage/kept', {})).some(row => row.sessionId === pointer.sessionId), true)
    await assert.rejects(host.call('session/keptWorktreeReview', pointer), { message: NOT_OURS })
  })

  test('a shared worktree HarnessDesk recreated is still each conversation’s own', async t => {
    for (const folder of ['', 'sub']) for (const verb of ['Archive', 'Discard'] as const) await t.test(`${verb}, put back from ${folder ? 'a subfolder' : 'the top'}`, async t => {
      const { host, pointer, tree, runtime } = await fixture(t)
      const cwd = join(tree.path, folder)
      if (folder) {
        await mkdir(cwd); await writeFile(join(cwd, 'inner.txt'), 'inner\n')
        git(tree.path, 'add', '.'); git(tree.path, 'commit', '-qm', 'Synthetic subfolder')
      }
      const second = { ...pointer, sessionId: (await host.call('session/create', { runtime: runtime.info.id, options: { cwd } })).id }
      for (const one of [pointer, second]) await host.call('session/archive', { ...one, archived: true })
      assert.equal(await exists(tree.path), false)
      // Only this one's saved folder is renewed; the other still has the folder that went.
      await host.call('session/archive', { ...second, archived: false })
      if (verb === 'Discard') await writeFile(join(tree.path, '.env'), 'own value')
      const outcome = await host.call('session/archive', { ...second, archived: true })
      if (verb === 'Discard') assert.equal((await discard(host, pointer)).discarded, true)
      else assert.equal(outcome?.warning, undefined)
      assert.equal(await exists(tree.path), false)
    })
  })

  test('Storage cleanup never removes the worktree a link at a saved path leads to', async t => {
    for (const when of ['before the review', 'after the review'] as const) await t.test(when, async t => {
      const fixed = await fixture(t)
      const { host, pointer, tree, repo, root, home } = fixed
      const neighbour = await openNeighbour(fixed)
      await host.dispose()
      const db = new DatabaseSync(join(home, 'sessions.sqlite'))
      db.prepare('UPDATE sessions SET updated_at=1 WHERE id=?').run(pointer.sessionId)
      db.prepare('UPDATE sessions SET updated_at=? WHERE id=?').run(Date.now(), neighbour.id)
      db.close()
      const index = new SessionIndex(join(home, 'sessions.sqlite'))
      try {
        const trees = new SessionWorktrees(index, home, () => [])
        const params = { olderThanDays: 30 as const, exclude: [] }
        const replace = async () => {
          git(repo, 'worktree', 'move', tree.path, join(root, 'moved-aside'))
          await symlink(neighbour.tree.path, tree.path, 'junction')
        }
        if (when === 'before the review') await replace()
        const { inventoryToken, candidates } = await trees.cleanupPreview(params)
        if (when === 'after the review') await replace()
        const result = await trees.cleanupInactive({ ...params, inventoryToken, includeDirty: true })
        assert.equal(await exists(join(neighbour.tree.path, 'unsaved.txt')), true)
        assert.equal(result.removed, 0)
        if (when === 'before the review') assert.deepEqual(candidates, [])
        else assert.equal(result.refused[0]?.reason, NOT_OURS)
      } finally { index.close() }
    })
  })

  test('Remove and Bring back never follow a link at the worktree’s path', async t => {
    for (const by of ['git', 'hand'] as const) for (const verb of ['worktree/remove', 'worktree/bringHome', 'git/worktreeRemove'] as const) await t.test(`${verb}, moved by ${by}`, async t => {
      const fixed = await fixture(t)
      const { host, tree, repo, root } = fixed
      await host.call('workspace/open', { path: repo })
      const neighbour = await openNeighbour(fixed, verb !== 'worktree/bringHome')
      await moveAside(repo, tree.path, join(root, 'moved-aside'), by)
      await symlink(neighbour.tree.path, tree.path, 'junction')
      const attempt = async () => {
        if (verb === 'worktree/bringHome') return host.call(verb, { path: tree.path })
        if (verb === 'git/worktreeRemove') {
          const { stateId } = await host.call('git/worktreeInventory', { root: repo, path: tree.path })
          return host.call(verb, { root: repo, path: tree.path, force: true, expect: stateId })
        }
        const { stateId } = await host.call('worktree/changes', { path: tree.path, forRemoval: true })
        return host.call(verb, { path: tree.path, force: true, expect: stateId! })
      }
      const refused = await attempt().then(() => null, (error: Error) => error)
      await neighbour.survives()
      assert.equal(refused?.message, verb === 'worktree/bringHome' ? NOT_OURS : LINKED)
      // The link takes nothing away from the row that really is the other worktree.
      if (verb === 'git/worktreeRemove') {
        const { stateId } = await host.call('git/worktreeInventory', { root: repo, path: neighbour.tree.path })
        const removed = await host.call(verb, { root: repo, path: neighbour.tree.path, force: true, expect: stateId })
        assert.equal(removed.branch, neighbour.tree.branch)
        // The way out the refusal names: without the link, the stale row goes too.
        await rm(tree.path)
        if (by === 'hand') await removeInHistory(host, repo, tree.path)
      }
    })
  })
})
