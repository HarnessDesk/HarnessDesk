/**
 * Find in a conversation.
 *
 * The match list comes from the rendered text, so what the bar counts is what
 * the reader can see. The one thing the DOM cannot say is what a fold is
 * hiding — a collapsed step, a tool's output — because a closed fold is not
 * mounted at all. So the folds ask the item model instead: while the bar holds
 * a query, a fold whose items contain it opens, and its text joins the DOM
 * the next walk reads. Closing the bar puts every fold back the way the reader
 * left it, since the forced state is derived, never stored.
 */
import { createContext, useContext } from 'react'
import type { AgentItem } from '@harnessdesk/protocol'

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

/** Keys that carry bookkeeping rather than words a reader sees. */
const NOT_WORDS = new Set(['id', 'type', 'status', 'source', 'exitCode', 'processId', 'lastEventId', 'contentKey'])

/** Text and JSON primitive values an item can put on screen, folded or not. */
export const itemSearchText = (item: AgentItem): string => {
  const parts: string[] = []
  const walk = (value: unknown, depth: number): void => {
    if (depth > 8 || value === undefined) return
    if (value === null || typeof value === 'number' || typeof value === 'boolean') {
      parts.push(JSON.stringify(value))
      return
    }
    if (typeof value === 'string') {
      // An inlined image is bytes, not text.
      if (!value.startsWith('data:')) parts.push(value)
      return
    }
    if (typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const entry of value) walk(entry, depth + 1)
      return
    }
    for (const [key, entry] of Object.entries(value)) {
      if (!NOT_WORDS.has(key)) walk(entry, depth + 1)
    }
  }
  walk(item, 0)
  return parts.join('\n')
}

export const textMatches = (text: string, query: string): boolean =>
  query !== '' && text.toLowerCase().includes(query.toLowerCase())

export const itemsMatch = (items: readonly AgentItem[], query: string): boolean =>
  query !== '' && items.some(item => textMatches(itemSearchText(item), query))

/** True for the fold that holds the current query. */
export const useFindReveal = (items: readonly AgentItem[]): boolean => {
  const query = useContext(FindQueryContext)
  return itemsMatch(items, query)
}

const HIDDEN = '[hidden], [inert], [aria-hidden="true"], [data-find-skip], script, style, template'

/** Every occurrence of `query` in the text under `root`, in reading order. */
export const findRanges = (root: Element, query: string): Range[] => {
  if (query === '') return []
  const needle = query.toLowerCase()
  const ranges: Range[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue ?? ''
    if (!text.toLowerCase().includes(needle)) continue
    if (node.parentElement?.closest(HIDDEN)) continue
    const lower = text.toLowerCase()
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
      const range = document.createRange()
      range.setStart(node, offsets[at]?.start ?? at)
      range.setEnd(node, offsets[at + needle.length - 1]?.end ?? at + needle.length)
      ranges.push(range)
    }
  }
  return ranges
}
