import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import { previewStore } from '../preview/harness'
import { SimulatorSettingsSection } from './SimulatorSettings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('offers removal only for idle managed devices and confirms before deleting app data', async () => {
  const store = previewStore()
  const device = { runtime: 'iOS-27', state: 'Shutdown' }
  let devices = [
    { ...device, udid: 'personal', name: 'HarnessDesk iPhone 1' },
    { ...device, udid: 'held', name: 'HarnessDesk iPhone 2', managed: true, held: true },
    { ...device, udid: 'free', name: 'HarnessDesk iPhone 3', managed: true, held: false },
  ]
  const removeSimulator = vi.fn(async (udid: string) => { devices = devices.filter(d => d.udid !== udid) })
  Object.assign(store, { removeSimulator, readSimulator: async () => ({
    setup: { available: true, code: 'ready' }, devices, defaultDevice: null,
  }) })
  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box)
  try {
    await act(async () => root.render(<StoreProvider store={store}><SimulatorSettingsSection /></StoreProvider>))
    const buttons = box.querySelectorAll<HTMLButtonElement>('button[aria-label^="Remove "]')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]?.getAttribute('aria-label')).toBe('Remove HarnessDesk iPhone 3')
    expect(box.textContent).toContain('Reserved')
    await act(async () => buttons[0]!.click())
    expect(removeSimulator).not.toHaveBeenCalled()
    const dialog = document.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('app data')
    await act(async () => [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Remove simulator')!.click())
    expect(removeSimulator).toHaveBeenCalledWith('free')
    expect(box.textContent).not.toContain('HarnessDesk iPhone 3')
  } finally { act(() => root.unmount()); box.remove() }
})
