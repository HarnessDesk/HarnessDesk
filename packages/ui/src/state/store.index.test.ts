import { beforeEach, expect, it, vi } from 'vitest'
import {
  NO_CAPABILITIES, canonicalTranscriptBody, runtimeId, sessionId, sessionKey, sessionIndexCursorOf, turnId,
  type AgentEvent, type HostMethodName, type Session, type SessionSummary, type WireNotification,
} from '@harnessdesk/protocol'
import { transcriptFingerprint } from './transcript-fingerprint'
import { AppStore } from './store'
import type { TransportEvents } from '../lib/transport'

const runtime = runtimeId('agent')
const row = (id: string, patch: Partial<SessionSummary> = {}): SessionSummary => ({
  runtime, id: sessionId(id), title: id, cwd: '/repo', preview: null,
  status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 2, ...patch,
})
const session = (id: string): Session => ({
  ...row(id), status: { type: 'idle' }, turns: [], itemsLoaded: true,
})
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => { resolve = yes })
  return { promise, resolve }
}
let store: AppStore
let request: ReturnType<typeof vi.spyOn>
const handlers = () => (store.transport as unknown as { handlers: TransportEvents }).handlers
const change = (upserted: readonly SessionSummary[] = [], removed: readonly { runtime: typeof runtime; id: ReturnType<typeof sessionId> }[] = [], firstPageCursor?: string | null) =>
  handlers().onNotification({ method: 'session/indexChanged', params: { upserted, removed, ...(firstPageCursor === undefined ? {} : { firstPageCursor }) } } as WireNotification)
const ids = () => store.getSnapshot().history.map((entry) => entry.id)
const lists = () => request.mock.calls.filter(([method]: readonly unknown[]) => method === 'session/index' || method === 'session/list')

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) =>
    method === 'session/index' ? { data: [], nextCursor: null } : null) as never)
})

it('loads one 50-row index page before any runtime is selected', async () => {
  request.mockResolvedValue({ data: [row('first')], nextCursor: 'next' })
  await store.loadHistory({ reset: true })
  expect(lists()).toEqual([['session/index', { pageSize: 50 }]])
  expect(ids()).toEqual(['first'])
  expect(store.getSnapshot().historyCursor).toBe('next')
})

it('patches and removes indexed rows without a list request', () => {
  change([row('one'), row('two')])
  change([row('one', { title: 'Renamed', updatedAt: 3 })], [{ runtime, id: sessionId('two') }])
  expect(ids()).toEqual(['one'])
  expect(store.getSnapshot().historyIdentity[0]?.title).toBe('Renamed')
  change([row('one', { archived: true })])
  expect(ids()).toEqual([])
  change([row('one', { archived: false })])
  expect(ids()).toEqual(['one'])
  expect(lists()).toHaveLength(0)
})

it('replays newer row changes over a stale pending page', async () => {
  const page = deferred<{ data: readonly SessionSummary[]; nextCursor: string | null }>()
  request.mockImplementation((() => page.promise) as never)
  const loading = store.loadHistory({ reset: true })
  change([row('renamed', { title: 'New title', updatedAt: 9 }), row('archived', { archived: true }), row('new')],
    [{ runtime, id: sessionId('deleted') }])
  page.resolve({ data: [row('renamed'), row('archived'), row('deleted')], nextCursor: 'next' })
  await loading
  expect(ids()).toEqual(['renamed', 'new'])
  expect(store.getSnapshot().history[0]?.title).toBe('New title')
})

it('continues the index cursor and deduplicates overlapping pages', async () => {
  request.mockResolvedValueOnce({ data: [row('one')], nextCursor: 'next' })
    .mockResolvedValueOnce({ data: [row('one'), row('two')], nextCursor: null })
  await store.loadHistory({ reset: true })
  await store.loadHistory()
  expect(lists()).toEqual([['session/index', { pageSize: 50 }], ['session/index', { pageSize: 50, cursor: 'next' }]])
  expect(ids()).toEqual(['one', 'two'])
})

it('restores loaded identity and its cursor locally when search is cleared', async () => {
  request.mockResolvedValueOnce({ data: [row('desk')], nextCursor: 'next' })
  await store.loadHistory({ reset: true })
  await store.selectRuntime(runtime)
  request.mockClear()
  const searching = deferred<{ data: readonly SessionSummary[]; nextCursor: null }>()
  request.mockImplementation(((method: HostMethodName) => method === 'session/search' ? searching.promise : Promise.resolve(null)) as never)
  handlers().onNotification({ method: 'runtime/added', params: { info: {
    id: runtime, name: 'Agent', capabilities: { searchHistory: true }, presentation: { name: 'Agent' },
  } } } as unknown as WireNotification)
  const pending = store.searchHistory('needle')
  change([row('later')])
  await store.searchHistory('')
  searching.resolve({ data: [row('stale-search')], nextCursor: null })
  await pending
  expect(ids()).toEqual(['desk', 'later'])
  expect(store.getSnapshot().historyCursor).toBe('next')
  expect(lists()).toHaveLength(0)
})

it('refreshes runtime metadata without reloading the sidebar', async () => {
  await store.selectRuntime(runtime)
  request.mockClear()
  request.mockImplementation((async (method: HostMethodName) => method === 'runtime/health' ? { state: 'ready' } : []) as never)
  await store.refreshRuntime()
  expect(lists()).toHaveLength(0)
})

it('searches an indexed rename instead of a stale live runtime title', async () => {
  Object.assign(store.getSnapshot(), { activeRuntime: runtime, runtimes: [{
    id: runtime, capabilities: { searchHistory: false }, presentation: { name: 'Agent' },
  }] })
  change([row('renamed', { title: 'Chosen conversation name' })])
  handlers().onEvent(runtime, { type: 'session/started', session: { ...session('renamed'), title: 'Stale runtime title' } })

  await store.searchHistory('Chosen conversation')
  expect(ids()).toEqual(['renamed'])
  await store.searchHistory('Stale runtime')
  expect(ids()).toEqual([])
  expect(request.mock.calls.some(([method]: readonly unknown[]) => method === 'session/search')).toBe(false)
})

it('creates and forks with returned rows without a list request', async () => {
  await store.selectRuntime(runtime)
  request.mockClear()
  request.mockImplementation((async (method: HostMethodName) => {
    if (method === 'session/create') return session('new')
    if (method === 'runtime/sessionDefaults') return []
    if (method === 'session/fork') return session('fork')
    return null
  }) as never)
  await store.newSession({ cwd: '/repo', runtime })
  await store.forkSession(sessionKey(runtime, sessionId('new')))
  expect(ids()).toEqual(['fork', 'new'])
  expect(lists()).toHaveLength(0)
})

it('archives a project with one request per row and no reload', async () => {
  const rows = [row('one'), row('two')]
  change(rows)
  request.mockClear()
  await store.archiveSessions(rows)
  expect(ids()).toEqual([])
  expect(request.mock.calls.map(([method]: readonly unknown[]) => method)).toEqual(['session/archive', 'session/archive'])
  // It says what went and where, with the way back for all of them at once.
  const said = store.getSnapshot().notices.at(-1)!
  expect([said.message, said.place?.text, said.place?.label, said.action?.label]).toEqual(['Archived 2 sessions.', 'They are in', 'Settings › Archive', 'Undo'])
  request.mockClear()
  said.action!.run()
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
  expect(request.mock.calls.map(([, params]: readonly unknown[]) => params)).toEqual(rows.map(({ runtime, id }) => ({ runtime, sessionId: id, archived: false })))
})

it('says how many of a project could not be archived, and undoes only those that were', async () => {
  const rows = ['one', 'two', 'three', 'four', 'five', 'six'].map(id => row(id))
  change(rows)
  let running = 0, most = 0
  request.mockImplementation((async (method: HostMethodName, params: { sessionId: string }) => {
    if (method !== 'session/archive') return null
    most = Math.max(most, ++running)
    await new Promise(resolve => setTimeout(resolve, 1))
    running--
    if (params.sessionId === 'two') throw new Error('busy')
    return params.sessionId === 'three' ? { warning: 'kept' } : null
  }) as never)
  await store.archiveSessions(rows)
  expect(ids()).toEqual(['two'])
  expect(most).toBe(4)
  expect(store.getSnapshot().notices.map(notice => notice.message).slice(-1)).toEqual(['Archived 5 sessions. 1 could not be archived. 1 worktree stayed for review.'])
})

it.each([false, true])('names the unreadable archive in the project archive notice (partial success: %s)', async (partial) => {
  const rows = [row('one'), row('two')]
  change(rows)
  const message = 'HarnessDesk could not read archive.json.'
  request.mockImplementation((async (method: HostMethodName, params: { sessionId: string }) => {
    if (method === 'session/archive' && (!partial || params.sessionId === 'two')) {
      throw Object.assign(new Error(message), { code: 'homeFileUnreadable' })
    }
    return null
  }) as never)
  await store.archiveSessions(rows)
  expect(ids()).toEqual(partial ? ['two'] : ['one', 'two'])
  const notice = store.getSnapshot().notices.at(-1)
  expect(notice?.message).toContain(message)
  expect(notice?.action?.label).toBe(partial ? 'Undo' : undefined)
})

it('archives, unarchives, renames and deletes with only their action request', async () => {
  change([row('one')])
  await store.renameSession('New title', sessionKey(runtime, sessionId('one')))
  expect(store.getSnapshot().history[0]?.title).toBe('New title')
  await store.archiveSession(sessionId('one'), runtime)
  expect(ids()).toEqual([])
  request.mockImplementation((async (method: HostMethodName) => {
    if (method === 'session/archive') change([row('one', { archived: false })])
    return { disposition: 'removed', removed: 1 }
  }) as never)
  await store.unarchiveSession(sessionId('one'), runtime)
  expect(ids()).toEqual(['one'])
  await store.deleteSession(sessionId('one'), runtime)
  expect(ids()).toEqual([])
  expect(request.mock.calls.map(([method]: readonly unknown[]) => method)).toEqual(['session/setTitle', 'session/archive', 'session/archive', 'session/delete'])
})

it('keeps the newest accepted rename when an older reply comes last', async () => {
  const id = sessionId('one')
  const key = sessionKey(runtime, id)
  const firstReply = deferred<null>()
  const secondReply = deferred<null>()
  change([row(id)])
  handlers().onEvent(runtime, { type: 'session/started', session: session(id) })
  request.mockImplementation(((method: HostMethodName, params: { title?: string }) =>
    method === 'session/setTitle' ? (params.title === 'First' ? firstReply.promise : secondReply.promise) : Promise.resolve(null)) as never)

  const first = store.renameSession('First', key)
  const second = store.renameSession('Second', key)
  change([row(id, { title: 'Second' })])
  secondReply.resolve(null)
  await second
  firstReply.resolve(null)
  await first

  expect(store.getSnapshot().sessions.get(key)?.title).toBe('Second')
  expect(store.getSnapshot().historyIdentity[0]?.title).toBe('Second')
  expect(store.getSnapshot().history[0]?.title).toBe('Second')
})

it('keeps an accepted rename if the newer rename was refused', async () => {
  const key = sessionKey(runtime, sessionId('one'))
  const firstReply = deferred<null>()
  change([row('one')])
  request.mockImplementation(((method: HostMethodName, params: { title?: string }) => {
    if (method !== 'session/setTitle') return Promise.resolve(null)
    return params.title === 'First' ? firstReply.promise : Promise.reject(new Error('The rename was refused.'))
  }) as never)

  const first = store.renameSession('First', key)
  await store.renameSession('Second', key)
  firstReply.resolve(null)
  await first

  expect(store.getSnapshot().history[0]?.title).toBe('First')
  expect(store.getSnapshot().notices.at(-1)?.message).toBe('The rename was refused.')
})

it('says where an archived conversation went, with Undo and a link there (round 19, G14)', async () => {
  change([row('one')])
  await store.archiveSession(sessionId('one'), runtime, 'Greeting test')
  const notice = store.getSnapshot().notices.at(-1)!
  expect(notice.message).toBe('Archived "Greeting test".')
  expect(notice.action?.label).toBe('Undo')
  expect(`${notice.place?.text} ${notice.place?.label}`).toBe('It is in Settings › Archive')
  // Keyed to the conversation: archive, Undo, archive again replaces its toast; another conversation gets its own.
  expect(notice.subject).toBe(`archived:${sessionKey(runtime, sessionId('one'))}`)
  const open = vi.spyOn(store, 'openDestination').mockImplementation(() => {})
  notice.place!.run()
  expect(open).toHaveBeenCalledWith({ kind: 'settings', route: { kind: 'section', section: 'archive', focus: null } })
})

it('says where a worktree stands that could not be put back, and opens it there', async () => {
  const folder = '/desk/worktrees/repo/.hd-checking-0123456789abcdef-one', opens = () => {
    const { action } = store.getSnapshot().notices.at(-1)!
    expect(action?.label).toBe('Open folder')
    request.mockClear(); action!.run()
    expect(request).toHaveBeenCalledWith('session/revealWorktree', { runtime, sessionId: 'one' })
  }
  const said = `The folder could not be put back at /desk/worktrees/repo/one: Something else stands there now. All its files are in ${folder}.`
  let known: unknown[] = []
  request.mockImplementation((async (method: HostMethodName, params: { archived?: boolean }) => {
    if (method === 'session/worktreesAside') return known
    if (method === 'session/archive' && !params.archived) throw Object.assign(new Error(said), { code: 'worktreeAside' })
    return method === 'session/archive' ? { warning: said, aside: folder } : null
  }) as never)
  change([row('one'), row('two')])
  await store.archiveSession(sessionId('one'), runtime, 'Greeting test')
  expect(store.getSnapshot().notices.at(-1)!.message).toContain(folder)
  opens()
  // Restore says it instead of a success.
  expect(await store.unarchiveSession(sessionId('one'), runtime)).toBe(false)
  expect(store.getSnapshot().notices.at(-1)).toMatchObject({ level: 'error', message: expect.stringContaining(folder) })
  opens()
  await store.archiveSessions([row('one')])
  expect(store.getSnapshot().notices.at(-1)).toMatchObject({ level: 'warning', message: said })
  // And a window that connects after the start is told once.
  known = [{ runtime, sessionId: 'one', title: 'Greeting test', path: '/desk/worktrees/repo/one', folder }]
  handlers().onStatus('open')
  await vi.waitFor(() => expect(store.getSnapshot().notices.at(-1)!.message).toBe(`The worktree of “Greeting test” could not be put back at /desk/worktrees/repo/one, because something else stands there. All its files are in ${folder}.`))
  opens()
  const count = store.getSnapshot().notices.length
  handlers().onStatus('reconnecting'); handlers().onStatus('open')
  await vi.waitFor(() => expect(request.mock.calls.some(([method]: readonly unknown[]) => method === 'session/worktreesAside')).toBe(true))
  await Promise.resolve()
  expect(store.getSnapshot().notices.filter(notice => notice.message.startsWith('The worktree of')).length).toBe(1)
  expect(count).toBeGreaterThan(0)
})

it('says what still runs for an archived conversation, with Stop beside Undo, and what became of its worktree', async () => {
  change([row('one')])
  request.mockImplementation((async (method: HostMethodName, params: { stop?: boolean }) => method !== 'session/archive' ? null
    : params.stop ? { went: 'Its worktree was removed with its packages and build output; the branch stays.' }
    : { running: 'Its terminal still runs python3.', warning: 'Its worktree stays.' }) as never)
  await store.archiveSession(sessionId('one'), runtime, 'Greeting test')
  const said = store.getSnapshot().notices.at(-1)!
  expect(said.message).toBe('Archived "Greeting test". Its terminal still runs python3. Its worktree stays.')
  expect([said.stop?.label, said.action?.label]).toEqual(['Stop', 'Undo'])
  said.stop!.run()
  await vi.waitFor(() => expect(store.getSnapshot().notices.at(-1)!.message).toBe('Stopped "Greeting test". Its worktree was removed with its packages and build output; the branch stays.'))
  expect(request).toHaveBeenCalledWith('session/archive', { runtime, sessionId: 'one', archived: true, stop: true })
  const ended = store.getSnapshot().notices.at(-1)!
  expect([ended.stop, ended.action?.label]).toEqual([undefined, 'Restore'])
})

const stops = () => request.mock.calls.filter(([method, params]: readonly unknown[]) => method === 'session/archive' && (params as { stop?: boolean }).stop)
  .map(([, params]: readonly unknown[]) => (params as { sessionId: string }).sessionId)
const last = () => store.getSnapshot().notices.at(-1)!

it('stops several with one notice: at once that Stop was taken, then what stopped, and Stop again for the rest', async () => {
  const rows = ['one', 'two', 'three', 'four'].map(id => row(id, { title: `Task ${id}` })), answer = deferred<void>()
  change(rows)
  request.mockImplementation((async (method: HostMethodName, params: { sessionId: string; archived?: boolean; stop?: boolean }) => {
    if (method !== 'session/archive' || !params.archived) return null
    if (params.stop) { await answer.promise; return params.sessionId === 'four' ? { running: 'Its terminal still runs python3.', warning: 'Its worktree stays.' } : { went: 'Its worktree was removed with its packages and build output; the branch stays.' } }
    return params.sessionId === 'two' ? { went: 'Its worktree was removed with its packages and build output; the branch stays.' } : { running: 'It is still working.', warning: 'Its worktree stays.' }
  }) as never)
  await store.archiveSessions(rows)
  expect(last().message).toBe('Archived 4 sessions. 3 are still running. 3 worktrees stayed for review. 1 worktree was removed with its packages and build output.')
  const before = store.getSnapshot().notices.length
  last().stop!.run()
  expect([last().message, last().working, last().action]).toEqual(['Stopping 3 sessions…', true, undefined])
  expect(stops().sort()).toEqual(['four', 'one', 'three'])
  answer.resolve()
  await vi.waitFor(() => expect(last().message).toBe('Stopped "Task one" and "Task three". "Task four" did not stop yet. 2 worktrees were removed with their packages and build output. 1 worktree stayed for review.'))
  expect(new Set(store.getSnapshot().notices.slice(before).map(one => one.subject)).size).toBe(1)
  expect([last().action?.label, last().stop?.label, last().place?.label]).toEqual(['Restore', 'Stop again', 'Settings › Archive'])
  request.mockClear()
  last().stop!.run()
  expect(stops()).toEqual(['four'])
})

it('Restore after a Stop of several brings back all of the batch, also the ones that did not run', async () => {
  const rows = ['one', 'two', 'three'].map(id => row(id, { title: `Task ${id}` }))
  change(rows)
  request.mockImplementation((async (method: HostMethodName, params: { sessionId: string; archived?: boolean; stop?: boolean }) => {
    if (method !== 'session/archive' || !params.archived) return null
    if (params.stop && params.sessionId === 'two') throw new Error('the agent is not responding')
    return params.stop || params.sessionId === 'three' ? null : { running: 'It is still working.', runs: { kind: 'working' } }
  }) as never)
  await store.archiveSessions(rows)
  last().stop!.run()
  await vi.waitFor(() => expect(last().message).toBe('Stopped "Task one". "Task two" could not be stopped. The agent is not responding.'))
  expect([last().action?.label, last().stop?.label, last().place?.label]).toEqual(['Restore', 'Stop again', 'Settings › Archive'])
  request.mockClear()
  last().action!.run()
  const restored = () => request.mock.calls.filter(([method, params]: readonly unknown[]) => method === 'session/archive' && (params as { archived?: boolean }).archived === false)
    .map(([, params]: readonly unknown[]) => (params as { sessionId: string }).sessionId)
  await vi.waitFor(() => expect(restored().sort()).toEqual(['one', 'three', 'two']))
  expect(stops()).toEqual([])
})

it('says of each archived conversation what it is, and does not offer Stop again for a question that stays', async () => {
  const at = new Date(); at.setDate(at.getDate() + 1); at.setHours(9, 0, 0, 0)
  const runs: Record<string, object> = { one: { running: 'It is still working.', runs: { kind: 'working' } }, two: { running: 'It waits for your answer.', runs: { kind: 'waits' } }, three: { running: 'It has a message set for later.', runs: { kind: 'later', at: at.getTime() } } }
  const rows = ['one', 'two', 'three'].map(id => row(id, { title: `Task ${id}` }))
  request.mockImplementation((async (method: HostMethodName, params: { sessionId: string; archived?: boolean }) => method === 'session/archive' && params.archived ? runs[params.sessionId] : null) as never)
  change(rows)
  await store.archiveSessions(rows)
  expect(last().message).toBe('Archived 3 sessions. 1 is still running. 1 waits for your answer. 1 has a message set for later.')
  change([row('three')])
  await store.archiveSession(sessionId('three'), runtime, 'Task three')
  expect(last().message).toMatch(/^Archived "Task three"\. It has a message set for later\. Sends tomorrow, 9:00.AM\.$/)
  change([row('two')])
  await store.archiveSession(sessionId('two'), runtime, 'Task two')
  expect(last().message).toBe('Archived "Task two". It waits for your answer.')
  last().stop!.run()
  await vi.waitFor(() => expect(last().message).toBe('"Task two" did not stop yet. It waits for your answer.'))
  expect([last().action?.label, last().stop, last().place?.label]).toEqual(['Restore', undefined, 'Settings › Archive'])
})

it('stops only what is still in the archive when Stop on the notice of several is pressed', async () => {
  const rows = ['one', 'two'].map(id => row(id, { title: `Task ${id}` }))
  change(rows)
  request.mockImplementation((async (method: HostMethodName, params: { archived?: boolean; stop?: boolean }) =>
    method === 'session/archive' && params.archived && !params.stop ? { running: 'It is still working.' } : null) as never)
  await store.archiveSessions(rows)
  const { stop } = last()
  change([row('two', { title: 'Task two', archived: false })])
  stop!.run()
  expect(stops()).toEqual(['one'])
})

it('says in two sentences that a Stop failed, with Restore, the way to the archive and Stop again', async () => {
  let refuse = true
  request.mockImplementation((async (method: HostMethodName, params: { stop?: boolean }) => {
    if (method !== 'session/archive') return null
    if (params.stop && refuse) throw new Error('the agent is not responding')
    return params.stop ? null : { running: 'It is still working.' }
  }) as never)
  await store.archiveSession(sessionId('one'), runtime, 'Greeting test')
  last().stop!.run()
  await vi.waitFor(() => expect(last().message).toBe('"Greeting test" could not be stopped. The agent is not responding.'))
  expect([last().level, last().action?.label, last().stop, last().place]).toEqual(['error', 'Restore', expect.objectContaining({ label: 'Stop again' }), expect.objectContaining({ label: 'Settings › Archive' })])
  refuse = false
  last().stop!.run()
  await vi.waitFor(() => expect(last().message).toBe('Stopped "Greeting test".'))
  expect(last().action?.label).toBe('Restore')
})

it('takes the notice away once its conversation is back in the list, from here or from another window', async () => {
  const gone: string[] = []
  store.onNoticeWithdrawn(subject => { gone.push(subject) })
  request.mockImplementation((async (method: HostMethodName, params: { archived?: boolean }) => method === 'session/archive' && params.archived ? { running: 'It is still working.' } : null) as never)
  for (const from of ['here', 'another window'] as const) {
    change([row('one')])
    await store.archiveSession(sessionId('one'), runtime, 'Greeting test')
    const { subject } = last()
    gone.length = 0
    if (from === 'here') await store.unarchiveSession(sessionId('one'), runtime)
    else change([row('one', { archived: false })])
    expect(gone).toContain(subject)
    expect(store.getSnapshot().notices.some(notice => notice.subject === subject)).toBe(false)
  }
})

it('keeps what runs for archived conversations at hand until it ends, and shows at once that Stop was taken', async () => {
  vi.useFakeTimers()
  try {
    let running = [{ runtime, sessionId: 'one', title: 'Greeting test', running: 'It is still working.', runs: { kind: 'working' } }]
    const answer = deferred<void>()
    request.mockImplementation((async (method: HostMethodName, params: { stop?: boolean }) => {
      if (method === 'session/archivedRunning') return running
      if (method === 'session/archive' && params.stop) { await answer.promise; running = []; return null }
      return method === 'session/archive' ? { running: 'It is still working.' } : null
    }) as never)
    handlers().onStatus('open')
    await store.archiveSession(sessionId('one'), runtime, 'Greeting test')
    await vi.advanceTimersByTimeAsync(60_000)
    const [one] = store.getSnapshot().archivedRunning
    expect([one?.title, one?.running, one?.stopping]).toEqual(['Greeting test', 'It is still working.', false])
    void store.stopArchived(one!)
    expect(store.getSnapshot().archivedRunning[0]?.stopping).toBe(true)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(store.getSnapshot().archivedRunning[0]?.stopping).toBe(true)
    answer.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getSnapshot().archivedRunning).toEqual([])
    expect(last().message).toBe('Stopped "Greeting test".')
    request.mockClear()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(request.mock.calls.filter(([method]: readonly unknown[]) => method === 'session/archivedRunning')).toEqual([])
  } finally { vi.useRealTimers() }
})

it('does not schedule list reloads from title or turn events', async () => {
  vi.useFakeTimers()
  try {
    handlers().onEvent(runtime, { type: 'session/started', session: session('one') })
    handlers().onEvent(runtime, { type: 'session/title', sessionId: sessionId('one'), title: 'Title' } as AgentEvent)
    await vi.advanceTimersByTimeAsync(700)
    expect(lists()).toHaveLength(0)
  } finally {
    vi.useRealTimers()
  }
})

it('keeps a pending index page when a search starts and is cleared', async () => {
  const page = deferred<{ data: readonly SessionSummary[]; nextCursor: string | null }>()
  request.mockImplementation(((method: HostMethodName) => method === 'session/index' ? page.promise : Promise.resolve(null)) as never)
  const loading = store.loadHistory({ reset: true })
  await store.searchHistory('needle')
  await store.searchHistory('')
  page.resolve({ data: [row('first')], nextCursor: 'next' })
  await loading
  expect(ids()).toEqual(['first'])
  expect(store.getSnapshot().historyCursor).toBe('next')
})

it('releases replayed transcripts after workspace restoration while models are still pending', async () => {
  const models = deferred<readonly never[]>()
  const workspace = deferred<void>()
  const restore = vi.spyOn(store, 'loadWorkspaces').mockReturnValue(workspace.promise)
  vi.spyOn(store.transport, 'connect').mockImplementation(() => {})
  vi.spyOn(store.transport, 'status', 'get').mockReturnValue('open')
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = transcriptFingerprint(canonicalTranscriptBody([]).canonical)
  request.mockImplementation((async (method: HostMethodName, params: { sessionId: string }) => {
    if (method === 'host/hello') return { runtimes: [{ id: runtime, capabilities: NO_CAPABILITIES }], home: '/fixture', stateDir: '/fixture' }
    if (method === 'session/index') return { data: [], nextCursor: null }
    if (method === 'runtime/models') return models.promise
    if (method === 'session/cache-snapshot') return { session: session(params.sessionId), watermark, identity }
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    return null
  }) as never)
  const connecting = store.connect()
  try {
    for (let i = 0; i < 129; i++) handlers().onEvent(runtime, { type: 'session/started', session: session(`replayed-${i}`) })
    await vi.waitFor(() => expect(restore).toHaveBeenCalled())
    await vi.waitFor(() => expect(request.mock.calls.some(([method]: readonly unknown[]) => method === 'runtime/models')).toBe(true))
    expect(request.mock.calls.some(([method]: readonly unknown[]) => method === 'session/cache-snapshot')).toBe(false)
    expect(store.transcriptCacheStats()).toMatchObject({ loadedFullBodies: 129, releasedBodies: 0 })
    workspace.resolve()
    await vi.waitFor(() => expect(store.transcriptCacheStats()).toMatchObject({ loadedFullBodies: 32, releasedBodies: 97 }), { timeout: 3000 })
  } finally {
    workspace.resolve()
    models.resolve([])
    await connecting
  }
})

it('shows the first indexed rows while runtime startup is still pending', async () => {
  const slow = deferred<unknown>()
  vi.spyOn(store.transport, 'connect').mockImplementation(() => {})
  vi.spyOn(store.transport, 'status', 'get').mockReturnValue('open')
  request.mockImplementation((async (method: HostMethodName) => {
    if (method === 'app/features/read') return { lead: false, mobile: false }
    if (method === 'host/hello') return { runtimes: [{ id: runtime, capabilities: NO_CAPABILITIES }], home: '/fixture', stateDir: '/fixture' }
    if (method === 'session/index') return { data: [row('first')], nextCursor: null }
    if (method === 'runtime/models') return slow.promise
    return null
  }) as never)
  const connecting = store.connect()
  await vi.waitFor(() => expect(ids()).toEqual(['first']))
  expect(lists()).toHaveLength(1)
  slow.resolve([])
  await connecting
})

it('mirrors archive state to a held conversation so it cannot become a loose live row', () => {
  const held = session('one')
  handlers().onEvent(runtime, { type: 'session/started', session: held })
  change([row('one', { archived: true })])
  expect(store.getSnapshot().sessions.get(sessionKey(runtime, held.id))?.archived).toBe(true)
  change([row('one', { archived: false })])
  expect(store.getSnapshot().sessions.get(sessionKey(runtime, held.id))?.archived).toBe(false)
})

it('follows the archive of a held conversation the index does not list', () => {
  const held = session('member'), key = sessionKey(runtime, held.id)
  const said = (archived?: boolean) => handlers().onNotification({ method: 'session/indexChanged', params: {
    upserted: [], removed: [{ runtime, id: held.id, ...(archived === undefined ? {} : { archived }) }] } } as WireNotification)
  handlers().onEvent(runtime, { type: 'session/started', session: { ...held, archived: true } })
  // A change that says nothing about it changes nothing.
  said()
  expect(store.getSnapshot().sessions.get(key)?.archived).toBe(true)
  said(false)
  expect(store.getSnapshot().sessions.get(key)?.archived).toBe(false)
  said(true)
  expect(store.getSnapshot().sessions.get(key)?.archived).toBe(true)
  expect(ids()).toEqual([])
})

it('does not revive an excluded Team row from an action response', async () => {
  await store.selectRuntime(runtime)
  request.mockImplementation((async (method: HostMethodName) => {
    if (method !== 'session/create') return null
    change([], [{ runtime, id: sessionId('team-seat') }])
    return session('team-seat')
  }) as never)
  await store.newSession({ cwd: '/repo', runtime })
  expect(ids()).toEqual([])
})

it('keeps other agents’ pending index rows when one agent is removed', async () => {
  const page = deferred<{ data: readonly SessionSummary[]; nextCursor: string | null }>()
  request.mockImplementation((() => page.promise) as never)
  const loading = store.loadHistory({ reset: true })
  handlers().onNotification({ method: 'runtime/removed', params: { runtime } })
  page.resolve({ data: [row('gone'), row('kept', { runtime: runtimeId('other') })], nextCursor: 'next' })
  await loading
  expect(ids()).toEqual(['kept'])
  expect(store.getSnapshot().historyCursor).toBe('next')
})

it('keeps an upgrade batch to fifty rows and continues from its pushed cursor', async () => {
  await store.loadHistory({ reset: true })
  const seeded = Array.from({ length: 65 }, (_, index) => row(`seed-${index}`, { updatedAt: 100 - index }))
  const cursor = sessionIndexCursorOf(seeded[49]!)
  change(seeded, [], cursor)
  expect(store.getSnapshot().history).toHaveLength(50)
  expect(store.getSnapshot().historyIdentity).toHaveLength(50)
  expect(store.getSnapshot().historyCursor).toBe(cursor)
  request.mockResolvedValueOnce({ data: seeded.slice(50), nextCursor: null })
  await store.loadHistory()
  expect(lists().at(-1)).toEqual(['session/index', { pageSize: 50, cursor }])
  expect(store.getSnapshot().history).toHaveLength(65)
  expect(new Set(ids()).size).toBe(65)
})

it('replays a pushed first-page cursor over the empty page that preceded it', async () => {
  const page = deferred<{ data: readonly SessionSummary[]; nextCursor: string | null }>()
  request.mockImplementation((() => page.promise) as never)
  const loading = store.loadHistory({ reset: true })
  const seeded = Array.from({ length: 65 }, (_, index) => row(`seed-${index}`, { updatedAt: 100 - index }))
  const cursor = sessionIndexCursorOf(seeded[49]!)
  change(seeded, [], cursor)
  page.resolve({ data: [], nextCursor: null })
  await loading
  expect(store.getSnapshot().history).toHaveLength(50)
  expect(store.getSnapshot().historyCursor).toBe(cursor)
})

it('keeps row-change bursts within the number of pages already loaded', async () => {
  request.mockResolvedValueOnce({ data: Array.from({ length: 50 }, (_, index) => row(`first-${index}`, { updatedAt: 500 - index })), nextCursor: 'next' })
    .mockResolvedValueOnce({ data: Array.from({ length: 50 }, (_, index) => row(`second-${index}`, { updatedAt: 400 - index })), nextCursor: 'third' })
  await store.loadHistory({ reset: true })
  await store.loadHistory()
  change(Array.from({ length: 75 }, (_, index) => row(`new-${index}`, { updatedAt: 1000 - index })), [], 'new-first-page')
  expect(store.getSnapshot().history).toHaveLength(100)
  const last = store.getSnapshot().history.at(-1)!
  expect(store.getSnapshot().historyCursor).toBe(sessionIndexCursorOf(last))
  request.mockResolvedValueOnce({ data: [], nextCursor: null })
  await store.loadHistory()
  expect(lists().at(-1)).toEqual(['session/index', { pageSize: 50, cursor: sessionIndexCursorOf(last) }])
})

it('continues from the loaded boundary when a removal exposes an unseen first-page replacement', async () => {
  const seeded = Array.from({ length: 51 }, (_, index) => row(`seed-${index}`, { updatedAt: 100 - index }))
  const oldCursor = sessionIndexCursorOf(seeded[49]!)
  request.mockResolvedValueOnce({ data: seeded.slice(0, 50), nextCursor: oldCursor })
  await store.loadHistory({ reset: true })
  // There are now exactly 50 host rows, but this window only knows 49 of them.
  change([{ ...seeded[0]!, archived: true }], [], null)
  expect(store.getSnapshot().history).toHaveLength(49)
  expect(store.getSnapshot().historyCursor).toBe(oldCursor)
  // A delayed repo answer carries the host's current first-page cursor too.
  change([{ ...seeded[1]!, repo: { root: '/repo', worktree: false, origin: 'example.com/acme/repo' } }], [], null)
  expect(store.getSnapshot().history[0]?.repo?.root).toBe('/repo')
  expect(store.getSnapshot().historyCursor).toBe(oldCursor)
  request.mockResolvedValueOnce({ data: [seeded[50]], nextCursor: null })
  await store.loadHistory()
  expect(store.getSnapshot().history).toHaveLength(50)
  expect(ids()).toContain('seed-50')
})

it('keeps an unseen replacement fetchable when removal precedes the first page response', async () => {
  const seeded = Array.from({ length: 51 }, (_, index) => row(`pending-${index}`, { updatedAt: 100 - index }))
  const page = deferred<{ data: readonly SessionSummary[]; nextCursor: string | null }>()
  request.mockImplementation((() => page.promise) as never)
  const loading = store.loadHistory({ reset: true })
  change([{ ...seeded[0]!, archived: true }], [], null)
  page.resolve({ data: seeded.slice(0, 50), nextCursor: sessionIndexCursorOf(seeded[49]!) })
  await loading
  expect(store.getSnapshot().history).toHaveLength(49)
  expect(store.getSnapshot().historyCursor).toBe(sessionIndexCursorOf(seeded[49]!))
})


it('reconciles missed index changes on sync while keeping the loaded page capacity', async () => {
  const first = Array.from({ length: 50 }, (_, i) => row(`first-${i}`, { updatedAt: 200-i }))
  const second = Array.from({ length: 50 }, (_, i) => row(`second-${i}`, { updatedAt: 100-i }))
  request.mockResolvedValueOnce({ data: first, nextCursor: 'next' })
    .mockResolvedValueOnce({ data: second, nextCursor: 'third' })
  await store.loadHistory({ reset: true })
  await store.loadHistory()
  const current = [row('created-offline', { updatedAt: 500 }), ...first.slice(1), ...second]
  request.mockImplementation((async (method: HostMethodName) => method === 'session/index'
    ? { data: current, nextCursor: 'current-next' } : []) as never)
  handlers().onNotification({ method: 'sync', params: { runtimes: [], sessions: [] } } as unknown as WireNotification)
  await vi.waitFor(() => expect(ids()).toContain('created-offline'))
  expect(ids()).not.toContain('first-0')
  expect(ids()).toHaveLength(100)
  expect(lists().at(-1)).toEqual(['session/index', { pageSize: 100 }])
  expect(store.getSnapshot().historyCursor).toBe('current-next')
})

it.each(['success', 'failure'] as const)('keeps a settled search settled during index reconciliation (%s)', async (outcome) => {
  handlers().onNotification({ method: 'runtime/added', params: { info: {
    id: runtime, capabilities: { searchHistory: true }, presentation: { name: 'Demo agent' },
  } } } as unknown as WireNotification)
  await store.selectRuntime(runtime)
  request.mockResolvedValueOnce({ data: [row('match')], nextCursor: null })
  await store.searchHistory('needle')
  expect(store.getSnapshot().historyLoading).toBe(false)
  const page = deferred<{ data: readonly SessionSummary[]; nextCursor: null }>()
  request.mockImplementation((() => outcome === 'success' ? page.promise : page.promise.then(() => { throw new Error('Synthetic listing failed') })) as never)
  const loading = store.loadHistory({ reset: true, reconcile: true })
  expect(store.getSnapshot().historyLoading).toBe(false)
  page.resolve({ data: [row('indexed')], nextCursor: null })
  await loading
  expect(store.getSnapshot().historyLoading).toBe(false)
  expect(ids()).toEqual(['match'])
})

it('keeps a pending search loading when index reconciliation completes', async () => {
  handlers().onNotification({ method: 'runtime/added', params: { info: {
    id: runtime, capabilities: { searchHistory: true }, presentation: { name: 'Demo agent' },
  } } } as unknown as WireNotification)
  await store.selectRuntime(runtime)
  const search = deferred<{ data: readonly SessionSummary[]; nextCursor: null }>()
  request.mockImplementation(((method: HostMethodName) => method === 'session/search'
    ? search.promise : Promise.resolve({ data: [row('indexed')], nextCursor: null })) as never)
  const searching = store.searchHistory('needle')
  await store.loadHistory({ reset: true, reconcile: true })
  expect(store.getSnapshot().historyLoading).toBe(true)
  search.resolve({ data: [row('match')], nextCursor: null })
  await searching
  expect(store.getSnapshot().historyLoading).toBe(false)
  expect(ids()).toEqual(['match'])
})

it('settles a pending search when its runtime is removed during index reconciliation', async () => {
  handlers().onNotification({ method: 'runtime/added', params: { info: {
    id: runtime, capabilities: { searchHistory: true }, presentation: { name: 'Demo agent' },
  } } } as unknown as WireNotification)
  await store.selectRuntime(runtime)
  const search = deferred<{ data: readonly SessionSummary[]; nextCursor: null }>()
  const page = deferred<{ data: readonly SessionSummary[]; nextCursor: null }>()
  request.mockImplementation(((method: HostMethodName) => method === 'session/search'
    ? search.promise : method === 'session/index' ? page.promise : Promise.resolve(null)) as never)

  const searching = store.searchHistory('needle')
  const reconciling = store.loadHistory({ reset: true, reconcile: true })
  handlers().onNotification({ method: 'runtime/removed', params: { runtime } })
  page.resolve({ data: [], nextCursor: null })
  await reconciling
  search.resolve({ data: [row('removed-match')], nextCursor: null })
  await searching

  expect(store.getSnapshot().historyLoading).toBe(false)
  expect(ids()).toEqual([])
})

it('retries a pending multi-runtime search against the runtimes that remain', async () => {
  const survivor = runtimeId('survivor')
  handlers().onNotification({ method: 'runtime/added', params: { info: {
    id: runtime, capabilities: { searchHistory: true }, presentation: { name: 'Demo agent' },
  } } } as unknown as WireNotification)
  handlers().onNotification({ method: 'runtime/added', params: { info: {
    id: survivor, capabilities: { searchHistory: true }, presentation: { name: 'Demo agent' },
  } } } as unknown as WireNotification)
  await store.selectRuntime(runtime)

  const removedSearch = deferred<{ data: readonly SessionSummary[]; nextCursor: null }>()
  const firstSurvivorSearch = deferred<{ data: readonly SessionSummary[]; nextCursor: null }>()
  const retriedSurvivorSearch = deferred<{ data: readonly SessionSummary[]; nextCursor: null }>()
  let survivorSearches = 0
  request.mockImplementation(((method: HostMethodName, params: { runtime?: string }) => {
    if (method !== 'session/search') return Promise.resolve(null)
    if (params.runtime === runtime) return removedSearch.promise
    survivorSearches += 1
    return (survivorSearches === 1 ? firstSurvivorSearch : retriedSurvivorSearch).promise
  }) as never)

  const searching = store.searchHistory('needle')
  expect(survivorSearches).toBe(1)
  handlers().onNotification({ method: 'runtime/removed', params: { runtime } })
  expect(survivorSearches).toBe(2)
  expect(store.getSnapshot().historyLoading).toBe(true)

  removedSearch.resolve({ data: [row('removed-match')], nextCursor: null })
  firstSurvivorSearch.resolve({ data: [row('stale-survivor-match', { runtime: survivor })], nextCursor: null })
  await searching
  expect(store.getSnapshot().historyLoading).toBe(true)
  expect(ids()).toEqual([])

  retriedSurvivorSearch.resolve({ data: [row('surviving-match', { runtime: survivor })], nextCursor: null })
  await vi.waitFor(() => {
    expect(store.getSnapshot().historyLoading).toBe(false)
    expect(ids()).toEqual(['surviving-match'])
  })
})

it('keeps removed agents out of later pages and index events', async () => {
  change([row('gone')])
  handlers().onNotification({ method: 'runtime/removed', params: { runtime } })
  request.mockResolvedValueOnce({ data: [row('gone'), row('kept', { runtime: runtimeId('other') })], nextCursor: null })
  await store.loadHistory()
  change([row('late-gone')])
  expect(ids()).toEqual(['kept'])
})

it('queries all accounts of the filtered agent independently of the global page', async () => {
  const account = runtimeId('agent-account')
  for (const id of [runtime, account, runtimeId('other')]) handlers().onNotification({ method: 'runtime/added', params: { info: {
    id, slot: { agent: id === account ? runtime : id }, capabilities: {}, presentation: { name: 'Demo agent' },
  } } } as unknown as WireNotification)
  request.mockResolvedValueOnce({ data: [row('global', { runtime: runtimeId('other') })], nextCursor: 'global-next' })
  await store.loadHistory({ reset: true })
  request.mockImplementation((async (method: HostMethodName) => method === 'session/index'
    ? { data: [row('filtered', { runtime: account })], nextCursor: 'filtered-next' } : null) as never)
  store.setListPrefs({ agent: runtime })
  await vi.waitFor(() => expect(ids()).toEqual(['filtered']))
  expect(lists().at(-1)).toEqual(['session/index', { pageSize: 50, runtimes: [runtime, account] }])
  expect(store.getSnapshot().historyIdentity.map(one => one.id)).toContain('global')
  change([row('wrong-agent', { runtime: runtimeId('other') })], [], 'global-cursor')
  expect(ids()).toEqual(['filtered'])
  expect(store.getSnapshot().historyCursor).toBe('filtered-next')
})

it('opens imported history as a preview and adopts only the host sidebar event', async () => {
  request.mockImplementation((async (method: HostMethodName) => {
    if (method === 'session/read' || method === 'session/resume') return session('preview')
    return null
  }) as never)
  await store.openSession(sessionId('preview'), { runtime, preview: true } as Parameters<AppStore['openSession']>[1])
  expect(store.getSnapshot().sessions.has(sessionKey(runtime, sessionId('preview')))).toBe(true)
  expect(ids()).toEqual([])
  await store.send([{ type: 'text', text: 'Continue the preview' }], sessionKey(runtime, sessionId('preview')))
  expect(request).toHaveBeenCalledWith('turn/send', { runtime, sessionId: sessionId('preview'), input: [{ type: 'text', text: 'Continue the preview' }] })
  expect(ids()).toEqual([])
  handlers().onEvent(runtime, { type: 'turn/started', sessionId: sessionId('preview'), turn: { id: 'turn', status: 'inProgress', items: [] } } as unknown as AgentEvent)
  change([row('preview')])
  expect(ids()).toEqual(['preview'])
})

it('keeps import progress newer than an in-flight status read', async () => {
  const status = deferred<unknown>()
  request.mockImplementation((() => status.promise) as never)
  const loading = store.loadHistoryImport(runtime)
  handlers().onNotification({ method: 'history/importChanged', params: { runtime, state: 'running', count: 500, importedAt: null, lastScanAt: 2 } })
  status.resolve({ state: 'done', count: 20, importedAt: 1, lastScanAt: 1 })
  await loading
  expect(store.getSnapshot().historyImports[runtime]?.count).toBe(500)
  const revision = store.getSnapshot().historyRevision
  handlers().onNotification({ method: 'history/importChanged', params: { runtime, state: 'done', count: 2000, importedAt: 3, lastScanAt: 3 } })
  expect(store.getSnapshot().historyImports[runtime]?.state).toBe('done')
  expect(store.getSnapshot().historyRevision).toBe(revision + 1)
})


it('restores an imported preview without a synthetic sidebar row, until host promotion', async () => {
  request.mockImplementation((async (method: HostMethodName) => {
    if (method === 'session/read' || method === 'session/resume') return session('preview')
    return null
  }) as never)
  // A fresh window has only its saved pane key, not the original preview option.
  await store.openSession(sessionId('preview'), { runtime, restoring: true })
  const key = sessionKey(runtime, sessionId('preview'))
  expect(store.getSnapshot().sessions.has(key)).toBe(true)
  expect(ids()).toEqual([])
  expect(store.getSnapshot().previewSessions.has(key)).toBe(true)
  await store.openSession(sessionId('preview'), { runtime })
  expect(ids()).toEqual([])
  change([row('preview')])
  expect(ids()).toEqual(['preview'])
  expect(store.getSnapshot().previewSessions.has(key)).toBe(false)
})


it('retains preview status when a saved pane already has a live session at reconnect', async () => {
  request.mockImplementation((async (method: HostMethodName) => {
    if (method === 'session/read' || method === 'session/resume') return session('preview')
    return null
  }) as never)
  await store.openSession(sessionId('preview'), { runtime, preview: true })
  const saved = store.getSnapshot().workbench
  store = new AppStore('ws://localhost:0/')
  request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'app/state/get') return { layouts: { '/repo': saved } }
    if (method === 'workspace/recent') return [{ path: '/repo', lastOpenedAt: 1 }]
    return []
  }) as never)
  handlers().onEvent(runtime, { type: 'session/started', session: session('preview') })
  await store.loadPreferences()
  await store.loadWorkspaces()
  const key = sessionKey(runtime, sessionId('preview'))
  expect(store.getSnapshot().previewSessions.has(key)).toBe(true)
  expect(ids()).toEqual([])
})

it('Remove updates only its row and offers Undo without a history reload', async () => {
  change([row('one'), row('two')])
  request.mockImplementation((async (method: HostMethodName, params: { removed?: boolean }) => {
    if (method === 'session/remove' && params.removed === false) change([row('one')])
    return { undoUntil: Date.now() + 8_000 }
  }) as never)
  await store.removeSession(sessionId('one'), runtime)
  expect(ids()).toEqual(['two'])
  const notice = store.getSnapshot().notices.at(-1)!
  expect(notice.message).toBe('Removed from HarnessDesk')
  expect(notice.action?.label).toBe('Undo')
  await notice.action!.run()
  await vi.waitFor(() => expect(ids()).toEqual(['one', 'two']))
  expect(request.mock.calls).toEqual([
    ['session/remove', { runtime, sessionId: sessionId('one'), removed: true }],
    ['session/remove', { runtime, sessionId: sessionId('one'), removed: false }],
  ])
})


it('writes session pins to the host and receives phone pins through index changes', async () => {
  change([row('one')])
  store.toggleSessionPinned(String(sessionKey(runtime, 'one')))
  expect(request).toHaveBeenCalledWith('session/pin', { runtime, sessionId: 'one', pinned: true })
  handlers().onNotification({ method: 'session/indexChanged', params: { upserted: [row('one', { pinned: true })], removed: [], pinnedSessions: ['agent:one'] } } as WireNotification)
  expect(store.getSnapshot().listPrefs.pinnedSessions).toEqual([String(sessionKey(runtime, 'one'))])
  request.mockClear()
  store.toggleSessionPinned(String(sessionKey(runtime, 'one')))
  expect(request).toHaveBeenCalledWith('session/pin', { runtime, sessionId: 'one', pinned: false })
  request.mockClear()
  store.setListPrefs({ sort: 'name' })
  const write = request.mock.calls.find(([method]: readonly unknown[]) => method === 'app/state/set')
  expect((write?.[1] as any)?.patch.listPrefs).not.toHaveProperty('pinnedSessions')
})


it('marks a turn seen when it finishes in the currently open conversation', () => {
  const key = sessionKey(runtime, sessionId('one'))
  Object.assign(store.getSnapshot(), { activeSessionKey: key, layout: { ...store.getSnapshot().layout, root: { kind: 'pane', id: 'visible', view: { kind: 'conversation', session: key } } }, sessions: new Map([[key, session('one')]]) })
  handlers().onEvent(runtime, { type: 'turn/completed', sessionId: sessionId('one'), turn: { id: turnId('turn'), status: 'completed', items: [], completedAt: 20 } } as AgentEvent)
  expect(request).toHaveBeenCalledWith('session/opened', { runtime, sessionId: 'one' })
})


it('keeps newer phone pins when the initial pin read arrives late', async () => {
  const pins = deferred<readonly string[]>()
  request.mockImplementation((async (method: HostMethodName) => method === 'app/state/get' ? {} : method === 'session/pins' ? pins.promise : null) as never)
  const loading = store.loadPreferences()
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith('session/pins', {}))
  handlers().onNotification({ method: 'session/indexChanged', params: { upserted: [], removed: [], pinnedSessions: ['agent:two'] } } as WireNotification)
  pins.resolve(['agent:one'])
  await loading
  expect(store.getSnapshot().listPrefs.pinnedSessions).toEqual([String(sessionKey(runtime, 'two'))])
})

it('keeps the current pins and still loads preferences when the host pin list is not a list', async () => {
  const kept = String(sessionKey(runtime, 'kept'))
  handlers().onNotification({ method: 'session/indexChanged', params: { upserted: [], removed: [], pinnedSessions: ['agent:kept'] } } as WireNotification)
  request.mockImplementation((async (method: HostMethodName) =>
    method === 'app/state/get' ? { listPrefs: { sort: 'name' } } : method === 'session/pins' ? { not: 'a list' } : null) as never)
  await store.loadPreferences()
  expect(store.getSnapshot().listPrefs).toMatchObject({ sort: 'name', pinnedSessions: [kept] })
  handlers().onNotification({ method: 'session/indexChanged', params: { upserted: [], removed: [], pinnedSessions: { not: 'a list' } } } as unknown as WireNotification)
  expect(store.getSnapshot().listPrefs.pinnedSessions).toEqual([kept])
})

it('reads the host pin list in the window session key form, splitting at the first colon', async () => {
  request.mockImplementation((async (method: HostMethodName) => method === 'app/state/get' ? {} : method === 'session/pins' ? ['agent:two', 'agent:one:part'] : null) as never)
  await store.loadPreferences()
  expect(store.getSnapshot().listPrefs.pinnedSessions).toEqual([String(sessionKey(runtime, 'two')), String(sessionKey(runtime, 'one:part'))])
  request.mockClear()
  store.toggleSessionPinned(String(sessionKey(runtime, 'one:part')))
  expect(request).toHaveBeenCalledWith('session/pin', { runtime, sessionId: 'one:part', pinned: false })
})

it('keeps the list preference reference on unchanged pin notifications', () => {
  const before = store.getSnapshot().listPrefs
  handlers().onNotification({ method: 'session/indexChanged', params: { upserted: [], removed: [], pinnedSessions: [] } } as WireNotification)
  expect(store.getSnapshot().listPrefs).toBe(before)
})

it('marks a completion read in the adjacent reader even when another conversation is focused', () => {
  const key = sessionKey(runtime, 'one')
  Object.assign(store.getSnapshot(), { adjacentSession: { key, subject: 'session:agent:other', loading: false, error: null }, sessions: new Map([[key, session('one')]]) })
  handlers().onEvent(runtime, { type: 'turn/completed', sessionId: sessionId('one'), turn: { id: turnId('turn'), status: 'completed', items: [] } } as AgentEvent)
  expect(request).toHaveBeenCalledWith('session/opened', { runtime, sessionId: 'one' })
})


it('marks index completions read in any visible pane and leaves off-screen completions unread', () => {
  const key = sessionKey(runtime, 'one')
  const snapshot = store.getSnapshot()
  Object.assign(snapshot, { activeSessionKey: sessionKey(runtime, 'other'), layout: { ...snapshot.layout, root: { kind: 'pane', id: 'visible', view: { kind: 'conversation', session: key } } } })
  change([row('one', { lastOpenedAt: 10, lastCompletedAt: 20 })])
  expect(request).toHaveBeenCalledWith('session/opened', { runtime, sessionId: 'one' })
  request.mockClear()
  change([row('offscreen', { lastOpenedAt: 10, lastCompletedAt: 20 })])
  expect(request).not.toHaveBeenCalledWith('session/opened', expect.anything())
})

it('asks the host whether the desk has worked, across every retained conversation (first-run check, #2553)', async () => {
  // The index page shows no finished turn; the host's answer covers archived
  // rows and runtimes no longer registered, which no index page reads.
  request.mockImplementation((async (method: HostMethodName) =>
    method === 'session/deskWorked' ? true : method === 'session/index' ? { data: [row('recent')], nextCursor: null } : null) as never)
  await store.loadHistory({ reset: true })
  expect(store.getSnapshot().deskWorked).toBeNull()
  await store.checkDeskWorked()
  expect(store.getSnapshot().deskWorked).toBe(true)
  expect(request).toHaveBeenCalledWith('session/deskWorked', {})
  expect(request.mock.calls.filter(([method]: readonly unknown[]) => method === 'session/index')).toHaveLength(1)
})

it('a desk with no finished turn, archived or not, is new until one finishes and stays worked after archiving it', async () => {
  request.mockImplementation((async (method: HostMethodName) =>
    method === 'session/deskWorked' ? false : method === 'session/index' ? { data: [], nextCursor: null } : null) as never)
  await store.loadHistory({ reset: true })
  await store.checkDeskWorked()
  expect(store.getSnapshot().deskWorked).toBe(false)
  change([row('first', { lastCompletedAt: 7 })])
  change([row('first', { lastCompletedAt: 7, archived: true })])
  expect(store.getSnapshot().historyIdentity).toHaveLength(0)
  expect(store.getSnapshot().deskWorked).toBe(true)
})

it('a failed first index read is asked again, so the first-run check can still settle (#2553)', async () => {
  vi.useFakeTimers()
  try {
    let fail = true
    request.mockImplementation((async (method: HostMethodName) => {
      if (method !== 'session/index') return null
      if (fail) { fail = false; throw new Error('host busy') }
      return { data: [], nextCursor: null }
    }) as never)
    await store.loadHistory({ reset: true })
    expect(store.getSnapshot().historyLoaded).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(store.getSnapshot().historyLoaded).toBe(true)
    expect(request.mock.calls.filter(([method]: readonly unknown[]) => method === 'session/index')).toHaveLength(2)
  } finally {
    vi.useRealTimers()
  }
})

it('a failed archived-work check is asked again rather than leaving the welcome unknown', async () => {
  vi.useFakeTimers()
  try {
    let fail = true
    request.mockImplementation((async (method: HostMethodName) => {
      if (method !== 'session/deskWorked') return null
      if (fail) { fail = false; throw new Error('host busy') }
      return false
    }) as never)
    await store.checkDeskWorked()
    expect(store.getSnapshot().deskWorked).toBeNull()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(store.getSnapshot().deskWorked).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

const opens = () => request.mock.calls.filter(([method]: [string, ...unknown[]]) => method === 'session/opened')
const viewing = (key: string) => Object.assign(store.getSnapshot(), { adjacentSession: { key, subject: store.workSubject(), loading: false, error: null } })

it('keeps a mark-as-unread on the conversation in view, leaves the Inbox alone, and lets an open clear it', () => {
  change([row('one')])
  const key = String(sessionKey(runtime, 'one')), one = key
  viewing(key)
  Object.assign(store.getSnapshot(), { inbox: [{ id: 'm1', read: false }] })
  const inboxBefore = JSON.stringify(store.getSnapshot().inbox)
  request.mockClear()
  store.markSessionUnread(key)
  expect(request).toHaveBeenCalledWith('session/markUnread', { runtime, sessionId: 'one' })
  viewing(one); change([row('one', { lastCompletedAt: 5, lastOpenedAt: 4 })])
  expect(opens()).toHaveLength(0)
  expect(JSON.stringify(store.getSnapshot().inbox)).toBe(inboxBefore)
  expect(request.mock.calls.some(([method]: [string, ...unknown[]]) => String(method).startsWith('inbox/'))).toBe(false)
  // Another open (here, a window's) shows it read: the hold ends, so a later finished turn is cleared as usual.
  viewing(one); change([row('one', { lastCompletedAt: 5, lastOpenedAt: 6 })])
  viewing(one); change([row('one', { lastCompletedAt: 9, lastOpenedAt: 6 })])
  expect(opens()).toHaveLength(1)
})

it('does not hold a mark the host refused, or one on a conversation that is not on screen', async () => {
  change([row('one'), row('two')])
  const one = String(sessionKey(runtime, 'one')), two = String(sessionKey(runtime, 'two'))
  viewing(one)
  request.mockImplementationOnce((async () => { throw new Error('nope') }) as never)
  request.mockClear()
  store.markSessionUnread(one)
  await vi.waitFor(() => expect(store.getSnapshot().notices.at(-1)?.message).toContain('nope'))
  viewing(one); change([row('one', { lastCompletedAt: 5, lastOpenedAt: 4 })])
  expect(opens()).toHaveLength(1)
  request.mockClear()
  store.markSessionUnread(two)
  viewing(two); change([row('two', { lastCompletedAt: 5, lastOpenedAt: 4 })])
  expect(opens()).toHaveLength(1)
})

it('marks the newest segment of a linked conversation, the one its row shows', () => {
  change([row('root'), row('tip')])
  const rootKey = sessionKey(runtime, 'root')
  Object.assign(store.getSnapshot(), { conversationLineages: new Map([[rootKey, { conversationId: 'c1', segments: [{ runtime, sessionId: sessionId('root') }, { runtime, sessionId: sessionId('tip') }] }]]) })
  viewing(String(rootKey))
  request.mockClear()
  store.markSessionUnread(String(rootKey))
  expect(request).toHaveBeenCalledWith('session/markUnread', { runtime, sessionId: 'tip' })
  expect(request).not.toHaveBeenCalledWith('session/markUnread', { runtime, sessionId: 'root' })
})

it('keeps the hold when an unrelated update still shows the row read before the host marks it', () => {
  change([row('one', { lastCompletedAt: 5, lastOpenedAt: 6 }), row('two')])
  const one = String(sessionKey(runtime, 'one'))
  viewing(one)
  request.mockClear()
  store.markSessionUnread(one)
  viewing(one); change([row('one', { lastCompletedAt: 5, lastOpenedAt: 6 })])
  viewing(one); change([row('one', { lastCompletedAt: 5, lastOpenedAt: 4 })])
  expect(opens()).toHaveLength(0)
})
