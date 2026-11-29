import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import type { PageDestination } from '../state/destinations'
import { AppStore } from '../state/store'
import { MainPages } from './MainPages'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const loaded = vi.hoisted(() => new Set<string>())
vi.mock('../components/Settings', () => { loaded.add('settings'); return { Settings: () => 'Settings page' } })
vi.mock('../components/Usage', () => { loaded.add('dashboard'); return { DashboardEntry: () => 'Dashboard page' } })
vi.mock('../components/FlowsWindow', () => { loaded.add('flows'); return { FlowsWindow: () => 'Flows page' } })
vi.mock('../components/FlowPage', () => { loaded.add('flow-editor'); return { FlowPage: () => 'Flow editor' } })

it('loads Settings, Dashboard and Flow modules when their destination is first opened', async () => {
  const store = new AppStore('ws://localhost:0/')
  const box = document.createElement('div')
  document.body.append(box)
  const root = createRoot(box)
  const visit = async (page: PageDestination, body: string) => {
    await act(async () => { store.openDestination(page) })
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
    await act(async () => { await vi.dynamicImportSettled() })
    expect(box.querySelector(`[data-page-destination="${page.kind}"]`)?.textContent).toBe(body)
  }
  try {
    await act(async () => root.render(<StoreProvider store={store}>
      <MainPages onSignIn={() => {}} onNewTeam={() => {}} libraryImportIntent={0} />
    </StoreProvider>))
    expect([...loaded]).toEqual([])
    await visit({ kind: 'settings', route: { kind: 'section', section: 'general', focus: null } }, 'Settings page')
    expect([...loaded]).toEqual(['settings'])
    await visit({ kind: 'dashboard', view: 'overview', scope: null }, 'Dashboard page')
    expect([...loaded]).toEqual(['settings', 'dashboard'])
    await visit({ kind: 'flows', root: null, id: null, origin: null }, 'Flows page')
    expect([...loaded]).toEqual(['settings', 'dashboard', 'flows'])
    await visit({ kind: 'flows', root: '/example', id: null, origin: null }, 'Flow editor')
    expect([...loaded]).toEqual(['settings', 'dashboard', 'flows', 'flow-editor'])
  } finally {
    act(() => root.unmount())
    box.remove()
  }
})
