import { act, isValidElement, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import type { AppSnapshot } from '../state/store'
import { previewStore } from '../preview/harness'
import { SettingsNavigation } from './SettingsNavigation'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement, root: Root
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })
const renderNavigation = async (node: ReactNode) => {
  act(() => root.render(node))
  await act(async () => { await vi.dynamicImportSettled() })
}
const row = (name: string) => container.querySelector<HTMLButtonElement>(`[data-left-row] button[aria-label="${name}"]`)
const filter = (value: string) => {
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Search settings"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

test('Back and search use the preference groups; selection stays controlled', async () => {
  const select = vi.fn(), back = vi.fn()
  await renderNavigation(<StoreProvider store={previewStore()}>
    <SettingsNavigation section="general" onSection={select} onBack={back} />
  </StoreProvider>)
  expect(row('General')?.getAttribute('aria-current')).toBe('page')
  expect(row('Library')).toBeNull()
  expect(row('Plugins')).toBeNull()
  filter('mute')
  expect(row('Notifications')).not.toBeNull()
  expect(row('General')).toBeNull()
  expect(container.textContent).toContain('The filter hides the open page.')
  act(() => row('Notifications')!.click())
  expect(select).toHaveBeenCalledWith('notifications')
  expect(row('Notifications')?.getAttribute('aria-current')).toBeNull()
  act(() => row('Back')!.click())
  expect(back).toHaveBeenCalledOnce()
})


import { filterSettingsGroups, settingsGroups } from './settings-navigation'

test('the Settings middle keeps preference order across agent capabilities', () => {
  const snapshot = previewStore().getSnapshot()
  const source = snapshot.runtimes[0]!
  const runtime = { ...source, presentation: { ...source.presentation, skillsLabel: 'Commands' },
    capabilities: { ...source.capabilities, extensionStore: false, mcp: false } }
  const groups = settingsGroups(snapshot, runtime)
  expect(groups.map(group => group.label)).toEqual(['Preferences', 'Agents', 'Conversations', 'Access'])
  expect(groups.flatMap(group => group.entries.map(entry => entry.id))).toEqual([
    'profile', 'general', 'appearance', 'notifications', 'phone', 'machines', 'shortcuts',
    'runtimes', 'models', 'lead', 'hooks', 'extensions', 'workspaces', 'history', 'archive', 'storage', 'permissions', 'computer', 'simulator', 'browser',
  ])
  const skills = groups.flatMap(group => group.entries).find(entry => entry.id === 'hooks')!
  expect(skills.label).toBe('Hooks')
  expect(skills.title).toContain(source.presentation.name)
  expect(settingsGroups(snapshot, { ...runtime, capabilities: { ...runtime.capabilities, mcp: true } })
    .flatMap(group => group.entries.map(entry => entry.id))).toContain('extensions')
  expect(filterSettingsGroups(groups, '  MUTE  ').flatMap(group => group.entries.map(entry => entry.id))).toEqual(['notifications'])
  expect(filterSettingsGroups(groups, 'xcode').flatMap(group => group.entries.map(entry => entry.id))).toEqual(['simulator'])
  expect(filterSettingsGroups(groups, 'zzzz')).toEqual([])
})

test('only the Runtimes group names its own destination and each destination has its own icon', () => {
  const snapshot = previewStore().getSnapshot()
  const groups = settingsGroups(snapshot, snapshot.runtimes[0]!)
  const entries = groups.flatMap(group => group.entries)

  for (const group of groups) {
    expect(group.entries.filter(entry => entry.label === group.label).map(entry => entry.id))
      .toEqual([])
  }
  const iconTypes = entries.map(entry => {
    expect(isValidElement(entry.icon)).toBe(true)
    return (entry.icon as ReactElement).type
  })
  expect(new Set(iconTypes).size).toBe(entries.length)
})

test('the rail and search keys navigate without changing the search text', async () => {
  const select = vi.fn(), back = vi.fn()
  await renderNavigation(<StoreProvider store={previewStore()}>
    <SettingsNavigation section="general" onSection={select} onBack={back} />
  </StoreProvider>)
  const key = (target: HTMLElement, value: string) => act(() => target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })))
  row('Back')!.focus()
  key(row('Back')!, 'ArrowDown')
  expect(document.activeElement).toBe(row('Account'))
  key(row('Account')!, 'ArrowDown')
  expect(document.activeElement).toBe(row('General'))
  key(row('General')!, 'ArrowDown')
  expect(document.activeElement).toBe(row('Appearance'))
  key(row('Appearance')!, 'Enter')
  expect(select).toHaveBeenCalledWith('appearance')
  expect(row('General')!.getAttribute('aria-current')).toBe('page')
  const search = container.querySelector<HTMLInputElement>('input[aria-label="Search settings"]')!
  search.focus()
  key(search, 'ArrowDown')
  expect(document.activeElement).toBe(row('Account'))
  expect(select).toHaveBeenCalledOnce()
  filter('appearance')
  key(search, 'ArrowDown')
  expect(document.activeElement).toBe(row('Appearance'))
  search.focus()
  key(search, 'Enter')
  expect(select).toHaveBeenCalledTimes(2)
  expect(select).toHaveBeenLastCalledWith('appearance')
})


test('navigation keeps its groups and labels before and after the runtime read', async () => {
  const store = previewStore()
  const loaded = store.getSnapshot()
  let snapshot: AppSnapshot = { ...loaded, runtimes: [], activeRuntime: null }
  const listeners = new Set<() => void>()
  Object.assign(store, { getSnapshot: () => snapshot, subscribe: (listener: () => void) => {
    listeners.add(listener); return () => listeners.delete(listener)
  } })
  await renderNavigation(<StoreProvider store={store}>
    <SettingsNavigation section="general" onSection={() => {}} onBack={() => {}} />
  </StoreProvider>)
  const labels = () => [...container.querySelectorAll('[data-left-row] button')].map(one => one.textContent)
  const before = labels()
  expect(row('Skills')).toBeNull()
  expect(row('Hooks')).not.toBeNull()
  expect(row('Extensions')).not.toBeNull()
  act(() => {
    snapshot = { ...loaded, runtimes: loaded.runtimes.map(runtime => ({ ...runtime,
      presentation: { ...runtime.presentation, skillsLabel: 'Skills & commands' },
      capabilities: { ...runtime.capabilities, mcp: false, extensionStore: false },
    })) }
    listeners.forEach(listener => listener())
  })
  expect(labels()).toEqual(before)
})


test('legacy command details keep the parent Runtimes navigation selected', async () => {
  await renderNavigation(<StoreProvider store={previewStore()}><SettingsNavigation section="skills" onSection={() => {}} onBack={() => {}} /></StoreProvider>)
  expect(row('Runtimes')?.getAttribute('aria-current')).toBe('page')
  expect(row('Skills')).toBeNull()
})


test('search finds the Lead page by the rows it holds', async () => {
  await renderNavigation(<StoreProvider store={previewStore({ leadAvailable: true })}>
    <SettingsNavigation section="general" onSection={vi.fn()} onBack={vi.fn()} />
  </StoreProvider>)
  for (const word of ['mention', 'autonomy', 'memory', 'reminder', 'morning brief', 'quiet hours', 'scheduled', 'triggers', 'rules', 'stuck', 'deadline', 'spending limit', 'runs on', 'away', 'always allowed', 'morning summary']) {
    filter(word)
    expect(row('Lead'), word).not.toBeNull()
  }
})

test('disabled features stay discoverable and Back/search sit outside the scrolling list', async () => {
  await renderNavigation(<StoreProvider store={previewStore({ leadAvailable: false, phoneLink: false })}>
    <SettingsNavigation section="phone" onSection={vi.fn()} onBack={vi.fn()} />
  </StoreProvider>)
  expect(row('Lead')).not.toBeNull()
  expect(row('Mobile')).not.toBeNull()
  const list = container.querySelector('[data-left-settings-list]')!
  expect(list).not.toBeNull()
  expect(list.contains(row('Back'))).toBe(false)
  expect(list.contains(container.querySelector('input[aria-label="Search settings"]'))).toBe(false)
})


test('every Settings destination uses the shared animated glyph facade', async () => {
  await renderNavigation(<StoreProvider store={previewStore()}>
    <SettingsNavigation section="general" onSection={vi.fn()} onBack={vi.fn()} />
  </StoreProvider>)
  const snapshot = previewStore().getSnapshot()
  for (const entry of settingsGroups(snapshot, snapshot.runtimes[0]!).flatMap(group => group.entries)) {
    expect(row(entry.label)?.querySelector('svg')?.getAttribute('data-glyph'), entry.label).toBe('animated')
  }
})

test('feature search finds disabled services by enablement and nearby-phone language', async () => {
  await renderNavigation(<StoreProvider store={previewStore({ leadAvailable: false, phoneLink: false })}>
    <SettingsNavigation section="general" onSection={vi.fn()} onBack={vi.fn()} />
  </StoreProvider>)
  const matches = () => [...container.querySelectorAll<HTMLButtonElement>('[data-left-settings-list] [data-left-row] button')].map(button => button.getAttribute('aria-label'))
  for (const query of ['enable', 'disable', 'feature', 'features']) {
    filter(query)
    expect(matches(), query).toEqual(['Mobile', 'Lead'])
  }
  for (const query of ['mobile', 'nearby', 'relay', 'pairing', 'enable phone', 'disable mobile']) {
    filter(query)
    expect(matches(), query).toEqual(['Mobile'])
  }
  filter('phone')
  expect(matches()).toContain('Mobile')
  for (const query of ['connect a phone', 'add a phone', 'iphone', 'use apps']) {
    filter(query)
    expect(matches(), query).toContain('Mobile')
  }
  filter('enable lead')
  expect(matches()).toEqual(['Lead'])
})


test('does not mark a dated blocked runtime as current without Host time', async () => {
  const original = previewStore().getSnapshot()
  const runtime = original.runtimes[0]!
  const now = Date.now()
  const snapshot = { ...original, runtimes: [runtime], accountsByRuntime: { [runtime.id]: { accounts: [{ kind: 'oauth', label: 'test@example.com' }] } }, usage: [{ runtime: runtime.id, account: 'test@example.com', plan: null, lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 100, windowMinutes: 300, resetsAt: now + 60_000 }], credits: null, spend: null, reached: 'weekly', fetchedAt: now, staleAfterMs: 120_000, error: null }] } as unknown as typeof original
  const entry = settingsGroups(snapshot, runtime, null).flatMap(group => group.entries).find(row => row.id === 'runtimes')!
  expect(entry.state).not.toBe('limit')
  const store = previewStore(snapshot)
  vi.spyOn(store, 'hostTime').mockReturnValue(null)
  await renderNavigation(<StoreProvider store={store}><SettingsNavigation section="general" onSection={() => {}} onBack={() => {}} /></StoreProvider>)
  expect(row('Runtimes')?.querySelector('[data-state="limit"]')).toBeNull()
  vi.restoreAllMocks()
})
