import { FRAME } from '../design'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type Session, type CapabilityContribution } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { useSessionKey } from '../state/context'
import { Slot, publishComponent } from '../slots/registry'
import { MainWorkActions } from './MainWorkActions'
import { MountProvider, useMount } from './mount'
import { installPanelComponent } from '../slots/PanelBlocks'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { collapse as collapseIn, expand as expandIn } from '../state/layout'
import {
  activate,
  activeView,
  dock,
  dockViews,
  fixedSubject,
  MAX_RATIO,
  MIN_RATIO,
  moveView,
  normalizeFixedWorkbench,
  readWorkbench,
  resizeDock,
  resizeDockSplit,
  splitDock,
  toggleDock,
  swapWorkPane,
  togglePageRail,
  railFloatsBeside,
  undock,
  zoomArea,
  type Workbench as Model,
} from '../state/workbench'
import { toolOf } from '../state/frame-tools'
import { Workbench as WorkbenchBody } from './Workbench'
import * as terminalLabels from '../lib/terminal-labels'
import { TopBarProvider, useRailLeave, useWorkDetails } from './top-bar'
import { PageRailToggle } from './WorkTools'
import { ShellHostsProvider, ShellOutlets } from './shell-hosts'
import type { ComponentProps } from 'react'
const Workbench = (props: ComponentProps<typeof WorkbenchBody>) => <TopBarProvider><ShellHostsProvider><WorkbenchBody {...props} /><ShellOutlets activeOwner={null} /></ShellHostsProvider></TopBarProvider>
import { permits, views } from './views'
import './builtins'

/**
 * The four areas, drawn.
 *
 * `state/workbench.test.ts` pins the model; this pins the things only a DOM
 * can be wrong about, and each of them was:
 *
 *   A panel with nothing in it draws nothing. Not a strip, a seam and a border
 *   around an empty box.
 *
 *   Every view in a panel stays mounted. Switching tabs must not tear down a
 *   diff's scroll position or a terminal's screen, so the ones off screen are
 *   hidden rather than unmounted — and a test is the only thing that will
 *   notice when somebody "simplifies" that to rendering the active one.
 *
 *   A zoom collapses what it replaces. The row holding the split tree and the
 *   right panel has to go as a unit, or a zoomed bottom panel sits under the
 *   empty space where they were and reads as a panel that failed to expand.
 *
 *   Docking is offered by the view's own declaration. The move menu lists what
 *   `mounts` allows and nothing else; a destination that is offered and then
 *   refused teaches the wrong rule.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* The real features need a live host; what the workbench owes them is a place,
   so the doubles report the place. Registered over the built-ins, which have
   already been imported above — so the registry under test is the app's own,
   with only the drawing swapped. */
const seen: string[] = []
for (const kind of ['changes', 'activity', 'agents', 'terminal', 'git', 'conversation'] as const) {
  const definition = views.get(kind)
  if (!definition) throw new Error(`${kind} is not registered`)
  views.register({
    ...definition,
    component: () => {
      seen.push(kind)
      /* A view claiming `ownsChrome` promises to draw the panel's verbs in its
         own header, and the panel then draws no strip. A stub that skipped
         that would be testing a panel with no way to move, expand or close it
         — which is exactly the failure the flag has to be held to. */
      const owns = definition.ownsChrome === true && !useMount()?.fixed
      /* The scope a panel is drawn under is the thing worth reporting: it is
         how a docked transcript ends up about its own session while every
         other panel stays about whichever conversation is in front. */
      const key = useSessionKey()
      return (
        <div data-testid={`view-${kind}`}>
          {kind}
          {kind === 'terminal' && <textarea className="xterm-helper-textarea" aria-label="Terminal input" />}
          <span data-testid="scope">{key ?? 'none'}</span>
          {owns && <MainWorkActions />}
        </div>
      )
    },
  })
}
/* The conversation pulls in the whole transcript; the main area only needs to
   be something with a size. */
vi.mock('../components/Panes', () => ({ Panes: () => <div data-testid="panes">panes</div> }))

/* `hd.panel` is the component a plugin's panel names, published at start-up
   the same way `main.tsx` publishes it. */
installPanelComponent()

let container: HTMLDivElement
let root: Root

/* jsdom has no media queries, and the block vocabulary reads the theme. */
if (!window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  })
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  seen.length = 0
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const rig = (build: (start: Model) => Model = (start) => start, extra: Partial<AppSnapshot> = {}) => {
  let snapshot = { ...emptySnapshot(), workspace: { path: '/synthetic/project', name: 'Synthetic project' },
    status: 'open', windowWidth: 1440, windowHeight: 900, ...extra } as AppSnapshot
  // Raw compatibility fixtures retain payloads and original scopes. Right
  // and bottom project the fixed shell; the sidebar payload stays compatibility-only.
  const compatibility = Object.keys(snapshot.workbench.frameTools).length === 0
  const apply = (next: Model): void => {
    const subject = fixedSubject(next.main)
    const views = dockViews(next.right)
    const last = activeView(next.right) ?? activeView(next.bottom)
    const tool = last && toolOf(last.view.kind)
    if (compatibility && subject && tool) next = { ...next, frameTools: { ...next.frameTools,
      [subject]: { ...next.frameTools[subject], tool, mode: last!.view.kind, open: !(tool === 'terminal' ? next.bottom : next.right).collapsed } },
      toolOwners: { ...next.toolOwners, ...Object.fromEntries(views.map(one => [one.id, subject])) },
      frameSubjects: { ...next.frameSubjects, [subject]: { paneId: next.main.focused, view: next.main.root.kind === 'pane' ? next.main.root.view : { kind: 'conversation', session: null } } },
    }
    snapshot = { ...snapshot, workbench: next, layout: next.main }
  }
  apply(build(snapshot.workbench))
  const listeners = new Set<() => void>()
  const settle = (next: Model): void => {
    apply(next)
    for (const listener of listeners) listener()
  }
  const actions = {
    openTerminal: vi.fn(),
    closeTerminal: vi.fn(),
    closeTerminalDock: vi.fn(),
    takeTerminalKeys: vi.fn((_terminalId: string) => true),
  }
  const store = {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    activateView: (area: never, id: string) => settle(activate(snapshot.workbench, area, id)),
    closeView: (id: string) => settle(undock(snapshot.workbench, id)),
    moveView: (id: string, to: never) => settle(moveView(snapshot.workbench, id, to, permits)),
    resizePanel: (area: never, size: number) => settle(resizeDock(snapshot.workbench, area, size, snapshot.windowHeight)),
    resizePanelSplit: (area: never, id: string, ratio: number) =>
      settle(resizeDockSplit(snapshot.workbench, area, id, ratio)),
    togglePanel: (area: never) => settle(toggleDock(snapshot.workbench, area)),
    zoomPanel: (area: never, scope: never) => settle(zoomArea(snapshot.workbench, area, scope)),
    toggleWorkPanel: () => {
      const subject = fixedSubject(snapshot.layout)!
      const next = snapshot.workbench
      const current = next.frameTools[subject]!
      settle({ ...next, right: { ...next.right, collapsed: current.open }, bottom: current.tool === 'terminal' ? { ...next.bottom, collapsed: current.open } : next.bottom, frameTools: { ...next.frameTools, [subject]: { ...current, open: !current.open, expanded: false } } })
    },
    swapWorkPane: () => settle(swapWorkPane(snapshot.workbench)),
    togglePageRail: (page: string) => settle(togglePageRail(snapshot.workbench, page)),
    /* The main area's two halves of one press, in one write: the zoom hides
       the other *areas*, the expansion hides the other *panes*. A rig that
       implemented only the first would have passed through the bug where
       leaving a zoom never gave the split back. */
    zoomMainPane: (paneId: string, scope: never) => {
      const held = snapshot.workbench.zoom
      const leaving = held?.area === 'main' && held.scope === scope
      const main = leaving
        ? collapseIn(snapshot.workbench.main)
        : expandIn(snapshot.workbench.main, paneId as never)
      settle(zoomArea({ ...snapshot.workbench, main }, 'main', scope))
    },
    expandPane: (paneId: string) =>
      settle({ ...snapshot.workbench, main: expandIn(snapshot.workbench.main, paneId as never) }),
    collapsePane: () =>
      settle({ ...snapshot.workbench, main: collapseIn(snapshot.workbench.main) }),
    focusPane: vi.fn(),
    focusView: vi.fn(),
    ...actions,
    workSubject: () => fixedSubject(snapshot.layout),
  } as unknown as AppStore
  const resizeWindow = (windowWidth: number) => {
    snapshot = { ...snapshot, windowWidth }
    for (const listener of listeners) listener()
  }
  return { store, actions, resizeWindow, get snapshot() { return snapshot } }
}

const render = (store: AppStore): void => {
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <Workbench
          sidebar={
            <div data-testid="tree">
              sessions
              {/* The sidebar's docked panels render through the slot the real
                  `Sidebar` carries, between the session list and the account
                  row. A sidebar that omits it has nowhere to put them, which
                  is exactly the contract this stands in for. */}
              <Slot name="sidebar.panel" />
            </div>
          }
        />
      </StoreProvider>,
    )
  })
}

it('draws a named secondary transcript without replacing the main work', () => {
  const runtime = runtimeId('secondary'), id = sessionId('b'), key = sessionKey(runtime, id)
  const session = { runtime, id, title: 'Second conversation', cwd: '/project', createdAt: 1, updatedAt: 2, status: { type: 'idle' }, itemsLoaded: true, turns: [{ id: 'turn', status: 'completed', items: [{ id: 'answer', type: 'assistantMessage', text: 'Unique adjacent answer' }] }] } as unknown as Session
  const subject = fixedSubject(emptySnapshot().workbench.main)!
  const { store } = rig(undefined, { adjacentSession: { key, subject, loading: false, error: null }, sessions: new Map([[key, session]]), runtimes: [{ id: runtime, presentation: { name: 'Other agent' }, capabilities: {} } as never] })
  Object.assign(store, { closeAdjacentSession: vi.fn() })
  render(store)
  expect(container.textContent).toContain('Unique adjacent answer')
  expect(container.textContent).toContain('Second conversation')
  expect(container.textContent).toContain('Other agent')
  expect(container.querySelector('[data-testid="panes"]')).not.toBeNull()
  expect(container.querySelector('button[aria-label="Close adjacent conversation"]')).not.toBeNull()
  const region = container.querySelector<HTMLElement>('[role="region"][aria-label^="Adjacent conversation:"]')!
  act(() => region.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(store.closeAdjacentSession).toHaveBeenCalledOnce()
})

it('says in the adjacent reader, after the turn it opened with, that part of the chat is missing, in a region that was there before', () => {
  const runtime = runtimeId('secondary'), id = sessionId('b'), key = sessionKey(runtime, id)
  const turn = (name: string) => ({ id: name, status: 'completed', items: [{ id: `${name}-answer`, type: 'assistantMessage', text: `Answer ${name}` }] })
  const loading = { runtime, id, cwd: '/project', createdAt: 1, updatedAt: 2, status: { type: 'idle' }, itemsLoaded: false, turns: [] } as unknown as Session
  const subject = fixedSubject(emptySnapshot().workbench.main)!, over = { adjacentSession: { key, subject, loading: false, error: null } }
  render(rig(undefined, { ...over, sessions: new Map([[key, loading]]) }).store)
  const status = container.querySelector('[data-missing-from-copy][role="status"]')
  expect(status?.textContent).toBe('')
  const loaded = { ...loading, itemsLoaded: true, turns: [turn('one'), turn('two')] } as unknown as Session
  render(rig(undefined, { ...over, sessions: new Map([[key, loaded]]), missingFromCopy: new Map([[key, { words: '', after: 'one' as never }]]) }).store)
  expect(container.querySelector('[data-missing-from-copy][role="status"]')).toBe(status)
  expect(status?.textContent).toContain('is not in the saved conversation')
  const text = container.querySelector('[data-transcript]')?.textContent ?? '', said = text.indexOf('Part of what')
  expect(said).toBeGreaterThan(text.indexOf('Answer one'))
  expect(said).toBeLessThan(text.indexOf('Answer two'))
})

it('names the adjacent conversation by its first ask when it has no title, never by its id (kenji-34)', () => {
  const runtime = runtimeId('secondary'), id = sessionId('0f3c9a2e-5b1d-4e8a-9c7f-2a6b8d4e1f00'), key = sessionKey(runtime, id)
  const session = { runtime, id, cwd: '/project', createdAt: 1, updatedAt: 2, status: { type: 'idle' }, itemsLoaded: true, turns: [] } as unknown as Session
  const subject = fixedSubject(emptySnapshot().workbench.main)!
  const runtimes = [{ id: runtime, presentation: { name: 'Other agent' }, capabilities: {} } as never]
  const asked = rig(undefined, { adjacentSession: { key, subject, loading: false, error: null }, sessions: new Map([[key, session]]), runtimes,
    history: [{ ...session, preview: 'Add a day-to-night sky cycle' } as never] })
  render(asked.store)
  const row = () => container.querySelector<HTMLElement>('[data-slot="fixed-panel-subject"]')!
  expect(row().textContent).toContain('Add a day-to-night sky cycle · Other agent')
  expect(row().textContent).not.toContain(String(id))
  expect(row().querySelector(`[title="${String(id)}"]`)).not.toBeNull()

  act(() => root.unmount())
  root = createRoot(container)
  const bare = rig(undefined, { adjacentSession: { key, subject, loading: false, error: null }, sessions: new Map([[key, session]]), runtimes })
  render(bare.store)
  expect(row().textContent).toContain('Untitled conversation · Other agent')
  expect(row().textContent).not.toContain(String(id))

  // A first ask cut at the preview's cap gives a short name of whole words, never one cut mid-word (kenji-45).
  act(() => root.unmount())
  root = createRoot(container)
  const opening = "Add a day-to-night sky cycle and a particle trail behind the kite. Work in this session's isolated worktree, starting fr"
  expect(opening).toHaveLength(120)
  const cut = rig(undefined, { adjacentSession: { key, subject, loading: false, error: null }, sessions: new Map([[key, session]]), runtimes,
    history: [{ ...session, preview: opening } as never] })
  render(cut.store)
  expect(row().textContent).toContain('Add a day-to-night sky cycle · Other agent')
  expect(row().textContent).not.toContain('starting fr')
})

it('closes the adjacent reader on Escape from its focused header button', () => {
  const runtime = runtimeId('secondary'), id = sessionId('b'), key = sessionKey(runtime, id)
  const subject = fixedSubject(emptySnapshot().workbench.main)!
  const rigged = rig(undefined, { adjacentSession: { key, subject, loading: false, error: null } })
  const close = vi.fn()
  Object.assign(rigged.store, { closeAdjacentSession: close })
  render(rigged.store)
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="Close adjacent conversation"]')!
  const parentKeydown = vi.fn()
  document.addEventListener('keydown', parentKeydown)
  button.focus()
  expect(document.activeElement).toBe(button)
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  act(() => button.dispatchEvent(escape))
  expect(close).toHaveBeenCalledOnce()
  expect(escape.defaultPrevented).toBe(true)
  expect(parentKeydown).not.toHaveBeenCalled()
  expect(container.querySelector('[data-testid="panes"]')).not.toBeNull()
  document.removeEventListener('keydown', parentKeydown)
})

it('opens the writable conversation only when asked to reply from the adjacent reader', () => {
  const runtime = runtimeId('secondary'), id = sessionId('b'), key = sessionKey(runtime, id)
  const subject = fixedSubject(emptySnapshot().workbench.main)!
  const openSession = vi.fn(async () => false)
  const { store } = rig(undefined, {
    adjacentSession: { key, subject, loading: false, error: null },
    sessions: new Map([[key, { id, runtime, cwd: '/work', status: { type: 'idle' }, itemsLoaded: true, turns: [], createdAt: 1, updatedAt: 2 } as Session]]),
  })
  Object.assign(store, { openSession })
  render(store)
  const reply = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Open to reply')
  expect(openSession).not.toHaveBeenCalled()
  expect(reply).toBeDefined()
  act(() => reply!.click())
  expect(openSession).toHaveBeenCalledWith(id, { runtime })
})

it('labels the reader as read only without exposing a missing runtime id', () => {
  const runtime = runtimeId('private-backend-id'), id = sessionId('b'), key = sessionKey(runtime, id)
  const subject = fixedSubject(emptySnapshot().workbench.main)!
  const { store } = rig(undefined, { adjacentSession: { key, subject, loading: false, error: null }, runtimes: [] })
  render(store)
  const region = container.querySelector<HTMLElement>('[role="region"][aria-label^="Adjacent conversation:"]')!
  expect(region.textContent).toContain('Read only')
  expect(region.textContent).toContain('Agent unavailable')
  expect(region.outerHTML).not.toContain('private-backend-id')
  // The title sits on the bar's inset in its own row, ruled off from the transcript below it.
  const row = region.querySelector<HTMLElement>('[data-slot="fixed-panel-subject"]')!
  expect(row.textContent).toContain('Read only')
  expect(row.className).toContain('pl-(--hd-inset-dense)')
  expect(row.className).toContain('border-b')
})

const panels = (): HTMLElement[] => [...container.querySelectorAll<HTMLElement>('[data-slot="dock-panel"]')]

const tabs = (): string[] =>
  [...container.querySelectorAll('[aria-label="Terminal shells"] [role="tab"]')].map((tab) => tab.textContent ?? '')

const control = (label: string): HTMLButtonElement => {
  const found = [...container.querySelectorAll('button')].find(
    (entry) => entry.getAttribute('aria-label') === label,
  )
  if (!found) throw new Error(`no control labelled ${label}`)
  return found
}

const expectOnlyPanelActionAtEnd = (actions: HTMLButtonElement[], edgeButton: HTMLButtonElement): void => {
  for (const action of actions) {
    expect(action.className.includes('me-(--edge-pull)'), action.getAttribute('aria-label') ?? 'panel action edge treatment')
      .toBe(action === edgeButton)
  }
}

it('an area with nothing docked draws no panel at all', () => {
  const { store } = rig()
  render(store)
  expect(panels()).toHaveLength(0)
  expect(container.querySelector('[data-testid="panes"]')).not.toBeNull()
})

it('a fixed work tool has a primary tab and keeps its retained body', () => {
  const { store } = rig(start => dock(start, 'right', { kind: 'changes' }))
  render(store)
  const selected = container.querySelector('[aria-label="Open tools"] [role="tab"][aria-selected="true"]')
  expect(selected?.textContent).toBe('Changes')
  expect(document.getElementById(selected!.getAttribute('aria-controls')!)?.getAttribute('role')).toBe('tabpanel')
  expect(container.querySelector('[aria-label="Add tool"]')).not.toBeNull()
  expect(container.querySelector('[data-testid="view-changes"]')).not.toBeNull()
  expect(container.querySelector('[data-slot="dock-panel-tabs"]')).toBeNull()
  expect(container.querySelector('[aria-label^="Move or split"]')).toBeNull()
  expect(container.querySelector('[data-frame-region="rail"]')).not.toBeNull()
  expect(container.querySelector('[data-work-pane-header]')?.textContent).toContain('Changes')
  expect(container.querySelector('[aria-label="Swap pane into main"]')).not.toBeNull()
  expect(container.querySelector('[aria-label="Close selected tab"]')).not.toBeNull()
})

it("a repository's history in the Changes tool is named History, not Changes (#2450)", () => {
  const { store } = rig(start => dock(start, 'right', { kind: 'git', root: '/repo' }))
  render(store)
  const selected = container.querySelector('[aria-label="Open tools"] [role="tab"][aria-selected="true"]')
  expect(selected?.textContent).toBe('History')
  expect(document.getElementById(selected!.getAttribute('aria-controls')!)?.getAttribute('aria-label')).toBe('History')
})

it('terminal process documents have no split action at any width', () => {
  const { store } = rig(start => dock(dock(start, 'bottom', { kind: 'terminal', terminalId: 't1', runtime: 'codex' as never, cwd: '/repo/api' }),
    'bottom', { kind: 'terminal', terminalId: 't2', runtime: 'codex' as never, cwd: '/repo/ui' }))
  render(store)
  expect(tabs()).toEqual(['api', 'ui'])
  expect(container.querySelectorAll('[data-terminal-mount]')).toHaveLength(2)
  expect(container.querySelector('[aria-label^="Move or split"]')).toBeNull()
  expect(container.querySelector('[aria-label="Resize these panels"]')).toBeNull()
})

it('one terminal has a persistent shell tab and the pane close action', () => {
  const cwd = '/work/one/two/three/four/five/storefront'
  const { store, actions } = rig(
    start => dock(start, 'bottom', { kind: 'terminal', terminalId: 't1', runtime: 'codex' as never, cwd }),
    { home: '/work' },
  )
  render(store)

  const row = container.querySelector('[data-terminal-shell-tabs]')
  expect(row).not.toBeNull()
  expect([...row!.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual(['storefront'])
  const newShell = container.querySelector<HTMLButtonElement>('[aria-label="New shell"]')
  expect(newShell?.getAttribute('title')).toBe('New shell in ~/…/storefront')
  expect(row!.contains(newShell)).toBe(true)
  expect(row!.querySelector('[aria-label="Close terminal"]')).toBeNull()
  expect(container.querySelector('[aria-label="Close selected tab"]')).not.toBeNull()
  act(() => newShell!.click())
  expect(actions.openTerminal).toHaveBeenCalledWith({ cwd })
})

it('terminal tabs name duplicate shells by folder and each has its own close action', () => {
  const cwd = '/work/storefront'
  const { store, actions } = rig(start => dock(
    dock(start, 'bottom', { kind: 'terminal', terminalId: 't1', runtime: 'codex' as never, cwd }),
    'bottom', { kind: 'terminal', terminalId: 't2', runtime: 'codex' as never, cwd },
  ))
  render(store)

  expect(tabs()).toEqual(['1 · storefront', '2 · storefront'])
  const closeFirst = container.querySelector<HTMLButtonElement>('[aria-label="Close 1 · storefront"]')
  const closeSecond = container.querySelector<HTMLButtonElement>('[aria-label="Close 2 · storefront"]')
  expect(closeFirst).not.toBeNull()
  expect(closeSecond).not.toBeNull()
  act(() => closeSecond!.click())
  expect(actions.closeTerminal).toHaveBeenCalledWith('t2')
})

it('names shells in a conversation worktree Terminal, or by their command, never by the session folder (#2462)', () => {
  const cwd = '/work/storefront/.harnessdesk/worktrees/session-0f4c2b9e-1d2a-4c55-9a77-3b1f0e6d8c21'
  const { store } = rig(start => dock(dock(dock(start,
    'bottom', { kind: 'terminal', terminalId: 't1', runtime: 'codex' as never, cwd }),
    'bottom', { kind: 'terminal', terminalId: 't2', runtime: 'codex' as never, cwd }),
    'bottom', { kind: 'terminal', terminalId: 't3', runtime: 'codex' as never, cwd, command: ['/usr/bin/npm', 'run', 'dev'] }))
  render(store)
  expect([...container.querySelectorAll('[data-terminal-shell-tabs] [role="tab"]')].map(tab => tab.textContent)).toEqual(['1 · Terminal', '2 · Terminal', 'npm'])
})

it('terminal path titles replace home and keep both ends when shortened', () => {
  const format = Reflect.get(terminalLabels, 'terminalPathTitle') as (path: string, home: string) => string
  expect(format).toBeTypeOf('function')
  expect(format('/work/one/two/three/four/five/storefront', '/work')).toBe('~/…/storefront')
})

it('every retained work tool stays mounted under its original scope', () => {
  const { store } = rig(start => dock(dock(start, 'right', { kind: 'changes' }), 'right', { kind: 'activity' }))
  render(store)
  expect(seen.sort()).toEqual(['activity', 'changes'])
  const layers = [...container.querySelectorAll('[data-tool-mount]')]
  expect(layers).toHaveLength(2)
  expect(layers.filter(layer => layer.hasAttribute('data-hidden'))).toHaveLength(1)
  expect(layers.filter(layer => layer.hasAttribute('inert'))).toHaveLength(1)
})

/* The dock comes back into view when the person switches sessions or
   projects, not only when they open it. A retained shell that took the keys
   then ate the 1 meant for the conversation's approval card (tester, twice). */
it('a retained shell takes the keyboard only when the store says the person asked for it', async () => {
  const build = (start: Model) => dock(start, 'bottom', { kind: 'terminal', terminalId: 't1', runtime: 'codex' as never, cwd: '/repo/api' })
  const settled = () => act(async () => { await new Promise(resolve => requestAnimationFrame(() => resolve(null))) })
  const input = () => container.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')

  const quiet = rig(build)
  vi.mocked(quiet.actions.takeTerminalKeys).mockReturnValue(false)
  render(quiet.store)
  await settled()
  expect(input()).not.toBeNull()
  expect(quiet.actions.takeTerminalKeys).toHaveBeenCalledWith('t1')
  expect(document.activeElement).not.toBe(input())

  act(() => root.unmount())
  root = createRoot(container)
  const asked = rig(build)
  render(asked.store)
  await settled()
  expect(document.activeElement).toBe(input())
})

it('a terminal stays in its process frame without arrangement actions', () => {
  const { store } = rig(start => dock(start, 'bottom', { kind: 'terminal', terminalId: 't1', runtime: 'codex' as never, cwd: '/repo/api' }))
  render(store)
  expect(container.querySelector('[data-terminal-mount]')).not.toBeNull()
  expect(container.querySelector('[aria-label^="Move or split"]')).toBeNull()
  expect(dockViews(store.getSnapshot().workbench.bottom)[0]?.view.kind).toBe('terminal')
})

it('a terminal frame does not offer panel zoom', () => {
  const { store } = rig(start => dock(start, 'bottom', { kind: 'terminal', terminalId: 't1', runtime: 'codex' as never, cwd: '/repo/api' }))
  render(store)
  expect(container.querySelector('[aria-label="Give this panel the whole area"]')).toBeNull()
  expect(container.querySelector('[data-testid="panes"]')).not.toBeNull()
  expect(container.querySelector('[data-testid="tree"]')).not.toBeNull()
})

it('closing the right frame preserves its body and leaves the sidebar alone', () => {
  const right = rig(start => dock(start, 'right', { kind: 'changes' }))
  render(right.store)
  const node = container.querySelector('[data-testid="view-changes"]')
  act(() => right.store.togglePanel('right'))
  expect(container.querySelector('[data-testid="view-changes"]')).toBe(node)
  expect(node?.closest('[inert]')).not.toBeNull()
  expect(container.querySelector('[data-testid="tree"]')).not.toBeNull()
  act(() => right.store.togglePanel('right'))
  expect(container.querySelector('[data-testid="view-changes"]')).toBe(node)
  expect(node?.closest('[inert]')).toBeNull()
})

it('each seam reports the size it drives, in the units that area uses', () => {
  const { store } = rig((start) => dock(dock(start, 'right', { kind: 'changes' }), 'bottom', { kind: 'terminal', terminalId: 't1', runtime: 'codex' as never, cwd: '/repo' }))
  render(store)
  const seams = [...container.querySelectorAll('[data-slot="panel-seam"]')].map((seam) => ({
    label: seam.getAttribute('aria-label'),
    orientation: seam.getAttribute('aria-orientation'),
  }))
  expect(seams).toEqual([
    { label: 'Resize the sidebar', orientation: 'vertical' },
    { label: 'Resize the right panel', orientation: 'vertical' },
  ])
})

/**
 * The drag itself, which is the half of a seam a `data-slot` cannot see.
 *
 * These pin the thing that actually broke: the live size has to reach the
 * panel *while the pointer is down*. It went through the store once, which
 * rebuilt the workbench on every frame; then through local state, which cost
 * nothing and moved nothing, because the panel being resized is the seam's
 * sibling and reads the store. Both times the seam passed every test there
 * was. So what is asserted here is the panel's own width, mid-gesture.
 */
const seamAt = (label: string): HTMLElement => {
  const found = container.querySelector<HTMLElement>(`[data-slot="panel-seam"][aria-label="${label}"]`)
  if (!found) throw new Error(`no seam labelled ${label}`)
  return found
}

const point = (node: HTMLElement, type: string, clientX: number, clientY = 0): void => {
  act(() => {
    node.dispatchEvent(
      new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX, clientY }),
    )
  })
}

it('the sidebar tracks its seam while the pointer is down, and the store hears it once', () => {
  const harness = rig()
  const resizePanel = vi.spyOn(harness.store as unknown as Record<string, never>, 'resizePanel')
  render(harness.store)

  const seam = seamAt('Resize the sidebar')
  const shell = seam.closest('[data-slot="fixed-shell"]') as HTMLElement
  const sidebar = seam.previousElementSibling as HTMLElement

  // The column's width is the variable, or none of the rest of this reaches it.
  expect(sidebar.parentElement?.getAttribute('data-frame-region')).toBe('left')
  expect(shell.style.getPropertyValue('--frame-left-size')).toBe(`${FRAME.sidebar.width}px`)

  point(seam, 'pointerdown', FRAME.sidebar.width)
  point(seam, 'pointermove', 300)

  // Mid-drag: the panel has moved and the store has not been told anything.
  expect(shell.style.getPropertyValue('--frame-left-drag')).toBe('300px')
  expect(resizePanel).not.toHaveBeenCalled()
  // And the window is holding still — see lib/resizing.ts for what that buys.
  expect(document.documentElement.getAttribute('data-hd-resizing')).toBe('vertical')

  point(seam, 'pointerup', 300)

  expect(resizePanel).toHaveBeenCalledTimes(1)
  expect(resizePanel).toHaveBeenCalledWith('sidebar', 300)
  expect(harness.snapshot.workbench.sidebar.size).toBe(300)
  // The override is gone with the gesture: left behind it outranks every later
  // change, and the panel stops answering to anything but its own seam.
  expect(shell.style.getPropertyValue('--frame-left-drag')).toBe('')
  expect(shell.style.getPropertyValue('--frame-left-size')).toBe('300px')
  expect(document.documentElement.hasAttribute('data-hd-resizing')).toBe(false)
})

it('a seam dragged past its limit stops at the limit, and commits that', () => {
  const harness = rig()
  render(harness.store)
  const seam = seamAt('Resize the sidebar')
  const shell = seam.closest('[data-slot="fixed-shell"]') as HTMLElement

  point(seam, 'pointerdown', FRAME.sidebar.width)
  point(seam, 'pointermove', 2000)
  expect(shell.style.getPropertyValue('--frame-left-drag')).toBe('360px')
  point(seam, 'pointerup', 2000)
  expect(harness.snapshot.workbench.sidebar.size).toBe(360)
})


it('an arrow key resizes a panel for good, not just for a frame', () => {
  const harness = rig()
  render(harness.store)
  const seam = seamAt('Resize the sidebar')

  // The keyboard used to reach `onResize` and nothing else: the nudge was
  // drawn and then forgotten, so the panel snapped back at the next render.
  act(() => {
    seam.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  })
  // The nudge is 2% of the resizable span, now 200–360 px.
  expect(harness.snapshot.workbench.sidebar.size).toBe(FRAME.sidebar.width + Math.round((FRAME.sidebar.max - FRAME.sidebar.min) * 0.02))
})

/*
 * What a drag owes the window when it does not end the tidy way.
 *
 * These came out of review, and each is a state the app could not get out of:
 * the root keeps `data-hd-resizing` and the whole window loses its
 * transitions, its cursor and its text selection, with every guest frame
 * inert. Pointer up is the path that always worked; these are the other four.
 */
it('a drag that loses its pointer capture still gives the window back', () => {
  const harness = rig()
  render(harness.store)
  const seam = seamAt('Resize the sidebar')

  point(seam, 'pointerdown', FRAME.sidebar.width)
  point(seam, 'pointermove', 300)
  expect(document.documentElement.getAttribute('data-hd-resizing')).toBe('vertical')

  // No pointerup: the browser takes the capture away, which it does whenever
  // the captured node is removed.
  act(() => {
    seam.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 1 }))
  })
  expect(document.documentElement.hasAttribute('data-hd-resizing')).toBe(false)
  expect(harness.snapshot.workbench.sidebar.size).toBe(300)
})

it('a seam unmounted mid-drag gives the window back', () => {
  const harness = rig()
  render(harness.store)
  point(seamAt('Resize the sidebar'), 'pointerdown', FRAME.sidebar.width)
  point(seamAt('Resize the sidebar'), 'pointermove', 320)
  expect(document.documentElement.getAttribute('data-hd-resizing')).toBe('vertical')

  // The pane goes while the pointer is still down — a shortcut, a zoom, a view
  // dragged to another edge. Nothing will ever deliver pointerup to it.
  act(() => root.unmount())
  expect(document.documentElement.hasAttribute('data-hd-resizing')).toBe(false)
  root = createRoot(container)
})

it('a drag that ends where it began leaves no override behind', () => {
  const harness = rig()
  render(harness.store)
  const seam = seamAt('Resize the sidebar')
  const shell = seam.closest('[data-slot="fixed-shell"]') as HTMLElement

  point(seam, 'pointerdown', FRAME.sidebar.width)
  point(seam, 'pointermove', 300)
  point(seam, 'pointermove', FRAME.sidebar.width) // all the way back
  point(seam, 'pointerup', FRAME.sidebar.width)

  // The store never changed, so nothing re-rendered and the layout effect that
  // normally clears the override never ran. Left behind, it outranks every
  // later change and the panel stops answering to anything but its own seam.
  expect(shell.style.getPropertyValue('--frame-left-drag')).toBe('')
  expect(harness.snapshot.workbench.sidebar.size).toBe(FRAME.sidebar.width)
})

it('a cancelled drag keeps the size it started with', () => {
  const harness = rig()
  render(harness.store)
  const seam = seamAt('Resize the sidebar')
  const shell = seam.closest('[data-slot="fixed-shell"]') as HTMLElement

  point(seam, 'pointerdown', FRAME.sidebar.width)
  point(seam, 'pointermove', 400)
  act(() => {
    seam.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1 }))
  })

  // Cancel is not a quiet commit: the gesture was abandoned, so the panel goes
  // back to the size it had rather than keeping wherever the pointer got to.
  expect(harness.snapshot.workbench.sidebar.size).toBe(FRAME.sidebar.width)
  expect(shell.style.getPropertyValue('--frame-left-drag')).toBe('')
  expect(document.documentElement.hasAttribute('data-hd-resizing')).toBe(false)
})

it('the arrow keys move a seam the way they point, on both edges', () => {
  const harness = rig((start) => dock(start, 'right', { kind: 'changes' }))
  render(harness.store)

  const press = (label: string, key: string): void => {
    act(() => {
      seamAt(label).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    })
  }

  // The sidebar hugs the left edge: right is bigger.
  press('Resize the sidebar', 'ArrowRight')
  expect(harness.snapshot.workbench.sidebar.size).toBeGreaterThan(FRAME.sidebar.width)

  // The right panel hugs the other one, so a *larger* panel puts its seam
  // further left. ArrowRight walking the seam left is the arrow disagreeing
  // with the screen, which is the one thing the separator pattern forbids.
  const before = harness.snapshot.workbench.right.size
  press('Resize the right panel', 'ArrowRight')
  expect(harness.snapshot.workbench.right.size).toBeLessThan(before)
  press('Resize the right panel', 'ArrowLeft')
  expect(harness.snapshot.workbench.right.size).toBe(before)
})

it('one terminal process uses one panel bar for its shell tabs', () => {
  const { store } = rig(start => dock(start, 'bottom', { kind: 'terminal', terminalId: 't1', runtime: 'codex' as never, cwd: '/repo/api' }))
  render(store)
  expect(tabs()).toEqual(['api'])
  expect(container.querySelector('[data-terminal-shell-tabs]')).not.toBeNull()
  expect(container.querySelectorAll('[data-terminal-mount]')).toHaveLength(1)
  expect(container.querySelectorAll('[data-terminal-shell-tabs]')).toHaveLength(1)
  expect(container.querySelectorAll('[data-work-pane-header]')).toHaveLength(1)
  expect(container.querySelector('[data-slot="dock-panel-tabs"]')).toBeNull()
})

it('the main area gives its edge to zoom when it cannot close', () => {
  const { store } = rig((start) => ({
    ...start,
    main: {
      ...start.main,
      root: { ...start.main.root, view: { kind: 'git' as const, root: '/repo' } },
    },
  }))
  const pane = store.getSnapshot().layout.root
  if (pane.kind !== 'pane') throw new Error('the initial main area is a single pane')
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <MountProvider scope={{ area: 'main', id: pane.id, view: pane.view }}>
          <MainWorkActions />
        </MountProvider>
      </StoreProvider>,
    )
  })
  expect(container.querySelectorAll('[aria-label^="Close "]')).toHaveLength(0)
  const zoom = control('Fill the window')
  expectOnlyPanelActionAtEnd([zoom], zoom)
})





it('bottom renders only terminal documents while retaining unsupported payloads', () => {
  const { store } = rig(start => dock(dock(start, 'bottom', { kind: 'terminal', terminalId: 't1', runtime: 'codex' as never, cwd: '/repo/api' }), 'bottom', { kind: 'changes' }))
  render(store)
  expect(container.querySelector('[data-testid="view-terminal"]')).not.toBeNull()
  expect(container.querySelector('[data-testid="view-changes"]')).toBeNull()
  expect(dockViews(store.getSnapshot().workbench.bottom).map(entry => entry.view.kind)).toEqual(['terminal', 'changes'])
})

it('main holds exactly two things, and the registry is where that is true', () => {
  // The rule the whole layout rests on, asserted over the *whole* registry
  // rather than the two kinds someone remembered. A new view that declares
  // main fails here, which is the only place it can be caught before it ships:
  // once a feature can be in the middle, the middle stops being a fixed point
  // and becomes wherever the last click landed.
  const inMain = views
    .all()
    .filter((definition) => definition.mounts.includes('main'))
    .map((definition) => definition.kind)
    .sort()
  expect(inMain).toEqual(['conversation', 'room'])

  // And they are main-*only*: a conversation that could be docked is a
  // conversation that moves, and then main is no longer a fixed point either.
  expect(views.get('conversation')?.mounts).toEqual(['main'])
  expect(views.get('room')?.mounts).toEqual(['main'])
})

it('a panel that only works at one edge declares only that edge', () => {
  // The browser is the first entry to constrain by *shape* rather than by
  // preference: the bottom dock trades height for width, and a page a few rows
  // tall is not a page. Because the move menu reads this list, the constraint
  // reaches the person as an item that is not offered rather than one that is
  // offered and then refused.
  expect(views.get('browser')?.mounts).toEqual(['right'])
  // A terminal is the same argument inverted, which is why it leads with bottom.
  expect(views.get('terminal')?.mounts[0]).toBe('bottom')
  expect(views.get('git')?.mounts[0]).toBe('right')
})

it('a plugin panel cannot ask for the main area', () => {
  // Enforced by the type (`UiDock` excludes main) so it cannot be written; this
  // pins the registry's own superset too, because that list is what a
  // restored layout is checked against before the plugin host is back up.
  expect(views.get('plugin')?.mounts).not.toContain('main')
})

it('a retained docked conversation does not draw a second subject, and Changes reads the current subject', () => {
  const docked = 'codex\u0000docked'
  const inFront = 'codex\u0000in-front'
  const { store } = rig(
    (start) => {
      const main = { ...start.main, root: { kind: 'pane' as const, id: start.main.focused, view: { kind: 'conversation' as const, session: inFront as never } } }
      return dock(dock({ ...start, main }, 'right', { kind: 'conversation', session: docked } as never), 'right', { kind: 'changes' })
    },
    { activeSessionKey: inFront } as Partial<AppSnapshot>,
  )
  render(store)

  const scopes = [...container.querySelectorAll('[data-testid="scope"]')].map((s) => s.textContent)
  // The old transcript remains available for lifecycle operations, without
  // drawing another work subject. Changes still reads the current conversation.
  expect(scopes).toEqual([inFront])
  expect(dockViews(store.getSnapshot().workbench.right).find(one => one.view.kind === 'conversation')?.view)
    .toEqual({ kind: 'conversation', session: docked })
})

it('a tool dropped into the main area keeps its verbs', () => {
  /*
   * Reported from the running app: drag a panel to the middle and there is no
   * way to close it. The main area draws no strip, so a view that owns its
   * header has to draw the verbs there — and `chrome` was excluding `main`
   * outright, which is precisely where the strip never exists.
   */
  const { store } = rig()
  /* A split, because that is the shape a drag into the middle produces — and
     because `layout.ts` refuses to close the last pane, so a lone one is
     correctly not closable and would prove nothing here. */
  const main = {
    ...store.getSnapshot().workbench.main,
    root: {
      kind: 'split' as const,
      id: 's1',
      direction: 'row' as const,
      ratio: 0.5,
      first: { kind: 'pane' as const, id: 'p0', view: { kind: 'conversation' as const, session: null } },
      second: { kind: 'pane' as const, id: 'p1', view: { kind: 'git' as const, root: '/repo' } },
    },
    focused: 'p1',
  }
  /* One object, returned by identity. `useSyncExternalStore` compares
     snapshots by reference, so a getter that builds a fresh one each call
     re-renders forever. */
  const snapshot = {
    ...store.getSnapshot(),
    workbench: { ...store.getSnapshot().workbench, main },
    layout: main,
  } as AppSnapshot
  const single = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    focusPane: vi.fn(),
    focusView: vi.fn(),
    workSubject: () => fixedSubject(snapshot.layout),
  } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={single}>
        <MountProvider scope={{ area: 'main', id: 'p1', view: { kind: 'git', root: '/repo' } }}>
          <MainWorkActions />
        </MountProvider>
      </StoreProvider>,
    )
  })
  // "Fill the window", not "the whole area": in the middle the whole area is
  // what this already has, and asking for it moved nothing. The label says
  // which of the two zooms the press will actually perform.
  expect(container.querySelectorAll('[aria-label="Fill the window"]')).toHaveLength(1)
  expect(container.querySelectorAll('[aria-label="Give this panel the whole area"]')).toHaveLength(0)
  expect(container.querySelectorAll('[aria-label^="Move or split"]')).toHaveLength(0)
  // And a close, because the main area has no tab carrying one. Without this
  // the panel could be dragged to the middle and never got rid of.
  expect(container.querySelectorAll('[aria-label^="Close "]')).toHaveLength(1)
  const zoom = control('Fill the window')
  const close = container.querySelector<HTMLButtonElement>('button[aria-label^="Close "]')
  if (!close) throw new Error('no close action in the main area')
  expectOnlyPanelActionAtEnd([zoom, close], close)
})





it('a plugin panel says so when its plugin is not running', () => {
  const view = {
    kind: 'plugin' as const,
    contribution: 'c1',
    label: 'Coverage',
    mounts: ['right', 'bottom'] as const,
  }
  const { store } = rig((start) => dock(start, 'right', view))
  render(store)

  // The tab is the plugin's own label, carried on the view — so a restored
  // layout names its panels before the plugin host has come back up.
  expect(tabs()).toEqual([])
  expect(container.querySelector('[data-tool-mount]')).not.toBeNull()
  expect(container.textContent).toContain('not running')
})

it('and draws the published component once the contribution is there', () => {
  const contribution = {
    kind: 'ui',
    id: 'c1',
    owner: 'p1',
    slot: 'sidebar.panel',
    label: 'Coverage',
    order: 100,
    component: 'hd.panel',
    mounts: ['right'],
    data: { blocks: [{ type: 'markdown', text: 'Lines covered: 91%' }] },
  } as unknown as CapabilityContribution

  const view = { kind: 'plugin' as const, contribution: 'c1', label: 'Coverage', mounts: ['right'] as const }
  let snapshot = {
    ...emptySnapshot(),
    status: 'open',
    contributions: [contribution],
  } as AppSnapshot
  const admitted = dock(snapshot.workbench, 'right', view)
  const subject = fixedSubject(admitted.main)!
  const id = dockViews(admitted.right)[0]!.id
  snapshot = { ...snapshot, workbench: { ...admitted,
    frameTools: { [subject]: { tool: 'details', mode: 'plugin', open: true } },
    toolOwners: { [id]: subject },
    frameSubjects: { [subject]: { paneId: admitted.main.focused, view: admitted.main.root.kind === 'pane' ? admitted.main.root.view : { kind: 'conversation', session: null } } },
  } }
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    focusPane: vi.fn(),
    focusView: vi.fn(),
    workSubject: () => fixedSubject(snapshot.layout),
  } as unknown as AppStore

  render(store)
  // No plugin code runs in the window: the contribution names a component the
  // renderer publishes, and the renderer draws its data.
  expect(container.textContent).toContain('Lines covered: 91%')
})

/**
 * The placement law, walked end to end.
 *
 * The rules above are each pinned in isolation; this is the journey a person
 * actually takes — open a panel, switch to it, move it, expand it, put it back,
 * close it — because every one of those steps has to leave the *middle* alone,
 * and nothing that checks one step at a time can notice that it did not.
 */
it('fixed tool selection and explicit resource close leave main intact', () => {
  const r = rig(start => dock(dock(start, 'right', { kind: 'changes' }), 'right', { kind: 'activity' }))
  render(r.store)
  const main = r.snapshot.workbench.main
  const entries = dockViews(r.snapshot.workbench.right)
  const original = container.querySelector('[data-testid="view-changes"]')
  act(() => r.store.activateView('right', entries[0]!.id))
  expect(container.querySelector('[data-testid="view-changes"]')).toBe(original)
  expect(r.snapshot.workbench.main).toBe(main)
  act(() => r.store.closeView(entries[1]!.id))
  expect(dockViews(r.snapshot.workbench.right).map(entry => entry.id)).toEqual([entries[0]!.id])
  expect(r.snapshot.workbench.main).toBe(main)
  expect(container.querySelector('[data-testid="panes"]')).not.toBeNull()
})

it('fixed tools expose no free move menu and the model refuses main', () => {
  const r = rig(start => dock(start, 'right', { kind: 'changes' }))
  render(r.store)
  expect(container.querySelector('[aria-label^="Move or split"]')).toBeNull()
  const before = r.snapshot.workbench
  const id = dockViews(before.right)[0]!.id
  expect(moveView(before, id, 'main', permits)).toBe(before)
})

/**
 * The verb in the corner of the middle, which used to be a press that changed
 * nothing.
 *
 * A room or a board fills the main area with no dock open, and the button
 * asked for the *content* scope — which hides the right panel, the bottom
 * panel, and nothing else. With neither of those open the screen did not move
 * and only the icon changed, so the control read as broken. Reported from the
 * running app in exactly those words.
 *
 * The main area is the content area, so the only zoom it can ask for is the
 * window's — and the way back has to undo both halves of the press, which it
 * did not: the zoom cleared and the expansion did not, so a pane that had
 * shared a split never came back.
 */
it('the middle expands to the window, and the way back undoes both halves', () => {
  /* A split, because the second half of the press is the *expansion* — what
     hides the pane beside this one — and a lone pane has nothing to hide. */
  const r = rig((start) => ({
    ...start,
    main: {
      ...start.main,
      root: {
        kind: 'split' as const,
        id: 's1',
        direction: 'row' as const,
        ratio: 0.5,
        first: { kind: 'pane' as const, id: 'p-room', view: { kind: 'room' as const, room: 'room-1' } },
        second: { kind: 'pane' as const, id: 'p1', view: { kind: 'git' as const, root: '/repo' } },
      },
      focused: 'p-room',
    },
  }))
  act(() => {
    root.render(
      <StoreProvider store={r.store}>
        <Workbench sidebar={<div data-testid="tree">sessions</div>} />
        <MountProvider scope={{ area: 'main', id: 'p-room', view: { kind: 'room', room: 'room-1' } }}>
          <MainWorkActions />
        </MountProvider>
      </StoreProvider>,
    )
  })

  const sidebarHidden = (): boolean =>
    container.querySelector('[data-testid="tree"]')?.parentElement?.hasAttribute('data-hidden') ?? false
  expect(sidebarHidden()).toBe(false)

  act(() => control('Fill the window').click())
  // The whole window, so the sidebar goes too — that is the difference between
  // `window` and `content`, and the only one of the two that moves anything
  // when the thing being expanded is already the middle.
  expect(r.snapshot.workbench.zoom).toEqual({ area: 'main', scope: 'window' })
  expect(sidebarHidden()).toBe(true)
  // And the other half of the same press: the pane beside it in the split.
  expect(r.snapshot.workbench.main.expanded).toBe('p-room')

  act(() => control('Back to the layout').click())
  expect(r.snapshot.workbench.zoom).toBeNull()
  expect(sidebarHidden()).toBe(false)
  // The half that used to be left behind: the layout stayed expanded, so the
  // pane beside it was gone for good and no further press could bring it back.
  expect(r.snapshot.workbench.main.expanded).toBeNull()
})

/**
 * The upgrade path, which is the one every existing user takes exactly once.
 *
 * `readZoom` restores `scope: 'content'` for anything a previous version
 * saved, and the middle can no longer *ask* for that scope. `zoomArea` reads a
 * press as "leave" only when the scope matches what it is holding, so pressing
 * the mount's own scope widened `content` to `window` and stayed zoomed —
 * under a button whose label said "Back to the layout". Two presses to leave,
 * and only for people who already had the app open.
 */
it('leaves a zoom this build would no longer have asked for, in one press', () => {
  const r = rig((start) => ({
    ...start,
    // What a layout saved before `zoomScope` existed restores as.
    zoom: { area: 'main' as const, scope: 'content' as const },
    main: {
      ...start.main,
      root: {
        kind: 'split' as const,
        id: 's1',
        direction: 'row' as const,
        ratio: 0.5,
        first: { kind: 'pane' as const, id: 'p-room', view: { kind: 'room' as const, room: 'room-1' } },
        second: { kind: 'pane' as const, id: 'p1', view: { kind: 'git' as const, root: '/repo' } },
      },
      focused: 'p-room',
      expanded: 'p-room',
    },
  }))
  act(() => {
    root.render(
      <StoreProvider store={r.store}>
        <Workbench sidebar={<div data-testid="tree">sessions</div>} />
        <MountProvider scope={{ area: 'main', id: 'p-room', view: { kind: 'room', room: 'room-1' } }}>
          <MainWorkActions />
        </MountProvider>
      </StoreProvider>,
    )
  })

  // The button says the press will leave, so the press must leave.
  act(() => control('Back to the layout').click())
  expect(r.snapshot.workbench.zoom, 'one press of "Back to the layout" leaves').toBeNull()
  expect(r.snapshot.workbench.main.expanded).toBeNull()
})

/**
 * A strip is a handle for the window, and its controls are not.
 *
 * `DockPanelBar` was the one piece of chrome in the app that was not a drag
 * region, so a room or a board in the middle drew a full-width bar under the
 * traffic lights that could not be dragged. Asserted on the rendered DOM
 * rather than the source, because what matters is which boxes carry the
 * classes once the components have composed.
 */
it('a work tool has no second draggable panel strip', () => {
  const { store } = rig(start => dock(dock(start, 'right', { kind: 'changes' }), 'right', { kind: 'activity' }))
  render(store)
  expect(container.querySelector('[data-slot="dock-panel-bar"]:not([data-work-pane-header])')).toBeNull()
  expect(container.querySelector('[data-slot="dock-panel-tabs"]')).toBeNull()
  expect(container.querySelector('[draggable="true"][data-tool-mount]')).toBeNull()
})

/** Shared gesture proofs follow the actual fixed-region seams after dock splits retire. */
const windowResizing = () => document.documentElement.getAttribute('data-hd-resizing')
const areaGestureRig = (direction: 'row' | 'column') => {
  const harness = rig(start => direction === 'row' ? resizeDock(start, 'sidebar', 280)
    : resizeDock(dock(start, 'bottom', { kind: 'terminal', terminalId: 'gesture-pty', runtime: 'fixture' as never, cwd: '/work/storefront' }), 'bottom', 285))
  const resizePanel = vi.spyOn(harness.store as unknown as Record<string, never>, 'resizePanel')
  render(harness.store)
  const seam = seamAt(direction === 'row' ? 'Resize the sidebar' : 'Resize the bottom panel')
  const box = seam.closest('[data-slot="fixed-shell"]') as HTMLElement
  const area = direction === 'row' ? 'left' : 'bottom'
  const min = direction === 'row' ? 200 : 120, span = direction === 'row' ? 160 : 330
  const shown = () => box.style.getPropertyValue(`--frame-${area}-drag`)
  const requested = () => direction === 'row' ? harness.snapshot.workbench.sidebar.size : harness.snapshot.workbench.bottom.size
  return { seam, box, resizePanel, shown, requested, min, span }
}

it('an area seam tracks the pointer while it is down, and the store hears it once (#230)', () => {
  const { seam, box, resizePanel, shown, requested, min, span } = areaGestureRig('row')
  point(seam, 'pointerdown', 500)
  point(seam, 'pointermove', 516)
  // Sixteen pixels of the 160px span is a tenth: shown, and nothing told yet.
  expect((parseFloat(shown()) - min) / span).toBeCloseTo(0.6, 5)
  expect(resizePanel).not.toHaveBeenCalled()
  point(seam, 'pointerup', 516)
  expect(resizePanel).toHaveBeenCalledTimes(1)
  expect(((requested() - min) / span)).toBeCloseTo(0.6, 5)
  expect(shown()).toBe('')
})

it('a cancelled area drag keeps the requested size it started with (#230)', () => {
  const { seam, box, resizePanel, shown, requested, min, span } = areaGestureRig('row')
  point(seam, 'pointerdown', 500)
  point(seam, 'pointermove', 516)
  point(seam, 'pointercancel', 516)
  expect(shown()).toBe('')
  expect(((requested() - min) / span)).toBeCloseTo(0.5, 5)
  expect(resizePanel).not.toHaveBeenCalled()
})

it('an area drag that loses its pointer capture ends there, and keeps where it got to (#230)', () => {
  const { seam, box, shown, requested, min, span } = areaGestureRig('row')
  point(seam, 'pointerdown', 500)
  point(seam, 'pointermove', 516)
  point(seam, 'lostpointercapture', 516)
  expect(((requested() - min) / span)).toBeCloseTo(0.6, 5)
  // Ended, not merely paused: a later move is not a drag.
  point(seam, 'pointermove', 800)
  expect(shown()).toBe('')
  expect(windowResizing()).toBeNull()
})


it('an area drag marks the window as resizing for as long as it lasts, however it ends (#230)', () => {
  const { seam } = areaGestureRig('row')
  point(seam, 'pointerdown', 500)
  expect(windowResizing()).toBe('vertical')
  point(seam, 'pointerup', 500)
  expect(windowResizing()).toBeNull()
  point(seam, 'pointerdown', 500)
  point(seam, 'pointercancel', 500)
  expect(windowResizing()).toBeNull()
  point(seam, 'pointerdown', 500)
  // The region goes away under the pointer.
  act(() => root.unmount())
  expect(windowResizing()).toBeNull()
  root = createRoot(container)
})

it('an area seam dragged past either end stops where the store stops it, and commits that (review of #183, round 7)', () => {
  // The preview clamps the ratio itself and the store clamps it again on release. Two copies of the limits
  // would stop the drag in one place and commit it in another: a jump as the pointer lets go.
  const { seam, box, shown, requested, min, span } = areaGestureRig('row')
  // The handle states the same range, for its keys and for a screen reader.
  expect(seam.getAttribute('aria-valuemin')).toBe('0')
  expect(seam.getAttribute('aria-valuemax')).toBe('100')
  for (const [to, limit] of [[5000, 1], [-5000, 0]] as const) {
    point(seam, 'pointerdown', 500)
    point(seam, 'pointermove', to)
    expect(shown()).toBe(String(min + limit * span) + 'px')
    point(seam, 'pointerup', to)
    expect(((requested() - min) / span)).toBe(limit)
    expect(shown()).toBe('')
  }
})

it('does not render a restored sidebar dock or release its retained compatibility payload', () => {
  const harness = rig(start => dock(start, 'sidebar', { kind: 'activity' }))
  const held = dockViews(harness.snapshot.workbench.sidebar)
  render(harness.store)
  expect(container.querySelector('[data-frame-region="left"] [data-slot="dock-panel"]')).toBeNull()
  expect(dockViews(harness.snapshot.workbench.sidebar)).toEqual(held)
})

/** Every control wearing this label — two of them is the bug, not a choice. */
const labelled = (label: string): HTMLButtonElement[] =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
    (entry) => entry.getAttribute('aria-label') === label,
  )

/**
 * A panel you can collapse has to be a panel you can open again (#232).
 *
 * `docs/interface.md` promises it in one line — "collapsing keeps the views and
 * shows the tab strip, which is the way back" — and one arrangement did not
 * keep it: a stack holding a single view that draws its own header drew no
 * strip, because the view's header *was* the panel's chrome. Collapsing then
 * hid the layer that header was in and left the section empty, measured at
 * 1199 × 1 px with one file docked at the bottom, with nothing in the dock to
 * bring it back.
 */
it('a collapsed terminal frame can return the same process document', () => {
  const harness = rig(start => dock(start, 'bottom', { kind: 'terminal', terminalId: 't1', runtime: 'codex' as never, cwd: '/repo' }))
  render(harness.store)
  const node = container.querySelector('[data-testid="view-terminal"]')
  expect(node).not.toBeNull()
  act(() => harness.store.togglePanel('bottom'))
  expect(harness.snapshot.workbench.bottom.collapsed).toBe(true)
  expect(container.querySelector('[data-testid="view-terminal"]')).toBe(node)
  expect(node?.closest('[inert]')).not.toBeNull()
  act(() => harness.store.togglePanel('bottom'))
  expect(container.querySelector('[data-testid="view-terminal"]')).toBe(node)
  expect(node?.closest('[inert]')).toBeNull()
})

/**
 * Two pointers on one seam (#252).
 *
 * A mouse cannot do it — one pointer cannot press twice without lifting — but a
 * second finger on a touch screen can, and so can a pen beside a mouse. Each
 * seam called `beginResize` unconditionally and overwrote the grab it held,
 * while only one `endResize` ever arrived: the document kept `data-hd-resizing`
 * for the rest of the session, which turns off every transition in the window,
 * the text caret and every guest frame. What is asserted is the state left
 * *after* both pointers are gone.
 */
const pointFrom = (
  node: HTMLElement,
  type: string,
  pointerId: number,
  clientX: number,
  clientY = 0,
): void => {
  act(() => {
    node.dispatchEvent(
      new PointerEvent(type, { bubbles: true, cancelable: true, pointerId, clientX, clientY }),
    )
  })
}

it('a second pointer on the retained area seam does not take the drag, and the window is given back (#252)', () => {
  const { seam, box, resizePanel, shown, requested, min, span } = areaGestureRig('row')
  pointFrom(seam, 'pointerdown', 1, 500)
  // The control: a drag in flight suppresses the window, before and after.
  expect(windowResizing()).toBe('vertical')

  // A second finger lands on the seam the first is still holding.
  pointFrom(seam, 'pointerdown', 2, 516)
  pointFrom(seam, 'pointermove', 1, 516)
  /* The delta is still the first pointer's — 500 to 600 of a thousand is a
     tenth. Taken by the second, the drag would measure from 600 and show the
     ratio it started at, which is the seam jumping out from under the finger
     holding it. */
  expect((parseFloat(shown()) - min) / span).toBeCloseTo(0.6, 5)

  pointFrom(seam, 'pointerup', 2, 516)
  expect(windowResizing()).toBe('vertical')
  expect(resizePanel).not.toHaveBeenCalled()
  pointFrom(seam, 'pointerup', 1, 516)
  expect(windowResizing()).toBeNull()
  expect(resizePanel).toHaveBeenCalledTimes(1)
})

it('a second pointer on a pane seam leaves no suppression behind (#252)', () => {
  const harness = rig(start => dock(start, 'right', { kind: 'changes' }))
  render(harness.store)
  const seam = seamAt('Resize the right panel')

  // The control again, on this seam: one pointer, marked for the drag and
  // given back at the end of it.
  pointFrom(seam, 'pointerdown', 1, 0, 400)
  expect(windowResizing()).toBe('vertical')
  pointFrom(seam, 'pointerup', 1, 0, 400)
  expect(windowResizing()).toBeNull()

  /* Now two. This seam is the shared one in `design/patterns/DockPanel.tsx`,
     which still begins a resize per pointer, so what gives the window back
     here is the net in `lib/resizing.ts`: when the last pointer lifts and
     nothing in the document is marked as being dragged, a count left standing
     is owed to nobody. */
  pointFrom(seam, 'pointerdown', 1, 0, 400)
  pointFrom(seam, 'pointerdown', 2, 0, 420)
  pointFrom(seam, 'pointerup', 2, 0, 420)
  pointFrom(seam, 'pointerup', 1, 0, 400)
  expect(windowResizing()).toBeNull()
})


it.each([
  ['sidebar-only', 'sidebar', ['sidebar']],
  ['bottom-only', 'bottom', ['bottom']],
  ['main-only', 'right', ['main']],
  ['empty', 'right', []],
  ['invalid-only', 'right', ['unknown']],
  ['missing', 'right', undefined],
] as const)('retains a restored %s plugin without instantiating its published component', (_label, area, mounts) => {
  const component = vi.fn(() => <div>Undeclared plugin body</div>)
  publishComponent('fixture.hidden-plugin', component)
  const view = { kind: 'plugin' as const, contribution: 'fixture-hidden', label: 'Legacy panel', ...(mounts === undefined ? {} : { mounts }) }
  const contribution = { kind: 'ui', id: view.contribution, owner: 'fixture', slot: 'session.header',
    label: view.label, component: 'fixture.hidden-plugin', mounts: [area] } as unknown as CapabilityContribution
  const { store } = rig(start => {
    const saved = dock(dock(start, area, view as unknown as import('../state/layout').PaneView), 'right', { kind: 'changes' })
    const subject = `draft:${saved.main.focused}`
    return normalizeFixedWorkbench(readWorkbench(JSON.parse(JSON.stringify({ ...saved,
      frameTools: { [subject]: { tool: 'details', mode: 'plugin', open: true } },
    })))!).workbench
  }, { contributions: [contribution] })
  const retained = dockViews(store.getSnapshot().workbench.right).find(one => one.view.kind === 'plugin')!
  render(store)
  expect(component).not.toHaveBeenCalled()
  expect(container.textContent).not.toContain('Undeclared plugin body')
  expect(dockViews(store.getSnapshot().workbench.right).find(one => one.id === retained.id)).toEqual(retained)
  expect(container.querySelector('[data-testid="view-changes"]')).not.toBeNull()
})


it.each([[['sidebar']], [['bottom']], [undefined]] as const)('never instantiates a saved right panel after its current manifest becomes %s', mounts => {
  const component = vi.fn(() => <div>Revised unsupported body</div>)
  publishComponent('fixture.revision-plugin', component)
  const view = { kind: 'plugin' as const, contribution: 'fixture-revision', label: 'Saved panel', mounts: ['right'] as const }
  const contribution = { kind: 'ui', id: view.contribution, owner: 'fixture', slot: 'session.header',
    label: view.label, component: 'fixture.revision-plugin', ...(mounts === undefined ? {} : { mounts }) } as unknown as CapabilityContribution
  const { store } = rig(start => normalizeFixedWorkbench(readWorkbench(JSON.parse(JSON.stringify(
    dock(dock(start, 'right', view), 'right', { kind: 'changes' }),
  )))!).workbench, { contributions: [contribution] })
  const retained = dockViews(store.getSnapshot().workbench.right).find(one => one.view.kind === 'plugin')!
  render(store)
  expect(component).not.toHaveBeenCalled()
  expect(container.querySelector('[data-testid="view-changes"]')).not.toBeNull()
  expect(dockViews(store.getSnapshot().workbench.right)).toContainEqual(retained)
})


it.each([['sidebar', 'Resize the sidebar', FRAME.sidebar.max, FRAME.sidebar.width], ['right', 'Resize the right panel', 600, FRAME.rightPanel.width]] as const)('double-click restores the %s FRAME default through the real seam', (area, label, initial, reset) => {
  const harness = rig(start => resizeDock(dock(dock(start, 'right', { kind: 'changes' }), 'bottom', { kind: 'terminal', terminalId: 'reset-pty', runtime: 'fixture' as never, cwd: '/work/storefront' }), area, initial))
  render(harness.store)
  act(() => seamAt(label).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(harness.snapshot.workbench[area].size).toBe(reset)
})


it('a live sidebar out-and-back gesture keeps the preferred right width and never writes during movement', () => {
  const harness = rig(start => resizeDock(dock(start, 'right', { kind: 'changes' }), 'right', 640))
  const resizePanel = vi.spyOn(harness.store as unknown as Record<string, never>, 'resizePanel')
  render(harness.store)
  const seam = seamAt('Resize the sidebar')
  const shell = seam.closest('[data-slot="fixed-shell"]') as HTMLElement
  point(seam, 'pointerdown', FRAME.sidebar.width)
  point(seam, 'pointermove', 360)
  expect(shell.style.getPropertyValue('--frame-left-drag')).toBe('360px')
  expect(harness.snapshot.workbench.right.size).toBe(640)
  expect(resizePanel).not.toHaveBeenCalled()
  point(seam, 'pointermove', FRAME.sidebar.width)
  point(seam, 'pointerup', FRAME.sidebar.width)
  expect(harness.snapshot.workbench.sidebar.size).toBe(FRAME.sidebar.width)
  expect(harness.snapshot.workbench.right.size).toBe(640)
  expect(resizePanel).not.toHaveBeenCalled()
  expect(shell.style.getPropertyValue('--frame-left-drag')).toBe('')
})

it('keeps the live seam size until a deferred store publication paints its committed replacement', () => {
  const harness = rig()
  const publish = harness.store.resizePanel
  let pending: (() => void) | undefined
  vi.spyOn(harness.store, 'resizePanel').mockImplementation((area, size) => {
    pending = () => publish(area, size)
  })
  render(harness.store)
  const seam = seamAt('Resize the sidebar')
  const shell = seam.closest('[data-slot="fixed-shell"]') as HTMLElement
  point(seam, 'pointerdown', FRAME.sidebar.width)
  point(seam, 'pointermove', 300)
  point(seam, 'pointerup', 300)
  expect(harness.snapshot.workbench.sidebar.size).toBe(FRAME.sidebar.width)
  expect(shell.style.getPropertyValue('--frame-left-drag')).toBe('300px')
  expect(pending).toBeTypeOf('function')
  act(() => pending!())
  expect(harness.snapshot.workbench.sidebar.size).toBe(300)
  expect(shell.style.getPropertyValue('--frame-left-size')).toBe('300px')
  expect(shell.style.getPropertyValue('--frame-left-drag')).toBe('')
})


it('cycles Tab at both floating sidebar boundaries without taking portalled focus', () => {
  const { store } = rig(start => ({ ...start, sidebar: { ...start.sidebar, shown: true } }), { windowWidth: 720, narrowWindow: true, sidebarFloating: true })
  const rectangles = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  try {
    act(() => root.render(<StoreProvider store={store}><Workbench sidebar={<>
      <button data-focus="first">First</button><button disabled>Unavailable</button>
      <button style={{ display: 'none' }}>Hidden</button><button data-focus="last">Last</button>
    </>} /></StoreProvider>))
    const first = container.querySelector<HTMLElement>('[data-focus="first"]')!
    const last = container.querySelector<HTMLElement>('[data-focus="last"]')!
    const tab = (shiftKey = false): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })
      document.activeElement!.dispatchEvent(event)
      return event
    }
    last.focus(); expect(tab().defaultPrevented).toBe(true); expect(document.activeElement).toBe(first)
    expect(tab(true).defaultPrevented).toBe(true); expect(document.activeElement).toBe(last)
    const portal = document.createElement('button'); document.body.appendChild(portal)
    try { portal.focus(); expect(tab().defaultPrevented).toBe(false); expect(document.activeElement).toBe(portal) }
    finally { portal.remove() }
  } finally { rectangles.mockRestore() }
})

for (const kind of ['settings', 'dashboard', 'agents', 'teams', 'library', 'plugins'] as const) it(`hides a retained terminal on folderless ${kind} and restores its shells and height`, () => {
  const destination = {
    settings: { kind: 'settings', route: { kind: 'section', section: 'general', focus: null } },
    dashboard: { kind: 'dashboard', view: 'overview', scope: null }, agents: { kind: 'agents', id: null },
    teams: { kind: 'teams', filter: 'active' }, library: { kind: 'library', section: 'skill' },
    plugins: { kind: 'plugins', section: 'installed', id: null },
  }[kind] as Model['navigation']['current']
  const harness = rig(start => dock(start, 'bottom', { kind: 'terminal', terminalId: 'kept-pty', runtime: 'fixture' as never, cwd: '/synthetic/shell' }))
  render(harness.store)
  const before = harness.store.getSnapshot().workbench.bottom
  const terminal = container.querySelector('[data-testid="view-terminal"]')!
  const shell = container.querySelector<HTMLElement>('[data-slot="fixed-shell"]')!
  const height = shell.style.getPropertyValue('--frame-bottom-size')
  const workspace = harness.store.getSnapshot().workspace
  Object.assign(harness.store.getSnapshot(), { workspace: null })
  Object.assign(harness.store.getSnapshot().workbench.navigation, { current: destination })
  act(() => root.render(<StoreProvider store={harness.store}><Workbench sidebar={null} pageActive pages={<div>Page</div>} /></StoreProvider>))
  expect(shell.dataset.bottomOpen).toBe('false')
  expect(shell.style.getPropertyValue('--frame-bottom-size')).toBe('0px')
  expect(terminal.closest('[inert]')).not.toBeNull()
  expect(container.querySelector('[data-testid="view-terminal"]')).toBe(terminal)
  expect(harness.store.getSnapshot().workbench.bottom).toBe(before)
  Object.assign(harness.store.getSnapshot(), { workspace })
  Object.assign(harness.store.getSnapshot().workbench.navigation, { current: { kind: 'work', view: { kind: 'conversation', session: null } } })
  render(harness.store)
  expect(shell.dataset.rightOpen).toBe('true')
  expect(shell.style.getPropertyValue('--frame-bottom-size')).toBe(height)
  expect(container.querySelector('[data-testid="view-terminal"]')).toBe(terminal)
  expect(terminal.closest('[inert]')).toBeNull()
  const button = container.querySelector<HTMLButtonElement>('[title="New shell in /synthetic/shell"]')!
  expect(button).not.toBeNull()
  act(() => button.click())
  expect(harness.actions.openTerminal).toHaveBeenCalledWith({ cwd: '/synthetic/shell' })
})

it('a page with its chosen folder keeps the terminal pane beside its body', () => {
  const harness = rig(start => ({ ...dock(start, 'bottom', { kind: 'terminal', terminalId: 'review-pty', runtime: 'fixture' as never, cwd: '/synthetic/shell' }),
    navigation: { ...start.navigation, current: { kind: 'changes-review', root: '/synthetic/review', returnTo: { kind: 'conversation', session: null } } } }))
  act(() => root.render(<StoreProvider store={harness.store}><Workbench sidebar={null} pageActive pages={<div>Review</div>} /></StoreProvider>))
  expect(container.querySelector('[data-slot="fixed-shell"]')?.getAttribute('data-right-open')).toBe('true')
  expect(container.querySelector('[data-testid="view-terminal"]')?.closest('[inert]')).toBeNull()
  expect(container.querySelector('[data-slot="destination-pages"]')?.textContent).toBe('Review')
  expect(container.querySelector('[data-slot="fixed-shell"]')?.getAttribute('data-rail-open')).toBe('false')
})

it('a page that registers a rail gets the rail column, open until its toggle closes it', () => {
  const harness = rig(start => ({ ...start, navigation: { ...start.navigation, current: { kind: 'lead' } } }))
  const Page = () => { useWorkDetails('destination:lead', <div>Lead cards</div>); return <PageRailToggle page="lead" /> }
  const draw = () => act(() => root.render(<StoreProvider store={harness.store}><Workbench sidebar={null} pageActive pages={<Page />} /></StoreProvider>))
  draw()
  const shell = () => container.querySelector<HTMLElement>('[data-slot="fixed-shell"]')!
  expect(shell().getAttribute('data-rail-open')).toBe('true')
  expect(container.querySelector('[data-frame-region="rail"]')?.textContent).toBe('Lead cards')
  act(() => container.querySelector<HTMLButtonElement>('[data-work-rail-toggle]')!.click())
  draw()
  expect(shell().getAttribute('data-rail-open')).toBe('false')
})

it('a page rail floats over the page where the column cannot hold it, by the session rail\'s line', () => {
  for (const [windowWidth, floats] of [[1440, false], [900, true]] as const) {
    const harness = rig(start => ({ ...start, navigation: { ...start.navigation, current: { kind: 'lead' } } }), { windowWidth })
    const Page = () => { useWorkDetails('destination:lead', <div>Lead cards</div>); return null }
    act(() => root.render(<StoreProvider store={harness.store}><Workbench sidebar={null} pageActive pages={<Page />} /></StoreProvider>))
    const shell = container.querySelector<HTMLElement>('[data-slot="fixed-shell"]')!
    expect(shell.dataset.railFloats, String(windowWidth)).toBe(String(floats))
  }
  expect(railFloatsBeside(2000, FRAME.main.min + FRAME.infoCard.width - 1)).toBe(true)
  expect(railFloatsBeside(2000, FRAME.main.min + FRAME.infoCard.width)).toBe(false)
  // Under the rail line the window floats it however wide its column (#2353).
  expect(railFloatsBeside(FRAME.fold.railFloats - 1, 900)).toBe(true)
  expect(railFloatsBeside(FRAME.fold.railFloats, 900)).toBe(false)
})

it.each([
  { kind: 'room', room: 'room-1' },
  { kind: 'conversation', session: null },
] as const)('uses in-flow Details for $kind without the sheet breakpoint', view => {
  const cases = [[1056, false, 'false'], [650, true, 'true']] as const
  for (const [windowWidth, narrowWindow, stacked] of cases) {
    const harness = rig(start => ({
      ...start,
      main: { ...start.main, root: { kind: 'pane', id: start.main.focused, view } },
    }), { windowWidth, narrowWindow })
    act(() => root.render(<StoreProvider store={harness.store}><Workbench sidebar={null} /></StoreProvider>))
    const shell = container.querySelector<HTMLElement>('[data-slot="fixed-shell"]')!
    expect(shell.dataset.railOpen).toBe('true')
    expect(shell.dataset.railFloats).toBe('false')
    expect(shell.dataset.railStacked).toBe(stacked)
  }
})

it('a rail floats wherever docking it would leave the thread under its minimum beside the sidebar actually drawn (#2179)', () => {
  // A narrow window draws the sidebar over the thread, not beside it; it still covers what the rail would leave.
  const cases = [[740, true, true], [740, false, true], [800, true, true], [800, false, true],
    [900, true, true], [900, false, true], [1200, true, false], [1200, false, false]] as const
  for (const [windowWidth, shown, floats] of cases) {
    const narrowWindow = windowWidth < FRAME.fold.sidebarFloats
    const harness = rig(start => ({ ...start, navigation: { ...start.navigation, current: { kind: 'lead' } } }),
      { windowWidth, narrowWindow, sidebarFloating: narrowWindow && shown, sidebarCollapsed: !narrowWindow && !shown })
    const Page = () => { useWorkDetails('destination:lead', <div>Lead cards</div>); return null }
    act(() => root.render(<StoreProvider store={harness.store}><Workbench sidebar={<nav>Sidebar</nav>} pageActive pages={<Page />} /></StoreProvider>))
    const shell = container.querySelector<HTMLElement>('[data-slot="fixed-shell"]')!
    const label = `${windowWidth}px, sidebar ${shown ? 'shown' : 'hidden'}`
    expect(shell.dataset.leftOpen, label).toBe(String(shown))
    expect(shell.dataset.railFloats, label).toBe(String(floats))
  }
})

it('a rail floating only because the sidebar lies over the thread leaves Escape and presses to the sidebar (#2179)', () => {
  const harness = rig(start => ({ ...start, navigation: { ...start.navigation, current: { kind: 'lead' } } }), { windowWidth: 900, narrowWindow: true, sidebarFloating: true })
  const Page = () => { useWorkDetails('destination:lead', <div>Lead cards</div>); return null }
  const draw = () => act(() => root.render(<StoreProvider store={harness.store}><Workbench sidebar={<button type="button" data-testid="sidebar-row">Chat</button>} pageActive pages={<Page />} /></StoreProvider>))
  draw()
  const shell = () => container.querySelector<HTMLElement>('[data-slot="fixed-shell"]')!
  expect([shell().dataset.railFloats, shell().dataset.railOpen]).toEqual(['true', 'true'])
  act(() => { container.querySelector('[data-testid="sidebar-row"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })) })
  draw()
  expect(shell().dataset.railOpen, 'a press in the sidebar on top is the sidebar\'s').toBe('true')
})

it('a page rail floats when the terminal pane the page keeps leaves the column too narrow', () => {
  // 1100px holds the rail alone; beside a 400px terminal the column is 700px, under the line.
  for (const [terminal, floats] of [[false, false], [true, true]] as const) {
    const lead = (start: Model): Model => ({ ...start, navigation: { ...start.navigation, current: { kind: 'lead' } } })
    const harness = rig(start => terminal ? lead(dock(start, 'bottom', { kind: 'terminal', terminalId: 'lead-pty', runtime: 'fixture' as never, cwd: '/synthetic/project' })) : lead(start), { windowWidth: 1100 })
    const Page = () => { useWorkDetails('destination:lead', <div>Lead cards</div>); return null }
    act(() => root.render(<StoreProvider store={harness.store}><Workbench sidebar={null} pageActive pages={<Page />} /></StoreProvider>))
    const shell = container.querySelector<HTMLElement>('[data-slot="fixed-shell"]')!
    expect(shell.dataset.rightOpen, String(terminal)).toBe(String(terminal))
    expect(shell.dataset.railFloats, String(terminal)).toBe(String(floats))
  }
})

it.each([
  [900, 'content'], [1440, 'content'], [900, 'resize'], [900, 'clipping'],
] as const)('puts floating Details away only when it covers the keyboard target starting at %ipx after %s', async (windowWidth, change) => {
  const sizes = new Map<Element, () => void>()
  if (change === 'resize') vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly notify: () => void) {}
    observe(target: Element) { sizes.set(target, this.notify) }
    unobserve(target: Element) { sizes.delete(target) }
    disconnect() { for (const [target, notify] of sizes) if (notify === this.notify) sizes.delete(target) }
  })
  const harness = rig(start => ({ ...start, navigation: { ...start.navigation, current: { kind: 'lead' } } }), { windowWidth })
  const Page = () => {
    useWorkDetails('destination:lead', <div>Details</div>)
    return <div data-live-transcript>
      <a href="/guide">Guide</a>
      <div data-table-scroll={change === 'clipping' ? '' : undefined}><a href="/report">Report</a></div>
    </div>
  }
  const draw = () => act(() => root.render(<StoreProvider store={harness.store}><Workbench sidebar={null} pageActive pages={<Page />} /></StoreProvider>))
  draw()
  const shell = container.querySelector<HTMLElement>('[data-slot="fixed-shell"]')!
  const rail = shell.querySelector('[data-frame-region="rail"]')!
  const guide = shell.querySelector<HTMLAnchorElement>('a[href="/guide"]')!
  const report = shell.querySelector<HTMLAnchorElement>('a[href="/report"]')!
  const transcript = report.closest('[data-live-transcript]')!
  transcript.getBoundingClientRect = () => new DOMRect(0, 0, 850, 500)
  guide.getBoundingClientRect = () => new DOMRect(20, 80, 60, 20)
  report.getBoundingClientRect = () => new DOMRect(740, 80, 90, 20)
  report.parentElement!.getBoundingClientRect = () => new DOMRect(40, 45, 732, 100)
  const previous = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
  const focus = async (target: HTMLElement, front: Element) => {
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => front })
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
      target.focus()
      await new Promise(resolve => requestAnimationFrame(resolve))
    })
    draw()
  }
  try {
    expect(shell.dataset.railFloats).toBe(String(windowWidth === 900))
    await focus(guide, guide)
    expect(shell.dataset.railOpen).toBe('true')
    await focus(report, report)
    if (windowWidth > 900) act(() => harness.resizeWindow(900))
    expect(shell.dataset.railFloats).toBe('true')
    expect(shell.dataset.railOpen).toBe('true')
    const front = (x: number) => change === 'clipping' && (x < 740 || x >= 772) ? transcript : rail
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: front })
    await act(async () => {
      if (change === 'resize') {
        harness.resizeWindow(850)
        sizes.get(transcript)?.()
      } else report.parentElement!.append(document.createTextNode('More results'))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    draw()
    expect(shell.dataset.railOpen).toBe('false')
    expect(document.activeElement).toBe(report)
    expect(sizes.has(transcript)).toBe(false)
  } finally {
    if (change === 'resize') vi.unstubAllGlobals()
    if (previous) Object.defineProperty(document, 'elementFromPoint', previous)
    else Reflect.deleteProperty(document, 'elementFromPoint')
  }
})

it('a floating rail goes on a press outside it and on Escape, as the floating sidebar does, and stays for a press inside (#2175)', () => {
  const harness = rig(start => ({ ...start, navigation: { ...start.navigation, current: { kind: 'lead' } } }), { windowWidth: 900 })
  // A proposal card's Apply in the thread the floating rail lies over, and a control inside the rail itself.
  const Page = () => { useWorkDetails('destination:lead', <button type="button" data-testid="in-rail">Open</button>); return <><PageRailToggle page="lead" /><button type="button" data-testid="apply">Apply</button></> }
  const draw = () => act(() => root.render(<StoreProvider store={harness.store}><Workbench sidebar={null} pageActive pages={<Page />} /></StoreProvider>))
  draw()
  const shell = () => container.querySelector<HTMLElement>('[data-slot="fixed-shell"]')!
  const press = (element: Element) => act(() => { element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })) })
  expect([shell().dataset.railFloats, shell().dataset.railOpen]).toEqual(['true', 'true'])
  press(container.querySelector('[data-testid="in-rail"]')!)
  draw()
  expect(shell().dataset.railOpen, 'a press inside the rail is the rail\'s own').toBe('true')
  // The rail's own toggle closes it by its click, never by a press that closes it only for the click to open it again.
  press(container.querySelector('[data-work-rail-toggle]')!)
  draw()
  expect(shell().dataset.railOpen).toBe('true')
  press(container.querySelector('[data-testid="apply"]')!)
  draw()
  expect(shell().dataset.railOpen, 'a press in the thread puts the rail away, so what it covered can be reached').toBe('false')
  act(() => container.querySelector<HTMLButtonElement>('[data-work-rail-toggle]')!.click())
  draw()
  expect(shell().dataset.railOpen).toBe('true')
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  draw()
  expect(shell().dataset.railOpen, 'Escape puts it away').toBe('false')
})

it('a folded bar\'s More holds the rail toggle, so a press on it leaves a floating rail for Toggle rail to close (#2175)', () => {
  // Folded, the bar carries Toggle rail in More: put away by the press on More, the rail would be opened again by the
  // Toggle rail chosen there. Unfolded, the toggle stands in the bar and More is outside the rail like any other press.
  for (const [fold, after] of [['1', 'true'], ['0', 'false']] as const) {
    const harness = rig(start => ({ ...start, navigation: { ...start.navigation, current: { kind: 'lead' } } }), { windowWidth: 900 })
    const Page = () => { useWorkDetails('destination:lead', <div>Lead cards</div>); return <div data-slot="top-bar" data-fold={fold}><div data-topbar="more"><button type="button" data-testid="more">More</button></div></div> }
    const draw = () => act(() => root.render(<StoreProvider store={harness.store}><Workbench sidebar={null} pageActive pages={<Page />} /></StoreProvider>))
    draw()
    const shell = () => container.querySelector<HTMLElement>('[data-slot="fixed-shell"]')!
    expect([shell().dataset.railFloats, shell().dataset.railOpen]).toEqual(['true', 'true'])
    act(() => { container.querySelector('[data-testid="more"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })) })
    draw()
    expect(shell().dataset.railOpen, `More in a bar with data-fold=${fold}`).toBe(after)
  }
})

it('a row in a floating rail that takes the person somewhere puts the rail away; a standing rail stays (#2175)', () => {
  // The row stands in for a Work row: it opens what it stands for, then tells the shell it left.
  const Row = () => { const leave = useRailLeave(); return <button type="button" data-testid="door" onClick={leave}>Build a small browser game</button> }
  for (const [windowWidth, floats, after] of [[900, 'true', 'false'], [1440, 'false', 'true']] as const) {
    const harness = rig(start => ({ ...start, navigation: { ...start.navigation, current: { kind: 'lead' } } }), { windowWidth })
    const Page = () => { useWorkDetails('destination:lead', <Row />); return null }
    const draw = () => act(() => root.render(<StoreProvider store={harness.store}><Workbench sidebar={null} pageActive pages={<Page />} /></StoreProvider>))
    draw()
    const shell = () => container.querySelector<HTMLElement>('[data-slot="fixed-shell"]')!
    expect([shell().dataset.railFloats, shell().dataset.railOpen]).toEqual([floats, 'true'])
    act(() => container.querySelector<HTMLButtonElement>('[data-testid="door"]')!.click())
    draw()
    expect(shell().dataset.railOpen, floats === 'true' ? 'a floating rail goes with the person' : 'a rail beside the page stays').toBe(after)
  }
})

it('a rail that stands beside the page keeps out of the way of presses and Escape alike (#2175)', () => {
  const harness = rig(start => ({ ...start, navigation: { ...start.navigation, current: { kind: 'lead' } } }), { windowWidth: 1440 })
  const Page = () => { useWorkDetails('destination:lead', <div>Lead cards</div>); return <button type="button" data-testid="apply">Apply</button> }
  const draw = () => act(() => root.render(<StoreProvider store={harness.store}><Workbench sidebar={null} pageActive pages={<Page />} /></StoreProvider>))
  draw()
  const shell = () => container.querySelector<HTMLElement>('[data-slot="fixed-shell"]')!
  expect(shell().dataset.railFloats).toBe('false')
  act(() => { container.querySelector('[data-testid="apply"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })) })
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  draw()
  expect(shell().dataset.railOpen).toBe('true')
})

it('the work screen has one main landmark and a level-one heading naming the focused conversation (#2400)', () => {
  const runtime = runtimeId('agent'), id = sessionId('named'), key = sessionKey(runtime, id)
  const session = { runtime, id, title: 'Fix the checkout', cwd: '/project', createdAt: 1, updatedAt: 2, status: { type: 'idle' }, itemsLoaded: true, turns: [] } as unknown as Session
  const { store } = rig(start => ({ ...start, main: { ...start.main, root: { kind: 'pane', id: start.main.focused, view: { kind: 'conversation', session: key } } } } as Model),
    { sessions: new Map([[key, session]]) })
  render(store)
  expect(container.querySelectorAll('main, [role="main"]')).toHaveLength(1)
  expect(container.querySelector('[role="main"] h1')?.textContent).toBe('Fix the checkout')
})

it('a new chat is headed as a new session (#2400)', () => {
  render(rig().store)
  expect(container.querySelector('[role="main"] h1')?.textContent).toBe('New session')
})
