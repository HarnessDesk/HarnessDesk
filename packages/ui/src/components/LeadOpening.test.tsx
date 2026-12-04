import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { LeadOpening } from './LeadOpening'

it('Use goal selects the draft text, and an empty desk renders nothing', () => {
  const box = document.createElement('div'), root = createRoot(box), start = vi.fn()
  act(() => root.render(<LeadOpening jobs={[]} pending={false} hasDraft={false} onUse={start} />))
  expect(box.textContent).toBe('')
  const job = { id: 'run-1', title: 'Review finished run', goal: 'Draft a plan to review run-1.' }
  act(() => root.render(<LeadOpening jobs={[job]} pending={false} hasDraft={false} onUse={start} />))
  expect(start).not.toHaveBeenCalled()
  act(() => box.querySelector('button')!.click())
  expect(start).toHaveBeenCalledExactlyOnceWith(job.goal)
  act(() => root.unmount())
})
