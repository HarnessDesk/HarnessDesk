import assert from 'node:assert/strict'
import { test } from 'node:test'

import { archiveWorktreeOf, parseClientMessage, ValidationError } from '../src/index.js'

const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })

test('the archive setting saves only a declared choice, and an unknown one reads as the default (#2447)', () => {
  for (const mode of ['keep', 'remove', 'removeAndDeleteMerged']) {
    assert.doesNotThrow(() => request('app/state/set', { patch: { archiveWorktree: mode } }), `${mode} is a Settings choice`)
    assert.equal(archiveWorktreeOf({ archiveWorktree: mode }), mode)
  }
  for (const mode of ['deleteEverything', 42, null]) {
    assert.throws(() => request('app/state/set', { patch: { archiveWorktree: mode } }),
      (error: unknown) => error instanceof ValidationError && /keep, remove, removeAndDeleteMerged/.test(error.message))
    assert.equal(archiveWorktreeOf({ archiveWorktree: mode }), 'remove')
  }
  assert.equal(archiveWorktreeOf({}), 'remove', 'archiving removes the worktree and keeps its branch, as it always has')
})

test('deleting session branches names each branch and the commit it was shown at (#2447)', () => {
  assert.doesNotThrow(() => request('worktree/deleteSessionBranches', { root: '/workspace', branches: [{ name: 'harnessdesk/a', tip: 'abc' }], force: true }))
  assert.throws(() => request('worktree/deleteSessionBranches', { root: '/workspace', branches: [{ name: 'harnessdesk/a' }] }), ValidationError)
  assert.throws(() => request('worktree/deleteSessionBranches', { root: '/workspace', branches: 'harnessdesk/a' }), ValidationError)
})
