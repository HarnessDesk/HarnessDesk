import { installTopBarTestLayout } from '../test/top-bar-layout'
import { TopBarProvider, TopBarOutlet } from '../panels/top-bar'
import { act, useState, type ReactNode } from 'react'
import { DestinationPageScope } from '../panels/destination-page'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
  SEAT_PREFERENCE_LIMIT,
  runtimeId,
  sessionKey,
  type AgentEntry,
  type FlowSeat,
  type MachineSeating,
  type ModelInfo,
  type RuntimeInfo,
  type SeatCandidate,
  type SeatPlan,
} from '@harnessdesk/protocol'

import { defaultsFolder, startKey } from '../lib/agent-default'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { AgentPage } from './AgentPage'
import { AgentsRosterSection } from './AgentRoster'

/**
 * An Agent's page: where it comes from, what it may do, the seats it asks for
 * and their state on this Mac, what it hands back, and its brief — with
 * starting it, customizing it and removing it.
 */
installTopBarTestLayout()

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

const agent = (id: string, name: string, origin: AgentEntry['origin'], over: Partial<AgentEntry> = {}): AgentEntry => ({
  id,
  origin,
  path:
    origin === 'user'
      ? `/home/dev/.harnessdesk/agents/${id}/AGENT.md`
      : origin === 'project'
        ? `/w/storefront/.harnessdesk/agents/${id}/AGENT.md`
        : `/app/agents/${id}/AGENT.md`,
  digest: 'd',
  shadows: [],
  problems: [],
  definition: {
    id,
    name,
    description: `${name} does the work.`,
    ceiling: 'edit',
    ceilingFrom: 'permission',
    answers: ['approve', 'request-changes'],
    produces: ['review'],
    skills: ['checkout-rules'],
    mcp: [],
    prefer: [{ runtime: 'claude-code' }],
    brief: 'You review a change.\nSomebody else wrote it.\n\n## How to report\n\nFindings first.',
  },
  ...over,
})

const EXACT_SEAT = agent('exact', 'Exact', 'builtin')

const ROSTER: readonly AgentEntry[] = [
  agent('code-reviewer', 'Code reviewer', 'project', {
    shadows: [{ origin: 'builtin', path: '/app/agents/code-reviewer/AGENT.md' }],
  }),
  agent('scout', 'Scout', 'user'),
  agent('judge', 'Judge', 'builtin'),
  agent('draft', 'draft', 'user', {
    definition: null,
    problems: [{ level: 'error', at: 'permission', text: '"admin" is not a permission — it is read, publish or merge' }],
  }),
  // Correction 2: a built-in Agent whose own prefer names an exact seat —
  // Customize to the project is greyed, never withdrawn.
  { ...EXACT_SEAT, definition: { ...EXACT_SEAT.definition!, prefer: [{ runtime: 'claude-code', model: 'opus-5' }] } },
  // Correction 3: not a real Agent folder at all — the placeholder a
  // project's own unreadable Agent directory becomes (Task 9's
  // `unreadDirectory`): an id naming the directory, and a path that is the
  // directory itself, never a file inside it.
  {
    id: '.harnessdesk/agents',
    origin: 'project',
    path: '/w/storefront/.harnessdesk/agents',
    digest: null,
    shadows: [],
    problems: [{ level: 'error', at: '.harnessdesk/agents', text: 'this directory could not be read — EACCES: permission denied' }],
    definition: null,
  },
]

const candidate = (
  runtime: string,
  label: string,
  state: SeatCandidate['state'],
  over: Partial<SeatCandidate> = {},
): SeatCandidate => ({ seat: { runtime }, label, runtimeName: label.split(' · ')[0]!, state, reason: null, fix: null, ...over })

const PLANS = new Map<string, SeatPlan>([
  [
    'judge',
    {
      id: 'judge',
      from: 'prefer',
      winner: 1,
      blocked: null,
      ceiling: { level: 'edit', hold: 'asked' },
      candidates: [
        candidate('cursor', 'Cursor', 'passed', { reason: { kind: 'signedOut' }, fix: { kind: 'signIn', runtime: 'cursor' } }),
        candidate('claude-code', 'Claude · Opus 5 · High', 'taken'),
      ],
    },
  ],
  [
    'code-reviewer',
    {
      id: 'code-reviewer',
      from: 'machine',
      winner: 0,
      blocked: null,
      ceiling: { level: 'edit', hold: 'asked' },
      candidates: [candidate('codex', 'Codex · GPT-5.6 Sol', 'taken'), candidate('claude-code', 'Claude', 'untried')],
      own: [candidate('claude-code', 'Claude', 'taken')],
    },
  ],
  [
    'scout',
    {
      id: 'scout',
      from: 'prefer',
      winner: 1,
      blocked: null,
      ceiling: { level: 'edit', hold: 'asked' },
      candidates: [
        candidate('claude-code', 'Claude · Opus 9', 'passed', { reason: { kind: 'noModel', model: 'opus-9' }, fix: { kind: 'seats' } }),
        candidate('claude-code', 'Claude', 'taken'),
      ],
    },
  ],
])

const COPY: AgentEntry = { ...ROSTER[2]!, origin: 'user', path: '/home/dev/.harnessdesk/agents/judge/AGENT.md' }

const SEATING: MachineSeating = {
  revision: 1,
  path: '/home/dev/.harnessdesk/seating.json',
  entries: [{ id: 'code-reviewer', seats: [{ runtime: 'codex' }, { runtime: 'claude-code' }] }],
  problems: [],
}

const MODELS: readonly ModelInfo[] = [
  { id: 'opus-5', displayName: 'Opus 5', reasoningLevels: [{ id: 'high', label: 'High' }], supportsImages: false },
]

const snapshotFor = (seating: MachineSeating): AppSnapshot =>
  ({
    ...emptySnapshot(),
    status: 'open',
    home: '/home/dev',
    stateDir: '/home/dev/.harnessdesk',
    workspace: { path: '/w/storefront', name: 'storefront', lastOpenedAt: 1 },
    runtimes: [{ id: runtimeId('claude-code'), capabilities: {}, presentation: { name: 'Claude' } } as unknown as RuntimeInfo],
    agents: ROSTER,
    agentsProject: '/w/storefront',
    agentPlans: PLANS,
    seating,
  }) as unknown as AppSnapshot

const storeFor = (snapshot: AppSnapshot, overrides: Record<string, unknown> = {}): AppStore =>
  ({
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadAgents: vi.fn(async () => {}),
    openFile: vi.fn(),
    returnToWork: vi.fn(),
    revealAgent: vi.fn(async () => {}),
    customizeAgent: vi.fn(async () => COPY),
    trashAgent: vi.fn(async () => {}),
    clearMachineSeats: vi.fn(async () => {}),
    startAsAgent: vi.fn(async () => sessionKey(runtimeId('claude-code'), 's1')),
    askSeatFix: vi.fn(),
    askSettings: vi.fn(),
    loadSeating: vi.fn(async () => {}),
    setSeating: vi.fn(async () => {}),
    modelsFor: vi.fn(async () => MODELS),
    // Neutral defaults: every AgentPage render now mounts AgentAttachments
    // and AgentNotes unconditionally, so a test with no opinion about either
    // still needs a settled promise rather than "not a function". Tests
    // about the allowlists or notes themselves override these explicitly.
    readAgentAttachments: vi.fn(async () => ({
      agent: 'x',
      origin: 'user',
      agentDigest: 'd',
      skillsMode: 'runtime-defaults',
      mcpMode: 'runtime-defaults',
      declarations: [],
      support: [],
    })),
    previewAttachmentEdit: vi.fn(async () => ({ path: '/AGENT.md', digest: 'd', diff: '' })),
    writeAttachmentEdit: vi.fn(async (entry: AgentEntry) => entry),
    readAgentNotes: vi.fn(async () => ({ path: '/NOTES.md', text: null, digest: null, writable: true, problem: null })),
    clearAgentNotes: vi.fn(async () => ({ path: '/NOTES.md', text: '', digest: 'e'.repeat(64), writable: true, problem: null })),
    // Task 5's editable fields: a neutral document for whichever Agent is
    // open, so every existing test — which has no opinion about editing a
    // field — still settles rather than throwing "not a function".
    readAuthoring: vi.fn(async (target: { readonly id?: string }) => ({
      target,
      source: '---\nname: x\n---\nBrief.\n',
      digest: `digest-${target.id ?? 'x'}`,
      exists: true,
      displayPath: 'AGENT.md',
      writable: true,
      issues: [],
    })),
    previewAgentEdit: vi.fn(async () => ({ token: null, edits: [], issues: [{ at: 'file', text: 'not wired in this test', fix: '' }], resuming: false })),
    applyAuthoringSave: vi.fn(async () => ({ state: 'refused', written: [], message: 'not wired in this test' })),
    // The overview's unfinished-saves banner: neutral (none) unless a test says otherwise.
    authoringPending: vi.fn(async () => []),
    resumeAuthoringSave: vi.fn(async () => ({ token: null, edits: [], issues: [{ at: 'save', text: 'not wired in this test', fix: '' }], resuming: true })),
    discardAuthoringSave: vi.fn(async () => []),
    ...overrides,
  }) as unknown as AppStore

const AgentTestScope = ({ children, active = true }: { readonly children: ReactNode; readonly active?: boolean }) => <TopBarProvider>
  <DestinationPageScope owner="destination:agents" active={active}>{children}</DestinationPageScope>
  <TopBarOutlet owner="destination:agents" fallback={{ place: 'Agents', more: () => null }} />
</TopBarProvider>
const RosterTest = ({ focus = null }: { readonly focus?: string | null }) => {
  const [selected, setSelected] = useState(focus)
  return <AgentsRosterSection focus={selected} onFocus={setSelected} />
}
const mount = ({ seating = SEATING, ...props }: { readonly focus?: string; readonly seating?: MachineSeating } = {}) => {
  const snapshot = snapshotFor(seating)
  const store = storeFor(snapshot)
  const onLeave = vi.mocked(store.returnToWork)
  act(() => {
    root.render(
      <StoreProvider store={store}><AgentTestScope>
        <RosterTest key={props.focus ?? 'roster'} {...props} />
      </AgentTestScope></StoreProvider>,
    )
  })
  return { store, onLeave }
}

const button = (label: string): HTMLButtonElement => {
  const found = [...document.body.querySelectorAll('button')].find((one) => one.textContent?.trim() === label)
  if (found) return found
  const more = document.querySelector<HTMLButtonElement>('[data-topbar="more"] button')
  if (more) flushSync(() => more.click())
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.textContent?.trim() === label)
  if (!item) throw new Error(`no action reading “${label}”`)
  return item as HTMLButtonElement
}
const hasButton = (label: string): boolean => {
  if ([...document.body.querySelectorAll('button')].some(one => one.textContent?.trim() === label)) return true
  const more = document.querySelector<HTMLButtonElement>('[data-topbar="more"] button')
  if (!more) return false
  flushSync(() => more.click())
  const exists = [...document.querySelectorAll('[role="menuitem"]')].some(one => one.textContent?.trim() === label)
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  return exists
}
const rowFor = (name: string): HTMLButtonElement => {
  const found = [...container.querySelectorAll('button')].find((one) => one.textContent?.startsWith(name))
  if (!found) throw new Error(`no roster row for ${name}`)
  return found
}
const settle = () => act(async () => {})
function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

it('opens from its roster row, names its file, and opens or reveals it', () => {
  const { store, onLeave } = mount()
  act(() => rowFor('Judge').click())
  expect(container.querySelector('[data-slot="page-title"]')).toBeNull()
  expect(hasButton('Back to Agents')).toBe(true)
  const text = container.textContent ?? ''
  expect(text).toContain('Judge does the work.')
  expect(text).toContain('HarnessDesk › agents/judge/AGENT.md')
  act(() => button('Reveal').click())
  expect(store.revealAgent).toHaveBeenCalledWith('judge', 'builtin')
  act(() => button('Open file').click())
  expect(store.openFile).toHaveBeenCalledWith('/app/agents/judge/AGENT.md')
  expect(onLeave).toHaveBeenCalled()
})

it('names the Agent and its start in the bar, and starts the page with Back', async () => {
  mount({ focus: 'code-reviewer' })
  await settle()
  expect(container.querySelector('[data-topbar="name"] h1')?.textContent).toBe('Code reviewer')
  expect([...container.querySelectorAll('[data-topbar="acts"] button')].map(button => button.textContent)).toEqual([
    'Start a conversation',
  ])
  const back = [...container.querySelectorAll('[data-slot="toolbar"]')].find(one => one.textContent === 'Back to Agents')!
  const configuration = back.nextElementSibling!
  expect(configuration.getAttribute('data-slot')).toBe('toolbar')
  expect(configuration.textContent).toContain('Choose runtime…')
  expect(configuration.querySelector('[data-shape="face"], [data-slot="chip"]')).toBeNull()
  expect(summaryItem('Ceiling')?.textContent).toContain('Edit')
})

it('names a project Agent’s File relative to the project, since the header already says which one, with the full path on hover', () => {
  mount({ focus: 'code-reviewer' })
  const file = summaryItem('File')!
  expect(file.textContent).toContain('.harnessdesk/agents/code-reviewer/AGENT.md')
  expect(file.textContent).not.toContain('/w/storefront')
  expect(file.getAttribute('title')).toBe('/w/storefront/.harnessdesk/agents/code-reviewer/AGENT.md')
})

it('opens on the Agent Settings was asked for, and goes back to the roster', () => {
  mount({ focus: 'scout' })
  expect(container.textContent).toContain('Scout does the work.')
  act(() => button('Back to Agents').click())
  expect(container.querySelector('[data-topbar-title]')).toBeNull()
})

it('says its ceiling and lists each seat with its state here and the fix for one that fails', () => {
  const { store } = mount({ focus: 'judge' })
  const text = container.textContent ?? ''
  expect(text).toContain('May change files and commit in its own checkout, and never push.')
  expect(text).toContain('Cursor is signed out')
  expect(text).toContain('The seat it takes here')
  act(() => button('Sign in to Cursor').click())
  expect(store.askSeatFix).toHaveBeenCalledWith({ kind: 'signIn', runtime: 'cursor' }, 'judge')
})

it('lists its own seats, muted, where this Mac’s replace them', () => {
  mount({ focus: 'code-reviewer' })
  const text = container.textContent ?? ''
  expect(text).toContain('Not used on this Mac')
  expect(text).toContain('Free here')
  expect(text).toContain('Comes first over the one that ships')
  // Muted, never withdrawn: each seat of the replaced list names itself in
  // the muted ink, while this Mac's own list keeps the primary one.
  const seats = container.querySelector('section[aria-label="Seats"]')
  const names = [...(seats?.querySelectorAll('[data-slot="text"][data-role="row"]') ?? [])]
  expect(names.length).toBeGreaterThan(0)
  for (const name of names) expect(name.getAttribute('data-ink')).toBe('muted')
})

it('names its seats in the primary ink where they are the ones this Mac uses', () => {
  mount({ focus: 'judge' })
  const seats = container.querySelector('section[aria-label="Seats"]')
  const names = [...(seats?.querySelectorAll('[data-slot="text"][data-role="row"]') ?? [])]
  expect(names.length).toBeGreaterThan(0)
  for (const name of names) expect(name.getAttribute('data-ink')).toBe('primary')
})

it('shows what it answers and produces, and reads its editable Skills/Servers section from the host, never "None"', async () => {
  const { store } = mount({ focus: 'judge' })
  const text = container.textContent ?? ''
  expect(text).toContain('Approve · Request changes')
  expect(text).toContain('Review')
  await settle()
  // Task 5's replacement for the old read-only Skills row: declarations come
  // from the host (`attachment/agent`), keyed by this exact Agent/origin —
  // never rendered as "None" for whatever this fixture's own default answers.
  expect(store.readAgentAttachments).toHaveBeenCalledWith('judge', 'builtin')
  expect(container.textContent ?? '').toContain('Runtime defaults')
})

it('opens on the brief’s first paragraph, and opens the rest in the editor', () => {
  const { store, onLeave } = mount({ focus: 'judge' })
  expect(container.textContent).toContain('You review a change. Somebody else wrote it.')
  expect(container.textContent).not.toContain('Findings first.')
  act(() => button('Open in editor').click())
  expect(store.openFile).toHaveBeenCalledWith('/app/agents/judge/AGENT.md')
  expect(onLeave).toHaveBeenCalled()
})

it('starts a conversation as it without a second return-to-work after store selection', async () => {
  const { store, onLeave } = mount({ focus: 'judge' })
  act(() => button('Start a conversation').click())
  await settle()
  expect(store.startAsAgent).toHaveBeenCalledWith(expect.objectContaining({ id: 'judge' }))
  expect(onLeave).not.toHaveBeenCalled()
})

it('customizes a built-in into yours or the project’s, then opens the copy', async () => {
  const { store, onLeave } = mount({ focus: 'judge' })
  expect(hasButton('Remove…')).toBe(false)
  act(() => button('Customize…').click())
  expect(document.querySelector('[data-slot="dialog-footer-actions"] button')?.hasAttribute('data-filled')).toBe(true)
  const choices = [...document.body.querySelectorAll('[role="radio"]')].map((one) => one.textContent ?? '')
  expect(choices[0]).toContain('For storefront')
  expect(choices[1]).toContain('For you')
  act(() => (document.body.querySelectorAll('[role="radio"]')[1] as HTMLButtonElement).click())
  act(() => button('Copy and open').click())
  await settle()
  expect(store.customizeAgent).toHaveBeenCalledWith('judge', 'builtin', 'user')
  expect(store.openFile).toHaveBeenCalledWith(COPY.path)
  expect(onLeave).toHaveBeenCalled()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it.each([
  ['judge', 'Customize…'],
  ['judge', 'Choose runtime…'],
  ['judge', 'Add a seat…'],
  ['scout', 'Remove…'],
] as const)('dismisses %s %s on page deactivation and keeps it closed on return', async (id, action) => {
  const store = storeFor(snapshotFor(SEATING))
  const render = (active: boolean) => act(async () => root.render(<StoreProvider store={store}><AgentTestScope active={active}><AgentPage entry={ROSTER.find(entry => entry.id === id)!} onBack={() => {}} /></AgentTestScope></StoreProvider>))
  await render(true)
  await act(async () => button(action).click())
  expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).not.toBeNull()
  await render(false)
  expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull()
  await render(true)
  expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull()
})

it('removes one of yours to the Trash, after asking, and goes back to the roster', async () => {
  const { store } = mount({ focus: 'scout' })
  act(() => button('Remove…').click())
  act(() => button('Move to Trash').click())
  await settle()
  expect(store.trashAgent).toHaveBeenCalledWith('scout', 'user')
  expect(container.querySelector('[data-topbar-title]')).toBeNull()
})

it('Remove… lives in More and its confirm is explicitly destructive', async () => {
  mount({ focus: 'scout' })
  // More owns the destructive action; confirmation keeps its existing refusal guards.

  act(() => button('Remove…').click())
  expect(document.body.querySelector('[role="alertdialog"] [data-tone]')?.getAttribute('data-tone')).toBe('destructive')
})

it('opens a file that will not parse on why, with nothing to start', () => {
  mount({ focus: 'draft' })
  const text = container.textContent ?? ''
  expect(text).toContain('Why it will not parse')
  expect(text).toContain('"admin" is not a permission')
  expect(hasButton('Start a conversation')).toBe(false)
  expect(hasButton('Remove…')).toBe(true)
})

/*
 * Correction 2: Customize to the project is refused, server-side, for an
 * Agent whose own seats name a model, an effort or thinking (the Task 9 fix,
 * H6). `copyTargets` still offers the option; the page greys it instead of
 * withdrawing it, with the reason on screen, and never submits it.
 */
it('greys Copy to the project, with the reason on screen, when the Agent’s own seats name a model — never withdrawn', () => {
  mount({ focus: 'exact' })
  act(() => button('Customize…').click())
  const radios = [...document.body.querySelectorAll('[role="radio"]')]
  expect(radios).toHaveLength(2)
  const project = radios.find((one) => one.textContent?.includes('For storefront'))!
  expect(project.textContent).toContain('Its seats name models, and a project’s Agent names runtimes only.')
  expect(project).toHaveProperty('disabled', true)
  // The dialog opens on a target it can actually submit, not the greyed one.
  expect(button('Copy and open')).not.toHaveProperty('disabled', true)
})

/*
 * Correction 3: the placeholder entry for a project's own unreadable Agent
 * directory is not a real Agent folder — no file to open, reveal, copy or
 * remove — and the page must withhold those on its own rather than lean on
 * the host's refusal.
 */
it('offers no file action on a placeholder that is not a real Agent folder, and says why it cannot be read', () => {
  mount({ focus: '.harnessdesk/agents' })
  const text = container.textContent ?? ''
  expect(text).toContain('this directory could not be read')
  expect(hasButton('Open file')).toBe(false)
  expect(hasButton('Reveal')).toBe(false)
  expect(hasButton('Customize…')).toBe(false)
  expect(hasButton('Remove…')).toBe(false)
  expect([...document.body.querySelectorAll('button')].some((one) => one.textContent?.startsWith('Start a conversation'))).toBe(
    false,
  )
})

/*
 * Correction 4: Remove says what it does — naming the folder — and, only
 * when this Mac's own seating.json has an entry for this id (`plan.from ===
 * 'machine'`, the same signal the dry run itself uses), offers to clear it
 * too, unchecked by default, calling `agent/seating/set` with null once the
 * Remove itself has succeeded.
 */
it('names the folder on Remove, and — only when this Mac has seats for it — offers to clear them too, after the Remove succeeds', async () => {
  const { store } = mount({ focus: 'code-reviewer' })
  act(() => button('Remove…').click())
  expect(document.body.textContent).toContain('/w/storefront/.harnessdesk/agents/code-reviewer/AGENT.md')
  const checkbox = document.body.querySelector('[data-slot="checkbox"]')
  expect(checkbox).not.toBeNull()
  expect(checkbox).toHaveProperty('ariaChecked', 'false')
  act(() => (checkbox as HTMLElement).click())
  act(() => button('Move to Trash').click())
  await settle()
  expect(store.trashAgent).toHaveBeenCalledWith('code-reviewer', 'project')
  expect(store.clearMachineSeats).toHaveBeenCalledWith('code-reviewer')
})

it('offers no checkbox to clear this Mac’s seats when it has none for this Agent', async () => {
  const { store } = mount({ focus: 'scout' })
  act(() => button('Remove…').click())
  expect(document.body.querySelector('[data-slot="checkbox"]')).toBeNull()
  act(() => button('Move to Trash').click())
  await settle()
  expect(store.clearMachineSeats).not.toHaveBeenCalled()
})

/*
 * Correction 5: a refusal from the host is shown in the dialog that asked,
 * as its own sentence, and nothing closes or navigates on it.
 */
it('shows Customize’s own refusal in its dialog, and neither closes nor opens anything', async () => {
  const { store, onLeave } = mount({ focus: 'judge' })
  store.customizeAgent = vi.fn(async () => {
    throw new Error('A copy in your Agents would be shadowed by the built-in “judge” already there — remove or rename it first.')
  })
  act(() => button('Customize…').click())
  act(() => button('Copy and open').click())
  await settle()
  expect(document.body.textContent).toContain('would be shadowed by the built-in')
  expect(store.openFile).not.toHaveBeenCalled()
  expect(onLeave).not.toHaveBeenCalled()
  // Still open: the choices are still on screen.
  expect(hasButton('Cancel')).toBe(true)
})

it('shows Remove’s own refusal in its dialog on a server-only host, and stays on the page', async () => {
  const { store } = mount({ focus: 'scout' })
  store.trashAgent = vi.fn(async () => {
    throw new Error('Moving an Agent to the Trash needs the desktop app.')
  })
  act(() => button('Remove…').click())
  act(() => button('Move to Trash').click())
  await settle()
  expect(document.body.textContent).toContain('needs the desktop app')
  expect(container.querySelector('[data-slot="page-title"]')).toBeNull()
  expect(hasButton('Keep')).toBe(true)
})

/* --- On this Mac (Task 16) ------------------------------------------------ */

/**
 * A named region's own text — a real `<section aria-label>` for most of the
 * page, or, for a fact folded into the page-grammar batch's "Agent"
 * `SummaryList` (File, Ceiling), the `SummaryItem` whose own `<dt>` reads
 * this label exactly.
 */
const summaryItem = (label: string): HTMLElement | null =>
  [...container.querySelectorAll('[data-slot="summary-item"]')].find((one) => one.querySelector('dt')?.textContent === label) as HTMLElement | null
const section = (label: string): string =>
  container.querySelector(`section[aria-label="${label}"]`)?.textContent ?? summaryItem(label)?.textContent ?? ''
/** Remove lives behind each "On this Mac" row's own "… actions" menu, in row order; moving is the row's own. */
const seatMenus = (): HTMLButtonElement[] => [
  ...container.querySelectorAll<HTMLButtonElement>('section[aria-label="On this Mac"] [aria-label$=" actions"]'),
]
/** A row's overflow menu item — Base UI's `Menu.Item` renders a `<div role="menuitem">`, never a `<button>`. */
const menuItem = (label: string): HTMLElement => {
  const found = [...document.body.querySelectorAll('[role="menuitem"]')].find((one) => one.textContent?.trim() === label)
  if (!found) throw new Error(`no menu item “${label}”`)
  return found as HTMLElement
}
/** Each seat's grip: a drag handle, and ⌥↑/⌥↓ from anywhere in the row. */
const seatHandles = (scope: ParentNode = container): HTMLButtonElement[] => [
  ...scope.querySelectorAll<HTMLButtonElement>('[data-slot="sortable-handle"]'),
]
const altKey = (node: Element, key: 'ArrowUp' | 'ArrowDown'): void => {
  act(() => {
    node.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true }))
  })
}
const choose = (label: string, value: string): void => {
  const tag = [...document.body.querySelectorAll('label')].find((one) => one.textContent === label)
  const select = tag ? document.getElementById(tag.htmlFor) : null
  if (!(select instanceof HTMLSelectElement)) throw new Error(`no field labelled ${label}`)
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

it('lists this Mac’s seats in order, each with its state here, and names the file they live in', () => {
  const { store } = mount({ focus: 'code-reviewer' })
  expect(store.loadSeating).toHaveBeenCalled()
  const here = section('On this Mac')
  expect(here.indexOf('Codex · GPT-5.6 Sol')).toBeLessThan(here.indexOf('Claude'))
  expect(here).toContain('The seat it takes here')
  expect(here).toContain('Not reached: a seat before it is free')
  expect(here).toContain('~/.harnessdesk/seating.json')
})

it('no bare per-row Move up, Move down or remove button sits on "On this Mac" — every one lives behind its row’s own … menu', () => {
  mount({ focus: 'code-reviewer' })
  const here = container.querySelector('section[aria-label="On this Mac"]')!
  expect([...here.querySelectorAll('button')].some((one) => one.textContent?.trim() === 'Move up')).toBe(false)
  expect([...here.querySelectorAll('button')].some((one) => one.textContent?.trim() === 'Move down')).toBe(false)
  expect([...here.querySelectorAll('button[aria-label="Remove this seat"]')]).toHaveLength(0)
  expect(seatMenus().length).toBeGreaterThan(0)
  // Order is the row's: a grip that names its keys, not a menu row.
  expect(seatHandles()[0]?.getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown')
})

it('a seat moves, or goes, and Clear gives the Agent its own list back', async () => {
  const { store } = mount({ focus: 'code-reviewer' })
  const expected = [{ runtime: 'codex' }, { runtime: 'claude-code' }]
  expect(seatMenus()).toHaveLength(2)

  altKey(seatHandles()[0]!, 'ArrowUp')
  expect(store.setSeating).not.toHaveBeenCalled()
  altKey(seatHandles()[0]!, 'ArrowDown')
  await settle()
  expect(store.setSeating).toHaveBeenLastCalledWith(
    'code-reviewer',
    [{ runtime: 'claude-code' }, { runtime: 'codex' }],
    expected,
  )

  act(() => seatMenus()[1]!.click())
  await settle()
  expect([...document.body.querySelectorAll('[role="menuitem"]')].map((one) => one.textContent?.trim())).toEqual(['Remove seat'])
  act(() => menuItem('Remove seat').click())
  await settle()
  expect(store.setSeating).toHaveBeenLastCalledWith('code-reviewer', [{ runtime: 'codex' }], expected)
  act(() => button('Clear').click())
  await settle()
  expect(store.setSeating).toHaveBeenLastCalledWith('code-reviewer', null, expected)
})

it('a seat keeps its model and effort when it moves, and a move never empties the list', async () => {
  const seats = [
    { runtime: 'codex', model: 'gpt-5.6-sol', effort: 'high' },
    { runtime: 'claude-code', model: 'opus-5', effort: 'medium', thinking: true },
    { runtime: 'codex', model: 'gpt-5.6-sol', effort: 'high' },
  ]
  const { store } = mount({
    focus: 'code-reviewer',
    seating: { ...SEATING, entries: [{ id: 'code-reviewer', seats }] },
  })
  // Twins are still two seats: three rows, three grips.
  expect(seatHandles()).toHaveLength(3)
  altKey(seatHandles()[2]!, 'ArrowUp')
  await settle()
  expect(store.setSeating).toHaveBeenLastCalledWith('code-reviewer', [seats[0], seats[2], seats[1]], seats)
  // Moving off either end asks nothing: no write, and never a shorter or empty list.
  vi.mocked(store.setSeating).mockClear()
  altKey(seatHandles()[0]!, 'ArrowUp')
  altKey(seatHandles()[2]!, 'ArrowDown')
  expect(store.setSeating).not.toHaveBeenCalled()
  // Picked up and carried from the keyboard, too: the same seats, reordered, all there.
  act(() => seatHandles()[0]!.focus())
  act(() => { seatHandles()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })) })
  act(() => { seatHandles()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  await settle()
  const written = vi.mocked(store.setSeating).mock.calls.at(-1)?.[1] as readonly unknown[] | null
  expect(written).toEqual([seats[1], seats[0], seats[2]])
})

it('a seat carried from the keyboard keeps its focus across a slow write, and is named by what it is', async () => {
  const seats = [{ runtime: 'claude-code', model: 'opus-5' }, { runtime: 'codex' }, { runtime: 'claude-code', model: 'sonnet-5' }]
  let snapshot = snapshotFor({ ...SEATING, entries: [{ id: 'code-reviewer', seats }] })
  const listeners = new Set<() => void>()
  const writes: (() => void)[] = []
  const store = storeFor(snapshot, {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    getSnapshot: () => snapshot,
    // A slow host: each write lands only when the test lets it.
    setSeating: vi.fn((id: string, next: readonly unknown[]) => new Promise<void>((done) => {
      writes.push(() => {
        snapshot = { ...snapshot, seating: { ...snapshot.seating!, entries: [{ id, seats: next as typeof seats }] } } as AppSnapshot
        for (const listener of listeners) listener()
        done()
      })
    })),
  })
  act(() => {
    root.render(
      <StoreProvider store={store}><AgentTestScope>
        <RosterTest focus="code-reviewer" />
      </AgentTestScope></StoreProvider>,
    )
  })
  await settle()
  const grip = (): HTMLButtonElement => seatHandles().find((one) => one.getAttribute('aria-label') === 'Move Claude · opus-5')!
  const key = (name: string): void => {
    act(() => { (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) })
  }
  act(() => grip().focus())
  key(' ')
  key('ArrowDown')
  expect(store.setSeating).toHaveBeenCalledTimes(1)
  // The write is still out: the grip keeps the focus, and a second ↓ waits.
  expect(document.activeElement).toBe(grip())
  key('ArrowDown')
  expect(store.setSeating).toHaveBeenCalledTimes(1)
  await act(async () => { writes.shift()!() })
  await settle()
  expect(document.activeElement).toBe(grip())
  expect(document.body.textContent).toContain('Moved Claude · opus-5 to position 2 of 3')
  // Still carried: the next ↓ is the next write.
  key('ArrowDown')
  expect(store.setSeating).toHaveBeenLastCalledWith('code-reviewer', [seats[1], seats[2], seats[0]], [seats[1], seats[0], seats[2]])
  await act(async () => { writes.shift()!() })
  await settle()
  expect(document.activeElement).toBe(grip())
})

it('Alt+↓ on a seat’s ⋯ button moves the seat rather than opening its menu', async () => {
  const { store } = mount({ focus: 'code-reviewer' })
  altKey(seatMenus()[0]!, 'ArrowDown')
  await settle()
  expect(store.setSeating).toHaveBeenLastCalledWith('code-reviewer', [{ runtime: 'claude-code' }, { runtime: 'codex' }], [{ runtime: 'codex' }, { runtime: 'claude-code' }])
  expect(document.body.querySelector('[role="menu"]')).toBeNull()
})

it('the last seat removed gives the Agent its own list back too', async () => {
  const { store } = mount({
    focus: 'code-reviewer',
    seating: { ...SEATING, entries: [{ id: 'code-reviewer', seats: [{ runtime: 'codex' }] }] },
  })
  act(() => seatMenus()[0]!.click())
  await settle()
  act(() => menuItem('Remove seat').click())
  expect(store.setSeating).toHaveBeenLastCalledWith('code-reviewer', null, [{ runtime: 'codex' }])
})

it('disables every seat edit while a move is in flight, so a quick remove cannot undo it from the old list', async () => {
  const { store } = mount({ focus: 'code-reviewer' })
  const write = deferred<void>()
  store.setSeating = vi.fn(() => write.promise)

  altKey(seatHandles()[0]!, 'ArrowDown')
  // Every seat's own "… actions" trigger and grip waits while the move is in
  // flight — still focusable, so a keyboard move keeps its place, but inert.
  expect(seatMenus().every((one) => one.getAttribute('aria-disabled') === 'true' && !one.disabled)).toBe(true)
  expect(seatHandles().every((one) => one.getAttribute('aria-disabled') === 'true' && !one.disabled)).toBe(true)
  altKey(seatHandles()[1]!, 'ArrowUp')
  expect(button('Clear').disabled).toBe(true)
  expect(button('Add a seat…').disabled).toBe(true)

  // A disabled trigger cannot be reopened to fire a second edit from the old list.
  act(() => seatMenus()[1]!.click())
  expect(document.body.querySelector('[role="menu"]')).toBeNull()
  expect(store.setSeating).toHaveBeenCalledTimes(1)
  expect(store.setSeating).toHaveBeenCalledWith(
    'code-reviewer',
    [{ runtime: 'claude-code' }, { runtime: 'codex' }],
    [{ runtime: 'codex' }, { runtime: 'claude-code' }],
  )

  await act(async () => {
    write.resolve(undefined)
    await write.promise
  })
})

it('two pages editing one Agent refuse the stale page, reload it, and show the refusal without undoing the first edit', async () => {
  const message = "This Agent's seats on this Mac changed in another window; nothing was saved. The page now shows the current seats."
  const original = [{ runtime: 'codex' }, { runtime: 'claude-code' }]
  let hostSeats: readonly { readonly runtime: string }[] | null = original
  const firstStore = storeFor(snapshotFor(SEATING), {
    setSeating: vi.fn(async (_id: string, seats: readonly { readonly runtime: string }[] | null, expected: unknown) => {
      expect(expected).toEqual(original)
      hostSeats = seats
    }),
  })
  const staleStore = storeFor(snapshotFor(SEATING), {
    setSeating: vi.fn(async (_id: string, seats: readonly { readonly runtime: string }[] | null, expected: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(hostSeats)) throw new Error(message)
      hostSeats = seats
    }),
    loadSeating: vi.fn(async () => {}),
  })

  act(() => {
    root.render(
      <>
        <div data-page="first">
          <StoreProvider store={firstStore}><AgentTestScope>
            <AgentPage entry={ROSTER[0]!} onBack={() => {}} />
          </AgentTestScope></StoreProvider>
        </div>
        <div data-page="stale">
          <StoreProvider store={staleStore}><AgentTestScope>
            <AgentPage entry={ROSTER[0]!} onBack={() => {}} />
          </AgentTestScope></StoreProvider>
        </div>
      </>,
    )
  })
  await settle()
  vi.mocked(firstStore.loadSeating).mockClear()
  vi.mocked(staleStore.loadSeating).mockClear()
  const first = container.querySelector<HTMLElement>('[data-page="first"]')!
  const stale = container.querySelector<HTMLElement>('[data-page="stale"]')!
  const menusIn = (scope: HTMLElement): HTMLButtonElement[] => [
    ...scope.querySelectorAll<HTMLButtonElement>('[aria-label$=" actions"]'),
  ]

  altKey(seatHandles(first)[0]!, 'ArrowDown')
  await settle()
  expect(hostSeats).toEqual([{ runtime: 'claude-code' }, { runtime: 'codex' }])

  act(() => menusIn(stale)[1]!.click())
  await settle()
  act(() => menuItem('Remove seat').click())
  await settle()
  expect(staleStore.setSeating).toHaveBeenCalledWith('code-reviewer', [{ runtime: 'codex' }], original)
  expect(staleStore.loadSeating).toHaveBeenCalledTimes(1)
  expect(stale.textContent).toContain(message)
  expect(hostSeats).toEqual([{ runtime: 'claude-code' }, { runtime: 'codex' }])
})

it('adds a seat chosen in words to the end of this Mac’s list', async () => {
  const { store } = mount({ focus: 'judge' })
  expect(section('On this Mac')).toContain('Its own seats apply here')
  act(() => button('Add a seat…').click())
  await settle()
  expect(store.modelsFor).toHaveBeenCalledWith('claude-code')
  expect(document.querySelector('[data-slot="dialog-footer-actions"] button')?.hasAttribute('data-filled')).toBe(true)
  choose('Model', 'opus-5')
  choose('Effort', 'high')
  act(() => button('Add seat').click())
  await settle()
  expect(store.setSeating).toHaveBeenCalledWith(
    'judge',
    [{ runtime: 'claude-code', model: 'opus-5', effort: 'high' }],
    null,
  )
})

const CHOICE_RUNTIMES = ['runtime-a', 'runtime-b'].map((id, index) => ({
  id: runtimeId(id), capabilities: {}, presentation: { name: `Runtime ${index + 1}` },
}) as unknown as RuntimeInfo)
const CHOICE_MODELS: readonly ModelInfo[] = [{
  id: 'model-a', displayName: 'Model A', reasoningLevels: [{ id: 'high', label: 'High' }],
  thinking: 'optional', supportsImages: false,
}]
const fieldValue = (label: string): string => {
  const tag = [...document.body.querySelectorAll('label')].find(one => one.textContent === label)!
  return (document.getElementById(tag.htmlFor) as HTMLSelectElement).value
}
const renderChoicePage = (snapshot: AppSnapshot, overrides: Record<string, unknown> = {}) => {
  const store = storeFor(snapshot, { modelsFor: vi.fn(async () => CHOICE_MODELS), ...overrides })
  act(() => root.render(<StoreProvider store={store}><AgentTestScope><AgentPage entry={ROSTER[2]!} onBack={() => {}} /></AgentTestScope></StoreProvider>))
  return store
}

it('offers runtime choice and customization directly without duplicating customization in More', async () => {
  mount({ focus: 'judge' })
  const actions = [...container.querySelectorAll('button')].map(one => one.textContent?.trim())
  expect(actions).toContain('Choose runtime…')
  expect(actions).toContain('Customize…')
  act(() => document.querySelector<HTMLButtonElement>('[data-topbar="more"] button')!.click())
  await settle()
  expect([...document.querySelectorAll('[role="menuitem"]')].some(one => one.textContent?.trim() === 'Customize…')).toBe(false)
})

it('primary runtime choice prefills the first local seat and replaces it while preserving later fallbacks', async () => {
  const seats: readonly FlowSeat[] = [
    { runtime: 'runtime-a', model: 'model-a', effort: 'high', thinking: true },
    { runtime: 'runtime-b', model: 'fallback-b' },
    { runtime: 'runtime-a', effort: 'low' },
  ]
  const snapshot = { ...snapshotFor({ ...SEATING, entries: [{ id: 'judge', seats }] }), runtimes: CHOICE_RUNTIMES, activeRuntime: runtimeId('runtime-b') }
  const store = renderChoicePage(snapshot)
  await act(async () => button('Choose runtime…').click())
  expect(fieldValue('Runtime')).toBe('runtime-a')
  expect(fieldValue('Model')).toBe('model-a')
  expect(fieldValue('Effort')).toBe('high')
  expect(document.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true')
  choose('Runtime', 'runtime-b')
  await settle()
  await act(async () => button('Save choice').click())
  expect(store.setSeating).toHaveBeenCalledWith('judge', [{ runtime: 'runtime-b' }, seats[1], seats[2]], seats)
  expect(store.customizeAgent).not.toHaveBeenCalled()
  expect(store.previewAgentEdit).not.toHaveBeenCalled()
})

it('names what a seat with nothing chosen gets, and offers the efforts of that model', async () => {
  const models: readonly ModelInfo[] = [
    { id: 'model-a', displayName: 'Model A', isDefault: true, reasoningLevels: [{ id: 'low', label: 'Low' }], supportsImages: false },
    { id: 'model-b', displayName: 'Model B', reasoningLevels: [{ id: 'high', label: 'High' }], supportsImages: false },
  ]
  const snapshot = { ...snapshotFor({ ...SEATING, entries: [{ id: 'judge', seats: [{ runtime: 'runtime-a' }] }] }), runtimes: CHOICE_RUNTIMES }
  const startModelFor = vi.fn(async () => null)
  const folder = defaultsFolder(snapshot, null)
  renderChoicePage({ ...snapshot, startModels: { [startKey('runtime-a', folder)]: { model: 'model-b', note: null, effort: 'high', effortLabel: 'High' } } },
    { modelsFor: vi.fn(async () => models), startModelFor })
  await act(async () => button('Choose runtime…').click())
  const offered = (label: string): (string | null)[] => {
    const tag = [...document.body.querySelectorAll('label')].find(one => one.textContent === label)!
    return [...(document.getElementById(tag.htmlFor) as HTMLSelectElement).options].map(one => one.textContent)
  }
  expect(offered('Model')).toEqual(['Default · Model B', 'Model A', 'Model B'])
  expect(offered('Effort')).toEqual(['Default · High', 'High'])
  expect(startModelFor).not.toHaveBeenCalled()
  // Another model's default effort is not known here, so it is not named.
  choose('Model', 'model-a')
  expect(offered('Effort')).toEqual(['Default', 'Low'])
})

it('lists one row called Default for a seat saved with the effort its agent calls Default, and keeps what it saved', async () => {
  const seats = [{ runtime: 'runtime-a', model: 'model-a', effort: 'default' }]
  const store = renderChoicePage({ ...snapshotFor({ ...SEATING, entries: [{ id: 'judge', seats }] }), runtimes: CHOICE_RUNTIMES })
  await act(async () => button('Choose runtime…').click())
  const tag = [...document.body.querySelectorAll('label')].find(one => one.textContent === 'Effort')!
  expect([...(document.getElementById(tag.htmlFor) as HTMLSelectElement).options].map(one => one.textContent)).toEqual(['Default', 'High'])
  expect(fieldValue('Effort')).toBe('')
  await act(async () => button('Save choice').click())
  expect(store.setSeating).toHaveBeenCalledWith('judge', seats, seats)
})

it('primary runtime choice uses the actual winning preset seat and creates a local override', async () => {
  const winning = { runtime: 'runtime-b', model: 'model-a', effort: 'high', thinking: false }
  const snapshot = { ...snapshotFor({ ...SEATING, entries: [] }), runtimes: CHOICE_RUNTIMES,
    agentPlans: new Map([['judge', { ...PLANS.get('judge')!, winner: 1, candidates: [
      candidate('runtime-a', 'Runtime 1', 'passed'),
      candidate('runtime-b', 'Runtime 2 · Model A · High', 'taken', { seat: winning }),
    ] }]]) }
  const store = renderChoicePage(snapshot)
  await act(async () => button('Choose runtime…').click())
  expect(fieldValue('Runtime')).toBe('runtime-b')
  expect(fieldValue('Model')).toBe('model-a')
  expect(fieldValue('Effort')).toBe('high')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('on this Mac only')
  await act(async () => button('Save choice').click())
  expect(store.setSeating).toHaveBeenCalledWith('judge', [winning], null)
  expect(store.customizeAgent).not.toHaveBeenCalled()
})

it.each(['runtime-a', 'runtime-b'])('primary runtime choice falls back to an available active runtime when active is %s', async active => {
  const snapshot = { ...snapshotFor({ ...SEATING, entries: [] }), runtimes: CHOICE_RUNTIMES,
    activeRuntime: runtimeId(active), agentPlans: new Map(),
    healthByRuntime: { 'runtime-a': { state: 'unavailable' as const, reason: 'notInstalled' as const, message: 'Not installed' }, 'runtime-b': { state: 'ready' as const } },
  }
  renderChoicePage(snapshot)
  await act(async () => button('Choose runtime…').click())
  expect(fieldValue('Runtime')).toBe('runtime-b')
})

it('primary runtime choice freezes the compared local list and keeps a concurrent-edit refusal visible', async () => {
  const original = [{ runtime: 'runtime-a' }, { runtime: 'runtime-b' }]
  const current = [{ runtime: 'runtime-b', model: 'newer-choice' }]
  let snapshot = { ...snapshotFor({ ...SEATING, entries: [{ id: 'judge', seats: original }] }), runtimes: CHOICE_RUNTIMES }
  const listeners = new Set<() => void>()
  const message = 'The choices changed in another window; nothing was saved.'
  const store = renderChoicePage(snapshot, {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    setSeating: vi.fn(async (_id: string, _seats: readonly FlowSeat[] | null, expected: readonly FlowSeat[] | null) => {
      if (JSON.stringify(expected) !== JSON.stringify(current)) throw new Error(message)
    }),
  })
  await act(async () => button('Choose runtime…').click())
  vi.mocked(store.loadSeating).mockClear()
  await act(async () => {
    snapshot = { ...snapshot, seating: { ...SEATING, entries: [{ id: 'judge', seats: current }] } }
    for (const listener of listeners) listener()
  })
  choose('Runtime', 'runtime-b')
  await settle()
  await act(async () => button('Save choice').click())
  expect(store.setSeating).toHaveBeenCalledWith('judge', [{ runtime: 'runtime-b' }, original[1]], original)
  expect(store.loadSeating).toHaveBeenCalledOnce()
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(message)
})

it('primary runtime replacement works at the preference cap while fallback append stays disabled', async () => {
  const seats = Array.from({ length: SEAT_PREFERENCE_LIMIT }, () => ({ runtime: 'runtime-a' }))
  const store = renderChoicePage({ ...snapshotFor({ ...SEATING, entries: [{ id: 'judge', seats }] }), runtimes: CHOICE_RUNTIMES })
  expect(button('Add a seat…').disabled).toBe(true)
  expect(button('Choose runtime…').disabled).toBe(false)
  await act(async () => button('Choose runtime…').click())
  choose('Runtime', 'runtime-b')
  await settle()
  await act(async () => button('Save choice').click())
  expect(store.setSeating).toHaveBeenCalledWith('judge', [{ runtime: 'runtime-b' }, ...seats.slice(1)], seats)
})

it('primary runtime choice cannot overwrite an unreadable local file', () => {
  const store = renderChoicePage({ ...snapshotFor({ ...SEATING, entries: [], problems: [{ id: null, at: '', text: 'Cannot read choices' }] }), runtimes: CHOICE_RUNTIMES })
  expect(button('Choose runtime…').disabled).toBe(true)
  expect(button('Choose runtime…').title).toContain('cannot be read')
  act(() => button('Choose runtime…').click())
  expect(store.setSeating).not.toHaveBeenCalled()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('primary runtime choice shows model-read failures and recovers when another runtime is selected', async () => {
  const seats = [{ runtime: 'runtime-a' }]
  const store = renderChoicePage({ ...snapshotFor({ ...SEATING, entries: [{ id: 'judge', seats }] }), runtimes: CHOICE_RUNTIMES }, {
    modelsFor: vi.fn(async (runtime: string) => {
      if (runtime === 'runtime-a') throw new Error('Models could not be read.')
      return CHOICE_MODELS
    }),
  })
  await act(async () => button('Choose runtime…').click())
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Models could not be read.')
  expect(button('Save choice').disabled).toBe(true)
  choose('Runtime', 'runtime-b')
  await settle()
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('Models could not be read.')
  await act(async () => button('Save choice').click())
  expect(store.setSeating).toHaveBeenCalledWith('judge', [{ runtime: 'runtime-b' }], seats)
})

it('primary runtime choice retains an unavailable saved model until the person chooses its replacement', async () => {
  const seats = [{ runtime: 'runtime-a', model: 'retired-model', effort: 'high' }]
  const store = renderChoicePage({ ...snapshotFor({ ...SEATING, entries: [{ id: 'judge', seats }] }), runtimes: CHOICE_RUNTIMES })
  await act(async () => button('Choose runtime…').click())
  expect(fieldValue('Model')).toBe('retired-model')
  expect(button('Save choice').disabled).toBe(true)
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('This model is unavailable.')
  choose('Model', 'model-a')
  await settle()
  await act(async () => button('Save choice').click())
  expect(store.setSeating).toHaveBeenCalledWith('judge', [{ runtime: 'runtime-a', model: 'model-a' }], seats)
})

it('primary runtime choice cannot preserve an over-cap local preference list', () => {
  const seats = Array.from({ length: SEAT_PREFERENCE_LIMIT + 1 }, () => ({ runtime: 'runtime-a' }))
  renderChoicePage({ ...snapshotFor({ ...SEATING, entries: [{ id: 'judge', seats }] }), runtimes: CHOICE_RUNTIMES })
  expect(button('Choose runtime…').disabled).toBe(true)
  expect(button('Choose runtime…').title).toContain(`at most ${SEAT_PREFERENCE_LIMIT}`)
})

it('primary runtime choice can clear saved effort after the runtime stops offering effort levels', async () => {
  const seats = [{ runtime: 'runtime-a', model: 'model-a', effort: 'retired-effort' }]
  const store = renderChoicePage({ ...snapshotFor({ ...SEATING, entries: [{ id: 'judge', seats }] }), runtimes: CHOICE_RUNTIMES }, {
    modelsFor: vi.fn(async () => [{ ...CHOICE_MODELS[0]!, reasoningLevels: [] }]),
  })
  await act(async () => button('Choose runtime…').click())
  expect(button('Save choice').disabled).toBe(true)
  expect(fieldValue('Effort')).toBe('retired-effort')
  choose('Effort', '')
  await act(async () => button('Save choice').click())
  expect(store.setSeating).toHaveBeenCalledWith('judge', [{ runtime: 'runtime-a', model: 'model-a' }], seats)
})

it('an entry this Mac cannot read says where and why; a file that will not read is not written over from here', () => {
  mount({
    focus: 'judge',
    seating: {
      ...SEATING,
      entries: [],
      problems: [{ id: 'judge', at: '[1]', text: '"+fast" is not a switch a seat takes — the only one is +thinking' }],
    },
  })
  expect(section('On this Mac')).toContain('"+fast" is not a switch a seat takes')
  expect(section('On this Mac')).toContain('At [1] in its entry')
  expect(button('Add a seat…').disabled).toBe(false)

  mount({ focus: 'judge', seating: { ...SEATING, entries: [], problems: [{ id: null, at: '', text: 'it is not JSON' }] } })
  expect(section('On this Mac')).toContain('it is not JSON')
  expect(button('Add a seat…').disabled).toBe(true)
})

it('a seat its runtime cannot give is fixed on this page, by a seat for this Mac', async () => {
  mount({ focus: 'scout' })
  expect(section('Seats')).toContain('Claude does not offer this model')
  act(() => button('Edit seats for this Mac').click())
  await settle()
  expect(document.body.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('A seat for Scout on this Mac')
})

/*
 * Correction 1 (task-16-corrections.md): until the dry run catches up with a
 * reorder, a row reads "Checking…" rather than lend one seat's words to
 * another — proven directly against the `weighed` guard: this Mac's own two
 * seats, but a plan whose candidates do not (yet) match them one for one.
 */
it('reads a row as “Checking…” when the dry run has not caught up with this Mac’s own list yet', () => {
  mount({
    focus: 'code-reviewer',
    seating: { ...SEATING, entries: [{ id: 'code-reviewer', seats: [{ runtime: 'claude-code' }, { runtime: 'codex' }] }] },
  })
  // The order above is the reverse of PLANS' code-reviewer candidates
  // (codex, then claude-code) — `sameSeat` fails at index 0, so nothing here
  // borrows either seat's words.
  const here = section('On this Mac')
  expect(here).toContain('Checking…')
  expect(here).not.toContain('Codex · GPT-5.6 Sol')
})

/*
 * Correction 2 (task-16-corrections.md): a model id may itself contain `=`,
 * `/` or `+` — the host writes the long form, and the dialog does nothing
 * special with it, so an id with a `/` in it must round-trip untouched.
 */
it('passes a model id with a slash in it through untouched — no special-casing', async () => {
  const { store } = mount({ focus: 'judge' })
  store.modelsFor = vi.fn(async () => [
    { id: 'gpt-5.6/preview', displayName: 'GPT-5.6 Preview', reasoningLevels: [], supportsImages: false },
  ])
  act(() => button('Add a seat…').click())
  await settle()
  choose('Model', 'gpt-5.6/preview')
  act(() => button('Add seat').click())
  await settle()
  expect(store.setSeating).toHaveBeenCalledWith(
    'judge',
    [{ runtime: 'claude-code', model: 'gpt-5.6/preview' }],
    null,
  )
})

it('only an editable flagged Agent offers Update…, and it opens from the Ceiling section', async () => {
  const project = mount({ focus: 'code-reviewer' })
  project.store.previewCeiling = vi.fn(async (_entry, level) => ({
    path: '/w/storefront/.harnessdesk/agents/code-reviewer/AGENT.md',
    digest: `preview-${level}`,
    line: 3,
    before: 'permission: read',
    after: `ceiling: ${level}`,
    diff: `--- a/AGENT.md\n+++ b/AGENT.md\n@@ -3 +3 @@\n-permission: read\n+ceiling: ${level}\n`,
  }))
  project.store.writeCeiling = vi.fn(async (entry) => entry)
  expect(section('Ceiling')).toContain("this file's older permission line")
  act(() => button('Update…').click())
  await settle()
  expect(document.body.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Update Code reviewer')
  act(() => button('Cancel').click())

  mount({ focus: 'judge' })
  expect(section('Ceiling')).not.toContain('Update…')

  const explicit = agent('explicit', 'Explicit', 'user', {
    definition: { ...agent('explicit', 'Explicit', 'user').definition!, ceilingFrom: 'ceiling' },
  })
  const snapshot = { ...snapshotFor(SEATING), agents: [explicit], agentPlans: new Map() } as AppSnapshot
  const store = storeFor(snapshot)
  act(() => root.render(<StoreProvider store={store}><AgentTestScope><AgentPage entry={explicit} onBack={() => {}} /></AgentTestScope></StoreProvider>))
  expect(section('Ceiling')).not.toContain('Update…')
})

it('a legacy Agent’s Ceiling row offers one action, never both Update… and an always-refusing Edit…', () => {
  mount({ focus: 'code-reviewer' })
  const ceiling = summaryItem('Ceiling')!
  const labels = [...ceiling.querySelectorAll('button')].map((one) => one.textContent?.trim())
  expect(labels).toContain('Update…')
  expect(labels).not.toContain('Edit…')
})

it('a successful update removes the flag, and project navigation closes an old preview', async () => {
  let snapshot = snapshotFor(SEATING)
  const listeners = new Set<() => void>()
  const pending = deferred<import('@harnessdesk/protocol').CeilingUpdate>()
  const store = storeFor(snapshot, {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    previewCeiling: vi.fn()
      .mockResolvedValueOnce({
        path: ROSTER[0]!.path,
        digest: 'shown-digest',
        line: 3,
        before: 'permission: edit',
        after: 'ceiling: edit',
        diff: '-permission: edit\n+ceiling: edit\n',
      })
      .mockReturnValueOnce(pending.promise),
    writeCeiling: vi.fn(async (entry: AgentEntry) => {
      const written = { ...entry, digest: 'written', definition: { ...entry.definition!, ceilingFrom: 'ceiling' as const } }
      snapshot = { ...snapshot, agents: snapshot.agents?.map((one) => one.path === entry.path ? written : one) ?? null }
      for (const listener of listeners) listener()
      return written
    }),
  })
  act(() => root.render(
    <StoreProvider store={store}><AgentTestScope>
      <RosterTest focus="code-reviewer" />
    </AgentTestScope></StoreProvider>,
  ))

  act(() => button('Update…').click())
  await vi.waitFor(() => expect(button('Write this line').disabled).toBe(false))
  act(() => button('Write this line').click())
  await settle()
  expect(section('Ceiling')).not.toContain("this file's older permission line")
  expect(section('Ceiling')).not.toContain('Update…')

  act(() => {
    snapshot = {
      ...snapshot,
      workspace: { path: '/w/another', name: 'another', lastOpenedAt: 2 }, agentsProject: '/w/another',
      agents: [{ ...ROSTER[0]!, path: '/w/another/.harnessdesk/agents/code-reviewer/AGENT.md' }],
    }
    for (const listener of listeners) listener()
  })
  await vi.waitFor(() => expect(hasButton('Update…')).toBe(true))
  act(() => button('Update…').click())
  await act(async () => {
    snapshot = { ...snapshot, workspace: { path: '/w/third', name: 'third', lastOpenedAt: 3 } }
    for (const listener of listeners) listener()
  })
  expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  await act(async () => pending.resolve({
    path: '/w/another/.harnessdesk/agents/code-reviewer/AGENT.md',
    digest: 'late',
    line: 3,
    before: 'permission: edit',
    after: 'ceiling: edit',
    diff: '-permission: edit\n+ceiling: edit\n',
  }))
  expect(store.writeCeiling).toHaveBeenCalledTimes(1)
})

it('a migrated Agent’s ceiling offers Edit… beside the legacy Update…, through the same authoring path as its other fields', async () => {
  const migrated = agent('explicit', 'Explicit', 'user', {
    definition: { ...agent('explicit', 'Explicit', 'user').definition!, ceilingFrom: 'ceiling', ceiling: 'read' },
  })
  const snapshot = { ...snapshotFor(SEATING), agents: [migrated], agentPlans: new Map() } as AppSnapshot
  const previewAgentEdit = vi.fn(async () => ({
    token: 'ceiling-tok',
    edits: [{ path: migrated.path, before: 'ceiling: read', after: 'ceiling: edit' }],
    issues: [],
    resuming: false,
  }))
  const applyAuthoringSave = vi.fn(async () => ({ state: 'applied', written: [migrated.path], message: 'Saved.' }))
  const store = storeFor(snapshot, { previewAgentEdit, applyAuthoringSave })
  act(() => root.render(<StoreProvider store={store}><AgentTestScope><AgentPage entry={migrated} onBack={() => {}} /></AgentTestScope></StoreProvider>))

  // Nothing to update: this Agent already reads `ceiling:`.
  expect(section('Ceiling')).not.toContain('Update…')
  const edit = [...(summaryItem('Ceiling')?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((one) => one.textContent?.trim() === 'Edit…')
  if (!edit) throw new Error('no Edit… on the Ceiling row')
  // Disabled until its document is read — the digest an edit previews against.
  await vi.waitFor(() => expect(edit.hasAttribute('disabled')).toBe(false))
  act(() => edit.click())
  await settle()

  const ceilingDialog = document.body.querySelector('[role="dialog"]')!
  expect(ceilingDialog.textContent).toContain('Edit Ceiling')
  const editChoice = [...ceilingDialog.querySelectorAll<HTMLElement>('button, [role="radio"]')].find((one) => one.textContent?.startsWith('Edit'))!
  act(() => editChoice.click())
  await settle()
  expect(previewAgentEdit).toHaveBeenCalledWith(
    { kind: 'agent', origin: 'user', id: 'explicit' },
    'digest-explicit',
    { key: 'ceiling', value: 'edit' },
  )

  act(() => {
    const save = [...ceilingDialog.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Save')!
    save.click()
  })
  await settle()
  expect(applyAuthoringSave).toHaveBeenCalledWith('ceiling-tok')
})

it('Seats’ own Edit… opens the same authoring path for prefer, and a legacy-permission Agent’s ceiling still refuses there rather than being silently reinterpreted', async () => {
  // The default `agent()` fixture is `ceilingFrom: 'permission'` — this
  // proves prefer editing on a legacy Agent works read/writes seats without
  // ever touching its ceiling, and that a *ceiling* edit attempted through
  // the same document still comes back refused in the host's own words.
  const previewAgentEdit = vi.fn(async (_target: unknown, _digest: string, edit: { readonly key: string }) =>
    edit.key === 'prefer'
      ? { token: 'prefer-tok', edits: [{ path: ROSTER[0]!.path, before: 'prefer: []', after: 'prefer: [claude-code]' }], issues: [], resuming: false }
      : { token: null, edits: [], issues: [{ at: 'ceiling', text: 'This Agent still says permission:, which is read differently from a ceiling.', fix: 'Update it to a ceiling from the Agent page first, then change it here.' }], resuming: false })
  const store = storeFor(snapshotFor(SEATING), { previewAgentEdit })
  act(() => root.render(<StoreProvider store={store}><AgentTestScope><RosterTest focus="code-reviewer" /></AgentTestScope></StoreProvider>))

  const editSeats = await vi.waitFor(() => {
    const found = [...container.querySelectorAll<HTMLButtonElement>('section[aria-label="Seats"] button')].find((one) => one.textContent?.trim() === 'Edit…')
    if (!found) throw new Error('no Edit… on Seats yet')
    return found
  })
  act(() => editSeats.click())
  await settle()
  const dialog = document.body.querySelector('[role="dialog"]')
  expect(dialog?.textContent).toContain('Edit Seats for Code reviewer')
  // Move up/down/remove live behind the seat's own "… actions" menu now, not
  // as a standing per-row button.
  const seatActions = dialog!.querySelector('[aria-label="Claude seat actions"]') as HTMLButtonElement
  expect(seatActions).not.toBeNull()

  act(() => seatActions.click())
  await settle()
  act(() => {
    const remove = [...document.body.querySelectorAll('[role="menuitem"]')].find((one) => one.textContent?.trim() === 'Remove seat') as HTMLElement
    remove.click()
  })
  await settle()
  expect(previewAgentEdit).toHaveBeenLastCalledWith(
    { kind: 'agent', origin: 'project', id: 'code-reviewer', root: '/w/storefront' },
    'digest-code-reviewer',
    { key: 'prefer', value: [] },
  )
})

/*
 * #897. An Agent whose ceiling is above edit could only ever be seated at edit
 * from the app, so an MCP server — which needs a Seat that may merge — never
 * loaded there. Its page now offers the level to start at, up to its ceiling,
 * by a person's explicit choice, each level saying how the runtime that would
 * take the seat keeps to it; the plain Start is unchanged.
 */
const higher = (ceiling: 'edit' | 'merge', holds: readonly string[], unheld: 'seat' | 'refuse' = 'seat') => {
  const entry: AgentEntry = {
    ...ROSTER[2]!,
    definition: { ...ROSTER[2]!.definition!, ceiling, ceilingFrom: 'ceiling', mcp: ['review-tools'] } as AgentEntry['definition'],
  }
  const snapshot = {
    ...snapshotFor(SEATING),
    agents: [entry],
    runtimes: [{
      id: runtimeId('claude-code'), capabilities: {}, presentation: { name: 'Claude' },
      ceilings: Object.fromEntries(holds.map((level) => [level, { how: 'its own control' }])),
    } as unknown as RuntimeInfo],
  } as unknown as AppSnapshot
  const store = storeFor(snapshot, { loadUnheldCeilings: vi.fn(async () => unheld) })
  const onLeave = vi.mocked(store.returnToWork)
  act(() => {
    root.render(
      <StoreProvider store={store}><AgentTestScope>
        <AgentPage entry={entry} onBack={() => {}} />

      </AgentTestScope></StoreProvider>,
    )
  })
  return { store, onLeave }
}

const radios = () => [...document.body.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] [role="radio"]')]
const confirmButton = () => [...document.body.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((one) => one.textContent?.startsWith('Start at'))!

it('an Agent above edit can be started at a higher ceiling by choice, says how each is kept, and what merge loads', async () => {
  const { store, onLeave } = higher('merge', ['edit', 'publish', 'merge'])
  await settle()
  act(() => button('Start at a higher ceiling…').click())
  await settle()
  expect(radios().map((one) => one.textContent)).toEqual([
    expect.stringContaining('Edit'),
    expect.stringContaining('Publish'),
    expect.stringContaining('Merge'),
  ])
  expect(radios()[0]!.getAttribute('aria-checked')).toBe('true')
  expect(radios()[2]!.textContent).toContain('Held: its own control.')
  expect(radios()[2]!.textContent).toContain('Seat at Merge to load its MCP server.')
  expect(confirmButton().textContent).toBe('Start at Edit')
  act(() => radios()[2]!.click())
  expect(confirmButton().textContent).toBe('Start at Merge')
  act(() => confirmButton().click())
  await settle()
  expect(store.startAsAgent).toHaveBeenCalledWith(expect.objectContaining({ id: 'judge' }), { ceiling: 'merge' })
  expect(onLeave).not.toHaveBeenCalled()
})

it('a level its runtime can only be asked to keep says so, and is offered only while this Mac seats such a ceiling', async () => {
  const seats = higher('merge', ['edit'])
  await settle()
  act(() => button('Start at a higher ceiling…').click())
  await settle()
  expect(radios()[2]!.disabled).toBe(false)
  expect(radios()[2]!.textContent).toContain('Asked, not held')
  expect(radios()[2]!.textContent).toContain('The desk\'s own tools still refuse anything above it.')
  act(() => [...document.body.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((one) => one.textContent === 'Keep')!.click())
  await settle()
  act(() => button('Start a conversation').click())
  await settle()
  expect(seats.store.startAsAgent).toHaveBeenCalledWith(expect.objectContaining({ id: 'judge' }))
  act(() => root.unmount())
  root = createRoot(container)

  higher('merge', ['edit'], 'refuse')
  await settle()
  act(() => button('Start at a higher ceiling…').click())
  await settle()
  expect(radios()[0]!.disabled).toBe(false)
  expect(radios()[2]!.disabled).toBe(true)
  expect(radios()[2]!.textContent).toContain('does not seat a ceiling its runtime cannot hold')
})

it('an Agent whose ceiling is edit offers no higher start', async () => {
  higher('edit', ['edit', 'publish', 'merge'])
  await settle()
  expect(hasButton('Start at a higher ceiling…')).toBe(false)
})

it.each([
  { realPath: '/w/storefront', checkoutRoot: null, expected: '/w/storefront' },
  { realPath: '/w/linked/pkg', checkoutRoot: '/w/linked', expected: '/w/linked' },
])('reads the selected Agent file from its physical checkout at $expected', async ({ realPath, checkoutRoot, expected }) => {
  const entry = ROSTER[0]!
  const workspace = { path: '/w/selected', realPath, checkoutRoot, folderIdentity: 'captured', name: 'selected', lastOpenedAt: 1 }
  const snapshot = { ...snapshotFor(SEATING), workspace, agentsProject: workspace.path }
  const store = storeFor(snapshot)
  await act(async () => root.render(<StoreProvider store={store}><AgentTestScope>
    <AgentPage entry={entry} onBack={() => {}} />
  </AgentTestScope></StoreProvider>))
  expect(store.readAuthoring).toHaveBeenCalledWith({ kind: 'agent', origin: 'project', id: entry.id, root: expected })
})

it('dismisses a selected Agent’s pending edit when the same folder path reopens with a new identity', async () => {
  const workspace = { path: '/w/selected', realPath: '/w/storefront', folderIdentity: 'first', name: 'selected', lastOpenedAt: 1 }
  let snapshot: AppSnapshot = { ...snapshotFor(SEATING), workspace, agentsProject: workspace.path }
  const listeners = new Set<() => void>()
  const preview = deferred<import('@harnessdesk/protocol').CeilingUpdate>()
  const store = storeFor(snapshot, {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    previewCeiling: vi.fn(() => preview.promise), writeCeiling: vi.fn(),
  })
  await act(async () => root.render(<StoreProvider store={store}><AgentTestScope>
    <RosterTest focus="code-reviewer" />
  </AgentTestScope></StoreProvider>))
  await act(async () => button('Update…').click())
  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
  await act(async () => {
    snapshot = { ...snapshot, workspace: { ...workspace, folderIdentity: 'second' } }
    for (const listener of listeners) listener()
  })
  await act(async () => preview.resolve({ path: ROSTER[0]!.path, digest: 'first', line: 3, before: 'permission: read', after: 'ceiling: read', diff: 'diff' }))
  expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  expect(store.readAuthoring).toHaveBeenCalledTimes(2)
  expect(store.writeCeiling).not.toHaveBeenCalled()
})

it.each(['found', 'refused'] as const)('keeps the roster visible when a file read is %s after Back to Agents', async outcome => {
  const base = snapshotFor(SEATING)
  const workspace = { ...base.workspace!, realPath: '/w/storefront', folderIdentity: 'selected' }
  const entry = ROSTER.find(one => one.origin === 'project')!
  const pending = deferred<void>()
  const store = storeFor({ ...base, workspace }, {
    readAgent: vi.fn(async () => {
      await pending.promise
      if (outcome === 'refused') throw new Error('The selected folder changed.')
      return entry
    }),
    resultNotice: vi.fn(),
  })
  await act(async () => root.render(<StoreProvider store={store}><AgentTestScope>
    <RosterTest focus={entry.id} />
  </AgentTestScope></StoreProvider>))
  await act(async () => button('Open file').click())
  expect(store.readAgent).toHaveBeenCalledWith(entry.id, workspace.realPath)
  await act(async () => button('Back to Agents').click())
  await act(async () => pending.resolve())
  expect(hasButton('New Agent…')).toBe(true)
  expect(store.openFile).not.toHaveBeenCalled()
  expect(store.returnToWork).not.toHaveBeenCalled()
  expect(store.resultNotice).not.toHaveBeenCalled()
})
