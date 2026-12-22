import { getChunks, getOriginalDoc } from '@codemirror/merge'
import { RangeSetBuilder, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'

const words = Decoration.line({ class: 'cm-wordsLine' })
/** On the line right after a removed block, so the block can be told apart from one that shares nothing with what replaced it. */
const blockWords = Decoration.line({ class: 'cm-wordsBlock' })

/** A change without the text its two sides share at either end; the merge can report some, such as `p\ngone\n` for `p\n`. */
const trimmed = (removed: string, added: string): { readonly removed: string; readonly start: number; readonly end: number } => {
  const most = Math.min(removed.length, added.length)
  let start = 0, tail = 0
  while (start < most && removed[start] === added[start]) start++
  while (tail < most - start && removed[removed.length - 1 - tail] === added[added.length - 1 - tail]) tail++
  return { removed: removed.slice(start, removed.length - tail), start, end: added.length - tail }
}

/**
 * The added lines that keep some of the text they replaced and change the
 * rest, by the merge's own alignment. Only these have changed words: a line
 * that is all new already says so with its ground.
 */
const wordLines = (state: EditorState): DecorationSet => {
  const builder = new RangeSetBuilder<Decoration>()
  const original = getOriginalDoc(state)
  for (const chunk of getChunks(state)?.chunks ?? []) {
    if (chunk.fromA === chunk.toA || chunk.fromB === chunk.toB) continue
    const edits = chunk.changes.map(change => {
      const from = chunk.fromB + change.fromB
      const edit = trimmed(original.sliceString(chunk.fromA + change.fromA, chunk.fromA + change.toA), state.doc.sliceString(from, chunk.fromB + change.toB))
      return { from: from + edit.start, to: from + edit.end, removed: edit.removed }
    })
    const lines: number[] = []
    let index = 0
    for (let at = chunk.fromB; at <= chunk.endB;) {
      const line = state.doc.lineAt(at)
      let kept = '', changed = false, from = line.from
      for (; index < edits.length && edits[index]!.from <= line.to; index++) {
        const edit = edits[index]!
        // With no text on this side, words were taken out of the line, unless whole lines were.
        changed ||= edit.from === edit.to
          ? edit.removed !== '' && !edit.removed.includes('\n')
          : Math.max(edit.from, line.from) < Math.min(edit.to, line.to)
        kept += line.text.slice(from - line.from, Math.max(from, edit.from) - line.from)
        from = Math.max(from, Math.min(edit.to, line.to))
        if (edit.to > line.to) break
      }
      kept += line.text.slice(from - line.from)
      if (changed && /[\p{L}\p{N}_]/u.test(kept)) lines.push(line.from)
      at = line.to + 1
    }
    if (lines.length === 0) continue
    builder.add(chunk.fromB, chunk.fromB, blockWords)
    for (const from of lines) builder.add(from, from, words)
  }
  return builder.finish()
}

const lines = ViewPlugin.fromClass(class {
  decorations: DecorationSet
  constructor(view: EditorView) { this.decorations = wordLines(view.state) }
  update(update: ViewUpdate) {
    if (getChunks(update.state)?.chunks !== getChunks(update.startState)?.chunks) this.decorations = wordLines(update.state)
  }
}, { decorations: plugin => plugin.decorations })

/** The same stronger bands DiffView draws under changed words. */
const bands = EditorView.theme({
  '&.cm-merge-b .cm-wordsLine .cm-changedText': { background: 'var(--hd-code-add-word-fill)' },
  '&.cm-merge-b .cm-deletedChunk:has(+ .cm-wordsBlock) .cm-deletedText': { background: 'var(--hd-code-remove-word-fill)' },
})

export const mergeWords: Extension = [lines, bands]
