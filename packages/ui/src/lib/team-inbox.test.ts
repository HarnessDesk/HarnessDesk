import { expect, it, vi } from 'vitest'

import type { FlowExecution, Intent, TeamState } from '@harnessdesk/protocol'

import { teamInboxAction, waitingDecisionOf } from './team-inbox'
import type { InboxEntry } from './inbox'

const entry = (kind: string, target: unknown): InboxEntry => ({
  id: JSON.stringify(['team:waiting', 'goal-1', 'run-1', kind, kind === 'card' ? null : 'codex:thread-1', target]),
  kind: 'team:waiting', tone: 'warning', title: 'A Team', at: 1, read: false, open: 'team:goal-1',
})

it('opens the decision an alert names, and the Team for anything else it waits on', () => {
  const store = { openTeamRoom: vi.fn(), openTeamDecision: vi.fn(), requestTeamFrame: vi.fn() }
  const card = teamInboxAction(entry('card', 3), store)
  expect(card.goLabel).toBe('Open #3')
  card.go!()
  expect(store.openTeamDecision).toHaveBeenCalledWith('goal-1', 3)
  const approval = teamInboxAction(entry('approval', 'approval-1'), store)
  expect(approval.goLabel).toBe('Open the Team')
  approval.go!()
  expect(store.openTeamRoom).toHaveBeenCalledWith('goal-1')
  const stopped = teamInboxAction({ ...entry('run', null), id: JSON.stringify(['team:waiting', 'goal-1', 'run-1', 'run', null, null]) }, store)
  expect(stopped.goLabel).toBe('Review stopped Run')
  stopped.go!()
  expect(store.requestTeamFrame).toHaveBeenCalledWith('goal-1', 'run')
  expect(teamInboxAction({ ...entry('card', 3), open: 'session:codex:thread-1' }, store)).toEqual({})
})

it('finds the decision a Team’s live Needs you row waits on: its Run’s open person step', () => {
  const execution = (state: FlowExecution['state']): FlowExecution => ({
    version: 2, id: 'run-1', goal: 'goal-1', state, reason: null, legacyRun: null, operations: [],
    rounds: [
      { n: 1, role: 'competitor', cards: [1, 2], seats: [], evidence: [], state: 'closed', cause: 'seed' },
      { n: 2, role: 'referee', cards: [3], seats: [], evidence: [], state: 'running', cause: 'after:1:to-referee' },
    ],
    document: { format: 'agents', flow: { version: 2, name: 'Side by side', inputs: [], roles: [
      { id: 'competitor', kind: 'agent', uses: ['implementer'], seats: [], isolate: true, grant: 'edit', independentOf: [] },
      { id: 'referee', kind: 'person', outcomes: ['merged'], review: true },
    ], rules: [], seed: { role: 'competitor', title: 'Start' }, messaging: 'board-only', wait: 240 } },
  })
  const card = (id: number, role: string, state: Intent['state']): Intent => ({ id, title: `Card ${id}`, state, files: [], dependsOn: [], createdAt: 1, updatedAt: 1, role })
  const teams = new Map([['goal-1', { intents: [card(1, 'competitor', 'done'), card(2, 'competitor', 'done'), card(3, 'referee', 'open')] } as unknown as TeamState]])
  expect(waitingDecisionOf('goal-1', { teams, flowExecutions: new Map([['run-1', execution('running')]]) })).toBe(3)
  // A Run that ended waits on nobody, and a Team with no Run read yet has nothing to open.
  expect(waitingDecisionOf('goal-1', { teams, flowExecutions: new Map([['run-1', execution('settled')]]) })).toBeNull()
  expect(waitingDecisionOf('goal-1', { teams, flowExecutions: new Map() })).toBeNull()
  // Nor does one a newer Run continues, whatever it was still asking (#2953).
  const next: FlowExecution = { ...execution('running'), id: 'run-2', continues: 'run-1', rounds: [] }
  expect(waitingDecisionOf('goal-1', { teams, flowExecutions: new Map([['run-1', execution('stalled')], ['run-2', next]]) })).toBeNull()
})
