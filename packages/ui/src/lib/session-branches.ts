import { sessionKey, sessionLabel, type FlowExecution, type GoalView, type RuntimeId, type SessionId, type SessionSummary, type TeamState } from '@harnessdesk/protocol'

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

/** What a Team's lane worktree is called in a list, and whose agent works in it. */
export interface LaneName {
  readonly label: string
  readonly agent: RuntimeId
  /** The model the seat was opened on, when the desk recorded one. */
  readonly model: string | null
}

/**
 * A Team's lane worktrees, named for the Team and the attempt or seat working in each.
 *
 * A Team cuts a worktree per seat on a branch named by an id (`harnessdesk/lane-<uuid>`), and no conversation
 * records it as its own, so a list of worktrees offered two of those ids for a Side by side and nothing else.
 * Two records say whose a lane is: the seat the Goal keeps, which holds the folder and branch it was opened on and
 * outlives both the card's claim and the conversation, and, for a Team without one, the conversation holding a card.
 * Reading only the second left every finished race as ids again, because a finished card has released its claim
 * (UX round 12-15, sam-0374). A round of competitors calls each lane by its attempt, as the run does ("Attempt A"),
 * and any other card by the seat's name. Keyed by the worktree's path and by its branch, which a list may hold either of.
 */
export const laneNames = (
  history: readonly SessionSummary[],
  teams: ReadonlyMap<string, Pick<TeamState, 'name' | 'intents' | 'nicknames'>>,
  executions: ReadonlyMap<string, Pick<FlowExecution, 'goal' | 'rounds' | 'document'> & Partial<Pick<FlowExecution, 'operations'>>>,
  goals: ReadonlyMap<string, Pick<GoalView, 'members' | 'pastMembers'>> = new Map(),
): Map<string, LaneName> => {
  const named = new Map<string, LaneName>()
  const attemptOf = (room: string, card: number): string | null => {
    for (const execution of executions.values()) {
      if (execution.goal !== room) continue
      const round = execution.rounds.find(one => one.cards.includes(card))
      const role = round && execution.document.format === 'agents' ? execution.document.flow.roles.find(one => one.id === round.role) : undefined
      if (!round || round.cards.length < 2 || role?.kind !== 'agent' || !('isolate' in role) || role.isolate !== true) continue
      const index = round.cards.indexOf(card)
      return `Attempt ${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[index] ?? index + 1}`
    }
    return null
  }
  for (const [room, goal] of goals) {
    const team = teams.get(room)
    if (!team) continue
    // The seat that opened a lane names it; one that came to read the work later does not rename it.
    for (const seat of [...goal.members, ...(goal.pastMembers ?? [])].sort((a, b) => a.openedAt - b.openedAt)) {
      // A seat with no recorded place names no lane; a missing label is not worth the composer.
      if (!seat.checkout) continue
      const { cwd, branch, project } = seat.checkout
      if (cwd === project || named.has(cwd)) continue
      const card = [...executions.values()].find(one => one.goal === room && one.operations?.some(each => each.seat === seat.id))
        ?.operations?.find(one => one.seat === seat.id && one.kind === 'seat')?.card ?? null
      const key = sessionKey(seat.session.runtime as RuntimeId, seat.session.sessionId as SessionId)
      const attempt = card === null ? null : attemptOf(room, card)
      const who = team.nicknames?.[key] ?? seat.agent?.name ?? null
      const name = { label: attempt ? `${attempt} · ${team.name}` : who ? `${team.name} · ${who}` : team.name, agent: seat.session.runtime as RuntimeId, model: seat.seat.model ?? null }
      named.set(cwd, name)
      if (branch && !named.has(branch)) named.set(branch, name)
    }
  }
  const where = new Map(history.map(row => [sessionKey(row.runtime, row.id), row.cwd] as const))
  for (const [room, team] of teams) {
    for (const card of team.intents) {
      if (!card.claim) continue
      const key = sessionKey(card.claim.runtime, card.claim.sessionId)
      const cwd = where.get(key)
      if (!cwd || named.has(cwd)) continue
      const attempt = attemptOf(room, card.id)
      const seat = team.nicknames?.[key]
      named.set(cwd, { label: attempt ? `${attempt} · ${team.name}` : seat ? `${team.name} · ${seat}` : team.name, agent: card.claim.runtime, model: null })
    }
  }
  return named
}

/**
 * The Teams whose lanes are among `places` and whose runs are not read yet. A finished run is not read until
 * something shows it, and without it an attempt's letter is not known.
 */
export const lanesAwaitingRuns = (
  places: readonly { readonly path: string; readonly branch: string | null }[],
  goals: ReadonlyMap<string, Pick<GoalView, 'members' | 'pastMembers'>>,
  executions: ReadonlyMap<string, Pick<FlowExecution, 'goal'>>,
): string[] => {
  const paths = new Set(places.map(one => one.path))
  const read = new Set([...executions.values()].map(one => String(one.goal)))
  return [...goals].filter(([room, goal]) => !read.has(room)
    && [...goal.members, ...(goal.pastMembers ?? [])].some(seat => seat.checkout && seat.checkout.cwd !== seat.checkout.project && paths.has(seat.checkout.cwd)))
    .map(([room]) => room)
}

export const useSessionBranches = (): SessionBranches => {
  const snapshot = useSnapshot()
  return sessionBranches(snapshot.history, snapshot.activeSessionKey)
}
