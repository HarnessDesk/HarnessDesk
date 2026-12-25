import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import type { LeadWindowProjection } from '@harnessdesk/protocol'
import { AppStore } from '../state/store'
import { StoreProvider } from '../state/context'
import { previewStore } from '../preview/harness'
import { leadBudget, leadContract, leadPlan, leadProjection } from '../preview/lead-fixture'
import { LeadDetails } from './LeadDetails'

const clean: (() => void)[] = []
afterEach(() => { clean.splice(0).forEach(fn => fn()) })
const mount = async (projection: LeadWindowProjection) => {
  const store = new AppStore('ws://localhost:0/'), box = document.createElement('div'); document.body.append(box)
  Object.assign(store.getSnapshot(), previewStore({ leadAvailable: true }).getSnapshot())
  store.lead.changed({ method: 'lead/changed', params: projection })
  const root = createRoot(box)
  await act(async () => root.render(<StoreProvider store={store}><LeadDetails /></StoreProvider>))
  clean.push(() => { act(() => root.unmount()); box.remove() })
  return box
}
const rows = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>('[data-work-group]')].map(group => [group.getAttribute('data-work-group'), group.querySelector('[data-work-goal]')?.textContent])
const thread = leadProjection().thread!
const twoSteps = { ...leadContract, steps: [leadContract.steps[0]!, { ...leadContract.steps[0]!, id: 'check', title: 'Check the result', assignments: [leadContract.steps[0]!.assignments[1]!] }] }

it('draws nothing while nothing is in hand: no empty cards, no limits', async () => {
  const box = await mount(leadProjection())
  expect(box.querySelector('[data-slot="lead-work"]')).toBeNull()
  expect(box.textContent).toBe('')
})

it('a plan that waits for the person is one row under Needs you', async () => {
  const box = await mount(leadProjection({ thread: { ...thread, state: 'awaiting-plan', cards: [leadPlan] } }))
  expect(rows(box)).toEqual([['needs-you', `${leadContract.goal}Approve the plan`]])
  expect(box.querySelector('[role="img"][aria-label="Needs you"]')).not.toBeNull()
})

it('a running plan is one row under Working with the step it is at, and no amount of money', async () => {
  const box = await mount(leadProjection({ thread: { ...thread, state: 'running', contract: twoSteps, budget: leadBudget }, progress: { step: 2, steps: 2, runs: 2 } }))
  expect(rows(box)).toEqual([['working', `${leadContract.goal}Step 2 of 2`]])
  expect(box.textContent).not.toMatch(/\$|Rounds|Limits/)
})

it('does not guess the step while the plan waits on the person', async () => {
  const box = await mount(leadProjection({ thread: { ...thread, state: 'waiting-for-user', contract: twoSteps } }))
  expect(rows(box), 'its group already says it needs the person').toEqual([['needs-you', leadContract.goal]])
})

it('names the latest plan when the Lead revises it, over an approved one too', async () => {
  const revised = { ...leadPlan, id: 'plan-2', contract: { ...twoSteps, goal: 'Make the empty state keyboard accessible, then check it' } }
  for (const contract of [null, leadContract]) {
    const box = await mount(leadProjection({ thread: { ...thread, state: 'awaiting-plan', contract, cards: [leadPlan, revised] } }))
    expect(rows(box)).toEqual([['needs-you', `${revised.contract.goal}Approve the plan`]])
  }
})

it.each(['stopped', 'accepted', 'declined'] as const)('a plan that was %s is no longer in hand', async state => {
  const box = await mount(leadProjection({ thread: { ...thread, state, contract: leadContract } }))
  expect(rows(box)).toEqual([])
})
