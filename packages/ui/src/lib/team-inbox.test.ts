import { expect, it, vi } from 'vitest'

import { teamInboxAction } from './team-inbox'
import type { InboxEntry } from './inbox'

const entry = (kind: string, target: unknown): InboxEntry => ({
  id: JSON.stringify(['team:waiting', 'goal-1', 'run-1', kind, kind === 'card' ? null : 'codex:thread-1', target]),
  kind: 'team:waiting', tone: 'warning', title: 'A Team', at: 1, read: false, open: 'team:goal-1',
})

it('opens the decision an alert names, and the Team for anything else it waits on', () => {
  const store = { openTeamRoom: vi.fn(), openTeamDecision: vi.fn() }
  const card = teamInboxAction(entry('card', 3), store)
  expect(card.goLabel).toBe('Open #3')
  card.go!()
  expect(store.openTeamDecision).toHaveBeenCalledWith('goal-1', 3)
  const approval = teamInboxAction(entry('approval', 'approval-1'), store)
  expect(approval.goLabel).toBe('Open the Team')
  approval.go!()
  expect(store.openTeamRoom).toHaveBeenCalledWith('goal-1')
  expect(teamInboxAction({ ...entry('card', 3), open: 'session:codex:thread-1' }, store)).toEqual({})
})
