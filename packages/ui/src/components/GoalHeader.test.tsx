import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GoalView } from '@harnessdesk/protocol'
import { historicalSeat } from '../preview/provenance-fixture'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { GoalHeader } from './GoalHeader'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement; let root: Root
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })

const view = (patch: Partial<GoalView['goal']> = {}): GoalView => ({
  goal: { id: 'g1', root: '/repo', cwd: '/repo', sentence: 'Ship it', state: 'open', revision: 2, checkout: 'shared', dependsOn: ['g0'], origin: { kind: 'person' }, createdAt: 1, updatedAt: 2, receipt: null, ...patch },
  activity: 'working', waitingOn: [{ id: 'g0', sentence: 'Prepare it' }], members: [],
  board: { id: 'g1', name: 'Ship it', root: '/repo', updatedAt: 2, members: [], messaging: true, intents: [], channel: [] }, receipt: null, problem: null,
})

it('opens dependencies without repeating a wrapped Goal’s state', () => {
  const snapshot = emptySnapshot() as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, openGoal: vi.fn(), updateGoal: vi.fn() } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><GoalHeader view={view({ state: 'wrapped' })} /></StoreProvider>))
  expect(document.body.textContent).toContain('Prepare it')
  const dep = [...document.querySelectorAll('button')].find(one => one.textContent?.includes('Prepare it'))!
  act(() => dep.click())
  expect(store.openGoal).toHaveBeenCalledWith('g0')
  expect(document.body.textContent).toContain('This Team is waiting for it.')
  expect(document.body.textContent).not.toContain('receipt is kept here')
})

it('keeps the wrapping notice and any problem on a wrapped Goal', () => {
  const snapshot = emptySnapshot() as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, openGoal: vi.fn() } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><GoalHeader view={view({ state: 'wrapping' })} /></StoreProvider>))
  expect(document.body.textContent).toContain('The desk is finishing this receipt.')
  act(() => root.render(<StoreProvider store={store}><GoalHeader view={{ ...view({ state: 'wrapped' }), problem: 'The receipt could not be read.' }} /></StoreProvider>))
  expect(document.body.textContent).toContain('The receipt could not be read.')
  expect(document.body.textContent).not.toContain('receipt is kept here')
})

const retryButton = (): HTMLButtonElement | undefined =>
  [...container.querySelectorAll('button')].find(button => button.textContent === 'Retry release')

it('retries only the named closed Seat and keeps the action available after another refusal', async () => {
  let refuse!: (error: Error) => void
  const releaseGoal = vi.fn().mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject })).mockResolvedValue(undefined)
  const store = { releaseGoal } as unknown as AppStore
  const target = { ...view(), problem: 'Card storage unavailable.', retryRelease: { seat: 'closed-7', label: 'Reviewer' } }
  const show = (goal: GoalView) => act(() => root.render(<StoreProvider store={store}>
    <GoalHeader view={goal} coveredProblem={target.problem} />
  </StoreProvider>))
  show(target)
  expect(container.textContent).toContain('Reviewer')
  const retry = retryButton()!
  retry.focus()
  expect(document.activeElement).toBe(retry)
  act(() => { retry.click(); retry.click() })
  expect(releaseGoal.mock.calls).toEqual([['g1', 'closed-7']])
  expect(retry.getAttribute('aria-disabled')).toBe('true')
  // A fresh read during the write has no failed operation to retry yet.
  show(view())
  expect(container.contains(retry)).toBe(true)
  expect(document.activeElement).toBe(retry)
  show(target)
  await act(async () => refuse(new Error('The second card write failed.')))
  expect(container.textContent).toContain('The second card write failed.')
  expect(retryButton()).toBe(retry)
  expect(document.activeElement).toBe(retry)
  await act(async () => retry.click())
  expect(releaseGoal.mock.calls).toEqual([['g1', 'closed-7'], ['g1', 'closed-7']])
  show(view())
  expect(retryButton()).toBeUndefined()
  expect(container.textContent).not.toContain('The second card write failed.')
})

it('keeps keyboard focus when a refused retry settles before the refreshed Team is painted', async () => {
  let refuse!: (error: Error) => void
  const target = { ...view(), retryRelease: { seat: 'closed-7', label: 'Reviewer' } }
  const snapshot = { ...emptySnapshot(), goals: new Map<string, GoalView>([[target.goal.id, target]]) }
  const store = { getSnapshot: () => snapshot, releaseGoal: () => new Promise<void>((_, reject) => { refuse = reject }) } as unknown as AppStore
  const show = (value: GoalView) => act(() => root.render(<StoreProvider store={store}><GoalHeader view={value} /></StoreProvider>))
  show(target)
  const retry = retryButton()!
  retry.focus()
  act(() => retry.click())
  show(view())
  // releaseGoal's refresh has acknowledged the failed Seat in the snapshot.
  // Its subscribers still show the in-flight read until the next frame.
  await act(async () => refuse(new Error('Card storage unavailable.')))
  show(target)
  expect(retryButton()).toBe(retry)
  expect(document.activeElement).toBe(retry)
  snapshot.goals.set(target.goal.id, view())
  show(view())
  expect(retryButton()).toBeUndefined()
})

it.each(['g1', 'g2'])('keeps a late retry refusal off a different Seat in Team %s', async nextTeam => {
  let refuse!: (error: Error) => void
  const releaseGoal = vi.fn().mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject })).mockResolvedValue(undefined)
  const store = { releaseGoal } as unknown as AppStore
  const show = (goal: string, seat: string) => act(() => root.render(<StoreProvider store={store}>
    <GoalHeader view={{ ...view({ id: goal }), retryRelease: { seat, label: 'Reviewer' } }} />
  </StoreProvider>))
  show('g1', 'first')
  act(() => retryButton()!.click())
  const first = container.querySelector('[aria-disabled="true"]')
  show(nextTeam, 'second')
  expect(retryButton()).not.toBe(first)
  await act(async () => refuse(new Error('First Team refusal.')))
  expect(container.textContent).not.toContain('First Team refusal.')
  await act(async () => retryButton()!.click())
  expect(releaseGoal.mock.calls).toEqual([['g1', 'first'], [nextTeam, 'second']])
})

it('does not turn a past Seat, unrelated problem, or read-only Goal into a release action', () => {
  const store = {} as AppStore
  const plain = { ...view(), problem: 'A different write failed.', pastMembers: [{ ...historicalSeat(), closed: { why: 'released', at: 20 } }] }
  const renderView = (goal: GoalView) => act(() => root.render(<StoreProvider store={store}><GoalHeader view={goal} /></StoreProvider>))
  renderView(plain)
  expect(container.textContent).toContain(plain.problem)
  expect(retryButton()).toBeUndefined()
  for (const state of ['wrapping', 'wrapped'] as const) {
    renderView({ ...view({ state }), retryRelease: { seat: 'old-seat', label: 'Reviewer' } })
    expect(retryButton()).toBeUndefined()
  }
})

/**
 * A trigger Goal's own origin, budget and "Needs you" waits used to live
 * here too, in `GoalIntake` (deleted with the owner's own design for the
 * four body elements) — this body never asks Intake anything now, for any
 * Goal, trigger-opened or not. `TeamRoomPane.test.tsx` covers the header's
 * own origin chip and hover card, which is where that responsibility moved.
 */
it('never asks Intake for anything, trigger-opened or not', () => {
  const snapshot = emptySnapshot() as AppSnapshot
  const triggerGoal = vi.fn(async () => null)
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, openGoal: vi.fn(), updateGoal: vi.fn(), triggerGoal } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><GoalHeader view={view({ origin: { kind: 'trigger', trigger: 'review-pr', event: 'e1' } })} /></StoreProvider>))
  expect(triggerGoal).not.toHaveBeenCalled()
  expect(document.body.querySelector('section[aria-label="Trigger origin"]')).toBeNull()
})
