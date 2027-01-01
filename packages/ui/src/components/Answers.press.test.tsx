import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, type CarryOnIncidentView, type LeadAction, type LeadCard, type WorktreeMergeBack, type WorktreeMergeState } from '@harnessdesk/protocol'

import { ComparisonDecision } from '../design/patterns/ComparisonDecision'
import { mergeBackView } from '../lib/merge-back'
import { previewStore } from '../preview/harness'
import { leadContract, leadPlan } from '../preview/lead-fixture'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { fire, installLayout, layout, press, removeLayout, stood, wait } from '../test/press-layout'
import { CarryOnDecisionCard } from './CarryOnNotice'
import { LeadCards } from './LeadCards'
import { MergeBackCard } from './MergeBackNotice'
import { StepAnswer } from './StepAnswer'
import { WorktreeGoneCard } from './WorktreeGone'

/*
 * The other answers that come up by themselves and act at once, and the ones
 * stacked where one leaving moves another into its place.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  installLayout()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  removeLayout()
})
const show = (node: ReactNode) => act(() => root.render(node))

/** A card's first moments take no press; the next one does. */
const heldThenTaken = (label: string, taken: () => number) => {
  press(label)
  expect(taken()).toBe(0)
  stood()
  press(label)
  expect(taken()).toBe(1)
}

/* The Lead's dock is fixed at its bottom: the last card stands lowest, whatever is above it. */
const dockedAtTheBottom = () => {
  layout.place = (element) => {
    // A waiting action, and the plan's own approval above it.
    const each = '[data-slot="decision-card"], [data-slot="approval-card"]'
    const cards = [...document.querySelectorAll(each)]
    const own = element.closest(each)
    if (!own) return { x: 900, y: 900 }
    return { x: [...own.querySelectorAll('button')].indexOf(element as HTMLButtonElement) * 100, y: -200 * (cards.length - 1 - cards.indexOf(own)) }
  }
}
const worker = (id: string): LeadAction => ({ kind: 'worker-approval', id, runId: 'run', role: `${id} reviewer`, request: 'read the log', choices: ['yes-once', 'no'] })
const dock = (cards: readonly LeadCard[], ids: readonly string[], perform: () => Promise<void>, decide = vi.fn(async () => {})) => (
  <StoreProvider store={previewStore()}>
    <LeadCards cards={cards} personActions={ids.map(worker)} contract={leadContract} onPerform={perform} onDecide={decide} onChanges={() => {}} onApprovals={() => {}} placement="dock" />
  </StoreProvider>
)
const yesOnce = () => [...document.querySelectorAll('button')].filter((one) => one.textContent === 'Yes once')

it('does not give a double press on the lower waiting action to the one that drops into its place', async () => {
  dockedAtTheBottom()
  const perform = vi.fn(async () => {})
  await show(dock([], ['first', 'second'], perform))
  stood()
  await act(async () => press(yesOnce()[1]!))
  expect(perform).toHaveBeenCalledTimes(1)
  await show(dock([], ['first'], perform))
  await act(async () => press(yesOnce()[0]!, 2))
  expect(perform).toHaveBeenCalledTimes(1)
  stood()
  await act(async () => press(yesOnce()[0]!))
  expect(perform).toHaveBeenCalledTimes(2)
})

it('starts a plan’s Approve over when the waiting action under it leaves, or one comes', async () => {
  dockedAtTheBottom()
  const decide = vi.fn(async () => {})
  const perform = vi.fn(async () => {})
  await show(dock([leadPlan], ['first'], perform, decide))
  stood()
  await show(dock([leadPlan], [], perform, decide))
  await act(async () => press('Approve'))
  expect(decide).not.toHaveBeenCalled()
  stood()
  await show(dock([leadPlan], ['first'], perform, decide))
  await act(async () => press('Approve'))
  expect(decide).not.toHaveBeenCalled()
  stood()
  await act(async () => press('Approve'))
  expect(decide).toHaveBeenCalledOnce()
})

it('holds a Flow step’s answers as they come up', async () => {
  const answer = vi.fn(async () => {})
  await show(<StepAnswer door={{ kind: 'answer', card: 4, answers: [{ outcome: null, effect: null }] }} onAnswer={answer} onPickAttempt={() => {}} />)
  await act(async () => { heldThenTaken('Mark done', () => answer.mock.calls.length) })
})

it('starts over when a Flow step’s answers become ones that can be given', async () => {
  const answer = vi.fn(async () => {})
  const step = (waiting: boolean) => <StepAnswer door={{ kind: 'answer', card: 4, answers: [{ outcome: null, effect: null }] }} waiting={waiting} onAnswer={answer} onPickAttempt={() => {}} />
  await show(step(true))
  stood()
  await show(step(false))
  await act(async () => press('Mark done'))
  expect(answer).not.toHaveBeenCalled()
  stood()
  await act(async () => press('Mark done'))
  expect(answer).toHaveBeenCalledOnce()
})

it('leaves the way to a step’s review free', () => {
  const pick = vi.fn()
  show(<StepAnswer door={{ kind: 'review', card: 4 }} onAnswer={vi.fn()} onPickAttempt={pick} />)
  press('Pick an attempt…')
  expect(pick).toHaveBeenCalledOnce()
})

const incident: CarryOnIncidentView = {
  incidentId: 'incident-1', runtime: runtimeId('runtime-a'), sessionId: sessionId('thread-1'), owner: 'chat', state: 'asked', cause: 'credits', alwaysScope: 'desk',
  from: { name: 'Alpha', account: 'work', model: 'model-large' }, resetsAt: 0, openedAt: 0,
  choices: { target: { runtime: runtimeId('runtime-b'), name: 'Beta', mode: 'handoff', tier: 0 }, wait: true },
  others: [],
}
const snapshot = emptySnapshot()
const bare = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore

it('holds the usage limit’s Continue in … as it comes up', async () => {
  const decide = vi.fn(async () => {})
  await show(<StoreProvider store={bare}><CarryOnDecisionCard incident={incident} decide={decide} /></StoreProvider>)
  const label = [...document.querySelectorAll('[data-slot="decision-choices"] button')][0]!.textContent!
  expect(label).toContain('Beta')
  await act(async () => { heldThenTaken(label, () => decide.mock.calls.length) })
})

it('holds the rows of the usage limit’s other-agent menu until it has stood open', async () => {
  const decide = vi.fn(async () => {})
  const others: CarryOnIncidentView = { ...incident, others: [{ runtime: runtimeId('runtime-c'), name: 'Gamma', mode: 'handoff', tier: 1 }] }
  await show(<StoreProvider store={bare}><CarryOnDecisionCard incident={others} decide={decide} /></StoreProvider>)
  stood()
  const open = async () => { await act(async () => press('Other agent…')) }
  const row = () => [...document.querySelectorAll('[role^="menuitem"]')].find((one) => one.textContent!.includes('Gamma'))!
  await open()
  // The menu came up over the pointer: the second half of a double press lands on a row.
  wait(150)
  await act(async () => press(row(), 2))
  expect(decide).not.toHaveBeenCalled()
  expect(row(), 'the menu is still open').toBeTruthy()
  stood()
  await act(async () => press(row()))
  expect(decide).toHaveBeenCalledOnce()
  // Opened again, its rows wait again; a key answers at once.
  await open()
  await act(async () => press(row()))
  expect(decide).toHaveBeenCalledOnce()
  await act(async () => { fire(row(), 'click', 0) })
  expect(decide).toHaveBeenCalledTimes(2)
})

it('leaves choosing another folder for a removed worktree free', () => {
  const choose = vi.fn()
  show(<WorktreeGoneCard branch="topic" onChoose={choose} />)
  press('Recreate worktree')
  expect(choose).not.toHaveBeenCalled()
  press('Open a copy in another folder')
  expect(choose).toHaveBeenCalledWith('copy')
})

const STATE: WorktreeMergeState = { base: 'main', branch: 'topic', tip: 'b1b1b1b', baseTip: 'a0a0a0a', ahead: 1, behind: 0, uncommitted: [], merging: false, mergeHead: null, conflicts: [] }
const MERGED: WorktreeMergeBack = { kind: 'merged', base: 'main', commit: 'c0ffee1234', root: '/work', upToDate: false, summary: 'Merged.' }

it.each([['Merge into main', mergeBackView(STATE)!], ['Push main', mergeBackView(STATE, MERGED)!]] as const)('holds merge-back’s %s as it comes up', (label, view) => {
  const choose = vi.fn()
  show(<MergeBackCard view={view} onChoose={choose} />)
  heldThenTaken(label, () => choose.mock.calls.length)
})

it('leaves merge-back’s way to read the changes free', () => {
  const choose = vi.fn()
  show(<MergeBackCard view={mergeBackView({ ...STATE, ahead: 0, uncommitted: ['a.ts'] })!} onChoose={choose} />)
  press('Review first')
  expect(choose).toHaveBeenCalledWith('review')
})

it('holds a comparison’s Accept as it comes up, and leaves comparing free', () => {
  const accept = vi.fn(), compare = vi.fn()
  show(<ComparisonDecision title="Accept the picked answer" primaryLabel="Accept" onPrimary={accept} compare={[{ label: 'A with B', run: compare }]} />)
  press('Compare changes')
  expect(compare).toHaveBeenCalledOnce()
  heldThenTaken('Accept', () => accept.mock.calls.length)
})
