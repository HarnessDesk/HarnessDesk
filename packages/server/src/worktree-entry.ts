import { basename, dirname, join, resolve } from 'node:path'

import { samePath } from './path-identity.js'
import { lstat, readFile, realpath } from './plain-fs.js'

/** A tree write has its own bound; ordinary Git reads keep their 30 s limit. */
export const CHECKOUT_TIMEOUT_MS = 3 * 60_000

/** A worktree by its two halves: the folder with its files, wherever that stands now, and Git's own entry for it. */
export interface Checkout {
  readonly folder: string
  readonly entry: string
}

/** Which commits only a worktree names cannot be told, so it stays. `reason` is the end of "because …". */
export class HistoryUnread extends Error {
  constructor(readonly reason: string) { super(`The worktree stays, because ${reason}.`) }
}

/** What a `.git` file or an entry's `gitdir` file leads to. */
export const gitLink = (file: string, text: string): string => resolve(dirname(file), text.replace(/^gitdir: /, '').replace(/\r?\n$/, ''))

/** Git's own entry for the worktree in a folder. Throws unless the folder and the entry each lead to the other. */
export const worktreeEntryOf = async (path: string): Promise<Checkout> => {
  const target = async (file: string) => realpath(gitLink(file, await readFile(file, 'utf8')))
  const folder = await realpath(path), file = join(folder, '.git')
  // `resolve` drops a trailing separator, which would make lstat follow the link.
  if ((await lstat(resolve(path))).isSymbolicLink() || !(await lstat(file)).isFile()) throw new Error(`${path} is not a worktree’s own folder.`)
  const entry = await target(file)
  if (basename(dirname(entry)) !== 'worktrees' || !samePath(await target(join(entry, 'gitdir')), file)) throw new Error(`${path} is not the worktree Git has there.`)
  return { folder, entry }
}
