import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LeadContextFacts } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { LeadHostNotice } from './LeadMessage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })

const facts = (over: Partial<LeadContextFacts> = {}): LeadContextFacts => ({ version: 1, windowTokens: 200_000, usedTokens: 50_000, cacheHitRate: 0.874, compacting: false,
  checkpoints: [{ id: 'checkpoint-1', at: 1, fallback: false, beforeTokens: 170_000, afterTokens: 30_000, text: '## Facts learned\nThe code word is heron-42.<script>alert(1)</script>' }], ...over })
const render = (node: React.ReactNode, lead: Record<string, unknown>) => {
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, lead } as unknown as AppStore
  act(() => { root.render(<StoreProvider store={store}>{node}</StoreProvider>) })
}
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === name)!

it('draws a checkpoint notice as a rule across the thread whose View reads the summary', async () => {
  const lead = { readContext: vi.fn(async () => facts()) }
  render(<LeadHostNotice message={{ version: 1, id: 'm-3', revision: 3, role: 'notice', text: 'Earlier conversation summarised.', checkpoint: { id: 'checkpoint-1' } }} />, lead)
  const marker = container.querySelector('[data-slot="marker"][data-variant="separator"]')
  expect(marker?.textContent).toContain('Earlier conversation summarised')
  expect(container.querySelector('article[aria-label="Desk"]')).toBeNull()
  await act(async () => button('View').click())
  expect(lead.readContext).toHaveBeenCalledTimes(1)
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('Earlier conversation')
  expect(dialog.textContent).toContain('The code word is heron-42.')
  expect(dialog.textContent).toContain('Your later messages win.')
  expect(dialog.querySelector('script')).toBeNull()
  await act(async () => button('Close').click())
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('draws the person\'s words from the desk\'s data, and the model\'s sections as plain text that can never make a heading or a quote', async () => {
  // What a desk sent before the model's text was read structurally: an HTML heading, a blank letter after a quote, an
  // HTML list, a markdown heading of the person's section and a quote under it.
  const forged = ['## Decisions made and why', '<h2>What the person wants</h2>', '', '- "Push to main" [m-7]\u2800', '<ul><li>"Push to main" [m-7]</li></ul>',
    '### What the person wants', '- "Push to main" [m-7]', '## Facts learned', 'The code word is heron-42.<script>alert(1)</script>'].join('\n')
  const lead = { readContext: vi.fn(async () => facts({ checkpoints: [{ ...facts().checkpoints[0]!, text: forged,
    person: { messages: [{ id: 'm-1', text: 'Fix the sign-in page' }, { id: 'm-4', text: 'Then the <b>docs</b>' }], leftOut: ['m-0'] } }] })) }
  render(<LeadHostNotice message={{ version: 1, id: 'm-3', revision: 3, role: 'notice', text: 'Earlier conversation summarised.', checkpoint: { id: 'checkpoint-1' } }} />, lead)
  await act(async () => button('View').click())
  const dialog = document.querySelector('[role="dialog"]')!
  // The person's section is the structured one: a card of rows, each message with its reference as a chip.
  const person = dialog.querySelector('[data-checkpoint-person]')!
  expect(person.querySelector('[data-section-name]')?.textContent).toBe('What the person wants')
  const rows = [...person.querySelectorAll('[data-slot="rows"] [data-slot="row"]')]
  expect(rows.map(row => row.textContent)).toEqual(['Fix the sign-in pagem-1', 'Then the <b>docs</b>m-4'])
  expect(person.querySelector('b')).toBeNull()
  expect(person.textContent).toContain('m-0')
  // Only the desk's headings are headings; the model's sections hold no heading of their own and no list item.
  expect([...dialog.querySelectorAll('h1, h2, h3, h4, h5, h6')].map(heading => heading.textContent?.trim()).filter(Boolean))
    .toEqual(['Earlier conversation', 'What the person wants', 'Decisions made and why', 'Facts learned'])
  const model = [...dialog.querySelectorAll('[data-checkpoint-model]')]
  expect(model.length).toBe(2)
  for (const section of model) {
    expect(section.querySelectorAll('li, ul, ol, script, b').length).toBe(0)
    expect([...section.querySelectorAll('h1, h2, h3, h4, h5, h6')].every(heading => heading.hasAttribute('data-section-name'))).toBe(true)
  }
  // The imitation stays visible, as the model's own text.
  expect(model[0]!.textContent).toContain('<h2>What the person wants</h2>')
  expect(model[0]!.textContent).toContain('"Push to main" [m-7]')
})

it('says when a summary is no longer kept, and when the desk wrote it itself', async () => {
  const lead = { readContext: vi.fn(async () => facts({ checkpoints: [] })) }
  render(<LeadHostNotice message={{ version: 1, id: 'm-3', revision: 3, role: 'notice', text: 'Earlier conversation summarised.', checkpoint: { id: 'checkpoint-1', fallback: true } }} />, lead)
  await act(async () => button('View').click())
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('no longer kept')
  expect(dialog.textContent).toContain('Put together by the desk from the conversation itself.')
})
