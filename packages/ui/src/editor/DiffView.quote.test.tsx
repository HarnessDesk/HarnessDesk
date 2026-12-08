import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DiffView } from './DiffView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const diff = ['--- a/src/cart.js', '+++ b/src/cart.js', '@@ -1,3 +1,3 @@', ' const a = 1', '-const b = 2', '+const b = 3', ' const c = 4'].join('\n')

const draw = (send = vi.fn()) => {
  act(() => root.render(<DiffView diff={diff} quote={{ path: 'src/cart.js', send }} />))
  return send
}
const pick = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
const press = (button: HTMLElement, init: MouseEventInit = {}) => act(() => { button.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })) })
const named = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === label)

describe('quoting diff lines into the conversation (#2341)', () => {
  it('offers a control on each code line and none on a plain diff', () => {
    act(() => root.render(<DiffView diff={diff} />))
    expect(container.querySelector('button[aria-label^="Quote"]')).toBeNull()
    draw()
    expect(container.querySelectorAll('button[aria-label^="Quote"]').length).toBe(4)
  })

  it('quotes one picked line with its file and line number', () => {
    const send = draw()
    press(pick('Quote line 2'))
    expect(pick('Quote line 2').getAttribute('aria-pressed')).toBe('true')
    press(named('Quote in message')!)
    expect(send).toHaveBeenCalledWith('src/cart.js:2\n```diff\n+const b = 3\n```\n')
  })

  it('extends the pick to a range with Shift and quotes every line in it', () => {
    const send = draw()
    press(pick('Quote line 1'))
    press(pick('Quote line 3'), { shiftKey: true })
    expect(container.textContent).toContain('4 lines')
    press(named('Quote in message')!)
    expect(send).toHaveBeenCalledWith('src/cart.js:1–3\n```diff\n const a = 1\n-const b = 2\n+const b = 3\n const c = 4\n```\n')
  })

  it('keeps a Shift range inside the hunk it started in', () => {
    const send = vi.fn()
    const twoHunks = ['--- a/src/cart.js', '+++ b/src/cart.js', '@@ -1,2 +1,2 @@', ' const a = 1', '-const b = 2', '+const b = 3', '@@ -40,2 +40,2 @@', ' const y = 8', '-const z = 9', '+const z = 0'].join('\n')
    act(() => root.render(<DiffView diff={twoHunks} quote={{ path: 'src/cart.js', send }} />))
    press(pick('Quote line 1'))
    press(pick('Quote line 41'), { shiftKey: true })
    press(named('Quote in message')!)
    expect(send).toHaveBeenCalledWith('src/cart.js:1–2\n```diff\n const a = 1\n-const b = 2\n+const b = 3\n```\n')
  })

  it('clears the pick without sending', () => {
    const send = draw()
    press(pick('Quote line 2'))
    press(named('Clear')!)
    expect(named('Quote in message')).toBeUndefined()
    expect(send).not.toHaveBeenCalled()
  })

  it('names a removed line by its old number', () => {
    const send = draw()
    press(pick('Quote removed line 2'))
    press(named('Quote in message')!)
    expect(send).toHaveBeenCalledWith('src/cart.js:2 (before the change)\n```diff\n-const b = 2\n```\n')
  })

  it('drops a pick when the display filter moves the rows under it', () => {
    const spaced = ['--- a/x.js', '+++ b/x.js', '@@ -1,4 +1,4 @@', '-  a', '+a', ' ctx', '-b', '+c'].join('\n')
    const prefs = { wrap: true, highlightWords: true, hideWhitespace: false, showFiles: true, groupByFolder: false }
    const send = vi.fn()
    const render = (hideWhitespace: boolean) => act(() => root.render(
      <DiffView diff={spaced} preferences={{ ...prefs, hideWhitespace }} options={false} quote={{ path: 'x.js', send }} />,
    ))
    render(false)
    press(pick('Quote line 2'))
    expect(named('Quote in message')).toBeDefined()
    render(true)
    expect(named('Quote in message')).toBeUndefined()
    expect(container.querySelector('[data-picked]')).toBeNull()
  })
})

describe('the visible way in to a line note (blind test round 2, G4)', () => {
  const drawNotes = (addNote = vi.fn()) => {
    act(() => root.render(<DiffView diff={diff} quote={{ path: 'src/cart.js', send: vi.fn(), addNote }} />))
    return addNote
  }
  const type = (text: string) => act(() => {
    const field = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note for the agent"]')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })

  it('draws a note button on every code line only where notes can be kept', () => {
    draw()
    expect(container.querySelector('button[aria-label^="Add a note"]')).toBeNull()
    drawNotes()
    expect(container.querySelectorAll('button[aria-label^="Add a note"]').length).toBe(4)
    // A real button, so Tab reaches it and Enter or Space presses it.
    expect(pick('Add a note on line 2').tagName).toBe('BUTTON')
  })

  it('picks its line, opens the note on it, and keeps it in the same quoted form', () => {
    const addNote = drawNotes()
    press(pick('Add a note on line 2'))
    expect(pick('Quote line 2').getAttribute('aria-pressed')).toBe('true')
    type('Use a constant')
    press(named('Add note')!)
    expect(addNote).toHaveBeenCalledWith('src/cart.js:2\n```diff\n+const b = 3\n```\n', 'Use a constant')
  })

  it('notes the whole pick when pressed on a picked line', () => {
    const addNote = drawNotes()
    press(pick('Quote line 1'))
    press(pick('Quote line 3'), { shiftKey: true })
    press(pick('Add a note on removed line 2'))
    type('Simplify')
    press(named('Add note')!)
    expect(addNote).toHaveBeenCalledWith('src/cart.js:1–3\n```diff\n const a = 1\n-const b = 2\n+const b = 3\n const c = 4\n```\n', 'Simplify')
  })
})
