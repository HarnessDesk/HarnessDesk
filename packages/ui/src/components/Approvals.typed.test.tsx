import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionKey, type Approval, type RuntimeId, type RuntimeInfo, type Session } from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider } from '../state/context'
import { draftsOf } from '../state/drafts'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { fire, installLayout, removeLayout, stood, wait } from '../test/press-layout'
import { Approvals } from './Approvals'
import { Composer } from './Composer'
import { Button, Dialog, PopoverSurface } from '../design'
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
const show = (approvals: readonly Approval[], placement: 'conversation' | 'docked' = 'conversation', apart = false): void => {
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
        {apart ? <>
          {/* Editor mode: the request stands in main, under the file; the chat and its message box in the right panel. */}
          <main data-pane-id="pane-1"><Approvals placement={placement} /></main>
          <aside><Composer onChooseProject={() => {}} /></aside>
        </> : <>
          <Composer onChooseProject={() => {}} />
          <Approvals placement={placement} />
        </>}
      </PaneProvider>
    </StoreProvider>,
  ))
}

/** The store alone, for a window drawn some other way. */
const bare = (approvals: readonly Approval[]): AppStore => {
  snapshot = asked(approvals)
  return {
    transport: { request: vi.fn() }, subscribe: (tell: () => void) => { listeners.add(tell); return () => listeners.delete(tell) },
    getSnapshot: () => snapshot, respondToApproval: respond,
  } as unknown as AppStore
}

const composer = (): HTMLTextAreaElement => container.querySelector<HTMLTextAreaElement>('[data-slot="composer-text"], textarea')!
const card = (): HTMLElement => container.querySelector<HTMLElement>('[data-slot="approval-card"]')!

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

it.each(Object.keys(KINDS).flatMap(kind => [[kind, 'conversation'], [kind, 'docked']] as const))('takes nothing of a sentence for a %s card (%s)', (kind, placement) => {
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
  show([command()])
  type('go on\n')
  wait(700)
  expect(document.activeElement).toBe(composer())
  wait(500)
  expect(document.activeElement).toBe(card())
  stood()
  key('1')
  wait(500)
  expect(respond).toHaveBeenCalledExactlyOnceWith(KEY, 'a', { type: 'option', optionId: 'no' })
  expect(queued()).toEqual(['go on'])
  expect(composer().value).toBe('')
})

it('takes no digit until the card has stood there for a moment', () => {
  show([command()])
  for (let at = 0; at < 2; at += 1) { key('1'); wait(450) }
  expect(respond).not.toHaveBeenCalled()
  expect(composer().value).toBe('')
  wait(1_200)
  key('1')
  wait(400)
  expect(respond).toHaveBeenCalledOnce()
})

it('gives the next card a moment of its own, and takes no key held down since the one before', () => {
  show([command('a'), command('b')])
  wait(1_200)
  key('1')
  wait(400)
  expect(respond).toHaveBeenLastCalledWith(KEY, 'a', expect.anything())
  show([command('b')])
  key('1', { repeat: true })
  key('1')
  expect(respond).toHaveBeenCalledTimes(1)
  wait(1_200)
  key('1', { repeat: true })
  expect(respond).toHaveBeenCalledTimes(1)
  key('1')
  wait(400)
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

it.each(['conversation', 'docked'] as const)('has no digit for an answer that lasts (%s)', placement => {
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

it('goes on after a key event that names no key, as a field filled in by the browser sends one', () => {
  const failed = vi.fn((event: ErrorEvent) => event.preventDefault())
  window.addEventListener('error', failed)
  show([])
  act(() => composer().focus())
  act(() => { composer().dispatchEvent(new Event('keydown', { bubbles: true, cancelable: true })) })
  window.removeEventListener('error', failed)
  expect(failed).not.toHaveBeenCalled()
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
  const yes = [...card().querySelectorAll('button')].find(one => one.getAttribute('aria-label') === 'Allow once')!
  act(() => yes.focus())
  expect(key('Enter').defaultPrevented).toBe(true)
  expect(key(' ').defaultPrevented).toBe(true)
  wait(1_200)
  expect(key('Enter', { repeat: true }).defaultPrevented).toBe(true)
  expect(key('Enter').defaultPrevented).toBe(false)
  expect(key(' ').defaultPrevented).toBe(false)
  // The next request stands in the same place, with the same button under the focus.
  show([command('b')], 'docked')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Allow once')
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
  fire([...card().querySelectorAll('button')].find(one => one.getAttribute('aria-label') === 'Allow once')!, 'click', 0)
  expect(respond).toHaveBeenCalledOnce()

})

const interrupt = () => (stores.get(root) as unknown as { interrupt: ReturnType<typeof vi.fn> }).interrupt

it.each(Object.keys(KINDS).flatMap(kind => [[kind, 'conversation'], [kind, 'docked']] as const))('answers nothing on Escape and leaves the turn running, for a %s card (%s)', (kind, placement) => {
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

/** The dialog a person has open over the chat, as the app draws one. */
const Naming = () => { const [text, set] = useState(''); return <input aria-label="Branch" value={text} onChange={event => set(event.target.value)} /> }
const over = (tree: Root, open: boolean) => act(() => tree.render(open ? <Dialog title="New branch" description="x" onClose={() => {}} footer={<Button>Create</Button>}><Naming /></Dialog> : null))

it.each(['the field, empty', 'the field, with words', 'the button'] as const)('leaves the keyboard in a dialog that is open over the card, and answers nothing under it (%s)', (where) => {
  const box = document.body.appendChild(document.createElement('div')), other = createRoot(box)
  show([])
  over(other, true)
  wait(500)
  const at = where === 'the button' ? [...document.querySelectorAll('button')].find(one => one.textContent === 'Create')! : document.querySelector<HTMLElement>('input[aria-label="Branch"]')!
  act(() => at.focus())
  if (where === 'the field, with words') type('release-')
  show([command()])
  for (const ms of [500, 2_000, 4_000]) { wait(ms); expect(document.activeElement).toBe(at) }
  key('2')
  wait(500)
  expect(respond).not.toHaveBeenCalled()
  if (at instanceof HTMLInputElement) expect(at.value).toBe(where === 'the field, empty' ? '2' : 'release-2')
  // Closed, the card is what the person sees, and gets the keyboard.
  over(other, false)
  wait(1_500)
  expect(document.activeElement).toBe(card())
  act(() => other.unmount())
})

it.each(['terminal', 'page'] as const)('takes no keyboard from a %s', (kind) => {
  const outer = document.body.appendChild(document.createElement(kind === 'page' ? 'webview' : 'div'))
  let at: HTMLElement = outer
  if (kind === 'terminal') { outer.className = 'xterm'; at = outer.appendChild(document.createElement('textarea')) } else outer.tabIndex = 0
  show([])
  act(() => at.focus())
  show([command()])
  for (const ms of [100, 1_500, 5_000]) { wait(ms); expect(document.activeElement).toBe(at) }
  key('2')
  wait(500)
  expect(respond).not.toHaveBeenCalled()
  // Left for the message box, the card asks as it does anywhere.
  act(() => composer().focus())
  wait(1_100)
  expect(document.activeElement).toBe(card())
})

it('shares one request order between agent and gateway requests in the same chat', () => {
  const push = { ...base('push'), type: 'permission', gateway: true, summary: 'Push', options: OPTIONS } as unknown as Approval
  const first = command('a')
  show([first])
  wait(1_500)
  show([first, push])
  wait(1_500)
  expect(container.querySelectorAll('[data-slot="approval-card"]')).toHaveLength(1)
  expect(card().textContent).toContain('1 of 2')
  key('1')
  wait(500)
  expect(respond.mock.calls.map(call => call[1])).toEqual(['a'])
  show([push])
  wait(1_500)
  key('2')
  wait(500)
  expect(respond.mock.calls.map(call => call[1])).toEqual(['a', 'push'])
})

it('never takes the keyboard from a message that is not sent yet, however long the pause; a press still gets there', () => {
  show([])
  act(() => composer().focus())
  type('bump the version to ')
  show([command()])
  wait(20_000)
  expect(document.activeElement).toBe(composer())
  type('2.0')
  expect(composer().value).toBe('bump the version to 2.0')
  wait(20_000)
  // Enter is still Send.
  key('Enter')
  expect(queued()).toEqual(['bump the version to 2.0'])
  expect(respond).not.toHaveBeenCalled()
  type('and')
  fire(card(), 'pointerdown')
  act(() => card().focus())
  key('2')
  expect(respond).toHaveBeenCalledOnce()
  expect(composer().value).toBe('and')
})

it.each([1_300, 1_700, 2_500])('takes "2. bump" begun %d ms after a send as words, not as an answer', (pause) => {
  show([])
  act(() => composer().focus())
  show([command()])
  type('1. add a readme\n')
  wait(pause)
  type('2. bump the version', 120)
  wait(1_000)
  expect(queued()).toEqual(['1. add a readme'])
  expect(composer().value).toBe('2. bump the version')
  expect(respond).not.toHaveBeenCalled()
})

it('answers a digit that nothing follows, and once only', () => {
  show([])
  act(() => composer().focus())
  show([command()])
  wait(1_500)
  key('2')
  wait(300)
  expect(respond).not.toHaveBeenCalled()
  wait(200)
  expect(respond).toHaveBeenCalledExactlyOnceWith(KEY, 'a', { type: 'option', optionId: 'yes' })
  expect(composer().value).toBe('')
})

it('answers at once on a card reached with Tab', () => {
  show([], 'docked')
  act(() => composer().focus())
  show([command()], 'docked')
  wait(1_500)
  act(() => composer().focus())
  key('Tab')
  act(() => card().focus())
  wait(600)
  key('2')
  expect(respond).toHaveBeenCalledOnce()
})

it.each(['another request', 'a press', 'Escape'] as const)('drops a waiting digit when %s comes first', (what) => {
  show([])
  act(() => composer().focus())
  show([command()])
  wait(1_500)
  key('2')
  wait(100)
  if (what === 'another request') show([command('b')])
  else if (what === 'a press') fire(card(), 'pointerdown')
  else key('Escape')
  wait(3_000)
  expect(respond).not.toHaveBeenCalled()
  expect(composer().value).toBe('')
})

it('answers three requests in a row by key, and writes none of the digits into the message', () => {
  const waiting = [command('a'), command('b'), command('c')]
  respond.mockImplementation(async (..._args: unknown[]) => { waiting.shift(); return { ok: true } })
  show([])
  act(() => composer().focus())
  show([...waiting])
  wait(1_500)
  for (let at = 0; at < 9; at += 1) { key('2'); wait(600); if (snapshot.approvals.length !== waiting.length) show([...waiting]) }
  expect(respond.mock.calls.map(call => call[1])).toEqual(['a', 'b', 'c'])
  expect(composer().value).toBe('')
  respond.mockImplementation(async () => ({ ok: true }))
})

it('writes no digit held down since an answer into the message', () => {
  show([])
  act(() => composer().focus())
  show([command()])
  wait(1_500)
  key('2')
  wait(450)
  show([])
  expect(document.activeElement).toBe(composer())
  for (let at = 0; at < 50; at += 1) { key('2', { repeat: true }); wait(60) }
  expect(composer().value).toBe('')
  type('2 more')
  expect(composer().value).toBe('2 more')
})

it.each(['conversation', 'docked'] as const)('sends no lone digit as a message from a question card (%s)', (placement) => {
  show([], placement)
  act(() => composer().focus())
  show([KINDS['userInput']!], placement)
  wait(2_000)
  act(() => card().focus())
  wait(600)
  key('1')
  wait(120)
  key('Enter')
  wait(1_000)
  key('1')
  wait(1_000)
  key('Enter')
  expect(queued()).toEqual([])
  expect(composer().value).toBe('')
  // The space bar on a choice chooses it, also right after a digit.
  const choice = card().querySelector<HTMLElement>('button')!
  act(() => choice.focus())
  wait(1_200)
  key('1')
  key(' ')
  expect(composer().value).toBe('')
  act(() => card().focus())
  wait(1_200)
  // A word that begins with one is a word.
  type('2 more')
  expect(composer().value).toBe('2 more')
})

it('takes text that comes with no key, dictated or pasted from a menu, as writing', () => {
  show([])
  act(() => composer().focus())
  const say = (text: string) => { const at = document.activeElement as HTMLTextAreaElement; act(() => { at.setRangeText(text, at.value.length, at.value.length, 'end'); at.dispatchEvent(new Event('input', { bubbles: true })) }) }
  wait(2_000)
  say('please')
  act(() => { composer().setSelectionRange(0, 6); composer().setRangeText(''); composer().dispatchEvent(new Event('input', { bubbles: true })) })
  show([command()])
  wait(300)
  // The box is empty again, but somebody was just writing in it.
  expect(document.activeElement).toBe(composer())
  say('add two tests')
  wait(5_000)
  expect(document.activeElement).toBe(composer())
  expect(composer().value).toBe('add two tests')
})

it('hands words back in the card’s own pane, never to the chat in another one', () => {
  const other = document.body.appendChild(document.createElement('div'))
  other.dataset['paneId'] = 'pane-2'
  const theirs = other.appendChild(document.createElement('textarea'))
  container.dataset['paneId'] = 'pane-1'
  show([command()], 'docked')
  act(() => theirs.focus())
  wait(1_500)
  act(() => card().focus())
  wait(1_000)
  type('stop that')
  expect(theirs.value).toBe('')
  expect(composer().value).toBe('stop that')
})

describe('where the message box stands in another part of the window than the request', () => {
  it.each(['2 more cart cases', '1 more thing', 'also check the cart'])('takes "%s" as words for that box', (words) => {
    show([], 'conversation', true)
    act(() => composer().focus())
    show([command()], 'conversation', true)
    wait(1_500)
    expect(document.activeElement).toBe(card())
    type(words)
    wait(1_000)
    expect(respond).not.toHaveBeenCalled()
    expect(composer().value).toBe(words)
    expect(document.activeElement).toBe(composer())
  })

  it('answers a digit that nothing follows', () => {
    show([], 'conversation', true)
    act(() => composer().focus())
    show([command()], 'conversation', true)
    wait(1_500)
    key('2')
    wait(600)
    expect(respond.mock.calls).toEqual([[KEY, 'a', { type: 'option', optionId: 'yes' }]])
    expect(composer().value).toBe('')
  })

  it('leaves a message that is begun there alone', () => {
    show([], 'conversation', true)
    act(() => composer().focus())
    type('use')
    show([command()], 'conversation', true)
    wait(20_000)
    expect(document.activeElement).toBe(composer())
    act(() => composer().blur())
    type('2 of 3')
    expect(respond).not.toHaveBeenCalled()
    expect(composer().value).toBe('use2 of 3')
  })

  it('never writes into the box of another chat, wherever that stands', () => {
    const other = document.body.insertBefore(document.createElement('textarea'), document.body.firstChild)
    other.dataset['slot'] = 'composer-text'
    other.dataset['chat'] = 'agent-a:s2'
    show([command()], 'conversation', true)
    wait(1_500)
    type('2 more cart cases')
    wait(1_000)
    expect(respond).not.toHaveBeenCalled()
    expect(other.value).toBe('')
    expect(composer().value).toBe('2 more cart cases')
  })

  it('writes into the box while it is out of sight, and leaves the keyboard on the request', () => {
    show([command()], 'conversation', true)
    wait(1_500)
    // Review stands over the pane: the box is there, and takes no focus.
    composer().focus = () => {}
    composer().checkVisibility = () => false
    expect(document.activeElement).toBe(card())
    type('2 more cart cases')
    wait(1_000)
    expect(respond).not.toHaveBeenCalled()
    expect(composer().value).toBe('2 more cart cases')
    expect(document.activeElement).toBe(card())
    // The message is begun, so a number after a pause goes on with it, as with the box in sight.
    wait(3_000)
    key('2')
    wait(1_000)
    expect(respond).not.toHaveBeenCalled()
    expect(composer().value).toBe('2 more cart cases2')
    // A press on the card says the person means it.
    act(() => { card().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5 })) })
    wait(1_500)
    key('2')
    wait(600)
    expect(respond).toHaveBeenCalledOnce()
  })

  it('gives the digits to words begun in Review after a press on the card, and takes a letter back', () => {
    show([command()], 'conversation', true)
    wait(1_500)
    composer().focus = () => {}
    composer().checkVisibility = () => false
    act(() => { card().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5 })) })
    type('addd')
    wait(1_500)
    key('Backspace')
    key(' ')
    wait(1_500)
    type('2 more')
    wait(1_000)
    expect(respond).not.toHaveBeenCalled()
    expect(composer().value).toBe('add 2 more')
    // What stood in the box before is not on the card, and is not taken from there.
    for (let at = 0; at < 20; at += 1) key('Backspace')
    expect(composer().value).toBe('')
    act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(composer(), 'draft'); composer().dispatchEvent(new Event('input', { bubbles: true })) })
    key('Backspace')
    expect(composer().value).toBe('draft')
  })

  it('shows no number while words stand in the box, whoever has the keyboard', () => {
    show([command()], 'conversation', true)
    wait(1_500)
    expect(card().hasAttribute('data-words')).toBe(false)
    act(() => composer().focus())
    type('use')
    act(() => { card().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5 })); card().focus() })
    wait(200)
    expect(card().hasAttribute('data-words')).toBe(true)
    act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(composer(), '') })
    wait(200)
    expect(card().hasAttribute('data-words')).toBe(false)
  })

  it('keeps a box the request took the keyboard from when the chat has none', () => {
    const field = document.body.appendChild(document.createElement('input'))
    act(() => root.render(<StoreProvider store={bare([command()])}><PaneProvider scope={{ paneId: 'pane-1' as never, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}>
      <main data-pane-id="pane-1"><Approvals /></main></PaneProvider></StoreProvider>))
    act(() => { card().blur(); field.focus() })
    act(() => card().focus())
    wait(1_500)
    type('2 more')
    wait(1_000)
    expect(respond).not.toHaveBeenCalled()
    expect(field.value).toBe('2 more')
  })
})

/** What the desk kept of this chat before a quit, arriving once the window is drawn. */
const comesBack = (text: string) => act(async () => draftsOf(stores.get(root)!).connect({
  read: async () => [{ key: KEY, draft: { live: { text, attachments: [] }, recoverable: [] } }] as never, keep: async () => true,
}))

it('keeps the keyboard with words that came back after a quit', async () => {
  show([])
  act(() => composer().focus())
  await comesBack('half a thought about step 3')
  expect(composer().value).toBe('half a thought about step 3')
  show([command()])
  wait(5_000)
  expect(document.activeElement).toBe(composer())
  key('2')
  expect(composer().value).toBe('half a thought about step 32')
  expect(respond).not.toHaveBeenCalled()
})

it('adds what is typed on the card to words that come back while it has the keyboard', async () => {
  show([])
  act(() => composer().focus())
  show([command()])
  wait(1_500)
  expect(document.activeElement).toBe(card())
  await comesBack('half a thought')
  type(' and 2 more')
  wait(1_000)
  expect(composer().value).toBe('half a thought and 2 more')
  expect(respond).not.toHaveBeenCalled()
})

it('hands words to the message box when the field they left has closed meanwhile', () => {
  container.dataset['paneId'] = 'pane-1'
  show([])
  const row = container.appendChild(document.createElement('textarea'))
  act(() => row.focus())
  show([command()])
  wait(1_500)
  expect(document.activeElement).toBe(card())
  row.remove()
  type('stop that')
  expect(composer().value).toBe('stop that')
})

it('leaves the keyboard in the empty search field of an open popover', () => {
  const other = createRoot(document.body.appendChild(document.createElement('div')))
  const anchor = document.body.appendChild(document.createElement('button'))
  show([])
  act(() => other.render(<PopoverSurface anchor={{ current: anchor }} onDismiss={() => {}}><input aria-label="Search" /></PopoverSurface>))
  wait(500)
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Search"]')!
  act(() => field.focus())
  wait(1_500)
  show([command()])
  wait(3_000)
  expect(document.activeElement).toBe(field)
  key('2')
  wait(600)
  expect(respond).not.toHaveBeenCalled()
  expect(field.value).toBe('2')
  act(() => other.unmount())
})

it.each(['menu', 'listbox'])('leaves the keyboard on a row of an open %s', (role) => {
  const list = document.body.appendChild(document.createElement('div')), row = list.appendChild(document.createElement('div'))
  list.setAttribute('role', role)
  row.tabIndex = -1
  show([])
  act(() => row.focus())
  show([command()])
  wait(3_000)
  expect(document.activeElement).toBe(row)
  key('2')
  wait(600)
  expect(respond).not.toHaveBeenCalled()
  // Closed, the card asks as before.
  list.remove()
  wait(300)
  expect(document.activeElement).toBe(card())
})

it('leaves the keyboard on a card the person went to when another request comes', () => {
  const push = { ...base('push'), type: 'permission', gateway: true, summary: 'Push', options: OPTIONS } as unknown as Approval
  show([push])
  wait(1_500)
  const docked = container.querySelector<HTMLElement>('[data-slot="approval-card"]')!
  fire(docked, 'pointerdown')
  act(() => docked.focus())
  wait(800)
  show([push, command('a')])
  wait(1_500)
  expect(docked.contains(document.activeElement)).toBe(true)
  key('2')
  wait(500)
  expect(respond.mock.calls.map(call => call[1])).toEqual(['push'])
})

it('goes on with a sentence after a click on plain text to read', () => {
  show([])
  act(() => composer().focus())
  type('bump the version to ')
  show([command()])
  wait(1_500)
  fire(document.body, 'pointerdown')
  act(() => composer().blur())
  wait(10_000)
  // The words are not sent yet, so the card does not take the keyboard from nowhere either.
  expect(document.activeElement).toBe(document.body)
  // However slowly.
  type('2', 1_500)
  type('.0')
  expect(composer().value).toBe('bump the version to 2.0')
  expect(respond).not.toHaveBeenCalled()
  // A press gets to the card, and there a digit answers at once.
  fire(card(), 'pointerdown')
  act(() => card().focus())
  key('2')
  expect(respond).toHaveBeenCalledOnce()
})

it.each(['no box', 'plain text'] as const)('takes "2. bump" as words when %s had the focus', (what) => {
  show([])
  if (what === 'plain text') act(() => composer().focus())
  act(() => (document.activeElement as HTMLElement | null)?.blur())
  show([command()])
  wait(1_500)
  if (what === 'plain text') { fire(document.body, 'pointerdown'); act(() => (document.activeElement as HTMLElement).blur()); wait(1_500) }
  type('2. bump', 120)
  wait(1_000)
  expect(composer().value).toBe('2. bump')
  expect(respond).not.toHaveBeenCalled()
})

it.each(['the pointer', 'Tab and Enter'] as const)('takes "2. bump" as words on the request that comes right after Yes by %s', (how) => {
  show([])
  act(() => composer().focus())
  show([command('a'), command('b')])
  wait(1_500)
  const yes = [...card().querySelectorAll('button')].find(one => one.getAttribute('aria-label') === 'Allow once')!
  if (how === 'the pointer') fire(yes, 'pointerdown')
  else key('Tab')
  act(() => yes.focus())
  if (how === 'the pointer') fire(yes, 'click')
  else act(() => yes.click())
  expect(respond.mock.calls.map(call => call[1])).toEqual(['a'])
  wait(100)
  show([command('b')])
  wait(1_300)
  type('2. bump', 120)
  wait(1_000)
  expect(composer().value).toBe('2. bump')
  expect(respond).toHaveBeenCalledOnce()
})

/** The person goes to the card with a press on it, not on an answer. */
const goTo = (at: HTMLElement) => { fire(at, 'pointerdown'); act(() => at.focus()); fire(at, 'click') }

it.each(['conversation', 'docked'] as const)('takes "2. bump" as words when the request the person went to has made room for another (%s)', (placement) => {
  // No box had the focus, so nothing but the press brings the person here.
  show([], placement)
  show([command('a')], placement)
  wait(1_500)
  goTo(card())
  show([command('b')], placement)
  wait(1_500)
  type('2. bump', 120)
  wait(1_000)
  expect(composer().value).toBe('2. bump')
  expect(respond).not.toHaveBeenCalled()
  // Gone to, this one answers at once too.
  goTo(card())
  key('2')
  expect(respond.mock.calls.map(call => call[1])).toEqual(['b'])
})

describe.each(['conversation', 'docked'] as const)('a request answered in the middle of a sentence (%s)', (placement) => {
  const answer = (how: string) => {
    const yes = [...card().querySelectorAll('button')].find(one => one.getAttribute('aria-label') === 'Allow once')!
    if (how === 'a press on Yes') { fire(yes, 'pointerdown'); act(() => yes.focus()); fire(yes, 'click') }
    else if (how === 'Tab and Enter') { key('Tab'); act(() => yes.focus()); act(() => yes.click()) }
    else { goTo(card()); key('2') }
  }
  beforeEach(() => {
    show([], placement)
    act(() => composer().focus())
    type('bump the ')
    show([command('a')], placement)
    wait(1_500)
  })

  it.each(['a press on Yes', 'Tab and Enter', 'a press on the card, then 2'])('gives the keyboard back to it (%s)', (how) => {
    answer(how)
    expect(respond.mock.calls.map(call => call[1])).toEqual(['a'])
    show([], placement)
    expect(document.activeElement).toBe(composer())
    type('version')
    expect(composer().value).toBe('bump the version')
  })

  it('goes on with it also when another request comes at once', () => {
    answer('a press on Yes')
    show([command('b')], placement)
    type('version to 2')
    wait(1_000)
    expect(composer().value).toBe('bump the version to 2')
    expect(respond).toHaveBeenCalledOnce()
  })

  it.each(['a field', 'a terminal', 'a dialog'])('takes it from nothing the person has gone to meanwhile (%s)', (what) => {
    answer('a press on Yes')
    const place = document.body.appendChild(document.createElement('div'))
    if (what === 'a terminal') place.className = 'xterm'
    if (what === 'a dialog') { place.setAttribute('role', 'dialog'); place.tabIndex = -1 }
    const at = what === 'a dialog' ? place : place.appendChild(document.createElement('textarea'))
    act(() => at.focus())
    show([], placement)
    wait(1_000)
    expect(document.activeElement).toBe(at)
  })
})

it('gives nothing back once the person has clicked somewhere else', () => {
  show([], 'docked')
  act(() => composer().focus())
  type('bump the ')
  show([command()], 'docked')
  wait(1_500)
  goTo(card())
  fire(document.body, 'pointerdown')
  act(() => card().blur())
  show([], 'docked')
  expect(document.activeElement).toBe(document.body)
})

it('gives nothing back to a box that a dialog stands over', () => {
  show([])
  act(() => composer().focus())
  type('bump the ')
  show([command()])
  wait(1_500)
  goTo(card())
  container.setAttribute('aria-hidden', 'true')
  show([])
  expect(document.activeElement).not.toBe(composer())
})
