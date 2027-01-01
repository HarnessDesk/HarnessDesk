import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

import type { Turn } from '@harnessdesk/protocol'

import { FindBar } from '../design'
import { escapeSurface } from '../lib/overlays'
import { knownTurnFiles } from '../lib/turn-files'
import { countInTurn, forgetTurnWords, readsAsBefore, type TurnFacts } from '../lib/turn-words'
import { FIND_EVENT, findRanges, takeFindRequestFor, type FindRequest } from '../lib/transcript-find'
import type { ConversationHistoryHandle } from '../lib/use-conversation-history'

interface FindState {
  readonly query: string
  /** Zero-based position of the current match. */
  readonly index: number
  /** Null until every turn has been read. */
  readonly total: number | null
}

/** One part of the transcript, a turn or what stands between two, with its matches. */
interface Part {
  /** The turn's id; anything else is known by its element. */
  readonly key: string | Element
  /** The matches on screen, or null for a turn that rests: see `lib/use-conversation-history.ts`. */
  readonly ranges: readonly Range[] | null
  /** Null for a turn that has not been read yet. */
  readonly count: number | null
  /** The desk or git has told of something since it was counted: it is read again, and its count stands until then. */
  readonly stale?: boolean
}

/** What a turn counted for a query, and what it was read with. */
interface Counted {
  readonly query: string
  readonly count: number
  readonly facts: TurnFacts
  readonly files: object
}

const NO_TURNS: readonly Turn[] = []

/** How long reading turns may hold the window before a key or a click gets in. */
const READ_SLICE_MS = 24
/** And how long going from match to match may, which draws the turns it goes to. */
const WALK_SLICE_MS = 8
/** The count comes first where it takes no longer than this. In a longer chat the first match is gone to meanwhile. */
const COUNT_FIRST_MS = 250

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
  const Highlight = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => Set<Range> }).Highlight
  // A call takes only so many arguments, and a common word can have more places than that.
  const every = new Highlight(...all.slice(0, 1_000))
  for (const range of all.slice(1_000)) every.add(range)
  if (all.length) highlights.set('hd-find', every)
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
 * What is on screen is read from the rendered transcript, re-read whenever it
 * changes (a streamed token, a fold opening), and the folds are told the query
 * through `query` so one holding a match is open to be read. Moving to a match
 * is the only thing that scrolls.
 *
 * Most of a long chat rests out of sight or is not drawn, and is counted from
 * the turns themselves, so the count comes at once however long the chat is.
 * It is the page's own count: `lib/turn-words.ts` reads what the page draws
 * from. Going to a match in such a turn wakes it, and from then on the turn
 * counts what it shows.
 */
export const useTranscriptFind = ({ content, scroll, sessionKey, segmentKeys, turns = NO_TURNS, facts, history, active, release }: {
  /** The element whose text is searched. */
  readonly content: RefObject<HTMLElement | null>
  /** The scroller that carries it. */
  readonly scroll: RefObject<HTMLElement | null>
  /** This conversation, which a search hit may ask to look for its words. */
  readonly sessionKey: string | null
  readonly segmentKeys?: readonly string[]
  /** The conversation's turns and what wakes them, where some of them can rest. */
  readonly turns?: readonly Turn[]
  readonly facts?: TurnFacts | null
  readonly history?: RefObject<ConversationHistoryHandle | null>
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
  const state = useRef(find)
  state.current = find
  const chat = useRef(turns)
  chat.current = turns
  const reads = useRef(facts)
  reads.current = facts
  const [focusTick, setFocusTick] = useState(0)
  // A match to scroll to once there is one: a search hit opens the
  // conversation before its transcript has finished loading.
  const owed = useRef(false)
  const owedSegment = useRef<string | null>(null)
  const open = find !== null
  // A chat can be opened by a search hit before its turns have come: with them there is something to read.
  const filled = turns.length > 0
  const query = find?.query ?? ''

  const reveal = useCallback((range: Range | undefined) => {
    const target = range?.startContainer.parentElement
    if (!range || !target) return
    release()
    const stage = target.closest<HTMLElement>('[data-diagram-stage]')
    const codeScroller = target.closest<HTMLElement>('code[data-long-code]')?.parentElement
    const transcript = scroll.current
    if ((!stage && !codeScroller) || !transcript || typeof range.getBoundingClientRect !== 'function') {
      target.scrollIntoView?.({ block: 'center' })
      return
    }
    const center = (rect: DOMRect) => rect.top + rect.height / 2
    const firstLine = () => range.getClientRects()[0] ?? range.getBoundingClientRect()
    if (stage) stage.scrollTop += center(firstLine()) - center(stage.getBoundingClientRect())
    const line = firstLine()
    // A long block's text node can cover pages of lines. Reveal the range
    // itself, including a match beyond the code plate's horizontal edge.
    if (codeScroller) {
      const bounds = codeScroller.getBoundingClientRect()
      if (line.left < bounds.left || line.right > bounds.right) {
        codeScroller.scrollLeft += line.left + line.width / 2 - (bounds.left + bounds.width / 2)
      }
    }
    const viewport = transcript.getBoundingClientRect()
    if (line.top < viewport.top || line.bottom > viewport.bottom) {
      transcript.scrollTop += center(line) - center(viewport)
    }
  }, [release, scroll])

  /** The current match: which part holds it, and which of that part's matches it is. */
  const place = useRef<{ readonly key: string | Element; readonly at: number } | null>(null)
  const shown = useRef(new WeakMap<Element, { readonly query: string; readonly ranges: readonly Range[] }>())
  const counted = useRef(new WeakMap<Turn, Counted>())
  const countOf = useCallback((turn: Turn, query: string, count: number): void => {
    if (reads.current) counted.current.set(turn, { query, count, facts: reads.current, files: knownTurnFiles(turn) })
  }, [])
  const observer = useRef<MutationObserver | null>(null)
  /** Whatever changed is read again, and nothing else: a common word has thousands of places. */
  const changed = useCallback((records: readonly MutationRecord[]) => {
    for (const { target } of records) {
      for (let node: Node | null = target; node && node !== content.current; node = node.parentNode) {
        if (node instanceof Element) shown.current.delete(node)
      }
    }
  }, [content])

  /** The transcript from top to bottom. */
  const parts = useCallback((query: string): readonly Part[] => {
    const root = content.current
    if (!root || query === '') return []
    changed(observer.current?.takeRecords() ?? [])
    const byId = new Map(chat.current.map((turn, index) => [turn.id as string, index]))
    const found: Part[] = []
    const onScreen = (element: Element): void => {
      const id = element.getAttribute('data-turn')
      const known = shown.current.get(element)
      const ranges = known?.query === query ? known.ranges : findRanges(element, query)
      shown.current.set(element, { query, ranges })
      const turn = id === null ? undefined : chat.current[byId.get(id) ?? -1]
      if (turn) countOf(turn, query, ranges.length)
      found.push({ key: id ?? element, ranges, count: ranges.length })
    }
    const resting = (turn: Turn | undefined): void => {
      if (!turn) return
      const known = counted.current.get(turn)
      if (known?.query !== query) found.push({ key: turn.id, ranges: null, count: reads.current ? null : 0 })
      else found.push({ key: turn.id, ranges: null, count: known.count, stale: !reads.current || !readsAsBefore(turn, reads.current, known) })
    }
    const read = (element: Element): void => {
      const { turnsFrom, turnsCount, turnsBlock, turnResting, turn } = (element as HTMLElement).dataset
      if (turnsFrom !== undefined) {
        const first = byId.get(turnsFrom)
        if (first !== undefined) chat.current.slice(first, first + Number(turnsCount)).forEach(resting)
      } else if (turnsBlock !== undefined) for (const child of element.children) read(child)
      else if (turnResting !== undefined) resting(chat.current[byId.get(turn ?? '') ?? -1])
      else onScreen(element)
    }
    for (const element of root.children) {
      if (element.getAttribute('data-slot') === 'page') for (const part of element.children) read(part)
      else onScreen(element)
    }
    return found
  }, [changed, content, countOf])

  /** The search for a match to go to: where it stands, which way it goes, how many parts it has passed, the turn it woke last, and whether one it woke had none after all. */
  const walk = useRef<{ key: string | Element; readonly direction: 1 | -1; passed: number; woke?: string; misled?: boolean } | null>(null)

  const settle = useCallback((all: readonly Part[]) => {
    const query = state.current?.query ?? ''
    let index = 0, before = 0, painted = -1
    const ranges: Range[] = []
    const kept = all.find(part => part.key === place.current?.key)
    for (const part of all) {
      if (part === kept && place.current && (part.count ?? 0) > 0) {
        const at = Math.min(place.current.at, part.count! - 1)
        index = before + at
        if (part.ranges) painted = ranges.length + at
      }
      before += part.count ?? 0
      for (const range of part.ranges ?? []) ranges.push(range)
    }
    paint(owner, ranges, painted)
    // Once a count was not borne out, the bar says that it is looking, until it has found one or been everywhere.
    const total = walk.current?.misled || all.some(part => part.count === null) ? null : before
    setFind(was => was && was.query === query && (was.total !== total || was.index !== index) ? { ...was, total, index } : was)
  }, [owner])

  const reading = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const walking = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const goTo = useRef<(from: number, direction: 1 | -1, later?: boolean) => void>(() => {})
  /** Set while the first match is still to be gone to. */
  const seekFirst = useRef(false)
  const sought = useRef(0)
  /**
   * Reads the transcript again and keeps the current match where it can be
   * kept, or goes to the first one. Turns that rest are read a slice at a
   * time, from the top, so the first match is on screen before the last turn
   * has been counted.
   */
  const refresh = useCallback((first = false) => {
    const query = state.current?.query ?? ''
    if (first) { seekFirst.current = true; sought.current = performance.now(); place.current = null; walk.current = null; clearTimeout(walking.current) }
    const all = parts(query)
    if ((seekFirst.current || owed.current) && !walk.current) {
      const segment = owedSegment.current
      const inSegment = (part: Part) => part.ranges?.findIndex(range =>
        range.startContainer.parentElement?.closest('[data-conversation-segment]')?.getAttribute('data-conversation-segment') === segment) ?? -1
      const to = segment === null
        ? all.findIndex(part => part.count === null || part.count > 0)
        : all.findIndex(part => inSegment(part) >= 0)
      const part = all[to]
      // With one asked for in an earlier segment, the first match stands in until that segment has arrived.
      const stand = segment !== null && to < 0 ? all.find(one => one.ranges && one.ranges.length > 0) : undefined
      if (stand && place.current === null) place.current = { key: stand.key, at: 0 }
      if (part?.ranges) {
        const at = segment === null ? 0 : inSegment(part)
        place.current = { key: part.key, at }
        seekFirst.current = owed.current = false
        owedSegment.current = null
        reveal(part.ranges[at])
      } else if (part && part.count !== null && (performance.now() - sought.current > COUNT_FIRST_MS || all.every(one => one.count !== null))) {
        // Waking a turn is drawing it, which a layout effect cannot ask for.
        goTo.current(to, 1, true)
        return
      } else if (!part && segment === null) seekFirst.current = false
    }
    settle(all)
    clearTimeout(reading.current)
    if (all.some(part => part.count === null || part.stale)) {
      reading.current = setTimeout(() => {
        const byId = new Map(chat.current.map(turn => [turn.id as string, turn]))
        const until = performance.now() + READ_SLICE_MS
        for (const part of all) {
          const turn = (part.count === null || part.stale) && typeof part.key === 'string' ? byId.get(part.key) : undefined
          if (!turn || !reads.current) continue
          const count = countInTurn(turn, query, reads.current)
          countOf(turn, query, count)
          if (performance.now() > until) break
        }
        refresh()
      }, 0)
    }
  }, [countOf, parts, reveal, settle])

  /**
   * Goes to the nearest match from a part on, waking its turn if it rests.
   *
   * The count and the page say the same, so the first turn it wakes has the
   * match. Where one has not after all (a picture that did not load is named in
   * its place, and only the screen knows), it goes on to the next, but a turn
   * at a time: each is drawn, and the window gets in between. It ends without a
   * match only when every part has been looked at.
   */
  const advance = useCallback((pressed = false) => {
    const query = state.current?.query ?? ''
    const until = performance.now() + WALK_SLICE_MS
    let all = parts(query)
    for (let now = walk.current; now; now = walk.current) {
      let at = all.findIndex(part => part.key === now.key)
      if (now.passed >= all.length || at < 0) { walk.current = null; break }
      let part = all[at]!
      if (part.count === null && typeof part.key === 'string') {
        const turn = chat.current.find(one => one.id === part.key)
        const count = turn && reads.current ? countInTurn(turn, query, reads.current) : 0
        if (turn) countOf(turn, query, count)
        part = { ...part, count }
      }
      if ((part.count ?? 0) > 0 && part.ranges === null && typeof part.key === 'string') {
        release()
        now.woke = part.key
        history?.current?.reveal(part.key)
        // Drawn with its folds open, a turn can take the slice by itself. A press goes there at once.
        if (!pressed && performance.now() > until) { walking.current = setTimeout(() => advance(), 0); return }
        all = parts(query)
        at = all.findIndex(one => one.key === part.key)
        part = all[at] ?? part
      }
      if (part.ranges && part.ranges.length > 0) {
        const index = now.direction === 1 ? 0 : part.ranges.length - 1
        place.current = { key: part.key, at: index }
        seekFirst.current = owed.current = false
        walk.current = null
        reveal(part.ranges[index])
        break
      }
      now.passed += 1
      if (now.woke === part.key) now.misled = true
      now.key = all[(at + now.direction + all.length) % all.length]!.key
      if (performance.now() > until) {
        walking.current = setTimeout(() => advance(), 0)
        settle(all)
        return
      }
    }
    seekFirst.current = false
    refresh()
  }, [countOf, history, parts, refresh, release, reveal, settle])
  goTo.current = (from, direction, later = false) => {
    const all = parts(state.current?.query ?? '')
    clearTimeout(walking.current)
    if (all.length === 0) return
    walk.current = { key: all[(from % all.length + all.length) % all.length]!.key, direction, passed: 0 }
    if (!later) { advance(true); return }
    walking.current = setTimeout(() => advance(), 0)
    settle(all)
  }

  // After the commit that opened the folds, so their text is there to read.
  useLayoutEffect(() => {
    if (!open) { place.current = null; seekFirst.current = false; walk.current = null; clearTimeout(reading.current); clearTimeout(walking.current); forgetTurnWords(); paint(owner, [], 0); return }
    refresh(true)
  }, [open, query, destination, filled, refresh, owner])

  // Another folder or another set of names: what was counted is read again, and the reader stays where they are.
  useLayoutEffect(() => { if (state.current?.query) refresh() }, [facts, refresh])

  useEffect(() => {
    const root = content.current
    if (!open || !root || typeof MutationObserver === 'undefined') return
    let frame = 0
    const watch = new MutationObserver(records => {
      changed(records)
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => refresh())
    })
    watch.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-turn-resting', 'data-turns-from'] })
    observer.current = watch
    shown.current = new WeakMap()
    return () => { observer.current = null; watch.disconnect(); cancelAnimationFrame(frame); clearTimeout(reading.current); clearTimeout(walking.current); walk.current = null }
  }, [open, filled, changed, content, refresh])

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
    const query = state.current?.query ?? ''
    if (query === '' || state.current?.total === 0) return
    // Pressed again while it is still looking: it goes on from where it is.
    if (walk.current) {
      const all = parts(query)
      goTo.current(Math.max(0, all.findIndex(part => part.key === walk.current?.key)), delta)
      return
    }
    const find = () => {
      const all = parts(query)
      const at = all.findIndex(part => part.key === place.current?.key)
      return { all, at, here: all[at] }
    }
    let { all, at, here } = find()
    // The reader has gone elsewhere since, and the match they stand on went to rest: its turn has more of them.
    if (here && here.ranges === null && here.count !== 0 && typeof here.key === 'string') {
      release()
      history?.current?.reveal(here.key)
      ;({ all, at, here } = find())
    }
    const next = (place.current?.at ?? 0) + delta
    if (here?.ranges && next >= 0 && next < here.ranges.length) {
      place.current = { key: here.key, at: next }
      reveal(here.ranges[next])
      refresh()
    } else goTo.current(at < 0 ? delta === 1 ? 0 : all.length - 1 : at + delta, delta)
  }, [history, parts, refresh, release, reveal])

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
