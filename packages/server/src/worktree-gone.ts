import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'

import type { WorktreeCommit } from '@harnessdesk/protocol'

import { errnoOf } from './errno.js'
import { withGitMutation } from './git-mutation.js'
import { commonDir } from './git-ops.js'
import { gitSaid } from './git-reason.js'
import { readCheckout, type CheckoutReader } from './git-read.js'
import { canonicalPlace, samePath } from './path-identity.js'
import { existsSync, lstat, lstatSync, readdir, readFile, renameSync, rmSync, stat, writeFileSync } from './plain-fs.js'
import { CHECKOUT_TIMEOUT_MS, gitLink, HistoryUnread, markIn, type Checkout } from './worktree-entry.js'
import { removalAt, setAsideOf } from './worktree-removal.js'
import { COMMITS_NAMED, looseCommit, saidCommits, shortCommit, stagedAs, stagedOnly, unnamedCommits, unpushedCommits } from './worktree-written.js'

/**
 * A worktree whose folder is not there, though Git still has its record. Git
 * makes nothing new at that path, and gives its branch to nobody, until the
 * record is out of the way.
 *
 * Nobody can tell a folder that was deleted from one that was dragged elsewhere
 * or is on a disk that is not plugged in, and work can be in the record alone:
 * commits of its submodules, what is staged, a commit on no branch. So a record
 * is never deleted. One that holds something of its own stays as it is. One that
 * holds nothing is put aside whole, in the repository's Git folder where Git
 * does not look (`harnessdesk-worktrees/<number>/<name>`), and its name is kept
 * taken: the next worktree gets another one, so an old folder that turns up
 * again never shares a record with it. That folder is no repository until a
 * person puts its own record back, as the note under the old name says.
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
  /** What only that entry has, each by a name for a person: `commit 1a2b3c4d5e in lib`, `staged notes.md`. */
  readonly own: readonly string[]
  /** It was on no branch, and was at this commit. One that no branch has is not in `own`. */
  readonly commit?: WorktreeCommit
}

/** `own`, and the commit it was at when nothing else has that. */
export const ownOf = ({ own, commit }: Pick<GoneWorktree, 'own' | 'commit'>): readonly string[] => [...commit && !commit.on ? [`commit ${commit.id}`] : [], ...own]
/** The end of "because …". */
export const onlyInRecord = (own: readonly string[], whose = 'its worktree'): string =>
  `only Git’s record of ${whose} has ${own.length <= 5 ? own.join(', ') : `${own.slice(0, 5).join(', ')} and ${own.length - 5} more`}`

/** Whose entry it has to be, by the rule of `assertOwnWorktree`. */
export interface GoneClaim { readonly root: string; readonly names: readonly string[]; readonly contested?: boolean }

/** Each of Git's entries, and the `.git` file it says is its worktree's. */
const entriesOf = async (common: string): Promise<{ readonly entry: string; readonly link: string }[]> => {
  const home = join(common, 'worktrees'), found: { entry: string; link: string }[] = []
  const names = await readdir(home).catch((error: unknown) => { if (errnoOf(error) === 'ENOENT') return []; throw error })
  for (const name of names) {
    const file = join(home, name, 'gitdir'), text = await readFile(file, 'utf8').catch(() => null)
    if (text) found.push({ entry: join(home, name), link: canonicalPlace(gitLink(file, text)) })
  }
  return found
}

/** Locked by a person or a program, and not by a checkout that was cut off long ago. */
const isLocked = async (entry: string): Promise<boolean> => {
  const file = join(entry, 'locked'), word = await readFile(file, 'utf8').catch((error: unknown) => errnoOf(error) === 'ENOENT' ? null : 'unread')
  if (word === null) return false
  return word.trim() !== 'initializing' || Date.now() - (await stat(file)).mtimeMs < CHECKOUT_TIMEOUT_MS
}

/** Every repository Git keeps for the submodules of a worktree, by the name Git has for it. */
const submodulesIn = async (folder: string, top = folder): Promise<{ readonly name: string; readonly entry: string }[]> => {
  const inside = await readdir(folder, { withFileTypes: true }).catch((error: unknown) => { if (errnoOf(error) === 'ENOENT') return []; throw error })
  return (await Promise.all(inside.filter(one => one.isDirectory()).map(async one => {
    const at = join(folder, one.name)
    // A name can have folders in it, and a submodule its own submodules.
    return existsSync(join(at, 'HEAD')) ? [{ name: relative(top, at).replaceAll(/[\\/]modules[\\/]/g, '/'), entry: at }, ...await submodulesIn(join(at, 'modules'), top)] : submodulesIn(at, top)
  }))).flat()
}

const read = <T>(work: () => Promise<T>): Promise<T> => work()
/** What only this entry has, so that it would go with it, and what exactly is `staged` of it. `unread` hears of a history that cannot be told, which is an error otherwise. */
const onlyIn = async (root: string, entry: string, unread: (error: HistoryUnread) => void = error => { throw error }): Promise<Pick<GoneWorktree, 'own' | 'commit'> & { readonly staged: readonly string[] }> => {
  const told = (commits: Promise<string[]>): Promise<string[]> => commits.catch((error: unknown) => { if (!(error instanceof HistoryUnread)) throw error; unread(error); return [] })
  const look = <T>(at: string, work: (git: CheckoutReader) => Promise<T>) => readCheckout({ folder: root, entry: at }, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, work)
  const staged: string[] = [], within: string[] = []
  const stagedIn = async (git: CheckoutReader): Promise<string[]> => { const files = await stagedOnly(git, read); staged.push(...await stagedAs(git, files)); return files }
  const [commit, own] = await look(entry, async git => [await looseCommit(git, read),
    [...(await told(unnamedCommits(git, read))).map(id => `commit ${shortCommit(id)}`), ...(await stagedIn(git)).map(file => `staged ${file}`)]] as const)
  for (const sub of await submodulesIn(join(entry, 'modules'))) {
    within.push(...await look(sub.entry, async git => [...(await told(unpushedCommits(git, read))).map(id => `commit ${shortCommit(id)} in ${sub.name}`),
      ...(await stagedIn(git)).map(file => `staged ${sub.name}/${file}`)]))
  }
  return { own: [...own, ...within], staged, ...(commit ? { commit } : {}) }
}

/**
 * The commits in the repositories of a worktree's submodules that no branch has which was fetched, whatever the submodule
 * stands on. `there` are the ones in its folder; one that was taken out again is still in Git's entry. All of them go with the
 * worktree. `named` are the first, each with its submodule. One that cannot be read is an error: it would go unsaid.
 */
export const submoduleCommits = async ({ folder, entry }: Checkout, there: readonly { readonly name: string; readonly entry: string }[]): Promise<{ readonly ids: readonly string[]; readonly named: readonly string[] }> => {
  const left = (await submodulesIn(join(entry, 'modules'))).filter(one => !there.some(known => samePath(known.entry, one.entry)))
  const ids: string[] = [], named: string[] = []
  for (const { name, entry: own } of [...there, ...left]) {
    await readCheckout({ folder, entry: own }, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, async git => {
      const found = await unpushedCommits(git, read)
      ids.push(...found.map(id => `${id} ${name}`)); named.push(...(await saidCommits(git, found)).map(({ id, says }) => `${id} in ${name}: ${says}`))
    }).catch((error: unknown) => {
      throw new Error(`The worktree stays, because the commits only its submodule ${name} has could not be looked for: ${error instanceof HistoryUnread ? `${error.reason}.` : gitSaid(error)} To delete it all the same, run git worktree remove --force in a terminal.`, { cause: error })
    })
  }
  return { ids, named: named.slice(0, COMMITS_NAMED) }
}

/**
 * What Git still has of the worktree at `path`, when nothing stands there and
 * Git does not know it at another place either. Null while something stands
 * there. Throws `WorktreeStaysAway` when the folder is not to be seen and what
 * is there does not say that it is gone. `toPutBack`: where Git has let go of it
 * already, nothing has to be known of the folder.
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
  const unread = (error: unknown): never => { throw new WorktreeStaysAway('Git’s record of its worktree cannot be read', undefined, { cause: error }) }
  const entries = await entriesOf(common).catch(unread)
  const [entry, more] = entries.filter(one => samePath(one.link, join(target, '.git'))).map(one => one.entry)
  // Moved by `git worktree move`, or dragged and then used: Git has written down where it is now.
  for (const one of entry ? [] : entries) {
    const mark = await markIn(one.entry).catch(unread)
    if (names.some(name => mark?.includes(name)) && existsSync(one.link)) throw new WorktreeStaysAway(`its worktree is at ${dirname(one.link)}`)
  }
  if (!entry && toPutBack) return { entry: null, own: [] }
  // Where the folder it was in is out of reach as well, a disk may only be unplugged.
  await readdir(home).catch((error: unknown) => { throw new WorktreeStaysAway(`${home}, where its worktree was, cannot be read`, undefined, { cause: error }) })
  if (!entry) return { entry: null, own: [] }
  if (more) throw new WorktreeStaysAway('Git has its worktree twice')
  if (await isLocked(entry)) throw new WorktreeStaysAway('Git has its worktree locked')
  const mark = await markIn(entry).catch(unread)
  if (!(mark?.length ? names.some(name => mark.includes(name)) : !(mark && names.length) && !contested && samePath(basename(entry), basename(target)))) {
    throw new WorktreeStaysAway('the worktree Git has at its path is not this conversation’s')
  }
  return { entry, ...await onlyIn(root, entry).catch((error: unknown) => {
    throw new WorktreeStaysAway(error instanceof HistoryUnread ? error.reason : 'it could not be told what only Git’s record of its worktree has', undefined, { cause: error })
  }) }
}

/**
 * The same look for History, which drops a record because a person says so, by the path of its worktree and whoever
 * made that. `unread` is why the commits cannot be told; anything else that cannot be read is an error, and the record stays.
 */
export const ownInRecord = async (root: string, path: string): Promise<{ readonly entries: readonly string[]; readonly own: readonly string[]; readonly staged: readonly string[]; readonly unread?: string }> => {
  const common = await commonDir(root), link = join(canonicalPlace(path), '.git'), own: string[] = [], staged: string[] = []
  const entries = common ? (await entriesOf(common)).filter(one => samePath(one.link, link)).map(one => one.entry) : []
  let unread: string | undefined
  try {
    for (const entry of entries) {
      const only = await onlyIn(root, entry, error => { unread ??= error.reason })
      own.push(...only.own); staged.push(...only.staged)
    }
  } catch (error) {
    throw new Error(`It could not be told what only Git’s record of ${path} has, so the record stays.`, { cause: error })
  }
  return { entries, own, staged, ...(unread === undefined ? {} : { unread }) }
}

const ASIDE = 'harnessdesk-worktrees'
/** Waits beside a record that is put aside, to stand under its old name in Git's list. */
const NAME = '.name'
/**
 * Keeps the name of a record taken: Git gives no new one a name that a folder
 * has, and leaves alone what is locked. `locked` is all that is in it, and says
 * where the record is to whoever looks where the old folder leads.
 */
const keptName = (at: string, says: string): void => {
  mkdirSync(at)
  writeFileSync(join(at, 'locked'), `${says}\n`)
}

/** The second half of putting a record aside, wherever a crash left only the first. To be asked before a worktree is made. */
export const finishAside = async (common: string): Promise<void> => {
  const home = join(common, ASIDE)
  const inside = (folder: string): Promise<string[]> => readdir(folder).catch(() => [])
  for (const one of await inside(home)) {
    const names = await inside(join(home, one)), name = names.find(entry => entry !== NAME)
    // Without a record nothing was put aside, so there is no name to keep. One that is taken needs nothing.
    if (name && names.includes(NAME) && !existsSync(join(common, 'worktrees', name))) renameSync(join(home, one, NAME), join(common, 'worktrees', name))
  }
}

/**
 * Puts Git's record of the worktree at `path` aside, whose folder is gone: that
 * one and nothing else. False when something stands there. `ready` is asked with
 * nothing between it and the step that does it, and refuses by throwing.
 *
 * A rename takes the record whole or not at all. The answer takes it back, for
 * when no new worktree could be made, and its `note` is where the way back is
 * written down. `dropped`: we never removed this worktree,
 * so if Git has no record of it, somebody else had it dropped, and its folder
 * may stand somewhere yet.
 */
export const forgetGoneWorktree = async (path: string, claim: GoneClaim,
  { toPutBack = false, dropped = false, ready }: { readonly toPutBack?: boolean; readonly dropped?: boolean; readonly ready?: () => void } = {}): Promise<false | ((() => void) & { readonly note?: string })> => {
  // Asked before the wait too: without a project there is no queue to wait in.
  if (!await goneWorktree(path, claim, toPutBack)) return false
  return withGitMutation(claim.root, async () => {
    const gone = await goneWorktree(path, claim, toPutBack)
    if (!gone) return false
    const { entry } = gone, own = ownOf(gone), common = (await commonDir(claim.root))!
    if (own.length) throw new WorktreeStaysAway(onlyInRecord(own))
    await finishAside(common)
    const target = canonicalPlace(path), back = (): boolean => lstatSync(target, { throwIfNoEntry: false }) !== undefined
    const changed = (): never => { throw new WorktreeStaysAway('its worktree has just changed') }
    if (entry && existsSync(join(entry, 'locked')) && await isLocked(entry)) changed()
    const kept = entry ?? join(common, 'worktrees', basename(target))
    if (!entry && (!dropped || existsSync(kept))) {
      ready?.()
      if (back()) changed()
      return () => {}
    }
    const away = join(common, ASIDE, randomBytes(4).toString('hex')), aside = join(away, basename(kept)), name = join(away, NAME)
    try {
      await mkdir(away, { recursive: true })
      keptName(name, entry ? `HarnessDesk keeps this name. Git's record of a worktree whose folder was gone is in ${aside}.
If that folder was only moved elsewhere, Git says "not a git repository" in it until its record is back:
1. Archive the conversation in HarnessDesk first. Its new worktree is on the same branch, and with both there the next commit in one would take back that of the other. Go on when git worktree list does not name the new worktree any more.
2. Put the record here, in place of this folder.
3. Run git worktree repair in the folder that was moved.`
        : 'HarnessDesk keeps this name, because the folder of a worktree that had it may still stand somewhere.')
      ready?.()
      if (back()) changed()
      if (!entry) {
        mkdirSync(dirname(kept), { recursive: true }) // Git takes it away with its last entry.
        renameSync(name, kept)
        rmSync(away, { recursive: true })
        return () => {}
      }
      renameSync(entry, aside)
    } catch (error) {
      // `force` passes over a folder that isn't there, and in some versions not over a file standing where it would be:
      // what is said is why the record stayed, not why the empty folder did.
      try { if (!existsSync(aside)) rmSync(away, { recursive: true, force: true }) } catch { /* Looked at again by the next one. */ }
      if (error instanceof Error && 'syscall' in error) throw new WorktreeStaysAway('Git’s record of its worktree could not be moved aside', undefined, { cause: error })
      throw error
    }
    const takeBack = (): void => {
      if (existsSync(entry)) renameSync(entry, name)
      renameSync(aside, entry)
      rmSync(away, { recursive: true, force: true }) // Only the note is left in it.
    }
    renameSync(name, entry)
    if (back()) { takeBack(); changed() }
    return Object.assign(takeBack, { note: join(entry, 'locked') })
  })
}
