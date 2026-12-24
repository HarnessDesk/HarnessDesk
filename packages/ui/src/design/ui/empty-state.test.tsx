import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { Rows } from '../patterns/Settings'
import css from '../patterns/Settings.module.css?raw'
import { ChoiceRow, EmptyState } from './empty-state'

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

const draw = (node: ReactNode): HTMLElement => {
  act(() => root.render(node))
  const found = container.querySelector<HTMLElement>('[data-slot="empty-state"]')
  if (!found) throw new Error('no empty state rendered')
  return found
}

it('keeps the centred panel as the default, so existing callers do not move', () => {
  const panel = draw(<EmptyState icon={<svg data-testid="icon" />} title="Nothing in the background" description="Work that outlives a turn is listed here." />)
  expect(panel.dataset['variant']).toBe('panel')
  expect(panel.className).toContain('items-center')
  expect(panel.className).toContain('text-center')
  expect(panel.querySelector('h3')?.textContent).toBe('Nothing in the background')
  expect(panel.querySelector('h3[data-slot="text"][data-role="subject"]')?.textContent).toBe('Nothing in the background')
  // Centred with the rest of the panel: Text sets its own alignment, left by default.
  expect(panel.querySelector('h3')?.className).toContain('text-center')
  expect(panel.querySelector('[data-testid="icon"]')).not.toBeNull()
})

it('stands the marks of who is here above the title, bare and out of the reading order', () => {
  const panel = draw(<EmptyState marks={<><svg /><svg /></>} title="Talk to the whole Team" description="Everyone here reads what you send." />)
  const marks = panel.querySelector('[data-slot="empty-state-marks"]')
  expect(marks?.querySelectorAll('svg')).toHaveLength(2)
  expect(marks?.getAttribute('aria-hidden')).toBe('true')
  expect(marks?.className).not.toContain('rounded')
  expect(marks!.compareDocumentPosition(panel.querySelector('h3')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('centres a page empty state in the height its filled Page leaves', () => {
  const panel = draw(<EmptyState fill icon={<svg data-testid="icon" />} title="No active Teams" description="Create a Team." />)
  expect(panel.className).toContain('flex-1')
  expect(panel.className).toContain('justify-center')
  expect(panel.dataset['variant']).toBe('panel')
})

it('centres content-width actions while leaving choice rows full-width', () => {
  const panel = draw(<EmptyState title="No active Teams"><button type="button">New Team</button></EmptyState>)
  const actions = panel.querySelector('button')?.parentElement
  expect(actions?.className).toContain('items-center')
  expect(actions?.className).toContain('w-full')
})

it('can stretch a choice list to the empty-state panel width', () => {
  const panel = draw(<EmptyState stretchChildren title="Nothing imported yet"><div data-testid="choices" /></EmptyState>)
  const choices = panel.querySelector('[data-testid="choices"]')
  expect(choices?.parentElement?.className).toContain('items-stretch')
  expect(choices?.parentElement?.className).not.toContain('items-center')
})

it('draws inline as one muted line with no icon and no heading', () => {
  const line = draw(<EmptyState variant="inline" title="Nothing here." description="Cards land here when claimed." />)
  // A div, so the line can carry an element; one look for every list: centred, padded, muted.
  expect(line.tagName).toBe('DIV')
  expect(line.dataset['variant']).toBe('inline')
  expect(line.className).toContain('text-(--hd-muted-foreground)')
  expect(line.className).toContain('text-center')
  expect(line.className).toContain('py-6')
  expect(line.className).toContain('px-2.5')
  expect(line.querySelector('[data-testid="icon"]')).toBeNull()
  expect(line.querySelector('h3')).toBeNull()
  expect(line.textContent).toBe('Nothing here. Cards land here when claimed.')
})

it('sits as a row inside a Rows card, with the row’s own anatomy and a quieter title', () => {
  const row = draw(
    <Rows>
      <EmptyState variant="row" icon={<svg data-testid="icon" />} title="No rules yet" description="Every request reaches you.">
        <button type="button">Add a rule</button>
      </EmptyState>
    </Rows>,
  )
  expect(row.dataset['variant']).toBe('row')
  // The Row's own classes: same padding and hairline as every other row in the card.
  expect(row.className).toMatch(/row/)
  expect(row.parentElement?.className).toMatch(/rows/)
  expect(row.querySelector('[data-testid="icon"]')).not.toBeNull()
  expect(row.textContent).toContain('No rules yet')
  expect(row.textContent).toContain('Every request reaches you.')
  expect(row.querySelector('button')?.textContent).toBe('Add a rule')
  expect(css).toMatch(/\.row\[data-slot='empty-state'\] \.rowTitle\s*\{[^}]*font-weight:\s*var\(--hd-weight-normal\)[^}]*color:\s*var\(--hd-secondary-foreground\)/s)
})

it('lets a caller keep its own slot name on the inline line', () => {
  const line = container
  act(() => root.render(<EmptyState variant="inline" data-slot="board-empty" title="Nothing here" />))
  const empty = line.querySelector<HTMLElement>('[data-slot="board-empty"]')
  expect(empty?.dataset['variant']).toBe('inline')
  expect(empty?.textContent).toBe('Nothing here')
})

it('takes only the props its variant can draw', () => {
  // @ts-expect-error — a footer is the panel's alone.
  const inlineFooter = <EmptyState variant="inline" title="Nothing" footer="more" />
  // @ts-expect-error — so is tight.
  const rowTight = <EmptyState variant="row" title="Nothing" tight />
  // @ts-expect-error — an inline line draws no icon.
  const inlineIcon = <EmptyState variant="inline" title="Nothing" icon={<svg />} />
  // @ts-expect-error — only a panel can fill a page body.
  const inlineFill = <EmptyState variant="inline" title="Nothing" fill />
  expect([inlineFooter, rowTight, inlineIcon, inlineFill]).toHaveLength(4)
})

it('draws a choice name through the row text role', () => {
  const choice = container
  act(() => root.render(<ChoiceRow title="Create a project" description="Start with a folder." />))
  expect(choice.querySelector('[data-slot="text"][data-role="subject"]')?.textContent).toBe('Create a project')
})

it('holds an element in an inline line without nesting it in a paragraph', () => {
  const line = draw(<EmptyState variant="inline" title="No sessions yet."><button type="button">Start one</button></EmptyState>)
  expect(line.closest('p')).toBeNull()
  expect(line.querySelector('button')?.textContent).toBe('Start one')
})

it('keeps a pane inline empty line on the existing content edge',()=>{
 const line=draw(<EmptyState variant="inline" align="start" title="Nothing said yet" />)
 expect(line.className).toContain('text-left')
 expect(line.className).not.toContain('text-center')
 expect(line.className).not.toContain('px-')
 expect(line.className).not.toContain('py-6')
 expect(line.querySelector('h3,svg,button')).toBeNull()
})
