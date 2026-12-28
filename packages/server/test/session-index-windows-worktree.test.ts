import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { runtimeId, sessionId, type SessionSummary } from '@harnessdesk/protocol'

/**
 * A worktree folder removed by hand keeps its conversation under the project
 * it was cut from (#2443). On Windows the conversation's cwd and the worktree
 * record can spell one folder with different separators and letter case, and
 * the conversation can run in a subfolder of it (#2595, #2601).
 *
 * The index reads the platform once, when it loads, so this file loads it
 * under a Windows platform and puts the real one back afterwards.
 */
const loadUnderWindows = async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    return await import('../src/session-index.js')
  } finally {
    Object.defineProperty(process, 'platform', descriptor)
  }
}

const summary = (id: string, cwd: string): SessionSummary => ({
  runtime: runtimeId('fake'), id: sessionId(id), title: `Synthetic ${id}`, cwd,
  createdAt: 1, updatedAt: 1, status: { type: 'notLoaded' },
})

test('a removed Windows worktree keeps its conversation\'s project across separators, case and subfolders', async t => {
  const { SessionIndex } = await loadUnderWindows()
  const root = await mkdtemp(join(tmpdir(), 'hd-index-win-'))
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
  // The comparison helpers read the platform when they run, so it stays Windows for the test.
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const index = new SessionIndex(join(root, 'sessions.sqlite'))
  t.after(async () => {
    index.close()
    Object.defineProperty(process, 'platform', descriptor)
    await rm(root, { recursive: true, force: true })
  })
  const cases = [
    ['subfolder', 'C:\\work\\worktrees\\task\\packages\\ui', 'C:/work/worktrees/task', true],
    ['same folder, other case', 'c:\\WORK\\worktrees\\task', 'C:/work/worktrees/task', true],
    ['sibling sharing a prefix', 'C:\\work\\worktrees\\task-two', 'C:/work/worktrees/task', false],
  ] as const
  for (const [id, cwd, path] of cases) {
    index.upsert(summary(id, cwd), { origin: 'imported' })
    index.rememberWorktree({ runtime: runtimeId('fake'), id: sessionId(id), path, branch: `hd/${id}`, root: 'C:/work/repo', state: 'removed' })
  }
  for (const [id, , , kept] of cases) {
    const row = index.get(runtimeId('fake'), sessionId(id))
    assert.deepEqual(row?.repo ?? null, kept ? { root: 'C:/work/repo', worktree: true } : null, id)
  }
  // History filtered to the project lists the same conversations.
  const listed = index.history({ repoRoot: 'C:/work/repo' })
  assert.deepEqual(listed.data.map(row => row.id).sort(), cases.filter(one => one[3]).map(one => one[0]).sort())
})

test('Windows worktree ownership recognizes live folder aliases and their subfolders', async t => {
  const { SessionIndex } = await loadUnderWindows()
  const { SessionWorktrees } = await import('../src/session-worktrees.js')
  const root = await mkdtemp(join(tmpdir(), 'hd-index-win-'))
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const index = new SessionIndex(join(root, 'sessions.sqlite'))
  t.after(async () => {
    index.close()
    Object.defineProperty(process, 'platform', descriptor)
    await rm(root, { recursive: true, force: true })
  })
  const runtime = runtimeId('fake')
  const id = sessionId('archived')
  const path = 'C:/desk/x'
  index.upsert(summary('archived', path), { origin: 'imported' })
  index.setArchived(runtime, id, true)
  index.rememberWorktree({ runtime, id, path, branch: 'hd/x', root: 'C:/desk/repo', state: 'kept' })
  index.upsert(summary('sibling', 'C:\\desk\\x-other'), { origin: 'imported' })
  assert.equal(index.worktreeInUse(path), false)
  index.upsert(summary('open', 'c:\\Desk\\X'), { origin: 'imported' })
  assert.equal(index.worktreeInUse(path), true)
  await assert.rejects(new SessionWorktrees(index, root, () => false).preview(runtime, id), /A conversation still uses this worktree/)
  index.setArchived(runtime, sessionId('open'), true)
  assert.equal(index.worktreeInUse(path), false)
  index.upsert(summary('subfolder', 'C:\\desk\\x\\src'), { origin: 'imported' })
  assert.equal(index.worktreeInUse(path), true)
})
