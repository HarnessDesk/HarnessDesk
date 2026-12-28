import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react'

/**
 * An answer takes no press of the pointer in its first moments.
 *
 * A request comes up by itself, so a press can already be on its way to what
 * stood there, or be the second half of a double press on the request before
 * it. Neither was aimed at what it lands on. The time is counted per request,
 * from when its answers could be seen: it starts over when another request
 * takes the place, and when answers hidden behind a tab, a window or a scroll
 * come back, since something else stood there a moment ago.
 *
 * A press with no place on the screen (the keyboard, a screen reader:
 * `detail === 0`) is taken at once. Nothing is disabled or drawn differently.
 */
export const ANSWER_SETTLE_MS = 600

/** How often to look for answers hidden by a style, which no event reports. */
const LOOK_MS = 100

/* What answers: a card's row of actions, a question's choices, and whatever
   else says it is one. `data-free` marks what only opens something to read. */
const ANSWERS = '[data-answer], [data-part="decision-actions"] button:not([data-free]), button[data-variant="choice"]'

/* Heard everywhere and from the start: a press may begin before the card it
   lands on exists. */
let downAt: number | null = null
if (typeof window !== 'undefined') window.addEventListener('pointerdown', () => { downAt = Date.now() }, true)

/**
 * `request` names what is being asked; without one this does nothing. Put
 * `row` on the element that holds the answers and spread `guard` on it, or on
 * an ancestor that also holds the choices.
 */
export const useAnswerPress = (request: string | undefined) => {
  const [row, setRow] = useState<HTMLElement | null>(null)
  const since = useRef(Number.POSITIVE_INFINITY)
  const look = useRef<() => void>(() => {})

  useLayoutEffect(() => { since.current = Date.now() }, [request])

  useLayoutEffect(() => {
    if (request === undefined || !row) return
    let clipped = false
    let away = false
    const check = (): void => {
      const seen = !clipped && !document.hidden && (row.checkVisibility?.({ visibilityProperty: true }) ?? true)
      if (seen && away) since.current = Date.now()
      away = !seen
    }
    look.current = check
    check()
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
      clipped = entries.at(-1)?.isIntersecting === false
      check()
    })
    observer?.observe(row)
    document.addEventListener('visibilitychange', check)
    // A tab or panel put behind another is often only `visibility: hidden`.
    const timer = typeof row.checkVisibility === 'function' ? window.setInterval(check, LOOK_MS) : undefined
    return () => {
      observer?.disconnect()
      document.removeEventListener('visibilitychange', check)
      window.clearInterval(timer)
      look.current = () => {}
    }
  }, [request, row])

  const answering = (event: MouseEvent): boolean => Boolean((event.target as Element).closest?.(ANSWERS))
  const early = (pressed: number | null): boolean => {
    look.current()
    const from = since.current + ANSWER_SETTLE_MS
    return Date.now() < from || (pressed !== null && pressed < from)
  }
  const guard = request === undefined ? {} : {
    // A press that is not taken must not move the focus onto the answer, where the next space bar would give it.
    onMouseDownCapture: (event: MouseEvent) => { if (answering(event) && early(null)) event.preventDefault() },
    onClickCapture: (event: MouseEvent) => {
      if (event.detail === 0 || !answering(event) || !early(downAt)) return
      event.preventDefault()
      event.stopPropagation()
    },
  }
  return { row: setRow, guard }
}
