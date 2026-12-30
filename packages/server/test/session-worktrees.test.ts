import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, rm, symlink, writeFile, mkdir, utimes } from 'node:fs/promises'
import { symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { Logger } from '../src/log.js'
import { remove } from '../src/worktree.js'
import { SessionWorktrees } from '../src/session-worktrees.js'
import { SessionIndex } from '../src/session-index.js'
import { HoldFake } from './fixtures/hold-runtime.js'
import { git, exists, fixture, detachCommit, openNeighbour, moveAside, NOT_OURS, LINKED, discard, saved } from './fixtures/session-worktree.js'

test('archiving a test conversation leaves the checkout that holds the tested commit', async t => {
  const { host, repo, runtime, tree } = await fixture(t, true, false, new HoldFake())
  const head = git(tree.path, 'rev-parse', 'HEAD')
  await host.call('workspace/open', { path: repo })
  const session = await host.call('session/create', {
    runtime: runtime.info.id, mode: 'test', commit: head, options: { cwd: repo },
  })
  const held = await host.call('git/worktreeInventory', { root: repo, path: tree.path })
  const removal = await host.call('git/worktreeRemove', { root: repo, path: tree.path, expect: held.stateId }).catch(error => error)
  await host.call('session/archive', { runtime: runtime.info.id, sessionId: session.id, archived: true })

  assert.equal(await exists(session.cwd), false)
  assert.equal(await exists(tree.path), true)
  assert.match(String(removal), /create a branch/i)
  assert.equal(git(tree.path, 'rev-parse', 'HEAD'), head)
})

test('Discard names a file Git has only in part, and asks again when it was written since', async t => {
  const { host, pointer, repo, tree } = await fixture(t), file = join(tree.path, 'tracked.txt')
  await writeFile(join(repo, '.git', 'info', 'attributes'), 'tracked.txt filter=strip\n')
  git(repo, 'config', 'filter.strip.clean', `sed -e 's/OUTPUT:.*/OUTPUT:/'`); git(repo, 'config', 'filter.strip.smudge', 'cat')
  // Saved a while before it is added: in the same second Git would have to ask the filter again, which the desk never runs.
  const save = async (text: string) => { const past = new Date(Date.now() - 60_000); await writeFile(file, text); await utimes(file, past, past); git(tree.path, 'add', '-A') }
  await save('code\nOUTPUT: six hours of results\n'); git(tree.path, 'commit', '-qm', 'Work')
  await host.call('session/archive', { ...pointer, archived: true })
  const first = await host.call('session/worktreePreview', pointer)
  assert.deepEqual(first.changes.partlyInGit?.files, ['tracked.txt'])
  await save('code\nOUTPUT: twelve hours of results\n')
  const refused = await host.call('session/discardWorktree', { ...pointer, stamp: first.stamp })
  assert.equal(refused.discarded, false)
  assert.match(await readFile(file, 'utf8'), /twelve hours/)
  assert.equal((await host.call('session/discardWorktree', { ...pointer, stamp: refused.preview!.stamp })).discarded, true)
  assert.equal(await exists(tree.path), false)
})

test('Discard counts every commit that is on no branch, and asks again for one beyond those it names', async t => {
  const { host, pointer, tree } = await fixture(t)
  let last = tree.head!
  for (let at = 0; at < 20; at++) last = git(tree.path, 'commit-tree', '-p', last, '-m', `Set aside ${at}`, `${tree.head}^{tree}`)
  git(tree.path, 'update-ref', 'refs/worktree/twenty', last)
  await writeFile(join(tree.path, '.env'), 'synthetic value')
  await host.call('session/archive', { ...pointer, archived: true })
  const first = await host.call('session/worktreePreview', pointer)
  assert.deepEqual([first.changes.commits?.length, first.changes.commitCount], [20, undefined])
  // An older one comes last, so the twenty that are named stay the same.
  const old = execFileSync('git', ['-C', tree.path, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit-tree', '-m', 'Older work', `${tree.head}^{tree}`],
    { encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' } }).trim()
  git(tree.path, 'update-ref', 'refs/worktree/older', old)
  const refused = await host.call('session/discardWorktree', { ...pointer, stamp: first.stamp })
  assert.deepEqual([refused.discarded, refused.preview?.changes.commits?.length, refused.preview?.changes.commitCount], [false, 20, 21])
  assert.equal((await host.call('session/discardWorktree', { ...pointer, stamp: refused.preview!.stamp })).discarded, true)
})

test('deleting a test conversation takes its checkout along', async t => {
  const { host, repo, runtime } = await fixture(t, false, false, new HoldFake())
  await host.call('workspace/open', { path: repo })
  const session = await host.call('session/create', {
    runtime: runtime.info.id, mode: 'test', commit: git(repo, 'rev-parse', 'HEAD'), options: { cwd: repo },
  })
  assert.equal(await exists(session.cwd), true)
  await host.call('session/delete', { runtime: runtime.info.id, sessionId: session.id })
  assert.equal(await exists(session.cwd), false)
})

test('Undo keeps a folder that a cut-off put-back left and the person has worked in since', async t => {
  for (const repaired of [true, false]) await t.test(repaired ? 'repaired' : 'still half there', async t => {
    const { host, pointer, tree, repo } = await fixture(t)
    await host.call('session/archive', { ...pointer, archived: true })
    assert.equal(await exists(tree.path), false)
    // A computer that went down in the middle of Undo, some minutes ago.
    git(repo, 'worktree', 'add', '-q', tree.path, tree.branch!)
    const entry = git(tree.path, 'rev-parse', '--path-format=absolute', '--git-dir'), locked = join(entry, 'locked'), past = new Date(Date.now() - 4 * 60_000)
    await writeFile(locked, 'initializing'); await utimes(locked, past, past)
    if (!repaired) await rm(join(entry, 'index'))
    await writeFile(join(tree.path, 'tracked.txt'), 'an afternoon of work\n'); await writeFile(join(tree.path, 'notes.md'), 'mine')
    const answer = await host.call('session/archive', { ...pointer, archived: false })
    if (repaired) assert.equal(answer, null)
    else {
      assert.match(answer?.warning ?? '', /opens in the main checkout, because .* was put back only in part, and stays as it is because it has changes that are not committed: notes\.md and tracked\.txt; /)
      assert.equal((await host.call('session/read', pointer)).cwd, repo)
    }
    assert.equal(await readFile(join(tree.path, 'tracked.txt'), 'utf8'), 'an afternoon of work\n')
    assert.equal(await readFile(join(tree.path, 'notes.md'), 'utf8'), 'mine')
  })
})

// Each case owns its repository and desk. Tests with global mocks run after this suite has closed every fixture.
describe('conversation-owned worktrees', { concurrency: 4 }, () => {
  test('Archive removes a clean managed worktree, retains its branch, and Unarchive puts it back', async t => {
    const { host, pointer, tree, repo } = await fixture(t)
    await host.call('session/archive', { ...pointer, archived: true })
    assert.equal(await exists(tree.path), false)
    assert.equal(git(repo, 'rev-parse', tree.branch!), tree.head)
    const row = (await host.call('session/index', { archived: 'only' })).data[0]!
    assert.equal((row as unknown as { worktree: { state: string } }).worktree.state, 'removed')
    await host.call('session/archive', { ...pointer, archived: false })
    assert.equal(await exists(tree.path), true)
    assert.equal(git(tree.path, 'branch', '--show-current'), tree.branch)
  })

  test('Archive removes the worktree when the data folder is reached through a link', async t => {
    const { host, pointer, tree } = await fixture(t, false, true)
    await host.call('session/archive', { ...pointer, archived: true })
    assert.equal(await exists(tree.path), false)
  })

  test('Unarchive measures the restored worktree before the row returns, so it is not listed as gone (#2354)', async t => {
    const { host, pointer, tree } = await fixture(t)
    const changes: import('@harnessdesk/protocol').WireNotification[] = []
    host.addBroadcaster(event => changes.push(event))
    await host.call('session/archive', { ...pointer, archived: true })
    assert.equal(await exists(tree.path), false)
    // Settings › Archive lists the row and measures its folder, which is gone now.
    await host.call('session/index', { archived: 'only' })
    const measured = async () => {
      for (let i = 0; i < 250; i++) {
        const row = (await host.call('session/index', { archived: 'only' })).data.find(one => one.id === pointer.sessionId)
        if (row?.folderGone === true) return
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      throw new Error('Timed out waiting for the archived folder to measure as gone')
    }
    await measured()
    changes.length = 0
    await host.call('session/archive', { ...pointer, archived: false })
    assert.equal(await exists(tree.path), true)
    const pushed = changes.flatMap(event => event.method === 'session/indexChanged' ? event.params.upserted : [])
      .filter(row => row.id === pointer.sessionId)
    const returned = pushed.filter(row => !row.archived)
    assert.ok(returned.length > 0, 'the restored row is pushed')
    assert.ok(returned.every(row => row.folderGone === false), 'no push lists the restored conversation under a gone folder')
    assert.equal(pushed.at(-1)?.folderGone, false)
    const listed = (await host.call('session/index', {})).data.find(one => one.id === pointer.sessionId)
    assert.equal(listed?.folderGone, false)
  })

  test('Archive keeps dirty and ignored content and marks the worktree kept', async t => {
    for (const file of ['tracked.txt', '.env', 'ignored/file.txt']) await t.test(file, async t => {
      const { host, pointer, tree } = await fixture(t)
      if (file.includes('/')) await mkdir(join(tree.path, 'ignored'))
      await writeFile(join(tree.path, file), 'keep this\n')
      await host.call('session/archive', { ...pointer, archived: true })
      assert.equal(await exists(join(tree.path, file)), true)
      const row = (await host.call('session/index', { archived: 'only' })).data[0]!
      assert.equal((row as unknown as { worktree: { state: string } }).worktree.state, 'kept')
    })
  })

  test('a shared worktree survives until the last conversation is archived', async t => {
    const { host, pointer, tree, runtime } = await fixture(t)
    const second = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })
    await host.call('session/archive', { ...pointer, archived: true })
    assert.equal(await exists(tree.path), true)
    git(tree.path, 'branch', '-m', 'retained-shared-work')
    await host.call('session/archive', { runtime: runtime.info.id, sessionId: second.id, archived: true })
    assert.equal(await exists(tree.path), false)
    for (const sessionId of [pointer.sessionId, second.id]) {
      assert.equal((await host.call('session/resume', { runtime: runtime.info.id, sessionId })).cwd, tree.path)
      assert.equal(git(tree.path, 'branch', '--show-current'), 'retained-shared-work')
    }
  })

  test('Remove waits for the body sweep, and Delete retains the worktree inventory', async t => {
    const { host, pointer, tree, home } = await fixture(t)
    await writeFile(join(tree.path, '.env'), 'synthetic ignored value')
    await host.call('session/remove', { ...pointer, removed: true })
    assert.equal(await exists(tree.path), true)
    await host.call('session/remove', { ...pointer, removed: false })
    assert.match((await host.call('session/delete', pointer)).warning ?? '', /was kept, because it holds \.env\. Check it/)
    assert.equal(await exists(tree.path), true)
    const db = new DatabaseSync(join(home, 'sessions.sqlite'))
    try { assert.equal(db.prepare('SELECT state FROM session_worktrees WHERE id=?').get(pointer.sessionId)?.state, 'kept') }
    finally { db.close() }
  })

  test('an unmanaged worktree is untouched and a Git removal failure still archives', async t => {
    const { host, runtime, pointer, tree, repo, root } = await fixture(t)
    git(tree.path, 'worktree', 'lock', tree.path)
    const outcome = await host.call('session/archive', { ...pointer, archived: true })
    assert.match(outcome?.warning ?? '', /session’s worktree was kept\. Check it in Archive on the computer/)
    assert.equal(await exists(tree.path), true)
    assert.equal((await host.call('session/index', { archived: 'only' })).data[0]?.archived, true)
    const own = join(root, 'person-checkout')
    git(repo, 'worktree', 'add', '-b', 'person-work', own)
    const conversation = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: own } })
    await host.call('session/archive', { runtime: runtime.info.id, sessionId: conversation.id, archived: true })
    assert.equal(await exists(own), true)
  })

  test('with its retained branch gone, only Restore opens it, in the main checkout and with an explanation', async t => {
    const { host, pointer, tree, repo, runtime } = await fixture(t)
    await host.call('session/archive', { ...pointer, archived: true })
    git(repo, 'branch', '-m', tree.branch!, 'retained-under-another-name')
    await assert.rejects(host.call('session/resume', pointer), /stays in the archive, because its branch .* is gone/)
    await host.call('session/archive', { ...pointer, archived: false })
    const restored = await host.call('session/resume', pointer)
    assert.equal(restored.cwd, repo)
    assert.match(restored.worktreeWarning ?? '', /branch is gone.*main checkout/)
    assert.equal(runtime.lastResumeOptions?.cwd, repo)
    assert.equal(await exists(tree.path), false)
  })

  test('Discard is bound to the confirmed inventory, asks again on changes and preserves the branch', async t => {
    const { host, pointer, tree, repo } = await fixture(t)
    await writeFile(join(tree.path, '.env'), 'synthetic value')
    await host.call('session/archive', { ...pointer, archived: true })
    await assert.rejects(host.call('session/discardWorktree', { ...pointer, stamp: 'not-confirmed' }), /Review/)
    assert.equal(await exists(tree.path), true)
    const preview = await host.call('session/worktreePreview', pointer)
    assert.deepEqual(preview.changes.ignored, ['.env'])
    await writeFile(join(tree.path, 'new.txt'), 'new change')
    const changed = await host.call('session/discardWorktree', { ...pointer, stamp: preview.stamp })
    assert.equal(changed.discarded, false)
    assert.deepEqual(changed.preview?.changes.files, ['new.txt'])
    assert.equal(await exists(tree.path), true)
    const removed = await host.call('session/discardWorktree', { ...pointer, stamp: changed.preview!.stamp })
    assert.equal(removed.discarded, true)
    assert.equal(await exists(tree.path), false)
    assert.equal(git(repo, 'rev-parse', tree.branch!), tree.head)
  })

  test('Discard’s question tells what is only there from what is made again', async t => {
    const { host, pointer, tree } = await fixture(t)
    await writeFile(join(tree.path, 'package.json'), '{}')
    await writeFile(join(tree.path, '.gitignore'), 'node_modules/\nuploads/\n')
    git(tree.path, 'add', '-A'); git(tree.path, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-qm', 'ignore them')
    for (const folder of ['node_modules/pkg', 'uploads']) await mkdir(join(tree.path, folder), { recursive: true })
    await writeFile(join(tree.path, 'node_modules/pkg/index.js'), '1')
    await writeFile(join(tree.path, 'uploads/photo.png'), 'only here')
    await host.call('session/archive', { ...pointer, archived: true })
    const { changes } = await host.call('session/worktreePreview', pointer)
    assert.deepEqual(changes.ignored, ['uploads/', 'node_modules/'])
    assert.deepEqual(changes.rebuildable, ['node_modules/'])
  })

  test('Discard never follows a link at the saved path into another conversation’s worktree', async t => {
    for (const by of ['git', 'hand'] as const) for (const when of ['before the review', 'after the review'] as const) await t.test(`moved by ${by}, ${when}`, async t => {
      const fixed = await fixture(t)
      const { host, pointer, tree, repo, root } = fixed
      await writeFile(join(tree.path, '.env'), 'kept value')
      await host.call('session/archive', { ...pointer, archived: true })
      const neighbour = await openNeighbour(fixed)
      const aside = join(root, 'moved-aside')
      const replace = async () => { await moveAside(repo, tree.path, aside, by); await symlink(neighbour.tree.path, tree.path, 'junction') }
      const attempt = async () => {
        if (when === 'before the review') await replace()
        const preview = await host.call('session/worktreePreview', pointer)
        if (when === 'after the review') await replace()
        const result = await host.call('session/discardWorktree', { ...pointer, stamp: preview.stamp })
        if (result.preview) await host.call('session/discardWorktree', { ...pointer, stamp: result.preview.stamp })
      }
      const refused = await attempt().then(() => null, (error: Error) => error)
      await neighbour.survives()
      assert.equal(await readFile(join(aside, '.env'), 'utf8'), 'kept value')
      assert.equal(refused?.message, NOT_OURS)
      assert.equal((await host.call('session/index', { archived: 'only' })).data[0]?.worktree?.state, 'kept')
    })
  })

  test('Discard refuses when the saved path is replaced between its last inventory and the removal', async t => {
    const fixed = await fixture(t)
    const { host, pointer, tree, repo, root } = fixed
    await writeFile(join(tree.path, '.env'), 'kept value')
    await host.call('session/archive', { ...pointer, archived: true })
    const neighbour = await openNeighbour(fixed)
    const index = new SessionIndex(join(fixed.home, 'sessions.sqlite'))
    try {
      const trees = new SessionWorktrees(index, fixed.home, () => [], () => false, async (path, options) => {
        return remove(path, { ...options, assertUnused: target => {
          execFileSync('git', ['-C', repo, 'worktree', 'move', tree.path, join(root, 'moved-aside')])
          symlinkSync(neighbour.tree.path, tree.path, 'junction')
          options.assertUnused?.(target)
        } })
      })
      const { stamp } = await trees.preview(pointer.runtime, pointer.sessionId)
      await assert.rejects(trees.discard(pointer.runtime, pointer.sessionId, stamp), { message: LINKED })
    } finally { index.close() }
    await neighbour.survives()
  })

  test('automatic cleanup keeps a detached checkout and its unique HEAD', async t => {
    for (const method of ['session/archive', 'session/remove', 'session/delete'] as const) await t.test(method, async t => {
      const { host, pointer, tree, repo, home } = await fixture(t)
      git(tree.path, 'checkout', '--detach')
      await writeFile(join(tree.path, 'tracked.txt'), 'synthetic detached commit\n')
      git(tree.path, 'commit', '-am', 'Keep synthetic detached work')
      const head = git(tree.path, 'rev-parse', 'HEAD')
      assert.equal(git(repo, 'for-each-ref', '--contains', head), '')
      if (method === 'session/archive') await host.call(method, { ...pointer, archived: true })
      else if (method === 'session/delete') await host.call(method, pointer)
      else {
        await host.call(method, { ...pointer, removed: true })
        // Run the same cleanup entry the delayed body sweep uses, after expiry.
        const index = new SessionIndex(join(home, 'sessions.sqlite'))
        try { await new SessionWorktrees(index, home, () => []).cleanup(pointer.runtime, pointer.sessionId) }
        finally { index.close() }
      }
      assert.equal(await exists(tree.path), true)
      assert.equal(git(tree.path, 'rev-parse', 'HEAD'), head)
      const db = new DatabaseSync(join(home, 'sessions.sqlite'))
      try { assert.equal(db.prepare('SELECT state FROM session_worktrees WHERE id=?').get(pointer.sessionId)?.state, 'kept') }
      finally { db.close() }
    })
  })

  test('Discard refuses a detached checkout even when its recorded branch is stale', async t => {
    for (const detached of [true, false]) await t.test(detached ? 'admitted detached' : 'detached after admission', async t => {
      const { host, pointer, tree, repo } = await fixture(t, detached)
      if (!detached) await writeFile(join(tree.path, '.env'), 'synthetic ignored file')
      await host.call('session/archive', { ...pointer, archived: true })
      if (!detached) await detachCommit(tree.path)
      const head = git(tree.path, 'rev-parse', 'HEAD')
      assert.equal(git(repo, 'for-each-ref', '--contains', head), '')
      const row = (await host.call('session/index', { archived: 'only' })).data[0]!
      assert.equal(row.worktree?.branch, detached ? null : tree.branch)
      const preview = await host.call('session/worktreePreview', pointer)
      await assert.rejects(host.call('session/discardWorktree', { ...pointer, stamp: preview.stamp }), /detached worktree/)
      assert.equal(await exists(tree.path), true)
      assert.equal(git(tree.path, 'rev-parse', 'HEAD'), head)
      assert.equal(git(repo, 'for-each-ref', '--contains', head), '')
      assert.equal((await host.call('session/index', { archived: 'only' })).data[0]?.worktree?.state, 'kept')
      // Attaching HEAD to a branch makes Discard safe, with a fresh confirmation.
      git(tree.path, 'checkout', '-b', 'retained-detached-work')
      const attached = await host.call('session/worktreePreview', pointer)
      assert.equal((await host.call('session/discardWorktree', { ...pointer, stamp: attached.stamp })).discarded, true)
      assert.equal(await exists(tree.path), false)
      assert.equal(git(repo, 'rev-parse', 'retained-detached-work'), head)
      assert.equal((await host.call('session/index', { archived: 'only' })).data[0]?.worktree?.branch, 'retained-detached-work')
      const reopened = await host.call('session/resume', pointer)
      assert.equal(reopened.cwd, tree.path)
      assert.equal(reopened.worktreeWarning, undefined)
      assert.equal(git(tree.path, 'branch', '--show-current'), 'retained-detached-work')
      assert.equal(git(tree.path, 'rev-parse', 'HEAD'), head)
    })
  })

  test('launch sweeps an expired removal even without a stored body, preserving ignored content', async t => {
    for (const ignored of [false, true]) await t.test(String(ignored), async t => {
      const { host, pointer, tree, home, runtime } = await fixture(t)
      if (ignored) await writeFile(join(tree.path, '.env'), 'synthetic value')
      await host.call('session/remove', { ...pointer, removed: true })
      assert.equal(await exists(tree.path), true)
      await host.dispose()
      const db = new DatabaseSync(join(home, 'sessions.sqlite'))
      db.prepare('UPDATE sessions SET removed_at=? WHERE id=?').run(Date.now() - 60_000, pointer.sessionId)
      db.close()
      const reopened = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'),
        libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }) })
      reopened.register(runtime)
      // Close the replacement desk before the fixture's earlier hook removes
      // its watched folders. Hooks run in registration order, not stack order.
      try {
        await reopened.start()
        assert.equal(await exists(tree.path), ignored)
        assert.deepEqual((await reopened.call('session/index', {})).data, [])
      } finally { await reopened.dispose() }
    })
  })

  test('a completed native reconciliation reads omitted ids without adopting unrelated history', async t => {
    const { host, runtime, session, pointer, home } = await fixture(t)
    runtime.archived.add(String(session.id))
    const db = new DatabaseSync(join(home, 'sessions.sqlite'))
    db.prepare('UPDATE sessions SET archived=NULL WHERE id=?').run(session.id)
    db.close()
    const nativeRead = runtime.readSession.bind(runtime)
    let reads = 0
    runtime.readSession = async id => { reads++; return { ...await nativeRead(id), archived: runtime.archived.has(String(id)) } }
    runtime.listSessions = async () => ({ data: [], nextCursor: null })
    // Re-register readiness to begin a fresh reconciliation pass.
    await host.call('session/list', { runtime: runtime.info.id, archived: 'only' })
    for (let i = 0; i < 50 && !(await host.call('session/index', { archived: 'only' })).data.length; i++) await new Promise(resolve => setTimeout(resolve, 10))
    assert.ok((await host.call('session/index', { archived: 'only' })).data.some(row => row.id === pointer.sessionId))
    assert.ok(reads > 0)
  })

  test('force is confined to confirmed Discard and dirty Storage cleanup', async () => {
    const source = await readFile(new URL('../../src/session-worktrees.ts', import.meta.url), 'utf8')
    assert.equal((source.match(/force:\s*true/g) ?? []).length, 2)
    assert.ok(source.includes('dirty ? { force: true } : { onlyOutput: true }'))
    assert.ok(source.lastIndexOf('force: true') > source.indexOf('discard(runtime:'))
    assert.ok(source.includes('onlyOutput: true'))
  })
})

test('a failed inventory refresh does not refuse Archive, Remove or Delete', async t => {
  for (const method of ['session/archive', 'session/remove', 'session/delete'] as const) await t.test(method, async t => {
    const { host, pointer } = await fixture(t)
    t.mock.method(SessionWorktrees.prototype, 'remember', async () => { throw new Error('Synthetic inventory refusal') })
    if (method === 'session/archive') await host.call(method, { ...pointer, archived: true })
    else if (method === 'session/remove') await host.call(method, { ...pointer, removed: true })
    else await host.call(method, pointer)
    assert.equal((await host.call('session/index', {})).data.length, 0)
  })
})

test('cleanup and Discard keep a checkout admitted while removal reads are pending', async t => {
  for (const discard of [false, true]) await t.test(discard ? 'Discard' : 'Archive', async t => {
    const { host, pointer, tree, runtime } = await fixture(t)
    let stamp = ''
    if (discard) {
      await writeFile(join(tree.path, '.env'), 'synthetic ignored file')
      await host.call('session/archive', { ...pointer, archived: true })
      stamp = (await host.call('session/worktreePreview', pointer)).stamp
    }
    const original = SessionIndex.prototype.worktreeInUse
    let admitted: ReturnType<typeof host.call<'session/create'>> | undefined
    // Start admission just after the first ownership check. Git's asynchronous
    // inventory reads let the new session attach before the removal executes.
    t.mock.method(SessionIndex.prototype, 'worktreeInUse', function (this: SessionIndex, path: string) {
      const result = original.call(this, path)
      if (!admitted) admitted = host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })
      return result
    })
    if (discard) await assert.rejects(host.call('session/discardWorktree', { ...pointer, stamp }), /still uses/)
    else {
      const result = await host.call('session/archive', { ...pointer, archived: true })
      assert.match(result?.warning ?? '', /session’s worktree was kept/)
    }
    assert.ok(admitted)
    const second = await admitted
    assert.equal(second.cwd, tree.path)
    assert.equal(await exists(tree.path), true)
    if (discard) assert.equal(await exists(join(tree.path, '.env')), true)
    assert.equal((await host.call('session/index', { archived: 'only' })).data[0]?.worktree?.state, 'kept')
  })
})

test('Team wrap archives idle members and reports a working member that stayed', async t => {
  const { host, runtime, session, pointer, repo, tree } = await fixture(t)
  await host.call('workspace/open', { path: repo })
  const team = await host.call('goal/create', { root: repo, sentence: 'Finish the synthetic Team' })
  await host.teamPlane.joinRoom(team.goal.id, runtime.info.id, String(session.id))
  const working = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })
  await host.teamPlane.joinRoom(team.goal.id, runtime.info.id, String(working.id))
  await runtime.sessions.get(String(working.id))!.send([{ type: 'text', text: 'Synthetic work still in progress' }])
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  t.after(() => t.mock.timers.reset())
  await new Promise(resolve => setTimeout(resolve, 50))
  const choices = { summary: 'The idle work is complete.', cards: [] }
  let receipt: import('@harnessdesk/protocol').GoalReceipt | undefined
  for (let attempt = 0; attempt < 5; attempt++) {
    const preview = await host.call('goal/preview', { goal: team.goal.id, choices })
    try { receipt = await host.call('goal/wrap', { goal: team.goal.id, stamp: preview.stamp, choices }); break }
    catch (error) { if (!(error instanceof Error) || !/changed while you reviewed/.test(error.message)) throw error }
  }
  assert.ok(receipt, 'the wrap settles after pending projection writes')
  assert.deepEqual(receipt.conversations, { archived: 1, stayed: 1 })
  assert.equal(runtime.archived.has(String(pointer.sessionId)), true)
  assert.equal(runtime.archived.has(String(working.id)), false)
  assert.equal(await exists(tree.path), true)
})
