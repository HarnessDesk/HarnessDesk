import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { Worktree, WorkspaceEntry } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { SettingsTestScope, WorkspacesTestPage as WorkspacesSection } from '../test-support/settings-page'
import { WorkspacesSection as Page } from './Settings'

/** Settings › Workspaces lists the person's projects, and each row but the one they are in can be forgotten. */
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

const folder = (path: string, over: Partial<WorkspaceEntry> = {}): WorkspaceEntry =>
  ({ path, realPath: path, name: path.split('/').at(-1)!, lastOpenedAt: 1, repo: { root: path, worktree: false }, ...over })

const APP = folder('/home/dev/work/app')
const DOCS = folder('/home/dev/work/docs')
const NOTES = folder('/home/dev/work/notes')
/** One the person cut with git and opened themselves. */
const BY_HAND = folder('/home/dev/work/app-hotfix', { repo: { root: APP.path, worktree: true } })
/** One the desk made for a chat. */
const MADE = folder('/home/dev/.harnessdesk/worktrees/app-0123456789/say-goodbye', { repo: { root: APP.path, worktree: true }, deskWorktree: true })

const mount = (over: Partial<AppSnapshot> = {}, page: string | null = null) => {
  const snapshot = {
    ...emptySnapshot(), status: 'open', home: '/home/dev',
    workspace: APP, workspaces: [APP, MADE, BY_HAND, DOCS, NOTES],
    ...over,
  } as unknown as AppSnapshot
  const store = {
    transport: { request: vi.fn(async () => []) },
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadWorktrees: vi.fn(async () => {}),
    loadLanePreferences: vi.fn(async () => {}),
    forgetWorkspace: vi.fn(async () => {}),
  } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><WorkspacesSection focus={page} /></StoreProvider>))
  return store
}

const folders = (): string => [...container.querySelectorAll('section')].find(one => one.textContent?.startsWith('Folders'))?.textContent ?? ''
const forgets = (): (string | null)[] => [...container.querySelectorAll('button')]
  .filter(one => one.textContent === 'Forget').map(one => one.getAttribute('aria-label'))
const press = (label: string) => act(async () => {
  const found = [...document.body.querySelectorAll('button')].find(one => (one.getAttribute('aria-label') ?? one.textContent) === label)
  if (!found) throw new Error(`no button “${label}”`)
  found.click()
})

it('does not list a worktree the desk made, and keeps one the person made', () => {
  mount()
  expect(folders()).not.toContain('say-goodbye')
  expect(folders()).toContain('app-hotfix')
  expect(folders()).toContain('Folders · 4')
})

it('forgets a folder with one press on its row, and offers none for the project in use', async () => {
  const store = mount()
  expect(forgets()).toEqual(['Forget app-hotfix at ~/work/app-hotfix', 'Forget docs at ~/work/docs', 'Forget notes at ~/work/notes'])
  await press('Forget docs at ~/work/docs')
  await press('Forget notes at ~/work/notes')
  expect(vi.mocked(store.forgetWorkspace).mock.calls).toEqual([[DOCS.path], [NOTES.path]])
  expect(document.body.querySelector('[role="alertdialog"], [role="dialog"]')).toBeNull()
})

it('counts the project of the worktree the window is in as the one in use', () => {
  mount({ workspace: MADE })
  expect(forgets()).not.toContain('Forget app at ~/work/app')
  expect(forgets()).toHaveLength(3)
})

it('asks first when forgetting would drop the folder’s Approvals choice', async () => {
  const store = mount({ approvalsAllowFolders: new Set([DOCS.path]) })
  await press('Forget docs at ~/work/docs')
  expect(store.forgetWorkspace).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('Forget docs?')
  expect(document.body.textContent).toContain('Allow without asking')
  await press('Keep')
  expect(store.forgetWorkspace).not.toHaveBeenCalled()
  await press('Forget docs at ~/work/docs')
  await press('Forget')
  expect(store.forgetWorkspace).toHaveBeenCalledWith(DOCS.path)
})

it('lists the worktrees of the project a notice pointed at, not those of the open one', async () => {
  const tree = { path: '/home/dev/.harnessdesk/worktrees/docs-0123456789/say-hello', branch: 'harnessdesk/say-hello', head: 'abc', isMain: false, managed: true } as Worktree
  const request = vi.fn(async (method: string) => method === 'worktree/list' ? [tree] : [])
  const snapshot = { ...emptySnapshot(), status: 'open', home: '/home/dev', workspace: APP, workspaces: [APP, DOCS] } as unknown as AppSnapshot
  const store = {
    transport: { request }, subscribe: () => () => {}, getSnapshot: () => snapshot,
    loadWorktrees: vi.fn(async () => {}), loadLanePreferences: vi.fn(async () => {}), forgetWorkspace: vi.fn(async () => {}),
  } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><SettingsTestScope><Page focus={`worktrees:${DOCS.path}`} project={null} onProject={() => {}} /></SettingsTestScope></StoreProvider>))
  expect(request).toHaveBeenCalledWith('worktree/list', { root: DOCS.path })
  const section = [...container.querySelectorAll('section')].find(one => one.textContent?.startsWith('Worktrees'))!
  expect(section.textContent).toContain('Worktrees in docs')
  expect(section.textContent).toContain('say-hello')
  expect(store.loadWorktrees).not.toHaveBeenCalled()
})

/** The page's ⋯ menu, and what it offers. */
const more = async (): Promise<string[]> => {
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="More"]')!.click())
  return [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].map(one => one.textContent!.trim())
}
const choose = (label: string) => act(async () => {
  [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(one => one.textContent?.trim() === label)!.click()
})
const question = (): string | null => document.body.querySelector('[role="alertdialog"], [role="dialog"]')?.textContent ?? null
const onList = (): boolean => folders().startsWith('Folders')

it('asks from the project’s page as from its row, in the same words', async () => {
  const over = { approvalsAllowFolders: new Set([DOCS.path]) }
  mount(over)
  await press('Forget docs at ~/work/docs')
  const fromRow = question()
  expect(fromRow).toContain('Allow without asking')
  await press('Keep')

  const store = mount(over, DOCS.path)
  await more()
  await choose('Forget')
  expect(question()).toBe(fromRow)
  expect(store.forgetWorkspace).not.toHaveBeenCalled()
  await press('Keep')
  expect(store.forgetWorkspace).not.toHaveBeenCalled()
  // Kept: the person is still on its page.
  expect(onList()).toBe(false)
  await more()
  await choose('Forget')
  await press('Forget')
  expect(store.forgetWorkspace).toHaveBeenCalledWith(DOCS.path)
  expect(onList()).toBe(true)
})

it('forgets from the page with one press where nothing goes with the folder', async () => {
  const store = mount({}, DOCS.path)
  await more()
  await choose('Forget')
  expect(store.forgetWorkspace).toHaveBeenCalledWith(DOCS.path)
  expect(question()).toBeNull()
  expect(onList()).toBe(true)
})

it.each([
  ['the open folder', APP],
  ['the project of the worktree the window is in', MADE],
])('offers no Forget on the page of %s', async (_, workspace) => {
  mount({ workspace }, APP.path)
  expect(await more()).not.toContain('Forget')
})
