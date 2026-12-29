import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { nothingTyped } from '../test/press-layout'
import { LeadDecision } from './LeadDecision'

const clean: (() => void)[] = []
afterEach(() => { clean.splice(0).forEach(fn => fn()); vi.useRealTimers() })
const mount = () => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box), approve = vi.fn()
  act(() => root.render(<LeadDecision id="plan" title="Review plan" pending={false} onApprove={approve} onDecline={vi.fn()} />))
  clean.push(() => { act(() => root.unmount()); box.remove() })
  const surface = box.querySelector<HTMLElement>('[data-slot="approval-card"]')!
  const digit = () => act(() => { surface.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true })) })
  return { surface, approve, digit }
}
it('a pointer press survives the microtask before focus and permits a decision digit', async () => {
  vi.useFakeTimers()
  nothingTyped()
  const { surface, approve, digit } = mount()
  // A press is deliberate once the card has stood there.
  act(() => vi.advanceTimersByTime(700))
  await act(async () => { surface.dispatchEvent(new Event('pointerdown', { bubbles: true })); await Promise.resolve() })
  act(() => surface.focus()); digit()
  expect(approve).toHaveBeenCalledOnce()
})
it('focus without a pointer press still guards a typed-through digit', () => {
  const { surface, approve, digit } = mount()
  act(() => surface.focus()); digit()
  expect(approve).not.toHaveBeenCalled()
})
it('takes no digit further along the same sentence, and one after a pause', () => {
  vi.useFakeTimers()
  nothingTyped()
  const { surface, approve, digit } = mount()
  act(() => surface.focus())
  for (let at = 0; at < 8; at += 1) {
    act(() => { surface.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })) })
    vi.advanceTimersByTime(120)
  }
  digit()
  expect(approve).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1_001)
  digit()
  expect(approve).toHaveBeenCalledOnce()
})
it.each(['focusin', 'timeout'])('consumes a pointer press at the following %s', async end => {
  vi.useFakeTimers()
  nothingTyped()
  const { surface, approve, digit } = mount()
  act(() => { surface.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
  if (end === 'focusin') act(() => { surface.focus(); surface.blur() })
  else await act(async () => vi.advanceTimersByTimeAsync(501))
  act(() => surface.focus()); digit()
  expect(approve).not.toHaveBeenCalled()
})

it('guards the fourth shortcut against typed-through input, then invokes the explicit PR action once deliberately focused', () => {
  vi.useFakeTimers()
  nothingTyped()
  const box = document.createElement('div'), root = createRoot(box), openPr = vi.fn()
  document.body.append(box)
  act(() => root.render(<LeadDecision type="result" id="result" title="Accept these changes?" pending={false} link={{ label: 'Open changes', run: vi.fn() }} onApprove={vi.fn()} onDecline={vi.fn()} onOpenPr={openPr} />))
  clean.push(() => { act(() => root.unmount()); box.remove() })
  const surface = box.querySelector<HTMLElement>('[data-slot="approval-card"]')!
  act(() => { surface.focus(); surface.dispatchEvent(new KeyboardEvent('keydown', { key: '4', bubbles: true })) })
  expect(openPr).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(700))
  act(() => { surface.dispatchEvent(new Event('pointerdown', { bubbles: true })); surface.dispatchEvent(new KeyboardEvent('keydown', { key: '4', bubbles: true })) })
  expect(openPr).not.toHaveBeenCalled()
  const show = surface.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!
  act(() => show.click())
  // The answer has only just come up.
  act(() => surface.dispatchEvent(new KeyboardEvent('keydown', { key: '4', bubbles: true })))
  expect(openPr).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(1_100))
  act(() => surface.dispatchEvent(new KeyboardEvent('keydown', { key: '4', bubbles: true })))
  expect(openPr).toHaveBeenCalledOnce()
})

it('takes no pointer press on an answer as it comes up, and opens what there is to read at once', () => {
  vi.useFakeTimers()
  nothingTyped()
  const box = document.createElement('div'), root = createRoot(box), approve = vi.fn(), open = vi.fn()
  document.body.append(box)
  act(() => root.render(<LeadDecision type="result" id="result" title="Accept these changes?" pending={false} link={{ label: 'Open changes', run: open }} onApprove={approve} onDecline={vi.fn()} />))
  clean.push(() => { act(() => root.unmount()); box.remove() })
  const point = (name: string) => {
    const target = [...box.querySelectorAll('button')].find(one => one.getAttribute('aria-label') === name)!
    for (const type of ['pointerdown', 'mousedown', 'click']) act(() => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 })) })
  }
  point('Approve')
  point('Open changes')
  expect(approve).not.toHaveBeenCalled()
  expect(open).toHaveBeenCalledOnce()
  act(() => vi.advanceTimersByTime(700))
  point('Approve')
  expect(approve).toHaveBeenCalledOnce()
})

it('keeps a typed-through digit guarded through a press it did not take', () => {
  vi.useFakeTimers()
  nothingTyped()
  const { surface, approve, digit } = mount()
  act(() => surface.focus())
  const target = surface.querySelector('button[aria-label="Approve"]')!
  act(() => { target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, detail: 1 })) })
  digit()
  expect(approve).not.toHaveBeenCalled()
})
