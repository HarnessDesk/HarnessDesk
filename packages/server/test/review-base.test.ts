import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import type { RuntimeId, SessionId, SessionSummary } from '@harnessdesk/protocol'

import { ReviewBase, isCommitId, startsFresh } from '../src/review-base.js'
import { SessionIndex } from '../src/session-index.js'
import { tempDir } from './scratch.js'

const runtime = 'fake' as RuntimeId
const id = 'chat' as SessionId
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd, encoding: 'utf8' }).trim()
const commit = (cwd: string, file: string, text: string): string => {
  writeFileSync(join(cwd, file), text)
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', `Write ${file}`)
  return git(cwd, 'rev-parse', 'HEAD')
}

const fresh = { session: { turns: [], itemsLoaded: true } }

/** A main checkout with one commit and a conversation's own worktree cut from it. */
const rig = () => {
  const root = realpathSync(tempDir('hd-review-base-'))
  git(root, 'init', '-q', '-b', 'main')
  const first = commit(root, 'a.txt', 'one\n')
  const tree = join(realpathSync(tempDir('hd-review-tree-')), 'work')
  git(root, 'worktree', 'add', '-q', '-b', 'harnessdesk/task', tree)
  const index = new SessionIndex(':memory:')
  const summary: SessionSummary = { runtime, id, title: 'Task', preview: null, cwd: tree, status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 1 }
  index.upsert(summary)
  index.rememberWorktree({ runtime, id, path: tree, branch: 'harnessdesk/task', root, state: 'present' })
  return { root, tree, first, index, base: new ReviewBase(index) }
}

test('the commit read when the first message goes out survives the agent committing during the turn', async () => {
  const { tree, first, index, base } = rig()
  try {
    await base.remember(runtime, id, tree, fresh)
    const during = commit(tree, 'b.txt', 'two\n')
    assert.notEqual(during, first)
    assert.deepEqual(await base.read(runtime, id, tree), { sha: first, source: 'recorded' })
    // A later turn does not move it, and neither does another message after the commit.
    await base.remember(runtime, id, tree, { session: { turns: [{}], itemsLoaded: true } })
    assert.equal((await base.read(runtime, id, tree)).sha, first)
  } finally { index.close() }
})

test('a conversation that already had turns records nothing, because HEAD is no longer its start', async () => {
  const { tree, index, base } = rig()
  try {
    await base.remember(runtime, id, tree, { session: { turns: [{}, {}, {}], itemsLoaded: true } })
    assert.equal(index.startCommit(runtime, id), null)
  } finally { index.close() }
})

test('an older conversation with no record falls back to where its worktree branched, and the agent report comes first', async () => {
  const { root, tree, first, index, base } = rig()
  try {
    commit(tree, 'b.txt', 'two\n')
    commit(root, 'c.txt', 'main moved on\n')
    assert.deepEqual(await base.read(runtime, id, tree), { sha: first, source: 'merge-base' })
    assert.deepEqual(await base.read(runtime, id, tree, first), { sha: first, source: 'agent' })
    assert.deepEqual(await base.read(runtime, id, tree, 'f'.repeat(40)), { sha: first, source: 'merge-base' }, 'an agent sha git does not know is ignored')
  } finally { index.close() }
})

test('with no record and no worktree the answer is none, not a guess', async () => {
  const root = realpathSync(tempDir('hd-review-none-'))
  git(root, 'init', '-q', '-b', 'main')
  commit(root, 'a.txt', 'one\n')
  const index = new SessionIndex(':memory:')
  try { assert.deepEqual(await new ReviewBase(index).read(runtime, id, root), { sha: null, source: 'none' }) } finally { index.close() }
})

test('an old conversation reopened with its history not yet loaded records nothing, whatever its empty turn list says', async () => {
  const { tree, index, base } = rig()
  try {
    for (const record of [
      { session: { turns: [], itemsLoaded: false } },
      { transcriptIncomplete: true, session: { turns: [], itemsLoaded: true } },
      { session: { turns: [], itemsLoaded: true, historyPending: true } },
      { session: { turns: [], itemsLoaded: true, partialHistory: true } },
      { session: { turns: [], itemsLoaded: true, deskCopy: true } },
    ]) {
      assert.equal(startsFresh(record), false)
      await base.remember(runtime, id, tree, record)
      assert.equal(index.startCommit(runtime, id), null)
    }
    assert.equal(startsFresh(fresh), true)
  } finally { index.close() }
})

test('a read that outlasts the wait is dropped, so a send is never held and a late HEAD is never kept', async () => {
  const { tree, index, base } = rig()
  try {
    const started = Date.now()
    await base.remember(runtime, id, tree, fresh, 0)
    assert.ok(Date.now() - started < 1500)
    assert.equal(index.startCommit(runtime, id), null)
  } finally { index.close() }
})

test('only a hex commit id is trusted, and a conversation that is deleted forgets its commit', async () => {
  const { tree, first, index, base } = rig()
  try {
    assert.equal(isCommitId('--output=/tmp/x'), false)
    assert.equal(isCommitId('HEAD'), false)
    assert.equal(isCommitId(first), true)
    index.rememberStartCommit(runtime, id, '--upload-pack=evil')
    assert.equal((await base.read(runtime, id, tree)).source, 'merge-base')
    index.forgetStartCommit(runtime, id)
    index.rememberStartCommit(runtime, id, first)
    assert.equal(index.startCommit(runtime, id), first)
    index.deleted(runtime, id)
    assert.equal(index.startCommit(runtime, id), null)
  } finally { index.close() }
})
