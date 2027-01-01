/**
 * Which app windows are there, so that one does not take or clear what another
 * keeps for itself (the worktree made for its draft), and so that no two living
 * windows go by one name.
 *
 * A window is gone for good once it has said goodbye and not come back, or, for
 * one this desk has never heard of, once it has had a long time to: it may be on
 * another computer whose link is still being made again, or asleep. A link that
 * merely dropped is not gone at all. A reload says goodbye and returns under the
 * same name well inside the short time.
 *
 * Nothing here is waited for. A window not yet known to be gone is answered as
 * there, and whoever asked asks again later.
 */

/** A reload is back within a second or two of its goodbye. */
export const WINDOW_GRACE_MS = 10_000

/** A window on another computer retries every fifteen seconds, and one that sleeps comes back much later. */
export const WINDOW_UNHEARD_MS = 10 * 60_000

interface Held {
  /** The page load that goes by the name: a second living one is a copy. */
  page: string
  readonly links: Set<AbortSignal>
  /** When it said goodbye, until it is back. */
  left?: number
}

export class DeskWindows {
  readonly #held = new Map<string, Held>()
  /** Who was told that a window is gone, and has what it kept. */
  readonly #heirs = new Map<string, string>()
  readonly #since = Date.now()

  constructor(private readonly grace = WINDOW_GRACE_MS, private readonly unheard = WINDOW_UNHEARD_MS) {}

  /** A page says which window it is. False where another living page has that name: this one has to take its own. */
  here(window: string, page: string, connection: AbortSignal | undefined): boolean {
    let held = this.#held.get(window)
    if (held && held.page !== page && held.links.size > 0 && held.left === undefined) return false
    if (!held || held.page !== page) this.#held.set(window, held = { page, links: new Set() })
    delete held.left
    if (!connection || connection.aborted) return true
    const { links } = held
    links.add(connection)
    connection.addEventListener('abort', () => { links.delete(connection) }, { once: true })
    return true
  }

  /** The window is closing, or reloading: which of the two shows in whether it comes back. */
  leaving(window: string, page: string): void {
    const held = this.#held.get(window)
    if (held && held.page !== page) return
    if (held) held.left = Date.now()
    else this.#held.set(window, { page, links: new Set(), left: Date.now() })
  }

  #gone(window: string): boolean {
    const held = this.#held.get(window)
    if (!held) return Date.now() >= this.#since + this.unheard
    return held.left !== undefined && Date.now() >= held.left + this.grace
  }

  /** Which of `windows` are gone for good, as far as is known now. Each is told to one asker, so that two do not take up the same. */
  gone(asker: string, windows: readonly string[]): string[] {
    return windows.filter(window => {
      const heir = this.#heirs.get(window)
      if (window === asker || !this.#gone(window) || heir !== undefined && heir !== asker && !this.#gone(heir)) return false
      this.#heirs.set(window, asker)
      return true
    })
  }
}
