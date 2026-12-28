/**
 * What another account's folder of links needs to know of Codex's home.
 *
 * Codex writes each conversation's file into its state database by the path it
 * was opened through, so for an added account that path leads through the
 * account's folder: `…/sessions/…`, and `…/archived_sessions/…` once it is
 * archived there. Without the folder Codex answers "missing source rollout" to
 * a read and "no rollout found" to an open or an archive; with only these two
 * links back it does all three (measured on 0.173.0).
 *
 * `state_5.sqlite` is that database in the form measured. A Codex that moves
 * to another file or form is not guessed at.
 */
export const CODEX_ACCOUNT_LINKS = {
  conversations: ['sessions', 'archived_sessions'],
  /** The sign-in, and the tool servers' where Codex keeps them in a file. */
  credentials: ['auth.json', '.credentials.json'],
  record: { database: 'state_5.sqlite', table: 'threads', column: 'rollout_path' },
} as const
