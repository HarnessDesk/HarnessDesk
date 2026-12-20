import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { NO_PERMISSIONS, type PluginInstance } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { InstallPlugin } from './InstallPlugin'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* One snapshot, as the store keeps one: the dialog reads the installed plugins from it. */
const empty = emptySnapshot()

it('E7 install and confirm use shared Dialog slots with no title icon and footer actions', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box), close = vi.fn()
  const request = vi.fn(async (method: string) => method === 'plugin/inspect'
    ? { id: 'sample', name: 'Sample plugin', description: 'Synthetic permissions example.', permissions: ['Read workspace files'], alreadyInstalled: true, manifestDigest: 'a'.repeat(64) }
    : undefined)
  const store = { subscribe: () => () => {}, getSnapshot: () => empty, transport: { request }, loadPlugins: vi.fn(), notice: vi.fn() } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin onClose={close} /></StoreProvider>))
    const dialog = document.querySelector('[role="dialog"]')!
    const head = dialog.querySelector('[data-slot="dialog-head"]')!
    expect(head.querySelector(':scope > span > svg')).toBeNull()
    expect(dialog.querySelector('[data-slot="modal-dialog-body"]')).toBeTruthy()
    expect(head.textContent).toContain('Enter a plugin folder or package to review it before installing.')
    const footer = dialog.querySelector('[data-slot="dialog-footer"]')!
    expect([...footer.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Continue', 'Cancel'])
    const input = dialog.querySelector('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '/work/plugins/sample')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => [...footer.querySelectorAll('button')].find(button => button.textContent === 'Continue')!.click())
    expect(request).toHaveBeenCalledWith('plugin/inspect', { specifier: '/work/plugins/sample' })
    expect(dialog.textContent).toContain('Read workspace files')
    expect(dialog.textContent).toContain('will be replaced')
    expect([...footer.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Install and enable', 'Back'])
    await act(async () => [...footer.querySelectorAll('button')].find(button => button.textContent === 'Install and enable')!.click())
    expect(request).toHaveBeenCalledWith('plugin/install', { specifier: '/work/plugins/sample', manifestDigest: 'a'.repeat(64) })
    expect(close).toHaveBeenCalledOnce()
  } finally { await act(async () => root.unmount()); box.remove() }
})

it('updating from source reads the new manifest first and installs only what was shown', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box), close = vi.fn(), notice = vi.fn()
  const request = vi.fn(async (method: string) => method === 'plugin/inspect'
    ? { id: 'sample', name: 'Sample plugin', permissions: ['Read workspace files', 'Run commands'], alreadyInstalled: true, manifestDigest: 'b'.repeat(64) }
    : undefined)
  const store = { subscribe: () => () => {}, getSnapshot: () => empty, transport: { request }, loadPlugins: vi.fn(), notice } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="/work/plugins/sample" onClose={close} /></StoreProvider>))
    const dialog = document.querySelector('[role="dialog"]')!
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith('plugin/inspect', { specifier: '/work/plugins/sample' })
    expect(dialog.textContent).toContain('Update from source')
    expect(dialog.textContent).toContain('Run commands')
    const footer = dialog.querySelector('[data-slot="dialog-footer"]')!
    await act(async () => [...footer.querySelectorAll('button')].find(button => button.textContent === 'Install and enable')!.click())
    expect(request).toHaveBeenLastCalledWith('plugin/install', { specifier: '/work/plugins/sample', manifestDigest: 'b'.repeat(64) })
    expect(notice).toHaveBeenCalledWith('info', 'Sample plugin updated from /work/plugins/sample.')
    expect(close).toHaveBeenCalledOnce()
  } finally { await act(async () => root.unmount()); box.remove() }
})

it('an update that adds a screen marks the line New and says what the screen can reach', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  const request = vi.fn(async (method: string) => method === 'plugin/inspect'
    ? { id: 'video-studio', name: 'Video Studio', permissions: ['Read files in the open project', 'Show its own screen'], alreadyInstalled: true, manifestDigest: 'c'.repeat(64) }
    : undefined)
  const installed = {
    instanceId: 'video-studio', identity: { id: 'video-studio', name: 'Video Studio', source: { kind: 'local', path: '/work/plugins/video-studio' } },
    state: { type: 'active' }, revision: 1, injects: [], provides: [], contributions: [], enabled: true,
    permissions: { ...NO_PERMISSIONS, workspace: { read: true, write: false } },
  } as unknown as PluginInstance
  const snapshot = { ...emptySnapshot(), plugins: [installed] }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request }, loadPlugins: vi.fn(), notice: vi.fn() } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="/work/plugins/video-studio" onClose={vi.fn()} /></StoreProvider>))
    const rows = [...document.querySelectorAll('[role="dialog"] [data-slot="row-title"]')]
    const screen = rows.find(row => row.textContent?.includes('Show its own screen'))!
    const read = rows.find(row => row.textContent?.includes('Read files in the open project'))!
    expect(screen.textContent).toContain('New')
    expect(read.textContent).not.toContain('New')
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('A page of its own in the sidebar, with no network and no view of the desk.')
  } finally { await act(async () => root.unmount()); box.remove() }
})
