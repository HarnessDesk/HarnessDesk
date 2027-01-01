import { createContext, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'

import type { Turn } from '@harnessdesk/protocol'

/**
 * A long chat opens on its end, and the rest of it is put in the document
 * while nobody is waiting for the window.
 *
 * A turn is in one of three states. **Waiting**: not drawn yet; a run of
 * waiting turns is one empty box of about their height, so the scrollbar and
 * every place in the chat are there from the start. **Resting**: drawn, and in
 * the document for a selection, printing, a find or a screen reader, but far
 * from the view, so the browser neither styles nor lays it out
 * (`content-visibility`); it keeps the height it was last seen at, or the
 * guess. **Awake**: as in any short chat. Containment clips what a turn draws
 * outside its box, a focus ring for one, so only a turn out of sight rests.
 *
 * Turns stand in blocks. A block whose turns all rest is one box of a known
 * height, so a key in the message box or a turn put in does not lay out the
 * rest of the chat; a block with a turn awake is no box at all
 * (`display: contents`), and its turns are laid out as if it were not there.
 *
 * What is asked for never waits its turn: a scroll, a jump or a find wakes the
 * turns it needs at once, and the view stays where it is meanwhile, because
 * what is being read is measured before the change and put back after it.
 */

/** From this many turns on. A shorter chat is drawn whole, as it always was. */
export const LONG_HISTORY = 128
/** The turns a long chat opens with. */
const OPENING_TURNS = 16
const BLOCK_TURNS = 32
/** How long putting turns in may hold the window. */
const SLICE_MS = 10
/** How long after a key, a press or a scroll nothing is put in. */
const QUIET_MS = 400
/** Heights of the view: turns wake within the first of the reader, and rest again beyond the second. */
const WAKE_WITHIN = 2
const REST_BEYOND = 4

/** Whether the turn being drawn has never been in sight: what only the eye needs can be left until it is. */
export const TurnUnseenContext = createContext(false)

export interface RestingTurn {
  readonly drawn: boolean
  readonly seen: boolean
  readonly height: number
}
interface History {
  /** Every turn taken in, and the block it stands in for good: a turn that moved to another would be drawn anew. */
  readonly known: ReadonlyMap<string, number>
  /** The turns that are not awake. */
  readonly resting: ReadonlyMap<string, RestingTurn>
}

/** About what a turn will measure: a line of prose is 24px and some 80 letters; the rest is its frame. */
const guessHeight = (turn: Turn): number => {
  let lines = 0
  for (const item of turn.items) {
    if (item.type === 'userMessage') {
      for (const part of item.content) if (part.type === 'text') lines += Math.min(12, Math.ceil(part.text.length / 60))
    } else if (item.type === 'assistantMessage' && item.phase !== 'commentary') lines += Math.ceil(item.text.length / 50)
  }
  return 120 + 24 * lines
}

/** What drawing a turn costs, set against another: its parts and its text. */
const weigh = (turn: Turn): number => turn.items.reduce((sum, item) =>
  sum + 0.25 + (item.type === 'assistantMessage' ? item.text.length / 4_000 : 0), 1)

/** Takes in turns not seen before. Many at once are a chat being opened; one or two are its next message. */
const takeIn = (was: History, turns: readonly Turn[], start?: string): History => {
  let fresh = 0, apart = false, current: number | undefined
  const passed = new Set<number>()
  for (const { id } of turns) {
    const block = was.known.get(id)
    if (block === undefined) { fresh++; continue }
    if (block === current) continue
    // Its turns stood together, and others have come between them.
    if (passed.has(block)) apart = true
    passed.add(block)
    current = block
  }
  if (fresh === 0 && !apart) return was
  const opening = turns.length >= LONG_HISTORY && fresh > OPENING_TURNS
  const at = start === undefined ? -1 : turns.findIndex(turn => turn.id === start)
  const resting = new Map<string, RestingTurn>(), known = new Map<string, number>()
  // `from` is the block the turns at hand stood in before: theirs again, unless it already stands further up.
  let block = -1, from: number | undefined, inBlock = 0, unused = Math.max(-1, ...was.known.values()) + 1
  const taken = new Set<number>()
  /** The block of the next turn that has one. */
  const ahead: (number | undefined)[] = []
  for (let index = turns.length - 1; index >= 0; index--) ahead[index] = was.known.get(turns[index]!.id) ?? ahead[index + 1]
  for (const [index, turn] of turns.entries()) {
    const own = was.known.get(turn.id)
    if (own !== undefined && own !== from) { block = taken.has(own) ? unused++ : own; from = own; inBlock = 0 }
    // Turns put in between two of a full block join it: a block cut in two would be drawn anew under the reader.
    else if (own === undefined && (block < 0 || (inBlock >= BLOCK_TURNS && (from === undefined || ahead[index] !== from)))) { block = unused++; from = undefined; inBlock = 0 }
    taken.add(block)
    known.set(turn.id, block)
    inBlock++
    const kept = was.resting.get(turn.id)
    if (kept) resting.set(turn.id, kept)
    else if (opening && !was.known.has(turn.id) && index < turns.length - OPENING_TURNS && !(at >= 0 && index >= at - 2 && index < at + 6)) {
      resting.set(turn.id, { drawn: false, seen: false, height: guessHeight(turn) })
    }
  }
  return { known, resting }
}
const NOTHING: History = { known: new Map(), resting: new Map() }

const PAGE = '[data-transcript-content] > [data-slot="page"]'

export interface ConversationHistoryHandle {
  /** Wakes a turn and enough around it to fill the view, at once. False where this chat has no such turn. */
  reveal(turn: string): boolean
  /** Whether everything between the reader and this turn is awake, so that the view can glide there. */
  isClearTo(turn: string): boolean
  /** The turn at the end, or nothing in a chat without one. */
  lastTurn(): string | undefined
  /** Where each turn that is not awake stands, or would stand, in the window. */
  restingTops(): ReadonlyMap<string, number>
}

export const useConversationHistory = ({ turns, scroll, pinned, follow, streaming, start }: {
  readonly turns: readonly Turn[]
  readonly scroll: RefObject<HTMLDivElement | null>
  readonly pinned: RefObject<boolean>
  /** Puts the view at the end, where the reader follows it. */
  readonly follow: RefObject<() => void>
  /** An answer is being written: nothing is put in that was not asked for. */
  readonly streaming: boolean
  /** The turn to open at, beside the end. */
  readonly start?: string
}): { readonly resting: ReadonlyMap<string, RestingTurn>; readonly blocks: ReadonlyMap<string, number>; readonly handle: ConversationHistoryHandle } => {
  const [state, setState] = useState(() => takeIn(NOTHING, turns, start))
  const history = takeIn(state, turns)
  if (history !== state) setState(history)
  const { resting } = history
  const latest = useRef({ turns, resting, streaming })
  latest.current = { turns, resting, streaming }
  const page = useCallback(() => scroll.current?.querySelector<HTMLElement>(PAGE) ?? null, [scroll])
  /** What has a box of its own, from top to bottom: a block that rests, and in the others a turn or a run that waits. */
  const rows = useCallback(() => {
    const found: HTMLElement[] = []
    // Walked, not selected: a selector would look at every element in every turn.
    for (const block of (page()?.children ?? []) as Iterable<HTMLElement>) {
      if (block.dataset.turnsBlock === undefined) continue
      if (block.dataset.turnsFrom !== undefined) { found.push(block); continue }
      for (const row of block.children as Iterable<HTMLElement>) if (row.dataset.turn !== undefined || row.dataset.turnsFrom !== undefined) found.push(row)
    }
    return found
  }, [page])
  /** The turns of a run that is one box, each with where it stands in it. */
  const within = useCallback((run: HTMLElement): { id: string; top: number; bottom: number }[] => {
    const { turns, resting } = latest.current
    const stack = Number.parseFloat(getComputedStyle(page()!).rowGap) || 0
    let top = run.getBoundingClientRect().top
    const found: { id: string; top: number; bottom: number }[] = []
    const first = turns.findIndex(turn => turn.id === run.dataset.turnsFrom)
    for (const { id } of first < 0 ? [] : turns.slice(first, first + Number(run.dataset.turnsCount))) {
      const height = resting.get(id)?.height ?? 0
      found.push({ id, top, bottom: top + height })
      top += height + stack
    }
    return found
  }, [page])
  const topOf = useCallback((id: string): number | null => {
    for (const row of rows()) {
      if (row.dataset.turn === id) return row.getBoundingClientRect().top
      const found = row.dataset.turnsFrom === undefined ? undefined : within(row).find(one => one.id === id)
      if (found) return found.top
    }
    return null
  }, [rows, within])
  /** The turns, whatever their state, that stand between two heights of the window. */
  const between = useCallback((from: number, to: number): { id: string; top: number; bottom: number }[] => {
    const all = rows()
    let low = 0, high = all.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (all[middle]!.getBoundingClientRect().bottom > from) high = middle
      else low = middle + 1
    }
    const found: { id: string; top: number; bottom: number }[] = []
    for (; low < all.length; low++) {
      const row = all[low]!, { top, bottom } = row.getBoundingClientRect()
      if (top >= to) break
      if (row.dataset.turn !== undefined) found.push({ id: row.dataset.turn, top, bottom })
      else found.push(...within(row).filter(one => one.bottom > from && one.top < to))
    }
    return found
  }, [rows, within])

  /** Changes what rests, with what is being read kept where it is. */
  const change = useCallback((next: ReadonlyMap<string, RestingTurn>) => {
    const scroller = scroll.current
    const view = scroller?.getBoundingClientRect()
    const seen = view && !pinned.current ? between(view.top, view.bottom) : []
    const read = seen.find(one => !latest.current.resting.has(one.id)) ?? seen[0]
    flushSync(() => setState(was => ({ ...was, resting: next })))
    if (!scroller) return
    if (pinned.current) { follow.current(); return }
    const now = read && topOf(read.id)
    // Chromium may have kept the place itself. What is measured here is what is left to do.
    if (read && now != null && Math.abs(now - read.top) > 0.01) scroller.scrollTop += now - read.top
  }, [between, follow, pinned, scroll, topOf])

  const wake = useCallback((ids: readonly string[]) => {
    const asleep = ids.filter(id => latest.current.resting.has(id))
    if (asleep.length === 0) return
    const next = new Map(latest.current.resting)
    for (const id of asleep) next.delete(id)
    change(next)
  }, [change])

  const later = useRef(0)
  /**
   * Wakes what is near the view, or near the place it is about to go to: the
   * nearest first, a few at a time. A place in sight or about to be that has
   * nothing drawn is filled now, whatever it takes; the rest of the reach goes on
   * with the next frame once a slice is spent.
   */
  const wakeAround = useCallback((place?: () => number | null, began = performance.now()) => {
    const scroller = scroll.current
    if (!scroller || latest.current.resting.size === 0) return
    const view = scroller.getBoundingClientRect()
    if (view.height === 0) return
    for (let pass = 0; pass < 40; pass++) {
      const top = place ? place() ?? view.top : view.top, bottom = top + view.height
      const reach = view.height * WAKE_WITHIN
      const near = between(top - reach, bottom + reach).filter(one => latest.current.resting.has(one.id))
      if (near.length === 0) return
      const away = (one: { top: number; bottom: number }) => Math.max(0, one.top - bottom, top - one.bottom)
      near.sort((one, other) => away(one) - away(other))
      const spent = performance.now() - began > SLICE_MS
      // One that is drawn can be read while it rests: it waits for the next frame even in sight.
      if (spent && (latest.current.resting.get(near[0]!.id)?.drawn || away(near[0]!) > view.height)) {
        cancelAnimationFrame(later.current)
        later.current = requestAnimationFrame(() => wakeAround(place))
        return
      }
      wake(near.slice(0, spent ? 1 : 2).map(one => one.id))
    }
  }, [between, scroll, wake])
  useEffect(() => () => cancelAnimationFrame(later.current), [])

  const reveal = useCallback((id: string): boolean => {
    const at = latest.current.turns.findIndex(turn => turn.id === id)
    if (at < 0) return false
    const began = performance.now()
    wake([id])
    wakeAround(() => topOf(id), began)
    return true
  }, [topOf, wake, wakeAround])

  const isClearTo = useCallback((id: string): boolean => {
    const view = scroll.current?.getBoundingClientRect(), top = topOf(id)
    if (!view || top === null) return false
    return between(Math.min(view.top, top), Math.max(view.bottom, top + 1)).every(one => !latest.current.resting.has(one.id))
  }, [between, scroll, topOf])

  const restingTops = useCallback(() => {
    const found = new Map<string, number>()
    for (const row of rows()) {
      const id = row.dataset.turn
      if (id !== undefined) { if (latest.current.resting.has(id)) found.set(id, row.getBoundingClientRect().top) }
      else for (const one of within(row)) found.set(one.id, one.top)
    }
    return found
  }, [rows, within])

  /* Putting in what waits, and letting rest what has gone far away. */
  /** What one unit of `weigh` has been taking, in milliseconds. */
  const cost = useRef(2)
  const drawSlice = useCallback((): boolean => {
    const { turns, resting } = latest.current
    const next = new Map(resting)
    let weight = 0
    // From the end up: the turns before those on screen are the likeliest to be wanted.
    for (let index = turns.length - 1; index >= 0; index--) {
      const turn = turns[index]!, rest = next.get(turn.id)
      if (!rest || rest.drawn) continue
      const more = weigh(turn)
      if (weight > 0 && (weight + more) * cost.current > SLICE_MS) break
      weight += more
      next.set(turn.id, { ...rest, drawn: true })
    }
    if (weight === 0) return false
    const began = performance.now()
    // The heights stay what they were, so nothing on screen moves.
    flushSync(() => setState(was => ({ ...was, resting: next })))
    cost.current = Math.max(0.05, cost.current * 0.7 + (performance.now() - began) / weight * 0.3)
    return true
  }, [])
  /** The whole chat was woken, for a copy or for paper. */
  const allAwake = useRef(false)
  /**
   * Puts to rest what has gone far away, a few turns at a time, or all of it
   * once the whole chat was woken: with every turn laid out, each small change
   * would cost as much as the one. Answers whether there is more.
   */
  const letRest = useCallback((): boolean => {
    const { turns, resting } = latest.current, scroller = scroll.current
    if (!scroller || turns.length < LONG_HISTORY) return false
    // Chromium looks through the selection for each turn that starts to rest in it: 40 seconds for a chat of 2,000.
    const selection = document.getSelection()
    if (selection && !selection.isCollapsed && selection.rangeCount > 0 && selection.getRangeAt(0).intersectsNode(scroller)) return false
    const view = scroller.getBoundingClientRect(), reach = view.height * REST_BEYOND
    if (view.height === 0) return false
    const next = new Map(resting), last = turns.at(-1)?.id, most = allAwake.current ? Infinity : OPENING_TURNS
    allAwake.current = false
    for (const row of rows()) {
      if (row.dataset.turn === undefined || row.dataset.turnResting !== undefined) continue
      const { top, bottom, height } = row.getBoundingClientRect(), id = row.dataset.turn!
      if (bottom > view.top - reach && top < view.bottom + reach) continue
      if (id === last || row.contains(document.activeElement)) continue
      next.set(id, { drawn: true, seen: true, height })
      if (next.size - resting.size === most) break
    }
    const full = next.size - resting.size === most
    if (next.size !== resting.size) change(next)
    return full
  }, [change, rows, scroll])

  useEffect(() => {
    const scroller = scroll.current
    if (!scroller) return
    let idle = 0, timer = 0, frame = 0, pressed = false, quietFrom = 0
    const canIdle = typeof requestIdleCallback === 'function'
    const cancel = () => { if (canIdle) cancelIdleCallback(idle); clearTimeout(timer); idle = timer = 0 }
    const waitFor = (wait: number) => {
      cancel()
      timer = window.setTimeout(() => { if (canIdle) idle = requestIdleCallback(step); else step() }, wait)
    }
    const soon = () => { cancel(); if (canIdle) idle = requestIdleCallback(step); else timer = window.setTimeout(step, 32) }
    const step = () => {
      idle = timer = 0
      const quiet = quietFrom - performance.now()
      if (pressed || quiet > 0) { waitFor(Math.max(quiet, 50)); return }
      // A turn put in under a selection is laid out at once. Letting the selection go starts this again.
      if (selectionReaches()) return
      // While an answer is written nothing is put in, and what the reader has left far behind goes back to rest:
      // each word costs what the turns that are laid out cost.
      if ((!latest.current.streaming && drawSlice()) || letRest()) soon()
    }
    const busy = () => { quietFrom = performance.now() + QUIET_MS }
    const settled = () => { if (!idle && !timer) waitFor(QUIET_MS) }
    const press = () => { pressed = true; busy() }
    const release = () => { pressed = false; busy(); settled() }
    // A scrollbar's drag can end without a release that anyone hears of.
    const move = (event: PointerEvent) => { if (pressed && event.buttons === 0) release() }
    const scrolled = () => { busy(); wakeAround(); settled() }
    const resized = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => wakeAround())
    })
    resized?.observe(scroller)
    const content = scroller.querySelector(PAGE)
    if (content) resized?.observe(content)
    /** Whether what is selected reaches over turns that are not awake: a selection made by hand seldom does, Select all does. */
    const selectionReaches = (): boolean => {
      const selection = document.getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false
      const range = selection.getRangeAt(0)
      return rows().some(row => (row.dataset.turnsFrom !== undefined || row.dataset.turnResting !== undefined) && range.intersectsNode(row))
    }
    const selected = () => { if (document.getSelection()?.isCollapsed !== false) settled() }
    const wakeAll = () => { if (latest.current.resting.size > 0) { change(new Map()); allAwake.current = true } }
    // Copying takes what the selection spans as it stands when the key is pressed, with the look of each element:
    // asked of turns that were never laid out, Chromium works that out one by one, and took 20 seconds over it.
    const copied = () => { if ([...latest.current.resting.values()].some(one => !one.drawn) && selectionReaches()) wakeAll() }
    // Paper has no out of sight: every turn is drawn as it is in view, its code in its colours.
    const printed = () => { letRest() }
    // Tabbing into a turn that rests puts its control on screen.
    const focused = (event: FocusEvent) => {
      const id = (event.target as Element).closest?.<HTMLElement>('[data-turn-resting]')?.dataset.turn
      if (id !== undefined) queueMicrotask(() => wake([id]))
    }
    const always = { capture: true, passive: true } as const
    for (const kind of ['keydown', 'input', 'wheel', 'touchmove'] as const) window.addEventListener(kind, busy, always)
    window.addEventListener('pointerdown', press, always)
    for (const kind of ['pointerup', 'pointercancel', 'blur'] as const) window.addEventListener(kind, release, always)
    window.addEventListener('pointermove', move, always)
    scroller.addEventListener('scroll', scrolled, { passive: true })
    scroller.addEventListener('focusin', focused)
    document.addEventListener('selectionchange', selected)
    document.addEventListener('copy', copied, true)
    window.addEventListener('beforeprint', wakeAll)
    window.addEventListener('afterprint', printed)
    soon()
    return () => {
      cancel()
      cancelAnimationFrame(frame)
      resized?.disconnect()
      for (const kind of ['keydown', 'input', 'wheel', 'touchmove'] as const) window.removeEventListener(kind, busy, always)
      window.removeEventListener('pointerdown', press, always)
      for (const kind of ['pointerup', 'pointercancel', 'blur'] as const) window.removeEventListener(kind, release, always)
      window.removeEventListener('pointermove', move, always)
      scroller.removeEventListener('scroll', scrolled)
      scroller.removeEventListener('focusin', focused)
      document.removeEventListener('selectionchange', selected)
      document.removeEventListener('copy', copied, true)
      window.removeEventListener('beforeprint', wakeAll)
      window.removeEventListener('afterprint', printed)
    }
  // Turns that come or go, and the end of an answer, start it again.
  }, [change, drawSlice, letRest, rows, scroll, streaming, turns.length, wake, wakeAround])

  const lastTurn = useCallback((): string | undefined => latest.current.turns.at(-1)?.id, [])

  const handle = useMemo(() => ({ reveal, isClearTo, lastTurn, restingTops }), [reveal, isClearTo, lastTurn, restingTops])
  return { resting, blocks: history.known, handle }
}
