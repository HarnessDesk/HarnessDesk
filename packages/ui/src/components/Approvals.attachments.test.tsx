import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { approvalId, MAX_IMAGE_BYTES, runtimeId, sessionId, sessionKey, type Approval, type RuntimeInfo, type Session, type SessionKey } from '@harnessdesk/protocol'

import type { TransportEvents } from '../lib/transport'
import { PaneProvider, StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { Approvals } from './Approvals'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const RUNTIME = runtimeId('agent-a')
const SESSION = sessionId('session-1')
const KEY = sessionKey(RUNTIME, SESSION)
const OTHER = sessionKey(RUNTIME, 'session-2')
const IMAGE = { type: 'image', url: 'data:image/png;base64,cGljdHVyZQ==', name: 'layout.png' }
const ANSWER_CONTEXT = { type: 'text', text: 'Attached to my answer: Layout' }
const FOLLOW_UP = [ANSWER_CONTEXT, IMAGE]

const question: Extract<Approval, { type: 'userInput' }> = {
  id: approvalId('ask-1'), sessionId: SESSION, requestedAt: 1, type: 'userInput', tool: 'question',
  questions: [{
    id: 'layout', header: 'Layout', question: 'Which layout do you want?', multiSelect: false, text: true,
    options: [{ id: 'wide', label: 'Wide' }],
  }],
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  sessionStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

const mount = ({ steer = true, imageInput = true, cwd, status, approval = question, placement = 'docked' }: {
  steer?: boolean; imageInput?: boolean; cwd?: string; status?: Session['status']; approval?: typeof question; placement?: 'docked' | 'overlay'
} = {}) => {
  const store = new AppStore('ws://localhost:0/')
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  const feed = (event: Parameters<TransportEvents['onEvent']>[1]) => act(() => handlers.onEvent(RUNTIME, event))
  const runtime = { id: RUNTIME, capabilities: { steer, imageInput }, presentation: { name: 'Agent A' } } as RuntimeInfo
  const sessions = cwd || status
    ? new Map([[KEY, { cwd, status: status ?? { type: 'idle' }, turns: [] } as unknown as Session]])
    : new Map<SessionKey, Session>()
  const getSnapshot = store.getSnapshot
  let snapshot = getSnapshot()
  let view = { ...snapshot, runtimes: [runtime], sessions }
  vi.spyOn(store, 'getSnapshot').mockImplementation(() => {
    const next = getSnapshot()
    if (next !== snapshot) {
      snapshot = next
      view = { ...next, runtimes: [runtime], sessions }
    }
    return view
  })
  const request = vi.spyOn(store.transport, 'request').mockResolvedValue(null)
  const render = (key = KEY) => act(() => root.render(
    <StoreProvider store={store}>
      <PaneProvider scope={{ paneId: 'pane-1' as never, view: { kind: 'conversation', session: key }, sessionKey: key }}>
        <Approvals placement={placement} />
      </PaneProvider>
    </StoreProvider>,
  ))
  feed({ type: 'approval/requested', approval })
  render()
  const sent = () => request.mock.calls.filter(([method]) => method === 'turn/steer' || method === 'turn/queue')
  return { store, request, sent, feed, render }
}

const buttons = () => [...container.querySelectorAll('button')]
const button = (label: string) => buttons().find(node => node.textContent?.includes(label))!
const card = () => container.querySelector('[data-slot="approval-card"], [role="dialog"]')!
const imageFile = (name = 'layout.png') => new File(['picture'], name, { type: 'image/png' })
const textField = () => container.querySelector<HTMLInputElement>('[data-slot="approval-typed-answer"]')!
const type = (field: HTMLInputElement, text: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
  field.dispatchEvent(new Event('input', { bubbles: true }))
})
const press = (target: EventTarget, key: string) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

const transfer = (kind: 'paste' | 'drop', files: File[], target = card()) => {
  const event = new Event(kind, { bubbles: true, cancelable: true })
  Object.defineProperty(event, kind === 'paste' ? 'clipboardData' : 'dataTransfer', {
    value: { files, types: ['Files'] },
  })
  target.dispatchEvent(event)
  return event
}

const readImage = async (attach: () => void) => {
  const read = FileReader.prototype.readAsDataURL
  let finished: Promise<void> | undefined
  vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementationOnce(function (this: FileReader, file) {
    finished = new Promise(resolve => this.addEventListener('loadend', () => resolve(), { once: true }))
    read.call(this, file)
  })
  await act(async () => { attach(); await finished })
  expect(container.querySelector('img[alt="layout.png"]')).toBeTruthy()
}

it.each([true, false])('answers before the single follow-up (steer capability %s)', async steer => {
  const { request, sent } = mount({ steer, placement: steer ? 'overlay' : 'docked' })
  let accept!: (value: null) => void
  request.mockImplementation(method => method === 'approval/respond' ? new Promise(resolve => { accept = resolve }) : Promise.resolve(null))
  await readImage(() => { expect(transfer('paste', [imageFile()], textField()).defaultPrevented).toBe(true) })
  expect(card().textContent?.match(/Sent right after your answer/g)).toHaveLength(1)
  type(textField(), 'Use this layout')
  const field = textField()
  const send = button('Send')
  act(() => {
    press(field, 'Enter')
    press(field, 'Enter')
    send.click()
    send.click()
  })
  expect(request.mock.calls.filter(([method]) => method === 'approval/respond')).toEqual([[
    'approval/respond', { runtime: RUNTIME, sessionId: SESSION, approvalId: question.id,
      decision: { type: 'answers', answers: {}, text: { layout: 'Use this layout' } } },
  ]])
  expect(sent()).toEqual([])
  await act(async () => accept(null))
  expect(sent()).toEqual([[steer ? 'turn/steer' : 'turn/queue', { runtime: RUNTIME, sessionId: SESSION, input: FOLLOW_UP }]])
})

it('keeps the answer-only payload and sends no follow-up', async () => {
  const { request, sent } = mount()
  act(() => button('Wide').click())
  await act(async () => { button('Send').click(); button('Send')?.click() })
  expect(request.mock.calls.filter(([method]) => method === 'approval/respond')).toHaveLength(1)
  expect(request).toHaveBeenCalledWith('approval/respond', {
    runtime: RUNTIME, sessionId: SESSION, approvalId: question.id,
    decision: { type: 'answers', answers: { layout: ['wide'] } },
  })
  expect(sent()).toEqual([])
})

it('retains a picked image through a failed answer and can retry by clicking Send twice', async () => {
  const { request, sent } = mount()
  const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!
  const open = vi.spyOn(picker, 'click')
  act(() => button('Attach').click())
  expect(open).toHaveBeenCalledOnce()
  await readImage(() => {
    Object.defineProperty(picker, 'files', { value: [imageFile()] })
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
  act(() => button('Wide').click())
  request.mockImplementationOnce(() => Promise.reject(new Error('Try again')))
  await act(async () => { button('Send').click(); await nextFrame() })
  expect(sent()).toEqual([])
  expect(container.querySelector('img[alt="layout.png"]')).toBeTruthy()
  const send = button('Send')
  await act(async () => { send.click(); send.click() })
  expect(request.mock.calls.filter(([method]) => method === 'approval/respond')).toHaveLength(2)
  expect(sent()).toHaveLength(1)
})

it.each([true, false])('recovers a failed queue delivery in its original composer (steer capability %s)', async steer => {
  const { store, request, render } = mount({ steer })
  let refuse!: (error: Error) => void
  request.mockImplementation(method => {
    if (method === 'turn/steer') return Promise.reject(Object.assign(new Error('No running turn'), { code: 'internal' }))
    if (method === 'turn/queue') return new Promise((_, reject) => { refuse = reject })
    return Promise.resolve(null)
  })
  await readImage(() => transfer('paste', [imageFile()]))
  act(() => button('Wide').click())
  await act(async () => button('Send').click())
  render(OTHER)
  expect(refuse).toBeTypeOf('function')
  await act(async () => refuse(new Error('Follow-up refused')))
  const [draft] = store.getSnapshot().recoverableDrafts.get(KEY) ?? []
  expect(draft).toMatchObject({ text: ANSWER_CONTEXT.text, attachments: [{ kind: 'image', name: IMAGE.name, path: IMAGE.url }] })
  expect(store.getSnapshot().recoverableDrafts.has(OTHER)).toBe(false)
  expect(store.getSnapshot().notices.some(notice => /attachments.*draft/i.test(notice.message))).toBe(true)
  const restored = store.restoreRecoverableDraft(KEY, draft!.id)
  expect(restored?.attachments[0]?.path).toBe(IMAGE.url)
})

it('queues once when steering is refused and needs no Restore draft when the queue accepts', async () => {
  const { store, request, sent } = mount()
  request.mockImplementation(method => method === 'turn/steer'
    ? Promise.reject(Object.assign(new Error('No running turn'), { code: 'internal' }))
    : Promise.resolve(null))
  await readImage(() => transfer('paste', [imageFile()]))
  act(() => button('Wide').click())
  await act(async () => button('Send').click())
  expect(sent()).toEqual(['turn/steer', 'turn/queue'].map(method => [
    method, { runtime: RUNTIME, sessionId: SESSION, input: FOLLOW_UP },
  ]))
  expect(store.getSnapshot().recoverableDrafts.has(KEY)).toBe(false)
})

it('queues directly when the conversation is already idle', async () => {
  const { sent } = mount({ status: { type: 'idle' } })
  await readImage(() => transfer('paste', [imageFile()]))
  act(() => button('Wide').click())
  await act(async () => button('Send').click())
  expect(sent().map(([method]) => method)).toEqual(['turn/queue'])
})

it('does not retry a steer with an unconfirmed outcome', async () => {
  const { store, request, sent } = mount()
  request.mockImplementation(method => method === 'turn/steer'
    ? Promise.reject(new Error('The connection to HarnessDesk was lost.'))
    : Promise.resolve(null))
  await readImage(() => transfer('paste', [imageFile()]))
  act(() => button('Wide').click())
  await act(async () => button('Send').click())
  expect(sent().map(([method]) => method)).toEqual(['turn/steer'])
  expect(store.getSnapshot().recoverableDrafts.get(KEY)?.[0]?.detail).toContain('Check whether')
})

it('drops a picker result after its question is resolved and keeps the next picker usable', async () => {
  const { feed, render } = mount()
  const next = { ...question, id: approvalId('ask-2') }
  const opened = container.querySelector<HTMLInputElement>('input[type="file"]')!
  act(() => button('Attach').click())
  feed({ type: 'approval/requested', approval: next })
  feed({ type: 'approval/resolved', sessionId: SESSION, approvalId: question.id, resolution: { outcome: 'timedOut' } })
  render()
  const current = container.querySelector<HTMLInputElement>('input[type="file"]')!
  expect(current).not.toBe(opened)

  const chooseImage = (picker: HTMLInputElement, name: string) => {
    Object.defineProperty(picker, 'files', { configurable: true, value: [imageFile(name)] })
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const read = vi.spyOn(FileReader.prototype, 'readAsDataURL')
  act(() => chooseImage(opened, 'late.png'))
  expect(read).not.toHaveBeenCalled()
  read.mockRestore()
  expect(container.querySelector('img[alt="late.png"]')).toBeNull()

  act(() => button('Attach').click())
  await readImage(() => chooseImage(current, 'layout.png'))
})

it('keeps images on their own question through pane switches and clears them for the next request', async () => {
  const { feed, render } = mount()
  await readImage(() => transfer('drop', [imageFile()]))
  feed({ type: 'approval/requested', approval: { ...question, sessionId: sessionId('session-2') } })
  render(OTHER)
  expect(container.querySelector('img[alt="layout.png"]')).toBeNull()
  render(KEY)
  expect(container.querySelector('img[alt="layout.png"]')).toBeTruthy()
  await act(async () => {
    feed({ type: 'approval/resolved', sessionId: SESSION, approvalId: question.id, resolution: { outcome: 'timedOut' } })
    feed({ type: 'approval/requested', approval: { ...question, requestedAt: 2 } })
    await nextFrame()
  })
  expect(container.querySelector('img[alt="layout.png"]')).toBeNull()
})

it('previews and removes a dropped image, while attachments alone cannot send an answer', async () => {
  const { request } = mount()
  await readImage(() => transfer('drop', [imageFile()]))
  expect(button('Send').disabled).toBe(true)
  act(() => press(card(), '2'))
  expect(request.mock.calls.filter(([method]) => method === 'approval/respond')).toEqual([])
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="View layout.png"]')!.click())
  expect(document.querySelector('[data-lightbox]')).toBeTruthy()
  await act(async () => { press(document.activeElement!, 'Escape') })
  expect(document.querySelector('[data-lightbox]')).toBeNull()
  expect(request.mock.calls.filter(([method]) => method === 'approval/respond')).toEqual([])
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Remove layout.png"]')!.click())
  expect(container.querySelector('img[alt="layout.png"]')).toBeNull()
  expect(card().textContent).not.toContain('Sent right after your answer')
})

it('waits for an image still being read before sending the answer', async () => {
  const { request, sent } = mount()
  act(() => button('Wide').click())
  await readImage(() => {
    const send = button('Send')
    transfer('paste', [imageFile()])
    send.click()
    expect(request.mock.calls.filter(([method]) => method === 'approval/respond')).toEqual([])
  })
  await act(async () => button('Send').click())
  expect(sent()).toHaveLength(1)
})

it('uses the question when there is no header and sends one bounded line', async () => {
  const { sent } = mount({ approval: {
    ...question, questions: [{ ...question.questions[0]!, header: undefined, question: `\u001b[31mWhich\nlayout ${'x'.repeat(100)}?` }],
  } })
  await readImage(() => transfer('paste', [imageFile()]))
  act(() => button('Wide').click())
  await act(async () => button('Send').click())
  expect(sent()).toEqual([['turn/steer', { runtime: RUNTIME, sessionId: SESSION, input: [
    { type: 'text', text: `Attached to my answer: Which layout ${'x'.repeat(86)}…` }, IMAGE,
  ] }]])
})

it('only offers supported content and applies the composer image type and size checks', async () => {
  const { store } = mount()
  const unsupported = new File(['image'], 'layout.bmp', { type: 'image/bmp' })
  const large = new File([new Uint8Array(MAX_IMAGE_BYTES + 1)], 'large.png', { type: 'image/png' })
  act(() => transfer('drop', [unsupported, large]))
  expect(store.getSnapshot().notices.map(notice => notice.message)).toEqual(expect.arrayContaining([
    expect.stringContaining('layout.bmp is BMP'), expect.stringContaining('large.png is'),
  ]))
  expect(container.querySelector('img')).toBeNull()
})

it('hides the control without supported content and leaves an image paste alone', () => {
  mount({ imageInput: false })
  expect(button('Attach')).toBeUndefined()
  act(() => {
    expect(transfer('paste', [imageFile()], textField()).defaultPrevented).toBe(false)
  })
})

it('offers no attachment or image paste on a card whose questions only accept choices', () => {
  mount({ cwd: '/work', approval: { ...question, questions: question.questions.map(({ text: _, ...item }) => item) } })
  expect(button('Wide')).toBeDefined()
  expect(button('Attach')).toBeUndefined()
  expect(container.querySelector('input[type="file"]')).toBeNull()
  act(() => expect(transfer('paste', [imageFile()]).defaultPrevented).toBe(false))
  act(() => expect(transfer('drop', [imageFile()]).defaultPrevented).toBe(false))
})

it('attaches a workspace file by reference when the runtime has no image input', async () => {
  const { request, sent } = mount({ cwd: '/work', imageInput: false, steer: false })
  const name = '\x1b[31mlayout.pdf\x1b[0m'
  const path = `/work/${name}`
  request.mockImplementation(method => Promise.resolve(method === 'workspace/files'
    ? [{ path, relativePath: name, score: 1 }]
    : null) as ReturnType<typeof request>)
  act(() => button('Attach').click())
  expect(container.querySelector('input[type="file"]')).toBeNull()
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Find a workspace file"]')!
  type(search, 'layout')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 110)) })
  const file = [...document.querySelectorAll('button')].find(node => node.textContent === 'layout.pdf')!
  act(() => file.click())
  const chip = container.querySelector('[data-slot="composer-chip"]')
  expect(chip?.textContent).toBe('layout.pdf')
  expect(chip?.getAttribute('title')).toBe('/work/layout.pdf')
  expect(container.querySelector('button[aria-label="Remove layout.pdf"]')).toBeTruthy()
  act(() => button('Wide').click())
  await act(async () => button('Send').click())
  expect(sent()).toEqual([['turn/queue', { runtime: RUNTIME, sessionId: SESSION, input: [
    ANSWER_CONTEXT, { type: 'mention', name, path },
  ] }]])
})

it('announces a failed workspace search separately from an empty search', async () => {
  const { request } = mount({ cwd: '/work' })
  request.mockImplementationOnce(() => Promise.reject(new Error('Search refused')))
  act(() => button('Attach').click())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 110)) })
  expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('File search failed.')
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Find a workspace file"]')!
  request.mockImplementationOnce(() => Promise.resolve([]) as ReturnType<typeof request>)
  type(search, 'missing')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 110)) })
  expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('No matching files.')
})
