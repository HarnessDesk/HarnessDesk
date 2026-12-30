import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import { chmod, link, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { add, inventory, inventoryOf, list, move, prune, remove, setLock } from '../src/git-worktree.js'
import { createDetached, list as sessionList, removeCheckoutsLeftBehind, repositoryOf, Worktrees, worktreeHome } from '../src/worktree.js'
import type { HostContext } from '../src/methods/context.js'
import { gitMethods } from '../src/methods/git.js'
import { worktreeMethods } from '../src/methods/worktrees.js'
import { StillRunning, type RunsHere } from '../src/still-running.js'
import { captureShellProject, shellProjectUnchanged } from '../src/shell-project.js'

/**
 * The client's worktree verbs against real repositories.
 *
 * The properties held are this module's own promises: the listing tells the
 * whole truth about each checkout (which is main, which one we are reading
 * from, what it is holding, whether it is locked or already lost), a new
 * worktree lands beside the repository and nowhere else, the main checkout is
 * never removed, uncommitted work is never taken without being named first,
 * and the branch survives the worktree that held it.
 */

const run = promisify(execFile)
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Ada',
  GIT_AUTHOR_EMAIL: 'dev@example.com',
  GIT_COMMITTER_NAME: 'Ada',
  GIT_COMMITTER_EMAIL: 'dev@example.com',
}
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await run('git', ['-C', cwd, ...args], { env })).stdout

const scratch: string[] = []
after(async () => {
  for (const dir of scratch) await rm(dir, { recursive: true, force: true })
})

const tempDir = async (prefix = 'hd-git-worktree-'): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  scratch.push(dir)
  return dir
}

/**
 * A one-commit repository inside a parent of its own, because "beside the
 * repository" is the rule under test: the parent is the whole allowed world.
 */
const seedRepo = async (name = 'repo'): Promise<{ repo: string; beside: string; state: string }> => {
  // Canonical: git reports real paths, and on macOS the temp dir is reached
  // through a symlink — so an expectation built on the raw path would fail
  // over /var vs /private/var rather than over anything this module does.
  const beside = await realpath(await tempDir())
  const repo = join(beside, name)
  await mkdir(repo)
  await git(repo, 'init', '-q', '-b', 'main')
  await writeFile(join(repo, 'a.txt'), 'one\n')
  await git(repo, 'add', '.')
  await git(repo, 'commit', '-qm', 'root')
  return { repo, beside, state: await tempDir('hd-state-') }
}

const at = <T extends { path: string }>(worktrees: readonly T[], path: string): T | undefined =>
  worktrees.find((entry) => entry.path.endsWith(path))

/** What the interface does before it offers a removal: look, then confirm. */
const confirmed = async (path: string): Promise<string> => (await inventory(path)).stateId

const gone = async (path: string): Promise<boolean> => {
  try {
    await stat(path)
    return false
  } catch {
    return true
  }
}

test('a worktree listed in the history stays while something runs in it, also when that starts during the look', async () => {
  const { repo, beside, state } = await seedRepo()
  const ours = await createDetached(repo, { name: 'draft', at: (await git(repo, 'rev-parse', 'HEAD')).trim(), stateDir: state })
  const own = join(beside, 'own')
  await git(repo, 'worktree', 'add', '-q', '-b', 'own', own)
  for (const path of [ours, own]) for (const kind of ['task', 'working'] as const) for (const late of [false, true]) {
    let asked = 0
    class Runs extends StillRunning {
      override in(): readonly RunsHere[] { return late && asked++ === 0 ? [] : [{ kind, chat: null }] }
    }
    const ctx = {
      state: { directory: state }, workspaces: { confineGitRoot: async () => repo }, sessionWorktrees: { removedByHand: async () => {} },
      stillRunning: new Runs(() => [], { openedIn: () => [], activity: async () => ({ ids: [] }) }),
    } as unknown as HostContext
    const refused = await gitMethods['git/worktreeRemove'](ctx, { root: repo, path }).catch((error: unknown) => error)
    assert.equal(await gone(path), false, `${kind}, late: ${late}`)
    assert.match(String(refused), kind === 'task' ? /A background task still runs in .* Remove it once it is stopped\./ : /is still working\. Remove it once its turn ends\./)
    assert.equal(await git(path, 'status', '--porcelain'), '')
  }
})

for (const route of ['History', 'conversation'] as const) {
  test(`${route} removal keeps the only checkout holding a detached commit`, async () => {
    const { repo, state } = await seedRepo()
    const base = (await git(repo, 'rev-parse', 'HEAD')).trim()
    const path = await createDetached(repo, { name: 'draft', at: base, stateDir: state })
    await writeFile(join(path, 'draft.txt'), 'Saved work\n')
    await git(path, 'add', 'draft.txt')
    await git(path, 'commit', '-qm', 'Save draft')
    const head = (await git(path, 'rev-parse', 'HEAD')).trim()
    assert.notEqual(head, base)
    assert.equal(await git(path, 'status', '--porcelain'), '')
    assert.equal(await git(path, 'for-each-ref', '--contains', head), '')

    const ctx = {
      state: { directory: state },
      workspaces: { confineGitRoot: async () => repo, openRoots: async () => [repo] },
      worktrees: new Worktrees(state),
      registry: { snapshot: () => [] },
      sessionWorktrees: { removedByHand: async () => {} },
      stillRunning: new StillRunning(() => [], { openedIn: () => [], activity: async () => ({ ids: [] }) }),
    } as unknown as HostContext
    const read = async () => {
      const held = route === 'History'
        ? await gitMethods['git/worktreeInventory'](ctx, { root: repo, path })
        : await worktreeMethods['worktree/changes'](ctx, { path, forRemoval: true })
      assert.ok('stateId' in held && held.stateId)
      return held
    }
    const removeReviewed = (expect: string | undefined, force = false) => route === 'History'
      ? gitMethods['git/worktreeRemove'](ctx, { root: repo, path, expect, force })
      : worktreeMethods['worktree/remove'](ctx, { path, expect, force })

    const looked = await read()
    const removal = await removeReviewed(looked.stateId).catch((error: unknown) => error)
    assert.equal(await gone(path), false, `the only checkout was removed: ${JSON.stringify(removal)}`)
    assert.match(String(removal), /create a branch/i)
    assert.ok('removalBlocked' in looked)
    assert.match(String(looked.removalBlocked), /create a branch/i)
    await assert.rejects(() => removeReviewed(looked.stateId, true), /create a branch/i)
    assert.equal((await git(path, 'rev-parse', 'HEAD')).trim(), head)

    await git(repo, 'branch', 'saved-draft', head)
    const retained = await read()
    assert.equal('removalBlocked' in retained ? retained.removalBlocked : undefined, undefined)
    assert.deepEqual(await removeReviewed(retained.stateId), { branch: null })
    assert.equal(await gone(path), true)
    assert.equal((await git(repo, 'rev-parse', 'saved-draft')).trim(), head)
  })
}

for (const route of ['History', 'conversation'] as const) {
  test(`${route} removal names what a stopped rebase set aside, and takes no commit that came after`, async () => {
    const { repo, state } = await seedRepo()
    await writeFile(join(repo, 'b.txt'), 'one\n')
    await git(repo, 'add', '.')
    await git(repo, 'commit', '-qm', 'Second file')
    const { path } = await new Worktrees(state).create(repo, { name: 'Task' })
    await writeFile(join(path, 'a.txt'), 'on the branch\n')
    await git(path, 'commit', '-qam', 'Branch')
    await writeFile(join(repo, 'a.txt'), 'on main\n')
    await git(repo, 'commit', '-qam', 'Main')
    // Git sets this edit aside in a commit that only its record of the worktree names, and stops at the conflict.
    await writeFile(join(path, 'b.txt'), 'an edit nobody committed\n')
    await assert.rejects(git(path, 'rebase', '--autostash', 'main'))
    const entry = (await git(path, 'rev-parse', '--absolute-git-dir')).trim()
    const aside = (await readFile(join(entry, 'rebase-merge', 'autostash'), 'utf8')).trim()
    assert.equal(await git(path, 'status', '--porcelain'), 'UU a.txt\n', 'no status says that the edit is set aside')

    const ctx = {
      state: { directory: state },
      workspaces: { confineGitRoot: async () => repo, openRoots: async () => [repo] },
      worktrees: new Worktrees(state),
      registry: { snapshot: () => [] },
      sessionWorktrees: { removedByHand: async () => {} },
      stillRunning: new StillRunning(() => [], { openedIn: () => [], activity: async () => ({ ids: [] }) }),
    } as unknown as HostContext
    const read = async () => {
      const held = route === 'History'
        ? await gitMethods['git/worktreeInventory'](ctx, { root: repo, path })
        : await worktreeMethods['worktree/changes'](ctx, { path, forRemoval: true })
      assert.ok('stateId' in held && held.stateId)
      return held
    }
    const removeReviewed = (expect: string | undefined) => route === 'History'
      ? gitMethods['git/worktreeRemove'](ctx, { root: repo, path, expect, force: true })
      : worktreeMethods['worktree/remove'](ctx, { path, expect, force: true })

    const looked = await read()
    assert.equal(looked.removalBlocked, undefined)
    const named = looked.commits ?? []
    assert.ok(named.some(commit => aside.startsWith(commit.split(' ')[0]!)), `what was set aside is among ${named.join(', ') || 'nothing'}`)
    assert.equal((await read()).stateId, looked.stateId, 'the same worktree reads the same twice')

    const late = (await git(repo, 'commit-tree', '-m', 'Came after the question', 'HEAD^{tree}')).trim()
    await git(path, 'update-ref', 'refs/worktree/mine', late)
    await assert.rejects(async () => removeReviewed(looked.stateId), /changed/)
    assert.equal(await gone(path), false)
    assert.equal((await readFile(join(entry, 'rebase-merge', 'autostash'), 'utf8')).trim(), aside)

    const again = await read()
    assert.equal(again.commits?.length, named.length + 1)
    assert.ok(again.commits!.some(commit => commit.endsWith('Came after the question')))
    await removeReviewed(again.stateId)
    assert.equal(await gone(path), true)
  })
}

for (const route of ['History', 'conversation'] as const) {
  test(`${route} removal counts every commit that goes, and a yes to more than it names covers no other one`, async () => {
    const { repo, state } = await seedRepo()
    const { path } = await new Worktrees(state).create(repo, { name: 'Task' })
    const commit = async (what: string, date: string, ...parents: string[]) => (await run('git', ['-C', repo, 'commit-tree', ...parents.flatMap(parent => ['-p', parent]), '-m', what, 'HEAD^{tree}'],
      { env: { ...env, GIT_COMMITTER_DATE: date } })).stdout.trim()
    let last = 'HEAD'
    for (let at = 0; at < 20; at++) last = await commit(`Set aside ${at}`, '2030-01-01T00:00:00Z', last)
    await git(path, 'update-ref', 'refs/worktree/twenty', last)
    const ctx = {
      state: { directory: state }, workspaces: { confineGitRoot: async () => repo, openRoots: async () => [repo] }, worktrees: new Worktrees(state),
      registry: { snapshot: () => [] }, sessionWorktrees: { removedByHand: async () => {} },
      stillRunning: new StillRunning(() => [], { openedIn: () => [], activity: async () => ({ ids: [] }) }),
    } as unknown as HostContext
    const look = async () => route === 'History' ? gitMethods['git/worktreeInventory'](ctx, { root: repo, path }) : worktreeMethods['worktree/changes'](ctx, { path, forRemoval: true })
    const go = async (expect: string | undefined) => route === 'History'
      ? gitMethods['git/worktreeRemove'](ctx, { root: repo, path, force: true, ...(expect ? { expect } : {}) }) : worktreeMethods['worktree/remove'](ctx, { path, force: true, ...(expect ? { expect } : {}) })

    const held = await look()
    assert.deepEqual([held.commits?.length, held.commitCount], [20, undefined])
    // An older one comes last, behind the twenty that are named.
    await git(path, 'update-ref', 'refs/worktree/older', await commit('Older work', '2020-01-01T00:00:00Z'))
    await assert.rejects(go(held.stateId), /changed/)
    assert.equal(await gone(path), false)

    const again = await look()
    assert.deepEqual([again.commits?.length, again.commitCount], [20, 21])
    assert.ok(!again.commits!.some(line => line.endsWith('Older work')), 'it is beyond the list, and counted')
    await go(again.stateId)
    assert.equal(await gone(path), true)
  })
}

test('a worktree whose commits cannot be looked for says so, and goes only with a yes to that', async () => {
  const { repo, state } = await seedRepo()
  const { path } = await new Worktrees(state).create(repo, { name: 'Task' })
  await rm(join((await git(path, 'rev-parse', '--absolute-git-dir')).trim(), 'logs', 'HEAD'))
  const held = await inventoryOf(repo, path, state)
  assert.match(held.commitsUnread ?? '', /Git has no record of the commits it was at/)
  await assert.rejects(remove(repo, path, true, undefined, state), /has commits that could not be looked for in it/)
  assert.equal(await gone(path), false)
  await remove(repo, path, true, held.stateId, state)
  assert.equal(await gone(path), true)
})

for (const whose of ['ours', 'the person’s own'] as const) test(`a yes to the commits does not take a submodule along: ${whose}`, async () => {
  const { repo, beside, state } = await seedRepo()
  const inside = join(beside, 'inside')
  await git(beside, 'clone', '-q', repo, inside)
  await git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inside, 'inside')
  await git(repo, 'commit', '-qm', 'Submodule')
  const { path } = whose === 'ours' ? await new Worktrees(state).create(repo, { name: 'Task' }) : await add(repo, 'mine', { kind: 'new', branch: 'mine' }, state)
  // A commit on a branch of the submodule, which is back where the project has it: no status and no inventory tells.
  await git(path, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '-q', 'inside')
  const sub = join(path, 'inside'), before = (await git(sub, 'rev-parse', 'HEAD')).trim()
  await git(sub, 'switch', '-qc', 'work')
  await git(sub, 'commit', '-q', '--allow-empty', '-m', 'Not pushed')
  await git(sub, 'checkout', '-q', before)
  await git(path, 'update-ref', 'refs/worktree/kept', (await git(repo, 'commit-tree', '-m', 'Set aside', 'HEAD^{tree}')).trim())
  const held = await inventoryOf(repo, path, state)
  assert.equal(held.changeCount, 0)
  assert.equal(held.commits?.length, 1)
  await assert.rejects(remove(repo, path, true, held.stateId, state), whose === 'ours'
    ? /contains submodules, so nothing was deleted\. To delete it, archive its conversation and choose Discard worktree there\./
    : /contains submodules, so nothing was deleted\. .* run git worktree remove --force in a terminal\./)
  assert.equal((await git(sub, 'log', '-1', '--format=%s', 'work')).trim(), 'Not pushed')
})

/** A worktree with a submodule that is where the project has it, one changed file, and both ways to look at it and remove it. */
const withSubmodule = async (whose: 'History' | 'History, own' | 'conversation', ...init: string[]) => {
  const { repo, beside, state } = await seedRepo()
  const origin = join(beside, 'origin')
  await git(beside, 'clone', '-q', repo, origin)
  await git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', pathToFileURL(origin).href, 'inside')
  await git(repo, 'commit', '-qm', 'Submodule')
  await git(origin, 'commit', '-q', '--allow-empty', '-m', 'Later')
  const { path } = whose === 'History, own' ? await add(repo, 'mine', { kind: 'new', branch: 'mine' }, state) : await new Worktrees(state).create(repo, { name: 'Task' })
  await git(path, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '-q', ...init, 'inside')
  await writeFile(join(path, 'a.txt'), 'changed\n')
  const ctx = {
    state: { directory: state }, workspaces: { confineGitRoot: async () => repo, openRoots: async () => [repo] }, worktrees: new Worktrees(state),
    registry: { snapshot: () => [] }, sessionWorktrees: { removedByHand: async () => {} },
    stillRunning: new StillRunning(() => [], { openedIn: () => [], activity: async () => ({ ids: [] }) }),
  } as unknown as HostContext
  const sub = join(path, 'inside'), start = (await git(sub, 'rev-parse', 'HEAD')).trim()
  /** A commit on a branch of its own, and the submodule back where the project has it: no status tells. */
  const commit = async (what: string): Promise<string> => {
    await git(sub, 'switch', '-q', '-C', 'work')
    await git(sub, 'commit', '-q', '--allow-empty', '-m', what)
    const made = (await git(sub, 'rev-parse', 'HEAD')).trim()
    await git(sub, 'checkout', '-q', start)
    return made
  }
  return { path, sub, commit,
    look: async () => whose === 'conversation' ? worktreeMethods['worktree/changes'](ctx, { path, forRemoval: true }) : gitMethods['git/worktreeInventory'](ctx, { root: repo, path }),
    go: async (expect: string | undefined) => {
      const yes = { path, force: true, ...(expect ? { expect } : {}) }
      return whose === 'conversation' ? worktreeMethods['worktree/remove'](ctx, yes) : gitMethods['git/worktreeRemove'](ctx, { root: repo, ...yes })
    } }
}
for (const whose of ['History', 'History, own', 'conversation'] as const) {
  test(`${whose}: beside a changed file, the question names a commit only a submodule has, and holds the yes to it`, async () => {
    const { path, sub, commit, look, go } = await withSubmodule(whose), before = await look()
    assert.equal(before.submoduleCommits, undefined)
    const made = await commit('Not pushed')
    await assert.rejects(go(before.stateId), /changed/)
    assert.equal(await gone(path), false)
    const held = await look()
    assert.deepEqual(held.submoduleCommits, { named: [`${made.slice(0, 10)} in inside: Not pushed`], count: 1 })
    const next = await commit('Nor this')
    await assert.rejects(go(held.stateId), /changed/)
    // Taken out of the folder again, its repository still goes with the worktree.
    await git(path, 'submodule', 'deinit', '-q', '-f', 'inside')
    const last = await look()
    assert.deepEqual(last.submoduleCommits?.named, [`${next.slice(0, 10)} in inside: Nor this`, `${made.slice(0, 10)} in inside: Not pushed`])
    assert.equal(await gone(join(sub, '.git')), true)
    await go(last.stateId)
    assert.equal(await gone(path), true)
  })

  test(`${whose}: a submodule whose commits cannot be looked for keeps the worktree, with the reason`, async () => {
    const { path, sub, look, go } = await withSubmodule(whose), before = await look()
    await rm(join((await git(sub, 'rev-parse', '--absolute-git-dir')).trim(), 'logs'), { recursive: true })
    const why = /The worktree stays, because the commits only its submodule inside has could not be looked for: Git has no record of the commits .* run git worktree remove --force in a terminal\./
    await assert.rejects(look(), why)
    await assert.rejects(go(before.stateId), why)
    assert.equal(await gone(path), false)
  })
}

test('a submodule of which only the last commit was fetched has none of its own', async () => {
  const { path, sub, look, go } = await withSubmodule('conversation', '--depth', '1')
  assert.equal((await git(sub, 'rev-parse', '--is-shallow-repository')).trim(), 'true')
  assert.equal((await git(sub, 'rev-list', 'HEAD', '--not', '--remotes')).trim().split('\n').length, 1, 'no branch it fetched has it')
  const held = await look()
  assert.equal(held.submoduleCommits, undefined)
  await go(held.stateId)
  assert.equal(await gone(path), true)
})

test('a folder of the person’s own does not go while only its record has a commit, unless they were shown it', async () => {
  const { repo, state } = await seedRepo()
  const { path } = await add(repo, 'mine', { kind: 'new', branch: 'mine' }, state)
  await git(path, 'update-ref', 'refs/worktree/kept', (await git(repo, 'commit-tree', '-m', 'Set aside', 'HEAD^{tree}')).trim())
  await assert.rejects(remove(repo, path, false, undefined, state), /has 1 commit no branch has in it/)
  assert.equal(await gone(path), false)
  await remove(repo, path, false, (await inventoryOf(repo, path, state)).stateId, state)
  assert.equal(await gone(path), true)
})

for (const verb of ['Removing', 'Pruning'] as const) {
  test(`${verb} a missing checkout keeps its only detached commit`, async () => {
    const { repo, state } = await seedRepo()
    const { path } = await add(repo, 'draft', { kind: 'detach', at: 'HEAD' }, state)
    await git(path, 'commit', '--allow-empty', '-qm', 'Save draft')
    const head = (await git(path, 'rev-parse', 'HEAD')).trim()
    // The folder has already gone; the registered HEAD still holds the commit.
    await rm(path, { recursive: true })
    await git(repo, 'config', 'gc.worktreePruneExpire', 'now')
    const drop = () => verb === 'Removing' ? remove(repo, path, false, 'gone', state) : prune(repo, state)

    if (verb === 'Removing') await assert.rejects(drop, /create a branch/i)
    else assert.match(JSON.stringify(await drop()), /create branch here/i)
    assert.equal(at(await list(repo, state), '/draft')?.head, head)

    await git(repo, 'branch', 'saved-draft', head)
    await drop()
    assert.equal(at(await list(repo, state), '/draft'), undefined)
  })
}

/** Work that only Git's record of a worktree has, once its folder is gone. Each answers with what names it. */
const ONLY_THERE: Readonly<Record<string, (path: string, repo: string) => Promise<string>>> = {
  'a staged file': async path => {
    await writeFile(join(path, 'a.txt'), 'an hour of work\n')
    await git(path, 'add', 'a.txt')
    return 'a.txt'
  },
  'a commit under a ref of its own': async (path, repo) => {
    const kept = (await git(repo, 'commit-tree', '-m', 'Set aside', 'HEAD^{tree}')).trim()
    await git(path, 'update-ref', 'refs/worktree/kept', kept)
    return kept.slice(0, 10)
  },
  'what a stopped rebase set aside': async (path, repo) => {
    await writeFile(join(path, 'a.txt'), 'on the branch\n')
    await git(path, 'commit', '-qam', 'Branch')
    await writeFile(join(repo, 'a.txt'), 'on main\n')
    await git(repo, 'commit', '-qam', 'Main')
    await writeFile(join(path, 'b.txt'), 'an edit nobody committed\n')
    await assert.rejects(git(path, 'rebase', '--autostash', 'main'))
    await git(path, 'add', '-A') // The conflict is settled, and what was set aside waits for the end.
    return (await readFile(join((await git(path, 'rev-parse', '--absolute-git-dir')).trim(), 'rebase-merge', 'autostash'), 'utf8')).trim().slice(0, 10)
  },
  'a commit of a submodule': async path => {
    await git(path, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '-q', 'inside')
    await git(join(path, 'inside'), 'commit', '-q', '--allow-empty', '-m', 'Not pushed')
    const made = (await git(join(path, 'inside'), 'rev-parse', 'HEAD')).trim()
    await git(join(path, 'inside'), 'checkout', '-q', 'HEAD~1')
    return `${made.slice(0, 10)} in inside`
  },
}
for (const [what, does] of Object.entries(ONLY_THERE)) test(`a worktree whose folder is gone: ${what} is in its record alone, so Prune keeps it, and Remove asks for it by name`, async () => {
  const { repo, beside, state } = await seedRepo()
  await writeFile(join(repo, 'b.txt'), 'one\n')
  await git(beside, 'clone', '-q', repo, 'inside')
  await git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', join(beside, 'inside'), 'inside')
  await git(repo, 'add', '.')
  await git(repo, 'commit', '-qm', 'Submodule')
  await git(repo, 'config', 'gc.worktreePruneExpire', 'now')
  const { path } = await add(repo, 'draft', { kind: 'new', branch: 'draft' }, state)
  const { path: empty } = await add(repo, 'empty', { kind: 'new', branch: 'empty' }, state)
  const name = await does(path, repo)
  await rm(path, { recursive: true })
  await rm(empty, { recursive: true })

  const pruned = await prune(repo, state)
  assert.ok(at(await list(repo, state), '/draft'), 'its record is still there')
  assert.deepEqual(pruned.removed, ['empty'], 'and one with nothing of its own goes')
  const said = pruned.warning ?? ''
  assert.ok(said.includes(`Kept ${path}, because only Git’s record of it has `) && said.includes(name), said)

  await assert.rejects(remove(repo, path, true, 'gone', state), /draft changed since you looked/)
  assert.ok(at(await list(repo, state), '/draft'))
  const held = await inventoryOf(repo, path, state)
  assert.ok([...held.changes.map(change => change.path), ...held.commits ?? [], ...held.submoduleCommits?.named ?? []].some(one => one.startsWith(name)), JSON.stringify(held))
  assert.deepEqual(await remove(repo, path, true, held.stateId, state), { branch: held.commits && what.includes('rebase') ? null : 'draft' })
  assert.equal(at(await list(repo, state), '/draft'), undefined)
})

for (const [what, since] of Object.entries({
  'another content': (blob: string) => `100644 ${blob} 0\ta.txt\n`,
  'another mode': (_: string, shown: string) => `100755 ${shown} 0\ta.txt\n`,
  'a conflict in it': (blob: string, shown: string) => `0 ${'0'.repeat(shown.length)} 0\ta.txt\n100644 ${shown} 2\ta.txt\n100644 ${blob} 3\ta.txt\n`,
})) test(`a worktree whose folder is gone: a yes to a staged file does not cover ${what} staged under its name since`, async () => {
  const { repo, state } = await seedRepo()
  const { path } = await add(repo, 'draft', { kind: 'new', branch: 'draft' }, state)
  await writeFile(join(path, 'a.txt'), 'an hour of work\n')
  await git(path, 'add', 'a.txt')
  const entry = (await git(path, 'rev-parse', '--absolute-git-dir')).trim(), shown = (await git(path, 'rev-parse', ':a.txt')).trim()
  await writeFile(join(repo, 'later'), 'a day of work\n')
  const blob = (await git(repo, 'hash-object', '-w', 'later')).trim()
  await rm(path, { recursive: true })
  const held = await inventoryOf(repo, path, state)
  assert.deepEqual(held.changes.map(change => change.path), ['a.txt'])

  execFileSync('git', [`--git-dir=${entry}`, 'update-index', '--index-info'], { input: since(blob, shown), env })
  await assert.rejects(remove(repo, path, true, held.stateId, state), /draft changed since you looked/)
  const again = await inventoryOf(repo, path, state)
  assert.deepEqual(again.changes.map(change => change.path), ['a.txt'])
  await remove(repo, path, true, again.stateId, state)
  assert.equal(at(await list(repo, state), '/draft'), undefined)
})

test('a missing or temporary checkout does not keep the live checkout’s commits', async () => {
  const { repo, state } = await seedRepo()
  const { path } = await add(repo, 'draft', { kind: 'detach', at: 'HEAD' }, state)
  await git(path, 'commit', '--allow-empty', '-qm', 'Save draft')
  const head = (await git(path, 'rev-parse', 'HEAD')).trim()
  const { path: missing } = await add(repo, 'missing', { kind: 'detach', at: head }, state)
  await rm(missing, { recursive: true })
  // A locked record does not advertise itself as prunable even when it is missing.
  await git(repo, 'worktree', 'lock', missing)
  for (const kind of ['check', 'flow-check']) {
    await createDetached(repo, { name: `${kind}-${head.slice(0, 12)}`, at: head, stateDir: state })
  }
  const held = await inventoryOf(repo, path, state)
  await assert.rejects(remove(repo, path, false, held.stateId, state), /create a branch/i)
  assert.equal((await git(path, 'rev-parse', 'HEAD')).trim(), head)
})

test('startup removes its interrupted check and keeps an unrelated missing checkout’s record', async () => {
  const { repo, state } = await seedRepo()
  const { path } = await add(repo, 'draft', { kind: 'detach', at: 'HEAD' }, state)
  await git(path, 'commit', '--allow-empty', '-qm', 'Save draft')
  const head = (await git(path, 'rev-parse', 'HEAD')).trim()
  await rm(path, { recursive: true })
  const base = (await git(repo, 'rev-parse', 'HEAD')).trim()
  const check = await createDetached(repo, { name: `check-${base.slice(0, 12)}`, at: base, stateDir: state, runCheck: true })

  assert.deepEqual(await removeCheckoutsLeftBehind(await realpath(state)), [check])
  assert.equal(await gone(check), true)
  assert.equal(at(await list(repo, state), '/draft')?.head, head)
})

test('Prune drops safe records and names the missing checkout that holds unique commits', async () => {
  const { repo, state } = await seedRepo()
  const { path: safe } = await add(repo, 'safe', { kind: 'detach', at: 'HEAD' }, state)
  const { path: draft } = await add(repo, 'draft', { kind: 'detach', at: 'HEAD' }, state)
  await git(draft, 'commit', '--allow-empty', '-qm', 'Save draft')
  const head = (await git(draft, 'rev-parse', 'HEAD')).trim()
  await rm(safe, { recursive: true })
  await rm(draft, { recursive: true })

  const result = await prune(repo, state)
  assert.equal(at(await list(repo, state), '/safe'), undefined)
  assert.equal(at(await list(repo, state), '/draft')?.head, head)
  assert.deepEqual(result.removed, ['safe'])
  assert.match(result.warning ?? '', /Create branch here/)
  assert.ok(result.warning?.includes(draft))
  assert.ok(result.warning?.includes(head))
})

for (const route of ['History', 'conversation'] as const) {
  for (const change of ['a new commit', 'a deleted tag'] as const) {
    test(`${route} keeps a checkout when ${change} during inventory leaves its commits unretained`, async t => {
      const { repo, state } = await seedRepo()
      const base = (await git(repo, 'rev-parse', 'HEAD')).trim()
      const path = await createDetached(repo, { name: 'draft', at: base, stateDir: state })
      const ignored = join(path, 'local')
      await writeFile(join(repo, '.git', 'info', 'exclude'), 'local\n')
      await writeFile(ignored, 'local settings\n')
      if (change === 'a deleted tag') {
        await git(path, 'commit', '--allow-empty', '-qm', 'Save draft')
        await git(path, 'tag', 'draft')
      }
      const held = await inventory(path, { allChanges: route === 'conversation' })
      let changed = false
      const read = fsPromises.lstat
      t.mock.method(fsPromises, 'lstat', (async (...args: Parameters<typeof read>) => {
        if (args[0] === ignored && !changed) {
          changed = true
          if (change === 'a new commit') await git(path, 'commit', '--allow-empty', '-qm', 'Save draft')
          else await git(repo, 'tag', '-d', 'draft')
        }
        return read(...args)
      }) as typeof read)
      syncBuiltinESMExports()
      let failure: unknown
      try {
        const drop = route === 'History'
          ? remove(repo, path, true, held.stateId, state)
          : new Worktrees(state).remove(path, { force: true, reviewedInventory: at => inventory(at.folder, { allChanges: true, entry: at.entry }) })
        failure = await drop.catch(error => error)
      } finally {
        t.mock.restoreAll()
        syncBuiltinESMExports()
      }
      assert.equal(changed, true)
      assert.equal(await gone(path), false)
      assert.match(String(failure), /create a branch/i)
      assert.notEqual((await git(path, 'rev-parse', 'HEAD')).trim(), base)
    })
  }
}

/** Runs `work` with a `git` that saves a file at the given listing of worktrees, which is how the commits are checked. */
const savedAtListing = async (base: string, at: number, file: string, work: () => Promise<unknown>) => {
  const bin = join(base, 'shim'), path = process.env['PATH'], count = join(bin, 'count')
  const real = (await run('/bin/sh', ['-c', 'command -v git'])).stdout.trim()
  await mkdir(bin)
  await writeFile(count, '')
  await writeFile(join(bin, 'git'), `#!/bin/sh
case "$*" in *"worktree list"*) echo >> '${count}'; if [ "$(($(wc -l < '${count}')))" = ${at} ]; then { echo 'my work' > '${file}'; } 2>/dev/null && : > '${bin}/saved'; fi;; esac
exec '${real}' "$@"
`, { mode: 0o755 })
  process.env['PATH'] = `${bin}:${path}`
  const failure = await work().then(() => null, error => error as Error).finally(() => { process.env['PATH'] = path })
  return { failure, saved: !await gone(join(bin, 'saved')), listings: (await readFile(count, 'utf8')).length }
}

test('Remove, not forced, takes nothing that was saved while it checks', { skip: process.platform === 'win32' }, async t => {
  for (const [whose, name] of [['HarnessDesk’s', 'notes.md'], ['the person’s', '.env']] as const) await t.test(`${whose} worktree, ${name}`, async () => {
    let saved = 0
    // The first round only counts how often a removal that goes through asks.
    for (let at = 0, last = 0; at <= last; at++) {
      const { repo, beside, state } = await seedRepo()
      await writeFile(join(repo, '.git', 'info', 'exclude'), '.env\n')
      const path = whose === 'the person’s' ? (await add(repo, 'copy', { kind: 'new', branch: 'copy' }, state)).path : (await new Worktrees(state).create(repo, { name: 'Task' })).path
      const { failure, ...did } = await savedAtListing(beside, at, join(path, name), () => remove(repo, path, false, undefined, state))
      last = Math.max(last, did.listings)
      // Where the folder has already been moved aside, saving fails, and the person's program says so.
      if (!did.saved) { assert.equal(failure, null); continue }
      saved++
      assert.ok(failure, `saved at listing ${at} of ${did.listings}`)
      assert.equal(await readFile(join(path, name), 'utf8'), 'my work\n')
    }
    assert.ok(saved > 0)
  })
})

test('detached work can be removed once a tag, remote ref, or another checkout retains it', async () => {
  const { repo, state } = await seedRepo()
  for (const keeper of ['tag', 'remote ref', 'checkout'] as const) {
    const { path } = await add(repo, 'draft', { kind: 'detach', at: 'HEAD' }, state)
    await git(path, 'commit', '--allow-empty', '-qm', `Save draft for ${keeper}`)
    const head = (await git(path, 'rev-parse', 'HEAD')).trim()
    // Use a descendant to show that the surviving ref need not point directly at HEAD.
    const { path: other } = await add(repo, 'copy', { kind: 'detach', at: head }, state)
    await git(other, 'commit', '--allow-empty', '-qm', 'Continue draft')
    const child = (await git(other, 'rev-parse', 'HEAD')).trim()
    if (keeper === 'tag') await git(repo, 'tag', '-am', 'Keep draft', 'saved', child)
    if (keeper === 'remote ref') await git(repo, 'update-ref', 'refs/remotes/origin/saved', child)
    if (keeper !== 'checkout') await git(repo, 'worktree', 'remove', other)

    const held = await inventoryOf(repo, path, state)
    assert.equal(held.removalBlocked, undefined, keeper)
    await remove(repo, path, false, held.stateId, state)
    assert.equal(await gone(path), true, keeper)
  }
})

test('losing the retaining branch after review cannot orphan the detached commit', async () => {
  const { repo, state } = await seedRepo()
  const { path } = await add(repo, 'draft', { kind: 'detach', at: 'HEAD' }, state)
  await git(path, 'commit', '--allow-empty', '-qm', 'Save draft')
  const head = (await git(path, 'rev-parse', 'HEAD')).trim()
  await git(path, 'branch', 'saved-draft')
  const held = await inventoryOf(repo, path, state)
  assert.equal(held.removalBlocked, undefined)
  await git(repo, 'branch', '-D', 'saved-draft')
  // The stash and reflog still know the commit, but neither is a durable keeper.
  await writeFile(join(path, 'a.txt'), 'Uncommitted draft\n')
  await git(path, 'stash', 'push')
  assert.equal(await confirmed(path), held.stateId)
  await assert.rejects(() => remove(repo, path, false, held.stateId, state), /create a branch/i)
  assert.equal((await git(path, 'rev-parse', 'HEAD')).trim(), head)
})

test('simultaneous removals keep one checkout holding a detached commit', async () => {
  const { repo, state } = await seedRepo()
  const base = (await git(repo, 'rev-parse', 'HEAD')).trim()
  const first = await createDetached(repo, { name: 'draft', at: base, stateDir: state })
  await git(first, 'commit', '--allow-empty', '-qm', 'Save draft')
  const head = (await git(first, 'rev-parse', 'HEAD')).trim()
  const { path: second } = await add(repo, 'copy', { kind: 'detach', at: head }, state)
  const reviewedFirst = await inventoryOf(repo, first, state)
  const reviewedSecond = await inventoryOf(repo, second, state)
  assert.equal(reviewedFirst.removalBlocked, undefined)
  assert.equal(reviewedSecond.removalBlocked, undefined)

  const shown = await confirmed(first)
  const results = await Promise.allSettled([
    new Worktrees(state).remove(first, { reviewedInventory: async ({ folder, entry }) => {
      const held = await inventory(folder, { allChanges: true, entry })
      assert.equal(held.stateId, shown)
      return held
    } }),
    remove(repo, second, false, reviewedSecond.stateId, state),
  ])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  const refused = results.find(result => result.status === 'rejected')
  assert.match(String(refused?.reason), /create a branch/i)
  const surviving = (await list(repo, state)).find(entry => !entry.isMain)
  assert.ok(surviving)
  assert.equal((await git(surviving.path, 'rev-parse', 'HEAD')).trim(), head)
})

for (const operation of ['rebase', 'bisect'] as const) {
  test(`removal keeps commits made during a ${operation}`, async () => {
    const { repo, state } = await seedRepo()
    const { path } = await add(repo, 'draft', { kind: 'new', branch: 'draft' }, state)
    const base = (await git(repo, 'rev-parse', 'HEAD')).trim()
    await git(repo, 'commit', '--allow-empty', '-qm', 'First upstream change')
    await git(repo, 'commit', '--allow-empty', '-qm', 'Second upstream change')
    if (operation === 'rebase') {
      await git(path, 'commit', '--allow-empty', '-qm', 'Save draft')
      await assert.rejects(() => git(path, 'rebase', '--exec', 'false', 'main'), /execution failed/)
    } else {
      await git(path, 'bisect', 'start', 'main', base)
      await git(path, 'commit', '--allow-empty', '-qm', 'Save draft')
    }
    const head = (await git(path, 'rev-parse', 'HEAD')).trim()
    assert.equal((await git(path, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'HEAD')
    assert.equal(await git(path, 'status', '--porcelain'), '')
    // A rebase or bisect ref in this checkout disappears with the checkout.
    await git(path, 'update-ref', operation === 'rebase' ? 'refs/rewritten/draft' : 'refs/bisect/draft', head)

    const held = await inventoryOf(repo, path, state)
    assert.match(String(held.removalBlocked), /create a branch/i)
    await assert.rejects(() => remove(repo, path, true, held.stateId, state), /create a branch/i)
    assert.equal((await git(path, 'rev-parse', 'HEAD')).trim(), head)
  })
}

// -------------------------------------------------------------------- list

test('newline-containing checkout paths stay exact through both listings and shell identity', async () => {
  const { repo, state } = await seedRepo('repo\n ')
  const home = await worktreeHome(repo, state)
  await mkdir(home, { recursive: true })
  const side = join(home, 'side\n ')
  await git(repo, 'worktree', 'add', '-q', '-b', 'harnessdesk/side', side)

  for (const from of [repo, side]) {
    assert.deepEqual(await repositoryOf(from), { root: repo, worktree: from === side })
    assert.deepEqual(
      (await list(from, state)).map((row) => [row.path, row.isMain, row.isCurrent, row.managed, row.dirty]),
      [[repo, true, from === repo, false, 0], [side, false, from === side, true, 0]],
    )
    assert.deepEqual(
      (await sessionList(from, state)).map((row) => [row.path, row.isMain, row.managed]),
      [[repo, true, false], [side, false, true]],
    )
    const identity = await captureShellProject(from)
    assert.equal(identity.project, repo)
    assert.equal(identity.checkoutRoot, from)
    assert.equal(await shellProjectUnchanged(from, identity), true)
  }
})

test('a resolved submodule main folder must belong to the repository before it can be listed or used', async () => {
  const { repo: origin, beside, state } = await seedRepo()
  const superproject = join(beside, 'super')
  await mkdir(superproject)
  await git(superproject, 'init', '-q', '-b', 'main')
  await git(superproject, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', origin, 'sub')
  const sub = join(superproject, 'sub')
  const home = await worktreeHome(sub, state)
  await mkdir(home, { recursive: true })
  const side = join(home, 'side')
  await git(sub, 'worktree', 'add', '-q', '-b', 'harnessdesk/side', side)
  const common = join(superproject, '.git', 'modules', 'sub')
  const config = join(common, 'config')
  const alias = join(beside, 'sub-link')
  await symlink(sub, alias, 'dir')

  for (const valid of ['../../../sub', alias]) {
    await git(beside, 'config', '--file', config, 'core.worktree', valid)
    assert.deepEqual(await repositoryOf(side), { root: sub, worktree: true })
    assert.equal((await list(side, state))[0]?.path, sub)
    assert.equal((await captureShellProject(side)).project, sub)
  }

  const before = await git(origin, 'status', '--porcelain=v1', '-z')
  const branches = await git(side, 'branch', '--list')
  for (const invalid of [origin, join(beside, 'missing'), side]) {
    await git(beside, 'config', '--file', config, 'core.worktree', invalid)
    assert.equal(await repositoryOf(side), null)
    await assert.rejects(list(side, state), /main checkout|repository/)
    assert.deepEqual(await sessionList(side, state), [])
    await assert.rejects(inventoryOf(side, invalid, state), /main checkout|repository/)
    await assert.rejects(add(side, 'unwanted', { kind: 'new', branch: 'unwanted' }, state), /main checkout|repository/)
    await assert.rejects(captureShellProject(side), /changed its repository/)
    assert.equal(await shellProjectUnchanged(side, { project: side, checkoutRoot: side, gitCommonDir: common }), false)
    assert.equal(await git(origin, 'status', '--porcelain=v1', '-z'), before)
    assert.equal(await git(side, 'branch', '--list'), branches)
    assert.equal(await gone(join(beside, 'unwanted')), true)
  }
})

test('the listing preserves a main checkout path ending in whitespace', async () => {
  const { repo, beside, state } = await seedRepo('repo ')
  // A trimmed sibling must never supply the main row's status or location.
  const sibling = join(beside, 'repo')
  await mkdir(sibling)
  await git(sibling, 'init', '-q', '-b', 'main')
  await writeFile(join(sibling, 'untracked.txt'), 'sibling\n')
  const home = await worktreeHome(repo, state)
  await mkdir(home, { recursive: true })
  const side = join(home, 'side')
  await git(repo, 'worktree', 'add', '-q', '-b', 'harnessdesk/side', side)

  for (const from of [repo, side]) {
    const rows = await list(from, state)
    assert.deepEqual(
      rows.map((row) => [row.path, row.isMain, row.isCurrent, row.managed, row.dirty]),
      [
        [repo, true, from === repo, false, 0],
        [side, false, from === side, true, 0],
      ],
      `read from ${from}`,
    )
  }
})

test('the listing names every checkout, which is main, and which one we are reading from', async () => {
  const { repo, state } = await seedRepo()
  await git(repo, 'branch', 'feature')
  await add(repo, 'side', { kind: 'existing', branch: 'feature' }, state)

  const fromMain = await list(repo, state)
  assert.equal(fromMain.length, 2)
  assert.equal(fromMain[0]?.isMain, true)
  assert.equal(fromMain[0]?.branch, 'main')
  assert.equal(fromMain[0]?.isCurrent, true)
  assert.equal(fromMain[1]?.isMain, false)
  assert.equal(fromMain[1]?.branch, 'feature')
  assert.equal(fromMain[1]?.isCurrent, false)

  // Asked from inside the linked checkout, the same list comes back with the
  // "you are here" mark moved — git is happy to be asked from either.
  const fromSide = await list(fromMain[1]!.path, state)
  assert.equal(fromSide[0]?.isMain, true)
  assert.equal(fromSide[0]?.isCurrent, false)
  assert.equal(fromSide[1]?.isCurrent, true)
})

test('the listing reads what each checkout is holding, and a rename counts once', async () => {
  const { repo, state } = await seedRepo()
  await add(repo, 'side', { kind: 'new', branch: 'work' }, state)
  const side = (await list(repo, state))[1]!.path

  assert.equal((await list(repo, state))[1]?.dirty, 0)

  await git(side, 'mv', 'a.txt', 'b.txt')
  await writeFile(join(side, 'fresh.txt'), 'new\n')
  const held = (await list(repo, state))[1]
  // One rename and one untracked file: two files, not three — the rename's
  // origin arrives as its own NUL field and must not be counted again.
  assert.equal(held?.dirty, 2)
})

test('a locked worktree carries its reason, and a lost one is prunable rather than clean', async () => {
  const { repo, state } = await seedRepo()
  await add(repo, 'pinned', { kind: 'new', branch: 'pinned' }, state)
  await add(repo, 'lost', { kind: 'new', branch: 'lost' }, state)
  const lost = at(await list(repo, state), '/lost')!.path

  await setLock(repo, at(await list(repo, state), '/pinned')!.path, true, 'on a removable drive', state)
  await rm(lost, { recursive: true, force: true })

  const worktrees = await list(repo, state)
  assert.equal(at(worktrees, '/pinned')?.locked?.reason, 'on a removable drive')
  assert.equal(at(worktrees, '/pinned')?.prunable, null)
  assert.match(at(worktrees, '/lost')?.prunable?.reason ?? '', /non-existent/)
  // Not zero: there is no tree left to read, and "clean" would be a lie.
  assert.equal(at(worktrees, '/lost')?.dirty, null)
})

test('a checkout under HarnessDesk’s own directory reads as managed', async () => {
  const { repo, state } = await seedRepo()
  const home = await worktreeHome(repo, state)
  await mkdir(home, { recursive: true })
  // The session plane's shape, made the way the session plane makes it.
  await git(repo, 'worktree', 'add', '-q', '-b', 'harnessdesk/task', join(home, 'task'))

  const worktrees = await list(repo, state)
  assert.equal(worktrees[0]?.managed, false)
  assert.equal(at(worktrees, '/task')?.managed, true)
  assert.equal(at(worktrees, '/task')?.branch, 'harnessdesk/task')
})

/**
 * Git names a submodule's main checkout by its git directory, and one made with
 * `--separate-git-dir` by the directory kept apart. The row for it carries the
 * folder someone works in, as the session plane's listing does: it is what
 * "Open" opens, what a new worktree lands beside, and what decides which of
 * the others HarnessDesk made.
 */
test('the main checkout of a submodule, or of a separate git directory, is named by its folder', async () => {
  const { repo: origin, beside, state } = await seedRepo()
  const superproject = join(beside, 'super')
  await mkdir(superproject)
  await git(superproject, 'init', '-q', '-b', 'main')
  await git(superproject, 'commit', '-q', '--allow-empty', '-m', 'root')
  await git(superproject, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', origin, 'sub')
  const sub = join(superproject, 'sub')
  const home = await worktreeHome(sub, state)
  await mkdir(home, { recursive: true })
  const side = join(home, 'side')
  await git(sub, 'worktree', 'add', '-q', '-b', 'harnessdesk/side', side)

  for (const from of [sub, side]) {
    const rows = await list(from, state)
    assert.deepEqual(
      rows.map((row) => [row.path, row.isMain, row.isCurrent, row.managed]),
      [
        [sub, true, from === sub, false],
        [side, false, from === side, true],
      ],
      `read from ${from}`,
    )
  }
  // The folder can be read, which a git directory with no working tree cannot.
  assert.equal((await list(sub, state))[0]?.dirty, 0)

  // Beside the repository is beside the folder, not inside the superproject's .git.
  const made = await add(sub, 'feature', { kind: 'new', branch: 'feature' }, state)
  assert.equal(made.path, join(superproject, 'feature'))
})

test('a checkout with a separate git directory is listed by its folder when asked from it', async () => {
  const { beside, state } = await seedRepo()
  const work = join(beside, 'work')
  const apart = join(beside, 'apart.git')
  await git(beside, 'init', '-q', '-b', 'main', `--separate-git-dir=${apart}`, work)
  await git(work, 'commit', '-q', '--allow-empty', '-m', 'root')

  const rows = await list(work, state)
  assert.deepEqual(
    rows.map((row) => [row.path, row.isMain, row.isCurrent, row.dirty]),
    [[work, true, true, 0]],
  )
})

// --------------------------------------------------------------------- add

test('add makes a branch for the worktree, or takes one that exists, or detaches', async () => {
  const { repo, beside, state } = await seedRepo()

  const made = await add(repo, 'fresh', { kind: 'new', branch: 'fresh-work' }, state)
  assert.equal(made.branch, 'fresh-work')
  assert.equal(made.path, join(beside, 'fresh'))
  assert.equal((await git(repo, 'rev-parse', '--verify', 'fresh-work')).trim().length, 40)

  await git(repo, 'branch', 'already')
  const taken = await add(repo, 'existing', { kind: 'existing', branch: 'already' }, state)
  assert.equal(taken.branch, 'already')
  assert.equal((await git(taken.path, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'already')

  const loose = await add(repo, 'reading', { kind: 'detach', at: 'HEAD' }, state)
  assert.equal(loose.branch, null)
  const entry = at(await list(repo, state), '/reading')
  assert.equal(entry?.detached, true)
  assert.equal(entry?.branch, null)
})

test('add starts a new branch from the base it is given, not from HEAD', async () => {
  const { repo, state } = await seedRepo()
  const root = (await git(repo, 'rev-parse', 'HEAD')).trim()
  await writeFile(join(repo, 'a.txt'), 'two\n')
  await git(repo, 'commit', '-qam', 'second')

  const made = await add(repo, 'older', { kind: 'new', branch: 'from-root', base: root }, state)
  assert.equal((await git(made.path, 'rev-parse', 'HEAD')).trim(), root)
})

test('add passes on git’s refusal when the branch is checked out somewhere else', async () => {
  const { repo, state } = await seedRepo()
  await git(repo, 'branch', 'shared')
  const first = await add(repo, 'one', { kind: 'existing', branch: 'shared' }, state)

  await assert.rejects(
    () => add(repo, 'two', { kind: 'existing', branch: 'shared' }, state),
    (error: Error) => {
      // Git versions differ in how they describe the same branch conflict.
      assert.match(error.message, /already (?:used by worktree|checked out at)/)
      assert.ok(error.message.includes('shared'))
      // Where it is already checked out is the useful half of that sentence.
      assert.ok(error.message.includes(first.path))
      return true
    },
  )
})

test('a new worktree lands beside the repository and nowhere else', async () => {
  const { repo, beside, state } = await seedRepo()

  const outside = join(await tempDir(), 'elsewhere')
  await assert.rejects(
    () => add(repo, outside, { kind: 'new', branch: 'x' }, state),
    /New worktrees are made beside the repository/,
  )
  // The escape that looks like a relative path is the same refusal.
  await assert.rejects(
    () => add(repo, '../../escape', { kind: 'new', branch: 'x' }, state),
    /New worktrees are made beside the repository/,
  )
  // Inside the repository itself is legal git and a permanent nuisance.
  await assert.rejects(
    () => add(repo, 'repo/nested', { kind: 'new', branch: 'x' }, state),
    /is inside the checkout at/,
  )
  await assert.rejects(
    () => add(repo, 'repo', { kind: 'new', branch: 'x' }, state),
    /is inside the checkout at/,
  )
  // Nothing was created by any of those.
  assert.equal((await list(repo, state)).length, 1)
  assert.ok(await gone(join(beside, 'escape')))
})

test('a symlinked ancestor does not walk the destination out of the repository', async () => {
  const { repo, beside, state } = await seedRepo()
  const outside = await realpath(await tempDir())
  await symlink(outside, join(beside, 'link'))

  // Lexically `beside/link/added` is inside; really it is `outside/added`.
  await assert.rejects(
    () => add(repo, 'link/added', { kind: 'new', branch: 'sneaky' }, state),
    /New worktrees are made beside the repository/,
  )
  assert.ok(await gone(join(outside, 'added')))

  const made = await add(repo, 'honest', { kind: 'new', branch: 'honest' }, state)
  await assert.rejects(
    () => move(repo, made.path, 'link/moved', state),
    /New worktrees are made beside the repository/,
  )
  assert.ok(await gone(join(outside, 'moved')))
  assert.equal((await list(repo, state)).length, 2)
})

test('add refuses a folder that is already there rather than merging into it', async () => {
  const { repo, beside, state } = await seedRepo()
  await mkdir(join(beside, 'taken'))
  await writeFile(join(beside, 'taken', 'mine.txt'), 'not git’s\n')

  await assert.rejects(() => add(repo, 'taken', { kind: 'new', branch: 'x' }, state), /already exists/)
  assert.equal((await list(repo, state)).length, 1)
})

// ------------------------------------------------------------------ remove

test('the main checkout is never removed', async () => {
  const { repo, state } = await seedRepo()
  await assert.rejects(() => remove(repo, repo, false, undefined, state), /main checkout/)
  await assert.rejects(() => remove(repo, repo, true, undefined, state), /main checkout/)
  assert.equal((await list(repo, state)).length, 1)
})

test('uncommitted work is named before it can be discarded, and the branch outlives the worktree', async () => {
  const { repo, state } = await seedRepo()
  const made = await add(repo, 'busy', { kind: 'new', branch: 'busy-work' }, state)
  await writeFile(join(made.path, 'a.txt'), 'edited\n')
  await writeFile(join(made.path, 'scratch.txt'), 'untracked\n')

  const seen = await confirmed(made.path)
  await assert.rejects(
    () => remove(repo, made.path, false, seen, state),
    (error: Error) => {
      assert.match(error.message, /1 modified file/)
      assert.match(error.message, /1 untracked file/)
      return true
    },
  )
  assert.equal((await list(repo, state)).length, 2)

  const { branch } = await remove(repo, made.path, true, await confirmed(made.path), state)
  assert.equal(branch, 'busy-work')
  assert.equal((await list(repo, state)).length, 1)
  assert.ok(await gone(made.path))
  // The branch is cheap to keep and expensive to lose.
  assert.equal((await git(repo, 'rev-parse', '--verify', 'busy-work')).trim().length, 40)
})

test('a clean worktree removes without force', async () => {
  const { repo, state } = await seedRepo()
  const made = await add(repo, 'clean', { kind: 'new', branch: 'clean-work' }, state)

  // Nothing to lose, so nothing to confirm: the clean path stays one step.
  await remove(repo, made.path, false, undefined, state)
  assert.equal((await list(repo, state)).length, 1)
  assert.ok(await gone(made.path))
})

test('a locked worktree refuses to be removed until it is unlocked', async () => {
  const { repo, state } = await seedRepo()
  const made = await add(repo, 'pinned', { kind: 'new', branch: 'pinned' }, state)
  await setLock(repo, made.path, true, 'mid-experiment', state)

  await assert.rejects(() => remove(repo, made.path, true, undefined, state), /locked \(mid-experiment\)/)

  await setLock(repo, made.path, false, undefined, state)
  await remove(repo, made.path, false, undefined, state)
  assert.equal((await list(repo, state)).length, 1)
})

test('a path that is not a worktree of this repository is refused', async () => {
  const { repo, state } = await seedRepo()
  const stranger = await tempDir()
  await assert.rejects(
    () => remove(repo, stranger, true, undefined, state),
    /is not a worktree of this repository/,
  )
})

test('ignored files are inventoried, because git deletes them without being forced', async () => {
  const { repo, state } = await seedRepo()
  await writeFile(join(repo, '.gitignore'), 'local-secret.txt\n')
  await git(repo, 'add', '.')
  await git(repo, 'commit', '-qm', 'ignore the secret')
  const made = await add(repo, 'holding', { kind: 'new', branch: 'holding' }, state)
  await writeFile(join(made.path, 'local-secret.txt'), 'API_KEY=hunter2\n')

  // Status alone calls this clean, and `git worktree remove` would empty it.
  assert.equal(at(await list(repo, state), '/holding')?.dirty, 0)
  const held = await inventory(made.path)
  assert.equal(held.changeCount, 0)
  assert.deepEqual(held.ignored, ['local-secret.txt'])

  // So an unconfirmed removal is refused, force or no force — nothing that
  // would be destroyed goes without having been named first.
  await assert.rejects(
    () => remove(repo, made.path, false, undefined, state),
    /1 ignored file or folder.*Read what is there/s,
  )
  assert.ok(!(await gone(made.path)))

  await remove(repo, made.path, false, held.stateId, state)
  assert.ok(await gone(made.path))
})

test('ignored-only removal requires confirmation when Git hides untracked files', async () => {
  const { repo, state } = await seedRepo()
  await writeFile(join(repo, '.gitignore'), '.env.local\n')
  await git(repo, 'add', '.gitignore')
  await git(repo, 'commit', '-qm', 'Ignore local settings')
  const made = await add(repo, 'holding', { kind: 'new', branch: 'holding' }, state)
  const local = join(made.path, '.env.local')
  await writeFile(local, 'Local settings stay here.\n')
  await git(made.path, 'config', 'status.showUntrackedFiles', 'no')
  const held = await inventory(made.path)
  assert.equal(held.changeCount, 0, 'only ignored contents need protection')

  for (const force of [false, true]) {
    await assert.rejects(
      () => remove(repo, made.path, force, undefined, state),
      /1 ignored file or folder.*Read what is there/s,
    )
    assert.equal(await readFile(local, 'utf8'), 'Local settings stay here.\n')
  }
  assert.deepEqual(held.ignored, ['.env.local'])
  assert.equal(held.ignoredCount, 1)
  await remove(repo, made.path, false, held.stateId, state)
  assert.ok(await gone(made.path))
})

test('a confirmation is void once the folder has changed under it', async () => {
  const { repo, state } = await seedRepo()
  const made = await add(repo, 'busy', { kind: 'new', branch: 'busy' }, state)
  await writeFile(join(made.path, 'one.txt'), 'seen\n')
  const seen = await confirmed(made.path)

  // Another hand puts work in between the looking and the clicking. The old
  // digest is authority over a state that no longer exists.
  await writeFile(join(made.path, 'two.txt'), 'never seen\n')
  await assert.rejects(
    () => remove(repo, made.path, true, seen, state),
    /changed since you looked.*2 uncommitted files/s,
  )
  assert.ok(!(await gone(made.path)))

  // Looking again is what makes it removable.
  await remove(repo, made.path, true, await confirmed(made.path), state)
  assert.ok(await gone(made.path))
})

test('a confirmation is void after a file is added inside an ignored directory', async () => {
  const { repo, state } = await seedRepo()
  const made = await add(repo, 'holding', { kind: 'new', branch: 'holding' }, state)
  await writeFile(join(made.path, '.gitignore'), 'drafts/\n')
  await mkdir(join(made.path, 'drafts', 'nested'), { recursive: true })
  await writeFile(join(made.path, 'drafts', 'one.txt'), 'seen\n')
  const held = await inventory(made.path)
  assert.deepEqual(held.ignored, ['drafts/'])

  const added = join(made.path, 'drafts', 'nested', 'two.txt')
  await writeFile(added, 'new notes\n')
  await assert.rejects(() => remove(repo, made.path, true, held.stateId, state), /changed since you looked/)
  assert.equal(await readFile(added, 'utf8'), 'new notes\n')
  await remove(repo, made.path, true, await confirmed(made.path), state)
  assert.ok(await gone(made.path))
})

test('ignored directory warnings and confirmations survive Git status preferences', async (t) => {
  for (const preference of ['no', 'all']) {
    for (const force of [false, true]) {
      await t.test(`showUntrackedFiles=${preference}, force=${force}`, async () => {
        const { repo, state } = await seedRepo()
        await writeFile(join(repo, '.gitignore'), 'drafts/\n')
        await git(repo, 'add', '.gitignore')
        await git(repo, 'commit', '-qm', 'ignore drafts')
        const made = await add(repo, 'holding', { kind: 'new', branch: 'holding' }, state)
        await git(made.path, 'config', 'status.showUntrackedFiles', preference)
        await mkdir(join(made.path, 'drafts', 'nested'), { recursive: true })
        const original = join(made.path, 'drafts', 'one.txt')
        const added = join(made.path, 'drafts', 'nested', 'two.txt')
        await writeFile(original, 'seen\n')

        const held = await inventory(made.path)
        const warning = await new Worktrees(state).changes(made.path)
        assert.equal(held.changeCount, 0)
        assert.deepEqual(held.ignored, ['drafts/'])
        assert.equal(held.ignoredCount, 1)
        assert.equal(warning.modified + warning.untracked, 0)
        assert.deepEqual(warning.ignored, ['drafts/'])
        assert.equal(warning.ignoredCount, 1)

        await writeFile(added, 'new notes\n')
        await assert.rejects(() => remove(repo, made.path, force, held.stateId, state), /changed since you looked/)
        assert.equal(await readFile(original, 'utf8'), 'seen\n')
        assert.equal(await readFile(added, 'utf8'), 'new notes\n')
        await remove(repo, made.path, force, (await inventory(made.path)).stateId, state)
        assert.ok(await gone(made.path))
      })
    }
  }
})

// Work git reports as changed, tracked or not, is held to its contents. What git
// ignores is held to its names, types and sizes instead: see "writers" below.
test('a confirmation is void after listed file contents change', async (t) => {
  for (const path of ['a.txt', 'loose.txt']) {
    await t.test(path, async () => {
      const { repo, state } = await seedRepo()
      const made = await add(repo, 'holding', { kind: 'new', branch: 'holding' }, state)
      const file = join(made.path, path)
      await writeFile(file, 'seen\n')
      const held = await inventory(made.path)
      const before = await stat(file)
      await writeFile(file, 'edit\n')
      await utimes(file, before.atime, before.mtime)

      await assert.rejects(() => remove(repo, made.path, true, held.stateId, state), /changed since you looked/)
      assert.equal(await readFile(file, 'utf8'), 'edit\n')
      await remove(repo, made.path, true, await confirmed(made.path), state)
      assert.ok(await gone(made.path))
    })
  }
})

test('inventory can confirm unreadable working and ignored files from their metadata', async (t) => {
  for (const path of ['a.txt', 'cache/one.bin']) {
    await t.test(path, async () => {
      const { repo, state } = await seedRepo()
      const made = await add(repo, 'holding', { kind: 'new', branch: 'holding' }, state)
      await writeFile(join(made.path, '.gitignore'), 'cache/\n')
      await mkdir(join(made.path, 'cache'))
      const file = join(made.path, path)
      await writeFile(file, 'local notes\n')
      await chmod(file, 0o000)
      try {
        await remove(repo, made.path, true, await confirmed(made.path), state)
        assert.ok(await gone(made.path))
      } finally {
        await chmod(file, 0o644).catch(() => {})
      }
    })
  }
})

test('inventory does not open checked files after a path replacement', async (t) => {
  for (const path of ['a.txt', 'cache/one.bin']) {
    await t.test(path, async (t) => {
      const { repo, state } = await seedRepo()
      const made = await add(repo, 'holding', { kind: 'new', branch: 'holding' }, state)
      await writeFile(join(made.path, '.gitignore'), 'cache/\n')
      await mkdir(join(made.path, 'cache'))
      const file = join(made.path, path)
      await writeFile(file, 'local notes\n')
      const outside = join(await tempDir('hd-inventory-outside-'), 'one.bin')
      await writeFile(outside, 'outside notes\n')
      const original = fs.createReadStream
      let opened = 0
      t.mock.method(fs, 'createReadStream', (...args: Parameters<typeof fs.createReadStream>) => {
        if (args[0] === file) {
          opened++
          fs.unlinkSync(file)
          fs.symlinkSync(outside, file)
        }
        return original(...args)
      })
      syncBuiltinESMExports()
      try {
        await inventory(made.path)
        assert.equal(opened, 0, 'inventory only needs file metadata')
      } finally {
        t.mock.restoreAll()
        syncBuiltinESMExports()
      }
      assert.equal(await readFile(outside, 'utf8'), 'outside notes\n')
    })
  }
})

test('a confirmation covers file contents beyond the inventory display cap', async () => {
  const { repo, state } = await seedRepo()
  const made = await add(repo, 'holding', { kind: 'new', branch: 'holding' }, state)
  for (let index = 0; index < 45; index += 1) {
    await writeFile(join(made.path, `f${index.toString().padStart(2, '0')}.txt`), 'seen\n')
  }
  const held = await inventory(made.path)
  assert.equal(held.changes.length, 40)
  assert.equal(held.changeCount, 45)
  await writeFile(join(made.path, 'f44.txt'), 'edit\n')

  await assert.rejects(() => remove(repo, made.path, true, held.stateId, state), /changed since you looked/)
  assert.equal(await readFile(join(made.path, 'f44.txt'), 'utf8'), 'edit\n')
})

test('inventory keeps a backpressured listing alive while metadata reads are paused', { timeout: 30_000 }, async (t) => {
  const { repo, state } = await seedRepo()
  const made = await add(repo, 'holding', { kind: 'new', branch: 'holding' }, state)
  await writeFile(join(made.path, '.gitignore'), 'cache/\n')
  const directory = `cache/${'a'.repeat(200)}/${'b'.repeat(200)}`
  await mkdir(join(made.path, directory), { recursive: true })
  const seed = join(made.path, directory, 'seed')
  await writeFile(seed, '')
  // Enough long names to fill the pipe; the held-child assertions below prove
  // backpressure without paying for thousands of unrelated metadata reads.
  await Promise.all(Array.from({ length: 600 }, (_, index) =>
    link(seed, join(made.path, directory, `${index}-${'x'.repeat(180)}`))))

  const spawn = childProcess.spawn
  let listing: ReturnType<typeof spawn> | undefined
  t.mock.method(childProcess, 'spawn', ((command, args, options) => {
    // If a separate Git timer is reintroduced, compress it below the pause.
    // The whole-inventory deadline still bounds the production read.
    const ignored = args?.includes('--ignored')
    const child = spawn(command, args!, ignored && options?.timeout
      ? { ...options, timeout: 250 } : options!)
    if (ignored) listing = child
    return child
  }) as typeof spawn)
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  let reached!: () => void
  const blocked = new Promise<void>((resolve) => { reached = resolve })
  const lstat = fsPromises.lstat
  t.mock.method(fsPromises, 'lstat', (async (...args: Parameters<typeof lstat>) => {
    if (String(args[0]) === join(made.path, 'cache')) {
      reached()
      await held
    }
    return lstat(...args)
  }) as typeof lstat)
  syncBuiltinESMExports()
  try {
    const reading = inventory(made.path)
    await blocked
    assert.ok(listing)
    assert.equal(listing.exitCode, null, 'Git is still writing when the reader stops')
    await delay(500)
    assert.equal(listing.exitCode, null, 'the paused pipe still holds the writer')
    assert.equal(listing.signalCode, null, 'the paused writer has not exited on a signal')
    assert.equal(listing.killed, false, 'metadata work does not expire a separate Git timer')
    release()
    assert.deepEqual((await reading).ignored, ['cache/'])
  } finally {
    release()
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  await remove(repo, made.path, true, await confirmed(made.path), state)
  assert.ok(await gone(made.path))
})

test('inventory checks shared parents once before and after each metadata batch', async (t) => {
  const { repo, state } = await seedRepo()
  const made = await add(repo, 'holding', { kind: 'new', branch: 'holding' }, state)
  await writeFile(join(made.path, '.gitignore'), 'cache/\n')
  await mkdir(join(made.path, 'cache', 'deep'), { recursive: true })
  await Promise.all(Array.from({ length: 64 }, (_, index) =>
    writeFile(join(made.path, 'cache', 'deep', `${index}.bin`), 'notes\n')))
  const lstat = fsPromises.lstat
  const reads = new Map<string, number>()
  t.mock.method(fsPromises, 'lstat', (async (...args: Parameters<typeof lstat>) => {
    const path = String(args[0])
    reads.set(path, (reads.get(path) ?? 0) + 1)
    return lstat(...args)
  }) as typeof lstat)
  syncBuiltinESMExports()
  try {
    await inventory(made.path)
    assert.equal(reads.get(join(made.path, 'cache')), 2)
    assert.equal(reads.get(join(made.path, 'cache', 'deep')), 2)
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('inventory refuses a parent changed during a metadata batch', async (t) => {
  const { repo, state } = await seedRepo()
  const made = await add(repo, 'holding', { kind: 'new', branch: 'holding' }, state)
  await writeFile(join(made.path, '.gitignore'), 'cache/\n')
  const directory = join(made.path, 'cache')
  await mkdir(directory)
  const file = join(directory, 'one.bin')
  await writeFile(file, 'notes\n')
  const lstat = fsPromises.lstat
  t.mock.method(fsPromises, 'lstat', (async (...args: Parameters<typeof lstat>) => {
    if (String(args[0]) === file) await chmod(directory, (await stat(directory)).mode ^ 0o040)
    return lstat(...args)
  }) as typeof lstat)
  syncBuiltinESMExports()
  try {
    await assert.rejects(inventory(made.path), /changed while reading its inventory/)
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('forced removal refuses when inventory metadata cannot be read', async (t) => {
  const { repo, state } = await seedRepo()
  const made = await add(repo, 'holding', { kind: 'new', branch: 'holding' }, state)
  const file = join(made.path, 'a.txt')
  await writeFile(file, 'notes\n')
  const held = await confirmed(made.path)
  const lstat = fsPromises.lstat
  t.mock.method(fsPromises, 'lstat', (async (...args: Parameters<typeof lstat>) => {
    if (String(args[0]) === file) throw Object.assign(new Error('inventory metadata refused'), { code: 'EACCES' })
    return lstat(...args)
  }) as typeof lstat)
  syncBuiltinESMExports()
  try {
    await assert.rejects(remove(repo, made.path, true, held, state), /inventory metadata refused/)
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  assert.equal(await readFile(file, 'utf8'), 'notes\n')
})

test('inventory walks nested repository folders in parallel', async (t) => {
  const { repo, state } = await seedRepo()
  const made = await add(repo, 'holding', { kind: 'new', branch: 'holding' }, state)
  const nested = join(made.path, 'nested')
  await mkdir(nested)
  await git(nested, 'init', '-q', '-b', 'main')
  for (let index = 0; index < 8; index++) {
    const directory = join(nested, `folder${index}`)
    await mkdir(directory)
    await writeFile(join(directory, 'one.txt'), 'notes\n')
  }
  const lstat = fsPromises.lstat
  let active = 0
  let peak = 0
  let reverse = false
  t.mock.method(fsPromises, 'lstat', (async (...args: Parameters<typeof lstat>) => {
    if (!String(args[0]).endsWith('/one.txt')) return lstat(...args)
    active++
    peak = Math.max(peak, active)
    try {
      const index = Number(String(args[0]).match(/folder(\d+)/)?.[1] ?? 0)
      await delay(reverse ? 8 - index : index + 1)
      return await lstat(...args)
    } finally {
      active--
    }
  }) as typeof lstat)
  syncBuiltinESMExports()
  try {
    const held = await inventory(made.path)
    reverse = true
    assert.equal(held.stateId, await confirmed(made.path), 'completion order cannot change the digest')
    assert.ok(peak > 1, `nested folders were checked ${peak} at a time`)
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

// The setup and both sequential cases each have a two-minute deadline.
describe('inventory handles large ignored listings and clean indexes', { concurrency: false, timeout: 360_000 }, () => {
  let repo: string
  let state: string
  let made: Awaited<ReturnType<typeof add>>
  const directory = `cache/${'a'.repeat(200)}/${'b'.repeat(200)}/${'c'.repeat(200)}`
  // Creating the real tree is setup, not an inventory measurement. Bound it
  // separately so it cannot spend the clean-index test's time before it starts.
  before(async () => {
    const seeded = await seedRepo()
    repo = seeded.repo
    state = seeded.state
    made = await add(repo, 'holding', { kind: 'new', branch: 'holding' }, state)
    await writeFile(join(made.path, '.gitignore'), 'cache/\n')
    await mkdir(join(made.path, directory), { recursive: true })
    const count = 22_000
    let bytes = 0
    for (let start = 0; start < count; start += 64) {
      // Spread the entries across directories so fixture setup does not contend
      // on a single directory and inode for all 22,000 links.
      const batch = `${directory}/${start}`
      await mkdir(join(made.path, batch))
      const seed = join(made.path, batch, 'seed')
      await writeFile(seed, '')
      await Promise.all(Array.from({ length: Math.min(64, count - start) }, async (_, offset) => {
        const file = `${batch}/f${String(start + offset).padStart(5, '0')}-${'x'.repeat(170)}`
        bytes += Buffer.byteLength(file) + 1
        await link(seed, join(made.path, file))
      }))
    }
    assert.ok(bytes > 16 * 1024 * 1024, 'the ignored listing exceeds the buffered output limit')
  }, { timeout: 120_000 })

  test('ignored listing', { timeout: 120_000 }, async () => {
    const held = await inventory(made.path)
    assert.deepEqual(held.ignored, ['cache/'])
    const added = join(made.path, directory, 'later.bin')
    await writeFile(added, 'later notes\n')
    await assert.rejects(() => remove(repo, made.path, true, held.stateId, state), /changed since you looked/)
    assert.equal(await readFile(added, 'utf8'), 'later notes\n')
  })
  test('clean index', { timeout: 120_000 }, async () => {
    await git(made.path, 'add', '-f', '.')
    await git(made.path, 'commit', '-qm', 'keep the local files')
    const held = await inventory(made.path)
    assert.equal(held.changeCount, 0)
    assert.equal(held.ignoredCount, 0)
    await remove(repo, made.path, false, undefined, state)
    assert.ok(await gone(made.path))
  })
})
