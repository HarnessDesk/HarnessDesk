import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { NO_PERMISSIONS, type PluginInstance, type PluginState, type RuntimeInfo } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { PluginsTestPage } from '../test/plugins-test-page'
import { lastStopTime } from './PluginsSection'

/**
 * A plugin the desk stopped for a limit — its memory, or no longer answering —
 * is started again on its own a moment later. Its page is where the person
 * reads why, after the fact.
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

const runtime = { id: 'codex', name: 'codex', capabilities: { pluginTools: true }, presentation: { name: 'Codex' } } as unknown as RuntimeInfo
const at = new Date(2026, 11, 20, 14, 31).getTime()
const reason = 'Clip Maker used 1.2 GB of memory, more than its limit of 1 GB, so HarnessDesk stopped it.'

const plugin = (state: PluginState): PluginInstance =>
  ({
    instanceId: 'clips#installed',
    identity: { id: 'clips', name: 'Clip Maker', source: { kind: 'local', path: '/plugins/clips' } },
    state,
    revision: 1,
    permissions: NO_PERMISSIONS,
    injects: [],
    provides: [],
    contributions: [],
    enabled: true,
    lastStop: { at, cause: 'memory', reason },
  }) as unknown as PluginInstance

const openPage = (plugins: PluginInstance[]) => {
  const snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', activeRuntime: runtime.id, runtimes: [runtime], plugins, contributions: [] }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, listCapabilities: async () => [], checkPluginUpdates: async () => {}, readPluginIndex: async () => {} } as unknown as AppStore
  act(() => { root.render(<StoreProvider store={store}><PluginsTestPage /></StoreProvider>) })
  const row = [...container.querySelectorAll('button[class*="_rowButton_"]')].find((button) => button.textContent?.includes('Clip Maker'))
  expect(row, 'the plugin is on the list').toBeTruthy()
  act(() => (row as HTMLButtonElement).click())
  expect(container.textContent).toContain('Access')
}

it('a plugin the desk stopped for a limit and started again says why on its page', () => {
  openPage([plugin({ type: 'active' })])
  expect(container.textContent).toContain('Last stopped')
  expect(container.textContent).toContain(reason)
  expect(container.textContent).toContain(`${lastStopTime(at)}, then started again`)
})

it('one that waits for the person says it once, in its failure', () => {
  openPage([plugin({ type: 'failed', message: `${reason} It happened again after it was restarted, so it waits for you. Turn it off and on again to retry.` })])
  expect(container.textContent).toContain('Why it did not load')
  expect(container.textContent).not.toContain('Last stopped')
})

it('the time reads as a date and a time', () => {
  expect(lastStopTime(at, 'en-US')).toBe('Dec 20, 2:31 PM')
})
