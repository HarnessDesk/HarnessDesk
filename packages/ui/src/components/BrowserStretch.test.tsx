import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import type { AgentItem } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { BrowserStretch } from './BrowserStretch'

/**
 * One card for a stretch of browser work: folded, the page, its latest
 * picture and a count; opened, every call as it is drawn anywhere else.
 */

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

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const call = (id: string, tool: string, status = 'completed', result?: unknown[], args: Record<string, unknown> = {}): AgentItem =>
  ({ id, type: 'toolCall', tool, source: { kind: 'mcp', server: 'harnessdesk' }, args, status, ...(result ? { result } : {}) }) as unknown as AgentItem

const render = (items: readonly AgentItem[], running: boolean) => {
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <BrowserStretch items={items} running={running} root="/work" register="light" />
      </StoreProvider>,
    )
  })
}

const header = (): HTMLButtonElement => container.querySelector<HTMLButtonElement>('button[aria-expanded]')!

it('reads a finished stretch as a short past-tense headline, with the page as the agent last saw it', () => {
  render(
    [
      call('1', 'browser_open', 'completed', [{ type: 'text', text: 'Opened — Snake — http://localhost:5173/' }, { type: 'image', url: PNG }], { url: 'http://localhost:5173/' }),
      call('2', 'browser_click'),
      call('3', 'browser_screenshot', 'completed', [{ type: 'text', text: 'Snake — http://localhost:5173/' }, { type: 'image', url: PNG }]),
    ],
    false,
  )
  expect(header().textContent).toContain('Opened localhost:5173 · 3 steps')
  expect(header().getAttribute('aria-expanded')).toBe('false')
  const picture = container.querySelector('img')
  expect(picture?.getAttribute('src')).toBe(PNG)
  expect(picture?.getAttribute('alt')).toBe('')

  // Opened, each call is its own row again.
  act(() => header().click())
  expect(header().getAttribute('aria-expanded')).toBe('true')
})

it('stays folded while it runs, and says the page, the count and the step running now', () => {
  render(
    [
      call('1', 'browser_screenshot', 'completed', [{ type: 'text', text: 'Example Domain — https://example.com/' }]),
      call('2', 'browser_fill', 'inProgress'),
    ],
    true,
  )
  expect(header().getAttribute('aria-expanded')).toBe('false')
  expect(header().textContent).toContain('Example Domain · 2 steps')
  expect(header().textContent).toContain('Filling in fields')
  // No picture yet: the globe stands in, and nothing is fetched.
  expect(container.querySelector('img')).toBeNull()
})

it("draws the page's title as text, never as markup", () => {
  render([call('1', 'browser_screenshot', 'completed', [{ type: 'text', text: '<img src=x onerror=alert(1)>Shop\u0007 — https://example.com/' }])], true)
  expect(container.querySelector('img')).toBeNull()
  expect(header().textContent).not.toContain('\u0007')
  expect(header().textContent).toContain('Shop')
})

it('counts what failed once the stretch is over', () => {
  render([call('1', 'browser_open', 'completed', undefined, { url: 'https://example.com/' }), call('2', 'browser_click', 'failed')], false)
  expect(header().textContent).toContain('Opened example.com · 2 steps')
  expect(header().textContent).toContain('1 failed')
})
