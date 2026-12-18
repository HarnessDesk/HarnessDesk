import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeId } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { MountProvider } from '../panels/mount'
import { TerminalSurface, isTerminalFindChord } from './TerminalPane'

/**
 * Find in a terminal, against a terminal that holds known text.
 *
 * xterm draws on a canvas jsdom does not have, so the terminal and its search
 * addon are stand-ins that keep the contract the pane relies on: the search
 * reports its counts through `onDidChangeResults`, `findNext` and
 * `findPrevious` walk and wrap, and `clearDecorations` takes the highlight off.
 */

const fake = vi.hoisted(() => ({
  text: '',
  selection: '',
  focused: 0,
  terminal: null as null | { element: HTMLElement },
  search: null as null | {
    calls: { method: string; term: string; incremental: boolean; decorated: boolean }[]
    cleared: number
    index: number
  },
}))

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    rows = 24
    cols = 80
    options: Record<string, unknown> = {}
    element: HTMLElement | null = null
    open(element: HTMLElement) {
      const textarea = document.createElement('textarea')
      textarea.className = 'xterm-helper-textarea'
      element.appendChild(textarea)
      this.element = element
      fake.terminal = { element }
    }
    loadAddon(addon: { activate: (terminal: unknown) => void }) { addon.activate(this) }
    write() {}
    focus() { fake.focused += 1 }
    getSelection() { return fake.selection }
    onData() { return { dispose() {} } }
    dispose() {}
  },
}))

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class { activate() {} fit() {} dispose() {} },
}))

vi.mock('@xterm/addon-search', () => ({
  SearchAddon: class {
    private listeners = new Set<(event: { resultIndex: number; resultCount: number }) => void>()
    private term = ''
    state = { calls: [] as { method: string; term: string; incremental: boolean; decorated: boolean }[], cleared: 0, index: -1 }
    constructor() { fake.search = this.state }
    activate() {}
    dispose() {}
    onDidChangeResults = (listener: (event: { resultIndex: number; resultCount: number }) => void) => {
      this.listeners.add(listener)
      return { dispose: () => this.listeners.delete(listener) }
    }
    private walk(method: string, term: string, options: { incremental?: boolean; decorations?: unknown }, delta: number) {
      this.state.calls.push({ method, term, incremental: Boolean(options.incremental), decorated: Boolean(options.decorations) })
      const total = term ? fake.text.split(term).length - 1 : 0
      if (term !== this.term) { this.term = term; this.state.index = -1 }
      if (total === 0) this.state.index = -1
      else if (!(options.incremental && this.state.index >= 0)) this.state.index = ((this.state.index + delta) % total + total) % total
      for (const listener of this.listeners) listener({ resultIndex: this.state.index, resultCount: total })
      return total > 0
    }
    findNext(term: string, options: { incremental?: boolean } = {}) { return this.walk('next', term, options, 1) }
    findPrevious(term: string, options: { incremental?: boolean } = {}) { return this.walk('previous', term, options, -1) }
    clearDecorations() { this.state.cleared += 1; this.term = ''; this.state.index = -1 }
  },
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement, root: Root, store: AppStore

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  fake.text = 'PASS a\r\nFAIL b\r\nPASS c\r\nFAIL d\r\nFAIL e\r\n'
  fake.selection = ''
  fake.focused = 0
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
  store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) =>
    method === 'terminal/attach' ? { scrollback: '', exitCode: null } : null) as never)
})
afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const render = async () => {
  await act(async () => root.render(
    <StoreProvider store={store}>
      <MountProvider scope={{ area: 'bottom', id: 'view-1', view: { kind: 'terminal', terminalId: 'term-1', runtime: runtimeId('fixture'), cwd: '/work/project' } }}>
        <TerminalSurface />
      </MountProvider>
    </StoreProvider>,
  ))
}
const textarea = () => container.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!
const box = () => container.querySelector<HTMLInputElement>('input[aria-label="Find in terminal"]')
const count = () => container.querySelector('[data-find-count]')?.textContent
const key = (target: Element, init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  act(() => { target.dispatchEvent(event) })
  return event
}
const type = (value: string) => act(() => {
  const input = box()!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
const openFind = () => {
  const event = key(textarea(), { key: 'f', metaKey: true })
  act(() => { vi.runAllTimers() })
  return event
}

it('⌘F in the terminal opens its find bar with the keyboard in it', async () => {
  await render()
  expect(box()).toBeNull()
  const seen: KeyboardEvent[] = []
  const window = (event: KeyboardEvent) => seen.push(event)
  document.addEventListener('keydown', window)
  const event = openFind()
  document.removeEventListener('keydown', window)
  expect(box()).not.toBeNull()
  expect(document.activeElement).toBe(box())
  // Spent here: neither the shell nor the window's own ⌘F sees it.
  expect(event.defaultPrevented).toBe(true)
  expect(seen).toHaveLength(0)
  expect(count()).toBe('')
})

it('typing counts and highlights the matches and goes to the first', async () => {
  await render()
  openFind()
  type('FAIL')
  expect(count()).toBe('1/3')
  const last = fake.search!.calls.at(-1)!
  expect(last).toEqual({ method: 'next', term: 'FAIL', incremental: true, decorated: true })
})

it('Enter walks to the next match and ⇧Enter to the previous, wrapping', async () => {
  await render()
  openFind()
  type('FAIL')
  key(box()!, { key: 'Enter' }); expect(count()).toBe('2/3')
  key(box()!, { key: 'Enter' }); expect(count()).toBe('3/3')
  key(box()!, { key: 'Enter' }); expect(count()).toBe('1/3')
  key(box()!, { key: 'Enter', shiftKey: true }); expect(count()).toBe('3/3')
  expect(fake.search!.calls.at(-1)).toMatchObject({ method: 'previous', incremental: false })
})

it('the buttons walk the matches too', async () => {
  await render()
  openFind()
  type('PASS')
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Next match"]')!.click())
  expect(count()).toBe('2/2')
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Previous match"]')!.click())
  expect(count()).toBe('1/2')
})

it('a query nothing matches says No results and offers no way between matches', async () => {
  await render()
  openFind()
  type('nowhere')
  expect(count()).toBe('No results')
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="Next match"]')!.disabled).toBe(true)
  type('')
  expect(count()).toBe('')
  expect(fake.search!.cleared).toBeGreaterThan(0)
})

it('Escape closes the bar, clears the highlight and gives the terminal the keyboard back', async () => {
  await render()
  openFind()
  type('FAIL')
  const focusedBefore = fake.focused
  const cleared = fake.search!.cleared
  key(box()!, { key: 'Escape' })
  expect(box()).toBeNull()
  expect(fake.search!.cleared).toBe(cleared + 1)
  expect(fake.focused).toBe(focusedBefore + 1)
})

it('the close button does what Escape does', async () => {
  await render()
  openFind()
  type('FAIL')
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Close find"]')!.click())
  expect(box()).toBeNull()
})

it('a one-line selection becomes the query; reopening keeps the last one', async () => {
  await render()
  fake.selection = 'PASS'
  openFind()
  expect(box()!.value).toBe('PASS')
  expect(count()).toBe('1/2')
  fake.selection = ''
  key(box()!, { key: 'f', metaKey: true })
  expect(box()!.value).toBe('PASS')
  expect(count()).toBe('1/2')
})

it('⌘F with the bar open stays with the terminal rather than the window', async () => {
  await render()
  openFind()
  const seen: KeyboardEvent[] = []
  const window = (event: KeyboardEvent) => seen.push(event)
  document.addEventListener('keydown', window)
  const event = key(box()!, { key: 'f', metaKey: true })
  document.removeEventListener('keydown', window)
  expect(event.defaultPrevented).toBe(true)
  expect(seen).toHaveLength(0)
})

it('Control-F stays the shell’s, and ⌘F elsewhere is left to the window', async () => {
  await render()
  const control = key(textarea(), { key: 'f', ctrlKey: true })
  expect(control.defaultPrevented).toBe(false)
  expect(box()).toBeNull()
  const outside = key(document.body, { key: 'f', metaKey: true })
  expect(outside.defaultPrevented).toBe(false)
  expect(box()).toBeNull()
})

it('the chord is Command and F alone', () => {
  const chord = (init: Partial<KeyboardEventInit>) => isTerminalFindChord({ key: 'f', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init } as never)
  expect(chord({ metaKey: true })).toBe(true)
  expect(chord({ metaKey: true, key: 'F' })).toBe(true)
  expect(chord({ ctrlKey: true })).toBe(false)
  expect(chord({ metaKey: true, shiftKey: true })).toBe(false)
  expect(chord({ metaKey: true, altKey: true })).toBe(false)
})
