import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { ComposerChip, ComposerDock, ComposerDropHint, ComposerTools } from './composer'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

it('offers a bare floating dock while preserving the ordinary floating gradient', () => {
  act(() => root.render(<><ComposerDock floating="bare" /><ComposerDock floating /></>))
  const docks = container.querySelectorAll('[data-slot="composer-dock"]')
  expect(docks[0]!.className).not.toContain('linear-gradient')
  expect(docks[0]!.className).toContain('pt-(--hd-space-4)')
  expect(docks[1]!.className).toContain('linear-gradient')
})

it('fades only over the floating dock’s own top inset, so the strip above the composer never lets the transcript show through', () => {
  act(() => root.render(<ComposerDock floating />))
  const dock = container.querySelector('[data-slot="composer-dock"]')!
  // Opaque where the inset ends: the jobs strip's caption sits on solid ground, not a quarter-way fade.
  expect(dock.className).toContain('pt-(--hd-space-4)')
  expect(dock.className).toContain('var(--hd-background,var(--hd-card))_var(--hd-space-4))')
  expect(dock.className).not.toContain('_26%')
})

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('holds the widest send corner while the pointer is in the toolbar', () => {
  let reportResize: (() => void) | undefined
  vi.stubGlobal('ResizeObserver', class {
    constructor(report: () => void) { reportResize = report }
    observe() {}
    disconnect() { reportResize = undefined }
  })
  const draw = (withAction: boolean) => act(() => root.render(
    <ComposerTools>
      <button>Model</button>
      <div data-composer-track="send">
        {withAction && <button>Add to this turn</button>}
        <button>Send</button>
      </div>
    </ComposerTools>,
  ))
  draw(false)
  const toolbar = container.querySelector('[data-slot="composer-tools"]')!
  const corner = toolbar.querySelector<HTMLElement>('[data-composer-track="send"]')!
  vi.spyOn(corner, 'getBoundingClientRect').mockImplementation(() => {
    const width = corner.childElementCount === 1 ? 30 : 104
    return new DOMRect(0, 0, Math.max(width, Number.parseFloat(corner.style.minWidth) || 0), 30)
  })

  expect(corner.style.minWidth).toBe('')
  toolbar.dispatchEvent(new Event('pointerenter'))
  expect(corner.style.minWidth).toBe('30px')
  draw(true)
  reportResize?.()
  expect(corner.style.minWidth).toBe('104px')
  draw(false)
  expect(corner.querySelectorAll('button')).toHaveLength(1)
  expect(corner.getBoundingClientRect().width).toBe(104)

  toolbar.dispatchEvent(new Event('pointerleave'))
  expect(corner.style.minWidth).toBe('')
  expect(corner.getBoundingClientRect().width).toBe(30)
  expect(reportResize).toBeUndefined()
})

it('owns removable composer chips and preserves the caller’s accessible name', () => {
  const remove = vi.fn()
  act(() => root.render(
    <ComposerChip tone="brand" removeLabel="Remove report.pdf" onRemove={remove}>report.pdf</ComposerChip>,
  ))

  expect(container.querySelector('[data-slot="composer-chip"]')?.getAttribute('data-tone')).toBe('brand')
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="Remove report.pdf"]')
  expect(button).not.toBeNull()
  act(() => button?.click())
  expect(remove).toHaveBeenCalledOnce()
})

it('names the composer drop state without making it interactive', () => {
  act(() => root.render(<ComposerDropHint>Drop images to attach</ComposerDropHint>))
  const hint = container.querySelector('[data-slot="composer-drop-hint"]')
  expect(hint?.textContent).toBe('Drop images to attach')
  expect(hint?.getAttribute('aria-hidden')).toBe('true')
})
