import { sessionId, sessionKey, type ConversationLineage, type SessionSummary } from '@harnessdesk/protocol'
import { describe, expect, it } from 'vitest'

import { emptySnapshot, type AppSnapshot } from '../state/snapshot'
import { conversationAttention } from './SessionTree'

const row = (id: string, times: Partial<SessionSummary> = {}): SessionSummary => ({
  id: sessionId(id), runtime: 'codex', title: id, preview: '', cwd: '/work', status: { type: 'notLoaded' },
  createdAt: 1, updatedAt: 1, git: null, repo: null, ...times,
}) as unknown as SessionSummary
const key = (id: string) => sessionKey('codex' as never, sessionId(id))
const lineage = {
  conversationId: 'conversation',
  segments: [{ runtime: 'codex', sessionId: 'first' }, { runtime: 'codex', sessionId: 'second' }],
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
})
