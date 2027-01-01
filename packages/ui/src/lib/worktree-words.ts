import type { ArchiveWorktreeMode, SessionSummary, WorktreeFate } from '@harnessdesk/protocol'

import { countOf } from './archived'

/** What is said of a conversation's worktree as the conversation is put away. */

/** Settings › Workspaces is asked for the worktrees of one project with its root after this. */
export const WORKTREES_FOCUS = 'worktrees:'

const listed = (items: readonly string[]): string =>
  items.length > 2 ? `${items.slice(0, -1).join(', ')}, and ${items.at(-1)}` : items.join(' and ')

/** What would go with the folder, in words. */
const holdings = ({ uncommitted, files, commits }: WorktreeFate): readonly string[] => [
  uncommitted && 'uncommitted work', files && 'files that are only there', commits && 'commits on no branch',
].filter((part): part is string => typeof part === 'string')

/** Remove's notice, from the look the desk took. A worktree with nothing of its own still goes once Undo ends. */
export const afterRemoveSaid = (fate: WorktreeFate): string => {
  const { folder, branch, uncommitted, why, nothingToLose } = fate
  if (folder === 'goes') return `Its branch stays. Its worktree has nothing uncommitted, and goes when Undo ends.${fate.reports ? ` Its test ${fate.reports.length === 1 ? 'report' : 'reports'} (${fate.reports.join(', ')}) then ${fate.reports.length === 1 ? 'goes' : 'go'} to the Trash.` : ''}`
  if (folder === 'unknown') return 'Its branch stays. Its worktree goes when Undo ends, unless it has uncommitted work or files that are only there.'
  const stays = branch ? 'Its worktree and branch stay' : 'Its worktree stays'
  const held = holdings(fate)
  if (uncommitted && held.length === 1) return `${stays}, with uncommitted work.`
  if (held.length) return `${stays}: it has ${listed(held)}.`
  // Only for now: it goes with the other one, when that one is removed too.
  if (why === 'shared') return `Another conversation works in its worktree, so ${branch ? 'it and its branch stay' : 'it stays'} for now.`
  if (!nothingToLose) return `${stays}.`
  return branch ? `${stays}, with nothing uncommitted.` : `${stays}, on no branch, with nothing uncommitted.`
}

/** Why one of several stayed: said of it alone, and counted with others. */
const reason = (fate: WorktreeFate): readonly [alone: string, counted: string] => {
  if (fate.why === 'setting') return ['', 'kept by Settings › Archive']
  const held = holdings(fate)
  if (held.length) return [`it has ${listed(held)}`, `with ${listed(held)}`]
  if (fate.why) return ['it is in use', 'in use']
  if (fate.branch === null) return ['it is on no branch', 'on no branch']
  return ['it could not be checked', 'not checked']
}

/** The notice of an archive of several: the worktrees that stayed, and what each stayed for. */
export const worktreesStayed = (fates: readonly WorktreeFate[]): string => {
  const count = fates.length
  const branches = fates.every(fate => fate.branch !== null) ? count === 1 ? ', with its branch' : ', with their branches' : ''
  const head = `${countOf(count)} ${count === 1 ? 'stays' : 'stay'}${branches}`
  if (fates.every(fate => fate.why === 'setting')) return `${head}, as Settings › Archive says.`
  if (count === 1) return `${head}: ${reason(fates[0]!)[0]}.`
  const counted = new Map<string, number>()
  for (const fate of fates) counted.set(reason(fate)[1], (counted.get(reason(fate)[1]) ?? 0) + 1)
  const why = counted.size === 1 ? `all ${[...counted.keys()][0]}` : [...counted].map(([words, many]) => `${many} ${words}`).join(', ')
  return `${head}: ${why}.`
}

/** And those that went, with what became of the branches they were on. */
export const worktreesRemoved = (fates: readonly WorktreeFate[]): string => {
  const count = fates.length
  const deleted = fates.filter(fate => fate.branchDeleted).length
  const kept = fates.filter(fate => fate.branch !== null && !fate.branchDeleted).length
  const were = `${countOf(count)} ${count === 1 ? 'was' : 'were'} removed`
  if (deleted === 0) return kept === count ? `${were}; ${count === 1 ? 'its branch stays' : 'their branches stay'}.` : `${were}.`
  if (deleted === count) return `${were}, and ${count === 1 ? 'its merged branch' : 'their merged branches'} deleted.`
  const rest = kept ? ` and the ${kept === 1 ? 'other stays' : 'others stay'}` : ''
  return `${were}; ${deleted} merged ${deleted === 1 ? 'branch was' : 'branches were'} deleted${rest}.`
}

/** The worktree a conversation still has a folder for, as far as its row says. */
export const presentWorktree = (row: SessionSummary): NonNullable<SessionSummary['worktree']> | null =>
  row.worktree && row.worktree.state !== 'removed' ? row.worktree : null

const UNSAVED = 'uncommitted work or files that are only there'

/** What the desk knows of worktrees without looking into them (`session/worktreeFacts`). */
export interface WorktreeFacts {
  readonly clean: ReadonlySet<string>
  readonly branched: ReadonlySet<string>
  readonly detached: ReadonlySet<string>
  readonly tests: ReadonlySet<string>
  readonly changed: ReadonlySet<string>
}

/** `branch` and `test` go when they hold nothing; `loose` and `changed` stay whatever they hold. */
type Stands = 'branch' | 'test' | 'loose' | 'changed'

/**
 * Where a worktree stands: what the host read now, and where it read nothing, the branch saved on the row. With neither,
 * nobody knows that it stays, so it is said to go by the rule, and no branch is spoken of.
 */
const standing = (path: string, saved: string | null, { branched, detached, tests, changed }: WorktreeFacts): Stands =>
  tests.has(path) ? 'test' : changed.has(path) ? 'changed' : detached.has(path) ? 'loose' : branched.has(path) || saved !== null ? 'branch' : 'test'

/**
 * What the archive question says of the worktrees, before it is answered: how many go, how many stay and why, and what
 * becomes of the branches. From what the desk already knows: `clean` names those whose last turn left nothing
 * uncommitted, which can have changed since, and the rest says where each stands now. Of the others it says the rule.
 * Null when none of these conversations has a worktree.
 */
export const worktreesAsked = ({ going, staying, mode, ...facts }: WorktreeFacts & {
  readonly going: readonly SessionSummary[]
  readonly staying: readonly SessionSummary[]
  readonly mode: ArchiveWorktreeMode
}): string | null => {
  // Each worktree once, however many conversations are in it.
  const known = new Map<string, { readonly clean: boolean; readonly stands: Stands }>()
  for (const row of going) {
    const tree = presentWorktree(row)
    if (!tree) continue
    const before = known.get(tree.path)
    const stands = standing(tree.path, tree.branch, facts)
    known.set(tree.path, {
      clean: before?.clean === true || tree.done === true || facts.clean.has(tree.path),
      // Rows of one worktree can differ only in what was saved; one that saved a branch is the later.
      stands: before?.stands === 'branch' ? 'branch' : stands,
    })
  }
  const all = known.size
  if (all === 0) return null
  const one = going.length === 1 ? 'Its worktree' : '1 worktree'
  if (mode === 'keep') return `${all === 1 ? `${one} stays` : `All ${all} worktrees stay`}, as Settings › Archive says.`
  const held = new Set(staying.flatMap(row => presentWorktree(row)?.path ?? []))
  const free = [...known].filter(([path]) => !held.has(path)).map(([, tree]) => tree)
  const kept = all - free.length
  const loose = free.filter(tree => tree.stands === 'loose').length
  const changed = free.filter(tree => tree.stands === 'changed').length
  const leaving = free.filter(tree => tree.stands === 'branch' || tree.stands === 'test')
  const sure = leaving.filter(tree => tree.clean).length
  const unsure = leaving.length - sure
  if (kept === all) return all === 1 ? `${one} stays for a conversation that stays.` : `All ${all} worktrees stay for conversations that stay.`
  if (loose === all) return all === 1 ? `${one} stays: it is on no branch.` : `All ${all} worktrees stay: they are on no branch.`
  if (changed === all) return all === 1 ? `${one} stays: its Test checkout has changed.` : `All ${all} worktrees stay: their Test checkouts have changed.`
  // Only where one that goes is on a branch is there a branch to speak of.
  const branches = !leaving.some(tree => tree.stands === 'branch') ? '' : mode === 'removeAndDeleteMerged'
    ? all === 1 ? ' Its branch is deleted only if it is merged.' : ' Only merged branches are deleted.'
    : all === 1 ? ' Its branch stays, with any commits not merged.' : ' Branches stay, with any commits not merged.'
  if (sure === all) {
    return `${all === 1 ? `${one} goes, unless it was edited since its last turn or holds` : `${countOf(all)} go, unless edited since their last turn or holding`} files that are only there.${branches}`
  }
  if (unsure === all) return `${all === 1 ? `${one} goes, unless it has` : `${countOf(all)} go, except any with`} ${UNSAVED}.${branches}`
  const goes = (count: number): string => `${count} ${count === 1 ? 'goes' : 'go'}`
  const stays = (count: number): string => `${count} ${count === 1 ? 'stays' : 'stay'}`
  const parts = [
    sure > 0 && `${goes(sure)} unless edited since ${sure === 1 ? 'its' : 'their'} last turn or holding files that are only there`,
    unsure > 0 && `${goes(unsure)} unless ${unsure === 1 ? 'it has' : 'they have'} ${sure > 0 ? 'uncommitted work or such files' : UNSAVED}`,
    loose > 0 && `${stays(loose)}, on no branch`,
    changed > 0 && `${stays(changed)}, ${changed === 1 ? 'a Test checkout that has' : 'Test checkouts that have'} changed`,
    kept > 0 && `${stays(kept)} for a conversation that stays`,
  ].filter((part): part is string => part !== false)
  const said = parts.length > 1 ? `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}` : parts[0]!
  return `Of ${countOf(all)}, ${said}.${branches}`
}
