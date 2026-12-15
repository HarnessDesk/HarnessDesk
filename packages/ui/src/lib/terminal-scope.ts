import { sessionKey, type Session } from '@harnessdesk/protocol'
import type { AppSnapshot } from '../state/store'
import { workspaceForActions } from './chats'
import { missingSessionFolder, sessionFolderRecord } from './session-folders'

export function conversationFolder(snapshot: Pick<AppSnapshot, 'history' | 'historyIdentity'>, session: Session) {
  const matches = (row: typeof snapshot.history[number]) => sessionKey(row.runtime, row.id) === sessionKey(session.runtime, session.id)
  return session.folderBinding ?? snapshot.history.find(matches)?.folderBinding ?? snapshot.historyIdentity.find(matches)?.folderBinding
}

type TerminalScope = Pick<AppSnapshot,
  'workbench' | 'activeSessionKey' | 'sessions' | 'workspace' | 'foldersGone' | 'boundFolderStates' | 'retainedFolderSessions'
  | 'history' | 'historyIdentity'>

/** Whether the work in front is a conversation whose folder is known to be gone. */
export const workFolderGone = (snapshot: TerminalScope): boolean => {
  if (snapshot.workbench.navigation.current.kind !== 'work') return false
  const session = snapshot.activeSessionKey ? snapshot.sessions.get(snapshot.activeSessionKey) : undefined
  return Boolean(session && missingSessionFolder(sessionFolderRecord(snapshot, session), snapshot))
}

/**
 * The folder a terminal may open in on the currently shown destination.
 *
 * None for a conversation whose folder is known to be gone — a removed
 * worktree. Its terminal was still offered, and opening it failed with a
 * general refusal that then followed the person into a healthy conversation
 * (blind test, 2026-12-15); the conversation already says where the folder
 * went, so the terminal is simply not one of its doors.
 */
export const terminalCwdForSnapshot = (snapshot: TerminalScope): string | null => {
  const destination = snapshot.workbench.navigation.current
  if (destination.kind === 'changes-review') return destination.root || null
  if (destination.kind === 'settings' && destination.route.kind === 'project') return destination.route.root
  if (destination.kind !== 'work') return workspaceForActions(snapshot)?.path || null
  if (workFolderGone(snapshot)) return null
  const session = snapshot.activeSessionKey ? snapshot.sessions.get(snapshot.activeSessionKey) : undefined
  return (session && (conversationFolder(snapshot, session)?.path ?? session.cwd)) || workspaceForActions(snapshot)?.path || null
}
