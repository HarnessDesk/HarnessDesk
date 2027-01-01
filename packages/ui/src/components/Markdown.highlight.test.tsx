import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { setNativeTheme, setWindowZoom } from '../lib/desktop'
import { highlight } from '../lib/highlight'
import { sanitizeHtml } from '../lib/sanitize'
import { findRanges } from '../lib/transcript-find'
import { Markdown } from './Markdown'

/**
 * A code block is coloured once its grammar lands, even when nothing else
 * about the message changes.
 *
 * Grammars load after the first paint, so a block renders plain and the
 * renderer is told when to try again. The retry re-rendered the component but
 * handed back the HTML it had already built, so a finished message — whose
 * text never changes again — kept its code plain for good. Only a message
 * still streaming ever got colour, and only by luck of a later chunk.
 */

const grammar = vi.hoisted(() => ({ landed: false, listeners: new Set<() => void>() }))

vi.mock('../lib/desktop', async importOriginal => ({
  ...await importOriginal<typeof import('../lib/desktop')>(),
  setNativeTheme: vi.fn(),
  setWindowZoom: vi.fn(),
}))

vi.mock('../lib/sanitize', async importOriginal => {
  const original = await importOriginal<typeof import('../lib/sanitize')>()
  return { ...original, sanitizeHtml: vi.fn(original.sanitizeHtml) }
})

vi.mock('../lib/highlight', () => ({
  ensureHighlighter: () => {},
  onHighlighterReady: (listener: () => void) => {
    grammar.listeners.add(listener)
    return () => grammar.listeners.delete(listener)
  },
  highlight: vi.fn((code: string) => (grammar.landed ? `<pre class="shiki" style="background-color:#fff;color:#24292e"><code><span style="color:#005cc5">${code}</span></code></pre>` : null)),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  grammar.landed = false
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const snapshot = emptySnapshot()
const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore

it('colours a finished message once its grammar lands', () => {
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <Markdown text={'Here:\n\n```ts\nconst opened = true\n```'} />
      </StoreProvider>,
    )
  })
  expect(container.querySelector('pre.shiki')).toBeNull()
  expect(container.querySelector('pre code')?.textContent).toContain('const opened = true')

  act(() => {
    grammar.landed = true
    for (const listener of grammar.listeners) listener()
  })
  expect(container.querySelector('pre.shiki')?.textContent).toContain('const opened = true')
})

it('lets the code plate own the background when highlighting arrives', () => {
  grammar.landed = true
  act(() => root.render(<StoreProvider store={store}><Markdown text={'```ts\nconst opened = true\n```'} /></StoreProvider>))
  const pre = container.querySelector<HTMLElement>('pre.shiki')!
  expect(pre.style.backgroundColor).toBe('')
  expect(pre.style.color).toBe('rgb(36, 41, 46)')
  expect(pre.querySelector<HTMLElement>('span')?.style.color).toBe('rgb(0, 92, 197)')
})

it('keeps a growing long fence plain and all its settled text searchable and copyable', async () => {
  grammar.landed = true
  vi.mocked(highlight).mockClear()
  const lines = Array.from({ length: 1000 }, (_, index) => `const sample${index} = 1; & < >\n`)
  const source = lines.join('')
  const render = (code: string, streaming: boolean) => act(() => {
    root.render(<StoreProvider store={store}><Markdown text={'```js\n' + code + (streaming ? '' : '```')} streaming={streaming} /></StoreProvider>)
  })
  render(lines.slice(0, 999).join('') + 'const sample999', true)
  const pre = container.querySelector('pre')!
  const firstChunk = pre.querySelector('code')!.firstChild
  const tail = pre.querySelector('code')!.lastChild!.firstChild
  render(source, true)
  expect(container.querySelector('pre')).toBe(pre)
  expect(pre.querySelector('code')!.firstChild).toBe(firstChunk)
  expect(pre.querySelector('code')!.lastChild!.firstChild).toBe(tail)
  expect(pre.querySelector('code')?.textContent).toBe(source)
  expect(vi.mocked(highlight).mock.calls.length).toBe(0)
  render(source, false)
  expect(vi.mocked(highlight).mock.calls.length).toBe(0)
  expect(container.querySelector('pre')).toBe(pre)
  const code = pre.querySelector('code')!
  expect(code.textContent).toBe(source)
  expect(code.querySelectorAll('*').length).toBeLessThan(20)
  expect(findRanges(code, 'sample999 = 1')).toHaveLength(1)
  const range = document.createRange()
  range.selectNodeContents(code)
  expect(range.toString()).toBe(source)
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  try {
    await act(async () => container.querySelector<HTMLButtonElement>('[data-copy-code]')!.click())
    expect(writeText).toHaveBeenCalledWith(source)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('renders transcript prose without updating window theme and zoom for every message', () => {
  vi.mocked(setNativeTheme).mockClear()
  vi.mocked(setWindowZoom).mockClear()
  act(() => root.render(<StoreProvider store={store}>
    <Markdown text="One short reply." />
    <Markdown text="Another short reply." />
  </StoreProvider>))
  expect(container.textContent).toContain('Another short reply.')
  expect(setWindowZoom).not.toHaveBeenCalled()
  expect(setNativeTheme).not.toHaveBeenCalled()
})

it('copies a growing fence with the same terminal newline as a fresh parse', async () => {
  const source = 'const sample = 1;\n'.repeat(200)
  const render = (suffix: string, streaming: boolean) => act(() => root.render(
    <StoreProvider store={store}><Markdown text={'```js\n' + source + suffix} streaming={streaming} /></StoreProvider>,
  ))
  render('', true)
  render('\n', true)
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  try {
    await act(async () => container.querySelector<HTMLButtonElement>('[data-copy-code]')!.click())
    render('\n', false)
    expect(writeText).toHaveBeenCalledWith(container.querySelector('pre code')?.textContent)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('preserves sanitized HTML links inside long code', () => {
  act(() => root.render(<StoreProvider store={store}><Markdown
    text={'<pre><code><a href="https://example.com/">Sample</a>\n' + 'line\n'.repeat(200) + '</code></pre>'}
  /></StoreProvider>))
  expect(container.querySelector('pre code a')?.getAttribute('href')).toBe('https://example.com/')
})

const streamingReply = (text: string, streaming = true) =>
  <StoreProvider store={store}><Markdown text={text} streaming={streaming} /></StoreProvider>

it.each([
  ['prose and a fence', 'An introduction.\n\n', ''],
  ['two fences', '```txt\n' + 'First file\n'.repeat(200) + '```\n\n', ''],
  ['a list fence', '1. Sample\n\n', '   '],
  ['a quoted fence', '', '> '],
])('sanitizes only the increment for %s', (_shape, heading, indent) => {
  const lines = (indent + 'let sample = 1;\n').repeat(100)
  const text = heading + indent + '```js\n' + lines + indent + '\n' + lines
  act(() => root.render(streamingReply(text)))
  const chunks = [...container.querySelectorAll('pre code span')]
  vi.mocked(sanitizeHtml).mockClear()
  act(() => root.render(streamingReply(text + indent + 'let next = 2 < 3;\n')))
  expect([...container.querySelectorAll('pre code')].at(-1)?.textContent).toContain('let next = 2 < 3;')
  expect([...container.querySelectorAll('pre code span')][0]).toBe(chunks[0])
  expect(sanitizeHtml).toHaveBeenCalled()
  expect(vi.mocked(sanitizeHtml).mock.calls.every(([html]) => html.length < 100)).toBe(true)
})

it('keeps finished blocks when only the last paragraph grows', () => {
  const prefix = '# Sample\n\nA **finished** paragraph.\n\n'
  act(() => root.render(streamingReply(prefix + 'An unfinished line\nthat grows')))
  const title = container.querySelector('h1')
  vi.mocked(sanitizeHtml).mockClear()
  act(() => root.render(streamingReply(prefix + 'An unfinished line\nthat grows again')))
  expect(container.querySelector('h1')).toBe(title)
  expect(vi.mocked(sanitizeHtml).mock.calls.every(([html]) => !html.includes('finished</strong>'))).toBe(true)
})

it('agrees with a fresh Markdown render at random cuts and at completion', () => {
  const freshHost = document.createElement('div')
  const fresh = createRoot(freshHost)
  let seed = 17041
  const pick = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed / 0x100000000 * n)
  }
  const blocks = [
    'A [late reference][demo] and [^note].\nLine two.',
    '[demo]: https://example.com/demo\n[^note]: A footnote.',
    '# Heading\n\nAnother title\n---',
    '| A | B |\n| --- | --- |\n| C | D |',
    '- A tight list\n- Then a second item\n\n- And a loose item',
    '1. Nested code\n   ```js\n   let sample = 1\n   ```\n2. Next step',
    '> Quote\n>\n> ~~~txt\n> Code\n> ~~~',
    '    indented code\n    second line',
    '```txt\n<&>\n\n   \n```',
    '<span>Inline HTML\n\nLater close</span>.',
    '![Image](https://example.com/image.png)\n\n---',
    '<details>\n<b>Raw HTML</b>\n</details>',
    'A `code span`, **strong** text, and ~~deleted~~ text.',
  ]
  const compare = (text: string, streaming: boolean) => {
    act(() => {
      root.render(streamingReply(text, streaming))
      // Changing the key prevents the control from borrowing prior work.
      fresh.render(<StoreProvider key={text + streaming} store={store}><Markdown text={text} streaming={streaming} /></StoreProvider>)
    })
    expect(container.querySelector('[data-slot="markdown"]')?.innerHTML, JSON.stringify(text)).toBe(freshHost.querySelector('[data-slot="markdown"]')?.innerHTML)
  }
  try {
    for (let run = 0; run < 64; run++) {
      const text = Array.from({ length: 9 }, () => blocks[pick(blocks.length)]).join(pick(2) ? '\n\n' : '\n')
      act(() => root.render(null))
      for (let cut = 1 + pick(11); cut < text.length; cut += 1 + pick(37)) compare(text.slice(0, cut), true)
      compare(text, true)
      compare(text, false)
    }
    for (const prefix of ['', '   ', '> ']) {
      const head = (prefix === '   ' ? '1. List\n\n' : 'Intro\n\n') + prefix + '```js\n'
      const text = head + (prefix + 'let sample = 1;\n').repeat(140)
      act(() => root.render(null))
      compare(text, true)
      const late = text + prefix + 'let next = 2;\n' + prefix + '\n' + prefix + '```\n\n[demo]: https://example.com'
      for (let cut = text.length + 1; cut < late.length; cut += 1 + pick(7)) compare(late.slice(0, cut), true)
      compare(late, false)
    }
  } finally {
    act(() => fresh.unmount())
  }
}, 30_000)
