import { mkdir, mkdtemp, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { HOST_APPROVALS_FOLDERS_SNAPSHOT_PREFERENCE } from '@harnessdesk/protocol'
import type { StateStore } from './state.js'
import { assertAbsolute } from './workspace.js'

/** The host resolves the default; windows never construct a managed path. */
export const chatsFolderOf = (state: StateStore): string => {
  const saved = state.state.preferences['chatsFolder']
  const folder = typeof saved === 'string' ? saved : join(state.directory, 'chats')
  assertAbsolute(folder)
  return resolve(folder)
}

export const chatsPreferences = (state: StateStore): Readonly<Record<string, unknown>> => ({
  ...state.state.preferences,
  chatsFolder: chatsFolderOf(state),
  chatsFolderRoots: managedChatFolders(state),
  chatsFolderRootsSnapshot: state.chatRootsSnapshot(),
  [HOST_APPROVALS_FOLDERS_SNAPSHOT_PREFERENCE]: state.approvalsSnapshot(),
})

/** Only successful host allocations confer chat identity, never a chosen parent. */
export const managedChatFolders = (state: StateStore): string[] => {
  const roots = state.state.preferences['managedChatFolders']
  return Array.isArray(roots) ? roots.filter((root): root is string => typeof root === 'string') : []
}

const inside = (child: string, parent: string): boolean => {
  const part = relative(parent, child)
  return part !== '..' && !part.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(part)
}

export const isManagedChatFolder = (state: StateStore, cwd: string): boolean =>
  managedChatFolders(state).some(folder => inside(cwd, folder))

/** Whether a path is gone from disk while the folder that held it is still there. */
const gone = async (path: string): Promise<boolean> => {
  try { await stat(path); return false }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
    // A whole volume or chats folder that is missing may come back (an unmounted disk); only a folder removed from a parent that is still there counts.
    return stat(dirname(path)).then(() => true, () => false)
  }
}

/**
 * The recorded chat folders that are gone from disk. A folder still on disk
 * keeps its record whether or not a conversation still uses it, so every
 * conversation that can restore keeps its chat identity; nothing on disk is
 * touched (#1752).
 */
const goneChatFolders = async (state: StateStore): Promise<Set<string>> => {
  const roots = managedChatFolders(state)
  const removed = await Promise.all(roots.map(gone))
  return new Set(roots.filter((_, index) => removed[index]))
}

/**
 * Applies a change against the roots as they stand at the moment of the
 * write, never a snapshot taken before the disk checks: two chats started
 * together must not drop each other's root. `setPreferences` updates the
 * record synchronously before it persists.
 */
const writeChatFolders = (state: StateStore, removed: ReadonlySet<string>, added: readonly string[] = []): Promise<void> | null => {
  const current = managedChatFolders(state)
  const next = [...new Set([...current.filter(root => !removed.has(root)), ...added])]
  if (next.length === current.length && next.every((root, index) => root === current[index])) return null
  return state.setPreferences({ managedChatFolders: next })
}

/** Drops the records of chat folders removed from disk; run once at start. Returns how many went. */
export const pruneChatFolders = async (state: StateStore): Promise<number> => {
  const removed = await goneChatFolders(state)
  const before = managedChatFolders(state).length
  await writeChatFolders(state, removed)
  return before - managedChatFolders(state).length
}

export const rememberChatFolder = async (state: StateStore, cwd: string): Promise<void> => {
  const canonical = await realpath(cwd)
  const removed = await goneChatFolders(state)
  removed.delete(cwd); removed.delete(canonical)
  await writeChatFolders(state, removed, [cwd, canonical])
}

export const chatsPreferencePatch = async (state: StateStore, patch: Record<string, unknown>): Promise<Record<string, unknown>> => {
  if (Object.hasOwn(patch, 'chatsFolderRoots') || Object.hasOwn(patch, 'chatsFolderRootsSnapshot') || Object.hasOwn(patch, 'managedChatFolders')) throw new Error('Chats folder roots are maintained by the host.')
  if (Object.hasOwn(patch, HOST_APPROVALS_FOLDERS_SNAPSHOT_PREFERENCE)) throw new Error('The Approvals list’s version is maintained by the host.')
  if (!Object.hasOwn(patch, 'chatsFolder')) return patch
  const folder = patch['chatsFolder']
  if (folder !== null && typeof folder !== 'string') throw new Error('Chats folder must be an absolute path or null.')
  if (typeof folder === 'string') assertAbsolute(folder)
  const chosen = resolve(typeof folder === 'string' ? folder : join(state.directory, 'chats'))
  const canonical = await realpath(chosen).catch(() => chosen)
  const projects = state.state.workspaces.filter(project => !isManagedChatFolder(state, project.path))
  const canonicalProjects = await Promise.all(projects.map(project => realpath(project.path).catch(() => project.realPath ?? project.path)))
  if (projects.some((project, index) => inside(project.path, chosen) || inside(canonicalProjects[index]!, canonical))) {
    throw new Error('Chats folder contains an opened project.')
  }
  return patch
}

/** The folder new chats are made in, made when it is not there yet: what an agent says in it is what it says in them. */
export const openChatsFolder = async (state: StateStore): Promise<string> => {
  const root = chatsFolderOf(state)
  await mkdir(root, { recursive: true })
  return root
}

/** mkdtemp creates a new direct child atomically and never reuses a folder. */
export const createChatFolder = async (state: StateStore): Promise<string> => {
  const root = await openChatsFolder(state)
  const canonical = await realpath(root)
  const cwd = await mkdtemp(join(canonical, `${new Date().toISOString().slice(0, 10)}-`))
  if (dirname(cwd) !== canonical) throw new Error('Conversation folder must stay inside the chats folder.')
  return join(root, basename(cwd))
}
