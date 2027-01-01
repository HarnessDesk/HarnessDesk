import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { promisify } from 'node:util'

import { shellCommandOf, shellWrittenPaths, unwrapGitCommand, type FileChange, type Turn } from '@harnessdesk/protocol'
import { FolderAbsentError, folderAbsence } from './folder-absence.js'
import { HARDENED_GIT_CONFIG } from './git-hardening.js'
import { readGit } from './git-read.js'
import { isSha, reviewBaseRef } from './git-revision.js'
import { gitReason } from './git-reason.js'
import { withGitMutation } from './git-mutation.js'
import { assertIgnoredFilesPreserved } from './git-ignored.js'
import { ConfinedTree } from './confined-tree.js'
import { canonicalTarget, isWithinPath } from './path-confinement.js'

/**
 * The few things the host does *to* a repository, as opposed to reading it
 * (`git.ts`). Each one is narrow on purpose: undo or redo exactly one turn's
 * edits, list branches, check one out. Nothing here stashes, resets, or
 * touches a branch the user did not name — the checkpoint plugin's reasoning ("a plugin
 * that can roll the working tree back is a plugin that can destroy work")
 * applies to the host too, so every mutation refuses rather than guesses.
 */

const run = promisify(execFile)

/** `signal`, on top of the 20s timeout, kills this process early rather than leaving it to run the full 20s (`topLevel`, #948). */
const personGit = async (root: string, args: readonly string[], signal?: AbortSignal): Promise<string> => {
  const { stdout } = await run('git', ['-C', root, ...args], {
    timeout: 20_000,
    maxBuffer: 32 * 1024 * 1024,
    ...(signal ? { signal } : {}),
  })
  return stdout
}

/** Background reads use the hardened configuration; requested writes keep their own runner. */
const git = async (root: string, args: readonly string[], signal?: AbortSignal): Promise<string> =>
  (await readGit(root, args, { signal, timeout: 20_000, maxBuffer: 32 * 1024 * 1024 })).stdout

export class RevertError extends Error {
  /**
   * Files a refusal left changed. A refused pass takes its own steps back, so
   * this is set only when that failed too: the interface must tell "refused,
   * nothing changed" from a turn left half changed, and never let the only
   * card that knows the turn be put away over the second.
   */
  wireData?: { readonly reverted: readonly string[] }

  /**
   * Named on the wire only when there *is* a way out — when leaving the
   * unrecoverable files out would still put something back. The interface
   * offers that second choice off this code rather than off the sentence,
   * which would break the first time the sentence was improved
   * (`packages/protocol/src/errors.ts` sets the convention).
   */
  wireCode?: string

  constructor(
    message: string,
    /** Files the refusal left changed — empty unless taking the pass back failed. */
    readonly reverted: readonly string[],
    /**
     * Files this undo cannot put back at all, because the agent recorded no
     * content for them. Named in the message too — this is the same list,
     * readable without parsing English.
     */
    readonly unrecoverable: readonly string[] = [],
    /** Whether the rest of the turn could still be put back without them. */
    recoverable = false,
  ) {
    super(message)
    this.name = 'RevertError'
    if (unrecoverable.length > 0 && recoverable) this.wireCode = 'turnPartlyUnrecoverable'
    if (reverted.length > 0) this.wireData = { reverted: [...reverted] }
  }
}

/**
 * A path with its symlinks resolved (macOS's /var is /private/var; git reports
 * the real one), whether or not the file itself still exists.
 */
const canonical = async (path: string): Promise<string> => {
  try {
    return await realpath(path)
  } catch {
    const parent = await realpath(dirname(path)).catch(() => dirname(path))
    return join(parent, basename(path))
  }
}

/** Paths in a patch are relative to the repository root, wherever the session ran. */
const locate = async (root: string, top: string, path: string): Promise<{ absolute: string; inRepo: string }> => {
  const absolute = await canonicalTarget(isAbsolute(path) ? path : join(root, path))
  if (!isWithinPath(top, absolute) || absolute === top) throw new Error('A reported file resolves outside the repository or names its root.')
  return { absolute, inRepo: relative(top, absolute).replace(/\\/g, '/') }
}

/** Which way a turn's edits are being applied. */
export type TurnDirection = 'undo' | 'redo'

/** What one pass did, and what it deliberately did not do. */
export interface TurnApplied {
  /** Paths, relative to the repository, that were put back or written again. */
  readonly files: string[]
  /**
   * Deletions left out on purpose: the agent recorded no content for them, so
   * there is nothing to put back. Empty unless the caller asked for them to be
   * skipped — without that, one of these refuses the whole pass.
   */
  readonly skipped: string[]
}

/**
 * `git apply` of one patch — reversed for an undo, forward for a redo —
 * checked first so a stale file refuses whole.
 */
const applyPatch = async (root: string, patch: string, direction: TurnDirection): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-revert-'))
  const file = join(dir, 'turn.patch')
  const reverse = direction === 'undo' ? ['-R'] : []
  try {
    await writeFile(file, patch.endsWith('\n') ? patch : `${patch}\n`)
    await git(root, ['apply', ...reverse, '--check', '--whitespace=nowarn', file])
    await personGit(root, ['apply', ...reverse, '--whitespace=nowarn', file])
  } finally {
    /* A leftover temporary file is not the caller's failure: once `git apply`
       has run, the tree has changed, and reporting otherwise would let a
       refused pass believe it had nothing of this step to take back. */
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** A git-format patch for one update, as the agent reported its hunks. */
const patchFor = (inRepo: string, change: FileChange): string =>
  `--- a/${inRepo}\n+++ b/${inRepo}\n${change.diff}`

/**
 * Puts back what one turn changed, and nothing else — or, going the other
 * way, writes it again after an undo.
 *
 * The turn's aggregated diff (git-format, from the backend) is applied in a
 * single `git apply`, reversed for an undo, which is all-or-nothing. Without
 * one, each reported change is handled on its own, in reverse order for an
 * undo and in the agent's order for a redo: an update through its hunks; a
 * file the direction removes taken away only while its content is still
 * exactly what the agent left there; a file the direction writes put back
 * only while nothing else occupies the path. A file the user has touched
 * since stops the pass there, and what the pass had already changed is taken
 * back, so a refusal changes nothing either way. Only when taking a step back
 * fails does the error name what is still changed.
 *
 * A redo is not a second undo of the undo: it applies the same recorded diff
 * forward, so a turn can be put back and taken away as often as the working
 * tree still matches, and never more than once at a time.
 *
 * One refusal has a second door. An undo of a turn holding a deletion the
 * agent recorded no content for refuses whole, because writing that back as an
 * empty file is the loss an undo exists to prevent — and `skipUnrecoverable`
 * asks for the rest of the turn instead, naming what it left out. It is the
 * caller's explicit second choice, never a fallback: the default stays the
 * refusal (#237).
 */
export const applyTurn = async (
  root: string,
  turn: Turn,
  direction: TurnDirection = 'undo',
  options: { readonly skipUnrecoverable?: boolean } = {},
): Promise<TurnApplied> => {
  const changes = turn.items.flatMap((item) => (item.type === 'fileChange' ? item.changes : []))
  if (changes.length === 0) throw new RevertError('This turn did not change any files.', [])
  const top = await canonical((await topLevel(root)) ?? root)
  // Resolve every reported target before applying even the first step, and
  // retain those targets rather than following a link again during the pass.
  const targets = new Map<FileChange, Awaited<ReturnType<typeof locate>>>()
  try {
    for (const change of changes) targets.set(change, await locate(root, top, change.path))
  } catch (error) {
    throw new RevertError(`${describeGit(error)} Nothing was changed.`, [])
  }
  const paths = [...new Set([...targets.values()].map((target) => target.inRepo))]

  if (turn.diff && turn.diff.trim().length > 0) {
    try {
      await applyPatch(top, turn.diff, direction)
      /* Nothing is skipped here even when asked: the aggregated diff carries
         the deleted file's content itself, so there is no blank deletion to
         step around. It is also why the refusal below can only arise without
         one, which is why this path needs no second choice. */
      return { files: paths, skipped: [] }
    } catch (error) {
      throw new RevertError(
        direction === 'undo'
          ? `Could not put the files back: ${describeGit(error)}. Nothing was changed.`
          : `Could not write the files again: ${describeGit(error)}. Nothing was changed.`,
        [],
      )
    }
  }

  /* A deletion is put back from what the agent recorded of the file, and an
     agent may record nothing: Codex reports a deleted file with an empty diff.
     Writing that back "restored" an empty file where the real one had been —
     the loss an undo exists to prevent, reported as success (#29). Refused up
     front, before anything is touched, so nothing is half put back. A file
     that really was empty is refused too; it is the one that costs nothing to
     make again. */
  let pending = changes
  let skipped: string[] = []
  if (direction === 'undo') {
    const blank = changes.filter((change) => change.kind.type === 'delete' && change.diff === '')
    if (blank.length > 0) {
      const names = [...new Set(blank.map((change) => targets.get(change)!.inRepo))]
      const rest = changes.filter((change) => !blank.includes(change))
      const said = `the agent recorded no content for ${names.length === 1 ? 'it' : 'them'}`
      /* The refusal stands as the default. What it lacked was a second door:
         a person who wants the recoverable half — the updates, and the
         deletions that *were* recorded — had no way to ask for it, and the
         refusal already knew exactly what it would be leaving out (#237). */
      if (!options.skipUnrecoverable) {
        throw new RevertError(
          `Cannot put back ${names.join(', ')}: ${said}. Nothing was changed.`,
          [],
          names,
          rest.length > 0,
        )
      }
      // Asked to skip them, with nothing else in the turn: there is no
      // recoverable half to put back, and saying so beats reporting success.
      if (rest.length === 0) {
        throw new RevertError(
          `Cannot put back ${names.join(', ')}: ${said}, and this turn changed nothing else. Nothing was changed.`,
          [],
          names,
          false,
        )
      }
      pending = rest
      skipped = names
    }
  }

  /* What this pass has changed so far, in order, so a refusal can take it
     back: the aggregated diff is all-or-nothing through `git apply`, and the
     per-file pass is held to the same promise by undoing its own steps. A
     half-changed turn is the one state no card can finish or reverse — a
     second Undo stops on the files already put back, and Redo is not offered
     for a turn that was never put back whole. */
  const steps: Array<{ readonly path: string; readonly undoStep: () => Promise<void> }> = []
  const done: string[] = []
  const tree = await ConfinedTree.open(top)
  const readRecorded = async (path: string, expected: string, mismatch: string): Promise<string | null> => {
    try { return await tree.read(path, Buffer.byteLength(expected), { preserveBOM: true }) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'HD_TREE_TOO_BIG') throw new Error(mismatch)
      throw error
    }
  }
  for (const change of direction === 'undo' ? [...pending].reverse() : pending) {
    const { inRepo: path } = targets.get(change)!
    // An undo takes an added file away and writes a deleted one back; a redo
    // does the opposite. Either way the file must still be what the agent
    // left, or the pass refuses rather than overwriting somebody's work.
    const removes = change.kind.type === (direction === 'undo' ? 'add' : 'delete')
    try {
      if (change.kind.type === 'update') {
        await applyPatch(top, patchFor(path, change), direction)
        steps.push({ path, undoStep: () => applyPatch(top, patchFor(path, change), direction === 'undo' ? 'redo' : 'undo') })
      } else if (removes) {
        const blankDeletion = "it can't be deleted again: the agent recorded nothing of it, so what's there now can't be told from what it deleted"
        const current = await readRecorded(path, change.diff,
          change.kind.type === 'delete' && change.diff === '' ? blankDeletion : 'it has been edited since the agent wrote it')
        if (current === null) continue // already gone
        /* A deletion the agent recorded nothing of can't be checked: what's
           there now can't be told from what it deleted (review of #153). Not
           an empty file either, which matched the nothing recorded and went
           (review of #238, round 1). Said of "it": the sentence around it
           names the file. */
        if (change.kind.type === 'delete' && change.diff === '') {
          throw new Error(blankDeletion)
        }
        if (current !== change.diff) throw new Error('it has been edited since the agent wrote it')
        await tree.removeFile(path, current)
        steps.push({
          path,
          // Written back only while the path is still empty: something put
          // there since is somebody's work, and the take-back refuses it.
          undoStep: () => tree.createFile(path, current, 0o666 & ~process.umask()),
        })
      } else {
        const current = await readRecorded(path, change.diff, 'it exists again; not overwriting it')
        if (current === change.diff) continue // already there
        if (current !== null) throw new Error('it exists again; not overwriting it')
        await tree.createFile(path, change.diff, 0o666 & ~process.umask())
        steps.push({
          path,
          // Taken away only while it is still exactly what this pass wrote.
          undoStep: async () => {
            const now = await readRecorded(path, change.diff, 'it has changed since this pass wrote it')
            if (now !== change.diff) throw new Error('it has changed since this pass wrote it')
            await tree.removeFile(path, change.diff)
          },
        })
      }
      if (!done.includes(path)) done.push(path)
    } catch (error) {
      const detail = (error as NodeJS.ErrnoException).code === 'HD_TREE_PLATFORM'
        ? 'Workspace file changes for per-file undo and redo are supported on macOS and Linux'
        : describeGit(error)
      const why = `Stopped at ${path}: ${detail}.`
      // Taken back newest first, the way they were stacked.
      while (steps.length > 0) {
        const step = steps[steps.length - 1]!
        try {
          await step.undoStep()
          steps.pop()
        } catch (undoError) {
          const still = [...new Set(steps.map((kept) => kept.path))]
          throw new RevertError(
            `${why} Could not take back ${step.path} (${describeGit(undoError)}), so ${direction === 'undo' ? 'these are still put back' : 'these are still written'}: ${still.join(', ')}.`,
            still,
          )
        }
      }
      throw new RevertError(`${why} Nothing was changed.`, [])
    }
  }
  return { files: done, skipped }
}

/** One turn's edits taken off disk — its diff, reversed. */
export const revertTurn = async (root: string, turn: Turn): Promise<string[]> =>
  (await applyTurn(root, turn, 'undo')).files

/** The same edits written again after an undo — its diff, forward. */
export const reapplyTurn = async (root: string, turn: Turn): Promise<string[]> =>
  (await applyTurn(root, turn, 'redo')).files

const describeGit = (error: unknown): string => {
  // No Git on this computer: say that, not the name of the call that failed.
  const failure = error as NodeJS.ErrnoException | null
  if (failure?.code === 'ENOENT' && failure.syscall === 'spawn git') return 'Git is not installed'
  const text = error instanceof Error ? error.message : String(error)
  // execFile puts git's stderr into the message after the command line; keep the reason.
  const line = text
    .split('\n')
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith('error:') || entry.startsWith('fatal:'))
  return (line ?? text).replace(/^(error|fatal):\s*/, '')
}

// ---------------------------------------------------------------- branches

export interface Branch {
  readonly name: string
  readonly current: boolean
  /** Last commit time, epoch milliseconds. */
  readonly committedAt: number
  /**
   * Commits on it that its base does not have, when asked for: null when the
   * project names no base (no remote default branch, no `main` or `master`).
   */
  readonly aheadOfBase?: number | null
}

/** Local branches, most recently committed first; `withBase` adds how far each is ahead of its base. */
export const listBranches = async (root: string, options: { readonly withBase?: boolean } = {}): Promise<Branch[]> => {
  const out = await git(root, [
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(HEAD)%00%(refname:short)%00%(committerdate:unix)',
    'refs/heads/',
  ])
  const branches = out
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => {
      const [head, name, at] = line.split('\0')
      return { name: name ?? '', current: head === '*', committedAt: Number(at ?? 0) * 1000 }
    })
    .filter((branch) => branch.name.length > 0)
  if (!options.withBase) return branches
  const base = await reviewBaseRef(args => git(root, args))
  const counts: (number | null)[] = new Array(branches.length).fill(null)
  let next = 0
  const worker = async (): Promise<void> => {
    for (let at = next++; at < branches.length; at = next++) {
      if (!base) continue
      const counted = Number((await git(root, ['rev-list', '--count', `${base}..refs/heads/${branches[at]!.name}`]).catch(() => '')).trim())
      counts[at] = Number.isInteger(counted) ? counted : null
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, branches.length) }, worker))
  return branches.map((branch, at) => ({ ...branch, aheadOfBase: counts[at]! }))
}

/**
 * A refusal that says which files it is refusing over.
 *
 * The count alone was all this carried, and the surface above it could only
 * say "the working tree may have uncommitted changes" — a guess, about
 * something the error already knew exactly. Removing a worktree has named the
 * work it would discard since it was written; a checkout refusing for the same
 * reason should not be vaguer about the same fact.
 *
 * Three names and a count, because a rebase over forty files should not print
 * forty lines into a toast.
 */
const naming = (files: readonly string[]): string => {
  const shown = files.slice(0, 3).join(', ')
  const rest = files.length - Math.min(files.length, 3)
  return rest > 0 ? `${shown} and ${rest} more` : shown
}

export class DirtyTreeError extends Error {
  constructor(readonly files: readonly string[]) {
    super(
      `The working tree has ${files.length} uncommitted change${files.length === 1 ? '' : 's'}` +
        `${files.length > 0 ? ` — ${naming(files)}` : ''}; commit or stash before switching branches.`,
    )
    this.name = 'DirtyTreeError'
  }
}

/** The dirty tree and branch-name checks common to creating and switching branches. */
const checkoutPreflight = async (root: string, branch: string): Promise<void> => {
  await assertCleanTree(root)
  if (!/^[\w./-]+$/.test(branch) || branch.startsWith('-')) {
    throw new Error(`"${branch}" is not a usable branch name.`)
  }
}

/** The dirty-tree half of the refusal on its own, for moves that name no branch. */
export const assertCleanTree = async (root: string): Promise<void> => {
  const status = await git(root, ['status', '--porcelain=v1', '--untracked-files=no'])
  const dirty = status
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => line.slice(3))
  if (dirty.length > 0) throw new DirtyTreeError(dirty)
}

/** The commit `git checkout <branch>` goes to: the branch, another name for a commit, or the remote branch it would be made from. */
const tipFor = async (root: string, branch: string): Promise<string | null> => {
  for (const name of [`refs/heads/${branch}`, branch]) {
    const tip = (await git(root, ['rev-parse', '-q', '--verify', `${name}^{commit}`]).catch(() => '')).trim()
    if (tip) return tip
  }
  const remote = (await git(root, ['config', '--get', 'checkout.defaultRemote']).catch(() => '')).trim()
  const found = (await git(root, ['for-each-ref', '--format=%(objectname) %(refname)', `refs/remotes/*/${branch}`]).catch(() => '')).split('\n').filter(Boolean)
  // Several remotes have it: Git takes the one the person named for that, and else refuses.
  const taken = found.find((line) => line.endsWith(` refs/remotes/${remote}/${branch}`)) ?? found[0]
  return taken?.split(' ')[0] ?? null
}

/**
 * The commits a switch to `to` leaves on nothing: HEAD is on no branch, and no
 * branch, tag or remote has them, nor has `to`. Null when there are none.
 * `leave` stands for exactly these: a branch or tag that goes makes them more
 * while HEAD is where it was.
 */
interface CommitsLeft { readonly count: number; readonly at: string; readonly leave: string }
export const commitsLeft = async (root: string, to: string): Promise<CommitsLeft | null> => {
  if (await git(root, ['symbolic-ref', '-q', 'HEAD']).then(() => true, () => false)) return null
  const at = (await git(root, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim()
  const left = (await git(root, ['rev-list', at, '--not', '--branches', '--tags', '--remotes', to, '--'])).trim()
  return left ? { count: left.split('\n').length, at, leave: createHash('sha256').update(left).digest('hex').slice(0, 32) } : null
}

/** Said before such a switch. The person's yes to leaving them is `leave`, so any other commit is asked about again. */
export class CommitsLeftError extends Error {
  readonly wireCode = 'commitsLeft'
  constructor(readonly wireData: CommitsLeft) {
    const one = wireData.count === 1
    super(`${one ? '1 commit' : `${wireData.count} commits`} here ${one ? 'is' : 'are'} on no branch. Name a branch to keep ${one ? 'it' : 'them'} before switching.`)
    this.name = 'CommitsLeftError'
  }
}

/** Before HEAD goes to `to`. `leave` is that of the refusal the person said yes to. */
export const assertNoCommitLeft = async (root: string, to: string, leave?: string): Promise<void> => {
  const left = await commitsLeft(root, to)
  if (left && left.leave !== leave) throw new CommitsLeftError(left)
}

/**
 * Checks a branch out, creating it from the current head when asked. Refuses
 * on a dirty tree: git would carry the changes over silently, and "where did
 * my edits go" is a worse surprise than a refusal.
 */
export const checkout = async (
  root: string,
  branch: string,
  options: { readonly create?: boolean; readonly at?: string; readonly leave?: string } = {},
): Promise<void> => withGitMutation(root, async () => {
  await checkoutPreflight(root, branch)
  if (options.at !== undefined && !isSha(options.at)) throw new Error(`"${options.at}" is not a commit id.`)
  const target = options.create ? ['-b', branch, ...(options.at ? [options.at] : [])] : [branch]
  // A new branch at the current commit moves nothing.
  const at = options.create ? options.at : await tipFor(root, branch)
  if (at) {
    await assertNoCommitLeft(root, at, options.leave)
    await assertIgnoredFilesPreserved(root, [at])
  }
  try {
    await personGit(root, ['checkout', '--no-overwrite-ignore', ...target])
  } catch (error) {
    throw new Error(`Could not check out ${branch}: ${gitReason(error)}`)
  }
})

/** Where the repository root is, for a folder that may be inside one. */
export const topLevel = async (root: string, signal?: AbortSignal): Promise<string | null> => {
  try {
    return (await git(root, ['rev-parse', '--show-toplevel'], signal)).trim()
  } catch {
    return null
  }
}

/**
 * The git database a folder resolves to — the common directory shared by every
 * checkout of one repository — with its links resolved, or null when git finds
 * no repository there. Absolute (git may answer relative from inside a linked
 * worktree) and real, so it can be compared against real paths.
 *
 * This is the folder git would actually read and write, wherever a `.git` file
 * or a symlink points: two linked worktrees of one repository share it, and a
 * gitfile inside a folder makes it that of the repository the gitfile names,
 * not of the folder. The confinement uses it to tell "inside what the user
 * opened" from "git led out to a repository nobody opened."
 */
export const commonDir = async (root: string, signal?: AbortSignal, { requireGit = false } = {}): Promise<string | null> => {
  const out = await repositoryPath(root, '--git-common-dir', signal, requireGit)
  if (out === null) return null
  try {
    const path = await realpath(out)
    signal?.throwIfAborted()
    return path
  } catch (cause) {
    throw new Error(GIT_LOOKUP_RETRY, { cause })
  }
}

/** Confinement needs a confirmed absence, unlike the best-effort display read above. */
export const checkedTopLevel = (root: string, signal: AbortSignal): Promise<string | null> =>
  repositoryPath(root, '--show-toplevel', signal)

export const GIT_LOOKUP_RETRY = 'Git could not confirm which repository this folder belongs to. Try again.'

class GitNotInstalledError extends Error {
  readonly wireCode = 'gitNotInstalled'

  constructor(cause: unknown) {
    super('Git is not installed.', { cause })
  }
}

/**
 * Folder operations can continue without Git. Operations that will run another
 * Git command require a working Git to check the repository first.
 * A root this account may not enter is refused before Git runs. The refusal
 * says what the disk said (`folder-absence`).
 */
const repositoryPath = async (root: string, field: string, signal?: AbortSignal, requireGit = false): Promise<string | null> => {
  try {
    signal?.throwIfAborted()
    try {
      await stat(root)
    } catch (cause) {
      const absence = folderAbsence(cause)
      if (absence === 'missing') return null
      if (absence === 'unreachable') throw new FolderAbsentError(absence, root, basename(root) || root, { cause })
      throw cause
    }
    signal?.throwIfAborted()
    let stdout: string
    try {
      const answer = await run('git', ['-C', root, ...HARDENED_GIT_CONFIG, 'rev-parse', '--path-format=absolute', field], {
        timeout: 20_000,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, LC_ALL: 'C' },
        ...(signal ? { signal } : {}),
      })
      stdout = answer.stdout
    } catch (cause) {
      signal?.throwIfAborted()
      const failure = cause as { code?: unknown; stderr?: string }
      // execFile runs without a shell. Node reports a missing binary as ENOENT
      // on Windows as well, and Git's working folder is an argument, not spawn's cwd.
      if (failure.code === 'ENOENT') {
        if (requireGit) throw new GitNotInstalledError(cause)
        return null
      }
      if (failure.code === 128 &&
        failure.stderr?.trim().startsWith('fatal: not a git repository')) return null
      throw cause
    }
    signal?.throwIfAborted()
    // Only Git's output terminator goes; trailing whitespace can name a directory.
    const out = stdout.replace(/\n$/, '')
    if (!isAbsolute(out)) throw new Error('Git did not return an absolute repository path.')
    return out
  } catch (cause) {
    if (cause instanceof FolderAbsentError || cause instanceof GitNotInstalledError) throw cause
    throw new Error(GIT_LOOKUP_RETRY, { cause })
  }
}

/** Where a turn's work is, once any of it is in a commit. */
export interface TurnCommits {
  /** The commit that proves it. */
  readonly sha: string
  /** The commits that are the turn's, oldest first. Empty when only a merge proves it: the rest of a merge is other work. */
  readonly commits: readonly string[]
  /** Files the turn changed and left uncommitted, or partly, from the repository's top. */
  readonly uncommitted: readonly string[]
  /** Committed files that already held changes when the turn began. Absent when none, or nothing was recorded. */
  readonly before?: readonly string[]
  /** Git could not give one of the two lists above, which is then empty: the commit is proven all the same. */
  readonly unread?: true
}

/** How a commit is searched for, when the whole history since the turn began is more than is needed. */
export interface TurnSearch {
  /** A commit already looked at and behind HEAD: only what came after it can hold the edits for the first time. */
  readonly from?: string
  /** Asked before each commit is tried, so that a desk that is closing does not wait out a long search. */
  readonly stopped?: () => boolean
}

/** What the desk knows about a turn beyond the turn itself. Without it, nothing is said of whose a change is. */
export interface TurnEvidence extends Pick<TurnSearch, 'stopped'> {
  /** Files that held changes when the turn began and were not this conversation's own, from the repository's top. */
  readonly before?: readonly string[]
  /** The commit HEAD was on as the turn began, to tell what was committed since. */
  readonly base?: string | null
  /** When the turn ended, by this computer's clock. What was written after it is not the turn's; without it, all counts. */
  readonly until?: number
}

/** Whether Git gave no answer at all, as against answering no: it was stopped for taking too long, or never ran. */
const noAnswer = (error: unknown): boolean => {
  const { killed, signal, code } = error as { killed?: boolean; signal?: string | null; code?: unknown }
  return killed === true || !!signal || typeof code === 'string'
}

/**
 * The commit HEAD is on, or null outside a repository and in one without a
 * commit, which Git answers by refusing. No answer at all is thrown.
 */
export const headOf = (root: string): Promise<string | null> =>
  git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).then((out) => out.trim() || null, (error: unknown) => {
    if (noAnswer(error)) throw error
    return null
  })

/** Whether `commit` is in the history of `head`. A commit Git no longer has is not; any other failure is thrown. */
export const holds = (root: string, head: string, commit: string): Promise<boolean> =>
  git(root, ['merge-base', '--is-ancestor', commit, head]).then(() => true, (error: { code?: unknown }) => {
    if (error.code === 1 || error.code === 128) return false
    throw error
  })

/** Past this many changed files a checkout's state at a turn's start is not recorded, and nothing is said of it. */
const MOST_BEFORE = 500

/** Every file that differs from HEAD, untracked ones each on their own. */
const everyChanged = async (top: string): Promise<string[]> =>
  (await git(top, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all']))
    .split('\0').filter(Boolean).map((line) => line.slice(3))

/**
 * The files that already held changes when a turn began, each with when it was
 * last written, read as the turn begins.
 *
 * The agent may be writing by the time Git answers, so a file counts only when
 * it was last written before the turn: that one the turn cannot have changed. A
 * deletion has no time of its own and is left out. Nothing is said rather than
 * guessed.
 */
export const changedBefore = async (root: string, startedAt: number): Promise<{ path: string; written: number }[]> => {
  const top = await topLevel(root)
  if (!top) return []
  const paths = await everyChanged(top)
  if (paths.length > MOST_BEFORE) return []
  return (await Promise.all(paths.map((path) => lstat(join(top, path)).then(
    (file) => file.mtimeMs < startedAt ? [{ path, written: Math.floor(file.mtimeMs) }] : [], () => [],
  )))).flat()
}

export const turnCommit = async (root: string, turn: Turn): Promise<string | null> =>
  (await turnCommits(root, turn))?.sha ?? null

/** A Git older than 2.37 does not know `--since-as-filter`: it can prove nothing here, and never could. */
const tooOld = (error: unknown): boolean => /unrecognized argument: --since-as-filter/.test(String((error as { stderr?: unknown }).stderr))

/**
 * The commits that are a turn's, or null when none of its edits is in one.
 * Null is an answer: a Git that failed, or did not answer in time, is thrown,
 * so that nobody takes it for "not committed".
 *
 * `exactCommit` finds the recorded edits by their text. A formatter between
 * the edit and the commit leaves that text in no commit, so one that a step of
 * the turn proves it made counts too. Either can miss a commit; neither may
 * claim somebody else's, so when a commit was made is never proof by itself.
 */
export const turnProof = async (root: string, turn: Turn, search: TurnSearch = {}): Promise<{ top: string; sha: string; commits: string[] } | null> => {
  if (turn.status === 'inProgress') return null
  const edits = turn.items.flatMap((item, index) => item.type === 'fileChange' ? item.changes.map((change) => ({ change, index })) : [])
  if (edits.length === 0) return null
  // Not `topLevel`, which takes a Git that did not answer for a folder outside any repository.
  const top = await repositoryPath(root, '--show-toplevel')
  // Before its first commit a repository has none to prove anything with.
  if (!top || await headOf(top) === null) return null
  const located = await Promise.all(edits.map(async ({ change, index }) => ({
    change, index, path: await locate(root, top, change.path).then((at) => at.inRepo, () => null),
  })))
  const inside = located.flatMap((entry) => entry.path === null ? [] : [{ ...entry, path: entry.path }])
  try {
    const exact = inside.length === located.length ? await exactCommit(top, turn, inside, search) : null
    const { log, made } = await stepCommits(top, turn)
    const commits = log.filter((entry) => made.has(entry.sha) || entry.sha === exact).map((entry) => entry.sha).reverse()
    let sha = exact
    if (!sha) {
      for (const commit of commits) {
        const touched = await filesOf(top, commit)
        if (inside.some(({ path, index }) => index < made.get(commit)! && touched.includes(path))) sha = commit
      }
    }
    return sha ? { top, sha, commits } : null
  } catch (error) {
    if (tooOld(error)) return null
    throw error
  }
}

/**
 * A turn's proven commits and what else is said of them. Each of those is read
 * by itself, and is empty and marked `unread` when Git cannot give it: the
 * proof is what Undo goes by, and it is not lost with them.
 */
export const turnCommits = async (root: string, turn: Turn, evidence: TurnEvidence = {}): Promise<TurnCommits | null> => {
  const proof = await turnProof(root, turn, { ...(evidence.stopped ? { stopped: evidence.stopped } : {}) })
  if (!proof) return null
  const { top, sha, commits } = proof
  let unread = false
  const lost = (): string[] => { unread = true; return [] }
  const before = await committedOverEarlier(top, commits, evidence.before ?? [], evidence.base ?? null).catch(lost)
  const uncommitted = await leftOut(root, top, turn, evidence.until).catch(lost)
  return { sha, commits, uncommitted, ...(before.length ? { before } : {}), ...(unread ? { unread: true as const } : {}) }
}

const filesOf = async (top: string, commit: string): Promise<string[]> =>
  (await git(top, ['diff-tree', '-r', '--root', '--no-commit-id', '--no-renames', '--name-only', '-z', commit])).split('\0').filter(Boolean)

/** Of the files that held changes before the turn, those its commits took in. */
const committedOverEarlier = async (top: string, commits: readonly string[], earlier: readonly string[], base: string | null): Promise<string[]> => {
  if (earlier.length === 0) return []
  const committed = new Set((await Promise.all(commits.map((commit) => filesOf(top, commit)))).flat())
  // By where HEAD was, not by the clock: a commit of the same second as the turn's start came before it.
  const since = base ? `${base}..HEAD` : 'HEAD'
  const found: string[] = []
  for (const path of earlier.filter((path) => committed.has(path))) {
    // Committed by somebody else first, those earlier changes are not in the turn's commit.
    const first = (await git(top, ['log', '--reverse', '--format=%H', since, '--', `:(literal)${path}`])).split('\n')[0]!
    if (commits.includes(first)) found.push(path)
  }
  return found.sort()
}

/**
 * The files the turn changed that differ from HEAD: those its edit tool wrote,
 * and those a command of it names as written. Git's own list of what differs
 * leaves out what could never be committed, ignored files and files outside the
 * repository.
 *
 * With `until`, a file counts only when it was last written before the turn
 * ended, or before the turn's own last report of writing it, which background
 * work makes later. A deleted file has only its folder's time to go by. A
 * script that writes files without naming them leaves nothing to tell them by.
 */
const leftOut = async (root: string, top: string, turn: Turn, until: number | undefined): Promise<string[]> => {
  const differs = (await everyChanged(top)).sort()
  if (differs.length === 0) return []
  // Each file the edit tool wrote, with when it last said so.
  const edited = new Map<string, number>()
  for (const item of turn.items) {
    if (item.type !== 'fileChange' || item.status === 'failed' || item.status === 'declined') continue
    for (const change of item.changes) {
      for (const path of [change.path, ...(change.kind.type === 'update' && change.kind.movePath ? [change.kind.movePath] : [])]) {
        const inRepo = await locate(root, top, path).then((found) => found.inRepo, () => null)
        if (inRepo !== null) edited.set(inRepo, Math.max(edited.get(inRepo) ?? 0, item.completedAt ?? 0))
      }
    }
  }
  // A command's folder may be spelled through a link; Git names the repository by where it is.
  const items = await Promise.all(turn.items.map(async (item) => item.type === 'command'
    ? { ...item, cwd: await canonicalTarget(item.cwd).catch(() => item.cwd) }
    : item))
  const named = new Set(shellWrittenPaths({ ...turn, items }, differs, top))
  return (await Promise.all(differs.filter((path) => edited.has(path) || named.has(path)).map(async (path) => {
    if (until === undefined) return [path]
    const last = Math.max(until, edited.get(path) ?? 0)
    const written = await lstat(join(top, path)).then((file) => Math.floor(file.mtimeMs), () => null)
    if (written === null) return await removedBy(top, path, last) ? [path] : []
    // A command can name a file it did not write; only one written since the turn began is its own.
    const stale = !edited.has(path) && turn.startedAt != null && written < turn.startedAt - 1000
    return written <= last && !stale ? [path] : []
  }))).flat().sort()
}

/** Whether a file that is gone was gone by `time`: the nearest folder of it still there has not changed since. */
const removedBy = async (top: string, path: string, time: number): Promise<boolean> => {
  for (let folder = dirname(path); ; folder = dirname(folder)) {
    const at = await lstat(join(top, folder)).then((found) => Math.floor(found.mtimeMs), () => null)
    if (at !== null) return at <= time
    if (folder === '.') return false
  }
}

/** What Git prints when it makes a commit: `[main 5616410] Subject`, `[main (root-commit) 5616410] …`. */
const PRINTED_COMMIT = /^\[[^\n]+ ([0-9a-f]{7,64})\] /gm
/** Where a command line runs Git, with Git's own options, to make a commit. No part before `git` runs past a separator, so a long line is read once. */
const MAKES_COMMIT = /(?:^|[;&|(\n])[ \t]*(?:(?:\w+=[^\s;&|()]*|if|then|else|do|time|env|!|\{)[ \t]+)*(?:[^\s;&|()]*\/)?git(?:[ \t]+(?:(?:-[Cc]|--git-dir|--work-tree|--namespace)[ \t]+(?:"[^"]*"|'[^']*'|[^\s"'])+|-(?!(?:[Cc]|-git-dir|-work-tree|-namespace)[ \t])\S+))*[ \t]+(?:commit|cherry-pick|revert|am)(?=$|[\s;&|)])/g

const commitsAsked = (command: string): number => [...command.matchAll(MAKES_COMMIT)].length
const mostAsking = (one: string, other: string): string => commitsAsked(other) > commitsAsked(one) ? other : one

/** Whether a command names this subject, whole, after it asks for a commit: a line of its own, or from a quote to its closing one. */
const namesSubject = (command: string, subject: string): boolean => {
  if (subject === '') return false
  for (let found = command.indexOf(subject, command.search(MAKES_COMMIT)); found >= 0; found = command.indexOf(subject, found + 1)) {
    const before = command[found - 1] ?? '\n'
    const after = command[found + subject.length] ?? '\n'
    const quoted = before === '"' || before === "'"
    if (before !== '\n' && !quoted) continue
    if (after === '\n' || after === '\r' || (quoted ? after === before : after === '"' || after === "'")) return true
  }
  return false
}

interface LoggedCommit { readonly sha: string; readonly at: number; readonly authored: number; readonly subject: string }

/**
 * The commits the turn's own steps prove they made, each with the last step
 * that did, and the history without its merges.
 *
 * It was made within the step's seconds, and Git printed it in the step, or
 * the step asks for a commit, did not fail, and names its whole subject or
 * shows its id. A chat its agent replays has no times on its steps: then the
 * turn's count, a log the step printed can hold any commit of the turn's time,
 * and only a step that asks for one proves it, by what Git printed or by the
 * subject. Without the turn's times that subject has to be the only one in the
 * history. More than the step asks for prove nothing, except that ids a log
 * shows as well do not undo the subjects the step names.
 */
const stepCommits = async (top: string, turn: Turn): Promise<{ log: LoggedCommit[]; made: Map<string, number> }> => {
  const since = turn.startedAt == null ? [] : [`--since-as-filter=@${Math.floor(turn.startedAt / 1000)}`]
  const log = (await git(top, ['log', '--no-merges', ...since, '--format=%H%x09%ct%x09%at%x09%s', 'HEAD'])).split('\n').filter(Boolean).map((line): LoggedCommit => {
    const [sha, at, authored, ...subject] = line.split('\t')
    return { sha: sha!, at: Number(at) * 1000, authored: Number(authored) * 1000, subject: subject.join('\t') }
  })
  const made = new Map<string, number>()
  turn.items.forEach((item, index) => {
    if (item.type !== 'command' && item.type !== 'toolCall') return
    // Unwrapped, a script of several lines is one line; as given, its first line is behind the shell's quote.
    const command = item.type === 'command' ? mostAsking(unwrapGitCommand(item.command), item.command) : shellCommandOf(item) ?? (/\bcommit_work\b|__commit_work$/.test(item.tool) ? 'git commit' : '')
    const output = item.type === 'command' ? item.output ?? '' : (item.result ?? []).flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n')
    const asked = commitsAsked(command)
    const timed = item.startedAt != null
    if (asked === 0 && !timed) return
    const start = item.startedAt ?? turn.startedAt
    const from = start == null ? -Infinity : Math.floor(start / 1000) * 1000
    const open = !timed || (item.type === 'command' && item.startedInBackground === true)
    const to = (open ? null : item.completedAt) ?? turn.completedAt ?? Infinity
    const during = log.filter(({ at, authored }) => [at, authored].some((time) => time >= from && time <= to))
    const printed = [...output.matchAll(PRINTED_COMMIT)].map((match) => match[1]!)
    for (const { sha } of during) if (printed.some((id) => sha.startsWith(id))) made.set(sha, index)

    if (asked === 0 || item.status !== 'completed' || (item.type === 'command' && item.exitCode)) return
    const shown = timed ? output.match(/\b[0-9a-f]{7,64}\b/g) ?? [] : []
    const named = during.filter(({ subject }) => namesSubject(command, subject) && (start != null || log.filter((other) => other.subject === subject).length === 1))
    const found = during.filter((entry) => named.includes(entry) || shown.some((id) => entry.sha.startsWith(id)))
    for (const { sha } of [found, named].find((some) => some.length <= asked) ?? []) made.set(sha, index)
  })
  return { log, made }
}

/**
 * Prove a turn against immutable trees, never against a clean working tree.
 * A private index lets Git reverse the recorded edits without touching the
 * person's index or files. Only history since the turn began can prove a
 * historical match; without a timestamp the current tree must match first.
 * Missing or unsupported evidence stays unproven. The oldest matching tree
 * names the commit that first contained all these edits, including a turn
 * committed in parts. Later edits do not make committed work undoable again.
 */
const exactCommit = async (
  top: string,
  turn: Turn,
  located: readonly { readonly change: FileChange; readonly path: string }[],
  { from, stopped }: TurnSearch,
): Promise<string | null> => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-turn-commit-'))
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') }
  const read = async (args: string[]): Promise<string> => (await run('git', ['-C', top, ...HARDENED_GIT_CONFIG, ...args], {
    env, timeout: 20_000, maxBuffer: 32 * 1024 * 1024,
  })).stdout
  try {
    const since = turn.startedAt == null ? [] : [`--since-as-filter=@${Math.floor(turn.startedAt / 1000)}`]
    const emptyFiles = turn.diff?.trim() ? [] : located.filter(({ change }) => change.diff === '' && change.kind.type !== 'update')
    // An empty per-file record cannot reconstruct intermediate edits of the same path.
    if (emptyFiles.some(({ path }) => located.filter((entry) => entry.path === path).length > 1)) return null
    const patches: string[] = []
    if (turn.diff?.trim()) patches.push(turn.diff)
    else for (const { change, path } of [...located].reverse()) {
      if (change.kind.type === 'update') {
        // A rename without an aggregated patch lacks its full file geometry.
        if (change.kind.movePath || !change.diff.trim()) return null
        patches.push(`--- ${JSON.stringify(`a/${path}`)}\n+++ ${JSON.stringify(`b/${path}`)}\n${change.diff}`)
      } else {
        if (!change.diff) continue
        const add = change.kind.type === 'add'
        const lines = change.diff.replace(/\n$/, '').split('\n')
        const body = lines.map((line) => `${add ? '+' : '-'}${line}\n`).join('') + (change.diff.endsWith('\n') ? '' : '\\ No newline at end of file\n')
        patches.push(`--- ${add ? '/dev/null' : JSON.stringify(`a/${path}`)}\n+++ ${add ? JSON.stringify(`b/${path}`) : '/dev/null'}\n@@ -${add ? '0,0' : `1,${lines.length}`} +${add ? `1,${lines.length}` : '0,0'} @@\n${body}`)
      }
    }
    const patchFiles = await Promise.all(patches.map(async (patch, index) => {
      const file = join(dir, `${index}.patch`)
      await writeFile(file, patch.endsWith('\n') ? patch : `${patch}\n`)
      return file
    }))
    const history = (await read(['log', '--first-parent', ...since, '--format=%H', from ? `${from}..HEAD` : 'HEAD', '--', ...new Set(located.map(({ path }) => path))])).trim().split('\n').filter(Boolean)
    let found: string | null = null
    for (const sha of history) {
      if (stopped?.()) throw new Error('The search was stopped.')
      // Git has every commit its own log named: a failure here says nothing about the edits.
      await read(['read-tree', sha])
      try {
        // Reversing a deletion can create a path that was never tracked.
        // Every deletion needs history, whatever contents the agent recorded.
        for (const { path } of located.filter(({ change }) => change.kind.type === 'delete')) {
          const deletion = await read(['log', '--first-parent', ...since, '-1', '--diff-filter=D', '--format=%H', sha, '--', path])
          if (!deletion.trim()) throw new Error('The deletion is not committed.')
        }
        for (const patch of patchFiles) await read(['apply', '--cached', '-R', '--whitespace=nowarn', patch])
        for (const { path, change } of emptyFiles) {
          if (change.kind.type === 'add') {
            if (await read(['show', `:${path}`]) !== '') throw new Error('The added file is not empty.')
          } else {
            const present = await read(['ls-files', '--error-unmatch', '--', path]).then(() => true, (error: unknown) => {
              if (noAnswer(error)) throw error
              return false
            })
            if (present) throw new Error('The deletion is not committed.')
          }
        }
        found = sha
      } catch (error) {
        if (noAnswer(error)) throw error
        if (found || turn.startedAt == null) return found
      }
    }
    return found
  } finally { await rm(dir, { recursive: true, force: true }) }
}
