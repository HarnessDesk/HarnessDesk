import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { NO_PERMISSIONS, type PluginInstance, type ProjectPlugins, type RuntimeInfo } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { AppStore, emptySnapshot, type AppSnapshot } from '../state/store'
import { PluginsTestPage } from '../test/plugins-test-page'
import { InstallPlugin } from './InstallPlugin'

/**
 * This project, on Customize › Plugins: the plugins the open project's
 * `.harnessdesk/plugins.json` names, each with the state the host stood it
 * in and the reason when it is not ready; Install on a row the project says
 * where to get, which opens the consent dialog held to the project; and the
 * store that reads it and writes a pin.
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

const notes = {
  instanceId: 'notes#1',
  identity: { id: 'notes', name: 'Notes', version: '1.4.0', source: { kind: 'local', path: '/work/acme-app/tools/notes' } },
  state: { type: 'active' },
  revision: 1,
  permissions: NO_PERMISSIONS,
  injects: [],
  provides: [],
  contributions: [],
  enabled: true,
} as unknown as PluginInstance

const PROJECT: ProjectPlugins = {
  root: '/work/acme-app',
  exists: true,
  plugins: [
    { id: 'notes', version: '^2.0.0', from: './tools/notes', state: 'outOfRange', reason: '1.4.0 is installed; this project accepts ^2.0.0', installedVersion: '1.4.0', install: '/work/acme-app/tools/notes' },
    { id: 'store-listing', from: '@acme/store-listing', state: 'missing', reason: 'it is not installed', install: '@acme/store-listing' },
    { id: 'nowhere', state: 'missing', reason: 'it is not installed, and the project names nowhere to install it from' },
    { id: 'shipper', state: 'refused', reason: 'settings.track must be one of "beta", "stable"' },
  ],
}

const mount = (projectPlugins: ProjectPlugins | null, request = vi.fn(async () => undefined)) => {
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtime.id,
    runtimes: [runtime],
    plugins: [notes],
    projectPlugins,
    contributions: [],
  }
  const loadProjectPlugins = vi.fn(async () => {})
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    listCapabilities: async () => [],
    loadProjectPlugins,
    checkPluginUpdates: async () => {},
    readPluginIndex: async () => {},
    transport: { request },
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <PluginsTestPage />
      </StoreProvider>,
    )
  })
  return { loadProjectPlugins, request }
}

const projectRow = (id: string) => container.querySelector<HTMLElement>(`[data-project-plugin="${id}"]`)

it('lists what the project names, with the state and the reason, and asks the host when the page opens', () => {
  const { loadProjectPlugins } = mount(PROJECT)
  expect(loadProjectPlugins).toHaveBeenCalled()
  expect(container.querySelector('[data-plugin-section="project"]')?.textContent).toContain('.harnessdesk/plugins.json')

  expect(projectRow('notes')?.textContent).toContain('Notes')
  expect(projectRow('notes')?.textContent).toContain('Other version')
  expect(projectRow('notes')?.textContent).toContain('1.4.0 is installed; this project accepts ^2.0.0.')

  expect(projectRow('store-listing')?.textContent).toContain('Not installed')
  expect(projectRow('store-listing')?.textContent, 'the chip and the button say it; the reason is not repeated').not.toContain('It is not installed.')
  expect(projectRow('nowhere')?.textContent).toContain('It is not installed, and the project names nowhere to install it from.')
  expect(projectRow('nowhere')?.querySelector('button'), 'nowhere to install from, nothing to press').toBeNull()

  expect(projectRow('shipper')?.textContent).toContain('Refused')
  expect(projectRow('shipper')?.textContent).toContain('settings.track must be one of "beta", "stable".')
})

it.each([
  ['Install and enable', undefined],
  ['Update and enable', { from: { version: '1.3.0' }, changes: [] }],
] as const)('a project install refusal explains why "%s" is not offered, and can be tried again', async (action, update) => {
  const request = vi.fn(async (method: string) => method === 'plugin/inspect'
    ? { id: 'notes', name: 'Notes', version: '1.4.0', permissions: ['Read workspace files'], alreadyInstalled: true, manifestDigest: 'a'.repeat(64),
        update, refused: 'This package is notes 1.4.0, and this project accepts ^2.0.0. Nothing was installed.' }
    : undefined)
  mount(PROJECT, request as never)
  await act(async () => projectRow('notes')!.querySelector('button')!.click())
  expect(request).toHaveBeenCalledWith('plugin/inspect', { specifier: '/work/acme-app/tools/notes', projectPlugin: 'notes' })
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('Install for this project')
  expect(dialog.textContent).toContain('This package is notes 1.4.0, and this project accepts ^2.0.0.')
  const buttons = [...dialog.querySelectorAll('button')]
  expect(buttons.some((button) => button.textContent === action)).toBe(false)
  await act(async () => buttons.find((button) => button.textContent === 'Try again')!.click())
  expect(request.mock.calls.filter(([method]) => method === 'plugin/inspect')).toHaveLength(2)
})

it('a project that names nothing, or no project, draws no section', () => {
  mount({ root: '/work/acme-app', exists: false, plugins: [] })
  expect(container.querySelector('[data-plugin-section="project"]')).toBeNull()
  act(() => root.unmount())
  root = createRoot(container)
  mount(null)
  expect(container.querySelector('[data-plugin-section="project"]')).toBeNull()
})

it('a project file that does not read says so as one row', () => {
  mount({ root: '/work/acme-app', exists: true, problem: '.harnessdesk/plugins.json is not valid JSON', plugins: [] })
  const section = container.querySelector('[data-plugin-section="project"]')
  expect(section?.textContent).toContain('The file does not read')
  expect(section?.textContent).toContain('.harnessdesk/plugins.json is not valid JSON.')
})

it('an Install the project started is installed for that row’s plugin', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const inner = createRoot(box)
  const request = vi.fn(async (method: string) => method === 'plugin/inspect'
    ? { id: 'notes', name: 'Notes', version: '2.0.1', permissions: [], alreadyInstalled: false, manifestDigest: 'b'.repeat(64) }
    : undefined)
  const notice = vi.fn()
  const empty = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => empty, transport: { request }, loadPlugins: vi.fn(), notice } as unknown as AppStore
  try {
    await act(async () => inner.render(<StoreProvider store={store}><InstallPlugin source="/work/acme-app/tools/notes" projectPlugin="notes" onClose={() => {}} /></StoreProvider>))
    const footer = document.querySelector('[data-slot="dialog-footer"]')!
    await act(async () => [...footer.querySelectorAll('button')].find((button) => button.textContent === 'Install and enable')!.click())
    expect(request).toHaveBeenCalledWith('plugin/install', { specifier: '/work/acme-app/tools/notes', manifestDigest: 'b'.repeat(64), projectPlugin: 'notes' })
    expect(notice).toHaveBeenCalledWith('info', 'Notes installed for this project.')
  } finally { await act(async () => inner.unmount()); box.remove() }
})

it('the store reads the project with the plugins, and a pin answers with the project as it then stands', async () => {
  const store = new AppStore('ws://localhost:0/')
  const pinned: ProjectPlugins = { ...PROJECT, plugins: [{ id: 'notes', version: '^1.4.0', digest: `sha256:${'c'.repeat(64)}`, state: 'ready', installedVersion: '1.4.0' }] }
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'plugin/list') return [notes]
    if (method === 'plugin/project/read') return PROJECT
    if (method === 'plugin/project/pin') return pinned
    return null
  }) as never)
  await store.loadPlugins()
  expect(store.getSnapshot().projectPlugins).toEqual(PROJECT)
  await store.pinPluginToProject('notes')
  expect(request).toHaveBeenCalledWith('plugin/project/pin', { pluginId: 'notes' })
  expect(store.getSnapshot().projectPlugins).toEqual(pinned)
})
