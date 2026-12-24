import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_PERMISSIONS, type CommandAsk, type PluginInstance, type PluginState } from '@harnessdesk/protocol'

import { MAIN_PAGE_ENTRIES } from '../app/main-page-entries'
import type { AppPageEvent } from '../lib/desktop'
import { DestinationPageScope } from '../panels/destination-page'
import { TopBarOutlet, TopBarProvider } from '../panels/top-bar'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { APP_QUESTION_SETTLES_MS } from './AppCommandQuestion'
import { AppPage } from './AppPage'
import { SidebarApps } from './SidebarApps'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const studio = (patch: Partial<PluginInstance> = {}): PluginInstance => ({
  instanceId: 'video-studio',
  identity: { id: 'video-studio', name: 'Video Studio', source: { kind: 'local', path: '/plugins/video-studio' } },
  state: { type: 'active' },
  revision: 1,
  permissions: { ...NO_PERMISSIONS, app: true },
  injects: [],
  provides: [],
  contributions: [],
  enabled: true,
  app: { icon: null },
  ...patch,
}) as unknown as PluginInstance

let container: HTMLDivElement
let root: Root
let pageEvents: ((event: AppPageEvent) => void) | null
let setDesk: ReturnType<typeof vi.fn>
let prepare: ReturnType<typeof vi.fn>
let ran: ReturnType<typeof vi.fn>

const shell = (sealed = true) => {
  setDesk = vi.fn()
  prepare = vi.fn(async () => sealed)
  ran = vi.fn()
  ;(window as { harnessdesk?: unknown }).harnessdesk = {
    appPages: { prepare, setDesk, ran, onEvent: (handler: (event: AppPageEvent) => void) => { pageEvents = handler; return () => { pageEvents = null } } },
  }
}

const storeWith = (plugins: readonly PluginInstance[], patch: Partial<AppSnapshot> = {}) => {
  const snapshot = { ...emptySnapshot(), status: 'open', plugins, ...patch } as AppSnapshot
  return {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    restartPlugin: vi.fn(async () => {}),
    readPluginLog: vi.fn(async () => ['plugin started', 'Error: render failed']),
    setPluginEnabled: vi.fn(async () => {}),
    openDestination: vi.fn(),
    uninstallPlugin: vi.fn(async () => {}),
    setAppHidden: vi.fn(async () => {}),
    loadPlugins: vi.fn(async () => {}),
    refreshJobs: vi.fn(async () => {}),
  } as unknown as AppStore & { restartPlugin: ReturnType<typeof vi.fn>; openDestination: ReturnType<typeof vi.fn> }
}

// Mounted, then the shell's answer to sealing its session is let in.
const mountPage = async (store: AppStore) => {
  act(() => root.render(<StoreProvider store={store}><TopBarProvider>
    <TopBarOutlet owner="destination:app" fallback={{ place: 'nothing', more: () => null }} />
    <DestinationPageScope owner="destination:app" active><AppPage id="video-studio" /></DestinationPageScope>
  </TopBarProvider></StoreProvider>))
  await act(async () => {})
}
const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === label)

const text = () => container.textContent ?? ''
const guest = () => container.querySelector('webview')

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  pageEvents = null
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  delete (window as { harnessdesk?: unknown }).harnessdesk
  vi.useRealTimers()
})

it('is a main destination', () => {
  expect(MAIN_PAGE_ENTRIES.app).toBeTypeOf('function')
})

describe('the app page', () => {
  it('keeps the desk’s bar: the app’s name, where it was installed from, and Reload', async () => {
    shell()
    await mountPage(storeWith([studio()]))
    const reload = container.querySelector<HTMLButtonElement>('[aria-label="Reload Video Studio"]')
    expect(reload).toBeTruthy()
    expect(text()).toContain('Video Studio')
    expect(text()).toContain('From a folder')
    expect(container.querySelector('[title="Installed from /plugins/video-studio"]')).toBeTruthy()
  })

  it('fills the main area with its page, on its own origin and partition, once its session is sealed', async () => {
    shell()
    await mountPage(storeWith([studio()]))
    expect(prepare).toHaveBeenCalledWith('video-studio')
    expect(guest()?.getAttribute('src')).toBe('harnessdesk-app://video-studio/')
    expect(guest()?.getAttribute('partition')).toBe('harnessdesk-app-video-studio')
  })

  it('draws no page when its session could not be sealed, and Reload tries again', async () => {
    shell(false)
    await mountPage(storeWith([studio()]))
    expect(guest()).toBeNull()
    expect(text()).toContain("Video Studio's page could not be opened")
    prepare.mockResolvedValue(true)
    await act(async () => button('Reload')!.click())
    expect(prepare).toHaveBeenCalledTimes(2)
    expect(guest()).toBeTruthy()
  })

  it('says it is starting after half a second, and not answering after fifteen', async () => {
    vi.useFakeTimers()
    shell()
    await mountPage(storeWith([studio()]))
    expect(text()).not.toContain('Starting Video Studio…')
    act(() => { vi.advanceTimersByTime(500) })
    expect(text()).toContain('Starting Video Studio…')
    act(() => { vi.advanceTimersByTime(14_500) })
    expect(text()).toContain('Video Studio is not answering')
    expect([...container.querySelectorAll('button')].some(button => button.textContent === 'Restart')).toBe(true)
  })

  it('shows the page once it says it is ready', async () => {
    vi.useFakeTimers()
    shell()
    await mountPage(storeWith([studio()]))
    act(() => { vi.advanceTimersByTime(600) })
    act(() => pageEvents?.({ pluginId: 'other', state: 'ready' }))
    expect(text()).toContain('Starting Video Studio…')
    act(() => pageEvents?.({ pluginId: 'video-studio', state: 'ready' }))
    expect(text()).not.toContain('Starting Video Studio…')
    expect(guest()?.hasAttribute('inert')).toBe(false)
  })

  it('shows a page whose ready passed before the window knew its guest', async () => {
    shell()
    const state = vi.fn(async (guestId: number) => ({ pluginId: 'video-studio', state: 'ready' as const, guestId }))
    ;(window as { harnessdesk?: { appPages: { state?: typeof state } } }).harnessdesk!.appPages.state = state
    vi.useFakeTimers()
    await mountPage(storeWith([studio()]))
    const view = guest() as HTMLElement & { getWebContentsId?: () => number }
    // Said before the window knows this guest: dropped, as a replaced page's note must be.
    act(() => pageEvents!({ pluginId: 'video-studio', state: 'ready', guestId: 41 }))
    view.getWebContentsId = () => 41
    await act(async () => { view.dispatchEvent(new Event('did-attach')) })
    expect(state).toHaveBeenCalledWith(41)
    act(() => { vi.advanceTimersByTime(20_000) })
    expect(text()).not.toContain('not answering')
    expect(text()).not.toContain('Starting')
    vi.useRealTimers()
  })

  it('does not take an answer older than what it has heard since asking', async () => {
    shell()
    let answer: (value: AppPageEvent) => void = () => {}
    ;(window as { harnessdesk?: { appPages: { state?: (id: number) => Promise<AppPageEvent> } } }).harnessdesk!.appPages.state = () => new Promise(resolve => { answer = resolve })
    await mountPage(storeWith([studio()]))
    const view = guest() as HTMLElement & { getWebContentsId?: () => number }
    view.getWebContentsId = () => 41
    act(() => { view.dispatchEvent(new Event('did-attach')) })
    act(() => pageEvents!({ pluginId: 'video-studio', state: 'page-gone', guestId: 41 }))
    await act(async () => answer({ pluginId: 'video-studio', state: 'ready', guestId: 41 }))
    expect(text()).toContain('page stopped')
  })

  it('offers Reload when only the page failed', async () => {
    shell()
    await mountPage(storeWith([studio()]))
    act(() => pageEvents?.({ pluginId: 'video-studio', state: 'page-gone' }))
    expect(text()).toContain('Video Studio’s page stopped'.replace('’', "'"))
    expect(text()).toContain('Its process is still running.')
  })

  it('draws why the desk closed a page, in its place, with Reload', async () => {
    shell()
    await mountPage(storeWith([studio()]))
    const view = guest() as HTMLElement & { getWebContentsId?: () => number }
    view.getWebContentsId = () => 41
    act(() => { view.dispatchEvent(new Event('did-attach')) })
    // A note about a page already replaced is not this page's.
    act(() => pageEvents?.({ pluginId: 'video-studio', guestId: 40, state: 'closed', cause: 'flood' }))
    expect(text()).not.toContain('page was closed')
    act(() => pageEvents?.({ pluginId: 'video-studio', guestId: 41, state: 'closed', cause: 'flood' }))
    expect(text()).toContain("Video Studio's page was closed")
    expect(text()).toContain('more messages, or more text, in a second than a page may')
    expect(guest()?.getAttribute('data-under')).toBe('cover')
    await act(async () => button('Reload')!.click())
    expect(text()).not.toContain('page was closed')
  })

  it('draws a refusal in the page’s place, with the way back', async () => {
    shell()
    await mountPage(storeWith([studio({ state: { type: 'failed', message: 'Its manifest has changed since it was installed. Install it again to review what it asks for; it stays off until then.' } as PluginState })]))
    expect(text()).toContain("Video Studio didn't start")
    const labels = [...container.querySelectorAll('button')].map(button => button.textContent)
    expect(labels).toContain('Review and allow')
    expect(labels).toContain('Uninstall')
    expect(guest()).toBeNull()
  })

  it('draws a crash with when it quit, Restart and its log', async () => {
    shell()
    const store = storeWith([studio({ state: { type: 'failed', message: 'crashed repeatedly' } as PluginState, app: { icon: null, stopped: { at: new Date(2026, 11, 19, 14, 31).getTime(), code: 1, signal: null } } })])
    await mountPage(store)
    expect(text()).toContain('Video Studio stopped')
    expect(text()).toMatch(/Its process quit at .*\(exit code 1\)/)
    const restart = [...container.querySelectorAll('button')].find(button => button.textContent === 'Restart')!
    act(() => restart.click())
    expect(store.restartPlugin).toHaveBeenCalledWith('video-studio')
    const log = [...container.querySelectorAll('button')].find(button => button.textContent === 'Show its log')!
    await act(async () => log.click())
    expect(document.body.textContent).toContain('Error: render failed')
  })

  it('says when it was stopped because calls from its page would not stop, with Restart', async () => {
    shell()
    const store = storeWith([studio({ state: { type: 'failed', message: 'Video Studio was stopped because calls from its page would not stop.' } as PluginState, app: { icon: null, stopped: { at: new Date(2026, 11, 19, 14, 31).getTime(), code: null, signal: 'SIGKILL', cause: 'would-not-stop' } } })])
    await mountPage(store)
    expect(text()).toContain('Video Studio stopped')
    expect(text()).toContain('Calls from its page kept running after they were stopped, again and again, so HarnessDesk stopped it at')
    expect(text()).not.toContain('Its process quit')
    const restart = [...container.querySelectorAll('button')].find(button => button.textContent === 'Restart')!
    act(() => restart.click())
    expect(store.restartPlugin).toHaveBeenCalledWith('video-studio')
  })

  it('carries the desk’s offline notice, and tells its pages', async () => {
    shell()
    await mountPage(storeWith([studio()]))
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => { window.dispatchEvent(new Event('offline')) })
    expect(text()).toContain("You're offline.")
    expect(setDesk).toHaveBeenCalledWith({ online: false })
    online.mockRestore()
  })

  it('tells its pages whether the desk is light or dark', async () => {
    shell()
    await mountPage(storeWith([studio()]))
    const said = () => setDesk.mock.calls.map(([state]) => state.scheme).filter(Boolean).at(-1)
    expect(said()).toBe('light')
    document.body.setAttribute('data-hd-dark-theme', '')
    try {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)) })
      expect(said()).toBe('dark')
    } finally { document.body.removeAttribute('data-hd-dark-theme') }
  })

  it('lends its pages the desk’s tokens when it opens', async () => {
    shell()
    await mountPage(storeWith([studio()]))
    expect(setDesk).toHaveBeenCalledWith(expect.objectContaining({ tokens: expect.any(Object) }))
  })

  it('says where it opens in a plain browser, with no page at all', async () => {
    await mountPage(storeWith([studio()]))
    expect(text()).toContain('Video Studio opens in the HarnessDesk app')
    expect(guest()).toBeNull()
  })

  it('offers Show in sidebar under More only while the app is hidden', async () => {
    shell()
    const items = async () => {
      await act(async () => document.querySelector<HTMLButtonElement>('[data-topbar="more"] button')!.click())
      return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    }
    await mountPage(storeWith([studio()]))
    expect((await items()).map(one => one.textContent?.trim())).not.toContain('Show in sidebar')
    act(() => root.unmount())
    root = createRoot(container)
    const store = storeWith([studio()], { hiddenApps: ['video-studio'] })
    await mountPage(store)
    const show = (await items()).find(one => one.textContent?.trim() === 'Show in sidebar')!
    act(() => show.click())
    expect(store.setAppHidden).toHaveBeenCalledWith('video-studio', false)
  })

  it('says an uninstalled app is gone', async () => {
    shell()
    await mountPage(storeWith([]))
    expect(text()).toContain('This app is not installed')
  })
})

describe('a command its page asks to run', () => {
  const ASK: CommandAsk = { ask: 'held-1', plugin: 'video-studio', name: 'Video Studio', sentence: 'Publish this video', undoable: false, expiresAt: 0 }
  /** The page is up, and the store holds one question for each ask. */
  const asking = async (asks: () => Promise<CommandAsk> = async () => ASK, answers: (ask: string, yes: boolean) => Promise<void> = async () => {}) => {
    shell()
    let snapshot = { ...emptySnapshot(), status: 'open', plugins: [studio()] } as AppSnapshot
    const listeners = new Set<() => void>()
    const store = {
      ...storeWith([]),
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      getSnapshot: () => snapshot,
      askScreenCommand: vi.fn(asks),
      answerScreenCommand: vi.fn(answers),
      withdrawScreenCommand: vi.fn(async (_ask: string) => {}),
    }
    await mountPage(store as unknown as AppStore)
    ;(guest() as HTMLElement & { getWebContentsId?: () => number }).getWebContentsId = () => 41
    act(() => { guest()!.dispatchEvent(new Event('did-attach')) })
    act(() => pageEvents!({ pluginId: 'video-studio', state: 'ready', guestId: 41 }))
    return {
      store,
      press: async (id = 1, argument = 'launch cut', guestId = 41) => { await act(async () => pageEvents!({ pluginId: 'video-studio', state: 'run', guestId, id, name: 'publish', argument })) },
      change: (patch: Partial<AppSnapshot>) => act(() => { snapshot = { ...snapshot, ...patch }; for (const listener of [...listeners]) listener() }),
    }
  }
  const dialog = () => document.querySelector('[role="alertdialog"]')
  const answer = (label: string) => [...dialog()!.querySelectorAll('button')].find(one => one.textContent === label)!
  const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, APP_QUESTION_SETTLES_MS + 20)) }) }

  it('asks in the desk’s own words, over the page, with the command and the whole argument', async () => {
    const { store, press } = await asking()
    const whole = `launch cut\n${'x'.repeat(700)}\u202e the end${'\n'.repeat(200)}--everyone`
    await press(1, whole)
    expect(store.askScreenCommand).toHaveBeenCalledWith('video-studio', 'publish', whole)
    const said = dialog()!.textContent!
    expect(said).toContain('Publish this video?')
    expect(said).toContain('Asked by Video Studio, from its own screen. It cannot be undone.')
    expect(said).toContain('/publish launch cut\\nxxx')
    expect(said).toContain('the end ⟨200 blank characters⟩ --everyone')
    expect(said).toContain('x'.repeat(700))
    expect(said).toContain('the end')
    expect(said).not.toContain('\u202e')
    expect(guest()!.hasAttribute('inert')).toBe(true)
    expect(ran).not.toHaveBeenCalled()
  })

  it('keeps the argument in the order it runs, whichever way its letters are written', async () => {
    const { press } = await asking()
    await press(1, 'שלום עולם 100 200 --to a')
    const pieces = [...dialog()!.querySelectorAll('pre bdi')].map(piece => piece.textContent)
    expect(pieces).toEqual(['/publish ', 'שלום עולם', ' 100 200 --to a'])
  })

  it('takes no yes in its first moments, then runs it and tells the page', async () => {
    const { store, press } = await asking()
    await press()
    expect((answer('Run /publish') as HTMLButtonElement).disabled).toBe(true)
    await settle()
    await act(async () => answer('Run /publish').click())
    expect(store.answerScreenCommand).toHaveBeenCalledExactlyOnceWith('held-1', true)
    expect(ran).toHaveBeenCalledExactlyOnceWith(41, 1, true)
    expect(dialog()).toBeNull()
  })

  it('waits again after each press made before it takes a yes', async () => {
    vi.useFakeTimers()
    try {
      const { store, press } = await asking()
      await press()
      const run = () => answer('Run /publish') as HTMLButtonElement
      for (let pressed = 0; pressed < 4; pressed += 1) {
        await act(async () => { vi.advanceTimersByTime(APP_QUESTION_SETTLES_MS - 100) })
        await act(async () => { run().dispatchEvent(new Event('pointerdown', { bubbles: true })); run().click() })
        expect(run().disabled).toBe(true)
      }
      expect(store.answerScreenCommand).not.toHaveBeenCalled()
      await act(async () => { vi.advanceTimersByTime(APP_QUESTION_SETTLES_MS) })
      expect(run().disabled).toBe(false)
    } finally { vi.useRealTimers() }
  })

  it('runs nothing on Don’t, and tells the page so', async () => {
    const { store, press } = await asking()
    await press()
    await act(async () => answer('Don\'t').click())
    expect(store.answerScreenCommand).toHaveBeenCalledExactlyOnceWith('held-1', false)
    expect(store.withdrawScreenCommand).not.toHaveBeenCalled()
    expect(ran).toHaveBeenCalledExactlyOnceWith(41, 1, false)
    expect(guest()!.hasAttribute('inert')).toBe(false)
  })

  it('says when its plugin does not say whether it can be undone', async () => {
    const { press } = await asking(async () => ({ ...ASK, sentence: 'Run /publish', unnamed: true }))
    await press(1, '')
    expect(dialog()!.textContent).toContain('Video Studio does not say whether it can be undone.')
    expect(dialog()!.querySelector('[data-slot="code-block-body"]')).toBeNull()
  })

  it('shows a plugin’s name on one line, short, with nothing in it hidden', async () => {
    const { press } = await asking(async () => ({ ...ASK, name: `Video\u202e Studio${'\n'.repeat(40)}${'x'.repeat(300)}` }))
    await press(1, '')
    const said = dialog()!.textContent!
    expect(said).toContain('Asked by Video\\u202e Studio ⟨40 blank characters⟩ xxx')
    expect(said).toMatch(/x…, from its own screen\. It cannot be undone\./)
    expect(said).not.toContain('x'.repeat(100))
  })

  it('tells the page why it could not be asked, or why it failed', async () => {
    const refused = await asking(async () => { throw new Error('Its manifest does not name /publish.') })
    await refused.press()
    expect(dialog()).toBeNull()
    expect(ran).toHaveBeenCalledExactlyOnceWith(41, 1, { error: 'Its manifest does not name /publish.' })
  })

  it('tells the page a command that ran and failed did', async () => {
    const { press } = await asking(undefined, async (_ask, yes) => { if (yes) throw new Error('The upload was refused.') })
    await press()
    await settle()
    await act(async () => answer('Run /publish').click())
    expect(ran).toHaveBeenCalledExactlyOnceWith(41, 1, { error: 'The upload was refused.' })
  })

  it('closes with nothing run when the page goes, the plugin stops, or the host closes it', async () => {
    const ways: readonly ((page: Awaited<ReturnType<typeof asking>>) => void | Promise<void>)[] = [
      () => act(() => pageEvents!({ pluginId: 'video-studio', state: 'run-withdrawn', guestId: 41, id: 1 })),
      () => act(() => pageEvents!({ pluginId: 'video-studio', state: 'page-gone', guestId: 41 })),
      () => act(() => container.querySelector<HTMLButtonElement>('[aria-label="Reload Video Studio"]')!.click()),
      ({ change }) => change({ plugins: [studio({ enabled: false })] }),
      ({ change }) => change({ commandWithdrawals: new Set(['held-1']) }),
    ]
    for (const way of ways) {
      const page = await asking()
      await page.press()
      expect(dialog()).toBeTruthy()
      await act(async () => way(page))
      expect(dialog()).toBeNull()
      expect(page.store.answerScreenCommand, 'nobody answered it').not.toHaveBeenCalled()
      expect(ran).toHaveBeenCalledExactlyOnceWith(41, 1, false)
      act(() => root.render(null))
    }
  })

  it('never draws a question that comes back after its page went, and closes it', async () => {
    let bring: (ask: CommandAsk) => void = () => {}
    const { store, press } = await asking(() => new Promise(resolve => { bring = resolve }))
    await press()
    act(() => pageEvents!({ pluginId: 'video-studio', state: 'run-withdrawn', guestId: 41, id: 1 }))
    await act(async () => bring(ASK))
    expect(dialog()).toBeNull()
    expect(store.withdrawScreenCommand).toHaveBeenCalledExactlyOnceWith('held-1')
    expect(store.answerScreenCommand).not.toHaveBeenCalled()
  })

  it('hears no question from a page it is not drawing', async () => {
    const { store, press } = await asking()
    await press(1, '', 40)
    expect(store.askScreenCommand).not.toHaveBeenCalled()
  })
})

describe('the sidebar’s Apps group', () => {
  const mountGroup = (store: AppStore, selected: string | null = null) =>
    act(() => root.render(<StoreProvider store={store}><SidebarApps selected={selected} /></StoreProvider>))
  const group = () => container.querySelector('[aria-label="Apps"]')

  it('is not there until an app is installed', () => {
    mountGroup(storeWith([{ ...studio(), app: undefined } as PluginInstance]))
    expect(group()).toBeNull()
    mountGroup(storeWith([studio()]))
    expect(group()?.textContent).toContain('Video Studio')
  })

  it('reads the jobs once an app is here, and says how far the running one is', () => {
    const none = storeWith([])
    mountGroup(none)
    expect((none as unknown as { refreshJobs: ReturnType<typeof vi.fn> }).refreshJobs).not.toHaveBeenCalled()
    const unread = storeWith([studio()])
    mountGroup(unread)
    expect((unread as unknown as { refreshJobs: ReturnType<typeof vi.fn> }).refreshJobs).toHaveBeenCalledTimes(1)
    mountGroup(storeWith([studio()], { pluginJobs: [{ plugin: 'video-studio', state: 'running', title: 'Render', createdAt: 1, progress: { fraction: 0.42 } }] as unknown as AppSnapshot['pluginJobs'] }))
    expect(group()?.textContent).toContain('42%')
  })

  it('leaves out a hidden app', () => {
    mountGroup(storeWith([studio()], { hiddenApps: ['video-studio'] }))
    expect(group()).toBeNull()
  })

  it('marks a stopped app with the word, and opens the app on a press', () => {
    const store = storeWith([studio({ state: { type: 'failed', message: 'Its app file is missing.' } as PluginState })])
    mountGroup(store)
    expect(group()?.textContent).toContain('Stopped')
    const row = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Video Studio'))!
    act(() => row.click())
    expect(store.openDestination).toHaveBeenCalledWith({ kind: 'app', id: 'video-studio' })
  })
})
