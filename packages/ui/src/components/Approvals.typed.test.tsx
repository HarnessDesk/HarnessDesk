import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { sessionKey, type Approval, type RuntimeId, type RuntimeInfo, type Session } from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { fire, installLayout, removeLayout, stood, wait } from '../test/press-layout'
import { Approvals } from './Approvals'
import { Composer } from './Composer'
import { LeadDecision } from './LeadDecision'

/*
 * A request comes up by itself, and a person is often writing when it does.
 * What they write is never its answer, and none of it is lost: it goes where
 * they were writing.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const RUNTIME = 'agent-a' as unknown as RuntimeId
const KEY = sessionKey(RUNTIME, 's1')
const info = { id: RUNTIME, name: 'Agent A', capabilities: {}, presentation: { name: 'Agent A' } } as unknown as RuntimeInfo
const session = { id: 's1', runtime: RUNTIME, cwd: '/w', status: { type: 'active' }, createdAt: 0, updatedAt: 0, turns: [{ id: 't1', items: [], status: 'inProgress' }], itemsLoaded: true } as unknown as Session

const OPTIONS = [
  { id: 'yes', label: 'Yes', intent: 'approve' },
  { id: 'always', label: 'Yes, allow all edits during this session', intent: 'approveAlways' },
  { id: 'no', label: 'No', intent: 'deny' },
]
const base = (id: string) => ({ id, sessionId: 's1', requestedAt: 0 })
const command = (id = 'a') => ({ ...base(id), type: 'command', command: `echo ${id}`, cwd: '/w', actions: [], options: OPTIONS }) as unknown as Approval
const KINDS = {
  command: command(),
  fileChange: { ...base('a'), type: 'fileChange', changes: [], options: OPTIONS },
  permission: { ...base('a'), type: 'permission', summary: 'Edit src/main.ts', options: OPTIONS },
  userInput: { ...base('a'), type: 'userInput', questions: [{ id: 'q', question: 'Where?', options: [{ id: 'x', label: 'Here' }, { id: 'y', label: 'There' }], text: true }] },
  elicitation: { ...base('a'), type: 'elicitation', message: 'Continue?', schema: {} },
} as unknown as Record<string, Approval>

let container: HTMLDivElement
let root: Root
const respond = vi.fn(async (..._args: unknown[]) => ({ ok: true }))
const queue = vi.fn(async (..._args: unknown[]) => true)

beforeEach(() => {
  installLayout()
  sessionStorage.clear()
  respond.mockClear()
  queue.mockClear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  sessionStorage.clear()
  removeLayout()
})

const stores = new WeakMap<Root, AppStore>()
let snapshot: AppSnapshot
const listeners = new Set<() => void>()
const asked = (approvals: readonly Approval[]): AppSnapshot => {
  const empty = emptySnapshot()
  return {
    ...empty, status: 'open', activeRuntime: RUNTIME, runtimes: [info],
    health: { state: 'ready' } as AppSnapshot['health'],
    workspace: { path: '/w', name: 'w' } as AppSnapshot['workspace'],
    sessions: new Map([[KEY, session]]), activeSessionKey: KEY,
    approvals: approvals.map(approval => ({ key: KEY, approval })),
    layout: { ...empty.layout, focused: 'pane-1' as never },
    workbench: { ...empty.workbench, main: { ...empty.workbench.main, focused: 'pane-1' as never }, focus: null },
  }
}
/** The real composer beside the real card, one conversation, one pane. */
const show = (approvals: readonly Approval[], placement: 'overlay' | 'docked' = 'overlay'): void => {
  snapshot = asked(approvals)
  let store = stores.get(root)
  if (store) { act(() => listeners.forEach(tell => tell())); return }
  store = {
    reachFor: () => {}, refreshWorkspaceGit: async () => {}, transport: { request: vi.fn() },
    subscribe: (tell: () => void) => { listeners.add(tell); return () => listeners.delete(tell) },
    getSnapshot: () => snapshot, respondToApproval: respond, queue, interrupt: vi.fn(async () => true), send: vi.fn(), steer: vi.fn(),
  } as unknown as AppStore
  stores.set(root, store)
  act(() => root.render(
    <StoreProvider store={store!}>
      <PaneProvider scope={{ paneId: 'pane-1' as never, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}>
        <Composer onChooseProject={() => {}} />
        <Approvals placement={placement} />
      </PaneProvider>
    </StoreProvider>,
  ))
}

const composer = (): HTMLTextAreaElement => container.querySelector<HTMLTextAreaElement>('[data-slot="composer-text"], textarea')!
const card = (): HTMLElement => container.querySelector<HTMLElement>('[role="dialog"][tabindex="-1"], [data-slot="approval-card"]')!

/** One key, as a browser handles it: what it types goes to whatever has the focus once the page has heard it. */
const key = (name: string, extra: KeyboardEventInit = {}): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...extra })
  act(() => { (document.activeElement ?? document.body).dispatchEvent(event) })
  const field = document.activeElement
  if (!event.defaultPrevented && name.length === 1 && !extra.metaKey && !extra.ctrlKey && (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement)) {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!
    act(() => { set.call(field, `${field.value}${name}`); field.dispatchEvent(new Event('input', { bubbles: true })) })
  }
  return event
}
/** Fluent typing; a new line is Enter. */
const type = (text: string, gap = 60): void => {
  for (const one of text) { key(one === '\n' ? 'Enter' : one); wait(gap) }
}
const queued = (): string[] => queue.mock.calls.map(([input]) => (input as { text: string }[])[0]!.text)

it('keeps three messages typed as a request comes up, and answers it with none of them', () => {
  show([])
  act(() => composer().focus())
  // It opens just before the first letter: nothing has been typed yet.
  show([KINDS['permission']!])
  type('Also add a README line about the walls.\nAnd bump the version to 0.2.0.\nName the test file snake2.walls3.test1.js.\n', 12)
  expect(respond).not.toHaveBeenCalled()
  expect(queued()).toEqual(['Also add a README line about the walls.', 'And bump the version to 0.2.0.', 'Name the test file snake2.walls3.test1.js.'])
})

it.each(Object.keys(KINDS).flatMap(kind => [[kind, 'overlay'], [kind, 'docked']] as const))('takes nothing of a sentence for a %s card (%s)', (kind, placement) => {
  show([], placement)
  act(() => composer().focus())
  type('use ')
  show([KINDS[kind]!], placement)
  type('1 or 2 of the 3')
  expect(composer().value).toBe('use 1 or 2 of the 3')
  expect(respond).not.toHaveBeenCalled()
})

it('takes a digit that begins the sentence as the sentence, on a card that has only just come up', () => {
  show([])
  act(() => composer().focus())
  show([command()])
  type('2 more tests')
  expect(respond).not.toHaveBeenCalled()
  expect(composer().value).toBe('2 more tests')
})

it('gives the words back however long the card has stood there', () => {
  show([])
  act(() => composer().focus())
  show([command()])
  wait(5_000)
  expect(document.activeElement).toBe(card())
  type('run 2 of them')
  expect(respond).not.toHaveBeenCalled()
  expect(composer().value).toBe('run 2 of them')
})

it('asks for the keyboard once the sentence has paused, and answers then', () => {
  show([])
  act(() => composer().focus())
  type('go on')
  show([command()])
  // Unfinished words hold it longer than an empty box does.
  wait(1_500)
  expect(document.activeElement).toBe(composer())
  wait(2_000)
  expect(document.activeElement).toBe(card())
  stood()
  key('1')
  expect(respond).toHaveBeenCalledExactlyOnceWith(KEY, 'a', { type: 'option', optionId: 'no' })
  expect(composer().value).toBe('go on')
})

it('takes no digit until the card has stood there for a moment', () => {
  show([command()])
  for (let at = 0; at < 5; at += 1) { key('1'); wait(100) }
  expect(respond).not.toHaveBeenCalled()
  wait(1_200)
  key('1')
  expect(respond).toHaveBeenCalledOnce()
})

it('gives the next card a moment of its own, and takes no key held down since the one before', () => {
  show([command('a'), command('b')])
  wait(1_200)
  key('1')
  expect(respond).toHaveBeenLastCalledWith(KEY, 'a', expect.anything())
  show([command('b')])
  key('1', { repeat: true })
  key('1')
  expect(respond).toHaveBeenCalledTimes(1)
  wait(1_200)
  key('1', { repeat: true })
  expect(respond).toHaveBeenCalledTimes(1)
  key('1')
  expect(respond).toHaveBeenLastCalledWith(KEY, 'b', expect.anything())
})

it('goes on with the sentence through one card after another', () => {
  show([])
  act(() => composer().focus())
  show([command('a')])
  type('first 1 ')
  show([command('b')])
  type('then 2 ')
  show([])
  type('and 3 ')
  show([command('c')])
  type('at 1')
  expect(respond).not.toHaveBeenCalled()
  expect(composer().value).toBe('first 1 then 2 and 3 at 1')
})

it.each(['overlay', 'docked'] as const)('has no digit for an answer that lasts (%s)', placement => {
  show([command()], placement)
  act(() => card().focus())
  wait(1_200)
  const always = [...card().querySelectorAll('button')].find(one => one.textContent?.includes('allow all edits'))!
  expect(always.querySelector('[data-slot="keycap"]')).toBeNull()
  for (const digit of ['3', '4', '5', '0']) { key(digit); wait(1_200) }
  expect(respond).not.toHaveBeenCalled()
})

it('leaves the keyboard with an input method that is still composing, whose digits pick a candidate', () => {
  show([])
  act(() => composer().focus())
  key('n', { isComposing: true })
  act(() => { composer().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
  show([command()])
  wait(8_000)
  expect(document.activeElement).toBe(composer())
  key('2', { isComposing: true })
  act(() => { composer().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })) })
  wait(200)
  expect(document.activeElement).toBe(composer())
  expect(respond).not.toHaveBeenCalled()
})

it('never answers with a key the input method has', () => {
  show([command()])
  wait(1_200)
  key('1', { isComposing: true })
  key('1', { keyCode: 229 } as KeyboardEventInit)
  expect(respond).not.toHaveBeenCalled()
})

it('takes the words from a docked card a person clicked on', () => {
  show([command()], 'docked')
  act(() => composer().focus())
  wait(1_200)
  act(() => card().focus())
  wait(1_200)
  type('see step 2')
  expect(respond).not.toHaveBeenCalled()
  expect(composer().value).toBe('see step 2')
})

it('takes a digit at once after a deliberate press on the card', () => {
  show([])
  act(() => composer().focus())
  type('half a sen')
  show([command()])
  stood()
  fire(card(), 'pointerdown')
  act(() => card().focus())
  key('1')
  expect(respond).toHaveBeenCalledOnce()
})

it('answers with no Enter or space that comes with the card, or is held down', () => {
  show([command('a')], 'docked')
  const yes = [...card().querySelectorAll('button')].find(one => one.getAttribute('aria-label') === 'Yes')!
  act(() => yes.focus())
  expect(key('Enter').defaultPrevented).toBe(true)
  expect(key(' ').defaultPrevented).toBe(true)
  wait(1_200)
  expect(key('Enter', { repeat: true }).defaultPrevented).toBe(true)
  expect(key('Enter').defaultPrevented).toBe(false)
  expect(key(' ').defaultPrevented).toBe(false)
  // The next request stands in the same place, with the same button under the focus.
  show([command('b')], 'docked')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Yes')
  expect(key('Enter').defaultPrevented).toBe(true)
})

it('takes no keyboard back from another field a person has gone to when the request goes', () => {
  const Other = () => { const [text, set] = useState(''); return <input aria-label="Filter" value={text} onChange={event => set(event.target.value)} /> }
  const box = document.createElement('div')
  document.body.appendChild(box)
  const other = createRoot(box)
  act(() => other.render(<Other />))
  show([])
  act(() => composer().focus())
  show([command()])
  wait(1_200)
  const filter = box.querySelector('input')!
  act(() => filter.focus())
  type('ma')
  show([])
  type('in')
  expect(filter.value).toBe('main')
  expect(composer().value).toBe('')
  act(() => other.unmount())
})

it('gives words typed over Dex’s question back to the message', () => {
  const approve = vi.fn(), decline = vi.fn()
  act(() => root.render(<><textarea aria-label="Message" /><LeadDecision id="plan" title="Review plan" pending={false} onApprove={approve} onDecline={decline} /></>))
  const message = container.querySelector('textarea')!
  act(() => message.focus())
  wait(1_200)
  act(() => card().focus())
  wait(1_200)
  type('try 2 and 1')
  expect(message.value).toBe('try 2 and 1')
  expect(approve).not.toHaveBeenCalled()
  expect(decline).not.toHaveBeenCalled()
})

it('answers a press with no place on the screen at once, as a screen reader makes one', () => {
  show([command()])
  fire([...card().querySelectorAll('button')].find(one => one.getAttribute('aria-label') === 'Yes')!, 'click', 0)
  expect(respond).toHaveBeenCalledOnce()

})

const interrupt = () => (stores.get(root) as unknown as { interrupt: ReturnType<typeof vi.fn> }).interrupt

it.each(Object.keys(KINDS).flatMap(kind => [[kind, 'overlay'], [kind, 'docked']] as const))('answers nothing on Escape and leaves the turn running, for a %s card (%s)', (kind, placement) => {
  show([KINDS[kind]!], placement)
  wait(1_200)
  act(() => card().focus())
  wait(1_200)
  for (let at = 0; at < 3; at += 1) { key('Escape'); wait(700) }
  // From the message box as well, where Escape is Stop while nothing waits for an answer.
  act(() => composer().focus())
  type('wait')
  for (let at = 0; at < 3; at += 1) { act(() => composer().focus()); key('Escape'); wait(700) }
  expect(respond).not.toHaveBeenCalled()
  expect(interrupt()).not.toHaveBeenCalled()
  expect(composer().value).toBe('wait')
  expect(card()).not.toBeNull()
})

it('never ends the turn with Escape on a card whose only other answer ends it', () => {
  show([{ ...command(), options: [{ id: 'yes', label: 'Allow', intent: 'approve' }, { id: 'end', label: 'Cancel turn', intent: 'cancel' }] } as unknown as Approval])
  wait(1_200)
  key('Escape')
  expect(respond).not.toHaveBeenCalled()
  expect(interrupt()).not.toHaveBeenCalled()
})

it('stops the turn from the message box again once the request is answered', () => {
  show([command()])
  wait(1_200)
  show([])
  act(() => composer().focus())
  key('Escape')
  expect(interrupt()).toHaveBeenCalledOnce()
})

it('answers nothing with Escape on Dex’s question', () => {
  const approve = vi.fn(), decline = vi.fn()
  act(() => root.render(<LeadDecision id="plan" title="Review plan" pending={false} onApprove={approve} onDecline={decline} />))
  act(() => card().focus())
  wait(1_200)
  key('Escape')
  expect(approve).not.toHaveBeenCalled()
  expect(decline).not.toHaveBeenCalled()
})
