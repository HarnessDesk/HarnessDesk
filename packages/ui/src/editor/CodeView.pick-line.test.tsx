import { act } from 'react'
import { EditorView } from '@codemirror/view'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { pickLine } from './CodeView'
import { MergeView } from './MergeView'
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const look = { fontFamily: 'monospace', fontSize: 13, lineHeight: 1.5 }
const press = (shiftKey = false) => new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, shiftKey })

it('picks a line from its number in a change view, as the Changes panel diff does, and reports it as a selection', async () => {
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host), selected = vi.fn()
  try {
    await act(async () => root.render(<MergeView original={'zero\ntwo\nthree'} value={'one\ntwo\nthree'} onSelection={selected} dark={false} look={look} />))
    const view = EditorView.findFromDOM(host.querySelector('.cm-content')!)!
    // jsdom has no layout, so every number sits at the first line; the line lookup is the engine's.
    const first = host.querySelector<HTMLElement>('.cm-lineNumbers .cm-gutterElement:not([style*="hidden"])')!
    await act(async () => { first.dispatchEvent(press()) })
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('one\n')
    expect(selected).toHaveBeenLastCalledWith(expect.objectContaining({ from: 0, to: 4 }), true)
  } finally { await act(async () => root.unmount()); host.remove() }
})

it('extends a pick with Shift and ends it at the document end', async () => {
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(<MergeView original={'a\nb\nc'} value={'one\ntwo\nthree'} dark={false} look={look} />))
    const view = EditorView.findFromDOM(host.querySelector('.cm-content')!)!
    await act(async () => { pickLine(view, view.lineBlockAt(view.state.doc.line(2).from), press()) })
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('two\n')
    await act(async () => { pickLine(view, view.lineBlockAt(view.state.doc.line(3).from), press(true)) })
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('two\nthree')
    expect(pickLine(view, view.lineBlockAt(0), new MouseEvent('mousedown', { button: 2 }))).toBe(false)
  } finally { await act(async () => root.unmount()); host.remove() }
})
