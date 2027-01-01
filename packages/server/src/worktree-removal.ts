import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'

import { automaticMutationConfig, HARDENED_GIT_CONFIG } from './git-hardening.js'
import { gitSaid } from './git-reason.js'
import { samePath, worktreePathWithin } from './path-identity.js'
import { existsSync, lstat, lstatSync, readdir, readFile, realpath, rename, renameSync, rm, rmdir, rmSync, unlink, writeFileSync } from './plain-fs.js'
import { CHECKOUT_TIMEOUT_MS, gitLink, worktreeEntryOf, type Checkout } from './worktree-entry.js'
import { assertNoOtherDisk } from './worktree-mounts.js'

/**
 * The one way a worktree of ours is removed.
 *
 * Two things can go wrong: something is saved between the last look and the
 * removal, and the deletion, which can take minutes, is cut off anywhere. So
 * the folder is first renamed, in one step, to a name of ours beside it. Whoever
 * knows its old path can no longer write there, and only now comes the look
 * that decides. Anything of the person's, or a look that fails: it is renamed
 * back. Otherwise it gets the second name, which says that it was judged, Git
 * drops its entry, and the person has their answer. The files are deleted
 * afterwards, without a limit. What is cut off in between is settled at the
 * next start (`finishRemovals`): only a folder with the second name is deleted.
 *
 * The look is told the folder and the entry (`Checkout`). No Git command finds
 * them itself in the renamed folder: some versions of Git write the folder
 * they are run in into an entry they have not looked at for a day.
 *
 * Something else can stand at the old path by the time the folder is to go
 * back: a program that watches it made it again. Then it stays under our name
 * and Git's entry stays locked, and whoever asks is told where it is
 * (`WorktreeAsideError`, `setAsideOf`), until it can go back.
 *
 * Some removals are one half of something else: the main checkout takes the
 * worktree's branch, or the Trash takes a test report (`First`). That half can
 * fail, so it comes while the folder still has its first name and all that is in it.
 */

const run = promisify(execFile)

/**
 * `.hd-checking-<random>-<the folder's own name>` until it has been looked at,
 * `.hd-removing-…` from then on. No worktree of ours starts with a dot (`slugify`).
 */
const ASIDE = /^\.hd-(checking|removing)-[0-9a-f]{16}-(.+)$/s
export const isSetAside = (name: string): boolean => ASIDE.test(name)

/**
 * What Git's lock on an entry says while its folder is looked at under the
 * first name: `git worktree prune`, the person's or Git's own, drops every
 * entry whose folder is missing, but not a locked one. It is written after the
 * folder has moved and taken away before it moves again, so that wherever this
 * is cut off, a folder at its own path never has it.
 */
const LOCK = 'HarnessDesk is looking at this worktree before removing it'
const unlock = async (entry: string): Promise<void> => {
  if (await readFile(join(entry, 'locked'), 'utf8').catch(() => '') === LOCK) await rm(join(entry, 'locked'), { force: true })
}

const lock = (entry: string): void => writeFileSync(join(entry, 'locked'), LOCK, { flag: 'wx' })

/** The folder of the worktree at `path` stands under another name, with everything in it. */
export class WorktreeAsideError extends Error {
  /** The window offers to open the folder with it. */
  readonly wireCode = 'worktreeAside'
  constructor(readonly path: string, readonly folder: string, why: unknown, before = '') {
    super(`${before && `${before} `}The folder could not be put back at ${path}: ${why instanceof Error ? why.message : String(why)} Its files are in ${folder}.`)
  }
}

const present = (path: string): Promise<boolean> => lstat(path).then(() => true, error => {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
  throw error
})

/** Git takes its entry apart file by file. One with these three is still a worktree. */
const isWhole = async (entry: string): Promise<boolean> =>
  (await Promise.all(['gitdir', 'HEAD', 'commondir'].map(name => present(join(entry, name))))).every(Boolean)

/**
 * What has to succeed before the worktree may go. With `branch` it needs that free:
 * Git has a branch checked out in one place only. While `work` runs the
 * worktree is on the same commit and no branch. Where it throws, or anything
 * after it, the folder goes back whole and gets its branch again, unless that
 * is checked out elsewhere by then. So it does after a start, when the desk
 * ended in the middle (`settleUnjudged`).
 */
export interface First { readonly branch?: string; readonly work: (moved: Checkout) => Promise<void> }

/** The branch a worktree gave up for that, in its entry until it is settled whose it is. */
const LENT = 'harnessdesk-branch'
const inEntry = async ({ folder, entry }: Checkout, ...args: string[]): Promise<string> =>
  (await run('git', ['-C', entry, `--git-dir=${entry}`, `--work-tree=${folder}`, ...HARDENED_GIT_CONFIG, ...args], { timeout: 30_000 })).stdout.trim()

const lendBranch = async (at: Checkout, branch: string): Promise<void> => {
  writeFileSync(join(at.entry, LENT), `refs/heads/${branch}\n`)
  await inEntry(at, 'update-ref', '--no-deref', 'HEAD', await inEntry(at, 'rev-parse', 'HEAD'))
}

/**
 * Never throws: without its branch the worktree is on the branch's commit, and nothing of it is lost. `cutOff`: the desk
 * that lent it ended. While Git does not say who has the branch, the note stays, for the next time (`branchBack`).
 */
const takeBranchBack = async (at: Checkout, cutOff: boolean): Promise<void> => {
  const ref = (await readFile(join(at.entry, LENT), 'utf8').catch(() => '')).trim()
  if (!ref) return
  try {
    // The Git that switches the main checkout can outlive the desk that asked for it.
    if (cutOff && existsSync(join(dirname(dirname(at.entry)), 'index.lock'))) return
    // Somebody may have switched it since.
    const free = await inEntry(at, 'symbolic-ref', '-q', 'HEAD').then(() => false, () => true)
    const [tip, ...held] = (await inEntry(at, 'for-each-ref', '--format=%(objectname) %(worktreepath)', ref)).split(' ')
    // A branch that moved would make every file of the difference look like an edit.
    if (free && !held.join(' ') && tip === await inEntry(at, 'rev-parse', 'HEAD')) await inEntry(at, 'symbolic-ref', 'HEAD', ref)
    await rm(join(at.entry, LENT), { force: true })
  } catch { /* It stays on the commit. */ }
}

/** The branch of a worktree that is in its place again without it, because Git was still at work in the main checkout. */
const branchBack = async (path: string): Promise<void> => {
  const file = join(path, '.git'), entry = await readFile(file, 'utf8').then(text => gitLink(file, text)).catch(() => null)
  // One that is just being brought home has lent it for that.
  if (entry && !removalAt(path)) await takeBranchBack({ folder: path, entry }, true)
}

/** The look that decides, at a folder nobody can reach by its own path. It throws when anything of the person's is in it, or it cannot tell. */
export type LastLook = (moved: Checkout) => Promise<void>

/**
 * Prepares the removal of the worktree at `path`, a canonical path in our own
 * folder, and answers with what does it. What asks Git about the project comes
 * here. `look` decides, `ready` is asked with nothing between it and each
 * rename, and between it and `first`. `locked` is for a checkout we locked ourselves.
 */
export const prepareRemoval = async (main: string, path: string, locked = false): Promise<(look: LastLook, ready?: () => void, first?: First) => Promise<void>> => {
  const { entry } = await worktreeEntryOf(path)
  const args = ['worktree', 'remove', '--force', ...(locked ? ['--force'] : []), path]
  const command = ['-C', main, ...await automaticMutationConfig(main, args), ...args]
  return (look, ready, first) => whileRemoving(path, () => removePrepared({ path, entry, command, locked, look, ready, first }))
}

/**
 * Git reads the entry of every worktree of the project first, and gives up when
 * one goes while it reads: another removal beside this one. The folder was
 * judged and nothing of it is gone, so Git is asked again.
 */
const askGit = async (command: readonly string[], stands: () => Promise<boolean>): Promise<void> => {
  for (let left = 3; ; left--) {
    try {
      await run('git', command, { timeout: CHECKOUT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 })
      return
    } catch (error) {
      if (!left || (error as { killed?: boolean }).killed || !await stands()) throw error
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
}

/** The removals at work, by the path of the worktree each takes away. */
const going = new Map<string, Promise<void>>()
/** For a removal: whoever wants to begin something in the folder meanwhile waits for its end (`removalAt`). */
export const whileRemoving = async <T>(path: string, work: () => Promise<T>): Promise<T> => {
  let over = (): void => {}
  going.set(path, new Promise(resolve => { over = resolve }))
  try { return await work() } finally { going.delete(path); over() }
}
/** Whether any removal is at work. Nothing has to be asked of the disk to know that. */
export const removesNow = (): boolean => going.size > 0
/** The removal at work on the worktree a folder is in, or null. `folder` is resolved, as far as it is there. */
export const removalAt = (folder: string): Promise<void> | null => {
  for (const [path, work] of going) if (worktreePathWithin(path, folder)) return work
  return null
}

const removePrepared = async ({ path, entry, command, locked, look, ready, first }: {
  readonly path: string; readonly entry: string; readonly command: readonly string[]; readonly locked: boolean; readonly look: LastLook; readonly ready?: (() => void) | undefined; readonly first?: First | undefined
}): Promise<void> => {
  if (!locked && existsSync(join(entry, 'locked'))) throw new Error(`Git has the worktree at ${path} locked, so nothing was deleted. Unlock it first.`)
  const random = randomBytes(8).toString('hex')
  const checking = join(dirname(path), `.hd-checking-${random}-${basename(path)}`), aside = join(dirname(path), `.hd-removing-${random}-${basename(path)}`)
  /** Back to its own path, or an error that says where it is. */
  const back = async (from: string, error: unknown): Promise<void> => {
    await takeBranchBack({ folder: from, entry }, false)
    try { await putBack(from, path, locked ? null : entry) } catch (failure) {
      throw new WorktreeAsideError(path, from, failure, error instanceof Error ? error.message : String(error))
    }
  }
  const judgeAndForget = async (): Promise<void> => {
    try {
      if (!locked) lock(entry)
      const moved = { folder: checking, entry }
      await look(moved)
      ready?.()
      if (first) {
        if (first.branch !== undefined) await lendBranch(moved, first.branch)
        await first.work(moved)
        ready?.()
      }
      renameSync(checking, aside)
      await unlock(entry)
    } catch (error) {
      await back(existsSync(checking) ? checking : aside, error)
      throw error
    }
    try {
      await askGit(command, async () => await isWhole(entry) && !existsSync(path))
    } catch (error) {
      // Cut off with the entry already in pieces, there is no worktree to go back to. Nor is there where a program has made
      // the folder again meanwhile: Git refuses that one, it stays as it is, and what goes was judged. The entry goes without Git.
      if (await isWhole(entry) && !existsSync(path)) {
        const refused = (then: string) => new Error(`Git would not remove the worktree at ${path}${then}. ${gitSaid(error)}`, { cause: error })
        await back(aside, refused(''))
        throw refused(', so it was put back')
      }
      await rm(entry, { recursive: true, force: true })
    }
  }
  await assertNoOtherDisk(path)
  ready?.()
  try {
    renameSync(path, checking)
  } catch (error) {
    throw new Error(`The worktree at ${path} could not be moved aside, so nothing was deleted. ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  busy.add(checking).add(aside)
  try { await judgeAndForget() } finally { busy.delete(checking); busy.delete(aside) }
  await rm(join(aside, '.git'), { force: true }).catch(() => {})
  deleteLater(aside)
}

/** With Git's entry, that is unlocked for as long as the folder is at its own path, and locked again when it cannot go there. */
const putBack = async (aside: string, path: string, entry: string | null): Promise<void> => {
  if (entry) await unlock(entry)
  try {
    // A rename over an empty folder succeeds, and that folder is not ours.
    if (existsSync(path)) throw new Error('Something else stands there now.')
    renameSync(aside, path)
  } catch (error) {
    if (entry && !existsSync(join(entry, 'locked'))) try { lock(entry) } catch { /* Its own reason is the one to say. */ }
    throw error
  }
}

/** The folders a removal is at work on right now: under our names, and nobody's to put back. */
const busy = new Set<string>()

/**
 * Where the folder of the worktree at `path` stands, when it is under one of
 * our names and holds what the person has: not looked at to the end, or judged
 * and refused by Git. One that only waits to be deleted is not that.
 */
export const setAsideOf = async (path: string): Promise<string | null> => {
  const home = dirname(path)
  for (const name of await readdir(home).catch(() => [])) {
    const [, stage, own] = ASIDE.exec(name) ?? [], folder = join(home, name)
    if (own !== basename(path) || busy.has(folder) || !await lstat(folder).then(info => info.isDirectory(), () => false)) continue
    if (stage === 'checking') return folder
    const file = join(folder, '.git'), entry = await readFile(file, 'utf8').then(text => gitLink(file, text), () => null)
    if (entry && await isWhole(entry).catch(() => true)) return folder
  }
  return null
}

/** Puts it back under its own path where that is free by now. Throws while it is not. One that is there gets the branch it still misses. */
export const putBackAside = async (path: string): Promise<void> => {
  const folder = await setAsideOf(path)
  if (!folder) return branchBack(path)
  const why = await settle(folder, path, ASIDE.exec(basename(folder))![1] === 'removing').then(() => 'It is not the folder Git has there.', (error: unknown) => error)
  const still = await setAsideOf(path)
  if (still) throw new WorktreeAsideError(path, still, why)
}

/** The looks at worktrees under way, and the end of the last of them. */
let looks = 0, looked: Promise<void> = Promise.resolve(), lookedAll = (): void => {}
/**
 * For a look at a worktree: the deletions stand still until it is over. A
 * worktree has tens of thousands of files, and a look that waits for the disk
 * behind them runs out of time.
 */
export const whileLooking = async <T>(work: () => Promise<T>): Promise<T> => {
  if (!looks++) looked = new Promise(resolve => { lookedAll = resolve })
  try { return await work() } finally { if (!--looks) lookedAll() }
}
const nobodyLooks = async (): Promise<void> => { while (looks) await looked }

/** A folder as it was found, to tell later whether it still stands there. */
interface Found { readonly path: string; readonly dev: number; readonly ino: number }
const folderAt = (path: string): Found | null => {
  const info = lstatSync(path, { throwIfNoEntry: false })
  return info?.isDirectory() ? { path, dev: info.dev, ino: info.ino } : null
}
const assertSame = (...folders: readonly Found[]): void => {
  for (const { path, dev, ino } of folders) {
    const now = folderAt(path)
    if (now?.dev !== dev || now.ino !== ino) throw new Error(`Something else stands at ${path} now.`)
  }
}

/** Two at a time leave threads for whatever else the desk reads. */
const FILES_AT_ONCE = 2
/**
 * Everything in `folder`, file by file, so that it can stand still anywhere.
 *
 * A program the desk does not know may still work in there, and put a link in
 * the place of a folder at any moment. So no folder is gone into by a name that
 * anybody else knows: it is first moved to a random one, directly in `aside`,
 * and only then is it looked at, whether it is a folder and on the same disk.
 * That leaves two folders on the way to any file, and both are looked at again
 * before every step, however long it stood still. What is no folder goes by its
 * last name alone, which never follows a link.
 */
const empty = async (folder: Found, aside: Found): Promise<void> => {
  const ready = async (): Promise<void> => { await nobodyLooks(); assertSame(aside, folder) }
  await ready()
  const files: string[] = []
  for (const entry of await readdir(folder.path, { withFileTypes: true })) {
    const path = join(folder.path, entry.name)
    if (!entry.isDirectory()) { files.push(path); continue }
    const own = join(aside.path, randomBytes(16).toString('hex'))
    await ready()
    try {
      await rename(path, own)
      const inner = folderAt(own)
      if (!inner) files.push(own)
      else if (inner.dev !== aside.dev) { assertSame(aside, folder); await rename(own, path) }
      else { await empty(inner, aside); assertSame(aside); await rmdir(own) }
    } catch { /* It stays, and the rest goes. */ }
  }
  const next = async (): Promise<void> => {
    for (let file; (file = files.pop()) !== undefined;) { await ready(); await unlink(file).catch(() => {}) }
  }
  await Promise.all(Array.from({ length: FILES_AT_ONCE }, next))
}

let deletions: Promise<void> = Promise.resolve(), notes: Promise<void> = Promise.resolve()
let waiting = 0
/** One folder at a time, so that a batch leaves the disk to the person. What fails is tried again at the next start. */
const deleteLater = (path: string): void => {
  // As it is now: its turn may come a whole batch later.
  const aside = folderAt(path)
  if (!aside) return
  waiting++
  deletions = deletions.then(async () => {
    assertSame(aside)
    // First what leads to Git's entry: a folder of ours without it is one whose removal is through.
    await rm(join(path, '.git'), { force: true })
    // Something can be put in there meanwhile, by the program or by the system.
    for (let left = 3; left; left--) {
      await empty(aside, aside).catch(() => {})
      if (await rmdir(path).then(() => true, () => false)) return
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }).catch(() => {}).finally(() => { waiting-- })
}
/** Folders already removed whose files are still being deleted. */
export const removalsWaiting = (): number => waiting
export const removalsSettled = async (): Promise<void> => { await notes; await deletions }

/** What a folder set aside is: its removal is through, it is to be put back, or it cannot be told and stays. */
const settle = async (aside: string, path: string, judged: boolean): Promise<'removed' | 'restored' | null> => {
  if (!judged) return settleUnjudged(aside, path)
  const file = join(aside, '.git')
  if (!await present(file)) return 'removed'
  const entry = gitLink(file, await readFile(file, 'utf8')), entries = dirname(entry)
  if (basename(entries) !== 'worktrees') return null
  if (!await present(entry)) return await present(dirname(entries)) ? 'removed' : null // Without its project, nothing says so.
  if (!await isWhole(entry)) {
    await rm(entry, { recursive: true, force: true })
    return 'removed'
  }
  const back = join(entry, 'gitdir'), named = dirname(gitLink(back, await readFile(back, 'utf8')))
  if (!samePath(named, path) && !samePath(named, aside)) return null
  await takeBranchBack({ folder: aside, entry }, true)
  await putBack(aside, path, entry)
  if (!samePath(named, path)) writeFileSync(back, `${join(path, '.git')}\n`)
  return 'restored'
}

/** Nobody had finished looking at it, so it goes back to its own path, with its entry or without. Never deleted. */
const settleUnjudged = async (aside: string, path: string): Promise<'restored' | null> => {
  const file = join(aside, '.git')
  const link = await readFile(file, 'utf8').then(text => gitLink(file, text), () => null)
  const entry = link && basename(dirname(link)) === 'worktrees' ? link : null
  if (entry) await takeBranchBack({ folder: aside, entry }, true)
  await putBack(aside, path, entry && await present(entry) ? entry : null)
  if (!entry || !await isWhole(entry)) return null
  const back = join(entry, 'gitdir')
  // Git may have written the folder's other name down.
  if (samePath(dirname(gitLink(back, await readFile(back, 'utf8'))), aside)) writeFileSync(back, `${join(path, '.git')}\n`)
  return 'restored'
}

/**
 * Finishes at start what was cut off: only names of ours, directly in our own
 * worktrees folder, never a link. The deletions go on after it answers, and so
 * does the look for a branch that is still lent, at every worktree there is.
 */
export const finishRemovals = async (stateDir: string): Promise<{ readonly removed: readonly string[]; readonly restored: readonly string[] }> => {
  const done = { removed: [] as string[], restored: [] as string[] }, there: string[] = []
  const root = await realpath(join(stateDir, 'worktrees')).catch(() => null)
  if (root === null) return done
  for (const home of await readdir(root, { withFileTypes: true })) {
    if (!home.isDirectory()) continue
    for (const found of await readdir(join(root, home.name), { withFileTypes: true }).catch(() => [])) {
      const [, stage, name] = ASIDE.exec(found.name) ?? []
      if (!found.isDirectory()) continue
      if (!name) { there.push(join(root, home.name, found.name)); continue }
      const aside = join(root, home.name, found.name), path = join(root, home.name, name)
      const state = await settle(aside, path, stage === 'removing').catch(() => null)
      // One put back since then, by Undo, stands at the old path again and is not what went.
      if (state === 'restored' || state === 'removed' && !await present(path).catch(() => true)) done[state].push(path)
      if (state === 'removed') deleteLater(aside)
    }
  }
  notes = notes.then(async () => { for (const path of there) await branchBack(path) })
  return done
}
