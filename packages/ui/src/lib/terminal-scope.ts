import { sessionKey, type Session } from '@harnessdesk/protocol'
import type { AppSnapshot } from '../state/store'
import { workspaceForActions } from './chats'

export function conversationFolder(snapshot: Pick<AppSnapshot, 'history' | 'historyIdentity'>, session: Session) {
  const matches = (row: typeof snapshot.history[number]) => sessionKey(row.runtime, row.id) === sessionKey(session.runtime, session.id)
  return session.folderBinding ?? snapshot.history.find(matches)?.folderBinding ?? snapshot.historyIdentity.find(matches)?.folderBinding
}

/** The folder a terminal may open in on the currently shown destination. */
export const terminalCwdForSnapshot = (snapshot: Pick<AppSnapshot,
  'workbench' | 'activeSessionKey' | 'sessions' | 'workspace' | 'foldersGone' | 'history' | 'historyIdentity'>): string | null => {
  const destination = snapshot.workbench.navigation.current
  if (destination.kind === 'changes-review') return destination.root || null
  if (destination.kind === 'settings' && destination.route.kind === 'project') return destination.route.root
  if (destination.kind !== 'work') return workspaceForActions(snapshot)?.path || null
  const session = snapshot.activeSessionKey ? snapshot.sessions.get(snapshot.activeSessionKey) : undefined
  return (session && (conversationFolder(snapshot, session)?.path ?? session.cwd)) || workspaceForActions(snapshot)?.path || null
}
