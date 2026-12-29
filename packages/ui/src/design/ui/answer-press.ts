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
 * anew, a field opened, a card above or below leaving, a scroll, a dialog or a
 * tab over it and gone again.
 *
 * An answer turned on or off moves nothing, so it starts over alone: picking
 * one choice must not hold up the next because it turned Send on.
 *
 * A press right after one on something else at that spot belongs to it: the
 * second half of a double press on a menu's row that stood over the card and
 * closed, say, which moved nothing.
 *
 * A card in a thread that is being written in would never stand still; there
 * the thread does, while the pointer is on the card (`ConversationThread`).
 *
 * A press with no place on the screen (the keyboard, a screen reader:
 * `detail === 0`) is taken at once. Nothing is disabled or drawn differently.
 * The keys of an approval card ask `hasStood`, which looks at what the card
 * says and not at where: a key is aimed at no place.
 */
export const ANSWER_SETTLE_MS = 600

/** How often to look; a press looks again itself. */
const LOOK_MS = 100

/** Less than this is not a move: a pressed button sinks by a pixel. */
const MOVED_PX = 2

/* What answers: a card's row of actions, a question's choices, and whatever
   else says it is one. `data-free` marks what only opens something to read. */
export const ANSWERS = '[data-answer], [data-answers] button, [data-part="decision-actions"] button:not([data-free]), button[data-variant="choice"]'
const STANDING = `${ANSWERS}, input, textarea`

/* A card's own edge and padding are the card too. */
export const SURFACE = '[data-slot="approval-card"], [data-slot="dialog-popup"], [data-slot="decision-card"]'

/* `reached` is null for an answer that is off: it takes no pointer, so a hit test has nothing to say of it. */
type Standing = { readonly element: Element; readonly says: string | null; readonly off: boolean; readonly reached: boolean | null; readonly box: readonly number[] }

const standing = (card: Element): Standing[] => [...card.querySelectorAll(STANDING)].map((element) => {
  const { x, y, width, height } = element.getBoundingClientRect()
  const off = (element as HTMLButtonElement).disabled === true || element.getAttribute('aria-disabled') === 'true'
  // Not under a dialog, scrolled away or behind another tab. A page without hit testing has nothing to ask.
  const reached = off ? null : !document.hidden && (typeof document.elementFromPoint !== 'function' || element.contains(document.elementFromPoint(x + width / 2, y + height / 2)))
  return { element, says: element.getAttribute('aria-label') ?? element.textContent, off, reached, box: [x, y, width, height] }
})

/* Whether what stands there is what stood there: the same ones, saying the same. */
const alike = (was: readonly Standing[], now: readonly Standing[]): boolean => was.length === now.length && was.every((one, index) => {
  const other = now[index]!
  return one.element === other.element && one.says === other.says
    && (one.reached === null || other.reached === null || one.reached === other.reached)
})
/* And in the same places. */
const unmoved = (was: readonly Standing[], now: readonly Standing[]): boolean => alike(was, now)
  && was.every((one, index) => one.box.every((edge, side) => Math.abs(edge - now[index]!.box[side]!) <= MOVED_PX))

/* Since when something has stood; `turn` tells which change its frames are for. */
type Clock = { at: number; turn: number }
const clock = (): Clock => ({ at: Number.POSITIVE_INFINITY, turn: 0 })

const stop = (since: Clock): number => {
  since.at = Number.POSITIVE_INFINITY
  return ++since.turn
}

/* The second frame after a change is the first that can say it was painted. */
const startOver = (since: Clock): void => {
  const turn = stop(since)
  requestAnimationFrame(() => requestAnimationFrame(() => { if (turn === since.turn) since.at = performance.now() }))
}

/* An event tells its own time on the monotonic clock, which a page too busy to
   handle it does not move. One that does not (a test page) counts from now. */
const timeOf = (event: Event): number => event.timeStamp > 0 && event.timeStamp <= performance.now() ? event.timeStamp : performance.now()

type Press = { readonly at: number; readonly on: Node; readonly x: number; readonly y: number }
/** Two presses this close together are on one spot. */
const SPOT_PX = 4
const pressed = (event: globalThis.MouseEvent): Press => ({ at: timeOf(event), on: event.target as Node, x: event.clientX, y: event.clientY })
/** The presses no longer ago than an answer has to stand, wherever they were. */
let recent: readonly Press[] = []
const besides = (press: Press, answer: Element): boolean => recent.some(one => one !== press
  && Math.abs(press.x - one.x) <= SPOT_PX && Math.abs(press.y - one.y) <= SPOT_PX && answerOf(one.on) !== answer)
const answerOf = (on: Node): Element | null => (on as Element).closest?.(ANSWERS) ?? null
let down: Press | null = null
let clicked: Press | null = null
const cards = new Set<(press: Press, event: Event) => void>()
const shown = new Map<Element, (at: number) => boolean>()
const refused = new WeakSet<Event>()

/** A press on a card that was not taken: not a deliberate one either. */
export const pressRefused = (event: Event): boolean => refused.has(event)

/** Whether the answers in `within` have been on the screen for a moment, saying what they say now, when a key came. */
export const hasStood = (within: Element, event: Event): boolean => {
  const at = timeOf(event)
  const asked = [...shown].filter(([card]) => within.contains(card))
  return asked.length > 0 && asked.every(([, stood]) => stood(at))
}

if (typeof window !== 'undefined') {
  // Heard first of all, so a card has judged a press before anything else hears of it.
  window.addEventListener('pointerdown', (event) => {
    const press = down = pressed(event)
    recent = [...recent.filter(one => press.at >= one.at && press.at - one.at < ANSWER_SETTLE_MS), press]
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
  const since = useRef(clock())
  /* The same for what it says, wherever it stands. */
  const says = useRef(clock())
  /* The answers that have been turned on or off, each with a time of its own. */
  const turned = useRef(new WeakMap<Element, Clock>())
  const look = useRef<() => void>(() => {})
  const judged = useRef<{ press: Press; request: string; taken: boolean } | null>(null)

  const early = (at: number, answer: Element | null | undefined): boolean => {
    look.current()
    const own = answer ? turned.current.get(answer)?.at ?? 0 : 0
    return !(at >= Math.max(since.current.at, own) + ANSWER_SETTLE_MS)
  }

  useLayoutEffect(() => {
    if (request === undefined || !card) return
    let stood: Standing[] | null = null
    const check = (): void => {
      const now = standing(card)
      const same = stood !== null && unmoved(stood, now)
      if (!same) startOver(since.current)
      if (stood === null || !alike(stood, now)) startOver(says.current)
      for (const one of now) {
        const was = stood?.find(other => other.element === one.element)
        if (!was || was.off === one.off) continue
        const own = turned.current.get(one.element) ?? clock()
        turned.current.set(one.element, own)
        startOver(own)
      }
      // Kept where it was first seen, so a slow drift adds up to a move.
      stood = same ? now.map((one, index) => ({ ...one, box: stood![index]!.box })) : now
    }
    const surface = card.closest(SURFACE) ?? card
    const judge = (press: Press, event: Event): void => {
      if (!surface.contains(press.on)) return
      const answer = answerOf(press.on)
      // Right after a press on something else at this spot, it belongs to that one.
      const taken = !early(press.at, answer) && !(answer && besides(press, answer))
      if (!taken) refused.add(event)
      judged.current = { press, request, taken }
    }
    look.current = check
    check()
    cards.add(judge)
    shown.set(card, (at) => { check(); return at >= says.current.at + ANSWER_SETTLE_MS })
    document.addEventListener('visibilitychange', check)
    const timer = window.setInterval(check, LOOK_MS)
    return () => {
      cards.delete(judge)
      shown.delete(card)
      document.removeEventListener('visibilitychange', check)
      window.clearInterval(timer)
      look.current = () => {}
      stop(since.current)
      stop(says.current)
    }
  }, [request, card])

  const answering = (event: MouseEvent): Element | null => (event.target as Element).closest?.(ANSWERS) ?? null
  const guard = request === undefined ? {} : {
    // A press that is not taken must not move the focus onto the answer, where the next space bar would give it.
    onMouseDownCapture: (event: MouseEvent) => {
      const answer = answering(event)
      if (!answer) return
      const verdict = down && judged.current?.press === down ? judged.current : null
      if (verdict ? !verdict.taken : early(timeOf(event.nativeEvent), answer)) event.preventDefault()
    },
    onClickCapture: (event: MouseEvent) => {
      const answer = answering(event)
      if (!answer || event.detail === 0) return
      const press = clicked && answer.contains(clicked.on) ? clicked : null
      // Judged as it went down, so what the press itself moved does not count against it.
      const verdict = press && judged.current?.press === press ? judged.current : null
      if (verdict ? verdict.taken && verdict.request === request : !early(press?.at ?? timeOf(event.nativeEvent), answer)) return
      event.preventDefault()
      event.stopPropagation()
    },
  }
  return { ref: request === undefined ? undefined : setCard, guard }
}
