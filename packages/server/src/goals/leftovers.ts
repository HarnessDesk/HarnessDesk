import { dirname } from 'node:path'

import type { FlowExecution, GoalKept, Intent, Lane, Worktree } from '@harnessdesk/protocol'
import { comparisonMergeOf } from '@harnessdesk/client/views'

import { readCheckout, readGit } from '../git-read.js'
import { samePath } from '../path-identity.js'
import { access, rmdir } from '../plain-fs.js'
import { worktreeContents } from '../worktree-contents.js'
import { removalsSettled } from '../worktree-removal.js'
import { unnamedOnBranch } from '../worktree-written.js'
import { list, repositoryRoot, SESSION_BRANCH_PREFIX, worktreeHomePath } from '../worktree.js'

/*
 * What a wrapped Team's lanes leave in the project.
 *
 * Wrapping archives the members, and that takes their clean worktrees away.
 * The branch the desk cut for each stayed, merged or not, and nobody was told.
 * A lane's branch now goes with its worktree when nothing is lost by it, and
 * what stays is on the receipt.
 *
 * Nothing here deletes a branch: it says which may go, and the one deletion
 * there is (`deleteSessionBranch`) looks again and holds it to that commit.
 */

/** A branch that may go: at `tip`, every commit of which `into` has. */
export interface LaneBranch { readonly name: string; readonly tip: string; readonly into: string }

/** What a staged wrap goes by, so that one cut off goes on with the commits it had looked at. */
export interface LaneClearing {
  /** The branches the Team's change was merged into. */
  readonly into: readonly string[]
  readonly branches: readonly LaneBranch[]
}

export interface LanesLook { readonly kept: readonly GoalKept[]; readonly branches: readonly LaneBranch[] }

export interface LeftoversPort {
  readonly stateDir: string
  /** Archive is set to leave worktrees where they are. */
  keepsWorktrees(): boolean
  /** The desk's one deletion of a branch. Throws where the branch stays. */
  dropBranch(root: string, branch: { readonly name: string; readonly tip: string }, into: string): Promise<void>
}

/** Every reason something stays, in words that fit one and many. */
const WHY = {
  unmerged: 'commits that were not merged',
  noMerge: 'no merge of this Team’s change is on record',
  checkedOut: 'still checked out',
  renamed: 'renamed, or made by somebody else',
  history: 'earlier versions of commits are nowhere else',
  unread: 'Git could not be read',
  refused: 'it could not be deleted safely',
  files: 'files that are nowhere else',
  setting: 'Archive is set to keep worktrees',
  noBranch: 'on no branch',
  inUse: 'still in use',
  unknown: 'what is in it could not be checked',
  notEmpty: 'something was put there after its worktree went',
} as const

/** How long the look into one worktree may hold up a receipt. */
const CONTENTS_MS = 5_000

const laneBranch = (lane: Lane): string => `${SESSION_BRANCH_PREFIX}lane-${lane.id}`

const there = (path: string): Promise<boolean> => access(path).then(() => true, () => false)

/** Whether `of`, a commit or a full ref, has `commit`. */
const has = (root: string, of: string, commit: string): Promise<boolean> =>
  readGit(root, ['merge-base', '--is-ancestor', commit, of]).then(() => true, (error: unknown) => {
    if ((error as { code?: unknown }).code === 1) return false
    throw error
  })

const branchTips = async (root: string): Promise<Map<string, string>> => {
  const { stdout } = await readGit(root, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads/'])
  return new Map(stdout.split(/\r?\n/).filter(Boolean).map(line => {
    const at = line.indexOf(' ')
    return [line.slice(at + 1 + 'refs/heads/'.length), line.slice(0, at)] as const
  }))
}

/** One line for each kind of thing and reason, however many lanes it is true of. */
class Kept {
  readonly #lines = new Map<string, { what: GoalKept['what']; why: string; names: Set<string> }>()
  add(what: GoalKept['what'], name: string, why: string): void {
    const key = `${what} ${why}`
    const line = this.#lines.get(key) ?? { what, why, names: new Set<string>() }
    line.names.add(name)
    this.#lines.set(key, line)
  }
  lines(): GoalKept[] {
    return [...this.#lines.values()].map(({ what, why, names }) => ({ what, names: [...names].sort(), why }))
      .sort((a, b) => a.what === b.what ? (a.why < b.why ? -1 : 1) : a.what === 'worktree' ? -1 : 1)
  }
}

/** Nothing could be read, so nothing goes, and every branch the desk made for the Team is named. */
const unread = (lanes: readonly Lane[]): LanesLook => {
  const kept = new Kept()
  for (const lane of lanes) kept.add('branch', laneBranch(lane), WHY.unread)
  return { kept: kept.lines(), branches: [] }
}

/** Why a lane's worktree stays, as far as the folder itself can tell; null when nothing in it speaks against its going. */
const whyWorktreeStays = async (tree: Worktree, port: LeftoversPort): Promise<string | null> => {
  if (port.keepsWorktrees()) return WHY.setting
  if (!tree.branch) return WHY.noBranch
  const contents = await worktreeContents(tree.path, { toShow: true, glance: true, deadlineMs: CONTENTS_MS }).catch(() => null)
  return !contents || contents.holds === 'unknown' ? WHY.unknown : contents.holds === 'own' ? WHY.files : null
}

/**
 * The branches a Team's change is on: those a person's answer merged it into,
 * and the one its Run began on, once work a lane did since is found there. A
 * merge made by hand, or after the Run was over, is only to be seen that way.
 */
export const mergedInto = async (cwd: string, lanes: readonly Lane[], runs: readonly FlowExecution[], cards: readonly Intent[]): Promise<readonly string[]> => {
  const own = new Set(lanes.map(laneBranch))
  const into = new Set(runs.flatMap(run => {
    const merge = comparisonMergeOf(run.id, cards)
    return merge ? [merge.branch] : []
  }))
  try {
    const root = await repositoryRoot(cwd), tips = root ? await branchTips(root) : new Map<string, string>()
    for (const { startedOn } of runs) {
      if (!root || !startedOn || into.has(startedOn.branch) || !tips.has(startedOn.branch)) continue
      for (const name of own) {
        const tip = tips.get(name)
        if (!tip || await has(root, startedOn.at, tip) || !await has(root, `refs/heads/${startedOn.branch}`, tip)) continue
        into.add(startedOn.branch)
        break
      }
    }
  } catch { /* What was recorded is still so. */ }
  return [...into].filter(branch => !own.has(branch)).sort()
}

/**
 * What goes and what stays. Before the wrap (`cleared` absent) the worktrees
 * still stand, and it says what will come of them; after it, whatever still
 * stands stays. It never throws: what cannot be read stays.
 */
export const lookAtLanes = async (
  cwd: string, lanes: readonly Lane[], into: readonly string[], port: LeftoversPort, cleared = false,
): Promise<LanesLook> => {
  if (!lanes.length) return { kept: [], branches: [] }
  try {
    const root = await repositoryRoot(cwd)
    if (!root) return unread(lanes)
    const [trees, tips] = await Promise.all([list(root, port.stateDir), branchTips(root)])
    const kept = new Kept(), branches: LaneBranch[] = []
    await Promise.all(lanes.map(async lane => {
      const name = laneBranch(lane), tip = tips.get(name)
      const tree = lane.cwd ? trees.find(one => !one.isMain && samePath(one.path, lane.cwd)) : undefined
      const stays = tree ? await whyWorktreeStays(tree, port) ?? (cleared ? WHY.inUse : null) : null
      if (tree && stays) kept.add('worktree', tree.path, stays)
      else if (cleared && !tree && lane.cwd && await there(lane.cwd)) kept.add('worktree', lane.cwd, WHY.notEmpty)
      // Somebody named it, or put the lane on a branch of their own: theirs, and it stays.
      const other = tree?.branch && tree.branch !== name ? tree.branch : lane.branch && lane.branch !== name ? lane.branch : null
      if (other && tips.has(other)) kept.add('branch', other, WHY.renamed)
      if (!tip) return
      const holder = trees.find(one => one.branch === name)
      const why = holder && (holder !== tree || stays) ? WHY.checkedOut : await whyBranchStays(root, name, tip, into, branches)
      if (why) kept.add('branch', name, why)
    }))
    if (cleared) for (const { name } of branches) kept.add('branch', name, WHY.refused)
    return { kept: kept.lines(), branches: branches.sort((a, b) => a.name < b.name ? -1 : 1) }
  } catch { return unread(lanes) }
}

/** Why a branch no worktree will have stays, or null with the branch added to those that may go. */
const whyBranchStays = async (root: string, name: string, tip: string, into: readonly string[], go: LaneBranch[]): Promise<string | null> => {
  if (!into.length) return WHY.noMerge
  try {
    for (const branch of into) {
      if (!await has(root, `refs/heads/${branch}`, tip)) continue
      const common = (await readGit(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).stdout.replace(/\r?\n$/, '')
      const alone = await readCheckout({ folder: root, entry: common }, { timeout: 30_000 }, view => unnamedOnBranch(view, common, name))
      if (alone.length) return WHY.history
      go.push({ name, tip, into: branch })
      return null
    }
    return WHY.unmerged
  } catch { return WHY.unread }
}

/**
 * After the members are archived: deletes the branches that may go, and says
 * what is left. Asked again after a stop it does the rest. It never throws.
 */
export const clearLanes = async (cwd: string, lanes: readonly Lane[], clearing: LaneClearing, port: LeftoversPort): Promise<readonly GoalKept[]> => {
  if (!lanes.length) return []
  try {
    const root = await repositoryRoot(cwd)
    if (root) {
      // One that stays is found by the look below, with its reason.
      for (const branch of clearing.branches) await port.dropBranch(root, branch, branch.into).catch(() => {})
      await dropEmptyFolders(root, lanes, port.stateDir)
    }
  } catch { /* The look says what stays. */ }
  return (await lookAtLanes(cwd, lanes, clearing.into, port, true)).kept
}

/**
 * The folder a program made again where a lane's worktree was, and the
 * project's own folder for worktrees once the last is gone. `rmdir` takes only
 * an empty one. The files of a worktree are deleted after it went, which can
 * take minutes, so the project's folder is not waited for.
 */
const dropEmptyFolders = async (root: string, lanes: readonly Lane[], stateDir: string): Promise<void> => {
  const home = await worktreeHomePath(root, stateDir), trees = await list(root, stateDir)
  const gone = lanes.filter(lane => lane.cwd && samePath(dirname(lane.cwd), home) && !trees.some(tree => samePath(tree.path, lane.cwd)))
  for (const lane of gone) await rmdir(lane.cwd).catch(() => {})
  if (gone.length) void removalsSettled().then(() => rmdir(home)).catch(() => {})
}
