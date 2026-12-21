import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { JobWakeSection } from './SettingsJobWake'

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
})

const mount = (load: () => Promise<boolean>, save: (value: boolean) => Promise<boolean>) => {
  const snapshot = { ...emptySnapshot(), status: 'open' } as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, loadJobWake: load, setJobWake: save } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><JobWakeSection /></StoreProvider>))
}

const toggle = (): HTMLElement => document.body.querySelector<HTMLElement>('[aria-label="Wake the agent that started it"]')!
const on = (): boolean => toggle().getAttribute('aria-checked') === 'true'

it('reads whether a job’s end wakes the agent, and waits for the read before it can be changed', async () => {
  let answer!: (value: boolean) => void
  mount(vi.fn(() => new Promise<boolean>((yes) => { answer = yes })), vi.fn(async () => true))
  expect(toggle().hasAttribute('data-disabled') || toggle().getAttribute('aria-disabled') === 'true' || (toggle() as HTMLButtonElement).disabled).toBe(true)
  await act(async () => answer(true))
  expect(on()).toBe(true)
  expect(document.body.textContent).toContain('When a background job ends')
  expect(document.body.textContent).toContain('the notice still goes into the conversation')
})

it('keeps a change once it is saved, and puts the switch back when the write does not land', async () => {
  const save = vi.fn(async (value: boolean) => value === false)
  mount(vi.fn(async () => true), save)
  await act(async () => {})
  await act(async () => { toggle().click() })
  expect(save).toHaveBeenLastCalledWith(false)
  expect(on()).toBe(false)
  await act(async () => { toggle().click() })
  expect(save).toHaveBeenLastCalledWith(true)
  expect(on()).toBe(false)
})
