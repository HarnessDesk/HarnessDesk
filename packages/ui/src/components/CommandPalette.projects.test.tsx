import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { SessionSummary } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { CommandPalette } from './CommandPalette'

/**
 * The palette finds a project, not only the conversations inside it (#2352).
 * Typing a project's name used to surface its conversations through their
 * folder and never the project itself, so there was no way to go there.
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

const summary = (id: string, cwd: string, updatedAt: number): SessionSummary => ({
  id,
  runtime: 'codex',
  title: `Work ${id}`,
  preview: '',
  cwd,
  status: { type: 'notLoaded' },
  createdAt: 1,
  updatedAt,
  git: null,
  repo: null,
}) as unknown as SessionSummary

const history = [
  summary('a1', '/work/acme-site', 300),
  summary('a2', '/work/acme-site', 200),
  summary('b1', '/work/notes', 100),
]

const mount = async (openWorkspace = vi.fn(async () => true), overrides: Partial<AppSnapshot> = {}): Promise<void> => {
  const snapshot = { ...emptySnapshot(), status: 'open', runtimes: [], history, historyIdentity: history, ...overrides } as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadAgents: async () => {},
    transport: { request: vi.fn(async () => ({ data: [], nextCursor: null })) },
    openSession: vi.fn(async () => {}),
    openWorkspace,
  } as unknown as AppStore
  const host = { close: vi.fn(), chooseFolder: () => {}, openSettings: () => {}, openUsage: () => {}, openAgents: () => {}, openFrontDoor: () => {} }
  await act(async () => {
    root.render(<StoreProvider store={store}><CommandPalette host={host} /></StoreProvider>)
  })
}

const type = (value: string): void => {
  const field = document.body.querySelector<HTMLInputElement>('[aria-label="Command palette"] input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const groups = (): string[] =>
  [...document.body.querySelectorAll('[aria-label="Command palette"] [data-menu-group]')].map((one) => one.textContent?.trim() ?? '')

it('lists a project under Projects when its name is typed, ahead of its conversations', async () => {
  await mount()
  type('acme')
  expect(groups()).toContain('Projects')
  const rows = [...document.body.querySelectorAll('[aria-label="Command palette"] [role="option"]')].map((one) => one.textContent ?? '')
  expect(rows[0]).toContain('acme-site')
  expect(rows[0]).toContain('2 conversations')
})

it('opens the project as the working folder when it is picked', async () => {
  const openWorkspace = vi.fn(async () => true)
  await mount(openWorkspace)
  type('notes')
  const option = [...document.body.querySelectorAll<HTMLElement>('[aria-label="Command palette"] [role="option"]')].find((one) => one.textContent?.includes('1 conversation'))
  expect(option).toBeDefined()
  act(() => option!.click())
  expect(openWorkspace).toHaveBeenCalledWith('/work/notes', { chosen: true })
})

it('offers a Projects filter that holds only projects', async () => {
  await mount()
  const tab = [...document.body.querySelectorAll<HTMLElement>('[aria-label="Command palette"] [data-palette-tab="Projects"]')][0]
  expect(tab).toBeDefined()
  act(() => tab!.click())
  const rows = [...document.body.querySelectorAll('[aria-label="Command palette"] [role="option"]')].map((one) => one.textContent ?? '')
  expect(rows).toHaveLength(2)
  expect(rows.every((text) => /conversations?/.test(text))).toBe(true)
})


for (const kind of ['folder', 'repository']) it(`reopens the recorded alias for an already open ${kind}`, async () => {
  const openWorkspace = vi.fn(async () => true)
  const opened = { path: '/links/notes', name: 'notes', lastOpenedAt: 1,
    ...(kind === 'folder' ? { realPath: '/work/notes' } : { checkoutRoot: '/work/notes' }) }
  const unrelated = { path: '/links/other', realPath: '/work/other', name: 'other', lastOpenedAt: 2 }
  await mount(openWorkspace, { workspaces: [unrelated, opened] })
  type('notes')
  const option = [...document.body.querySelectorAll<HTMLElement>('[aria-label="Command palette"] [role="option"]')].find(one => one.textContent?.includes('1 conversation'))
  expect(option).toBeDefined()
  act(() => option!.click())
  expect(openWorkspace).toHaveBeenCalledExactlyOnceWith('/links/notes', { chosen: true })
})


it('names search conversations after the surviving clone when the former home is gone (#2519)', async () => {
  const origin = 'github.com/acme/shop'
  const rows = [
    { ...summary('old', '/repo/shop-old', 10), createdAt: 1,
      repo: { root: '/repo/shop-old', worktree: false, origin } },
    { ...summary('live', '/repo/shop-current', 20), title: 'Surviving thread', createdAt: 20,
      repo: { root: '/repo/shop-current', worktree: false, origin } },
  ] as SessionSummary[]
  await mount(undefined, { history: rows, historyIdentity: rows, foldersGone: new Map([['/repo/shop-old', 'Folder removed']]) })
  type('Surviving thread')
  const row = [...document.body.querySelectorAll('[aria-label="Command palette"] [role="option"]')]
    .find(one => one.textContent?.includes('Surviving thread'))
  expect(row).toBeDefined()
  expect(row?.textContent).toContain('shop-current')
  expect(row?.textContent).not.toContain('shop-old')
})
