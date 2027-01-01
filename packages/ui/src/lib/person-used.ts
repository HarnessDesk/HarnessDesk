/** How long after its last use a window still has somebody at it: reading a long answer is not leaving. */
export const PERSON_LOOKING_MS = 2 * 60_000

let usedAt: number | null = null

/** The person did something in this window, on any page. */
export const personUsed = (at: number | null = Date.now()): void => { usedAt = at }

/**
 * How long ago somebody used this window, while it is on the screen and they can still be at it; null when nobody is. A
 * window left open shows what it shows to nobody.
 */
export const personIdleMs = (now = Date.now()): number | null =>
  document.visibilityState !== 'hidden' && usedAt !== null && usedAt <= now && now - usedAt < PERSON_LOOKING_MS ? now - usedAt : null
