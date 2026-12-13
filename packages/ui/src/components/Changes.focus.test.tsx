import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionKey } from '@harnessdesk/protocol'
import { PaneProvider, StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { requestChangesFocus } from '../lib/changes-reveal'
import { ChangesView } from './Details'

/**
 * ⇧⌘D opened Changes and left the keyboard in the message box, so reading the
 * changed files meant Tabbing through the composer and the panel's header
 * first (#2398). The key now lands on the file list, and Escape from the list
 * gives the keyboard back.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => { vi.restoreAllMocks() })

const KEY = 'agent:one' as SessionKey

const mount = async () => {
  const request = vi.fn(async (method: string) => method === 'git/status'
    ? { root: '/fixture', branch: 'main', ahead: 0, behind: 0, files: [
      { path: 'src/a.ts', status: 'modified', staged: false },
      { path: 'src/b.ts', status: 'modified', staged: false },
    ] }
    : { diff: '' })
  const snapshot = { ...emptySnapshot(), workspace: { path: '/fixture', name: 'Fixture', lastOpenedAt: 1 } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, focusPane: vi.fn(), notice: vi.fn(), transport: { request } } as unknown as AppStore
  const host = document.createElement('div'); document.body.append(host)
  const composer = document.createElement('textarea'); document.body.append(composer)
  const root = createRoot(host)
  composer.focus()
  requestChangesFocus(KEY, composer)
  await act(async () => root.render(<StoreProvider store={store}>
    <PaneProvider scope={{ paneId: 'main', view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}><ChangesView /></PaneProvider>
  </StoreProvider>))
  return { host, composer, unmount: async () => { await act(async () => root.unmount()); host.remove(); composer.remove() } }
}

it('lands the keyboard on the first changed file, and Escape there returns it to the message box', async () => {
  const { host, composer, unmount } = await mount()
  try {
    const first = [...host.querySelectorAll<HTMLElement>('[data-slot="inspector-row"]')].find(row => row.textContent?.includes('a.ts'))!
    expect(document.activeElement).toBe(first)
    await act(async () => { first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(composer)
  } finally { await unmount() }
})

it('acts on one press once: a Changes view mounted later leaves the focus alone', async () => {
  const first = await mount()
  await first.unmount()
  const outside = document.createElement('button'); document.body.append(outside); outside.focus()
  const { host, unmount } = await (async () => {
    const request = vi.fn(async (method: string) => method === 'git/status'
      ? { root: '/fixture', branch: 'main', ahead: 0, behind: 0, files: [{ path: 'c.ts', status: 'modified', staged: false }] } : { diff: '' })
    const snapshot = { ...emptySnapshot(), workspace: { path: '/fixture', name: 'Fixture', lastOpenedAt: 1 } }
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, focusPane: vi.fn(), notice: vi.fn(), transport: { request } } as unknown as AppStore
    const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
    await act(async () => root.render(<StoreProvider store={store}>
      <PaneProvider scope={{ paneId: 'main', view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}><ChangesView /></PaneProvider>
    </StoreProvider>))
    return { host, unmount: async () => { await act(async () => root.unmount()); host.remove() } }
  })()
  try {
    expect(host.textContent).toContain('c.ts')
    expect(document.activeElement).toBe(outside)
  } finally { await unmount(); outside.remove() }
})

it('mid-merge, lands on a file staged for the merge when that is all there is', async () => {
  const request = vi.fn(async (method: string) => method === 'git/status'
    ? { root: '/fixture', branch: 'main', ahead: 0, behind: 0, concluding: 'merge', files: [{ path: 'merged.ts', status: 'modified', staged: true }] }
    : method === 'git/concludingMessage' ? { message: null } : { diff: '' })
  const snapshot = { ...emptySnapshot(), workspace: { path: '/fixture', name: 'Fixture', lastOpenedAt: 1 } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, focusPane: vi.fn(), notice: vi.fn(), transport: { request } } as unknown as AppStore
  const host = document.createElement('div'); document.body.append(host)
  const composer = document.createElement('textarea'); document.body.append(composer)
  const root = createRoot(host)
  composer.focus()
  requestChangesFocus(KEY, composer)
  try {
    await act(async () => root.render(<StoreProvider store={store}>
      <PaneProvider scope={{ paneId: 'main', view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}><ChangesView /></PaneProvider>
    </StoreProvider>))
    expect(host.textContent).toContain('Staged for the merge')
    const row = [...host.querySelectorAll<HTMLElement>('[data-slot="inspector-row"]')].find(one => one.textContent?.includes('merged.ts'))!
    expect(document.activeElement).toBe(row)
    await act(async () => { row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(composer)
  } finally { await act(async () => root.unmount()); host.remove(); composer.remove() }
})
