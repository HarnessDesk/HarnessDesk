import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'

import { automaticMutationConfig } from './git-hardening.js'
import { gitSaid } from './git-reason.js'
import { samePath } from './path-identity.js'
import { existsSync, lstat, readdir, readFile, realpath, renameSync, rm, rmSync, writeFileSync } from './plain-fs.js'
import { CHECKOUT_TIMEOUT_MS, gitLink, worktreeEntryOf } from './worktree-entry.js'

/**
 * The one way a worktree of ours is removed.
 *
 * Deleting its files can take minutes and can be cut off anywhere. So the
 * folder is first renamed, in one step, to a name of ours beside it: from then
 * on nothing is half there. Git then drops its entry, which it does for a
 * folder that is not there, and the person has their answer. The files are
 * deleted afterwards, without a limit. What is cut off in between is finished
 * at the next start (`finishRemovals`).
 *
 * No Git command runs inside the renamed folder: some versions of Git write
 * the folder they are run in into an entry they have not looked at for a day.
 */

const run = promisify(execFile)

/** `.hd-removing-<random>-<the folder's own name>`. No worktree of ours starts with a dot (`slugify`). */
const ASIDE = /^\.hd-removing-[0-9a-f]{16}-(.+)$/
export const isSetAside = (name: string): boolean => ASIDE.test(name)

/** In Git's entry: a removal has begun, so files that are missing now need not be the person's own deletions. */
export const REMOVING = 'harnessdesk-removing'

const present = (path: string): Promise<boolean> => lstat(path).then(() => true, error => {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
  throw error
})

/** Git takes its entry apart file by file. One with these three is still a worktree. */
const isWhole = async (entry: string): Promise<boolean> =>
  (await Promise.all(['gitdir', 'HEAD', 'commondir'].map(name => present(join(entry, name))))).every(Boolean)

/**
 * Prepares the removal of the worktree at `path`, a canonical path in our own
 * folder, and answers with what does it. All that asks Git comes here, before
 * the caller checks what the folder holds and whose it is. `ready` is the last
 * check, with nothing between it and the rename. `locked` is for a checkout we
 * locked ourselves.
 */
export const prepareRemoval = async (main: string, path: string, locked = false): Promise<(ready?: () => void) => Promise<void>> => {
  const { entry } = await worktreeEntryOf(path)
  const args = ['worktree', 'remove', '--force', ...(locked ? ['--force'] : []), path]
  const command = ['-C', main, ...await automaticMutationConfig(main, args), ...args]
  return ready => removePrepared({ path, entry, command, locked, ready })
}

const removePrepared = async ({ path, entry, command, locked, ready }: {
  readonly path: string; readonly entry: string; readonly command: readonly string[]; readonly locked: boolean; readonly ready?: (() => void) | undefined
}): Promise<void> => {
  if (!locked && existsSync(join(entry, 'locked'))) throw new Error(`Git has the worktree at ${path} locked, so nothing was deleted. Unlock it first.`)
  const aside = join(dirname(path), `.hd-removing-${randomBytes(8).toString('hex')}-${basename(path)}`)
  ready?.()
  try {
    writeFileSync(join(entry, REMOVING), '')
    renameSync(path, aside)
  } catch (error) {
    rmSync(join(entry, REMOVING), { force: true })
    throw new Error(`The worktree at ${path} could not be moved aside, so nothing was deleted. ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  try {
    await run('git', command, { timeout: CHECKOUT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 })
  } catch (error) {
    // Cut off with the entry already in pieces, there is no worktree to go back to.
    if (await isWhole(entry)) {
      try { putBack(aside, path, entry) } catch {
        throw new Error(`Git would not remove the worktree at ${path}, and its folder could not be put back. Its files are in ${aside}. ${gitSaid(error)}`, { cause: error })
      }
      throw new Error(`Git would not remove the worktree at ${path}, so it was put back. ${gitSaid(error)}`, { cause: error })
    }
    await rm(entry, { recursive: true, force: true })
  }
  await rm(join(aside, '.git'), { force: true }).catch(() => {})
  deleteLater(aside)
}

const putBack = (aside: string, path: string, entry: string): void => {
  // A rename over an empty folder succeeds, and that folder is not ours.
  if (existsSync(path)) throw new Error('Something else stands there now.')
  renameSync(aside, path)
  rmSync(join(entry, REMOVING), { force: true })
}

let deletions: Promise<void> = Promise.resolve()
let waiting = 0
/** One folder at a time, so that a batch leaves the disk to the person. What fails is tried again at the next start. */
const deleteLater = (aside: string): void => {
  waiting++
  deletions = deletions.then(async () => {
    // First what leads to Git's entry: a folder of ours without it is one whose removal is through.
    await rm(join(aside, '.git'), { force: true })
    await rm(aside, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }).catch(() => {}).finally(() => { waiting-- })
}
/** Folders already removed whose files are still being deleted. */
export const removalsWaiting = (): number => waiting
export const removalsSettled = (): Promise<void> => deletions

/** What a folder set aside is: its removal is through, it is to be put back, or it cannot be told and stays. */
const settle = async (aside: string, path: string): Promise<'removed' | 'restored' | null> => {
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
  putBack(aside, path, entry)
  if (!samePath(named, path)) writeFileSync(back, `${join(path, '.git')}\n`)
  return 'restored'
}

/**
 * Finishes at start what was cut off: only names of ours, directly in our own
 * worktrees folder, never a link. The deletions go on after it answers.
 */
export const finishRemovals = async (stateDir: string): Promise<{ readonly removed: readonly string[]; readonly restored: readonly string[] }> => {
  const done = { removed: [] as string[], restored: [] as string[] }
  const root = await realpath(join(stateDir, 'worktrees')).catch(() => null)
  if (root === null) return done
  for (const home of await readdir(root, { withFileTypes: true })) {
    if (!home.isDirectory()) continue
    for (const found of await readdir(join(root, home.name), { withFileTypes: true }).catch(() => [])) {
      const name = ASIDE.exec(found.name)?.[1]
      if (!name || !found.isDirectory()) continue
      const aside = join(root, home.name, found.name), path = join(root, home.name, name)
      const state = await settle(aside, path).catch(() => null)
      // One put back since then, by Undo, stands at the old path again and is not what went.
      if (state === 'restored' || state === 'removed' && !await present(path).catch(() => true)) done[state].push(path)
      if (state === 'removed') deleteLater(aside)
    }
  }
  return done
}
