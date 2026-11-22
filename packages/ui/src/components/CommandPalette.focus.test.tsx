import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { CommandPalette } from './CommandPalette'

/**
 * Closing the palette puts focus back where it was. App mounts the palette
 * only while it is open, and its field takes focus as it mounts, so the
 * palette panel remembers the opener itself: the dialog would record the field and
 * "return" focus to it after it is gone, which lands on <body>. A command that
 * opens something of its own keeps the focus that surface took.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  localStorage.clear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const store = (): AppStore => {
  const snapshot = { ...emptySnapshot(), status: 'open', runtimes: [], history: [] } as AppSnapshot
  return {
    subscribe: () => () => {},
    refreshWorkspaceGit: vi.fn(async () => {}),
    getSnapshot: () => snapshot,
    loadAgents: async () => {},
    transport: { request: vi.fn(async () => ({ data: [], nextCursor: null })) },
  } as unknown as AppStore
}

let open: (next: boolean) => void = () => {}

const Shell = ({ next = false }: { readonly next?: boolean }) => {
  const [shown, setShown] = useState(false)
  const [nextShown, setNextShown] = useState(false)
  open = setShown
  const host = {
    close: () => { setShown(false); if (next) setNextShown(true) },
    chooseFolder: () => {},
    openSettings: () => {},
    openUsage: () => {},
    openAgents: () => {},
    openFrontDoor: () => {},
  }
  return (
    <>
      <textarea aria-label="Message" />
      {shown && <CommandPalette host={host} />}
      {nextShown && <input aria-label="Name" autoFocus />}
    </>
  )
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })

it('Escape gives focus back to the field the palette opened over', async () => {
  await act(async () => {
    root.render(<StoreProvider store={store()}><Shell /></StoreProvider>)
  })
  const message = container.querySelector<HTMLTextAreaElement>('textarea')!
  message.focus()
  await act(async () => open(true))
  await settle()
  const field = document.body.querySelector<HTMLInputElement>('[aria-label="Command palette"] input')!
  expect(document.activeElement).toBe(field)

  act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  await settle()

  expect(document.body.querySelector('[aria-label="Command palette"]')).toBeNull()
  expect(document.activeElement).toBe(message)
})

it('leaves focus where the next surface put it when closing opened one', async () => {
  await act(async () => {
    root.render(<StoreProvider store={store()}><Shell next /></StoreProvider>)
  })
  container.querySelector<HTMLTextAreaElement>('textarea')!.focus()
  await act(async () => open(true))
  await settle()
  const field = document.body.querySelector<HTMLInputElement>('[aria-label="Command palette"] input')!
  expect(document.activeElement).toBe(field)

  act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  await settle()

  expect(document.activeElement).toBe(container.querySelector('[aria-label="Name"]'))
})
