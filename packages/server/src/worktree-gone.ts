import { randomBytes } from 'node:crypto'
import { basename, dirname, join } from 'node:path'

import type { WorktreeCommit } from '@harnessdesk/protocol'

import { errnoOf } from './errno.js'
import { withGitMutation } from './git-mutation.js'
import { commonDir } from './git-ops.js'
import { readCheckout } from './git-read.js'
import { canonicalPlace, samePath } from './path-identity.js'
import { existsSync, lstat, lstatSync, readdir, readFile, renameSync, rm, stat } from './plain-fs.js'
import { CHECKOUT_TIMEOUT_MS, gitLink, HistoryUnread, markIn } from './worktree-entry.js'
import { removalAt, setAsideOf } from './worktree-removal.js'
import { looseCommit, shortCommit, unnamedCommits } from './worktree-written.js'

/**
 * A worktree whose folder somebody deleted, in the Finder or with `rm`, while
 * Git still has its entry. Git makes nothing new at that path, and gives its
 * branch to nobody, until the entry goes. `git worktree prune` would clear it,
 * and with it the entry of every worktree whose folder is out of reach for the
 * moment, such as one on a disk that is not plugged in. So only this one goes,
 * and only when the folder is seen to be gone and no commit goes with the entry.
 */

/** Why a worktree is neither put back nor cleared away: `because` is the end of "because …", for a person. */
export class WorktreeStaysAway extends Error {
  constructor(readonly because: string, message = `The worktree could not be put back, because ${because}.`, options?: ErrorOptions) {
    super(message, options)
    this.name = 'WorktreeStaysAway'
  }
}

export interface GoneWorktree {
  /** Git's own entry for it. Null when Git has let go of it already. */
  readonly entry: string | null
  /** The commits only that entry names, by the start of their numbers. */
  readonly commits: readonly string[]
  /** It was on no branch, and was at this commit. */
  readonly commit?: WorktreeCommit
}

/** Whose entry it has to be, by the rule of `assertOwnWorktree`. */
export interface GoneClaim { readonly root: string; readonly names: readonly string[]; readonly contested?: boolean }

const entriesFor = async (common: string, target: string): Promise<string[]> => {
  const home = join(common, 'worktrees'), found: string[] = []
  const names = await readdir(home).catch((error: unknown) => { if (errnoOf(error) === 'ENOENT') return []; throw error })
  for (const name of names) {
    const file = join(home, name, 'gitdir'), text = await readFile(file, 'utf8').catch(() => null)
    if (text && samePath(canonicalPlace(gitLink(file, text)), join(target, '.git'))) found.push(join(home, name))
  }
  return found
}

/** Locked by a person or a program, and not by a checkout that was cut off long ago. */
const isLocked = async (entry: string): Promise<boolean> => {
  const file = join(entry, 'locked'), word = await readFile(file, 'utf8').catch((error: unknown) => errnoOf(error) === 'ENOENT' ? null : 'unread')
  if (word === null) return false
  return word.trim() !== 'initializing' || Date.now() - (await stat(file)).mtimeMs < CHECKOUT_TIMEOUT_MS
}

/**
 * What Git still has of the worktree at `path`, when its folder is really gone.
 * Null while something stands there. Throws `WorktreeStaysAway` when the folder
 * is not to be seen and that does not show that it is gone. `toPutBack`: where
 * Git has let go of it already, nothing has to be known of the folder.
 */
export const goneWorktree = async (path: string, { root, names, contested }: GoneClaim, toPutBack = false): Promise<GoneWorktree | null> => {
  const target = canonicalPlace(path), home = dirname(target)
  const there = await lstat(target).then(() => true, (error: unknown) => {
    if (errnoOf(error) === 'ENOENT') return false
    throw new WorktreeStaysAway('the folder of its worktree cannot be read', undefined, { cause: error })
  })
  if (there) return null
  const aside = await setAsideOf(target)
  if (aside) throw new WorktreeStaysAway(`the files of its worktree are in ${aside}`)
  if (removalAt(target)) throw new WorktreeStaysAway('its worktree is just being removed')
  const common = await stat(root).then(() => commonDir(root)).catch(() => null)
  if (!common) throw new WorktreeStaysAway(`the project is no longer at ${root}`)
  const [entry, more] = await entriesFor(common, target).catch((error: unknown) => { throw new WorktreeStaysAway('Git’s record of its worktree cannot be read', undefined, { cause: error }) })
  if (!entry && toPutBack) return { entry: null, commits: [] }
  // Where the folder it was in is out of reach as well, a disk may only be unplugged.
  await readdir(home).catch((error: unknown) => { throw new WorktreeStaysAway(`${home}, where its worktree was, cannot be read`, undefined, { cause: error }) })
  if (!entry) return { entry: null, commits: [] }
  if (more) throw new WorktreeStaysAway('Git has its worktree twice')
  if (await isLocked(entry)) throw new WorktreeStaysAway('Git has its worktree locked')
  const mark = await markIn(entry).catch((error: unknown) => { throw new WorktreeStaysAway('Git’s record of its worktree cannot be read', undefined, { cause: error }) })
  if (!(mark?.length ? names.some(name => mark.includes(name)) : !(mark && names.length) && !contested && samePath(basename(entry), basename(target)))) {
    throw new WorktreeStaysAway('the worktree Git has at its path is not this conversation’s')
  }
  return readCheckout({ folder: root, entry }, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, async git => {
    const commit = await looseCommit(git, read => read()), only = (await unnamedCommits(git, read => read())).map(shortCommit)
    return { entry, commits: [...commit && !commit.on ? [commit.id] : [], ...only], ...(commit ? { commit } : {}) }
  }).catch((error: unknown) => {
    throw new WorktreeStaysAway(error instanceof HistoryUnread ? error.reason : 'it could not be told which commits only its worktree has', undefined, { cause: error })
  })
}

/**
 * Makes Git let go of the worktree at `path`, whose folder is gone: that one
 * entry and nothing else. False when something stands there. `ready` is asked
 * with nothing between it and the step that does it, and refuses by throwing.
 *
 * Git's own `worktree remove` would delete a folder that comes back in this
 * very moment, out of the Trash. A rename takes the entry whole or not at all,
 * and can be taken back.
 */
export const forgetGoneWorktree = async (path: string, claim: GoneClaim, { toPutBack = false, ready }: { readonly toPutBack?: boolean; readonly ready?: () => void } = {}): Promise<boolean> => {
  // Asked before the wait too: without a project there is no queue to wait in.
  if (!await goneWorktree(path, claim, toPutBack)) return false
  return withGitMutation(claim.root, async () => {
    const gone = await goneWorktree(path, claim, toPutBack)
    if (!gone) return false
    const { entry, commits } = gone
    if (commits.length) throw new WorktreeStaysAway(`only Git’s record of its worktree has the ${commits.length === 1 ? 'commit' : 'commits'} ${commits.join(', ')}`)
    const target = canonicalPlace(path), back = (): boolean => lstatSync(target, { throwIfNoEntry: false }) !== undefined
    const changed = (): never => { throw new WorktreeStaysAway('its worktree has just changed') }
    if (entry && existsSync(join(entry, 'locked')) && await isLocked(entry)) changed()
    ready?.()
    if (back()) changed()
    if (!entry) return true
    const away = join(dirname(dirname(entry)), `hd-gone-${randomBytes(8).toString('hex')}`)
    renameSync(entry, away)
    if (back()) { renameSync(away, entry); changed() }
    await rm(away, { recursive: true, force: true }).catch(() => {}) // What is left of it is in nobody's way.
    return true
  })
}
