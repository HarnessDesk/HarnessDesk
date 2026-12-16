/**
 * The dismissal contract: how something that takes the screen gets the
 * floating things under it out of the way, and who answers one Escape.
 *
 * Two questions, one contract, because the bugs behind them are one bug — a
 * layer that floats without taking part. A menu left open over a window paints
 * across a surface it cannot be clicked through; a window that answers Escape
 * ahead of the menu open inside it closes both on one press. So the rules live
 * here, once, rather than in each surface's own `document` listener, which is
 * where they were and where they disagreed.
 *
 * Deliberately free of React and of the app: the primitives are a subscribe and
 * a push, so a component anywhere can take part — including the canonical Base
 * UI menus and popovers in `design/`, which cannot reach feature components.
 */

/**
 * "Something took the screen." A modal announces itself so every floating
 * panel closes, because a panel outranks the modal layer by design and
 * would otherwise be painted over a dialog it cannot be clicked through.
 */
export const DISMISS_OVERLAYS = 'hd:dismiss-overlays'

export interface DismissDetail {
  /**
   * For a caller that gives focus back, when it goes, to what had it when it
   * came: a menu holding focus hands it to its trigger first. The floating
   * sidebar asks; Settings and Usage do not, because their modal destination
   * now takes and contains focus itself. Returning focus to a covered menu
   * trigger would race that transfer.
   */
  readonly returnFocus?: boolean
}

/**
 * Called by anything that takes the whole window — a dialog, a palette — and
 * by a sidebar laid over a narrow window's conversation, both ways.
 */
export const dismissOverlays = ({ returnFocus = false }: DismissDetail = {}): void => {
  document.dispatchEvent(new CustomEvent(DISMISS_OVERLAYS, { detail: { returnFocus } }))
}

/** Hears the dismissal until the function it answers with is called. */
export const onDismissOverlays = (handler: (detail: DismissDetail) => void): (() => void) => {
  const listen = (event: Event): void => {
    handler((event as CustomEvent<DismissDetail | null>).detail ?? {})
  }
  document.addEventListener(DISMISS_OVERLAYS, listen)
  return () => document.removeEventListener(DISMISS_OVERLAYS, listen)
}

/* ------------------------------------------------------------------ Escape */

/**
 * Every surface that answers Escape, the one on top last.
 *
 * "One Escape closes one thing" is only true if the surfaces agree an order,
 * and listeners on a node run in the order they were *added* — which is the
 * order things opened, not the order they are stacked. Settings registered its
 * handler when the window mounted and a menu opened inside it registered later,
 * so the window answered first, found nothing spent, and closed itself along
 * with the menu (#206). A stack read from the top is what `Dialog` already does
 * among dialogs; this is the same list for the surfaces outside it.
 *
 * A surface answers `true` when it took the key, and `false` to pass it down —
 * for one that is on the stack but has nothing to close.
 */
const SURFACES: Array<() => boolean> = []

/**
 * The one listener: on the window, in the bubble phase, registered as this
 * module is evaluated rather than when a surface opens. Both halves are
 * load-bearing.
 *
 *   On the window, bubbling, it runs after every listener on `document`, which
 *   is where menus put theirs. A menu spends the key with `preventDefault` and
 *   is therefore heard first, whenever it happened to open.
 *
 *   At module scope, it precedes every listener a component adds in an effect.
 *   The approval card and the floating sidebar stand aside for a key something
 *   else has spent, and they can only do that if the thing spending it has
 *   already run. Registered on first use, this would sit after whichever of
 *   them opened earlier — and Escape over an open Settings window would deny a
 *   command nobody can see.
 */
const onKeyDown = (event: KeyboardEvent): void => {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  // Said out loud, so whatever this covers — a sidebar floating under it,
  // an approval pending in the pane behind it — knows the key is gone.
  if (answerEscape()) event.preventDefault()
}

/**
 * Offers one Escape to the open surfaces, top first, and says whether one took
 * it. A field that gives Escape a meaning of its own — the composer stops a
 * turn on it — asks here first, so a find bar left open over the transcript
 * closes before anything is stopped: one Escape closes one thing, and the
 * thing on screen goes before the work behind it.
 */
export const answerEscape = (): boolean => {
  for (let at = SURFACES.length - 1; at >= 0; at -= 1) {
    if (SURFACES[at]?.() === true) return true
  }
  return false
}

/**
 * A native `<select>` whose popup is open.
 *
 * The platform draws that popup outside the page and closes it on Escape
 * without spending the key: the same keydown still arrives here, on the
 * select, with `defaultPrevented` false. Every Escape surface and the page
 * departure (`App`'s Settings handler) then read it as an Escape over nothing
 * and closed the window under the popup. Nothing in the DOM says the popup is
 * open, so the press that opened it is remembered instead, and the Escape
 * that closes it goes no further than the select.
 */
let openSelect: HTMLSelectElement | null = null
const singleSelect = (target: EventTarget | null): HTMLSelectElement | null =>
  target instanceof HTMLSelectElement && !target.multiple && target.size <= 1 ? target : null
const opensSelect = (event: KeyboardEvent): boolean =>
  event.key === ' ' || event.key === 'F4' || (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp'))

/** A press that began in the page and has not been released: the gesture that may have opened the popup. */
let pressed = false

const trackSelect = (event: Event): void => {
  const select = singleSelect(event.target)
  if (event.type === 'mousedown') {
    pressed = true
    // A press on the open select's own face closes it again. Only the main
    // button opens one; any other leaves the next Escape to the page.
    const main = event instanceof MouseEvent && event.button === 0
    openSelect = main && select && select !== openSelect && !select.disabled ? select : null
    return
  }
  // Choosing the value already chosen sends no change and keeps focus, so the
  // pointer is what says the popup has gone. While it is open the popup owns
  // the pointer: the page sees neither a release it did not see pressed nor a
  // move with no button held. The release that ends the opening press itself
  // (a click on the face) leaves it open.
  if (event.type === 'mouseup') {
    if (pressed) pressed = false
    else openSelect = null
    return
  }
  if (event.type === 'mousemove') {
    if (event instanceof MouseEvent && event.buttons === 0) { pressed = false; openSelect = null }
    return
  }
  if (event.type === 'change' || event.type === 'focusout') {
    if (select === openSelect) openSelect = null
    return
  }
  if (!(event instanceof KeyboardEvent) || select === null) return
  if (event.key === 'Escape' && select === openSelect) {
    openSelect = null
    // The popup took this key. Stopping it here, in the window's capture
    // phase, keeps it from every listener after — this module's surfaces and
    // the page's own departure — without touching the platform's default.
    event.stopImmediatePropagation()
    return
  }
  if (event.key === 'Enter' || event.key === 'Tab') openSelect = null
  else if (opensSelect(event)) openSelect = openSelect === select ? null : select
}

if (typeof window !== 'undefined') {
  for (const type of ['mousedown', 'mouseup', 'mousemove', 'keydown', 'change', 'focusout']) window.addEventListener(type, trackSelect, true)
  window.addEventListener('keydown', onKeyDown)
}

/**
 * Joins the stack as the surface on top, until the function it answers with is
 * called. `answer` runs only while nothing above it took the key, and says
 * whether it took the key itself.
 */
export const escapeSurface = (answer: () => boolean): (() => void) => {
  SURFACES.push(answer)
  return () => {
    const at = SURFACES.indexOf(answer)
    if (at !== -1) SURFACES.splice(at, 1)
  }
}

/* ------------------------------------------------------------ is one open */

/**
 * Whether a dialog or menu is on screen and so owns the Tab key's focus walk.
 *
 * Read from the DOM because the overlays are Base UI's and hold their own
 * state. A surface that is not showing does not count: anything under
 * `hidden`, `inert` or `aria-hidden`, and the floating sidebar, which is a
 * `role="dialog"` laid over a narrow window but is the app's own navigation,
 * not a thing that took the screen.
 */
export const overlayOpen = (root: ParentNode = document): boolean =>
  [...root.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [aria-modal="true"]')]
    .some(element => !element.closest('[hidden], [inert], [aria-hidden="true"], [data-floating]'))
