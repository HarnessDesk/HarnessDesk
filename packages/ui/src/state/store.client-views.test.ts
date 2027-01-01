import { expect, it } from 'vitest'
import type { GoalView, SeatId, WireNotification } from '@harnessdesk/protocol'
import { AppStore } from './store'

it('keeps host activity by Team and conversation, replaces it, and drops removed Teams', () => {
  const store = new AppStore('ws://localhost:0/')
  const emit = (notification: WireNotification) => (store.transport as unknown as {
    handlers: { onNotification(notification: WireNotification): void }
  }).handlers.onNotification(notification)
  const activity = { goal: 'team', seat: 'agent:alpha', role: 'writer', card: 1, state: 'working' as const,
    doing: { kind: 'tool' as const, tool: 'Read', target: 'src/demo.ts' }, since: 100 }
  emit({ method: 'seat/activity', params: activity })
  expect([...store.getSnapshot().seatActivities.values()]).toEqual([activity])
  emit({ method: 'seat/activity', params: { ...activity, state: 'idle', doing: null } })
  emit({ method: 'seat/activity', params: { ...activity, goal: 'other' } })
  emit({ method: 'team/removed', params: { room: 'team' } })
  expect([...store.getSnapshot().seatActivities.values()]).toEqual([{ ...activity, goal: 'other' }])
})

it('keeps what a Seat now ran on as it is told, on the Team it already holds', () => {
  const store = new AppStore('ws://localhost:0/')
  const emit = (notification: WireNotification) => (store.transport as unknown as {
    handlers: { onNotification(notification: WireNotification): void }
  }).handlers.onNotification(notification)
  const seat = { id: 'seat-1', seatLabel: 'Alpha · Quick' }
  const other = { id: 'seat-2', seatLabel: 'Alpha · Quick' }
  const goal = { goal: { id: 'team' }, members: [seat, other], pastMembers: [] } as unknown as GoalView
  ;(store.getSnapshot().goals as Map<string, GoalView>).set('team', goal)
  const ran = { on: [{ model: 'Thorough', effort: null }], workedMs: 0, runningSince: 100 }
  emit({ method: 'seat/ran', params: { goal: 'team', seat: 'seat-1' as SeatId, ran } })
  expect(store.getSnapshot().goals.get('team')!.members).toEqual([{ ...seat, ran }, other])
})
