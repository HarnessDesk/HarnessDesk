/**
 * Instants, only when they can be believed.
 *
 * Every time on screen is a number another program chose: Codex stamps turns
 * in seconds, ACP agents in milliseconds, a fixture in whatever was handy.
 * Take one on faith and a live turn reads "Working for 496541h 26m" — the
 * subtraction was right and the input was the number 1. So a stamp is used
 * only where it could be a wall-clock reading; anything older than the app
 * itself is a sentinel or a seconds-for-milliseconds slip, and the honest
 * rendering of that is nothing at all rather than a wrong number.
 */

export { believableInstant as instant, elapsedSinceStamp as elapsedSince } from '@harnessdesk/protocol'
