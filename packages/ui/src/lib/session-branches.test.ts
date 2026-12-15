import { expect, it } from 'vitest'
import { runtimeId, sessionId, sessionKey, type SessionSummary } from '@harnessdesk/protocol'

import { sessionBranches, tellApart } from './session-branches'

const AGENT = runtimeId('sample-agent')
const row = (id: string, title: string | null, branch: string | null, state: 'present' | 'removed' | 'kept' = 'present'): SessionSummary => ({
  id: sessionId(id), runtime: AGENT, title, preview: null, cwd: `/w/${id}`, status: { type: 'idle' }, createdAt: 1, updatedAt: 1,
  ...(branch ? { worktree: { path: `/w/${id}`, branch, state } } : {}),
})

const history = [
  row('a', 'Fix the parser', 'harnessdesk/session-aaa'),
  row('b', 'Add dark mode', 'harnessdesk/session-bbb'),
  row('c', 'Gone work', 'harnessdesk/session-ccc', 'removed'),
  row('d', 'No worktree', null),
]

it('labels a session branch with its conversation, and any other branch with itself', () => {
  const { label } = sessionBranches(history, null)
  expect(label('harnessdesk/session-aaa')).toBe('Fix the parser')
  expect(label('harnessdesk/session-bbb')).toBe('Add dark mode')
  expect(label('main')).toBe('main')
  // A removed worktree's branch is no longer that conversation's to name.
  expect(label('harnessdesk/session-ccc')).toBe('harnessdesk/session-ccc')
})

it('finds the focused conversation\'s branch, or nothing', () => {
  expect(sessionBranches(history, sessionKey(AGENT, 'b')).focused).toBe('harnessdesk/session-bbb')
  expect(sessionBranches(history, sessionKey(AGENT, 'd')).focused).toBeNull()
  expect(sessionBranches(history, null).focused).toBeNull()
})

it('names the agent a session branch was for', () => {
  const { agent } = sessionBranches(history, null)
  expect(agent('harnessdesk/session-aaa')).toBe(AGENT)
  expect(agent('main')).toBeNull()
})

// Three worktrees of one race read the same in the picker.
it('tells apart rows that read the same: by agent, else by the branch’s end', () => {
  const race = [
    { label: 'Read the README', agent: 'Alpha', branch: 'harnessdesk/readme-alpha' },
    { label: 'Read the README', agent: 'Beta', branch: 'harnessdesk/readme-beta' },
    { label: 'Fix the parser', agent: 'Alpha', branch: 'harnessdesk/parser' },
  ]
  const byAgent = tellApart(race)
  expect(byAgent.get(race[0]!)).toBe('Alpha')
  expect(byAgent.get(race[1]!)).toBe('Beta')
  // A label of its own needs nothing.
  expect(byAgent.has(race[2]!)).toBe(false)

  const sameAgent = [
    { label: 'Read the README', agent: 'Alpha', branch: 'harnessdesk/readme-1' },
    { label: 'Read the README', agent: 'Alpha', branch: 'harnessdesk/readme-2' },
  ]
  const byBranch = tellApart(sameAgent)
  expect([byBranch.get(sameAgent[0]!), byBranch.get(sameAgent[1]!)]).toEqual(['readme-1', 'readme-2'])
})
