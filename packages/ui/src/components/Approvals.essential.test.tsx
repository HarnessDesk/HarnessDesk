import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { sessionKey, type Approval, type RuntimeId } from '@harnessdesk/protocol'

import { APPROVAL_CASES } from '../preview/approval-cases'
import { PaneProvider, StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { Approvals } from './Approvals'

/*
 * A yes is for what was seen. What a card has to show is marked, so the pane
 * can say when it has no room for it (`approval-room.ts`): every kind the
 * protocol has marks its own, and none is left out.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const RUNTIME = 'assistant' as RuntimeId
const KEY = sessionKey(RUNTIME, 'case')
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const show = (approval: Approval): void => {
  const snapshot = { ...emptySnapshot(), status: 'open', activeRuntime: RUNTIME, activeSessionKey: KEY,
    runtimes: [{ id: RUNTIME, name: 'Assistant', capabilities: {}, presentation: { name: 'Assistant' } }],
    sessions: new Map([[KEY, { id: 'case', runtime: RUNTIME, cwd: '/work/storefront', turns: [], status: { type: 'active' } }]]),
    approvals: [{ key: KEY, approval }] } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, respondToApproval: vi.fn(),
    transport: { request: vi.fn(async () => []) } } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}>
    <PaneProvider scope={{ paneId: 'pane-1' as never, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}><Approvals /></PaneProvider>
  </StoreProvider>))
}
const card = (): HTMLElement => host.querySelector<HTMLElement>('[data-slot="approval-card"]')!
const marked = (): string => [...card().querySelectorAll<HTMLElement>('[data-approval-essential]')].map(part => part.textContent).join('\n')
const flat = (text: string | null): string => (text ?? '').replace(/\s+/g, ' ')

it.each(Object.entries(APPROVAL_CASES))('marks what a %s request asks for', (_kind, { approval, must, title }) => {
  show(approval)
  expect(card().querySelector('h2')!.textContent).toBe(title)
  // A card that marks nothing has said nothing of what must be seen.
  expect(card().querySelectorAll('[data-approval-essential]').length).toBeGreaterThan(0)
  for (const text of must) expect(flat(marked())).toContain(flat(text))
})

it('marks the agent’s own reason in none of them', () => {
  for (const { approval } of Object.values(APPROVAL_CASES)) {
    if (approval.reason?.startsWith('Check the checkout') !== true) continue
    show(approval)
    expect(card().textContent).toContain('Check the checkout')
    expect(marked()).not.toContain('Check the checkout')
  }
})

it.each([['command-extra', 'printf'], ['access', 'The build needs more room.'], ['edit-folder', 'src/cart.ts']] as const)('puts what %s grants besides above everything else', (kind, rest) => {
  const { approval, must } = APPROVAL_CASES[kind]
  show(approval)
  const said = card().querySelector('[data-part="decision-evidence"]')!.textContent!
  expect(said).toContain(rest)
  for (const text of kind === 'access' ? must : must.slice(0, 2)) expect(said.indexOf(text)).toBeLessThan(said.indexOf(rest))
})

it.each([
  ['asks-tool', 'Run this tool? catalogue · publish_item'],
  ['access', 'Grant additional access? /work/storefront/build (write) and 2 more'],
  ['asks-plan', 'Approve this plan? Ready to code: move the retry into a wrapper'],
  ['asks-action', 'Approve this step? Publish the catalogue to the live shop'],
  ['elicitation', 'A tool needs some information Which storefront should the catalogue be read from?'],
] as const)('names what %s asks for on its folded line', (kind, line) => {
  show(APPROVAL_CASES[kind].approval)
  expect(host.querySelector('[data-slot="approval-review"]')!.parentElement!.querySelector('[title]')!.getAttribute('title')).toBe(line)
})
