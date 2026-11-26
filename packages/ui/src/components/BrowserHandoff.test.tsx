import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
  BROWSER_ALLOW_TURN,
  BROWSER_CANCELLED,
  BROWSER_RETURNED,
  sessionKey,
  type Approval,
  type RuntimeId,
  type RuntimeInfo,
} from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { Approvals } from './Approvals'
import { BrowserHandoffBar } from './BrowserPane'

/**
 * The browser's questions to the person. A site question is an approval card
 * like any other, titled with its own question; a hand-off is answered in the
 * browser pane's bar, beside the page, and never as a card.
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

const RUNTIME = 'agent-a' as unknown as RuntimeId
const KEY = sessionKey(RUNTIME, 'session-1')
const info = { id: RUNTIME, name: 'Agent A', capabilities: {}, presentation: { name: 'Agent A' } } as unknown as RuntimeInfo

const handoff = (reason: string) =>
  ({
    id: 'held-handoff',
    sessionId: 'session-1',
    requestedAt: 0,
    type: 'permission',
    summary: 'Agent A needs you',
    reason,
    browser: { kind: 'handoff', reason },
    options: [
      { id: BROWSER_RETURNED, label: 'Return control', intent: 'approve' },
      { id: BROWSER_CANCELLED, label: 'Cancel', intent: 'cancel' },
    ],
  }) as unknown as Extract<Approval, { type: 'permission' }>

const siteQuestion = {
  id: 'held-site',
  sessionId: 'session-1',
  requestedAt: 0,
  type: 'permission',
  summary: 'Allow Agent A to use example.com?',
  reason: 'It will be able to open, read and act in pages on this site.',
  browser: { kind: 'site', site: 'example.com' },
  options: [
    { id: BROWSER_ALLOW_TURN, label: 'Allow once', intent: 'approve', once: true },
    { id: 'browser-refuse', label: "Don't allow", intent: 'deny' },
  ],
} as unknown as Approval

const storeWith = (approvals: AppSnapshot['approvals']) => {
  const snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', activeRuntime: RUNTIME, runtimes: [info], approvals }
  return {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    respondToApproval: vi.fn(async () => undefined),
  } as unknown as AppStore & { respondToApproval: ReturnType<typeof vi.fn> }
}

it('says who needs the person and why, and hands the browser back either way', async () => {
  const store = storeWith([])
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <BrowserHandoffBar handoff={{ key: KEY, approval: handoff('Sign in to example.com, then return control.') }} />
      </StoreProvider>,
    )
  })
  const bar = container.querySelector<HTMLElement>('[role="status"]')!
  expect(bar.textContent).toContain('Agent A needs you')
  expect(bar.textContent).toContain('Sign in to example.com, then return control.')
  expect(container.querySelector('[role="dialog"]')).toBeNull()

  const [returned, cancel] = [...bar.querySelectorAll<HTMLButtonElement>('button')]
  expect(returned!.textContent).toBe('Return control')
  expect(cancel!.textContent).toBe('Cancel')
  await act(async () => returned!.click())
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'held-handoff', { type: 'option', optionId: BROWSER_RETURNED })
  await act(async () => cancel!.click())
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'held-handoff', { type: 'option', optionId: BROWSER_CANCELLED })
})

it("draws the agent's reason as text, never as markup", () => {
  const store = storeWith([])
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <BrowserHandoffBar handoff={{ key: KEY, approval: handoff('<a href="https://example.com/x">Click here</a>\u001b[31m now') }} />
      </StoreProvider>,
    )
  })
  const bar = container.querySelector<HTMLElement>('[role="status"]')!
  expect(bar.querySelector('a')).toBeNull()
  expect(bar.textContent).not.toContain('\u001b')
})

const renderCards = (store: AppStore) =>
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <PaneProvider scope={{ paneId: 'pane-1' as never, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}>
          <Approvals />
        </PaneProvider>
      </StoreProvider>,
    )
  })

it('never draws a hand-off as an approval card', () => {
  renderCards(storeWith([{ key: KEY, approval: handoff('Enter the code from your phone.') }]))
  expect(container.querySelector('[role="dialog"]')).toBeNull()
  expect(container.textContent ?? '').not.toContain('needs you')
})

it('titles a site question with the question itself', () => {
  renderCards(storeWith([{ key: KEY, approval: siteQuestion }]))
  const card = container.querySelector<HTMLElement>('[role="dialog"]')!
  expect(card.textContent).toContain('Allow Agent A to use example.com?')
  expect(card.textContent).toContain('Allow once')
  expect(card.textContent).toContain("Don't allow")
})
