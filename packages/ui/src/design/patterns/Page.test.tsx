import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'

import { Page, PageColumns, PageStack } from './Page'
import css from './Page.module.css?raw'
import tokens from '../foundation/tokens.css?raw'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it.each(['reading', 'wide', 'canvas'] as const)('keeps the %s page gutter on all four sides', (width) => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    act(() => root.render(<Page width={width}>content</Page>))
    const page = container.firstElementChild as HTMLElement
    expect(page.dataset['width']).toBe(width)
    expect(page.dataset['inset']).toBe(width === 'canvas' ? 'canvas' : 'reading')
    expect(page.style.padding).toBe(width === 'canvas' ? 'var(--hd-space-2) var(--hd-space-2)' : 'var(--page-top, var(--hd-space-6)) var(--hd-space-6) var(--hd-space-6)')
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})

it('starts every page 16 under the bar that names it', () => {
  expect(css).toMatch(/\.page\s*\{\s*--page-top:\s*var\(--hd-space-4\)/)
})

it('takes the strip of a scrollbar out of its end gutter, so both sides stand alike', () => {
  const container = document.createElement('div'), root = createRoot(container)
  act(() => root.render(<Page width="reading">content</Page>))
  expect((container.firstElementChild as HTMLElement).style.paddingInlineEnd).toBe('calc(var(--hd-page-gutter) - var(--page-scrollbar, 0px))')
  act(() => root.unmount())
})

it('separates page blocks by the page stack step', () => {
  expect(css).toMatch(/\.page\s*\{[^}]*gap:\s*var\(--hd-page-stack\)/s)
})

it('fills its destination body only when a page needs remaining-space alignment', () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    act(() => root.render(<Page width="wide" fill>content</Page>))
    expect((container.firstElementChild as HTMLElement).dataset['fill']).toBe('')
    expect(css).toMatch(/\.page\[data-fill\]\s*\{[^}]*min-height:\s*100%/s)
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})

it('scrolls itself only when asked, keeping its whole height inside the scroll box', () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    act(() => root.render(<Page width="reading">content</Page>))
    expect(container.querySelector('[data-slot="page-scroll"]')).toBeNull()
    act(() => root.render(<Page width="reading" fill scroll>content</Page>))
    const box = container.firstElementChild as HTMLElement
    expect(box.dataset['slot']).toBe('page-scroll')
    expect((box.firstElementChild as HTMLElement).dataset['slot']).toBe('page')
    expect(css).toMatch(/\.scroll\s*\{[^}]*min-height:\s*0[^}]*overflow-y:\s*auto/s)
    expect(css).toMatch(/\.scroll > \.page\s*\{[^}]*flex-shrink:\s*0/s)
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})

it('lets a window own its gutter while retaining the shared page stack', () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    act(() => root.render(<Page width="reading" gutter="none">content</Page>))
    const page = container.firstElementChild as HTMLElement
    expect(page.dataset['gutter']).toBe('none')
    expect(page.dataset['width']).toBe('reading')
    expect(page.dataset['inset']).toBeUndefined()
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})

it('lets a canvas page use the shared page top inset without changing its frame', () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    act(() => root.render(<Page width="canvas" measure="wide" topInset="page">content</Page>))
    const page = container.firstElementChild as HTMLElement
    expect(page.dataset['topInset']).toBe('page')
    expect(page.dataset['width']).toBe('canvas')
    expect(page.dataset['inset']).toBe('canvas')
    expect(page.style.paddingTop).toBe('var(--hd-space-4)')
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})


it('keeps a detail body beside a facts rail of the --hd-page-aside measure and stacks when the page itself is narrow', () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    act(() => root.render(<PageStack><PageColumns aside={<PageStack spacing="compact">Facts</PageStack>}>Definition</PageColumns></PageStack>))
    expect(host.querySelector('[data-slot="page-columns"]')?.textContent).toBe('DefinitionFacts')
    // Measured on the page, not the window: a sidebar and a docked terminal narrow it in a wide window.
    expect(host.querySelector('[data-slot="page-columns-frame"]')?.className).toContain('@container')
    expect(host.querySelector('[data-slot="page-columns"]')?.className).toContain('@4xl:grid-cols-[minmax(0,1fr)_var(--hd-page-aside)]')
    expect(host.querySelector('[data-slot="page-columns"]')?.className).not.toMatch(/(^|\s)lg:/)
    expect(tokens).toMatch(/--hd-page-aside:\s*320px;/)
    expect(host.querySelector('[data-slot="page-columns"]')?.className).toContain('grid-cols-1')
    expect(host.querySelector('[data-spacing="compact"]')).not.toBeNull()
  } finally { act(() => root.unmount()) }
})

it('keeps a stuck aside in view while the body scrolls, and leads with it when the columns fold', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    act(() => root.render(<PageColumns stuck aside={<span>Files</span>}>Diffs</PageColumns>))
    const aside = host.querySelector('[data-slot="page-aside"]') as HTMLElement
    expect(aside.textContent).toBe('Files')
    expect(aside.className).toContain('@4xl:sticky')
    expect(aside.className).toContain('@4xl:top-(--hd-space-4)')
    expect(aside.className).toContain('@4xl:overflow-y-auto')
    // Bounded to the scrolling box under the bar, not to the window.
    expect(aside.className).toContain('@4xl:max-h-[calc(100dvh-var(--hd-bar-h)-var(--hd-space-8)-var(--hd-toast-clearance))]')
    expect(aside.className).toContain('@max-4xl:order-first')
    // Without it the aside stays a plain column.
    act(() => root.render(<PageColumns aside={<span>Facts</span>}>Definition</PageColumns>))
    expect(host.querySelector('[data-slot="page-aside"]')).toBeNull()
  } finally { act(() => root.unmount()) }
})
