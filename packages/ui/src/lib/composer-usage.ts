import type { AppSnapshot } from '../state/snapshot'

/** Owner pick #1675 D3: a pace forecast earns composer space below 15% remaining. */
export const COMPOSER_PACE_REMAINING_PERCENT = 15

/** `left` is what the limit the forecast names has left, which need not be the one that leads the account's card. */
export const composerPaceVisible = (snapshot: AppSnapshot, left: number | undefined): boolean => {
  const started = [...snapshot.sessions].some(([key, session]) => !snapshot.previewSessions.has(key) && session.turns.length > 0)
  return started && left !== undefined && left < COMPOSER_PACE_REMAINING_PERCENT
}
