import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { continueStoppedTurnContent, itemId, REJECTED_KEY_MESSAGE, runtimeId, sessionId, sessionKey, turnId, type CarryOnIncidentView, type GoalView, type RuntimeInfo, type Session, type Turn } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { CarryOnNotice } from './CarryOnNotice'
import { TurnTail } from './TurnTail'

/**
 * The line under a turn, and what a turn says when it has nothing to show.
 *
 * A failed turn names its reason with the alert every failed action uses, so
 * it reads, and is announced, the way a failed commit or checkout is. A turn
 * that finished silently says so in the same drawing, but politely: it
 * interrupts nothing, because nothing the person did was refused.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

it('keeps a wrapped answer readable while disabling its retry dispatch', async () => {
  const key = sessionKey('fake', 'kept-answer')
  const snapshot = { ...emptySnapshot(), activeSessionKey: key, goals: new Map([['record', {
    goal: { state: 'wrapped' }, members: [], receipt: { members: [{ session: { runtime: 'fake', sessionId: 'kept-answer' } }] },
  } as unknown as GoalView]]) }
  const queue = vi.fn()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, queue } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><TurnTail turn={{ id: turnId('answer'), items: [], status: 'completed' } as unknown as Turn} session={{ turns: [] } as unknown as Session} answer="The work is finished." /></StoreProvider>))
  const retry = container.querySelector<HTMLButtonElement>('button[aria-label="Ask the runtime to try again"]')!
  expect(retry.disabled).toBe(true)
  expect(retry.title).toBe('This Team is wrapped')
  act(() => retry.click())
  expect(queue).not.toHaveBeenCalled()
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="Copy this message"]')?.disabled).toBe(false)
})

const render = async (turn: Turn) => {
  const snapshot = { ...emptySnapshot(), status: 'open' } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, setDetailsTab: vi.fn() } as unknown as AppStore
  const session = { cwd: '/work/storefront', turns: [turn], usage: null } as unknown as Session
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <TurnTail turn={turn} session={session} />
      </StoreProvider>,
    )
  })
  return container.querySelector<HTMLElement>('[data-slot="alert"]')
}

it('names the reason a turn failed with the alert every failed action uses', async () => {
  const alert = await render({
    id: turnId('t1'),
    items: [],
    status: 'failed',
    diff: null,
    error: { message: 'Internal error: the session is owned by another process', retrying: true },
  } as Turn)

  expect(alert?.getAttribute('role')).toBe('alert')
  expect(alert?.querySelector('[data-slot="alert-content"]')?.textContent).toBe(
    'Internal error: the session is owned by another process Retrying…',
  )
})

it('says a silent turn ended with nothing, in the same drawing, without interrupting', async () => {
  const alert = await render({ id: turnId('t1'), items: [], status: 'completed', diff: null } as Turn)

  expect(alert?.getAttribute('role')).toBe('status')
  expect(alert?.textContent).toBe('The runtime finished this turn without any output.')
})

it('leaves only actions and time visible, with the turn figures on the time tooltip', () => {
  vi.useFakeTimers()
  const completedAt = Date.UTC(2026, 8, 18, 20, 15)
  const turn: Turn = {
    id: turnId('turn-1'),
    status: 'completed',
    durationMs: 25_000,
    completedAt,
    diff: null,
    items: [
      {
        id: 'command-1', type: 'command', command: 'pnpm test', cwd: '/work', origin: 'agent',
        actions: [{ type: 'unknown', command: 'pnpm test' }], status: 'failed', exitCode: 1, output: 'failed',
      } as never,
      { id: 'answer-1', type: 'assistantMessage', text: 'I found the cause.', phase: 'final' } as never,
    ],
  }
  const session = {
    id: sessionId('session-1'),
    runtime: runtimeId('codex'),
    cwd: '/work',
    status: { type: 'idle' },
    createdAt: completedAt - 60_000,
    updatedAt: completedAt,
    turns: [turn],
    itemsLoaded: true,
    usage: {
      total: { totalTokens: 2400, inputTokens: 2000, cachedInputTokens: 1800, cacheWriteTokens: 100, outputTokens: 400, reasoningOutputTokens: 0 },
      last: { totalTokens: 1200, inputTokens: 1000, cachedInputTokens: 900, cacheWriteTokens: 100, outputTokens: 200, reasoningOutputTokens: 0 },
    },
  } as Session
  const snapshot = emptySnapshot()
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    queue: vi.fn(),
    notice: vi.fn(),
  } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TurnTail turn={turn} session={session} answer="I found the cause." />
      </StoreProvider>,
    )
  })

  expect(container.textContent).not.toContain('1 command')
  expect(container.textContent).not.toContain('1 step failed')
  expect(container.querySelector('[data-testid="turn-time"]')).not.toBeNull()
  expect(container.querySelector('[aria-label="Copy this message"]')).not.toBeNull()

  const time = container.querySelector('[data-testid="turn-time"]')
  act(() => {
    ;(time as HTMLElement | null)?.focus()
    vi.advanceTimersByTime(1000)
  })
  expect(document.body.textContent).toContain('1 step · 25.0s · 1K in · 200 out · 90% cached')
})

/**
 * A failed turn offers the one thing that helps, chosen by the kind of
 * failure the adapter named — the same for every agent, worded from the
 * runtime's presentation and gated on what it can do.
 */
describe('the remedy beside a failed turn', () => {
  const agent = runtimeId('fake')
  const info = (capabilities: { account?: boolean; metered?: boolean } = {}) => ({
    id: agent,
    presentation: { name: 'Fake Agent' },
    capabilities: { account: true, metered: true, ...capabilities },
  }) as unknown as RuntimeInfo
  const failedTurn = (code: string | undefined, extra: Partial<Turn> = {}): Turn => ({
    id: turnId('t-failed'),
    status: 'failed',
    diff: null,
    items: [{ id: 'u1', type: 'userMessage', content: [{ type: 'text', text: 'Fix the build', deskContext: { kind: 'person' } }] } as never],
    error: { message: 'The turn failed.', ...(code ? { code } : {}) },
    ...extra,
  } as Turn)

  const renderFailed = async (turn: Turn, runtime: RuntimeInfo | null = info(), turns?: Turn[], onChooseModel?: () => void, more: Partial<AppSnapshot> = {}) => {
    const snapshot = { ...emptySnapshot(), ...more, runtimes: runtime ? [runtime] : [] } as unknown as AppSnapshot
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, queue: vi.fn(), askSeatFix: vi.fn(), openSession: vi.fn() }
    const session = { id: sessionId('s1'), runtime: agent, cwd: '/work', turns: turns ?? [turn], usage: null } as unknown as Session
    await act(async () => root.render(
      <StoreProvider store={store as unknown as AppStore}><TurnTail turn={turn} session={session} onChooseModel={onChooseModel} /></StoreProvider>,
    ))
    const alert = container.querySelector<HTMLElement>('[data-slot="alert"]')
    return { store, alert, button: alert?.querySelector<HTMLButtonElement>('button') ?? null }
  }

  it.each([
    ['auth', 'Sign in', { kind: 'signIn', runtime: 'fake' }],
    ['credits', 'See when it resets', { kind: 'usage', runtime: 'fake' }],
    ['versionGate', 'Open Fake Agent in Settings', { kind: 'runtime', runtime: 'fake' }],
    ['runtimeUnavailable', 'Open Fake Agent in Settings', { kind: 'runtime', runtime: 'fake' }],
  ])('%s takes the person where it is fixed', async (code, label, fix) => {
    const { store, button } = await renderFailed(failedTurn(code))
    expect(button?.textContent).toBe(label)
    act(() => button!.click())
    expect(store.askSeatFix).toHaveBeenCalledWith(fix)
    expect(store.queue).not.toHaveBeenCalled()
  })

  it.each(['network', 'protocol', 'unknown'])('%s offers another try with the turn’s own prompt', async (code) => {
    const { store, button } = await renderFailed(failedTurn(code))
    expect(button?.textContent).toBe('Try again')
    act(() => button!.click())
    // The person's words again, without the provenance of the first sending.
    expect(store.queue).toHaveBeenCalledWith([{ type: 'text', text: 'Fix the build' }], sessionKey(agent, sessionId('s1')))
  })

  it('says who is signed out, whatever the agent said, and offers Try again once they are back', async () => {
    const raw = 'unexpected status 401 Unauthorized: token expired, url: http://127.0.0.1:9/v1/responses'
    const turn = failedTurn('auth', { error: { message: raw, code: 'auth' } })
    const { alert, button } = await renderFailed(turn, info(), [failedTurn('auth', { id: turnId('before'), error: { message: raw, code: 'auth' } }), turn])
    expect(alert?.querySelector('[data-slot="alert-content"]')?.textContent).toBe('Fake Agent is signed out.')
    expect(alert?.querySelectorAll('button')).toHaveLength(1)
    expect(button?.textContent).toBe('Sign in')
    const back = await renderFailed(turn, info(), undefined, undefined, { signedInSince: new Set([agent]) })
    expect(back.alert?.querySelectorAll('button')).toHaveLength(1)
    expect(back.button?.textContent).toBe('Try again')
    act(() => back.button!.click())
    expect(back.store.queue).toHaveBeenCalledWith([{ type: 'text', text: 'Fix the build' }], sessionKey(agent, sessionId('s1')))
    expect(back.store.askSeatFix).not.toHaveBeenCalled()
  })

  it('says of a refused key that it was the key, and still leads to where it is set', async () => {
    const { alert, button } = await renderFailed(failedTurn('auth', { error: { message: REJECTED_KEY_MESSAGE, code: 'auth' } }), info())
    expect(alert?.querySelector('[data-slot="alert-content"]')?.textContent).toBe(REJECTED_KEY_MESSAGE)
    expect(button?.textContent).toBe('Sign in')
  })

  it('keeps the provider reason behind a disclosure and opens the model picker without retrying', async () => {
    const onChooseModel = vi.fn()
    const turn = failedTurn('modelUnavailable', { error: {
      code: 'modelUnavailable',
      message: 'Internal error 400',
      providerReason: 'The selected model is blocked by your data policy.',
    } })
    const { store, alert } = await renderFailed(turn, info(), undefined, onChooseModel)
    expect(alert?.textContent).toContain('This model is not available to your account.')
    expect(alert?.textContent).not.toMatch(/Internal error|Try again/)
    const buttons = Array.from(alert!.querySelectorAll('button'))
    const details = buttons.find(button => button.textContent === 'Provider details')!
    const reason = document.getElementById(details.getAttribute('aria-controls')!)!
    expect(reason.hidden).toBe(true)
    act(() => details.click())
    expect(reason.hidden).toBe(false)
    expect(reason.textContent).toBe(turn.error?.providerReason)
    act(() => buttons.find(button => button.textContent === 'Choose another model')!.click())
    expect(onChooseModel).toHaveBeenCalledOnce()
    expect(store.queue).not.toHaveBeenCalled()
  })

  it('a lost connection keeps its reason one press away, beside Try again', async () => {
    const turn = failedTurn('network', { error: { message: 'No connection. Codex stopped trying.', code: 'network', providerReason: 'connect ECONNREFUSED 127.0.0.1:1234' } })
    const { alert } = await renderFailed(turn)
    expect(alert?.textContent).toContain('No connection. Codex stopped trying.')
    const buttons = Array.from(alert!.querySelectorAll('button'))
    expect(buttons.map(button => button.textContent)).toContain('Try again')
    const details = buttons.find(button => button.textContent === 'Provider details')!
    const reason = document.getElementById(details.getAttribute('aria-controls')!)!
    expect(reason.hidden).toBe(true)
    act(() => details.click())
    expect(reason.textContent).toBe('connect ECONNREFUSED 127.0.0.1:1234')
  })

  it('a turn stopped by a quit says so and offers Continue, which sends the conversation on', async () => {
    const turn = failedTurn('interrupted', { error: { message: 'Stopped when HarnessDesk quit. Send a message to continue.', code: 'interrupted' } })
    const { store, alert, button } = await renderFailed(turn)
    expect(alert?.getAttribute('data-tone')).toBe('neutral')
    expect(alert?.textContent).toContain('Stopped when HarnessDesk quit.')
    expect(button?.textContent).toBe('Continue')
    act(() => button!.click())
    expect(store.queue).toHaveBeenCalledWith(continueStoppedTurnContent(''), sessionKey(agent, sessionId('s1')))
  })

  it('a turn the person stopped is marked Stopped from its recorded status and offers Continue', async () => {
    // The answer ends mid-word; the host recorded the turn as interrupted, with no error of its own.
    const turn = { ...failedTurn(undefined), status: 'interrupted', error: null } as Turn
    const { store, alert, button } = await renderFailed(turn)
    expect(alert?.getAttribute('data-tone')).toBe('neutral')
    expect(alert?.textContent).toContain('Stopped. Send a message to continue.')
    expect(button?.textContent).toBe('Continue')
    act(() => button!.click())
    expect(store.queue).toHaveBeenCalledWith(continueStoppedTurnContent(''), sessionKey(agent, sessionId('s1')))
  })

  it.each([
    ['held as the desk quit', { status: 'paused', reason: 'Stopped when HarnessDesk quit.' }, {}, true],
    ['held by a reply of its own', { status: 'waiting', reason: null }, { held: 'The agent refused it.' }, true],
    ['only timed for later', { status: 'waiting', reason: null }, { sendAt: Date.now() + 60 * 60_000 }, false],
  ] as const)('Continue with messages %s', async (_case, queue, message, sends) => {
    const turn = failedTurn('interrupted', { error: { message: 'Stopped when HarnessDesk quit. Send a message to continue.', code: 'interrupted' } })
    const key = sessionKey(agent, sessionId('s1'))
    const waiting = { ...queue, messages: [{ id: 'q1', input: [{ type: 'text', text: 'then this' }], queuedAt: 1, state: 'queued', ...message }] }
    const snapshot = { ...emptySnapshot(), runtimes: [info()], queues: new Map([[key, waiting]]) } as unknown as AppSnapshot
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, queue: vi.fn(), flushQueue: vi.fn() }
    const session = { id: sessionId('s1'), runtime: agent, cwd: '/work', turns: [turn], usage: null } as unknown as Session
    await act(async () => root.render(
      <StoreProvider store={store as unknown as AppStore}><TurnTail turn={turn} session={session} /></StoreProvider>,
    ))
    act(() => container.querySelector<HTMLButtonElement>('[data-slot="alert"] button')!.click())
    // What waits is what the person wants next: it goes, and nothing is added behind it.
    expect(store.flushQueue.mock.calls).toEqual(sends ? [[key]] : [])
    expect(store.queue).toHaveBeenCalledTimes(sends ? 0 : 1)
  })

  it('Continue asks for the rest of a cut-off answer and quotes where it ended, rather than sending a bare word', async () => {
    const turn = { ...failedTurn(undefined), status: 'interrupted', error: null } as Turn
    const snapshot = { ...emptySnapshot(), runtimes: [info()] } as unknown as AppSnapshot
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, queue: vi.fn(), askSeatFix: vi.fn(), openSession: vi.fn() }
    const session = { id: sessionId('s1'), runtime: agent, cwd: '/work', turns: [turn], usage: null } as unknown as Session
    await act(async () => root.render(
      <StoreProvider store={store as unknown as AppStore}><TurnTail turn={turn} session={session} answer={'1. Lanterns glow\n2. Over the ba'} /></StoreProvider>,
    ))
    act(() => container.querySelector<HTMLButtonElement>('[data-slot="alert"] button')!.click())
    const sent = (store.queue.mock.calls[0]![0] as { text: string }[])[0]!.text
    expect(sent).not.toBe('Continue')
    expect(sent).toContain('do not start over')
    expect(sent).toContain('> 2. Over the ba')
  })

  it('offers Continue only on the last turn', async () => {
    const stopped = failedTurn('interrupted')
    const later = { id: turnId('t-later'), items: [], status: 'completed' } as unknown as Turn
    expect((await renderFailed(stopped, info(), [stopped, later])).button).toBeNull()
  })

  it('an earlier stopped turn says only Stopped, with no instruction to send a message', async () => {
    const stopped = { ...failedTurn(undefined), status: 'interrupted', error: null } as Turn
    const later = { id: turnId('t-later'), items: [], status: 'completed' } as unknown as Turn
    const { alert } = await renderFailed(stopped, info(), [stopped, later])
    expect(alert?.textContent).toBe('Stopped.')
  })

  it.each(['sandboxDenied', undefined])('%s offers nothing', async (code) => {
    const { alert, button } = await renderFailed(failedTurn(code))
    expect(alert?.textContent).toContain('The turn failed.')
    expect(button).toBeNull()
  })

  it('says when a usage limit resets, from the reset the adapter read, and only while it is ahead (#2317)', async () => {
    const resetsAt = new Date(2026, 10, 21, 16, 19).getTime()
    vi.useFakeTimers({ now: new Date(2026, 10, 21, 14, 0), toFake: ['Date'] })
    const spent = failedTurn('credits')
    const { alert } = await renderFailed({ ...spent, error: { message: 'Fake Agent reached its usage limit.', code: 'credits', resetsAt } })
    const time = new Date(resetsAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    expect(alert?.querySelector('[data-slot="alert-content"]')?.textContent).toContain(`Fake Agent reached its usage limit. It resets at ${time}.`)
    const past = await renderFailed({ ...spent, error: { message: 'Fake Agent reached its usage limit.', code: 'credits', resetsAt: Date.now() - 1 } })
    expect(past.alert?.textContent).not.toContain('It resets at')
  })

  it('shows an earlier weekly-limit wrapper as a usage limit', async () => {
    const { alert } = await renderFailed(failedTurn('unknown', {
      error: { code: 'unknown', message: "Internal error: You've hit your weekly limit · resets 5pm (America/Los_Angeles)" },
    }))
    expect(alert?.textContent).toContain('Fake Agent reached its weekly limit.')
    expect(alert?.textContent).not.toContain('Internal error')
  })

  it('keeps the contact to ask about a workspace spend cap after the decision is gone', async () => {
    const message = 'You hit the workspace spend cap. Ask the workspace owner to increase it.'
    const { alert } = await renderFailed(failedTurn('credits', {
      error: { code: 'credits', message },
    }))
    expect(alert?.textContent).toContain(message)
  })

  it.each(['', 'credits', 'You’ve hit your usage limit'])('uses desk wording for a bare usage refusal (%j)', async message => {
    const { alert } = await renderFailed(failedTurn('credits', { error: { code: 'credits', message } }))
    expect(alert?.textContent).toContain('Fake Agent reached its usage limit.')
  })

  it('says the reset once while the usage-limit decision is shown', async () => {
    const completedAt = new Date(2026, 10, 21, 14, 0).getTime()
    vi.useFakeTimers({ now: completedAt, toFake: ['Date'] })
    const resetsAt = new Date(2026, 10, 21, 17, 0).getTime() - 1_000
    const turn = failedTurn('credits', {
      completedAt, error: { code: 'credits', message: 'Fake Agent reached its usage limit.', resetsAt },
    })
    const session = { id: sessionId('s1'), runtime: agent, turns: [turn] } as unknown as Session
    const incident: CarryOnIncidentView = {
      incidentId: 'limit', runtime: agent, sessionId: session.id, owner: 'chat', cause: 'credits',
      state: 'asked', from: { name: 'Fake Agent' }, openedAt: completedAt, resetsAt,
      choices: { wait: true }, others: [], alwaysScope: 'desk',
    }
    const snapshot = { ...emptySnapshot(), runtimes: [info()], carryOnIncidents: new Map([[sessionKey(agent, session.id), incident]]) }
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
    await act(async () => root.render(
      <StoreProvider store={store}>
        <TurnTail turn={turn} session={session} />
        <CarryOnNotice runtime={agent} sessionId={session.id} />
      </StoreProvider>,
    ))
    const time = new Date(resetsAt + 1_000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    expect(container.textContent?.split('Fake Agent reached its usage limit.')).toHaveLength(2)
    expect(container.textContent?.split(time)).toHaveLength(2)
    expect(container.textContent).toContain('Wait until reset')
  })

  it('offers nothing while the runtime is retrying on its own', async () => {
    const turn = failedTurn('rateLimit')
    const { button } = await renderFailed({ ...turn, error: { ...turn.error!, retrying: true } })
    expect(button).toBeNull()
  })

  it('leaves a turn that went on elsewhere to the line that says where, with none of the provider’s words', async () => {
    const target = { runtime: runtimeId('other'), sessionId: sessionId('continuation') }
    const raw = 'You\'ve hit your usage limit. Upgrade to Pro (https://example.com/pricing), visit https://example.com/usage to purchase more credits or try again later.'
    const original = failedTurn('credits', { error: { code: 'credits', message: raw } })
    const turn: Turn = { ...original, items: [...original.items, {
      id: itemId('continued'), type: 'carryOn', phase: 'left', cause: 'credits',
      mode: 'handoff', from: { name: 'Fake Agent' }, to: { name: 'Another Agent' }, link: target,
    }] }
    const { alert, button } = await renderFailed(turn)
    expect(alert).toBeNull()
    expect(button).toBeNull()
    expect(container.textContent).not.toContain('usage limit')
    // Stopped where it was, the same refusal is said in the desk's words.
    const stopped = await renderFailed(original)
    expect(stopped.alert?.textContent).toContain('Fake Agent reached its usage limit.')
    expect(stopped.alert?.textContent).not.toContain('https://')
  })

  it('a short throttle says to try again in a moment, and one that lasted reads as the limit it became', async () => {
    const throttled = failedTurn('rateLimit', { error: { code: 'rateLimit', message: '' } })
    const { store, alert, button } = await renderFailed(throttled)
    expect(alert?.textContent).toContain('Fake Agent is getting too many requests. Try again in a moment.')
    expect(button?.textContent).toBe('Try again')
    act(() => button!.click())
    expect(store.queue).toHaveBeenCalledWith([{ type: 'text', text: 'Fix the build' }], sessionKey(agent, sessionId('s1')))
    const spent = await renderFailed({ ...throttled, items: [...throttled.items, {
      id: itemId('stopped'), type: 'carryOn', phase: 'stopped', cause: 'rateLimit', from: { name: 'Fake Agent' }, note: 'You stopped it',
    }] })
    expect(spent.alert?.textContent).toContain('Fake Agent reached its usage limit.')
    expect(spent.button?.textContent).toBe('See when it resets')
  })

  it.each(['arrived', 'switched', 'resumed'] as const)('a throttle in the turn that went on (%s) is a throttle, not the limit before it', async phase => {
    const turn = failedTurn('rateLimit', { error: { code: 'rateLimit', message: 'Fake Agent is getting too many requests. Try again in a moment.' } })
    const { alert, button } = await renderFailed({ ...turn, items: [{
      id: itemId('went-on'), type: 'carryOn', phase, cause: 'credits', from: { name: 'Another Agent' }, to: { name: 'Fake Agent' },
    }, ...turn.items] })
    expect(alert?.textContent).toContain('Fake Agent is getting too many requests. Try again in a moment.')
    expect(button?.textContent).toBe('Try again')
  })

  it('a seat whose limit is asked about on Work says the same limit in its own chat', async () => {
    const turn = failedTurn('rateLimit', { completedAt: 5_000, error: { code: 'rateLimit', message: 'Fake Agent is getting too many requests. Try again in a moment.' } })
    const asked = (patch: Partial<CarryOnIncidentView>) => ({ carryOnIncidents: new Map([[sessionKey(agent, sessionId('s1')), {
      incidentId: 'limit', runtime: agent, sessionId: sessionId('s1'), owner: 'seat', state: 'asked', cause: 'rateLimit', turnId: String(turn.id),
      from: { name: 'Fake Agent' }, openedAt: 1, choices: { wait: false }, others: [], alwaysScope: 'desk', ...patch,
    } as CarryOnIncidentView]]) })
    const seat = await renderFailed(turn, info(), undefined, undefined, asked({}))
    expect(seat.alert?.querySelector('[data-slot="alert-content"]')?.textContent).toBe('Fake Agent reached its usage limit.')
    expect(seat.button?.textContent).toBe('See when it resets')
    // A question about another turn says nothing of this one; and a chat's own card stands for the line, however old its incident.
    expect((await renderFailed(turn, info(), undefined, undefined, asked({ turnId: 'an-earlier-one' }))).alert?.textContent).toContain('too many requests')
    expect((await renderFailed(turn, info(), undefined, undefined, asked({ owner: 'chat' }))).alert).toBeNull()
  })

  it('names the one model that is out, and offers another', async () => {
    const turn = failedTurn('credits', { error: { code: 'credits', message: 'Fake Agent reached its weekly limit for Large. Another model may still have room.', limit: { window: 'week', model: 'Large' } } })
    const choose = vi.fn()
    const { alert, button } = await renderFailed(turn, info(), undefined, choose)
    expect(alert?.textContent).toContain('Fake Agent reached its weekly limit for Large. Another model may still have room.')
    expect(button?.textContent).toBe('Choose another model')
    act(() => button!.click())
    expect(choose).toHaveBeenCalledOnce()
    expect((await renderFailed(turn)).button?.textContent, 'with no model to choose here').toBe('See when it resets')
  })

  it.each([
    ["You've hit your usage limit. Try again at 3:15 PM.", 'Fake Agent reached its usage limit. It resets at'],
    ["You've hit your usage limit. To get more access now, send a request to your admin or try again at 3:15 PM.", 'Fake Agent reached its usage limit. An admin can allow more. It resets at'],
    ["You've hit your usage limit. Your plan was paused on Monday.", "You've hit your usage limit. Your plan was paused on Monday."],
  ])('says an older refusal in the desk’s words when it knows all of it: %s', async (message, said) => {
    const completedAt = new Date(2026, 10, 21, 14, 0).getTime()
    vi.useFakeTimers({ now: completedAt, toFake: ['Date'] })
    const { alert } = await renderFailed(failedTurn('credits', { completedAt, error: { code: 'credits', message } }))
    expect(alert?.textContent).toContain(said)
  })

  it('reads a 429 by how long it asks to wait, and in the desk’s own sentence once it stood', async () => {
    const said = 'Fake Agent is getting too many requests. Try again in a moment.'
    const at = (ms: number) => failedTurn('rateLimit', { error: { code: 'rateLimit', message: said, resetsAt: Date.now() + ms } })
    const short = await renderFailed(at(45_000))
    expect(short.alert?.querySelector('[data-slot="alert-content"]')?.textContent).toBe(said)
    expect(short.button?.textContent).toBe('Try again')
    const long = await renderFailed(at(3 * 60 * 60_000))
    expect(long.alert?.textContent).toMatch(/Fake Agent reached its usage limit\. It resets at/)
    expect(long.button?.textContent).toBe('See when it resets')
  })

  it('says it is trying again until the conversation takes the try, and cannot be pressed twice', async () => {
    const { store, button } = await renderFailed(failedTurn('unknown'))
    let taken!: (value: boolean) => void
    store.queue.mockImplementation(() => new Promise<boolean>(resolve => { taken = resolve }))
    act(() => button!.click())
    const pressed = container.querySelector<HTMLButtonElement>('[data-slot="alert"] button')!
    expect(pressed.textContent).toBe('Trying again…')
    expect(pressed.disabled).toBe(true)
    await act(async () => { taken(true) })
    expect(container.querySelector('[data-slot="alert"] button')?.textContent).toBe('Try again')
  })

  it('says when a try failed the same way as the try before it', async () => {
    const before = failedTurn('unknown', { id: turnId('t-before') })
    const again = failedTurn('unknown')
    const { alert } = await renderFailed(again, info(), [before, again])
    expect(alert?.querySelector('[data-slot="alert-content"]')?.textContent).toBe('The turn failed. The same failure as the try before.')
    const other = failedTurn('unknown', { error: { message: 'Another reason.', code: 'unknown' } } as Partial<Turn>)
    const { alert: different } = await renderFailed(other, info(), [before, other])
    expect(different?.querySelector('[data-slot="alert-content"]')?.textContent).toBe('Another reason.')
  })

  it('says a path under the person’s home from ~/', async () => {
    const turn = failedTurn('unknown', { error: { message: "mkdir '/home/jane/.state/chats/a1'", code: 'unknown' } } as Partial<Turn>)
    const snapshot = { ...emptySnapshot(), home: '/home/jane', runtimes: [info()] } as unknown as AppSnapshot
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, queue: vi.fn(), askSeatFix: vi.fn(), openSession: vi.fn() }
    const session = { id: sessionId('s1'), runtime: agent, cwd: '/work', turns: [turn], usage: null } as unknown as Session
    await act(async () => root.render(<StoreProvider store={store as unknown as AppStore}><TurnTail turn={turn} session={session} /></StoreProvider>))
    expect(container.querySelector('[data-slot="alert-content"]')?.textContent).toBe("mkdir '~/.state/chats/a1'")
  })

  it('gates each door on what the runtime can do, never on which it is', async () => {
    expect((await renderFailed(failedTurn('auth'), info({ account: false }))).button).toBeNull()
    expect((await renderFailed(failedTurn('credits'), info({ metered: false }))).button).toBeNull()
    expect((await renderFailed(failedTurn('runtimeUnavailable'), null)).button).toBeNull()
  })

  it('offers another try only on the last turn, and not where the conversation cannot run', async () => {
    const earlier = failedTurn('network')
    const later = { ...failedTurn('network'), id: turnId('t-later') }
    expect((await renderFailed(earlier, info(), [earlier, later])).button).toBeNull()
    expect((await renderFailed(failedTurn('network'), null)).button, 'its runtime is not installed').toBeNull()
  })
})

it('draws a stopped turn as a neutral notice, not a failure, with no retry', async () => {
  // Continue needs a conversation to send on; this one stands alone, so only the notice shows.
  const stopped = await render({
    id: turnId('t-stopped'),
    items: [],
    status: 'failed',
    diff: null,
    error: { message: 'Stopped before it finished. Send a message to continue.', code: 'interrupted' },
  } as Turn)

  expect(stopped?.getAttribute('data-tone')).toBe('neutral')
  expect(stopped?.getAttribute('role')).toBe('status')
  expect(stopped?.textContent).toBe('Stopped before it finished. Send a message to continue.')
  expect(container.querySelector('button[aria-label="Ask the runtime to try again"]')).toBeNull()
  expect(container.querySelector('[data-tone="danger"]')).toBeNull()
})

it('clocks a turn that lost its connection by the time it worked, and says the wait', async () => {
  const T0 = Date.UTC(2026, 11, 30, 12)
  await render({
    id: turnId('offline'), status: 'completed', items: [], startedAt: T0, completedAt: T0 + 360_000, durationMs: 360_000,
    connectionGaps: [{ wentAt: T0 + 60_000, backAt: T0 + 300_000 }],
  } as unknown as Turn)
  act(() => container.querySelector<HTMLElement>('[data-testid="turn-time"]')!.focus())
  expect(document.body.textContent).toContain('2m · 4m without a connection')
  expect(document.body.textContent).not.toContain('6m')
})
