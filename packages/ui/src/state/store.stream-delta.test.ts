import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  itemId, mergeRead, reduceSession, runtimeId, sessionId, sessionKey, turnId,
  type AgentEvent, type AgentItem, type Session, type Turn,
} from '@harnessdesk/protocol'
import type { TransportEvents } from '../lib/transport'
import { AppStore } from './store'

/**
 * A streamed piece of text is already folded into its own item by the reducer.
 * The merge that folds a fresh read into a held conversation walks the whole
 * history, so it runs for reads and replays and never once per piece.
 */
const { merge } = vi.hoisted(() => ({ merge: { calls: 0 } }))
vi.mock('@harnessdesk/protocol', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@harnessdesk/protocol')>()
  return {
    ...actual,
    mergeRead: (...args: Parameters<typeof actual.mergeRead>) => {
      merge.calls++
      return actual.mergeRead(...args)
    },
  }
})

const runtime = runtimeId('example')
const id = sessionId('one')
const key = sessionKey(runtime, id)
const LIVE = turnId('live')
const REPLY = itemId('reply')

const prompt = (name: string, text: string): AgentItem =>
  ({ id: itemId(name), type: 'userMessage', content: [{ type: 'text', text, deskContext: { prefixLength: 0 } }] })
const reply = (name: string, text: string): AgentItem => ({ id: itemId(name), type: 'assistantMessage', text })
const notice = (name: string): AgentItem =>
  ({ id: itemId(name), type: 'notice', kind: 'conversation:warning', contentKey: name, text: `Synthetic ${name}`, count: 2 })
const liveTurn = (...items: AgentItem[]): Turn => ({ id: LIVE, status: 'inProgress', items })
const session = (turns: readonly Turn[], more: Partial<Session> = {}): Session => ({
  id, runtime, cwd: '/example', status: { type: 'active' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns, ...more,
})
const piece = (text: string, item = REPLY, turn = LIVE): AgentEvent =>
  ({ type: 'item/delta', sessionId: id, turnId: turn, itemId: item, delta: { kind: 'assistantText', text } })

const open = (answer: (method: string) => unknown = () => null) => {
  const store = new AppStore('ws://localhost:0/')
  void store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => answer(method)) as never)
  const { handlers } = store.transport as unknown as { handlers: TransportEvents }
  return {
    store,
    send: (event: AgentEvent, fence?: unknown) => handlers.onEvent(runtime, event, fence as never),
    notify: handlers.onNotification,
    held: () => store.getSnapshot().sessions.get(key)!,
    text: () => {
      const item = store.getSnapshot().sessions.get(key)!.turns.find(turn => turn.id === LIVE)?.items.find(one => one.id === REPLY)
      return item?.type === 'assistantMessage' ? item.text : undefined
    },
  }
}

beforeEach(() => { vi.stubGlobal('sessionStorage', undefined); merge.calls = 0 })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('text streaming into a long conversation', () => {
  it('puts 600 pieces in place, in order, without merging the history once for any of them', () => {
    const turns = Array.from({ length: 1500 }, (_, t): Turn => ({
      id: turnId(`t${t}`), status: 'completed',
      items: [prompt(`p${t}`, `Prompt ${t}`), ...Array.from({ length: 9 }, (_, i) => reply(`r${t}-${i}`, 'Synthetic'))],
    }))
    const window = open()
    window.send({ type: 'session/started', session: session([...turns, liveTurn(prompt('ask', 'Ask'), reply('reply', ''))]) })
    const before = window.held().turns
    merge.calls = 0

    const pieces = Array.from({ length: 600 }, (_, n) => `${n} `)
    for (const text of pieces) window.send(piece(text))

    expect(window.text()).toBe(pieces.join(''))
    expect(merge.calls).toBe(0)
    const after = window.held().turns
    expect(after).toHaveLength(before.length)
    // Every older turn, and the prompt in the live one, is the very object it was.
    expect(before.slice(0, -1).every((turn, index) => turn === after[index])).toBe(true)
    expect(after.at(-1)!.items[0]).toBe(before.at(-1)!.items[0])
  })

  it('keeps notices, provenance, usage, plan and diff exactly as the merge left them', () => {
    const rich = session([
      { id: turnId('notice:early'), status: 'completed', items: [notice('early')] },
      { id: turnId('old'), status: 'completed', diff: 'Synthetic diff', items: [prompt('p', 'Same words'), notice('middle'), reply('r', 'Done')] },
      { id: turnId('failed'), status: 'failed', error: { message: 'Synthetic failure' }, items: [prompt('q', 'Same words')] },
      { ...liveTurn(prompt('ask', 'Same words'), notice('late'), reply('reply', 'start')), plan: [{ step: 'Synthetic step', status: 'inProgress' }] },
    ] as unknown as Turn[], { partialHistory: true, archived: false, title: 'Synthetic title', usage: { total: { totalTokens: 1 } } as never })
    const window = open()
    window.send({ type: 'session/started', session: rich })
    const held = window.held()

    window.send(piece(' more'))

    expect(window.held()).toEqual(mergeRead(held, reduceSession(held, piece(' more'))))
    expect(window.text()).toBe('start more')
    expect(window.held().turns.flatMap(turn => turn.items).filter(item => item.type === 'notice')).toHaveLength(3)
    // Nothing else moved, a failed turn included.
    expect(held.turns.slice(0, -1).every((turn, index) => turn === window.held().turns[index])).toBe(true)
  })

  it('leaves a repeated failure to the next real event, which still removes it', () => {
    const failure = { message: 'Synthetic failure' }
    const window = open()
    window.send({ type: 'session/started', session: session([
      { id: turnId('failed'), status: 'failed', error: failure, items: [prompt('q', 'Ask'), { id: itemId('e'), type: 'error', ...failure }] } as unknown as Turn,
      liveTurn(reply('reply', '')),
    ]) })
    window.send(piece('text'))
    window.send({ type: 'item/completed', sessionId: id, turnId: LIVE, item: reply('reply', 'text') })
    expect(window.held().turns[0]!.items.map(item => item.type)).toEqual(['userMessage'])
    expect(window.held().turns[0]!.error).toEqual(failure)
    expect(window.text()).toBe('text')
  })

  it('leaves waiting messages alone', () => {
    const window = open()
    window.send({ type: 'session/started', session: session([liveTurn(reply('reply', ''))]) })
    const queue = { messages: [{ id: 'q1', input: [{ type: 'text', text: 'Later' }], queuedAt: 0 }], paused: null }
    window.send({ type: 'session/queue', sessionId: id, queue } as never)
    window.send(piece('text'))
    expect(window.store.getSnapshot().queues.get(key)).toBe(queue)
    expect(window.text()).toBe('text')
  })

  it('a piece for an item not seen yet changes nothing, and its item still arrives whole', () => {
    const window = open()
    window.send({ type: 'session/started', session: session([liveTurn(prompt('ask', 'Ask'))]) })
    const before = window.held()
    window.send(piece('early'))
    window.send(piece('early', REPLY, turnId('unknown')))
    expect(window.held()).toEqual(before)

    window.send({ type: 'item/started', sessionId: id, turnId: LIVE, item: reply('reply', 'early') })
    window.send(piece(' and on'))
    expect(window.text()).toBe('early and on')
    expect(window.held().turns[0]!.items.map(item => item.id)).toEqual(['ask', 'reply'])
  })

  it('a replay after a missed piece is still merged, and brings the missing words', () => {
    const window = open()
    const earlier: Turn = { id: turnId('old'), status: 'completed', items: [prompt('p', 'Before')] }
    window.send({ type: 'session/started', session: session([earlier, liveTurn(reply('reply', 'one'))]) })
    window.send(piece(' three'))
    merge.calls = 0
    window.send({ type: 'session/started', session: session([liveTurn(reply('reply', 'one two three'))], { partialHistory: true }) })
    expect(merge.calls).toBeGreaterThan(0)
    // The reopened body was silent about the earlier turn; the merge kept it.
    expect(window.held().turns.map(turn => turn.id)).toEqual(['old', LIVE])
    expect(window.text()).toBe('one two three')
    window.send(piece(' four'))
    expect(window.held().turns.map(turn => turn.id)).toEqual(['old', LIVE])
    expect(window.text()).toBe('one two three four')
  })

  it('a conversation whose messages are not loaded keeps the merge, and what it shows', () => {
    const window = open()
    window.send({ type: 'session/started', session: session([liveTurn(prompt('ask', 'Ask'), reply('reply', 'start'))]) })
    window.notify({ method: 'sync', params: { sessions: [session([], { itemsLoaded: false })] } } as never)
    expect(window.held()).toMatchObject({ itemsLoaded: false, turns: [{ id: LIVE }] })
    merge.calls = 0
    window.send(piece(' more'))
    expect(merge.calls).toBe(1)
    expect(window.held().itemsLoaded).toBe(false)
    expect(window.text()).toBe('start more')
  })

  it('pieces arriving while the conversation is being opened outlive a read that has not caught up', async () => {
    let answer!: (value: Session) => void
    const read = new Promise<Session>(resolve => { answer = resolve })
    const old: Turn = { id: turnId('old'), status: 'completed', items: [prompt('p', 'Before'), reply('r', 'Done')] }
    const window = open(method => method === 'session/read' ? read
      : method === 'session/resume' ? session([], { itemsLoaded: false }) : null)
    window.send({ type: 'session/started', session: session([old, liveTurn(prompt('ask', 'Ask'), reply('reply', ''))]) })
    const opening = window.store.openSession(id, { runtime })
    await vi.waitFor(() => expect(window.store.transport.request).toHaveBeenCalledWith('session/read', expect.anything()))
    window.send(piece('one '))
    window.send(piece('two '))
    merge.calls = 0
    // The agent's own store does not know the running turn yet.
    answer(session([old]))
    await opening
    expect(merge.calls).toBeGreaterThan(0)
    window.send(piece('three'))
    expect(window.text()).toBe('one two three')
    expect(window.held().turns.map(turn => turn.id)).toEqual(['old', LIVE])
  })

  it('two windows on one conversation end with the same words, whenever the second one opened it', () => {
    const start = session([liveTurn(prompt('ask', 'Ask'), reply('reply', ''))])
    const first = open(), second = open()
    first.send({ type: 'session/started', session: start })
    first.send(piece('one '))
    // The second window opens it: it reads the body so far, and the host
    // announces the resumed session, without its messages, to both.
    second.send({ type: 'session/started', session: first.held() })
    const announced: AgentEvent = { type: 'session/started', session: session([], { itemsLoaded: false }) }
    for (const window of [first, second]) window.send(announced)
    for (const text of ['two ', 'three']) for (const window of [first, second]) window.send(piece(text))
    expect(first.text()).toBe('one two three')
    expect(second.held().turns).toEqual(first.held().turns)
    expect(second.held().turns[0]!.items[0]).toEqual(prompt('ask', 'Ask'))
  })
})

describe('a piece that comes twice or late', () => {
  it('is not added again', async () => {
    const { hash } = await import('fast-sha256')
    const { canonicalTranscriptBody } = await import('@harnessdesk/protocol')
    const start = session([{ ...liveTurn(reply('reply', '')), status: 'completed' }], { status: { type: 'idle' } })
    const fence = (sequence: number) => ({ epoch: 'epoch', generation: 'generation', revision: sequence, sequence })
    const identity = Array.from(hash(new TextEncoder().encode(canonicalTranscriptBody(start.turns).canonical)), byte => byte.toString(16).padStart(2, '0')).join('')
    const window = open(method => method === 'session/cache-snapshot' ? { session: start, watermark: fence(1), identity } : null)
    window.send({ type: 'session/started', session: start })
    expect(await window.store.verifyTranscriptCache(runtime, id)).toBe(true)
    merge.calls = 0
    window.send(piece('one '), fence(2))
    window.send(piece('two '), fence(3))
    window.send(piece('two '), fence(3))
    window.send(piece('one '), fence(2))
    expect(window.text()).toBe('one two ')
    expect(merge.calls).toBe(0)
  })
})
