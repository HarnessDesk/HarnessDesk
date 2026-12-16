import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { findRanges, FindQueryContext } from '../lib/transcript-find'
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
const drawing = (text: string) => ({ url: image(text) })
const writeText = vi.fn(async (_text: string) => {})
const fallback = 'This diagram could not be drawn.'
const observers = new Map<Element, (near?: boolean) => void>()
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
  diagram.draw.mockReset().mockResolvedValue(drawing('Drawing'))
  writeText.mockClear()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  vi.stubGlobal('IntersectionObserver', class {
    private target?: Element

    constructor(private readonly callback: IntersectionObserverCallback) {}

    observe(target: Element) {
      this.target = target
      observers.set(target, (near = true) => this.callback([{ target, isIntersecting: near } as IntersectionObserverEntry], this as unknown as IntersectionObserver))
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
  document.body.style.removeProperty('--hd-background')
  observers.clear()
  vi.unstubAllGlobals()
})

const render = (text: string, file = false, streaming = false, query = '') => act(async () => {
  root.render(<StoreProvider store={store}>{file ? <MarkdownView text={text} /> : <FindQueryContext.Provider value={query}><Markdown text={text} streaming={streaming} /></FindQueryContext.Provider>}</StoreProvider>)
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
  await render(fenced(source) + '\n\nThe reply continues.', false, true)
  expect(observers.size).toBe(0)
  expect(container.querySelector('pre code')?.textContent).toBe(`${source}\n`)
  await render(fenced(source) + '\n\nThe reply continues.')
  expect(diagram.load).not.toHaveBeenCalled()
  expect(observers.size).toBe(1)
  await enterViewport()
  expect(diagram.load).toHaveBeenCalledTimes(1)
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

it('passes the entire diagram to the sandbox and keeps the copy intact', async () => {
  const configured = `---\ntitle: Build plan\nconfig:\n  securityLevel: loose\n  themeCSS: hidden\n---\n%%{init: {"htmlLabels": true, "fontFamily": "Other"}}%%\nflowchart TD\nA --> D`
  await render(fenced(configured))
  await enterViewport()
  expect(diagram.draw.mock.calls[0]?.[0]).toBe(configured + '\n')
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Copy this code"]')?.click())
  expect(writeText).toHaveBeenLastCalledWith(`${configured}\n`)
})

it.each([
  'mindmap\n  root',
  'flowchart TD\nA["Too large"]\n' + '%'.repeat(20_000),
])('keeps unsupported or oversized input in the code plate', async (code) => {
  await render(fenced(code))
  await enterViewport()
  expect(diagram.draw).not.toHaveBeenCalled()
  expect(container.querySelector('pre code')?.textContent).toBe(`${code}\n`)
  expect(container.textContent).toContain(fallback)
  expect(container.querySelector('script, link, foreignObject, a, img')).toBeNull()
})

it('keeps the live selection, Copy state and Find range through an equal completion', async () => {
  const text = '```\nkeep this selection\n```'
  await render(text, false, true, 'selection')
  const [range] = findRanges(container, 'selection')
  const selection = document.getSelection()!
  // A selection left by an earlier test in the same document would make addRange a no-op.
  selection.removeAllRanges()
  selection.addRange(range!)
  const button = container.querySelector<HTMLButtonElement>('button[data-copy-code]')!
  await act(async () => button.click())
  expect(button.hasAttribute('data-copied')).toBe(true)
  await render(text, false, false, 'selection')
  expect(container.querySelector('button[data-copy-code]')).toBe(button)
  expect(button.hasAttribute('data-copied')).toBe(true)
  expect(range?.toString()).toBe('selection')
  expect(selection.toString()).toBe('selection')
  selection.removeAllRanges()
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
  let finishOld: (value: ReturnType<typeof drawing>) => void = () => {}
  diagram.draw.mockImplementationOnce(() => new Promise<ReturnType<typeof drawing>>(resolve => { finishOld = resolve }))
  const newest = 'flowchart TD\nX --> Y'
  await render(fenced('flowchart TD\nOld --> End'))
  await enterViewport()
  await render(fenced(newest))
  await enterViewport()
  const current = container.querySelector('img')?.src
  expect(current).toBe(image('Drawing'))
  await act(async () => finishOld(drawing('Old')))
  expect(container.querySelector('img')?.src).toBe(current)
  expect(diagram.draw.mock.calls[0]?.[2].aborted).toBe(true)

  diagram.draw.mockResolvedValue(drawing('Dark'))
  await act(async () => {
    snapshot = { ...snapshot, theme: 'dark' }
    for (const listen of listeners) listen()
  })
  expect(diagram.draw.mock.calls.at(-1)?.[1].dark).toBe(true)
  expect(container.querySelector('img')?.src).toBe(image('Dark'))
})

it('follows the lexer for a delimiter with a trailing tab', async () => {
  await render(fenced(source) + '\t')
  expect(observers.size).toBe(0)
  expect(container.querySelector('pre code')?.textContent).toContain('\`\`\`\t')
})

it('keeps the selected view and its live controls across a completed reply reparse', async () => {
  const text = fenced(source)
  await render(text)
  await enterViewport()
  await act(async () => control('Code')?.click())
  const code = control('Code')
  code?.focus()
  await act(async () => {
    snapshot = { ...snapshot, theme: 'dark' }
    for (const listen of listeners) listen()
  })
  expect(control('Code')).toBe(code)
  expect(document.activeElement).toBe(code)
  expect(code?.getAttribute('aria-checked')).toBe('true')
})

it('reveals only matching diagram source during Find and restores the chosen view', async () => {
  const text = fenced(source) + '\n\n' + fenced('flowchart TD\nX --> Y')
  await render(text)
  expect(observers.size).toBe(2)
  await enterViewport()
  expect(diagram.draw).toHaveBeenCalledTimes(2)
  expect(container.querySelectorAll('img')).toHaveLength(2)
  await render(text, false, false, 'delivery PATH')
  expect(findRanges(container, 'delivery PATH')).toHaveLength(1)
  expect(container.querySelectorAll('img')).toHaveLength(1)
  await render(text)
  expect(container.querySelectorAll('img')).toHaveLength(2)
  await act(async () => control('Code')?.click())
  await render(text, false, false, 'delivery PATH')
  await render(text)
  expect(control('Code')?.getAttribute('aria-checked')).toBe('true')
})

it('releases distant images without changing the stage and restores them on return', async () => {
  await render(fenced(source))
  await enterViewport()
  const stage = container.querySelector('img')?.closest('[data-code-block]')?.lastElementChild
  await act(async () => { for (const notify of observers.values()) notify(false) })
  expect(container.querySelector('img')).toBeNull()
  expect(stage?.isConnected).toBe(true)
  await enterViewport()
  expect(container.querySelector('img')).not.toBeNull()
})

it('drops an image that finishes in the same batch that its plate leaves the viewport', async () => {
  let finish = (_url: ReturnType<typeof drawing>) => {}
  diagram.draw
    .mockImplementationOnce(() => new Promise<ReturnType<typeof drawing>>(resolve => { finish = resolve }))
    .mockImplementation(() => new Promise<ReturnType<typeof drawing>>(() => {}))
  await render(fenced(source))
  await enterViewport()
  expect(diagram.draw).toHaveBeenCalledOnce()

  await act(async () => {
    for (const notify of observers.values()) notify(false)
    finish(drawing('Late'))
  })
  await enterViewport()
  expect(diagram.draw).toHaveBeenCalledTimes(2)
  expect(container.querySelector('img')).toBeNull()
})

it('redraws when a palette token changes within the same mode', async () => {
  await render(fenced(source))
  await enterViewport()
  diagram.draw.mockResolvedValue(drawing('Palette'))
  const getStyle = getComputedStyle
  const style = vi.spyOn(window, 'getComputedStyle').mockImplementation(element => {
    if (element.hasAttribute('data-code-block')) return {
      getPropertyValue: (name: string) => document.body.style.getPropertyValue(name),
    } as CSSStyleDeclaration
    return getStyle(element)
  })
  try {
    await act(async () => document.body.style.setProperty('--hd-background', '#aaa'))
  } finally {
    style.mockRestore()
  }
  expect(diagram.draw.mock.calls.at(-1)?.[1]).toMatchObject({ dark: false, background: '#aaa' })
  expect(container.querySelector('img')?.src).toBe(image('Palette'))
})
