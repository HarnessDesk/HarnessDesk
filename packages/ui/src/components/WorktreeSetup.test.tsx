import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { WorktreeSetup } from './WorktreeSetup'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it.each([null, '/project/feature'])('offers setup without running it until clicked (cwd=%s)', async cwd => {
  const snapshot = emptySnapshot(), openTerminal = vi.fn(async () => {}), runWorktreeSetup = vi.fn(async () => true)
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, transport: { request: vi.fn(async () => ({ run: null, setup: 'pnpm install' })) }, openTerminal, runWorktreeSetup } as unknown as AppStore
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><WorktreeSetup root="/project" cwd={cwd} /></StoreProvider>))
    expect(openTerminal).not.toHaveBeenCalled(); expect(runWorktreeSetup).not.toHaveBeenCalled()
    const button = [...host.querySelectorAll('button')].find(one => one.textContent === 'Run setup')
    expect(button).toBeTruthy()
    await act(async () => button!.click())
    if (cwd) expect(openTerminal).toHaveBeenCalledWith({ cwd, command: 'pnpm install' })
    else expect(runWorktreeSetup).toHaveBeenCalledWith('pnpm install')
  } finally { act(() => root.unmount()); host.remove() }
})
it('offers the project settings editor when no setup command has been saved', async () => {
  const snapshot = emptySnapshot(), openDestination = vi.fn()
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, transport: { request: vi.fn(async () => ({ run: null, setup: null })) }, openDestination } as unknown as AppStore
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><WorktreeSetup root="/project" cwd={null} /></StoreProvider>))
    const button = [...host.querySelectorAll('button')].find(one => one.textContent === 'Save setup command')
    expect(button).toBeTruthy()
    act(() => button!.click())
    expect(openDestination).toHaveBeenCalledWith({ kind: 'settings', route: { kind: 'project', root: '/project' } })
  } finally { act(() => root.unmount()); host.remove() }
})
it('says what setup is for and saves the command the project implies in one click, ready to run in this worktree', async () => {
  const snapshot = emptySnapshot(), openTerminal = vi.fn(async () => {})
  const request = vi.fn(async (method: string, params: { setup?: string }) => method === 'workspace/commands/read'
    ? { run: 'npm run dev', setup: null, suggestedSetup: 'npm ci' } : { run: 'npm run dev', setup: params.setup ?? null })
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, transport: { request }, openTerminal } as unknown as AppStore
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><WorktreeSetup root="/project" cwd="/project/feature" /></StoreProvider>))
    expect(host.querySelector('[data-slot="tool-section-fold"]')?.getAttribute('aria-expanded')).toBe('false')
    expect(host.textContent).toContain('None saved')
    expect(host.textContent).toContain('A setup command prepares a new worktree before work starts')
    expect(host.textContent).toContain('Settings › Workspaces')
    const use = [...host.querySelectorAll('button')].find(one => one.textContent === 'Use npm ci')
    expect(use).toBeTruthy()
    await act(async () => use!.click())
    // Setup alone: a run command saved elsewhere since the read is the host's to keep.
    expect(request).toHaveBeenCalledWith('workspace/commands/set', { root: '/project', setup: 'npm ci' })
    expect(openTerminal).not.toHaveBeenCalled()
    // An existing worktree that lacks its packages can now run setup once, on demand.
    const run = [...host.querySelectorAll('button')].find(one => one.textContent === 'Run setup')
    await act(async () => run!.click())
    expect(openTerminal).toHaveBeenCalledWith({ cwd: '/project/feature', command: 'npm ci' })
    expect(host.textContent).not.toContain('A setup command prepares')
    expect(host.querySelector('[data-slot="tool-section-fold"]')).toBeNull()
  } finally { act(() => root.unmount()); host.remove() }
})
it('never shows the absolute path of a refusal about the desk’s own checkout', async () => {
  const snapshot = emptySnapshot()
  const request = vi.fn(async () => { throw new Error('/home/dev/worktrees/proj-a/write-a-haiku is outside every open workspace. Open its folder first to read from it.') })
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, transport: { request } } as unknown as AppStore
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><WorktreeSetup root="/home/dev/worktrees/proj-a/write-a-haiku" cwd="/home/dev/worktrees/proj-a/write-a-haiku" /></StoreProvider>))
    expect(host.textContent).not.toContain('/home/dev')
    expect(host.textContent).toContain('once this worktree’s project is open')
  } finally { act(() => root.unmount()); host.remove() }
})
