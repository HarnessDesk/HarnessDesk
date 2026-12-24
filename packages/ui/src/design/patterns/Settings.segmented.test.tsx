import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { Segmented, SegmentedReadout } from './Settings'
import css from '../ui/switcher.module.css?raw'
import tokens from '../foundation/tokens.css?raw'

/**
 * `Segmented` documents its own look as "a filled track with the chosen
 * answer lifted out of it" (see the pattern's own JSDoc, above the
 * component). It rendered instead as the app's quiet `--hd-hover` wash —
 * grey on grey, with the unchosen answers at tertiary ink rather than
 * secondary — because the vendored `ToggleGroup` primitive it sits on
 * presses with `data-pressed:bg-accent data-pressed:text-accent-foreground`
 * (shadcn's registry default), and Tailwind's generated sheet loads after
 * every CSS module: at equal specificity between that utility and this
 * file's own `.segItem[data-pressed]`, the utility won.
 *
 * This pins the two things that regressed: the attribute the CSS relies on
 * (`data-pressed`, not `aria-checked` or a re-vendored spelling), and the
 * three tokens the chosen segment actually renders with — so a future
 * re-vendoring of `toggle-group.tsx`, or a stale `cn()` merge, fails a test
 * instead of quietly reintroducing the wash.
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

const OPTIONS = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
] as const

const draw = () => {
  act(() => {
    root.render(
      <Segmented options={OPTIONS} value="day" onChange={() => {}} label="Range" />,
    )
  })
  const items = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  const [chosen, unchosen] = items
  if (!chosen || !unchosen) throw new Error('expected two segments')
  return { chosen, unchosen }
}

it('marks only the chosen segment with the attribute the CSS relies on', () => {
  const { chosen, unchosen } = draw()
  expect(chosen.hasAttribute('data-pressed')).toBe(true)
  expect(unchosen.hasAttribute('data-pressed')).toBe(false)
})

it('keeps a read-only value on the same segmented track with exactly one disabled selection', () => {
  const options = [
    { value: 'read', label: 'Read only' },
    { value: 'edit', label: 'Edit' },
    { value: 'publish', label: 'Publish' },
    { value: 'merge', label: 'Merge' },
  ] as const
  act(() => root.render(
    <SegmentedReadout options={options} value="publish" label="Runtime ceiling" />,
  ))
  const group = container.querySelector('[role="radiogroup"]')
  const items = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  expect(group).not.toBeNull()
  expect(items).toHaveLength(4)
  expect(items.filter(item => item.getAttribute('aria-checked') === 'true')).toHaveLength(1)
  expect(items[2]?.getAttribute('aria-checked')).toBe('true')
  expect(items.every(item => item.disabled)).toBe(true)
})

it('uses the shared switcher for the chosen segment', () => {
  const { chosen } = draw()
  expect(chosen.hasAttribute('data-pressed')).toBe(true)
  expect(chosen.className).not.toContain('data-pressed:bg-accent')
  expect(chosen.className).not.toContain('data-pressed:text-accent-foreground')
})

it('carries the pattern\'s own hover class so an unchosen answer never dims on hover', () => {
  const { chosen, unchosen } = draw()
  // The className is static — chosen and unchosen render the same string —
  // so both must carry it. The primitive's own `hover:text-muted-foreground`
  // would otherwise lower an unchosen segment from secondary to tertiary ink
  // on hover; tailwind-merge must drop it in favour of this one.
  expect(chosen.className).toContain('hover:text-(--hd-foreground)')
  expect(unchosen.className).toContain('hover:text-(--hd-foreground)')
  expect(chosen.className).not.toContain('hover:text-muted-foreground')
  expect(unchosen.className).not.toContain('hover:text-muted-foreground')
})

it('keeps an unchosen answer at secondary ink — explanation, not a count', () => {
  expect(css).toMatch(/\.track \.item.item\s*\{[^}]*color:\s*var\(--hd-secondary-foreground\)/s)
  expect(css).not.toMatch(/\.track \.item.item\s*\{[^}]*color:\s*var\(--hd-muted-foreground\)/s)
})

it('raises the selected fill toward the primary ink in either theme', () => {
  const block = css.match(/\.track \.item\.item:is\(\[data-active\], \[data-pressed\]\)\s*\{([^}]*)\}/s)?.[1] ?? ''
  expect(block).toMatch(/background:\s*var\(--hd-switcher-selected-fill\)/)
  const fills = [...tokens.matchAll(/--hd-switcher-selected-fill:\s*([^;]+);/g)].map(([, value]) => value)
  expect(fills).toEqual(['var(--hd-background)', 'color-mix(in srgb, var(--hd-muted) 85%, var(--hd-foreground))'])
  expect(block).toMatch(/color:\s*var\(--hd-foreground\)/)
  expect(block).toMatch(/box-shadow:[^;]*var\(--hd-border-strong\)/)
})

it('sets no colour with light-dark(), which the built app cannot resolve', () => {
  // The build lowers the function to variables that only a `color-scheme` rule
  // defines. The app sets the scheme from script, so the colour is lost.
  const sheets = import.meta.glob<string>('../../**/*.css', { query: '?raw', import: 'default', eager: true })
  expect(Object.keys(sheets).length).toBeGreaterThan(50)
  const users = Object.entries(sheets).filter(([, sheet]) => sheet.replace(/\/\*[\s\S]*?\*\//g, '').includes('light-dark('))
  expect(users.map(([file]) => file)).toEqual([])
})

it('refuses a disabled choice and explains the reason on hover', () => {
  const change = vi.fn()
  act(() => root.render(<Segmented label="Board view" value="list" options={[
    { value: 'board', label: 'Board', disabled: 'Board needs a pane at least 600px wide' },
    { value: 'list', label: 'List' },
  ]} onChange={change} />))
  const board = container.querySelector<HTMLButtonElement>('[role="radio"]')!
  expect(board.disabled).toBe(true)
  expect(board.title).toBe('Board needs a pane at least 600px wide')
  act(() => board.click())
  expect(change).not.toHaveBeenCalled()
})

it('arrows select the focused segment and skip refused answers, with one tab stop on the answer', async () => {
  const Choice = () => {
    const [value, change] = useState('week')
    return <Segmented label="Range" value={value} onChange={change} options={[
      { value: 'day', label: 'Day' }, { value: 'week', label: 'Week' },
      { value: 'quarter', label: 'Quarter', disabled: 'Not available' }, { value: 'year', label: 'Year' },
    ]} />
  }
  await act(async () => root.render(<Choice />))
  const radios = () => [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  const recordedOptions = [...container.querySelectorAll('[data-slot="toggle-group-item"]')]
  expect(recordedOptions.length).toBeGreaterThan(0)
  expect(recordedOptions).toEqual(radios())
  const selected = () => radios().find(radio => radio.getAttribute('aria-checked') === 'true')!
  act(() => selected().focus())
  for (const [key, answer] of [['ArrowRight', 'Year'], ['ArrowLeft', 'Week'], ['ArrowUp', 'Day'], ['ArrowDown', 'Week'], ['Home', 'Week'], ['End', 'Week']] as const) {
    await act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
    expect(selected().textContent).toBe(answer)
    expect(document.activeElement).toBe(selected())
    expect(radios().filter(radio => radio.tabIndex === 0).map(radio => radio.textContent)).toEqual([answer])
  }
})
