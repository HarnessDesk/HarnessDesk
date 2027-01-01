import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  runtimeId,
  sessionId,
  sessionKey,
  type AgentEvent,
  type SessionQueue,
  type UserContent,
} from '@harnessdesk/protocol'

import type { TransportEvents } from '../lib/transport'
import { onOwnMessage } from '../lib/own-message'
import { AppStore } from './store'

/**
 * The renderer's copy of the queue.
 *
 * It is a projection and nothing more: the host sends the whole list every
 * time, so the store replaces rather than patches, and a conversation with
 * nothing waiting has no entry at all — which is what lets every reader ask
 * `queues.get(key)` and treat "nothing" as nothing.
 */

let store: AppStore
const RUNTIME = runtimeId('alpha')
const KEY = sessionKey(RUNTIME, 's1')

const queue = (...lines: string[]): SessionQueue => ({
  status: 'waiting',
  reason: null,
  messages: lines.map((line, index) => ({
    id: `q${index}`,
    input: [{ type: 'text' as const, text: line }],
    queuedAt: 0,
    state: 'queued' as const,
  })),
})

/** The socket's own callback, which is the only way an event enters the store. */
const feed = (event: AgentEvent): void => {
  const transport = store.transport as unknown as { handlers: TransportEvents }
  transport.handlers.onEvent(RUNTIME, event)
}

beforeEach(() => {
  sessionStorage.clear()
  // Never connected: the socket queues, and nothing here reaches the wire.
  store = new AppStore('ws://localhost:0/')
})

describe('the queue in the store', () => {
  it('sends a full queued-message replacement and leaves refusal to its caller', async () => {
    const request = vi.spyOn(store.transport, 'request').mockRejectedValueOnce(new Error('message is being delivered'))
    const input: UserContent[] = [
      { type: 'text', text: 'edited' },
      { type: 'mention', name: 'plan.md', path: '/w/plan.md' },
    ]
    await expect(store.updateQueued('q7', input, KEY)).rejects.toThrow('message is being delivered')
    expect(request).toHaveBeenCalledWith('turn/queue/update', { runtime: RUNTIME, sessionId: 's1', id: 'q7', input })
  })

  it('reports a refused steer and keeps its refusal reason visible', async () => {
    vi.spyOn(store.transport, 'request').mockRejectedValueOnce(new Error('turn already ended'))
    await expect(store.steer([{ type: 'text', text: 'keep this' }], KEY)).resolves.toBe(false)
    expect(store.getSnapshot().notices.some((notice) => notice.message.includes('turn already ended'))).toBe(true)
  })

  it('reports an accepted steer', async () => {
    vi.spyOn(store.transport, 'request').mockResolvedValueOnce(null)
    await expect(store.steer([{ type: 'text', text: 'keep this' }], KEY)).resolves.toBe(true)
  })

  for (const reason of ['turn already ended', 'The connection to HarnessDesk was lost.', 'The request timed out.']) {
    it(`lets the composer own the steer failure: ${reason}`, async () => {
      vi.spyOn(store.transport, 'request').mockRejectedValueOnce(new Error(reason))
      const onFailure = vi.fn((message: string) => store.addRecoverableDraft(KEY, {
        text: 'keep this', attachments: [{ name: 'spec.md', path: '/w/spec.md', kind: 'file' }], detail: message,
      }))
      await expect(store.steer([{ type: 'text', text: 'keep this' }], KEY, onFailure)).resolves.toBe(false)
      expect(onFailure).toHaveBeenCalledExactlyOnceWith(reason, false)
      expect(store.getSnapshot().notices).toHaveLength(0)
      window.dispatchEvent(new Event('pagehide'))
      const reopened = new AppStore('ws://localhost:0/')
      expect(reopened.getSnapshot().recoverableDrafts.get(KEY)?.[0]).toMatchObject({
        text: 'keep this', detail: reason, attachments: [{ name: 'spec.md', path: '/w/spec.md' }],
      })
    })
  }

  it('says a message may have arrived when the connection went before its answer', async () => {
    const lost = (unanswered: boolean) => Object.assign(new Error('The connection to HarnessDesk was lost.'), unanswered ? { unanswered } : {})
    vi.spyOn(store.transport, 'request').mockRejectedValueOnce(lost(true)).mockRejectedValueOnce(lost(false))
    const refused = vi.fn()
    await store.queue([{ type: 'text', text: 'keep this' }], KEY, undefined, refused)
    await store.queue([{ type: 'text', text: 'keep this' }], KEY, undefined, refused)
    expect(refused.mock.calls.map(([message]) => message)).toEqual([
      'The connection to HarnessDesk was lost, and your message may have arrived. Look before you send it again.',
      'The connection to HarnessDesk was lost.',
    ])
  })

  it('starts with nothing, and takes the whole list the host sends', () => {
    expect(store.getSnapshot().queues.size).toBe(0)
    feed({ type: 'session/queue', sessionId: sessionId('s1'), queue: queue('a', 'b') })
    expect(store.getSnapshot().queues.get(KEY)?.messages.map((message) => message.id)).toEqual(['q0', 'q1'])
  })

  it('replaces rather than merging, so a reorder is not two lists at once', () => {
    feed({ type: 'session/queue', sessionId: sessionId('s1'), queue: queue('a', 'b') })
    const reordered: SessionQueue = { ...queue(), messages: [...queue('a', 'b').messages].reverse() }
    feed({ type: 'session/queue', sessionId: sessionId('s1'), queue: reordered })
    expect(store.getSnapshot().queues.get(KEY)?.messages.map((message) => message.id)).toEqual(['q1', 'q0'])
  })

  it('drops the entry entirely once the queue has drained', () => {
    feed({ type: 'session/queue', sessionId: sessionId('s1'), queue: queue('a') })
    feed({ type: 'session/queue', sessionId: sessionId('s1'), queue: queue() })
    expect(store.getSnapshot().queues.has(KEY)).toBe(false)
  })

  it('keeps a pause and its reason, which is the whole point of the state', () => {
    feed({
      type: 'session/queue',
      sessionId: sessionId('s1'),
      queue: { ...queue('a'), status: 'paused', reason: 'The turn was stopped.' },
    })
    const stored = store.getSnapshot().queues.get(KEY)
    expect(stored?.status).toBe('paused')
    expect(stored?.reason).toBe('The turn was stopped.')
  })

  it('keeps an unconfirmed send after the last reply leaves and clears it on dismissal', () => {
    const held = { ...queue(), status: 'paused', unconfirmedSend: true, reason: 'Delivery could not be confirmed.' } as const
    feed({ type: 'session/queue', sessionId: sessionId('s1'), queue: held })
    expect(store.getSnapshot().queues.get(KEY)).toEqual(held)
    feed({ type: 'session/queue', sessionId: sessionId('s1'), queue: queue() })
    expect(store.getSnapshot().queues.has(KEY)).toBe(false)
  })

  it('keeps one conversation’s queue out of another’s', () => {
    feed({ type: 'session/queue', sessionId: sessionId('s1'), queue: queue('mine') })
    feed({ type: 'session/queue', sessionId: sessionId('s2'), queue: queue('theirs') })
    expect(store.getSnapshot().queues.get(KEY)?.messages).toHaveLength(1)
    expect(store.getSnapshot().queues.get(sessionKey(RUNTIME, 's2'))?.messages).toHaveLength(1)
  })

  it('scopes refused drafts by conversation and restores them after a store remount', () => {
    store.addRecoverableDraft(KEY, {
      text: 'revised for A',
      attachments: [{ name: 'plan.md', path: '/w/plan.md', kind: 'file' }],
      detail: 'Your edit wasn’t saved — the original was already sent. Restore it to the composer.',
    })
    window.dispatchEvent(new Event('pagehide'))
    const other = sessionKey(RUNTIME, 's2')
    expect(store.getSnapshot().recoverableDrafts.get(other)).toBeUndefined()
    expect(store.getSnapshot().recoverableDrafts.get(KEY)?.[0]?.text).toBe('revised for A')

    store = new AppStore('ws://localhost:0/')
    expect(store.getSnapshot().recoverableDrafts.get(other)).toBeUndefined()
    expect(store.getSnapshot().recoverableDrafts.get(KEY)?.[0]).toMatchObject({
      text: 'revised for A',
      detail: 'Your edit wasn’t saved — the original was already sent. Restore it to the composer.',
      attachments: [{ name: 'plan.md', kind: 'file' }],
    })
  })

  it('keeps recovery for a pass-over archived after removal, and prunes it on confirmed delete', async () => {
    vi.spyOn(store.transport, 'request').mockResolvedValue(null)
    store.addRecoverableDraft(KEY, { text: 'keep me until delete', attachments: [], detail: 'Restore it.' })
    store.drafts.setLive(KEY, { text: 'unsent live draft', attachments: [] })
    window.dispatchEvent(new Event('pagehide'))
    await store.archiveSession(sessionId('s1'), RUNTIME)
    await store.unarchiveSession(sessionId('s1'), RUNTIME)
    expect(store.getSnapshot().recoverableDrafts.get(KEY)).toHaveLength(1)
    expect(store.drafts.live(KEY)?.text).toBe('unsent live draft')

    const transport = store.transport as unknown as { handlers: TransportEvents }
    transport.handlers.onNotification({ method: 'session/removed', params: { runtime: RUNTIME, sessionId: sessionId('s1'), deleted: false } })
    expect(store.getSnapshot().recoverableDrafts.get(KEY)).toHaveLength(1)
    expect(store.drafts.live(KEY)?.text).toBe('unsent live draft')
    expect(JSON.parse(sessionStorage.getItem('harnessdesk:drafts:v1') ?? '{}')[KEY].recoverable).toHaveLength(1)

    transport.handlers.onNotification({ method: 'session/removed', params: { runtime: RUNTIME, sessionId: sessionId('s1'), deleted: true } })
    expect(store.getSnapshot().recoverableDrafts.has(KEY)).toBe(false)
    expect(store.drafts.live(KEY)).toBeNull()
    expect(JSON.parse(sessionStorage.getItem('harnessdesk:drafts:v1') ?? '{}')[KEY]).toBeUndefined()

    // A send already in flight can refuse after the delete notification. Its
    // callback must not recreate recovery for the conversation just deleted.
    store.addRecoverableDraft(KEY, { text: 'late refusal', attachments: [], detail: 'Restore it.' })
    expect(store.getSnapshot().recoverableDrafts.has(KEY)).toBe(false)
    expect(JSON.parse(sessionStorage.getItem('harnessdesk:drafts:v1') ?? '{}')[KEY]).toBeUndefined()
  })

  it('explains when recovery could not be saved for a reload', async () => {
    vi.spyOn(store.transport, 'request').mockResolvedValue({} as never)
    await store.loadPreferences()
    vi.useFakeTimers()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    store.addRecoverableDraft(KEY, { text: 'memory only', attachments: [], detail: 'Restore it.' })
    vi.advanceTimersByTime(300)
    expect(store.getSnapshot().recoverableDrafts.get(KEY)?.[0]?.detail).toBe(
      "Restore it. Not saved for a reload — it stays only while this window is open.",
    )
    expect(sessionStorage.getItem('harnessdesk:drafts:v1')).toBeNull()
    expect(store.getSnapshot().inbox).toHaveLength(1)
    expect(store.getSnapshot().inbox[0]).toMatchObject({ kind: 'app:drafts', title: expect.stringContaining('stays only while this window is open') })
    expect(store.getSnapshot().notices).toEqual([])
    vi.useRealTimers()
  })
})

describe('what the person sent', () => {
  const heard: string[][] = []
  let stop = () => {}
  beforeEach(() => { heard.length = 0; stop(); stop = onOwnMessage(keys => { heard.push([...keys]) }) })
  const text: UserContent[] = [{ type: 'text', text: 'go on' }]

  it('is said for a message that starts a turn, and not for one that waits its turn, is for later or was refused', async () => {
    const request = vi.spyOn(store.transport, 'request')
    request.mockResolvedValueOnce({ queuedId: null, sent: true } as never)
    await store.queue(text, KEY)
    expect(heard).toEqual([[KEY]])
    request.mockResolvedValueOnce({ queuedId: 'q1', sent: false } as never)
    await store.queue(text, KEY)
    request.mockResolvedValueOnce({ queuedId: 'q2', sent: false } as never)
    await store.queue(text, KEY, Date.now() + 60_000)
    request.mockRejectedValueOnce(new Error('no'))
    await store.queue(text, KEY, undefined, () => {})
    expect(heard).toEqual([[KEY]])
  })

  it('is said when a message that waited is sent on by hand', async () => {
    vi.spyOn(store.transport, 'request').mockResolvedValue(undefined as never)
    await store.sendQueuedNow('q1', KEY)
    await store.flushQueue(KEY)
    expect(heard).toEqual([[KEY], [KEY]])
  })

  it('is said for the members of a grid that take it now, and not for one at work', async () => {
    vi.spyOn(store.transport, 'request').mockResolvedValue({ batch: 'b', delivered: 1, queued: 1, refused: 0 } as never)
    const session = (id: string, status: string) => ({ id, runtime: RUNTIME, cwd: '/w', turns: [], status: { type: status }, createdAt: 1, updatedAt: 1, itemsLoaded: true })
    const idle = sessionKey(RUNTIME, 'idle'), working = sessionKey(RUNTIME, 'working')
    Object.assign(store.getSnapshot(), { sessions: new Map([[idle, session('idle', 'idle')], [working, session('working', 'active')]]) })
    await store.teamHandout('room', 'go on', [{ runtime: RUNTIME, sessionId: 'idle' as never }, { runtime: RUNTIME, sessionId: 'working' as never }])
    expect(heard).toEqual([[idle]])
  })
})
