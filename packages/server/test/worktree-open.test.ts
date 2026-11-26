import assert from 'node:assert/strict'
import { win32 } from 'node:path'
import { test } from 'node:test'

import type { GitWorktree } from '@harnessdesk/protocol'

import { markOpen } from '../src/git-worktree.js'
import { withinPathOf } from '../src/path-confinement.js'

const entry = (path: string): GitWorktree => ({
  path, branch: null, head: null, isMain: false, isCurrent: false, bare: false, detached: false,
  locked: null, prunable: null, managed: false, dirty: 0,
})

test('a folder inside a checkout marks it open under Windows path rules too (#2571)', async () => {
  const listed = [entry('C:\\repo'), entry('C:\\repo-other'), entry('C:\\elsewhere')]
  const marked = await markOpen(listed, ['C:\\repo\\src'], async (path) => path, withinPathOf(win32))
  assert.deepEqual(marked.map((row) => row.open), [true, false, false])
})

test('an open folder above a checkout marks it open, and a sibling with a shared prefix does not (#2571)', async () => {
  const marked = await markOpen([entry('/work/app'), entry('/work/app-two')], ['/work'], async (path) => path)
  assert.deepEqual(marked.map((row) => row.open), [true, true])
  const sibling = await markOpen([entry('/work/app-two')], ['/work/app'], async (path) => path)
  assert.deepEqual(sibling.map((row) => row.open), [false])
})

test('a path whose real path never resolves does not hold the answer, and is not open (#2571)', async () => {
  const real = (path: string): Promise<string> => (path === '/mnt/stalled' ? new Promise<string>(() => {}) : Promise.resolve(path))
  const started = Date.now()
  const marked = await markOpen([entry('/work/app')], ['/mnt/stalled', '/work/app/src'], real, undefined, 50)
  assert.deepEqual(marked.map((row) => row.open), [true])
  const alone = await markOpen([entry('/work/app')], ['/mnt/stalled'], real, undefined, 50)
  assert.deepEqual(alone.map((row) => row.open), [false])
  assert.ok(Date.now() - started < 2000)
})

test('a path that is still resolving is not resolved again by the next listing (#2571)', async () => {
  let started = 0
  const real = (path: string): Promise<string> => {
    if (path === '/mnt/hung') { started += 1; return new Promise<string>(() => {}) }
    return Promise.resolve(path)
  }
  await markOpen([entry('/work/app')], ['/mnt/hung'], real, undefined, 20)
  await markOpen([entry('/work/app')], ['/mnt/hung'], real, undefined, 20)
  assert.equal(started, 1)
})

test('two overlapping listings both see a workspace opened through a link as open', async () => {
  const real = (path: string): Promise<string> => path === '/link/app'
    ? new Promise<string>((resolve) => setTimeout(() => resolve('/real/app'), 30))
    : Promise.resolve(path)
  const [first, second] = await Promise.all([
    markOpen([entry('/real/app')], ['/link/app'], real, undefined, 1_000),
    markOpen([entry('/real/app')], ['/link/app'], real, undefined, 1_000),
  ])
  assert.deepEqual([first[0]!.open, second[0]!.open], [true, true])
})
