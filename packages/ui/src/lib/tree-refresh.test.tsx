import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TREE_DIFF_EVERY, TREE_POLL_MS, keepIfSame, useTreeRefresh, useWorkingTree, type TreeRefresh } from './tree-refresh'
import { StoreProvider } from '../state/context'
import type { AppStore } from '../state/store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
let seen = -1
let state: TreeRefresh | null = null
const Probe = ({ active }: { active: boolean }) => { state = useTreeRefresh(active); seen = state.tick; return null }
const show = (visible: boolean, focused: boolean): void => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visible ? 'visible' : 'hidden')
  vi.spyOn(document, 'hasFocus').mockReturnValue(focused)
}

beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement('div')
  root = createRoot(container)
  seen = -1
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('keepIfSame', () => {
  it('returns the earlier object for an equal read and the new one for a different read', () => {
    const before = { files: [{ path: 'a.ts' }] }
    expect(keepIfSame(before, { files: [{ path: 'a.ts' }] })).toBe(before)
    const next = { files: [] }
    expect(keepIfSame(before, next)).toBe(next)
  })
})

it('refetches the diff immediately when the same root returns after null (#2488)', async () => {
  const request = vi.fn(async (method: string) => method === 'git/status' ? { root: '/repo', files: [] } : { diff: 'kept patch' })
  const store = { transport: { request } } as unknown as AppStore
  const Tree = ({ folder }: { folder: string | null }) => <>{useWorkingTree(folder, false, true, 0, false).treeDiff}</>
  const render = async (folder: string | null) => {
    await act(async () => root.render(<StoreProvider store={store}><Tree folder={folder} /></StoreProvider>))
  }
  await render('/repo')
  expect(container.textContent).toBe('kept patch')
  await render(null)
  expect(container.textContent).toBe('')
  await render('/repo')
  expect(request.mock.calls.filter(([method]) => method === 'git/diff')).toHaveLength(2)
  expect(container.textContent).toBe('kept patch')
})

describe('useTreeRefresh', () => {
  it('moves when the window comes back, once per return', () => {
    show(true, true)
    act(() => root.render(<Probe active />))
    expect(seen).toBe(0)
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(seen).toBe(1)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(seen).toBe(2)
  })

  it('does not move for a page that is hidden', () => {
    show(false, false)
    act(() => root.render(<Probe active />))
    act(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
    act(() => { vi.advanceTimersByTime(TREE_POLL_MS * 3) })
    expect(seen).toBe(0)
  })

  it('polls slowly while in front, and not while another window has the focus', () => {
    show(true, true)
    act(() => root.render(<Probe active />))
    act(() => { vi.advanceTimersByTime(TREE_POLL_MS - 1) })
    expect(seen).toBe(0)
    act(() => { vi.advanceTimersByTime(1) })
    expect(seen).toBe(1)
    show(true, false)
    act(() => { vi.advanceTimersByTime(TREE_POLL_MS * 3) })
    expect(seen).toBe(1)
  })

  it('sweeps on every few polls, and not when the window comes back', () => {
    show(true, true)
    act(() => root.render(<Probe active />))
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(state).toMatchObject({ back: 1, sweep: 0 })
    act(() => { vi.advanceTimersByTime(TREE_POLL_MS * (TREE_DIFF_EVERY - 1)) })
    expect(state?.sweep).toBe(0)
    act(() => { vi.advanceTimersByTime(TREE_POLL_MS) })
    expect(state?.sweep).toBe(1)
    act(() => { vi.advanceTimersByTime(TREE_POLL_MS * TREE_DIFF_EVERY) })
    expect(state?.sweep).toBe(2)
  })

  it('does nothing while inactive and stops listening afterwards', () => {
    show(true, true)
    act(() => root.render(<Probe active={false} />))
    act(() => { window.dispatchEvent(new Event('focus')); vi.advanceTimersByTime(TREE_POLL_MS * 2) })
    expect(seen).toBe(0)
    act(() => root.render(<Probe active />))
    act(() => root.render(<Probe active={false} />))
    act(() => { window.dispatchEvent(new Event('focus')); vi.advanceTimersByTime(TREE_POLL_MS * 2) })
    expect(seen).toBe(0)
  })
})
