import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { AgentEntry, GoalView, SeatPlan } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { AddMember } from './AddMember'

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

const agent = (id: string, name: string): AgentEntry => ({
  id,
  origin: 'builtin',
  path: `/app/agents/${id}/AGENT.md`,
  digest: 'd',
  shadows: [],
  problems: [],
  definition: {
    id,
    name,
    description: null,
    ceiling: 'read',
    ceilingFrom: 'ceiling',
    answers: [],
    produces: [],
    skills: [],
    mcp: [],
    prefer: [{ runtime: 'codex' }],
    brief: 'Work.',
  },
})

const plans: readonly SeatPlan[] = [
  {
    id: 'reviewer',
    identity: { path: '/app/agents/reviewer/AGENT.md', origin: 'builtin', digest: 'd' },
    from: 'prefer',
    winner: 0,
    blocked: null,
    ceiling: { level: 'read', hold: 'asked' },
    candidates: [{
      seat: { runtime: 'codex' },
      label: 'Primary seat',
      runtimeName: 'Agent runtime',
      state: 'taken',
      reason: null,
      fix: null,
    }],
  },
  {
    id: 'judge',
    identity: { path: '/app/agents/judge/AGENT.md', origin: 'builtin', digest: 'd' },
    from: 'prefer',
    winner: null,
    blocked: null,
    ceiling: null,
    candidates: [{
      seat: { runtime: 'codex' },
      label: 'Fallback seat',
      runtimeName: 'Agent runtime',
      state: 'passed',
      reason: { kind: 'signedOut' },
      fix: { kind: 'signIn', runtime: 'codex' },
    }],
  },
]

const goal = {
  goal: { id: 'goal-1', root: '/repo' },
  board: { id: 'goal-1' },
  members: [],
} as unknown as GoalView

const rig = (withGoal = true) => {
  const snapshot = {
    ...emptySnapshot(),
    goals: new Map(withGoal ? [['goal-1', goal]] : []),
    runtimes: [{ id: 'codex', presentation: { name: 'Agent runtime' }, capabilities: {} }],
  } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    agentsIn: vi.fn().mockResolvedValue([agent('reviewer', 'Reviewer'), agent('judge', 'Judge')]),
    plansIn: vi.fn().mockResolvedValue(plans),
    seatGoal: vi.fn().mockResolvedValue({ id: 'seat-1' }),
    agentCatalog: vi.fn().mockResolvedValue([]),
    acpRegistry: vi.fn().mockResolvedValue({ agents: [] }),
    modelsFor: vi.fn().mockResolvedValue([]),
    startModelFor: vi.fn().mockResolvedValue(null),
    startsFor: vi.fn().mockResolvedValue({}),
    forgetSeatStarts: vi.fn(),
  } as unknown as AppStore
  return store
}

const render = async (store: AppStore, onClose = vi.fn()) => {
  await act(async () => {
    root.render(<StoreProvider store={store}><AddMember room="goal-1" root="/repo" onClose={onClose} /></StoreProvider>)
  })
  return onClose
}

const press = async (label: string): Promise<void> => {
  const button = [...document.querySelectorAll('button')].find((one) => one.textContent?.includes(label))
  if (!button) throw new Error(`no button ${label}`)
  await act(async () => button.click())
}

it('lists project Agents with their seat result and seats the selected Agent durably', async () => {
  const store = rig()
  const onClose = await render(store)
  expect(store.agentsIn).toHaveBeenCalledWith('/repo')
  expect(document.body.textContent).toContain('Primary seat')
  expect(document.body.textContent).toContain("Can't seat here")
  expect(document.querySelector('[data-slot="choice-list"]')).not.toBeNull()

  await press('Seat Agent')
  expect(store.seatGoal).toHaveBeenCalledWith({ goal: 'goal-1', agent: 'reviewer', expected: plans[0]!.identity })
  expect(onClose).toHaveBeenCalled()
})

it('seats the selected role on the explicit runtime and model', async () => {
  const store = rig()
  const snapshot = store.getSnapshot()
  Object.assign(snapshot, { runtimes: [...snapshot.runtimes, { id: 'alternate', presentation: { name: 'Alternate runtime' }, capabilities: {} }] })
  vi.mocked(store.modelsFor).mockResolvedValue([{ id: 'small', displayName: 'Small model', hidden: false, supportsImages: false, reasoningLevels: [] }])
  const onClose = await render(store)
  const open = async (name: string) => {
    const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)
    expect(button).not.toBeNull()
    await act(async () => button!.click())
  }
  const pick = async (label: string) => {
    const option = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(one => one.textContent === label)!
    await act(async () => option.click())
  }
  await open('Configure Reviewer')
  await open('Runtime for Reviewer')
  await pick('Alternate runtime')
  await open('Model for Reviewer')
  await pick('Small model')
  await press('Seat Agent')
  expect(store.seatGoal).toHaveBeenCalledWith({ goal: 'goal-1', agent: 'reviewer', expected: plans[0]!.identity,
    seats: [{ runtime: 'alternate', model: 'small' }] })
  expect(onClose).toHaveBeenCalledOnce()
})

it('sends what its button names for a seat nobody chose a model for (#2979)', async () => {
  const store = rig()
  const starts = { codex: { model: 'usual', effort: 'medium' } }
  vi.mocked(store.startsFor).mockResolvedValue(starts)
  await render(store)
  expect(document.querySelector('[aria-label="Configure Reviewer"]')?.textContent).toBe('Agent runtime · usual · Medium (default)')
  await press('Seat Agent')
  // The automatic seat keeps its list: nothing is pinned, the host is only told what that agent starts on.
  expect(store.startsFor).toHaveBeenCalledWith(['codex'], '/repo')
  expect(store.seatGoal).toHaveBeenCalledWith({ goal: 'goal-1', agent: 'reviewer', expected: plans[0]!.identity, starts })
})

it('names and sends the start of an agent picked here, not of the one the plan would take (#2979)', async () => {
  const store = rig()
  const snapshot = store.getSnapshot()
  Object.assign(snapshot, { runtimes: [...snapshot.runtimes, { id: 'alternate', presentation: { name: 'Alternate runtime' }, capabilities: {} }] })
  vi.mocked(store.startsFor).mockImplementation(async runtimes => Object.fromEntries(runtimes.map(one => [one, { model: `${one}-usual` }])))
  await render(store)
  const click = async (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
  await click('button[aria-label="Configure Reviewer"]')
  await click('button[aria-label="Runtime for Reviewer"]')
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(one => one.textContent === 'Alternate runtime')!.click())
  expect(document.querySelector('[aria-label="Configure Reviewer"]')?.textContent).toBe('Alternate runtime · alternate-usual')
  await press('Seat Agent')
  expect(store.seatGoal).toHaveBeenCalledWith({ goal: 'goal-1', agent: 'reviewer', expected: plans[0]!.identity,
    seats: [{ runtime: 'alternate' }], starts: { alternate: { model: 'alternate-usual' } } })
})

it('shows a refused Agent as selectable with its reason and partial fade', async () => {
  const store = rig()
  await render(store)
  const refused = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((one) => one.textContent?.includes('Judge'))
  expect(refused?.disabled).toBe(false)
  expect(refused?.hasAttribute('data-refused')).toBe(true)
  expect(refused?.textContent).toContain("Can't seat here · Agent runtime is signed out")
  expect(refused?.textContent).not.toContain('Checking…')

  const describedBy = refused?.getAttribute('aria-describedby')
  expect(describedBy).toBeTruthy()
  const reason = describedBy ? document.getElementById(describedBy) : null
  expect(reason?.textContent).toContain("Can't seat here · Agent runtime is signed out")
  expect(reason?.getAttribute('data-slot')).toBe('choice-desc')

  expect(refused?.className).toContain('data-[refused]:[&_[data-slot=choice-icon]]:opacity-45')
  expect(refused?.className).toContain('data-[refused]:[&_[data-slot=choice-title]]:opacity-45')
  const icon = refused?.querySelector<HTMLElement>('[data-slot="choice-icon"]')
  const title = refused?.querySelector<HTMLElement>('[data-slot="choice-title"]')
  expect(icon).not.toBeNull()
  expect(title?.textContent).toBe('Judge')
  expect(reason?.className).not.toContain('opacity-45')
  expect(reason?.className).not.toContain('data-[refused]')
  await act(async () => refused?.click())
  expect(refused?.getAttribute('aria-checked')).toBe('true')

  const reviewer = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((one) => one.textContent?.includes('Reviewer'))
  expect(reviewer?.disabled).toBe(false)
  expect(reviewer?.textContent).toContain('Primary seat')
  await act(async () => reviewer?.click())
  expect(reviewer?.getAttribute('aria-checked')).toBe('true')
})

it('keeps the dialog open and shows the host refusal', async () => {
  const store = rig()
  vi.mocked(store.seatGoal).mockRejectedValueOnce(new Error('That Agent became unavailable.'))
  const onClose = await render(store)

  await press('Seat Agent')
  expect(onClose).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('became unavailable')
  expect(document.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('Reviewer')
  await press('Seat Agent')
  expect(onClose).toHaveBeenCalledOnce()
})

it('offers a refused candidate and lets the host decide when seating is pressed', async () => {
  const store = rig()
  const onClose = await render(store)
  const judge = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((one) => one.textContent?.includes('Judge'))
  expect(judge).not.toBeNull()
  expect(judge?.getAttribute('aria-checked')).toBe('false')
  await act(async () => judge?.click())
  expect(judge?.getAttribute('aria-checked')).toBe('true')
  await press('Seat Agent')
  expect(store.seatGoal).toHaveBeenCalledWith({ goal: 'goal-1', agent: 'judge', expected: plans[1]!.identity })
  expect(onClose).toHaveBeenCalled()
})

it('disables seating when the Goal disappeared', async () => {
  const store = rig(false)
  await render(store)
  expect(document.body.textContent).toContain('no longer available')
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.includes('Seat Agent'))
  expect(button?.disabled).toBe(true)
})

/* A Run that ends wraps its Team, even under a person who is choosing an Agent
   to seat. A wrapped Team keeps the Seats it had and takes no new one, and the
   dialog was opened while it still did (#1317, round 1). */
it('stops seating when the Team wraps while an Agent is chosen', async () => {
  const store = rig()
  let snapshot = store.getSnapshot()
  const listeners = new Set<() => void>()
  Object.assign(store, {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    getSnapshot: () => snapshot,
  })
  const onClose = await render(store)
  const seat = (): HTMLButtonElement =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.includes('Seat Agent'))!
  expect(seat().disabled).toBe(false)
  expect(document.body.textContent).not.toContain('This Team is wrapped')

  snapshot = { ...snapshot, goals: new Map([['goal-1', { ...goal, goal: { ...goal.goal, state: 'wrapped' } } as GoalView]]) }
  act(() => listeners.forEach((listener) => listener()))

  expect(seat().disabled).toBe(true)
  expect(seat().title).toBe('This Team is wrapped')
  expect(document.body.textContent).toContain('This Team is wrapped')
  await act(async () => seat().click())
  expect(store.seatGoal).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
})

it('seats the displayed Team member by its identity and omits another definition’s plan', async () => {
  const store = rig()
  const otherPlan = { ...plans[0]!, identity: { ...plans[0]!.identity!, digest: 'replacement' } }
  vi.mocked(store.plansIn).mockResolvedValue([otherPlan])
  await render(store)
  expect(document.body.textContent).not.toContain('Primary seat')
  expect(document.body.textContent).toContain('Seat unconfirmed')
  await press('Seat Agent')
  expect(store.seatGoal).toHaveBeenCalledWith({ goal: 'goal-1', agent: 'reviewer', expected: plans[0]!.identity })
})

it('refreshes the open picker after a refusal and requires a new selection for a changed definition', async () => {
  const store = rig()
  const onClose = await render(store)
  const replacement = { ...agent('reviewer', 'Revised reviewer'), digest: 'new' }
  vi.mocked(store.agentsIn).mockResolvedValue([replacement])
  vi.mocked(store.seatGoal).mockRejectedValueOnce(new Error('The selected Agent definition changed.'))
  await press('Seat Agent')
  expect(document.body.textContent).toContain('Revised reviewer')
  const button = [...document.querySelectorAll('button')].find(one => one.textContent === 'Seat Agent')!
  expect(button.disabled).toBe(true)
  expect(document.querySelector('[role="radio"][aria-checked="true"]')).toBeNull()
  await press('Revised reviewer')
  expect(button.disabled).toBe(false)
  await press('Seat Agent')
  expect(store.seatGoal).toHaveBeenLastCalledWith({ goal: 'goal-1', agent: replacement.id,
    expected: { path: replacement.path, origin: replacement.origin, digest: replacement.digest } })
  expect(onClose).toHaveBeenCalledOnce()
})

it('lets a person retry a failed roster read in the same picker after a refused seat', async () => {
  const store = rig()
  const onClose = await render(store)
  vi.mocked(store.seatGoal).mockRejectedValueOnce(new Error('Seat unavailable.'))
  vi.mocked(store.agentsIn).mockRejectedValueOnce(new Error('The project folder is unavailable.'))
  await press('Seat Agent')
  expect(document.body.textContent).toContain('The project folder is unavailable.')
  await press('Refresh Agents')
  expect(document.body.textContent).not.toContain('The project folder is unavailable.')
  expect(document.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('Reviewer')
  await press('Seat Agent')
  expect(onClose).toHaveBeenCalledOnce()
})

it('keeps the selected Agent fixed while the host is seating it', async () => {
  const store = rig()
  let refuse!: (error: Error) => void
  vi.mocked(store.seatGoal).mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject }))
  await render(store)
  await press('Seat Agent')
  const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  const judge = rows.find(row => row.textContent?.includes('Judge'))!
  expect(judge.disabled || judge.getAttribute('aria-disabled') === 'true').toBe(true)
  await act(async () => judge.click())
  expect(judge.getAttribute('aria-checked')).toBe('false')
  await act(async () => refuse(new Error('The seat could not open.')))
  const current = document.querySelector('[role="radio"][aria-checked="true"]')
  expect(current?.textContent).toContain('Reviewer')
})

const checkedAgentName = () => document.querySelector('[role="radio"][aria-checked="true"] [data-slot="choice-title"]')?.textContent ?? null

it('keeps the submitted default checked when a different Agent’s plan arrives, including a retry', async () => {
  const store = rig()
  const judgePlan = { ...plans[0]!, id: 'judge', identity: plans[1]!.identity }
  let finishPlans!: (value: readonly SeatPlan[]) => void
  vi.mocked(store.plansIn).mockImplementationOnce(() => new Promise(resolve => { finishPlans = resolve })).mockResolvedValue([judgePlan])
  let refuse!: (error: Error) => void
  vi.mocked(store.seatGoal).mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject }))
  const onClose = await render(store)
  expect(checkedAgentName()).toBe('Reviewer')
  await press('Seat Agent')
  const submitted = { goal: 'goal-1', agent: 'reviewer', expected: plans[0]!.identity }
  expect(store.seatGoal).toHaveBeenCalledExactlyOnceWith(submitted)

  await act(async () => finishPlans([judgePlan]))
  const judge = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(row => row.textContent?.includes('Judge'))!
  expect(judge.textContent).toContain('Primary seat')
  expect(judge.disabled || judge.getAttribute('aria-disabled') === 'true').toBe(true)
  expect(checkedAgentName()).toBe('Reviewer')
  expect(onClose).not.toHaveBeenCalled()

  await act(async () => refuse(new Error('The seat is busy.')))
  expect(store.agentsIn).toHaveBeenCalledTimes(2)
  expect(checkedAgentName()).toBe('Reviewer')
  await press('Seat Agent')
  expect(vi.mocked(store.seatGoal).mock.calls).toEqual([[submitted], [submitted]])
  expect(onClose).toHaveBeenCalledOnce()
})

it('shows the submitted definition through a roster change and requires reselection when it is refused', async () => {
  const store = rig()
  let refuse!: (error: Error) => void
  vi.mocked(store.seatGoal).mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject }))
  const onClose = await render(store)
  await press('Seat Agent')
  expect(store.seatGoal).toHaveBeenCalledExactlyOnceWith({ goal: 'goal-1', agent: 'reviewer', expected: plans[0]!.identity })

  const refreshed = rig()
  const replacement = { ...agent('reviewer', 'Revised reviewer'), digest: 'revised' }
  vi.mocked(refreshed.agentsIn).mockResolvedValue([replacement, agent('judge', 'Judge')])
  await render(refreshed, onClose)
  expect(refreshed.agentsIn).toHaveBeenCalledWith('/repo')
  expect(checkedAgentName()).toBe('Reviewer')
  await act(async () => refuse(new Error('That definition changed.')))
  expect(checkedAgentName()).toBeNull()
  expect(onClose).not.toHaveBeenCalled()
  await press('Seat Agent')
  expect(refreshed.seatGoal).not.toHaveBeenCalled()

  await press('Revised reviewer')
  await press('Seat Agent')
  expect(refreshed.seatGoal).toHaveBeenCalledExactlyOnceWith({ goal: 'goal-1', agent: replacement.id,
    expected: { path: replacement.path, origin: replacement.origin, digest: replacement.digest } })
  expect(onClose).toHaveBeenCalledOnce()
})
