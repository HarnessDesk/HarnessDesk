import { act, useLayoutEffect, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { itemId, turnId, type Turn } from '@harnessdesk/protocol'

import { useConversationHistory, type ConversationHistoryHandle } from './use-conversation-history'

/**
 * A long chat's turns, against a window that really has heights: jsdom lays
 * nothing out, so every box here is worked out from what the list drew. A turn
 * is 300px once it is awake, whatever was guessed for it before.
 */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const VIEW = 600, AWAKE = 300
let host: HTMLDivElement
let root: Root
let idle: IdleRequestCallback[] = []
let clock = 0
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  idle = []
  clock = 10_000
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => idle.push(callback))
  vi.stubGlobal('cancelIdleCallback', (id: number) => { idle[id - 1] = () => {} })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return boxOf(this) })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const heightOf = (row: Element): number => Number((row as HTMLElement).dataset.height)
const boxOf = (element: Element): DOMRect => {
  if (element.matches('[data-live-transcript]')) return new DOMRect(0, 0, 800, VIEW)
  const scroller = element.closest<HTMLElement>('[data-live-transcript]')
  if (!scroller || !element.hasAttribute('data-height')) return new DOMRect()
  let top = -scroller.scrollTop
  for (const row of scroller.querySelectorAll('[data-height]')) {
    if (row === element) return new DOMRect(0, top, 800, heightOf(row))
    top += heightOf(row)
  }
  return new DOMRect()
}

const turnsOf = (count: number, from = 0): Turn[] => Array.from({ length: count }, (_, index) => ({
  id: turnId(`t${from + index}`), status: 'completed',
  items: [{ id: itemId(`a${from + index}`), type: 'assistantMessage', text: 'x'.repeat(100) }],
}) as unknown as Turn)

let history: ConversationHistoryHandle
let blockOf: ReadonlyMap<string, number>
let scroller: HTMLDivElement
const pinned = { current: true }
const List = ({ turns, streaming = false }: { turns: readonly Turn[]; streaming?: boolean }) => {
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(() => { scroll.current!.scrollTop = scroll.current!.querySelectorAll('[data-height]').length * 10_000 })
  const { resting, blocks, handle } = useConversationHistory({ turns, scroll, pinned, follow, streaming })
  history = handle
  blockOf = blocks
  useLayoutEffect(() => { scroller = scroll.current! })
  // One block for each turn: what a block adds is the browser's business, and the list's own test.
  return <div ref={scroll} data-live-transcript><div data-transcript-content><div data-slot="page">
    <div data-turns-block={blocks.get(turns[0]!.id)}>{turns.map(turn => {
      const rest = resting.get(turn.id)
      if (rest && !rest.drawn) return <div key={turn.id} data-turns-waiting="" data-turns-from={turn.id} data-turns-count={1} data-height={rest.height} />
      return <div key={turn.id} data-turn={turn.id} {...(rest ? { 'data-turn-resting': '' } : {})} data-height={rest ? rest.height : AWAKE} />
    })}</div>
  </div></div></div>
}
const show = (turns: readonly Turn[], streaming = false) => act(() => root.render(<List turns={turns} streaming={streaming} />))
const drawn = () => scroller.querySelectorAll('[data-turn]').length
const awake = () => [...scroller.querySelectorAll<HTMLElement>('[data-turn]:not([data-turn-resting])')].map(row => row.dataset.turn)
const topOf = (id: string) => scroller.querySelector(`[data-turn="${id}"]`)!.getBoundingClientRect().top
/** What an idle window does: one waiting callback, then the timers behind it. */
const rest = () => act(() => { idle.splice(0).forEach(callback => callback({ didTimeout: false, timeRemaining: () => 20 })) })
const pass = (ms: number) => act(() => { clock += ms; vi.advanceTimersByTime(ms) })
const settle = () => { for (let step = 0; step < 400; step++) { pass(500); rest() } }
const scrollTo = (top: number) => act(() => { scroller.scrollTop = top; scroller.dispatchEvent(new Event('scroll')) })

it('draws a chat of up to 127 turns whole', () => {
  show(turnsOf(127))
  expect(awake()).toHaveLength(127)
})

it('opens a long chat on its last turns, with the height of the others kept for them', () => {
  show(turnsOf(1_000))
  expect(drawn()).toBe(16)
  expect(awake().at(-1)).toBe('t999')
  expect(scroller.querySelectorAll('[data-turns-waiting]')).toHaveLength(984)
})

it('puts the others in while nobody is waiting, and none of it moves what is on screen', () => {
  pinned.current = false
  show(turnsOf(200))
  scrollTo(184 * 168 + 1_000)
  const read = topOf('t190')
  settle()
  expect(drawn()).toBe(200)
  expect(topOf('t190')).toBe(read)
})

it('puts nothing in just after a key, a press or a scroll, nor while an answer is written', () => {
  const turns = turnsOf(400)
  show(turns)
  pass(500); rest()
  const before = drawn()
  expect(before).toBeGreaterThan(16)
  for (const event of [new KeyboardEvent('keydown', { key: 'a' }), new WheelEvent('wheel')]) {
    act(() => { window.dispatchEvent(event) })
    rest(); pass(200); rest()
    expect(drawn()).toBe(before)
    pass(300)
  }
  // Held down, a scrollbar or a selection can stand still for as long as it likes.
  act(() => { window.dispatchEvent(new MouseEvent('pointerdown')) })
  for (let step = 0; step < 5; step++) { pass(1_000); rest() }
  expect(drawn()).toBe(before)
  act(() => { window.dispatchEvent(new MouseEvent('pointerup')) })
  pass(500); rest()
  const after = drawn()
  expect(after).toBeGreaterThan(before)
  show(turns, true)
  settle()
  expect(drawn()).toBe(after)
  show(turns, false)
  settle()
  expect(drawn()).toBe(400)
})

it('wakes what a scroll comes near before it is in sight, and keeps the reader on the same line', () => {
  pinned.current = false
  show(turnsOf(300))
  scrollTo(284 * 168 + 1_500)
  const line = awake()[3]!
  const read = topOf(line)
  scrollTo(scroller.scrollTop - 1_400)
  expect(topOf(line)).toBe(read + 1_400)
  const view = [...scroller.querySelectorAll<HTMLElement>('[data-height]')].filter(row => {
    const { top, bottom } = row.getBoundingClientRect()
    return bottom > -2 * VIEW && top < 3 * VIEW
  })
  expect(view.length).toBeGreaterThan(8)
  expect(view.every(row => row.dataset.turn !== undefined && row.dataset.turnResting === undefined)).toBe(true)
})

it('has a turn that is asked for there at once, with enough around it to fill the view', () => {
  show(turnsOf(2_000))
  expect(history.isClearTo('t20')).toBe(false)
  act(() => { expect(history.reveal('t20')).toBe(true) })
  expect(awake()).toEqual(expect.arrayContaining(['t18', 't19', 't20', 't21', 't22']))
  // Not all that lies between.
  expect(drawn()).toBeLessThan(50)
  act(() => { expect(history.reveal('nowhere')).toBe(false) })
})

it('lets turns rest again far from the reader, at the height they had', () => {
  pinned.current = false
  show(turnsOf(200))
  settle()
  scrollTo(0)
  settle()
  expect(awake()).not.toContain('t190')
  const slept = scroller.querySelector<HTMLElement>('[data-turn="t190"]')!
  expect(slept.dataset.height).toBe(String(AWAKE))
  // The end stays ready: an answer is written there.
  expect(awake()).toContain('t199')
  expect(awake()).toContain('t0')
})

it('wakes the whole chat for printing and for a copy that spans it, and lets it rest again after', () => {
  show(turnsOf(300))
  act(() => { window.dispatchEvent(new Event('beforeprint')) })
  expect(awake()).toHaveLength(300)
  act(() => { window.dispatchEvent(new Event('afterprint')) })
  expect(drawn()).toBe(300)
  expect(awake().length).toBeLessThan(30)
  act(() => root.unmount())
  root = createRoot(host)
  show(turnsOf(300))
  document.getSelection()!.selectAllChildren(scroller)
  act(() => { document.dispatchEvent(new Event('copy')) })
  expect(awake()).toHaveLength(300)
  // Not while it is selected; once that is let go.
  settle()
  expect(awake()).toHaveLength(300)
  document.getSelection()!.removeAllRanges()
  act(() => { document.dispatchEvent(new Event('selectionchange')) })
  settle()
  expect(drawn()).toBe(300)
  expect(awake().length).toBeLessThan(30)
})

it('puts nothing in under a selection of the whole chat, and goes on once it is let go', () => {
  show(turnsOf(300))
  document.getSelection()!.selectAllChildren(scroller)
  settle()
  expect(drawn()).toBe(16)
  document.getSelection()!.removeAllRanges()
  act(() => { document.dispatchEvent(new Event('selectionchange')) })
  settle()
  expect(drawn()).toBe(300)
})

it('lets turns rest far from the reader while an answer is written, and leaves the running one and those near', () => {
  const turns = turnsOf(200)
  pinned.current = false
  show(turns)
  settle()
  scrollTo(1_000_000)
  for (let top = 190 * AWAKE; top > 20 * AWAKE; top -= VIEW) scrollTo(top)
  const read = awake().length
  expect(read).toBeGreaterThan(60)
  show(turns, true)
  settle()
  expect(awake().length).toBeLessThan(40)
  expect(awake()).toContain('t199')
  expect(drawn()).toBe(200)
})

it.each([60, 200])('gives no two groups of turns one key when turns come in the middle, move or are renamed, in a chat of %i', count => {
  const apart = (turns: readonly Turn[]) => {
    show(turns)
    const groups = turns.map(turn => blockOf.get(turn.id)!).filter((block, index, all) => block !== all[index - 1])
    expect(groups).not.toContain(undefined)
    expect(groups.length).toBe(new Set(groups).size)
    return groups.length
  }
  const turns = turnsOf(count), renamed = (list: readonly Turn[], which: (index: number) => boolean) => list.map((turn, index) => which(index) ? { ...turn, id: turnId(`n-${turn.id}`) } : turn)
  const opened = apart(turns)
  expect(opened).toBe(Math.ceil(count / 32))
  for (const at of [0, 10, 32, 50]) for (const more of [1, 20, 70]) {
    apart([...turns.slice(0, at), ...turnsOf(more, 1_000), ...turns.slice(at)])
    apart(turns)
  }
  apart(renamed(turns, index => index === 40))
  apart(renamed(turns, index => index > 10 && index < 45))
  apart(turns)
  apart([...turns.slice(40), ...turns.slice(0, 40)])
  apart([...turns.slice(0, 5), turns[50]!, ...turns.slice(5, 50), ...turns.slice(51)])
  apart(turns.filter((_, index) => index % 3 > 0))
  // And no more groups than it began with, give or take what came in between.
  expect(apart(turns)).toBeLessThan(opened + 8)
})

it('takes a history that arrives after its chat was opened as an opening, and a new turn as one more', () => {
  show(turnsOf(1))
  show(turnsOf(1_000))
  expect(drawn()).toBeLessThan(20)
  show(turnsOf(1_001))
  expect(awake()).toContain('t1000')
  expect(drawn()).toBeLessThan(20)
})
