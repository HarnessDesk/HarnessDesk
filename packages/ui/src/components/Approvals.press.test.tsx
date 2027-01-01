import { act, useEffect, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { sessionKey, type Approval, type RuntimeId, type RuntimeInfo } from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider, useSnapshot } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { buttonNamed as button, fire, installLayout, layout, press, removeLayout, stood, wait } from '../test/press-layout'
import { useAnswerDraft } from './answer-draft'
import { Approvals } from './Approvals'

/*
 * A request comes up by itself. A press already on its way to what stood
 * there, or the second half of a double press, must not answer it unread.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const RUNTIME = 'agent-a' as unknown as RuntimeId
const SESSION = 'session-1'
const KEY = sessionKey(RUNTIME, SESSION)
const info = { id: RUNTIME, name: 'Agent A', capabilities: {}, presentation: { name: 'Agent A' } } as unknown as RuntimeInfo

const command = (id: string, options: readonly object[] = [{ id: 'yes', label: 'Run it', intent: 'approve' }, { id: 'no', label: "Don't run it", intent: 'deny' }]) => ({
  id, sessionId: SESSION, requestedAt: 0, type: 'command', command: `echo ${id}`, cwd: '/tmp', actions: [], options,
}) as unknown as Approval

const WITH_ALWAYS = [
  { id: 'yes', label: 'Allow', intent: 'approve' },
  { id: 'always', label: 'Always allow', intent: 'approveAlways' },
  { id: 'no', label: 'Deny', intent: 'deny' },
]

const question = {
  id: 'question-1', sessionId: SESSION, requestedAt: 0, type: 'userInput',
  questions: [{ id: 'where', question: 'Where to?', options: [{ id: 'staging', label: 'Staging' }, { id: 'live', label: 'Live' }] }],
} as unknown as Approval

let container: HTMLDivElement
let root: Root
const respond = vi.fn(async () => ({ ok: true }))

beforeEach(() => {
  installLayout()
  respond.mockClear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  removeLayout()
})

/** A file already attached: until something is picked, Send is off. */
const Attached = () => {
  const [draft] = useAnswerDraft(useSnapshot().approvals[0])
  useEffect(() => { draft.updateAttachments(() => [{ id: 'file-1', name: 'notes.txt', path: '/tmp/notes.txt', kind: 'file' }]) }, [draft])
  return null
}

const card = (approvals: readonly Approval[], props: Parameters<typeof Approvals>[0] = {}, extra: ReactNode = null) => {
  const base = emptySnapshot()
  const snapshot: AppSnapshot = {
    ...base, status: 'open', activeRuntime: RUNTIME, runtimes: [info],
    approvals: approvals.map(approval => ({ key: KEY, approval })),
    layout: { ...base.layout, focused: 'pane-1' as never },
    workbench: { ...base.workbench, main: { ...base.workbench.main, focused: 'pane-1' as never }, focus: null },
  }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, respondToApproval: respond, queue: async () => true } as unknown as AppStore
  return (
    <StoreProvider store={store}>
      <PaneProvider scope={{ paneId: 'pane-1' as never, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}>
        <Approvals {...props} />
        {extra}
      </PaneProvider>
    </StoreProvider>
  )
}
const show = (approvals: readonly Approval[], props: Parameters<typeof Approvals>[0] = {}, extra: ReactNode = null) => act(() => root.render(card(approvals, props, extra)))

it.each(['conversation', 'docked'] as const)('takes no press of the pointer as a request comes up, and takes the next one (%s)', placement => {
  show([command('a')], { placement })
  press('Run it')
  press('Decline')
  expect(respond).not.toHaveBeenCalled()
  // Nothing looks refused, and nothing is half done.
  expect(button('Run it').disabled).toBe(false)
  expect(button('Run it').getAttribute('aria-busy')).not.toBe('true')
  wait(500)
  press('Run it')
  expect(respond).not.toHaveBeenCalled()
  wait(200)
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it('gives the second of two stacked requests moments of its own', () => {
  show([command('a'), command('b')])
  expect(document.body.textContent).toContain('1 of 2')
  stood()
  press('Run it')
  expect(respond).toHaveBeenLastCalledWith(KEY, 'a', expect.anything())
  // The second takes the first's place in the same frame; the double press lands on it.
  show([command('b')])
  press('Run it', 2)
  expect(respond).toHaveBeenCalledTimes(1)
  stood()
  press('Run it')
  expect(respond).toHaveBeenLastCalledWith(KEY, 'b', expect.anything())
})

it('takes no press that began before the request stood there', () => {
  show([command('a')])
  stood()
  // Down on the first request's button, which the second takes over before the pointer is let go.
  fire(button('Run it'), 'pointerdown')
  show([command('b')])
  stood()
  fire(button('Run it'), 'click')
  expect(respond).not.toHaveBeenCalled()
  // Nor one begun in its first moments and let go after them.
  show([command('c')])
  fire(button('Run it'), 'pointerdown')
  stood()
  fire(button('Run it'), 'click')
  expect(respond).not.toHaveBeenCalled()
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it('leaves the focus where it was when it takes no press, so the next space bar answers nothing', () => {
  show([command('a')])
  expect(fire(button('Run it'), 'mousedown').defaultPrevented).toBe(true)
  stood()
  expect(fire(button('Run it'), 'mousedown').defaultPrevented).toBe(false)
})

it('takes a press with no place on the screen at once, and a number key once the card has stood', () => {
  show([command('a')])
  fire(button('Run it'), 'click', 0)
  expect(respond).toHaveBeenCalledOnce()
  show([command('b')], { placement: 'docked' })
  const surface = container.querySelector('[data-slot="approval-card"]')!
  const digit = () => act(() => { surface.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true })) })
  digit()
  expect(respond).toHaveBeenCalledOnce()
  // Past its moment, and past the pause after a digit that was no answer.
  wait(1_100)
  digit()
  expect(respond).toHaveBeenCalledTimes(2)
})

it('holds the choices of a question the same way', () => {
  show([question])
  press('2. Live')
  expect(button('2. Live').hasAttribute('data-selected')).toBe(false)
  press('Cancel')
  expect(respond).not.toHaveBeenCalled()
  stood()
  press('2. Live')
  expect(button('2. Live').hasAttribute('data-selected')).toBe(true)
})

it('leaves what is not an answer free at once', () => {
  const open = vi.fn()
  show([command('a')], { placement: 'docked', requester: { name: 'Implementer', open } })
  press('Open conversation')
  expect(open).toHaveBeenCalledOnce()
})

it('starts over when a double press on Decline with a reason… would land on the answer that slid into its place', () => {
  show([command('a', WITH_ALWAYS)])
  stood()
  press('Decline with a reason…')
  wait(150)
  press('Always allow', 2)
  press('Allow once', 2)
  expect(respond).not.toHaveBeenCalled()
  stood()
  press('Always allow')
  expect(respond).toHaveBeenCalledOnce()
})

it('starts over when the reason field opens under an answer that stays where it is', () => {
  show([command('a', [{ id: 'yes', label: 'Allow', intent: 'approve' }, { id: 'no', label: 'No, and say what to do', intent: 'deny', wantsReason: true }])])
  stood()
  press('No, and say what to do')
  wait(150)
  press('No, and say what to do', 2)
  expect(respond).not.toHaveBeenCalled()
  stood()
  press('No, and say what to do')
  expect(respond).toHaveBeenCalledOnce()
})

it.each([false, true])('keeps a quick second pick, though the first one turned Send on (choose several: %s)', several => {
  const asked = { ...question, questions: [{ ...(question as Extract<Approval, { type: 'userInput' }>).questions[0]!, multiSelect: several }] } as unknown as Approval
  show([asked], {}, <Attached />)
  stood()
  expect(button('Send').disabled).toBe(true)
  press('1. Staging')
  wait(150)
  press('2. Live')
  expect(button('2. Live').hasAttribute('data-selected')).toBe(true)
  // Send has only just come on, so it has a moment of its own to stand.
  wait(150)
  press('Send')
  expect(respond).not.toHaveBeenCalled()
  stood()
  press('Send')
  expect(respond).toHaveBeenCalledWith(KEY, 'question-1', { type: 'answers', answers: { where: several ? ['staging', 'live'] : ['live'] } })
})

it('starts over when the answers stand elsewhere than a moment ago', () => {
  show([command('a')])
  stood()
  // The pane was narrowed and the row wrapped; nothing rendered again.
  layout.shift = 40
  press('Run it')
  expect(respond).not.toHaveBeenCalled()
  stood()
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it('gives the second half of a double press to what the first half was on', () => {
  show([command('a')])
  stood()
  // A menu stood open over the card. Its row takes the press and goes; nothing on the card moved.
  const row = document.createElement('div')
  document.body.append(row)
  const { left, top, width, height } = button('Run it').getBoundingClientRect()
  // Its own property: a spy here would answer for every element, since they share the one in `installLayout`.
  row.getBoundingClientRect = () => ({ left, top, width, height }) as DOMRect
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) fire(row, type)
  row.remove()
  wait(150)
  press('Run it')
  expect(respond).not.toHaveBeenCalled()
  stood()
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it.each([[[0, 500], 650], [[0, 300], 620], [[0, 200, 400], 650]])('takes no press right after one on something else, however the run began: %j then %i', (rows, at) => {
  show([command('a')])
  stood()
  // A menu over an end of the answer that stays for a press or two, and goes with the last.
  const row = document.createElement('div')
  document.body.append(row)
  const { left, top, width, height } = button('Run it').getBoundingClientRect()
  row.getBoundingClientRect = () => ({ left, top, width, height }) as DOMRect
  let now = 0
  for (const time of rows) {
    wait(time - now)
    now = time
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) fire(row, type)
  }
  row.remove()
  wait(at - now)
  press('Run it')
  expect(respond).not.toHaveBeenCalled()
  stood()
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it('still knows of a press on something else at that spot after one beside it', () => {
  show([command('a')])
  stood()
  const { left, top, width, height } = button('Run it').getBoundingClientRect()
  const at = (x: number) => {
    const row = document.createElement('div')
    document.body.append(row)
    row.getBoundingClientRect = () => ({ left: left + x, top, width, height }) as DOMRect
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) fire(row, type)
    row.remove()
  }
  at(0)
  wait(200)
  at(30)
  wait(200)
  press('Run it')
  expect(respond).not.toHaveBeenCalled()
})

it('does not refuse for good somebody who goes on pressing', () => {
  show([command('a')])
  stood()
  const row = document.createElement('div')
  document.body.append(row)
  const { left, top, width, height } = button('Run it').getBoundingClientRect()
  row.getBoundingClientRect = () => ({ left, top, width, height }) as DOMRect
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) fire(row, type)
  row.remove()
  wait(420)
  press('Run it')
  expect(respond).not.toHaveBeenCalled()
  wait(420)
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it('counts a request that arrived under a dialog from when the dialog has gone', () => {
  layout.covered = true
  show([command('a')])
  wait(2000)
  layout.covered = false
  press('Run it')
  expect(respond).not.toHaveBeenCalled()
  stood()
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it('starts over when the window the request was in comes back', () => {
  show([command('a')])
  stood()
  Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  wait(2000)
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  press('Run it')
  expect(respond).not.toHaveBeenCalled()
  stood()
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it('counts from the first frame that was painted, not from when the card was drawn', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const paint = () => act(() => { for (let turn = 0; turn < 2; turn += 1) for (const frame of frames.splice(0)) frame(performance.now()) })
  show([command('a')])
  // The page is busy for a second before the card is on the screen.
  wait(900)
  press('Run it')
  paint()
  press('Run it')
  expect(respond).not.toHaveBeenCalled()
  wait(600)
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it('takes the time of a press from the press, not from when the page got round to it', () => {
  show([command('a')])
  const made = performance.now() + 100
  wait(2000)
  press('Run it', 1, made)
  expect(respond).not.toHaveBeenCalled()
  press('Run it', 1, performance.now())
  expect(respond).toHaveBeenCalledOnce()
})

it('is not held up by the computer’s clock being set back', () => {
  show([command('a')])
  vi.setSystemTime(Date.now() - 3_600_000)
  stood()
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it('judges a click that had no press of its own by when it came, not by an old press', () => {
  fire(document.body, 'pointerdown')
  show([command('a')])
  stood()
  fire(button('Run it'), 'click')
  expect(respond).toHaveBeenCalledOnce()
})

it.each(['answer', 'card'] as const)('keeps a sentence guarded through a press on the %s that it did not take', where => {
  const composer = document.body.appendChild(document.createElement('textarea'))
  const key = (name: string, at: Element) => act(() => { at.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) })
  show([])
  composer.focus()
  key('p', composer)
  show([command('a')])
  const surface = document.querySelector('[data-slot="approval-card"]')!
  // It is still the composer's keyboard: the sentence has not paused.
  expect(document.activeElement).toBe(composer)
  press(where === 'answer' ? button('Run it') : surface)
  wait(100)
  key('1', surface)
  expect(respond).not.toHaveBeenCalled()
})

it('stays answerable beside a conversation that is still streaming', () => {
  const Stream = () => {
    const [words, setWords] = useState('')
    useEffect(() => { const timer = setInterval(() => setWords(was => `${was} word`), 40); return () => clearInterval(timer) }, [])
    return <p>{words}</p>
  }
  act(() => root.render(<><Stream />{card([command('a')], { placement: 'docked' })}</>))
  for (let turn = 0; turn < 40; turn += 1) {
    wait(50)
    // The list the card is in renders again while it does.
    if (turn % 4 === 0) act(() => root.render(<><Stream />{card([command('a')], { placement: 'docked' })}</>))
  }
  expect(document.querySelector('p')!.textContent!.length).toBeGreaterThan(100)
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it.each(['Send message', 'Edit waiting message', 'End of chat'])('keeps a press on %s from answering a request that takes its place', label => {
  layout.place = node => ({ x: ['Run it', label].includes(node.getAttribute('aria-label') ?? node.textContent ?? '') ? 200 : 100, y: 0 })
  const elsewhere = <button>{label}</button>
  show([], {}, elsewhere)
  fire(button(label), 'pointerdown')
  show([command('a')], {}, elsewhere)
  stood() // A long press can outlast the settling delay.
  fire(button('Run it'), 'click')
  expect(respond).not.toHaveBeenCalled()
})

it('keeps the press on an answer from sending a message when the request goes away', () => {
  layout.place = node => ({ x: (node.getAttribute('aria-label') ?? node.textContent) === 'Decline' ? 100 : 200, y: 0 })
  const send = vi.fn()
  const composer = <div data-slot="conversation-dock"><button onClick={send}>Send message</button></div>
  show([command('a')], {}, composer)
  stood()
  fire(button('Run it'), 'pointerdown')
  show([], {}, composer)
  fire(button('Send message'), 'click')
  expect(send).not.toHaveBeenCalled()
  press('Send message')
  expect(send).toHaveBeenCalledOnce()
})

/*
 * Where the project ends is asked of the host as the request comes, so the card can say "Outside the project" a moment
 * after it stands there. A press is for what it said as the finger went down.
 */
const outside = async (): Promise<() => Promise<void>> => {
  let tell: (checkouts: readonly string[]) => void = () => {}
  const checkoutsOf = () => new Promise<readonly string[]>(resolve => { tell = resolve })
  const edit = { id: 'edit', sessionId: SESSION, requestedAt: 0, type: 'fileChange', changes: [{ path: '/work/shared/cart.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' }],
    options: [{ id: 'yes', label: 'Run it', intent: 'approve' }, { id: 'no', label: 'Deny', intent: 'deny' }] } as unknown as Approval
  const base = emptySnapshot()
  const snapshot = { ...base, status: 'open', activeRuntime: RUNTIME, runtimes: [info], approvals: [{ key: KEY, approval: edit }],
    sessions: new Map([[KEY, { id: SESSION, runtime: RUNTIME, cwd: '/work/storefront', turns: [], status: { type: 'active' } }]]),
    layout: { ...base.layout, focused: 'pane-1' as never },
    workbench: { ...base.workbench, main: { ...base.workbench.main, focused: 'pane-1' as never }, focus: null } } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, respondToApproval: respond, checkoutsOf } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}>
    <PaneProvider scope={{ paneId: 'pane-1' as never, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}><Approvals /></PaneProvider>
  </StoreProvider>))
  return () => act(async () => { tell(['/work/storefront']) })
}

it('takes no press that began before the card said what it says now, and begins the short wait again', async () => {
  const lookUp = await outside()
  stood()
  expect(document.body.textContent).not.toContain('Outside the project')
  fire(button('Run it'), 'pointerdown')
  await lookUp()
  expect(document.body.textContent).toContain('Outside the project')
  fire(button('Run it'), 'click')
  expect(respond).not.toHaveBeenCalled()
  // Held for as long as anybody likes, it is still the press from before.
  fire(button('Run it'), 'pointerdown')
  wait(2_000)
  fire(button('Run it'), 'click')
  expect(respond).not.toHaveBeenCalled()
  press('Run it')
  expect(respond).toHaveBeenCalledOnce()
})

it('takes no key that went down before the card said what it says now', async () => {
  const lookUp = await outside()
  stood()
  const yes = button('Run it')
  act(() => yes.focus())
  const down = (key: string) => act(() => { yes.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
  // The space bar presses as it is let go.
  down(' ')
  await lookUp()
  act(() => { yes.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true })) })
  fire(yes, 'click', 0)
  expect(respond).not.toHaveBeenCalled()
  wait(1_000)
  down(' ')
  fire(yes, 'click', 0)
  expect(respond).toHaveBeenCalledOnce()
})

it('takes no digit that went down before the card said what it says now', async () => {
  const lookUp = await outside()
  // With a message box in the window a digit waits to see whether a word follows it.
  document.body.appendChild(document.createElement('textarea')).dataset['slot'] = 'composer-text'
  const digit = () => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true })) })
  act(() => document.querySelector<HTMLElement>('[data-slot="approval-card"]')!.focus())
  wait(1_500)
  digit()
  wait(100)
  await lookUp()
  wait(1_500)
  expect(respond).not.toHaveBeenCalled()
  digit()
  wait(600)
  expect(respond).toHaveBeenCalledOnce()
})

it.each(['conversation', 'docked'] as const)('takes a held space bar only for the request it went down on (%s)', placement => {
  show([command('a'), command('b')], { placement })
  stood()
  const down = () => act(() => { button('Run it').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })) })
  act(() => button('Run it').focus())
  down()
  // The first is withdrawn while the key is held, and the second stands in its place, on the same button.
  show([command('b')], { placement })
  stood()
  fire(button('Run it'), 'click', 0)
  expect(respond).not.toHaveBeenCalled()
  // A press a screen reader makes has no key, and one that goes down now is for this request.
  down()
  fire(button('Run it'), 'click', 0)
  expect(respond).toHaveBeenCalledExactlyOnceWith(KEY, 'b', expect.anything())
})
