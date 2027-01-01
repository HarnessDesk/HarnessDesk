import { act } from 'react'
import css from './PageOptions.module.css?raw'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { PageOptions } from './PageOptions'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
test('a page head names the page once beside its own choices and verb', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<PageOptions title="Library" action={{ label: 'New skill', run: () => {} }} />))
    const heading = host.querySelector('h1')
    expect(heading?.textContent).toBe('Library')
    expect(heading?.getAttribute('data-role')).toBe('section')
    expect(host.querySelector('[data-page-head] button')?.textContent).toBe('New skill')
    expect(host.querySelectorAll('h1')).toHaveLength(1)
  } finally { await act(async () => root.unmount()); host.remove() }
})
test('body choices print their current value and preserve the change callback', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host), change = vi.fn(), refresh = vi.fn()
  try {
    await act(async () => root.render(<PageOptions choices={[{ id: 'layout', label: 'How to show the library', value: 'list',
      items: [{ value: 'list', label: 'List' }, { value: 'matrix', label: 'Matrix' }], change }]}
      read="Read just now" action={{ label: 'Refresh', run: refresh }} />))
    const select = host.querySelector<HTMLSelectElement>('select')!
    expect(select.value).toBe('list')
    await act(async () => { select.value = 'matrix'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(change).toHaveBeenCalledWith('matrix')
    await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
    expect(refresh).toHaveBeenCalledOnce()
    expect(host.querySelector('[data-slot="page-options"]')?.textContent).toContain('Read just now')
  } finally { await act(async () => root.unmount()); host.remove() }
})

test('the page act ends the row and a disabled act keeps its reason', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host), run = vi.fn()
  try {
    await act(async () => root.render(<PageOptions choices={[{ id: 'kind', label: 'Library sections', value: 'skill',
      items: [{ value: 'skill', label: 'Skills' }], change: () => {} }]}
      action={{ label: 'New skill', disabled: 'The library has not been read.', run }} />))
    const row = host.querySelector('[data-slot="page-options"]')!
    expect(row.lastElementChild?.textContent).toBe('New skill')
    const action = row.lastElementChild as HTMLButtonElement
    expect(action.disabled).toBe(true)
    expect(action.title).toBe('The library has not been read.')
    act(() => action.click()); expect(run).not.toHaveBeenCalled()
  } finally { await act(async () => root.unmount()); host.remove() }
})

test('where no bar is drawn a page head is as tall as one', () => {
  expect(css).toMatch(/\.head\s*\{[^}]*min-height:\s*var\(--hd-bar-h\)/)
})

test('the page act is filled, and one that is not what the page is for says so', () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const button = () => host.querySelector<HTMLButtonElement>('[data-slot="page-options"] button')!
  try {
    void act(() => root.render(<PageOptions title="Teams" action={{ label: 'New Team', run: () => {} }} />))
    expect(button().dataset.variant).toBe('default')
    void act(() => root.render(<PageOptions title="Dashboard" action={{ label: 'Refresh', quiet: true, run: () => {} }} />))
    expect(button().dataset.variant).toBe('outline')
  } finally { void act(() => root.unmount()); host.remove() }
})

test('an act is as tall as what it stands beside: 28 in the bar and in a row of tools, 32 beside a field', () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const button = () => host.querySelector<HTMLButtonElement>('[data-slot="page-options"] button')!
  try {
    void act(() => root.render(<PageOptions title="Teams" action={{ label: 'New Team', run: () => {} }} />))
    expect(button().className).toContain('h-(--hd-btn-h-sm)')
    void act(() => root.render(<PageOptions action={{ label: 'Stop run…', quiet: true, run: () => {} }} />))
    expect(button().className).toContain('h-(--hd-btn-h-sm)')
    void act(() => root.render(<PageOptions search={{ label: 'Search', value: '', change: () => {} }} action={{ label: 'Refresh', run: () => {} }} />))
    expect(button().className).toContain('h-(--hd-btn-h) ')
  } finally { void act(() => root.unmount()); host.remove() }
})
