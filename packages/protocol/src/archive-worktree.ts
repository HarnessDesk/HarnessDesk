/**
 * What archiving a conversation does with the worktree it made, and the
 * branch that worktree was on.
 *
 * - `keep`: the worktree stays where it is; Unarchive finds it there.
 * - `remove` (the default, and what archiving has always done): a clean
 *   worktree goes and its branch stays, so Unarchive puts it back.
 * - `removeAndDeleteMerged`: as `remove`, and the branch goes too once the
 *   main checkout's branch already has every commit on it. An unmerged
 *   branch always stays. Unarchive then opens the conversation in the main
 *   checkout, as it does for any branch that is gone.
 *
 * A machine setting: nothing a repository or a conversation carries changes it.
 */
export const ARCHIVE_WORKTREE_PREFERENCE = 'archiveWorktree'

export const ARCHIVE_WORKTREE_MODES = ['keep', 'remove', 'removeAndDeleteMerged'] as const
export type ArchiveWorktreeMode = (typeof ARCHIVE_WORKTREE_MODES)[number]

export const DEFAULT_ARCHIVE_WORKTREE: ArchiveWorktreeMode = 'remove'

/** The stored preference, read: an absent, malformed or unknown value is the default. */
export const archiveWorktreeOf = (preferences: Readonly<Record<string, unknown>>): ArchiveWorktreeMode => {
  const stored = preferences[ARCHIVE_WORKTREE_PREFERENCE]
  return (ARCHIVE_WORKTREE_MODES as readonly unknown[]).includes(stored) ? (stored as ArchiveWorktreeMode) : DEFAULT_ARCHIVE_WORKTREE
}
