import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { runtimeId, type RuntimeResources as Cost } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { RuntimeResources } from './RuntimeResources'
import { DestinationPageScope } from '../panels/destination-page'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('suspends periodic reads while its retained destination is hidden and resumes on return', async () => {
  vi.useFakeTimers()
  const read = vi.fn(async () => [])
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, runtimeResources: read } as unknown as AppStore
  const box = document.createElement('div'), root = createRoot(box)
  const render = async (active: boolean) => act(async () => root.render(<StoreProvider store={store}>
    <DestinationPageScope owner="destination:settings" active={active}><RuntimeResources /></DestinationPageScope>
  </StoreProvider>))
  try {
    await render(true)
    expect(read).toHaveBeenCalledTimes(1)
    await render(false)
    await act(async () => vi.advanceTimersByTimeAsync(15_000))
    expect(read).toHaveBeenCalledTimes(1)
    await render(true)
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => vi.advanceTimersByTimeAsync(5_000))
    expect(read).toHaveBeenCalledTimes(3)
  } finally { act(() => root.unmount()); vi.useRealTimers() }
})

it('shows process cost, keeps a refused recycle disabled, and refreshes after recycling', async () => {
  const id = runtimeId('fixture')
  const cost: { -readonly [K in keyof Cost]: Cost[K] } = { runtime: id, observedAt: Date.now(), processes: 3, residentBytes: 128 * 1024 * 1024, canRecycle: false, reason: 'Close its conversations first.' }
  const read = vi.fn(async () => [cost])
  const recycle = vi.fn(async () => { cost.processes = 0; return { recycled: true } })
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, runtimeResources: read, recycleRuntime: recycle } as unknown as AppStore
  const box = document.createElement('div')
  document.body.append(box)
  const root = createRoot(box)
  try {
    await act(async () => root.render(<StoreProvider store={store}><RuntimeResources runtime={id} /></StoreProvider>))
    expect(box.textContent).toContain('Process resources')
    expect(box.querySelector('thead')?.textContent).not.toContain('Idle runtime')
    expect(box.textContent).toContain('3 processes')
    expect(box.textContent).toContain('128 MiB')
    const button = box.querySelector('button')!
    expect(button.disabled).toBe(true)
    expect(box.textContent).toContain('Close its conversations first.')
    cost.canRecycle = true
    // Trigger a fresh mount to consume the next authoritative observation.
    await act(async () => root.render(<StoreProvider store={store}><RuntimeResources key="next" runtime={id} /></StoreProvider>))
    expect(box.querySelector('button')!.disabled).toBe(false)
    await act(async () => box.querySelector('button')!.click())
    expect(recycle).toHaveBeenCalledWith(id)
    expect(box.textContent).toContain('Not running')
    expect(box.querySelector('button')).toBeNull()
  } finally { vi.useRealTimers(); act(() => root.unmount()); box.remove() }
})

it('lists only process holders and associates each recycle refusal with its runtime', async () => {
  const cost = (id: string, processes: number | null, reason: string): Cost => ({ runtime: runtimeId(id), observedAt: Date.now(), processes, residentBytes: processes === null ? null : 0, canRecycle: false, reason })
  const refusal = 'Close its conversations and let its work finish before recycling.'
  const costs = [cost('first', 2, refusal), cost('second', 3, refusal), cost('stopped', 0, 'This runtime is not running.'), cost('unmeasured', null, 'Process measurement is unavailable.')]
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, runtimeResources: async () => costs } as unknown as AppStore
  const box = document.createElement('div')
  document.body.append(box)
  const root = createRoot(box)
  try {
    await act(async () => root.render(<StoreProvider store={store}><RuntimeResources /></StoreProvider>))
    expect(box.querySelectorAll('tbody tr')).toHaveLength(3)
    expect(box.querySelector('[data-slot="table-container"]')?.getAttribute('data-variant')).toBe('settings')
    const blockers = [...box.querySelectorAll('tbody th[scope="row"]')].filter(cell => cell.textContent?.includes(refusal))
    expect(blockers).toHaveLength(2)
    expect(box.textContent).not.toContain('This runtime is not running.')
    expect(box.textContent).toContain('Process measurement is unavailable.')
    await act(async () => root.render(<StoreProvider store={store}><RuntimeResources runtime={runtimeId('stopped')} /></StoreProvider>))
    expect(box.textContent).toContain('Not running')
    expect(box.querySelector('table')).toBeNull()
    expect(box.textContent).not.toContain('Includes child processes.')
    expect(box.textContent).not.toContain('Updates every five seconds.')
  } finally { act(() => root.unmount()); box.remove() }
})

it('a recycle completion from the previous page cannot invalidate the new page observation', async () => {
  const oldId = runtimeId('old-fixture'), newId = runtimeId('new-fixture')
  const cost = (runtime: typeof oldId, processes: number): Cost => ({ runtime, observedAt: Date.now(), processes, residentBytes: 0, canRecycle: true, reason: null })
  let finishRecycle!: (value: { recycled: boolean }) => void
  let finishRead!: (value: readonly Cost[]) => void
  const recycle = new Promise<{ recycled: boolean }>(resolve => { finishRecycle = resolve })
  const nextRead = new Promise<readonly Cost[]>(resolve => { finishRead = resolve })
  const read = vi.fn().mockResolvedValueOnce([cost(oldId, 1)]).mockReturnValueOnce(nextRead).mockResolvedValue([cost(oldId, 0)])
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, runtimeResources: read, recycleRuntime: () => recycle } as unknown as AppStore
  const box = document.createElement('div')
  document.body.append(box)
  const root = createRoot(box)
  try {
    await act(async () => root.render(<StoreProvider store={store}><RuntimeResources runtime={oldId} /></StoreProvider>))
    act(() => box.querySelector('button')!.click())
    await act(async () => root.render(<StoreProvider store={store}><RuntimeResources runtime={newId} /></StoreProvider>))
    await act(async () => finishRecycle({ recycled: true }))
    await act(async () => finishRead([cost(newId, 9)]))
    expect(box.textContent).toContain('9 processes')
    expect(read).toHaveBeenCalledTimes(2)
  } finally { act(() => root.unmount()); box.remove() }
})

it('a refused recycle always carries an actionable reason even when the measurement omitted it', async () => {
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, runtimeResources: async () => [{
    runtime: runtimeId('fixture'), observedAt: 1, processes: 2, residentBytes: 0, canRecycle: false, reason: null,
  }] } as unknown as AppStore
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  try {
    await act(async () => root.render(<StoreProvider store={store}><RuntimeResources /></StoreProvider>))
    expect(box.querySelector('button')!.disabled).toBe(true)
    expect(box.querySelector('button')!.title).toBe('Let its work finish and close its conversations before recycling.')
  } finally { act(() => root.unmount()); box.remove() }
})
