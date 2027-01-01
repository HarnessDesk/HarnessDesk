import { dirname } from 'node:path'

import type { FlowExecution, GoalKept, Intent, Lane, Worktree } from '@harnessdesk/protocol'
import { comparisonMergeOf } from '@harnessdesk/client/views'

import { branchHolds, type BranchGrounds, type BranchHold } from '../branch-removal.js'
import { commonDir } from '../git-ops.js'
import { readCheckout, readGit } from '../git-read.js'
import { samePath } from '../path-identity.js'
import { access, rmdir } from '../plain-fs.js'
import { worktreeContents } from '../worktree-contents.js'
import { removalsSettled } from '../worktree-removal.js'
import { branchHistories, type RefAt } from '../worktree-written.js'
import { list, SESSION_BRANCH_PREFIX, worktreeHomePath } from '../worktree.js'

/*
 * What a wrapped Team's lanes leave in the project.
 *
 * Wrapping archives the members, and that takes their clean worktrees away.
 * The branch the desk cut for each stayed, merged or not, and nobody was told.
 * A lane's branch now goes with its worktree when nothing is lost by it, and
 * what stays is on the receipt.
 *
 * All lanes are looked at together, so the look costs as many starts of Git
 * for forty as for four. Only a worktree's files are read one by one, and only
 * where a person waits for the answer. Nothing here deletes a branch: it says
 * which may go and on what grounds, and the port's deletion holds each to those.
 */

/** A branch that may go: every commit it has at `tip` is on a branch the change was merged into. */
export interface LaneBranch { readonly name: string; readonly tip: string }

/** A branch somebody named or made in a lane. It is theirs, and once the worktree is gone nothing else says it was the lane's. */
export interface LaneOther { readonly lane: string; readonly name: string }

/** What a staged wrap goes by, so that one cut off goes on with the commits it had looked at. */
export interface LaneClearing {
  /** The branches the Team's change was merged into. */
  readonly into: readonly string[]
  readonly branches: readonly LaneBranch[]
  /** Absent on a wrap staged before they were kept. */
  readonly others?: readonly LaneOther[]
}

export interface LanesLook extends Required<LaneClearing> { readonly kept: readonly GoalKept[]; /** The test reports that go to the Trash with their worktrees. */ readonly reports?: readonly string[] }

export interface LeftoversPort {
  readonly stateDir: string
  /** There is a Trash for the test reports in a lane's worktree. */
  readonly trash?: boolean
  /** Archive is set to leave worktrees where they are. */
  keepsWorktrees(): boolean
  /** What keeps the archive from this worktree besides the Team's own idle members. */
  inUse?(cwd: string, goal: string): Promise<'conversation' | 'running' | null>
  /** The branch this worktree was on when the archive took it, once it has. */
  branchLeft?(cwd: string): string | null
  /** The desk's one deletion of a branch, for each in turn. Answers those that went. Where the grounds of one no longer hold, `again` says which of those left may still go. */
  dropBranches(root: string, common: string, branches: readonly BranchGrounds[], again: (left: ReadonlySet<string>) => Promise<readonly BranchGrounds[]>): Promise<ReadonlySet<string>>
}

/** Why something stays, in words that fit one and many, and what a person can do about it where there is something. */
type Why = Pick<GoalKept, 'why' | 'todo'>
const PLACE = 'in History › Worktrees', MERGE = `Merge the work, or delete it ${PLACE}.`
const WHY = {
  unmerged: { why: 'commits that were not merged', todo: MERGE },
  noMerge: { why: 'no merge of this Team’s change is on record', todo: MERGE },
  intoGone: { why: 'the branch it was merged into is gone', todo: MERGE },
  history: { why: 'earlier versions of commits are nowhere else', todo: `Delete the branch ${PLACE} when you do not need them.` },
  noHistory: { why: 'Git kept no history of it', todo: `Delete the branch ${PLACE} when you do not need it.` },
  // Only ever said of one that has nothing of its own.
  moved: { why: 'it changed after the review', todo: `Delete the branch ${PLACE} when you do not need it.` },
  refused: { why: 'it could not be deleted safely', todo: `Delete the branch ${PLACE}.` },
  elsewhere: { why: 'checked out in another folder' },
  alias: { why: 'another name for a different branch' },
  renamed: { why: 'renamed, or made by somebody else' },
  unread: { why: 'Git could not be read' },
  folderGone: { why: 'its folder was deleted, and Git still lists it', todo: `Prune it ${PLACE}.` },
  rebase: { why: 'in the middle of a rebase', todo: 'Finish or abort the rebase there.' },
  bisect: { why: 'in the middle of a bisect', todo: 'End the bisect there.' },
  files: { why: 'files that are nowhere else', todo: `Commit or move the files, then remove the worktree ${PLACE}.` },
  setting: { why: 'Archive is set to keep worktrees' },
  noBranch: { why: 'on no branch', todo: 'Create a branch there to keep the commits.' },
  conversation: { why: 'another conversation uses it', todo: `Archive that conversation, then remove the worktree ${PLACE}.` },
  running: { why: 'something still runs in it', todo: `Stop it, then remove the worktree ${PLACE}.` },
  unknown: { why: 'what is in it could not be checked', todo: `Look at its files, then remove the worktree ${PLACE}.` },
  notRemoved: { why: 'it could not be removed', todo: `Remove the worktree ${PLACE}.` },
  notEmpty: { why: 'something was put there after its worktree went', todo: 'Delete the folder when you do not need it.' },
} as const satisfies Record<string, Why>

/** How long the look into one worktree may hold up a receipt, and how many are looked into at once. */
const CONTENTS_MS = 15_000
const CONTENTS_AT_ONCE = 8

const HEADS = 'refs/heads/'
const laneBranch = (lane: Lane): string => `${SESSION_BRANCH_PREFIX}lane-${lane.id}`
const there = (path: string): Promise<boolean> => access(path).then(() => true, () => false)

interface Ref { readonly tip: string; readonly alias: boolean }
/** The repository as one look finds it. */
export interface LanesRepository {
  /** The main checkout's folder. */
  readonly root: string
  readonly common: string
  readonly trees: readonly Worktree[]
  readonly refs: ReadonlyMap<string, Ref>
  /** The lanes' branches, with their tips, every commit of which this commit has. Asked of Git once for each. */
  merged(of: string): Promise<ReadonlyMap<string, string>>
}

/** `name → tip` as Git lists branches, with a third field where one is asked for. */
const listed = async (root: string, args: readonly string[], more = ''): Promise<(readonly [string, string, string])[]> =>
  (await readGit(root, ['for-each-ref', `--format=%(objectname) ${more}%(refname)`, ...args])).stdout.split(/\r?\n/).filter(Boolean).map(line => {
    const at = line.indexOf(HEADS, 0), [tip = '', extra = ''] = line.slice(0, at).split(' ')
    return [line.slice(at + HEADS.length), tip, extra] as const
  })

export const readRepository = async (cwd: string, stateDir: string): Promise<LanesRepository> => {
  const trees = await list(cwd, stateDir), root = trees[0]?.path
  if (!root) throw new Error('This folder is in no repository.')
  const [common, refs] = await Promise.all([commonDir(root, undefined, { requireGit: true }), listed(root, [HEADS], '%(if)%(symref)%(then)alias%(end) ')])
  if (!common) throw new Error('This folder is in no repository.')
  const asked = new Map<string, Promise<ReadonlyMap<string, string>>>()
  return { root, common, trees, refs: new Map(refs.map(([name, tip, alias]) => [name, { tip, alias: alias !== '' }])),
    merged: of => {
      const known = asked.get(of) ?? listed(root, [`--merged=${of}`, `${HEADS}${SESSION_BRANCH_PREFIX}lane-*`]).then(all => new Map(all.map(([name, tip]) => [name, tip])))
      asked.set(of, known)
      return known
    } }
}

/** One line for each kind of thing and reason, however many lanes it is true of. */
class Kept {
  readonly #lines = new Map<string, { what: GoalKept['what']; names: Set<string>; seats: Set<string>; why: Why }>()
  add(what: GoalKept['what'], name: string, lane: Lane, why: Why): void {
    const key = `${what} ${why.why}`
    const line = this.#lines.get(key) ?? { what, why, names: new Set<string>(), seats: new Set<string>() }
    line.names.add(name)
    if (lane.seat) line.seats.add(lane.seat)
    this.#lines.set(key, line)
  }
  with(other: Kept): this {
    for (const [key, { names, seats, ...line }] of other.#lines) {
      const mine = this.#lines.get(key)
      this.#lines.set(key, { ...line, names: new Set([...mine?.names ?? [], ...names]), seats: new Set([...mine?.seats ?? [], ...seats]) })
    }
    return this
  }
  lines(): GoalKept[] {
    return [...this.#lines.values()].map(({ what, why, names, seats }) => ({ what, names: [...names].sort(), ...(seats.size ? { seats: [...seats].sort() } : {}), ...why }))
      .sort((a, b) => a.what === b.what ? (a.why < b.why ? -1 : 1) : a.what === 'worktree' ? -1 : 1)
  }
}

/** Nothing could be read, so nothing goes, and every branch the desk made for the Team is named. */
const unread = (lanes: readonly Lane[]): GoalKept[] => {
  const kept = new Kept()
  for (const lane of lanes) kept.add('branch', laneBranch(lane), lane, WHY.unread)
  return kept.lines()
}

/** Why a worktree that stands will stay, or null when nothing speaks against its going. Asked the same before a wrap and after it. */
const whyWorktreeStays = async (tree: Worktree, doing: BranchHold['doing'], goal: string, port: LeftoversPort, reports: string[]): Promise<Why | null> => {
  if (port.keepsWorktrees()) return WHY.setting
  if (doing) return WHY[doing]
  if (!tree.branch) return WHY.noBranch
  const used = await port.inUse?.(tree.path, goal)
  if (used) return WHY[used]
  const contents = await worktreeContents(tree.path, { toShow: true, glance: true, deadlineMs: CONTENTS_MS, trash: port.trash === true }).catch(() => null)
  if (contents?.holds === 'output') reports.push(...contents.reports ?? [])
  return !contents || contents.holds === 'unknown' ? WHY.unknown : contents.holds === 'own' ? WHY.files : null
}

/**
 * The branches a Team's change is on: those a person's answer merged it into,
 * and the one its Run began on, once work a lane did since is found there. A
 * merge made by hand, or after the Run was over, is only to be seen that way.
 *
 * A recorded branch can be gone, because it was merged on and deleted. Then
 * the one its Run began on, or the one the main checkout is on, stands for it
 * where it has that merge. Any other branch may be somebody's experiment.
 */
export const mergedInto = async ({ root, trees, refs, merged }: LanesRepository, lanes: readonly Lane[], runs: readonly FlowExecution[], cards: readonly Intent[]): Promise<readonly string[]> => {
  const own = new Set(lanes.map(laneBranch))
  const merges = runs.flatMap(run => comparisonMergeOf(run.id, cards) ?? [])
  const into = new Set(merges.map(merge => merge.branch))
  const began = runs.flatMap(run => run.startedOn && !into.has(run.startedOn.branch) ? [run.startedOn] : [])
  for (const { branch, at } of began) {
    if (!refs.has(branch) || into.has(branch)) continue
    // A commit it began at that Git no longer has proves nothing.
    const [now, before] = await Promise.all([merged(refs.get(branch)!.tip), merged(at)]).catch(() => [])
    if (now && before && [...own].some(name => now.has(name) && !before.has(name))) into.add(branch)
  }
  const places = [...new Set([trees[0]?.branch, ...began.map(one => one.branch)])].filter((one): one is string => !!one && refs.has(one) && !own.has(one))
  for (const { branch, commit } of merges) {
    if (refs.has(branch) || !places.length) continue
    const [on] = await listed(root, [`--contains=${commit}`, ...places.map(place => HEADS + place)]).catch(() => [])
    if (!on) continue
    into.delete(branch)
    into.add(on[0])
  }
  return [...into].filter(branch => !own.has(branch)).sort()
}

type When = 'review' | 'press' | 'after'
interface Seen { readonly rows: Kept; readonly reports: readonly string[]; readonly may: readonly (BranchGrounds & { readonly lane: Lane })[]; readonly others: readonly LaneOther[] }

/**
 * One look at every lane. `review`: the worktrees still stand, and it says
 * what will come of them. `press`: the same, without their files, which only
 * decide what the receipt says. `after`: whatever still stands stays.
 */
const seen = async (repository: LanesRepository, lanes: readonly Lane[], clearing: LaneClearing, port: LeftoversPort, when: When): Promise<Seen> => {
  const { root, common, trees, refs } = repository, holds = await branchHolds(common)
  const into = clearing.into.flatMap((branch): RefAt[] => refs.has(branch) ? [{ ref: HEADS + branch, at: refs.get(branch)!.tip }] : [])
  const merged = await Promise.all(into.map(({ at }) => repository.merged(at)))
  const rows = new Kept(), reports: string[] = [], others = new Map<string, LaneOther>(), may: (LaneBranch & { readonly lane: Lane })[] = []
  const looked = new Map(clearing.branches.map(({ name, tip }) => [name, tip]))

  const lookAt = async (lane: Lane): Promise<void> => {
    const name = laneBranch(lane), ref = refs.get(name)
    const listedTree = lane.cwd ? trees.find(one => !one.isMain && samePath(one.path, lane.cwd)) : undefined
    const stands = Boolean(lane.cwd) && await there(lane.cwd), tree = stands ? listedTree : undefined
    const here = listedTree ? [...holds].filter(([, hold]) => samePath(hold.path, listedTree.path)) : []
    // Git calls a worktree in the middle of a rebase or a bisect detached. The branch it goes back to is among those it holds.
    const doing = tree && !tree.branch ? here.find(([, hold]) => hold.doing)?.[1].doing ?? null : null
    const stays = !tree || when === 'press' ? null : await whyWorktreeStays(tree, doing, lane.goal, port, reports) ?? (when === 'after' ? WHY.notRemoved : null)
    if (tree && stays) rows.add('worktree', tree.path, lane, stays)
    else if (when === 'after' && stands && !tree) rows.add('worktree', lane.cwd, lane, WHY.notEmpty)

    const theirs = new Set([listedTree?.branch, ...here.map(([held]) => held), lane.branch, port.branchLeft?.(lane.cwd),
      ...(clearing.others ?? []).filter(other => other.lane === lane.id).map(other => other.name)])
    for (const other of theirs) {
      if (!other || other === name || !refs.has(other)) continue
      others.set(`${lane.id} ${other}`, { lane: lane.id, name: other })
      // The row of its worktree covers the branch that is checked out there.
      if (!stays || !here.some(([held]) => held === other)) rows.add('branch', other, lane, WHY.renamed)
    }

    if (!ref) return
    const hold = holds.get(name), mine = here.some(([held]) => held === name)
    if (mine && stays) return
    const why = ref.alias ? WHY.alias
      : mine && !stands ? WHY.folderGone
      : mine && doing ? WHY[doing]
      : hold && !mine ? (hold.doing ? WHY[hold.doing] : WHY.elsewhere)
      : !clearing.into.length ? WHY.noMerge
      : !merged.some(one => one.get(name) === ref.tip) ? (into.length ? WHY.unmerged : WHY.intoGone)
      : null
    if (why) rows.add('branch', name, lane, why)
    else may.push({ name, tip: ref.tip, lane })
  }
  for (let at = 0; at < lanes.length; at += CONTENTS_AT_ONCE) await Promise.all(lanes.slice(at, at + CONTENTS_AT_ONCE).map(lookAt))

  if (!may.length) return { rows, reports, may: [], others: [...others.values()] }
  const histories = await readCheckout({ folder: root, entry: common }, { timeout: 30_000 }, view => branchHistories(view, common, may.map(one => one.name), into)).catch(() => null)
  const go = may.flatMap(({ name, tip, lane }) => {
    const history = histories?.get(name)
    const why = !histories ? WHY.unread : !history ? WHY.noHistory : history.alone.length ? WHY.history : when === 'after' && looked.get(name) !== tip ? WHY.moved : null
    if (!why) return [{ name, tip, lane, on: history!.on, history: history!.names }]
    rows.add('branch', name, lane, why)
    return []
  })
  return { rows, reports, may: go, others: [...others.values()] }
}

/** The branches a Team's change was merged into, or how to tell from the repository. */
type Into = readonly string[] | ((repository: LanesRepository) => Promise<readonly string[]>)

/** What goes and what stays, before the wrap. It never throws: what cannot be read stays. */
export const lookAtLanes = async (cwd: string, lanes: readonly Lane[], into: Into, port: LeftoversPort, when: Exclude<When, 'after'> = 'review'): Promise<LanesLook> => {
  const known = typeof into === 'function' ? [] : into
  if (!lanes.length) return { kept: [], into: known, branches: [], others: [] }
  try {
    const repository = await readRepository(cwd, port.stateDir)
    const on = typeof into === 'function' ? await into(repository) : into
    const { rows, may, others, reports } = await seen(repository, lanes, { into: on, branches: [] }, port, when)
    return { kept: rows.lines(), into: on, others, ...(reports.length ? { reports } : {}), branches: may.map(({ name, tip }) => ({ name, tip })).sort((a, b) => a.name < b.name ? -1 : 1) }
  } catch { return { kept: unread(lanes), into: known, branches: [], others: [] } }
}

/**
 * After the members are archived: looks once more, deletes the branches that
 * may still go, and says what is left. One that was refused all the same had
 * changed since, so its row is what a last look finds. Asked again after a
 * stop it does the rest. It never throws.
 */
export const clearLanes = async (cwd: string, lanes: readonly Lane[], clearing: LaneClearing, port: LeftoversPort): Promise<readonly GoalKept[]> => {
  if (!lanes.length) return []
  try {
    const repository = await readRepository(cwd, port.stateDir), { root, common } = repository
    // First, so that the look finds what is left in the ones that do not go.
    await dropEmptyFolders(repository, lanes, port.stateDir)
    const { rows, may } = await seen(repository, lanes, clearing, port, 'after')
    if (!may.length) return rows.lines()
    const again = async (left: readonly Lane[]): Promise<Seen> => seen(await readRepository(cwd, port.stateDir), left, clearing, port, 'after')
    const gone = await port.dropBranches(root, common, may, async left => (await again(may.filter(one => left.has(one.name)).map(one => one.lane))).may).catch(() => null)
    const stay = may.filter(({ name }) => !gone?.has(name))
    if (!stay.length) return rows.lines()
    const now = await again(stay.map(one => one.lane)).catch(() => null)
    for (const { name, lane } of now ? now.may : stay) rows.add('branch', name, lane, now ? WHY.refused : WHY.unread)
    return (now ? rows.with(now.rows) : rows).lines()
  } catch { return unread(lanes) }
}

/**
 * The folder a program made again where a lane's worktree was, and the
 * project's own folder for worktrees once the last is gone. `rmdir` takes only
 * an empty one. The files of a worktree are deleted after it went, which can
 * take minutes, so the project's folder is not waited for.
 */
const dropEmptyFolders = async ({ root, trees }: LanesRepository, lanes: readonly Lane[], stateDir: string): Promise<void> => {
  const home = await worktreeHomePath(root, stateDir)
  const gone = lanes.filter(lane => lane.cwd && samePath(dirname(lane.cwd), home) && !trees.some(tree => samePath(tree.path, lane.cwd)))
  for (const lane of gone) await rmdir(lane.cwd).catch(() => {})
  if (gone.length) void removalsSettled().then(() => rmdir(home)).catch(() => {})
}
