import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { WorkspaceMenu } from './WorkspaceMenu'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it.each(['unlisted', 'alias'])('refreshes the project menu independently of recent-folder paths: %s', async kind => {
  const path = '/work/storefront'
  const store = new AppStore('ws://localhost:0/')
  const other = { path: '/work/other', name: 'other', lastOpenedAt: 2, git: { branch: 'other', sha: null } }
  const alias = { path: '/work/link', realPath: path, folderIdentity: '1:42', name: 'storefront', lastOpenedAt: 1, git: { branch: 'main', sha: null } }
  const recent = kind === 'alias' ? [other, alias] : [other]
  Object.assign(store.getSnapshot(), { workspaces: recent, health: { state: 'ready' } })
  let resolve!: (value: unknown) => void
  const request = vi.spyOn(store.transport, 'request').mockReturnValueOnce(new Promise(done => { resolve = done }) as never)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const group = { root: path, name: 'storefront', sessions: [], folders: [path], updatedAt: 0 }
  try {
    await act(async () => root.render(<StoreProvider store={store}>
      <WorkspaceMenu group={group} current={false} actualRoot={path} at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={() => {}} />
    </StoreProvider>))
    expect(request).toHaveBeenCalledWith('git/status', kind === 'alias'
      ? { root: path, expectedFolder: { path, identity: alias.folderIdentity } }
      : { root: path })
    await act(async () => { resolve({ root: path, branch: 'main', headSha: null, files: [], ahead: 0, behind: 0 }) })
    await act(async () => { await new Promise<void>(done => requestAnimationFrame(() => done())) })
    expect(store.getSnapshot().workspaceGitFacts.get(path)).toEqual({ branch: 'main', sha: null })
    expect(document.body.textContent).toContain('Make a first commit to work in a worktree')
    const commit = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Commit')!
    const askCommit = vi.spyOn(store, 'askCommit').mockImplementation(() => {})
    act(() => commit.click())
    expect(askCommit).toHaveBeenCalledWith(path)
    request.mockResolvedValueOnce({ root: path, branch: 'main', headSha: 'beef123', files: [], ahead: 0, behind: 0 } as never)
    await act(async () => store.refreshWorkspaceGit(path))
    await act(async () => { await new Promise<void>(done => requestAnimationFrame(() => done())) })
    expect(document.body.textContent).not.toContain('Make a first commit to work in a worktree')
    const worktree = [...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent?.startsWith('New worktree'))
    expect(worktree?.getAttribute('aria-disabled')).not.toBe('true')
    expect(worktree).toBeDefined()
    request.mockRejectedValueOnce(new Error('Unavailable'))
    await act(async () => store.refreshWorkspaceGit(path))
    expect(store.getSnapshot().workspaceGitFacts.get(path)?.sha).toBe('beef123')
    request.mockResolvedValueOnce(null as never)
    await act(async () => store.refreshWorkspaceGit(path))
    await act(async () => { await new Promise<void>(done => requestAnimationFrame(() => done())) })
    // A folder outside Git keeps the row, disabled with its reason (#1635).
    const outside = [...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent?.startsWith('New worktree'))
    expect(outside?.getAttribute('aria-disabled')).toBe('true')
    expect(document.body.textContent).toContain('Worktrees need a git repository.')
    expect(document.body.textContent).not.toContain('Make a first commit to work in a worktree')
    expect(store.getSnapshot().workspaces).toEqual(kind === 'alias' ? [other, { ...alias, git: null }] : [other])
    expect(store.getSnapshot().workspace).toBeNull()
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})

it.each([true, false, null])('uses the folder binding for ordinary actions when Git fails and verification returns %s', async available => {
  const path = '/work/storefront'
  const folder = { path, identity: '1:42' }
  const entry = { path, realPath: path, folderIdentity: folder.identity, name: 'storefront', lastOpenedAt: 1, git: { branch: 'main', sha: 'abcd' } }
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { workspace: entry, workspaces: [entry], health: { state: 'ready' } })
  const request = vi.spyOn(store.transport, 'request').mockRejectedValueOnce(new Error('Git unavailable')).mockResolvedValueOnce(available)
  const group = { root: path, name: entry.name, sessions: [], folders: [path], updatedAt: 0 }
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  try {
    await act(async () => root.render(<StoreProvider store={store}>
      <WorkspaceMenu group={group} current actualRoot={path} at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={() => {}} />
    </StoreProvider>))
    const disabled = (label: string) => {
      const item = [...document.querySelectorAll('[role="menuitem"]')].find(row => row.textContent?.startsWith(label))
      expect(item).toBeDefined()
      return item!.getAttribute('aria-disabled') === 'true'
    }
    expect(disabled('New session here')).toBe(available !== true)
    expect(disabled('Open terminal here')).toBe(available !== true)
    expect(disabled('Project settings')).toBe(available !== true)
    expect(disabled('New worktree')).toBe(true)
    expect(document.body.textContent?.includes('Open the workspace to confirm')).toBe(available !== true)
    expect(request).toHaveBeenCalledWith('workspace/verifyFolder', { folder })
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})
