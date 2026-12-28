import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react'

/**
 * An answer takes no press of the pointer until it has stood where it is for a
 * moment.
 *
 * A request comes up by itself, and answers move: so a press can already be on
 * its way to what stood there, or be the second half of a double press on the
 * answer that was there before. Neither was aimed at what it lands on.
 *
 * The rule looks at the card, not at why it changed: which answers and fields
 * it holds, what each says, where it stands, and whether a press there would
 * reach it. When any of that is not what it was, the card's time starts over,
 * from the first frame painted with it. That is another request, a row wrapped
 * anew, a field opened, an answer enabled, a card above or below leaving, a
 * scroll, a dialog or a tab over it and gone again.
 *
 * A press with no place on the screen (the keyboard, a screen reader:
 * `detail === 0`) is taken at once. Nothing is disabled or drawn differently.
 */
export const ANSWER_SETTLE_MS = 600

/** How often to look; a press looks again itself. */
const LOOK_MS = 100

/** Less than this is not a move: a pressed button sinks by a pixel. */
const MOVED_PX = 2

/* What answers: a card's row of actions, a question's choices, and whatever
   else says it is one. `data-free` marks what only opens something to read. */
const ANSWERS = '[data-answer], [data-answers] button, [data-part="decision-actions"] button:not([data-free]), button[data-variant="choice"]'
const STANDING = `${ANSWERS}, input, textarea`

/* A card's own edge and padding are the card too. */
const SURFACE = '[data-slot="approval-card"], [data-slot="dialog-popup"], [data-slot="decision-card"]'

type Standing = { readonly element: Element; readonly what: string; readonly box: readonly number[] }

const standing = (card: Element): Standing[] => [...card.querySelectorAll(STANDING)].map((element) => {
  const { x, y, width, height } = element.getBoundingClientRect()
  // Not under a dialog, scrolled away or behind another tab. A page without hit testing has nothing to ask.
  const reached = !document.hidden && (typeof document.elementFromPoint !== 'function' || element.contains(document.elementFromPoint(x + width / 2, y + height / 2)))
  const says = element.getAttribute('aria-label') ?? element.textContent
  return { element, what: `${says} ${(element as HTMLButtonElement).disabled} ${reached}`, box: [x, y, width, height] }
})

const unchanged = (was: readonly Standing[], now: readonly Standing[]): boolean => was.length === now.length && was.every((one, index) => {
  const other = now[index]!
  return one.element === other.element && one.what === other.what && one.box.every((edge, side) => Math.abs(edge - other.box[side]!) <= MOVED_PX)
})

/* An event tells its own time on the monotonic clock, which a page too busy to
   handle it does not move. One that does not (a test page) counts from now. */
const timeOf = (event: Event): number => event.timeStamp > 0 && event.timeStamp <= performance.now() ? event.timeStamp : performance.now()

type Press = { readonly at: number; readonly on: Node }
let down: Press | null = null
let clicked: Press | null = null
const cards = new Set<(press: Press, event: Event) => void>()
const refused = new WeakSet<Event>()

/** A press on a card that was not taken: not a deliberate one either. */
export const pressRefused = (event: Event): boolean => refused.has(event)

if (typeof window !== 'undefined') {
  // Heard first of all, so a card has judged a press before anything else hears of it.
  window.addEventListener('pointerdown', (event) => {
    down = { at: timeOf(event), on: event.target as Node }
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
  const since = useRef(Number.POSITIVE_INFINITY)
  const look = useRef<() => void>(() => {})
  const judged = useRef<{ press: Press; request: string; taken: boolean } | null>(null)

  const early = (at: number): boolean => {
    look.current()
    return !(at >= since.current + ANSWER_SETTLE_MS)
  }

  useLayoutEffect(() => {
    if (request === undefined || !card) return
    let stood: Standing[] | null = null
    let frame = 0
    const check = (): void => {
      const now = standing(card)
      if (stood && unchanged(stood, now)) return
      stood = now
      since.current = Number.POSITIVE_INFINITY
      cancelAnimationFrame(frame)
      // The second frame after a change is the first that can say it was painted.
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { since.current = performance.now() }) })
    }
    const surface = card.closest(SURFACE) ?? card
    const judge = (press: Press, event: Event): void => {
      if (!surface.contains(press.on)) return
      const taken = !early(press.at)
      if (!taken) refused.add(event)
      judged.current = { press, request, taken }
    }
    look.current = check
    check()
    cards.add(judge)
    document.addEventListener('visibilitychange', check)
    const timer = window.setInterval(check, LOOK_MS)
    return () => {
      cards.delete(judge)
      document.removeEventListener('visibilitychange', check)
      window.clearInterval(timer)
      cancelAnimationFrame(frame)
      look.current = () => {}
      since.current = Number.POSITIVE_INFINITY
    }
  }, [request, card])

  const answering = (event: MouseEvent): Element | null => (event.target as Element).closest?.(ANSWERS) ?? null
  const guard = request === undefined ? {} : {
    // A press that is not taken must not move the focus onto the answer, where the next space bar would give it.
    onMouseDownCapture: (event: MouseEvent) => {
      if (!answering(event)) return
      const verdict = down && judged.current?.press === down ? judged.current : null
      if (verdict ? !verdict.taken : early(timeOf(event.nativeEvent))) event.preventDefault()
    },
    onClickCapture: (event: MouseEvent) => {
      const answer = answering(event)
      if (!answer || event.detail === 0) return
      const press = clicked && answer.contains(clicked.on) ? clicked : null
      // Judged as it went down, so what the press itself moved does not count against it.
      const verdict = press && judged.current?.press === press ? judged.current : null
      if (verdict ? verdict.taken && verdict.request === request : !early(press?.at ?? timeOf(event.nativeEvent))) return
      event.preventDefault()
      event.stopPropagation()
    },
  }
  return { ref: request === undefined ? undefined : setCard, guard }
}
