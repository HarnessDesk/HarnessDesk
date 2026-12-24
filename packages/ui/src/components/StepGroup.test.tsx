import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import type { AgentItem } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { StepGroup } from './StepGroup'
import own from './StepGroup.module.css'
import sheet from './StepGroup.module.css?raw'

/**
 * A burst of templated steps, folded under its count.
 *
 * In a turn's work fold the steps are lines, not cards, and an open group
 * hangs them under its own words: indented by the space its chevron and glyph
 * take, keeping each step's own rhythm rather than reaching in to reset it.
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

const read = (id: string, path: string, status = 'completed'): AgentItem =>
  ({
    id,
    type: 'command',
    command: `cat ${path}`,
    cwd: '/work',
    origin: 'agent',
    actions: [{ type: 'read', command: `cat ${path}`, name: path, path }],
    status,
    output: '',
    exitCode: 0,
  }) as unknown as AgentItem

it('hangs an open group’s steps under its words in the light register, each keeping its own rhythm', () => {
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <StepGroup items={[read('a', 'src/a.ts'), read('b', 'src/b.ts', 'inProgress')]} running root="/work" register="light" />
      </StoreProvider>,
    )
  })
  const body = container.querySelector<HTMLElement>(`.${own.body}`)
  expect(body?.dataset['register']).toBe('light')
  // Indented to the summary's words: the group's own left margin is the fold's indent.
  expect(sheet).toMatch(/\.body\[data-register='light'\]\s*\{[^}]*margin:[^;]*var\(--hd-space-5\)/s)
  // Each step is a transcript item at the light rhythm, not reset by the body.
  const steps = [...(body?.children ?? [])] as HTMLElement[]
  expect(steps).toHaveLength(2)
  for (const step of steps) {
    expect(step.dataset['slot']).toBe('turn-item')
    expect(step.className).toContain('py-(--hd-space-px)')
  }
  // Open while running, and the running mark is the system spinner.
  expect(container.querySelector('[data-slot="disclosure-chevron"]')?.hasAttribute('data-open')).toBe(true)
  expect(container.querySelector('[data-slot="spinner"]')?.getAttribute('data-size')).toBe('sm')
})

const command = (id: string, status: string, exitCode: number | null): AgentItem =>
  ({ id, type: 'command', command: 'python -m venv .venv', cwd: '/work', origin: 'agent', actions: [], status, output: 'Error: no module named venv', exitCode }) as unknown as AgentItem

const draw = (items: readonly AgentItem[], running: boolean, read = false): void => {
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <div data-live-transcript="" data-following-end={read ? undefined : ''}>
          <StepGroup items={items} running={running} root="/work" register="light" />
        </div>
      </StoreProvider>,
    )
  })
}
const isOpen = (): boolean => container.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded') === 'true'

it('folds a group whose work went well once it finishes, for a transcript riding its end', () => {
  draw([command('a', 'inProgress', null)], true)
  expect(isOpen()).toBe(true)
  draw([command('a', 'completed', 0)], false)
  expect(isOpen()).toBe(false)
})

it('keeps a focused command mounted when it succeeds without scrolling', () => {
  draw([command('a', 'inProgress', null)], true)
  const step = container.querySelector<HTMLButtonElement>(`.${own.body} button`)!
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    step.focus()
  })
  expect(document.activeElement).toBe(step)
  draw([command('a', 'completed', 0)], false)
  expect(isOpen()).toBe(true)
  expect(document.activeElement).toBe(step)
})

it('still folds a successful group when focus is on its persistent header', () => {
  draw([command('a', 'inProgress', null)], true)
  const header = container.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    header.focus()
  })
  draw([command('a', 'completed', 0)], false)
  expect(isOpen()).toBe(false)
  expect(document.activeElement).toBe(header)
})

it('keeps a group open over the output of a command that failed', () => {
  draw([command('a', 'inProgress', null)], true)
  draw([command('a', 'failed', 1)], false)
  expect(isOpen()).toBe(true)
  expect(container.textContent).toContain('python -m venv .venv')
  // Its own chevron still closes it.
  act(() => container.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
  expect(isOpen()).toBe(false)
})

it('opens a group with a failed step on a fresh read, as when it was watched', () => {
  // A turn reopened later: the group is drawn already finished.
  draw([command('a', 'completed', 0), command('b', 'failed', 1)], false)
  expect(isOpen()).toBe(true)
  act(() => container.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
  expect(isOpen()).toBe(false)
})

it.each([
  { distance: 20, read: true },
  { distance: 2200, read: true },
  { distance: 200, read: false },
])('settles a visible group at $distance px from the end with tracked reading $read', ({ distance, read }) => {
  draw([command('a', 'inProgress', null)], true, read)
  const scroller = container.querySelector<HTMLElement>('[data-live-transcript]')!
  // While following, the final reply can grow before the parent scrolls to its new end.
  let height = read ? 820 + distance : 820
  Object.defineProperties(scroller, { scrollHeight: { get: () => height }, scrollTop: { value: 20 }, clientHeight: { value: 800 } })
  scroller.getBoundingClientRect = () => ({ top: 0, bottom: 800, left: 0, right: 600, width: 600, height: 800, x: 0, y: 0, toJSON: () => ({}) })
  const group = scroller.querySelector<HTMLElement>('[data-slot="turn-item"] > div')!
  group.getBoundingClientRect = () => ({ top: 300, bottom: 500, left: 0, right: 600, width: 600, height: 200, x: 0, y: 300, toJSON: () => ({}) })
  height = 820 + distance
  draw([command('a', 'completed', 0)], false, read)
  expect(isOpen()).toBe(read)
})
