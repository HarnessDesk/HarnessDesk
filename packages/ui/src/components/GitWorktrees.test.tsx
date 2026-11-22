import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { GitWorktree } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { WorktreeDialog } from './GitWorktrees'

/**
 * The Worktrees dialog reads the repository through the folder it was opened
 * from. Removing that very folder must not leave it asking git about a
 * directory that is gone: it reads on through the main checkout instead.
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

const MAIN = '/work/storefront'
const SESSION = '/state/worktrees/storefront-1a/session-1'

const tree = (path: string, extra: Partial<GitWorktree>): GitWorktree => ({
  path,
  branch: null,
  head: 'a'.repeat(40),
  isMain: false,
  isCurrent: false,
  bare: false,
  detached: false,
  locked: null,
  prunable: null,
  managed: false,
  dirty: 0,
  ...extra,
})

const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent?.trim() === text)

it('reads on through the main checkout after removing the folder it was opened from', async () => {
  let removed = false
  const calls: { method: string; root: unknown }[] = []
  const request = vi.fn(async (method: string, params: { root?: unknown }) => {
    calls.push({ method, root: params.root })
    if (method === 'git/worktrees') {
      // git run from a deleted folder is a raw failure, the bug this guards.
      if (params.root === SESSION && removed) throw new Error(`Command failed: git -C ${SESSION} worktree list`)
      return [
        tree(MAIN, { branch: 'main', isMain: true, isCurrent: params.root === MAIN }),
        ...(removed ? [] : [tree(SESSION, { branch: 'harnessdesk/session-1', managed: true, isCurrent: params.root === SESSION })]),
      ]
    }
    if (method === 'git/worktreeInventory') return { changes: [], ignored: [], changeCount: 0, ignoredCount: 0, stateId: 's1' }
    if (method === 'git/worktreeRemove') {
      removed = true
      return { branch: 'harnessdesk/session-1' }
    }
    throw new Error(`unexpected ${method}`)
  })
  const notice = vi.fn()
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => ({ ...emptySnapshot(), status: 'open' }) as unknown as AppSnapshot,
    transport: { request },
    notice,
  } as unknown as AppStore
  const onDone = vi.fn()

  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <WorktreeDialog root={SESSION} onAdd={() => {}} onDone={onDone} />
      </StoreProvider>,
    )
  })
  expect(document.body.textContent).toContain('Here')

  await act(async () => button('Remove…')!.click())
  await act(async () => button('Remove')!.click())

  const text = document.body.textContent ?? ''
  expect(text).not.toContain('Command failed')
  expect(text).not.toContain('harnessdesk/session-1')
  // The main checkout is listed, and is not called Here: the workspace was the folder removed.
  expect(text).toContain('Main checkout')
  expect(text).not.toContain('Here')
  expect(calls.at(-1)).toEqual({ method: 'git/worktrees', root: MAIN })
  expect(notice).toHaveBeenCalledWith('info', 'Removed session-1. The branch harnessdesk/session-1 is still here.')

  await act(async () => button('Done')!.click())
  expect(onDone).toHaveBeenCalledWith(true)
})
