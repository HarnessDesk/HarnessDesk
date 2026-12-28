import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NO_CAPABILITIES, runtimeId, sessionId, sessionKey, type StorageUsage, type StorageCleanupPreview, type RuntimeInfo } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore, type AppSnapshot } from '../state/store'
import { StorageSection } from './Storage'
import { resolveSection } from './Settings'
import type { PaneView } from '../state/layout'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const info: RuntimeInfo = { id: runtimeId('alpha'), name: 'internal-name', presentation: { name: 'Alpha' }, capabilities: NO_CAPABILITIES }
const usage: StorageUsage = { database: { bytes: 2048 }, snapshots: { count: 2, bytes: 4096, files: [{ name: 'sessions-2026-10-09.sqlite', bytes: 3072 }, { name: 'sessions-2026-10-08.sqlite', bytes: 1024 }] },
  cachedPreviews: { count: 5, bytes: 1024 }, worktrees: { count: 8, bytes: 8192, kept: 2, computing: false, unmeasured: 0, sizes: [] } }
const changes = { modified: 0, untracked: 0, files: [], ignored: [], ignoredCount: 0, unpushedCommits: 0 }
const preview: StorageCleanupPreview = { inventoryToken: 'confirmed', cleanBytes: 2048, candidates: [
  { runtime: info.id, sessionId: sessionId('clean'), title: 'Clean task', path: '/preview/worktrees/clean', bytes: 2048, changes, clean: true },
  { runtime: info.id, sessionId: sessionId('dirty'), title: 'Kept task', path: '/preview/worktrees/dirty', bytes: 1024, changes: { ...changes, ignoredCount: 1, ignored: ['.env'] }, clean: false },
] }
let root: Root, box: HTMLDivElement, request: ReturnType<typeof vi.fn>, notice: ReturnType<typeof vi.fn>, openDestination: ReturnType<typeof vi.fn>, waiting: Promise<never> | null = null
let snapshot: AppSnapshot, mounted: AppStore
let listener: (usage: StorageUsage) => void
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].filter(el => el.textContent?.trim() === name).at(-1)!
const mount = async (reading = usage) => {
  request = vi.fn(async (method: string) => {
    if (method === 'storage/usage') return reading
    if (method === 'storage/cleanupPreview') return preview
    if (method === 'storage/kept') return waiting ?? [{ runtime: info.id, sessionId: sessionId('gone'), title: 'Deleted task', path: '/preview/worktrees/kept', changes: { ...changes, ignoredCount: 1 } }]
    if (method === 'storage/cleanup') return { removed: 1, kept: 1, freedBytes: 2048, refused: [{ path: '/preview/worktrees/dirty', reason: 'changed since you looked' }] }
    if (method === 'history/clearCached') return { count: 5, bytes: 1024 }
    return null
  })
  notice = vi.fn(); openDestination = vi.fn()
  snapshot = { ...emptySnapshot(), runtimes: [info] }
  const own = { getSnapshot: () => snapshot, subscribe: () => () => {},
    subscribeStorageUsage: (fn: typeof listener) => { listener = fn; return () => {} }, notice, openDestination, transport: { request } } as unknown as AppStore
  mounted = own
  await act(async () => root.render(<StoreProvider store={own}><StorageSection /></StoreProvider>))
}
beforeEach(() => { box = document.createElement('div'); document.body.append(box); root = createRoot(box) })
afterEach(() => { act(() => root.unmount()); box.remove(); waiting = null })
it('shows the usage rows, counts, sizes and kept worktrees without second lines', async () => {
  await mount()
  for (const text of ['Conversation database', 'Daily database copies', 'Cached previews', 'Worktrees', '2 KB', '2 files · 4 KB', 'sessions-2026-10-09.sqlite', 'sessions-2026-10-08.sqlite', '5 files · 1 KB', '8 worktrees · 8 KB', '2 kept', 'Deleted task']) expect(box.textContent).toContain(text)
  expect(box.querySelector('[data-slot="row-desc"]')).toBeNull()
  expect(box.querySelector('[title*="1 ignored"]')).not.toBeNull()
})
it('names the unit and omits Clear when no previews are cached', async () => {
  await mount({ ...usage, cachedPreviews: { count: 0, bytes: 0 } })
  expect(box.textContent).toContain('0 files · 0 B')
  expect(button('Clear')).toBeUndefined()
})
it('shows the count at once and Measuring… only while no size is known', async () => {
  await mount({ ...usage, worktrees: { ...usage.worktrees, bytes: 0, computing: true, unmeasured: 8 } })
  expect(box.textContent).toContain('8 worktrees · Measuring…')
  act(() => listener({ ...usage, worktrees: { ...usage.worktrees, bytes: 7168, computing: true, unmeasured: 1 } }))
  expect(box.textContent).toContain('8 worktrees · at least 7 KB')
  expect(box.textContent).not.toContain('Measuring…')
  act(() => listener(usage))
  expect(box.textContent).not.toContain('Measuring…')
})
it('shows the figures while the kept worktrees are still being read', async () => {
  waiting = new Promise(() => {})
  await mount()
  expect(box.textContent).toContain('8 worktrees · 8 KB')
  expect(box.textContent).toContain('2 kept')
  // Whether Archive lists any of them is not known yet, and a button that comes and goes is worse than none.
  expect(button('Show in Archive')).toBeUndefined()
})
it('opens the kept worktrees in Archive from their count', async () => {
  await mount()
  expect([...box.querySelectorAll('button')].filter(el => el.textContent?.trim() === 'Review…')).toHaveLength(1)
  await act(async () => button('Show in Archive').click())
  expect(openDestination).toHaveBeenCalledWith({ kind: 'settings', route: { kind: 'section', section: 'archive', focus: 'kept-worktrees' } })
})
it('shows where a worktree stands that could not be put back, and opens it there', async () => {
  const aside = '/preview/worktrees/.hd-checking-0123456789abcdef-moved', revealWorktree = vi.fn(async () => {})
  waiting = Promise.resolve([{ runtime: info.id, sessionId: sessionId('moved'), title: 'Moved task', path: '/preview/worktrees/moved', aside, reason: `Its folder could not be put back at /preview/worktrees/moved. All its files are in ${aside}.` }]) as never
  await mount()
  Object.assign(mounted, { revealWorktree })
  expect(box.textContent).toContain('Could not be put back')
  expect(box.querySelector(`span[title="${aside}"]`)).not.toBeNull()
  expect(button('Discard worktree…')).toBeUndefined()
  act(() => button('Open folder').click())
  expect(revealWorktree).toHaveBeenCalledWith(info.id, 'moved')
})
it('offers no review when nothing is kept', async () => {
  await mount({ ...usage, worktrees: { ...usage.worktrees, kept: 0 } })
  expect(button('Review…')).toBeTruthy()
  expect([...box.querySelectorAll('button')].some(el => el.textContent?.trim() === 'Show in Archive')).toBe(false)
})
it('reviews two groups and exposes inventories only after the separate discard choice', async () => {
  await mount(); await act(async () => button('Review…').click())
  expect(document.body.textContent).toContain('Clean worktrees')
  expect(document.body.textContent).toContain('Worktrees with content of their own')
  expect(document.body.textContent).not.toContain('.env')
  expect(button('Remove 1 worktree')).toBeTruthy()
  await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"]')!.click())
  expect(document.body.textContent).toContain('.env')
  expect(button('Remove 2 worktrees').getAttribute('data-variant')).toBe('danger')
  expect(button('Remove 2 worktrees').hasAttribute('data-filled')).toBe(true)
  await act(async () => button('Remove 2 worktrees').click())
  expect(request).toHaveBeenCalledWith('storage/cleanup', { olderThanDays: 30, exclude: [], includeDirty: true, inventoryToken: 'confirmed' })
  expect(notice).toHaveBeenCalledWith('info', 'Removed 1 worktree · freed 2 KB · 1 refused')
  expect(document.body.textContent).toContain('changed since you looked')
  expect(button('Review again').getAttribute('data-variant')).toBe('default')
  expect(document.querySelectorAll('[data-slot="dialog-footer"] [data-filled]')).toHaveLength(1)
})
it('keeps cleanup candidates directly in their row cards so neighboring candidates retain dividers', async () => {
  await mount()
  const clean = preview.candidates[0]!
  request.mockImplementation(async (method: string) => method === 'storage/cleanupPreview' ? {
    ...preview,
    cleanBytes: clean.bytes * 2,
    candidates: [clean, { ...clean, sessionId: sessionId('another-clean'), title: 'Another clean task', path: '/preview/worktrees/another-clean' }, preview.candidates[1]!],
  } : null)
  await act(async () => button('Review…').click())
  const rowFor = (title: string) => [...document.querySelectorAll<HTMLElement>('[data-slot="row"]')]
    .find(row => row.querySelector('[data-slot="row-title"]')?.textContent === title)!
  const first = rowFor('Clean task'), second = rowFor('Another clean task')
  expect(first.parentElement?.getAttribute('data-slot')).toBe('rows')
  expect(second.parentElement).toBe(first.parentElement)
  expect(first.nextElementSibling).toBe(second)
  expect(first.matches(':last-child')).toBe(false)

  const dirty = rowFor('Kept task')
  expect(dirty.parentElement?.getAttribute('data-slot')).toBe('rows')
  expect(document.body.textContent).not.toContain('.env')
  await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"]')!.click())
  expect(rowFor('Kept task')).toBe(dirty)
  expect(dirty.nextElementSibling?.textContent).toContain('.env')
  expect(button('Remove 3 worktrees').getAttribute('data-variant')).toBe('danger')
  expect(request.mock.calls.some(([method]) => method === 'storage/cleanup')).toBe(false)
})
it('names the commits that would go with a worktree', async () => {
  await mount()
  const kept = { ...preview.candidates[1]!, changes: { ...changes, commits: ['0123456789 Tidy the shelf'] } }
  request.mockImplementation(async (method: string) => method === 'storage/cleanupPreview' ? { ...preview, candidates: [kept] } : null)
  await act(async () => button('Review…').click())
  expect(document.body.textContent).not.toContain('Tidy the shelf')
  await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"]')!.click())
  expect(document.body.textContent).toContain('This also deletes 1 commit that is on no branch0123456789 Tidy the shelfPut a branch on it first to keep it.')
  expect(document.body.textContent).toContain('Unsaved and ignored content and commits that are on no branch go with the folders.')
  expect(document.body.textContent).not.toContain('0 modified')
})
it('requires confirmation before clearing cached previews', async () => {
  await mount(); await act(async () => button('Clear').click())
  expect(request).not.toHaveBeenCalledWith('history/clearCached', {})
  expect(document.body.textContent).toContain('read again from the runtime')
  await act(async () => button('Clear cached previews').click())
  expect(request).toHaveBeenCalledWith('history/clearCached', {})
})

it('sends open and pinned conversations again at confirmation, including a pane opened during review', async () => {
  await mount()
  snapshot = { ...snapshot, listPrefs: { ...snapshot.listPrefs, pinnedSessions: [sessionKey(info.id, 'pinned')] } }
  await act(async () => button('Review…').click())
  expect(request).toHaveBeenCalledWith('storage/cleanupPreview', { olderThanDays: 30, exclude: [{ runtime: info.id, sessionId: 'pinned' }] })
  snapshot = { ...snapshot, layout: { ...snapshot.layout, root: { kind: 'pane', id: 'opened', view: { kind: 'conversation', session: sessionKey(info.id, 'opened') } } } }
  await act(async () => button('Remove 1 worktree').click())
  expect(request).toHaveBeenCalledWith('storage/cleanup', { olderThanDays: 30, exclude: [{ runtime: info.id, sessionId: 'opened' }, { runtime: info.id, sessionId: 'pinned' }], includeDirty: false, inventoryToken: 'confirmed' })
})

it('retains a completed measurement delivered while the post-cleanup kept list is loading', async () => {
  await mount(); await act(async () => button('Review…').click())
  let finish!: (value: unknown[]) => void
  const held = new Promise<unknown[]>(resolve => { finish = resolve })
  request.mockImplementation(async (method: string) => {
    if (method === 'storage/cleanup') return { removed: 1, kept: 0, freedBytes: 2048, refused: [] }
    if (method === 'storage/usage') return { ...usage, worktrees: { ...usage.worktrees, computing: true } }
    if (method === 'storage/kept') return held
    return null
  })
  await act(async () => button('Remove 1 worktree').click())
  act(() => listener(usage))
  await act(async () => finish([]))
  expect(box.textContent).not.toContain('Measuring…')
  expect(box.textContent).not.toContain('Deleted task')
})

it.each(['pane', 'dock'] as const)('excludes settled room tiles, watching and tile pins from the %s at preview and confirmation', async place => {
  await mount()
  const shown = sessionKey(info.id, 'shown-seat'), legacy = sessionKey(info.id, 'legacy-seat'), pinned = sessionKey(info.id, 'tile-pin')
  const room = (tiles: readonly typeof shown[]): PaneView => ({ kind: 'room', room: 'synthetic-team', watching: [legacy, shown], sideBySide: { tiles, pinned: [pinned] } })
  const setRoom = (view: PaneView) => {
    snapshot = place === 'pane'
      ? { ...snapshot, layout: { ...snapshot.layout, root: { kind: 'pane', id: 'room-pane', view } } }
      : { ...snapshot, workbench: { ...snapshot.workbench, right: { ...snapshot.workbench.right, root: { kind: 'stack', id: 'room-stack', views: [{ id: 'room-dock', view }], active: 'room-dock' } } } }
  }
  // A settled transcript stays in the window after its host live handle is released.
  snapshot = { ...snapshot, sessions: new Map([[shown, { runtime: info.id, id: sessionId('shown-seat'), cwd: '/preview/worktrees/shown-seat', status: { type: 'idle' as const }, createdAt: 0, updatedAt: 0, turns: [], itemsLoaded: true }]]) }
  setRoom(room([shown]))
  await act(async () => button('Review…').click())
  const excluded = (method: string) => request.mock.calls.find(([name]) => name === method)![1].exclude.map((row: { sessionId: string }) => row.sessionId).sort()
  expect(excluded('storage/cleanupPreview')).toEqual(['legacy-seat', 'shown-seat', 'tile-pin'])
  setRoom(room([shown, sessionKey(info.id, 'new-seat')]))
  await act(async () => button('Remove 1 worktree').click())
  expect(excluded('storage/cleanup')).toEqual(['legacy-seat', 'new-seat', 'shown-seat', 'tile-pin'])
})

it('keeps a filled proceeding action while a preview is loading and after a refusal to read it', async () => {
  await mount()
  let refuse!: (error: Error) => void
  request.mockImplementation((method: string) => method === 'storage/cleanupPreview' ? new Promise((_resolve, reject) => { refuse = reject }) : Promise.resolve(null))
  await act(async () => button('Review…').click())
  expect(button('Review again').disabled).toBe(true)
  expect(button('Review again').getAttribute('data-variant')).toBe('default')
  expect(document.querySelectorAll('[data-slot="dialog-footer"] [data-filled]')).toHaveLength(1)
  await act(async () => refuse(new Error('Inventory unavailable')))
  expect(button('Review again').disabled).toBe(false)
  expect(button('Review again').getAttribute('data-variant')).toBe('default')
  expect(document.querySelectorAll('[data-slot="dialog-footer"] [data-filled]')).toHaveLength(1)
})

it('resolves the Storage route requested by the palette and restored navigation', () => {
  expect(resolveSection('storage')).toBe('storage')
})
