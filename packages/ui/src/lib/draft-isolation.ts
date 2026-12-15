import type { WorkspaceEntry } from '@harnessdesk/protocol'

/** Opening a worktree or package is already an explicit choice of code and scope. */
export const keepsWorkspacePlace = (workspace: WorkspaceEntry): boolean =>
  workspace.repo?.worktree === true || (workspace.checkoutRoot != null &&
    (workspace.realPath ?? workspace.path).replace(/\/+$/, '') !== workspace.checkoutRoot.replace(/\/+$/, ''))

/** Ordinary repository roots default to a separate checkout for each task. */
export const canIsolateDraft = (workspace: WorkspaceEntry | null): boolean =>
  workspace?.git != null && workspace.git.sha !== null && !keepsWorkspacePlace(workspace)

/**
 * Whether the draft on screen will be sent into a worktree of its own that
 * nobody chose by hand: no place picked, nothing carried over, and an
 * ordinary repository root to cut it from.
 *
 * The one reading of "the composer's New worktree": its chip and the
 * details panel's "Starts in" both ask this, so they can never disagree
 * about where the first message lands (the panel said the project folder
 * and its branch while the chip said New worktree, and the send made one).
 */
export const isAutomaticWorktreeDraft = (snapshot: {
  readonly draftPlace: unknown
  readonly draftHandoff?: { readonly cwd?: string | null } | null
  readonly workspace: WorkspaceEntry | null
}): boolean => snapshot.draftPlace === null && !snapshot.draftHandoff?.cwd && canIsolateDraft(snapshot.workspace)
