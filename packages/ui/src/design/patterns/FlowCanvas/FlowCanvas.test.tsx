import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FlowCanvas, type FlowCanvasNode, type FlowCanvasProps } from '../FlowCanvas'
import { forwardNodeChanges } from './changes'
import { selectionMatches } from './selection'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
const nodes: FlowCanvasNode[] = [
  { id: 'write', position: { x: 0, y: 0 }, data: { name: 'Write', kind: 'agent', roleLine: 'Implementer', seatLine: 'One seat' }, selected: true },
  { id: 'check', position: { x: 300, y: 0 }, data: { name: 'Check', kind: 'check', roleLine: 'Tests', seatLine: 'One check' }, state: 'done', stateSlot: <span>Passed in 2m</span> },
]
const edges = [{ id: 'rule', source: 'write', target: 'check', label: 'ready' }]

beforeEach(() => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('react-flow__node') ? 232 : 960 })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('react-flow__node') ? 108 : 600 })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: HTMLElement) { this.callback([{ target, contentRect: { width: target.offsetWidth, height: target.offsetHeight }, borderBoxSize: [{ inlineSize: target.offsetWidth, blockSize: target.offsetHeight }] } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver) }
    unobserve() {} disconnect() {}
  })
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const draw = async (over: Partial<FlowCanvasProps> = {}) => {
  await act(async () => { root.render(<FlowCanvas nodes={nodes} edges={edges} {...over} />); await import('./Engine') })
  // The public entry loads the real engine asynchronously.
  await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }); expect(host.querySelectorAll('.react-flow__node')).toHaveLength(over.nodes?.length ?? nodes.length) })
}
const key = (value: string, selector = '.react-flow__node', modifiers: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...modifiers })
  act(() => { host.querySelector(selector)!.dispatchEvent(event) })
  return event
}
it('keeps a two-attempt comparison handoff straight at the ordinary layout gap', async () => {
  // jsdom does not lay out the left/right handles at the cards' centres.
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('react-flow__handle') ? 0 : this.classList.contains('react-flow__node') ? 232 : 960
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('react-flow__handle')) return 0
    return this.classList.contains('react-flow__node') ? this.dataset.id === 'competitor' ? 232 : 108 : 600
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const handle = this.classList.contains('react-flow__handle')
    return { x: 0, y: 0, left: handle && this.dataset.handlepos === 'right' ? 232 : 0,
      top: handle ? this.closest<HTMLElement>('.react-flow__node')?.dataset.id === 'competitor' ? 116 : 54 : 0,
      right: 0, bottom: 0, width: 0, height: 0, toJSON() {} }
  })
  const comparison: FlowCanvasNode[] = [
    { id: 'competitor', position: { x: 0, y: 0 }, size: { width: 232, height: 232 }, data: { name: 'Competitor', kind: 'agent', seatLine: '2 attempts' } },
    { id: 'judge', position: { x: 296, y: 62 }, size: { width: 232, height: 108 }, data: { name: 'Judge', kind: 'person' } },
  ]
  await draw({ nodes: comparison, edges: [{ id: 'handoff', source: 'competitor', target: 'judge', label: 'done' }] })
  const edge = host.querySelector('[data-edge="handoff"]')!
  expect(edge.getAttribute('data-flow-rail-y')).toBe('')
  const points = edge.querySelector('path')!.getAttribute('d')!.match(/-?\d+(?:\.\d+)?/g)!.map(Number)
  expect(points.slice(0, 2)).toEqual([232, 116])
  expect(points.slice(-2)).toEqual([296, 116])
  expect(points.filter((_, index) => index % 2 === 1)).toEqual(points.filter((_, index) => index % 2 === 1).map(() => 116))
})
it('keeps a long handoff label straight when its gap has room for the whole label', async () => {
  await draw({ nodes: [
    { ...nodes[0]!, size: { width: 232, height: 108 } },
    { ...nodes[1]!, position: { x: 600, y: 0 }, size: { width: 232, height: 108 } },
  ], edges: [{ id: 'handoff', source: 'write', target: 'check', label: 'all work finished' }] })
  expect(host.querySelector('[data-edge="handoff"]')?.getAttribute('data-flow-rail-y')).toBe('')
})
it('still routes a same-row handoff around an intervening card', async () => {
  await draw({ nodes: [
    { ...nodes[0]!, size: { width: 232, height: 108 } },
    { ...nodes[1]!, position: { x: 600, y: 0 }, size: { width: 232, height: 108 } },
    { id: 'obstacle', position: { x: 320, y: 0 }, size: { width: 100, height: 108 }, data: { name: 'Obstacle', kind: 'person' } },
  ], edges: [{ id: 'handoff', source: 'write', target: 'check' }] })
  expect(host.querySelector('[data-edge="handoff"]')?.getAttribute('data-flow-rail-y')).not.toBe('')
})
it('uses the least-crossing rail when every height is blocked', async () => {
  const crowded: FlowCanvasNode[] = [
    { id: 'write', position: { x: 0, y: 0 }, size: { width: 232, height: 108 }, data: { name: 'Write', kind: 'agent' } },
    { id: 'review', position: { x: 656, y: 0 }, size: { width: 232, height: 108 }, data: { name: 'Review', kind: 'agent' } },
    { id: 'check', position: { x: 656, y: 176 }, size: { width: 232, height: 108 }, data: { name: 'Check', kind: 'check' } },
    // This card covers the source's exit column at its centre: every rail hits it.
    { id: 'wait', position: { x: 240, y: 40 }, size: { width: 100, height: 28 }, data: { name: 'Wait', kind: 'person' } },
    // The old bottom fallback also passes through this lower card on both exits.
    { id: 'note', position: { x: 240, y: 260 }, size: { width: 100, height: 108 }, data: { name: 'Note', kind: 'note' } },
    // The nearest gap rails cross this card; the farther upper rails do not.
    { id: 'blocker', position: { x: 400, y: 100 }, size: { width: 100, height: 40 }, data: { name: 'Blocker', kind: 'note' } },
  ]
  await draw({ nodes: crowded, edges: [
    { id: 'first', source: 'write', target: 'review' },
    { id: 'second', source: 'write', target: 'check' },
  ] })
  const rails = [...host.querySelectorAll<SVGGElement>('[data-flow-rail-y]')].map(el => Number(el.dataset.flowRailY))
  expect(rails).toHaveLength(2)
  // Only Wait is unavoidable. Nearest-first rails [124, 156] also hit Blocker.
  expect(rails).toEqual([-48, -16])
})
it('uses the narrow clear band for a two-rule group', async () => {
  const plan: FlowCanvasNode[] = [[656, 0], [984, -15], [984, 176], [1020, 323]].map(([x, y], index) => ({
    id: `step-${index}`, position: { x: x!, y: y! }, size: { width: 232, height: 108 }, data: { name: `Step ${index + 2}`, kind: 'agent' },
  }))
  await draw({ nodes: plan, edges: [
    { id: 'first', source: 'step-1', target: 'step-3' },
    { id: 'second', source: 'step-1', target: 'step-0' },
  ] })
  const rails = [...host.querySelectorAll<SVGGElement>('[data-flow-rail-y]')].map(el => Number(el.dataset.flowRailY))
  expect(rails).toEqual([285, 317])
})
it('bounds routing and label geometry work for a forty-step plan', async () => {
  const plan: FlowCanvasNode[] = Array.from({ length: 40 }, (_, index) => ({
    id: `step-${index}`, position: { x: (index % 5) * 328 + index % 3, y: Math.floor(index / 5) * 176 + index % 7 },
    size: { width: 232, height: 108 }, data: { name: `Step ${index + 1}`, kind: 'agent' },
  }))
  const rules = plan.flatMap((step, index) => [1, 7].map(offset => ({
    id: `${step.id}-${offset}`, source: step.id, target: plan[(index + offset) % plan.length]!.id, label: offset === 1 ? 'ready' : 'rework',
  })))
  // Count geometric comparisons rather than timing this shared machine or running a stress loop.
  const comparisons = vi.spyOn(Math, 'max')
  await draw({ nodes: plan, edges: rules })
  expect(host.querySelectorAll('[data-flow-rail-y]')).toHaveLength(80)
  expect(host.querySelectorAll('[data-flow-edge-id]')).toHaveLength(80)
  // A branch to the next card in the row runs straight; every other route has a rail of its own.
  expect([...host.querySelectorAll<SVGGElement>('[data-flow-rail-y]')].every(el => el.dataset.flowRailY === '' || Number.isFinite(Number(el.dataset.flowRailY)))).toBe(true)
  // Measured labeled-plan baseline with tight bands: 128,365 comparisons.
  // Allow engine bookkeeping, while rejecting loss of the crossing cache.
  expect(comparisons.mock.calls.length).toBeLessThan(140_000)
})
it('runs a branch to the next card straight and sends the other back on a rail', async () => {
  const size = { width: 232, height: 108 }
  const row: FlowCanvasNode[] = ['write', 'review', 'land'].map((id, index) => ({ id, position: { x: index * 312, y: 0 }, size, data: { name: id, kind: 'agent' } }))
  await draw({ nodes: row, edges: [
    { id: 'again', source: 'review', target: 'write', label: 'request-changes', loop: true },
    { id: 'on', source: 'review', target: 'land', label: 'approve' },
  ] })
  const rail = (id: string) => host.querySelector<SVGGElement>(`[data-edge="${id}"]`)?.dataset.flowRailY
  expect(rail('on') ?? '').toBe('')
  expect(Number(rail('again'))).toBeGreaterThan(108)
})
it('renders the supplied component and passes the node, selection and read-only state', async () => {
  await draw({ readOnly: true, NodeComponent: ({ node, selected, readOnly }) => <span data-custom={node.id}>{node.data.name}/{String(selected)}/{String(readOnly)}</span> })
  expect(host.querySelector('[data-custom="write"]')?.textContent).toBe('Write/true/true')
  expect(host.querySelector('[data-custom="check"]')?.textContent).toBe('Check/false/true')
})
it('draws default kind cards, the Run state slot and the rule word', async () => {
  await draw()
  expect(host.textContent).toContain('Implementer')
  expect(host.textContent).toContain('One seat')
  expect(host.textContent).toContain('Passed in 2m')
  expect(host.querySelector('[data-slot="flow-canvas-step"][data-state="done"]')).not.toBeNull()
  expect(host.textContent).toContain('ready')
})
it('agent and check cards use plain canonical glyphs without decorative tiles', async () => {
  await draw()
  expect(host.querySelector('[data-slot="flow-canvas-step"] [data-slot="icon-tile"]')).toBeNull()
  expect(host.querySelector('[data-kind="agent"] svg')).not.toBeNull()
  expect(host.querySelector('[data-kind="check"] svg')).not.toBeNull()
})
it('reports engine selection and selected-node keyboard movement through controlled callbacks', async () => {
  const onNodesChange = vi.fn(), onSelectionChange = vi.fn()
  await draw({ onNodesChange, onSelectionChange })
  key('ArrowRight')
  expect(onNodesChange).toHaveBeenCalledWith([{ type: 'position', id: 'write', position: { x: 16, y: 0 }, dragging: false }])
  act(() => (host.querySelector('[data-id="check"].react-flow__node') as HTMLElement).click())
  expect(onNodesChange.mock.calls.some(([changes]) => changes.some((change: {type:string;id:string}) => change.type === 'select' && change.id === 'check'))).toBe(true)
  expect(onSelectionChange).toHaveBeenCalled()
})
it('does not report the same selection again after a render', async () => {
  const onSelectionChange = vi.fn()
  await draw({ onSelectionChange })
  const reported = onSelectionChange.mock.calls.length
  await act(async () => { root.render(<FlowCanvas nodes={nodes} edges={edges} onSelectionChange={onSelectionChange} />) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(onSelectionChange).toHaveBeenCalledTimes(reported)
})
it('does not loop when a consumer stores the selection in state', async () => {
  let renders = 0
  const Consumer = () => {
    const [selection, setSelection] = useState<{ nodes: readonly string[]; edges: readonly string[] }>({ nodes: [], edges: [] })
    renders += 1
    return <div data-selection={selection.nodes.join(',')}><FlowCanvas nodes={nodes} edges={edges} onSelectionChange={next => setSelection(next)} /></div>
  }
  await act(async () => { root.render(<Consumer />) })
  await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }); expect(host.querySelector('.react-flow__node')).not.toBeNull() })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)) })
  expect(renders).toBeLessThan(6)
})
it('Delete removes selected nodes and their incident edges', async () => {
  const onNodesChange = vi.fn(), onEdgesChange = vi.fn()
  await draw({ onNodesChange, onEdgesChange })
  key('Delete')
  expect(onNodesChange).toHaveBeenCalledWith([{ type: 'remove', id: 'write' }])
  expect(onEdgesChange).toHaveBeenCalledWith([{ type: 'remove', id: 'rule' }])
})
it('read-only preserves selection but refuses movement, deletion and connection affordances', async () => {
  const onNodesChange = vi.fn(), onEdgesChange = vi.fn(), onConnect = vi.fn()
  await draw({ readOnly: true, onNodesChange, onEdgesChange, onConnect })
  key('ArrowRight'); key('Delete')
  expect(onNodesChange).not.toHaveBeenCalled(); expect(onEdgesChange).not.toHaveBeenCalled(); expect(onConnect).not.toHaveBeenCalled()
  expect(host.querySelector('.react-flow__node.draggable')).toBeNull()
  expect(host.querySelector('.react-flow__handle.connectable')).toBeNull()
  expect(host.querySelector('[aria-label="Select tool"]')).toBeNull()
})
it('prevents page keys from escaping a focused read-only step', async () => {
  await draw({ readOnly: true })
  for (const value of ['ArrowDown', 'Delete', 'Backspace']) expect(key(value).defaultPrevented).toBe(true)
})
it('does not capture editing keys from controls inside a custom node', async () => {
  const onNodesChange = vi.fn()
  await draw({ onNodesChange, NodeComponent: () => <input aria-label="Step name" /> })
  key('Delete', 'input'); key('ArrowRight', 'input')
  expect(onNodesChange).not.toHaveBeenCalled()
})
it('leaves menu items, radio controls and plaintext editors in a selected step in control of their keys', async () => {
  const onNodesChange = vi.fn(), onControlKey = vi.fn()
  await draw({ onNodesChange, NodeComponent: () => <>
    <div role="menuitem" tabIndex={0} onKeyDown={onControlKey}>Menu item</div>
    <input type="radio" aria-label="Choice" onKeyDown={onControlKey} />
    <input aria-label="Name" onKeyDown={onControlKey} />
    <div contentEditable="plaintext-only" suppressContentEditableWarning aria-label="Notes" onKeyDown={onControlKey}>Notes</div>
  </> })
  for (const [selector, keyName] of [['[role="menuitem"]', 'ArrowDown'], ['input[type="radio"]', 'ArrowDown'], ['[contenteditable="plaintext-only"]', 'ArrowRight']] as const) {
    const control = host.querySelector(selector) as HTMLElement
    act(() => control.focus())
    expect(key(keyName, selector).defaultPrevented, selector).toBe(false)
  }
  const documentKeys: string[] = []
  const listen = (event: KeyboardEvent) => documentKeys.push(event.key)
  document.addEventListener('keydown', listen)
  key('a', '[aria-label="Name"]'); key('Escape', '[aria-label="Name"]')
  document.removeEventListener('keydown', listen)
  expect(onControlKey).toHaveBeenCalledTimes(5)
  expect(documentKeys).toEqual(['a', 'Escape'])
  expect(onNodesChange).not.toHaveBeenCalled()
})
it('forwards window chords from steps, rules and both canvas modes', async () => {
  const documentKeys: string[] = []
  const documentArrowTargets: string[] = []
  const listen = (event: KeyboardEvent) => documentKeys.push(`${event.altKey ? 'Alt+' : ''}${event.ctrlKey ? 'Ctrl+' : ''}${event.metaKey ? 'Meta+' : ''}${event.key}`)
  const listenForArrow = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' || !event.metaKey) return
    const target = event.target as HTMLElement
    documentArrowTargets.push(target.dataset.id ?? (target.dataset.readonly === 'true' ? 'readonly-canvas' : target.dataset.slot === 'flow-canvas' ? 'canvas' : 'other'))
  }
  document.addEventListener('keydown', listen)
  document.addEventListener('keydown', listenForArrow, true)
  try {
    await draw()
    const selectors = ['.react-flow__node[data-id="write"]', '.react-flow__edge[data-id="rule"]', '[data-slot="flow-canvas"]']
    for (const selector of selectors) {
      key('k', selector, { metaKey: true })
      key('k', selector, { ctrlKey: true })
      key('1', selector, { altKey: true, metaKey: true })
      key('ArrowLeft', selector, { metaKey: true })
    }
    await draw({ readOnly: true })
    key('k', '[data-slot="flow-canvas"]', { metaKey: true })
    key('k', '[data-slot="flow-canvas"]', { ctrlKey: true })
    key('1', '[data-slot="flow-canvas"]', { altKey: true, metaKey: true })
    key('ArrowLeft', '[data-slot="flow-canvas"]', { metaKey: true })
  } finally {
    document.removeEventListener('keydown', listen)
    document.removeEventListener('keydown', listenForArrow, true)
  }
  expect(documentKeys).toEqual([
    ...Array.from({ length: 3 }, () => ['Meta+k', 'Ctrl+k', 'Alt+Meta+1']).flat(),
    'Meta+k', 'Ctrl+k', 'Alt+Meta+1',
  ])
  expect(documentArrowTargets).toEqual(['write', 'rule', 'canvas', 'readonly-canvas'])
})
it('describes read-only steps and rules without promising edits', async () => {
  await draw({ readOnly: true })
  const descriptions = [...host.querySelectorAll<HTMLElement>('[id*="node-desc"], [id*="edge-desc"]')].map(el => el.textContent ?? '').join(' ')
  expect(descriptions).toContain('Press Enter to select this step')
  expect(descriptions).toContain('Press Enter or Space to select this rule')
  expect(descriptions).not.toMatch(/move selected|remove/i)
  expect(host.querySelector('.react-flow__edge[data-id="rule"]')?.getAttribute('aria-label')).toBe('Write to Check: ready')
})
it('describes editable steps and rules and announces keyboard movement', async () => {
  await draw()
  const descriptions = [...host.querySelectorAll<HTMLElement>('[id*="node-desc"], [id*="edge-desc"]')].map(el => el.textContent ?? '').join(' ')
  expect(descriptions).toContain('Arrow keys move selected steps')
  expect(descriptions).toContain('Delete or Backspace to remove')
  expect(host.querySelector('.react-flow__edge[aria-label*="Write"][aria-label*="Check"]')).not.toBeNull()
  expect(host.querySelector('.react-flow__edge[data-id="rule"]')?.getAttribute('aria-label')).toBe('Write to Check: ready')
  key('ArrowRight')
  expect(host.querySelector('[role="status"][aria-live="polite"]')?.textContent).toBe('Moved Write to x 16, y 0.')
})
it('announces the count when an arrow moves multiple selected steps', async () => {
  await draw({ nodes: nodes.map(node => ({ ...node, selected: true })) })
  key('ArrowRight')
  expect(host.querySelector('[role="status"][aria-live="polite"]')?.textContent).toBe('Moved 2 steps.')
})
it('compares controlled node and rule selection ids when their counts match', async () => {
  expect(selectionMatches({ nodes: ['write'], edges: ['rule'] }, { nodes: ['check'], edges: ['rule'] })).toBe(false)
  expect(selectionMatches({ nodes: ['write'], edges: ['rule'] }, { nodes: ['write'], edges: ['other-rule'] })).toBe(false)
})
it('preserves dragging on position changes reported by the engine', () => {
  expect(forwardNodeChanges([{ type: 'position', id: 'write', position: { x: 16, y: 0 }, dragging: true }], false))
    .toEqual([{ type: 'position', id: 'write', position: { x: 16, y: 0 }, dragging: true }])
})
it('gives each mounted canvas unique DOM ids', async () => {
  await act(async () => { root.render(<><FlowCanvas nodes={nodes} edges={edges} /><FlowCanvas nodes={nodes} edges={edges} /></>) })
  await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }); expect(host.querySelectorAll('.react-flow__node')).toHaveLength(4) })
  const ids = [...host.querySelectorAll<HTMLElement>('[id]')].map(element => element.id)
  expect(new Set(ids).size).toBe(ids.length)
})
it('moves focus to the next step after Delete and to the canvas when the last step is removed', async () => {
  const makeControlled = (initial: FlowCanvasNode[]) => () => {
    const [current, setCurrent] = useState(initial)
    return <FlowCanvas nodes={current} edges={[]} onNodesChange={changes => setCurrent(previous => previous.filter(node => !changes.some(change => change.type === 'remove' && change.id === node.id)))} />
  }
  const TwoSteps = makeControlled(nodes)
  await act(async () => { root.render(<TwoSteps />) })
  await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }); expect(host.querySelectorAll('.react-flow__node')).toHaveLength(2) })
  const write = host.querySelector('.react-flow__node[data-id="write"]') as HTMLElement
  act(() => write.focus())
  key('Delete', '.react-flow__node[data-id="write"]')
  await vi.waitFor(() => expect(host.querySelector('.react-flow__node[data-id="check"]')).toBe(document.activeElement))

  const OneStep = makeControlled([nodes[0]!])
  await act(async () => { root.render(<OneStep />) })
  await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }); expect(host.querySelectorAll('.react-flow__node')).toHaveLength(1) })
  const only = host.querySelector('.react-flow__node[data-id="write"]') as HTMLElement
  act(() => only.focus())
  key('Delete', '.react-flow__node[data-id="write"]')
  await vi.waitFor(() => expect(host.querySelector('[data-slot="flow-canvas"]')).toBe(document.activeElement))
})
it('re-centres the viewport when a different drawing replaces the current steps', async () => {
  await draw()
  const before = host.querySelector('.react-flow__viewport')!.getAttribute('style')
  const replacement: FlowCanvasNode[] = [{ id: 'elsewhere', position: { x: 3000, y: 900 }, data: { name: 'Elsewhere', kind: 'agent' } }]
  await draw({ nodes: replacement, edges: [] })
  const after = host.querySelector('.react-flow__viewport')!.getAttribute('style')
  expect(after).not.toBe(before)
})

it('reports the controlled selection first on mount', async () => {
  const onSelectionChange = vi.fn()
  await draw({ onSelectionChange })
  expect(onSelectionChange.mock.calls[0]?.[0]).toEqual({ nodes: ['write'], edges: [] })
})
it('leaves modified arrows and deletion shortcuts to their owner', async () => {
  const onNodesChange = vi.fn(), onEdgesChange = vi.fn()
  await draw({ onNodesChange, onEdgesChange })
  for (const modifiers of [{ altKey: true }, { metaKey: true }, { ctrlKey: true }]) {
    expect(key('ArrowLeft', '.react-flow__node', modifiers).defaultPrevented).toBe(false)
    expect(key('Backspace', '.react-flow__node', modifiers).defaultPrevented).toBe(false)
  }
  expect(onNodesChange).not.toHaveBeenCalled()
  expect(onEdgesChange).not.toHaveBeenCalled()
})
it('Hand keeps selection and refuses keyboard moves and removals', async () => {
  const onNodesChange = vi.fn(), onEdgesChange = vi.fn()
  await draw({ onNodesChange, onEdgesChange })
  act(() => (host.querySelector('[aria-label="Hand tool"]') as HTMLElement).click())
  key('ArrowRight'); key('Delete')
  expect(onNodesChange).not.toHaveBeenCalled()
  expect(onEdgesChange).not.toHaveBeenCalled()
  expect(host.querySelector('.react-flow__node[data-id="write"]')?.classList.contains('selected')).toBe(true)
  const descriptions = () => [...host.querySelectorAll('[id*="node-desc"], [id*="edge-desc"]')].map(el => el.textContent ?? '').join(' ')
  expect(descriptions()).not.toMatch(/move selected|remove/i)
  act(() => (host.querySelector('[aria-label="Select tool"]') as HTMLElement).click())
  expect(descriptions()).toContain('Arrow keys move selected steps')
})
const lastNode: FlowCanvasNode = { id: 'last', position: { x: 600, y: 0 }, data: { name: 'Last', kind: 'person' } }
const ControlledRemoval = ({ initialNodes, initialEdges = [] }: { initialNodes: FlowCanvasNode[]; initialEdges?: (typeof edges[number] & { selected?: boolean })[] }) => {
  const [current, setCurrent] = useState(initialNodes), [rules, setRules] = useState(initialEdges)
  return <FlowCanvas nodes={current} edges={rules}
    onNodesChange={changes => setCurrent(previous => previous.filter(node => !changes.some(change => change.type === 'remove' && change.id === node.id)))}
    onEdgesChange={changes => setRules(previous => previous.filter(edge => !changes.some(change => change.type === 'remove' && change.id === edge.id)))} />
}
const drawRemoval = async (initialNodes: FlowCanvasNode[], initialEdges?: (typeof edges[number] & { selected?: boolean })[]) => {
  await act(async () => { root.render(<ControlledRemoval initialNodes={initialNodes} initialEdges={initialEdges} />); await import('./Engine') })
  await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }); expect(host.querySelectorAll('.react-flow__node')).toHaveLength(initialNodes.length) })
}
it('does not move focus when Delete removes a different selected step', async () => {
  await drawRemoval([...nodes, lastNode])
  const check = host.querySelector('.react-flow__node[data-id="check"]') as HTMLElement
  act(() => check.focus())
  key('Delete', '.react-flow__node[data-id="check"]')
  await vi.waitFor(() => expect(host.querySelectorAll('.react-flow__node')).toHaveLength(2))
  expect(document.activeElement).toBe(check)
})
it('uses the removed focused steps surviving neighbour for a multi-step Delete', async () => {
  await drawRemoval([nodes[0]!, { ...nodes[1]!, selected: true }, lastNode, { ...lastNode, id: 'tail', position: { x: 900, y: 0 } }])
  act(() => (host.querySelector('.react-flow__node[data-id="check"]') as HTMLElement).focus())
  key('Delete', '.react-flow__node[data-id="check"]')
  await vi.waitFor(() => expect(host.querySelector('.react-flow__node[data-id="last"]')).toBe(document.activeElement))
})
it('focuses the following survivor when Delete removes several steps between different neighbours', async () => {
  const before = { ...nodes[0]!, id: 'before', selected: false }
  const focused = { ...nodes[1]!, id: 'focused', selected: true }
  const alsoRemoved = { ...lastNode, id: 'also-removed', position: { x: 600, y: 0 }, selected: true }
  const after = { ...lastNode, id: 'after', position: { x: 900, y: 0 }, selected: false }
  await drawRemoval([before, focused, alsoRemoved, after])
  act(() => (host.querySelector('.react-flow__node[data-id="focused"]') as HTMLElement).focus())
  key('Delete', '.react-flow__node[data-id="focused"]')
  await vi.waitFor(() => expect(host.querySelectorAll('.react-flow__node')).toHaveLength(2))
  expect(host.querySelector('.react-flow__node[data-id="after"]')).toBe(document.activeElement)
})
it('focuses the canvas after the focused rule is removed', async () => {
  await drawRemoval(nodes.map(node => ({ ...node, selected: false })), [{ ...edges[0]!, selected: true }])
  act(() => (host.querySelector('.react-flow__edge') as unknown as HTMLElement).focus())
  key('Delete', '.react-flow__edge')
  await vi.waitFor(() => expect(host.querySelector('[data-slot="flow-canvas"]')).toBe(document.activeElement))
})
it('clears a refused Delete request before a later outside removal', async () => {
  const onNodesChange = vi.fn()
  await draw({ onNodesChange })
  act(() => (host.querySelector('.react-flow__node[data-id="write"]') as HTMLElement).focus())
  key('Delete')
  // The next commit refuses the controlled removal.
  await draw({ onNodesChange })
  const outside = document.createElement('input'); document.body.append(outside); outside.focus()
  await draw({ nodes: [nodes[1]!], edges: [] })
  expect(document.activeElement).toBe(outside)
  outside.remove()
})

it('position-only graphs move steps but refuse connections and deletion', async () => {
  const onNodesChange = vi.fn(), onEdgesChange = vi.fn(), onConnect = vi.fn()
  await draw({ positionOnly: true, onNodesChange, onEdgesChange, onConnect })
  key('ArrowRight')
  expect(onNodesChange).toHaveBeenCalledWith([{ type: 'position', id: 'write', position: { x: 16, y: 0 }, dragging: false }])
  onNodesChange.mockClear()
  key('Delete')
  expect(onNodesChange).not.toHaveBeenCalled()
  expect(onEdgesChange).not.toHaveBeenCalled()
  expect(host.querySelector('.react-flow__handle.connectable')).toBeNull()
  expect(host.textContent).not.toContain('remove the selection')
})
it('groups read-only navigation and caller actions at the top right with a title at the top left', async () => {
  await draw({ readOnly: true, title: 'The path this Run took', actions: <button>Open the file</button> })
  expect(host.querySelector('.react-flow__panel.top.left')?.textContent).toBe('The path this Run took')
  // The sheet sets the title's inset with the tools', so the two start on one line.
  expect(host.querySelector('.react-flow__panel.top.left')?.hasAttribute('data-with-controls')).toBe(true)
  const tools = host.querySelector('.react-flow__panel.top.right')!
  expect(tools.textContent).toContain('Open the file')
  expect(tools.querySelector('[aria-label="Fit plan"]')).not.toBeNull()
})

it.each([true, false])('keeps a tall wide plan below its title with controls %s', async showControls => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('react-flow__node') ? 300 : this.matches('.react-flow__panel.top.left') ? 20 : 200
  })
  const tall: FlowCanvasNode = { id: 'tall', position: { x: 0, y: 0 }, size: { width: 232, height: 300 }, data: { name: 'Tall step', kind: 'agent' } }
  await draw({ nodes: [tall], edges: [], readOnly: true, showControls, title: 'The path this Run took' })
  const bounds = () => {
    const transform = host.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform
    const match = /translate\(([-.\d]+)px,([-.\d]+)px\) scale\(([-.\d]+)\)/.exec(transform)!
    return { top: Number(match[2]), bottom: Number(match[2]) + 300 * Number(match[3]) }
  }
  await vi.waitFor(() => { expect(bounds().top).toBeGreaterThanOrEqual(64); expect(bounds().bottom).toBeLessThanOrEqual(200) })
  if (showControls) {
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Fit plan"]')!.click())
    await vi.waitFor(() => { expect(bounds().top).toBeGreaterThanOrEqual(64); expect(bounds().bottom).toBeLessThanOrEqual(200) })
  } else expect(host.querySelector('[aria-label="Fit plan"]')).toBeNull()
})

it('an inert poster leaves selection, edits and keyboard navigation to its page', async () => {
  const onNodesChange = vi.fn(), onEdgesChange = vi.fn()
  await draw({ inert: true, onNodesChange, onEdgesChange } as Partial<FlowCanvasProps>)
  expect(host.querySelector('.react-flow__pane.draggable')).toBeNull()
  expect(host.querySelector('.react-flow__node.draggable')).toBeNull()
  expect(host.querySelector('.react-flow__node')?.getAttribute('tabindex')).toBeNull()
  expect(host.querySelector('[aria-label="Fit plan"]')).toBeNull()
  expect(key('ArrowRight', '[data-slot="flow-canvas"]').defaultPrevented).toBe(false)
  expect(onNodesChange).not.toHaveBeenCalled()
  expect(onEdgesChange).not.toHaveBeenCalled()
})

it('keeps the minimap off the title when the tools leave no other corner free', async () => {
  // A 480×200 pane: the tools at the top right also block the bottom right, so the top left, where the title is, would be the only free corner.
  const isTitle = (element: HTMLElement) => element.matches('.react-flow__panel.top.left:not(.react-flow__minimap)')
  vi.restoreAllMocks()
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return isTitle(this) ? 150 : 480 })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return isTitle(this) ? 20 : 200 })
  const far: FlowCanvasNode = { id: 'far', position: { x: 0, y: 0 }, size: { width: 232, height: 108 }, data: { name: 'Far step', kind: 'agent' } }
  await draw({ nodes: [far], edges: [], readOnly: true, title: 'The path this Run took', actions: <button>Open the file</button> })
  await draw({ nodes: [{ ...far, position: { x: 600, y: 0 } }], edges: [], readOnly: true, title: 'The path this Run took', actions: <button>Open the file</button> })
  await vi.waitFor(() => expect(host.querySelector('.react-flow__minimap')).not.toBeNull())
  const map = host.querySelector<HTMLElement>('.react-flow__minimap')!
  // React Flow's 15px panel margin sits outside the style offsets, and the title sits inside the same margin.
  const left = parseFloat(map.style.left) + 15, top = parseFloat(map.style.top) + 15
  const right = left + parseFloat(map.style.width), bottom = top + parseFloat(map.style.height)
  expect(left < 15 + 150 && right > 15 && top < 15 + 20 && bottom > 15).toBe(false)
})

it('omits the map while the whole plan fits and brings it back when the viewport loses a step', async () => {
  const write: FlowCanvasNode = { id: 'write', position: { x: 0, y: 0 }, size: { width: 232, height: 108 }, data: { name: 'Write', kind: 'agent' } }
  await draw({ nodes: [write], edges: [], readOnly: true })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  expect(host.querySelector('.react-flow__minimap')).toBeNull()
  await draw({ nodes: [{ ...write, position: { x: 1500, y: 0 } }], edges: [], readOnly: true })
  await vi.waitFor(() => expect(host.querySelector('.react-flow__minimap')).not.toBeNull())
})

it.each([[0.8, 0.8], [2, 1], [-1, 0.05], [Number.NaN, 0.05]])('keeps a bounded minimum zoom %s when centering a large plan', async (minZoom, expected) => {
  const plan = [nodes[0]!, { ...nodes[1]!, position: { x: 30_000, y: 0 } }]
  await draw({ nodes: plan, edges: [], readOnly: true, minZoom })
  const zoom = () => Number(/scale\(([^)]+)\)/.exec(host.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform)?.[1])
  await vi.waitFor(() => expect(zoom()).toBe(expected))
  const fit = host.querySelector<HTMLButtonElement>(expected > 0.05 ? '[aria-label="Center plan"]' : '[aria-label="Fit plan"]')!
  act(() => fit.click())
  await vi.waitFor(() => expect(zoom()).toBe(expected))
})

it('explicit Fit recovers a small plan from a reduced zoom up to its natural size', async () => {
  await draw({ readOnly: true })
  const zoom = () => Number(/scale\(([^)]+)\)/.exec(host.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform)?.[1])
  await vi.waitFor(() => expect(zoom()).toBe(1))
  const out = host.querySelector<HTMLButtonElement>('[aria-label="Zoom out"]')!
  for (let count = 0; count < 7; count += 1) await act(async () => { out.click() })
  expect(zoom()).toBeLessThan(0.3)
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Fit plan"]')!.click())
  await vi.waitFor(() => expect(zoom()).toBe(1))
})
