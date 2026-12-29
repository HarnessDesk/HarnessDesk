import { sessionKey, type SessionKey, type SessionSummary } from '@harnessdesk/protocol'

import type { AppSnapshot } from '../state/store'
import { draftStartFolder } from './folder-approvals'
import { isPathInside } from './paths'
import { projectRootOf } from './projects'

/**
 * The worktree a conversation can be carried on in again, when its folder is
 * gone: its own worktree, removed while the conversation stayed (History ›
 * Worktrees › Remove, or a merged worktree's Remove), whose branch the host
 * still records. Null for a folder that was never the conversation's own
 * worktree — a deleted project, a checkout someone else made — and for one
 * kept on disk, which is not gone.
 *
 * `branchGone`: the host has looked and the branch is gone too, so the folder
 * cannot be made again. The row is still this conversation's worktree.
 */
export const recreatableWorktree = (
  summary: Pick<SessionSummary, 'cwd' | 'worktree'> | null | undefined,
): { readonly path: string; readonly branch: string; readonly branchGone: boolean } | null => {
  const worktree = summary?.worktree
  if (!summary || !worktree?.branch || worktree.state === 'kept') return null
  return isPathInside(summary.cwd, worktree.path) ? { path: worktree.path, branch: worktree.branch, branchGone: !!worktree.branchGone } : null
}

/**
 * The folder a copy of a conversation must start in (`openCopyElsewhere`), or
 * null to leave the draft where its own rule puts it.
 *
 * One that had a worktree starts in that project's main folder, unless that
 * is known to be gone too. Any other
 * takes the draft's folder, unless that is a worktree another conversation
 * works in: two of them would write in one checkout.
 */
export const copyFolderFor = (
  snapshot: Pick<AppSnapshot, 'foldersGone' | 'history' | 'historyIdentity' | 'worktrees' | 'workspace' | 'draftPlace' | 'draftHandoff'>,
  key: SessionKey,
): string | null => {
  const rows = [...snapshot.history, ...snapshot.historyIdentity]
  const isSource = (row: { readonly runtime: SessionSummary['runtime']; readonly id: SessionSummary['id'] }): boolean => sessionKey(row.runtime, row.id) === key
  const there = (folder: string | null | undefined): string | null => folder && !snapshot.foldersGone.has(folder) ? folder : null
  const main = there(rows.find(row => isSource(row) && row.worktree && row.repo?.root)?.repo?.root)
  if (main) return main

  const start = draftStartFolder(snapshot)
  if (!start) return null
  const workspace = snapshot.workspace
  // The open folder may be spelled through a link, and a record names the resolved one.
  const spellings = [start, ...(start === workspace?.path && workspace.realPath ? [workspace.realPath] : [])]
  const within = (path: string): boolean => spellings.some(folder => isPathInside(folder, path))
  const theirs = rows.find(row => !isSource(row) && row.worktree && within(row.worktree.path))
  const listed = snapshot.worktrees.some(tree => !tree.isMain && tree.chat && within(tree.path) &&
    sessionKey(tree.chat.runtime, tree.chat.sessionId) !== key)
  if (!theirs && !listed) return null
  return there(theirs?.repo?.root) ?? there(snapshot.worktrees.find(tree => tree.isMain)?.path) ?? there(projectRootOf(workspace))
}
