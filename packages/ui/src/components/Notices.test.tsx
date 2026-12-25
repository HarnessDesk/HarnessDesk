import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PersonNotice, RuntimeHealth, RuntimeInfo, TeamState, UsageReport } from '@harnessdesk/protocol'
import { sessionKey } from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider, useSnapshot } from '../state/context'
import { MountProvider } from '../panels/mount'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import type { Notice as StoreNotice } from '../state/snapshot'
import { emptyWorkbench, fixedSubject, type Workbench } from '../state/workbench'
import { SETTINGS_SECTIONS, type Destination } from '../state/destinations'
import type { PaneView } from '../state/layout'
import { afterDismiss, emptyNoticePolicy, withKept, withMuted, withoutKept, withSurface, type NoticeIdentity } from '../lib/notice-policy'
import { kept as keptInInbox, type InboxEntry } from '../lib/inbox'
import { ShellProvider } from '../panels/views'
import { ComposerMountsProvider, ComposerNotices, NoticeStripFallback, Notices, NoticeStripOutlet, observeNoticeLayout, useInboxMessages } from './Notices'
import { CatalogueRefusedUndo } from '../design/explorer/boards'
import { showToast as renderToast } from '../design/patterns/Notices'
import { Toaster, toast as sonner } from '../design/ui/toast'

const showToast = vi.fn()
vi.mock('../design', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../design')>()),
  showToast: (...args: Parameters<typeof import('../design').showToast>) => showToast(...args),
}))

/* What the one banner used to be, now two surfaces: a dropped link on the
   strip, and an agent's own condition on the composer (their defaults). */
const StatusBanner = ({ onSignIn }: { onSignIn: () => void }) => (
  <ShellProvider actions={{ chooseProject: () => {}, signIn: onSignIn, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
    <NoticeStripOutlet host />
    <ComposerNotices />
  </ShellProvider>
)

/**
 * The two things a persistent banner must do besides be true: go away, and
 * stay gone for as long as the user meant.
 *
 * A card that states a condition, offers one filled button and no way out
 * reads as a demand rather than as information — the "run out before it
 * refills" one offered another agent and looked like being pushed off the one
 * you had chosen. And the dismissal has to hold: the sentence carries a
 * countdown that moves every minute, so a banner that remembered the sentence
 * rather than the fact would come back a minute later.
 *
 * What these add is the case the window-keyed dismissal never covered. A
 * five-hour lane turns over five times a day, so the same warning arrives at
 * nearly every launch, honestly keyed each time. By the third one the user has
 * said what they think of it twice, and the × has to offer more than a fourth
 * chance to say it again.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  window.localStorage.clear()
  showToast.mockClear()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 120, bottom: 80, width: 120, height: 80,
    toJSON: () => ({}),
  } as DOMRect)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** A fixed reset, the way a source that reports an absolute time gives one. */
const RESETS_AT = Date.now() + 6.5 * DAY

const runtime = (id: string, name: string): RuntimeInfo =>
  ({
    id,
    name,
    capabilities: { account: true, metered: true },
    presentation: { name },
  }) as unknown as RuntimeInfo

/** Half a day into a seven-day window and 86% spent: on course to run dry. */
const racing = (id: string, resetsAt = RESETS_AT): UsageReport =>
  ({
    runtime: id,
    account: null,
    plan: null,
    lanes: [
      {
        id: 'weekly',
        label: 'Weekly',
        usedPercent: 86,
        windowMinutes: 10_080,
        resetsAt,
        usageKnown: true,
      },
    ],
    credits: null,
    spend: null,
    reached: null,
    source: { kind: 'api', label: 'from a test' },
    fetchedAt: Date.now(),
    staleAfterMs: 60_000,
    error: null,
  }) as unknown as UsageReport

/**
 * A store that actually keeps what it is told.
 *
 * The policy is the thing under test, so a stub that swallowed
 * `dismissStanding` would prove only that clicking a × hides a card in the
 * render it was clicked in — which is what the old `localStorage` version did
 * and is exactly the part that was never the problem.
 */
const makeStore = (over: Partial<AppSnapshot>) => {
  const info = runtime('a', 'Agent A')
  let snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: info.id,
    runtimes: [info],
    preferencesLoaded: true,
    sessions: new Map([[sessionKey('a', 'started'), { runtime: 'a', turns: [{ items: [] }] } as unknown as import('@harnessdesk/protocol').Session]]),
    ...over,
  }
  const listeners = new Set<() => void>()
  const patch = (next: Partial<AppSnapshot>): void => {
    snapshot = { ...snapshot, ...next }
    for (const listener of listeners) listener()
  }
  return {
    patch,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    hostTime: () => ({ lowerMs: Date.now(), upperMs: Date.now() }),
    getSnapshot: () => snapshot,
    dismissStanding: (identity: NoticeIdentity) =>
      patch({ noticePolicy: afterDismiss(snapshot.noticePolicy, identity, Date.now()) }),
    setNoticeMuted: (kind: string, muted: boolean) =>
      patch({ noticePolicy: withMuted(snapshot.noticePolicy, kind, muted) }),
    markNoticeKept: (key: string) => patch({ noticePolicy: withKept(snapshot.noticePolicy, key) }),
    clearNoticeKept: (key: string) => patch({ noticePolicy: withoutKept(snapshot.noticePolicy, key) }),
    keep: (entry: Omit<InboxEntry, 'read'>) => patch({ inbox: keptInInbox(snapshot.inbox, entry) }),
    dismissAgentNotice: (id: string) => patch({ agentNotices: snapshot.agentNotices.filter((entry) => entry.id !== id) }),
    dismissNotice: (id: string) => patch({ notices: snapshot.notices.filter((entry) => entry.id !== id) }),
    /** What `store.notice()` would append — a fresh random id each time, exactly like the real one. */
    pushNotice: (notice: Omit<StoreNotice, 'id'>) =>
      patch({ notices: [...snapshot.notices, { class: 'result', ...notice, id: Math.random().toString(36) }] }),
    setAccount: (account: AppSnapshot['account']) => patch({ account }),
    /** What the host would have been asked to write down. */
    policy: () => snapshot.noticePolicy,
  } as unknown as AppStore & { policy: () => AppSnapshot['noticePolicy']; patch: (next: Partial<AppSnapshot>) => void }
}

const mount = (over: Partial<AppSnapshot>): ReturnType<typeof makeStore> => {
  const workbench = emptyWorkbench()
  const store = makeStore({
    workbench: { ...workbench, main: { ...workbench.main, root: { kind: 'pane', id: workbench.main.focused, view: { kind: 'conversation', session: sessionKey('a' as never, 's1' as never) } } } },
    ...over,
  })
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <StatusBanner onSignIn={() => {}} />
      </StoreProvider>,
    )
  })
  return store
}

const mountNarrowOverlay = (): ReturnType<typeof makeStore> => {
  const session = sessionKey('a' as never, 's1' as never)
  const store = makeStore({
    workbench: narrowOverlayOnFocusedComposer({ kind: 'conversation', session }),
    windowWidth: 679,
    narrowWindow: true,
    usage: [racing('a')],
  })
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          {/* Phase B's narrow right panel is nonmodal: the focused main
              composer remains available and owns its notice. */}
          <NoticeStripOutlet host />
          <PaneProvider scope={{ paneId: 'focused-pane' as never, view: { kind: 'conversation', session }, sessionKey: session }}>
            <ComposerNotices />
          </PaneProvider>
        </ShellProvider>
      </StoreProvider>,
    )
  })
  return store
}

const dismiss = (): HTMLButtonElement | null =>
  container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')

const menuItem = (label: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(
    (row) => row.textContent?.includes(label) ?? false,
  ) ?? null

it('keeps the verified active warning when an unrelated report is stale', () => {
  const active = racing('a')
  const other = { ...racing('b'), fetchedAt: active.fetchedAt - 120_000 }
  mount({ usage: [active, other], carryOnPolicy: { onLimit: 'stop', otherAgents: false } })
  expect(container.textContent).toContain('will run out before it refills')
  expect(container.textContent).toContain('% left')
  expect(container.textContent).toContain('View quota')
})

it('does not assert fallback limits without Host time', () => {
  const now = Date.now()
  const store = mount({ usage: [], limits: { reached: 'other', fetchedAt: now, staleAfterMs: 120_000, windows: [] } as never })
  vi.spyOn(store, 'hostTime').mockReturnValue(null)
  act(() => store.patch({}))
  expect(container.textContent).not.toContain('New turns will fail')
})

it('does not assert undated fallback limits even with a Host clock', () => {
  mount({ usage: [], limits: { reached: 'other', windows: [] } as never })
  expect(container.textContent).not.toContain('New turns will fail')
})

it('withholds the fallback when its freshness straddles the Host interval', () => {
  const now = Date.now()
  const limits = { reached: 'other', fetchedAt: now - 119_950, staleAfterMs: 120_000, windows: [] } as never
  const store = mount({ usage: [], limits })
  vi.spyOn(store, 'hostTime').mockReturnValue({ lowerMs: now, upperMs: now + 100 })
  act(() => store.patch({}))
  expect(container.textContent).not.toContain('New turns will fail')
})

it('retains a verified fallback when there is no active report', () => {
  const now = Date.now()
  mount({ usage: [], limits: { reached: 'other', fetchedAt: now, staleAfterMs: 120_000, windows: [] } as never })
  expect(container.textContent).toContain('New turns will fail')
})

it('does not use the fallback when an active report was rejected', () => {
  const now = Date.now()
  const reading = { ...racing('a'), fetchedAt: now - 120_000 }
  mount({ usage: [reading], limits: { reached: 'other', fetchedAt: now, staleAfterMs: 120_000, windows: [] } as never })
  expect(container.textContent).not.toContain('New turns will fail')
})

it('keeps pace warnings off a fresh composer, including when quota is low', () => {
  mount({ usage: [racing('a')], sessions: new Map() })
  expect(container.textContent).not.toContain('will run out before it refills')
})

it('warns above the composer about a week that is nearly gone behind a healthy session', () => {
  const week = racing('a')
  const session = { id: 'session', label: 'Session', usedPercent: 10, windowMinutes: 300, resetsAt: Date.now() + 2.5 * HOUR, usageKnown: true }
  mount({ usage: [{ ...week, lanes: [session, ...week.lanes] } as UsageReport] })
  expect(container.textContent).toContain('will run out before it refills')
  expect(container.textContent).toContain('Weekly has 14% left')
})

it('keeps warning when only a model nobody is using has refilled since the reading', () => {
  const week = racing('a')
  const model = { id: 'weekly:fable', label: 'Weekly', scope: 'Fable', usedPercent: 100, windowMinutes: 10_080, resetsAt: Date.now() - 10_000, usageKnown: true, inactive: true }
  mount({ usage: [{ ...week, lanes: [...week.lanes, model] } as UsageReport] })
  expect(container.textContent).toContain('Weekly has 14% left')
})

it('keeps pace warnings off a working composer at 15 percent remaining', () => {
  const report = racing('a')
  mount({ usage: [{ ...report, lanes: report.lanes.map(lane => ({ ...lane, usedPercent: 85 })) }] })
  expect(container.textContent).not.toContain('will run out before it refills')
})

it('offers a way out of a warning that is only a prediction', () => {
  mount({ usage: [racing('a')] })
  expect(container.textContent).toContain('will run out before it refills')
  expect(dismiss()).not.toBeNull()
  expect(container.querySelector('[data-slot="composer-notice"]')).not.toBeNull()
})

const quietPages: readonly Destination[] = [
  { kind: 'library', section: 'skill' },
  { kind: 'teams', filter: 'active' },
  { kind: 'plugins', section: 'installed', id: null },
  { kind: 'agents', id: null },
  ...SETTINGS_SECTIONS.map(section => ({ kind: 'settings' as const, route: { kind: 'section' as const, section, focus: null } })),
  { kind: 'settings', route: { kind: 'runtime', runtime: 'a' as never } },
  { kind: 'settings', route: { kind: 'account', runtime: 'a' as never, key: 'demo' } },
  { kind: 'settings', route: { kind: 'project', root: '/work/storefront' } },
  { kind: 'settings', route: { kind: 'skill', name: 'Example skill' } },
  { kind: 'settings', route: { kind: 'add-runtime' } },
]

it.each(quietPages)('does not draw the quota prediction on $kind $route.section', destination => {
  const workbench = emptyWorkbench()
  mount({ usage: [racing('a')], workbench: { ...workbench, navigation: { ...workbench.navigation, current: destination } } })
  expect(container.textContent).not.toContain('will run out before it refills')
})

it.each(['overview', 'plans', 'spend', 'activity', 'projects'] as const)('keeps the quota prediction on Dashboard %s', view => {
  const workbench = emptyWorkbench()
  mount({ usage: [racing('a')], workbench: { ...workbench, navigation: { ...workbench.navigation, current: { kind: 'dashboard', view, scope: null } } } })
  expect(container.querySelector('[data-slot="notice-strip"]')?.textContent).toContain('Agent A will run out before it refills')
  expect(dismiss()).not.toBeNull()
})

// UX round 12-15: a forecast whose reading turned stale between two refreshes left the Dashboard and came back,
// moving the tabs under the pointer each time.
it('keeps the place of a Dashboard forecast that goes away until the person leaves the Dashboard', () => {
  const workbench = emptyWorkbench()
  const onDashboard = (view: 'overview' | 'spend') => ({ ...workbench, navigation: { ...workbench.navigation, current: { kind: 'dashboard' as const, view, scope: null } } })
  const store = mount({ usage: [racing('a')], workbench: onDashboard('overview') })
  const strip = () => container.querySelector<HTMLElement>('[data-slot="notice-strip"]')
  expect(strip()?.hasAttribute('data-held')).toBe(false)

  act(() => store.patch({ usage: [], workbench: onDashboard('spend') }))
  expect(strip()?.hasAttribute('data-held')).toBe(true)
  expect(strip()?.getAttribute('aria-hidden')).toBe('true')
  expect(strip()?.hasAttribute('inert')).toBe(true)
  expect(strip()?.getAttribute('role')).toBeNull()

  act(() => store.patch({ usage: [racing('a')] }))
  expect(strip()?.hasAttribute('data-held')).toBe(false)
  expect(strip()?.textContent).toContain('Agent A will run out before it refills')

  // Leaving the Dashboard lets the place go.
  act(() => store.patch({ usage: [], workbench }))
  expect(strip()).toBeNull()
})

it('lets the place go at once when the person puts the Dashboard forecast away', () => {
  const workbench = emptyWorkbench()
  mount({ usage: [racing('a')], workbench: { ...workbench, navigation: { ...workbench.navigation, current: { kind: 'dashboard', view: 'overview', scope: null } } } })
  act(() => dismiss()?.click())
  expect(container.querySelector('[data-slot="notice-strip"]')).toBeNull()
})

// UX round 12-15: putting the forecast away above a scrolled Spend view moved the tabs and the chart up by its height.
it('keeps a scrolled view where it was when the person puts the strip above it away', () => {
  const workbench = emptyWorkbench()
  const store = makeStore({ usage: [racing('a')], workbench: { ...workbench, navigation: { ...workbench.navigation, current: { kind: 'dashboard', view: 'spend', scope: null } } } })
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <StatusBanner onSignIn={() => {}} />
        <div data-testid="screen"><div data-testid="view" /></div>
      </StoreProvider>,
    )
  })
  const view = container.querySelector<HTMLElement>('[data-testid="view"]')!
  view.scrollTop = 300
  // The view starts under the strip, and 26px higher once the strip has gone.
  vi.spyOn(view, 'getBoundingClientRect').mockImplementation(() => {
    const top = container.querySelector('[data-slot="notice-strip"]') ? 60 : 34
    return { x: 0, y: top, left: 0, top, right: 120, bottom: top + 400, width: 120, height: 400, toJSON: () => ({}) } as DOMRect
  })
  act(() => dismiss()?.click())
  expect(container.querySelector('[data-slot="notice-strip"]')).toBeNull()
  expect(view.scrollTop).toBe(274)
})

it('puts the warning away and keeps it away', () => {
  const store = mount({ usage: [racing('a')] })
  act(() => dismiss()?.click())
  expect(container.textContent).not.toContain('will run out before it refills')

  // A fresh window a while later reads the same host state, so the same fact
  // stays put away — which is the half that `localStorage` also managed.
  act(() => root.unmount())
  root = createRoot(container)
  mount({ usage: [racing('a')], noticePolicy: store.policy() })
  expect(container.textContent).not.toContain('will run out before it refills')
})

it('says it again when the window turns over, because that much is new', () => {
  const store = mount({ usage: [racing('a')] })
  act(() => dismiss()?.click())

  act(() => root.unmount())
  root = createRoot(container)
  // A reset in a different hour is a different window and a different key.
  // Two hours rather than a whole window because `now` is fixed here: pushing
  // the reset out by seven days would put this reading before its own window
  // started, and there would be no projection left to warn about.
  mount({ usage: [racing('a', RESETS_AT + 2 * HOUR)], noticePolicy: store.policy() })
  expect(container.textContent).toContain('will run out before it refills')
})

it('offers to stop showing a kind the reader has put away twice', () => {
  // Two windows already dismissed; this is the third sighting.
  const twice = { records: { 'usage:pace': { count: 2, at: Date.now() } }, muted: [], seen: [], surfaces: {}, kept: [] }
  const store = mount({ usage: [racing('a')], noticePolicy: twice })

  act(() => dismiss()?.click())
  expect(menuItem('Stop showing this')).not.toBeNull()
  expect(menuItem('Dismiss')).not.toBeNull()
  // The card is still up: the × opened a menu rather than answering for the user.
  expect(container.textContent).toContain('will run out before it refills')

  act(() => menuItem('Stop showing this')?.click())
  expect(store.policy().muted).toContain('usage:pace')
  expect(container.textContent).not.toContain('will run out before it refills')
})

it('keeps a silenced kind away in a window it has never been dismissed in', () => {
  // No `seen` key for this window at all — the mute is what holds it.
  mount({ usage: [racing('a')], noticePolicy: { muted: ['usage:pace'], records: {}, seen: [], surfaces: {}, kept: [] } })
  expect(container.textContent).not.toContain('will run out before it refills')
})

it('leaves the plain × alone until it has been earned', () => {
  mount({ usage: [racing('a')] })
  act(() => dismiss()?.click())
  expect(menuItem('Stop showing this')).toBeNull()
})

it('leaves connection notices to the main shell without persisting a silence', () => {
  const store = mount({
    status: 'reconnecting',
    noticePolicy: { records: { link: { count: 9, at: Date.now() } }, muted: [], seen: [], surfaces: {}, kept: [] },
  })
  expect(container.textContent).not.toContain('Reconnecting to HarnessDesk')

  act(() => dismiss()?.click())
  expect(menuItem('Stop showing this')).toBeNull()
  expect(container.textContent).not.toContain('Reconnecting to HarnessDesk')
  // Nothing written down: the next drop is news again, in this window or any other.
  expect(store.policy().seen).toEqual([])
  expect(store.policy().muted).toEqual([])
})

it('waits for the host before drawing anything it might have to hide', () => {
  mount({ usage: [racing('a')], preferencesLoaded: false })
  expect(container.textContent).toBe('')
})

it('lets an agent with no account say so, and be put away too', () => {
  mount({
    account: { accounts: [], signInMethods: [{ flow: 'apiKey' }] } as unknown as AppSnapshot['account'],
  })
  expect(container.textContent).toContain('is not signed in')
  act(() => dismiss()?.click())
  expect(container.textContent).not.toContain('is not signed in')
})

it('reads the pane runtime health rather than singular default agent health (#385)', () => {
  const agentA = runtime('a', 'Agent A')
  const agentB = runtime('b', 'Agent B')

  // Default agent A is unavailable; Agent B is ready
  const store = makeStore({
    activeRuntime: agentA.id,
    runtimes: [agentA, agentB],
    health: { state: 'unavailable', message: 'Agent A CLI exited.' } as RuntimeHealth,
    healthByRuntime: {
      [agentA.id]: { state: 'unavailable', message: 'Agent A CLI exited.' } as RuntimeHealth,
      [agentB.id]: { state: 'ready' } as RuntimeHealth,
    },
  })

  // Mounting StatusBanner inside a pane for Agent B
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <PaneProvider
          scope={{
            paneId: 'p1' as never,
            view: { kind: 'conversation', session: null },
            sessionKey: sessionKey(agentB.id as never, 's1' as never),
          }}
        >
          <StatusBanner onSignIn={() => {}} />
        </PaneProvider>
      </StoreProvider>,
    )
  })

  // Should NOT display Agent A's error in Agent B's pane
  expect(container.textContent).not.toContain('Agent A CLI exited.')

  // Now when Agent B is unavailable, it SHOULD display Agent B's error in Agent B's pane
  const store2 = makeStore({
    activeRuntime: agentA.id,
    runtimes: [agentA, agentB],
    health: { state: 'ready' } as RuntimeHealth,
    healthByRuntime: {
      [agentA.id]: { state: 'ready' } as RuntimeHealth,
      [agentB.id]: { state: 'unavailable', message: 'Agent B crashed.' } as RuntimeHealth,
    },
  })

  act(() => {
    root.render(
      <StoreProvider store={store2}>
        <PaneProvider
          scope={{
            paneId: 'p1' as never,
            view: { kind: 'conversation', session: null },
            sessionKey: sessionKey(agentB.id as never, 's1' as never),
          }}
        >
          <StatusBanner onSignIn={() => {}} />
        </PaneProvider>
      </StoreProvider>,
    )
  })

  expect(container.textContent).toContain('Agent B crashed.')
})

it('reads the pane runtime account rather than singular default agent account', () => {
  const agentA = runtime('a', 'Agent A')
  const agentB = runtime('b', 'Agent B')

  // Default agent A has an account; Agent B has no accounts
  const store = makeStore({
    activeRuntime: agentA.id,
    runtimes: [agentA, agentB],
    account: { accounts: [{ kind: 'api_key', label: 'API Key' }], signInMethods: [{ flow: 'apiKey' }] } as unknown as AppSnapshot['account'],
    accountsByRuntime: {
      [agentA.id]: { accounts: [{ kind: 'api_key', label: 'API Key' }], signInMethods: [{ flow: 'apiKey' }] },
      [agentB.id]: { accounts: [], signInMethods: [{ flow: 'apiKey' }] },
    } as unknown as AppSnapshot['accountsByRuntime'],
  })

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <PaneProvider
          scope={{
            paneId: 'p1' as never,
            view: { kind: 'conversation', session: null },
            sessionKey: sessionKey(agentB.id as never, 's1' as never),
          }}
        >
          <StatusBanner onSignIn={() => {}} />
        </PaneProvider>
      </StoreProvider>,
    )
  })

  expect(container.textContent).toContain('Agent B is not signed in')
})


/**
 * The layout, not a registry, decides where a standing condition and a
 * dropped-link strip are drawn — see `mainNoticeHost`/`focusedComposerVisible`
 * in `state/workbench.ts`. These mount the real `ComposerNotices` and
 * `NoticeStripOutlet` twice at once, the way a split actually would, and ask
 * only one of them ever draws the shared message.
 */
const workbenchFocusedOn = (paneId: string, view: PaneView): Workbench => ({
  ...emptyWorkbench(),
  main: { root: { kind: 'pane', id: paneId, view }, focused: paneId, expanded: null },
})

const narrowOverlayOnFocusedComposer = (view: PaneView): Workbench => {
  const workbench = workbenchFocusedOn('focused-pane', view)
  const subject = fixedSubject(workbench.main)!
  return {
    ...workbench,
    frameTools: { [subject]: { open: true, tool: 'activity', mode: 'activity' } },
    right: {
      ...workbench.right,
      root: {
        kind: 'stack',
        id: 'overlay-stack',
        views: [{ id: 'overlay-view', view: { kind: 'activity' } }],
        active: 'overlay-view',
      },
    },
  }
}

const dockToolFocusedOverVisibleRoom = (): Workbench => {
  const workbench = workbenchFocusedOn('room-pane', { kind: 'room', room: 'room-1' })
  return {
    ...workbench,
    focus: 'activity-view',
    right: {
      ...workbench.right,
      root: {
        kind: 'stack',
        id: 'activity-stack',
        views: [{ id: 'activity-view', view: { kind: 'activity' } }],
        active: 'activity-view',
      },
    },
  }
}

it('a standing condition shows on the composer that is focused, and on no other one beside it', () => {
  const session = sessionKey('a' as never, 'focused-session' as never)
  const store = makeStore({
    account: { accounts: [], signInMethods: [{ flow: 'apiKey' }] } as unknown as AppSnapshot['account'],
    workbench: workbenchFocusedOn('focused-pane', { kind: 'conversation', session }),
  })
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <div data-testid="focused">
            <PaneProvider scope={{ paneId: 'focused-pane' as never, view: { kind: 'conversation', session }, sessionKey: session }}>
              <ComposerNotices />
            </PaneProvider>
          </div>
          <div data-testid="beside">
            <PaneProvider scope={{ paneId: 'other-pane' as never, view: { kind: 'conversation', session }, sessionKey: session }}>
              <ComposerNotices />
            </PaneProvider>
          </div>
        </ShellProvider>
      </StoreProvider>,
    )
  })
  expect(container.querySelector('[data-testid="focused"]')?.textContent).toContain('is not signed in')
  expect(container.querySelector('[data-testid="beside"]')?.textContent).toBe('')
})

it('keeps a composer notice on its focused composer beside the narrow nonmodal right panel', () => {
  const store = mountNarrowOverlay()

  expect(container.querySelectorAll('[data-slot="composer-notice"], [data-slot="notice-strip"]')).toHaveLength(1)
  expect(container.querySelector('[data-slot="notice-strip"]')).toBeNull()
  expect(container.querySelector('[data-slot="composer-notice"]')).not.toBeNull()
  expect(container.textContent).toContain('will run out before it refills')
  expect(store.policy().seen).toEqual([])
})

it('dismissing a standing notice from either outlet removes it from every outlet', () => {
  const store = mountNarrowOverlay()
  expect(container.querySelectorAll('[data-slot="composer-notice"], [data-slot="notice-strip"]')).toHaveLength(1)

  act(() => dismiss()?.click())

  expect(container.querySelectorAll('[data-slot="composer-notice"], [data-slot="notice-strip"]')).toHaveLength(0)
  expect(store.policy().seen.some((key) => key.startsWith('usage:pace:a:'))).toBe(true)
})

it('does not move the quota prediction to a tool strip over a room with no visible composer', () => {
  const session = sessionKey('a' as never, 's1' as never)
  const store = mount({
    workbench: dockToolFocusedOverVisibleRoom(),
    usage: [racing('a')],
  })

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <NoticeStripOutlet host />
          <MountProvider scope={{ area: 'main', id: 'room-pane', view: { kind: 'room', room: 'room-1' } }}>
            <PaneProvider scope={{ paneId: `room-pane:${session}` as never, view: { kind: 'conversation', session }, sessionKey: session }}>
              <ComposerNotices />
            </PaneProvider>
          </MountProvider>
        </ShellProvider>
      </StoreProvider>,
    )
  })

  expect(container.querySelectorAll('[data-slot="composer-notice"], [data-slot="notice-strip"]')).toHaveLength(0)
})

it('falls back to the strip when the focused mount is not a composer that can be seen, and never draws it twice when it is', () => {
  const notComposer = makeStore({
    account: { accounts: [], signInMethods: [{ flow: 'apiKey' }] } as unknown as AppSnapshot['account'],
    // The focused pane is a tool, not a composer — a board-only layout, in
    // effect — so no `ComposerNotices` is mounted anywhere for it, exactly as
    // the real app would not mount one inside a board or an activity view.
    // Only the strip is on screen.
    workbench: workbenchFocusedOn('p1', { kind: 'activity' }),
  })
  act(() => {
    root.render(
      <StoreProvider store={notComposer}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <div data-testid="strip">
            <NoticeStripOutlet host />
          </div>
        </ShellProvider>
      </StoreProvider>,
    )
  })
  expect(container.querySelector('[data-testid="strip"]')?.textContent).toContain('is not signed in')

  // Now the focused pane genuinely is a composer: the strip has nothing left
  // to fall back for, and the composer says it exactly once.
  const seated = sessionKey('a' as never, 's1' as never)
  const withComposer = makeStore({
    account: { accounts: [], signInMethods: [{ flow: 'apiKey' }] } as unknown as AppSnapshot['account'],
    // A real session this time: an empty conversation pane is not a composer
    // any more than a tool is, so the fallback would otherwise still fire.
    workbench: workbenchFocusedOn('p1', { kind: 'conversation', session: seated }),
  })
  act(() => {
    root.render(
      <StoreProvider store={withComposer}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <div data-testid="strip">
            <NoticeStripOutlet host />
          </div>
          <PaneProvider scope={{ paneId: 'p1' as never, view: { kind: 'conversation', session: seated }, sessionKey: seated }}>
            <div data-testid="composer">
              <ComposerNotices />
            </div>
          </PaneProvider>
        </ShellProvider>
      </StoreProvider>,
    )
  })
  expect(container.querySelector('[data-testid="strip"]')?.textContent).toBe('')
  expect(container.querySelector('[data-testid="composer"]')?.textContent).toContain('is not signed in')
  expect(container.querySelectorAll('[data-slot="composer-notice"]')).toHaveLength(1)
  expect(container.querySelectorAll('[data-slot="notice-strip"]')).toHaveLength(0)

  // Dismissing from the composer stores the standing condition's own key,
  // which the strip and every other composer outlet consult as well.
  act(() => dismiss()?.click())
  expect(container.querySelectorAll('[data-slot="composer-notice"], [data-slot="notice-strip"]')).toHaveLength(0)
})

it('a NoticeStripOutlet whose caller says it is not the layout’s host draws nothing, even carrying the same standing condition', () => {
  const store = makeStore({ health: { state: 'unavailable', reason: 'notInstalled', message: 'Agent unavailable' } })
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <div data-testid="not-host">
            <NoticeStripOutlet host={false} />
          </div>
          <div data-testid="host">
            <NoticeStripOutlet host />
          </div>
        </ShellProvider>
      </StoreProvider>,
    )
  })
  expect(container.querySelector('[data-testid="not-host"]')?.textContent).toBe('')
  expect(container.querySelector('[data-testid="host"]')?.textContent).toContain('Agent unavailable')
})

it('a room’s composer speaks for its own seats, not the window’s active session', () => {
  const codexId = 'codex' as unknown as AppSnapshot['activeRuntime']
  const inRoom: PersonNotice = {
    id: 'n1',
    from: { runtime: codexId as never, sessionId: 'in-room' as never, name: 'Reviewer' },
    where: 'composer',
    title: 'Ready to merge?',
    at: 1,
  }
  const notInRoom: PersonNotice = {
    id: 'n2',
    from: { runtime: codexId as never, sessionId: 'elsewhere' as never, name: 'Someone else' },
    where: 'composer',
    title: 'A different conversation entirely',
    at: 2,
  }
  const teams = new Map<string, TeamState>([
    [
      'room-1',
      {
        id: 'room-1',
        name: 'Room',
        updatedAt: 0,
        members: [sessionKey(codexId as never, 'in-room' as never)],
        root: '/repo',
        intents: [],
        channel: [],
        messaging: true,
      } as unknown as TeamState,
    ],
  ])
  const store = makeStore({
    activeSessionKey: sessionKey(codexId as never, 'elsewhere' as never),
    agentNotices: [inRoom, notInRoom],
    teams,
    workbench: workbenchFocusedOn('room-pane', { kind: 'room', room: 'room-1' }),
  })
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <PaneProvider scope={{ paneId: 'room-pane' as never, view: { kind: 'room', room: 'room-1' } as never, sessionKey: null }}>
            <ComposerNotices />
          </PaneProvider>
        </ShellProvider>
      </StoreProvider>,
    )
  })
  expect(container.textContent).toContain('Ready to merge?')
  expect(container.textContent).not.toContain('A different conversation entirely')
})

it('shows an Agent notice in one focused composer when a room and its member conversation are both mounted', () => {
  const codexId = 'codex' as unknown as AppSnapshot['activeRuntime']
  const member = sessionKey(codexId as never, 'in-room' as never)
  const notice: PersonNotice = {
    id: 'room-question',
    from: { runtime: codexId as never, sessionId: 'in-room' as never, name: 'Agent A' },
    where: 'composer',
    title: 'Use the room plan?',
    at: 1,
  }
  const workbench = {
    ...emptyWorkbench(),
    main: {
      root: {
        kind: 'split' as const,
        id: 'notice-split',
        direction: 'row' as const,
        ratio: 0.5,
        first: { kind: 'pane' as const, id: 'room-pane', view: { kind: 'room' as const, room: 'room-1' } },
        second: { kind: 'pane' as const, id: 'conversation-pane', view: { kind: 'conversation' as const, session: member } },
      },
      focused: 'room-pane',
      expanded: null,
    },
  } as Workbench
  const teams = new Map<string, TeamState>([['room-1', {
    id: 'room-1', name: 'Room', updatedAt: 0, members: [member], root: '/repo', intents: [], channel: [], messaging: true,
  } as unknown as TeamState]])
  const store = makeStore({ activeSessionKey: member, agentNotices: [notice], teams, workbench })

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <ComposerMountsProvider>
            <div data-testid="room">
              <MountProvider scope={{ area: 'main', id: 'room-pane', view: { kind: 'room', room: 'room-1' } }}>
                <PaneProvider scope={{ paneId: 'room-pane' as never, view: { kind: 'room', room: 'room-1' }, sessionKey: null }}>
                  <ComposerNotices />
                </PaneProvider>
              </MountProvider>
            </div>
            <div data-testid="conversation">
              <MountProvider scope={{ area: 'main', id: 'conversation-pane', view: { kind: 'conversation', session: member } }}>
                <PaneProvider scope={{ paneId: 'conversation-pane' as never, view: { kind: 'conversation', session: member }, sessionKey: member }}>
                  <ComposerNotices />
                </PaneProvider>
              </MountProvider>
            </div>
          </ComposerMountsProvider>
        </ShellProvider>
      </StoreProvider>,
    )
  })

  expect(container.querySelectorAll('[data-slot="composer-notice"]')).toHaveLength(1)
  expect(container.querySelector('[data-testid="room"]')?.textContent).toContain('Use the room plan?')
  expect(container.querySelector('[data-testid="conversation"]')?.textContent).toBe('')
})

it('shows an Agent notice in the sole matching visible composer while another pane is focused', () => {
  const codexId = 'codex' as unknown as AppSnapshot['activeRuntime']
  const member = sessionKey(codexId as never, 'in-room' as never)
  const notice: PersonNotice = {
    id: 'room-question',
    from: { runtime: codexId as never, sessionId: 'in-room' as never, name: 'Agent A' },
    where: 'composer',
    title: 'Use the room plan?',
    at: 1,
  }
  const workbench = {
    ...emptyWorkbench(),
    main: {
      root: {
        kind: 'split' as const, id: 'agent-target-split', direction: 'row' as const, ratio: 0.5,
        first: { kind: 'pane' as const, id: 'focused-activity', view: { kind: 'activity' as const } },
        second: { kind: 'pane' as const, id: 'matching-composer', view: { kind: 'conversation' as const, session: member } },
      },
      focused: 'focused-activity', expanded: null,
    },
  } as Workbench
  const store = makeStore({ activeSessionKey: null, agentNotices: [notice], workbench })

  act(() => root.render(
    <StoreProvider store={store}>
      <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
        <ComposerMountsProvider>
          <MountProvider scope={{ area: 'main', id: 'matching-composer', view: { kind: 'conversation', session: member } }}>
            <PaneProvider scope={{ paneId: 'matching-composer' as never, view: { kind: 'conversation', session: member }, sessionKey: member }}>
              <div data-testid="matching"><ComposerNotices /></div>
            </PaneProvider>
          </MountProvider>
        </ComposerMountsProvider>
      </ShellProvider>
    </StoreProvider>,
  ))
  expect(container.querySelectorAll('[data-slot="composer-notice"]')).toHaveLength(1)
  expect(container.querySelector('[data-testid="matching"]')?.textContent).toContain('Use the room plan?')
})

it('does not write the composer registry when a pane scope object changes for an unrelated snapshot update', () => {
  const codexId = 'codex' as unknown as AppSnapshot['activeRuntime']
  const member = sessionKey(codexId as never, 's1' as never)
  const workbench = workbenchFocusedOn('scope-pane', { kind: 'conversation', session: member })
  const store = makeStore({ activeSessionKey: member, workbench })
  let registryWrites = 0
  const recordRegistryWrite = () => { registryWrites += 1 }
  const PaneView = () => {
    useSnapshot()
    return (
      <MountProvider scope={{ area: 'main', id: 'scope-pane', view: { kind: 'conversation', session: member } }}>
        <PaneProvider scope={{ paneId: 'scope-pane' as never, view: { kind: 'conversation', session: member }, sessionKey: member }}>
          <ComposerNotices />
        </PaneProvider>
      </MountProvider>
    )
  }
  act(() => root.render(
    <StoreProvider store={store}>
      <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
        <ComposerMountsProvider onRegistryWrite={recordRegistryWrite}>
          <PaneView />
          <NoticeStripFallback area="main" />
        </ComposerMountsProvider>
      </ShellProvider>
    </StoreProvider>,
  ))
  const writesAfterMount = registryWrites
  act(() => store.patch({ goalMigrationPending: !store.getSnapshot().goalMigrationPending }))
  expect(registryWrites - writesAfterMount).toBe(0)
})

describe('a runtime that cannot start, on a draft', () => {
  const health: RuntimeHealth = {
    state: 'unavailable', reason: 'notInstalled',
    message: 'Agent A is not installed on this machine.', remediation: 'Install it with `npm i -g a`.',
  }
  const draw = (view: { kind: 'conversation'; session: null } | { kind: 'activity' }) => {
    const store = makeStore({ health, ...(view.kind === 'activity' ? { workbench: workbenchFocusedOn('p1', view) } : {}) })
    act(() => root.render(
      <StoreProvider store={store}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <NoticeStripOutlet host area="main" />
          {view.kind === 'conversation' && (
            <PaneProvider scope={{ paneId: 'p1' as never, view, sessionKey: null }}><ComposerNotices /></PaneProvider>
          )}
        </ShellProvider>
      </StoreProvider>,
    ))
    return [...container.querySelectorAll('[data-slot="composer-notice"], [data-slot="notice-strip"]')]
  }

  it('is left to the page, whose row says it', () => {
    expect(draw({ kind: 'conversation', session: null })).toHaveLength(0)
  })

  it('is still said where no page of its own does, with its command as code', () => {
    const [strip, ...more] = draw({ kind: 'activity' })
    expect(more).toHaveLength(0)
    expect(strip?.textContent).toContain('Agent A is not installed on this machine.')
    expect(strip?.querySelector('code')?.textContent).toBe('npm i -g a')
    expect(strip?.textContent).not.toContain('`')
  })
})

it('does not count a hidden composer and strip outlet as visible mounts', () => {
  const spent = racing('a')
  const store = makeStore({ usage: [{ ...spent, lanes: spent.lanes.map(lane => ({ ...lane, usedPercent: 100 })) }] })
  act(() => root.render(
    <StoreProvider store={store}>
      <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
        <ComposerMountsProvider>
          <div hidden>
            <NoticeStripOutlet host area="main" hostId="covered-composer-strip" />
            <ComposerNotices />
          </div>
          <NoticeStripFallback area="main" />
        </ComposerMountsProvider>
      </ShellProvider>
    </StoreProvider>,
  ))
  const strips = container.querySelectorAll('[data-slot="notice-strip"]')
  expect(strips).toHaveLength(1)
  expect(strips[0]?.closest('[hidden]')).toBeNull()
  expect(strips[0]?.closest('[data-slot="workbench-notice-fallback"]')).not.toBeNull()
})

it('counts a notice under an inert or aria-hidden ancestor as visible: it is covered or described away, not removed', () => {
  const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
    { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20, toJSON: () => ({}) } as DOMRect,
  )
  const held = document.createElement('div')
  held.setAttribute('inert', '')
  const described = document.createElement('div')
  described.setAttribute('aria-hidden', 'true')
  const probe = document.createElement('div')
  described.append(probe)
  held.append(described)
  container.append(held)
  const seen: boolean[] = []
  const stop = observeNoticeLayout(probe, (visible) => seen.push(visible))
  try {
    expect(seen).toEqual([true])
    // The same wrapper made `hidden` is the case the fallback exists for.
    const gone = document.createElement('div')
    gone.hidden = true
    const inside = document.createElement('div')
    gone.append(inside)
    container.append(gone)
    const unseen: boolean[] = []
    observeNoticeLayout(inside, (visible) => unseen.push(visible))()
    expect(unseen).toEqual([false])
  } finally {
    stop()
    rect.mockRestore()
  }
})

it('does not repeat a registry write when ResizeObserver reports unchanged visibility', () => {
  const observers: Array<{ trigger: () => void }> = []
  const previous = globalThis.ResizeObserver
  globalThis.ResizeObserver = class {
    constructor(private readonly callback: ResizeObserverCallback) {
      observers.push({ trigger: () => callback([], this as unknown as ResizeObserver) })
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver
  const probe = document.createElement('div')
  container.append(probe)
  const registryWrite = vi.fn()
  const stop = observeNoticeLayout(probe, (visible) => { if (visible) registryWrite() })
  try {
    expect(registryWrite).toHaveBeenCalledTimes(1)
    observers[0]?.trigger()
    observers[0]?.trigger()
    expect(registryWrite).toHaveBeenCalledTimes(1)
  } finally {
    stop()
    globalThis.ResizeObserver = previous
  }
})

it('a conversation composer with no pane context still speaks for the window’s active session, and a dismiss removes its question', () => {
  const codexId = 'codex' as unknown as AppSnapshot['activeRuntime']
  const active = sessionKey(codexId as never, 's1' as never)
  const notice: PersonNotice = {
    id: 'd1',
    from: { runtime: codexId as never, sessionId: 's1' as never, name: 'Checkout hardening' },
    where: 'composer',
    title: 'A or B?',
    at: 1,
  }
  const store = makeStore({ activeSessionKey: active, agentNotices: [notice] })
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <ComposerNotices />
        </ShellProvider>
      </StoreProvider>,
    )
  })
  expect(container.textContent).toContain('A or B?')
  act(() => (store as unknown as { dismissAgentNotice(id: string): void }).dismissAgentNotice('d1'))
  expect(container.textContent).not.toContain('A or B?')
})

it('shows the whole refused Undo reason immediately and keeps it until dismissed', async () => {
  const reason = 'Cannot put back /workspace/src/empty.ts: the runtime recorded no content for it. Nothing was changed.'
  showToast.mockImplementationOnce(renderToast)

  await act(async () => root.render(<CatalogueRefusedUndo />))

  expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'danger', title: reason }), { persist: true })
  await vi.waitFor(() => {
    expect(container.querySelector('[data-sonner-toast] [data-title]')?.textContent).toBe(reason)
    expect(container.querySelector('[data-sonner-toast] [data-close-button]')).not.toBeNull()
  })
})

describe('an error toast', () => {
  const failing = (message: string) => (store: ReturnType<typeof makeStore>) =>
    (store as unknown as { pushNotice(notice: Omit<StoreNotice, 'id'>): void }).pushNotice({ level: 'error', message, at: 1 })
  const mountToaster = () => {
    const store = makeStore({})
    showToast.mockImplementation(renderToast)
    act(() => root.render(<StoreProvider store={store}><Notices /><Toaster /></StoreProvider>))
    return store
  }
  const title = (text: string) => [...document.querySelectorAll('[data-sonner-toast] [data-title]')].some(node => node.textContent === text)

  it('leaves by itself after about a minute and is still in the inbox', async () => {
    vi.useFakeTimers()
    try {
      const store = mountToaster()
      await act(async () => failing('Open this conversation first.')(store))
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
      expect(title('Open this conversation first.')).toBe(true)
      expect(store.getSnapshot().inbox.map(entry => entry.title)).toEqual(['Open this conversation first.'])
      await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
      expect(title('Open this conversation first.')).toBe(false)
      expect(store.getSnapshot().inbox).toHaveLength(1)
    } finally { sonner.dismiss(); vi.useRealTimers() }
  })

  it('keeps an error that carries an action until it is closed, and does not copy it to the inbox', async () => {
    vi.useFakeTimers()
    try {
      const store = mountToaster()
      await act(async () => (store as unknown as { pushNotice(notice: Omit<StoreNotice, 'id'>): void }).pushNotice({ level: 'error', message: 'Chat is stuck.', at: 1, action: { label: 'Inspect chat', run: () => {} } }))
      await act(async () => { await vi.advanceTimersByTimeAsync(62_000) })
      expect(title('Chat is stuck.')).toBe(true)
      const close = document.querySelector<HTMLButtonElement>('[data-sonner-toast] [data-close-button]')
      expect(close).not.toBeNull()
      await act(async () => { close!.click(); await vi.advanceTimersByTimeAsync(1_000) })
      expect(title('Chat is stuck.')).toBe(false)
      expect(store.getSnapshot().inbox).toHaveLength(0)
    } finally { sonner.dismiss(); vi.useRealTimers() }
  })

  it('does not keep a failure whose kind was muted', async () => {
    vi.useFakeTimers()
    try {
      const store = makeStore({ noticePolicy: withMuted(emptyNoticePolicy(), 'toast:error', true) })
      showToast.mockImplementation(renderToast)
      act(() => root.render(<StoreProvider store={store}><Notices /><Toaster /></StoreProvider>))
      await act(async () => failing('Muted failure.')(store))
      expect(store.getSnapshot().inbox).toHaveLength(0)
    } finally { sonner.dismiss(); vi.useRealTimers() }
  })

  it('has a close control that removes it at once', async () => {
    vi.useFakeTimers()
    try {
      const store = mountToaster()
      await act(async () => failing('Could not save.')(store))
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      const close = document.querySelector<HTMLButtonElement>('[data-sonner-toast] [data-close-button]')
      expect(close).not.toBeNull()
      await act(async () => { close!.click(); await vi.advanceTimersByTimeAsync(1_000) })
      expect(title('Could not save.')).toBe(false)
    } finally { sonner.dismiss(); vi.useRealTimers() }
  })
})

it('a deliberate retry of the same failing action replaces the toast on screen instead of stacking a second one', () => {
  const store = makeStore({})
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <Notices />
      </StoreProvider>,
    )
  })
  act(() => (store as unknown as { pushNotice(notice: Omit<StoreNotice, 'id'>): void }).pushNotice({ level: 'error', message: 'The lockfile could not be saved.', at: 1 }))
  act(() => (store as unknown as { pushNotice(notice: Omit<StoreNotice, 'id'>): void }).pushNotice({ level: 'error', message: 'The lockfile could not be saved.', at: 2 }))
  expect(showToast).toHaveBeenCalledTimes(2)
  const [firstCall, secondCall] = showToast.mock.calls
  expect(firstCall![0].id).toBe(secondCall![0].id)
})

it('an action toast still keeps its own id per occurrence, so two archives in a row leave two ways back', () => {
  const store = makeStore({})
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <Notices />
      </StoreProvider>,
    )
  })
  const push = (at: number) =>
    (store as unknown as { pushNotice(notice: Omit<StoreNotice, 'id'>): void }).pushNotice({
      level: 'info',
      message: 'Archived "Checkout hardening".',
      at,
      action: { label: 'Undo', run: () => {} },
    })
  act(() => push(1))
  act(() => push(2))
  expect(showToast).toHaveBeenCalledTimes(2)
  const [firstCall, secondCall] = showToast.mock.calls
  expect(firstCall![0].id).not.toBe(secondCall![0].id)
})

it('a notice about one conversation replaces its own toast, and another conversation still gets its own', () => {
  const store = makeStore({})
  act(() => { root.render(<StoreProvider store={store}><Notices /></StoreProvider>) })
  const push = (at: number, subject: string) =>
    (store as unknown as { pushNotice(notice: Omit<StoreNotice, 'id'>): void }).pushNotice({
      level: 'info', message: 'Archived "Checkout hardening".', at, subject, action: { label: 'Undo', run: () => {} },
    })
  act(() => push(1, 'archived:a'))
  act(() => push(2, 'archived:a'))
  act(() => push(3, 'archived:b'))
  expect(showToast.mock.calls.map(([message]) => message.id)).toEqual(['archived:a', 'archived:a', 'archived:b'])
})

it('keeps a standing notice moved to "Inbox only" from Notices alone, with no composer mounted anywhere', () => {
  const policy = withSurface(emptyNoticePolicy(), 'agent:signin', 'inbox')
  const store = makeStore({
    account: { accounts: [], signInMethods: [{ flow: 'apiKey' }] } as unknown as AppSnapshot['account'],
    noticePolicy: policy,
  })
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <Notices />
        </ShellProvider>
      </StoreProvider>,
    )
  })
  expect(store.getSnapshot().inbox.map((entry) => entry.title)).toEqual(['Agent A is not signed in.'])
  expect(store.getSnapshot().inbox[0]?.read).toBe(false)
})

it('a kept sign-in notice is kept again the next time the agent signs out, once it has signed back in between', () => {
  const signedOut = { accounts: [], signInMethods: [{ flow: 'apiKey' }] } as unknown as AppSnapshot['account']
  const signedIn = { accounts: [{ kind: 'api_key', label: 'API Key' }], signInMethods: [{ flow: 'apiKey' }] } as unknown as AppSnapshot['account']
  const policy = withSurface(emptyNoticePolicy(), 'agent:signin', 'inbox')
  const store = makeStore({ account: signedOut, noticePolicy: policy })
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <Notices />
        </ShellProvider>
      </StoreProvider>,
    )
  })
  expect(store.getSnapshot().inbox.map((entry) => entry.read)).toEqual([false])

  // Signs in, in the same window: the condition clears, and its stale kept
  // key goes with it — `useKeptOnce`'s own effect catches the transition.
  const setAccount = (store as unknown as { setAccount(account: AppSnapshot['account']): void }).setAccount
  act(() => setAccount(signedIn))
  expect(store.policy().kept).toEqual([])

  // Signs out again: the same key is kept once more, unread — not refused
  // for still being on a list nothing ever took it off before.
  act(() => setAccount(signedOut))
  expect(store.getSnapshot().inbox.map((entry) => entry.read)).toEqual([false])
})

/** Renders each kept message's `go`, when it has one, as a pressable row named for the title. */
const InboxHarness = () => {
  const messages = useInboxMessages()
  return (
    <>
      {messages.map((message) => (
        <button key={message.id} onClick={() => message.go?.()}>
          {String(message.title)}
        </button>
      ))}
    </>
  )
}

it('a kept Library failure opens the Library changes page, not the import review', () => {
  const reviewImports = vi.fn()
  const openDestination = vi.fn()
  const store = Object.assign(makeStore({
    inbox: [{ id: 'fail', tone: 'danger', title: "Couldn't install changelog", at: 1, read: false, open: 'library:changes' }],
  }), { openDestination })
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports }}>
          <InboxHarness />
        </ShellProvider>
      </StoreProvider>,
    )
  })
  act(() => container.querySelector('button')?.click())
  expect(openDestination).toHaveBeenCalledWith({ kind: 'library', section: 'changes' })
  expect(reviewImports).not.toHaveBeenCalled()
})

it('a kept offer sends a person to the Library, and a kept sign-in notice to that agent’s sign-in', () => {
  const reviewImports = () => {
    calls.push('library')
  }
  const signIn = (id?: string) => {
    calls.push(`signin:${id}`)
  }
  const calls: string[] = []
  const store = makeStore({
    inbox: [
      { id: 'offer', tone: 'info', title: 'Skills to share', at: 1, read: false, open: 'settings:library' },
      { id: 'signin', tone: 'warning', title: 'Codex is not signed in.', at: 2, read: false, open: 'runtime:codex:signin' },
    ],
  })
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports }}>
          <InboxHarness />
        </ShellProvider>
      </StoreProvider>,
    )
  })
  act(() => container.querySelector('button')?.click())
  act(() => [...container.querySelectorAll('button')][1]?.click())
  expect(calls).toEqual(['library', 'signin:codex'])
})

it('the toaster consumes results only, never quiet runtime information', () => {
  const store = makeStore({ notices: [{ id: 'quiet', class: 'info', kind: 'runtime:warning', level: 'warning', message: 'A runtime warning', at: 1 }] })
  act(() => root.render(<StoreProvider store={store}><Notices /></StoreProvider>))
  expect(showToast).not.toHaveBeenCalled()
})


it.each(['composer', 'strip'] as const)('restores the %s sign-in notice when Editor hides the empty conversation', surface => {
  const key = sessionKey('a' as never, 's1' as never)
  const base = emptyWorkbench()
  const view = { kind: 'conversation' as const, session: key }
  const main = { ...base.main, root: { kind: 'pane' as const, id: 'p1', view }, focused: 'p1' }
  const subject = fixedSubject(main)!
  const workbench: Workbench = { ...base, main,
    navigation: { current: { kind: 'work', view }, back: [], forward: [] },
    frameTools: { [subject]: { tool: 'details', mode: 'details', open: true } },
  }
  const session = { id: 's1', runtime: 'a', cwd: '/workspace', createdAt: 1, updatedAt: 1, itemsLoaded: true, turns: [] } as unknown as import('@harnessdesk/protocol').Session
  const store = makeStore({
    workbench, layout: main, windowMode: 'editor', sessions: new Map([[key, session]]),
    noticePolicy: withSurface(emptyNoticePolicy(), 'agent:signin', surface),
    account: { accounts: [], signInMethods: [{ id: 'browser', label: 'Sign in', flow: 'browser' }] },
  })
  const onSignIn = vi.fn()
  act(() => root.render(<StoreProvider store={store}>
    <ShellProvider actions={{ chooseProject: () => {}, signIn: onSignIn, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
      <ComposerMountsProvider><NoticeStripFallback area="main" /></ComposerMountsProvider>
    </ShellProvider>
  </StoreProvider>))
  const signIn = () => [...container.querySelectorAll('button')].filter(one => one.textContent === 'Sign in')
  expect(signIn()).toHaveLength(1)
  act(() => signIn()[0]!.click())
  expect(onSignIn).toHaveBeenCalledOnce()
  act(() => store.patch({ workbench: { ...workbench, frameTools: { [subject]: { tool: 'conversation', mode: 'conversation', open: true } } } }))
  expect(signIn()).toHaveLength(0)
  act(() => store.patch({ workbench: { ...workbench, frameTools: { [subject]: { tool: 'conversation', mode: 'conversation', open: false } } } }))
  expect(signIn()).toHaveLength(1)
  act(() => store.patch({ windowMode: 'conversation' }))
  expect(signIn()).toHaveLength(0)
})

it('leaves sign-in to the empty conversation page, but keeps it for a transcript', () => {
  const key = sessionKey('a' as never, 's1' as never)
  const store = makeStore({ account: { accounts: [], signInMethods: [{ id: 'browser', label: 'Sign in', flow: 'browser' }] } })
  act(() => root.render(<StoreProvider store={store}>
    <PaneProvider scope={{ paneId: 'p1', view: { kind: 'conversation', session: null }, sessionKey: null }}>
      <StatusBanner onSignIn={() => {}} />
    </PaneProvider>
  </StoreProvider>))
  expect(container.textContent).not.toContain('is not signed in')
  const session = { id: 's1', runtime: 'a', cwd: '/workspace', createdAt: 1, updatedAt: 2, itemsLoaded: true, turns: [{ id: 't1', status: 'completed', items: [] }] } as unknown as import('@harnessdesk/protocol').Session
  act(() => store.patch({ sessions: new Map([[key, session]]) }))
  act(() => root.render(<StoreProvider store={store}>
    <PaneProvider scope={{ paneId: 'p1', view: { kind: 'conversation', session: key }, sessionKey: key }}>
      <StatusBanner onSignIn={() => {}} />
    </PaneProvider>
  </StoreProvider>))
  expect(container.textContent).toContain('is not signed in')
})

describe('the out-of-quota banner under the carry-on rule', () => {
  const spent = (id: string): UsageReport => {
    const report = racing(id)
    return { ...report, lanes: report.lanes.map(lane => ({ ...lane, usedPercent: 100 })) } as UsageReport
  }
  const roomy = (id: string): UsageReport => {
    const report = racing(id)
    return { ...report, lanes: report.lanes.map(lane => ({ ...lane, usedPercent: 10 })) } as UsageReport
  }
  const SESSION = sessionKey('a' as never, 's1' as never)
  const scene = (over: Partial<AppSnapshot> = {}) => mount({
    runtimes: [runtime('a', 'Agent A'), runtime('b', 'Agent B')],
    accountsByRuntime: { a: { accounts: [{ kind: 'oauth', label: 'Jane Doe' }] }, b: { accounts: [{ kind: 'oauth', label: 'Jane Doe' }] } } as never,
    usage: [spent('a'), roomy('b')],
    activeSessionKey: SESSION,
    ...over,
  })
  const action = () => [...container.querySelectorAll<HTMLButtonElement>('[data-slot="composer-notice"] button')].find(one => /Continue with|Switch to/.test(one.textContent ?? ''))

  it('offers another agent when the desk asks and lets other agents carry on', () => {
    scene()
    expect(container.textContent).toContain('Agent A is out of quota')
    expect(action()?.textContent).toBe('Continue with Agent B')
  })

  it('withholds a same-agent soonest recommendation that disagrees with the current pool action', () => {
    const now = Date.now()
    const same = (id: string) => ({ ...runtime(id, `Agent ${id}`), slot: { agent: 'a' } }) as RuntimeInfo
    const a = spent('a'), b = roomy('b'), c = roomy('c')
    const reading = (r: UsageReport, reset: number) => ({ ...r, fetchedAt: now, lanes: r.lanes.map(l => ({ ...l, resetsAt: reset })) })
    vi.spyOn(Date, 'now').mockReturnValue(now + 30 * 60_000)
    const store = scene({ runtimes: [same('a'), same('b'), same('c')], accountsByRuntime: { a: { accounts: [{ kind: 'oauth', label: 'a' }] }, b: { accounts: [{ kind: 'oauth', label: 'b' }] }, c: { accounts: [{ kind: 'oauth', label: 'c' }] } } as never,
      usage: [reading(a, now + 6 * HOUR), reading(b, now + 10 * 60_000), reading(c, now + HOUR)], accountPools: { a: { pace: 'soonest', whenOut: 'next', order: ['a', 'c', 'b'] } } as never })
    vi.spyOn(store, 'hostTime').mockReturnValue({ lowerMs: now, upperMs: now + 1 })
    act(() => store.patch({}))
    expect(container.textContent).toContain('is out of quota')
    expect(action()).toBeUndefined()
  })

  it('compares an existing pane recommendation with the already-switched new-session default', () => {
    const now = Date.now()
    const same = (id: string) => ({ ...runtime(id, `Agent ${id}`), slot: { agent: 'a' } }) as RuntimeInfo
    const a = spent('a'), b = roomy('b'), c = roomy('c')
    const reading = (r: UsageReport, reset: number) => ({ ...r, fetchedAt: now, lanes: r.lanes.map(l => ({ ...l, resetsAt: reset })) })
    const store = makeStore({ runtimes: [same('a'), same('b'), same('c')], activeRuntime: 'c' as never, activeSessionKey: SESSION,
      accountsByRuntime: { a: { accounts: [{ kind: 'oauth', label: 'a' }] }, b: { accounts: [{ kind: 'oauth', label: 'b' }] }, c: { accounts: [{ kind: 'oauth', label: 'c' }] } } as never,
      usage: [reading(a, now + 6 * HOUR), reading(b, now + 10 * 60_000), reading(c, now + HOUR)], accountPools: { a: { pace: 'soonest', whenOut: 'next', order: ['a', 'c', 'b'] } } as never })
    vi.spyOn(store, 'hostTime').mockReturnValue({ lowerMs: now, upperMs: now + 1 })
    act(() => root.render(<StoreProvider store={store}><PaneProvider scope={{ paneId: 'p1' as never, view: { kind: 'conversation', session: SESSION }, sessionKey: SESSION }}><StatusBanner onSignIn={() => {}} /></PaneProvider></StoreProvider>))
    expect(container.textContent).toContain('is out of quota')
    expect([...container.querySelectorAll('button')].some(button => /Continue with|Switch to/.test(button.textContent ?? ''))).toBe(false)
  })

  it.each(['soonest', 'manual'])('keeps an agreed same-agent %s recommendation', pace => {
    const now = Date.now()
    const same = (id: string) => ({ ...runtime(id, `Agent ${id}`), slot: { agent: 'a' } }) as RuntimeInfo
    const a = spent('a'), b = roomy('b')
    const reading = (r: UsageReport) => ({ ...r, fetchedAt: now, lanes: r.lanes.map(l => ({ ...l, resetsAt: now + HOUR })) })
    scene({ runtimes: [same('a'), same('b')], accountsByRuntime: { a: { accounts: [{ kind: 'oauth', label: 'a' }] }, b: { accounts: [{ kind: 'oauth', label: 'b' }] } } as never,
      usage: [reading(a), reading(b)], accountPools: { a: { ...(pace === 'soonest' ? { pace: 'soonest' } : {}), whenOut: 'next', order: ['a', 'b'] } } as never })
    expect(action()?.textContent).toBe('Continue with b')
  })

  it('does not offer a different same-agent account than the manual pool action', () => {
    const now = Date.now()
    const same = (id: string) => ({ ...runtime(id, `Agent ${id}`), slot: { agent: 'a' } }) as RuntimeInfo
    const reading = (r: UsageReport) => ({ ...r, fetchedAt: now, lanes: r.lanes.map(l => ({ ...l, resetsAt: now + HOUR })) })
    scene({ runtimes: [same('a'), same('b'), same('c')], accountsByRuntime: { a: { accounts: [{ kind: 'oauth', label: 'a' }] }, b: { accounts: [{ kind: 'oauth', label: 'b' }] }, c: { accounts: [{ kind: 'oauth', label: 'c' }] } } as never,
      usage: [reading(spent('a')), reading(roomy('c'))], accountPools: { a: { whenOut: 'next', order: ['a', 'b', 'c'] } } as never })
    expect(container.textContent).toContain('is out of quota')
    expect(action()).toBeUndefined()
  })

  it('withholds manual advice that disagrees with the already-selected default', () => {
    const now = Date.now()
    const same = (id: string) => ({ ...runtime(id, `Agent ${id}`), slot: { agent: 'a' } }) as RuntimeInfo
    const reading = (r: UsageReport) => ({ ...r, fetchedAt: now, lanes: r.lanes.map(l => ({ ...l, resetsAt: now + HOUR })) })
    const store = makeStore({ runtimes: [same('a'), same('b'), same('c')], activeRuntime: 'b' as never, activeSessionKey: SESSION,
      accountsByRuntime: { a: { accounts: [{ kind: 'oauth', label: 'a' }] }, b: { accounts: [{ kind: 'oauth', label: 'b' }] }, c: { accounts: [{ kind: 'oauth', label: 'c' }] } } as never,
      usage: [reading(spent('a')), reading(roomy('c'))], accountPools: { a: { whenOut: 'next', order: ['a', 'b', 'c'] } } as never })
    vi.spyOn(store, 'hostTime').mockReturnValue({ lowerMs: now, upperMs: now + 1 })
    act(() => root.render(<StoreProvider store={store}><PaneProvider scope={{ paneId: 'p1' as never, view: { kind: 'conversation', session: SESSION }, sessionKey: SESSION }}><StatusBanner onSignIn={() => {}} /></PaneProvider></StoreProvider>))
    expect(container.textContent).toContain('is out of quota')
    expect([...container.querySelectorAll('button')].some(button => /Continue with|Switch to/.test(button.textContent ?? ''))).toBe(false)
  })

  it('keeps a verified cross-agent option even when the active pool uses soonest', () => {
    scene({ accountPools: { a: { pace: 'soonest', whenOut: 'next' } } })
    expect(action()?.textContent).toBe('Continue with Agent B')
  })

  it('does not offer a stale alternative while retaining the active warning', () => {
    const current = spent('a')
    const stale = { ...roomy('b'), fetchedAt: current.fetchedAt - 120_000 }
    scene({ usage: [current, stale] })
    expect(container.textContent).toContain('Agent A is out of quota')
    expect(action()).toBeUndefined()
  })

  it('keeps the selected fresh active account warning when a later account is stale', () => {
    const now = Date.now()
    const selected = { ...spent('a'), account: 'selected', fetchedAt: now }
    const later = { ...roomy('a'), account: 'other', fetchedAt: now - 120_000 }
    scene({ usage: [selected, later, roomy('b')] })
    expect(container.textContent).toContain('Agent A is out of quota')
    expect(action()?.textContent).toBe('Continue with Agent B')
    expect(selected.account).toBe('selected')
  })

  it('does not replace a stale selected active account with a later fresh one', () => {
    const now = Date.now()
    const selected = { ...spent('a'), account: 'selected', fetchedAt: now - 120_000 }
    const later = { ...spent('a'), account: 'other', fetchedAt: now }
    scene({ usage: [selected, later, roomy('b')] })
    expect(container.textContent).not.toContain('Agent A is out of quota')
    expect(action()).toBeUndefined()
  })

  it('keeps a fresh winning alternative despite a stale later account on that runtime', () => {
    const now = Date.now()
    const fresh = { ...roomy('b'), account: 'first', fetchedAt: now }
    const stale = { ...spent('b'), account: 'second', fetchedAt: now - 120_000 }
    scene({ usage: [spent('a'), fresh, stale] })
    expect(container.textContent).toContain('Agent A is out of quota')
    expect(action()?.textContent).toBe('Continue with Agent B')
  })

  it('does not substitute a fresh second alternative for a stale winning first account', () => {
    const now = Date.now()
    const stale = { ...roomy('b'), account: 'first', fetchedAt: now - 120_000 }
    const fresh = { ...spent('b'), account: 'second', fetchedAt: now }
    scene({ usage: [spent('a'), stale, fresh] })
    expect(container.textContent).toContain('Agent A is out of quota')
    expect(action()).toBeUndefined()
  })

  it('keeps the original fresh winning alternative even when an earlier lower-ranked account is stale', () => {
    const now = Date.now()
    const stale = { ...spent('b'), account: 'first', fetchedAt: now - 120_000 }
    const fresh = { ...roomy('b'), account: 'second', fetchedAt: now }
    scene({ usage: [spent('a'), stale, fresh] })
    expect(container.textContent).toContain('Agent A is out of quota')
    expect(action()?.textContent).toBe('Continue with Agent B')
  })

  it('keeps a verified same-agent handoff when a separate account on that runtime is stale', () => {
    const now = Date.now()
    const same = (id: string) => ({ ...runtime(id, `Agent ${id}`), slot: { agent: 'a' } }) as RuntimeInfo
    const active = { ...spent('a'), account: 'active', fetchedAt: now }
    const first = { ...roomy('b'), account: 'first', fetchedAt: now }
    const later = { ...spent('b'), account: 'second', fetchedAt: now - 120_000 }
    scene({ runtimes: [same('a'), same('b')], accountsByRuntime: { a: { accounts: [{ kind: 'oauth', label: 'a' }] }, b: { accounts: [{ kind: 'oauth', label: 'b' }] } } as never,
      usage: [active, first, later], accountPools: { a: { whenOut: 'ask', order: ['a', 'b'] } } as never, carryOnPolicy: { onLimit: 'ask', otherAgents: false } })
    expect(container.textContent).toContain('is out of quota')
    expect(action()?.textContent).toBe('Continue with b')
  })

  it.each(['missing', 'expired', 'straddled'])('withholds the selected warning for %s Host time', kind => {
    const now = Date.now()
    const selected = { ...spent('a'), account: 'selected', fetchedAt: now - 119_950, staleAfterMs: 120_000 }
    const later = { ...spent('a'), account: 'other', fetchedAt: now }
    const store = scene({ usage: [selected, later, roomy('b')] })
    const clock = kind === 'missing' ? null : kind === 'expired' ? { lowerMs: now + 100, upperMs: now + 200 } : { lowerMs: now, upperMs: now + 100 }
    vi.spyOn(store, 'hostTime').mockReturnValue(clock)
    act(() => store.patch({}))
    expect(container.textContent).not.toContain('Agent A is out of quota')
    expect(action()).toBeUndefined()
  })

  it('follows the saved desk rule: Stop offers nothing', () => {
    scene({ carryOnPolicy: { onLimit: 'stop', otherAgents: true } })
    expect(container.textContent).toContain('Agent A is out of quota')
    expect(action()).toBeUndefined()
  })

  it('an agent’s own rule wins over the desk’s', () => {
    scene({ carryOnPolicy: { onLimit: 'stop', otherAgents: true }, accountPools: { a: { whenOut: 'next' } } })
    expect(action()?.textContent).toBe('Continue with Agent B')
  })

  it('offers no other agent when the desk keeps a switch inside the agent', () => {
    scene({ carryOnPolicy: { onLimit: 'ask', otherAgents: false } })
    expect(action()).toBeUndefined()
  })

  it('offers no way out of its own while a carry-on incident owns the answer', () => {
    const incident = { incidentId: 'i-1', runtime: 'a', sessionId: 's1', owner: 'chat', state: 'asked', cause: 'credits', from: { name: 'Agent A' }, openedAt: 1, choices: { wait: false }, others: [], alwaysScope: 'desk' }
    scene({ carryOnIncidents: new Map([[SESSION, incident as never]]) })
    expect(container.textContent).toContain('Agent A is out of quota')
    expect(action()).toBeUndefined()
  })

  it('asks its own pane’s conversation whether an incident owns the answer, not the focused one', () => {
    const incident = { incidentId: 'i-1', runtime: 'a', sessionId: 's1', owner: 'chat', state: 'asked', cause: 'credits', from: { name: 'Agent A' }, openedAt: 1, choices: { wait: false }, others: [], alwaysScope: 'desk' }
    const OTHER = sessionKey('a' as never, 's2' as never)
    const inPane = (pane: typeof SESSION, active: typeof SESSION) => {
      const store = makeStore({
        runtimes: [runtime('a', 'Agent A'), runtime('b', 'Agent B')],
        accountsByRuntime: { a: { accounts: [{ kind: 'oauth', label: 'Jane Doe' }] }, b: { accounts: [{ kind: 'oauth', label: 'Jane Doe' }] } } as never,
        usage: [spent('a'), roomy('b')],
        activeSessionKey: active,
        carryOnIncidents: new Map([[SESSION, incident as never]]),
      })
      act(() => {
        root.render(
          <StoreProvider store={store}>
            <PaneProvider scope={{ paneId: 'p1' as never, view: { kind: 'conversation', session: pane }, sessionKey: pane }}>
              <StatusBanner onSignIn={() => {}} />
            </PaneProvider>
          </StoreProvider>,
        )
      })
    }
    // Wherever this mount puts the banner, its own way out is the one button that names somewhere to go.
    const wayOut = () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(one => /Continue with|Switch to/.test(one.textContent ?? ''))
    // Focus is on the conversation the card is asking in; this pane's own has no incident.
    inPane(OTHER, SESSION)
    expect(container.textContent).toContain('Agent A is out of quota')
    expect(wayOut()?.textContent).toBe('Continue with Agent B')
    // This pane's conversation is the one asking, while focus is elsewhere.
    inPane(SESSION, OTHER)
    expect(container.textContent).toContain('Agent A is out of quota')
    expect(wayOut()).toBeUndefined()
  })
})

it('keeps another agent’s quota forecast off a Team composer whose seats are not that agent', () => {
  const renderRoom = (seatRuntime: string) => {
    const member = sessionKey(seatRuntime as never, 'seat-1' as never)
    const teams = new Map<string, TeamState>([['room-1', {
      id: 'room-1', name: 'Room', updatedAt: 0, members: [member], root: '/repo', intents: [], channel: [], messaging: true,
    } as unknown as TeamState]])
    const store = makeStore({ usage: [racing('a')], teams, workbench: workbenchFocusedOn('room-pane', { kind: 'room', room: 'room-1' }) })
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
            <ComposerMountsProvider>
              <MountProvider scope={{ area: 'main', id: 'room-pane', view: { kind: 'room', room: 'room-1' } }}>
                <PaneProvider scope={{ paneId: 'room-pane' as never, view: { kind: 'room', room: 'room-1' }, sessionKey: null }}>
                  <ComposerNotices />
                </PaneProvider>
              </MountProvider>
            </ComposerMountsProvider>
          </ShellProvider>
        </StoreProvider>,
      )
    })
  }
  // The window's agent is A; the Team's seats are B, so A's forecast says nothing about whether they can keep working.
  renderRoom('b')
  expect(container.textContent).not.toContain('will run out before it refills')
  renderRoom('a')
  expect(container.querySelector('[data-slot="composer-notice"]')?.textContent).toContain('will run out before it refills')
})
