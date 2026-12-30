import { runFixture } from '../../preview/run-view-fixture'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { CeilingLevel, FlowAgentRole, FlowPolicy, FlowPolicyRole, FlowPolicyRule, SeatCeiling } from '@harnessdesk/protocol'

import { flowDrawing } from '../../lib/flow-drawing'
import { FLOW_CARD_H, FLOW_MARGIN, FLOW_ROW_GAP, flowLayout } from '../../lib/flow-layout'
import { flowModel } from '../../lib/flow-model'
import { FlowRoleConfiguration } from './FlowGraph'
import { FlowGraph } from './DesktopFlow'
import { canvasDOM } from '../../test/flow-canvas-dom'

// The real drawing, with its calls counted, so a test can see how often a page asks for one.
vi.mock('../../lib/flow-drawing', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/flow-drawing')>()
  return { ...real, flowDrawing: vi.fn(real.flowDrawing) }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  canvasDOM()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await import('./FlowCanvas/Engine')
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks(); vi.unstubAllGlobals()
})

const agent = (id: string, grant: CeilingLevel = 'read', over: Partial<FlowAgentRole> = {}): FlowAgentRole => ({
  id, kind: 'agent', uses: [`${id}-agent`], seats: [], isolate: false, grant, independentOf: [], ...over,
})
const check = (id: string, run: string): FlowPolicyRole => ({ id, kind: 'check', check: { run, timeout: 300, exits: { 0: 'pass' }, otherwise: 'fail' } })
const person = (id: string, outcomes: readonly string[]): FlowPolicyRole => ({ id, kind: 'person', outcomes })
const rule = (id: string, on: string, to: string, every?: readonly string[]): FlowPolicyRule => ({
  id, on, ...(every ? { when: { every } } : {}), then: { role: to, title: `Open ${to}` },
})
const policy = (roles: readonly FlowPolicyRole[], rules: readonly FlowPolicyRule[], over: Partial<FlowPolicy> = {}): FlowPolicy => ({
  version: 2, name: 'Write, review, land', inputs: [], roles, rules, seed: { role: roles[0]!.id, title: 'Go' }, messaging: 'board-only', wait: 240, ...over,
})

const blueprint = () => policy(
  [agent('write', 'edit'), check('check', 'pnpm verify'), agent('review', 'read', { count: 3 }), check('land', 'gh pr merge'), agent('fix', 'edit'), person('you', ['merged', 'dropped'])],
  [
    rule('r1', 'write', 'check'),
    rule('r2', 'check', 'review', ['passes']),
    rule('r3', 'review', 'land', ['approve']),
    rule('r4', 'review', 'fix', ['request-changes']),
    rule('r5', 'fix', 'check'),
    rule('r6', 'land', 'you', ['landed']),
  ],
)

const ran = (level: CeilingLevel, hold: SeatCeiling['hold']): SeatCeiling => ({ level, hold })
const draw = async (flow: FlowPolicy, ceilings?: ReadonlyMap<string, SeatCeiling>) => {
  const model = flowModel(flow, ceilings ? { ceilings } : {})
  await act(async () => root.render(<FlowGraph model={model} />))
  return model
}
const stepsOf = () => [...container.querySelectorAll<HTMLElement>('[data-slot="flow-step"]')]
const nodeOf = (id: string) => container.querySelector<HTMLElement>(`[data-flow-node="${id}"]`)!
/** What a card says under its name. */
const lineOf = (id: string) => container.querySelector<HTMLElement>(`[data-step="${id}"] [data-slot="flow-step-line"]`)!
const stateOf = (id: string) => lineOf(id).querySelector<HTMLElement>('[data-slot="state-mark"]')

it('draws a card for each step, in the model\'s order, each saying what it is, its name and its one line', async () => {
  await draw(blueprint(), new Map([['write', ran('edit', 'asked')]]))
  const steps = stepsOf()
  expect(steps.map((step) => step.dataset['step'])).toEqual(['write', 'check', 'review', 'land', 'fix', 'you'])
  expect(steps.map((step) => step.dataset['kind'])).toEqual(['agent', 'check', 'agent', 'check', 'agent', 'person'])
  expect(steps[0]!.textContent).toContain('Write')
  expect(steps[0]!.textContent).toContain('Edit · asked, not enforced')
  expect(steps[1]!.textContent).toContain('pnpm verify')
  expect(steps[5]!.textContent).toContain('Planned decision')
  expect(steps[5]!.textContent).not.toContain('merged')
})

it('uses plain neutral canonical kind marks in one stable header slot', async () => {
  await draw(blueprint())
  const steps = stepsOf()
  expect(steps.every(step => step.querySelector('[data-slot="flow-node-mark"]'))).toBe(true)
  expect(steps.every(step => !step.querySelector('[data-slot="icon-tile"], [data-tint]'))).toBe(true)
  for (const step of steps) {
    const icon = step.dataset.kind === 'agent' ? 'bot' : step.dataset.kind === 'check' ? 'square-terminal' : 'user'
    expect(step.querySelector(`[data-slot="flow-node-mark"] .lucide-${icon}`)).not.toBeNull()
  }
})

it('puts every card, line and word where the drawing for this pane says, at full size', async () => {
  const { model } = await inPane(1100)
  const drawing = flowDrawing(model, 1100)
  for (const { id, box } of drawing.nodes) {
    const { left, top, width, height } = nodeOf(id).style
    expect([left, top, width, height]).toEqual([box.x, box.y, box.w, box.h].map(size => `${size}px`))
  }
  expect(container.querySelectorAll('[data-flow-line]')).toHaveLength(drawing.edges.length)
  // Nothing is scaled down to fit: a drawing that is too wide folds onto another line instead.
  expect(container.querySelector('[data-slot="flow-drawing"]')!.innerHTML).not.toContain('scale(')
})

it('fans a step that opens several seats into cards behind the front one, which assistive technology skips', async () => {
  await draw(blueprint())
  const behind = nodeOf('review').querySelectorAll('[data-behind]')
  expect(behind).toHaveLength(2)
  expect([...behind].every((one) => one.getAttribute('aria-hidden') === 'true')).toBe(true)
  expect(nodeOf('write').querySelectorAll('[data-behind]')).toHaveLength(0)
})

it('draws the merged rules as lines, loops included, each with its arrow', async () => {
  await draw(blueprint())
  const lines = [...container.querySelectorAll<SVGGElement>('[data-flow-line]')]
  expect(lines.map(line => `${line.dataset.flowLine}:${line.dataset.kind}`).sort()).toEqual([
    'check>review:forward', 'fix>check:loop', 'land>you:forward', 'review>fix:loop', 'review>land:forward', 'write>check:forward',
  ])
  for (const line of lines) expect(line.querySelectorAll('path[data-head]')).toHaveLength(1)
})

it('says the outcome word of a rule on its line, in words and whole on hover', async () => {
  await draw(blueprint())
  const words = [...container.querySelectorAll<HTMLElement>('[data-slot="flow-word"]')]
  // Only where the word decides something: a step with one way on needs none.
  expect(words.map(word => word.textContent).sort()).toEqual(['approve', 'request changes'])
  // A condition is a phrase, not a chip: plain words on the line, which stops short of them.
  expect(words.every(word => word.querySelector('[data-slot="chip"], svg') === null)).toBe(true)
  expect(words.every(word => word.title === word.textContent)).toBe(true)
  expect(container.querySelectorAll('mask rect')).toHaveLength(words.length + 1)
})

it('runs the way back and its word under the cards', async () => {
  const flow = policy([agent('write'), agent('review')], [rule('r1', 'write', 'review'), rule('r2', 'review', 'write', ['request-changes or approve with findings left open'])])
  await inPane(1100, 'below', flow)
  const cardBottom = Math.max(...['write', 'review'].map(id => parseFloat(nodeOf(id).style.top) + parseFloat(nodeOf(id).style.height)))
  const word = container.querySelector<HTMLElement>('[data-slot="flow-word"]')!
  expect(parseFloat(word.style.top) - parseFloat(word.style.height) / 2).toBeGreaterThan(cardBottom)
})

it('draws no word for a rule nothing guards', async () => {
  await draw(policy([agent('write'), agent('review')], [rule('r1', 'write', 'review')]))
  expect(container.querySelectorAll('[data-slot="flow-word"]')).toHaveLength(0)
})

it('exposes both the drawing and the step list to assistive technology', async () => {
  await draw(blueprint())
  const drawing = container.querySelector('[data-slot="flow-drawing"]')!
  expect(drawing.getAttribute('role')).toBe('group')
  expect(drawing.getAttribute('aria-label')).toBe('Write, review, land')
  expect(drawing.closest('[aria-hidden="true"]')).toBeNull()
  expect(container.querySelector('[data-slot="flow-list"]')?.closest('[aria-hidden="true"]')).toBeNull()
})

it('lists every step and says what each is, so a screen reader reaches what the drawing shows', async () => {
  await draw(blueprint(), new Map([['write', ran('edit', 'held')]]))
  const steps = container.querySelector<HTMLElement>('section[aria-label="Steps"]')!
  const rows = [...steps.querySelectorAll('[data-slot="list-row"]')]
  expect(rows).toHaveLength(6)
  expect(rows[0]!.textContent).toContain('Write')
  expect(rows[0]!.textContent).toContain('Agent')
  expect(rows[0]!.textContent).toContain('Edit')
  expect(rows[1]!.textContent).toContain('Check')
  expect(rows[1]!.textContent).toContain('pnpm verify')
  expect(rows[2]!.textContent).toContain('3 at once')
  expect(rows[5]!.textContent).toContain('Person')
})

it('lists every rule as a sentence, loops included, in the order the file wrote them', async () => {
  await draw(blueprint())
  const rules = container.querySelector<HTMLElement>('section[aria-label="Rules"]')!
  const rows = [...rules.querySelectorAll('[data-slot="row"]')]
  expect(rows.map((row) => row.querySelector('[data-slot="row-title"]')!.textContent)).toEqual([
    'Write → Check', 'Check → Review', 'Review → Land', 'Review → FixLoops back', 'Fix → CheckLoops back', 'Land → You',
  ])
  expect(rows[0]!.textContent).toContain('Whatever the outcome')
  expect(rows[1]!.textContent).toContain('When every answer says passes')
  expect(rows[3]!.textContent).toContain('When every answer says request-changes')
})

it('says so when a Flow has no rule, instead of an empty list', async () => {
  await draw(policy([agent('write')], []))
  const rules = container.querySelector<HTMLElement>('section[aria-label="Rules"]')!
  expect(rules.textContent).toContain('No rules')
})

it('draws a Flow with no steps as a sentence and nothing else', async () => {
  await act(async () => root.render(<FlowGraph model={flowModel({ ...policy([agent('x')], []), roles: [] })} />))
  expect(container.querySelector('[data-slot="flow-step"]')).toBeNull()
  expect(container.textContent).toContain('This Flow has no steps')
})

it('lays a Flow out once for the model and the width it was given, however often the window draws it again', async () => {
  const model = flowModel(blueprint())
  vi.mocked(flowDrawing).mockClear()
  await act(async () => root.render(<FlowGraph model={model} />))
  await act(async () => root.render(<FlowGraph model={model} />))
  await act(async () => root.render(<FlowGraph model={model} />))
  expect(flowDrawing).toHaveBeenCalledTimes(1)
  await act(async () => root.render(<FlowGraph model={flowModel(blueprint())} />))
  expect(flowDrawing).toHaveBeenCalledTimes(2)
})

it('keeps two drawings on one page independent, each cutting its lines with its own mask', async () => {
  await act(async () => root.render(<><FlowGraph model={flowModel(blueprint())} /><FlowGraph model={flowModel(blueprint())} /></>))
  const ids = [...container.querySelectorAll('mask')].map(mask => mask.id)
  expect(ids).toHaveLength(2)
  expect(new Set(ids).size).toBe(2)
})

it('draws a Flow from the position its file gave, and says nothing about it', async () => {
  const model = await draw(policy(
    [agent('write'), agent('review')],
    [rule('r1', 'write', 'review')],
    { layout: { positions: { write: { x: 300, y: 40 }, review: { x: 40, y: 40 } } } },
  ))
  expect(parseFloat(nodeOf('write').style.left)).toBeGreaterThan(parseFloat(nodeOf('review').style.left))
  expect(container.textContent).not.toContain('layout')
  expect(model.positions['write']).toEqual({ x: 300, y: 40 })
})

it('draws recorded Run state with plain runtime marks, accessible seat counts, duration and a counted route', async () => {
  const model = flowModel(blueprint())
  const overlay = {
    steps: new Map([
      ['write', { state: 'done' as const, runs: 1, durationMs: 660_000, since: null, line: 'published', seats: ['alpha'] }],
      ['review', { state: 'done' as const, runs: 1, durationMs: 360_000, since: null, line: 'changes', seats: ['beta', 'gamma'] }],
      ['fix', { state: 'working' as const, runs: 1, durationMs: 0, since: 1000, line: null, seats: ['alpha'] }],
      ['land', { state: 'future' as const, runs: 0, durationMs: null, since: null, line: null, seats: [] }],
    ]),
    rules: new Map([['r4', { count: 1, current: true }]]),
  }
  const select = vi.fn()
  await act(async () => root.render(<FlowGraph model={model} overlay={overlay} now={121000} selectedStep="fix" onSelectStep={select}
    faces={new Map([['alpha', <span>Alpha mark</span>], ['beta', <span>Beta mark</span>], ['gamma', <span>Gamma mark</span>]])}
    doing={new Map([['alpha', 'Editing src/retry.ts']])} />))
  const write = container.querySelector('[data-step="write"]')!
  const future = container.querySelector('[data-step-row="land"] [data-slot="list-row-trail"]')!
  expect(future.textContent).toBe('Not reached')
  expect(write.getAttribute('data-state')).toBe('done')
  // A step says how it ended, not only that it did.
  expect(stateOf('write')!.dataset.state).toBe('done')
  expect(lineOf('write').textContent).toBe('Published · 11m')
  expect(write.querySelector('[data-slot="flow-node-mark"]')?.textContent).toContain('Alpha mark')
  const review = container.querySelector('[data-step="review"]')!
  expect(review.querySelector('[data-slot="flow-node-mark"]')?.textContent).toBe('Beta markGamma mark')
  expect(nodeOf('review').querySelectorAll('[data-behind]')).toHaveLength(2)
  expect([...container.querySelectorAll('[data-slot="flow-step"]')].every(step => !step.querySelector('[data-slot="icon-tile"], [data-tint]'))).toBe(true)
  // The accessible Steps list retains the individual recorded Seat marks.
  expect(container.querySelector('[data-step-row="review"]')?.textContent).toContain('Beta mark')
  expect(container.querySelector('[data-step-row="review"]')?.textContent).toContain('Gamma mark')
  const fix = container.querySelector('[data-step="fix"]')!
  expect(stateOf('fix')!.dataset.state).toBe('working')
  expect(lineOf('fix').textContent).toBe('Working · 2m')
  // What it is doing is one hover away on the card, and a sentence in the list.
  expect(stateOf('fix')!.title).toBe('Working · 2m\nEditing src/retry.ts')
  expect(fix.getAttribute('data-selected')).toBe('true')
  expect(lineOf('land').textContent).toBe('Not started')
  expect(container.querySelector('[data-step="land"] [data-slot="flow-node-mark"]')).toBeNull()
  const route = container.querySelector<SVGGElement>('[data-flow-line="review>fix"]')!
  expect(route.dataset.state).toBe('travelled')
  expect(route.dataset.current).toBe('true')
  expect(container.querySelector('[data-slot="flow-baton"]')).not.toBeNull()
  // Once is what a line that was taken already says; only a repeat needs a number.
  expect(container.textContent).not.toContain('request changes ×')
  act(() => (container.querySelector('section[aria-label="Steps"] button') as HTMLButtonElement).click())
  expect(select).toHaveBeenCalledWith('write')
})

it('the list carries waiting, repeat counts and unknown duration; agent words are sanitized', async () => {
  const model = flowModel(blueprint())
  await act(async () => root.render(<FlowGraph model={model} overlay={{ rules: new Map(), steps: new Map([
    ['you', { state: 'waiting', runs: 1, durationMs: null, since: null, line: 'merged · dropped', seats: [] }],
    ['write', { state: 'done', runs: 2, durationMs: null, since: null, line: '<script>bad()</script><b>published</b>', seats: [] }],
  ]) }} />))
  expect(stateOf('you')!.dataset.state).toBe('needs')
  expect(lineOf('you').textContent).toBe('Needs you')
  expect(lineOf('write').textContent).toBe('Published · ×2')
  const list = container.querySelector('[data-slot="flow-list"]')!
  expect(list.querySelector('[data-step-row="you"]')?.textContent).toContain('Choices: merged or dropped')
  expect(list.querySelector('[data-step-row="you"] [data-slot="chip"][data-tone="warning"]')?.textContent).toBe('Waiting for you')
  expect(list.querySelector('[data-step-row="write"] [title="Time not recorded"]')?.textContent).toBe('—')
  expect(list.textContent).toContain('2 runs')
  expect(list.querySelector('[data-step-row="write"] [data-slot="list-row-trail"]')?.textContent).toBe('Published— · 2 runs')
  expect(container.textContent).not.toContain('<script>')
  expect(container.querySelector('script')).toBeNull()
})


it('draws no duration for a step that has not yet spent any time, rather than 0ms', async () => {
  const model = flowModel(blueprint())
  await act(async () => root.render(<FlowGraph model={model} overlay={{ rules: new Map(), steps: new Map([
    ['you', { state: 'waiting', runs: 1, durationMs: 0, since: null, line: 'merged · dropped', seats: [] }],
    ['write', { state: 'done', runs: 1, durationMs: 660_000, since: null, line: 'published', seats: [] }],
  ]) }} />))
  expect(lineOf('you').textContent).toBe('Needs you')
  expect(lineOf('write').textContent).toBe('Published · 11m')
})

it('marks command steps with terminals in the blueprint drawing and catalogue list', async () => {
  await draw(blueprint())
  for (const id of ['check', 'land']) {
    expect(container.querySelector(`[data-step="${id}"] .lucide-square-terminal`)).not.toBeNull()
    expect(container.querySelector(`[data-step-row="${id}"] .lucide-square-terminal`)).not.toBeNull()
    expect(container.querySelector(`[data-step="${id}"] .lucide-check`)).toBeNull()
  }
})

it('says what a working step is doing on hover and in the list, sanitized', async () => {
  const model = flowModel(blueprint(), { ceilings: new Map([['fix', ran('edit', 'held')]]) })
  const live = { state: 'working' as const, runs: 1, durationMs: 0, since: null, line: null, seats: ['alpha'] }
  const render = async (doing: string | null) => act(async () => root.render(<FlowGraph model={model}
    overlay={{ rules: new Map(), steps: new Map([['fix', live]]) }} doing={new Map([['alpha', doing]])} />))
  const row = () => container.querySelector('[data-step-row="fix"]')!
  await render('<script>bad()</script>Editing <b>src/retry.ts</b>')
  expect(stateOf('fix')!.title).toBe('Working\nEditing src/retry.ts')
  expect(row().textContent).toContain('retry.ts · Editing src/retry.ts')
  expect(container.textContent).not.toContain('bad()')
  expect(container.querySelector('script')).toBeNull()
  await render('Read src/checkout.ts')
  expect(stateOf('fix')!.title).toBe('Working\nRead src/checkout.ts')
  expect(row().textContent).toContain('Read src/checkout.ts')
  expect(row().textContent).not.toContain('retry.ts')
  await render(null)
  expect(stateOf('fix')!.title).toBe('Working')
  expect(row().textContent).not.toContain('Read src/checkout.ts')
  // The card's own line stays the state through all of it, so nothing on the drawing jumps as an agent works.
  expect(lineOf('fix').textContent).toBe('Working')
})

it('updates and clears the accessible doing sentence while the same step remains working', async () => {
  const model = flowModel(blueprint())
  const overlay = { rules: new Map(), steps: new Map([['fix', { state: 'working' as const, runs: 1, durationMs: 0, since: 1000, line: null, seats: ['alpha'] }]]) }
  const render = async (doing: string | null) => act(async () => root.render(<FlowGraph model={model} overlay={overlay} doing={new Map([['alpha', doing]])} />))
  await render('Editing src/retry.ts')
  expect(container.querySelector('[data-step-row="fix"]')!.textContent).toContain('Editing src/retry.ts')
  await render('Read src/checkout.ts')
  expect(container.querySelector('[data-step-row="fix"]')!.textContent).toContain('Read src/checkout.ts')
  expect(container.querySelector('[data-step-row="fix"]')!.textContent).not.toContain('retry.ts')
  await render(null)
  expect(container.querySelector('[data-step-row="fix"]')!.textContent).not.toContain('Read src/checkout.ts')
})


it('shows an ended unfinished step as Stopped without activity, completion, motion or glow', async () => {
  const overlay = { rules: new Map([['r4', { count: 1, current: false }]]), steps: new Map([
    ['fix', { state: 'stopped' as const, runs: 1, durationMs: 120000, since: null, line: null, seats: ['alpha'] }],
  ]) }
  const model = flowModel(blueprint())
  const render = async (now: number) => act(async () => root.render(<FlowGraph model={model} overlay={overlay} now={now} doing={new Map([['alpha', 'Editing src/retry.ts']])} />))
  await render(500000)
  const fix = container.querySelector('[data-step="fix"]')!
  expect(fix.getAttribute('data-state')).toBe('stopped')
  expect(lineOf('fix').textContent).toBe('Stopped · 2m')
  expect(stateOf('fix')!.dataset.state).toBe('quiet')
  expect(stateOf('fix')!.title).toBe('Stopped · 2m')
  expect(container.querySelector('[data-slot="flow-baton"]')).toBeNull()
  await render(900000)
  expect(lineOf('fix').textContent).toBe('Stopped · 2m')
})


it('shows a person waiting for evidence as Waiting without asking for another answer', async () => {
  const overlay = { rules: new Map(), steps: new Map([
    ['you', { state: 'blocked' as const, runs: 1, durationMs: 60000, since: null, line: 'merged', seats: [] }],
  ]) }
  await act(async () => root.render(<FlowGraph model={flowModel(blueprint())} overlay={overlay} />))
  expect(lineOf('you').textContent).toBe('Waiting · 1m')
  expect(stateOf('you')!.dataset.state).toBe('quiet')
  expect(stateOf('you')!.title).toContain('Waiting for evidence')
})

it('keeps explanations on unknown readings of an unconfirmed check',async ()=>{
 const model=flowModel(blueprint())
 await act(async ()=>root.render(<FlowGraph model={model} overlay={{rules:new Map(),steps:new Map([
  ['check',{state:'blocked',runs:null,durationMs:null,since:null,line:null,seats:[]}],
 ])}}/>))
 const readings=container.querySelector('[data-step-row="check"] [data-slot="list-row-trail"]')!
 expect(readings.querySelector('[title="Time not recorded"]')?.textContent).toBe('—')
 expect(readings.querySelector('[title="Run count unavailable"]')?.textContent).toBe('—')
})

it('keeps check Steps marked by a plain terminal when no Agent is seated', async () => {
 await draw(policy([check('verify','pnpm test')], []))
 expect(container.querySelector('[data-step-row="verify"] [data-slot="flow-row-mark"] .lucide-square-terminal')).not.toBeNull()
 expect(container.querySelector('[data-step-row="verify"] [data-slot="icon-tile"]')).toBeNull()
})

it('draws a Flow that is only read without the canvas: nothing to drag, zoom or connect', async () => {
  await act(async () => root.render(<FlowGraph model={flowModel(blueprint())} />))
  expect(container.querySelector('[data-slot="flow-canvas"], .react-flow')).toBeNull()
  expect(container.querySelector('[data-slot="flow-drawing"] button')).toBeNull()
})

it('selects a Run step through its card as well as the accessible list', async () => {
  const select = vi.fn()
  await act(async () => root.render(<FlowGraph model={flowModel(blueprint())} selectedStep="check" onSelectStep={select} />))
  const card = container.querySelector<HTMLButtonElement>('[data-step="check"] button')!
  expect(card.getAttribute('aria-pressed')).toBe('true')
  expect(card.getAttribute('aria-label')).toBe('Check, pnpm verify')
  act(() => card.click())
  expect(select).toHaveBeenCalledWith('check')
})

it('a hidden text alternative keeps screen-reader selection without invisible tab stops', async () => {
  const select = vi.fn()
  await act(async () => root.render(<FlowGraph model={flowModel(blueprint())} listPlacement="summary" onSelectStep={select} />))
  const rows = [...container.querySelectorAll<HTMLButtonElement>('[data-slot="flow-list"] button')]
  expect(rows).toHaveLength(6)
  expect(rows.every(row => row.tabIndex === -1)).toBe(true)
  act(() => rows[1]!.click())
  expect(select).toHaveBeenCalledWith('check')
})

it('a drawing beside the form that sets it stays out of the Tab order', async () => {
  await act(async () => root.render(<FlowGraph model={flowModel(blueprint())} tabStops={false} onSelectStep={vi.fn()} onSelectRule={vi.fn()} />))
  const stops = [...container.querySelectorAll<HTMLElement | SVGElement>('[data-slot="flow-drawing"] :is(button, [role="button"])')]
  expect(stops).toHaveLength(12)
  expect(stops.every(stop => stop.tabIndex === -1)).toBe(true)
})

/** The graph's own pane decides, not the window: 500px is a narrow one and 1100px a wide one. */
const inPane = async (width: number, listPlacement: 'below' | 'summary' = 'below', flow: Parameters<typeof flowModel>[0] = blueprint()) => {
  vi.restoreAllMocks(); vi.unstubAllGlobals()
  canvasDOM({ graphWidth: width })
  const model = flowModel(flow)
  await act(async () => root.render(<FlowGraph model={model} listPlacement={listPlacement} />))
  return { model, list: container.querySelector<HTMLElement>('[data-slot="flow-list"]')! }
}

it.each([500, 1100])('folds the drawing to a pane of %ipx, with every step inside it', async width => {
  await inPane(width)
  const right = Math.max(...stepsOf().map(step => { const { left, width: wide } = step.closest<HTMLElement>('[data-flow-node]')!.style; return parseFloat(left) + parseFloat(wide) }))
  expect(stepsOf()).toHaveLength(6)
  expect(right).toBeLessThanOrEqual(width)
  // A narrow pane takes more lines, never smaller cards.
  expect(new Set(stepsOf().map(step => step.closest<HTMLElement>('[data-flow-node]')!.style.height)).size).toBe(1)
})

it('lists the steps under the drawing, or keeps them only as its text alternative', async () => {
  expect((await inPane(1100, 'below')).list.classList.contains('sr-only')).toBe(false)
  const { list } = await inPane(1100, 'summary')
  expect(list.dataset.placement).toBe('summary')
  expect(list.classList.contains('sr-only')).toBe(true)
  expect(list.querySelector('section[aria-label="Steps"]')?.textContent).toContain('Write')
})


it('replaces ordinary node contents with configuration controls without nesting card buttons', async () => {
  const configure = vi.fn(), select = vi.fn()
  await act(async () => root.render(<FlowGraph model={flowModel(blueprint())} onSelectStep={select}
    stepContent={new Map([['write', <button type="button" onClick={configure}>Configure writer</button>]])} />))
  const step = container.querySelector('[data-step="write"]')!
  expect(step.textContent).toBe('Configure writer')
  expect(step.querySelector('[data-slot="icon-tile"]')).toBeNull()
  const control = step.querySelector('button')!
  expect(control.parentElement?.closest('button')).toBeNull()
  act(() => control.click())
  expect(configure).toHaveBeenCalledOnce()
  expect(select).not.toHaveBeenCalled()
  expect(container.querySelector('section[aria-label="Steps"]')?.textContent).toContain('Write')
  expect(container.querySelector('[data-step="check"]')?.textContent).toContain('pnpm verify')
})

it('measures requested card height and scales vertical pitch and fan boxes with it', async () => {
  const model = flowModel(blueprint()), height = 194
  await act(async () => root.render(<FlowGraph model={model} cardHeight={height} showControls={false} stepContent={new Map([['write', <button>Configure</button>]])} />))
  await act(async () => { await vi.waitFor(() => expect(container.querySelector('.react-flow__node')).not.toBeNull()) })
  const layout = flowLayout(model), scale = (height + FLOW_ROW_GAP) / (FLOW_CARD_H + FLOW_ROW_GAP)
  for (const node of layout.nodes) {
    const card = container.querySelector<HTMLElement>(`.react-flow__node[data-id="${node.id}"]`)!
    expect(card.style.height).toBe(`${height}px`)
    expect(card.style.transform).toContain(`,${node.box.y * scale}px)`)
  }
  expect(container.querySelector<HTMLElement>('[data-behind]')?.style.height).toBe(`${height}px`)
})

it('selects natural-language rules from the drawing and the accessible Rules list', async () => {
  const select = vi.fn()
  await act(async () => root.render(<FlowGraph model={flowModel(blueprint())} selectedRule="r4" onSelectRule={select} />))
  const edge = container.querySelector<SVGPathElement>('[data-flow-edge-id="check>review"]')!
  expect(edge.getAttribute('aria-label')).toBe('Check to Review: passes')
  act(() => edge.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(select).toHaveBeenCalledWith('r2')
  act(() => edge.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(select).toHaveBeenCalledTimes(2)
  const row = container.querySelector<HTMLButtonElement>('[data-rule="r4"]')!
  expect(row.getAttribute('aria-pressed')).toBe('true')
  expect(row.textContent).toContain('request-changes')
  act(() => row.click())
  expect(select).toHaveBeenCalledWith('r4')
  expect(container.querySelector('[data-flow-line="review>fix"]')?.getAttribute('data-selected')).toBe('true')
  expect(container.querySelector('[data-flow-edge-id="review>fix"]')?.getAttribute('aria-pressed')).toBe('true')
})

it('keeps each role seat instructions, runtime control and refusal in one configuration group', async () => {
  const configure = vi.fn()
  const recover = vi.fn()
  await act(async () => root.render(<FlowRoleConfiguration label="Writer agents" seats={[
    { key: 'writer-0', title: 'Writes', mark: <span>Agent mark</span>, instructions: 'Implementation notes',
      control: <><button onClick={configure}>Configure runtime</button><button onClick={recover}>Use Runtime Beta</button></>, problem: 'This runtime is signed out.', badge: <span>Fresh each round</span> },
  ]} />))
  const group = container.querySelector('[data-slot="team-role-configuration"]')!
  expect(group.getAttribute('aria-label')).toBe('Writer agents')
  const seat = group.querySelector('[data-slot="team-role-seat"]')!
  expect(seat.textContent).toContain('Writes')
  expect(seat.textContent).toContain('Implementation notes')
  const issues = seat.querySelectorAll('[data-slot="issue-mark"]')
  expect(issues).toHaveLength(1)
  expect(issues[0]?.getAttribute('role')).toBe('img')
  expect(issues[0]?.getAttribute('aria-label')).toBe('This runtime is signed out.')
  expect(issues[0]?.getAttribute('title')).toBe('This runtime is signed out.')
  expect(seat.textContent).not.toContain('This runtime is signed out.')
  expect(seat.querySelector('[title="Implementation notes"]')).not.toBeNull()
  act(() => seat.querySelector('button')!.click())
  expect(configure).toHaveBeenCalledOnce()
  const recovery = [...seat.querySelectorAll('button')].find(button => button.textContent === 'Use Runtime Beta')!
  act(() => recovery.click())
  expect(recover).toHaveBeenCalledOnce()
})

it('keeps configuration contents readable on a large graph', async () => {
  const roles = Array.from({ length: 12 }, (_, index) => agent(`agent-${index}`))
  const rules = roles.slice(1).map((role, index) => rule(`r-${index}`, roles[index]!.id, role.id))
  const model = flowModel(policy(roles, rules))
  const zoom = () => Number(/scale\(([^)]+)\)/.exec(container.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform)?.[1])
  await act(async () => root.render(<FlowGraph model={model} stepContent={new Map([['agent-0', <button>Configure</button>]])} />))
  await vi.waitFor(() => expect(zoom()).toBe(0.8))
  const center = container.querySelector<HTMLButtonElement>('[aria-label="Center plan"]')!
  act(() => center.click())
  await vi.waitFor(() => expect(zoom()).toBe(0.8))
})

it.each([500, 900])('gives a configuration summary the height its plan needs at %ipx', async width => {
  vi.restoreAllMocks(); vi.unstubAllGlobals()
  canvasDOM({ graphWidth: width })
  const model = flowModel(policy([agent('write'), agent('review')], [rule('handoff', 'write', 'review')]))
  const cardHeight = 232
  await act(async () => root.render(<FlowGraph model={model} cardHeight={cardHeight} listPlacement="summary"
    title="Who does what" stepContent={new Map([['write', <button>Configure writer</button>]])} />))
  const layout = flowLayout(model)
  const extent = Math.ceil(layout.height * ((cardHeight + FLOW_ROW_GAP) / (FLOW_CARD_H + FLOW_ROW_GAP)) + FLOW_MARGIN)
  const drawing = container.querySelector<HTMLElement>('[data-slot="flow-drawing"]')!
  // The drawing is as tall as the plan, not the scaled layout: the lanes above
  // and below the cards keep their size, and a plan wider than the form is
  // drawn smaller, never below the canvas's least zoom.
  const scale = (cardHeight + FLOW_ROW_GAP) / (FLOW_CARD_H + FLOW_ROW_GAP)
  const tops = layout.nodes.map(node => node.box.y)
  const plan = Math.ceil(Math.min(...tops) + (Math.max(...tops) - Math.min(...tops)) * scale + cardHeight
    + layout.height - Math.max(...layout.nodes.map(node => node.box.y + node.box.h)))
  expect(plan).toBeLessThan(extent)
  expect(drawing.style.height).toMatch(new RegExp(`^calc\\(clamp\\(${Math.ceil(plan * 0.8)}px, 100cqw \\* [0-9.]+, ${plan}px\\) \\+ var\\(--hd-space-8\\) \\+ var\\(--hd-space-8\\)\\)$`))
  expect(container.querySelector('[aria-label="Center plan"]')).not.toBeNull()
})

it('stops its drawing where a floating rail begins, so no step is fitted under the rail (round 26)', async () => {
  await draw(blueprint())
  const graph = container.querySelector<HTMLElement>('[data-slot="flow-graph"]')!
  expect(graph.getAttribute('style')).toContain('--frame-rail-cover')
})

it('labels a loop two rules share by the outcome that took it in a Run', async () => {
  const flow = policy([agent('write', 'edit'), agent('review'), person('you', ['merged', 'dropped'])], [
    rule('review-it', 'write', 'review'),
    rule('fix-again', 'review', 'write', ['request-changes']),
    { id: 'fix-open', on: 'review', when: { every: ['approve'], findings: 'open' }, then: { role: 'write', title: 'Answer the open findings' } },
    rule('hand-over', 'review', 'you', ['approve']),
  ])
  const model = flowModel(flow)
  await act(async () => root.render(<FlowGraph model={model} />))
  const words = () => [...container.querySelectorAll('[data-slot="flow-word"]')].map(word => word.textContent)
  expect(words()).toContain('request changes / approve + findings left open')
  const overlay = (count: number) => ({ steps: new Map(), rules: new Map([['fix-open', { count, current: true }]]) })
  await act(async () => root.render(<FlowGraph model={model} overlay={overlay(1)} />))
  expect(words()).toContain('approve + findings left open')
  await act(async () => root.render(<FlowGraph model={model} overlay={overlay(3)} />))
  expect(words()).toContain('approve + findings left open ×3')
})

it('shows only authoritative pending consent and never checks off a refusal', async () => {
  const { flowOverlay } = await import('../../lib/flow-overlay')
  const model = flowModel(policy([{ id: 'ask', kind: 'consent', consent: { plugin: 'demo', action: 'print', for: 'job', details: {}, timeout: 30 } }], []))
  const identity = { run: 'run', role: 'ask', card: 1, operation: 'op', kind: 'consent' as const }
  const start = { ...identity, phase: 'started' as const, consentId: 'request' }
  const execution = { ...runFixture('stopped').execution, id: 'run', state: 'running' as const, steps: [start], rounds: [{ n: 1, role: 'ask', cards: [1], state: 'running' as const, seats: [], evidence: [], cause: 'seed' }] }
  const pendingConsent = [{ id: 'request', run: 'run', role: 'ask', card: 1 }]
  const overlay = flowOverlay({ execution, model, cards: [], pendingConsent })
  expect(overlay.steps.get('ask')?.state).toBe('waiting')
  const refused = flowOverlay({ execution: { ...execution, steps: [start, { ...identity, phase: 'terminal', output: { ...identity, outcome: 'refused', endedAt: 100, artifacts: [] } }] }, model, cards: [], pendingConsent })
  await act(async () => root.render(<FlowGraph model={model} overlay={refused} />))
  expect(lineOf('ask').textContent).toContain('Refused')
  expect(stateOf('ask')!.dataset.state).toBe('failed')
})

it('a step whose review read an older version says so on its card, in the warning tone', async () => {
  const model = flowModel(blueprint())
  const waiting = { state: 'waiting' as const, runs: 1, durationMs: 1000, since: null, line: null, seats: [] }
  const olderReview = { approved: 'a'.repeat(40), at: 'b'.repeat(40) }
  const overlay = (step: object) => ({ steps: new Map([['you', step]]), rules: new Map() }) as never
  await act(async () => root.render(<FlowGraph model={model} overlay={overlay(waiting)} />))
  expect(container.textContent).not.toContain('Older version reviewed')
  await act(async () => root.render(<FlowGraph model={model} overlay={overlay({ ...waiting, olderReview })} />))
  const said = lineOf('you').querySelector<HTMLElement>('[data-slot="chip"]')!
  expect([said.textContent, said.getAttribute('data-tone')]).toEqual(['Older version reviewed', 'warning'])
  expect(said.closest('[title]')!.getAttribute('title')).toBe('The review approved aaaaaaa, and the change is at bbbbbbb now.')
})
