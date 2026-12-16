import { sessionId, sessionKey, type ConversationLineage, type Session, type SessionSummary } from '@harnessdesk/protocol'
import { describe, expect, it } from 'vitest'

import { nextNeedingYou } from '../lib/conversation-order'
import { newestSegmentFinished, rowSegmentKey } from '../state/conversation'
import { emptySnapshot, type AppSnapshot } from '../state/snapshot'
import { conversationAttention } from './SessionTree'

const row = (id: string, times: Partial<SessionSummary> = {}): SessionSummary => ({
  id: sessionId(id), runtime: 'fixture', title: id, preview: '', cwd: '/work', status: { type: 'notLoaded' },
  createdAt: 1, updatedAt: 1, git: null, repo: null, ...times,
}) as unknown as SessionSummary
const key = (id: string) => sessionKey('fixture', sessionId(id))
const lineage = {
  conversationId: 'conversation',
  segments: [{ runtime: 'fixture', sessionId: 'first' }, { runtime: 'fixture', sessionId: 'second' }],
} as unknown as ConversationLineage
const linked = (first: SessionSummary, second: SessionSummary, patch: Partial<AppSnapshot> = {}): AppSnapshot => ({
  ...emptySnapshot(), history: [first, second], conversationLineages: new Map([[key('first'), lineage], [key('second'), lineage]]), ...patch,
})
const of = (snapshot: AppSnapshot) => conversationAttention(snapshot, [String(key('first'))]).get(String(key('first')))

describe('what waits on you, after a conversation changed agents', () => {
  it('reads the newest segment: a turn finished there is unread', () => {
    expect(of(linked(row('first', { lastCompletedAt: 5, lastOpenedAt: 9 }), row('second', { lastCompletedAt: 20, lastOpenedAt: 10 })))).toBe('unread')
  })

  it('is read once the newest segment was opened, whatever the first one says', () => {
    expect(of(linked(row('first', { lastCompletedAt: 9, lastOpenedAt: 5 }), row('second', { lastCompletedAt: 20, lastOpenedAt: 30 })))).toBeUndefined()
  })

  it('finds a newest segment the loaded history page does not hold', () => {
    const first = row('first', { lastCompletedAt: 5, lastOpenedAt: 9 }), second = row('second', { lastCompletedAt: 20, lastOpenedAt: 10 })
    expect(of(linked(first, second, { history: [first], historyIdentity: [second] }))).toBe('unread')
  })

  it('moves on from the conversation in view, which is open by its newest segment', () => {
    const first = row('first', { lastCompletedAt: 20, lastOpenedAt: 10 }), other = row('other', { lastCompletedAt: 20, lastOpenedAt: 10 })
    const snapshot = linked(first, row('second', { lastCompletedAt: 20, lastOpenedAt: 10 }), { history: [first, other], activeSessionKey: key('second') })
    const order = [String(key('first')), String(key('other'))]
    const open = rowSegmentKey(snapshot.conversationLineages, key('second'))
    expect(open).toBe(key('first'))
    expect(nextNeedingYou(order, new Map(order.map(one => [one, 'unread'])), open)).toBe(String(key('other')))
  })

  it('does not jump to a failed background task because the last reply ended in a question', () => {
    const second = row('second')
    const live = { ...second, turns: [{ status: 'completed', items: [{ type: 'assistantMessage', text: 'Anything else?' }] }] } as unknown as Session
    const snapshot = linked(row('first'), second, {
      sessions: new Map([[key('second'), live]]),
      tasks: new Map([[key('second'), [{ id: 'check', kind: 'command', label: 'Check files', state: 'failed', stoppable: false }]]]),
    })
    expect(of(snapshot)).toBeUndefined()
    expect(of({ ...snapshot, queues: new Map([[key('second'), { status: 'paused', messages: [] }]]) })).toBe('needs-you')
  })

  it('skips a quiet newest segment even if its previous turn is unread', () => {
    const first = row('first'), second = row('second', { quietSince: 12, lastCompletedAt: 9, lastOpenedAt: 8 })
    const order = [String(key('first'))]
    const states = conversationAttention(linked(first, second), order)
    expect(states.size).toBe(0)
    expect(nextNeedingYou(order, states, null)).toBeNull()
  })

  it('honors a live clear over a stale quiet search hit when jumping to unread', () => {
    const first = row('first'), second = row('second', { quietSince: 12, lastCompletedAt: 9, lastOpenedAt: 8 })
    const live = { ...row('second'), turns: [] } as unknown as Session
    const snapshot = linked(first, second, { sessions: new Map([[key('second'), live]]) })
    const order = [String(key('first'))]
    expect(nextNeedingYou(order, conversationAttention(snapshot, order), null)).toBe(order[0])
  })

  it('has nothing to mark as new until the newest segment finishes a turn', () => {
    const first = row('first', { lastCompletedAt: 5, lastOpenedAt: 9 })
    expect(newestSegmentFinished(linked(first, row('second')), key('first'))).toBe(false)
    expect(newestSegmentFinished(linked(first, row('second', { lastCompletedAt: 20 })), key('first'))).toBe(true)
    expect(newestSegmentFinished({ ...emptySnapshot(), history: [first] }, key('first'))).toBe(true)
  })
})
