import { beforeEach, expect, it, vi } from 'vitest'

import type {
  GoalView,
  HostMethodName,
  Lane,
  LanePreferences,
  SeatRecord,
  WireNotification,
} from '@harnessdesk/protocol'

import { AppStore } from './store'

const view = (id: string, revision = 1, root = '/repo', activity: GoalView['activity'] = 'working'): GoalView => ({
  goal: {
    id, root, cwd: root, sentence: `Finish ${id}`, state: 'open', revision,
    checkout: 'shared', dependsOn: [], origin: { kind: 'person' }, createdAt: 1,
    updatedAt: revision, receipt: null,
  },
  activity,
  waitingOn: [],
  members: [],
  board: { id, name: `Finish ${id}`, root, updatedAt: revision, members: [], messaging: true, intents: [], channel: [] },
  receipt: null,
  problem: null,
})

const notify = (store: AppStore, message: WireNotification): void => {
  const transport = store.transport as unknown as { handlers: { onNotification(notification: WireNotification): void } }
  transport.handlers.onNotification(message)
}
const changed = (store: AppStore, next: GoalView): void => notify(store, { method: 'goal/changed', params: { view: next } })

let store: AppStore

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
})

it('does not let an old list or lower revision regress a live Goal and refreshes equal activity', async () => {
  let answer!: (rows: GoalView[]) => void
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'goal/list') return new Promise(resolve => { answer = resolve as typeof answer })
    return null
  }) as never)

  const pending = store.loadGoals('/repo')
  changed(store, view('g', 2, '/repo', 'needs-you'))
  answer([view('g', 1)])
  await pending
  expect(store.getSnapshot().goals.get('g')?.goal.revision).toBe(2)
  expect(store.getSnapshot().goals.get('g')?.activity).toBe('needs-you')

  changed(store, view('g', 2, '/repo', 'ready-to-wrap'))
  expect(store.getSnapshot().goals.get('g')?.activity).toBe('ready-to-wrap')
  changed(store, view('g', 1, '/repo', 'working'))
  expect(store.getSnapshot().goals.get('g')?.goal.revision).toBe(2)
  expect(store.getSnapshot().teams.get('g')?.name).toBe('Finish g')
})

it('replaces only the loaded root and keeps known rows on failure', async () => {
  const lists = new Map<string | undefined, GoalView[]>([
    ['/one', [view('one', 1, '/one')]],
    ['/two', [view('two', 1, '/two')]],
  ])
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { root?: string }) => {
    if (method === 'goal/list') return lists.get(params.root) ?? []
    return null
  }) as never)
  await store.loadGoals('/one')
  await store.loadGoals('/two')
  lists.set('/one', [view('one-new', 1, '/one')])
  await store.loadGoals('/one')
  expect([...store.getSnapshot().goals.keys()].sort()).toEqual(['one-new', 'two'])

  vi.mocked(store.transport.request).mockRejectedValueOnce(new Error('Goal storage is unavailable.'))
  await expect(store.loadGoals('/one')).rejects.toThrow('Goal storage is unavailable.')
  expect([...store.getSnapshot().goals.keys()].sort()).toEqual(['one-new', 'two'])
  expect(store.getSnapshot().goalProblem).toBe('Goal storage is unavailable.')
})

it('finishes a desk-wide read across a newer project read and a live Team change', async () => {
  let finish!: (views: GoalView[]) => void
  vi.spyOn(store.transport, 'request')
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce([view('scoped', 1, '/one')])
  const all = store.loadGoals()
  await store.loadGoals('/one')
  changed(store, view('live', 2, '/two', 'needs-you'))
  finish([view('stale', 1, '/one'), view('live', 1, '/two'), view('other', 1, '/three')])
  await all
  expect([...store.getSnapshot().goals.keys()].sort()).toEqual(['live', 'other', 'scoped'])
  expect(store.getSnapshot().goals.get('live')?.activity).toBe('needs-you')
})

it('applies a newer project list when the older desk-wide list lands first', async () => {
  let finishAll!: (views: GoalView[]) => void
  let finishProject!: (views: GoalView[]) => void
  vi.spyOn(store.transport, 'request')
    .mockImplementationOnce(() => new Promise(resolve => { finishAll = resolve }))
    .mockImplementationOnce(() => new Promise(resolve => { finishProject = resolve }))
  const all = store.loadGoals()
  const project = store.loadGoals('/one')
  finishAll([view('stale', 1, '/one'), view('still-here', 1, '/one'), view('other', 1, '/two')])
  await all
  finishProject([view('still-here', 2, '/one')])
  await project
  expect([...store.getSnapshot().goals.keys()].sort()).toEqual(['other', 'still-here'])
  expect(store.getSnapshot().goals.get('still-here')?.goal.revision).toBe(2)
})

it('uses exact Goal and lane requests and refreshes host-owned membership', async () => {
  const created = view('created')
  const seat = { id: 'seat-1', board: 'created' } as SeatRecord
  const prefs: LanePreferences = { start: 30000, width: 20, browserProfile: true }
  const lane = { id: 'lane-1', goal: 'created', seat: null, cwd: '/repo', branch: 'lane', ports: { start: 30000, end: 30019 }, browserProfile: null, state: 'retained', createdAt: 1 } as Lane
  const spy = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
    if (method === 'goal/create') return created
    if (method === 'goal/update' || method === 'goal/read') return created
    if (method === 'goal/seat' || method === 'goal/assign') return seat
    if (method === 'lane/preferences') return prefs
    if (method === 'lane/preferences/set') return params
    if (method === 'lane/list') return [lane]
    if (method === 'lane/release') return { ...lane, state: 'released' }
    return null
  }) as never)

  await store.createGoal({ root: '/repo', sentence: 'Ship it', checkout: 'isolated' })
  await store.updateGoal('created', 1, { sentence: 'Ship this' })
  await store.seatGoal({ goal: 'created', agent: 'builder' })
  await store.assignGoal('created', 3, { runtime: 'codex', sessionId: 's1' })
  await store.releaseGoal('created', 'seat-1')
  await store.loadLanePreferences()
  await store.saveLanePreferences({ start: 31000, width: 10, browserProfile: false })
  await store.releaseLane('lane-1')
  await store.ackGoalMigration()

  expect(spy.mock.calls).toEqual(expect.arrayContaining([
    ['goal/create', { root: '/repo', sentence: 'Ship it', checkout: 'isolated' }],
    ['goal/update', { goal: 'created', revision: 1, sentence: 'Ship this' }],
    ['goal/seat', { goal: 'created', agent: 'builder' }],
    ['goal/assign', { goal: 'created', card: 3, session: { runtime: 'codex', sessionId: 's1' } }],
    ['goal/release', { goal: 'created', seat: 'seat-1' }],
    ['lane/preferences', {}], ['lane/list', {}],
    ['lane/preferences/set', { start: 31000, width: 10, browserProfile: false }],
    ['lane/release', { lane: 'lane-1' }],
    ['goal/migration/ack', {}],
  ]))
  expect(spy.mock.calls.filter(([method]) => method === 'goal/read')).toHaveLength(3)
  expect(store.getSnapshot().lanePreferences).toEqual({ start: 31000, width: 10, browserProfile: false })
  expect(store.getSnapshot().lanes[0]?.state).toBe('released')
})

it('keeps an acknowledged Team, card and seat, and retries only the failed membership read', async () => {
  const team = view('manual')
  const seat = { id: 'seat-1', board: team.goal.id } as SeatRecord
  const updated = { ...view('manual', 2), members: [seat] }
  let reads = 0
  const wire = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'goal/start') return team
    if (method === 'team/add') return { id: 1 }
    if (method === 'goal/seat') return seat
    if (method === 'goal/read') {
      if (++reads <= 2) throw new Error(`Membership read ${reads} failed.`)
      return updated
    }
    throw new Error(`Unexpected request ${method}`)
  }) as never)

  await expect(store.startTeam({ root: '/repo', sentence: 'Manual Team', checkout: 'shared' })).resolves.toBe(team)
  await store.teamAdd(team.goal.id, { title: 'Review the change' })
  await expect(store.seatGoal({ goal: team.goal.id, agent: 'builder' })).resolves.toBe(seat)
  for (const attempt of [1, 2]) {
    await vi.waitFor(() => expect(store.getSnapshot().notices.at(-1)?.message).toContain(`Membership read ${attempt} failed.`))
    const notice = store.getSnapshot().notices.at(-1)!
    expect(notice.level).toBe('warning')
    expect(notice.action?.label).toBe('Refresh Team')
    notice.action!.run()
  }
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('manual')?.members).toEqual([seat]))
  expect(wire.mock.calls).toEqual([
    ['goal/start', { root: '/repo', sentence: 'Manual Team', checkout: 'shared' }],
    ['team/add', { room: 'manual', title: 'Review the change' }],
    ['goal/seat', { goal: 'manual', agent: 'builder' }],
    ...Array.from({ length: 3 }, () => ['goal/read', { goal: 'manual' }]),
  ])
})

it('delivers a committed seat while the Team read is pending, and propagates a refused seating without refreshing', async () => {
  const seat = { id: 'accepted', board: 'team' } as SeatRecord
  let finishRead!: (next: GoalView) => void
  const wire = vi.spyOn(store.transport, 'request')
    .mockResolvedValueOnce(seat)
    .mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve }))
    .mockRejectedValueOnce(new Error('Seat unavailable.'))
  const delivered = vi.fn()
  const seating = store.seatGoal({ goal: 'team', agent: 'builder' }).then(delivered)
  await vi.waitFor(() => expect(delivered).toHaveBeenCalledWith(seat))
  finishRead({ ...view('team'), members: [seat] })
  await seating
  await expect(store.seatGoal({ goal: 'team', agent: 'reviewer' })).rejects.toThrow('Seat unavailable.')
  expect(wire.mock.calls.map(([method]) => method)).toEqual(['goal/seat', 'goal/read', 'goal/seat'])
  expect(store.getSnapshot().notices).toEqual([])
})

it.each(['assign', 'release', 'wrap', 'cite'] as const)('keeps the acknowledged %s result and retries just the failed read', async action => {
  const seat = { id: 'accepted', board: 'team' } as SeatRecord
  const receipt = { id: 'receipt', conversations: { archived: 0, stayed: 1 } }
  const result = action === 'assign' ? seat : action === 'wrap' ? receipt : undefined
  let rejectRead!: (error: Error) => void
  const wire = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === `goal/${action}`) return result ?? null
    if (method === 'goal/read') return new Promise((_resolve, reject) => { rejectRead = reject })
    throw new Error(`Unexpected request ${method}`)
  }) as never)
  const call = {
    assign: () => store.assignGoal('team', 1, { runtime: 'demo', sessionId: 'session-1' }),
    release: () => store.releaseGoal('team', seat.id),
    wrap: () => store.wrapGoal('team', 'reviewed', { summary: 'Review completed', cards: [] }),
    cite: () => store.citeMemory('team', { goal: 'source', receipt: 'receipt', project: '/repo', path: 'brief.md', at: 'a'.repeat(40) }),
  }[action]
  const delivered = vi.fn()
  const pending = call().then(value => { delivered(value); return value })
  await vi.waitFor(() => expect(wire).toHaveBeenCalledWith('goal/read', { goal: 'team' }))
  expect(delivered).not.toHaveBeenCalled()
  rejectRead(new Error('Membership could not be read.'))
  await expect(pending).resolves.toBe(result)
  const notices = store.getSnapshot().notices
  const warning = notices.find(notice => notice.level === 'warning')
  expect(warning?.message).toContain('Membership could not be read.')
  expect(warning?.action?.label).toBe('Refresh Team')
  if (action === 'wrap') expect(notices.filter(notice => notice.message === 'The Team is put away. 1 member conversation stayed.')).toHaveLength(1)
  wire.mockResolvedValueOnce(view('team', 2))
  warning!.action!.run()
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.goal.revision).toBe(2))
  expect(wire.mock.calls.map(([method]) => method)).toEqual([`goal/${action}`, 'goal/read', 'goal/read'])
  wire.mockRejectedValueOnce(new Error('The write was refused.'))
  if (action === 'release') wire.mockResolvedValueOnce(view('team', 2))
  await expect(call()).rejects.toThrow('The write was refused.')
  expect(wire.mock.calls.slice(3).map(([method]) => method)).toEqual(action === 'release' ? ['goal/release', 'goal/read'] : [`goal/${action}`])
})

it('stops a Seat over its own method and reads the Team again, refused or not', async () => {
  const wire = vi.spyOn(store.transport, 'request')
    .mockRejectedValueOnce(new Error('The turn could not be ended.')).mockResolvedValueOnce(view('team', 2))
    .mockResolvedValueOnce(null).mockResolvedValueOnce(view('team', 3))
  await expect(store.stopSeat('team', 'seat-7')).rejects.toThrow('The turn could not be ended.')
  expect(store.getSnapshot().goals.get('team')?.goal.revision).toBe(2)
  await store.stopSeat('team', 'seat-7')
  expect(store.getSnapshot().goals.get('team')?.goal.revision).toBe(3)
  expect(wire.mock.calls.filter(([method]) => method === 'goal/seat/stop')).toEqual(Array(2).fill(['goal/seat/stop', { goal: 'team', seat: 'seat-7' }]))
})

it('refreshes a refused release to find its closed Seat even when no notification arrives', async () => {
  const failed = { ...view('team', 2), retryRelease: { seat: 'closed-7', label: 'Reviewer' }, problem: 'Card storage unavailable.' }
  const wire = vi.spyOn(store.transport, 'request')
    .mockRejectedValueOnce(new Error('The card write was refused.')).mockResolvedValueOnce(failed)
    .mockRejectedValueOnce(new Error('The card write was refused again.')).mockResolvedValueOnce(failed)
    .mockResolvedValueOnce(null).mockResolvedValueOnce(view('team', 3))
  for (const error of ['The card write was refused.', 'The card write was refused again.']) {
    await expect(store.releaseGoal('team', 'closed-7')).rejects.toThrow(error)
    expect(store.getSnapshot().goals.get('team')?.retryRelease).toEqual(failed.retryRelease)
  }
  await store.releaseGoal('team', 'closed-7')
  expect(store.getSnapshot().goals.get('team')?.retryRelease).toBeUndefined()
  expect(wire.mock.calls.filter(([method]) => method === 'goal/release')).toEqual(Array(3).fill(['goal/release', { goal: 'team', seat: 'closed-7' }]))
})

it('keeps newer membership when a previous seat refresh finishes late', async () => {
  const seats = ['first', 'second'].map(id => ({ id, board: 'team' }) as SeatRecord)
  const reads: ((next: GoalView) => void)[] = []
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, { agent }: { agent?: string }) => {
    if (method === 'goal/seat') return seats.find(seat => seat.id === agent)
    if (method === 'goal/read') return new Promise(resolve => reads.push(resolve))
    throw new Error(`Unexpected request ${method}`)
  }) as never)
  const first = store.seatGoal({ goal: 'team', agent: 'first' })
  const second = store.seatGoal({ goal: 'team', agent: 'second' })
  await vi.waitFor(() => expect(reads).toHaveLength(2))
  const latest = { ...view('team'), members: seats }
  reads[1]!(latest)
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.members).toEqual(seats))
  reads[0]!({ ...view('team'), members: [seats[0]!] })
  await Promise.all([first, second])
  expect(store.getSnapshot().goals.get('team')?.members).toEqual(seats)
})

it.each([2, 3])('compares revision %i from the membership read with a live update received while it was pending', async revision => {
  const seat = { id: 'accepted', board: 'team' } as SeatRecord
  let finish!: (view: GoalView) => void
  vi.spyOn(store.transport, 'request')
    .mockResolvedValueOnce(seat)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await store.seatGoal({ goal: 'team', agent: 'builder' })
  changed(store, { ...view('team', 2), members: [seat] })
  finish(view('team', revision))
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.goal.revision).toBe(revision))
  expect(store.getSnapshot().goals.get('team')?.members).toEqual(revision === 2 ? [seat] : [])
})

it.each([
  { name: 'an older request returns a higher revision last', revisions: [3, 2], order: [1, 0] },
  { name: 'a newer request refines the same higher revision', revisions: [3, 3], order: [0, 1] },
])('retains the authoritative membership when $name', async ({ revisions, order }) => {
  const seats = ['first', 'second'].map(id => ({ id, board: 'team' }) as SeatRecord)
  const reads: ((view: GoalView) => void)[] = []
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'goal/seat') return seats[0]
    if (method === 'goal/read') return new Promise(resolve => reads.push(resolve))
    throw new Error(`Unexpected request ${method}`)
  }) as never)
  changed(store, view('team', 1))
  await store.seatGoal({ goal: 'team', agent: 'builder' })
  await store.seatGoal({ goal: 'team', agent: 'reviewer' })
  for (const index of order) {
    reads[index]!({ ...view('team', revisions[index]), members: [seats[index]!] })
    await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.members).toEqual([seats[index]]))
  }
})

it('keeps the first answer from an empty cache when a newer request eventually returns a lower revision', async () => {
  const reads: ((view: GoalView) => void)[] = []
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'goal/seat') return { id: 'accepted', board: 'team' }
    if (method === 'goal/read') return new Promise(resolve => reads.push(resolve))
    throw new Error(`Unexpected request ${method}`)
  }) as never)
  await store.seatGoal({ goal: 'team', agent: 'first' })
  await store.seatGoal({ goal: 'team', agent: 'second' })
  reads[0]!(view('team', 3))
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.goal.revision).toBe(3))
  reads[1]!(view('team', 2))
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(store.getSnapshot().goals.get('team')?.goal.revision).toBe(3)
})

it.each(['response', 'push and response'])('keeps a read mark and the membership read interrupted by its %s', async delivery => {
  const initial = view('team')
  const marked = { ...initial, lastSeenAt: 10 }
  const seat = { id: 'accepted', board: 'team' } as SeatRecord
  let finish!: (next: GoalView) => void
  let seen!: (next: GoalView) => void
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'goal/seat') return seat
    if (method === 'goal/read') return new Promise(resolve => { finish = resolve })
    if (method === 'goal/seen') return new Promise(resolve => { seen = resolve })
    throw new Error(`Unexpected request ${method}`)
  }) as never)
  changed(store, initial)
  await store.seatGoal({ goal: 'team', agent: 'builder' })
  store.markTeamSeen('team')
  if (delivery === 'push and response') changed(store, structuredClone(marked))
  seen(marked)
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.lastSeenAt).toBe(10))
  finish({ ...initial, members: [seat] })
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.members).toEqual([seat]))
  expect(store.getSnapshot().goals.get('team')?.lastSeenAt).toBe(10)
})

it('retains a live board update across a pending membership read at the same revision', async () => {
  const initial = view('team')
  const board = { ...initial.board, name: 'Renamed Team', updatedAt: 2 }
  const seat = { id: 'accepted', board: 'team' } as SeatRecord
  let finish!: (next: GoalView) => void
  vi.spyOn(store.transport, 'request')
    .mockResolvedValueOnce(seat).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  changed(store, initial)
  await store.seatGoal({ goal: 'team', agent: 'builder' })
  const { handlers } = store.transport as unknown as { handlers: { onNotification(notification: WireNotification): void } }
  handlers.onNotification({ method: 'team/changed', params: { state: board } })
  finish({ ...initial, members: [seat] })
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.members).toEqual([seat]))
  expect(store.getSnapshot().teams.get('team')).toEqual(board)
  expect(store.getSnapshot().goals.get('team')?.board).toEqual(board)
})

it.each(['list', 'removed'])('does not restore a Team removed by a %s while its membership read was pending', async removal => {
  const initial = view('team')
  let finish!: (next: GoalView) => void
  vi.spyOn(store.transport, 'request').mockResolvedValueOnce({ id: 'accepted' } as SeatRecord)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValueOnce([])
  changed(store, initial)
  await store.seatGoal({ goal: 'team', agent: 'builder' })
  if (removal === 'list') await store.loadGoals('/repo')
  else {
    const { handlers } = store.transport as unknown as { handlers: { onNotification(notification: WireNotification): void } }
    handlers.onNotification({ method: 'team/removed', params: { room: 'team' } })
  }
  finish(view('team', 3))
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(store.getSnapshot().teams.has('team')).toBe(false)
})

it.each(['/repo', '/other'])('respects the scope of an empty %s list while a first membership read is pending', async root => {
  let finish!: (next: GoalView) => void
  vi.spyOn(store.transport, 'request').mockResolvedValueOnce({ id: 'accepted' } as SeatRecord)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValueOnce([])
  await store.seatGoal({ goal: 'team', agent: 'builder' })
  await store.loadGoals(root)
  finish(view('team', 1, '/repo'))
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(store.getSnapshot().goals.has('team')).toBe(root === '/other')
})

it.each(['point', 'list'] as const)('a higher-revision %s read replaces both the interim board and its membership', async kind => {
  const initial = view('team', 1)
  const interim = { ...initial.board, name: 'Interim board' }
  const fresh = view('team', 2)
  const seat = { id: 'accepted', board: 'team' } as SeatRecord
  let direct!: (v: GoalView) => void
  let list!: (v: GoalView[]) => void
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'goal/seat') return seat
    if (method === 'goal/read') return new Promise(resolve => { direct = resolve })
    if (method === 'goal/list') return new Promise(resolve => { list = resolve })
    throw new Error(`Unexpected request ${method}`)
  }) as never)
  changed(store, initial)
  await store.seatGoal({ goal: 'team', agent: 'builder' })
  const pending = kind === 'list' ? store.loadGoals('/repo') : null
  notify(store, { method: 'team/changed', params: { state: interim } })
  const advanced = { ...fresh, members: [seat], board: { ...fresh.board, name: 'New revision' } }
  if (kind === 'point') direct(advanced)
  else {
    list([advanced])
    await pending
    direct(initial)
  }
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.goal.revision).toBe(2))
  expect(store.getSnapshot().goals.get('team')?.members).toEqual([seat])
  expect(store.getSnapshot().goals.get('team')?.board.name).toBe('New revision')
  expect(store.getSnapshot().teams.get('team')?.name).toBe('New revision')
})

it('an older list omission permits only the point read sent after it', async () => {
  const finish: ((v: GoalView) => void)[] = []
  let list!: (v: GoalView[]) => void
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'goal/seat') return { id: 'seat', board: 'team' }
    if (method === 'goal/read') return new Promise(resolve => finish.push(resolve))
    if (method === 'goal/list') return new Promise(resolve => { list = resolve })
    throw new Error(`Unexpected request ${method}`)
  }) as never)
  changed(store, view('team', 1))
  await store.seatGoal({ goal: 'team', agent: 'first' })
  const pending = store.loadGoals('/repo')
  await store.seatGoal({ goal: 'team', agent: 'second' })
  list([])
  await pending
  finish[0]!(view('team', 5))
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(store.getSnapshot().goals.has('team')).toBe(false)
  finish[1]!(view('team', 3))
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.goal.revision).toBe(3))
})

it('a removed Team disappears from both caches and an already running list cannot bring it back', async () => {
  let finish!: (v: GoalView[]) => void
  vi.spyOn(store.transport, 'request').mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  changed(store, view('team', 1))
  const pending = store.loadGoals('/repo')
  notify(store, { method: 'team/removed', params: { room: 'team' } })
  const absent = () => {
    expect(store.getSnapshot().teams.has('team')).toBe(false)
    expect(store.getSnapshot().goals.has('team')).toBe(false)
  }
  absent()
  finish([view('team', 3), view('other')])
  await pending
  absent()
  expect(store.getSnapshot().goals.has('other')).toBe(true)
  vi.mocked(store.transport.request).mockResolvedValueOnce([view('team', 1)])
  await store.loadGoals('/repo')
  expect(store.getSnapshot().goals.get('team')?.goal.revision).toBe(1)
})

it('a read-mark echo with reordered object keys preserves an outstanding membership read', async () => {
  const initial = view('team', 1)
  const seat = { id: 'accepted', board: 'team' } as SeatRecord
  let finish!: (v: GoalView) => void
  vi.spyOn(store.transport, 'request').mockResolvedValueOnce(seat)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  changed(store, initial)
  await store.seatGoal({ goal: 'team', agent: 'reviewer' })
  const sameBoard = Object.fromEntries(Object.entries(initial.board).reverse()) as GoalView['board']
  changed(store, { ...initial, board: sameBoard, lastSeenAt: 20 })
  finish({ ...initial, members: [seat] })
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.members).toEqual([seat]))
  expect(store.getSnapshot().goals.get('team')?.lastSeenAt).toBe(20)
})

const capture = (sequence: number, epoch = 'host-one') => ({ epoch, sequence })

it.each(['point', 'list', 'push'] as const)('a delayed %s with a higher document revision keeps an independently newer board', async source => {
  const initial = view('team', 1)
  changed(store, { ...initial, captured: capture(1), board: { ...initial.board, captured: capture(2) } } as GoalView)
  const seat = { id: 'accepted', board: 'team' } as SeatRecord
  const older = { ...view('team', 2), captured: capture(3), members: [seat],
    board: { ...initial.board, name: 'One card', captured: capture(4) } }
  const latest = { ...initial.board, name: 'Two cards', captured: capture(5) }
  let finish!: () => void
  let pending: Promise<void> | undefined
  if (source === 'point') {
    vi.spyOn(store.transport, 'request').mockResolvedValueOnce(seat)
      .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(older) }))
    await store.seatGoal({ goal: 'team', agent: 'first' })
  } else if (source === 'list') {
    vi.spyOn(store.transport, 'request').mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([older]) }))
    pending = store.loadGoals('/repo')
  } else finish = () => changed(store, older)
  notify(store, { method: 'team/changed', params: { state: latest } })
  finish()
  await pending
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.goal.revision).toBe(2))
  expect(store.getSnapshot().goals.get('team')).toMatchObject({ board: latest, members: [seat] })
  expect(store.getSnapshot().teams.get('team')).toEqual(latest)
  notify(store, { method: 'team/changed', params: { state: older.board } })
  expect(store.getSnapshot().teams.get('team')).toEqual(latest)
  const newest = { ...older.board, name: 'Three cards', captured: capture(7) }
  changed(store, { ...older, captured: capture(6), board: newest })
  expect(store.getSnapshot().teams.get('team')).toEqual(newest)
})

it('same-revision Goal reads use when the host captured membership independently of request order and board delivery', async () => {
  const initial = view('team', 1)
  changed(store, { ...initial, captured: capture(1), board: { ...initial.board, captured: capture(2) } } as GoalView)
  const seat = { id: 'accepted', board: 'team' } as SeatRecord
  let finish!: (next: GoalView) => void
  vi.spyOn(store.transport, 'request').mockResolvedValueOnce(seat)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await store.seatGoal({ goal: 'team', agent: 'first' })
  const fresh = { ...initial, captured: capture(5), members: [seat],
    board: { ...initial.board, captured: capture(6), name: 'Current board' } }
  const late = { ...initial, captured: capture(3), board: { ...initial.board, captured: capture(4), name: 'Earlier board' } }
  changed(store, late)
  finish(fresh)
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.members).toEqual([seat]))
  changed(store, late)
  expect(store.getSnapshot().goals.get('team')).toMatchObject({ board: fresh.board, members: [seat] })
})

it('a prior connection cannot set the capture epoch while the replacement host restores a lower revision', async () => {
  const initial = { ...view('team', 9), captured: capture(90), lastSeenAt: 80,
    board: { ...view('team', 9).board, captured: capture(91), name: 'Earlier host' } }
  changed(store, initial)
  let finish!: (result: GoalView[]) => void
  vi.spyOn(store.transport, 'request').mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const oldList = store.loadGoals('/repo')
  const transport = store.transport as unknown as { handlers: { onStatus(status: string): void } }
  transport.handlers.onStatus('reconnecting')
  finish([{ ...initial, captured: capture(92) }])
  await oldList
  const fresh = { ...view('team', 1), captured: capture(1, 'restored'), lastSeenAt: 7,
    board: { ...view('team', 1).board, captured: capture(2, 'restored'), name: 'Restored board' } }
  changed(store, fresh)
  notify(store, { method: 'team/changed', params: { state: initial.board } })
  expect(store.getSnapshot().goals.get('team')).toMatchObject({ goal: { revision: 1 }, board: fresh.board, lastSeenAt: 7 })
  expect(store.getSnapshot().teams.get('team')).toEqual(fresh.board)
})

it('keeps a board push in both caches when an older, equal-revision list returns without a point read', async () => {
  const initial = view('team')
  changed(store, initial)
  let finish!: (views: GoalView[]) => void
  vi.spyOn(store.transport, 'request').mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const pending = store.loadGoals('/repo')
  const board = { ...initial.board, name: 'Renamed Team' }
  notify(store, { method: 'team/changed', params: { state: board } })
  expect(store.getSnapshot().goals.get('team')?.board).toBe(board)
  const seat = { id: 'accepted', board: 'team' } as SeatRecord
  finish([{ ...initial, members: [seat] }])
  await pending
  expect(store.getSnapshot().goals.get('team')).toMatchObject({ board, members: [seat] })
  expect(store.getSnapshot().teams.get('team')).toBe(board)
})

it('starts the board order again when an older point read first returns a higher document revision', async () => {
  const first = view('team', 1)
  const next = view('team', 2)
  changed(store, first)
  const reads: ((next: GoalView) => void)[] = []
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'goal/seat') return { id: 'accepted', board: 'team' }
    if (method === 'goal/read') return new Promise(resolve => reads.push(resolve))
    throw new Error(`Unexpected request ${method}`)
  }) as never)
  await store.seatGoal({ goal: 'team', agent: 'first' })
  await store.seatGoal({ goal: 'team', agent: 'second' })
  notify(store, { method: 'team/changed', params: { state: { ...first.board, name: 'Before the revision' } } })
  reads[0]!(next)
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.board).toEqual(next.board))
  const board = { ...next.board, name: 'After the revision' }
  reads[1]!({ ...next, board })
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.board).toEqual(board))
  expect(store.getSnapshot().teams.get('team')).toEqual(board)
})

it('a later read confirms presence even if an older read advances the revision before a list omits the Team', async () => {
  const reads: ((next: GoalView) => void)[] = []
  let list!: (views: GoalView[]) => void
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'goal/seat') return { id: 'accepted', board: 'team' }
    if (method === 'goal/read') return new Promise(resolve => reads.push(resolve))
    if (method === 'goal/list') return new Promise(resolve => { list = resolve })
    throw new Error(`Unexpected request ${method}`)
  }) as never)
  changed(store, view('team', 1))
  await store.seatGoal({ goal: 'team', agent: 'first' })
  const pending = store.loadGoals('/repo')
  await store.seatGoal({ goal: 'team', agent: 'second' })
  reads[1]!(view('team', 2))
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.goal.revision).toBe(2))
  reads[0]!(view('team', 3))
  await vi.waitFor(() => expect(store.getSnapshot().goals.get('team')?.goal.revision).toBe(3))
  list([])
  await pending
  expect(store.getSnapshot().goals.get('team')?.goal.revision).toBe(3)
})

it.each(['/repo', '/other'])('only an omission covering the known Team suppresses a late read error for %s', async root => {
  changed(store, view('team', 1))
  let fail!: (error: Error) => void
  vi.spyOn(store.transport, 'request').mockResolvedValueOnce({ id: 'accepted' } as SeatRecord)
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    .mockResolvedValueOnce([])
  await store.seatGoal({ goal: 'team', agent: 'first' })
  await store.loadGoals(root)
  fail(new Error('Unknown Team'))
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(store.getSnapshot().notices.some(notice => notice.action?.label === 'Refresh Team')).toBe(root === '/other')
})


it('leaves the Team page to acknowledge an opening once', () => {
 changed(store, view('opening'))
 const mark=vi.spyOn(store,'markTeamSeen')
 store.openTeamRoom('opening')
 expect(mark).not.toHaveBeenCalled()
})

it.each([
  { kept: [{ what: 'worktree', names: ['/w/a'], why: 'files that are nowhere else' }, { what: 'branch', names: ['b1', 'b2'], why: 'commits that were not merged' }],
    said: '“Finish team” is put away. 1 worktree and 2 branches stayed.', label: 'Show worktrees' },
  { kept: [{ what: 'branch', names: ['b1'], why: 'commits that were not merged' }], said: '“Finish team” is put away. 1 branch stayed.', label: 'Show what stayed' },
  { kept: [], said: '“Finish team” is put away. No branch or worktree stayed.', label: 'Show receipt' },
])('says once that a Team is put away and what stayed, and leads there: $label', async ({ kept, said, label }) => {
  const receipt = { id: 'receipt', goal: 'team', sentence: 'Finish team', kept, lanes: [], revisions: [{ cwd: '/repo' }], conversations: { archived: 2, stayed: 0 } }
  changed(store, view('team'))
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) =>
    method === 'goal/wrap' ? receipt : method === 'goal/read' ? view('team', 2) : null) as never)
  const worktrees = vi.spyOn(store, 'showWorktrees').mockImplementation(() => {})
  const page = vi.spyOn(store, 'requestTeamFrame').mockImplementation(() => {})

  await store.wrapGoal('team', 'reviewed', { summary: 'Done', cards: [] })

  const notices = store.getSnapshot().notices
  expect(notices.map(notice => notice.message)).toEqual([said])
  expect(notices[0]!.action?.label).toBe(label)
  notices[0]!.action!.run()
  if (label === 'Show worktrees') expect(worktrees).toHaveBeenCalledWith('/repo')
  else expect(page).toHaveBeenCalledWith('team', 'receipt')
})

it('does not say no worktree stayed where a member works in one that is no lane', async () => {
  const receipt = { id: 'receipt', goal: 'team', sentence: 'Finish team', kept: [], lanes: [], revisions: [{ cwd: '/repo' }, { cwd: '/work/own' }] }
  changed(store, view('team'))
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) =>
    method === 'goal/wrap' ? receipt : method === 'goal/read' ? view('team', 2) : null) as never)

  await store.wrapGoal('team', 'reviewed', { summary: 'Done', cards: [] })

  expect(store.getSnapshot().notices.map(notice => notice.message)).toEqual(['“Finish team” is put away.'])
})
