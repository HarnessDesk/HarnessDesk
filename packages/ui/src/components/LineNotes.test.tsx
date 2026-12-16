import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeId, sessionId, sessionKey } from '@harnessdesk/protocol'

import { DiffView } from '../editor'
import { lineNotes } from '../lib/line-notes'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { LineNotes, useLineNoteTarget } from './LineNotes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const KEY = sessionKey(runtimeId('alpha'), sessionId('chat'))
const diff = ['--- a/src/cart.js', '+++ b/src/cart.js', '@@ -1,3 +1,3 @@', ' const a = 1', '-const b = 2', '+const b = 3', ' const c = 4'].join('\n')
let container: HTMLDivElement
let root: Root
beforeEach(() => { container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove(); lineNotes.clear(KEY) })

const click = (element: Element) => act(() => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const named = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === label)!
const typeInto = (field: HTMLTextAreaElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
})

it('collects notes from picked lines and sends them as one message to the conversation', async () => {
  const store = new AppStore('ws://localhost:0/')
  const queue = vi.spyOn(store, 'queue').mockResolvedValue(true)
  act(() => root.render(<StoreProvider store={store}>
    <LineNotes sessionKey={KEY} />
    <DiffView diff={diff} quote={{ path: 'src/cart.js', send: vi.fn(), addNote: (quoted, note) => lineNotes.add(KEY, quoted, note) }} />
  </StoreProvider>))
  expect(container.textContent).not.toContain('note on this diff')

  click(container.querySelector('button[aria-label="Quote line 2"]')!)
  click(named('Add note…'))
  expect(named('Add to notes').disabled).toBe(true)
  typeInto(container.querySelector('textarea[aria-label="Note for the agent"]')!, 'Why 3?')
  click(named('Add to notes'))
  expect(container.textContent).toContain('1 note on this diff')

  click(container.querySelector('button[aria-label="Quote line 1"]')!)
  click(container.querySelector('button[aria-label="Quote line 3"]')!)
  click(named('Add note…'))
  typeInto(container.querySelector('textarea[aria-label="Note for the agent"]')!, 'Keep the guard.')
  click(named('Add to notes'))
  expect(container.textContent).toContain('2 notes on this diff')

  await act(async () => click(named('Send 2 notes to agent')))
  expect(queue).toHaveBeenCalledOnce()
  const [input, key] = queue.mock.calls[0]!
  expect(key).toBe(KEY)
  const text = (input[0] as { text: string }).text
  expect(text).toContain('1. src/cart.js:2\n```diff\n+const b = 3\n```\nNote: Why 3?')
  expect(text).toContain('2. src/cart.js:')
  expect(text).toContain('Note: Keep the guard.')
  expect(lineNotes.of(KEY)).toHaveLength(0)
})

it('keeps the notes when the agent does not take the message', async () => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store, 'queue').mockResolvedValue(false)
  lineNotes.add(KEY, 'a.ts:1\n```diff\n+x\n```\n', 'Rename.')
  act(() => root.render(<StoreProvider store={store}><LineNotes sessionKey={KEY} /></StoreProvider>))
  await act(async () => click(named('Send note to agent')))
  expect(lineNotes.of(KEY)).toHaveLength(1)
})

it('shows sending immediately after an inline send and enables retry on refusal', async () => {
  const store = new AppStore('ws://localhost:0/')
  let settle!: (accepted: boolean) => void
  const queue = vi.spyOn(store, 'queue').mockImplementation(() => new Promise(resolve => { settle = resolve }))
  const AnnotatedDiff = () => <DiffView diff={diff} quote={{ path: 'src/cart.js', send: vi.fn(), ...useLineNoteTarget(KEY) }} />
  act(() => root.render(<StoreProvider store={store}><LineNotes sessionKey={KEY} /><AnnotatedDiff /></StoreProvider>))
  click(container.querySelector('button[aria-label="Add a note on line 2"]')!)
  typeInto(container.querySelector<HTMLTextAreaElement>('textarea')!, 'Keep the guard.')
  click(named('Send note to agent'))

  expect(container.querySelector('[role="status"]')?.textContent).toContain('Sending')
  expect([...container.querySelectorAll('button:not(:disabled)')].some(button => button.textContent === 'Send note to agent')).toBe(false)
  expect(queue).toHaveBeenCalledOnce()

  await act(async () => settle(false))
  expect(named('Send note to agent').disabled).toBe(false)
  expect(lineNotes.of(KEY)).toHaveLength(1)
})

it('says so, and keeps the notes, when sending throws', async () => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store, 'queue').mockRejectedValue(new Error('The desk is offline.'))
  lineNotes.add(KEY, 'a.ts:1\n```diff\n+x\n```\n', 'Rename.')
  act(() => root.render(<StoreProvider store={store}><LineNotes sessionKey={KEY} /></StoreProvider>))
  await act(async () => click(named('Send note to agent')))
  expect(container.textContent).toContain('The desk is offline.')
  expect(lineNotes.of(KEY)).toHaveLength(1)
})

it('keeps a half-written note when the diff is read again', () => {
  const quote = { path: 'src/cart.js', send: vi.fn(), addNote: vi.fn() }
  const draw = (text: string) => act(() => root.render(<DiffView diff={text} quote={quote} />))
  draw(diff)
  click(container.querySelector('button[aria-label="Quote line 2"]')!)
  click(named('Add note…'))
  typeInto(container.querySelector('textarea[aria-label="Note for the agent"]')!, 'Half a thought')
  draw(`${diff}\n+const d = 5`)
  expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note for the agent"]')?.value).toBe('Half a thought')
  click(named('Add to notes'))
  expect(quote.addNote).toHaveBeenCalledWith(expect.stringContaining('src/cart.js:2'), 'Half a thought')
})

it('drops a conversation\'s notes when it is archived', async () => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockResolvedValue({} as never)
  lineNotes.add(KEY, 'a.ts:1\n```diff\n+x\n```\n', 'Rename.')
  await store.archiveSession(sessionId('chat'), runtimeId('alpha'))
  expect(lineNotes.of(KEY)).toHaveLength(0)
})
