import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { FlowPreview } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { runFixture } from '../preview/run-view-fixture'
import { RunAgain } from './RunAgain'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('reads the saved inputs, obtains fresh consent and starts a new Run with lineage', async () => {
  const execution = runFixture('stopped').execution
  const vars = { brief: 'The recorded brief' }
  const flowDocument = { ...execution.document, flow: { ...execution.document.flow, inputs: [{ id: 'brief', label: 'Brief' }] } } as typeof execution.document
  const dry: FlowPreview = { token: 'fresh-token', compiled: { document: flowDocument, bindings: [], problems: [] }, seats: [], commands: [], guards: [], messaging: 'board-only', problems: [] }
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, flowGeneration: () => 0,
    flowExecutionSource: vi.fn().mockResolvedValue({ source: 'saved-source', vars }),
    flowCatalog: vi.fn().mockResolvedValue([]), agentsIn: vi.fn().mockResolvedValue([]),
    previewFlow: vi.fn().mockResolvedValueOnce(dry).mockResolvedValue({ ...dry, token: 'new-token' }),
    startFlowGoal: vi.fn().mockRejectedValueOnce(new Error('A Seat is still inside a turn.')).mockResolvedValue({ ...execution, id: 'new-run', continues: execution.id }),
  } as unknown as AppStore
  const onStarted = vi.fn(), onClose = vi.fn()
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<StoreProvider store={store}><RunAgain execution={execution} root="/repo" sentence="Retry checkout" onStarted={onStarted} onClose={onClose} /></StoreProvider>))
    expect(store.flowExecutionSource).toHaveBeenCalledWith(execution.id)
    expect(store.previewFlow).toHaveBeenCalledWith('/repo', 'saved-source', vars, { seats: undefined, attended: true, continues: execution.id, independent: [] })
    expect(store.startFlowGoal).not.toHaveBeenCalled()
    expect(document.querySelector('textarea')!.value).toBe(vars.brief)
    const start = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(one => one.textContent === 'Start')!
    await act(async () => start.click())
    expect(store.startFlowGoal).toHaveBeenCalledWith({ root: '/repo', sentence: 'Retry checkout', source: 'saved-source', vars, token: 'fresh-token', continues: execution.id, seats: undefined, attended: true })
    expect(onStarted).not.toHaveBeenCalled()
    expect(store.previewFlow).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('A Seat is still inside a turn.')
    await act(async () => start.click())
    expect(store.startFlowGoal).toHaveBeenLastCalledWith(expect.objectContaining({ token: 'new-token', vars, continues: execution.id }))
    expect(onStarted).toHaveBeenCalledWith(expect.objectContaining({ id: 'new-run', continues: execution.id }))
  } finally { act(() => root.unmount()); container.remove() }
})

it('withholds Start when the saved source cannot be read', async () => {
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot,
    flowExecutionSource: vi.fn().mockRejectedValue(new Error('The saved source is unavailable.')),
    previewFlow: vi.fn(), startFlowGoal: vi.fn(),
  } as unknown as AppStore
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<StoreProvider store={store}><RunAgain execution={runFixture('stopped').execution} root="/repo" sentence="Retry" onStarted={() => {}} onClose={() => {}} /></StoreProvider>))
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('The saved source is unavailable.')
    const start = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(one => one.textContent === 'Start')!
    expect(start.disabled).toBe(true)
    expect(store.previewFlow).not.toHaveBeenCalled()
    expect(store.startFlowGoal).not.toHaveBeenCalled()
  } finally { act(() => root.unmount()); container.remove() }
})


it('reports progress from the saved inputs to the fresh seating check', async () => {
  const snapshot = emptySnapshot()
  let saved!: (value: { source: string; vars: Record<string, string> }) => void
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, flowGeneration: () => 0,
    flowExecutionSource: () => new Promise(resolve => { saved = resolve }),
    flowCatalog: async () => [], agentsIn: async () => [], previewFlow: () => new Promise(() => {}),
  } as unknown as AppStore
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<StoreProvider store={store}><RunAgain execution={runFixture('stopped').execution} root="/repo" sentence="Retry" onStarted={() => {}} onClose={() => {}} /></StoreProvider>))
    const reason = document.getElementById('run-start-reason')!
    expect(reason.textContent).toContain('Reading the saved Flow and inputs')
    expect(reason.closest('[data-slot="dialog-footer"]')).not.toBeNull()
    expect(reason.closest('nav')).toBeNull()
    expect(document.querySelector('button[aria-describedby="run-start-reason"]')?.textContent).toBe('Start')
    await act(async () => saved({ source: 'saved', vars: {} }))
    expect(document.querySelector('[role="status"]')?.textContent).toContain('Checking the earlier Run’s seats and inputs')
  } finally { act(() => root.unmount()); container.remove() }
})


it('keeps independence confirmation while refreshing a redeemed token after a failed start', async () => {
  const execution = runFixture('stopped').execution
  const dry: FlowPreview = { token: null, compiled: { document: execution.document, bindings: [], problems: [] }, seats: [], commands: [], guards: [], messaging: 'board-only', problems: [] }
  const snapshot = emptySnapshot()
  let tokens = 0
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, flowGeneration: () => 0,
    flowExecutionSource: vi.fn().mockResolvedValue({ source: 'saved-source', vars: {} }),
    flowCatalog: vi.fn().mockResolvedValue([]), agentsIn: vi.fn().mockResolvedValue([]),
    previewFlow: vi.fn(async (_root: string, _source: string, _vars: unknown, options?: { independent?: readonly string[] }) => options?.independent?.includes('reviewer')
      ? { ...dry, token: `token-${++tokens}` }
      : { ...dry, problems: [{ level: 'error', at: 'roles.reviewer', text: 'Treat reviewer as independent?', confirm: { kind: 'independent', role: 'reviewer' } }] }),
    startFlowGoal: vi.fn().mockRejectedValueOnce(new Error('Try this start again.')).mockResolvedValue({ ...execution, id: 'new-run' }),
  } as unknown as AppStore
  const onStarted = vi.fn()
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<StoreProvider store={store}><RunAgain execution={execution} root="/repo" sentence="Retry checkout" onStarted={onStarted} onClose={() => {}} /></StoreProvider>))
    // The question is asked once, beside its answers; the line beside Start names it (UX round 12-15: it said it twice).
    expect(document.getElementById('run-start-reason')?.textContent).toBe('Answer “One question before it starts” first.')
    expect(document.body.textContent!.split('Treat reviewer as independent?').length - 1).toBe(1)
    const answer = [...document.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Yes, a different kind')!
    await act(async () => answer.click())
    const start = [...document.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Start')!
    await act(async () => start.click())
    expect(store.previewFlow).toHaveBeenLastCalledWith('/repo', 'saved-source', {}, expect.objectContaining({ independent: ['reviewer'] }))
    expect(document.body.textContent).not.toContain('Treat reviewer as independent?')
    expect(start.disabled).toBe(false)
    await act(async () => start.click())
    expect(store.startFlowGoal).toHaveBeenLastCalledWith(expect.objectContaining({ token: 'token-2' }))
    expect(onStarted).toHaveBeenCalledWith(expect.objectContaining({ id: 'new-run' }))
  } finally { act(() => root.unmount()); container.remove() }
})

it('shows the task the Run is titled from in a field tall enough to read it whole', async () => {
  const execution = runFixture('stopped').execution
  const task = 'Add a --json output flag and a --since DATE filter to line-tally, with tests for both, and keep the old text output as it is.'
  const flowDocument = { ...execution.document, flow: { ...execution.document.flow, seed: { ...execution.document.flow.seed, title: '{{task}}' },
    inputs: [{ id: 'task', label: 'Task' }, { id: 'branch', label: 'Branch' }] } } as typeof execution.document
  const dry: FlowPreview = { token: 'fresh-token', compiled: { document: flowDocument, bindings: [], problems: [] }, seats: [], commands: [], guards: [], messaging: 'board-only', problems: [] }
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, flowGeneration: () => 0,
    flowExecutionSource: vi.fn().mockResolvedValue({ source: 'saved-source', vars: { task, branch: 'main' } }),
    flowCatalog: vi.fn().mockResolvedValue([]), agentsIn: vi.fn().mockResolvedValue([]), previewFlow: vi.fn().mockResolvedValue(dry), startFlowGoal: vi.fn(),
  } as unknown as AppStore
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<StoreProvider store={store}><RunAgain execution={execution} root="/repo" sentence="Retry" onStarted={() => {}} onClose={() => {}} /></StoreProvider>))
    const field = (label: string) => [...document.querySelectorAll<HTMLLabelElement>('[role="dialog"] label')].find(one => one.textContent === label)?.control
    expect(field('Task')?.tagName).toBe('TEXTAREA')
    const taskField = field('Task') as HTMLTextAreaElement
    expect(taskField.value).toBe(task)
    expect(document.body.textContent).toContain('You can edit its inputs and agent choices below')
    const changedTask = 'Commit the completed changes locally before handing them over.'
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(taskField, changedTask)
      taskField.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(store.previewFlow).toHaveBeenLastCalledWith('/repo', 'saved-source', { task: changedTask, branch: 'main' }, expect.anything())
    // A short value that is not the task keeps its one line.
    expect(field('Branch')?.tagName).toBe('INPUT')
  } finally { act(() => root.unmount()); container.remove() }
})
