import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeId, sessionId } from '@harnessdesk/protocol'
import { App } from '../app/App'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { installTopBarTestLayout } from '../test/top-bar-layout'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
installTopBarTestLayout()

let container: HTMLDivElement, root: ReturnType<typeof createRoot>
let store: AppStore
let request: ReturnType<typeof vi.spyOn>
const added: Element[] = []

const restored = (): number => request.mock.calls.filter((call: readonly unknown[]) =>
  call[0] === 'session/archive' && (call[1] as { archived: boolean }).archived === false).length
const key = async (target: Element, init: KeyboardEventInit = {}): Promise<boolean> => {
  const event = new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true, ...init })
  await act(async () => { target.dispatchEvent(event) })
  return event.defaultPrevented
}
const add = <E extends HTMLElement>(element: E, inside: Element = container): E => {
  inside.append(element)
  added.push(element)
  return element
}
const typeInto = (field: HTMLTextAreaElement, value: string): void => {
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(async () => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  store = new AppStore('ws://localhost:0/')
  request = vi.spyOn(store.transport, 'request').mockImplementation((async () => null) as never)
  await act(async () => root.render(<StoreProvider store={store}><App /></StoreProvider>))
  await act(async () => { await store.archiveSession(sessionId('one'), runtimeId('codex'), 'one') })
})
afterEach(() => {
  for (const element of added.splice(0)) element.remove()
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

it('brings the chat back from an empty message box, once per press', async () => {
  const box = add(document.createElement('textarea'))
  box.focus()
  // A held key does not walk back through everything.
  expect(await key(box, { repeat: true })).toBe(false)
  expect(await key(box)).toBe(true)
  expect(restored()).toBe(1)
  expect(await key(box)).toBe(false)
})

it('answers Control on Windows and Linux, and leaves Shift’s redo alone', async () => {
  expect(await key(document.body, { shiftKey: true })).toBe(false)
  expect(restored()).toBe(0)
  expect(await key(document.body, { metaKey: false, ctrlKey: true })).toBe(true)
  expect(restored()).toBe(1)
})

it('stays the text’s while the box has something to undo', async () => {
  const box = add(document.createElement('textarea'))
  typeInto(box, 'half a sentence')
  expect(await key(box)).toBe(false)
  // Deleted by the person: undo would bring the words back.
  typeInto(box, '')
  expect(await key(box)).toBe(false)
  expect(restored()).toBe(0)
})

it('comes back to the desk once the message has been sent', async () => {
  const box = add(document.createElement('textarea'))
  typeInto(box, 'send this')
  box.value = ''
  expect(await key(box)).toBe(true)
  expect(restored()).toBe(1)
})

it('never takes the key from a terminal', async () => {
  const terminal = add(document.createElement('div'))
  terminal.className = 'xterm'
  const shell = add(document.createElement('textarea'), terminal)
  expect(await key(shell)).toBe(false)
  expect(await key(shell, { metaKey: false, ctrlKey: true })).toBe(false)
  expect(restored()).toBe(0)
})

it('leaves the key with an editor that has edits, though the editor spends it either way', async () => {
  const editor = add(document.createElement('div'))
  editor.setAttribute('contenteditable', 'true')
  // CodeMirror claims Mod-Z whether or not there was anything to undo.
  editor.addEventListener('keydown', event => event.preventDefault())
  editor.setAttribute('data-undo-empty', 'false')
  await key(editor)
  expect(restored()).toBe(0)
  editor.setAttribute('data-undo-empty', 'true')
  await key(editor)
  expect(restored()).toBe(1)
})

it('waits behind an open dialog', async () => {
  const dialog = add(document.createElement('div'))
  dialog.setAttribute('role', 'dialog')
  expect(await key(dialog)).toBe(false)
  expect(restored()).toBe(0)
})

it('waits for an archive still on its way, also under the menu that is doing it', async () => {
  let answer = (): void => {}
  request.mockImplementation((async (_method: string, params: { archived?: boolean }) =>
    params.archived === true ? new Promise<null>(resolve => { answer = () => resolve(null) }) : null) as never)
  let going!: Promise<void>
  await act(async () => { going = store.archiveSession(sessionId('two'), runtimeId('codex'), 'two') })
  // Archiving a whole project keeps its menu open until the desk has answered.
  const menu = add(document.createElement('div'))
  menu.setAttribute('role', 'menu')
  expect(await key(menu)).toBe(true)
  expect(restored()).toBe(0)
  await act(async () => { answer(); await going })
  expect(request.mock.calls.filter((call: readonly unknown[]) => (call[1] as { archived?: boolean }).archived === false)
    .map((call: readonly unknown[]) => (call[1] as { sessionId: string }).sessionId)).toEqual(['two'])
})
