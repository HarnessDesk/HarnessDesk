import type { SessionKey } from '@harnessdesk/protocol'

import type { AppSnapshot } from '../state/snapshot'
import { goalRunOf } from './goal-run'
import { compactTeamSeatName, hasConversation, teamSeats } from './team-seats'

/**
 * What a Team's Changes reads.
 *
 * A Flow records the branch it works on and both ends of its comparison, and
 * its Changes is that range. A Team without one has no such record and never
 * will: nothing but a Flow writes it. Its members are conversations though,
 * each with a folder and a commit its work started from, which is all that a
 * conversation's own Changes needs. So there the Team's Changes is a member's.
 */

/** The range a Flow recorded for this Team, or null when it has none. */
export const recordedTeamRange = (snapshot: AppSnapshot, room: string): { readonly root: string; readonly branch: string; readonly from: string; readonly to: string } | null => {
  const goal = snapshot.goals.get(room)
  const root = goal?.goal.root
  const target = goalRunOf(room, goal, snapshot.flowExecutions)?.target
  const branch = snapshot.worktrees.find(one => one.path === root)?.branch
    ?? (snapshot.workspace?.path === root ? snapshot.workspace?.git?.branch : null)
  return root && branch && target?.base && target.head ? { root, branch, from: target.base, to: target.head } : null
}

/** One member whose changes can be read: who, and the folder it works in. */
export interface TeamCheckout {
  readonly key: SessionKey
  readonly name: string
  readonly folder: string
  readonly branch: string | null
}

/** The members with a folder on record, in the order they joined. One this window has not opened yet is known from its row. */
export const teamCheckouts = (snapshot: AppSnapshot, room: string): readonly TeamCheckout[] => {
  const goal = snapshot.goals.get(room)
  const seats = teamSeats(goal, snapshot.teams.get(room), goalRunOf(room, goal, snapshot.flowExecutions)).filter(hasConversation)
  return [...seats].sort((a, b) => a.record.openedAt - b.record.openedAt).flatMap(seat => {
    const { runtime, sessionId } = seat.record.session
    const folder = snapshot.sessions.get(seat.key)?.cwd ?? snapshot.history.find(row => row.runtime === runtime && row.id === sessionId)?.cwd
    return folder ? [{ key: seat.key, name: compactTeamSeatName(seat, seats, goal), folder,
      branch: snapshot.worktrees.find(tree => tree.path === folder)?.branch ?? null }] : []
  })
}

/** Whether these members work in more than one folder, so that whose changes are shown has to be said. */
export const separateCheckouts = (checkouts: readonly TeamCheckout[]): boolean => new Set(checkouts.map(one => one.folder)).size > 1

/** The member whose changes a page with no member open starts on: the first with a checkout of its own, else the first. */
export const firstCheckout = (snapshot: AppSnapshot, room: string, checkouts: readonly TeamCheckout[]): TeamCheckout | null =>
  checkouts.find(one => one.folder !== snapshot.goals.get(room)?.goal.root) ?? checkouts[0] ?? null

/** Why a Team's Changes has nothing to read, or undefined when it has. */
export const teamChangesUnavailable = (snapshot: AppSnapshot, room: string): string | undefined =>
  recordedTeamRange(snapshot, room) || teamCheckouts(snapshot, room).length > 0 ? undefined : 'No member of this Team has a folder to show changes from'
