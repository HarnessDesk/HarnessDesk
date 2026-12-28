import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FindingRunView, GoalView } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { PREVIEW_FINDINGS } from '../preview/findings-fixture'
import { FindingDecision } from './FindingDecision'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement; let root: Root
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })

const view = (over: Partial<FindingRunView> = {}): FindingRunView => ({
  run: 'run-1', goal: 'g1', round: 2, finished: 1, total: 3, embargoed: false, open: 1, blocking: 1,
  reason: 'Round 2 ended with 1 open finding.', ceilingStop: true, stamp: 'stamp-1', publication: 'posted', rounds: [],
  reviewersFinished: null, reviewersTotal: null, pendingExceptions: [], repair: null,
  boundPr: { repo: 'acme/widgets', pr: 7 }, unbound: null, undecidable: null,
  ...over,
})

const waiting = PREVIEW_FINDINGS.slice(0, 2)

const rig = (decideFindingRun: (input: unknown) => Promise<FindingRunView>): AppStore => {
  const snapshot = emptySnapshot()
  return { subscribe: () => () => {}, getSnapshot: () => snapshot, decideFindingRun } as unknown as AppStore
}

const render = (store: AppStore, props: { goal: string; view: FindingRunView; onClose: () => void }): void => {
  act(() => { root.render(<StoreProvider store={store}><FindingDecision {...props} /></StoreProvider>) })
}

it('a blank reason refuses before any request, and a filled one dispatches exactly once per click', async () => {
  const decideFindingRun = vi.fn(async () => view())
  const store = rig(decideFindingRun as never)
  const onClose = vi.fn()
  render(store, { goal: 'g1', view: view(), onClose })

  const another = [...document.querySelectorAll('button')].find((one) => one.textContent === 'Authorise another round')!
  act(() => another.click())
  expect(decideFindingRun).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('Say why.')

  const textarea = document.querySelector('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'the ceiling was reached, one more try')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { another.click() })
  expect(decideFindingRun).toHaveBeenCalledTimes(1)
  expect(decideFindingRun).toHaveBeenCalledWith({
    goal: 'g1', run: 'run-1', round: 2, stamp: 'stamp-1',
    action: { kind: 'another-round' }, reason: 'the ceiling was reached, one more try',
  })
})

it('the round count relabels the action and is sent only once it moves off the smallest step', async () => {
  const decideFindingRun = vi.fn(async () => view())
  const store = rig(decideFindingRun as never)
  const onClose = vi.fn()
  render(store, { goal: 'g1', view: view(), onClose })

  const textarea = document.querySelector('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'a converging loop, let it run')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })

  const input = document.querySelector('input[type="number"]') as HTMLInputElement
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '3')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const relabelled = [...document.querySelectorAll('button')].find((one) => one.textContent === 'Authorise 3 more rounds from here')
  expect(relabelled).toBeTruthy()
  expect([...document.querySelectorAll('button')].some((one) => one.textContent === 'Authorise another round')).toBe(false)

  await act(async () => { relabelled!.click() })
  expect(decideFindingRun).toHaveBeenCalledTimes(1)
  expect(decideFindingRun).toHaveBeenCalledWith({
    goal: 'g1', run: 'run-1', round: 2, stamp: 'stamp-1',
    action: { kind: 'another-round', rounds: 3 }, reason: 'a converging loop, let it run',
  })
})

it('a stop that is not the round ceiling shows no count field, and never sends rounds', async () => {
  const decideFindingRun = vi.fn(async () => view())
  const store = rig(decideFindingRun as never)
  const onClose = vi.fn()
  render(store, {
    goal: 'g1',
    view: view({ ceilingStop: false, reason: 'Two rounds ended without new evidence.' }),
    onClose,
  })

  expect(document.querySelector('input[type="number"]')).toBeNull()
  const another = [...document.querySelectorAll('button')].find((one) => one.textContent === 'Authorise another round')!

  const textarea = document.querySelector('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'look at it next round')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { another.click() })
  expect(decideFindingRun).toHaveBeenCalledWith({
    goal: 'g1', run: 'run-1', round: 2, stamp: 'stamp-1',
    action: { kind: 'another-round' }, reason: 'look at it next round',
  })
})

it('a refused decision keeps the dialog open and shows the reason, never a silent failure', async () => {
  const decideFindingRun = vi.fn(async () => { throw new Error('This run changed since you read it. Read it again before deciding.') })
  const store = rig(decideFindingRun as never)
  const onClose = vi.fn()
  render(store, { goal: 'g1', view: view(), onClose })
  const textarea = document.querySelector('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'drop it')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const drop = [...document.querySelectorAll('button')].find((one) => one.textContent === 'Drop')!
  await act(async () => { drop.click() })
  expect(document.body.textContent).toContain('changed since you read it')
  expect(onClose).not.toHaveBeenCalled()
})

it('Merge anyway asks for a bound pull request, not posting: posting off and nothing posted still leaves it available', () => {
  const store = rig((async () => view()) as never)
  render(store, { goal: 'g1', view: view({ publication: 'local', boundPr: { repo: 'acme/widgets', pr: 7 } }), onClose: () => {} })
  const merge = [...document.querySelectorAll('button')].find((one) => one.textContent === 'Merge anyway')! as HTMLButtonElement
  expect(merge.disabled).toBe(false)
  expect(document.body.textContent).not.toContain('Publish a pull request')
})

it('with no bound pull request Merge anyway is greyed with the reason the desk gave, and Drop remains available', () => {
  const store = rig((async () => view()) as never)
  const unbound = 'This Goal’s evidence names more than one open pull request, so this round stays on the desk until a person picks one.'
  render(store, { goal: 'g1', view: view({ publication: 'posted', boundPr: null, unbound }), onClose: () => {} })
  const merge = [...document.querySelectorAll('button')].find((one) => one.textContent === 'Merge anyway')! as HTMLButtonElement
  expect(merge.disabled).toBe(true)
  expect(merge.title).toBe(unbound)
  expect(document.body.textContent).toContain(unbound)
  const drop = [...document.querySelectorAll('button')].find((one) => one.textContent === 'Drop')! as HTMLButtonElement
  expect(drop.disabled).toBe(false)
})

it('a run whose Goal is wrapped greys every action and says why, and sends nothing', async () => {
  const decideFindingRun = vi.fn(async () => view())
  const store = rig(decideFindingRun as never)
  const undecidable = 'This Goal is wrapped. Its findings are history here; carry them into an open Goal to decide them.'
  render(store, { goal: 'g1', view: view({ undecidable }), onClose: () => {} })
  expect(document.body.textContent).toContain(undecidable)
  const actions = [...document.querySelectorAll('button')].filter((one) =>
    ['Authorise another round', 'Merge anyway', 'Drop', 'Send back to the writer', 'Not a problem'].includes(one.textContent ?? ''))
  expect(actions).toHaveLength(3)
  expect(actions.every((one) => (one as HTMLButtonElement).disabled)).toBe(true)
  expect(decideFindingRun).not.toHaveBeenCalled()
})

/**
 * A Run that ends wraps its Team, and it can do that under a person who is in
 * the middle of deciding it. The dialog holds the run as it read it when it
 * opened — which still says the run is stopped and decidable — so only the
 * Team itself can say the decision is over (#1317, round 1).
 */
const wrapsLater = (store: AppStore, goal: string): (() => void) => {
  let snapshot = store.getSnapshot()
  const listeners = new Set<() => void>()
  Object.assign(store, {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    getSnapshot: () => snapshot,
  })
  return () => {
    snapshot = { ...snapshot, goals: new Map([[goal, { goal: { state: 'wrapped' } } as unknown as GoalView]]) }
    act(() => listeners.forEach((listener) => listener()))
  }
}

const finals = (): HTMLButtonElement[] =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].filter((one) =>
    ['Authorise another round', 'Merge anyway', 'Drop', 'Send back to the writer', 'Not a problem'].includes(one.textContent ?? ''))

it('a decision already open stops offering its actions when the Team wraps, though the run it read still looks open', async () => {
  const decideFindingRun = vi.fn(async () => view())
  const store = rig(decideFindingRun as never)
  const wrap = wrapsLater(store, 'g1')
  render(store, { goal: 'g1', view: view({ pendingExceptions: [waiting[0]!.id], waitingFindings: waiting.slice(0, 1) }), onClose: () => {} })

  expect(finals()).toHaveLength(2)
  expect(finals().every(one => !one.disabled)).toBe(true)
  expect(document.body.textContent).not.toContain('This Team is wrapped')

  wrap()

  expect(finals()).toHaveLength(2)
  expect(finals().every((one) => one.disabled)).toBe(true)
  expect(document.body.textContent).toContain('This Team is wrapped')
  for (const one of finals()) act(() => one.click())
  await act(async () => {})
  expect(decideFindingRun).not.toHaveBeenCalled()
})

it('the host’s own reason for a closed run still reads first when it has one', () => {
  const store = rig((async () => view()) as never)
  const wrap = wrapsLater(store, 'g1')
  const undecidable = 'This Goal is wrapped. Its findings are history here; carry them into an open Goal to decide them.'
  render(store, { goal: 'g1', view: view({ undecidable }), onClose: () => {} })
  wrap()
  expect(document.body.textContent).toContain(undecidable)
  expect(finals().every((one) => one.disabled && one.title === undecidable)).toBe(true)
})

it('sending a finding back keeps the dialog open for the other finding and accepts an optional reason', async () => {
  const stillWaiting = view({ pendingExceptions: [waiting[1]!.id], waitingFindings: waiting.slice(1) })
  const decideFindingRun = vi.fn(async () => stillWaiting)
  const store = rig(decideFindingRun as never)
  const onClose = vi.fn()
  render(store, { goal: 'g1', view: view({ pendingExceptions: waiting.map(one => one.id), waitingFindings: waiting }), onClose })
  expect(document.body.textContent).not.toContain('Authorise another round')
  // What the reviewer wrote, and which kind it is, are what the choice rests on.
  const cards = [...document.querySelectorAll('[role="dialog"] section')]
  expect(cards).toHaveLength(waiting.length)
  waiting.forEach((one, index) => {
    expect(cards[index]!.textContent).toContain(one.body.replaceAll('`', ''))
    expect(cards[index]!.querySelector('[data-slot="chip"]')?.textContent).toBe({ ordinary: 'Ordinary', regression: 'Regression', security: 'Security' }[one.category])
  })
  const textarea = document.querySelector('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Seen in the retry')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const sendBack = finals().find(one => one.textContent === 'Send back to the writer')!
  await act(async () => sendBack.click())
  expect(decideFindingRun).toHaveBeenCalledExactlyOnceWith({
    goal: 'g1', run: 'run-1', round: 2, stamp: 'stamp-1',
    action: { kind: 'decide-findings', back: [waiting[0]!.id], dismiss: [] }, reason: 'Seen in the retry',
  })
  expect(onClose).not.toHaveBeenCalled()
})
