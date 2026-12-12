import { describe, expect, it } from 'vitest'

import { sessionKey, type SessionSummary } from '@harnessdesk/protocol'

import { conversationAt, conversationOrder, stepConversation } from './conversation-order'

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
