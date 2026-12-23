import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { fitPath, KeyValue, KeyValueRow, MiddleTruncate, splitPath } from './key-value'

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

const draw = (node: ReactNode): HTMLElement => {
  act(() => root.render(node))
  const found = container.firstElementChild
  if (!(found instanceof HTMLElement)) throw new Error('nothing rendered')
  return found
}

/** jsdom lays nothing out, so a width is whatever the test says it is. */
const sized = (node: Element, scroll: number, client: number): void => {
  Object.defineProperty(node, 'scrollWidth', { configurable: true, value: scroll })
  Object.defineProperty(node, 'clientWidth', { configurable: true, value: client })
}

it('reads as an inspector: a muted key column of a shared width, and left-aligned values that wrap', () => {
  const list = draw(
    <KeyValue>
      <KeyValueRow label="Declares">When a pull request opens or is pushed, open review-pr, at most 4 at once.</KeyValueRow>
    </KeyValue>,
  )
  // A value column that can go below its longest word, so nothing runs past the container.
  expect(list.className).toContain('grid-cols-[auto_minmax(0,1fr)]')
  const key = list.querySelector('dt')
  const value = list.querySelector('dd')
  expect(key?.className).toContain('text-(--hd-muted-foreground)')
  expect(key?.className).toContain('min-w-20')
  expect(value?.className).toContain('text-left')
  expect(value?.className).toContain('break-words')
  expect(value?.className).toContain('min-w-0')
  expect(value?.className).not.toContain('text-right')
})

it('right-aligns a value on tabular figures only when the row says numeric', () => {
  const list = draw(
    <KeyValue>
      <KeyValueRow label="Charged" numeric emphasis>$212.40</KeyValueRow>
      <KeyValueRow label="Repository">acme/widgets</KeyValueRow>
    </KeyValue>,
  )
  const [money, words] = [...list.querySelectorAll('dd')]
  expect(money?.className).toContain('text-right')
  expect(money?.className).not.toContain('/kv:text-left')
  expect(money?.className).toContain('tabular-nums')
  expect(money?.className).toContain('font-semibold')
  expect(words?.className).not.toContain('text-right')
  expect(words?.className).not.toContain('tabular-nums')
})

it('gives a path up in the middle, keeping its last segment whole', () => {
  const path = '~/work/storefront/.harnessdesk/triggers/review-every-pull-request.json'
  const list = draw(
    <KeyValue>
      <KeyValueRow label="Source" kind="path">{path}</KeyValueRow>
    </KeyValue>,
  )
  const line = list.querySelector<HTMLElement>('[data-slot="middle-truncate"]')
  if (!line) throw new Error('no path line')
  expect(line.className).toContain('overflow-hidden')
  expect(line.className).toContain('whitespace-nowrap')
  const head = line.querySelector('[data-part="head"]')
  const tail = line.querySelector('[data-part="tail"]')
  expect(head?.textContent).toBe('~/work/storefront/.harnessdesk/triggers')
  expect(head?.className).toContain('truncate')
  expect(tail?.textContent).toBe('/review-every-pull-request.json')
  // Only the head gives way; the name keeps itself whole while it can.
  expect(tail?.className).toContain('shrink-0')
  expect(head?.className).toContain('min-w-6')
  expect(line.querySelector('.sr-only')?.textContent).toBe(path)
})

it('names the whole path in title while it is cut, and nothing once it fits', () => {
  const path = '/Users/jane/code/HarnessDesk/.harnessdesk/triggers/review.json'
  const line = draw(<MiddleTruncate>{path}</MiddleTruncate>)
  const head = line.querySelector('[data-part="head"]')
  const tail = line.querySelector('[data-part="tail"]')
  if (!head || !tail) throw new Error('no parts')
  sized(head, 300, 120)
  sized(tail, 80, 80)
  act(() => { line.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
  expect(line.getAttribute('title')).toBe(path)
  sized(head, 120, 120)
  act(() => { line.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
  expect(line.hasAttribute('title')).toBe(false)
})

it('preserves an explicit full title when a shortened path is cut', () => {
  const full = '/private/tmp/synthetic-parent/checkout/storefront/.harnessdesk/agents'
  const line = draw(<MiddleTruncate title={full} prefix="…/">storefront/.harnessdesk/agents</MiddleTruncate>)
  const head = line.querySelector('[data-part="head"]')!
  const tail = line.querySelector('[data-part="tail"]')!
  sized(head, 300, 120)
  sized(tail, 100, 80)

  act(() => { line.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })

  expect(line.getAttribute('title')).toBe(full)
})

it('keeps middle-truncated paths content-sized instead of growing into inline notes', () => {
  const line = draw(<MiddleTruncate>storefront/.harnessdesk/agents</MiddleTruncate>)
  expect(line.className).not.toContain('flex-1')
  expect(line.className).toContain('min-w-0')
})

it('keeps the panel variant compact and left-aligned', () => {
  const list = draw(
    <KeyValue variant="panel">
      <KeyValueRow variant="panel" label="Branch">main</KeyValueRow>
    </KeyValue>,
  )
  expect(list.className).toContain('text-sm')
  // A key is the size of its value, on one line (the app-frame design).
  expect(list.querySelector('dt')?.className).toContain('text-sm')
  expect(list.querySelector('dt')?.className).toContain('whitespace-nowrap')
  expect(list.querySelector('dt')?.className).not.toContain('min-w-20')
  expect(list.querySelector('dd')?.className).toContain('text-left')
})

it('reads the whole path once, and keeps the visible halves selectable', () => {
  const path = '~/work/storefront/.harnessdesk/triggers/review.json'
  const line = draw(<MiddleTruncate>{path}</MiddleTruncate>)
  const whole = line.querySelector('.sr-only')
  expect(whole?.textContent).toBe(path)
  for (const part of line.querySelectorAll('[data-part]')) {
    expect(part.getAttribute('aria-hidden')).toBe('true')
    expect(part.className).not.toContain('select-none')
  }
})

it('keeps a short prefix beside the path without including it in the accessible path', () => {
  const path = '/work/checkouts/storefront'
  const line = draw(<MiddleTruncate prefix="From">{path}</MiddleTruncate>)

  expect(line.querySelector('[data-part="prefix"]')?.textContent).toBe('From')
  expect(line.querySelector('.sr-only')?.textContent).toBe(path)
  expect(line.querySelector('[data-part="tail"]')?.textContent).toBe('/storefront')
})

it('answers a copy that touches the path with the whole path', () => {
  const path = '~/work/storefront/.harnessdesk/triggers/review.json'
  const line = draw(<MiddleTruncate>{path}</MiddleTruncate>)
  const tail = line.querySelector('[data-part="tail"]')
  if (!tail) throw new Error('no tail')
  const range = document.createRange()
  range.selectNodeContents(tail)
  getSelection()?.removeAllRanges()
  getSelection()?.addRange(range)
  const written: Record<string, string> = {}
  const copy = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent
  Object.defineProperty(copy, 'clipboardData', { value: { setData: (type: string, text: string) => { written[type] = text } } })
  act(() => { tail.dispatchEvent(copy) })
  expect(written['text/plain']).toBe(path)
  expect(copy.defaultPrevented).toBe(true)
})

it('splits on graphemes and on either separator', () => {
  // A file name longer than the twelve-grapheme fallback, so only the separator can place the cut.
  expect(splitPath('C:\\Users\\jane\\review-every-pull-request.json')).toEqual(['C:\\Users\\jane', '\\review-every-pull-request.json'])
  expect(splitPath('~/work/a/b.json')).toEqual(['~/work/a', '/b.json'])
  // A name keeps its last word, where names that share a start differ.
  expect(splitPath('…/sky-night', 'word')).toEqual(['…/sky', '-night'])
  expect(splitPath('team/fix_login', 'word')).toEqual(['team/fix', '_login'])
  expect(splitPath('main', 'word')).toEqual(['', 'main'])
  // No separator: the last twelve graphemes, and a family emoji is one of them, never half of one.
  const family = '👨‍👩‍👧'
  const [head, tail] = splitPath(`notes-for-the-release-${family}-final`)
  expect(tail).toBe(`ease-${family}-final`)
  expect(head + tail).toBe(`notes-for-the-release-${family}-final`)
  expect(Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(tail)).length).toBe(12)
})

it('fits one unbroken path with the filename and a single ellipsis', () => {
  const path = '/workspace/project/final.txt'
  const measure = (value: string) => value.length
  expect(fitPath(path, 30, measure)).toBe(path)
  expect(fitPath(path, 17, measure)).toBe('/works…/final.txt')
  expect(fitPath(path, 8, measure)).toBe('…nal.txt')
})


it('keeps an accounting note out of the shared key column', () => {
  const note = 'Recorded corpus rows without a unique historical Seat remain unattributed.'
  const list = draw(<KeyValue><KeyValueRow label="Unattributed" numeric note={note}>$123.45</KeyValueRow></KeyValue>)
  expect(list.querySelector('dt')?.textContent).toBe('Unattributed')
  expect(list.querySelector('dd')?.textContent).toBe('$123.45')
  const line = list.querySelector('[data-slot="key-value-note"]')!
  expect(line.textContent).toBe(note)
  expect(line.closest('[data-slot="key-value-row"]')).toBeTruthy()
})

it.each(['Edited worktrees.ts', 'very filename.ts'])('keeps the word boundary visible when truncating %s', text => {
  const line = draw(<MiddleTruncate>{text}</MiddleTruncate>)
  const visible = [...line.querySelectorAll('[data-part]')].map(one => one.textContent ?? '')
  expect(visible.some(one => one.startsWith('\u00a0') || one.endsWith('\u00a0'))).toBe(true)
  expect(visible.join('').replaceAll('\u00a0', ' ')).toBe(text)
  expect(line.querySelector('.sr-only')?.textContent).toBe(text)
})

it('stands its facts on the row edge only when asked', () => {
  act(() => root.render(<><KeyValue inset="row"><KeyValueRow label="Agent">Alpha</KeyValueRow></KeyValue><KeyValue><KeyValueRow label="Agent">Beta</KeyValueRow></KeyValue></>))
  const [inset, flush] = container.querySelectorAll('[data-slot="key-value"]')
  expect(inset!.className).toContain('px-(--hd-inset-row)')
  expect(flush!.className).not.toContain('px-(--hd-inset-row)')
})

it('panel pairs inherit their compact grammar and bound long names without dropping the accessible value', () => {
  const name = 'Review assistant with a very long model and reasoning selection'
  const list = draw(<KeyValue variant="panel"><KeyValueRow label="Agent" kind="name">{name}</KeyValueRow></KeyValue>)
  expect(list.className).toContain('var(--summary-key)')
  expect(list.querySelector('[data-slot="key-value-row"]')?.getAttribute('data-variant')).toBe('panel')
  expect(list.querySelector('[data-slot="middle-truncate"] .sr-only')?.textContent).toBe(name)
})

it('gives names it did not choose room beside their values', () => {
  const list = draw(<KeyValue variant="panel" names="fit"><KeyValueRow label="Slowest test in the run">4.2 s</KeyValueRow></KeyValue>)
  expect(list.className).toContain('grid-cols-[fit-content(60%)_minmax(0,1fr)]')
  expect(list.className).toContain('[&_dt]:whitespace-normal')
})
