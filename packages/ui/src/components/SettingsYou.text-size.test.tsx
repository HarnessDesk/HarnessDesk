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
    // A menu like every other Settings choice, not a native select whose
    // popup the OS draws outside the page.
    expect(host.querySelector('select')).toBeNull()
    const trigger = host.querySelector<HTMLButtonElement>('button[title="Text size"]')
    expect(trigger).not.toBeNull()
    expect(trigger!.textContent).toContain('Default')
    await act(async () => trigger!.click())
    const rows = () => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
    expect(rows().map(row => row.textContent)).toEqual(['80%', '90%', 'Default', '110%', '125%', '150%'])
    await act(async () => rows().find(row => row.textContent === '125%')!.click())
    expect(store.getSnapshot().textSize).toBe(1.25)
    expect(request).toHaveBeenLastCalledWith('app/state/set', { patch: { textSize: 1.25 } })
    await act(async () => store.stepTextSize(1))
    expect(store.getSnapshot().textSize).toBe(1.5)
    await act(async () => store.stepTextSize(1))
    expect(store.getSnapshot().textSize).toBe(1.5)
    await act(async () => store.stepTextSize(0))
    expect(store.getSnapshot().textSize).toBe(1)
    // The menu's closing motion holds React's commit past act; let it land.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(host.querySelector<HTMLButtonElement>('button[title="Text size"]')!.textContent).toContain('Default')
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
