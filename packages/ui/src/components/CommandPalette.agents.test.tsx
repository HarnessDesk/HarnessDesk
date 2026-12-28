import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, type AgentEntry, type RuntimeInfo, type SeatPlan } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { CommandPalette } from './CommandPalette'

/**
 * "Start with <agent>" promises a conversation.
 *
 * Choosing the agent is a preference that leaves the screen alone, so the
 * palette has to open the draft itself — for the agent it just chose, and
 * for the one that was already chosen. Pinned because the old switch opened
 * the draft as a side effect, and a row that only set a preference would
 * read as a dead row.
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

const CODEX = runtimeId('codex')
const CLAUDE = runtimeId('claude-code')

const runtime = (id: string, name: string): RuntimeInfo =>
  ({ id, name, capabilities: {}, presentation: { name } }) as unknown as RuntimeInfo

const reviewer = (id: string, name: string): AgentEntry => ({
  id,
  origin: 'builtin',
  path: `/app/agents/${id}/AGENT.md`,
  digest: 'd',
  shadows: [],
  problems: [],
  definition: {
    id,
    name,
    description: `${name}.`,
    ceiling: 'edit',
    ceilingFrom: 'permission',
    answers: [],
    produces: [],
    skills: [],
    mcp: [],
    prefer: [{ runtime: 'claude-code' }],
    brief: 'Review.',
  },
})

const PLANS = new Map<string, SeatPlan>([
  [
    'code-reviewer',
    {
      id: 'code-reviewer',
      from: 'prefer',
      winner: 0,
      blocked: null,
      ceiling: { level: 'edit', hold: 'asked' },
      candidates: [{ seat: { runtime: 'claude-code' }, label: 'Claude', runtimeName: 'Claude', state: 'taken', reason: null, fix: null }],
    },
  ],
])

const mount = async (over: Partial<AppSnapshot> = {}): Promise<{
  selectRuntime: ReturnType<typeof vi.fn>
  newProjectDraft: ReturnType<typeof vi.fn>
  store: AppStore
  openAgents: ReturnType<typeof vi.fn>
  openFrontDoor: ReturnType<typeof vi.fn>
}> => {
  const selectRuntime = vi.fn(async () => {})
  const newProjectDraft = vi.fn()
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [runtime(CODEX, 'OpenAI Codex'), runtime(CLAUDE, 'Claude Code')],
    activeRuntime: CODEX,
    agents: [reviewer('code-reviewer', 'Code reviewer')],
    agentPlans: PLANS,
    ...over,
  } as AppSnapshot
  const store = {
    subscribe: () => () => {},
    refreshWorkspaceGit: vi.fn(async () => {}),
    getSnapshot: () => snapshot,
    transport: { request: vi.fn(async () => ({ data: [], nextCursor: null })) },
    selectRuntime,
    newProjectDraft,
    askNewWorktree: vi.fn(),
    loadAgents: vi.fn(async () => {}),
    startAsAgent: vi.fn(async () => null),
  } as unknown as AppStore
  const openAgents = vi.fn()
  const openFrontDoor = vi.fn()
  const host = { close: () => {}, chooseFolder: () => {}, openSettings: () => {}, openUsage: () => {}, openAgents, openFrontDoor }
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <CommandPalette host={host} />
      </StoreProvider>,
    )
  })
  return { selectRuntime, newProjectDraft, store, openAgents, openFrontDoor }
}

const type = (value: string): void => {
  const field = document.body.querySelector<HTMLInputElement>('[aria-label="Command palette"] input')
  if (!field) throw new Error('no palette input')
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const row = (label: string): HTMLButtonElement => {
  const found = [...document.body.querySelectorAll<HTMLButtonElement>('[aria-label="Command palette"] [role="option"]')].find((node) =>
    node.textContent?.includes(label),
  )
  if (!found) throw new Error(`no row reading “${label}”`)
  return found
}

it('starting with another agent chooses it and opens a draft the way New session does', async () => {
  const { selectRuntime, newProjectDraft } = await mount()
  type('start with claude')
  act(() => row('Start with Claude Code').click())
  expect(selectRuntime).toHaveBeenCalledWith(CLAUDE)
  expect(newProjectDraft).toHaveBeenCalledOnce()
})

it('starting with the agent already chosen opens the draft, and still puts the pick through the store', async () => {
  // The store makes a same-agent pick a no-op — unless that agent has
  // crashed, in which case the pick is the restart its health asks for. The
  // palette therefore never decides for itself that the pick is redundant.
  const { selectRuntime, newProjectDraft } = await mount()
  type('start with codex')
  const current = row('Start with OpenAI Codex')
  expect(current.textContent).toContain('current')
  act(() => current.click())
  expect(selectRuntime).toHaveBeenCalledWith(CODEX)
  expect(newProjectDraft).toHaveBeenCalledOnce()
  // The draft is opened after the pick, in the same tick: `selectRuntime`
  // patches the default before its first await, so the draft reads it.
  expect(selectRuntime.mock.invocationCallOrder[0]).toBeLessThan(newProjectDraft.mock.invocationCallOrder[0]!)
})

it('Start as <Agent> starts a conversation as it, and says where it would sit', async () => {
  const { store } = await mount()
  type('start as code')
  const start = row('Start as Code reviewer')
  expect(start.textContent).toContain('Claude')
  act(() => start.click())
  expect(store.startAsAgent).toHaveBeenCalledWith(expect.objectContaining({ id: 'code-reviewer' }))
})

it('offers no Start as command for a retained definition', async () => {
  await mount({ agentsStale: true })
  type('start as code reviewer')
  expect([...document.querySelectorAll('[role="option"]')].some(option => option.textContent?.includes('Start as Code reviewer'))).toBe(false)
})

it.each([null, { path: '/work/second', name: 'second', lastOpenedAt: 1 }])('hides Start as when the active folder differs from the catalogue even before the stale flag is set (%s)', async (workspace) => {
  await mount({ agentsProject: '/work/first', workspace, agentsStale: false })
  type('start as code reviewer')
  expect([...document.querySelectorAll('[role="option"]')].some(option => option.textContent?.includes('Start as Code reviewer'))).toBe(false)
})

it.each([[false, 'Reading where this Agent can start'], [true, 'Seats could not be checked']] as const)('explains unavailable seat plans in the Start command (failed %s)', async (failed, reason) => {
  await mount({ agentPlans: new Map(), agentPlansFailed: failed })
  type('start as code reviewer')
  const start = row('Start as Code reviewer')
  expect(start.disabled).toBe(true)
  expect(start.title).toBe(reason)
})

it('Open <Agent> opens the Agents window on it, never Settings', async () => {
  const { openAgents } = await mount()
  type('open code reviewer')
  act(() => row('Open Code reviewer').click())
  expect(openAgents).toHaveBeenCalledWith('code-reviewer')
})

it('Start with a team opens one front door through the host, closing the palette first', async () => {
  const { openFrontDoor } = await mount({ workspace: { path: '/repo', name: 'repo', lastOpenedAt: 1 } } as Partial<AppSnapshot>)
  type('start with a team')
  act(() => row('Start with a team').click())
  expect(openFrontDoor).toHaveBeenCalledWith('/repo')
})

it('uses the exact folder opened in this window for global Team and worktree actions', async () => {
  const workspace = { path: '/selected', realPath: '/alpha/package', folderIdentity: 'alpha', name: 'Selected', lastOpenedAt: 1 }
  const { openFrontDoor, store } = await mount({ workspace })
  type('start with a team')
  act(() => row('Start with a team').click())
  expect(openFrontDoor).toHaveBeenCalledWith('/alpha/package')
  type('new worktree')
  act(() => row('New worktree').click())
  expect(store.askNewWorktree).toHaveBeenCalledWith('/alpha/package')
})

it('offers no team command with no project open — a context the front door has nothing to read', async () => {
  await mount()
  type('start with a team')
  expect(document.body.querySelector('[aria-label="Command palette"] [role="option"]')).toBeNull()
})

it('Agents offers one Open row per definition until the query asks to start', async () => {
  await mount()
  act(() => [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(one => one.textContent === 'Agents')!.click())
  const labels = [...document.querySelectorAll('[role="option"]')].map(one => one.textContent)
  expect(labels.filter(label => label?.includes('Open Code reviewer'))).toHaveLength(1)
  expect(labels.some(label => label?.includes('Start as Code reviewer'))).toBe(false)
  type('start')
  expect(row('Start as Code reviewer')).toBeTruthy()
})

it('a start without a seat is disabled with the reason and cannot run by click or Enter', async () => {
  const plan = { ...PLANS.get('code-reviewer')!, winner: null, candidates: [] }
  const { store } = await mount({ agentPlans: new Map([['code-reviewer', plan]]) })
  type('start as code reviewer')
  const start = row('Start as Code reviewer')
  expect(start.disabled).toBe(true)
  expect(start.title).toBe('It names no seat to try')
  act(() => start.click())
  const field = document.querySelector<HTMLInputElement>('[aria-label="Command palette"] input')!
  act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(store.startAsAgent).not.toHaveBeenCalled()
})
