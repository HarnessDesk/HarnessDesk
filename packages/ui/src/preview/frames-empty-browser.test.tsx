import { expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { EmptyBrowserFrames } from './frames-empty-browser'

vi.mock('./main', () => ({ Frame: ({ id, children }: { id: string; children: React.ReactNode }) => <section data-frame-id={id}>{children}</section> }))

it('a pane with nothing open offers an action instead of bare space', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<EmptyBrowserFrames />))
    const frame = host.querySelector('[data-frame-id="empty-browser-pane"]')!
    expect(frame.textContent).toContain('Nothing open yet')
    const action = [...frame.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Enter an address')
    expect(action).toBeDefined()
    await act(async () => action!.click())
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Address')
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
