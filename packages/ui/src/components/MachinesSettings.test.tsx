import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { MachinesSettings, type MachinesBridge } from './MachinesSettings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let element: HTMLDivElement
beforeEach(() => {
  element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
})
afterEach(() => { act(() => root.unmount()); element.remove() })

const button = (label: string) => [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!
const enter = (label: string, value: string) => {
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

test('Machines is readable without a desktop bridge', async () => {
  await act(async () => root.render(<MachinesSettings />))
  expect(element.textContent).toContain('Machines are managed in the desktop app.')
  expect(button('Add machine')).toBeUndefined()
})

test('checks before saving and removes only after confirmation', async () => {
  const machine = { id: 'lab', name: 'Lab', destination: 'lab.example', state: 'not-running' } as const
  const add = vi.fn(async () => [machine])
  const remove = vi.fn(async () => [])
  const bridge: MachinesBridge = {
    list: async () => [],
    check: async () => ({ state: 'not-running' }),
    add, remove,
    open: async () => [],
    start: async () => [],
    onChange: () => () => {},
  }
  await act(async () => root.render(<MachinesSettings bridge={bridge} />))
  expect(element.textContent).toContain('This Mac')
  await act(async () => button('Add machine').click())
  await act(async () => { enter('Name', 'Lab'); enter('SSH destination', 'lab.example') })
  expect(add).not.toHaveBeenCalled()
  await act(async () => button('Check connection').click())
  expect(document.body.textContent).toContain('Host not running')
  await act(async () => button('Save machine').click())
  expect(add).toHaveBeenCalledWith('Lab', 'lab.example')
  expect(element.textContent).toContain('lab.example')
  await act(async () => button('Remove').click())
  expect(remove).not.toHaveBeenCalled()
  await act(async () => [...document.querySelectorAll('button')].filter(item => item.textContent?.trim() === 'Remove').at(-1)!.click())
  expect(remove).toHaveBeenCalledWith('lab')
})
