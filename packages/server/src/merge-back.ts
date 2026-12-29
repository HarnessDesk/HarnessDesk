import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { promisify } from 'node:util'

import type { WorktreeMergeBack, WorktreeMergeState } from '@harnessdesk/protocol'

import { commitCardWork, leftOutOfCommit, type CardCommit } from './card-commit.js'
import { concluding, concludingMessage } from './git.js'
import { conflictedFiles, merge, mergeAbort, stoppedMerge } from './git-actions.js'
import { HARDENED_GIT_CONFIG, gitFiltersOff, gitMergeDriversOff } from './git-hardening.js'
import { MERGE_PREVIEW_FAILURE } from './git-ignored.js'
import { withGitMutation } from './git-mutation.js'
import { readGit } from './git-read.js'
import { parsePorcelain } from './porcelain.js'
import { changes, list, repositoryRoot, samePath, shellCheckoutIdentity, startBranchOf, WorktreeDirtyError } from './worktree.js'

/**
 * Getting a worktree's work back into the branch the main checkout is on, in
 * one step the conversation that made the work can offer when its turn ends.
 *
 * **Conflicts are resolved in the worktree, never in the main checkout.** The
 * merge is tried first without touching either checkout (`git merge-tree`).
 * A clean one is made where it lands, in the main checkout. One that would
 * conflict leaves the main checkout exactly as it was and merges the main
 * checkout's branch into the worktree instead: the worktree is where the
 * conversation's agent runs and may write, so the person can hand it the
 * conflict, and a `git merge --abort` there undoes it without risking the
 * edits the person may have open in the main checkout. Once that merge is
 * concluded the work merges back cleanly.
 *
 * Merging is a verb the person asked for, so git runs with their own
 * configuration and hooks (`git-actions.ts` `merge`); the reads around it run
 * hardened, as every host read does.
 *
 * **Work not committed yet is committed by the desk, not by the agent.** An
 * agent held to its folder may not write where a worktree keeps its Git data,
 * and that is not widened (docs/decisions.md). So the press itself commits,
 * as a Team's work is committed (`card-commit.ts`): exactly the files the card
 * named, with the message on it, and with nothing run that the agent could
 * have written — no hook, no filter.
 */

const run = promisify(execFile)

const git = async (cwd: string, args: readonly string[]): Promise<string> =>
  (await readGit(cwd, args, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 })).stdout

const canonical = async (path: string): Promise<string> => realpath(path).catch(() => resolve(path))

const branchOf = async (root: string): Promise<string | null> => {
  const name = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim()
  return name === 'HEAD' || name === '' ? null : name
}

/** The managed worktree at `path`, and the main checkout of its repository. */
const locate = async (path: string, stateDir: string): Promise<{ main: string; target: string; branch: string | null }> => {
  const main = await repositoryRoot(path)
  if (!main) throw new Error(`${path} is not a git worktree.`)
  const target = await canonical(path)
  const listed = await list(main, stateDir)
  const entry = listed.find((candidate) => samePath(candidate.path, target))
  if (!entry) throw new Error(`${path} is not a worktree of ${main}.`)
  if (entry.isMain) throw new Error(`${path} is the main checkout; there is nothing to merge back from it.`)
  if (!entry.managed) throw new Error(`${path} was not created by HarnessDesk; merge its branch with git yourself.`)
  const home = listed.find((candidate) => candidate.isMain)?.path ?? main
  return { main: home, target, branch: entry.branch }
}

/** `behind ahead` of `branch` against `base`, as `rev-list --left-right` counts them. */
const divergence = async (root: string, base: string, branch: string): Promise<{ ahead: number; behind: number }> => {
  const counted = (await git(root, ['rev-list', '--left-right', '--count', `refs/heads/${base}...refs/heads/${branch}`])).trim()
  const [behind, ahead] = counted.split(/\s+/).map(Number)
  return { ahead: Number.isFinite(ahead) ? ahead! : 0, behind: Number.isFinite(behind) ? behind! : 0 }
}

/**
 * The branch the work merges into: the one the worktree was cut from, as its
 * draft said ("From main"), or, for a worktree with no recorded start, the
 * branch the main checkout is on. A draft read "From main" while the merge
 * offered the feature branch the project's checkout was on (UX round 12-15).
 */
const mergeTarget = async (main: string, branch: string | null): Promise<string | null> =>
  (branch ? await startBranchOf(main, branch) : null) ?? await branchOf(main)

/** Every changed or new file, by name: a renamed one under both, since a commit takes the old one away. */
const uncommittedIn = async (target: string): Promise<string[]> =>
  parsePorcelain(await git(target, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'])).map((entry) => entry.path)

export const mergeState = async (path: string, options: { readonly stateDir: string }): Promise<WorktreeMergeState> => {
  const { main, target, branch } = await locate(path, options.stateDir)
  const base = await mergeTarget(main, branch)
  const uncommitted = await uncommittedIn(target)
  const underway = await stoppedMerge(target)
  const merging = (await concluding(target)) === 'merge'
  const conflicts = merging ? await conflictedFiles(target) : []
  const counts = base && branch && base !== branch ? await divergence(main, base, branch) : { ahead: 0, behind: 0 }
  const leavesOut = uncommitted.length > 0 || merging ? await leftOutOfCommit(target) : []
  const message = merging ? await concludingMessage(target) : null
  return {
    base, branch, ...counts, uncommitted, merging, mergeHead: underway?.mergeHead ?? null, mergeAttempt: underway?.attempt ?? null, conflicts,
    ...(message ? { mergeMessage: message } : {}), ...(leavesOut.length > 0 ? { leavesOut } : {}),
  }
}

/** What the person is told when the work could not be committed: why, that nothing was, and what helps. */
const notCommitted = (said: Extract<CardCommit, { refused: string }>): string => {
  const about = said.why?.about ?? [], names = about.slice(0, 5).join(', ') + (about.length > 5 ? ` and ${about.length - 5} more` : ''), one = about.length === 1
  if (said.strayed) return 'Nothing was committed: this folder is no longer the worktree this chat was given.'
  switch (said.why?.because) {
    case 'moved': return 'Nothing was committed: the files changed since they were listed here. Look at the list again.'
    case 'conflicts': return `Nothing was committed: ${names} still ${one ? 'has' : 'have'} conflicts.`
    case 'filtered': return 'Nothing was committed: some of these files need a Git filter, such as LFS, which HarnessDesk does not run here. Commit them in Changes.'
    case 'author': return 'Nothing was committed: Git has no name and email for you here. Set user.name and user.email in Git, then try again.'
    case 'git-version': return 'Nothing was committed: this needs Git 2.32 or newer.'
    case 'repositories': return `Nothing was committed: ${names} ${one ? 'is a Git repository of its own' : 'are Git repositories of their own'}. Commit ${one ? 'it' : 'them'} first, in a terminal.`
    case 'unread': return `Nothing was committed: the files could not be read${names ? ` (${names})` : ''}. Try again.`
    case 'git': return `Nothing was committed. Git said: ${names}`
    default: return 'Nothing was committed: there is nothing here to commit.'
  }
}

/** The files a person was shown, and the message beside them. */
export interface ShownCommit { readonly files: readonly string[]; readonly message: string }

/** Commits what the person was shown, on the worktree's own branch and nowhere else, or throws why not in their words. */
const commitShown = async (main: string, target: string, branch: string, { files, message }: ShownCommit): Promise<string> => withGitMutation(target, async () => {
  // A bare main repository has no checkout of its own to compare with, and the worktree then speaks for it.
  const project = await shellCheckoutIdentity(main) ? main : target
  const made = await commitCardWork(target, [], message, null, null, { project, lane: true, branches: [branch] }, files)
  if ('refused' in made) throw new Error(notCommitted(made))
  return made.commit
})

/** What would refuse the merge whatever is committed first, so it is asked before anything is. */
const assertTakesMerge = async ({ main, base, folder, checkedOut }: { readonly main: string; readonly base: string; readonly folder: string; readonly checkedOut: string | null }, stateDir: string): Promise<void> => {
  if (base === checkedOut) {
    if ((await concluding(main)) !== null) throw new Error(`${folder} is in the middle of a merge of its own. Conclude or abort it there first.`)
    return
  }
  const holder = (await list(main, stateDir)).find((entry) => entry.branch === base)
  if (holder) throw new Error(`${base} is checked out in ${basename(holder.path)}, so nothing was merged here. Merge into it there.`)
}

/**
 * Whether `branch` merges into `base` without a conflict, and if not, which
 * files would conflict — read without touching a checkout. `merge-tree
 * --write-tree` exits 1 for a conflict and prints the conflicted paths after
 * the tree it wrote; anything else is git refusing the question, which on a
 * git older than 2.38 is the option itself.
 */
export const trialMerge = async (main: string, base: string, branch: string): Promise<readonly string[]> => {
  try {
    // No program the repository names runs here: not a filter (renormalizing
    // would start one), not a merge driver. The person has not seen this
    // merge yet, and an agent in a worktree can write the shared config.
    const config = [...HARDENED_GIT_CONFIG, '-c', 'merge.renormalize=false', ...(await gitFiltersOff(main)), ...(await gitMergeDriversOff(main))]
    await run('git', ['-C', main, ...config, 'merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', `refs/heads/${base}`, `refs/heads/${branch}`], {
      timeout: 60_000,
      maxBuffer: 8 * 1024 * 1024,
    })
    return []
  } catch (error) {
    const failed = error as { code?: number | string; stdout?: string; stderr?: string }
    // `-z`: the tree, then each conflicted path, NUL-terminated and unquoted.
    if (failed.code === 1 && typeof failed.stdout === 'string') {
      const [, ...files] = failed.stdout.split('\0')
      const named = [...new Set(files.filter((path) => path.length > 0))]
      if (named.length > 0) return named
    }
    const said = (failed.stderr ?? '').trim()
    if (failed.code === 129 || /unknown option|usage: git merge-tree/.test(said)) {
      throw new Error('Git could not try the merge before making it, so nothing changed. Merging back needs git 2.38 or newer.')
    }
    throw new Error(MERGE_PREVIEW_FAILURE)
  }
}

/**
 * `options.base` is the branch the person was offered to merge into. A main
 * checkout that has switched since — even during the agent's turn that
 * committed the work — is refused, never merged into instead.
 *
 * `options.commit` is work the person was shown and pressed to commit first.
 * Whatever would refuse the merge anyway is asked before it, and a merge that
 * is refused after it says that the work is committed: it is safe on the
 * worktree's branch, and the next press merges it.
 */
export const mergeBack = async (path: string, options: { readonly stateDir: string; readonly base?: string; readonly commit?: ShownCommit; readonly retried?: boolean }): Promise<WorktreeMergeBack> => {
  const { main, target, branch } = await locate(path, options.stateDir)
  if (!branch) throw new Error(`${path} is not on a branch, so there is nothing to merge back. Make a branch there first.`)
  const checkedOut = await branchOf(main)
  const started = await startBranchOf(main, branch)
  const base = started ?? checkedOut
  const folder = basename(main)
  if (!base) throw new Error(`${folder} is not on a branch, so there is nowhere to merge into. Check out a branch there first.`)
  if (base === branch) throw new Error(`${folder} already has ${branch} checked out.`)
  if (options.base !== undefined && base !== options.base) {
    throw new Error(started
      ? `This worktree merges into ${base}, not ${options.base}, so nothing was merged. Look again before merging back.`
      : `${folder} is on ${base} now, not ${options.base}, so nothing was merged. Look again before merging back.`)
  }
  const { commit: shown, ...after } = options
  const underway = await concluding(target)
  if (underway !== null && !(shown && underway === 'merge')) {
    throw new Error(`A ${underway} is underway in this worktree. Conclude it, or abort it, before merging back.`)
  }
  if (shown) {
    await assertTakesMerge({ main, base, folder, checkedOut }, options.stateDir)
    const commit = await commitShown(main, target, branch, shown)
    return mergeBack(path, { ...after, base }).catch((error: unknown) => {
      throw new Error(`Committed as ${commit.slice(0, 7)}, not merged into ${base}. ${error instanceof Error ? error.message : String(error)}`, { cause: error })
    })
  }
  const pending = await changes(target)
  if (pending.modified > 0 || pending.untracked > 0) throw new WorktreeDirtyError(target, pending)
  await assertTakesMerge({ main, base, folder, checkedOut }, options.stateDir)
  if (base !== checkedOut) return mergeIntoBranchElsewhere(path, { main, target, branch, base, folder, checkedOut }, options)

  const { ahead } = await divergence(main, base, branch)
  if (ahead === 0) {
    const commit = (await git(main, ['rev-parse', `refs/heads/${base}`])).trim()
    return { kind: 'merged', base, commit, root: main, upToDate: true, summary: `${base} already has everything on ${branch}.` }
  }

  if ((await trialMerge(main, base, branch)).length === 0) {
    // `merge` holds the main checkout's lock, pins the branch it resolved,
    // and refuses if the main checkout switched branch since it was read.
    const outcome = await merge(main, branch, base)
    // It landed, whatever conflicts the main checkout's own edits met on coming back: a note beside the success.
    if (outcome.merged || outcome.conflicts.length === 0) {
      const commit = outcome.merged?.commit ?? (await git(main, ['rev-parse', `refs/heads/${base}`])).trim()
      return { kind: 'merged', base, commit, root: main, upToDate: false, summary: `Merged ${branch} into ${base} in ${folder}.`, ...(outcome.merged?.note ? { note: outcome.merged.note } : {}) }
    }
    // The trial said clean and the merge did not agree: something moved
    // between the two. This call started that merge, so it takes it back out
    // of the main checkout, and the conflict goes where every other one goes.
    // This call started that merge, so the abort names it, as any abort does.
    if (!outcome.stopped) throw new Error(`Merging back into ${base} stopped in ${folder} on a conflict. Conclude or abort it there.`)
    await mergeAbort(main, outcome.stopped)
  }

  const brought = await merge(target, base, branch)
  if (brought.conflicts.length === 0) {
    // The worktree took the base cleanly after all — the trial and the merge
    // disagree only when something moved — so the merge back is clean now.
    // Once only: a second disagreement means the branches keep moving.
    if (options.retried) throw new Error(`${base} kept moving while merging back, so it stopped. Try again once it settles.`)
    return mergeBack(path, { ...options, retried: true })
  }
  const files = brought.conflicts
  return {
    kind: 'conflicts',
    base,
    conflicts: files,
    summary: `${base} would not merge cleanly, so ${folder} is unchanged. ${base} is merged into this worktree instead, with ${files.length} file${files.length === 1 ? '' : 's'} to resolve.`,
  }
}

/**
 * Merging back into the branch the worktree started from while the main
 * checkout is on another one. No checkout is switched: the branch moves only
 * by a fast-forward, compared and set in one step (`update-ref <new> <old>`),
 * so a branch that moved meanwhile is refused rather than overwritten. A
 * branch that has moved on since the worktree started is merged into the
 * worktree first — the same place a conflict always goes — after which the
 * fast-forward holds. A branch another worktree has checked out is merged
 * there, never moved under it.
 */
const mergeIntoBranchElsewhere = async (
  path: string,
  at: { readonly main: string; readonly target: string; readonly branch: string; readonly base: string; readonly folder: string; readonly checkedOut: string | null },
  options: { readonly stateDir: string; readonly base?: string; readonly retried?: boolean },
): Promise<WorktreeMergeBack> => {
  const { main, target, branch, base, folder, checkedOut } = at
  const { ahead, behind } = await divergence(main, base, branch)
  const baseTip = (await git(main, ['rev-parse', '--verify', `refs/heads/${base}`])).trim()
  if (ahead === 0) {
    return { kind: 'merged', base, commit: baseTip, root: main, upToDate: true, pushable: false, summary: `${base} already has everything on ${branch}.` }
  }
  if (behind === 0) {
    const tip = (await git(main, ['rev-parse', '--verify', `refs/heads/${branch}`])).trim()
    await git(main, ['update-ref', '-m', `merge ${branch}: Fast-forward`, `refs/heads/${base}`, tip, baseTip]).catch(() => {
      throw new Error(`${base} moved while merging back, so nothing was merged. Try again once it settles.`)
    })
    return {
      kind: 'merged', base, commit: tip, root: main, upToDate: false, pushable: false,
      summary: `Merged ${branch} into ${base}${checkedOut ? `; ${folder} stays on ${checkedOut}` : ''}.`,
    }
  }
  const brought = await merge(target, base, branch)
  if (brought.conflicts.length === 0) {
    if (options.retried) throw new Error(`${base} kept moving while merging back, so it stopped. Try again once it settles.`)
    return mergeBack(path, { ...options, retried: true })
  }
  const files = brought.conflicts
  return {
    kind: 'conflicts',
    base,
    conflicts: files,
    summary: `${base} has moved on and would not merge cleanly, so it is unchanged. ${base} is merged into this worktree instead, with ${files.length} file${files.length === 1 ? '' : 's'} to resolve.`,
  }
}
