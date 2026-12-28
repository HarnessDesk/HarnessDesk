import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { SearchAddon } from '@xterm/addon-search'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeId } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { MountProvider } from '../panels/mount'
import { TerminalSurface, isTerminalFindChord } from './TerminalPane'

// The real search addon runs against a small, fixed-width buffer in jsdom.
type Decoration = { x: number; marker: { line: number }; backgroundColor: string }

const fake = vi.hoisted(() => ({
  rows: [] as string[],
  selection: undefined as { start: { x: number; y: number }; end: { x: number; y: number } } | undefined,
  decorations: new Set<Decoration>(),
  writeParsed: new Set<() => void>(),
  cursorMoved: new Set<() => void>(),
}))

const subscribe = (listeners: Set<() => void>, callback: () => void) => {
  listeners.add(callback)
  return { dispose: () => { listeners.delete(callback) } }
}

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    rows = 24
    cols = 80
    options: Record<string, unknown> = {}
    private input: HTMLTextAreaElement | null = null
    private addons = new Set<{ dispose: () => void }>()
    buffer = { active: {
      length: Math.max(this.rows, fake.rows.length),
      baseY: Math.max(0, fake.rows.length - this.rows),
      viewportY: 0,
      cursorY: 0,
      getLine: (row: number) => {
        const text = fake.rows[row] ?? ''
        return {
          length: this.cols,
          isWrapped: false,
          translateToString: () => text,
          getCell: (col: number) => ({
            getChars: () => text[col] ?? '',
            getCode: () => text.charCodeAt(col) || 0,
            getWidth: () => 1,
          }),
        }
      },
    } }
    open(element: HTMLElement) {
      this.input = document.createElement('textarea')
      this.input.className = 'xterm-helper-textarea'
      element.appendChild(this.input)
    }
    loadAddon(addon: { activate: (terminal: unknown) => void; dispose: () => void }) {
      const dispose = addon.dispose.bind(addon)
      this.addons.add(addon)
      addon.dispose = () => { if (this.addons.delete(addon)) dispose() }
      addon.activate(this)
    }
    write() {}
    focus() { this.input?.focus() }
    getSelectionPosition() { return fake.selection }
    getSelection() {
      const selection = fake.selection
      if (!selection) return ''
      return fake.rows[selection.start.y]?.slice(selection.start.x, selection.end.x) ?? ''
    }
    clearSelection() { fake.selection = undefined }
    select(x: number, y: number, length: number) {
      fake.selection = { start: { x, y }, end: { x: x + length, y } }
    }
    scrollLines() {}
    registerMarker(offset: number) {
      return { line: offset + this.buffer.active.baseY, dispose() {} }
    }
    registerDecoration(decoration: Decoration) {
      fake.decorations.add(decoration)
      let onDispose: () => void = () => {}
      return {
        marker: decoration.marker,
        onRender: this.onData,
        onDispose: (callback: () => void) => {
          onDispose = callback
          return { dispose() {} }
        },
        dispose() {
          if (fake.decorations.delete(decoration)) onDispose()
        },
      }
    }
    onData() { return { dispose() {} } }
    onWriteParsed = (callback: () => void) => subscribe(fake.writeParsed, callback)
    onLineFeed = this.onData
    onCursorMove = (callback: () => void) => subscribe(fake.cursorMoved, callback)
    onResize = this.onData
    dispose() { this.addons.forEach((addon) => addon.dispose()) }
  },
}))

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class { activate() {} fit() {} dispose() {} },
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement, root: Root, store: AppStore

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  fake.rows = ['PASS a', 'FAIL b', 'PASS c', 'FAIL d', 'FAIL e']
  fake.selection = undefined
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
  store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) =>
    method === 'terminal/attach' ? { scrollback: '', exitCode: null } : null) as never)
})
afterEach(() => { act(() => root.unmount()); container.remove(); delete window.harnessdesk; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

/** The desktop shell's word for the machine, read when a key is pressed. */
const onPlatform = (platform: string) => { window.harnessdesk = { platform } as NonNullable<Window['harnessdesk']> }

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
  act(() => { vi.advanceTimersByTime(0) })
  return event
}
const outputParsed = () => act(() => {
  fake.cursorMoved.forEach((listener) => listener())
  fake.writeParsed.forEach((listener) => listener())
})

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
  expect(fake.decorations.size).toBe(4)
})

it('Enter walks to the next match and ⇧Enter to the previous, wrapping', async () => {
  await render()
  openFind()
  type('FAIL')
  key(box()!, { key: 'Enter' }); expect(count()).toBe('2/3')
  key(box()!, { key: 'Enter' }); expect(count()).toBe('3/3')
  key(box()!, { key: 'Enter' }); expect(count()).toBe('1/3')
  key(box()!, { key: 'Enter', shiftKey: true }); expect(count()).toBe('3/3')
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
  expect(fake.decorations.size).toBe(0)
})

it('Escape closes the bar, clears the highlight and gives the terminal the keyboard back', async () => {
  await render()
  openFind()
  type('FAIL')
  key(box()!, { key: 'Escape' })
  expect(box()).toBeNull()
  expect(fake.decorations.size).toBe(0)
  expect(document.activeElement).toBe(textarea())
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
  fake.selection = { start: { x: 0, y: 0 }, end: { x: 4, y: 0 } }
  openFind()
  expect(box()!.value).toBe('PASS')
  expect(count()).toBe('1/2')
  fake.selection = undefined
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

const chord = (init: Partial<KeyboardEventInit>) => isTerminalFindChord({ key: 'f', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init } as never)

it('on macOS the chord is Command and F alone', () => {
  onPlatform('darwin')
  expect(chord({ metaKey: true })).toBe(true)
  expect(chord({ metaKey: true, key: 'F' })).toBe(true)
  expect(chord({ ctrlKey: true })).toBe(false)
  expect(chord({ ctrlKey: true, shiftKey: true, key: 'F' })).toBe(false)
  expect(chord({ metaKey: true, shiftKey: true })).toBe(false)
  expect(chord({ metaKey: true, altKey: true })).toBe(false)
})

it.each(['win32', 'linux'])('on %s Control-Shift-F opens the bar and Control-F stays the shell’s', async (platform) => {
  await render()
  onPlatform(platform)
  expect(key(textarea(), { key: 'f', ctrlKey: true }).defaultPrevented).toBe(false)
  expect(box()).toBeNull()
  const seen = vi.fn()
  document.addEventListener('keydown', seen)
  try {
    // Shift makes the reported letter a capital.
    expect(key(textarea(), { key: 'F', ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true)
    expect(seen).not.toHaveBeenCalled()
  } finally { document.removeEventListener('keydown', seen) }
  act(() => { vi.advanceTimersByTime(0) })
  expect(document.activeElement).toBe(box())
  expect(chord({ ctrlKey: true, shiftKey: true, altKey: true })).toBe(false)
  expect(chord({ ctrlKey: true, shiftKey: true, metaKey: true })).toBe(false)
})

it.each(['win32', 'linux'])('on %s Control-F in the find bar stays with the terminal rather than the window', async (platform) => {
  await render()
  onPlatform(platform)
  key(textarea(), { key: 'F', ctrlKey: true, shiftKey: true })
  act(() => { vi.advanceTimersByTime(0) })
  type('PASS')
  const seen = vi.fn()
  document.addEventListener('keydown', seen)
  try {
    for (const init of [{ key: 'f', ctrlKey: true }, { key: 'F', ctrlKey: true, shiftKey: true }]) {
      expect(key(box()!, init).defaultPrevented).toBe(true)
    }
    expect(seen).not.toHaveBeenCalled()
    expect([box()!.selectionStart, box()!.selectionEnd]).toEqual([0, 4])
  } finally { document.removeEventListener('keydown', seen) }
})

it('in a browser on a Mac, with no shell to say so, Control-Shift-F is left to the shell', () => {
  vi.stubGlobal('navigator', { platform: 'MacIntel' })
  expect(chord({ ctrlKey: true, shiftKey: true, key: 'F' })).toBe(false)
  expect(chord({ metaKey: true })).toBe(true)
})

it('retries public Previous when a search from the final row fails to wrap', async () => {
  const findPrevious = vi.spyOn(SearchAddon.prototype, 'findPrevious')
  fake.rows = [...Array<string>(23).fill(''), 'needle needle']
  await render()
  openFind()
  type('needle')
  expect(count()).toBe('1/2')
  key(box()!, { key: 'Enter', shiftKey: true })
  expect(findPrevious).toHaveBeenCalledTimes(2)
  expect(findPrevious.mock.results.map(({ value }) => value)).toEqual([false, true])
  expect(count()).toBe('2/2')
  expect(fake.selection?.start).toEqual({ x: 7, y: 23 })
})

it('Next searches current output before the queued highlight refresh', async () => {
  fake.rows = ['needle', 'needle']
  await render()
  openFind()
  type('needle')
  expect(count()).toBe('1/2')
  fake.rows[1] = 'changed'
  outputParsed()
  key(box()!, { key: 'Enter' })
  expect(fake.selection?.start).toEqual({ x: 0, y: 0 })
  act(() => { vi.advanceTimersByTime(200) })
  expect(count()).toBe('1/1')
})

it('Escape from a find button closes the bar and restores terminal focus', async () => {
  await render()
  openFind()
  type('PASS')
  const previous = container.querySelector<HTMLButtonElement>('button[aria-label="Previous match"]')!
  previous.focus()
  expect(document.activeElement).toBe(previous)
  expect(key(previous, { key: 'Escape' }).defaultPrevented).toBe(true)
  expect(box()).toBeNull()
  expect(document.activeElement).toBe(textarea())
})

it('⌘F from a find button focuses and selects the query without reaching the window', async () => {
  await render()
  openFind()
  type('PASS')
  const previous = container.querySelector<HTMLButtonElement>('button[aria-label="Previous match"]')!
  previous.focus()
  const seen = vi.fn()
  document.addEventListener('keydown', seen)
  try {
    expect(key(previous, { key: 'f', metaKey: true }).defaultPrevented).toBe(true)
    expect(seen).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(box())
    expect([box()!.selectionStart, box()!.selectionEnd]).toEqual([0, 4])
    expect(count()).toBe('1/2')
  } finally {
    document.removeEventListener('keydown', seen)
  }
})

it('repaints all matches after a theme change without advancing the active match', async () => {
  await render()
  openFind()
  type('FAIL')
  key(box()!, { key: 'Enter' })
  const selected = fake.selection
  const colors = new Set([...fake.decorations].map((decoration) => decoration.backgroundColor))
  expect(colors.size).toBe(2)
  try {
    await act(async () => {
      document.body.style.setProperty('--hd-surface-fill', '#111111')
    })
    expect(fake.decorations.size).toBe(4)
    expect([...fake.decorations].every((decoration) => !colors.has(decoration.backgroundColor))).toBe(true)
    expect(fake.selection).toEqual(selected)
    expect(count()).toBe('2/3')
  } finally {
    await act(async () => { document.body.style.removeProperty('--hd-surface-fill') })
  }
})

it.each(['clear', 'close'] as const)('removes search-owned selection on %s so it cannot prefill a new search', async (action) => {
  await render()
  openFind()
  type('FAIL')
  expect(fake.selection).toBeDefined()
  if (action === 'clear') type('')
  else key(box()!, { key: 'Escape' })
  expect(fake.selection).toBeUndefined()
  openFind()
  expect(box()!.value).toBe('')
  type('PASS')
  expect(count()).toBe('1/2')
})

it('clears the match selection even after scrollback trim shifts its row', async () => {
  fake.rows = ['old line', 'Needle', 'unrelated']
  await render()
  openFind()
  type('needle')
  expect(fake.selection?.start).toEqual({ x: 0, y: 1 })
  fake.rows = ['Needle', 'unrelated', 'new line']
  fake.selection = { start: { x: 0, y: 0 }, end: { x: 6, y: 0 } }
  outputParsed()
  key(box()!, { key: 'Escape' })
  expect(fake.selection).toBeUndefined()
})

it.each(['clear', 'close'] as const)('cancels queued refresh on %s and leaves a later selection alone', async (action) => {
  await render()
  openFind()
  type('FAIL')
  outputParsed()
  if (action === 'clear') type('')
  else key(box()!, { key: 'Escape' })
  const selection = { start: { x: 0, y: 0 }, end: { x: 4, y: 0 } }
  fake.selection = selection
  act(() => { vi.advanceTimersByTime(200) })
  expect(fake.selection).toEqual(selection)
  expect(fake.decorations.size).toBe(0)
})

it('leaves unrelated selected text alone even at the old match coordinates', async () => {
  fake.rows = ['needle']
  await render()
  openFind()
  type('needle')
  const selection = fake.selection
  fake.rows[0] = 'public'
  outputParsed()
  key(box()!, { key: 'Escape' })
  expect(fake.selection).toEqual(selection)
})

it('Enter after output that rewrites rows without moving the cursor searches the new text', async () => {
  fake.rows = ['needle one', 'NEEDLE two']
  await render()
  openFind()
  type('needle')
  expect(count()).toBe('1/2')
  // Saved cursor, both rows overwritten, cursor restored: no cursor move.
  fake.rows = ['absent one', 'ABSENT two']
  act(() => { fake.writeParsed.forEach((listener) => listener()) })
  key(box()!, { key: 'Enter' })
  expect(fake.selection?.start.y).not.toBe(1)
  expect(count()).toBe('No results')
})

it('closing find leaves a selection the person made with the pointer', async () => {
  fake.rows = ['needle', 'NEEDLE']
  await render()
  openFind()
  type('needle')
  expect(fake.selection?.start).toEqual({ x: 0, y: 0 })
  const host = textarea().parentElement!
  act(() => { host.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
  const mine = { start: { x: 0, y: 1 }, end: { x: 6, y: 1 } }
  fake.selection = mine
  key(box()!, { key: 'Escape' })
  expect(fake.selection).toEqual(mine)
})

it('displays the overlapping matches counted by the addon', async () => {
  fake.rows = ['banana', 'banana']
  await render()
  openFind()
  type('ana')
  expect(count()).toBe('1/4')
})

it('marks the capped count and omits the ordinal for a match beyond the cap', async () => {
  fake.rows = Array<string>(1001).fill('needle')
  await render()
  openFind()
  type('needle')
  expect(count()).toBe('1/1000+')
  key(box()!, { key: 'Enter', shiftKey: true })
  expect(count()).toBe('1000+')
  expect(fake.selection?.start).toEqual({ x: 0, y: 1000 })
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="Next match"]')!.disabled).toBe(false)
})
