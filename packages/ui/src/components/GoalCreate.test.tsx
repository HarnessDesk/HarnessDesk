import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { AgentEntry, GoalView } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { GoalCreate, type GoalCreateProps } from './GoalCreate'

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

const goal = { goal: { id: 'g1' } } as GoalView
const project = '/repo'
const projectAgent = (id: string, name: string, digest: string): AgentEntry => ({
  id, origin: 'project', path: `${project}/.harnessdesk/agents/${id}/AGENT.md`, digest, problems: [], shadows: [],
  definition: { id, name, ceiling: 'read', ceilingFrom: 'ceiling', answers: [], produces: [], skills: [], mcp: [], prefer: [], brief: 'Review the work.' },
})
const builder = projectAgent('builder', 'Builder', 'a')
const reviewer = projectAgent('reviewer', 'Reviewer', 'b')
const seatRequest = ({ id, path, origin, digest }: AgentEntry) => ({ goal: 'g1', agent: id, expected: { path, origin, digest } })

const mount = async (seatGoal: AppStore['seatGoal'], props: Partial<GoalCreateProps> = {}) => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation(async (method, params) => {
    if (method === 'flow/catalog') return []
    if (method === 'agent/list' && 'project' in params && params.project === project) return [builder, reviewer]
    throw new Error(`Unexpected fixture request: ${method}`)
  })
  vi.spyOn(store, 'startTeam').mockResolvedValue(goal)
  vi.spyOn(store, 'seatGoal').mockImplementation(seatGoal)
  vi.spyOn(store, 'teamAdd').mockResolvedValue({ id: 1 } as never)
  vi.spyOn(store, 'openGoal').mockImplementation(() => {})
  const onClose = vi.fn()
  await act(async () => root.render(<StoreProvider store={store}><GoalCreate root={project} onClose={onClose} {...props} /></StoreProvider>))
  return { store, onClose }
}

const typeSentence = (value: string): void => {
  const input = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="What should they do?"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('uses the shared New Team dialog with Just a Team selected', async () => {
  const { store } = await mount(vi.fn())
  expect(store.transport.request).toHaveBeenCalledWith('agent/list', { project })
  expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('New Team')
  expect(document.querySelector('[data-slot="selected-flow"]')?.textContent).toContain('Just a Team')
  expect(document.querySelector('[aria-label="Search Flows"]')).toBeNull()
  expect([...document.querySelectorAll('button')].some(one => one.textContent === 'Change')).toBe(true)
})

it('keeps a caller-known project refusal and reports successful reopening', async () => {
  const refusal = '/repo is outside every folder and repository opened here. Open it first.'
  const onProjectOpened = vi.fn()
  const { store } = await mount(vi.fn(), { task: 'Investigate the cart', projectProblem: refusal, onProjectOpened })
  vi.spyOn(store, 'openWorkspace').mockResolvedValue(true)
  expect(document.body.textContent).toContain(refusal)
  const recovery=document.querySelector('[role="alert"]')!.closest('[data-measure]')!
  expect(recovery.getAttribute('data-measure')).toBe('container')
  expect(recovery.querySelector('[data-floating]')).toBeNull()
  await act(async () => press('Open repo'))
  expect(onProjectOpened).toHaveBeenCalledOnce()
  expect(document.body.textContent).not.toContain(refusal)
  expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Investigate the cart')
})

const press = (words: string): void => {
  const button = [...document.querySelectorAll('button')].find(one => one.textContent?.includes(words))
  if (!button) throw new Error(`no button ${words}`)
  act(() => button.click())
}

it('creates once and retries only unfinished staffing', async () => {
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})
  const seatGoal = vi.fn().mockResolvedValueOnce({ id: 'seat-builder' })
    .mockRejectedValueOnce(new Error('Reviewer is already busy.')).mockResolvedValueOnce({ id: 'seat-reviewer' })
  const { store, onClose } = await mount(seatGoal)
  typeSentence('Ship the checkout rewrite')
  for (const name of ['Builder', 'Reviewer']) {
    const control = document.querySelector<HTMLButtonElement>(`[role="checkbox"][aria-label="Include ${name}"]`)!
    act(() => control.click())
  }
  press('Start')
  await act(async () => {})
  expect(store.startTeam).toHaveBeenCalledTimes(1)
  expect(seatGoal.mock.calls).toEqual([[seatRequest(builder)], [seatRequest(reviewer)]])
  expect(document.body.textContent).toContain('Reviewer is already busy.')
  const failure = document.querySelector('[role="alert"]')!
  expect(document.activeElement?.contains(failure)).toBe(true)
  expect(scroll.mock.contexts).toContain(document.activeElement)
  expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
  expect(onClose).not.toHaveBeenCalled()

  press('Retry unfinished')
  await act(async () => {})
  expect(store.startTeam).toHaveBeenCalledTimes(1)
  expect(seatGoal.mock.calls).toEqual([[seatRequest(builder)], [seatRequest(reviewer)], [seatRequest(reviewer)]])
  expect(store.openGoal).toHaveBeenCalledWith('g1')
  expect(onClose).toHaveBeenCalled()
  scroll.mockRestore()
})

it('validates the one required sentence and creates an unstaffed Goal', async () => {
  const { store } = await mount(vi.fn())
  expect([...document.querySelectorAll('button')].find(one => one.textContent?.includes('Start'))?.hasAttribute('disabled')).toBe(true)
  typeSentence('  A small goal  ')
  press('Start')
  await act(async () => {})
  expect(store.startTeam).toHaveBeenCalledWith({ root: '/repo', sentence: 'A small goal', checkout: 'shared' })
  expect(store.seatGoal).not.toHaveBeenCalled()
})

it('retains the task before seating and does not duplicate it when staffing is retried', async () => {
  const seatGoal = vi.fn().mockRejectedValueOnce(new Error('Builder is busy.')).mockResolvedValue({ id: 'seat-builder' })
  const { store, onClose } = await mount(seatGoal, { task: '  Investigate the cart  ', done: 'The cause is documented' })
  act(() => document.querySelector<HTMLButtonElement>('[aria-label="Include Builder"]')!.click())
  press('Start')
  await act(async () => {})
  expect(store.teamAdd).toHaveBeenCalledWith('g1', { title: 'Investigate the cart' })
  expect(seatGoal).toHaveBeenCalledExactlyOnceWith(seatRequest(builder))
  expect(vi.mocked(store.teamAdd).mock.invocationCallOrder[0]!).toBeLessThan(seatGoal.mock.invocationCallOrder[0]!)
  expect(onClose).not.toHaveBeenCalled()
  press('Retry unfinished')
  await act(async () => {})
  expect(store.startTeam).toHaveBeenCalledOnce()
  expect(store.teamAdd).toHaveBeenCalledOnce()
  expect(seatGoal.mock.calls).toEqual([[seatRequest(builder)], [seatRequest(builder)]])
  expect(onClose).toHaveBeenCalledOnce()
})

it('retries a refused initial task before seating or opening the same Team', async () => {
  const { store, onClose } = await mount(vi.fn(), { task: 'Investigate the cart', done: 'The cause is documented' })
  vi.mocked(store.teamAdd).mockRejectedValueOnce(new Error('The task could not be saved.'))
  press('Start')
  await act(async () => {})
  expect(document.body.textContent).toContain('The task could not be saved.')
  expect(store.openGoal).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
  press('Retry unfinished')
  await act(async () => {})
  expect(store.startTeam).toHaveBeenCalledOnce()
  expect(store.teamAdd).toHaveBeenCalledTimes(2)
  expect(store.openGoal).toHaveBeenCalledWith('g1')
})
