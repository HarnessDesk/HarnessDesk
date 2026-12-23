import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { PluginInstance, ProposedApiState, RuntimeInfo } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { AppStore, emptySnapshot, type AppSnapshot } from '../state/store'
import { PluginsTestPage } from '../test/plugins-test-page'

/**
 * Allow proposed APIs, on Customize › Plugins: the switch a released build
 * offers, the sentence it says about what turning it on means, and a build
 * run from source, where it is always on and says so instead.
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

const runtime = {
  id: 'fixture',
  name: 'fixture',
  capabilities: { pluginTools: true },
  presentation: { name: 'Fixture agent' },
} as unknown as RuntimeInfo

const refused = {
  instanceId: 'probing#1',
  identity: { id: 'probing', name: 'Probing plugin', source: { kind: 'local', path: '/plugins/probing' } },
  state: { type: 'failed', message: 'Probing plugin uses proposed APIs (jobs), which this build runs only with Allow proposed APIs turned on in Customize › Plugins.' },
  revision: 1,
  permissions: {},
  injects: [],
  provides: [],
  contributions: [],
  enabled: true,
} as unknown as PluginInstance

const mount = (proposedApi: ProposedApiState | null, setProposedApi = vi.fn()) => {
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtime.id,
    runtimes: [runtime],
    plugins: [refused],
    proposedApi,
    contributions: [],
  }
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    listCapabilities: async () => [],
    loadProjectPlugins: async () => {},
    checkPluginUpdates: async () => {},
    readPluginIndex: async () => {},
    setProposedApi,
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <PluginsTestPage />
      </StoreProvider>,
    )
  })
  return setProposedApi
}

const row = () => [...container.querySelectorAll('[data-slot="row"]')].find((one) => one.textContent?.includes('Allow proposed APIs'))
const toggle = () => container.querySelector<HTMLElement>('[aria-label="Allow proposed APIs"]')

it('a released build offers the switch, with what turning it on means', () => {
  const set = mount({ packaged: true, saved: false, allowed: false })
  expect(row()?.textContent).toContain('Plugins that ask for them may use APIs that can change or be removed in any update.')
  expect(toggle()?.getAttribute('aria-checked')).toBe('false')
  expect(toggle()?.hasAttribute('data-disabled')).toBe(false)
  expect(container.textContent, 'the plugin it refused is listed as failed').toContain('Failed')

  act(() => toggle()!.click())
  expect(set).toHaveBeenCalledWith(true)
})

it('a build run from source shows it on, and offers nothing to change', () => {
  const set = mount({ packaged: false, saved: false, allowed: true })
  expect(row()?.textContent).toContain('Always on in a build run from source.')
  expect(toggle()?.getAttribute('aria-checked')).toBe('true')
  expect(toggle()?.hasAttribute('data-disabled')).toBe(true)
  act(() => toggle()!.click())
  expect(set).not.toHaveBeenCalled()
})

it('a host that has not answered shows no switch', () => {
  mount(null)
  expect(row()).toBeUndefined()
})

it('the store reads the switch with the plugins, and a change answers with the new state', async () => {
  const store = new AppStore('ws://localhost:0/')
  let saved = false
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { allowed?: boolean }) => {
    if (method === 'plugin/list') return []
    if (method === 'plugin/proposedApi/set') saved = params.allowed === true
    return { packaged: true, saved, allowed: saved }
  }) as never)
  await store.loadPlugins()
  expect(store.getSnapshot().proposedApi).toEqual({ packaged: true, saved: false, allowed: false })
  await store.setProposedApi(true)
  expect(request).toHaveBeenCalledWith('plugin/proposedApi/set', { allowed: true })
  expect(store.getSnapshot().proposedApi).toEqual({ packaged: true, saved: true, allowed: true })
})
