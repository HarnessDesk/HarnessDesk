;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import type { FoundRepository, ProjectRepositories } from '@harnessdesk/protocol'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { RepositoriesFound } from './RepositoriesFound'

/** What the host finds in a folder of three repositories, in the order it lists them (by name). */
const THREE: readonly FoundRepository[] = [
  { path: '/acme/api', folder: 'api', branch: 'feature/login' },
  { path: '/acme/billing', folder: 'billing', branch: null },
  { path: '/acme/web', folder: 'web', branch: 'main' },
]
const folder = (found: readonly FoundRepository[] = THREE, decided = false): ProjectRepositories =>
  ({ anchor: '/acme', kind: 'folder', members: [], found, decided })
const saved = (paths: readonly string[]): ProjectRepositories => ({
  anchor: '/acme', kind: 'folder', decided: true, found: [],
  members: paths.map(path => ({ path, folder: path.split('/').at(-1)! })),
})

type Params = { root: string; paths?: string[] }
const fakeStore = (read: (root: string) => ProjectRepositories | Promise<ProjectRepositories>) => {
  const request = vi.fn(async (method: string, params: Params) =>
    method === 'workspace/repositories/set' ? saved(params.paths ?? []) : read(params.root))
  const snapshot = emptySnapshot()
  return { request, store: { getSnapshot: () => snapshot, subscribe: () => () => {}, transport: { request } } as unknown as AppStore }
}

let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = '' })

const show = (store: AppStore, at: string | null) => act(async () => root.render(
  <StoreProvider store={store}><RepositoriesFound root={at} /></StoreProvider>))
const frame = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const switches = () => [...document.querySelectorAll<HTMLElement>('[role="switch"]')]
const switchNamed = (name: string) => switches().find(one => one.getAttribute('aria-label') === name)!
const buttonNamed = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(one => one.textContent === name)!
const writes = (request: ReturnType<typeof fakeStore>['request']) => request.mock.calls.filter(([method]) => method === 'workspace/repositories/set')
const escape = () => act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
const clickOutside = () => act(async () => {
  const overlay = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]')!
  overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  overlay.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
  overlay.click()
})

it('asks once, links the switched-on repositories, and is gone after Open project', async () => {
  const { request, store } = fakeStore(() => folder())
  await show(store, '/acme')
  await frame()
  expect(request).toHaveBeenCalledWith('workspace/repositories/read', { root: '/acme' })
  expect(dialog()?.querySelector('[data-slot="dialog-title"]')?.textContent).toBe('3 repositories found')
  expect(switches().map(one => one.getAttribute('aria-label'))).toEqual(['api', 'billing', 'web'])
  expect(switches().map(one => one.getAttribute('aria-checked'))).toEqual(['true', 'true', 'true'])
  expect(dialog()?.textContent).toContain('main')
  expect(dialog()?.textContent).toContain('feature/login')
  await act(async () => switchNamed('billing').click())
  expect(switchNamed('billing').getAttribute('aria-checked')).toBe('false')
  await act(async () => buttonNamed('Open project').click())
  await frame()
  expect(request).toHaveBeenCalledWith('workspace/repositories/set', { root: '/acme', paths: ['/acme/api', '/acme/web'] })
  expect(writes(request)).toHaveLength(1)
  expect(dialog()).toBeNull()
})

it('does not ask when the folder is already decided, is a repository, or holds fewer than two', async () => {
  const decided = fakeStore(() => folder(THREE, true))
  await show(decided.store, '/acme')
  await frame()
  expect(decided.request).toHaveBeenCalledWith('workspace/repositories/read', { root: '/acme' })
  expect(dialog()).toBeNull()

  const repository = fakeStore(() => ({ anchor: '/acme', kind: 'repository', members: [], found: THREE, decided: false }))
  await show(repository.store, '/acme')
  await frame()
  expect(repository.request).toHaveBeenCalledWith('workspace/repositories/read', { root: '/acme' })
  expect(dialog()).toBeNull()

  const one = fakeStore(() => folder(THREE.slice(0, 1)))
  await show(one.store, '/acme')
  await frame()
  expect(one.request).toHaveBeenCalledWith('workspace/repositories/read', { root: '/acme' })
  expect(dialog()).toBeNull()

  const none = fakeStore(() => folder())
  await show(none.store, null)
  await frame()
  expect(none.request).not.toHaveBeenCalled()
  expect(dialog()).toBeNull()
})

it('Not now saves an empty list and closes', async () => {
  const { request, store } = fakeStore(() => folder())
  await show(store, '/acme')
  await frame()
  await act(async () => buttonNamed('Not now').click())
  await frame()
  expect(request).toHaveBeenCalledWith('workspace/repositories/set', { root: '/acme', paths: [] })
  expect(dialog()).toBeNull()
})

it('keeps Open project off while nothing is switched on', async () => {
  const { request, store } = fakeStore(() => folder())
  await show(store, '/acme')
  await frame()
  expect(buttonNamed('Open project').disabled).toBe(false)
  for (const name of ['api', 'billing', 'web']) await act(async () => switchNamed(name).click())
  expect(switches().map(one => one.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false'])
  expect(buttonNamed('Open project').disabled).toBe(true)
  await act(async () => buttonNamed('Open project').click())
  expect(writes(request)).toHaveLength(0)
  await act(async () => switchNamed('web').click())
  expect(buttonNamed('Open project').disabled).toBe(false)
})

it('leaves the question undecided when it is closed with Escape or a click outside, and does not ask again for that folder meanwhile', async () => {
  const { request, store } = fakeStore(() => folder())
  await show(store, '/acme')
  await frame()
  expect(dialog()).not.toBeNull()
  await escape()
  await frame()
  expect(dialog()).toBeNull()
  expect(writes(request)).toHaveLength(0)

  // Re-rendered with the same folder (as any change elsewhere in the window does), it stays put.
  await show(store, '/acme')
  await frame()
  expect(dialog()).toBeNull()

  // Opening the folder again asks again, and a click outside answers no more than Escape did.
  await show(store, null)
  await show(store, '/acme')
  await frame()
  expect(dialog()).not.toBeNull()
  await clickOutside()
  await frame()
  expect(dialog()).toBeNull()
  expect(writes(request)).toHaveLength(0)
})

it('asks again on a later start, because nothing was decided', async () => {
  const first = fakeStore(() => folder())
  await show(first.store, '/acme')
  await frame()
  await escape()
  await frame()
  expect(dialog()).toBeNull()
  await act(async () => root.unmount())
  root = createRoot(host)
  // A later start is a new window with a new store, and the host still says nothing was decided.
  const later = fakeStore(() => folder())
  await show(later.store, '/acme')
  await frame()
  expect(dialog()?.querySelector('[data-slot="dialog-title"]')?.textContent).toBe('3 repositories found')
})

it('stays open with the reason when the save fails, and saves on the next try', async () => {
  const { request, store } = fakeStore(() => folder())
  request.mockImplementationOnce(async () => folder()).mockImplementationOnce(async () => { throw new Error('The folder did not answer.') })
  await show(store, '/acme')
  await frame()
  await act(async () => buttonNamed('Open project').click())
  await frame()
  expect(dialog()).not.toBeNull()
  expect(dialog()?.textContent).toContain('The folder did not answer.')
  expect(buttonNamed('Open project').disabled).toBe(false)
  await act(async () => buttonNamed('Open project').click())
  await frame()
  expect(dialog()).toBeNull()
})

it('names no agent and no runtime', async () => {
  const { store } = fakeStore(() => folder())
  await show(store, '/acme')
  await frame()
  expect(dialog()?.textContent).toContain('Choose the repositories that make up this project. You can change this later on the project page.')
  expect(dialog()?.textContent).not.toMatch(/codex|claude|cursor/i)
})
