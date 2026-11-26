import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { ArchiveWorktreeMode } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { ArchiveWorktreeSection } from './SettingsArchiveWorktree'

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

const mount = (load: () => Promise<ArchiveWorktreeMode>, save: (value: ArchiveWorktreeMode) => Promise<boolean>) => {
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => ({ ...emptySnapshot(), status: 'open' }) as AppSnapshot,
    loadArchiveWorktree: load,
    setArchiveWorktree: save,
  } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ArchiveWorktreeSection /></StoreProvider>))
}

const radios = (): HTMLButtonElement[] =>
  [...document.body.querySelectorAll<HTMLButtonElement>('[aria-label="What archiving does with a conversation\'s worktree"] [role="radio"]')]
const chosen = (): string[] => radios().filter((one) => one.getAttribute('aria-checked') === 'true').map((one) => one.textContent ?? '')

it('offers the three archive choices, with removing the worktree and keeping its branch chosen by default (#2447)', async () => {
  mount(vi.fn(async () => 'remove' as const), vi.fn(async () => true))
  await act(async () => {})
  expect(radios()).toHaveLength(3)
  expect(chosen()[0]).toContain('Remove the worktree, keep its branch')
})

it('saves a choice, and puts the old one back when the write does not land (#2447)', async () => {
  const save = vi.fn(async (value: ArchiveWorktreeMode) => value === 'removeAndDeleteMerged')
  mount(vi.fn(async () => 'remove' as const), save)
  await act(async () => {})
  await act(async () => { radios()[2]!.click() })
  expect(save).toHaveBeenLastCalledWith('removeAndDeleteMerged')
  expect(chosen()[0]).toContain('its branch once merged')
  await act(async () => { radios()[0]!.click() })
  expect(save).toHaveBeenLastCalledWith('keep')
  expect(chosen()[0]).toContain('its branch once merged')
})
