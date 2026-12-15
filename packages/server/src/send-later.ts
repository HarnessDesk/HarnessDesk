/**
 * The host's one alarm for messages timed to send later.
 *
 * One timer for the whole host, set for the earliest waiting time and set
 * again whenever a queue changes, rather than one per message: a cancelled,
 * edited, sent or deleted message then never leaves a timer of its own behind.
 * When it rings it says so and forgets itself; the host decides which
 * conversations can take their message now, and arms it again for the next.
 *
 * Times already reached are not armed. A message whose time has come waits
 * like any queued message for its conversation to be free, and the turn's
 * end, not this alarm, is what sends it then.
 */
export class SendLaterAlarm {
  readonly #ring: () => void
  #timer: ReturnType<typeof setTimeout> | null = null
  #at: number | null = null

  constructor(ring: () => void) {
    this.#ring = ring
  }

  /** When it will ring next, or null while nothing is timed. */
  get at(): number | null {
    return this.#at
  }

  /** Sets the alarm for the earliest of `times` still ahead of `now`, or clears it when there is none. */
  arm(times: Iterable<number>, now = Date.now()): void {
    let next: number | null = null
    for (const at of times) if (at > now && (next === null || at < next)) next = at
    if (next === this.#at && this.#timer !== null) return
    this.clear()
    if (next === null) return
    const at = next
    this.#at = at
    this.#timer = setTimeout(() => {
      this.#timer = null
      this.#at = null
      this.#ring()
    }, at - now)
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
