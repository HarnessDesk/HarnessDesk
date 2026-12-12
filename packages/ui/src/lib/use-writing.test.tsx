import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { AgentItem } from '@harnessdesk/protocol'

import { WRITING_QUIET_MS, useWriting } from './use-writing'

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

const Probe = ({ last }: { last: AgentItem | undefined }) => <span>{useWriting(last) ? 'writing' : 'still'}</span>
const draw = (last: AgentItem | undefined) => act(() => root.render(<Probe last={last} />))
const message = (text: string, extra: Partial<AgentItem> = {}) =>
  ({ id: 'answer-1', type: 'assistantMessage', text, phase: 'final', ...extra }) as unknown as AgentItem

it('is writing while a message grows, and not once it has sat still', () => {
  draw(message('Here'))
  expect(container.textContent).toBe('writing')
  act(() => { vi.advanceTimersByTime(WRITING_QUIET_MS - 500) })
  draw(message('Here is'))
  act(() => { vi.advanceTimersByTime(WRITING_QUIET_MS - 500) })
  // It grew inside the window, so the clock started again.
  expect(container.textContent).toBe('writing')
  act(() => { vi.advanceTimersByTime(600) })
  expect(container.textContent).toBe('still')
  draw(message('Here is more'))
  expect(container.textContent).toBe('writing')
})

it('is not writing a message the runtime ended, a step, or nothing', () => {
  draw(message('Done', { completedAt: Date.now() } as Partial<AgentItem>))
  expect(container.textContent).toBe('still')
  draw({ id: 'command-1', type: 'command', status: 'inProgress' } as unknown as AgentItem)
  expect(container.textContent).toBe('still')
  draw(undefined)
  expect(container.textContent).toBe('still')
})
