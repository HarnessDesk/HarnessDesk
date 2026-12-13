import { beforeEach, describe, expect, it, vi } from 'vitest'

import { NO_LIMITS, runtimeId, sessionId, type GrantView, type HostMethodName } from '@harnessdesk/protocol'

import { AppStore } from './store'

/**
 * A person's limits on a conversation.
 *
 * The window only asks; the host decides and says what it now holds, which the window reads back from the conversation's settings.
 * What the window owes the person is the sentence when the host refuses, because a switch that goes back by itself says nothing.
 */

const CODEX = runtimeId('codex')
const ID = sessionId('s-1')

let store: AppStore
let calls: { method: HostMethodName; params: unknown }[]
let answer: (params: unknown) => unknown

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  calls = []
  answer = () => null
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
    calls.push({ method, params })
    return answer(params)
  }) as never)
})

describe('setting a conversation\'s limits', () => {
  it('asks the host to set what it was given, and says nothing when the host does', async () => {
    const grant = { ...NO_LIMITS, write: ['/w'] }
    await store.setGrant(CODEX, ID, grant)
    expect(calls).toEqual([{ method: 'session/grant/set', params: { runtime: CODEX, sessionId: ID, grant } }])
    expect(store.getSnapshot().notices).toEqual([])
  })

  it('asks the host to clear them with null, not with a grant that narrows nothing', async () => {
    await store.setGrant(CODEX, ID, null)
    expect(calls).toEqual([{ method: 'session/grant/set', params: { runtime: CODEX, sessionId: ID, grant: null } }])
  })

  it('tells the person the host\'s own sentence when it refuses', async () => {
    answer = () => { throw new Error('Choose folders this conversation works in: /elsewhere is outside them.') }
    await store.setGrant(CODEX, ID, { ...NO_LIMITS, write: ['/elsewhere'] })
    const notice = store.getSnapshot().notices.at(-1)
    expect(notice?.level).toBe('error')
    expect(notice?.message).toBe('Choose folders this conversation works in: /elsewhere is outside them.')
  })

  it('tells the person in plain words when the wire itself rejected the request', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    answer = () => { throw new Error('message.params.grant.write: expected array, got string') }
    await store.setGrant(CODEX, ID, { ...NO_LIMITS, write: ['/w'] })
    expect(store.getSnapshot().notices.at(-1)?.message).toBe('HarnessDesk hit an internal error; details are in the log.')
    logged.mockRestore()
  })
})

describe('asking which limits a conversation holds', () => {
  const view: GrantView = { grant: null, source: 'none', editable: true, pending: false, dims: {} }

  it('asks the host about this conversation and returns what it answers', async () => {
    answer = () => view
    expect(await store.grantView(CODEX, ID)).toEqual(view)
    expect(calls).toEqual([{ method: 'session/grant', params: { runtime: CODEX, sessionId: ID } }])
  })

  it('says nothing, and tells the person nothing, when the host cannot answer', async () => {
    answer = () => { throw new Error('No such conversation') }
    expect(await store.grantView(CODEX, ID)).toBeNull()
    expect(store.getSnapshot().notices).toEqual([])
  })
})
