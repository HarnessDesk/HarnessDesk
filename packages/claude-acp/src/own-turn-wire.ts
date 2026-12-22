/**
 * The own-turn extension to ACP, agent side.
 *
 * Claude Code goes back to work by itself when a command it put in the
 * background ends. Nothing in ACP says so: the updates simply arrive with no
 * prompt open. This bridge knows when such a turn begins, what for, and how
 * it ended, so it says all three.
 *
 * Copied into `@harnessdesk/transport-acp`, the client half, for the same
 * reason as the task strings in `tasks-wire.ts`. Change one, change the other.
 */
export const OWN_TURN_NOTIFICATION = '_harnessdesk/turn/changed'
/** What the agent declares in `initialize`'s `_meta` when it sends it. */
export const OWN_TURN_CAPABILITY = 'ownTurns'
