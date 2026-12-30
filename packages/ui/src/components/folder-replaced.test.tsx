import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type HostMethodName, type RuntimeInfo, type SessionSummary, type WorkspaceEntry } from '@harnessdesk/protocol'

import { folderToOpenAgain, measureSessionFolders, missingSessionFolder } from '../lib/session-folders'
import { ShellProvider } from '../panels/views'
import { PaneProvider, StoreProvider } from '../state/context'
import { AppStore, emptySnapshot, type AppSnapshot } from '../state/store'
import { FolderGone } from './FolderGone'
import { SessionTree } from './SessionTree'
import { WorkspaceMenu } from './WorkspaceMenu'

/**
 * A folder that is there and is another one than a conversation ran in: after a restore, a move to a new computer or a
 * fresh clone. The conversation is not gone. It stays under its project, which says the folder changed and offers to
 * open it again.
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
  vi.restoreAllMocks()
})

const PROJECT = '/home/jane/storefront'
/** The desk already has the folder that is there now, as it does once it has been opened before this change. */
const ENTRY: WorkspaceEntry = { path: PROJECT, realPath: PROJECT, folderIdentity: '1:2:2', name: 'storefront', lastOpenedAt: 2 }
const runtime = { id: 'agent', name: 'Agent', capabilities: {}, presentation: { name: 'Agent' } } as unknown as RuntimeInfo
const row = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: sessionId('s1'), runtime: runtimeId('agent'), title: 'Cart totals', preview: null, cwd: PROJECT, git: null,
  repo: { root: PROJECT, worktree: false }, folderBinding: { path: PROJECT, identity: '1:1:1' }, folderGone: true,
  folderReplaced: true, status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 1, archived: false, ...over,
})

const storeWith = (history: readonly SessionSummary[], over: Partial<AppSnapshot> = {}) => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), {
    ...emptySnapshot(), status: 'open', home: '/home/jane', workspace: ENTRY, workspaces: [ENTRY],
    activeRuntime: runtime.id, runtimes: [runtime], history, ...measureSessionFolders(emptySnapshot(), history), ...over,
  })
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { paths?: string[] }) => {
    if (method === 'workspace/locate') return params.paths!.map(path => ({ path, state: 'present' }))
    if (method === 'workspace/verifyFolder') return true
    if (method.endsWith('/list')) return []
    return null
  }) as never)
  const open = vi.spyOn(store, 'openWorkspace').mockResolvedValue(true)
  return { store, open }
}

const mount = async (store: AppStore, node: React.ReactNode) => {
  act(() => {
    root.render(<StoreProvider store={store}>
      <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>{node}</ShellProvider>
    </StoreProvider>)
  })
  for (let i = 0; i < 4; i += 1) await act(async () => {})
}

const banner = async (store: AppStore, one: SessionSummary) => mount(store,
  <PaneProvider scope={{ paneId: 'p1', view: { kind: 'conversation', session: sessionKey(one.runtime, one.id) as never }, sessionKey: sessionKey(one.runtime, one.id) as never }}>
    <FolderGone folder={PROJECT} said="refusal" binding={one.folderBinding} replaced={one.folderReplaced} project={one.repo?.root} />
  </PaneProvider>)

const buttons = () => [...document.body.querySelectorAll('button')].map(one => one.textContent?.trim())

it('lists a replaced folder’s conversations under their project, which reads Folder changed, and counts no folder gone', async () => {
  const { store } = storeWith([row()])
  await mount(store, <SessionTree now={2} />)
  expect(container.textContent).toContain('Cart totals')
  expect(container.textContent).toContain('Folder changed')
  expect(container.querySelector('[data-region="gone-folders"]')).toBeNull()
})

it('after the press the same row is listed as any other, with no mark on its project', async () => {
  const { store } = storeWith([row({ folderBinding: { path: PROJECT, identity: '1:2:2' }, folderGone: false, folderReplaced: undefined, folderSince: 2 })])
  await mount(store, <SessionTree now={2} />)
  expect(container.textContent).toContain('Cart totals')
  expect(container.textContent).not.toContain('Folder changed')
  expect(container.querySelector('[data-region="gone-folders"]')).toBeNull()
})

it('a folder that is really gone is still counted as gone', async () => {
  const { store } = storeWith([row({ folderReplaced: undefined, repo: null })])
  await mount(store, <SessionTree now={2} />)
  expect(container.textContent).not.toContain('Cart totals')
  expect(container.querySelector('[data-region="gone-folders"]')?.textContent).toContain('1 folder is gone')
})

it('the conversation still takes no reply, and its path is not marked as gone', () => {
  const rows = [row()]
  const measured = measureSessionFolders(emptySnapshot(), rows)
  expect(measured.foldersGone?.has(PROJECT) ?? false).toBe(false)
  expect(missingSessionFolder(rows[0]!, { ...emptySnapshot(), ...measured })).toBe('Folder changed')
})

it('an agent that still has the conversation open does not hide that its folder changed; a seat that works on is left alone', () => {
  const held = { ...emptySnapshot(), retainedFolderSessions: new Set([sessionKey(row().runtime, row().id)]) }
  expect(missingSessionFolder(row(), held)).toBe('Folder changed')
  expect(missingSessionFolder(row({ folderReplaced: false }), held)).toBeNull()
})

const saved = (path: string, realPath = path): WorkspaceEntry => ({ path, realPath, name: 'saved', lastOpenedAt: 1 })
const at = (path: string, repo: SessionSummary['repo']) => ({ cwd: path, folderBinding: { path, identity: '1:1:1' }, repo })

it('Open again opens the nearest saved project at or above the folder, else the folder itself', () => {
  // A worktree of another repository at the path.
  expect(folderToOpenAgain(at('/p', { root: '/main', worktree: true }), [saved('/main'), saved('/p')])).toBe('/p')
  expect(folderToOpenAgain(at('/p', { root: '/main', worktree: true }), [saved('/main')])).toBe('/p')
  expect(folderToOpenAgain(at('/p/api', { root: '/main', worktree: true }), [saved('/main'), saved('/p')])).toBe('/p')
  // A plain folder inside a home folder kept in Git.
  const home = { root: '/home/jane', worktree: false }
  expect(folderToOpenAgain(at('/home/jane/p', home), [saved('/home/jane'), saved('/home/jane/p')])).toBe('/home/jane/p')
  expect(folderToOpenAgain(at('/home/jane/p', home), [saved('/home/jane')])).toBe('/home/jane')
  expect(folderToOpenAgain(at('/home/jane/p', home), [])).toBe('/home/jane/p')
  // By the name it was opened with, and never a neighbour that only begins the same.
  expect(folderToOpenAgain(at('/disk/p', null), [saved('/home/jane/link', '/disk/p')])).toBe('/home/jane/link')
  expect(folderToOpenAgain(at('/work/shop-two', null), [saved('/work/shop')])).toBe('/work/shop-two')
})

it('a saved folder in another checkout is not opened for it: that would leave the conversation where it is', () => {
  expect(folderToOpenAgain(at('/work/p', { root: '/work/p', worktree: false }), [saved('/work')])).toBe('/work/p')
  expect(folderToOpenAgain(at('/main/.worktrees/p', { root: '/main', worktree: true }), [saved('/main')])).toBe('/main/.worktrees/p')
})

it('the project’s menu opens the folder that changed, inside a home folder kept in Git', async () => {
  const [home, inside] = ['/home/jane', '/home/jane/p']
  const one = row({ ...at(inside, { root: home, worktree: false }) })
  const { store, open } = storeWith([one], { workspace: saved(home), workspaces: [saved(home), saved(inside)] })
  await mount(store, <WorkspaceMenu group={{ root: home, name: 'jane', folders: [home, inside], sessions: [one], updatedAt: 1 }}
    current actualRoot={home} at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={() => {}} />)
  await act(async () => [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Open again'))!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith(inside, { chosen: true })
})

it('a project is not said to have changed when a worktree of it took another conversation’s folder', async () => {
  const one = row({ ...at('/home/jane/p', { root: PROJECT, worktree: true }) })
  const { store } = storeWith([one])
  await mount(store, <WorkspaceMenu group={{ root: PROJECT, name: 'storefront', folders: [PROJECT], sessions: [one], updatedAt: 1 }}
    current actualRoot={PROJECT} at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={() => {}} />)
  expect(document.body.textContent).not.toContain('Open again')
})

it('the project’s menu offers Open again', async () => {
  const { store, open } = storeWith([row()])
  await mount(store, <WorkspaceMenu group={{ root: PROJECT, name: 'storefront', folders: [PROJECT], sessions: [row()], updatedAt: 1 }}
    current actualRoot={PROJECT} at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={() => {}} />)
  const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.textContent?.includes('Open again'))
  expect(item).toBeDefined()
  await act(async () => item!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith(PROJECT, { chosen: true })
})

it('where the message box was: Folder changed, and Open again opens the project', async () => {
  const { store, open } = storeWith([row()])
  await banner(store, row())
  expect(document.body.textContent).toContain('Folder changed')
  expect(document.body.textContent).toContain('Open it again to use it.')
  expect(document.body.textContent).not.toContain('folder is gone')
  expect(buttons()).toContain('Archive')
  const again = [...document.body.querySelectorAll('button')].find(one => one.textContent?.trim() === 'Open again')!
  await act(async () => again.click())
  expect(open).toHaveBeenCalledExactlyOnceWith(PROJECT, { chosen: true, staysOn: sessionKey(runtimeId('agent'), sessionId('s1')) })
})

it('a conversation that stays with the old folder is not told that opening it again will help', async () => {
  const { store } = storeWith([row({ folderReplaced: false })])
  await banner(store, row({ folderReplaced: false }))
  expect(document.body.textContent).toContain('Folder changed')
  expect(document.body.textContent).not.toContain('Open it again')
  expect(buttons()).not.toContain('Open again')
  expect(buttons()).toContain('Open a copy in another folder')
})
