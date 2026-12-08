import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { AppearanceSection } from './SettingsYou'

vi.mock('../editor/CodeView', () => ({ CodeView: () => <div /> }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('offers Text size under Appearance, persists it, and steps it like ⌘= / ⌘- / ⌘0', async () => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockResolvedValue(null as never)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><AppearanceSection /></StoreProvider>))
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Text size"]')
    expect(select).not.toBeNull()
    expect(select!.value).toBe('1')
    expect([...select!.options].map(option => option.textContent)).toEqual(['80%', '90%', 'Default', '110%', '125%', '150%'])
    await act(async () => {
      select!.value = '1.25'
      select!.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(store.getSnapshot().textSize).toBe(1.25)
    expect(request).toHaveBeenLastCalledWith('app/state/set', { patch: { textSize: 1.25 } })
    await act(async () => store.stepTextSize(1))
    expect(store.getSnapshot().textSize).toBe(1.5)
    await act(async () => store.stepTextSize(1))
    expect(store.getSnapshot().textSize).toBe(1.5)
    await act(async () => store.stepTextSize(0))
    expect(store.getSnapshot().textSize).toBe(1)
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Text size"]')!.value).toBe('1')
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
