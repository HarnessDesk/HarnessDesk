import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react'

/**
 * An answer takes a press of the pointer only when the press can have been
 * meant for it.
 *
 * A request comes up by itself, and answers move: so a press can already be on
 * its way to what stood there, or be the second half of a double press on the
 * answer that was there before. Neither was aimed at what it lands on.
 *
 * So the card keeps, for the last moment, where its answers stood in what was
 * painted, and a press asks about the one point it was made at: for all of that
 * moment, was this answer there, or a part of its own card that takes no press?
 * Then nothing else can have been meant. Was it another answer, a field, or
 * something outside the card, or did the card ask or say something else, or
 * stand under a dialog or behind another tab? Then the press is not taken.
 *
 * It asks about the point and not about whether the card moved, because a card
 * in a thread somebody is writing in moves with every line: one that had to
 * stand still first could not be answered until the writing ended.
 *
 * A press with no place on the screen (the keyboard, a screen reader:
 * `detail === 0`) is taken at once. Nothing is disabled or drawn differently.
 */
export const ANSWER_SETTLE_MS = 600

/** How often to look; a press looks again itself. */
const LOOK_MS = 100

/** Less than this is not a move: a pressed button sinks by a pixel. */
const MOVED_PX = 2

/** How many looks are kept: a page too busy to hear of a press at once still knows what stood there when it was made. */
const KEPT = 64

/* What answers: a card's row of actions, a question's choices, and whatever
   else says it is one. `data-free` marks what only opens something to read. */
const ANSWERS = '[data-answer], [data-answers] button, [data-part="decision-actions"] button:not([data-free]), button[data-variant="choice"]'
const STANDING = `${ANSWERS}, input, textarea`
/* What else in a card takes a press, and so can have been meant by one. */
const PRESSED = 'button, a[href], summary, select, [role="button"], [role="menuitem"], [role="tab"], [contenteditable="true"]'

/* A card's own edge and padding are the card too. */
const SURFACE = '[data-slot="approval-card"], [data-slot="dialog-popup"], [data-slot="decision-card"]'

type Box = readonly [x: number, y: number, width: number, height: number]
type Point = { readonly x: number; readonly y: number }

/* `reached` is null for an answer that is off: it takes no pointer, so a hit test has nothing to say of it. */
type Standing = { readonly element: Element; readonly says: string | null; readonly off: boolean; readonly reached: boolean | null; readonly box: Box }

/** What was painted, from `at` until the next one. */
type Look = { readonly at: number; readonly card: Box; readonly standing: readonly Standing[]; readonly others: readonly Box[] }

const boxOf = (element: Element): Box => {
  const { x, y, width, height } = element.getBoundingClientRect()
  return [x, y, width, height]
}
const holds = ([x, y, width, height]: Box, at: Point, edge = 0): boolean =>
  at.x >= x - edge && at.x <= x + width + edge && at.y >= y - edge && at.y <= y + height + edge
const near = (one: Box, other: Box): boolean => one.every((edge, side) => Math.abs(edge - other[side]!) <= MOVED_PX)

const standing = (card: Element): Standing[] => [...card.querySelectorAll(STANDING)].map((element) => {
  const box = boxOf(element)
  const [x, y, width, height] = box
  const off = (element as HTMLButtonElement).disabled === true || element.getAttribute('aria-disabled') === 'true'
  // Not under a dialog, scrolled away or behind another tab. A page without hit testing has nothing to ask.
  const reached = off ? null : !document.hidden && (typeof document.elementFromPoint !== 'function' || element.contains(document.elementFromPoint(x + width / 2, y + height / 2)))
  return { element, says: element.getAttribute('aria-label') ?? element.textContent, off, reached, box }
})

/* The same answers and fields, saying the same: still the same thing that is asked. */
const saysTheSame = (was: readonly Standing[], now: readonly Standing[]): boolean =>
  was.length === now.length && was.every((one, index) => one.element === now[index]!.element && one.says === now[index]!.says)

const looksTheSame = (was: Look, now: Look): boolean =>
  near(was.card, now.card) && was.others.length === now.others.length && was.others.every((box, index) => near(box, now.others[index]!))
  && was.standing.every((one, index) => {
    const other = now.standing[index]!
    return one.off === other.off && one.reached === other.reached && near(one.box, other.box)
  })

/** Whether a press at this point, made while this was on the screen, can only have been meant for this answer. */
const meantFor = (look: Look, answer: Element, at: Point): boolean => {
  const own = look.standing.find(one => one.element === answer)
  if (!own || own.off || own.reached === false) return false
  if (holds(own.box, at, MOVED_PX)) return true
  return holds(look.card, at) && !look.standing.some(one => holds(one.box, at)) && !look.others.some(box => holds(box, at))
}

/* An event tells its own time on the monotonic clock, which a page too busy to
   handle it does not move. One that does not (a test page) counts from now. */
const timeOf = (event: Event): number => event.timeStamp > 0 && event.timeStamp <= performance.now() ? event.timeStamp : performance.now()

type Press = Point & { readonly at: number; readonly on: Node }
const pressOf = (event: globalThis.MouseEvent): Press => ({ at: timeOf(event), on: event.target as Node, x: event.clientX, y: event.clientY })
let down: Press | null = null
let clicked: Press | null = null
const cards = new Set<(press: Press, event: Event) => void>()
const refused = new WeakSet<Event>()

/** A press on a card that was not taken: not a deliberate one either. */
export const pressRefused = (event: Event): boolean => refused.has(event)

if (typeof window !== 'undefined') {
  // Heard first of all, so a card has judged a press before anything else hears of it.
  window.addEventListener('pointerdown', (event) => {
    down = pressOf(event)
    for (const judge of cards) judge(down, event)
  }, true)
  // A click takes the press that led to it; one made without a press has none.
  window.addEventListener('click', (event) => {
    if (event.detail === 0) return
    clicked = down
    down = null
  }, true)
}

/**
 * `request` names what is being asked; without one this does nothing. Put
 * `ref` and `guard` on an element that holds every answer.
 */
export const useAnswerPress = (request: string | undefined) => {
  const [card, setCard] = useState<HTMLElement | null>(null)
  const early = useRef<(press: Press) => boolean>(() => true)
  const judged = useRef<{ press: Press; request: string; taken: boolean } | null>(null)

  useLayoutEffect(() => {
    if (request === undefined || !card) return
    const surface = card.closest(SURFACE) ?? card
    /* What is asked, and what was painted of it, oldest first. */
    let asked = standing(card)
    let seen: Look[] = []
    let turn = 0
    const look = (): Look => {
      const now = standing(card)
      return { at: performance.now(), card: boxOf(surface), standing: now,
        others: [...surface.querySelectorAll(PRESSED)].filter(one => !now.some(({ element }) => element === one)).map(boxOf) }
    }
    /* After a frame, so a place the page puts right before it paints is never one. */
    const painted = (then: () => void, frames = 1): void => {
      const mine = turn
      requestAnimationFrame(() => {
        if (mine !== turn) return
        if (frames > 1) painted(then, frames - 1)
        else window.setTimeout(() => { if (mine === turn) then() })
      })
    }
    const note = (): void => {
      if (askedAnew()) return
      const now = look(), last = seen.at(-1)
      if (!last || !looksTheSame(last, now)) seen = [...seen.slice(1 - KEPT), now]
    }
    /* Something else is asked: nothing seen before counts, and nothing is seen before it is painted. */
    const startOver = (): void => {
      turn += 1
      seen = []
      painted(note, 2)
    }
    const askedAnew = (): boolean => {
      const now = standing(card), same = saysTheSame(asked, now)
      asked = now
      if (!same) startOver()
      return !same
    }
    early.current = (press) => {
      if (askedAnew()) return true
      const before = seen.filter(one => one.at <= press.at)
      const since = before.filter(one => one.at <= press.at - ANSWER_SETTLE_MS).length - 1
      if (since < 0) return true
      const answer = (press.on as Element).closest?.(ANSWERS)
      return !!answer && before.slice(since).some(one => !meantFor(one, answer, press))
    }
    const judge = (press: Press, event: Event): void => {
      if (!surface.contains(press.on)) return
      const taken = !early.current(press)
      if (!taken) refused.add(event)
      judged.current = { press, request, taken }
    }
    startOver()
    cards.add(judge)
    document.addEventListener('visibilitychange', startOver)
    const timer = window.setInterval(() => { if (!askedAnew() && seen.length > 0) painted(note) }, LOOK_MS)
    return () => {
      cards.delete(judge)
      document.removeEventListener('visibilitychange', startOver)
      window.clearInterval(timer)
      early.current = () => true
      turn += 1
    }
  }, [request, card])

  const answering = (event: MouseEvent): Element | null => (event.target as Element).closest?.(ANSWERS) ?? null
  const guard = request === undefined ? {} : {
    // A press that is not taken must not move the focus onto the answer, where the next space bar would give it.
    onMouseDownCapture: (event: MouseEvent) => {
      const answer = answering(event)
      if (!answer) return
      const verdict = down && judged.current?.press === down ? judged.current : null
      if (verdict ? !verdict.taken : early.current(pressOf(event.nativeEvent))) event.preventDefault()
    },
    onClickCapture: (event: MouseEvent) => {
      const answer = answering(event)
      if (!answer || event.detail === 0) return
      const press = clicked && answer.contains(clicked.on) ? clicked : null
      // Judged as it went down, so what the press itself moved does not count against it.
      const verdict = press && judged.current?.press === press ? judged.current : null
      if (verdict ? verdict.taken && verdict.request === request : !early.current(press ?? pressOf(event.nativeEvent))) return
      event.preventDefault()
      event.stopPropagation()
    },
  }
  return { ref: request === undefined ? undefined : setCard, guard }
}
