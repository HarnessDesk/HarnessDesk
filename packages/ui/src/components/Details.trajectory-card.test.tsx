import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { itemId, turnId, type Session } from '@harnessdesk/protocol'
import { previewStore, PREVIEW_SESSION_KEY } from '../preview/harness'
import { StoreProvider } from '../state/context'
import { TrajectoryCard } from './Details'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const roots: ReturnType<typeof createRoot>[] = []
afterEach(() => { for (const root of roots.splice(0)) act(() => root.unmount()); document.body.replaceChildren() })
const render = async (patch: Partial<Session>, hideEmpty = true) => {
  const seed = previewStore().getSnapshot()
  const session = { ...seed.sessions.get(PREVIEW_SESSION_KEY)!, turns: [], itemsLoaded: true, ...patch }
  const store = previewStore({ ...seed, sessions: new Map([[PREVIEW_SESSION_KEY, session]]) })
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  await act(async () => root.render(<StoreProvider store={store}><TrajectoryCard hideEmpty={hideEmpty} /></StoreProvider>))
  return container
}
it('omits only a successfully loaded empty optional trajectory', async () => {
  expect((await render({})).querySelector('[aria-label="Trajectory"]')).toBeNull()
  expect((await render({ itemsLoaded: false })).querySelector('[aria-label="Trajectory"]')).not.toBeNull()
  expect((await render({}, false)).querySelector('[aria-label="Trajectory"]')).not.toBeNull()
})
it('retains untimed recorded steps and failed turns instead of mistaking them for no data', async () => {
  const untimed = await render({ turns: [{ id: turnId('untimed'), status: 'completed', items: [{ id: itemId('response'), type: 'assistantMessage', text: 'Recorded result' }] }] })
  expect(untimed.querySelector('[aria-label="Trajectory"]')).not.toBeNull()
  const failed = await render({ turns: [{ id: turnId('failed'), status: 'failed', items: [] }] })
  expect(failed.querySelector('[aria-label="Trajectory"]')).not.toBeNull()
})

it('reads the cost beside the time in its head, and tokens or the missing figures on hover', async () => {
  const turns = [{ id: turnId('timed'), status: 'completed' as const, durationMs: 13_800, items: [{ id: itemId('response'), type: 'assistantMessage' as const, text: 'Done' }] }]
  const total = { totalTokens: 42_300, inputTokens: 40_000, cachedInputTokens: 0, outputTokens: 2_300, reasoningOutputTokens: 0 }
  const priced = await render({ turns, usage: { total, last: total, cost: { amount: 0.42, currency: 'USD' } } } as never)
  const head = priced.querySelector('[aria-label="Trajectory"]')
  expect(head?.textContent).toContain('13.8s · $0.42')
  expect(priced.querySelector('[title*="42.3K tokens · $0.42"]')).not.toBeNull()
  const unpriced = await render({ turns, usage: { total, last: total } } as never)
  expect(unpriced.querySelector('[aria-label="Trajectory"]')?.textContent).not.toContain('$')
  expect(unpriced.querySelector('[title*="42.3K tokens · cost not reported"]')).not.toBeNull()
})

it('draws its steps only while it is open, and keeps the filter for the next time', async () => {
  const card = await render({ turns: [{ id: turnId('steps'), status: 'completed', items: [{ id: itemId('response'), type: 'assistantMessage', text: 'Recorded result' }] }] })
  const body = () => card.querySelector('[data-slot="tool-section-body"]')!
  const fold = () => act(() => card.querySelector<HTMLButtonElement>('[data-slot="tool-section-fold"]')!.click())
  expect(body().childElementCount).toBe(0)
  fold()
  expect(body().textContent).toContain('Recorded result')
  const timed = () => [...card.querySelectorAll<HTMLElement>('[role="tab"]')].find(tab => tab.textContent === 'Timed')!
  act(() => timed().click())
  fold()
  expect(body().childElementCount).toBe(0)
  fold()
  expect(timed().getAttribute('aria-selected')).toBe('true')
})
