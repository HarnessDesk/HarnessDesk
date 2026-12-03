import type { AppSnapshot } from '../state/snapshot'
import { goalRunOf } from './goal-run'

/** Team Changes requires the recorded branch and both ends of its comparison. */
export const teamChangesUnavailable = (snapshot: AppSnapshot, room: string): string | undefined => {
  const goal = snapshot.goals.get(room)
  const root = goal?.goal.root
  const target = goalRunOf(room, goal, snapshot.flowExecutions)?.target
  const branch = snapshot.worktrees.find(one => one.path === root)?.branch
    ?? (snapshot.workspace?.path === root ? snapshot.workspace?.git?.branch : null)
  return !root || !branch || !target?.base || !target.head ? 'The Team branch and base are not recorded yet' : undefined
}
