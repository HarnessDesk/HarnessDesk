import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { sessionKey, type Approval, type RuntimeId, type RuntimeInfo } from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider } from '../state/context'
import { AppStore, emptySnapshot, type AppSnapshot } from '../state/store'
import { settled } from '../test/press-layout'
import { Approvals } from './Approvals'

/** Decline with a reason: the refusal goes exactly as Deny does, then the reason follows as the person's next message. */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const RUNTIME = 'agent-a' as unknown as RuntimeId
const KEY = sessionKey(RUNTIME, 'session-1')
const info = { id: RUNTIME, name: 'Agent A', capabilities: {}, presentation: { name: 'Agent A' } } as unknown as RuntimeInfo

const command = {
  id: 'ask-1',
  sessionId: 'session-1',
  requestedAt: Date.now(),
  type: 'command',
  command: 'rm -rf build && npm run build',
  cwd: '/tmp',
  actions: [],
  options: [
    { id: 'yes', label: 'Run it', intent: 'approve' },
    { id: 'no', label: "Don't run it", intent: 'deny' },
  ],
} as unknown as Approval

const noDeny = {
  ...command,
  id: 'ask-2',
  options: [
    { id: 'yes', label: 'Run it', intent: 'approve' },
    { id: 'stop', label: 'Stop', intent: 'cancel' },
  ],
} as unknown as Approval

const mount = (asking: Approval, respond: (...args: unknown[]) => Promise<{ ok: boolean }> = async () => ({ ok: true })) => {
  const empty = emptySnapshot()
  const snapshot: AppSnapshot = {
    ...empty,
    status: 'open',
    activeRuntime: RUNTIME,
    runtimes: [info],
    approvals: [{ key: KEY, approval: asking }],
    layout: { ...empty.layout, focused: 'pane-1' as never },
    workbench: { ...empty.workbench, main: { ...empty.workbench.main, focused: 'pane-1' as never }, focus: null },
  }
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    respondToApproval: vi.fn(respond),
    addRecoverableDraft: vi.fn(),
  } as unknown as AppStore & {
    respondToApproval: ReturnType<typeof vi.fn>
    addRecoverableDraft: ReturnType<typeof vi.fn>
  }
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <PaneProvider scope={{ paneId: 'pane-1' as never, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}>
          <Approvals />
        </PaneProvider>
      </StoreProvider>,
    )
  })
  return store
}

const reasonButton = (): HTMLButtonElement | undefined =>
  [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Decline with a reason'))
const field = (): HTMLInputElement | null => container.querySelector<HTMLInputElement>('[data-slot="approval-deny-reason"]')
const reveal = () => act(() => { reasonButton()!.click() })
const type = (value: string) => {
  const input = field()!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const key = async (name: string, target: EventTarget = field()!) => {
  await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) })
}
const DENY = { type: 'option', optionId: 'no' }

it('offers the action only where the approval has a deny option', () => {
  mount(command)
  expect(reasonButton()).toBeDefined()
  expect(reasonButton()?.getAttribute('title')).toBeTruthy()
  act(() => root.unmount())
  root = createRoot(container)
  mount(noDeny)
  expect(reasonButton()).toBeUndefined()
})

it.each([
  ['command', command, 'rm -rf build && npm run build'],
  ['file change', { ...command, type: 'fileChange', changes: [], reason: 'Write the report' }, 'Write the report'],
  ['permission', { ...command, type: 'permission', summary: 'Run the build', reason: 'Check the generated report' }, 'Check the generated report'],
] as const)('places the focused reason after the %s request and just above its buttons', (_kind, approval, detail) => {
  mount(approval as Approval)
  reveal()

  const input = field()!
  const evidence = container.querySelector('[data-part="decision-evidence"]')!
  const actions = container.querySelector('[data-part="decision-actions"]')!
  const bodyText = [...evidence.querySelectorAll('p, pre')].find(node => node.textContent === detail)!
  expect(evidence.textContent).toContain(detail)
  expect(bodyText.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(evidence.contains(input)).toBe(false)
  expect(input.nextElementSibling).toBe(actions)
  expect(document.activeElement).toBe(input)
})

it('sends the reason with the deny in one request', async () => {
  let resolve!: (value: { ok: boolean }) => void
  const store = mount(command, () => new Promise(done => { resolve = done }))
  reveal()
  type('  run only npm run build  ')
  await key('Enter')
  expect(store.respondToApproval).toHaveBeenCalledTimes(1)
  await act(async () => { resolve({ ok: true }) })
  expect(store.respondToApproval).toHaveBeenCalledExactlyOnceWith(KEY, 'ask-1', DENY, 'run only npm run build')
})

it('the deny button sends the words in the open field, as Enter does, and an empty field stays a plain deny', async () => {
  const deny = () => [...container.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === 'Decline')!
  const store = mount(command)
  reveal()
  type('use the port that is already open')
  await act(async () => { deny().click() })
  expect(store.respondToApproval).toHaveBeenCalledTimes(1)
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'ask-1', DENY, 'use the port that is already open')

  act(() => root.unmount())
  root = createRoot(container)
  const plain = mount(command)
  reveal()
  await act(async () => { deny().click() })
  expect(plain.respondToApproval).toHaveBeenCalledTimes(1)
})

it.each([['isComposing', { isComposing: true }], ['key code 229', { keyCode: 229 }]] as const)('sends no reason with a key of an input method (%s)', async (_what, how) => {
  const store = mount(command)
  reveal()
  type('かわりに')
  for (const name of ['Enter', 'Escape']) {
    await act(async () => { field()!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...how })) })
  }
  expect(store.respondToApproval).not.toHaveBeenCalled()
  expect(field()?.value).toBe('かわりに')
  await key('Enter')
  expect(store.respondToApproval).toHaveBeenCalledExactlyOnceWith(KEY, 'ask-1', DENY, 'かわりに')
})

it('an empty field and Enter is plain Deny, with no message', async () => {
  const store = mount(command)
  reveal()
  await key('Enter')
  expect(store.respondToApproval).toHaveBeenCalledTimes(1)
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'ask-1', DENY)
})

it('Escape in the field returns to the buttons and answers nothing', async () => {
  const store = mount(command)
  reveal()
  type('because')
  await key('Escape')
  expect(field()).toBeNull()
  expect(reasonButton()).toBeDefined()
  expect(store.respondToApproval).not.toHaveBeenCalled()
})

it('number keys typed in the field are text, not option shortcuts', async () => {
  const store = mount(command)
  reveal()
  type('1')
  await key('1')
  await key('2')
  expect(store.respondToApproval).not.toHaveBeenCalled()
  expect(field()?.value).toBe('1')
})

it('sends no reason when the deny did not go through', async () => {
  const store = mount(command, async () => ({ ok: false }))
  reveal()
  type('no thanks')
  await key('Enter')
  expect(store.respondToApproval).toHaveBeenCalledTimes(1)
})

it('sends no reason when the approval is already gone', async () => {
  const store = mount(command)
  reveal()
  type('no thanks')
  ;;(store.getSnapshot() as unknown as { approvals: unknown[] }).approvals.length = 0
  await key('Enter')
  expect(store.respondToApproval).not.toHaveBeenCalled()
})

it('keeps the reason for the person when it could not be queued', async () => {
  const store = mount(command)
  store.respondToApproval.mockResolvedValueOnce({ ok: true, unsentReason: true })
  reveal()
  type('use the cache')
  await key('Enter')
  expect(store.addRecoverableDraft).toHaveBeenCalledWith(KEY, expect.objectContaining({ text: 'I declined that: use the cache' }))
})

it('sends the reason once when Enter arrives twice', async () => {
  const store = mount(command)
  reveal()
  type('once')
  const input = field()!
  await act(async () => {
    for (let press = 0; press < 2; press++) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(store.respondToApproval).toHaveBeenCalledTimes(1)
})

it('lets a failed deny be tried again with its reason', async () => {
  const store = mount(command, async () => ({ ok: false }))
  reveal()
  type('first try')
  await key('Enter')
  expect(field()?.value).toBe('first try')
  store.respondToApproval.mockResolvedValueOnce({ ok: true })
  type('second try')
  await key('Enter')
  expect(store.respondToApproval).toHaveBeenCalledTimes(2)
  expect(store.respondToApproval).toHaveBeenLastCalledWith(KEY, 'ask-1', DENY, 'second try')
})

it('answers nothing on Escape when the reason field is not open', async () => {
  const store = mount(command)
  await settled()
  await key('Escape', window)
  expect(store.respondToApproval).not.toHaveBeenCalled()
})

it('brings the reason back with a request that left the screen and returned, and leaves a newer one blank', async () => {
  const store = new AppStore('ws://localhost:0/')
  const info = { id: RUNTIME, name: 'Agent A', capabilities: {}, presentation: { name: 'Agent A' } } as unknown as RuntimeInfo
  let held = { ...store.getSnapshot(), status: 'open', activeRuntime: RUNTIME, runtimes: [info], approvals: [{ key: KEY, approval: command }] } as unknown as AppSnapshot
  const listeners = new Set<() => void>()
  const show = (approvals: readonly unknown[]) => act(() => { held = { ...held, approvals } as unknown as AppSnapshot; listeners.forEach(one => one()) })
  store.getSnapshot = () => held
  store.subscribe = (one: () => void) => { listeners.add(one); return () => { listeners.delete(one) } }
  let refuse: () => void = () => {}
  const entry = held.approvals[0]!
  const respond = vi.spyOn(store, 'respondToApproval').mockImplementation(() => {
    show([])
    return new Promise(resolve => { refuse = () => { show([entry]); resolve({ ok: false, message: 'refused' }) } })
  })
  act(() => { root.render(<StoreProvider store={store}>
    <PaneProvider scope={{ paneId: 'pane-1' as never, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}><Approvals /></PaneProvider>
  </StoreProvider>) })
  reveal()
  type('use the cache instead')
  await key('Enter')
  expect(field()).toBeNull()
  await act(async () => refuse())
  expect(field()?.value).toBe('use the cache instead')
  expect(respond).toHaveBeenCalledExactlyOnceWith(KEY, 'ask-1', DENY, 'use the cache instead')
  show([{ key: KEY, approval: { ...command, id: 'ask-9' } }])
  expect(field()).toBeNull()
  show([entry])
  expect(field()?.value).toBe('use the cache instead')
  // Given up on: it does not come back again.
  await key('Escape')
  show([]); show([entry])
  expect(field()).toBeNull()
})

/* A tile that shows its browser takes the request off the screen, and another request can come first. */
it('keeps a reason half written while its request is off the screen, and with another request in front', async () => {
  const store = new AppStore('ws://localhost:0/')
  const info = { id: RUNTIME, name: 'Agent A', capabilities: {}, presentation: { name: 'Agent A' } } as unknown as RuntimeInfo
  const entry = { key: KEY, approval: command }, other = { key: KEY, approval: { ...command, id: 'ask-9' } as Approval }
  let held = { ...store.getSnapshot(), status: 'open', activeRuntime: RUNTIME, runtimes: [info], approvals: [entry] } as unknown as AppSnapshot
  const listeners = new Set<() => void>()
  const show = (approvals: readonly unknown[]) => act(() => { held = { ...held, approvals } as unknown as AppSnapshot; listeners.forEach(one => one()) })
  store.getSnapshot = () => held
  store.subscribe = (one: () => void) => { listeners.add(one); return () => { listeners.delete(one) } }
  const respond = vi.spyOn(store, 'respondToApproval').mockResolvedValue({ ok: true })
  const draw = (shown: boolean) => act(() => { root.render(<StoreProvider store={store}>
    <PaneProvider scope={{ paneId: 'pane-1' as never, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}>{shown && <Approvals />}</PaneProvider>
  </StoreProvider>) })
  draw(true)
  reveal()
  type('use the ca')
  draw(false)
  draw(true)
  expect(field()?.value).toBe('use the ca')
  type('use the cache')
  show([other, entry])
  expect(field()).toBeNull()
  show([entry])
  expect(field()?.value).toBe('use the cache')
  expect(respond).not.toHaveBeenCalled()
  await key('Enter')
  expect(respond).toHaveBeenCalledExactlyOnceWith(KEY, 'ask-1', DENY, 'use the cache')
})

const promises = {
  ...command,
  id: 'ask-3',
  options: [
    { id: 'yes', label: 'Yes, proceed', intent: 'approve' },
    { id: 'never', label: "No, and don't ask again", intent: 'deny' },
    { id: 'no', label: 'No, and tell the agent what to do differently', intent: 'deny', wantsReason: true },
  ],
} as unknown as Approval
const choice = (label: string): HTMLButtonElement =>
  [...container.querySelectorAll('button')].find(button => button.textContent?.includes(label))!

it('asks for the words a refusal promises to take, and sends them with it', async () => {
  const store = mount(promises)
  // One way to say why, not two.
  expect(reasonButton()).toBeUndefined()
  act(() => choice('tell the agent').click())
  expect(store.respondToApproval).not.toHaveBeenCalled()
  expect(field()?.placeholder).toBe('What should it do instead?')
  type('run only the unit tests')
  await act(async () => choice('tell the agent').click())
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'ask-3', DENY, 'run only the unit tests')
})

it('leaves the other refusals as they are, and takes the promised one without words', async () => {
  const store = mount(promises)
  await act(async () => choice("don't ask again").click())
  expect(store.respondToApproval).toHaveBeenLastCalledWith(KEY, 'ask-3', { type: 'option', optionId: 'never' })
  expect(field()).toBeNull()
  act(() => choice('tell the agent').click())
  await key('Enter')
  expect(store.respondToApproval).toHaveBeenLastCalledWith(KEY, 'ask-3', DENY)
})

it('keeps the plain answers at the ends of a shared footer and gives the open reason priority over Allow', () => {
  mount(command)
  const plainNo = container.querySelector('button[aria-label="Decline"]')
  const yes = container.querySelector('button[aria-label="Run it"]')
  expect.soft(plainNo?.parentElement).toBe(yes?.parentElement)
  expect.soft(plainNo?.parentElement?.firstElementChild).toBe(plainNo)
  expect.soft(yes?.parentElement?.lastElementChild).toBe(yes)
  expect.soft(yes?.parentElement?.getAttribute('data-layout')).toBe('fixed-answers')
  reveal()
  expect(yes?.getAttribute('data-variant')).toBe('secondary')
})
