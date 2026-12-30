import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile, access, mkdir, utimes } from 'node:fs/promises'
import { symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { describe, test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { Logger } from '../src/log.js'
import { remove, Worktrees } from '../src/worktree.js'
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
  await writeFile(join(repo, 'package.json'), '{}\n')
  await writeFile(join(repo, '.gitignore'), '.env\nignored/\nnode_modules/\n')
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

/** A file in installed packages: with only such files in it, the batch may take a worktree. */
const PACKAGE = join('node_modules', 'some', 'index.js')
/** Archived when it held an `.env`, so it was kept; by now there are only packages in it. */
const keepWithPackages = async (host: Host, pointer: { runtime: never; sessionId: never } | Record<string, unknown>, path: string, text = 'synthetic package') => {
  await writeFile(join(path, '.env'), 'synthetic value')
  await host.call('session/archive', { ...pointer, archived: true } as never)
  await rm(join(path, '.env'))
  await mkdir(dirname(join(path, PACKAGE)), { recursive: true })
  await writeFile(join(path, PACKAGE), text)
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

async function detachCommit(path: string) {
  git(path, 'checkout', '--detach')
  await writeFile(join(path, 'tracked.txt'), 'synthetic detached commit\n')
  git(path, 'commit', '-am', 'Keep synthetic detached work')
}

/** A second conversation, still open, with uncommitted work in its own worktree. */
async function openNeighbour({ host, worktrees, repo, runtime }: Awaited<ReturnType<typeof fixture>>, dirty = true) {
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
const bringBack = async (host: Host, path: string) =>
  host.call('worktree/bringHome', { path, expect: (await host.call('worktree/changes', { path })).stateId! })

/** Moves a worktree out of its saved path, through Git or behind its back. */
async function moveAside(repo: string, path: string, to: string, by: 'git' | 'hand') {
  if (by === 'git') git(repo, 'worktree', 'move', path, to)
  else await rename(path, to)
}

const NOT_OURS = 'HarnessDesk cannot confirm that this folder is this conversation’s worktree, so nothing was deleted. To remove a worktree, use Remove in History’s worktree list.'
const LINKED = 'This path no longer leads to the worktree’s own folder, so nothing was deleted. If a link stands there, delete the link and use Remove again in History’s worktree list.'

/** The way out a refusal names: History's own Remove, on the folder's row. */
async function removeInHistory(host: Host, repo: string, path: string) {
  await host.call('workspace/open', { path: repo })
  const { stateId } = await host.call('git/worktreeInventory', { root: repo, path })
  await host.call('git/worktreeRemove', { root: repo, path, force: true, expect: stateId })
  assert.equal(await exists(path), false)
}
const discard = async (host: Host, pointer: { runtime: import('@harnessdesk/protocol').RuntimeId; sessionId: import('@harnessdesk/protocol').SessionId }) => {
  const { stamp } = await host.call('session/worktreePreview', pointer)
  return host.call('session/discardWorktree', { ...pointer, stamp })
}
/** Git's own entry for a worktree, and the file in it that says whose it is. */
const markOf = async (path: string) => join(resolve(path, (await readFile(join(path, '.git'), 'utf8')).replace('gitdir: ', '').trim()), 'harnessdesk')
const recordOf = (home: string, id: string) => {
  const db = new DatabaseSync(join(home, 'sessions.sqlite'))
  try { return { ...db.prepare('SELECT branch,state FROM session_worktrees WHERE id=?').get(id) } } finally { db.close() }
}
const saved = (home: string, sql: string, ...values: string[]) => {
  const db = new DatabaseSync(join(home, 'sessions.sqlite'))
  try { db.prepare(sql).run(...values) } finally { db.close() }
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

  test('batch discard only accepts reviewed packages and build output and rechecks each worktree', async t => {
    const { host, repo, runtime, tree, pointer, worktrees } = await fixture(t)
    const review = (p: typeof pointer) => host.call('session/keptWorktreeReview', p)
    const discard = (p: typeof pointer, stamp: string) =>
      host.call('session/discardIgnoredWorktree', { ...p, stamp })
    const keep = async (name: string, edit?: (path: string) => Promise<void>) => {
      const checkout = await worktrees.create(repo, { name })
      const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: checkout.path } })
      const owner = { ...pointer, sessionId: session.id }
      await keepWithPackages(host, owner, checkout.path)
      await edit?.(checkout.path)
      return { checkout, owner }
    }
    await keepWithPackages(host, pointer, tree.path)
    const eligible = await review(pointer)
    assert.ok(eligible.stamp)
    const dirty = await keep('Dirty', path => writeFile(join(path, 'untracked.txt'), 'uncommitted'))
    const dirtyReview = await review(dirty.owner)
    assert.equal(dirtyReview.modified, true)
    assert.equal(dirtyReview.stamp, null)
    const committed = await keep('Committed', async path => {
      await rm(join(path, 'node_modules'), { recursive: true })
      await writeFile(join(path, 'tracked.txt'), 'unique commit')
    })
    git(committed.checkout.path, 'commit', '-am', 'Retain synthetic commit')
    const head = git(committed.checkout.path, 'rev-parse', 'HEAD')
    const committedReview = await review(committed.owner)
    assert.deepEqual(committedReview.own, [])
    assert.ok(committedReview.stamp, 'a retained branch is sufficient')
    await discard(committed.owner, committedReview.stamp)
    assert.equal(await exists(committed.checkout.path), false)
    assert.equal(git(repo, 'rev-parse', committed.checkout.branch!), head)
    assert.equal(await host.call('session/discardWorktreeStatus', { ...committed.owner, path: committed.checkout.path }), 'removed')
    const individual = await host.call('session/worktreePreview', dirty.owner)
    await assert.rejects(discard(dirty.owner, individual.stamp), /was kept, because it has changes that are not committed: untracked\.txt\./)
    const changed = await keep('Changed')
    const confirmed = await review(changed.owner)
    assert.ok(confirmed.stamp)
    await writeFile(join(changed.checkout.path, '.env'), 'KEY=one')
    await assert.rejects(discard(changed.owner, confirmed.stamp), /was kept, because it holds \.env/)
    assert.equal(await exists(join(changed.checkout.path, '.env')), true)
    assert.equal(await host.call('session/discardWorktreeStatus', { ...changed.owner, path: changed.checkout.path }), 'kept')
    await discard(pointer, eligible.stamp)
    assert.equal(await exists(tree.path), false)
    assert.equal(git(repo, 'rev-parse', tree.branch!), tree.head)
    assert.equal((await host.call('session/index', { archived: 'only' })).data.find(row => row.id === pointer.sessionId)?.worktree?.state, 'removed')
  })

  test('batch discard takes only the conversation’s own worktree', async t => {
    for (const by of ['git', 'hand'] as const) for (const put of ['a worktree', 'a link'] as const) for (const when of ['before the review', 'after the review'] as const) await t.test(`${put} put there by ${by}, ${when}`, async t => {
      const fixed = await fixture(t)
      const { host, pointer, tree, repo, root } = fixed
      await keepWithPackages(host, pointer, tree.path, 'kept value')
      // Nothing unsaved in it, so only whose it is can keep it.
      const neighbour = await openNeighbour(fixed, false)
      const aside = join(root, 'moved-aside')
      const replace = async () => {
        await moveAside(repo, tree.path, aside, by)
        if (put === 'a link') await symlink(neighbour.tree.path, tree.path, 'junction')
        else await moveAside(repo, neighbour.tree.path, tree.path, by)
      }
      if (when === 'before the review') {
        await replace()
        await assert.rejects(host.call('session/keptWorktreeReview', pointer), { message: NOT_OURS })
      } else {
        const { stamp } = await host.call('session/keptWorktreeReview', pointer)
        assert.ok(stamp)
        await replace()
        await assert.rejects(host.call('session/discardIgnoredWorktree', { ...pointer, stamp }), { message: NOT_OURS })
        await assert.rejects(host.call('session/keptWorktreeReview', pointer), { message: NOT_OURS })
      }
      await neighbour.survives(put === 'a link' ? neighbour.tree.path : tree.path)
      assert.equal(await readFile(join(aside, PACKAGE), 'utf8'), 'kept value')
    })
  })

  test('batch discard and Discard ask whose the worktree is first, and again after the last read', async t => {
    for (const verb of ['batch discard', 'Discard'] as const) for (const when of ['first', 'after the last read'] as const) await t.test(`${verb}, ${when}`, async t => {
      const { host, pointer, tree, home } = await fixture(t)
      await keepWithPackages(host, pointer, tree.path, 'kept value')
      // The folder, its branch, commit and files all stay as reviewed: only the mark says it is another's.
      const file = await markOf(tree.path), own = await readFile(file, 'utf8')
      const another = `${JSON.stringify([pointer.runtime, 'another-conversation'])}\n`
      let reads = 0
      const index = new SessionIndex(join(home, 'sessions.sqlite'))
      try {
        const trees = new SessionWorktrees(index, home, () => [], () => false, (path, options) => remove(path, { ...options,
          verifyRemoval: async (entry, at, look) => {
            await options.verifyRemoval?.(entry, at, look)
            reads++
            if (when === 'after the last read' && reads === 1) await writeFile(file, another)
          } }))
        const ask = async (between = async () => {}) => {
          const stamp = verb === 'Discard' ? (await trees.preview(pointer.runtime, pointer.sessionId)).stamp
            : (await trees.reviewKept(pointer.runtime, pointer.sessionId)).stamp
          assert.ok(stamp)
          await between()
          await trees[verb === 'Discard' ? 'discard' : 'discardIgnored'](pointer.runtime, pointer.sessionId, stamp)
        }
        await assert.rejects(ask(when === 'first' ? () => writeFile(file, another) : undefined), { message: NOT_OURS })
        assert.equal(reads, when === 'first' ? 0 : 1, 'refused at the place this case is about')
        assert.equal(await readFile(join(tree.path, PACKAGE), 'utf8'), 'kept value')
        await writeFile(file, own)
        await ask()
        assert.equal(await exists(tree.path), false)
      } finally { index.close() }
    })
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
      assert.deepEqual(review.own, ['ignored/'])
      const individual = await host.call('session/worktreePreview', pointer)
      assert.equal(individual.holdsRepository, true)
      await assert.rejects(host.call('session/discardIgnoredWorktree', { ...pointer, stamp: individual.stamp }), /was kept, because it holds ignored\/\./)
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
    assert.ok(review.own.includes('vendor/mirror/HEAD'))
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
      await keepWithPackages(host, pointer, tree.path)
      const review = await host.call('session/keptWorktreeReview', pointer)
      assert.equal(review.modified, false)
      // Taken out of the folder, its commits are still in Git's entry for this worktree and go with it.
      assert.equal(review.holdsRepository, true)
      assert.equal(review.stamp, null)
      assert.equal((await host.call('session/worktreePreview', pointer)).holdsRepository, initialized)
      assert.equal(await exists(join(tree.path, 'component', '.git')), initialized)
    })
  })

  test('reviews a kept worktree shared with an open conversation without authorizing discard', async t => {
    const { host, pointer, tree, runtime } = await fixture(t)
    await writeFile(join(tree.path, '.env'), 'synthetic ignored file')
    const { id: sessionId } = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })
    await host.call('session/setTitle', { runtime: runtime.info.id, sessionId, title: 'Read it again' })
    await host.call('session/archive', { ...pointer, archived: true })
    const review = await host.call('session/keptWorktreeReview', pointer)
    assert.deepEqual(review.usedBy, [{ runtime: runtime.info.id, sessionId, title: 'Read it again', archived: false }])
    assert.deepEqual(review.own, ['.env'])
    assert.equal(review.stamp, null)
  })

  test('a review asked for again looks again, and names what came in between', async t => {
    const { host, pointer, tree } = await fixture(t)
    const file = join(tree.path, '.env')
    await keepWithPackages(host, pointer, tree.path)
    const first = await host.call('session/keptWorktreeReview', pointer)
    assert.ok(first.stamp)
    assert.deepEqual(await host.call('session/keptWorktreeReview', pointer), first, 'nothing changed, so it says the same')
    await writeFile(file, 'a larger value')
    const refreshed = await host.call('session/keptWorktreeReview', pointer)
    assert.equal(refreshed.stamp, null)
    assert.deepEqual(refreshed.own, ['.env'])
    await assert.rejects(host.call('session/discardIgnoredWorktree', { ...pointer, stamp: first.stamp }), /was kept, because it holds \.env/)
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

test('Bring back asks again whether a conversation works there, after its wait and right before the removal', async t => {
  await t.test('a turn that starts while it waits for another worktree', async t => {
    const { root, host, home, repo, runtime, pointer, tree } = await fixture(t)
    const other = await new Worktrees(home).create(repo, { name: 'Slow task' })
    const slow = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: other.path } })
    const shim = join(root, 'git-shim'), waiting = join(root, 'waiting'), go = join(root, 'go')
    const gitBinary = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    await mkdir(shim)
    await writeFile(join(shim, 'git'), `#!${process.execPath}
const { spawnSync } = require('node:child_process'), fs = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('remove') && args.at(-1) === ${JSON.stringify(other.path)}) {
  fs.writeFileSync(${JSON.stringify(waiting)}, '')
  while (!fs.existsSync(${JSON.stringify(go)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
}
process.exit(spawnSync(${JSON.stringify(gitBinary)}, args, { stdio: 'inherit' }).status ?? 1)
`, { mode: 0o755 })
    const originalPath = process.env.PATH
    process.env.PATH = `${shim}${delimiter}${originalPath}`
    try {
      const archived = host.call('session/archive', { runtime: runtime.info.id, sessionId: slow.id, archived: true })
      while (!await exists(waiting)) await new Promise(resolve => setTimeout(resolve, 20))
      const brought = host.call('worktree/bringHome', { path: tree.path }).then(() => 'moved', (error: Error) => error.message)
      // Its first look, at a conversation that is idle, is over before the turn starts.
      await new Promise(resolve => setTimeout(resolve, 500))
      await host.call('turn/send', { ...pointer, input: [{ type: 'text', text: 'Keep working' }] })
      await writeFile(go, '')
      await archived
      assert.match(await brought, /still working\. Bring it back once its turn ends/)
      assert.equal(await readFile(join(tree.path, 'tracked.txt'), 'utf8'), 'original\n')
    } finally { process.env.PATH = originalPath; await writeFile(go, '') }
  })
  await t.test('a turn that starts during its own checks', async t => {
    const { worktrees, repo } = await fixture(t)
    const tree = await worktrees.create(repo, { name: 'Unopened' })
    let asked = 0
    await assert.rejects(worktrees.bringHome(tree.path, [], () => { if (++asked > 1) throw new Error('A conversation is still working.') }), /nothing moved\. A conversation is still working/)
    assert.equal(await readFile(join(tree.path, 'tracked.txt'), 'utf8'), 'original\n')
    assert.equal(git(tree.path, 'status', '--porcelain'), '')
  })
})

test('batch discard looks into the folder again after Git prepares the removal', async t => {
  const { root, host, pointer, tree } = await fixture(t)
  const file = join(tree.path, '.env')
  await keepWithPackages(host, pointer, tree.path)
  const { stamp } = await host.call('session/keptWorktreeReview', pointer)
  assert.ok(stamp)
  const gitBinary = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  const shim = join(root, 'git-shim')
  await mkdir(shim)
  await writeFile(join(shim, 'git'), `#!${process.execPath}
const { spawnSync } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.some(arg => arg.startsWith('^filter'))) writeFileSync(${JSON.stringify(file)}, 'replaced')
const result = spawnSync(${JSON.stringify(gitBinary)}, args, { stdio: 'inherit' })
process.exit(result.status ?? 1)
`, { mode: 0o755 })
  const originalPath = process.env.PATH
  process.env.PATH = `${shim}${delimiter}${originalPath}`
  try {
    await assert.rejects(host.call('session/discardIgnoredWorktree', { ...pointer, stamp }), /was kept, because it holds \.env/)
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
    await keepWithPackages(host, pointer, tree.path)
    const { stamp } = await host.call('session/keptWorktreeReview', pointer)
    assert.ok(stamp)

    const change = move === 'detach' ? ['update-ref', '--no-deref', 'HEAD', head]
      : move === 'switch' ? ['symbolic-ref', 'HEAD', 'refs/heads/alternate'] : ['update-ref', 'HEAD', next]
    // By its path nothing reaches the folder during the look. Through the project's own Git folder something still can.
    const entry = git(tree.path, 'rev-parse', '--path-format=absolute', '--git-dir')
    const gitBinary = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    const shim = join(root, 'git-shim')
    await mkdir(shim)
    await writeFile(join(shim, 'git'), `#!${process.execPath}
const { spawnSync } = require('node:child_process')
const git = ${JSON.stringify(gitBinary)}
const args = process.argv.slice(2)
if (args.includes('--ignored=matching')) {
  const moved = spawnSync(git, ${JSON.stringify([`--git-dir=${entry}`, ...change])}, { stdio: 'inherit' })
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
      assert.equal(await exists(join(tree.path, PACKAGE)), true)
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
