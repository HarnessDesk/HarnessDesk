/**
 * The marks a request carries in the window: what it names outside the conversation's project and on the network,
 * laid beside what the agent sent so nothing is said twice. The reading itself is `approvalReach` in the protocol;
 * this says what the desk knows the project to be. Marks only: nothing here answers a request.
 */
import { approvalReach, hostOf, outsideProject, placeUseSaid, sessionKey, type AgentItem, type Approval, type FileChange, type ReachGround, type SessionKey } from '@harnessdesk/protocol'

import type { AppSnapshot } from '../state/snapshot'
import { escapeControls } from './escape-controls'
import { shortPath } from './paths'
import { sanitizeText } from './sanitize'

/** The one phrase for a path the project does not hold. */
export const OUTSIDE = 'Outside the project'
/** Over the folder a file change also opens, for the rest of the session. */
export const ALSO_WRITES = 'Write anywhere in, for this session'

export interface RequestReach {
  /** The agent's own filesystem entries, without the ones known to be outside. */
  readonly filesystem: readonly string[]
  /** Paths outside the project, ready to show. */
  readonly outside: readonly string[]
  /** The agent's own hosts, then the ones the request names besides. */
  readonly network: readonly string[]
  /** The command runs in a folder outside the project. */
  readonly runsOutside: boolean
}

type Facts = Pick<AppSnapshot, 'sessions' | 'history' | 'historyIdentity' | 'workspaces' | 'home'>

/** The conversation's own record: the open one, else its row in the desk's index. */
const conversationOf = (snapshot: Facts, key: SessionKey) => snapshot.sessions.get(key) ??
  [...snapshot.history, ...snapshot.historyIdentity].find(row => sessionKey(row.runtime, row.id) === key)

export const conversationFolder = (snapshot: Facts, key: SessionKey): string | null => conversationOf(snapshot, key)?.cwd ?? null

/** Whether the conversation's own record, open or in the index, names a branch, a worktree or a repository. */
const recordsGit = (snapshot: Facts, key: SessionKey): boolean =>
  !!snapshot.sessions.get(key)?.git?.branch ||
  [...snapshot.history, ...snapshot.historyIdentity].some(row => sessionKey(row.runtime, row.id) === key && !!(row.git?.branch || row.worktree || row.repo))

/**
 * What counts as the conversation's project: its own folder, what is linked into it, and `checkouts`, every checkout
 * of its repository as the host lists them for that folder. Never the sidebar's list or the project open in front,
 * which are about what the person is looking at. Null `checkouts` is a project the desk does not know for certain, and
 * so is an empty one for a conversation whose own record puts it in git: the host lists nothing also when git failed.
 */
const groundOf = (snapshot: Facts, key: SessionKey, checkouts: readonly string[] | null): ReachGround => {
  const own = conversationOf(snapshot, key)
  const home = snapshot.home || null
  if (!own?.cwd || checkouts === null || checkouts.length === 0 && recordsGit(snapshot, key)) return { cwd: own?.cwd ?? null, home, roots: [] }
  const roots = new Set([own.cwd, ...checkouts, ...snapshot.sessions.get(key)?.settings?.projectRoots ?? []])
  if (own.folderBinding?.path) roots.add(own.folderBinding.path)
  // The other spelling of a folder already counted, where the desk has seen it reached through a link.
  for (const one of snapshot.workspaces) {
    if (one.realPath && (roots.has(one.path) || roots.has(one.realPath))) roots.add(one.path).add(one.realPath)
  }
  return { cwd: own.cwd, home, roots: [...roots] }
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

/** A changed file by its name, and by its new one where it gets one. */
export const changedFileSaid = ({ path, kind }: FileChange): string =>
  kind.type === 'update' && kind.movePath ? `${path} → ${kind.movePath}` : path

/** Agent words on the card: invisible characters made visible, then the card's sanitizer. */
const clean = (entry: string): string => sanitizeText(escapeControls(entry, { keepLayout: false, spaces: true }))

/**
 * A network entry an agent sent. One that is an address, or may carry a user, is read as every other address is; where
 * that gives no host, an entry that may hold a password is not shown. Programs disagree about where an entry with a
 * backslash goes, and what stands before it may be a name and part of a password.
 */
const sentHost = (entry: string): string => {
  if (entry.includes('\\')) return 'address'
  if (!entry.includes('@') && !entry.includes('://')) return entry
  return hostOf(entry) ?? (entry.includes('@') ? 'address' : entry)
}

const sameHost = (entry: string, host: string): boolean => {
  const said = entry.toLowerCase()
  return said === host || said.startsWith(`${host}:`)
}

/** What each request was last read from, and what was read. */
const readings = new WeakMap<Approval, { readonly from: readonly unknown[]; readonly reach: RequestReach }>()

/**
 * The marks of one request. It is read once: again only when what it was read from changes, not with every update of
 * its conversation.
 */
export const requestReach = (snapshot: Facts, key: SessionKey, approval: Approval, checkouts: readonly string[] | null): RequestReach => {
  const item = itemOf(snapshot, key, approval)
  const ground = groundOf(snapshot, key, checkouts)
  const from = [
    ground.cwd, ground.home, ground.roots.join('\n'),
    item?.type === 'toolCall' ? item.args : item?.type === 'fileChange' ? item.changes : null,
    item?.type === 'toolCall' ? item.tool : null,
  ]
  const held = readings.get(approval)
  if (held && from.every((one, at) => one === held.from[at])) return held.reach
  const reach = read(approval, ground, item)
  readings.set(approval, { from, reach })
  return reach
}

const read = (approval: Approval, ground: ReachGround, item: AgentItem | null): RequestReach => {
  const found = approvalReach(approval, ground, item)
  const sentPaths = approval.type === 'permission' ? approval.filesystem ?? [] : []
  const sentHosts = (approval.type === 'permission' ? approval.network ?? [] : []).map(sentHost)
  const far = new Set(sentPaths.filter(path => outsideProject(path, ground)))
  const sent = new Set(sentPaths.map(path => path.replace(/[\\/]+$/, '')))
  // Read or write stands beside the place, in the words a phone's card has.
  const withUse = (path: string, shown: string): string => {
    const use = approval.type === 'permission' ? placeUseSaid(approval, path) : ''
    return clean(use ? `${shown} (${use})` : shown)
  }
  return {
    filesystem: sentPaths.filter(path => !far.has(path)).map(path => withUse(path, path)),
    outside: [...new Set([...far, ...found.paths.filter(path => !sent.has(path))].map(path => withUse(path, shortPath(path, ground.home ?? ''))))],
    network: [...sentHosts, ...found.hosts.filter(host => !sentHosts.some(entry => sameHost(entry, host)))].map(clean),
    runsOutside: found.runsOutside !== null,
  }
}
