import { isPathInside } from './paths'
import { sameWorkspaceFolderIdentity, type WorkspaceEntry, type WorkspaceFolderBinding } from '@harnessdesk/protocol'
import type { AppSnapshot } from '../state/snapshot'

/** Roots are individual host-created chat folders, never the configured parent. */
export const isChatFolder = (cwd: string, roots: readonly string[]): boolean =>
  cwd === '' || roots.some(root => isPathInside(cwd, root))

/** The saved folders that are projects to list: not a chat's own folder, and not a worktree this desk made. */
export const projectWorkspaces = (workspaces: readonly WorkspaceEntry[], roots: readonly string[]): WorkspaceEntry[] =>
  workspaces.filter(workspace => !workspace.deskWorktree && !isChatFolder(workspace.path, roots))

/**
 * The saved folders that can name a project's root: every project, and a worktree of this desk's only where it
 * says which checkout it was cut from, so that it stands for that project and never for itself.
 */
export const projectRootSources = (workspaces: readonly WorkspaceEntry[], roots: readonly string[]): WorkspaceEntry[] =>
  workspaces.filter(workspace => (!workspace.deskWorktree || workspace.repo?.worktree === true) && !isChatFolder(workspace.path, roots))

const sameFolder = (a: string, b: string): boolean => isPathInside(a, b) && isPathInside(b, a)

/** A pathname-only recent can be reopened, but it does not identify a folder for an implicit action. */
export const requiresWorkspaceOpen = (snapshot: Pick<AppSnapshot, 'workspaces' | 'workspace' | 'sessions'>, path: string): boolean => {
  if (!snapshot.workspaces.some(entry => entry.requiresOpen && isPathInside(path, entry.path))) return false
  return !(snapshot.workspace?.realPath && sameFolder(path, snapshot.workspace.realPath)) &&
    !snapshot.workspaces.some(entry => entry.folderIdentity && workspaceFolderAt(entry, path)) &&
    ![...snapshot.sessions.values()].some(session => session.folderBinding && sameFolder(path, session.folderBinding.path))
}

/** The displayed spelling can move. Actions belong to the exact directory captured at open. */
export const workspaceForActions = (snapshot: Pick<AppSnapshot, 'workspace'>): WorkspaceEntry | null => {
  const opened = snapshot.workspace
  if (opened?.requiresOpen) return null
  return opened?.realPath && opened.path !== opened.realPath ? { ...opened, path: opened.realPath } : opened
}

export const workspaceFolderAt = (opened: WorkspaceEntry | null, target?: string | null): WorkspaceFolderBinding | undefined => {
  if (opened?.requiresOpen || !opened?.realPath || target === null ||
    (target !== undefined && !sameFolder(target, opened.path) && !sameFolder(target, opened.realPath))) return undefined
  return { path: opened.realPath, ...(opened.folderIdentity ? { identity: opened.folderIdentity } : {}) }
}

/** Current, remembered and conversation-owned physical folders can all support a project-row action. */
export const projectActionFolder = (snapshot: Pick<AppSnapshot, 'workspace' | 'workspaces' | 'sessions'>, path: string): WorkspaceFolderBinding | undefined => {
  const current = workspaceFolderAt(snapshot.workspace, path)
  if (current) return current
  for (const recent of snapshot.workspaces) {
    const found = workspaceFolderAt(recent, path)
    if (found) return found
  }
  for (const session of snapshot.sessions.values()) {
    if (session.folderBinding && sameFolder(session.folderBinding.path, path)) return session.folderBinding
  }
  return undefined
}

/** Only the first recent entry has fresh Git facts; null elsewhere means unread. */
export const recentWorkspace = (current: WorkspaceEntry | null, workspaces: readonly WorkspaceEntry[]): WorkspaceEntry | null => {
  if (!current || current.requiresOpen) return null
  const entry = workspaces.find(one => one.path === current.path)
  if (!entry || entry.requiresOpen) return current
  if (current.realPath && entry.realPath) {
    // Another window explicitly reopened this spelling at a different folder. Actions in this
    // window still belong to the physical folder it opened, including a package inside a checkout.
    // The same recorded open is the same folder: the host saves its birth again where an unpacked archive moved it.
    const replaced = entry.lastOpenedAt !== current.lastOpenedAt && current.folderIdentity && entry.folderIdentity && !sameWorkspaceFolderIdentity(current.folderIdentity, entry.folderIdentity)
    if (!sameFolder(entry.realPath, current.realPath) || replaced) {
      const saved = workspaces.find(one => one.path === current.realPath)
      return { ...current, path: current.realPath, name: saved?.name ?? current.name }
    }
    if (current.folderIdentity && !entry.folderIdentity) return current
  } else if (current.realPath || (entry.realPath && entry.lastOpenedAt !== current.lastOpenedAt)) {
    // A legacy selection can learn its physical path only from the same recorded open.
    return current
  }
  return entry === workspaces[0] ? entry : { ...current, ...entry, git: current.git }
}

export const readChatsPreferences = (preferences: Readonly<Record<string, unknown>>) => ({
  chatsFolder: typeof preferences['chatsFolder'] === 'string' ? preferences['chatsFolder'] : '',
  chatsFolderRoots: Array.isArray(preferences['chatsFolderRoots'])
    ? preferences['chatsFolderRoots'].filter((root): root is string => typeof root === 'string') : [],
})
