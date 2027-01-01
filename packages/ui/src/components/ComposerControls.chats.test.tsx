import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AppStore } from '../state/store'
import { StoreProvider } from '../state/context'
import { PlaceControl } from './ComposerControls'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
afterEach(() => { act(() => root.render(null)); vi.restoreAllMocks() })

it('lists No folder first and clears a chosen folder and worktree when selected', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { chatsFolder: '/data/chats', workspace: { path: '/project', name: 'project' } })
  vi.spyOn(store.transport, 'request').mockResolvedValue([] as never)
  await act(async () => root.render(<StoreProvider store={store}><PlaceControl onChooseProject={() => {}} /></StoreProvider>))
  await act(async () => host.querySelector<HTMLButtonElement>('button[title="/project"]')!.click())
  const items = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
  expect(items[0]?.textContent).toBe('No folder')
  await act(async () => items[0]!.click())
  expect(store.getSnapshot().workspace).toBeNull()
  await vi.waitFor(() => {
    const noFolder = host.querySelector<HTMLButtonElement>('button[title="Starts in /data/chats"]')
    expect(noFolder?.textContent).toContain('No folder')
  })
  expect(host.textContent).not.toContain('/data/chats')
  expect(host.textContent).not.toContain('worktree')
})

it('recovers the worktree menu when the open repository had no live facts in recents', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { workspace: { path: '/project', name: 'project', git: null } })
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) =>
    method === 'git/status' ? { branch: 'main', headSha: 'abcd', files: [] } : []) as never)
  await act(async () => root.render(<StoreProvider store={store}><PlaceControl onChooseProject={() => {}} /></StoreProvider>))
  expect(request).toHaveBeenCalledWith('git/status', { root: '/project' })
  await act(async () => { await new Promise<void>(done => requestAnimationFrame(() => done())) })
  expect([...host.querySelectorAll('button')].map(button => button.title)).toContain('Starts in a fresh worktree on its own branch, made when you send; each session gets its own. To work in the folder itself, choose Local.')
})

it('does not offer repository controls for a managed chat workspace', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), {
    chatsFolder: '/data/chats', chatsFolderRoots: ['/data/chats/one'],
    workspace: { path: '/data/chats/one', name: 'one', git: { branch: 'main', headSha: 'abcd', files: [] } },
  })
  vi.spyOn(store.transport, 'request').mockResolvedValue([] as never)
  await act(async () => root.render(<StoreProvider store={store}><PlaceControl onChooseProject={() => {}} /></StoreProvider>))
  expect(host.querySelectorAll('button')).toHaveLength(1)
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
  expect(document.body.textContent).not.toContain('New worktree')
  expect(document.body.textContent).not.toContain('Work in')
})

it('offers no worktree the desk made as a project, and ticks the project the window’s worktree belongs to', async () => {
  const store = new AppStore('ws://localhost:0/')
  const project = { path: '/project', name: 'project', repo: { root: '/project', worktree: false } }
  const byHand = { path: '/project-hotfix', name: 'project-hotfix', repo: { root: '/project', worktree: true } }
  const made = (name: string) => ({ path: `/data/worktrees/project-0/${name}`, name, repo: { root: '/project', worktree: true }, deskWorktree: true as const })
  Object.assign(store.getSnapshot(), { workspace: made('say-goodbye'), workspaces: [made('say-goodbye'), made('gone-one'), byHand, project] })
  vi.spyOn(store.transport, 'request').mockResolvedValue([] as never)
  await act(async () => root.render(<StoreProvider store={store}><PlaceControl onChooseProject={() => {}} /></StoreProvider>))
  await act(async () => host.querySelector<HTMLButtonElement>('button[title="/data/worktrees/project-0/say-goodbye"]')!.click())
  const items = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
  expect(items.map(item => item.textContent)).toEqual(['No folder', 'project-hotfix', 'project', 'Choose folder…'])
  expect(items.find(item => item.textContent === 'project')?.getAttribute('aria-checked')).toBe('true')
})
