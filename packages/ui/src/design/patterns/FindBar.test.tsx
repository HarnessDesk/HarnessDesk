import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { FindBar } from './FindBar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => { container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })

const render = (over: Partial<React.ComponentProps<typeof FindBar>> = {}) => {
  const props = { label: 'Find in page', query: 'zebra', onQueryChange: vi.fn(), position: 2, total: 5, onStep: vi.fn(), onClose: vi.fn(), ...over }
  act(() => root.render(<FindBar {...props} />))
  return props
}
const field = () => container.querySelector<HTMLInputElement>('input')!
const key = (name: string, shiftKey = false) => act(() => { field().dispatchEvent(new KeyboardEvent('keydown', { key: name, shiftKey, bubbles: true, cancelable: true })) })

it('names the field for what is searched and counts from one', () => {
  render()
  expect(field().getAttribute('aria-label')).toBe('Find in page')
  expect(container.querySelector('[data-find-count]')?.textContent).toBe('2/5')
})

it('says nothing before a query and "No results" for one that finds nothing', () => {
  render({ query: '', total: 0 })
  expect(container.querySelector('[data-find-count]')?.textContent).toBe('')
  render({ query: 'giraffe', total: 0 })
  expect(container.querySelector('[data-find-count]')?.textContent).toBe('No results')
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="Next match"]')?.disabled).toBe(true)
})

it('answers Enter, Shift+Enter and Escape, and the buttons do the same', () => {
  const props = render()
  key('Enter'); expect(props.onStep).toHaveBeenLastCalledWith(true)
  key('Enter', true); expect(props.onStep).toHaveBeenLastCalledWith(false)
  key('Escape'); expect(props.onClose).toHaveBeenCalledTimes(1)
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Previous match"]')!.click())
  expect(props.onStep).toHaveBeenLastCalledWith(false)
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Close find"]')!.click())
  expect(props.onClose).toHaveBeenCalledTimes(2)
})

it('says it is searching while what it searches is still being read', () => {
  render({ total: null })
  expect(container.querySelector('[data-find-count]')?.textContent).toBe('Searching…')
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="Next match"]')?.disabled).toBe(true)
  render({ total: null, query: '' })
  expect(container.querySelector('[data-find-count]')?.textContent).toBe('')
})
