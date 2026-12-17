import { expect, it } from 'vitest'
import { runtimeId, sessionId, sessionKey, type FlowExecution, type GoalView, type SessionSummary, type TeamState } from '@harnessdesk/protocol'

import { laneNames, lanesAwaitingRuns, sessionBranches, tellApart } from './session-branches'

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

it('names a Team’s lane worktrees for the Team and the attempt or seat working in each', () => {
  const lanes = [row('x', null, null), row('y', null, null), row('z', null, null)].map(one => ({ ...one, cwd: `/lanes/${one.id}` }))
  const claim = (id: string) => ({ runtime: AGENT, sessionId: sessionId(id), at: 1 })
  const team = {
    name: 'Compare two fixes',
    intents: [{ id: 1, claim: claim('x') }, { id: 2, claim: claim('y') }, { id: 3, claim: claim('z') }, { id: 4 }],
    nicknames: { [sessionKey(AGENT, 'z')]: 'Reviewer' },
  } as unknown as Pick<TeamState, 'name' | 'intents' | 'nicknames'>
  const execution = {
    goal: 'team-1',
    rounds: [{ n: 1, role: 'build', cards: [1, 2] }, { n: 2, role: 'review', cards: [3] }],
    document: { format: 'agents', flow: { roles: [{ id: 'build', kind: 'agent', isolate: true }, { id: 'review', kind: 'agent' }] } },
  } as unknown as FlowExecution
  const named = laneNames(lanes, new Map([['team-1', team]]), new Map([['run-1', execution]]))
  expect(named.get('/lanes/x')).toEqual({ label: 'Attempt A · Compare two fixes', agent: AGENT, model: null })
  expect(named.get('/lanes/y')?.label).toBe('Attempt B · Compare two fixes')
  // A card outside a round of competitors is called by its seat.
  expect(named.get('/lanes/z')?.label).toBe('Compare two fixes · Reviewer')
  expect(named.size).toBe(3)
})

it('still names the lanes of a finished race, whose cards hold no claim and whose conversations are gone (sam-0374)', () => {
  const seat = (id: string, openedAt: number, model: string, project = '/code/app') => ({
    id, agent: { id: 'implementer', name: 'Implementer', origin: 'built-in' }, seat: { runtime: AGENT, model }, openedAt,
    checkout: { cwd: `/lanes/${id}`, project, branch: `harnessdesk/lane-${id}`, head: null }, session: { runtime: AGENT, sessionId: id },
  })
  const team = { name: 'Compare two fixes', intents: [{ id: 1 }, { id: 2 }] } as unknown as Pick<TeamState, 'name' | 'intents' | 'nicknames'>
  const goals = new Map([['team-1', { members: [], pastMembers: [seat('y', 2, 'model-y'), seat('x', 1, 'model-x'), seat('here', 3, 'model-z', '/lanes/here')] } as unknown as GoalView]])
  const execution = {
    goal: 'team-1', rounds: [{ n: 1, role: 'build', cards: [1, 2] }],
    document: { format: 'agents', flow: { roles: [{ id: 'build', kind: 'agent', isolate: true }] } },
    operations: [{ key: 'a', kind: 'seat', state: 'finished', card: 1, seat: 'x' }, { key: 'b', kind: 'seat', state: 'finished', card: 2, seat: 'y' }],
  } as unknown as FlowExecution
  const teams = new Map([['team-1', team]])
  const named = laneNames([], teams, new Map([['run-1', execution]]), goals)
  expect(named.get('/lanes/x')).toEqual({ label: 'Attempt A · Compare two fixes', agent: AGENT, model: 'model-x' })
  expect(named.get('harnessdesk/lane-y')?.label).toBe('Attempt B · Compare two fixes')
  // A seat in the project's own folder has no lane to name.
  expect(named.has('/lanes/here')).toBe(false)
  // Before the finished run is read, the Team and the seat's agent are known already; the list asks for the rest.
  expect(laneNames([], teams, new Map(), goals).get('/lanes/x')?.label).toBe('Compare two fixes · Implementer')
  // A seat whose folder was never recorded names nothing, and costs the other lanes nothing: this list is drawn in the composer.
  const unplaced = new Map([['team-1', { members: [{ ...seat('z', 0, 'model-x'), checkout: undefined }], pastMembers: [seat('x', 1, 'model-x')] } as unknown as GoalView]])
  expect([...laneNames([], teams, new Map(), unplaced).keys()]).toEqual(['/lanes/x', 'harnessdesk/lane-x'])
  const places = [{ path: '/lanes/x', branch: 'harnessdesk/lane-x' }]
  expect(lanesAwaitingRuns(places, goals, new Map())).toEqual(['team-1'])
  expect(lanesAwaitingRuns(places, goals, new Map([['run-1', execution]]))).toEqual([])
  expect(lanesAwaitingRuns([{ path: '/elsewhere', branch: null }], goals, new Map())).toEqual([])
})
