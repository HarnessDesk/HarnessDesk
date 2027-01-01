import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'

import type { GitStoppedMerge, LandedMerge } from '@harnessdesk/protocol'

import { readGit } from './git-read.js'
import { gitCommandsOff } from './git-hardening.js'
import {
  assertChangeKeepsFiles,
  assertHardResetAgreed,
  assertIgnoredFilesPreserved,
  assertMergeEndKeepsFiles,
  assertMergeKeepsFiles,
  assertRebaseKeepsFiles,
  assertRestoreKeepsFiles,
  assertStashKeepsFiles,
  assertSubmodulesKeepFiles,
  recursesSubmodules,
  submodulePlaces,
} from './git-ignored.js'
import { concluding, gitlinkPaths, mergeAttempt } from './git.js'
import { withGitMutation, withGitMutationAt } from './git-mutation.js'
import { assertNoCommitLeft, commonDir } from './git-ops.js'
import { gitReason } from './git-reason.js'
import { isRevisionName, isSha } from './git-revision.js'
import { lstat, readdir, realpath, stat } from './plain-fs.js'
import { parsePorcelain } from './porcelain.js'

/**
 * The verbs a git client owes its toolbar and its context menus — commit,
 * pull, push, fetch, merge, rebase, reset, revert, cherry-pick, tags,
 * stashes, branch upkeep. `git-history.ts` reads; this writes, under the
 * same bargain every host mutation makes: refuse rather than guess, never
 * shell through a shell, and never trust that the renderer validated.
 *
 * Two postures toward a conflict, chosen by what the app can show:
 *
 * - Merge, pull, revert, cherry-pick and stash-apply *leave* their conflicts
 *   in the working tree and name the files. The Changes surface shows
 *   conflicted paths and a commit concludes the operation — that is a state
 *   the app can hold, so refusing it would just be a worse git.
 * - Rebase *aborts* on conflict, and says nothing changed when it finds that
 *   so. A half-done rebase
 *   is a state this app has no surface for, and "finish it in a terminal" is
 *   not an answer a toolbar button gets to give.
 */

const run = promisify(execFile)

type GitRunner = (root: string, args: readonly string[], timeout?: number, env?: NodeJS.ProcessEnv) => Promise<string>

/** Requested mutations retain the person's Git configuration. */
const personRunner: GitRunner = async (root, args, timeout = 20_000, env) => {
  const { stdout } = await run('git', ['-C', root, ...args], { timeout, maxBuffer: 32 * 1024 * 1024, ...(env ? { env: { ...process.env, ...env } } : {}) })
  return stdout
}

let testRunner: GitRunner | null = null
export const setGitRunnerForTest = (runner: GitRunner | null): void => { testRunner = runner }

const personGit: GitRunner = (root, args, timeout, env) => (testRunner ?? personRunner)(root, args, timeout, env)
const git: GitRunner = async (root, args, timeout) => testRunner
  ? testRunner(root, args, timeout)
  : (await readGit(root, args, { timeout: timeout ?? 20_000, maxBuffer: 32 * 1024 * 1024 })).stdout

const NETWORK = 120_000

const keepIgnored = '--no-overwrite-ignore'

const fail = (doing: string, error: unknown): never => {
  throw new Error(`${doing}: ${gitReason(error)}`, { cause: error })
}

const checkRevisionName = (ref: string): void => {
  if (!isRevisionName(ref)) {
    throw new Error(`"${ref}" is not a usable revision name.`)
  }
}

/**
 * A name this module will hand to git as a revision: a branch, a remote
 * branch, a tag, or a commit id — conservative characters, never starting
 * with `-`, then confirmed to resolve to a commit. "The renderer sent it"
 * is not a boundary, and a name that resolves to nothing is a refusal in
 * words rather than git's "unknown revision".
 */
const resolveCommitish = async (root: string, ref: string): Promise<string> => {
  checkRevisionName(ref)
  try {
    return (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim()
  } catch {
    throw new Error(`"${ref}" does not name a commit in this repository.`)
  }
}

/** A branch name, judged by git itself. Answers the name Git reads: `@{-1}` is the branch before this one. */
const checkBranchName = async (root: string, name: string): Promise<string> => {
  if (name.startsWith('-')) throw new Error(`"${name}" is not a usable branch name.`)
  try {
    return (await git(root, ['check-ref-format', '--branch', name])).trim() || name
  } catch {
    throw new Error(`"${name}" is not a usable branch name.`)
  }
}

/** `stash@{0}` and nothing else — the reflog address git hands out. */
const checkStashRef = (ref: string): void => {
  if (!/^stash@\{\d+\}$/.test(ref)) throw new Error(`"${ref}" is not a stash reference.`)
}

/** A search term used as a pathspec must match characters, not a glob. */
const literal = (path: string): string => {
  if (path.startsWith('-')) throw new Error(`"${path}" is not a usable path.`)
  return `:(literal)${path.replaceAll('\\', '/')}`
}

/** The paths a merge-like verb left conflicted, straight from status. */
export const conflictedFiles = async (root: string): Promise<string[]> => {
  const out = await git(root, ['status', '--porcelain=v1', '-z'])
  /* Through the shared reader, so a copy's origin is never tested as a status
     record. Split by hand it was: an origin named `Utils.ts` has `Ut` in its
     first two characters, which `includes('U')` reads as a conflict, and the
     path reported for it is `ls.ts`. */
  return parsePorcelain(out)
    .filter((entry) => {
      const xy = `${entry.index}${entry.worktree}`
      return xy.includes('U') || xy === 'AA' || xy === 'DD'
    })
    .map((entry) => entry.path)
}

const currentBranch = async (root: string): Promise<string | null> => {
  try {
    // Only its line end is taken off: Git allows a branch whose name ends in a space of another kind.
    const name = (await git(root, ['symbolic-ref', '--short', '-q', 'HEAD'])).replace(/\n$/, '')
    return name.length > 0 ? name : null
  } catch {
    return null
  }
}

const upstreamOf = async (root: string): Promise<string | null> => {
  try {
    return (await git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])).trim()
  } catch {
    return null
  }
}

const head = async (root: string): Promise<string | null> => {
  try {
    return (await git(root, ['rev-parse', 'HEAD'])).trim()
  } catch {
    return null
  }
}

/** What a merge-like verb reports: done, or done-up-to-these-conflicts. */
export interface MergeOutcome {
  readonly summary: string
  /** Paths left conflicted in the working tree; empty when the verb concluded. */
  readonly conflicts: readonly string[]
  readonly merged?: LandedMerge
  /** A merge left stopped on its conflicts: what an abort of it names. */
  readonly stopped?: GitStoppedMerge
}

/** The automatic stashes this repository keeps, newest first: the commit each is, and the one it was made on. */
const automaticStashes = async (root: string): Promise<{ readonly ref: string; readonly commit: string; readonly on: string }[]> =>
  (await git(root, ['stash', 'list', '--format=%gd%x00%H%x00%P%x00%gs']).catch(() => '')).split('\n').flatMap((line) => {
    const [ref, commit, on, said] = line.split('\0')
    return said === 'autostash' ? [{ ref: ref!, commit: commit!, on: on!.split(' ')[0]! }] : []
  })

/**
 * Watches for local edits Git set aside by itself and could not put back. Git
 * calls the verb done all the same and leaves the work in a stash, so what
 * comes back here is the sentence that says where; empty when nothing stayed.
 */
const watchSetAside = async (root: string): Promise<() => Promise<string>> => {
  const before = new Set((await automaticStashes(root)).map(({ commit }) => commit))
  const on = await head(root)
  // Worktrees share one list of stashes: only one made on this checkout's own commit is this verb's.
  return async () => {
    const kept = (await automaticStashes(root)).find((stash) => !before.has(stash.commit) && stash.on === on)
    // The number moves when another stash is made; the commit does not.
    return kept ? ` Your own uncommitted changes conflicted on coming back. They are kept in ${kept.ref} (${kept.commit.slice(0, 7)}). Settle the conflicts in Changes, then apply that stash there if anything is missing.` : ''
  }
}

/** The last value of a yes-or-no setting, or null when nobody set it. */
const settingOf = async (root: string, key: string): Promise<boolean | null> =>
  git(root, ['config', '--bool', '--get', key]).then((out) => out.trim() === 'true', (error: { code?: number }) => {
    if (error.code === 1) return null
    throw error
  })

/** Whether `git merge` here sets local edits aside first: the branch's own options win over `merge.autoStash`. */
const mergeStashes = async (root: string, branch: string | null): Promise<boolean> => {
  const words = branch ? await mergeOptions(root, branch) : null
  const said = words?.findLast((word) => word === '--autostash' || word === '--no-autostash')
  return said ? said === '--autostash' : await settingOf(root, 'merge.autostash') === true
}

/** Whether the person's settings pick how a merge is made, which moves files other than Git's own way (`ort`) does. */
const otherStrategy = async (root: string, branch: string | null): Promise<boolean> => {
  const options = branch ? await mergeOptions(root, branch) ?? [] : []
  const words = [...options, ...(await configValue(root, 'pull.twohead')).split(/\s+/).filter(Boolean)]
  if (words.some((word) => word.includes('subtree'))) {
    throw new Error('This branch is set to merge as a subtree, and which files that writes cannot be told before it runs. Merge it in a terminal. No checkout files were changed.')
  }
  return words.some((word, at) => {
    const before = words[at - 1] ?? ''
    // The value of the option before it, and the names in `pull.twohead`.
    if (/^(?:-s|--strat[a-z]*)$/.test(before) || (at >= options.length && !word.startsWith('-'))) return word !== 'ort'
    if (/^--strat[a-z]*-/.test(word)) return true
    const named = /^(?:-s|--strat[a-z]*=)(.+)$/.exec(word)?.[1]
    if (named !== undefined) return named !== 'ort'
    // `-X`, and either letter among others behind one dash.
    return /^-[^-]*[sX]/.test(word) && word !== '-s'
  })
}

// ------------------------------------------------------------------- commit

/**
 * What a partial commit needs to know about the working tree: where each
 * staged rename came from, keyed by where it went — status names a rename
 * by its destination alone, but committing just that destination would
 * record a copy and leave the deletion staged behind — and which paths are
 * untracked, because only those need introducing to the index first.
 */
const treeState = async (
  root: string,
): Promise<{ renames: Map<string, string>; untracked: Set<string> }> => {
  const out = await git(root, ['status', '--porcelain=v1', '-z', '-uall'])
  const renames = new Map<string, string>()
  const untracked = new Set<string>()
  for (const entry of parsePorcelain(out)) {
    if (entry.index === '?' && entry.worktree === '?') untracked.add(entry.path)
    /* Renames only. `commitAll` widens a chosen path to include what it came
       from, because committing a rename without its origin leaves the deletion
       behind — and the comment there says why: intent-to-add refuses a path
       that no longer exists, "which is exactly what a rename's origin is". A
       copy's origin does still exist, so widening to it would commit changes
       in a file the user did not choose. */
    if (entry.index === 'R' && entry.origin) renames.set(entry.path, entry.origin)
  }
  return { renames, untracked }
}

/**
 * Stages and commits. With `paths`, exactly those files — literal pathspecs,
 * untracked ones registered first so a new file can ride a partial commit,
 * a staged rename widened to carry its origin — and without, everything,
 * which is the only shape that concludes a merge, a cherry-pick or a revert.
 *
 * Two refusals, because the host is the boundary and neither may quietly
 * become "commit everything": an explicitly empty list, and paths named
 * while a conclusion is underway. The second was documented here and held
 * by nothing, which is how it broke — the dialog chose its shape from which
 * rows happened to be ticked, so one unticked row during a merge became
 * git's `fatal: cannot do a partial commit during a merge` (#248).
 */
export const commitAll = async (
  root: string,
  message: string,
  paths?: readonly string[],
): Promise<{ sha: string; note?: string }> => withGitMutation(root, async () => {
  if (message.trim().length === 0) throw new Error('A commit needs a message.')
  if (paths !== undefined && paths.length === 0) {
    throw new Error('No files were chosen — pick the files to commit, or commit everything.')
  }
  if (paths) {
    /* Measured on git 2.50.1: `git commit -- <paths>` is fatal while a merge
       or a cherry-pick is underway. A revert's git does take — it never reads
       `REVERT_HEAD` — and that is worse than a refusal, because the commit it
       writes clears the pseudo-ref and claims the whole revert while holding
       part of it. Refused in words the dialog can show, rather than passing
       git's fatal through or widening to everything behind the caller's back. */
    const underway = await concluding(root)
    if (underway) {
      throw new Error(
        `A ${underway} is concluded by a single commit of the whole tree — it cannot be narrowed to some files.`,
      )
    }
  }
  let note = ''
  try {
    if (paths) {
      const normalised = paths.map((path) => path.replaceAll('\\', '/'))
      const { renames, untracked } = await treeState(root)
      const named = [...new Set(normalised.flatMap((path) => {
        const from = renames.get(path)
        return from ? [path, from] : [path]
      }))]
      // `git commit -- <paths>` takes working-tree contents for those paths
      // and leaves the rest of the index as it was. An untracked file joins
      // only once it is known to the index, so say it is intended first —
      // and only for the untracked: intent-to-add refuses a path that no
      // longer exists, which is exactly what a rename's origin is.
      const fresh = named.filter((path) => untracked.has(path)).map(literal)
      if (fresh.length > 0) await personGit(root, ['add', '--intent-to-add', '--', ...fresh])
      await personGit(root, ['commit', '-m', message, '--', ...named.map(literal)])
    } else {
      await personGit(root, ['add', '-A'])
      await assertMergeEndKeepsFiles(root, 'commit')
      const setAside = await watchSetAside(root)
      await personGit(root, ['commit', '-m', message])
      note = (await setAside()).trim()
    }
  } catch (error) {
    fail('Could not commit', error)
  }
  return { sha: (await head(root)) ?? '', ...(note ? { note } : {}) }
})

// ------------------------------------------------- stage, unstage, discard

/**
 * Paths a per-file verb may name: repository-relative, forward-slashed, and
 * never leaving the checkout. Refused in words, because "the renderer sent
 * it" is not a boundary — and refused as a set, so one bad name leaves every
 * file as it was rather than half of them moved.
 */
const checkoutPaths = (paths: readonly string[]): string[] => {
  if (paths.length === 0) throw new Error('No files were chosen.')
  return [...new Set(paths.map((path) => {
    if (typeof path !== 'string' || path.length === 0 || path.includes('\0')) {
      throw new Error('That is not a usable path.')
    }
    // A backslash is a separator only on Windows; elsewhere it is part of the name.
    const normal = sep === '\\' ? path.replaceAll('\\', '/') : path
    if (normal.startsWith('/') || /^[A-Za-z]:/.test(normal) || normal.split('/').includes('..')) {
      throw new Error(`"${path}" is not inside this checkout.`)
    }
    return normal
  }))]
}

/** A pathspec that means this one path, from the top of the checkout. */
const spec = (path: string): string => `:(top,literal)${path}`

/**
 * The checkout's own top level, made real. Paths in status are relative to
 * it, so every verb below runs from here whichever folder the pane named.
 */
const checkoutTop = async (root: string): Promise<string> => {
  try {
    return await realpath((await git(root, ['rev-parse', '--show-toplevel'])).trim())
  } catch (error) {
    return fail('Not a git repository', error)
  }
}

/** Refuses a path whose parent folders lead out of the checkout through a link; answers where it is on disk. */
const assertInside = async (top: string, path: string): Promise<string> => {
  const target = join(top, path)
  // The nearest folder that exists: a deleted file may sit in a folder that
  // is gone too, and what must hold is that whatever *is* there stays inside.
  let parent: string | null = null
  for (let at = dirname(target); parent === null && at.length >= top.length; at = dirname(at)) {
    parent = await realpath(at).catch(() => null)
  }
  const from = parent === null ? null : relative(top, parent)
  if (from === null || from === '..' || from.startsWith(`..${sep}`) || isAbsolute(from)) {
    throw new Error(`"${path}" is not inside this checkout.`)
  }
  return target
}

/** Brings the named files' working-tree state into the index — a new file, an edit or a deletion. */
export const stageFiles = async (root: string, paths: readonly string[]): Promise<void> => withGitMutation(root, async () => {
  const named = checkoutPaths(paths)
  const top = await checkoutTop(root)
  for (const path of named) await assertInside(top, path)
  try {
    await personGit(top, ['add', '-A', '--', ...named.map(spec)])
  } catch (error) {
    fail('Could not stage', error)
  }
})

/**
 * Takes the named files out of the index and leaves their work in the tree.
 * A staged rename is widened to carry its origin, as a partial commit does,
 * or the destination alone would leave the deletion staged behind it.
 */
export const unstageFiles = async (root: string, paths: readonly string[]): Promise<void> => withGitMutation(root, async () => {
  const named = checkoutPaths(paths)
  const top = await checkoutTop(root)
  for (const path of named) await assertInside(top, path)
  const { renames } = await treeState(top)
  const widened = [...new Set(named.flatMap((path) => {
    const from = renames.get(path)
    return from ? [path, from] : [path]
  }))]
  try {
    if (await head(top)) await personGit(top, ['restore', '--staged', '--', ...widened.map(spec)])
    // Before the first commit there is no HEAD to restore from; the index is
    // simply emptied of these paths.
    else await personGit(top, ['rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', ...widened.map(spec)])
  } catch (error) {
    fail('Could not unstage', error)
  }
})

/**
 * Puts the named files' working tree back to what the index holds — a loss
 * the desk cannot undo, so it is narrow on purpose:
 *
 * - a tracked file is restored from the index, so what was *staged* is kept;
 * - an untracked file (or one only intended with `add -N`) goes to the Trash
 *   through `trash`, where it can be put back — never deleted — and without a
 *   Trash the verb refuses and the file stays;
 * - a conflicted file, or a folder that is its own repository, is refused in
 *   words; a file with nothing to discard is left alone;
 * - a file of the person's where a tracked one goes (a folder took its name, or
 *   a file took its folder's) stops the whole discard: git would remove it.
 */
export const discardFiles = async (
  root: string,
  paths: readonly string[],
  trash: ((path: string) => Promise<void>) | undefined,
): Promise<{ restored: string[]; trashed: string[] }> => withGitMutation(root, async () => {
  const named = checkoutPaths(paths)
  const top = await checkoutTop(root)
  const targets = new Map<string, string>()
  for (const path of named) targets.set(path, await assertInside(top, path.replace(/\/$/, '')))
  const entries = parsePorcelain(await git(top, ['status', '--porcelain=v1', '-z', '-uall']))
  const byPath = new Map(entries.map((entry) => [entry.path, entry]))
  const restore: string[] = []
  const drop: string[] = []
  // Restoring a submodule's path succeeds without touching what is dirty inside it, so it would read as discarded.
  const links = await gitlinkPaths(top, named.map((path) => path.replace(/\/$/, '')))
  for (const path of named) {
    // A folder that is its own repository is listed as `?? dir/`; a per-file
    // verb never trashes one, and naming a folder at all is not naming a file.
    if (path.endsWith('/')) throw new Error(`"${path}" is a folder, not a file — it is not discarded from here.`)
    const entry = byPath.get(path)
    if (!entry) {
      if (byPath.has(`${path}/`)) throw new Error(`"${path}" is a folder, not a file — it is not discarded from here.`)
      continue
    }
    if (links.has(path)) throw new Error(`"${path}" is its own repository (a submodule) — what is dirty inside it is not discarded from here.`)
    const code = `${entry.index}${entry.worktree}`
    if (code.includes('U') || code === 'AA' || code === 'DD') {
      throw new Error(`"${path}" is in conflict — resolve it, or abort the merge, instead of discarding it.`)
    }
    if (code === '??' || entry.worktree === 'A') drop.push(path)
    else if (entry.worktree === 'M' || entry.worktree === 'D' || entry.worktree === 'T') restore.push(path)
  }
  if (drop.length > 0 && !trash) throw new Error('Moving a new file to the Trash needs the desktop app, so it was not discarded.')
  for (const path of drop) {
    if ((await lstat(targets.get(path)!).catch(() => null))?.isDirectory()) throw new Error(`"${path}" is a folder, not a file.`)
  }
  const leaving = new Set(drop)
  await assertRestoreKeepsFiles(top, restore, leaving)
  // The Trash can refuse; a restored edit cannot come back. So the new files
  // go first, and a refusal leaves every tracked edit as it was.
  const trashed: string[] = []
  for (const path of drop) {
    await trash!(targets.get(path)!)
    trashed.push(path)
  }
  // The Trash takes a while, so what stands in the way is looked at again.
  if (drop.length > 0) await assertRestoreKeepsFiles(top, restore, new Set())
  try {
    if (restore.length > 0) await personGit(top, ['restore', '--worktree', '--', ...restore.map(spec)])
    const intended = drop.filter((path) => byPath.get(path)?.worktree === 'A')
    if (intended.length > 0) await personGit(top, ['rm', '--cached', '-q', '--', ...intended.map(spec)])
  } catch (error) {
    fail('Could not discard', error)
  }
  return { restored: restore, trashed }
})

// ------------------------------------------------------------ pull and push

const pullFastForward = async (root: string): Promise<string[]> => {
  const mode = (await git(root, ['config', '--type=bool-or-str', '--get', 'pull.ff']).catch((error: { code?: number }) => {
    if (error.code === 1) return ''
    throw error
  })).trim()
  switch (mode) {
    case '': return []
    case 'true': return ['--ff']
    case 'false': return ['--no-ff']
    case 'only': return ['--ff-only']
    default: throw new Error('Git pull.ff must be true, false or only.')
  }
}

/**
 * What `git pull` does once its merge is in and `submodule.recurse` is on: the
 * same command, so a submodule's own `update` setting, which can name a
 * program, is passed over by `--checkout` as it is there. Left out, a
 * submodule stayed on its old commit and the next commit of everything moved
 * it back.
 */
const followSubmodules = async (root: string, before: string | null): Promise<string> => {
  const top = await checkoutTop(root)
  const behind = [...await submodulePlaces(top, 'HEAD')].filter(([, { wanted, at }]) => at !== wanted)
  /** Which submodules moved and which did not, read from where each one is. */
  const moved = async (): Promise<string> => {
    const now = await submodulePlaces(top, 'HEAD').catch(() => new Map() as Awaited<ReturnType<typeof submodulePlaces>>)
    const follows = ([path]: readonly [string, unknown]): boolean => now.get(path)?.at === now.get(path)?.wanted && now.has(path)
    const [done, left] = [behind.filter(follows), behind.filter((one) => !follows(one))].map((some) => some.map(([path]) => path).join(', '))
    return `${done ? ` Updated: ${done}.` : ''}${left ? ` Not updated: ${left}.` : ''}`
  }
  try {
    await assertSubmodulesKeepFiles(root, fetchCommit)
    await personGit(top, ['submodule', 'update', '--recursive', '--checkout'], NETWORK)
  } catch (error) {
    const said = await head(root) === before ? 'Could not pull:' : 'The pull is merged, but not every submodule was updated.'
    throw new Error(`${said}${await moved()} ${gitReason(error)}`)
  }
  return moved()
}

/**
 * Brings one commit to a submodule as `git submodule update` does: from the
 * branches of its remote, then by its id. No other submodule is asked for
 * anything, so a fetch told to leave submodules out stays that way.
 */
const fetchCommit = async (submodule: string, commit: string): Promise<void> => {
  await personGit(submodule, ['fetch'], NETWORK).catch(() => {})
  if (await git(submodule, ['cat-file', '-e', `${commit}^{commit}`]).then(() => true, () => false)) return
  const remotes = await listRemotes(submodule)
  const remote = remotes.includes('origin') ? 'origin' : remotes[0]
  if (remote) await personGit(submodule, ['fetch', '--', remote, commit], NETWORK).catch(() => {})
}

/**
 * Pulls the current branch from what it tracks. A clean pull says what
 * arrived; a conflicted merge stays in the working tree with its files
 * named, exactly as `merge` would leave it. The reconcile strategy is
 * merge, said explicitly: a rebase pull's conflict would pause mid-rebase,
 * the one state this module refuses to leave behind, and an unset
 * `pull.rebase` on modern git refuses divergence outright.
 */
export const pull = async (root: string): Promise<MergeOutcome> => withGitMutation(root, async () => {
  const before = await head(root)
  const branch = await currentBranch(root)
  if (branch === null) throw new Error('Could not pull: You are not currently on a branch.')
  const ff = await pullFastForward(root)
  const stashes = await settingOf(root, 'pull.autostash')
  const autostash = stashes === null ? [] : [stashes ? '--autostash' : '--no-autostash']
  const recurse = await recursesSubmodules(root)
  await personGit(root, ['fetch'], NETWORK).catch(error => fail('Could not pull', error))
  const fetchHead = (await git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'FETCH_HEAD'])).replace(/\r?\n$/, '')
  const available = await readFile(fetchHead, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  const revisions = [...new Set(available.split('\n').flatMap(line => {
    const [revision, status] = line.split('\t')
    return status === '' && revision && isSha(revision) ? [revision] : []
  }))]
  if (revisions.length === 0) throw new Error('Could not pull: There is no tracking information for the current branch.')
  const moved = 'The checkout or fetched revisions changed during the fetch. Try pulling again.'
  const setAside = await watchSetAside(root)
  const how = {
    stashes: stashes ?? await mergeStashes(root, branch),
    otherStrategy: await otherStrategy(root, branch),
    // A submodule told to stay out of the fetch lacks the commit it is about to move to.
    ...(recurse ? { fetch: fetchCommit } : {}),
  }
  await assertMergeKeepsFiles(root, revisions, how)
  if (await currentBranch(root) !== branch || await head(root) !== before) throw new Error(moved)
  if (await readFile(fetchHead, 'utf8').catch(() => null) !== available) throw new Error(moved)
  try {
    // Git reads the fetched heads and their descriptions together to generate its usual merge message.
    await personGit(root, ['merge', '--no-edit', keepIgnored, ...ff, ...autostash, 'FETCH_HEAD'], NETWORK)
  } catch (error) {
    const conflicts = await conflictedFiles(root).catch(() => [])
    if (conflicts.length > 0) {
      const stopped = await stoppedMerge(root)
      return {
        summary: `The pull hit ${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'}; resolve and commit to conclude the merge.`,
        conflicts,
        ...(stopped ? { stopped } : {}),
      }
    }
    fail('Could not pull', error)
  }
  const kept = await setAside()
  const followed = recurse
    ? await followSubmodules(root, before).catch((error: Error) => { throw new Error(`${error.message}${kept}`) })
    : ''
  const after = await head(root)
  if (before === after) return { summary: `Already up to date.${followed}`, conflicts: [] }
  const count = Number((await git(root, ['rev-list', '--count', `${before}..${after}`]).catch(() => '')).trim())
  return {
    summary: `${Number.isFinite(count) && count > 0 ? `Pulled ${count} commit${count === 1 ? '' : 's'}.` : 'Pulled.'}${followed}${kept}`,
    conflicts: kept ? await conflictedFiles(root).catch(() => []) : [],
  }
})

/**
 * Pushes the current branch. A branch that tracks nothing yet is pushed
 * with `-u` to origin — or to the only remote there is — so the first push
 * is one gesture, the way every git client makes it.
 */
/** Reads the names of configured remotes in a repository. */
export const listRemotes = async (root: string): Promise<string[]> =>
  (await git(root, ['remote']))
    .split(/[\r\n]+/)
    .filter((line) => line.length > 0)

const configValue = async (root: string, key: string): Promise<string> => (await git(root, ['config', '--get', key]).catch(() => '')).trim()

/** The push remote configured for `branch`: `branch.<name>.pushRemote`, then `remote.pushDefault`; null when neither is set. */
const pushRemoteOf = async (root: string, branch: string): Promise<string | null> =>
  (await configValue(root, `branch.${branch}.pushRemote`)) || (await configValue(root, 'remote.pushDefault')) || null

/** Every remote-tracking ref and the commit it names. */
const remoteRefs = async (root: string): Promise<Map<string, string>> => {
  const out = await git(root, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/remotes']).catch(() => '')
  return new Map(out.split('\n').filter(Boolean).map((line) => {
    const space = line.indexOf(' ')
    return [line.slice(space + 1), line.slice(0, space)] as const
  }))
}

/**
 * What a push did, read from git rather than predicted: the remote-tracking
 * refs it moved or created (named and counted), or else the refs its
 * `--porcelain` report says it sent. Nothing moved and nothing sent is
 * "Everything up to date."
 */
const pushSummary = async (root: string, before: Map<string, string>, porcelain: string): Promise<string> => {
  const after = await remoteRefs(root)
  const said: string[] = []
  for (const [ref, sha] of after) {
    const was = before.get(ref)
    if (was === sha) continue
    const name = ref.slice('refs/remotes/'.length)
    if (!was) { said.push(`Pushed ${name.slice(name.indexOf('/') + 1)} to ${name}.`); continue }
    const count = Number((await git(root, ['rev-list', '--count', `${was}..${sha}`]).catch(() => '')).trim())
    said.push(Number.isFinite(count) && count > 0 ? `Pushed ${count} commit${count === 1 ? '' : 's'} to ${name}.` : `Updated ${name}.`)
  }
  if (said.length > 0) return said.join(' ')
  const short = (ref: string): string => ref.replace(/^refs\/heads\//, '')
  const sent = porcelain.split('\n')
    .map((line) => /^([ +*-])\t([^:\t]+):([^\t]+)\t/.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => `Pushed ${short(match[2]!)} to ${short(match[3]!)}.`)
  return sent.length > 0 ? sent.join(' ') : 'Everything up to date.'
}

/**
 * `expected.branch` is the branch the person was offered to push. A checkout
 * that has switched since is refused rather than pushed: what goes out is
 * then what the button said, or nothing. The check and the push hold the
 * checkout's mutation queue together, so no host checkout lands between
 * them and the branch git pushes is the branch that was checked.
 *
 * Where a tracked branch goes is git's to decide. A branch with an upstream
 * runs plain `git push`, so `branch.<name>.pushRemote`, `remote.pushDefault`,
 * `push.default` and `simple`'s refusal all apply as they would in a
 * terminal, and the summary reports what git did. A branch with no upstream
 * is a first push and ours to place: it goes to its configured push remote,
 * or else `origin` (or the one remote), under its own name, and starts
 * tracking it there.
 */
export const push = async (root: string, expected: { readonly branch?: string } = {}): Promise<{ summary: string }> => withGitMutation(root, async () => {
  const branch = await currentBranch(root)
  if (!branch) throw new Error('HEAD is detached; there is no branch to push.')
  if (expected.branch !== undefined && branch !== expected.branch) {
    throw new Error(`${basename(root)} is on ${branch} now, not ${expected.branch}, so nothing was pushed.`)
  }
  if (await upstreamOf(root)) {
    const before = await remoteRefs(root)
    let porcelain = ''
    try {
      porcelain = await personGit(root, ['push', '--porcelain'], NETWORK)
    } catch (error) {
      fail('Could not push', error)
    }
    return { summary: await pushSummary(root, before, porcelain) }
  }
  const remotes = await listRemotes(root)
  if (remotes.length === 0) throw new Error('This repository has no remote to push to.')
  const remote = (await pushRemoteOf(root, branch)) ?? (remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0]! : null)
  if (!remote) throw new Error(`Several remotes (${remotes.join(', ')}) and no upstream — set one first.`)
  if (remote.startsWith('-')) throw new Error(`The remote "${remote}" is not a name git can push to.`)
  try {
    await personGit(root, ['push', '-u', '--', remote, `refs/heads/${branch}:refs/heads/${branch}`], NETWORK)
  } catch (error) {
    fail('Could not push', error)
  }
  return { summary: `Pushed ${branch} to ${remote} and set it to track ${remote}/${branch}.` }
})

/** Fetches every remote, pruning remote-tracking refs their remote dropped. */
export const fetch = async (root: string): Promise<{ summary: string }> => withGitMutation(root, async () => {
  const remotes = await listRemotes(root)
  if (remotes.length === 0) throw new Error('This repository has no remote to fetch from.')
  try {
    await personGit(root, ['fetch', '--all', '--prune'], NETWORK)
  } catch (error) {
    fail('Could not fetch', error)
  }
  return { summary: `Fetched ${remotes.join(', ')}.` }
})

// --------------------------------------------------------- merge and rebase

/** For a merge the desk makes as part of another step, rather than the one a person asked for by name. */
interface MergeHow {
  /** The commit `ref` was looked at as: one that moved since is refused. */
  readonly at?: string
  /** False in a checkout an agent writes in: a hook there can be the agent's own. */
  readonly hooks?: false
}

/** Merges a revision into the current branch, leaving conflicts in place. */
export const merge = async (root: string, ref: string, expectedBranch?: string, how: MergeHow = {}): Promise<MergeOutcome> =>
  withGitMutation(root, () => mergeWithin(root, ref, expectedBranch, undefined, how))

/**
 * The subject git itself would have written had it been handed the name.
 * The merge is pinned to the commit the name resolved to, so a branch that
 * moves underneath cannot change what lands — but handed a bare commit id,
 * git writes "Merge commit '<sha>'", and the history then shows forty hex
 * characters where the person picked a branch. A name that is not a branch
 * (a tag, a commit id) keeps git's own wording.
 *
 * The subject comes from `git fmt-merge-msg`, fed the line `git merge` itself
 * would have fed it, so " into <branch>" follows the person's
 * `merge.suppressDest` exactly as their own merge would. `--no-log`: a
 * configured `merge.log` is appended by `git merge` to the message it is given.
 */
const mergeMessage = async (root: string, ref: string, revision: string, branch: string | null): Promise<string | null> => {
  let full: string
  try {
    full = (await git(root, ['rev-parse', '--symbolic-full-name', ref])).trim()
  } catch {
    return null
  }
  const kind = full.startsWith('refs/heads/') ? 'branch' : full.startsWith('refs/remotes/') ? 'remote-tracking branch' : null
  if (!kind) return null
  const name = full.slice(kind === 'branch' ? 'refs/heads/'.length : 'refs/remotes/'.length)
  const dir = await mkdtemp(join(tmpdir(), 'hd-merge-msg-'))
  try {
    const sources = join(dir, 'FETCH_HEAD')
    await writeFile(sources, `${revision}\t\t${kind} '${name}' of .\n`)
    const into = branch ? await intoName(root, branch) : null
    const subject = (
      await personGit(root, ['fmt-merge-msg', '--no-log', ...(into !== null ? ['--into-name', into] : []), '-F', sources])
    ).split('\n')[0]!.trim()
    return subject.length > 0 ? subject : null
  } catch {
    return null
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Words as git splits a config value of options (`split_cmdline`): runs of
 * whitespace part them, single quotes keep everything, double quotes keep
 * everything but a backslash, which takes the next character literally, as it
 * does unquoted. An unclosed quote is git refusing the value: null.
 */
const splitOptions = (value: string): string[] | null => {
  const words: string[] = []
  let word: string | null = null
  let quote: string | null = null
  for (let at = 0; at < value.length; at += 1) {
    let c = value[at]!
    if (quote === null && /\s/.test(c)) {
      if (word !== null) words.push(word)
      word = null
      continue
    }
    word ??= ''
    if (quote === null && (c === "'" || c === '"')) quote = c
    else if (c === quote) quote = null
    else {
      if (c === '\\' && quote !== "'") {
        at += 1
        if (at >= value.length) return null
        c = value[at]!
      }
      word += c
    }
  }
  if (quote !== null) return null
  if (word !== null) words.push(word)
  return words
}

/** The words of `branch.<name>.mergeOptions`; null when git refuses the value. */
const mergeOptions = async (root: string, branch: string): Promise<string[] | null> =>
  splitOptions(await personGit(root, ['config', '--get', `branch.${branch}.mergeOptions`]).catch(() => ''))

/**
 * The `--into-name` a destination's `branch.<name>.mergeOptions` gives `git merge`,
 * which names the destination in the subject instead of the branch itself. The
 * last one wins, as on git's own command line.
 */
const intoName = async (root: string, branch: string): Promise<string | null> => {
  const words = await mergeOptions(root, branch)
  if (words === null) return null
  let into: string | null = null
  words.forEach((word, at) => {
    if (word.startsWith('--into-name=')) into = word.slice('--into-name='.length)
    else if (word === '--into-name' && words[at + 1] !== undefined) into = words[at + 1]!
    else if (word === '--no-into-name') into = null
  })
  return into
}

const mergeWithin = async (root: string, ref: string, expectedBranch?: string, prepare?: () => Promise<() => void>, { at, hooks }: MergeHow = {}): Promise<MergeOutcome> => {
  const before = await head(root)
  const revision = await resolveCommitish(root, ref)
  if (at !== undefined && revision !== at) throw new Error(`${ref} changed while it was being merged, so nothing was merged. Look again before merging.`)
  const branch = await currentBranch(root)
  const moved = 'The destination branch changed. Close this question and check Changes before merging.'
  if (expectedBranch !== undefined && branch !== expectedBranch) throw new Error(moved)
  const destination = branch ? `refs/heads/${branch}` : null
  if (destination) {
    // Prove we can read back the destination before Git moves it. An unborn branch has only a name yet.
    if (before === null) checkRevisionName(destination)
    else await resolveCommitish(root, destination)
  }
  const message = await mergeMessage(root, ref, revision, branch)
  const how = { stashes: await mergeStashes(root, branch), otherStrategy: await otherStrategy(root, branch) }
  const setAside = await watchSetAside(root)
  const check = await prepare?.()
  // After the preparation: what it takes its time over, a file can appear in.
  await assertMergeKeepsFiles(root, [revision], how)
  // Preparing reads the attempt again, which takes a while, and Git merges into whatever is checked out by then.
  if (expectedBranch !== undefined && await currentBranch(root) !== expectedBranch) throw new Error(moved)
  const without = hooks === false ? ['-c', 'core.hooksPath=/dev/null', ...await gitCommandsOff(root)] : []
  check?.()
  try {
    await personGit(root, [...without, 'merge', '--no-edit', keepIgnored, ...(message ? ['-m', message] : []), revision])
  } catch (error) {
    const conflicts = await conflictedFiles(root).catch(() => [])
    if (conflicts.length > 0) {
      const stopped = await stoppedMerge(root)
      return {
        summary: `Merging ${ref} hit ${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'}; resolve and commit to conclude it.`,
        conflicts,
        ...(stopped ? { stopped } : {}),
      }
    }
    fail(`Could not merge ${ref}`, error)
  }
  // Capture the destination while competing host checkout and ref mutations
  // still wait on this operation, then return that observation with the result.
  const after = destination ? await resolveCommitish(root, destination) : await head(root)
  const kept = await setAside()
  return {
    summary: before === after ? `Already up to date with ${ref}.` : `Merged ${ref}.${kept}`,
    conflicts: kept ? await conflictedFiles(root).catch(() => []) : [],
    ...(branch && after ? {merged:{branch, commit:after, ...(kept ? {note:kept.trim()} : {})}} : {}),
  }
}

/** The merge underway in `root` — its `MERGE_HEAD`, branch and attempt — or null when there is none. */
export const stoppedMerge = async (root: string): Promise<GitStoppedMerge | null> => {
  if ((await concluding(root)) !== 'merge') return null
  const mergeHead = (await git(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).catch(() => '')).trim()
  if (!mergeHead) return null
  const attempt = await mergeAttempt(root)
  return { branch: await currentBranch(root), mergeHead, ...(attempt ? { attempt } : {}) }
}

/**
 * Abandons a merge underway and puts the checkout back as it was before it
 * began: `git merge --abort`. Only the merge that was shown: `expected` is its
 * `MERGE_HEAD`, its branch when it had one, and its attempt when the surface
 * read one, so a stale button can neither reset a checkout that has moved on
 * nor abort a newer merge — with whatever was resolved in it so far — even
 * one that merges the same commit into the same branch again (#2558). A
 * cherry-pick or a revert is not touched.
 */
export const mergeAbort = async (
  root: string,
  expected: { readonly mergeHead: string; readonly branch?: string | null; readonly attempt?: string | null },
): Promise<{ summary: string }> => withGitMutation(root, async () => {
  const underway = await stoppedMerge(root)
  if (!underway) throw new Error('No merge is underway here, so there is nothing to abort.')
  if (
    underway.mergeHead !== expected.mergeHead ||
    (expected.branch != null && underway.branch !== expected.branch) ||
    (expected.attempt != null && underway.attempt !== expected.attempt)
  ) {
    throw new Error('This is not the merge that was shown here: it ended, or another one started since, so nothing was aborted. Look again before aborting.')
  }
  await assertMergeEndKeepsFiles(root, 'abort')
  const setAside = await watchSetAside(root)
  try {
    await personGit(root, ['merge', '--abort'])
  } catch (error) {
    fail('Could not abort the merge', error)
  }
  const kept = await setAside()
  return { summary: kept ? `The merge is aborted.${kept}` : 'The merge is aborted; the checkout is as it was before it.' }
})

/** A person's merge answer is earned by reachability on the named destination. */
export const verifyMerge = async (root: string, revision: string, expectedBranch: string): Promise<{ branch: string; commit: string }> =>
  withGitMutation(root, () => verifyMergeWithin(root, revision, expectedBranch))

/** The worktree a local branch is checked out in, from git's own list; null when none has it. */
const checkedOutIn = async (root: string, branch: string): Promise<string | null> => {
  let path: string | null = null
  for (const field of (await git(root, ['worktree', 'list', '--porcelain', '-z'])).split('\0')) {
    if (field.startsWith('worktree ')) path = field.slice('worktree '.length)
    else if (field === `branch refs/heads/${branch}`) return path
  }
  return null
}

/**
 * The destination a person named: the branch checked out here, or a local
 * branch that is not — the project's base branch, when the Team's own work
 * sits on the branch checked out here and merging into that would change
 * nothing.
 */
const destinationOf = async (root: string, expectedBranch: string): Promise<{ branch: string; checkedOut: boolean }> => {
  const branch = await currentBranch(root)
  if (branch === expectedBranch) {
    if (await concluding(root)) throw new Error('Conclude the current Git operation before verifying the merge.')
    return { branch, checkedOut: true }
  }
  await checkBranchName(root, expectedBranch)
  try {
    await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${expectedBranch}^{commit}`])
  } catch {
    throw new Error(`There is no branch ${expectedBranch} here any more. Check Changes before merging.`)
  }
  return { branch: expectedBranch, checkedOut: false }
}

const verifyMergeWithin = async (root: string, revision: string, expectedBranch: string): Promise<{ branch: string; commit: string }> => {
  const { branch } = await destinationOf(root, expectedBranch)
  const picked = await resolveCommitish(root, revision)
  const commit = await resolveCommitish(root, `refs/heads/${branch}`)
  try {
    await git(root, ['merge-base', '--is-ancestor', picked, commit])
  } catch {
    throw new Error(`The picked attempt is not reachable from ${branch}. Merge it before recording this answer.`)
  }
  return { branch, commit }
}

/** Holds the destination lock through preparation, merge and reachability verification.
 * Preparation returns a synchronous live-state check, called immediately before Git writes.
 */
export const mergeVerified = async (root: string, revision: string, expectedBranch: string, prepare: () => Promise<() => void>): Promise<LandedMerge> => withGitMutation(root, async () => {
  const destination = await destinationOf(root, expectedBranch)
  if (!destination.checkedOut) {
    await fastForwardWithin(root, revision, destination.branch, prepare)
    return verifyMergeWithin(root, revision, expectedBranch)
  }
  // Asked again after it landed, as when the answer could not be saved: Git would refuse over the conflicts its first time left.
  const landed = await verifyMergeWithin(root, revision, expectedBranch).catch(() => null)
  if (landed) {
    const check = await prepare()
    check()
    return landed
  }
  const outcome = await mergeWithin(root, revision, expectedBranch, prepare)
  // Once it landed, conflicts are those of the person's own edits coming back: a note, never a failure.
  if (outcome.conflicts.length && !outcome.merged) throw new Error(outcome.summary)
  const note = outcome.merged?.note
  return { ...await verifyMergeWithin(root, revision, expectedBranch), ...(note ? { note } : {}) }
})

/**
 * Moves a branch no checkout has to a commit that already contains it — the
 * only merge that needs no working tree, so none is touched. A branch that
 * has moved on is refused, never merged: that merge has conflicts to show,
 * and only a checkout can show them.
 */
const fastForwardWithin = async (root: string, revision: string, branch: string, prepare: () => Promise<() => void>): Promise<void> => {
  const noCheckout = async (): Promise<void> => {
    const elsewhere = await checkedOutIn(root, branch)
    if (elsewhere) throw new Error(`${branch} is checked out in ${basename(elsewhere)}. Merge it there, then choose I merged it.`)
  }
  await noCheckout()
  const picked = await resolveCommitish(root, revision)
  const tip = await resolveCommitish(root, `refs/heads/${branch}`)
  if (picked === tip) return
  try {
    await git(root, ['merge-base', '--is-ancestor', tip, picked])
  } catch {
    throw new Error(`${branch} has commits the picked attempt does not have, so it cannot simply move forward to it. Check out ${branch} in Changes, merge the attempt there, then choose I merged it.`)
  }
  const check = await prepare()
  // As in `mergeWithin`: a checkout that took the branch meanwhile would have it moved under its files.
  await noCheckout()
  check()
  try {
    // The old tip is named, so a branch that moved since the read is refused by git itself.
    await personGit(root, ['update-ref', '-m', `merge ${picked.slice(0, 7)}: fast-forward`, `refs/heads/${branch}`, picked, tip])
  } catch (error) {
    fail(`Could not move ${branch} forward`, error)
  }
}

/**
 * Rebases the current branch onto a revision — and aborts itself on
 * conflict. That nothing changed is said only once it is read back: the same
 * branch at the same commit, the same status, the same ignored files, nothing
 * new where the rebase writes, no rebase underway and no edits left in a stash.
 * See the module note: a paused rebase is a state this app
 * has no surface for.
 */
export const rebase = async (root: string, onto: string): Promise<{ summary: string }> => withGitMutation(root, async () => {
  const revision = await resolveCommitish(root, onto)
  const setAside = await watchSetAside(root)
  const writes = await assertRebaseKeepsFiles(root, revision, {
    stashes: await settingOf(root, 'rebase.autostash') === true,
    remakesMerges: !/^(?:|false|no|off|0)$/i.test(await configValue(root, 'rebase.rebaseMerges')),
  })
  // After the look, which found nothing of the person's where the rebase writes: what stands there later was left behind.
  const top = (await git(root, ['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, '')
  const place = async (): Promise<string> => {
    const status = await git(top, ['status', '--porcelain=v1', '--ignored=matching', '-z'])
    const tracked = new Set((await git(top, ['ls-files', '-z'])).split('\0'))
    const own = parsePorcelain(status).filter(({ index }) => index === '?' || index === '!').map(({ path }) => path)
    const found = await Promise.all([...new Set([...own, ...writes])].filter((path) => !tracked.has(path)).sort().map(async (path) => {
      const file = join(top, path)
      const now = await lstat(file).catch(() => null)
      return [path, !now ? 'gone' : now.isDirectory() ? (await readdir(file)).sort().join('/') : [now.ino, now.size, now.mtimeMs].join(':')]
    }))
    return JSON.stringify([await head(root), await currentBranch(root), status, found])
  }
  const before = await place()
  try {
    await personGit(root, ['rebase', revision])
  } catch (error) {
    // Read the wreckage before undoing it: the abort is what makes this verb
    // safe, and it is also what destroys the only evidence of *where* the
    // rebase stopped. "It would not apply cleanly" with no files named leaves
    // a person to re-run the rebase by hand just to learn that much.
    const conflicts = await conflictedFiles(root).catch(() => [])
    // With none underway there is nothing to abort: Git refused before it began.
    const underway = async (): Promise<boolean> => (await Promise.all(['rebase-merge', 'rebase-apply'].map(async (name) =>
      stat((await git(root, ['rev-parse', '--path-format=absolute', '--git-path', name])).replace(/\r?\n$/, '')).then(() => true, () => false)))).includes(true)
    await personGit(root, ['rebase', '--abort']).catch(() => {})
    const kept = await setAside()
    const undone = await underway()
      ? 'and could not be undone: it is still underway. Finish or abort it in a terminal.'
      : !kept && await place().catch(() => null) === before
        ? 'and was aborted; nothing changed.'
        : `and was aborted, but the checkout is not as it was. Look in Changes.${kept}`
    const named =
      conflicts.length > 0
        ? ` ${conflicts.length === 1 ? 'The file that clashed' : `The ${conflicts.length} files that clashed`}: ${conflicts.join(', ')}.`
        : ''
    throw new Error(
      `The rebase onto ${onto} would not apply cleanly ${undone}${named} (${gitReason(error)})`,
    )
  }
  return { summary: `Rebased onto ${onto}.${await setAside()}` }
})

// ------------------------------------------------- revert and cherry-pick

/**
 * Reverts one commit — a merge against its first parent, the mainline every
 * client assumes. Conflicts stay in the tree; committing concludes the
 * revert, exactly as with a merge.
 */
export const revertCommit = async (root: string, sha: string): Promise<MergeOutcome> => withGitMutation(root, async () => {
  if (!isSha(sha)) throw new Error(`"${sha}" is not a commit id.`)
  const parents = (await git(root, ['show', '-s', '--format=%P', sha])).trim().split(' ').filter(Boolean)
  const mainline = parents.length > 1 ? ['-m', '1'] : []
  if (parents[0]) await assertChangeKeepsFiles(root, sha, parents[0])
  try {
    await personGit(root, ['revert', '--no-edit', ...mainline, sha])
  } catch (error) {
    const conflicts = await conflictedFiles(root).catch(() => [])
    if (conflicts.length > 0) {
      return {
        summary: `Reverting hit ${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'}; resolve and commit to conclude it.`,
        conflicts,
      }
    }
    fail('Could not revert', error)
  }
  return { summary: `Reverted ${sha.slice(0, 7)}.`, conflicts: [] }
})

/** Cherry-picks one commit onto the current branch. Merges are refused. */
export const cherryPick = async (root: string, sha: string): Promise<MergeOutcome> => withGitMutation(root, async () => {
  if (!isSha(sha)) throw new Error(`"${sha}" is not a commit id.`)
  const parents = (await git(root, ['show', '-s', '--format=%P', sha])).trim().split(' ').filter(Boolean)
  if (parents.length > 1) {
    throw new Error('That is a merge commit; cherry-pick the commits it merged instead.')
  }
  await assertChangeKeepsFiles(root, parents[0] ?? null, sha)
  try {
    await personGit(root, ['cherry-pick', sha])
  } catch (error) {
    const conflicts = await conflictedFiles(root).catch(() => [])
    if (conflicts.length > 0) {
      return {
        summary: `The cherry-pick hit ${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'}; resolve and commit to conclude it.`,
        conflicts,
      }
    }
    fail('Could not cherry-pick', error)
  }
  return { summary: `Cherry-picked ${sha.slice(0, 7)}.`, conflicts: [] }
})

// -------------------------------------------------------------------- reset

export type ResetMode = 'soft' | 'mixed' | 'hard'

/**
 * Moves the current branch to a commit. Soft and mixed destroy nothing —
 * the work sits in the tree either way. Hard is the one verb in this file
 * that erases uncommitted work, and it runs only because the dialog that
 * calls it says so in red and asks again. Files Git does not track are not in
 * that sentence, so the first ask is refused with their names;
 * `overwriteIgnored` is the person's yes to exactly those, as they were.
 */
export const reset = async (root: string, to: string, mode: ResetMode, overwriteIgnored?: string): Promise<void> => withGitMutation(root, async () => {
  if (mode !== 'soft' && mode !== 'mixed' && mode !== 'hard') throw new Error(`"${mode}" is not a reset mode.`)
  const target = await resolveCommitish(root, to)
  if (mode === 'hard') await assertHardResetAgreed(root, target, overwriteIgnored)
  try {
    await personGit(root, ['reset', `--${mode}`, target])
  } catch (error) {
    fail('Could not reset', error)
  }
})

// ----------------------------------------------------------------- checkout

/**
 * Checks a commit out detached — reading an old state, not moving a branch.
 * The same dirty-tree refusal every checkout gets applies; the caller runs
 * that preflight, the way `git/createBranch` composes it.
 */
export const checkoutCommit = async (root: string, sha: string, leave?: string): Promise<void> => withGitMutation(root, async () => {
  if (!isSha(sha)) throw new Error(`"${sha}" is not a commit id.`)
  await assertNoCommitLeft(root, sha, leave)
  await assertIgnoredFilesPreserved(root, [sha])
  try {
    await personGit(root, ['checkout', '--detach', keepIgnored, sha])
  } catch (error) {
    fail('Could not check the commit out', error)
  }
})

// ----------------------------------------------------------------- branches

/** `allowed` throws when this branch may not be renamed. It is asked last: nothing is waited for between it and Git. */
export const renameBranch = async (root: string, from: string, to: string, allowed?: (branch: string) => void): Promise<void> => withGitMutation(root, async () => {
  const branch = await checkBranchName(root, from)
  await checkBranchName(root, to)
  allowed?.(branch)
  try {
    await personGit(root, ['branch', '-m', branch, to])
  } catch (error) {
    fail(`Could not rename ${from}`, error)
  }
})

/**
 * Deletes a branch. Unmerged work refuses unless forced — that refusal is
 * git's own and it is the right one — and the current branch refuses
 * always, in words, before git says something less helpful.
 */
export const deleteBranch = async (root: string, name: string, force = false): Promise<void> => withGitMutation(root, async () => {
  await checkBranchName(root, name)
  if ((await currentBranch(root)) === name) {
    throw new Error(`${name} is checked out; switch away before deleting it.`)
  }
  try {
    await personGit(root, ['branch', force ? '-D' : '-d', name])
  } catch (error) {
    fail(`Could not delete ${name}`, error)
  }
})

// --------------------------------------------------------------------- tags

/** A tag at a commit — annotated when it carries a message. */
export const createTag = async (root: string, name: string, at: string, message?: string): Promise<void> => {
  if (!isSha(at)) throw new Error(`"${at}" is not a commit id.`)
  if (name.startsWith('-')) throw new Error(`"${name}" is not a usable tag name.`)
  try {
    await git(root, ['check-ref-format', `refs/tags/${name}`])
  } catch {
    throw new Error(`"${name}" is not a usable tag name.`)
  }
  try {
    await personGit(root, message && message.trim().length > 0 ? ['tag', '-a', name, '-m', message, at] : ['tag', name, at])
  } catch (error) {
    fail(`Could not tag ${at.slice(0, 7)}`, error)
  }
}

export const deleteTag = async (root: string, name: string): Promise<void> => {
  if (name.startsWith('-')) throw new Error(`"${name}" is not a usable tag name.`)
  try {
    await personGit(root, ['tag', '-d', name])
  } catch (error) {
    fail(`Could not delete the tag ${name}`, error)
  }
}

// ------------------------------------------------------------------ stashes

/**
 * All worktrees share one list of stashes, and Git drops by place. So what the
 * desk does to the list waits for its turn there too, inside the checkout's own.
 */
const withStashList = async <T>(root: string, operation: () => Promise<T>): Promise<T> => withGitMutationAt(`${await commonDir(root)} stashes`, operation)

/** Sets the working tree aside, untracked files included. */
export const stashSave = async (root: string, message?: string): Promise<void> => withGitMutation(root, async () => {
  const label = message?.trim()
  // A stash ends in a hard reset, which puts every tracked file back.
  if (await head(root)) await assertStashKeepsFiles(root)
  try {
    const out = await withStashList(root, () => personGit(root, [
      'stash',
      'push',
      '--include-untracked',
      ...(label && label.length > 0 ? ['-m', label] : []),
    ]))
    if (/No local changes to save/i.test(out)) throw new Error('There is nothing to stash.')
  } catch (error) {
    fail('Could not stash', error)
  }
})

const stashes = async (root: string): Promise<readonly { readonly ref: string; readonly commit: string }[]> =>
  (await git(root, ['stash', 'list', '--format=%gd%x00%H'])).split('\n').flatMap((line) => {
    const [ref, commit] = line.split('\0')
    return ref && commit ? [{ ref, commit }] : []
  })

/**
 * The stash a person was shown, as the commit it is and where it stands now.
 * All worktrees share one list, so its place moves whenever a stash is made or
 * dropped in any of them; the commit does not. A caller that names no commit
 * means whatever stands at `ref`.
 */
const stashShown = async (root: string, ref: string, sha: string | undefined, doing: string): Promise<{ readonly ref: string; readonly commit: string }> => {
  checkStashRef(ref)
  const all = await stashes(root)
  const found = sha === undefined ? all.find((stash) => stash.ref === ref) : all.find((stash) => stash.commit === sha)
  if (found) return found
  throw new Error(sha === undefined ? `${doing}: there is no ${ref}.` : 'The stash list changed. Look again.')
}

/**
 * Drops the stash that is `commit`. Git drops by place, and reads the place
 * itself a moment after the host did, so a stash made in between moves it. The
 * desk makes none meanwhile; an agent or a terminal can. Git says which commit
 * it took: one that was not meant goes back on the list, and
 * the right one is looked for again. Where Git's words do not say it, the list
 * does, as far as it can.
 */
const dropStash = (root: string, ref: string, sha: string | undefined): Promise<void> => withStashList(root, async () => {
  const doing = 'Could not drop the stash'
  let { ref: place, commit } = await stashShown(root, ref, sha, doing)
  for (let tries = 3; ; tries -= 1) {
    const before = await stashes(root)
    const said = await personGit(root, ['stash', 'drop', place], undefined, { LC_ALL: 'C' }).catch((error: unknown) => fail(doing, error))
    let took = /\(([0-9a-f]{40,64})\)/.exec(said)?.[1]
    if (!took) {
      const left = new Set((await stashes(root)).map((stash) => stash.commit))
      if (!left.has(commit)) return
      took = before.find((stash) => !left.has(stash.commit))?.commit
      if (!took) throw new Error('The stash list changed. Look again.')
    }
    if (took === commit) return
    try {
      const message = (await git(root, ['show', '-s', '--format=%s', took])).trim()
      await personGit(root, ['stash', 'store', '-m', message, took])
    } catch (error) {
      fail(`Another stash took this one's place and was dropped instead. Its work is still in the commit ${took}. Putting it back`, error)
    }
    if (tries === 1) throw new Error('The stash list changed. Look again.')
    ;({ ref: place, commit } = await stashShown(root, ref, commit, doing))
  }
})

/**
 * Applies a stash — dropping it too when `pop`. On conflict git itself
 * keeps the entry, pop or not, so nothing set aside is ever lost to a
 * conflicted apply; the files are named and the tree shows them.
 *
 * It is applied by its commit, and a pop drops afterwards: `git stash pop`
 * keeps only the place in mind, and another worktree can stash while the files
 * are being written.
 */
export const stashApply = async (root: string, ref: string, pop = false, sha?: string): Promise<MergeOutcome> => withGitMutation(root, async () => {
  const { commit } = await stashShown(root, ref, sha, 'Could not apply the stash')
  const [stash, base, , untracked] = (await git(root, ['show', '-s', '--format=%H %P', commit])).trim().split(' ')
  if (stash && base) await assertChangeKeepsFiles(root, base, stash, untracked)
  try {
    await personGit(root, ['stash', 'apply', commit])
  } catch (error) {
    const conflicts = await conflictedFiles(root).catch(() => [])
    if (conflicts.length > 0) {
      return {
        summary: `Applying the stash hit ${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'}; the stash entry was kept.`,
        conflicts,
      }
    }
    fail('Could not apply the stash', error)
  }
  if (!pop) return { summary: 'Applied the stash.', conflicts: [] }
  // The files are back, so a drop that did not happen is said beside that and is no failure.
  const kept = await dropStash(root, ref, commit).then(() => null, (error: unknown) => error instanceof Error ? error.message : String(error))
  return { summary: kept === null ? 'Applied and dropped the stash.' : `Applied the stash. ${kept}`, conflicts: [] }
})

/** Drops the stash that was shown, `sha`; the last copy of what it holds. */
export const stashDrop = async (root: string, ref: string, sha?: string): Promise<void> =>
  withGitMutation(root, () => dropStash(root, ref, sha))

// ---------------------------------------------------------- patch and diff

/** One commit as a mail-format patch, the text `git am` takes. */
export const patch = async (root: string, sha: string): Promise<string> => {
  if (!isSha(sha)) throw new Error(`"${sha}" is not a commit id.`)
  try {
    return await git(root, ['format-patch', '-1', '--stdout', sha])
  } catch (error) {
    return fail('Could not build the patch', error)
  }
}

/** Whether `ancestor` is reachable from `descendant`; a revision that names no commit is a refusal, as in `diffRange`. */
export const isAncestor = async (root: string, ancestor: string, descendant: string): Promise<boolean> => {
  const older = await resolveCommitish(root, ancestor)
  const newer = await resolveCommitish(root, descendant)
  try {
    await git(root, ['--no-replace-objects', 'merge-base', '--is-ancestor', older, newer])
    return true
  } catch (error) {
    if ((error as { code?: number }).code === 1) return false
    return fail('Could not compare the commits', error)
  }
}

/**
 * The newest of a Team's recorded changes that a branch holds and did not hold
 * at `since` (#2932). Each change is read along its own line of commits, by
 * first parents: work it took in with a merge is not its own. A change Git no
 * longer has is passed over. Null when the branch holds none of them.
 */
export const landedRevision = async (root: string, branch: string, since: string, made: readonly { readonly from: string; readonly to: string }[]): Promise<string | null> => {
  const list = async (...args: string[]): Promise<readonly string[]> =>
    (await git(root, ['--no-replace-objects', 'rev-list', ...args, '--'])).split('\n').filter(Boolean)
  const spans = [...new Set(made.filter((one) => isSha(one.from) && isSha(one.to)).map((one) => `${one.from}..${one.to}`))]
  if (spans.length === 0 || !isSha(since)) return null
  // The whole name of one branch, read as nothing else: any name Git allows, and no revision syntax.
  const tip = (await git(root, ['show-ref', '--verify', '--hash', `refs/heads/${branch}`]).catch(() => '')).trim()
  if (!isSha(tip)) return null
  const there = await list('--topo-order', `${since}..${tip}`)
  if (there.length === 0) return null
  const own = new Set((await Promise.all(spans.map((span) => list('--first-parent', span).catch(() => [])))).flat())
  return there.find((sha) => own.has(sha)) ?? null
}

export const diffRange = async (root: string, from: string, to: string, fullIndex = false, fromMergeBase = false): Promise<string> => {
  let base = await resolveCommitish(root, from)
  const target = await resolveCommitish(root, to)
  try {
    if (fromMergeBase) {
      try {
        base = (await git(root, ['--no-replace-objects', 'merge-base', base, target])).trim()
      } catch (error) {
        // Unrelated histories can still be compared as trees.
        if ((error as { code?: number }).code !== 1) throw error
      }
    }
    // a/ and b/ whatever the repository's diff settings say, as in git.ts (#171).
    return await git(root, ['--no-replace-objects', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', ...(fullIndex ? ['--full-index'] : []), base, target])
  } catch (error) {
    return fail('Could not diff', error)
  }
}

// ------------------------------------------------------------- pull request

/**
 * `git@host:owner/repo.git` and friends, parsed to the https page a browser
 * opens. Credentials embedded in the remote — a token in an https URL — are
 * stripped before anything leaves this process: the result is handed to the
 * system browser, and a secret in that URL would land in its history.
 */
/** `ssh://[user@]host[:port]/path` → the https page, without the port. */
const overSsh = (remote: string): string | null => {
  try {
    const url = new URL(remote)
    /* A remote with no path — `ssh://git@github.com` — names no repository,
       and `https://github.com/compare/…` built from it is a page that does
       not exist: the same kind of wrong link this function was changed to
       stop producing. Null, the answer for any remote it cannot name. `ssh:`
       is not a WHATWG special scheme, so an absent path is `''`, not `/`. */
    if (url.pathname.replace(/\/+$/, '') === '') return null
    return `https://${url.hostname}${url.pathname}`
  } catch {
    return null
  }
}

/** `git@host:owner/repo` — scp-like, where the colon is not a port. */
const scpLike = (remote: string): string | null => {
  const found = /^git@([^:/@]+):(.+)$/.exec(remote)
  return found ? `https://${found[1]}/${found[2]}` : null
}

const webUrl = (remote: string): URL | null => {
  const cleaned = remote.trim().replace(/\.git$/, '')
  /* Two spellings that look alike and are not.
     `ssh://git@host:22/owner/repo` is a real URL, and its colon introduces a
     **port**. `git@host:owner/repo` is scp-like syntax, not a URL at all, and
     its colon separates the path. One regex read both, so a remote carrying
     an explicit port produced `https://github.com/22/owner/repo` — a link to
     a repository nobody owns. Parsing the URL form as a URL is what tells
     them apart; the port is then dropped rather than carried, because the web
     page is not served on the ssh port. */
  const candidate = /^ssh:\/\//i.test(cleaned) ? overSsh(cleaned) : scpLike(cleaned) ?? cleaned
  if (candidate === null) return null
  if (!/^https?:\/\//.test(candidate)) return null
  try {
    const url = new URL(candidate)
    url.username = ''
    url.password = ''
    url.search = ''
    url.hash = ''
    return url
  } catch {
    return null
  }
}

/** Local preflight for the checkout-based GitHub PR reader. This does not check sign-in or contact the forge. */
export const hasGitHubRemote = async (root: string): Promise<boolean> => {
  const remotes = await listRemotes(root).catch(() => [])
  const urls = await Promise.all(remotes.map(remote => git(root, ['remote', 'get-url', remote]).catch(() => '')))
  return urls.some(raw => {
    const url = webUrl(raw)
    return url?.hostname === 'github.com' && /^\/[\w.-]+\/[\w.-]+\/?$/.test(url.pathname)
  })
}

/**
 * Where "open a pull request for this branch" goes, for the forges whose
 * compare pages are well-known — by exact hostname, so `github.example.com`
 * never gets a github.com-shaped URL it does not serve. Null — not an
 * error — when the remote is somewhere this cannot name; the menu row says
 * why it is grey.
 */
export const pullRequestUrl = async (root: string, branch: string): Promise<string | null> => {
  await checkBranchName(root, branch)
  const remotes = await listRemotes(root)
  const remote = remotes.includes('origin') ? 'origin' : remotes[0]
  if (!remote) return null
  const url = webUrl(await git(root, ['remote', 'get-url', remote]).catch(() => ''))
  if (!url) return null
  const base = `https://${url.hostname}${url.pathname.replace(/\/+$/, '')}`
  const name = encodeURIComponent(branch)
  /* A branch in a *path* keeps its slashes. `encodeURIComponent` turns
     `feature/login` into `feature%2Flogin`, and GitHub's compare route does
     not decode that back — the page 404s or shows an empty diff. Encoding
     each segment and rejoining keeps `/` a separator while still escaping a
     `#`, a `?` or a space inside a segment.
     The other two forges take the branch as a *query parameter*, where
     `encodeURIComponent` is exactly right and `%2F` is what they expect. */
  const path = branch.split('/').map(encodeURIComponent).join('/')
  if (url.hostname === 'github.com') return `${base}/compare/${path}?expand=1`
  if (url.hostname === 'gitlab.com') return `${base}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${name}`
  if (url.hostname === 'bitbucket.org') return `${base}/pull-requests/new?source=${name}`
  return null
}
