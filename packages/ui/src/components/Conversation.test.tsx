import { afterDismiss, emptyNoticePolicy, withMuted } from '../lib/notice-policy'
import { askFindIn } from '../lib/transcript-find'
import '../panels/builtins'
import { registerView, views } from '../panels/views'
import { FRAME } from '../design/frame'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionBrowserProfile, wrapContext, reduceSession, runtimeId, sessionId, sessionKey, turnId, itemId, type AgentEntry, type AgentEvent, type AgentTemplateInfo, type GoalView, type Session, type Turn, type UsageReport } from '@harnessdesk/protocol'

import { seatAgentKey } from '../lib/agents'
import { KeyboardHereContext, PaneProvider, StoreProvider } from '../state/context'
import { emptyWorkbench } from '../state/workbench'
import { AppStore, emptySnapshot, type AppSnapshot } from '../state/store'
import { sayOwnMessage } from '../lib/own-message'
import { Conversation } from './Conversation'
import { WELCOME_PITCH } from './FirstRunWelcome'
import styles from './Conversation.module.css'
import { TopBarProvider, TopBarOutlet, WorkDetailsOutlet } from '../panels/top-bar'
import * as harness from '../preview/harness'
import { FrameWall } from '../preview/frames-frame-wall'
import { invalidateInstalledAgents } from '../lib/first-run'

/**
 * What a conversation says when it has nothing to show.
 *
 * There are three of these and they are not interchangeable: a session that
 * has never been used, one whose messages the agent could not restore, and no
 * session at all. The middle one used to answer for all three — start a
 * session and the first thing it told you was that the agent could not restore
 * its messages, of which there were none. Nothing had failed; nothing had
 * happened yet.
 *
 * This file exists because that fix shipped verified by hand and by nothing
 * else. The component is large and most of it wants a live host; the empty
 * states do not, and they are where it is most likely to say something untrue.
 */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

// These body/data tests give their standalone bar enough measured title room.
// jsdom supplies neither flex geometry nor tokens; real fold widths are pinned
// by TopBar's measurement tests and frame-contract, not the body rig's viewport.
let restoreBarGeometry = () => {}
beforeEach(() => {
  const bounds = HTMLElement.prototype.getBoundingClientRect
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.matches('[data-topbar-title], [data-topbar="place"]') ? new DOMRect(0, 0, FRAME.bar.titleMin, FRAME.bar.height) : bounds.call(this)
  })
  const computed = getComputedStyle
  const token = vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((node, pseudo) => {
    const result = computed(node, pseudo)
    if (!node.matches('[data-slot="top-bar"]')) return result
    return new Proxy(result, { get(target, property) {
      if (property === 'getPropertyValue') return (name: string) => name === '--hd-bar-title-min'
        ? `${FRAME.bar.titleMin}px` : target.getPropertyValue(name)
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    } })
  })
  restoreBarGeometry = () => { token.mockRestore(); geometry.mockRestore() }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  try { act(() => root.unmount()); container.remove() }
  finally { restoreBarGeometry() }
})

// jsdom tracks the input modality but does not move focus for Tab.
const keyboardFocus = (element: HTMLElement) => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  element.focus()
}

const KEY = sessionKey('codex', sessionId('s-1'))

const session = (over: Partial<Session> = {}): Session =>
  ({
    id: sessionId('s-1'),
    runtime: 'codex',
    cwd: '/repo',
    status: { type: 'idle' },
    createdAt: 1_000,
    updatedAt: 1_000,
    turns: [],
    itemsLoaded: true,
    ...over,
  }) as Session

it('keeps a quiet in-progress reply in code until item completion or turn completion', () => {
  const turn = turnId('diagram-turn')
  const first = { type: 'assistantMessage' as const, id: itemId('diagram-one'), text: '```mermaid\nflowchart LR\nA --> B\n```' }
  const second = { ...first, id: itemId('diagram-two') }
  let current = session({ turns: [{ id: turn, status: 'inProgress', items: [first, second] } as Session['turns'][number]] })
  const show = () => render(rig(current).store)
  show()
  expect(container.querySelectorAll('[data-diagram-slot]')).toHaveLength(0)
  current = reduceSession(current, { type: 'item/completed', sessionId: current.id, turnId: turn, item: { ...first, completedAt: 1 } })
  show()
  expect(container.querySelectorAll('[data-diagram-slot]')).toHaveLength(1)
  current = reduceSession(current, { type: 'turn/completed', sessionId: current.id, turn: { ...current.turns[0]!, status: 'completed' } })
  show()
  expect(container.querySelectorAll('[data-diagram-slot]')).toHaveLength(2)
})

const rig = (
  one: Session | null,
  foldersGone: ReadonlyMap<string, string> = new Map(),
  over: Partial<AppSnapshot> = {},
) => {
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    foldersGone,
    workspace: { path: '/repo', name: 'repo', lastOpenedAt: 1 },
    runtimes: [
      {
        id: 'codex',
        // `name` is the registry's own; `presentation.name` is what the UI
        // shows. The composer reads the first and the transcript the second,
        // so a fixture with only one of them renders half the component.
        name: 'OpenAI Codex',
        presentation: { name: 'Codex' },
        capabilities: {},
      },
    ] as unknown as AppSnapshot['runtimes'],
    sessions: one ? new Map([[KEY, one]]) : new Map(),
    activeSessionKey: one ? KEY : null,
    ...over,
  } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    refreshWorkspaceGit: vi.fn(async () => {}),
    getSnapshot: () => snapshot, queueEdits: new Map(),
    transport: { request: vi.fn(async () => ({ run: null })) },
    workSubject: () => one ? `session:${KEY}` : 'draft:p1',
    send: vi.fn(),
    setOption: vi.fn(),
    notice: vi.fn(),
    // The verbs the transcript reaches for on mount. Named rather than
    // proxied, so a new one shows up as a missing function here — which is
    // the component telling this fixture it has grown a dependency.
    refreshTasks: vi.fn(),
    loadHistory: vi.fn(),
    resumeSession: vi.fn(),
    readSeatAgent: vi.fn(),
    // Not recorded — these fixtures never made any Agent declare an attachment.
    seatRecord: vi.fn(async () => null),
    readSeatAttachments: vi.fn(async () => null),
    loadAccounts: vi.fn(),
    agentCatalog: vi.fn(async () => []),
    acpRegistry: vi.fn(async () => ({ agents: [], fetchedAt: null })),
    addAgent: vi.fn(async () => null),
    checkRuntime: vi.fn(async () => {}),
    selectRuntime: vi.fn(async () => {}),
    loadDraftOptions: vi.fn(async () => {}),
    // The front door the ready empty pane opens, once its own project (this
    // session's folder) is known — an empty catalogue is enough to mount it.
    openFrontDoor: vi.fn(),
    closeFrontDoor: vi.fn(),
    flowCatalog: vi.fn(async () => []),
    agentsIn: vi.fn(async () => []),
    openGoal: vi.fn(),
    // The details panel asks which limits a conversation holds when it was announced none: this fixture has none to report.
    grantView: vi.fn(async () => null),
  } as unknown as AppStore
  return { store }
}

const render = (store: AppStore, key: string | null = KEY, props: Partial<React.ComponentProps<typeof Conversation>> = {}, keyboardHere: boolean | null = null): void => {
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TopBarProvider><PaneProvider
          scope={{
            paneId: 'p1',
            view: { kind: 'conversation', session: key as never },
            sessionKey: key as never,
          }}
        >
          <TopBarOutlet owner="p1" fallback={{ place: 'New session', more: () => null }} /><WorkDetailsOutlet owner="p1" />
          <KeyboardHereContext.Provider value={keyboardHere}><Conversation
            {...props}
            onChooseProject={() => undefined}
            onSignIn={() => undefined}
            onOpenUsage={() => undefined}
            onOpenRuntimes={props.onOpenRuntimes ?? (() => undefined)}
          /></KeyboardHereContext.Provider>
        </PaneProvider></TopBarProvider>
      </StoreProvider>,
    )
  })
}

it('keeps conversation times readable while a reply streams below a long history', async () => {
  const today = new Date()
  const past = new Date(2025, 6, 18, 12)
  const settled = Array.from({ length: 1_500 }, (_, index): Turn => ({
    id: turnId(`previous-${index}`),
    status: 'completed',
    // A few complete exchanges exercise the prompt and outline. Silent turns
    // keep the rest of the timestamp-heavy fixture cheap to render in jsdom.
    startedAt: index < 5 ? past.getTime() : undefined,
    items: index < 5 ? [
      { type: 'userMessage', id: itemId(`prompt-${index}`), content: [{ type: 'text', text: `Earlier request ${index}` }] },
      { type: 'assistantMessage', id: itemId(`answer-${index}`), text: 'Earlier reply' },
    ] : [],
    completedAt: index === 1_499 ? today.getTime() : past.getTime() + (index + 1) * 60_000,
  }))
  // Older records can contain a finite stamp beyond the range of Date.
  settled[5] = { ...settled[5]!, completedAt: 8_640_000_000_000_001 }
  const replyId = itemId('live-reply')
  const live: Turn = {
    id: turnId('live'), status: 'inProgress', startedAt: today.getTime(), items: [
      { type: 'userMessage', id: itemId('live-prompt'), content: [{ type: 'text', text: 'New request' }] },
      { type: 'assistantMessage', id: replyId, text: 'The reply' },
    ],
  }
  let current = session({ turns: [...settled, live] })
  const { store } = rig(current)
  let snapshot = store.getSnapshot()
  const listeners = new Set<() => void>()
  Object.assign(store, {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
  })
  const publish = (event: AgentEvent) => {
    current = reduceSession(current, event)
    snapshot = { ...snapshot, sessions: new Map([[KEY, current]]) }
    for (const listener of listeners) listener()
  }
  const localTime = (date: Date) => date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const expectedTimes = settled.map(turn => localTime(new Date(turn.completedAt!)))
  const olderPromptTime = `${past.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${localTime(past)}`
  const todayTime = localTime(today)
  const expectedPrompts = [...Array<string>(5).fill(olderPromptTime), todayTime]
  const times = () => [...container.querySelectorAll('[data-testid="turn-time"]')].map(node => node.textContent)
  const promptTimes = () => [...container.querySelectorAll('[data-part="prompt"] [data-slot="message-footer"] > span:last-child')].map(node => node.textContent)
  const outlineRows = () => [...document.querySelectorAll('[role="menuitem"]')].map(node => node.textContent)
  await act(async () => render(store))
  // It opens on its end, and puts nothing in above while the reply is written. Printing asks for all of it.
  expect(times()).toEqual(expectedTimes.slice(-times().length))
  expect(times().length).toBeLessThan(20)
  act(() => { window.dispatchEvent(new Event('beforeprint')) })
  expect(times()).toEqual(expectedTimes)
  expect(promptTimes()).toEqual(expectedPrompts)
  expect(container.querySelector('[data-slot="dialog-content"], [role="alertdialog"]')).toBeNull()
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Your messages"]')!.click())
  expect(outlineRows()).toHaveLength(expectedPrompts.length)
  for (const [index, row] of outlineRows().entries()) expect(row).toContain(expectedPrompts[index])

  // The locale methods create formatters internally, bypassing the JS constructor.
  const timeCalls = vi.spyOn(Date.prototype, 'toLocaleTimeString')
  const dateCalls = vi.spyOn(Date.prototype, 'toLocaleDateString')
  const formatter = vi.spyOn(Intl, 'DateTimeFormat')
  try {
    let answer = 'The reply'
    for (const text of [' is arriving', ' in pieces.']) {
      await act(async () => publish({
        type: 'item/delta', sessionId: current.id, turnId: live.id, itemId: replyId, delta: { kind: 'assistantText', text },
      }))
      answer += text
      expect(container.querySelector('[data-turn="live"][data-part="answer"]')?.textContent).toContain(answer)
      expect(times()).toEqual(expectedTimes)
      expect(promptTimes()).toEqual(expectedPrompts)
      expect(outlineRows()).toHaveLength(expectedPrompts.length)
      for (const [index, row] of outlineRows().entries()) expect(row).toContain(expectedPrompts[index])
    }
    await act(async () => publish({
      type: 'turn/completed', sessionId: current.id,
      turn: { ...current.turns.at(-1)!, status: 'completed', completedAt: today.getTime() },
    }))
    expect(times()).toEqual([...expectedTimes, todayTime])
    expect(container.querySelector('[data-slot="dialog-content"], [role="alertdialog"]')).toBeNull()
    expect({ times: timeCalls.mock.calls.length, dates: dateCalls.mock.calls.length, formatters: formatter.mock.calls.length })
      .toEqual({ times: 0, dates: 0, formatters: 0 })
  } finally {
    formatter.mockRestore()
    dateCalls.mockRestore()
    timeCalls.mockRestore()
  }
}, 20_000)

const expectNoticeBelowEmptyState = () => {
  const transcript = container.querySelector('[data-live-transcript]')
  const empty = transcript?.querySelector('[data-slot="conversation-empty-state"]')
  const notice = transcript?.querySelector('[data-turn^="notice:"]')
  expect(empty).not.toBeNull()
  expect(empty?.getAttribute('data-height')).toBe('content')
  // Empty-state height belongs to the reading pane, not the measured turn body.
  expect(empty?.parentElement === transcript).toBe(true)
  expect(notice).not.toBeNull()
  expect(empty!.compareDocumentPosition(notice!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
}

it('offers one decision for a turn refused at a spent account (#2378)', async () => {
  const now = Date.now()
  const message = 'You hit your spend cap set in your workspace. Increase your spend cap to continue.'
  const error = { code: 'credits', message } as const
  const turn: Turn = {
    id: turnId('refused'), status: 'inProgress', items: [
      { id: itemId('request'), type: 'userMessage', content: [{ type: 'text', text: 'Check the timeout path' }] },
    ],
  }
  const running = session({ turns: [turn] })
  const reported = reduceSession(running, { type: 'error', sessionId: running.id, error })
  const failed = reduceSession(reported, {
    type: 'turn/completed', sessionId: running.id, turn: { ...turn, status: 'failed', completedAt: now, error },
  })
  const resetsAt = now + 3_600_000
  const spent: UsageReport = {
    runtime: failed.runtime, account: 'dev@example.com', plan: null, credits: null, spend: null, reached: 'weekly', error: null,
    lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 100, windowMinutes: 10_080, resetsAt: resetsAt + 3_600_000 }],
    source: { kind: 'api', label: 'Account' }, fetchedAt: now, staleAfterMs: 60_000,
  }
  const workbench = emptyWorkbench()
  const { store } = rig(failed, new Map(), {
    preferencesLoaded: true, usage: [spent],
    workbench: { ...workbench, main: { ...workbench.main, focused: 'p1', root: { kind: 'pane', id: 'p1', view: { kind: 'conversation', session: KEY } } } },
    carryOnIncidents: new Map([[KEY, {
      incidentId: 'limit', runtime: failed.runtime, sessionId: failed.id, owner: 'chat', state: 'asked', cause: 'credits',
      from: { name: 'Codex' }, openedAt: now, resetsAt, choices: { wait: true }, others: [], alwaysScope: 'desk',
    }]]),
  })
  store.hostTime = () => ({ lowerMs: now, upperMs: now })
  render(store)
  await act(async () => {})
  expect(container.textContent).not.toContain(message)
  expect(container.textContent).toContain('Codex reached its usage limit.')
  expect(container.textContent).toContain('Wait until reset')
  expect(container.textContent).not.toContain('Codex is out of quota')
})

it('shows play findings in an individual conversation without a Team', async () => {
  const { store } = rig(session({ turns: [{ id: turnId('play'), status: 'completed', items: [
    { id: itemId('play'), type: 'userMessage', content: [{ type: 'text', text: 'Test the start button' }] },
  ] }] }))
  Object.assign(store.transport, { request: async (method: string) => method === 'finding/conversation' ? [{
    id: 'finding-a', title: 'Start does nothing', where: '/home', confidence: 'sure', tester: 'Tester',
    steps: 'Tap Start twice', commit: null, pictures: ['after'], consoleErrors: ['Start failed'], alsoSeenBy: [],
  }] : method === 'finding/picture' ? { name: 'After', url: 'data:image/png;base64,AAAA' } : { run: null } })
  await act(async () => render(store))
  const body = container.querySelector('[aria-label="Play findings"] [data-slot="row-body"]')
  expect(body?.textContent).toContain('Tap Start twice')
  expect(body?.querySelector('[data-slot="alert-description"]')?.textContent).toContain('Start failed')
  const preview = body?.querySelector('[data-slot="attachment-viewport"]')
  expect(preview?.querySelector('img[alt="After"]')).toBeTruthy()
  expect(preview?.nextElementSibling?.textContent).toContain('After')
  expect(preview?.nextElementSibling?.textContent).toContain('Show in Finder')
})

it('a session that has never been used is not reported as a broken one', () => {
  // `updatedAt === createdAt`: the host made it and nothing has happened since.
  render(rig(session()).store)

  expect(container.textContent).not.toContain('restore')
  expect(container.textContent).not.toContain('Nothing to show')
})

it('loads in the same column as every other empty state, clear of the composer', () => {
  render(rig(session(), new Map(), { loadingSessions: new Set([KEY]) } as Partial<AppSnapshot>).store)

  const empty = container.querySelector<HTMLElement>('[data-slot="conversation-empty-state"]')
  expect(empty?.textContent).toContain('Loading transcript')
  expect(empty?.dataset.direction).toBe('row')
  expect(empty?.dataset.height).toBe('pane')
  // The loading row and the empty states it can give way to share one parent
  // shape. Pane-filling empty states keep the word in place; notice-only
  // restores move the explanation up beside their notice.
  const column = empty?.parentElement
  expect(column?.dataset.slot).toBe('conversation-thread')
  expect(column?.dataset.inset).toBe('reading')
  expect(column?.style.padding).toContain('--composer-h')
})

it('uses the selected conversation name during a cold read and hides draft facts', () => {
  render(rig(null, new Map(), {
    history: [{ ...session({ title: 'Review the fixtures', cwd: '/target-project' }), archived: false }],
    loadingSessions: new Set([KEY]),
    workspace: { name: 'other-project', path: '/other-project', lastOpenedAt: 1 },
  }).store)

  expect(container.querySelector('[data-topbar-title]')?.textContent).toContain('Review the fixtures')
  expect(container.textContent).toContain('Loading transcript')
  expect(container.querySelector('[data-slot="composer"], [aria-label="Workspace facts"], [aria-label="Conversation facts"]')).toBeNull()
  expect(container.textContent).not.toContain('other-project')
})

it('says plainly when an agent could not restore a conversation that was used', () => {
  // Used — `updatedAt` moved — and yet no turns came back. That is the case
  // the sentence was written for: an agent with no serving store, and no host
  // copy either.
  render(rig(session({ updatedAt: 9_000 })).store)

  expect(container.textContent).toContain('Nothing to show')
  expect(container.textContent).toContain('Codex')
  expect(container.textContent).toContain('restore')
})

it('keeps the opening pitch above a notice-only conversation', () => {
  const id = sessionId('s-1')
  const withNotice = reduceSession(session(), { type: 'notice', sessionId: id, class: 'conversation', level: 'warning', message: 'No tools declared', id: 'tools-1' })
  render(rig(withNotice).store)

  expect(container.textContent).toContain('What should we build?')
  expect(container.textContent).toContain('No tools declared')
  expectNoticeBelowEmptyState()
})

it('keeps a saved conversation identity visible when its runtime is absent', () => {
  const runtime = runtimeId('synthetic-missing')
  const saved = session({
    runtime,
    title: 'Judge the storefront layout',
    turns: [],
    itemsLoaded: false,
  })
  const { store } = rig(null)
  const key = sessionKey(runtime, saved.id)
  Object.assign(store.getSnapshot(), {
    sessions: new Map([[key, saved]]),
    activeSessionKey: key,
  })

  render(store, key)

  expect(container.textContent).toContain('Judge the storefront layout')
  expect(container.textContent).toContain('This agent was removed from HarnessDesk')
  expect(container.textContent).toContain('Settings › Runtimes')
  expect(container.textContent).not.toContain('What should we build?')
  expect(container.textContent).not.toContain('Waiting for the runtime')
  expect(container.querySelector('textarea')).toBeNull()
})

it('keeps the restore explanation above a notice-only conversation', () => {
  const id = sessionId('s-1')
  const withNotice = reduceSession(session({ updatedAt: 9_000 }), { type: 'notice', sessionId: id, class: 'conversation', level: 'warning', message: 'No tools declared', id: 'tools-1' })
  render(rig(withNotice).store)

  expect(container.textContent).toContain('Nothing to show')
  expect(container.textContent).toContain('restore')
  expect(container.textContent).toContain('No tools declared')
  expectNoticeBelowEmptyState()
})

it.each([
  ['unavailable', 'The agent could not start. Check the runtime in Settings, then reopen this conversation.', {
    healthByRuntime: { codex: { state: 'unavailable', message: 'The agent could not start.' } },
  }],
  ['signed out', 'Sign in to Codex', {
    accountsByRuntime: { codex: { accounts: [], signInMethods: [] } },
  }],
  ['blocked', 'Usage limit reached', {
    limits: { reached: 'rate_limit_reached', windows: [] },
  }],
] as const)('keeps the %s explanation above a notice-only conversation', (_state, title, over) => {
  const withNotice = reduceSession(session(), {
    type: 'notice', sessionId: sessionId('s-1'), class: 'conversation',
    level: 'warning', message: 'No tools declared', id: 'tools-1',
  })
  const { store } = rig(withNotice)
  const base = store.getSnapshot()
  render(rig(withNotice, new Map(), {
    ...over,
    activeRuntime: base.runtimes[0]!.id,
    runtimes: [{
      ...base.runtimes[0]!,
      capabilities: { ...base.runtimes[0]!.capabilities, account: true, metered: true },
    }],
  } as Partial<AppSnapshot>).store)

  expect(container.textContent).toContain(title)
  expectNoticeBelowEmptyState()
})

it('shows the transcript once there is one, and neither empty state', () => {
  render(
    rig(
      session({
        updatedAt: 9_000,
        turns: [
          {
            id: turnId('t-1'),
            status: 'completed',
            items: [{ id: itemId('i-1'), type: 'assistantMessage', text: 'the refill is in ms' }],
          },
        ],
      }),
    ).store,
  )

  expect(container.textContent).toContain('the refill is in ms')
  expect(container.textContent).not.toContain('Nothing to show')
})

it('with no session at all, offers the opening pitch rather than a failure', () => {
  render(rig(null).store, null)

  expect(container.textContent).not.toContain('Nothing to show')
  expect(container.textContent).not.toContain('restore')
})

it('keeps one short draft pitch with a chosen project', () => {
  const { store } = rig(null, new Map(), {
    workspace: { path: '/work/storefront', name: 'storefront', lastOpenedAt: 1 },
  })
  render(store, null)

  expect(container.textContent).toContain('Describe a task.')
  expect(container.textContent).not.toContain('Pick a project folder')
})

it('a draft whose first message is making its conversation says so, and holds the next send', () => {
  const { store } = rig(null, new Map(), {
    workspace: { path: '/work/storefront', name: 'storefront', lastOpenedAt: 1 },
    draftsStarting: new Map([[0, { text: 'Write a haiku about rain.' }]]),
  })
  render(store, null)

  expect(container.textContent).toContain('Starting the session…')
  expect(container.textContent).not.toContain('What should we build?')
  expect(container.querySelector<HTMLTextAreaElement>('textarea')!.placeholder).toBe('Starting the session — you can keep typing')
})

it('skips fast startup steps and holds a named step for half a second while startup continues', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    const { store } = rig(null)
    const draw = (stage: 'git' | 'worktree' | 'agent' | 'send') => {
      Object.assign(store.getSnapshot(), { draftsStarting: new Map([[0, { text: 'Fix the parser', stage }]]) })
      render(store, null)
    }
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    const status = () => container.querySelector('[aria-label="Starting the session"]')?.textContent
    draw('git')
    expect(status()).toContain('Starting the session…')
    await wait(400)
    draw('worktree')
    await wait(999)
    expect(status()).toContain('Starting the session…')
    expect(status()).not.toContain('Checking the project…')
    await wait(1)
    expect(status()).toContain('Writing the worktree’s files…')
    await wait(50)
    draw('agent')
    await wait(449)
    expect(status()).toContain('Writing the worktree’s files…')
    await wait(1)
    expect(status()).toContain('Starting the session…')
    await wait(550)
    expect(status()).toContain('Starting the agent…')
    draw('send')
    await wait(1_000)
    expect(status()).toContain('Sending your message…')
  } finally { vi.useRealTimers() }
})

it('a draft starting shows the message it sent, not an empty pane', () => {
  const { store } = rig(null, new Map(), {
    workspace: { path: '/work/storefront', name: 'storefront', lastOpenedAt: 1 },
    draftsStarting: new Map([[0, { text: 'Write a haiku about rain.' }]]),
  })
  render(store, null)

  expect(container.querySelector('[data-message-actions="user"]')).not.toBeNull()
  expect(container.textContent).toContain('Write a haiku about rain.')
})

it('a new conversation whose agent has not taken the first message shows it as sent, never the welcome', () => {
  const { store } = rig(session(), new Map(), {
    firstSends: new Map([[KEY, { text: 'Reply with just the word apple.' }]]),
  })
  render(store)

  expect(container.textContent).toContain('Reply with just the word apple.')
  expect(container.textContent).toContain('Starting the session…')
  expect(container.textContent).not.toContain('What should we build?')
})

it('a first message that is only a picture shows the picture while its session starts', () => {
  const { store } = rig(session(), new Map(), {
    firstSends: new Map([[KEY, { text: '', attached: [{ type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=', name: 'Pasted image' }] }]]),
  })
  render(store)

  expect(container.querySelector('img[src^="data:image/png"]')).not.toBeNull()
  expect(container.textContent).toContain('Starting the session…')
})

it('a message that waits for the agent to end its earlier session is shown as sent, and says what it waits for', () => {
  const sent = new Map([[KEY, { text: 'What is in this folder?', after: new Set<string>() }]])
  const before = { ...session(), turns: [{ id: turnId('t1'), status: 'completed', items: [{ type: 'assistantMessage', id: itemId('a1'), text: 'Earlier answer.' }] }] } as unknown as Session
  render(rig({ ...before, status: { type: 'idle', endingEarlier: true } }, new Map(), { waitingSends: sent }).store)
  expect(container.textContent).toContain('Earlier answer.')
  expect(container.textContent).toContain('What is in this folder?')
  expect(container.textContent).toContain('Waiting for Codex to end its session from before the folder changed. Your message goes then, within about a minute.')
  expect(container.querySelector('[data-slot="spinner"]')).toBeNull()

  render(rig(before, new Map(), { waitingSends: sent }).store)
  expect(container.textContent).toContain('What is in this folder?')
  expect(container.textContent).toContain('Starting the session…')
  expect(container.textContent).not.toContain('Waiting for Codex')
})

it('a conversation whose earlier messages could not be restored shows the one that waits, not that there is nothing', () => {
  render(rig({ ...session(), createdAt: 1, updatedAt: 2, itemsLoaded: true, status: { type: 'idle', endingEarlier: true } }, new Map(),
    { waitingSends: new Map([[KEY, { text: 'What is in this folder?', after: new Set<string>() }]]) }).store)
  expect(container.textContent).toContain('What is in this folder?')
  expect(container.textContent).toContain('Waiting for Codex to end its session')
  expect(container.textContent).not.toContain('Nothing to show')
})

it('an empty conversation with nothing on its way still opens on the welcome', () => {
  render(rig(session(), new Map(), { firstSends: new Map() }).store)
  expect(container.textContent).not.toContain('Starting the session…')
})

it('a ready, empty pane whose folder is known offers to start with a team there', async () => {
  const { store } = rig(session())
  render(store)

  const start = [...container.querySelectorAll('button')].find((one) => one.textContent?.trim().startsWith('Start with a team'))!
  await act(async () => start.click())

  expect(store.openFrontDoor).toHaveBeenCalledWith({ kind: 'project', root: '/repo' }, undefined)
})

it('uses the page role’s own weight for the empty conversation title', () => {
  render(rig(session()).store)
  const title = container.querySelector('[data-slot="conversation-empty-state"] [data-role="page"]')!
  expect(title.textContent).toBe('What should we build?')
  expect(title.classList.contains('font-semibold')).toBe(true)
  expect(title.hasAttribute('data-weight')).toBe(false)
})

it('with no session at all — no folder to read a catalogue from — offers no team action', () => {
  render(rig(null).store, null)
  expect([...container.querySelectorAll('button')].some((one) => one.textContent?.trim().startsWith('Start with a team'))).toBe(false)
})

it('carries the window’s own controls whenever the sidebar is not standing beside it', () => {
  const { store } = rig(session())
  const base = store.getSnapshot()
  const toggle = (): Element | null => container.querySelector('header button[aria-label="Show sidebar"]')
  const draw = (snapshot: AppSnapshot, paneId: string): void => {
    act(() => {
      root.render(
        <StoreProvider store={{ ...store, getSnapshot: () => snapshot } as unknown as AppStore}>
          <TopBarProvider><TopBarOutlet owner={snapshot.layout.focused} fallback={{ place: 'New session', more: () => null }} /><PaneProvider
            scope={{ paneId: paneId as never, view: { kind: 'conversation', session: KEY as never }, sessionKey: KEY as never }}
          >
            <Conversation
              onChooseProject={() => undefined}
              onSignIn={() => undefined}
              onOpenUsage={() => undefined}
              onOpenRuntimes={() => undefined}
            />
          </PaneProvider></TopBarProvider>
        </StoreProvider>,
      )
    })
  }
  const middle = base.layout.focused

  // A column beside the header carries them itself.
  draw(base, middle)
  expect(toggle()).toBeNull()

  /* A narrow window never gives the sidebar a column: it floats, and closed it
     is reached from here or not at all — however the column was last left. */
  const narrow = { ...base, narrowWindow: true }
  draw(narrow, middle)
  expect(toggle()).not.toBeNull()

  // The middle's own header only: a member's column in a room, or a
  // conversation docked beside the middle, is not the window's top row.
  draw(narrow, `${middle}:${KEY}`)
  expect(toggle()).toBeNull()
})

it('draft and conversation keep the fixed browser door and More in the shell', () => {
  for (const one of [null, session()]) {
    render(rig(one).store, one ? KEY : null)
    expect(container.querySelector('header button[aria-label="Browser"]')).not.toBeNull()
    expect(container.querySelector('header button[aria-label="More"]')).not.toBeNull()
    expect(container.querySelector('header button[aria-label="Browser"]')?.hasAttribute('data-folds')).toBe(false)
  }
})

it('folder facts remain readable in Details when the shell title folds', () => {
  render(rig(session()).store)
  const facts = container.querySelector('[aria-label="Workspace facts"]')!
  const folder = [...facts.querySelectorAll('[data-slot="summary-item"]')].find(one => one.querySelector('dt')?.textContent === 'Folder')!
  expect(folder.querySelector('[data-slot="summary-value"]')?.textContent).toBe('repo')
  expect(folder.getAttribute('title')).toBe('/repo')
  expect(container.querySelector('header [aria-label="Conversation status"]')).toBeNull()
})

it('the empty pane’s Sign in names this pane’s agent, not the default', () => {
  // A member column for an agent that needs a sign-in, while the desk's
  // default is a different, signed-in agent: the button must open the
  // sign-in for *this* pane's agent.
  const onSignIn = vi.fn()
  const { store } = rig(session())
  const base = store.getSnapshot()
  const snapshot = {
    ...base,
    runtimes: [
      { ...(base.runtimes[0] as object), capabilities: { account: true } },
      { id: 'claude-code', name: 'Claude Code', presentation: { name: 'Claude' }, capabilities: { account: true } },
    ],
    activeRuntime: 'claude-code',
    accountsByRuntime: {
      codex: { accounts: [], signInMethods: [{ id: 'chatgpt', label: 'Sign in with ChatGPT', flow: 'browser' }] },
      'claude-code': { accounts: [{ kind: 'oauth', label: 'olivia@acme.dev' }], signInMethods: [] },
    },
    healthByRuntime: { codex: { state: 'ready' }, 'claude-code': { state: 'ready' } },
  } as unknown as AppSnapshot
  const scoped = { ...store, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={scoped}>
        <PaneProvider scope={{ paneId: 'p1', view: { kind: 'conversation', session: KEY as never }, sessionKey: KEY as never }}>
          <Conversation onChooseProject={() => undefined} onSignIn={onSignIn} onOpenUsage={() => undefined} onOpenRuntimes={() => undefined} />
        </PaneProvider>
      </StoreProvider>,
    )
  })
  expect(container.textContent).toContain('Sign in to Codex')
  const button = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Sign in')
  if (!button) throw new Error('no Sign in button')
  expect(button.getAttribute('data-variant')).toBe('default')
  expect(button.className).not.toContain('h-auto')
  act(() => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  expect(onSignIn).toHaveBeenCalledWith('codex')
})

/**
 * The folder a conversation ran in has been deleted.
 *
 * The transcript is whole — the host serves its own copy when the agent
 * cannot — so the pane is not broken, it is read-only, and the composer is
 * the thing that has to go: a box that invites a message nothing can deliver
 * is the lie this replaces (#127).
 */
it('puts the reason where the composer would be, in the agent’s own words', () => {
  const said = 'Codex cannot open this conversation: its folder no longer exists (/repo).'
  render(rig(session({ updatedAt: 9_000 }), new Map([['/repo', said]])).store)

  expect(container.textContent).toContain('folder is gone')
  expect(container.textContent).toContain('Codex cannot open this conversation: its folder no longer exists (')
  const refusal = [...container.querySelectorAll('[data-slot="alert-description"]')].find(one => one.textContent?.includes('folder no longer exists'))!
  expect(refusal.textContent).not.toContain('/repo')
  expect(refusal.querySelector('[title="/repo"] .sr-only')?.textContent).toBe('repo')
  const folderFact = [...container.querySelectorAll('[data-slot="summary-item"]')].find(one => one.querySelector('dt')?.textContent === 'Folder')!
  expect(folderFact.querySelector('[data-slot="summary-value"]')?.textContent).toBe('repo')
  expect(folderFact.getAttribute('title')).toBe('/repo')
  expect(container.textContent).toContain('Open a copy in another folder')
  expect(container.textContent).toContain('Archive')
  // Nothing to type into: there is nowhere for it to go.
  expect(container.querySelector('textarea')).toBeNull()
})

it('leaves the composer alone when the folder is where it always was', () => {
  render(rig(session({ updatedAt: 9_000 })).store)

  expect(container.textContent).not.toContain('folder is gone')
  expect(container.querySelector('textarea')).not.toBeNull()
})

it('says the folder changed where the message box was, for a conversation whose folder is another one now', () => {
  const one = session({ cwd: '/repo' })
  const row = { ...one, folderBinding: { path: '/repo', identity: '1:1:1' }, folderGone: true, folderReplaced: true }
  render(rig(one, new Map(), { history: [row], historyIdentity: [row] }).store)
  expect(container.textContent).toContain('Folder changed')
  expect(container.textContent).toContain('Open it again to use it.')
  expect(container.textContent).not.toContain('folder is gone')
  expect(container.querySelector('textarea')).toBeNull()
})

it('says so too where the agent still has the conversation open, since its replies are refused', () => {
  const one = session({ cwd: '/repo' })
  const row = { ...one, folderBinding: { path: '/repo', identity: '1:1:1' }, folderGone: true, folderReplaced: true }
  render(rig(one, new Map(), { history: [row], historyIdentity: [row], retainedFolderSessions: new Set([sessionKey(one.runtime, one.id)]) }).store)
  expect(container.textContent).toContain('Folder changed')
  expect(container.querySelector('textarea')).toBeNull()
})

it('opens again the saved project that holds the folder it names, not the main folder of another repository', () => {
  const one = session({ cwd: '/p' })
  const row = { ...one, folderBinding: { path: '/p', identity: '1:1:1' }, folderGone: true, folderReplaced: true, repo: { root: '/main', worktree: true } }
  const saved = (path: string) => ({ path, realPath: path, name: path.slice(1), lastOpenedAt: 1 })
  const { store } = rig(one, new Map(), { history: [row], historyIdentity: [row], workspaces: [saved('/main'), saved('/p')] })
  const open = vi.fn(async () => true)
  Object.assign(store, { openWorkspace: open })
  render(store)
  act(() => [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Open again')!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith('/p', { chosen: true, staysOn: sessionKey(one.runtime, one.id) })
})

it('keeps the captured folder editable while the old spelling is missing, including a resume without its binding', () => {
  const raw = '/saved/project', physical = '/physical/beta'
  const one = session({ cwd: raw })
  const row = { ...one, folderBinding: { path: physical, identity: 'beta' }, folderGone: false }
  render(rig(one, new Map([[raw, 'The old alias disappeared.']]), { history: [row], historyIdentity: [row] }).store)
  expect(container.querySelector('textarea')).not.toBeNull()
  expect(container.textContent).not.toContain('folder is gone')
})

it('makes only the chat in the missing directory read-only when its pathname has been reused', () => {
  const path = '/selected/project'
  const original = session({ cwd: path, folderBinding: { path, identity: 'old' } })
  const replacement = { ...original, id: sessionId('new'), folderBinding: { path, identity: 'new' }, folderGone: false }
  const rows = [{ ...original, folderGone: true }, replacement]
  render(rig(original, new Map(), { history: rows, historyIdentity: rows }).store)
  expect(container.textContent).toContain('folder is gone')
  expect(container.textContent).not.toContain('other conversation')
  expect(container.querySelector('textarea')).toBeNull()
})

it('a conversation seated as an Agent is headed by it — once, while its title is the Agent’s name', () => {
  const settings = { cwd: '/repo', model: 'gpt-5.6-sol', agent: 'code-reviewer', briefDigest: 'd', ceiling: { level: 'edit' as const, hold: 'asked' as const }, seatLabel: 'Codex', passedOver: [] }
  const entry = { id: 'code-reviewer', origin: 'builtin', path: '/app/agents/code-reviewer/AGENT.md', digest: 'd', shadows: [], problems: [], definition: { id: 'code-reviewer', name: 'Code reviewer', ceiling: 'edit', ceilingFrom: 'permission', answers: [], produces: [], skills: [], mcp: [], prefer: [], brief: '' } } as AgentEntry
  const over = { seatAgents: new Map([[seatAgentKey('/repo', 'code-reviewer'), entry]]) }
  const header = (): string => container.querySelector('header')?.textContent ?? ''

  render(rig(session({ title: 'Checkout review', settings }), new Map(), over).store)
  expect(header()).toContain('Code reviewer · Checkout review')

  render(rig(session({ title: 'Code reviewer', settings }), new Map(), over).store)
  expect(header()).toContain('Code reviewer')
  expect(header()).not.toContain('Code reviewer · Code reviewer')
})

it('a plain conversation’s header is unchanged, and asks nothing about an Agent', () => {
  const { store } = rig(session({ title: 'Checkout review' }))
  render(store)
  expect(container.querySelector('header')?.textContent).toContain('Checkout review')
  expect(store.readSeatAgent).not.toHaveBeenCalled()
})

it('Details reports the recorded held or asked ceiling, and leaves unknown facts unknown', () => {
  render(rig(session({ settings: { cwd: '/repo', model: 'gpt-5.6', agent: 'reviewer', ceiling: { level: 'read', hold: 'held' }, ceilingNote: 'Read-only sandbox; anything past it asks you' } })).store)
  const ceiling = () => [...container.querySelectorAll<HTMLButtonElement>('section[aria-label="Conversation"] [data-slot="tool-fold"] button')].find(one => /Held/i.test(one.textContent ?? ''))
  expect(ceiling()?.textContent).toContain('Read')
  expect(ceiling()?.textContent).toContain('Held')
  expect(ceiling()?.textContent).not.toContain('Asked')
  expect(ceiling()?.title).toContain('Read-only sandbox')
  expect(ceiling()!.getAttribute('aria-expanded')).toBe('false')
  expect(container.textContent).not.toContain('Read-only sandbox')
  act(() => ceiling()!.click())
  expect(container.textContent).toContain('Held: Read-only sandbox')
  expect(container.querySelector('header [data-ceiling]')).toBeNull()
  render(rig(session({ settings: { cwd: '/repo', model: 'gpt-5.6', agent: 'writer', ceiling: { level: 'edit', hold: 'asked' } } })).store)
  expect(ceiling()?.textContent).toContain('Edit')
  expect(ceiling()?.textContent).toContain('Asked, not held')
  expect(ceiling()?.title).toContain('Asked, not held')
  if (ceiling()!.getAttribute('aria-expanded') === 'false') act(() => ceiling()!.click())
  expect(container.textContent).toContain("The desk's own tools still refuse anything above it.")
  render(rig(session({ settings: { cwd: '/repo', model: 'gpt-5.6' } })).store)
  expect(ceiling()).toBeUndefined()
  expect(container.textContent).not.toContain('Permission ceiling not reported')
})

it('the conversation’s menu offers Save as an Agent…', () => {
  render(rig(session()).store)
  act(() => container.querySelector<HTMLButtonElement>('header button[aria-label="More"]')?.click())
  const item = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((one) =>
    one.textContent?.startsWith('Save as an Agent…'),
  )
  if (!item) throw new Error('no Save as an Agent… in the menu')
  act(() => item.click())
  expect(document.body.querySelector('[role="dialog"][aria-label="Save as an Agent"]')).not.toBeNull()
})

/**
 * A wrapped Team's conversations are its record, and the host refuses to
 * compact one. The menu must not offer a row that can only fail: it says why,
 * in the reason every other refused control gives, and a conversation outside
 * the Team keeps it.
 */
const compacting = [
  { id: 'codex', name: 'OpenAI Codex', presentation: { name: 'Codex' }, capabilities: { compaction: true } },
] as unknown as AppSnapshot['runtimes']

it('a chat whose worktree is gone refuses Undo and a review from the menu, and says why', () => {
  const rollback = vi.fn(async () => {})
  const turn = { id: turnId('t1'), status: 'completed', items: [] } as unknown as Session['turns'][number]
  const { store } = rig(session({ turns: [turn] }), new Map([['/repo', 'This conversation’s folder is gone.']]), {
    runtimes: [{ id: 'codex', name: 'OpenAI Codex', presentation: { name: 'Codex' }, capabilities: { undo: true } }] as unknown as AppSnapshot['runtimes'],
  })
  Object.assign(store, { rollback })
  render(store)
  act(() => container.querySelector<HTMLButtonElement>('header button[aria-label="More"]')?.click())
  for (const label of ['Undo the last turn', 'Request independent review…']) {
    const row = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent?.startsWith(label))
    if (!row) throw new Error(`no ${label} in the menu`)
    expect(row.getAttribute('aria-disabled')).toBe('true')
    expect(row.textContent).toContain('This chat’s folder is gone')
    act(() => row.click())
  }
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
})

/** One wrapped Team whose receipt kept these conversations. */
const wrappedTeam = (...kept: readonly string[]): ReadonlyMap<string, GoalView> =>
  new Map([['record', {
    goal: { state: 'wrapped' },
    members: [],
    receipt: { members: kept.map((id) => ({ session: { runtime: 'codex', sessionId: id } })), answers: [] },
  } as unknown as GoalView]])

const compactRow = (): HTMLButtonElement | undefined => {
  act(() => container.querySelector<HTMLButtonElement>('header button[aria-label="More"]')?.click())
  return [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((one) =>
    one.textContent?.startsWith('Compact now'),
  )
}

it('the conversation’s menu cannot compact a wrapped Team’s conversation — it says why and sends nothing', () => {
  const compact = vi.fn(async () => {})
  const { store } = rig(session(), new Map(), { runtimes: compacting, goals: wrappedTeam('s-1') })
  Object.assign(store, { compact })
  render(store)

  const row = compactRow()
  if (!row) throw new Error('no Compact now in the menu')
  expect(row.getAttribute('aria-disabled')).toBe('true')
  expect(row.title).toBe('This Team is wrapped')
  expect(row.textContent).toContain('This Team is wrapped')
  expect(row.textContent).not.toContain('Summarise older turns')
  act(() => row.click())
  expect(compact).not.toHaveBeenCalled()
})

it('the conversation’s menu still compacts one outside a wrapped Team — the pane’s own, not the window’s focused one', () => {
  const compact = vi.fn(async () => {})
  // The window's focus is on a conversation a wrapped Team kept; this pane
  // shows another, which is nobody's record.
  const focused = sessionKey('codex', sessionId('s-2'))
  const { store } = rig(session(), new Map(), {
    runtimes: compacting,
    goals: wrappedTeam('s-2'),
    activeSessionKey: focused,
    sessions: new Map([[KEY, session()], [focused, session({ id: sessionId('s-2') })]]),
  })
  Object.assign(store, { compact })
  render(store)

  const row = compactRow()
  if (!row) throw new Error('no Compact now in the menu')
  expect(row.disabled).toBe(false)
  expect(row.title).toBe('Summarise older turns to free up context.')
  act(() => row.click())
  expect(compact).toHaveBeenCalledWith(KEY)
})

/**
 * Two of MessageScroller's rules this transcript adopted (see the PR notes):
 * a link's own click, and a selection landing inside the transcript, both
 * release the pin the same way scrolling away from the bottom already does
 * — so a streamed token cannot yank the reader off what they just clicked or
 * started reading. `scrollHeight`/`clientHeight` stay 0 in jsdom, so this
 * reaches the same "no distance to the bottom" branch `onScroll` does; only
 * the release itself, via `pinned`, is what these check, through whether
 * "Jump to latest" appears.
 */
const jumpToLatest = (): HTMLButtonElement | undefined =>
  [...container.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Jump to latest')

const transcriptSession = (): Session =>
  session({
    updatedAt: 9_000,
    turns: [
      {
        id: turnId('t-1'),
        status: 'completed',
        items: [{ id: itemId('i-1'), type: 'assistantMessage', text: 'see the log for details' }],
      },
    ],
  })

it('follows transcript and dock geometry changes until the reader scrolls up', () => {
  const resize: (() => void)[] = []
  vi.stubGlobal('ResizeObserver', class {
    active = false
    constructor(callback: ResizeObserverCallback) { resize.push(() => {if (this.active) callback([], this as unknown as ResizeObserver)}) }
    observe() { this.active = true }
    disconnect() { this.active = false }
    unobserve() {}
  })
  try {
    render(rig(transcriptSession()).store)
    const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
    let height = 800
    Object.defineProperties(scroll, {scrollHeight:{get:() => height}, clientHeight:{get:() => 400}})
    act(() => resize.forEach(callback => callback()))
    expect(scroll.scrollTop).toBe(800)
    height = 1000
    act(() => resize.forEach(callback => callback()))
    expect(scroll.scrollTop).toBe(1000)
    // A real reader scroll, rather than the delayed event from our own write.
    delete scroll.dataset.autoscrolling
    act(() => {scroll.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -100 })); scroll.scrollTop = 100; scroll.dispatchEvent(new Event('scroll', {bubbles:true}))})
    expect(jumpToLatest()).toBeDefined()
    height = 1200
    act(() => resize.forEach(callback => callback()))
    expect(scroll.scrollTop).toBe(100)
  } finally { vi.unstubAllGlobals() }
})

it('a click on a link inside the transcript releases the pin', () => {
  render(rig(transcriptSession()).store)
  expect(jumpToLatest()).toBeUndefined()

  const scrollEl = container.querySelectorAll('[data-slot="conversation-thread"]')[0]!
  const link = document.createElement('a')
  link.href = '#'
  link.textContent = 'the log'
  scrollEl.appendChild(link)
  act(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true })))

  expect(jumpToLatest()).not.toBeUndefined()
})

it('a selection landing inside the transcript releases the pin', () => {
  render(rig(transcriptSession()).store)
  expect(jumpToLatest()).toBeUndefined()

  const scrollEl = container.querySelectorAll('[data-slot="conversation-thread"]')[0]!
  const text = document.createTreeWalker(scrollEl, NodeFilter.SHOW_TEXT).nextNode()
  if (!text) throw new Error('no text node in the transcript to select')
  const range = document.createRange()
  range.selectNodeContents(text)
  const selection = window.getSelection()
  if (!selection) throw new Error('jsdom gave no Selection to work with')
  act(() => {
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })

  expect(jumpToLatest()).not.toBeUndefined()
})

it('a collapsed selection (a plain click) does not release the pin', () => {
  render(rig(transcriptSession()).store)
  const scrollEl = container.querySelectorAll('[data-slot="conversation-thread"]')[0]!
  const text = document.createTreeWalker(scrollEl, NodeFilter.SHOW_TEXT).nextNode()
  if (!text) throw new Error('no text node in the transcript to select')
  const range = document.createRange()
  range.setStart(text, 0)
  range.setEnd(text, 0)
  const selection = window.getSelection()
  if (!selection) throw new Error('jsdom gave no Selection to work with')
  act(() => {
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })

  expect(jumpToLatest()).toBeUndefined()
})

// Round 1 of review on #983: the release must stick (proved live in
// e2e/ui-system/transcript-follow.spec.ts, since jsdom never fires the real
// `scroll` event the auto-scroll's own `scrollTop` assignment causes) and
// must not fire for a selection anywhere but the transcript's own content.

it('a selection outside the transcript — in the dock area a composer shares — does not release the pin', () => {
  render(rig(transcriptSession()).store)
  const dock = container.querySelectorAll('[data-slot="conversation-dock"]')[0]!
  const note = document.createElement('span')
  note.textContent = 'not the transcript'
  dock.appendChild(note)
  const text = note.firstChild!
  const range = document.createRange()
  range.selectNodeContents(text)
  const selection = window.getSelection()
  if (!selection) throw new Error('jsdom gave no Selection to work with')
  act(() => {
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })

  expect(jumpToLatest()).toBeUndefined()
})

it('a selection in a second conversation pane does not release the first pane’s pin', () => {
  const otherKey = sessionKey('codex', sessionId('s-2'))
  const otherSession = session({
    id: sessionId('s-2'),
    updatedAt: 9_000,
    turns: [
      {
        id: turnId('t-2'),
        status: 'completed',
        items: [{ id: itemId('i-2'), type: 'assistantMessage', text: 'a second pane entirely' }],
      },
    ],
  })
  const { store } = rig(transcriptSession())
  const shared = store.getSnapshot()
  const sessions = new Map(shared.sessions)
  sessions.set(otherKey, otherSession)
  const merged = { ...shared, sessions }
  const both = { ...store, getSnapshot: () => merged } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={both}>
        <div>
          <PaneProvider scope={{ paneId: 'p1' as never, view: { kind: 'conversation', session: KEY as never }, sessionKey: KEY as never }}>
            <Conversation onChooseProject={() => undefined} onSignIn={() => undefined} onOpenUsage={() => undefined} onOpenRuntimes={() => undefined} />
          </PaneProvider>
          <PaneProvider scope={{ paneId: 'p2' as never, view: { kind: 'conversation', session: otherKey as never }, sessionKey: otherKey as never }}>
            <Conversation onChooseProject={() => undefined} onSignIn={() => undefined} onOpenUsage={() => undefined} onOpenRuntimes={() => undefined} />
          </PaneProvider>
        </div>
      </StoreProvider>,
    )
  })

  const [firstPane, secondPane] = [...container.firstElementChild!.children]
  const [firstScroll, secondScroll] = [...container.querySelectorAll('[data-slot="conversation-thread"]')]
  expect(firstScroll).toBeDefined()
  expect(secondScroll).toBeDefined()

  const jumpIn = (pane: Element): HTMLButtonElement | undefined =>
    [...pane.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Jump to latest')

  const text = document.createTreeWalker(secondScroll!, NodeFilter.SHOW_TEXT).nextNode()
  if (!text) throw new Error('no text node in the second pane to select')
  const range = document.createRange()
  range.selectNodeContents(text)
  const selection = window.getSelection()
  if (!selection) throw new Error('jsdom gave no Selection to work with')
  act(() => {
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })

  // The selection landed in the second pane's own transcript, so its own
  // release is the point — proof this is not a vacuously passing check.
  expect(jumpIn(secondPane!)).not.toBeUndefined()
  expect(jumpIn(firstPane!)).toBeUndefined()
})

it('only the transcript’s own scroll container is marked as the live transcript', () => {
  // No turns: the "Nothing to show" pitch is what `.scroll` holds here, and
  // a selection landing in it must not be mistaken for one in the transcript.
  render(rig(session({ updatedAt: 9_000 })).store)
  const emptyScroll = container.querySelectorAll('[data-slot="conversation-thread"]')[0]!
  expect(emptyScroll.hasAttribute('data-live-transcript')).toBe(false)

  render(rig(transcriptSession()).store)
  const liveScroll = container.querySelectorAll('[data-slot="conversation-thread"]')[0]!
  expect(liveScroll.hasAttribute('data-live-transcript')).toBe(true)
})

it('a new turn keeps an earlier reading position until the reader chooses to follow', () => {
  const first = { id: turnId('t-1'), status: 'completed' as const, items: [{ id: itemId('i-1'), type: 'assistantMessage' as const, text: 'first answer' }] }
  const { store } = rig(session({ updatedAt: 9_000, turns: [first] }))
  render(store)

  const scrollEl = container.querySelectorAll('[data-slot="conversation-thread"]')[0]!
  const link = document.createElement('a')
  link.href = '#'
  link.textContent = 'a link'
  scrollEl.appendChild(link)
  act(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(jumpToLatest()).not.toBeUndefined()

  // A new turn arrives while the reader is away from the end.
  const second = { id: turnId('t-2'), status: 'inProgress' as const, items: [] as Session['turns'][number]['items'] }
  render(rig(session({ updatedAt: 9_500, turns: [first, second] })).store)

  expect(jumpToLatest()).not.toBeUndefined()
})

it('takes the reader to the end for what they sent themselves, and for nothing sent elsewhere', () => {
  const first = { id: turnId('t-1'), status: 'completed' as const, items: [{ id: itemId('i-1'), type: 'assistantMessage' as const, text: 'first answer' }] }
  render(rig(session({ updatedAt: 9_000, turns: [first] })).store)
  const jumpToLatest = () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Jump to latest')
  const scrolled = vi.fn()
  container.querySelector('[data-live-transcript]')!.scrollTo = scrolled as never
  const link = document.createElement('a')
  link.setAttribute('href', 'https://example.test/')
  container.querySelector('[data-live-transcript] [class*="page"]')!.appendChild(link)
  act(() => { link.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  expect(jumpToLatest()).not.toBeUndefined()
  act(() => sayOwnMessage([sessionKey('codex', sessionId('another'))]))
  expect(jumpToLatest()).not.toBeUndefined()
  expect(scrolled).not.toHaveBeenCalled()
  act(() => sayOwnMessage([KEY]))
  expect(scrolled).toHaveBeenCalledTimes(1)
  expect(jumpToLatest()).toBeUndefined()
})


it('heads a recorded typed lookalike with its pasted first line', () => {
  const raw = `${wrapContext('Git', 'Pasted header words')}\n\nExplain it`
  render(rig(session({ turns: [{ id: turnId('typed'), status: 'completed', items: [
    { id: itemId('typed'), type: 'userMessage', content: [{ type: 'text', text: raw, deskContext: { prefixLength: 0 } }] },
  ] }] })).store)
  expect(container.querySelector('header')?.textContent).toContain('<context source="Git"')
})

it('Details names the conversation facts and keeps the fresh checkout branch', () => {
  render(rig(session({ git: { branch: 'main' } as Session['git'] })).store)
  const facts = container.querySelector('[aria-label="Workspace facts"]')!
  expect(facts).not.toBeNull()
  expect(facts.textContent).toContain('Branchmain')
  expect(container.querySelector('header [data-slot="dot"]')?.getAttribute('aria-label')).toBe('Idle')
})

it('the shell records running status in its one state slot', () => {
  render(rig(session({ turns: [{ id: turnId('running'), status: 'inProgress', items: [] }] })).store)
  expect(container.querySelector('[data-topbar="state"] [data-slot="dot"]')?.getAttribute('aria-label')).toBe('Working')
})

it('keeps the indexed name in the header when a retry echoes a newer ask', () => {
  const one = session({ title: 'Count to 7 for me' })
  const indexed = { ...one, title: 'Show the price with tax on phones' }
  render(rig(one, new Map(), { history: [indexed] }).store)
  expect(container.querySelector('[data-topbar-title]')?.textContent).toBe(indexed.title)
})

it('the conversation title opens Rename, Fork and Archive without worded bar actions', async () => {
  render(rig(session()).store)
  const title = container.querySelector<HTMLButtonElement>('[data-topbar-title] button')
  expect(title).not.toBeNull()
  await act(async () => title!.click())
  const menu = document.querySelector('[role="menu"]')!
  expect([...menu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual(['Rename', 'Fork', 'Archive'])
  expect(container.querySelector('[data-topbar="state"] [data-slot="dot"]')?.getAttribute('aria-label')).toBe('Idle')
})

it('says why a chat that changed agents cannot be archived from its own menu', async () => {
  const { store } = rig(session())
  const lineage = { conversationId: 'chat', segments: [{ runtime: session().runtime, sessionId: sessionId('earlier') }, { runtime: session().runtime, sessionId: session().id }] }
  const snapshot = { ...store.getSnapshot(), conversationLineages: new Map([[KEY, lineage]]) }
  render({ ...store, getSnapshot: () => snapshot } as unknown as AppStore)
  await act(async () => container.querySelector<HTMLButtonElement>('[data-topbar-title] button')!.click())
  const refused = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(one => one.querySelector('[data-menu-label]')?.textContent === 'Archive')!
  expect(refused.getAttribute('aria-disabled')).toBe('true')
  expect(refused.querySelector('[data-menu-hint]')?.textContent).toBe('A chat that changed agents can’t be archived yet.')
})

it('Rename opens on the name the header shows, and saving it unchanged pins nothing', async () => {
  const { store } = rig(session({ title: undefined, preview: 'Fix the checkout retry' }))
  const renamed = vi.fn(async () => {})
  ;(store as unknown as { renameSession: typeof renamed }).renameSession = renamed
  render(store)
  const openRename = async () => {
    await act(async () => container.querySelector<HTMLButtonElement>('[data-topbar-title] button')!.click())
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.textContent === 'Rename')!
    await act(async () => item.click())
    return document.querySelector<HTMLInputElement>('[role="dialog"] input')!
  }
  const box = await openRename()
  expect(box.value).toBe('Fix the checkout retry')
  await act(async () => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(renamed).not.toHaveBeenCalled()
  // A changed name is saved.
  const again = await openRename()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(again, 'Checkout retry'); again.dispatchEvent(new Event('input', { bubbles: true })) })
  await act(async () => again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(renamed).toHaveBeenCalledWith('Checkout retry', expect.anything())
})

it.each([true, undefined] as const)('the header and Rename show a name that begins with the first message only where somebody gave it (%s)', async named => {
  const preview = 'Release note for 2.14', title = 'Release note for 2.14 with every fix since the last one and the names of those who helped'
  render(rig(session({ title, preview, ...(named ? { named } : {}) })).store)
  const head = container.querySelector<HTMLButtonElement>('[data-topbar-title] button')!, shown = named ? title : preview
  // The head has one line for it, and says the rest on hover.
  expect(head.textContent).toBe(named ? `${title.slice(0, 71)}…` : preview)
  expect(container.querySelector('[data-topbar-title]')!.getAttribute('title')).toBe(shown)
  await act(async () => head.click())
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.textContent === 'Rename')!.click())
  expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')!.value).toBe(shown)
})

it('Details renders the latest recorded plan states and respects an explicit clear', () => {
  const old = { id: turnId('older-plan'), status: 'completed' as const, items: [], plan: [{ step: 'Old plan', status: 'pending' as const }] }
  const latest = { id: turnId('latest-plan'), status: 'completed' as const, items: [], plan: [
    { step: 'Finished step', status: 'completed' as const },
    { step: 'Review \u001b[31m<script>unsafe()</script>\u001b[0m changes', status: 'inProgress' as const },
    { step: 'Next step', status: 'pending' as const },
  ] }
  render(rig(session({ turns: [old, latest] })).store)
  const plan = container.querySelector('[data-slot="tool-body"] [aria-label="Plan"]')!
  const reveal = plan.querySelector('button')!
  expect(reveal.textContent).toBe('Review <script>unsafe()</script> changes')
  act(() => reveal.click())
  expect([...plan.querySelectorAll('[data-slot="checklist-item"]')].map(one => one.getAttribute('data-state'))).toEqual(['done', 'active', 'pending'])
  expect(plan.textContent).not.toContain('Old plan')
  expect(plan.querySelector('script')).toBeNull()
  expect(plan.textContent).toContain('Review <script>unsafe()</script> changes')
  expect(plan.textContent).not.toContain('\u001b')
  render(rig(session({ turns: [old, { ...latest, plan: [] }] })).store)
  const cleared = container.querySelector('[data-slot="tool-body"]')!
  expect(cleared.querySelector('[aria-label="Plan"]')).toBeNull()
  expect(cleared.querySelector('[data-slot="checklist"]')).toBeNull()
  expect(cleared.textContent).not.toContain('Old plan')
  expect(cleared.textContent).not.toContain('Finished step')
  expect(cleared.textContent).not.toContain('Next step')
})

it('leaves no ceiling wrapper on the plain conversation path', () => {
  render(rig(session()).store)
  expect(container.querySelector('header [data-slot="ceiling-wrap"]')).toBeNull()
})

it('a draft with no folder offers to open one and omits repository actions', () => {
  render(rig(null, new Map(), { workspace: null }).store, null)
  expect(container.querySelector('[aria-label="Workspace facts"]')?.textContent).toContain('Not chosen')
  expect(container.querySelector('button[aria-label="Folder actions"]')).toBeNull()
  expect(container.textContent).not.toContain('reported for this draft')
  expect(container.querySelector('[aria-label="Plan"]')).toBeNull()
})

it('shows one quiet copy notice using the agent presentation name', () => {
  const one = session({ turns: [{ id: turnId('copy-turn'), status: 'completed', items: [{ id: itemId('copy-answer'), type: 'assistantMessage', text: 'Kept answer' }] }], ...({ deskCopy: true } as Partial<Session>) })
  const { store } = rig(one, new Map(), { runtimes: [{ id: one.runtime, name: 'Internal registry name', presentation: { name: 'Demo Agent' }, capabilities: {} }] as unknown as AppSnapshot['runtimes'] })
  render(store)
  expect(container.textContent).toContain('HarnessDesk’s copy — Demo Agent’s own record is unavailable.')
  expect(container.textContent?.split('HarnessDesk’s copy').length).toBe(2)
  expect(container.querySelector('[data-live-transcript]')?.textContent).toContain('Kept answer')
})

it('continues a refused chat with its retained transcript on the same runtime', async () => {
  const one = session({ deskCopy: true, continueFromCopy: true, turns: [{ id: turnId('old-turn'), status: 'completed',
    items: [{ id: itemId('old-answer'), type: 'assistantMessage', text: 'Saved work' }] }] })
  const { store } = rig(one)
  store.handOff = vi.fn(async () => {})
  render(store)
  const action = [...container.querySelectorAll('button')].find(button => button.textContent === 'Continue in a new chat')
  expect(container.textContent).toContain('Saved work')
  expect(action).toBeDefined()
  await act(async () => action!.click())
  expect(store.handOff).toHaveBeenCalledWith(one.runtime, 'transcript', KEY)
})

it.each(['Synthetic answer', ''])('says after the turn it opened with that part of a chat is not in the saved conversation, and copies the words it has: "%s"', async words => {
  const turn = (id: string, text: string) => ({ id: turnId(id), status: 'completed' as const, items: [{ id: itemId(`${id}-answer`), type: 'assistantMessage' as const, text }] })
  const one = session({ turns: [turn('kept', 'Kept answer'), turn('newer', 'Newer answer')] })
  const { store } = rig(one, new Map(), { missingFromCopy: new Map([[KEY, { words, after: turnId('kept') }]]) })
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
  store.dismissMissingFromCopy = vi.fn()
  render(store)
  const text = container.querySelector('[data-live-transcript]')?.textContent ?? '', said = text.indexOf('Part of what this window showed earlier is not in the saved conversation.')
  expect(said).toBeGreaterThan(text.indexOf('Kept answer'))
  expect(said).toBeLessThan(text.indexOf('Newer answer'))
  const copy = container.querySelector<HTMLButtonElement>('button[aria-label="Copy what this window has"]')
  expect(!!copy).toBe(!!words)
  if (copy) await act(async () => copy.click())
  expect(writeText.mock.calls).toEqual(words ? [[words]] : [])
  act(() => container.querySelector<HTMLButtonElement>('[data-live-transcript] button[aria-label="Dismiss"]')!.click())
  expect(store.dismissMissingFromCopy).toHaveBeenCalledWith(KEY)
  vi.unstubAllGlobals()
})

it('announces that part of a chat is missing in a status region that was there before', () => {
  const loading = rig(session({ itemsLoaded: false }))
  render(loading.store)
  const region = container.querySelector('[data-missing-from-copy][role="status"]')
  expect(region?.textContent).toBe('')
  const one = session({ turns: [{ id: turnId('kept'), status: 'completed', items: [{ id: itemId('kept-answer'), type: 'assistantMessage', text: 'Kept answer' }] }] })
  render(rig(one, new Map(), { missingFromCopy: new Map([[KEY, { words: '', after: turnId('kept') }]]) }).store)
  expect(container.querySelector('[data-missing-from-copy][role="status"]')).toBe(region)
  expect(region?.textContent).toContain('is not in the saved conversation')
})

it('shows pending history with its retained answer and one quiet saving note', () => {
  const one = session({ turns: [{ id: turnId('pending-turn'), status: 'completed', items: [{ id: itemId('pending-answer'), type: 'assistantMessage', text: 'Retained answer' }] }], ...({ historyPending: true } as Partial<Session>) })
  render(rig(one).store)
  expect(container.textContent?.split('Recent activity is still being saved.').length).toBe(2)
  expect(container.querySelector('[data-live-transcript]')?.textContent).toContain('Retained answer')
})

it('uses the source header’s title for a review when only the first typed request names the chat', async () => {
  const one = session({ title: null, preview: null, git: { sha: 'a'.repeat(40) }, turns: [{ id: turnId('source'), status: 'completed', items: [
    { id: itemId('asked'), type: 'userMessage', content: [{ type: 'text', text: 'Avoid duplicate orders' }] },
  ] }] })
  const { store } = rig(one)
  vi.mocked(store.transport.request).mockImplementation(async method => (method === 'session/reviewBase'
    ? { sha: 'a'.repeat(40), source: 'recorded' } : { headSha: 'b'.repeat(40), branch: 'feature', files: [] }) as never)
  store.readAuthoring = vi.fn(async () => ({ source: 'review' })) as unknown as AppStore['readAuthoring']
  render(store)
  await act(async () => container.querySelector<HTMLButtonElement>('header button[aria-label="More"]')!.click())
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === 'Request independent review…')!.click())
  expect(document.querySelector('[role="dialog"] [data-slot="row-title"]')?.textContent).toBe('Avoid duplicate orders')
})

it.each([
  [null, 'No starting point'],
  ['HEAD', 'No starting point'],
  ['b'.repeat(40), 'No new commits'],
])('refuses a guessed review range when the host answers %s as the starting revision', async (base, reason) => {
  const one = session({ turns: [{
    id: turnId('source'), status: 'completed', items: [{ id: itemId('asked'), type: 'userMessage', content: [{ type: 'text', text: 'Review the checkout' }] }],
  }] })
  const { store } = rig(one)
  vi.mocked(store.transport.request).mockImplementation(async method => (method === 'session/reviewBase'
    ? { sha: base, source: base ? 'recorded' : 'none' } : { headSha: 'b'.repeat(40), branch: 'feature', files: [] }) as never)
  store.readAuthoring = vi.fn(async () => ({ source: 'review' })) as unknown as AppStore['readAuthoring']
  render(store)
  await act(async () => container.querySelector<HTMLButtonElement>('header button[aria-label="More"]')!.click())
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === 'Request independent review…')!.click())
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(reason)
  if (base === 'b'.repeat(40)) {
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.querySelector('[role="alert"]')).toBeNull()
    expect(dialog.textContent).not.toContain('Try again')
    expect(dialog.querySelector('[data-slot="dialog-footer"]')?.textContent).toBe('Close')
  }
  expect(store.readAuthoring).not.toHaveBeenCalled()
  expect(store.openFrontDoor).not.toHaveBeenCalled()
})

it('opens a separate review from this pane and explains when its checkout has no commit', async () => {
  const one = session({ cwd: '/review/source', turns: [{ id: turnId('source'), status: 'completed', items: [
    { id: itemId('asked'), type: 'userMessage', content: [{ type: 'text', text: 'Fix the retry' }] },
  ] }] })
  const { store } = rig(one, new Map(), { activeSessionKey: null })
  vi.mocked(store.transport.request).mockResolvedValue(null as never)
  render(store)
  await act(async () => container.querySelector<HTMLButtonElement>('header button[aria-label="More"]')!.click())
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === 'Request independent review…')
  expect(item).toBeDefined()
  await act(async () => item!.click())
  expect(store.transport.request).toHaveBeenCalledWith('git/status', { root: '/review/source' })
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('A committed change is needed')
  expect(store.openFrontDoor).not.toHaveBeenCalled()
})

it('Undo leaves the menu before asking, and Keep never rolls back', async () => {
  const store = harness.previewStore()
  const fixture = vi.spyOn(harness, 'previewStore').mockReturnValue(store)
  const previousURL = location.href
  history.replaceState(null, '', '/preview.html?frame-wall=conversation&frame-conversation-actions=1')
  const rollback = vi.fn()
  Object.defineProperty(store, 'rollback', { configurable: true, value: rollback })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const click = async (label: string, role?: string) => {
    const candidates = [...document.querySelectorAll<HTMLElement>(role ? `[role="${role}"]` : 'button')]
    const found = candidates.find(n => n.getAttribute('aria-label') === label || n.textContent?.trim() === label)
    expect(found, label).toBeTruthy()
    await act(async () => { found!.click() })
  }
  try {
    await act(async () => { root.render(<StoreProvider store={store}><FrameWall /></StoreProvider>) })
    await click('More')
    const memory = document.querySelector('[role="switch"]')
    expect(memory?.hasAttribute('data-menu-row')).toBe(true)
    expect(memory?.getAttribute('title')).toContain('carry what it learns here into new ones.')
    const undo = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(n => n.textContent?.startsWith('Undo the last turn'))
    expect(undo).toBeTruthy()
    await act(async () => { undo!.click() })
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(rollback).not.toHaveBeenCalled()
    await click('Keep')
    expect(rollback).not.toHaveBeenCalled()
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    fixture.mockRestore()
    history.replaceState(null, '', previousURL)
  }
})

it.each(['starting', 'failed', 'ready'] as const)('a %s draft explains runtime readiness beside Send without replacing typing', (state) => {
  const health = state === 'failed'
    ? { state: 'unavailable' as const, reason: 'unreadable' as const, message: 'The agent failed its version check.', remediation: 'Choose a working installation in Settings.' }
    : { state: state === 'ready' ? 'ready' as const : 'starting' as const }
  const { store } = rig(null, new Map(), { health, healthByRuntime: { codex: health } })
  const settings = vi.fn()
  store.askSettings = settings
  render(store, null)
  const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!
  expect(textarea.disabled).toBe(false)
  expect(textarea.placeholder).toBe('Describe a task to start a session — / for commands, @ for files')
  const send = container.querySelector<HTMLButtonElement>('[aria-label="Send"]')!
  const tools = container.querySelector('[data-slot="composer-tools"]')!
  if (state === 'ready') {
    expect(tools.textContent).not.toContain('Not working')
    expect(tools.textContent).not.toContain('Not checked yet')
    expect(send.title).toBe('')
  } else {
    expect(send.disabled).toBe(true)
    expect(tools.querySelector(`[data-slot="chip"][data-state="${state === 'failed' ? 'broken' : 'starting'}"]`)?.textContent)
      .toBe(state === 'failed' ? 'Not working' : 'Starting')
    expect(send.title).toBe(state === 'failed'
      ? 'The agent failed its version check. Choose a working installation in Settings.'
      : 'Waiting for the runtime to start')
    if (state === 'failed') {
      const link = [...tools.querySelectorAll('button')].find(button => button.textContent === 'Not working')!
      expect(link.getAttribute('aria-label')).toBe('Open runtime Settings')
      act(() => link.click())
      expect(settings).toHaveBeenCalledWith('runtimes', 'codex')
    }
  }
})

it('a failed runtime keeps the transcript and replaces the composer with one actionable reason', () => {
  const reason = 'The agent failed its version check.'
  const one = session({ turns: [{ id: turnId('kept-turn'), status: 'completed', items: [
    { id: itemId('kept-message'), type: 'assistantMessage', text: 'First kept message' },
  ] }] })
  render(rig(one, new Map(), { healthByRuntime: { [one.runtime]: {
    state: 'unavailable', reason: 'unreadable', message: reason, remediation: 'Choose a working installation in Settings.',
  } } }).store)
  expect(container.querySelector('[data-live-transcript]')?.textContent).toContain('First kept message')
  expect(container.querySelector('textarea')).toBeNull()
  expect(container.textContent?.split(reason).length).toBe(2)
  expect(container.textContent).toContain('Choose a working installation in Settings.')
})


it('member Memory and Undo target their scoped conversation when the main view is a Team', async () => {
  const one=session()
  const fixture=rig(one,new Map(),{activeSessionKey:null,runtimes:[{
    id:'codex',name:'Fixture',presentation:{name:'Fixture'},capabilities:{memory:true,undo:true,compaction:true},
  }] as unknown as AppSnapshot['runtimes']}).store
  const store=Object.assign(new AppStore('ws://localhost:0/'),fixture)
  const wire=vi.spyOn(store.transport,'request').mockResolvedValue(null as never)
  render(store)
  const click=async (label:string) => {
    const button=[...document.querySelectorAll<HTMLElement>('button,[role="menuitem"]')].find(node=>node.getAttribute('aria-label')===label || node.textContent?.trim().startsWith(label))
    expect(button,label).toBeTruthy()
    await act(async()=>button!.click())
  }
  await click('More')
  await act(async()=>document.querySelector<HTMLElement>('[role="switch"]')!.click())
  expect(wire).toHaveBeenCalledWith('session/memory',{runtime:'codex',sessionId:'s-1',enabled:true})
  await click('More'); await click('Undo the last turn'); await click('Undo turn')
  expect(wire).toHaveBeenCalledWith('session/rollback',{runtime:'codex',sessionId:'s-1',turns:1})
})

it('failed-runtime history refuses live agent verbs and keeps copy without edit or commit', async () => {
  const reason='The agent could not start.'
  const one=session({turns:[{id:turnId('kept'),status:'completed',items:[
    {id:itemId('question'),type:'userMessage',content:[{type:'text',text:'Kept question'}]},
    {id:itemId('answer'),type:'assistantMessage',text:'Kept answer'},
  ]}]})
  const {store}=rig(one,new Map(),{healthByRuntime:{codex:{state:'unavailable',reason:'unreadable',message:reason}},
    runtimes:[{id:'codex',name:'Fixture',presentation:{name:'Fixture'},capabilities:{memory:true,undo:true,compaction:true,review:true}}] as unknown as AppSnapshot['runtimes']})
  render(store)
  expect(container.querySelector<HTMLButtonElement>('[aria-label="Ask the runtime to try again"]')?.disabled).toBe(true)
  expect(container.querySelector('[aria-label="Edit this message"]')).toBeNull()
  await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click())
  for(const label of ['Compact now','Undo the last turn','Remember this conversation']) {
    const row=[...document.querySelectorAll<HTMLElement>('[data-menu-row]')].find(node=>node.textContent?.includes(label))
    expect(row,label).toBeTruthy()
    expect(row?.getAttribute('aria-disabled') === 'true' || row?.hasAttribute('disabled')).toBe(true)
    expect(row?.getAttribute('title')).toContain(reason)
  }
  expect([...document.querySelectorAll('[data-menu-row]')].some(node=>node.textContent?.includes('Commit the changes'))).toBe(false)
})


it('uses the conversation file crumb and replaces the transcript while retaining conversation tools', async () => {
  const { store } = rig(session({ title: 'Review checkout' }))
  const mode = vi.fn()
  Object.assign(store, { setWindowMode: mode })
  Object.assign(store.getSnapshot(), { editorState: [{ subject: `session:${KEY}`, state: { tabs: [{ path: '/repo/src/code.ts', view: 'source' }], active: '/repo/src/code.ts', preview: null, filter: null, expanded: [] } }] })
  await act(async () => render(store, KEY, { mainContent: <div data-testid="editor-main">File body</div> }))
  expect(container.querySelector('[data-testid="editor-main"]')).not.toBeNull()
  expect(container.querySelector('[data-live-transcript]')).toBeNull()
  expect(container.querySelector('textarea')).toBeNull()
  expect(container.querySelector('[data-topbar-title]')?.firstElementChild?.textContent).toBe('src/code.ts')
  await act(async () => container.querySelector<HTMLButtonElement>('[data-topbar="more"] button')!.click())
  const crumb = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(one => one.textContent === 'Review checkout')!
  expect(crumb.textContent).toContain('Review checkout')
  await act(async () => crumb.click()); expect(mode).toHaveBeenCalledWith('conversation')
  expect(container.querySelector('[data-work-rail-toggle]')).not.toBeNull()
})

it('reattaches transcript follow after returning from editor main', async () => {
  const resize: (() => void)[] = []
  vi.stubGlobal('ResizeObserver', class {
    active = false
    constructor(callback: ResizeObserverCallback) { resize.push(() => { if (this.active) callback([], this as unknown as ResizeObserver) }) }
    observe() { this.active = true }
    disconnect() { this.active = false }
    unobserve() {}
  })
  try {
    const { store } = rig(session({ updatedAt: 9000, turns: [{ id: turnId('t-1'), status: 'completed', items: [{ id: itemId('i-1'), type: 'assistantMessage', text: 'see the log for details' }] }] }))
    await act(async () => render(store))
    const original = container.querySelector<HTMLElement>('[data-live-transcript]')!
    Object.defineProperties(original, { scrollHeight: { get: () => 800 }, clientHeight: { get: () => 400 } })
    act(() => resize.forEach(callback => callback()))
    expect(original.scrollTop).toBe(800)
    await act(async () => render(store, KEY, { mainContent: <div>Editor</div> }))
    await act(async () => render(store))
    const restored = container.querySelector<HTMLElement>('[data-live-transcript]')!
    expect(restored).not.toBe(original)
    Object.defineProperties(restored, { scrollHeight: { get: () => 800 }, clientHeight: { get: () => 400 } })
    act(() => resize.forEach(callback => callback()))
    expect(restored.scrollTop).toBe(800)
  } finally { vi.unstubAllGlobals() }
})

it('a transcript path:line targets its own conversation, while external and modified links retain navigation', async () => {
  const { store } = rig(session({ turns: [{ id: turnId('links'), status: 'completed', items: [{ id: itemId('links-message'), type: 'assistantMessage', text: '[notes](src/file.ts:2) [website](https://example.com) [whole](src/file.ts) [ignore](.gitignore)' }] }] }))
  const enter = vi.fn(() => true); store.enterEditorFile = enter
  render(store); await act(async () => {})
  const notes = [...container.querySelectorAll('a')].find(a => a.textContent === 'notes')!
  expect(notes.getAttribute('href')).toBe('src/file.ts:2')
  const click = new MouseEvent('click', { bubbles: true, cancelable: true })
  act(() => notes.dispatchEvent(click))
  expect(click.defaultPrevented).toBe(true)
  expect(enter).toHaveBeenCalledWith(KEY, '/repo/src/file.ts', { view: 'source', line: 2 })
  const modified = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })
  act(() => notes.dispatchEvent(modified))
  expect(modified.defaultPrevented).toBe(false)
  const website = [...container.querySelectorAll('a')].find(a => a.textContent === 'website')!
  act(() => website.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
  expect(enter).toHaveBeenCalledTimes(1)
  // A whole-file link asks for the top, so a file already open and scrolled moves there too.
  for (const [text, path] of [['whole', '/repo/src/file.ts'], ['ignore', '/repo/.gitignore']] as const) {
    const link = [...container.querySelectorAll('a')].find(a => a.textContent === text)!
    act(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
    expect(enter).toHaveBeenLastCalledWith(KEY, path, { view: 'source', line: 1 })
  }
})

it('comes back from a file to the turn it was opened from, with the work it was opened in unfolded again', async () => {
  const work = (text: string) => [
    { id: itemId('ask'), type: 'userMessage', content: [{ type: 'text', text: 'Look at the cart' }] },
    { id: itemId('note'), type: 'assistantMessage', phase: 'commentary', text },
    { id: itemId('run'), type: 'command', command: 'ls', cwd: '/repo', origin: 'agent', status: 'completed', actions: [], output: 'a', exitCode: 0 },
    { id: itemId('answer'), type: 'assistantMessage', phase: 'final', text: 'Done.' },
  ]
  const { store } = rig(session({ turns: [{ id: turnId('t-1'), status: 'completed', items: work('See [the cart](/repo/src/cart.ts).') }] } as never))
  store.enterEditorFile = vi.fn(() => true)
  render(store)
  await act(async () => {})
  const fold = () => container.querySelector<HTMLElement>('[data-testid="turn-work"] [aria-expanded]')!
  expect(fold().getAttribute('aria-expanded')).toBe('false')
  act(() => fold().click())
  const link = () => [...container.querySelectorAll('a')].find(a => a.textContent === 'the cart')
  act(() => link()!.click())
  await act(async () => render(store, KEY, { mainContent: <div>Editor</div> }))
  expect(link()).toBeUndefined()
  await act(async () => render(store))
  expect(fold().getAttribute('aria-expanded')).toBe('true')
  expect(link()).toBeDefined()
  // That was for the way back: the fold is the reader's again.
  act(() => fold().click())
  expect(fold().getAttribute('aria-expanded')).toBe('false')
})

it.each([
  'src/main.ts:12',
  'file:///C:/work/demo/src/main.ts#L12',
  'C:/work/demo/src/main.ts:12',
  'C:\\work\\demo\\src\\main.ts:12',
  '<C:\\work\\demo\\src\\main.ts:12>',
  'C:/work/demo/src/main.ts:12:4',
  'src\\main.ts:12',
  '.\\src\\main.ts#L12',
  '/C:/work/demo/src/main.ts:12',
])('opens line 12 from transcript link %s in a Windows checkout', async href => {
  const { store } = rig(session({ cwd: 'C:\\work\\demo', turns: [{
    id: turnId('windows-links'), status: 'completed', items: [
      { id: itemId('windows-main'), type: 'assistantMessage', text: `[main.ts](${href})` },
    ],
  }] }))
  const enter = vi.fn(() => true)
  store.enterEditorFile = enter
  render(store)
  await act(async () => {})
  const link = [...container.querySelectorAll('a')].find(a => a.textContent === 'main.ts')!
  const click = new MouseEvent('click', { bubbles: true, cancelable: true })
  act(() => link.dispatchEvent(click))
  expect(enter).toHaveBeenCalledExactlyOnceWith(KEY, 'C:/work/demo/src/main.ts', { view: 'source', line: 12 })
  expect(click.defaultPrevented).toBe(true)
})

it.each([
  '../demo-other/src/main.ts:12',
  'file:///C:/work/demo-other/src/main.ts#L12',
  '..\\demo-other\\src\\main.ts:12',
  'C:\\work\\demo.ts',
  'D:/work/demo/src/main.ts:12',
  '/C:/work/demo-other/src/main.ts:12',
])('keeps the transcript in place when %s points into a sibling Windows checkout', async href => {
  const { store } = rig(session({ cwd: 'C:\\work\\demo', turns: [{
    id: turnId('outside-links'), status: 'completed', items: [
      { id: itemId('outside-main'), type: 'assistantMessage', text: `[main.ts](${href})` },
    ],
  }] }))
  const enter = vi.fn()
  store.enterEditorFile = enter
  render(store)
  await act(async () => {})
  const link = [...container.querySelectorAll('a')].find(a => a.textContent === 'main.ts')!
  const click = new MouseEvent('click', { bubbles: true, cancelable: true })
  act(() => link.dispatchEvent(click))
  expect(click.defaultPrevented).toBe(true)
  const auxiliary = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
  act(() => link.dispatchEvent(auxiliary))
  expect(auxiliary.defaultPrevented).toBe(true)
  expect(enter).not.toHaveBeenCalled()
})

it('a link with half an emoji in its address leaves the chat on screen, without the link', async () => {
  const { store } = rig(session({ cwd: 'C:\\work\\demo', turns: [{
    id: turnId('half'), status: 'completed', items: [
      { id: itemId('half-link'), type: 'assistantMessage', text: 'before <a href="src\\a\ud800.ts">main.ts</a> after' },
    ],
  }] }))
  render(store)
  await act(async () => {})
  expect(container.textContent).toContain('before main.ts after')
  expect([...container.querySelectorAll('a')].find(a => a.textContent === 'main.ts')!.hasAttribute('href')).toBe(false)
})

it('a refused local file entry consumes the link instead of falling through to browser navigation', () => {
  const { store } = rig(transcriptSession()); store.enterEditorFile = vi.fn(() => false)
  render(store)
  const link = document.createElement('a'); link.setAttribute('href', '/repo/file.ts:12')
  container.querySelectorAll('[data-slot="conversation-thread"]')[0]!.append(link)
  const event = new MouseEvent('click', { bubbles: true, cancelable: true })
  act(() => link.dispatchEvent(event))
  expect(event.defaultPrevented).toBe(true)
})

const installedTemplate = (key: string, name: string) => ({
  key, name, available: true, registered: false,
  requires: { command: key, found: true } as NonNullable<AgentTemplateInfo['requires']>,
})

it('offers two installed runtimes and registers each through the Add page path', async () => {
  const { store } = rig(null)
  vi.mocked(store.agentCatalog).mockResolvedValue([
    installedTemplate('beta', 'Beta'), installedTemplate('gamma', 'Gamma'),
  ])
  vi.mocked(store.addAgent).mockImplementation(async ({ template }) => runtimeId(template!))
  render(store, null)
  await act(async () => {})
  expect(store.agentCatalog).toHaveBeenCalledTimes(1)
  const offer = () => container.querySelector('[aria-label="Installed on this Mac"]')!
  expect(offer()?.textContent).toContain('Beta')
  expect(offer()?.textContent).toContain('Gamma')
  await act(async () => offer().querySelector<HTMLButtonElement>('button[aria-label="Add Beta"]')!.click())
  expect(store.addAgent).toHaveBeenCalledWith({ template: 'beta' })
  expect(offer().textContent).not.toContain('Beta')
  expect(offer().textContent).toContain('Gamma')
  render(store, null)
  expect(store.agentCatalog).toHaveBeenCalledTimes(1)
  await act(async () => offer().querySelector<HTMLButtonElement>('button[aria-label="Add Gamma"]')!.click())
  expect(store.addAgent).toHaveBeenCalledWith({ template: 'gamma' })
  expect(offer()).toBeNull()
})

it('Add selects the added runtime for this draft even when its current runtime is out of its window', async () => {
  const spent = {
    runtime: 'codex', account: null, plan: null, credits: null, spend: null, reached: 'session', error: null,
    lanes: [{ id: 'session', label: 'Session', usedPercent: 100, windowMinutes: 300, resetsAt: null }],
    source: { kind: 'api', label: 'from the account' }, fetchedAt: Date.now(), staleAfterMs: 600_000,
  }
  const outOfQuota = { id: 'codex', name: 'OpenAI Codex', presentation: { name: 'Codex' }, capabilities: { account: false } }
  const { store } = rig(null, new Map(), { runtimes: [outOfQuota] as never, activeRuntime: runtimeId('codex'), usage: [spent] as never })
  store.selectRuntime = vi.fn(async () => {})
  vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('beta', 'Beta')])
  vi.mocked(store.addAgent).mockImplementation(async ({ template }) => runtimeId(template!))
  render(store, null)
  await act(async () => {})
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Add Beta"]')!.click())
  expect(store.selectRuntime).toHaveBeenCalledWith('beta', { thisChat: true })
})

it('Add selects the added runtime for this draft and confirms the addition', async () => {
  const ready = { id: 'codex', name: 'OpenAI Codex', presentation: { name: 'Codex' }, capabilities: { account: false } }
  const { store } = rig(null, new Map(), { runtimes: [ready] as never, activeRuntime: runtimeId('codex') })
  store.selectRuntime = vi.fn(async () => {})
  vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('beta', 'Beta')])
  vi.mocked(store.addAgent).mockImplementation(async ({ template }) => runtimeId(template!))
  render(store, null)
  await act(async () => {})
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Add Beta"]')!.click())
  expect(store.addAgent).toHaveBeenCalledWith({ template: 'beta' })
  expect(store.selectRuntime).toHaveBeenCalledWith('beta', { thisChat: true })
  expect(store.notice).toHaveBeenCalledWith('info', 'Beta was added to HarnessDesk.')
})

it('a model refusal opens the scoped composer menu and marks the refused model', async () => {
  const one = session({
    options: [{ id: 'model', type: 'select', category: 'model', label: 'Model', currentValue: 'standard',
      choices: [{ value: 'standard', label: 'Standard' }, { value: 'alternate', label: 'Alternate' }] }],
    turns: [{
      id: turnId('refused'), model: 'standard', status: 'failed',
      items: [{ id: itemId('ask'), type: 'userMessage', content: [{ type: 'text', text: 'Review the changes.' }] }],
      error: { code: 'modelUnavailable', message: 'This model is not available to your account.' },
    }],
  })
  const { store } = rig(one)
  render(store)
  const choose = [...container.querySelectorAll('button')].find(button => button.textContent === 'Choose another model')!
  await act(async () => choose.click())
  const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
  expect(rows.find(row => row.textContent?.includes('Standard'))?.textContent).toContain('Refused')
  const alternate = rows.find(row => row.textContent === 'Alternate')!
  await act(async () => alternate.click())
  expect(store.setOption).toHaveBeenCalledWith('model', 'alternate', KEY)
})

const registryAgent = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, name, version: '1.0.0', run: 'npx' as const, available: true, registered: false,
  installed: { path: `/usr/local/bin/${id}`, version: '1.0.0', channelLabel: 'your PATH' },
  ...over,
})

it('can add the same agent back after Add and use and removal in one window', async () => {
  const store = new AppStore('ws://localhost:0/')
  const info = harness.runtime('beta', 'Beta')
  const saved = session({ runtime: info.id, turns: [{ id: turnId('kept'), status: 'completed', items: [
    { id: itemId('reply'), type: 'assistantMessage', text: 'The layout fits.' },
  ] }] })
  const key = sessionKey(info.id, saved.id)
  Object.assign(store.getSnapshot(), rig(null, new Map(), {
    status: 'open', historyLoaded: true, deskWorked: false, runtimes: [], activeRuntime: null,
  }).store.getSnapshot())
  const events = store.transport as unknown as { handlers: import('../lib/transport').TransportEvents }
  vi.spyOn(store, 'loadAccounts').mockResolvedValue()
  vi.spyOn(store, 'loadUsage').mockResolvedValue()
  vi.spyOn(store, 'checkRuntime').mockResolvedValue()
  vi.spyOn(store, 'refreshRuntime').mockResolvedValue()
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'acp/catalog') return [installedTemplate('beta', 'Beta')]
    if (method === 'acp/registry') return { agents: [], fetchedAt: null }
    if (method === 'acp/register') {
      events.handlers.onNotification({ method: 'runtime/added', params: { info } })
      return { runtime: info.id, info }
    }
    if (method === 'acp/remove') events.handlers.onNotification({ method: 'runtime/removed', params: { runtime: info.id } })
    if (method === 'session/read' || method === 'session/resume') return saved
    if (method === 'runtime/sessionDefaults') return []
    return null
  }) as never)
  render(store, null)
  await act(async () => {})
  const add = container.querySelector<HTMLButtonElement>('button[aria-label="Add Beta"]')!
  expect(add.textContent).toBe('Add and use')
  await act(async () => add.click())
  await act(async () => { await store.openSession(saved.id, { runtime: info.id }) })
  render(store, key)
  await act(async () => { await store.removeAgent(info.id) })
  request.mockClear()
  await act(async () => { await store.openSession(saved.id, { runtime: info.id }) })
  expect(request).not.toHaveBeenCalledWith('session/resume', expect.anything())
  const back = [...container.querySelectorAll('button')].find(one => one.textContent === 'Add Beta back')
  expect(back).toBeDefined()
  await act(async () => back!.click())
  expect(request).toHaveBeenCalledWith('acp/register', { template: 'beta' })
  expect(request).toHaveBeenCalledWith('session/resume', { runtime: info.id, sessionId: saved.id, reading: true })
  expect(container.querySelector('textarea')).not.toBeNull()
  expect(container.querySelector('[data-live-transcript]')?.textContent).toContain('The layout fits.')
  expect(store.getSnapshot().notices).toEqual([])
})

it.each([true, false])('keeps the transcript and offers the right recovery when installed is %s', async installed => {
  const runtime = runtimeId('synthetic-missing')
  const saved = session({ runtime, turns: [{ id: turnId('kept'), status: 'completed', items: [
    { id: itemId('answer'), type: 'assistantMessage', text: 'The layout fits.' },
  ] }] })
  const key = sessionKey(runtime, saved.id)
  const { store } = rig(null, new Map(), { runtimes: [], sessions: new Map([[key, saved]]), activeSessionKey: key })
  vi.mocked(store.acpRegistry).mockResolvedValue({ fetchedAt: 1,
    agents: [registryAgent(runtime, 'Demo Agent', installed ? {} : { installed: undefined })] })
  store.selectRuntime = vi.fn()
  store.openSession = vi.fn(async () => true)
  vi.mocked(store.addAgent).mockImplementation(async () => {
    Object.assign(store.getSnapshot(), { runtimes: [harness.runtime(runtime, 'Demo Agent')] })
    return runtime
  })
  const onOpenRuntimes = vi.fn()
  render(store, key, { onOpenRuntimes })
  await act(async () => {})
  expect(container.querySelector('[data-live-transcript]')?.textContent).toContain('The layout fits.')
  expect(container.textContent).toContain('Demo Agent was removed from HarnessDesk. Add it back to continue this conversation.')
  expect(container.textContent).not.toContain(runtime)
  expect(container.querySelector('textarea')).toBeNull()
  const label = installed ? 'Add Demo Agent back' : 'Settings › Runtimes'
  const button = [...container.querySelectorAll('button')].find(one => one.textContent === label)
  expect(button).toBeDefined()
  await act(async () => button!.click())
  if (installed) {
    expect(store.addAgent).toHaveBeenCalledWith({ registry: { id: runtime } })
    expect(store.openSession).toHaveBeenCalledWith(saved.id, { runtime, reveal: false })
    render(store, key)
    expect(container.textContent).not.toContain('removed from HarnessDesk')
    expect(container.querySelector('textarea')).not.toBeNull()
    expect(container.textContent).toContain('The layout fits.')
  } else {
    expect(onOpenRuntimes).toHaveBeenCalledOnce()
    expect(store.addAgent).not.toHaveBeenCalled()
  }
  expect(store.notice).not.toHaveBeenCalled()
})

it('offers an installed registry agent beside the template agents and adds it by registry id', async () => {
  const { store } = rig(null)
  vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('beta', 'Beta')])
  vi.mocked(store.acpRegistry).mockResolvedValue({
    fetchedAt: 1,
    agents: [
      registryAgent('delta', 'Delta'),
      registryAgent('beta', 'Beta'),
      registryAgent('epsilon', 'Epsilon', { installed: undefined }),
      registryAgent('zeta', 'Zeta', { registered: true }),
    ],
  })
  vi.mocked(store.addAgent).mockImplementation(async (request) => runtimeId(request.registry?.id ?? request.template!))
  render(store, null)
  await act(async () => {})
  const offer = () => container.querySelector('[aria-label="Installed on this Mac"]')!
  expect(offer().textContent).toContain('Delta')
  expect(offer().textContent).toContain('Beta')
  expect(offer().querySelectorAll('button[aria-label="Add Beta"]')).toHaveLength(1)
  expect(offer().textContent).not.toContain('Epsilon')
  expect(offer().textContent).not.toContain('Zeta')
  await act(async () => offer().querySelector<HTMLButtonElement>('button[aria-label="Add Delta"]')!.click())
  expect(store.addAgent).toHaveBeenCalledWith({ registry: { id: 'delta' } })
  expect(offer().textContent).not.toContain('Delta')
})

it('keeps template offers when the registry answers after the deadline', async () => {
  vi.useFakeTimers()
  try {
    const { store } = rig(null)
    vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('beta', 'Beta')])
    vi.mocked(store.acpRegistry).mockReturnValue(new Promise(() => {}))
    render(store, null)
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    const offered = container.querySelector('[aria-label="Installed on this Mac"]')
    expect(offered?.textContent).toContain('Beta')
    // An installed agent's Add says what it adds to, and that the Mac is left alone.
    expect(offered?.textContent).toContain('Installed on this Mac, not added yet')
    expect(offered?.querySelector('[aria-label="Add Beta"]')?.getAttribute('title'))
      .toBe('Add Beta to HarnessDesk. It is already installed on this Mac, so nothing is installed; it uses its own sign-in.')
  } finally { vi.useRealTimers() }
})

it('keeps installed runtime offers dismissed in the next draft and shows newly found runtimes', async () => {
  const { store } = rig(null)
  const beta = installedTemplate('beta', 'Beta')
  vi.mocked(store.agentCatalog).mockResolvedValue([beta])
  let snapshot = store.getSnapshot()
  store.getSnapshot = () => snapshot
  store.dismissStanding = identity => {
    snapshot = { ...snapshot, noticePolicy: afterDismiss(snapshot.noticePolicy, identity, Date.now()) }
  }
  render(store, null)
  await act(async () => {})
  const offer = () => container.querySelector('[aria-label="Installed on this Mac"]')
  const dismiss = offer()?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss installed runtimes"]')
  expect(dismiss).toBeTruthy()
  act(() => dismiss!.click())
  render(store, null)
  expect(offer()).toBeNull()

  // A fresh draft reads the saved dismissal. Returning to the window after
  // installing another runtime offers only the one it hasn't seen.
  let noticePolicy = snapshot.noticePolicy
  for (let i = 0; i < 41; i++) {
    noticePolicy = afterDismiss(noticePolicy, { key: `other:${i}`, kind: 'other', lifetime: 'occurrence' }, i)
  }
  const next = rig(null, new Map(), { noticePolicy }).store
  vi.mocked(next.agentCatalog).mockResolvedValue([beta])
  render(next, null)
  await act(async () => {})
  expect(offer()).toBeNull()
  next.lookAgain = vi.fn(async () => {})
  vi.mocked(next.agentCatalog).mockResolvedValue([beta, installedTemplate('delta', 'Delta')])
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(next.lookAgain).toHaveBeenCalled()
  expect(offer()?.textContent).toContain('Delta')
  expect(offer()?.textContent).not.toContain('Beta')
})

it('hides a registry offer once the runtime list contains its id', async () => {
  const { store } = rig(null, new Map(), { runtimes: [harness.runtime('delta', 'Delta')], activeRuntime: runtimeId('delta') })
  vi.mocked(store.acpRegistry).mockResolvedValue({ fetchedAt: 1, agents: [registryAgent('delta', 'Delta')] })
  render(store, null)
  await act(async () => {})
  expect(container.querySelector('[aria-label="Installed on this Mac"]')).toBeNull()
})

it('offers a registry agent whose same-key template is not itself offered', async () => {
  const { store } = rig(null)
  vi.mocked(store.agentCatalog).mockResolvedValue([{ ...installedTemplate('delta', 'Delta'), requires: { command: 'delta', found: false } }])
  vi.mocked(store.acpRegistry).mockResolvedValue({ fetchedAt: 1, agents: [registryAgent('delta', 'Delta')] })
  render(store, null)
  await act(async () => {})
  expect(container.querySelector('button[aria-label="Add Delta"]')).not.toBeNull()
})

it('does not keep a timed-out or unreadable registry answer for the next draft', async () => {
  const { store } = rig(null)
  vi.mocked(store.acpRegistry).mockResolvedValueOnce({ agents: [], fetchedAt: null, unavailable: 'offline' })
  render(store, null)
  await act(async () => {})
  expect(store.acpRegistry).toHaveBeenCalledTimes(1)
  act(() => root.render(null))
  vi.mocked(store.acpRegistry).mockResolvedValue({ fetchedAt: 1, agents: [registryAgent('delta', 'Delta')] })
  render(store, null)
  await act(async () => {})
  expect(store.acpRegistry).toHaveBeenCalledTimes(2)
  expect(container.querySelector('button[aria-label="Add Delta"]')).not.toBeNull()
})

it('does not let a failed registry read hide the template offers', async () => {
  const { store } = rig(null)
  vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('beta', 'Beta')])
  vi.mocked(store.acpRegistry).mockRejectedValue(new Error('offline'))
  render(store, null)
  await act(async () => {})
  expect(container.querySelector('[aria-label="Installed on this Mac"]')?.textContent).toContain('Beta')
})

it.each(['nothing installed', 'already added', 'bridge only'])('offers nothing when detection finds %s', async (kind) => {
  const { store } = rig(null)
  vi.mocked(store.agentCatalog).mockResolvedValue(kind === 'nothing installed' ? [] : [{
    ...installedTemplate('beta', 'Beta'),
    registered: kind === 'already added',
    requires: { command: 'beta', found: kind !== 'bridge only' },
  }])
  render(store, null)
  await act(async () => {})
  expect(store.agentCatalog).toHaveBeenCalledTimes(1)
  expect(container.querySelector('[aria-label="Installed on this Mac"]')).toBeNull()
})

it('keeps other clients out of the draft pitch even with legacy history metadata', () => {
  const runtimes = ['Alpha', 'Beta', 'Gamma'].map((name) => ({
    ...harness.runtime(runtimeId(name.toLowerCase()), name),
    presentation: { name, ...(name === 'Gamma' ? {} : { historySource: `${name} CLI` }) },
  }))
  render(rig(null, new Map(), { runtimes, activeRuntime: runtimes[0]!.id }).store, null)
  const text = container.querySelector('[data-slot="conversation-empty-state"]')!.textContent
  expect(text).toContain('Describe a task.')
  expect(text).not.toContain('Sessions you start in')
  expect(text).not.toContain('Gamma CLI')
  expect(text).not.toContain('Codex')
  expect(text).not.toContain('only runtime')
})

it('omits history copy when no present runtime reads history through', () => {
  render(rig(null).store, null)
  expect(container.textContent).not.toContain('Sessions you start in')
})

it('draws before detection answers and ignores an answer after its deadline', async () => {
  vi.useFakeTimers()
  try {
    const { store } = rig(null)
    let finish!: (value: Awaited<ReturnType<AppStore['agentCatalog']>>) => void
    vi.mocked(store.agentCatalog).mockReturnValue(new Promise(resolve => { finish = resolve }))
    render(store, null)
    expect(container.textContent).toContain('What should we build?')
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    await act(async () => finish([installedTemplate('beta', 'Beta')]))
    expect(container.querySelector('[aria-label="Installed on this Mac"]')).toBeNull()
  } finally { vi.useRealTimers() }
})

it('keeps a refused add available for retry', async () => {
  const { store } = rig(null)
  vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('beta', 'Beta')])
  render(store, null)
  await act(async () => {})
  const add = () => container.querySelector<HTMLButtonElement>('button[aria-label="Add Beta"]')!
  await act(async () => add().click())
  expect(add().disabled).toBe(false)
  expect(store.addAgent).toHaveBeenCalledTimes(1)
})

it('keeps a successful add hidden after the empty pane remounts without rescanning', async () => {
  const { store } = rig(null)
  vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('beta', 'Beta')])
  vi.mocked(store.addAgent).mockResolvedValue(runtimeId('beta'))
  render(store, null)
  await act(async () => {})
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Add Beta"]')!.click())
  act(() => root.render(null))
  render(store, null)
  await act(async () => {})
  expect(store.agentCatalog).toHaveBeenCalledTimes(1)
  expect(container.querySelector('[aria-label="Installed on this Mac"]')).toBeNull()
})

it('offers a still-installed runtime again after it is removed', async () => {
  const { store } = rig(null)
  const snapshot = store.getSnapshot()
  const base = snapshot.runtimes
  const beta = { ...base[0]!, id: runtimeId('beta'), presentation: { name: 'Beta' } }
  Object.assign(snapshot, { runtimes: [...base, beta] })
  vi.mocked(store.agentCatalog)
    .mockResolvedValueOnce([{ ...installedTemplate('beta', 'Beta'), registered: true }])
    .mockResolvedValueOnce([installedTemplate('beta', 'Beta')])
  render(store, null)
  await act(async () => {})
  expect(container.querySelector('button[aria-label="Add Beta"]')).toBeNull()
  // The store invalidates the scan when a runtime leaves the catalogue.
  Object.assign(snapshot, { runtimes: base })
  invalidateInstalledAgents(store as never)
  render(store, null)
  await act(async () => {})
  expect(container.querySelector('button[aria-label="Add Beta"]')).not.toBeNull()
})

it('does not offer a registered runtime even when the scan has a stale unregistered row', async () => {
  const { store } = rig(null)
  vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('codex', 'Alpha')])
  render(store, null)
  await act(async () => {})
  expect(container.querySelector('[aria-label="Installed on this Mac"]')).toBeNull()
})

it.each([
  ['browser', false],
  ['apiKey', true],
] as const)('says what is kept where before a %s sign-in', async (flow, keepsKey) => {
  const info = harness.runtime('alpha', 'Alpha')
  const { store } = rig(null, new Map(), {
    runtimes: [{ ...info, capabilities: { ...info.capabilities, account: true } }],
    activeRuntime: info.id,
    accountsByRuntime: { [info.id]: { accounts: [], signInMethods: [{ id: flow, label: 'Sign in', flow }] } },
  })
  render(store, null)
  await act(async () => {})
  expect(container.textContent).toContain('your sign-in stays with it')
  expect(container.textContent?.includes('A key you paste is kept by HarnessDesk on this Mac.')).toBe(keepsKey)
  expect(container.textContent).not.toContain('never stores')
})

it('checks a sign-in made outside the app when the person says so', async () => {
  const info = harness.runtime('alpha', 'Alpha')
  const { store } = rig(null, new Map(), {
    runtimes: [{ ...info, capabilities: { ...info.capabilities, account: true } }],
    activeRuntime: info.id,
    accountsByRuntime: { [info.id]: { accounts: [], signInMethods: [{ id: 'cli', label: 'Sign in', flow: 'external' }] } },
  })
  let answer = () => {}
  const checkSignIn = vi.fn(() => new Promise<void>(resolve => { answer = resolve }))
  Object.assign(store, { checkSignIn })
  render(store, null)
  await act(async () => {})
  const button = [...container.querySelectorAll('button')].find(one => one.textContent === 'Check again')
  expect(container.textContent).not.toContain('updates on its own')
  await act(async () => { button!.click() })
  expect(checkSignIn).toHaveBeenCalledWith(info.id)
  expect([button!.textContent, button!.disabled]).toEqual(['Checking…', true])
  await act(async () => { answer() })
  expect([button!.textContent, button!.disabled]).toEqual(['Check again', false])
})

it('offers installed alternatives even while the selected runtime needs sign-in', async () => {
  const info = harness.runtime('alpha', 'Alpha')
  const { store } = rig(null, new Map(), {
    runtimes: [{ ...info, capabilities: { ...info.capabilities, account: true } }],
    activeRuntime: info.id,
    accountsByRuntime: { [info.id]: { accounts: [], signInMethods: [{ id: 'browser', label: 'Sign in', flow: 'browser' }] } },
  })
  vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('beta', 'Beta')])
  render(store, null)
  await act(async () => {})
  expect(container.textContent).toContain('Sign in to Alpha')
  expect(container.querySelector('button[aria-label="Add Beta"]')).not.toBeNull()
})

it('omits legacy history-source copy for multiple accounts', () => {
  const runtimes = ['one', 'two'].map(id => ({ ...harness.runtime(id, 'Alpha'), presentation: { name: 'Alpha', historySource: 'Alpha CLI' } }))
  render(rig(null, new Map(), { runtimes, activeRuntime: runtimes[0]!.id }).store, null)
  expect(container.querySelector('[data-slot="conversation-empty-state"]')!.textContent)
    .not.toContain('Sessions you start in')
})

it('draft Details names the folder by its last part, with its full path on hover (#1720)', () => {
  render(rig(null, new Map(), { workspace: { path: '/work/long/project/first-run-1720', name: 'first-run-1720' } as AppSnapshot['workspace'] }).store, null)
  const facts = container.querySelector('[aria-label="Workspace facts"]')!
  const folder = [...facts.querySelectorAll('[data-slot="summary-item"]')].find(one => one.querySelector('dt')?.textContent === 'Folder')!
  expect(folder.querySelector('[data-slot="summary-value"]')?.textContent).toBe('first-run-1720')
  expect(folder.querySelector('[data-slot="middle-truncate"]')).toBeNull()
  expect(folder.getAttribute('title')).toBe('/work/long/project/first-run-1720')
  expect(container.textContent).not.toContain('reported for this draft')
  expect(container.querySelector('[aria-label="Plan"]')).toBeNull()
})

it('opens a long finished conversation at the latest reply despite layout scroll events', async () => {
  const resize: (() => void)[] = []
  vi.stubGlobal('ResizeObserver', class {
    active = false
    constructor(callback: ResizeObserverCallback) { resize.push(() => { if (this.active) callback([], this as unknown as ResizeObserver) }) }
    observe() { this.active = true }
    disconnect() { this.active = false }
    unobserve() {}
  })
  try {
    render(rig(session({ turns: Array.from({ length: 30 }, (_, index) => ({
      id: turnId(`finished-${index}`), status: 'completed' as const,
      items: [{ id: itemId(`reply-${index}`), type: 'assistantMessage' as const, text: `Finished reply ${index}` }],
    })) })).store)
    const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
    let height = 800
    Object.defineProperties(scroll, { scrollHeight: { get: () => height }, clientHeight: { get: () => 400 } })
    act(() => resize.forEach(callback => callback()))
    expect(scroll.scrollTop).toBe(800)
    // Late layout/scroll anchoring can deliver a scroll after our own marker
    // expires, before ResizeObserver reports the final transcript height.
    delete scroll.dataset.autoscrolling
    height = 2400
    act(() => scroll.dispatchEvent(new Event('scroll', { bubbles: true })))
    act(() => resize.forEach(callback => callback()))
    expect(scroll.scrollTop).toBe(2400)
    expect(jumpToLatest()).toBeUndefined()
  } finally { vi.unstubAllGlobals() }
})


it.each(['earlier', 'latest'])('map navigation to the %s reply preserves follow according to its destination', async destinationKind => {
  const resize: (() => void)[] = []
  vi.stubGlobal('ResizeObserver', class {
    active = false
    constructor(callback: ResizeObserverCallback) { resize.push(() => { if (this.active) callback([], this as unknown as ResizeObserver) }) }
    observe() { this.active = true }
    disconnect() { this.active = false }
    unobserve() {}
  })
  const bounds = vi.mocked(HTMLElement.prototype.getBoundingClientRect).getMockImplementation()!
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.matches('[data-part] > *') ? new DOMRect(100, 0, 600, 40) : bounds.call(this)
  })
  try {
    render(rig(session({ turns: Array.from({ length: 8 }, (_, i) => ({ ...transcriptSession().turns[0]!, id: turnId(`map-${i}`) })) })).store)
    const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
    let scrollTop = 0
    Object.defineProperties(scroll, {
      scrollHeight: { value: 1600 }, clientHeight: { value: 400 },
      scrollTop: { get: () => scrollTop, set: value => { scrollTop = Math.min(value, 1200) } },
    })
    act(() => resize.forEach(callback => callback()))
    const map = container.querySelector<HTMLElement>('[aria-label="Jump to a message"]')!
    expect(map).not.toBeNull()
    const destinations = [...scroll.querySelectorAll<HTMLElement>('[data-part="answer"]')]
    const latest = destinationKind === 'latest'
    const destination = latest ? destinations.at(-1)! : destinations[0]!
    const top = latest ? 1200 : 100
    ;[...map.children].forEach((mark, index) => Object.defineProperty(mark, 'offsetTop', { value: index * 10 }))
    destination.scrollIntoView = vi.fn(() => {
      scroll.scrollTop = top
      scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
      // Chromium emits scrollend before React commits the scroll's pin update.
      scroll.dispatchEvent(new Event('scrollend', { bubbles: true }))
    })
    act(() => map.dispatchEvent(new MouseEvent('click', { bubbles: true, clientY: latest ? 1000 : 0 })))
    expect(destination.scrollIntoView).toHaveBeenCalled()
    act(() => resize.forEach(callback => callback()))
    expect(scroll.scrollTop).toBe(top)
    if (latest) expect(jumpToLatest()).toBeUndefined()
    else expect(jumpToLatest()).toBeDefined()
    await act(async () => {})
  } finally { geometry.mockRestore(); vi.unstubAllGlobals() }
})

// jsdom mounts a zero-height thread. Model the first layout and its
// non-gesture scroll to the end before delivering any user input.
const startAtEnd = (scroll: HTMLElement, range = 1200) => {
  Object.defineProperties(scroll, { scrollHeight: { value: range + 400 }, clientHeight: { value: 400 } })
  scroll.scrollTop = range
  scroll.dispatchEvent(new Event('scroll'))
}

it.each(['scrollend', 'timeout'])('keeps a control scrolled into view by focus after %s and a reply update', async end => {
  vi.useFakeTimers()
  try {
    render(rig(transcriptSession()).store)
    const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
    startAtEnd(scroll)
    const control = document.createElement('button')
    scroll.appendChild(control)
    act(() => {
      keyboardFocus(control)
      scroll.scrollTop = 600
      scroll.dispatchEvent(new Event('scroll'))
      if (end === 'scrollend') scroll.dispatchEvent(new Event('scrollend'))
      else vi.advanceTimersByTime(151)
    })
    expect(scroll.scrollTop).toBe(600)
    expect(jumpToLatest()).toBeDefined()
    render(rig(transcriptSession()).store)
    expect(scroll.scrollTop).toBe(600)
    expect(document.activeElement).toBe(control)
    await act(async () => {})
  } finally { vi.useRealTimers() }
})

const growingTranscript = (scroll: HTMLElement) => {
  let height = 1600, top = 1200
  Object.defineProperties(scroll, {
    scrollHeight: { get: () => height }, clientHeight: { value: 400 },
    scrollTop: { get: () => top, set: value => { top = Math.min(value, height - 400) } },
  })
  act(() => scroll.dispatchEvent(new Event('scroll')))
  return (by: number) => { height += by }
}

it.each([20, 300])('follows a reply growing by %d px only while the focused row stays visible', async growth => {
  vi.useFakeTimers()
  try {
    render(rig(transcriptSession()).store)
    const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
    const control = document.createElement('button')
    scroll.appendChild(control)
    const grow = growingTranscript(scroll)
    scroll.getBoundingClientRect = () => new DOMRect(0, 100, 600, 400)
    control.getBoundingClientRect = () => new DOMRect(50, 250, 90, 28)
    act(() => {
      keyboardFocus(control)
      grow(growth)
      vi.advanceTimersByTime(151)
    })
    expect(document.activeElement).toBe(control)
    expect(scroll.scrollTop).toBe(growth === 20 ? 1220 : 1200)
    expect(Boolean(jumpToLatest())).toBe(growth === 300)
    await act(async () => {})
  } finally { vi.useRealTimers() }
})

it('makes room for a focused row at the bottom when Jump to latest appears', async () => {
  render(rig(transcriptSession()).store)
  const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
  const control = document.createElement('button')
  scroll.appendChild(control)
  const grow = growingTranscript(scroll)
  scroll.getBoundingClientRect = () => new DOMRect(0, 100, 600, scroll.hasAttribute('data-following-end') ? 400 : 364)
  control.style.outlineWidth = '2px'
  control.style.outlineOffset = '2px'
  control.getBoundingClientRect = () => new DOMRect(50, 464 - (scroll.scrollTop - 1200), 90, 28)
  act(() => {
    keyboardFocus(control)
    grow(600)
    scroll.dispatchEvent(new Event('scrollend'))
  })
  expect(jumpToLatest()).toBeDefined()
  expect(document.activeElement).toBe(control)
  expect(scroll.scrollTop).toBe(1232)
  expect(control.getBoundingClientRect().bottom + 4).toBe(scroll.getBoundingClientRect().bottom)
  await act(async () => {})
})

it.each(['scrollend', 'timeout'])('keeps following during downward momentum as content grows until %s', async end => {
  vi.useFakeTimers()
  try {
    render(rig(transcriptSession()).store)
    const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
    const grow = growingTranscript(scroll)
    act(() => {
      scroll.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 2 }))
      grow(20)
      scroll.scrollTop += 2
      scroll.dispatchEvent(new Event('scroll'))
    })
    expect(jumpToLatest()).toBeUndefined()
    act(() => {
      if (end === 'scrollend') scroll.dispatchEvent(new Event('scrollend'))
      else vi.advanceTimersByTime(151)
    })
    expect(scroll.scrollTop).toBe(1220)
    await act(async () => {})
  } finally { vi.useRealTimers() }
})

it('a window PageUp releases follow through native scroll events in the keyboard pane', async () => {
  render(rig(transcriptSession()).store, KEY, {}, true)
  const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
  startAtEnd(scroll)
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    scroll.scrollTop = 100
    scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  expect(jumpToLatest()).toBeDefined()
  await act(async () => {})
})

it.each([80, 210, 239, 240, 1200])('keeps small scrolls separate from follow with %d px of overflow', async range => {
  render(rig(transcriptSession()).store)
  const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
  startAtEnd(scroll, range)
  const move = (distance: number, deltaY = -20) => act(() => {
    scroll.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY }))
    scroll.scrollTop = range - distance
    scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
    scroll.dispatchEvent(new Event('scrollend', { bubbles: true }))
  })
  move(20)
  expect(jumpToLatest()).toBeDefined()
  move(40)
  expect(scroll.scrollTop).toBe(range - 40)
  expect(jumpToLatest()).toBeDefined()
  move(20, 20)
  expect(jumpToLatest()).toBeDefined()
  move(0, 20)
  expect(jumpToLatest()).toBeUndefined()
  await act(async () => {})
})

it('keeps gesture intent through a near-bottom first frame and a distant last frame', async () => {
  render(rig(transcriptSession()).store)
  const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
  startAtEnd(scroll)
  act(() => {
    scroll.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -100 }))
    scroll.scrollTop = 1199
    scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  expect(jumpToLatest()).toBeUndefined()
  act(() => {
    scroll.scrollTop = 100
    scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  expect(jumpToLatest()).toBeDefined()
  await act(async () => {})
})

it.each(['textarea', 'input', 'div'])('ignores scroll keys while an editable %s has focus', async tag => {
  render(rig(transcriptSession()).store)
  const editor = document.createElement(tag)
  if (tag === 'div') { editor.setAttribute('contenteditable', 'true'); editor.tabIndex = 0 }
  container.append(editor)
  const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
  startAtEnd(scroll)
  act(() => {
    editor.focus()
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    scroll.scrollTop = 100
    scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  expect(jumpToLatest()).toBeUndefined()
  await act(async () => {})
})

it.each(['scrollend', 'timeout'])('expires gesture intent on %s before a later layout scroll', async end => {
  vi.useFakeTimers()
  try {
    render(rig(transcriptSession()).store)
    const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
    startAtEnd(scroll)
    act(() => {
      scroll.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -100 }))
      scroll.scrollTop = 1199
      scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
      if (end === 'scrollend') scroll.dispatchEvent(new Event('scrollend', { bubbles: true }))
      else vi.advanceTimersByTime(151)
      scroll.scrollTop = 100
      scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    expect(jumpToLatest()).toBeUndefined()
    await act(async () => {})
  } finally { vi.useRealTimers() }
})


it.each([
  ['scrollend', 1], ['timeout', 1], ['scrollend', 10], ['timeout', 10],
] as const)('respects follow after %s when content grows during a %d px scroll', async (end, distance) => {
  vi.useFakeTimers()
  const resize: (() => void)[] = []
  vi.stubGlobal('ResizeObserver', class {
    active = false
    constructor(callback: ResizeObserverCallback) { resize.push(() => { if (this.active) callback([], this as unknown as ResizeObserver) }) }
    observe() { this.active = true }
    disconnect() { this.active = false }
    unobserve() {}
  })
  try {
    render(rig(transcriptSession()).store)
    const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
    let height = 1600
    // Clamp like a browser: assigning scrollHeight ends at scrollHeight - clientHeight.
    let top = 0
    Object.defineProperties(scroll, {
      scrollHeight: { get: () => height }, clientHeight: { value: 400 },
      scrollTop: { get: () => top, set: value => { top = Math.min(value, height - 400) } },
    })
    act(() => resize.forEach(callback => callback()))
    expect(scroll.scrollTop).toBe(1200)
    act(() => {
      scroll.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -10 }))
      scroll.scrollTop = 1200 - distance
      scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    height = 1800
    act(() => resize.forEach(callback => callback()))
    expect(scroll.scrollTop).toBe(1200 - distance)
    act(() => {
      if (end === 'scrollend') scroll.dispatchEvent(new Event('scrollend', { bubbles: true }))
      else vi.advanceTimersByTime(151)
    })
    if (distance === 1) {
      expect(scroll.scrollTop).toBe(1400)
      expect(jumpToLatest()).toBeUndefined()
    } else {
      expect(scroll.scrollTop).toBe(1200 - distance)
      expect(jumpToLatest()).toBeDefined()
    }
    await act(async () => {})
  } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
})

it('ignores a scroll key when the keyboard is elsewhere in a side by side grid', async () => {
  render(rig(transcriptSession()).store, KEY, {}, false)
  const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
  startAtEnd(scroll)
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    scroll.scrollTop = 100
    scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  expect(jumpToLatest()).toBeUndefined()
  await act(async () => {})
})

const focusedIn = (id: string): Partial<AppSnapshot> => {
  const workbench = emptyWorkbench()
  return { workbench: { ...workbench, main: { ...workbench.main, focused: id } } }
}

it('a window PageUp releases follow in the focused pane with no pointer history', async () => {
  const resize: (() => void)[] = []
  vi.stubGlobal('ResizeObserver', class {
    active = false
    constructor(callback: ResizeObserverCallback) { resize.push(() => { if (this.active) callback([], this as unknown as ResizeObserver) }) }
    observe() { this.active = true }
    disconnect() { this.active = false }
    unobserve() {}
  })
  try {
    render(rig(transcriptSession(), new Map(), focusedIn('p1')).store)
    const scroll = container.querySelector<HTMLElement>('[data-live-transcript]')!
    let top = 0
    Object.defineProperties(scroll, {
      scrollHeight: { value: 1600 }, clientHeight: { value: 400 },
      scrollTop: { get: () => top, set: value => { top = Math.min(value, 1200) } },
    })
    act(() => resize.forEach(callback => callback()))
    expect(scroll.scrollTop).toBe(1200)
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
      scroll.scrollTop = 100
      scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    expect(jumpToLatest()).toBeDefined()
    act(() => resize.forEach(callback => callback()))
    expect(scroll.scrollTop).toBe(100)
    await act(async () => {})
  } finally { vi.unstubAllGlobals() }
})

it('a window PageUp reaches only the focused pane when two are visible and the pointer touched neither', async () => {
  const store = rig(transcriptSession(), new Map(), focusedIn('a')).store
  const pane = (id: string) => (
    <PaneProvider scope={{ paneId: id, view: { kind: 'conversation', session: KEY as never }, sessionKey: KEY as never }}>
      <Conversation onChooseProject={() => {}} onSignIn={() => {}} onOpenUsage={() => {}} onOpenRuntimes={() => {}} />
    </PaneProvider>
  )
  act(() => root.render(<StoreProvider store={store}><TopBarProvider>{pane('a')}{pane('b')}</TopBarProvider></StoreProvider>))
  const scrolls = [...container.querySelectorAll<HTMLElement>('[data-live-transcript]')]
  expect(scrolls).toHaveLength(2)
  for (const scroll of scrolls) startAtEnd(scroll)
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    scrolls[0]!.scrollTop = 100
    scrolls[0]!.dispatchEvent(new Event('scroll', { bubbles: true }))
    scrolls[1]!.scrollTop = 100
    scrolls[1]!.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  const jumps = [...container.querySelectorAll('button')].filter(button => button.textContent === 'Jump to latest')
  expect(jumps).toHaveLength(1)
  const shellOf = (node: Element) => node.closest('[data-slot="conversation-shell"]')!
  expect(shellOf(scrolls[0]!).contains(jumps[0]!)).toBe(true)
  expect(shellOf(scrolls[0]!).hasAttribute('data-dock-in-flow')).toBe(true)
  expect(shellOf(scrolls[1]!).contains(jumps[0]!)).toBe(false)
  // It stands on the dock's own ground at the reading area's bottom edge, never floated over the transcript's words.
  expect(jumps[0]!.closest('[data-slot="conversation-dock"]')).not.toBeNull()
  expect(scrolls[0]!.contains(jumps[0]!)).toBe(false)
  await act(async () => {})
})

it('routes window scroll keys only to the last transcript touched by the pointer', async () => {
  const store = rig(transcriptSession()).store
  act(() => root.render(<StoreProvider store={store}><TopBarProvider>
    <Conversation onChooseProject={() => {}} onSignIn={() => {}} onOpenUsage={() => {}} onOpenRuntimes={() => {}} />
    <Conversation onChooseProject={() => {}} onSignIn={() => {}} onOpenUsage={() => {}} onOpenRuntimes={() => {}} />
  </TopBarProvider></StoreProvider>))
  const scrolls = [...container.querySelectorAll<HTMLElement>('[data-live-transcript]')]
  expect(scrolls).toHaveLength(2)
  for (const scroll of scrolls) startAtEnd(scroll)
  act(() => {
    scrolls[0]!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
    scrolls[1]!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    for (const scroll of scrolls) {
      scroll.scrollTop = 100
      scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
    }
  })
  expect([...container.querySelectorAll('button')].filter(button => button.textContent === 'Jump to latest')).toHaveLength(1)
  await act(async () => {})
})


it('keeps a menu view live while its conversation is open', () => {
  const original = views.get('board')!
  registerView({ ...original, label: 'Synthetic live view', menu: true,
    live: (snapshot) => snapshot.activeSessionKey === KEY && (snapshot.tasks.get(KEY) ?? []).some((task) => task.state === 'running') })
  try {
    const { store } = rig(session())
    let current = store.getSnapshot()
    const listeners = new Set<() => void>()
    const showView = vi.fn()
    Object.assign(store, {
      getSnapshot: () => current,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
      showView,
    })
    render(store)
    const more = container.querySelector<HTMLButtonElement>('header button[aria-label="More"]')
    expect(more).not.toBeNull()
    act(() => more!.click())
    const viewRow = () => [...document.body.querySelectorAll<HTMLElement>('[role^=menuitem]')]
      .find((item) => item.textContent?.includes('Synthetic live view'))
    expect(viewRow()).toBeDefined()
    expect(viewRow()?.textContent).not.toContain('Live')
    act(() => {
      current = { ...current, tasks: new Map([[KEY, [{ id: 'synthetic-task', label: 'Synthetic task', kind: 'command', state: 'running', stoppable: true }]]]) }
      for (const listener of listeners) listener()
    })
    expect(viewRow()?.textContent).toContain('Live')
    act(() => viewRow()!.click())
    expect(showView).toHaveBeenCalledWith('board')
  } finally { registerView(original) }
})


it('opens loopback transcript links in the owning conversation browser', async () => {
  const urls = ['http://localhost:5733/', 'http://127.0.0.2:5733/page', 'http://[::1]:5733/']
  const { store } = rig(session({ turns: [{ id: turnId('local-links'), status: 'completed', items: [{ id: itemId('local-message'), type: 'assistantMessage', text: urls.map((url, at) => `[Local ${at}](${url})`).join(' ') }] }] }))
  const open = vi.fn(); store.openBrowser = open
  render(store); await act(async () => {})
  for (const [at, url] of urls.entries()) {
    const link = [...container.querySelectorAll('a')].find(a => a.textContent === `Local ${at}`)!
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    act(() => link.dispatchEvent(click))
    expect(click.defaultPrevented, url).toBe(true)
    expect(open).toHaveBeenLastCalledWith(url, { profile: sessionBrowserProfile('codex', 's-1') })
    const modified = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })
    act(() => link.dispatchEvent(modified))
    expect(modified.defaultPrevented).toBe(false)
  }
  expect(open).toHaveBeenCalledTimes(urls.length)
})

// UX round 12-15: a bare `http://[::1]:5173/` in a reply was plain text, so clicking it opened nothing.
it('opens a bare bracketed IPv6 address in a reply in the owning conversation browser', async () => {
  const { store } = rig(session({ turns: [{ id: turnId('bare-local'), status: 'completed', items: [{ id: itemId('bare-message'), type: 'assistantMessage', text: 'Bloom runs at **http://[::1]:5173/**. Or try http://[::1]:5173/docs, then stop.' }] }] }))
  const open = vi.fn(); store.openBrowser = open
  render(store); await act(async () => {})
  const links = [...container.querySelectorAll('a')].filter(a => a.textContent?.startsWith('http://[::1]'))
  expect(links.map(a => a.textContent)).toEqual(['http://[::1]:5173/', 'http://[::1]:5173/docs'])
  for (const link of links) act(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
  expect(open.mock.calls.map(([url]) => url)).toEqual(['http://[::1]:5173/', 'http://[::1]:5173/docs'])
})

describe('the first-run welcome (#2346)', () => {
  it('reads Ready once the runtime has named its account, however old its usage reading is', async () => {
    const runtimes = [
      { id: 'beta', name: 'Beta', presentation: { name: 'Beta' }, capabilities: { account: true } },
    ]
    const { store } = rig(null, new Map(), {
      historyLoaded: true, deskWorked: false, runtimes: runtimes as never, activeRuntime: runtimeId('beta'),
      healthByRuntime: { [runtimeId('beta')]: { state: 'ready' } },
      accountsByRuntime: { [runtimeId('beta')]: { accounts: [{ kind: 'agent', label: 'dev@example.com' }], signInMethods: [] } },
      usage: [{
        runtime: runtimeId('beta'), account: 'dev@example.com', plan: null, lanes: [], credits: null, reached: null,
        source: { kind: 'local', label: 'from its own files' }, fetchedAt: Date.now() - 600_000, staleAfterMs: 120_000, error: null,
      }],
    } as unknown as Partial<AppSnapshot>)
    render(store, null)
    await act(async () => {})
    const row = [...container.querySelectorAll<HTMLElement>('[aria-label="Runtimes"] [data-slot="row"]')].find(one => one.textContent?.includes('Beta'))!
    expect(row.querySelector('[data-slot="chip"]')?.textContent).toBe('Ready')
  })

  const welcome = () => container.querySelector('[data-first-run="welcome"]')
  const worked = { id: sessionId('done'), runtime: runtimeId('codex'), cwd: '/repo', status: { type: 'idle' }, createdAt: 1, updatedAt: 2, lastCompletedAt: 2 }

  it('opens a new draft on a desk that has not finished a turn', async () => {
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false })
    vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('beta', 'Beta')])
    vi.mocked(store.addAgent).mockImplementation(async ({ template }) => runtimeId(template!))
    render(store, null)
    await act(async () => {})
    expect(welcome()?.textContent).toContain('Welcome to HarnessDesk')
    expect(container.textContent).not.toContain('What should we build?')
    const rows = container.querySelector('[aria-label="Runtimes"]')!
    expect(rows.textContent).toContain('Codex')
    // The draft's runtime is marked on its name's line, with no sentence under it (rule 9).
    expect(rows.textContent).not.toContain('Runs your tasks')
    const codexRow = [...rows.querySelectorAll<HTMLElement>('[data-slot="row"]')].find(row => row.textContent?.includes('Codex'))!
    const selected = [...codexRow.querySelectorAll<HTMLElement>('[data-slot="chip"]')].find(chip => chip.textContent === 'Selected')!
    expect(selected.getAttribute('title')).toBe('Codex runs your tasks.')
    expect(codexRow.querySelector('[data-slot="row-desc"]')).toBeNull()
    // The offer is a row of the list, not the strip below the pane.
    expect(container.querySelector('[aria-label="Installed on this Mac"]')).toBeNull()
    // Add read as installing (blind test round 26); its hover says it is not.
    expect(rows.querySelector('button[aria-label="Add Beta"]')?.getAttribute('title'))
      .toBe('Add Beta to HarnessDesk. It is already installed on this Mac, so nothing is installed; it uses its own sign-in.')
    await act(async () => rows.querySelector<HTMLButtonElement>('button[aria-label="Add Beta"]')!.click())
    expect(store.addAgent).toHaveBeenCalledWith({ template: 'beta' })
    expect(welcome()?.textContent).toContain('Working in repo')
  })

  it('keeps the examples ahead of the runtime list from first paint', async () => {
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false })
    render(store, null)
    await act(async () => {})
    const rows = welcome()!.querySelector('[aria-label="Runtimes"]')!
    const examples = welcome()!.querySelector('[aria-label="Examples"]')!
    expect(examples.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(rows.textContent).not.toContain('Not checked yet')
  })

  it('keeps folded offers folded when an agent is added in place', async () => {
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false })
    vi.mocked(store.agentCatalog).mockResolvedValue([
      installedTemplate('beta', 'Beta'), installedTemplate('gamma', 'Gamma'), installedTemplate('delta', 'Delta'),
    ])
    const snapshot = store.getSnapshot()
    const listeners = new Set<() => void>()
    store.subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener) }
    vi.mocked(store.addAgent).mockImplementation(async () => {
      const id = runtimeId('beta')
      Object.assign(snapshot, { runtimes: [...snapshot.runtimes, { id, presentation: { name: 'Beta' }, capabilities: {} }] })
      for (const listener of listeners) listener()
      return id
    })
    render(store, null)
    await act(async () => {})
    expect(welcome()?.querySelector('button[aria-label="Add Delta"]')).toBeNull()
    await act(async () => welcome()!.querySelector<HTMLButtonElement>('button[aria-label="Add Beta"]')!.click())
    expect(store.selectRuntime).toHaveBeenCalledWith('beta', expect.objectContaining({ thisChat: true, remember: false }))
    expect(welcome()?.querySelector('button[aria-label="Add Delta"]')).toBeNull()
  })

  it('keeps the person’s choice when Add finishes', async () => {
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false })
    vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('beta', 'Beta')])
    vi.mocked(store.addAgent).mockResolvedValue(runtimeId('beta'))
    Object.assign(store.getSnapshot(), { draftRuntimeChoices: new Map([[0, 'person']]) })
    render(store, null)
    await act(async () => {})
    await act(async () => welcome()!.querySelector<HTMLButtonElement>('button[aria-label="Add Beta"]')!.click())
    expect(store.addAgent).toHaveBeenCalledWith({ template: 'beta' })
    expect(store.selectRuntime).not.toHaveBeenCalled()
  })

  it.each([
    ['a committed repository, whose first task gets a worktree', { git: { branch: 'main', sha: 'a'.repeat(40) }, repo: { root: '/repo', worktree: false } }, null, true],
    ['a repository whose folder itself was chosen', { git: { branch: 'main', sha: 'a'.repeat(40) }, repo: { root: '/repo', worktree: false } }, { kind: 'existing', path: '/repo', branch: 'main' }, false],
    ['a folder outside git', { git: null, repo: null }, null, false],
  ])('says where the changes will be for %s', async (_name, facts, draftPlace, separate) => {
    const workspace = { path: '/repo', name: 'repo', lastOpenedAt: 1, realPath: '/repo', checkoutRoot: '/repo', ...facts }
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false, workspace, draftPlace } as never)
    Object.assign(store, { worktreeStartingPoint: vi.fn(async () => null) })
    render(store, null)
    await act(async () => {})
    expect(welcome()?.textContent).toContain('Working in repo')
    expect(welcome()!.textContent!.includes('Changes go to a separate copy, a new worktree, until you merge them.')).toBe(separate)
  })

  it('checks a runtime as soon as Add makes it, and says so until it answers', async () => {
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false })
    vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('beta', 'Beta')])
    let current = store.getSnapshot()
    const listeners = new Set<() => void>()
    const publish = (next: Partial<AppSnapshot>) => act(() => {
      current = { ...current, ...next }
      for (const listener of listeners) listener()
    })
    Object.assign(store, {
      getSnapshot: () => current,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    })
    vi.mocked(store.selectRuntime).mockImplementation(async runtime => {
      current = { ...current, activeRuntime: runtime }
      for (const listener of listeners) listener()
    })
    let answer!: () => void
    vi.mocked(store.checkRuntime).mockReturnValue(new Promise<void>(resolve => { answer = resolve }))
    vi.mocked(store.addAgent).mockImplementation(async ({ template }) => {
      // The host's runtime/added lands before the register call answers.
      current = { ...current, runtimes: [...current.runtimes, { id: runtimeId(template!), name: 'Beta', presentation: { name: 'Beta' }, capabilities: { account: true } } as unknown as AppSnapshot['runtimes'][number]] }
      for (const listener of listeners) listener()
      return runtimeId(template!)
    })
    render(store, null)
    await act(async () => {})
    const rows = () => container.querySelector('[aria-label="Runtimes"]')!
    await act(async () => rows().querySelector<HTMLButtonElement>('button[aria-label="Add Beta"]')!.click())
    expect(store.checkRuntime).toHaveBeenCalledWith('beta')
    const beta = () => [...rows().querySelectorAll<HTMLElement>('[data-slot="chip"]')].find(chip => chip.closest('[data-slot="row"]')?.textContent?.includes('Beta'))
    expect(beta()?.textContent).toBe('Checking…')
    // The answer settles the row on what the runtime said, not on the probe.
    publish({ accountsByRuntime: { ...current.accountsByRuntime, [runtimeId('beta')]: { accounts: [], signInMethods: [] } } })
    expect(beta()?.textContent).toBe('Sign in needed')
    await act(async () => answer())
    expect(beta()?.textContent).toBe('Sign in needed')
    const added = beta()?.closest('[data-slot="row"]')
    expect(added?.textContent).toContain('Selected')
    expect(added?.querySelector('button')?.textContent).toBe('Sign in')
    expect(welcome()?.querySelector('[aria-label="Examples"]')).not.toBeNull()
  })

  it('asks a runtime as soon as Use picks it, and says so until it answers', async () => {
    const runtimes = [
      { id: 'codex', name: 'OpenAI Codex', presentation: { name: 'Codex' }, capabilities: { account: false } },
      { id: 'beta', name: 'Beta', presentation: { name: 'Beta' }, capabilities: { account: true } },
    ]
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false, runtimes: runtimes as never, activeRuntime: runtimeId('codex') })
    let current = store.getSnapshot()
    const listeners = new Set<() => void>()
    const publish = (next: Partial<AppSnapshot>) => act(() => {
      current = { ...current, ...next }
      for (const listener of listeners) listener()
    })
    Object.assign(store, {
      getSnapshot: () => current,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    })
    let answer!: () => void
    vi.mocked(store.checkRuntime).mockReturnValue(new Promise<void>(resolve => { answer = resolve }))
    render(store, null)
    await act(async () => {})
    const beta = () => [...container.querySelectorAll<HTMLElement>('[aria-label="Runtimes"] [data-slot="row"]')].find(row => row.textContent?.includes('Beta'))!
    const state = () => beta().querySelector('[data-slot="chip"]')?.textContent
    expect(state()).toBeUndefined()
    await act(async () => beta().querySelector<HTMLButtonElement>('button[aria-label="Use Beta"]')!.click())
    expect(store.selectRuntime).toHaveBeenCalledWith('beta')
    expect(store.checkRuntime).toHaveBeenCalledWith('beta')
    expect(state()).toBe('Checking…')
    // The answer settles the row on what the runtime said.
    publish({ accountsByRuntime: { [runtimeId('beta')]: { accounts: [], signInMethods: [] } } })
    expect(state()).toBe('Sign in needed')
    await act(async () => answer())
    expect(state()).toBe('Sign in needed')
  })

  it('uses the installed template’s brand on a first-run offer', async () => {
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false })
    vi.mocked(store.agentCatalog).mockResolvedValue([{ ...installedTemplate('grok-build', 'Grok Build'), brand: 'cursor' }])
    render(store, null)
    await act(async () => {})
    expect(welcome()?.querySelector('button[aria-label="Add Grok Build"]')).not.toBeNull()
    expect(welcome()?.querySelector('.brand-cursor')).not.toBeNull()
  })

  it('keeps each row where it was while the card is open, so a second click lands where aimed', async () => {
    const runtimes = [{ id: 'codex', name: 'OpenAI Codex', presentation: { name: 'Codex' }, capabilities: {} }]
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false, runtimes: runtimes as never })
    vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('beta', 'Beta'), installedTemplate('gamma', 'Gamma')])
    vi.mocked(store.addAgent).mockImplementation(async ({ template }) => {
      runtimes.push({ id: template!, name: template!, presentation: { name: template === 'gamma' ? 'Gamma' : 'Beta' }, capabilities: {} })
      return runtimeId(template!)
    })
    render(store, null)
    await act(async () => {})
    const names = () => [...container.querySelectorAll('[aria-label="Runtimes"] [data-slot="row"]')].map(row => /Codex|Beta|Gamma/.exec(row.textContent!)![0])
    const before = names()
    expect(before).toEqual(['Codex', 'Beta', 'Gamma'])
    // Adding the later one would, in natural order, hoist it above Beta.
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Add Gamma"]')!.click())
    expect(names()).toEqual(['Codex', 'Beta', 'Gamma'])
  })

  it('shows the name a person knows the program by beside its own', async () => {
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false })
    vi.mocked(store.agentCatalog).mockResolvedValue([{ ...installedTemplate('grok-build', 'Grok Build'), brand: 'cursor', alias: 'Cursor' }])
    render(store, null)
    await act(async () => {})
    expect(welcome()?.textContent).toContain('Grok Build')
    expect(welcome()?.querySelector('[title="Also known as Cursor"]')?.textContent).toBe('Cursor')
  })

  it('an example fills the composer and sends nothing', async () => {
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false })
    render(store, null)
    await act(async () => {})
    const heard: unknown[] = []
    const listen = (event: Event) => heard.push((event as CustomEvent).detail)
    window.addEventListener('harnessdesk:compose', listen)
    try {
      const example = [...welcome()!.querySelectorAll('button')].find(button => button.textContent === 'Explain this project')!
      await act(async () => example.click())
    } finally {
      window.removeEventListener('harnessdesk:compose', listen)
    }
    expect(heard[0]).toMatchObject({ text: 'Explain this project', replace: true })
    expect(store.send).not.toHaveBeenCalled()
  })

  it('asks about archived work before opening the welcome, and keeps the plain pane meanwhile', async () => {
    const { store } = rig(null, new Map(), { historyLoaded: true })
    store.checkDeskWorked = vi.fn(async () => {})
    render(store, null)
    await act(async () => {})
    expect(store.checkDeskWorked).toHaveBeenCalled()
    expect(welcome()).toBeNull()
    expect(container.textContent).toContain('What should we build?')
  })

  it('keeps the plain pane until the index answers, and once the desk has worked', async () => {
    const { store } = rig(null)
    render(store, null)
    await act(async () => {})
    expect(welcome()).toBeNull()
    expect(container.textContent).toContain('What should we build?')
    const done = rig(null, new Map(), { historyLoaded: true, deskWorked: false, history: [worked] as never })
    render(done.store, null)
    await act(async () => {})
    expect(welcome()).toBeNull()
    // A sidebar filtered to another agent still knows the desk has worked.
    const filtered = rig(null, new Map(), { historyLoaded: true, deskWorked: false, history: [], historyIdentity: [worked] as never })
    render(filtered.store, null)
    await act(async () => {})
    expect(welcome()).toBeNull()
  })

  it('names the moves that make the desk ready while nothing is', async () => {
    const signedOut = { id: 'codex', name: 'OpenAI Codex', presentation: { name: 'Codex' }, capabilities: { account: true } }
    const { store } = rig(null, new Map(), {
      historyLoaded: true, deskWorked: false, runtimes: [signedOut] as never, activeRuntime: runtimeId('codex'),
      accountsByRuntime: { codex: { accounts: [], signInMethods: [{ id: 'browser', label: 'Sign in', flow: 'browser' }] } } as never,
    })
    vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('beta', 'Beta')])
    render(store, null)
    await act(async () => {})
    expect(welcome()?.textContent).toContain('Sign in to Codex, or add Beta, and the desk is ready.')
    expect(container.querySelector('button[aria-label="Add Beta"]')?.textContent).toBe('Add and use')
    expect([...welcome()!.querySelectorAll('button')].some(button => button.textContent === 'Sign in')).toBe(true)
    // No examples and no folder until a runtime can take a task.
    expect(welcome()?.textContent).not.toContain('Or start from an example')
  })

  it('names folded offers and opens their Add actions without growing the welcome list', async () => {
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false, workspace: null })
    vi.mocked(store.agentCatalog).mockResolvedValue(['beta', 'gamma', 'delta', 'epsilon'].map(key => installedTemplate(key, key[0]!.toUpperCase() + key.slice(1))))
    render(store, null)
    await act(async () => {})
    const buttons = () => [...welcome()!.querySelectorAll<HTMLButtonElement>('button')]
    const choose = buttons().find(button => button.textContent === 'Choose folder…')!
    expect(choose.getAttribute('data-variant')).toBe('default')
    // The folder sits above the list, so a long list never pushes it out of view.
    expect(choose.compareDocumentPosition(welcome()!.querySelector('[aria-label="Runtimes"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const adds = () => buttons().filter(button => /^Add /.test(button.getAttribute('aria-label') ?? '')).map(button => button.getAttribute('aria-label'))
    expect(adds()).toEqual(['Add Beta', 'Add Gamma'])
    expect(welcome()?.textContent).toContain('2 more installed on this Mac')
    expect(welcome()?.textContent).toContain('Delta, Epsilon')
    const beta = buttons().find(button => button.getAttribute('aria-label') === 'Add Beta')!
    expect(beta.closest('[data-slot="row"]')?.textContent).toContain('Not added')
    await act(async () => buttons().find(button => button.textContent === 'Show')!.click())
    expect(adds()).toEqual(['Add Beta', 'Add Gamma'])
    const menu = document.querySelector('[role="menu"]')!
    expect(menu.textContent).toContain('Add to check whether a runtime is ready.')
    expect([...menu.querySelectorAll('[role="menuitem"]')].map(row => row.textContent?.trim())).toEqual(['Add Delta', 'Add Epsilon'])
  })

  it('a desk with no runtime and nothing installed is not ready: it offers Add a runtime, not a folder', async () => {
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false, runtimes: [], activeRuntime: null })
    render(store, null)
    await act(async () => {})
    expect(welcome()).not.toBeNull()
    expect(welcome()?.textContent).not.toContain('Or start from an example')
    expect(welcome()?.textContent).not.toContain('Choose folder…')
    expect([...welcome()!.querySelectorAll('button')].some(button => button.textContent === 'Add a runtime…')).toBe(true)
  })

  describe('on a Mac with no runtime installed', () => {
    const missing = {
      state: 'unavailable' as const, reason: 'notInstalled' as const,
      message: 'Codex is not installed on this machine.',
      remediation: 'Install it with `brew install codex` or `npm i -g @openai/codex`.',
    }
    /** What the host answers for a runtime whose program it carries: addable, and its own program is not here. */
    const carried = (key: string, name: string) => ({ ...installedTemplate(key, name), requires: { command: key, found: false, carried: true } })
    const open = async (templates: readonly ReturnType<typeof installedTemplate>[], over: Partial<AppSnapshot> = {}) => {
      const { store } = rig(null, new Map(), {
        historyLoaded: true, deskWorked: false, activeRuntime: runtimeId('codex'), health: missing, healthByRuntime: { codex: missing }, ...over,
      })
      vi.mocked(store.agentCatalog).mockResolvedValue(templates as never)
      vi.mocked(store.addAgent).mockImplementation(async ({ template }) => runtimeId(template!))
      store.selectRuntime = vi.fn(async () => {})
      render(store, null)
      await act(async () => {})
      return store
    }
    const rows = () => [...welcome()!.querySelectorAll<HTMLElement>('[aria-label="Runtimes"] [data-slot="row"]')]

    it('offers the one with nothing to install first, with its own button', async () => {
      const store = await open([carried('beta', 'Beta'), { ...carried('gamma', 'Gamma'), available: false }])
      expect(rows().map(row => row.querySelector('[data-slot="row-title"]')?.textContent)).toEqual([
        expect.stringContaining('BetaNothing to install'), expect.stringContaining('Codex'),
      ])
      const add = rows()[0]!.querySelector<HTMLButtonElement>('button[aria-label="Add Beta"]')!
      expect(add.textContent).toBe('Add and use')
      expect(add.getAttribute('data-variant')).toBe('default')
      expect(add.title).toBe('Add Beta to HarnessDesk. HarnessDesk comes with a copy of it, so there is nothing to install; it uses its own sign-in.')
      // It is not on this Mac, so nothing here may say it is.
      expect(container.textContent).not.toContain('nstalled on this Mac')
      expect(welcome()?.textContent).not.toContain('Gamma')
      await act(async () => add.click())
      expect(store.addAgent).toHaveBeenCalledWith({ template: 'beta' })
      // The one it had cannot run, so new drafts move to the added one as well.
    expect(store.selectRuntime).toHaveBeenCalledWith(runtimeId('beta'), { remember: false, background: false, welcomeAdd: true })
    })

    it('promises nothing to install only when the host says this build carries the copy', async () => {
      // Available without its program and without a copy: a build that carries none for this computer.
      await open([{ ...carried('beta', 'Beta'), requires: { command: 'beta', found: false, carried: false } }])
      expect(rows()).toHaveLength(1)
      expect(welcome()?.textContent).not.toContain('Nothing to install')
      expect(welcome()?.querySelector('button[aria-label="Add Beta"]')).toBeNull()
    })

    it('lists what was installed while the person was in the terminal, when they come back', async () => {
      const store = await open([])
      store.lookAgain = vi.fn(async () => {})
      vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('gamma', 'Gamma')] as never)
      expect(welcome()?.querySelector('button[aria-label="Add Gamma"]')).toBeNull()
      await act(async () => { window.dispatchEvent(new Event('focus')) })
      expect(store.lookAgain).toHaveBeenCalled()
      expect(welcome()?.querySelector('button[aria-label="Add Gamma"]')).not.toBeNull()
      // A read that failed takes nothing off the page.
      vi.mocked(store.agentCatalog).mockResolvedValue([])
      await act(async () => { window.dispatchEvent(new Event('focus')) })
      expect(welcome()?.querySelector('button[aria-label="Add Gamma"]')).not.toBeNull()
    })

    it('looks by itself while one is missing and the window is in front, for an install in the desk’s own terminal', async () => {
      const inFront = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      try {
        const store = await open([])
        store.lookAgain = vi.fn(async () => {})
        await act(async () => { vi.advanceTimersByTime(10_000) })
        expect(store.lookAgain).toHaveBeenCalledTimes(1)
        inFront.mockReturnValue(false)
        await act(async () => { vi.advanceTimersByTime(30_000) })
        expect(store.lookAgain).toHaveBeenCalledTimes(1)
      } finally { vi.useRealTimers(); inFront.mockRestore() }
    })

    it('says Not installed in the neutral tone, on the page and in the composer', async () => {
      await open([])
      const chips = [...container.querySelectorAll<HTMLElement>('[data-slot="chip"][data-state="missing"]')]
      expect(chips.map(chip => chip.textContent)).toEqual(['Not installed', 'Not installed'])
      expect(chips[1]!.closest('[data-slot="composer-tools"]')).not.toBeNull()
      expect(container.textContent).not.toContain('Not working')
      expect(container.querySelector('[data-state="broken"]')).toBeNull()
    })

    it('says how to install once, each command as code with its own Copy', async () => {
      const store = await open([])
      const wrote = vi.fn(async (_text: string) => {})
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: wrote } })
      try {
        expect(container.textContent!.split('brew install codex')).toHaveLength(2)
        expect(container.textContent).not.toContain('`')
        const desc = rows()[0]!.querySelector('[data-slot="row-desc"]')!
        expect(desc.textContent).toBe('Install it with brew install codex or npm i -g @openai/codex')
        expect([...desc.querySelectorAll('code')].map(code => code.textContent)).toEqual(['brew install codex', 'npm i -g @openai/codex'])
        for (const command of ['brew install codex', 'npm i -g @openai/codex']) {
          await act(async () => desc.querySelector<HTMLButtonElement>(`button[aria-label="Copy ${command}"]`)!.click())
          expect(wrote).toHaveBeenLastCalledWith(command)
        }
        expect(store.notice).not.toHaveBeenCalled()
        expect(container.querySelector('[data-slot="composer-notice"]')).toBeNull()
        expect(container.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.title)
          .toBe('Codex is not installed on this machine. Install it with brew install codex or npm i -g @openai/codex.')
      } finally { vi.unstubAllGlobals() }
    })

    it('keeps the red word for one that is there and fails, and says what went wrong', async () => {
      const failed = { state: 'unavailable' as const, reason: 'spawnFailed' as const, message: 'Codex stopped before it answered.' }
      await open([], { health: failed, healthByRuntime: { codex: failed } })
      expect(rows()[0]!.querySelector('[data-state="broken"]')?.textContent).toBe('Not working')
      expect(rows()[0]!.querySelector('[data-slot="row-desc"]')?.textContent).toBe('Codex stopped before it answered.')
    })

    it('says what Add a runtime opens, and uses one word for the thing', async () => {
      await open([carried('beta', 'Beta')])
      expect(welcome()?.textContent).toContain('See every runtime you can add, and how to install it: Add a runtime…')
      expect(welcome()!.textContent!.replace(WELCOME_PITCH, '')).not.toMatch(/\bagents?\b/i)
    })

    it('leaves the one with nothing to install out once a runtime can take the task', async () => {
      await open([carried('beta', 'Beta')], { health: { state: 'ready' }, healthByRuntime: { codex: { state: 'ready' } } })
      expect(welcome()?.textContent).toContain('Codex')
      expect(welcome()?.textContent).not.toContain('Beta')
    })
  })

  it('Add and use on a desk with no runtime makes the added one the draft runtime', async () => {
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false, runtimes: [], activeRuntime: null })
    vi.mocked(store.agentCatalog).mockResolvedValue([installedTemplate('beta', 'Beta')])
    vi.mocked(store.addAgent).mockImplementation(async ({ template }) => runtimeId(template!))
    store.selectRuntime = vi.fn(async () => {})
    render(store, null)
    await act(async () => {})
    const add = container.querySelector<HTMLButtonElement>('button[aria-label="Add Beta"]')!
    expect(add.textContent).toBe('Add and use')
    await act(async () => add.click())
    // The one it had cannot run, so new drafts move to the added one as well.
    expect(store.selectRuntime).toHaveBeenCalledWith(runtimeId('beta'), { remember: false, background: false, welcomeAdd: true })
  })

  it('says who runs the tasks while another runtime is out of quota', async () => {
    const spent = {
      runtime: 'codex', account: null, plan: null, credits: null, spend: null, reached: 'session', error: null,
      lanes: [{ id: 'session', label: 'Session', usedPercent: 100, windowMinutes: 300, resetsAt: null }],
      source: { kind: 'api', label: 'from the account' }, fetchedAt: Date.now(), staleAfterMs: 600_000,
    }
    const runtimes = [
      { id: 'codex', name: 'OpenAI Codex', presentation: { name: 'Codex' }, capabilities: { account: false } },
      { id: 'beta', name: 'Beta', presentation: { name: 'Beta' }, capabilities: { account: false } },
    ]
    const { store } = rig(null, new Map(), { historyLoaded: true, deskWorked: false, runtimes: runtimes as never, activeRuntime: runtimeId('beta'), usage: [spent] as never })
    store.selectRuntime = vi.fn(async () => {})
    render(store, null)
    await act(async () => {})
    const selected = [...welcome()!.querySelectorAll<HTMLElement>('[data-slot="chip"]')].find(chip => chip.textContent === 'Selected')!
    expect(selected.closest('[data-slot="row"]')?.textContent).toContain('Beta')
    expect(selected.getAttribute('title')).toBe('Beta runs your tasks while Codex is out of quota.')
    expect(welcome()?.textContent).not.toContain('Runs your tasks')
    expect(welcome()?.textContent).toContain('Limit reached')
  })
})

describe('agent switch history', () => {
  const old = { runtime: runtimeId('first'), sessionId: sessionId('s-1') }
  const middle = { runtime: runtimeId('second'), sessionId: sessionId('s-1') }
  const current = { runtime: runtimeId('codex'), sessionId: sessionId('s-1') }
  const transcript = (owner: typeof old, words: string) => session({
    runtime: owner.runtime, id: owner.sessionId,
    turns: [{ id: turnId('shared'), status: 'completed', items: [
      { id: itemId('prompt'), type: 'userMessage', content: [{ type: 'text', text: words }] },
      { id: itemId('answer'), type: 'assistantMessage', text: '[Source](src/file.ts:12)' },
    ] }],
  })
  const switched = (active: Session, segments: (typeof old)[]) => {
    const runtimes = [old, middle, current].map((segment, i) => ({
      id: segment.runtime, name: 'Registry name', presentation: { name: ['First agent', 'Second agent', 'Current agent'][i] }, capabilities: {},
    })) as unknown as AppSnapshot['runtimes']
    const store = rig(active, new Map(), {
      runtimes, conversationLineages: new Map([[KEY, { conversationId: 'chat', segments }]]),
    }).store
    const read = vi.fn<AppStore['readConversationSegment']>()
    store.readConversationSegment = read
    store.enterEditorFile = vi.fn()
    return { store, read }
  }

  it('shows the amount before sending and lets the person inspect the handoff text', async () => {
    const target = { ...current, handoff: { state: 'ready' as const, characters: 320, recentTurns: 1 } }
    const { store, read } = switched(session(), [old, target])
    read.mockResolvedValue(transcript(old, 'Prior request'))
    store.readHandoffText = vi.fn().mockResolvedValue('The request: inspect <script>demo</script>')
    render(store)
    await act(async () => {})
    expect(container.textContent).toContain('With your next message')
    expect([...container.querySelectorAll('[aria-live="polite"]')].some(one => one.textContent?.includes('With your next message'))).toBe(true)
    expect(container.textContent).toContain('1 recent turn · 320 characters')
    expect(store.readHandoffText).not.toHaveBeenCalled()
    const preview = [...container.querySelectorAll('button')].find(b => b.textContent === 'View context')!
    await act(async () => preview.click())
    expect(store.readHandoffText).toHaveBeenCalledWith(target.runtime, target.sessionId)
    expect(document.body.textContent).toContain('The request: inspect <script>demo</script>')
    expect(document.querySelector('[role="dialog"] script')).toBeNull()
  })

  it('allows continuing without resending an unconfirmed active handoff from its preview', async () => {
    const target = { ...current, handoff: { state: 'unconfirmed' as const, characters: 32 } }
    const { store, read } = switched(session(), [old, target])
    read.mockResolvedValue(transcript(old, 'Prior request'))
    store.readHandoffText = vi.fn().mockResolvedValue('Earlier work')
    store.recoverAgentSwitch = vi.fn().mockResolvedValue(undefined)
    render(store)
    await act(async () => {})
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"][aria-label="View context for Current agent"]')!.click())
    const dismiss = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent === 'Continue without resending')
    expect(store.recoverAgentSwitch).not.toHaveBeenCalled()
    await act(async () => dismiss!.click())
    expect(store.recoverAgentSwitch).toHaveBeenCalledWith({ ...current, action: 'skipHandoff' })
  })

  it('attributes segments in order, loads earlier segments on request, and isolates colliding native IDs', async () => {
    const { store, read } = switched(transcript(current, 'Current question'), [old, middle, current])
    read.mockImplementation(async (runtime) => runtime === old.runtime ? transcript(old, 'Original question') : transcript(middle, 'Middle question'))
    render(store)
    await act(async () => {})
    const thread = container.querySelector<HTMLElement>('[data-live-transcript]')!
    expect(thread.textContent).toContain('Middle question')
    expect(thread.textContent).not.toContain('Original question')
    expect(read.mock.calls.map(([runtime]) => runtime)).toEqual([middle.runtime])
    const earlier = [...thread.querySelectorAll('button')].find(button => button.textContent === 'Show earlier messages')!
    await act(async () => earlier.click())
    expect(document.activeElement?.textContent).toBe('Started with First agent')
    const words = thread.textContent!
    const positions = ['Started with First agent', 'Original question', 'Switched from First agent to Second agent', 'Middle question',
      'Switched from Second agent to Current agent', 'Current question'].map(text => words.indexOf(text))
    expect(positions.every((position, i) => position >= 0 && (i === 0 || position > positions[i - 1]!))).toBe(true)
    expect(read.mock.calls.map(([runtime]) => runtime)).toEqual([middle.runtime, old.runtime])
    expect(thread.querySelectorAll('[aria-label="Edit this message"]')).toHaveLength(1)
    expect(thread.querySelector('[data-turn="shared"]')!.textContent).toContain('Current question')
    const link = thread.querySelector<HTMLAnchorElement>('a[href="src/file.ts:12"]')!
    act(() => link.click())
    expect(store.enterEditorFile).not.toHaveBeenCalled()
  })

  it('clears a marked answer when the new agent reuses the previous turn and item IDs', async () => {
    const previous = transcript(old, 'Previous question')
    const previousKey = sessionKey(old.runtime, old.sessionId)
    const { store, read } = switched(transcript(current, 'Different question'), [old, current])
    read.mockResolvedValue(previous)
    render(rig(previous, new Map(), {
      runtimes: store.getSnapshot().runtimes, sessions: new Map([[previousKey, previous]]), activeSessionKey: previousKey,
    }).store, previousKey)
    const vote = container.querySelector<HTMLButtonElement>('[aria-label="Mark this response as poor"]')!
    act(() => vote.click())
    expect(container.textContent).toContain('Marked for review')
    render(store)
    await act(async () => {})
    expect(container.textContent).toContain('Different question')
    expect(container.textContent).not.toContain('Marked for review')
  })

  it('keeps history and the switch visible while the destination has no turns and retries a failed read', async () => {
    const { store, read } = switched(session(), [old, current])
    read.mockRejectedValueOnce(new Error('Saved history is offline')).mockResolvedValue(transcript(old, 'Restored question'))
    render(store)
    await act(async () => {})
    expect(container.textContent).toContain('Switched from First agent to Current agent')
    expect(container.textContent).toContain('Saved history is offline')
    const retry = [...container.querySelectorAll('button')].find(button => button.textContent === 'Retry')!
    await act(async () => retry.click())
    expect(container.textContent).toContain('Restored question')
    expect(container.textContent).not.toContain('Saved history is offline')
    expect(container.querySelector('[data-slot="conversation-empty-state"]')).toBeNull()
  })

  it('explains an unavailable destination while keeping the previous messages readable', async () => {
    const { store, read } = switched(session(), [old, current])
    const before = store.getSnapshot()
    const unavailable = { ...before, runtimes: before.runtimes.filter(one => one.id !== current.runtime) }
    store.getSnapshot = () => unavailable
    read.mockResolvedValue(transcript(old, 'Earlier reply'))
    render(store)
    await act(async () => {})
    expect(container.textContent).toContain('Earlier reply')
    expect(container.textContent).toContain('The current agent was removed from HarnessDesk')
    expect(container.textContent).toContain('Switched from First agent to an unavailable agent')
  })

  it('discards an outstanding history read after moving to an unrelated chat', async () => {
    const { store, read } = switched(session(), [old, current])
    let finish!: (value: Session) => void
    read.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    render(store)
    expect(container.textContent).toContain('Loading earlier messages')
    const other = transcript({ runtime: current.runtime, sessionId: sessionId('unrelated') }, 'Unrelated question')
    const key = sessionKey(other.runtime, other.id)
    render(rig(other, new Map(), { sessions: new Map([[key, other]]), activeSessionKey: key }).store, key)
    await act(async () => finish(transcript(old, 'Leaked question')))
    expect(container.textContent).toContain('Unrelated question')
    expect(container.textContent).not.toContain('Leaked question')
  })
})

it('keeps the tested hash and subject on the title line when the folder HEAD moves', () => {
  const testCommit = { hash: 'a1234567' + 'b'.repeat(32), subject: 'First version' }
  for (const sha of [testCommit.hash, 'f'.repeat(40)]) {
    render(rig(session({ testCommit, git: { branch: 'main', sha } as Session['git'] })).store)
    const chip = container.querySelector('[data-topbar-title] [title*="First version"]')
    expect(chip?.textContent).toBe('Testing a1234567')
    expect(chip?.getAttribute('title')).toContain(testCommit.hash)
  }
})

it('shows the held simulator only on its conversation, alongside the tested revision', () => {
  const one = session({ testCommit: { hash: 'a'.repeat(40), subject: 'First version' } })
  const held = { ...one, simulator: { managed: true, name: 'HarnessDesk iPhone 1', udid: '00000000-0000-0000-0000-000000000001', count: 2 } }
  render(rig(one, new Map(), { history: [held] }).store)
  const chip = container.querySelector('[data-topbar-title] [title*="000000000001"]')
  expect(chip?.textContent).toBe('HarnessDesk iPhone 1 +1')
  expect(chip?.getAttribute('title')).toContain('Created by HarnessDesk')
  render(rig(one, new Map(), { history: [{ ...held, simulator: { ...held.simulator, managed: false } }] }).store)
  expect(container.querySelector('[data-topbar-title] [title*="000000000001"]')?.getAttribute('title')).toContain('Requires an explicit device ID')
  expect(container.textContent).toContain('Testing aaaaaaaa')
  render(rig(one, new Map(), { history: [{ ...held, id: sessionId('other') }] }).store)
  expect(container.textContent).not.toContain('HarnessDesk iPhone 1')
})

describe('desk notes that follow each other', () => {
  const FOLD = 'Not pushed in temporary folders'
  const note = (id: string, command: string, fold?: string) => ({ type: 'notice' as const, id: itemId(id), kind: 'git:steering',
    text: `Not pushed · ${command} · Git global options cannot be translated safely.`, ...(fold ? { fold } : {}) })
  const suite = () => session({ turns: [{ id: turnId('t-notes'), status: 'completed', items: [
    { type: 'userMessage', id: itemId('ask'), content: [{ type: 'text', text: 'Run the tests.' }] },
    note('n1', 'git -C /tmp/first push', FOLD),
    note('n2', 'git -C /tmp/second push', FOLD),
    note('n3', 'git -C /tmp/third push', FOLD),
    note('own', 'git push --tags'),
    note('n4', 'git -C /tmp/fourth push', FOLD),
    { type: 'assistantMessage', id: itemId('answer'), phase: 'final', text: 'All 214 tests passed.' },
  ] } as unknown as Turn] })
  // The transcript itself: the Trajectory beside it lists every record.
  const transcript = () => container.querySelector('[data-transcript-content]')!.textContent
  const line = () => [...container.querySelectorAll('button')].find((one) => one.textContent?.includes(FOLD))

  it('fold to one line with a number, opened with a click', () => {
    render(rig(suite()).store)

    expect(line()?.textContent).toContain(`${FOLD} ×3`)
    expect(line()?.getAttribute('aria-expanded')).toBe('false')
    for (const hidden of ['/tmp/first', '/tmp/second', '/tmp/third']) expect(transcript()).not.toContain(hidden)
    // The project\u2019s own refusal is a line of its own, and one note alone looks as it did.
    expect(transcript()).toContain('Not pushed · git push --tags')
    expect(transcript()).toContain('Not pushed · git -C /tmp/fourth push')
    expect(transcript()).toContain('All 214 tests passed.')

    act(() => line()!.click())
    for (const shown of ['/tmp/first', '/tmp/second', '/tmp/third']) expect(transcript()).toContain(shown)
  })

  it('open for a find that matches one of them', () => {
    Element.prototype.scrollIntoView = vi.fn()
    askFindIn(KEY, '/tmp/second')
    render(rig(suite()).store)

    expect(line()?.getAttribute('aria-expanded')).toBe('true')
    expect(transcript()).toContain('git -C /tmp/second push')
  })

  it('leave no line behind when the person has turned these notes off', () => {
    render(rig(suite(), new Map(), { noticePolicy: withMuted(emptyNoticePolicy(), 'git:steering', true) }).store)

    expect(line()).toBeUndefined()
    expect(transcript()).not.toContain('Not pushed')
  })
})
