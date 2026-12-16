import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { MarkdownView } from '../editor'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { Markdown } from './Markdown'

const diagram = vi.hoisted(() => ({ load: vi.fn(), draw: vi.fn() }))
vi.mock('../lib/diagram-renderer', () => {
  diagram.load()
  return { renderDiagram: diagram.draw }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const source = 'flowchart TD\naccTitle: Delivery path\nA --> B'
const fenced = (code: string) => `\`\`\`mermaid\n${code}\n\`\`\``
const image = (text: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg"><text>${text}</text></svg>`)}`
const writeText = vi.fn(async (_text: string) => {})
const fallback = 'This diagram could not be drawn.'
const observers = new Map<Element, () => void>()
const listeners = new Set<() => void>()
let snapshot = emptySnapshot()
const store = {
  getSnapshot: () => snapshot,
  subscribe: (listen: () => void) => {
    listeners.add(listen)
    return () => listeners.delete(listen)
  },
  notice: vi.fn(),
} as unknown as AppStore

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  snapshot = { ...emptySnapshot(), theme: 'light' }
  diagram.draw.mockReset().mockResolvedValue(image('Drawing'))
  writeText.mockClear()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  vi.stubGlobal('IntersectionObserver', class {
    private target?: Element

    constructor(private readonly callback: IntersectionObserverCallback) {}

    observe(target: Element) {
      this.target = target
      observers.set(target, () => this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver))
    }

    disconnect() {
      if (this.target) observers.delete(this.target)
    }
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  observers.clear()
  vi.unstubAllGlobals()
})

const render = (text: string, file = false) => act(async () => {
  root.render(<StoreProvider store={store}>{file ? <MarkdownView text={text} /> : <Markdown text={text} />}</StoreProvider>)
})

const enterViewport = async () => {
  await act(async () => {
    for (const notify of [...observers.values()]) notify()
  })
  await act(async () => { await vi.dynamicImportSettled() })
}

const control = (name: string) => [...container.querySelectorAll('button')].find(button => button.textContent === name)

it('leaves an open fence in code and loads the renderer only near a completed fence', async () => {
  await render('No diagram here.\n\n```sh\nls\n```')
  expect(diagram.load).not.toHaveBeenCalled()
  await render('```mermaid\nflowchart TD\nA -->')
  expect(container.querySelector('pre code')?.textContent).toBe('flowchart TD\nA -->\n')
  expect(observers.size).toBe(0)
  expect(diagram.load).not.toHaveBeenCalled()
  await render(fenced(source))
  expect(diagram.load).not.toHaveBeenCalled()
  expect(observers.size).toBe(1)
  await enterViewport()
  expect(diagram.load).toHaveBeenCalledTimes(1)
  expect(diagram.draw).toHaveBeenCalledTimes(1)
  await render(`${fenced(source)}\n\nAnd the reply keeps streaming`)
  expect(diagram.draw).toHaveBeenCalledTimes(1)
  expect(container.querySelector('img')?.alt).toBe('Diagram: Delivery path')
})

it('shows an image in the code plate and copies the source in either view', async () => {
  await render(fenced(`${source}\nB --> C`))
  await enterViewport()
  const drawing = container.querySelector<HTMLImageElement>('[data-code-block] img')
  expect(drawing?.getAttribute('src')).toMatch(/^data:image\/svg\+xml,/)
  expect(drawing?.alt).toBe('Diagram: Delivery path')
  expect(container.querySelector('svg:not(button svg)')).toBeNull()
  expect(control('Diagram')?.getAttribute('aria-checked')).toBe('true')

  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Copy this code"]')?.click())
  expect(writeText).toHaveBeenLastCalledWith(`${source}\nB --> C\n`)
  await act(async () => control('Code')?.click())
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelector('pre code')?.textContent).toBe(`${source}\nB --> C\n`)
  await act(async () => control('Diagram')?.click())
  await act(async () => container.querySelector('img')?.closest('button')?.click())
  expect(document.querySelector('[data-lightbox] img')?.getAttribute('src')).toBe(drawing?.getAttribute('src'))
})

it('uses the same closed-fence behavior in a quoted Markdown file', async () => {
  await render('> ~~~~mermaid\n> flowchart LR\n> C --> D\n> ~~~~', true)
  await enterViewport()
  expect(container.querySelector<HTMLImageElement>('blockquote img')?.alt).toBe('Diagram')
})

it('keeps the initial diagram mounted when strict mode repeats layout effects', async () => {
  await act(async () => {
    root.render(<StrictMode><StoreProvider store={store}>
      <Markdown text={fenced('flowchart TD\nInitial --> Layout')} />
    </StoreProvider></StrictMode>)
  })
  expect(observers.size).toBe(1)
  await enterViewport()
  expect(container.querySelector('img')?.alt).toBe('Diagram')
})

it('copies trailing blank lines from the source', async () => {
  const code = 'flowchart TD\nA --> E\n\n'
  await render(fenced(code))
  await enterViewport()
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Copy this code"]')?.click())
  expect(writeText).toHaveBeenLastCalledWith(`${code}\n`)
})

it('drops configuration from the drawing input and keeps the copy intact', async () => {
  const configured = `---\ntitle: Build plan\nconfig:\n  securityLevel: loose\n  themeCSS: hidden\n---\n%%{init: {"htmlLabels": true, "fontFamily": "Other"}}%%\nflowchart TD\nA --> D`
  await render(fenced(configured))
  await enterViewport()
  expect(diagram.draw.mock.calls[0]?.[0]).toBe('flowchart TD\nA --> D\n')
  expect(container.querySelector('img')?.alt).toBe('Diagram: Build plan')
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Copy this code"]')?.click())
  expect(writeText).toHaveBeenLastCalledWith(`${configured}\n`)
})

it.each([
  'flowchart TD\nA["<script>placeholder</script>"]',
  'flowchart TD\nA["<link href=\'https://example.com\'>"]',
  'flowchart TD\nA["<foreignObject>placeholder</foreignObject>"]',
  'flowchart TD\nA --> B\nclick A "https://example.com"',
  'flowchart TD\nA["Too large"]\n' + '%'.repeat(20_000),
])('keeps unsafe or oversized input inert in the code plate', async (code) => {
  await render(fenced(code))
  await enterViewport()
  expect(diagram.draw).not.toHaveBeenCalled()
  expect(container.querySelector('pre code')?.textContent).toBe(`${code}\n`)
  expect(container.textContent).toContain(fallback)
  expect(container.querySelector('script, link, foreignObject, a, img')).toBeNull()
})

it('keeps code and one status line when drawing fails', async () => {
  const invalid = 'flowchart TD\nnot a valid edge'
  const body = document.body.children.length
  const log = vi.spyOn(console, 'error')
  diagram.draw.mockRejectedValue(new Error('syntax error'))
  try {
    await render(fenced(invalid))
    await enterViewport()
    expect(container.querySelector('pre code')?.textContent).toBe(`${invalid}\n`)
    expect(container.textContent?.split(fallback)).toHaveLength(2)
    expect(container.querySelector('img')).toBeNull()
    expect(document.body.children).toHaveLength(body)
    expect(log).not.toHaveBeenCalled()
  } finally {
    log.mockRestore()
  }
})

it('drops stale draws and redraws with the new theme', async () => {
  let finishOld: (value: string) => void = () => {}
  diagram.draw.mockImplementationOnce(() => new Promise<string>(resolve => { finishOld = resolve }))
  const newest = 'flowchart TD\nX --> Y'
  await render(fenced('flowchart TD\nOld --> End'))
  await enterViewport()
  await render(fenced(newest))
  await enterViewport()
  const current = container.querySelector('img')?.src
  expect(current).toBe(image('Drawing'))
  await act(async () => finishOld(image('Old')))
  expect(container.querySelector('img')?.src).toBe(current)
  expect(diagram.draw.mock.calls[0]?.[2].aborted).toBe(true)

  diagram.draw.mockResolvedValue(image('Dark'))
  await act(async () => {
    snapshot = { ...snapshot, theme: 'dark' }
    for (const listen of listeners) listen()
  })
  expect(diagram.draw.mock.calls.at(-1)?.[1].dark).toBe(true)
  expect(container.querySelector('img')?.src).toBe(image('Dark'))
})
