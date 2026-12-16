/**
 * The conversations a window has been in, most recent first, and the walk back
 * through them that Control-Tab makes.
 *
 * The sidebar's order is a place; this is a history. ⌥↑ and ⌥↓ walk the list,
 * ⌘1–9 reach its top nine, and neither goes back to "the one I was just in"
 * when the two sit far apart. The list here is kept in memory for one window
 * and is never saved: it is what this window did, not a preference.
 *
 * A walk is a frozen copy of the history taken when Control-Tab is first
 * pressed. Each Tab opens the conversation it lands on, which changes the
 * active conversation; the walk must not feed that back into the history, or
 * the second Tab would step through a list the first one reordered. Only when
 * Control is let go does the one you stopped on become the most recent.
 */

/** How many conversations are remembered. */
export const RECENT_CAP = 20

/** `key` becomes the most recent; an earlier mention of it is dropped. */
export const recordRecent = (recent: readonly string[], key: string): readonly string[] =>
  [key, ...recent.filter(one => one !== key)].slice(0, RECENT_CAP)

/** What is left of the history once the conversations that are gone are dropped. */
export const liveRecent = (recent: readonly string[], exists: (key: string) => boolean): readonly string[] =>
  recent.filter(exists)

export interface RecentWalk {
  /** The history when the walk began, the open conversation first. */
  readonly stops: readonly string[]
  /** Where in `stops` the walk is standing; 0 is where it began, -1 before the first stop. */
  readonly at: number
}

/**
 * The start of a walk, or null when there is nowhere to go. The open
 * conversation always leads, whether or not the history has caught up with it.
 *
 * `resolve` gives the key a conversation is open by now. One that changed agents
 * was recorded under each agent's key, and is still one stop.
 */
export const beginWalk = (
  recent: readonly string[],
  active: string | null,
  exists: (key: string) => boolean,
  resolve: (key: string) => string = key => key,
): RecentWalk | null => {
  const open = active === null ? null : resolve(active)
  const live = liveRecent([...new Set(recent.map(resolve))], exists).filter(key => key !== open)
  // No open conversation (a Team, a page): the walk starts before the first
  // stop, so the first Tab lands on the most recent one rather than skipping it.
  if (open === null) return live.length === 0 ? null : { stops: live, at: -1 }
  return live.length === 0 ? null : { stops: [open, ...live], at: 0 }
}

/**
 * One Tab: `1` goes further back, `-1` (with Shift) forward, wrapping at
 * either end. The key is the conversation to open.
 */
export const stepWalk = (walk: RecentWalk, delta: 1 | -1): { readonly walk: RecentWalk; readonly key: string } => {
  const count = walk.stops.length
  const at = walk.at === -1 && delta === -1 ? count - 1 : (walk.at + delta + count) % count
  return { walk: { stops: walk.stops, at }, key: walk.stops[at]! }
}
