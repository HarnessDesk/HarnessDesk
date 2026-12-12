import { expect, it } from 'vitest'
import type { FlowExecution } from '@harnessdesk/protocol'
import { runFixture } from '../preview/run-view-fixture'
import { reviewRound } from './team-run-facts'

const loopRun = (budget: number, final?: 'person' | 'repair'): FlowExecution => {
  const { execution } = runFixture()
  if (execution.document.format !== 'agents') throw new Error('Expected an agents Flow')
  const flow = execution.document.flow
  return { ...execution,
    document: { format: 'agents', flow: { ...flow,
      roles: [
        ...flow.roles.filter(role => role.id === 'writer' || role.id === 'reviewer' || role.id === final),
        ...(final === 'repair' ? [{ id: 'repair', kind: 'agent' as const, uses: ['writer'], seats: [], isolate: false, grant: 'edit' as const, independentOf: [] }] : []),
      ],
      rules: [
        { id: 'review', on: 'writer', then: { role: 'reviewer', title: 'Review' } },
        { id: 'again', on: 'reviewer', when: { any: ['request-changes'] }, then: { role: 'writer', title: 'Revise' } },
        ...(final ? [{ id: 'finish', on: 'reviewer', when: { every: ['approve'] }, then: { role: final, title: 'Finish' } }] : []),
      ],
    } },
    findings: { ...execution.findings!, budget: { rounds: budget, withoutProgress: 2 } },
    rounds: Array.from({ length: budget }, (_, i) => ({ n: i + 1, role: i % 2 ? 'reviewer' : 'writer', cards: [i + 1], seats: [], evidence: [], cause: i ? 'rule' : 'seed', state: 'closed' as const })),
  }
}

it('counts two complete write/review pairs in a five-step budget', () => {
  expect(reviewRound(loopRun(5), null)).toEqual({ now: 2, of: 2 })
})

it('counts all three write/review pairs in a six-step budget', () => {
  const execution = loopRun(6)
  expect(reviewRound(execution, null, 4)).toEqual({ now: 2, of: 3 })
  expect(reviewRound(execution, null)).toEqual({ now: 3, of: 3 })
})

it.each(['person', 'repair'] as const)('reserves a final step when the loop leads to a terminal %s', final => {
  const execution = loopRun(6, final)
  expect(reviewRound(execution, null)).toEqual({ now: 2, of: 2 })
  expect(reviewRound(execution, 5)).toEqual({ now: 2, of: 2 })
})

it('does not reserve a step for a final role the loop cannot reach', () => {
  const execution = loopRun(6, 'person')
  if (execution.document.format !== 'agents') throw new Error('Expected an agents Flow')
  const flow = execution.document.flow
  const disconnected = { ...execution, document: { format: 'agents' as const, flow: { ...flow,
    rules: flow.rules.filter(rule => rule.id !== 'finish'),
  } } }
  expect(reviewRound(disconnected, null)).toEqual({ now: 3, of: 3 })
})

it('counts a writer that routes back to itself one round per engine round (#2534)', () => {
  const execution = loopRun(6)
  if (execution.document.format !== 'agents') throw new Error('Expected an agents Flow')
  const flow = execution.document.flow
  const selfLoop: FlowExecution = { ...execution,
    document: { format: 'agents', flow: { ...flow,
      roles: flow.roles.filter(role => role.id === 'writer'),
      rules: [{ id: 'again', on: 'writer', then: { role: 'writer', title: 'Again' } }],
    } },
    rounds: execution.rounds.map(round => ({ ...round, role: 'writer' })),
  }
  expect(reviewRound(selfLoop, null, 3)).toEqual({ now: 3, of: 6 })
  expect(reviewRound(selfLoop, null)).toEqual({ now: 6, of: 6 })
})
