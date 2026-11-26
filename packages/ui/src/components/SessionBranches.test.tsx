import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SessionBranches } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { WorktreeDialog } from './GitWorktrees'
import { SessionBranchesDialog } from './SessionBranches'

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
const LISTED: SessionBranches = {
  root: MAIN,
  base: 'main',
  branches: [
    { name: 'harnessdesk/checkout-retry', tip: 'a'.repeat(40), merged: true, conversation: 'Retry the checkout call' },
    { name: 'harnessdesk/cart-badge', tip: 'b'.repeat(40), merged: true, conversation: null },
    { name: 'harnessdesk/search-spike', tip: 'c'.repeat(40), merged: false, conversation: 'Try a faster search' },
  ],
}

const buttons = (text: string): HTMLButtonElement[] =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].filter((entry) => entry.textContent?.trim() === text)
const button = (text: string): HTMLButtonElement | undefined => buttons(text)[0]

/** A host that lists `LISTED` and deletes what it is asked, refusing `refuse` with its reason. */
const mount = async (options: { refuse?: Readonly<Record<string, string>>; through?: 'worktrees' } = {}) => {
  let shown = LISTED
  const deletions: { branches: readonly { name: string; tip: string }[]; force?: boolean }[] = []
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'worktree/sessionBranches') return shown
    if (method === 'worktree/deleteSessionBranches') {
      const asked = params as unknown as { branches: readonly { name: string; tip: string }[]; force?: boolean }
      deletions.push(asked)
      const refused = asked.branches.filter(branch => options.refuse?.[branch.name]).map(branch => ({ branch: branch.name, reason: options.refuse![branch.name]! }))
      const deleted = asked.branches.filter(branch => !options.refuse?.[branch.name]).map(branch => branch.name)
      shown = { ...shown, branches: shown.branches.filter(branch => !deleted.includes(branch.name)) }
      return { deleted, refused }
    }
    if (method === 'git/worktrees') return []
    throw new Error(`unexpected ${method}`)
  })
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => ({ ...emptySnapshot(), status: 'open', workspaces: [{ path: MAIN }] }) as unknown as AppSnapshot,
    transport: { request },
    notice: vi.fn(),
  } as unknown as AppStore
  const onDone = vi.fn()
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        {options.through === 'worktrees'
          ? <WorktreeDialog root={MAIN} onAdd={() => {}} onDone={onDone} />
          : <SessionBranchesDialog root={MAIN} onDone={onDone} />}
      </StoreProvider>,
    )
  })
  return { request, deletions, onDone }
}

describe('Session branches (#2447)', () => {
  it('says which branches main already has, and Delete merged takes exactly those without forcing', async () => {
    const { deletions } = await mount()
    const text = document.body.textContent ?? ''
    // A row is its conversation's title, the branch name on hover; a branch with no title is its name.
    expect(text).toContain('Retry the checkout call')
    expect(text).toContain('Try a faster search')
    expect(text).toContain('harnessdesk/cart-badge')
    expect(text).not.toContain('harnessdesk/checkout-retry')
    expect(document.querySelector('[title="harnessdesk/checkout-retry"]')?.textContent).toBe('Retry the checkout call')
    expect(text).toContain('not merged')

    await act(async () => button('Delete 2 merged')!.click())
    expect(deletions).toEqual([{ root: MAIN, branches: [
      { name: 'harnessdesk/checkout-retry', tip: 'a'.repeat(40) },
      { name: 'harnessdesk/cart-badge', tip: 'b'.repeat(40) },
    ] }])
    // The list is read again: only the unmerged branch is left, and nothing offers a bulk delete.
    expect(document.body.textContent).not.toContain('Retry the checkout call')
    expect(document.body.textContent).toContain('Try a faster search')
    expect(buttons('Delete merged')).toHaveLength(0)
    expect(buttons('Delete 2 merged')).toHaveLength(0)
  })

  it('asks before deleting an unmerged branch, and only the confirmed answer forces it', async () => {
    const { deletions } = await mount()
    // The unmerged row's Delete… asks; Keep leaves everything as it was.
    await act(async () => button('Delete…')!.click())
    const dialog = document.querySelector('[role="alertdialog"]')
    expect(dialog?.textContent).toContain('harnessdesk/search-spike')
    expect(dialog?.textContent).toContain('does not have')
    await act(async () => button('Keep')!.click())
    expect(deletions).toEqual([])

    await act(async () => button('Delete…')!.click())
    await act(async () => button('Delete branch')!.click())
    expect(deletions).toEqual([{ root: MAIN, branches: [{ name: 'harnessdesk/search-spike', tip: 'c'.repeat(40) }], force: true }])
    expect(document.body.textContent).not.toContain('Try a faster search')
  })

  it('shows what the host refused, in its words, and keeps that row', async () => {
    await mount({ refuse: { 'harnessdesk/cart-badge': 'harnessdesk/cart-badge is checked out in /work/storefront-2, so it stays.' } })
    await act(async () => button('Delete 2 merged')!.click())
    expect(document.body.textContent).toContain('is checked out in /work/storefront-2, so it stays.')
    expect(document.body.textContent).toContain('harnessdesk/cart-badge')
    expect(document.body.textContent).not.toContain('Retry the checkout call')
  })

  it('opens from the Worktrees dialog, and Done comes back to it', async () => {
    await mount({ through: 'worktrees' })
    await act(async () => button('Session branches…')!.click())
    expect(document.body.textContent).toContain('Try a faster search')
    await act(async () => button('Done')!.click())
    expect(button('Session branches…')).toBeDefined()
  })
})
