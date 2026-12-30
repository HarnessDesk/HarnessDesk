import { WorkspacesTestPage as WorkspacesSection } from '../test-support/settings-page'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { AgentEntry, FlowEntry, ProjectChecks, TriggerProjectView, WorkspaceEntry } from '@harnessdesk/protocol'

import { ShellProvider } from '../panels/views'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'

import { WorkspaceMenu } from './WorkspaceMenu'

/**
 * Workspaces › a project: the project's own Agents, reached from its folder
 * row and from the sidebar's project menu.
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

const STOREFRONT: WorkspaceEntry = {
  path: '/home/dev/work/storefront', realPath: '/home/dev/work/storefront',
  name: 'storefront',
  lastOpenedAt: 3,
  repo: { root: '/home/dev/work/storefront', worktree: false },
}
const DOCS: WorkspaceEntry = { path: '/home/dev/work/docs', realPath: '/home/dev/work/docs', name: 'docs', lastOpenedAt: 2 }
const SCRATCH: WorkspaceEntry = { path: '/home/dev/work/scratch', realPath: '/home/dev/work/scratch', name: 'scratch', lastOpenedAt: 1 }

const agent = (id: string, name: string, origin: AgentEntry['origin'], folder: string): AgentEntry => ({
  id,
  origin,
  path: `${folder}/${id}/AGENT.md`,
  digest: 'd',
  shadows: [],
  problems: [],
  definition: {
    id,
    name,
    description: `${name} does the work.`,
    ceiling: 'edit',
    ceilingFrom: 'permission',
    answers: [],
    produces: [],
    skills: [],
    mcp: [],
    prefer: [{ runtime: 'claude-code' }],
    brief: 'Work.',
  },
})

const JUDGE = agent('judge', 'Judge', 'builtin', '/app/agents')
const AGENTS: Readonly<Record<string, readonly AgentEntry[]>> = {
  [STOREFRONT.path]: [agent('code-reviewer', 'Code reviewer', 'project', `${STOREFRONT.path}/.harnessdesk/agents`), JUDGE],
  [DOCS.path]: [agent('editor', 'Docs editor', 'project', `${DOCS.path}/.harnessdesk/agents`), JUDGE],
  [SCRATCH.path]: [JUDGE],
}

const CHECKS = (path: string): ProjectChecks => ({
  project: path,
  file: `${path}/.harnessdesk/checks.yml`,
  exists: path === STOREFRONT.path,
  at: null,
  uncommitted: false,
  checks: path === STOREFRONT.path ? [{ name: 'verify', run: 'pnpm verify', timeout: 600, seen: 'no' }] : [],
  problems: [],
})

const FLOWS: Readonly<Record<string, readonly FlowEntry[]>> = {
  [STOREFRONT.path]: [{ id: 'fix', origin: 'project', path: '.harnessdesk/flows/fix.yml', name: 'Fix', description: null, format: 'agents', problem: null, shadows: [] }],
}

const TRIGGERS = (path: string): TriggerProjectView => ({
  project: path,
  revision: 1,
  path: `${path}/.harnessdesk/triggers.yml`,
  exists: path === STOREFRONT.path,
  workingCopyChanged: false,
  triggers: path === STOREFRONT.path
    ? [{
      id: 'review-pr',
      definition: {
        id: 'review-pr',
        on: { kind: 'pull-request', events: ['opened', 'pushed'] },
        opens: { flow: 'fix' },
        goal: ['pr'],
        again: null,
        dedupe: ['pr', 'head', 'event'],
        concurrency: 4,
        forks: 'never',
        budget: { usd: 5, rounds: 3, hours: 4, withoutProgress: 2 },
      },
      armed: false,
      state: 'off',
      reason: null,
      fix: null,
      last: null,
      openGoals: 0,
    }]
    : [],
  problems: [],
})

const mount = (node: React.ReactNode, over: Partial<AppSnapshot> = {}, folderAvailable = true) => {
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    home: '/home/dev',
    workspace: STOREFRONT,
    workspaces: [STOREFRONT, DOCS, SCRATCH],
    ...over,
  } as unknown as AppSnapshot
  const store = {
    transport: { request: vi.fn(async (method: string, params?: { root?: string }) => {
      if (method === 'workspace/verifyFolder') return folderAvailable
      // A repository has nothing to link; a plain folder is one the person has not yet said anything about.
      if (method === 'workspace/repositories/read') {
        const anchor = params?.root ?? ''
        return { anchor, kind: anchor === STOREFRONT.path ? 'repository' : 'folder', members: [], found: [], decided: false }
      }
      if (method === 'goal/list') return []
      if (method === 'git/log') return { commits: [] }
      if (method === 'git/record/list') return { repository: null, entries: [], counts: { all: 0, outside: 0, refused: 0 } }
      return {}
    }) },
    subscribe: () => () => {},
    refreshWorkspaceGit: vi.fn(async () => {}),
    getSnapshot: () => snapshot,
    loadWorktrees: vi.fn(async () => {}),
    loadLanePreferences: vi.fn(async () => {}),
    triggerPreferences: vi.fn(async () => { throw new Error('not used in this test') }),
    agentsIn: vi.fn(async (path: string) => AGENTS[path] ?? []),
    projectChecks: vi.fn(async (path: string) => CHECKS(path)),
    flowCatalog: vi.fn(async (path: string) => FLOWS[path] ?? []),
    projectTriggers: vi.fn(async (path: string) => TRIGGERS(path)),
    triggerStopHistory: vi.fn(async () => ({})),
    previewTrigger: vi.fn(async () => { throw new Error('not used in this test') }),
    armTrigger: vi.fn(async () => { throw new Error('not used in this test') }),
    disarmTrigger: vi.fn(async () => { throw new Error('not used in this test') }),
    triggerHistory: vi.fn(async () => ({ items: [], next: null })),
    loadCaptureHealth: vi.fn(async () => {}),
    setCapture: vi.fn(async () => ({ project: STOREFRONT.path, enabled: true, state: 'healthy', reason: 'Current.', nextStep: 'None.', checkedAt: 1, lastCapturedAt: 1, pending: 0, gaps: 0, revision: 1 })),
    retryCapture: vi.fn(async () => ({ project: STOREFRONT.path, enabled: true, state: 'healthy', reason: 'Current.', nextStep: 'None.', checkedAt: 1, lastCapturedAt: 1, pending: 0, gaps: 0, revision: 1 })),
    openWorkspace: vi.fn(async () => {}),
    forgetWorkspace: vi.fn(async () => {}),
    askSettings: vi.fn(),
    startSessionIn: vi.fn(async () => {}),
  } as unknown as AppStore
  const openAgents = vi.fn()
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ShellProvider
          actions={{
            chooseProject: () => {},
            signIn: () => {},
            openUsage: () => {},
            openRuntimes: () => {},
            openAgents,
            reviewImports: () => {},
          }}
        >
          {node}
        </ShellProvider>
      </StoreProvider>,
    )
  })
  return { store, openAgents }
}

const settle = () => act(async () => {})
const button = (label: string): HTMLButtonElement => {
  const found = [...document.body.querySelectorAll('button')].find((one) => one.textContent?.trim() === label)
  if (!found) throw new Error(`no button reading “${label}”`)
  return found
}
const rowFor = (name: string): HTMLButtonElement => {
  const found = [...container.querySelectorAll('button')].find((one) => one.textContent?.startsWith(name))
  if (!found) throw new Error(`no row for ${name}`)
  return found
}
const agentsText = (): string => container.querySelector('section[aria-label="Agents"]')?.textContent ?? ''

it('an unverified recent folder offers an explicit open before reading project settings or memory', async () => {
  const unresolved = { path: '/home/dev/work/saved', name: 'Saved', lastOpenedAt: 1, requiresOpen: true as const }
  const { store } = mount(<WorkspacesSection focus={unresolved.path} />, { workspace: null, workspaces: [unresolved] })
  await settle()
  expect(store.agentsIn).not.toHaveBeenCalled()
  expect(store.projectChecks).not.toHaveBeenCalled()
  expect(store.transport.request).not.toHaveBeenCalledWith('goal/list', { root: unresolved.path })
  expect(container.textContent).not.toContain('Committed notes')
  await act(async () => button('Open folder').click())
  expect(store.openWorkspace).toHaveBeenCalledWith(unresolved.path, { chosen: true })
})

it('a recorded directory that no longer verifies offers Open before reading any project detail', async () => {
  const { store } = mount(<WorkspacesSection focus={DOCS.path} />, {}, false)
  await settle()
  expect(store.agentsIn).not.toHaveBeenCalled()
  expect(store.projectChecks).not.toHaveBeenCalled()
  expect(container.textContent).not.toContain('Committed notes')
  await act(async () => button('Open folder').click())
  expect(store.openWorkspace).toHaveBeenCalledWith(DOCS.path, { chosen: true })
})

it('a remembered project reads its settings and memory from the captured directory', async () => {
  const alias = { ...DOCS, path: '/home/dev/work/link', folderIdentity: 'docs' }
  const { store } = mount(<WorkspacesSection focus={alias.path} />, { workspace: null, workspaces: [alias] })
  await settle()
  expect(store.agentsIn).toHaveBeenCalledWith(DOCS.realPath)
  expect(container.textContent).toContain('Docs editor')
  await act(async () => rowFor('Committed notes').click())
  expect(store.transport.request).toHaveBeenCalledWith('goal/list', { root: DOCS.realPath })
})

it('each folder opens its project’s page, which lists the project’s own Agents and the folder they are read from', async () => {
  const { store } = mount(<WorkspacesSection />)
  expect(container.textContent).toContain('~/work/docs')
  act(() => rowFor('storefront').click())
  await settle()
  expect(store.agentsIn).toHaveBeenCalledWith(STOREFRONT.path)
  expect(button('Back to Workspaces')).toBeDefined()
  const text = agentsText()
  expect(text).toContain('Code reviewer')
  expect(text).toContain('Edit')
  expect(text).toContain('~/work/storefront/.harnessdesk/agents')
  // Only its own: what ships and what is yours are not the project's.
  expect(text).not.toContain('Judge')
})

it('the open project’s Agents open their pages in the Agents window', async () => {
  const { openAgents } = mount(<WorkspacesSection focus={STOREFRONT.path} />)
  await settle()
  act(() => rowFor('Code reviewer').click())
  expect(openAgents).toHaveBeenCalledWith('code-reviewer')
})

it('a project not open says how to reach its Agents, and is opened or forgotten from its page', async () => {
  const { store } = mount(<WorkspacesSection focus={DOCS.path} />)
  await settle()
  expect(agentsText()).toContain('Docs editor')
  expect(container.querySelectorAll('section[aria-label="Agents"] button')).toHaveLength(0)
  expect(container.textContent).toContain('Open this project to start its Agents')
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="More"]')!.click())
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(one=>one.textContent?.trim()==='Open')!.click())
  expect(store.openWorkspace).toHaveBeenCalledWith(DOCS.path, { chosen: true })
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="More"]')!.click())
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(one=>one.textContent?.trim()==='Forget')!.click())
  expect(store.forgetWorkspace).toHaveBeenCalledWith(DOCS.path)
})

it('a project with no Agents of its own says how to give it one', async () => {
  mount(<WorkspacesSection focus={SCRATCH.path} />)
  await settle()
  expect(agentsText()).toContain('No Agents of its own')
})

it('the sidebar’s project menu opens the project’s page', () => {
  const { store } = mount(
    <WorkspaceMenu
      group={{ root: STOREFRONT.path, name: 'storefront', sessions: [], updatedAt: 0, folders: [STOREFRONT.path] }}
      current={false}
      actualRoot={STOREFRONT.path}
      at={{ x: 10, y: 10 }}
      onClose={() => {}}
      onNewWorktree={() => {}}
    />,
  )
  const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (one) => one.textContent?.startsWith('Project settings'),
  )
  if (!item) throw new Error('no Project settings item')
  act(() => item.click())
  expect(store.askSettings).toHaveBeenCalledWith('workspaces', STOREFRONT.path)
})

it('a project’s checks follow its Agents, and a project with no checks file shows none', async () => {
  mount(<WorkspacesSection focus={STOREFRONT.path} />)
  await settle()
  const sections = [...container.querySelectorAll('section[aria-label]')].map((one) => one.getAttribute('aria-label'))
  expect(sections).toEqual(['Agents', 'Commands', 'Checks', 'Provenance', 'Git record', 'Git writes', 'Memory'])
  expect(container.querySelector('section[aria-label="Checks"]')?.textContent).toContain('pnpm verify')

  act(() => root.unmount())
  root = createRoot(container)
  mount(<WorkspacesSection focus={DOCS.path} />)
  await settle()
  expect(container.querySelector('section[aria-label="Checks"]')).toBeNull()
})

it('a folder of repositories lists them above its commands; a repository has nothing to link', async () => {
  mount(<WorkspacesSection focus={DOCS.path} />)
  await settle()
  const sections = [...container.querySelectorAll('section[aria-label]')].map((one) => one.getAttribute('aria-label'))
  expect(sections.slice(0, 3)).toEqual(['Agents', 'Repositories', 'Commands'])
  // Read for the folder the project page is about, not for a repository found inside it.
  expect(button('Add repository…')).toBeDefined()

  act(() => root.unmount())
  root = createRoot(container)
  const { store } = mount(<WorkspacesSection focus={STOREFRONT.path} />)
  await settle()
  expect(store.transport.request).toHaveBeenCalledWith('workspace/repositories/read', { root: STOREFRONT.path })
  expect(container.querySelector('section[aria-label="Repositories"]')).toBeNull()
})

it('workspace preferences do not read or offer project triggers', async () => {
  const { store } = mount(<WorkspacesSection focus={DOCS.path} />)
  await settle()
  expect(store.projectTriggers).not.toHaveBeenCalled()
  expect(container.querySelector('section[aria-label="Triggers"]')).toBeNull()
  expect(store.previewTrigger).not.toHaveBeenCalled()
  expect(store.armTrigger).not.toHaveBeenCalled()
  expect(store.disarmTrigger).not.toHaveBeenCalled()
})

it('project preferences keep checks and leave Flow and Trigger controls to the Flows page', async () => {
  mount(<WorkspacesSection focus={STOREFRONT.path} />)
  await settle()
  expect(container.querySelector('section[aria-label="Checks"]')).not.toBeNull()
  expect(container.querySelector('section[aria-label="Triggers"]')).toBeNull()
  expect(container.querySelector('section[aria-label="Flows"]')).toBeNull()
})

it('a legacy trigger preference link no longer mounts Trigger controls in Settings', async () => {
  const { store } = mount(<WorkspacesSection focus={STOREFRONT.path} />)
  await settle()
  expect(container.querySelector('section[aria-label="Agents"]')).not.toBeNull()

  act(() => {
    root.render(
      <StoreProvider store={{ ...store, triggerPreferences: vi.fn(async () => ({ revision: 1, paused: false, dailyUsd: 20, day: '2026-09-24', chargedUsd: 0, reservedUsd: 0 })) } as unknown as AppStore}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <WorkspacesSection focus="triggers" />
        </ShellProvider>
      </StoreProvider>,
    )
  })
  await settle()
  expect(container.querySelector('section[aria-label="Agents"]')).toBeNull()
  expect(container.textContent).not.toContain('Triggers on this Mac')
  expect(container.querySelector('section[aria-label="Lanes"]')).not.toBeNull()
})

it('plain project stays plain: no explicit memory use, no Memory section, no memory read', async () => {
  const { store } = mount(<WorkspacesSection focus={STOREFRONT.path} />)
  await settle()
  // Memory is a section of its own even closed, so it never hangs off the
  // card above it, but closed it holds only the row that opens it.
  const memory = container.querySelector('section[aria-label="Memory"]')
  expect([...(memory?.querySelectorAll('button') ?? [])].map((one) => one.textContent)).toEqual(['Committed notesWhat a Goal in this project can cite.'])
  expect(memory?.querySelector('select')).toBeNull()
  // The section's label names it once; the row does not say "memory" again.
  expect(memory?.textContent).not.toMatch(/Project memory/)
  expect((store as unknown as { transport: { request: ReturnType<typeof vi.fn> } }).transport.request.mock.calls.every(([method]) => method !== 'goal/list')).toBe(true)
})

it('opening project memory reads it lazily, and an empty project says so honestly', async () => {
  const { store } = mount(<WorkspacesSection focus={STOREFRONT.path} />)
  await settle()
  const memoryRow = [...container.querySelectorAll('button')].find((one) => one.textContent?.startsWith('Committed notes'))
  expect(memoryRow).toBeTruthy()
  ;(store as unknown as { transport: { request: ReturnType<typeof vi.fn> } }).transport = {
    request: vi.fn(async (method: string) =>
      method === 'git/log' ? { commits: [{ sha: 'a'.repeat(40) }], hasMore: false }
      : method === 'git/status' ? { root: STOREFRONT.path, ahead: 0, behind: 0, files: [] }
      : method === 'goal/list' ? []
      : {},
    ),
  }
  ;(store as unknown as { readMemoryFiles: ReturnType<typeof vi.fn> }).readMemoryFiles = vi.fn(async () => [])
  act(() => memoryRow!.click())
  await settle()
  const section = container.querySelector('section[aria-label="Memory"]')
  expect(section).toBeTruthy()
  expect(section?.textContent).toMatch(/no project memory/i)
})

it('neither the Workspaces list nor a project preference page reads Flow catalogues', async () => {
  const { store } = mount(<WorkspacesSection />)
  expect(store.flowCatalog).not.toHaveBeenCalled()
  act(() => rowFor('storefront').click())
  await settle()
  expect(store.flowCatalog).not.toHaveBeenCalled()
  expect(container.querySelector('section[aria-label="Flows"]')).toBeNull()
})

it('Current is a neutral selection and detached worktree menus include their paths', async () => {
  mount(<WorkspacesSection />, { worktrees: [
    { path: '/home/dev/work/one', branch: null, managed: true, head: 'abc123', isMain: false },
    { path: '/home/dev/work/two', branch: null, managed: true, head: 'abc123', isMain: false },
  ] })
  await settle()
  const current = [...container.querySelectorAll('[data-slot="chip"]')].find(node => node.textContent === 'Current')
  expect(current?.getAttribute('data-tone')).toBe('neutral')
  const names = [...container.querySelectorAll('button[aria-label^="Worktree actions"]')].map(node => node.getAttribute('aria-label'))
  expect(names).toEqual(['Worktree actions · ~/work/one', 'Worktree actions · ~/work/two'])
})
