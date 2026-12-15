import { sessionKey, sessionLabel, type RuntimeId, type SessionSummary } from '@harnessdesk/protocol'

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
  /** The agent of the conversation a branch is for, or null when no conversation names it. */
  readonly agent: (branch: string) => RuntimeId | null
}

export const sessionBranches = (history: readonly SessionSummary[], activeKey: string | null): SessionBranches => {
  const titles = new Map<string, string>()
  const agents = new Map<string, RuntimeId>()
  let focused: string | null = null
  for (const row of history) {
    const branch = row.worktree?.branch
    if (!branch || row.worktree?.state === 'removed') continue
    if (!titles.has(branch)) titles.set(branch, sessionLabel(row.title, row.preview, ''))
    if (!agents.has(branch)) agents.set(branch, row.runtime)
    if (activeKey !== null && sessionKey(row.runtime, row.id) === activeKey) focused = branch
  }
  return { label: (branch) => titles.get(branch) || branch, focused, agent: (branch) => agents.get(branch) ?? null }
}

/**
 * What tells apart rows that read the same. A race sends one prompt to
 * several agents, each in its own worktree, so a list named by conversation
 * showed the same wrapped title three times. Each row whose label another row
 * shares gets one word for its own line: the agent, when that differs among
 * them, else the branch's last segment. A row with a label of its own needs
 * nothing, and gets nothing.
 */
export const tellApart = <Row extends { readonly label: string; readonly agent: string | null; readonly branch: string | null }>(
  rows: readonly Row[],
): Map<Row, string> => {
  const told = new Map<Row, string>()
  const groups = new Map<string, Row[]>()
  for (const row of rows) groups.set(row.label, [...(groups.get(row.label) ?? []), row])
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const agents = new Set(group.map((row) => row.agent))
    const byAgent = agents.size === group.length && !agents.has(null)
    for (const row of group) {
      const word = byAgent ? row.agent : row.branch?.split('/').filter(Boolean).at(-1) ?? null
      if (word) told.set(row, word)
    }
  }
  return told
}

export const useSessionBranches = (): SessionBranches => {
  const snapshot = useSnapshot()
  return sessionBranches(snapshot.history, snapshot.activeSessionKey)
}
