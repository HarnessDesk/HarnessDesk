import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

import { ToolPaneDocumentTab } from '../ui/tool-pane'
import { DocumentTabStrip } from './DocumentTabStrip'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('keeps the active document whole and can select a hidden tab from overflow and the keyboard', async () => {
  let width = 205
  let resize: ResizeObserverCallback | undefined
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resize = callback }
    observe() {}
    disconnect() {}
  })
  const stripSelector = '[data-slot="tool-pane-tab-viewport"]'
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.matches(stripSelector) ? width : 0
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches(stripSelector)) return new DOMRect(0, 0, width, 26)
    if (!this.matches('[role="tab"]')) return new DOMRect()
    const strip = this.parentElement!
    return new DOMRect([...strip.children].indexOf(this) * 100 - strip.scrollLeft, 0, 100, 26)
  })

  const tabs = ['First', 'Second', 'Third'].map(label => ({ id: label, label }))
  const Fixture = () => {
    const [selected, setSelected] = useState('Third')
    return <DocumentTabStrip tabs={tabs} value={selected} onValueChange={setSelected} aria-label="Documents">
      {tabs.map(tab => <ToolPaneDocumentTab key={tab.id} role="tab" tabIndex={selected === tab.id ? 0 : -1}
        aria-selected={selected === tab.id}>{tab.label}</ToolPaneDocumentTab>)}
    </DocumentTabStrip>
  }

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<Fixture />))
    const active = () => host.querySelector<HTMLElement>('[aria-selected="true"]')!
    const hidden = () => [...host.querySelectorAll('[data-clipped]')].map(node => node.textContent)
    expect(active().textContent).toBe('Third')
    expect(hidden()).toEqual(['First'])

    width = 110
    await act(async () => resize?.([], {} as ResizeObserver))
    expect(hidden()).toEqual(['First', 'Second'])
    expect(active().getBoundingClientRect().right).toBeLessThanOrEqual(width)

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="More tabs (2)"]')!.click())
    const first = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent === 'First')!
    await act(async () => first.click())
    expect(active().textContent).toBe('First')
    expect(hidden()).toEqual(['Second', 'Third'])

    await act(async () => active().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    expect(active().textContent).toBe('Second')
    expect(document.activeElement).toBe(active())
    expect(active().getBoundingClientRect().right).toBeLessThanOrEqual(width)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
