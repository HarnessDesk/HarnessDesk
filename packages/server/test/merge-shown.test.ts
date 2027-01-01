import assert from 'node:assert/strict'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'

import { isBusy } from '@harnessdesk/protocol'

import { diffOf } from '../src/evidence/revision.js'
import { Host } from '../src/host.js'
import { Logger } from '../src/log.js'
import { StateStore } from '../src/state.js'
import { until } from './fixtures/harness.js'
import { fixture, git } from './fixtures/session-worktree.js'

/**
 * What a person can open before a merge, against real repositories: exactly
 * what the merge would bring, and for a card exactly what its figures count.
 */

const commit = async (root: string, file: string, text: string): Promise<string> => {
  await writeFile(join(root, file), text)
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', `Write ${file}`)
  return git(root, 'rev-parse', 'HEAD')
}

const filesIn = (diff: string): string[] => [...diff.matchAll(/^diff --git a\/(.+) b\//gm)].map(found => found[1]!).sort()

/** A desk whose chat has sent its first message, so that the commit it started on is on record. */
const started = async (t: Parameters<typeof fixture>[0]) => {
  const made = await fixture(t)
  await made.host.call('workspace/open', { path: made.repo })
  git(made.repo, 'config', 'user.name', 'Jane Doe')
  git(made.repo, 'config', 'user.email', 'dev@example.com')
  await made.host.call('turn/send', { ...made.pointer, input: [{ type: 'text', text: 'Write the retry' }] })
  made.runtime.sessions.get(made.pointer.sessionId)!.finish('Done')
  await until(() => !isBusy(made.host.registry.get(made.pointer.runtime, made.pointer.sessionId)!.session), 5_000, 'the turn to end')
  const start = git(made.tree.path, 'rev-parse', 'HEAD')
  assert.equal((await made.host.call('session/reviewBase', made.pointer)).sha, start, 'the chat started here')
  /** What the merge card, "Not in main yet" and Open review from there read. */
  const shown = async (): Promise<string[]> => {
    const { met } = await made.host.call('session/reviewBase', made.pointer)
    assert.ok(met)
    return filesIn((await made.host.call('git/diffRange', { root: made.tree.path, from: met.sha, to: git(made.tree.path, 'rev-parse', 'HEAD') })).diff)
  }
  /** What the phone shows of a chat; a brief's changes and the walkthrough are read from the same start. */
  const sinceItBegan = async (sessionId = made.pointer.sessionId): Promise<string[]> =>
    (await made.host.call('workspace/session/changes', { id: `${made.pointer.runtime}:${sessionId}` })).files.map(file => file.path).sort()
  /** What a merge into main would change there, as Git itself works it out. */
  const brought = (): string[] => {
    const tree = git(made.repo, 'merge-tree', '--write-tree', 'main', made.tree.branch!).split('\n')[0]!
    return git(made.repo, 'diff', '--name-only', 'main', tree).split('\n').filter(Boolean).sort()
  }
  return { ...made, start, shown, brought, sinceItBegan }
}

describe('what is shown before a merge is what it brings', { concurrency: 2 }, () => {
  test('main brought in first is not shown as the chat’s own work', async t => {
    const { host, repo, tree, shown, brought } = await started(t)
    await commit(tree.path, 'mine.txt', 'mine\n')
    await commit(repo, 'theirs.txt', 'theirs\n')
    await host.call('git/merge', { root: tree.path, ref: 'main', expectedBranch: tree.branch! })
    assert.deepEqual(brought(), ['mine.txt'])
    assert.deepEqual(await shown(), brought())
    // And after more on both sides.
    await commit(repo, 'later.txt', 'later\n')
    await commit(tree.path, 'more.txt', 'more\n')
    assert.deepEqual(brought(), ['mine.txt', 'more.txt'])
    assert.deepEqual(await shown(), brought())
  })

  test('a chat that goes on after a merge is not offered what is merged already, and still has it as its own work', async t => {
    const { host, tree, pointer, start, shown, brought, sinceItBegan } = await started(t)
    await commit(tree.path, 'first.txt', 'first\n')
    const { branch, tip, baseTip, mergeHead } = await host.call('worktree/mergeState', { path: tree.path })
    await host.call('worktree/mergeBack', { path: tree.path, base: 'main', seen: { branch: branch!, tip: tip!, mergeHead, baseTip: baseTip! } })
    assert.deepEqual(await shown(), [], 'all of it is in main')
    assert.deepEqual(await sinceItBegan(), ['first.txt'], 'and the chat made it all the same')
    await commit(tree.path, 'second.txt', 'second\n')
    assert.deepEqual(brought(), ['second.txt'])
    assert.deepEqual(await shown(), brought())
    assert.deepEqual(await host.call('session/reviewBase', pointer), { sha: start, source: 'recorded', met: { sha: tip, into: 'main' } })
    assert.deepEqual(await sinceItBegan(), ['first.txt', 'second.txt'])
  })

  test('commits from before a chat carried on in the worktree are shown, since the merge takes them', async t => {
    const { host, tree, runtime, brought, sinceItBegan } = await started(t)
    await commit(tree.path, 'earlier.txt', 'earlier\n')
    const { id } = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })
    await host.call('turn/send', { runtime: runtime.info.id, sessionId: id, input: [{ type: 'text', text: 'Go on' }] })
    const { sha, met } = await host.call('session/reviewBase', { runtime: runtime.info.id, sessionId: id })
    const { diff } = await host.call('git/diffRange', { root: tree.path, from: met!.sha, to: git(tree.path, 'rev-parse', 'HEAD') })
    assert.deepEqual(filesIn(diff), ['earlier.txt'])
    assert.deepEqual(filesIn(diff), brought())
    // It is another chat's all the same, and not what this one did.
    assert.equal(sha, git(tree.path, 'rev-parse', 'HEAD'))
    assert.deepEqual(await sinceItBegan(id), [])
  })
})

test('what one of two chats in a worktree committed is told from the rest of the branch, whatever came in from main', async t => {
  const { host, repo, tree, start } = await started(t)
  const root = tree.path, head = () => git(root, 'rev-parse', 'HEAD')
  const written = await commit(root, 'writer.txt', 'writer\n')
  /** A chat that began at `from` has these files of its own on the branch, of what main does not have. */
  const own = async (from: string): Promise<string[]> => {
    const without = git(root, 'merge-base', 'main', 'HEAD')
    return filesIn((await host.call('git/diffRange', { root, from, to: head(), without })).diff)
  }
  assert.deepEqual([await own(start), await own(written)], [['writer.txt'], []], 'the second began once the first had committed')
  await commit(repo, 'theirs.txt', 'theirs\n')
  await host.call('git/merge', { root, ref: 'main', expectedBranch: tree.branch! })
  assert.deepEqual([await own(start), await own(written)], [['writer.txt'], []], 'main came in, and is neither’s')
  await commit(root, 'reviewer.txt', 'a fix of its own\n')
  assert.deepEqual([await own(start), await own(written)], [['reviewer.txt', 'writer.txt'], ['reviewer.txt']])
  // Where the two cannot be told apart by Git alone, it says so rather than guess.
  await commit(root, 'both.txt', 'branch\n')
  const before = head()
  await commit(repo, 'both.txt', 'main\n')
  await assert.rejects(host.call('git/merge', { root, ref: 'main', expectedBranch: tree.branch! }).then(() => { if (git(root, 'status', '--porcelain').includes('AA')) throw new Error('conflict') }))
  await writeFile(join(root, 'both.txt'), 'both\n')
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'Bring main in')
  await assert.rejects(own(before), /could not be told apart/)
})

test('a card opens the commits its figures count, and none that a merge brought beside them', async t => {
  const { host, repo, tree, start } = await started(t)
  const one = await commit(tree.path, 'mine.txt', 'one\ntwo\n')
  await commit(repo, 'theirs.txt', 'a\nb\nc\nd\n')
  await host.call('git/merge', { root: tree.path, ref: 'main', expectedBranch: tree.branch! })
  const two = await commit(tree.path, 'mine.txt', 'one\nthree\n')

  const counted = await diffOf(tree.path, start)
  assert.deepEqual(counted, { files: 1, added: 3, removed: 1, from: start, to: two, commits: [two, one] })
  const { commits } = await host.call('git/commitPatches', { root: tree.path, shas: counted!.commits! })
  assert.deepEqual(commits.map(({ sha, subject }) => [sha, subject]), [[two, 'Write mine.txt'], [one, 'Write mine.txt']])
  assert.deepEqual(commits.flatMap(({ diff }) => filesIn(diff)), ['mine.txt', 'mine.txt'])
  const lines = commits.flatMap(({ diff }) => diff.split('\n'))
  assert.equal(lines.filter(line => /^\+(?!\+\+ )/.test(line)).length, counted!.added)
  assert.equal(lines.filter(line => /^-(?!-- )/.test(line)).length, counted!.removed)
  await assert.rejects(host.call('git/commitPatches', { root: tree.path, shas: ['--all'] }), /is not a commit id/)
  // The merge itself has no patch there; opened as a commit from History it shows what it brought.
  const merged = git(tree.path, 'rev-parse', `${two}^`)
  const opened = async (merges?: boolean) => (await host.call('git/commitPatches', { root: tree.path, shas: [merged], ...(merges ? { merges } : {}) })).commits.flatMap(({ diff }) => filesIn(diff))
  assert.deepEqual(await opened(), [])
  assert.deepEqual(await opened(true), ['theirs.txt'])
  // What is not committed has a staged file once, with the edit on top of it.
  await writeFile(join(tree.path, 'mine.txt'), 'one\nfour\n')
  git(tree.path, 'add', '-A')
  await writeFile(join(tree.path, 'mine.txt'), 'one\nfive\n')
  const { diff } = await host.call('git/diff', { root: tree.path, uncommitted: true })
  assert.deepEqual(filesIn(diff), ['mine.txt'])
  assert.match(diff, /^-three$/m)
  assert.match(diff, /^\+five$/m)
})

test('a worktree whose folder is gone says so after a start, and is not merged', async t => {
  const { host, home, repo, tree, runtime } = await started(t)
  await commit(tree.path, 'mine.txt', 'mine\n')
  await host.call('storage/kept', {}) // It is recorded and marked by now.
  await host.dispose()
  await rm(tree.path, { recursive: true, force: true })
  const next = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'), libraryHome: join(home, 'library'),
    logger: new Logger('test', { level: 'error', console: false }) })
  next.register(runtime)
  t.after(async () => next.dispose())
  await next.start()
  await next.call('workspace/open', { path: repo })
  const state = await next.call('worktree/mergeState', { path: tree.path })
  assert.equal(state.folderGone, true)
  assert.deepEqual([state.base, state.ahead, state.uncommitted], [null, 0, []])
  await assert.rejects(next.call('worktree/mergeBack', { path: tree.path, base: 'main' }))
  // A path no chat has here is still refused, whatever is there.
  await assert.rejects(next.call('worktree/mergeState', { path: join(home, 'no-such-worktree') }))
})
