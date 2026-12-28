import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { sessionKey, type Approval, type RuntimeId, type RuntimeInfo } from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { Approvals } from './Approvals'

/*
 * A request comes up by itself. A press already on its way to what stood
 * there, or the second half of a double press, must not answer it unread.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const RUNTIME = 'agent-a' as unknown as RuntimeId
const SESSION = 'session-1'
const KEY = sessionKey(RUNTIME, SESSION)
const info = { id: RUNTIME, name: 'Agent A', capabilities: {}, presentation: { name: 'Agent A' } } as unknown as RuntimeInfo

const command = (id: string) => ({
  id, sessionId: SESSION, requestedAt: 0, type: 'command', command: `echo ${id}`, cwd: '/tmp', actions: [],
  options: [{ id: 'yes', label: 'Run it', intent: 'approve' }, { id: 'no', label: "Don't run it", intent: 'deny' }],
}) as unknown as Approval

const question = {
  id: 'question-1', sessionId: SESSION, requestedAt: 0, type: 'userInput',
  questions: [{ id: 'where', question: 'Where to?', options: [{ id: 'staging', label: 'Staging' }, { id: 'live', label: 'Live' }] }],
} as unknown as Approval

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete (HTMLElement.prototype as { checkVisibility?: unknown }).checkVisibility
  delete (document as { hidden?: boolean }).hidden
})

const respond = vi.fn(async () => ({ ok: true }))
beforeEach(() => respond.mockClear())

const show = (approvals: readonly Approval[], props: Parameters<typeof Approvals>[0] = {}) => {
  const snapshot: AppSnapshot = {
    ...emptySnapshot(), status: 'open', activeRuntime: RUNTIME, runtimes: [info],
    approvals: approvals.map(approval => ({ key: KEY, approval })),
  }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, respondToApproval: respond } as unknown as AppStore
  act(() => root.render(
    <StoreProvider store={store}>
      <PaneProvider scope={{ paneId: 'pane-1' as never, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}>
        <Approvals {...props} />
      </PaneProvider>
    </StoreProvider>,
  ))
}

const button = (label: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll('button')].find(one => (one.getAttribute('aria-label') ?? one.textContent) === label)
  if (!found) throw new Error(`no button ${label}`)
  return found
}
const fire = (target: Element, type: string, detail = 1): MouseEvent => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, detail })
  act(() => { target.dispatchEvent(event) })
  return event
}
/** A press of the pointer, as a browser sends one. */
const press = (label: string, detail = 1): void => {
  const target = button(label)
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) fire(target, type, detail)
}
const wait = (ms: number): void => { act(() => { vi.advanceTimersByTime(ms) }) }

it.each(['overlay', 'docked'] as const)('takes no press of the pointer as a request comes up, and takes the next one (%s)', placement => {
  show([command('a')], { placement })
  press('Run it')
  press("Don't run it")
  expect(respond).not.toHaveBeenCalled()
  // Nothing looks refused, and nothing is half done.
  expect(button('Run it').disabled).toBe(false)
  expect(button('Run it').getAttribute('aria-busy')).not.toBe('true')
  wait(599)
  press('Run it')
  expect(respond).not.toHaveBeenCalled()
  wait(1)
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it('gives the second of two stacked requests moments of its own', () => {
  show([command('a'), command('b')])
  expect(document.body.textContent).toContain('1 of 2')
  wait(2000)
  press('Run it')
  expect(respond).toHaveBeenLastCalledWith(KEY, 'a', expect.anything())
  // The second takes the first's place in the same frame; the double press lands on it.
  show([command('b')])
  press('Run it', 2)
  expect(respond).toHaveBeenCalledTimes(1)
  wait(600)
  press('Run it')
  expect(respond).toHaveBeenLastCalledWith(KEY, 'b', expect.anything())
})

it('takes no press that began before the request stood there', () => {
  fire(document.body, 'pointerdown')
  show([command('a')])
  wait(700)
  fire(button('Run it'), 'click')
  expect(respond).not.toHaveBeenCalled()
  // Nor one begun in its first moments and let go after them.
  show([command('b')])
  fire(button('Run it'), 'pointerdown')
  wait(700)
  fire(button('Run it'), 'click')
  expect(respond).not.toHaveBeenCalled()
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it('leaves the focus where it was when it takes no press, so the next space bar answers nothing', () => {
  show([command('a')])
  expect(fire(button('Run it'), 'mousedown').defaultPrevented).toBe(true)
  wait(600)
  expect(fire(button('Run it'), 'mousedown').defaultPrevented).toBe(false)
})

it('takes a press with no place on the screen, and a number key, at once', () => {
  show([command('a')])
  fire(button('Run it'), 'click', 0)
  expect(respond).toHaveBeenCalledOnce()
  show([command('b')], { placement: 'docked' })
  const card = container.querySelector('[data-slot="approval-card"]')!
  act(() => { card.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true })) })
  expect(respond).toHaveBeenCalledTimes(2)
})

it('holds the choices of a question the same way', () => {
  show([question])
  press('Live')
  expect(button('Live').hasAttribute('data-selected')).toBe(false)
  press('Cancel')
  expect(respond).not.toHaveBeenCalled()
  wait(600)
  press('Live')
  expect(button('Live').hasAttribute('data-selected')).toBe(true)
})

it('leaves what is not an answer free at once', () => {
  const open = vi.fn()
  show([command('a')], { placement: 'docked', requester: { name: 'Implementer', open } })
  press('Open conversation')
  expect(open).toHaveBeenCalledOnce()
})

it('starts over when a request that was hidden comes back', () => {
  let shown = true
  ;(HTMLElement.prototype as { checkVisibility?: () => boolean }).checkVisibility = () => shown
  show([command('a')])
  wait(2000)
  // Another tab is brought over it, and then taken away again.
  shown = false
  wait(500)
  shown = true
  press('Run it')
  expect(respond).not.toHaveBeenCalled()
  wait(600)
  // The window goes away and comes back.
  Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  press('Run it')
  expect(respond).not.toHaveBeenCalled()
  wait(600)
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it('starts over when the answers are scrolled back into view', () => {
  let tell: (seen: boolean) => void = () => {}
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { tell = seen => callback([{ isIntersecting: seen }]) }
    observe() {}
    disconnect() {}
  })
  show([command('a')], { placement: 'docked' })
  act(() => tell(false))
  wait(2000)
  act(() => tell(true))
  press('Run it')
  expect(respond).not.toHaveBeenCalled()
  wait(600)
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})
