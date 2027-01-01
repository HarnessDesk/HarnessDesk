import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionKey, type CarryOnIncidentView, type SessionId } from '@harnessdesk/protocol'

import { ShellProvider } from '../panels/views'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { CarryOnNotice } from './CarryOnNotice'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

/** The reset the cards below name, and a clock on the same day before it, both in the zone the test runs in. */
const RESET = new Date(2026, 10, 11, 16, 30)
const NOW = new Date(2026, 10, 11, 12, 0)
const clock = (at: Date): string => at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

beforeEach(() => {
  // The reset line depends on whether the reset is today, so the test owns the clock.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

const RUNTIME = runtimeId('runtime-a1')
const SIBLING = runtimeId('runtime-a2')
const OTHER = runtimeId('runtime-b1')
const SESSION = 'thread-7' as SessionId

const incident = (patch: Partial<CarryOnIncidentView> = {}): CarryOnIncidentView => ({
  incidentId: 'incident-1',
  runtime: RUNTIME,
  sessionId: SESSION,
  owner: 'chat',
  state: 'asked',
  cause: 'credits',
  from: { name: 'Alpha', account: 'work', model: 'model-large' },
  resetsAt: RESET.getTime(),
  openedAt: Date.now(),
  choices: { target: { runtime: OTHER, name: 'Beta', mode: 'handoff', tier: 0 }, wait: true },
  others: [
    { runtime: runtimeId('runtime-c1'), name: 'Gamma', mode: 'handoff', tier: 1, state: 'signedOut' },
    { runtime: SIBLING, name: 'Alpha', account: 'personal', mode: 'sameThread', tier: 0, sameAgent: true },
  ],
  alwaysScope: 'desk',
  ...patch,
})

const mount = (view: CarryOnIncidentView | null, decide = vi.fn(async () => view!)) => {
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    carryOnIncidents: new Map(view ? [[sessionKey(view.runtime, view.sessionId), view]] : []),
  } as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, decideCarryOn: decide } as unknown as AppStore
  act(() => root.render(
    <StoreProvider store={store}>
      <ShellProvider actions={{} as never}>
        <CarryOnNotice runtime={RUNTIME} sessionId={SESSION} />
      </ShellProvider>
    </StoreProvider>,
  ))
  return { decide }
}

const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === label)

it('names the stuck account and where the first answer goes, from the names the host gave, never a runtime id', () => {
  mount(incident())
  const text = container.textContent ?? ''
  expect(text).toContain('Alpha · work reached its usage limit.')
  expect(text).toContain(`Resets at ${clock(RESET)}`)
  expect(button('Continue in Beta')).toBeDefined()
  expect(button('Wait until reset')?.disabled).toBe(false)
  expect(button('Stop')).toBeDefined()
  expect(text).toContain('Always do this')
  for (const id of [RUNTIME, SIBLING, OTHER, 'runtime-c1']) expect(text).not.toContain(id)
})

it('a reset on another day names its day as well as its time', () => {
  const later = new Date(2026, 10, 12, 9, 15)
  mount(incident({ resetsAt: later.getTime() }))
  expect(container.textContent).toContain(`Resets at ${later.toLocaleDateString(undefined, { weekday: 'short' })} ${clock(later)}`)
})

it('an agent-level rule names its scope', () => {
  mount(incident({ alwaysScope: 'agent' }))
  expect(container.textContent).toContain('Always do this for Alpha')
})

it('another account of the same agent is only in the list, and never "always"', async () => {
  const { choices: _choices, ...rest } = incident()
  const { decide } = mount({ ...rest, choices: { wait: true } })
  expect([...container.querySelectorAll('button')].map(one => one.textContent), 'waiting is offered first').toEqual(['Wait until reset', 'Stop', 'Other account…'])
  await act(async () => container.querySelector<HTMLElement>('[data-slot="checkbox"]')!.click())
  await act(async () => button('Other account…')!.click())
  const row = () => document.querySelector<HTMLElement>('[role="menuitem"]')!
  expect(row().textContent).toContain('You pick an account each time')
  await act(async () => row().click())
  expect(decide).not.toHaveBeenCalled()

  mount({ ...rest, incidentId: 'incident-2', choices: { wait: true } }, decide)
  await act(async () => button('Other account…')!.click())
  expect(row().textContent).toBe('Alpha · personal')
  await act(async () => row().click())
  expect(decide).toHaveBeenCalledWith({ incidentId: 'incident-2', choice: 'switch', always: false, target: SIBLING })
})

it('offers no wait for a reset nobody knows, and says once that none is known', () => {
  const view = incident({ choices: { target: incident().choices.target!, wait: false } })
  delete (view as { resetsAt?: number }).resetsAt
  mount(view)
  expect([...container.querySelectorAll('button')].map(one => one.textContent)).toEqual(['Continue in Beta', 'Stop', 'Other account…'])
  expect(container.textContent?.split(/No reset time/).length).toBe(2)
})

it('says which limit it was, and that another model may do, before another agent is taken', () => {
  mount(incident({ limit: { window: 'week', model: 'Large' } }))
  expect(container.textContent).toContain('Alpha · work reached its weekly limit for Large.')
  expect(container.textContent).toContain(`Resets at ${clock(RESET)} · Another model may still have room`)
})

it('a billing refusal says what to do, and offers no wait for a reset that is not coming (blind tests sam-26, kenji-18)', () => {
  const view = incident({ cause: 'billing', choices: { target: incident().choices.target!, wait: false } })
  delete (view as { resetsAt?: number }).resetsAt
  mount(view)
  expect(container.textContent).toContain('Alpha · work was refused for its account’s billing or balance.')
  expect(container.textContent).toContain('Add credit to that account, or carry on with another account or agent')
  expect(container.textContent).not.toContain('usage limit')
  expect(container.textContent).not.toContain('reset')
  expect(button('Wait until reset')).toBeUndefined()
  expect(button('Continue in Beta')).toBeDefined()
  expect(button('Stop')).toBeDefined()
})

it('"Continue in B" sends B, with the box as ticked, and says a refusal beside the buttons', async () => {
  const decide = vi.fn(async () => { throw new Error('That account no longer has room.') })
  mount(incident(), decide)
  await act(async () => container.querySelector<HTMLElement>('[data-slot="checkbox"]')!.click())
  await act(async () => button('Continue in Beta')!.click())
  // The target the button names goes with the answer, so the host refuses a stale one rather than pick another.
  expect(decide).toHaveBeenCalledWith({ incidentId: 'incident-1', choice: 'switch', always: true, target: OTHER })
  expect(container.textContent).toContain('That account no longer has room.')
})

it('Wait and Stop name no target', async () => {
  const { decide } = mount(incident())
  await act(async () => button('Stop')!.click())
  expect(decide).toHaveBeenCalledWith({ incidentId: 'incident-1', choice: 'stop', always: false })
})

it('once the limit has reset it offers going on where it is, for this once, with every other place behind the link', async () => {
  vi.setSystemTime(new Date(2026, 10, 11, 17, 0))
  const { decide } = mount(incident({ choices: { ...incident().choices, wait: false, continue: true } }))
  expect(container.textContent).toContain('Alpha · work’s usage limit has reset.')
  expect(container.textContent).toContain(`Reset at ${clock(RESET)}`)
  expect([...container.querySelectorAll('button')].map(one => one.textContent)).toEqual(['Continue', 'Stop', 'Choose another…'])
  expect(container.querySelector('[data-slot="checkbox"]'), 'going on now is never a rule').toBeNull()
  await act(async () => button('Continue')!.click())
  expect(decide).toHaveBeenLastCalledWith({ incidentId: 'incident-1', choice: 'continue', always: false })
  await act(async () => button('Choose another…')!.click())
  expect([...document.querySelectorAll('[role="menuitem"]')].map(row => row.textContent)).toEqual(['Beta', 'Alpha · personal'])
})

it('a box ticked before the reset, or for the question before, is not sent with an answer that shows no box', async () => {
  vi.setSystemTime(new Date(2026, 10, 11, 17, 0))
  const { decide } = mount(incident())
  await act(async () => container.querySelector<HTMLElement>('[data-slot="checkbox"]')!.click())
  mount(incident({ choices: { ...incident().choices, wait: false, continue: true } }), decide)
  await act(async () => button('Stop')!.click())
  expect(decide).toHaveBeenLastCalledWith({ incidentId: 'incident-1', choice: 'stop', always: false })

  mount(incident(), decide)
  await act(async () => container.querySelector<HTMLElement>('[data-slot="checkbox"]')!.click())
  mount(incident({ question: 1 }), decide)
  await act(async () => button('Stop')!.click())
  expect(decide, 'and the answer says which question it is to').toHaveBeenLastCalledWith({ incidentId: 'incident-1', question: 1, choice: 'stop', always: false })
})

it('lists only places that can take the work, each kind under its own heading, and switches to the one picked', async () => {
  const TEAM = runtimeId('runtime-a3')
  const { decide } = mount(incident({ others: [
    { runtime: runtimeId('runtime-c1'), name: 'Gamma', mode: 'handoff', tier: 1, state: 'signedOut' },
    { runtime: runtimeId('runtime-d1'), name: 'Delta', mode: 'handoff', tier: 3 },
    { runtime: runtimeId('runtime-e1'), name: 'Epsilon', mode: 'handoff', tier: 1 },
    // One of its accounts keeps its own conversations: still an account, though it goes on in a new one.
    { runtime: TEAM, name: 'Alpha', account: 'team', mode: 'handoff', tier: 2, state: 'nearlyOut', sameAgent: true },
  ] }))
  // Accounts and agents both: the link names neither alone.
  await act(async () => button('Choose another…')!.click())
  const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  // Signed out and out of room are left out: the answer would only be refused.
  expect(rows.map(row => row.textContent)).toEqual(['Epsilon', 'Alpha · teamNearly out'])
  const headings = [...document.querySelectorAll<HTMLElement>('[data-menu-group]')].map(node => node.textContent)
  expect(headings).toEqual(['Agents', 'Accounts'])
  await act(async () => rows[1]!.click())
  expect(decide).toHaveBeenCalledWith({ incidentId: 'incident-1', choice: 'switch', always: false, target: TEAM })
})

it('names the link for what it lists, and has none when nothing else can take the work', () => {
  mount(incident({ others: [{ runtime: runtimeId('runtime-e1'), name: 'Epsilon', mode: 'handoff', tier: 1 }] }))
  expect(button('Other agent…')).toBeDefined()
  mount(incident({ others: [{ runtime: runtimeId('runtime-a3'), name: 'Alpha', account: 'team', mode: 'sameThread', tier: 1, sameAgent: true }] }))
  expect(button('Other account…')).toBeDefined()
  mount(incident({ others: [{ runtime: runtimeId('runtime-c1'), name: 'Gamma', mode: 'handoff', tier: 1, state: 'signedOut' }] }))
  expect([...container.querySelectorAll('button')].map(one => one.textContent)).toEqual(['Continue in Beta', 'Wait until reset', 'Stop'])
})

it('shows only an ordinary chat that is waiting for an answer', () => {
  for (const view of [incident({ owner: 'lead' }), incident({ owner: 'seat' }), incident({ state: 'waiting-reset' }), incident({ state: 'moved' }), null]) {
    mount(view as CarryOnIncidentView | null)
    expect(container.querySelector('[data-slot="decision-notice"]')).toBeNull()
  }
})

