import { sessionKey, type SessionSummary } from '@harnessdesk/protocol'

/**
 * The order the sidebar reads in, as a list of conversations to walk.
 *
 * Previous and next conversation, and ⌘1–9, all mean "in the order the list
 * shows them", so the order is one function rather than a thing each key
 * works out for itself: Pinned first, in the order they were pinned; then each
 * project that is open, newest row first, with each Team’s conversations
 * in roster order at its row; then Chats. A project the
 * list has folded is skipped, because its rows are not on screen to be walked
 * through, and a conversation is named once however many of those hold it.
 * The sidebar's own "Show more" cut-off does not limit it: the row is
 * brought into view when it becomes the open one.
 */
interface ConversationTeam {
  readonly updatedAt: number
  readonly sessions: readonly SessionSummary[]
}

export interface ConversationLists {
  readonly pinned: readonly SessionSummary[]
  readonly projects: readonly { readonly open: boolean; readonly sessions: readonly SessionSummary[]; readonly teams?: readonly ConversationTeam[] }[]
  readonly chats: readonly SessionSummary[]
  readonly chatTeams?: readonly ConversationTeam[]
}

export const conversationOrder = ({ pinned, projects, chats, chatTeams = [] }: ConversationLists): string[] => {
  const seen = new Set<string>()
  const order: string[] = []
  const add = (summary: SessionSummary): void => {
    const key = String(sessionKey(summary.runtime, summary.id))
    if (seen.has(key)) return
    seen.add(key)
    order.push(key)
  }
  const addRows = (sessions: readonly SessionSummary[], teams: readonly ConversationTeam[] = []): void => {
    const rows = [...teams, ...sessions.map(summary => ({ updatedAt: summary.updatedAt, sessions: [summary] }))]
    rows.sort((a, b) => b.updatedAt - a.updatedAt).forEach(row => row.sessions.forEach(add))
  }
  pinned.forEach(add)
  for (const project of projects) {
    if (project.open) addRows(project.sessions, project.teams)
  }
  addRows(chats, chatTeams)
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

/** What makes a conversation worth jumping to: it is waiting on you, or finished with news you have not read. */
export type ConversationAttention = 'needs-you' | 'unread'

/**
 * The next conversation waiting on you, walking the same order the other keys
 * walk. Those that need you come first, then the unread ones; within each
 * group the walk starts after the open conversation and wraps, and never
 * answers with the open one. When the open page is not in the list the walk
 * starts from the top. Null when nothing is waiting.
 */
export const nextNeedingYou = (
  order: readonly string[],
  states: ReadonlyMap<string, ConversationAttention>,
  active: string | null,
): string | null => {
  const at = active === null ? -1 : order.indexOf(active)
  const walk = [...order.slice(at + 1), ...order.slice(0, Math.max(at, 0))]
  return walk.find(key => states.get(key) === 'needs-you') ?? walk.find(key => states.get(key) === 'unread') ?? null
}
