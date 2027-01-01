import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, parse } from 'node:path'

import { pathWithin } from './path-identity.js'
import { captureShellProject, isShellProjectIdentity } from './shell-project.js'
import { rememberedSpellings } from './project-repositories.js'
import { savedWorkspaceBinding, savedWorkspaceFolder, type ShellProjectIdentity, type WorkspaceRecord } from './state.js'
import { samePath, shellCheckoutIdentity } from './worktree.js'

/**
 * Where an ordinary chat's tools work: in the project its own folder is in, or nowhere. Which project the window shows
 * has no say in it. The chat's folder is what its agent reports, so it is only looked up and grants nothing: the answer
 * is a project the person opened, whose folder is still the one they opened, or a checkout of that project.
 */

export interface ChatPlace {
  /** The project's main checkout. The folder itself, where there is no Git. */
  readonly project: string
  /** The folder the tools work in, as a real path. */
  readonly root: string
}

/** What the desk knows, read for every call: a project closed or replaced counts at once. */
export interface ChatGround {
  readonly workspaces: readonly WorkspaceRecord[]
  /** Whether an entry is a worktree this desk made, or a folder in one: in the list for its folder's sake, and no project of the person's. */
  readonly deskWorktree: (entry: WorkspaceRecord) => boolean
  /** The folders this desk made for chats that were started without one. */
  readonly chatFolders: readonly string[]
  /** The repositories linked into the open projects, each under the folder of its project. A linked one is part of the project. */
  readonly links: readonly { readonly anchor: string; readonly path: string }[]
  /** Whether a linked repository is still the folder that was linked. */
  readonly linked: (path: string) => Promise<boolean>
  /** The Git of a project whose folder is still the one the person opened. It throws why where that cannot be said. */
  readonly stands: (entry: WorkspaceRecord, folder: { readonly path: string; readonly identity: string }, identity: ShellProjectIdentity) => Promise<ShellProjectIdentity>
  /** Whether this desk made the worktree at this path. */
  readonly made: (checkoutRoot: string) => Promise<boolean>
}

export const CHAT_NOT_OPEN = "This chat's folder is not open in HarnessDesk. Open it there first."
/** A helper that no chat has reported yet, with more than one it could be from. */
export const CHAT_UNPLACED = 'HarnessDesk cannot tell yet which chat this works for, so it has nowhere to work. Try again in a moment.'
export const CHAT_GONE = "This chat's folder is gone, so its tools have nowhere to work."
/** Saved before HarnessDesk kept which folder a project is. The path alone cannot say it is the same one, so nobody but the person can. */
export const CHAT_PROJECT_OLD = "This chat's project is from an older HarnessDesk. Open it there once first."
/** The home folder and the disk itself are never a project (`shell-project.ts`), so opening them there is no way out. */
export const CHAT_IN_HOME = 'This chat works in the home folder itself, and tools that work on files need a project folder.'
export const CHAT_ON_THE_DISK = 'This chat works at the top of the disk, and tools that work on files need a project folder.'
/** The common case of a project that is not as it was opened: it had no Git then, and the one it has now is not simply its own. */
export const PROJECT_GOT_GIT = 'This folder became a Git project after you opened it. Open the folder again, then try again.'
export const PROJECT_CHANGED = 'The project checkout changed or is no longer open. Open it again before running shell commands.'

/** `folders`: where the chat may be, the surest first. The first one that is there is its folder. */
export async function chatPlace(folders: readonly string[], ground: ChatGround): Promise<ChatPlace> {
  let folder: string | null = null, cwd = ''
  for (cwd of folders) if ((folder = await realpath(cwd).catch(() => null)) !== null) break
  if (folder === null) throw new Error(CHAT_GONE)
  const own = ground.chatFolders.find(one => isAbsolute(one) && pathWithin(one, folder))
  if (own !== undefined) return { project: own, root: own }
  if (samePath(folder, parse(folder).root)) throw new Error(CHAT_ON_THE_DISK)
  if (samePath(folder, await realpath(homedir()))) throw new Error(CHAT_IN_HOME)
  const here = await shellCheckoutIdentity(folder)
  const ofRepository = (identity: ShellProjectIdentity | null): boolean =>
    here !== null && identity !== null && identity.gitCommonDir !== null && samePath(identity.gitCommonDir, here.gitCommonDir)
  const near = ground.workspaces.flatMap(entry => {
    if (typeof entry.path !== 'string' || entry.fromBackup) return []
    const path = savedWorkspaceFolder(entry) ?? entry.path, saved = isShellProjectIdentity(entry.shellIdentity) ? entry.shellIdentity : null
    const spellings = rememberedSpellings(entry), alone = ground.deskWorktree(entry)
    return [{ entry, path, saved, alone, link: false, holds: pathWithin(path, folder) || !savedWorkspaceBinding(entry) && pathWithin(entry.path, cwd) },
      ...ground.links.filter(({ anchor }) => spellings.some(one => samePath(one, anchor)))
        .map(link => ({ entry, path: link.path, saved, alone, link: true, holds: pathWithin(link.path, folder) }))]
      // What does not hold the folder can still have a worktree there: of its repository, or of one inside it. A worktree the desk
      // made vouches for itself alone, and a folder never for the rest of the checkout it is in.
      .filter(one => one.holds || !one.alone && here !== null && (pathWithin(one.path, here.gitCommonDir) ||
        !one.link && ofRepository(saved) && !samePath(here.checkoutRoot, saved!.checkoutRoot)))
  // The nearest first; one that does not hold the folder comes after those that do.
  }).sort((a, b) => Number(b.holds) - Number(a.holds) || (a.holds ? b.path.length - a.path.length : 0))
  let why: string | undefined
  for (const { entry, path, saved, alone, link, holds } of near) {
    const binding = savedWorkspaceBinding(entry)
    if (!binding || !saved) { why ??= CHAT_PROJECT_OLD; continue }
    let identity: ShellProjectIdentity
    try { identity = await ground.stands(entry, binding, saved) } catch (error) { why ??= error instanceof Error ? error.message : String(error); continue }
    if (link && !await ground.linked(path)) { why ??= PROJECT_CHANGED; continue }
    if (here === null) {
      if (holds && !link && identity.gitCommonDir === null) return { project: path, root: path }
      continue
    }
    // Git that answers for a folder it does not hold was pointed there by a setting.
    if (!pathWithin(here.checkoutRoot, folder)) continue
    const same = !link && ofRepository(identity)
    if (same && samePath(here.checkoutRoot, identity.checkoutRoot)) {
      if (holds) return { project: identity.project, root: path }
      continue
    }
    const made = !alone && await ground.made(here.checkoutRoot)
    if (!made && !(holds && pathWithin(path, here.checkoutRoot))) continue
    if (same) return { project: identity.project, root: here.checkoutRoot }
    const project = await repositoryIn(path, here)
    if (project !== null) return { project, root: here.checkoutRoot }
  }
  throw new Error(why ?? CHAT_NOT_OPEN)
}

/**
 * The project of another repository's checkout, further inside an opened folder or made by the desk of one that is. Null
 * where that repository belongs to a checkout elsewhere: put here from there, it stays that one's business. Where its Git
 * folder lies is no such sign: a bare repository and one kept apart have no other checkout to belong to.
 */
async function repositoryIn(path: string, here: { readonly checkoutRoot: string; readonly gitCommonDir: string }): Promise<string | null> {
  const inner = await captureShellProject(here.checkoutRoot).catch(() => null)
  if (inner === null || !samePath(inner.checkoutRoot, here.checkoutRoot) || !pathWithin(path, inner.project)) return null
  const home = await shellCheckoutIdentity(dirname(here.gitCommonDir))
  return home !== null && samePath(home.gitCommonDir, here.gitCommonDir) && !samePath(home.checkoutRoot, inner.project) ? null : inner.project
}
