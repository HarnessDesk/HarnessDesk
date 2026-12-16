import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type SessionSummary } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { fixedSubject } from '../state/workbench'
import { destinationOf } from '../state/destinations'
import '../panels/builtins'
import { CommandPalette } from './CommandPalette'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  localStorage.clear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const RECENT: SessionSummary = {
  id: sessionId('flaky-check'),
  runtime: runtimeId('sample-agent'),
  title: 'Pin the flaky inventory check',
  preview: 'Inspect the repeated failure',
  cwd: '/repo/storefront',
  status: { type: 'notLoaded' },
  createdAt: 1,
  updatedAt: 20,
}

const mount = async (patch: Partial<AppSnapshot> = {}) => {
  const request = vi.fn(async () => ({ data: [], nextCursor: null }))
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [{
      id: 'sample-agent',
      name: 'Sample agent',
      presentation: { name: 'Sample agent' },
      capabilities: { searchHistory: false },
    } as AppSnapshot['runtimes'][number]],
    history: [RECENT],
    ...patch,
  } as AppSnapshot
  const store = {
    subscribe: () => () => {},
    refreshWorkspaceGit: vi.fn(async () => {}),
    getSnapshot: () => snapshot,
    loadAgents: async () => {},
    transport: { request },
    openSession: vi.fn(async () => {}),
    openTeamRoom: vi.fn(),
  } as unknown as AppStore
  const host = {
    close: vi.fn(),
    chooseFolder: vi.fn(),
    openSettings: vi.fn(),
    openUsage: vi.fn(),
    openAgents: vi.fn(),
    openTeams: vi.fn(),
    openFrontDoor: vi.fn(),
  }
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <CommandPalette host={host} />
      </StoreProvider>,
    )
  })
  return { host, store }
}

const palette = (): HTMLElement => {
  const panel = document.body.querySelector<HTMLElement>('[aria-label="Command palette"]')
  if (!panel) throw new Error('no command palette')
  return panel
}

const type = (value: string): void => {
  const field = palette().querySelector<HTMLInputElement>('input')
  if (!field) throw new Error('no palette input')
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('shows Recents before Actions and names the current panel actions', async () => {
  const { host } = await mount()
  const panel = palette()
  expect([...panel.querySelectorAll('[data-menu-group]')].map((label) => label.textContent)).toEqual(['Recents', 'Actions'])
  expect(panel.textContent).toContain('Pin the flaky inventory check')
  const labels = [...panel.querySelectorAll<HTMLElement>('[role="option"] [data-palette-result-title]')].map((title) => title.textContent)
  expect(labels).toContain('Show Teams')
  expect(labels).toContain('Show Details')
  expect(labels).not.toContain('Show Activity')
  expect(labels).toContain('Show Browser')
  expect(labels).toContain('Show Terminal')
  expect(labels).toContain('Show Repository')
  expect(labels).toContain('Show Changes')
  // The session's sub-agent panel, named apart from the Agents page below it.
  expect(labels).toContain('Show Sub-agents')
  expect(labels).not.toContain('Show Agents')
  expect(labels).toContain('Agents')
  expect(labels).not.toContain('Teams')
  expect(labels).not.toContain('Activity')
  expect(labels).not.toContain('Trajectory')
  expect(labels).not.toContain('Show room')
  expect(labels).not.toContain('Show background tasks')
  expect(labels).not.toContain('Show trajectory')
  expect(labels).not.toContain('Show activity')
  const teams = [...panel.querySelectorAll<HTMLElement>('[role="option"]')].find((row) => row.querySelector('[data-palette-result-title]')?.textContent === 'Show Teams')
  expect(teams).toBeTruthy()
  act(() => teams!.click())
  expect(host.openTeams).toHaveBeenCalledOnce()
})

it('uses the Agents door line glyph for the Agents panel action', async () => {
  await mount()
  const row = [...palette().querySelectorAll<HTMLElement>('[role="option"]')].find((candidate) =>
    candidate.querySelector('[data-palette-result-title]')?.textContent?.toLowerCase() === 'show sub-agents',
  )
  expect(row).toBeTruthy()
  expect(row!.querySelector('[data-palette-result-icon] [data-slot="icon-tile"]')).toBeNull()
  expect(row!.querySelector('[data-palette-result-icon] svg')?.getAttribute('class')).toContain('lucide-bot')
})

it('keeps the worktree and team chooser explanations on hover', async () => {
  await mount({ workspace: { path: '/repo/storefront' } as AppSnapshot['workspace'] })
  const rowFor = (label: string): HTMLElement => {
    const row = [...palette().querySelectorAll<HTMLElement>('[role="option"]')].find((candidate) =>
      candidate.querySelector('[data-palette-result-title]')?.textContent === label,
    )
    if (!row) throw new Error(`no palette row for ${label}`)
    return row
  }

  const worktree = rowFor('New worktree…')
  expect(worktree.querySelector('[data-palette-result-meta]')).toBeNull()
  expect(worktree.getAttribute('title')).toBe('Its own checkout, on its own branch')

  const team = rowFor('Start with a team')
  expect(team.querySelector('[data-palette-result-meta]')).toBeNull()
  expect(team.getAttribute('title')).toBe('Choose a shape this project ships')
})

// UX round 12-15: a command's description is cut to fit its row, and hover gave nothing more.
it('gives a command its whole description on hover', async () => {
  await mount({ workspace: { path: '/repo/storefront', git: { branch: 'main' } } as AppSnapshot['workspace'] })
  type('/race')
  const row = [...palette().querySelectorAll<HTMLElement>('[role="option"]')].find(one => one.querySelector('[data-palette-result-title]')?.textContent === '/race')!
  expect(row.getAttribute('title')).toBe('Open Side by side: two attempts at one task, with agents you choose there')
})

it('filters by type and presents session titles before their secondary agent and project', async () => {
  await mount()
  const panel = palette()
  expect([...panel.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual([
    'All', 'Sessions', 'Projects', 'Teams', 'Agents', 'Files', 'Commands',
  ])
  type('flaky')
  const sessionTab = [...panel.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) => tab.textContent === 'Sessions')
  expect(sessionTab).toBeTruthy()
  act(() => sessionTab!.click())
  const row = panel.querySelector<HTMLElement>('[data-palette-result]')
  expect(row).not.toBeNull()
  const title = row?.querySelector<HTMLElement>('[data-palette-result-title]')
  expect(title?.textContent).toBe('Pin the flaky inventory check')
  expect(title?.getAttribute('data-ink')).toBe('primary')
  expect(title?.querySelector('b')?.textContent).toBe('flaky')
  expect(row?.querySelector('[data-palette-result-meta]')?.textContent).toBe('Sample · storefront')
  expect(row?.querySelector('[data-palette-result-meta]')?.getAttribute('data-ink')).toBe('secondary')
  expect(title?.compareDocumentPosition(row!.querySelector('[data-palette-result-meta]')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  expect(row?.textContent).toBe('Pin the flaky inventory checkSample · storefront')
})

it('keeps type tabs, the tool-output filter, and keyboard hints in the palette chrome', async () => {
  await mount()
  const panel = palette()
  const filter = panel.querySelector<HTMLElement>('[aria-label="Include tool output"]')
  expect(filter).not.toBeNull()
  expect(filter?.getAttribute('aria-pressed')).toBe('false')
  act(() => filter!.click())
  expect(filter?.getAttribute('aria-pressed')).toBe('true')
  expect(panel.textContent).toContain('Close')
  expect(panel.textContent).toContain('Esc')
  expect(panel.textContent).toContain('Change type')
  expect(panel.textContent).toContain('←→')
  expect(panel.textContent).toContain('Open')
  expect(panel.textContent).toContain('↵')
})

it('lists Teams results under the Teams type and opens the selected team', async () => {
  const team = { id: 'team-retry', name: 'Fix flaky retries', root: '/repo/storefront', updatedAt: 20 }
  const { store } = await mount({ teams: new Map([['team-retry', team]]) as never })
  const panel = palette()
  const teamsTab = [...panel.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) => tab.textContent === 'Teams')
  expect(teamsTab).toBeTruthy()
  act(() => teamsTab!.click())
  const result = [...panel.querySelectorAll<HTMLElement>('[role="option"]')].find((row) => row.textContent?.includes('Fix flaky retries'))
  expect(result).toBeTruthy()
  act(() => result!.click())
  expect(store.openTeamRoom).toHaveBeenCalledWith('team-retry')
})

it('offers Hide Terminal while the terminal shows, and never a second Show beside it', async () => {
  const base = emptySnapshot().workbench
  const subject = fixedSubject(base.main)!
  await mount({ workbench: { ...base, frameTools: { ...base.frameTools, [subject]: { tool: 'terminal', mode: 'terminal', open: true } } } } as Partial<AppSnapshot>)
  const labels = [...palette().querySelectorAll<HTMLElement>('[role="option"] [data-palette-result-title]')].map((title) => title.textContent)
  expect(labels).toContain('Hide Terminal')
  expect(labels).not.toContain('Show Terminal')
})

/* A removed worktree's conversation has no folder for a shell: Show Terminal
   failed there with a general refusal that then followed the person into a
   healthy conversation (mara-45). */
it('offers no Show Terminal in a conversation whose folder is gone', async () => {
  const key = sessionKey(RECENT.runtime, RECENT.id)
  const live = { ...RECENT, turns: [], itemsLoaded: true }
  const at = (gone: boolean) => ({
    activeSessionKey: key,
    sessions: new Map([[key, live]]),
    workbench: { ...emptySnapshot().workbench, navigation: { ...emptySnapshot().workbench.navigation, current: destinationOf({ kind: 'conversation', session: key }) } },
    foldersGone: new Map(gone ? [[RECENT.cwd, 'This worktree folder is no longer available.']] : []),
  }) as Partial<AppSnapshot>
  const labels = () => [...palette().querySelectorAll<HTMLElement>('[role="option"] [data-palette-result-title]')].map((title) => title.textContent)
  await mount(at(false))
  expect(labels()).toContain('Show Terminal')
  act(() => root.unmount()); root = createRoot(container)
  await mount(at(true))
  expect(labels()).not.toContain('Show Terminal')
  expect(labels()).toContain('Show Browser')
})
