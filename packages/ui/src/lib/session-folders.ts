import { currentTurn, fromEarlierFolder, sessionKey, sameWorkspaceFolderIdentity, workspaceFolderIdentityKey, type Session, type SessionKey, type SessionSummary, type Turn, type WorkspaceEntry } from '@harnessdesk/protocol'

import type { AppSnapshot } from '../state/snapshot'
import { isPathInside } from './paths'

type Folder = Pick<SessionSummary, 'cwd' | 'folderBinding' | 'folderGone' | 'folderReplaced'>
type History = Pick<AppSnapshot, 'history' | 'historyIdentity'>
type Availability = Pick<AppSnapshot, 'foldersGone' | 'boundFolderStates'>

export const measuredSessionFolder = (row: Folder): string => row.folderBinding?.path ?? row.cwd

/**
 * What *Open again* opens for a conversation whose folder is another one now: the nearest saved project at or above it,
 * else the folder itself. A project in another checkout than the folder's would not bring the conversation along.
 */
export function folderToOpenAgain(row: Pick<SessionSummary, 'cwd' | 'folderBinding' | 'repo'>, workspaces: readonly WorkspaceEntry[]): string {
  const folder = measuredSessionFolder(row), root = row.repo?.root
  const at = (entry: WorkspaceEntry): string => entry.realPath ?? entry.path
  const holds = (entry: WorkspaceEntry): boolean => isPathInside(folder, at(entry)) &&
    (isPathInside(at(entry), folder) || !root || (row.repo?.worktree ? !isPathInside(root, at(entry)) : isPathInside(at(entry), root)))
  const nearest = workspaces.filter(holds).sort((a, b) => at(b).length - at(a).length)[0]
  return nearest?.path ?? folder
}

/** Whether a turn's changes were made in another folder than the one now at its conversation's path. */
export function fromAnotherFolder(snapshot: Pick<AppSnapshot, 'sessions' | 'history'>, key: SessionKey, turn: Turn): boolean {
  return turnsFromAnotherFolder(snapshot, key)(turn)
}

/** The same for many turns of one conversation, whose row in the history is looked up once. */
export function turnsFromAnotherFolder(snapshot: Pick<AppSnapshot, 'sessions' | 'history'>, key: SessionKey): (turn: Turn) => boolean {
  const row = snapshot.history.find(one => sessionKey(one.runtime, one.id) === key)
  const since = row?.folderSince ?? snapshot.sessions.get(key)?.folderSince
  return turn => row?.folderReplaced !== undefined || fromEarlierFolder(since, turn)
}

/** The latest turn, unless it ran in another folder than the one there now: its changes are not this tree's. */
export function latestTurnHere(snapshot: Pick<AppSnapshot, 'sessions' | 'history'>, session: Session | null | undefined): Turn | undefined {
  const turn = session ? currentTurn(session) : undefined
  return session && turn && !fromAnotherFolder(snapshot, sessionKey(session.runtime, session.id), turn) ? turn : undefined
}

/** Two different directories can occupy the same pathname over a conversation's lifetime. */
export const sameSessionFolder = (a: Folder, b: Folder): boolean =>
  measuredSessionFolder(a) === measuredSessionFolder(b) && sameWorkspaceFolderIdentity(a.folderBinding?.identity, b.folderBinding?.identity)

/** A runtime's live body can omit the folder retained in its own indexed row. */
export function sessionFolderRecord(snapshot: History, row: SessionSummary): SessionSummary {
  if (row.folderGone !== undefined) return row
  const matches = (entry: SessionSummary) => entry.runtime === row.runtime && entry.id === row.id
  const saved = snapshot.history.find(matches) ?? snapshot.historyIdentity.find(matches)
  if (!saved) return row
  if (row.folderBinding !== undefined) {
    return Boolean(row.folderBinding) === Boolean(saved.folderBinding) && sameSessionFolder(row, saved) ? saved : row
  }
  return saved.cwd === row.cwd || saved.folderBinding?.path === row.cwd ? saved : row
}

const unavailable = (path: string): string => `This conversation's original folder is unavailable (${path}).`

export function missingSessionFolder(row: Folder & Pick<SessionSummary, 'runtime' | 'id'>, snapshot: Availability & Pick<AppSnapshot, 'retainedFolderSessions'>): string | null {
  // There, and another folder: said as that, never as gone. Its replies are refused, also where its agent still has it open.
  if (row.folderGone && row.folderReplaced) return 'Folder changed'
  if (snapshot.retainedFolderSessions.has(sessionKey(row.runtime, row.id))) return null
  if (row.folderGone && row.folderReplaced === false) return 'Folder changed'
  const path = measuredSessionFolder(row), identity = workspaceFolderIdentityKey(row.folderBinding?.identity)
  if (identity) {
    const observed = snapshot.boundFolderStates.get(path)?.get(identity)
    if (observed !== undefined) return observed
    return row.folderGone ? unavailable(path) : null
  }
  if (row.folderBinding && row.folderGone !== undefined) return row.folderGone ? snapshot.foldersGone.get(path) ?? unavailable(path) : null
  return snapshot.foldersGone.get(path) ?? null
}

/** Why nothing can be done with a conversation's files, in a line, or null while its folder is there. */
export function folderRefusal(snapshot: History & Availability, session: SessionSummary | null | undefined): string | null {
  // An agent that still has the chat open keeps its message box (`retainedFolderSessions`); the files are gone all the same.
  const missing = session ? missingSessionFolder(sessionFolderRecord(snapshot, session), { ...snapshot, retainedFolderSessions: new Set() }) : null
  if (missing === null) return null
  return missing === 'Folder changed' ? 'This chat’s folder has changed' : 'This chat’s folder is gone'
}

/** Keep reports for the captured directory distinct from general project availability at its pathname. */
export function measureSessionFolders(snapshot: Availability, rows: readonly Folder[], options: { readonly verified?: boolean; readonly refusal?: string } = {}): Partial<Availability> {
  const changed = new Map<string, Map<string, string | null>>()
  const goneByPath = new Map<string, boolean>()
  for (const row of rows) {
    const path = measuredSessionFolder(row)
    if (!path || (row.folderBinding && row.folderGone === undefined)) continue
    const gone = row.folderGone === true, identity = workspaceFolderIdentityKey(row.folderBinding?.identity)
    if (identity) {
      const states = changed.get(path) ?? snapshot.boundFolderStates.get(path)
      const before = states?.get(identity)
      const after = gone ? options.refusal ?? before ?? unavailable(path) : null
      // History pages can have been measured before a newer workspace open.
      // Only a direct filesystem observation can displace another identity.
      const supersedes = !gone && options.verified && states && [...states].some(([other, value]) => other !== identity && value === null)
      if (after !== before || supersedes) {
        const updated = changed.get(path) ?? new Map(states)
        if (supersedes) {
          for (const [other, previous] of updated) {
            if (other !== identity && previous === null) updated.set(other, unavailable(path))
          }
        }
        updated.set(identity, after)
        changed.set(path, updated)
      }
    }
    // A folder that is there, though it is another one, leaves its path in use.
    goneByPath.set(path, (gone && row.folderReplaced === undefined) || goneByPath.get(path) === true)
  }

  let foldersGone: Map<string, string> | undefined
  for (const [path, gone] of goneByPath) {
    const states = changed.get(path) ?? snapshot.boundFolderStates.get(path)
    // A newer directory positively observed here keeps this spelling available to project actions.
    const present = states && [...states.values()].includes(null)
    const before = snapshot.foldersGone.get(path)
    const after = gone && !present ? options.refusal ?? before ?? `This conversation's folder no longer exists (${path}).` : undefined
    if (before === after) continue
    foldersGone ??= new Map(snapshot.foldersGone)
    if (after === undefined) foldersGone.delete(path)
    else foldersGone.set(path, after)
  }
  return {
    ...(foldersGone ? { foldersGone } : {}),
    ...(changed.size ? { boundFolderStates: new Map([...snapshot.boundFolderStates, ...changed]) } : {}),
  }
}
