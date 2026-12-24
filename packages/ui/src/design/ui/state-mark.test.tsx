import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { StateMark } from './state-mark'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement
let root: Root
beforeEach(() => { container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })
const mark = () => container.querySelector<HTMLElement>('[data-slot="state-mark"]')!

it('reads a state from its own word and leaves a word that asks for nothing plain', () => {
  const read = (word: string): string => { act(() => root.render(<StateMark>{word}</StateMark>)); return mark().dataset['state']! }
  expect(['Working', 'Running', 'Needs you', 'Done', 'Recorded', 'Failed', 'Unavailable'].map(read))
    .toEqual(['working', 'working', 'needs', 'done', 'done', 'failed', 'failed'])
  expect(['Idle', 'Not started', 'Stopped', 'Away'].map(read)).toEqual(['quiet', 'quiet', 'quiet', 'quiet'])
})

it('gives each state one mark, and a quiet one none', () => {
  act(() => root.render(<StateMark state="working">Working</StateMark>))
  expect(mark().querySelector('[data-slot="spinner"], svg')).not.toBeNull()
  act(() => root.render(<StateMark state="done">Done</StateMark>))
  expect(mark().querySelector('.lucide-check')).not.toBeNull()
  for (const [state, tone] of [['needs', 'warning'], ['failed', 'danger']] as const) {
    act(() => root.render(<StateMark state={state}>Needs you</StateMark>))
    expect(mark().querySelector(`[data-slot="dot"][data-tone="${tone}"]`)).not.toBeNull()
  }
  act(() => root.render(<StateMark state="quiet">Idle</StateMark>))
  expect(mark().children).toHaveLength(1)
  // A mark never speaks twice: the word beside it already says the state.
  act(() => root.render(<StateMark state="working">Working</StateMark>))
  expect(mark().firstElementChild?.getAttribute('aria-hidden')).toBe('true')
})

it('keeps each detail in one piece after the word, and the whole of it on hover', () => {
  act(() => root.render(<StateMark state="working" details={['1 of 3', '2m']} title="Working · 1 of 3 · 2m">Working</StateMark>))
  expect(mark().textContent).toBe('Working · 1 of 3 · 2m')
  expect(mark().title).toBe('Working · 1 of 3 · 2m')
  expect([...mark().querySelectorAll('.whitespace-pre')].map(detail => detail.textContent)).toEqual([' · 1 of 3', ' · 2m'])
})
