import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { sessionKey } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { branchFailed, branchFiles, committedStatus, committedTitle, useBranchChanges, type BranchRead } from './branch-changes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const KEY = sessionKey('fixture', 'one')
/** One object, as a store answers until something changes. */
const EMPTY = emptySnapshot()

it('reads a committed file\'s status from its diff header', () => {
  expect(committedStatus('diff --git a/a b/a\nnew file mode 100644\n--- /dev/null\n+++ b/a')).toBe('added')
  expect(committedStatus('diff --git a/a b/a\ndeleted file mode 100644\n--- a/a\n+++ /dev/null')).toBe('deleted')
  expect(committedStatus('diff --git a/a b/b\nsimilarity index 90%\nrename from a\nrename to b')).toBe('renamed')
  expect(committedStatus('diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-new file mode \n+x')).toBe('modified')
})

it('keeps one read per conversation and folder: a new HEAD replaces it, and a failure is not "nothing"', async () => {
  const BASE = 'a'.repeat(40), ONE = 'b'.repeat(40), TWO = 'c'.repeat(40)
  let fail = false
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'session/reviewBase') return { sha: BASE, source: 'recorded' }
    if (method === 'git/isAncestor') return { ancestor: true }
    if (fail) throw new Error('Could not diff')
    const name = `${String(params.to)}.md`
    return { diff: `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-a\n+b` }
  })
  const store = { subscribe: () => () => {}, getSnapshot: () => EMPTY, transport: { request } } as unknown as AppStore
  const seen: BranchRead[] = []
  const Probe = ({ head }: { head: string }) => { seen.push(useBranchChanges(KEY, '/w', head)); return null }
  const host = document.createElement('div'); const root = createRoot(host)
  const show = async (head: string) => { await act(async () => root.render(<StoreProvider store={store}><Probe head={head} /></StoreProvider>)); await act(async () => { await Promise.resolve() }) }
  const diffs = () => request.mock.calls.filter(([method]) => method === 'git/diffRange').length
  await show(ONE)
  expect(branchFiles(seen.at(-1)).map(file => file.path)).toEqual([`${ONE}.md`])
  await show(ONE)
  expect(diffs()).toBe(1)
  await show(TWO)
  expect(diffs()).toBe(2)
  // Only the latest HEAD is held: going back reads again rather than keeping every HEAD ever seen.
  await show(ONE)
  expect(diffs()).toBe(3)
  fail = true
  await show(TWO)
  expect(branchFailed(seen.at(-1))).toBe(true)
  expect(branchFiles(seen.at(-1))).toEqual([])
  // A failed read is not kept: the next poll asks again.
  fail = false
  await act(async () => root.render(null))
  await show(TWO)
  expect(branchFiles(seen.at(-1)).map(file => file.path)).toEqual([`${TWO}.md`])
  await act(async () => root.unmount())
})

it('shows no longer what the other branch has got meanwhile, with HEAD where it was', async () => {
  const MET = 'a'.repeat(40), HEAD = 'b'.repeat(40)
  let met = MET
  const request = vi.fn(async (method: string) => method === 'git/isAncestor' ? { ancestor: true } : method === 'session/reviewBase' ? { sha: MET, source: 'recorded', met: { sha: met, into: 'main' } }
    : { diff: 'diff --git a/a.md b/a.md\n--- a/a.md\n+++ b/a.md\n@@ -1 +1 @@\n-a\n+b' })
  const listeners = new Set<() => void>()
  let snapshot = EMPTY
  const store = { subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn) }, getSnapshot: () => snapshot, transport: { request } } as unknown as AppStore
  const seen: BranchRead[] = []
  const Probe = ({ sweep }: { sweep: string }) => { seen.push(useBranchChanges(KEY, '/merged', HEAD, false, sweep)); return null }
  const root = createRoot(document.createElement('div'))
  const show = async (sweep: string) => { await act(async () => root.render(<StoreProvider store={store}><Probe sweep={sweep} /></StoreProvider>)); await act(async () => { await Promise.resolve() }) }
  await show('0')
  expect(branchFiles(seen.at(-1))).toHaveLength(1)
  expect(committedTitle(seen.at(-1))).toBe('Not in main yet')
  // Asked again with nothing moved, the patch is not read again.
  await show('1')
  expect(request.mock.calls.filter(([method]) => method === 'git/diffRange')).toHaveLength(1)
  // The desk merges: it lists the worktrees again, and nothing else here moves.
  met = HEAD
  await act(async () => { snapshot = { ...snapshot, worktrees: [] }; listeners.forEach(fn => fn()) })
  await act(async () => { await Promise.resolve() })
  expect(branchFiles(seen.at(-1))).toEqual([])
  await act(async () => root.unmount())
})

it('reads nothing when the start is HEAD itself', async () => {
  const BASE = 'a'.repeat(40)
  const request = vi.fn(async (method: string) => method === 'session/reviewBase' ? { sha: BASE, source: 'recorded' } : { ancestor: true, diff: '' })
  const store = { subscribe: () => () => {}, getSnapshot: () => EMPTY, transport: { request } } as unknown as AppStore
  const seen: BranchRead[] = []
  const Probe = () => { seen.push(useBranchChanges(KEY, '/other', BASE)); return null }
  const host = document.createElement('div'); const root = createRoot(host)
  await act(async () => root.render(<StoreProvider store={store}><Probe /></StoreProvider>))
  await act(async () => { await Promise.resolve() })
  expect(seen.at(-1)).toBeNull()
  expect(request.mock.calls.map(([method]) => method)).toEqual(['session/reviewBase'])
  await act(async () => root.unmount())
})
