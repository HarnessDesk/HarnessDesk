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

it('a source somebody else filled in is read only when the person goes on', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  const request = vi.fn(async () => ({ id: 'sample', name: 'Sample plugin', permissions: ['Read workspace files'], alreadyInstalled: false, manifestDigest: 'a'.repeat(64) }))
  const store = { subscribe: () => () => {}, getSnapshot: () => empty, transport: { request }, loadPlugins: vi.fn(), notice: vi.fn() } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin suggested="@acme/word-count" reason="An assistant asked." onClose={vi.fn()} /></StoreProvider>))
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.querySelector('[data-slot="dialog-head"]')!.textContent).toContain('Install a plugin')
    expect(dialog.textContent).toContain('An assistant asked.')
    expect(dialog.querySelector('input')!.value).toBe('@acme/word-count')
    expect(request).not.toHaveBeenCalled()
    await act(async () => [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Continue')!.click())
    expect(request).toHaveBeenCalledWith('plugin/inspect', { specifier: '@acme/word-count' })
  } finally { await act(async () => root.unmount()); box.remove() }
})

it('updating from source reads the new manifest first and installs only what was shown', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box), close = vi.fn(), notice = vi.fn()
  const request = vi.fn(async (method: string) => method === 'plugin/inspect'
    ? { id: 'sample', name: 'Sample plugin', permissions: ['Read workspace files', 'Run commands'], alreadyInstalled: true, manifestDigest: 'b'.repeat(64), review: 'the-one-shown' }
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
    expect(request).toHaveBeenLastCalledWith('plugin/install', { specifier: '/work/plugins/sample', manifestDigest: 'b'.repeat(64), review: 'the-one-shown' })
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

it('an update shows only what it changes in the grants, grouped, with the guide for a major plugin API step', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box), close = vi.fn(), notice = vi.fn(), checkPluginUpdates = vi.fn()
  const open = vi.spyOn(window, 'open').mockImplementation(() => null)
  const request = vi.fn(async (method: string) => method === 'plugin/inspect'
    ? {
        id: 'word-count', name: 'Word count', version: '0.4.0',
        // The whole manifest still says it reads the project; the review does not say so again.
        permissions: ['Read files in the open project', 'Reach api.example.com'],
        alreadyInstalled: true, manifestDigest: 'e'.repeat(64), packageDigest: `sha256:${'f'.repeat(64)}`,
        update: {
          from: { version: '0.3.1' },
          changes: [
            { area: 'permission', change: 'added', line: 'Reach api.example.com' },
            { area: 'action', change: 'changed', line: 'Post the count to the pull request', was: 'Post the count as a comment', note: 'It can no longer be undone' },
            { area: 'proposal', change: 'removed', line: 'Uses the proposed API jobs' },
            { area: 'requirement', change: 'added', line: 'Needs pandoc on this computer' },
          ],
          apiStep: { from: 1, to: 2, guide: 'https://example.com/docs/plugin-api/upgrades/2.0.0.md' },
        },
      }
    : undefined)
  const store = { subscribe: () => () => {}, getSnapshot: () => empty, transport: { request }, loadPlugins: vi.fn(), notice, checkPluginUpdates } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="@acme/word-count@0.4.0" purpose="update" onClose={close} /></StoreProvider>))
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.querySelector('[data-slot="dialog-head"]')!.textContent).toContain('Update Word count')
    expect(dialog.textContent).toContain('v0.3.1 → v0.4.0')
    expect(dialog.textContent).not.toContain('Read files in the open project')
    const areas = [...dialog.querySelectorAll('[data-update-area]')].map(area => area.getAttribute('data-update-area'))
    expect(areas).toEqual(['permission', 'action', 'proposal', 'requirement'])
    const titles = [...dialog.querySelectorAll('[data-slot="row-title"]')].map(row => row.textContent)
    expect(titles).toEqual(expect.arrayContaining([
      'What it may do', 'Reach api.example.comNew',
      'Steps that wait for you', 'Post the count to the pull requestChanged',
      'Proposed APIs', 'Uses the proposed API jobsRemoved',
      'What it needs', 'Needs pandoc on this computerNew',
    ]))
    expect(dialog.textContent).toContain('It can no longer be undone. Before: Post the count as a comment')
    expect(dialog.textContent).toContain('Made for plugin API 2, a major step from 1.')
    await act(async () => [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Read the upgrade guide')!.click())
    expect(open).toHaveBeenCalledWith('https://example.com/docs/plugin-api/upgrades/2.0.0.md', '_blank', 'noopener,noreferrer')

    const footer = dialog.querySelector('[data-slot="dialog-footer"]')!
    expect([...footer.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Update and enable', 'Cancel'])
    await act(async () => [...footer.querySelectorAll('button')].find(button => button.textContent === 'Update and enable')!.click())
    // Held to the package shown, so a `latest` that moves on meanwhile is refused.
    expect(request).toHaveBeenLastCalledWith('plugin/install', {
      specifier: '@acme/word-count@0.4.0', manifestDigest: 'e'.repeat(64), packageDigest: `sha256:${'f'.repeat(64)}`,
    })
    expect(notice).toHaveBeenCalledWith('info', 'Word count updated to v0.4.0.')
    expect(checkPluginUpdates).toHaveBeenCalledWith('word-count')
    expect(close).toHaveBeenCalledOnce()
  } finally { open.mockRestore(); await act(async () => root.unmount()); box.remove() }
})

it('an update that changes no grant says so, rather than showing the manifest again', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  const request = vi.fn(async (method: string) => method === 'plugin/inspect'
    ? { id: 'word-count', name: 'Word count', version: '0.3.2', permissions: ['Read files in the open project'], alreadyInstalled: true, manifestDigest: 'f'.repeat(64), update: { from: { version: '0.3.1' }, changes: [] } }
    : undefined)
  const store = { subscribe: () => () => {}, getSnapshot: () => empty, transport: { request }, loadPlugins: vi.fn(), notice: vi.fn() } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="@acme/word-count@0.3.2" purpose="update" onClose={vi.fn()} /></StoreProvider>))
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('This version asks for nothing new, and gives up nothing it had.')
    expect(dialog.textContent).not.toContain('Read files in the open project')
    expect(dialog.querySelector('[data-update-area]')).toBeNull()
  } finally { await act(async () => root.unmount()); box.remove() }
})

it('a package from another place than the installed one names both and what it can reach of the old one, above what changes', async () => {
  const from = { kind: 'npm', specifier: '@acme/word-count@0.3.1', version: '0.3.1' }
  const update = { from: { version: '0.3.1' }, changes: [{ area: 'permission', change: 'added', line: 'Reach api.example.com' }] }
  const show = async (answer: Record<string, unknown>) => {
    const box = document.createElement('div'); document.body.append(box)
    const root = createRoot(box)
    const request = vi.fn(async (method: string) => method === 'plugin/inspect'
      ? { id: 'word-count', name: 'Word count', version: '0.3.2', permissions: ['Read files in the open project'], alreadyInstalled: true, manifestDigest: 'f'.repeat(64), source: { kind: 'local', path: '/work/word-count' }, ...answer }
      : undefined)
    const store = { subscribe: () => () => {}, getSnapshot: () => empty, transport: { request }, loadPlugins: vi.fn(), notice: vi.fn() } as unknown as AppStore
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="/work/word-count" onClose={vi.fn()} /></StoreProvider>))
    const text = document.querySelector('[role="dialog"]')!.textContent!
    await act(async () => root.unmount()); box.remove()
    return text
  }
  const said = 'The installed plugin came from the npm package @acme/word-count@0.3.1. This one comes from the folder /work/word-count, and can read the data that one saved and use the secrets stored for it.'

  const changed = await show({ update, replaces: { source: from } })
  expect(changed).toContain(said)
  expect(changed.indexOf(said)).toBeLessThan(changed.indexOf('Reach api.example.com'))

  // With no change of grants, it is never said as if nothing had changed.
  const same = await show({ update: { from: { version: '0.3.1' }, changes: [] }, replaces: { source: from } })
  expect(same).toContain(said)
  expect(same).not.toContain('nothing new')
  expect(same).toContain('It asks for the same as the installed one.')

  // The whole list, shown when the installed copy is not the one agreed to, says it first too.
  const whole = await show({ replaces: { source: { kind: 'git', url: 'https://example.com/acme/plugins.git', ref: 'v1.0.0', commit: 'a'.repeat(40), directory: 'word-count' } } })
  expect(whole).toContain('The installed plugin came from https://example.com/acme/plugins.git, folder word-count. This one comes from the folder /work/word-count, and can read')
  expect(whole.indexOf('The installed plugin came from')).toBeLessThan(whole.indexOf('This plugin will be able to'))

  expect(await show({ update, replaces: {} })).toContain('The desk has no record of where the installed plugin came from. This one comes from the folder /work/word-count, and can read')
  expect(await show({ update })).not.toContain('came from')
})

it('a plugin that uses proposed APIs says so in its review, offers the switch, and an install that does not start says why (#2767)', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box), close = vi.fn(), notice = vi.fn(), setProposedApi = vi.fn(async () => {})
  const reason = 'Lintest uses proposed APIs (jobs, secrets), which this build runs only with Allow proposed APIs turned on in Customize › Plugins.'
  const failed = {
    instanceId: 'lintest#1', identity: { id: 'lintest', name: 'Lintest', source: { kind: 'local', path: '/work/plugins/lintest' } },
    state: { type: 'failed', message: reason }, revision: 1, permissions: NO_PERMISSIONS, injects: [], provides: [], contributions: [], enabled: true,
  } as unknown as PluginInstance
  let snapshot = { ...empty, proposedApi: { packaged: true, saved: false, allowed: false } }
  const request = vi.fn(async (method: string) => method === 'plugin/inspect'
    ? { id: 'lintest', name: 'Lintest', version: '1.0.0', permissions: ['Reach api.example.com'], proposedApi: ['jobs', 'secrets'], alreadyInstalled: false, manifestDigest: 'c'.repeat(64) }
    : undefined)
  const loadPlugins = vi.fn(async () => { snapshot = { ...snapshot, plugins: [failed] } })
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request }, loadPlugins, notice, setProposedApi } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="index:lintest@1.0.0" purpose="index" onClose={close} /></StoreProvider>))
    const dialog = document.querySelector('[role="dialog"]')!
    const group = dialog.querySelector('[data-install-area="proposal"]')!
    expect([...group.querySelectorAll('[data-slot="row-title"]')].map(row => row.textContent)).toEqual([
      'Proposed APIs', 'Uses the proposed API jobs', 'Uses the proposed API secrets', 'Allow proposed APIs',
    ])
    expect(group.textContent).toContain('Lintest starts only with this on.')
    const toggle = group.querySelector<HTMLElement>('[role="switch"]')!
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    await act(async () => toggle.click())
    expect(setProposedApi).toHaveBeenCalledWith(true)

    const footer = dialog.querySelector('[data-slot="dialog-footer"]')!
    await act(async () => [...footer.querySelectorAll('button')].find(button => button.textContent === 'Install and enable')!.click())
    // Installed, but not running: the notice says so, and why, rather than "installed".
    expect(notice).toHaveBeenCalledWith('warning', `Lintest installed, but not started. ${reason}`)
    expect(close).toHaveBeenCalledOnce()
  } finally { await act(async () => root.unmount()); box.remove() }
})

it('a first install names the steps that wait for the person, and apart from them the ones that start without asking', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  const step = { undoable: false, audience: 'public', defaultMode: 'ask', fromNowOn: false } as const
  const request = vi.fn(async () => ({ id: 'shipper', name: 'Shipper', version: '1.0.0', permissions: ['Run commands'], alreadyInstalled: false, manifestDigest: 'd'.repeat(64),
    actions: [{ ...step, id: 'release', sentence: 'Release {build} to everyone' }, { ...step, id: 'upload', sentence: 'Upload {build} for testing', undoable: true, audience: 'private', defaultMode: 'act', fromNowOn: true }] }))
  const store = { subscribe: () => () => {}, getSnapshot: () => empty, transport: { request }, loadPlugins: vi.fn(), notice: vi.fn() } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="index:shipper@1.0.0" purpose="index" onClose={vi.fn()} /></StoreProvider>))
    const dialog = document.querySelector('[role="dialog"]')!
    const waits = dialog.querySelector('[data-install-area="steps"]')!, starts = dialog.querySelector('[data-install-area="steps-unasked"]')!
    expect(waits.textContent).toBe('Steps that wait for youRelease {build} to everyoneCannot be undone')
    expect(starts.textContent).toContain('Steps that start without asking youUpload {build} for testing')
    expect(starts.textContent).toContain('Goes ahead without asking, until you change it in Settings › Lead › Plugin steps')
  } finally { await act(async () => root.unmount()); box.remove() }
})

it('an index entry that is refused says why, with no address form the person never filled in, and can be tried again', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  let refuse!: (reason: Error) => void
  const request = vi.fn(() => new Promise((_resolve, reject) => { refuse = reject })), readPluginIndex = vi.fn(async () => {})
  const store = { subscribe: () => () => {}, getSnapshot: () => empty, transport: { request }, loadPlugins: vi.fn(), notice: vi.fn(), readPluginIndex } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="index:word-count@1.1.0" purpose="update" onClose={vi.fn()} /></StoreProvider>))
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.querySelector('input')).toBeNull()
    expect(dialog.textContent).toContain('Reading what this plugin asks for…')
    await act(async () => refuse(new Error('The package fetched for word-count is not the one the index lists: its digest differs, so nothing was installed.')))
    expect(dialog.querySelector('input')).toBeNull()
    expect(dialog.textContent).not.toContain('Enter a plugin folder')
    expect(dialog.textContent).not.toContain('Reading what')
    expect(dialog.textContent).toContain('its digest differs, so nothing was installed.')
    const buttons = [...dialog.querySelectorAll('[data-slot="dialog-footer"] button')] as HTMLButtonElement[]
    expect(buttons.map(button => button.textContent)).toEqual(['Try again', 'Cancel'])
    await act(async () => buttons[0]!.click())
    // From the index as it is now, not as it was when the package was refused.
    expect(readPluginIndex).toHaveBeenCalledWith(true)
    expect(request).toHaveBeenCalledTimes(2)
  } finally { await act(async () => root.unmount()); box.remove() }
})

it('a build run from source lists the proposed APIs a plugin uses, with no switch to offer', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  const snapshot = { ...empty, proposedApi: { packaged: false, saved: false, allowed: true } }
  const request = vi.fn(async () => ({ id: 'lintest', name: 'Lintest', permissions: [], proposedApi: ['jobs'], alreadyInstalled: false, manifestDigest: 'c'.repeat(64) }))
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request }, loadPlugins: vi.fn(), notice: vi.fn() } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="index:lintest@1.0.0" purpose="index" onClose={vi.fn()} /></StoreProvider>))
    const group = document.querySelector('[role="dialog"] [data-install-area="proposal"]')!
    expect([...group.querySelectorAll('[data-slot="row-title"]')].map(row => row.textContent)).toEqual(['Proposed APIs', 'Uses the proposed API jobs'])
    expect(group.querySelector('[role="switch"]')).toBeNull()
  } finally { await act(async () => root.unmount()); box.remove() }
})

it('installing an id whose secrets were kept says which ones it will use again', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  const request = vi.fn(async () => ({ id: 'lintest', name: 'Lintest', permissions: [], keptSecrets: ['Deploy token'], alreadyInstalled: false, manifestDigest: 'c'.repeat(64) }))
  const store = { subscribe: () => () => {}, getSnapshot: () => empty, transport: { request }, loadPlugins: vi.fn(), notice: vi.fn() } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="index:lintest@1.0.0" purpose="index" onClose={vi.fn()} /></StoreProvider>))
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('A secret kept from an earlier install of this plugin is used again: Deploy token.')
  } finally { await act(async () => root.unmount()); box.remove() }
})
