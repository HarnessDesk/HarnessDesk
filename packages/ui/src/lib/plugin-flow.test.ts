import { expect, it } from 'vitest'

import type { FlowPolicy } from '@harnessdesk/protocol'

import { seatChoices, withSeats } from './plugin-flow'

const policy: FlowPolicy = { version: 2, name: 'Write', inputs: [], rules: [], seed: { role: 'writer', title: 'Go' }, messaging: 'board-only', wait: 240,
  roles: [{ id: 'writer', kind: 'agent', uses: ['writer'], seats: [], isolate: false, grant: 'edit', independentOf: [] }] }
const seats = { writer: [{ runtime: 'alpha', model: 'small' }] }

it('takes a change of who sits and refuses a change to a step', () => {
  const sitting = withSeats(policy, seats)
  expect(seatChoices(policy, sitting)).toEqual(seats)
  expect(seatChoices(sitting, { ...sitting, budget: { rounds: 3, withoutProgress: 2 } })).toBeNull()
  expect(seatChoices(policy, { ...policy, roles: [{ ...policy.roles[0]!, grant: 'merge' } as FlowPolicy['roles'][number]] })).toBeNull()
  expect(policy.roles[0]).toMatchObject({ seats: [] })
})
