import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { PluginReloadState, RuntimeInfo } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { AppStore, emptySnapshot, type AppSnapshot } from '../state/store'
import { PluginsTestPage } from '../test/plugins-test-page'

/**
 * Reload from the command line, on Customize › Plugins: the switch a released
 * build offers beside Allow proposed APIs, what it says turning it on means,
 * and a build run from source, where it is always on and says so instead.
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

const mount = (pluginReload: PluginReloadState | null, setPluginReload = vi.fn()) => {
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtime.id,
    runtimes: [runtime],
    plugins: [],
    proposedApi: null,
    pluginReload,
    contributions: [],
  }
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    listCapabilities: async () => [],
    checkPluginUpdates: async () => {},
    readPluginIndex: async () => {},
    setPluginReload,
    loadProjectPlugins: async () => {},
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <PluginsTestPage />
      </StoreProvider>,
    )
  })
  return setPluginReload
}

const row = () => [...container.querySelectorAll('[data-slot="row"]')].find((one) => one.textContent?.includes('Reload from the command line'))
const toggle = () => container.querySelector<HTMLElement>('[aria-label="Reload from the command line"]')

it('a released build offers the switch, off, with what turning it on means', () => {
  const set = mount({ packaged: true, saved: false, allowed: false })
  expect(row()?.textContent).toContain('Each save of a plugin you installed from a folder loads when harnessdesk plugin dev asks. A changed manifest still asks you first.')
  expect(container.querySelector('[data-plugin-section="developer"]'), 'in the Developer section, even with no proposed API switch').not.toBeNull()
  expect(toggle()?.getAttribute('aria-checked')).toBe('false')
  expect(toggle()?.hasAttribute('data-disabled')).toBe(false)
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

it('a host that has not answered shows no switch and no Developer section', () => {
  mount(null)
  expect(row()).toBeUndefined()
  expect(container.querySelector('[data-plugin-section="developer"]')).toBeNull()
})

it('the store reads the switch with the plugins, and a change answers with the new state', async () => {
  const store = new AppStore('ws://localhost:0/')
  let saved = false
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { allowed?: boolean }) => {
    if (method === 'plugin/list') return []
    if (method === 'plugin/reload/allow') saved = params.allowed === true
    return { packaged: true, saved, allowed: saved }
  }) as never)
  await store.loadPlugins()
  expect(store.getSnapshot().pluginReload).toEqual({ packaged: true, saved: false, allowed: false })
  await store.setPluginReload(true)
  expect(request).toHaveBeenCalledWith('plugin/reload/allow', { allowed: true })
  expect(store.getSnapshot().pluginReload).toEqual({ packaged: true, saved: true, allowed: true })
})
