import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorView } from '@codemirror/view'
import { getOriginalDoc } from '@codemirror/merge'
import { openSearchPanel } from '@codemirror/search'
import { diagnosticCount } from '@codemirror/lint'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as editor from './index'
import { StoreProvider } from '../state/context'
import { DEFAULT_DIFF_PREFS } from './diff-prefs'
import { MergeView } from './MergeView'

vi.hoisted(() => Object.defineProperty(window.navigator, 'platform', { configurable: true, value: 'MacIntel' }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})
const appearance = { fontFamily: 'monospace', fontSize: 14, lineHeight: 1.5 }
const mount = async (props: Partial<editor.MergeViewProps> = {}) => {
  await act(async () => root.render(<MergeView original={'before\nkeep\n'} value={'after\nkeep\n'} path="file.ts" dark={false} look={appearance} {...props} />))
  const content = container.querySelector<HTMLElement>('.cm-content')!
  expect(content).not.toBeNull()
  return EditorView.findFromDOM(content)!
}

it('renders an editable unified merge and reports real edits and line counts', async () => {
  const onChange = vi.fn()
  const onCountsChange = vi.fn()
  const onSave = vi.fn()
  const view = await mount({ onChange, onCountsChange, onSave, decorations: [{ fromLine: 1, severity: 'warning', message: 'Check the change' }] })
  expect(getOriginalDoc(view.state).toString()).toBe('before\nkeep\n')
  expect(container.querySelector('.cm-deletedChunk')?.textContent).toContain('before')
  expect(onCountsChange).toHaveBeenLastCalledWith({ added: 1, removed: 1 })
  expect(diagnosticCount(view.state)).toBe(1)
  expect(onChange).not.toHaveBeenCalled()
  await act(async () => view.dispatch({ changes: { from: view.state.doc.length, insert: 'extra\n' } }))
  expect(onChange).toHaveBeenLastCalledWith('after\nkeep\nextra\n', expect.any(Function))
  expect(onChange.mock.lastCall?.[1]('after\nkeep\npeer\n')).toBe('after\nkeep\npeer\nextra\n')
  expect(onCountsChange).toHaveBeenLastCalledWith({ added: 2, removed: 1 })
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true }))
  expect(onSave).toHaveBeenCalledOnce()
  expect(container.querySelector('.cm-chunkButtons')).toBeNull()
})

it('reconfigures original and external value without recreating the editor or marking dirty', async () => {
  const onChange = vi.fn()
  const onCountsChange = vi.fn()
  const view = await mount({ onChange, onCountsChange })
  view.dispatch({ selection: { anchor: 3 } })
  await mount({ original: 'after\nkeep\n', onChange, onCountsChange, dark: true, wrap: true })
  expect(EditorView.findFromDOM(container.querySelector('.cm-content')!)).toBe(view)
  expect(view.state.selection.main.anchor).toBe(3)
  expect(getOriginalDoc(view.state).toString()).toBe('after\nkeep\n')
  expect(onCountsChange).toHaveBeenLastCalledWith({ added: 0, removed: 0 })
  await mount({ original: 'reset\n', value: 'reset\n', onChange, onCountsChange })
  expect(view.state.doc.toString()).toBe('reset\n')
  expect(onChange).not.toHaveBeenCalled()
})

it.each(['g', 'l', 'k'])('keeps the app chord Command %s from merge content and search', async (key) => {
  const view = await mount()
  openSearchPanel(view)
  const search = container.querySelector<HTMLInputElement>('input[name="search"]')!
  for (const target of [view.contentDOM, search]) {
    const before = view.state.selection.toJSON()
    const event = new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true })
    target.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(view.state.selection.toJSON()).toEqual(before)
  }
})

it('reports the selected current-document offsets and clears an empty selection', async () => {
  const onSelection = vi.fn()
  const view = await mount({ onSelection } as any)
  await act(async () => view.dispatch({ selection: { anchor: 0, head: 6 } }))
  expect(onSelection).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'after\nkeep\n', from: 0, to: 6 }), true)
  await act(async () => view.scrollDOM.dispatchEvent(new Event('scroll')))
  expect(onSelection).toHaveBeenLastCalledWith(expect.objectContaining({ from: 0, to: 6 }), false)
  await mount({ value: 'after!\nkeep\n', onSelection } as any)
  expect(onSelection).toHaveBeenLastCalledWith(null, false)
  await act(async () => view.dispatch({ selection: { anchor: 6 } }))
  expect(onSelection).toHaveBeenLastCalledWith(null, true)
})

const texts = (selector: string) => [...container.querySelectorAll(selector)].map(node => node.textContent)

it('marks the changed words of a replaced line, and not a line that is only new', async () => {
  await mount({ original: 'const total = price * 2\nkeep\n', value: 'const total = price * 3\nextra line\nkeep\nnew line\n' })
  expect(texts('.cm-wordsLine')).toEqual(['const total = price * 3'])
  expect(texts('.cm-wordsLine .cm-changedText')).toEqual(['3'])
  expect(texts('.cm-deletedText')).toEqual(['2'])
})

it('marks the line a replaced one became, wherever it lands in the block', async () => {
  await mount({ original: 'if (ok)\n  return token.length > 8;\n}\n', value: 'if (ok)\n  return retry(token);\n}\n\nfunction retry() {\n  return token.length > 12;\n}\n' })
  expect(texts('.cm-wordsLine')).toEqual(['  return token.length > 12;'])
  expect(texts('.cm-wordsLine .cm-changedText')).toEqual(['12'])
})

it('leaves a line rewritten from nothing in common, and a removed one with no successor, on their plain ground', async () => {
  await mount({ original: 'before\nkeep\ngone\n', value: 'after\nkeep\n' })
  expect(texts('.cm-wordsLine')).toEqual([])
  expect(texts('.cm-wordsBlock')).toEqual([])
})

it('marks words taken out of a line on the removed side', async () => {
  await mount({ original: 'one two three\nkeep\n', value: 'one three\nkeep\n' })
  expect(texts('.cm-wordsBlock')).toEqual(['one three'])
  expect(texts('.cm-deletedText').join('').trim()).toBe('two')
})

it('keeps the marks right as the person edits', async () => {
  const view = await mount({ original: 'one two\nkeep\n', value: 'one two\nkeep\n' })
  expect(texts('.cm-wordsLine')).toEqual([])
  await act(async () => view.dispatch({ changes: { from: 4, to: 7, insert: 'six' } }))
  expect(texts('.cm-wordsLine .cm-changedText')).toEqual(['six'])
  await act(async () => view.dispatch({ changes: { from: 4, to: 7, insert: 'two' } }))
  expect(texts('.cm-wordsLine')).toEqual([])
})

it('follows the Highlight changed words preference without recreating the editor', async () => {
  let snapshot = { diffPrefs: { ...DEFAULT_DIFF_PREFS, highlightWords: false } }
  const listeners = new Set<() => void>()
  const store = { getSnapshot: () => snapshot, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } } }
  await act(async () => root.render(<StoreProvider store={store as never}><MergeView original={'one two\n'} value={'one six\n'} dark={false} look={appearance} /></StoreProvider>))
  const view = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-content')!)
  expect(texts('.cm-wordsLine')).toEqual([])
  await act(async () => { snapshot = { diffPrefs: DEFAULT_DIFF_PREFS }; listeners.forEach(listener => listener()) })
  expect(texts('.cm-wordsLine')).toEqual(['one six'])
  expect(EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-content')!)).toBe(view)
})
