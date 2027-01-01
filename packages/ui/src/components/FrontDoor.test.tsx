import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { AgentEntry, FlowEntry, FlowExecution, FlowPreview, FrontDoorPreview, HostMethodName } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { draftsOf, newSessionDraftKey } from '../state/drafts'
import { focusedPane } from '../state/layout'
import { FrontDoor } from './FrontDoor'
import { CONTEST_START_POLICY } from '../lib/contest-start-fixture'
import { canvasDOM } from '../test/flow-canvas-dom'

/**
 * The front door: choose a file-based shape, read its populated dry run,
 * Start — two clicks, once the chooser is already open. The real `AppStore`
 * is used throughout (only `transport.request` is mocked, per method name),
 * because the race this file protects (test 3) is a property of the store's
 * own generation guard, not of anything this component tracks itself.
 */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  sessionStorage.clear()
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

const ENTRY = (id: string, name: string, over: Partial<FlowEntry> = {}): FlowEntry => ({
  id, origin: 'project', path: `.harnessdesk/flows/${id}.yml`, name, description: null, format: 'agents', problem: null, shadows: [], ...over,
})

const emptyFlow = (token: string | null): FlowPreview => ({
  token,
  compiled: {
    document: { format: 'agents', flow: { version: 2, name: 'Review', inputs: [], roles: [], rules: [], seed: { role: 'reviewer', title: 'Go' }, messaging: 'board-only', wait: 240 } },
    bindings: [], problems: [],
  },
  seats: [], commands: [], guards: [], messaging: 'board-only', problems: [],
})

const previewOf = (flow: FlowPreview, over: Partial<FrontDoorPreview> = {}): FrontDoorPreview => ({
  flow,
  target: { label: 'this project', base: null, head: null, dirty: false, independence: 'unknown' },
  vars: {},
  source: 'version: 2\nname: Review\n',
  sentence: 'Review — this project',
  goal: null,
  ...over,
})

const EXECUTION: FlowExecution = {
  version: 2, id: 'run-1', goal: 'goal-1', document: emptyFlow('t').compiled.document, state: 'running',
  rounds: [], operations: [], legacyRun: null, reason: null,
}

const render = (store: AppStore, context: import('@harnessdesk/protocol').StartContext = { kind: 'project', root: '/repo' }, initial?: import('./FrontDoor').FrontDoorProps['initial'], initialTask?: string, reopenInPlace = false) => {
  const onClose = vi.fn()
  const onStarted = vi.fn()
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <FrontDoor context={context} initial={initial} initialTask={initialTask} reopenInPlace={reopenInPlace} onClose={onClose} onStarted={onStarted} />
      </StoreProvider>,
    )
  })
  return { onClose, onStarted }
}

// `Dialog` portals its content to `document.body`, not into `container` —
// the same reason `NewSessionChoice.test.tsx` (itself all `Dialog`) queries
// `document` rather than the render target.
const rowFor = (name: string): HTMLButtonElement => {
  const find = () => [...document.body.querySelectorAll<HTMLButtonElement>('[data-slot="flow-card"]')].find(one => one.textContent?.startsWith(name))
  if (!find()) {
    const change = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Change')
    if (change && !change.disabled) act(() => flushSync(() => change.click()))
  }
  if (!find()) {
    const all = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'All Flows')
    if (all) act(() => flushSync(() => all.click()))
  }
  const found = find()
  if (!found) throw new Error(`no row for “${name}”`)
  return found
}
const button = (label: string): HTMLButtonElement => {
  const found = [...document.body.querySelectorAll('button')].find((one) => one.textContent?.trim() === label)
  if (!found) throw new Error(`no button “${label}”`)
  return found
}
const settle = () => act(async () => {})

const requestSpy = (store: AppStore, handlers: Partial<Record<HostMethodName, (params: unknown) => unknown>>) =>
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
    const handler = handlers[method]
    if (handler) return handler(params)
    return method === 'worktree/list' ? [] : null
  }) as never)

const pointer = (target: EventTarget, type: string, pointerId = 3) => act(() => {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, isPrimary: true, pointerId }))
})

it('previews the scoped chat handoff and starts only its checked read-only Flow', async () => {
  const { ConversationReview } = await import('./ConversationReview')
  const { TEAM_START_POLICIES } = await import('../preview/team-start-fixture')
  const store = new AppStore('ws://localhost:0/')
  const openGoal = vi.spyOn(store, 'openGoal').mockImplementation(() => {})
  const close = vi.fn()
  const head = 'b'.repeat(40)
  const base = 'a'.repeat(40)
  const source = 'read-only-review'
  const policy = TEAM_START_POLICIES.review
  const request = requestSpy(store, {
    'git/status': () => ({ headSha: head, branch: 'feature', files: [{}] }),
    'session/reviewBase': () => ({ sha: base, source: 'recorded' }),
    'flow/catalog': () => [ENTRY('review', 'Project review with a writer')],
    'authoring/read': () => ({ source }),
    'agent/list': () => [],
    'authoring/start/preview': params => {
      const { vars } = params as { vars: Record<string, string> }
      return previewOf({ ...emptyFlow('review-token'), compiled: { document: { format: 'agents', flow: policy }, bindings: [], problems: [] } },
        { source, vars: { head, base, pr: 'none', ...vars }, target: { label: 'committed changes', base, head, dirty: false, independence: 'unknown' } })
    },
    'flow/start-goal': () => EXECUTION,
  })
  const folder = { path: '/checkout', identity: 'fixture-original' }
  const session = { cwd: '/legacy/alias', folderBinding: folder, id: 'chat', runtime: 'alpha', title: 'Fix retry', git: { branch: 'feature' },
    goal: { objective: 'Stop the retry loop. ' + 'detail '.repeat(800) },
    turns: [{ status: 'completed', items: [{ type: 'assistantMessage', text: 'Private discussion' },
      { type: 'command', status: 'completed', command: 'EXAMPLE_FIXTURE=private-value pnpm test --filter private-project', exitCode: 1 }] }] } as unknown as import('@harnessdesk/protocol').Session
  await act(async () => root.render(<StoreProvider store={store}><ConversationReview session={session} title="Fix retry" author="First seat" onClose={close} /></StoreProvider>))
  const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Shared review brief"]')
  expect(field?.value).toContain('Stop the retry loop')
  expect(field!.value.length).toBeLessThanOrEqual(4096)
  expect(field?.value).toContain('…')
  expect(field?.value).not.toContain('private-value')
  expect(field?.value).not.toContain('private-project')
  expect(field?.value).toContain('pnpm test')
  expect(field?.value).toContain('exit 1')
  expect(field?.value).not.toContain('Private discussion')
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('2 rounds')
  expect(dialog.textContent).toContain('1 uncommitted file')
  expect(dialog.textContent).toContain('First seat')
  expect(request).toHaveBeenCalledWith('git/status', { root: '/checkout', expectedFolder: folder })
  expect(request.mock.calls.filter(([method]) => method === 'flow/start-goal')).toHaveLength(0)
  expect(request.mock.calls.filter(([method]) => method === 'authoring/start/preview').at(-1)?.[1]).toMatchObject({ context: { kind: 'diff', root: '/checkout', from: base, to: head }, vars: { focus: field!.value } })
  await act(async () => button('Start review').click())
  expect(request.mock.calls.filter(([method]) => method === 'flow/start-goal')).toHaveLength(1)
  expect(request).toHaveBeenCalledWith('flow/start-goal', expect.objectContaining({ root: '/checkout', expectedFolder: folder, token: 'review-token', sentence: 'Review · Fix retry', vars: expect.objectContaining({ focus: field!.value }) }))
  expect(openGoal).toHaveBeenCalledWith(EXECUTION.goal)
  expect(close).toHaveBeenCalledOnce()
})


it('holds the loading picker through a primary press when Flows arrive, then selects the original card', async () => {
  const store = new AppStore('ws://localhost:0/')
  let answer!: (value: FlowEntry[]) => void
  requestSpy(store, { 'flow/catalog': () => new Promise(resolve => { answer = resolve }), 'agent/list': () => [] })
  render(store)
  await settle()
  const plain = rowFor('Just a Team')
  pointer(plain, 'pointerdown')
  await act(async () => answer([ENTRY('review', 'Review')]))
  expect(document.querySelector('[aria-label="Loading Flows"]')).not.toBeNull()
  expect(document.querySelectorAll('[data-slot="flow-card"]')).toHaveLength(1)
  pointer(plain, 'pointerup')
  act(() => plain.click())
  await settle()
  expect(document.querySelector('[data-slot="selected-flow"]')?.textContent).toContain('Just a Team')
  act(() => button('Change').click())
  expect(rowFor('Review')).toBeDefined()
})

it('keeps a pressed card steady when the catalogue succeeds on a later project read', async () => {
  const store = new AppStore('ws://localhost:0/')
  let opened = false
  let answer!: (value: FlowEntry[]) => void
  requestSpy(store, {
    'flow/catalog': () => {
      if (!opened) throw new Error('This project is outside every folder and repository opened here. Open it first.')
      return new Promise(resolve => { answer = resolve })
    },
    'workspace/open': () => { opened = true; return { path: '/repo', name: 'repo', lastOpenedAt: 1 } },
    'workspace/recent': () => [], 'agent/list': () => [], 'agent/seat/dry': () => [], 'worktree/list': () => [],
  })
  render(store)
  await settle()
  await act(async () => button('Open repo').click())
  const plain = rowFor('Just a Team')
  pointer(plain, 'pointerdown')
  await act(async () => answer([ENTRY('review', 'Review')]))
  expect(document.body.textContent).toContain('These Flows could not be read')
  expect(document.querySelectorAll('[data-slot="flow-card"]')).toHaveLength(1)
  pointer(plain, 'pointerup')
  act(() => plain.click())
  await settle()
  expect(document.body.textContent).not.toContain('These Flows could not be read')
  expect(document.querySelector('[data-slot="selected-flow"]')?.textContent).toContain('Just a Team')
})

it.each(['pointercancel', 'blur', 'pointerup outside'])('shows the latest catalogue after %s without selecting anything', async ending => {
  const store = new AppStore('ws://localhost:0/')
  let answer!: (value: FlowEntry[]) => void
  requestSpy(store, { 'flow/catalog': () => new Promise(resolve => { answer = resolve }), 'agent/list': () => [] })
  render(store)
  await settle()
  pointer(rowFor('Just a Team'), 'pointerdown')
  await act(async () => answer([ENTRY('review', 'Review')]))
  pointer(window, 'pointercancel', 4)
  expect(document.querySelectorAll('[data-slot="flow-card"]')).toHaveLength(1)
  if (ending === 'blur') act(() => window.dispatchEvent(new Event('blur')))
  else pointer(document.body, ending === 'pointerup outside' ? 'pointerup' : 'pointercancel')
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  expect(rowFor('Review')).toBeDefined()
  expect(document.querySelector('[data-slot="selected-flow"]')).toBeNull()
})

it('the project beside the title is a menu when the caller is not tied to one', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, { 'flow/catalog': () => [], 'agent/list': () => [] })
  const choose = vi.fn()
  await act(async () => root.render(<StoreProvider store={store}><FrontDoor context={{ kind: 'project', root: '/work/first' }} projects={{ roots: ['/work/first', '/work/second'], choose }} onClose={() => {}} onStarted={() => {}} /></StoreProvider>))
  act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Project: first"]')!.click())
  await settle()
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  expect(items.map((item) => [item.textContent, item.getAttribute('aria-checked')])).toEqual([['first', 'true'], ['second', 'false']])
  act(() => items[1]!.click())
  expect(choose).toHaveBeenCalledWith('/work/second')
})

it('keeps the plain Team first as the catalogue arrives and lets the keyboard reach the next Flow', async () => {
  const store = new AppStore('ws://localhost:0/')
  let answer!: (value: FlowEntry[]) => void
  requestSpy(store, { 'flow/catalog': () => new Promise(resolve => { answer = resolve }), 'agent/list': () => [] })
  render(store)
  await settle()
  const plain = rowFor('Just a Team')
  act(() => plain.focus())
  await act(async () => answer([ENTRY('a', 'First', { origin: 'builtin' }), ENTRY('b', 'Second', { origin: 'builtin' })]))
  expect(document.querySelector('[data-slot="flow-card"]')).toBe(plain)
  expect(document.activeElement).toBe(plain)
  act(() => plain.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  expect(document.activeElement).toBe(rowFor('First'))
})

it('shows three quick Flows, then replaces the catalogue with the selected policy and Change', async () => {
  const store = new AppStore('ws://localhost:0/')
  const entries = ['a', 'b', 'c', 'd', 'e'].map(id => ENTRY(id, `Flow ${id}`))
  requestSpy(store, { 'flow/catalog': () => entries, 'agent/list': () => [], 'flow/source': () => 'source', 'authoring/start/preview': () => previewOf(emptyFlow('token')) })
  render(store)
  await settle()
  expect(document.querySelectorAll('[data-slot="flow-card"]')).toHaveLength(4)
  await act(async () => button('All Flows').click())
  expect(document.querySelectorAll('[data-slot="flow-card"]')).toHaveLength(6)
  await act(async () => { const card = rowFor('Flow e'); card.focus(); card.click() })
  expect(document.querySelector('[data-slot="selected-flow"]')?.textContent).toContain('Flow e')
  expect(document.querySelector('[aria-label="Search Flows"]')).toBeNull()
  expect(document.querySelectorAll('[data-slot="flow-card"]')).toHaveLength(0)
  expect(document.activeElement).toBe(button('Change'))
  await act(async () => button('Change').click())
  expect(document.querySelector('[aria-label="Search Flows"]')).toBe(document.activeElement)
  expect(document.querySelectorAll('[data-slot="flow-card"]')).toHaveLength(6)
  await act(async () => { const keep = button('Keep selected Flow'); keep.focus(); keep.click() })
  expect(document.querySelector('[aria-label="Search Flows"]')).toBeNull()
  expect(document.activeElement).toBe(button('Change'))
  expect(document.querySelector('[data-slot="selected-flow"]')?.textContent).toContain('Flow e')
})

it('places the project and added Flows ahead of built-in cards in New Team', async () => {
  const store = new AppStore('ws://localhost:0/')
  const entries: FlowEntry[] = [
    ENTRY('fix-and-review', 'Write and review', { origin: 'builtin' }),
    { ...ENTRY('installed', 'Plugin checks'), origin: 'user' },
    { ...ENTRY('project', 'Project review'), origin: 'project' },
  ]
  requestSpy(store, { 'flow/catalog': () => entries, 'agent/list': () => [] })
  render(store)
  await settle()
  expect([...document.querySelectorAll('[data-slot="flow-card"]')].map(card => card.getAttribute('aria-label')))
    .toEqual(['Project review', 'Plugin checks', 'Just a Team', 'Write and review'])
})

// Round 6: with several refusals the footer names the first and counts the rest.
it('names the first of several dry-run refusals and counts the others', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => 'source',
    'authoring/start/preview': () => previewOf({ ...emptyFlow(null), problems: [
      { level: 'error', at: 'roles.a', text: 'First refusal.' },
      { level: 'error', at: 'roles.b', text: 'Second refusal.' },
      { level: 'error', at: 'roles.c', text: 'Third refusal.' },
    ] }),
  })
  render(store)
  await settle()
  await act(async () => rowFor('Review').click())
  await settle()
  expect(document.getElementById('team-start-reason')?.textContent).toBe('First refusal. (and 2 more above)')
  expect(button('Start Team').disabled).toBe(true)
})

// #2316: the dry run asks once whether to treat an unreadable reviewer as independent;
// the answer goes with every later dry run of this door, and another shape asks again.
it('asks once whether to treat a reviewer as independent and starts only after the answer', async () => {
  const question = 'Does the agent on the reviewer step use a different company’s model from the agent on the fixer step here?'
  const store = new AppStore('ws://localhost:0/')
  const asked: (readonly string[] | undefined)[] = []
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review'), ENTRY('other', 'Other')], 'agent/list': () => [], 'flow/source': () => 'source',
    'authoring/start/preview': params => {
      const independent = (params as { independent?: readonly string[] }).independent
      asked.push(independent)
      return independent?.includes('reviewer')
        ? previewOf(emptyFlow('token'))
        : previewOf({ ...emptyFlow(null), problems: [{ level: 'error', at: 'roles.reviewer', text: question, confirm: { kind: 'independent', role: 'reviewer', id: 'reviewer' } }] })
    },
  })
  render(store)
  await settle()
  await act(async () => rowFor('Review').click())
  await settle()
  expect(document.body.textContent).toContain(question)
  // Both answers belong to the question named in the footer.
  expect(document.getElementById('team-start-reason')?.textContent).toBe('Answer “One question before it starts” first.')
  const refusal = [...document.querySelectorAll('[data-slot="alert"]')].find(one => one.textContent?.startsWith('One question before it starts'))!
  expect(refusal.contains(button('Yes'))).toBe(true)
  expect(refusal.contains(button('No'))).toBe(true)
  await act(async () => button('Yes').click())
  await settle()
  expect(asked.at(-1)).toEqual(['reviewer'])
  expect(document.body.textContent).not.toContain(question)
  expect(store.getSnapshot().frontDoor?.preview?.flow.token).toBe('token')
  await act(async () => button('Change').click())
  await act(async () => rowFor('Other').click())
  await settle()
  expect(asked.at(-1)).toEqual([])
  expect(document.body.textContent).toContain(question)
})

// UX round 12-15: the answered question stayed until the next check answered, and everything under it then moved up
// under the pointer. It leaves at once; Start waits for the check.
it('takes an answered question away at once and holds Start until the check that takes the answer is back', async () => {
  const question = 'Should the agent that reviews be a different kind from the agent that writes?'
  const store = new AppStore('ws://localhost:0/')
  let release!: () => void
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => 'source',
    'authoring/start/preview': params => (params as { independent?: readonly string[] }).independent?.includes('reviewer')
      ? new Promise(resolve => { release = () => resolve(previewOf(emptyFlow('token'))) })
      : previewOf({ ...emptyFlow(null), problems: [{ level: 'error', at: 'roles.reviewer', text: question, confirm: { kind: 'independent', role: 'reviewer', id: 'reviewer' } }] }),
  })
  render(store)
  await settle()
  await act(async () => rowFor('Review').click())
  await settle()
  expect(document.body.textContent).toContain(question)
  await act(async () => button('Yes').click())
  expect(document.body.textContent).not.toContain(question)
  expect(button('Start Team').disabled).toBe(true)
  expect(document.getElementById('team-start-reason')?.textContent).toBe('Checking the agents and inputs…')
  await act(async () => release())
  await settle()
  expect(button('Start Team').disabled).toBe(false)
})

// 2026-12-30: the answer is about two agents, so the desk keeps it and no later Team of theirs is asked.
it('keeps an answer about two agents on the desk, so the next New Team is not asked', async () => {
  const question = 'Does Claude use a different company’s model from Codex here?'
  let preferences: Record<string, unknown> = { independentAgents: { '["alpha","gamma"]': { different: false, setup: 'then' } } }
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => 'source',
    'app/state/get': () => preferences,
    'app/state/set': params => { preferences = { ...preferences, ...(params as { patch: Record<string, unknown> }).patch }; return preferences },
    'authoring/start/preview': () => (preferences['independentAgents'] as Record<string, unknown>)['["alpha","beta"]']
      ? previewOf(emptyFlow('token'))
      : previewOf({ ...emptyFlow(null), problems: [{ level: 'error', at: 'roles.reviewer', text: question, confirm: { kind: 'independent', role: 'reviewer', id: 'reviewer', pair: ['beta', 'alpha'], setup: 'now' } }] }),
  })
  render(store)
  await settle()
  await act(async () => rowFor('Review').click())
  await settle()
  expect(document.body.textContent).toContain(question)
  await act(async () => button('Yes').click())
  await settle()
  expect(preferences['independentAgents']).toEqual({ '["alpha","gamma"]': { different: false, setup: 'then' }, '["alpha","beta"]': { different: true, setup: 'now' } })
  expect(document.body.textContent).not.toContain(question)
  expect(button('Start Team').disabled).toBe(false)
})

// 2026-12-15: an edit that keeps both sides' agents kept bringing the question back and disabling Start.
it('keeps the answer through an edit that leaves the asked pair of agents as they were', async () => {
  const { TEAM_START_POLICIES } = await import('../preview/team-start-fixture')
  const policy = TEAM_START_POLICIES['fix-and-review']
  const question = 'Does the agent on the reviewer step run a model from a different company?'
  const store = new AppStore('ws://localhost:0/')
  const asked: (readonly string[] | undefined)[] = []
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('fix-and-review', 'Write and review')], 'agent/list': () => [], 'flow/source': () => JSON.stringify(policy),
    'authoring/shape/render': params => ({ source: JSON.stringify((params as { policy: unknown }).policy), issues: [] }),
    'authoring/start/preview': params => {
      const input = params as { source: string; independent?: readonly string[] }
      asked.push(input.independent)
      const base = emptyFlow(input.independent?.includes('reviewer') ? 'token' : null)
      const flow = { ...base, compiled: { ...base.compiled, document: { format: 'agents' as const, flow: JSON.parse(input.source) } },
        problems: input.independent?.includes('reviewer') ? [] : [{ level: 'error' as const, at: 'roles.reviewer', text: question, confirm: { kind: 'independent' as const, role: 'reviewer', id: 'reviewer' } }] }
      return previewOf(flow, { source: input.source })
    },
  })
  render(store)
  await settle()
  await act(async () => rowFor('Write and review').click())
  await settle()
  expect(document.body.textContent).toContain(question)
  await act(async () => button('Yes').click())
  await settle()
  expect(document.body.textContent).not.toContain(question)
  // An edit on the same agents — here the review rounds — keeps the answer.
  await act(async () => button('Details').click())
  const before = asked.length
  await act(async () => [...document.body.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent === '2')!.click())
  await settle()
  await settle()
  expect(asked.length).toBeGreaterThan(before)
  expect(asked.at(-1)).toEqual(['reviewer'])
  expect(document.body.textContent).not.toContain(question)
  expect(store.getSnapshot().frontDoor?.preview?.flow.token).toBe('token')
})

// The desk asks another question once what the yes was about changes (one agent on both steps, another model on one of
// them): the old yes goes along and no longer answers it, so the form asks.
it('asks again when an edit makes the question another one, and the earlier yes does not hide it', async () => {
  const { TEAM_START_POLICIES } = await import('../preview/team-start-fixture')
  const policy = TEAM_START_POLICIES['fix-and-review']
  const question = 'Does the agent that reviews use a different company’s model from the agent that writes here?'
  const store = new AppStore('ws://localhost:0/')
  let id = 'reviewer[0]:one'
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('fix-and-review', 'Write and review')], 'agent/list': () => [], 'flow/source': () => JSON.stringify(policy),
    'authoring/shape/render': params => ({ source: JSON.stringify((params as { policy: unknown }).policy), issues: [] }),
    'authoring/start/preview': params => {
      const input = params as { source: string; independent?: readonly string[] }
      const said = input.independent?.includes(id)
      const base = emptyFlow(said ? 'token' : null)
      return previewOf({ ...base, compiled: { ...base.compiled, document: { format: 'agents' as const, flow: JSON.parse(input.source) } },
        problems: said ? [] : [{ level: 'error' as const, at: 'roles.reviewer', text: question, confirm: { kind: 'independent' as const, role: 'reviewer', id } }] }, { source: input.source })
    },
  })
  render(store)
  await settle()
  await act(async () => rowFor('Write and review').click())
  await settle()
  await act(async () => button('Yes').click())
  await settle()
  expect(document.body.textContent).not.toContain(question)
  id = 'reviewer[0]:two'
  await act(async () => button('Details').click())
  await act(async () => [...document.body.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent === '2')!.click())
  await settle()
  await settle()
  expect(document.body.textContent).toContain(question)
  expect(button('Start Team').disabled).toBe(true)
  await act(async () => button('Yes').click())
  await settle()
  expect(document.body.textContent).not.toContain(question)
  expect(store.getSnapshot().frontDoor?.preview?.flow.token).toBe('token')
})

// Yes, then the dialog closed while the answer was on its way: its check came back into the next New Team and put the
// first one's plan under it.
it('a New Team closed while an answer is being saved leaves the next one alone', async () => {
  const store = new AppStore('ws://localhost:0/')
  let save!: () => void
  const asked: string[] = []
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review'), ENTRY('other', 'Other')], 'agent/list': () => [],
    'flow/source': params => (params as { flow?: string; id?: string }).flow ?? (params as { id?: string }).id ?? 'source',
    'app/state/get': () => ({}),
    'app/state/set': () => new Promise(resolve => { save = () => resolve({}) }),
    'authoring/start/preview': params => {
      const { source } = params as { source: string }
      asked.push(source)
      return previewOf(source === 'other' ? emptyFlow('other-token') : { ...emptyFlow(null), problems: [{ level: 'error', at: 'roles.reviewer', text: 'Does Claude use it?',
        confirm: { kind: 'independent', role: 'reviewer', id: 'reviewer[0]:one', pair: ['beta', 'alpha'], setup: 'now' } }] }, { source })
    },
  })
  render(store)
  await settle()
  await act(async () => rowFor('Review').click())
  await settle()
  await act(async () => button('Yes').click())
  act(() => root.render(null))
  render(store)
  await settle()
  await act(async () => rowFor('Other').click())
  await settle()
  const plan = store.getSnapshot().frontDoor?.preview
  expect(plan?.flow.token).toBe('other-token')
  const before = asked.length
  await act(async () => save())
  await settle()
  expect(asked).toHaveLength(before)
  expect(store.getSnapshot().frontDoor?.preview).toBe(plan)
})

// The same save landing after another Flow was chosen in this very form: that Flow's own reading goes on undisturbed.
it('an answer saved while another Flow is being read does not stop that reading', async () => {
  const store = new AppStore('ws://localhost:0/')
  let save!: () => void, read!: () => void
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review'), ENTRY('other', 'Other')], 'agent/list': () => [],
    'flow/source': params => JSON.stringify(params).includes('other') ? new Promise(resolve => { read = () => resolve('other') }) : 'review',
    'app/state/get': () => ({}),
    'app/state/set': () => new Promise(resolve => { save = () => resolve({}) }),
    'authoring/start/preview': params => previewOf((params as { source: string }).source === 'other' ? emptyFlow('other-token') : { ...emptyFlow(null), problems: [{ level: 'error', at: 'roles.reviewer', text: 'Does Claude use it?',
      confirm: { kind: 'independent', role: 'reviewer', id: 'reviewer[0]:one', pair: ['beta', 'alpha'], setup: 'now' } }] }, { source: (params as { source: string }).source }),
  })
  render(store)
  await settle()
  await act(async () => rowFor('Review').click())
  await settle()
  await act(async () => button('Yes').click())
  await act(async () => button('Change').click())
  await act(async () => rowFor('Other').click())
  await act(async () => save())
  await settle()
  await act(async () => read())
  await settle()
  expect(store.getSnapshot().frontDoor?.preview?.flow.token).toBe('other-token')
})

it('reports a selected Flow as reading until delayed source resolves to its actual graph', async () => {
  const { TEAM_START_POLICIES } = await import('../preview/team-start-fixture')
  const policy = TEAM_START_POLICIES.investigation
  const store = new AppStore('ws://localhost:0/')
  let release!: (source: string) => void
  const pending = new Promise<string>(resolve => { release = resolve })
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('investigation', 'Investigation')], 'agent/list': () => [], 'flow/source': () => pending,
    'authoring/start/preview': params => {
      const input = params as { source: string; vars: Record<string, string> }
      const base = emptyFlow('token')
      return previewOf({ ...base, compiled: { ...base.compiled, document: { format: 'agents', flow: JSON.parse(input.source) } } }, { source: input.source, vars: input.vars })
    },
  })
  render(store)
  await settle()
  await act(async () => rowFor('Investigation').click())
  const selected = document.querySelector('[data-slot="selected-flow"]')!
  expect(selected.getAttribute('aria-busy')).toBe('true')
  expect(selected.textContent).toContain('Reading Flow…')
  expect(selected.textContent).not.toContain('Graph unavailable')
  await act(async () => release(JSON.stringify(policy)))
  expect(selected.getAttribute('aria-busy')).not.toBe('true')
  expect(document.querySelectorAll('[data-slot="flow-graph"] [data-step]')).toHaveLength(policy.roles.length)
  expect(selected.querySelector('[data-slot="flow-mini-graph"]')).toBeNull()
  expect(selected.textContent).not.toContain('Reading Flow…')
})

it.each(['dialog', 'task'])('repairs deferred picker focus loss without taking focus from %s', async target => {
  const frames = new Map<number, FrameRequestCallback>()
  let serial = 0
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.set(++serial, callback); return serial })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id) })
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, { 'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => 'source', 'authoring/start/preview': () => previewOf(emptyFlow('token')) })
  render(store)
  await settle()
  await act(async () => { const card = rowFor('Review'); card.focus(); card.click() })
  const destination = target === 'dialog' ? document.querySelector<HTMLElement>('[role="dialog"]')! : document.querySelector<HTMLTextAreaElement>('textarea')!
  act(() => destination.focus())
  // The dialog's focus manager restores its fallback after the selected picker
  // unmounts. Check the next frame, with a user move still taking precedence.
  await act(async () => { for (const callback of [...frames.values()]) callback(0); frames.clear() })
  expect(document.activeElement).toBe(target === 'dialog' ? button('Change') : destination)
})

it('keeps optional completion and dry-run controls folded without adding another page', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, { 'flow/catalog': () => [], 'agent/list': () => [] })
  vi.spyOn(store, 'loadAgents').mockResolvedValue(undefined)
  render(store)
  await settle()
  await act(async () => rowFor('Just a Team').click())
  const disclosure = button('Completion and dry run')
  const details = document.getElementById(disclosure.getAttribute('aria-controls')!)!
  expect(disclosure.getAttribute('aria-expanded')).toBe('false')
  // What the fold holds is said on hover, with no second line (blind test round 23).
  expect(disclosure.getAttribute('title')).toBe('Say when the Team is done, and check the agents and inputs before anything starts.')
  expect(details.hidden).toBe(true)
  expect(details.querySelector('[aria-label="Done when · optional"]')).not.toBeNull()
  expect(button('Dry run').closest('[data-slot="dialog-footer"]')).toBeNull()
  await act(async () => disclosure.click())
  expect(details.hidden).toBe(false)
  expect(disclosure.getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
})

it.each([
  // Alpha has not started, so whether it can be held is not known yet.
  ['with an agent to choose', ['alpha', 'delta'], 'Choose another agent for Reviews.'],
  ['with only one agent added', ['delta'], 'No agent you have can take Reviews yet. Add one that can in Settings › Runtimes.'],
  ['with one that only has to be installed', ['epsilon', 'gamma'], 'No agent you have can take Reviews yet. Install Epsilon in Settings › Runtimes.'],
  ['with several, none of which can be held to it', ['delta', 'gamma'], 'No agent you have can take Reviews yet. Add one that can in Settings › Runtimes.'],
])('says a seat no agent can take once, at that seat: not again above the roles, and the footer names the seat, %s', async (_name, added, footer) => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { runtimes: added.map(id => ({ id, presentation: { name: id.replace(/^./, first => first.toUpperCase()) }, capabilities: {}, ...(id === 'gamma' ? { ceilings: { read: { settings: [], how: 'A fixture.' } } } : {}) })) })
  const refusal = 'No seat could be opened for “reviewer”.\nDelta: Delta cannot write here, because HarnessDesk cannot keep its changes inside this project. Choose another agent, or add one.'
  const base = emptyFlow('token')
  const document = { ...base.compiled.document, flow: { ...base.compiled.document.flow, roles: [{ id: 'reviewer', kind: 'agent', uses: [], seats: [], isolate: false, grant: 'edit', independentOf: [] }] } } as FlowPreview['compiled']['document']
  const flow: FlowPreview = { ...base, compiled: { ...base.compiled, document },
    seats: [{ role: 'reviewer', index: 0, agent: 'reviewer', isolate: false, reviews: true, plan: { id: 'reviewer', from: 'prefer', winner: null, blocked: null, ceiling: null,
      candidates: added.includes('epsilon')
        ? [{ seat: { runtime: 'epsilon' }, label: 'Epsilon', runtimeName: 'Epsilon', state: 'passed', reason: { kind: 'notInstalled', added: true }, fix: { kind: 'install', runtime: 'epsilon' } }]
        : [{ seat: { runtime: 'delta' }, label: 'Delta', runtimeName: 'Delta', state: 'passed', reason: { kind: 'unheld', level: 'edit', detail: null, required: true }, fix: null }] } as never }],
    problems: [{ level: 'error', at: 'roles.reviewer.seat[0]', text: refusal, availability: true }] }
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [],
    'flow/source': () => JSON.stringify(flow.compiled.document.flow),
    'authoring/start/preview': () => previewOf(flow),
  })
  render(store)
  await settle()
  await act(async () => rowFor('Review').click())
  await settle()
  expect([...globalThis.document.querySelectorAll('[data-slot="alert"]')].some(el => el.textContent?.includes('This will not run yet'))).toBe(false)
  expect(globalThis.document.getElementById('team-start-reason')?.textContent).toBe(footer)
  // The seat's own row says why.
  expect(globalThis.document.querySelector('[data-slot="fieldset"]')?.textContent).toContain(added.includes('epsilon') ? 'Epsilon is not installed on this Mac' : 'Delta can’t write here, because HarnessDesk can’t keep its changes inside this project.')
  expect(button('Start Team').disabled).toBe(true)
})

it('keeps one pricing notice and warning when the optional dry run is opened', async () => {
  const store = new AppStore('ws://localhost:0/')
  const warning = 'Confirm the selected provider before starting.'
  const flow: FlowPreview = { ...emptyFlow('token'), seats: [{ role: 'reviewer', index: 0, agent: 'reviewer', isolate: false, reviews: true, plan: { id: 'reviewer', from: 'prefer', winner: null, blocked: null, ceiling: null, candidates: [] } }], problems: [{ level: 'warning', at: 'roles.reviewer', text: warning }] }
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [],
    'flow/source': () => JSON.stringify(flow.compiled.document.flow),
    'authoring/start/preview': () => previewOf(flow),
  })
  render(store)
  await settle()
  await act(async () => rowFor('Review').click())
  const notices = () => {
    const pricing = [...document.querySelectorAll('[data-slot="note"]')].filter(el => el.textContent?.includes('On usage-based pricing'))
    const warnings = [...document.querySelectorAll('[data-slot="alert"]')].filter(el => el.textContent?.includes(warning))
    expect(pricing).toHaveLength(1)
    expect(warnings).toHaveLength(1)
    for (const el of [...pricing, ...warnings]) expect(el.closest('[hidden]')).toBeNull()
  }
  notices()
  await act(async () => button('Completion and dry run').click())
  await act(async () => button('Dry run').click())
  expect(document.querySelector('section[aria-label="Dry run"]')).not.toBeNull()
  notices()
})

it.each(['render', 'preview'])('focuses Change after a comparison’s initial %s settles without interrupting another control', async phase => {
  const { TEAM_START_POLICIES } = await import('../preview/team-start-fixture')
  for (const editing of ['none', 'task', 'completion', 'disclosure']) {
    const store = new AppStore('ws://localhost:0/')
    const policy = TEAM_START_POLICIES.comparison
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    let previews = 0
    requestSpy(store, {
      'flow/catalog': () => [ENTRY('comparison', 'Side by side')], 'agent/list': () => [], 'flow/source': () => JSON.stringify(policy),
      'authoring/shape/render': async params => {
        if (phase === 'render') await pending
        return { source: JSON.stringify((params as { policy: unknown }).policy), issues: [] }
      },
      'authoring/start/preview': async params => {
        if (++previews > 1 && phase === 'preview') await pending
        const input = params as { source: string; vars: Record<string, string> }
        const base = emptyFlow('token')
        return previewOf({ ...base, compiled: { ...base.compiled, document: { format: 'agents', flow: JSON.parse(input.source) } } }, { source: input.source, vars: input.vars })
      },
    })
    render(store)
    await settle()
    await act(async () => { const card = rowFor('Side by side'); card.focus(); card.click() })
    // Native browsers drop focus when the initial defaults disable Change.
    // Model that lost focus explicitly: jsdom leaves disabled buttons focused.
    act(() => button('Change').blur())
    let retained: HTMLElement | null = null
    if (editing === 'task') retained = document.querySelector<HTMLTextAreaElement>('textarea')!
    if (editing === 'disclosure') retained = button('Completion and dry run')
    if (editing === 'completion') {
      act(() => button('Completion and dry run').click())
      const done = document.querySelector<HTMLInputElement>('[aria-label="Done when · optional"]')!
      act(() => {
        done.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(done, 'A reviewed result')
        done.dispatchEvent(new Event('input', { bubbles: true }))
      })
      retained = done
    }
    if (retained) act(() => retained!.focus())
    await act(async () => release())
    expect(button('Change').disabled).toBe(false)
    expect(document.activeElement).toBe(retained ?? button('Change'))
    if (editing === 'completion') expect((retained as HTMLInputElement).value).toBe('A reviewed result')
    act(() => root.render(<div />))
    await settle()
  }
})

it('keeps the task, Flow picker and plain Team controls in one New Team dialog', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, { 'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [] })
  vi.spyOn(store, 'loadAgents').mockResolvedValue(undefined)
  render(store)
  await settle()
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.getAttribute('aria-label')).toBe('New Team')
  expect(dialog.querySelector('textarea[aria-label="What should they do?"]')).not.toBeNull()
  act(() => rowFor('Just a Team').click())
  await settle()
  expect(document.querySelector('[role="dialog"]')).toBe(dialog)
  expect(dialog.getAttribute('aria-label')).toBe('New Team')
  expect(rowFor('Review')).toBeDefined()
  expect(button('Dry run')).toBeDefined()
  expect(button('Start Team').disabled).toBe(true)
})

it.each(['plain', 'flow'])('keeps the %s Team draft editable while its parent blocks starting', async kind => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, { 'flow/catalog': () => [], 'agent/list': () => [], 'worktree/list': () => [], 'authoring/start/preview': () => previewOf(emptyFlow('ready'), { source: 'source' }), 'authoring/shape/render': () => ({ source: 'source', issues: [] }) })
  vi.spyOn(store, 'loadAgents').mockResolvedValue(undefined)
  const plainStart = vi.spyOn(store, 'startTeam'), flowStart = vi.spyOn(store, 'startFlowGoal')
  const context = { kind: 'project' as const, root: '/repo' }
  const show = async (startBlocked: string | null) => act(async () => root.render(<StoreProvider store={store}>
    <FrontDoor context={context} initialPlain={kind === 'plain'} initialSource={kind === 'flow' ? 'source' : undefined} initialTask="Keep this task" startBlocked={startBlocked} onClose={() => {}} onStarted={() => {}} />
  </StoreProvider>))
  await show(null)
  await settle()
  expect(button('Start Team').disabled).toBe(false)
  const task = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="What should they do?"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(task, 'Keep my edited draft')
    task.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await show('Reading project Flows…')
  expect(button('Start Team').disabled).toBe(true)
  expect(document.getElementById('team-start-reason')?.textContent).toBe('Reading project Flows…')
  expect(task.disabled).toBe(false)
  await act(async () => button('Start Team').click())
  expect(plainStart).not.toHaveBeenCalled()
  expect(flowStart).not.toHaveBeenCalled()
  await show('This project folder is unavailable. Return to Flows and try again.')
  expect(button('Start Team').disabled).toBe(true)
  await show(null)
  expect(document.querySelector('textarea[aria-label="What should they do?"]')).toBe(task)
  expect(task.value).toBe('Keep my edited draft')
  expect(button('Start Team').disabled).toBe(false)
})

it('previews an unsaved Flow source without re-reading its catalogue file', async () => {
  const store = new AppStore('ws://localhost:0/')
  const source = 'unsaved flow source'
  const preview = previewOf(emptyFlow('unsaved-token'), { source })
  const spy = requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [],
    'authoring/start/preview': () => preview, 'flow/start-goal': () => EXECUTION,
  })
  act(() => root.render(<StoreProvider store={store}><FrontDoor context={{ kind: 'project', root: '/repo' }} initial={{ id: 'review', origin: 'project' }} initialSource={source} onClose={() => {}} onStarted={() => {}} /></StoreProvider>))
  await settle()
  expect(spy.mock.calls.some(([method]) => method === 'flow/source')).toBe(false)
  expect(spy.mock.calls.find(([method]) => method === 'authoring/start/preview')?.[1]).toMatchObject({ source })
  expect(document.querySelector('[data-slot="selected-flow"]')).not.toBeNull()
  await act(async () => button('Start Team').click())
  expect(spy.mock.calls.find(([method]) => method === 'flow/start-goal')?.[1]).toMatchObject({ source, token: 'unsaved-token' })
})

it('brings a refused Flow start into view and focuses its existing alert', async () => {
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})
  const store = new AppStore('ws://localhost:0/')
  const source = 'version: 2\nname: Review\n'
  requestSpy(store, {
    'flow/catalog': () => [], 'agent/list': () => [],
    'authoring/start/preview': () => previewOf(emptyFlow('token'), { source }),
    'flow/start-goal': () => { throw new Error('The reviewer is no longer available.') },
  })
  act(() => root.render(<StoreProvider store={store}><FrontDoor context={{ kind: 'project', root: '/repo' }} initialSource={source} onClose={() => {}} onStarted={() => {}} /></StoreProvider>))
  await settle()
  await act(async () => button('Start Team').click())
  const failure = document.querySelector('[role="alert"]')!
  expect(failure.textContent).toContain('The reviewer is no longer available.')
  expect(document.activeElement?.contains(failure)).toBe(true)
  expect(scroll.mock.contexts).toContain(document.activeElement)
  expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
  expect(button('Start Team').disabled).toBe(false)
  scroll.mockRestore()
})

it('reissues the initial source in StrictMode and ignores the retired preview before starting', async () => {
  const store = new AppStore('ws://localhost:0/')
  const source = JSON.stringify(emptyFlow('fresh-token').compiled.document.flow)
  let finishRetired!: (value: FrontDoorPreview) => void
  let previews = 0
  const spy = requestSpy(store, {
    'flow/catalog': () => [], 'agent/list': () => [],
    'authoring/start/preview': () => ++previews === 1
      ? new Promise<FrontDoorPreview>(resolve => { finishRetired = resolve })
      : previewOf(emptyFlow('fresh-token'), { source }),
    'flow/start-goal': () => EXECUTION,
  })
  const onStarted = vi.fn()
  act(() => root.render(<StrictMode><StoreProvider store={store}><FrontDoor context={{ kind: 'project', root: '/repo' }} initialSource={source} onClose={() => {}} onStarted={onStarted} /></StoreProvider></StrictMode>))
  await settle()
  expect(previews).toBe(2)
  expect(document.querySelector('[data-slot="selected-flow"]')?.textContent).toContain('Review')
  expect(button('Start Team').disabled).toBe(false)
  await act(async () => finishRetired(previewOf(emptyFlow('retired-token'), { source: 'retired source' })))
  expect(store.getSnapshot().frontDoor?.preview?.flow.token).toBe('fresh-token')
  await act(async () => button('Start Team').click())
  expect(spy.mock.calls.find(([method]) => method === 'flow/start-goal')?.[1]).toMatchObject({ source, token: 'fresh-token' })
  expect(onStarted).toHaveBeenCalledExactlyOnceWith(EXECUTION)
  expect(store.getSnapshot().teamFrameRequests[EXECUTION.goal]).toBeUndefined()
})

it('starts a legal just-a-team Flow from its source even when the plain prefill is also present', async () => {
  const source = JSON.stringify({ ...emptyFlow('token').compiled.document.flow, name: 'Custom pipeline' })
  const store = new AppStore('ws://localhost:0/')
  const spy = requestSpy(store, {
    'flow/catalog': () => [ENTRY('just-a-team', 'Custom pipeline')], 'agent/list': () => [],
    'authoring/start/preview': params => {
      const input = params as { source: string; vars: Record<string, string> }
      const base = emptyFlow('custom-token')
      return previewOf({ ...base, compiled: { ...base.compiled, document: { format: 'agents', flow: JSON.parse(input.source) } } }, { source: input.source, vars: input.vars })
    }, 'flow/start-goal': () => EXECUTION,
  })
  vi.spyOn(store, 'loadAgents').mockResolvedValue(undefined)
  act(() => root.render(<StoreProvider store={store}><FrontDoor context={{ kind: 'project', root: '/repo' }} initialPlain initial={{ id: 'just-a-team', origin: 'project' }} initialSource={source} onClose={() => {}} onStarted={() => {}} /></StoreProvider>))
  await settle()
  expect(store.getSnapshot().frontDoor?.preview?.source).toBe(source)
  await act(async () => button('Start Team').click())
  expect(spy.mock.calls.find(([method]) => method === 'flow/start-goal')?.[1]).toMatchObject({ source, token: 'custom-token' })
  expect(spy.mock.calls.some(([method]) => method === 'goal/create')).toBe(false)
})

it('keeps an unsaved draft separate from a legal __draft Flow file', async () => {
  const unsaved = JSON.stringify({ ...emptyFlow('token').compiled.document.flow, name: 'Unsaved work' })
  const saved = JSON.stringify({ ...emptyFlow('token').compiled.document.flow, name: 'Saved draft' })
  const store = new AppStore('ws://localhost:0/')
  const spy = requestSpy(store, {
    'flow/catalog': () => [ENTRY('__draft', 'Saved draft')], 'agent/list': () => [], 'flow/source': () => saved,
    'authoring/start/preview': params => {
      const input = params as { source: string; vars: Record<string, string> }
      const base = emptyFlow('token')
      return previewOf({ ...base, compiled: { ...base.compiled, document: { format: 'agents', flow: JSON.parse(input.source) } } }, { source: input.source, vars: input.vars })
    },
  })
  act(() => root.render(<StoreProvider store={store}><FrontDoor context={{ kind: 'project', root: '/repo' }} initialSource={unsaved} onClose={() => {}} onStarted={() => {}} /></StoreProvider>))
  await settle()
  await act(async () => rowFor('Saved draft').click())
  expect(spy.mock.calls.find(([method]) => method === 'flow/source')?.[1]).toMatchObject({ id: '__draft', origin: 'project' })
  expect(store.getSnapshot().frontDoor?.preview?.source).toBe(saved)
})

it('keeps the unsaved policy intact instead of applying first-use comparison defaults', async () => {
  const { TEAM_START_POLICIES } = await import('../preview/team-start-fixture')
  const policy = TEAM_START_POLICIES.comparison
  const source = JSON.stringify(policy)
  const store = new AppStore('ws://localhost:0/')
  const spy = requestSpy(store, {
    'flow/catalog': () => [ENTRY('comparison', 'Side by side')], 'agent/list': () => [],
    'authoring/start/preview': params => {
      const input = params as { source: string; vars: Record<string, string> }
      const base = emptyFlow('current-token')
      return previewOf({ ...base, compiled: { ...base.compiled, document: { format: 'agents', flow: JSON.parse(input.source) } } }, { source: input.source, vars: input.vars })
    },
    'authoring/shape/render': params => ({ source: JSON.stringify((params as { policy: unknown }).policy), issues: [] }),
  })
  act(() => root.render(<StoreProvider store={store}><FrontDoor context={{ kind: 'project', root: '/repo' }} initial={{ id: 'comparison' }} initialSource={source} onClose={() => {}} onStarted={() => {}} /></StoreProvider>))
  await settle()
  expect(spy.mock.calls.some(([method]) => method === 'authoring/shape/render')).toBe(false)
  expect(store.getSnapshot().frontDoor?.preview?.source).toBe(source)
})

it('keeps a literal seed intact when its unsaved Flow is selected again', async () => {
  const source = JSON.stringify(emptyFlow('token').compiled.document.flow)
  const store = new AppStore('ws://localhost:0/')
  const spy = requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [],
    'authoring/shape/render': params => ({ source: JSON.stringify((params as { policy: unknown }).policy), issues: [] }),
    'authoring/start/preview': params => {
      const input = params as { source: string; vars: Record<string, string> }
      const base = emptyFlow('token')
      return previewOf({ ...base, compiled: { ...base.compiled, document: { format: 'agents', flow: JSON.parse(input.source) } } }, { source: input.source, vars: input.vars })
    },
  })
  act(() => root.render(<StoreProvider store={store}><FrontDoor context={{ kind: 'project', root: '/repo' }} initial={{ id: 'review' }} initialSource={source} onClose={() => {}} onStarted={() => {}} /></StoreProvider>))
  await settle()
  await act(async () => rowFor('Review').click())
  expect(spy.mock.calls.some(([method]) => method === 'authoring/shape/render')).toBe(false)
  expect(store.getSnapshot().frontDoor?.preview?.source).toBe(source)
})

it('binds a task entered before choosing a Flow to its literal seed', async () => {
  const policy = emptyFlow('token').compiled.document.flow
  const store = new AppStore('ws://localhost:0/')
  const spy = requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => JSON.stringify(policy),
    'authoring/shape/render': params => ({ source: JSON.stringify((params as { policy: unknown }).policy), issues: [] }),
    'authoring/start/preview': params => {
      const input = params as { source: string; vars: Record<string, string> }
      const base = emptyFlow('token')
      return previewOf({ ...base, compiled: { ...base.compiled, document: { format: 'agents', flow: JSON.parse(input.source) } } }, { source: input.source, vars: input.vars })
    }, 'flow/start-goal': () => EXECUTION,
  })
  render(store)
  await settle()
  const task = document.querySelector<HTMLTextAreaElement>('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(task, 'Fix the cart')
    task.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => rowFor('Review').click())
  await act(async () => button('Start Team').click())
  const started = spy.mock.calls.find(([method]) => method === 'flow/start-goal')?.[1] as { source: string }
  expect(JSON.parse(started.source).seed.title).toBe('Fix the cart')
})

it('retires a pending brief file read when another Flow is selected', async () => {
  const base = emptyFlow('token')
  const policy = base.compiled.document.flow
  const withBrief = { ...policy, name: 'With brief', inputs: [{ id: 'task', label: 'Task', default: 'Fix the cart' }, { id: 'brief', label: 'Brief' }] }
  const withoutBrief = { ...policy, name: 'Without brief', inputs: [{ id: 'task', label: 'Task', default: 'Fix the cart' }] }
  const store = new AppStore('ws://localhost:0/')
  const spy = requestSpy(store, {
    'flow/catalog': () => [ENTRY('with', 'With brief'), ENTRY('without', 'Without brief')], 'agent/list': () => [],
    'flow/source': params => JSON.stringify((params as { id: string }).id === 'with' ? withBrief : withoutBrief),
    'authoring/start/preview': params => {
      const input = params as { source: string; vars: Record<string, string> }
      const flow = JSON.parse(input.source)
      return previewOf({ ...base, token: flow.name, compiled: { ...base.compiled, document: { format: 'agents', flow } } }, { source: input.source, vars: input.vars })
    }, 'flow/start-goal': () => EXECUTION,
  })
  render(store)
  await settle()
  await act(async () => rowFor('With brief').click())
  act(() => button('Details').click())
  let finishFile!: (value: string) => void
  const file = new File(['Late brief'], 'brief.txt', { type: 'text/plain' })
  Object.defineProperty(file, 'text', { value: () => new Promise<string>(resolve => { finishFile = resolve }) })
  const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!
  await act(async () => {
    Object.defineProperty(picker, 'files', { configurable: true, value: [file] })
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(button('Start Team').disabled).toBe(true)
  await act(async () => rowFor('Without brief').click())
  expect(button('Start Team').disabled).toBe(false)
  await act(async () => finishFile('Late brief'))
  await act(async () => button('Start Team').click())
  expect(spy.mock.calls.find(([method]) => method === 'flow/start-goal')?.[1]).toMatchObject({ token: 'Without brief', vars: { task: 'Fix the cart' } })
})

it.each(['render', 'preview'])('keeps a literal task editable during a pending %s and starts only its latest text', async phase => {
  const base = emptyFlow('token')
  const policy = base.compiled.document.flow
  const store = new AppStore('ws://localhost:0/')
  const releases: (() => void)[] = []
  const hold = () => new Promise<void>(resolve => { releases.push(resolve) })
  const spy = requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => JSON.stringify(policy),
    'authoring/shape/render': async params => {
      if (phase === 'render') await hold()
      return { source: JSON.stringify((params as { policy: unknown }).policy), issues: [] }
    },
    'authoring/start/preview': async params => {
      const input = params as { source: string; vars: Record<string, string> }
      const flow = JSON.parse(input.source)
      if (phase === 'preview' && flow.seed.title !== 'Go') await hold()
      return previewOf({ ...base, token: flow.seed.title, compiled: { ...base.compiled, document: { format: 'agents', flow } } }, { source: input.source, vars: input.vars })
    }, 'flow/start-goal': () => EXECUTION,
  })
  render(store)
  await settle()
  await act(async () => rowFor('Review').click())
  const task = document.querySelector<HTMLTextAreaElement>('textarea')!
  act(() => task.focus())
  const type = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(task, value)
    task.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await type('A')
  expect(task.disabled).toBe(false)
  expect(document.activeElement).toBe(task)
  expect(button('Start Team').disabled).toBe(true)
  await type('AB')
  expect(task.value).toBe('AB')
  expect(releases).toHaveLength(2)
  expect(button('Start Team').disabled).toBe(true)
  await act(async () => releases[1]!())
  expect(button('Start Team').disabled).toBe(false)
  await act(async () => releases[0]!())
  expect(task.value).toBe('AB')
  await act(async () => button('Start Team').click())
  const started = spy.mock.calls.find(([method]) => method === 'flow/start-goal')?.[1] as { source: string; token: string }
  expect(JSON.parse(started.source).seed.title).toBe('AB')
  expect(started.token).toBe('AB')
})

it('keeps other input defaults when typing while the initial literal task is rendered', async () => {
  const base = emptyFlow('token')
  const policy = { ...base.compiled.document.flow, inputs: [{ id: 'brief', label: 'Brief', default: 'Existing context' }] }
  const store = new AppStore('ws://localhost:0/')
  const releases: (() => void)[] = []
  const spy = requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => JSON.stringify(policy),
    'authoring/shape/render': async params => {
      await new Promise<void>(resolve => { releases.push(resolve) })
      return { source: JSON.stringify((params as { policy: unknown }).policy), issues: [] }
    },
    'authoring/start/preview': params => {
      const input = params as { source: string; vars: Record<string, string> }
      return previewOf({ ...base, compiled: { ...base.compiled, document: { format: 'agents', flow: JSON.parse(input.source) } } }, { source: input.source, vars: input.vars })
    }, 'flow/start-goal': () => EXECUTION,
  })
  render(store, { kind: 'project', root: '/repo' }, { id: 'review' }, 'A')
  await settle()
  const task = document.querySelector<HTMLTextAreaElement>('textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(task, 'AB')
    task.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(releases).toHaveLength(2)
  await act(async () => releases[1]!())
  await act(async () => releases[0]!())
  await act(async () => button('Start Team').click())
  expect(spy.mock.calls.find(([method]) => method === 'flow/start-goal')?.[1]).toMatchObject({ vars: { brief: 'Existing context' } })
})

it('focuses search, filters by summary, and picks with the keyboard', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review', { summary: 'Security specialists.' }), ENTRY('other', 'Other')],
    'agent/list': () => [], 'flow/source': () => 'source',
    'authoring/start/preview': () => previewOf(emptyFlow('token')),
  })
  render(store)
  await settle()
  const search = document.querySelector<HTMLInputElement>('[aria-label="Search Flows"]')!
  expect(search).not.toBeNull()
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'security')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(document.body.textContent).toContain('Review')
  expect(document.body.textContent).not.toContain('Other')
  act(() => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  act(() => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  await settle()
  expect(document.body.textContent).toContain('Done when · optional')
})

it('Enter opens the focused Flow card', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review'), ENTRY('other', 'Other')],
    'agent/list': () => [],
    'flow/source': () => 'source',
    'authoring/start/preview': () => previewOf(emptyFlow('token')),
  })
  render(store)
  await settle()

  const first = rowFor('Other')
  act(() => first.focus())
  act(() => first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  expect(document.activeElement).toBe(rowFor('Review'))

  act(() => rowFor('Review').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  await settle()
  expect(document.body.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('New Team')
  expect(document.querySelector('[data-slot="selected-flow"]')?.textContent).toContain('Review')
})

it('gives the shape search its search glyph and a plain Search placeholder', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => 'source',
  })
  render(store)
  await settle()

  const search = document.querySelector<HTMLElement>('[data-slot="search"]')
  expect(search?.querySelector('svg')).not.toBeNull()
  expect(search?.querySelector<HTMLInputElement>('input[type="search"]')?.placeholder).toBe('Search Flows…')
})

it('uses each Flow policy for its shared mini graph', async () => {
  const { TEAM_START_POLICIES } = await import('../preview/team-start-fixture')
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('fan-out', 'Fan-out review', { policy: TEAM_START_POLICIES['fan-out'] }), ENTRY('staged-relay', 'Staged relay', { policy: TEAM_START_POLICIES['staged-relay'] })],
    'agent/list': () => [],
  })
  render(store)
  await settle()
  expect(rowFor('Fan-out review').querySelector('[data-slot="flow-mini-graph"]')).not.toBeNull()
  expect(rowFor('Staged relay').querySelector('[data-slot="flow-mini-graph"]')).not.toBeNull()
  expect(rowFor('Fan-out review').querySelector('svg')?.outerHTML).not.toBe(rowFor('Staged relay').querySelector('svg')?.outerHTML)
})

it('Reselecting a Flow keeps the task and Done when is the sentence sent to start', async () => {
  const store = new AppStore('ws://localhost:0/')
  const base = emptyFlow('token')
  const flow: FlowPreview = { ...base, compiled: { ...base.compiled, document: { format: 'agents', flow: {
    ...(base.compiled.document.format === 'agents' ? base.compiled.document.flow : neverFlow()),
    inputs: [{ id: 'task', label: 'Task' }],
  } } } }
  const spy = requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => 'source',
    'authoring/start/preview': params => previewOf(flow, { vars: (params as { vars: Record<string, string> }).vars }),
    'flow/start-goal': () => EXECUTION,
  })
  render(store)
  await settle()
  act(() => rowFor('Review').click())
  await settle()
  const task = document.querySelector<HTMLTextAreaElement>('[aria-label="What should they do?"]')!
  expect(task).not.toBeNull()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(task, 'Fix the cart')
    task.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => rowFor('Review').click())
  await settle()
  expect(document.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Fix the cart')
  const done = document.querySelector<HTMLInputElement>('[aria-label="Done when · optional"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(done, 'The cart test passes')
    done.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => button('Start Team').click())
  await settle()
  expect(spy.mock.calls.find(call => call[0] === 'flow/start-goal')?.[1]).toMatchObject({ sentence: 'The cart test passes', vars: { task: 'Fix the cart' } })
})

it('keeps what the person wrote when New Team closes without starting, and lets it go once a Team starts', async () => {
  const store = new AppStore('ws://localhost:0/')
  const base = emptyFlow('token')
  const flow: FlowPreview = { ...base, compiled: { ...base.compiled, document: { format: 'agents', flow: {
    ...(base.compiled.document.format === 'agents' ? base.compiled.document.flow : neverFlow()),
    inputs: [{ id: 'task', label: 'Task' }],
  } } } }
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => 'source',
    'authoring/start/preview': params => previewOf(flow, { vars: (params as { vars: Record<string, string> }).vars }),
    'flow/start-goal': () => EXECUTION,
  })
  const open = async () => { render(store); await settle(); act(() => rowFor('Review').click()); await settle() }
  const taskField = () => document.querySelector<HTMLTextAreaElement>('[aria-label="What should they do?"]')!
  await open()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(taskField(), 'Fix the cart')
    taskField().dispatchEvent(new Event('input', { bubbles: true }))
  })
  // Closed, by any of its ways out, and opened again: the task is as it was.
  act(() => root.render(<></>))
  await open()
  expect(taskField().value).toBe('Fix the cart')
  act(() => button('Start Team').click())
  await settle()
  // Started: the next New Team starts empty.
  act(() => root.render(<></>))
  await open()
  expect(taskField().value).not.toBe('Fix the cart')
})

const neverFlow = (): never => { throw new Error('expected current format') }

it.each([['comparison', 'Side by side', 'judge', 'to-judge'], ['mechanical-contest', 'Mechanical contest', 'referee', 'to-person'], ['fix-and-review', 'Write and review', 'reviewer', 'review-it']])('prefills %s’s project check, previews edits, and keeps an empty check after reselection', async (id, name, destination, route) => {
  const { TEAM_START_POLICIES } = await import('../preview/team-start-fixture')
  const review = id === 'fix-and-review'
  const original: import('@harnessdesk/protocol').FlowPolicy = id === 'mechanical-contest' ? CONTEST_START_POLICY : review ? TEAM_START_POLICIES['fix-and-review'] : TEAM_START_POLICIES.comparison
  const policy = review ? original : { ...original, inputs: [{ id: 'task', label: 'Task', default: 'Fix the cart' }], roles: original.roles.filter(role => role.kind !== 'check'), rules: [
    { id: route, on: 'competitor', then: { role: destination, title: 'Choose an attempt' } },
    ...original.rules.filter(rule => rule.on === 'judge'),
  ] }
  const store = new AppStore('ws://localhost:0/')
  const spy = requestSpy(store, {
    'flow/catalog': () => [ENTRY(id, name)], 'agent/list': () => [], 'flow/source': () => JSON.stringify(policy),
    'authoring/shape/render': params => ({ source: JSON.stringify((params as { policy: unknown }).policy), issues: [] }),
    'authoring/start/preview': params => {
      const input = params as { source: string; vars: Record<string, string> }
      const base = emptyFlow('token')
      return { ...previewOf({ ...base, compiled: { ...base.compiled, document: { format: 'agents', flow: JSON.parse(input.source) } } }, { source: input.source, vars: input.vars }), projectCheckCommand: 'pnpm test' }
    },
    'flow/start-goal': () => EXECUTION,
  })
  render(store)
  await settle()
  act(() => rowFor(name).click())
  await settle()
  const check = (): HTMLInputElement => {
    const label = [...document.querySelectorAll('label')].find(one => one.textContent?.includes(review ? 'Check the change with' : 'Check each attempt with'))
    expect(label).toBeDefined()
    return document.getElementById(label!.htmlFor) as HTMLInputElement
  }
  expect(check().value).toBe('pnpm test')
  if (id === 'comparison') {
    expect(document.body.textContent).toContain('JudgeOptional')
    const judge = document.querySelector<HTMLButtonElement>('button[aria-label="Configure Judge"]')!
    expect(judge.textContent).toContain('You')
    expect(store.getSnapshot().frontDoor!.preview!.flow.compiled.document.flow.roles.some(role => role.id === 'judge')).toBe(false)
  }
  const type = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(check(), value)
      check().dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  await type('node check.mjs')
  const edited = store.getSnapshot().frontDoor!.preview!.flow.compiled.document
  const editedPolicy = edited.format === 'agents' ? edited.flow : neverFlow()
  expect(editedPolicy.roles.find(role => role.id === 'verify')).toMatchObject({ check: { run: 'node check.mjs', onRequest: true } })
  if (review) {
    expect(editedPolicy.rules.find(rule => rule.on === 'writer')).toMatchObject({ then: { role: 'verify' } })
    expect(editedPolicy.rules.find(rule => rule.id === 'review-it')).toMatchObject({ on: 'verify', when: { every: ['pass'] } })
    expect(editedPolicy.rules.find(rule => rule.on === 'verify' && rule.then.role === 'writer')).toMatchObject({ when: { every: ['fail'] } })
    expect(editedPolicy.budget?.rounds).toBe(10)
    expect(editedPolicy.rules.find(rule => rule.id === 'hand-to-the-person')?.when?.evidence).toContainEqual({ check: 'verify' })
  }
  await type('')
  act(() => rowFor(name).click())
  await settle()
  expect(check().value).toBe('')
  if (review) {
    const task = document.querySelector<HTMLTextAreaElement>('[aria-label="What should they do?"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(task, 'Fix the cart')
      task.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
  }
  act(() => button('Start Team').click())
  await settle()
  const started = spy.mock.calls.find(call => call[0] === 'flow/start-goal')?.[1] as { source: string }
  expect(JSON.parse(started.source).roles.some((role: { kind: string }) => role.kind === 'check')).toBe(false)
  if (review) {
    expect(JSON.parse(started.source)).toEqual(original)
  } else {
    expect(JSON.parse(started.source).rules.find((rule: { then: { role: string } }) => rule.then.role === 'referee').on).toBe('competitor')
  }
})

it.each(['render', 'preview'])('holds Flow choices and Details inputs until a policy %s settles, then keeps the edit', async phase => {
  const { TEAM_START_POLICIES } = await import('../preview/team-start-fixture')
  const policy = { ...TEAM_START_POLICIES['fix-and-review'], inputs: [{ id: 'task', label: 'Task', default: 'Fix the cart' }, { id: 'ticket', label: 'Ticket', default: '42' }] }
  const store = new AppStore('ws://localhost:0/')
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  const spy = requestSpy(store, {
    'flow/catalog': () => [ENTRY('fix-and-review', 'Write and review')], 'agent/list': () => [], 'flow/source': () => JSON.stringify(policy),
    'authoring/shape/render': async params => {
      if (phase === 'render') await delayed
      return { source: JSON.stringify((params as { policy: unknown }).policy), issues: [] }
    },
    'authoring/start/preview': async params => {
      const input = params as { source: string; vars: Record<string, string> }
      const flow = JSON.parse(input.source) as typeof policy
      if (phase === 'preview' && flow.budget?.rounds === 5) await delayed
      const base = emptyFlow('token')
      return previewOf({ ...base, compiled: { ...base.compiled, document: { format: 'agents', flow } } }, { source: input.source, vars: input.vars })
    },
    'flow/start-goal': () => EXECUTION,
  })
  render(store)
  await settle()
  act(() => rowFor('Write and review').click())
  await settle()
  act(() => button('2').click())
  await settle()
  expect(button('Start Team').disabled).toBe(true)
  expect(button('Change').disabled).toBe(true)
  const task = document.querySelector<HTMLTextAreaElement>('textarea')!
  expect(task.disabled).toBe(false)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(task, 'Fix the updated cart')
    task.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(button('Start Team').disabled).toBe(true)
  const ticket = [...document.querySelectorAll<HTMLInputElement>('input')].find(one => one.value === '42')!
  expect(ticket.disabled).toBe(true)
  expect(document.querySelector('[aria-label="Search Flows"]')).toBeNull()
  await act(async () => release())
  expect(button('Change').disabled).toBe(false)
  expect(ticket.disabled).toBe(false)
  act(() => rowFor('Write and review').click())
  await settle()
  expect(button('2').getAttribute('role')).toBe('radio')
  expect(button('2').getAttribute('aria-checked')).toBe('true')
  act(() => button('Start Team').click())
  await settle()
  const started = spy.mock.calls.find(call => call[0] === 'flow/start-goal')?.[1] as { source: string; vars: Record<string, string> }
  expect(JSON.parse(started.source).budget.rounds).toBe(5)
  expect(started.vars.task).toBe('Fix the updated cart')
})

it('retires Start during a policy edit and ignores an older refused render', async () => {
  const store = new AppStore('ws://localhost:0/')
  const base = emptyFlow('old-token')
  const policy = { ...(base.compiled.document.format === 'agents' ? base.compiled.document.flow : neverFlow()),
    inputs: [{ id: 'task', label: 'Task', default: 'Fix the cart' }],
    roles: [{ id: 'verify', kind: 'check' as const, check: { run: 'pnpm test', timeout: 60, exits: { '0': 'pass' }, otherwise: 'fail' } }],
  }
  let refuse!: (value: { source: string; issues: { at: string; text: string; fix: null }[] }) => void
  const delayed = new Promise<{ source: string; issues: { at: string; text: string; fix: null }[] }>(resolve => { refuse = resolve })
  let renders = 0
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('check', 'Check')], 'agent/list': () => [], 'flow/source': () => JSON.stringify(policy),
    'authoring/start/preview': params => {
      const input = params as { source: string; vars: Record<string, string> }
      return previewOf({ ...base, token: 'new-token', compiled: { ...base.compiled, document: { format: 'agents', flow: JSON.parse(input.source) } } }, { vars: input.vars })
    },
    'authoring/shape/render': params => {
      if (++renders === 1) return delayed
      if (renders === 3) return { source: '', issues: [{ at: 'roles.verify', text: 'A command is required.', fix: null }] }
      return { source: JSON.stringify((params as { policy: unknown }).policy), issues: [] }
    },
  })
  render(store)
  await settle()
  act(() => rowFor('Check').click())
  await settle()
  expect(button('Start Team').disabled).toBe(false)
  const command = (): HTMLInputElement => { const label = [...document.querySelectorAll('label')].find(one => one.textContent === 'Check · Verify')!; return document.getElementById(label.htmlFor) as HTMLInputElement }
  const edit = (value: string): void => {
    const field = command()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  act(() => edit('pnpm slow'))
  expect(button('Start Team').disabled).toBe(true)
  expect(store.getSnapshot().frontDoor?.preview).toBeNull()
  act(() => edit('pnpm good'))
  await settle()
  expect(button('Start Team').disabled).toBe(false)
  await act(async () => refuse({ source: '', issues: [{ at: 'roles.verify', text: 'Old refusal', fix: null }] }))
  expect(document.body.textContent).not.toContain('Old refusal')
  expect(button('Start Team').disabled).toBe(false)
  act(() => edit(''))
  await settle()
  expect(button('Start Team').disabled).toBe(true)
  expect(document.body.textContent).toContain('A command is required.')
})

it('Just a Team starts through selected-project admission instead of generic Goal creation', async () => {
  const store = new AppStore('ws://localhost:0/')
  const team = { goal: { id: 'team-1', revision: 0 }, members: [], board: { id: 'team-1', members: [], intents: [] } } as unknown as import('@harnessdesk/protocol').GoalView
  const spy = requestSpy(store, { 'flow/catalog': () => [], 'agent/list': () => [], 'goal/create': () => team, 'goal/start': () => team })
  vi.spyOn(store, 'loadAgents').mockResolvedValue(undefined)
  vi.spyOn(store, 'teamAdd').mockResolvedValue({ id: 1 } as never)
  vi.spyOn(store, 'openGoal').mockImplementation(() => {})
  const { onClose } = render(store, { kind: 'project', root: '/selected-project' }, undefined, 'Inspect the cart')
  await settle()
  await act(async () => rowFor('Just a Team').click())
  await act(async () => button('Start Team').click())
  expect(spy.mock.calls.find(([method]) => method === 'goal/start')?.[1]).toEqual({ root: '/selected-project', sentence: 'Inspect the cart', checkout: 'shared' })
  expect(spy.mock.calls.some(([method]) => method === 'goal/create')).toBe(false)
  expect(onClose).toHaveBeenCalledOnce()
})

const teamAgent = (id: string, name: string, digest: string): AgentEntry => ({
  id, origin: 'project', path: `/repo/.harnessdesk/agents/${id}/AGENT.md`, digest, shadows: [], problems: [],
  definition: { id, name, ceiling: 'read', ceilingFrom: 'ceiling', answers: [], produces: [], skills: [], mcp: [], prefer: [], brief: 'Review the work.' },
})

const plainSeats = async (entries: AgentEntry[], root = '/repo') => {
  const store = new AppStore('ws://localhost:0/')
  const workspace = { path: '/repo', name: 'repo', lastOpenedAt: 1 }
  const windowAgent = teamAgent('elsewhere', 'Other project only', 'elsewhere')
  let roster = entries
  requestSpy(store, {
    'workspace/open': () => workspace, 'workspace/recent': () => [workspace], 'flow/catalog': () => [],
    'agent/list': input => (input as { project: string }).project === root ? roster : [windowAgent], 'agent/seat/dry': () => [],
  })
  await store.openWorkspace(workspace.path)
  await store.loadAgents()
  const start = vi.spyOn(store, 'startTeam').mockResolvedValue({ goal: { id: 'team' }, members: [] } as unknown as import('@harnessdesk/protocol').GoalView)
  const add = vi.spyOn(store, 'teamAdd').mockResolvedValue({ id: 1 } as never)
  const seat = vi.spyOn(store, 'seatGoal').mockResolvedValue({} as never)
  vi.spyOn(store, 'openGoal').mockImplementation(() => {})
  const { onClose } = render(store, { kind: 'project', root }, undefined, 'Review the project')
  await settle()
  await act(async () => rowFor('Just a Team').click())
  return { store, start, add, seat, onClose, replace: (next: AgentEntry[]) => { roster = next } }
}

const teamChoice = (name: string) => document.querySelector<HTMLButtonElement>(`[role="checkbox"][aria-label="Include ${name}"]`)
const expectedAgent = ({ path, origin, digest }: AgentEntry) => ({ path, origin, digest })

it('Just a Team uses the runtime and model chosen for a checked role', async () => {
  const reviewer = teamAgent('reviewer', 'Reviewer', 'one')
  const { store, seat } = await plainSeats([reviewer])
  Object.assign(store.getSnapshot(), { runtimes: [{ id: 'alternate', presentation: { name: 'Alternate runtime' }, capabilities: {} }] })
  vi.spyOn(store, 'modelsFor').mockResolvedValue([{ id: 'small', displayName: 'Small model', hidden: false, supportsImages: false, reasoningLevels: [] }])
  vi.spyOn(store, 'startModelFor').mockResolvedValue(null)
  await act(async () => teamChoice('Reviewer')!.click())
  await act(async () => trigger().click())
  await act(async () => choiceIn('Runtime for Reviewer', 'Alternate runtime').click())
  await act(async () => choiceIn('Model for Reviewer', 'Small model').click())
  await act(async () => button('Start Team').click())
  expect(seat).toHaveBeenCalledWith({ goal: 'team', agent: 'reviewer', expected: expectedAgent(reviewer),
    seats: [{ runtime: 'alternate', model: 'small' }] })
})

it('Just a Team names no model for an agent picked without one, and offers none (#2979)', async () => {
  const reviewer = teamAgent('reviewer', 'Reviewer', 'one')
  const { store, seat } = await plainSeats([reviewer])
  Object.assign(store.getSnapshot(), { runtimes: [{ id: 'alternate', presentation: { name: 'Alternate runtime' }, capabilities: {} }] })
  vi.spyOn(store, 'modelsFor').mockResolvedValue([])
  vi.spyOn(store, 'startModelFor').mockResolvedValue(null)
  // The window could say what a new conversation would start on; the host has no way here to say it would use it.
  vi.spyOn(store, 'startsFor').mockResolvedValue({ alternate: { model: 'spent' } })
  await act(async () => teamChoice('Reviewer')!.click())
  const click = async (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
  await click('button[aria-label="Configure Reviewer"]')
  await act(async () => choiceIn('Runtime for Reviewer', 'Alternate runtime').click())
  // The agent cannot say what it starts with and lists no model, so none is named.
  expect(document.querySelector('[aria-label="Configure Reviewer"]')?.textContent).toBe('Alternate runtime · model not known')
  await act(async () => button('Start Team').click())
  expect(seat).toHaveBeenCalledWith({ goal: 'team', agent: 'reviewer', expected: expectedAgent(reviewer), seats: [{ runtime: 'alternate' }] })
})

it.each(['replacement', 'removal'] as const)('Just a Team requires an explicit choice after a checked Agent’s %s', async change => {
  const first = teamAgent('reviewer', 'Original reviewer', 'first')
  const second = teamAgent('reviewer', 'Second reviewer', 'second')
  const rig = await plainSeats([first])
  await act(async () => teamChoice('Original reviewer')!.click())
  await act(async () => button('Completion and dry run').click())
  await act(async () => button('Dry run').click())
  expect(document.body.textContent).toContain('1 selected Agent')
  rig.replace(change === 'replacement' ? [second] : [])
  await act(async () => { await rig.store.loadAgents() })
  await vi.waitFor(() => expect(button('Start Team').disabled).toBe(true))
  expect(document.body.textContent).not.toContain('1 selected Agent')
  if (change === 'replacement') {
    expect(teamChoice('Second reviewer')?.getAttribute('aria-checked')).toBe('false')
    await act(async () => teamChoice('Second reviewer')!.click())
  } else {
    await act(async () => button('Remove changed selections').click())
  }
  expect(button('Start Team').disabled).toBe(false)
  await act(async () => button('Start Team').click())
  if (change === 'replacement') expect(rig.seat).toHaveBeenCalledExactlyOnceWith({ goal: 'team', agent: second.id, expected: expectedAgent(second) })
  else expect(rig.seat).not.toHaveBeenCalled()
})

it('Just a Team says by name why an agent was not added, and brings that into view again once the list is back', async () => {
  const writer = teamAgent('writer', 'Writer', 'writer')
  const rig = await plainSeats([writer])
  rig.seat.mockRejectedValue(Object.assign(new Error('No seat could be opened for this Agent:\n  gamma — gamma is not installed'), { code: 'seatRefused', data: { candidates: [
    { seat: { runtime: 'gamma' }, label: 'Gamma', runtimeName: 'Gamma', state: 'passed', reason: { kind: 'notInstalled', added: true }, fix: { kind: 'install', runtime: 'gamma' } },
  ] } }))
  let answerRoster!: (entries: readonly AgentEntry[]) => void
  const roster = new Promise<readonly AgentEntry[]>(resolve => { answerRoster = resolve })
  requestSpy(rig.store, { 'agent/list': () => roster, 'agent/seat/dry': () => [] })
  // Whether the list stood over the refusal, each time the refusal was brought into view.
  const listed: boolean[] = []
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { if (this.textContent?.includes('was not added')) listed.push(teamChoice('Writer') !== null) })
  await act(async () => teamChoice('Writer')!.click())
  await act(async () => button('Start Team').click())
  expect(document.body.textContent).toContain('Writer was not added: Gamma is not installed on this Mac. Install Gamma in Settings › Runtimes.')
  expect(document.body.textContent).not.toContain('gamma — gamma')
  expect(teamChoice('Writer')).toBeNull()
  await act(async () => answerRoster([writer]))
  await vi.waitFor(() => expect(teamChoice('Writer')).not.toBeNull())
  expect(listed.at(-1)).toBe(true)
  scroll.mockRestore()
})

it('Just a Team sends the checked definition without a refresh and retries only the unfinished seat after an identity refusal', async () => {
  const writer = teamAgent('writer', 'Writer', 'writer')
  const first = teamAgent('reviewer', 'First reviewer', 'first')
  const second = teamAgent('reviewer', 'Second reviewer', 'second')
  const rig = await plainSeats([writer, first])
  await act(async () => teamChoice('Writer')!.click())
  await act(async () => teamChoice('First reviewer')!.click())
  rig.replace([writer, second])
  rig.seat.mockImplementation(async request => {
    if (request.agent === first.id && request.expected?.digest !== second.digest) throw new Error('The selected Agent definition changed.')
    return {} as never
  })
  await act(async () => button('Start Team').click())
  expect(rig.seat.mock.calls.map(call => call[0])).toEqual([
    { goal: 'team', agent: writer.id, expected: expectedAgent(writer) }, { goal: 'team', agent: first.id, expected: expectedAgent(first) },
  ])
  await vi.waitFor(() => expect(teamChoice('Second reviewer')?.getAttribute('aria-checked')).toBe('false'))
  expect(teamChoice('Writer')?.getAttribute('aria-disabled')).toBe('true')
  expect(button('Retry unfinished').disabled).toBe(true)
  expect(rig.onClose).not.toHaveBeenCalled()
  await act(async () => teamChoice('Second reviewer')!.click())
  await act(async () => button('Completion and dry run').click())
  await act(async () => button('Dry run').click())
  expect(document.body.textContent).toContain('1 already added · 1 left to add.')
  await act(async () => button('Retry unfinished').click())
  expect(rig.seat.mock.calls.at(-1)?.[0]).toEqual({ goal: 'team', agent: second.id, expected: expectedAgent(second) })
  expect(rig.seat).toHaveBeenCalledTimes(3)
  expect(rig.start).toHaveBeenCalledOnce()
  expect(rig.add).toHaveBeenCalledOnce()
  expect(rig.onClose).toHaveBeenCalledOnce()
})

it('Just a Team hands its task to the Agent that builds, seated first, and keeps every seated row in place', async () => {
  const role = (id: string, name: string, ceiling: 'read' | 'edit' | 'publish', produces: string[]): AgentEntry => {
    const entry = teamAgent(id, name, id)
    return { ...entry, definition: { ...entry.definition!, ceiling, produces } }
  }
  const reviewer = role('code-reviewer', 'Code reviewer', 'read', ['review'])
  const tester = role('test-reviewer', 'Test reviewer', 'edit', ['review'])
  const builder = role('implementer', 'Implementer', 'publish', ['diff'])
  const rig = await plainSeats([reviewer, tester, builder])
  // Ticked in an order that puts the builder last: it still gets the card, and starts first.
  for (const name of ['Code reviewer', 'Test reviewer', 'Implementer']) await act(async () => teamChoice(name)!.click())
  await act(async () => button('Start Team').click())
  expect(rig.seat.mock.calls.map(call => [call[0].agent, call[0].card])).toEqual([['implementer', 1], ['code-reviewer', undefined], ['test-reviewer', undefined]])
  expect([...document.querySelectorAll('[role="checkbox"][aria-label^="Include "]')].map(box => box.getAttribute('aria-label'))).toEqual([
    'Include Code reviewer', 'Include Test reviewer', 'Include Implementer',
  ])
})

it('Just a Team offers the target project’s scoped roster when another project is open', async () => {
  const target = { ...teamAgent('reviewer', 'Target reviewer', 'target'), path: '/other/.harnessdesk/agents/reviewer/AGENT.md' }
  const rig = await plainSeats([target], '/other')
  expect(teamChoice('Other project only')).toBeNull()
  await act(async () => teamChoice('Target reviewer')!.click())
  await act(async () => button('Start Team').click())
  expect(rig.seat).toHaveBeenCalledExactlyOnceWith({ goal: 'team', agent: target.id, expected: expectedAgent(target) })
})

it('Just a Team can retry a refused seat as soon as the fresh roster arrives while the bulk seat plan is pending', async () => {
  const reviewer = teamAgent('reviewer', 'Reviewer', 'checked')
  const rig = await plainSeats([reviewer])
  rig.seat.mockRestore()
  let answerRoster!: (entries: readonly AgentEntry[]) => void
  const roster = new Promise<readonly AgentEntry[]>(resolve => { answerRoster = resolve })
  let finishPlans!: () => void
  let failPlans!: (error: Error) => void
  const plans = new Promise<never[]>((resolve, reject) => { finishPlans = () => resolve([]); failPlans = reject })
  let attempts = 0
  const wire = requestSpy(rig.store, {
    'agent/list': () => roster,
    'agent/seat/dry': () => plans,
    'goal/seat': () => {
      if (++attempts === 1) throw new Error('Seat is busy.')
      return { id: 'accepted', board: 'team' }
    },
    'goal/read': () => ({ goal: { id: 'team', revision: 1 }, members: [], board: { id: 'team', intents: [] } }),
  })
  try {
    await act(async () => teamChoice('Reviewer')!.click())
    await act(async () => button('Start Team').click())
    expect(attempts).toBe(1)
    expect(document.body.textContent).toContain('Seat is busy.')
    expect(button('Starting…').disabled).toBe(true)

    await act(async () => answerRoster([reviewer]))
    expect(wire.mock.calls.some(([method]) => method === 'agent/seat/dry')).toBe(true)
    expect(button('Retry unfinished').disabled).toBe(false)
    await act(async () => button('Retry unfinished').click())
    expect(attempts).toBe(2)
    expect(rig.onClose).toHaveBeenCalledOnce()
    expect(rig.start).toHaveBeenCalledOnce()
    expect(rig.add).toHaveBeenCalledOnce()
    expect(rig.store.getSnapshot().agentPlansFailed).toBe(false)
    await act(async () => failPlans(new Error('Seat plans unavailable.')))
    await vi.waitFor(() => expect(rig.store.getSnapshot().agentPlansFailed).toBe(true))
  } finally {
    await act(async () => finishPlans())
  }
})

it('Just a Team creates a flow-less Team with the typed completion sentence', async () => {
  const store = new AppStore('ws://localhost:0/')
  const spy = requestSpy(store, { 'flow/catalog': () => [], 'agent/list': () => [] })
  vi.spyOn(store, 'loadAgents').mockResolvedValue(undefined)
  const create = vi.spyOn(store, 'startTeam').mockResolvedValue({ goal: { id: 'team-1' }, members: [] } as unknown as import('@harnessdesk/protocol').GoalView)
  const open = vi.spyOn(store, 'openGoal').mockImplementation(() => {})
  const add = vi.spyOn(store, 'teamAdd').mockResolvedValue({ id: 1 } as never)
  const { onClose } = render(store)
  await settle()
  act(() => rowFor('Just a Team').click())
  await settle()
  const task = document.querySelector<HTMLTextAreaElement>('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(task, 'Investigate the cart')
    task.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const done = document.querySelector<HTMLInputElement>('[aria-label="Done when · optional"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(done, 'The cause is documented')
    done.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => button('Start Team').click())
  await settle()
  expect(create).toHaveBeenCalledWith({ root: '/repo', sentence: 'The cause is documented', checkout: 'shared' })
  expect(add).toHaveBeenCalledWith('team-1', { title: 'Investigate the cart' })
  expect(open).toHaveBeenCalledWith('team-1')
  expect(onClose).toHaveBeenCalledOnce()
  expect(spy.mock.calls.some(call => call[0] === 'flow/start-goal')).toBe(false)
})

it('the seed preview follows input defaults, edits and clearing in the front door', async () => {
  const base = emptyFlow('token')
  const flow: FlowPreview = {
    ...base,
    compiled: {
      ...base.compiled,
      document: { format: 'agents', flow: {
        version: 2, name: 'Review', inputs: [{ id: 'task', label: 'Task', default: 'Initial task' }],
        roles: [], seed: { role: 'reviewer', title: '{{ task }}' },
        rules: [{ id: 'check', on: 'reviewer', then: { role: 'verify', title: 'Check the task' } }],
        messaging: 'board-only', wait: 240,
      } },
    },
  }
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')],
    'agent/list': () => [],
    'flow/source': () => 'saved flow',
    'authoring/start/preview': params => previewOf(flow, { vars: (params as { vars: Record<string, string> }).vars }),
  })
  render(store)
  await settle()
  act(() => rowFor('Review').click())
  await settle()
  const rounds = () => document.body.querySelector('[aria-label="Rounds and rules"]')!.textContent
  expect(rounds()).toContain('Seed round — Initial task')
  for (const [value, expected] of [['Edited task', 'Edited task'], ['Keep {{task}} literal', 'Keep {{task}} literal'], ['', 'Task']]) {
    const label = [...document.body.querySelectorAll('label')].find(one => one.textContent === 'What should they do?')!
    const field = document.getElementById(label.htmlFor) as HTMLTextAreaElement
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
    expect(rounds()).toContain(`Seed round — ${expected}`)
  }
})

it('review is choice then Start, and leaves navigation to its caller', async () => {
  const preview = previewOf(emptyFlow('strict-token'))
  const store = new AppStore('ws://localhost:0/')
  const navigate = vi.spyOn(store, 'requestTeamFrame')
  const spy = requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')],
    'agent/list': () => [],
    'flow/source': () => 'version: 2\nname: Review\n',
    'authoring/start/preview': () => preview,
    'flow/start-goal': () => EXECUTION,
  })

  const { onStarted } = render(store)
  await settle()

  // Click one: choose the shape.
  act(() => rowFor('Review').click())
  await settle()
  expect(document.body.textContent).toContain('It starts no agents')
  expect(button('Start Team').hasAttribute('disabled')).toBe(false)

  // Click two: Start.
  act(() => button('Start Team').click())
  await settle()

  const starts = spy.mock.calls.filter((call) => call[0] === 'flow/start-goal')
  expect(starts).toHaveLength(1)
  expect(starts[0]![1]).toMatchObject({ root: '/repo', token: 'strict-token', source: 'version: 2\nname: Review\n' })
  expect(onStarted).toHaveBeenCalledWith(EXECUTION)
  expect(navigate).not.toHaveBeenCalled()
})

it('the rendered list follows the catalogue, never a hardcoded set of shapes', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('ship-it', 'Ship the thing'), ENTRY('bug-hunt', 'Bug hunt', { origin: 'user', description: 'Finds what broke' })],
    'agent/list': () => [],
  })

  render(store)
  await settle()

  expect(document.body.textContent).toContain('Ship the thing')
  expect(document.body.textContent).toContain('Bug hunt')
  expect(document.body.textContent).toContain('Finds what broke')
})

it('a context shortcut shows only what its own metadata accepts, never a silently chosen unrelated file', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [
      ENTRY('review', 'Review a branch', { frontDoor: { order: null, contexts: ['branch'] } }),
      ENTRY('release', 'Cut a release', { frontDoor: { order: null, contexts: ['pull-request'] } }),
      ENTRY('anything', 'Anything, anywhere'),
    ],
    'agent/list': () => [],
  })

  render(store, { kind: 'branch', root: '/repo', branch: 'feature' })
  await settle()

  // Declares `branch` — shown. Declares only `pull-request` — hidden, not an
  // error thrown at Start; a shape with no `contexts` at all still shows,
  // since absence is never read as a refusal.
  expect(document.body.textContent).toContain('Review a branch')
  expect(document.body.textContent).toContain('Anything, anywhere')
  expect(document.body.textContent).not.toContain('Cut a release')
})

it('validated order sorts shapes first; an unordered shape falls back to name', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [
      ENTRY('zzz-unordered', 'Zzz unordered'),
      ENTRY('second', 'Second', { frontDoor: { order: 2, contexts: null } }),
      ENTRY('aaa-unordered', 'Aaa unordered'),
      ENTRY('first', 'First', { frontDoor: { order: 1, contexts: null } }),
    ],
    'agent/list': () => [],
  })

  render(store)
  await settle()

  act(() => button('All Flows').click())
  const names = [...document.body.querySelectorAll('button')]
    .map((one) => one.getAttribute('aria-label'))
    .filter((text): text is string => text === 'First' || text === 'Second' || text === 'Aaa unordered' || text === 'Zzz unordered')
  expect(names).toEqual(['First', 'Second', 'Aaa unordered', 'Zzz unordered'])
})

it('an asked candidate stays visible with its reason and fix; Start is disabled until it holds', async () => {
  const flow: FlowPreview = {
    ...emptyFlow(null),
    seats: [{
      role: 'reviewer',
      index: 0,
      agent: 'reviewer',
      isolate: false,
      reviews: true,
      plan: {
        id: 'reviewer', from: 'prefer', winner: null, blocked: null, ceiling: null,
        candidates: [{
          seat: { runtime: 'codex' },
          label: 'Codex',
          runtimeName: 'Codex',
          state: 'passed',
          reason: { kind: 'signedOut' },
          fix: { kind: 'signIn', runtime: 'codex' },
        }],
      },
    }],
  }
  const preview = previewOf(flow)
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')],
    'agent/list': () => [],
    'flow/source': () => 'version: 2\nname: Review\n',
    'authoring/start/preview': () => preview,
  })

  render(store)
  await settle()
  act(() => rowFor('Review').click())
  await settle()

  // The dry run's own seat rows are read-only (`FlowPreviewReport`, shared
  // with the plain flow chooser) — the reason and its fix are visible words,
  // not a clickable action here; fixing it is Settings' job, reached from
  // elsewhere. What this dialog owns is refusing to light Start.
  expect(document.body.textContent).toContain('Codex')
  expect(document.body.textContent).toContain('is signed out')
  expect(document.body.textContent).toContain('Sign in to Codex')
  expect(button('Start Team').hasAttribute('disabled')).toBe(true)
})

it('choosing a different shape clears the old dry run and its token immediately, before the new shape’s own file or preview arrives', async () => {
  const previewA = previewOf(emptyFlow('token-a'))
  const store = new AppStore('ws://localhost:0/')
  let resolveSourceB!: (value: string) => void
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review-a', 'Review A'), ENTRY('review-b', 'Review B')],
    'agent/list': () => [],
    'flow/source': (params) => {
      const { id } = params as { id: string }
      if (id === 'review-a') return 'version: 2\nname: A\n'
      return new Promise<string>((resolve) => { resolveSourceB = resolve })
    },
    'authoring/start/preview': () => previewA,
  })

  render(store)
  await settle()
  act(() => rowFor('Review A').click())
  await settle()
  expect(button('Start Team').hasAttribute('disabled')).toBe(false)

  await settle()
  act(() => rowFor('Review B').click())

  // Review B's own `flow/source` has not answered yet — Review A's token
  // must already be gone, not merely stale until B's own preview replaces it.
  expect(store.getSnapshot().frontDoor?.preview).toBeNull()

  resolveSourceB('version: 2\nname: B\n')
  await settle()
})

it('keeps Change reachable and Every time with the Flow details', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, { 'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => 'source', 'authoring/start/preview': () => previewOf(emptyFlow('strict-token')) })
  render(store)
  await settle()
  act(() => rowFor('Review').click())
  await settle()
  expect(button('Change')).toBeDefined()
  expect(document.querySelector('[aria-label="Search Flows"]')).toBeNull()
  expect(button('Every time…').closest('[data-slot="dialog-footer"]')).toBeNull()
})

it('the picker footer opens a solo session directly', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { workspace: { path: '/repo', name: 'repo', lastOpenedAt: 1 } })
  requestSpy(store, { 'flow/catalog': () => [], 'agent/list': () => [] })
  const draft = vi.spyOn(store, 'newDraft').mockImplementation(() => {})
  const { onClose } = render(store)
  await settle()
  act(() => button('New session ⌘N').click())
  await settle()
  expect(draft).toHaveBeenCalledOnce()
  expect(onClose).toHaveBeenCalledOnce()
})

/* A window left in the worktree of another conversation, as opening that chat leaves it. */
const PROJECT = { path: '/work/storefront', name: 'storefront', lastOpenedAt: 2 }
const WORKTREE = { path: '/worktrees/storefront/fix', name: 'fix', lastOpenedAt: 3, repo: { root: PROJECT.path, origin: 'example.com/acme/storefront', worktree: true } }
const OTHER = { path: '/work/docs', name: 'docs', lastOpenedAt: 1 }

const fromWorktree = async (dialogRoot: string) => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { workspace: WORKTREE, workspaces: [WORKTREE, PROJECT, OTHER] })
  requestSpy(store, {
    'flow/catalog': () => [], 'agent/list': () => [],
    'workspace/open': params => [PROJECT, WORKTREE, OTHER].find(one => one.path === (params as { path: string }).path),
  })
  const doors = render(store, { kind: 'project', root: dialogRoot })
  await settle()
  const write = async (words: string) => {
    const field = document.querySelector<HTMLTextAreaElement>('[aria-label="What should they do?"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const newSession = async () => { act(() => button('New session ⌘N').click()); await settle() }
  const messageBox = () => draftsOf(store).live(newSessionDraftKey(store.getSnapshot()))
  return { store, write, newSession, messageBox, ...doors }
}

it.each([
  ['the project', PROJECT.path, PROJECT.path],
  ['the project, when the dialog was opened from the worktree itself', WORKTREE.path, PROJECT.path],
  ['another project the dialog names', OTHER.path, OTHER.path],
])('New session starts in %s with the written task in its message box', async (_, dialogRoot, expected) => {
  const { store, write, newSession, messageBox, onClose } = await fromWorktree(dialogRoot)
  await write('Fix the cart')
  await newSession()
  expect(onClose).toHaveBeenCalledOnce()
  expect(store.getSnapshot().workspace?.path).toBe(expected)
  expect(focusedPane(store.getSnapshot().layout)?.view).toEqual({ kind: 'conversation', session: null })
  expect(messageBox()?.text).toBe('Fix the cart')
})

it('New session adds the task after a draft already waiting in that message box', async () => {
  const { store, write, newSession, messageBox } = await fromWorktree(PROJECT.path)
  const note = { id: 'note-1', name: 'notes.md', path: '/work/storefront/notes.md', kind: 'file' as const }
  draftsOf(store).setLive(newSessionDraftKey({ workspace: PROJECT, chatsFolderRoots: [] }), { text: 'Half a thought', attachments: [note] })
  await write('Fix the cart')
  await newSession()
  expect(messageBox()).toMatchObject({ text: 'Half a thought\n\nFix the cart', attachments: [note] })
})

it('New session leaves the message box alone when no task was written', async () => {
  const { store, newSession, messageBox } = await fromWorktree(PROJECT.path)
  await newSession()
  expect(store.getSnapshot().workspace?.path).toBe(PROJECT.path)
  expect(messageBox()).toBeNull()
})

it('New session does not put a Flow’s own default task in the message box as if it were written', async () => {
  const { store, newSession, messageBox } = await fromWorktree(PROJECT.path)
  const base = emptyFlow('token')
  const flow: FlowPreview = { ...base, compiled: { ...base.compiled, document: { format: 'agents', flow: {
    ...(base.compiled.document.format === 'agents' ? base.compiled.document.flow : neverFlow()),
    inputs: [{ id: 'task', label: 'Task', default: 'Review the change' }],
  } } } }
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => 'source',
    'authoring/start/preview': params => previewOf(flow, { vars: (params as { vars: Record<string, string> }).vars }),
    'workspace/open': () => PROJECT,
  })
  act(() => root.render(<></>))
  render(store, { kind: 'project', root: PROJECT.path })
  await settle()
  act(() => rowFor('Review').click())
  await settle()
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="What should they do?"]')!.value).toBe('Review the change')
  await newSession()
  expect(store.getSnapshot().workspace?.path).toBe(PROJECT.path)
  expect(messageBox()).toBeNull()
})

const reopen = async (store: AppStore) => {
  act(() => root.render(<></>))
  render(store, { kind: 'project', root: PROJECT.path })
  await settle()
}
const field = (label: string) => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!
const fill = (label: string, words: string) => act(async () => {
  const target = field(label)
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target) as object, 'value')!.set!.call(target, words)
  target.dispatchEvent(new Event('input', { bubbles: true }))
})

/* Done when sits under a chosen Flow. This one has a task of its own to fill in where none is written. */
const offerReview = (store: AppStore) => {
  const base = emptyFlow('token')
  const flow: FlowPreview = { ...base, compiled: { ...base.compiled, document: { format: 'agents', flow: {
    ...(base.compiled.document.format === 'agents' ? base.compiled.document.flow : neverFlow()),
    inputs: [{ id: 'task', label: 'Task', default: 'Review the change' }],
  } } } }
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => 'source',
    'authoring/start/preview': params => previewOf(flow, { vars: (params as { vars: Record<string, string> }).vars }),
    'workspace/open': () => PROJECT,
  })
  return async () => { act(() => rowFor('Review').click()); await settle() }
}

it('New session lets New Team forget the task it carried, and keep Done when', async () => {
  const { store, write, newSession, messageBox } = await fromWorktree(PROJECT.path)
  const choose = offerReview(store)
  await reopen(store)
  await choose()
  await write('Fix the cart')
  await fill('Done when · optional', 'Cart tests pass')
  await newSession()
  await reopen(store)
  expect(field('What should they do?').value).toBe('')
  await choose()
  expect(field('Done when · optional').value).toBe('Cart tests pass')
  await write('Then the tax')
  await newSession()
  expect(messageBox()?.text).toBe('Fix the cart\n\nThen the tax')
})

it.each([
  ['a branch’s', { kind: 'branch' as const, root: OTHER.path, branch: 'feature' }],
  ['a pull request’s', { kind: 'pull-request' as const, root: OTHER.path, number: 1 }],
])('New session keeps %s form open, words and all, when the project cannot be opened', async (_, context) => {
  const { store, write } = await fromWorktree(PROJECT.path)
  requestSpy(store, { 'flow/catalog': () => [], 'agent/list': () => [], 'workspace/open': () => { throw new Error('This folder is gone.') } })
  act(() => root.render(<></>))
  const { onClose } = render(store, context)
  await settle()
  await write('Look at the tax rounding')
  act(() => button('New session ⌘N').click())
  await settle()
  expect(onClose).not.toHaveBeenCalled()
  expect(field('What should they do?').value).toBe('Look at the tax rounding')
  expect(store.getSnapshot().workspace?.path).toBe(WORKTREE.path)
})

it('New session does not count a Flow’s default task as written after only Done when was', async () => {
  const { store, newSession, messageBox } = await fromWorktree(PROJECT.path)
  const choose = offerReview(store)
  await reopen(store)
  await choose()
  await fill('Done when · optional', 'Nothing is left open')
  await reopen(store)
  await choose()
  expect(field('What should they do?').value).toBe('Review the change')
  await newSession()
  expect(messageBox()).toBeNull()
})

it('locks the form while the folder opens after New session, and gives it back if the folder cannot be opened', async () => {
  const { store, write } = await fromWorktree(PROJECT.path)
  let refuse!: (error: Error) => void
  requestSpy(store, { 'flow/catalog': () => [], 'agent/list': () => [], 'workspace/open': () => new Promise((_, reject) => { refuse = reject }) })
  act(() => root.render(<></>))
  const { onClose } = render(store, { kind: 'project', root: OTHER.path })
  await settle()
  act(() => rowFor('Just a Team').click())
  await write('Fix the cart')
  const controls = () => [field('What should they do?'), button('Cancel'), button('Start Team'), button('New session ⌘N')]
  expect(controls().map(one => one.disabled)).toEqual([false, false, false, false])
  act(() => button('New session ⌘N').click())
  // Still named for what it does: nothing here is starting a Team.
  expect(controls().map(one => one.disabled)).toEqual([true, true, true, true])
  await act(async () => refuse(new Error('This folder is gone.')))
  await settle()
  expect(onClose).not.toHaveBeenCalled()
  expect(controls().map(one => one.disabled)).toEqual([false, false, false, false])
  expect(field('What should they do?').value).toBe('Fix the cart')
})

it('names no internal path or layout key in its copy', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [],
    'agent/list': () => [],
  })

  render(store)
  await settle()

  expect(document.body.textContent).not.toContain('.harnessdesk/flows')
  expect(document.body.textContent).not.toContain('layout.frontDoor.contexts')
})

it('routes Build your own to the Flow page with its start context and closes the dialog', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, { 'flow/catalog': () => [], 'agent/list': () => [] })
  const open = vi.spyOn(store, 'openDestination').mockImplementation(() => {})
  const { onClose } = render(store)
  await settle()
  act(() => button('Build your own').click())
  expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'flows', root: '/repo', id: null, origin: null, start: { context: { kind: 'project', root: '/repo' }, task: '', done: '' } })
  expect(onClose).toHaveBeenCalledOnce()
})

it('keeps a reused Goal bound to the dry run and redeems the revision it echoes', async () => {
  const goal = { id: 'goal-1', revision: 4 }
  const echoedGoal = { id: 'goal-1', revision: 5 }
  const store = new AppStore('ws://localhost:0/')
  const spy = requestSpy(store, { 'flow/catalog': () => [], 'agent/list': () => [], 'authoring/start/preview': () => previewOf(emptyFlow('shape-token'), { goal: echoedGoal }), 'flow/start-goal': () => EXECUTION })
  act(() => root.render(<StoreProvider store={store}><FrontDoor context={{ kind: 'project', root: '/repo' }} goal={goal} initialSource="unsaved source" onClose={() => {}} onStarted={() => {}} /></StoreProvider>))
  await settle()
  expect(document.querySelector('[aria-label="Just a Team"]')).toBeNull()
  expect(document.querySelector('[data-slot="selected-flow"]')?.textContent).toContain('Review')
  expect(spy.mock.calls.find(([method]) => method === 'authoring/start/preview')?.[1]).toMatchObject({ goal })
  await act(async () => button('Start Team').click())
  expect(spy.mock.calls.find(([method]) => method === 'flow/start-goal')?.[1]).toMatchObject({ goal: echoedGoal })
})

it('carries the existing Goal and typed fields when Build your own opens a Flow page', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, { 'flow/catalog': () => [], 'agent/list': () => [] })
  const open = vi.spyOn(store, 'openDestination').mockImplementation(() => {})
  const goal = { id: 'goal-1', revision: 4 }
  const context = { kind: 'branch' as const, root: '/repo', branch: 'feature' }
  act(() => root.render(<StoreProvider store={store}><FrontDoor context={context} goal={goal} initialTask="Fix the cart" initialDone="Cart tests pass" onClose={() => {}} onStarted={() => {}} /></StoreProvider>))
  await settle()
  act(() => button('Build your own').click())
  expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'flows', root: '/repo', id: null, origin: null, start: { context, goal, task: 'Fix the cart', done: 'Cart tests pass' } })
})

it('an input bound from the start target renders read-only, as a fact, never an editable field that refuses its own edit', async () => {
  const boundPolicy = {
    version: 2 as const, name: 'Review', inputs: [{ id: 'branch', label: 'Branch' }],
    roles: [{ id: 'reviewer', kind: 'person' as const, outcomes: ['done'] }], rules: [],
    seed: { role: 'reviewer', title: 'Go' }, messaging: 'board-only' as const, wait: 240,
    layout: { frontDoor: { bindings: [{ input: 'branch', value: 'branch' as const }] } },
  }
  const flow: FlowPreview = {
    token: 'tok', compiled: { document: { format: 'agents', flow: boundPolicy }, bindings: [], problems: [] },
    seats: [], commands: [], guards: [], messaging: 'board-only', problems: [],
  }
  const preview = previewOf(flow, {
    vars: { branch: 'feature' },
    target: { label: 'branch feature', base: null, head: 'a1b2c3d4e5f6', dirty: false, independence: 'unknown' },
  })
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')],
    'agent/list': () => [],
    'flow/source': () => 'version: 2\nname: Review\n',
    'authoring/start/preview': () => preview,
  })

  render(store, { kind: 'branch', root: '/repo', branch: 'feature' })
  await settle()
  act(() => rowFor('Review').click())
  await settle()

  // A bound input is shown as a fact, never as a field a person can type
  // into only to have the edit refused.
  expect([...document.body.querySelectorAll('input')].some((one) => one.value === 'feature')).toBe(false)
  expect(document.body.textContent).toContain('feature')
  // The reviewed revision itself is shown, short — the same fact `Goal.at`
  // and `FlowExecution.target` otherwise carry with nowhere to read them.
  expect(document.body.textContent).toContain('branch feature at a1b2c3d')
  // The full sha is still there, on hover — a shortened value never loses it.
  expect(document.body.querySelector('[title="a1b2c3d4e5f6"]')).not.toBeNull()
})

it('a bound input carrying a commit — head or base — shows it short, with the full sha in title; a branch or a pull request bound input shows its own value whole', async () => {
  const boundPolicy = {
    version: 2 as const, name: 'Review',
    inputs: [{ id: 'head', label: 'Commit to review' }, { id: 'base', label: 'Compared with' }, { id: 'pr', label: 'Pull request' }],
    roles: [{ id: 'reviewer', kind: 'person' as const, outcomes: ['done'] }], rules: [],
    seed: { role: 'reviewer', title: 'Go' }, messaging: 'board-only' as const, wait: 240,
    layout: {
      frontDoor: {
        bindings: [
          { input: 'head', value: 'head' as const },
          { input: 'base', value: 'base' as const },
          { input: 'pr', value: 'pr' as const },
        ],
      },
    },
  }
  const flow: FlowPreview = {
    token: 'tok', compiled: { document: { format: 'agents', flow: boundPolicy }, bindings: [], problems: [] },
    seats: [], commands: [], guards: [], messaging: 'board-only', problems: [],
  }
  const preview = previewOf(flow, {
    vars: { head: 'a1b2c3d4e5f6789', base: 'f6e5d4c3b2a1000', pr: '#42' },
    target: { label: 'pull request #42', base: null, head: 'a1b2c3d4e5f6789', dirty: false, independence: 'unknown' },
  })
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')],
    'agent/list': () => [],
    'flow/source': () => 'version: 2\nname: Review\n',
    'authoring/start/preview': () => preview,
  })

  render(store, { kind: 'pull-request', root: '/repo', number: 42 })
  await settle()
  act(() => rowFor('Review').click())
  await settle()

  // The two commit-bearing inputs read short, in the interface font, never
  // the raw 15-character value sitting in the row as if it were prose.
  expect(document.body.textContent).toContain('a1b2c3d')
  expect(document.body.textContent).not.toContain('a1b2c3d4e5f6789')
  expect(document.body.textContent).toContain('f6e5d4c')
  expect(document.body.textContent).not.toContain('f6e5d4c3b2a1000')
  // The full sha for each is still reachable, on hover.
  expect(document.body.querySelector('[title="a1b2c3d4e5f6789"]')).not.toBeNull()
  expect(document.body.querySelector('[title="f6e5d4c3b2a1000"]')).not.toBeNull()
  // A pull request number is not a commit — shown whole, never shortened.
  expect(document.body.textContent).toContain('#42')
})

it('source or input changes disable Start immediately, before the fresh dry run answers', async () => {
  const held = previewOf({ ...emptyFlow('held-token') })
  const store = new AppStore('ws://localhost:0/')
  let resolveSecond!: (value: FrontDoorPreview) => void
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')],
    'agent/list': () => [],
    'flow/source': () => 'version: 2\nname: Review\n',
    'authoring/start/preview': () => held,
  })

  render(store)
  await settle()
  act(() => rowFor('Review').click())
  await settle()
  expect(button('Start Team').hasAttribute('disabled')).toBe(false)

  // A fresh request starts (a variable being edited, in the real component);
  // its answer has not landed yet, so the token from before must not still
  // be live.
  vi.spyOn(store.transport, 'request').mockImplementation((async () => new Promise<FrontDoorPreview>((resolve) => { resolveSecond = resolve })) as never)
  act(() => {
    void store.previewFrontDoor({ context: { kind: 'project', root: '/repo' }, source: 'version: 2\nname: Review\nedited: true\n', vars: {} })
  })
  expect(store.getSnapshot().frontDoor?.preview).toBeNull()
  resolveSecond(held)
  await settle()
})

it('opens the refused project and refreshes the preview without losing the task or completion sentence', async () => {
  const store = new AppStore('ws://localhost:0/')
  let opened = false
  const base = emptyFlow('fresh-token')
  const flow: FlowPreview = { ...base, compiled: { ...base.compiled, document: { format: 'agents', flow: {
    ...(base.compiled.document.format === 'agents' ? base.compiled.document.flow : neverFlow()),
    inputs: [{ id: 'task', label: 'Task' }],
  } } } }
  const request = requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => 'source',
    'workspace/open': () => { opened = true; return { path: '/work/storefront', name: 'storefront', lastOpenedAt: 1 } },
    'workspace/recent': () => [{ path: '/work/storefront', name: 'storefront', lastOpenedAt: 1 }],
    'worktree/list': () => [],
    'authoring/start/preview': params => {
      if (!opened) throw new Error('/work/storefront is outside every folder and repository opened here. Open it first.')
      return previewOf(flow, { vars: (params as { vars: Record<string, string> }).vars })
    },
    'flow/start-goal': () => EXECUTION,
  })
  const { onStarted } = render(store, { kind: 'project', root: '/work/storefront' })
  await settle()
  act(() => rowFor('Review').click())
  await settle()
  expect(button('Start Team').disabled).toBe(true)
  // A task already entered must survive a refused preview and its recovery.
  const task = document.querySelector<HTMLTextAreaElement>('textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(task, 'Fix the cart')
    task.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const recovery = button('Open storefront').closest('[data-measure]')!
  expect(recovery.getAttribute('data-measure')).toBe('container')
  expect(recovery.querySelector('[data-floating]')).toBeNull()
  await act(async () => button('Open storefront').click())
  expect(store.getSnapshot().workspace?.path).toBe('/work/storefront')
  expect(document.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Fix the cart')
  expect(document.body.textContent).not.toContain('outside every folder and repository opened here')
  const done = document.querySelector<HTMLInputElement>('[aria-label="Done when · optional"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(done, 'The cart works')
    done.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(button('Start Team').disabled).toBe(false)
  await act(async () => button('Start Team').click())
  expect(request.mock.calls.find(([method]) => method === 'flow/start-goal')?.[1]).toMatchObject({ root: '/work/storefront', token: 'fresh-token', sentence: 'The cart works', vars: { task: 'Fix the cart' } })
  expect(onStarted).toHaveBeenCalledWith(EXECUTION)
})

it('keeps recovery available and Start disabled when opening the refused folder fails', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => 'source',
    'authoring/start/preview': () => { throw new Error('/work/storefront is outside every folder and repository opened here. Open it first.') },
    'workspace/open': () => { throw new Error('The folder is unavailable.') },
  })
  render(store, { kind: 'project', root: '/work/storefront' })
  await settle()
  act(() => rowFor('Review').click())
  await settle()
  await act(async () => button('Open storefront').click())
  expect(button('Start Team').disabled).toBe(true)
  expect(button('Open storefront').disabled).toBe(false)
  expect(store.getSnapshot().workspace).toBeNull()
})

it('can open a project before its shape catalogue can be read', async () => {
  const store = new AppStore('ws://localhost:0/')
  let opened = false
  requestSpy(store, {
    'flow/catalog': () => {
      if (!opened) throw new Error('/work/storefront is outside every folder and repository opened here. Open it first.')
      return [ENTRY('review', 'Review')]
    },
    'agent/list': () => [], 'worktree/list': () => [],
    'workspace/open': () => { opened = true; return { path: '/work/storefront', name: 'storefront', lastOpenedAt: 1 } },
    'workspace/recent': () => [{ path: '/work/storefront', name: 'storefront', lastOpenedAt: 1 }],
  })
  render(store, { kind: 'project', root: '/work/storefront' })
  await settle()
  expect(button('Start Team').disabled).toBe(true)
  await act(async () => button('Open storefront').click())
  expect(rowFor('Review')).toBeDefined()
  expect(rowFor('Review').disabled).toBe(false)
  expect(document.body.textContent).not.toContain('outside every folder and repository opened here')
})

it('a form over another page reopens a folder that became a Git project without leaving the page, and keeps the task', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { workspace: { path: '/work/other', name: 'other', lastOpenedAt: 1 } })
  const refusal = 'This folder became a Git project after you opened it. Open the folder again, then try again.'
  let opened = false
  const opens: string[] = []
  const agents = [{ ...teamAgent('writer', 'Writer', 'd'), origin: 'builtin' as const, path: '/app/agents/writer/AGENT.md' }]
  requestSpy(store, {
    'flow/catalog': () => [], 'agent/list': () => agents, 'worktree/list': () => [],
    'workspace/open': (raw: unknown) => {
      const params = raw as { path: string }
      opens.push(params.path)
      if (params.path === '/work/line-tally') opened = true
      return { path: params.path, name: params.path.split('/').at(-1), lastOpenedAt: 1 }
    },
    'workspace/recent': () => [], 'workspace/verifyFolder': () => true,
  })
  vi.spyOn(store, 'loadAgents').mockResolvedValue(undefined)
  const start = vi.spyOn(store, 'startTeam').mockImplementation(async () => {
    if (!opened) throw new Error(refusal)
    return { goal: { id: 'team-1' }, members: [] } as unknown as import('@harnessdesk/protocol').GoalView
  })
  const navigate = vi.spyOn(store, 'openWorkspace')
  vi.spyOn(store, 'teamAdd').mockResolvedValue({ id: 1 } as never)
  vi.spyOn(store, 'seatGoal').mockResolvedValue({} as never)
  vi.spyOn(store, 'openGoal').mockImplementation(() => {})
  render(store, { kind: 'project', root: '/work/line-tally' }, undefined, 'Triage the version output', true)
  await settle()
  await act(async () => rowFor('Just a Team').click())
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Include Writer"]')!.click())
  await act(async () => button('Start Team').click())
  expect(document.body.textContent).toContain(refusal)
  await act(async () => button('Open line-tally').click())
  await settle()
  expect(navigate).not.toHaveBeenCalled()
  expect(opens).toEqual(['/work/line-tally', '/work/other'])
  expect(store.getSnapshot().workspace?.path).toBe('/work/other')
  expect(document.body.textContent).not.toContain(refusal)
  expect(document.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Triage the version output')
  await act(async () => button('Start Team').click())
  expect(start).toHaveBeenCalledTimes(2)
})

it.each(['try', 'preview', 'folder'])('Just a Team reopens a changed checkout after the %s refusal and waits for an explicit retry', async wording => {
  const store = new AppStore('ws://localhost:0/')
  const physical = '/work/storefront'
  const refusal = wording === 'folder' ? 'The project folder changed or is no longer available. Open the intended folder again.'
    : `The project checkout changed. Open the project folder again, then ${wording} again.`
  const replacement = { path: physical, name: 'storefront', lastOpenedAt: 1,
    ...(wording === 'folder' ? { realPath: physical, folderIdentity: 'new' } : {}) }
  if (wording === 'folder') Object.assign(store.getSnapshot(), {
    workspace: { path: '/selected', name: 'selected', realPath: physical, folderIdentity: 'original', lastOpenedAt: 1 },
  })
  let opened = false
  let finishOpen!: () => void
  const agents = ['writer', 'reviewer'].map(id => ({
    ...teamAgent(id, id === 'writer' ? 'Writer' : 'Reviewer', 'd'), origin: 'builtin' as const, path: `/app/agents/${id}/AGENT.md`,
  }))
  requestSpy(store, {
    'flow/catalog': () => [], 'agent/list': () => agents, 'worktree/list': () => [],
    'workspace/open': () => new Promise(resolve => { finishOpen = () => {
      opened = true
      resolve(replacement)
    } }),
    'workspace/recent': () => [replacement], 'workspace/verifyFolder': () => true,
  })
  vi.spyOn(store, 'loadAgents').mockResolvedValue(undefined)
  const start = vi.spyOn(store, 'startTeam').mockImplementation(async () => {
    if (!opened) throw new Error(refusal)
    return { goal: { id: 'team-1' }, members: [] } as unknown as import('@harnessdesk/protocol').GoalView
  })
  const openWorkspace = vi.spyOn(store, 'openWorkspace')
  const add = vi.spyOn(store, 'teamAdd').mockResolvedValue({ id: 1 } as never)
  const seat = vi.spyOn(store, 'seatGoal').mockResolvedValue({} as never)
  const openGoal = vi.spyOn(store, 'openGoal').mockImplementation(() => {})
  const { onClose } = render(store, { kind: 'project', root: '/work/storefront' }, undefined, 'Inspect the cart')
  await settle()
  await act(async () => rowFor('Just a Team').click())
  const writer = () => document.querySelector<HTMLButtonElement>('[aria-label="Include Writer"]')!
  const reviewer = () => document.querySelector<HTMLButtonElement>('[aria-label="Include Reviewer"]')!
  await act(async () => writer().click())
  await act(async () => button('Start Team').click())
  expect(document.body.textContent).toContain(refusal)
  expect(start).toHaveBeenCalledOnce()
  await act(async () => button('Open storefront').click())
  expect(openWorkspace).toHaveBeenCalledExactlyOnceWith('/work/storefront', { chosen: true })
  expect(button('Start Team').disabled).toBe(true)
  await act(async () => finishOpen())
  expect(store.getSnapshot().workspace?.path).toBe('/work/storefront')
  expect(document.body.textContent).not.toContain(refusal)
  expect(document.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Inspect the cart')
  expect(writer().getAttribute('aria-checked')).toBe('true')
  expect(reviewer().getAttribute('aria-checked')).toBe('false')
  expect(start).toHaveBeenCalledOnce()
  expect(add).not.toHaveBeenCalled()
  expect(seat).not.toHaveBeenCalled()
  expect(openGoal).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
  expect(button('Start Team').disabled).toBe(false)
  await act(async () => button('Start Team').click())
  expect(start).toHaveBeenCalledTimes(2)
  const body = { root: physical, sentence: 'Inspect the cart', checkout: 'shared' }
  expect(start).toHaveBeenNthCalledWith(1, { ...body, ...(wording === 'folder' ? { expectedFolder: { path: physical, identity: 'original' } } : {}) })
  expect(start).toHaveBeenLastCalledWith({ ...body, ...(wording === 'folder' ? { expectedFolder: { path: physical, identity: 'new' } } : {}) })
  expect(add).toHaveBeenCalledExactlyOnceWith('team-1', { title: 'Inspect the cart' })
  expect(seat).toHaveBeenCalledExactlyOnceWith({ goal: 'team-1', agent: 'writer', expected: expectedAgent(agents[0]!) })
  expect(openGoal).toHaveBeenCalledExactlyOnceWith('team-1')
  expect(onClose).toHaveBeenCalledOnce()
})

it.each(['catalogue', 'create'])('Just a Team recovers a %s refusal and keeps the form choices', async stage => {
  const store = new AppStore('ws://localhost:0/')
  const refusal = '/work/storefront is outside every folder and repository opened here. Open it first.'
  let opened = false
  let finishOpen!: () => void
  requestSpy(store, {
    'flow/catalog': () => {
      if (stage === 'catalogue' && !opened) throw new Error(refusal)
      return []
    },
    'agent/list': () => [], 'worktree/list': () => [],
    'workspace/open': () => new Promise(resolve => { finishOpen = () => {
      opened = true
      resolve({ path: '/work/storefront', name: 'storefront', lastOpenedAt: 1 })
    } }),
    'workspace/recent': () => [{ path: '/work/storefront', name: 'storefront', lastOpenedAt: 1 }],
  })
  vi.spyOn(store, 'loadAgents').mockResolvedValue(undefined)
  const create = vi.spyOn(store, 'startTeam').mockImplementation(async () => {
    if (!opened) throw new Error(refusal)
    return { goal: { id: 'team-1' }, members: [] } as unknown as import('@harnessdesk/protocol').GoalView
  })
  const add = vi.spyOn(store, 'teamAdd').mockResolvedValue({ id: 1 } as never)
  vi.spyOn(store, 'openGoal').mockImplementation(() => {})
  const { onClose } = render(store, { kind: 'project', root: '/work/storefront' })
  await settle()
  act(() => rowFor('Just a Team').click())
  await settle()
  const task = document.querySelector<HTMLTextAreaElement>('textarea')!
  const done = document.querySelector<HTMLInputElement>('[aria-label="Done when · optional"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(task, 'Investigate the cart')
    task.dispatchEvent(new Event('input', { bubbles: true }))
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(done, 'The cause is documented')
    done.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector<HTMLButtonElement>('[aria-label="Use an isolated checkout"]')!.click()
  })
  if (stage === 'create') await act(async () => button('Start Team').click())
  // The catalogue's known refusal must survive entering the plain-Team form too.
  expect(document.body.textContent).toContain(refusal)
  await act(async () => button('Open storefront').click())
  expect(button('Start Team').disabled).toBe(true)
  await act(async () => finishOpen())
  expect(task.value).toBe('Investigate the cart')
  expect(done.value).toBe('The cause is documented')
  expect(document.querySelector('[aria-label="Use an isolated checkout"]')?.getAttribute('aria-checked')).toBe('true')
  expect(document.body.textContent).not.toContain(refusal)
  await act(async () => button('Start Team').click())
  expect(create).toHaveBeenLastCalledWith({ root: '/work/storefront', sentence: 'The cause is documented', checkout: 'isolated' })
  expect(add).toHaveBeenCalledWith('team-1', { title: 'Investigate the cart' })
  expect(onClose).toHaveBeenCalledOnce()
})


it.each([['alpha', 'beta', false], ['beta', 'beta', false], ['alpha', 'beta', true]] as const)('prefills a comparison with signed-in attempts %s and %s, delayed accounts %s', async (first, second, delayed) => {
  const { TEAM_START_POLICIES } = await import('../preview/team-start-fixture')
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), {
    runtimes: ['out', 'alpha', 'beta'].map(id => ({ id, presentation: { name: `Agent ${id}` }, capabilities: {} })),
    accountsByRuntime: delayed ? {} : { out: { accounts: [] }, alpha: { accounts: first === 'alpha' ? [{ kind: 'opaque' }] : [] }, beta: { accounts: [{ kind: 'opaque' }] } },
  })
  const accountReads: (() => void)[] = []
  const spy = requestSpy(store, {
    'flow/catalog': () => [ENTRY('comparison', 'Side by side')], 'agent/list': () => [], 'runtime/models': () => [],
    'runtime/account': params => new Promise(resolve => { accountReads.push(() => resolve({ accounts: (params as { runtime: string }).runtime === 'out' ? [] : [{ kind: 'opaque', label: 'Signed in' }], signInMethods: [] })) }),
    'flow/source': () => JSON.stringify(TEAM_START_POLICIES.comparison),
    'authoring/shape/render': params => ({ source: JSON.stringify((params as { policy: unknown }).policy), issues: [] }),
    'authoring/start/preview': params => {
      const input = params as { source: string; vars: Record<string, string> }
      const policy = JSON.parse(input.source)
      return previewOf({ ...emptyFlow('token'), compiled: { document: { format: 'agents', flow: policy }, bindings: [], problems: [] },
        seats: policy.roles.filter((r: { kind: string }) => r.kind === 'agent').flatMap((r: { id: string; uses: string[]; seats: { runtime: string }[]; count?: number }) => Array.from({ length: r.count ?? Math.max(1, r.seats.length) }, (_, index) => ({ role: r.id, index, agent: r.uses[0], reviews: false, isolate: true, plan: { winner: 0, candidates: [{ seat: { runtime: index === 0 ? 'alpha' : 'beta' }, runtimeName: 'Available agent', label: 'Available agent', state: 'taken', reason: null, fix: null }] } }))),
      }, { source: input.source, vars: input.vars })
    },
  })
  render(store, { kind: 'project', root: '/repo' }, { id: 'comparison' }, 'Fix the cart total')
  await settle()
  if (delayed) expect(button('Start Team').disabled).toBe(true)
  if (delayed) {
    expect(document.body.textContent).toContain('Checking which agents are signed in…')
    await act(async () => { accountReads.forEach(resolve => resolve()) })
  }
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="What should both try?"]')?.value).toBe('Fix the cart total')
  expect(document.querySelector('[aria-label="Configure Attempt A"]')?.textContent).toContain(`Agent ${first}`)
  expect(document.querySelector('[aria-label="Configure Attempt B"]')?.textContent).toContain(`Agent ${second}`)
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Configure Attempt A"]')!.click())
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Model for Attempt A"] [role="menuitemradio"]')?.disabled).toBe(false)
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Configure Attempt A"]')!.click())
  expect(button('Start Team').disabled).toBe(false)
  expect(spy.mock.calls.filter(call => call[0] === 'authoring/start/preview').at(-1)?.[1]).toMatchObject({ vars: { task: 'Fix the cart total' } })
})

it('shows a saved Flow from the catalogue at once and says what the wait is for', async () => {
  const store = new AppStore('ws://localhost:0/')
  let release!: (source: string) => void
  let answer!: (preview: FrontDoorPreview) => void
  const policy = (emptyFlow('t').compiled.document.format === 'agents' ? emptyFlow('t').compiled.document.flow : neverFlow()) as unknown as NonNullable<FlowEntry['policy']>
  requestSpy(store, { 'flow/catalog': () => [ENTRY('review', 'Review', { policy })], 'agent/list': () => [],
    'flow/source': () => new Promise<string>(resolve => { release = resolve }),
    'authoring/start/preview': () => new Promise<FrontDoorPreview>(resolve => { answer = resolve }),
  })
  render(store)
  await settle()
  act(() => rowFor('Review').click())
  await settle()
  const selected = () => document.querySelector('[aria-label="Selected Flow"]')!
  // The graph is the catalogue's; nothing waits on the host to draw it (blind test, round 10).
  expect(selected().textContent).not.toContain('Reading Flow')
  expect(selected().getAttribute('aria-busy')).toBeNull()
  expect(document.getElementById('team-start-reason')!.textContent).toBe('Reading the Flow…')
  await act(async () => release('version: 2\nname: Review\n'))
  expect(document.getElementById('team-start-reason')!.textContent).toBe('Checking which agents can take each step…')
  await act(async () => answer(previewOf(emptyFlow('token'))))
})

// Blind test round 16: the dialog showed two short "…" rows, then grew into
// the plan's drawing once the agents were checked, so it jumped. A known plan
// now holds its place with the same drawing while the check runs.
it('holds the plan’s drawing in place while its agents are checked', async () => {
  const store = new AppStore('ws://localhost:0/')
  let answer!: (preview: FrontDoorPreview) => void
  const base = emptyFlow('t').compiled.document.format === 'agents' ? emptyFlow('t').compiled.document.flow : neverFlow()
  const policy = { ...base, roles: [{ id: 'reviewer', kind: 'agent', uses: ['reviewer'], seats: [], isolate: false, grant: 'read', independentOf: [] }] } as unknown as NonNullable<FlowEntry['policy']>
  requestSpy(store, { 'flow/catalog': () => [ENTRY('review', 'Review', { policy })], 'agent/list': () => [],
    'flow/source': () => 'source',
    'authoring/start/preview': () => new Promise<FrontDoorPreview>(resolve => { answer = resolve }),
  })
  render(store)
  await settle()
  act(() => rowFor('Review').click())
  await settle()
  const plan = document.querySelector('section[aria-label="Who does what"]')
  expect(plan?.getAttribute('aria-busy')).toBe('true')
  expect(plan?.textContent).toContain('Choosing an agent…')
  // No short placeholder rows to be replaced by a taller form.
  expect(document.querySelector('[aria-label="Loading Team form"]')).toBeNull()
  // The selected card stays one line; the drawing is below, where the checked one goes.
  expect(document.querySelector('[aria-label="Selected Flow"] [data-slot="flow-graph"]')).toBeNull()
  await act(async () => answer(previewOf(emptyFlow('token'))))
  expect(document.querySelector('section[aria-label="Who does what"][aria-busy="true"]')).toBeNull()
})

// UX round 12-15: Side by side's pending plan drew the catalogue's two cards and a judge at a fixed height, then
// redrew as one card holding both attempts, no judge, at the form's own height.
it('keeps Side by side on its loading rows until the project check and agents are known', async () => {
  const { TEAM_START_POLICIES } = await import('../preview/team-start-fixture')
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, { 'flow/catalog': () => [ENTRY('comparison', 'Side by side', { policy: TEAM_START_POLICIES.comparison })], 'agent/list': () => [],
    'flow/source': () => new Promise<string>(() => {}),
  })
  render(store)
  await settle()
  act(() => rowFor('Side by side').click())
  await settle()
  const loading = document.querySelector('section[aria-label="Loading Team form"][aria-busy="true"]')
  expect(loading?.textContent).toContain('Attempt A')
  expect(loading?.textContent).toContain('Attempt B')
  expect(document.querySelector('[data-step="competitor"]')).toBeNull()
  expect(document.querySelector('[data-step="judge"]')).toBeNull()
})

it('keeps placeholder rows visible until the chosen form has loaded and explains disabled Start', async () => {
  const store = new AppStore('ws://localhost:0/')
  let release!: (source: string) => void
  requestSpy(store, { 'flow/catalog': () => [ENTRY('comparison', 'Side by side')], 'agent/list': () => [],
    'flow/source': () => new Promise<string>(resolve => { release = resolve }),
    'authoring/start/preview': () => { const flow = emptyFlow('token'); return previewOf({ ...flow, compiled: { ...flow.compiled, document: { format: 'agents', flow: { ...(flow.compiled.document.format === 'agents' ? flow.compiled.document.flow : neverFlow()), inputs: [{ id: 'task', label: 'Task' }] } } } }) },
  })
  render(store)
  await settle()
  act(() => rowFor('Side by side').click())
  await settle()
  expect(document.querySelector('[aria-label="Loading Team form"]')?.querySelectorAll('[data-slot="row"]').length).toBeGreaterThanOrEqual(2)
  const reason = document.getElementById('team-start-reason')!
  expect(reason.textContent).toContain('Reading the Flow')
  expect(reason.closest('[data-slot="dialog-footer"]')).not.toBeNull()
  expect(reason.closest('[data-slot="dialog-footer-navigation"]')).toBeNull()
  expect(button('Start Team').getAttribute('aria-describedby')).toBe(reason.id)
  await act(async () => release('source'))
  expect(document.querySelector('[aria-label="Loading Team form"]')).toBeNull()
  expect(button('Start Team').disabled).toBe(true)
  expect(document.body.textContent).toContain('Add a task first')
})

it.each([
  ['fallback task', 'x'.repeat(2001), '', 'The task is 1 character over the 2,000 limit.'],
  ['explicit Done when', 'Inspect the cart', 'x'.repeat(2001), 'Done when is 1 character over the 2,000 limit.'],
] as const)('points a plain Team’s over-limit %s to the field that needs correction', async (_case, initialTask, initialDone, message) => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, { 'flow/catalog': () => [], 'agent/list': () => [], 'worktree/list': () => [] })
  vi.spyOn(store, 'loadAgents').mockResolvedValue(undefined)
  act(() => root.render(<StoreProvider store={store}><FrontDoor context={{ kind: 'project', root: '/repo' }} initialPlain initialTask={initialTask} initialDone={initialDone} onClose={() => {}} onStarted={() => {}} /></StoreProvider>))
  await settle()
  const task = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="What should they do?"]')!
  const done = document.querySelector<HTMLInputElement>('input[aria-label="Done when · optional"]')!
  expect(button('Start Team').disabled).toBe(true)
  expect(document.getElementById('team-start-reason')?.textContent).toBe(message)
  const invalid = initialDone ? done : task
  const other = initialDone ? task : done
  expect(invalid.getAttribute('aria-invalid')).toBe('true')
  expect(other.getAttribute('aria-invalid')).toBeNull()
  const field = invalid.closest('[data-slot="form-field"]')!
  const mark = field.querySelector('[role="alert"]')!
  expect(mark.textContent).toBe('1 character over the 2,000 limit.')
  expect(mark.closest('[hidden]')).toBeNull()
  if (initialDone) {
    act(() => button('Completion and dry run').click())
    expect(document.getElementById('team-start-reason')?.textContent).toBe(message)
    act(() => button('Completion and dry run').click())
    expect(mark.closest('[hidden]')).toBeNull()
  }
  act(() => {
    const prototype = initialDone ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(invalid, 'Inspect the cart')
    invalid.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(button('Start Team').disabled).toBe(false)
  expect(field.querySelector('[role="alert"]')).toBeNull()
})

it('allows a long task when a plain Team has a valid explicit Done when', async () => {
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, { 'flow/catalog': () => [], 'agent/list': () => [], 'worktree/list': () => [] })
  vi.spyOn(store, 'loadAgents').mockResolvedValue(undefined)
  act(() => root.render(<StoreProvider store={store}><FrontDoor context={{ kind: 'project', root: '/repo' }} initialPlain initialTask={'x'.repeat(2001)} initialDone="The cause is documented" onClose={() => {}} onStarted={() => {}} /></StoreProvider>))
  await settle()
  expect(button('Start Team').disabled).toBe(false)
  expect(document.querySelector('[aria-invalid="true"]')).toBeNull()
  expect(document.body.textContent).not.toContain('over the 2,000 limit')
})


it('confirms every unreadable role separately and keeps those answers on a start retry', async () => {
  const store = new AppStore('ws://localhost:0/')
  const roles = ['reviewer', 'auditor']
  const asked: string[][] = []
  let tokens = 0, starts = 0
  const requests = requestSpy(store, {
    'flow/catalog': () => [ENTRY('review', 'Review')], 'agent/list': () => [], 'flow/source': () => 'source',
    'authoring/start/preview': params => {
      const independent = [...((params as { independent?: readonly string[] }).independent ?? [])]
      asked.push(independent)
      const pending = roles.filter(role => !independent.includes(role))
      return previewOf({ ...emptyFlow(pending.length ? null : `token-${++tokens}`), problems: pending.map(role => ({
        level: 'error', at: `roles.${role}`, text: `Treat ${role} as independent?`, confirm: { kind: 'independent', role, id: role },
      })) })
    },
    'flow/start-goal': () => { if (++starts === 1) throw new Error('Try this start again.'); return EXECUTION },
  })
  const { onStarted } = render(store, { kind: 'project', root: '/repo' }, undefined, 'Review the change')
  await settle()
  await act(async () => rowFor('Review').click())
  await settle()
  const answers = () => [...document.querySelectorAll<HTMLButtonElement>('button')].filter(one => one.textContent?.endsWith(': Yes') || one.textContent === 'Yes')
  expect(answers()).toHaveLength(2)
  await act(async () => answers().find(one => one.textContent === 'Reviewer: Yes')!.click())
  await settle()
  expect(asked.at(-1)).toEqual(['reviewer'])
  expect(button('Start Team').disabled).toBe(true)
  await act(async () => answers()[0]!.click())
  await settle()
  await act(async () => button('Start Team').click())
  await settle()
  expect(asked.at(-1)).toEqual(['reviewer', 'auditor'])
  expect(answers()).toHaveLength(0)
  expect(store.getSnapshot().frontDoor?.preview?.flow.token).toBe('token-2')
  await act(async () => button('Start Team').click())
  await settle()
  expect(requests).toHaveBeenLastCalledWith('flow/start-goal', expect.objectContaining({ token: 'token-2' }))
  expect(onStarted).toHaveBeenCalledWith(EXECUTION)
})

it('previews a plugin selection with the exact project pin and no agent seats', async () => {
  const store = new AppStore('ws://localhost:0/')
  const provider = { id: 'demo', name: 'Demo', contributionId: 'print', version: '1', revision: 4 }
  const pluginSource = { root: '/repo', id: 'print', plugin: 'demo', contributionId: 'print', revision: 4 }
  const flow = emptyFlow('token')
  const policy = { ...flow.compiled.document.flow as import('@harnessdesk/protocol').FlowPolicy,
    seed: { role: 'print', title: 'Print report' }, roles: [{ id: 'print', kind: 'job' as const, job: { plugin: 'demo', kind: 'print', input: {}, timeout: 30 } }] }
  const entry = ENTRY('print', 'Print', { origin: 'plugin', provider, policy })
  const request = requestSpy(store, {
    'flow/catalog': () => [entry], 'agent/list': () => [],
    'authoring/read': () => ({ pluginSource, source: 'exact source' }),
    'authoring/start/preview': () => previewOf({ ...flow, compiled: { ...flow.compiled, document: { format: 'agents', flow: policy } },
      hostSteps: [{ role: 'print', kind: 'job', plugin: 'demo', version: '1', available: true, description: 'Print report', input: {}, timeout: 30, unresolved: [] }] }, { source: 'exact source' }),
  })
  render(store, undefined, { id: entry.id, origin: 'plugin' })
  await settle()
  expect(request).toHaveBeenCalledWith('authoring/start/preview', expect.objectContaining({ source: 'exact source', pluginSource }))
  expect(document.body.textContent).toContain('Plugin · Demo')
  expect(store.getSnapshot().frontDoor?.preview?.flow.token).toBe('token')
  expect(document.body.textContent).toContain('Print report')
  expect(button('Start Team').disabled).toBe(false)
  const transport = store.transport as unknown as { handlers: { onNotification(notification: import('@harnessdesk/protocol').WireNotification): void } }
  await act(async () => transport.handlers.onNotification({ method: 'flow/catalog/changed', params: { revision: 5 } }))
  expect(store.getSnapshot().frontDoor?.preview).toBeNull()
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  expect(document.body.textContent).toContain('Choose the Flow again')
  expect(request.mock.calls.filter(([method]) => method === 'authoring/read')).toHaveLength(1)
})

it('preserves an unrelated project draft across plugin catalogue changes', async () => {
  const store = new AppStore('ws://localhost:0/')
  const entry = ENTRY('print', 'Project Print')
  requestSpy(store, {
    'flow/catalog': () => [entry], 'agent/list': () => [], 'flow/source': () => 'my local draft',
    'authoring/start/preview': () => previewOf(emptyFlow('token'), { source: 'my local draft' }),
  })
  render(store, undefined, { id: entry.id, origin: 'project' })
  await settle()
  const transport = store.transport as unknown as { handlers: { onNotification(notification: import('@harnessdesk/protocol').WireNotification): void } }
  await act(async () => { transport.handlers.onNotification({ method: 'flow/catalog/changed', params: { revision: 8 } }); await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  expect(document.body.textContent).not.toContain('Choose the Flow again')
  expect(store.getSnapshot().frontDoor?.preview?.source).toBe('my local draft')
})

it('chooses who sits on a plugin Flow for one Run: the pinned text travels unchanged with the seats, to the preview and to Start', async () => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store, 'modelsFor').mockResolvedValue([{ id: 'small', displayName: 'Small', hidden: false, reasoningLevels: [] }] as never)
  vi.spyOn(store, 'startModelFor').mockResolvedValue(null)
  const provider = { id: 'demo', name: 'Demo', contributionId: 'write', version: '1', revision: 4 }
  const pluginSource = { root: '/repo', id: 'write', plugin: 'demo', contributionId: 'write', revision: 4 }
  const policy: import('@harnessdesk/protocol').FlowPolicy = { version: 2, name: 'Write', inputs: [], rules: [], seed: { role: 'writer', title: 'Go' }, messaging: 'board-only', wait: 240,
    roles: [{ id: 'writer', kind: 'agent', uses: ['writer'], seats: [], isolate: false, grant: 'edit', independentOf: [] }] }
  const entry = ENTRY('write', 'Write', { origin: 'plugin', provider, policy })
  const plan = (runtime: string) => ({ id: 'writer', from: 'prefer' as const, winner: 0, blocked: null, ceiling: { level: 'edit' as const, hold: 'held' as const },
    candidates: [{ seat: { runtime }, label: runtime, runtimeName: runtime, state: 'taken' as const, reason: null, fix: null }] })
  let tokens = 0
  const request = requestSpy(store, {
    'flow/catalog': () => [entry], 'agent/list': () => [],
    'authoring/read': () => ({ pluginSource, source: 'exact source' }),
    'authoring/start/preview': params => {
      const { seats } = params as { seats?: Record<string, readonly import('@harnessdesk/protocol').FlowSeat[]> }
      return previewOf({ ...emptyFlow(`token-${++tokens}`), compiled: { document: { format: 'agents', flow: policy }, bindings: [], problems: [] },
        seats: [{ role: 'writer', index: 0, agent: 'writer', isolate: false, reviews: false, plan: plan(seats?.['writer']?.[0]?.runtime ?? 'alpha') }],
        ...(seats ? { overrides: { writer: { file: [], run: seats['writer']! } } } : {}) }, { source: 'exact source' })
    },
    'flow/start-goal': () => EXECUTION,
  })
  const { onStarted } = render(store, undefined, { id: entry.id, origin: 'plugin' })
  await settle()
  const configure = document.querySelector<HTMLButtonElement>('[aria-label^="Configure "]')!
  await act(async () => configure.click())
  const model = document.querySelector<HTMLButtonElement>('[aria-label^="Model for "]')!
  await act(async () => model.click())
  const choice = [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')].find(one => one.textContent?.includes('Small'))!
  await act(async () => choice.click())
  await settle()
  expect(document.body.textContent).not.toContain('Customize a copy')
  const seats = { writer: [{ runtime: 'alpha', model: 'small' }] }
  expect(request).toHaveBeenCalledWith('authoring/start/preview', expect.objectContaining({ source: 'exact source', pluginSource, seats }))
  expect(request.mock.calls.filter(([method]) => method === 'authoring/shape/render')).toHaveLength(0)
  await act(async () => button('Start Team').click())
  expect(request).toHaveBeenLastCalledWith('flow/start-goal', expect.objectContaining({ source: 'exact source', token: `token-${tokens}`, seats }))
  expect(onStarted).toHaveBeenCalled()
})

it('holds the check command still while the Team is starting', async () => {
  const store = new AppStore('ws://localhost:0/')
  const policy: import('@harnessdesk/protocol').FlowPolicy = { version: 2, name: 'Check', inputs: [], rules: [], seed: { role: 'verify', title: 'Go' }, messaging: 'board-only', wait: 240,
    roles: [{ id: 'verify', kind: 'check', check: { run: 'pnpm verify', exits: { '0': 'pass' }, otherwise: 'fail', timeout: 60 } }] }
  const source = 'version: 2\nname: Check\n'
  requestSpy(store, {
    'flow/catalog': () => [ENTRY('check', 'Check', { policy })], 'agent/list': () => [],
    'flow/source': () => source,
    'authoring/start/preview': () => previewOf({ ...emptyFlow('token'), compiled: { document: { format: 'agents', flow: policy }, bindings: [], problems: [] } }, { source }),
    'flow/start-goal': () => new Promise(() => {}),
  })
  render(store, undefined, { id: 'check' })
  await settle()
  const command = () => [...document.querySelectorAll<HTMLInputElement>('input')].find(one => one.value === 'pnpm verify')!
  expect(command().disabled).toBe(false)
  await act(async () => button('Start Team').click())
  expect(button('Starting…').disabled).toBe(true)
  expect(command().disabled).toBe(true)
})

/* --- Just a Team: choosing who sits --------------------------------------- */

const takenPlan = (agent: AgentEntry, over: Partial<import('@harnessdesk/protocol').SeatPlan> = {}): import('@harnessdesk/protocol').SeatPlan => ({
  id: agent.id, identity: { path: agent.path, origin: agent.origin, digest: agent.digest! }, from: 'prefer', winner: 0, blocked: null, ceiling: null,
  candidates: [{ seat: { runtime: 'alternate', model: 'small' }, label: 'Alternate runtime · Small model', runtimeName: 'Alternate runtime', state: 'taken', reason: null, fix: null }],
  ...over,
})

const seating = async (plans: () => unknown, agent: { models?: readonly unknown[]; start?: Promise<null> } = {}) => {
  const reviewer = teamAgent('reviewer', 'Reviewer', 'one')
  const store = new AppStore('ws://localhost:0/')
  requestSpy(store, { 'flow/catalog': () => [], 'agent/list': () => [reviewer], 'agent/seat/dry': plans, 'worktree/list': () => [] })
  vi.spyOn(store, 'loadAgents').mockResolvedValue(undefined)
  Object.assign(store.getSnapshot(), { runtimes: [{ id: 'alternate', presentation: { name: 'Alternate runtime' }, capabilities: {} }] })
  vi.spyOn(store, 'modelsFor').mockResolvedValue((agent.models ?? [{ id: 'small', displayName: 'Small model', hidden: false, supportsImages: false,
    reasoningLevels: [{ id: 'high', label: 'High' }] }]) as never)
  vi.spyOn(store, 'startModelFor').mockImplementation(() => agent.start ?? Promise.resolve(null))
  const start = vi.spyOn(store, 'startTeam').mockResolvedValue({ goal: { id: 'team' }, members: [] } as unknown as import('@harnessdesk/protocol').GoalView)
  vi.spyOn(store, 'teamAdd').mockResolvedValue({ id: 1 } as never)
  const seat = vi.spyOn(store, 'seatGoal').mockResolvedValue({} as never)
  vi.spyOn(store, 'openGoal').mockImplementation(() => {})
  render(store, { kind: 'project', root: '/repo' }, undefined, 'Review the project')
  await settle()
  await act(async () => rowFor('Just a Team').click())
  return { reviewer, seat, start }
}

const trigger = () => document.querySelector<HTMLButtonElement>('[aria-label="Configure Reviewer"]')!
const choiceIn = (group: string, label: string) => [...document.querySelectorAll<HTMLButtonElement>(`[role="group"][aria-label="${group}"] [role="menuitemradio"]`)]
  .find(one => one.querySelector('[data-menu-label]')?.textContent === label)!

it('Just a Team names what Automatic will take before anyone chooses', async () => {
  await seating(() => [takenPlan(teamAgent('reviewer', 'Reviewer', 'one'))])
  await act(async () => teamChoice('Reviewer')!.click())
  expect(trigger().textContent).toBe('Automatic: Alternate runtime · Small model')
})

it('Just a Team says Automatic is still being checked, not just “Automatic”', async () => {
  await seating(() => new Promise(() => {}))
  await act(async () => teamChoice('Reviewer')!.click())
  expect(trigger().textContent).toBe('Automatic: checking…')
})

it('Just a Team says why Automatic can take nothing', async () => {
  const plan = takenPlan(teamAgent('reviewer', 'Reviewer', 'one'), { winner: null,
    candidates: [{ seat: { runtime: 'alternate' }, label: 'Alternate runtime', runtimeName: 'Alternate runtime', state: 'passed', reason: { kind: 'signedOut' }, fix: null }] })
  await seating(() => [plan])
  await act(async () => teamChoice('Reviewer')!.click())
  expect(trigger().textContent).toBe('Automatic: nothing can run')
  expect(document.querySelector('[aria-label="Seat setup for Reviewer"]')?.textContent).toContain('Alternate runtime is signed out')
})

it('Just a Team says why Automatic is unknown when the check fails', async () => {
  await seating(() => { throw new Error('The desk did not answer.') })
  await act(async () => teamChoice('Reviewer')!.click())
  expect(trigger().textContent).toBe('Automatic: not known')
  expect(document.querySelector('[aria-label="Seat setup for Reviewer"]')?.textContent).toContain('The desk did not answer.')
})

it('one press opens agent, model and effort together, and each takes one more', async () => {
  const { reviewer, seat } = await seating(() => [takenPlan(teamAgent('reviewer', 'Reviewer', 'one'))])
  await act(async () => teamChoice('Reviewer')!.click())
  await act(async () => trigger().click())
  // No second box to open: the three lists are there, and Automatic in them says what it takes.
  expect(choiceIn('Runtime for Reviewer', 'Automatic: Alternate runtime · Small model')).toBeDefined()
  await act(async () => choiceIn('Runtime for Reviewer', 'Alternate runtime').click())
  await act(async () => choiceIn('Model for Reviewer', 'Small model').click())
  await act(async () => choiceIn('Effort for Reviewer', 'High').click())
  await act(async () => button('Start Team').click())
  expect(seat).toHaveBeenCalledWith({ goal: 'team', agent: 'reviewer', expected: expectedAgent(reviewer),
    seats: [{ runtime: 'alternate', model: 'small', effort: 'high' }] })
})

it('Just a Team ticks an agent from anywhere on its row, once', async () => {
  await seating(() => [])
  const name = () => [...document.querySelectorAll<HTMLElement>('[data-slot="row-title"]')].find(one => one.textContent === 'Reviewer')!
  await act(async () => name().click())
  expect(teamChoice('Reviewer')!.getAttribute('aria-checked')).toBe('true')
  await act(async () => name().closest<HTMLElement>('[data-slot="row"]')!.click())
  expect(teamChoice('Reviewer')!.getAttribute('aria-checked')).toBe('false')
  // The box itself still ticks once, not twice.
  await act(async () => teamChoice('Reviewer')!.click())
  expect(teamChoice('Reviewer')!.getAttribute('aria-checked')).toBe('true')
})

it('Just a Team says how far over the task is, as it is typed', async () => {
  await seating(() => [])
  const field = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="What should they do?"]')!
  const type = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), value)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
  const said = () => document.querySelector('#team-start-reason')?.textContent
  const under = () => field().closest('[data-slot="form-field"]')!.querySelector('[role="alert"]')?.textContent
  await type('x'.repeat(2001))
  expect(under()).toBe('1 character over the 2,000 limit.')
  expect(said()).toBe('The task is 1 character over the 2,000 limit.')
  await type('x'.repeat(3250))
  expect(under()).toBe('1,250 characters over the 2,000 limit.')
  expect(said()).toBe('The task is 1,250 characters over the 2,000 limit.')
  await type('x'.repeat(2000))
  expect(under()).toBeUndefined()
})

it('says the model is not known where the agent cannot say which it starts with', async () => {
  const unnamed = takenPlan(teamAgent('reviewer', 'Reviewer', 'one'), {
    candidates: [{ seat: { runtime: 'alternate' }, label: 'Alternate runtime', runtimeName: 'Alternate runtime', state: 'taken', reason: null, fix: null }] })
  await seating(() => [unnamed], { models: [] })
  await act(async () => teamChoice('Reviewer')!.click())
  expect(trigger().textContent).toBe('Automatic: Alternate runtime · model not known')
  await act(async () => trigger().click())
  expect(choiceIn('Runtime for Reviewer', 'Automatic: Alternate runtime · model not known')).toBeDefined()
  // Picked by name, it cannot say either, and Automatic still says the same of itself.
  await act(async () => choiceIn('Runtime for Reviewer', 'Alternate runtime').click())
  expect(trigger().textContent).toBe('Alternate runtime · model not known')
  expect(choiceIn('Runtime for Reviewer', 'Automatic: Alternate runtime · model not known')).toBeDefined()
})

it('does not call a model unknown while the agent is still being asked', async () => {
  const unnamed = takenPlan(teamAgent('reviewer', 'Reviewer', 'one'), {
    candidates: [{ seat: { runtime: 'alternate' }, label: 'Alternate runtime', runtimeName: 'Alternate runtime', state: 'taken', reason: null, fix: null }] })
  await seating(() => [unnamed], { models: [], start: new Promise(() => {}) })
  await act(async () => teamChoice('Reviewer')!.click())
  expect(trigger().textContent).toBe('Automatic: Alternate runtime')
})
