import { expect, it } from 'vitest'
import { runtimeId, sessionId, sessionKey, type FlowExecution, type GoalView, type SessionSummary, type TeamState, type Worktree } from '@harnessdesk/protocol'

import { laneNames, lanesAwaitingRuns, sessionBranches, tellApart, worktreeRowNames } from './session-branches'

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
  expect(agent('/w/a')).toBe(AGENT)
  expect(agent('/w/main')).toBeNull()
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

const ID = 'session-b090c229-53ea-4c1e-9a77-0c5e2f7d1a10'
const tree = (over: Partial<Worktree> = {}): Worktree => ({ path: `/w/${ID}`, branch: `harnessdesk/${ID}`, head: 'a'.repeat(40), isMain: false, managed: true, ...over })
const inTree = (id: string, title: string | null, createdAt: number, preview: string | null = null): SessionSummary => ({
  ...row(id, title, `harnessdesk/${ID}`), preview, createdAt, cwd: `/w/${ID}`, worktree: { path: `/w/${ID}`, branch: `harnessdesk/${ID}`, state: 'present' },
})
const DECEMBER_12 = new Date(2020, 11, 12, 9, 5).getTime()
const chat = (id: string, title: string | null, preview: string | null = null) => ({ runtime: AGENT, sessionId: sessionId(id), title, preview, createdAt: DECEMBER_12 })

it('names a worktree for the chat it was made for, not the newest chat in it', () => {
  // Newest first, as the list is: the reviewer came last and stands first.
  const both = [inTree('review', 'Look it over', 20), inTree('maker', 'Retry the payment', 10)]
  expect(sessionBranches(both, null).label(`harnessdesk/${ID}`)).toBe('Retry the payment')
  expect(sessionBranches(both, null).place(tree())).toBe('Retry the payment')
  // The host knows who was first where the dates do not say.
  const { place, agent } = sessionBranches(both, null, [tree({ chat: { ...chat('review', 'Look it over'), runtime: runtimeId('other-agent') } })])
  expect(place(tree())).toBe('Look it over')
  expect(agent(`/w/${ID}`)).toBe('other-agent')
})

it('keeps the name when that chat is archived, and follows a rename', () => {
  const trees = [tree({ chat: chat('maker', 'Retry the payment') })]
  expect(sessionBranches([inTree('review', 'Look it over', 20)], null, trees).place(tree())).toBe('Retry the payment')
  expect(sessionBranches([inTree('maker', 'Retry it twice', 10)], null, trees).place(tree())).toBe('Retry it twice')
})

it('says a date and the first words where no title is known, and never an id', () => {
  const place = (known?: Worktree['chat']) => sessionBranches([], null, [tree(known ? { chat: known } : {})]).place(tree())
  expect(place(chat('maker', null, 'why is the cart count wrong'))).toBe('Dec 12, 2020 · Why is the cart count wrong')
  expect(place(chat('maker', null))).toBe('Chat from Dec 12, 2020')
  expect(place()).toBe('Worktree without a chat')
})

it('names a worktree for its archived chat where only the reviewer is listed, in any project', () => {
  const review = { ...inTree('review', 'Look it over', 20), worktree: { path: `/w/${ID}`, branch: `harnessdesk/${ID}`, state: 'present' as const, madeFor: chat('maker', 'Retry the payment') } }
  // No list of worktrees was read: the project is not the open one.
  expect(sessionBranches([review], null).place(tree())).toBe('Retry the payment')
  expect(sessionBranches([review], null).label(`harnessdesk/${ID}`)).toBe('Retry the payment')
  // Listed after all, its row has the newer title.
  expect(sessionBranches([review, inTree('maker', 'Retry it twice', 30)], null).place(tree())).toBe('Retry it twice')
})

it('lets no chat of another project name a worktree or a branch that is called the same', () => {
  const branch = 'harnessdesk/checkout-retry'
  const at = (project: string, title: string): SessionSummary => ({ ...row(title, title, branch), cwd: `/trees/${project}/checkout-retry`,
    repo: { root: `/work/${project}`, worktree: true }, worktree: { path: `/trees/${project}/checkout-retry`, branch, state: 'present' } })
  const site = at('site', 'Rebuild the site')
  expect(sessionBranches([site], null, [], '/work/shop').place({ path: '/trees/shop/checkout-retry', branch })).toBeNull()
  expect(sessionBranches([site], null, [], '/work/shop').label(branch)).toBe(branch)
  expect(sessionBranches([site], sessionKey(AGENT, site.id), [], '/work/shop').focused).toBeNull()
  // Its own project, also when the folder asked about is one of its worktrees.
  const shop = at('shop', 'Retry the payment')
  for (const root of ['/work/shop', '/trees/shop/checkout-retry']) expect(sessionBranches([site, shop], null, [], root).label(branch)).toBe('Retry the payment')
})

it('keeps the chat’s name on a worktree that was moved, found by its branch', () => {
  const branch = 'harnessdesk/checkout-retry', moved = { path: '/work/checkout-retry-moved', branch }
  const at = (project: string, title: string, over: Partial<SessionSummary['worktree']> = {}): SessionSummary => ({ ...row(title, title, branch), cwd: `/trees/${project}/one`,
    repo: { root: `/work/${project}`, worktree: true }, worktree: { path: `/trees/${project}/one`, branch, state: 'present', ...over } })
  const shop = at('shop', 'Retry the payment'), site = at('site', 'Rebuild the site')
  const trees = [tree({ path: '/work/shop', branch: 'main', isMain: true, managed: false }), tree({ ...moved, managed: false })]
  // Asked with the project's folder, or with nothing but the list of its worktrees.
  for (const root of ['/work/shop', null]) {
    const { place, agent } = sessionBranches([site, shop], null, trees, root)
    expect(place(moved)).toBe('Retry the payment')
    expect(agent(moved.path, branch)).toBe(AGENT)
  }
  expect(worktreeRowNames({ history: [site, shop], activeSessionKey: null, worktrees: trees, teams: new Map(), flowExecutions: new Map(), goals: new Map(), runtimes: [], models: [] }, [trees[1]!]).label(trees[1]!)).toBe('Retry the payment')
  // Another project's chat is on a branch called the same, and a chat whose worktree is gone names nothing.
  expect(sessionBranches([site], null, trees, null).place(moved)).toBeNull()
  expect(sessionBranches([at('shop', 'Gone work', { state: 'removed' })], null, trees, null).place(moved)).toBeNull()
  // A folder that is no worktree of the project is not named by a branch it happens to share.
  expect(sessionBranches([shop], null, trees, null).place({ path: '/trees/site/other', branch })).toBeNull()
})

it('tells two deleted chats without a title apart, and by no commit', () => {
  const trees = ['one', 'two', 'three'].map((name) => tree({ path: `/w/session-${name}`, branch: `harnessdesk/${ID.replace('b090', name === 'one' ? 'b091' : name === 'two' ? 'b092' : 'b093')}`,
    chat: { ...chat(name, null), createdAt: name === 'three' ? null : DECEMBER_12 } }))
  const names = worktreeRowNames({ history: [], activeSessionKey: null, worktrees: trees, teams: new Map(), flowExecutions: new Map(), goals: new Map(), runtimes: [], models: [] }, trees)
  const read = trees.map((entry) => [names.label(entry), names.apart.get(entry.path)].filter(Boolean).join(' / '))
  expect(read).toEqual(['Chat from Dec 12, 2020 / b091c229', 'Chat from Dec 12, 2020 / b092c229', 'Untitled chat'])
  expect(read.join(' ')).not.toContain('aaaaaaa')
})

it('leaves a worktree somebody named, and the main checkout, their own names', () => {
  const { place } = sessionBranches([], null, [])
  expect(place({ path: '/w/checkout-retry', branch: 'harnessdesk/checkout-retry' })).toBeNull()
  expect(place({ path: '/w/app', branch: 'main' })).toBeNull()
})

it('tells two chats apart by no id', () => {
  const rows = [
    { label: 'Retry the payment', agent: 'Alpha', branch: `harnessdesk/${ID}` },
    { label: 'Retry the payment', agent: 'Alpha', branch: 'harnessdesk/session-4e1fa7c0-8f0d-4b6a-a2d9-5b7f60c3e211' },
  ]
  expect(tellApart(rows).size).toBe(0)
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
    id, agent: { id: 'implementer', name: 'Implementer', origin: 'built-in' }, seat: { runtime: AGENT, model: 'asked-for' }, ran: { on: [{ model, effort: null }], workedMs: 0 }, openedAt,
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

const facts = (over: Partial<Parameters<typeof worktreeRowNames>[0]>): Parameters<typeof worktreeRowNames>[0] =>
  ({ history: [], activeSessionKey: null, worktrees: [], teams: new Map(), flowExecutions: new Map(), goals: new Map(), runtimes: [], models: [], ...over })

it('keeps the first chat’s name on its worktree when a Team sat a reader there later', () => {
  const made = tree({ chat: chat('maker', 'Retry the payment') })
  const reader = {
    id: 'seat-1', agent: { id: 'reviewer', name: 'Reviewer', origin: 'built-in' }, seat: { runtime: AGENT, model: 'model-r' }, openedAt: 5,
    checkout: { cwd: made.path, project: '/code/app', branch: made.branch, head: null }, session: { runtime: AGENT, sessionId: 'reader' },
  }
  const goals = new Map([['team-1', { members: [reader], pastMembers: [] } as unknown as GoalView]])
  const teams = new Map([['team-1', { name: 'Check the change', intents: [] } as unknown as TeamState]])
  const names = worktreeRowNames(facts({ worktrees: [made], goals, teams }), [made])
  expect(names.label(made)).toBe('Retry the payment')
  expect(names.lane(made)).toBeUndefined()
  // A folder the Team made for that seat is still the Team's: its first chat is the seat.
  const lane = tree({ chat: chat('reader', 'Look it over') })
  expect(worktreeRowNames(facts({ worktrees: [lane], goals, teams }), [lane]).label(lane)).toBe('Check the change · Reviewer')
})

it('puts the short id behind two names that read the same, and behind no other', () => {
  const trees = ['b090c229', '4e1fa7c0', '9a1d0c33'].map((id, at) => tree({
    path: `/w/session-${id}-53ea-4c1e`, branch: `harnessdesk/session-${id}-53ea-4c1e`,
    chat: { ...chat(`c${at}`, at === 2 ? 'Add dark mode' : 'Retry the payment'), createdAt: DECEMBER_12 + at * 3_600_000 },
  }))
  const names = worktreeRowNames(facts({ worktrees: trees }), trees)
  expect(trees.map((entry) => names.apart.get(entry.path))).toEqual(['b090c229', '4e1fa7c0', undefined])
})
