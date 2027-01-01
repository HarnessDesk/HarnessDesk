import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import type { Stats } from 'node:fs'
import { appendFile, copyFile, mkdir, mkdtemp } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

import { repoKey, type GitWorktreeInventory, type HostParams, type HostResult, type PartlyInGit, type RepoInfo, type Worktree, type WorktreeChanges, type WorktreeCommit, type WorktreeMergeBack, type WorktreeMergeSeen, type WorktreeMergeState } from '@harnessdesk/protocol'

import { defaultStateDir } from './state.js'
import { assertAbsolute } from './workspace.js'

import { parsePorcelain } from './porcelain.js'
import { branchHolds, dropBranch, heldWords, type BranchGrounds } from './branch-removal.js'
import { gitCommandsOff, HARDENED_GIT_CONFIG } from './git-hardening.js'
import { assertEditsLeaveRoom, assertIgnoredFilesPreserved } from './git-ignored.js'
import { automaticCheckout, GitWarning, readCheckout, readGit, type CheckoutReader } from './git-read.js'
import { commitsLeft, commonDir } from './git-ops.js'
import { withGitMutation } from './git-mutation.js'
import { gitReason, gitSaid } from './git-reason.js'
import { mergeBack, mergeBase, mergeOpens, mergeState, type ShownCommit } from './merge-back.js'
import { pathWithin, samePath, worktreePathKey } from './path-identity.js'
import { access, existsSync, lstat, lstatSync, readdir, readFile, readFileSync, realpath, realpathNativeSync, rm, rmdir, stat } from './plain-fs.js'
import { CHECKOUT_TIMEOUT_MS, gitLink, HistoryUnread, MARK, markIn, worktreeEntryOf, type Checkout } from './worktree-entry.js'
import { finishAside, WorktreeStaysAway } from './worktree-gone.js'
import { cutOffContents, shownAt, worktreeContents, WorktreeHeldError, worktreeLook, whyKept, type WorktreeContents, type WorktreeLook } from './worktree-contents.js'
import { worstFirst } from './worktree-output.js'
import { prepareRemoval, WorktreeAsideError } from './worktree-removal.js'
import { looseCommit, noteWritten, partlyInGit, saidCommits, shortCommit, unnamedCommits, branchHistories, type RefAt } from './worktree-written.js'

export { samePath } from './path-identity.js'

/**
 * Git worktrees, one per conversation that asks for one.
 *
 * A worktree gives a conversation its own checkout on its own branch, so two
 * agents editing the same path do not see each other's half-finished work.
 * They live outside the repository — under HarnessDesk's own directory, keyed
 * by the repository — so the agent never finds a nest of sibling checkouts
 * inside its project, and so deleting a worktree cannot touch the main one.
 *
 * The one hard rule: **uncommitted work is never silently destroyed.**
 * Removing a worktree with changes in it is refused with the list of what
 * would be lost; the caller must say `force`, and the interface names the
 * files before it does. The branch is never deleted here at all — a branch is
 * cheap to keep and expensive to lose, and `git branch -d` is one command
 * away for a person who has decided.
 */

const run = promisify(execFile)

interface CheckoutIdentity {
  readonly checkoutRoot: string
  readonly gitCommonDir: string
  readonly gitDir: string
}

/** Live metadata is evidence of an unchanged identity, never new shell authority. */
export const shellCheckoutIdentity = async (folder: string): Promise<CheckoutIdentity | null> => {
  try {
    const flags = ['--git-common-dir', '--git-dir', '--show-toplevel']
    const revParse = async (asked: readonly string[]) => (await run('git', ['-C', folder, ...HARDENED_GIT_CONFIG,
      'rev-parse', '--path-format=absolute', ...asked,
    ], {
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_OPTIONAL_LOCKS: '0' },
      timeout: 20_000, maxBuffer: 1024 * 1024,
    })).stdout.replace(/\n$/, '')
    // rev-parse has no NUL path mode: it ends each answer with a newline. One
    // call answers all three exactly when no path holds a newline, which is
    // exactly when it prints three lines. Otherwise read each payload
    // separately and remove only Git's final newline, preserving whitespace
    // inside the path. This runs on every project lookup, so it is one
    // process rather than three.
    const together = (await revParse(flags)).split('\n')
    const [common, dir, top] = together.length === flags.length
      ? together
      : await Promise.all(flags.map((flag) => revParse([flag])))
    if (!common || !dir || !top) return null
    const [gitCommonDir, gitDir, checkoutRoot] = await Promise.all([realpath(common), realpath(dir), realpath(top)])
    return { gitCommonDir, gitDir, checkoutRoot }
  } catch {
    return null
  }
}

export class WorktreeDirtyError extends Error {
  constructor(
    readonly path: string,
    readonly changes: WorktreeChanges,
  ) {
    super(
      `${path} has ${describeChanges(changes)}. Commit or stash them, or remove the worktree with force to discard them.`,
    )
    this.name = 'WorktreeDirtyError'
  }
}

/**
 * Git has these files, but not all that is in them, and calls them clean, so
 * there is nothing to commit or stash. The code makes the window look again and
 * ask with their names.
 */
export class WorktreePartlyInGitError extends Error {
  readonly wireCode = 'worktreeChanged'
  constructor(readonly files: readonly string[]) {
    super(`Git has ${named(files)}, but not all that is in ${files.length === 1 ? 'it' : 'them'}, so nothing was deleted.`)
    this.name = 'WorktreePartlyInGitError'
  }
}

/** Asked again and not refused: nothing moved, and the question is read anew. */
class NotAsShownError extends Error {
  readonly wireCode = 'worktreeChanged'
  constructor(message = 'The worktree changed, so nothing moved. Review it again before bringing it back.') { super(message) }
}

/**
 * How many ignored entries travel on the wire. The count beside them is the
 * whole truth; this is what a dialog can read without becoming a listing.
 */
const SHOWN_IGNORED = 40

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`

const describeChanges = (changes: WorktreeChanges): string => {
  const parts: string[] = []
  if (changes.modified > 0) parts.push(plural(changes.modified, 'modified file'))
  if (changes.untracked > 0) parts.push(plural(changes.untracked, 'untracked file'))
  if (changes.unpushedCommits > 0) parts.push(plural(changes.unpushedCommits, 'unpushed commit'))
  return parts.join(', ') || 'no changes'
}

/**
 * Git the host runs on its own — reading a checkout, cutting a lane for a
 * conversation or a flow — with the hardened floor (`git-hardening.ts`): no
 * hook or filesystem monitor the repository configures runs here. A hook
 * path a repository sets (husky's is a tracked folder) is one an agent in
 * that checkout can edit, so running hooks on an operation nobody asked for
 * would run agent-written code as the host.
 */
const git = async (cwd: string, args: readonly string[], timeout = 30_000): Promise<string> => {
  const { stdout } = await readGit(cwd, args, {
    timeout,
    maxBuffer: 8 * 1024 * 1024,
  })
  return stdout
}

/**
 * Git for a verb the person triggered themselves — bringing a branch home —
 * which runs with their hooks, as their own git would: a post-checkout hook
 * is how a repository sets itself up after a switch, and the person chose
 * this switch. Only the filesystem monitor is off, as it is for every read.
 */
const personGit = async (cwd: string, args: readonly string[], timeout = 30_000): Promise<string> => {
  const { stdout } = await run('git', ['-C', cwd, '-c', 'core.fsmonitor=false', ...args], {
    timeout,
    maxBuffer: 8 * 1024 * 1024,
  })
  return stdout
}

/**
 * Paths compared here are canonical, because git reports real paths and the
 * caller may not — on macOS `/var` is a link to `/private/var`, and a
 * worktree must not be declared foreign for that.
 */
const canonical = async (path: string): Promise<string> => {
  try {
    return await realpath(path)
  } catch {
    return resolve(path)
  }
}

/** Resolve aliases in a checkout's parent while keeping the worktree entry itself distinct. */
export const worktreeEntryPath = async (path: string): Promise<string> => join(await canonical(dirname(path)), basename(path))

/**
 * Refuses a removal whose saved path is now a link. Following it would remove
 * whichever checkout it leads to, which another conversation may be using.
 * Only the last component counts: a link higher up (`/tmp` on macOS, a data
 * folder that was moved) still leads to the same checkout. Synchronous, so it
 * can run again with nothing between it and the removal; `target` is then the
 * folder the path resolved to when the removal was checked.
 */
export const assertWorktreeInPlace = (path: string, target?: string): void => {
  // `resolve` drops a trailing separator, which would make lstat follow the link.
  const entry = resolve(path)
  const found = lstatSync(entry, { throwIfNoEntry: false })
  if (found?.isSymbolicLink() || (found && target !== undefined && !samePath(realpathNativeSync(entry), target))) {
    throw new Error('This path no longer leads to the worktree’s own folder, so nothing was deleted. If a link stands there, delete the link and use Remove again in History’s worktree list.')
  }
  if (found) assertProjectInPlace(path)
}

/** Where the worktree at `path` says its project's Git folder is. Null without a worktree's `.git` file. */
const projectGitOf = (path: string): string | null => {
  const file = join(path, '.git')
  try {
    const entry = gitLink(file, readFileSync(file, 'utf8'))
    return basename(dirname(entry)) === 'worktrees' ? dirname(dirname(entry)) : null
  } catch { return null }
}

/**
 * What is not there any more of the project the worktree at `path` belongs to: its folder `root`, or only the Git
 * folder. Null while it is there, and while nobody can tell. No Git is run: it has nothing to say without its folder.
 */
export const goneProjectOf = (path: string, root: string): string | null => {
  const gone = (at: string): boolean => {
    try { return lstatSync(at, { throwIfNoEntry: false }) === undefined } catch { return false }
  }
  const git = projectGitOf(path)
  return git && gone(git) ? gone(root) ? root : git : null
}

/** A worktree whose project's Git folder is gone from where it was: Git cannot read or remove it until the two are joined again. */
const assertProjectInPlace = (path: string): void => {
  const git = projectGitOf(path)
  if (!git || existsSync(git)) return
  throw new Error(`Nothing was deleted, because the project folder was moved or is gone; if it was moved, running git worktree repair ${JSON.stringify(path)} in it joins them again.`)
}

/** The conversations a worktree's mark names, or null when it has no mark. A mark that cannot be read throws. */
export const worktreeMark = async (path: string): Promise<readonly string[] | null> => markIn((await worktreeEntryOf(path)).entry)

/** Adds conversations to a worktree's mark. */
export const markWorktree = async (path: string, names: readonly string[]): Promise<void> =>
  appendFile(join((await worktreeEntryOf(path)).entry, MARK), names.map(name => `${name}\n`).join(''))

/** Who asks for a worktree, for `assertOwnWorktree`. */
export interface WorktreeClaim {
  readonly root: string
  /** The conversation, as a mark names it. Bring back asks by path, so for whichever are recorded there. */
  readonly names: readonly string[]
  /** Another conversation is recorded at the same path: without a mark, nothing says whose the worktree is. */
  readonly contested?: boolean
  /** The project's Git folder, when it was asked for already. */
  readonly common?: string | null
}

/**
 * Refuses unless the folder at `path` is the worktree of the conversation that
 * asks. The folder and the repository's entry have to lead to each other, and
 * the entry's mark has to name the conversation. A worktree with no mark (made
 * before there were marks, or by the person) has to be the one Git named after
 * this folder, with no other conversation recorded there. Asked for nobody, an
 * empty mark counts by the same rule. `at` is where a removal has moved the
 * folder: its path leads nowhere then, and its entry is already known.
 */
export const assertOwnWorktree = async (path: string, { root, names, contested, common }: WorktreeClaim, at?: Checkout): Promise<void> => {
  const found = lstatSync(resolve(path), { throwIfNoEntry: false })
  if (!found && !at) return // Nothing there to mistake for it. The caller says what it finds.
  if (found && !found.isSymbolicLink()) assertProjectInPlace(path)
  const own = async (): Promise<boolean> => {
    const { folder, entry } = at ? { folder: resolve(path), entry: at.entry } : await worktreeEntryOf(path), mark = await markIn(entry)
    if (!samePath(dirname(entry), join((common ?? await commonDir(root))!, 'worktrees'))) return false
    if (mark?.length) return names.some(name => mark.includes(name))
    if (mark && names.length) return false // Made for a conversation that has not signed it: not known to be this one.
    return !contested && samePath(basename(entry), basename(folder))
  }
  if (await own().catch(() => false)) return
  throw new Error('HarnessDesk cannot confirm that this folder is this conversation’s worktree, so nothing was deleted. To remove a worktree, use Remove in History’s worktree list.')
}

/** Where a repository's worktrees go: outside it, under HarnessDesk's own directory. */
export const worktreeHome = async (repoRoot: string, stateDir: string): Promise<string> => {
  // The container exists before its path is canonicalised, or a first run
  // would name it through an unresolved link (`/var` for `/private/var`).
  await mkdir(join(stateDir, 'worktrees'), { recursive: true })
  return worktreeHomePath(repoRoot, stateDir)
}

/** The managed worktree container, without creating it; previews use this to predict future checkouts. */
export const worktreeHomePath = async (repoRoot: string, stateDir: string): Promise<string> => {
  const root = await canonical(repoRoot)
  const hash = createHash('sha256').update(root).digest('hex').slice(0, 10)
  return join(await canonical(join(stateDir, 'worktrees')), `${basename(root)}-${hash}`)
}

/** Where `create` would put a checkout of this name, predicted without creating anything. */
export const managedWorktreePath = async (repoPath: string, stateDir: string, name: string): Promise<string> => {
  const main = await repositoryRoot(repoPath)
  if (!main) throw new Error(`${repoPath} is not inside a git repository.`)
  return join(await worktreeHomePath(main, stateDir), slugify(name))
}

/**
 * The main checkout for any path inside a repository or one of its worktrees.
 * Only the root: the remote that `repositoryOf` names is not asked for.
 */
export const repositoryRoot = async (path: string): Promise<string | null> =>
  (await located(path, false))?.root ?? null

/**
 * Ask an admitted checkout whether it knows this path, without running Git in the candidate directory.
 *
 * With `container`, an entry counts only when it is the path itself or lives
 * inside that container: the worktree list is read from the repository's own
 * metadata, so an entry outside the desk's managed folder can name any
 * directory, and must not stand for everything beneath it.
 */
export async function hasRegisteredCheckout(root: string, path: string, signal: AbortSignal, container?: string): Promise<boolean> {
  const read = await readGit(root, ['worktree', 'list', '--porcelain', '-z'], { signal, killSignal: 'SIGKILL' }).catch(() => null)
  return read?.stdout.split('\0').some(field => {
    if (!field.startsWith('worktree ')) return false
    const entry = field.slice('worktree '.length)
    if (container === undefined) return pathWithin(entry, path)
    return samePath(entry, path) || (pathWithin(container, entry) && pathWithin(entry, path))
  }) ?? false
}

/**
 * Which repository a folder belongs to, and whether it is a linked worktree
 * of it — the two facts the session list groups and marks on.
 *
 * `--git-common-dir` is shared by every checkout of a repository and
 * `--git-dir` differs from it only inside a linked worktree, where git keeps
 * that worktree's own state under `<common>/worktrees/<name>`. So a subfolder
 * of the main tree comes back as the project rather than as a worktree, which
 * is the honest answer — it is the same working copy.
 *
 * The root is the working tree git names, never a path computed from the git
 * directory. From a linked checkout that means asking `git worktree list`,
 * whose first entry is always the main worktree; its answer for a submodule
 * is that submodule's git directory, so it is put back through
 * `--show-toplevel` to reach the folder someone actually works in.
 */
export const repositoryOf = (path: string): Promise<RepoInfo | null> => located(path, true)

const located = async (path: string, origin: boolean): Promise<RepoInfo | null> => {
  const checkout = await shellCheckoutIdentity(path)
  if (!checkout) return null
  const { gitCommonDir: common, gitDir: dir, checkoutRoot: here } = checkout
  if (samePath(dir, common)) {
    if (!await isMainCheckout(here, common, await asked(path, checkout))) return null
    return { root: here, worktree: false, ...(origin ? await originOf(path) : null) }
  }
  const main = await mainCheckoutOf(path, common)
  return main === null ? null : { root: main, worktree: true, ...(origin ? await originOf(path) : null) }
}

/**
 * The repository's identity, as `{ origin }` or nothing, so a repository with
 * no remote answers exactly as it always did.
 *
 * `remote get-url` rather than the config's own text: it applies the
 * `url.<base>.insteadOf` rewrites a person set up, so `gh:acme/widgets` and
 * `https://github.com/acme/widgets` are the repository git would reach, and
 * the same one. The answer is an identity (`repoKey`), not the URL — a remote
 * may carry a token, and nothing above this needs the address.
 */
const originOf = async (path: string): Promise<{ readonly origin: string } | null> => {
  try {
    const origin = repoKey((await git(path, ['remote', 'get-url', 'origin'])).trim())
    return origin === null ? null : { origin }
  } catch {
    // No remote called origin, or one git cannot read: this repository has no identity to share.
    return null
  }
}

/**
 * The identity already read for `path`, when `path` is itself the checkout
 * root it names: asking git again from that same folder can only repeat it.
 * Any other folder — a subfolder, or a root reached through `core.worktree` —
 * is asked afresh, because the point of the second read is that the root's
 * own metadata agrees.
 */
const asked = async (path: string, checkout: CheckoutIdentity): Promise<CheckoutIdentity | undefined> =>
  samePath(await canonical(path), checkout.checkoutRoot) ? checkout : undefined

/** A folder's own checkout metadata must agree with the repository that named it. */
const isMainCheckout = async (folder: string, common: string, known?: CheckoutIdentity): Promise<boolean> => {
  const checkout = known ?? await shellCheckoutIdentity(folder)
  return checkout !== null && samePath(checkout.checkoutRoot, folder) &&
    samePath(checkout.gitCommonDir, common) && samePath(checkout.gitDir, common)
}

/** The first NUL-delimited `worktree` field is always the main one. */
const mainCheckoutOf = async (path: string, common: string): Promise<string | null> => {
  try {
    const porcelain = await git(path, ['worktree', 'list', '--porcelain', '-z'])
    const first = porcelain.split('\0').find((field) => field.startsWith('worktree '))
    if (first === undefined) return null
    const listed = first.slice('worktree '.length)
    const checkout = await shellCheckoutIdentity(listed)
    if (checkout) {
      const folder = checkout.checkoutRoot
      return await isMainCheckout(folder, common, await asked(listed, checkout)) ? folder : null
    }
    // A separate git directory may not record its working folder. Keep that
    // existing listing behavior, but refuse a recorded folder that is missing.
    const recorded = await git(path, ['config', '--get', 'core.worktree']).catch(() => null)
    return recorded === null ? await canonical(listed) : null
  } catch {
    return null
  }
}

/**
 * Turns a name into something safe as both a branch and a directory: lower
 * case, dashes, nothing git rejects. An empty result gets a timestamp.
 */
export const slugify = (name: string): string => {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .replace(/\.\.+/g, '.')
    .slice(0, 48)
  return slug.length > 0 ? slug : `work-${Date.now().toString(36)}`
}

/** The service, bound to the directory HarnessDesk keeps its worktrees under. */
export class Worktrees {
  /** `made` hears of a new worktree before anything can start in it. */
  constructor(private readonly stateDir: string = defaultStateDir(), private readonly made: (tree: Worktree) => void = () => {}) {}

  list(repoRoot: string): Promise<Worktree[]> {
    return list(repoRoot, this.stateDir)
  }

  /** Eligibility is not authority: the captured project identity still has to agree. */
  async shellCheckoutEligible(from: string, checkout: string, openedCheckoutRoots: readonly string[] = []): Promise<boolean> {
    try {
      const registered = (await this.list(from)).find((entry) =>
        samePath(entry.path, checkout) && (entry.managed || openedCheckoutRoots.some((root) => samePath(checkout, root))))
      // A listing path replaced by a link no longer names the checkout it registered.
      return registered !== undefined && samePath(await realpath(registered.path), registered.path)
    } catch {
      return false
    }
  }

  /** A shell boundary is a captured project, its opened checkout or a managed lane, never caller metadata. */
  async shellRoot(project: string, candidate?: string, gitCommonDir: string | null = null, openedCheckoutRoot: string | null = null): Promise<string> {
    assertAbsolute(project)
    const root = await realpath(project)
    if (!samePath(root, project)) throw new Error('The project checkout changed its canonical location. Open it again before running shell commands.')
    if (samePath(root, parse(root).root) || samePath(root, await realpath(homedir()))) {
      throw new Error('The filesystem root or home directory cannot be a shell boundary. Open a project folder instead.')
    }
    if (!candidate || !isAbsolute(candidate)) return root
    try {
      const checkout = await realpath(candidate)
      if (samePath(checkout, parse(checkout).root) || samePath(checkout, await realpath(homedir()))) return root
      if (samePath(checkout, root)) return root
      if (!await this.shellCheckoutEligible(root, checkout, openedCheckoutRoot === null ? [] : [openedCheckoutRoot])) return root
      const repository = await shellCheckoutIdentity(checkout)
      // Only the identity captured at open authorizes a linked checkout.
      return repository && gitCommonDir && samePath(repository.checkoutRoot, checkout) && samePath(repository.gitCommonDir, gitCommonDir) ? checkout : root
    } catch {
      return root
    }
  }

  create(repoRoot: string, options: { readonly name: string; readonly base?: string; readonly fromDefault?: boolean; readonly beforeAdd?: () => void }): Promise<Worktree> {
    return create(repoRoot, { ...options, stateDir: this.stateDir }).then(tree => { this.made(tree); return tree })
  }

  changes(path: string, held?: GitWorktreeInventory, options?: AskOptions): Promise<WorktreeChanges> {
    return changes(path, held, options)
  }

  startingPoint(repoRoot: string, options: { readonly base?: string; readonly fromDefault?: boolean }): Promise<{ readonly name: string; readonly sha: string } | null> {
    return startingPoint(repoRoot, options)
  }

  remove(path: string, options: { readonly force?: boolean; readonly assertUnused?: (target: string) => void; readonly reviewedInventory?: (at: Checkout) => Promise<GitWorktreeInventory>; readonly partlyInGit?: string } = {}): Promise<{ readonly branch: string | null }> {
    return remove(path, { ...options, manual: true, stateDir: this.stateDir }).then(({ branch }) => ({ branch }))
  }

  bringHome(path: string, names: readonly string[] = [], assertUnused?: (target: string) => void, { partlyInGit, expect }: Pick<BringHomeOptions, 'partlyInGit' | 'expect'> = {}): Promise<HostResult<'worktree/bringHome'>> {
    return bringHome(path, { stateDir: this.stateDir, names, ...(assertUnused ? { assertUnused } : {}), ...(partlyInGit === undefined ? {} : { partlyInGit }), ...(expect === undefined ? {} : { expect }) })
  }

  /** Where the branch of the worktree at `cwd` last met the one it merges into. */
  mergeBase(cwd: string): ReturnType<typeof mergeBase> {
    return mergeBase(cwd, { stateDir: this.stateDir })
  }

  /** Whether what a merge of the worktree at `path` would bring can be opened first. */
  mergeOpens(path: string, tip = 'HEAD'): Promise<boolean> {
    return mergeOpens(path, tip, { stateDir: this.stateDir })
  }

  mergeState(path: string): Promise<WorktreeMergeState> {
    return mergeState(path, { stateDir: this.stateDir })
  }

  mergeBack(path: string, base?: string, commit?: ShownCommit, seen?: WorktreeMergeSeen): Promise<WorktreeMergeBack> {
    return mergeBack(path, { stateDir: this.stateDir, ...(base === undefined ? {} : { base }), ...(commit ? { commit } : {}), ...(seen ? { seen } : {}) })
  }
}

/**
 * Whether a worktree path reported by git is inside HarnessDesk's managed
 * worktree directory.
 *
 * Git reports paths with forward slashes on every platform, while Node's path
 * functions produce backslashes on Windows. On Windows only, separators and
 * casing are folded; POSIX backslashes are literal filename characters.
 */
export const isManagedWorktree = (worktreePath: string, home: string): boolean => {
  const isWin = process.platform === 'win32'
  const normPath = (isWin ? worktreePath.replace(/\\/g, '/') : worktreePath).replace(/\/+$/, '')
  const normHome = (isWin ? home.replace(/\\/g, '/') : home).replace(/\/+$/, '')
  const prefix = `${normHome}/`
  return isWin
    ? normPath.toLowerCase().startsWith(prefix.toLowerCase())
    : normPath.startsWith(prefix)
}

/** One `worktree list --porcelain -z` record, before it is enriched. */
interface ListedWorktree {
  path: string
  head: string | null
  branch: string | null
  bare: boolean
  detached: boolean
  locked: { reason: string } | null
  prunable: { reason: string } | null
}

/**
 * Parses `worktree list --porcelain -z`. NUL-separated because a checkout's
 * path may contain a newline, and an empty field is the record boundary.
 */
const parseGitWorktreeList = (out: string, nul: boolean): ListedWorktree[] => {
  const records: ListedWorktree[] = []
  let current: ListedWorktree | null = null
  for (const raw of out.split(nul ? '\0' : '\n')) {
    const field = nul ? raw : raw.replace(/\r$/, '')
    if (field.length === 0) {
      if (current) records.push(current)
      current = null
      continue
    }
    if (field.startsWith('worktree ')) {
      if (current) records.push(current)
      current = {
        path: field.slice('worktree '.length),
        head: null,
        branch: null,
        bare: false,
        detached: false,
        locked: null,
        prunable: null,
      }
      continue
    }
    if (!current) continue
    if (field.startsWith('HEAD ')) current.head = field.slice('HEAD '.length)
    else if (field.startsWith('branch ')) current.branch = field.slice('branch '.length).replace(/^refs\/heads\//, '')
    else if (field === 'detached') current.detached = true
    else if (field === 'bare') current.bare = true
    // `locked` and `prunable` carry a reason when git has one, and stand
    // alone when it does not — a hand-locked worktree usually has none.
    else if (field === 'locked') current.locked = { reason: '' }
    else if (field.startsWith('locked ')) current.locked = { reason: field.slice('locked '.length) }
    else if (field === 'prunable') current.prunable = { reason: '' }
    else if (field.startsWith('prunable ')) current.prunable = { reason: field.slice('prunable '.length) }
  }
  if (current) records.push(current)
  return records
}

export const readGitWorktreeList = async (root: string): Promise<ListedWorktree[]> =>
  parseGitWorktreeList(await git(root, ['worktree', 'list', '--porcelain', '-z']), true)

export const parseWorktreeList = (porcelain: string, home: string, nul = false): Worktree[] =>
  parseGitWorktreeList(porcelain, nul).map(({ path, branch, head }, index) => ({
    path, branch, head,
    // Git lists the main checkout first, even when it names a submodule's git directory.
    isMain: index === 0,
    managed: isManagedWorktree(path, home),
  }))

const detachedHead = (entry: Pick<Worktree, 'branch' | 'head'>): string[] =>
  entry.branch === null && entry.head && !/^0+$/.test(entry.head) ? [entry.head] : []

/** Test and Flow checkout paths are generated with a commit prefix and a random suffix. */
const TEMPORARY_CHECKOUT = /^(?:test|check|flow-check)-[0-9a-f]{12}-[0-9a-f]{8}$/

/** One revision walk for every detached HEAD under consideration. */
export const unretainedWorktreeHeads = async (
  root: string,
  candidates: readonly ListedWorktree[],
  remaining: readonly ListedWorktree[],
  stateDir: string,
): Promise<Set<string>> => {
  const candidatesByHead = new Set(candidates.flatMap(detachedHead))
  if (candidatesByHead.size === 0) return new Set()

  const managedRoot = await canonical(join(stateDir, 'worktrees'))
  const heads = (await Promise.all(remaining.map(async entry => {
    const [head] = detachedHead(entry)
    if (!head || entry.prunable) return undefined
    if (samePath(dirname(dirname(entry.path)), managedRoot) && TEMPORARY_CHECKOUT.test(basename(entry.path))) {
      return undefined
    }
    // A locked record can be absent without Git showing it as prunable.
    return await stat(entry.path).then(info => info.isDirectory(), () => false) ? head : undefined
  }))).filter((head): head is string => head !== undefined)
  const lost = await git(root, [
    '--no-replace-objects', 'rev-list', ...(candidatesByHead.size === 1 ? ['--max-count=1'] : []),
    ...candidatesByHead, '--not', '--branches', '--tags', '--remotes', ...new Set(heads), '--',
  ])
  return new Set(lost.split('\n').filter(head => candidatesByHead.has(head)))
}

export const worktreeRemovalBlock = async (root: string, target: string, stateDir: string): Promise<string | undefined> => {
  const entries = await readGitWorktreeList(root)
  const paths = entries.some(entry => samePath(entry.path, target))
    ? entries.map(entry => entry.path)
    : await Promise.all(entries.map(entry => canonical(entry.path)))
  const entry = entries[paths.findIndex(path => samePath(path, target))]
  if (!entry) throw new Error('The checkout changed. Review it again before removing it.')
  const lost = await unretainedWorktreeHeads(root, [entry], entries.filter(other => other !== entry), stateDir)
  return lost.size > 0 ? `Create a branch at ${entry.head!.slice(0, 12)} to keep this worktree’s commits before removing it.` : undefined
}

export const list = async (repoRoot: string, stateDir: string): Promise<Worktree[]> => {
  const main = await repositoryRoot(repoRoot)
  if (!main) return []
  const porcelain = await git(main, ['worktree', 'list', '--porcelain', '-z'])
  const home = await worktreeHome(main, stateDir)
  const entries = parseWorktreeList(porcelain, home, true)
  /* The first entry is the main checkout, but git names it by its git
     directory when that is not the folder someone works in: `.git/modules/<name>`
     for a submodule. The interface starts conversations in this path, opens it,
     and reads its changes, so it carries the folder `repositoryRoot` answered
     (from a linked checkout that is this same entry put through
     `--show-toplevel`). Where git cannot say — a `--separate-git-dir` checkout
     asked from one of its worktrees — the entry stays what git named. */
  const first = entries[0]
  if (first) {
    const folder = await mainEntryFolder(first.path, main)
    if (folder !== first.path) entries[0] = { ...first, path: folder }
  }
  return entries
}

/**
 * The folder the main entry of a worktree listing stands for. Where git named
 * the folder already, that is it. Where it named a git directory, the folder
 * is the one that directory's own work tree says (a submodule's
 * `core.worktree`), taken only if that folder's own metadata agrees with the
 * repository, as `mainCheckoutOf` requires; and only where git records none (a
 * `--separate-git-dir` checkout) is it the folder the listing was asked from.
 * Not simply the folder asked from: a `.git` file that names another
 * repository leaves that folder a checkout of it, and the main entry is still
 * the repository's own.
 */
export const mainEntryFolder = async (listed: string, asked: string): Promise<string> => {
  if (samePath(await canonical(listed), asked)) return listed
  const checkout = await shellCheckoutIdentity(listed)
  if (checkout && await isMainCheckout(checkout.checkoutRoot, checkout.gitCommonDir)) return checkout.checkoutRoot
  return asked
}

/**
 * The ref a new worktree starts from: `base` when named; with `fromDefault`,
 * the known default branch, or HEAD for a local repository without one;
 * otherwise the main checkout's HEAD. One answer for `create` and for
 * `startingPoint`, so what a draft shows before sending is what it gets.
 */
const chooseBase = async (main: string, options: { readonly base?: string; readonly fromDefault?: boolean }): Promise<string> => {
  if (options.base) return options.base
  if (!options.fromDefault) return 'HEAD'
  const remote = await git(main, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']).then(out => out.trim(), () => '')
  const candidates = [remote, 'refs/heads/main', 'refs/heads/master'].filter(Boolean)
  for (const candidate of candidates) {
    if (await git(main, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`]).then(() => true, () => false)) return candidate
  }
  // A local repository can use any name for its only branch.
  return 'HEAD'
}

/**
 * Where `create` would start a worktree of `repoRoot` now: the ref by the
 * name a person knows it by (`main`, `origin/main`) and its commit. Null for
 * a folder outside git, or a repository with no commit to start from.
 */
export const startingPoint = async (
  repoRoot: string,
  options: { readonly base?: string; readonly fromDefault?: boolean },
): Promise<{ readonly name: string; readonly sha: string } | null> => {
  const main = await repositoryRoot(repoRoot)
  if (!main) return null
  const base = await chooseBase(main, options)
  if (base.startsWith('-')) return null
  const sha = await git(main, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${base}^{commit}`]).then(out => out.trim(), () => '')
  if (!sha) return null
  const named = await git(main, ['rev-parse', '--abbrev-ref', base]).then(out => out.trim(), () => '')
  return { name: named && named !== 'HEAD' ? named : base === 'HEAD' ? 'HEAD' : base.replace(/^refs\/(heads|remotes)\//, ''), sha }
}

/**
 * One checkout at a time takes its name in a repository: a name is free until
 * `worktree add` makes its branch, so two drafts that began with the same
 * words would both find it free and one would be refused.
 */
const naming = new Map<string, Promise<unknown>>()
const namingInTurn = <T>(main: string, work: () => Promise<T>): Promise<T> => {
  const turn = (naming.get(main) ?? Promise.resolve()).then(work, work)
  const settled = turn.then(() => undefined, () => undefined)
  naming.set(main, settled)
  void settled.then(() => { if (naming.get(main) === settled) naming.delete(main) })
  return turn
}

/** git's own reason a worktree could not be made, without the command around it. A refusal of ours is said as it is. */
export const notMade = (error: unknown): unknown => {
  if (!(error instanceof Error) || !error.message.startsWith('Command failed')) return error
  const { killed, code } = error as { killed?: boolean; code?: unknown }
  const why = killed && code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'git took too long. Try again when the disk is less busy.' : gitReason(error)
  return new Error(`Could not make the worktree: ${why.startsWith('Command failed') ? 'git did not say why.' : why}`, { cause: error })
}

/**
 * Creates a worktree on a new branch from the repository's current HEAD (or
 * `base`). The branch is namespaced `harnessdesk/` so it is recognisable in
 * `git branch` and never collides with a person's own branch of the same name.
 */
export const create = async (
  repoRoot: string,
  options: { readonly name: string; readonly base?: string; readonly fromDefault?: boolean; readonly stateDir: string; readonly beforeAdd?: () => void },
): Promise<Worktree> => {
  const main = await repositoryRoot(repoRoot)
  if (!main) throw new Error(`${repoRoot} is not inside a git repository.`)
  const home = await worktreeHome(main, options.stateDir)
  await mkdir(home, { recursive: true })

  const base = await chooseBase(main, options)
  const target = await automaticCheckout(main, base, { commands: true }).catch(async (error: unknown) => {
    const branchLike = options.base && base !== 'HEAD' && !/^[0-9a-f]{4,64}$/i.test(base)
    if (branchLike && gitReason(error) === 'Needed a single revision') {
      const validName = await git(main, ['check-ref-format', `refs/heads/${base}`]).then(() => true, () => false)
      const missing = validName && await git(main, ['rev-parse', '--verify', '--quiet', '--end-of-options', base])
        .then(() => false, (failure: unknown) => (failure as { code?: number }).code === 1)
      if (missing) {
        throw new Error(`Could not make the worktree: The branch "${base}" no longer exists.`, { cause: error })
      }
    }
    throw notMade(error)
  })
  const upstream = await remoteTrackingBase(main, base ?? 'HEAD')
  const { path, branch } = await namingInTurn(main, async () => {
    // Taken names are every local branch, not just the ones a worktree has
    // checked out: `worktree add -b` refuses an existing branch either way,
    // and a branch left behind by a removed worktree is the common case.
    const [tied, heads] = await Promise.all([
      list(main, options.stateDir),
      git(main, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']),
    ])
    const existing = new Set<string | null>([
      ...tied.map((entry) => entry.branch),
      ...heads.split(/[\r\n]+/).filter((line) => line.length > 0),
    ])
    // A folder left in the worktree home (a removed worktree git no longer
    // lists, or a half-finished one) also takes the name: `worktree add`
    // refuses a path that is already there.
    const occupied = (slug: string): Promise<boolean> => lstat(join(home, slug)).then(() => true, () => false)
    let slug = slugify(options.name)
    let attempt = 1
    while (existing.has(`${SESSION_BRANCH_PREFIX}${slug}`) || await occupied(slug)) {
      attempt += 1
      slug = `${slugify(options.name)}-${attempt}`
    }
    const path = join(home, slug)
    const branch = `${SESSION_BRANCH_PREFIX}${slug}`
    await readyToAdd(main)
    options.beforeAdd?.()
    // The branch first, by a write that refuses an existing one: what this start may take away again is only
    // the branch it made, never one another program made under the same name a moment before.
    await git(main, [...target.config, 'update-ref', '-m', 'branch: Created for a worktree', `refs/heads/${branch}`, target.at, '0'.repeat(target.at.length)])
      .catch((error: unknown) => { throw notMade(error) })
    await git(main, [...target.config, 'worktree', 'add', '--no-checkout', path, branch]).catch(async (error: unknown) => {
      // Left behind, it takes the name from the next try. One that somebody checked out or moved on since is theirs.
      const usedBy = await git(main, ['for-each-ref', '--format=%(worktreepath)', `refs/heads/${branch}`]).then(out => out.trim(), () => 'unknown')
      if (!usedBy) await git(main, [...target.config, 'update-ref', '-d', `refs/heads/${branch}`, target.at]).catch(() => undefined)
      throw notMade(error)
    })
    return { path, branch }
  })
  // The base is resolved to a commit id so the checkout is exactly that
  // commit, which drops the tracking `git worktree add` gives a remote-tracking
  // start point. Set it from the ref the caller named, so `@{upstream}` — and
  // the ahead/behind a lane shows — still answers.
  if (upstream) await git(main, ['branch', '--set-upstream-to', upstream, branch]).catch(() => undefined)
  // The branch the draft said it starts from is the branch its work merges
  // back into (`merge-back.ts`), whichever branch the project's own checkout
  // has moved to since.
  const from = options.base || options.fromDefault ? await localBranchOf(main, base) : null
  if (from) await git(main, ['config', `branch.${branch}.${START_BRANCH_KEY}`, from]).catch(() => undefined)
  const admin = await createdWorktreeAdmin(main, path)
  try {
    await markWorktree(path, [])
    // Conditional includes can select different attributes in the new worktree.
    await automaticCheckout(path, target.at, { materialize: true, commands: true, timeout: CHECKOUT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 })
    await noteWritten(path)
  } catch (error) {
    const gone = await discardHalfMade(main, path, { admin }).then(() => true, () => false)
    // With something else in it the folder stays, and its branch with it.
    if (!gone) throw notMade(error)
    // Only the branch made above, and only while it still names our starting
    // commit. A cleanup failure must not replace the refusal that caused it.
    await git(main, ['update-ref', '-d', `refs/heads/${branch}`, target.at]).catch(() => undefined)
    // `update-ref -d` leaves the `[branch "<name>"]` section the upstream above
    // wrote; drop it with the ref, but not while a branch of that name is still
    // there (it moved on, so it is no longer only ours).
    const kept = await git(main, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).then(() => true, () => false)
    if (!kept) await git(main, ['config', '--remove-section', `branch.${branch}`]).catch(() => undefined)
    throw notMade(error)
  }
  return { path, branch, head: (await git(path, ['rev-parse', 'HEAD'])).trim(), isMain: false, managed: true }
}

/** To be asked before Git names the record of a new worktree: the names that stay taken are. */
export const readyToAdd = async (main: string): Promise<void> => {
  const common = await commonDir(main).catch(() => null)
  if (common) await finishAside(common)
}

/** Where a managed worktree's branch records the branch it was cut from, beside its upstream. */
const START_BRANCH_KEY = 'harnessdeskStartBranch'

/**
 * The local branch a start ref stands for: `main` for `main`, `refs/heads/main`
 * or `origin/main` (when a local `main` exists); null for HEAD, a tag or a
 * commit, which name no branch to merge back into.
 */
const localBranchOf = async (main: string, base: string): Promise<string | null> => {
  if (base === 'HEAD' || base.startsWith('-')) return null
  const full = await git(main, ['rev-parse', '--symbolic-full-name', base]).then(out => out.trim(), () => '')
  const name = full.startsWith('refs/heads/') ? full.slice('refs/heads/'.length)
    : full.startsWith('refs/remotes/') ? full.split('/').slice(3).join('/')
    : ''
  if (!name || name === 'HEAD') return null
  return await git(main, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}^{commit}`]).then(() => name, () => null)
}

/**
 * The branch a managed worktree's branch was cut from, as `create` recorded
 * it, while that branch still exists; null for a worktree cut from HEAD, or
 * one made before this was recorded.
 */
export const startBranchOf = async (root: string, branch: string): Promise<string | null> => {
  const name = (await git(root, ['config', '--get', `branch.${branch}.${START_BRANCH_KEY}`]).catch(() => '')).trim()
  if (!name || name.startsWith('-') || name === branch) return null
  return await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}^{commit}`]).then(() => name, () => null)
}

/**
 * The remote-tracking ref `base` still names, as `refs/remotes/<remote>/<branch>`;
 * null for a local branch, a tag, `HEAD`, a commit id, or a remote ref no
 * configured remote fetches — git refuses to express an upstream for that last
 * one (`@{upstream}` answers "not stored as a remote-tracking branch").
 */
const remoteTrackingBase = async (main: string, base: string): Promise<string | null> => {
  // Nothing here takes an option: `--symbolic-full-name` reads every following
  // argument as a revision, so `--end-of-options` cannot terminate them. A
  // symbolic `origin/HEAD` already answers as the branch it points at.
  if (base.startsWith('-')) return null
  const named = await git(main, ['rev-parse', '--symbolic-full-name', base]).then(out => out.trim(), () => '')
  if (!named.startsWith('refs/remotes/')) return null
  const remotes = (await git(main, ['remote'])).split(/[\r\n]+/).filter((line) => line.length > 0)
  return remotes.some((remote) => named.startsWith(`refs/remotes/${remote}/`)) ? named : null
}

/**
 * The administrative folder `worktree add` made for exactly `path` —
 * `<common>/worktrees/<id>`, read from the new checkout's own git directory
 * while it exists. Cleanup can then take that entry and no other.
 */
const createdWorktreeAdmin = async (main: string, path: string): Promise<string | null> => {
  const [common, dir] = await Promise.all([
    commonDir(main).catch(() => null),
    git(path, ['rev-parse', '--path-format=absolute', '--git-dir']).then(out => out.trim(), () => ''),
  ])
  if (!common || !dir) return null
  const root = join(common, 'worktrees')
  const id = dir.startsWith(`${root}${sep}`) ? dir.slice(root.length + 1) : ''
  return id.length > 0 && !id.includes(sep) ? dir : null
}

/**
 * Takes away what a checkout of ours that was cut off left at `target`, and
 * only it: `worktree prune` would also drop every worktree whose folder is
 * missing at that moment, such as one on a volume that is not mounted. It goes
 * the way every worktree goes, and only when it is proved to hold nothing but
 * what the checkout wrote. Anything else stays: a program that knew the path
 * may have made the folder again. `admin` is the entry this call made, for when
 * the folder is gone already; `detachedAt` its commit, when it has no branch.
 */
const discardHalfMade = async (main: string, target: string, made: { readonly admin?: string | null; readonly detachedAt?: string } = {}): Promise<void> => {
  if (!await lstat(target).then(() => true, () => false)) {
    if (made.admin) await rm(made.admin, { recursive: true, force: true })
    return
  }
  if (!await worktreeEntryOf(target).then(() => true, () => false)) {
    // No worktree of this repository. Only an empty folder can be what Git left.
    await rmdir(target)
    return
  }
  await (await prepareRemoval(main, target, true))(async at => {
    const contents = await cutOffContents(at, made.detachedAt)
    if (contents.holds !== 'output') throw new WorktreeHeldError(contents)
  })
}

type CheckoutGitRunner = (
  command: string, args: readonly string[],
  options: { readonly timeout: number; readonly maxBuffer: number; readonly signal?: AbortSignal },
) => Promise<{ readonly stdout: string }>

/** Resolve in the selected folder, which may itself be a linked checkout. */
export const testCommitOf = async (cwd: string, ref = 'HEAD') => {
  try {
    const hash = (await git(cwd, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])).trim()
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(hash)) throw new Error()
    const subject = (await git(cwd, ['show', '-s', '--format=%s', hash, '--'])).trim()
    return { hash, subject }
  } catch { throw new Error('Choose a commit, branch or tag available in this folder.') }
}

/** Wait for Git to exit even when AbortSignal rejects execFile before close,
 * so cleanup cannot race a child still writing the tree. */
const checkoutGit: CheckoutGitRunner = async (command, args, options) => {
  const pending = run(command, args, options)
  const closed = new Promise<void>((resolve) => pending.child.once('close', () => resolve()))
  try { return await pending } finally { await closed }
}

const runCheckLock = (path: string, at: string): string => `HarnessDesk run_check ${at} ${JSON.stringify(worktreePathKey(path))}`

/**
 * A detached checkout of the repository at commit `at`, under HarnessDesk's
 * own worktree folder, cut with the hardened floor. Disposable `run_check`
 * checkouts are identified in Git's registration as part of `worktree add`.
 */
export const createDetached = async (
  repoPath: string,
  options: { readonly name: string; readonly at: string; readonly stateDir: string; readonly restorePath?: string; readonly timeoutMs?: number; readonly signal?: AbortSignal; readonly runCheck?: boolean },
  execute: CheckoutGitRunner = checkoutGit,
): Promise<string> => {
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(options.at)) throw new Error(`${options.at} is not a full commit id.`)
  const main = await repositoryRoot(repoPath)
  if (!main) throw new Error(`${repoPath} is not inside a git repository.`)
  const home = await worktreeHome(main, options.stateDir)
  await mkdir(home, { recursive: true })
  const path = options.restorePath ? await worktreeEntryPath(options.restorePath) : join(home, `${slugify(options.name)}-${randomBytes(4).toString('hex')}`)
  if (!isManagedWorktree(path, home)) throw new Error('That path is not a managed worktree.')
  const timeout = options.timeoutMs ?? CHECKOUT_TIMEOUT_MS
  let admin: string | null = null
  // A folder that was already there is not ours to remove when `add` refused it.
  let existed = false
  let added = false
  try {
    const target = await automaticCheckout(main, options.at, { signal: options.signal })
    existed = await stat(path).then(() => true, () => false)
    if (existed) throw new Error('The worktree path is occupied.')
    await readyToAdd(main)
    const lock = options.runCheck ? ['--lock', '--reason', runCheckLock(path, target.at)] : []
    await execute('git', ['-C', main, ...target.config, ...await gitCommandsOff(main), 'worktree', 'add', '--quiet', '--no-checkout', '--detach', ...lock, path, target.at], {
      timeout, maxBuffer: 8 * 1024 * 1024, ...(options.signal ? { signal: options.signal } : {}),
    })
    added = true
    admin = await createdWorktreeAdmin(main, path)
    await markWorktree(path, [])
    await automaticCheckout(path, target.at, {
      materialize: true, timeout, maxBuffer: 8 * 1024 * 1024, ...(options.signal ? { signal: options.signal } : {}),
    })
    await noteWritten(path)
  } catch (error) {
    // The child has exited. Cleanup must run even when the caller's signal
    // is aborted, and even when add left too little metadata for remove.
    if (options.runCheck) {
      if (!existed) await removeRunCheckCheckout(path, options.stateDir).catch(() => undefined)
    } else if (added || !existed) await discardHalfMade(main, path, { admin, detachedAt: options.at }).catch(() => undefined)
    if (options.signal?.aborted) throw new Error('Cutting the checkout was stopped.', { cause: error })
    const failure = error as { killed?: boolean; code?: string }
    if (failure?.killed && failure.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      const limit = timeout >= 60_000 ? `${timeout / 60_000} minutes` : `${timeout} ms`
      throw new Error(`Cutting the checkout took longer than ${limit}.`, { cause: error })
    }
    throw notMade(error)
  }
  return path
}

/** Remove a disposable checkout while both sides of its Git registration still agree. */
export const removeRunCheckCheckout = async (path: string, stateDir: string): Promise<boolean> => {
  if (!await lstat(path).then(info => info.isDirectory(), () => false)) return false
  const checkout = await shellCheckoutIdentity(path)
  if (!checkout || !samePath(checkout.checkoutRoot, path) ||
      !samePath(dirname(checkout.gitDir), join(checkout.gitCommonDir, 'worktrees'))) return false
  const backlink = (await readFile(join(checkout.gitDir, 'gitdir'), 'utf8').catch(() => '')).replace(/\n$/, '')
  if (!backlink || !samePath(resolve(checkout.gitDir, backlink), join(path, '.git'))) return false

  const main = await mainCheckoutOf(path, checkout.gitCommonDir)
  if (!main || !samePath(await worktreeHomePath(main, stateDir), dirname(path))) return false
  const repositoryGit = (args: readonly string[]) => readGit(main, ['--git-dir', checkout.gitCommonDir, ...args], {
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  })
  const { stdout } = await repositoryGit(['worktree', 'list', '--porcelain', '-z'])
  const fields = stdout.split('\0\0').slice(1).map(record => record.split('\0')).find(([first]) =>
    first?.startsWith('worktree ') && samePath(first.slice('worktree '.length), path))
  const head = fields?.find(field => field.startsWith('HEAD '))?.slice('HEAD '.length)
  if (!head || !fields?.includes('detached') || !fields.includes(`locked ${runCheckLock(path, head)}`)) return false

  // Made for one check, and signed so in Git's entry: what the check left in it is nobody's work.
  await (await prepareRemoval(main, path, true))(async () => {})
  return true
}

/** A `run_check` checkout's folder name narrows the startup scan. */
const CHECK_FOLDER = /^check-[0-9a-f]{12}-[0-9a-f]{8}$/

/**
 * Recover disposable `run_check` checkouts left behind by a crash (#1082).
 * Older checkouts share this directory with conversations and have no
 * ownership record. Leave them for the person to identify.
 */
export const removeCheckoutsLeftBehind = async (stateDir: string): Promise<string[]> => {
  const root = await canonical(join(stateDir, 'worktrees'))
  const removed: string[] = []
  const homes = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const home of homes) {
    if (!home.isDirectory()) continue
    const folder = join(root, home.name)
    const entries = await readdir(folder).catch(() => [])
    for (const entry of entries.filter(name => CHECK_FOLDER.test(name))) {
      const path = join(folder, entry)
      if (await removeRunCheckCheckout(path, stateDir).catch(() => false)) removed.push(path)
    }
  }
  return removed
}

/** `toAsk`: a person is asked before the folder goes, so what can be made again is told from what is only there. */
export interface AskOptions { readonly toAsk?: boolean; readonly deadlineMs?: number }
/** So long such a question waits to hear it. */
const ASK_DEADLINE_MS = 2_000

/** What would be lost if this worktree were removed right now. */
export const changes = async (path: string, held?: GitWorktreeInventory, options: AskOptions = {}): Promise<WorktreeChanges> => {
  const look = options.toAsk ? worktreeContents(path, { toShow: true, glance: true, deadlineMs: options.deadlineMs ?? ASK_DEADLINE_MS }).catch(() => undefined) : undefined
  const entries = held?.changes ?? parsePorcelain(await git(path, ['status', '--porcelain=v1', '-z', '--untracked-files=all']))
    .map(entry => ({ path: entry.path, status: `${entry.index}${entry.worktree}` }))
  // Commits on this branch that no other ref contains would vanish with the
  // branch — and the branch is kept, so they are reported, not counted as a
  // reason to refuse. Upstream is the usual other ref; main is the fallback.
  let unpushedCommits = 0
  try {
    const count = await git(path, ['rev-list', '--count', '@{upstream}..HEAD'])
    unpushedCommits = Number(count.trim()) || 0
  } catch {
    try {
      const main = await repositoryRoot(path)
      const mainHead = main ? (await git(main, ['rev-parse', 'HEAD'])).trim() : null
      if (mainHead) {
        const count = await git(path, ['rev-list', '--count', `${mainHead}..HEAD`])
        unpushedCommits = Number(count.trim()) || 0
      }
    } catch {
      // A brand-new repository with no commits; nothing to count.
    }
  }
  /* What git ignores is not in `status` and goes anyway. `git worktree remove`
     deletes it without being forced and so does the `rm` that ends a
     bring-back, so a checkout holding an `.env` reads as clean here and is
     emptied silently. That `.env` was never in git, so nothing can put it
     back — which makes naming it the whole fix (#209). Read with directories
     collapsed, so `node_modules/` is one entry rather than thirty thousand. */
  const ignored = held?.ignored ?? await ignoredIn(path)
  // By the check that a removal refuses by. The main checkout has no entry of its own, and never goes.
  const at = options.toAsk ? await worktreeEntryOf(path).catch(() => null) : null, partly = at && await partlyInGitAt(at)
  return { ...summarizeChanges(entries, ignored, held?.ignoredCount ?? ignored.length, unpushedCommits, await look), ...(partly ? { partlyInGit: partly } : {}) }
}

export const withCommits = (pending: WorktreeChanges, history: CommitsOnlyThere): WorktreeChanges =>
  ({ ...pending, ...commitsSaid(history), ...(history.unread ? { commitsUnread: history.unread } : {}) })

/** The same with the commits that go with the folder, for the questions before a removal. */
export const changesWithCommits = async (path: string, held?: GitWorktreeInventory, options?: AskOptions): Promise<WorktreeChanges> => {
  const [pending, history] = await Promise.all([changes(path, held, options), commitsOnlyAt(await worktreeEntryOf(path))])
  return withCommits(pending, history)
}

/** `partlyInGit`, for one question. */
export const partlyInGitAt = (at: Checkout): Promise<PartlyInGit | null> =>
  readCheckout(at, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, git => partlyInGit(git, read => read()))

/** `looseCommit`, for one question. */
export const looseCommitAt = (at: Checkout): Promise<WorktreeCommit | null> =>
  readCheckout(at, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, git => looseCommit(git, read => read()))

/** `commits` are the newest, each with its first line, and `ids` are all of them. */
interface CommitsOnlyThere { readonly commits: readonly string[]; readonly ids: readonly string[]; readonly unread?: string }
/** The way a question has them. */
export const commitsSaid = ({ commits, ids }: CommitsOnlyThere): Pick<WorktreeChanges, 'commits' | 'commitCount'> =>
  ({ ...(commits.length ? { commits } : {}), ...(ids.length > commits.length ? { commitCount: ids.length } : {}) })

/** The commits only the worktree names; or why that cannot be told, as the end of "because …". */
export const commitsOnlyAt = async (at: Checkout): Promise<CommitsOnlyThere> => {
  try {
    return await readCheckout(at, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, async view => {
      const ids = await unnamedCommits(view, read => read())
      return { ids, commits: (await saidCommits(view, ids)).map(({ id, says }) => `${id} ${says}`.trim()) }
    })
  } catch (error) {
    if (error instanceof HistoryUnread) return { commits: [], ids: [], unread: error.reason }
    throw error
  }
}

const summarizeChanges = (
  entries: GitWorktreeInventory['changes'], ignored: readonly string[], ignoredCount: number, unpushedCommits = 0, contents?: WorktreeContents,
): WorktreeChanges => {
  const untracked = entries.filter(entry => entry.status === '??').length
  const known = contents && contents.holds !== 'unknown' ? contents : null, output = new Set(known?.output)
  // The list is cut below, so what is only there comes before what is made again.
  const only = known ? worstFirst([], ignored.filter(entry => !output.has(entry))) : ignored, rebuildable = known ? ignored.filter(entry => output.has(entry)) : []
  const shown = [...only, ...rebuildable].slice(0, SHOWN_IGNORED), folders = ignored.filter(entry => entry.endsWith('/'))
  const inside = known?.own.filter(path => folders.some(folder => path !== folder && path.startsWith(folder))) ?? []
  return {
    modified: entries.length - untracked,
    untracked,
    unpushedCommits,
    files: entries.map(entry => entry.path),
    ignored: shown,
    ignoredCount,
    ...(known ? { rebuildable: shown.filter(entry => output.has(entry)), rebuildableCount: rebuildable.length } : {}),
    ...(inside.length ? { ownInside: worstFirst([], inside).slice(0, SHOWN_IGNORED), ownInsideCount: inside.length } : {}),
  }
}

/**
 * The main checkout of the repository a path is in, or null when it is in none,
 * refused when no open workspace is part of that repository. The verbs
 * that change a repository — removing one of its checkouts, switching its main
 * checkout's branch — answer to the boundary the rest of the git surface does:
 * the folders opened here (the projects the desk remembers and the folders of
 * live conversations). A worktree lives in the state directory,
 * outside every workspace, so what is confined is its repository, open as its
 * main checkout, as a folder inside it, or as the worktree itself — or sitting
 * inside an open folder, as it does for every other git read.
 *
 * The checkouts git lists are not the only ones that count. Git lists a
 * submodule's main checkout as its git directory, `<super>/.git/modules/<name>`,
 * and that of a checkout made with `--separate-git-dir` as the directory kept
 * apart from it, so compared with the listing alone either was refused when
 * opened on its own, and the refusal named the open folder as the project not
 * opened. The folder `repositoryRoot` names counts as well, but only when the
 * repository's database is open by the rule `#confineGitRoot` uses: it lies
 * inside that folder or an open root, or it is the database of an open
 * checkout (which is how a submodule or a separate git directory keeps its
 * `.git` outside its own folder). A folder whose `.git` file names a
 * repository elsewhere shares its database with nothing open, so it is refused
 * here as it is there, and so is the repository it names. A failed read of the
 * database refuses with the same try-again sentence; it is not read as "not
 * open", and it is not read when the listing already admits the path.
 *
 * A worktree of a `--separate-git-dir` checkout is still refused with only
 * that checkout open. From the worktree, git names the repository's main
 * checkout by its git directory, and nothing in git records the folder. Let
 * through, it would get no further: `remove` and `bringHome` list the
 * repository from that directory, and find no worktree there.
 */
export const openRepositoryRoot = async (path: string, roots: readonly string[]): Promise<string | null> => {
  // Before git reads it. `git -C` takes a relative path from the host's
  // working directory, wherever the app happened to be started, so the
  // repository judged below was that of a folder the request never named.
  assertAbsolute(path)
  const main = await repositoryRoot(path)
  if (!main) return null
  // Every checkout of the repository from one listing, then path arithmetic
  // against the open roots: no git per root, and the roots are resolved
  // together rather than one after another, so a refusal does not cost a
  // probe for every project the desk remembers.
  const porcelain = await git(main, ['worktree', 'list', '--porcelain'])
  const checkouts = await Promise.all(
    porcelain
      .split('\n')
      .map((l) => l.replace(/\r$/, ''))
      .filter((line) => line.startsWith('worktree '))
      .map((line) => canonical(line.slice('worktree '.length))),
  )
  const opened = await Promise.all(roots.map((root) => canonical(root)))
  const within = (inner: string, outer: string): boolean => {
    const isWin = process.platform === 'win32'
    const normInner = (isWin ? inner.replace(/\\/g, '/') : inner).replace(/\/+$/, '')
    const normOuter = (isWin ? outer.replace(/\\/g, '/') : outer).replace(/\/+$/, '')
    const prefix = `${normOuter}/`
    if (isWin ? normInner.toLowerCase() === normOuter.toLowerCase() : normInner === normOuter) return true
    return isWin
      ? normInner.toLowerCase().startsWith(prefix.toLowerCase())
      : normInner.startsWith(prefix)
  }
  const touches = (checkout: string): string[] =>
    opened.filter((root) => within(root, checkout) || within(checkout, root))
  if (checkouts.some((checkout) => touches(checkout).length > 0)) return main
  // The folder git did not list: a submodule's or a separate git directory's
  // own, or one whose `.git` file points somewhere else. It counts only when
  // the repository git resolves there is open too.
  const near = touches(main)
  if (near.length > 0) {
    const database = await commonDir(main)
    if (database !== null) {
      if (within(database, main) || opened.some((root) => within(database, root))) return main
      for (const root of near) if ((await commonDir(root)) === database) return main
      throw new Error(
        `${path} belongs to ${main}, where git resolves to a repository (${database}) that is not open here. ` +
          'Open that repository to work in it.',
      )
    }
  }
  throw new Error(`${path} belongs to ${main}, which is not a project opened here. Open it first.`)
}

/** `openRepositoryRoot` for the verbs that take a worktree, where a path in no repository is refused too. */
export const confineToOpenRepository = async (path: string, roots: readonly string[]): Promise<void> => {
  if ((await openRepositoryRoot(path, roots)) === null) throw new Error(`${path} is not a git worktree.`)
}

interface RemoveOptions {
  readonly force?: boolean
  /** With `manual`: the `id` of the files Git has only in part that the person said may go. `force` does not cover them. */
  readonly partlyInGit?: string
  /** For a removal nobody confirms: refuses unless the folder holds only packages and build output, looked at last. */
  readonly onlyOutput?: boolean
  /** With `onlyOutput`: moves a file or folder to the Trash. Then a test report may go too, and it goes there. */
  readonly trash?: ((path: string) => Promise<void>) | undefined
  readonly keepDetached?: boolean
  /**
   * With `keepDetached`: one on no branch may go all the same while a branch or
   * a tag has its commit. Hears which, at the start and at the end of the last
   * look, and refuses by throwing when the person was told of another.
   */
  readonly assertCommit?: (commit: WorktreeCommit) => void
  /** The branch is deleted next, if it is merged. Then its history of commits goes as well, and counts with what the folder holds. */
  readonly dropsMerged?: boolean
  /** The branch is deleted next, merged or not: a commit no other branch has counts, the one it is at included. */
  readonly dropsBranch?: boolean
  /** Hears which branch and commit it is on, and refuses by throwing. The last look holds it to these. */
  readonly assertEntry?: (entry: Worktree) => void
  readonly testHash?: string
  readonly manual?: boolean
  /** Whose worktree it has to be, checked first and again at the end of the last look. */
  readonly ownedBy?: WorktreeClaim
  readonly assertUnused?: (target: string) => void
  /**
   * Asked once the look where it stands found it may go, before the folder is moved: what has to end for the removal
   * is ended here, and not for a folder that stays. Not asked with `verifyRemoval`, which looks only once.
   */
  readonly judged?: () => Promise<void>
  /** Reads what the folder holds and refuses unless it is what the person was shown. */
  readonly reviewedInventory?: (at: Checkout) => Promise<GitWorktreeInventory>
  /**
   * The same for a kept worktree, whose review holds its branch and commit as
   * well. Somebody has looked at what goes, so it is asked once, as the last
   * look, and not before the folder is moved aside too. With `onlyOutput` it
   * is handed what that look read.
   */
  readonly verifyRemoval?: (entry: Worktree, at: Checkout, look?: WorktreeLook) => Promise<void>
  readonly stateDir: string
}

export interface RemovedWorktree {
  readonly branch: string | null
  /** With `onlyOutput`: packages or build output went with it, which bringing it back does not make again. */
  readonly packages: boolean
  /** The test reports that are in the Trash now, as Git named them. */
  readonly reports?: readonly string[]
}

/** Removes a managed worktree, keeping its branch and requiring force to discard uncommitted work. */
export const remove = async (path: string, asked: RemoveOptions): Promise<RemovedWorktree> => {
  // The project's own Git folder is the same at every question about whose this is.
  const options = asked.ownedBy ? { ...asked, ownedBy: { ...asked.ownedBy, common: await commonDir(asked.ownedBy.root) } } : asked
  if (options.ownedBy) await assertOwnWorktree(path, options.ownedBy)
  // Git's entry for a folder just proved to be a conversation's own is the project's, so which project it belongs to is known.
  const main = options.ownedBy?.common && existsSync(path) ? options.ownedBy.root : await repositoryRoot(path)
  if (!main) throw new Error(`${path} is not a git worktree.`)
  // Manual removals share the main checkout's queue: two removals must not
  // each rely on the other checkout to keep the same detached commit.
  return options.manual
    ? withGitMutation(main, () => removeInRepository(main, path, options))
    : removeInRepository(main, path, options)
}

const removeInRepository = async (main: string, path: string, options: RemoveOptions): Promise<RemovedWorktree> => {
  const target = await canonical(path)
  const trees = await list(main, options.stateDir), entry = trees.find((candidate) => samePath(candidate.path, target))
  if (!entry) throw new Error(`${path} is not a worktree of ${main}.`)
  if (entry.isMain) throw new Error(`${path} is the main checkout and cannot be removed.`)
  if (!entry.managed) {
    throw new Error(`${path} was not created by HarnessDesk; remove it with git worktree remove yourself.`)
  }
  options.assertEntry?.(entry)
  // With no branch retaining HEAD, even a clean checkout may be the only
  // reference to committed work. Cleanup and confirmed Discard both keep it.
  if (options.testHash && (entry.branch !== null || entry.head !== options.testHash)) throw new Error('The tested checkout changed.')
  const loose = options.keepDetached === true && !options.testHash && !entry.branch
  if (loose && !options.assertCommit) throw new Error('The detached worktree has no branch retaining its commits. Create or check out a branch at its current commit before discarding it.')
  const assertCommitStays = async (at: Checkout): Promise<void> => {
    const commit = await looseCommitAt(at)
    if (!commit) throw new Error('The worktree changed branches or commits. Review it again.')
    if (!commit.on) throw new Error(`The detached worktree was kept, because no branch or tag has its commit ${commit.id}. Put a branch on it first.`)
    options.assertCommit?.(commit)
  }
  if (loose) await assertCommitStays(await worktreeEntryOf(target))

  const base = options.dropsMerged && entry.branch && entry.head ? await currentBranchOf(trees.find(tree => tree.isMain)?.path ?? main) : null
  const branchGoes = options.dropsBranch === true || base !== null && await containedIn(main, entry.head!, base)
  const removeFolder = await prepareRemoval(main, target)
  const { trash } = options, trashed: string[] = []
  let packages = false, reports: readonly string[] = []
  /** Why it stays, and which of its reports the Trash has all the same. */
  const inTrash = (): string => trashed.length ? ` ${named(trashed)} ${trashed.length === 1 ? 'is' : 'are'} in the Trash.` : ''
  const stays = (what: string, error?: unknown): WorktreeHeldError => new WorktreeHeldError({ holds: 'unknown', output: [], own: [], changed: [], repository: false,
    reason: `${what}${error === undefined ? '' : `: ${(error instanceof Error ? error.message : String(error)).replace(/\.$/, '')}`}.${inTrash()}`.slice(0, -1) }, trashed)
  /** All that decides. It is asked in the renamed folder, where nothing can be added by the old path any more. */
  const look = async (at: Checkout, last = true): Promise<void> => {
    const held = await options.reviewedInventory?.(at)
    if (!options.force && held && held.changeCount > 0) throw new WorktreeDirtyError(target, summarizeChanges(held.changes, held.ignored, held.ignoredCount))
    if (options.onlyOutput) {
      const found: WorktreeLook = options.verifyRemoval ? await worktreeLook(at, { branchGoes, trash: !!trash }) : { contents: await worktreeContents(at, { toShow: !last, branchGoes, trash: !!trash }), key: '' }
      if (found.contents.holds !== 'output') throw new WorktreeHeldError(found.contents)
      packages = found.contents.output.length > 0
      reports = found.contents.reports ?? []
      await options.verifyRemoval?.(entry, at, found)
    } else await options.verifyRemoval?.(entry, at)
    if (options.onlyOutput) { /* Looked at above, for more than Git asks. */ } else if (!options.force || options.manual) await assertGitWouldRemove(target, at, options.force && held ? { ...options, force: held.changeCount > 0, commits: true } : options)
    if (options.manual) {
      const blocked = await worktreeRemovalBlock(main, target, options.stateDir)
      if (blocked) throw new Error(blocked)
    }
    // Before the rename, the listing HEAD would be compared with was read a moment ago.
    if (!last) return
    // HEAD can move while the files are read, and none of the readings above holds it.
    await assertHead(entry, at)
    if (loose) await assertCommitStays(at)
    if (options.ownedBy) await assertOwnWorktree(path, options.ownedBy, at)
  }
  if (!options.verifyRemoval) {
    // What would be refused is refused where it stands, and its folder never moves. Nothing goes on the strength of this one.
    const pending = options.reviewedInventory || options.onlyOutput ? null : await changes(target)
    if (!options.force && pending && (pending.modified > 0 || pending.untracked > 0)) throw new WorktreeDirtyError(target, pending)
    await look(await worktreeEntryOf(target), false)
    await options.judged?.()
  }
  await removeFolder(at => look(at), () => {
    // The live owner is asked with nothing between this and the rename.
    options.assertUnused?.(target)
    assertWorktreeInPlace(path, target)
  }, trash && { work: async ({ folder }) => {
    for (const report of reports) {
      const at = join(folder, report).replace(/[\\/]$/, '')
      let again: Stats | undefined
      try {
        const was = lstatSync(at)
        await trash(at)
        again = lstatSync(at, { throwIfNoEntry: false })
        if (again && again.ino === was.ino && again.birthtimeMs === was.birthtimeMs) throw new Error('it is still there')
      } catch (error) { throw stays(`its test report (${report}) could not be moved to the Trash`, error) }
      // Something that still runs in the folder can make it again at once.
      const anew = again && stays(`its test report (${report}) is in the Trash, and a new ${report} stands there`)
      trashed.push(report)
      if (anew) throw anew
    }
  } }).catch((error: unknown) => {
    if (error instanceof WorktreeAsideError && !error.message.includes(inTrash())) error.message += inTrash()
    throw !trashed.length || error instanceof WorktreeHeldError || error instanceof WorktreeAsideError ? error : stays('it could not be removed', error)
  })
  return { branch: entry.branch, packages, ...(trashed.length ? { reports: trashed } : {}) }
}

/** Refuses when a worktree has left the branch and commit it was listed with. One with no commit yet has none to lose. */
export const assertHead = async (listed: { readonly head: string | null; readonly branch: string | null }, { folder, entry }: Checkout): Promise<void> => {
  if (!listed.head || /^0+$/.test(listed.head)) return
  // One program: naming a commit reads no setting that could run another, so it needs no private view of the repository.
  const { stdout } = await run('git', ['-C', entry, `--git-dir=${entry}`, `--work-tree=${folder}`, ...HARDENED_GIT_CONFIG, 'rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD'], { timeout: 30_000 })
    .catch(() => ({ stdout: '' }))
  if (stdout.trim().replace(/\r\n/g, '\n') !== `${listed.head}\n${listed.branch ? `refs/heads/${listed.branch}` : 'HEAD'}`) {
    throw new Error('The worktree changed branches or commits. Review it again.')
  }
}

/** Initialized or not, as Git asks it before it removes a worktree without `--force`. What only a submodule has is in no inventory. */
const submodulesIn = async (git: CheckoutReader, entry: string): Promise<boolean> => {
  let found = (await readdir(join(entry, 'modules')).catch(() => [])).length > 0
  await git.fields(['ls-files', '--stage', '-z'], line => { found ||= line.startsWith('160000 ') })
  return found
}
export const holdsSubmodules = (at: Checkout): Promise<boolean> => readCheckout(at, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, git => submodulesIn(git, at.entry))

/**
 * What `git worktree remove` checks itself without `--force`, and two things it
 * does not: a file that a checkout would write another way, and a commit only
 * the worktree's own history names. It is asked to forget a folder that has
 * already been moved aside, so it no longer looks. A file whose filter alone
 * could tell goes as Git lets it: this is a removal the person asked for.
 * `force` leaves out all but the files Git has only in part, which need their
 * own yes (`partlyInGit`), because Git's own words for the rest never name them.
 * `commits` leaves out the commits alone. Whoever sends either holds what goes
 * to what the person was shown (`inventory`).
 * `target` is the path the person knows, and `at` where the folder stands now.
 */
export const assertGitWouldRemove = async (target: string, at: Checkout, yes: { readonly force?: boolean; readonly commits?: boolean; readonly partlyInGit?: string } = {}): Promise<void> => {
  await readCheckout(at, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, async git => {
    const assertPartsMayGo = async (): Promise<void> => {
      const partly = await partlyInGit(git, read => read())
      if (partly && partly.id !== yes.partlyInGit) throw new WorktreePartlyInGitError(partly.files)
    }
    if (yes.force) return assertPartsMayGo()
    const submodules = await submodulesIn(git, at.entry)
    const entries = parsePorcelain(await git.run(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'])).map(entry => ({ path: entry.path, status: `${entry.index}${entry.worktree}` }))
    if (entries.length) throw new WorktreeDirtyError(target, summarizeChanges(entries, [], 0))
    await assertPartsMayGo()
    const commits = yes.commits ? [] : await unnamedCommits(git, read => read())
    if (commits.length) throw new Error(`The worktree at ${target} has ${plural(commits.length, 'commit')} that no branch has (${named(commits.map(shortCommit))}), so nothing was deleted. Make a branch or a tag for ${commits.length === 1 ? 'it' : 'them'} first.`)
    if (submodules) throw new Error(`The worktree at ${target} contains submodules, so nothing was deleted. To delete it, archive its conversation and choose Discard worktree there.`)
  }).catch((error: unknown) => {
    throw error instanceof GitWarning ? new Error(`Git could not read all of the worktree at ${target}, so nothing was deleted. ${gitSaid(error)}`, { cause: error }) : error
  })
}

/**
 * Brings a worktree's work back to the main checkout: the branch is checked
 * out there, and the side checkout goes.
 *
 * **Checkout, not merge.** "Hand it back to local" means *stop doing this in a
 * separate checkout and do it here* — the branch travels intact, no history is
 * folded into whatever the main tree happened to be on, and nothing is
 * created that a person did not ask for. Folding one branch into another is a
 * different verb and the history pane already has it.
 *
 * A removal is only safe on a clean tree, which is why uncommitted work is
 * refused here with the same error `remove` raises. What Git would refuse the
 * switch for is asked before anything moves (`assertWouldSwitch`). A checkout
 * can still fail, for something nobody could know (a filter that fails, a full
 * disk), and what Git ignores in the worktree, an `.env` or a database, exists
 * nowhere else. So the folder is only set aside, and gives up its branch, until
 * the main checkout has it (`First`); where that fails it goes back as it was.
 * A switch git reports as failed after making it — a failing post-checkout
 * hook — completes, with git's words as `warning`; so does one whose worktree
 * cannot go after it, because somebody saved something there.
 *
 * Only worktrees HarnessDesk created, as with `remove`: the person's own
 * checkouts are theirs to move. The method handler also confines the
 * repository to the ones opened here, and holds the move while a
 * conversation in the worktree is working.
 */
export const bringHome = async (
  path: string,
  options: BringHomeOptions,
): Promise<HostResult<'worktree/bringHome'>> => {
  const main = await repositoryRoot(path)
  if (!main) throw new Error(`${path} is not a git worktree.`)
  return withGitMutation(main, () => bringHomeInCheckout(path, main, options))
}

interface BringHomeOptions {
  readonly stateDir: string
  readonly names?: readonly string[]
  /** The `id` of the files Git has only in part that the person said may go. */
  readonly partlyInGit?: string
  /** The `id` of what the person was shown (`shownAt`): its branch, its commit, and what Git ignores there. Null when nobody was, which moves nothing. */
  readonly expect?: string | null
  /** Throws while a conversation works in the folder: asked when its turn in the queue comes, and again with nothing between it and the removal. */
  readonly assertUnused?: (target: string) => void
}

/** The main checkout would not take the branch. Said as it is: nothing has moved. */
class SwitchRefusedError extends Error {}

/** What Git stops half way in, by the file it leaves for it. A rebase has files of the others too. A switch would drop the last three without a word. */
const HALF_WAY = [['rebase-merge', 'a rebase'], ['rebase-apply/applying', 'applying patches'], ['rebase-apply', 'a rebase'],
  ['MERGE_HEAD', 'a merge'], ['CHERRY_PICK_HEAD', 'a cherry-pick'], ['REVERT_HEAD', 'a revert']] as const
/** Where files of Git's own are in a checkout, `.git` being a folder there or not. */
const gitPaths = async (main: string, files: readonly string[]): Promise<string[]> =>
  (await git(main, ['rev-parse', ...files.flatMap(file => ['--git-path', file])])).split(/\r?\n/).filter(Boolean).map(path => resolve(main, path))

/** How long another Git command may take that is only passing, as `git status` in an agent's hands is. */
const LOCK_TRIES = 6, LOCK_PAUSE_MS = 250
const lockPause = (): Promise<void> => new Promise(done => setTimeout(done, LOCK_PAUSE_MS))
const lockedWords = (name: string, lock: string): string =>
  `Another Git command is at work in ${name}, so nothing moved. If no Git is running there, delete ${lock}.`

/**
 * Throws when the main checkout would not take `branch`, or would lose
 * something by it. Git can be asked in earnest only once the worktree is set
 * aside, so everything it refuses for is asked now: an edit to a file the
 * branch changed too, commits the switch would leave on no branch, a merge or
 * the like that it would forget, a Git command still at work there, and then
 * Git itself, which tries the switch on a copy of its index and writes no file.
 */
const assertWouldSwitch = async (main: string, branch: string): Promise<void> => {
  const name = basename(main), revision = `refs/heads/${branch}`
  const refuse = (error: unknown): never => { throw new SwitchRefusedError(error instanceof Error ? error.message : String(error), { cause: error }) }
  // First, because a conflict in the middle of it reads as an edit too, and this is what to do about both.
  const [index = '', ...halfWay] = await gitPaths(main, ['index', ...HALF_WAY.map(([file]) => file)])
  const doing = HALF_WAY.find((_, at) => existsSync(halfWay[at]!))
  if (doing) refuse(`${name} is in the middle of ${doing[1]}. Finish or abort it there first.`)
  await assertEditsLeaveRoom(main, revision, branch).catch(refuse)
  const left = await commitsLeft(main, revision).catch(refuse)
  if (left) refuse(`${name} is on no branch and has ${plural(left.count, 'commit')} no branch has, so nothing moved. Name a branch there first.`)
  const lock = `${index}.lock`
  for (let tries = LOCK_TRIES; existsSync(lock); tries--) tries ? await lockPause() : refuse(lockedWords(name, lock))
  // With no commit or no index yet there is nothing the branch could write over, and new files were asked about before this.
  if (!existsSync(index) || !await git(main, ['rev-parse', '-q', '--verify', 'HEAD']).catch(() => '')) return
  const scratch = await mkdtemp(join(tmpdir(), 'hd-switch-'))
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') }
    await copyFile(index, env.GIT_INDEX_FILE)
    const tried = (...args: string[]) => run('git', ['-C', main, '-c', 'core.fsmonitor=false', ...args], { env, timeout: CHECKOUT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 })
    // A file that was only touched is not an edit. Git answers 1 where there are edits, which is no reason yet.
    await tried('update-index', '-q', '--refresh').catch(() => {})
    await tried('read-tree', '--dry-run', '-m', '-u', 'HEAD', revision)
      .catch((error: unknown) => refuse(`${name} could not switch to ${branch}, so nothing moved. ${gitSaid(error)}`))
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

const bringHomeInCheckout = async (
  path: string,
  main: string,
  options: BringHomeOptions,
): Promise<HostResult<'worktree/bringHome'>> => {
  const target = await canonical(path)
  options.assertUnused?.(target)
  const trees = await list(main, options.stateDir)
  const entry = trees.find((candidate) => samePath(candidate.path, target))
  if (!entry) throw new Error(`${path} is not a worktree of ${main}.`)
  if (entry.isMain) throw new Error(`${path} is the main checkout; it is already home.`)
  // The header offers this only on HarnessDesk's own worktrees, but this is
  // the boundary, and anything that can name a path on the wire reaches it.
  if (!entry.managed) {
    throw new Error(`${path} was not created by HarnessDesk; move its branch to the main checkout with git yourself.`)
  }
  if (!entry.branch) {
    throw new Error(
      `${path} is not on a branch, so there is nothing to check out in the main checkout. Make a branch there first.`,
    )
  }

  const claim = { root: main, names: options.names ?? [] }
  await assertOwnWorktree(path, claim)
  const nothingMoved = (error: unknown): never => {
    // Said the same way as at every other removal, and with the code that makes the window ask again.
    if (error instanceof WorktreePartlyInGitError || error instanceof NotAsShownError || error instanceof SwitchRefusedError || error instanceof WorktreeAsideError) throw error
    throw new Error(`${basename(main)} could not remove the worktree at ${target}, so nothing moved. ${error instanceof Error ? error.message : String(error)}`)
  }
  let ignored: readonly string[] = []
  const assertAsShown = async (at: Checkout): Promise<void> => {
    if (options.expect === null) throw new NotAsShownError('Look again before you bring it back.')
    const now = await shownAt(at)
    if (options.expect !== undefined && options.expect !== now.id) throw new NotAsShownError()
    ignored = now.ignored
  }
  await worktreeEntryOf(target).then(assertAsShown).catch(nothingMoved)
  // Uncommitted work would be destroyed by the removal below, and the
  // removal is not optional. Same refusal as `remove`, so both surfaces word
  // the loss identically — and there is no `force` here at all: discarding
  // the work is the opposite of bringing it back.
  const pending = await changes(target)
  if (pending.modified > 0 || pending.untracked > 0) throw new WorktreeDirtyError(target, pending)

  const from = await currentBranchOf(main)
  // Refuse before removal, while both checkouts still have their local files.
  await assertIgnoredFilesPreserved(main, [`refs/heads/${entry.branch}`])
  const { branch } = entry, twin = trees.find((other) => other !== entry && other.branch === branch)
  if (twin) throw new Error(`${branch} is checked out at ${twin.path} too, so ${basename(main)} could not switch to it and nothing moved.`)
  await assertWouldSwitch(main, branch)
  const removeFolder = await prepareRemoval(main, target).catch(nothingMoved)
  const look = async (at: Checkout): Promise<void> => {
    await assertGitWouldRemove(target, at, options)
    await assertHead(entry, at)
    await assertOwnWorktree(path, claim, at)
  }
  await worktreeEntryOf(target).then(look).catch(nothingMoved)
  const warnings: string[] = []
  let switched = false, stays = false
  const work = async (at: Checkout): Promise<void> => {
    for (let tries = LOCK_TRIES; !switched; tries--) {
      try {
        await personGit(main, ['checkout', '--no-overwrite-ignore', branch], CHECKOUT_TIMEOUT_MS)
        switched = true
      } catch (error) {
        const said = gitSaid(error), locked = /index\.lock/.test(said)
        // A post-checkout hook runs after the switch, and git returns its exit
        // status as checkout's own: a failing hook reads as a refusal that did
        // not happen. Where the main checkout is now is the answer — and what git
        // said is still the person's to read.
        if ((await currentBranchOf(main)) === branch) {
          switched = true
          warnings.push(`${basename(main)} is on ${branch}, but git reported a failure after switching: ${said}`)
        } else if (locked && tries) await lockPause() // Git takes the lock before it writes anything.
        else throw new SwitchRefusedError(locked ? lockedWords(basename(main), (await gitPaths(main, ['index.lock']))[0]!) : `${basename(main)} could not switch to ${branch}, so the worktree stays as it was. ${said}`, { cause: error })
      }
    }
    // A program that still works in the folder had all this time to save something there.
    await assertGitWouldRemove(target, at, options)
    await assertHead({ head: entry.head, branch: null }, at)
    const more = (await shownAt(at)).ignored.filter(path => !ignored.includes(path))
    if (more.length) throw new Error(`Something was saved there meanwhile: ${named(more)}.`)
  }
  // The first thing this changes, and it can be refused — a locked worktree,
  // a submodule, a file written in between — before anything has moved.
  await removeFolder(async at => {
    await look(at)
    await assertAsShown(at)
    // Again, last of all: the main checkout is worked in while the worktree is read.
    await assertWouldSwitch(main, branch)
  }, () => {
    options.assertUnused?.(target)
    assertWorktreeInPlace(path, target)
  }, { branch, work }).catch((error: unknown) => {
    if (!switched) nothingMoved(error)
    stays = true
    const why = error instanceof WorktreeDirtyError ? `Something was saved there meanwhile: ${named(error.changes.files)}.` : error instanceof Error ? error.message : String(error)
    warnings.push(`${basename(main)} is on ${branch}, but its worktree stays${error instanceof WorktreeAsideError ? '' : ` at ${target}`}, on no branch. ${why}`)
  })
  return { branch, from, root: main, ...(warnings.length ? { warning: warnings.join(' ') } : {}), ...(stays ? { stays: true as const } : {}) }
}

export const branchExists = async (root: string, branch: string): Promise<boolean> =>
  git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).then(() => true, (error: unknown) => {
    if ((error as { code?: number }).code === 1) return false
    throw error
  })

/** The namespace every branch a conversation's worktree is cut on lives in (`create`). */
export const SESSION_BRANCH_PREFIX = 'harnessdesk/'

/** Every local branch's tip, by short name. */
const branchTips = async (main: string): Promise<Map<string, string>> => {
  const listed = await git(main, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads/'])
  const tips = new Map<string, string>()
  for (const line of listed.split(/\r?\n/)) {
    const at = line.indexOf(' ')
    if (at > 0 && line.slice(at + 1).startsWith('refs/heads/')) tips.set(line.slice(at + 1 + 'refs/heads/'.length), line.slice(0, at))
  }
  return tips
}

/** Whether `base`, a branch or the commit it was at, already has the commit `tip`, as `git branch -d` asks before deleting. */
const containedIn = async (main: string, tip: string, base: string | RefAt): Promise<boolean> =>
  git(main, ['merge-base', '--is-ancestor', tip, typeof base === 'string' ? `refs/heads/${base}` : base.at]).then(() => true, (error: unknown) => {
    if ((error as { code?: number }).code === 1) return false
    throw error
  })

/**
 * The session branches among `names` that no worktree has checked out, with
 * whether the main checkout's branch already has them. A name outside
 * `SESSION_BRANCH_PREFIX`, or one git no longer has, is left out.
 */
export const sessionBranchFacts = async (root: string, names: readonly string[], stateDir: string): Promise<{
  readonly main: string
  readonly base: string | null
  readonly branches: readonly { readonly name: string; readonly tip: string; readonly merged: boolean }[]
}> => {
  const main = await repositoryRoot(root)
  if (!main) throw new Error(`${root} is not a git repository.`)
  const listed = await list(main, stateDir)
  const base = await currentBranchOf(listed.find((entry) => entry.isMain)?.path ?? main)
  const checkedOut = new Set(listed.map((entry) => entry.branch).filter((branch): branch is string => branch !== null))
  for (const held of (await branchHolds((await commonDir(main))!)).keys()) checkedOut.add(held)
  const tips = await branchTips(main)
  const branches: { name: string; tip: string; merged: boolean }[] = []
  for (const name of [...new Set(names)].sort()) {
    const tip = tips.get(name)
    if (!name.startsWith(SESSION_BRANCH_PREFIX) || tip === undefined || checkedOut.has(name)) continue
    branches.push({ name, tip, merged: base !== null && await containedIn(main, tip, base) })
  }
  return { main, base, branches }
}

/**
 * Deletes one session branch, with `git branch -d`'s care and none of its
 * reach: only a branch under `SESSION_BRANCH_PREFIX` that `isSession` vouches
 * for, never one a worktree has checked out or has to come back to after a
 * rebase or a bisect (a folder deleted by hand still counts until git prunes
 * it), never an alias, only while it still points at `tip` (the
 * commit the person was shown; omitted, whatever it points at now), and
 * without `force` only when the main checkout's branch already has that
 * commit. `-d` measures against the branch's upstream when it has one; a
 * session branch pushed for review has one, and "merged" here means merged
 * where the work goes, so the check is this one. The ref goes in one change
 * that holds all this was decided on, then its configuration (`dropBranch`).
 * Where that is no longer so, it is decided anew, once.
 */
export const deleteSessionBranch = async (
  root: string,
  branch: { readonly name: string; readonly tip?: string },
  options: { readonly force?: boolean; readonly stateDir: string; readonly isSession: (name: string) => boolean
    /** Nobody was asked: it stays as well while only its own history names a commit, or that cannot be read. */
    readonly keepsCommits?: boolean },
): Promise<void> => {
  const main = await repositoryRoot(root)
  if (!main) throw new Error(`${root} is not a git repository.`)
  const { name } = branch
  if (!name.startsWith(SESSION_BRANCH_PREFIX) || !options.isSession(name)) {
    throw new Error(`${name} is not a branch a conversation's worktree was cut on, so it is not deleted from here.`)
  }
  const decided = async (): Promise<BranchGrounds & { readonly common: string }> => {
    const listed = await list(main, options.stateDir)
    const holder = listed.find((entry) => entry.branch === name)
    if (holder) throw new Error(`${name} is checked out in ${holder.path}, so it stays.`)
    const common = await commonDir(main)
    if (common === null) throw new Error(`Git’s own folder for ${main} could not be read, so ${name} stays.`)
    const hold = (await branchHolds(common)).get(name)
    if (hold) throw new Error(`${name} ${heldWords(hold)}, so it stays.`)
    const tips = await branchTips(main), tip = tips.get(name)
    let on: readonly RefAt[] = [], history: ReadonlySet<string> | null = null
    if (tip === undefined) throw new Error(`${name} is already gone.`)
    if (branch.tip !== undefined && tip !== branch.tip) throw new Error(`${name} has moved since the list was read. Look again before deleting it.`)
    if (!options.force) {
      const base = await currentBranchOf(listed.find((entry) => entry.isMain)?.path ?? main)
      if (base === null) throw new Error(`The main checkout is not on a branch, so whether ${name} is merged cannot be told. It stays.`)
      on = [{ ref: `refs/heads/${base}`, at: tips.get(base) ?? '' }]
      if (!await containedIn(main, tip, on[0]!)) throw new Error(`${name} has commits ${base} does not have, so it stays unless you delete it anyway.`)
    }
    if (options.keepsCommits) {
      const own = (await readCheckout({ folder: main, entry: common }, { timeout: 30_000 }, view => branchHistories(view, common, [name], on))).get(name)
      if (!own) throw new Error(`Git has no record of the commits ${name} was at, so it stays.`)
      if (own.alone.length) throw new Error(`Only ${name} still has ${named(own.alone.map(shortCommit))}, so it stays.`)
      on = own.on
      history = own.names
    }
    return { name, tip, on, history, common }
  }
  await withGitMutation(main, async () => {
    const drop = async (): Promise<unknown> => {
      const { common, ...grounds } = await decided()
      return dropBranch(main, common, grounds, await gitCommandsOff(main)).then(() => null, (error: unknown) => error)
    }
    const refused = await drop() && await drop()
    if (refused) throw refused
  })
}

/**
 * Recreate the same managed path from its retained branch; no new branch. One
 * that is cut off leaves nothing, so that it can be tried again. Returns what
 * the project's own hook said when that failed after Git had made the worktree:
 * it is there and whole all the same.
 */
export const restore = async (root: string, path: string, branch: string, stateDir: string, timeoutMs = CHECKOUT_TIMEOUT_MS): Promise<string | null> => {
  const home = await worktreeHomePath(root, stateDir)
  // The checkout is absent, but a saved alias can still resolve through its parent.
  const target = await worktreeEntryPath(path)
  if (!isManagedWorktree(target, home)) throw new Error('That path is not a managed worktree.')
  await mkdir(home, { recursive: true })
  const free = await isFree(target)
  const hook = await personGit(root, ['worktree', 'add', target, branch], timeoutMs).then(() => null, async (error: unknown) => {
    const whole = free && await isComplete(target)
    if (whole) return gitSaid(error)
    const left = free ? await leftAfter(root, target) : ''
    throw new WorktreeStaysAway(`${left ? `a folder with some of its files stands at ${target}, and ` : ''}Git could not make its worktree again: ${gitSaid(error).replace(/\.$/, '')}`,
      `The worktree could not be put back: ${gitSaid(error)}${left}`, { cause: error })
  })
  await noteWritten(target)
  return hook
}

/** Nothing stands there. An empty folder is as good as none; Git makes the worktree in it. */
const isFree = (target: string): Promise<boolean> =>
  readdir(target).then(names => names.length === 0, error => (error as NodeJS.ErrnoException).code === 'ENOENT')

/** Clears what a failed put-back left, or says why it stays, as the end of a message. */
const leftAfter = (root: string, target: string): Promise<string> => discardHalfMade(root, target).then(() => '', (error: unknown) =>
  ` A folder stands at ${target} and was left as it is${error instanceof WorktreeHeldError ? `, because ${whyKept(error.contents)}` : ''}.`)

/** Git keeps an entry locked with this word until its files are all there. */
const isUnfinished = async (entry: string): Promise<boolean> =>
  (await readFile(join(entry, 'locked'), 'utf8').catch(() => '')).trim() === 'initializing'

/** Whether `worktree add` got to the end before it reported a failure: a hook that fails after it does the same. */
const isComplete = async (target: string): Promise<boolean> => {
  try {
    const { entry } = await worktreeEntryOf(target)
    return !await isUnfinished(entry) && !(await git(target, ['ls-files', '--deleted', '-z'])).length
  } catch { return false }
}

/**
 * A put-back that a quit or a crash cut off left a folder with some of its
 * files, which Git still calls unfinished. True once that is out of the way.
 * Git writes the index when all the files are there, so with one the checkout
 * is whole, or the person has finished it: then it is a worktree like any
 * other, and is used as it stands.
 */
export const clearHalfRestored = async (main: string, path: string): Promise<boolean> => {
  const target = await worktreeEntryPath(path)
  const found = await worktreeEntryOf(target).catch(() => null)
  if (!found || !await isUnfinished(found.entry)) return false
  // The Git that writes it can outlive the desk that asked for it.
  if (Date.now() - (await stat(join(found.entry, 'locked'))).mtimeMs < CHECKOUT_TIMEOUT_MS) throw new WorktreeStaysAway('its worktree is still being put back', 'The worktree is still being put back. Try again in a few minutes.')
  if (await lstat(join(found.entry, 'index')).then(() => true, () => false)) {
    await rm(join(found.entry, 'locked'), { force: true })
    return false
  }
  await discardHalfMade(main, target).catch((error: unknown) => {
    if (!(error instanceof WorktreeHeldError)) throw error
    throw new WorktreeStaysAway(`its worktree at ${path} was put back only in part, and stays as it is because ${whyKept(error.contents)}`,
      `The worktree at ${path} was put back only in part, and it stays as it is, because ${whyKept(error.contents)}.`, { cause: error })
  })
  return true
}

/**
 * What git ignores in a checkout, as its porcelain names it: one entry per
 * ignored file, or per directory ignored whole (`node_modules/`). Empty when
 * the listing cannot be read — it only ever words a message.
 */
const ignoredIn = async (path: string): Promise<string[]> => {
  try {
    // Keep ignored directories collapsed, even when the user's status preference
    // hides untracked files (which would also hide every ignored entry).
    const porcelain = await git(path, ['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=normal'])
    return parsePorcelain(porcelain)
      .filter((entry) => entry.index === '!' && entry.worktree === '!')
      .map((entry) => entry.path)
  } catch {
    return []
  }
}

/** A few names and a count, for a sentence rather than a listing. */
const named = (entries: readonly string[]): string =>
  entries.length <= 5 ? entries.join(', ') : `${entries.slice(0, 5).join(', ')} and ${entries.length - 5} more`

/** The branch a checkout is on, or null when it is detached. */
const currentBranchOf = async (root: string): Promise<string | null> => {
  try {
    const name = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
    return name === 'HEAD' || name === '' ? null : name
  } catch {
    return null
  }
}
