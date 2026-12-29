import { execFile } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { HARDENED_GIT_CONFIG } from './git-hardening.js'
import { gitSaid } from './git-reason.js'
import { readdir, readFile } from './plain-fs.js'

/*
 * The one deletion of a branch, for the archive, the list of session branches
 * and a wrapped Team alike, and what keeps a branch from it.
 *
 * `git branch -d` refuses a branch that is checked out, and one that a rebase
 * or a bisect has to come back to. `git worktree list` names only the first:
 * a worktree in the middle of either reads as on no branch. So this looks
 * where Git does, in the folder Git keeps for each worktree. They are plain
 * files, which costs no start of Git and can be done right before a branch goes.
 */

/** A worktree that needs a branch: `doing` says what it is in the middle of, null when it simply has it checked out. */
export interface BranchHold { readonly path: string; readonly doing: 'rebase' | 'bisect' | null }

const run = promisify(execFile)
const HEADS = 'refs/heads/'
const absent = (error: NodeJS.ErrnoException): boolean => error.code === 'ENOENT' || error.code === 'ENOTDIR'
const textAt = (path: string): Promise<string> => readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
  if (absent(error)) return ''
  throw error
})

/** Every branch a worktree of the repository needs. `common` is the repository's own Git folder. Throws where that cannot be read. */
export const branchHolds = async (common: string): Promise<ReadonlyMap<string, BranchHold>> => {
  const linked = await readdir(join(common, 'worktrees')).catch((error: NodeJS.ErrnoException) => {
    if (absent(error)) return [] as string[]
    throw error
  })
  const holds = new Map<string, BranchHold>()
  await Promise.all([common, ...linked.map(name => join(common, 'worktrees', name))].map(async entry => {
    const read = (name: string): Promise<string> => textAt(join(entry, name))
    const [head, gitdir, merging, applying, updating, bisecting] = await Promise.all([read('HEAD'), read('gitdir'),
      read('rebase-merge/head-name'), read('rebase-apply/head-name'), read('rebase-merge/update-refs'), read('BISECT_START')])
    const path = dirname(entry === common ? common : resolve(entry, gitdir.trimEnd() || '.'))
    const hold = (ref: string, doing: BranchHold['doing']): void => {
      const name = ref.trim().replace(HEADS, '')
      // What it is in the middle of says more than that it is checked out.
      if (name && (doing || !holds.has(name))) holds.set(name, { path, doing })
    }
    const on = /^ref: (refs\/heads\/.+)$/m.exec(head)?.[1]
    if (on) hold(on, null)
    // The branch it goes back to, and those it moves along, each with two commits under it.
    for (const ref of [merging, applying, ...updating.split('\n')]) if (ref.startsWith(HEADS)) hold(ref, 'rebase')
    hold(bisecting, 'bisect')
  }))
  return holds
}

/** Why a branch is needed where it is, as the end of a sentence about it. */
export const heldWords = ({ path, doing }: BranchHold): string => doing ? `is in the middle of a ${doing} in ${path}` : `is checked out in ${path}`

/**
 * Deletes one branch, only while it points at `tip` and no worktree needs it.
 * An alias stays: it is another name for a branch, and deleting it would say
 * nothing about the branch it stands for. `commandsOff` is `gitCommandsOff`'s answer.
 */
export const dropBranch = async (main: string, common: string, { name, tip }: { readonly name: string; readonly tip: string }, commandsOff: readonly string[]): Promise<void> => {
  const hold = (await branchHolds(common)).get(name)
  if (hold) throw new Error(`${name} ${heldWords(hold)}, so it stays.`)
  if ((await textAt(join(common, HEADS, name))).startsWith('ref: ')) throw new Error(`${name} is another name for a branch, so it stays.`)
  const git = (...args: readonly string[]) => run('git', ['-C', main, ...HARDENED_GIT_CONFIG, ...args], { timeout: 30_000 })
  await git(...commandsOff, 'update-ref', '--no-deref', '-d', HEADS + name, tip).catch((error: unknown) => {
    throw new Error(`Git would not delete ${name}. ${gitSaid(error)}`)
  })
  // What `git branch -d` also drops: the branch's upstream and merge settings. Most have none.
  const settings = await textAt(join(common, 'config')).catch(() => name)
  if (settings.includes(name.replace(/["\\]/g, '\\$&'))) await git('config', '--remove-section', `branch.${name}`).catch(() => {})
}
