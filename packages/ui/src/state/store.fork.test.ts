import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  runtimeId,
  sessionId,
  sessionKey,
  turnId,
  type HostMethodName,
  type RuntimeInfo,
  type Session,
  type Turn,
} from '@harnessdesk/protocol'

import { AppStore } from './store'

/**
 * A branch whose history the agent could not read arrives unloaded, and the
 * Codex adapter says to choose it in the sidebar to load it. Choosing a
 * conversation there is `openSession`, and nothing else reads a branch again:
 * `forkSession` shows it and reloads only the list. So choosing the branch
 * must ask the host for it even though it is the conversation on screen, and
 * fold in what comes back.
 */

const CODEX = runtimeId('codex')
const SOURCE = sessionId('source')
const BRANCH = sessionId('branch')

const turn = (id: string): Turn => ({
  id: turnId(id),
  items: [{ id: `${id}-ask`, type: 'userMessage', content: [{ type: 'text', text: 'Run the tests.' }] }] as never,
  status: 'completed',
  error: null,
})

const conversation = (id: typeof SOURCE, turns: readonly Turn[], itemsLoaded: boolean): Session => ({
  id,
  runtime: CODEX,
  cwd: '/w',
  status: { type: 'idle' },
  createdAt: 0,
  updatedAt: 0,
  turns,
  itemsLoaded,
})

let store: AppStore
let answers: Partial<Record<HostMethodName, unknown | ((params: unknown) => unknown)>>
let calls: { method: HostMethodName; params: unknown }[]

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  answers = {}
  calls = []
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
    calls.push({ method, params })
    const answer = answers[method]
    return (typeof answer === 'function' ? answer(params) : answer) ?? null
  }) as never)
})

describe('a branch that arrived without its history', () => {
  it('is read again when it is chosen in the sidebar, though it is the one on screen', async () => {
    const whole = [turn('t1'), turn('t2')]
    answers['session/list'] = { data: [], nextCursor: null }
    answers['session/read'] = (params: unknown) =>
      conversation((params as { sessionId: typeof SOURCE }).sessionId, whole, true)
    answers['session/resume'] = (params: unknown) =>
      conversation((params as { sessionId: typeof SOURCE }).sessionId, whole, true)
    await store.openSession(SOURCE, { runtime: CODEX })

    answers['session/fork'] = conversation(BRANCH, [], false)
    await store.forkSession()
    const key = sessionKey(CODEX, BRANCH)
    expect(store.getSnapshot().activeSessionKey).toBe(key)
    expect(store.getSnapshot().sessions.get(key)?.turns).toEqual([])

    calls = []
    // What pressing the branch's row does (`SessionTree`).
    await store.openSession(BRANCH, { runtime: CODEX })
    expect(calls.filter((call) => call.method === 'session/read').map((call) => call.params)).toEqual([
      { runtime: CODEX, sessionId: BRANCH, reopen: true },
    ])
    expect(store.getSnapshot().sessions.get(key)?.turns.map((entry) => String(entry.id))).toEqual(['t1', 't2'])
  })
})

describe('Fork where the agent cannot branch natively', () => {
  const declare = (fork: boolean) =>
    Object.assign(store.getSnapshot(), {
      runtimes: [{ id: CODEX, presentation: { name: 'Agent' }, capabilities: { fork } }] as unknown as RuntimeInfo[],
    })

  it('asks the agent to fork when it declares fork', async () => {
    declare(true)
    answers['session/fork'] = conversation(BRANCH, [], false)
    await store.forkSession(sessionKey(CODEX, SOURCE))
    expect(calls.map((call) => call.method)).toContain('session/fork')
  })

  it('carries the transcript into a draft in the same agent, leaving the source open', async () => {
    answers['session/list'] = { data: [], nextCursor: null }
    answers['session/read'] = (params: unknown) =>
      conversation((params as { sessionId: typeof SOURCE }).sessionId, [turn('t1')], true)
    answers['session/resume'] = answers['session/read']
    await store.openSession(SOURCE, { runtime: CODEX })
    declare(false)
    const key = sessionKey(CODEX, SOURCE)
    calls = []
    await store.forkSession(key)
    expect(calls.map((call) => call.method)).not.toContain('session/fork')
    expect(store.getSnapshot().draftHandoff).toMatchObject({ runtime: CODEX, sessionId: SOURCE, carry: 'transcript' })
    expect(store.getSnapshot().sessions.has(key)).toBe(true)
  })

  it('starts the copy in no folder when the source folder is gone', async () => {
    answers['session/list'] = { data: [], nextCursor: null }
    answers['session/read'] = (params: unknown) =>
      conversation((params as { sessionId: typeof SOURCE }).sessionId, [turn('t1')], true)
    answers['session/resume'] = answers['session/read']
    await store.openSession(SOURCE, { runtime: CODEX })
    declare(false)
    Object.assign(store.getSnapshot(), { foldersGone: new Map([['/w', { reason: 'gone' }]]) as never })
    await store.forkSession(sessionKey(CODEX, SOURCE))
    expect(store.getSnapshot().draftHandoff?.cwd).toBeNull()
  })
})
