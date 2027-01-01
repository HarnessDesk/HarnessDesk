import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { HostResult, RuntimeInfo, SessionSummary, StorageUsage } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { ArchiveSection } from './Archive'

/**
 * The archive page, and the two honesties it owes the user.
 *
 * It must ask for the archive rather than for everything and filter — a list
 * that quietly asked for the open sessions and looked for a flag nobody sets
 * is empty forever, and looks exactly like an empty archive. And it must say
 * *whose* archive it is showing, because a Codex thread archived here is
 * archived in Codex Desktop too, while a Claude Code conversation archived
 * here is still sitting in Claude Code's own list. Grouping by agent is what
 * lets it say that without being asked: the rail this page used to hang off
 * showed the sentence only after you scoped to one agent, so the view most
 * people saw never said it at all.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const runtime = (id: string, name: string, over: Partial<RuntimeInfo['capabilities']> = {}): RuntimeInfo =>
  ({
    id,
    name,
    capabilities: { archiveHistory: false, deleteHistory: false, ...over },
    presentation: { name },
  }) as unknown as RuntimeInfo

const summary = (id: string, runtimeId: string, cwd = '/repo/app'): SessionSummary =>
  ({
    id,
    runtime: runtimeId,
    title: `Conversation ${id}`,
    preview: null,
    cwd,
    status: { type: 'notLoaded' },
    createdAt: 1,
    updatedAt: 2,
    archived: true,
  }) as unknown as SessionSummary

/** A review that says nothing of note, where a test is not about it. */
const unread = { modified: false, own: [], ownCount: 0, holdsRepository: false, detached: false, usedBy: [], stamp: null }

const mount = async (
  runtimes: readonly RuntimeInfo[],
  rows: Readonly<Record<string, readonly SessionSummary[]>>,
  more: Partial<AppSnapshot> = {},
  reviewRequest?: (method: string, params: { sessionId: string }) => Promise<unknown>,
  { sizes, focus = null, kept = [], inUse = [] }: { readonly inUse?: HostResult<'session/keptWorktreesInUse'>; readonly sizes?: Readonly<Record<string, number>>; readonly focus?: string | null; readonly kept?: HostResult<'storage/kept'> } = {},
): Promise<{ request: ReturnType<typeof vi.fn>; store: AppStore; connectAs: (status: AppSnapshot['status']) => void; change: (next: Partial<AppSnapshot>) => void; measured: (sizes: Readonly<Record<string, number>>) => void }> => {
  const keptPaths = [...new Set(Object.values(rows).flat().flatMap(row => row.worktree?.state === 'kept' ? [row.worktree.path] : []))]
  const usageOf = (known: Readonly<Record<string, number>>): StorageUsage => ({ database: { bytes: 0 }, snapshots: { count: 0, bytes: 0, files: [] }, cachedPreviews: { count: 0, bytes: 0 },
    worktrees: { count: keptPaths.length, kept: keptPaths.length, bytes: 0, unmeasured: keptPaths.length - Object.keys(known).length, computing: Object.keys(known).length < keptPaths.length,
      sizes: Object.entries(known).map(([path, bytes]) => ({ path, bytes })) } })
  const usageListeners = new Set<(usage: StorageUsage) => void>()
  const request = vi.fn(async (method: string, params: { runtimes?: string[]; runtime?: string; sessionId: string }) => method === 'storage/kept' ? [...kept] : method === 'session/keptWorktreesInUse' ? [...inUse] : method === 'storage/usage'
    ? usageOf(sizes ?? Object.fromEntries(keptPaths.map(path => [path, 1024]))) : method !== 'session/index' && reviewRequest
    ? reviewRequest(method, params).then(answer => method === 'session/keptWorktreeReview' && answer ? { own: [], ownCount: 0, usedBy: [], ...answer } : answer) : method === 'session/keptWorktreeReview' ? unread : ({
    data: (params.runtimes ?? [params.runtime!]).flatMap(runtime => rows[runtime] ?? []),
    nextCursor: null,
  }))
  let snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtimes[0]?.id ?? null,
    runtimes: [...runtimes],
    ...more,
  } as AppSnapshot
  const listeners = new Set<() => void>()
  const change = (next: Partial<AppSnapshot>) => {
    snapshot = { ...snapshot, ...next }
    listeners.forEach(notify => notify())
  }
  const connectAs = (status: AppSnapshot['status']) => change({ status })
  const store = {
    subscribe: (notify: () => void) => { listeners.add(notify); return () => listeners.delete(notify) },
    getSnapshot: () => snapshot,
    transport: { request },
    subscribeStorageUsage: (listener: (usage: StorageUsage) => void) => { usageListeners.add(listener); return () => { usageListeners.delete(listener) } },
    unarchiveSession: vi.fn(async () => {}),
    loadArchiveWorktree: vi.fn(async () => 'remove'),
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <ArchiveSection focus={focus} />
      </StoreProvider>,
    )
  })
  return { request, store, connectAs, change, measured: known => usageListeners.forEach(tell => tell(usageOf(known))) }
}

const button = (label: string): HTMLButtonElement | undefined =>
  [...document.body.querySelectorAll('button')].find((node) => node.textContent?.includes(label))
const dialogButton = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(node => node.textContent === label)

const keptRows = (...ids: readonly string[]) => ids.map(id => ({ ...summary(id, 'fake'),
  worktree: { path: `/synthetic/worktrees/${id}`, branch: `harnessdesk/${id}`, state: 'kept' as const } }))
const onlyPackages = async (_method: string, { sessionId }: { sessionId: string }) =>
  ({ modified: false, own: [], ownCount: 0, holdsRepository: false, detached: false, stamp: sessionId })
const rowOf = (title: string) => [...container.querySelectorAll<HTMLElement>('[data-slot="row"]')].find(row => row.textContent?.includes(title))!

const keptSection = () => container.querySelector('section[aria-label="Kept worktrees"]')!
/** Disabled, but still where the keyboard is. */
const off = (one: Element | undefined | null) => one?.getAttribute('aria-disabled') === 'true' || (one as HTMLButtonElement | null)?.disabled === true

it('keeps every row in its place while the archive is read again', async () => {
  const { request, change } = await mount([runtime('fake', 'Demo Agent')], { fake: [summary('one', 'fake'), summary('two', 'fake')] })
  const row = rowOf('Conversation two'), search = container.querySelector('input')!
  let answer!: (page: unknown) => void
  request.mockImplementation(async (method: string) => method === 'session/index' ? new Promise(resolve => { answer = resolve }) : null)
  await act(async () => change({ historyIdentity: [] }))
  expect(rowOf('Conversation two')).toBe(row)
  expect(container.querySelector('input')).toBe(search)
  expect(container.textContent).not.toContain('Reading the archive')
  await act(async () => answer({ data: [summary('new', 'fake'), summary('two', 'fake')], nextCursor: null }))
  expect(rowOf('Conversation two')).toBe(row)
  expect(container.textContent).toContain('Conversation new')
  expect(container.textContent).not.toContain('Conversation one')
})

it('says Reading only the first time, and a read ends although the index keeps changing', async () => {
  let answer!: (page: unknown) => void, reads = 0
  const slow = await mount([runtime('fake', 'Demo Agent')], {})
  slow.request.mockImplementation(async (method: string) => {
    if (method !== 'session/index') return null
    reads++
    return new Promise(resolve => { answer = resolve })
  })
  await act(async () => slow.change({ historyIdentity: [] }))
  expect(container.textContent).not.toContain('Reading the archive')
  expect(container.textContent).toContain('Nothing is archived')
  // Changes that come while it reads wait for its end: one more read covers them all.
  await act(async () => slow.change({ historyIdentity: [] }))
  await act(async () => slow.change({ historyIdentity: [] }))
  expect(reads).toBe(1)
  await act(async () => answer({ data: [summary('late', 'fake')], nextCursor: null }))
  expect(container.textContent).toContain('Conversation late')
  expect(reads).toBe(2)
})

it('keeps the rows when reading them again fails', async () => {
  const { request, change } = await mount([runtime('fake', 'Demo Agent')], { fake: [summary('one', 'fake')] })
  request.mockImplementation(async () => { throw new Error('synthetic refusal') })
  await act(async () => change({ historyIdentity: [] }))
  expect(container.textContent).toContain('could not be read')
  expect(container.textContent).toContain('Conversation one')
})

it('offers the batch before every size is known, and says so', async () => {
  const { measured } = await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('one', 'two') }, {}, onlyPackages, { sizes: { '/synthetic/worktrees/one': 2048 } })
  const action = () => container.querySelector('section[aria-label="Kept worktrees"] [data-slot="section-head"] button')
  expect(rowOf('Conversation one').textContent).toContain('2 KB')
  expect(rowOf('Conversation two').textContent).toContain('—')
  expect(action()?.textContent).toBe('Discard 2 · at least 2 KB…')
  await act(async () => button('Discard 2')!.click())
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('at least 2 KB')
  await act(async () => dialogButton('Keep')!.click())
  await act(async () => measured({ '/synthetic/worktrees/one': 2048, '/synthetic/worktrees/two': 1024 }))
  expect(action()?.textContent).toBe('Discard 2 · 3 KB…')
})

it('does not look into the same kept worktrees again on every change of the index, and keeps what it read', async () => {
  const { request, change } = await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('one', 'two') }, {}, onlyPackages)
  const reviews = () => request.mock.calls.filter(([method]) => method === 'session/keptWorktreeReview').length
  expect(reviews()).toBe(2)
  for (let i = 0; i < 3; i++) await act(async () => change({ historyIdentity: [] }))
  expect(reviews()).toBe(2)
  // Back from another program: read again, with the earlier answers on screen until then.
  const ready = request.getMockImplementation() as (method: string, params: never) => Promise<unknown>
  request.mockImplementation(async (method: string, params: never) => method === 'session/keptWorktreeReview' ? new Promise(() => {}) : ready(method, params))
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(reviews()).toBe(4)
  expect(container.textContent).not.toContain('Checking…')
  expect(off(button('Discard 2'))).toBe(false)
})

it('opens at the kept worktrees when Storage sent the person there', async () => {
  const seen = vi.spyOn(Element.prototype, 'scrollIntoView')
  await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('one') }, {}, onlyPackages, { focus: 'kept-worktrees' })
  expect(seen.mock.contexts.map(node => (node as Element).textContent?.slice(0, 14))).toEqual(['Kept worktrees'])
  seen.mockRestore()
})

it('lists kept worktrees together while their sizes are still loading', async () => {
  const rows = ['one', 'two'].map(id => ({
    ...summary(id, 'fake'),
    worktree: { path: `/synthetic/worktrees/${id}`, branch: `harnessdesk/${id}`, state: 'kept' as const },
  }))
  await mount([runtime('fake', 'Demo Agent')], { fake: rows }, {}, () => new Promise(() => {}))
  const list = container.querySelector('section[aria-label="Kept worktrees"]')
  expect(list?.textContent ?? '').toContain('Conversation one')
  expect(list?.textContent ?? '').toContain('Conversation two')
  expect(off(button('Checking 0 of 2…'))).toBe(true)
})

it('confirms one reviewed batch and names a changed folder among successful discards', async () => {
  const rows = ['one', 'two', 'three', 'dirty', 'repository', 'in-use', 'detached'].map(id => ({
    ...summary(id, 'fake'),
    worktree: { path: `/synthetic/worktrees/${id}`, branch: `harnessdesk/${id}`, state: 'kept' as const },
  }))
  const { request } = await mount([runtime('fake', 'Demo Agent')], { fake: rows }, {}, async (method, { sessionId }) => {
    if (method === 'session/discardIgnoredWorktree') {
      if (sessionId === 'two') throw new Error('The worktree changed. Review it again.')
      return null
    }
    const modified = sessionId === 'dirty'
    const holdsRepository = sessionId === 'repository'
    const detached = sessionId === 'detached'
    return { modified, own: modified ? ['draft.txt'] : [], ownCount: modified ? 1 : 0, holdsRepository, detached,
      usedBy: sessionId === 'in-use' ? [{ runtime: 'fake', sessionId: 'reader', title: 'Read it again', archived: false }] : [],
      stamp: modified || holdsRepository || sessionId === 'in-use' || detached ? null : sessionId }
  })
  expect(rowOf('Conversation in-use').textContent).toContain('Conversation in-useIn use by “Read it again”1 KBOpen')
  await act(async () => button('Discard 3 · 3 KB')!.click())
  const dialog = document.querySelector('[role="alertdialog"]')
  expect(dialog?.textContent).toContain('Discard 3 worktrees?')
  expect(dialog?.textContent).toContain('3 KB')
  expect(request.mock.calls.filter(([method]) => method === 'session/discardIgnoredWorktree')).toHaveLength(0)
  await act(async () => dialogButton('Discard 3')!.click())
  expect(request.mock.calls.filter(([method]) => method === 'session/discardIgnoredWorktree').map(([, params]) => params.sessionId))
    .toEqual(['one', 'two', 'three'])
  expect(document.body.textContent).toContain('2 of 3 worktrees discarded')
  expect(document.body.textContent).toContain('Conversation two · The worktree changed. Review it again.')
})

it('leaves the person free while a batch is discarded, and says how it ended wherever they are', async () => {
  const rows = ['one', 'two', 'other'].map(id => ({
    ...summary(id, 'fake'),
    worktree: { path: `/synthetic/worktrees/${id}`, branch: `harnessdesk/${id}`, state: 'kept' as const },
  }))
  const waiting: (() => void)[] = []
  const { request, store } = await mount([runtime('fake', 'Demo Agent')], { fake: rows }, {}, async (method, { sessionId }) => {
    if (method === 'session/discardIgnoredWorktree') return new Promise<null>(resolve => { waiting.push(() => {
      rows.splice(0, 1)
      resolve(null)
    }) })
    return { modified: sessionId === 'other', own: [], ownCount: 0, detached: false, stamp: sessionId === 'other' ? null : sessionId }
  })
  const notice = vi.fn()
  Object.assign(store, { notice })
  const section = () => container.querySelector('section[aria-label="Kept worktrees"]')
  const reviewsOf = (id: string) => request.mock.calls.filter(([method, params]) => method === 'session/keptWorktreeReview' && params.sessionId === id).length
  await act(async () => button('Discard 2 · 2 KB')!.click())
  await act(async () => dialogButton('Discard 2')!.click())
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(section()?.textContent).toContain('Discarding 1 of 2…')
  const before = reviewsOf('other')
  await act(async () => waiting[0]!())
  expect(section()?.textContent).toContain('Discarding 2 of 2…')
  expect(section()?.textContent).not.toContain('Conversation one')
  expect(section()?.textContent).toContain('Conversation otherUncommitted changes')
  expect(reviewsOf('other')).toBe(before)

  // Another page, and back: the batch went on, and is still there to see.
  const page = (shown: boolean) => act(async () => root.render(<StoreProvider store={store}>{shown && <ArchiveSection />}</StoreProvider>))
  await page(false)
  await page(true)
  expect(section()?.textContent).toContain('Discarding 2 of 2…')
  await page(false)
  await act(async () => waiting[1]!())
  expect(notice.mock.calls).toEqual([['info', '2 worktrees discarded.']])
  await page(true)
  expect(section()?.textContent).toContain('2 worktrees discarded')
  await page(false)
  await page(true)
  expect(section()?.textContent).not.toContain('discarded')
})

it('names what a kept folder holds of its own, and leaves it out of the batch', async () => {
  const rows = ['built', 'own', 'unread'].map(id => ({ ...summary(id, 'fake'), worktree: { path: `/synthetic/worktrees/${id}`, branch: `harnessdesk/${id}`, state: 'kept' as const } }))
  await mount([runtime('fake', 'Demo Agent')], { fake: rows }, {}, async (_method, { sessionId }) => ({
    modified: false, holdsRepository: false, detached: false,
    own: sessionId === 'own' ? ['.env', 'output/', 'server.log'] : [], ownCount: sessionId === 'own' ? 3 : 0,
    ...(sessionId === 'unread' ? { unread: 'its files could not be read in time' } : {}),
    stamp: sessionId === 'built' ? 'built' : null }))
  const section = container.querySelector('section[aria-label="Kept worktrees"]')!
  expect(section.textContent).toContain('Conversation own.env, output/+1')
  expect(section.querySelector('[title="Only here: .env, output/, server.log"]')).not.toBeNull()
  expect(section.textContent).toContain('Conversation unreadIts files could not be read in time')
  expect(section.textContent).not.toContain('ignored')
  expect(button('Discard 1 · 1 KB…')).toBeTruthy()
})

it('a folder that could not be put back says so, and opens where it is', async () => {
  const row = { ...summary('moved', 'fake'), worktree: { path: '/synthetic/worktrees/moved', branch: 'harnessdesk/moved', state: 'kept' as const } }
  const aside = '/synthetic/worktrees/.hd-checking-0123456789abcdef-moved', unread = `its folder could not be put back at /synthetic/worktrees/moved. Its files are in ${aside}`
  const { store } = await mount([runtime('fake', 'Demo Agent')], { fake: [row] }, {}, async () => ({ modified: false, holdsRepository: false, detached: false, own: [], ownCount: 0, unread, aside, stamp: null }))
  const reveal = store.revealWorktree = vi.fn(async () => {})
  const section = container.querySelector('section[aria-label="Kept worktrees"]')!
  expect(section.querySelector(`[title="${unread}"]`)?.textContent).toBe('Could not be put back')
  expect(section.querySelector('button[aria-label^="Review"]')).toBeNull()
  await act(async () => button('Open folder')!.click())
  expect(reveal).toHaveBeenCalledWith('fake', 'moved')
})

it('a kept worktree whose folder is gone says so, and one press takes it off the list', async () => {
  const row = (state: 'kept' | 'removed') => ({ ...summary('away', 'fake'), worktree: { path: '/synthetic/worktrees/away', branch: 'harnessdesk/away', state } })
  const rows = { fake: [row('kept')] }
  const gone = { modified: false, holdsRepository: false, detached: false, own: [], ownCount: 0, gone: true, stamp: 'gone' }
  const { request, store } = await mount([runtime('fake', 'Demo Agent')], rows, {}, async method => {
    if (method === 'session/discardIgnoredWorktree') rows.fake = [row('removed')]
    return method === 'session/keptWorktreeReview' ? gone : null
  })
  const notice = store.resultNotice = vi.fn() as never
  const section = container.querySelector('section[aria-label="Kept worktrees"]')!
  expect(section.textContent).toContain('Folder is gone')
  expect(section.textContent).toContain('1 stays: with its folder gone')
  // It holds no packages or build output, so the batch and its question are not about it.
  expect(button('Discard 1')).toBeUndefined()
  expect(section.querySelector('button[aria-label^="Review"]')).toBeNull()
  await act(async () => button('Clear')!.click())
  expect(request).toHaveBeenCalledWith('session/discardIgnoredWorktree', { runtime: 'fake', sessionId: 'away', stamp: 'gone' })
  expect(container.querySelector('section[aria-label="Kept worktrees"] [data-slot="row"]')).toBeNull()
  expect(notice).toHaveBeenCalledWith('info', 'Cleared the worktree of “Conversation away”. Its branch harnessdesk/away is kept.')
})

it('a worktree whose folder is gone stays while only Git’s record of it has a commit', async () => {
  const row = { ...summary('away', 'fake'), worktree: { path: '/synthetic/worktrees/away', branch: 'harnessdesk/away', state: 'kept' as const } }
  const { request } = await mount([runtime('fake', 'Demo Agent')], { fake: [row] }, {}, async () => ({ modified: false, holdsRepository: false, detached: false, own: ['commit 0123456789'], ownCount: 1, gone: true, stamp: null }))
  expect(container.querySelector('section[aria-label="Kept worktrees"]')!.textContent).toContain('commit 0123456789')
  expect(button('Clear')!.getAttribute('aria-disabled')).toBe('true')
  expect(button('Clear')!.title).toContain('Put a branch on commit 0123456789 first')
  await act(async () => button('Clear')!.click())
  expect(request.mock.calls.some(([method]) => method === 'session/discardIgnoredWorktree')).toBe(false)
})

it('Clear names staged work and a submodule’s commit that only Git’s record has, and waits', async () => {
  const row = { ...summary('away', 'fake'), worktree: { path: '/synthetic/worktrees/away', branch: 'harnessdesk/away', state: 'kept' as const } }
  await mount([runtime('fake', 'Demo Agent')], { fake: [row] }, {}, async () => ({ modified: false, holdsRepository: false, detached: false, own: ['commit 0123456789 in lib', 'staged notes.md'], ownCount: 2, gone: true, stamp: null }))
  expect(button('Clear')!.getAttribute('aria-disabled')).toBe('true')
  expect(button('Clear')!.title).toBe('Only Git’s record of it has commit 0123456789 in lib, staged notes.md')
})

it('the Discard question says that the folder is gone already, and clears it', async () => {
  const row = { ...summary('kept', 'fake'), worktree: { path: '/synthetic/worktrees/task', branch: 'harnessdesk/task', state: 'kept' as const } }
  const { request } = await mount([runtime('fake', 'Demo Agent')], { fake: [row] })
  request.mockImplementation(async (method: string) => method === 'session/keptWorktreeReview' ? unread : method === 'session/worktreePreview'
    ? { changes: { modified: 0, untracked: 0, unpushedCommits: 0, files: [], ignored: [], ignoredCount: 0 }, holdsRepository: false, gone: true, stamp: 'preview-1' } : { discarded: true })
  await act(async () => (container.querySelector('button[aria-label="Conversation kept actions"]') as HTMLButtonElement).click())
  await act(async () => [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === 'Discard worktree…')!.click())
  const said = document.querySelector('[role="alertdialog"]')!.textContent
  expect(said).toContain('Its folder is gone already. This takes the worktree off the list. The branch is kept.')
  expect(said).not.toContain('There is no undo')
  await act(async () => dialogButton('Clear')!.click())
  expect(request).toHaveBeenCalledWith('session/discardWorktree', { runtime: 'fake', sessionId: 'kept', stamp: 'preview-1' })
})

it('lists a folder a writer and its reader shared once, with both names', async () => {
  const worktree = { path: '/synthetic/worktrees/shared', branch: 'harnessdesk/shared', state: 'kept' as const }
  await mount([runtime('fake', 'Demo Agent')], { fake: [{ ...summary('writer', 'fake'), worktree }, { ...summary('reader', 'fake'), worktree }] }, {}, async () => ({
    modified: false, own: [], ownCount: 0, holdsRepository: false, detached: false, stamp: 'shared' }))
  const rows = container.querySelectorAll('section[aria-label="Kept worktrees"] [data-slot="row"]')
  expect(rows).toHaveLength(1)
  expect(rows[0]!.textContent).toContain('Conversation writer, Conversation reader')
})

it('Stop ends a batch after the folders in hand; one that fails does not', async () => {
  const names = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight']
  const waiting: { done: (value: null) => void; fail: (error: Error) => void }[] = []
  const { request } = await mount([runtime('fake', 'Demo Agent')], { fake: keptRows(...names) }, {}, async (method, params) => method === 'session/discardIgnoredWorktree'
    ? new Promise<null>((done, fail) => { waiting.push({ done, fail }) }) : onlyPackages(method, params))
  const sent = () => request.mock.calls.filter(([method]) => method === 'session/discardIgnoredWorktree').map(([, params]) => params.sessionId)
  await act(async () => button('Discard 8 · 8 KB')!.click())
  await act(async () => dialogButton('Discard 8')!.click())
  expect(sent()).toEqual(names.slice(0, 6))
  await act(async () => waiting[0]!.fail(new Error('The worktree was kept, because it holds .env.')))
  expect(keptSection().textContent).toContain('Discarding 2 of 8…')
  expect(sent()).toEqual(names.slice(0, 7))
  await act(async () => button('Stop')!.click())
  expect(off(button('Stopping…'))).toBe(true)
  await act(async () => { for (const one of waiting.slice(1)) one.done(null) })
  expect(sent()).toEqual(names.slice(0, 7))
  expect(keptSection().textContent).toContain('Stopped. 6 of 8 worktrees discarded')
  expect(keptSection().textContent).toContain('Conversation one · The worktree was kept, because it holds .env.')
  expect(keptSection().textContent).not.toContain('Conversation eight ·')
})

const LATE = 'The worktree was kept, because its files could not be read in time.'
const lateError = () => Object.assign(new Error(LATE), { code: 'worktreeLate' })

it('asks once more for one that was not read in time, after the others and once the desk has nothing left to delete', async () => {
  vi.useFakeTimers()
  try {
    const names = ['one', 'two', 'three'], sent: string[] = []
    let left = 2, letGo = (): void => {}
    const { store } = await mount([runtime('fake', 'Demo Agent')], { fake: keptRows(...names) }, {}, async (method, params) => {
      if (method === 'storage/deletionsWaiting') return left
      if (method !== 'session/discardIgnoredWorktree') return onlyPackages(method, params)
      sent.push(params.sessionId)
      if (params.sessionId === 'three') return new Promise<null>(resolve => { letGo = () => resolve(null) })
      if (sent.filter(id => id === params.sessionId).length === 1 || params.sessionId === 'two') throw lateError()
      return null
    })
    Object.assign(store, { notice: vi.fn() })
    await act(async () => button('Discard 3 · 3 KB')!.click())
    await act(async () => dialogButton('Discard 3')!.click())
    // The others go on, and the person is told nothing of it.
    expect(sent).toEqual(names)
    expect(keptSection().textContent).toContain('Discarding 1 of 3…')
    await act(async () => letGo())
    expect(keptSection().textContent).toContain('Discarding 2 of 3…')
    expect(keptSection().textContent).not.toContain('in time')
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
    expect(sent).toEqual(names)
    left = 0
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    // Once more and no more. What fails again is said.
    expect(sent).toEqual([...names, 'one', 'two'])
    expect(keptSection().textContent).toContain('2 of 3 worktrees discarded')
    expect(keptSection().querySelectorAll('li')).toHaveLength(1)
    expect(keptSection().querySelector('li')?.textContent).toBe(`Conversation two · ${LATE}`)
  } finally { vi.useRealTimers() }
})

it('Stop ends the wait for one that was not read in time, and leaves it as it is', async () => {
  vi.useFakeTimers()
  try {
    const sent: string[] = []
    await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('one', 'two') }, {}, async (method, params) => {
      if (method === 'storage/deletionsWaiting') return 1
      if (method !== 'session/discardIgnoredWorktree') return onlyPackages(method, params)
      sent.push(params.sessionId)
      if (params.sessionId === 'one') throw lateError()
      return null
    })
    await act(async () => button('Discard 2 · 2 KB')!.click())
    await act(async () => dialogButton('Discard 2')!.click())
    expect(keptSection().textContent).toContain('Discarding 2 of 2…')
    await act(async () => button('Stop')!.click())
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(sent).toEqual(['one', 'two'])
    expect(keptSection().textContent).toContain('Stopped. 1 of 2 worktrees discarded')
    expect(keptSection().querySelector('li')).toBeNull()
  } finally { vi.useRealTimers() }
})

it('lists every kept worktree that is counted, also of an agent that is not on the desk and of a conversation that is gone', async () => {
  const here = keptRows('here'), kept = [
    { runtime: here[0]!.runtime, sessionId: here[0]!.id, title: 'Conversation here', path: here[0]!.worktree.path },
    { runtime: 'off' as never, sessionId: 'off' as never, title: 'Of an agent turned off', path: '/synthetic/worktrees/off' },
    { runtime: 'fake' as never, sessionId: 'gone' as never, title: 'Deleted since', path: '/synthetic/worktrees/gone' }]
  const { request } = await mount([runtime('fake', 'Demo Agent')], { fake: here }, {}, async (method, params) => {
    if (method !== 'session/discardIgnoredWorktree') return onlyPackages(method, params)
    kept.splice(kept.findIndex(row => row.sessionId === params.sessionId), 1)
    if (params.sessionId === 'here') here.splice(0)
    return null
  }, { kept })
  expect([...keptSection().querySelectorAll('[data-slot="row-title"]')].map(title => title.textContent)).toEqual(['Conversation here', 'Of an agent turned off', 'Deleted since'])
  await act(async () => button('Discard 3')!.click())
  await act(async () => dialogButton('Discard 3')!.click())
  expect(request.mock.calls.filter(([method]) => method === 'session/discardIgnoredWorktree').map(([, params]) => [params.runtime, params.sessionId]))
    .toEqual([['fake', 'here'], ['off', 'off'], ['fake', 'gone']])
  expect(keptSection().textContent).toContain('3 worktrees discarded')
  expect(keptSection().querySelectorAll('[data-slot="row"]')).toHaveLength(0)
})

it('does not say that nothing is archived over the kept worktrees of an agent that is off', async () => {
  await mount([runtime('fake', 'Demo Agent')], {}, {}, onlyPackages, { focus: 'kept-worktrees', kept: [{ runtime: 'off' as never, sessionId: 'off' as never, title: 'Of an agent turned off', path: '/synthetic/worktrees/off' }] })
  expect(container.textContent).toContain('Of an agent turned off')
  expect(container.textContent).not.toContain('Nothing is archived')
  await act(async () => button('Review')!.click())
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('/synthetic/worktrees/off')
})

it('counts only what may go right now: a folder that came into use leaves the button, the question and the batch', async () => {
  vi.useFakeTimers()
  try {
    const inUse: { path: string; usedBy: { runtime: never; sessionId: never; title: string; archived: boolean }[] }[] = []
    const use = (id: string) => { inUse.push({ path: `/synthetic/worktrees/${id}`, usedBy: [{ runtime: 'fake' as never, sessionId: 'new' as never, title: 'Started since', archived: false }] }) }
    const usersOf = (id: string) => inUse.find(({ path }) => path.endsWith(`/${id}`))?.usedBy ?? []
    const { request } = await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('one', 'two', 'three', 'four') }, {}, async (method, params) => method === 'session/discardIgnoredWorktree' ? null
      : { ...await onlyPackages(method, params), usedBy: usersOf(params.sessionId), stamp: usersOf(params.sessionId).length ? null : params.sessionId }, { inUse })
    const soon = () => act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    const question = () => document.querySelector('[role="alertdialog"]')?.textContent
    expect(button('Discard 4 · 4 KB…')).toBeTruthy()
    // No conversation of the archive changed. The desk is asked.
    use('one'); await soon()
    expect(button('Discard 3 · 3 KB…')).toBeTruthy()
    expect(rowOf('Conversation one').textContent).toContain('In use by “Started since”')
    expect(keptSection().textContent).toContain('1 stays: in use')
    // It is asked at the press as well, and while the question is open.
    use('two')
    await act(async () => button('Discard 3 · 3 KB…')!.click())
    expect(question()).toContain('Discard 2 worktrees?')
    use('three'); await soon()
    expect(question()).toContain('Discard 1 worktree?')
    // What is free again is no part of a question that was asked without it.
    inUse.splice(1, 1); await soon()
    expect(question()).toContain('Discard 1 worktree?')
    use('two')
    await act(async () => dialogButton('Discard 1')!.click())
    expect(request.mock.calls.filter(([method]) => method === 'session/discardIgnoredWorktree').map(([, params]) => params.sessionId)).toEqual(['four'])
    expect(keptSection().textContent).toContain('1 worktree discarded')
    // One that is let go counts again.
    inUse.splice(0); await soon()
    expect(rowOf('Conversation one').textContent).not.toContain('In use')
  } finally { vi.useRealTimers() }
})

it('leaves out what came into use between the last look and the press on the question, and closes a question about nothing', async () => {
  vi.useFakeTimers()
  try {
    const inUse: { path: string; usedBy: never[] }[] = []
    const { request } = await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('one', 'two') }, {}, async (method, params) => method === 'session/discardIgnoredWorktree' ? null : onlyPackages(method, params), { inUse })
    const sent = () => request.mock.calls.filter(([method]) => method === 'session/discardIgnoredWorktree').map(([, params]) => params.sessionId)
    await act(async () => button('Discard 2')!.click())
    inUse.push({ path: '/synthetic/worktrees/one', usedBy: [] })
    await act(async () => dialogButton('Discard 2')!.click())
    expect(sent()).toEqual(['two'])
    expect(keptSection().textContent).toContain('1 worktree discarded')
    inUse.splice(0); await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    await act(async () => button('Discard 2')!.click())
    inUse.push({ path: '/synthetic/worktrees/one', usedBy: [] }, { path: '/synthetic/worktrees/two', usedBy: [] })
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(sent()).toEqual(['two'])
  } finally { vi.useRealTimers() }
})

it('says a reason that many have once, with their names', async () => {
  await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('one', 'two', 'three', 'four') }, {}, async (method, params) => {
    if (method !== 'session/discardIgnoredWorktree') return onlyPackages(method, params)
    if (params.sessionId === 'four') return null
    throw new Error(params.sessionId === 'two' ? 'The worktree was kept, because it holds .env.' : 'The worktree changed. Review it again.')
  })
  await act(async () => button('Discard 4 · 4 KB')!.click())
  await act(async () => dialogButton('Discard 4')!.click())
  expect([...keptSection().querySelectorAll('li')].map(line => line.textContent)).toEqual([
    'Conversation one, Conversation three · The worktree changed. Review it again.',
    'Conversation two · The worktree was kept, because it holds .env.'])
})

it('keeps the keyboard in the list from the question to Stop and to what is said at the end', async () => {
  const waiting: ((value: null) => void)[] = [], rows = keptRows('one', 'two')
  await mount([runtime('fake', 'Demo Agent')], { fake: rows }, {}, async (method, params) => method === 'session/discardIgnoredWorktree'
    ? new Promise<null>(done => { waiting.push(() => { rows.splice(0, 1); done(null) }) }) : onlyPackages(method, params), { focus: 'kept-worktrees' })
  expect(document.activeElement).toBe(button('Discard 2'))
  const pressed = button('Discard 2')!
  pressed.focus()
  await act(async () => pressed.click())
  await act(async () => dialogButton('Discard 2')!.click())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(document.activeElement?.textContent).toBe('Stop')
  await act(async () => (document.activeElement as HTMLButtonElement).click())
  expect(document.activeElement?.textContent).toBe('Stopping…')
  await act(async () => { for (const done of waiting) done(null) })
  expect(document.activeElement?.textContent).toBe('2 worktrees discarded'.replace(/^/, 'Stopped. '))
})

it('looks again into a folder once a conversation in it has ended its turn', async () => {
  const rows = keptRows('one', 'two', 'shared')
  let ended = false
  const { request, change } = await mount([runtime('fake', 'Demo Agent')], { fake: rows }, {}, async (_method, { sessionId }) => ({
    modified: !ended && sessionId === 'one', own: [], ownCount: 0, holdsRepository: false, detached: false, usedBy: !ended && sessionId === 'shared' ? [{ runtime: 'fake', sessionId: 'reader', title: 'Read it again', archived: false }] : [], stamp: ended || sessionId === 'two' ? sessionId : null }))
  const reviews = () => request.mock.calls.filter(([method]) => method === 'session/keptWorktreeReview').map(([, params]) => params.sessionId)
  expect(keptSection().textContent).toContain('Conversation oneUncommitted changes')
  expect(keptSection().textContent).toContain('Conversation sharedIn use')
  expect(reviews()).toEqual(['one', 'two', 'shared'])
  ended = true
  rows[0] = { ...rows[0]!, updatedAt: 3, lastCompletedAt: 3 }
  await act(async () => change({ historyIdentity: [] }))
  expect(reviews().slice(3)).toEqual(['one', 'shared'])
  expect(keptSection().textContent).not.toMatch(/Uncommitted changes|In use/)
  expect(button('Discard 3 · 3 KB…')).toBeTruthy()
})

it('says so when the answer for a discarded worktree never came and nobody is on the page', async () => {
  const rows = ['one', 'two'].map(id => ({ ...summary(id, 'fake'), worktree: { path: `/synthetic/worktrees/${id}`, branch: `harnessdesk/${id}`, state: 'kept' as const } }))
  const waiting: ((error: Error) => void)[] = []
  const { store } = await mount([runtime('fake', 'Demo Agent')], { fake: rows }, {}, async (method, { sessionId }) => method === 'session/discardIgnoredWorktree'
    ? new Promise<null>((_, reject) => { waiting.push(reject) })
    : { modified: false, own: [], ownCount: 0, detached: false, stamp: sessionId })
  const notice = vi.fn()
  Object.assign(store, { notice })
  await act(async () => button('Discard 2 · 2 KB')!.click())
  await act(async () => dialogButton('Discard 2')!.click())
  await act(async () => root.render(<StoreProvider store={store}>{null}</StoreProvider>))
  await act(async () => waiting[0]!(Object.assign(new Error('The connection closed.'), { unanswered: true })))
  await act(async () => waiting[1]!(Object.assign(new Error('The connection closed.'), { unanswered: true })))
  expect(notice.mock.calls).toEqual([['warning', '0 of 2 worktrees discarded. The answer for 2 did not arrive. Settings › Archive checks again.']])
})

const uses = (id: string, archived: boolean, kind?: 'working' | 'waits' | 'later') => ({ runtime: 'fake', sessionId: id, title: `Conversation ${id}`, archived, ...(kind ? { runs: { kind } } : {}) })

it('says which conversation keeps a worktree in use, with the way to end that', async () => {
  let running = true
  let answer!: () => void
  const answered = new Promise<void>(resolve => { answer = resolve })
  const { store } = await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('own', 'shared', 'served') }, {}, async (_method, { sessionId }) => ({
    ...await onlyPackages('', { sessionId }), stamp: null,
    usedBy: sessionId === 'own' ? running ? [uses('own', true, 'working')] : [] : sessionId === 'shared' ? [uses('reader', false), uses('writer', false)] : [uses('server', true, 'waits')] }))
  const openSession = vi.fn(async () => {}), stopArchived = vi.fn(() => answered)
  Object.assign(store, { openSession, stopArchived })
  expect(rowOf('Conversation own').textContent).toBe('Conversation ownStill running1 KBOpenStop')
  expect(rowOf('Conversation shared').textContent).toBe('Conversation sharedIn use by “Conversation reader”+11 KBOpen')
  expect(rowOf('Conversation served').textContent).toBe('Conversation served“Conversation server”· Waits for your answer1 KBOpenStop')
  await act(async () => rowOf('Conversation shared').querySelector('button')!.click())
  expect(openSession).toHaveBeenCalledWith('reader', { runtime: 'fake' })
  await act(async () => rowOf('Conversation own').querySelector<HTMLButtonElement>('button[aria-label^="Stop"]')!.click())
  expect(stopArchived.mock.calls).toEqual([[uses('own', true, 'working'), false]])
  expect(rowOf('Conversation own').textContent).toContain('Stopping…')
  running = false
  await act(async () => answer())
  expect(rowOf('Conversation own').textContent).toBe('Conversation own1 KBReview')
})

it('says what waits as that, with the time of a message set for later, and never that it runs', async () => {
  const at = new Date(); at.setDate(at.getDate() + 1); at.setHours(9, 0, 0, 0)
  await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('asks', 'later', 'works') }, {}, async (_method, { sessionId }) => ({
    ...await onlyPackages('', { sessionId }), stamp: null,
    usedBy: [sessionId === 'later' ? { ...uses('later', true), runs: { kind: 'later', at: at.getTime() } } : uses(sessionId, true, sessionId === 'asks' ? 'waits' : 'working')] }))
  expect(rowOf('Conversation asks').textContent).toBe('Conversation asksWaits for your answer1 KBOpenStop')
  expect(rowOf('Conversation later').textContent).toMatch(/^Conversation laterSends tomorrow, 9:00.AM1 KBOpenStop$/)
  expect(keptSection().querySelector('[data-slot="section-head"]')!.textContent).toBe('Kept worktrees3 stay: 1 waiting for your answer, 1 with a message set for later, 1 still running')
})

it('an idle terminal is not a reason of its own: the button closes it, and says when the folder goes too', async () => {
  const { store } = await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('idle', 'own') }, {}, async (_method, { sessionId }) => ({
    ...await onlyPackages('', { sessionId }), stamp: null, terminal: { goes: sessionId === 'idle' }, ...(sessionId === 'own' ? { own: ['.env'], ownCount: 1 } : {}) }))
  const stopArchived = vi.fn(async () => {})
  Object.assign(store, { stopArchived })
  expect(rowOf('Conversation idle').textContent).toBe('Conversation idleTerminal open1 KBClose terminal and discard')
  expect(rowOf('Conversation own').textContent).toBe('Conversation own.envTerminal open1 KBClose terminal')
  await act(async () => button('Close terminal and discard')!.click())
  expect(stopArchived).toHaveBeenCalledWith({ runtime: 'fake', sessionId: 'idle', title: 'Conversation idle' }, true)
})

it('says that another disk is mounted in one, and leaves it out of the batch', async () => {
  await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('disk') }, {}, async () => ({ ...unread, unread: 'another disk is mounted in it, at node_modules', otherDisk: true }))
  expect(keptSection().textContent).toContain('1 stays: with another disk in it')
  expect(rowOf('Conversation disk').textContent).toContain('Another disk is mounted in it, at node_modules')
  expect(keptSection().textContent).not.toContain('Discard')
})

it('says why one stays as soon as its row is read, while another check hangs', async () => {
  vi.useFakeTimers()
  try {
    await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('stuck', 'env') }, {}, (method, params) => params.sessionId === 'stuck'
      ? new Promise(() => {}) : onlyPackages(method, params).then(review => ({ ...review, own: ['config/.env'], ownCount: 1, stamp: null })))
    await act(async () => vi.advanceTimersByTimeAsync(100))
    expect(keptSection().textContent).toContain('1 stays: with an .env')
    expect(rowOf('Conversation env').textContent).toContain('config/.env')
  } finally { vi.useRealTimers() }
})

it('names the commits that would go in the question', async () => {
  const { request } = await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('kept') })
  request.mockImplementation(async (method: string) => method === 'session/keptWorktreeReview' ? unread : method === 'session/worktreePreview'
    ? { changes: { modified: 0, untracked: 0, unpushedCommits: 0, files: [], ignored: [], ignoredCount: 0, commits: ['0123456789 Tidy the shelf', 'abcdef0123 Paint it'] }, stamp: 'preview-1' } : null)
  await act(async () => button('Review')!.click())
  expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain('This also deletes 2 commits that are on no branch0123456789 Tidy the shelfabcdef0123 Paint itPut a branch on them first to keep them.')
})

it('says in the question where the commit of a worktree on no branch stays, by name', async () => {
  const commits: Record<string, object> = { one: { id: '0123456789', on: 'main' }, two: { id: 'abcdef0123', on: 'v1', tag: true }, three: { id: '0123456789', on: 'main' } }
  const asked = async (...ids: string[]) => {
    await mount([runtime('fake', 'Demo Agent')], { fake: keptRows(...ids) }, {}, async (method, params) => method === 'session/keptWorktreeReview'
      ? { ...await onlyPackages(method, params), ...(commits[params.sessionId] ? { detached: true, commit: commits[params.sessionId] } : {}) } : null)
    expect(keptSection().textContent).not.toContain('no branch')
    await act(async () => button(`Discard ${ids.length} ·`)!.click())
    const said = document.querySelector('[role="alertdialog"]')!.textContent
    await act(async () => dialogButton('Keep')!.click())
    return said
  }
  expect(await asked('one')).toContain('about 1 KB. Its commit 0123456789 stays on main.')
  expect(await asked('two')).toContain('about 1 KB. Its commit abcdef0123 stays on the tag v1.')
  expect(await asked('one', 'three')).toContain('about 2 KB. They are on no branch, and their commits stay on main.')
  expect(await asked('one', 'plain')).toContain('about 2 KB. Branches are kept. One is on no branch, and its commit stays on main.')
  expect(await asked('one', 'plain', 'two')).toContain('about 3 KB. Branches are kept. 2 are on no branch, and their commits stay on main and the tag v1.')
})

it('names the commit of one that stays because no branch has it, and offers no discard for it', async () => {
  const commit = { id: '0123456789' }
  await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('loose') }, {}, async (method, params) => method === 'session/keptWorktreeReview'
    ? { ...await onlyPackages(method, params), detached: true, commit, stamp: null } : { changes: { modified: 0, untracked: 0, unpushedCommits: 0, files: [], ignored: [], ignoredCount: 0 }, stamp: 'preview', holdsRepository: false, commit })
  expect(keptSection().textContent).toContain('1 stays: on no branch')
  expect(rowOf('Conversation loose').textContent).toContain('Commit 0123456789 is on no branch')
  await act(async () => button('Review')!.click())
  const said = document.querySelector('[role="alertdialog"]')!.textContent
  expect(said).toContain('No branch or tag has its commit 0123456789. Put a branch on it first to discard the worktree.')
  expect(said).not.toContain('is kept')
  expect(off(dialogButton('Discard worktree'))).toBe(true)
})

it('says the same about one that is discarded alone', async () => {
  for (const [commit, words] of [[{ id: '0123456789', on: 'main' }, 'Its commit 0123456789 stays on main.'], [undefined, 'The branch is kept.']] as const) {
    await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('one') }, {}, async (method, params) => method === 'session/keptWorktreeReview' ? onlyPackages(method, params)
      : { changes: { modified: 0, untracked: 0, unpushedCommits: 0, files: [], ignored: [], ignoredCount: 0 }, stamp: 'preview', holdsRepository: false, ...(commit ? { commit } : {}) })
    await act(async () => button('Review')!.click())
    expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain(`The folder and its uncommitted and ignored content go. ${words} There is no undo.`)
    expect(off(dialogButton('Discard worktree'))).toBe(false)
    await act(async () => dialogButton('Keep')!.click())
  }
})

it('offers no review before a folder has been looked into', async () => {
  await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('one') }, {}, () => new Promise(() => {}))
  expect(rowOf('Conversation one').textContent).toBe('Conversation oneChecking…1 KB')
})

it('says beside the button what stays and why, and leads to it; nothing greyed is left', async () => {
  const kinds: Record<string, object> = { env1: { own: ['.env'], ownCount: 1 }, env2: { own: ['.env.local', 'a.txt'], ownCount: 2, modified: true },
    work: { own: ['a.txt'], ownCount: 1, modified: true }, used: { usedBy: [uses('reader', false)] } }
  await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('env1', 'built', 'env2', 'work', 'used') }, {}, async (method, { sessionId }) =>
    method === 'session/discardIgnoredWorktree' ? null : { ...await onlyPackages('', { sessionId }), ...kinds[sessionId], ...(kinds[sessionId] ? { stamp: null } : {}) })
  const said = '4 stay: 2 with an .env, 1 with uncommitted work, 1 in use'
  const rows = () => [...keptSection().querySelectorAll('[data-slot="row"]')].length
  expect(rows()).toBe(5)
  await act(async () => button(said)!.click())
  expect(rows()).toBe(4)
  expect(button(said)!.getAttribute('aria-pressed')).toBe('true')
  await act(async () => button(said)!.click())
  expect(rows()).toBe(5)
  await act(async () => button('Discard 1 · 1 KB…')!.click())
  expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain('It holds only packages and build output, about 1 KB. Its branch is kept.')
})

it('names the test reports before a discard, and says after it that they are in the Trash', async () => {
  await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('tested', 'built') }, {}, async (method, { sessionId }) =>
    method === 'session/discardIgnoredWorktree' ? null : { ...await onlyPackages('', { sessionId }), ...(sessionId === 'tested' ? { reports: ['output/'] } : {}) })
  await act(async () => button('Discard 2 · 2 KB…')!.click())
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('They hold only packages, build output and test reports (output/), about 2 KB. The test reports go to the Trash. ')
  await act(async () => [...dialog.querySelectorAll('button')].find(one => one.textContent === 'Discard 2')!.click())
  await vi.waitFor(() => expect(keptSection().textContent).toContain('2 worktrees discarded, 1 test report in the Trash'))
})

it('names the three most common reasons, and counts the others together', async () => {
  const kinds: Record<string, object> = { env1: { own: ['.env'], ownCount: 1 }, env2: { own: ['.env'], ownCount: 1 }, commit: { own: ['commit 0123456789'], ownCount: 1 },
    asks: { usedBy: [uses('asks', true, 'waits')] }, used: { usedBy: [uses('reader', false)] }, work: { modified: true } }
  await mount([runtime('fake', 'Demo Agent')], { fake: keptRows(...Object.keys(kinds)) }, {}, async (_method, { sessionId }) => ({ ...await onlyPackages('', { sessionId }), ...kinds[sessionId], stamp: null }))
  expect(keptSection().textContent).toContain('6 stay: 2 with an .env, 1 with commits on no branch, 1 waiting for your answer, 2 for other reasons')
})

it('shows no button that does nothing when every worktree stays', async () => {
  await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('one') }, {}, async (_method, params) => ({ ...await onlyPackages('', params), own: ['.env'], ownCount: 1, stamp: null }))
  expect(keptSection().querySelector('[data-slot="section-head"]')!.textContent).toBe('Kept worktrees1 stays: with an .env')
  expect(keptSection().querySelector('[data-slot="section-head"] button')).toBeNull()
})

it('waits five seconds for a check that hangs, then offers the others and says which one is left out', async () => {
  vi.useFakeTimers()
  try {
    let answer!: () => void
    await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('one', 'stuck', 'two') }, {}, (method, params) => params.sessionId === 'stuck'
      ? new Promise(resolve => { answer = () => resolve(onlyPackages(method, params)) }) : onlyPackages(method, params))
    await act(async () => vi.advanceTimersByTimeAsync(4_900))
    expect(off(button('Checking 2 of 3…'))).toBe(true)
    await act(async () => vi.advanceTimersByTimeAsync(200))
    expect(off(button('Discard 2 · 2 KB…'))).toBe(false)
    expect(keptSection().textContent).toContain('“Conversation stuck” is still being checked')
    await act(async () => button('Discard 2')!.click())
    expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain('“Conversation stuck” is still being checked, so it is left out.')
    await act(async () => answer())
    expect(button('Discard 3 · 3 KB…')).toBeTruthy()
    expect(keptSection().textContent).not.toContain('still being checked')
  } finally { vi.useRealTimers() }
})

it('goes on to the next folders while the first ones hang', async () => {
  vi.useFakeTimers()
  try {
    const stuck = ['a', 'b', 'c', 'd', 'e', 'f']
    await mount([runtime('fake', 'Demo Agent')], { fake: keptRows(...stuck, 'last') }, {}, (method, params) => stuck.includes(params.sessionId) ? new Promise(() => {}) : onlyPackages(method, params))
    await act(async () => vi.advanceTimersByTimeAsync(6_100))
    expect(off(button('Discard 1 · 1 KB…'))).toBe(false)
    expect(keptSection().textContent).toContain('6 are still being checked')
  } finally { vi.useRealTimers() }
})

it('never cuts off how many files more there are', async () => {
  await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('one') }, {}, async (_method, params) => ({ ...await onlyPackages('', params),
    own: ['.env', 'notes-for-the-person-who-reads-this.md', 'a.txt', 'b.txt'], ownCount: 9, stamp: null }))
  const count = [...rowOf('Conversation one').querySelectorAll('span')].find(node => node.textContent === '+7')!
  expect(count.closest('.truncate')).toBeNull()
})

it('asks once, when every folder has been looked into, and counts them until then', async () => {
  const answers: (() => void)[] = []
  await mount([runtime('fake', 'Demo Agent')], { fake: keptRows('first', 'waiting') }, {}, (method, params) => params.sessionId === 'waiting'
    ? new Promise(resolve => { answers.push(() => resolve(onlyPackages(method, params))) }) : onlyPackages(method, params))
  expect(off(button('Checking 1 of 2…'))).toBe(true)
  await act(async () => answers[0]!())
  expect(off(button('Discard 2 · 2 KB…'))).toBe(false)
})

it('checks whether the folder went after a discard reply was lost', async () => {
  const row = { ...summary('lost-reply', 'fake'),
    worktree: { path: '/synthetic/worktrees/lost-reply', branch: 'harnessdesk/lost-reply', state: 'kept' as const } }
  const { request, connectAs } = await mount([runtime('fake', 'Demo Agent')], { fake: [row] }, {}, async method => {
    if (method === 'session/discardIgnoredWorktree') {
      connectAs('reconnecting')
      throw Object.assign(new Error('The connection to HarnessDesk was lost.'), { unanswered: true })
    }
    if (method === 'session/discardWorktreeStatus') return 'removed'
    return { modified: false, own: [], ownCount: 0, detached: false, stamp: 'lost-reply' }
  })
  const action = container.querySelector<HTMLButtonElement>('section[aria-label="Kept worktrees"] [data-slot="section-head"] button')
  await act(async () => action!.click())
  await act(async () => dialogButton('Discard 1')!.click())
  expect(document.body.textContent).toContain('Checking discard')
  expect(request.mock.calls.some(([method]) => method === 'session/discardWorktreeStatus')).toBe(false)
  await act(async () => connectAs('open'))
  expect(request).toHaveBeenCalledWith('session/discardWorktreeStatus',
    { runtime: 'fake', sessionId: 'lost-reply', path: row.worktree.path }, expect.anything())
  expect(document.body.textContent).toContain('1 worktree discarded')
})

const type = (value: string): void => {
  const field = document.body.querySelector('input')
  if (!field) throw new Error('no search field')
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('reads the local archive index, without asking for native history', async () => {
  const codex = runtime('codex', 'OpenAI Codex', { archiveHistory: true, deleteHistory: 'trash' })
  const { request } = await mount([codex], { codex: [summary('a', 'codex')] })

  expect(request).toHaveBeenCalledWith('session/index', { runtimes: ['codex'], archived: 'only', includeTeamSeats: true, pageSize: 500 })
  expect(document.body.textContent).toContain('Conversation a')
})

it('names where the archive lives, agent by agent, without being asked', async () => {
  const codex = runtime('codex', 'OpenAI Codex', { archiveHistory: true })
  const claude = runtime('claude-code', 'Claude Code')
  await mount([codex, claude], {
    codex: [summary('a', 'codex')],
    'claude-code': [summary('b', 'claude-code')],
  })

  // The page's own promise, that nothing here has been lost.
  expect(document.body.textContent).toContain('Nothing here has been deleted')
  // And both differences at once — no scoping, no clicking to find out.
  expect(document.body.textContent).toContain('keeps this archive itself')
  expect(document.body.textContent).toContain('HarnessDesk keeps this archive')
  expect(document.body.textContent).toContain('still listed in Claude Code’s own window')
})

it('gives an agent a heading only when it has something', async () => {
  const codex = runtime('codex', 'OpenAI Codex', { archiveHistory: true })
  const claude = runtime('claude-code', 'Claude Code')
  await mount([codex, claude], { codex: [summary('a', 'codex')] })

  // A heading over an empty card is a question the reader has to answer.
  expect(document.body.textContent).toContain('OpenAI Codex · 1')
  expect(document.body.textContent).not.toContain('Claude Code')
})

it('offers Restore to everyone and Delete only where it is real', async () => {
  const codex = runtime('codex', 'OpenAI Codex', { archiveHistory: true, deleteHistory: 'trash' })
  const dsh = runtime('dsh', 'DeepSeek Harness')
  await mount([codex, dsh], {
    codex: [summary('a', 'codex')],
    dsh: [summary('b', 'dsh', '/repo/other')],
  })

  expect(button('Restore')?.getAttribute('data-variant')).toBe('outline')
  expect(button('Delete everywhere…')).toBeUndefined()
  await act(async () => (container.querySelector('button[aria-label="Conversation a actions"]') as HTMLButtonElement).click())
  const allowed = document.body.querySelector<HTMLElement>('[role="menuitem"]')!
  expect(allowed.textContent).toBe('Delete everywhere…')
  expect(allowed.getAttribute('aria-disabled')).not.toBe('true')
  await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await act(async () => (container.querySelector('button[aria-label="Conversation b actions"]') as HTMLButtonElement).click())
  const refused = document.body.querySelector<HTMLElement>('[role="menuitem"]')!
  expect(refused.getAttribute('aria-disabled')).toBe('true')
  expect(refused.hasAttribute('data-disabled')).toBe(true)
  expect(refused.title).toBe('DeepSeek Harness doesn’t support deletion.')
  expect(refused.getAttribute('aria-describedby')).toBeNull()
  await act(async () => refused.click())
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(document.body.textContent).not.toContain('Delete conversation')
  expect([...container.querySelectorAll('button')].filter(node => node.textContent?.includes('Restore'))).toHaveLength(2)
})

it('does not offer "Archive instead" for something already archived', async () => {
  const codex = runtime('codex', 'OpenAI Codex', { archiveHistory: true, deleteHistory: 'trash' })
  await mount([codex], { codex: [summary('a', 'codex')] })

  await act(async () => (container.querySelector('button[aria-label="Conversation a actions"]') as HTMLButtonElement).click())
  await act(async () => (document.body.querySelector('[role="menuitem"]') as HTMLElement).click())
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('Delete "Conversation a" everywhere?')
  // A button that would do nothing reads as one that failed.
  expect(button('Archive instead')).toBeUndefined()
  expect(document.body.textContent).not.toContain('archive it instead')
})

it('says the archive is empty in words that explain how to fill it', async () => {
  await mount([runtime('codex', 'OpenAI Codex', { archiveHistory: true })], {})
  expect(document.body.textContent).toContain('Nothing is archived')
  expect(document.body.textContent).toContain('⋯ menu in the sidebar')
  // Nothing to narrow, so nothing to narrow it with.
  expect(document.body.querySelector('input')).toBeNull()
})

it('blames the search only when there was one', async () => {
  const codex = runtime('codex', 'OpenAI Codex', { archiveHistory: true })
  await mount([codex], { codex: [summary('a', 'codex')] })

  type('nothing like this')
  expect(document.body.textContent).toContain('Nothing here matches')
  expect(document.body.textContent).not.toContain('Nothing is archived')

  type('')
  expect(document.body.textContent).toContain('Conversation a')
})

it('shows a read failure without claiming the archive is empty, then recovers on retry', async () => {
  const codex = runtime('codex', 'OpenAI Codex', { archiveHistory: true })
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [codex],
  } as AppSnapshot
  const request = vi.fn()
    .mockRejectedValueOnce(new Error('not started'))
    .mockImplementation(async (method: string) => method === 'storage/kept' ? [] : { data: [], nextCursor: null })
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    transport: { request },
    loadArchiveWorktree: vi.fn(async () => 'remove'),
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <ArchiveSection />
      </StoreProvider>,
    )
  })
  expect(document.body.textContent).toContain('could not be read')
  expect(document.body.textContent).not.toContain('Nothing is archived')
  expect(document.body.textContent).not.toContain('Nothing here matches')

  await act(async () => button('Try again')!.click())
  expect(request.mock.calls.filter(([method]) => method === 'session/index')).toHaveLength(2)
  expect(document.body.textContent).not.toContain('could not be read')
  expect(document.body.textContent).toContain('Nothing is archived')
  expect(document.body.textContent).not.toContain('Nothing here matches')
})


it('names kept worktrees on the label line and confirms the inventory before discard', async () => {
  const row = { ...summary('kept', 'fake'), worktree: { path: '/synthetic/worktrees/task', branch: 'harnessdesk/task', state: 'kept' as const } }
  const { request } = await mount([runtime('fake', 'Demo Agent')], { fake: [row] })
  expect(document.body.textContent).toContain('Worktree kept')
  expect(request).toHaveBeenCalledWith('session/keptWorktreeReview', { runtime: 'fake', sessionId: 'kept' }, { signal: expect.any(AbortSignal) })
  expect(request.mock.calls.some(([method]) => method === 'session/worktreePreview')).toBe(false)
  request.mockImplementation(async (method: string) => method === 'session/keptWorktreeReview' ? unread : method === 'session/worktreePreview'
    ? { changes: { modified: 1, untracked: 0, unpushedCommits: 0, files: ['tracked.txt'], ignored: ['.env', 'ignored/'], ignoredCount: 2 }, stamp: 'preview-1' }
    : { discarded: true })
  await act(async () => (container.querySelector('button[aria-label="Conversation kept actions"]') as HTMLButtonElement).click())
  const discard = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === 'Discard worktree…')!
  expect(discard).toBeDefined()
  await act(async () => discard.click())
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('tracked.txt')
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('.env')
  expect(request.mock.calls.some(([method]) => method === 'session/discardWorktree')).toBe(false)
  await act(async () => button('Discard worktree')!.click())
  expect(request).toHaveBeenCalledWith('session/discardWorktree', { runtime: 'fake', sessionId: 'kept', stamp: 'preview-1' })
})

it('keeps a row visible when Restore is refused', async () => {
  const { store } = await mount([runtime('fake', 'Demo Agent')], { fake: [summary('a', 'fake')] })
  vi.mocked(store.unarchiveSession).mockResolvedValue(false)
  await act(async () => button('Restore')!.click())
  expect(document.body.textContent).toContain('Conversation a')
})

it('asks for another confirmation when the discard inventory changed', async () => {
  const row = { ...summary('kept', 'fake'), worktree: { path: '/synthetic/worktrees/task', branch: 'harnessdesk/task', state: 'kept' as const } }
  const { request } = await mount([runtime('fake', 'Demo Agent')], { fake: [row] })
  const changes = { modified: 1, untracked: 0, unpushedCommits: 0, files: ['tracked.txt'], ignored: [], ignoredCount: 0 }
  request.mockImplementation(async (method: string) => method === 'session/keptWorktreeReview' ? unread : method === 'session/worktreePreview' ? { changes, stamp: 'original' }
    : { discarded: false, preview: { changes: { ...changes, untracked: 1, files: ['tracked.txt', 'new.txt'] }, stamp: 'changed' } })
  await act(async () => (container.querySelector('button[aria-label="Conversation kept actions"]') as HTMLButtonElement).click())
  await act(async () => [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === 'Discard worktree…')!.click())
  await act(async () => button('Discard worktree')!.click())
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('Review this list and confirm again')
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('new.txt')
  expect(request.mock.calls.filter(([method]) => method === 'session/discardWorktree')).toHaveLength(1)
})

it('shows a detached Discard refusal and requires a fresh review', async () => {
  const row = { ...summary('kept', 'fake'), worktree: { path: '/synthetic/worktrees/task', branch: null, state: 'kept' as const } }
  const { request } = await mount([runtime('fake', 'Demo Agent')], { fake: [row] })
  request.mockImplementation(async (method: string) => {
    if (method === 'session/worktreePreview') return {
      changes: { modified: 0, untracked: 0, unpushedCommits: 1, files: [], ignored: [], ignoredCount: 0 }, stamp: 'detached',
    }
    throw new Error('The detached worktree has no branch retaining its commits. Create or check out a branch at its current commit before discarding it.')
  })
  await act(async () => (container.querySelector('button[aria-label="Conversation kept actions"]') as HTMLButtonElement).click())
  await act(async () => [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === 'Discard worktree…')!.click())
  await act(async () => button('Discard worktree')!.click())
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('Create or check out a branch at its current commit')
  expect(button('Discard worktree')!.disabled).toBe(true)
  expect(button('Review again')).toBeDefined()
  expect(container.textContent).toContain('Worktree kept')
})

it('says plainly that an unconfirmed worktree was left alone, and names the way out', async () => {
  const row = { ...summary('kept', 'fake'), worktree: { path: '/synthetic/worktrees/task', branch: 'harnessdesk/task', state: 'kept' as const } }
  const { request } = await mount([runtime('fake', 'Demo Agent')], { fake: [row] })
  const refusal = 'HarnessDesk cannot confirm that this folder is this conversation’s worktree, so nothing was deleted. To remove a worktree, use Remove in History’s worktree list.'
  request.mockImplementation(async () => { throw new Error(refusal) })
  await act(async () => (container.querySelector('button[aria-label="Conversation kept actions"]') as HTMLButtonElement).click())
  await act(async () => [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === 'Discard worktree…')!.click())
  const dialog = document.querySelector('[role="alertdialog"]')
  expect(dialog?.textContent).toContain(refusal)
  expect(dialog?.textContent).not.toContain('Error:')
  expect(button('Discard worktree')!.disabled).toBe(true)
})

it('names a worktree conversation by its project, with the worktree on hover (#2357)', async () => {
  const codex = runtime('codex', 'OpenAI Codex', { archiveHistory: true })
  const worktree = '/state/worktrees/shop-east-1a2b/session-0f9e8d7c'
  const row = { ...summary('w', 'codex', worktree), repo: { root: '/repo/shop-east', worktree: true } } as SessionSummary
  await mount([codex], { codex: [row] })

  expect(document.body.textContent).toContain('shop-east · last active')
  expect(document.body.textContent).not.toContain('session-0f9e8d7c')
  expect(document.body.querySelector(`[title="Folder: ${worktree}"]`)?.textContent).toBe('shop-east')
  // The project's name finds it too, though its folder does not carry it.
  type('shop-east')
  expect(document.body.textContent).toContain('Conversation w')
})

it('names an archived worktree of a same-origin clone after the project the sidebar shows (#2357)', async () => {
  const codex = runtime('codex', 'OpenAI Codex', { archiveHistory: true })
  const origin = 'github.com/acme/shop'
  const live = [
    { ...summary('home', 'codex', '/repo/shop'), repo: { root: '/repo/shop', worktree: false, origin } },
    { ...summary('clone', 'codex', '/repo/shop-team-plan'), repo: { root: '/repo/shop-team-plan', worktree: false, origin } },
  ] as SessionSummary[]
  const worktree = '/state/worktrees/shop-1a2b/session-0f9e8d7c'
  const row = { ...summary('w', 'codex', worktree), repo: { root: '/repo/shop-team-plan', worktree: true, origin } } as SessionSummary
  await mount([codex], { codex: [row] }, { history: live, historyIdentity: live, workspaces: [{ path: '/repo/shop', name: 'shop', lastOpenedAt: 1 }] as never })

  expect(document.body.textContent).toContain('shop · last active')
  expect(document.body.textContent).not.toContain('shop-team-plan')
})


it('keeps archived clones visible without letting their older dates elect the project home (#2519)', async () => {
  const origin = 'github.com/acme/shop'
  const live = { ...summary('live', 'fake', '/repo/shop-current'), archived: false, createdAt: 20,
    repo: { root: '/repo/shop-current', worktree: false, origin } } as SessionSummary
  const archived = { ...summary('old', 'fake', '/repo/shop-old'), createdAt: 1,
    repo: { root: '/repo/shop-old', worktree: false, origin } } as SessionSummary
  await mount([runtime('fake', 'Demo Agent')], { fake: [archived] },
    { history: [live], historyIdentity: [live] })

  expect(document.body.textContent).toContain('Conversation old')
  expect(document.body.querySelector('[title="Folder: /repo/shop-old"]')?.textContent).toBe('shop-current')
  type('shop-current')
  expect(document.body.textContent).toContain('Conversation old')
})

it('names archived conversations after the surviving clone when the former home is gone (#2519)', async () => {
  const origin = 'github.com/acme/shop'
  const rows = [
    { ...summary('gone', 'fake', '/repo/shop-old'), archived: false, createdAt: 1,
      repo: { root: '/repo/shop-old', worktree: false, origin } },
    { ...summary('live', 'fake', '/repo/shop-current'), archived: false, createdAt: 20,
      repo: { root: '/repo/shop-current', worktree: false, origin } },
  ] as SessionSummary[]
  const archived = { ...summary('archived', 'fake', '/state/worktrees/shop/task'), createdAt: 30,
    repo: { root: '/repo/shop-current', worktree: true, origin } } as SessionSummary
  await mount([runtime('fake', 'Demo Agent')], { fake: [archived] },
    { history: rows, historyIdentity: rows, foldersGone: new Map([['/repo/shop-old', 'Folder removed']]) })

  expect(document.body.querySelector('[title="Folder: /state/worktrees/shop/task"]')?.textContent).toBe('shop-current')
})


it.each([
  { newestFirst: true, otherLive: false },
  { newestFirst: false, otherLive: false },
  { newestFirst: true, otherLive: true },
  { newestFirst: false, otherLive: true },
])('elects the oldest checkout for an archive-only project regardless of response order ($newestFirst, $otherLive) (#2566)', async ({ newestFirst, otherLive }) => {
  const origin = 'github.com/acme/archived-shop'
  const oldest = { ...summary('oldest', 'fake', '/repo/shop-home'), createdAt: 1,
    repo: { root: '/repo/shop-home', worktree: false, origin } } as SessionSummary
  const newest = { ...summary('newest', 'fake', '/repo/shop-clone'), createdAt: 20,
    repo: { root: '/repo/shop-clone', worktree: false, origin } } as SessionSummary
  const live = otherLive ? [{ ...summary('other-live', 'fake', '/repo/other'), archived: false,
    repo: { root: '/repo/other', worktree: false, origin: 'github.com/acme/other' } } as SessionSummary] : []
  await mount([runtime('fake', 'Demo Agent')], { fake: newestFirst ? [newest, oldest] : [oldest, newest] },
    { history: live, historyIdentity: live })

  expect(document.body.querySelector('[title="Folder: /repo/shop-home"]')?.textContent).toBe('shop-home')
  expect(document.body.querySelector('[title="Folder: /repo/shop-clone"]')?.textContent).toBe('shop-home')
  type('shop-home')
  expect(document.body.textContent).toContain('Conversation oldest')
  expect(document.body.textContent).toContain('Conversation newest')
})

it.each(['its button, pressed again', 'another window'] as const)('takes down a refused Clear once the row is cleared by %s', async way => {
  const row = (state: 'kept' | 'removed') => ({ ...summary('away', 'fake'), worktree: { path: '/synthetic/worktrees/away', branch: 'harnessdesk/away', state } })
  const rows = { fake: [row('kept')] }
  const gone = { modified: false, holdsRepository: false, detached: false, own: [], ownCount: 0, gone: true, stamp: 'gone' }
  let refuses = true
  const { store, change } = await mount([runtime('fake', 'Demo Agent')], rows, {}, async method => {
    if (method === 'session/discardIgnoredWorktree') {
      if (refuses) throw new Error('The worktree changed. Review it again.')
      rows.fake = [row('removed')]
    }
    return method === 'session/keptWorktreeReview' ? gone : null
  })
  const notice = store.resultNotice = vi.fn() as never
  const withdrawn = store.withdrawNotice = vi.fn() as never
  await act(async () => button('Clear')!.click())
  const subject = 'worktree:/synthetic/worktrees/away'
  expect(notice).toHaveBeenCalledWith('warning', 'The worktree changed. Review it again.', undefined, undefined, subject)
  expect(withdrawn).not.toHaveBeenCalled()

  refuses = false
  if (way === 'another window') {
    rows.fake = [row('removed')]
    await act(async () => change({ historyIdentity: [] }))
  } else await act(async () => button('Clear')!.click())

  expect(container.querySelector('section[aria-label="Kept worktrees"] [data-slot="row"]')).toBeNull()
  expect(withdrawn).toHaveBeenCalledWith(subject)
})

it('says which Team an archived member was in, and finds it by that name', async () => {
  const member = (id: string, teamId: string) => ({ ...summary(id, 'fake'), title: 'Implementer', teamId }) as SessionSummary
  const team = (id: string, sentence: string) => [id, { goal: { id, sentence, state: 'wrapped', origin: { kind: 'person' } }, members: [] }] as const
  const goals = new Map([team('g1', 'Fix the sign-in retry'), team('g2', 'Add CSV export')]) as unknown as AppSnapshot['goals']
  const { request } = await mount([runtime('fake', 'Demo Agent')], { fake: [member('one', 'g1'), member('two', 'g2')] }, { goals })
  const titles = () => [...container.querySelectorAll('[data-slot="row-title"]')].map(one => one.textContent).filter(one => one?.startsWith('Implementer'))
  expect(request).toHaveBeenCalledWith('session/index', expect.objectContaining({ archived: 'only', includeTeamSeats: true }))
  expect(titles()).toEqual(['Implementer · Fix the sign-in retry', 'Implementer · Add CSV export'])
  const search = container.querySelector<HTMLInputElement>('input[type="search"], input[placeholder="Search the archive"]')!
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => { setter.call(search, 'csv'); search.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(titles()).toEqual(['Implementer · Add CSV export'])
})
