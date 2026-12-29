import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { sessionKey, type Approval, type RuntimeId, type RuntimeInfo } from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import type { PaneView } from '../state/layout'
import { settled } from '../test/press-layout'
import { Approvals } from './Approvals'

/**
 * The approval dialog's keys, the numbers on its buttons and its title.
 *
 * #2382: with a side panel (Changes) holding the workbench's focus, the
 * conversation's centred dialog had no keyboard at all. A side panel is a tool
 * beside the conversation, not another agent asking, so it must not take the
 * dialog's keys; a docked conversation still keeps them to itself.
 * #2388: the numbers follow the order the buttons are drawn in.
 * #2383: a plan to approve is titled as one, not as a grant of access.
 */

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
const SESSION = 'session-1'
const KEY = sessionKey(RUNTIME, SESSION)
const info = { id: RUNTIME, name: 'Agent A', capabilities: {}, presentation: { name: 'Agent A' } } as unknown as RuntimeInfo

const command = {
  id: 'ask-1',
  sessionId: SESSION,
  requestedAt: Date.now(),
  type: 'command',
  command: 'rm -rf dist',
  cwd: '/tmp',
  actions: [],
  options: [
    { id: 'yes', label: 'Run it', intent: 'approve' },
    { id: 'no', label: "Don't run it", intent: 'deny' },
  ],
} as unknown as Approval

/** The plan approval from the sitting in #2388, in the agent's own order. */
const plan = {
  id: 'plan-1',
  sessionId: SESSION,
  requestedAt: Date.now(),
  type: 'permission',
  summary: 'Approve Plan',
  asks: 'plan',
  options: [
    { id: 'default', label: 'Yes, manually approve edits', intent: 'approve' },
    { id: 'clear', label: 'Yes, clear context and use auto mode', intent: 'approveAlways' },
    { id: 'auto', label: 'Yes, and use auto mode', intent: 'approveAlways' },
    { id: 'bypass', label: 'Yes, and bypass permissions', intent: 'approveAlways' },
    { id: 'plan', label: 'No, keep planning', intent: 'deny' },
  ],
} as unknown as Approval

/**
 * The card in `pane-1`, the main area's focused pane, with a docked view of
 * the given kind holding the workbench's focus (or none).
 */
const mount = (asking: Approval, docked: PaneView | null) => {
  const empty = emptySnapshot()
  const view = docked ? { id: 'view-docked', view: docked } : null
  const snapshot: AppSnapshot = {
    ...empty,
    status: 'open',
    activeRuntime: RUNTIME,
    runtimes: [info],
    approvals: [{ key: KEY, approval: asking }],
    layout: { ...empty.layout, focused: 'pane-1' as never },
    workbench: {
      ...empty.workbench,
      main: { ...empty.workbench.main, focused: 'pane-1' as never },
      right: view ? { ...empty.workbench.right, root: { kind: 'stack', id: 'stack-1', views: [view], active: view.id } } : empty.workbench.right,
      focus: view ? view.id as never : null,
    },
  }
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    respondToApproval: vi.fn(async () => undefined),
  } as unknown as AppStore & { respondToApproval: ReturnType<typeof vi.fn> }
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

const card = (): HTMLElement | null => container.querySelector<HTMLElement>('[role="dialog"][tabindex="-1"]')
const press = (key: string, target: EventTarget = window) =>
  act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })

it('answers its keys and takes the focus while a side panel holds the focus (#2382)', async () => {
  const store = mount(command, { kind: 'changes' })
  await settled()
  expect(document.activeElement).toBe(card())
  press('2')
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'ask-1', { type: 'option', optionId: 'yes' })
})

it('answers Escape while a side panel holds the focus (#2382)', async () => {
  const store = mount(command, { kind: 'changes' })
  await settled()
  press('Escape')
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'ask-1', { type: 'option', optionId: 'no' })
})

it('leaves its keys alone while a docked conversation holds the focus, so two agents never share one key', async () => {
  const store = mount(command, { kind: 'conversation', session: sessionKey(RUNTIME, 'session-2') })
  await settled()
  press('1')
  press('Escape')
  expect(store.respondToApproval).not.toHaveBeenCalled()
})

it('answers a key pressed inside the dialog itself, whatever pane has the focus (#2382)', async () => {
  const store = mount(command, { kind: 'conversation', session: sessionKey(RUNTIME, 'session-2') })
  await settled()
  press('1', card()!)
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'ask-1', { type: 'option', optionId: 'no' })
})

it('numbers the answers for this once in the order they are drawn, and none that lasts (#2388)', async () => {
  const store = mount(plan, null)
  const buttons = [...card()!.querySelectorAll('button')]
  const numbered = buttons.filter(button => button.querySelector('[data-slot="keycap"]'))
  expect(numbered.map(button => button.querySelector('[data-slot="keycap"]')?.textContent)).toEqual(['1', '2'])
  expect(numbered[0]).toBe(buttons[0])
  expect(numbered[0]?.textContent).toContain('No, keep planning')
  expect(numbered[1]).toBe(buttons.at(-1))
  expect(numbered[1]?.textContent).toContain('Yes, manually approve edits')
  await settled()
  press('1')
  expect(store.respondToApproval).toHaveBeenLastCalledWith(KEY, 'plan-1', { type: 'option', optionId: 'plan' })
  press('2')
  expect(store.respondToApproval).toHaveBeenLastCalledWith(KEY, 'plan-1', { type: 'option', optionId: 'default' })
})

it('titles a plan to approve as one, not as a grant of access (#2383)', () => {
  mount(plan, null)
  expect(card()?.textContent).toContain('Approve this plan?')
  expect(card()?.textContent).not.toContain('Grant additional access?')
})
