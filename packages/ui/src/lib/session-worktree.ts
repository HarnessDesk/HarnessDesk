import type { SessionSummary } from '@harnessdesk/protocol'

import { isPathInside } from './paths'

/**
 * The worktree a conversation can be carried on in again, when its folder is
 * gone: its own worktree, removed while the conversation stayed (History ›
 * Worktrees › Remove, or a merged worktree's Remove), whose branch the host
 * still records. Null for a folder that was never the conversation's own
 * worktree — a deleted project, a checkout someone else made — and for one
 * kept on disk, which is not gone.
 *
 * The record may be older than the branch: one deleted outside the app is
 * still named here, and the host's Recreate says so in words.
 */
export const recreatableWorktree = (
  summary: Pick<SessionSummary, 'cwd' | 'worktree'> | null | undefined,
): { readonly path: string; readonly branch: string } | null => {
  const worktree = summary?.worktree
  if (!summary || !worktree?.branch || worktree.state === 'kept') return null
  return isPathInside(summary.cwd, worktree.path) ? { path: worktree.path, branch: worktree.branch } : null
}
