/**
 * The host's one alarm for messages timed to send later.
 *
 * One timer for the whole host, set for the earliest waiting time and set
 * again whenever a queue changes, rather than one per message: a cancelled,
 * edited, sent or deleted message then never leaves a timer of its own behind.
 * When it rings it says so and forgets itself; the host decides which
 * conversations can take their message now, and arms it again for the next.
 *
 * A time it has already rung for is not armed again. That message waits like
 * any queued message for its conversation to be free, and the turn's end, not
 * this alarm, is what sends it then. A time that passed before it could ring —
 * the computer slept through it, and a queue changed on waking — still rings,
 * at once: nothing else would send that message to an idle conversation.
 *
 * The timer never waits longer than `SEND_LATER_CHECK_MS`. A timer's clock
 * stops while the computer sleeps, so one armed for the whole wait would ring
 * hours late on a laptop that slept through the time; a short one rings soon
 * after waking, and the host compares the wall clock with each time then.
 */
export const SEND_LATER_CHECK_MS = 60_000

export class SendLaterAlarm {
  readonly #ring: () => void
  #timer: ReturnType<typeof setTimeout> | null = null
  #at: number | null = null
  /** The wall clock when it last rang: every time up to here has been looked at. */
  #rangAt: number

  constructor(ring: () => void, now = Date.now()) {
    this.#ring = ring
    this.#rangAt = now
  }

  /** The earliest time it is armed for, or null while nothing is timed. It may ring sooner, to look at the clock. */
  get at(): number | null {
    return this.#at
  }

  /** Sets the alarm for the earliest of `times` it has not rung for, or clears it when there is none. */
  arm(times: Iterable<number>, now = Date.now()): void {
    // A clock set back leaves the last ring ahead of now; what is ahead of now is still to come.
    const seen = Math.min(this.#rangAt, now)
    let next: number | null = null
    for (const at of times) if (at > seen && (next === null || at < next)) next = at
    // A timer set before the computer slept still has its old wait to run: one already due is set again, to ring now.
    if (next === this.#at && this.#timer !== null && (next === null || next > now)) return
    this.clear()
    if (next === null) return
    const at = next
    this.#at = at
    this.#timer = setTimeout(() => {
      this.#timer = null
      this.#at = null
      this.#rangAt = Date.now()
      this.#ring()
    }, Math.max(0, Math.min(at - now, SEND_LATER_CHECK_MS)))
    // The window or the server keeps the host alive; a timed message is not a
    // reason on its own for a process that is otherwise done to stay up.
    this.#timer.unref?.()
  }

  clear(): void {
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = null
    this.#at = null
  }
}
