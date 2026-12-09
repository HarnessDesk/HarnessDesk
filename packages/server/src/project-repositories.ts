import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import type { FoundRepository, ProjectRepositories, ProjectRepository, WorkspaceFolderBinding } from '@harnessdesk/protocol'
import { NOTHING_HERE, errnoOf } from './errno.js'
import { pathWithin } from './path-identity.js'
import { within, type Within } from './seat-reads.js'
import { savedWorkspaceFolder, type StateStore, type WorkspaceRecord } from './state.js'
import { samePath } from './worktree.js'
import { CONFINE_DEADLINE_MS, directFolderPath, holdRoots, readWorkspaceFolder, rootHeld } from './workspace.js'

export const MAX_MEMBERS = 64
const KEY = 'projectRepositories'
const SKIP = new Set(['node_modules'])

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

/**
 * Whether `path` is a repository, which is a folder with a `.git` directory; a `.git` file (a linked worktree or a
 * submodule) is not one. A `.git` that is not there, or whose parent is not a folder, answers no. A disk that fails to
 * say (a mode, a mount, an input error) is no answer, and throws, so that it is not taken for no.
 */
const repositoryAt = async (path: string): Promise<boolean> => {
  try { return (await lstat(join(path, '.git'))).isDirectory() } catch (error) {
    if (NOTHING_HERE.has(errnoOf(error))) return false
    throw error
  }
}

/** Whether `path` is a repository, where a disk that fails to say is taken for no: a link is refused or left out then. */
const isRepository = (path: string): Promise<boolean> => repositoryAt(path).catch(() => false)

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

/**
 * The repositories of the project at `anchor`, the folder as the host resolved it: those linked, which are kept where
 * they really are, and those found inside it, which are under the anchor's own spelling and so are the same folders.
 * A reader that only counts the linked ones asks not to discover, and is answered from what is saved, with no folder
 * listed: `found` is then empty because it was not looked for, which is not the same as nothing being there.
 */
export const readProjectRepositories = async (state: StateStore, anchor: string, discover = true): Promise<ProjectRepositories> => {
  if (await isRepository(anchor)) return { anchor, kind: 'repository', members: [], found: [], decided: true }
  const { decided, members } = savedMembers(state, anchor)
  return { anchor, kind: 'folder', members, found: discover ? await discoverRepositories(anchor) : [], decided }
}

/**
 * Replaces the repositories linked into the project at `anchor`, which is the folder as the host resolved it, with
 * `paths`.
 *
 * Each is kept where it really is (`realPath`), however it was spelled. A link is read back only while its spelling is
 * the folder it leads to (`stillLinked`), so one kept as the person spelled it would be accepted here, shown as linked,
 * and then never handed to an agent nor admitted as an open folder: a repository reached through a link to its parent
 * folder, or by a link to itself. Two spellings of one repository are one member, under the first that was given. A
 * folder that is not a repository where it leads, or whose volume does not answer within `deadlineMs`, is refused, and
 * nothing is saved; one that does not answer is held, and not asked about again until its call has come back (`bounded`).
 * So is a repository that holds the project's own folder, where it really is: a home folder of dotfiles, or a monorepo
 * the project is one folder of, lies outside the project, and an agent would be handed all of it as a folder of its own.
 * A name is given by where the repository is in the project as it really is.
 */
export const saveProjectRepositories = async (
  state: StateStore,
  anchor: string,
  paths: readonly string[],
  realPath: (path: string) => Promise<string> = path => realpath(path),
  deadlineMs: number = CONFINE_DEADLINE_MS,
): Promise<ProjectRepositories> => {
  if (paths.length > MAX_MEMBERS) throw new Error(`A project links at most ${MAX_MEMBERS} repositories.`)
  for (const path of paths) if (!isAbsolute(path)) throw new Error(`The repository path must be absolute: ${path}`)
  // Names come from where the project really is; as it was given when the disk will not say.
  const home = await leads(anchor, () => realPath(anchor), deadlineMs) ?? anchor
  // Asked together, so that a save waits for one deadline, not for one volume after another.
  const answers = await Promise.all(paths.map(path => bounded(path, async () => {
    const real = await realPath(path)
    return { real, repository: await isRepository(real) }
  }, deadlineMs)))
  const members: ProjectRepository[] = []
  for (const [index, path] of paths.entries()) {
    const answer = answers[index]!
    if (answer.settled === 'late') throw new Error(`This folder did not answer in time, so it was not linked: ${path}`)
    if (answer.settled === 'error' || !answer.value.repository) throw new Error(`This folder is not a git repository: ${path}`)
    const { real } = answer.value
    // The project's folder lies in this repository, or is it: the repository is around the project, not beside it, and is no link.
    if (pathWithin(directFolderPath(real), directFolderPath(home))) throw new Error(`This repository holds the project's folder, so it was not linked: ${path}`)
    if (members.some(member => samePath(directFolderPath(member.path), directFolderPath(real)))) continue
    const folder = folderName(home, real)
    if (members.some(member => member.folder === folder)) throw new Error(`Two repositories have the same name: ${folder}`)
    members.push({ path: real, folder })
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

/** Every project whose links were ever decided, with none left or some, open or closed: where the host may have given a repository. */
const decidedAnchors = (state: StateStore): string[] =>
  Object.keys(record(state.state.preferences[KEY])).filter(anchor => savedMembers(state, anchor).decided)

/**
 * The projects the person has open (`remembered`, as `rememberedSpellings` gives them) whose links were ever decided,
 * with none left or some. A project nobody decided anything for, or one that is closed, is not among them, and while no
 * project is, a folder is not read at all (`readProjectRoots`).
 */
const openProjectAnchors = (state: StateStore, remembered: readonly string[]): string[] =>
  decidedAnchors(state).filter(anchor => remembered.some(root => samePath(root, anchor)))

/** A repository linked into a project, as it was linked (the spelling an agent is told) and where that leads now. */
export interface ProjectRoot {
  readonly path: string
  readonly real: string
}

/**
 * Where a linked repository leads now, when it is still the folder that was linked, and `undefined` when it plainly is
 * not: the folder it names itself, not another one the spelling now leads to, and still a repository, as a link must be
 * when it is saved. Anything else is left out of what the host gives an agent and admits as an open folder.
 *
 * A link is kept where the repository really was when it was saved (`saveProjectRepositories`), so a spelling that now
 * leads somewhere else no longer names the folder that was linked; nor does one that was never resolved, as a backup
 * or an earlier version can hold. macOS's system folders (`/var`, `/tmp`, `/etc`) are reached under two names that are
 * one place, and count as one here, as they do wherever the host compares folders.
 *
 * Only a folder that is not there is an answer. The disk failing to say where a spelling leads, or whether it is a
 * repository, throws, and is for the caller to take as no answer: a repository that could not be read is not one that
 * is known to be gone.
 */
const stillLinked = async (path: string, realPath: (path: string) => Promise<string>): Promise<string | undefined> => {
  let real: string
  try { real = await realPath(path) } catch (error) {
    if (NOTHING_HERE.has(errnoOf(error))) return undefined
    throw error
  }
  return samePath(directFolderPath(path), directFolderPath(real)) && await repositoryAt(real) ? real : undefined
}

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
 * What `read` answers about `path` within `deadlineMs`: its value, its failure, or `late` when the disk has not answered
 * by then, and also for a path that is held, which is not asked at all.
 *
 * A volume that has stopped answering never says, and the call cannot be taken back: it keeps a thread of the pool until
 * the volume does. The path is held (`holdRoots`) until that call has come back, and is not asked about again meanwhile,
 * as confinement does for a root of its own (`workspace.ts`).
 */
const bounded = async <T>(path: string, read: () => Promise<T>, deadlineMs: number): Promise<Within<T>> => {
  if (rootHeld(path)) return { settled: 'late' }
  let call: Promise<T> | undefined
  const answered = await within(() => (call = read()), deadlineMs)
  if (answered.settled === 'late') holdRoots([path], [call!])
  return answered
}

/** Where `path` leads, as `lead` answers, within `deadlineMs`; `undefined` when it does not answer in time, or fails. */
const leads = async (path: string, lead: () => Promise<string | undefined>, deadlineMs: number): Promise<string | undefined> => {
  const answered = await bounded(path, lead, deadlineMs)
  return answered.settled === 'value' ? answered.value : undefined
}

/** What the host read of the project a folder is in, and how far the disk answered for it. */
export interface ProjectRootsRead {
  /** The repositories the project links that lie outside the folder, as it reached them: what an agent there is handed. */
  readonly project: ProjectRoot[]
  /**
   * Whether the disk said all that this answer rests on: where the folder is, and for each link of its project where it
   * leads and whether it is a repository. Where something was not read, in time or at all, `project` is what could be
   * read and nothing of what was left out is known to be gone, so no conclusion is drawn from its being absent.
   */
  readonly settled: boolean
}

/**
 * The repositories linked into the project that `cwd` is, or is inside, which lie outside `cwd`: the folders the host
 * gives an agent working there as its own, after its working folder. A folder that merely holds the project is not the
 * project, and does not carry its links; a repository already inside `cwd` is reachable from it and is not repeated.
 *
 * The anchors are recorded as the host resolved them (`realPath`), so the folder and each repository are resolved the
 * same way before they are compared; a repository is answered under the spelling it was linked with. One that is not
 * still the repository that was linked (`stillLinked`), or that the disk does not answer for within `deadlineMs`, is
 * left out: nothing here waits for a volume that has stopped answering, and nothing here is refused for one. What is
 * left out because the disk would not say, rather than because it plainly is not there or not a repository, is told
 * apart: `settled` is false then. Disk is not asked at all while no open project has had its links decided.
 *
 * A repository is also left out when it holds the project's own folder, as it leads now: it is the folder around the
 * project, not one beside it, and saving refuses it (`saveProjectRepositories`) for that. It is the project's folder that
 * is compared, as saving compares it, and not the working folder: a conversation inside a linked repository is handed that
 * repository, which holds its working folder and not the project.
 */
export const readProjectRoots = async (
  state: StateStore,
  realPath: (path: string) => Promise<string>,
  cwd: string,
  deadlineMs: number = CONFINE_DEADLINE_MS,
): Promise<ProjectRootsRead> => {
  // A relative spelling is read against wherever the app was started, which is no folder anybody opened.
  if (!isAbsolute(cwd)) return { project: [], settled: false }
  const remembered = state.state.workspaces.flatMap(rememberedSpellings)
  if (!openProjectAnchors(state, remembered).length) return { project: [], settled: true }
  const here = await leads(cwd, () => realPath(cwd), deadlineMs)
  if (here === undefined) return { project: [], settled: false }
  const members = openProjectLinks(state, remembered).filter(({ anchor }) => pathWithin(anchor, here))
  // Each project's own folder, as it really is, is asked once however many repositories it links, and with them, so that
  // the disk is waited for once.
  const anchors = [...new Set(members.map(({ anchor }) => anchor))]
  const [homes, found] = await Promise.all([
    Promise.all(anchors.map(async anchor => [anchor, await leads(anchor, () => realPath(anchor), deadlineMs)] as const)).then(placed => new Map(placed)),
    Promise.all(members.map(async ({ anchor, path }) => ({ anchor, path, answer: await bounded(path, () => stillLinked(path, realPath), deadlineMs) }))),
  ])
  const project: ProjectRoot[] = []
  let settled = true
  for (const { anchor, path, answer } of found) {
    if (answer.settled !== 'value') settled = false
    else if (answer.value !== undefined) {
      const home = homes.get(anchor)
      // The project's folder is not placed in time: the link is left out, and not known to be one that holds it or not.
      if (home === undefined) settled = false
      // Not one that lies inside the working folder, which it reaches already, nor one that has come to hold the project's
      // own folder: a link re-pointed since it was saved at a folder that holds the project is a repository around it,
      // which an agent would be handed whole (`saveProjectRepositories` refuses to save one, and what is saved is read
      // again here). One that holds the working folder only is the repository the conversation is working in.
      else if (!pathWithin(here, answer.value) && !pathWithin(directFolderPath(answer.value), directFolderPath(home))) project.push({ path, real: answer.value })
    }
  }
  return { project, settled }
}

/**
 * Whether `cwd` is, or is inside, a project whose links were ever decided, open or closed: a folder the host may have
 * given repositories to, and may have to take them back from. One in no such project was given none. `undefined` when the
 * disk did not say, in time, where `cwd` is, which says nothing either way. While no project was ever decided the answer
 * is no, and no folder is read.
 */
export const inDecidedProject = async (
  state: StateStore,
  realPath: (path: string) => Promise<string>,
  cwd: string,
  deadlineMs: number = CONFINE_DEADLINE_MS,
): Promise<boolean | undefined> => {
  // A relative spelling is read against wherever the app was started, which is no folder anybody opened.
  if (!isAbsolute(cwd)) return undefined
  // A project recorded under a name that is not absolute, as a damaged or an edited state can hold, is read against
  // wherever the app was started, which is no folder anybody opened: it is no project a folder is in.
  const anchors = decidedAnchors(state).filter(isAbsolute)
  if (!anchors.length) return false
  const here = await leads(cwd, () => realPath(cwd), deadlineMs)
  return here === undefined ? undefined : anchors.some(anchor => pathWithin(anchor, here))
}

/** The repositories a project links that an agent working in `cwd` is handed as its own (`readProjectRoots`). */
export const projectRootsFor = async (
  state: StateStore,
  realPath: (path: string) => Promise<string>,
  cwd: string,
  deadlineMs: number = CONFINE_DEADLINE_MS,
): Promise<ProjectRoot[]> => (await readProjectRoots(state, realPath, cwd, deadlineMs)).project

/**
 * The extra folders an agent is given in `cwd`, with what was read to give them (`readProjectRoots`). A creation gives
 * the working folder first, which an agent's convention lists first, then any a caller asked for (`given`), then the
 * repositories its project links. A repository already inside the folder is reachable from it and is not repeated.
 * Where nothing is added `roots` is `undefined`, and what the caller asked for goes on as it came. `project` is the
 * repositories that were read, which are the host's to give and no caller's.
 *
 * A conversation opened again, or branched, is given the same repositories by the same reading, but not the same merge:
 * folders its caller names are passed as they came and nothing is added to them (`Host#withProjectRoots`), which is
 * narrower than a creation, and never wider.
 */
export const projectRootsWith = async (
  state: StateStore,
  realPath: (path: string) => Promise<string>,
  cwd: string,
  given: readonly string[] | undefined,
  deadlineMs: number = CONFINE_DEADLINE_MS,
): Promise<ProjectRootsRead & { roots: string[] | undefined }> => {
  const read = await readProjectRoots(state, realPath, cwd, deadlineMs)
  return { ...read, roots: read.project.length ? [...new Set([cwd, ...(given ?? []), ...read.project.map(({ path }) => path)])] : undefined }
}

/** The folders in `roots` other than the working folder itself. */
export const extraRoots = (roots: readonly string[] | undefined, cwd: string): string[] =>
  (roots ?? []).filter(root => !samePath(directFolderPath(root), directFolderPath(cwd)))

/** Whether two folders are the same one, as the host compares folders everywhere: by their spelling, not by reading the disk. */
export const sameFolder = (a: string, b: string): boolean => samePath(directFolderPath(a), directFolderPath(b))

/** Whether two lists name the same folders, in whatever order, and however many times each is listed. */
export const sameFolders = (a: readonly string[], b: readonly string[]): boolean =>
  a.every(folder => b.some(other => sameFolder(folder, other))) && b.every(folder => a.some(other => sameFolder(folder, other)))

/**
 * What is left of `roots` once the folders the host could have given are taken out: those that are the same folder as a
 * repository linked under any project the person decided links for, open or closed (`linkedMembers`), or as one the host
 * remembers having given (`given`). A repository unlinked since is saved under no project, which is why the host
 * remembers what it gave: without that it could not tell the folder from one the person added.
 *
 * A folder is the same by its spelling, as the host compares folders everywhere; one whose spelling names none is
 * placed (`realPath`) within `deadlineMs`, and is the same by where it leads. One the disk will not place, in time or at
 * all, one that is not spelled absolutely, which is read against wherever the app was started, and one nothing names are
 * left in: nothing says they are the host's, and the host takes away only what it gave.
 */
export const withoutGifts = async (
  state: StateStore,
  realPath: (path: string) => Promise<string>,
  roots: readonly string[],
  given: readonly string[] = [],
  deadlineMs: number = CONFINE_DEADLINE_MS,
): Promise<string[]> => {
  const gifts = [...linkedMembers(state).map(({ path }) => path), ...given]
  if (!gifts.length || !roots.length) return [...roots]
  const named = (root: string): boolean => gifts.some(gift => samePath(directFolderPath(root), directFolderPath(gift)))
  const placeIt = (root: string): Promise<string | undefined> =>
    named(root) || !isAbsolute(root) ? Promise.resolve(undefined) : leads(root, () => realPath(root), deadlineMs)
  // Asked together, so that this waits for one deadline, not for one volume after another.
  const placed = await Promise.all(roots.map(placeIt))
  return roots.filter((root, at) => !named(root) && !(placed[at] !== undefined && named(placed[at]!)))
}

/**
 * The folders in `roots`, beyond the working folder, that the host did not give from the project's links (`derived`):
 * the ones a caller asked for. Only what is the same folder as a derived repository, under the spelling it was linked
 * with or where it leads, is the project's; a folder inside one, or one that holds it, is not. With nothing derived
 * every folder beyond the working one is the caller's, so a repository that is no longer linked is no longer the project's.
 */
export const requestedRoots = (roots: readonly string[] | undefined, cwd: string, derived: readonly ProjectRoot[]): string[] =>
  extraRoots(roots, cwd).filter(root => !derived.some(member =>
    samePath(directFolderPath(root), directFolderPath(member.path)) || samePath(directFolderPath(root), directFolderPath(member.real))))
