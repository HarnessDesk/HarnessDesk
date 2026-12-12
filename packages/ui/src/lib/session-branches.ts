import { sessionKey, sessionLabel, type SessionSummary } from '@harnessdesk/protocol'

import { useSnapshot } from '../state/context'

/**
 * A session's branch is named by an id (`harnessdesk/session-<uuid>`), which
 * tells two conversations apart to nobody. The conversation knows its own
 * branch (`SessionSummary.worktree`), so a list of branches can say whose each
 * is. The branch name stays the secondary fact, in the row's `title`.
 */
export interface SessionBranches {
  /** What a branch is called in a list: its conversation's title, else its own name. */
  readonly label: (branch: string) => string
  /** The branch of the conversation in front, or null when it has none. */
  readonly focused: string | null
}

export const sessionBranches = (history: readonly SessionSummary[], activeKey: string | null): SessionBranches => {
  const titles = new Map<string, string>()
  let focused: string | null = null
  for (const row of history) {
    const branch = row.worktree?.branch
    if (!branch || row.worktree?.state === 'removed') continue
    if (!titles.has(branch)) titles.set(branch, sessionLabel(row.title, row.preview, ''))
    if (activeKey !== null && sessionKey(row.runtime, row.id) === activeKey) focused = branch
  }
  return { label: (branch) => titles.get(branch) || branch, focused }
}

export const useSessionBranches = (): SessionBranches => {
  const snapshot = useSnapshot()
  return sessionBranches(snapshot.history, snapshot.activeSessionKey)
}
