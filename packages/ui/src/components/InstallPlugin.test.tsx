import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { NO_PERMISSIONS, type ConsentMode, type PluginAction, type PluginInstance, type PluginReviewStep } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { AppStore, emptySnapshot } from '../state/store'
import { Toaster, toast } from '../design'
import { InstallPlugin } from './InstallPlugin'
import { Notices } from './Notices'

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
            { area: 'action', change: 'changed', line: 'Post the count to the pull request', was: 'Post the count as a comment', note: 'It can no longer be undone', step: { id: 'post', was: 'ask', now: 'ask' } },
            { area: 'proposal', change: 'removed', line: 'Uses the proposed API jobs' },
            { area: 'requirement', change: 'added', line: 'Needs pandoc on this computer' },
          ],
          apiStep: { from: 1, to: 2, guide: 'https://example.com/docs/plugin-api/upgrades/2.0.0.md' },
        },
        steps: [
          { action: { id: 'post', sentence: 'Post the count to the pull request', undoable: false, audience: 'public', defaultMode: 'ask', fromNowOn: false }, mode: 'ask', chosen: [] },
          // As it was: not in an update's review.
          { action: { id: 'tidy', sentence: 'Tidy up', undoable: true, audience: 'public', defaultMode: 'ask', fromNowOn: false }, mode: 'ask', chosen: [] },
        ],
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
    expect(areas).toEqual(['permission', 'proposal', 'requirement'])
    expect([...dialog.querySelectorAll('[role="group"]')].map(group => document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent))
      .toEqual(['What it may do', 'Steps that wait for you', 'Proposed APIs', 'What it needs'])
    const titles = [...dialog.querySelectorAll('[data-slot="row-title"]')].map(row => row.textContent)
    expect(titles).toEqual([
      'Reach api.example.comNew', 'Post the count to the pull requestpostCannot be undoneChanged',
      'Uses the proposed API jobsRemoved', 'Needs pandoc on this computerNew',
    ])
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
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request }, loadPlugins, pluginStartWarning: notice, setProposedApi } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="index:lintest@1.0.0" purpose="index" onClose={close} /></StoreProvider>))
    const dialog = document.querySelector('[role="dialog"]')!
    const group = dialog.querySelector('[data-install-area="proposal"]')!
    expect([...group.querySelectorAll('[data-slot="row-title"]')].map(row => row.textContent)).toEqual([
      'Uses the proposed API jobs', 'Uses the proposed API secrets', 'Allow proposed APIs',
    ])
    expect(group.textContent).toContain('Lintest starts only with this on.')
    const toggle = group.querySelector<HTMLElement>('[role="switch"]')!
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    await act(async () => toggle.click())
    expect(setProposedApi).toHaveBeenCalledWith(true)

    const footer = dialog.querySelector('[data-slot="dialog-footer"]')!
    await act(async () => [...footer.querySelectorAll('button')].find(button => button.textContent === 'Install and enable')!.click())
    // Installed, but not running: the notice says so, and why, rather than "installed".
    expect(notice).toHaveBeenCalledWith('lintest', `Lintest installed, but not started. ${reason}`)
    expect(close).toHaveBeenCalledOnce()
  } finally { await act(async () => root.unmount()); box.remove() }
})

it.each(['starts', 'is uninstalled'])('withdraws the install warning when the plugin %s (#2873)', async outcome => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  const store = new AppStore('ws://localhost:0/')
  const reason = 'Turn on Allow proposed APIs.'
  const identity = { id: 'sample', name: 'Sample plugin' }
  let state: PluginInstance['state'] | null = { type: 'failed', message: reason }
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'plugin/inspect') return { ...identity, permissions: [], proposedApi: ['jobs'], alreadyInstalled: false, manifestDigest: 'a'.repeat(64) }
    if (method === 'plugin/list') return state ? [{ identity, state }] : []
    if (method === 'plugin/proposedApi/set') state = { type: 'active' }
    if (method === 'plugin/uninstall') state = null
  }) as never)
  vi.useFakeTimers()
  const settle = async () => {
    // The store wakes on a frame. The toaster animates after React commits.
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  }
  const warning = 'Sample plugin installed, but not started.'
  try {
    const close = () => root.render(<StoreProvider store={store}><Notices /><Toaster /></StoreProvider>)
    await act(async () => root.render(
      <StoreProvider store={store}>
        <Notices /><Toaster />
        <InstallPlugin source="index:sample@1.0.0" purpose="index" onClose={close} />
      </StoreProvider>,
    ))
    await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === 'Install and enable')!.click())
    await settle()
    expect(box.textContent).toContain(warning)
    expect(store.getSnapshot().inbox.map(entry => entry.title)).toContain(`${warning} ${reason}`)
    await act(async () => {
      store.notice('warning', 'Another warning.')
      state = { type: 'loading' }
      await store.loadPlugins()
    })
    await settle()
    expect(box.textContent).toContain(warning)
    await act(async () => outcome === 'starts' ? store.setProposedApi(true) : store.uninstallPlugin(identity.id))
    await settle()
    expect(box.textContent).not.toContain(warning)
    expect(box.textContent).toContain('Another warning.')
    expect(store.getSnapshot().inbox.map(entry => entry.title)).toEqual(['Another warning.'])
  } finally {
    await act(async () => root.unmount())
    toast.dismiss()
    vi.useRealTimers()
    box.remove()
  }
})

/** A real store over scripted plugins, with the notices as the app shows them. */
const noticed = async (check: (desk: { store: AppStore; box: HTMLElement; list: (states: Record<string, PluginInstance['state']>) => Promise<void>; settle: () => Promise<void>; titles: () => string[] }) => Promise<void>) => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  const store = new AppStore('ws://localhost:0/')
  let plugins: { identity: { id: string; name: string }; state: PluginInstance['state'] }[] = []
  let saved: Record<string, unknown> = {}
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { patch?: Record<string, unknown> }) => {
    if (method === 'plugin/list') return plugins
    if (method === 'app/state/get') return saved
    if (method === 'app/state/set') return saved = { ...saved, ...params.patch }
  }) as never)
  vi.useFakeTimers()
  const settle = async () => {
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  }
  const list = async (states: Record<string, PluginInstance['state']>) => {
    plugins = Object.entries(states).map(([id, state]) => ({ identity: { id, name: id }, state }))
    await act(async () => store.loadPlugins())
    await settle()
  }
  try {
    await act(async () => root.render(<StoreProvider store={store}><Notices /><Toaster /></StoreProvider>))
    await check({ store, box, list, settle, titles: () => store.getSnapshot().inbox.map(entry => entry.title) })
  } finally {
    await act(async () => root.unmount())
    toast.dismiss()
    vi.useRealTimers()
    box.remove()
  }
}

it('keeps the warning about another plugin, does not bring a withdrawn one back, and says a new failure again', async () => {
  const failed = { type: 'failed', message: 'No.' } as const
  await noticed(async ({ store, box, list, settle, titles }) => {
    await list({ one: failed, two: failed })
    await act(async () => { store.pluginStartWarning('one', 'One did not start.'); store.pluginStartWarning('two', 'Two did not start.') })
    await settle()
    await list({ one: { type: 'active' }, two: failed })
    expect(box.textContent).not.toContain('One did not start.')
    expect(box.textContent).toContain('Two did not start.')
    expect(titles()).toEqual(['Two did not start.'])
    // It stops again later: that is not the install, so the old words stay away.
    await list({ one: failed, two: failed })
    expect(box.textContent).not.toContain('One did not start.')
    expect(titles()).toEqual(['Two did not start.'])
    // Installed again and failed again: said again.
    await act(async () => store.pluginStartWarning('one', 'One did not start.'))
    await settle()
    expect(box.textContent).toContain('One did not start.')
    expect(titles()).toEqual(['One did not start.', 'Two did not start.'])
  })
})

it('keeps separate warnings for plugins that fail with identical words', async () => {
  const failed = { type: 'failed', message: 'Missing a setting.' } as const
  const warning = `Sample plugin installed, but not started. ${failed.message}`
  await noticed(async ({ store, box, list, settle }) => {
    const inboxIds = () => store.getSnapshot().inbox.map(entry => entry.id)
    const toasts = () => [...box.querySelectorAll('[data-sonner-toast] [data-title]')].filter(node => node.textContent === warning)
    await list({ one: failed, two: failed })
    await act(async () => {
      store.pluginStartWarning('one', warning)
      store.pluginStartWarning('one', warning)
      store.pluginStartWarning('two', warning)
    })
    await settle()
    expect(inboxIds()).toEqual(['plugin-start:two', 'plugin-start:one'])
    expect(toasts()).toHaveLength(2)

    await list({ one: { type: 'active' }, two: failed })
    expect(inboxIds()).toEqual(['plugin-start:two'])
    expect(toasts()).toHaveLength(1)
  })
})

it('takes the inbox copy from before this launch away too, but not while the plugins are still unread', async () => {
  await noticed(async ({ store, list, titles }) => {
    const copy = (id: string) => store.keep({ id: `plugin-start:${id}`, kind: 'toast:warning', tone: 'warning', title: `${id} did not start.`, at: 1 })
    await act(async () => { copy('started'); copy('waiting'); copy('gone'); store.keep({ id: 'toast:warning:Other', kind: 'toast:warning', tone: 'warning', title: 'Other', at: 1 }) })
    // One plugin's own news comes before the list: it says nothing about the others.
    await act(async () => (store.transport as unknown as { handlers: { onNotification: (notification: unknown) => void } }).handlers.onNotification({ method: 'extension', params: { event: { type: 'plugin/updated', plugin: { instanceId: 'started#installed', identity: { id: 'started', name: 'started' }, state: { type: 'active' } } } } }))
    expect(titles()).toEqual(['Other', 'gone did not start.', 'waiting did not start.'])
    await list({ started: { type: 'active' }, waiting: { type: 'failed', message: 'No.' } })
    expect(titles()).toEqual(['Other', 'waiting did not start.'])
  })
})

it('withdraws saved warnings written before plugin warnings had a subject', async () => {
  await noticed(async ({ store, list, titles }) => {
    const started = 'Started plugin installed, but not started. A setting was missing.'
    const gone = 'Removed plugin installed for this project, but not started. A setting was missing.'
    const waiting = 'Waiting plugin updated to 2.0.0, but not started. A setting was missing.'
    const other = 'Another warning, but not started. Check the settings.'
    const saved = [started, gone, waiting, other].map(message => ({
      id: `toast:warning:${message}`, kind: 'toast:warning', tone: 'warning', title: message, at: 1, read: false,
    }))
    await act(async () => {
      await store.transport.request('app/state/set', { patch: { inbox: saved } })
      await store.loadPreferences()
    })
    expect(titles()).toEqual([started, gone, waiting, other])

    await list({ 'Started plugin': { type: 'active' }, 'Waiting plugin': { type: 'failed', message: 'Still waiting.' } })
    expect(titles()).toEqual([waiting, other])
    await act(async () => store.loadPreferences())
    expect(titles()).toEqual([waiting, other])
  })
})

/** The dialog over one answer of `plugin/inspect`, with each group's title and its rows. */
const reviewed = async (answer: object, check: (dialog: Element, groups: Record<string, string[]>) => void | Promise<void>, purpose: 'index' | 'update' = 'index', over: Partial<ReturnType<typeof emptySnapshot>> = {}) => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box), snapshot = { ...empty, ...over }
  const request = vi.fn(async () => ({ id: 'shipper', name: 'Shipper', version: '1.0.0', permissions: ['Run commands'], alreadyInstalled: false, manifestDigest: 'd'.repeat(64), ...answer }))
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request }, loadPlugins: vi.fn(), notice: vi.fn(), readPluginIndex: vi.fn(async () => {}) } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="index:shipper@1.0.0" purpose={purpose} onClose={vi.fn()} /></StoreProvider>))
    const dialog = document.querySelector('[role="dialog"]')!
    await check(dialog, Object.fromEntries([...dialog.querySelectorAll('[role="group"][data-install-area^="steps"]')].map(group => [
      document.getElementById(group.getAttribute('aria-labelledby')!)!.textContent!, [...group.querySelectorAll('[data-slot="row"]')].map(row => row.textContent!),
    ])))
  } finally { await act(async () => root.unmount()); box.remove() }
}
const declared = (id: string, sentence: string, defaultMode: ConsentMode = 'ask', extra: Partial<PluginAction> = {}): PluginAction => ({ id, sentence, undoable: true, audience: 'private', defaultMode, fromNowOn: true, ...extra })
const step = (action: PluginAction, chosen: PluginReviewStep['chosen'] = [], mode = action.defaultMode): PluginReviewStep => ({ action, mode, chosen })

it('a first install groups the steps by how each really starts, with its id beside the plugin’s words', async () => {
  await reviewed({ steps: [
    step(declared('release', 'Release {build} to everyone', 'ask', { undoable: false })), step(declared('upload', 'Upload {build} for testing', 'act')),
    step(declared('draft', 'Draft the notes', 'observe')), step(declared('announce', 'Tell the team', 'off')),
  ] }, (dialog, groups) => {
    expect(groups).toEqual({
      'Steps that wait for you': ['Release build to everyonereleaseCannot be undone'],
      'Steps that may start without asking you': ['Upload build for testingupload'],
      'Steps the plugin is asked to try as a dry run': ['Draft the notesdraft'],
      'Steps that are off': ['Tell the teamannounce'],
    })
    // There is no row to change before the plugin is installed.
    expect(dialog.textContent).toContain('Once it is installed, change how a step starts in Settings › Lead › Plugin steps.')
  })
  // Nothing to change where every step only waits.
  await reviewed({ steps: [step(declared('release', 'Release'))] }, dialog => expect(dialog.textContent).not.toContain('Settings › Lead'))
})

it('a reinstall says what the person’s earlier choices do: a step that goes ahead in one project is not among those that wait', async () => {
  const acme = '/work/acme-app', shop = '/work/shop'
  await reviewed({ steps: [
    step(declared('upload', 'Upload for testing'), [{ project: shop, mode: 'act' }, { project: acme, mode: 'act' }]),
    step(declared('sync', 'Sync the folder'), [{ project: shop, mode: 'act', unsure: true }]),
    step(declared('publish', 'Publish the page', 'act'), [{ project: acme, mode: 'ask' }]),
    step(declared('post', 'Post the count'), [{ project: acme, mode: 'off' }]),
    step(declared('tag', 'Tag the build', 'act'), ['a', 'b', 'c', 'd'].map(one => ({ project: `/work/${one}`, mode: 'ask' as const, lapsed: 'act' as const }))),
    step(declared('draft', 'Draft the notes'), [{ project: shop, mode: 'ask', lapsed: 'observe' }]),
  ] }, (_dialog, groups) => expect(groups).toEqual({
    // A dry run that is no longer offered never asked before.
    'Steps that wait for you': ['Post the countpostOff in acme-app, as you chose before', 'Draft the notesdraftAsks you in shop'],
    'Steps that may start without asking you': [
      // The open project is named first.
      'Upload for testinguploadMay go ahead without asking in acme-app and shop, as you chose before. Waits for you in other projects',
      'Sync the foldersyncMay go ahead without asking in shop, as you chose before, unless it changed since. Waits for you in other projects',
      'Publish the pagepublishAsks you in acme-app, as you chose before',
      'Tag the buildtagAsks you again in a, b and 2 more',
    ],
  }), 'index', { workspace: { path: acme, name: 'acme-app' } as never })
})

it('an update says how a step starts from now on, also where only the person’s own choice makes the difference', async () => {
  const project = '/work/acme-app'
  const change = (id: string, was: ConsentMode, now: ConsentMode, extra: object = {}) => ({ area: 'action', change: 'changed', line: id, step: { id, was, now }, ...extra })
  await reviewed({ alreadyInstalled: true, steps: [
    step(declared('upload', 'Upload for testing', 'act')), step(declared('post', 'Post the count')),
    step(declared('sync', 'Sync the folder'), [{ project, mode: 'ask', was: 'act', lapsed: 'act' }]),
    step(declared('tidy', 'Tidy up'), [{ project, mode: 'act', was: 'ask' }]),
    step(declared('announce', 'Tell the team', 'act'), [{ project, mode: 'off', was: 'off' }]),
  ], update: { from: { version: '0.9.0' }, changes: [
    change('upload', 'ask', 'act', { note: 'It now offers From now on' }), change('post', 'act', 'ask', { was: 'Post the count\u2800now' }),
    { area: 'action', change: 'removed', line: 'Tag the build', step: { id: 'tag', was: 'ask' } },
  ] } }, (_dialog, groups) => expect(groups).toEqual({
    'Steps that wait for you': ['Post the countpostChangedIt now waits for you. Before: Post the count\\u2800now', 'Sync the foldersyncChangedAsks you again in acme-app'],
    'Steps that may start without asking you': [
      'Upload for testinguploadChangedIt may now go ahead without asking. It now offers From now on',
      'Tidy uptidyChangedMay go ahead without asking in acme-app, as you chose before. Waits for you in other projects',
    ],
    'Steps it no longer declares': ['Tag the buildtagRemoved'],
  }), 'update')
  // Nothing declared differs and a step still starts otherwise: the review does not say that nothing is new.
  await reviewed({ alreadyInstalled: true, steps: [step(declared('tidy', 'Tidy up'), [{ project, mode: 'act', was: 'ask' }])], update: { from: { version: '0.9.0' }, changes: [] } },
    (dialog, groups) => { expect(Object.keys(groups)).toEqual(['Steps that may start without asking you']); expect(dialog.textContent).not.toContain('asks for nothing new') }, 'update')
  // A table of choices that cannot be read has every step asked about, whatever its default.
  await reviewed({ alreadyInstalled: true, steps: [step(declared('upload', 'Upload', 'act'), [], 'ask')], update: { from: { version: '0.9.0' }, changes: [change('upload', 'ask', 'act')] } },
    (_dialog, groups) => expect(groups).toEqual({ 'Steps that wait for you': ['UploaduploadChanged'] }), 'update')
  // A yes in force that this version may end: said, and not as a change it may not be.
  await reviewed({ alreadyInstalled: true, steps: [step(declared('sync', 'Sync the folder'), [{ project, mode: 'act', was: 'act', unsure: true }])], update: { from: { version: '0.9.0' }, changes: [] } }, (dialog, groups) => {
    expect(groups).toEqual({ 'Steps that may start without asking you': ['Sync the foldersyncMay go ahead without asking in acme-app, as you chose before, unless it changed since. Waits for you in other projects'] })
    expect(dialog.textContent).toContain('Change how a step starts in Settings')
  }, 'update')
  // A host from before this review says neither how a step starts nor its id: no heading claims to know, and two of one sentence are two.
  await reviewed({ alreadyInstalled: true, update: { from: { version: '0.9.0' }, changes: [
    { area: 'action', change: 'added', line: 'Upload\u202e' }, { area: 'action', change: 'added', line: 'Upload\u202e' }, { area: 'action', change: 'changed', line: 'Post', note: 'It now asks to start at act, not ask' },
  ] } }, (_dialog, groups) => expect(groups).toEqual({ 'Steps it declares': ['Upload\\u202eNew', 'Upload\\u202eNew', 'PostChangedIt now asks to start at act, not ask'] }), 'update')
})

it('two projects of one folder name are told apart, and the row names every project in full on hover', async () => {
  await reviewed({ steps: [
    step(declared('upload', 'Upload for testing'), [{ project: '/work/client-a/site', mode: 'act' }, { project: '/work/client-b/site', mode: 'off' }]),
    step(declared('sync', 'Sync the folder'), [{ project: 'C:\\work\\shop', mode: 'act' }]),
  ] }, (dialog, groups) => {
    expect(groups).toEqual({ 'Steps that may start without asking you': [
      'Upload for testinguploadMay go ahead without asking in client-a/site, as you chose before. Off in client-b/site, as you chose before. Waits for you in other projects',
      'Sync the foldersyncMay go ahead without asking in shop, as you chose before. Waits for you in other projects',
    ] })
    expect(dialog.querySelector('[data-install-area="steps-act"] [data-slot="row"]')!.getAttribute('title')).toBe('/work/client-a/site\n/work/client-b/site')
  })
  // The open project counts though nothing was chosen in it: "Off in site" would read as this one.
  await reviewed({ steps: [step(declared('upload', 'Upload for testing', 'act'), [{ project: '/work/client-b/site', mode: 'off' }])] },
    (_dialog, groups) => expect(groups).toEqual({ 'Steps that may start without asking you': ['Upload for testinguploadOff in client-b/site, as you chose before'] }),
    'index', { workspace: { path: '/work/client-a/site', name: 'site' } as never })
  // So it does when a folder inside it is the one opened.
  await reviewed({ steps: [step(declared('upload', 'Upload for testing', 'act'), [{ project: '/work/client-b/site', mode: 'off' }])] },
    (_dialog, groups) => expect(groups).toEqual({ 'Steps that may start without asking you': ['Upload for testinguploadOff in client-b/site, as you chose before'] }),
    'index', { workspace: { path: '/work/client-a/site/packages/web', name: 'web', repo: { root: '/work/client-a/site', worktree: false }, checkoutRoot: '/work/client-a/site' } as never })
})

it('a list of steps the host cannot read is said, for a first install and for an update', async () => {
  const said = 'Its list of steps cannot be read, so it asks you before each one, every time.'
  await reviewed({ stepsUnread: true }, (dialog, groups) => { expect(groups).toEqual({}); expect(dialog.textContent).toContain(said) })
  await reviewed({ stepsUnread: true, alreadyInstalled: true, update: { from: { version: '0.9.0' }, changes: [] } }, dialog => {
    expect(dialog.textContent).toContain(said)
    expect(dialog.textContent).not.toContain('asks for nothing new')
  }, 'update')
})

it('a plugin’s name, description, version and grants hide nothing, and only a version stands where one does', async () => {
  await reviewed({ name: 'Ship\u202eper', description: 'Ships\u200b it.', version: '1.0 every step waits', permissions: ['Reach a\u00adb.example.com'] }, dialog => {
    expect(dialog.textContent).toContain('Ship\\u202eper')
    expect(dialog.textContent).toContain('Ships\\u200b it.')
    expect(dialog.textContent).toContain('Reach a\\u00adb.example.com')
    expect(dialog.textContent).toContain('Unknown version')
    expect(dialog.textContent).not.toContain('every step waits')
  })
  // The installed copy's version and the labels of kept secrets are a plugin's words too, and so is its name in a refusal.
  await reviewed({ refused: 'Ship\u202eper needs pandoc.', version: '1.1.0', alreadyInstalled: true, update: { from: { version: '1.0 every step waits' }, changes: [] } }, dialog => {
    expect(dialog.textContent).toContain('Unknown version → v1.1.0')
    expect(dialog.textContent).toContain('Ship\\u202eper needs pandoc.')
    expect(dialog.textContent).not.toContain('every step waits')
  }, 'update')
  await reviewed({ keptSecrets: ['Deploy\u202e token'] }, dialog => expect(dialog.textContent).toContain('Deploy\\u202e token'))
})

it('an update is read at the commit the check offered, and another try at what its source names then', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  const request = vi.fn(async (_method: string, _params?: unknown) => { throw new Error('The commit is gone.') })
  const store = { subscribe: () => () => {}, getSnapshot: () => empty, transport: { request }, loadPlugins: vi.fn(), notice: vi.fn(), readPluginIndex: vi.fn(async () => {}) } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="index:shipper@1.0.0" purpose="update" gitCommit={'a'.repeat(40)} onClose={vi.fn()} /></StoreProvider>))
    await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] [data-slot="dialog-footer"] button')!.click())
    expect(request.mock.calls.map(call => call[1])).toEqual([{ specifier: 'index:shipper@1.0.0', gitCommit: 'a'.repeat(40) }, { specifier: 'index:shipper@1.0.0' }])
  } finally { await act(async () => root.unmount()); box.remove() }
})

it('a step’s words cannot hide or pass for a heading of the review', async () => {
  await reviewed({ steps: [step(declared('one', '\u2800')), step(declared('two', 'Steps that wait for you', 'act')), step(declared('three', 'Post\u00ad the count'))] }, dialog => {
    const titles = [...dialog.querySelectorAll('[data-slot="row-title"]')].map(title => title.textContent)
    expect(titles).toEqual(['Run commands', '\\u2800one', 'Post\\u00ad the countthree', 'Steps that wait for youtwo'])
    // The headings are not rows, and no row holds one: the plugin's look-alike is a line of a card, with its id, under the real one.
    const headings = [...dialog.querySelectorAll('[role="group"]')].map(group => document.getElementById(group.getAttribute('aria-labelledby')!)!)
    expect(headings.map(one => one.textContent)).toEqual(['This plugin will be able to', 'Steps that wait for you', 'Steps that may start without asking you'])
    expect(headings.every(one => one.closest('[data-slot="row"]') === null)).toBe(true)
  })
})

it('a package that is refused once it was read can be read again, and installed when nothing is missing any more', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  let refused: string | undefined = 'Shipper needs pandoc, which is not on this computer. Nothing was installed.'
  const request = vi.fn(async () => ({ id: 'shipper', name: 'Shipper', version: '1.0.0', permissions: [], alreadyInstalled: false, manifestDigest: 'd'.repeat(64), ...(refused ? { refused } : {}) }))
  const readPluginIndex = vi.fn(async () => {})
  const store = { subscribe: () => () => {}, getSnapshot: () => empty, transport: { request }, loadPlugins: vi.fn(), notice: vi.fn(), readPluginIndex } as unknown as AppStore
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [data-slot="dialog-footer"] button')]
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="/work/plugins/shipper" onClose={vi.fn()} /></StoreProvider>))
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('needs pandoc')
    expect(buttons().map(button => button.textContent)).toEqual(['Try again', 'Back'])
    refused = undefined
    await act(async () => buttons()[0]!.click())
    expect(request.mock.calls.map(call => (call as unknown[])[0])).toEqual(['plugin/inspect', 'plugin/inspect'])
    expect(readPluginIndex, 'a folder is not in the index').not.toHaveBeenCalled()
    expect(document.querySelector('[role="dialog"]')!.textContent).not.toContain('needs pandoc')
    expect(buttons().map(button => button.textContent)).toEqual(['Install and enable', 'Back'])
  } finally { await act(async () => root.unmount()); box.remove() }
})

it('an install refused at the yes is read again, not sent again: the next yes is to what is shown then', async () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box), close = vi.fn()
  let review = 0, installs = 0, reading: Promise<void> | undefined
  const request = vi.fn(async (method: string) => {
    if (method === 'plugin/inspect') { await reading; review += 1; return { id: 'shipper', name: 'Shipper', version: '1.0.0', permissions: [], alreadyInstalled: false, manifestDigest: 'd'.repeat(64), review: `review-${review}` } }
    installs += 1
    if (installs === 1) throw new Error('How its steps start changed after this was shown to you, so nothing was installed. Read it again before installing.')
    return { pluginId: 'shipper' }
  })
  const readPluginIndex = vi.fn(async () => {})
  const store = { subscribe: () => () => {}, getSnapshot: () => empty, transport: { request }, loadPlugins: vi.fn(async () => {}), notice: vi.fn(), readPluginIndex } as unknown as AppStore
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [data-slot="dialog-footer"] button')]
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="index:shipper@1.0.0" purpose="index" onClose={close} /></StoreProvider>))
    await act(async () => buttons()[0]!.click())
    // The reason is over what was shown, where it is seen however long that is.
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent!.indexOf('How its steps start changed')).toBeLessThan(dialog.textContent!.indexOf('This plugin will be able to'))
    expect(buttons().map(button => button.textContent)).toEqual(['Try again', 'Cancel'])
    let answer!: () => void
    reading = new Promise(resolve => { answer = resolve })
    await act(async () => buttons()[0]!.click())
    // Nothing is being installed meanwhile, and the page does not say so; the reason stays until there is an answer.
    expect(buttons().map(button => [button.textContent, button.disabled])).toEqual([['Reading…', true], ['Cancel', true]])
    expect(dialog.textContent).toContain('How its steps start changed')
    await act(async () => answer())
    expect(readPluginIndex).toHaveBeenCalledWith(true)
    expect(dialog.textContent).not.toContain('How its steps start changed')
    expect(buttons().map(button => button.textContent)).toEqual(['Install and enable', 'Cancel'])
    await act(async () => buttons()[0]!.click())
    expect(request.mock.calls.filter(([method]) => method === 'plugin/install').map(call => ((call as unknown[])[1] as { review: string }).review)).toEqual(['review-1', 'review-2'])
    expect(close).toHaveBeenCalledOnce()
  } finally { await act(async () => root.unmount()); box.remove() }
})

it.each(['index', 'update'] as const)('a chosen %s names the plugin while reading and after a refusal, with no address form', async (purpose) => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  let refuse!: (reason: Error) => void
  const request = vi.fn(() => new Promise((_resolve, reject) => { refuse = reject })), readPluginIndex = vi.fn(async () => {})
  const store = { subscribe: () => () => {}, getSnapshot: () => empty, transport: { request }, loadPlugins: vi.fn(), notice: vi.fn(), readPluginIndex } as unknown as AppStore
  try {
    await act(async () => root.render(<StoreProvider store={store}><InstallPlugin source="index:word-count@1.1.0" purpose={purpose} pluginName="Word Count" onClose={vi.fn()} /></StoreProvider>))
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.querySelector('input')).toBeNull()
    expect(dialog.textContent).toContain('Reading what this plugin asks for…')
    expect(dialog.textContent).toContain('Word Count')
    await act(async () => refuse(new Error('The package fetched for word-count is not the one the index lists: its digest differs, so nothing was installed.')))
    expect(dialog.querySelector('input')).toBeNull()
    expect(dialog.textContent).not.toContain('Enter a plugin folder')
    expect(dialog.textContent).not.toContain('Reading what')
    expect(dialog.textContent).toContain('its digest differs, so nothing was installed.')
    expect(dialog.textContent).toContain('Word Count')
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
    expect([...group.querySelectorAll('[data-slot="row-title"]')].map(row => row.textContent)).toEqual(['Uses the proposed API jobs'])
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
