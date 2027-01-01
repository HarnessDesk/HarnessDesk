import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionKey, type CarryOnIncidentView, type SessionId } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import type { SeatMove } from '../state/seat-carry-on'
import { SeatCarryOnNotices, stuckOf } from './SeatCarryOnNotices'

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

const RUNTIME = runtimeId('runtime-a1')
const OTHER = runtimeId('runtime-b1')
const THIRD = runtimeId('runtime-c1')
const SEAT = sessionKey(RUNTIME, 'seat-1')
// The replacement a same-thread move opened keeps the conversation under the other account's runtime.
const REPLACEMENT = sessionKey(OTHER, 'seat-1')
const SEATS = [{ key: SEAT, name: 'Builder' }, { key: sessionKey(RUNTIME, 'seat-2'), name: 'Reviewer' }, { key: REPLACEMENT, name: 'Builder 2' }]

const incident = (patch: Partial<CarryOnIncidentView> = {}): CarryOnIncidentView => ({
  incidentId: 'incident-1',
  runtime: RUNTIME,
  sessionId: 'seat-1' as SessionId,
  owner: 'seat',
  state: 'asked',
  cause: 'credits',
  from: { name: 'Alpha', account: 'work' },
  openedAt: 1_000,
  choices: { target: { runtime: OTHER, name: 'Beta', mode: 'handoff', tier: 0 }, wait: false },
  others: [{ runtime: THIRD, name: 'Gamma', mode: 'handoff', tier: 1 }],
  alwaysScope: 'desk',
  ...patch,
})

const mount = (incidents: readonly CarryOnIncidentView[], onOpen = vi.fn(), moves: readonly SeatMove[] = []) => {
  const decide = vi.fn(async () => incidents[0]!)
  const dismissMove = vi.fn()
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    seatCarryOn: new Map(incidents.map(one => [sessionKey(one.runtime, one.sessionId), one])),
    seatMoves: new Map(moves.map(one => [one.key, one])),
  } as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, seatCarryOn: { decide, dismissMove } } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><SeatCarryOnNotices seats={SEATS} onOpen={onOpen} /></StoreProvider>))
  return { decide, onOpen, dismissMove }
}

const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === label)

it('asks a stopped seat’s question on Work, naming the seat, and sends the move the person picked', async () => {
  const { decide } = mount([incident()])
  expect(container.textContent).toContain('Builder stopped: Alpha · work reached its usage limit.')
  expect(button('Continue in Beta')).toBeDefined()
  expect(button('Wait until reset'), 'no reset time is known').toBeUndefined()
  await act(async () => { button('Continue in Beta')!.click() })
  // The runtime the button named goes with the answer, so the host moves to the one the person saw.
  expect(decide).toHaveBeenCalledWith({ incidentId: 'incident-1', choice: 'switch', target: OTHER, always: false })
})

it('offers the other agents behind one link', async () => {
  mount([incident()])
  expect(button('Other agent…')).toBeDefined()
})

it('says where a moved seat went, opens the conversation it continued in, and can be put away', async () => {
  const handoff = incident({ state: 'moved', to: { name: 'Beta', account: 'personal' }, mode: 'handoff', link: { runtime: OTHER, sessionId: 'thread-9' as SessionId } })
  const { onOpen, dismissMove } = mount([], undefined, [{ key: 'incident-1#0', seat: SEAT, incident: handoff }])
  expect(container.textContent).toContain('Builder moved to Beta · personal')
  expect(container.textContent).toContain('A new conversation took the task')
  expect(button('Continue in Beta')).toBeUndefined()
  await act(async () => { button('Open conversation')!.click() })
  expect(onOpen).toHaveBeenCalledWith(sessionKey(OTHER, 'thread-9'))
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!.click() })
  expect(dismissMove).toHaveBeenCalledWith('incident-1#0')
})

it('names the seat that asked after a same-thread move, though the incident now follows its replacement', async () => {
  // The host re-keys a same-thread move to the conversation it continued in and links nothing.
  const moved = incident({ state: 'moved', runtime: OTHER, to: { name: 'Alpha', account: 'personal' }, mode: 'sameThread' })
  const { onOpen } = mount([moved], undefined, [{ key: 'incident-1#0', seat: SEAT, incident: moved }])
  expect(container.textContent).toContain('Builder moved to Alpha · personal')
  expect(container.textContent).not.toContain('Builder 2 moved')
  expect(container.textContent).toContain('Same conversation, same task.')
  await act(async () => { button('Open conversation')!.click() })
  expect(onOpen).toHaveBeenCalledWith(REPLACEMENT)
})

it('keeps a moved seat’s notice after the host lets the incident go', () => {
  mount([], undefined, [{ key: 'incident-1#0', seat: SEAT, incident: incident({ state: 'moved', to: { name: 'Beta' }, mode: 'handoff' }) }])
  expect(container.textContent).toContain('Builder moved to Beta')
})

it('shows nothing for a seat whose incident is not asking or moved, or that is not in this Team', () => {
  mount([incident({ state: 'sending' }), incident({ incidentId: 'elsewhere', sessionId: 'seat-9' as SessionId })])
  expect(container.innerHTML).toBe('')
})

it('gives the Agents table a reason and a time only while the move is asked', () => {
  expect(stuckOf(incident())).toEqual({ reason: 'Alpha · work reached its usage limit', since: 1_000 })
  // A billing refusal is said as billing, as the card says it (blind tests sam-26, kenji-18).
  expect(stuckOf(incident({ cause: 'billing' }))?.reason).toBe('Alpha · work was refused for its account’s billing or balance')
  expect(stuckOf(incident({ state: 'moved' }))).toBeNull()
  expect(stuckOf(undefined)).toBeNull()
})
