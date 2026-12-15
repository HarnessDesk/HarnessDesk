import '../panels/builtins'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { itemId, sessionId, splitSessionKey, sessionKey, turnId, type Session } from '@harnessdesk/protocol'

import { KeyboardHereContext, PaneProvider, StoreProvider } from '../state/context'
import { AppStore, emptySnapshot, type AppSnapshot } from '../state/store'
import { askFindIn } from '../lib/transcript-find'
import { Conversation } from './Conversation'
import { TopBarProvider, TopBarOutlet, WorkDetailsOutlet } from '../panels/top-bar'

/**
 * ⌘F in a conversation: a find bar over the rendered transcript, reaching
 * tool output the fold is hiding, counting matches and walking them.
 */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  Element.prototype.scrollIntoView = vi.fn()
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
      { id: itemId('i-1'), type: 'userMessage', content: [{ type: 'text', text: 'run the build and say zebra' }] },
      { id: itemId('i-2'), type: 'command', command: 'pnpm build', cwd: '/repo', origin: 'agent', status: 'completed', actions: [], output: 'compiled the zebra module', exitCode: 0 },
      { id: itemId('i-3'), type: 'assistantMessage', text: 'The zebra build is done.' },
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
    subscribe: () => () => {}, getSnapshot: () => snapshot, workSubject: () => `session:${KEY}`,
    refreshWorkspaceGit: vi.fn(async () => {}), send: vi.fn(), setOption: vi.fn(), notice: vi.fn(),
    refreshTasks: vi.fn(), loadHistory: vi.fn(), resumeSession: vi.fn(), readSeatAgent: vi.fn(),
    seatRecord: vi.fn(async () => null), readSeatAttachments: vi.fn(async () => null), loadAccounts: vi.fn(),
    agentCatalog: vi.fn(async () => []), acpRegistry: vi.fn(async () => ({ agents: [], fetchedAt: null })),
    addAgent: vi.fn(async () => null), checkRuntime: vi.fn(async () => {}), openFrontDoor: vi.fn(), closeFrontDoor: vi.fn(),
    flowCatalog: vi.fn(async () => []), agentsIn: vi.fn(async () => []), openGoal: vi.fn(),
    // Details asks which limits the conversation holds when it was announced none: this fixture has none to report.
    grantView: vi.fn(async () => null),
    // Details reads the project's saved run command.
    transport: { request: vi.fn(async () => ({ commands: [] })) },
  } as unknown as AppStore
}

const render = (store: AppStore, keyboardHere: boolean | null = true, key = KEY): void => {
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TopBarProvider><PaneProvider scope={{ paneId: 'p1', view: { kind: 'conversation', session: key as never }, sessionKey: key as never }}>
          <TopBarOutlet owner="p1" fallback={{ place: 'New session', more: () => null }} /><WorkDetailsOutlet owner="p1" />
          <KeyboardHereContext.Provider value={keyboardHere}><Conversation
            onChooseProject={() => undefined} onSignIn={() => undefined} onOpenUsage={() => undefined} onOpenRuntimes={() => undefined}
          /></KeyboardHereContext.Provider>
        </PaneProvider></TopBarProvider>
      </StoreProvider>,
    )
  })
}

const openFind = () => act(() => { window.dispatchEvent(new CustomEvent('harnessdesk:find')) })
const box = () => container.querySelector<HTMLInputElement>('input[aria-label="Find in conversation"]')
const type = (value: string) => {
  const input = box()!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (key: string, shiftKey = false) =>
  act(() => { box()!.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })) })
const count = () => container.querySelector('[data-find-count]')?.textContent

it('opens only for the pane the keyboard is in', () => {
  render(rig(), false)
  openFind()
  expect(box()).toBeNull()
})

it('opens a find bar on the find request and focuses it', () => {
  render(rig())
  expect(box()).toBeNull()
  openFind()
  expect(box()).not.toBeNull()
  expect(document.activeElement).toBe(box())
})

it('counts matches in the transcript, including output the fold is hiding', () => {
  render(rig())
  expect(container.textContent).not.toContain('compiled the zebra module')
  openFind()
  type('zebra')
  // the message, the answer and the command's output
  expect(count()).toBe('1/3')
  expect(container.textContent).toContain('compiled the zebra module')
})

it('walks the matches with Enter and Shift+Enter, wrapping at the ends', () => {
  render(rig())
  openFind()
  type('zebra')
  press('Enter')
  expect(count()).toBe('2/3')
  press('Enter')
  press('Enter')
  expect(count()).toBe('1/3')
  press('Enter', true)
  expect(count()).toBe('3/3')
})

it('says so when nothing matches, and closes on Escape', () => {
  render(rig())
  openFind()
  type('giraffe')
  expect(count()).toBe('No results')
  press('Escape')
  expect(box()).toBeNull()
})

it.each(['the bar\'s arrows', 'the page'])('closes on Escape with the focus on %s, not only in its field', where => {
  render(rig())
  openFind()
  type('zebra')
  const target = where === 'the page' ? document.body : container.querySelector<HTMLButtonElement>('button[aria-label="Next match"]')!
  act(() => { target.focus(); target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(box()).toBeNull()
})

it('passes Escape on once the bar is closed', () => {
  render(rig())
  openFind()
  press('Escape')
  const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  act(() => { document.body.dispatchEvent(key) })
  expect(key.defaultPrevented).toBe(false)
})

it('puts the fold back when the bar closes', () => {
  render(rig())
  openFind()
  type('zebra')
  press('Escape')
  expect(container.textContent).not.toContain('compiled the zebra module')
})

it('opens on the words a search hit asked for, when the hit is opened after the request', () => {
  askFindIn(KEY, 'zebra')
  render(rig(), false)
  expect(box()?.value).toBe('zebra')
  expect(count()).toBe('1/3')
})

it('and when the conversation is already open', () => {
  render(rig(), false)
  expect(box()).toBeNull()
  act(() => askFindIn(KEY, 'zebra'))
  expect(box()?.value).toBe('zebra')
  expect(count()).toBe('1/3')
})

it('keeps the search pending while the old native pane is still mounted during a redirect', async () => {
  const store = rig()
  render(store, false, OTHER)
  act(() => askFindIn(OTHER, 'zebra', KEY))
  expect(box()).toBeNull()
  const segments = [OTHER, KEY].map(key => {
    const { runtime, id } = splitSessionKey(key)
    return { runtime, sessionId: id }
  })
  Object.assign(store.getSnapshot(), { conversationLineages: new Map([[KEY, { conversationId: 'chat', segments }]]) })
  store.readConversationSegment = vi.fn(async () => session())
  render(store, false, KEY)
  await act(async () => {})
  expect(box()?.value).toBe('zebra')
})

it('leaves a request for another conversation alone', () => {
  render(rig(), false)
  act(() => askFindIn(sessionKey('codex', sessionId('other')), 'zebra'))
  expect(box()).toBeNull()
})

it.each([false, true])('reveals a palette hit in the oldest segment despite colliding native IDs (already open: %s)', async alreadyOpen => {
  const store = rig()
  const oldest = { runtime: 'first', sessionId: sessionId('s-1') }
  const middle = { runtime: 'second', sessionId: sessionId('s-1') }
  const active = { runtime: 'codex', sessionId: sessionId('s-1') }
  const oldestKey = sessionKey(oldest.runtime, oldest.sessionId)
  const highlights = new Map<string, Set<Range>>()
  class Highlight extends Set<Range> { constructor(...ranges: Range[]) { super(ranges) } }
  vi.stubGlobal('CSS', { ...globalThis.CSS, highlights })
  vi.stubGlobal('Highlight', Highlight)
  Object.assign(store.getSnapshot(), { conversationLineages: new Map([[KEY, { conversationId: 'chat', segments: [oldest, middle, active] }]]) })
  store.readConversationSegment = vi.fn(async runtime => ({ ...session(), runtime }))
  if (alreadyOpen) {
    render(store, false)
    await act(async () => {})
    expect(store.readConversationSegment).toHaveBeenCalledTimes(1)
  }
  act(() => askFindIn(oldestKey, 'zebra'))
  render(store, false)
  await act(async () => {})
  expect(box()?.value).toBe('zebra')
  await vi.waitFor(() => expect(highlights.get('hd-find-active')?.values().next().value?.startContainer.parentElement
    ?.closest('[data-conversation-segment]')?.getAttribute('data-conversation-segment')).toBe(oldestKey))
  expect(store.readConversationSegment).toHaveBeenCalledWith(oldest.runtime, oldest.sessionId, expect.any(AbortSignal))
  expect(container.querySelectorAll('[aria-label="Edit this message"]')).toHaveLength(1)
  expect(container.querySelector('[data-turn="t-1"]')?.closest('[data-read-only-transcript]')).toBeNull()
  press('Escape')
  expect(box()).toBeNull()
  expect(highlights.has('hd-find')).toBe(false)
})


it('clears the bar, query and forced folds when a pane switches conversations', () => {
  const store = rig()
  render(store)
  openFind()
  type('zebra')
  expect(container.textContent).toContain('compiled the zebra module')
  render(store, true, OTHER)
  expect(box()).toBeNull()
  expect(container.textContent).not.toContain('compiled the zebra module')
  openFind()
  expect(box()?.value).toBe('')
})

it('replaces the previous find with a pending palette query on the new conversation', () => {
  const store = rig()
  render(store)
  openFind()
  type('giraffe')
  act(() => askFindIn(OTHER, 'zebra'))
  render(store, true, OTHER)
  expect(box()?.value).toBe('zebra')
  expect(count()).toBe('1/3')
})

it('unions highlights across panes and releases only an unmounted pane’s ranges', () => {
  const highlights = new Map<string, Set<Range>>()
  class Highlight extends Set<Range> { constructor(...ranges: Range[]) { super(ranges) } }
  vi.stubGlobal('CSS', { ...globalThis.CSS, highlights })
  vi.stubGlobal('Highlight', Highlight)
  const store = rig()
  const panes = (keys: readonly typeof KEY[]) => act(() => root.render(
    <StoreProvider store={store}><TopBarProvider>{keys.map(key => (
      <PaneProvider key={key} scope={{ paneId: key as never, view: { kind: 'conversation', session: key }, sessionKey: key }}>
        <KeyboardHereContext.Provider value={false}><Conversation
          onChooseProject={() => undefined} onSignIn={() => undefined} onOpenUsage={() => undefined} onOpenRuntimes={() => undefined}
        /></KeyboardHereContext.Provider>
      </PaneProvider>
    ))}</TopBarProvider></StoreProvider>,
  ))
  panes([KEY, OTHER])
  act(() => askFindIn(KEY, 'zebra'))
  expect(highlights.get('hd-find')?.size).toBe(3)
  act(() => askFindIn(OTHER, 'zebra'))
  expect(highlights.get('hd-find')?.size).toBe(6)
  expect(highlights.get('hd-find-active')?.size).toBe(2)
  const boxes = container.querySelectorAll<HTMLInputElement>('input[aria-label="Find in conversation"]')
  act(() => boxes[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(highlights.get('hd-find')?.size).toBe(6)
  expect(highlights.get('hd-find-active')?.size).toBe(2)
  panes([OTHER])
  expect(highlights.get('hd-find')?.size).toBe(3)
  expect(highlights.get('hd-find-active')?.size).toBe(1)
  press('Escape')
  expect(highlights.has('hd-find')).toBe(false)
  expect(highlights.has('hd-find-active')).toBe(false)
})

it.each(['404', 'false', 'null'])('finds %s in a completed tool’s folded structured result', async query => {
  const store = rig()
  const original = session()
  const structured = { ...original, turns: [{ ...original.turns[0], items: [{
    id: itemId('tool-json'), type: 'toolCall', tool: 'fetch', source: { kind: 'builtin' },
    status: 'completed', args: {}, result: [{ type: 'json', value: { statusCode: 404, success: false, empty: null } }],
  }] }] } as unknown as Session
  Object.assign(store.getSnapshot(), { sessions: new Map([[KEY, structured]]) })
  await act(async () => render(store))
  expect(container.textContent).not.toContain('statusCode')
  openFind()
  type(query)
  expect(count()).toBe('1/1')
  expect(container.textContent).toContain('statusCode')
  press('Escape')
  expect(container.textContent).not.toContain('statusCode')
})
