import { SURFACE, pressRefused } from './answer-press'

/**
 * Words belong to the box they are written in.
 *
 * A request comes up by itself, often in the middle of a sentence, and its
 * card has keys of its own. So a card asks for the keyboard and gets it once
 * nobody is writing; and what is typed on a card all the same goes back to the
 * box the person was in, with the key that began it. A key that types answers
 * only where no sentence can have meant it (`mayAnswer`), and a digit that may
 * be the first of a sentence waits to see whether a word follows (`holdDigit`).
 */

/** A field a person types into: its keys are text, never an answer. */
export const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'
/* A page in the Browser pane and a terminal say nothing here of whether somebody is in the middle of something. */
const ELSEWHERE = 'webview, .xterm'
const PANE = '[data-pane-id]'

/** Longer than the gap between two words of fluent typing. */
export const PAUSE_MS = 1_000
/** How soon the next letter of a word follows a digit that begins it. */
const FOLLOWS_MS = 400
/** For how long after an answer another digit is the same press, or one for the card that has just gone. */
const ANSWERED_MS = 1_000
/** How long a card must have had the keyboard, when it did not get it by a press. */
const ARRIVED_MS = 500
const LOOK_MS = 100

const CONTROLS = 'button, a[href], summary, [role="button"]'

const within = (at: EventTarget | null, selector: string): HTMLElement | null =>
  at instanceof Element ? at.closest<HTMLElement>(selector) : null
/* The value of a tick, a slider or a choice is no words. */
const hasWords = (field: HTMLElement): boolean => !field.matches('select, [type="checkbox"], [type="radio"], [type="range"]')
  && ('value' in field ? String(field.value) : field.textContent ?? '').trim() !== ''
/** A dialog stands over the card, or it is not in use. */
const covered = (card: Element): boolean => card.closest('[inert], [aria-hidden="true"]') !== null

/* When and where the last word was typed; one clock for the window, so a card
   drawn in place of another, or of one that broke, knows it too. */
let wrote = Number.NEGATIVE_INFINITY
/** The field an input method is still composing in: its digits pick a candidate. */
let composing: Element | null = null
/** The box the keyboard left for a card. */
let left: HTMLElement | null = null
/** When a card got the keyboard, other than by a press on it. */
let arrived = Number.NEGATIVE_INFINITY
let pressedAt = Number.NEGATIVE_INFINITY
let tabbedAt = Number.NEGATIVE_INFINITY
/** The card that took the keyboard from a box by itself: a digit on it may still be meant for the box. */
let took: Element | null = null
/** The digit that waits to see whether a word follows, and what it says if none does. */
let held: { readonly card: Element; readonly digit: string; readonly answer: (() => void) | undefined; readonly timer: ReturnType<typeof setTimeout> } | null = null
let answered = { at: Number.NEGATIVE_INFINITY, digit: '' }

/** A key the input method has is part of a word, whatever it says. */
const composes = (event: KeyboardEvent): boolean =>
  event.isComposing || event.keyCode === 229 || event.key === 'Dead' || event.key === 'Process'

/** Whether a key types something. AltGr arrives as Ctrl and Alt on Windows. */
export const types = (event: KeyboardEvent): boolean => composes(event)
  || (event.key.length === 1 && !event.metaKey && (!event.ctrlKey || event.getModifierState('AltGraph')))

const lately = (at: number, ms: number): boolean => {
  const ago = performance.now() - at
  return ago >= 0 && ago < ms
}

/** Whether a sentence is being written: the last word is a moment ago, or half composed. */
export const writing = (): boolean => {
  const field = within(document.activeElement, TYPING)
  if (field && composing === field) return true
  return lately(wrote, PAUSE_MS)
}

/** A digit that no sentence was going on before. */
export const startsWithDigit = (event: KeyboardEvent): boolean =>
  /^\d$/.test(event.key) && !composes(event) && !event.ctrlKey && !event.altKey && !event.metaKey && !writing()

/** Whether a digit may answer a card: nobody is writing, and the card has had the keyboard for a moment. */
export const mayAnswer = (event: KeyboardEvent): boolean =>
  startsWithDigit(event) && !lately(arrived, ARRIVED_MS)

/** The box a card's words are for: the one the person was in, but never one of another chat. */
const boxOf = (card: Element): HTMLElement | null => {
  const pane = card.closest(PANE), theirs = left?.closest(PANE)
  // The field they left may be gone, as a waiting message's is once it is sent.
  const box = left?.isConnected && (!theirs || theirs === pane) ? left : pane?.querySelector<HTMLElement>('[data-slot="composer-text"]')
  return box?.isConnected && !box.closest('[inert], [hidden], [data-hidden]') ? box : null
}

const letGo = (): typeof held => {
  const was = held
  clearTimeout(held?.timer)
  held = null
  return was
}

/** The next key has come: the digit before it was the start of a word, or was not meant. */
const followed = (event: KeyboardEvent): void => {
  if (!held || event.metaKey || event.ctrlKey && !types(event) || ['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock'].includes(event.key)) return
  if (event.repeat) { event.preventDefault(); return }
  const { card, digit } = letGo()!
  // The space bar on a choice or a button presses it, and is no word.
  const box = types(event) && !(event.key === ' ' && within(event.target, CONTROLS)) ? boxOf(card) : null
  if (!(box instanceof HTMLTextAreaElement || box instanceof HTMLInputElement) || box.selectionEnd === null) return
  box.setRangeText(digit, box.selectionStart ?? box.selectionEnd, box.selectionEnd, 'end')
  box.dispatchEvent(new Event('input', { bubbles: true }))
}

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (event) => {
    followed(event)
    if (event.key === 'Tab') tabbedAt = performance.now()
    const digit = /^\d$/.test(event.key) && !composes(event)
    // The second half of an answer, or one for the next card before anybody can have read it.
    if (digit && (event.repeat ? event.key === answered.digit : lately(answered.at, ANSWERED_MS))) { event.preventDefault(); return }
    if (types(event)) answered = { at: Number.NEGATIVE_INFINITY, digit: '' }
    const field = within(event.target, TYPING)
    // On a card a digit may be an answer; the card says when it was not (`backToWords`).
    if (field ? event.key !== 'Escape' && event.key !== 'Tab' : types(event) && !digit && event.key !== ' ') wrote = performance.now()
  }, true)
  // Dictated, or pasted from a menu: words that come with no key.
  window.addEventListener('input', (event) => { if (within(event.target, TYPING)) wrote = performance.now() }, true)
  window.addEventListener('compositionstart', (event) => { composing = within(event.target, TYPING) }, true)
  window.addEventListener('compositionend', (event) => { composing = null; wrote = performance.now() }, true)
  // After `answer-press` has judged it: a press that was not taken is not a deliberate one.
  window.addEventListener('pointerdown', (event) => {
    letGo()
    tabbedAt = Number.NEGATIVE_INFINITY
    answered = { at: Number.NEGATIVE_INFINITY, digit: '' }
    if (!within(event.target, SURFACE) || pressRefused(event)) return
    took = null
    wrote = Number.NEGATIVE_INFINITY
    arrived = Number.NEGATIVE_INFINITY
    pressedAt = performance.now()
  }, true)
  window.addEventListener('focusin', (event) => {
    const card = within(event.target, SURFACE)
    took = null
    if (!card) { left = null; return }
    const from = within(event.relatedTarget, `${TYPING}, webview`)
    if (from && !card.contains(from)) left = from
    if (event.target !== card) return
    if (!lately(pressedAt, ARRIVED_MS)) {
      arrived = performance.now()
      // From words it is never taken, so there and with Tab the person went to it.
      if (from?.matches(TYPING) && !hasWords(from) && !lately(tabbedAt, ARRIVED_MS)) took = card
    }
    pressedAt = Number.NEGATIVE_INFINITY
  }, true)
}

const asking = new Map<HTMLElement, () => void>()

/**
 * Gives a card the keyboard as soon as nobody is writing: at once, or when the
 * sentence has paused. It never takes it from words that are not sent yet, from
 * a page or a terminal, nor out of a dialog that stands over it; it waits, and
 * a press or Tab gets there meanwhile. The way back is for when the card goes: the keyboard
 * returns to where it was (`handBack`), unless the person has taken it
 * somewhere else.
 */
export const askForKeyboard = (card: HTMLElement, handBack: boolean): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let from: Element | null = null
  const ask = (): void => {
    clearTimeout(timer)
    const at = document.activeElement
    const box = card.contains(at) ? null : within(at, TYPING)
    if (covered(card) || within(at, ELSEWHERE) || box && (hasWords(box) || writing())) {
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
  const box = boxOf(card)
  if (event.key === ' ' && (within(event.target, CONTROLS) || !(box && hasWords(box)))) return
  wrote = performance.now()
  if (!box) return
  box.focus()
  for (const [one, ask] of asking) if (card.contains(one)) ask()
}

/**
 * A digit on a card. It answers at once where the person went to the card. Where
 * the card took the keyboard by itself, "2. bump the version" begins the same
 * way as an answer does, so the digit waits a moment for what follows: a word
 * takes it along to the box, and nothing lets it answer. With no `answer` (a
 * question has no numbers) it never goes back alone, to be sent as a message.
 */
export const holdDigit = (card: Element, event: KeyboardEvent, answer?: () => void): void => {
  event.preventDefault()
  letGo()
  const say = answer && ((): void => { answered = { at: performance.now(), digit: event.key }; answer() })
  if (say && !(took && card.contains(took))) { say(); return }
  held = { card, digit: event.key, answer: say, timer: setTimeout(() => letGo()?.answer?.(), FOLLOWS_MS) }
}
