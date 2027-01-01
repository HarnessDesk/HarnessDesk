import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  BROWSER_ALLOW_TURN,
  BROWSER_CANCELLED,
  BROWSER_RETURNED,
  sessionBrowserProfile,
  sessionKey,
  type Approval,
  type RuntimeId,
  type RuntimeInfo,
} from '@harnessdesk/protocol'

import type { DesktopBridge } from '../lib/desktop'
import { MountProvider } from '../panels/mount'
import { KeyboardHereContext, PaneProvider, StoreProvider } from '../state/context'
import { browserView } from '../state/layout'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { Approvals } from './Approvals'
import { BrowserHandoffBar, BrowserPane } from './BrowserPane'

/**
 * The browser's questions to the person. A site question is an approval card
 * like any other, titled with its own question. A hand-off is answered in the
 * Browser pane's bar, beside the page, while that conversation's pane is on
 * screen in the app; anywhere else it is an ordinary card with the same two
 * answers, so it can always be answered.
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
    { id: BROWSER_ALLOW_TURN, label: 'Allow for this turn', intent: 'approve', lasts: 'turn' },
    { id: 'browser-refuse', label: "Don't allow", intent: 'deny' },
  ],
} as unknown as Approval

const storeWith = (approvals: AppSnapshot['approvals'], placement: AppSnapshot['browserPrefs']['placement'] = 'pane') => {
  const base = emptySnapshot()
  const snapshot: AppSnapshot = {
    ...base,
    status: 'open',
    activeRuntime: RUNTIME,
    runtimes: [info],
    approvals,
    browserPrefs: { ...base.browserPrefs, placement },
  }
  return {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    respondToApproval: vi.fn(async () => undefined),
    hasClosedBrowserTabsFor: () => false,
    noteBrowserTitle: vi.fn(),
    noteBrowserUrl: vi.fn(),
    notice: vi.fn(),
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
  expect(container.querySelector('[data-slot="approval-card"]')).toBeNull()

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

/** The card in the conversation, and — when `pane` says so — that conversation's Browser pane beside it. */
const renderWithPane = (store: AppStore, pane: 'none' | 'shown' | 'hidden' | 'other') =>
  act(() => {
    const profile = pane === 'other' ? 'lane-a' : sessionBrowserProfile(RUNTIME, 'session-1')
    root.render(
      <StoreProvider store={store}>
        {pane !== 'none' && (
          <KeyboardHereContext.Provider value={pane === 'hidden' ? false : null}>
            <MountProvider scope={{ area: 'right', id: 'browser-1' as never, view: browserView('https://example.com/', profile) }}>
              <BrowserPane />
            </MountProvider>
          </KeyboardHereContext.Provider>
        )}
        <PaneProvider scope={{ paneId: 'pane-1' as never, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}>
          <Approvals />
        </PaneProvider>
      </StoreProvider>,
    )
  })

const handoffCard = (): HTMLElement | null =>
  [...container.querySelectorAll<HTMLElement>('[data-slot="approval-card"]')].find((node) => node.textContent?.includes('needs you')) ?? null

/** The bar in the Browser pane, which only the pane the person is to use may draw. */
const handoffBar = (): HTMLElement | null =>
  [...container.querySelectorAll<HTMLElement>('[role="status"]')].find((node) => !node.closest('[role="dialog"]') && node.textContent?.includes('needs you')) ?? null

describe('where a hand-off is answered', () => {
  beforeEach(() => {
    ;(window as { harnessdesk?: Partial<DesktopBridge> }).harnessdesk = {
      platform: 'darwin',
      browserReady: () => {},
      browserGone: () => {},
      setBrowserLinksInPane: () => {},
    } as Partial<DesktopBridge> as DesktopBridge
  })
  afterEach(() => {
    delete (window as { harnessdesk?: DesktopBridge }).harnessdesk
  })

  it("in the conversation's own pane, on screen: the bar beside the page, and no card", () => {
    renderWithPane(storeWith([{ key: KEY, approval: handoff('Enter the code from your phone.') }]), 'shown')
    expect(handoffBar()?.textContent).toContain('Return control')
    expect(handoffCard()).toBeNull()
  })

  it("in the person's own browser: an ordinary card with both answers", async () => {
    const store = storeWith([{ key: KEY, approval: handoff('Enter the code from your phone.') }], 'system')
    renderWithPane(store, 'shown')
    const card = handoffCard()
    expect(card).not.toBeNull()
    expect(handoffBar()).toBeNull()
    expect(card!.textContent).toContain('Enter the code from your phone.')
    const returned = [...card!.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Return control'))
    expect(returned).toBeDefined()
    expect([...card!.querySelectorAll('button')].some((button) => button.textContent?.includes('Cancel'))).toBe(true)
    await act(async () => returned!.click())
    expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'held-handoff', { type: 'option', optionId: BROWSER_RETURNED })
  })

  it('in a separate window, with no pane, behind another view, or in a lane: a card', () => {
    const approvals = [{ key: KEY, approval: handoff('Sign in, then return control.') }]
    renderWithPane(storeWith(approvals, 'window'), 'shown')
    expect(handoffCard()).not.toBeNull()
    expect(handoffBar()).toBeNull()
    renderWithPane(storeWith(approvals), 'none')
    expect(handoffCard()).not.toBeNull()
    renderWithPane(storeWith(approvals), 'hidden')
    expect(handoffCard()).not.toBeNull()
    renderWithPane(storeWith(approvals), 'other')
    expect(handoffCard()).not.toBeNull()
  })

  it('without the in-app browser at all (the web build), a card', () => {
    delete (window as { harnessdesk?: DesktopBridge }).harnessdesk
    renderWithPane(storeWith([{ key: KEY, approval: handoff('Sign in, then return control.') }]), 'shown')
    expect(handoffCard()).not.toBeNull()
    expect(handoffBar()).toBeNull()
  })
})

it('titles a site question with the question itself', () => {
  renderCards(storeWith([{ key: KEY, approval: siteQuestion }]))
  const card = container.querySelector<HTMLElement>('[data-slot="approval-card"]')!
  expect(card.textContent).toContain('Allow Agent A to use example.com?')
  expect(card.textContent).toContain('Allow for this turn')
  expect(card.textContent).toContain('Decline')
})

it('takes no pointer press as the bar comes up over the page', async () => {
  vi.useFakeTimers()
  try {
    const store = storeWith([])
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <BrowserHandoffBar handoff={{ key: KEY, approval: handoff('Sign in to example.com, then return control.') }} />
        </StoreProvider>,
      )
    })
    const point = async () => {
      const target = container.querySelector<HTMLButtonElement>('[role="status"] button')!
      await act(async () => { for (const type of ['pointerdown', 'mousedown', 'click']) target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 })) })
    }
    await point()
    expect(store.respondToApproval).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(700) })
    await point()
    expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'held-handoff', { type: 'option', optionId: BROWSER_RETURNED })
  } finally {
    vi.useRealTimers()
  }
})
