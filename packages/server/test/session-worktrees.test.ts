import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, symlink, writeFile, access, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { Logger } from '../src/log.js'
import { Worktrees } from '../src/worktree.js'
import { SessionWorktrees } from '../src/session-worktrees.js'
import { SessionIndex } from '../src/session-index.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { HoldFake } from './fixtures/hold-runtime.js'

// On macOS /usr/bin/git launches the developer-tool shim for every probe.
// Use the same installed Git directly in this isolated test process.
if (process.platform === 'darwin') {
  const binary = execFileSync('xcrun', ['--find', 'git'], { encoding: 'utf8' }).trim()
  process.env.PATH = `${dirname(binary)}${delimiter}${process.env.PATH ?? ''}`
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Jane Doe', GIT_AUTHOR_EMAIL: 'dev@example.com',
    GIT_COMMITTER_NAME: 'Jane Doe', GIT_COMMITTER_EMAIL: 'dev@example.com' },
}).trim()
const exists = async (path: string) => access(path).then(() => true, () => false)
async function fixture(t: { after(fn: () => Promise<void>): void }, detached = false, linkedHome = false, runtime = new FakeRuntime()) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hd-session-trees-')))
  const repo = join(root, 'repo'), home = join(root, 'home')
  if (linkedHome) { await mkdir(join(root, 'data')); await symlink(join(root, 'data'), home, 'junction') }
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  await writeFile(join(repo, 'tracked.txt'), 'original\n')
  await writeFile(join(repo, '.gitignore'), '.env\nignored/\n')
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Synthetic initial commit')
  const host = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'),
    libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }) })
  host.register(runtime)
  t.after(async () => { await host.dispose(); await rm(root, { recursive: true, force: true }) })
  await host.start()
  const worktrees = new Worktrees(home)
  const tree = await worktrees.create(repo, { name: 'Synthetic task' })
  if (detached) await detachCommit(tree.path)
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })
  const pointer = { runtime: runtime.info.id, sessionId: session.id }
  return { root, repo, home, host, runtime, worktrees, tree, session, pointer }
}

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

async function detachCommit(path: string) {
  git(path, 'checkout', '--detach')
  await writeFile(join(path, 'tracked.txt'), 'synthetic detached commit\n')
  git(path, 'commit', '-am', 'Keep synthetic detached work')
}

// Each case owns its repository and desk. Tests with global mocks run below,
// after this suite has closed every fixture.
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
    assert.match((await host.call('session/delete', pointer)).warning ?? '', /was kept, because it has files Git ignores, such as installed packages\. Check it/)
    assert.equal(await exists(tree.path), true)
    const db = new DatabaseSync(join(home, 'sessions.sqlite'))
    try { assert.equal(db.prepare('SELECT state FROM session_worktrees WHERE id=?').get(pointer.sessionId)?.state, 'kept') }
    finally { db.close() }
  })

  test('an unmanaged worktree is untouched and a Git removal failure still archives', async t => {
    const { host, runtime, pointer, tree, repo, root } = await fixture(t)
    git(tree.path, 'worktree', 'lock', tree.path)
    const outcome = await host.call('session/archive', { ...pointer, archived: true })
    assert.match(outcome?.warning ?? '', /separate copy of the project was kept\. Check it in Archive on the computer/)
    assert.equal(await exists(tree.path), true)
    assert.equal((await host.call('session/index', { archived: 'only' })).data[0]?.archived, true)
    const own = join(root, 'person-checkout')
    git(repo, 'worktree', 'add', '-b', 'person-work', own)
    const conversation = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: own } })
    await host.call('session/archive', { runtime: runtime.info.id, sessionId: conversation.id, archived: true })
    assert.equal(await exists(own), true)
  })

  test('a missing retained branch reopens in the main checkout with an explanation', async t => {
    const { host, pointer, tree, repo, runtime } = await fixture(t)
    await host.call('session/archive', { ...pointer, archived: true })
    git(repo, 'branch', '-m', tree.branch!, 'retained-under-another-name')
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

  test('Discard asks again for new files inside already listed untracked or ignored directories', async t => {
    for (const directory of ['untracked', 'ignored']) await t.test(directory, async t => {
      const { host, pointer, tree } = await fixture(t)
      await mkdir(join(tree.path, directory))
      await writeFile(join(tree.path, directory, 'first.txt'), 'first synthetic file')
      await host.call('session/archive', { ...pointer, archived: true })
      const preview = await host.call('session/worktreePreview', pointer)
      await writeFile(join(tree.path, directory, 'second.txt'), 'new synthetic file')
      const result = await host.call('session/discardWorktree', { ...pointer, stamp: preview.stamp })
      assert.equal(result.discarded, false)
      assert.ok(result.preview?.stamp)
      assert.notEqual(result.preview.stamp, preview.stamp)
      assert.equal(await exists(join(tree.path, directory, 'second.txt')), true)
      assert.equal((await host.call('session/discardWorktree', { ...pointer, stamp: result.preview.stamp })).discarded, true)
    })
  })

  test('batch discard only accepts reviewed ignored files and rechecks each worktree', async t => {
    const { host, repo, runtime, tree, pointer, worktrees } = await fixture(t)
    const review = (p: typeof pointer) => host.call('session/keptWorktreeReview', p)
    const discard = (p: typeof pointer, stamp: string) =>
      host.call('session/discardIgnoredWorktree', { ...p, stamp })
    const keep = async (name: string, edit?: (path: string) => Promise<void>) => {
      const checkout = await worktrees.create(repo, { name })
      await writeFile(join(checkout.path, '.env'), 'synthetic ignored content')
      await edit?.(checkout.path)
      const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: checkout.path } })
      const owner = { ...pointer, sessionId: session.id }
      await host.call('session/archive', { ...owner, archived: true })
      return { checkout, owner }
    }
    await writeFile(join(tree.path, '.env'), 'synthetic ignored content')
    await host.call('session/archive', { ...pointer, archived: true })
    const eligible = await review(pointer)
    assert.ok(eligible.stamp && eligible.bytes && eligible.bytes > 0)
    const dirty = await keep('Dirty', path => writeFile(join(path, 'untracked.txt'), 'uncommitted'))
    const dirtyReview = await review(dirty.owner)
    assert.equal(dirtyReview.modified, true)
    assert.equal(dirtyReview.stamp, null)
    const committed = await keep('Committed', async path => {
      await rm(join(path, '.env'))
      await writeFile(join(path, 'tracked.txt'), 'unique commit')
    })
    git(committed.checkout.path, 'commit', '-am', 'Retain synthetic commit')
    const head = git(committed.checkout.path, 'rev-parse', 'HEAD')
    const committedReview = await review(committed.owner)
    assert.equal(committedReview.ignored, false)
    assert.ok(committedReview.stamp, 'a retained branch is sufficient')
    await discard(committed.owner, committedReview.stamp)
    assert.equal(await exists(committed.checkout.path), false)
    assert.equal(git(repo, 'rev-parse', committed.checkout.branch!), head)
    assert.equal(await host.call('session/discardWorktreeStatus', { ...committed.owner, path: committed.checkout.path }), 'removed')
    const individual = await host.call('session/worktreePreview', dirty.owner)
    await assert.rejects(discard(dirty.owner, individual.stamp), /Review/)
    const changed = await keep('Changed')
    const confirmed = await review(changed.owner)
    assert.ok(confirmed.stamp)
    await writeFile(join(changed.checkout.path, '.env'), 'Synthetic ignored content')
    await assert.rejects(discard(changed.owner, confirmed.stamp), /changed/i)
    assert.equal(await exists(join(changed.checkout.path, '.env')), true)
    assert.equal(await host.call('session/discardWorktreeStatus', { ...changed.owner, path: changed.checkout.path }), 'kept')
    await discard(pointer, eligible.stamp)
    assert.equal(await exists(tree.path), false)
    assert.equal(git(repo, 'rev-parse', tree.branch!), tree.head)
    assert.equal((await host.call('session/index', { archived: 'only' })).data.find(row => row.id === pointer.sessionId)?.worktree?.state, 'removed')
  })

  test('a repository in ignored content requires individual discard', async t => {
    for (const kind of ['clone', 'bare', 'gitfile'] as const) await t.test(kind, async t => {
      const { host, pointer, tree, root, repo } = await fixture(t)
      const folder = join(tree.path, 'ignored', 'vendor', kind)
      await mkdir(dirname(folder), { recursive: true })
      if (kind === 'gitfile') {
        git(repo, 'clone', '-q', '--separate-git-dir', join(root, 'vendor-data'), repo, folder)
      } else git(repo, 'clone', '-q', ...(kind === 'bare' ? ['--bare'] : []), repo, folder)
      if (kind === 'clone') {
        await writeFile(join(folder, 'local.txt'), 'unique vendor content')
        git(folder, 'add', 'local.txt')
        git(folder, 'commit', '-qm', 'Keep custom vendor work')
      }
      const head = git(folder, 'rev-parse', 'HEAD')
      await host.call('session/archive', { ...pointer, archived: true })
      const review = await host.call('session/keptWorktreeReview', pointer)
      assert.equal(review.stamp, null)
      assert.equal(review.holdsRepository, true)
      const individual = await host.call('session/worktreePreview', pointer)
      assert.equal(individual.holdsRepository, true)
      await assert.rejects(host.call('session/discardIgnoredWorktree', { ...pointer, stamp: individual.stamp }), /Review/)
      assert.equal(git(folder, 'rev-parse', 'HEAD'), head)
    })
  })

  test('a repository whose files are ignored one by one requires individual discard too', async t => {
    const { host, pointer, tree, repo } = await fixture(t)
    await writeFile(join(repo, '.git', 'info', 'exclude'), 'vendor/mirror/*\n')
    git(repo, 'clone', '-q', '--bare', repo, join(tree.path, 'vendor', 'mirror'))
    assert.match(git(tree.path, 'status', '--porcelain', '--ignored=matching'), /!! vendor\/mirror\/HEAD$/m)
    await host.call('session/archive', { ...pointer, archived: true })
    const review = await host.call('session/keptWorktreeReview', pointer)
    assert.equal(review.modified, false)
    assert.equal(review.holdsRepository, true)
    assert.equal(review.stamp, null)
  })

  test('Discard names files inside a submodule and asks again for one saved since', async t => {
    const { host, pointer, tree, repo, root } = await fixture(t)
    const source = join(root, 'component-source')
    git(repo, 'clone', '-q', repo, source)
    git(tree.path, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'component')
    git(tree.path, 'commit', '-qm', 'Track the component')
    await writeFile(join(tree.path, 'component', 'draft.txt'), 'first draft')
    await host.call('session/archive', { ...pointer, archived: true })
    const preview = await host.call('session/worktreePreview', pointer)
    assert.deepEqual(preview.changes.files, ['component/draft.txt'])
    assert.equal(preview.holdsRepository, true)
    await writeFile(join(tree.path, 'component', '.env'), 'synthetic value')
    const changed = await host.call('session/discardWorktree', { ...pointer, stamp: preview.stamp })
    assert.equal(changed.discarded, false)
    assert.deepEqual(changed.preview?.changes.ignored, ['component/.env'])
    assert.equal(await exists(join(tree.path, 'component', '.env')), true)
    assert.equal((await host.call('session/discardWorktree', { ...pointer, stamp: changed.preview!.stamp })).discarded, true)
    assert.equal(await exists(tree.path), false)
  })

  test('an initialized submodule requires individual discard even when clean', async t => {
    for (const initialized of [true, false]) await t.test(initialized ? 'initialized' : 'deinitialized', async t => {
      const { host, pointer, tree, repo, root } = await fixture(t)
      const source = join(root, 'component-source')
      git(repo, 'clone', '-q', repo, source)
      git(tree.path, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'component')
      git(tree.path, 'commit', '-qm', 'Track the component')
      if (!initialized) git(tree.path, 'submodule', 'deinit', '--', 'component')
      await writeFile(join(tree.path, '.env'), 'synthetic ignored file')
      await host.call('session/archive', { ...pointer, archived: true })
      const review = await host.call('session/keptWorktreeReview', pointer)
      assert.equal(review.modified, false)
      assert.equal(review.holdsRepository, initialized)
      assert.equal(review.stamp === null, initialized)
      assert.equal((await host.call('session/worktreePreview', pointer)).holdsRepository, initialized)
      assert.equal(await exists(join(tree.path, 'component', '.git')), initialized)
    })
  })

  test('reviews a kept worktree shared with an open conversation without authorizing discard', async t => {
    const { host, pointer, tree, runtime } = await fixture(t)
    await writeFile(join(tree.path, '.env'), 'synthetic ignored file')
    await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })
    await host.call('session/archive', { ...pointer, archived: true })
    const review = await host.call('session/keptWorktreeReview', pointer)
    assert.equal(review.inUse, true)
    assert.equal(review.ignored, true)
    assert.ok(review.bytes && review.bytes > 0)
    assert.equal(review.stamp, null)
  })

  test('reuses the review on a second visit but invalidates it after a discard refusal', async t => {
    const { host, pointer, tree } = await fixture(t)
    const file = join(tree.path, '.env')
    await writeFile(file, 'first')
    await host.call('session/archive', { ...pointer, archived: true })
    const first = await host.call('session/keptWorktreeReview', pointer)
    assert.ok(first.stamp)
    await writeFile(file, 'a larger value')
    assert.deepEqual(await host.call('session/keptWorktreeReview', pointer), first)
    await assert.rejects(host.call('session/discardIgnoredWorktree', { ...pointer, stamp: first.stamp }), /changed/i)
    const refreshed = await host.call('session/keptWorktreeReview', pointer)
    assert.notEqual(refreshed.stamp, first.stamp)
    assert.ok(refreshed.bytes! > first.bytes!)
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
        try { await new SessionWorktrees(index, home, () => false).cleanup(pointer.runtime, pointer.sessionId) }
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
    const { readFile } = await import('node:fs/promises')
    const source = await readFile(new URL('../../src/session-worktrees.ts', import.meta.url), 'utf8')
    assert.equal((source.match(/force:\s*true/g) ?? []).length, 2)
    assert.ok(source.includes('dirty ? { force: true, expectedInventory: approved.key }'))
    assert.ok(source.lastIndexOf('force: true') > source.indexOf('discard(runtime:'))
    assert.ok(source.includes('keepIgnored: true'))
  })
})

test('batch discard checks the inventory after Git prepares the removal', async t => {
  const { root, host, pointer, tree } = await fixture(t)
  const file = join(tree.path, '.env')
  await writeFile(file, 'original')
  await host.call('session/archive', { ...pointer, archived: true })
  const { stamp } = await host.call('session/keptWorktreeReview', pointer)
  assert.ok(stamp)
  const gitBinary = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  const shim = join(root, 'git-shim')
  await mkdir(shim)
  await writeFile(join(shim, 'git'), `#!${process.execPath}
const { spawnSync } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.includes(${JSON.stringify('^filter\\.')})) writeFileSync(${JSON.stringify(file)}, 'replaced')
const result = spawnSync(${JSON.stringify(gitBinary)}, args, { stdio: 'inherit' })
process.exit(result.status ?? 1)
`, { mode: 0o755 })
  const originalPath = process.env.PATH
  process.env.PATH = `${shim}${delimiter}${originalPath}`
  try {
    await assert.rejects(host.call('session/discardIgnoredWorktree', { ...pointer, stamp }), /changed/i)
    assert.equal(await readFile(file, 'utf8'), 'replaced')
  } finally {
    process.env.PATH = originalPath
  }
})

test('batch discard leaves a checkout whose HEAD or branch changes during the final scan', async t => {
  for (const move of ['detach', 'switch', 'advance'] as const) await t.test(move, async t => {
    const { root, host, pointer, tree } = await fixture(t)
    const head = git(tree.path, 'rev-parse', 'HEAD')
    const next = git(tree.path, 'commit-tree', 'HEAD^{tree}', '-p', head, '-m', 'Advance without editing files')
    git(tree.path, 'branch', 'alternate', head)
    await writeFile(join(tree.path, '.env'), 'synthetic ignored file')
    await host.call('session/archive', { ...pointer, archived: true })
    const { stamp } = await host.call('session/keptWorktreeReview', pointer)
    assert.ok(stamp)

    const change = move === 'detach' ? ['update-ref', '--no-deref', 'HEAD', head]
      : move === 'switch' ? ['symbolic-ref', 'HEAD', 'refs/heads/alternate'] : ['update-ref', 'HEAD', next]
    const gitBinary = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    const shim = join(root, 'git-shim')
    await mkdir(shim)
    await writeFile(join(shim, 'git'), `#!${process.execPath}
const { spawnSync } = require('node:child_process')
const git = ${JSON.stringify(gitBinary)}
const args = process.argv.slice(2)
if (args.includes('--others') && args.includes('--ignored')) {
  const moved = spawnSync(git, ${JSON.stringify(['-C', tree.path, ...change])}, { stdio: 'inherit' })
  if (moved.status !== 0) process.exit(moved.status ?? 1)
}
const called = spawnSync(git, args, { stdio: 'inherit' })
process.exit(called.status ?? 1)
`, { mode: 0o755 })
    const originalPath = process.env.PATH
    process.env.PATH = `${shim}${delimiter}${originalPath}`
    try {
      await assert.rejects(host.call('session/discardIgnoredWorktree', { ...pointer, stamp }), /changed/i)
      assert.equal(git(tree.path, 'rev-parse', 'HEAD'), move === 'advance' ? next : head)
      assert.equal(git(tree.path, 'branch', '--show-current'), move === 'detach' ? '' : move === 'switch' ? 'alternate' : tree.branch)
      assert.equal(await exists(join(tree.path, '.env')), true)
    } finally {
      process.env.PATH = originalPath
    }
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
      assert.match(result?.warning ?? '', /separate copy of the project was kept/)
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
