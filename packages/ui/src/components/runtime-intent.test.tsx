import { RuntimesTestPage as RuntimesSection } from '../test-support/settings-page'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { NO_CAPABILITIES, runtimeId, type RuntimeInfo, type RuntimeHealth } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { emptySnapshot, AppStore } from '../state/store'
import { noLead } from '../test-support/no-lead'
import { AgentControl, ModelControl } from './ComposerControls'
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const info = (id: string): RuntimeInfo => ({ id: runtimeId(id), name: id, version: null, presentation: { name: id }, capabilities: NO_CAPABILITIES })
const mount = async (settings: boolean) => {
  const runtimes = [info('One'), info('Two')]
  let snapshot = { ...emptySnapshot(), status: 'open' as const, runtimes, activeRuntime: runtimes[0]!.id, healthByRuntime: { Two: { state: 'idle' } as RuntimeHealth } }
  const listeners = new Set<() => void>()
  const request = vi.fn(async (_method: string, _params?: unknown) => null)
  const store = {
    lead: noLead,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) }, getSnapshot: () => snapshot,
    transport: { request }, selectRuntime: vi.fn(async () => {}),
    loadAccounts: vi.fn(async () => {}), agentCatalog: vi.fn(async () => []), acpRegistry: vi.fn(async () => ({ agents: [], fetchedAt: 1 })),
    healthFor: vi.fn(async () => snapshot.healthByRuntime.Two), optionsFor: vi.fn(async () => snapshot.healthByRuntime.Two.state === 'ready' ? [{ type: 'boolean', id: 'live', label: 'Live option', currentValue: true }] : []),
    loadDraftOptions: vi.fn(async () => {}), newSessionDefaultsFor: vi.fn(async () => snapshot.healthByRuntime.Two.state === 'ready' ? [{ type: 'boolean', id: 'draft', label: 'Draft option', currentValue: true }] : []), setNewSessionDefault: vi.fn(async () => []),
    runtimeResources: vi.fn(async () => []), describeInstalls: vi.fn(async () => null),
    // The agent page reads the saved account order and carry-on rule on entry.
    readCarryOnRules: vi.fn(async () => true),
  } as unknown as AppStore
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => { root.render(<StoreProvider store={store}>{settings ? <RuntimesSection focus="Two" onSignIn={() => {}} /> : <AgentControl />}</StoreProvider>) })
  return { request, ready: () => { snapshot = { ...snapshot, healthByRuntime: { Two: { state: 'ready' } } }; for (const listener of listeners) listener() }, dispose: () => { act(() => root.unmount()); container.remove() } }
}

it('warms the highlighted agent by pointer and keyboard, and when chosen', async () => {
  const { request, dispose } = await mount(false)
  try {
    act(() => document.querySelector<HTMLButtonElement>('button[title$=" — Which runtime starts this conversation"]')!.click())
    const two = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(row => row.textContent?.includes('Two'))!
    request.mockClear()
    act(() => two.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
    expect(request).toHaveBeenCalledWith('runtime/warm', { runtime: 'Two' })
    request.mockClear()
    act(() => two.focus())
    expect(request).toHaveBeenCalledWith('runtime/warm', { runtime: 'Two' })
    request.mockClear()
    act(() => two.click())
    expect(request).toHaveBeenCalledWith('runtime/warm', { runtime: 'Two' })
  } finally { dispose() }
})

it('warms an agent when its settings detail mounts', async () => {
  const { request, dispose } = await mount(true)
  try { expect(request).toHaveBeenCalledWith('runtime/warm', { runtime: 'Two' }) } finally { dispose() }
})
it('re-reads health and options when a warmed agent becomes ready', async () => {
  const { request, ready, dispose } = await mount(true)
  try {
    expect(document.body.textContent).not.toContain('Live option')
    await act(async () => ready())
    expect(document.body.textContent).toContain('Live option')
    expect(request.mock.calls.filter(call => call[0] === 'runtime/warm')).toHaveLength(1)
  } finally { dispose() }
})

it('re-reads New sessions controls when the settings warm-up reaches ready', async () => {
  const { ready, dispose } = await mount(true)
  try {
    expect(document.body.textContent).toContain('Set per conversation')
    await act(async () => ready())
    expect(document.body.textContent).toContain('Draft option')
    expect(document.body.textContent).not.toContain('Set per conversation')
  } finally { dispose() }
})

it('choosing a cheap idle agent loads its cached composer controls without a ready event', async () => {
  const store = new AppStore('ws://localhost:0/')
  const runtimes = [info('One'), info('Two')]
  const controls = [{ type: 'boolean', id: 'cached', label: 'Cached control', currentValue: true }]
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'runtime/health') return { state: 'idle' }
    if (method === 'runtime/account') return { accounts: [], signInMethods: [] }
    if (method === 'runtime/sessionDefaults') return controls
    return []
  }) as never)
  const transport = store.transport as unknown as { handlers: { onNotification(notification: unknown): void } }
  for (const info of runtimes) transport.handlers.onNotification({ method: 'runtime/added', params: { info } })
  transport.handlers.onNotification({ method: 'runtime/healthChanged', params: { runtime: runtimes[1]!.id, health: { state: 'idle' } } })
  await store.selectRuntime(runtimes[0]!.id)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<StoreProvider store={store}><AgentControl /></StoreProvider>))
    act(() => container.querySelector<HTMLButtonElement>('button[title$=" — Which runtime starts this conversation"]')!.click())
    const two = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(row => row.textContent?.includes('Two'))!
    request.mockClear()
    await act(async () => two.click())
    expect(store.getSnapshot().activeRuntime).toBe('Two')
    expect(store.getSnapshot().health?.state).toBe('idle')
    expect(store.getSnapshot().draftOptions).toEqual(controls)
    expect(request).toHaveBeenCalledWith('runtime/sessionDefaults', { runtime: 'Two', fresh: true })
  } finally { act(() => root.unmount()); container.remove(); store.transport.close() }
})

it.each(['the model menu', 'the runtime chooser'])('an idle agent the draft already shows is asked for its choices from %s', async (from) => {
  const store = new AppStore('ws://localhost:0/')
  const controls = [{ type: 'select', id: 'model', category: 'model', label: 'Model', currentValue: 'standard', choices: [{ value: 'standard', label: 'Standard' }] }]
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'runtime/health') return { state: 'idle' }
    if (method === 'runtime/account') return { accounts: [], signInMethods: [] }
    if (method === 'runtime/sessionDefaults') return controls
    return []
  }) as never)
  const transport = store.transport as unknown as { handlers: { onNotification(notification: unknown): void } }
  transport.handlers.onNotification({ method: 'runtime/added', params: { info: info('One') } })
  transport.handlers.onNotification({ method: 'runtime/healthChanged', params: { runtime: 'One', health: { state: 'idle' } } })
  // As after a launch: the draft shows the agent, and nothing has asked it anything.
  await store.selectRuntime(runtimeId('One'), { remember: false })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<StoreProvider store={store}><AgentControl /><ModelControl /></StoreProvider>))
    expect(request.mock.calls.map(([method]) => method)).not.toContain('runtime/sessionDefaults')
    const title = from === 'the model menu' ? 'button[title^="Model and reasoning"]' : 'button[title$=" — Which runtime starts this conversation"]'
    await act(async () => container.querySelector<HTMLButtonElement>(title)!.click())
    if (from === 'the runtime chooser') {
      const one = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(row => row.textContent?.includes('One'))!
      await act(async () => one.click())
    }
    expect(request).toHaveBeenCalledWith('runtime/sessionDefaults', { runtime: 'One', fresh: true })
    expect(store.getSnapshot().draftOptions).toEqual(controls)
  } finally { act(() => root.unmount()); container.remove(); store.transport.close() }
})

it.each(['the model menu', 'a stale default’s menu'])('a failed read can be tried again from %s, which says Reading only while it is', async (from) => {
  const store = new AppStore('ws://localhost:0/')
  const controls = [{ type: 'select', id: 'model', category: 'model', label: 'Model', currentValue: 'standard', choices: [{ value: 'standard', label: 'Standard' }] }]
  let fail = true
  let finish!: () => void
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'app/state/get') return from === 'the model menu' ? {}
      : { staleDraftDefaults: { One: [{ id: 'model', label: 'Model', category: 'model', value: 'old', valueLabel: 'Old', reason: 'This value is no longer offered.' }] } }
    if (method === 'runtime/health') return { state: 'ready' }
    if (method === 'runtime/account') return { accounts: [], signInMethods: [] }
    if (method === 'runtime/sessionDefaults') {
      if (fail) throw new Error('The session could not be opened.')
      await new Promise<void>(resolve => { finish = resolve })
      return controls
    }
    return []
  }) as never)
  const transport = store.transport as unknown as { handlers: { onNotification(notification: unknown): void } }
  transport.handlers.onNotification({ method: 'runtime/added', params: { info: info('One') } })
  transport.handlers.onNotification({ method: 'runtime/healthChanged', params: { runtime: 'One', health: { state: 'ready' } } })
  await store.loadPreferences()
  await store.selectRuntime(runtimeId('One'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const menu = () => document.querySelector('[role="menu"]')?.textContent ?? ''
  const item = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(row => row.textContent === label)
  try {
    await act(async () => root.render(<StoreProvider store={store}><ModelControl /></StoreProvider>))
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click())
    await act(async () => { await vi.waitFor(() => expect(store.getSnapshot().draftsBeingRead.size).toBe(0)) })
    expect(menu()).not.toContain('Reading')
    fail = false
    await act(async () => item(from === 'the model menu' ? 'Try again' : 'Read its settings')!.click())
    // The store tells the screen on the next frame, so the menu is waited for.
    if (from === 'the model menu') await act(async () => { await vi.waitFor(() => expect(menu()).toContain('Reading the models One offers…')) })
    await act(async () => finish())
    expect(store.getSnapshot().draftOptions).toEqual(controls)
  } finally { act(() => root.unmount()); container.remove(); store.transport.close() }
})
