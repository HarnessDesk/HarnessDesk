import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, rm, symlink, writeFile, mkdir } from 'node:fs/promises'
import { delimiter, dirname, join, resolve } from 'node:path'
import { describe, test } from 'node:test'
import { remove, Worktrees } from '../src/worktree.js'
import { SessionWorktrees } from '../src/session-worktrees.js'
import { SessionIndex } from '../src/session-index.js'
import { git, exists, fixture, PACKAGE, keepWithPackages, openNeighbour, moveAside, NOT_OURS, discard, markOf, saved } from './fixtures/session-worktree.js'

// Each case owns its repository and desk. Tests with global mocks run after this suite has closed every fixture.
describe('what a discard takes, and what makes it ask again', { concurrency: 4 }, () => {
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
