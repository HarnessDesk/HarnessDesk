import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { TopBarProvider, TopBarOutlet } from './top-bar'
import { DestinationPageScope } from './destination-page'
import { DashboardBar } from './dashboard-bar'
import { PageOptions } from '../design'
import { StoreProvider } from '../state/context'
import { previewStore } from '../preview/harness'
import { installTopBarTestLayout } from '../test/top-bar-layout'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
installTopBarTestLayout()

test('the bar holds the Dashboard, its five views, what narrows it and its act, and the page holds none of them', async () => {
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node), changeView = vi.fn(), refresh = vi.fn()
  try {
    await act(async () => root.render(<StoreProvider store={previewStore()}><TopBarProvider>
      <DestinationPageScope owner="destination:dashboard" active>
        <DashboardBar view="overview" attention={2} changeView={changeView} />
        <PageOptions title="Dashboard" choices={[{ id: 'scope', label: 'Scope the dashboard to one runtime', value: '', mode: 'menu',
          items: [{ value: '', label: 'All runtimes' }], change: () => {} }]}
          read="Read just now" action={{ label: 'Refresh', run: refresh }} />
      </DestinationPageScope>
      <TopBarOutlet owner="destination:dashboard" fallback={{ place: 'Dashboard', more: () => null }} />
    </TopBarProvider></StoreProvider>))
    expect(node.querySelectorAll('[role="tab"]')).toHaveLength(5)
    const spend = [...node.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent === 'Spend')!
    act(() => spend.click()); expect(changeView).toHaveBeenCalledWith('spend')
    const refreshButton = [...node.querySelectorAll<HTMLButtonElement>('[data-slot="top-bar"] [data-topbar="acts"] button')].find(button => button.textContent === 'Refresh')!
    act(() => refreshButton.click()); expect(refresh).toHaveBeenCalledOnce()
    expect(refreshButton.title).toBe('Read just now')
    expect(node.querySelector('[data-topbar="acts"]')?.textContent).toContain('All runtimes')
    expect(node.querySelectorAll('[data-slot="top-bar"] [role="tab"]')).toHaveLength(5)
    expect(node.querySelector('[data-slot="page-options"]')).toBeNull()
    expect(node.querySelector('[role="tablist"]')?.getAttribute('aria-label')).toBe('Dashboard views')
    expect(node.querySelector('[data-topbar="view"] button')).toBeNull()
  } finally { await act(async () => root.unmount()); node.remove() }
})

test('the low count is beside the tabs and leaves the five tab labels intact when it clears', async () => {
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  const draw = (attention: number) => root.render(<StoreProvider store={previewStore()}><TopBarProvider>
    <DestinationPageScope owner="destination:dashboard" active>
      <DashboardBar view="overview" attention={attention} changeView={() => {}} />
    </DestinationPageScope>
  </TopBarProvider></StoreProvider>)
  try {
    await act(async () => draw(1))
    const tabs = [...node.querySelectorAll('[role="tab"]')]
    expect(tabs.map(tab => tab.textContent)).toEqual(['Overview', 'Plans', 'Spend', 'Activity', 'Projects'])
    expect(node.querySelector('output')?.textContent?.trim()).toBe('1 low')
    expect(node.querySelector('[role="tablist"] output')).toBeNull()
    await act(async () => draw(0))
    expect(node.querySelector('output')).toBeNull()
    expect([...node.querySelectorAll('[role="tab"]')]).toEqual(tabs)
  } finally { await act(async () => root.unmount()); node.remove() }
})
