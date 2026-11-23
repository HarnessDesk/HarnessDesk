import { expect, it, vi } from 'vitest'

import { runtimeId, sessionKey, type CarryOnIncidentView, type WireNotification } from '@harnessdesk/protocol'

import { createSeatCarryOnState } from './seat-carry-on'

const view = (sessionId: string, owner: CarryOnIncidentView['owner'], state: CarryOnIncidentView['state'] = 'asked'): CarryOnIncidentView => ({
  incidentId: `i-${sessionId}`, runtime: runtimeId('codex'), sessionId, owner, state, cause: 'limit',
  from: { runtime: runtimeId('codex'), name: 'Builder' }, openedAt: 1, choices: { wait: false }, others: [], alwaysScope: 'desk',
} as unknown as CarryOnIncidentView)

it('keeps only seat incidents, by session, and drops one the host says is over', async () => {
  const request = vi.fn(async (method: string) => method === 'carryOn/list'
    ? { incidents: [view('a', 'seat'), view('b', 'chat'), view('c', 'lead')] }
    : { incident: view('a', 'seat', 'sending') })
  const seats = createSeatCarryOnState({ request } as never)
  const heard = vi.fn()
  seats.subscribe(heard)
  await seats.refresh()
  expect([...seats.state.keys()]).toEqual([sessionKey('codex', 'a')])

  const changed = (incident: CarryOnIncidentView | null, sessionId: string): WireNotification =>
    ({ method: 'carryOn/changed', params: { incident, key: { runtime: runtimeId('codex'), sessionId } } }) as WireNotification
  seats.changed(changed(view('d', 'chat'), 'd'))
  seats.changed(changed(view('e', 'seat'), 'e'))
  expect([...seats.state.keys()]).toEqual([sessionKey('codex', 'a'), sessionKey('codex', 'e')])
  seats.changed(changed(null, 'e'))
  expect([...seats.state.keys()]).toEqual([sessionKey('codex', 'a')])

  await seats.decide({ incidentId: 'i-a', choice: 'switch', always: false })
  expect(request).toHaveBeenLastCalledWith('carryOn/decide', { incidentId: 'i-a', choice: 'switch', always: false })
  expect(seats.state.get(sessionKey('codex', 'a'))?.state).toBe('sending')
  expect(heard).toHaveBeenCalled()
})

it('keeps a finished move, under the seat that asked, after the host re-keys it and lets it go', () => {
  const seats = createSeatCarryOnState({ request: vi.fn() } as never)
  const at = (runtime: string, sessionId: string, incident: CarryOnIncidentView | null): WireNotification =>
    ({ method: 'carryOn/changed', params: { incident, key: { runtime: runtimeId(runtime), sessionId } } }) as WireNotification
  seats.changed(at('codex', 'a', view('a', 'seat')))
  // A same-thread move: the incident follows the conversation to the other
  // account's runtime, the asking key is let go, then the marker is written
  // and the host lets the incident go too.
  const moved = { ...view('a', 'seat', 'moved'), runtime: runtimeId('codex-2'), mode: 'sameThread' } as CarryOnIncidentView
  seats.changed(at('codex-2', 'a', moved))
  seats.changed(at('codex', 'a', null))
  seats.changed(at('codex-2', 'a', null))
  expect(seats.state.size).toBe(0)
  expect([...seats.moves.values()]).toEqual([{ seat: sessionKey('codex', 'a'), incident: moved }])

  seats.dismissMove('i-a')
  expect(seats.moves.size).toBe(0)
  // A late copy of the same move does not bring a put-away notice back.
  seats.changed(at('codex-2', 'a', moved))
  expect(seats.moves.size).toBe(0)
})
