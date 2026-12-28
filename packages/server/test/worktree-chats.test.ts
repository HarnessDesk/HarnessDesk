import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { runtimeId, sessionId, type SessionSummary } from '@harnessdesk/protocol'

import { SessionIndex } from '../src/session-index.js'
import { WorktreesWithChats } from '../src/worktree-chats.js'
import { markWorktree } from '../src/worktree.js'
import { tempDir } from './scratch.js'

const runtime = runtimeId('fake')
const run = promisify(execFile)
const git = async (cwd: string, ...args: string[]) => (await run('git', ['-C', cwd, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args])).stdout

const desk = async (t: TestContext) => {
  const base = await realpath(await tempDir('worktree-chats-'))
  const repo = join(base, 'repo')
  await mkdir(repo)
  await git(repo, 'init', '-q', '-b', 'main')
  await git(repo, 'commit', '--allow-empty', '-q', '-m', 'fixture')
  const index = new SessionIndex(':memory:')
  t.after(() => index.close())
  const worktrees = new WorktreesWithChats(join(base, 'state'), index)
  const chat = (id: string, path: string, branch: string | null, createdAt: number, title: string | null = `Chat ${id}`): void => {
    const summary: SessionSummary = { runtime, id: sessionId(id), title, preview: `Opening of ${id}`, cwd: path, status: { type: 'notLoaded' }, createdAt, updatedAt: createdAt }
    index.upsert(summary, { origin: 'desk', archived: false })
    index.rememberWorktree({ runtime, id: summary.id, path, branch, root: repo, state: 'present' })
  }
  const chatOf = async (path: string) => (await worktrees.list(repo)).find((tree) => tree.path === path)?.chat
  return { repo, index, worktrees, chat, chatOf }
}
const name = (id: string) => JSON.stringify([runtime, id])

test('a worktree names the chat it was made for, not one that came to it later', async (t) => {
  const { repo, index, worktrees, chat, chatOf } = await desk(t)
  const tree = await worktrees.create(repo, { name: 'session-one' })
  // The chat that came later is older than the worktree's own: only the worktree's mark says who was first.
  chat('maker', tree.path, tree.branch, 20)
  chat('reviewer', tree.path, tree.branch, 10)
  await markWorktree(tree.path, [name('maker'), name('reviewer')])
  const expected = { runtime, sessionId: 'maker', title: 'Chat maker', preview: 'Opening of maker', createdAt: 20 }
  assert.deepEqual(await chatOf(tree.path), expected)

  // Archiving it takes nothing away, and a rename shows.
  index.setArchived(runtime, sessionId('maker'), true)
  assert.deepEqual(await chatOf(tree.path), expected)
  index.setTitle(runtime, sessionId('maker'), 'Renamed since')
  assert.deepEqual(await chatOf(tree.path), { ...expected, title: 'Renamed since' })

  // So does deleting it: the title its worktree record kept is still the name.
  index.remove(runtime, sessionId('maker'))
  assert.equal((await chatOf(tree.path))?.title, 'Renamed since')
})

test('a worktree with no mark names the first chat recorded in it', async (t) => {
  const { repo, worktrees, chat, chatOf } = await desk(t)
  const tree = await worktrees.create(repo, { name: 'session-two' })
  chat('second', tree.path, tree.branch, 20)
  chat('first', tree.path, tree.branch, 10, null)
  assert.deepEqual(await chatOf(tree.path), { runtime, sessionId: 'first', title: null, preview: 'Opening of first', createdAt: 10 })
})

test('a worktree nobody chatted in, one whose chat has left it, and the main checkout name no chat', async (t) => {
  const { repo, index, worktrees, chat, chatOf } = await desk(t)
  const empty = await worktrees.create(repo, { name: 'session-three' })
  const reused = await worktrees.create(repo, { name: 'session-four' })
  chat('gone', reused.path, reused.branch, 10)
  index.worktreeState(reused.path, 'removed')
  assert.equal(await chatOf(empty.path), undefined)
  assert.equal(await chatOf(reused.path), undefined)
  assert.equal(await chatOf(repo), undefined)
})

test('a worktree says while its work is not merged, and stops once it is, however it was merged', async (t) => {
  const { repo, worktrees } = await desk(t)
  const made = (name: string) => worktrees.create(repo, { name })
  const work = async (path: string, file: string): Promise<void> => {
    await writeFile(join(path, file), `${file}\n`)
    await git(path, 'add', file)
    await git(path, 'commit', '-q', '-m', `Add ${file}`)
  }
  await made('fresh')
  const ahead = await made('ahead'), merged = await made('merged'), squashed = await made('squashed')
  const unsaved = await made('unsaved'), remote = await made('remote')
  for (const [index, tree] of [ahead, merged, squashed, remote].entries()) await work(tree.path, `file-${index}.txt`)
  await work(squashed.path, 'second.txt')
  await writeFile(join(unsaved.path, 'draft.txt'), 'not committed\n')
  await git(repo, 'merge', '-q', '--no-edit', merged.branch!)
  await git(repo, 'merge', '-q', '--squash', squashed.branch!)
  await git(repo, 'commit', '-q', '-m', 'Both at once')
  // Merged on the remote, which the main checkout's own branch has not taken in yet.
  await git(repo, 'update-ref', 'refs/remotes/origin/main', remote.branch!)
  await git(repo, 'config', 'remote.origin.url', join(repo, 'nowhere'))
  await git(repo, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*')
  await git(repo, 'config', 'branch.main.remote', 'origin')
  await git(repo, 'config', 'branch.main.merge', 'refs/heads/main')

  const unmerged = (await worktrees.list(repo)).filter((tree) => tree.unmerged).map((tree) => tree.path)
  assert.deepEqual(unmerged.sort(), [ahead.path, unsaved.path].sort())
})
