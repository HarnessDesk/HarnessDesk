import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import SettingsChatNames from './SettingsChatNames'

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

const toggle = (): HTMLElement => document.body.querySelector<HTMLElement>('[aria-label="Name chats automatically"]')!
const on = (): boolean => toggle().getAttribute('aria-checked') === 'true'

it('says whether chats are named automatically, saves a change, and puts the switch back when it could not be saved', async () => {
  const snapshot = { ...emptySnapshot(), status: 'open' } as AppSnapshot
  const save = vi.fn(async (value: boolean) => value === false)
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, loadNameChats: async () => true, setNameChats: save } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><SettingsChatNames /></StoreProvider>))
  await act(async () => {})
  expect(on()).toBe(true)
  await act(async () => { toggle().click() })
  expect(save).toHaveBeenLastCalledWith(false)
  expect(on()).toBe(false)
  await act(async () => { toggle().click() })
  expect(save).toHaveBeenLastCalledWith(true)
  expect(on()).toBe(false)
})
