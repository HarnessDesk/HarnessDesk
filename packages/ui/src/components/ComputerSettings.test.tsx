import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import { ACCESSIBILITY_ELSEWHERE } from '../lib/mac-permissions'
import { previewStore } from '../preview/harness'
import { ComputerSettingsSection } from './ComputerSettings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let cleanup = () => {}
afterEach(() => { cleanup(); document.body.innerHTML = '' })
const state = { available: true, settings: { enabled: false, alwaysAllow: ['com.apple.TextEdit'], alwaysDeny: ['com.acme.Private'] }, permissions: { accessibility: false, screenRecording: true } }
const mount = async (overrides = {}) => {
  const store = previewStore()
  const api = { readComputer: vi.fn(async () => state), configureComputer: vi.fn(async settings => ({ ...state, settings })), requestComputerPermissions: vi.fn(async () => state), openComputerPermissionSettings: vi.fn(async () => {}), ...overrides }
  Object.assign(store, api)
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  cleanup = () => act(() => root.unmount())
  await act(async () => root.render(<StoreProvider store={store}><ComputerSettingsSection /></StoreProvider>))
  return api
}
const click = async (label: string) => act(async () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === label)!.click())
it('starts off, displays permission states and explains the access tiers', async () => {
  await mount()
  expect(document.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
  expect(document.body.textContent).toContain('Accessibility')
  expect(document.body.textContent).toContain('Not granted')
  expect(document.body.textContent).toContain('Granted')
  expect(document.body.textContent!.includes(ACCESSIBILITY_ELSEWHERE)).toBe(!state.permissions.accessibility)
  expect(document.body.textContent).toContain('View only')
  expect(document.body.textContent).toContain('Click only')
  expect(document.body.textContent).toContain('Full')
  expect(document.body.textContent).toContain('com.apple.TextEdit')
  expect(document.body.textContent).toContain('com.acme.Private')
})
it('saves enablement and opens only the named permission pane on explicit clicks', async () => {
  const api = await mount()
  await act(async () => document.querySelector<HTMLElement>('[role="switch"]')!.click())
  expect(api.configureComputer).toHaveBeenCalledWith({ ...state.settings, enabled: true })
  await click('Open Accessibility settings')
  expect(api.openComputerPermissionSettings).toHaveBeenCalledWith('accessibility')
  expect(api.requestComputerPermissions).not.toHaveBeenCalled()
})
it('removes a saved app rule and keeps failed writes visible without changing the switch', async () => {
  const api = await mount({ configureComputer: vi.fn(async () => { throw new Error('Computer settings could not be saved.') }) })
  await act(async () => document.querySelector<HTMLElement>('[role="switch"]')!.click())
  expect(document.body.textContent).toContain('Computer settings could not be saved.')
  expect(document.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Remove com.apple.TextEdit from always allow"]')!.click())
  expect(api.configureComputer).toHaveBeenLastCalledWith({ ...state.settings, alwaysAllow: [] })
})
it('keeps an unavailable helper disabled and allows a failed read to be retried', async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error('The helper is unavailable.')).mockResolvedValue({ ...state, available: false })
  await mount({ readComputer: read })
  expect(document.body.textContent).toContain('The helper is unavailable.')
  await click('Try again')
  expect(read).toHaveBeenCalledTimes(2)
  expect(document.querySelector('[role="switch"]')?.getAttribute('aria-disabled')).toBe('true')
})
it('moves an app between saved lists and requests permissions only from the explicit control', async () => {
  const api = await mount()
  const input = document.querySelector<HTMLInputElement>('input:not([type="checkbox"])')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'com.acme.Private')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Add to always allow"]')!.click())
  expect(api.configureComputer).toHaveBeenCalledWith({ ...state.settings, alwaysAllow: ['com.apple.TextEdit', 'com.acme.Private'], alwaysDeny: [] })
  // Bundle ids match without case: another spelling moves the same app, and is not listed twice.
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'COM.APPLE.TEXTEDIT')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => document.querySelector<HTMLFormElement>('form[aria-label="Add to always allow"]')!.requestSubmit())
  expect(api.configureComputer).toHaveBeenLastCalledWith({ ...state.settings, alwaysAllow: ['com.apple.TextEdit', 'com.acme.Private'], alwaysDeny: [] })
  expect(document.querySelector<HTMLInputElement>('input:not([type="checkbox"])')?.value).toBe('')
  await click('Request permissions')
  expect(api.requestComputerPermissions).toHaveBeenCalledOnce()
  await click('Open Screen Recording settings')
  expect(api.openComputerPermissionSettings).toHaveBeenCalledWith('screenRecording')
})
it('lets the person turn computer use off when an enabled helper becomes unavailable', async () => {
  const enabled = { ...state, available: false, settings: { ...state.settings, enabled: true }, reason: 'The computer helper stopped.' }
  const save = vi.fn(async settings => ({ ...enabled, settings }))
  await mount({ readComputer: vi.fn(async () => enabled), configureComputer: save })
  const control = document.querySelector<HTMLElement>('[role="switch"]')!
  expect(control.getAttribute('aria-checked')).toBe('true')
  expect(control.getAttribute('aria-disabled')).not.toBe('true')
  await act(async () => control.click())
  expect(save).toHaveBeenCalledWith({ ...enabled.settings, enabled: false })
  expect(control.getAttribute('aria-checked')).toBe('false')
  expect(control.getAttribute('aria-disabled')).toBe('true')
})
it('explains the enforced click tier for apps that can run commands', async () => {
  await mount()
  expect(document.body.textContent).toContain('Terminals, editors and script runners')
  expect(document.body.textContent).toContain('Left clicks and scrolling only. Menu commands, dragging, typing, keys and modifier clicks are refused.')
})
