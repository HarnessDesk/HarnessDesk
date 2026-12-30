import { execFile, spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { HARDENED_GIT_CONFIG } from './git-hardening.js'
import { gitSaid } from './git-reason.js'
import { readdir, readFile } from './plain-fs.js'
import { branchHistory, type RefAt } from './worktree-written.js'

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

/** What it was decided on that a branch may go. The deletion holds only while all of it is still so. */
export interface BranchGrounds {
  readonly name: string
  /** The commit it was looked at with. */
  readonly tip: string
  /** The refs that have its work, each at the commit that was compared. Empty where a person deletes it whatever has it. */
  readonly on: readonly RefAt[]
  /** The commits its own history named when that was compared. Null where nobody asked about it. */
  readonly history: ReadonlySet<string> | null
}

/**
 * One change of refs that is all or nothing. `check` runs while Git holds the
 * lock of every ref in it, when nobody's Git can move one or write its history;
 * where it throws, nothing is changed. A Git left alone changes nothing either.
 */
const inOneChange = async (args: readonly string[], commands: readonly string[], check: () => Promise<void>): Promise<void> => {
  const child = spawn('git', args, { stdio: 'pipe', timeout: 30_000 })
  let stdout = '', stderr = '', refused: unknown = null
  child.stdin.on('error', () => {}) // How it ended says more.
  child.stderr.setEncoding('utf8').on('data', (text: string) => { stderr += text })
  const ended = new Promise<unknown>(resolve => {
    child.once('error', resolve)
    child.once('close', code => resolve(code === 0 ? null : Object.assign(new Error('Git stopped without a reason.'), { stderr, killed: child.killed })))
  })
  const prepared = new Promise<boolean>(resolve => {
    child.stdout.setEncoding('utf8').on('data', (text: string) => { stdout += text; if (/^prepare: ok$/m.test(stdout)) resolve(true) })
    void ended.then(() => resolve(false))
  })
  child.stdin.write(['start', ...commands, 'prepare', ''].join('\n'))
  if (await prepared) await check().then(() => child.stdin.end('commit\n'), (error: unknown) => { refused = error; child.stdin.end('abort\n') })
  const failed = await ended
  if (refused ?? failed) throw refused ?? failed
}

/**
 * Deletes one branch, only while everything it was decided on is still so: it
 * points at `tip`, every ref in `on` is where it was, its own history names
 * nothing new, and no worktree needs it. An alias stays: it is another name for
 * a branch, and deleting it would say nothing about the branch it stands for.
 * Whoever is refused looks again: here is only what is so no more, not what is.
 * `commandsOff` is `gitCommandsOff`'s answer.
 */
export const dropBranch = async (main: string, common: string, { name, tip, on, history }: BranchGrounds, commandsOff: readonly string[]): Promise<void> => {
  const git = ['-C', main, ...HARDENED_GIT_CONFIG]
  let stays = ''
  await inOneChange([...git, ...commandsOff, 'update-ref', '--stdin'], [
    ...on.map(({ ref, at }) => `verify ${ref} ${at}`), 'option no-deref', `delete ${HEADS}${name} ${tip}`,
  ], async () => {
    const hold = (await branchHolds(common)).get(name)
    if (hold) stays = heldWords(hold)
    else if ((await textAt(join(common, HEADS, name))).startsWith('ref: ')) stays = 'is another name for a branch'
    else if (history && [...await branchHistory(common, name)].some(id => !history.has(id))) stays = 'has moved since it was looked at'
    if (stays) throw new Error(`${name} ${stays}, so it stays.`)
  }).catch((error: unknown) => {
    throw stays ? error : new Error(`Git would not delete ${name}. ${gitSaid(error)}`)
  })
  // What `git branch -d` also drops: the branch's upstream and merge settings. Most have none.
  const settings = await textAt(join(common, 'config')).catch(() => name)
  if (settings.includes(name.replace(/["\\]/g, '\\$&'))) await run('git', [...git, 'config', '--remove-section', `branch.${name}`], { timeout: 30_000 }).catch(() => {})
}
