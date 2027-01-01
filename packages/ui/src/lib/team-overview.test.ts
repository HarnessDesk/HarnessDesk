import { expect, it } from 'vitest'
import { doingLine, teamOverview } from './team-overview'
import { doingLine as sharedDoingLine, teamOverview as sharedOverview } from '@harnessdesk/client/views'

it('keeps the window on the shared overview functions', () => {
  expect(teamOverview).toBe(sharedOverview)
  expect(doingLine).toBe(sharedDoingLine)
})

it('a paused Seat queue has a visible attention row leading to its conversation', async () => {
 const {overviewInput}=await import('../preview/team-overview-fixture')
 const {overviewAttention}=await import('./overview-attention')
 const input=overviewInput('idle')
 const model=teamOverview({...input,seats:input.seats.slice(0,1).map(seat=>({...seat,paused:true}))})
 expect(model.seats[0]).toMatchObject({state:'needs-you',reason:'Queued work is paused'})
 expect(overviewAttention(model)).toMatchObject([{kind:'seat',seat:model.seats[0]!.seat,reason:'Queued work is paused'}])
})

it('takes a Seat’s time from its record, whatever its chat holds, and passes on a running turn’s gaps', async () => {
  const { overviewInput } = await import('../preview/team-overview-fixture')
  const input = overviewInput('done')
  const [first] = input.seats
  const unloaded = teamOverview({ ...input, seats: [{ ...first!, session: null }] }).seats[0]!
  expect(unloaded.durationMs).toBe(12_000)
  expect(teamOverview(input).seats.find(row => row.seat === first!.record.id)!.durationMs).toBe(12_000)
  // No turn of it was kept: the time is not guessed from the chat that happens to be loaded.
  const { ran: _ran, ...old } = first!.record
  expect(teamOverview({ ...input, seats: [{ ...first!, record: old }] }).seats[0]!.durationMs).toBeNull()

  const working = overviewInput('needs-you')
  const began = working.seats[0]!.record.ran!.runningSince!
  const gaps = [{ wentAt: began + 1_000 }]
  const [running, ...rest] = working.seats
  const turns = running!.session!.turns.map(turn => ({ ...turn, connectionGaps: gaps }))
  const row = teamOverview({ ...working, seats: [{ ...running!, session: { ...running!.session!, turns } }, ...rest] })
    .seats.find(one => one.seat === running!.record.id)!
  expect(row.ran?.runningSince).toBe(began)
  expect(row.durationMs).toBeNull()
  expect(row.connectionGaps).toEqual(gaps)
})
