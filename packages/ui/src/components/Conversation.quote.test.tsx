import '../panels/builtins'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { itemId, sessionId, splitSessionKey, sessionKey, turnId, type Session } from '@harnessdesk/protocol'

import { KeyboardHereContext, PaneProvider, StoreProvider } from '../state/context'
import { AppStore, emptySnapshot, type AppSnapshot } from '../state/store'
import { askFindIn } from '../lib/transcript-find'
import { Conversation } from './Conversation'
import { requestAskInChat } from '../editor'
vi.mock('../lib/compose', async importOriginal => ({ ...(await importOriginal<typeof import('../lib/compose')>()), handOverToComposer: vi.fn(async () => true) }))
import { handOverToComposer } from '../lib/compose'
import { TopBarProvider, TopBarOutlet, WorkDetailsOutlet } from '../panels/top-bar'

/**
 * Quote in message from a conversation's own transcript.
 */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  Element.prototype.scrollIntoView = vi.fn()
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 50, 14)
  vi.mocked(handOverToComposer).mockClear()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const KEY = sessionKey('codex', sessionId('s-1'))
const OTHER = sessionKey('codex', sessionId('s-2'))

const session = (): Session => ({
  id: sessionId('s-1'), runtime: 'codex', cwd: '/repo', status: { type: 'idle' },
  createdAt: 1_000, updatedAt: 9_000, itemsLoaded: true,
  turns: [{
    id: turnId('t-1'), status: 'completed',
    items: [
      { id: itemId('i-1'), type: 'userMessage', content: [{ type: 'text', text: 'run the build' }] },
      { id: itemId('i-2'), type: 'command', command: 'pnpm build', cwd: '/repo', origin: 'agent', status: 'completed', actions: [], output: 'compiled the module', exitCode: 0 },
      { id: itemId('i-3'), type: 'assistantMessage', text: 'First point.\n\nSecond\u200b point.' },
    ],
  }],
} as unknown as Session)

const rig = () => {
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    workspace: { path: '/repo', name: 'repo', lastOpenedAt: 1 },
    runtimes: [{ id: 'codex', name: 'OpenAI Codex', presentation: { name: 'Codex' }, capabilities: {} }] as unknown as AppSnapshot['runtimes'],
    sessions: new Map([[KEY, session()], [OTHER, { ...session(), id: sessionId('s-2') }]]),
    activeSessionKey: KEY,
  } as unknown as AppSnapshot
  return {
    subscribe: () => () => {}, getSnapshot: () => snapshot, queueEdits: new Map(), workSubject: () => `session:${KEY}`,
    focusPane: vi.fn(), refreshWorkspaceGit: vi.fn(async () => {}), send: vi.fn(), setOption: vi.fn(), notice: vi.fn(),
    refreshTasks: vi.fn(), loadHistory: vi.fn(), resumeSession: vi.fn(), readSeatAgent: vi.fn(),
    seatRecord: vi.fn(async () => null), readSeatAttachments: vi.fn(async () => null), loadAccounts: vi.fn(),
    agentCatalog: vi.fn(async () => []), acpRegistry: vi.fn(async () => ({ agents: [], fetchedAt: null })),
    addAgent: vi.fn(async () => null), openFrontDoor: vi.fn(), closeFrontDoor: vi.fn(),
    flowCatalog: vi.fn(async () => []), agentsIn: vi.fn(async () => []), openGoal: vi.fn(),
    // Details asks which limits the conversation holds when it was announced none: this fixture has none to report.
    grantView: vi.fn(async () => null),
    // Details reads the project's saved run command.
    transport: { request: vi.fn(async () => ({ commands: [] })) },
  } as unknown as AppStore
}

const render = (store: AppStore, keyboardHere: boolean | null = true, key = KEY, paneId = 'p1'): void => {
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TopBarProvider><PaneProvider scope={{ paneId, view: { kind: 'conversation', session: key as never }, sessionKey: key as never }}>
          <TopBarOutlet owner={paneId} fallback={{ place: 'New session', more: () => null }} /><WorkDetailsOutlet owner={paneId} />
          <KeyboardHereContext.Provider value={keyboardHere}><Conversation
            onChooseProject={() => undefined} onSignIn={() => undefined} onOpenUsage={() => undefined} onOpenRuntimes={() => undefined}
          /></KeyboardHereContext.Provider>
        </PaneProvider></TopBarProvider>
      </StoreProvider>,
    )
  })
}


const pick = (node: Node, from: number, to: number, endNode: Node = node) => {
  const range = document.createRange()
  range.setStart(node, from)
  range.setEnd(endNode, to)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  act(() => { document.dispatchEvent(new Event('selectionchange')) })
}
const answer = () => container.querySelector('[data-part="answer"]')!
const action = () => [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Quote in message'))

it('offers the quote action for a selection inside an answer and hands a blockquote to that conversation', async () => {
  render(rig())
  const text = answer().querySelector('p')!.firstChild!
  pick(text, 0, 5)
  expect(action()).toBeTruthy()
  await act(async () => { action()!.click() })
  expect(handOverToComposer).toHaveBeenCalledWith({ paneId: 'p1', sessionKey: KEY, text: '> First\n\n', block: true })
})

it('quotes every line of a multi-line pick, drops zero-width characters and keeps all of it', async () => {
  render(rig())
  const [one, two] = [...answer().querySelectorAll('p')]
  pick(one!.firstChild!, 0, two!.firstChild!.textContent!.length, two!.firstChild!)
  await act(async () => { requestAskInChat() })
  const call = vi.mocked(handOverToComposer).mock.calls[0]![0]
  expect(call.text).toBe('> First point.\n> Second point.\n\n')
})

it('quotes your own earlier message too', () => {
  render(rig())
  const mine = container.querySelector('[data-part="prompt"]')!
  const node = document.createTreeWalker(mine, NodeFilter.SHOW_TEXT).nextNode()!
  pick(node, 0, 3)
  expect(action()).toBeTruthy()
})

it('shows nothing for a collapsed selection, one across messages, or one reaching outside them', () => {
  render(rig())
  const text = answer().querySelector('p')!.firstChild!
  pick(text, 2, 2)
  expect(action()).toBeUndefined()
  // A prompt-to-answer pick would carry the command's output between them.
  const first = document.createTreeWalker(container.querySelector('[data-part="prompt"]')!, NodeFilter.SHOW_TEXT).nextNode()!
  pick(first, 0, 3, text)
  expect(action()).toBeUndefined()
  pick(text, 0, document.body.childNodes.length, document.body)
  expect(action()).toBeUndefined()
})

it('quotes into the conversation the selection belongs to, and focuses its pane', async () => {
  const store = rig()
  render(store, true, OTHER, 'p2:member')
  pick(answer().querySelector('p')!.firstChild!, 0, 5)
  await act(async () => { action()!.click() })
  expect(store.focusPane).toHaveBeenCalledWith('p2')
  expect(handOverToComposer).toHaveBeenCalledWith({ paneId: 'p2:member', sessionKey: OTHER, text: '> First\n\n', block: true })
})

it('ignores the shortcut while focus is in a field outside the transcript, and stops listening on unmount', () => {
  render(rig())
  pick(answer().querySelector('p')!.firstChild!, 0, 5)
  const field = document.createElement('input')
  document.body.appendChild(field)
  field.focus()
  expect(requestAskInChat()).toBe(false)
  field.remove()
  act(() => root.unmount())
  expect(action()).toBeUndefined()
  expect(requestAskInChat()).toBe(false)
  root = createRoot(container)
})

it('answers the window shortcut only while a selection is there, and Escape dismisses the action', () => {
  render(rig())
  expect(requestAskInChat()).toBe(false)
  pick(answer().querySelector('p')!.firstChild!, 0, 5)
  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(action()).toBeUndefined()
})
