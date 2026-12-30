import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeId, type FailedStart } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { FailedStartDialog } from './FailedStartDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const START: FailedStart = { id: '56f3096a-7ed6-4e92-9a29-960c25149567', text: 'Fix the parser', input: [{ type: 'text', text: 'Fix the parser' }],
  place: { cwd: '/project-a', whole: true }, runtime: runtimeId('test-agent'), routeId: null, detail: 'Git was busy.' }

let container: HTMLDivElement
let root: Root
let store: AppStore
const onClose = vi.fn()
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  store = new AppStore('ws://localhost:0/')
})
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); onClose.mockReset() })

const show = (start: FailedStart) => act(async () => root.render(<StoreProvider store={store}><FailedStartDialog start={start} onClose={onClose} /></StoreProvider>))
const button = (name: string) => [...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === name)

it('offers Retry for a message that can be sent as it is', async () => {
  await show(START)
  expect(button('Retry send')).toBeDefined()
  expect(button('Open in message box')).toBeUndefined()
})

it.each([
  ['a picture that was not kept', { needs: 'picture', input: [], text: '', detail: 'Too large to keep: screenshot.png. Add it again to send this.' }, 'Add it again'],
  ['a place', { needs: 'place', detail: 'The folder this chat would start in is no longer there.' }, 'Choose where it starts in the message box.'],
  ['a place an earlier version did not keep', { place: { cwd: '/project-a' } }, 'Choose where it starts in the message box.'],
  ['a new chat', { needs: 'chat', detail: 'Its chat could not be opened again. This chat is gone.' }, 'Its chat could not be opened again. This chat is gone. Send it in a new chat from the message box.'],
  ['anything at all to send', { input: [], text: '' }, 'There is nothing in this message to send.'],
] as const)('offers the message box when it needs %s', async (_what, change, words) => {
  const opened = vi.spyOn(store, 'openFailedStart').mockResolvedValue(true)
  await show({ ...START, ...change } as FailedStart)
  expect(button('Retry send')).toBeUndefined()
  expect(document.body.textContent).toContain(words)
  await act(async () => button('Open in message box')!.click())
  expect(opened).toHaveBeenCalledWith(START.id)
  expect(onClose).toHaveBeenCalledOnce()
})

it.each([
  ['was not sent', {}, 'It was not sent. Its words and attachments are kept nowhere else.'],
  ['may not have arrived', { session: 'test-agent\0chat-1', delivery: 'unconfirmed' }, 'If it did not arrive, its words and attachments are kept nowhere else.'],
] as const)('says what goes before it discards a message that %s', async (_what, change, words) => {
  const discarded = vi.spyOn(store, 'discardFailedStart').mockResolvedValue()
  await show({ ...START, ...change } as FailedStart)
  await act(async () => button('Discard message')!.click())
  const asks = document.querySelector('[role="alertdialog"]')!
  expect(asks.textContent).toContain(words)
  expect(discarded).not.toHaveBeenCalled()
  const answer = (name: string) => act(async () => [...document.querySelectorAll('[role="alertdialog"] button')].find((one) => one.textContent?.trim() === name)!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  await answer('Keep')
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(discarded).not.toHaveBeenCalled()
  await act(async () => button('Discard message')!.click())
  await answer('Discard message')
  expect(discarded).toHaveBeenCalledWith(START.id)
})
