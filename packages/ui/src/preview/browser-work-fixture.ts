import {
  approvalId,
  BROWSER_ALLOW_ALWAYS,
  BROWSER_ALLOW_CONVERSATION,
  BROWSER_ALLOW_TURN,
  BROWSER_CANCELLED,
  BROWSER_REFUSE,
  BROWSER_RETURNED,
  itemId,
  turnId,
  type AgentItem,
  type Approval,
  type BrowserSitesChange,
  type BrowserSitesView,
  type PlayRun,
  type Session,
  type SessionKey,
  type Turn,
} from '@harnessdesk/protocol'

import type { AppSnapshot } from '../state/store'

/**
 * Browser work in a conversation, for the frame wall: a finished stretch
 * folded into its card, the question a new site raises, the bar a hand-off
 * shows in the pane, and Settings › Browser › Sites with rules in it.
 * Everything is synthetic — a drawn page, placeholder sites.
 */

/** A small drawn page — a header, a hero and three cards — standing in for a screenshot. */
export const PREVIEW_PAGE_PICTURE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAABIklEQVR42u3csQ3CMBRFUW9CRcEEDBRGYAtGS50BQhWJBgoKKrJALMWFsbHP0x3A+qdJgQiH01kNF5wAsAALsAALsAALMGABFmBVAPy1pgcYsAE2wAbYABtgSwe+L09VGGDAgAEDBizAAizAAgwYMGDAgAVYgAVYgAEDBgwYsAALsAALsAAD9sN3P3w3wAbYABtgA2yAAW9tnObieUnsJYABAwbsrIABAwYMGDBgLwEMGDBgwIABAwYMGDBgwIABAwYMGLCzAgb8b8Cv96d4XhJ7CWDAgAE7ay/Al+sta/vP6iWAAQMG7Kx9Afu08RUNGDBgwIDLAB+HR1L5zuolgAEDBuysfQH7tPEVDRgwYMCAfwds/unOABtgA2yADTBga2QrMiRHNnC/rhsAAAAASUVORK5CYII='

const ADDRESS = 'http://localhost:5173/'

const call = (id: string, tool: string, args: Record<string, unknown>, result?: unknown[], status: 'completed' | 'inProgress' = 'completed'): AgentItem =>
  ({
    id: itemId(id),
    type: 'toolCall',
    tool,
    source: { kind: 'mcp', server: 'harnessdesk' },
    args,
    status,
    ...(result ? { result } : {}),
  }) as AgentItem

const look = (note: string) => [
  { type: 'text', text: `${note} — Storefront — ${ADDRESS}` },
  { type: 'image', url: PREVIEW_PAGE_PICTURE, mimeType: 'image/png' },
]

const cartPicture = 'a'.repeat(64) + '-12345678-1234-1234-1234-123456789abc'
const savedCart = { type: 'text', text: `Saved picture ${cartPicture} cart /demo/cart.png` }

export const PREVIEW_PLAY: PlayRun = {
  faults: ['Adding an item leaves the cart empty'],
  trust: [
    { tester: 'Scout', found: 1, falseReports: 0, sure: 1, unsure: 0, firstMs: 18000 },
    { tester: 'Explorer', found: 0, falseReports: 0, sure: 0, unsure: 0, firstMs: null },
  ],
  findings: [{ kind: 'play', id: 'finding-1a', title: 'Cart stays empty', where: '/cart', steps: '1. Open the shop\n2. Press Add to cart',
    pictures: [cartPicture], consoleErrors: ['Could not refresh cart'], tester: 'Scout', at: Date.now() - 120_000, turn: 'frame-play-cart', confidence: 'sure',
    commit: '9a76b21f'.repeat(5), verdict: 'real', fault: 0, alsoSeenBy: [] }],
}

export const playFindingTurn = (): Turn => ({
  id: turnId(PREVIEW_PLAY.findings[0]!.turn),
  status: 'completed',
  items: [
    { id: itemId('cart-ask'), type: 'userMessage', content: [{ type: 'text', text: 'Check that I can add an item to the cart.' }] },
    call('cart-picture', 'mcp__harnessdesk__browser_screenshot', { saveAs: 'cart' }, [savedCart]),
    { id: itemId('cart-answer'), type: 'assistantMessage', text: 'The cart stayed empty after I pressed Add to cart.' },
  ],
})

/** A turn that checked a page: six browser calls, one card. */
export const browserStretchTurn = (): Turn => ({
  id: turnId('frame-browser-stretch'),
  status: 'completed',
  items: [
    { id: itemId('frame-browser-ask'), type: 'userMessage', content: [{ type: 'text', text: 'Check the product cards on the dev server.' }] },
    call('frame-browser-1', 'mcp__harnessdesk__browser_open', { url: ADDRESS }, look('Opened')),
    call('frame-browser-2', 'mcp__harnessdesk__browser_read_page', {}, [{ type: 'text', text: `Storefront — ${ADDRESS}\n- heading "Storefront"\n- button "Add to cart"` }]),
    call('frame-browser-3', 'mcp__harnessdesk__browser_click', { ref: 'e12' }),
    call('frame-browser-4', 'mcp__harnessdesk__browser_screenshot', { saveAs: 'cart' }, [
      savedCart,
      ...look('Clicked'),
    ]),
    call('frame-browser-5', 'mcp__harnessdesk__browser_steps', {
      steps: [{ kind: 'key', key: 'Escape' }, { kind: 'wait', gone: '.drawer' }], shot: 'none',
    }, [{ type: 'text', text: '1. Pressed Escape\n2. Disappeared' }]),
    call('frame-browser-6', 'mcp__harnessdesk__browser_screenshot', {}, look('Pressed Escape')),
    { id: itemId('frame-browser-answer'), type: 'assistantMessage', text: 'The three product cards render, and Add to cart opens the drawer.' },
  ] as AgentItem[],
})

/**
 * The person's say over sites, as the frame's host would answer it: a fresh
 * desk's, one with rules in it, or one whose unreadable list was set aside.
 */
export const createBrowserSitesFixture = (mode: 'fresh' | 'rules' | 'reset' = 'fresh') => {
  let view: BrowserSitesView = {
    allowLocal: true,
    rules: mode === 'rules'
      ? [
          { site: 'example.com', label: 'example.com', kind: 'site', decision: 'allow', at: 3 },
          { site: 'acme.dev', label: 'acme.dev', kind: 'site', decision: 'block', at: 2 },
          { site: 'example.com', label: 'example.com', kind: 'download', decision: 'allow', at: 1 },
        ]
      : [],
    ...(mode === 'reset' ? { reset: { at: 1, file: 'browser-sites.json.corrupt-1764190000000' } } : {}),
  }
  return {
    load: async (): Promise<BrowserSitesView> => view,
    change: async (change: BrowserSitesChange): Promise<BrowserSitesView> => {
      if ('allowLocal' in change) view = { ...view, allowLocal: change.allowLocal }
      else if ('dismissReset' in change) view = { allowLocal: view.allowLocal, rules: view.rules }
      else if ('remove' in change) view = { ...view, rules: view.rules.filter((rule) => !(rule.site === change.remove.site && rule.kind === change.remove.kind)) }
      else view = { ...view, rules: [{ ...change.add, label: change.add.site, at: Date.now() }, ...view.rules.filter((rule) => !(rule.site === change.add.site && rule.kind === change.add.kind))] }
      return view
    },
  }
}

/**
 * The browser's questions to the person, for one conversation: a new site,
 * or full developer access to the conversation's browser, each drawn as an
 * approval card; or a hand-off — drawn in the pane's bar while that
 * conversation's pane is on screen in the app, and otherwise (here, with no
 * in-app browser) as an ordinary card with the same answers.
 */
export const browserQuestion = (key: SessionKey, session: Session, kind: 'site' | 'browser' | 'resize' | 'handoff' | 'signIn', agent: string): AppSnapshot['approvals'][number] => {
  const approval: Approval =
    kind === 'browser' || kind === 'resize'
      ? {
          id: approvalId('frame-browser-whole'),
          sessionId: session.id,
          requestedAt: 1,
          type: 'permission',
          summary: `Allow ${agent} full developer access to this conversation's browser?`,
          reason: 'It can read and change every site open in it, including sign-ins.',
          facts: [
            { label: 'Page', value: 'http://127.0.0.1:5173/settings', full: 'http://127.0.0.1:5173/settings?key=placeholder#activity' },
            ...(kind === 'resize' ? [{ label: 'Requested action', value: 'Resize the page to 375 × 812 px' }] : [
              { label: 'Requested action', value: 'Run JavaScript in the page' },
              { label: 'Expression', value: 'document.title' },
            ]),
          ],
          browser: { kind: 'browser' },
          options: [
            { id: BROWSER_ALLOW_TURN, label: 'Allow for this turn', intent: 'approve', lasts: 'turn' },
            { id: BROWSER_ALLOW_CONVERSATION, label: 'Allow in this conversation', intent: 'approveAlways' },
            { id: BROWSER_REFUSE, label: "Don't allow", intent: 'deny' },
          ],
        }
      : kind === 'signIn'
      ? {
          id: approvalId('frame-browser-sign-in'), sessionId: session.id, requestedAt: 1, type: 'permission',
          summary: 'Sign in to staging.acme.dev as jane@acme.dev?',
          reason: 'The browser fills the saved sign-in and submits the form. The site can read what is typed.',
          browser: { kind: 'signIn', site: 'staging.acme.dev', username: 'jane@acme.dev' },
          options: [
            { id: BROWSER_ALLOW_TURN, label: 'Allow once', intent: 'approve', once: true },
            { id: BROWSER_ALLOW_CONVERSATION, label: 'Allow for this conversation', intent: 'approveAlways' },
            { id: BROWSER_REFUSE, label: 'Deny', intent: 'deny' },
          ],
        }
      : kind === 'site'
      ? {
          id: approvalId('frame-browser-site'),
          sessionId: session.id,
          requestedAt: 1,
          type: 'permission',
          summary: `Allow ${agent} to use example.com?`,
          reason: 'It will be able to open, read and act in pages on this site.',
          facts: [{ label: 'Address', value: 'https://example.com/docs/start' }],
          browser: { kind: 'site', site: 'example.com' },
          options: [
            { id: BROWSER_ALLOW_TURN, label: 'Allow for this turn', intent: 'approve', lasts: 'turn' },
            { id: BROWSER_ALLOW_CONVERSATION, label: 'Allow in this conversation', intent: 'approveAlways' },
            { id: BROWSER_ALLOW_ALWAYS, label: 'Always allow example.com', intent: 'approveAlways', grant: 'permanent' },
            { id: BROWSER_REFUSE, label: "Don't allow", intent: 'deny' },
          ],
        }
      : {
          id: approvalId('frame-browser-handoff'),
          sessionId: session.id,
          requestedAt: 1,
          type: 'permission',
          summary: `${agent} needs you`,
          reason: 'Sign in to example.com with your account, then return control.',
          browser: { kind: 'handoff', reason: 'Sign in to example.com with your account, then return control.' },
          options: [
            { id: BROWSER_RETURNED, label: 'Return control', intent: 'approve' },
            { id: BROWSER_CANCELLED, label: 'Cancel', intent: 'cancel' },
          ],
        }
  return { key, approval }
}
