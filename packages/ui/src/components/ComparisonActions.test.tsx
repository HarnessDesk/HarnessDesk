import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import type { AppStore } from '../state/store'
import { shapeFixture } from '../preview/run-shapes-fixture'
import { runTimeline } from '../lib/run-timeline'
import { comparisonVerdictOf } from '../lib/comparison-verdict'
import { ComparisonActions } from './ComparisonActions'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

it.each(['person', 'card'] as const)('credits the %s who made the recorded pick', async kind => {
  const input = shapeFixture('comparison')
  const verdict = comparisonVerdictOf(runTimeline(input), input.execution, input.cards)
  if (verdict?.kind !== 'picked') throw new Error('no pick')
  const store = { transport: { request: vi.fn(async () => ({ branch: 'main' })) } } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><ComparisonActions room="room" root="/code/project" execution={input.execution} cards={input.cards}
    verdict={{ ...verdict, judge: { ...verdict.judge, kind } }} choice={verdict.attempt} onKeep={() => {}} onMerged={() => {}} /></StoreProvider>))
  expect(document.body.textContent).toContain(kind === 'person' ? 'You picked A' : 'The judge picked A')
  if (kind === 'person') expect(document.body.textContent).not.toContain('The judge picked')
})

it('offers every other attempt of a race of four, to compare with and to keep', async () => {
  const input = shapeFixture('comparison')
  const verdict = comparisonVerdictOf(runTimeline(input), input.execution, input.cards)
  if (verdict?.kind !== 'picked' || !verdict.judge.pick) throw new Error('no pick')
  const [a, b] = verdict.judge.pick.attempts
  const attempts = [{ ...a!, revision: 'a'.repeat(40) }, { ...b!, revision: 'b'.repeat(40) },
    { ...b!, card: 901, label: 'Attempt C', revision: 'c'.repeat(40) }, { ...b!, card: 902, label: 'Attempt D', revision: null }]
  // A person's step that waits for the merge, so another attempt can still be kept.
  const role = { id: 'land', kind: 'person', outcomes: ['merged', 'dropped'] }
  const card = { ...input.cards[0]!, id: 950, role: 'land', state: 'open' as const }
  const execution = { ...input.execution, state: 'running' as const,
    document: { ...input.execution.document, flow: { ...input.execution.document.flow, roles: [...input.execution.document.flow.roles, role] } },
    rounds: [...input.execution.rounds, { ...input.execution.rounds.at(-1)!, n: 99, role: 'land', cards: [950], seats: [] }] } as unknown as typeof input.execution
  const request = vi.fn(async (method: string) => method === 'git/diffRange' ? { files: [], diff: '' } : { branch: 'main' })
  const store = { transport: { request }, getSnapshot: () => ({}), subscribe: () => () => {} } as unknown as AppStore
  const keep = vi.fn()
  await act(async () => root.render(<StoreProvider store={store}><ComparisonActions room="room" root="/code/project" execution={execution} cards={[...input.cards, card]}
    verdict={{ ...verdict, accepted: false, next: { ...verdict.next!, card: 950 }, judge: { ...verdict.judge, pick: { ...verdict.judge.pick!, attempts } } } as typeof verdict} choice={attempts[0]!} onKeep={keep} onMerged={() => {}} /></StoreProvider>))
  const open = async (name: string) => {
    await act(async () => [...host.querySelectorAll('button')].find(one => one.textContent === name)!.click())
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  }
  expect(document.body.textContent).not.toContain('Both attempts need')
  let rows = await open('Compare')
  expect(rows.map(row => row.textContent)).toEqual(['A with B', 'A with C', expect.stringContaining('A with D')])
  expect(rows[2]!.getAttribute('aria-disabled')).toBe('true')
  await act(async () => rows[1]!.click())
  expect(request).toHaveBeenCalledWith('git/diffRange', expect.objectContaining({ from: 'a'.repeat(40), to: 'c'.repeat(40) }))
  rows = await open('Keep another')
  // D recorded no commit, so there is nothing of it to keep.
  expect(rows.map(row => row.textContent)).toEqual(['Keep B', 'Keep C'])
  await act(async () => rows[1]!.click())
  expect(keep).toHaveBeenCalledWith(901)
})
