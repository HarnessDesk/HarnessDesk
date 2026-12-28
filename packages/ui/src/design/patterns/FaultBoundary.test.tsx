import { act, useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ActionError, Button, Dialog, FaultBoundary, faultRootOptions } from '../index'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SECRET = 'the words of a message, /work/demo/a.ts and https://example.com/private'
let host: HTMLDivElement, root: Root
let said: string[]
beforeEach(() => {
  said = []
  for (const level of ['error', 'warn', 'log', 'info'] as const) vi.spyOn(console, level).mockImplementation((...words) => { said.push(words.map(String).join(' ')) })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host, faultRootOptions)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks() })

let drawn = 0
const Part = ({ bad, words = 'drawn' }: { bad: boolean; words?: string }) => {
  drawn++
  if (bad) throw new RangeError(SECRET)
  return <p>{words}</p>
}
const buttons = () => [...host.querySelectorAll('button')]
const press = (name: string) => act(() => buttons().find(one => one.textContent === name)!.click())

describe('the three sizes', () => {
  for (const size of ['item', 'area'] as const) it(`says one sentence with one button in place of one ${size}, and leaves what is beside it`, () => {
    const show = (bad: boolean) => act(() => root.render(<><p>beside</p><FaultBoundary part="message" size={size}><Part bad={bad} /></FaultBoundary></>))
    show(true)
    expect(host.textContent).toBe('besideThis part couldn’t be shown.Try again')
    expect(buttons()).toHaveLength(1)
    show(false)
    press('Try again')
    expect(host.textContent).toBe('besidedrawn')
  })

  it('offers Reload for the whole window', () => {
    const reload = vi.fn()
    act(() => root.render(<FaultBoundary part="window" size="window" reload={reload}><Part bad /></FaultBoundary>))
    expect(host.textContent).toBe('This window couldn’t be shown.Reload')
    press('Reload')
    expect(reload).toHaveBeenCalledOnce()
  })

  it('offers Reload for a part whose file is gone after an update', () => {
    const reload = vi.fn()
    const Gone = () => { throw new TypeError('Failed to fetch dynamically imported module: http://127.0.0.1:1/assets/Settings-abc.js') }
    act(() => root.render(<FaultBoundary part="page" size="area" reload={reload}><Gone /></FaultBoundary>))
    expect(host.textContent).toBe('This part couldn’t be shown.Reload')
    press('Reload')
    expect(reload).toHaveBeenCalledOnce()
    expect(said).toEqual(['[fault] page load'])
  })

  it('holds what the caller works out while drawing, when that is given as a function', () => {
    act(() => root.render(<><p>beside</p><FaultBoundary part="turn">{() => { throw new Error(SECRET) }}</FaultBoundary></>))
    expect(host.textContent).toBe('besideThis part couldn’t be shown.Try again')
  })
})

describe('trying again', () => {
  it('draws another subject at once', () => {
    const show = (subject: string, bad: boolean) => act(() => root.render(<FaultBoundary part="conversation" subject={subject}><Part bad={bad} words={subject} /></FaultBoundary>))
    show('one', true)
    show('two', false)
    expect(host.textContent).toBe('two')
  })

  it('tries new content a few times while it streams, and the last of it for certain, then rests', () => {
    vi.useFakeTimers()
    const show = (words: string, bad: boolean) => act(() => root.render(<FaultBoundary part="message" subject="answer" content={words}><Part bad={bad} words={words} /></FaultBoundary>))
    show('0', true)
    drawn = 0
    // Ten seconds of an answer that brings new words fifty times a second.
    for (let at = 1; at <= 500; at++) { show(String(at), true); act(() => vi.advanceTimersByTime(20)) }
    expect(drawn).toBeGreaterThan(0)
    // React draws a part that throws twice before it gives up on it.
    expect(drawn).toBeLessThanOrEqual(12)
    // The last words can be drawn, and nothing comes after them.
    show('the end', false)
    act(() => vi.advanceTimersByTime(60_000))
    expect(host.textContent).toBe('the end')
    // It stands for a while, and then nothing is left running.
    act(() => vi.advanceTimersByTime(5_000))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does nothing by itself while nothing new comes', () => {
    vi.useFakeTimers()
    act(() => root.render(<FaultBoundary part="message" content="same"><Part bad /></FaultBoundary>))
    drawn = 0
    act(() => vi.advanceTimersByTime(600_000))
    act(() => root.render(<FaultBoundary part="message" content="same"><Part bad /></FaultBoundary>))
    act(() => vi.advanceTimersByTime(600_000))
    expect(drawn).toBe(0)
  })

  it('ends when a part breaks right after it was drawn, each time', () => {
    vi.useFakeTimers()
    let mounts = 0
    const Later = () => {
      const [bad, setBad] = useState(false)
      useEffect(() => { mounts++; setBad(true) }, [])
      if (bad) throw new Error(SECRET)
      return <p>for a moment</p>
    }
    const show = (content: number) => act(() => root.render(<FaultBoundary part="message" content={content}><Later /></FaultBoundary>))
    show(0)
    for (let at = 1; at <= 500; at++) { show(at); act(() => vi.advanceTimersByTime(20)) }
    expect(mounts).toBeLessThanOrEqual(12)
    expect(host.textContent).toBe('This part couldn’t be shown.Try again')
  })

  /** Draws at first, and fails once what it reads has come. */
  const Reads = ({ mounted }: { mounted: () => void }) => {
    const [read, setRead] = useState(false)
    useEffect(() => { mounted(); const timer = setTimeout(() => setRead(true), 300); return () => clearTimeout(timer) }, [])
    if (read) throw new Error(SECRET)
    return <p>Reading…</p>
  }

  it('waits longer each time for a part that fails just after it was drawn', () => {
    vi.useFakeTimers()
    const mounted = vi.fn()
    // Two minutes of new content, ten times a second.
    for (let at = 0; at < 1_200; at++) {
      act(() => root.render(<FaultBoundary part="message" subject="a" content={at}><Reads mounted={mounted} /></FaultBoundary>))
      act(() => vi.advanceTimersByTime(100))
    }
    // The first, then after 1, 2, 4, 8, 16 and 30 seconds.
    expect(mounted.mock.calls.length).toBeGreaterThan(5)
    expect(mounted.mock.calls.length).toBeLessThanOrEqual(9)
  })

  it('starts from a short wait again once the part has stood for a while', () => {
    vi.useFakeTimers()
    const show = (content: number, bad: boolean) => act(() => root.render(<FaultBoundary part="message" subject="a" content={content}><Part bad={bad} /></FaultBoundary>))
    show(0, true)
    for (let at = 1; at <= 20; at++) { show(at, true); act(() => vi.advanceTimersByTime(1_000)) }
    show(21, false)
    act(() => vi.advanceTimersByTime(60_000))
    expect(host.textContent).toBe('drawn')
    act(() => vi.advanceTimersByTime(5_000))
    show(22, true)
    show(23, false)
    act(() => vi.advanceTimersByTime(1_000))
    expect(host.textContent).toBe('drawn')
  })

  it('does not offer a dialog’s answer for the moment its content stands', () => {
    vi.useFakeTimers()
    let offered = 0
    const show = () => act(() => root.render(<Dialog title="Notes" onClose={() => {}} footer={<Button>Apply</Button>}><Reads mounted={() => {}} /></Dialog>))
    const apply = () => [...document.querySelectorAll('button')].some(one => one.textContent === 'Apply')
    show()
    act(() => vi.advanceTimersByTime(400))
    expect(apply()).toBe(false)
    for (let at = 0; at < 200; at++) { show(); act(() => vi.advanceTimersByTime(50)); if (apply()) offered++ }
    expect(offered).toBe(0)
  })

  it('leaves the keyboard on the button through a try that fails, and in the pane after one that works', () => {
    vi.useFakeTimers()
    const show = (content: number, bad: boolean) => act(() => root.render(<section tabIndex={-1}><FaultBoundary part="message" content={content}><Part bad={bad} /></FaultBoundary></section>))
    show(0, true)
    const button = buttons()[0]!
    button.focus()
    press('Try again')
    show(1, true)
    act(() => vi.advanceTimersByTime(60_000))
    expect(document.activeElement).toBe(button)
    show(2, false)
    press('Try again')
    expect(host.textContent).toBe('drawn')
    expect(document.activeElement).toBe(host.querySelector('section'))
  })
})

describe('the log', () => {
  it('gets the kind of error and which part, once, and no words of it', () => {
    vi.useFakeTimers()
    const show = (content: number) => act(() => root.render(<FaultBoundary part="message" content={content}><Part bad /></FaultBoundary>))
    show(0)
    for (let at = 1; at <= 20; at++) { show(at); act(() => vi.advanceTimersByTime(5_000)) }
    expect(said).toEqual(['[fault] message RangeError'])
  })

  it('never takes a name that is really words', () => {
    const Named = () => { throw Object.assign(new Error(SECRET), { name: SECRET }) }
    act(() => root.render(<FaultBoundary part="message"><Named /></FaultBoundary>))
    expect(said).toEqual(['[fault] message Error'])
  })

  it('keeps React’s own report of an uncaught error to the same two words', () => {
    // `act` takes an uncaught error for the test; the app has no `act`.
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
    try { flushSync(() => root.render(<Part bad />)) } finally { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true }
    expect(said).toEqual(['[fault] window RangeError'])
  })
})

it('tells its owner when it holds a fault and when it is over, and draws the owner’s own notice', () => {
  vi.useFakeTimers()
  const told = vi.fn()
  const show = (bad: boolean) => act(() => root.render(<FaultBoundary part="approval" onFault={told}
    fallback={({ label, again }) => <ActionError action={{ label, onSelect: again }}>Its own words.</ActionError>}><Part bad={bad} /></FaultBoundary>))
  show(true)
  expect(host.textContent).toBe('Its own words.Try again')
  expect(told.mock.calls).toEqual([[true]])
  press('Try again')
  expect(host.textContent).toBe('Its own words.Try again')
  show(false)
  press('Try again')
  expect(host.textContent).toBe('drawn')
  // Over once it has stood for a while, not the moment it was drawn.
  expect(told.mock.lastCall).toEqual([true])
  act(() => vi.advanceTimersByTime(5_000))
  expect(told.mock.lastCall).toEqual([false])
})
