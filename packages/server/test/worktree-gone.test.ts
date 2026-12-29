import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, chmod, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { describe, test } from 'node:test'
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
/** As the Finder or `rm -r` does it: Git is not told. */
const deleteFolder = (path: string) => rm(path, { recursive: true })
/** Error text that is for a program and not for a person. */
const RAW = /ENOENT|EACCES|no such file|realpath|Command failed/i

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hd-worktree-gone-')))
  const repo = join(root, 'repo'), home = join(root, 'home')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  await writeFile(join(repo, 'tracked.txt'), 'original\n'); await writeFile(join(repo, '.gitignore'), '.env\n')
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Synthetic initial commit')
  const host = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'),
    libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }) })
  const runtime = new FakeRuntime()
  host.register(runtime)
  t.after(async () => { await host.dispose(); await rm(root, { recursive: true, force: true }) })
  await host.start()
  const worktrees = new Worktrees(home), tree = await worktrees.create(repo, { name: 'Synthetic task' })
  // Another worktree whose folder is out of reach: what is done for the first must never reach its entry.
  const other = await worktrees.create(repo, { name: 'Neighbour task' })
  await rename(other.path, join(root, 'neighbour-elsewhere'))
  await writeFile(join(tree.path, 'tracked.txt'), 'committed on the branch\n'); git(tree.path, 'commit', '-qam', 'Synthetic work')
  const tip = git(tree.path, 'rev-parse', 'HEAD'), entry = git(tree.path, 'rev-parse', '--path-format=absolute', '--git-dir')
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })
  const pointer = { runtime: runtime.info.id, sessionId: session.id }
  const row = async () => {
    const { data } = await host.call('session/index', {})
    return data.find(one => one.id === session.id)
  }
  for (let left = 250; left && (await row())?.worktree?.state !== 'present'; left--) await new Promise(resolve => setTimeout(resolve, 20))
  return { root, repo, home, host, runtime, tree, tip, entry, pointer, row,
    archive: () => host.call('session/archive', { ...pointer, archived: true }),
    restore: () => host.call('session/archive', { ...pointer, archived: false }),
    /** Archived while it held an `.env`, so it was kept. */
    keep: async () => { await writeFile(join(tree.path, '.env'), 'synthetic value'); await host.call('session/archive', { ...pointer, archived: true }) },
    /** Of the other worktree Git still knows everything, and of the branch as well. */
    untouched: () => {
      assert.match(git(repo, 'worktree', 'list', '--porcelain'), new RegExp(`${basename(other.path)}\\n`))
      assert.equal(git(repo, 'rev-parse', tree.branch!), tip)
    } }
}
type Fixture = Awaited<ReturnType<typeof fixture>>
const isBack = async ({ tree, tip, untouched }: Fixture) => {
  assert.equal(git(tree.path, 'branch', '--show-current'), tree.branch)
  assert.equal(git(tree.path, 'rev-parse', 'HEAD'), tip)
  assert.equal(git(tree.path, 'status', '--porcelain'), '')
  untouched()
}

describe('a worktree whose folder was deleted without Git', { concurrency: 4 }, () => {
  test('Restore puts it back, whether Archive had kept it or not', async t => {
    for (const kept of [true, false]) await t.test(kept ? 'kept' : 'not kept', async t => {
      const f = await fixture(t)
      if (kept) await f.keep()
      await deleteFolder(f.tree.path)
      if (!kept) await f.archive()
      assert.equal(await f.restore(), null)
      await isBack(f)
      assert.equal((await f.row())?.cwd, f.tree.path)
    })
  })

  test('Recreate puts it back', async t => {
    const f = await fixture(t)
    await deleteFolder(f.tree.path)
    assert.equal((await f.host.call('session/restoreWorktree', f.pointer)).cwd, f.tree.path)
    await isBack(f)
  })

  test('two presses at once put it back once', async t => {
    const f = await fixture(t)
    await deleteFolder(f.tree.path)
    await f.archive()
    assert.deepEqual(await Promise.all([f.restore(), f.restore()]), [null, null])
    await isBack(f)
  })

  test('Git’s entry stays while the folder may only be out of reach, and Restore brings the chat back without it', async t => {
    const cases: Record<string, { readonly away: (f: Fixture) => Promise<unknown>; readonly back: (f: Fixture) => Promise<unknown>; readonly said: RegExp }> = {
      'its disk is not there': { away: f => rename(dirname(f.tree.path), join(f.root, 'unplugged')), back: f => rename(join(f.root, 'unplugged'), dirname(f.tree.path)), said: /cannot be read/ },
      'Git has it locked': { away: async f => { git(f.repo, 'worktree', 'lock', f.tree.path); await deleteFolder(f.tree.path) }, back: async f => git(f.repo, 'worktree', 'unlock', f.tree.path), said: /locked/ },
      ...(process.platform === 'win32' || process.getuid?.() === 0 ? {} : {
        'the folder it is in cannot be read': { away: f => chmod(dirname(f.tree.path), 0), back: f => chmod(dirname(f.tree.path), 0o755), said: /cannot be read/ },
      }),
    }
    for (const [name, { away, back, said }] of Object.entries(cases)) await t.test(name, async t => {
      const f = await fixture(t)
      await away(f)
      t.after(async () => { await back(f).catch(() => {}) })
      await f.archive()
      const answer = await f.restore()
      assert.match(answer?.warning ?? '', /^This conversation opens in the main checkout, because .+; archive and restore it once that is settled to get its worktree back\.$/)
      assert.match(answer!.warning!, said)
      assert.doesNotMatch(answer!.warning!, RAW)
      assert.equal((await f.row())?.cwd, f.repo)
      assert.equal((await f.row())?.archived ?? false, false)
      assert.equal(await exists(join(f.entry, 'HEAD')), true)
      const read = await f.host.call('session/read', f.pointer)
      assert.equal(read.cwd, f.repo); assert.equal(read.worktreeWarning, answer!.warning)
      assert.equal((await f.host.call('session/resume', f.pointer)).cwd, f.repo)

      await back(f)
      await f.host.call('session/read', f.pointer)
      assert.equal((await f.row())?.cwd, f.repo, 'a chat at work in the main checkout is not moved by reading it')
      await f.archive()
      assert.equal(await f.restore(), null)
      await isBack(f)
      assert.equal((await f.row())?.cwd, f.tree.path)
    })
  })

  test('commits that only Git’s entry has are named and stay', async t => {
    const f = await fixture(t)
    git(f.tree.path, 'checkout', '-q', '--detach')
    await writeFile(join(f.tree.path, 'tracked.txt'), 'on no branch\n'); git(f.tree.path, 'commit', '-qam', 'On no branch')
    const loose = git(f.tree.path, 'rev-parse', 'HEAD')
    git(f.tree.path, 'checkout', '-q', f.tree.branch!)
    await f.keep()
    await deleteFolder(f.tree.path)
    const review = await f.host.call('session/keptWorktreeReview', f.pointer)
    assert.equal(review.gone, true)
    assert.deepEqual(review.own, [`commit ${loose.slice(0, 10)}`]); assert.equal(review.stamp, null)
    await assert.rejects(f.host.call('session/discardIgnoredWorktree', { ...f.pointer, stamp: 'gone' }), new RegExp(loose.slice(0, 10)))
    assert.match((await f.restore())?.warning ?? '', new RegExp(`commit ${loose.slice(0, 10)}`))
    assert.equal(await exists(join(f.entry, 'logs', 'HEAD')), true)
    f.untouched()
  })

  test('the project folder is away: the chat comes back, and nothing is made or dropped', async t => {
    const f = await fixture(t), away = join(f.root, 'moved')
    await f.archive()
    await rename(f.repo, away)
    t.after(async () => { await rename(away, f.repo).catch(() => {}) })
    const answer = await f.restore()
    assert.match(answer?.warning ?? '', /the project is no longer at/)
    assert.doesNotMatch(answer!.warning!, RAW)
    assert.equal((await f.row())?.id, f.pointer.sessionId)
    assert.equal(await exists(f.repo), false)
  })
})

/** Git's record of the worktree, where HarnessDesk puts one that holds nothing of its own. */
const recordAside = async (f: Fixture): Promise<string | null> => {
  const home = join(f.repo, '.git', 'harnessdesk-worktrees')
  for (const one of await readdir(home).catch(() => [])) if (await exists(join(home, one, basename(f.entry), 'HEAD'))) return join(home, one, basename(f.entry))
  return null
}

describe('Git’s record of a worktree whose folder is not there', { concurrency: 4 }, () => {
  const withLibrary = async (f: Fixture) => {
    const lib = join(f.root, 'lib'), inner = join(f.tree.path, 'lib')
    execFileSync('git', ['init', '-q', '-b', 'main', lib])
    await writeFile(join(lib, 'a.txt'), 'a\n'); git(lib, 'add', '.'); git(lib, 'commit', '-qm', 'Library')
    git(f.tree.path, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'lib'); git(f.tree.path, 'commit', '-qm', 'Use the library')
    return inner
  }
  const holds: Record<string, (f: Fixture) => Promise<{ readonly own: string; readonly there: () => string; readonly is: string }>> = {
    'a commit in a submodule': async f => {
      const inner = await withLibrary(f)
      await writeFile(join(inner, 'a.txt'), 'a day of work\n'); git(inner, 'commit', '-qam', 'A day of work')
      const id = git(inner, 'rev-parse', 'HEAD')
      return { own: `commit ${id.slice(0, 10)} in lib`, is: 'commit', there: () => execFileSync('git', [`--git-dir=${join(f.entry, 'modules', 'lib')}`, `--work-tree=${f.root}`, 'cat-file', '-t', id], { encoding: 'utf8' }).trim() }
    },
    'staged work in a submodule': async f => {
      const inner = await withLibrary(f)
      await writeFile(join(inner, 'b.txt'), 'an afternoon of work\n'); git(inner, 'add', 'b.txt')
      return { own: 'staged lib/b.txt', is: 'an afternoon of work', there: () => execFileSync('git', [`--git-dir=${join(f.entry, 'modules', 'lib')}`, `--work-tree=${f.root}`, 'show', ':b.txt'], { encoding: 'utf8' }).trim() }
    },
    'staged work': async f => {
      await writeFile(join(f.tree.path, 'essay.md'), 'an afternoon of work\n'); git(f.tree.path, 'add', 'essay.md')
      return { own: 'staged essay.md', is: 'an afternoon of work', there: () => execFileSync('git', [`--git-dir=${f.entry}`, `--work-tree=${f.root}`, 'show', ':essay.md'], { encoding: 'utf8' }).trim() }
    },
  }
  for (const [what, make] of Object.entries(holds)) test(`${what}: it stays as it is, the chat opens in the main checkout, and Clear names it and waits`, async t => {
    const f = await fixture(t), { own, there, is } = await make(f)
    await f.keep()
    await deleteFolder(f.tree.path)
    const review = await f.host.call('session/keptWorktreeReview', f.pointer)
    assert.deepEqual([review.gone, review.own, review.stamp], [true, [own], null])
    await assert.rejects(f.host.call('session/discardIgnoredWorktree', { ...f.pointer, stamp: 'gone' }), (error: Error) => error.message.includes(own))
    const { warning } = await f.restore() ?? {}
    assert.ok(warning?.startsWith('This conversation opens in the main checkout, because ') && warning.includes(own), warning ?? '')
    assert.equal((await f.row())?.cwd, f.repo)
    assert.equal(there(), is)
    assert.equal(await recordAside(f), null)
  })

  test('a submodule with nothing of its own holds nothing back, nor does a branch that has moved on since', async t => {
    const f = await fixture(t)
    await withLibrary(f)
    await f.keep()
    await deleteFolder(f.tree.path)
    git(f.repo, 'update-ref', `refs/heads/${f.tree.branch}`, git(f.repo, 'commit-tree', '-p', f.tree.branch!, '-m', 'Moved on', 'main^{tree}'))
    assert.deepEqual((await f.host.call('session/keptWorktreeReview', f.pointer)).own, [])
    assert.equal(await f.restore(), null)
    assert.equal((await f.row())?.cwd, f.tree.path)
  })

  test('a folder that was only dragged elsewhere never shares a record with the new worktree, and can be joined to its own again', async t => {
    const f = await fixture(t), elsewhere = join(f.root, 'dragged')
    await f.keep()
    await writeFile(join(f.tree.path, 'draft.txt'), 'a draft\n')
    await rename(f.tree.path, elsewhere)
    assert.equal(await f.restore(), null)
    await isBack(f)
    assert.throws(() => git(elsewhere, 'status'), 'Git does not take the old folder for the new worktree')
    git(f.repo, 'worktree', 'prune', '--expire', 'now'); git(f.repo, 'gc', '-q', '--prune=now')
    assert.throws(() => git(elsewhere, 'status'), 'nor later on')
    assert.match(await readFile(join(f.entry, 'locked'), 'utf8'), /harnessdesk-worktrees/, 'where the old folder leads, it says where its record is')
    // As that text says.
    const aside = await recordAside(f)
    await rm(f.entry, { recursive: true }); await rename(aside!, f.entry); git(elsewhere, 'worktree', 'repair')
    assert.match(git(elsewhere, 'status', '--porcelain'), /draft\.txt/)
    assert.equal(git(f.tree.path, 'status', '--porcelain'), '')
  })

  test('a record that a crash left without its name gets it back before another worktree is made', async t => {
    const f = await fixture(t), name = basename(f.entry)
    await f.keep()
    await rename(f.tree.path, join(f.root, 'dragged'))
    await f.restore()
    // As it is between the two steps.
    const aside = dirname((await recordAside(f))!)
    await rename(f.entry, join(aside, '.name'))
    await deleteFolder(f.tree.path)
    await f.archive(); await f.restore()
    assert.deepEqual(await readdir(f.entry), ['locked'])
    assert.notEqual(git(f.tree.path, 'rev-parse', '--git-dir').split('/').at(-1), name)
    await rename(f.entry, join(aside, '.name'))
    const made = await new Worktrees(f.home).create(f.repo, { name: 'Synthetic task' })
    assert.deepEqual(await readdir(f.entry), ['locked'])
    assert.notEqual(git(made.path, 'rev-parse', '--git-dir').split('/').at(-1), name)
  })

  test('one that Git let go of itself does not leave its name to the new worktree either', async t => {
    const f = await fixture(t), elsewhere = join(f.root, 'dragged')
    await f.keep()
    await rename(f.tree.path, elsewhere)
    git(f.repo, 'worktree', 'prune', '--expire', 'now')
    assert.equal(await f.restore(), null)
    assert.equal(git(f.tree.path, 'branch', '--show-current'), f.tree.branch)
    assert.throws(() => git(elsewhere, 'status'))
  })

  test('a put-back that Git refuses leaves the record where it was', async t => {
    const f = await fixture(t)
    await f.keep()
    await rename(f.tree.path, join(f.root, 'dragged'))
    // Another program holds the branch's name in a way that only stops a checkout.
    await writeFile(join(f.repo, '.git', 'info', 'attributes'), '* filter=broken\n')
    git(f.repo, 'config', 'filter.broken.smudge', 'false'); git(f.repo, 'config', 'filter.broken.required', 'true')
    assert.match((await f.restore())?.warning ?? '', /main checkout/)
    assert.equal(await recordAside(f), null)
    assert.equal(git(join(f.root, 'dragged'), 'branch', '--show-current'), f.tree.branch)
  })

  test('a folder that Git knows at another place is not gone', async t => {
    const f = await fixture(t), moved = join(f.root, 'moved')
    await f.keep()
    git(f.repo, 'worktree', 'move', f.tree.path, moved)
    const review = await f.host.call('session/keptWorktreeReview', f.pointer)
    assert.equal(review.gone, undefined); assert.equal(review.stamp, null); assert.ok(review.unread?.includes(moved), review.unread ?? '')
    await assert.rejects(f.host.call('session/discardIgnoredWorktree', { ...f.pointer, stamp: 'gone' }), (error: Error) => error.message.includes(moved))
    assert.equal((await f.host.call('storage/kept', {})).length, 1)
    assert.ok((await f.restore())?.warning?.includes(moved))
    assert.equal(git(moved, 'branch', '--show-current'), f.tree.branch)
  })
})

describe('the main checkout is on the branch after Bring it back', () => {
  for (const verb of ['Recreate', 'Restore'] as const) test(`${verb} opens the chat there`, async t => {
    const f = await fixture(t), said = `Its branch ${f.tree.branch} is checked out in the main checkout, so this conversation opens there.`
    await f.host.call('worktree/bringHome', { path: f.tree.path })
    if (verb === 'Recreate') assert.equal((await f.host.call('session/restoreWorktree', f.pointer)).cwd, f.repo)
    else { await f.archive(); assert.deepEqual(await f.restore(), { warning: said }) }
    const read = await f.host.call('session/read', f.pointer)
    assert.equal(read.cwd, f.repo); assert.equal(read.worktreeWarning, said)
    assert.equal(git(f.repo, 'branch', '--show-current'), f.tree.branch)
    assert.equal(await exists(f.tree.path), false)
  })
})

describe('a kept worktree whose folder is gone', { concurrency: 4 }, () => {
  const kept = async (t: { after(fn: () => Promise<void>): void }) => { const f = await fixture(t); await f.keep(); return f }

  test('one press takes it off the list, and its branch stays', async t => {
    for (const by of ['the list', 'its dialog'] as const) await t.test(by, async t => {
      const f = await kept(t)
      await deleteFolder(f.tree.path)
      assert.equal((await f.host.call('storage/kept', {})).length, 1)
      if (by === 'the list') {
        const review = await f.host.call('session/keptWorktreeReview', f.pointer)
        assert.equal(review.gone, true); assert.equal(review.unread, undefined); assert.deepEqual(review.own, [])
        // Two presses at once are one.
        await Promise.all([1, 2].map(() => f.host.call('session/discardIgnoredWorktree', { ...f.pointer, stamp: review.stamp! })))
      } else {
        const preview = await f.host.call('session/worktreePreview', f.pointer)
        assert.equal(preview.gone, true)
        assert.deepEqual(await f.host.call('session/discardWorktree', { ...f.pointer, stamp: preview.stamp }), { discarded: true })
      }
      assert.deepEqual(await f.host.call('storage/kept', {}), [])
      assert.doesNotMatch(git(f.repo, 'worktree', 'list'), /synthetic-task/)
      assert.ok(await recordAside(f), 'Git’s record of it is put aside whole')
      f.untouched()
      // It is an archived chat like any other, so Restore makes the worktree again.
      assert.equal(await f.restore(), null)
      await isBack(f)
    })
  })

  test('it stays, in plain words, while the folder may only be out of reach', async t => {
    for (const why of ['its disk is not there', 'Git has it locked'] as const) await t.test(why, async t => {
      const f = await kept(t)
      if (why === 'Git has it locked') { git(f.repo, 'worktree', 'lock', f.tree.path); await deleteFolder(f.tree.path) }
      else await rename(dirname(f.tree.path), join(f.root, 'unplugged'))
      const review = await f.host.call('session/keptWorktreeReview', f.pointer)
      assert.equal(review.stamp, null); assert.ok(review.unread); assert.doesNotMatch(review.unread, RAW)
      for (const [method, more] of [['session/worktreePreview', {}], ['session/discardIgnoredWorktree', { stamp: 'gone' }], ['session/discardWorktree', { stamp: 'gone' }]] as const) {
        const refused = await f.host.call(method, { ...f.pointer, ...more } as never).then(() => assert.fail(`${method} went on`), (error: unknown) => String(error))
        assert.doesNotMatch(refused, RAW)
      }
      assert.equal((await f.host.call('storage/kept', {})).length, 1)
      assert.equal(await exists(join(f.entry, 'HEAD')), true)
    })
  })

  test('one that is only out of reach stays on the list when its chat was restored and archived again', async t => {
    const f = await kept(t)
    await rename(dirname(f.tree.path), join(f.root, 'unplugged'))
    assert.match((await f.restore())?.warning ?? '', /main checkout/)
    await f.archive()
    assert.deepEqual((await f.host.call('storage/kept', {})).map(row => row.path), [f.tree.path])
    await rename(join(f.root, 'unplugged'), dirname(f.tree.path))
    assert.equal(await f.restore(), null)
    assert.equal(await exists(join(f.tree.path, '.env')), true)
    assert.equal((await f.row())?.cwd, f.tree.path)
  })

  test('a folder that came back out of the Trash is not taken for a gone one', async t => {
    const f = await kept(t), trash = join(f.root, 'trash')
    await mkdir(trash)
    await rename(f.tree.path, join(trash, 'it'))
    const { stamp } = await f.host.call('session/keptWorktreeReview', f.pointer)
    await rename(join(trash, 'it'), f.tree.path)
    await assert.rejects(f.host.call('session/discardIgnoredWorktree', { ...f.pointer, stamp: stamp! }))
    assert.equal(await exists(join(f.tree.path, '.env')), true)
    assert.equal(await exists(join(f.entry, 'HEAD')), true)
  })
})
