import { describe, expect, it } from 'vitest'

import { sessionKey, type SessionSummary } from '@harnessdesk/protocol'

import { conversationAt, conversationOrder, nextNeedingYou, stepConversation } from './conversation-order'

const one = (id: string, updatedAt: number): SessionSummary => ({
  id, runtime: 'codex', title: id, preview: '', cwd: '/work', status: { type: 'notLoaded' },
  createdAt: 1, updatedAt, git: null, repo: null,
}) as unknown as SessionSummary
const key = (id: string): string => String(sessionKey('codex', id))

describe('the order the sidebar reads in', () => {
  it('lists Pinned first, then each open project newest first, then Chats', () => {
    const order = conversationOrder({
      pinned: [one('p2', 1), one('p1', 9)],
      projects: [
        { open: true, sessions: [one('a-old', 10), one('a-new', 50)] },
        { open: true, sessions: [one('b', 30)] },
      ],
      chats: [one('c1', 5)],
    })
    expect(order).toEqual(['p2', 'p1', 'a-new', 'a-old', 'b', 'c1'].map(key))
  })

  it('skips a folded project, whose rows are not on screen to walk through', () => {
    const order = conversationOrder({
      pinned: [],
      projects: [
        { open: false, sessions: [one('hidden', 99)] },
        { open: true, sessions: [one('shown', 1)] },
      ],
      chats: [],
    })
    expect(order).toEqual([key('shown')])
  })

  it('names a conversation once, even when two lists hold it', () => {
    const order = conversationOrder({ pinned: [one('x', 1)], projects: [{ open: true, sessions: [one('x', 1), one('y', 2)] }], chats: [one('y', 2)] })
    expect(order).toEqual([key('x'), key('y')])
  })
})

describe('stepping through it', () => {
  const order = ['a', 'b', 'c'].map(key)

  it('moves one conversation along, and wraps at either end', () => {
    expect(stepConversation(order, key('a'), 1)).toBe(key('b'))
    expect(stepConversation(order, key('c'), 1)).toBe(key('a'))
    expect(stepConversation(order, key('a'), -1)).toBe(key('c'))
    expect(stepConversation(order, key('b'), -1)).toBe(key('a'))
  })

  it('starts from an end when the open page is not in the list', () => {
    expect(stepConversation(order, null, 1)).toBe(key('a'))
    expect(stepConversation(order, null, -1)).toBe(key('c'))
    expect(stepConversation(order, key('gone'), 1)).toBe(key('a'))
  })

  it('has nowhere to go from an empty list', () => {
    expect(stepConversation([], null, 1)).toBeNull()
  })

  it('jumps to the nth conversation, counting from one', () => {
    expect(conversationAt(order, 1)).toBe(key('a'))
    expect(conversationAt(order, 3)).toBe(key('c'))
    expect(conversationAt(order, 4)).toBeNull()
    expect(conversationAt(order, 0)).toBeNull()
  })
})

describe('the next conversation that needs you', () => {
  const order = ['a', 'b', 'c', 'd', 'e'].map(key)
  const states = (entries: Record<string, 'needs-you' | 'unread'>): ReadonlyMap<string, 'needs-you' | 'unread'> =>
    new Map(Object.entries(entries).map(([id, state]) => [key(id), state]))

  it('picks a conversation that needs you before an unread one, whatever the order', () => {
    expect(nextNeedingYou(order, states({ b: 'unread', d: 'needs-you' }), key('a'))).toBe(key('d'))
  })

  it('walks the sidebar order from after the open conversation, within a group', () => {
    const waiting = states({ b: 'needs-you', d: 'needs-you' })
    expect(nextNeedingYou(order, waiting, key('a'))).toBe(key('b'))
    expect(nextNeedingYou(order, waiting, key('b'))).toBe(key('d'))
    expect(nextNeedingYou(order, states({ b: 'unread', d: 'unread' }), key('b'))).toBe(key('d'))
  })

  it('wraps past the end of the list', () => {
    expect(nextNeedingYou(order, states({ b: 'needs-you', d: 'needs-you' }), key('d'))).toBe(key('b'))
  })

  it('never answers with the open conversation, even when it is the only one waiting', () => {
    expect(nextNeedingYou(order, states({ c: 'needs-you' }), key('c'))).toBeNull()
    expect(nextNeedingYou(order, states({ c: 'needs-you', e: 'unread' }), key('c'))).toBe(key('e'))
  })

  it('starts from the top when the open page is not in the list', () => {
    expect(nextNeedingYou(order, states({ b: 'needs-you', d: 'needs-you' }), null)).toBe(key('b'))
    expect(nextNeedingYou(order, states({ b: 'needs-you', d: 'needs-you' }), key('gone'))).toBe(key('b'))
  })

  it('has nowhere to go when nothing waits or the list is empty', () => {
    expect(nextNeedingYou(order, new Map(), key('a'))).toBeNull()
    expect(nextNeedingYou([], states({ b: 'needs-you' }), null)).toBeNull()
  })

  it('ignores a state for a conversation the order does not hold', () => {
    expect(nextNeedingYou(order, states({ zzz: 'needs-you' }), key('a'))).toBeNull()
  })
})
