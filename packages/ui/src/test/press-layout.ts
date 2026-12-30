import { act } from 'react'
import { vi } from 'vitest'

/*
 * jsdom lays nothing out. This gives every button and field a place of its own
 * and a hit test over them, which is what a press is judged against
 * (`design/ui/answer-press.ts`). Frames are vitest's fake ones: nothing is
 * painted until the test's time runs.
 */
const CONTROLS = 'button, input, textarea'

export const layout = {
  /** Moves every control, as a row wrapped anew would. */
  shift: 0,
  /** A dialog stands over everything. */
  covered: false,
  /** Where a control stands, when its order in the document is not where it is. */
  place: null as ((element: Element) => { x: number; y: number; width?: number; height?: number }) | null,
}

/**
 * Forgets what the test before this one typed and pressed: each has a clock of
 * its own, and the window keeps one memory (`design/ui/typed-words.ts`). A press
 * on a card is what ends a sentence, and the focus after it uses it up.
 */
export const nothingTyped = (): void => {
  const card = document.createElement('div')
  card.dataset['slot'] = 'approval-card'
  document.body.appendChild(card)
  for (const type of ['pointerdown', 'focusin']) card.dispatchEvent(new Event(type, { bubbles: true }))
  card.remove()
}

export const installLayout = (): void => {
  vi.useFakeTimers()
  nothingTyped()
  // The press before this one was another test's: this one is nowhere near it.
  window.dispatchEvent(new MouseEvent('pointerdown', { clientX: -1000, clientY: -1000 }))
  layout.shift = 0
  layout.covered = false
  layout.place = null
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const { x: from, y, width = 80, height = 30 } = layout.place?.(this) ?? { x: [...document.querySelectorAll(CONTROLS)].indexOf(this) * 100, y: 0 }
    const x = from + layout.shift
    return { x, y, left: x, top: y, right: x + width, bottom: y + height, width, height, toJSON: () => ({}) } as DOMRect
  })
  document.elementFromPoint = (x, y) => layout.covered ? document.body : [...document.querySelectorAll(CONTROLS)].find((element) => {
    const box = element.getBoundingClientRect()
    return x >= box.left && x < box.right && y >= box.top && y < box.bottom
  }) ?? null
}

export const removeLayout = (): void => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  delete (document as { elementFromPoint?: unknown }).elementFromPoint
  delete (document as { hidden?: boolean }).hidden
}

export const wait = (ms: number): void => { act(() => { vi.advanceTimersByTime(ms) }) }

/** Painted, and stood there long enough. */
export const stood = (): void => wait(700)

/** The same on the real clock, for a test that keeps it, and long enough for what was typed before it to have paused. */
export const settled = (ms = 1_100): Promise<void> => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)) })

export const fire = (target: Element, type: string, detail = 1, timeStamp?: number): MouseEvent => {
  const { left, top, width, height } = target.getBoundingClientRect()
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, detail, clientX: left + width / 2, clientY: top + height / 2 })
  if (timeStamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: timeStamp })
  act(() => { target.dispatchEvent(event) })
  return event
}

export const buttonNamed = (label: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll('button')].find((one) => (one.getAttribute('aria-label') ?? one.textContent) === label)
  if (!found) throw new Error(`no button ${label}`)
  return found
}

/** A press of the pointer, as a browser sends one. */
export const press = (label: string | Element, detail = 1, timeStamp?: number): void => {
  const target = typeof label === 'string' ? buttonNamed(label) : label
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) fire(target, type, detail, timeStamp)
}
