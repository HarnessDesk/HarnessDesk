import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

import { FindBar } from '../design'
import { escapeSurface } from '../lib/overlays'
import { FIND_EVENT, findRanges, takeFindRequestFor, type FindRequest } from '../lib/transcript-find'

interface FindState {
  readonly query: string
  /** Zero-based position of the current match. */
  readonly index: number
  readonly total: number
}

interface HighlightRegistry {
  set(name: string, highlight: unknown): void
  delete(name: string): void
}

const registry = (): HighlightRegistry | null => {
  const found = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights
  return found && typeof (globalThis as { Highlight?: unknown }).Highlight === 'function' ? found : null
}

/** Each mounted find owns its ranges; the CSS names paint their union. */
const owners = new Map<object, { readonly ranges: readonly Range[]; readonly index: number }>()

const paint = (owner: object, ranges: readonly Range[], index: number): void => {
  if (ranges.length) owners.set(owner, { ranges, index })
  else owners.delete(owner)
  const highlights = registry()
  if (!highlights) return
  const all = [...owners.values()].flatMap(one => one.ranges)
  const current = [...owners.values()].flatMap(one => one.ranges[one.index] ? [one.ranges[one.index]!] : [])
  const Highlight = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight
  if (all.length) highlights.set('hd-find', new Highlight(...all))
  else highlights.delete('hd-find')
  if (current.length) highlights.set('hd-find-active', new Highlight(...current))
  else highlights.delete('hd-find-active')
}

/**
 * A message the reader was just taken to, painted the way the current find
 * match is and let go of after a moment. It owns its own entry beside any
 * open find, so neither repaint disturbs the other.
 */
const FLASH_MS = 1600
const flashes = new Map<object, ReturnType<typeof setTimeout>>()
export const flashHighlight = (element: Element, owner: object): void => {
  clearTimeout(flashes.get(owner))
  const range = document.createRange()
  range.selectNodeContents(element)
  paint(owner, [range], 0)
  flashes.set(owner, setTimeout(() => { flashes.delete(owner); paint(owner, [], 0) }, FLASH_MS))
}

/** Lets go of a message's highlight at once, as a conversation closing does. */
export const clearFlash = (owner: object): void => {
  clearTimeout(flashes.get(owner))
  flashes.delete(owner)
  paint(owner, [], 0)
}

/** What the reader had selected inside the transcript, as a starting query. */
const selectedWords = (within: Element | null): string => {
  const selection = document.getSelection()
  if (!within || !selection || selection.isCollapsed || !selection.anchorNode || !within.contains(selection.anchorNode)) return ''
  const text = selection.toString().trim()
  return text.length > 0 && text.length <= 200 && !text.includes('\n') ? text : ''
}

/**
 * Find in a conversation: the state, the highlight and the bar.
 *
 * The match list is read from the rendered transcript, re-read whenever it
 * changes (a streamed token, a fold opening), and the folds are told the query
 * through `query` so one holding a match is open to be read. Moving to a match
 * is the only thing that scrolls.
 */
export const useTranscriptFind = ({ content, scroll, sessionKey, segmentKeys, active, release }: {
  /** The element whose text is searched. */
  readonly content: RefObject<HTMLElement | null>
  /** The scroller that carries it. */
  readonly scroll: RefObject<HTMLElement | null>
  /** This conversation, which a search hit may ask to look for its words. */
  readonly sessionKey: string | null
  readonly segmentKeys?: readonly string[]
  /** Whether this conversation is the one the keyboard is in. */
  readonly active: () => boolean
  /** Stops the transcript following its end, so the match stays put. */
  readonly release: () => void
}) => {
  const [find, setFind] = useState<FindState | null>(null)
  const [destination, setDestination] = useState<string | null>(null)
  // A stable dependency even when a fresh lineage object arrives on each read.
  const keys = JSON.stringify(segmentKeys ?? (sessionKey ? [sessionKey] : []))
  const box = useRef<HTMLInputElement>(null)
  const owner = useRef({}).current
  const ranges = useRef<readonly Range[]>([])
  const state = useRef(find)
  state.current = find
  const [focusTick, setFocusTick] = useState(0)
  // A match to scroll to once there is one: a search hit opens the
  // conversation before its transcript has finished loading.
  const owed = useRef(false)
  const owedSegment = useRef<string | null>(null)
  const open = find !== null
  const query = find?.query ?? ''

  const reveal = useCallback((range: Range | undefined) => {
    const target = range?.startContainer.parentElement
    if (!range || !target) return
    release()
    const stage = target.closest<HTMLElement>('[data-diagram-stage]')
    const transcript = scroll.current
    if (!stage || !transcript || typeof range.getBoundingClientRect !== 'function') {
      target.scrollIntoView?.({ block: 'center' })
      return
    }
    const center = (rect: DOMRect) => rect.top + rect.height / 2
    const firstLine = () => range.getClientRects()[0] ?? range.getBoundingClientRect()
    stage.scrollTop += center(firstLine()) - center(stage.getBoundingClientRect())
    const line = firstLine()
    const viewport = transcript.getBoundingClientRect()
    if (line.top < viewport.top || line.bottom > viewport.bottom) {
      transcript.scrollTop += center(line) - center(viewport)
    }
  }, [release, scroll])

  // Re-read the transcript: what matches now, keeping the current match where
  // it can be kept.
  const refresh = useCallback((moveTo?: number) => {
    const current = state.current
    const root = content.current
    const found = current && root ? findRanges(root, current.query) : []
    ranges.current = found
    const destinationIndex = owedSegment.current === null ? -1 : found.findIndex(range =>
      range.startContainer.parentElement?.closest('[data-conversation-segment]')?.getAttribute('data-conversation-segment') === owedSegment.current)
    const index = destinationIndex >= 0 ? destinationIndex : found.length === 0 ? 0 : Math.min(moveTo ?? current?.index ?? 0, found.length - 1)
    paint(owner, found, index)
    if (found.length > 0 && (moveTo !== undefined || owed.current) && (owedSegment.current === null || destinationIndex >= 0)) {
      owed.current = false
      owedSegment.current = null
      reveal(found[index])
    }
    setFind(was => was && (was.total !== found.length || was.index !== index) ? { ...was, total: found.length, index } : was)
  }, [content, reveal, owner])

  // After the commit that opened the folds, so their text is there to read.
  useLayoutEffect(() => {
    if (!open) { ranges.current = []; paint(owner, [], 0); return }
    refresh(0)
  }, [open, query, destination, refresh, owner])

  useEffect(() => {
    const root = content.current
    if (!open || !root || typeof MutationObserver === 'undefined') return
    let frame = 0
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => refresh())
    })
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [open, content, refresh])

  useEffect(() => () => paint(owner, [], 0), [owner])

  useEffect(() => {
    const accepts: string[] = JSON.parse(keys)
    const onFind = (event: Event): void => {
      const asked = (event as CustomEvent<FindRequest | null>).detail
      if (asked?.key) {
        if ((asked.pane && asked.pane !== sessionKey) || !accepts.includes(asked.key)) return
        takeFindRequestFor(accepts, sessionKey)
        owed.current = true
        owedSegment.current = asked.key === sessionKey ? null : asked.key
        setDestination(owedSegment.current)
        setFind({ query: asked.query ?? '', index: 0, total: 0 })
        return
      }
      if (!active()) return
      owedSegment.current = null
      const starting = selectedWords(scroll.current)
      setFind(was => was ? (starting ? { query: starting, index: 0, total: 0 } : was) : { query: starting, index: 0, total: 0 })
      setFocusTick(tick => tick + 1)
    }
    window.addEventListener(FIND_EVENT, onFind)
    return () => window.removeEventListener(FIND_EVENT, onFind)
  }, [active, scroll, sessionKey, keys])

  // The request that came before this conversation was on screen.
  useEffect(() => {
    owed.current = false
    owedSegment.current = null
    setDestination(null)
    setFind(null)
  }, [sessionKey])

  useEffect(() => {
    const request = takeFindRequestFor(JSON.parse(keys), sessionKey)
    if (!request) return
    owed.current = true
    owedSegment.current = request.key === sessionKey ? null : request.key
    setDestination(owedSegment.current)
    setFind({ query: request.query, index: 0, total: 0 })
  }, [sessionKey, keys])

  useEffect(() => {
    if (focusTick === 0) return
    box.current?.focus()
    box.current?.select()
  }, [focusTick])

  const close = useCallback(() => { owed.current = false; owedSegment.current = null; setDestination(null); setFind(null) }, [])
  // Escape closes the bar wherever the focus is in the window — on its arrows,
  // in the transcript, on the page — not only in its field. Menus and dialogs
  // still take the key first (`lib/overlays.ts`), and a bar on a page that is
  // out of sight passes it on.
  useEffect(() => {
    if (!open) return
    return escapeSurface(() => {
      const field = box.current
      if (!field?.isConnected || field.closest('[inert], [hidden], [data-hidden]')) return false
      close()
      return true
    })
  }, [open, close])

  const step = useCallback((delta: 1 | -1) => {
    const total = ranges.current.length
    if (total === 0) return
    refresh((((state.current?.index ?? 0) + delta) % total + total) % total)
  }, [refresh])

  const bar = find && (
    <FindBar
      label="Find in conversation"
      inputRef={box}
      query={find.query}
      onQueryChange={query => { owedSegment.current = null; setFind({ query, index: 0, total: 0 }) }}
      position={find.index + 1}
      total={find.total}
      onStep={forward => step(forward ? 1 : -1)}
      onClose={close}
    />
  )

  return { query, bar, destination }
}
