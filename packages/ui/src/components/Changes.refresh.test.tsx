import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { DestinationPageScope } from '../panels/destination-page'
import { TopBarOutlet, TopBarProvider } from '../panels/top-bar'
import { ChangesView } from './Details'
import { ChangesReview } from './ChangesReview'
import { TREE_DIFF_EVERY, TREE_POLL_MS } from '../lib/tree-refresh'

/**
 * The tree changes outside an agent turn — a hand edit in the person's editor,
 * a `git restore` in a terminal — and the Changes pane and the review page
 * followed only turns (#2338). Both re-read when the window comes back and,
 * while it is in front, on a slow interval.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

const world = () => {
  let files = [{ path: 'a.ts', status: 'modified', staged: false }]
  let diff = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new'
  const request = vi.fn(async (method: string) => method === 'git/status'
    ? { root: '/fixture', branch: 'main', ahead: 0, behind: 0, files }
    : { diff })
  const snapshot = { ...emptySnapshot(), workspace: { path: '/fixture', name: 'Fixture', lastOpenedAt: 1 } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, focusPane: vi.fn(), notice: vi.fn(), transport: { request } } as unknown as AppStore
  return { store, request, restore: () => { files = []; diff = '' } }
}
const reads = (request: ReturnType<typeof world>['request'], method: string) => request.mock.calls.filter(([name]) => name === method).length

it('shows missing Git in Changes without presenting an empty working tree', async () => {
  const { store, request } = world()
  request.mockRejectedValue(Object.assign(new Error('Git is not installed.'), { code: 'gitNotInstalled' }))
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><ChangesView /></StoreProvider>))
    expect(host.textContent).toContain('Git is not installed')
    expect(host.textContent).not.toContain('Not committed · 0')
    expect(host.querySelector('[aria-label="Which changes"]')).toBeNull()
  } finally { await act(async () => root.unmount()); host.remove() }
})

it('the Changes pane re-reads when the window comes back, and shows what a git command in a terminal did', async () => {
  const { store, request, restore } = world()
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><ChangesView /></StoreProvider>))
    expect(host.textContent).toContain('a.ts')
    const before = reads(request, 'git/status')
    restore()
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(reads(request, 'git/status')).toBe(before + 1)
    expect(reads(request, 'git/diff')).toBeGreaterThanOrEqual(2)
    expect(host.textContent).not.toContain('a.ts')
  } finally { await act(async () => root.unmount()); host.remove() }
})

it('the Changes pane re-reads as soon as a merge the desk made is through, not at the next poll', async () => {
  const { store, request, restore } = world()
  let snapshot = store.getSnapshot()
  const listeners = new Set<() => void>()
  Object.assign(store, { getSnapshot: () => snapshot, subscribe: (one: () => void) => { listeners.add(one); return () => listeners.delete(one) } })
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><ChangesView /></StoreProvider>))
    expect(host.textContent).toContain('a.ts')
    const before = reads(request, 'git/status')
    restore()
    // What `mergeWorktreeBack` ends with: the list of worktrees is read again, the same as it was.
    await act(async () => { snapshot = { ...snapshot, worktrees: [...snapshot.worktrees] }; for (const one of listeners) one() })
    expect(reads(request, 'git/status')).toBe(before + 1)
    expect(host.textContent).not.toContain('a.ts')
  } finally { await act(async () => root.unmount()); host.remove() }
})

it('does not offer to stage the old uncommitted files while Git checks after a commit', async () => {
  const { store, request } = world()
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><ChangesView /></StoreProvider>))
    expect(host.textContent).toContain('Not committed · 1')
    const answer = request.getMockImplementation()!
    let finishStatus!: () => void
    const clean = { root: '/fixture', branch: 'main', ahead: 0, behind: 0, files: [] }
    request.mockImplementation(method => method === 'git/status'
      ? new Promise(resolve => { finishStatus = () => resolve(clean) }) : answer(method))
    await act(async () => window.dispatchEvent(new Event('focus')))
    await act(async () => new Promise(resolve => setTimeout(resolve, 250)))

    // The list keeps its place, says it is being read again, and offers nothing on the old answer.
    expect(host.textContent).toContain('a.ts')
    expect(host.textContent).toContain('Not committed · Updating…')
    expect([...host.querySelectorAll('button')].find(one => one.textContent === 'Stage all')?.disabled).toBe(true)

    await act(async () => finishStatus())
    expect(host.textContent).not.toContain('a.ts')
    expect(host.textContent).not.toContain('Reading the working tree…')
  } finally { await act(async () => root.unmount()); host.remove() }
})

it('counts staged-only files in the conversation pane footer and counts each path once', async () => {
  const { store, request } = world()
  const answer = request.getMockImplementation()!
  request.mockImplementation(async method => method === 'git/status' ? {
    root: '/fixture', branch: 'main', ahead: 0, behind: 0, files: [
      { path: 'a.ts', status: 'modified', staged: false },
      { path: 'a.ts', status: 'modified', staged: true },
      { path: 'b.ts', status: 'modified', staged: true },
    ],
  } : answer(method))
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><ChangesView /></StoreProvider>))
    expect(host.querySelector('[data-slot="content-footer"]')?.textContent).toBe('2 working tree filesagainst main')
  } finally { await act(async () => root.unmount()); host.remove() }
})

it('the Changes pane re-reads on a slow interval only while the window is in front', async () => {
  vi.useFakeTimers()
  const { store, request } = world()
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    await act(async () => root.render(<StoreProvider store={store}><ChangesView /></StoreProvider>))
    const before = reads(request, 'git/status')
    await act(async () => { await vi.advanceTimersByTimeAsync(TREE_POLL_MS) })
    expect(reads(request, 'git/status')).toBe(before + 1)
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(TREE_POLL_MS * 3) })
    expect(reads(request, 'git/status')).toBe(before + 1)
  } finally { await act(async () => root.unmount()); host.remove() }
})

it('a poll with an unchanged status does not read the diff again, and a changed one does', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const { store, request } = world()
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><ChangesView /></StoreProvider>))
    const diffs = reads(request, 'git/diff')
    await act(async () => { await vi.advanceTimersByTimeAsync(TREE_POLL_MS) })
    expect(reads(request, 'git/status')).toBeGreaterThanOrEqual(2)
    expect(reads(request, 'git/diff')).toBe(diffs)
    const answer = request.getMockImplementation()!
    request.mockImplementation(async (method: string) => method === 'git/status'
      ? { root: '/fixture', branch: 'main', ahead: 0, behind: 0, files: [] } : answer(method))
    await act(async () => { await vi.advanceTimersByTimeAsync(TREE_POLL_MS) })
    expect(reads(request, 'git/diff')).toBe(diffs + 1)
  } finally { await act(async () => root.unmount()); host.remove() }
})

it('a terminal rewrite of an already-modified file shows within a few polls, though the status never changes', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const { store, request } = world()
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><ChangesView /></StoreProvider>))
    expect(host.textContent).toContain('+1')
    const diffs = reads(request, 'git/diff')
    const answer = request.getMockImplementation()!
    // `a.ts` stays modified and unstaged; only its hunks change.
    request.mockImplementation(async (method: string) => method === 'git/diff'
      ? { diff: 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,3 @@\n-old\n+new\n+two\n+three' }
      : answer(method))
    await act(async () => { await vi.advanceTimersByTimeAsync(TREE_POLL_MS * (TREE_DIFF_EVERY - 1)) })
    expect(reads(request, 'git/diff')).toBe(diffs)
    await act(async () => { await vi.advanceTimersByTimeAsync(TREE_POLL_MS) })
    expect(reads(request, 'git/diff')).toBe(diffs + 1)
    expect(host.textContent).toContain('+3')
  } finally { await act(async () => root.unmount()); host.remove() }
})

it('a failed poll keeps the last good status and diffs on both screens', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const { store, request } = world()
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  const page = <StoreProvider store={store}><TopBarProvider>
    <DestinationPageScope owner="destination:changes-review" active>
      <ChangesReview root="/fixture" returnTo={{ kind: 'conversation', session: null }} />
    </DestinationPageScope>
  </TopBarProvider></StoreProvider>
  try {
    await act(async () => root.render(<div><StoreProvider store={store}><ChangesView /></StoreProvider>{page}</div>))
    expect(host.textContent).toContain('a.ts')
    request.mockImplementation(async () => { throw new Error('disk busy') })
    await act(async () => { await vi.advanceTimersByTimeAsync(TREE_POLL_MS) })
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(host.textContent).toContain('a.ts')
    expect(host.textContent).toContain('+1')
  } finally { await act(async () => root.unmount()); host.remove() }
})

it('a review page that becomes active again re-reads its diff even when the status is unchanged', async () => {
  const { store, request } = world()
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  const page = (active: boolean) => <StoreProvider store={store}><TopBarProvider>
    <DestinationPageScope owner="destination:changes-review" active={active}>
      <ChangesReview root="/fixture" returnTo={{ kind: 'conversation', session: null }} />
    </DestinationPageScope>
    <TopBarOutlet owner="destination:changes-review" fallback={{ place: null, more: () => null }} />
  </TopBarProvider></StoreProvider>
  try {
    await act(async () => root.render(page(true)))
    await act(async () => root.render(page(false)))
    const answer = request.getMockImplementation()!
    let finishDiff!: (value: { diff: string }) => void
    request.mockImplementation(method => method === 'git/diff' ? new Promise(resolve => { finishDiff = resolve }) : answer(method))
    const diffs = reads(request, 'git/diff')
    await act(async () => root.render(page(true)))
    expect(reads(request, 'git/diff')).toBe(diffs + 1)
    await act(async () => new Promise(resolve => setTimeout(resolve, 250)))
    expect(host.querySelector('[role="status"]')?.textContent).toMatch(/Reading|Updating/)
    const updated = await answer('git/diff') as { diff: string }
    await act(async () => finishDiff({ diff: updated.diff.replace('+new', '+revised') }))
    expect(host.textContent).toContain('revised')
    expect(host.querySelector('[role="status"]')).toBeNull()
  } finally { await act(async () => root.unmount()); host.remove() }
})

it('the review page re-reads on focus while it is the page in view, and not while another page is', async () => {
  const { store, request } = world()
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  const page = (active: boolean) => <StoreProvider store={store}><TopBarProvider>
    <DestinationPageScope owner="destination:changes-review" active={active}>
      <ChangesReview root="/fixture" returnTo={{ kind: 'conversation', session: null }} />
    </DestinationPageScope>
  </TopBarProvider></StoreProvider>
  try {
    await act(async () => root.render(page(true)))
    const before = reads(request, 'git/status')
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(reads(request, 'git/status')).toBe(before + 1)
    await act(async () => root.render(page(false)))
    const hidden = reads(request, 'git/status')
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(reads(request, 'git/status')).toBe(hidden)
  } finally { await act(async () => root.unmount()); host.remove() }
})

it('an open staged-only row reads its staged patch again when the window comes back, though the unstaged diff did not move', async () => {
  let patch = 'diff --git a/s.ts b/s.ts\n--- a/s.ts\n+++ b/s.ts\n@@ -1 +1 @@\n-old\n+first'
  const request = vi.fn(async (method: string, params?: { path?: string; staged?: boolean }) => {
    if (method === 'git/status') return { root: '/fixture', branch: 'main', ahead: 0, behind: 0, files: [{ path: 's.ts', status: 'modified', staged: true }] }
    return { diff: params?.path === 's.ts' && params.staged ? patch : '' }
  })
  const snapshot = { ...emptySnapshot(), workspace: { path: '/fixture', name: 'Fixture', lastOpenedAt: 1 } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, focusPane: vi.fn(), notice: vi.fn(), openFile: vi.fn(), transport: { request } } as unknown as AppStore
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><ChangesView /></StoreProvider>))
    const row = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes('s.ts'))!
    await act(async () => row.click())
    expect(host.textContent).toContain('first')
    patch = patch.replace('+first', '+second')
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(host.textContent).toContain('second')
    expect(host.textContent).not.toContain('first')
  } finally { await act(async () => root.unmount()); host.remove() }
})
