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
 * The approval card's keys, the numbers on its buttons and its title.
 *
 * #2382: with a side panel (Changes) holding the workbench's focus, the
 * conversation's request had no keyboard at all. A side panel is a tool
 * beside the conversation, not another agent asking, so it must not take the
 * card's keys; a docked conversation still keeps them to itself.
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

const card = (): HTMLElement | null => container.querySelector<HTMLElement>('[data-slot="approval-card"]')
const press = (key: string, target: EventTarget = window) =>
  act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })

it('answers its keys and takes the focus while a side panel holds the focus (#2382)', async () => {
  const store = mount(command, { kind: 'changes' })
  await settled()
  expect(document.activeElement).toBe(card())
  press('2')
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'ask-1', { type: 'option', optionId: 'yes' })
})

it('leaves its keys alone while a docked conversation holds the focus, so two agents never share one key', async () => {
  const store = mount(command, { kind: 'conversation', session: sessionKey(RUNTIME, 'session-2') })
  await settled()
  press('1')
  press('Escape')
  expect(store.respondToApproval).not.toHaveBeenCalled()
})

it('answers a key pressed inside the card itself, whatever pane has the focus (#2382)', async () => {
  const store = mount(command, { kind: 'conversation', session: sessionKey(RUNTIME, 'session-2') })
  await settled()
  press('1', card()!)
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'ask-1', { type: 'option', optionId: 'no' })
})

/* Review of a request longer than its pane says so until all that must be seen was (`approval-room.ts`). */
it('takes no yes by key while part of what is asked was not in view yet, and takes a no', async () => {
  const store = mount(command, null)
  await settled()
  card()!.toggleAttribute('data-unseen', true)
  press('2')
  await settled(500)
  expect(store.respondToApproval).not.toHaveBeenCalled()
  card()!.toggleAttribute('data-unseen', false)
  await settled(700)
  press('2')
  expect(store.respondToApproval).toHaveBeenCalledExactlyOnceWith(KEY, 'ask-1', { type: 'option', optionId: 'yes' })
  store.respondToApproval.mockClear()
  await settled()
  card()!.toggleAttribute('data-unseen', true)
  press('1')
  expect(store.respondToApproval).toHaveBeenCalledExactlyOnceWith(KEY, 'ask-1', { type: 'option', optionId: 'no' })
})

/* A yes that goes on answers what comes after it as well: it is a deliberate press. */
it.each(['turn', 'conversation', 'project'] as const)('gives a yes that lasts for the %s no key, no fill and its own words', async (lasts) => {
  const store = mount({ ...plan, asks: undefined, gateway: true, summary: 'Allow computer use of Notes?',
    options: [{ id: 'allow', label: 'Allow', intent: 'approve', lasts }, { id: 'no', label: 'Deny', intent: 'deny' }] } as unknown as Approval, null)
  await settled()
  press('2')
  await settled(500)
  expect(store.respondToApproval).not.toHaveBeenCalled()
  const answers = [...card()!.querySelectorAll<HTMLButtonElement>('[data-part="decision-actions"] button')]
  expect(answers.map(button => button.getAttribute('aria-label'))).toEqual(['Decline', 'Decline with a reason…', 'Allow'])
  expect(answers.map(button => button.dataset['variant'])).toEqual(['secondary', 'secondary', 'secondary'])
  expect([...card()!.querySelectorAll('[data-slot="keycap"]')].map(cap => cap.textContent)).toEqual(['1'])
})

/** What a card of each kind asks, with the agent's own words and in an order of its own. */
const asks = {
  'a command': { ...command, options: [
    { id: 'yes', label: 'Allow', intent: 'approve' }, { id: 'always', label: 'Allow for this session', intent: 'approveAlways' }, { id: 'no', label: 'Deny', intent: 'deny' },
  ] },
  'a command with no lasting answer': { ...command, options: [{ id: 'yes', label: 'Yes', intent: 'approve' }, { id: 'no', label: 'No', intent: 'deny' }] },
  'a command whose turn can be ended': { ...command, options: [
    { id: 'end', label: 'Cancel turn', intent: 'cancel' }, { id: 'no', label: 'Deny', intent: 'deny' }, { id: 'yes', label: 'Allow', intent: 'approve' },
  ] },
  'a push': { ...command, options: [
    { id: 'yes', label: 'Push through HarnessDesk', intent: 'approve' }, { id: 'own', label: 'Let it use its own git', intent: 'alternative' }, { id: 'no', label: "Don't push", intent: 'deny' },
  ] },
  'a refusal that asks for words': { ...command, options: [
    { id: 'never', label: 'No, never', intent: 'deny', once: false }, { id: 'no', label: 'No', intent: 'deny' },
    { id: 'words', label: 'No, and tell it what to do', intent: 'deny', wantsReason: true }, { id: 'yes', label: 'Yes, proceed', intent: 'approve' },
  ] },
} as unknown as Record<string, Approval>

it.each(Object.keys(asks))('one key has one meaning on every card: 1 is the plain no and 2 is yes, this once (%s)', async (name) => {
  const store = mount(asks[name]!, null)
  const numbered = [...card()!.querySelectorAll('button')].filter(button => button.querySelector('[data-slot="keycap"]'))
  expect(numbered.map(button => button.querySelector('[data-slot="keycap"]')?.textContent)).toEqual(['1', '2'])
  await settled()
  for (const digit of ['3', '4', '5']) press(digit)
  expect(store.respondToApproval).not.toHaveBeenCalled()
  await settled()
  press('1')
  expect(store.respondToApproval).toHaveBeenLastCalledWith(KEY, 'ask-1', { type: 'option', optionId: 'no' })
  // A digit right after an answer is not a second one.
  press('2')
  expect(store.respondToApproval).toHaveBeenCalledOnce()
  await settled()
  press('2')
  expect(store.respondToApproval).toHaveBeenLastCalledWith(KEY, 'ask-1', { type: 'option', optionId: 'yes' })
})

it('keeps yes on 2 where there is no plain no, and gives no key to the one that ends the turn', async () => {
  const store = mount({ ...command, options: [{ id: 'yes', label: 'Allow', intent: 'approve' }, { id: 'end', label: 'Cancel turn', intent: 'cancel' }] } as unknown as Approval, null)
  await settled()
  press('1')
  expect(store.respondToApproval).not.toHaveBeenCalled()
  await settled()
  press('2')
  expect(store.respondToApproval).toHaveBeenCalledExactlyOnceWith(KEY, 'ask-1', { type: 'option', optionId: 'yes' })
})

it.each([
  { type: 'userInput', questions: [{ id: 'q', question: 'Where?', options: [{ id: 'x', label: 'Here' }] }] },
  { type: 'elicitation', message: 'Continue?', schema: {} },
])('has no number on a card that is not a yes or no ($type)', async (asked) => {
  const store = mount({ id: 'ask-1', sessionId: SESSION, requestedAt: 0, ...asked } as unknown as Approval, null)
  expect(card()!.querySelector('[data-slot="keycap"]')).toBeNull()
  await settled()
  for (const digit of ['1', '2']) { press(digit); await settled() }
  expect(store.respondToApproval).not.toHaveBeenCalled()
})

it('titles a plan to approve as one, not as a grant of access (#2383)', () => {
  mount(plan, null)
  expect(card()?.textContent).toContain('Approve this plan?')
  expect(card()?.textContent).not.toContain('Grant additional access?')
})

it('takes an explicit desk answer for a missing command and leaves 2 unused', async () => {
  const store = mount({ ...command, command: '(unknown command)', unsaid: true } as Approval, null)
  const surface = card()!
  expect.soft(surface.textContent).toContain('The agent did not send the command.')
  await settled()
  press('2', surface)
  expect(store.respondToApproval).not.toHaveBeenCalled()
  const yes = surface.querySelector<HTMLButtonElement>('button[aria-label="Run it"]')
  expect(yes?.dataset.variant).toBe('secondary')
  expect(yes?.querySelector('[data-slot="keycap"]')).toBeNull()
  act(() => yes?.click())
  expect(store.respondToApproval).toHaveBeenCalledExactlyOnceWith(KEY, 'ask-1', { type: 'option', optionId: 'yes' })
})
