import { beforeEach, describe, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type HostMethodName, type SessionSummary, type TeamState, type WireNotification } from '@harnessdesk/protocol'
import { AppStore } from './store'

const runtimeInfo = {
  id: 'acp-cline',
  name: 'Agent',
  capabilities: { listHistory: true, searchHistory: true },
  presentation: { name: 'Agent' },
}

const summary = (id: string): SessionSummary => ({
  id: sessionId(id),
  runtime: runtimeId('acp-cline'),
  title: id,
  preview: null,
  cwd: '/repo',
  status: { type: 'notLoaded' },
  createdAt: 1,
  updatedAt: 2,
})

const push = (store: AppStore, notification: WireNotification): void => {
  const transport = store.transport as unknown as { handlers: { onNotification(value: WireNotification): void } }
  transport.handlers.onNotification(notification)
}

/** What the desk answers for the names it has. */
const names = (...named: readonly SessionSummary[]) => ({ hits: [], named, complete: true })

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => { resolve = yes })
  return { promise, resolve }
}

describe('history search request ordering', () => {
  let store: AppStore
  let request: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    store = new AppStore('ws://localhost:0/')
    request = vi.spyOn(store.transport, 'request').mockImplementation((async () => null) as never)
    push(store, {
      method: 'sync',
      params: {
        sessions: [], queues: [], tasks: [], health: [], runtimes: [runtimeInfo], plugins: [], contributions: [],
      },
    } as unknown as WireNotification)
  })

  it('finds a conversation past the loaded page by the name the host has for it', async () => {
    const wanted = summary('Worktree removal safety')
    request.mockImplementation(((method: HostMethodName) => Promise.resolve(
      method === 'transcripts/searchPage' ? { hits: [], named: [wanted, summary('Safety of worktree removal')], complete: true }
        : { data: [], nextCursor: null })) as never)

    await store.searchHistory(' worktree removal safety ')

    expect(request).toHaveBeenCalledWith('transcripts/searchPage', { query: 'worktree removal safety', namesOnly: true, includeTeamSeats: true })
    // The filter's own rule for a loaded row holds for these too: the words in one piece.
    expect(store.getSnapshot().history.map(row => row.id)).toEqual([wanted.id])
  })

  it('finds a conversation by a word its short name leaves out', async () => {
    const asked = { ...summary('asked'), title: null, preview: 'Can you please fix the checkout total, it rounds twice when a coupon and a gift card meet' }
    request.mockImplementation(((method: HostMethodName) => Promise.resolve(
      method === 'transcripts/searchPage' ? { hits: [], named: [asked, summary('Refunds')], complete: true }
        : { data: [], nextCursor: null })) as never)

    await store.searchHistory('gift card')

    expect(store.getSnapshot().history.map(row => row.id)).toEqual([asked.id])
  })

  it('keeps filtering on a host that cannot search names', async () => {
    request.mockImplementation(((method: HostMethodName) => method === 'transcripts/searchPage'
      ? Promise.reject(Object.assign(new Error('Unknown method'), { code: 'badRequest' }))
      : Promise.resolve({ data: [summary('hit'), summary('other')], nextCursor: null })) as never)

    await store.loadHistory({ reset: true })
    await store.searchHistory('hit')

    expect(store.getSnapshot().history.map(row => row.id)).toEqual(['hit'])
  })

  it('lists no chat its agent keeps for itself, and keeps nothing of one once the filter is cleared', async () => {
    const own = summary('checkout total')
    const theirs = { ...summary('checkout total of the agent itself'), cwd: '/theirs', folderGone: true }
    request.mockImplementation(((method: HostMethodName) => Promise.resolve(
      method === 'session/index' ? { data: [own], nextCursor: null }
        : method === 'session/search' ? { data: [theirs, own], nextCursor: null }
        : method === 'transcripts/searchPage' ? names(own) : null)) as never)
    await store.loadHistory({ reset: true })

    await store.searchHistory('checkout')
    expect(store.getSnapshot().history.map(row => row.id)).toEqual([own.id])

    await store.searchHistory('')
    expect(store.getSnapshot().history.map(row => row.id)).toEqual([own.id])
    expect(store.getSnapshot().historyIdentity.map(row => row.id)).toEqual([own.id])
    expect([...store.getSnapshot().foldersGone.keys()]).toEqual([])
    expect(request.mock.calls.some(([method]: readonly unknown[]) => method === 'session/search')).toBe(false)
  })

  it('filters while no agent is in use', async () => {
    Object.assign(store.getSnapshot(), { activeRuntime: null })
    request.mockResolvedValue(names(summary('hit')))
    await store.searchHistory('hit')
    expect(store.getSnapshot().history.map(row => row.id)).toEqual(['hit'])
    expect(store.getSnapshot().historyLoading).toBe(false)
  })

  it('keeps the newest search when replies arrive out of order', async () => {
    const older = deferred<ReturnType<typeof names>>()
    const newer = deferred<ReturnType<typeof names>>()
    request.mockImplementation(((method: HostMethodName, params: { query?: string }) => {
      if (method !== 'transcripts/searchPage') return Promise.resolve(null)
      return params.query === 'older' ? older.promise : newer.promise
    }) as never)

    const first = store.searchHistory('older')
    const second = store.searchHistory('newer')
    newer.resolve(names(summary('newer-result')))
    await second
    older.resolve(names(summary('older-result')))
    await first

    expect(store.getSnapshot().history.map((row) => row.id)).toEqual(['newer-result'])
  })

  it('applies quiet transitions to visible search hits even when their conversations are closed', async () => {
    const row = summary('search-hit')
    request.mockResolvedValue(names(row))
    await store.searchHistory('hit')
    const transition = (quietSince: number | null) => push(store, {
      method: 'session/quietChanged', params: { runtime: row.runtime, sessionId: row.id, quietSince },
    })
    transition(75)
    expect(store.getSnapshot().history[0]?.quietSince).toBe(75)
    transition(null)
    expect(store.getSnapshot().history[0]?.quietSince).toBeUndefined()
    await store.searchHistory('')
    expect(store.getSnapshot().history).toEqual([])
  })

  it('applies a live clear to a search reply already in flight', async () => {
    const row = summary('slow-hit')
    const pending = deferred<ReturnType<typeof names>>()
    request.mockReturnValue(pending.promise)
    const search = store.searchHistory('hit')
    push(store, { method: 'session/quietChanged', params: { runtime: row.runtime, sessionId: row.id, quietSince: null } })
    pending.resolve(names({ ...row, quietSince: 75 }))
    await search
    expect(store.getSnapshot().history[0]).toMatchObject({ id: row.id })
    expect(store.getSnapshot().history[0]?.quietSince).toBeUndefined()
  })

  it('does not let a cleared query be overwritten by a slow search', async () => {
    const older = deferred<ReturnType<typeof names>>()
    request.mockImplementation(((method: HostMethodName) => {
      if (method === 'transcripts/searchPage') return older.promise
      if (method === 'session/index') return Promise.resolve({ data: [summary('reset-history')], nextCursor: null })
      return Promise.resolve(null)
    }) as never)

    await store.loadHistory({ reset: true })
    const first = store.searchHistory('slow')
    const clear = store.searchHistory('')
    await clear
    older.resolve(names(summary('slow-result')))
    await first

    expect(store.getSnapshot().history.map((row) => row.id)).toEqual(['reset-history'])
  })

  it('drops pending rows when their runtime is removed', async () => {
    const pending = deferred<ReturnType<typeof names>>()
    request.mockImplementation(((method: HostMethodName) =>
      method === 'transcripts/searchPage' ? pending.promise : Promise.resolve(null)) as never)

    const search = store.searchHistory('needle')
    push(store, { method: 'runtime/removed', params: { runtime: runtimeId('acp-cline') } } as unknown as WireNotification)
    pending.resolve(names(summary('needle of a removed runtime')))
    await search

    expect(store.getSnapshot().history).toEqual([])
  })

  it('filters search rows against the current runtime roster', async () => {
    const pending = deferred<ReturnType<typeof names>>()
    request.mockImplementation(((method: HostMethodName) =>
      method === 'transcripts/searchPage' ? pending.promise : Promise.resolve(null)) as never)

    const search = store.searchHistory('needle')
    push(store, {
      method: 'sync',
      params: { sessions: [], queues: [], tasks: [], health: [], runtimes: [], plugins: [], contributions: [] },
    } as unknown as WireNotification)
    pending.resolve(names(summary('orphaned needle')))
    await search

    expect(store.getSnapshot().history).toEqual([])
  })
  it('matches the displayed title across worktrees of one repository even when the desk names nothing', async () => {
    const rows = ['/work/storefront/.worktrees/lead', '/work/storefront/.worktrees/review'].map((cwd, i) => ({
      ...summary(`worktree-${i}`), cwd, title: i === 0 ? 'Lead' : 'Review',
      repo: { root: '/work/storefront', worktree: true },
    }))
    request.mockImplementation(((method: HostMethodName) => Promise.resolve(
      method === 'session/index' ? { data: rows, nextCursor: null } : method === 'transcripts/searchPage' ? names() : null
    )) as never)
    await store.loadHistory({ reset: true })
    await store.searchHistory('Lead')
    expect(store.getSnapshot().history.map(row => row.title)).toEqual(['Lead'])
  })

  it('matches a nested Seat nickname independently of its conversation title', async () => {
    const row = { ...summary('seat-conversation'), title: 'A different conversation title' }
    const key = sessionKey(row.runtime, row.id)
    const team: TeamState = { id: 'search-team', name: 'Build', root: '/repo', updatedAt: 1,
      members: [key], nicknames: { [key]: 'Writer 2' }, messaging: true, intents: [], channel: [] }
    push(store, { method: 'team/changed', params: { state: team } } as WireNotification)
    request.mockImplementation(((method: HostMethodName) => Promise.resolve(
      method === 'session/index' ? { data: [row], nextCursor: null } : method === 'transcripts/searchPage' ? names() : null
    )) as never)
    await store.loadHistory({ reset: true })
    await store.searchHistory('Writer 2')
    expect(store.getSnapshot().history.map(one => one.id)).toEqual([row.id])
  })

})
