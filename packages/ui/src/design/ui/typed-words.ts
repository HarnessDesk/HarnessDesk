import { SURFACE, pressRefused } from './answer-press'

/**
 * Words belong to the box they are written in.
 *
 * A request comes up by itself, often in the middle of a sentence, and its
 * card has keys of its own. So a card asks for the keyboard and gets it once
 * nobody is writing; and what is typed on a card all the same goes back to the
 * box the person was in, with the key that began it. A key that types answers
 * only where no sentence can have meant it (`mayAnswer`).
 */

/** A field a person types into: its keys are text, never an answer. */
export const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'
/* A page in the Browser pane is somebody's box too, though it says nothing of its keys here. */
const PAGE = 'webview'

/** Longer than the gap between two words of fluent typing. */
export const PAUSE_MS = 1_000
/** The same where words stand in the box unsent: a person stops to think there. */
export const UNFINISHED_MS = 3_000
/** How long a card must have had the keyboard, when it did not get it by a press. */
const ARRIVED_MS = 500
const LOOK_MS = 100

const CONTROLS = 'button, a[href], summary, [role="button"]'

const within = (at: EventTarget | null, selector: string): HTMLElement | null =>
  at instanceof Element ? at.closest<HTMLElement>(selector) : null
const hasWords = (field: HTMLElement): boolean =>
  ('value' in field ? String(field.value) : field.textContent ?? '').trim() !== ''

/* When and where the last word was typed; one clock for the window, so a card
   drawn in place of another, or of one that broke, knows it too. */
let wrote: { at: number; on: Element | null } = { at: Number.NEGATIVE_INFINITY, on: null }
/** The field an input method is still composing in: its digits pick a candidate. */
let composing: Element | null = null
/** The box the keyboard left for a card. */
let left: HTMLElement | null = null
/** When a card got the keyboard, other than by a press on it. */
let arrived = Number.NEGATIVE_INFINITY
let pressedAt = Number.NEGATIVE_INFINITY

/** A key the input method has is part of a word, whatever it says. */
const composes = (event: KeyboardEvent): boolean =>
  event.isComposing || event.keyCode === 229 || event.key === 'Dead' || event.key === 'Process'

/** Whether a key types something. AltGr arrives as Ctrl and Alt on Windows. */
export const types = (event: KeyboardEvent): boolean => composes(event)
  || (event.key.length === 1 && !event.metaKey && (!event.ctrlKey || event.getModifierState('AltGraph')))

/** Whether a sentence is being written: the last key is a moment ago, longer where its words stand unsent. */
export const writing = (): boolean => {
  const field = within(document.activeElement, TYPING)
  if (field && composing === field) return true
  const ago = performance.now() - wrote.at
  return ago >= 0 && ago < (field && field === wrote.on && hasWords(field) ? UNFINISHED_MS : PAUSE_MS)
}

/** Whether a key that types may answer a card: nobody is writing, and the card has had the keyboard for a moment. */
export const mayAnswer = (event: KeyboardEvent): boolean =>
  !composes(event) && !writing() && !(performance.now() - arrived < ARRIVED_MS)

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (event) => {
    const field = within(event.target, TYPING)
    // On a card a digit may be an answer; the card says when it was not (`backToWords`).
    if (field ? event.key !== 'Escape' && event.key !== 'Tab' : types(event) && !/^[\d ]$/.test(event.key)) wrote = { at: performance.now(), on: field }
  }, true)
  window.addEventListener('compositionstart', (event) => { composing = within(event.target, TYPING) }, true)
  window.addEventListener('compositionend', (event) => { composing = null; wrote = { at: performance.now(), on: within(event.target, TYPING) } }, true)
  // After `answer-press` has judged it: a press that was not taken is not a deliberate one.
  window.addEventListener('pointerdown', (event) => {
    if (!within(event.target, SURFACE) || pressRefused(event)) return
    wrote = { at: Number.NEGATIVE_INFINITY, on: null }
    arrived = Number.NEGATIVE_INFINITY
    pressedAt = performance.now()
  }, true)
  window.addEventListener('focusin', (event) => {
    const card = within(event.target, SURFACE)
    if (!card) { left = null; return }
    const from = within(event.relatedTarget, `${TYPING}, ${PAGE}`)
    if (from && !card.contains(from)) left = from
    if (event.target !== card) return
    if (!(performance.now() - pressedAt < ARRIVED_MS)) arrived = performance.now()
    pressedAt = Number.NEGATIVE_INFINITY
  }, true)
}

const asking = new Map<HTMLElement, () => void>()

/**
 * Gives a card the keyboard as soon as nobody is writing: at once, or when the
 * sentence has paused. The way back is for when the card goes: the keyboard
 * returns to where it was (`handBack`), unless the person has taken it
 * somewhere else.
 */
export const askForKeyboard = (card: HTMLElement, handBack: boolean): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let from: Element | null = null
  const ask = (): void => {
    clearTimeout(timer)
    const at = document.activeElement
    if (writing() && within(at, TYPING) && !card.contains(at)) {
      timer = setTimeout(() => { if (!card.contains(document.activeElement)) ask() }, LOOK_MS)
      return
    }
    if (!card.contains(at)) from = at
    card.focus()
  }
  asking.set(card, ask)
  ask()
  return () => {
    clearTimeout(timer)
    asking.delete(card)
    const at = document.activeElement
    if (handBack && from instanceof HTMLElement && (!at || at === document.body || card.contains(at))) from.focus()
  }
}

/**
 * A key that types was pressed on a card and is not its answer: it belongs to
 * the box the person was in, so the keyboard goes back there before the key
 * types. A card that had asked for the keyboard asks again. A space alone
 * begins no sentence, and on a button it presses it.
 */
export const backToWords = (card: Element, event: KeyboardEvent): void => {
  if (event.key === ' ' && (within(event.target, CONTROLS) || !(left && hasWords(left)))) return
  wrote = { at: performance.now(), on: left }
  if (!left?.isConnected || left.closest('[inert], [hidden], [data-hidden]')) return
  // A page's keys are not heard here, so nobody could tell when to ask again.
  const page = left.matches(PAGE)
  left.focus()
  if (!page) for (const [one, ask] of asking) if (card.contains(one)) ask()
}
