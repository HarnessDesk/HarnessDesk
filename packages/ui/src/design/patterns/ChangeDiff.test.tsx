import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'

import { ChangeDiff, type ChangeDiffFile } from './ChangeDiff'

const files: ChangeDiffFile[] = [{
  path: 'src/first.ts', added: 1, removed: 1,
  hunks: [{
    header: '@@ -4,2 +4,2 @@',
    lines: [
      { kind: 'context', number: 4, text: '  keep()' },
      { kind: 'remove', number: 5, text: '- old()' },
      { kind: 'add', number: 5, text: '<img src="x"> &amp;' },
    ],
  }],
}, { path: 'src/second.ts', added: 0, removed: 0, hunks: [] }]

it('renders one file, preserves literal code, and labels each kind in the focusable scroll area', () => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(<ChangeDiff files={files} />)
  const region = host.querySelector<HTMLElement>('[role=region]')!
  expect(region.getAttribute('aria-label')).toBe('Changes in src/first.ts')
  expect(region.tabIndex).toBe(0)
  expect(region.textContent).toContain('@@ -4,2 +4,2 @@')
  expect(region.textContent).not.toContain('src/second.ts')
  expect(region.querySelector('img')).toBeNull()
  const lines = [...region.querySelectorAll('[data-kind]')]
  expect(lines.map(line => line.querySelector('.sr-only')?.textContent)).toEqual(['Context', 'Removed', 'Added'])
  expect(lines.map(line => line.querySelector('code')?.textContent)).toEqual(['  keep()', '- old()', '<img src="x"> &amp;'])
})

it('says that part of a file is hidden, on that file only', () => {
  const words = 'Part of this is hidden here. See it whole on the computer.'
  expect(renderToStaticMarkup(<ChangeDiff files={[{ ...files[0]!, hidden: true }]} />)).toContain(words)
  expect(renderToStaticMarkup(<ChangeDiff files={files} />)).not.toContain(words)
})

it('shows the selected file or an empty selection', () => {
  expect(renderToStaticMarkup(<ChangeDiff files={files} path="src/second.ts" />)).toContain('Changes in src/second.ts')
  expect(renderToStaticMarkup(<ChangeDiff files={[]} />)).toContain('No file changes')
})

it('renders a 2,000-line hunk without dropping or folding lines', () => {
  const text = '  ' + 'wide '.repeat(150)
  const lines = Array.from({ length: 2_000 }, (_, number) => ({ kind: 'add' as const, number, text }))
  const markup = renderToStaticMarkup(<ChangeDiff files={[{ ...files[0]!, hunks: [{ header: '@@', lines }] }]} />)
  expect(markup.match(/data-kind="add"/g)).toHaveLength(2_000)
  expect(markup).toContain(text)
})
