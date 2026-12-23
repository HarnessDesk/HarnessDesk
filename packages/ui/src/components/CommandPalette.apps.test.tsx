import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NO_PERMISSIONS, type PluginInstance } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { CommandPalette } from './CommandPalette'

/** ⌘K finds a plugin's own screen by "Open" and its name, hidden from the sidebar or not. */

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

const studio = {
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
} as unknown as PluginInstance

it('opens a hidden app by its name', async () => {
  const snapshot = { ...emptySnapshot(), status: 'open', runtimes: [], history: [], plugins: [studio], hiddenApps: ['video-studio'] } as AppSnapshot
  const openDestination = vi.fn()
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadAgents: async () => {},
    transport: { request: vi.fn(async () => ({ data: [], nextCursor: null })) },
    openDestination,
  } as unknown as AppStore
  const host = { close: () => {}, chooseFolder: () => {}, openSettings: () => {}, openUsage: () => {}, openAgents: () => {}, openFrontDoor: () => {} }
  await act(async () => { root.render(<StoreProvider store={store}><CommandPalette host={host} /></StoreProvider>) })
  const field = document.body.querySelector<HTMLInputElement>('[aria-label="Command palette"] input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, 'video studio')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {})
  const option = [...document.body.querySelectorAll<HTMLElement>('[aria-label="Command palette"] [role="option"]')].find(one => one.textContent?.includes('Open Video Studio'))
  expect(option).toBeTruthy()
  act(() => option!.click())
  expect(openDestination).toHaveBeenCalledWith({ kind: 'app', id: 'video-studio' })
})
