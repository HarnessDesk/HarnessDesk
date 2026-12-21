import type { GitFileStatus } from '@harnessdesk/protocol'

export const GIT_NOT_INSTALLED_TITLE = 'Git is not installed'

export const isGitNotInstalled = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === 'gitNotInstalled'

/** A staged file with further edits has two status entries and counts once. */
export const distinctFiles = (files: readonly GitFileStatus[] = []): number =>
  new Set(files.map(file => file.path)).size

/**
 * Whether a file belongs in the staged view or in the working tree's.
 *
 * `git/status` lists a path once for each column that changed (#31), so a file
 * staged and then changed again is in both views, one entry in each. A
 * conflict is listed once, unstaged, because a merge resolves it in the
 * working tree, and that is the only view it is in. An untracked file is in
 * the working tree whatever its flag says.
 *
 * One rule for the two surfaces that split files this way, the Changes panel
 * and the review workspace. Each had it written out, and neither was tested
 * (#180).
 */
export const inView = (file: GitFileStatus, staged: boolean): boolean =>
  staged ? file.staged : !file.staged || file.status === 'untracked'
