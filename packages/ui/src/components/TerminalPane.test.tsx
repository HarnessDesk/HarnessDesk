import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TerminalNotification } from '../state/store'

/*
 * xterm paints a canvas jsdom cannot hold; this stands in for the part the
 * pane touches — a helper textarea the keyboard goes to, and its writes.
 */
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    rows = 24
    cols = 80
    options: Record<string, unknown> = {}
    #input: HTMLTextAreaElement | null = null
    loadAddon() {}
    open(element: HTMLElement) {
      this.#input = document.createElement('textarea')
      this.#input.className = 'xterm-helper-textarea'
      element.appendChild(this.#input)
    }
    focus() { this.#input?.focus() }
    write = write
    onData() { return { dispose() {} } }
    dispose() { this.#input?.remove() }
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

const view = { kind: 'terminal', terminalId: 't1', runtime: 'fixture', cwd: '/work/project' } as const
let attach: () => Promise<unknown>
let asked = false
let receive: ((notification: TerminalNotification) => void) | undefined
const write = vi.hoisted(() => vi.fn())
const store = {
  transport: { request: vi.fn((method: string) => method === 'terminal/attach' ? attach() : Promise.resolve(null)) },
  onTerminal: (_terminalId: string, listener: (notification: TerminalNotification) => void) => {
    receive = listener
    return () => { receive = undefined }
  },
  takeTerminalKeys: vi.fn(() => { const was = asked; asked = false; return was }),
  restartTerminal: vi.fn(async () => {}),
  closeTerminal: vi.fn(),
}
vi.mock('../state/context', () => ({ useStore: () => store, useSnapshot: () => ({ runtimes: [] }) }))
vi.mock('../panels/mount', () => ({ useMount: () => ({ view }) }))

const { TerminalSurface } = await import('./TerminalPane')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement, root: Root
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
  asked = false
  write.mockClear()
})
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals() })

const render = async () => {
  await act(async () => root.render(<TerminalSurface />))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}
const input = () => container.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!
const newShell = () => [...container.querySelectorAll('button')].find(button => button.textContent === 'New shell')!

it('puts the keyboard on New shell, not on the cursor, when the terminal asked for has ended (mara-34)', async () => {
  attach = () => Promise.reject(new Error('This terminal ended when HarnessDesk restarted, or was closed.'))
  asked = true
  await render()
  expect(container.textContent).toContain('This terminal has ended.')
  expect(document.activeElement).toBe(newShell())
  expect(write).toHaveBeenLastCalledWith('\x1b[?25l')
})

it('leaves the keyboard where it was when an ended terminal only came back into view', async () => {
  attach = () => Promise.resolve({ scrollback: '', exitCode: 0 })
  const elsewhere = document.createElement('button'); document.body.appendChild(elsewhere); elsewhere.focus()
  await render()
  expect(newShell()).toBeDefined()
  expect(write).toHaveBeenLastCalledWith('\x1b[?25l')
  expect(document.activeElement).toBe(elsewhere)
  elsewhere.remove()
})

it('sends a Tab from an ended screen to New shell', async () => {
  attach = () => Promise.resolve({ scrollback: '', exitCode: 1 })
  await render()
  input().focus()
  const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
  act(() => { input().dispatchEvent(tab) })
  expect(tab.defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(newShell())
})

it('keeps a live shell’s Tab for the shell', async () => {
  attach = () => Promise.resolve({ scrollback: '', exitCode: null })
  asked = true
  await render()
  expect(document.activeElement).toBe(input())
  expect(write).not.toHaveBeenCalledWith('\x1b[?25l')
  const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
  act(() => { input().dispatchEvent(tab) })
  expect(tab.defaultPrevented).toBe(false)
})

it('keeps the cursor hidden if final output arrives after the exit notification', async () => {
  attach = () => Promise.resolve({ scrollback: '', exitCode: null })
  await render()
  act(() => receive!({ method: 'terminal/exited', params: { terminalId: view.terminalId, exitCode: 0 } }))
  expect(write).toHaveBeenLastCalledWith('\x1b[?25l')
  act(() => receive!({ method: 'terminal/output', params: { terminalId: view.terminalId, stream: 'stdout', data: btoa('\x1b[?25h') } }))
  expect(write).toHaveBeenLastCalledWith('\x1b[?25l')
})
