import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { Markdown } from './Markdown'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
const writeText = vi.fn<(text: string) => Promise<void>>()
const notice = vi.fn()
const snapshot = emptySnapshot()
const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, notice } as unknown as AppStore

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  writeText.mockResolvedValue()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  writeText.mockReset()
  notice.mockReset()
})

const render = (text: string, streaming = false): void => {
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <Markdown text={text} streaming={streaming} />
      </StoreProvider>,
    )
  })
}

describe('fenced code in prose', () => {
  it('keeps keyboard focus on a finished code block as the reply continues', () => {
    const code = '```sh\nls\n```'
    render(code, true)
    const copy = container.querySelector<HTMLButtonElement>('[data-copy-code]')!
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    copy.focus()
    render(code + '\n\nAnother paragraph.', true)
    expect(container.textContent).toContain('Another paragraph.')
    expect(document.activeElement).toBe(copy)
    render(code + '\n\nThe last paragraph.')
    expect(document.activeElement).toBe(copy)
    expect(container.textContent).toContain('The last paragraph.')
  })

  it('keeps keyboard focus on the same code when a list gains paragraph wrappers', () => {
    const start = '- First step\n  ```sh\n  npm test\n  ```'
    render(start, true)
    const copy = container.querySelector<HTMLButtonElement>('li [data-copy-code]')!
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    copy.focus()
    expect(document.activeElement).toBe(copy)
    render(start + '\n\n- Next step', true)
    expect(container.querySelector('li > p')?.textContent).toBe('First step')
    const updated = container.querySelector('li [data-copy-code]')
    expect(updated).not.toBeNull()
    expect(document.activeElement).toBe(updated)
  })

  it.each([0, 1, 2])('keeps the copy action on fence %i when the first fence becomes a diagram', async index => {
    const snippets = ['flowchart LR\nA --> B', 'echo first', 'echo second']
    const text = snippets.map((snippet, i) => '```' + (i ? 'sh' : 'mermaid') + '\n' + snippet + '\n```').join('\n\n')
    render(text, true)
    const copy = container.querySelectorAll<HTMLButtonElement>('[data-copy-code]')[index]!
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    copy.focus()
    render(text)
    const actions = container.querySelectorAll<HTMLButtonElement>('button[aria-label="Copy this code"]')
    expect(container.querySelector('[data-diagram-slot]')).not.toBeNull()
    expect(document.activeElement).toBe(actions[index])
    if (index > 0) expect(document.activeElement).toBe(copy)
    await act(async () => (document.activeElement as HTMLButtonElement).click())
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0]?.[0].trimEnd()).toBe(snippets[index])
  })

  it('draws the named language and a copy action in a header', () => {
    render('```ts\nconst opened = true\n```')

    expect(container.querySelector('[data-code-language]')?.textContent).toBe('ts')
    expect(container.querySelector('[data-code-block] pre[data-scroll-affordance] > code')?.textContent).toBe('const opened = true\n')
    const copy = container.querySelector('button[aria-label="Copy this code"]')
    expect(copy).not.toBeNull()
    expect(copy?.getAttribute('data-slot')).toBe('button')
    expect(copy?.getAttribute('data-variant')).toBe('quiet')
  })

  it('copies only the code, without the header', async () => {
    render('```ts\nconst opened = true\n```')

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Copy this code"]')?.click()
      await Promise.resolve()
    })

    expect(writeText).toHaveBeenCalledWith('const opened = true\n')
  })

  it('leaves the language slot empty when the fence has no label', () => {
    render('```\nplain text\n```')

    expect(container.querySelector('[data-code-language]')).toBeNull()
    expect(container.querySelector('button[aria-label="Copy this code"]')).not.toBeNull()
  })

  it('announces a clipboard failure through the app notice', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    render('```ts\nconst opened = true\n```')

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Copy this code"]')?.click()
      await Promise.resolve()
    })

    expect(notice).toHaveBeenCalledWith('warning', 'Could not copy to the clipboard.')
  })
})
