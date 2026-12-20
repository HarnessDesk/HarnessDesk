/**
 * How long the bridge waits for one gateway call. It runs for `limitMs`
 * while the call is working, and stands still while a card of the person's
 * for that very call is open (`tools/waiting` from the gateway): a step
 * waiting on their say is not a hung tool. The time it stands still is
 * capped too, at `openLimitMs` across the call, so nothing waits forever.
 * When either runs out, `expire` is called once.
 */
export class CallClock {
  readonly #expire: () => void
  readonly #now: () => number
  #left: number
  #openLeft: number
  #since = 0
  #open = false
  #timer: ReturnType<typeof setTimeout> | undefined
  #done = false

  constructor(limitMs: number, openLimitMs: number, expire: () => void, now: () => number = Date.now) {
    this.#left = limitMs
    this.#openLeft = openLimitMs
    this.#expire = expire
    this.#now = now
  }

  start(): void {
    this.#arm()
  }

  /** A card for this call opened (`true`) or closed (`false`). */
  waiting(open: boolean): void {
    if (this.#done || open === this.#open) return
    this.#spend()
    this.#open = open
    this.#arm()
  }

  stop(): void {
    this.#done = true
    if (this.#timer !== undefined) clearTimeout(this.#timer)
    this.#timer = undefined
  }

  /** Takes the time since the last change off whichever budget was running. */
  #spend(): void {
    const spent = Math.max(0, this.#now() - this.#since)
    if (this.#open) this.#openLeft -= spent
    else this.#left -= spent
  }

  #arm(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer)
    this.#since = this.#now()
    this.#timer = setTimeout(() => {
      this.stop()
      this.#expire()
    }, Math.max(0, this.#open ? this.#openLeft : this.#left))
  }
}
