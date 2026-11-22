import { sessionKey, type SessionSummary } from '@harnessdesk/protocol'

/**
 * The order the sidebar reads in, as a list of conversations to walk.
 *
 * Previous and next conversation, and ⌘1–9, all mean "in the order the list
 * shows them", so the order is one function rather than a thing each key
 * works out for itself: Pinned first, in the order they were pinned; then each
 * project that is open, newest conversation first; then Chats. A project the
 * list has folded is skipped, because its rows are not on screen to be walked
 * through, and a conversation is named once however many of those hold it.
 * The sidebar's own "Show more" cut-off does not limit it: the row is
 * brought into view when it becomes the open one.
 */
export interface ConversationLists {
  readonly pinned: readonly SessionSummary[]
  readonly projects: readonly { readonly open: boolean; readonly sessions: readonly SessionSummary[] }[]
  readonly chats: readonly SessionSummary[]
}

export const conversationOrder = ({ pinned, projects, chats }: ConversationLists): string[] => {
  const seen = new Set<string>()
  const order: string[] = []
  const add = (summary: SessionSummary): void => {
    const key = String(sessionKey(summary.runtime, summary.id))
    if (seen.has(key)) return
    seen.add(key)
    order.push(key)
  }
  pinned.forEach(add)
  for (const project of projects) {
    if (project.open) [...project.sessions].sort((a, b) => b.updatedAt - a.updatedAt).forEach(add)
  }
  chats.forEach(add)
  return order
}

/**
 * The conversation one step from the open one, wrapping at either end. When
 * the open page is not in the list — a Team, a page, a conversation the list
 * does not show — the step starts from the end it is heading away from.
 */
export const stepConversation = (order: readonly string[], active: string | null, delta: 1 | -1): string | null => {
  if (order.length === 0) return null
  const at = active === null ? -1 : order.indexOf(active)
  if (at === -1) return order[delta === 1 ? 0 : order.length - 1] ?? null
  return order[(at + delta + order.length) % order.length] ?? null
}

/** The nth conversation, counting from one. */
export const conversationAt = (order: readonly string[], n: number): string | null => order[n - 1] ?? null
