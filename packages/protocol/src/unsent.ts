const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
  : typeof value === 'object' && value !== null ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted((value as Record<string, unknown>)[key])]))
  : value

/** What a box holds as text: the same for the same content, in whatever order it was put together. */
export const unsentText = (draft: object): string => JSON.stringify(sorted(draft))

/**
 * A short print of that text, by which a window names what it last knew the desk to hold. It is all the desk goes by
 * before it writes over a draft, so it is two sums: one alone reads the same for words as near as `Aa` and `BB`.
 */
export const unsentPrint = (text: string): string => {
  let one = 0xdeadbeef, two = 0x41c6ce57
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at)
    one = Math.imul(one ^ code, 2_654_435_761)
    two = Math.imul(two ^ code, 1_597_334_677)
  }
  one = Math.imul(one ^ (one >>> 16), 2_246_822_507) ^ Math.imul(two ^ (two >>> 13), 3_266_489_909)
  two = Math.imul(two ^ (two >>> 16), 2_246_822_507) ^ Math.imul(one ^ (one >>> 13), 3_266_489_909)
  return `${text.length}:${(one >>> 0).toString(36)}.${(two >>> 0).toString(36)}`
}

/**
 * What one message box holds and has not sent. A window's own storage goes with the window, so the desk keeps it over
 * a quit. The desk reads nothing in it: it is what a window wrote, and only a window gets it back.
 */
export interface UnsentMessage {
  /** Which box, by the window's own name for it: a conversation, a project's New session, the Lead, a Team, New Team. */
  readonly key: string
  readonly draft: Readonly<Record<string, unknown>>
}
