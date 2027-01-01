/**
 * Every key the window itself answers to.
 *
 * One table, read by two places: the handler in the app shell dispatches from
 * it, and the Keyboard shortcuts page prints it. Before this they were two
 * lists, which is the arrangement where a page confidently documents a key
 * that stopped working three commits ago.
 *
 * Keys inside a component — Escape in a dialog, ↑ in the composer — are not
 * here. They belong to whatever has focus, and a global table that claimed
 * them would be lying about who wins.
 *
 * Two of these chords are owned by a surface as well as by the window. The
 * browser pane steps its page's history on ⌘[ and ⌘], and the file editor
 * outdents and indents on the same pair — CodeMirror's `defaultKeymap` binds
 * `Mod-[` and `Mod-]`. Both say so the way the DOM says it: the pane stops
 * the event in the capture phase, so it never reaches the window's handler at
 * all, and the editor marks it handled, so it arrives with `defaultPrevented`
 * set. `shortcutFor` answers null for that second case, which is what keeps
 * ⌘[ from outdenting a line *and* navigating away from the file it was typed
 * in.
 *
 * Having focus is not the claim; answering the key is. A composer, a filter
 * box, any plain input or textarea binds neither bracket, so the event
 * arrives unmarked and the window still answers — which is the whole point of
 * giving back and forward a key that no width can fold away.
 */

export interface Shortcut {
  /** The action name `run()` dispatches on. */
  readonly action: string
  readonly label: string
  /** The letter or punctuation, lower-case; matched against `event.key`. */
  readonly key: string
  /** A Control chord even on macOS, where Command otherwise owns window keys. */
  readonly controlOnly?: boolean
  /**
   * The physical key code, used where a modifier changes the reported key —
   * and for a digit, where the layout does: AZERTY's number row reports `&`
   * for `Digit1` without Shift (#2552).
   */
  readonly code?: string
  /** Whether Shift is part of the chord. Absent means it must not be held. */
  readonly shift?: boolean
  /** Whether Option is part of the chord. Absent means it must not be held. */
  readonly alt?: boolean
  /**
   * Answered only when focus is outside a text field. A chord a field already
   * owns — ⇧⌘↑ selects to the start of the text — stays the field's.
   */
  readonly outsideFields?: boolean
  /** Which group it belongs to on the shortcuts page. */
  readonly group: 'Sessions' | 'Window' | 'Finding things'
}

export const SHORTCUTS: readonly Shortcut[] = [
  { action: 'new-team', label: 'New Team…', key: 'n', shift: true, group: 'Sessions' },
  { action: 'new-session', label: 'New session', key: 'n', group: 'Sessions' },
  { action: 'open-folder', label: 'Open folder…', key: 'o', group: 'Sessions' },
  { action: 'close-pane', label: 'Close the focused pane', key: 'w', group: 'Sessions' },
  /* The notice's Undo, from the keyboard and after the notice has left. Text with something to
     undo keeps the chord, and so does a terminal (`textKeepsUndo`). */
  { action: 'take-back', label: 'Undo the last archive or removal', key: 'z', group: 'Sessions' },
  /* Walk the sidebar's order from the keyboard (#2352): ⌥⌘↑ and ⌥⌘↓ for the
     conversation before and after, ⌘1–⌘9 for the nth. The arrows carry Option
     because ⌘↑ and ⌘↓ already move a text field's caret to either end of what
     it holds. The digits are plain ⌘, a browser's own "nth tab" chord, and sit
     beside the ⌥⌘1–4 tile focus rows without sharing a chord with them. */
  { action: 'conversation-previous', label: 'Previous conversation', key: 'arrowup', code: 'ArrowUp', alt: true, group: 'Sessions' },
  { action: 'conversation-next', label: 'Next conversation', key: 'arrowdown', code: 'ArrowDown', alt: true, group: 'Sessions' },
  /* The next one waiting on you, then the unread ones (#2352's walk, filtered). */
  { action: 'conversation-needs-you', label: 'Next conversation that needs you', key: 'u', shift: true, group: 'Sessions' },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n): Shortcut => ({ action: `conversation-${n}`, label: `Go to conversation ${n}`, key: String(n), code: `Digit${n}`, group: 'Sessions' })),
  /* The conversation you were just in (#2352's companion): Control-Tab returns to
     it, and Tab again while Control stays held walks further back. Control on
     every platform, as in an editor's tab switcher — ⌘Tab belongs to the
     system, and Control-Tab has no meaning in a text field. ⇧ walks the other
     way. */
  { action: 'recent-conversation', label: 'Recent conversation', key: 'tab', code: 'Tab', controlOnly: true, group: 'Sessions' },
  { action: 'recent-conversation-forward', label: 'Recent conversation, the other way', key: 'tab', code: 'Tab', controlOnly: true, shift: true, group: 'Sessions' },
  { action: 'toggle-terminal', label: 'Show or hide Terminal', key: '`', controlOnly: true, group: 'Window' },
  /* The way back to the message box from the terminal, or any panel, without the mouse. A
     terminal keeps Tab and a lone Escape for the shell, and passes a ⌘ chord through, so ⌘J
     reaches the window from a focused shell; no shell or editor here binds it. */
  { action: 'focus-composer', label: 'Go to the message box', key: 'j', group: 'Window' },
  { action: 'ask-in-chat', label: 'Quote in message', key: 'l', group: 'Window' },
  { action: 'toggle-editor-mode', label: 'Switch Conversation and Editor mode', key: 'g', group: 'Window' },
  { action: 'toggle-sidebar', label: 'Show or hide the sidebar', key: 'b', group: 'Window' },
  /* Back and forward through what the middle has shown. The lead's arrows
     are the other route; narrow windows keep them in the floating sidebar.
     The pair also needs a way in that no width can take. ⌘[ and ⌘] because
     that is what a browser binds them to, and because the browser pane
     already answers to them for its own page: its handler runs in the
     capture phase and stops the event, so a focused page still wins. */
  { action: 'nav-back', label: 'Back', key: '[', group: 'Window' },
  { action: 'nav-forward', label: 'Forward', key: ']', group: 'Window' },
  { action: 'tile-1', label: 'Focus tile 1', key: '1', code: 'Digit1', alt: true, group: 'Window' },
  { action: 'tile-2', label: 'Focus tile 2', key: '2', code: 'Digit2', alt: true, group: 'Window' },
  { action: 'tile-3', label: 'Focus tile 3', key: '3', code: 'Digit3', alt: true, group: 'Window' },
  { action: 'tile-4', label: 'Focus tile 4', key: '4', code: 'Digit4', alt: true, group: 'Window' },
  { action: 'tile-expand', label: 'Expand or return the focused tile', key: 'enter', code: 'Enter', alt: true, group: 'Window' },
  { action: 'show-changes', label: 'Show changes', key: 'd', shift: true, group: 'Window' },
  { action: 'settings', label: 'Settings', key: ',', group: 'Window' },
  /* Settings › Appearance › Text size, a step at a time. */
  { action: 'zoom-in', label: 'Make everything larger', key: '=', group: 'Window' },
  { action: 'zoom-out', label: 'Make everything smaller', key: '-', group: 'Window' },
  { action: 'zoom-reset', label: 'Actual size', key: '0', code: 'Digit0', group: 'Window' },
  { action: 'usage', label: 'Dashboard', key: 'u', group: 'Window' },
  { action: 'palette', label: 'Command palette', key: 'k', group: 'Finding things' },
  { action: 'find', label: 'Find in conversation', key: 'f', group: 'Finding things' },
  /* Step through the messages you sent, from where the transcript is scrolled
     to. ⇧⌘↑ and ⇧⌘↓ because ⌥⌘↑ and ⌥⌘↓ already walk the sidebar, because ⌘↑
     alone is the system's "to the top" and ↑ alone is the composer's history.
     Inside a text field the same chord selects to either end, so there it is
     the field's. */
  { action: 'prompt-previous', label: 'Previous message you sent', key: 'arrowup', code: 'ArrowUp', shift: true, outsideFields: true, group: 'Finding things' },
  { action: 'prompt-next', label: 'Next message you sent', key: 'arrowdown', code: 'ArrowDown', shift: true, outsideFields: true, group: 'Finding things' },
  { action: 'go-to-file', label: 'Go to file in Editor mode', key: 'p', group: 'Finding things' },
]

/**
 * The chord a key event is, or null when it is not ours to answer.
 *
 * `metaKey || ctrlKey` rather than platform detection: this app is macOS
 * today, and a Linux build with Control would otherwise silently answer to
 * nothing at all.
 *
 * `defaultPrevented` is the other half of the question. A window-wide chord
 * runs on top of whatever has focus, so the one thing it must not do is fire
 * a second meaning onto a key the focused surface has already spent. The flag
 * is the DOM's own record of that, set by anything that handled the event —
 * no list of surfaces to keep up to date, and nothing here that names the
 * editor. Optional because most callers build the chord by hand; absent reads
 * as unhandled, which is what a synthesised chord is.
 */
export const shortcutFor = (event: {
  readonly key: string
  readonly metaKey: boolean
  readonly ctrlKey: boolean
  readonly shiftKey: boolean
  readonly altKey: boolean
  readonly code?: string
  readonly defaultPrevented?: boolean
  readonly getModifierState?: (key: string) => boolean
}): Shortcut | null => {
  if (event.defaultPrevented) return null
  if (!(event.metaKey || event.ctrlKey)) return null
  // On Windows AltGr arrives as Ctrl+Alt, and AltGr with a digit is how
  // several keyboards type a character (Spanish ¡ @ #, Portuguese £ §). That
  // is typing, never one of our chords.
  if (event.altKey && !event.metaKey && event.getModifierState?.('AltGraph')) return null
  const key = event.key.toLowerCase()
  const chord = (shortcut: Shortcut): boolean =>
    (!shortcut.controlOnly || event.ctrlKey && !event.metaKey) &&
    Boolean(shortcut.alt) === event.altKey &&
    Boolean(shortcut.shift) === event.shiftKey
  return (
    SHORTCUTS.find((shortcut) => chord(shortcut) && (shortcut.alt ? event.code === shortcut.code : shortcut.key === key))
    // A digit chord falls back to the physical key, so ⌘1–9 work on layouts
    // whose number row types punctuation (#2552). Only after every reported
    // key has had its chance: AZERTY's Digit6 is `-`, and ⌘- stays Smaller.
    ?? SHORTCUTS.find((shortcut) => chord(shortcut) && !shortcut.alt && shortcut.code?.startsWith('Digit') === true && event.code === shortcut.code)
    ?? null
  )
}

/** Whether a key event's target is somewhere text is typed. */
export const inTextField = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement
  && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target.isContentEditable
    || target.closest('[contenteditable]:not([contenteditable="false"])') !== null)

/** Whether the window answers this chord where it was typed. */
export const answersAt = (shortcut: Shortcut, target: EventTarget | null): boolean =>
  !(shortcut.outsideFields && inTextField(target))

/** One part per keycap: modifier glyphs and a whole named key. */
export const chordParts = (shortcut: Shortcut): readonly string[] => {
  const named: Readonly<Record<string, string>> = { enter: '↵', arrowup: '↑', arrowdown: '↓' }
  const key = named[shortcut.key]
    ?? (shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key.charAt(0).toUpperCase() + shortcut.key.slice(1).toLowerCase())
  return [...(shortcut.alt ? ['⌥'] : []), ...(shortcut.shift ? ['⇧'] : []), shortcut.controlOnly ? '⌃' : '⌘', key]
}

/** How a chord is written where a person reads it: ⌥⌘1, ⇧⌘D, ⌘,. */
export const chordOf = (shortcut: Shortcut): string => chordParts(shortcut).join('')
