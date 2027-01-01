import { EDIT_TEAM_START_POLICY } from '../preview/front-door-edit-fixture'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { AgentEntry, CompiledFlow, FlowEntry, FlowPolicy, FlowPreview, FlowPreviewSeat, SeatCandidate, SeatPlan } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot } from '../state/snapshot'
import type { AppStore } from '../state/store'
import { FlowPreviewReport, FlowStart, IndependentAnswers, type FlowChoice } from './FlowStart'
import { TEAM_START_POLICIES } from '../preview/team-start-fixture'
import { withAttemptCheck, withComparisonJudge, withTeamReviewCheck } from '../lib/team-start'
import { CONTEST_START_POLICY } from '../lib/contest-start-fixture'
import { canvasDOM } from '../test/flow-canvas-dom'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  canvasDOM()
  await import('../design/patterns/FlowCanvas/Engine')
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks(); vi.unstubAllGlobals()
})

const AGENT = (id: string, name: string): AgentEntry => ({
  id, origin: 'project', path: `/repo/.harnessdesk/agents/${id}/AGENT.md`, problems: [], shadows: [],
  definition: { name, description: null, ceiling: 'edit', ceilingFrom: 'ceiling', answers: [], prefer: [], order: '' } as unknown as AgentEntry['definition'],
  digest: 'd1',
})

const candidate = (over: Partial<SeatCandidate> = {}): SeatCandidate => ({
  seat: { runtime: 'codex' }, label: 'Codex', runtimeName: 'Codex', state: 'passed',
  reason: { kind: 'signedOut' }, fix: { kind: 'signIn', runtime: 'codex' }, ...over,
})

const compiled = (extra: Partial<CompiledFlow['document']> = {}): CompiledFlow => ({
  document: {
    format: 'agents',
    flow: { version: 2, name: 'Fix', inputs: [], roles: [], rules: [], seed: { role: 'writer', title: 'Go' }, messaging: 'board-only', wait: 240 },
    ...extra,
  } as CompiledFlow['document'],
  bindings: [], problems: [],
})

const emptyPreview = (): FlowPreview => ({ token: 't', compiled: compiled(), seats: [], commands: [], guards: [], messaging: 'board-only', problems: [] })

const store = (options: {
  readonly entries: readonly FlowEntry[]
  readonly agents?: readonly AgentEntry[]
  readonly runtimes?: ReturnType<typeof emptySnapshot>['runtimes']
  readonly source: (id: string) => Promise<string> | string
  readonly preview: (source: string, options?: { readonly independent?: readonly string[] }) => Promise<FlowPreview> | FlowPreview
}): AppStore =>
  ({
    subscribe: () => () => {},
    getSnapshot: (() => { const snapshot = { ...emptySnapshot(), runtimes: options.runtimes ?? [] }; return () => snapshot })(),
    flowGeneration: () => 0,
    flowCatalog: vi.fn().mockResolvedValue(options.entries),
    agentsIn: vi.fn().mockResolvedValue(options.agents ?? []),
    flowSource: vi.fn((_root: string, id: string) => Promise.resolve(options.source(id))),
    previewFlow: vi.fn((_root: string, source: string, _vars?: unknown, previewOptions?: { readonly independent?: readonly string[] }) => Promise.resolve(options.preview(source, previewOptions))),
    modelsFor: vi.fn().mockResolvedValue([]),
    readDeclarations: vi.fn().mockResolvedValue(undefined),
    startModelFor: vi.fn().mockResolvedValue(null),
  }) as unknown as AppStore

const ENTRY = (id: string): FlowEntry => ({ id, origin: 'project', path: `.harnessdesk/flows/${id}.yml`, name: id, description: null, format: 'agents', problem: null, shadows: [] })

const seat = (role: string, reviews: boolean): FlowPreviewSeat => ({
  role, index: 0, agent: role, isolate: false, reviews,
  plan: { id: role, from: 'prefer', winner: 0, blocked: null, ceiling: { level: 'read', hold: 'held' },
    candidates: [candidate({ seat: { runtime: 'gamma' }, label: 'Gamma', runtimeName: 'Gamma', state: 'taken', reason: null, fix: null })] } as SeatPlan,
})

const ATTACHMENT = (name: string, problem: string | null, kind: 'skill' | 'mcp' | 'notes' = 'skill') => ({ kind, name, identity: null, problem })

const attachments = (over: Partial<NonNullable<FlowPreviewSeat['attachments']>> = {}): NonNullable<FlowPreviewSeat['attachments']> => ({
  skillsMode: 'allowlist', mcpMode: 'allowlist',
  declarations: [ATTACHMENT('checkout-retries', null), ATTACHMENT('review-checklist', null), ATTACHMENT('browser', null, 'mcp')],
  refusal: null,
  ...over,
})

/** The line under a seat that says what its Agent would carry in. */
const seatLines = (): readonly HTMLElement[] => [...container.querySelectorAll('[data-slot="row"]')]
  .filter((one): one is HTMLElement => one.querySelector('[data-role="meta"]')?.textContent?.startsWith('Skills:') ?? false)

/* A seat's agent, model and effort are three lists in one panel, each named for what it chooses. */
const list = (name: string) => document.querySelector<HTMLElement>(`[role="group"][aria-label="${name}"]`)
const rows = (name: string) => [...list(name)!.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
const words = (row: Element | undefined) => row?.querySelector('[data-menu-label]')?.textContent
const picked = (name: string) => words(rows(name).find(row => row.getAttribute('aria-checked') === 'true'))
const choose = (name: string, label: string) => act(async () => rows(name).find(row => words(row) === label)!.click())
const unavailable = (row: Element) => row.getAttribute('aria-disabled') === 'true' || (row as HTMLButtonElement).disabled

const renderTeam = async (flow: FlowPolicy, seats: readonly FlowPreviewSeat[], runtimes: ReturnType<typeof emptySnapshot>['runtimes'] = []) => {
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview, runtimes })
  const preview = { ...emptyPreview(), seats }
  await act(async () => {
    root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{
      flow, template: flow, preview, roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy: () => {},
    }} /></StoreProvider>)
  })
}

it('keeps usage pricing and preview warnings visible while technical Details are folded, without duplicating them when opened', async () => {
  const flow = TEAM_START_POLICIES['fix-and-review']
  const warning = 'The reviewer provider could not be confirmed independently.'
  const preview = { ...emptyPreview(), seats: [seat('writer', false)], problems: [{ level: 'warning' as const, at: 'roles.reviewer', text: warning }] }
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview })
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{
    flow, template: flow, preview, roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy: () => {},
  }} /></StoreProvider>))
  const details = container.querySelector<HTMLElement>('[data-flow-details]')!
  const toggle = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Details')!
  const notices = () => {
    const cost = [...container.querySelectorAll('[data-slot="note"]')].filter(note => note.textContent?.includes('On usage-based pricing, each agent is charged for all its work in this run, not only for starting.'))
    const warnings = [...container.querySelectorAll('[data-slot="alert"]')].filter(banner => banner.textContent?.includes(warning))
    expect(cost).toHaveLength(1)
    expect(warnings).toHaveLength(1)
    for (const notice of [...cost, ...warnings]) expect(notice.closest('[hidden]')).toBeNull()
    const plan = container.querySelector('[aria-label="Who does what"]')!
    const graph = plan.querySelector('[data-slot="flow-graph"]')!
    for (const notice of [...cost, ...warnings]) expect(graph.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const trigger = plan.querySelector('[aria-label="Configure Writes"]')!
    expect(trigger.compareDocumentPosition(warnings[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(warnings[0]?.textContent).toContain('Worth reading first')
    // Never the role's key in the sentence; it stays on hover.
    expect(warnings[0]?.textContent).not.toContain('roles.reviewer')
    expect(warnings[0]?.querySelector('[title="roles.reviewer"]')?.textContent).toBe(warning)
  }
  expect(details.hidden).toBe(true)
  notices()
  await act(async () => toggle.click())
  expect(details.hidden).toBe(false)
  notices()
  await act(async () => toggle.click())
  notices()
})

it('keeps standalone Flow preview reports cost and warning notices by default', async () => {
  const warning = 'Confirm the selected provider before starting.'
  const preview = { ...emptyPreview(), seats: [seat('writer', false)] }
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview })
  await act(async () => root.render(<StoreProvider store={theStore}><FlowPreviewReport preview={preview} flow={null}
    warnings={[{ level: 'warning', at: 'roles.writer', text: warning }]} roster={new Map()} /></StoreProvider>))
  expect(container.textContent).toContain('On usage-based pricing, each agent is charged for all its work in this run, not only for starting.')
  expect(container.textContent).toContain(warning)
})

it('lists each step with its agent as a row above the drawing, and the drawing shows only the steps (round 19, G10)', async () => {
  const policy = TEAM_START_POLICIES['fix-and-review']
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  vi.mocked(theStore.modelsFor).mockResolvedValue([{ id: 'large', displayName: 'Large model', isDefault: true, hidden: false, reasoningLevels: [], supportsImages: false }])
  const writer = { ...seat('writer', false), agent: 'builder' }
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow: policy, template: policy,
    preview: { ...emptyPreview(), seats: [writer] }, roster: new Map([['builder', AGENT('builder', 'Builder instructions')]]), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy: () => {},
  }} /></StoreProvider>))
  expect(container.querySelectorAll('[aria-label="Configure Writes"]')).toHaveLength(1)
  // The choice is made in the step's own row, before the drawing, never inside a card below it.
  const rows = container.querySelector('[data-slot="fieldset"]')!
  expect(rows.textContent).toContain('Who does what')
  expect(rows.querySelector('[aria-label="Configure Writes"]')).not.toBeNull()
  expect(rows.compareDocumentPosition(container.querySelector('[data-slot="flow-graph"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(container.querySelector('[data-step="writer"] [aria-label="Configure Writes"]')).toBeNull()
  // The drawing is the one every Team page wears: the step and what it may do, never a second copy of its agent.
  await vi.waitFor(() => expect(container.querySelector('[aria-label="Configure Writes"]')?.textContent).toContain('Gamma · Large model'))
  expect(container.querySelector('[data-step="writer"]')?.textContent).toBe('WriterEdit')
  // The independence question's No finds a step's agent by this tag.
  expect(container.querySelector<HTMLElement>('[aria-label="Configure Writes"]')?.dataset.flowRole).toBe('writer')
  expect(container.querySelectorAll('[data-slot="flow-graph"]')).toHaveLength(1)
  expect(container.querySelector('[aria-label="Configure Writes"]')?.textContent).toContain('Gamma · Large model')
  expect(container.textContent).toContain('Builder instructions')
  expect(document.querySelector('[aria-label="Runtime for Writes"]')).toBeNull()
  expect(document.querySelector('[aria-label="Model for Writes"]')).toBeNull()
  expect(document.querySelector('[aria-label="Effort for Writes"]')).toBeNull()
})

it.each(['bound', 'unlisted', 'changed without a binding', 'legacy'] as const)('uses the same checked instruction name on the row, in the picker and in the dry report (%s)', async variant => {
  const policy = TEAM_START_POLICIES['fix-and-review']
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview })
  const saved = AGENT('builder', 'Earlier builder')
  const current = { ...saved.definition!, id: saved.id, name: 'Checked builder' }
  const slot = { ...seat('writer', false), agent: saved.id }
  const binding = { role: slot.role, index: slot.index, agent: current, origin: saved.origin, digest: 'current', seats: [], grant: 'read' as const }
  const bound = variant === 'bound' || variant === 'unlisted'
  const preview: FlowPreview = {
    ...emptyPreview(),
    compiled: { ...compiled(), bindings: [
      { ...binding, index: 1, agent: { ...current, name: 'Another slot' } },
      { ...binding, role: 'reviewer', agent: { ...current, name: 'Another role' } },
      ...(bound ? [binding] : []),
    ] },
    seats: [{ ...slot, plan: { ...slot.plan, ...(variant === 'legacy' ? {} : { identity: { path: saved.path, origin: saved.origin, digest: 'current' } }) } }],
  }
  const name = bound ? current.name : variant === 'legacy' ? 'Earlier builder' : saved.id
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{
    flow: policy, template: policy, preview, roster: variant === 'unlisted' ? new Map() : new Map([[saved.id, saved]]),
    vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy: () => {},
  }} /></StoreProvider>))
  const configure = container.querySelector<HTMLButtonElement>('[aria-label="Configure Writes"]')!
  expect(container.querySelector('[aria-label="Who does what"] [data-slot="row-title"]')?.textContent).toContain(name)
  expect(container.querySelector('[aria-label="Agents this would start"]')?.textContent).toContain(`${name} — writer`)
  await act(async () => configure.click())
  const selected = document.querySelector<HTMLSelectElement>('[aria-label="Instructions for writer 1"]')!.selectedOptions[0]!
  expect(selected.textContent).toBe(name)
  expect(selected.value).toBe(saved.id)
})

it('edits the exact role policy from its local configuration and preserves automatic picks until changed', async () => {
  const template = TEAM_START_POLICIES['fix-and-review']
  let current: FlowPolicy = template
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    // Both hold the read-only ceiling the seat needs, so either can be picked.
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' }, ceilings: { read: {} } }, { id: 'delta', presentation: { name: 'Delta' }, ceilings: { read: {} } }] as never })
  vi.mocked(theStore.modelsFor).mockResolvedValue([{ id: 'large', displayName: 'Large model', isDefault: true, hidden: false, reasoningLevels: [{ id: 'high', label: 'High' }], supportsImages: false }])
  const onPolicy = vi.fn((policy: FlowPolicy) => { current = policy; paint() })
  const paint = () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow: current, template,
    preview: { ...emptyPreview(), seats: [{ ...seat('writer', false), agent: 'builder' }] }, roster: new Map([['builder', AGENT('builder', 'Builder')], ['tester', AGENT('tester', 'Test writer')]]), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy,
  }} /></StoreProvider>)
  await act(async () => paint())
  const configure = container.querySelector<HTMLButtonElement>('[aria-label="Configure Writes"]')!
  await act(async () => configure.click())
  expect(onPolicy).not.toHaveBeenCalled()
  const pick = (control: string, value: string) => choose(`${control} for Writes`, value)
  await pick('Model', 'Large model')
  expect(current.roles.find(role => role.id === 'writer')).toMatchObject({ seats: [{ runtime: 'gamma', model: 'large' }] })
  await pick('Effort', 'High')
  expect(current.roles.find(role => role.id === 'writer')).toMatchObject({ seats: [{ runtime: 'gamma', model: 'large', effort: 'high' }] })
  const instructions = document.querySelector<HTMLSelectElement>('[aria-label="Instructions for writer 1"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(instructions, 'tester')
    instructions.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(current.roles.find(role => role.id === 'writer')).toMatchObject({ uses: ['tester'], seats: [{ runtime: 'gamma', model: 'large', effort: 'high' }] })
  await pick('Runtime', 'Delta')
  expect(current.roles.find(role => role.id === 'writer')).toMatchObject({ uses: ['tester'], seats: [{ runtime: 'delta' }] })
})

it('adds an installed runtime from a seat that requires held access without seating it', async () => {
  const flow = TEAM_START_POLICIES['fix-and-review']
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview })
  const added = vi.fn()
  Object.assign(theStore, {
    agentCatalog: vi.fn(async () => [{ key: 'delta', name: 'Delta', available: true, registered: false, requires: { found: true } }]),
    acpRegistry: vi.fn(async () => ({ agents: [], fetchedAt: null })),
    addAgent: added,
  })
  const onPolicy = vi.fn()
  const writer = seat('writer', false)
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{
    flow, template: flow, preview: { ...emptyPreview(), seats: [{ ...writer, plan: { ...writer.plan, ceiling: { level: 'edit', hold: 'held' } } }] },
    roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy,
  }} /></StoreProvider>))
  await openConfiguration('Writes')
  const menu = list('Runtime for Writes')!
  expect(menu.textContent).toContain('Seat access is checked after adding.')
  const offer = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(one => one.textContent?.startsWith('Add Delta'))!
  expect(offer.disabled || offer.getAttribute('aria-disabled') === 'true').toBe(false)
  await act(async () => offer.click())
  // Added here, in place; the seat is not given a runtime whose access is still unknown.
  expect(added).toHaveBeenCalled()
  expect(onPolicy).not.toHaveBeenCalled()
})

it('names what the agent starts with where the dry run holds nothing, and keeps the agent’s note', async () => {
  const policy = TEAM_START_POLICIES['fix-and-review']
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  vi.mocked(theStore.modelsFor).mockResolvedValue([
    { id: 'sol-1', displayName: 'Sol 1', isDefault: true, hidden: false, reasoningLevels: [], supportsImages: false },
    { id: 'sol-2', displayName: 'Sol 2', hidden: false, reasoningLevels: [{ id: 'max', label: 'Max' }], supportsImages: false },
  ])
  const note = 'Your configuration names sol-2.'
  Object.assign(theStore, { startModelFor: vi.fn().mockResolvedValue({ model: 'sol-2', effort: 'max', effortLabel: 'Max', note }) })
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow: policy, template: policy,
    preview: { ...emptyPreview(), seats: [seat('writer', false)] }, roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy: () => {},
  }} /></StoreProvider>))
  expect(theStore.startModelFor).toHaveBeenCalledWith('gamma', '/repo')
  expect(container.querySelector('[aria-label="Configure Writes"]')?.textContent).toBe('Gamma · Sol 2 · Max')
  await openConfiguration('Writes')
  expect(document.querySelector('[aria-label="Writes configuration"]')?.textContent).toContain(note)
  // Each list names what its default is.
  expect(picked('Model for Writes')).toBe('Default · Sol 2')
  expect(picked('Effort for Writes')).toBe('Default · Max')
})

it('does not take an effort the agent calls Default for the level it starts with', async () => {
  const policy = TEAM_START_POLICIES['fix-and-review']
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  vi.mocked(theStore.modelsFor).mockResolvedValue([
    { id: 'sol-2', displayName: 'Sol 2', hidden: false, reasoningLevels: [{ id: 'max', label: 'Max' }], supportsImages: false },
  ])
  Object.assign(theStore, { startModelFor: vi.fn().mockResolvedValue({ model: 'sol-2', effort: 'default', effortLabel: 'Default', note: null }) })
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow: policy, template: policy,
    preview: { ...emptyPreview(), seats: [seat('writer', false)] }, roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy: () => {},
  }} /></StoreProvider>))
  expect(container.querySelector('[aria-label="Configure Writes"]')?.textContent).toBe('Gamma · Sol 2')
  await openConfiguration('Writes')
  expect(picked('Effort for Writes')).toBe('Default')
})

it('lists one row called Default for a seat saved with the effort its agent calls Default', async () => {
  const base = TEAM_START_POLICIES['fix-and-review']
  const policy: FlowPolicy = { ...base, roles: base.roles.map(role => role.id === 'writer' && role.kind === 'agent'
    ? { ...role, seats: [{ runtime: 'gamma', effort: 'default' }] } : role) }
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  vi.mocked(theStore.modelsFor).mockResolvedValue([
    { id: 'sol-2', displayName: 'Sol 2', hidden: false, reasoningLevels: [{ id: 'default', label: 'Default' }, { id: 'max', label: 'Max' }], supportsImages: false },
  ])
  Object.assign(theStore, { startModelFor: vi.fn().mockResolvedValue({ model: 'sol-2', effort: 'max', effortLabel: 'Max', note: null }) })
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow: policy, template: policy,
    preview: { ...emptyPreview(), seats: [seat('writer', false)] }, roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy: () => {},
  }} /></StoreProvider>))
  await openConfiguration('Writes')
  expect(picked('Effort for Writes')).toBe('Default · Max')
  expect(rows('Effort for Writes').map(words)).toEqual(['Default · Max', 'Max'])
})

const held = (role: string, starts: { model: string; effort?: string }): FlowPreviewSeat => {
  const one = seat(role, false)
  return { ...one, plan: { ...one.plan, candidates: one.plan.candidates.map(candidate => ({ ...candidate, starts: { ...starts, label: 'Gamma' } })) } }
}

const writes = async (theStore: AppStore, writer: FlowPreviewSeat, onPolicy: (policy: FlowPolicy) => void = () => {}) => {
  const policy = TEAM_START_POLICIES['fix-and-review']
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow: policy, template: policy,
    preview: { ...emptyPreview(), seats: [writer] }, roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy,
  }} /></StoreProvider>))
  return container.querySelector('[aria-label="Configure Writes"]')!
}

it('names what the dry run holds for a role nobody chose a model for, on one line (#2979)', async () => {
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  const long = 'A model with a name long enough to fill the whole button twice over'
  vi.mocked(theStore.modelsFor).mockResolvedValue([
    { id: 'strongest', displayName: 'Strongest', hidden: false, reasoningLevels: [], supportsImages: false },
    { id: 'usual', displayName: long, hidden: false, reasoningLevels: [{ id: 'medium', label: 'Medium' }], supportsImages: false },
  ])
  Object.assign(theStore, { startModelFor: vi.fn().mockResolvedValue({ model: 'strongest', effortLabel: 'Max', note: 'About the strongest.' }) })
  const button = await writes(theStore, held('writer', { model: 'usual', effort: 'medium' }))
  expect(button.textContent).toBe(`Gamma · ${long} · Medium`)
  // The name gives way and the effort does not.
  const [name, effort] = [...button.querySelectorAll('[data-slot="text"]')]
  expect(name!.textContent).toBe(`Gamma · ${long}`)
  expect(name!.className).toContain('truncate')
  expect(effort!.textContent).toBe(' · Medium')
  expect(effort!.className).toContain('shrink-0')
  // Nobody chose it: the row that picks nothing says where the value comes from, and never calls it Default.
  await openConfiguration('Writes')
  expect(picked('Model for Writes')).toBe(`As in new conversations · ${long}`)
  expect(picked('Effort for Writes')).toBe('As in new conversations · Medium')
  const menu = document.querySelector('[aria-label="Writes configuration"]')!.textContent
  expect(menu).not.toContain('Default')
  expect(menu).not.toContain('About the strongest.')
})

/*
 * The row that picks nothing says what picking it gives. Once a choice is made the dry run holds nothing for the
 * seat any more, so the dialog remembers what it held (#2979).
 */
const afterwards = () => {
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  vi.mocked(theStore.modelsFor).mockResolvedValue(['usual', 'picked'].map(id => ({ id, displayName: id === 'usual' ? 'Usual' : 'Picked', hidden: false,
    supportsImages: false, reasoningLevels: [{ id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }] })))
  const configured = { model: 'picked', effort: 'high', effortLabel: 'High', note: null }
  Object.assign(theStore, { startModelFor: vi.fn().mockResolvedValue(configured) })
  // As the real store keeps it: a seat that names its model asks nothing and reads this.
  Object.assign(theStore.getSnapshot(), { startModels: { [JSON.stringify(['gamma', '/repo'])]: configured } })
  const onPolicy = vi.fn()
  const base = TEAM_START_POLICIES['fix-and-review']
  /**
   * The same open dialog, after a dry run of this seat: chosen or not, and holding a start, holding nothing (null), or
   * not told of one because the window's read of the agent was late or failed (left out).
   */
  const show = async (chosen: { model?: string; effort?: string; thinking?: boolean }, starts?: { model: string; effort?: string } | null) => {
    const spec = { runtime: 'gamma', ...chosen }
    const policy: FlowPolicy = { ...base, roles: base.roles.map(role => role.id === 'writer' && role.kind === 'agent' ? { ...role, seats: [spec] } : role) }
    const one = seat('writer', false)
    const writer = { ...one, plan: { ...one.plan, candidates: one.plan.candidates.map(candidate => ({ ...candidate, seat: spec, ...(starts === undefined ? {} : { starts: starts && { ...starts, label: 'Gamma' } }) })) } }
    await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow: policy, template: policy,
      preview: { ...emptyPreview(), seats: [writer] }, roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy,
    }} /></StoreProvider>))
  }
  const row = (name: string) => picked(`${name} for Writes`)
  const pick = (control: string, label: string) => choose(`${control} for Writes`, label)
  const seats = () => onPolicy.mock.lastCall?.[0].roles.find((role: FlowPolicy['roles'][number]) => role.id === 'writer').seats
  return { show, row, pick, seats }
}

it('names what the dry run held on the row that goes back to it, after a choice (#2979)', async () => {
  const { show, row, pick, seats } = afterwards()
  await show({}, { model: 'usual', effort: 'medium' })
  await openConfiguration('Writes')
  await show({ model: 'picked' })
  expect(row('Model')).toBe('Picked')
  expect(words(rows('Model for Writes')[0])).toBe('As in new conversations · Usual')
  // The chosen model stays if the effort goes back, so its effort row is the agent's own, as it will run.
  expect(row('Effort')).toBe('Default · High')

  // An effort picked on the held seat keeps the model the button named; going back lets both go.
  await show({}, { model: 'usual', effort: 'medium' })
  await pick('Effort', 'High')
  expect(seats()).toEqual([{ runtime: 'gamma', model: 'usual', effort: 'high' }])
  await show({ model: 'usual', effort: 'high' })
  expect(words(rows('Effort for Writes')[0])).toBe('As in new conversations · Medium')
  await act(async () => rows('Effort for Writes')[0]!.click())
  expect(seats()).toEqual([{ runtime: 'gamma' }])
})

it('says Default after a choice where the dry run showed it holds nothing (#2979)', async () => {
  const { show, row } = afterwards()
  await show({}, null)
  await openConfiguration('Writes')
  await show({ model: 'picked' })
  expect(words(rows('Model for Writes')[0])).toBe('Default · Picked')
  expect(row('Effort')).toBe('Default · High')
})

it.each([
  ['an effort and no model', { effort: 'high' }],
  ['a thinking switch beside its model', { model: 'picked', thinking: true }],
] as const)('says the agent’s default for the model of a seat that names %s, whatever was held before (#2979)', async (_name, spec) => {
  const { show, pick, row, seats } = afterwards()
  await show({}, { model: 'usual', effort: 'medium' })
  await openConfiguration('Writes')
  await show(spec)
  expect(words(rows('Model for Writes')[0])).toBe('Default · Picked')
  if (!('model' in spec)) {
    expect(row('Model')).toBe('Default · Picked')
    // The row that is already selected changes nothing, so what it says stays true.
    await act(async () => rows('Model for Writes')[0]!.click())
    expect(seats()).toBeUndefined()
  }
})

it('gives no name after a choice where the last read of the agent was late or failed (#2979)', async () => {
  const { show } = afterwards()
  await show({}, { model: 'usual', effort: 'medium' })
  await openConfiguration('Writes')
  // Picks moved, and the new read has not answered: that is not "nothing held".
  await show({})
  await show({ model: 'picked' })
  expect(words(rows('Model for Writes')[0])).toBe('As in new conversations')
})

it('names nothing where the choice was made before any dry run of the seat without one (#2979)', async () => {
  const { show } = afterwards()
  await show({ model: 'picked' })
  await openConfiguration('Writes')
  expect(words(rows('Model for Writes')[0])).toBe('As in new conversations')
})

it('shows the held row whole rather than cutting the name off it (#2979)', async () => {
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  vi.mocked(theStore.modelsFor).mockResolvedValue([{ id: 'usual', displayName: 'Usual', hidden: false, supportsImages: false, reasoningLevels: [{ id: 'medium', label: 'Medium' }] }])
  await writes(theStore, held('writer', { model: 'usual', effort: 'medium' }))
  await openConfiguration('Writes')
  for (const name of ['Model for Writes', 'Effort for Writes']) {
    // A sentence wraps; only a row named as a `name` gives way on one line.
    expect(rows(name)[0]!.querySelector('[data-menu-name]')).toBeNull()
  }
})

it('calls the default only what the agent starts with where an effort alone is not held (#2979)', async () => {
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  vi.mocked(theStore.modelsFor).mockResolvedValue([{ id: 'usual', displayName: 'Usual', hidden: false, supportsImages: false, reasoningLevels: [{ id: 'max', label: 'Max' }] }])
  Object.assign(theStore, { startModelFor: vi.fn().mockResolvedValue({ model: 'usual', effort: 'max', effortLabel: 'Max', note: null }) })
  // The model alone is held: the desk cannot set this agent's effort, so the seat runs the agent's own.
  expect((await writes(theStore, held('writer', { model: 'usual' }))).textContent).toBe('Gamma · Usual')
  await openConfiguration('Writes')
  expect(picked('Model for Writes')).toBe('As in new conversations · Usual')
  expect(picked('Effort for Writes')).toBe('Default · Max')
})

it('keeps the model the button named when the person picks another effort (#2979)', async () => {
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  vi.mocked(theStore.modelsFor).mockResolvedValue([{ id: 'usual', displayName: 'Usual', hidden: false, supportsImages: false,
    reasoningLevels: [{ id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }] }])
  const onPolicy = vi.fn()
  await writes(theStore, held('writer', { model: 'usual', effort: 'medium' }), onPolicy)
  await openConfiguration('Writes')
  await choose('Effort for Writes', 'High')
  expect(onPolicy.mock.calls.at(-1)?.[0].roles.find((role: { id: string }) => role.id === 'writer').seats).toEqual([{ runtime: 'gamma', model: 'usual', effort: 'high' }])
})

it.each([
  ['and the level it gives is known', { model: 'usual', effort: 'max', effortLabel: 'Max', note: null }, 'Gamma · Usual · Max', 'As in new conversations · Max'],
  ['and the level it gives is not known', null, 'Gamma · Usual', 'As in new conversations'],
] as const)('never calls a held effort Default when the agent does, %s (#2979)', async (_name, start, closed, row) => {
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  vi.mocked(theStore.modelsFor).mockResolvedValue([{ id: 'usual', displayName: 'Usual', hidden: false, supportsImages: false, reasoningLevels: [{ id: 'default', label: 'Default' }, { id: 'max', label: 'Max' }] }])
  Object.assign(theStore, { startModelFor: vi.fn().mockResolvedValue(start) })
  expect((await writes(theStore, held('writer', { model: 'usual', effort: 'default' }))).textContent).toBe(closed)
  await openConfiguration('Writes')
  expect(picked('Effort for Writes')).toBe(row)
})

it('shows pinned model and effort from the automatic winner without making the role explicit', async () => {
  const policy = TEAM_START_POLICIES['fix-and-review']
  const writer = seat('writer', false)
  const pinned = { runtime: 'gamma', model: 'pinned', effort: 'high' }
  const onPolicy = vi.fn()
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  vi.mocked(theStore.modelsFor).mockResolvedValue([
    { id: 'default', displayName: 'Default catalog model', isDefault: true, hidden: false, reasoningLevels: [], supportsImages: false },
    { id: 'pinned', displayName: 'Pinned model', hidden: false, reasoningLevels: [{ id: 'high', label: 'High' }], supportsImages: false },
  ])
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow: policy, template: policy,
    preview: { ...emptyPreview(), seats: [{ ...writer, plan: { ...writer.plan, candidates: [candidate({ seat: pinned, state: 'taken', reason: null })] } }] },
    roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy,
  }} /></StoreProvider>))
  expect(container.querySelector('[aria-label="Configure Writes"]')?.textContent).toBe('Gamma · Pinned model · High')
  // A Seat that names its model does not ask the agent what it starts with (#2524).
  expect(theStore.startModelFor).not.toHaveBeenCalled()
  await openConfiguration('Writes')
  expect(picked('Model for Writes')).toBe('Pinned model')
  expect(picked('Effort for Writes')).toBe('High')
  expect(onPolicy).not.toHaveBeenCalled()
  expect(policy.roles.find(role => role.id === 'writer')).toMatchObject({ seats: [] })
})

it('keeps a saved effort available to clear after a model stops offering effort levels', async () => {
  const base = TEAM_START_POLICIES['fix-and-review']
  const policy: FlowPolicy = { ...base, roles: base.roles.map(role => role.id === 'writer' && role.kind === 'agent'
    ? { ...role, seats: [{ runtime: 'gamma', model: 'plain', effort: 'retired' }] } : role) }
  const onPolicy = vi.fn()
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  vi.mocked(theStore.modelsFor).mockResolvedValue([{ id: 'plain', displayName: 'Plain model', isDefault: true, hidden: false, reasoningLevels: [], supportsImages: false }])
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow: policy, template: policy,
    preview: { ...emptyPreview(), seats: [seat('writer', false)] }, roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy,
  }} /></StoreProvider>))
  await openConfiguration('Writes')
  expect(picked('Effort for Writes')).toBe('retired')
  await choose('Effort for Writes', 'Default')
  expect(onPolicy.mock.lastCall?.[0].roles.find((role: FlowPolicy['roles'][number]) => role.id === 'writer')).toMatchObject({ seats: [{ runtime: 'gamma', model: 'plain', effort: undefined }] })
})


it('keeps a seat\'s effort across a model change when the new model offers it, and says so when it does not (#2437)', async () => {
  const base = TEAM_START_POLICIES['fix-and-review']
  const policy: FlowPolicy = { ...base, roles: base.roles.map(role => role.id === 'writer' && role.kind === 'agent'
    ? { ...role, seats: [{ runtime: 'gamma', model: 'one', effort: 'low' }] } : role) }
  const onPolicy = vi.fn()
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  const levels = [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }]
  vi.mocked(theStore.modelsFor).mockResolvedValue([
    { id: 'one', displayName: 'One', isDefault: true, hidden: false, reasoningLevels: levels, supportsImages: false },
    { id: 'two', displayName: 'Two', hidden: false, reasoningLevels: levels, supportsImages: false },
    { id: 'flat', displayName: 'Flat', hidden: false, reasoningLevels: [{ id: 'high', label: 'High' }], supportsImages: false },
  ])
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow: policy, template: policy,
    preview: { ...emptyPreview(), seats: [seat('writer', false)] }, roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy,
  }} /></StoreProvider>))
  // The chip carries the effort, not only the runtime and model.
  expect(container.querySelector('[aria-label="Configure Writes"]')?.textContent).toContain('Gamma · One · Low')
  await openConfiguration('Writes')
  const pick = (control: string, label: string) => choose(`${control} for Writes`, label)
  const fixer = () => onPolicy.mock.lastCall?.[0].roles.find((role: FlowPolicy['roles'][number]) => role.id === 'writer')
  await pick('Model', 'Two')
  expect(fixer()).toMatchObject({ seats: [{ runtime: 'gamma', model: 'two', effort: 'low' }] })
  await pick('Model', 'Flat')
  expect(fixer()).toMatchObject({ seats: [{ runtime: 'gamma', model: 'flat', effort: undefined }] })
  expect(document.querySelector('[aria-label="Writes configuration"]')?.textContent).toContain('Low is not offered by Flat')
  // The default model runs what the agent starts with, unread here: an effort is not carried to it.
  await pick('Model', 'Two')
  await pick('Effort', 'Low')
  // This seat was chosen before any dry run of it with nothing chosen, so the row has no name to give (#2979).
  await pick('Model', 'As in new conversations')
  expect(fixer()).toMatchObject({ seats: [{ runtime: 'gamma', model: undefined, effort: undefined }] })
  expect(document.querySelector('[aria-label="Writes configuration"]')?.textContent).toContain('The model new conversations use may not offer Low')
})

const openConfiguration = async (label: string): Promise<void> => {
  if (document.querySelector(`[aria-label="${label} configuration"]`)) return
  await act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="Configure ${label}"]`)!.click())
}

it('keeps the selected agent name whole, on the trigger’s hover and in its list', async () => {
  await renderTeam(TEAM_START_POLICIES.comparison, [seat('judge', true)], [{ id: 'gamma', presentation: { name: 'Gamma' } } as never])
  await openConfiguration('Judge')
  expect(document.querySelector<HTMLButtonElement>('button[aria-label="Configure Judge"]')?.title).toContain('Gamma')
  expect(rows('Runtime for Judge').map(words)).toContain('Gamma')
})

it('explains the same read-only refusal before and after a Judge is configured', async () => {
  const template = TEAM_START_POLICIES.comparison
  const allowed = { id: 'gamma', presentation: { name: 'Gamma' }, ceilings: { read: { settings: [], how: 'Native guard' } } }
  const refused = { id: 'delta', presentation: { name: 'Delta' }, ceilings: {} }
  const unknown = { id: 'epsilon', presentation: { name: 'Epsilon' } }
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview, runtimes: [allowed, refused, unknown] as never })
  let flow = withComparisonJudge(template, template, null)
  const paint = () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{
    flow, template, preview: { ...emptyPreview(), seats: flow.roles.some(role => role.id === 'judge') ? [seat('judge', true)] : [] },
    roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {},
    onPolicy: next => { flow = next; paint() },
  }} /></StoreProvider>)
  await act(async () => paint())
  const choose = async () => {
    await openConfiguration('Judge')
    const choices = rows('Runtime for Judge')
    const unavailable = choices.find(row => row.textContent?.includes('Delta'))!
    expect(unavailable.getAttribute('aria-disabled')).toBe('true')
    expect(unavailable.textContent).toContain('Cannot enforce read-only access')
    const unverified = choices.find(row => row.textContent?.includes('Epsilon'))!
    expect(unverified.getAttribute('aria-disabled')).toBe('true')
    expect(unverified.textContent).toContain('Read-only access could not be verified.')
    return choices.find(row => words(row) === 'Gamma')!
  }
  const eligible = await choose()
  expect(eligible.getAttribute('aria-disabled')).not.toBe('true')
  await act(async () => eligible.click())
  expect(flow.roles.find(role => role.id === 'judge')).toMatchObject({ seats: [{ runtime: 'gamma' }] })
  await choose()
}, 30_000)

it('shows what Automatic resolves to, or that no agent can run', async () => {
  const resolved: FlowPreviewSeat = {
    role: 'writer', index: 0, agent: 'builder', isolate: false, reviews: false,
    plan: { id: 'builder', from: 'prefer', winner: 0, blocked: null, ceiling: { level: 'edit', hold: 'held' }, candidates: [
      candidate({ seat: { runtime: 'codex' }, label: 'Codex', runtimeName: 'Codex', state: 'taken', reason: null, fix: null }),
    ] } as SeatPlan,
  }
  const unavailable: FlowPreviewSeat = {
    role: 'reviewer', index: 0, agent: 'reviewer', isolate: false, reviews: true,
    plan: { id: 'reviewer', from: 'prefer', winner: null, blocked: null, ceiling: null, candidates: [
      candidate({ seat: { runtime: 'windsurf' }, label: 'Windsurf', runtimeName: 'Windsurf', state: 'passed', reason: { kind: 'signedOut' }, fix: { kind: 'signIn', runtime: 'windsurf' } }),
    ] } as SeatPlan,
  }
  await renderTeam(TEAM_START_POLICIES['fix-and-review'], [resolved, unavailable], [{ id: 'codex', presentation: { name: 'Codex' } } as never])

  const writes = container.querySelector<HTMLButtonElement>('button[aria-label="Configure Writes"]')!
  const reviews = container.querySelector<HTMLButtonElement>('button[aria-label="Configure Reviews"]')!
  // Nothing here can say which model Codex starts with.
  await vi.waitFor(() => expect(writes.textContent).toBe('Codex · model not known'))
  expect(reviews.textContent).toBe('Nothing can run')
})

it('marks a reviewer that returns to the seed role as fresh each round', async () => {
  await renderTeam(TEAM_START_POLICIES['fix-and-review'], [seat('reviewer', true)])
  expect(container.textContent).toContain('Fresh each round')
})

it('does not describe a one-off judge as fresh each round', async () => {
  await renderTeam(TEAM_START_POLICIES.comparison, [seat('judge', true)])
  expect(container.textContent).not.toContain('Fresh each round')
})

// Four real graph/configuration transitions take about five seconds on CI.
// Keep the whole interaction sequence and allow a bounded runner margin.
it.each([false, true])('keeps the attempt check editable when empty, including a saved checked template (%s)', async checked => {
  const original: FlowPolicy = TEAM_START_POLICIES.comparison
  const baseline = { ...original, roles: original.roles.filter(role => role.kind !== 'check'), rules: [
    { id: 'to-judge', on: 'competitor', then: { role: 'judge', title: 'Pick the best attempt' } },
    ...original.rules.filter(rule => rule.on === 'judge'),
  ] }
  const template = checked ? withAttemptCheck(baseline, baseline, 'npm test') : baseline
  let current: FlowPolicy = template
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview, runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' }, ceilings: { read: { settings: [], how: 'Native guard' } } } as never] })
  const onPolicy = (policy: FlowPolicy) => { current = policy; paint() }
  const paint = () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow: current, template, preview: emptyPreview(), roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy }} /></StoreProvider>)
  act(paint)
  const label = [...container.querySelectorAll('label')].find(one => one.textContent?.includes('Check each attempt with'))
  expect(label).toBeDefined()
  const field = document.getElementById(label!.htmlFor) as HTMLInputElement
  const type = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  type('npm test')
  expect(current.roles.find(role => role.id === 'verify')).toMatchObject({ kind: 'check', check: { run: 'npm test' } })
  expect(current.rules.find(rule => rule.id === 'to-judge')).toMatchObject({ on: 'verify', when: { any: ['pass'] } })
  type('')
  expect(current.roles.some(role => role.kind === 'check')).toBe(false)
  expect(current.rules.find(rule => rule.id === 'to-judge')).toMatchObject({ on: 'competitor', then: { role: 'judge' } })
  expect(current.rules.find(rule => rule.id === 'to-judge')?.when).toBeUndefined()
  expect(container.textContent).toContain('Leave empty to let the judge read the attempts directly.')
  const judge = async () => {
    await openConfiguration('Judge')
    await choose('Runtime for Judge', current.roles.some(role => role.id === 'judge') ? 'You' : 'Gamma')
  }
  await judge()
  expect(current.rules.find(rule => rule.id === 'to-person')).toMatchObject({ on: 'competitor', then: { role: 'referee' } })
  await judge()
  expect(current.rules.find(rule => rule.id === 'to-judge')?.when).toBeUndefined()
  await judge()
  type('node check.mjs')
  expect(current.rules.find(rule => rule.id === 'to-person')).toMatchObject({ on: 'verify', when: { any: ['pass'] } })
  await judge()
  expect(current.rules.filter(rule => rule.on === 'competitor').map(rule => rule.then.role)).toEqual(['verify'])
  expect(current.rules.find(rule => rule.id === 'to-judge')).toMatchObject({ on: 'verify', when: { any: ['pass'] } })
  await act(async () => {})
})

it('offers the same optional attempt check for a contest without a judge', async () => {
  const template = CONTEST_START_POLICY
  await renderTeam(template, [])
  expect(container.querySelector('[aria-label="A judge picks the better one"]')).toBeNull()
  const label = [...container.querySelectorAll('label')].find(one => one.textContent?.includes('Check each attempt with'))
  expect(label).toBeDefined()
  expect(container.textContent).toContain('Leave empty to choose from the attempts directly.')
})

it('keeps a saved custom check’s success and incoming guards through clearing, restoring and judge toggles', async () => {
  const base: FlowPolicy = TEAM_START_POLICIES.comparison
  const success = { any: ['clean'], evidence: [{ check: 'verify' }] }
  const template: FlowPolicy = { ...base, roles: [base.roles[0]!, {
    id: 'verify', kind: 'check', check: { run: 'node original.mjs', timeout: 37, exits: { '0': 'clean' }, otherwise: 'bad' },
  }, ...base.roles.slice(1)], rules: [
    { id: 'project-check', on: 'competitor', when: { every: ['published'] }, then: { role: 'verify', title: 'Check the attempts' } },
    { id: 'retry', on: 'verify', when: { any: ['bad'] }, then: { role: 'competitor', title: 'Repair the attempts' } },
    { id: 'to-judge', on: 'verify', when: success, then: { role: 'judge', title: 'Pick the best attempt' } },
    ...base.rules.filter(rule => rule.on === 'judge'),
  ] }
  let current: FlowPolicy = template
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview, runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' }, ceilings: { read: { settings: [], how: 'Native guard' } } } as never] })
  const onPolicy = (flow: FlowPolicy) => { current = flow; paint() }
  const paint = () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow: current, template, preview: emptyPreview(), roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy }} /></StoreProvider>)
  act(paint)
  const label = [...container.querySelectorAll('label')].find(one => one.textContent?.includes('Check each attempt with'))!
  const field = document.getElementById(label.htmlFor) as HTMLInputElement
  const type = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const toggle = async () => {
    await openConfiguration('Judge')
    await choose('Runtime for Judge', current.roles.some(role => role.id === 'judge') ? 'You' : 'Gamma')
  }
  type('')
  await toggle()
  expect(current.rules.find(rule => rule.id === 'to-person')?.when).toEqual({ every: ['published'] })
  await toggle()
  expect(current.rules.find(rule => rule.id === 'to-judge')?.when).toEqual({ every: ['published'] })
  type('node replacement.mjs')
  await toggle()
  expect(current.rules.find(rule => rule.id === 'to-person')?.when).toEqual(success)
  await toggle()
  expect(current.rules.find(rule => rule.id === 'to-judge')?.when).toEqual(success)
  expect(current.rules.find(rule => rule.id === 'retry')).toEqual(template.rules.find(rule => rule.id === 'retry'))
  await act(async () => {})
})

it.each([false, true])('the review options preserve the review cap and merge guards with a check enabled %s', async checked => {
  const flow = TEAM_START_POLICIES['fix-and-review']
  let current: FlowPolicy = checked ? withTeamReviewCheck(flow, 'pnpm test') : flow
  const onPolicy = vi.fn((next: import('@harnessdesk/protocol').FlowPolicy) => { current = next; paint() })
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview, runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  const paint = () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow: current, template: flow, preview: emptyPreview(), roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy }} /></StoreProvider>)
  act(paint)
  const press = (label: string) => act(() => [...container.querySelectorAll('button')].find(one => one.textContent === label)!.click())
  for (const rounds of [1, 2, 3]) {
    press(String(rounds))
    expect(onPolicy.mock.lastCall?.[0].budget?.rounds).toBe(rounds * (checked ? 3 : 2) + 1)
  }
  press('Merge it')
  const automatic = onPolicy.mock.lastCall?.[0] as import('@harnessdesk/protocol').FlowPolicy
  expect(automatic.roles.find(role => role.id === 'referee')).toMatchObject({ kind: 'agent', uses: ['merger'], grant: 'merge' })
  const checkGuard = checked ? [{ check: 'verify' }] : []
  expect(automatic.rules.find(rule => rule.then.role === 'referee')?.when).toEqual({ evidence: [{ review: 'approve' }, { pr: 'open' }, ...checkGuard] })
  press('Wait for me')
  expect(onPolicy.mock.lastCall?.[0].roles.find(role => role.id === 'referee')).toMatchObject({ kind: 'person' })
  expect(current.rules.find(rule => rule.then.role === 'referee')?.when).toEqual({ every: ['approve'], evidence: [{ review: 'approve' }, ...checkGuard] })
})

it('keeps a mechanically checked review on its declared path to a person', () => {
  const flow = TEAM_START_POLICIES['review-pr']
  const onPolicy = vi.fn()
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview, runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  act(() => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow, template: flow, preview: emptyPreview(), roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy }} /></StoreProvider>))
  expect(container.querySelector('[aria-label="When the review approves"]')).toBeNull()
  expect(container.querySelector('[aria-label="Review rounds, at most"]')).toBeNull()
  expect(flow.rules.find(rule => rule.then.role === 'referee')?.when).toEqual({ every: ['passed'], evidence: [{ pr: 'open' }] })
  expect(onPolicy).not.toHaveBeenCalled()
})

it('keeps required extra variables visible and disabled while a compact form is locked', () => {
  const flow = { ...TEAM_START_POLICIES['fix-and-review'], inputs: [{ id: 'ticket', label: 'Ticket', default: '42' }] }
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview, runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  act(() => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{ flow, template: flow, preview: emptyPreview(), roster: new Map(), vars: { ticket: '42' }, disabled: true, onVar: () => {}, onReadingChange: () => {}, onPolicy: () => {} }} /></StoreProvider>))
  const input = Array.from(container.querySelectorAll('input')).find(input => input.value === '42')!
  expect(input.disabled).toBe(true)
  expect(input.closest('[hidden]')).toBeNull()
})

const render = (theStore: AppStore, onChange: (choice: FlowChoice | null) => void) => {
  act(() => {
    root.render(
      <StoreProvider store={theStore}>
        <FlowStart root="/repo" onChange={onChange} />
      </StoreProvider>,
    )
  })
}

const select = async (value: string): Promise<void> => {
  const control = container.querySelector('select') as HTMLSelectElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(control, value)
    control.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

it('previews the recorded source and inputs without reading the current catalogue file', async () => {
  const theStore = store({ entries: [], source: () => { throw new Error('must not read'); }, preview: () => ({ ...emptyPreview(), compiled: compiled({ flow: {
    version: 2, name: 'Fix', inputs: [{ id: 'brief', label: 'Brief' }, { id: 'task', label: 'Task' }], roles: [], rules: [], seed: { role: 'writer', title: 'Go' }, messaging: 'board-only', wait: 240,
  } }) }) })
  const initial = { source: 'frozen source', vars: { task: 'Retry', brief: 'Two\nparagraphs' }, seats: {}, attended: true }
  const change = vi.fn()
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" initial={initial} onChange={change} /></StoreProvider>))
  expect(theStore.flowSource).not.toHaveBeenCalled()
  expect(theStore.previewFlow).toHaveBeenCalledWith('/repo', initial.source, initial.vars, { seats: {}, attended: true, independent: [] })
  expect(container.querySelector('textarea')!.value).toBe(initial.vars.brief)
  expect(change).toHaveBeenLastCalledWith({ source: initial.source, vars: initial.vars, token: 't', seats: {}, attended: true })
})

// #2316: an unreadable provider is never independent on its own, so the dry run asks once,
// and the answer goes with the next dry run (and its token), never with the start request.
it('asks once whether to treat a reviewer as independent, and the answer goes with the dry run', async () => {
  const question = 'Does the agent on the reviewer step use a different company’s model from the agent on the writer step here?'
  const theStore = store({ entries: [], source: () => '', preview: (_source, options) => options?.independent?.includes('reviewer')
    ? { ...emptyPreview(), problems: [{ level: 'warning', at: 'roles.reviewer', text: 'You said the agent on the reviewer step uses a different company’s model from the agent on the writer step here.' }] }
    : { ...emptyPreview(), token: null, problems: [{ level: 'error', at: 'roles.reviewer', text: question, confirm: { kind: 'independent', role: 'reviewer', id: 'reviewer' } }] } })
  const initial = { source: 'saved', vars: {}, seats: {}, attended: true }
  const change = vi.fn()
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" initial={initial} onChange={change} /></StoreProvider>))
  expect(container.textContent).toContain(question)
  expect(change).toHaveBeenLastCalledWith(null)
  const answer = [...container.querySelectorAll('button')].find(one => one.textContent === 'Yes')!
  // Both answers are offered, and neither looks like the only way on (blind test round 18, G10).
  const no = [...container.querySelectorAll('button')].find(one => one.textContent === 'No')!
  expect(no).toBeTruthy()
  expect(no.className).toBe(answer.className)
  await act(async () => answer.click())
  expect(theStore.previewFlow).toHaveBeenLastCalledWith('/repo', 'saved', {}, { seats: {}, attended: true, independent: ['reviewer'] })
  expect(container.textContent).not.toContain(question)
  expect(container.textContent).toContain('You said the agent on the reviewer step uses a different company’s model from the agent on the writer step here.')
  expect(change).toHaveBeenLastCalledWith({ source: 'saved', vars: {}, token: 't', seats: {}, attended: true })
})

it('shows a continuation refusal rather than calling its empty preview an old-format Flow', async () => {
  const refusal = 'A newer Run continues this one. Start work on that Run instead.'
  const preview: FlowPreview = { ...emptyPreview(), token: null,
    compiled: { document: { format: 'legacy', flow: { name: '', roles: [], rules: [], inputs: [], seed: { role: '', title: '' }, wait: 0 } }, bindings: [], problems: [] },
    problems: [{ level: 'error', at: 'run', text: refusal }],
  }
  const theStore = store({ entries: [], source: () => '', preview: () => preview })
  const change = vi.fn()
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" continues="earlier" initial={{ source: 'saved', vars: {} }} onChange={change} /></StoreProvider>))
  expect(container.textContent).toContain(refusal)
  expect(container.textContent).not.toContain('This flow uses the old format')
  expect(container.textContent).not.toContain('Reading the earlier Run’s Flow')
  expect(container.textContent).not.toContain('This flow names no Agent role')
  expect(change).toHaveBeenLastCalledWith(null)
})

it('keeps the migration banner for a parsed old-format Flow without a separate format problem', async () => {
  const preview: FlowPreview = { ...emptyPreview(), token: null,
    compiled: { document: { format: 'legacy', flow: { name: 'Old Flow', roles: [], rules: [], inputs: [], seed: { role: '', title: '' }, wait: 0 } }, bindings: [], problems: [] },
    problems: [],
  }
  const theStore = store({ entries: [], source: () => '', preview: () => preview })
  const change = vi.fn()
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" initial={{ source: 'saved', vars: {} }} onChange={change} /></StoreProvider>))
  expect(container.textContent).toContain('This flow uses the old format')
  expect(container.textContent).not.toContain('This flow will not run yet')
  expect(change).toHaveBeenLastCalledWith(null)
})

it('edits and resets one Seat slot while preserving every other Seat and role', async () => {
  const first = { runtime: 'alpha' }, second = { runtime: 'beta', model: 'second' }, changed = { runtime: 'alpha', effort: 'high' }
  const dry = emptyPreview()
  const slot = (index: number): FlowPreviewSeat => ({ role: 'reviewer', index, agent: 'reviewer', isolate: false, reviews: true,
    plan: { id: 'reviewer', from: 'prefer', winner: index, blocked: null, ceiling: { level: 'read', hold: 'held' },
      candidates: [first, second, changed].map((seat, n) => candidate({ seat, label: `Choice ${n}`, runtimeName: 'Agent', state: n === index ? 'taken' : 'untried', reason: null, fix: null })) } })
  const preview = { ...dry, compiled: compiled({ flow: { version: 2, name: 'Review', inputs: [],
    roles: [{ id: 'reviewer', kind: 'agent', uses: ['reviewer'], seats: [first, second], isolate: false, grant: 'read', independentOf: [] }],
    rules: [], seed: { role: 'reviewer', title: 'Review' }, messaging: 'board-only', wait: 240 } }), seats: [slot(0), slot(1)] }
  const theStore = store({ entries: [], source: () => '', preview: () => preview, runtimes: [{ id: 'alpha', presentation: { name: 'Alpha' }, capabilities: {}, ceilings: { read: {} } }] as never })
  theStore.previewFlow = vi.fn(async (_root, _source, _vars, options) => ({ ...preview, seats: preview.seats.map(seat => {
    const chosen = options?.seats?.reviewer?.[seat.index]
    return chosen ? { ...seat, plan: { ...seat.plan, winner: 0, candidates: seat.plan.candidates.filter(candidate => JSON.stringify(candidate.seat) === JSON.stringify(chosen)) } } : seat
  }) }))
  const change = vi.fn()
  const initial = { source: 'saved', vars: {}, seats: { writer: [{ runtime: 'writer' }] }, attended: true }
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" initial={initial} onChange={change} /></StoreProvider>))
  // Two seats on one step keep their numbers.
  for (const name of ['Reviews 1', 'Reviews 2']) expect(container.querySelector(`[aria-label="Configure ${name}"]`)).not.toBeNull()
  const automatic = async (slot: number) => {
    await openConfiguration(`Reviews ${slot}`)
    await act(async () => rows(`Runtime for Reviews ${slot}`)[0]!.click())
  }
  await openConfiguration('Reviews 1')
  await choose('This step’s own choices for Reviews 1', 'Choice 2')
  expect(theStore.previewFlow).toHaveBeenLastCalledWith('/repo', 'saved', {}, { seats: { ...initial.seats, reviewer: [changed, second] }, attended: true, independent: [] })
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ seats: { ...initial.seats, reviewer: [changed, second] } }))
  // The other choices the step's file offers stay after one of them is taken.
  expect(rows('This step’s own choices for Reviews 1').map(words)).toEqual(['Choice 1', 'Choice 2'])
  await openConfiguration('Reviews 2')
  await choose('Runtime for Reviews 2', 'Alpha')
  await automatic(1)
  expect(theStore.previewFlow).toHaveBeenLastCalledWith('/repo', 'saved', {}, { seats: { ...initial.seats, reviewer: [first, first] }, attended: true, independent: [] })
  await automatic(2)
  expect(theStore.previewFlow).toHaveBeenLastCalledWith('/repo', 'saved', {}, { seats: initial.seats, attended: true, independent: [] })
})

it('every candidate and effective ceiling remains visible', async () => {
  const seatHeld: FlowPreviewSeat = {
    role: 'writer', index: 0, agent: 'builder', isolate: true, reviews: false,
    plan: {
      id: 'builder', from: 'prefer', winner: 2, blocked: null, ceiling: { level: 'edit', hold: 'held' },
      candidates: [
        candidate({ label: 'Cursor', runtimeName: 'Cursor', seat: { runtime: 'cursor' }, reason: { kind: 'signedOut' }, fix: { kind: 'signIn', runtime: 'cursor' } }),
        candidate({ label: 'Codex', reason: { kind: 'notInstalled', added: false }, fix: { kind: 'add', runtime: 'codex' } }),
        candidate({ label: 'Claude Code', runtimeName: 'Claude Code', seat: { runtime: 'claude-code' }, state: 'taken', reason: null, fix: null }),
      ],
    } as SeatPlan,
  }
  const seatAsked: FlowPreviewSeat = {
    role: 'reviewer', index: 0, agent: 'reviewer', isolate: false, reviews: true,
    plan: { id: 'reviewer', from: 'machine', winner: 0, blocked: null, ceiling: { level: 'read', hold: 'asked' }, candidates: [candidate({ state: 'taken', reason: null, fix: null, label: 'Codex' })] } as SeatPlan,
  }
  const preview: FlowPreview = { ...emptyPreview(), seats: [seatHeld, seatAsked] }
  const theStore = store({
    entries: [ENTRY('fix')],
    agents: [AGENT('builder', 'Builder'), AGENT('reviewer', 'Reviewer')],
    source: () => 'version: 2\n',
    preview: () => preview,
  })
  render(theStore, () => {})
  await act(async () => {})
  await select('fix')
  await act(async () => {})

  expect(container.textContent).toContain('Builder — writer, isolated')
  expect(container.textContent).toContain('Reviewer — reviewer')
  expect(container.textContent).toContain('Cursor')
  expect(container.textContent).toContain('Codex')
  expect(container.textContent).toContain('Claude Code')
  expect(container.textContent).toContain('is signed out')
  expect(container.textContent).toContain('Sign in to Cursor')
  expect(container.textContent).toContain('is not added to HarnessDesk')

  const chips = [...container.querySelectorAll('[data-ceiling], [data-tone]')].map((one) => one.textContent)
  expect(chips).toEqual(expect.arrayContaining(['Edit', 'Read only · asked, not enforced']))
})

// UX round 12-15: "It starts 1 agent" was followed by three alike rows, two of them spares.
it('tells the agent a step starts from the spare choices beside it', async () => {
  const seat: FlowPreviewSeat = {
    role: 'reviewer', index: 0, agent: 'reviewer', isolate: false, reviews: true,
    plan: { id: 'reviewer', from: 'machine', winner: 0, blocked: null, ceiling: { level: 'read', hold: 'asked' }, candidates: [
      candidate({ state: 'taken', reason: null, fix: null, label: 'Alpha' }),
      candidate({ state: 'untried', reason: null, fix: null, label: 'Beta' }),
      candidate({ state: 'untried', reason: null, fix: null, label: 'Gamma' }),
    ] } as SeatPlan,
  }
  const theStore = store({ entries: [ENTRY('fix')], agents: [AGENT('reviewer', 'Reviewer')], source: () => 'version: 2\n', preview: () => ({ ...emptyPreview(), seats: [seat] }) })
  render(theStore, () => {})
  await act(async () => {})
  await select('fix')
  await act(async () => {})
  const section = container.querySelector('[aria-label="Agents this would start"]')!
  expect(section.textContent).toContain('It starts 1 agent')
  const chips = [...section.querySelectorAll('[data-slot="chip"]')].map(one => one.textContent).filter(one => one === 'Picked' || one === 'Not used')
  expect(chips).toEqual(['Picked', 'Not used', 'Not used'])
})

it('renders provider warnings, held-ceiling refusals, and additional provider reasons', async () => {
  const reviewer: FlowPreviewSeat = {
    role: 'reviewer', index: 0, agent: 'reviewer', isolate: false, reviews: true,
    plan: {
      id: 'reviewer', from: 'machine', winner: null, blocked: null, ceiling: null,
      candidates: [
        candidate({
          label: 'Codex · GPT-6 Luna · Extra high',
          reason: { kind: 'sameProvider' },
          fix: { kind: 'seats' },
        }),
        candidate({
          label: 'Claude Code · Sonnet 5.5', runtimeName: 'Claude Code',
          seat: { runtime: 'claude-code', model: 'sonnet' },
          reason: { kind: 'unheld', level: 'read', detail: null }, fix: { kind: 'ceilings' },
        }),
        candidate({
          label: 'Cursor · Gamma', runtimeName: 'Cursor', seat: { runtime: 'cursor' },
          state: 'taken', reason: null, fix: null,
        }),
        candidate({
          label: 'Cursor · Delta', runtimeName: 'Cursor', seat: { runtime: 'cursor' },
          reason: { kind: 'unheld', level: 'read', detail: null }, fix: { kind: 'ceilings' },
          alsoPassed: [{ kind: 'sameProvider' }],
        }),
      ],
    } as SeatPlan,
  }
  const warning = 'You said the agent on the reviewer step uses a different company’s model from the agent on the writer step here.'
  const preview: FlowPreview = { ...emptyPreview(), seats: [reviewer], problems: [{ level: 'warning', at: 'roles.reviewer', text: warning }] }
  const theStore = store({
    entries: [ENTRY('fix')], agents: [AGENT('reviewer', 'Reviewer')],
    source: () => 'version: 2\n', preview: () => preview,
  })
  render(theStore, () => {})
  await act(async () => {})
  await select('fix')
  await act(async () => {})

  expect(container.textContent).toContain('Same provider as the writer')
  expect(container.textContent).toContain('cannot enforce read-only access')
  // Delta's alsoPassed reason renders beside its primary one; Alpha's alone would not prove it.
  expect(container.textContent).toMatch(/Choose another runtime that supports this access\. — Same provider as the writer/)
  expect(container.textContent).not.toContain('Can’t confirm a different provider from the writer')
  expect(container.textContent).toContain('Picked')
  expect(container.textContent).toContain(warning)
})

// #1053: a reading step handed an isolated step's one commit gets a worktree of its own, and the dry run says so.
it('a seat the run opens at the commit it is handed says so, in plain words', async () => {
  const seat: FlowPreviewSeat = {
    role: 'tester', index: 0, agent: 'reviewer', isolate: false, atPredecessor: 'always', reviews: true,
    plan: { id: 'reviewer', from: 'machine', winner: 0, blocked: null, ceiling: { level: 'read', hold: 'asked' }, candidates: [candidate({ state: 'taken', reason: null, fix: null, label: 'Codex' })] } as SeatPlan,
  }
  const theStore = store({
    entries: [ENTRY('fix')],
    agents: [AGENT('reviewer', 'Reviewer')],
    source: () => 'version: 2\n',
    preview: () => ({ ...emptyPreview(), seats: [seat] }),
  })
  render(theStore, () => {})
  await act(async () => {})
  await select('fix')
  await act(async () => {})

  expect(container.textContent).toContain('Reviewer — tester')
  const chip = [...container.querySelectorAll('[title="Opens in a worktree of its own, at the commit it is handed"]')]
  expect(chip.map((one) => one.textContent)).toEqual(['Own worktree'])
})

it('a seat with mixed predecessor routes says its worktree is conditional', async () => {
  const seat: FlowPreviewSeat = {
    role: 'tester', index: 0, agent: 'reviewer', isolate: false, atPredecessor: 'may', reviews: true,
    plan: { id: 'reviewer', from: 'machine', winner: 0, blocked: null, ceiling: { level: 'read', hold: 'asked' }, candidates: [candidate({ state: 'taken', reason: null, fix: null, label: 'Codex' })] } as SeatPlan,
  }
  const theStore = store({
    entries: [ENTRY('fix')],
    agents: [AGENT('reviewer', 'Reviewer')],
    source: () => 'version: 2\n',
    preview: () => ({ ...emptyPreview(), seats: [seat] }),
  })
  render(theStore, () => {})
  await act(async () => {})
  await select('fix')
  await act(async () => {})

  const chip = [...container.querySelectorAll('[title="May open in a worktree of its own, at the commit it is handed, depending on which rule opens it"]')]
  expect(chip.map((one) => one.textContent)).toEqual(['Sometimes own worktree'])
})

// #1582: what a seat's Agent declares beyond its brief sits under that seat, beside the counts of what would load — never only in the problems list above.
it('a seat the dry run attached nothing to shows nothing new under it', async () => {
  await renderTeam(TEAM_START_POLICIES['fix-and-review'], [seat('writer', false)])
  expect(container.textContent).not.toContain('Skills:')
})

it('an Agent that declares nothing says its runtime defaults on the one line', async () => {
  await renderTeam(TEAM_START_POLICIES['fix-and-review'], [
    { ...seat('writer', false), attachments: attachments({ skillsMode: 'runtime-defaults', mcpMode: 'runtime-defaults', declarations: [] }) },
  ])
  expect(seatLines()[0]!.textContent).toContain('Skills: agent defaults · Servers: agent defaults')
})

it('names that all load are counted, and the line says no name will fail', async () => {
  await renderTeam(TEAM_START_POLICIES['fix-and-review'], [{ ...seat('writer', false), attachments: attachments() }])
  expect(seatLines()[0]!.textContent).toContain('Skills: 2 will load · Servers: 1 will load')
  expect(container.textContent).not.toContain('won’t load')
})

it('a name that would not load joins the counts on the same line', async () => {
  const wont = ATTACHMENT('frontend-design', 'Review this content before loading it.')
  await renderTeam(TEAM_START_POLICIES['fix-and-review'], [{ ...seat('writer', false), attachments: attachments({
    declarations: [ATTACHMENT('checkout-retries', null), wont, ATTACHMENT('browser', null, 'mcp')],
  }) }])
  expect(seatLines()[0]!.textContent).toContain('Skills: 1 will load · 1 won’t load · Servers: 1 will load')
})

it('a notes declaration is neither skill nor server and stays out of the line', async () => {
  await renderTeam(TEAM_START_POLICIES['fix-and-review'], [{ ...seat('writer', false), attachments: attachments({
    skillsMode: 'allowlist', mcpMode: 'runtime-defaults',
    declarations: [ATTACHMENT('checkout-retries', null), ATTACHMENT('desk-reminders', 'This attachment exceeds the Seat ceiling.', 'notes'), ATTACHMENT('scratch', null, 'notes')],
  }) }])
  expect(seatLines()[0]!.textContent).toBe('Skills: 1 will load · Servers: agent defaults')
  expect(container.textContent).not.toContain('desk-reminders')
  expect(container.textContent).not.toContain('scratch')
})

it('the line wears a check when every name loads and an alert when one will not', async () => {
  await renderTeam(TEAM_START_POLICIES['fix-and-review'], [
    { ...seat('writer', false), attachments: attachments() },
    { ...seat('reviewer', true), attachments: attachments({ declarations: [ATTACHMENT('review-checklist', null), ATTACHMENT('frontend-design', 'Review this content before loading it.')] }) },
  ])
  const lines = seatLines()
  expect(lines).toHaveLength(2)
  expect(lines[0]!.querySelector('[data-slot="row-mark"] svg')?.classList.contains('lucide-check')).toBe(true)
  expect(lines[1]!.querySelector('[data-slot="row-mark"] svg')?.classList.contains('lucide-triangle-alert')).toBe(true)
})

it('only the names that would not load are listed, verbatim under the seat line', async () => {
  await renderTeam(TEAM_START_POLICIES['fix-and-review'], [{ ...seat('writer', false), attachments: attachments({
    declarations: [ATTACHMENT('checkout-retries', null), ATTACHMENT('frontend-design', 'Review this content before loading it.'), ATTACHMENT('browser', null, 'mcp')],
  }) }])
  // A name that loads is only counted, never written.
  expect(container.textContent).not.toContain('checkout-retries')
  const named = [...container.querySelectorAll('[data-slot="row"]')].find(one => one.textContent?.startsWith('frontend-design'))
  expect(named).toBeDefined()
  expect(named!.querySelector('code')?.textContent).toBe('frontend-design')
  expect(named!.querySelector('[data-slot="row-desc"]')?.textContent).toBe('Review this content before loading it.')
})

it('a refused seat says the host’s refusal in warning ink under its counts', async () => {
  const refusal = 'This agent cannot be stopped from loading unapproved repository content on its own for this Seat.'
  await renderTeam(TEAM_START_POLICIES['fix-and-review'], [{ ...seat('writer', false), attachments: attachments({
    refusal, declarations: [ATTACHMENT('checkout-retries', null)],
  }) }])
  const line = seatLines()[0]!
  expect(line.querySelector('[data-slot="row-mark"] svg')?.classList.contains('lucide-triangle-alert')).toBe(true)
  expect(line.querySelector('[data-slot="row-desc"]')?.querySelector('[data-tone="warning"]')?.textContent).toBe(refusal)
})

it('the same preview stays startable with its choice, whatever a seat’s attachments say', async () => {
  const broken = { ...seat('writer', false), attachments: attachments({
    mcpMode: 'runtime-defaults',
    refusal: 'This agent cannot be stopped from loading unapproved repository content on its own for this Seat.',
    declarations: [ATTACHMENT('frontend-design', 'Review this content before loading it.')],
  }) }
  const theStore = store({
    entries: [ENTRY('fix')], agents: [AGENT('writer', 'Writer')], source: () => 'version: 2\n',
    preview: () => ({ ...emptyPreview(), seats: [broken] }),
  })
  const change = vi.fn()
  render(theStore, change)
  await act(async () => {})
  await select('fix')
  await act(async () => {})
  // The dry run's own problems decide Start; the seat's attachment line adds none and removes none.
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'version: 2\n', token: 't' }))
  expect(container.textContent).toContain('Skills: 0 will load · 1 won’t load · Servers: agent defaults')
})

it('a review flow discloses its effective budget and the blind-round messaging restriction; a plain flow shows neither', async () => {
  const reviewSeat: FlowPreviewSeat = {
    role: 'reviewer', index: 0, agent: 'reviewer', isolate: false, reviews: true,
    plan: { id: 'reviewer', from: 'prefer', winner: 0, blocked: null, ceiling: { level: 'read', hold: 'held' }, candidates: [] } as SeatPlan,
  }
  const reviewPreview: FlowPreview = {
    ...emptyPreview(),
    seats: [reviewSeat],
    compiled: {
      ...compiled({ flow: { version: 2, name: 'Review', inputs: [], roles: [], rules: [], seed: { role: 'reviewer', title: 'Go' }, messaging: 'board-only', wait: 240, budget: { rounds: 5, withoutProgress: 2 } } as never }),
      bindings: [{ role: 'reviewer', index: 0, agent: { id: 'reviewer', produces: ['review'] } as never, origin: 'project', digest: 'd', seats: [], grant: 'read' }],
    },
  }
  // An Agent that writes and reviews, seated to commit: the server says its Seats are not there to review.
  const debatePreview: FlowPreview = {
    ...reviewPreview,
    seats: [{ ...reviewSeat, role: 'analyst', agent: 'analyst', reviews: false }],
    compiled: {
      ...reviewPreview.compiled,
      bindings: [{ role: 'analyst', index: 0, agent: { id: 'analyst', produces: ['diff', 'review'] } as never, origin: 'project', digest: 'd', seats: [], grant: 'edit' }],
    },
  }
  const theStore = store({
    entries: [ENTRY('review'), ENTRY('plain'), ENTRY('debate')],
    agents: [AGENT('reviewer', 'Reviewer')],
    source: (id) => `version: 2\nname: ${id}\n`,
    preview: (source) => source.includes('review') ? reviewPreview : source.includes('debate') ? debatePreview : emptyPreview(),
  })
  render(theStore, () => {})
  await act(async () => {})
  await select('review')
  await act(async () => {})
  expect(container.textContent).toContain('stop for a person after 5 rounds')
  expect(container.textContent).toContain('cannot message or post')

  await select('plain')
  await act(async () => {})
  expect(container.textContent).not.toContain('stop for a person after')
  expect(container.textContent).not.toContain('cannot message or post')

  await select('debate')
  await act(async () => {})
  expect(container.textContent).not.toContain('stop for a person after')
  expect(container.textContent).not.toContain('cannot message or post')
})

it('late preview cannot re-enable Start after source changes', async () => {
  let resolveA!: (text: string) => void
  const theStore = store({
    entries: [ENTRY('a'), ENTRY('b')],
    source: (id) => (id === 'a' ? new Promise<string>((resolve) => { resolveA = resolve }) : 'version: 2\nname: B\n'),
    preview: (source) => source.includes('name: B')
      ? { ...emptyPreview(), token: null, problems: [{ level: 'error', at: 'roles.b.uses', text: 'There is no usable Agent called "missing".' }] }
      : { ...emptyPreview(), token: 'tokA' },
  })
  const onChange = vi.fn()
  render(theStore, onChange)
  await act(async () => {})

  await select('a')
  await select('b')
  await act(async () => {})
  expect(container.textContent).toContain('There is no usable Agent called')
  expect(onChange).toHaveBeenLastCalledWith(null)

  const callsBefore = onChange.mock.calls.length
  await act(async () => {
    resolveA('version: 2\nname: A\n')
    await Promise.resolve()
    await Promise.resolve()
  })
  // A's late reply changed nothing: no further onChange call adopted it, and
  // B's error is still what is on screen.
  expect(onChange.mock.calls.length).toBe(callsBefore)
  expect(onChange).toHaveBeenLastCalledWith(null)
  expect(container.textContent).toContain('There is no usable Agent called')
})

it('shows a seat refusal one line per candidate, and its first sentence as the status (#2316)', async () => {
  const refusal = 'No seat could be opened for “code-reviewer”.\nOpenCode: cannot confirm that OpenCode uses a different provider from the writer\nCursor: Cursor uses the same provider as the writer'
  const theStore = store({ entries: [ENTRY('a')], source: () => 'version: 2\nname: A\n',
    preview: () => ({ ...emptyPreview(), token: null, problems: [{ level: 'error', at: 'roles.reviewer.seat[0]', text: refusal }] }) })
  const onStatus = vi.fn()
  await act(async () => { root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} onStatus={onStatus}
    initial={{ source: 'version: 2\nname: A\n', vars: {} }} /></StoreProvider>) })
  await act(async () => {})
  const item = [...container.querySelectorAll('li')].find(one => one.textContent?.includes('No seat could be opened'))!
  expect(item.className).toContain('whitespace-pre-line')
  expect(item.textContent).toContain('“code-reviewer”.\nOpenCode:')
  expect(onStatus).toHaveBeenLastCalledWith('No seat could be opened for “code-reviewer”.')
})

const previewWithRule = (messaging: FlowPreview['messaging']): FlowPreview => ({
  token: 't', messaging,
  compiled: {
    document: {
      format: 'agents',
      flow: {
        version: 2, name: 'Members', inputs: [], roles: [], messaging, wait: 240,
        seed: { role: 'writer', title: 'Go' },
        rules: [{ id: 'r1', on: 'writer', when: { every: ['done'] }, then: { role: 'reviewer', title: 'Look' } }],
      },
    },
    bindings: [], problems: [],
  },
  seats: [], commands: [],
  guards: [{ rule: 'r1', unevidenced: true, requires: [] }],
  problems: [],
})

it('unevidenced merge is an error and messages are disclosure only', async () => {
  const mergeError: FlowPreview = {
    ...emptyPreview(),
    token: null,
    problems: [{ level: 'error', at: 'rules[0]', text: 'This merge step needs fresh evidence. Add an evidence guard before starting it.' }],
  }
  const membersPreview = previewWithRule('members')
  const boardOnlyPreview = previewWithRule('board-only')

  const onChange = vi.fn()
  const theStore = store({
    entries: [ENTRY('merge'), ENTRY('members'), ENTRY('board')],
    source: (id) => `version: 2\nname: ${id}\n`,
    preview: (source) => source.includes('name: merge')
      ? mergeError
      : source.includes('name: members')
        ? membersPreview
        : boardOnlyPreview,
  })
  render(theStore, onChange)
  await act(async () => {})

  await select('merge')
  await act(async () => {})
  expect(container.textContent).toContain('This merge step needs fresh evidence')
  expect(onChange).toHaveBeenLastCalledWith(null)

  await select('members')
  await act(async () => {})
  // Neutral and explained: nothing has run yet, so it is no fault to fix.
  const answerOnly = [...container.querySelectorAll('[aria-label="Rounds and rules"] [data-slot="chip"]')].find(one => one.textContent === 'Answer only')
  expect(answerOnly?.getAttribute('data-tone')).toBe('neutral')
  expect(container.textContent).toContain('Nothing needs fixing before you start.')
  expect(container.textContent).toContain('Members may message each other')
  expect(onChange).toHaveBeenLastCalledWith({ source: 'version: 2\nname: members\n', token: 't', vars: {} })

  await select('board')
  await act(async () => {})
  expect(container.textContent).toContain('Board-only: members do not message each other')
})

const previewWithGuard = (): FlowPreview => ({
  token: 't', messaging: 'board-only',
  compiled: {
    document: {
      format: 'agents',
      flow: {
        version: 2, name: 'Guarded', inputs: [], roles: [], messaging: 'board-only', wait: 240,
        seed: { role: 'writer', title: 'Go' },
        rules: [{ id: 'r1', on: 'verify', when: { every: ['done'] }, then: { role: 'reviewer', title: 'Review the fix' } }],
      },
    },
    bindings: [], problems: [],
  },
  seats: [], commands: [],
  guards: [{ rule: 'r1', unevidenced: false, requires: [{ check: 'verify' }] }],
  problems: [],
})

it("a long guard sentence wraps as the round row's description, not its value column", async () => {
  const theStore = store({
    entries: [ENTRY('guarded')],
    source: (id) => `version: 2\nname: ${id}\n`,
    preview: () => previewWithGuard(),
  })
  render(theStore, () => {})
  await act(async () => {})

  await select('guarded')
  await act(async () => {})

  // The guard's sentence-length requirement belongs in a wrapped description
  // (`data-wrap`), never squeezed into the row's fixed value column — that
  // column does not shrink or wrap, so a sentence placed there instead
  // collapses the title next to it.
  const wrapped = [...container.querySelectorAll('[data-wrap]')].map((el) => el.textContent ?? '').join(' | ')
  expect(wrapped).toContain('A passing “verify” check at the selected revision')
})

const briefPreview = (): FlowPreview => ({
  ...emptyPreview(),
  compiled: compiled({ flow: {
    version: 2, name: 'Fix', inputs: [{ id: 'brief', label: 'Instructions', default: 'Existing draft' }, { id: 'ticket', label: 'Ticket', default: '42' }],
    roles: [], rules: [], seed: { role: 'writer', title: 'Fix the ticket' }, messaging: 'board-only', wait: 240,
  } }),
})

const chooseBrief = async () => {
  const theStore = store({ entries: [ENTRY('brief'), ENTRY('plain')], source: (id) => id, preview: (source) => source === 'brief' ? briefPreview() : emptyPreview() })
  const onChange = vi.fn()
  render(theStore, onChange)
  await act(async () => {})
  await select('brief')
  return { theStore, onChange }
}

const editBrief = async (value: string) => {
  const control = container.querySelector('textarea')!
  expect(control).not.toBeNull()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(control, value)
    control.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const attachBrief = async (file: File) => {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
  expect(input).not.toBeNull()
  await act(async () => {
    Object.defineProperty(input, 'files', { configurable: true, value: [file] })
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

it('only a declared brief is multiline; other inputs keep their labels and defaults', async () => {
  await chooseBrief()
  const area = container.querySelector('textarea')!
  expect(area).not.toBeNull()
  expect(area.value).toBe('Existing draft')
  expect(container.querySelector(`label[for="${area.id}"]`)?.textContent).toBe('Brief')
  expect(container.querySelector('input:not([type="file"])')?.getAttribute('value')).toBe('42')
  expect(container.textContent).toContain('Ticket')
  expect(container.textContent).toContain('Attach a file…')
  await select('plain')
  expect(container.querySelector('textarea')).toBeNull()
  expect(container.querySelector('input[type="file"]')).toBeNull()
})

it('paragraphs reach the preview and the start choice intact as vars.brief', async () => {
  const { theStore, onChange } = await chooseBrief()
  const brief = 'Fix the ticket.\n\nKeep the current interface.\n\nVerify the result.'
  await editBrief(brief)
  expect(theStore.previewFlow).toHaveBeenLastCalledWith('/repo', 'brief', { brief, ticket: '42' }, { independent: [] })
  expect(onChange).toHaveBeenLastCalledWith({ source: 'brief', token: 't', vars: { brief, ticket: '42' } })
})

it('a text file replaces the brief through the same vars path, including a file at the cap', async () => {
  const { theStore } = await chooseBrief()
  const text = 'A'.repeat(64 * 1024)
  const file = new File([text], 'brief.md', { type: 'text/markdown' })
  Object.defineProperty(file, 'text', { value: async () => text })
  await attachBrief(file)
  expect(container.querySelector('textarea')?.value).toBe(text)
  expect(theStore.previewFlow).toHaveBeenLastCalledWith('/repo', 'brief', { brief: text, ticket: '42' }, { independent: [] })
})

it('an oversized file is refused before reading and names the cap, preserving the draft', async () => {
  await chooseBrief()
  const file = new File(['A'.repeat(64 * 1024 + 1)], 'brief.txt', { type: 'text/plain' })
  const read = vi.fn()
  Object.defineProperty(file, 'text', { value: read })
  await attachBrief(file)
  expect(read).not.toHaveBeenCalled()
  expect(container.textContent).toContain('64 KiB')
  expect(container.querySelector('textarea')?.value).toBe('Existing draft')
})

it('a non-text or unreadable file preserves the draft and shows a refusal', async () => {
  await chooseBrief()
  const binary = new File(['pdf'], 'brief.pdf', { type: 'application/pdf' })
  const read = vi.fn()
  Object.defineProperty(binary, 'text', { value: read })
  await attachBrief(binary)
  expect(read).not.toHaveBeenCalled()
  expect(container.textContent).toContain('Choose a text file')
  const file = new File(['text'], 'brief.txt', { type: 'text/plain' })
  Object.defineProperty(file, 'text', { value: async () => { throw new Error('unreadable') } })
  await attachBrief(file)
  expect(container.textContent).toContain('could not be read')
  expect(container.querySelector('textarea')?.value).toBe('Existing draft')
})

it('a late file read cannot replace newer typing or the newly selected flow', async () => {
  const { theStore, onChange } = await chooseBrief()
  let resolve!: (text: string) => void
  const file = new File(['old'], 'brief.txt', { type: 'text/plain' })
  Object.defineProperty(file, 'text', { value: () => new Promise<string>((done) => { resolve = done }) })
  await attachBrief(file)
  await editBrief('Newer typing')
  expect(onChange).toHaveBeenLastCalledWith({ source: 'brief', token: 't', vars: { brief: 'Newer typing', ticket: '42' } })
  await act(async () => resolve('Old file'))
  expect(container.querySelector('textarea')?.value).toBe('Newer typing')
  await attachBrief(file)
  await select('plain')
  await act(async () => resolve('Old file'))
  expect(theStore.previewFlow).toHaveBeenLastCalledWith('/repo', 'plain', {})
  expect(onChange).toHaveBeenLastCalledWith({ source: 'plain', token: 't', vars: {} })
})

it('preview replies for other inputs cannot enable Start during a file read', async () => {
  const { theStore, onChange } = await chooseBrief()
  let resolvePreview!: (preview: FlowPreview) => void
  vi.mocked(theStore.previewFlow).mockImplementationOnce(() => new Promise((resolve) => { resolvePreview = resolve }))
  const ticket = container.querySelector<HTMLInputElement>('input:not([type="file"])')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(ticket, '43')
    ticket.dispatchEvent(new Event('input', { bubbles: true }))
  })
  let resolveFile!: (text: string) => void
  const file = new File(['File brief'], 'brief.txt', { type: 'text/plain' })
  Object.defineProperty(file, 'text', { value: () => new Promise<string>((resolve) => { resolveFile = resolve }) })
  await attachBrief(file)
  await act(async () => resolvePreview(briefPreview()))
  expect(onChange).toHaveBeenLastCalledWith(null)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(ticket, '44')
    ticket.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(onChange).toHaveBeenLastCalledWith(null)
  await act(async () => resolveFile('File brief'))
  expect(onChange).toHaveBeenLastCalledWith({ source: 'brief', token: 't', vars: { brief: 'File brief', ticket: '44' } })
})

it.each(['unreadable', 'binary'])('a pending %s file restores the valid choice without changing the draft', async (kind) => {
  const { onChange } = await chooseBrief()
  const previous = onChange.mock.calls.at(-1)![0]
  let resolve!: (text: string) => void
  let reject!: (error: Error) => void
  const file = new File(['text'], 'brief.txt', { type: 'text/plain' })
  Object.defineProperty(file, 'text', { value: () => new Promise<string>((done, fail) => { resolve = done; reject = fail }) })
  await attachBrief(file)
  expect(onChange).toHaveBeenLastCalledWith(null)
  await act(async () => {
    if (kind === 'unreadable') reject(new Error('unreadable'))
    else resolve('binary\0text')
  })
  expect(container.querySelector('textarea')?.value).toBe('Existing draft')
  expect(onChange).toHaveBeenLastCalledWith(previous)
})

it('changing a recorded seat preference invalidates consent until that exact choice is previewed', async () => {
  const first: FlowPreview = { ...emptyPreview(), seats: [{ role: 'writer', index: 0, agent: 'builder', isolate: false, reviews: false,
    plan: { id: 'builder', from: 'machine', winner: 0, blocked: null, ceiling: { level: 'edit', hold: 'held' }, candidates: [
      candidate({ state: 'taken', label: 'Alpha', reason: null, fix: null }),
      candidate({ state: 'untried', label: 'Beta', seat: { runtime: 'beta' }, reason: null, fix: null }),
    ] } }] }
  let resolve!: (value: FlowPreview) => void
  let calls = 0
  const theStore = store({ entries: [], source: () => 'unused', preview: () => ++calls === 1 ? first : new Promise<FlowPreview>(done => { resolve = done }),
    runtimes: [{ id: 'beta', presentation: { name: 'Beta' }, capabilities: {}, ceilings: { edit: {} } }] as never })
  const change = vi.fn()
  const initial = { source: 'saved', vars: {} }
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" initial={initial} onChange={change} /></StoreProvider>))
  await openConfiguration('Writer')
  await choose('Runtime for Writer', 'Beta')
  expect(change).toHaveBeenLastCalledWith(null)
  expect(theStore.previewFlow).toHaveBeenLastCalledWith('/repo', 'saved', {}, { seats: { writer: [{ runtime: 'beta' }] }, attended: undefined, independent: [] })
  await act(async () => resolve({ ...first, token: 'second' }))
  expect(change).toHaveBeenLastCalledWith({ source: 'saved', vars: {}, token: 'second', seats: { writer: [{ runtime: 'beta' }] }, attended: undefined })
})

it.each([
  ['Build the checkout', 'Build the checkout'],
  ['', 'What both should attempt'],
  ['  ', 'What both should attempt'],
  ['Keep {{task}} literal', 'Keep {{task}} literal'],
])('fills the seed preview from the form (%s)', async (value, expected) => {
  const flow: import('@harnessdesk/protocol').FlowPolicy = {
    version: 2, name: 'Comparison', inputs: [{ id: 'task', label: 'What both should attempt' }],
    roles: [], seed: { role: 'competitor', title: '{{ task }}' },
    rules: [{ id: 'check', on: 'competitor', then: { role: 'verify', title: 'Check the attempt' } }],
    messaging: 'board-only', wait: 240,
  }
  const theStore = store({ entries: [], source: () => '', preview: () => ({ ...emptyPreview(), compiled: compiled({ flow }) }) })
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" initial={{ source: 'saved', vars: { task: value } }} onChange={() => {}} /></StoreProvider>))
  const rounds = () => container.querySelector('[aria-label="Rounds and rules"]')!.textContent
  expect(rounds()).toContain(`Seed round — ${expected}`)
  const control = container.querySelector<HTMLInputElement>('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(control, 'The edited task')
    control.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(rounds()).toContain('Seed round — The edited task')
})

it.each(['judge', 'reviewer'].flatMap(roleId => [{ repeated: false, disabled: false, offered: true }, { repeated: true, disabled: false, offered: true }, { repeated: false, disabled: true, offered: true }, { repeated: false, disabled: false, offered: false }].map(test => ({ ...test, roleId }))))('offers a held-ceiling agent and preserves sibling slots (%j)', async ({ repeated, disabled, offered, roleId }) => {
  const onPolicy = vi.fn()
  const flow = TEAM_START_POLICIES[roleId === 'judge' ? 'comparison' : 'fix-and-review']
  const refused = { ...seat(roleId, true), plan: { ...seat(roleId, true).plan, winner: null, ceiling: null, candidates: [candidate({
    seat: { runtime: 'unheld' }, runtimeName: 'Stale name', reason: { kind: 'unheld', level: 'read', detail: null, required: true }, fix: { kind: 'seats' },
  })] } } as FlowPreviewSeat
  const runtimes = [
    { id: 'unheld', presentation: { name: 'Runtime Alpha' } },
    { id: 'read-holder', presentation: { name: 'Runtime Beta' }, ceilings: offered ? { read: { settings: [], how: 'Native guard' } } : {} },
  ] as never
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview, runtimes })
  await act(async () => { root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{
    flow, template: flow, disabled, preview: { ...emptyPreview(), seats: repeated ? [refused, { ...refused, index: 1 }] : [refused] }, roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy,
  }} /></StoreProvider>) })
  const refusal = 'Runtime Alpha can be asked to stay read-only here but cannot be held to it. Choose another runtime, or start from /race.'
  // Each refused row says why in words, under the step's own name.
  const reasons = [...container.querySelectorAll('[data-slot="fieldset"] [data-slot="row-desc"]')].filter(one => one.textContent === refusal)
  expect(reasons).toHaveLength(repeated ? 2 : 1)
  const use = [...container.querySelectorAll('button')].find(button => button.textContent === 'Use Runtime Beta')!
  if (!offered) { expect(use).toBeUndefined(); return }
  expect(use).toBeTruthy()
  expect(use.disabled).toBe(disabled)
  act(() => use.click())
  if (disabled) { expect(onPolicy).not.toHaveBeenCalled(); return }
  expect(onPolicy).toHaveBeenCalledWith({ ...flow, roles: flow.roles.map(role => role.id === roleId ? { ...role, seats: repeated ? [{ runtime: 'read-holder' }, { runtime: 'unheld' }] : [{ runtime: 'read-holder' }] } : role) })
})


it('never offers a reviewer the agent or provider of the work it must be independent of', async () => {
  const flow = TEAM_START_POLICIES['fix-and-review']
  const reviewer = flow.roles.find(role => role.id === 'reviewer')
  expect(reviewer?.kind === 'agent' && reviewer.independentOf.length > 0).toBe(true)
  const writerRole = reviewer?.kind === 'agent' ? reviewer.independentOf[0]! : 'writer'
  const writer = { ...seat(writerRole, false), plan: { ...seat(writerRole, false).plan, candidates: [candidate({
    seat: { runtime: 'writer-agent' }, label: 'Writer agent', runtimeName: 'Writer agent', state: 'taken', reason: null, fix: null,
  })] } } as FlowPreviewSeat
  const refused = { ...seat('reviewer', true), plan: { ...seat('reviewer', true).plan, winner: null, ceiling: null, candidates: [candidate({
    seat: { runtime: 'unheld' }, runtimeName: 'Runtime Alpha', reason: { kind: 'unheld', level: 'read', detail: null, required: true }, fix: { kind: 'seats' },
  })] } } as FlowPreviewSeat
  const held = { read: { settings: [], how: 'Native guard' } }
  const withRuntimes = async (runtimes: readonly unknown[]) => {
    await renderTeam(flow, [writer, refused], runtimes as never)
    return [...container.querySelectorAll('button')].map(button => button.textContent).filter(text => text?.startsWith('Use '))
  }
  // The writer's own agent holds read-only access, and is listed first: it is still not offered.
  expect(await withRuntimes([
    { id: 'unheld', presentation: { name: 'Runtime Alpha' } },
    { id: 'writer-agent', presentation: { name: 'Writer agent' }, provider: 'company-a', ceilings: held },
    { id: 'sibling', presentation: { name: 'Sibling agent' }, provider: 'company-a', ceilings: held },
  ])).toEqual([])
  // An agent from another company is.
  expect(await withRuntimes([
    { id: 'unheld', presentation: { name: 'Runtime Alpha' } },
    { id: 'writer-agent', presentation: { name: 'Writer agent' }, provider: 'company-a', ceilings: held },
    { id: 'other', presentation: { name: 'Other agent' }, provider: 'company-b', ceilings: held },
  ])).toEqual(['Use Other agent'])
})

it('explains an edit refusal next to Writes and offers a compatible runtime', async () => {
  const refused = seat('writer', false)
  const plan = { ...refused.plan, winner: null, ceiling: null, candidates: [candidate({ seat: { runtime: 'alpha' }, runtimeName: 'Runtime Alpha', state: 'passed', reason: { kind: 'unheld', level: 'edit', detail: null, required: true }, fix: { kind: 'seats' } })] }
  await renderTeam(EDIT_TEAM_START_POLICY, [{ ...refused, plan }], [
    { id: 'alpha', presentation: { name: 'Runtime Alpha' }, ceilings: {} } as never,
    { id: 'beta', presentation: { name: 'Runtime Beta' }, ceilings: { edit: { settings: [], how: 'Workspace guard' } } } as never,
  ])
  expect(container.textContent).toContain('Runtime Alpha can’t write here, because HarnessDesk can’t keep its changes inside this project. Choose another agent, or add one.')
  expect(container.querySelector('button[aria-label="Configure Writes"]')).not.toBeNull()
  expect([...container.querySelectorAll('button')].some(one => one.textContent === 'Use Runtime Beta')).toBe(true)
})


it('offers a refused attempt a runtime the other attempt is not already on', async () => {
  const flow = TEAM_START_POLICIES.comparison
  const competitor = flow.roles.find(role => role.id === 'competitor')!
  const raced = { ...flow, roles: flow.roles.map(role => role === competitor && role.kind === 'agent' ? { ...role, seats: [{ runtime: 'first' }, { runtime: 'unheld' }] } : role) }
  const taken = { ...seat('competitor', false), index: 0, plan: { ...seat('competitor', false).plan, candidates: [candidate({
    seat: { runtime: 'first' }, label: 'First agent', runtimeName: 'First agent', state: 'taken', reason: null, fix: null,
  })] } } as FlowPreviewSeat
  const refused = { ...seat('competitor', false), index: 1, plan: { ...seat('competitor', false).plan, winner: null, ceiling: null, candidates: [candidate({
    seat: { runtime: 'unheld' }, runtimeName: 'Runtime Alpha', state: 'passed', reason: { kind: 'unheld', level: 'edit', detail: null, required: true }, fix: { kind: 'seats' },
  })] } } as FlowPreviewSeat
  const edit = { edit: { settings: [], how: 'Workspace guard' } }
  const offers = async (runtimes: readonly unknown[]) => {
    await renderTeam(raced, [taken, refused], runtimes as never)
    return [...container.querySelectorAll('button')].map(button => button.textContent).filter(text => text?.startsWith('Use '))
  }
  // Attempt A's runtime is listed first; the second one that can hold is offered instead.
  expect(await offers([
    { id: 'unheld', presentation: { name: 'Runtime Alpha' } },
    { id: 'first', presentation: { name: 'First agent' }, ceilings: edit },
    { id: 'second', presentation: { name: 'Second agent' }, ceilings: edit },
  ])).toEqual(['Use Second agent'])
  // When it is the only one that can, it is still the fix.
  expect(await offers([
    { id: 'unheld', presentation: { name: 'Runtime Alpha' } },
    { id: 'first', presentation: { name: 'First agent' }, ceilings: edit },
  ])).toEqual(['Use First agent'])
})

it('says when both attempts run one setup and gives the last attempt another model in one click', async () => {
  const flow = TEAM_START_POLICIES.comparison
  const competitor = flow.roles.find(role => role.id === 'competitor')!
  const raced = { ...flow, roles: flow.roles.map(role => role === competitor && role.kind === 'agent' ? { ...role, seats: [{ runtime: 'first' }, { runtime: 'first' }] } : role) }
  const slots = [0, 1].map(index => ({ ...seat('competitor', false), index }) as FlowPreviewSeat)
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview, runtimes: [{ id: 'first', presentation: { name: 'First agent' } } as never] })
  vi.mocked(theStore.modelsFor).mockResolvedValue([
    { id: 'large', displayName: 'Large model', isDefault: true, hidden: false, reasoningLevels: [], supportsImages: false },
    { id: 'small', displayName: 'Small model', isDefault: false, hidden: false, reasoningLevels: [], supportsImages: false },
  ])
  const onPolicy = vi.fn()
  const draw = (policy: FlowPolicy) => act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{
    flow: policy, template: flow, preview: { ...emptyPreview(), seats: slots }, roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy,
  }} /></StoreProvider>))
  await draw(raced)
  expect(container.textContent).toContain('Both attempts run the same agent with the same model, so this compares two samples of one setup.')
  // The note comes after the drawing, so its arrival never moves it; the last attempt's row says it in a chip.
  const graph = container.querySelector('[aria-label="How it runs"], [data-slot="flow-graph"]') ?? [...container.querySelectorAll('*')].find(node => node.textContent === 'How it runs')!
  const note = [...container.querySelectorAll('*')].filter(node => node.textContent?.startsWith('Both attempts run the same agent')).at(-1)!
  expect(graph.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  const rows = [...container.querySelectorAll('[data-slot="row"]')]
  expect(rows.find(row => row.textContent?.startsWith('Attempt B'))?.querySelector('[data-slot="row-title"] [data-slot="chip"]')?.textContent).toBe('Same setup')
  expect(rows.find(row => row.textContent?.startsWith('Attempt A'))?.querySelector('[data-slot="row-title"] [data-slot="chip"]')).toBeNull()
  const vary = [...container.querySelectorAll('button')].find(button => button.textContent === 'Use another model for Attempt B')!
  await act(async () => vary.click())
  const next = onPolicy.mock.calls.at(-1)![0] as FlowPolicy
  const seats = next.roles.find(role => role.id === 'competitor')
  expect(seats?.kind === 'agent' && seats.seats).toEqual([{ runtime: 'first' }, { runtime: 'first', model: 'small' }])
  // Two setups say nothing.
  await draw(next)
  expect(container.textContent).not.toContain('two samples of one setup')
  expect(container.textContent).not.toContain('Same setup')
})

it('counts a seat on the default model as the model its agent starts with, and varies the last attempt away from it', async () => {
  const flow = TEAM_START_POLICIES.comparison
  const competitor = flow.roles.find(role => role.id === 'competitor')!
  // Attempt A names no model; Attempt B names the one the agent starts with, which is not the catalogue default.
  const raced = { ...flow, roles: flow.roles.map(role => role === competitor && role.kind === 'agent' ? { ...role, seats: [{ runtime: 'first' }, { runtime: 'first', model: 'small' }] } : role) }
  const slots = [0, 1].map(index => ({ ...seat('competitor', false), index }) as FlowPreviewSeat)
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview, runtimes: [{ id: 'first', presentation: { name: 'First agent' } } as never] })
  vi.mocked(theStore.modelsFor).mockResolvedValue([
    { id: 'large', displayName: 'Large model', isDefault: true, hidden: false, reasoningLevels: [], supportsImages: false },
    { id: 'small', displayName: 'Small model', isDefault: false, hidden: false, reasoningLevels: [], supportsImages: false },
  ])
  Object.assign(theStore, { startModelFor: vi.fn().mockResolvedValue({ model: 'small', note: null }) })
  const onPolicy = vi.fn()
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{
    flow: raced, template: flow, preview: { ...emptyPreview(), seats: slots }, roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy,
  }} /></StoreProvider>))
  expect(container.textContent).toContain('two samples of one setup')
  const vary = [...container.querySelectorAll('button')].find(button => button.textContent === 'Use another model for Attempt B')!
  await act(async () => vary.click())
  const next = onPolicy.mock.calls.at(-1)![0] as FlowPolicy
  const seats = next.roles.find(role => role.id === 'competitor')
  expect(seats?.kind === 'agent' && seats.seats).toEqual([{ runtime: 'first' }, { runtime: 'first', model: 'large' }])
})

it('marks in the Runtime menu an agent that cannot be held to the access its seat needs, with the reason, before it is picked', async () => {
  const policy = TEAM_START_POLICIES['fix-and-review']
  const passed = { seat: { runtime: 'epsilon' }, label: 'Epsilon', runtimeName: 'Epsilon', state: 'passed', reason: { kind: 'notInstalled', added: true }, fix: { kind: 'install', runtime: 'epsilon' } }
  const writer = { ...seat('writer', false), plan: { ...seat('writer', false).plan, ceiling: { level: 'edit', hold: 'held' }, candidates: [...seat('writer', false).plan.candidates, passed] } as SeatPlan }
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview, runtimes: [
    { id: 'gamma', presentation: { name: 'Gamma' }, ceilings: { read: {}, edit: {} } } as never,
    { id: 'delta', presentation: { name: 'Delta' }, ceilings: { read: {} } } as never,
    { id: 'epsilon', presentation: { name: 'Epsilon' } } as never,
  ] })
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{
    flow: policy, template: policy, preview: { ...emptyPreview(), seats: [writer] },
    roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy: () => {},
  }} /></StoreProvider>))
  await openConfiguration('Writes')
  const items = rows('Runtime for Writes')
  const delta = items.find(item => item.textContent?.includes('Delta'))!
  expect(delta.textContent).toContain('Can’t write here: HarnessDesk can’t keep its changes inside this project')
  expect(unavailable(delta)).toBe(true)
  const gamma = items.find(item => item.textContent?.includes('Gamma') && !item.textContent.includes('Automatic'))!
  expect(gamma.textContent).not.toContain('Can’t write here')
  // Known not to be installed, so it says that rather than that its access could not be checked.
  const epsilon = items.find(item => item.textContent?.includes('Epsilon'))!
  expect(epsilon.textContent).toContain('Epsilon is not installed on this Mac')
  expect(epsilon.textContent).not.toContain('could not be verified')
})

it.each([false, true])('keeps an unchecked runtime disabled until it declares the required access (declared: %s)', async declared => {
  const policy = TEAM_START_POLICIES['fix-and-review']
  const writer = { ...seat('writer', false), plan: { ...seat('writer', false).plan, ceiling: { level: 'edit', hold: 'held' } } as SeatPlan }
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview, runtimes: [
    { id: 'gamma', presentation: { name: 'Gamma' }, ceilings: { read: {}, edit: {} } } as never,
    { id: 'epsilon', presentation: { name: 'Epsilon' } } as never,
  ] })
  let answer!: () => void
  vi.mocked(theStore.readDeclarations).mockImplementation(runtime => runtime === 'epsilon' ? new Promise<void>(resolve => { answer = resolve }) : Promise.resolve())
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{
    flow: policy, template: policy, preview: { ...emptyPreview(), seats: [writer] },
    roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy: () => {},
  }} /></StoreProvider>))
  expect(theStore.readDeclarations).not.toHaveBeenCalledWith('epsilon')
  await openConfiguration('Writes')
  expect(theStore.readDeclarations).toHaveBeenCalledWith('epsilon')
  const epsilon = () => rows('Runtime for Writes').find(item => item.textContent?.includes('Epsilon'))!
  expect(epsilon().textContent).toContain('Checking…')
  expect(unavailable(epsilon())).toBe(true)
  if (declared) {
    const snapshot = theStore.getSnapshot()
    Object.assign(snapshot, { runtimes: snapshot.runtimes.map(runtime => runtime.id === 'epsilon'
      ? { ...runtime, ceilings: { edit: { how: 'Native guard', settings: [] } } }
      : runtime) })
  }
  await act(async () => answer())
  expect(epsilon().textContent).not.toContain('Checking…')
  expect(unavailable(epsilon())).toBe(!declared)
  if (!declared) expect(epsilon().textContent).toContain('Access could not be verified.')
})

it('loads the automatic runtime models and offers menu choices before an agent is picked', async () => {
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview,
    runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  const models = [{ id: 'large', displayName: 'Large model', isDefault: true, hidden: false,
    reasoningLevels: [{ id: 'high', label: 'High' }], supportsImages: false },
    { id: 'large-default', aliasOf: 'large', displayName: 'Large model', reasoningLevels: [], supportsImages: false },
    { id: 'small-latest', displayName: 'Small model', reasoningLevels: [], supportsImages: false },
    { id: 'small-versioned', displayName: 'Small model', reasoningLevels: [], supportsImages: false }]
  Object.assign(theStore, { modelsFor: vi.fn().mockResolvedValue(models) })
  const automatic = seat('writer', false)
  const policy = TEAM_START_POLICIES['fix-and-review']
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={() => {}} team={{
    flow: policy, template: policy, preview: { ...emptyPreview(), seats: [{ ...automatic, role: 'writer' }] },
    roster: new Map(), vars: {}, onVar: () => {}, onReadingChange: () => {}, onPolicy: () => {},
    validation: <p data-testid="seat-validation">Confirm the review seat.</p>,
  }} /></StoreProvider>))
  expect(theStore.modelsFor).toHaveBeenCalledWith('gamma')
  expect(container.querySelector('[data-slot="flow-graph"]')?.previousElementSibling?.getAttribute('data-testid')).toBe('seat-validation')
  await openConfiguration('Writes')
  // The one press that opened the panel shows all three lists: nothing in it has to be opened again.
  for (const label of ['Runtime', 'Model', 'Effort']) expect(rows(`${label} for Writes`).some(row => !unavailable(row))).toBe(true)
  expect(rows('Model for Writes').filter(row => words(row) === 'Large model')).toHaveLength(1)
  const matching = rows('Model for Writes').filter(row => words(row) === 'Small model')
  expect(matching.map(row => row.querySelector('[data-menu-hint]')?.textContent)).toEqual(['small-latest', 'small-versioned'])
  expect(list('Effort for Writes')!.textContent).toContain('High')
  await act(async () => rows('Model for Writes')[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(document.querySelector('[aria-label="Writes configuration"]')).toBeNull()
  expect(document.activeElement).toBe(container.querySelector('[aria-label="Configure Writes"]'))
})


it('confirms each unreadable role separately and resets consent when the source or seats change', async () => {
  const roles = ['reviewer', 'auditor']
  const theStore = store({ entries: [], source: () => '', preview: (_source, options) => {
    const pending = roles.filter(role => !options?.independent?.includes(role))
    return { ...emptyPreview(), token: pending.length ? null : 'confirmed', problems: pending.map(role => ({
      level: 'error' as const, at: `roles.${role}`, text: `Treat ${role} as independent?`, confirm: { kind: 'independent' as const, role, id: role },
    })) }
  } })
  const change = vi.fn()
  const initial = { source: 'saved', vars: {}, seats: {}, attended: true }
  const render = async (value = initial) => act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" initial={value} onChange={change} /></StoreProvider>))
  const buttons = () => [...container.querySelectorAll<HTMLButtonElement>('button')].filter(one => one.textContent?.endsWith(': Yes') || one.textContent === 'Yes')
  await render()
  expect(buttons()).toHaveLength(2)
  await act(async () => buttons().find(one => one.textContent === 'Reviewer: Yes')!.click())
  expect(theStore.previewFlow).toHaveBeenLastCalledWith('/repo', 'saved', {}, expect.objectContaining({ independent: ['reviewer'] }))
  expect(change).toHaveBeenLastCalledWith(null)
  expect(buttons()).toHaveLength(1)
  expect(container.textContent).toContain('Treat auditor as independent?')
  await act(async () => buttons()[0]!.click())
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ token: 'confirmed' }))
  await render({ ...initial })
  expect(buttons()).toHaveLength(0)
  expect(theStore.previewFlow).toHaveBeenLastCalledWith('/repo', 'saved', {}, expect.objectContaining({ independent: ['reviewer', 'auditor'] }))
  await render({ ...initial, source: 'another source' })
  expect(buttons()).toHaveLength(2)
  await act(async () => buttons()[0]!.click())
  await render({ ...initial, source: 'another source', seats: { reviewer: [{ runtime: 'alpha' }] } })
  expect(theStore.previewFlow).toHaveBeenLastCalledWith('/repo', 'another source', {}, expect.objectContaining({ independent: [] }))
})

it('keeps the first confirmation after choosing a Flow with no input fields', async () => {
  const theStore = store({ entries: [ENTRY('review')], source: () => 'source', preview: (_source, options) => options?.independent?.includes('reviewer')
    ? emptyPreview()
    : { ...emptyPreview(), token: null, problems: [{ level: 'error', at: 'roles.reviewer', text: 'Treat reviewer as independent?', confirm: { kind: 'independent', role: 'reviewer', id: 'reviewer' } }] } })
  const change = vi.fn()
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={change} /></StoreProvider>))
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="Flow"]')!
  await act(async () => { select.value = 'review'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  const answer = [...container.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Yes')!
  await act(async () => answer.click())
  expect(theStore.previewFlow).toHaveBeenLastCalledWith('/repo', 'source', {}, { independent: ['reviewer'] })
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ token: 't' }))
})

// The desk keeps the answer for the two agents, so the dry run after it is asked for nothing more, and a kept answer can be changed.
it('keeps an answer about two agents on the desk and offers to change it', async () => {
  const pair = ['beta', 'alpha'] as const, setup = 'as both are set up'
  let said: boolean | null = null
  const theStore = Object.assign(store({ entries: [], source: () => '', preview: () => said === null
    ? { ...emptyPreview(), token: null, problems: [{ level: 'error', at: 'roles.reviewer', text: 'Does Beta use a different company’s model from Alpha here?', confirm: { kind: 'independent', role: 'reviewer', id: 'reviewer', pair, setup } }] }
    : { ...emptyPreview(), ...(said ? {} : { token: null }), problems: [{ level: 'warning', at: 'roles.reviewer', text: said ? 'You said Beta uses it.' : 'You said Beta doesn’t use it.', confirm: { kind: 'independent', role: 'reviewer', id: 'reviewer', pair, setup, said } }] } }),
  { sayIndependent: vi.fn(async (_pair: readonly [string, string], _setup: string, different: boolean) => { said = different; return true }) })
  const press = async (name: string) => act(async () => [...container.querySelectorAll('button')].find(one => one.textContent === name)!.click())
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" initial={{ source: 'saved', vars: {}, seats: {}, attended: true }} onChange={vi.fn()} /></StoreProvider>))
  await press('Yes')
  expect(theStore.sayIndependent).toHaveBeenLastCalledWith(pair, setup, true)
  expect(theStore.previewFlow).toHaveBeenLastCalledWith('/repo', 'saved', {}, { seats: {}, attended: true, independent: [] })
  expect(container.textContent).toContain('You said Beta uses it.')
  expect(container.textContent).not.toContain('One question before it starts')
  await press('Change to No')
  expect(theStore.sayIndependent).toHaveBeenLastCalledWith(pair, setup, false)
  expect(container.textContent).toContain('You said Beta doesn’t use it.')
  await press('Change to Yes')
  expect(theStore.sayIndependent).toHaveBeenLastCalledWith(pair, setup, true)
})

// The save outlives the form: what comes back to a closed one is nobody's question any more.
it('a form closed while an answer is being saved checks nothing afterwards', async () => {
  let saved!: () => void
  const theStore = Object.assign(store({ entries: [], source: () => '', preview: () => ({ ...emptyPreview(), token: null,
    problems: [{ level: 'error', at: 'roles.reviewer', text: 'Does Beta use a different company’s model from Alpha here?', confirm: { kind: 'independent', role: 'reviewer', id: 'reviewer', pair: ['beta', 'alpha'], setup: 'now' } }] }) }),
  { sayIndependent: vi.fn(() => new Promise<boolean>(resolve => { saved = () => resolve(true) })) })
  const change = vi.fn()
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" initial={{ source: 'saved', vars: {}, seats: {}, attended: true }} onChange={change} /></StoreProvider>))
  await act(async () => [...container.querySelectorAll('button')].find(one => one.textContent === 'Yes')!.click())
  await act(async () => root.render(null))
  const asked = vi.mocked(theStore.previewFlow).mock.calls.length, told = change.mock.calls.length
  await act(async () => saved())
  expect(theStore.previewFlow).toHaveBeenCalledTimes(asked)
  expect(change).toHaveBeenCalledTimes(told)
})

// Blind test round 18, G10: No is the other way on the question offers. It vouches for nothing, takes focus to that
// step's agent so another can be chosen.
it('No moves to the step’s agent and vouches for nothing', async () => {
  const onAnswer = vi.fn()
  await act(async () => root.render(<>
    <IndependentAnswers asks={[{ kind: 'independent', role: 'reviewer', id: 'reviewer' }]} onAnswer={onAnswer} />
    <button type="button" data-flow-role="writer">Configure Writes</button>
    <button type="button" data-flow-role="reviewer">Configure Reviews</button>
  </>))
  const no = [...container.querySelectorAll('button')].find(one => one.textContent === 'No')!
  await act(async () => no.click())
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ kind: 'independent', role: 'reviewer', id: 'reviewer' }, false)
  expect(document.activeElement?.textContent).toBe('Configure Reviews')
})

it('with two steps to answer, each has its own Yes and No', async () => {
  await act(async () => root.render(<IndependentAnswers asks={[{ kind: 'independent', role: 'reviewer', id: 'reviewer' }, { kind: 'independent', role: 'judge', id: 'judge' }]} onAnswer={() => {}} />))
  expect([...container.querySelectorAll('button')].map(one => one.textContent)).toEqual([
    'Reviewer: Yes', 'Reviewer: No', 'Judge: Yes', 'Judge: No'])
})

// Tester, 2026-12-11: a folder refusal and the reviewer question shared one red box, the answers beside both.
it('draws a refusal and the independence question as two boxes, the answers only on the question', async () => {
  const refusal = 'This folder became a Git project after you opened it. Open the folder again, then preview again.'
  const theStore = store({ entries: [ENTRY('review')], source: () => 'source', preview: () => ({ ...emptyPreview(), token: null, problems: [
    { level: 'error', at: 'project', text: refusal },
    { level: 'error', at: 'roles.reviewer', text: 'Treat reviewer as independent?', confirm: { kind: 'independent', role: 'reviewer', id: 'reviewer' } },
  ] }) })
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={vi.fn()} /></StoreProvider>))
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="Flow"]')!
  await act(async () => { select.value = 'review'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  const banners = [...container.querySelectorAll('[data-slot="alert"]')]
  const red = banners.find(one => one.textContent?.includes('This flow will not run yet'))!
  const question = banners.find(one => one.textContent?.includes('One question before it starts'))!
  expect(red).toBeTruthy(); expect(question).toBeTruthy(); expect(red).not.toBe(question)
  expect(red.textContent).toContain(refusal)
  expect(red.textContent).not.toContain('Treat reviewer as independent?')
  expect(red.querySelector('button')).toBeNull()
  expect([...question.querySelectorAll('button')].map(one => one.textContent)).toEqual(['Yes', 'No'])
})

it('shows complete escaped plugin input and what happens without consent', () => {
  const preview = emptyPreview()
  const flow: FlowPolicy = { ...preview.compiled.document.flow as FlowPolicy, seed: { role: 'ask', title: 'Send' }, roles: [{ id: 'ask', kind: 'consent', consent: { plugin: 'demo', action: 'send', for: 'post', details: {}, timeout: 40 } }] }
  const value = 'a'.repeat(700) + '\u202eend'
  act(() => root.render(<FlowPreviewReport flow={flow} roster={new Map()} warnings={[]} preview={{ ...preview, compiled: compiled({ flow }), hostSteps: [{ kind: 'consent', role: 'ask', plugin: 'demo', version: '1', available: true, target: 'post', description: 'Send file', timeout: 40, input: { value }, unresolved: [] }] }} />))
  expect(container.textContent).toContain('No answer stops the Run')
  expect(container.textContent).toContain('a'.repeat(700) + '‹U+202E›end')
})

it('lets who sits be chosen on a plugin Flow while its steps stay read-only', async () => {
  const flow = TEAM_START_POLICIES['fix-and-review']
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview })
  const preview = { ...emptyPreview(), seats: [seat('writer', false)] }
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" onChange={vi.fn()} team={{
    flow, template: flow, preview, editingDisabled: true, roster: new Map(), vars: {}, onVar: vi.fn(), onReadingChange: vi.fn(), onPolicy: vi.fn(),
  }} /></StoreProvider>))
  const button = container.querySelector<HTMLButtonElement>('[aria-label="Configure Writes"]')!
  expect(button.disabled || button.getAttribute('aria-disabled') === 'true').toBe(false)
  await act(async () => button.click())
  expect(document.querySelector('[aria-label="Runtime for Writes"]')).not.toBeNull()
  expect(document.querySelector<HTMLSelectElement>('[aria-label="Instructions for writer 1"]')!.disabled).toBe(true)
})

it.each([
  ['off', 'Off · This Run stops before the job.'],
  ['observe', 'Observe · This Run stops before the job.'],
  ['ask', 'Will ask before running the job.'],
  ['act', 'Runs without asking. Standing answer from'],
] as const)('explains the effective %s policy in the Flow preview', (mode, message) => {
  const preview = emptyPreview()
  const flow: FlowPolicy = { ...preview.compiled.document.flow as FlowPolicy, seed: { role: 'ask', title: 'Send' }, roles: [{ id: 'ask', kind: 'consent', consent: { plugin: 'demo', action: 'send', for: 'post', details: {}, timeout: 40 } }] }
  const step = { kind: 'consent' as const, role: 'ask', plugin: 'demo', version: '1', available: true, target: 'post', description: 'Send file',
    timeout: 40, input: {}, unresolved: [], mode, ...(mode === 'act' ? { standingAt: Date.UTC(2026, 6, 8, 12) } : {}) }
  act(() => root.render(<FlowPreviewReport flow={flow} roster={new Map()} warnings={[]} preview={{ ...preview, compiled: compiled({ flow }), hostSteps: [step] }} />))
  expect(container.textContent).toContain(message)
  if (mode === 'act') expect(container.textContent).toContain('2026')
  if (mode !== 'ask') expect(container.textContent).not.toContain('No answer stops the Run')
})

/* --- Run again seats ------------------------------------------------------ */

const runAgain = async (initial: { source: string; vars: Record<string, string>; seats?: Record<string, { runtime: string }[]> }) => {
  const first: FlowPreview = { ...emptyPreview(), seats: [{ role: 'writer', index: 0, agent: 'builder', isolate: false, reviews: false,
    plan: { id: 'builder', from: 'prefer', winner: 0, blocked: null, ceiling: { level: 'edit', hold: 'held' }, candidates: [
      candidate({ state: 'taken', label: 'Alpha', runtimeName: 'Alpha', seat: { runtime: 'alpha' }, reason: null, fix: null }),
    ] } }] }
  const runtimes = [['alpha', 'Alpha'], ['beta', 'Beta']].map(([id, name]) => ({ id, presentation: { name }, capabilities: {}, ceilings: { edit: {} } })) as never
  const theStore = store({ entries: [], source: () => 'unused', preview: () => first, runtimes })
  theStore.modelsFor = vi.fn().mockResolvedValue([{ id: 'small', displayName: 'Small model', hidden: false, isDefault: true, supportsImages: false, reasoningLevels: [] }])
  const change = vi.fn()
  await act(async () => root.render(<StoreProvider store={theStore}><FlowStart root="/repo" initial={initial} onChange={change} /></StoreProvider>))
  return { theStore, change }
}
const seatIn = (group: string, label: string) => [...document.querySelectorAll<HTMLButtonElement>(`[role="group"][aria-label="${group}"] [role="menuitemradio"]`)]
  .find(one => one.querySelector('[data-menu-label]')?.textContent === label)!

it('Run again names what Automatic takes, and opens agent, model and effort in one press', async () => {
  const { theStore } = await runAgain({ source: 'saved', vars: {} })
  const trigger = () => container.querySelector<HTMLButtonElement>('[aria-label="Configure Writer"]')!
  expect(trigger().textContent).toBe('Automatic: Alpha · Small model')
  await act(async () => trigger().click())
  expect(seatIn('Runtime for Writer', 'Automatic: Alpha · Small model')).toBeDefined()
  expect(seatIn('Model for Writer', 'Default · Small model')).toBeDefined()
  await act(async () => seatIn('Runtime for Writer', 'Beta').click())
  expect(theStore.previewFlow).toHaveBeenLastCalledWith('/repo', 'saved', {}, { seats: { writer: [{ runtime: 'beta' }] }, attended: undefined, independent: [] })
  // Automatic still says what it takes after another agent is chosen.
  expect(seatIn('Runtime for Writer', 'Automatic: Alpha · Small model')).toBeDefined()
})

it('Run again says why Automatic is not known for a step saved with a choice of its own', async () => {
  await runAgain({ source: 'saved', vars: {}, seats: { writer: [{ runtime: 'beta' }] } })
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Configure Writer"]')!.click())
  expect(seatIn('Runtime for Writer', 'Automatic: not known')).toBeDefined()
  expect(container.textContent).toContain('This Run was saved with its own choice here')
})

it('leaves the arrow keys to the instructions select beside the lists', async () => {
  await renderTeam(TEAM_START_POLICIES['fix-and-review'], [seat('writer', false)], [{ id: 'gamma', presentation: { name: 'Gamma' } } as never])
  await openConfiguration('Writes')
  const instructions = document.querySelector<HTMLSelectElement>('[aria-label="Instructions for writer 1"]')!
  instructions.focus()
  const down = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
  await act(async () => { instructions.dispatchEvent(down) })
  expect(down.defaultPrevented).toBe(false)
  expect(document.activeElement).toBe(instructions)
})

it('steps from one list to the next on Tab, and back on Shift+Tab', async () => {
  const theStore = store({ entries: [], source: () => '', preview: emptyPreview, runtimes: [{ id: 'gamma', presentation: { name: 'Gamma' } } as never] })
  vi.mocked(theStore.modelsFor).mockResolvedValue([{ id: 'usual', displayName: 'Usual', isDefault: true, hidden: false, supportsImages: false,
    reasoningLevels: [{ id: 'high', label: 'High' }] }])
  await writes(theStore, seat('writer', false))
  await openConfiguration('Writes')
  const tab = async (shiftKey = false) => {
    const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })
    await act(async () => { document.activeElement!.dispatchEvent(event) })
    return event
  }
  const at = () => `${document.activeElement?.closest('[role="group"]')?.getAttribute('aria-label')}: ${words(document.activeElement ?? undefined)}`
  const first = rows('Runtime for Writes')[0]!
  await act(async () => first.focus())
  await tab()
  // Each list is entered at what is picked in it.
  expect(at()).toBe('Model for Writes: Default · Usual')
  await tab()
  expect(at()).toBe('Effort for Writes: Default')
  await tab(true)
  expect(at()).toBe('Model for Writes: Default · Usual')
  await tab(true)
  expect(at()).toBe(`Runtime for Writes: ${words(first)}`)
})
