import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runtimeId, sessionKey, type CarryOnIncidentView, type HostMethodName, type SessionId, type WireNotification } from '@harnessdesk/protocol'

import { AppStore } from './store'

/**
 * The store's half of carry-on: the live incidents a card reads, the inbox's
 * kept copy of each state worth reading later, and an "Always do this"
 * answer mirrored at the level the incident named.
 */

const RUNTIME = runtimeId('alpha')
const SESSION = 'thread-1' as SessionId
const KEY = sessionKey(RUNTIME, SESSION)

const incident = (patch: Partial<CarryOnIncidentView> = {}): CarryOnIncidentView => ({
  incidentId: 'incident-1',
  runtime: RUNTIME,
  sessionId: SESSION,
  owner: 'chat',
  state: 'asked',
  cause: 'credits',
  from: { name: 'Alpha', account: 'work' },
  openedAt: Date.now(),
  choices: { wait: false },
  others: [],
  alwaysScope: 'desk',
  ...patch,
})

let store: AppStore
let request: ReturnType<typeof vi.fn>
let answers: Partial<Record<HostMethodName, unknown>>

const push = (next: CarryOnIncidentView | null): void => {
  const transport = store.transport as unknown as { handlers: { onNotification(notification: WireNotification): void } }
  transport.handlers.onNotification({ method: 'carryOn/changed', params: { key: { runtime: RUNTIME, sessionId: SESSION }, incident: next } } as WireNotification)
}

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  answers = {}
  request = vi.fn(async (method: HostMethodName, params?: unknown) => {
    const answer = answers[method]
    if (answer instanceof Error) throw answer
    if (typeof answer === 'function') return (answer as (params: unknown) => Promise<unknown>)(params)
    return answer ?? null
  })
  vi.spyOn(store.transport, 'request').mockImplementation(request as never)
  // The kept inbox and the notice policy have answered; one test below holds them back.
  Object.assign(store.getSnapshot(), { preferencesLoaded: true })
})

/** A request answered when the test says, to put a push in the middle of it. */
const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const status = (next: 'open' | 'reconnecting'): void =>
  (store.transport as unknown as { handlers: { onStatus(status: string): void } }).handlers.onStatus(next)

/** A wire refusal as the transport hands it on: its sentence, its code and its data. */
const refusal = (message: string, code: string, data: unknown): Error => Object.assign(new Error(message), { code, data })

describe('carry-on in the store', () => {
  it('reads every live incident on connect, and keeps what it holds when the host cannot say', async () => {
    answers['carryOn/list'] = { incidents: [incident()] }
    await store.loadCarryOn()
    expect(store.getSnapshot().carryOnIncidents.get(KEY)?.state).toBe('asked')
    answers['carryOn/list'] = new Error('not available yet')
    await store.loadCarryOn()
    expect(store.getSnapshot().carryOnIncidents.size).toBe(1)
  })

  it('one read on connect serves chats and seats: a seat’s question goes to the seats’ state, and no second list is sent', async () => {
    const seat = incident({ incidentId: 'incident-seat', sessionId: 'seat-thread' as SessionId, owner: 'seat' })
    answers['carryOn/list'] = { incidents: [incident(), seat] }
    status('open')
    await vi.waitFor(() => expect(store.getSnapshot().seatCarryOn.size).toBe(1))
    expect(store.getSnapshot().seatCarryOn.get(sessionKey(RUNTIME, seat.sessionId))?.incidentId).toBe('incident-seat')
    expect(store.getSnapshot().carryOnIncidents.get(KEY)?.owner).toBe('chat')
    expect(request.mock.calls.filter(([method]) => method === 'carryOn/list')).toHaveLength(1)
  })

  it('keeps one inbox copy per state, opens the conversation from it, and marks the question read once answered', () => {
    push(incident())
    push(incident())
    const asked = store.getSnapshot().inbox.filter(entry => entry.kind === 'usage:carry-on')
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ id: 'carry-on:incident-1:asked', tone: 'warning', read: false, from: { runtime: RUNTIME, sessionId: SESSION, name: 'Alpha' } })
    expect(asked[0]!.title).toBe('Alpha · work reached its usage limit. Choose how to carry on.')

    push(incident({ state: 'moved', to: { name: 'Alpha', account: 'personal' }, mode: 'sameThread' }))
    const inbox = store.getSnapshot().inbox
    expect(inbox.find(entry => entry.id === 'carry-on:incident-1:asked')?.read).toBe(true)
    expect(inbox.find(entry => entry.id === 'carry-on:incident-1:moved')).toMatchObject({ tone: 'info', title: 'Alpha · work reached its usage limit. Continued on Alpha · personal.' })

    push(null)
    expect(store.getSnapshot().carryOnIncidents.has(KEY)).toBe(false)
  })

  it('keeps the inbox copy unread when a successful reply clears the card', () => {
    push(incident())
    const transport = store.transport as unknown as { handlers: { onNotification(notification: WireNotification): void } }
    transport.handlers.onNotification({ method: 'carryOn/changed', params: {
      key: { runtime: RUNTIME, sessionId: SESSION }, incident: null, resolvedByReply: true,
    } } as WireNotification)
    expect(store.getSnapshot().carryOnIncidents.has(KEY)).toBe(false)
    expect(store.getSnapshot().inbox).toMatchObject([{ id: 'carry-on:incident-1:asked', read: false }])
  })

  it('a conversation that went on and ran out again asks anew: its question is kept beside the first', () => {
    push(incident())
    push(incident({ question: 1 }))
    const kept = () => store.getSnapshot().inbox.filter(entry => entry.kind === 'usage:carry-on').map(entry => [entry.id, entry.read]).sort()
    expect(kept()).toEqual([['carry-on:incident-1:1:asked', false], ['carry-on:incident-1:asked', true]])
    push(incident({ question: 1 }))
    expect(kept()).toHaveLength(2)
    push(null)
    expect(kept()).toEqual([['carry-on:incident-1:1:asked', true], ['carry-on:incident-1:asked', true]])
  })

  it('a limit that has reset is a second question: kept once, unread, and the first is settled', () => {
    push(incident())
    const back = incident({ choices: { ...incident().choices, wait: false, continue: true } })
    push(back)
    push(back)
    const kept = () => store.getSnapshot().inbox.filter(entry => entry.kind === 'usage:carry-on')
    expect(kept().map(entry => [entry.id, entry.read]).sort()).toEqual([['carry-on:incident-1:asked', true], ['carry-on:incident-1:back', false]])
    expect(kept().find(entry => !entry.read)).toMatchObject({ tone: 'warning', title: 'Alpha · work’s usage limit has reset. Continue when you’re ready.' })
    push(null)
    expect(kept().every(entry => entry.read)).toBe(true)
  })

  it('leaves a seat’s and a Lead chat’s incident to their own surfaces', () => {
    push(incident({ owner: 'seat' }))
    push(incident({ owner: 'lead', state: 'stopped' }))
    expect(store.getSnapshot().carryOnIncidents.get(KEY)?.owner).toBe('lead')
    expect(store.getSnapshot().inbox.some(entry => entry.kind === 'usage:carry-on')).toBe(false)
  })

  it('mirrors "Always do this" at the desk or at the agent, as the incident said', async () => {
    push(incident())
    answers['carryOn/decide'] = { incident: incident({ state: 'stopped' }) }
    await store.decideCarryOn({ incidentId: 'incident-1', choice: 'stop', always: true })
    expect(store.getSnapshot().carryOnPolicy).toEqual({ onLimit: 'stop', otherAgents: true })
    expect(request).toHaveBeenCalledWith('carryOn/decide', { incidentId: 'incident-1', choice: 'stop', always: true }, expect.objectContaining({ onSend: expect.any(Function) }))

    push(incident({ incidentId: 'incident-2', alwaysScope: 'agent' }))
    answers['carryOn/decide'] = { incident: incident({ incidentId: 'incident-2', state: 'waiting-reset', alwaysScope: 'agent' }) }
    await store.decideCarryOn({ incidentId: 'incident-2', choice: 'wait', always: true })
    expect(store.getSnapshot().accountPools[RUNTIME]?.whenOut).toBe('wait')
    expect(store.getSnapshot().carryOnPolicy.onLimit).toBe('stop')
  })

  it('mirrors a move to another agent as its rule, and no rule at all for another account of the same one', async () => {
    const both: Partial<CarryOnIncidentView> = { others: [{ runtime: runtimeId('beta'), name: 'Beta', mode: 'handoff', tier: 0 }, { runtime: runtimeId('alpha-2'), name: 'Alpha', account: 'personal', mode: 'sameThread', tier: 0, sameAgent: true }] }
    push(incident(both))
    answers['carryOn/decide'] = { incident: incident({ state: 'moved' }) }
    await store.decideCarryOn({ incidentId: 'incident-1', choice: 'switch', always: true, target: runtimeId('alpha-2') })
    expect(store.getSnapshot().carryOnPolicy).toEqual({ onLimit: 'ask', otherAgents: true })

    push(incident({ incidentId: 'incident-2', ...both }))
    answers['carryOn/decide'] = { incident: incident({ incidentId: 'incident-2', state: 'moved' }) }
    await store.decideCarryOn({ incidentId: 'incident-2', choice: 'switch', always: true, target: runtimeId('beta') })
    expect(store.getSnapshot().carryOnPolicy).toEqual({ onLimit: 'handoff', otherAgents: true })
  })

  it('throws a refusal for the card to say, and changes nothing', async () => {
    push(incident())
    answers['carryOn/decide'] = new Error('That account no longer has room.')
    await expect(store.decideCarryOn({ incidentId: 'incident-1', choice: 'switch', always: true })).rejects.toThrow('no longer has room')
    expect(store.getSnapshot().carryOnIncidents.get(KEY)?.state).toBe('asked')
    expect(store.getSnapshot().carryOnPolicy.onLimit).toBe('ask')
  })

  it('reads the desk rule from preferences, and writes it whole', async () => {
    answers['app/state/get'] = { carryOn: { onLimit: 'wait', otherAgents: false } }
    await store.loadCarryOnPolicy()
    expect(store.getSnapshot().carryOnPolicy).toEqual({ onLimit: 'wait', otherAgents: false })
    await store.setCarryOnPolicy({ onLimit: 'handoff', otherAgents: true })
    expect(request).toHaveBeenCalledWith('app/state/set', expect.objectContaining({ patch: { carryOn: { onLimit: 'handoff', otherAgents: true } } }))
  })

  it('binds "Switch to B" to B: the answer carries the target the card named', async () => {
    push(incident())
    answers['carryOn/decide'] = { incident: incident({ state: 'moved' }) }
    await store.decideCarryOn({ incidentId: 'incident-1', choice: 'switch', always: false, target: runtimeId('alpha-2') })
    expect(request).toHaveBeenCalledWith('carryOn/decide', { incidentId: 'incident-1', choice: 'switch', always: false, target: 'alpha-2' }, expect.objectContaining({ onSend: expect.any(Function) }))
  })

  describe('one press goes to the chat that goes on', () => {
    const THERE = { runtime: runtimeId('beta'), sessionId: 'thread-9' as SessionId }
    const press = { incidentId: 'incident-1', choice: 'switch', always: false, target: THERE.runtime } as const
    /** The question pressed in the conversation on screen, answered when the test says. */
    const pressed = () => {
      // Shown at once, and still reading: what is on screen is all that counts here.
      answers['session/read'] = () => new Promise(() => {})
      const go = store.openSession.bind(store)
      void go(SESSION, { runtime: RUNTIME })
      push(incident())
      const answer = deferred<unknown>()
      answers['carryOn/decide'] = () => answer.promise
      const open = vi.spyOn(store, 'openSession').mockResolvedValue(true)
      return { go, open, decided: store.decideCarryOn(press), answer: (next: CarryOnIncidentView) => answer.resolve({ incident: next }) }
    }

    it('to the new conversation of a handoff', async () => {
      const { open, decided, answer } = pressed()
      expect(open).not.toHaveBeenCalled()
      answer(incident({ state: 'moved', mode: 'handoff', link: THERE }))
      await decided
      expect(open).toHaveBeenCalledExactlyOnceWith(THERE.sessionId, { runtime: THERE.runtime })
    })

    it('to the same thread under the other account', async () => {
      const { open, decided, answer } = pressed()
      answer(incident({ state: 'moved', mode: 'sameThread', runtime: runtimeId('alpha-2') }))
      await decided
      expect(open).toHaveBeenCalledExactlyOnceWith(SESSION, { runtime: 'alpha-2' })
    })

    it('unless the person has gone to another conversation meanwhile', async () => {
      const { go, open, decided, answer } = pressed()
      void go('thread-2' as SessionId, { runtime: RUNTIME })
      answer(incident({ state: 'moved', mode: 'handoff', link: THERE }))
      await decided
      expect(open).not.toHaveBeenCalled()
    })

    it('unless the person has opened a page over it meanwhile', async () => {
      const { open, decided, answer } = pressed()
      store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'permissions' } } as never)
      answer(incident({ state: 'moved', mode: 'handoff', link: THERE }))
      await decided
      expect(open).not.toHaveBeenCalled()
    })

    it('and stays where it is when nothing went on', async () => {
      const { open, decided, answer } = pressed()
      answer(incident({ state: 'asked', note: 'The handoff may already have taken effect; its markers remain protected.', link: THERE }))
      await decided
      expect(open).not.toHaveBeenCalled()
    })
  })

  it('applies the incident a stale refusal carries before saying it, and never retries', async () => {
    push(incident())
    // The host's candidates moved on: the card is redrawn with the ones it has now.
    const now = incident({ others: [{ runtime: runtimeId('beta'), name: 'Beta', mode: 'handoff', tier: 0 }] })
    answers['carryOn/decide'] = refusal('That account is no longer a candidate.', 'carryOnStale', { incident: now })
    await expect(store.decideCarryOn({ incidentId: 'incident-1', choice: 'switch', always: false, target: runtimeId('alpha-2') })).rejects.toThrow('no longer a candidate')
    expect(store.getSnapshot().carryOnIncidents.get(KEY)?.others).toEqual(now.others)

    // Answered in another window: the refusal says there is nothing left to ask, and the card goes.
    answers['carryOn/decide'] = refusal('This was already answered.', 'carryOnStale', { incident: null })
    await expect(store.decideCarryOn({ incidentId: 'incident-1', choice: 'stop', always: true })).rejects.toThrow('already answered')
    expect(store.getSnapshot().carryOnIncidents.has(KEY)).toBe(false)
    expect(store.getSnapshot().inbox.find(entry => entry.id === 'carry-on:incident-1:asked')?.read).toBe(true)
    expect(request.mock.calls.filter(([method]) => method === 'carryOn/decide')).toHaveLength(2)
    expect(store.getSnapshot().carryOnPolicy.onLimit).toBe('ask')
  })

  it('a list read across a push keeps the push, whichever way it went', async () => {
    push(incident())
    const read = deferred<unknown>()
    answers['carryOn/list'] = () => read.promise
    const loading = store.loadCarryOn()
    // Answered while the list was on its way: the list's older "asked" must not bring the card back.
    push(null)
    read.resolve({ incidents: [incident()] })
    await loading
    expect(store.getSnapshot().carryOnIncidents.has(KEY)).toBe(false)

    const again = deferred<unknown>()
    answers['carryOn/list'] = () => again.promise
    const second = store.loadCarryOn()
    // Opened while the list was on its way: a list from before it must not erase it.
    push(incident({ incidentId: 'incident-2' }))
    again.resolve({ incidents: [] })
    await second
    expect(store.getSnapshot().carryOnIncidents.get(KEY)?.incidentId).toBe('incident-2')
  })

  it('a list from a connection that dropped is not applied', async () => {
    const read = deferred<unknown>()
    answers['carryOn/list'] = () => read.promise
    const loading = store.loadCarryOn()
    status('reconnecting')
    read.resolve({ incidents: [incident()] })
    await loading
    expect(store.getSnapshot().carryOnIncidents.has(KEY)).toBe(false)
  })

  it('an answer that arrives after a newer push does not replace it', async () => {
    push(incident())
    const answer = deferred<unknown>()
    answers['carryOn/decide'] = () => answer.promise
    const deciding = store.decideCarryOn({ incidentId: 'incident-1', choice: 'switch', always: false, target: runtimeId('alpha-2') })
    push(incident({ state: 'moved', to: { name: 'Alpha', account: 'personal' }, mode: 'sameThread' }))
    answer.resolve({ incident: incident({ state: 'sending' }) })
    await deciding
    expect(store.getSnapshot().carryOnIncidents.get(KEY)?.state).toBe('moved')
  })

  it('an answer sent after a list set out outranks it, whichever comes back first', async () => {
    push(incident())
    // The list comes back first, still saying "asked"; the Stop sent after it set out must still land.
    const read = deferred<unknown>()
    answers['carryOn/list'] = () => read.promise
    const loading = store.loadCarryOn()
    const answer = deferred<unknown>()
    answers['carryOn/decide'] = () => answer.promise
    const deciding = store.decideCarryOn({ incidentId: 'incident-1', choice: 'stop', always: false })
    read.resolve({ incidents: [incident()] })
    await loading
    answer.resolve({ incident: incident({ state: 'stopped' }) })
    await deciding
    expect(store.getSnapshot().carryOnIncidents.get(KEY)?.state).toBe('stopped')

    // The other way round: the answer first, then the older list.
    push(incident({ incidentId: 'incident-2' }))
    const later = deferred<unknown>()
    answers['carryOn/list'] = () => later.promise
    const second = store.loadCarryOn()
    answers['carryOn/decide'] = { incident: incident({ incidentId: 'incident-2', state: 'stopped' }) }
    await store.decideCarryOn({ incidentId: 'incident-2', choice: 'stop', always: false })
    later.resolve({ incidents: [incident({ incidentId: 'incident-2' })] })
    await second
    expect(store.getSnapshot().carryOnIncidents.get(KEY)).toMatchObject({ incidentId: 'incident-2', state: 'stopped' })
  })

  it('a stale refusal to an answer sent after a list set out clears the card the list put back', async () => {
    push(incident())
    const read = deferred<unknown>()
    answers['carryOn/list'] = () => read.promise
    const loading = store.loadCarryOn()
    const answer = deferred<unknown>()
    answers['carryOn/decide'] = () => answer.promise
    const deciding = store.decideCarryOn({ incidentId: 'incident-1', choice: 'stop', always: false })
    read.resolve({ incidents: [incident()] })
    await loading
    answer.reject(refusal('This was already answered.', 'carryOnStale', { incident: null }))
    await expect(deciding).rejects.toThrow('already answered')
    expect(store.getSnapshot().carryOnIncidents.has(KEY)).toBe(false)
  })

  it('a list keeps the inbox in step: a question asked while away is kept, one answered while away is read', async () => {
    // A question kept before this window went away, answered elsewhere since.
    store.keep({ id: 'carry-on:incident-0:asked', kind: 'usage:carry-on', tone: 'warning', title: 'Alpha · work reached its usage limit. Choose how to carry on.', at: 1 })
    answers['carryOn/list'] = { incidents: [incident()] }
    await store.loadCarryOn()
    const inbox = store.getSnapshot().inbox
    expect(inbox.find(entry => entry.id === 'carry-on:incident-1:asked')).toMatchObject({ read: false })
    expect(inbox.find(entry => entry.id === 'carry-on:incident-0:asked')).toMatchObject({ read: true })
  })

  it('holds inbox work until the kept inbox and the notice policy have answered', async () => {
    Object.assign(store.getSnapshot(), { preferencesLoaded: false })
    push(incident())
    expect(store.getSnapshot().carryOnIncidents.get(KEY)?.state).toBe('asked')
    expect(store.getSnapshot().inbox.some(entry => entry.kind === 'usage:carry-on')).toBe(false)
    answers['app/state/get'] = { inbox: [] }
    await store.loadPreferences()
    expect(store.getSnapshot().inbox.find(entry => entry.id === 'carry-on:incident-1:asked')).toMatchObject({ read: false })
  })

  it('re-reads a kept copy an older desk wrote: a billing refusal says billing, and a Stop says the person stopped it (sam-38)', async () => {
    Object.assign(store.getSnapshot(), { preferencesLoaded: false })
    const from = { runtime: RUNTIME, sessionId: SESSION, name: 'Alpha' }
    answers['app/state/get'] = { inbox: [
      { id: 'carry-on:old:stopped', kind: 'usage:carry-on', tone: 'warning', title: 'Alpha reached its usage limit. The conversation stopped.', body: 'stopped at your answer', at: 1, read: true, from },
      { id: 'carry-on:limit:stopped', kind: 'usage:carry-on', tone: 'warning', title: 'Alpha reached its usage limit. The conversation stopped.', at: 2, read: false, from: { ...from, sessionId: 'thread-2' } },
    ] }
    // The first conversation's turn was refused for billing; the second's reached a real usage limit.
    answers['session/read'] = (async (params: { sessionId: string }) => ({ turns: [{ id: 't1', status: 'failed', error: { code: 'credits',
      message: params.sessionId === SESSION ? 'Alpha was refused for billing: Insufficient Balance.' : 'Alpha reached its usage limit.' } }] })) as never
    await store.loadPreferences()
    await vi.waitFor(() => expect(store.getSnapshot().inbox.find(entry => entry.id === 'carry-on:old:stopped')?.body).toBe('You stopped it'))
    const old = store.getSnapshot().inbox.find(entry => entry.id === 'carry-on:old:stopped')!
    expect(old).toMatchObject({ title: 'Alpha was refused for its account’s billing or balance. The conversation stopped.', read: true })
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith('session/read', { runtime: RUNTIME, sessionId: 'thread-2' }))
    expect(store.getSnapshot().inbox.find(entry => entry.id === 'carry-on:limit:stopped')?.title).toBe('Alpha reached its usage limit. The conversation stopped.')
  })

  /** The host's preferences, as a write leaves them: what a read made after the write answers. */
  const host = (initial: Record<string, unknown>) => {
    const prefs: Record<string, unknown> = { ...initial }
    const reads: ReturnType<typeof deferred<unknown>>[] = []
    let flowing = false
    // Each read is answered by the test, with the preferences as they stood when it was sent.
    answers['app/state/get'] = () => {
      const read = deferred<unknown>()
      const sent = { ...prefs }
      reads.push(read)
      if (flowing) read.resolve(undefined)
      return read.promise.then(() => sent)
    }
    /** From here on every read is answered as soon as it is sent. */
    const flow = (): void => {
      flowing = true
      for (const read of reads) read.resolve(undefined)
    }
    return { prefs, reads, flow }
  }

  it('reads both levels of the rule, and drops a read that a write here overtook', async () => {
    answers['app/state/get'] = { carryOn: { onLimit: 'wait', otherAgents: true }, accountPools: { alpha: { whenOut: 'stop' } } }
    await store.loadCarryOnPolicy()
    expect(store.getSnapshot().accountPools[RUNTIME]?.whenOut).toBe('stop')

    const { prefs, reads } = host({ carryOn: { onLimit: 'wait', otherAgents: true }, accountPools: { alpha: { whenOut: 'stop' } } })
    answers['app/state/set'] = (async () => { Object.assign(prefs, { accountPools: { alpha: { whenOut: 'handoff' } } }); return null }) as never
    const loading = store.loadCarryOnPolicy()
    store.setAccountPool(RUNTIME, { whenOut: 'handoff' })
    reads[0]!.resolve(undefined)
    // The overtaken read is asked again, and the second answer has the write in it.
    await vi.waitFor(() => expect(reads).toHaveLength(2))
    reads[1]!.resolve(undefined)
    await loading
    expect(store.getSnapshot().accountPools[RUNTIME]?.whenOut).toBe('handoff')
  })

  it('a read asked for while a write is in flight waits for it, and never undoes the selection shown', async () => {
    const { prefs, flow } = host({ carryOn: { onLimit: 'ask', otherAgents: true } })
    const write = deferred<unknown>()
    answers['app/state/set'] = () => write.promise
    const writing = store.setCarryOnPolicy({ onLimit: 'stop', otherAgents: true })
    expect(store.getSnapshot().carryOnPolicy.onLimit).toBe('stop')

    // Asked for while the write is out: nothing is read until it settles.
    flow()
    const reading = store.loadCarryOnPolicy()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(request.mock.calls.filter(([method]) => method === 'app/state/get')).toHaveLength(0)
    expect(store.getSnapshot().carryOnPolicy.onLimit).toBe('stop')

    Object.assign(prefs, { carryOn: { onLimit: 'stop', otherAgents: true } })
    write.resolve(null)
    await writing
    await reading
    expect(store.getSnapshot().carryOnPolicy.onLimit).toBe('stop')
  })

  it('a reconnect read that runs before a queued write flushes does not undo it', async () => {
    Object.assign(store.getSnapshot(), { status: 'open' })
    const write = deferred<unknown>()
    answers['app/state/set'] = () => write.promise
    answers['carryOn/list'] = { incidents: [] }
    const writing = store.setCarryOnPolicy({ onLimit: 'stop', otherAgents: true })
    status('reconnecting')
    // The host still has Ask: the queued write has not reached it yet.
    answers['app/state/get'] = { carryOn: { onLimit: 'ask', otherAgents: true } }
    status('open')
    await vi.waitFor(() => expect(request.mock.calls.filter(([method]) => method === 'app/state/get').length).toBeGreaterThan(0))
    await Promise.resolve()
    expect(store.getSnapshot().carryOnPolicy.onLimit).toBe('stop')
    answers['app/state/get'] = { carryOn: { onLimit: 'stop', otherAgents: true } }
    write.resolve(null)
    await writing
    await vi.waitFor(() => expect(request.mock.calls.filter(([method]) => method === 'app/state/get').length).toBeGreaterThan(1))
    expect(store.getSnapshot().carryOnPolicy.onLimit).toBe('stop')
  })

  it('reads the rules again on reconnect, so an "Always" the host wrote while the link was down is not undone', async () => {
    Object.assign(store.getSnapshot(), { status: 'open' })
    status('reconnecting')
    answers['app/state/get'] = { carryOn: { onLimit: 'ask', otherAgents: true }, accountPools: { alpha: { whenOut: 'stop' } } }
    answers['carryOn/list'] = { incidents: [] }
    status('open')
    await vi.waitFor(() => expect(store.getSnapshot().accountPools[RUNTIME]?.whenOut).toBe('stop'))
  })

  it('reads the rules again after a pending write, so a move made then writes the host’s rule, not the old one', async () => {
    // This window still holds another agent for Alpha; the host has Stop, written by an "Always" elsewhere.
    store.setAccountPool(RUNTIME, { whenOut: 'handoff' })
    await Promise.resolve()
    const { prefs, flow } = host({ accountPools: { alpha: { whenOut: 'stop' } } })
    const write = deferred<unknown>()
    answers['app/state/set'] = () => write.promise
    void store.setCarryOnPolicy({ onLimit: 'wait', otherAgents: true })

    // The agent page opens while the desk-rule write is out: its read waits, and the page stays held.
    let applied: boolean | undefined
    const reading = store.readCarryOnRules().then(value => { applied = value })
    flow()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(applied).toBeUndefined()
    expect(request.mock.calls.filter(([method]) => method === 'app/state/get')).toHaveLength(0)

    Object.assign(prefs, { carryOn: { onLimit: 'wait', otherAgents: true } })
    write.resolve(null)
    await reading
    expect(applied).toBe(true)
    expect(store.getSnapshot().accountPools[RUNTIME]?.whenOut).toBe('stop')

    // Move up, once the page is let go: the map it writes carries Stop.
    answers['app/state/set'] = null as never
    store.setAccountPool(RUNTIME, { order: [runtimeId('alpha-2'), RUNTIME] })
    const sets = request.mock.calls.filter(([method]) => method === 'app/state/set')
    expect(sets.at(-1)?.[1]).toEqual({ patch: { accountPools: { alpha: { whenOut: 'stop', order: [runtimeId('alpha-2'), RUNTIME] } } } })
  })

  it('says no read was applied when every try is overtaken', async () => {
    answers['app/state/get'] = (async () => {
      // Each read is overtaken by a write from this window before it lands.
      store.setAccountPool(RUNTIME, { whenOut: 'handoff' })
      return { accountPools: { alpha: { whenOut: 'stop' } } }
    }) as never
    expect(await store.readCarryOnRules()).toBe(false)
    expect(store.getSnapshot().accountPools[RUNTIME]?.whenOut).toBe('handoff')
  })
})

/**
 * The same ordering through the real Transport: on reconnect it announces
 * Open before it flushes what was queued, so the reconnect's list goes out
 * ahead of an answer made while the link was down.
 */
describe('carry-on over a reconnect', () => {
  class FakeSocket {
    static OPEN = 1
    static last: FakeSocket
    readyState = 0
    listeners = new Map<string, (event: unknown) => void>()
    sent: { id: number; method: string }[] = []
    constructor(_url: string) { FakeSocket.last = this }
    addEventListener(type: string, listener: (event: unknown) => void) { this.listeners.set(type, listener) }
    send(frame: string) { this.sent.push(JSON.parse(frame) as { id: number; method: string }) }
    close() { this.readyState = 3 }
    open() { this.readyState = 1; this.listeners.get('open')?.({}) }
    reply(value: unknown) { this.listeners.get('message')?.({ data: JSON.stringify(value) }) }
    drop() { this.readyState = 3; this.listeners.get('close')?.({}) }
    idOf(method: string) { return this.sent.filter(entry => entry.method === method).at(-1)!.id }
  }
  const original = globalThis.WebSocket
  afterEach(() => { globalThis.WebSocket = original; vi.useRealTimers() })
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

  const reconnectWithAnswer = async () => {
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const live = new AppStore('ws://localhost:0/')
    Object.assign(live.getSnapshot(), { preferencesLoaded: true })
    live.transport.connect()
    const first = FakeSocket.last
    first.open()
    first.reply({ id: first.idOf('carryOn/list'), ok: true, result: { incidents: [incident()] } })
    await settle()
    expect(live.getSnapshot().carryOnIncidents.get(KEY)?.state).toBe('asked')

    first.drop()
    // Answered while the link is down: the request waits in the queue.
    const deciding = live.decideCarryOn({ incidentId: 'incident-1', choice: 'stop', always: false })
    deciding.catch(() => {})
    vi.advanceTimersByTime(10_000)
    vi.useRealTimers()
    const second = FakeSocket.last
    second.open()
    const methods = second.sent.map(entry => entry.method)
    // The reconnect's list goes out first, the queued answer after it.
    expect(methods.indexOf('carryOn/list')).toBeLessThan(methods.indexOf('carryOn/decide'))
    // The list, read before the answer reached the host, still says "asked".
    second.reply({ id: second.idOf('carryOn/list'), ok: true, result: { incidents: [incident()] } })
    await settle()
    return { live, second, deciding }
  }

  it('an answer queued while the link was down outranks the list the reconnect sent ahead of it', async () => {
    const { live, second, deciding } = await reconnectWithAnswer()
    second.reply({ id: second.idOf('carryOn/decide'), ok: true, result: { incident: incident({ state: 'stopped' }) } })
    await deciding
    expect(live.getSnapshot().carryOnIncidents.get(KEY)?.state).toBe('stopped')
  })

  it('a stale refusal to that queued answer clears the card the list put back', async () => {
    const { live, second, deciding } = await reconnectWithAnswer()
    second.reply({ id: second.idOf('carryOn/decide'), ok: false, error: { code: 'carryOnStale', message: 'This was already answered.', data: { incident: null } } })
    await expect(deciding).rejects.toThrow('already answered')
    expect(live.getSnapshot().carryOnIncidents.has(KEY)).toBe(false)
  })
})
