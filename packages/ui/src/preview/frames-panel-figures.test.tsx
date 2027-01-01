import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

vi.mock('./main', () => ({
  Frame: ({ id, children }: { id: string; children: React.ReactNode }) => <section data-frame-id={id}>{children}</section>,
}))

it('opens the host question in the panel asks scene', async () => {
  const url = window.location.href
  window.history.replaceState(null, '', '?panel-figures&scene=asks')
  const { PanelFiguresFrames } = await import('./frames-panel-figures')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const node = document.body.appendChild(document.createElement('div'))
  const root = createRoot(node)
  try {
    await act(async () => root.render(<PanelFiguresFrames />))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)) })
    const dialog = document.querySelector('[role="alertdialog"]')
    expect(dialog?.textContent ?? '').toContain('Close every open position?')
    expect(dialog?.textContent ?? '').toContain('Asked by Arena, from its panel.')
  } finally {
    act(() => root.unmount())
    node.remove()
    window.history.replaceState(null, '', url)
  }
}, 30_000) // It loads every scene of the preview, which takes most of ten seconds on a busy computer.
