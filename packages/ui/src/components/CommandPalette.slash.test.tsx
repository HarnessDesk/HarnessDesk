import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { CommandPalette } from './CommandPalette'
import '../panels/builtins'

/**
 * A word typed into the palette finds the app's own action before a slash
 * command. "History" led with /history and "Terminal" with the agent's
 * /terminal, so Enter put a message in the box rather than opening the view,
 * and an agent's command, under "Commands", read as one of the app's
 * (mara-48, kenji-55).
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

const openFlows = vi.fn()
const mount = async (): Promise<void> => {
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [],
    workspace: { path: '/repo', name: 'repo' },
    skills: [
      { name: 'review', description: 'Review the branch.' },
      { name: 'audit', description: 'Inspect history for regressions.' },
    ],
  } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadAgents: async () => {},
    transport: { request: vi.fn(async () => ({ data: [], nextCursor: null })) },
    notice: vi.fn(),
    refreshWorkspaceGit: vi.fn(async () => {}),
  } as unknown as AppStore
  const host = { close: () => {}, chooseFolder: () => {}, openSettings: () => {}, openUsage: () => {}, openAgents: () => {}, openTeams: () => {}, openFlows, openFrontDoor: () => {} }
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <CommandPalette host={host} />
      </StoreProvider>,
    )
  })
}

const type = async (value: string): Promise<void> => {
  const input = document.body.querySelector('[aria-label="Command palette"] input') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const options = (): string[] => [...document.body.querySelectorAll('[role="option"]')].map(node => node.textContent ?? '')
const highlighted = (): string => document.body.querySelector('[role="option"][aria-selected="true"]')?.textContent ?? ''

it('puts a History name match before description matches and highlights the matching letters', async () => {
  await mount()
  await type('History')
  expect(highlighted()).toBe('/history')
  const rows = options()
  const slash = rows.findIndex(row => row.startsWith('/history'))
  expect(slash).toBe(0)
  expect(rows).toEqual(expect.arrayContaining([expect.stringContaining('Show Repository'), expect.stringContaining('/audit')]))
  expect(document.body.querySelector('[role="option"][aria-selected="true"] b')?.textContent).toBe('history')
})

it('puts Show Terminal first for "Terminal", above the /terminal command', async () => {
  await mount()
  await type('Terminal')
  expect(highlighted()).toContain('Terminal')
  expect(highlighted()).not.toContain('/terminal')
  const command = [...document.body.querySelectorAll('[role="option"]')].find(row => row.textContent?.startsWith('/terminal'))
  expect(command?.matches('[data-described]')).toBe(true)
  expect(command?.querySelector('[data-palette-result-meta]')?.textContent).toContain('Open a terminal')
})

it('marks the agent’s commands as messages to it, and keeps the app’s under Commands', async () => {
  await mount()
  const rowOf = (label: string) => [...document.body.querySelectorAll('[role="listbox"] > div')]
    .find(row => row.querySelector('[role="option"]')?.textContent?.startsWith(label))!
  await type('review')
  expect(rowOf('/review').textContent).toContain('Messages to the agent')
  expect(rowOf('/review').querySelector('[role="option"]')?.getAttribute('title')).toContain('send to the agent')
  await type('/hist')
  expect(highlighted()).toContain('/history')
  expect(rowOf('/history').textContent).toContain('Commands')
  expect(document.body.querySelector('[role="listbox"]')?.textContent).not.toContain('Messages to the agent')
})

it('still leads with a slash command when the query starts with a slash', async () => {
  await mount()
  await type('/term')
  expect(highlighted()).toContain('/terminal')
})

/** Every sidebar destination answers to its sidebar word, first (mara-69). */
it.each([
  ['Flows', 'Flows'],
  ['Teams', 'Show Teams'],
  ['Agents', 'Agents'],
  ['Dashboard', 'Dashboard'],
  ['Customize', 'Customize'],
])('leads "%s" with the sidebar destination', async (word, label) => {
  await mount()
  await type(word)
  expect(highlighted().startsWith(label)).toBe(true)
})

it('opens the Flows library from "Flows", not New Team (mara-69)', async () => {
  openFlows.mockClear()
  await mount()
  await type('Flows')
  expect(highlighted()).not.toContain('Start with a team')
  const flows = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(node => node.textContent?.startsWith('Flows'))!
  await act(async () => flows.click())
  expect(openFlows).toHaveBeenCalledTimes(1)
})

it.each(['add project', 'new project'])('leads "%s" with opening a project folder', async word => {
  await mount()
  await type(word)
  expect(highlighted()).toContain('Open a project folder…')
})
