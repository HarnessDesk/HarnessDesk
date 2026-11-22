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
    if (cwd) expect(openTerminal).toHaveBeenCalledWith({ cwd, command: ['/bin/sh', '-c', 'pnpm install'] })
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
