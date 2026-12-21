import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

import { NO_PERMISSIONS, pluginInstanceId, type HostMethodName, type PluginInstance } from '@harnessdesk/protocol'

import { Toaster } from '../design'
import { rejectionFor } from '../lib/transport'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { PluginsTestPage } from '../test/plugins-test-page'
import { Notices } from './Notices'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('shows the save result and refreshes the plugin when applying settings fails', async () => {
  const message = 'The settings were saved. The plugin could not apply them. Clip Maker exited (code 3). Change the settings, or turn the plugin off.'
  const plugin: PluginInstance = {
    instanceId: pluginInstanceId('clips#installed'), identity: { id: 'clips', name: 'Clip Maker', source: { kind: 'local', path: '/plugins/clips' } },
    permissions: NO_PERMISSIONS, enabled: true, state: { type: 'active' }, revision: 1,
    injects: [], provides: [], contributions: [],
    config: { previews: false },
    configSchema: { type: 'object', properties: { previews: { type: 'boolean', title: 'Make previews' } } },
  }
  const store = new AppStore('ws://localhost:0/')
  let reported = plugin
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'plugin/list') return [reported]
    if (method === 'plugin/configure') {
      reported = { ...plugin, config: { previews: true }, state: { type: 'failed', message: 'Clip Maker exited (code 3).' } }
      throw rejectionFor({ code: 'internal', message })
    }
    return null
  }) as never)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  vi.useFakeTimers()
  try {
    await store.loadPlugins()
    await act(async () => root.render(<StoreProvider store={store}>
      <PluginsTestPage id={plugin.instanceId} />
      <Notices />
      <Toaster />
    </StoreProvider>))
    const setting = container.querySelector<HTMLButtonElement>('[aria-label="Make previews"]')
    const apply = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Apply and reload')
    expect(setting).not.toBeNull()
    expect(apply?.disabled).toBe(true)
    act(() => setting!.click())
    await act(async () => apply!.click())
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })

    expect(request).toHaveBeenCalledWith('plugin/configure', { pluginId: 'clips', config: { previews: true } })
    expect(container.querySelector('[data-sonner-toast] [data-title]')?.textContent).toBe(message)
    expect(container.textContent).toContain('Why it did not load')
    expect(apply?.disabled).toBe(true)
  } finally {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
  }
})
