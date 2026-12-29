/**
 * The marks a request carries in the window: what it names outside the conversation's project and on the network,
 * laid beside what the agent sent so nothing is said twice. The reading itself is `approvalReach` in the protocol;
 * this says what the desk knows the project to be. Marks only: nothing here answers a request.
 */
import { approvalReach, outsideProject, sessionKey, type AgentItem, type Approval, type ReachGround, type SessionKey } from '@harnessdesk/protocol'

import type { AppSnapshot } from '../state/snapshot'
import { escapeControls } from './escape-controls'
import { isPathInside, shortPath } from './paths'
import { sanitizeText } from './sanitize'

/** The one phrase for a path the project does not hold. */
export const OUTSIDE = 'Outside the project'

export interface RequestReach {
  /** The agent's own filesystem entries, without the ones known to be outside. */
  readonly filesystem: readonly string[]
  /** Folders outside the project, ready to show. */
  readonly outside: readonly string[]
  /** The agent's own hosts, then the ones the request names besides. */
  readonly network: readonly string[]
  /** The command runs in a folder outside the project. */
  readonly runsOutside: boolean
}

type Facts = Pick<AppSnapshot, 'sessions' | 'history' | 'workspaces' | 'worktrees' | 'home'>

/**
 * The folders that are the conversation's project: its own, what is linked into it, and every checkout the desk knows
 * of its repository. A second clone of the same remote is another folder and is not among them.
 */
const groundOf = (snapshot: Facts, key: SessionKey): ReachGround => {
  const session = snapshot.sessions.get(key)
  const own = snapshot.history.find(row => sessionKey(row.runtime, row.id) === key)
  const cwd = session?.cwd ?? own?.cwd ?? null
  if (!cwd) return { cwd: null, home: snapshot.home || null, roots: [] }
  const roots = new Set<string>([cwd])
  const add = (path: string | null | undefined): void => { if (path) roots.add(path) }
  add((session ?? own)?.folderBinding?.path)
  session?.settings?.projectRoots?.forEach(add)
  add(own?.worktree?.path)
  // The workspace nearest the conversation's folder says which repository that is, where its own row does not.
  const holding = snapshot.workspaces
    .filter(one => [one.path, one.realPath, one.checkoutRoot].some(path => path && isPathInside(cwd, path)))
    .sort((a, b) => b.path.length - a.path.length)
  const exact = holding.filter(one => one.path === cwd || one.realPath === cwd)
  exact.forEach(one => { add(one.path); add(one.realPath) })
  const repository = own?.repo?.root ?? holding.find(one => one.repo)?.repo?.root
  if (repository) {
    add(repository)
    for (const one of snapshot.workspaces) {
      if (one.repo?.root !== repository) continue
      // A package opened inside the checkout is covered by the checkout's top.
      add(one.checkoutRoot ?? one.path)
      add(one.path)
      add(one.realPath)
    }
    for (const row of snapshot.history) if (row.repo?.root === repository) { add(row.cwd); add(row.worktree?.path) }
  }
  if (snapshot.worktrees.some(tree => tree.path === repository || tree.path === cwd)) snapshot.worktrees.forEach(tree => add(tree.path))
  return { cwd, home: snapshot.home || null, roots: [...roots] }
}

const itemOf = (snapshot: Facts, key: SessionKey, approval: Approval): AgentItem | null => {
  if (approval.itemId === undefined) return null
  const turns = snapshot.sessions.get(key)?.turns ?? []
  for (let at = turns.length - 1; at >= 0; at--) {
    const found = turns[at]!.items.find(item => item.id === approval.itemId)
    if (found) return found
  }
  return null
}

/** Agent words on the card: invisible characters made visible, then the card's sanitizer. */
const clean = (entry: string): string => sanitizeText(escapeControls(entry, { keepLayout: false }))

const sameHost = (entry: string, host: string): boolean => {
  const said = entry.toLowerCase()
  return said === host || said.startsWith(`${host}:`)
}

export const requestReach = (snapshot: Facts, key: SessionKey, approval: Approval): RequestReach => {
  const ground = groundOf(snapshot, key)
  const found = approvalReach(approval, ground, itemOf(snapshot, key, approval))
  const sentPaths = approval.type === 'permission' ? approval.filesystem ?? [] : []
  const sentHosts = approval.type === 'permission' ? approval.network ?? [] : []
  const far = new Set(sentPaths.filter(path => outsideProject(path, ground)))
  const sent = new Set(sentPaths.map(path => path.replace(/[\\/]+$/, '')))
  return {
    filesystem: sentPaths.filter(path => !far.has(path)).map(clean),
    outside: [...new Set([...far, ...found.folders.filter(folder => !sent.has(folder))].map(folder => clean(shortPath(folder, ground.home ?? ''))))],
    network: [...sentHosts, ...found.hosts.filter(host => !sentHosts.some(entry => sameHost(entry, host)))].map(clean),
    runsOutside: found.runsOutside !== null,
  }
}
