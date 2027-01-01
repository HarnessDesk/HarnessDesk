/**
 * Find in a conversation.
 *
 * The match list comes from the rendered text, so what the bar counts is what
 * the reader can see. The one thing the DOM cannot say is what a fold is
 * hiding — a collapsed step, a tool's output — because a closed fold is not
 * mounted at all. So the folds ask what they would draw instead
 * (`lib/item-words.ts`): while the bar holds a query, a fold with a match in it
 * opens, and its text joins the DOM the next walk reads. Closing the bar puts every fold back the way the reader
 * left it, since the forced state is derived, never stored.
 */
import { createContext } from 'react'

/** The event ⌘F raises; the conversation the keyboard is in answers it. */
export const FIND_EVENT = 'harnessdesk:find'

/**
 * A search hit asking the conversation it opens to look for the words that
 * found it. Held until that conversation is on screen, since opening is
 * asynchronous and the request can come first; one request, taken once.
 */
export interface FindRequest { readonly key: string; readonly query: string; readonly pane?: string }
let pending: FindRequest | null = null

export const askFindIn = (key: string, query: string, pane?: string): void => {
  pending = { key, query, pane }
  window.dispatchEvent(new CustomEvent(FIND_EVENT, { detail: pending }))
}

export const takeFindFor = (key: string | null): string | null => {
  return key ? takeFindRequestFor([key], key)?.query ?? null : null
}

/** Keep the native destination while the pane follows its logical conversation. */
export const takeFindRequestFor = (keys: readonly string[], pane: string | null): FindRequest | null => {
  if (!pending || (pending.pane && pending.pane !== pane) || !keys.includes(pending.key)) return null
  const request = pending
  pending = null
  return request
}

/** What the bar is looking for; empty when it is shut or blank. */
export const FindQueryContext = createContext('')

/** Whether the item being drawn holds a match, so its own folds open. */
export const FindRevealContext = createContext(false)

export const textMatches = (text: string, query: string): boolean =>
  query !== '' && text.toLowerCase().includes(query.toLowerCase())

const HIDDEN = '[hidden], [inert], [aria-hidden="true"], [data-find-skip], script, style, template'

/** Pieces that are one text to a reader, however colours and marks have cut it: a block of code, and a line of a change. */
const ONE_TEXT = 'pre > code, [data-find-text]'

/**
 * The texts under `root`, in reading order. Each is one text, a match lies
 * within one, and a turn out of sight is counted by the same rule
 * (`lib/turn-words.ts`). Most are a single node. Nodes side by side in one
 * element are one text too ("Exit code " and its number), and so are the
 * pieces of coloured code: `const total` is found in it as it is in plain, and
 * a turn's count does not change when its code gets its colours.
 */
const eachText = (root: Element, read: (pieces: readonly Text[]) => void): void => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let whole: Element | null = null
  let pieces: Text[] = []
  const close = (): void => {
    const found = pieces
    pieces = []
    if (found.length > 0) read(found)
  }
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (!(whole ? whole.contains(node) : pieces.length > 0 && node.previousSibling === pieces.at(-1))) {
      close()
      whole = node.parentElement?.closest(ONE_TEXT) ?? null
    }
    pieces.push(node)
  }
  close()
}

const isHidden = (pieces: readonly Text[]): boolean => Boolean(pieces[0]!.parentElement?.closest(HIDDEN))

/** Every text under `root` a find reads, as it reads it. */
export const textsOf = (root: Element): string[] => {
  const texts: string[] = []
  eachText(root, pieces => { if (!isHidden(pieces)) texts.push(pieces.map(piece => piece.data).join('')) })
  return texts
}

/** Every occurrence of `query` in the text under `root`, in reading order. */
export const findRanges = (root: Element, query: string): Range[] => {
  if (query === '') return []
  const needle = query.toLowerCase()
  const ranges: Range[] = []
  eachText(root, pieces => {
    const text = pieces.length === 1 ? pieces[0]!.data : pieces.map(piece => piece.data).join('')
    if (!text.toLowerCase().includes(needle) || isHidden(pieces)) return
    const point = pieces.length === 1 ? visibleCopyOf(pieces[0]!) ?? ((offset: number): [Node, number] => [pieces[0]!, offset])
      : (offset: number, end: boolean) => pointIn(pieces, offset, end)
    matchesIn(text, needle, (start, end) => {
      const range = document.createRange()
      range.setStart(...point(start, false))
      range.setEnd(...point(end, true))
      ranges.push(range)
    })
  })
  return ranges
}

/** Where a lower-cased word stands in a text, in the text's own letters. */
const matchesIn = (text: string, needle: string, each: (start: number, end: number) => void): void => {
  const lower = text.toLowerCase()
  if (!lower.includes(needle)) return
  // Lowercasing can expand a source character (İ becomes i + a combining
  // dot). Search the whole lowercase string to preserve contextual casing,
  // but paint each match against the original UTF-16 character boundaries.
  const offsets: { start: number; end: number }[] = []
  if (lower.length !== text.length) {
    let source = 0
    for (const character of text) {
      const end = source + character.length
      for (let unit = 0; unit < character.toLowerCase().length; unit++) offsets.push({ start: source, end })
      source = end
    }
  }
  for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, at + needle.length)) {
    each(offsets[at]?.start ?? at, offsets[at + needle.length - 1]?.end ?? at + needle.length)
  }
}

/** A place in a text that several nodes spell. An end on a seam stays in the piece before it, a start begins the next. */
const pointIn = (pieces: readonly Text[], offset: number, end: boolean): [Node, number] => {
  let left = offset
  for (const [index, piece] of pieces.entries()) {
    if (left < piece.length || (left === piece.length && (end || index === pieces.length - 1))) return [piece, left]
    left -= piece.length
  }
  const last = pieces.at(-1)!
  return [last, last.length]
}

/**
 * A middle-truncated path is read from its whole `.sr-only` copy, but drawn
 * as an `aria-hidden` head and tail (`MiddleTruncate`). A match found in the
 * copy is painted on those visible parts, which together spell the same
 * string, or the highlight lands in a clipped span nobody sees (#2551).
 * Answers a mapper from an offset in the copy to a point in the drawn parts.
 */
const visibleCopyOf = (node: Node): ((offset: number, end: boolean) => [Node, number]) | null => {
  const copy = node.parentElement
  const truncate = copy?.parentElement
  if (!copy || !truncate?.matches('[data-slot="middle-truncate"]') || !copy.classList.contains('sr-only')) return null
  const drawn = [...truncate.querySelectorAll(':scope > [data-part="head"], :scope > [data-part="tail"]')]
    .map(part => part.firstChild).filter((text): text is Text => text?.nodeType === Node.TEXT_NODE)
  if (drawn.reduce((length, text) => length + text.length, 0) !== (node.nodeValue ?? '').length) return null
  return (offset, end) => pointIn(drawn, offset, end)
}
