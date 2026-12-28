import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { NO_PERMISSIONS, type PluginIndexState, type PluginInstance, type PluginSecretStatus, type PluginSecretsView, type PluginUpdatesResult, type RuntimeInfo } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { PluginsTestPage } from '../test/plugins-test-page'

/**
 * Updates on Customize › Plugins: the check the list asks for when it opens
 * and on request, Update and Roll back beside a row's switch, a git
 * install's commit on its page, and the opt-in index with what it lists.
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

const runtime = { id: 'fixture', name: 'fixture', capabilities: { pluginTools: true }, presentation: { name: 'Fixture agent' } } as unknown as RuntimeInfo
const COMMIT = '3f2a9c41d07e5b8a6c1f0e9d2b4a7c6e5f8d1a20'

const installed = (id: string, name: string, version: string, source: PluginInstance['identity']['source'], extra: Partial<PluginInstance> = {}): PluginInstance =>
  ({
    instanceId: id, identity: { id, name, version, source }, state: { type: 'active' }, revision: 1,
    permissions: NO_PERMISSIONS, injects: [], provides: [], contributions: [], enabled: true, ...extra,
  }) as unknown as PluginInstance

const releaseNotes = installed('release-notes', 'Release notes', '1.1.0',
  { kind: 'git', url: 'https://example.com/acme/plugins.git', ref: 'v1.1.0', commit: COMMIT, directory: 'release-notes' },
  { installed: { digest: `sha256:${'7c'.repeat(32)}`, previous: { version: '1.0.0' } } })
const wordCount = installed('word-count', 'Word count', '0.3.1', { kind: 'npm', specifier: '@acme/word-count@0.3.1', version: '0.3.1' })

const updates: PluginUpdatesResult = {
  checkedAt: Date.UTC(2026, 11, 20, 17, 42),
  updates: [
    { pluginId: 'word-count', installed: { version: '0.3.1' }, available: { version: '0.4.0', specifier: '@acme/word-count@0.4.0' } },
    { pluginId: 'release-notes', installed: { version: '1.1.0', commit: COMMIT } },
  ],
}

const index: PluginIndexState = {
  url: 'https://example.com/plugins.json',
  entries: [
    { id: 'changelog-lint', name: 'Changelog lint', version: '2.0.1', source: { kind: 'npm', specifier: '@acme/changelog-lint@2.0.1' }, digest: `sha256:${'1a'.repeat(32)}` },
    { id: 'changelog-lint', name: 'Changelog lint', version: '1.9.0', source: { kind: 'npm', specifier: '@acme/changelog-lint@1.9.0' }, digest: `sha256:${'1b'.repeat(32)}` },
    // A pre-release of the newest version comes before it, though the text runs longer.
    { id: 'changelog-lint', name: 'Changelog lint', version: '2.0.1-beta.1', source: { kind: 'npm', specifier: '@acme/changelog-lint@2.0.1-beta.1' }, digest: `sha256:${'1c'.repeat(32)}` },
    { id: 'changelog-lint', name: 'Changelog lint', version: '2.0.0', source: { kind: 'npm', specifier: '@acme/changelog-lint@2.0.0' }, digest: `sha256:${'1d'.repeat(32)}` },
    { id: 'word-count', name: 'Word count', version: '0.3.1', source: { kind: 'npm', specifier: '@acme/word-count@0.3.1' }, digest: `sha256:${'2b'.repeat(32)}` },
    { id: 'far-future', name: 'Far future', version: '9.0.0', source: { kind: 'npm', specifier: 'far-future@9.0.0' }, digest: `sha256:${'3c'.repeat(32)}`, unavailable: 'It needs a newer HarnessDesk.' },
  ],
}

const mount = (over: Partial<AppSnapshot> = {}) => {
  const snapshot: AppSnapshot = {
    ...emptySnapshot(), status: 'open', activeRuntime: runtime.id, runtimes: [runtime],
    plugins: [releaseNotes, wordCount], contributions: [], pluginUpdates: updates, pluginIndex: index, ...over,
  }
  const request = vi.fn(async (method: string, params: { specifier?: string }) => method === 'plugin/inspect'
    ? { id: params.specifier?.includes('changelog') ? 'changelog-lint' : 'word-count', name: params.specifier?.includes('changelog') ? 'Changelog lint' : 'Word count', permissions: [], alreadyInstalled: false, manifestDigest: '0'.repeat(64) }
    : undefined)
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    listCapabilities: async () => [],
    transport: { request },
    loadProjectPlugins: async () => {},
    checkPluginUpdates: vi.fn(async () => {}),
    readPluginIndex: vi.fn(async () => {}),
    rollbackPlugin: vi.fn(async () => {}),
    setPluginIndex: vi.fn(async () => {}),
    uninstallPlugin: vi.fn(async () => {}),
    pluginDataKept: vi.fn(async (_pluginId: string): Promise<boolean | null> => false),
    listPluginSecrets: vi.fn(async (pluginId: string): Promise<PluginSecretsView> => ({
      pluginId, protection: 'test encryption', available: true,
      items: [
        { name: 'token', label: 'Test token', kind: 'bearer', set: true },
        { name: 'ci', label: 'CI login', kind: 'basic', set: false },
      ],
    })),
  }
  act(() => {
    root.render(<StoreProvider store={store as unknown as AppStore}><PluginsTestPage /></StoreProvider>)
  })
  return { store, request }
}

const button = (text: string, within: ParentNode = container): HTMLButtonElement | undefined =>
  [...within.querySelectorAll('button')].find((one) => one.textContent === text)
const rowOf = (name: string) =>
  [...container.querySelectorAll('[data-slot="row-folding"], [data-slot="row"]')].find((one) => one.querySelector('[data-slot="row-title"]')?.textContent?.startsWith(name))

it('the list asks for updates and the index when it opens, and again only when asked', async () => {
  const { store } = mount()
  expect(store.checkPluginUpdates).toHaveBeenCalledTimes(1)
  expect(store.checkPluginUpdates).toHaveBeenCalledWith()
  expect(store.readPluginIndex).toHaveBeenCalledTimes(1)
  // Read again, not from what this run read before: a version published since shows.
  expect(store.readPluginIndex).toHaveBeenCalledWith(true)
  const check = button('Check for updates')!
  await act(async () => check.click())
  expect(store.checkPluginUpdates).toHaveBeenCalledTimes(2)
  expect(store.readPluginIndex).toHaveBeenCalledTimes(2)
  expect(store.readPluginIndex).toHaveBeenLastCalledWith(true)
  expect(container.textContent).toContain('One update found at')
  // Read again asks both too: an index that lists a newer version never stands under a stale "Up to date".
  await act(async () => button('Read again')!.click())
  expect(store.checkPluginUpdates).toHaveBeenCalledTimes(3)
  expect(store.readPluginIndex).toHaveBeenCalledTimes(3)
})

it('a row offers Update when the check found something newer, and Roll back when a copy was kept', async () => {
  const { store, request } = mount()
  const word = rowOf('Word count')!
  expect(button('Update to v0.4.0', word)).toBeTruthy()
  expect(button('Roll back to v1.0.0', word)).toBeUndefined()
  const release = rowOf('Release notes')!
  expect(button('Roll back to v1.0.0', release)).toBeTruthy()
  expect([...release.querySelectorAll('button')].some((one) => one.textContent?.startsWith('Update to'))).toBe(false)

  await act(async () => button('Roll back to v1.0.0', release)!.click())
  expect(store.rollbackPlugin).toHaveBeenCalledWith('release-notes')

  await act(async () => button('Update to v0.4.0', word)!.click())
  expect(request).toHaveBeenCalledWith('plugin/inspect', { specifier: '@acme/word-count@0.4.0' })
  expect(document.querySelector('[role="dialog"] [data-slot="dialog-head"]')!.textContent).toContain('Update Word count')
})

/** Release notes after a roll back: 1.0.0 runs, and the newer 1.1.0 is the copy kept. */
const rolledBack = (previous: { version?: string; commit?: string }, version = '1.0.0'): PluginInstance => ({
  ...releaseNotes, identity: { ...releaseNotes.identity, version }, installed: { previous },
})
const offering = (available: PluginUpdatesResult['updates'][number]['available']): PluginUpdatesResult =>
  ({ ...updates, updates: [{ pluginId: 'release-notes', installed: { version: '1.0.0' }, available }] })
const actions = () => [...rowOf('Release notes')!.querySelectorAll('button')].map((one) => one.textContent)
  .filter((text) => /^(Update to|Review|Roll back|Return)/.test(text ?? ''))

it('after a roll back the kept newer copy is offered as Return, not as another roll back', async () => {
  const { store } = mount({ plugins: [rolledBack({ version: '1.1.0' })], pluginUpdates: { ...updates, updates: [] } })
  expect(actions()).toEqual(['Return to v1.1.0'])
  const back = button('Return to v1.1.0', rowOf('Release notes')!)!
  expect(back.title).toBe('Put back v1.1.0, the newer copy that was kept')
  await act(async () => back.click())
  expect(store.rollbackPlugin).toHaveBeenCalledWith('release-notes')
})

it('says what was pressed until it is done, though the copies change places meanwhile', async () => {
  let done = (): void => {}
  const row = (plugin: PluginInstance) => {
    const mounted = mount({ plugins: [plugin], pluginUpdates: { ...updates, updates: [] } })
    mounted.store.rollbackPlugin.mockImplementation(() => new Promise<void>((resolve) => { done = resolve }))
  }
  row(rolledBack({ version: '1.0.0' }, '1.1.0'))
  await act(async () => button('Roll back to v1.0.0', rowOf('Release notes')!)!.click())
  row(rolledBack({ version: '1.1.0' }))
  expect(button('Rolling back…', rowOf('Release notes')!)!.disabled).toBe(true)
  await act(async () => done())
  expect(actions()).toEqual(['Return to v1.1.0'])
  await act(async () => button('Return to v1.1.0', rowOf('Release notes')!)!.click())
  row(rolledBack({ version: '1.0.0' }, '1.1.0'))
  expect(button('Returning…', rowOf('Release notes')!)!.disabled).toBe(true)
  await act(async () => done())
})

it('a row shows one button when Update and Return name the same commit, and both when they differ', () => {
  const specifier = 'git+https://example.com/acme/plugins.git#v1.1.0:release-notes'
  const other = 'b'.repeat(40)
  const shown = (previous: { version?: string; commit?: string }, available: PluginUpdatesResult['updates'][number]['available'], version?: string) => {
    mount({ plugins: [rolledBack(previous, version)], pluginUpdates: offering(available) })
    return actions()
  }
  expect(shown({ version: '1.1.0', commit: COMMIT }, { version: '1.1.0', commit: COMMIT, specifier })).toEqual(['Update to v1.1.0'])
  // One commit is one copy, however its tag and its manifest write the version.
  expect(shown({ version: '1.1.0', commit: COMMIT }, { version: '1.1', commit: COMMIT, specifier })).toEqual(['Update to v1.1'])
  // Without a commit the kept copy may be a folder build that only shares the published version.
  expect(shown({ version: '1.1.0' }, { version: '1.1.0', specifier: '@acme/release-notes@1.1.0' })).toEqual(['Update to v1.1.0', 'Return to v1.1.0'])
  // The same version at another commit is a different copy, and so is one whose commit is not known.
  expect(shown({ version: '1.1.0', commit: COMMIT }, { version: '1.1.0', commit: other, specifier })).toEqual(['Update to v1.1.0', 'Return to v1.1.0'])
  expect(shown({ version: '1.1.0' }, { version: '1.1.0', commit: COMMIT, specifier })).toEqual(['Update to v1.1.0', 'Return to v1.1.0'])
  expect(shown({ version: '1.1.0' }, { version: '1.2.0', specifier })).toEqual(['Update to v1.2.0', 'Return to v1.1.0'])
  // A pre-release comes before its release; a commit alone cannot be ordered.
  expect(shown({ version: '1.0.0-beta.1' }, undefined)).toEqual(['Roll back to v1.0.0-beta.1'])
  expect(shown({ commit: COMMIT }, undefined)).toEqual([`Roll back to ${COMMIT.slice(0, 7)}`])
})

it('a plugin’s page names the kept newer copy the same way in its More menu', async () => {
  mount({ plugins: [rolledBack({ version: '1.1.0' })] })
  const opener = [...container.querySelectorAll('button[class*="_rowButton_"]')].find((one) => one.textContent?.includes('Release notes'))!
  await act(async () => (opener as HTMLButtonElement).click())
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click())
  const items = [...document.querySelectorAll('[role="menuitem"]')].map((one) => one.textContent)
  expect(items).toContain('Return to v1.1.0')
  expect(items.some((text) => text?.startsWith('Roll back'))).toBe(false)
})

it('the index lists the newest version of each plugin, says why one is unavailable, and installs through the dialog', async () => {
  const { request } = mount()
  const section = container.querySelector('[data-plugin-section="index"]')!
  expect(section).toBeTruthy()
  const input = section.querySelector<HTMLInputElement>('input[aria-label="Plugin index address"]')!
  expect(input.value).toBe('https://example.com/plugins.json')
  const titles = [...section.querySelectorAll('[data-slot="row-title"]')].map((one) => one.textContent)
  expect(titles).toEqual(['Index address', 'Changelog lintv2.0.1', 'Far futurev9.0.0', 'Word countv0.3.1'])
  expect(section.textContent).toContain('It needs a newer HarnessDesk.')
  expect(section.textContent).toContain('Unavailable')
  expect(section.textContent).toContain('Installed')

  await act(async () => button('Install', section)!.click())
  expect(request).toHaveBeenCalledWith('plugin/inspect', { specifier: 'index:changelog-lint@2.0.1' })
  expect(document.querySelector('[role="dialog"] [data-slot="dialog-head"]')!.textContent).toContain('Install from the index')
})

it('the index address is empty by default, and setting it hands the address to the host', async () => {
  const { store } = mount({ pluginIndex: { url: null, entries: [] } })
  const section = container.querySelector('[data-plugin-section="index"]')!
  const input = section.querySelector<HTMLInputElement>('input[aria-label="Plugin index address"]')!
  expect(input.value).toBe('')
  expect(button('Save', section)!.disabled).toBe(true)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'https://example.com/plugins.json')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('Save', section)!.click())
  expect(store.setPluginIndex).toHaveBeenCalledWith('https://example.com/plugins.json')
})

it('with no index set, one button sets HarnessDesk’s own, and nothing is set or read before it is pressed', async () => {
  const { store } = mount({ pluginIndex: { url: null, entries: [] } })
  const section = container.querySelector('[data-plugin-section="index"]')!
  expect(store.setPluginIndex).not.toHaveBeenCalled()
  expect(button('Read again', section)).toBeUndefined()
  await act(async () => button('Use HarnessDesk’s index', section)!.click())
  expect(store.setPluginIndex).toHaveBeenCalledOnce()
  expect(store.setPluginIndex).toHaveBeenCalledWith('https://harnessdesk.app/plugins.json')
  // An index of the person's own is never offered another.
  act(() => root.unmount())
  root = createRoot(container)
  mount()
  expect(button('Use HarnessDesk’s index', container.querySelector('[data-plugin-section="index"]')!)).toBeUndefined()
})

it('a git install’s page names the commit it runs and the digest it was installed with', async () => {
  mount()
  const opener = [...container.querySelectorAll('button[class*="_rowButton_"]')].find((one) => one.textContent?.includes('Release notes'))!
  await act(async () => (opener as HTMLButtonElement).click())
  expect(container.textContent).toContain('git')
  expect(container.textContent).toContain(COMMIT.slice(0, 12))
  expect(container.textContent).toContain('v1.1.0')
  expect(container.textContent).toContain('sha256:7c7c7c7c7c7c')
})

it('Uninstall counts the secrets an earlier version stored that this one no longer declares, and offers to keep them too', async () => {
  const { store } = mount()
  const askUninstall = async (items: readonly PluginSecretStatus[], undeclared: number) => {
    store.listPluginSecrets.mockImplementation(async (pluginId: string) => ({ pluginId, protection: 'test encryption', available: true, items, undeclared }))
    const opener = [...container.querySelectorAll('button[class*="_rowButton_"]')].find((one) => one.textContent?.includes('Word count'))!
    await act(async () => (opener as HTMLButtonElement).click())
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click())
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((one) => one.textContent === 'Uninstall…')!
    await act(async () => item.click())
    return document.querySelector('[role="alertdialog"]')!
  }

  const dialog = await askUninstall([{ name: 'ci', label: 'CI login', kind: 'basic', set: false }], 1)
  expect(dialog.textContent).toContain('A secret an earlier version of it stored is deleted too.')
  const keep = [...dialog.querySelectorAll<HTMLElement>('[role="checkbox"]')].find((one) => one.closest('label')?.textContent?.includes('Keep its stored secret'))!
  await act(async () => keep.click())
  expect(dialog.textContent).toContain('A secret an earlier version of it stored is kept for an install of the same plugin.')
  await act(async () => button('Uninstall', dialog)!.click())
  // The question said nothing of saved data, and the host is told so.
  expect(store.uninstallPlugin).toHaveBeenLastCalledWith('word-count', { keepSecrets: true, expectNoData: true })

  const both = await askUninstall([{ name: 'token', label: 'Test token', kind: 'bearer', set: true }], 2)
  expect(both.textContent).toContain('Its 3 stored secrets, Test token, 2 from earlier versions, are deleted too.')
  await act(async () => button('Uninstall', both)!.click())
  expect(store.uninstallPlugin).toHaveBeenLastCalledWith('word-count', { expectNoData: true })
})

it('Uninstall says that the data the plugin saved goes too, apart from the choice about secrets, only when there is any or it cannot be told', async () => {
  const { store } = mount()
  const askUninstall = async () => {
    const opener = [...container.querySelectorAll('button[class*="_rowButton_"]')].find((one) => one.textContent?.includes('Word count'))
    // Keeping it leaves the plugin's own page open.
    if (opener) await act(async () => (opener as HTMLButtonElement).click())
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click())
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((one) => one.textContent === 'Uninstall…')!
    await act(async () => item.click())
    return document.querySelector('[role="alertdialog"]')!
  }
  const said = (dialog: Element) => [...dialog.querySelectorAll('p')].map((one) => one.textContent).filter((text) => text?.includes('data'))
  const close = async (dialog: Element) => { await act(async () => button('Keep installed', dialog)!.click()) }

  // While it is not known, nothing can be agreed to.
  let answer!: (kept: boolean) => void
  store.pluginDataKept.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
  let dialog = await askUninstall()
  expect(store.pluginDataKept).toHaveBeenCalledWith('word-count')
  expect(button('Uninstall', dialog)?.disabled ?? true).toBe(true)
  await act(async () => answer(true))
  expect(said(dialog)).toEqual(['The data it saved in HarnessDesk is deleted too, for every project.'])
  expect(dialog.querySelectorAll('[role="checkbox"]')).toHaveLength(1)
  await close(dialog)

  dialog = await askUninstall()
  expect(said(dialog)).toEqual([])
  await close(dialog)

  for (const cannotTell of [async () => null, async () => { throw new Error('an older host') }]) {
    store.pluginDataKept.mockImplementationOnce(cannotTell)
    dialog = await askUninstall()
    expect(said(dialog)).toEqual(['Any data it saved in HarnessDesk is deleted too, for every project.'])
    await close(dialog)
  }

  // Told that it goes, nothing is left to refuse.
  store.pluginDataKept.mockImplementationOnce(async () => true)
  dialog = await askUninstall()
  await act(async () => button('Uninstall', dialog)!.click())
  expect(store.uninstallPlugin).toHaveBeenLastCalledWith('word-count', {})
})

it('Uninstall on a plugin’s page asks first, names the stored secrets it deletes, and can keep them (#2768)', async () => {
  const { store } = mount()
  const opener = [...container.querySelectorAll('button[class*="_rowButton_"]')].find((one) => one.textContent?.includes('Word count'))!
  await act(async () => (opener as HTMLButtonElement).click())
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click())
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((one) => one.textContent === 'Uninstall…')!
  await act(async () => item.click())
  expect(store.uninstallPlugin).not.toHaveBeenCalled()

  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Uninstall Word count?')
  expect(store.listPluginSecrets).toHaveBeenCalledWith('word-count')
  expect(dialog.textContent).toContain('Its stored secret, Test token, is deleted too.')
  // The way out names what it keeps, so it is not read as keeping the secret.
  expect(button('Keep installed', dialog)).toBeTruthy()
  const keep = [...dialog.querySelectorAll<HTMLElement>('[role="checkbox"]')].find((one) => one.closest('label')?.textContent?.includes('Keep its stored secret'))!
  expect(keep.getAttribute('aria-checked')).toBe('false')
  await act(async () => keep.click())
  expect(dialog.textContent).toContain('Its stored secret, Test token, is kept for an install of the same plugin.')
  await act(async () => button('Uninstall', dialog)!.click())
  expect(store.uninstallPlugin).toHaveBeenCalledWith('word-count', { keepSecrets: true, expectNoData: true })
})
