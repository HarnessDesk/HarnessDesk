import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest'

import { sessionBrowserProfile, sessionKey, type BackgroundTask, type Session, type SessionKey } from '@harnessdesk/protocol'

import type { DesktopBridge } from '../lib/desktop'
import { afterPaint } from '../lib/after-paint'
import { StoreProvider, useSnapshot } from '../state/context'
import { MountProvider } from '../panels/mount'
import { BLANK, addBrowserTab, browserView, conversationPane, patchBrowserTab, show, type BrowserView, type PaneId } from '../state/layout'
import { emptySnapshot, type AppSnapshot, AppStore } from '../state/store'
import { dockViews } from '../state/workbench'
import { BrowserPane, browserTabLabels, blankBrowserWords, normaliseUrl, shownScale, stepZoom, tabName, zoomPercent } from './BrowserPane'

describe('normaliseUrl', () => {
  test('turns what a person types into something a browser loads', () => {
    expect(normaliseUrl('http://localhost:3000')).toBe('http://localhost:3000')
    expect(normaliseUrl('localhost:3000/app')).toBe('http://localhost:3000/app')
    expect(normaliseUrl('127.0.0.1:8080')).toBe('http://127.0.0.1:8080')
    expect(normaliseUrl('example.com/path')).toBe('https://example.com/path')
    expect(normaliseUrl('file:///tmp/index.html')).toBe('file:///tmp/index.html')
    expect(normaliseUrl('  ')).toBe('about:blank')
    expect(normaliseUrl('model catalogue drift')).toBe('https://www.google.com/search?q=model%20catalogue%20drift')
  })
})

describe('tabName', () => {
  test('prefers what the page calls itself, then the host, then the file', () => {
    expect(tabName({ id: 't', url: 'https://example.com/a/b', title: 'Snake' })).toBe('Snake')
    expect(tabName({ id: 't', url: 'https://example.com/a/b' })).toBe('example.com')
    expect(tabName({ id: 't', url: 'file:///tmp/games/snake.html' })).toBe('snake.html')
    expect(tabName({ id: 't', url: 'about:blank' })).toBe('New tab')
    // A page whose title is only whitespace must not produce a nameless tab.
    expect(tabName({ id: 't', url: 'https://example.com/', title: '   ' })).toBe('example.com')
    expect(tabName({ id: 't', url: 'not a url' })).toBe('not a url')
  })
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  ;(window as { harnessdesk?: Partial<DesktopBridge> }).harnessdesk = {
    platform: 'darwin',
    browserReady: () => {},
    browserGone: () => {},
    setBrowserLinksInPane: () => {},
  } as Partial<DesktopBridge> as DesktopBridge
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  delete (window as { harnessdesk?: DesktopBridge }).harnessdesk
})

/** A store that records what the pane asked it to do. */
const storeOf = (persistSession = true, focused = false) => {
  const base = emptySnapshot()
  const snapshot = {
    ...base,
    // The browser's keys only bind while this pane is the one you are in.
    /* Docked focus, because the browser is docked here — and this fixture
       used to set `layout.focused` while mounting into `right`, a shape the
       app can never be in. The shortcuts read `workbench.focus` for a docked
       mount, so the old fixture proved nothing and hid a real regression. */
    ...(focused ? { workbench: { ...base.workbench, focus: 'p1' } } : {}),
    browserPrefs: { persistSession, linksInPane: true },
  }
  const calls = {
    claimBrowser: vi.fn(),
    selectBrowserTab: vi.fn(),
    closeBrowserTab: vi.fn(),
    newBrowserTab: vi.fn(),
    reopenClosedBrowserTab: vi.fn(),
    hasClosedBrowserTabsFor: vi.fn((_profile: string | null) => false),
    setBrowserDriven: vi.fn(),
    setBrowserDevice: vi.fn(),
    setBrowserPrefs: vi.fn(),
    moveBrowserTab: vi.fn(),
    duplicateBrowserTab: vi.fn(),
    closeOtherBrowserTabs: vi.fn(),
    noteBrowserUrl: vi.fn(),
    noteBrowserTitle: vi.fn(),
    notice: vi.fn(),
    focusPane: vi.fn(),
  }
  return {
    calls,
    store: {
      subscribe: () => () => {},
      getSnapshot: () => snapshot,
      ...calls,
    } as unknown as AppStore,
  }
}

/**
 * A store where a turn is in flight and its current step is one of the
 * browser plugin's own tools — the state the pane has to notice, because it
 * is the whole difference between watching a page and watching an agent.
 */
const drivingStore = (tool: string, withContributions = true, active = true) => {
  const base = emptySnapshot()
  const key = 'codex:s1' as unknown as SessionKey
  const session = {
    id: 's1',
    runtime: 'codex',
    turns: [
      {
        id: 't1',
        status: 'inProgress',
        items: [{ id: 'i1', type: 'toolCall', tool, status: 'inProgress', source: { kind: 'plugin' }, args: {} }],
      },
    ],
  } as unknown as Session
  const snapshot = {
    ...base,
    browserPrefs: { persistSession: true, linksInPane: true },
    activeSessionKey: active ? key : null,
    sessions: new Map([[key, session]]),
    runtimes: [
      { id: 'codex', presentation: { name: 'OpenAI Codex' }, capabilities: { pluginTools: true } },
    ] as unknown as AppSnapshot['runtimes'],
    plugins: withContributions
      ? ([{ instanceId: 'pi1', identity: { id: 'browser', name: 'Browser' } }] as unknown as AppSnapshot['plugins'])
      : [],
    contributions: withContributions
      ? ([
          {
            kind: 'tool',
            owner: 'pi1',
            namespace: 'browser',
            name: 'browser_click',
            description: 'Click at a point in the page. A screenshot’s pixels are the coordinates.',
          },
        ] as unknown as AppSnapshot['contributions'])
      : [],
  }
  const harness = storeOf()
  return {
    ...harness,
    store: { ...harness.store, getSnapshot: () => snapshot, interrupt: vi.fn() } as unknown as AppStore,
  }
}

const mount = (view: BrowserView, harness = storeOf()) => {
  act(() => {
    root.render(
      <StoreProvider store={harness.store}>
        {/* The browser reads its pages and its own id from the mount, not
            from a pane: every tab verb takes that id, and none of them cares
            whether it came from the split tree or a panel strip — which is
            what let the browser default to the right-hand edge. */}
        <MountProvider scope={{ area: 'right', id: 'p1', view }}>
          <BrowserPane />
        </MountProvider>
      </StoreProvider>,
    )
  })
  return harness
}

const tabs = (): HTMLElement[] => [...container.querySelectorAll<HTMLElement>('[role="tab"]')]
const webviews = (): HTMLElement[] => [...container.querySelectorAll<HTMLElement>('webview')]
const pages = (): HTMLElement[] => [...container.querySelectorAll<HTMLElement>('[role="tabpanel"]')]

const browserEvent = <Payload,>() => {
  const handlers = new Set<(payload: Payload) => void>()
  return {
    subscribe(handler: (payload: Payload) => void) {
      handlers.add(handler)
      return () => { handlers.delete(handler) }
    },
    emit(payload: Payload) {
      for (const handler of handlers) handler(payload)
    },
  }
}

test('browser events affect only the pane that owns the profile or guest', async () => {
  const shortcut = browserEvent<string>()
  const close = browserEvent<{ profile: string | null }>()
  const openTab = browserEvent<{ profile: string | null; url: string }>()
  const viewport = browserEvent<{ request: number; profile: string; webContentsId: number; expiresAt: number }>()
  const ready = vi.fn()
  const viewportReady = vi.fn()
  Object.assign(window.harnessdesk!, {
    onShortcut: shortcut.subscribe,
    onBrowserClose: close.subscribe,
    onBrowserOpenTab: openTab.subscribe,
    onBrowserViewport: viewport.subscribe,
    browserReady: ready,
    browserViewportReady: viewportReady,
  } satisfies Partial<DesktopBridge>)
  const { store, calls } = storeOf()
  act(() => root.render(
    <StoreProvider store={store}>
      <MountProvider scope={{ area: 'right', id: 'a', view: browserView('https://example.com/a', 'lane-a') }}><BrowserPane /></MountProvider>
      <MountProvider scope={{ area: 'right', id: 'b', view: browserView('https://example.com/b', 'lane-b') }}><BrowserPane /></MountProvider>
    </StoreProvider>,
  ))
  const [a, b] = webviews()
  const zoomA = vi.fn()
  const zoomB = vi.fn()
  Object.assign(a!, { getWebContentsId: () => 11, setZoomLevel: zoomA })
  Object.assign(b!, { getWebContentsId: () => 22, setZoomLevel: zoomB })
  vi.spyOn(b!.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 600))
  act(() => {
    a!.dispatchEvent(new Event('dom-ready'))
    b!.dispatchEvent(new Event('dom-ready'))
  })
  ready.mockClear()
  zoomA.mockClear()
  zoomB.mockClear()

  const popup = { profile: 'lane-b', url: 'https://example.com/popup' }
  await act(async () => {
    shortcut.emit('browser-zoom-in:11')
    openTab.emit(popup)
    close.emit({ profile: 'lane-b' })
    viewport.emit({ request: 1, profile: 'lane-b', webContentsId: 22, expiresAt: Date.now() + 2000 })
    await new Promise<void>(resolve => afterPaint(resolve))
  })
  expect(zoomPercent(zoomA.mock.lastCall?.[0])).toBe(110)
  expect(zoomB).not.toHaveBeenCalled()
  expect(calls.newBrowserTab.mock.calls).toEqual([['b', popup.url, { fromPage: true }]])
  expect(ready.mock.calls).toEqual([[{ profile: 'lane-b', webContentsId: 22 }]])
  expect(viewportReady.mock.calls).toEqual([
    [{ request: 1, webContentsId: 22, width: 400, height: 600, scale: 1 }],
  ])
})

test('a custom page size frames its guest and is shown in Device sizes', () => {
  const base = addBrowserTab(browserView('https://a.test/'), 'https://b.test/')
  const view = patchBrowserTab(base, base.active, { device: 'tablet', pageSize: { width: 916, height: 576 } })
  mount(view)
  expect(webviews()[0]?.style.width).toBe('')
  expect(webviews()[1]?.style.width).toBe('916px')
  expect(webviews()[1]?.style.height).toBe('576px')
  expect(container.querySelector('[title="Size: 916 × 576"]')).toBeTruthy()
})

test('choosing the chosen preset again leaves a custom page size', async () => {
  const harness = storeOf()
  const base = addBrowserTab(browserView('https://a.test/'), 'https://b.test/')
  const view = patchBrowserTab(base, base.active, { device: 'tablet', pageSize: { width: 916, height: 576 } })
  mount(view, harness)
  click(container.querySelector('[title="Size: 916 × 576"]'))
  const tablet = [...document.querySelectorAll('[role^="menuitem"]')].find(entry => (entry.textContent ?? '').includes('Tablet'))
  expect(tablet?.getAttribute('aria-checked')).not.toBe('true')
  await act(async () => {
    tablet!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await Promise.resolve()
  })
  expect(harness.calls.setBrowserDevice).toHaveBeenCalledWith('p1', base.active, 'tablet')
})

test('the shell sizes the named driven guest and leaves the selected tab alone', async () => {
  const store = new AppStore('ws://localhost:0/')
  store.openBrowser('https://a.test/')
  const pane = () => dockViews(store.getSnapshot().workbench.right).find(one => one.view.kind === 'browser')!
  store.newBrowserTab(pane().id, 'https://b.test/')
  const view = pane().view as BrowserView
  const handlers = new Set<Parameters<NonNullable<DesktopBridge['onBrowserViewport']>>[0]>()
  const reply = vi.fn()
  window.harnessdesk!.onBrowserViewport = handler => {
    handlers.add(handler)
    return () => { handlers.delete(handler) }
  }
  window.harnessdesk!.browserViewportReady = reply
  const Pane = () => {
    useSnapshot()
    const mounted = pane()
    return <MountProvider scope={{ area: 'right', id: mounted.id, view: mounted.view }}><BrowserPane /></MountProvider>
  }
  act(() => root.render(<StoreProvider store={store}><Pane /></StoreProvider>))
  const [driven, selected] = webviews()
  Object.assign(driven!, { getWebContentsId: () => 11 })
  Object.assign(selected!, { getWebContentsId: () => 22 })
  vi.spyOn(driven!.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 600))
  await act(async () => {
    driven!.dispatchEvent(new Event('dom-ready'))
    selected!.dispatchEvent(new Event('dom-ready'))
    const expiresAt = Date.now() + 2_000
    for (const handler of handlers) handler({ request: 1, profile: 'lane-other', webContentsId: 11, width: 916, expiresAt })
    for (const handler of handlers) handler({ request: 2, profile: null, webContentsId: 22, width: 916, expiresAt })
    for (const handler of handlers) handler({ request: 3, profile: null, webContentsId: 11, width: 916, height: 600, expiresAt })
    for (const handler of handlers) handler({ request: 4, profile: null, webContentsId: 11, width: 396, height: 290, expiresAt: 0 })
    await new Promise<void>(resolve => afterPaint(resolve))
  })
  expect(reply.mock.calls).toEqual([[{ request: 3, webContentsId: 11, width: 916, height: 600, scale: 400 / 916 }]])
  const after = pane().view as BrowserView
  expect(after.active).toBe(view.active)
  expect(after.tabs[0]?.pageSize).toEqual({ width: 916, height: 600 })
  expect(after.tabs[1]?.pageSize).toBeUndefined()
  expect(driven?.style.width).toBe('916px')
  expect(selected?.style.width).toBe('')
})

test('a custom size starts at actual size and resetting it restores the preset zoom', async () => {
  const store = new AppStore('ws://localhost:0/')
  store.openBrowser('https://a.test/')
  const pane = () => dockViews(store.getSnapshot().workbench.right).find(one => one.view.kind === 'browser')!
  const active = (pane().view as BrowserView).active
  store.setBrowserDevice(pane().id, active, 'tablet')
  let viewport: Parameters<NonNullable<DesktopBridge['onBrowserViewport']>>[0] | undefined
  let shortcut: Parameters<NonNullable<DesktopBridge['onShortcut']>>[0] | undefined
  window.harnessdesk!.onBrowserViewport = handler => { viewport = handler; return () => { viewport = undefined } }
  window.harnessdesk!.onShortcut = handler => { shortcut = handler; return () => { shortcut = undefined } }
  const Pane = () => {
    useSnapshot()
    const mounted = pane()
    return <MountProvider scope={{ area: 'right', id: mounted.id, view: mounted.view }}><BrowserPane /></MountProvider>
  }
  act(() => root.render(<StoreProvider store={store}><Pane /></StoreProvider>))
  const [guest] = webviews()
  const setZoomLevel = vi.fn()
  Object.assign(guest!, { getWebContentsId: () => 11, setZoomLevel })
  vi.spyOn(guest!.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 600))
  act(() => guest!.dispatchEvent(new Event('dom-ready')))
  act(() => shortcut?.('browser-zoom-out:11'))
  const presetZoom = setZoomLevel.mock.lastCall?.[0]
  expect(zoomPercent(presetZoom)).toBe(90)
  const target = { profile: null, webContentsId: 11, expiresAt: Date.now() + 2_000 }
  await act(async () => {
    viewport?.({ ...target, request: 1, width: 915, height: 576 })
    await new Promise<void>(resolve => afterPaint(resolve))
  })
  expect(guest?.style.width).toBe('915px')
  expect(setZoomLevel).toHaveBeenLastCalledWith(0)
  act(() => shortcut?.('browser-zoom-in:11'))
  expect(guest?.style.width).toBe('915px')
  expect(zoomPercent(setZoomLevel.mock.lastCall?.[0])).toBe(110)
  await act(async () => {
    viewport?.({ ...target, request: 2, reset: true })
    await new Promise<void>(resolve => afterPaint(resolve))
  })
  expect(guest?.style.width).toBe('768px')
  expect(setZoomLevel).toHaveBeenLastCalledWith(presetZoom)
})
/** Typing, the way React sees it: the tracked value has to move too. */
const type = (field: HTMLInputElement, value: string): void => {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const click = (element: Element | null | undefined): void => {
  act(() => {
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

describe('BrowserPane blank page', () => {
  test('says, in plain words and by the agent’s own name, who can use the browser and how to ask for a page', () => {
    const words = blankBrowserWords('Agent A')
    expect(words).toContain('Type an address above to browse yourself')
    expect(words).toContain('ask Agent A to open a page, as in “open the app and check the sign-up form”')
    expect(words).toContain('A tab marked “Agent A” is one Agent A is using: watch it work, and use it yourself any time.')
    // No jargon a newcomer has to decode.
    expect(words).not.toMatch(/turn|runtime/i)
    expect(blankBrowserWords(undefined)).toContain('A tab marked with an agent’s name is one the agent is using')
  })

  test('offers to reopen a closed page from the pane’s own profile, and does', () => {
    const profile = sessionBrowserProfile('fixture', 'alpha')
    const harness = storeOf()
    harness.calls.hasClosedBrowserTabsFor.mockImplementation((asked) => asked === profile)
    const view = { ...browserView(BLANK, profile), person: true as const }
    mount(view, harness)
    const button = [...container.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Reopen closed page')
    expect(button).toBeDefined()
    expect(harness.calls.hasClosedBrowserTabsFor).toHaveBeenCalledWith(profile)
    click(button)
    expect(harness.calls.reopenClosedBrowserTab).toHaveBeenCalledWith('p1')
  })

  test('offers the project’s run command as one button, and runs it only when pressed', async () => {
    const harness = storeOf()
    const request = vi.fn(async (method: string) => method === 'workspace/commands/read'
      ? { run: null, setup: null, suggestedRun: 'pnpm dev' } : undefined)
    const runProjectInBrowser = vi.fn(async () => undefined)
    const snapshot = { ...harness.store.getSnapshot(), workspace: { path: '/work/lantern', name: 'lantern' } }
    const store = { ...harness.store, getSnapshot: () => snapshot, transport: { request }, runProjectInBrowser } as unknown as AppStore
    const view = browserView(BLANK)
    mount(view, { ...harness, store })
    await act(async () => { await Promise.resolve() })
    expect(request).toHaveBeenCalledWith('workspace/commands/read', { root: '/work/lantern' })
    const button = [...container.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Run pnpm dev')
    expect(button).toBeDefined()
    // The press runs code from the project itself, and the hover says so.
    expect(button!.title).toContain('this project’s own scripts')
    // Reading what the project would run starts nothing.
    expect(runProjectInBrowser).not.toHaveBeenCalled()
    click(button)
    await vi.waitFor(() => expect(runProjectInBrowser).toHaveBeenCalledWith({ cwd: '/work/lantern', command: 'pnpm dev', paneId: 'p1', tabId: view.active }))
  })

  test('offers another conversation’s running server from the same checkout before starting one', async () => {
    const harness = storeOf()
    const request = vi.fn(async () => ({ suggestedRun: 'npm run dev' }))
    const owner = sessionKey('agent', 'origin')
    const task: BackgroundTask = {
      id: 'server', kind: 'command', label: 'Development server', command: 'npm run dev',
      cwd: '/work/lantern', output: 'Ready at http://localhost:4310/\n', state: 'running', stoppable: true,
    }
    const snapshot = { ...harness.store.getSnapshot(), workspace: { path: '/work/lantern', name: 'lantern' },
      tasks: new Map([[owner, [task, { ...task, id: 'other', cwd: '/work/elsewhere', output: 'http://localhost:4311/\n' }]]]) }
    const stopTask = vi.fn(async () => {})
    mount(browserView(BLANK), { ...harness, store: { ...harness.store, getSnapshot: () => snapshot, transport: { request }, stopTask } as unknown as AppStore })
    await act(async () => { await Promise.resolve() })
    expect(container.textContent).toContain('http://localhost:4310/')
    expect(container.textContent).not.toContain('http://localhost:4311/')
    expect(request).not.toHaveBeenCalled()
    click(container.querySelector('[aria-label="Stop npm run dev"]'))
    expect(stopTask).toHaveBeenCalledWith('server', owner)
  })

  test('installs and then runs, as one press, a checkout whose packages were never installed', async () => {
    const harness = storeOf()
    const request = vi.fn(async (method: string) => method === 'workspace/commands/read'
      ? { run: null, setup: null, suggestedRun: 'npm run dev', installFirst: 'npm ci' } : undefined)
    const runProjectInBrowser = vi.fn(async () => undefined)
    const snapshot = { ...harness.store.getSnapshot(), workspace: { path: '/work/lantern', name: 'lantern' } }
    const store = { ...harness.store, getSnapshot: () => snapshot, transport: { request }, runProjectInBrowser } as unknown as AppStore
    const view = browserView(BLANK)
    mount(view, { ...harness, store })
    await act(async () => { await Promise.resolve() })
    const button = [...container.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Install and run')
    expect(button).toBeDefined()
    // Both lines are on screen under the button, before the press: the label
    // alone does not name them, and the hover does not repeat them.
    expect(button!.title).not.toContain('npm ci')
    expect(container.textContent).toContain('Runs npm ci, then npm run dev')
    expect(runProjectInBrowser).not.toHaveBeenCalled()
    click(button)
    await vi.waitFor(() => expect(runProjectInBrowser).toHaveBeenCalledWith({ cwd: '/work/lantern', command: 'npm ci && npm run dev', paneId: 'p1', tabId: view.active }))
  })

  test('reads the commands again at the press, so packages installed since are not installed twice', async () => {
    const harness = storeOf()
    let installed = false
    const request = vi.fn(async (method: string) => method === 'workspace/commands/read'
      ? { run: null, setup: null, suggestedRun: 'npm run dev', ...(installed ? {} : { installFirst: 'npm ci' }) } : undefined)
    const runProjectInBrowser = vi.fn(async () => undefined)
    const snapshot = { ...harness.store.getSnapshot(), workspace: { path: '/work/lantern', name: 'lantern' } }
    const store = { ...harness.store, getSnapshot: () => snapshot, transport: { request }, runProjectInBrowser } as unknown as AppStore
    const view = browserView(BLANK)
    mount(view, { ...harness, store })
    await act(async () => { await Promise.resolve() })
    const button = [...container.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Install and run')
    expect(button).toBeDefined()
    // The person ran the install in a terminal of their own meanwhile.
    installed = true
    click(button)
    await vi.waitFor(() => expect(runProjectInBrowser).toHaveBeenCalledWith({ cwd: '/work/lantern', command: 'npm run dev', paneId: 'p1', tabId: view.active }))
    // The pane names what ran, not the install it offered before the press.
    await vi.waitFor(() => expect(container.textContent).toContain('Ran npm run dev'))
    expect(container.textContent).not.toContain('npm ci')
  })

  test.each([
    [{ exitCode: 127, line: 'sh: vite: command not found' }, 'It stopped before opening a page (exit code 127): sh: vite: command not found'],
    [{ exitCode: 1, line: 'Error: listen EPERM 0.0.0.0:4173', sandbox: true }, 'The sandbox or system permissions blocked the server from starting: Error: listen EPERM 0.0.0.0:4173'],
  ] as const)('shows the project launch failure and opens its terminal (%j)', async (failure, message) => {
    const harness = storeOf()
    const request = vi.fn(async (method: string) => method === 'workspace/commands/read'
      ? { run: null, setup: null, suggestedRun: 'npm run dev' } : undefined)
    const showTerminal = vi.fn()
    const view = browserView(BLANK)
    const snapshot = { ...harness.store.getSnapshot(), workspace: { path: '/work/lantern', name: 'lantern' },
      browserRunFailures: new Map([[view.active, { terminalId: 'pty-1', ...failure }]]) }
    const store = { ...harness.store, getSnapshot: () => snapshot, transport: { request }, runProjectInBrowser: vi.fn(async () => undefined), showTerminal } as unknown as AppStore
    mount(view, { ...harness, store })
    await act(async () => { await Promise.resolve() })
    const alert = container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(message)
    click([...container.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Open terminal'))
    expect(showTerminal).toHaveBeenCalledWith('pty-1')
    // The run button stays beside it, to try again.
    expect([...container.querySelectorAll('button')].some((one) => one.textContent?.trim() === 'Run npm run dev')).toBe(true)
  })

  test('offers no run button when the project names nothing to run', async () => {
    const harness = storeOf()
    const request = vi.fn(async () => ({ run: null, setup: null, suggestedRun: null }))
    const snapshot = { ...harness.store.getSnapshot(), workspace: { path: '/work/notes', name: 'notes' } }
    mount(browserView(BLANK), { ...harness, store: { ...harness.store, getSnapshot: () => snapshot, transport: { request } } as unknown as AppStore })
    await act(async () => { await Promise.resolve() })
    expect([...container.querySelectorAll('button')].some((one) => one.textContent?.startsWith('Run'))).toBe(false)
    expect([...container.querySelectorAll('button')].some((one) => one.textContent?.trim() === 'Enter an address')).toBe(true)
  })

  test('offers an address when nothing was closed', () => {
    mount(browserView(BLANK))
    expect([...container.querySelectorAll('button')].some((one) => one.textContent?.trim() === 'Enter an address')).toBe(true)
  })
})

describe('BrowserPane', () => {
  it('covers a blank page with an empty state of its own, webview and all', () => {
    mount(browserView())
    expect(webviews()).toHaveLength(1)
    expect(container.textContent).toContain('Type an address above')
  })

  it('gets out of the way as soon as there is a page', () => {
    mount(browserView('https://example.com/'))
    expect(webviews()).toHaveLength(1)
    expect(container.textContent).not.toContain('Type an address above')
  })

  it('shows a failed page with its address and retry, then clears it after navigation succeeds', () => {
    mount(browserView('https://last-good.example/'))
    const guest = webviews()[0]!
    const loadURL = vi.fn(() => Promise.resolve())
    Object.assign(guest, { loadURL })

    act(() => {
      const failed = Object.assign(new Event('did-fail-load'), {
        errorCode: -102,
        validatedURL: 'http://127.0.0.1:9/',
        isMainFrame: true,
      })
      guest.dispatchEvent(failed)
    })

    expect(container.textContent).toContain("Couldn't reach 127.0.0.1 — the connection was refused")
    const failureState = container.querySelector('[data-slot="tool-pane-empty"]')
    expect(failureState?.textContent).toContain('http://127.0.0.1:9/')
    expect(failureState?.textContent).not.toContain('https://last-good.example/')
    expect(container.textContent).toContain('Try again')
    const footer = [...container.querySelectorAll('[data-slot="content-footer"]')]
      .find((bar) => bar.textContent?.includes('Page failed to load'))
    expect(footer).toBeDefined()
    expect(footer?.textContent).not.toContain('Idle')

    click([...container.querySelectorAll('button')].find((button) => button.textContent === 'Try again'))
    expect(loadURL).toHaveBeenCalledWith('http://127.0.0.1:9/')

    act(() => {
      guest.dispatchEvent(Object.assign(new Event('did-navigate'), { url: 'http://127.0.0.1:9/' }))
    })
    expect(container.textContent).not.toContain('connection was refused')
    expect(container.textContent).not.toContain('Idle')
    expect(container.querySelector('[data-slot="content-footer"]')).toBeNull()
  })

  it('draws one tab per page, named by the page', () => {
    const view = patchBrowserTab(addBrowserTab(browserView('https://example.com/'), 'https://other.test/'), 'x', {})
    mount(view)
    expect(tabs().map((tab) => tab.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('example.com'), expect.stringContaining('other.test')]),
    )
  })

  /**
   * Every tab keeps its guest. An Electron <webview> only attaches once it
   * has been laid out, so a hidden tab that were unmounted — or hidden with
   * `display: none` — could never be driven, restored, or brought back where
   * it was.
   */
  it('keeps every tab mounted, hiding the ones behind rather than removing them', () => {
    mount(addBrowserTab(browserView('https://a.test/'), 'https://b.test/'))
    expect(webviews()).toHaveLength(2)
    const shown = pages().filter((page) => page.getAttribute('aria-hidden') === 'false')
    expect(shown).toHaveLength(1)
    expect(pages().filter((page) => page.getAttribute('aria-hidden') === 'true')).toHaveLength(1)
  })

  it('keeps the agent’s tab painting behind the person’s, without selecting it', () => {
    // `addBrowserTab` shows the new tab; the first stays the driven one.
    const view = addBrowserTab(browserView('https://a.test/'), 'https://b.test/')
    mount(view)
    const [agent, person] = pages()
    expect(person!.hasAttribute('data-active')).toBe(true)
    expect(agent!.hasAttribute('data-active')).toBe(false)
    expect(agent!.hasAttribute('data-driven')).toBe(true)
    expect(agent!.getAttribute('aria-hidden')).toBe('true')
    expect(person!.hasAttribute('data-driven')).toBe(false)
  })

  it('marks the tab the browser tools drive, and only that one', () => {
    const view = addBrowserTab(browserView('https://a.test/'), 'https://b.test/')
    const base = storeOf()
    const key = 'sample-agent:s1' as unknown as SessionKey
    const session = { id: 's1', runtime: 'sample-agent', turns: [] } as unknown as Session
    const snapshot = {
      ...base.store.getSnapshot(),
      activeSessionKey: key,
      sessions: new Map([[key, session]]),
      runtimes: [{ id: 'sample-agent', presentation: { name: 'Sample agent' }, capabilities: { pluginTools: true } }] as unknown as AppSnapshot['runtimes'],
    }
    const harness = { ...base, store: { ...base.store, getSnapshot: () => snapshot } as unknown as AppStore }
    mount(view, harness)
    const marked = container.querySelectorAll('[data-browser-driven-tab][title^="Sample agent drives this tab."]')
    // The chip says what driving means, not only who: a person new to the pane could not tell (blind test G7).
    expect(marked[0]?.getAttribute('title')).toContain('the agent reads this page and clicks, types and navigates here')
    expect(marked).toHaveLength(1)
    expect(marked[0]?.getAttribute('aria-label')).toBe('Sample agent drives this tab')
    expect(tabs()[0]?.contains(marked[0]!)).toBe(true)
  })

  /**
   * The pane says whether a turn has the wheel. Two agents spell the same
   * tool differently on the wire, and a check that only knows one of the
   * spellings leaves the pane claiming to be idle for the other.
   */
  it('says what the agent is doing to the page, in the plugin’s own words', () => {
    mount(browserView('https://a.test/'), drivingStore('browser_click'))
    expect(container.textContent).toContain('Click at a point in the page')
    expect(container.textContent).not.toContain('browser_click')
    // Said once, by the activity card: no "Being driven" line repeats it under the card (K12).
    expect(container.querySelectorAll('[data-slot="tool-pane-activity"]')).toHaveLength(1)
    expect(container.textContent).not.toContain('Being driven')
  })

  it('keeps the activity to one line, with the whole of it on hover', () => {
    mount(browserView('https://a.test/'), drivingStore('browser_click'))
    const activity = container.querySelector<HTMLElement>('[data-slot="tool-pane-activity"]')!
    const line = activity.querySelector<HTMLElement>('[data-slot="text"]')!
    expect(line.className).toContain('truncate')
    expect(line.textContent).toMatch(/^\S.* · Click at a point in the page/)
    // The whole description and the step live in the hover text, not in a second line.
    expect(activity.title).toMatch(/^Click at a point in the page.*\n\S.* — step \d+ of this turn$/)
  })

  it('recognises the same tool under the name another agent gives it', () => {
    mount(browserView('https://a.test/'), drivingStore('mcp__harnessdesk__browser_click'))
    expect(container.textContent).toContain('Click at a point in the page')
  })

  it('still notices a browser step when the host has reported no contributions', () => {
    mount(browserView('https://a.test/'), drivingStore('browser_click', false))
    expect(container.querySelector('[data-slot="tool-pane-activity"]')).not.toBeNull()
    expect(container.textContent).toContain('Browser click')
  })

  /**
   * The middle of the window is not always a conversation.
   *
   * A Room takes the middle, and a member of that room drives this pane from a
   * conversation that is not the "active" one — there is no active one. Read
   * off `activeSessionKey` alone, the pane said *Idle* with both of an agent's
   * hands on the page, dropped the driven tab's mark, and refused its own
   * control with "This agent cannot receive browser tools" about the agent
   * that was driving it. Recorded live: `build-and-verify-a-game`.
   */
  it('names the agent driving it when the middle of the window is a Room', () => {
    mount(browserView('https://a.test/'), drivingStore('browser_click', true, false))
    expect(container.querySelector('[data-slot="tool-pane-activity"]')).not.toBeNull()
    expect(container.textContent).toContain('Click at a point in the page')
    expect(container.textContent).not.toContain('Idle')
  })

  it('keeps the driven mark, and does not refuse, with no active conversation', () => {
    mount(browserView('https://a.test/'), drivingStore('browser_click', true, false))
    expect(container.querySelectorAll('[title^="OpenAI Codex drives this tab."]')).toHaveLength(1)
    expect(container.textContent).not.toContain('cannot receive browser tools')
  })

  /**
   * The mark is offered on capability and named on fact, and those are two
   * different questions. Answering the second one with the first put "Codex"
   * on a tab in a room of Cursor and Claude Code — an agent that was not in
   * the room, on a page it had never touched. Seen in a live take.
   */
  it('does not name the selected backend on a tab it has never driven', () => {
    const base = storeOf()
    const snapshot = {
      ...base.store.getSnapshot(),
      // A Room in the middle: no active conversation, and the only thing the
      // window can say about agents is which backend is selected.
      activeSessionKey: null,
      activeRuntime: 'codex',
      sessions: new Map(),
      runtimes: [{ id: 'codex', presentation: { name: 'OpenAI Codex' }, capabilities: { pluginTools: true } }] as unknown as AppSnapshot['runtimes'],
    }
    const harness = { ...base, store: { ...base.store, getSnapshot: () => snapshot } as unknown as AppStore }
    mount(browserView('https://a.test/'), harness)
    // Still marked — something here can drive a page, and the tab says so.
    expect(container.querySelectorAll('[title^="The browser tools drive this tab."]')).toHaveLength(1)
    expect(container.textContent).not.toContain('OpenAI Codex')
    expect(container.textContent).not.toContain('Runtimes')
  })

  /**
   * A conversation's own browser profile says whose it is. Between that
   * conversation's turns nobody has the wheel, and the mark read "Runtimes" —
   * a settings page's name — on a tab only one conversation can ever drive.
   */
  it('names the conversation that owns the tab’s profile between its turns', () => {
    const base = storeOf()
    const snapshot = {
      ...base.store.getSnapshot(),
      activeSessionKey: null,
      sessions: new Map(),
      runtimes: [
        { id: 'codex', presentation: { name: 'OpenAI Codex' }, capabilities: { pluginTools: true } },
        { id: 'opencode', presentation: { name: 'OpenCode' }, capabilities: { pluginTools: true } },
      ] as unknown as AppSnapshot['runtimes'],
    }
    const harness = { ...base, store: { ...base.store, getSnapshot: () => snapshot } as unknown as AppStore }
    mount(browserView('https://a.test/', sessionBrowserProfile('opencode', 's9')), harness)
    expect(container.querySelectorAll('[title^="OpenCode drives this tab."]')).toHaveLength(1)
    expect(container.textContent).not.toContain('OpenAI Codex')
  })

  /* Another conversation selected beside a tab whose profile is not its own:
     the owner is the only agent that can drive that tab, so the mark and the
     capability check both answer with the owner, never one of each. */
  it('answers with the profile’s owner while another conversation is selected', () => {
    const base = storeOf()
    const key = 'codex:s1' as unknown as SessionKey
    const snapshot = {
      ...base.store.getSnapshot(),
      activeSessionKey: key,
      sessions: new Map([[key, { id: 's1', runtime: 'codex', turns: [] } as unknown as Session]]),
      runtimes: [
        { id: 'codex', presentation: { name: 'OpenAI Codex' }, capabilities: { pluginTools: false } },
        { id: 'opencode', presentation: { name: 'OpenCode' }, capabilities: { pluginTools: true } },
      ] as unknown as AppSnapshot['runtimes'],
    }
    const harness = { ...base, store: { ...base.store, getSnapshot: () => snapshot } as unknown as AppStore }
    mount(browserView('https://a.test/', sessionBrowserProfile('opencode', 's9')), harness)
    expect(container.querySelectorAll('[title^="OpenCode drives this tab."]')).toHaveLength(1)
    expect(container.textContent).not.toContain('cannot receive browser tools')
  })

  /**
   * Two members of one room, both mid-call, and no conversation in the middle.
   *
   * Scanning the session map answers with whichever entered it first, and that
   * order records when a session was opened rather than which caller owns the
   * one browser the shell drives. The pane wired that answer straight to Stop,
   * so pressing it could interrupt a turn nobody was looking at. Raised on the
   * pull request, reproduced here: with the pair reversed the old code named
   * the other one.
   */
  const twoDriving = (first: 'codex' | 'claude') => {
    const base = emptySnapshot()
    const turn = (tool: string) => ({
      id: 't1',
      status: 'inProgress',
      items: [{ id: 'i1', type: 'toolCall', tool, status: 'inProgress', source: { kind: 'plugin' }, args: {} }],
    })
    const codex = ['codex:s1' as unknown as SessionKey, { id: 's1', runtime: 'codex', turns: [turn('browser_click')] } as unknown as Session] as const
    const claude = ['claude-code:s2' as unknown as SessionKey, { id: 's2', runtime: 'claude-code', turns: [turn('browser_open')] } as unknown as Session] as const
    const snapshot = {
      ...base,
      browserPrefs: { persistSession: true, linksInPane: true },
      // A Room holds the middle: there is no active conversation to prefer.
      activeSessionKey: null,
      sessions: new Map(first === 'codex' ? [codex, claude] : [claude, codex]),
      runtimes: [
        { id: 'codex', presentation: { name: 'OpenAI Codex' }, capabilities: { pluginTools: true } },
        { id: 'claude-code', presentation: { name: 'Claude' }, capabilities: { pluginTools: true } },
      ] as unknown as AppSnapshot['runtimes'],
    }
    const harness = storeOf()
    const interrupt = vi.fn()
    return {
      interrupt,
      store: { ...harness.store, getSnapshot: () => snapshot, interrupt } as unknown as AppStore,
    }
  }

  it('offers no Stop when it cannot say which conversation owns the page', () => {
    for (const order of ['codex', 'claude'] as const) {
      const harness = twoDriving(order)
      mount(browserView('https://a.test/'), harness as unknown as ReturnType<typeof storeOf>)
      // It is still honest about the page being driven.
      expect(container.querySelector('[data-slot="tool-pane-activity"]')).not.toBeNull()
      // But it must not pick one by the order they happen to be stored in.
      const stop = [...container.querySelectorAll('button')].find((one) => one.textContent === 'Stop')
      expect(stop).toBeUndefined()
      expect(container.textContent).toContain('2 conversations')
      act(() => root.unmount())
      container.remove()
      container = document.createElement('div')
      document.body.appendChild(container)
      root = createRoot(container)
    }
  })

  it('still offers Stop, wired to that one conversation, when only one is driving', () => {
    mount(browserView('https://a.test/'), drivingStore('browser_click', true, false))
    const stop = [...container.querySelectorAll('button')].find((one) => one.textContent === 'Stop')
    expect(stop).toBeDefined()
  })

  it('is idle when nothing is touching the page', () => {
    mount(browserView('https://a.test/'))
    expect(container.textContent).not.toContain('Idle')
    expect(container.textContent).not.toContain('Being driven')
    expect(container.querySelector('[data-slot="content-footer"]')).toBeNull()
    expect(container.textContent).not.toContain('Never your own browser profile')
  })

  it('names the driven tab to the shell, not whichever tab is on screen', () => {
    const named: { profile: string | null; webContentsId: number }[] = []
    ;(window as { harnessdesk?: Partial<DesktopBridge> }).harnessdesk = {
      platform: 'darwin',
      browserReady: request => named.push(request),
      browserGone: () => {},
      setBrowserLinksInPane: () => {},
    } as Partial<DesktopBridge> as DesktopBridge
    const view = addBrowserTab(browserView('https://a.test/'), 'https://b.test/')
    mount(view)
    const guests = webviews()
    // The second tab is on screen; the first wears the mark.
    Object.assign(guests[0]!, { getWebContentsId: () => 11 })
    Object.assign(guests[1]!, { getWebContentsId: () => 22 })
    act(() => {
      guests[1]!.dispatchEvent(new Event('dom-ready'))
      guests[0]!.dispatchEvent(new Event('dom-ready'))
    })
    expect(named).toEqual([{ profile: null, webContentsId: 11 }])
  })

  /**
   * Sending the page to the conversation, end to end: the hand-over has to
   * reach a composer that is not listening yet, and the notice has to say
   * which of those two things happened. Before the receipt protocol the pane
   * said "Page sent to chat" whether or not anyone took it.
   */
  describe('sending the page to the conversation', () => {
    const withGuest = (harness = storeOf()) => {
      mount(browserView('https://a.test/'), harness)
      const guest = webviews()[0]!
      Object.assign(guest, {
        getWebContentsId: () => 9,
        getTitle: () => 'A page',
        getURL: () => 'https://a.test/',
        capturePage: () => Promise.resolve({ toDataURL: () => 'data:image/png;base64,AAAA' }),
        executeJavaScript: () => Promise.resolve('the page as text'),
      })
      act(() => {
        guest.dispatchEvent(new Event('dom-ready'))
      })
      return harness
    }

    /** Waits for something the pane does after an await, without guessing a frame count. */
    const settle = async (until: () => boolean, ms = 1500): Promise<void> => {
      const deadline = Date.now() + ms
      while (Date.now() < deadline && !until()) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20))
        })
      }
    }

    const chooseMenu = async (label: string): Promise<void> => {
      click(container.querySelector('button[title="Browser settings"]'))
      const item = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((entry) =>
        (entry.textContent ?? '').includes(label),
      )
      if (!item) throw new Error(`no menu row says ${label}`)
      await act(async () => {
        item.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        await Promise.resolve()
      })
    }

    it('hands the page over, and says so once a composer has it', async () => {
      // No conversation is open in this harness, so no agent has said it
      // takes images: the page goes as the text a person would read.
      const taken: { text: string; paneId: string; sessionKey: string | null }[] = []
      const listener = (event: Event): void => {
        const detail = (event as CustomEvent<typeof taken[number] & { onReceived?: () => void }>).detail
        taken.push(detail)
        detail.onReceived?.()
      }
      window.addEventListener('harnessdesk:compose', listener)
      const harness = withGuest()
      try {
        await chooseMenu('Send page to chat')
        await settle(() => taken.length > 0)
        // The composer has the focus back before anything is dispatched.
        expect(harness.calls.focusPane).toHaveBeenCalled()
        expect(taken[0]).toMatchObject({ paneId: conversationPane(harness.store.getSnapshot().layout)?.id, sessionKey: null })
        expect(taken[0]?.text).toContain('[Page: A page]')
        expect(taken[0]?.text).toContain('the page as text')
        expect(harness.calls.notice).toHaveBeenCalledWith('info', 'Page sent to chat.')
      } finally {
        window.removeEventListener('harnessdesk:compose', listener)
      }
    })

    it('says the box did not take it when nobody is listening, rather than claiming it sent', async () => {
      const harness = withGuest()
      await chooseMenu('Send page to chat')
      // The retry runs for a fixed number of frames before it gives up.
      await settle(() => harness.calls.notice.mock.calls.some(([level]) => level === 'warning'))
      expect(harness.calls.notice).toHaveBeenCalledWith(
        'warning',
        'The message box did not take it — click into the conversation and try again.',
      )
      expect(harness.calls.notice).not.toHaveBeenCalledWith('info', 'Page sent to chat.')
    })

    it('does not hand a delayed page to the conversation that replaced its target', async () => {
      const harness = storeOf()
      let snapshot = harness.store.getSnapshot()
      harness.store.getSnapshot = () => snapshot
      const pane = conversationPane(snapshot.layout)!
      snapshot = { ...snapshot, layout: show(snapshot.layout, pane.id, { kind: 'conversation', session: 'fixture:first' as SessionKey }) }
      withGuest(harness)
      let finish!: (text: string) => void
      Object.assign(webviews()[0]!, { executeJavaScript: () => new Promise(resolve => { finish = resolve }) })
      const received = vi.fn()
      window.addEventListener('harnessdesk:compose', received)
      try {
        await chooseMenu('Send page to chat')
        snapshot = { ...snapshot, layout: show(snapshot.layout, pane.id, { kind: 'conversation', session: 'fixture:second' as SessionKey }) }
        await act(async () => finish('the first page'))
        expect(received).not.toHaveBeenCalled()
        expect(harness.calls.notice).toHaveBeenCalledWith('warning', expect.stringContaining('conversation changed'))
      } finally {
        window.removeEventListener('harnessdesk:compose', received)
      }
    })
  })

  it('records same-document navigation only for the main frame', () => {
    const view = browserView('https://a.test/')
    const { calls } = mount(view)
    const navigate = (url: string, isMainFrame: boolean) => act(() => {
      webviews()[0]!.dispatchEvent(Object.assign(new Event('did-navigate-in-page'), { url, isMainFrame }))
    })
    navigate('https://frame.test/#next', false)
    expect(calls.noteBrowserUrl).not.toHaveBeenCalled()
    navigate('https://a.test/#next', true)
    expect(calls.noteBrowserUrl).toHaveBeenCalledWith('p1', view.active, 'https://a.test/#next')
  })

  it('selects, opens and closes tabs through the store', () => {
    const harness = storeOf()
    const view = addBrowserTab(browserView('https://a.test/'), 'https://b.test/')
    mount(view, harness)
    click(tabs()[0])
    expect(harness.calls.selectBrowserTab).toHaveBeenCalledWith('p1', view.tabs[0]!.id)
    click(tabs()[1]?.querySelector('button'))
    expect(harness.calls.closeBrowserTab).toHaveBeenCalledWith('p1', view.tabs[1]!.id)
    click(container.querySelector('[aria-label="New tab"]'))
    expect(harness.calls.newBrowserTab).toHaveBeenCalledWith('p1')
    expect(document.activeElement).toBe(container.querySelector('input[aria-label="Address"]'))
  })

  it.each(['Enter', ' '])('leaves %s on the tab close button to the button', (key) => {
    const { calls } = mount(browserView('https://a.test/'))
    const button = tabs()[0]!.querySelector('button')!
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    act(() => { button.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(false)
    expect(calls.selectBrowserTab).not.toHaveBeenCalled()
  })

  it('sizes the guest to the device, so a screenshot is those pixels', () => {
    const view = browserView('https://a.test/')
    mount(patchBrowserTab(view, view.tabs[0]!.id, { device: 'mobile' }))
    const guest = webviews()[0]!
    expect(guest.style.width).toBe('375px')
    expect(guest.style.height).toBe('812px')
    // A phone user agent, because a load-time device gate reads that and not
    // the width.
    expect(guest.getAttribute('useragent')).toMatch(/Mobile/)
  })

  it('lets the page fill the pane when it is responsive, with no user agent of its own', () => {
    mount(browserView('https://a.test/'))
    const guest = webviews()[0]!
    expect(guest.style.width).toBe('')
    expect(guest.getAttribute('useragent')).toBeNull()
  })

  it('puts guests in an ephemeral partition when sessions are not kept', () => {
    mount(browserView('https://a.test/'), storeOf(true))
    expect(webviews()[0]?.getAttribute('partition')).toBe('persist:harnessdesk-browser')
    act(() => root.unmount())
    root = createRoot(container)
    mount(browserView('https://a.test/'), storeOf(false))
    expect(webviews()[0]?.getAttribute('partition')).toBe('harnessdesk-browser-once')
  })

  /**
   * The bug this exists for: the pane header is a window-drag region, and a
   * control inside it that does not declare `no-drag` is not a control — a
   * click on it moves the window and the tab never opens. The tab strip
   * sits where a title would, so it must be in a real no-drag box.
   */
  it('keeps the whole tab strip out of the window-drag region', () => {
    mount(addBrowserTab(browserView('https://a.test/'), 'https://b.test/'))
    const controls = container.querySelector('[data-slot="tool-controls"]')
    expect(controls).not.toBeNull()
    expect(controls?.closest('.hd-drag')).toBeNull()
    for (const control of [
      ...container.querySelectorAll('[role="tab"]'),
      container.querySelector('[aria-label="New tab"]')!,
      container.querySelector('[role="tab"] button[aria-label^="Close"]')!,
    ]) {
      expect(control.closest('.hd-drag'), `${control.getAttribute('aria-label') ?? control.textContent} is draggable`).toBeNull()
    }
  })

  it('offers a tab its own menu on right-click', () => {
    const harness = storeOf()
    const view = addBrowserTab(browserView('https://a.test/'), 'https://b.test/')
    mount(view, harness)
    act(() => {
      tabs()[0]?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 20 }))
    })
    const rows = [...document.querySelectorAll('[role^="menuitem"]')].map((row) => row.textContent)
    expect(rows.join('|')).toContain('Duplicate')
    expect(rows.join('|')).toContain('Close other tabs')
    expect(rows.join('|')).toContain('Close tabs to the right')
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    expect(menu.closest('[data-popup-kind]')?.getAttribute('data-menu-icons')).toBe('all')
    expect([...menu.querySelectorAll<HTMLElement>('[data-menu-row]')].every(row => row.querySelector('[data-menu-icon]'))).toBe(true)
  })

  it('gives every page action in the right-click menu its own icon', () => {
    const view = addBrowserTab(browserView('https://example.test/'), 'https://next.example.test/')
    mount(view)
    const event = new Event('context-menu') as Event & { params?: { x: number; y: number; linkURL?: string; selectionText?: string } }
    event.params = { x: 40, y: 20, linkURL: 'https://link.example.test/', selectionText: '' }
    act(() => webviews()[0]?.dispatchEvent(event))
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    expect(menu.closest('[data-popup-kind]')?.getAttribute('data-menu-icons')).toBe('all')
    expect([...menu.querySelectorAll<HTMLElement>('[data-menu-row]')].every(row => row.querySelector('[data-menu-icon]'))).toBe(true)
  })

  it('reorders tabs by dragging one along the strip', () => {
    const harness = storeOf()
    const view = addBrowserTab(browserView('https://a.test/'), 'https://b.test/')
    mount(view, harness)
    const data = { effectAllowed: '', dropEffect: '', setData: () => {}, getData: () => view.tabs[0]!.id }
    const fire = (node: Element, type: string) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true }) as MouseEvent & { dataTransfer: unknown }
      Object.defineProperty(event, 'dataTransfer', { value: data })
      act(() => {
        node.dispatchEvent(event)
      })
    }
    fire(tabs()[0]!, 'dragstart')
    fire(tabs()[1]!, 'dragover')
    fire(tabs()[1]!, 'drop')
    expect(harness.calls.moveBrowserTab).toHaveBeenCalledWith('p1', view.tabs[0]!.id, 1)
  })

  it('moves a focused tab along the strip with ⌥← and ⌥→, which the tab names', () => {
    const harness = storeOf()
    const view = addBrowserTab(browserView('https://a.test/'), 'https://b.test/')
    mount(view, harness)
    expect(tabs()[0]?.getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowLeft Alt+ArrowRight')
    const press = (node: Element, key: string): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true })
      act(() => {
        node.dispatchEvent(event)
      })
      return event
    }
    expect(press(tabs()[0]!, 'ArrowRight').defaultPrevented).toBe(true)
    expect(harness.calls.moveBrowserTab).toHaveBeenCalledWith('p1', view.tabs[0]!.id, 1)
    // The first tab has nowhere further left to go: nothing is asked.
    harness.calls.moveBrowserTab.mockClear()
    press(tabs()[0]!, 'ArrowLeft')
    expect(harness.calls.moveBrowserTab).not.toHaveBeenCalled()
    // Moves are said out loud beside the strip, not inside the tablist.
    expect(container.querySelector('[role="tablist"] [role="status"]')).toBeNull()
    expect(container.querySelector('[data-slot="sortable-announcer"]')?.getAttribute('aria-live')).toBe('polite')
  })

  // UX round 12-15: a tab opened from its blank page could miss the title event and keep "New tab".
  it('names a tab by its page once the page has loaded, but not by a bare address', () => {
    const view = browserView('http://127.0.0.1:5173/')
    const id = view.tabs[0]!.id
    const harness = mount(view)
    const guest = webviews()[0]!
    let title = '127.0.0.1:5173/'
    Object.assign(guest, { getURL: () => 'http://127.0.0.1:5173/', getTitle: () => title, getWebContentsId: () => 5 })
    act(() => guest.dispatchEvent(new Event('dom-ready')))
    act(() => guest.dispatchEvent(new Event('did-stop-loading')))
    expect(harness.calls.noteBrowserTitle).not.toHaveBeenCalled()
    title = 'Kite Run'
    act(() => guest.dispatchEvent(new Event('did-stop-loading')))
    expect(harness.calls.noteBrowserTitle).toHaveBeenCalledWith('p1', id, 'Kite Run')
  })

  it('turns the reload button into a stop button while a page is loading', () => {
    const view = browserView('https://a.test/')
    mount(view)
    expect(container.querySelector('[aria-label="Reload"]')).not.toBeNull()
    const guest = webviews()[0]!
    act(() => {
      guest.dispatchEvent(new Event('did-start-loading'))
    })
    expect(container.querySelector('[aria-label="Stop"]')).not.toBeNull()
    act(() => {
      guest.dispatchEvent(new Event('did-stop-loading'))
    })
    expect(container.querySelector('[aria-label="Reload"]')).not.toBeNull()
  })

  it('resizes the live guest and sets the user agent without reloading it', () => {
    const view = browserView('https://a.test/')
    const id = view.tabs[0]!.id
    const harness = mount(view)
    const guest = webviews()[0]!
    const setUserAgent = vi.fn()
    const loadURL = vi.fn(async () => {})
    const reload = vi.fn()
    Object.assign(guest, { setUserAgent, loadURL, reload, getURL: () => view.tabs[0]!.url })
    act(() => guest.dispatchEvent(new Event('dom-ready')))

    mount(patchBrowserTab(view, id, { device: 'mobile' }), harness)
    expect(webviews()[0]).toBe(guest)
    expect(guest.style.width).toBe('375px')
    expect(setUserAgent).toHaveBeenLastCalledWith(expect.stringContaining('Mobile'))

    mount(patchBrowserTab(view, id, { device: 'desktop' }), harness)
    expect(webviews()[0]).toBe(guest)
    expect(guest.style.width).toBe('1280px')
    expect(setUserAgent).toHaveBeenLastCalledWith('')
    expect(loadURL).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })

  it('rebinds to the new guest when a session partition replaces it', () => {
    const view = browserView('https://a.test/')
    const id = view.tabs[0]!.id
    const harness = mount(view)
    const first = webviews()[0]!
    act(() => {
      first.dispatchEvent(new Event('dom-ready'))
    })

    const original = harness.store.getSnapshot()
    const ephemeral = { ...original, browserPrefs: { ...original.browserPrefs, persistSession: false } }
    harness.store.getSnapshot = () => ephemeral
    mount(view, harness)
    const second = webviews()[0]!
    expect(second).not.toBe(first)

    // The old guest is gone; nothing it says may still be heard.
    act(() => {
      first.dispatchEvent(Object.assign(new Event('page-title-updated'), { title: 'ghost' }))
    })
    expect(harness.calls.noteBrowserTitle).not.toHaveBeenCalled()

    // The live one is heard.
    act(() => {
      second.dispatchEvent(Object.assign(new Event('page-title-updated'), { title: 'Alpha' }))
    })
    expect(harness.calls.noteBrowserTitle).toHaveBeenCalledWith('p1', id, 'Alpha')
  })

  it.each(['Back', 'Forward', 'Reload'])('claims the browser before the person uses %s', (label) => {
    const harness = mount(browserView('https://a.test/'))
    const guest = webviews()[0]!
    const action = vi.fn()
    Object.assign(guest, {
      canGoBack: () => true, canGoForward: () => true, getWebContentsId: () => 7,
      goBack: action, goForward: action, reload: action,
    })
    act(() => guest.dispatchEvent(new Event('dom-ready')))
    click(container.querySelector(`[aria-label="${label}"]`))
    expect(action).toHaveBeenCalledOnce()
    expect(harness.calls.claimBrowser).toHaveBeenCalledWith('p1')
    expect(harness.calls.claimBrowser.mock.invocationCallOrder[0]).toBeLessThan(action.mock.invocationCallOrder[0]!)
  })

  it('enables back and forward from what the guest reports', () => {
    mount(browserView('https://a.test/'))
    const guest = webviews()[0]!
    Object.assign(guest, { canGoBack: () => true, canGoForward: () => false, getWebContentsId: () => 7 })
    const back = () => container.querySelector<HTMLButtonElement>('[aria-label="Back"]')!
    expect(back().disabled).toBe(true)
    act(() => {
      guest.dispatchEvent(new Event('dom-ready'))
    })
    expect(back().disabled).toBe(false)
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Forward"]')!.disabled).toBe(true)
  })

  /**
   * One navigation, one load. React reflecting `tab.url` into the `src`
   * attribute made a `<webview>` reload the page it had just been navigated
   * to — Electron treats a changed attribute as a navigation, the same URL
   * included — so every `browser_open` loaded its page three times and the
   * first document's response body was gone before an agent could ask for
   * it. The attribute is the guest's birth address; everything after goes
   * through `loadURL`.
   */
  it('navigates a live guest by loadURL and never re-sets its src', () => {
    const view = browserView('https://a.test/')
    const harness = mount(view)
    const guest = webviews()[0]!
    const loadURL = vi.fn(() => Promise.resolve())
    Object.assign(guest, { getURL: () => 'https://a.test/', loadURL, getWebContentsId: () => 7 })
    act(() => {
      guest.dispatchEvent(new Event('dom-ready'))
    })
    mount(patchBrowserTab(view, view.tabs[0]!.id, { url: 'https://moved.test/' }), harness)
    expect(guest.getAttribute('src')).toBe('https://a.test/')
    expect(loadURL).toHaveBeenCalledTimes(1)
    expect(loadURL).toHaveBeenCalledWith('https://moved.test/')
  })

  it('does not reload a guest that is already on the tab’s page', () => {
    const view = browserView('https://a.test/')
    const harness = mount(view)
    const guest = webviews()[0]!
    const loadURL = vi.fn(() => Promise.resolve())
    // What an agent's own navigation looks like from here: the guest moved
    // first, and the tab is only catching up.
    Object.assign(guest, { getURL: () => 'https://moved.test/', loadURL, getWebContentsId: () => 7 })
    act(() => {
      guest.dispatchEvent(new Event('dom-ready'))
    })
    mount(patchBrowserTab(view, view.tabs[0]!.id, { url: 'https://moved.test/' }), harness)
    expect(loadURL).not.toHaveBeenCalled()
  })

  it('follows the tab in the address bar when an agent navigates it', () => {
    const view = browserView('https://a.test/')
    const harness = mount(view)
    const address = () => container.querySelector<HTMLInputElement>('[aria-label="Address"]')!
    expect(address().value).toBe('https://a.test/')
    mount(patchBrowserTab(view, view.tabs[0]!.id, { url: 'https://moved.test/' }), harness)
    expect(address().value).toBe('https://moved.test/')
  })
})

/**
 * A browser's keys.
 *
 * The letter a keyboard reports for ⌘⇧T is not settled — some layouts say
 * `T`, some say `t` — and a switch that reads the character rather than the
 * modifier gets one of the two and silently drops the other. That is exactly
 * what happened: two `case 't'` clauses, the second unreachable, and reopen
 * worked or did not depending on the keyboard. Both spellings are pressed
 * here for every shortcut that has a shifted twin.
 */
describe('BrowserPane keys', () => {
  const press = (key: string, extra: Partial<KeyboardEventInit> = {}): void => {
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true, ...extra }),
      )
    })
  }

  it('⌘T opens a tab and ⌘⇧T reopens the last closed one, whichever case arrives', () => {
    const harness = mount(browserView(), storeOf(true, true))
    press('t')
    expect(harness.calls.newBrowserTab).toHaveBeenCalledTimes(1)
    expect(harness.calls.reopenClosedBrowserTab).not.toHaveBeenCalled()

    press('T', { shiftKey: true })
    press('t', { shiftKey: true })
    expect(harness.calls.reopenClosedBrowserTab).toHaveBeenCalledTimes(2)
    // Reopen is not a new blank tab; it must never be mistaken for one.
    expect(harness.calls.newBrowserTab).toHaveBeenCalledTimes(1)
  })

  it('⌘W closes the tab, ⌘L goes to the address, ⌘2 selects the second tab', () => {
    let view = browserView('https://a.test')
    view = addBrowserTab(view, 'https://b.test')
    const harness = mount(view, storeOf(true, true))

    press('w')
    expect(harness.calls.closeBrowserTab).toHaveBeenCalledWith('p1', view.active)

    press('l')
    expect(document.activeElement).toBe(container.querySelector('input'))

    press('2')
    expect(harness.calls.selectBrowserTab).toHaveBeenCalledWith('p1', view.tabs[1]!.id)
    // ⌘9 is the last tab, as in every browser — not the ninth.
    press('9')
    expect(harness.calls.selectBrowserTab).toHaveBeenLastCalledWith('p1', view.tabs[view.tabs.length - 1]!.id)
  })

  it('⌘R reloads the page and ⌘⇧R reloads it without its caches', () => {
    const view = browserView('https://a.test/')
    mount(view, storeOf(true, true))
    const guest = webviews()[0]!
    const reload = vi.fn()
    const hard = vi.fn()
    Object.assign(guest, { reload, reloadIgnoringCache: hard, getWebContentsId: () => 7 })
    act(() => {
      guest.dispatchEvent(new Event('dom-ready'))
    })
    press('r')
    expect(reload).toHaveBeenCalledTimes(1)
    press('R', { shiftKey: true })
    expect(hard).toHaveBeenCalledTimes(1)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('⌘+ twice in a frame moves two rungs, and the level shows in the bar', () => {
    // A held ⌘+ fires faster than React re-renders; stepping from a state
    // variable gave both presses the same answer and moved the page once.
    mount(browserView('https://a.test'), storeOf(true, true))
    const guest = webviews()[0]!
    const levels: number[] = []
    Object.assign(guest, { getWebContentsId: () => 5, setZoomLevel: (level: number) => levels.push(level) })
    act(() => {
      guest.dispatchEvent(new Event('dom-ready'))
    })

    press('=')
    press('=')
    expect(container.textContent).toContain('125%')
    // The 100% at the front is the tab asserting its level at `dom-ready`.
    expect(levels.map((level) => Math.round(1.2 ** level * 100))).toEqual([100, 110, 125])

    // The level in the bar is the way back to 100%.
    click([...container.querySelectorAll('button')].find((b) => b.textContent === '125%'))
    expect(container.textContent).not.toContain('125%')
  })

  it('uses the same tab zoom for a native shortcut sent while the guest has focus', () => {
    let shortcut: ((name: string) => void) | undefined
    window.harnessdesk!.onShortcut = handler => { shortcut = handler; return () => {} }
    mount(browserView('https://example.com'), storeOf(true, true))
    const guest = webviews()[0]!
    const setZoomLevel = vi.fn()
    Object.assign(guest, { getWebContentsId: () => 5, setZoomLevel })
    act(() => guest.dispatchEvent(new Event('dom-ready')))
    act(() => shortcut?.('browser-zoom-in:7'))
    expect(container.textContent).not.toContain('110%')
    act(() => shortcut?.('browser-zoom-in:5'))
    expect(container.textContent).toContain('110%')
    expect(zoomPercent(setZoomLevel.mock.lastCall?.[0])).toBe(110)
    act(() => shortcut?.('browser-zoom-reset:5'))
    expect(container.textContent).not.toContain('110%')
    expect(setZoomLevel).toHaveBeenLastCalledWith(0)
  })

  it('consumes Escape in the annotation toolbar, then lets the next Escape reach the pane', () => {
    window.harnessdesk!.annotateInPage = vi.fn(async () => null)
    mount(browserView('https://example.com'), storeOf(true, true))
    const annotate = container.querySelector<HTMLButtonElement>('[aria-label="Annotate the page"]')!
    click(annotate)
    expect(annotate.getAttribute('aria-pressed')).toBe('true')
    const escape = (repeat = false) => {
      const key = new KeyboardEvent('keydown', { key: 'Escape', repeat, bubbles: true, cancelable: true })
      act(() => annotate.dispatchEvent(key))
      return key.defaultPrevented
    }
    expect(escape()).toBe(true)
    expect(annotate.getAttribute('aria-pressed')).toBe('false')
    expect(document.activeElement).toBe(annotate)
    expect(escape(true)).toBe(true)
    expect(escape()).toBe(false)
  })

  it('puts the tab’s zoom back after a navigation, because Chromium drops it', () => {
    // Chromium keeps zoom per origin. Follow a link to another site and it
    // silently returns to 100% — while the bar still claims 150%.
    mount(browserView('https://a.test'), storeOf(true, true))
    const guest = webviews()[0]!
    const levels: number[] = []
    Object.assign(guest, { getWebContentsId: () => 5, setZoomLevel: (level: number) => levels.push(level) })
    act(() => {
      guest.dispatchEvent(new Event('dom-ready'))
    })
    press('=')
    const zoomed = levels.at(-1)!
    expect(zoomPercent(zoomed)).toBe(110)

    act(() => {
      guest.dispatchEvent(Object.assign(new Event('did-navigate'), { url: 'https://elsewhere.test/' }))
    })
    expect(levels.at(-1)).toBe(zoomed)
  })

  it('asserts 100% too, because Chromium remembers a zoom per site', () => {
    // Zoom a site once and every later tab that opens it comes up magnified,
    // with the bar claiming 100%. The tab says what its zoom is.
    mount(browserView('https://a.test'), storeOf(true, true))
    const guest = webviews()[0]!
    const levels: number[] = []
    Object.assign(guest, { getWebContentsId: () => 5, setZoomLevel: (level: number) => levels.push(level) })
    act(() => {
      guest.dispatchEvent(new Event('dom-ready'))
    })
    expect(levels).toEqual([0])
  })

  it('drops the site mark when the tab leaves the site', async () => {
    // A site with no favicon sends no event, so waiting for a replacement
    // leaves the tab wearing the previous site's mark for ever.
    mount(browserView('https://a.test'), storeOf(true, true))
    const guest = webviews()[0]!
    Object.assign(guest, {
      getWebContentsId: () => 5,
      executeJavaScript: () => Promise.resolve('data:image/png;base64,iVBOR'),
    })
    act(() => {
      guest.dispatchEvent(new Event('dom-ready'))
    })
    act(() => {
      guest.dispatchEvent(
        Object.assign(new Event('page-favicon-updated'), { favicons: ['https://a.test/icon.png'] }),
      )
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(container.querySelector('img')).not.toBeNull()

    act(() => {
      guest.dispatchEvent(Object.assign(new Event('did-navigate'), { url: 'https://blank.test/' }))
    })
    expect(container.querySelector('img')).toBeNull()
  })

  it('keeps the site mark across pages of the same site, which report no new icon', async () => {
    // Chromium only reports icons when the candidate list changes, so the
    // second page of a site sends nothing; clearing on every navigation left
    // it wearing a globe.
    mount(browserView('https://a.test/'), storeOf(true, true))
    const guest = webviews()[0]!
    Object.assign(guest, {
      getWebContentsId: () => 5,
      executeJavaScript: () => Promise.resolve('data:image/png;base64,iVBOR'),
    })
    act(() => {
      guest.dispatchEvent(new Event('dom-ready'))
    })
    act(() => {
      guest.dispatchEvent(Object.assign(new Event('page-favicon-updated'), { favicons: ['https://a.test/icon.png'] }))
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(container.querySelector('img')).not.toBeNull()
    act(() => {
      guest.dispatchEvent(Object.assign(new Event('did-navigate'), { url: 'https://a.test/second' }))
    })
    expect(container.querySelector('img')).not.toBeNull()
    // A page of the site that declares a different (or no) icon replaces it.
    act(() => {
      guest.dispatchEvent(Object.assign(new Event('page-favicon-updated'), { favicons: ['https://a.test/favicon.ico'] }))
    })
    expect(container.querySelector('img')).toBeNull()
  })

  it('does not take the mark down for the same icon reported again', async () => {
    mount(browserView('https://a.test/'), storeOf(true, true))
    const guest = webviews()[0]!
    let fetches = 0
    Object.assign(guest, {
      getWebContentsId: () => 5,
      executeJavaScript: () => {
        fetches += 1
        return Promise.resolve('data:image/png;base64,iVBOR')
      },
    })
    act(() => {
      guest.dispatchEvent(new Event('dom-ready'))
    })
    const report = () =>
      act(() => {
        guest.dispatchEvent(Object.assign(new Event('page-favicon-updated'), { favicons: ['https://a.test/icon.png'] }))
      })
    report()
    await act(async () => {
      await Promise.resolve()
    })
    expect(container.querySelector('img')).not.toBeNull()
    // A reload reports the same candidate; the mark stays up and nothing is fetched again.
    report()
    expect(container.querySelector('img')).not.toBeNull()
    expect(fetches).toBe(1)
  })

  it('leaves the keys alone when the pane is not the focused one', () => {
    const harness = mount(browserView(), storeOf(true, false))
    press('t')
    press('w')
    expect(harness.calls.newBrowserTab).not.toHaveBeenCalled()
    expect(harness.calls.closeBrowserTab).not.toHaveBeenCalled()
  })
})

describe('zoom', () => {
  test('walks Chrome’s own ladder and stops at its ends', () => {
    expect(zoomPercent(0)).toBe(100)
    expect(zoomPercent(stepZoom(0, 1))).toBe(110)
    expect(zoomPercent(stepZoom(stepZoom(0, 1), 1))).toBe(125)
    expect(zoomPercent(stepZoom(0, -1))).toBe(90)

    // From between rungs — a page that set a zoom of its own — a step lands
    // on the next rung past it, the way Chrome's does, not on the one after.
    const between = Math.log(1.05) / Math.log(1.2)
    expect(zoomPercent(stepZoom(between, 1))).toBe(110)
    expect(zoomPercent(stepZoom(between, -1))).toBe(100)

    let level = 0
    for (let i = 0; i < 40; i += 1) level = stepZoom(level, 1)
    expect(zoomPercent(level)).toBe(500)
    for (let i = 0; i < 80; i += 1) level = stepZoom(level, -1)
    expect(zoomPercent(level)).toBe(25)
  })
})

/**
 * Find in page belongs to the guest — Chromium highlights, scrolls and
 * counts — so what is tested here is the part the pane owns: that ⌘F opens
 * the bar and asks, that Enter walks and ⇧Enter walks back, that closing
 * puts the page back, and that leaving the tab ends the search rather than
 * leaving a page painted yellow behind you.
 */
describe('BrowserPane find', () => {
  const findField = (): HTMLInputElement | null =>
    container.querySelector<HTMLInputElement>('input[aria-label="Find in page"]')

  const openWithGuest = () => {
    let view = browserView('https://a.test')
    view = addBrowserTab(view, 'https://b.test')
    const harness = mount(view, storeOf(true, true))
    // A new tab takes the screen, so the guest to drive is the second one.
    const guest = webviews()[1]!
    const calls: { find: [string, unknown][]; stopped: string[] } = { find: [], stopped: [] }
    Object.assign(guest, {
      getWebContentsId: () => 3,
      findInPage: (text: string, options: unknown) => {
        calls.find.push([text, options])
        return 1
      },
      stopFindInPage: (action: string) => calls.stopped.push(action),
    })
    act(() => {
      guest.dispatchEvent(new Event('dom-ready'))
    })
    return { harness, guest, calls, view }
  }

  const press = (key: string, extra: Partial<KeyboardEventInit> = {}): void => {
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true, ...extra }),
      )
    })
  }

  it('⌘F typed in a box outside the browser, like a conversation’s composer, is left for that conversation', () => {
    openWithGuest()
    const composer = document.body.appendChild(document.createElement('textarea'))
    composer.focus()
    let event!: KeyboardEvent
    act(() => {
      event = new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })
      composer.dispatchEvent(event)
    })
    expect(findField()).toBeNull()
    expect(event.defaultPrevented).toBe(false)
    composer.remove()
  })

  it('⌘F typed in a terminal beside the browser is left for that terminal', () => {
    openWithGuest()
    const pane = document.body.appendChild(document.createElement('div'))
    pane.setAttribute('data-slot', 'tool-pane')
    pane.setAttribute('data-terminal-id', 'term-1')
    const shell = pane.appendChild(document.createElement('textarea'))
    shell.focus()
    let event!: KeyboardEvent
    act(() => {
      event = new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })
      shell.dispatchEvent(event)
    })
    expect(findField()).toBeNull()
    expect(event.defaultPrevented).toBe(false)
    pane.remove()
  })

  it('⌘F opens the bar, typing asks the guest, and the count comes back', () => {
    const { guest, calls } = openWithGuest()
    expect(findField()).toBeNull()

    press('f')
    const field = findField()
    expect(field).not.toBeNull()

    type(field!, 'snake')
    // A first request leaves `findNext` out. Spelled out as `false`, Chromium
    // answers with nothing at all — measured on Electron 42 — and the bar
    // read "No results" over a page of highlighted matches until Enter.
    expect(calls.find).toEqual([['snake', { forward: true }]])

    act(() => {
      guest.dispatchEvent(
        Object.assign(new Event('found-in-page'), { result: { activeMatchOrdinal: 2, matches: 7 } }),
      )
    })
    expect(container.textContent).toContain('2/7')
  })

  it('Enter walks forward, ⇧Enter back, Escape clears the highlight', () => {
    const { calls } = openWithGuest()
    press('f')
    const field = findField()!
    type(field, 'x')

    const enter = (shiftKey: boolean) =>
      act(() => {
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey, bubbles: true, cancelable: true }))
      })
    enter(false)
    enter(true)
    expect(calls.find.slice(1)).toEqual([
      ['x', { findNext: true, forward: true }],
      ['x', { findNext: true, forward: false }],
    ])

    act(() => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(findField()).toBeNull()
    expect(calls.stopped).toEqual(['clearSelection'])
  })

  it('asking twice for the same word still answers', () => {
    // Chromium goes quiet when a find request repeats one it already served,
    // which used to leave the bar saying "No results" over a highlighted page.
    const { calls } = openWithGuest()
    press('f')
    type(findField()!, 'needle')
    act(() => {
      findField()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    press('f')
    type(findField()!, 'needle')
    expect(calls.find).toEqual([
      ['needle', { forward: true }],
      ['needle', { findNext: true, forward: true }],
    ])
  })

  it('an empty field stops the search rather than searching for nothing', () => {
    const { calls } = openWithGuest()
    press('f')
    const field = findField()!
    type(field, 'x')
    type(field, '')
    expect(calls.stopped).toEqual(['clearSelection'])
    expect(calls.find).toHaveLength(1)
  })

  it('moving to another tab ends the search', () => {
    const { harness, view } = openWithGuest()
    press('f')
    expect(findField()).not.toBeNull()
    // The pane follows the store, so the switch arrives as a new view.
    mount({ ...view, active: view.tabs[0]!.id }, harness)
    expect(findField()).toBeNull()
  })
})

it('a tab the page opens in an agent’s pane does not make the pane the person’s', () => {
  const store = new AppStore('ws://localhost:0/')
  store.openBrowser('https://example.com/', { driven: true })
  const handlers = new Set<(request: { url: string; profile: string | null }) => void>()
  window.harnessdesk!.onBrowserOpenTab = handler => {
    handlers.add(handler)
    return () => { handlers.delete(handler) }
  }
  const pane = () => dockViews(store.getSnapshot().workbench.right).find(one => one.view.kind === 'browser')!
  act(() => root.render(
    <StoreProvider store={store}>
      <MountProvider scope={{ area: 'right', id: pane().id, view: pane().view }}>
        <BrowserPane />
      </MountProvider>
    </StoreProvider>,
  ))
  act(() => {
    for (const handler of handlers) handler({ profile: null, url: 'https://example.com/popup' })
  })
  const view = pane().view as BrowserView
  expect(view.tabs.map(tab => tab.url)).toContain('https://example.com/popup')
  expect(view.person).toBeUndefined()
})

it('reopening the default browser across Teams mounts one bridge subscriber and opens one target tab', () => {
  const store = new AppStore('ws://localhost:0/')
  store.openTeamRoom('fixture-a')
  store.openBrowser()
  store.openTeamRoom('fixture-b')
  store.openBrowser()
  const named: { profile: string | null; webContentsId: number }[] = []
  window.harnessdesk!.browserReady = request => { named.push(request) }
  const handlers = new Set<(request: { url: string; profile: string | null }) => void>()
  window.harnessdesk!.onBrowserOpenTab = handler => {
    handlers.add(handler)
    return () => { handlers.delete(handler) }
  }
  const browsers = dockViews(store.getSnapshot().workbench.right).filter(one => one.view.kind === 'browser')
  act(() => root.render(
    <StoreProvider store={store}>
      {browsers.map(one => <MountProvider key={one.id} scope={{ area: 'right', id: one.id, view: one.view }}>
        <BrowserPane />
      </MountProvider>)}
    </StoreProvider>,
  ))
  expect(handlers.size).toBe(1)
  expect(webviews()).toHaveLength(1)
  Object.assign(webviews()[0]!, { getWebContentsId: () => 71 })
  act(() => { webviews()[0]!.dispatchEvent(new Event('dom-ready')) })
  expect(named).toEqual([{ profile: null, webContentsId: 71 }])
  const focus = store.getSnapshot().workbench.focus
  act(() => store.focusDrivenBrowserTab())
  expect(store.getSnapshot().workbench.focus).toBe(focus)
  expect(named).toEqual([{ profile: null, webContentsId: 71 }])
  act(() => {
    for (const handler of handlers) handler({ profile: null, url: 'https://example.com/target' })
  })
  const workbench = store.getSnapshot().workbench
  const after = dockViews(workbench.right).filter(one => one.view.kind === 'browser')
  expect(after).toHaveLength(1)
  expect(after.flatMap(one => one.view.kind === 'browser' ? one.view.tabs : [])
    .filter(tab => tab.url === 'https://example.com/target')).toHaveLength(1)
  expect(workbench.toolOwners[after[0]!.id]).toBe('team:fixture-a')
  expect(store.workSubject()).toBe('team:fixture-a')
})

// UX round 12-15: the overlay is told how far a fitted page is scaled, so its field keeps the interface's size.
it('reads how far a page is shown scaled, and 1 when it is not', () => {
  const page = document.createElement('div')
  Object.defineProperty(page, 'offsetWidth', { configurable: true, value: 1280 })
  const drawn = (width: number) => vi.spyOn(page, 'getBoundingClientRect').mockReturnValue({ width } as DOMRect)
  drawn(512)
  expect(shownScale(page)).toBe(0.4)
  drawn(1280)
  expect(shownScale(page)).toBe(1)
  drawn(0)
  expect(shownScale(page)).toBe(1)
})

test('distinguishes matching browser titles by host, and repeated hosts by ordinal', () => {
  const tabs = ['example.com', 'example.org', 'example.net', 'example.com'].map((host, index) => ({
    id: String(index), title: 'Example Domain', url: `https://${host}/`,
  }))
  expect(browserTabLabels(tabs).map(tab => tab.label)).toEqual([
    '1 · example.com', 'example.org', 'example.net', '2 · example.com',
  ])
  expect(browserTabLabels(tabs.slice(0, 1))[0]?.label).toBe('Example Domain')
})
