import { act } from 'react'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { MergeView } from './MergeView'
import type { EditorSelection } from './CodeView'
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const look = { fontFamily: 'monospace', fontSize: 13, lineHeight: 1.5 }
const mount = async (onNoteLines?: () => void, onSelection?: (selection: EditorSelection | null) => void) => {
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  await act(async () => root.render(<MergeView original={'zero\ntwo\nthree'} value={'one\ntwo\nthree'} dark={false} look={look} {...(onNoteLines ? { onNoteLines } : {})} {...(onSelection ? { onSelection } : {})} />))
  const view = EditorView.findFromDOM(host.querySelector('.cm-content')!)!
  return { host, view, done: async () => { await act(async () => root.unmount()); host.remove() } }
}
const picked = (view: EditorView) => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)

it('draws the note "+" only where notes can be kept, beside the cursor line', async () => {
  const plain = await mount()
  try { expect(plain.host.querySelector('.cm-noteGutter')).toBeNull() } finally { await plain.done() }
  const { host, done } = await mount(vi.fn())
  try {
    const marks = host.querySelectorAll('.cm-noteGutter .cm-noteHere')
    expect(marks.length).toBe(1)
    expect((marks[0] as HTMLElement).title).toContain('⌥⌘N')
  } finally { await done() }
})

it('picks the line under the "+" and asks for the note', async () => {
  const onNote = vi.fn()
  const { host, view, done } = await mount(onNote)
  try {
    const mark = host.querySelector<HTMLElement>('.cm-noteGutter .cm-noteHere')!.parentElement!
    await act(async () => { mark.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })) })
    expect(picked(view)).toBe('one\n')
    expect(onNote).toHaveBeenCalledOnce()
  } finally { await done() }
})

it('opens a note from the keyboard on the cursor line, and keeps a pick that is already there', async () => {
  const onNote = vi.fn()
  const { view, done } = await mount(onNote)
  const key = () => runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', keyCode: 78, ...(/Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true }), altKey: true }), 'editor')
  try {
    await act(async () => { view.dispatch({ selection: { anchor: view.state.doc.line(2).from } }) })
    await act(async () => { key() })
    expect(picked(view)).toBe('two\n')
    await act(async () => { view.dispatch({ selection: { anchor: view.state.doc.line(2).from, head: view.state.doc.length } }) })
    await act(async () => { key() })
    expect(picked(view)).toBe('two\nthree')
    expect(onNote).toHaveBeenCalledTimes(2)
  } finally { await done() }
})

it('still anchors the note when the picked line has no screen position yet, rather than doing nothing', async () => {
  const onNote = vi.fn(), onSelection = vi.fn()
  const unplaced = vi.spyOn(EditorView.prototype, 'coordsAtPos').mockReturnValue(null)
  const { host, view, done } = await mount(onNote, onSelection)
  try {
    const mark = host.querySelector<HTMLElement>('.cm-noteGutter .cm-noteHere')!.parentElement!
    await act(async () => { mark.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })) })
    expect(picked(view)).toBe('one\n')
    expect(onNote).toHaveBeenCalledOnce()
    const last = onSelection.mock.calls.at(-1)![0] as EditorSelection
    expect(last.rect).toBeInstanceOf(DOMRect)
  } finally { unplaced.mockRestore(); await done() }
})
