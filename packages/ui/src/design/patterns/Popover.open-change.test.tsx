import { act, StrictMode, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { dismissOverlays } from '../../lib/overlays'
import { Popover } from './Popover'

/**
 * A caller told the menu opened or closed, and who is allowed to hear it when.
 *
 * `onOpenChange` is the caller's to act on — the seat's menu resets its folds
 * from it — and a caller acting on it sets its own state. Called from inside
 * the popover's own state updater, that set happened while React was
 * rendering the popover: "Cannot update a component while rendering a
 * different component" on every open (#973). Pinned: the caller hears each
 * change once, and hearing it never updates the caller during a render.
 */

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
  vi.restoreAllMocks()
})

const Caller = ({ heard }: { heard: (open: boolean) => void }) => {
  const [times, setTimes] = useState(0)
  return (
    <>
      <span data-times>{times}</span>
      <Popover
        label="Open"
        onOpenChange={(open) => {
          heard(open)
          setTimes((value) => value + 1)
        }}
      >
        {() => <span>Inside</span>}
      </Popover>
    </>
  )
}

const click = (element: Element): void => {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

it('tells its caller it opened and closed, once each, and never while rendering', () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const heard = vi.fn()
  // StrictMode runs state updaters twice, during render — which is where an
  // updater with a side effect shows itself.
  act(() => root.render(<StrictMode><Caller heard={heard} /></StrictMode>))
  const trigger = container.querySelector('button')
  if (!trigger) throw new Error('no trigger')

  click(trigger)
  expect(document.body.textContent).toContain('Inside')
  click(trigger)

  expect(heard.mock.calls).toEqual([[true], [false]])
  expect(container.querySelector('[data-times]')?.textContent).toBe('2')
  const duringRender = errors.mock.calls.filter((call) => String(call[0]).includes('while rendering a different component'))
  expect(duringRender).toEqual([])
})

it('tells its caller again when it opens after something else dismissed it', () => {
  const heard = vi.fn()
  act(() => root.render(<StrictMode><Caller heard={heard} /></StrictMode>))
  const trigger = container.querySelector('button')
  if (!trigger) throw new Error('no trigger')

  click(trigger)
  // A dialog opening, the floating sidebar going away: the menu is dismissed
  // without its own trigger or Escape.
  act(() => dismissOverlays())
  expect(document.body.textContent).not.toContain('Inside')
  click(trigger)

  expect(heard.mock.calls).toEqual([[true], [false], [true]])
})

it('keeps a disabled icon trigger named and explains why it cannot open', () => {
  const heard = vi.fn()
  act(() => root.render(<Popover label={<span />} title="View" disabled
    reason="This view has no layout choices" onOpenChange={heard}>
    {() => <span>Inside</span>}
  </Popover>))
  const trigger = container.querySelector<HTMLButtonElement>('button')!
  expect(trigger.disabled).toBe(true)
  expect(trigger.getAttribute('aria-label')).toBe('View')
  expect(trigger.title).toBe('This view has no layout choices')
  click(trigger)
  expect(document.body.textContent).not.toContain('Inside')
  expect(heard).not.toHaveBeenCalled()
})

it('marks only a narrowed shared trigger and clears the marker when the view is reset', () => {
  const draw = (narrowed: boolean) => <Popover label={<span />} title="View" narrowed={narrowed}>
    {() => null}
  </Popover>
  act(() => root.render(draw(true)))
  expect(container.querySelector('button')?.getAttribute('data-filtered')).toBe('true')
  act(() => root.render(draw(false)))
  expect(container.querySelector('button')?.hasAttribute('data-filtered')).toBe(false)
})

// 2026-12-15: New Team's Model menu opened above its trigger, then moved below it while open and
// covered the footer. The side it first took is kept until it closes; reopened, it is decided afresh.
it('keeps the side it opened on until it closes', async () => {
  const frames = () => act(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null))))
  })
  const Placed = ({ drop }: { drop: 'up' | 'down' }) => <Popover label="Open" drop={drop}>{() => <span>Inside</span>}</Popover>
  act(() => root.render(<Placed drop="up" />))
  const trigger = container.querySelector('button')!
  click(trigger)
  await frames()
  const side = () => document.querySelector('[data-popup-kind="menu"]')?.getAttribute('data-side')
  expect(side()).toBe('top')
  act(() => root.render(<Placed drop="down" />))
  await frames()
  expect(side()).toBe('top')
  click(trigger)
  await frames()
  click(trigger)
  await frames()
  expect(side()).toBe('bottom')
})
