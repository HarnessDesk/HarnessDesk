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
import { findTodos, planOf } from './todos'
import { readToolResult } from './tool-result'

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
  if (item.type === 'toolCall') parts.push(...toolCallDrawnText(item.args, item.result ?? []))
  return parts.join('\n')
}

/**
 * What an opened tool row draws as structure rather than values (#2551): its
 * arguments' names and nested JSON, and a structured result's JSON, keys and
 * all. Inside a tool's own payload no key is bookkeeping — `id` or `status`
 * there is whatever the tool said, and the row prints it.
 */
const toolCallDrawnText = (args: unknown, result: readonly { readonly type: string; readonly value?: unknown }[]): string[] => {
  const drawn: string[] = []
  if (typeof args === 'object' && args !== null && !Array.isArray(args) && planOf(args) === null) {
    for (const [key, value] of Object.entries(args)) {
      drawn.push(key)
      drawn.push(typeof value === 'string' ? value : JSON.stringify(value, null, 1) ?? '')
    }
  }
  for (const part of result) {
    if (part.type !== 'json' || typeof part.value !== 'object' || part.value === null) continue
    if (readToolResult(part.value).kind === 'json' && !findTodos(part.value)) drawn.push(JSON.stringify(part.value, null, 2))
  }
  return drawn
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
    const visible = visibleCopyOf(node)
    for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, at + needle.length)) {
      const range = document.createRange()
      const start = offsets[at]?.start ?? at, end = offsets[at + needle.length - 1]?.end ?? at + needle.length
      if (visible) {
        range.setStart(...visible(start, false))
        range.setEnd(...visible(end, true))
      } else {
        range.setStart(node, start)
        range.setEnd(node, end)
      }
      ranges.push(range)
    }
  }
  return ranges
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
  return (offset, end) => {
    let left = offset
    for (const [index, text] of drawn.entries()) {
      // An end exactly at a part's edge stays in that part; a start there begins the next one.
      if (left < text.length || (left === text.length && (end || index === drawn.length - 1))) return [text, left]
      left -= text.length
    }
    const last = drawn.at(-1)!
    return [last, last.length]
  }
}
