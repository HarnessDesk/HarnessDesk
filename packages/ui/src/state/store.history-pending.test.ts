import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { itemId, runtimeId, sessionId, sessionKey, turnId, type Session, type Turn } from '@harnessdesk/protocol'
import type { TransportEvents } from '../lib/transport'
import { AppStore } from './store'

beforeEach(() => vi.stubGlobal('sessionStorage', undefined))
afterEach(() => vi.unstubAllGlobals())

const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
const turn = (name: string): Turn => ({ id: turnId(name), status: 'completed', items: [{ id: itemId(`${name}-a`), type: 'assistantMessage', text: `Words of ${name}` }] })
const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [turn('first')] }

/*
 * The host cannot join what comes in to this chat to its saved history, so it sends none of it by itself: it says that
 * the copy here is no longer proven, and then sends the whole of what can be shown.
 */
it.each([
  ['the whole of it', { turns: [turn('first'), turn('now')] }],
  ['only what is new, when nothing saved can be read', { turns: [turn('now')], partialHistory: true }],
])('shows what came in while its history is pending: %s', async (_name, told) => {
  const store = new AppStore('ws://localhost:0/')
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  const fence = (sequence: number) => ({ epoch: 'epoch', generation: 'generation', revision: sequence, sequence })
  const shown = () => store.getSnapshot().sessions.get(key)!
  handlers.onEvent(runtime, { type: 'session/started', session: body }, fence(1))
  handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: id, watermark: fence(2) } })
  handlers.onEvent(runtime, { type: 'session/started', session: { ...body, ...told, historyPending: true } }, fence(3))
  expect(shown().turns.map(one => one.id)).toEqual(['first', 'now'])
  expect(shown().historyPending).toBe(true)
  // Joined and saved: the line about it goes, the words stay.
  handlers.onEvent(runtime, { type: 'session/started', session: { ...body, turns: [turn('first'), turn('now')] } }, fence(4))
  expect(shown().turns.map(one => one.id)).toEqual(['first', 'now'])
  expect(shown().historyPending).toBeUndefined()
})
