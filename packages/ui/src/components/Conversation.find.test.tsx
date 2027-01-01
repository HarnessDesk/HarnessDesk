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

// A count that nothing drawn bears out: what only the screen knows, such as a picture that loaded after all.
vi.mock('../lib/turn-words', async original => {
  const own = await original<typeof import('../lib/turn-words')>()
  return { ...own, countInTurn: ((turn, query, facts) => query === 'phantom' ? 1 : own.countInTurn(turn, query, facts)) satisfies typeof own.countInTurn }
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
    subscribe: () => () => {}, getSnapshot: () => snapshot, queueEdits: new Map(), workSubject: () => `session:${KEY}`,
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

it('keeps every reply in conversation find in a chat of one hundred turns', () => {
  const store = rig()
  const turns: Session['turns'] = Array.from({ length: 101 }, (_, index) => ({
    id: turnId(`short-turn-${index}`),
    startedAt: index + 1,
    status: 'completed',
    items: [{ id: itemId(`short-answer-${index}`), type: 'assistantMessage', text: `Answer word${index}.` }],
  }))
  Object.assign(store.getSnapshot(), { sessions: new Map([[KEY, { ...session(), turns }]]) })
  render(store)
  const transcript = container.querySelector('[data-live-transcript]')
  expect(transcript?.querySelectorAll('[data-conversation-segment][data-turn]')).toHaveLength(101)
  openFind()
  type('word0')
  expect(count()).toBe('1/1')
  type('word100')
  expect(count()).toBe('1/1')
})

const long = (count: number, items: (index: number) => Session['turns'][number]['items']): Session => ({ ...session(), turns: Array.from({ length: count }, (_, index) => ({
  id: turnId(`history-turn-${index}`), status: 'completed', items: items(index),
})) }) as unknown as Session
const says = (index: number, text: string) => ({ id: itemId(`history-answer-${index}`), type: 'assistantMessage' as const, text })
const openLong = (chat: Session, whenIdle: (callback: IdleRequestCallback) => number = () => 1): void => {
  // Unless a test idles, nothing is put in by itself: what is there was asked for.
  vi.stubGlobal('requestIdleCallback', whenIdle)
  vi.stubGlobal('cancelIdleCallback', () => {})
  const store = rig()
  Object.assign(store.getSnapshot(), { sessions: new Map([[KEY, chat]]) })
  render(store)
}
const drawn = () => container.querySelectorAll('[data-live-transcript] [data-conversation-segment][data-turn]').length
const until = (ok: () => void) => vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)) }); ok() })
const lastScrolled = () => (vi.mocked(Element.prototype.scrollIntoView).mock.contexts.at(-1) as HTMLElement | undefined)?.closest('[data-conversation-segment]')?.getAttribute('data-turn')

it('opens a long chat on its end, and has the turn a search hit names there at once', async () => {
  openLong(long(250, index => [says(index, `History answer ${index}.`)]))
  const tail = container.querySelector('[data-turn="history-turn-249"]')
  expect(tail).not.toBeNull()
  expect(drawn()).toBe(16)
  act(() => askFindIn(KEY, 'History answer 0.'))
  expect(count()).toBe('Searching…')
  await until(() => expect(count()).toBe('1/1'))
  await until(() => expect(lastScrolled()).toBe('history-turn-0'))
  expect(container.querySelector('[data-turn="history-turn-249"]')).toBe(tail)
  // The turn and those beside it, not the two hundred between.
  expect(drawn()).toBeLessThan(30)
})

it('counts a long chat without drawing it, and walks to a match in a turn that was never drawn', async () => {
  openLong(long(300, index => [says(index, index % 100 === 0 ? 'A zebra, and **one zebra** more.' : 'Nothing here.')]))
  openFind()
  type('zebra')
  await until(() => expect(count()).toBe('1/6'))
  await until(() => expect(lastScrolled()).toBe('history-turn-0'))
  expect(drawn()).toBeLessThan(30)
  press('Enter')
  expect(count()).toBe('2/6')
  press('Enter')
  expect(count()).toBe('3/6')
  expect(lastScrolled()).toBe('history-turn-100')
  press('Enter', true)
  press('Enter', true)
  press('Enter', true)
  // From the first to the last, round the ends.
  expect(count()).toBe('6/6')
  expect(lastScrolled()).toBe('history-turn-200')
})

it('counts a command\'s output in a turn that rests, and puts the count right by what the turn shows', async () => {
  openLong(long(200, index => index === 3
    ? [{ id: itemId('run'), type: 'command', command: 'pnpm build', cwd: '/repo', origin: 'agent', status: 'completed', actions: [], output: 'compiled the okapi module', exitCode: 0 }, says(index, 'Built.')] as never
    // A comment is in the text and not on the screen.
    : [says(index, index === 5 ? 'Plain. <!-- okapi --> [okapi]: https://example.com' : 'Nothing here.')]))
  openFind()
  type('okapi')
  await until(() => expect(count()).toMatch(/^1\/\d$/))
  expect(container.textContent).toContain('compiled the okapi module')
  const total = Number(count()!.split('/')[1])
  for (let step = 0; step < total + 1; step++) press('Enter')
  // Every match the bar offers was gone to, and none it cannot show is left in the count.
  const shown = container.querySelector('[data-turn="history-turn-5"][data-conversation-segment]')?.textContent?.match(/okapi/g)?.length ?? 0
  expect(count()?.split('/')[1]).toBe(String(1 + shown))
})

it('gives a turn that rests its words as its name, for a screen reader, and takes the name off when it wakes', () => {
  const idle: IdleRequestCallback[] = []
  openLong(long(200, index => [says(index, `History **answer** ${index}.`)]), callback => idle.push(callback))
  for (let step = 0; idle.length > 0 && step < 200; step++) act(() => idle.shift()!({ timeRemaining: () => 12, didTimeout: false }))
  const turn = () => container.querySelector('[data-turn="history-turn-3"][data-conversation-segment]')!
  expect(drawn()).toBe(200)
  expect(turn().getAttribute('role')).toBe('article')
  expect(turn().getAttribute('aria-label')).toBe('History answer 3.')
  expect(turn().textContent).toContain('History answer 3.')
  // Its block is one box, as tall as its turns.
  expect(turn().parentElement?.getAttribute('data-turns-count')).toBe('32')
  act(() => { window.dispatchEvent(new Event('beforeprint')) })
  expect(turn().hasAttribute('role')).toBe(false)
  expect(turn().hasAttribute('data-turn-resting')).toBe(false)
})

it.each([1, 250])('finds the words of a search hit in a chat of %i turns that arrive after it was opened', async turns => {
  const store = rig()
  const listeners = new Set<() => void>()
  let snapshot = { ...store.getSnapshot(), sessions: new Map([[KEY, { ...session(), turns: [] }]]) } as AppSnapshot
  Object.assign(store, { getSnapshot: () => snapshot, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } } })
  askFindIn(KEY, 'answer 0.')
  render(store)
  expect(box()?.value).toBe('answer 0.')
  act(() => {
    snapshot = { ...snapshot, sessions: new Map([[KEY, long(turns, index => [says(index, `History answer ${index}.`)])]]) } as AppSnapshot
    for (const listener of [...listeners]) listener()
  })
  await until(() => expect(count()).toBe('1/1'))
  await until(() => expect(lastScrolled()).toBe('history-turn-0'))
})

it('finds in a turn out of sight what only the turn itself says: its failure, a tool\'s, a tool\'s name, its plan', async () => {
  const chat = long(200, index => index === 3
    ? [{ id: itemId('call'), type: 'toolCall', tool: 'mcp__zoo__lookup_quokka', source: { kind: 'mcp', server: 'zoo' }, status: 'failed', args: {}, error: 'The wombat index is locked.' }, says(index, 'It failed.')] as never
    : [says(index, 'Nothing here.')])
  openLong({ ...chat, turns: chat.turns.map((turn, index) => index === 2 ? { ...turn, status: 'failed' as const, error: { message: 'The zebra gateway refused.' } }
    : index === 4 ? { ...turn, plan: [{ step: 'Paint the giraffe', status: 'pending' as const }] } : turn) })
  openFind()
  for (const [words, turn] of [['zebra gateway', 2], ['wombat index', 3], ['lookup_quokka', 3], ['giraffe', 4]] as const) {
    type(words)
    await until(() => expect([words, count()]).toEqual([words, '1/1']))
    await until(() => expect(lastScrolled()).toBe(`history-turn-${turn}`))
  }
})

it('has no match for a path the rows shorten, and wakes no turn to look for one', async () => {
  openLong(long(200, index => [{ id: itemId(`read-${index}`), type: 'toolCall', tool: 'Read', source: { kind: 'builtin' }, status: 'completed', args: { file_path: '/repo/src/cart.ts' }, result: [{ type: 'text', text: 'one' }] }, says(index, 'Read.')] as never))
  openFind()
  for (const words of ['/repo', 'file_path']) {
    type(words)
    await until(() => expect(count()).toBe('No results'))
  }
  expect(drawn()).toBe(16)
})

it('looks on turn by turn where a count was not borne out, lets the window in between, and says it is looking', async () => {
  openLong(long(140, index => [says(index, 'Nothing here.')]))
  openFind()
  type('phantom')
  let most = 0, was = drawn()
  const saw = new Set<string | null | undefined>()
  for (let step = 0; step < 4_000 && count() !== 'No results'; step++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    most = Math.max(most, drawn() - was)
    was = drawn()
    if (count() !== 'No results') saw.add(count())
  }
  // Every turn was looked at before it says so.
  expect(count()).toBe('No results')
  expect(drawn()).toBe(140)
  // What it had counted stands until a turn it went to has none of it.
  expect([...saw].filter(said => said !== '1/124')).toEqual(['Searching…'])
  expect([...saw].at(-1)).toBe('Searching…')
  // A few at a time, and never the whole chat in one go.
  expect(most).toBeLessThan(60)
})

it('goes to the next match of the turn it stands in after the reader has gone far away and the turn rests', async () => {
  const idle: IdleRequestCallback[] = []
  openLong(long(200, index => [says(index, index === 40 || index === 90 ? 'An okapi.\n\nThe okapi.\n\nOne okapi.' : 'Nothing here.')]), callback => idle.push(callback))
  openFind()
  type('okapi')
  await until(() => expect(count()).toBe('1/6'))
  // The reader is elsewhere: what is not in the view goes to rest.
  const box = Element.prototype.getBoundingClientRect
  const place = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('[data-live-transcript]')) return new DOMRect(0, 0, 800, 600)
    if (this.matches('[data-conversation-segment][data-turn]')) return new DOMRect(0, -90_000, 800, 100)
    return box.call(this)
  })
  for (let step = 0; step < 400 && (idle.length > 0 || step < 20); step++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, step < 2 ? 450 : 0)); idle.shift()?.({ timeRemaining: () => 12, didTimeout: false }) })
  }
  place.mockRestore()
  expect(container.querySelector('[data-turn="history-turn-40"][data-conversation-segment]')?.hasAttribute('data-turn-resting')).toBe(true)
  expect(count()).toBe('1/6')
  press('Enter')
  expect(count()).toBe('2/6')
  expect(lastScrolled()).toBe('history-turn-40')
})

it('says there is none once every turn was read', async () => {
  openLong(long(300, index => [says(index, `Answer ${index}.`)]))
  openFind()
  type('giraffe')
  expect(count()).toBe('Searching…')
  await until(() => expect(count()).toBe('No results'))
  expect(drawn()).toBe(16)
})

it('measures a folded prompt after the batch has mounted its Markdown answers', async () => {
  const scrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')!.get!
  const measured: boolean[] = []
  const spy = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    if (!this.matches('[data-slot="bubble-content"]')) return scrollHeight.call(this)
    measured.push(container.textContent?.includes('The zebra build is done.') ?? false)
    return 800
  })
  try {
    await act(async () => render(rig()))
    expect(measured).toContain(true)
    expect(measured).not.toContain(false)
    expect([...container.querySelectorAll('button')].some(button => button.textContent === 'Show all')).toBe(true)
  } finally {
    spy.mockRestore()
  }
})
