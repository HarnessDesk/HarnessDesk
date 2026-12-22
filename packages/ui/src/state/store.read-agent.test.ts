import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type AgentEvent, type HostMethodName, type Session, type SessionId } from '@harnessdesk/protocol'

import '../panels/builtins'
import { AppStore, READ_DWELL_MS } from './store'

/**
 * Going through conversations reads each one and starts no agent (#2472).
 * The agent is started once the person has stayed, or reaches for the
 * composer, or there is work in the conversation already.
 */

const RUNTIME = runtimeId('reader')
const key = (id: string) => sessionKey(RUNTIME, sessionId(id))
const session = (id: string, over: Partial<Session> = {}): Session =>
  ({ id: sessionId(id), runtime: RUNTIME, cwd: '/w/app', title: `Title ${id}`, status: { type: 'idle' }, createdAt: 0, updatedAt: 0, turns: [], itemsLoaded: true, ...over }) as Session

let store: AppStore
let calls: { method: HostMethodName; params: { sessionId?: SessionId; reading?: true } }[]
let reads: Record<string, Session>
const resumes = () => calls.filter((call) => call.method === 'session/resume').map((call) => [String(call.params.sessionId), call.params.reading === true ? 'reading' : 'working'])
const browse = async (id: string): Promise<void> => {
  void store.openSession(sessionId(id), { runtime: RUNTIME, browsing: true })
  await vi.advanceTimersByTimeAsync(10)
}

beforeEach(async () => {
  vi.useFakeTimers()
  store = new AppStore('ws://localhost:0/')
  calls = []
  reads = {}
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { sessionId?: SessionId }) => {
    calls.push({ method, params })
    if (method === 'app/state/get') return {}
    if (method === 'session/read') return reads[String(params.sessionId)] ?? session(String(params.sessionId))
    if (method === 'session/resume') return session(String(params.sessionId), { options: [{ id: 'model', type: 'select', label: 'Model', currentValue: 'large', choices: [] }] as never })
    return null
  }) as never)
  await store.loadPreferences()
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('going through conversations', () => {
  it('reads each one and starts an agent only for the one the person stays in', async () => {
    for (const id of ['a', 'b', 'c', 'd']) await browse(id)
    expect(calls.filter((call) => call.method === 'session/read')).toHaveLength(4)
    expect(store.getSnapshot().sessions.get(key('d'))?.title).toBe('Title d')
    expect(store.getSnapshot().loadingSessions.size).toBe(0)
    await vi.advanceTimersByTimeAsync(READ_DWELL_MS + 50)
    expect(resumes()).toEqual([['d', 'reading']])
    expect(store.getSnapshot().sessions.get(key('d'))?.options).toHaveLength(1)
  })

  it('starts it at once when they reach for the composer, as somebody about to work', async () => {
    await browse('a')
    store.reachFor(key('a'))
    await vi.advanceTimersByTimeAsync(10)
    expect(resumes()).toEqual([['a', 'working']])
    store.reachFor(key('a'))
    await vi.advanceTimersByTimeAsync(READ_DWELL_MS + 50)
    expect(resumes()).toHaveLength(1)
  })

  it('counts reaching for it while it is still being read', async () => {
    void store.openSession(sessionId('a'), { runtime: RUNTIME, browsing: true })
    store.reachFor(key('a'))
    await vi.advanceTimersByTimeAsync(10)
    expect(resumes()).toEqual([['a', 'working']])
  })

  it('says so once when they start to work in one that was only read', async () => {
    await browse('a')
    await vi.advanceTimersByTimeAsync(READ_DWELL_MS + 50)
    store.reachFor(key('a'))
    store.reachFor(key('a'))
    await vi.advanceTimersByTimeAsync(10)
    expect(resumes()).toEqual([['a', 'reading'], ['a', 'working']])
    expect(store.getSnapshot().sessions.get(key('a'))?.title).toBe('Title a')
  })

  it('attaches at once where there is work', async () => {
    reads = {
      turn: session('turn', { status: { type: 'active' } }),
      helpers: session('helpers', { status: { type: 'idle', subagentsRunning: true } }),
    }
    const event = (value: AgentEvent) => (store as unknown as { transport: { handlers: { onEvent(runtime: string, event: AgentEvent): void } } }).transport.handlers.onEvent(RUNTIME, value)
    event({ type: 'approval/requested', approval: { id: 'q', sessionId: sessionId('asks'), requestedAt: 0, type: 'permission', summary: 'Run it?', options: [] } } as never)
    event({ type: 'session/tasks', sessionId: sessionId('job'), tasks: [{ id: 't', label: 'Build', state: 'running' }] } as never)
    for (const id of ['turn', 'helpers', 'asks', 'job']) await browse(id)
    expect(resumes().map(([id]) => id)).toEqual(['turn', 'helpers', 'asks', 'job'])
  })

  it('attaches when work begins while they are still looking', async () => {
    await browse('a')
    ;(store as unknown as { transport: { handlers: { onEvent(runtime: string, event: AgentEvent): void } } }).transport.handlers.onEvent(RUNTIME, { type: 'session/status', sessionId: sessionId('a'), status: { type: 'active' } })
    await vi.advanceTimersByTimeAsync(10)
    expect(resumes()).toHaveLength(1)
  })

  it('opens one left too early when it comes back on screen by itself', async () => {
    await browse('a')
    await browse('b')
    await vi.advanceTimersByTimeAsync(READ_DWELL_MS + 50)
    expect(resumes()).toEqual([['b', 'reading']])
    store.showViewIn('main', { kind: 'conversation', session: key('a') })
    expect(store.getSnapshot().activeSessionKey).toBe(key('a'))
    await vi.advanceTimersByTimeAsync(READ_DWELL_MS + 100)
    expect(resumes().map(([id]) => id)).toEqual(['b', 'a'])
  })

  it('opens anything else as before', async () => {
    void store.openSession(sessionId('a'), { runtime: RUNTIME })
    await vi.advanceTimersByTimeAsync(10)
    expect(resumes()).toEqual([['a', 'reading']])
  })
})
