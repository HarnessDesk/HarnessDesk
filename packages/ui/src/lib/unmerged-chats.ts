import { sessionKey, type SessionSummary, type Worktree } from '@harnessdesk/protocol'

/**
 * The listed conversations whose work is still only in their worktree. A
 * worktree speaks for one: the conversation it was made for, or where that one
 * is not listed the newest that worked in it, so a reviewer beside its author
 * is not held in the list for work that is not its own.
 */
export const unmergedChats = (worktrees: readonly Worktree[], listed: readonly SessionSummary[]): ReadonlySet<string> => {
  const chats = new Set<string>()
  const pending = worktrees.filter((tree) => tree.unmerged)
  if (pending.length === 0) return chats
  const byKey = new Set(listed.map((row) => String(sessionKey(row.runtime, row.id))))
  for (const { path, chat } of pending) {
    const maker = chat ? String(sessionKey(chat.runtime, chat.sessionId)) : null
    if (maker !== null && byKey.has(maker)) {
      chats.add(maker)
      continue
    }
    let newest: SessionSummary | undefined
    for (const row of listed) {
      if (row.cwd !== path && !row.cwd.startsWith(`${path.replace(/[\\/]$/, '')}/`)) continue
      if (!newest || row.updatedAt > newest.updatedAt) newest = row
    }
    if (newest) chats.add(String(sessionKey(newest.runtime, newest.id)))
  }
  return chats
}
