import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, type McpServer, type RuntimeCatalog, type RuntimeInfo, type RuntimePlugin } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { ExtensionsSection } from './Extensions'
import { DestinationPageScope } from '../panels/destination-page'

/**
 * An installed plugin the runtime will not run.
 *
 * Codex reports two facts about every plugin — installed, and enabled — and
 * this list drew only the first. So a plugin an administrator had turned off,
 * or one this account's plan does not include, sat among the working ones
 * reading "Installed", and the only way to find out was to watch an agent
 * fail to use it.
 *
 * There is nothing to press. None of the agents this app drives offers a verb
 * that turns one back on: Codex's plugin surface is install and uninstall, and
 * every reason it gives for a plugin being off is an administrator's or a
 * plan's. So the honest control is a word — which is also why the store method
 * beside it is called `setRuntimePluginInstalled`. It was
 * `setRuntimePluginEnabled`, and passing `false` to a thing called "enabled"
 * deleted the plugin from disk.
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

const plugin = (over: Partial<RuntimePlugin> & { id: string; name: string }): RuntimePlugin =>
  ({
    description: 'Does a thing.',
    marketplace: 'openai',
    installed: true,
    enabled: true,
    ...over,
  }) as RuntimePlugin

const runtime = {
  id: 'codex',
  name: 'codex',
  capabilities: { extensionStore: true, mcp: true },
  presentation: { name: 'Codex' },
} as unknown as RuntimeInfo

const mount = (plugins: readonly RuntimePlugin[], servers: readonly McpServer[] = [], active = true, loadCatalog?: AppStore['loadCatalog']) => {
  const catalog: RuntimeCatalog = { plugins, marketplaces: ['openai'], loadErrors: [], featured: [] }
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtime.id,
    runtimes: [runtime],
  } as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadCatalog: loadCatalog ?? vi.fn().mockResolvedValue(catalog),
    setRuntimePluginInstalled: vi.fn().mockResolvedValue(undefined),
    searchApps: vi.fn().mockResolvedValue({ apps: [] }),
    loadMcpServers: vi.fn().mockResolvedValue(servers),
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <DestinationPageScope owner="destination:settings" active={active}><ExtensionsSection /></DestinationPageScope>
      </StoreProvider>,
    )
  })
  return store
}

it('pluralises tool and resource counts independently for zero, one and many', async () => {
  mount([], [
    { name: 'One tool', tools: ['read'], resources: 0, auth: 'none' },
    { name: 'One resource', tools: [], resources: 1, auth: 'none' },
    { name: 'Many', tools: ['read', 'search'], resources: 3, auth: 'none' },
  ])
  const tab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent === 'MCP servers')!
  await act(async () => tab.click())
  const descriptions = [...container.querySelectorAll('[data-slot="row-desc"]')].map(node => node.textContent)
  expect(descriptions).toEqual(['1 tool · 0 resources', '0 tools · 1 resource', '2 tools · 3 resources'])
})

it('shows a lazy server as not started while retaining its cached tool count', async () => {
  mount([], [{ name: 'optional-cached', tools: ['read'], resources: 0, auth: 'none',
    status: { id: 'notStarted', label: 'Not started yet', description: 'Starts when first used.' },
  } as McpServer])
  const tab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent === 'MCP servers')!
  await act(async () => tab.click())
  expect(rowFor('optional-cached').textContent).toContain('Not started yet')
  expect(rowFor('optional-cached').textContent).toContain('Starts when first used.')
  expect(rowFor('optional-cached').textContent).toContain('1 tool')
  expect(rowFor('optional-cached').textContent).not.toContain('Ready')
})

/* One `Kit.Row`, by its own class. `[class*="row"]` matched both the list
   wrapper above it and the title span inside it — the first made an assertion
   about what a row does *not* say unable to fail, the second made one about
   what it does say unable to pass. */
const rowFor = (name: string): HTMLElement => {
  const found = [...container.querySelectorAll<HTMLElement>('div[class*="_row_"]')].find((one) =>
    one.querySelector('[class*="_rowTitle_"]')?.textContent?.includes(name),
  )
  expect(found, `a row for ${name}`).toBeTruthy()
  return found as HTMLElement
}

it('an installed plugin the runtime will not run says why, beside the one that works', async () => {
  mount([
    plugin({ id: 'good@openai', name: 'Working plugin' }),
    plugin({
      id: 'off@openai',
      name: 'Blocked plugin',
      enabled: false,
      disabledReason: 'turned off by an administrator',
    }),
  ])
  await act(async () => {})

  expect(rowFor('Blocked plugin').querySelector('[data-slot="chip"]')?.textContent).toBe('Off')
  expect(rowFor('Blocked plugin').querySelector('[data-slot="row-desc"]')?.textContent).toContain('Turned off by an administrator')
  /* The control. Both rows say "Installed" — that was the whole of what the
     list used to report — and only one of them is off. */
  expect(rowFor('Blocked plugin').textContent).toContain('Installed')
  expect(rowFor('Working plugin').textContent).toContain('Installed')
  expect(rowFor('Working plugin').textContent).not.toContain('administrator')
})

it('a plugin off for a reason the runtime will not name still reads as off', async () => {
  /* Codex answers `unknown` as readily as a real cause, and a sentence
     invented to fill the gap would be this app claiming to know something it
     does not. */
  mount([plugin({ id: 'off@openai', name: 'Blocked plugin', enabled: false })])
  await act(async () => {})
  expect(rowFor('Blocked plugin').textContent).toContain('Off')
})

it('removing an installed plugin is an uninstall, and the method says so', async () => {
  const store = mount([plugin({ id: 'good@openai', name: 'Working plugin' })])
  await act(async () => {})

  const button = [...rowFor('Working plugin').querySelectorAll('button')].find(
    (one) => one.textContent?.trim() === 'Installed',
  )
  act(() => (button as HTMLButtonElement).click())
  await act(async () => {})

  expect(store.setRuntimePluginInstalled).toHaveBeenCalledWith(
    'openai',
    'Working plugin',
    'good@openai',
    false,
  )
})

const catalogWith = (entry: RuntimePlugin): RuntimeCatalog => ({ plugins: [entry], marketplaces: ['openai'], loadErrors: [], featured: [] })

it('moves a plugin between available and installed using the refreshed catalogue', async () => {
  const available = plugin({ id: 'good@openai', name: 'Working plugin', installed: false })
  const installed = { ...available, installed: true }
  const store = mount([available])
  await act(async () => {})
  vi.mocked(store.loadCatalog).mockResolvedValueOnce(catalogWith(installed))
  await act(async () => [...rowFor(available.name).querySelectorAll('button')].find(node => node.textContent?.trim() === 'Install')!.click())
  expect(container.textContent).toContain('Installed · 1')
  expect(container.textContent).toContain('Available · 0')
  expect(rowFor(available.name).textContent).toContain('Installed')

  vi.mocked(store.loadCatalog).mockResolvedValueOnce(catalogWith(available))
  await act(async () => [...rowFor(available.name).querySelectorAll('button')].find(node => node.textContent?.trim() === 'Installed')!.click())
  expect(container.textContent).toContain('Installed · 0')
  expect(container.textContent).toContain('Available · 1')
  expect(store.setRuntimePluginInstalled).toHaveBeenNthCalledWith(1, 'openai', available.name, available.id, true)
  expect(store.setRuntimePluginInstalled).toHaveBeenNthCalledWith(2, 'openai', available.name, available.id, false)
})

it('keeps a long refusal whole in the wrapping description beside a compact status', async () => {
  const reason = 'Turned off by an administrator until the workspace owner grants permission to access the required resources.'
  mount([plugin({ id: 'off@openai', name: 'Blocked plugin', enabled: false, disabledReason: reason })])
  await act(async () => {})
  const row = rowFor('Blocked plugin')
  expect(row.querySelector('[data-slot="chip"]')?.textContent).toBe('Off')
  expect(row.querySelector('[data-slot="row-desc"]')?.textContent).toContain(reason)
  expect(row.querySelector('[data-slot="row-desc"]')?.getAttribute('data-wrap')).toBe('true')
})

it('does not reload a hidden page after its install finishes', async () => {
  const entry = plugin({ id: 'good@openai', name: 'Working plugin', installed: false })
  const store = mount([entry])
  await act(async () => {})
  let finish!: () => void
  vi.mocked(store.setRuntimePluginInstalled).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  act(() => [...rowFor(entry.name).querySelectorAll('button')].find(node => node.textContent?.trim() === 'Install')!.click())
  await act(async () => root.render(<StoreProvider store={store}><DestinationPageScope owner="destination:settings" active={false}><ExtensionsSection /></DestinationPageScope></StoreProvider>))
  await act(async () => finish())
  expect(store.loadCatalog).toHaveBeenCalledTimes(1)
})

it('discards a catalogue refresh that finishes after its page was hidden', async () => {
  const entry = plugin({ id: 'good@openai', name: 'Working plugin', installed: false })
  const store = mount([entry])
  await act(async () => {})
  let finish!: (catalog: RuntimeCatalog) => void
  vi.mocked(store.loadCatalog).mockImplementationOnce(() => new Promise<RuntimeCatalog>(resolve => { finish = resolve }))
  act(() => [...rowFor(entry.name).querySelectorAll('button')].find(node => node.textContent?.trim() === 'Install')!.click())
  await act(async () => {})
  await act(async () => root.render(<StoreProvider store={store}><DestinationPageScope owner="destination:settings" active={false}><ExtensionsSection /></DestinationPageScope></StoreProvider>))
  await act(async () => finish(catalogWith({ ...entry, installed: true })))
  expect(container.textContent).toContain('Installed · 0')
  expect(container.textContent).toContain('Available · 1')
})


const button = (label: string): HTMLButtonElement =>
  [...container.querySelectorAll('button')].find(node => node.textContent?.trim() === label)!

it('reports an initial catalogue failure without claiming the runtime has no plugins, and retries', async () => {
  const entry = plugin({ id: 'good@openai', name: 'Working plugin', installed: false })
  const read = vi.fn().mockRejectedValueOnce(new Error('Runtime unavailable')).mockResolvedValueOnce(catalogWith(entry))
  mount([], [], true, read)
  await act(async () => {})
  expect(container.textContent).toContain('Could not load plugins')
  expect(container.textContent).toContain('Runtime unavailable')
  expect(container.textContent).not.toContain('Loading…')
  expect(container.textContent).not.toContain('Nothing installed yet')
  expect(container.textContent).not.toContain('Nothing more to add')
  await act(async () => button('Retry').click())
  expect(container.textContent).not.toContain('Could not load plugins')
  expect(rowFor(entry.name).textContent).toContain('Install')
})

it.each([false, true])('retains known plugins when the catalogue read after installed=%s fails, then recovers', async installed => {
  const entry = plugin({ id: 'good@openai', name: 'Working plugin', installed })
  const store = mount([entry])
  await act(async () => {})
  vi.mocked(store.loadCatalog).mockRejectedValueOnce(new Error('Runtime unavailable'))
  await act(async () => button(installed ? 'Installed' : 'Install').click())
  expect(container.textContent).toContain('Could not load plugins')
  expect(container.textContent).toContain('Showing the last loaded catalogue')
  expect(rowFor(entry.name).textContent).toContain(installed ? 'Installed' : 'Install')
  expect(container.textContent).toContain(`Installed · ${installed ? 1 : 0}`)
  vi.mocked(store.loadCatalog).mockResolvedValueOnce(catalogWith({ ...entry, installed: !installed }))
  await act(async () => button('Retry').click())
  expect(container.textContent).not.toContain('Could not load plugins')
  expect(rowFor(entry.name).textContent).toContain(installed ? 'Install' : 'Installed')
  expect(container.textContent).toContain(`Installed · ${installed ? 0 : 1}`)
})

it('discards an obsolete catalogue failure after the page reopens and a newer read succeeds', async () => {
  const entry = plugin({ id: 'good@openai', name: 'Working plugin', installed: false })
  const store = mount([entry])
  await act(async () => {})
  let refuse!: (error: Error) => void
  vi.mocked(store.loadCatalog).mockImplementationOnce(() => new Promise<RuntimeCatalog>((_resolve, reject) => { refuse = reject }))
  act(() => button('Install').click())
  await act(async () => {})
  const render = (active: boolean) => root.render(<StoreProvider store={store}><DestinationPageScope owner="destination:settings" active={active}><ExtensionsSection /></DestinationPageScope></StoreProvider>)
  await act(async () => render(false))
  vi.mocked(store.loadCatalog).mockResolvedValueOnce(catalogWith({ ...entry, installed: true }))
  await act(async () => render(true))
  await act(async () => refuse(new Error('Obsolete failure')))
  expect(container.textContent).not.toContain('Obsolete failure')
  expect(container.textContent).not.toContain('Could not load plugins')
  expect(container.textContent).toContain('Installed · 1')
})


it.each(['runtime', 'workspace'])('discards a rejected catalogue read after its %s changes', async changed => {
  const entry = plugin({ id: 'good@openai', name: 'Working plugin', installed: false })
  const store = mount([entry])
  await act(async () => {})
  let refuse!: (error: Error) => void
  vi.mocked(store.loadCatalog).mockImplementationOnce(() => new Promise<RuntimeCatalog>((_resolve, reject) => { refuse = reject }))
  act(() => button('Install').click())
  await act(async () => {})
  const previous = store.getSnapshot()
  const next = changed === 'runtime'
    ? { ...previous, activeRuntime: runtimeId('fixture-runtime'), runtimes: [{ ...runtime, id: runtimeId('fixture-runtime') }] } as AppSnapshot
    : { ...previous, workspace: { path: '/work/other', name: 'Other', lastOpenedAt: 1 } } as AppSnapshot
  vi.spyOn(store, 'getSnapshot').mockReturnValue(next)
  const current = plugin({ id: 'current@test', name: 'Current plugin', installed: true })
  vi.mocked(store.loadCatalog).mockResolvedValueOnce(catalogWith(current))
  await act(async () => root.render(<StoreProvider store={store}><DestinationPageScope owner="destination:settings" active><ExtensionsSection /></DestinationPageScope></StoreProvider>))
  expect(store.loadCatalog).toHaveBeenCalledTimes(3)
  await act(async () => refuse(new Error('Obsolete failure')))
  expect(container.textContent).not.toContain('Obsolete failure')
  expect(container.textContent).not.toContain('Could not load plugins')
  expect(container.textContent).not.toContain(entry.name)
  expect(container.textContent).toContain(current.name)
})

it('does not refresh a new workspace after an old workspace install finishes', async () => {
  const entry = plugin({ id: 'good@openai', name: 'Working plugin', installed: false })
  const store = mount([entry])
  await act(async () => {})
  let finish!: () => void
  vi.mocked(store.setRuntimePluginInstalled).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  act(() => button('Install').click())
  vi.spyOn(store, 'getSnapshot').mockReturnValue({ ...store.getSnapshot(), workspace: { path: '/work/other', name: 'Other', lastOpenedAt: 1 } } as AppSnapshot)
  vi.mocked(store.loadCatalog).mockResolvedValueOnce(catalogWith(plugin({ id: 'current@test', name: 'Current plugin' })))
  await act(async () => root.render(<StoreProvider store={store}><DestinationPageScope owner="destination:settings" active><ExtensionsSection /></DestinationPageScope></StoreProvider>))
  await act(async () => finish())
  expect(store.loadCatalog).toHaveBeenCalledTimes(2)
  expect(container.textContent).toContain('Current plugin')
})


it('keeps a failed plugin read and its retry on Plugins while independent tabs remain usable', async () => {
  const entry = plugin({ id: 'good@openai', name: 'Working plugin', installed: false })
  const store = mount([entry])
  await act(async () => {})
  vi.mocked(store.loadCatalog).mockRejectedValueOnce(new Error('Plugin catalogue unavailable'))
  await act(async () => button('Install').click())
  expect(container.textContent).toContain('Plugin catalogue unavailable')
  expect(button('Retry')).toBeTruthy()
  const selectTab = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(node => node.textContent === label)!.click()
  for (const label of ['Apps', 'MCP servers']) {
    await act(async () => selectTab(label))
    expect(container.textContent).not.toContain('Could not load plugins')
    expect(container.textContent).not.toContain('Plugin catalogue unavailable')
    expect(button('Retry')).toBeUndefined()
  }
  expect(store.loadCatalog).toHaveBeenCalledTimes(2)
  await act(async () => selectTab('Plugins'))
  expect(container.textContent).toContain('Plugin catalogue unavailable')
  expect(button('Retry')).toBeTruthy()
  vi.mocked(store.loadCatalog).mockResolvedValueOnce(catalogWith({ ...entry, installed: true }))
  await act(async () => button('Retry').click())
  expect(container.textContent).not.toContain('Plugin catalogue unavailable')
  expect(container.textContent).toContain('Installed · 1')
  expect(store.loadCatalog).toHaveBeenCalledTimes(3)
})
