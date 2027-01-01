import { execFile } from 'node:child_process'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

import type { WorktreeMergeBack, WorktreeMergeSeen, WorktreeMergeState } from '@harnessdesk/protocol'

import { commitCardWork, leftOutOfCommit, type CardCommit } from './card-commit.js'
import { concluding, concludingMessage } from './git.js'
import { conflictedFiles, diffRange, isAncestor, merge, mergeAbort, stoppedMerge } from './git-actions.js'
import { HARDENED_GIT_CONFIG, gitFiltersOff, gitMergeDriversOff } from './git-hardening.js'
import { MERGE_PREVIEW_FAILURE, previewUnread } from './git-ignored.js'
import { gitSaid } from './git-reason.js'
import { isSha } from './git-revision.js'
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
 *
 * **A press takes the work it was made for.** It names the branch and the
 * commit the card was read for, and the merge takes that commit, or the one
 * this very press made right on top of it. A worktree that was switched, or
 * has other commits by then, is left alone: nobody was shown those.
 *
 * **Nor does the merge run what this work wrote.** The person's hooks run at a
 * merge in the main checkout, as at any merge of theirs. Where the project
 * keeps them among its own files, work that changes them would run the changed
 * ones at once, unread: that is refused, and the person merges it by hand. A
 * merge into the worktree runs no hook at all.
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

/** The commit a branch is at, or null when there is no such branch. */
const tipOf = async (root: string, branch: string | null): Promise<string | null> =>
  branch ? (await git(root, ['rev-parse', '-q', '--verify', `refs/heads/${branch}^{commit}`]).catch(() => '')).trim() || null : null

/** `behind ahead` of `branch` against `base`, as `rev-list --left-right` counts them. */
const divergence = async (root: string, base: string, branch: string): Promise<{ ahead: number; behind: number }> => {
  const counted = (await git(root, ['rev-list', '--left-right', '--count', `refs/heads/${base}...refs/heads/${branch}`])).trim()
  const [behind, ahead] = counted.split(/\s+/).map(Number)
  return { ahead: Number.isFinite(ahead) ? ahead! : 0, behind: Number.isFinite(behind) ? behind! : 0 }
}

/** The first lines of the newest commits `tip` has and `base` does not, for the card that counts them. */
const newestSubjects = async (root: string, base: string, tip: string): Promise<readonly string[]> =>
  (await git(root, ['log', '-5', '-z', '--format=%s', `${base}..${tip}`, '--'])).split('\0').filter(Boolean)

/**
 * The branch the work merges into: the one the worktree was cut from, as its
 * draft said ("From main"), or, for a worktree with no recorded start, the
 * branch the main checkout is on. A draft read "From main" while the merge
 * offered the feature branch the project's checkout was on (UX round 12-15).
 */
const mergeTarget = async (main: string, branch: string | null): Promise<string | null> =>
  (branch ? await startBranchOf(main, branch) : null) ?? await branchOf(main)

/**
 * Where the worktree's branch and the one it merges into last met, with that
 * one's name. From there to its HEAD is what a merge would bring: what came in
 * from the other branch lies before it, and so does what is merged already.
 * Null in a folder that is no worktree of the desk's, or with nowhere to merge.
 */
export const mergeBase = async (cwd: string, options: { readonly stateDir: string }): Promise<{ readonly sha: string; readonly into: string } | null> => {
  const top = (await git(cwd, ['rev-parse', '--show-toplevel']).catch(() => '')).replace(/\r?\n$/, '')
  const at = top ? await locate(top, options.stateDir).catch(() => null) : null
  if (!at?.branch) return null
  const into = await mergeTarget(at.main, at.branch)
  if (!into || into === at.branch) return null
  const sha = (await git(at.main, ['--no-replace-objects', 'merge-base', `refs/heads/${into}`, `refs/heads/${at.branch}`]).catch(() => '')).trim()
  return sha ? { sha, into } : null
}

/**
 * What came between `from` and `to` and not from the branch that is at
 * `without`: of a worktree two conversations work in, what the later one did,
 * also after the branch both merge into was brought in. Measured from what
 * `from` is with that branch merged into it. Where that is itself a conflict,
 * how it was settled cannot be told from new work, and it says so.
 */
export const diffWithout = async (root: string, from: string, to: string, without: string): Promise<string> => {
  for (const id of [from, to, without]) if (!isSha(id)) throw new Error(`"${id}" is not a commit id.`)
  if (await isAncestor(root, without, from)) return diffRange(root, from, to)
  if (await isAncestor(root, from, without)) return diffRange(root, without, to)
  let tree: string
  try {
    const config = [...HARDENED_GIT_CONFIG, '-c', 'merge.renormalize=false', ...(await gitFiltersOff(root)), ...(await gitMergeDriversOff(root))]
    tree = (await run('git', ['-C', root, ...config, '--no-replace-objects', 'merge-tree', '--write-tree', '--no-messages', from, without], { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 })).stdout.trim()
  } catch (error) {
    throw new Error('What came in from the other branch could not be told apart from what was done here.', { cause: error })
  }
  return (await readGit(root, ['--no-replace-objects', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', tree, to], { timeout: 20_000, maxBuffer: 32 * 1024 * 1024 })).stdout
}

/** Whether a person can open everything that a merge of the worktree at `path`, at `tip`, would bring: read as Changes reads it. */
export const mergeOpens = async (path: string, tip: string, options: { readonly stateDir: string }): Promise<boolean> => {
  const met = await mergeBase(path, options)
  return met !== null && diffRange(path, met.sha, tip).then(() => true, () => false)
}

/** Every changed or new file, by name: a renamed one under both, since a commit takes the old one away. */
const uncommittedIn = async (target: string): Promise<string[]> =>
  parsePorcelain(await git(target, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'])).map((entry) => entry.path)

const sameSpelling = (name: string): string => name.normalize('NFC').toLowerCase()

/**
 * Whether a file of the project is one of its Git hooks: its hooks folder is among its files (`core.hooksPath`), or
 * Git's own folder has a link to one. Null, as in most projects, when no file of it is. Two spellings a disk may take
 * for one are one here.
 */
const hooksAmongFiles = async (main: string): Promise<((name: string) => boolean) | null> => {
  // Asked without the desk's own settings: they name another folder. Reading it runs nothing.
  const folder = (await run('git', ['-C', main, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks'], { timeout: 10_000 })).stdout.replace(/\r?\n$/, '')
  const inside = await readdir(folder).catch(() => [])
  // A folder `_` is one a tool writes, whose scripts call those of the same name beside it.
  const at = [folder, ...(basename(folder) === '_' ? [dirname(folder)] : []), ...inside.map((name) => join(folder, name))]
  const real = await Promise.all(at.map((path) => canonical(path))), top = await canonical(main)
  const kept = new Set([...at.map((path) => relative(main, path)), ...real.map((path) => relative(top, path))]
    .filter((path) => path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path) && path.split(sep)[0] !== '.git')
    .map((path) => sameSpelling(path.split(sep).join('/'))))
  if (kept.size === 0) return null
  return (name) => {
    const file = sameSpelling(name)
    return [...kept].some((hook) => hook === '' || file === hook || file.startsWith(`${hook}/`) || hook.startsWith(`${file}/`))
  }
}

/** The project's Git hooks that this work changes: `pending` are the files not committed yet, and the rest is on its branch. */
const hooksChanged = async (main: string, target: string, base: string, branch: string, pending: readonly string[]): Promise<readonly string[]> => {
  const isHook = await hooksAmongFiles(main)
  if (!isHook) return []
  const committed = (await git(main, ['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', `refs/heads/${base}...refs/heads/${branch}`])).split('\0').filter(Boolean)
  // One that is as `base` has it came with `base`, merged in here, and the merge back changes nothing in it.
  const asOnBase = async (name: string): Promise<boolean> => {
    const file = `:(top,literal)${name}`
    const known = await git(target, ['ls-files', '--error-unmatch', '--', file]).then(() => true, () => false)
    // A file Git does not know yet is in no comparison.
    if (!known && await lstat(join(target, name)).then(() => true, (error: NodeJS.ErrnoException) => error.code !== 'ENOENT')) return false
    return git(target, ['diff', '--quiet', '--no-ext-diff', '--no-textconv', `refs/heads/${base}`, '--', file]).then(() => true, () => false)
  }
  const own = await Promise.all(pending.filter(isHook).map(async (name) => await asOnBase(name) ? [] : [name]))
  return [...new Set([...committed.filter(isHook), ...own.flat()])].sort()
}

export const mergeState = async (path: string, options: { readonly stateDir: string }): Promise<WorktreeMergeState> => {
  const { main, target, branch } = await locate(path, options.stateDir)
  const base = await mergeTarget(main, branch)
  // Read before what is counted and listed: work that comes in between is in the answer, and a press for it is refused.
  const tip = await tipOf(main, branch), baseTip = await tipOf(main, base)
  const underway = await stoppedMerge(target)
  const uncommitted = await uncommittedIn(target)
  const merging = (await concluding(target)) === 'merge'
  const conflicts = merging ? await conflictedFiles(target) : []
  const counts = base && branch && base !== branch ? await divergence(main, base, branch) : { ahead: 0, behind: 0 }
  const commits = counts.ahead > 0 && tip && baseTip ? await newestSubjects(main, baseTip, tip) : []
  const leavesOut = uncommitted.length > 0 || merging ? await leftOutOfCommit(target) : []
  const hooks = base && branch && base !== branch && (counts.ahead > 0 || uncommitted.length > 0) ? await hooksChanged(main, target, base, branch, uncommitted) : []
  const message = merging ? await concludingMessage(target) : null
  return {
    base, branch, tip, baseTip, ...counts, ...(commits.length > 0 ? { commits } : {}), uncommitted, merging, mergeHead: underway?.mergeHead ?? null, mergeAttempt: underway?.attempt ?? null, conflicts,
    ...(message ? { mergeMessage: message } : {}), ...(leavesOut.length > 0 ? { leavesOut } : {}), ...(hooks.length > 0 ? { changesHooks: hooks } : {}),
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

/** The parents of a commit, in order. */
const parentsOf = async (root: string, commit: string): Promise<readonly string[]> =>
  (await git(root, ['rev-list', '--parents', '-n', '1', commit])).trim().split(' ').slice(1)

/** Commits what the person was shown, on the worktree's own branch and nowhere else, or throws why not in their words. */
const commitShown = async (main: string, target: string, branch: string, { files, message }: ShownCommit, stillShown: () => Promise<void>): Promise<string> => withGitMutation(target, async () => {
  await stillShown()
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
    if (failed.code === 1 && typeof failed.stdout === 'string' && !previewUnread(failed.stderr)) {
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
 *
 * `options.seen` is what the press was made for, and each step of it leaves the
 * next one the commit to find. A press that names nothing is refused as well.
 */
export const mergeBack = async (path: string, options: { readonly stateDir: string; readonly base?: string; readonly commit?: ShownCommit; readonly seen?: WorktreeMergeSeen; readonly retried?: boolean }): Promise<WorktreeMergeBack> => {
  const { main, target, branch } = await locate(path, options.stateDir)
  if (!branch) throw new Error(`${path} is not on a branch, so there is nothing to merge back. Make a branch there first.`)
  const { commit: shown, seen, ...after } = options
  const nothing = shown ? 'Nothing was committed or merged' : 'Nothing was merged'
  if (!seen) throw new Error(`${nothing}: this window did not say which work it showed. Reload it, then look again.`)
  if (branch !== seen.branch) throw new Error(`${nothing}: this worktree is on ${branch} now, not ${seen.branch}.`)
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
  const { tip } = seen
  const stillShown = async (): Promise<void> => {
    if (await tipOf(main, branch) !== tip) throw new Error(`${nothing}: ${branch} has changed since this was shown.`)
    if (((await stoppedMerge(target))?.mergeHead ?? null) !== seen.mergeHead) throw new Error(`${nothing}: a merge began or ended in this worktree since this was shown.`)
    if (seen.baseTip !== undefined && await tipOf(main, base) !== seen.baseTip) throw new Error(`${nothing}: ${base} has changed since this was shown.`)
  }
  await stillShown()
  const underway = await concluding(target)
  if (underway !== null && !(shown && underway === 'merge')) {
    throw new Error(`A ${underway} is underway in this worktree. Conclude it, or abort it, before merging back.`)
  }
  const hooks = await hooksChanged(main, target, base, branch, shown?.files ?? [])
  if (hooks.length > 0) {
    throw new Error(`This work changes the project’s Git hooks (${hooks.slice(0, 5).join(', ')}${hooks.length > 5 ? ` and ${hooks.length - 5} more` : ''}), which run at the merge. Review it first, then merge ${branch} into ${base} yourself.`)
  }
  if (shown) {
    await assertTakesMerge({ main, base, folder, checkedOut }, options.stateDir)
    const commit = await commitShown(main, target, branch, shown, stillShown)
    try {
      // On top of anything else, it carries commits that nobody was shown.
      if ((await parentsOf(main, commit)).join() !== [tip, ...(seen.mergeHead ? [seen.mergeHead] : [])].join()) throw new Error(`${branch} has changed since this was shown.`)
      return await mergeBack(path, { ...after, base, seen: { ...seen, tip: commit, mergeHead: null } })
    } catch (error) {
      throw new Error(`Committed as ${commit.slice(0, 7)}, not merged into ${base}. ${error instanceof Error ? error.message : String(error)}`, { cause: error })
    }
  }
  const pending = await changes(target)
  if (pending.modified > 0 || pending.untracked > 0) throw new WorktreeDirtyError(target, pending)
  await assertTakesMerge({ main, base, folder, checkedOut }, options.stateDir)
  if (base !== checkedOut) return mergeIntoBranchElsewhere(path, { main, target, branch, base, folder, checkedOut, seen }, options)

  const { ahead } = await divergence(main, base, branch)
  if (ahead === 0) {
    const commit = (await git(main, ['rev-parse', `refs/heads/${base}`])).trim()
    return { kind: 'merged', base, commit, root: main, upToDate: true, summary: `${base} already has everything on ${branch}.` }
  }

  if ((await trialMerge(main, base, branch)).length === 0) {
    // `merge` holds the main checkout's lock, pins the branch it resolved,
    // and refuses if the main checkout switched branch since it was read.
    const outcome = await merge(main, branch, base, { at: tip }).catch((error: unknown) => refusedAtCheck(main, folder, tip, error))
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

  const brought = await merge(target, base, branch, { hooks: false })
  if (brought.conflicts.length === 0) {
    // The worktree took the base cleanly after all — the trial and the merge
    // disagree only when something moved — so the merge back is clean now.
    // Once only: a second disagreement means the branches keep moving.
    if (options.retried) throw new Error(`${base} kept moving while merging back, so it stopped. Try again once it settles.`)
    return mergeBack(path, { ...options, retried: true, seen: await broughtOnto(target, branch, seen, brought) })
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
 * A hook that refuses the merge (`pre-merge-commit`, `commit-msg`) leaves it staged and underway in the main checkout.
 * This call started it, so it takes it back out, and says what the hook said. Any other refusal changed nothing there.
 */
const refusedAtCheck = async (main: string, folder: string, tip: string, error: unknown): Promise<never> => {
  const left = await stoppedMerge(main).catch(() => null)
  if (left?.mergeHead !== tip) throw error
  // Git's advice to commit the merge by hand is about a merge that is taken back out here.
  const said = gitSaid(error instanceof Error && error.cause !== undefined ? error.cause : error).replace(/\s*Not committing merge; use 'git commit' to complete the merge\./, '')
  await mergeAbort(main, left)
  throw new Error(`A Git hook in ${folder} refused the merge, so ${folder} is as it was. It said: ${said}`, { cause: error })
}

/** What the press is for once `base` was merged into the worktree: that merge, when it is right on top of what was shown. */
const broughtOnto = async (target: string, branch: string, seen: WorktreeMergeSeen, { merged }: Pick<Awaited<ReturnType<typeof merge>>, 'merged'>): Promise<WorktreeMergeSeen> => {
  const tip = merged?.commit ?? seen.tip
  if (tip !== seen.tip && (await parentsOf(target, tip))[0] !== seen.tip) throw new Error(`Nothing was merged: ${branch} has changed since this was shown.`)
  return { ...seen, tip }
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
  at: { readonly main: string; readonly target: string; readonly branch: string; readonly base: string; readonly folder: string; readonly checkedOut: string | null; readonly seen: WorktreeMergeSeen },
  options: { readonly stateDir: string; readonly base?: string; readonly retried?: boolean },
): Promise<WorktreeMergeBack> => {
  const { main, target, branch, base, folder, checkedOut, seen } = at
  // Read before the count: `base` is only moved on from the commit that was counted.
  const baseTip = (await git(main, ['rev-parse', '--verify', `refs/heads/${base}`])).trim()
  const { ahead, behind } = await divergence(main, base, branch)
  if (ahead === 0) {
    return { kind: 'merged', base, commit: baseTip, root: main, upToDate: true, pushable: false, summary: `${base} already has everything on ${branch}.` }
  }
  if (behind === 0) {
    // What was counted above is this commit, so `base` only moves forward.
    const { tip } = seen
    if (await tipOf(main, branch) !== tip) throw new Error(`Nothing was merged: ${branch} has changed since this was shown.`)
    await git(main, ['update-ref', '-m', `merge ${branch}: Fast-forward`, `refs/heads/${base}`, tip, baseTip]).catch(() => {
      throw new Error(`${base} moved while merging back, so nothing was merged. Try again once it settles.`)
    })
    return {
      kind: 'merged', base, commit: tip, root: main, upToDate: false, pushable: false,
      summary: `Merged ${branch} into ${base}${checkedOut ? `; ${folder} stays on ${checkedOut}` : ''}.`,
    }
  }
  const brought = await merge(target, base, branch, { hooks: false })
  if (brought.conflicts.length === 0) {
    if (options.retried) throw new Error(`${base} kept moving while merging back, so it stopped. Try again once it settles.`)
    return mergeBack(path, { ...options, retried: true, seen: await broughtOnto(target, branch, seen, brought) })
  }
  const files = brought.conflicts
  return {
    kind: 'conflicts',
    base,
    conflicts: files,
    summary: `${base} has moved on and would not merge cleanly, so it is unchanged. ${base} is merged into this worktree instead, with ${files.length} file${files.length === 1 ? '' : 's'} to resolve.`,
  }
}
