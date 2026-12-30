import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, type SessionSummary, type TranscriptHit } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { CommandPalette } from './CommandPalette'

/**
 * The palette's content search reaches the host's transcript store, the one
 * search that covers every agent, and never an agent's own history. Pinned here: a conversation that is in nobody's list but
 * whose stored transcript matches still becomes a row, and the row shows the
 * transcript's own matching line with the match marked.
 */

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

const HIT: TranscriptHit = {
  summary: {
    id: 'ghost',
    runtime: 'codex',
    title: 'The forgotten thread',
    preview: 'about the flaky suite',
    cwd: '/repo/app',
    status: { type: 'notLoaded' },
    createdAt: 1,
    updatedAt: 2,
  },
  line: 'the treasure is buried under the websocket test',
  start: 4,
  end: 12,
} as unknown as TranscriptHit

const LISTED_ACP: SessionSummary = {
  id: sessionId('cline-older'),
  runtime: runtimeId('acp-cline'),
  title: 'Older listed ACP conversation',
  preview: 'last week',
  cwd: '/repo',
  status: { type: 'notLoaded' },
  createdAt: 1,
  updatedAt: 2,
}

const mount = async (runtimes: AppSnapshot['runtimes'] = [], withWorkspace = false, history: readonly SessionSummary[] = []): Promise<{ request: ReturnType<typeof vi.fn> }> => {
  const request = vi.fn(async (method: string) => {
    if (method === 'transcripts/searchPage') return { hits: [HIT], complete: true }
    if (method === 'session/search') return { data: [LISTED_ACP], nextCursor: null }
    return { data: [], nextCursor: null }
  })
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes,
    history,
    ...(withWorkspace ? { workspace: { path: '/repo' } as never } : {}),
  } as AppSnapshot
  const store = {
    subscribe: () => () => {},
    refreshWorkspaceGit: vi.fn(async () => {}),
    getSnapshot: () => snapshot,
    loadAgents: async () => {},
    transport: { request },
    openSession: vi.fn(async () => {}),
  } as unknown as AppStore
  const host = {
    close: () => {},
    chooseFolder: () => {},
    openSettings: () => {},
    openUsage: () => {},
    openAgents: () => {},
    openFrontDoor: () => {},
  }
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <CommandPalette host={host} />
      </StoreProvider>,
    )
  })
  return { request }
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

it('a transcript-only conversation surfaces with the store’s matching line marked', async () => {
  const { request } = await mount()
  type('treasure')
  // Past the 120ms debounce, then let the promise land.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 160))
  })

  expect(request).toHaveBeenCalledWith('transcripts/searchPage', { query: 'treasure', includeTeamSeats: true })
  expect(document.body.querySelector('[aria-label="Command palette"]')?.textContent).toContain('The forgotten thread')
  // The matched words are lifted to full ink and the semibold weight inside
  // the match line — the text role's own ink step, not a ground of their own,
  // so they still read on a highlighted row whose line is already full ink.
  const mark = document.body.querySelector('[aria-label="Command palette"] b[data-slot="text"]')
  expect(mark?.textContent).toBe('treasure')
  expect(mark?.getAttribute('data-role')).toBe('meta')
  expect(mark?.getAttribute('data-ink')).toBe('primary')
  expect(mark?.getAttribute('data-weight')).toBe('semibold')
  expect(mark?.className).toContain('font-semibold')
  expect(mark?.className).not.toContain('font-normal')
})

it('nothing is asked for a single character', async () => {
  const { request } = await mount()
  type('t')
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 160))
  })
  expect(request).not.toHaveBeenCalledWith('transcripts/searchPage', expect.anything())
})

it('keeps the palette open when an unavailable preview search has no result list', async () => {
  const { request } = await mount([], true)
  request.mockImplementation(async (method: string) => {
    if (method === 'workspace/files' || method === 'transcripts/searchPage') return null as never
    return { data: [], nextCursor: null }
  })
  // A real wire reply is always a list. The preview harness answers unimplemented
  // methods with null, and that must not take down the palette while typing.
  type('flaky')
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 160))
  })

  expect(document.body.querySelector('[aria-label="Command palette"]')).not.toBeNull()
})

it('tool output is requested only when the viewer enables it and is rendered as text', async () => {
  const { request } = await mount()
  request.mockImplementation(async (method: string, params: { includeTools?: boolean }) => {
    if (method === 'transcripts/searchPage') return {
      hits: params.includeTools ? [{ ...HIT, source: 'tool', line: '<img src=x onerror=alert(1)> treasure output', start: 27, end: 35 }] : [],
      complete: true,
    }
    return { data: [], nextCursor: null }
  })
  type('treasure')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 160)) })
  const control = document.body.querySelector('[aria-label="Command palette"] button[aria-label="Include tool output"]') as HTMLElement
  expect(control).not.toBeNull()
  expect(control.getAttribute('aria-pressed')).toBe('false')
  act(() => control.click())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 160)) })
  expect(request).toHaveBeenLastCalledWith('transcripts/searchPage', { query: 'treasure', includeTools: true, includeTeamSeats: true })
  expect(document.body.querySelector('[aria-label="Command palette"]')?.textContent).toContain('<img src=x onerror=alert(1)> treasure output')
  expect(document.body.querySelector('[aria-label="Command palette"]')?.textContent).toContain('Tool output')
  expect(document.body.querySelector('[aria-label="Command palette"] img[src="x"]')).toBeNull()
  act(() => control.click())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 160)) })
  expect(request).toHaveBeenLastCalledWith('transcripts/searchPage', { query: 'treasure', includeTeamSeats: true })
  expect(document.body.querySelector('[aria-label="Command palette"]')?.textContent).not.toContain('treasure output')
})

it('asks no agent for its own history, and lists no chat only the agent keeps', async () => {
  const { request } = await mount([{
    id: 'acp-cline',
    name: 'Agent',
    capabilities: { searchHistory: true, listHistory: true },
    presentation: { name: 'Agent' },
  } as AppSnapshot['runtimes'][number]])
  type('Older listed')
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 160))
  })

  expect(document.body.querySelector('[aria-label="Command palette"]')?.textContent).not.toContain('Older listed ACP conversation')
  expect(request.mock.calls.some(([method]) => method === 'session/search')).toBe(false)
  expect(request).toHaveBeenCalledWith('transcripts/searchPage', { query: 'Older listed', includeTeamSeats: true })
})

it('lists a Seat once, found by its title and in its text, whether or not its Team is still on the desk', async () => {
  const { request } = await mount()
  const seat: SessionSummary = { ...LISTED_ACP, id: sessionId('seat'), title: 'Round the checkout total once', preview: null, teamId: 'no-such-team' }
  request.mockImplementation(async (method: string) => method === 'transcripts/searchPage'
    ? { hits: [{ summary: seat, line: 'the checkout total rounds twice', start: 4, end: 18 }], named: [seat], complete: true }
    : { data: [], nextCursor: null })
  type('checkout total')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 160)) })
  const options = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
  expect(options.map(one => one.textContent)).toEqual([expect.stringContaining('Round the checkout total once')])
})

it('never shows an answer to an earlier search under a newer one', async () => {
  const { request } = await mount()
  // Each search answers only after a later keystroke has already moved the
  // query on, the way a slow host answers a fast typist.
  const answers = new Map<string, (page: { hits: TranscriptHit[]; complete: boolean }) => void>()
  request.mockImplementation((method: string, params: { query?: string }) => {
    if (method === 'transcripts/searchPage') return new Promise((resolve) => answers.set(params.query ?? '', resolve))
    return Promise.resolve({ data: [], nextCursor: null })
  })
  const palette = () => document.body.querySelector('[aria-label="Command palette"]')?.textContent ?? ''

  type('treasure')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 160)) })
  await act(async () => { answers.get('treasure')?.({ hits: [HIT], complete: false }) })
  expect(palette()).toContain('The forgotten thread')
  expect(palette()).toContain('There may be more conversation matches.')

  // The query moves on; the old match and its line go with it at once, not
  // when the next answer lands.
  type('websocket flake')
  expect(palette()).not.toContain('The forgotten thread')
  expect(palette()).not.toContain('buried under')
  expect(palette()).not.toContain('There may be more conversation matches.')

  // An answer that arrives late for a search already replaced is ignored too.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 160)) })
  type('treasure map')
  const late = answers.get('websocket flake')
  expect(late).toBeDefined()
  await act(async () => { late?.({ hits: [HIT], complete: false }) })
  expect(palette()).not.toContain('The forgotten thread')
})

it('names a worktree conversation by its project, with the worktree on hover (#2357)', async () => {
  const worktree = '/state/worktrees/shop-east-1a2b/session-0f9e8d7c'
  const listed: SessionSummary = { ...LISTED_ACP, cwd: worktree, title: 'Fix the cart badge', repo: { root: '/repo/shop-east', worktree: true } }
  const request = vi.fn(async (method: string) => method === 'transcripts/searchPage' ? { hits: [], complete: true } : { data: [], nextCursor: null })
  const snapshot = { ...emptySnapshot(), status: 'open', runtimes: [], history: [listed] } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, refreshWorkspaceGit: vi.fn(async () => {}), getSnapshot: () => snapshot,
    loadAgents: async () => {}, transport: { request }, openSession: vi.fn(async () => {}) } as unknown as AppStore
  const host = { close: () => {}, chooseFolder: () => {}, openSettings: () => {}, openUsage: () => {}, openAgents: () => {}, openFrontDoor: () => {} }
  await act(async () => {
    root.render(<StoreProvider store={store}><CommandPalette host={host} /></StoreProvider>)
  })
  type('cart badge')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 160)) })
  const palette = document.body.querySelector('[aria-label="Command palette"]')!
  const option = [...palette.querySelectorAll('[role="option"]')].find(node => node.textContent?.includes('Fix the cart badge'))
  expect(option?.textContent).toContain('shop-east')
  expect(option?.textContent).not.toContain('session-0f9e8d7c')
  expect(option?.getAttribute('title') ?? option?.querySelector('[title]')?.getAttribute('title')).toBe(`Folder: ${worktree}`)
})

it('names a content-only hit and a clone worktree after the project the sidebar groups them under (#2357)', async () => {
  const origin = 'github.com/acme/shop'
  const home = '/repo/shop'
  const clone = '/repo/shop-team-plan'
  const worktree = '/state/worktrees/shop-1a2b/session-0f9e8d7c'
  const row = (id: string, cwd: string, root: string, isWorktree: boolean): SessionSummary =>
    ({ ...LISTED_ACP, id: sessionId(id), runtime: runtimeId('codex'), title: id, cwd, repo: { root, worktree: isWorktree, origin } }) as SessionSummary
  const indexed = [row('home-row', home, home, false), row('clone-row', clone, clone, false), row('tree-row', worktree, clone, true)]
  // A hit from the transcript store alone: it has a folder, and no repository.
  const hit = { ...HIT, summary: { ...HIT.summary, id: sessionId('ghost-tree'), runtime: runtimeId('codex'), cwd: worktree } } as TranscriptHit
  const request = vi.fn(async (method: string) => method === 'transcripts/searchPage' ? { hits: [hit], complete: true } : { data: [], nextCursor: null })
  const snapshot = { ...emptySnapshot(), status: 'open', runtimes: [], history: indexed, historyIdentity: indexed,
    workspaces: [{ path: home, name: 'shop', lastOpenedAt: 1 }] } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, refreshWorkspaceGit: vi.fn(async () => {}), getSnapshot: () => snapshot,
    loadAgents: async () => {}, transport: { request }, openSession: vi.fn(async () => {}) } as unknown as AppStore
  const host = { close: () => {}, chooseFolder: () => {}, openSettings: () => {}, openUsage: () => {}, openAgents: () => {}, openFrontDoor: () => {} }
  await act(async () => {
    root.render(<StoreProvider store={store}><CommandPalette host={host} /></StoreProvider>)
  })
  type('treasure')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 160)) })
  const palette = document.body.querySelector('[aria-label="Command palette"]')!
  const option = [...palette.querySelectorAll('[role="option"]')].find(node => node.textContent?.includes('The forgotten thread'))
  expect(option?.textContent).toContain('shop')
  expect(option?.textContent).not.toContain('session-0f9e8d7c')
  expect(option?.textContent).not.toContain('shop-team-plan')
})

it('names a Team Seat by its project while its repository has not arrived (#2357)', async () => {
  const lane = '/state/teams/shop-1a2b/lane-0f9e8d7c'
  const seatSession = { ...LISTED_ACP, id: sessionId('seat-1'), runtime: runtimeId('codex'), title: 'Seat conversation', cwd: lane } as SessionSummary
  const goals = new Map([['g', { members: [{ session: { runtime: runtimeId('codex'), sessionId: sessionId('seat-1') }, checkout: { project: '/repo/shop' } }] }]])
  const request = vi.fn(async (method: string) => method === 'transcripts/searchPage' ? { hits: [], complete: true } : { data: [], nextCursor: null })
  const snapshot = { ...emptySnapshot(), status: 'open', runtimes: [], history: [seatSession], goals } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, refreshWorkspaceGit: vi.fn(async () => {}), getSnapshot: () => snapshot,
    loadAgents: async () => {}, transport: { request }, openSession: vi.fn(async () => {}) } as unknown as AppStore
  const host = { close: () => {}, chooseFolder: () => {}, openSettings: () => {}, openUsage: () => {}, openAgents: () => {}, openFrontDoor: () => {} }
  await act(async () => {
    root.render(<StoreProvider store={store}><CommandPalette host={host} /></StoreProvider>)
  })
  type('Seat conversation')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 160)) })
  const option = [...document.body.querySelectorAll('[aria-label="Command palette"] [role="option"]')].find(node => node.textContent?.includes('Seat conversation'))
  expect(option?.textContent).toContain('shop')
  expect(option?.textContent).not.toContain('lane-')
})

it('finds the way to a reviewing Team by what the person wants, not by the noun (blind test round 4, G10)', async () => {
  await mount([], true)
  const palette = () => document.body.querySelector('[aria-label="Command palette"]')?.textContent ?? ''
  for (const words of ['New team', 'have another agent review the work', 'second opinion', 'reviewer']) {
    type(words)
    expect(palette(), words).toContain('Start with a team')
  }
  // A sentence still has to mean it: one word that appears nowhere keeps the row out.
  type('have another agent paint the work')
  expect(palette()).not.toContain('Start with a team')
})

/* The window holds the newest page of a desk's conversations. One past it is not in any list here, and its name is
   not in its text: the host's search says it by name. */
const listed = (id: string, title: string, updatedAt: number): SessionSummary => ({
  ...LISTED_ACP, id: sessionId(id), runtime: runtimeId('claude'), title, preview: null, updatedAt,
})

it('a conversation past the loaded page is found by its name, ahead of a longer name and of a match in the text', async () => {
  const wanted = listed('wanted', 'Worktree removal safety', 1)
  const history = [
    listed('longer', 'Worktree removal safety, the second look', 900),
    ...Array.from({ length: 49 }, (_, at) => listed(`newer-${at}`, `Synthetic task ${at}`, 100 + at)),
  ]
  const { request } = await mount([], false, history)
  request.mockImplementation(async (method: string) => method === 'transcripts/searchPage'
    ? { hits: [{ summary: listed('said', 'Another chat', 950), line: 'about worktree removal safety', start: 6, end: 29 }], named: [history[0], wanted], complete: true }
    : { data: [], nextCursor: null })
  type('Worktree removal safety')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 160)) })

  const options = [...document.body.querySelectorAll('[role="option"]')].map(one => one.textContent ?? '')
  expect(options).toHaveLength(3)
  expect(options[0]).toMatch(/^Worktree removal safety(?!,)/)
  expect(options[1]).toContain('the second look')
  expect(options[2]).toContain('Another chat')
})
