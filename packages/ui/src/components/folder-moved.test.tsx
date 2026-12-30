import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { FolderWhereabouts, HostMethodName, RuntimeInfo, SessionSummary, WorkspaceEntry } from '@harnessdesk/protocol'

import { WorkspacesTestPage as WorkspacesSection } from '../test-support/settings-page'
import { ShellProvider } from '../panels/views'
import { StoreProvider } from '../state/context'
import { AppStore, emptySnapshot, type AppSnapshot } from '../state/store'
import { FrontDoor } from './FrontDoor'
import { SessionTree } from './SessionTree'
import { WorkspaceMenu } from './WorkspaceMenu'

/**
 * A project folder that moved: the person changed macOS accounts, so the home
 * folder changed and the same project sits at the same place under the new
 * one, while the desk still knows it by its old path. Every place the old path
 * shows says the folder is gone — never that Git failed — and offers the way
 * back one click away: the folder found, or the folder picker.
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

const HOME = '/home/jane'
const OLD = '/home/user/work/storefront'
const NEW = `${HOME}/work/storefront`
const OLD_ENTRY: WorkspaceEntry = { path: OLD, realPath: OLD, folderIdentity: 'old', name: 'storefront', lastOpenedAt: 2 }
const NEW_ENTRY: WorkspaceEntry = { path: NEW, realPath: NEW, folderIdentity: 'new', name: 'storefront', lastOpenedAt: 1 }
const MESSAGE = `storefront isn't at ${OLD} anymore.`
const GIT_RETRY = 'Git could not confirm which repository this folder belongs to. Try again.'

/** The host's answer: the old folder gone, with or without a folder found at the same place under the new home. */
const locate = (found: string | null) => ({ paths }: { paths: readonly string[] }): FolderWhereabouts[] =>
  paths.map(path => path === OLD ? { path, state: 'missing', message: MESSAGE, found } : { path, state: 'present' })

const runtime = { id: 'agent', name: 'Agent', capabilities: { deleteHistory: 'trash' }, presentation: { name: 'Agent' } } as unknown as RuntimeInfo

/** A real store with only the wire faked, so every request is the one the screens really make. */
const storeWith = (found: string | null, over: Partial<AppSnapshot> = {}, handlers: Partial<Record<HostMethodName, (params: never) => unknown>> = {}) => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), {
    ...emptySnapshot(), status: 'open', home: HOME, workspace: OLD_ENTRY, workspaces: [OLD_ENTRY, NEW_ENTRY],
    activeRuntime: runtime.id, runtimes: [runtime], ...over,
  })
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: never) => {
    if (method === 'workspace/locate') return locate(found)(params)
    const handler = handlers[method]
    if (handler) return handler(params)
    // What the tester saw: every project read about the old path blamed Git.
    if (method === 'agent/list' || method === 'workspace/commands/read' || method === 'git/record/list' || method === 'git/status') throw new Error(GIT_RETRY)
    if (method === 'workspace/verifyFolder') return true
    if (method.endsWith('/list')) return []
    return null
  }) as never)
  const open = vi.spyOn(store, 'openWorkspace').mockResolvedValue(true)
  const picker = vi.spyOn(store, 'requestFolderPicker').mockImplementation(() => {})
  return { store, request, open, picker }
}

const mount = (store: AppStore, node: React.ReactNode) => act(() => {
  root.render(<StoreProvider store={store}>
    <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>{node}</ShellProvider>
  </StoreProvider>)
})

const settle = async () => { for (let i = 0; i < 4; i += 1) await act(async () => {}) }
const button = (label: string): HTMLButtonElement => {
  const found = [...document.body.querySelectorAll('button')].find(one => one.textContent?.trim() === label)
  if (!found) throw new Error(`no button reading “${label}”; buttons: ${[...document.body.querySelectorAll('button')].map(one => one.textContent?.trim()).join(' | ')}`)
  return found
}
const menuItem = (label: string): HTMLElement => {
  const found = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.textContent?.includes(label))
  if (!found) throw new Error(`no menu item “${label}”; items: ${[...document.body.querySelectorAll('[role="menuitem"]')].map(one => one.textContent).join(' | ')}`)
  return found
}
const locatedPaths = (request: ReturnType<typeof vi.fn>): string[] =>
  request.mock.calls.filter(([method]) => method === 'workspace/locate').flatMap(([, params]) => (params as { paths: string[] }).paths)

it('Settings › Workspaces marks the row whose folder is gone, and only that one', async () => {
  const { store } = storeWith(NEW)
  mount(store, <WorkspacesSection />)
  await settle()
  const rows = [...container.querySelectorAll('button')].filter(one => one.textContent?.startsWith('storefront'))
  expect(rows).toHaveLength(2)
  const [old, moved] = rows
  expect(old!.textContent).toContain('Folder not found')
  expect(old!.textContent).not.toContain('Current')
  expect(moved!.textContent).not.toContain('Folder not found')
  // The path reads as one line before it is measured, and hover gives the absolute path.
  const path = moved!.querySelector<HTMLElement>('[data-slot="middle-truncate"]')!
  expect(path.title).toBe(NEW)
  expect(path.querySelector('[data-part="tail"]')!.textContent).toBe('~/work/storefront')
})

it('the project page of a folder that is gone says so, asks Git nothing, and offers the folder found', async () => {
  const { store, request, open } = storeWith(NEW)
  mount(store, <WorkspacesSection focus={OLD} />)
  await settle()
  expect(container.textContent).toContain(MESSAGE)
  expect(container.textContent).not.toContain('Git could not confirm')
  for (const method of ['agent/list', 'workspace/commands/read', 'git/record/list', 'workspace/repositories/read']) {
    expect(request.mock.calls.some(([called]) => called === method)).toBe(false)
  }
  expect(() => button('Open folder')).toThrow()
  await act(async () => button('Use ~/work/storefront').click())
  expect(open).toHaveBeenCalledExactlyOnceWith(NEW, { chosen: true })
})

it('a project the person added stays one they added when they take it up at the folder found', async () => {
  const { store, open } = storeWith(NEW, { workspaces: [{ ...OLD_ENTRY, added: true }, NEW_ENTRY] })
  mount(store, <WorkspacesSection focus={OLD} />)
  await settle()
  await act(async () => button('Use ~/work/storefront').click())
  expect(open).toHaveBeenCalledExactlyOnceWith(NEW, expect.objectContaining({ added: true }))
})

it('with nothing found, the project page offers the folder picker', async () => {
  const { store, picker, open } = storeWith(null)
  mount(store, <WorkspacesSection focus={OLD} />)
  await settle()
  expect(container.textContent).toContain(MESSAGE)
  await act(async () => button('Locate folder…').click())
  expect(picker).toHaveBeenCalledOnce()
  expect(open).not.toHaveBeenCalled()
})

it('a Git refusal that asks to try again is a Try again button, not words', async () => {
  const { store } = storeWith(null, { workspace: NEW_ENTRY, workspaces: [NEW_ENTRY] }, { 'agent/list': () => { throw new Error(GIT_RETRY) } })
  const agentsIn = vi.spyOn(store, 'agentsIn')
  vi.spyOn(store, 'projectChecks').mockResolvedValue({ project: NEW, file: `${NEW}/.harnessdesk/checks.yml`, exists: false, at: null, uncommitted: false, checks: [], problems: [] })
  mount(store, <WorkspacesSection focus={NEW} />)
  await settle()
  const agents = container.querySelector('section[aria-label="Agents"]')!
  expect(agents.textContent).toContain('Git could not confirm which repository this folder belongs to.')
  expect(agents.textContent).not.toContain('belongs to. Try again.')
  const calls = agentsIn.mock.calls.length
  await act(async () => button('Try again').click())
  await settle()
  expect(agentsIn.mock.calls.length).toBe(calls + 1)
})

it('the sidebar project menu says the folder is gone and offers Use or Locate, never Git status', async () => {
  for (const found of [NEW, null]) {
    const { store, request, open, picker } = storeWith(found)
    const refresh = vi.spyOn(store, 'refreshWorkspaceGit')
    mount(store, <WorkspaceMenu group={{ root: OLD, name: 'storefront', folders: [OLD], sessions: [], updatedAt: 0 }}
      current actualRoot={OLD} at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={() => {}} />)
    await settle()
    expect(locatedPaths(request)).toContain(OLD)
    expect(document.body.textContent).toContain(MESSAGE)
    expect(document.body.textContent).not.toContain('Git status could not be read')
    expect(document.body.textContent).not.toContain('Open workspace')
    expect(refresh).not.toHaveBeenCalled()
    if (found) {
      await act(async () => menuItem('Use ~/work/storefront').click())
      expect(open).toHaveBeenCalledExactlyOnceWith(NEW, { chosen: true })
    } else {
      await act(async () => menuItem('Locate folder…').click())
      expect(picker).toHaveBeenCalledOnce()
    }
    act(() => root.unmount())
    root = createRoot(container)
  }
})

it('the sidebar marks the group of the folder that is gone, so two groups of one project tell apart', async () => {
  const history = [{ id: 's1', runtime: runtime.id, title: 'Cart', preview: null, cwd: NEW, git: null, repo: { root: NEW, worktree: false },
    status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 1, archived: false }] as unknown as SessionSummary[]
  const { store } = storeWith(NEW, { history, workspace: OLD_ENTRY })
  mount(store, <SessionTree now={2} />)
  await settle()
  const heads = [...container.querySelectorAll<HTMLElement>('[draggable="true"]')]
  const marked = heads.filter(head => head.textContent?.includes('Folder not found'))
  expect(heads.length).toBeGreaterThanOrEqual(2)
  expect(marked).toHaveLength(1)
  expect(marked[0]!.textContent).toContain('storefront')
})

it('Open in the New Team sheet never does nothing: a folder that is gone is said, and Use opens the folder found', async () => {
  for (const found of [NEW, null]) {
    const refusal = `${OLD} is outside every folder and repository opened here. Open it first.`
    const { store, open, picker } = storeWith(found, {}, { 'flow/catalog': () => { throw new Error(refusal) }, 'agent/list': () => [], 'worktree/list': () => [] })
    vi.spyOn(store, 'loadAgents').mockResolvedValue(undefined)
    const onClose = vi.fn()
    mount(store, <FrontDoor context={{ kind: 'project', root: OLD }} onClose={onClose} onStarted={() => {}} />)
    await settle()
    expect(document.body.textContent).toContain(refusal)
    await act(async () => button('Open storefront').click())
    await settle()
    // Opening a folder that is gone is not tried; the sheet says why and offers the way back.
    expect(open).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(MESSAGE)
    if (found) {
      await act(async () => button('Use ~/work/storefront').click())
      expect(open).toHaveBeenCalledExactlyOnceWith(NEW, { chosen: true })
    } else {
      await act(async () => button('Locate folder…').click())
      expect(picker).toHaveBeenCalledOnce()
    }
    expect(onClose).toHaveBeenCalledOnce()
    act(() => root.unmount())
    root = createRoot(container)
  }
})

it('a folder that is there but is another one now says it changed, on every row of it, and opens again in one click', async () => {
  const CHANGED = 'storefront changed since you opened it.'
  const changed = ({ paths }: { paths: readonly string[] }): FolderWhereabouts[] => paths.map(path => ({ path, state: 'changed', message: CHANGED, found: path }))
  const history = [OLD, NEW].map((cwd, at) => ({ id: `s${at}`, runtime: runtime.id, title: 'Cart', preview: null, cwd, git: null, repo: { root: cwd, worktree: false },
    status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 1, archived: false })) as unknown as SessionSummary[]
  const mounted = (node: React.ReactNode, over: Partial<AppSnapshot> = {}) => {
    const made = storeWith(null, over)
    const answer = made.request.getMockImplementation()!
    made.request.mockImplementation(((method: HostMethodName, params: never) => method === 'workspace/locate' ? Promise.resolve(changed(params)) : answer(method, params)) as never)
    mount(made.store, node)
    return made
  }
  mounted(<SessionTree now={2} />, { history })
  await settle()
  const heads = [...container.querySelectorAll<HTMLElement>('[draggable="true"]')]
  expect(heads).toHaveLength(2)
  for (const head of heads) {
    expect(head.textContent).toContain('Folder changed')
    expect(head.textContent).not.toContain('not found')
  }
  act(() => root.unmount())
  root = createRoot(container)
  const { open } = mounted(<WorkspaceMenu group={{ root: OLD, name: 'storefront', folders: [OLD], sessions: [], updatedAt: 0 }}
    current actualRoot={OLD} at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={() => {}} />)
  await settle()
  expect(document.body.textContent).toContain(CHANGED)
  await act(async () => menuItem('Open again').click())
  expect(open).toHaveBeenCalledExactlyOnceWith(OLD, { chosen: true })
})

it('Open in the New Team sheet opens a folder that changed: the press is the person opening it again', async () => {
  const refusal = 'The project folder changed or is no longer available. Open the intended folder again.'
  const { store, request, open } = storeWith(null, {}, { 'flow/catalog': () => { throw new Error(refusal) }, 'agent/list': () => [], 'worktree/list': () => [] })
  const answer = request.getMockImplementation()!
  request.mockImplementation(((method: HostMethodName, params: never) => method === 'workspace/locate'
    ? Promise.resolve([{ path: OLD, state: 'changed', message: 'storefront changed since you opened it.', found: OLD }]) : answer(method, params)) as never)
  vi.spyOn(store, 'loadAgents').mockResolvedValue(undefined)
  mount(store, <FrontDoor context={{ kind: 'project', root: OLD }} onClose={() => {}} onStarted={() => {}} />)
  await settle()
  await act(async () => button('Open storefront').click())
  await settle()
  expect(open).toHaveBeenCalledExactlyOnceWith(OLD, { chosen: true })
})
