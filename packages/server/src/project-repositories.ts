import { lstat, readFile, readdir } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import type { FoundRepository, ProjectRepositories, ProjectRepository, WorkspaceFolderBinding } from '@harnessdesk/protocol'
import { pathWithin } from './path-identity.js'
import { within } from './seat-reads.js'
import { savedWorkspaceFolder, type StateStore, type WorkspaceRecord } from './state.js'
import { samePath } from './worktree.js'
import { CONFINE_DEADLINE_MS, directFolderPath, holdRoots, readWorkspaceFolder, rootHeld } from './workspace.js'

export const MAX_MEMBERS = 64
const KEY = 'projectRepositories'
const SKIP = new Set(['node_modules'])

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

/** A repository here is a folder with a `.git` directory; a `.git` file (a linked worktree or a submodule) is not one. */
const isRepository = async (path: string): Promise<boolean> => {
  try { return (await lstat(join(path, '.git'))).isDirectory() } catch { return false }
}

const branchOf = async (path: string): Promise<string | null> => {
  try {
    const head = (await readFile(join(path, '.git', 'HEAD'), 'utf8')).trim()
    return head.startsWith('ref: refs/heads/') ? head.slice('ref: refs/heads/'.length) : null
  } catch { return null }
}

const folderName = (anchor: string, path: string): string => {
  const inside = relative(anchor, path)
  return inside && !inside.startsWith('..') && !isAbsolute(inside) ? inside.split(sep).join('/') : basename(path)
}

const children = async (path: string): Promise<string[]> => {
  try {
    return (await readdir(path, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && !SKIP.has(entry.name))
      .map(entry => join(path, entry.name))
  } catch { return [] }
}

/** Direct children that are repositories, and one level further inside children that are not. Filesystem only; never runs git. */
export const discoverRepositories = async (anchor: string): Promise<FoundRepository[]> => {
  const found: FoundRepository[] = []
  for (const child of await children(anchor)) {
    if (found.length >= MAX_MEMBERS) break
    const candidates = await isRepository(child) ? [child] : await children(child)
    for (const path of candidates) {
      if (found.length >= MAX_MEMBERS) break
      if (path !== child && !await isRepository(path)) continue
      found.push({ path, folder: folderName(anchor, path), branch: await branchOf(path) })
    }
  }
  return found.sort((a, b) => a.folder.localeCompare(b.folder))
}

const savedMembers = (state: StateStore, anchor: string): { decided: boolean; members: ProjectRepository[] } => {
  const saved = record(record(state.state.preferences[KEY])[anchor])
  if (!Array.isArray(saved['members'])) return { decided: false, members: [] }
  const members = saved['members'].flatMap(entry => {
    const item = record(entry)
    // Stored links can arrive from a backup: only an absolute path is ever read back, as at save.
    return typeof item['path'] === 'string' && isAbsolute(item['path']) && typeof item['folder'] === 'string' ? [{ path: item['path'], folder: item['folder'] }] : []
  })
  return { decided: true, members: members.slice(0, MAX_MEMBERS) }
}

export const readProjectRepositories = async (state: StateStore, anchor: string): Promise<ProjectRepositories> => {
  if (await isRepository(anchor)) return { anchor, kind: 'repository', members: [], found: [], decided: true }
  const { decided, members } = savedMembers(state, anchor)
  return { anchor, kind: 'folder', members, found: await discoverRepositories(anchor), decided }
}

export const saveProjectRepositories = async (state: StateStore, anchor: string, paths: readonly string[]): Promise<ProjectRepositories> => {
  if (paths.length > MAX_MEMBERS) throw new Error(`A project links at most ${MAX_MEMBERS} repositories.`)
  const members: ProjectRepository[] = []
  for (const path of paths) {
    if (!isAbsolute(path)) throw new Error(`The repository path must be absolute: ${path}`)
    if (!await isRepository(path)) throw new Error(`This folder is not a git repository: ${path}`)
    const folder = folderName(anchor, path)
    if (members.some(member => member.folder === folder)) throw new Error(`Two repositories have the same name: ${folder}`)
    members.push({ path, folder })
  }
  await state.setPreferences({ [KEY]: { ...record(state.state.preferences[KEY]), [anchor]: { members } } })
  return readProjectRepositories(state, anchor)
}

/** Every linked member of every remembered anchor; the host admits these as open roots. */
export const linkedMembers = (state: StateStore): { anchor: string; path: string }[] =>
  Object.keys(record(state.state.preferences[KEY])).flatMap(anchor => savedMembers(state, anchor).members.map(member => ({ anchor, path: member.path })))

/**
 * The spellings a remembered workspace is known by: the physical folder the host noted when it was opened, and the
 * path as it was opened when that is absolute. A record from before the host noted the folder has its path and nothing
 * else, and is as much a project as any other.
 */
export const rememberedSpellings = (entry: WorkspaceRecord | undefined): string[] => {
  if (typeof entry?.path !== 'string') return []
  const folder = savedWorkspaceFolder(entry)
  return [...(folder ? [folder] : []), ...(isAbsolute(entry.path) ? [entry.path] : [])]
}

/**
 * The linked repositories of the projects the person has open: a link counts only under a folder that is remembered
 * (`remembered`, as `rememberedSpellings` gives them). A project forgotten since, or a linked repository that has links
 * recorded under its own path, is not one. This is the one rule for which links count: the host admits them as open
 * folders by it (`Host#folderRoots`), and an agent is handed them as its own by it (`projectRootsFor`).
 */
export const openProjectLinks = (state: StateStore, remembered: readonly string[]): { anchor: string; path: string }[] =>
  linkedMembers(state).filter(({ anchor }) => remembered.some(root => samePath(root, anchor)))

/** A repository linked into a project, as it was linked (the spelling an agent is told) and where that leads now. */
export interface ProjectRoot {
  readonly path: string
  readonly real: string
}

/**
 * Whether a linked repository is still the folder that was linked, given where its spelling leads now (`real`): the
 * folder it names itself, not another one the spelling now leads to, and still a repository, as a link must be when it
 * is saved. Anything else is left out of what the host gives an agent and admits as an open folder.
 *
 * A link is kept under the spelling it was saved with, which save does not resolve, so a spelling that now leads
 * somewhere else no longer names the folder that was linked. macOS's system folders (`/var`, `/tmp`, `/etc`) are
 * reached under two names that are one place, and count as one here, as they do wherever the host compares folders.
 */
const stillLinked = async (path: string, real: string): Promise<boolean> =>
  samePath(directFolderPath(path), directFolderPath(real)) && await isRepository(real)

/**
 * Reads a linked repository's folder as any open folder is read, and refuses it where it is no longer a repository,
 * so that a link is admitted as an open folder only while it leads to what was linked. The spelling is held to the
 * physical folder by the comparison the caller makes of what this answers.
 */
export const readLinkedRepository = async (path: string): Promise<WorkspaceFolderBinding> => {
  const folder = await readWorkspaceFolder(path)
  if (!await isRepository(folder.path)) throw new Error(`${folder.path} is no longer a git repository.`)
  return folder
}

/**
 * Where `path` leads, as `lead` answers, within `deadlineMs`; `undefined` when it does not answer in time, or fails.
 *
 * A volume that has stopped answering never says, and the call cannot be taken back: it keeps a thread of the pool until
 * the volume does. The path is held (`holdRoots`) until that call has come back, and is not asked about again meanwhile,
 * as confinement does for a root of its own (`workspace.ts`).
 */
const leads = async (path: string, lead: () => Promise<string | undefined>, deadlineMs: number): Promise<string | undefined> => {
  if (rootHeld(path)) return undefined
  let call: Promise<string | undefined> | undefined
  const answered = await within(() => (call = lead()), deadlineMs)
  if (answered.settled === 'late') holdRoots([path], [call!])
  return answered.settled === 'value' ? answered.value : undefined
}

/**
 * The repositories linked into the project that `cwd` is, or is inside, which lie outside `cwd`: the folders the host
 * gives an agent working there as its own, after its working folder. A folder that merely holds the project is not the
 * project, and does not carry its links; a repository already inside `cwd` is reachable from it and is not repeated.
 *
 * The anchors are recorded as the host resolved them (`realPath`), so the folder and each repository are resolved the
 * same way before they are compared; a repository is answered under the spelling it was linked with. One that is not
 * still the repository that was linked (`stillLinked`), or that the disk does not answer for within `deadlineMs`, is
 * left out: nothing here waits for a volume that has stopped answering, and nothing here is refused for one. Disk is
 * not asked at all while no project has links.
 */
export const projectRootsFor = async (
  state: StateStore,
  realPath: (path: string) => Promise<string>,
  cwd: string,
  deadlineMs: number = CONFINE_DEADLINE_MS,
): Promise<ProjectRoot[]> => {
  // A relative spelling is read against wherever the app was started, which is no folder anybody opened.
  if (!isAbsolute(cwd)) return []
  const links = openProjectLinks(state, state.state.workspaces.flatMap(rememberedSpellings))
  if (!links.length) return []
  const here = await leads(cwd, () => realPath(cwd), deadlineMs)
  if (here === undefined) return []
  const members = links.filter(({ anchor }) => pathWithin(anchor, here))
  const found = await Promise.all(members.map(async ({ path }) => ({
    path,
    real: await leads(path, async () => {
      const real = await realPath(path)
      return await stillLinked(path, real) ? real : undefined
    }, deadlineMs),
  })))
  return found.flatMap(({ path, real }) => real !== undefined && !pathWithin(here, real) ? [{ path, real }] : [])
}

/** The folders in `roots` other than the working folder itself. */
export const extraRoots = (roots: readonly string[] | undefined, cwd: string): string[] =>
  (roots ?? []).filter(root => !samePath(directFolderPath(root), directFolderPath(cwd)))

/**
 * The folders in `roots`, beyond the working folder, that the host did not give from the project's links (`derived`):
 * the ones a caller asked for. Only what is the same folder as a derived repository, under the spelling it was linked
 * with or where it leads, is the project's; a folder inside one, or one that holds it, is not. With nothing derived
 * every folder beyond the working one is the caller's, so a repository that is no longer linked is no longer the project's.
 */
export const requestedRoots = (roots: readonly string[] | undefined, cwd: string, derived: readonly ProjectRoot[]): string[] =>
  extraRoots(roots, cwd).filter(root => !derived.some(member =>
    samePath(directFolderPath(root), directFolderPath(member.path)) || samePath(directFolderPath(root), directFolderPath(member.real))))
