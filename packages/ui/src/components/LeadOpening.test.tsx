import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { LeadOpening } from './LeadOpening'

it('a suggestion says what it is and in which project; pressing it only puts its words in the box, and an empty desk renders nothing', () => {
  const box = document.createElement('div'), root = createRoot(box), start = vi.fn()
  act(() => root.render(<LeadOpening jobs={[]} pending={false} hasDraft={false} onUse={start} />))
  expect(box.textContent).toBe('')
  const job = { id: 'run-1', kind: 'finished' as const, title: 'Review finished run', goal: 'Draft a plan to review run-1.' }
  act(() => root.render(<LeadOpening jobs={[job]} project="demo" pending={false} hasDraft={false} onUse={start} />))
  expect(box.querySelector('button')!.textContent).toBe('Review finished rundemo')
  expect(start).not.toHaveBeenCalled()
  act(() => box.querySelector('button')!.click())
  expect(start).toHaveBeenCalledExactlyOnceWith(job.goal)
  // While a message is on its way a press does nothing.
  act(() => root.render(<LeadOpening jobs={[job]} project="demo" pending hasDraft={false} onUse={start} />))
  act(() => box.querySelector('button')!.click())
  expect(start).toHaveBeenCalledTimes(1)
  act(() => root.unmount())
})
