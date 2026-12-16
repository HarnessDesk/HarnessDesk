import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DiffView } from './DiffView'
import { StoreProvider } from '../state/context'
import type { AppStore } from '../state/store'
import { afterDismiss, emptyNoticePolicy, isSilenced, noticeKind, surfaceFor, withSurface, type NoticePolicy } from '../lib/notice-policy'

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

  it("puts the note button in its own column, never over the line's +/− mark or its code (V3)", () => {
    drawNotes()
    const button = pick('Add a note on line 2')
    const cell = button.closest('td')!
    const row = cell.closest('tr')!
    const code = row.lastElementChild!
    expect(cell).not.toBe(code)
    expect(code.querySelector('button')).toBeNull()
    expect(code.textContent?.startsWith('+')).toBe(true)
  })

  it('keeps the way in drawn, without a hover, on the first added line of the hunk in view (round 17)', () => {
    drawNotes()
    const hinted = [...container.querySelectorAll<HTMLElement>('tr[data-note-hint]')]
    expect(hinted).toHaveLength(1)
    expect(hinted[0]!.querySelector('button[aria-label^="Add a note"]')?.getAttribute('aria-label')).toBe('Add a note on line 2')
    expect(hinted[0]!.querySelector('button[aria-label^="Add a note"] svg.lucide-sticky-note')).not.toBeNull()
    // Only where a note can be kept.
    draw()
    expect(container.querySelector('tr[data-note-hint]')).toBeNull()
  })

  it('picks its line, opens the note on it, and keeps it in the same quoted form', () => {
    const addNote = drawNotes()
    press(pick('Add a note on line 2'))
    expect(pick('Quote line 2').getAttribute('aria-pressed')).toBe('true')
    type('Use a constant')
    press(named('Add to notes')!)
    expect(addNote).toHaveBeenCalledWith('src/cart.js:2\n```diff\n+const b = 3\n```\n', 'Use a constant')
  })

  it('opens the note under the line it is on, not at the head of the diff (M18)', () => {
    drawNotes()
    press(pick('Add a note on line 2'))
    const editorRow = container.querySelector('tr[data-note-row]')!
    expect(editorRow.querySelector('textarea[aria-label="Note for the agent"]')).not.toBeNull()
    expect(editorRow.previousElementSibling?.querySelector('button[aria-label="Quote line 2"]')).not.toBeNull()
  })

  it('keeps the note beside its line while the diff grows above it (M18)', () => {
    const addNote = vi.fn()
    const render = (text: string) => act(() => root.render(<DiffView diff={text} quote={{ path: 'src/cart.js', send: vi.fn(), addNote }} />))
    render(diff)
    press(pick('Add a note on line 2'))
    type('Use a constant')
    // The agent writes two lines above while the note is being written.
    render(['--- a/src/cart.js', '+++ b/src/cart.js', '@@ -1,3 +1,5 @@', '+// totals', '+', ' const a = 1', '-const b = 2', '+const b = 3', ' const c = 4'].join('\n'))
    const editorRow = container.querySelector('tr[data-note-row]')!
    expect(editorRow.previousElementSibling?.textContent).toContain('const b = 3')
    expect(container.querySelector('[data-picked]')?.textContent).toContain('const b = 3')
    expect(editorRow.querySelector('textarea')!.value).toBe('Use a constant')
  })

  it('notes the whole pick when pressed on a picked line', () => {
    const addNote = drawNotes()
    press(pick('Quote line 1'))
    press(pick('Quote line 3'), { shiftKey: true })
    press(pick('Add a note on removed line 2'))
    type('Simplify')
    press(named('Add to notes')!)
    expect(addNote).toHaveBeenCalledWith('src/cart.js:1–3\n```diff\n const a = 1\n-const b = 2\n+const b = 3\n const c = 4\n```\n', 'Simplify')
  })

  it('sends the note from its own editor, as the filled button (blind test round 24)', () => {
    const addNote = vi.fn(), sendNote = vi.fn()
    act(() => root.render(<DiffView diff={diff} quote={{ path: 'src/cart.js', send: vi.fn(), addNote, sendNote }} />))
    press(pick('Add a note on line 2'))
    type('Use a constant')
    const send = named('Send note to agent')!
    expect(send.getAttribute('data-variant')).toBe('default')
    expect(named('Add to notes')!.getAttribute('data-variant')).toBe('outline')
    // One primary, last; each label names where the note goes (K6).
    const editor = container.querySelector('[data-note-editor]')!
    expect([...editor.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Cancel', 'Add to notes', 'Send note to agent'])
    press(send)
    expect(sendNote).toHaveBeenCalledWith('src/cart.js:2\n```diff\n+const b = 3\n```\n', 'Use a constant')
    expect(addNote).not.toHaveBeenCalled()
  })
})

describe('the line-note tip (blind test round 4, G4)', () => {
  const tipIdentity = { key: 'tip:diff-line-note', kind: 'tip:diff-line-note', lifetime: 'once' } as const
  /** A store with only what the tip reads: loaded preferences and the notice policy. */
  const fakeStore = (policy: NoticePolicy = emptyNoticePolicy(), preferencesLoaded = true) => {
    let snapshot = { preferencesLoaded, noticePolicy: policy }
    const listeners = new Set<() => void>()
    const store = {
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      getSnapshot: () => snapshot,
      dismissStanding: vi.fn((identity: typeof tipIdentity) => {
        snapshot = { ...snapshot, noticePolicy: afterDismiss(snapshot.noticePolicy, identity, 1) }
        for (const listener of listeners) listener()
      }),
    }
    return { store, policy: () => snapshot.noticePolicy }
  }
  const drawIn = (store: unknown, addNote: (() => void) | null = vi.fn(), inline = false) => act(() => root.render(
    <StoreProvider store={store as AppStore}>
      <DiffView diff={diff} inline={inline} quote={{ path: 'src/cart.js', send: vi.fn(), ...(addNote ? { addNote } : {}) }} />
    </StoreProvider>,
  ))
  const tip = () => container.querySelector<HTMLElement>('[data-line-note-tip]')
  const type = (text: string) => act(() => {
    const field = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note for the agent"]')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })

  it('says how to add a note where a diff takes notes, and nowhere else', () => {
    const { store } = fakeStore()
    drawIn(store)
    expect(tip()?.textContent).toContain('Click a line number to add a note for the agent.')
    drawIn(store, null)
    expect(tip()).toBeNull()
    drawIn(store, vi.fn(), true)
    expect(tip()).toBeNull()
    // Before the preferences are read it could be one the person already put away.
    drawIn(fakeStore(emptyNoticePolicy(), false).store)
    expect(tip()).toBeNull()
    // Outside a store — a design board — there is nowhere to remember it, so it is not said.
    act(() => root.render(<DiffView diff={diff} quote={{ path: 'src/cart.js', send: vi.fn(), addNote: vi.fn() }} />))
    expect(tip()).toBeNull()
  })

  it('is said once on a screen of several diffs', () => {
    const { store } = fakeStore()
    act(() => root.render(
      <StoreProvider store={store as unknown as AppStore}>
        <DiffView diff={diff} quote={{ path: 'src/cart.js', send: vi.fn(), addNote: vi.fn() }} />
        <DiffView diff={diff} quote={{ path: 'src/cart.js', send: vi.fn(), addNote: vi.fn() }} />
      </StoreProvider>,
    ))
    expect(container.querySelectorAll('[data-line-note-tip]').length).toBe(1)
  })

  it('keeps its row while lines are picked, sharing it with their actions', () => {
    drawIn(fakeStore().store)
    const row = tip()
    expect(row).not.toBeNull()
    expect(row!.hasAttribute('data-yielding')).toBe(false)
    press(pick('Quote line 2'))
    // Still in the same row, under the picked lines' actions, until it is put away.
    expect(tip()).toBe(row)
    expect(row!.hasAttribute('data-yielding')).toBe(true)
    expect(row!.parentElement!.contains(named('Quote in message')!)).toBe(true)
    press(named('Clear')!)
    expect(tip()).toBe(row)
    expect(row!.hasAttribute('data-yielding')).toBe(false)
  })

  it('is put away for good by Got it', () => {
    const { store, policy } = fakeStore()
    drawIn(store)
    press(named('Got it')!)
    expect(store.dismissStanding).toHaveBeenCalledWith(tipIdentity)
    expect(isSilenced(policy(), tipIdentity)).toBe(true)
    expect(tip()).toBeNull()
    drawIn(fakeStore(policy()).store)
    expect(tip()).toBeNull()
  })

  it('can be brought back from the Notifications page after Got it', () => {
    const { store, policy } = fakeStore()
    drawIn(store)
    press(named('Got it')!)
    expect(policy().muted).toContain('tip:diff-line-note')
    // The page lists every muted kind it can name; choosing a place unmutes it.
    expect(noticeKind('tip:diff-line-note')?.lifetime).toBe('once')
    const back = withSurface(policy(), 'tip:diff-line-note', surfaceFor(emptyNoticePolicy(), 'tip:diff-line-note'))
    expect(isSilenced(back, tipIdentity)).toBe(false)
    drawIn(fakeStore(back).store)
    expect(tip()).not.toBeNull()
  })

  it('is put away by a first note', () => {
    const { store, policy } = fakeStore()
    drawIn(store)
    press(pick('Add a note on line 2'))
    type('Use a constant')
    press(named('Add to notes')!)
    expect(isSilenced(policy(), tipIdentity)).toBe(true)
    expect(tip()).toBeNull()
  })

  it('says what Quote in message and Add note… each do', () => {
    drawIn(fakeStore().store)
    press(pick('Quote line 2'))
    expect(named('Quote in message')!.title).toBe('Puts these lines in your next message as a quote')
    expect(named('Add note…')!.title).toBe('Pins a note to these lines for the agent')
    // They read alike as words, so each carries its own glyph (blind test round 24).
    const glyph = (label: string) => named(label)!.querySelector('svg')?.getAttribute('class')
    expect(glyph('Quote in message')).toBeTruthy()
    expect(glyph('Quote in message')).not.toBe(glyph('Add note…'))
  })
})
