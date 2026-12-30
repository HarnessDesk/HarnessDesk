const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
  : typeof value === 'object' && value !== null ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted((value as Record<string, unknown>)[key])]))
  : value

/** What a box holds as text: the same for the same content, in whatever order it was put together. */
export const unsentText = (draft: object): string => JSON.stringify(sorted(draft))

/** A short print of that text, by which a window names what it last knew the desk to hold. */
export const unsentPrint = (text: string): string => {
  let sum = 0
  for (let at = 0; at < text.length; at += 1) sum = (Math.imul(sum, 31) + text.charCodeAt(at)) | 0
  return `${text.length}:${sum}`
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
