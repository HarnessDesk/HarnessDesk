/**
 * Whether ⌘Z belongs to the text the keyboard is in.
 *
 * The window's ⌘Z takes back an archive or a removal, and must never take the
 * key from text with something to undo. A browser does not say what a field
 * can undo, only whether anything on the page can, so each field is watched
 * for the person's own edits.
 */

/** The value each field held after the person last edited it. */
const edited = new WeakMap<Element, string>()

export const watchTyping = (): (() => void) => {
  const note = ({ target }: Event): void => {
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) edited.set(target, target.value)
  }
  document.addEventListener('input', note, true)
  return () => document.removeEventListener('input', note, true)
}

const WITHOUT_TEXT: ReadonlySet<string> = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit'])

/**
 * A code editor that says it has nothing to undo (`data-undo-empty`). It
 * claims the key either way, so the window has to ask before the editor does.
 */
export const emptyEditor = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest('[data-undo-empty="true"]') !== null

export const textKeepsUndo = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false
  // A shell's line cannot be seen from here, and elsewhere Ctrl+Z suspends it.
  if (target.closest('.xterm')) return true
  if (emptyEditor(target)) return false
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement && !WITHOUT_TEXT.has(target.type)) {
    const left = edited.get(target)
    // Never edited, or emptied by the app since, as a sent message is: undo brings nothing back.
    if (left === undefined || target.value === '' && left !== '') return false
    // False once everything on the page has been undone.
    return document.queryCommandEnabled?.('undo') !== false
  }
  return target.isContentEditable || target.closest('[contenteditable]:not([contenteditable="false"])') !== null
}
