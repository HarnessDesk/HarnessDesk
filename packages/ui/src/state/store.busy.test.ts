import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  runtimeId,
  sessionId,
  sessionKey,
  type HostMethodName,
  type Session,
} from '@harnessdesk/protocol'

import { AppStore } from './store'

/**
 * A conversation that is open somewhere else.
 *
 * Agents that keep their conversations on disk allow one live writer each, so
 * a conversation open in another account — or in the agent's own desktop app,
 * or a terminal — cannot be continued here. That is not a broken conversation:
 * the read succeeded, the transcript is on screen and whole, and the agent
 * will happily make a copy of it while the original is held.
 *
 * What used to happen was a toast quoting the agent about locks and writers,
 * over a transcript that looked perfectly fine, with nothing to do about it.
 */

const RUNTIME = runtimeId('codex')
const ID = sessionId('01a04ec8-90f2-70b0')
const KEY = sessionKey(RUNTIME, ID)

const session = (overrides: Partial<Session> = {}): Session => ({
  id: ID,
  runtime: RUNTIME,
  cwd: '/w',
  status: { type: 'idle' },
  createdAt: 0,
  updatedAt: 0,
  turns: [],
  itemsLoaded: true,
  ...overrides,
})

const busy = (message: string): Error =>
  Object.assign(new Error(message), { code: 'sessionBusy' })

let store: AppStore
let answers: Partial<Record<HostMethodName, unknown>>
let refusals: Partial<Record<HostMethodName, Error>>
let asked: HostMethodName[]
let parameters: unknown[]

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  answers = {}
  refusals = {}
  asked = []
  parameters = []
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
    asked.push(method)
    parameters.push(params)
    const refusal = refusals[method]
    if (refusal) throw refusal
    return answers[method] ?? null
  }) as never)
})

describe('opening a conversation another writer holds', () => {
  beforeEach(() => {
    answers['session/read'] = session()
    refusals['session/resume'] = busy(
      'This conversation is already open in your Jane-Work account, which is the only one that can continue it.',
    )
  })

  it('keeps the transcript it already painted', async () => {
    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().sessions.get(KEY)).toBeDefined()
  })

  it('says which account has it, in that account’s own name', async () => {
    await store.openSession(ID, { runtime: RUNTIME })

    const notice = store.getSnapshot().notices.at(-1)
    expect(notice?.level).toBe('error')
    expect(notice?.message).toContain('Jane-Work')
  })

  it('offers the copy the agent will actually make', async () => {
    await store.openSession(ID, { runtime: RUNTIME })

    const notice = store.getSnapshot().notices.at(-1)
    expect(notice?.action?.label).toBe('Continue in a copy')

    answers['session/fork'] = session({ id: sessionId('01a04ee7-d069') })
    notice?.action?.run()
    await vi.waitFor(() => expect(asked).toContain('session/fork'))
  })

  it('says so on a layout restore too, rather than emptying the pane', async () => {
    // Every other reopen failure is history the backend no longer holds, and
    // nagging about it on each launch is noise. This one is not history: the
    // conversation is right there, in the other window.
    await store.openSession(ID, { runtime: RUNTIME, restoring: true })

    const notice = store.getSnapshot().notices.at(-1)
    expect(notice?.message).toContain('Jane-Work')
    expect(notice?.action?.label).toBe('Continue in a copy')
  })
})

describe('opening a conversation its agent has archived', () => {
  it('offers to unarchive it, and opens it once that is done', async () => {
    answers['session/read'] = session()
    refusals['session/resume'] = Object.assign(new Error('This conversation is archived in Codex. Unarchive it to continue it.'), { code: 'sessionArchived' })
    await store.openSession(ID, { runtime: RUNTIME })

    const notice = store.getSnapshot().notices.at(-1)
    expect(notice?.message).toBe('This conversation is archived in Codex. Unarchive it to continue it.')
    expect(notice?.action?.label).toBe('Unarchive')
    expect(store.getSnapshot().sessions.get(KEY)).toBeDefined()

    delete refusals['session/resume']
    answers['session/resume'] = session()
    asked = []
    notice?.action?.run()
    await vi.waitFor(() => expect(asked).toContain('session/resume'))
    expect(asked.indexOf('session/archive')).toBeGreaterThanOrEqual(0)
    expect(asked.indexOf('session/archive')).toBeLessThan(asked.indexOf('session/resume'))
  })

  it('names the conversation, since the notice stays while the person looks at another one', async () => {
    answers['session/read'] = session({ title: 'Add a dark look' })
    refusals['session/resume'] = Object.assign(new Error('This conversation is archived in Codex. Unarchive it to continue it.'), { code: 'sessionArchived' })
    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().notices.at(-1)?.message).toBe('“Add a dark look” is archived in Codex. Unarchive it to continue it.')
  })

  it('names one that was never given a title by its first words, as its row does', async () => {
    answers['session/read'] = session({ title: null, preview: 'Make a launch clip' })
    refusals['session/resume'] = Object.assign(new Error('This conversation is archived in Codex. Unarchive it to continue it.'), { code: 'sessionArchived' })
    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().notices.at(-1)?.message).toBe('“Make a launch clip” is archived in Codex. Unarchive it to continue it.')
  })

  it('makes the offer once however often it is opened, and takes it away when it opens', async () => {
    answers['session/read'] = session()
    refusals['session/resume'] = Object.assign(new Error('This conversation is archived in Codex.'), { code: 'sessionArchived' })
    await store.openSession(ID, { runtime: RUNTIME, restoring: true })
    await store.openSession(ID, { runtime: RUNTIME })
    const offers = () => store.getSnapshot().notices.filter(notice => notice.action?.label === 'Unarchive')
    expect(offers()).toHaveLength(1)

    delete refusals['session/resume']
    answers['session/resume'] = session()
    await store.openSession(ID, { runtime: RUNTIME })
    expect(offers()).toHaveLength(0)
  })

  it('opens nothing when it could not be unarchived', async () => {
    answers['session/read'] = session()
    refusals['session/resume'] = Object.assign(new Error('This conversation is archived in Codex.'), { code: 'sessionArchived' })
    await store.openSession(ID, { runtime: RUNTIME })
    const notice = store.getSnapshot().notices.at(-1)
    refusals['session/archive'] = new Error('Codex is not running')
    asked = []
    notice?.action?.run()
    await vi.waitFor(() => expect(store.getSnapshot().notices.at(-1)?.message).toContain('Codex is not running'))
    expect(asked).not.toContain('session/resume')
  })
})

describe('every other reason a conversation will not reopen', () => {
  it('is still just a message, with nothing to offer', async () => {
    answers['session/read'] = session()
    refusals['session/resume'] = new Error('Codex could not reopen this conversation: Session not found')

    await store.openSession(ID, { runtime: RUNTIME })

    const notice = store.getSnapshot().notices.at(-1)
    expect(notice?.message).toContain('Session not found')
    expect(notice?.action).toBeUndefined()
  })
})

it('continues a refused reply in a single copy with the input sent only to the copy', async () => {
  const copy = sessionId('copy')
  const input = [{ type: 'text', text: 'Pick up the work here' }] as const
  answers['session/read'] = session()
  refusals['session/resume'] = busy('This conversation already has a writer.')
  await store.openSession(ID, { runtime: RUNTIME })
  refusals['turn/queue'] = busy('This conversation already has a writer.')
  answers['session/fork'] = session({ id: copy })
  await expect(store.queue(input, KEY)).resolves.toBe(false)
  const offers = store.getSnapshot().notices.filter(notice => notice.action?.label === 'Continue in a copy')
  expect(offers).toHaveLength(1)
  const action = offers[0]?.action
  action?.run()
  action?.run()
  await vi.waitFor(() => expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(RUNTIME, copy)))
  expect(asked).toEqual(expect.arrayContaining(['turn/queue', 'session/fork', 'turn/send']))
  expect(asked.filter(method => method === 'session/fork')).toHaveLength(1)
  expect(parameters[asked.indexOf('session/fork')]).toEqual({ runtime: RUNTIME, sessionId: ID })
  expect(parameters[asked.indexOf('turn/send')]).toEqual({ runtime: RUNTIME, sessionId: copy, input })
})
