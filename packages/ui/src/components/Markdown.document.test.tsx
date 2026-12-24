import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { Markdown } from './Markdown'

/**
 * A file is not a chat message.
 *
 * `breaks: true` — a lone newline becomes a `<br>` — is right for an agent's
 * streamed output and wrong for a Markdown file, which a person wrote in an
 * editor and hard-wrapped at some column width they chose. Rendered with
 * breaks on, every wrapped paragraph in a real `SKILL.md` comes out snapped
 * at the author's margin, and it reads as a defect in the skill rather than
 * in the renderer showing it.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

/* `Markdown` reads the theme to pick a highlighting palette, and the theme
   comes off the store — so even a pure-render test needs one under it. */
const snapshot = emptySnapshot()
const store = {
  subscribe: () => () => {},
  // Held, not rebuilt: `useSyncExternalStore` compares by reference, so a
  // `getSnapshot` that returns a fresh object every call re-renders forever.
  getSnapshot: () => snapshot,
} as unknown as AppStore

const render = (node: React.ReactElement): void => {
  act(() => root.render(<StoreProvider store={store}>{node}</StoreProvider>))
}

// One paragraph, wrapped the way a person writes a file.
const wrapped = 'A bug that changes behaviour outranks\nevery style note in the file.'

it('a document keeps a hard-wrapped paragraph as one paragraph', () => {
  render(<Markdown text={wrapped} document />)
  expect(container.querySelectorAll('br')).toHaveLength(0)
  expect(container.querySelectorAll('p')).toHaveLength(1)
})

it('agent output still takes a lone newline as a line break', () => {
  // The default must not change: a model laying out lines means them.
  render(<Markdown text={wrapped} />)
  expect(container.querySelectorAll('br').length).toBeGreaterThan(0)
})

it.each([
  ['an earlier duplicate', '[Guide](https://example.com/guide)', ''],
  ['a newly resolved reference', 'See [details][ref].', '\n\n[ref]: https://example.com/details'],
  ['text and gain an HTML link after the list', 'Links', '\n\n<a href="https://example.com/next">Next</a>'],
  ['text with a dropped HTML anchor', 'Links', '\n\n<script><a href="/ignored">ignored</a></script>\n\n[Next](/next)'],
])('keeps the list link focused when loose paragraphs follow %s', (_, prefix, suffix) => {
  const link = '[Guide](https://example.com/guide)'
  const start = prefix + '\n\n- ' + link
  render(<Markdown text={start} streaming />)
  const first = container.querySelector<HTMLAnchorElement>('li > a')!
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  first.focus()
  expect(document.activeElement).toBe(first)
  render(<Markdown text={start + '\n\n- More details' + suffix} streaming />)
  expect(container.querySelectorAll('a')).toHaveLength(2)
  const updated = container.querySelector('li > p > a')
  expect(updated).not.toBeNull()
  expect(document.activeElement).toBe(updated)
})

it('distinguishes identical links in the same list item when it gains a paragraph', () => {
  const link = '[Guide](https://example.com/guide)'
  const start = '- ' + link + ' and ' + link
  render(<Markdown text={start} streaming />)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  container.querySelectorAll<HTMLAnchorElement>('li > a')[1]!.focus()
  render(<Markdown text={start + '\n\n- More details'} streaming />)
  expect(document.activeElement).toBe(container.querySelectorAll('li > p > a')[1])
})

it('keeps focus inside a nested list when its parent gains a paragraph', () => {
  const start = '- Parent\n  - [Guide](https://example.com/guide)'
  render(<Markdown text={start} streaming />)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  container.querySelector<HTMLAnchorElement>('li li a')!.focus()
  render(<Markdown text={start + '\n\n- Another parent'} streaming />)
  expect(document.activeElement).toBe(container.querySelector('li li a'))
})

it.each([
  ['a reused anchor', 'See [Overview][ref], then ', ''],
  ['an identical link in the same list item', '- See [Guide][ref], then ', '\n\n- More details'],
])('keeps focus on the inline link after resolving %s', (_, prefix, suffix) => {
  const start = prefix + '[Guide](https://example.com/guide) and [Next](https://example.com/next).'
  render(<Markdown text={start} streaming />)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  container.querySelector<HTMLAnchorElement>('a')!.focus()
  render(<Markdown text={start + suffix + '\n\n[ref]: https://example.com/guide'} streaming />)
  const links = container.querySelectorAll('a')
  expect(links).toHaveLength(3)
  expect(document.activeElement).toBe(links[1])
  expect(links[2]?.textContent).toBe('Next')
})

it.each([
  ['Markdown', '[Guide](https://example.com/guide)'],
  ['HTML', '<a href="https://example.com/guide">Guide</a>'],
])('tracks a %s link when a same-label reference resolves alongside an HTML anchor', (_, guide) => {
  const start = '- See [Guide][ref], then ' + guide + '.'
  render(<Markdown text={start} streaming />)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  container.querySelector<HTMLAnchorElement>('a')!.focus()
  const more = '\n\n- Details\n\n[ref]: https://example.com/guide\n\n<a href="https://example.com/next">Next</a>'
  render(<Markdown text={start + more} streaming />)
  const links = container.querySelectorAll('a')
  expect(links).toHaveLength(3)
  expect(document.activeElement).toBe(links[1])
})

it.each([
  '<!-- <a href="/example">Example</a> -->',
  '<script><a href="/example">Example</a></script>',
])('ignores hidden anchors when restoring focus after resolving a reference in a list (%s)', hidden => {
  const start = '- See [Guide][ref], then [Guide](/guide "Open guide").'
  render(<Markdown text={start} streaming />)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  container.querySelector<HTMLAnchorElement>('a')!.focus()
  const more = '\n\n- [Next](/next)\n\n[ref]: /guide\n\n' + hidden
  render(<Markdown text={start + more} streaming />)
  const links = container.querySelectorAll('a')
  expect(links).toHaveLength(3)
  expect(links[1]?.title).toBe('Open guide')
  expect(container.innerHTML).not.toContain('<!--link-')
  expect(document.activeElement).toBe(links[1])
})

it('does not transfer keyboard focus to a replacement destination with the same label', () => {
  render(<Markdown text="- [Guide](https://example.com/guide)" streaming />)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  container.querySelector<HTMLAnchorElement>('li > a')!.focus()
  render(<Markdown text={'- [Guide](https://example.com/other)\n\n- More details'} streaming />)
  expect(container.querySelector('li > p > a')?.getAttribute('href')).toBe('https://example.com/other')
  expect(container.contains(document.activeElement)).toBe(false)
})

it('a document still gets every other GFM feature', () => {
  render(<Markdown text={'# Head\n\n1. one\n2. two\n\n- bullet'} document />)
  expect(container.querySelector('h1')?.textContent).toBe('Head')
  expect(container.querySelectorAll('ol li')).toHaveLength(2)
  expect(container.querySelectorAll('ul li')).toHaveLength(1)
})

it.each([
  { document: true, list: '2. Instructions', indent: '   ', outdent: '', fence: '```', newline: '\r\n' },
  { document: false, list: '- - Instructions', indent: '    ', outdent: '  ', fence: '~~~', newline: '\n' },
])('resolves a link after a list ends an open code block (document $document)', ({ document, list, indent, outdent, fence, newline }) => {
  const text = [
    'See [the guide][guide] and [the example][sample].', '', list,
    `${indent}${fence}text`, `${indent}[sample]: /inside-the-example`, `${outdent}[guide]: /guide`,
  ].join(newline)
  render(<Markdown text={text} document={document} />)
  expect(container.querySelector('a')?.getAttribute('href')).toBe('/guide')
  expect(container.querySelectorAll('a')).toHaveLength(1)
  expect(container.querySelector('pre code')?.textContent?.trim()).toBe('[sample]: /inside-the-example')
})

it('keeps apparent definitions in a top-level fence literal', () => {
  render(<Markdown text={'See [the example][sample].\n\n```text\n[sample]: /literal\n'} />)
  expect(container.querySelector('a')).toBeNull()
  expect(container.querySelector('pre code')?.textContent?.trim()).toBe('[sample]: /literal')
})
