import { sessionKey, sessionLabel, type FlowExecution, type GoalView, type RuntimeId, type SessionId, type SessionSummary, type TeamState, type Worktree } from '@harnessdesk/protocol'

import { useMemo } from 'react'

import { useSnapshot } from '../state/context'
import type { AppSnapshot } from '../state/snapshot'
import { shortLabel } from './sessions'
import { dayOf } from './when'

/** What names a worktree or a branch that a conversation ran in. */
export interface SessionBranches {
  /** What a branch of the repository is called in a list: the title of the conversation it was made for, else its own name. */
  readonly label: (branch: string) => string
  /**
   * What a worktree is called: the conversation it was made for. Null where its own folder and branch say it already,
   * the main checkout among them. Never an id.
   */
  readonly place: (at: { readonly path: string; readonly branch?: string | null }) => string | null
  /** The branch of the conversation in front, or null when it has none in this repository. */
  readonly focused: string | null
  /** The agent of the conversation a worktree was made for, or null when no conversation names it. */
  readonly agent: (path: string, branch?: string | null) => RuntimeId | null
}

/** A folder or branch the desk named by an id (`harnessdesk/session-<uuid>`), which says nothing to a person. */
export const namedById = (name: string | null | undefined): boolean =>
  /^(?:session|lane)-[0-9a-f-]{8,}$/i.test(name?.split(/[\\/]/).filter(Boolean).at(-1) ?? '')

type Named = Pick<SessionSummary, 'title' | 'preview' | 'runtime'> & { readonly createdAt: number | null }

/** A conversation's title; without one, the day it started and the first words asked of it. */
const chatName = ({ title, preview, createdAt }: Named): string => {
  const titled = sessionLabel({ title }, '')
  if (titled) return titled
  const words = shortLabel(sessionLabel({ preview }, ''))
  const day = createdAt === null ? '' : dayOf(createdAt, Date.now())
  if (words) return day ? `${day} · ${words}` : words
  return day ? `Chat from ${day}` : 'Untitled chat'
}

/**
 * A worktree is named by an id, which tells two apart to nobody, so a list says
 * whose each is: the conversation it was made for. The host knows which that
 * was, archived or not (`Worktree.chat`, and `SessionWorktree.madeFor` on the
 * row of one that came later); the rows on screen carry a rename first. A
 * conversation that came to the worktree later, as a reviewer does, never
 * names it. The folder and the branch stay the secondary fact, in the row's
 * `title`.
 *
 * A path is one worktree. A branch name is not one branch: another project can
 * have the same, so branches are named only in the repository of `root`. A
 * worktree that was moved is at no path a conversation knows, and is found by
 * its branch in its own repository.
 */
export const sessionBranches = (
  history: readonly SessionSummary[],
  activeKey: string | null,
  worktrees: readonly Worktree[] = [],
  root: string | null = null,
): SessionBranches => {
  const main = worktrees.find((tree) => tree.isMain)?.path
  // The folder asked about may itself be one of the repository's worktrees.
  const home = root === null ? null : worktrees.some((tree) => tree.path === root) ? main
    : history.find((row) => row.repo && (row.cwd === root || row.worktree?.path === root))?.repo?.root ?? root
  const here = home ?? main ?? null
  const paths = new Map<string, Named>(), branches = new Map<string, Named>(), ownBranches = new Map<string, Named>()
  const rows = new Map<string, SessionSummary>()
  let focused: string | null = null
  const first = (names: Map<string, Named>, at: string, row: SessionSummary): void => {
    const held = names.get(at)
    if (!held || row.createdAt < held.createdAt!) names.set(at, row)
  }
  for (const row of history) rows.set(sessionKey(row.runtime, row.id), row)
  for (const row of history) {
    // A worktree the desk keeps no record of is still somebody's when only an id names its folder.
    if (!row.worktree && row.repo?.worktree && namedById(row.cwd)) first(paths, row.cwd, row)
    if (!row.worktree || row.worktree.state === 'removed') continue
    const { path, branch, madeFor } = row.worktree
    const local = branch && (home === null || !row.repo || row.repo.root === home) ? branch : null
    if (local && activeKey === sessionKey(row.runtime, row.id)) focused = local
    const own = branch && here !== null && row.repo?.root === here ? branch : null
    if (madeFor) {
      const maker = rows.get(sessionKey(madeFor.runtime, madeFor.sessionId)) ?? madeFor
      paths.set(path, maker)
      if (local) branches.set(local, maker)
      if (own) ownBranches.set(own, maker)
      continue
    }
    first(paths, path, row)
    if (local) first(branches, local, row)
    if (own) first(ownBranches, own, row)
  }
  for (const { path, branch, chat } of worktrees) {
    if (!chat) continue
    const named = rows.get(sessionKey(chat.runtime, chat.sessionId)) ?? chat
    paths.set(path, named)
    if (branch && (home === null || main === home)) branches.set(branch, named)
  }
  const madeFor = (path: string, branch?: string | null): Named | undefined => paths.get(path)
    ?? (branch && (root !== null || worktrees.some((tree) => tree.path === path)) ? ownBranches.get(branch) : undefined)
  return {
    label: (branch) => { const named = branches.get(branch); return named ? chatName(named) : branch },
    place: ({ path, branch }) => {
      const named = madeFor(path, branch)
      if (named) return chatName(named)
      return namedById(path) || namedById(branch) ? 'Worktree without a chat' : null
    },
    focused,
    agent: (path, branch) => madeFor(path, branch)?.runtime ?? null,
  }
}

/**
 * What tells apart rows that read the same. A race sends one prompt to
 * several agents, each in its own worktree, so a list named by conversation
 * showed the same wrapped title three times. Each row whose label another row
 * shares gets one word for its own line: the agent, when that differs among
 * them, else the branch's last segment, and nothing for a branch only an id
 * names. A row with a label of its own needs nothing, and gets nothing.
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
      const word = byAgent ? row.agent : namedById(row.branch) ? null : row.branch?.split('/').filter(Boolean).at(-1) ?? null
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
 *
 * A Team names only what it made. A folder whose first chat (`made`, by path) is none of the Team's keeps that
 * chat's name, though a seat of the Team sat there later, to read the work.
 */
export const laneNames = (
  history: readonly SessionSummary[],
  teams: ReadonlyMap<string, Pick<TeamState, 'name' | 'intents' | 'nicknames'>>,
  executions: ReadonlyMap<string, Pick<FlowExecution, 'goal' | 'rounds' | 'document'> & Partial<Pick<FlowExecution, 'operations'>>>,
  goals: ReadonlyMap<string, Pick<GoalView, 'members' | 'pastMembers'>> = new Map(),
  made: ReadonlyMap<string, string> = new Map(),
): Map<string, LaneName> => {
  const named = new Map<string, LaneName>()
  const seatsOf = (room: string): readonly string[] => {
    const goal = goals.get(room)
    return goal ? [...goal.members, ...(goal.pastMembers ?? [])].map(seat => sessionKey(seat.session.runtime as RuntimeId, seat.session.sessionId as SessionId)) : []
  }
  const elses = (path: string, own: ReadonlySet<string>): boolean => {
    const first = made.get(path)
    return first !== undefined && !own.has(first)
  }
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
    const own = new Set(seatsOf(room))
    // The seat that opened a lane names it; one that came to read the work later does not rename it.
    for (const seat of [...goal.members, ...(goal.pastMembers ?? [])].sort((a, b) => a.openedAt - b.openedAt)) {
      // A seat with no recorded place names no lane; a missing label is not worth the composer.
      if (!seat.checkout) continue
      const { cwd, branch, project } = seat.checkout
      if (cwd === project || named.has(cwd) || elses(cwd, own)) continue
      const card = [...executions.values()].find(one => one.goal === room && one.operations?.some(each => each.seat === seat.id))
        ?.operations?.find(one => one.seat === seat.id && one.kind === 'seat')?.card ?? null
      const key = sessionKey(seat.session.runtime as RuntimeId, seat.session.sessionId as SessionId)
      const attempt = card === null ? null : attemptOf(room, card)
      const who = team.nicknames?.[key] ?? seat.agent?.name ?? null
      const name = { label: attempt ? `${attempt} · ${team.name}` : who ? `${team.name} · ${who}` : team.name, agent: seat.session.runtime as RuntimeId, model: seat.ran?.on.at(-1)?.model ?? null }
      named.set(cwd, name)
      if (branch && !named.has(branch)) named.set(branch, name)
    }
  }
  const where = new Map(history.map(row => [sessionKey(row.runtime, row.id), row.cwd] as const))
  for (const [room, team] of teams) {
    const own = new Set([...seatsOf(room), ...Object.keys(team.nicknames ?? {}),
      ...team.intents.flatMap(card => card.claim ? [sessionKey(card.claim.runtime, card.claim.sessionId)] : [])])
    for (const card of team.intents) {
      if (!card.claim) continue
      const key = sessionKey(card.claim.runtime, card.claim.sessionId)
      const cwd = where.get(key)
      if (!cwd || named.has(cwd) || elses(cwd, own)) continue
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

type Placed = { readonly path: string; readonly branch: string | null }

/** What each worktree in a list is called, and the word that tells apart two called the same. */
export interface WorktreeRowNames {
  readonly label: (entry: Placed) => string
  /** A Team's lane, whose name is its Team's and attempt's. */
  readonly lane: (entry: Placed) => LaneName | undefined
  readonly apart: ReadonlyMap<string, string>
}

type NamingFacts = Pick<AppSnapshot, 'history' | 'activeSessionKey' | 'worktrees' | 'teams' | 'flowExecutions' | 'goals' | 'runtimes' | 'models'>

/** The first chat made in each worktree, by its path, where the desk says which that was. */
const firstChats = (history: readonly SessionSummary[], worktrees: readonly Worktree[]): ReadonlyMap<string, string> => new Map([
  ...history.flatMap((row) => row.worktree?.madeFor ? [[row.worktree.path, sessionKey(row.worktree.madeFor.runtime, row.worktree.madeFor.sessionId)] as const] : []),
  ...worktrees.flatMap(({ path, chat }) => chat ? [[path, sessionKey(chat.runtime, chat.sessionId)] as const] : []),
])

/** What tells one folder from another in a word: the head of its id, else the end of the name a person gave it. */
const shortId = ({ path, branch }: Placed): string => {
  for (const name of [path, branch]) {
    const id = /(?:^|[\\/])(?:session|lane)-([0-9a-f]{8})[0-9a-f-]*$/i.exec(name ?? '')?.[1]
    if (id) return id
  }
  return (branch ?? path).split(/[\\/]/).filter(Boolean).at(-1) ?? ''
}

/**
 * The names for a list of worktrees, the same in the composer and the sidebar. A Team's lane is named for its Team
 * and attempt, any other for the first chat made there. Two that would read the same get a word behind the name:
 * the agent where that differs among them (one prompt raced on several), else their short id. No other row gets one.
 */
export const worktreeRowNames = (snapshot: NamingFacts, entries: readonly Placed[]): WorktreeRowNames => {
  const sessions = sessionBranches(snapshot.history, snapshot.activeSessionKey, snapshot.worktrees)
  const lanes = laneNames(snapshot.history, snapshot.teams, snapshot.flowExecutions, snapshot.goals, firstChats(snapshot.history, snapshot.worktrees))
  const lane = (entry: Placed): LaneName | undefined => lanes.get(entry.path) ?? (entry.branch ? lanes.get(entry.branch) : undefined)
  const label = (entry: Placed): string => lane(entry)?.label ?? sessions.place(entry) ?? entry.branch ?? '(detached)'
  const agentName = (id: RuntimeId | null | undefined): string | null =>
    id ? snapshot.runtimes.find((runtime) => runtime.id === id)?.presentation.name ?? null : null
  const apart = new Map<string, string>()
  // A lane says what works in it: its model, as the attempt is named where one is chosen, else its agent.
  for (const entry of entries) {
    const held = lane(entry)
    if (!held) continue
    const maker = (held.model ? snapshot.models.find((one) => one.id === held.model)?.displayName ?? held.model : null) ?? agentName(held.agent)
    if (maker) apart.set(entry.path, maker)
  }
  const alike = new Map<string, Placed[]>()
  for (const entry of entries) {
    const read = JSON.stringify([label(entry), lane(entry) ? apart.get(entry.path) : null])
    alike.set(read, [...(alike.get(read) ?? []), entry])
  }
  for (const group of alike.values()) {
    if (group.length < 2) continue
    const agents = group.map((entry) => lane(entry) ? null : agentName(sessions.agent(entry.path, entry.branch)))
    const byAgent = new Set(agents).size === group.length && !agents.includes(null)
    group.forEach((entry, index) => {
      const word = byAgent ? agents[index]! : shortId(entry)
      apart.set(entry.path, lane(entry) && apart.has(entry.path) ? `${apart.get(entry.path)} · ${word}` : word)
    })
  }
  return { label, lane, apart }
}

/** What one folder is called where a person reads its name: its Team's attempt or its chat, else null for the folder's own name. */
export const usePlaceName = (): (at: { readonly path: string; readonly branch?: string | null }) => string | null => {
  const { history, activeSessionKey, worktrees, teams, flowExecutions, goals } = useSnapshot()
  return useMemo(() => {
    const sessions = sessionBranches(history, activeSessionKey, worktrees)
    const lanes = laneNames(history, teams, flowExecutions, goals, firstChats(history, worktrees))
    return (at) => (lanes.get(at.path) ?? (at.branch ? lanes.get(at.branch) : undefined))?.label ?? sessions.place(at)
  }, [history, activeSessionKey, worktrees, teams, flowExecutions, goals])
}

/** The names in one repository, given by any folder of it. */
export const useSessionBranches = (root: string | null): SessionBranches => {
  const snapshot = useSnapshot()
  return sessionBranches(snapshot.history, snapshot.activeSessionKey, snapshot.worktrees, root)
}
