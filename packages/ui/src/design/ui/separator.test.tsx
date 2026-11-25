import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { Separator } from './separator'

test('a decorative separator carries no orientation; a semantic one keeps it', () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    act(() => root.render(<Separator orientation="vertical" />))
    const rule = container.querySelector('[data-slot="separator"]')!
    expect(rule.getAttribute('role')).toBe('none')
    expect(rule.hasAttribute('aria-orientation')).toBe(false)
    expect(rule.getAttribute('data-orientation')).toBe('vertical')
    act(() => root.render(<Separator orientation="vertical" decorative={false} />))
    const semantic = container.querySelector('[data-slot="separator"]')!
    expect(semantic.getAttribute('role')).toBe('separator')
    expect(semantic.getAttribute('aria-orientation')).toBe('vertical')
  } finally {
    act(() => root.unmount())
  }
})

test('bar length uses foundation divider geometry without changing the ordinary separator', () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    act(() => root.render(<Separator orientation="vertical" length="bar" data-slot="bar-divider" />))
    const bar = container.querySelector('[data-slot="bar-divider"]')!
    expect(bar.getAttribute('data-orientation')).toBe('vertical')
    expect(bar.className).toContain('h-[var(--hd-bar-divider-h)]')
    expect(bar.className).toContain('w-[var(--hd-border-width)]')
    expect(bar.className).not.toContain('h-full')
    act(() => root.render(<Separator orientation="vertical" />))
    expect(container.querySelector('[data-slot="separator"]')?.className).toContain('data-[orientation=vertical]:h-full')
  } finally {
    act(() => root.unmount())
  }
})
