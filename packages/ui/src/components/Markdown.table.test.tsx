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
const write = vi.fn<(items: unknown[]) => Promise<void>>()
const notice = vi.fn()
const snapshot = emptySnapshot()
const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, notice } as unknown as AppStore

class FakeClipboardItem {
  constructor(public readonly data: Record<string, Blob>) {}
}

const TABLE = '| Name | Size |\n| --- | --- |\n| `a.ts` | 3 |\n| [docs](https://example.com) | |'

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  writeText.mockResolvedValue()
  write.mockResolvedValue()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText, write }, configurable: true })
  ;(globalThis as { ClipboardItem?: unknown }).ClipboardItem = FakeClipboardItem
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  writeText.mockReset()
  write.mockReset()
  notice.mockReset()
  delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem
})

const render = (text: string): void => {
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <Markdown text={text} />
      </StoreProvider>,
    )
  })
}

const copyButton = () => container.querySelector<HTMLButtonElement>('button[data-copy-table]')

const click = async (): Promise<void> => {
  await act(async () => {
    copyButton()?.click()
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('tables in prose', () => {
  it.each(['', '\n  | b.ts | 7 |'])('keeps focus on the same table when a list gains paragraph wrappers after %j', row => {
    const start = '- Results\n  ' + TABLE.replaceAll('\n', '\n  ')
    render(start)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    copyButton()!.focus()
    expect(document.activeElement).toBe(copyButton())
    render(start + row + '\n\n- Next step')
    expect(container.querySelectorAll('tbody tr')).toHaveLength(row ? 3 : 2)
    expect(container.querySelector('li > p')?.textContent).toBe('Results')
    expect(copyButton()).not.toBeNull()
    expect(document.activeElement).toBe(copyButton())
  })

  it('gives a table a copy button titled Copy table', () => {
    render(TABLE)
    expect(copyButton()?.getAttribute('title')).toBe('Copy table')
    expect(copyButton()?.getAttribute('data-variant')).toBe('quiet')
  })

  it('gives every table its own button and none to prose without one', () => {
    render(`${TABLE}\n\nbetween\n\n${TABLE}`)
    expect(container.querySelectorAll('button[data-copy-table]')).toHaveLength(2)
    render('just words')
    expect(copyButton()).toBeNull()
  })

  it('keeps the copy control outside the table’s horizontal scroll area', () => {
    render(TABLE)
    const plate = container.querySelector('[data-table-block]')!
    const scroll = plate.querySelector('[data-table-scroll]')!
    expect(scroll).toBeTruthy()
    expect(scroll.firstElementChild).toBe(plate.querySelector('table'))
    expect(scroll.contains(copyButton())).toBe(false)
    expect(copyButton()?.parentElement?.nextElementSibling).toBe(scroll)
  })

  it('copies tab-separated text and the table markup together', async () => {
    render(TABLE)
    await click()

    expect(write).toHaveBeenCalledTimes(1)
    const item = write.mock.calls[0]![0][0] as FakeClipboardItem
    expect(Object.keys(item.data).sort()).toEqual(['text/html', 'text/plain'])
    expect(await item.data['text/plain']!.text()).toBe('Name\tSize\na.ts\t3\ndocs\t')
    const html = await item.data['text/html']!.text()
    expect(html.startsWith('<table')).toBe(true)
    expect(html).not.toContain('<button')
    expect(writeText).not.toHaveBeenCalled()
  })

  it('writes plain tab-separated text when rich copy is unavailable', async () => {
    delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem
    render(TABLE)
    await click()
    expect(writeText).toHaveBeenCalledWith('Name\tSize\na.ts\t3\ndocs\t')
  })

  it('flips the icon to a check, and says so when the clipboard refuses', async () => {
    render(TABLE)
    await click()
    expect(copyButton()?.hasAttribute('data-copied')).toBe(true)

    write.mockRejectedValue(new Error('denied'))
    render(`${TABLE}\n\nnext`)
    await click()
    expect(notice).toHaveBeenCalledWith('warning', 'Could not copy to the clipboard.')
  })
})
