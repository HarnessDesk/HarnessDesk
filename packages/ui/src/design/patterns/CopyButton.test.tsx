import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, expect, test, vi } from 'vitest'

import { CopyButton } from '../index'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
const writeText = vi.fn<(text: string) => Promise<void>>()
Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

afterEach(async () => {
  writeText.mockReset()
  await act(() => root.render(null))
})

afterAll(async () => {
  await act(() => root.unmount())
  host.remove()
})

const press = async () => {
  await act(async () => {
    host.querySelector<HTMLButtonElement>('button')!.click()
    await Promise.resolve()
  })
}

test('copies the text and says so, to the row that shows it as well', async () => {
  writeText.mockResolvedValue()
  const onCopiedChange = vi.fn()
  await act(() => root.render(<CopyButton text="pnpm verify" label="Copy this command" onCopiedChange={onCopiedChange} />))
  expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Copy this command')

  await press()
  expect(writeText).toHaveBeenCalledWith('pnpm verify')
  expect(onCopiedChange).toHaveBeenLastCalledWith(true)
})

test('hands a failed write back rather than swallowing it', async () => {
  writeText.mockRejectedValue(new Error('denied'))
  const onError = vi.fn()
  const onCopiedChange = vi.fn()
  await act(() => root.render(<CopyButton text="pnpm verify" label="Copy this command" onError={onError} onCopiedChange={onCopiedChange} />))

  await press()
  await act(async () => { await Promise.resolve() })
  expect(onError).toHaveBeenCalledTimes(1)
  expect(onCopiedChange).not.toHaveBeenCalled()
})

test('a clipboard that refuses the page is tried again through the copy command, and still says Copied', async () => {
  writeText.mockRejectedValue(new Error('Document is not focused.'))
  const before = document.execCommand
  const copied: string[] = []
  document.execCommand = ((command: string) => { copied.push(`${command}:${String(document.getSelection())}|${document.querySelector('[data-slot="copy-holder"]')?.textContent ?? ''}`); return true }) as typeof document.execCommand
  try {
    const onError = vi.fn()
    await act(() => root.render(<CopyButton text="harnessdesk://pair?c=abc" label="Copy the pairing link" caption="Copy link" onError={onError} />))
    await press()
    await act(async () => { await Promise.resolve() })
    // The text is on the page, selected, at the moment the command runs.
    expect(copied).toEqual(['copy:harnessdesk://pair?c=abc|harnessdesk://pair?c=abc'])
    expect(onError).not.toHaveBeenCalled()
    expect(host.querySelector('button')?.textContent).toBe('Copied')
    expect(document.querySelector('[data-slot="copy-holder"]')).toBeNull()
  } finally { document.execCommand = before }
})

test('a copy neither way takes is handed back as a failure', async () => {
  writeText.mockRejectedValue(new Error('denied'))
  const before = document.execCommand
  document.execCommand = (() => false) as typeof document.execCommand
  try {
    const onError = vi.fn()
    await act(() => root.render(<CopyButton text="x" label="Copy" caption="Copy link" onError={onError} />))
    await press()
    await act(async () => { await Promise.resolve() })
    expect(onError).toHaveBeenCalledTimes(1)
    expect(host.querySelector('button')?.textContent).toBe('Copy link')
  } finally { document.execCommand = before }
})
