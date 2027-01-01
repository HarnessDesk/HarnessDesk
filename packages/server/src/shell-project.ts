import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, parse, relative, sep } from 'node:path'
import { promisify } from 'node:util'

import { HARDENED_GIT_CONFIG } from './git-hardening.js'
import type { ShellProjectIdentity } from './state.js'
import { samePath, shellCheckoutIdentity } from './worktree.js'

const run = promisify(execFile)

/** Identity probes use the named folder, never an ambient Git directory or worktree. */
const git = async (cwd: string, args: readonly string[]): Promise<string> => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  const { stdout } = await run('git', ['-C', cwd, ...HARDENED_GIT_CONFIG, ...args], {
    env: { ...env, GIT_OPTIONAL_LOCKS: '0' }, timeout: 20_000, maxBuffer: 1024 * 1024,
  })
  return stdout
}

const contains = (root: string, folder: string): boolean => {
  const path = relative(root, folder)
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path))
}

const assertBoundary = async (root: string): Promise<void> => {
  if (samePath(root, parse(root).root) || samePath(root, await realpath(homedir()))) {
    throw new Error('The filesystem root or home directory cannot be a shell boundary. Open a project folder instead.')
  }
}

/**
 * The main checkout as Git lists it. Null where there is none to name: a bare repository, or one whose Git folder is kept
 * elsewhere and does not say for which folder. A submodule's says so.
 */
const listedMain = async (folder: string, gitCommonDir: string): Promise<string | null> => {
  const [first, ...rest] = (await git(folder, ['worktree', 'list', '--porcelain', '-z'])).split('\0\0')[0]!.split('\0')
  if (!first?.startsWith('worktree ')) throw new Error('The project checkout has no main working tree.')
  const listed = first.slice('worktree '.length)
  if (rest.includes('bare')) return null
  if (!samePath(await realpath(listed).catch(() => listed), gitCommonDir)) return listed
  return await git(folder, ['config', '--get', 'core.worktree']).then(() => listed, () => null)
}

/** Captured by an explicit workspace open or Team start and persisted in the host's state directory. */
export const captureShellProject = async (opened: string): Promise<ShellProjectIdentity> => {
  await assertBoundary(opened)
  const checkout = await shellCheckoutIdentity(opened)
  if (!checkout) return { project: opened, checkoutRoot: opened, gitCommonDir: null }
  await assertBoundary(checkout.checkoutRoot)
  if (!contains(checkout.checkoutRoot, opened)) throw new Error('The project checkout changed its root. Open the actual project folder before running shell commands.')
  let project = checkout.checkoutRoot
  // A worktree of a repository that has no main checkout, or keeps none on record, is a project of its own.
  const listed = samePath(checkout.gitDir, checkout.gitCommonDir) ? null : await listedMain(opened, checkout.gitCommonDir)
  if (listed !== null) {
    project = await realpath(listed)
    await assertBoundary(project)
    let main = await shellCheckoutIdentity(project)
    if (main && !samePath(main.checkoutRoot, project)) {
      /* Git lists a submodule's main checkout by its git directory, which names
         the folder through its own `core.worktree`. The folder is not taken on
         that word: it is asked again from inside, and must itself be a checkout
         of this repository, with its own `.git` agreeing, as for any other
         project. Asked only of the git directory, the common directory would
         always match, since it is that directory. */
      project = main.checkoutRoot
      await assertBoundary(project)
      main = await shellCheckoutIdentity(project)
    }
    if (!main || !samePath(main.checkoutRoot, project) || !samePath(main.gitCommonDir, checkout.gitCommonDir) ||
      !samePath(main.gitDir, checkout.gitCommonDir)) {
      throw new Error('The project checkout changed its repository. Open the actual project folder before running shell commands.')
    }
  }
  return { project, checkoutRoot: checkout.checkoutRoot, gitCommonDir: checkout.gitCommonDir }
}

/** Older or malformed state cannot mint an identity at shell invocation time. */
export const isShellProjectIdentity = (value: unknown): value is ShellProjectIdentity => {
  if (!value || typeof value !== 'object') return false
  const identity = value as Partial<ShellProjectIdentity>
  return typeof identity.project === 'string' && isAbsolute(identity.project) &&
    typeof identity.checkoutRoot === 'string' && isAbsolute(identity.checkoutRoot) &&
    (identity.gitCommonDir === null || typeof identity.gitCommonDir === 'string' && isAbsolute(identity.gitCommonDir))
}

/**
 * What a saved project is now: itself where nothing changed, null where it is another. One that was opened without Git and
 * has been given its own since, as `git init` does, is that project still; Git that lies outside the folder, or answers
 * for more than it, is `'git'`: only the person can say that it is.
 */
export const shellProjectNow = async (opened: string, identity: ShellProjectIdentity): Promise<ShellProjectIdentity | 'git' | null> => {
  try {
    await assertBoundary(opened)
    await assertBoundary(identity.project)
    await assertBoundary(identity.checkoutRoot)
    if (!samePath(await realpath(opened), opened) || !samePath(await realpath(identity.project), identity.project)) return null
    const live = await shellCheckoutIdentity(opened)
    if (identity.gitCommonDir === null) {
      if (!samePath(identity.project, opened) || !samePath(identity.checkoutRoot, opened)) return null
      if (live === null) return identity
      return samePath(live.checkoutRoot, opened) && samePath(live.gitDir, live.gitCommonDir) && contains(opened, live.gitCommonDir)
        ? { ...identity, gitCommonDir: live.gitCommonDir } : 'git'
    }
    if (!live || !samePath(live.checkoutRoot, identity.checkoutRoot) || !samePath(live.gitCommonDir, identity.gitCommonDir)) return null
    const main = await shellCheckoutIdentity(identity.project)
    return main !== null && samePath(main.checkoutRoot, identity.project) && samePath(main.gitCommonDir, identity.gitCommonDir) &&
      (samePath(main.gitDir, identity.gitCommonDir) || samePath(identity.project, identity.checkoutRoot) && await listedMain(opened, identity.gitCommonDir) === null) ? identity : null
  } catch {
    return null
  }
}
