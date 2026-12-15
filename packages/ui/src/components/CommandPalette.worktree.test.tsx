import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { sessionKey, type Worktree } from '@harnessdesk/protocol'

import { offerMergeBack } from '../lib/merge-back-offer'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { CommandPalette } from './CommandPalette'

/**
 * The worktree steps a conversation offers on its own buttons are reachable
 * from ⌘K by name: removing its worktree, and the merge-back
 * notice's step while it shows one (M20).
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

const MAIN: Worktree = { path: '/code/repo', branch: 'main', head: 'a', isMain: true, managed: false }
const TREE: Worktree = { path: '/state/worktrees/repo-1a/parser', branch: 'harnessdesk/parser', head: 'b', isMain: false, managed: true }
const KEY = sessionKey('agent', 's1')

const mount = async (cwd: string) => {
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [],
    history: [],
    worktrees: [MAIN, TREE],
    activeSessionKey: KEY,
    sessions: new Map([[KEY, { id: 's1', runtime: 'agent', cwd, status: { type: 'idle' }, turns: [] }]]),
  } as unknown as AppSnapshot
  const askRemoveWorktree = vi.fn()
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadAgents: async () => {},
    transport: { request: vi.fn(async () => ({ data: [], nextCursor: null })) },
    askRemoveWorktree,
  } as unknown as AppStore
  const close = vi.fn()
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <CommandPalette host={{ close, chooseFolder: () => {}, openSettings: () => {}, openUsage: () => {}, openAgents: () => {}, openFrontDoor: () => {} }} />
      </StoreProvider>,
    )
  })
  return { askRemoveWorktree, close }
}

const row = (label: string): HTMLElement | undefined =>
  [...document.body.querySelectorAll<HTMLElement>('[aria-label="Command palette"] [role="option"]')].find((option) => option.textContent?.includes(label))

it('offers to remove the worktree of the conversation in front, through the same confirm', async () => {
  const { askRemoveWorktree, close } = await mount(TREE.path)
  const remove = row('Remove this worktree…')
  expect(remove).toBeDefined()
  act(() => remove!.click())
  expect(close).toHaveBeenCalled()
  expect(askRemoveWorktree).toHaveBeenCalledWith(TREE.path)
})

it('offers no removal over a conversation in the main checkout', async () => {
  await mount(MAIN.path)
  expect(row('Remove this worktree…')).toBeUndefined()
})

it('offers the merge-back step the conversation is showing, and runs it', async () => {
  const run = vi.fn()
  offerMergeBack(KEY, { label: 'Ask the agent to commit, then merge into main', run })
  try {
    await mount(TREE.path)
    const merge = row('Ask the agent to commit, then merge into main')
    expect(merge).toBeDefined()
    act(() => merge!.click())
    expect(run).toHaveBeenCalled()
  } finally {
    offerMergeBack(KEY, null)
  }
  await mount(TREE.path)
  expect(row('Ask the agent to commit, then merge into main')).toBeUndefined()
})
