import { StateEffect, StateField, type Extension } from '@codemirror/state'
import { EditorView, GutterMarker, ViewPlugin, gutter, keymap } from '@codemirror/view'

/**
 * The visible way in to a note on a change, in the editor's Changes view: a
 * small "+" in its own gutter beside the line the pointer is over, and beside
 * the line the cursor is on, so the keyboard has it too (⌥⌘N, named in its
 * title). Pressing it picks that line — or keeps a pick that already covers
 * it — and asks for the note, which the pane writes through the same floating
 * action a text selection offers.
 */

/** The key that opens a note on the picked lines, or on the cursor's line. */
export const NOTE_KEY = 'Mod-Alt-n'
export const NOTE_KEY_LABEL = '⌥⌘N'

const hover = StateEffect.define<number | null>()
const hovered = StateField.define<number | null>({
  create: () => null,
  update: (line, transaction) => {
    for (const effect of transaction.effects) if (effect.is(hover)) return effect.value
    return line === null || !transaction.docChanged ? line : null
  },
})

class NoteMarker extends GutterMarker {
  override eq(other: GutterMarker): boolean { return other instanceof NoteMarker }
  override toDOM(view: EditorView): Node {
    const mark = view.dom.ownerDocument.createElement('span')
    mark.className = 'cm-noteHere'
    mark.textContent = '+'
    mark.title = `Add a note on this line for the agent (${NOTE_KEY_LABEL})`
    mark.setAttribute('aria-hidden', 'true')
    return mark
  }
}
const marker = new NoteMarker()

/**
 * Picks the lines a note will be on: a selection that already covers `line`
 * stays as it is; otherwise the line itself is picked, as its number would.
 */
export const pickForNote = (view: EditorView, line: { readonly from: number; readonly to: number }): void => {
  const current = view.state.selection.main
  if (!current.empty && current.from <= line.to && current.to >= line.from) return
  view.dispatch({ selection: { anchor: line.from, head: Math.min(line.to + 1, view.state.doc.length) }, userEvent: 'select.pointer' })
}

/** The start of the line the cursor is on, or the first line of a pick. */
const cursorLine = (view: EditorView): number => {
  const main = view.state.selection.main
  return view.state.doc.lineAt(main.empty ? main.head : main.from).from
}

export const noteGutter = (onNote: () => void): Extension => [
  hovered,
  ViewPlugin.define(view => {
    const move = (event: MouseEvent): void => {
      const block = view.lineBlockAtHeight(event.clientY - view.documentTop)
      const line = view.state.doc.lineAt(block.from).from
      if (view.state.field(hovered) !== line) view.dispatch({ effects: hover.of(line) })
    }
    const leave = (): void => { if (view.state.field(hovered) !== null) view.dispatch({ effects: hover.of(null) }) }
    view.dom.addEventListener('mousemove', move)
    view.dom.addEventListener('mouseleave', leave)
    return { destroy: () => { view.dom.removeEventListener('mousemove', move); view.dom.removeEventListener('mouseleave', leave) } }
  }),
  gutter({
    class: 'cm-noteGutter',
    lineMarker: (view, line) => {
      const at = view.state.doc.lineAt(line.from).from
      return at === view.state.field(hovered) || at === cursorLine(view) ? marker : null
    },
    lineMarkerChange: update => update.selectionSet || update.startState.field(hovered) !== update.state.field(hovered),
    domEventHandlers: {
      mousedown: (view, line, event) => {
        if (!(event instanceof MouseEvent) || event.button !== 0) return false
        event.preventDefault()
        view.focus()
        pickForNote(view, view.state.doc.lineAt(line.from))
        onNote()
        return true
      },
    },
  }),
  keymap.of([{
    key: NOTE_KEY,
    preventDefault: true,
    run: view => {
      pickForNote(view, view.state.doc.lineAt(cursorLine(view)))
      onNote()
      return true
    },
  }]),
  EditorView.theme({
    '.cm-noteGutter .cm-gutterElement': { cursor: 'pointer', paddingInline: 'var(--hd-space-0-5)' },
    '.cm-noteHere': {
      display: 'inline-block',
      minWidth: '1.2em',
      textAlign: 'center',
      borderRadius: 'var(--hd-radius-sm)',
      background: 'var(--hd-primary)',
      color: 'var(--hd-primary-foreground)',
      fontWeight: 'var(--hd-weight-semibold)',
    },
  }),
]
