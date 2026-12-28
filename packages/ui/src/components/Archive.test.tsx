import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { RuntimeInfo, SessionSummary } from '@harnessdesk/protocol'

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

const mount = async (
  runtimes: readonly RuntimeInfo[],
  rows: Readonly<Record<string, readonly SessionSummary[]>>,
  more: Partial<AppSnapshot> = {},
): Promise<{ request: ReturnType<typeof vi.fn>; store: AppStore }> => {
  const request = vi.fn(async (_method: string, params: { runtimes?: string[]; runtime?: string }) => ({
    data: (params.runtimes ?? [params.runtime!]).flatMap(runtime => rows[runtime] ?? []),
    nextCursor: null,
  }))
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtimes[0]?.id ?? null,
    runtimes: [...runtimes],
    ...more,
  } as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    transport: { request },
    unarchiveSession: vi.fn(async () => {}),
    loadArchiveWorktree: vi.fn(async () => 'remove'),
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <ArchiveSection />
      </StoreProvider>,
    )
  })
  return { request, store }
}

const button = (label: string): HTMLButtonElement | undefined =>
  [...document.body.querySelectorAll('button')].find((node) => node.textContent?.includes(label))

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

  expect(request).toHaveBeenCalledWith('session/index', { runtimes: ['codex'], archived: 'only', pageSize: 500 })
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
    .mockResolvedValue({ data: [], nextCursor: null })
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
  expect(request).toHaveBeenCalledTimes(2)
  expect(document.body.textContent).not.toContain('could not be read')
  expect(document.body.textContent).toContain('Nothing is archived')
  expect(document.body.textContent).not.toContain('Nothing here matches')
})


it('names kept worktrees on the label line and confirms the inventory before discard', async () => {
  const row = { ...summary('kept', 'fake'), worktree: { path: '/synthetic/worktrees/task', branch: 'harnessdesk/task', state: 'kept' as const } }
  const { request } = await mount([runtime('fake', 'Demo Agent')], { fake: [row] })
  expect(document.body.textContent).toContain('Worktree kept')
  expect(request).toHaveBeenCalledWith('worktree/changes', { path: row.worktree.path })
  expect(request.mock.calls.some(([method]) => method === 'session/worktreePreview')).toBe(false)
  request.mockImplementation(async (method: string) => method === 'session/worktreePreview'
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
  request.mockImplementation(async (method: string) => method === 'session/worktreePreview' ? { changes, stamp: 'original' }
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
