import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { ConversationThread, threadFollowsEnd } from './ConversationShell'
import { DecisionCard } from './DecisionCard'

/**
 * The dock floats over the thread and the thread reserves its measured height
 * as bottom padding. Reserving is not enough on its own: when a notice joins
 * the dock after the thread was scrolled to its end, the end moves and the
 * last message is left under the dock unless the thread follows it.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
interface Watcher { readonly callback: () => void, watching: boolean }
let watchers: Watcher[]
const resize = { forEach: (run: (callback: () => void) => void) => watchers.filter(watcher => watcher.watching).forEach(watcher => run(watcher.callback)), get length() { return watchers.filter(watcher => watcher.watching).length } }

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  watchers = []
  vi.stubGlobal('ResizeObserver', class {
    readonly #watcher: Watcher
    constructor(callback: () => void) { this.#watcher = { callback, watching: false }; watchers.push(this.#watcher) }
    observe() { this.#watcher.watching = true }
    disconnect() { this.#watcher.watching = false }
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const box = (element: HTMLElement, sizes: { scrollHeight: number, clientHeight: number }) => {
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => sizes.scrollHeight })
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => sizes.clientHeight })
}

it('keeps its end in view when the dock over it grows, while the reader is at the end', () => {
  act(() => root.render(<ConversationThread keepEnd><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  thread.scrollTop = 400
  act(() => thread.dispatchEvent(new Event('scroll')))

  sizes.scrollHeight = 1600
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(1600)
})

it('keeps following when the scroll it made is reported only after the thread grew again', () => {
  // A scroll event is delivered with the next frame, and a window in the background waits long for one: by then a
  // reply may have grown the thread, so the scroll the thread made itself reads as "not at the end". It is not the
  // reader leaving, and the next reply is still followed.
  act(() => root.render(<ConversationThread keepEnd><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  thread.scrollTop = 400
  act(() => thread.dispatchEvent(new Event('scroll')))

  sizes.scrollHeight = 1600
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(1600)
  sizes.scrollHeight = 2600
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(2600)
})

it('keeps following when the browser moves the thread down itself, as scroll anchoring does (#2149)', () => {
  // Content above the reader changes height (a row near the top, a card under an earlier reply) while a reply grows
  // the end. The browser shifts scrollTop down to keep what is in view still, and reports that as a scroll that is
  // neither the thread's own nor at the end. Nobody scrolled up, so the new reply is still followed.
  act(() => root.render(<ConversationThread keepEnd><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  thread.scrollTop = 400
  act(() => thread.dispatchEvent(new Event('scroll')))

  sizes.scrollHeight = 2000
  thread.scrollTop = 440
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(2000)
})

it('keeps following when content above shrinks and the browser moves the thread up, with no scroll by the person (#2149)', () => {
  // A card above the view folds while a reply grows the end. Scroll anchoring moves scrollTop up by what folded, which
  // reads as a scroll up; the content changed under it and nobody scrolled, so the reply is still followed.
  act(() => root.render(<ConversationThread keepEnd><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  thread.scrollTop = 400
  act(() => thread.dispatchEvent(new Event('scroll')))

  sizes.scrollHeight = 1600
  thread.scrollTop = 300
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(1600)
})

it('lets go of the end when the person scrolls up while the content changes', () => {
  act(() => root.render(<ConversationThread keepEnd><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  thread.scrollTop = 400
  act(() => thread.dispatchEvent(new Event('scroll')))

  act(() => thread.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 })))
  sizes.scrollHeight = 1600
  thread.scrollTop = 300
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(300)
})

const pointer = (type: string, pointerId = 1): Event => Object.assign(new Event(type, { bubbles: true }), { pointerId })

it('observes a held-pointer move before a reply or resize can follow, even before the scroll event arrives', () => {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  act(() => root.render(<ConversationThread keepEnd><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  thread.scrollTop = 400
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => thread.dispatchEvent(pointer('pointerdown')))
  now = 2000
  thread.scrollTop = 300
  sizes.scrollHeight = 1600
  // LeadPage checks this before following a new reply; ResizeObserver can
  // also run before the browser delivers the reader's pending scroll event.
  expect(threadFollowsEnd(thread)).toBe(false)
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(300)
})

it('goes on following its end while the pointer is on a card that only opens things', () => {
  const card = (request?: string) => <ConversationThread keepEnd>
    <DecisionCard heading="Upload finished" request={request} actions={<button>Open chat</button>} />
    <p>last message</p>
  </ConversationThread>
  act(() => root.render(card()))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  const grow = (): void => { sizes.scrollHeight += 100; act(() => resize.forEach(callback => callback())) }
  grow()
  act(() => thread.querySelector('button')!.dispatchEvent(pointer('pointerover')))
  grow()
  expect(thread.scrollTop).toBe(1400)

  // The same card with something to answer.
  act(() => root.render(card('result-1')))
  act(() => thread.querySelector('button')!.dispatchEvent(pointer('pointerover')))
  grow()
  expect(thread.scrollTop).toBe(1400)
})

it('stands still while the pointer is on a card that waits for an answer, and follows again when it leaves', () => {
  const card = (waits: boolean) => <ConversationThread keepEnd>
    <section data-slot="decision-card"><h3>Accept these changes?</h3>{waits && <div data-part="decision" data-asks=""><div data-part="decision-actions"><button>Accept</button></div></div>}</section>
    <p>last message</p>
  </ConversationThread>
  act(() => root.render(card(true)))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  const grow = (): void => { sizes.scrollHeight += 100; act(() => resize.forEach(callback => callback())) }
  grow()
  expect(thread.scrollTop).toBe(1300)

  act(() => thread.querySelector('button')!.dispatchEvent(pointer('pointerover')))
  grow()
  expect(threadFollowsEnd(thread)).toBe(false)
  expect(thread.scrollTop).toBe(1300)

  act(() => thread.querySelector('p')!.dispatchEvent(pointer('pointerover')))
  expect(thread.scrollTop).toBe(1400)

  // Out of the thread altogether, and a card that was answered under the pointer.
  act(() => thread.querySelector('h3')!.dispatchEvent(pointer('pointerover')))
  grow()
  expect(thread.scrollTop).toBe(1400)
  act(() => thread.dispatchEvent(pointer('pointerleave')))
  expect(thread.scrollTop).toBe(1500)
  act(() => thread.querySelector('h3')!.dispatchEvent(pointer('pointerover')))
  act(() => root.render(card(false)))
  grow()
  expect(thread.scrollTop).toBe(1600)
})

it('puts a card under the pointer back when something above it grew, and leaves a scroll of the reader alone', () => {
  act(() => root.render(<ConversationThread keepEnd><p>before</p><section data-slot="decision-card"><div data-part="decision" data-asks=""><div data-part="decision-actions"><button>Accept</button></div></div></section></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement, card = thread.querySelector('section')!
  const sizes = { scrollHeight: 800, clientHeight: 800 }
  box(thread, sizes)
  let above = 600
  vi.spyOn(card, 'getBoundingClientRect').mockImplementation(() => ({ top: above - thread.scrollTop }) as DOMRect)
  thread.scrollTop = 0
  act(() => thread.querySelector('button')!.dispatchEvent(pointer('pointerover')))
  above = 640
  sizes.scrollHeight = 840
  // The browser says what is under the pointer now before the thread hears of its new size.
  act(() => thread.querySelector('button')!.dispatchEvent(pointer('pointerover')))
  act(() => resize.forEach(callback => callback()))
  expect(card.getBoundingClientRect().top).toBe(600)

  thread.scrollTop = 10
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(10)
})

it('keeps still for a finger that touched the card, until it touches something else', () => {
  act(() => root.render(<ConversationThread keepEnd><section data-slot="decision-card"><div data-part="decision" data-asks=""><div data-part="decision-actions"><button>Accept</button></div></div></section><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  const grow = (): void => { sizes.scrollHeight += 100; act(() => resize.forEach(callback => callback())) }
  const touch = (type: string): Event => Object.assign(pointer(type), { pointerType: 'touch' })
  grow()
  act(() => thread.querySelector('button')!.dispatchEvent(touch('pointerover')))
  act(() => thread.dispatchEvent(touch('pointerleave')))
  grow()
  expect(thread.scrollTop).toBe(1300)
  // The message box, say: outside the thread.
  act(() => document.body.dispatchEvent(touch('pointerover')))
  expect(thread.scrollTop).toBe(1400)
})

it('does not take the reader back to the end for a pointer that leaves a card, when they had scrolled up', () => {
  act(() => root.render(<ConversationThread keepEnd><section data-slot="decision-card"><div data-part="decision" data-asks=""><div data-part="decision-actions"><button>Accept</button></div></div></section><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  box(thread, { scrollHeight: 1200, clientHeight: 800 })
  thread.scrollTop = 400
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => thread.querySelector('button')!.dispatchEvent(pointer('pointerover')))
  act(() => thread.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 })))
  thread.scrollTop = 200
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => thread.dispatchEvent(pointer('pointerleave')))
  expect(thread.scrollTop).toBe(200)
})

it('keeps a completed drag released when the pointerup arrives before its pending scroll event', () => {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  act(() => root.render(<ConversationThread keepEnd><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  thread.scrollTop = 400
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => thread.dispatchEvent(pointer('pointerdown')))
  now = 2000
  act(() => document.body.dispatchEvent(pointer('pointerup')))
  thread.scrollTop = 300
  sizes.scrollHeight = 1600
  expect(threadFollowsEnd(thread)).toBe(false)
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(300)
})

it('records the released drag before a background window delays the next scroll event past the grace period', () => {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  act(() => root.render(<ConversationThread keepEnd><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  thread.scrollTop = 400
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => thread.dispatchEvent(pointer('pointerdown')))
  now = 2000
  thread.scrollTop = 300
  sizes.scrollHeight = 1600
  act(() => document.body.dispatchEvent(pointer('pointerup')))
  now = 5000
  expect(threadFollowsEnd(thread)).toBe(false)
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(300)
})

it('lets go during a pointer drag longer than the gesture grace period, even while content grows (#2164)', () => {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  act(() => root.render(<ConversationThread keepEnd><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  thread.scrollTop = 400
  act(() => thread.dispatchEvent(new Event('scroll')))

  act(() => thread.dispatchEvent(pointer('pointerdown')))
  now = 2000
  sizes.scrollHeight = 1600
  thread.scrollTop = 300
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(300)
})

it.each(['pointerup', 'pointercancel'])('ends a drag on %s outside the thread, so later anchoring still follows', type => {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  act(() => root.render(<ConversationThread keepEnd><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  thread.scrollTop = 400
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => thread.dispatchEvent(pointer('pointerdown')))
  act(() => document.body.dispatchEvent(pointer(type)))

  now = 2000
  sizes.scrollHeight = 1600
  thread.scrollTop = 300
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(1600)
})

it('does not end another pointer\'s ongoing drag when the first pointer releases', () => {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  act(() => root.render(<ConversationThread keepEnd><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  thread.scrollTop = 400
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => thread.dispatchEvent(pointer('pointerdown', 1)))
  act(() => thread.dispatchEvent(pointer('pointerdown', 2)))
  act(() => document.body.dispatchEvent(pointer('pointerup', 1)))
  now = 2000
  sizes.scrollHeight = 1600
  thread.scrollTop = 300
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(300)
})

it('clears a held pointer when the window loses focus, so anchoring can follow again', () => {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  act(() => root.render(<ConversationThread keepEnd><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  thread.scrollTop = 400
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => thread.dispatchEvent(pointer('pointerdown')))
  act(() => window.dispatchEvent(new Event('blur')))
  now = 2000
  sizes.scrollHeight = 1600
  thread.scrollTop = 300
  act(() => thread.dispatchEvent(new Event('scroll')))
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(1600)
})

it('leaves a reader who scrolled up where they are', () => {
  act(() => root.render(<ConversationThread keepEnd><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  const sizes = { scrollHeight: 1200, clientHeight: 800 }
  box(thread, sizes)
  // The thread starts at its end; the reader scrolls up from there.
  act(() => resize.forEach(callback => callback()))
  thread.scrollTop = 100
  act(() => thread.dispatchEvent(new Event('scroll')))

  sizes.scrollHeight = 1600
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(100)
})

it('starts at its end before anyone scrolls, still calls the screen\'s own onScroll, and does nothing unasked', () => {
  const onScroll = vi.fn()
  act(() => root.render(<ConversationThread keepEnd onScroll={onScroll}><p>last message</p></ConversationThread>))
  const thread = container.firstElementChild as HTMLElement
  box(thread, { scrollHeight: 900, clientHeight: 800 })
  act(() => resize.forEach(callback => callback()))
  expect(thread.scrollTop).toBe(900)
  act(() => thread.dispatchEvent(new Event('scroll')))
  expect(onScroll).toHaveBeenCalledTimes(1)

  act(() => root.render(<ConversationThread><p>last message</p></ConversationThread>))
  expect(resize).toHaveLength(0)
})
