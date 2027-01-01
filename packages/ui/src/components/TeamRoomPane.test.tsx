import { emptyWorkbench } from '../state/workbench'
import { FRAME } from '../design/frame'
import type { TeamFramePage } from '../state/layout'
import { previewStore } from '../preview/harness'
import { waitingDecisionOf } from '../lib/team-inbox'
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
  runtimeId,
  sessionId,
  sessionKey,
  type FlowExecution,
  type FindingPublicationsView,
  type FindingRunView,
  type Intent,
  type InsightReport,
  type RuntimeInfo,
  type GoalView,
  type Session,
  type SessionKey,
  type TeamPeerInfo,
  type TeamState,
} from '@harnessdesk/protocol'

import { MountProvider, useMount, type MountScope } from '../panels/mount'
import { views } from '../panels/views'
import '../panels/builtins'
import { toStored, type SideBySideState, type StoredSideBySide } from '../lib/side-by-side'
import { StoreProvider, PaneProvider, usePane } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { settled } from '../test/press-layout'
import { TeamRoomPane } from './TeamRoomPane'
import { Approvals } from './Approvals'
import { RunDetailsView, RunDockProvider } from '../panels/run-dock'
import { TopBarProvider, TopBarOutlet, useTopBarMore, WorkDetailsOutlet, useTopBar } from '../panels/top-bar'
import styles from './TeamRoomPane.module.css'
import { triggerPreferences, triggerProjectView, triggerView } from '../preview/intake-fixture'
import { PREVIEW_FINDINGS } from '../preview/findings-fixture'
import { emptyFindingsState } from '../lib/findings'

/**
 * The team room: a list of agents, then the conversations you can have with
 * them.
 *
 * The claims worth pinning are the ones the surface exists for, and each of
 * them was got wrong once:
 *
 *   - the rail lists who is on the board, and says what each is holding;
 *   - a row whose conversation has no name of its own is titled by its agent,
 *     and does not spend its second line saying that agent's name twice;
 *   - pressing an agent shows *that agent's* conversation, scoped to exactly
 *     its session — the room federates conversations, it does not summarise
 *     them;
 *   - Board opens here, in the right half, and not as a second pane, which at
 *     a split left the room as a strip of names with nowhere to read them;
 *   - a message addressed to one agent never becomes a broadcast because that
 *     agent left while it was being written.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* The real conversation is the app's largest component and needs a live host;
   what this surface owes it is a scope, so the double reports the scope. */
const undrawable = vi.hoisted(() => ({ parts: new Set<string>() }))
vi.mock('./Conversation', () => ({
  Conversation: ({ header = true, teamMenuOwner }: { header?: boolean; teamMenuOwner?: string }) => {
    if (undrawable.parts.has('conversation')) throw new TypeError('no')
    const pane = usePane()
    useTopBar(pane?.paneId ?? '', { place: `Member ${String(pane?.sessionKey)}`, more: () => <span>Member actions</span> }, header && pane !== null)
    useTopBarMore(teamMenuOwner ?? '', () => <span>Member actions</span>, Boolean(teamMenuOwner))
    return <div data-testid="conversation">conversation for {String(pane?.sessionKey)}
      <div data-slot="conversation-dock"><Approvals /><div data-slot="composer" /></div>
    </div>
  },
}))

const TeamTest = (props: ComponentProps<typeof TeamRoomPane>) => {
  const inherited = useMount()
  const scope: MountScope = inherited ?? { area: 'main', id: 'pane-1', view: { kind: 'room', room: props.room } }
  return <TopBarProvider><RunDockProvider><MountProvider scope={scope}><PaneProvider scope={{ paneId: scope.id, view: scope.view, sessionKey: null }}>
    <TopBarOutlet owner={scope.id} fallback={{ place: '', more: () => null }} />
    <TeamRoomPane {...props} />
    <WorkDetailsOutlet owner={scope.id} /><RunDetailsView inspectionOnly />
  </PaneProvider></MountProvider></RunDockProvider></TopBarProvider>
}

let container: HTMLDivElement
let root: Root

// These body/data tests give their standalone bar enough measured title room.
// jsdom supplies neither flex geometry nor tokens; real fold widths are pinned
// by TopBar's measurement tests and frame-contract, not the body rig's viewport.
let restoreBarGeometry = () => {}
beforeEach(() => {
  // Words one test left in the box are not the next one's.
  sessionStorage.clear()
  const bounds = HTMLElement.prototype.getBoundingClientRect
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('[data-topbar-title]')) return new DOMRect(0, 0, FRAME.bar.titleMin, FRAME.bar.height)
    return this.matches('[data-topbar="place"]') ? new DOMRect(0, 0, 300, FRAME.bar.height) : bounds.call(this)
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

const ROOM = 'room-1'

const state: TeamState = {
  id: ROOM,
  name: 'Checkout rewrite',
  updatedAt: 1,
  root: '/repo',
  members: [sessionKey('codex', 'c1'), sessionKey('claude', 'k1')],
  messaging: true,
  intents: [
    {
      id: 1,
      title: 'Migrate auth callers',
      detail: null,
      state: 'claimed',
      files: ['src/api/**'],
      dependsOn: [],
      claim: { runtime: 'codex', sessionId: 'c1', at: 1 } as never,
      blockedReason: null,
      handoff: null,
      note: null,
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: 2,
      title: 'Integration tests',
      detail: null,
      state: 'open',
      files: [],
      dependsOn: [],
      claim: null,
      blockedReason: null,
      handoff: null,
      note: null,
      createdAt: 2,
      updatedAt: 2,
    },
  ],
  channel: [],
}

const CODEX: TeamPeerInfo = {
  runtime: 'codex' as never,
  sessionId: 'c1',
  title: 'API migration',
  agent: 'Codex',
  busy: false,
  nickname: 'Codex',
  here: true,
  inbound: 'accept',
}

/** A conversation nobody has named: the row is titled by its nickname, which
    the host assigns on sight precisely so this case has a name at all. */
const CLAUDE: TeamPeerInfo = {
  runtime: 'claude' as never,
  sessionId: 'k1',
  title: null,
  agent: 'Claude Code',
  busy: false,
  nickname: 'Opus',
  here: true,
  inbound: 'accept',
}

const rig = (
  roster: readonly TeamPeerInfo[] = [CODEX, CLAUDE],
  /* What each runtime can do. Defaulted so every existing test is unchanged,
     and overridable because whether a member can reach the board is a property
     of its runtime — there is no other way to write that case. */
  runtimes: readonly unknown[] = [
    { id: 'codex', presentation: { name: 'Codex' }, capabilities: { pluginTools: true } },
    { id: 'claude', presentation: { name: 'Claude Code' }, capabilities: { pluginTools: true } },
  ],
  /* The board this room is looking at. Defaulted so every existing test is
     unchanged; overridable because "has this member done anything" only means
     something once there is something to do. */
  board: Partial<TeamState> = {},
  goal: GoalView | null = null,
  /** Cached runs already in the store — a reused Goal's own id can carry more than one across its lifetime. */
  flowExecutions: ReadonlyMap<string, FlowExecution> = new Map(),
  flowStopProblems: ReadonlyMap<string, { reason: string; message: string }> = new Map(),
) => {
  const session = {
    id: 'c1',
    runtime: 'codex',
    title: 'API migration',
    cwd: '/repo',
    /* Mid-turn. Whether a member is working is the fact the rail exists to
       show without anything being opened, so the fixture has one that is —
       and it is read from *here*, live, rather than from the roster's copy,
       which goes stale the moment a turn starts or ends. */
    status: { type: 'active' },
    itemsLoaded: true,
    // A real session always has turns; the rail reads them to say whether
    // this agent is mid-turn, live, rather than trusting the roster's copy.
    turns: [],
  } as unknown as Session
  let peers = roster
  let team = { ...state, members: roster.map(one => sessionKey(one.runtime, one.sessionId)), ...board }
  let savedView: { readonly watching?: readonly SessionKey[]; readonly sideBySide?: StoredSideBySide; readonly chatLayout?: 'thread' | 'side-by-side'; readonly framePage?: TeamFramePage; readonly chatMember?: SessionKey } = {}
  const snapshotOf = (): AppSnapshot =>
    ({
      ...emptySnapshot(),
      status: 'open',
      workspace: { path: '/repo', name: 'repo', lastOpenedAt: 1 },
      runtimes: runtimes as unknown as RuntimeInfo[],
      sessions: new Map([[sessionKey('codex', 'c1'), session]]),
      teams: new Map([[ROOM, team]]),
      goals: new Map(goal ? [[ROOM, goal]] : []),
      flowExecutions: new Map(flowExecutions),
      flowStopProblems: new Map(flowStopProblems),
    }) as AppSnapshot
  let snapshot = snapshotOf()
  const store = {
    subscribe: () => () => {},
    markTeamSeen: vi.fn(),
    setTeamFramePage: vi.fn((_id: string, framePage: TeamFramePage, chatLayout?: 'thread' | 'side-by-side') => { savedView = { ...savedView, framePage, ...(chatLayout ? {chatLayout} : {}) } }),
    openTeamMemberChat: vi.fn((_id: string, chatMember: SessionKey) => { savedView = { ...savedView, framePage: 'room', chatLayout: 'thread', chatMember } }),
    modelsFor: vi.fn().mockResolvedValue([]),
    loadLanePreferences: vi.fn().mockResolvedValue(undefined),
    mountBrowserTile: vi.fn(() => () => {}),
    workSubject: () => `team:${ROOM}`,
    chooseWorkTool: vi.fn(),
    toggleWorkPanel: vi.fn(),
    zoomPanel: vi.fn(),
    getSnapshot: () => snapshot,
    teamPost: vi.fn().mockResolvedValue(undefined),
    teamHandout: vi.fn().mockResolvedValue({ batch: 'b1', delivered: 1, queued: 0, refused: 0 }),
    teamAdd: vi.fn().mockResolvedValue(undefined),
    teamIntent: vi.fn().mockResolvedValue(undefined),
    teamMessaging: vi.fn().mockResolvedValue(undefined),
    teamPeers: vi.fn(async () => peers),
    openTeamBoard: vi.fn(),
    openSession: vi.fn().mockResolvedValue(undefined),
    /* A room with no flow, which is every room these tests are about. */
    loadFlowRuns: vi.fn().mockResolvedValue(undefined),
    loadTeamRuns: vi.fn().mockResolvedValue(undefined),
    loadFindingRun: vi.fn().mockResolvedValue(undefined),
    projectTriggers: vi.fn().mockResolvedValue({ triggers: [] }),
    triggerStopHistory: vi.fn().mockResolvedValue({}),
    triggerPreferences: vi.fn().mockResolvedValue(null),
    continueFlowAnswer: vi.fn().mockResolvedValue(undefined),
    loadBoardEvidence: vi.fn().mockResolvedValue(undefined),
    // This navigation rig has no publication service; match the host's empty read for that desk.
    readFindingPublications: vi.fn(async (goal: string, run: string): Promise<FindingPublicationsView> => ({
      goal, run, items: [], backfill: null, backfillRefusal: 'This desk posts nothing to a pull request.',
    })),
    setRoomWatching: vi.fn((_id: string, watching: readonly SessionKey[]) => {
      savedView = { ...savedView, watching }
    }),
    setRoomSideBySide: vi.fn((_id: string, grid: SideBySideState) => {
      const sideBySide = toStored(grid)
      const { sideBySide: _old, ...rest } = savedView
      savedView = sideBySide ? { ...rest, sideBySide } : rest
    }),
    lastView: () => savedView,
    releaseGoal: vi.fn().mockResolvedValue(undefined),
    stopSeat: vi.fn().mockResolvedValue(undefined),
    setTeamInbound: vi.fn().mockResolvedValue(undefined),
  } as unknown as AppStore & { lastView: () => { readonly chatLayout?: 'thread' | 'side-by-side'; readonly framePage?: import('../state/layout').TeamFramePage; readonly watching?: readonly SessionKey[]; readonly sideBySide?: StoredSideBySide; readonly chatMember?: SessionKey } }
  /** Something new is said in the room, from outside this surface. */
  const says = async (text: string): Promise<void> => {
    team = {
      ...team,
      channel: [
        ...team.channel,
        {
          id: `m-${team.channel.length}`,
          at: 10 + team.channel.length,
          kind: 'message',
          from: { kind: 'agent', runtime: 'codex', sessionId: 'c1', title: 'API migration' },
          text,
          state: 'delivered',
          reason: null,
          envelope: null,
        } as never,
      ],
    }
    snapshot = snapshotOf()
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <TeamTest room={ROOM} />
        </StoreProvider>,
      )
    })
    await act(async () => {})
  }

  /** One sentence to everyone, stored the way the host stores it: a row each. */
  const broadcasts = async (text: string): Promise<void> => {
    team = {
      ...team,
      channel: [
        ...team.channel,
        ...[CODEX, CLAUDE].map((peer, index) => ({
          id: `b-${team.channel.length}-${index}`,
          at: 20 + team.channel.length,
          kind: 'message',
          from: { kind: 'user' },
          to: { runtime: peer.runtime, sessionId: peer.sessionId, title: peer.title, nickname: peer.nickname },
          text,
          state: 'delivered',
          reason: null,
          envelope: null,
        })),
      ] as never,
    }
    snapshot = snapshotOf()
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <TeamTest room={ROOM} />
        </StoreProvider>,
      )
    })
    await act(async () => {})
  }

  /** The board says something happened. A signal is an entry, not a message. */
  const signals = async (): Promise<void> => {
    team = {
      ...team,
      channel: [
        ...team.channel,
        {
          id: `s-${team.channel.length}`,
          at: 30 + team.channel.length,
          kind: 'signal',
          by: { kind: 'agent', runtime: 'codex', sessionId: 'c1', title: 'API migration' },
          signal: 'claimed',
          intent: 1,
          title: 'Migrate auth callers',
          detail: null,
        } as never,
      ],
    }
    snapshot = snapshotOf()
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <TeamTest room={ROOM} />
        </StoreProvider>,
      )
    })
    await act(async () => {})
  }

  /** An agent ends its session: the roster shrinks and the channel says so. */
  const leaves = (gone: TeamPeerInfo): void => {
    peers = peers.filter((one) => one.sessionId !== gone.sessionId)
    team = {
      ...team,
      members: peers.map(one => sessionKey(one.runtime, one.sessionId)),
      channel: [
        ...team.channel,
        {
          id: `s-${gone.sessionId}`,
          at: 9,
          kind: 'signal',
          by: { kind: 'agent', runtime: gone.runtime, sessionId: gone.sessionId, title: gone.title },
          signal: 'released',
          intent: 1,
          title: 'Migrate auth callers',
          detail: null,
        } as never,
      ],
    }
    snapshot = snapshotOf()
  }
  /** The host pushes the room's state again, the way it does after any change. */
  const pushes = async (board: Partial<TeamState>): Promise<void> => {
    team = { ...team, ...board }
    snapshot = snapshotOf()
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <TeamTest room={ROOM} />
        </StoreProvider>,
      )
    })
    await act(async () => {})
  }
  return { store, leaves, says, broadcasts, signals, pushes }
}

/** Mounts, then flushes the roster fetch so the rail is populated. */
const render = async (store: AppStore, at = ROOM): Promise<void> => {
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TeamTest room={at} />
      </StoreProvider>,
    )
  })
  await act(async () => {})
}

it('the Team bar holds its three views and shares the work doors', async () => {
  await render(rig().store)
  const bar = container.querySelector('[data-slot="top-bar"]')!
  expect(container.querySelectorAll('[role="tablist"][aria-label="Team views"]')).toHaveLength(1)
  expect(bar.querySelector('[role="tablist"][aria-label="Team views"]')).not.toBeNull()
  expect([...bar.querySelectorAll('[data-work-tool]')].map(node => node.getAttribute('aria-label'))).toEqual(['Terminal', 'Changes', 'Browser', 'Files'])
  expect(bar.querySelector('[data-topbar-title] button')).not.toBeNull()
})

/* React tracks the value setter, so assigning `.value` and firing `input` is
   a change React never hears. Both helpers go through the prototype's setter,
   which is what a keystroke does. */
const type = (box: HTMLTextAreaElement, text: string): void => {
  /* Throws rather than chaining past a missing descriptor: `?.set?.` reads as
     caution and is the opposite — without it every test that types would put
     nothing in the box and pass. */
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  if (!setter) throw new Error('no value setter on HTMLTextAreaElement — typing would be a no-op')
  setter.call(box, text)
  box.dispatchEvent(new Event('input', { bubbles: true }))
}

it('gives back the message being written after the window reloads', async () => {
  sessionStorage.clear()
  await render(rig().store)
  await act(async () => row('Chat').click())
  act(() => type(container.querySelector('textarea')!, 'Half a sentence'))
  window.dispatchEvent(new Event('pagehide'))
  act(() => root.unmount())
  root = createRoot(container)
  await render(rig().store)
  await act(async () => row('Chat').click())
  expect(container.querySelector('textarea')!.value).toBe('Half a sentence')
  act(() => type(container.querySelector('textarea')!, ''))
  window.dispatchEvent(new Event('pagehide'))
})

const TWO_SEATS = ['alpha', 'beta'].map((id, index) => ({ id, session: index ? { runtime: 'claude', sessionId: 'k1' } : { runtime: 'codex', sessionId: 'c1' },
  agent: { name: index ? 'Beta' : 'Alpha' }, openedAt: index + 1, closed: null })) as unknown as GoalView['members']

for (const reloaded of [false, true]) it(`keeps a message for one member from the others when that Seat closes ${reloaded ? 'during a reload' : 'while the person looks elsewhere'}`, async () => {
  sessionStorage.clear()
  const first = rig([], undefined, { members: [] }, { ...GOAL, members: TWO_SEATS }).store
  await render(first)
  await act(async () => row('Chat').click())
  act(() => audience().click())
  act(() => menuRow('Alpha').click())
  act(() => type(container.querySelector('textarea')!, 'Delete the old ledger'))
  if (reloaded) window.dispatchEvent(new Event('pagehide'))
  act(() => root.unmount())
  root = createRoot(container)
  const closed = [{ ...TWO_SEATS[0]!, closed: { at: 9, why: 'released' } }, TWO_SEATS[1]!] as unknown as GoalView['members']
  const later = reloaded ? rig([], undefined, { members: [] }, { ...GOAL, members: closed }).store : first
  if (!reloaded) {
    const now = { ...first.getSnapshot(), goals: new Map([[ROOM, { ...GOAL, members: closed }]]) } as AppSnapshot
    Object.assign(first, { getSnapshot: () => now })
  }
  await render(later)
  await act(async () => row('Chat').click())
  const field = container.querySelector('textarea')!
  expect(field.value).toBe('Delete the old ledger')
  expect(audience().textContent).toContain('Alpha')
  expect(container.textContent).toContain('Alpha has left this Team. Choose who this message is for.')
  expect(container.querySelector<HTMLButtonElement>('[data-slot="composer-send"]')!.disabled).toBe(true)
  await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  expect(later.teamPost).not.toHaveBeenCalled()
  expect(later.teamHandout).not.toHaveBeenCalled()
  sessionStorage.clear()
})

it('says who asks when a request cannot be drawn, opens that conversation, and shows the next request too', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const options = [{ id: 'yes', label: 'Allow', intent: 'approve' }, { id: 'no', label: 'Reject', intent: 'deny' }]
  const { store } = rig()
  const now = { ...store.getSnapshot(), approvals: [
    { key: sessionKey('codex', 'c1'), approval: { id: 'a1', type: 'fileChange', changes: null, options } },
    { key: sessionKey('claude', 'k1'), approval: { id: 'a2', type: 'command', kind: 'shell', command: 'make test', cwd: '/repo', options } },
  ] as never }
  Object.assign(store, { getSnapshot: () => now })
  await render(store)
  await act(async () => row('Chat').click())
  const cards = [...container.querySelectorAll<HTMLElement>('[data-slot="approval-card"]')]
  expect(cards).toHaveLength(2)
  expect(cards[0]!.textContent).toContain('This request couldn’t be shown.')
  expect(cards[0]!.textContent).toContain('Codex')
  expect([...cards[0]!.querySelectorAll('button')].map(one => one.textContent)).toEqual(['Open conversation', 'Try again'])
  expect(cards[1]!.textContent).toContain('make test')
  expect([...cards[1]!.querySelectorAll('button')].some(one => one.textContent!.startsWith('Allow'))).toBe(true)
  await act(async () => cards[0]!.querySelector('button')!.click())
  expect(container.querySelector('[data-testid="conversation"]')?.textContent).toContain(String(sessionKey('codex', 'c1')))
})

for (const reading of [false, true]) it(`${reading ? 'offers a way down to' : 'scrolls to'} the next request, which comes under the one that cannot be drawn`, async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const options = [{ id: 'yes', label: 'Allow', intent: 'approve' }]
  const good = { key: sessionKey('claude', 'k1'), approval: { id: 'a2', type: 'command', kind: 'shell', command: 'make test', cwd: '/repo', options } }
  const { store } = rig()
  let now = store.getSnapshot()
  Object.assign(store, { getSnapshot: () => now })
  const ask = async (...approvals: unknown[]) => { now = { ...now, approvals: approvals as never }; await render(store) }
  await render(store)
  await act(async () => row('Chat').click())
  const stream = container.querySelector<HTMLDivElement>('[data-slot="room-stream"]')!
  Object.defineProperty(stream, 'clientHeight', { value: 400, configurable: true })
  Object.defineProperty(stream, 'scrollHeight', { get: () => 1000 + 100 * stream.querySelectorAll('[data-slot="approval-card"]').length, configurable: true })
  await ask({ key: sessionKey('codex', 'c1'), approval: { id: 'a1', type: 'fileChange', changes: null, options } })
  expect(stream.scrollTop).toBe(1100)
  if (reading) {
    stream.scrollTop = 120
    act(() => stream.dispatchEvent(new Event('scroll', { bubbles: true })))
  }
  await ask(...now.approvals, good)
  expect(stream.querySelectorAll('[data-slot="approval-card"]')).toHaveLength(2)
  expect(stream.scrollTop).toBe(reading ? 120 : 1200)
  expect([...container.querySelectorAll('button')].some(one => one.textContent === 'Approval waiting')).toBe(reading)
})

it('keeps one member’s request when that member’s conversation cannot be drawn', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { store } = rig()
  const now = { ...store.getSnapshot(), approvals: [{ key: sessionKey('codex', 'c1'), approval: { id: 'a1', type: 'command', kind: 'shell', command: 'make test', cwd: '/repo', options: [{ id: 'yes', label: 'Allow', intent: 'approve' }] } }] as never }
  Object.assign(store, { getSnapshot: () => now })
  undrawable.parts.add('conversation')
  try {
    await render(store)
    await act(async () => row('Codex').click())
    expect(container.querySelector('[data-slot="fault"]')?.textContent).toBe('This part couldn’t be shown.Try again')
    expect(container.querySelector('[data-slot="conversation-dock"] [data-slot="approval-card"]')?.textContent).toContain('make test')
  } finally { undrawable.parts.clear() }
})

/* The audience anchor, and the menu it opens. The menu is portalled to the
   body — a fixed panel inside an overflowing pane is a panel with a scrollbar
   — so it is looked for there rather than in the pane. */
const audience = (): HTMLButtonElement =>
  container.querySelector(
    '[data-slot="composer-tools"] button[aria-haspopup="dialog"]',
  ) as HTMLButtonElement

const menuRows = (): readonly HTMLButtonElement[] =>
  [...document.body.querySelectorAll('[role="menu"] button')] as HTMLButtonElement[]

const menuRow = (text: string): HTMLButtonElement => {
  const found = menuRows().find((one) => one.textContent?.includes(text))
  if (!found) throw new Error(`no menu row containing ${text}`)
  return found
}

const clickElement = (element: Element): void => act(() => {
  element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
})

const memberList = (): HTMLElement => {
  const found = container.querySelector<HTMLElement>('[data-slot="tool-section"][aria-label="Seats"]')
  if (!found) throw new Error('Details Seats did not render')
  return found
}
const seatMenu = (entry: HTMLElement): void => {
  const trigger = entry.querySelector<HTMLButtonElement>('button[title^="Actions for "]')!
  if (trigger.getAttribute('aria-expanded') !== 'true') act(() => trigger.click())
}
const topMore = (): HTMLElement => {
  const trigger = container.querySelector<HTMLButtonElement>('[data-slot="top-bar"] button[title="More"]')!
  if (trigger.getAttribute('aria-expanded') !== 'true') act(() => trigger.click())
  return document.body.querySelector<HTMLElement>('[role="menu"]')!
}
const sendTo = (): HTMLElement => {
  const trigger = audience()
  if (!trigger) throw new Error('Chat has no Send to control')
  expect(trigger.getAttribute('aria-label')).toBe('Send to')
  if (trigger.getAttribute('aria-expanded') !== 'true') act(() => trigger.click())
  return document.body.querySelector<HTMLElement>('[role="menu"]')!
}
const watchAction = (name: string): HTMLButtonElement => { seatMenu(row(name)); return menuRow('Watch beside') }
const pickTeamPage = async (label: string): Promise<void> => { const target = row(label); await act(async () => target.click()) }
const seatAction = async (name: string, label: string): Promise<void> => {
  seatMenu(row(name)); await act(async () => menuRow(label).click())
}
const teamFact = (label: string): HTMLElement | null => [...container.querySelectorAll<HTMLElement>('[aria-label="Team Run facts"] [data-slot="summary-item"]')]
  .find(one => one.textContent?.startsWith(label)) ?? null

const row = (text: string): HTMLElement => {
  if (text === 'Overview' || text === 'Run') text = 'Work'
  if (text === 'Board') text = 'Tasks'
  if (text === 'Findings') {
    act(() => container.querySelector<HTMLButtonElement>('[data-bar-tab="board"]')!.click())
    return [...container.querySelectorAll<HTMLElement>('[data-slot="work-view-row"] button')].find(one => one.textContent?.startsWith('Findings'))!
  }
  if (text === 'Runs' || text === 'Receipt') { topMore(); return menuRow(text === 'Runs' ? 'Run history' : 'Receipt') }

  if (text === 'Side by side') {
    act(() => container.querySelector<HTMLButtonElement>('[data-bar-tab="room"]')!.click())
    act(() => container.querySelector<HTMLButtonElement>('button[title="Together"], button[title="Split"]')!.click())
    return menuRow('Split')
  }
  const tab = [...container.querySelectorAll<HTMLElement>('[data-bar-tab]')].find(one => one.textContent?.startsWith(text))
  if (tab) return tab
  const seats = [...memberList().querySelectorAll<HTMLElement>('[data-slot="list-row"]')]
  const found = seats.find(entry => entry.querySelector('[data-slot="list-row-title"]')?.textContent === text) ?? seats.find(entry => entry.textContent?.includes(text) || entry.getAttribute('aria-label')?.includes(text))
  if (!found) throw new Error(`no row containing ${text}`)
  return found
}


/** Selection survives the shell's measured tab-to-menu fold. */
const expectChatSelected = async (): Promise<void> => {
  const tab = container.querySelector<HTMLElement>('[role="tab"][data-bar-tab="room"]')
  if (tab) {
    expect(tab.getAttribute('aria-selected')).toBe('true')
    return
  }
  const trigger = container.querySelector<HTMLButtonElement>('button[title="Destination views"]')
  expect(trigger, 'folded Team destinations remain reachable').not.toBeNull()
  await act(async () => trigger!.click())
  const chat = document.body.querySelector<HTMLElement>('[role="menuitemradio"][data-bar-tab="room"]')
  expect(chat, 'the folded menu keeps the Chat destination').not.toBeNull()
  expect(chat!.getAttribute('aria-checked')).toBe('true')
  await act(async () => trigger!.click())
}

it('the rail is the roster: who is here, and what each of them is holding', async () => {
  const { store } = rig()
  await render(store)

  expect(memberList().querySelectorAll('[data-slot="list-row"]')).toHaveLength(2)
  // The row shows the member's nickname; full work context stays accessible
  // without making the narrow roster carry a paragraph.
  const named = row('API migration')
  expect(named.textContent).toContain('Codex')
  expect(named.getAttribute('aria-label')).toContain('#1 Migrate auth callers')
  // An untitled conversation used to read as its agent, which is why a room of
  // three Cursor sessions drew three rows saying "Cursor". It now reads as the
  // name the host gave it, and the agent is carried by the brand mark instead
  // of being spelled a second time.
  const unnamed = row('Opus')
  expect(unnamed.textContent).toContain('Claude Code')
})

/**
 * A member's name in the rail is drawn in the navigation pair (13/400) today,
 * the same as the sidebar's rows. jsdom has no stylesheet, so this pins the
 * role the row declares; the names rule in `e2e/ui-system/rules.spec.ts`
 * measures the pair in a browser.
 */
it('draws a member’s name in the rail in the navigation role', async () => {
  const { store } = rig()
  await render(store)

  const title = row('API migration').querySelector('[data-slot="list-row-title"]')
  expect(title?.getAttribute('data-role')).toBe('navigation')
  expect(title?.className).toContain('font-normal')
  expect(title?.className).not.toContain('font-semibold')
})

it.each([
  ['task', true, true, 'accept', '#1 Migrate auth callers'],
  ['away', false, true, 'accept', 'not open — a message opens it'],
  ['unreachable tools', true, false, 'accept', 'cannot take jobs — tools not reachable'],
  ['held messages', true, true, 'hold', 'messages held'],
] as const)('keeps a long conversation title in accessible Seat context alongside %s', async (kind, here, pluginTools, inbound, reason) => {
  const title = 'Check retry behaviour when the checkout request fails again'
  const peer = { ...CODEX, sessionId: 'long-title', nickname: 'Assistant', title, here, inbound }
  const { store } = rig([peer], [{ id: 'codex', presentation: { name: 'Assistant' }, capabilities: { pluginTools } }], {
    intents: kind === 'task' ? [{ ...state.intents[0]!, claim: { ...state.intents[0]!.claim!, sessionId: peer.sessionId } }] : [],
  })
  await render(store)

  const member = row('Assistant')
  const name = member.querySelector('[data-slot="list-row-title"]')!
  expect(name.textContent).not.toContain(title)
  expect(member.getAttribute('aria-label')).toContain(title)
  expect(member.getAttribute('aria-label')).toContain(reason)
  expect(member.textContent).not.toContain(title)
  // At most one quiet fact beside the name, and it never wraps.
  const subtitles = [...member.querySelectorAll('[data-slot="list-row-subtitle"]')]
  expect(subtitles.length).toBeLessThanOrEqual(1)
  expect(subtitles.some(one => one.hasAttribute('data-wrap-subtitle'))).toBe(false)
})

it('keeps the conversation title when a refusal replaces its matching task title', async () => {
  const peer = { ...CODEX, sessionId: 'refused-title', nickname: 'Assistant', title: state.intents[0]!.title, inbound: 'hold' as const }
  const { store } = rig([peer], undefined, {
    intents: [{ ...state.intents[0]!, claim: { ...state.intents[0]!.claim!, sessionId: peer.sessionId } }],
  })
  await render(store)
  expect(row('Assistant').getAttribute('aria-label')).toContain(`messages held · ${peer.title}`)
})

/**
 * A trigger seats an agent under its own name, so an untitled conversation's
 * nickname and its title are the same word — "Triager" the agent, "Triager"
 * the conversation nobody renamed. The row used to print both: "Triager
 * Triager", the name and the role read back as if they were two facts.
 */
it('does not repeat the conversation’s title when it is the same word as the agent’s own nickname', async () => {
  const TRIAGER: TeamPeerInfo = {
    runtime: 'codex' as never,
    // Not 'c1': the rig's own live session carries that id with a title of
    // its own ('API migration'), which — since a live conversation's title
    // wins over the roster's — would mask the exact case this pins: no live
    // session yet, so the roster's own answer is all there is.
    sessionId: 't1',
    title: 'Triager',
    agent: 'Triager',
    busy: false,
    nickname: 'Triager',
    here: true,
    inbound: 'accept',
  }
  const { store } = rig([TRIAGER])
  await render(store)

  const named = row('Triager')
  expect(named.textContent?.match(/Triager/g)?.length, 'said once, not "Triager Triager"').toBe(1)
})

it('pressing an agent shows that agent’s own conversation, scoped to its session', async () => {
  const { store } = rig()
  await render(store)

  memberList()
  act(() => row('API migration').click())
  await act(async () => {})

  const shown = container.querySelector('[data-testid="conversation"]')
  expect(shown?.textContent).toContain(sessionKey('codex', 'c1'))
  const bar = container.querySelector('[data-slot="top-bar"]')!
  expect(bar).not.toBeNull()
  expect(bar.querySelector('[data-topbar-title]')?.textContent).toBe('Checkout rewrite')
  act(() => (bar.querySelector('button[title="More"]') as HTMLButtonElement).click())
  expect(document.body.textContent).toContain('Member actions')
})

it('Board opens in the right half, not as a second pane', async () => {
  const { store } = rig()
  await render(store)

  act(() => row('Board').click())
  await act(async () => {})

  // The board's own columns, here.
  expect(container.textContent).toContain('Migrate auth callers')
  expect(container.textContent).toContain('Integration tests')
  expect(store.openTeamBoard).not.toHaveBeenCalled()
})

const GOAL: GoalView = {
  goal: { id: ROOM, root: '/repo', cwd: '/repo', sentence: 'Checkout rewrite', state: 'open', revision: 1, checkout: 'shared', dependsOn: [], origin: { kind: 'person' }, createdAt: 1, updatedAt: 1, receipt: null },
  activity: 'working', waitingOn: [], members: [], board: state, receipt: null, problem: null,
} as unknown as GoalView

it('offers to seat an agent from the Work view of an unstaffed manual Team', async () => {
  const { store } = rig([], undefined, { members: [], intents: [state.intents[1]!] }, GOAL)
  Object.assign(store, { agentsIn: vi.fn().mockResolvedValue([]), plansIn: vi.fn().mockResolvedValue([]) })
  await render(store)
  const work = container.querySelector('[data-slot="team-overview"]')!
  expect(work.textContent).toContain('This Team needs a seat')
  const seat = [...work.querySelectorAll('button')].find(one => one.textContent === 'Seat an agent')!
  await act(async () => seat.click())
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Seat an Agent in this Goal')
})

const FLOW_DOCUMENT = { format: 'agents' as const, flow: { version: 2 as const, name: 'Review', inputs: [], roles: [], rules: [], seed: { role: 'reviewer', title: 'Go' }, messaging: 'board-only' as const, wait: 240 } }

it('keeps the full stalled reason on Run and routes the other destinations there', async () => {
  const reason = 'The Seat for card #1 could not be opened: the project is unavailable. Lane lane-1 was retained for review; its checkout and ports were kept.\nNext: wrap this Goal, which stops this run, then fix what stopped card #1 and start the flow again in a new Goal.'
  const shown = 'The Seat for card #1 could not be opened: the project is unavailable. Its checkout and ports were kept for review.\nNext: open the project folder again, then choose Run again.'
  const execution: FlowExecution = { version: 2, id: 'stalled-run', goal: ROOM, document: FLOW_DOCUMENT, state: 'stalled', end: { kind: 'stalled' }, rounds: [], operations: [], legacyRun: null, reason }
  const { store } = rig(undefined, undefined, {}, { ...GOAL, problem: reason }, new Map([[execution.id, execution]]))
  await render(store)
  for (const page of ['Work', 'Board', 'Chat']) {
    act(() => row(page).click())
    await act(async () => {})
    expect(container.textContent?.split(shown), page).toHaveLength(page === 'Work' ? 2 : 1)
    if (page !== 'Work') {
      const recovery = [...container.querySelectorAll('button')].find(one => one.textContent === 'Review stopped Run')
      expect(recovery, page).toBeDefined()
      expect(recovery?.closest('[data-slot="work-view-row"]'), page).not.toBeNull()
    }
    expect(container.textContent, page).not.toContain('lane-1')
    expect(container.textContent, page).not.toContain('Goal')
    if (page === 'Work') {
      const button = [...container.querySelectorAll('button')].find(one => one.textContent === 'Run again…')
      expect(button?.disabled).toBe(false)
    }
  }
  expect(execution.reason).toBe(reason)
})

it('answers the waiting finding directly from the Team’s Work page', async () => {
  const reason = 'Review the new regression or security finding before continuing.'
  const execution: FlowExecution = { version: 2, id: 'finding-stop', goal: ROOM, document: FLOW_DOCUMENT,
    state: 'stalled', end: { kind: 'stalled' }, rounds: [], operations: [], legacyRun: null, reason }
  const { store } = rig(undefined, undefined, {}, GOAL, new Map([[execution.id, execution]]))
  const finding = { ...PREVIEW_FINDINGS[0]!, title: 'Retry skips the first item', anchor: { path: 'src/retry.ts', line: 15, side: 'RIGHT' as const } }
  const view = { run: execution.id, goal: ROOM, round: 2, finished: 2, total: 3, embargoed: false, open: 1, blocking: 0, reason,
    ceilingStop: false, stamp: 'read', publication: 'local', rounds: [], reviewersFinished: 1, reviewersTotal: 1,
    pendingExceptions: [finding.id], waitingFindings: [finding], repair: null, boundPr: null, unbound: null, undecidable: null } as const
  const snapshot = { ...store.getSnapshot(), findingRuns: new Map([[execution.id, view]]) }
  const decideFindingRun = vi.fn(async () => ({ ...view, pendingExceptions: [], waitingFindings: [] }))
  Object.assign(store, { getSnapshot: () => snapshot, decideFindingRun })
  await render(store)
  const need = container.querySelector('[data-slot="run-need"]')!
  expect(need.textContent).toContain(reason)
  expect(need.textContent).not.toContain('Run again…')
  await act(async () => [...need.querySelectorAll('button')].find(one => one.textContent === 'Decide findings')!.click())
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('Retry skips the first item')
  expect(dialog.textContent).toContain('src/retry.ts:15')
  expect(dialog.textContent).not.toContain(finding.id)
  expect(dialog.textContent).toContain('Send back to the writer')
  await act(async () => [...dialog.querySelectorAll('button')].find(one => one.textContent === 'Not a problem')!.click())
  expect(decideFindingRun).toHaveBeenCalledWith({ goal: ROOM, run: execution.id, round: 2, stamp: 'read',
    action: { kind: 'decide-findings', back: [], dismiss: [finding.id] }, reason: '' })
})

it.each([
  ['its round limit', 'This run reached its limit of 10 rounds.', true],
  ['rounds with nothing new', '2 rounds ended without new evidence.', false],
])('offers the next round where a Run says that it stopped at %s', async (_name, reason, ceiling) => {
  const stopped = { round: 10, reason, ceiling, budget: { which: ceiling ? 'rounds' as const : 'without-progress' as const, used: ceiling ? 10 : 2 } }
  const execution: FlowExecution = { version: 2, id: 'limit-stop', goal: ROOM, document: FLOW_DOCUMENT,
    state: 'stalled', end: { kind: 'budget', ...stopped.budget }, rounds: [], operations: [], legacyRun: null, reason,
    findings: { version: 1, budget: { rounds: 10, withoutProgress: 2 }, closedRounds: [], idleRounds: 0, progress: [], series: [], stopped, extraRound: null, overrides: [], lastDecision: null } }
  const { store } = rig(undefined, undefined, {}, GOAL, new Map([[execution.id, execution]]))
  const view: FindingRunView = { run: execution.id, goal: ROOM, round: 10, finished: 1, total: 1, embargoed: false, open: 2, blocking: 2, reason,
    ceilingStop: ceiling, stamp: 'read', publication: 'local', rounds: [], reviewersFinished: 1, reviewersTotal: 1,
    pendingExceptions: [], repair: null, boundPr: null, unbound: null, undecidable: null }
  let snapshot = { ...store.getSnapshot(), findingRuns: new Map([[execution.id, view]]) }
  const decideFindingRun = vi.fn(async () => view)
  Object.assign(store, { getSnapshot: () => snapshot, decideFindingRun })
  await render(store)
  const need = () => [...container.querySelectorAll('[data-slot="run-need"] button')] as HTMLButtonElement[]
  expect(need().map(one => one.textContent)).toEqual(['Decide this run…', 'Run again…'])
  await act(async () => need()[0]!.click())
  const dialog = document.querySelector('[role="dialog"]')!
  const words = dialog.querySelector('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(words, 'One more look.')
    words.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => [...dialog.querySelectorAll('button')].find(one => one.textContent === 'Authorise another round')!.click())
  expect(decideFindingRun).toHaveBeenCalledWith({ goal: ROOM, run: execution.id, round: 10, stamp: 'read', action: { kind: 'another-round' }, reason: 'One more look.' })

  // Nothing is offered where nothing more is decided.
  snapshot = { ...snapshot, findingRuns: new Map([[execution.id, { ...view, undecidable: 'This run already stopped.' }]]) }
  await render(store)
  expect(need().map(one => one.textContent)).toEqual(['Run again…'])
})

it('shows a stalled Run as history after a newer Run continues it', async () => {
  const definition: FlowExecution['document'] = { ...FLOW_DOCUMENT, flow: { ...FLOW_DOCUMENT.flow,
    roles: [{ id: 'reviewer', kind: 'agent', uses: ['reviewer'], seats: [], isolate: false, grant: 'read', independentOf: [] }],
  } }
  const earlier: FlowExecution = { version: 2, id: 'earlier-run', goal: ROOM, document: definition, startedAt: 1,
    state: 'stalled', end: { kind: 'stalled' }, operations: [], legacyRun: null,
    rounds: [{ n: 1, role: 'reviewer', cards: [1], seats: ['reviewer'], state: 'running', cause: 'seed', evidence: [] }],
    reason: 'The agent for card #1 stopped and did not come back.' }
  const later: FlowExecution = { ...earlier, id: 'later-run', startedAt: 2, continues: earlier.id,
    state: 'settled', end: { kind: 'complete' }, reason: null, rounds: [] }
  const card = { ...state.intents[0]!, role: 'reviewer', state: 'open' as const, claim: null }
  const { store } = rig([], [], { members: [], intents: [card] }, GOAL, new Map([[earlier.id, earlier], [later.id, later]]))
  Object.assign(store, { loadFindings: vi.fn().mockResolvedValue(undefined) })
  await render(store)
  const chooser = container.querySelector<HTMLSelectElement>('select[aria-label="Choose a Run"]')!
  expect(chooser.value).toBe(later.id)
  await act(async () => { chooser.value = earlier.id; chooser.dispatchEvent(new Event('change', { bubbles: true })) })

  expect.soft(container.querySelector('[data-slot="run-need"]')).toBeNull()
  expect.soft(container.querySelector('[data-slot="run-ending"]')?.textContent ?? '').toContain(earlier.reason)
  expect.soft(container.querySelector('[data-slot="flow-step"][data-step="reviewer"]')?.getAttribute('data-state')).toBe('stopped')
  expect.soft(container.textContent).not.toContain('Run again…')
  expect.soft(container.textContent).not.toContain('Stop run…')
  const inspector = container.querySelector('[data-slot="run-inspector"]')!
  expect.soft(inspector.textContent).toContain(earlier.reason)
  expect.soft(inspector.textContent).not.toContain('Needs you')
  expect.soft(teamFact('State')?.textContent).not.toContain('Needs you')

  const continuedBy = [...container.querySelectorAll('button')].find(button => button.textContent === 'Open Run 2')
  expect.soft(continuedBy).toBeDefined()
  if (continuedBy) {
    await act(async () => continuedBy.click())
    expect(chooser.value).toBe(later.id)
  }
})

it('offers the interrupted-check recovery only once on the Run page', async () => {
  const execution: FlowExecution = { version: 2, id: 'interrupted-run', goal: ROOM, document: FLOW_DOCUMENT, state: 'stalled', end: { kind: 'stalled' }, rounds: [], operations: [{ key: 'check:1', kind: 'check', state: 'uncertain', card: 1, seat: null }], legacyRun: null, reason: 'This check was interrupted. Review it before running it again.' }
  const { store } = rig(undefined, undefined, {}, GOAL, new Map([[execution.id, execution]]))
  await render(store)
  act(() => row('Run').click())
  await act(async () => {})
  expect([...container.querySelectorAll('button')].filter(one => one.textContent === 'Review and run again…')).toHaveLength(1)
})

it('reads “Needs you” while a seat’s move is asked, and asks it only on the seat’s own card', async () => {
  const members = [
    { id: 'alpha', session: { runtime: 'codex', sessionId: 'c1' }, agent: { name: 'Builder' }, openedAt: 1, closed: null },
  ] as unknown as GoalView['members']
  const execution: FlowExecution = { version: 2, id: 'asked-run', goal: ROOM, document: FLOW_DOCUMENT, state: 'running',
    reason: null, operations: [], legacyRun: null,
    rounds: [{ n: 1, role: 'writer', cards: [], seats: ['alpha'], state: 'running', cause: 'seed', evidence: [] }] }
  const { store } = rig(undefined, undefined, {}, { ...GOAL, members }, new Map([[execution.id, execution]]))
  // The run itself waits on nobody: the only question is the seat's move.
  const asked = { ...store.getSnapshot(), seatCarryOn: new Map([[sessionKey('codex', 'c1'), {
    incidentId: 'incident-1', runtime: 'codex', sessionId: 'c1', owner: 'seat', state: 'asked', cause: 'credits',
    from: { name: 'Alpha', account: 'work' }, openedAt: 1, choices: { target: { runtime: 'claude', name: 'Beta', mode: 'handoff', tier: 0 }, wait: false },
    others: [], alwaysScope: 'desk',
  }]]) } as unknown as AppSnapshot
  Object.assign(store, { getSnapshot: () => asked })
  await render(store)
  expect(container.querySelector('header [data-slot="dot"]')?.getAttribute('aria-label')).toBe('Needs you')
  expect(container.querySelector('[data-slot="seat-carry-on"]')?.textContent).toContain('stopped: Alpha · work reached its usage limit.')
  expect(container.textContent).not.toContain('Review the Board')
})

it.each(['Overview', 'Run'])('stops the %s Run with only its open Seats, from capabilities rather than the runtime’s identity', async door => {
  const members = [
    { id: 'alpha', session: { runtime: 'codex', sessionId: 'c1' }, agent: { name: 'Alpha' }, openedAt: 1, closed: null },
    { id: 'beta', session: { runtime: 'claude', sessionId: 'k1' }, agent: { name: 'Beta' }, openedAt: 1, closed: null },
    { id: 'closed', session: { runtime: 'codex', sessionId: 'old' }, agent: { name: 'Closed Seat' }, openedAt: 1, closed: { at: 2 } },
    { id: 'other-run', session: { runtime: 'codex', sessionId: 'other' }, agent: { name: 'Other Run Seat' }, openedAt: 1, closed: null },
  ] as unknown as GoalView['members']
  const execution: FlowExecution = { version: 2, id: 'stop-me', goal: ROOM, document: FLOW_DOCUMENT, state: 'running',
    reason: null, operations: [], legacyRun: null,
    rounds: [{ n: 1, role: 'reviewer', cards: [], seats: ['alpha', 'beta', 'closed'], state: 'running', cause: 'seed', evidence: [] }] }
  const runs = new Map([[execution.id, execution]])
  const { store, pushes } = rig([], [
    { id: 'codex', presentation: { name: 'Agent A' }, capabilities: { interrupt: false } },
    { id: 'claude', presentation: { name: 'Agent B' }, capabilities: { interrupt: true } },
  ], { members: [] }, { ...GOAL, members }, runs)
  const stopping = vi.fn(async (_run: string, reason: string) => {
    const stopped: FlowExecution = { ...execution, state: 'stopped', reason, end: { kind: 'stopped', by: 'person' } }
    runs.set(execution.id, stopped)
    await pushes({ updatedAt: 2 })
    return stopped
  })
  store.stopFlowExecution = stopping
  await render(store)
  if (door === 'Run') { act(() => row('Run').click()); await act(async () => {}) }
  if (door === 'Overview') { act(() => row('Run').click()); await act(async () => {}) }
  act(() => [...container.querySelectorAll<HTMLButtonElement>('[data-bar-act] button')].find(one => one.textContent === 'Stop run…')!.click())
  const question = document.body.querySelector('[role="alertdialog"]')!
  expect([...question.querySelectorAll('[data-stop-seat]')].map(one => one.textContent)).toEqual([
    'Alphastops when its current turn ends', 'Betastops now',
  ])
  await act(async () => [...question.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Stop run')!.click())
  expect(stopping).toHaveBeenCalledWith('stop-me', 'You stopped this Run. No further step starts.')
  expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
  if (door === 'Run') {
    const stop = [...container.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Stop run…')!
    expect(stop.disabled).toBe(true)
    expect(stop.title).toBe('This Run is not running')
    expect(container.textContent).toContain('Stopped by you')
  } else {
    act(() => (row('Overview') as HTMLButtonElement).click())
    expect(container.textContent).toContain('Stop run…')
  }
})

it.each([
  ['no note', 'You stopped this Run. No further step starts.', 'Stopped by you'],
  ['a note', 'The brief changed.', 'The brief changed. · By you'],
])('says a stop once on the Run’s page, on the card beside Run again…, with %s', async (_kind, reason, said) => {
  const execution: FlowExecution = { version: 2, id: 'stopped-run', goal: ROOM, document: FLOW_DOCUMENT, state: 'stopped',
    reason, end: { kind: 'stopped', by: 'person' }, operations: [], legacyRun: null, rounds: [] }
  const { store } = rig(undefined, undefined, {}, GOAL, new Map([[execution.id, execution]]))
  await render(store)
  act(() => row('Run').click())
  await act(async () => {})
  const ending = container.querySelector('[data-slot="run-ending"]')!
  expect(ending.textContent).toContain(said)
  expect([...ending.querySelectorAll('button')].map(one => one.textContent)).toContain('Run again…')
  // Nothing above the Flow says it a second time.
  const page = container.querySelector('[data-slot="run-scroll"]')!
  expect(page.querySelector('[data-slot="room-live-line"]')).toBeNull()
  expect(page.textContent).not.toContain('No further step starts.')
  if (said.includes(reason)) expect(page.textContent!.split(reason)).toHaveLength(2)
})

it.each(['Close', 'Escape'])('keeps cleanup retry after a stopped push, late rejection and %s dismissal, even after reopening the pane', async dismissal => {
  const execution: FlowExecution = { version: 2, id: 'stop-me', goal: ROOM, document: FLOW_DOCUMENT, state: 'running',
    reason: null, operations: [], legacyRun: null, rounds: [] }
  const runs = new Map([[execution.id, execution]])
  const problems = new Map<string, { reason: string; message: string }>()
  const { store, pushes } = rig([], [], { members: [] }, GOAL, runs, problems)
  let reject!: (error: Error) => void
  const stopped: FlowExecution = { ...execution, state: 'stopped', reason: 'The brief changed.', end: { kind: 'stopped', by: 'person' } }
  const stopping = vi.fn().mockImplementationOnce(() => new Promise<void>((_yes, no) => { reject = no })).mockImplementationOnce(async () => {
    problems.delete(execution.id)
    await pushes({ updatedAt: 4 })
    return stopped
  })
  store.stopFlowExecution = stopping
  await render(store)
  const click = (scope: Element, name: string) => [...scope.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === name)!.click()
  await act(async () => row('Run').click())
  act(() => click(container, 'Stop run…'))
  let question = document.body.querySelector('[role="alertdialog"]')!
  act(() => {
    const input = question.querySelector('input')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'The brief changed.')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => click(question, 'Stop run'))
  runs.set(execution.id, stopped)
  await pushes({ updatedAt: 2 })
  expect([...container.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Stop run…')!.disabled).toBe(true)
  problems.set(execution.id, { reason: 'The brief changed.', message: 'One Seat could not be released.' })
  await pushes({ updatedAt: 3 })
  await act(async () => reject(new Error('One Seat could not be released.')))
  expect(question.textContent).toContain('One Seat could not be released.')
  await act(async () => {
    if (dismissal === 'Close') click(question, 'Close')
    else question.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
  act(() => root.render(null))
  await render(store)
  expect(container.textContent).toContain('One Seat could not be released.')
  act(() => click(container, 'Retry stop…'))
  question = document.body.querySelector('[role="alertdialog"]')!
  expect(question.querySelector('input')?.value).toBe('The brief changed.')
  expect(question.textContent).not.toContain('Keep running')
  expect(question.textContent).toContain('One Seat could not be released.')
  await act(async () => click(question, 'Retry stop'))
  expect(stopping).toHaveBeenLastCalledWith('stop-me', 'The brief changed.')
  expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
  expect(container.textContent).not.toContain('Retry stop…')
  expect(container.textContent).not.toContain('One Seat could not be released.')
})

/**
 * The commit a review run is pinned to, in the header's own meta line — moved
 * here from `FlowRunStatus` once #905 gave every Goal or room one header, so
 * the fact is said once rather than in two places that could disagree.
 */
it('names the pinned revision in the header’s meta, from the run’s own target', async () => {
  const execution: FlowExecution = {
    version: 2, id: 'run-1', goal: ROOM, document: FLOW_DOCUMENT, state: 'running',
    rounds: [], operations: [], legacyRun: null, reason: null,
    // The host's own label for a branch target, verbatim (authoring/start.ts): "branch <name>", never the bare name.
    target: { kind: 'branch', label: 'branch feature', base: null, head: 'a1b2c3d4e5f6', pr: null, dirty: false },
  }
  const { store } = rig(undefined, undefined, {}, GOAL, new Map([['run-1', execution]]))
  await render(store)

  const facts = teamFact('At')
  expect(facts?.textContent).toContain('a1b2c3d4e5f6 on branch feature')
  // The full sha is still reachable, on hover, behind the short one shown.
  expect(facts?.textContent).toContain('a1b2c3d4e5f6')
})

/** A Goal pinned directly — a front-door review with no flow driving it — names its commit the same way, without a branch to join it to. */
it('names the pinned revision from Goal.at when there is no flow run to name it', async () => {
  const PINNED_GOAL: GoalView = {
    ...GOAL,
    goal: { ...GOAL.goal, at: 'deadbeefcafe' },
  } as unknown as GoalView
  const { store } = rig(undefined, undefined, {}, PINNED_GOAL)
  await render(store)

  const facts = teamFact('At')
  expect(facts?.textContent).toContain('deadbeefcafe')
  expect(facts?.textContent).not.toContain('on ')
})

/** An ordinary Goal, working wherever its checkout does, has nothing to pin. */
it('names no pinned revision for a Goal with neither a flow target nor Goal.at', async () => {
  const { store } = rig(undefined, undefined, {}, GOAL)
  await render(store)

  const facts = teamFact('At')
  expect(facts).toBeNull()
  expect(container.textContent).toContain('No Run recorded.')
})

it('Findings joins only a Goal’s own navigation; a loose conversation keeps none of it', async () => {
  const { store } = rig(undefined, undefined, {}, GOAL)
  const loadFindings = vi.fn().mockResolvedValue(undefined)
  Object.assign(store, { loadFindings })
  await render(store)

  await pickTeamPage('Findings')
  expect(container.textContent).toContain('Findings')
  expect(loadFindings).toHaveBeenCalledWith(ROOM, 'all')

  // Board and Chat, the rail's other two destinations, are unaffected.
  act(() => row('Board').click())
  await act(async () => {})
  expect(container.textContent).toContain('Migrate auth callers')
})

it('a reused empty Goal reads the run its reservation names after a reload, and a plain Goal reads none', async () => {
  const reserved = { ...GOAL, reservation: { run: 'flow-reused-1' } } as GoalView
  const { store } = rig(undefined, undefined, {}, reserved)
  const readFlowExecution = vi.fn().mockResolvedValue(undefined)
  Object.assign(store, { readFlowExecution })
  await render(store)
  expect(readFlowExecution).toHaveBeenCalledWith('flow-reused-1')

  const plain = rig(undefined, undefined, {}, GOAL)
  const none = vi.fn().mockResolvedValue(undefined)
  Object.assign(plain.store, { readFlowExecution: none })
  await render(plain.store)
  expect(none).not.toHaveBeenCalled()
})

it('a reused Goal with an earlier stopped run prefers the reservation’s own run, never an older one merely sharing the Goal’s id', async () => {
  const FLOW = { version: 2 as const, name: 'Fix', inputs: [], roles: [], rules: [], seed: { role: 'fixer', title: 'Go' }, messaging: 'board-only' as const, wait: 240 }
  // The Goal's own id is reused across incarnations, so an earlier run can
  // still be cached under the same `.goal` — inserted first, so a plain
  // "find the one sharing this Goal id" reads it before the current one.
  const older: FlowExecution = {
    version: 2, id: 'flow-old-1', goal: ROOM, document: { format: 'agents', flow: FLOW },
    state: 'stopped', rounds: [], operations: [], legacyRun: null, reason: 'Stopped.',
  }
  const current: FlowExecution = { ...older, id: 'flow-reused-1', state: 'running', reason: null }
  const reserved = { ...GOAL, reservation: { run: 'flow-reused-1' } } as GoalView
  const { store } = rig(undefined, undefined, {}, reserved, new Map([[older.id, older], [current.id, current]]))

  await render(store)

  expect(container.querySelector('header [data-slot="dot"]')?.getAttribute('aria-label')).toBe('Running')
  expect(container.textContent).not.toContain('Stopped')
})

it('a flow-opened Goal whose run was dropped and a new one reserved reads the reserved run, as its Findings pane does (#890)', async () => {
  const FLOW = { version: 2 as const, name: 'Fix', inputs: [], roles: [], rules: [], seed: { role: 'fixer', title: 'Go' }, messaging: 'board-only' as const, wait: 240 }
  const dropped: FlowExecution = {
    version: 2, id: 'flow-opened-1', goal: ROOM, document: { format: 'agents', flow: FLOW },
    state: 'stopped', rounds: [], operations: [], legacyRun: null, reason: 'Stopped.',
  }
  const current: FlowExecution = { ...dropped, id: 'flow-reserved-1', state: 'running', reason: null }
  const view = { ...GOAL, goal: { ...GOAL.goal, origin: { kind: 'flow', run: 'flow-opened-1' } }, reservation: { run: 'flow-reserved-1' } } as GoalView
  const { store } = rig(undefined, undefined, {}, view, new Map([[dropped.id, dropped], [current.id, current]]))

  await render(store)

  expect(container.querySelector('header [data-slot="dot"]')?.getAttribute('aria-label')).toBe('Running')
  expect(container.textContent).not.toContain('Stopped')
})

it('while the reservation’s own run has not loaded yet, the pane asks for it rather than falling back to an older cached run sharing the Goal’s id', async () => {
  const FLOW = { version: 2 as const, name: 'Fix', inputs: [], roles: [], rules: [], seed: { role: 'fixer', title: 'Go' }, messaging: 'board-only' as const, wait: 240 }
  const older: FlowExecution = {
    version: 2, id: 'flow-old-1', goal: ROOM, document: { format: 'agents', flow: FLOW },
    state: 'stopped', rounds: [], operations: [], legacyRun: null, reason: 'Stopped.',
  }
  const reserved = { ...GOAL, reservation: { run: 'flow-reused-2' } } as GoalView
  // Only the older, unrelated run is cached — the reservation's own run
  // ("flow-reused-2") has not been read yet.
  const { store } = rig(undefined, undefined, {}, reserved, new Map([[older.id, older]]))
  const readFlowExecution = vi.fn().mockResolvedValue(undefined)
  Object.assign(store, { readFlowExecution })

  await render(store)

  // Never the older run's own words, and the reservation's run is asked for.
  expect(container.textContent).not.toContain('Stopped')
  expect(readFlowExecution).toHaveBeenCalledWith('flow-reused-2')
})

it('a plain conversation room shows no Findings row and never asks for one', async () => {
  const { store } = rig(undefined, undefined, {}, null)
  const loadFindings = vi.fn().mockResolvedValue(undefined)
  Object.assign(store, { loadFindings })
  await render(store)

  expect([...container.querySelectorAll('[data-slot="list-row"]')].some((one) => one.textContent?.includes('Findings'))).toBe(false)
  expect(loadFindings).not.toHaveBeenCalled()
})

it('a post goes to the conversation the audience names', async () => {
  const { store } = rig()
  await render(store)
  await act(async () => row('Chat').click())

  // Everyone until somebody is named — the default, and the common case.
  expect(audience().textContent).toContain('Everyone')

  act(() => audience().click())
  /* Stable Team identities keep the audience compact; the post below still
     proves that the selected identity addresses its exact conversation. */
  const rows = menuRows().map((one) => one.textContent)
  expect(rows[0]).toContain('Everyone in the Team')
  expect(rows[1]).toContain('Codex')
  expect(rows[1]).not.toContain('API migration')
  expect(rows[2]).toContain('Opus')

  act(() => menuRow('Codex').click())
  const box = container.querySelector('textarea') as HTMLTextAreaElement
  act(() => type(box, 'the ledger rounds down'))
  act(() =>
    (container.querySelector('[data-slot="composer-send"]') as HTMLButtonElement).click(),
  )
  await act(async () => {})

  expect(store.teamPost).toHaveBeenCalledWith(ROOM, 'the ledger rounds down', {
    runtime: 'codex',
    sessionId: 'c1',
  })
  // One recipient is a post, never a hand-out: one row, one delivery state.
  expect(store.teamHandout).not.toHaveBeenCalled()
})

it('an agent that leaves the board leaves the rail, and a message for it waits for another choice', async () => {
  const { store, leaves } = rig()
  await render(store)
  await act(async () => row('Chat').click())

  expect(memberList().querySelectorAll('[data-slot="list-row"]')).toHaveLength(2)
  act(() => audience().click())
  act(() => menuRow('Codex').click())
  expect(audience().textContent).toContain('Codex')

  // Codex ends its session. A rail still listing an agent that has gone is a
  // room you cannot trust; the audience says it has gone, and does not widen.
  leaves(CODEX)
  await render(store)

  expect(memberList().querySelectorAll('[data-slot="list-row"]')).toHaveLength(1)
  expect(container.textContent).not.toContain('API migration — Codex')
  expect(() => row('API migration')).toThrow()
  expect(audience().textContent).toContain('Codex')
  expect(container.querySelector('[data-slot="composer-chip"]')?.textContent).toBe('Codex · left')
  expect(container.querySelector<HTMLButtonElement>('[data-slot="composer-send"]')!.disabled).toBe(true)
})

/* ---------------------------------------------------------------------------
 * What the Team panel used to hold
 *
 * These three moved here when the panel was merged away. Each is something a
 * person can only find out from this surface, and losing any of them in the
 * merge would have been a quiet regression rather than a visible one.
 */

it('board-only is one press from Chat Send to, and says which way it is set', async () => {
  const { store } = rig()
  await render(store)
  await act(async () => row('Chat').click())

  sendTo()
  const toggle = menuRow('Board-only')
  if (!toggle) throw new Error('no messaging switch')
  act(() => toggle.click())
  expect(store.teamMessaging).toHaveBeenCalledWith(ROOM, false)
})

it('a failed post keeps the words in the box and says so', async () => {
  const { store } = rig()
  ;(store.teamPost as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('no'))
  await render(store)
  await act(async () => row('Chat').click())

  const box = container.querySelector('textarea') as HTMLTextAreaElement
  act(() => type(box, 'the words'))
  act(() => (container.querySelector('[data-slot="composer-send"]') as HTMLButtonElement).click())
  await act(async () => {})

  // The person's sentence is still where they typed it — a post that failed
  // and cleared the field is a message they have to write twice, and they
  // would not know it failed until they looked.
  expect((container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('the words')
  expect(container.textContent).toContain('still here')
})

it('keeps a refused send and its draft visible when the Team wraps in another window', async () => {
  const { store } = rig([CODEX], undefined, {}, GOAL)
  vi.mocked(store.teamPost).mockRejectedValueOnce(new Error('This Team is closing or wrapped.'))
  await render(store)
  await act(async () => row('Chat').click())

  const box = container.querySelector<HTMLTextAreaElement>('textarea')!
  const send = container.querySelector<HTMLButtonElement>('[data-slot="composer-send"]')!
  act(() => type(box, 'Please review the notes.'))
  await act(async () => send.click())
  const refusal = 'The host did not take that. Your words are still here.'
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(refusal)
  expect(box.value).toBe('Please review the notes.')

  const snapshot = { ...store.getSnapshot(), goals: new Map([[ROOM, receiptGoal(['kept'], KEPT)]]) }
  Object.assign(store, { getSnapshot: () => snapshot })
  await render(store)

  expect(box.value).toBe('Please review the notes.')
  expect(box.disabled).toBe(true)
  expect(send.disabled).toBe(true)
  expect.soft(container.querySelector('[role="alert"]')?.textContent ?? '').toContain(refusal)
  expect.soft(container.textContent).toContain('This Team is wrapped')
  const reason = document.getElementById(box.getAttribute('aria-describedby') ?? '')
  expect.soft(reason?.textContent).toBe('This Team is wrapped')
})

it('re-reads the roster when the room’s membership moves', async () => {
  /* Joining takes neither a new conversation nor a message, so a fetch keyed
     only on those two was stale for the life of the pane: the rail said
     "Nobody here yet" beside a sidebar drawing the two members the room had
     just gained. Caught by a recording, not by a test.

     Also pins the sentence itself. It used to end "one joins the room when it
     takes a turn", which was true while a folder was a board — nothing joins
     by itself now, and pointing at a wait that will never end is worse than
     saying nothing. */
  const { store } = rig([], undefined, { members: [] })
  const snapshot = store.getSnapshot()
  await render(store)
  expect(memberList().querySelector('[data-slot="tool-section-value"]')?.textContent).toBe('0')
  expect(container.textContent).not.toContain('takes a turn')

  // The host says somebody joined; the pane must ask again.
  ;(store.teamPeers as ReturnType<typeof vi.fn>).mockResolvedValue([CODEX])
  ;(snapshot.teams as Map<string, TeamState>).set(ROOM, {
    ...state,
    members: [sessionKey('codex', sessionId('c1'))],
  })
  await render(store)

  expect(container.textContent).not.toContain('Nobody here yet')
  expect(row('Codex').getAttribute('aria-label')).toContain('API migration')
})

it('the room’s channel says it is the room’s, not the project’s', async () => {
  // A project holds several Teams; the audience belongs in the Chat row's
  // hover title, where it no longer costs a permanent second line.
  const { store } = rig()
  await render(store)
  await act(async () => row('Chat').click())
  expect(container.textContent).not.toContain('Everyone on this project')
  expect(container.textContent).not.toContain('Everyone in this room')
  const title = row('Chat')
  expect(title.textContent).toBe('Chat')
  act(() => audience().click())
  expect(menuRow('Everyone in the Team').textContent).toContain('Everyone in the Team')
  expect(row('Chat').querySelector('[data-slot="list-row-subtitle"]')).toBeNull()
})

it('the host’s own problem with the board is said on the surface', async () => {
  const { store } = rig()
  await render(store)
  await act(async () => row('Chat').click())
  expect(container.textContent).not.toContain('could not be saved')

  const { store: broken } = rig()
  ;(broken.getSnapshot().teams as Map<string, TeamState>).set(ROOM, {
    ...state,
    problem: 'The board could not be saved; what you see may not survive a restart.',
  } as TeamState)
  await render(broken)
  await act(async () => row('Chat').click())

  // Not the same failure as "your last press did not land", and it must not
  // be folded into it: this one says the record itself is at risk.
  expect(container.textContent).toContain('could not be saved')
  // Drawn as the conversation draws an action that failed, and spoken.
  const alert = [...container.querySelectorAll('[role="alert"]')].find((one) => one.textContent?.includes('could not be saved'))
  expect(alert?.getAttribute('data-slot')).toBe('alert')
  expect(alert?.getAttribute('data-tone')).toBe('danger')
})

it('keeps a desk-wide board save error out of a wrapped Team’s Chat', async () => {
  const { store } = rig([], undefined, { problem: 'The board could not be saved.' }, receiptGoal([], []))
  await render(store)
  await act(async () => row('Chat').click())
  expect(container.querySelector('textarea')?.placeholder).toBe('This Team is wrapped')
  expect(container.textContent).not.toContain('The board could not be saved.')
})

it('says a press that did not land as a spoken failure, in the danger tone', async () => {
  const { store } = rig()
  ;(store.getSnapshot().teams as Map<string, TeamState>).set(ROOM, {
    ...state,
    channel: [{
      id: 'held-1', at: Date.now(), kind: 'message', from: { kind: 'agent', runtime: 'codex', sessionId: 'c1', title: 'API migration' },
      text: 'Picking up #4.', state: 'held', reason: 'Held for you.', envelope: null,
    }],
  } as unknown as TeamState)
  Object.assign(store, { teamDeliver: vi.fn(async () => { throw new Error('The release did not reach the host.') }) })
  await render(store)
  await act(async () => row('Chat').click())
  const deliver = [...container.querySelectorAll('button')].find((one) => one.textContent === 'Deliver now')!
  await act(async () => { deliver.click() })
  await act(async () => {})
  const alert = [...container.querySelectorAll('[role="alert"]')].find((one) => one.textContent?.includes('did not reach the host'))
  expect(alert?.getAttribute('data-slot')).toBe('alert')
  expect(alert?.getAttribute('data-tone')).toBe('danger')
})

it('a claimed intent is matched on the runtime too, not the session id alone', async () => {
  // Session ids are unique per runtime, not globally. `CLAUDE` here holds the
  // same id as no one; the fixture gives it Codex's id on a different runtime,
  // which is exactly the collision that put one claim on two rows.
  const collision: TeamPeerInfo = { ...CLAUDE, sessionId: 'c1' }
  const { store } = rig([CODEX, collision])
  await render(store)

  expect(row('API migration').getAttribute('aria-label')).toContain('#1 Migrate auth callers')
  expect(row('Opus').getAttribute('aria-label')).not.toContain('Migrate auth callers')
})

/**
 * The door, said out loud.
 *
 * From a live run: an agent listed the board's tools, called them twice, and was
 * refused both times. From the agent's seat the tools existed; from the
 * person's, nothing happened, and nothing on screen said why. HarnessDesk's
 * tools reach an agent through a server the agent has to accept, and one that
 * refused it can see nothing on the board and claim nothing — a fact that was
 * discoverable only by an agent walking into it.
 */
it('a member that cannot reach the board says so on its row', async () => {
  const { store } = rig(
    [CODEX, CLAUDE],
    [
      { id: 'codex', presentation: { name: 'Codex' }, capabilities: { pluginTools: true } },
      { id: 'claude', presentation: { name: 'Claude Code' }, capabilities: { pluginTools: false } },
    ],
  )
  await render(store)

  // The one that can is not made to say so — the expected case stays quiet.
  expect(row('API migration').getAttribute('aria-label')).not.toContain('cannot take jobs')
  // The one that cannot says it before anything is asked of it.
  expect(row('Opus').getAttribute('aria-label')).toContain('cannot take jobs')
})

/**
 * A zero says what it counted.
 *
 * "Open one in this workspace and it joins" was read by somebody who had two
 * conversations open in that workspace, in front of a roster saying none. The
 * rule is real — a conversation joins when it is attached to its agent — and it
 * was applied invisibly, which nobody can tell apart from a broken feature.
 */
it('an empty roster keeps a compact add-seat doorway', async () => {
  const { store } = rig([])
  await render(store)
  const text = memberList().textContent ?? ''
  expect(text).toBe('Seats0')
  expect(memberList().querySelector('button[aria-label="Seat an Agent in this Team"]')).not.toBeNull()
  // Never the old phrasing, which said only what it wanted.
  expect(text).not.toContain('Open one in this workspace and it joins')
})

/**
 * Two transcripts, one roof.
 *
 * The commit that made a conversation main-only withdrew the right-dock mount
 * and paid for it with a promise: "the need is met inside the room, where the
 * member columns show several transcripts at once". This is that promise. It
 * was a sentence in a commit message for several commits, which is the failure
 * these tests exist to make impossible to repeat.
 */
/**
 * How wide the pane is, said out loud.
 *
 * jsdom gives every element a zero-width box, so a surface that measures itself
 * is untestable until the width is stated. Stating it is also the point: the
 * cap is a function of width, and a test that could not vary the width could
 * not check the rule.
 */
const paneWidth = (px: number): void => {
  const real = HTMLElement.prototype.getBoundingClientRect
  HTMLElement.prototype.getBoundingClientRect = function measured(this: HTMLElement) {
    if (this.getAttribute('data-slot') === 'side-by-side-grid') return { width: px, height: 800 } as DOMRect
    return real.call(this)
  }
}

type RoomRenderOptions = {
  readonly members?: readonly string[]
  readonly width?: number
  readonly view?: { readonly chatLayout?: 'thread' | 'side-by-side'; readonly framePage?: import('../state/layout').TeamFramePage; readonly watching?: readonly SessionKey[]; readonly sideBySide?: StoredSideBySide }
}

const renderRoom = async ({ members, width = 1200, view = {} }: RoomRenderOptions = {}) => {
  const peers = members?.map((value) => {
    const [runtime = 'codex', id = value] = value.split('\u0000')
    const base = runtime === 'codex' ? CODEX : runtime === 'claude' ? CLAUDE : { ...CLAUDE, runtime: runtime as never, agent: runtime }
    return { ...base, runtime: runtime as never, sessionId: id, title: id, nickname: id }
  })
  const { store } = rig(peers)
  paneWidth(width)
  const scope: MountScope = {
    area: 'main',
    id: 'pane-1',
    view: { kind: 'room', room: ROOM, framePage: 'room', ...view },
  }
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <MountProvider scope={scope}>
          <TeamTest room={ROOM} />
        </MountProvider>
      </StoreProvider>,
    )
  })
  await act(async () => {})
  return { pane: container, store }
}

const clickRailWatch = async (_pane: HTMLElement, nickname: string): Promise<void> => {
  seatMenu(row(nickname))
  await act(async () => menuRow('Watch beside').click())
}

const clickRailOpen = async (_pane: HTMLElement, nickname: string): Promise<void> => {
  seatMenu(row(nickname))
  await act(async () => menuRow('Open conversation').click())
}

const sharedBox = (): HTMLTextAreaElement => {
  const found = container.querySelector<HTMLTextAreaElement>('[data-slot="composer-text"]')
  if (!found) throw new Error('No shared composer')
  return found
}
const sharedEnter = (): void => act(() => {
  sharedBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
})

it.each([{ addressed: [] }, { addressed: ['a'] }, { addressed: ['a', 'b'] }])('the grid sends once to its visible audience narrowed by $addressed', async ({ addressed }) => {
  const keys = [sessionKey('codex', 'a'), sessionKey('claude', 'b'), sessionKey('codex', 'off-grid')]
  const { store, pane } = await renderRoom({ members: keys })
  await clickRailWatch(pane, 'a')
  await clickRailWatch(pane, 'b')
  for (const name of addressed) {
    act(() => type(sharedBox(), `@${name}`))
    sharedEnter()
  }
  act(() => type(sharedBox(), 'Compare the approaches'))
  sharedEnter()
  await act(async () => {})
  if (addressed.length === 1) {
    expect(store.teamPost).toHaveBeenCalledExactlyOnceWith(ROOM, 'Compare the approaches', { runtime: 'codex', sessionId: 'a' })
    expect(store.teamHandout).not.toHaveBeenCalled()
  } else {
    expect(store.teamHandout).toHaveBeenCalledExactlyOnceWith(ROOM, 'Compare the approaches', [
      { runtime: 'codex', sessionId: 'a' }, { runtime: 'claude', sessionId: 'b' },
    ])
    expect(store.teamPost).not.toHaveBeenCalled()
  }
  expect(pane.querySelectorAll('[data-slot="composer-text"]')).toHaveLength(1)
})

it('keeps the room words and audience across Chat, the grid and an expanded tile', async () => {
  const { pane } = await renderRoom({ members: [sessionKey('codex', 'a'), sessionKey('claude', 'b')] })
  act(() => type(sharedBox(), '@a'))
  sharedEnter()
  act(() => type(sharedBox(), 'Keep this draft'))
  await clickRailWatch(pane, 'a')
  await clickRailWatch(pane, 'b')
  expect(sharedBox().value).toBe('Keep this draft')
  expect(pane.querySelector('[data-slot="composer-chips"]')?.textContent).toContain('a')
  clickElement(pane.querySelector('button[aria-label="a actions"]')!)
  clickElement(document.body.querySelector('[role="menuitem"][aria-label="Expand a"]')!)
  expect(pane.querySelector('[data-slot="composer-text"]')).toBeNull()
  clickElement(pane.querySelector('button[aria-label="a actions"]')!)
  clickElement(document.body.querySelector('[role="menuitem"][aria-label="Collapse a"]')!)
  expect(sharedBox().value).toBe('Keep this draft')
  clickElement(row('Chat'))
  expect(sharedBox().value).toBe('Keep this draft')
  expect(pane.querySelector('[data-slot="composer-chips"]')?.textContent).toContain('a')
})

it('keeps an unfinished address usable when the room draft moves to the grid', async () => {
  const { pane, store } = await renderRoom({ members: [sessionKey('codex', 'a'), sessionKey('claude', 'b')] })
  act(() => type(sharedBox(), '@a'))
  await clickRailWatch(pane, 'a')
  await clickRailWatch(pane, 'b')
  expect(sharedBox().value).toBe('@a')
  sharedEnter()
  expect(pane.querySelector('[data-slot="composer-chips"]')?.textContent).toContain('a')
  expect(store.teamPost).not.toHaveBeenCalled()
  expect(store.teamHandout).not.toHaveBeenCalled()
})

it.each(['Chat', 'grid'] as const)('keeps a delayed %s send failure beside the draft after switching destinations', async (from) => {
  const { pane, store } = await renderRoom({ members: [sessionKey('codex', 'a'), sessionKey('claude', 'b')] })
  let refuse!: (error: Error) => void
  const going = new Promise<never>((_resolve, reject) => { refuse = reject })
  if (from === 'grid') {
    await clickRailWatch(pane, 'a')
    await clickRailWatch(pane, 'b')
    vi.mocked(store.teamHandout).mockReturnValueOnce(going)
  } else vi.mocked(store.teamPost).mockReturnValueOnce(going)
  act(() => type(sharedBox(), 'This failed draft'))
  sharedEnter()
  if (from === 'grid') clickElement(row('Chat'))
  else {
    await clickRailWatch(pane, 'a')
    await clickRailWatch(pane, 'b')
  }
  await act(async () => { refuse(new Error('Connection lost')) })
  expect(sharedBox().value).toBe('This failed draft')
  expect(pane.textContent).toContain('The host did not take that. Your words are still here.')
})

it('Watch puts a member on a Side by side tile and opens the destination', async () => {
  const { pane, store } = await renderRoom({ members: ['codex\u0000a', 'claude\u0000b'] })
  await clickRailWatch(pane, 'a')
  await clickRailWatch(pane, 'b')
  expect(pane.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(2)
  expect(store.lastView().sideBySide?.tiles).toEqual(['codex\u0000a', 'claude\u0000b'])
})

it('greys Watch, and says why, when no tile is free', async () => {
  const keys = ['codex\u0000a', 'claude\u0000b', 'cursor\u0000c', 'acp\u0000d'] as SessionKey[]
  const { pane, store } = await renderRoom({
    members: [...keys, 'codex\u0000e'],
    view: { sideBySide: { tiles: keys, pinned: keys.slice(0, 3), focused: keys[3] } },
  })
  const watch = watchAction('e')
  expect(watch?.getAttribute('aria-disabled')).toBe('true')
  await act(async () => { watch!.click() })
  expect(pane.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(4)
  expect(watch?.getAttribute('title')).toBe('No tile is free; unpin one first')
  expect(store.lastView().sideBySide?.tiles ?? keys).toEqual(keys)
})

it('clears a non-empty old watching list once it has become tiles', async () => {
  const { store } = await renderRoom({
    members: ['codex\u0000a', 'claude\u0000b'],
    view: { watching: ['codex\u0000a', 'claude\u0000b'] as SessionKey[] },
  })
  expect(store.setRoomWatching).toHaveBeenCalledTimes(1)
  expect(store.lastView().watching).toEqual([])
  expect(store.lastView().sideBySide?.tiles).toEqual(['codex\u0000a', 'claude\u0000b'])
})

it('selects the row of the member opened on its own, and only that one', async () => {
  const { pane } = await renderRoom({ members: ['codex\u0000a', 'claude\u0000b'] })
  await clickRailOpen(pane, 'a')
  const current = [...memberList().querySelectorAll('[data-slot="list-row"][aria-current="true"]')].map((one) => one.textContent ?? '')
  expect(current).toHaveLength(1)
  expect(current[0]).toContain('a')
})

it('drops a tile whose member is missing from the room’s answer, with nothing left by hand', async () => {
  const { pane } = await renderRoom({
    members: ['codex\u0000a'],
    view: { sideBySide: { tiles: ['codex\u0000a', 'claude\u0000gone'] as SessionKey[] } },
  })
  expect([...pane.querySelectorAll<HTMLElement>('[data-slot="side-by-side-tile"]')].map((tile) => tile.dataset.sessionKey)).toEqual(['codex\u0000a'])
})

it('Open shows one member’s full conversation, not a tile', async () => {
  const { pane } = await renderRoom({ members: ['codex\u0000a'] })
  await clickRailOpen(pane, 'a')
  expect(pane.querySelector('[data-slot="side-by-side-tile"]')).toBeNull()
  expect(pane.querySelector('[data-slot="composer"]')).not.toBeNull()
})

it('a narrowed room keeps all four tiles in its view', async () => {
  const { pane, store } = await renderRoom({
    members: ['codex\u0000a', 'claude\u0000b', 'cursor\u0000c', 'acp\u0000d'],
    width: 500,
  })
  for (const name of ['a', 'b', 'c', 'd']) await clickRailWatch(pane, name)
  expect(store.lastView().sideBySide?.tiles).toHaveLength(4)
})

it('restores tiles from the view and migrates an old watching list', async () => {
  const { pane } = await renderRoom({
    members: ['codex\u0000a', 'claude\u0000b'],
    view: { watching: ['codex\u0000a', 'claude\u0000b'] as SessionKey[] },
  })
  expect(pane.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(2)
})

it('Watch places members on Side by side tiles with their identities', async () => {
  paneWidth(1400)
  const { store } = rig()
  await render(store)

  /* Every member offers to be watched, before anything is on screen and
     after. The verb used to appear only once a member was already up, on the
     theory that with nothing there is nothing to sit beside — true of the
     *second* column and false of the first, so a person who wanted two members
     up had to open one the ordinary way and then discover a control that had
     not existed a moment earlier.

     Named by its label rather than by its glyph: the roster's own "add an
     agent" control is a `+` too, and matching on the character made this pass
     for the wrong reason and then fail for another wrong one. */
  expect(memberList().querySelectorAll('button[title^="Actions for "]')).toHaveLength(2)

  // Each row can be watched directly; Open remains a separate verb.
  await clickRailWatch(container, 'Opus')

  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(1)
  await clickRailWatch(container, 'Codex')
  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(2)
  expect(row('Codex').getAttribute('aria-label')).toContain('API migration')
  expect(container.querySelector('[data-slot="side-by-side-tile"] header')?.textContent).toContain('Opus')
})

it('marks a queued user copy on only its recipient tile', async () => {
  paneWidth(1400)
  const { store } = rig(undefined, undefined, {
    channel: [{
      id: 'queued-copy', at: 10, kind: 'message', from: { kind: 'user' },
      to: { runtime: runtimeId('codex'), sessionId: sessionId('c1'), nickname: 'Codex', title: 'API migration' },
      text: 'Compare the retry budget', state: 'queued', reason: null, envelope: null,
    }],
  })
  await render(store)
  await clickRailWatch(container, 'Codex')
  await clickRailWatch(container, 'Opus')
  const tiles = [...container.querySelectorAll('[data-slot="side-by-side-tile"]')]
  expect(tiles[0]?.querySelector('header [title="Queued — next after this turn"]')?.textContent).toBe('Queued')
  expect(tiles[1]?.querySelector('header [title="Queued — next after this turn"]')).toBeNull()
  const teams = store.getSnapshot().teams as Map<string, TeamState>
  const team = teams.get(ROOM)!
  teams.set(ROOM, { ...team, channel: team.channel.map(one => one.kind === 'message' ? { ...one, state: 'delivered' } : one) })
  await render(store)
  expect(container.querySelector('header [title="Queued — next after this turn"]')).toBeNull()
})

it('a tile can be taken off the grid without closing its conversation', async () => {
  paneWidth(1400)
  const { store } = rig()
  await render(store)
  await clickRailWatch(container, 'Codex')
  const actions = container.querySelector<HTMLButtonElement>('button[aria-label="Codex actions"]')!
  clickElement(actions)
  const menu = document.body.querySelector<HTMLElement>('[role="menu"]')!
  const takeOff = [...menu.querySelectorAll<HTMLElement>('*')].find((one) => one.textContent?.trim() === 'Take off the grid')!
  clickElement(takeOff)
  expect(container.querySelector('[data-slot="side-by-side-tile"]')).toBeNull()
  const sideBySide = row('Side by side')
  expect(sideBySide.getAttribute('aria-selected')).not.toBe('true')
  expect(sideBySide.querySelector('[data-slot="list-row-subtitle"]')).toBeNull()
  expect(store.getSnapshot().sessions.has(sessionKey('codex', 'c1'))).toBe(true)
})

/**
 * A narrow pane changes what is displayed, not which tiles are kept.
 */
it('keeps every watched tile in the view when the room is narrow', async () => {
  paneWidth(500)
  const { store } = rig()
  await render(store)

  const watch = (name: string) => watchAction(name)
  memberList()
  await clickRailWatch(container, 'API migration')
  memberList()
  await clickRailWatch(container, 'Opus')
  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(2)
  expect(container.querySelectorAll('[data-slot="side-by-side-tile"][data-hidden]')).toHaveLength(1)
})

/**
 * The columns are the view's, not the pane's.
 *
 * The middle is a slot: opening a conversation replaces the room and unmounts
 * it. While what-is-being-watched lived in component state, two columns
 * arranged on purpose were thrown away by the next click, and Back — which
 * exists so the slot does not lose your place — handed back an empty room.
 */
it('opens the tiles stored in the room view', async () => {
  paneWidth(1400)
  const { store } = rig()
  const scope = {
    area: 'main' as const,
    id: 'pane-1',
    view: {
      kind: 'room' as const,
      room: ROOM,
      framePage: 'room' as const,
      sideBySide: { tiles: [sessionKey('codex', 'c1'), sessionKey('claude', 'k1')] },
    },
  }
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <MountProvider scope={scope}>
          <TeamTest room={ROOM} />
        </MountProvider>
      </StoreProvider>,
    )
  })
  await act(async () => { await Promise.resolve() })

  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(2)
  expect(row('Codex').getAttribute('aria-label')).toContain('API migration')
})

it('clears the old watching field once and writes the grid to the room view', async () => {
  const { store } = rig()
  const setRoomWatching = vi.fn()
  const setRoomSideBySide = vi.fn()
  const withWriter = { ...store, setRoomWatching, setRoomSideBySide } as unknown as AppStore
  const scope = { area: 'main' as const, id: 'pane-1', view: { kind: 'room' as const, room: ROOM } }
  await act(async () => {
    root.render(
      <StoreProvider store={withWriter}>
        <MountProvider scope={scope}>
          <TeamTest room={ROOM} />
        </MountProvider>
      </StoreProvider>,
    )
  })
  await act(async () => { await Promise.resolve() })

  const watch = watchAction('API migration')
  act(() => watch.click())
  expect(setRoomWatching).toHaveBeenCalledTimes(1)
  expect(setRoomWatching).toHaveBeenCalledWith('pane-1', [])
  expect(setRoomSideBySide).toHaveBeenLastCalledWith('pane-1', expect.objectContaining({ tiles: [sessionKey('codex', 'c1')] }))
})

/**

 * Holding the reader's place is only half of it.
 *
 * A chat that yanks the reader to the floor takes away the line they were
 * reading; a chat that holds them there in silence hides the answer to the
 * question they asked two minutes ago. The count is what makes staying put a
 * decision rather than a failure to notice.
 */
it('pages a long channel without mounting older Markdown, losing new arrivals, or omitting the first speaker', async () => {
  const channel: TeamState['channel'] = Array.from({ length: 145 }, (_, index) => ({
    id: `history-${index}`, at: index, kind: 'message', from: { kind: 'user' },
    text: `Update ${index}`, state: 'delivered',
  }))
  const { store, says } = rig(undefined, undefined, { channel })
  await render(store)
  await pickTeamPage('Chat')
  const stream = container.querySelector<HTMLElement>('[data-slot="room-stream"]')!
  const messages = () => [...stream.querySelectorAll('[data-channel="message"]')]
  const first = () => messages()[0]!.querySelector('[data-slot="channel-body"]')!.textContent?.trim()
  const click = (label: string) => {
    const button = [...container.querySelectorAll('button')].find(one => one.textContent === label)
    expect(button, label).toBeDefined()
    act(() => button!.click())
  }
  expect(messages()).toHaveLength(80)
  expect(first()).toBe('Update 65')
  expect(messages()[0]!.querySelector('[data-slot="channel-sender"]')?.textContent).toBe('You')
  click('Show 40 earlier updates')
  expect(first()).toBe('Update 25')
  expect(messages()).toHaveLength(80)
  await says('A new delivery while reading')
  expect(first()).toBe('Update 25')
  click('Show 25 earlier updates')
  expect(first()).toBe('Update 0')
  click('Show 40 later updates')
  expect(first()).toBe('Update 40')
  click('1 new message')
  expect(first()).toBe('Update 66')
  expect(messages().at(-1)!.textContent).toContain('A new delivery while reading')
  expect(messages()).toHaveLength(80)
})

it('holds the reader’s place when new things are said, and says how many', async () => {
  const { store, says } = rig()
  await render(store)
  await act(async () => row('Chat').click())

  const stream = container.querySelector('[data-slot="room-stream"]') as HTMLDivElement
  /* jsdom lays nothing out, so the scroll geometry is supplied: 600px above
     the floor of a 1000px stream, which is what "reading something" looks
     like. */
  Object.defineProperty(stream, 'scrollHeight', { value: 1000, configurable: true })
  Object.defineProperty(stream, 'clientHeight', { value: 400, configurable: true })
  stream.scrollTop = 0
  act(() => stream.dispatchEvent(new Event('scroll', { bubbles: true })))

  await says('the gateway tests are green')
  expect(container.textContent).toContain('1 new message')

  await says('and the migration landed')
  expect(container.textContent).toContain('2 new messages')

  const back = [...container.querySelectorAll('button')].find((one) =>
    one.textContent?.includes('new messages'),
  )
  if (!back) throw new Error('no way back to the floor')
  act(() => back.click())
  expect(container.textContent).not.toContain('new messages')
})

it('keeps the end in sight when the box under it grows, and the lines of a reader a little over it', async () => {
  const seen = new Map<Element, () => void>()
  vi.stubGlobal('ResizeObserver', class { constructor(private readonly report: () => void) {} observe(on: Element) { seen.set(on, this.report) } unobserve() {} disconnect() {} })
  const { store } = rig()
  await render(store)
  await act(async () => row('Chat').click())
  const stream = container.querySelector('[data-slot="room-stream"]') as HTMLDivElement
  Object.defineProperty(stream, 'scrollHeight', { value: 1000, configurable: true })
  Object.defineProperty(stream, 'clientHeight', { value: 400, configurable: true })
  const read = (top: number) => { stream.scrollTop = top; act(() => stream.dispatchEvent(new Event('scroll', { bubbles: true }))); act(() => seen.get(stream)!()); return stream.scrollTop }
  expect(read(600)).toBe(1000)
  expect(read(550)).toBe(550)
  vi.unstubAllGlobals()
})

/**
 * A room with no board at all must not spin.
 *
 * `team?.channel ?? []` minted a new array on every render, `readChannel`
 * memoised on it, the effect that follows the floor re-ran on the fresh rows,
 * and it wrote a new `behind` object — which rendered again. A room opened on
 * a project that has no board sat at 100% of a core doing nothing, and the
 * failing roster request is what put people there.
 */
it('does not spin on a project that has no board', async () => {
  const { store } = rig()
  ;(store.teamPeers as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('the host is gone'))

  /* Renders are counted rather than timed: a loop is not "slow", it is
     unbounded, and a timer would only report that the machine was busy.
     `useSyncExternalStore` reads the snapshot on every render, so counting
     those reads counts renders — a settled tree does none.

     The counter goes in *before* the first render and throws at a ceiling,
     rather than asserting a total afterwards. A cascade of effects saturates
     the microtask queue, so with the bug present nothing downstream of it ever
     runs: not the sleep below, not vitest's own per-test timeout. Reading the
     count after the fact meant the worker hung and had to be killed from
     outside, which is a red run with no name on it. Throwing from inside the
     cascade stops it where it happens and fails this test by name. */
  let reads = 0
  const real = store.getSnapshot.bind(store)
  /* A runaway is thousands, not a hundred. A settled room reads the snapshot
     about 110 times (the notice hosts register, then measure, before the tree
     is still); the bound is far enough above that to be a ceiling on a loop. */
  const CEILING = 200
  ;(store as { getSnapshot: () => unknown }).getSnapshot = () => {
    reads += 1
    if (reads > CEILING) {
      throw new Error(`the room re-rendered ${reads} times on a project with no board`)
    }
    return real()
  }

  // A workspace the host has never made a board for: `teams` has no entry.
  await render(store, '/elsewhere')
  await act(async () => row('Chat').click())
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200))
  })

  expect(reads).toBeLessThan(CEILING)
  // And it settled saying the honest empty thing rather than nothing at all.
  expect(container.textContent).toContain('Nothing said yet')
  expect(container.querySelector('[data-slot="room-stream"] [data-slot="empty-state"]')?.getAttribute('data-variant')).toBe('inline')
  expect(container.textContent).not.toContain('Signals — a claim, a completion — land here too.')
})

/**
 * The rail's zero-state is a claim about the room, so silence must not make it.
 *
 * A failed roster request used to empty the roster, and the rail then said —
 * in a full sentence — that there were no conversations in a project that had
 * two of them a second earlier. Nothing is said about who is here until the
 * host has said something.
 */
it('says nothing about the roster when the request for it fails', async () => {
  const { store } = rig()
  ;(store.teamPeers as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('the host is gone'))
  await render(store)

  const text = container.textContent ?? ''
  expect(text).not.toContain('No conversations in this project yet')
  expect(text).not.toContain('not attached to their agents')
  /* And the head does not invent a count it was never given. `0 here` from a
     failed request is the same sentence as `0 here` from an empty room, and
     only one of them is true — so neither is drawn. What the board knows, the
     board still says. */
  expect(text).not.toContain('0 here')
  expect(text).not.toContain('2 here')
  expect(text).not.toContain('1 working')
  // What the board knows, the board still says.
  act(()=>row('Board').click()); await act(async()=>{})
  expect(container.querySelector('[data-slot="board-column"]')).not.toBeNull()
})

it('matches sessions running in the project using Windows-style paths (#664)', async () => {
  const winRoot = 'C:\\repo\\project'
  const winCwd = 'c:\\Repo\\Project\\sub'
  const session = {
    id: 'c1',
    runtime: 'codex',
    title: 'API migration',
    cwd: winCwd,
    status: { type: 'idle' },
    turns: [],
  } as unknown as Session
  const { store } = rig([CODEX], undefined, { root: winRoot })
  const snapshot = {
    ...store.getSnapshot(),
    sessions: new Map([[sessionKey('codex', 'c1'), session]]),
  }
  const customStore = { ...store, getSnapshot: () => snapshot } as unknown as AppStore
  await render(customStore)

  const text = container.textContent ?? ''
  expect(memberList().querySelectorAll('[data-slot="list-row"]')).toHaveLength(1)
})

/**
 * A room is a room *for a project*, and almost everything it holds is about
 * that project.
 *
 * Which conversations are being watched, the roster filter, a half-written
 * message and who it was addressed to, how far behind the reader is. None of
 * it is a prop, so pointing the same pane at another project carried all of it
 * across: Room A's conversation still drawn as a column under Room B's name —
 * and then written back into Room B's `watching`, where the next launch would
 * read it as its own.
 *
 * The fix is at the mount site, and so is the test: `RoomView` keys the pane by
 * the room, because a list of things to clear on a change is a list somebody
 * has to remember to add to, and the two found here were found one at a time.
 * By room rather than by root, which is the same fix one notch finer — two
 * rooms in one project are exactly the pair a root key cannot tell apart, and
 * they are the ordinary case now.
 */
it('starts a different room fresh, rather than wearing the last one’s', async () => {
  paneWidth(1400)
  const { store } = rig()
  const Room = views.get('room')?.component
  if (!Room) throw new Error('the room view is not registered')

  const mount = (room: string, tiles: readonly SessionKey[]) => ({
    area: 'main' as const,
    id: 'pane-1',
    view: { kind: 'room' as const, room, framePage: 'room' as const, sideBySide: { tiles } },
  })

  // Room A, showing one of its conversations as a tile.
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <MountProvider scope={mount(ROOM, [sessionKey('codex', 'c1')])}>
          <Room />
        </MountProvider>
      </StoreProvider>,
    )
  })
  await act(async () => {})
  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(1)

  /* The same pane id, pointed at another room *in the same project* — the
     case a root key was blind to. Without the key React keeps the instance
     and its state, so Room A's column survived into Room B. */
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <MountProvider scope={mount('room-2', [])}>
          <Room />
        </MountProvider>
      </StoreProvider>,
    )
  })
  await act(async () => {})

  expect(container.querySelector('[data-slot="side-by-side-tile"]')).toBeNull()
  expect(container.textContent).not.toContain('conversation for')
})

/**
 * A roster belongs to the room it was fetched for.
 *
 * This pane is reused when it is pointed at another room, so state about the
 * last one is read under the new one's name. Harmless while a failed request
 * emptied the roster; the moment failure started *preserving* it, Room B wore
 * Room A's agents, its head count and its recipient menu.
 */
it('a half-written message does not follow you into the next room', async () => {
  const { store } = rig()
  await render(store)
  await act(async () => row('Chat').click())

  const box = container.querySelector('textarea') as HTMLTextAreaElement
  act(() => type(box, 'not for this room'))
  act(() => box.focus())
  box.setSelectionRange(4, 9, 'backward')
  act(() => box.blur())
  expect((container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('not for this room')

  /* The same pane, pointed at a different room. The audience prunes itself
     against the new roster either way — but the words would have come along,
     one keystroke from being sent to people they were never written for. */
  await render(store, '/other')
  await act(async () => row('Chat').click())
  const nextBox = container.querySelector('textarea') as HTMLTextAreaElement
  expect(nextBox.value).toBe('')
  expect([nextBox.selectionStart, nextBox.selectionEnd, nextBox.selectionDirection]).toEqual([0, 0, 'none'])
})

it('never wears the last room’s roster under this room’s name', async () => {
  const { store } = rig()
  await render(store)
  await act(async () => row('Chat').click())
  expect(memberList().querySelectorAll('[data-slot="list-row"]')).toHaveLength(2)
  expect(row('Codex').getAttribute('aria-label')).toContain('API migration')

  // The same pane, pointed somewhere else, whose roster request fails.
  ;(store.teamPeers as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('the host is gone'))
  await render(store, '/other')
  await act(async () => row('Chat').click())

  const text = container.textContent ?? ''
  expect(text).not.toContain('API migration')
  expect(text).not.toContain('Opus')
  expect(text).not.toContain('2 here')
  // And the audience menu is not offering the other project's conversations.
  act(() => audience().click())
  const menu = document.body.querySelector('[role="menu"]')?.textContent ?? ''
  expect(menu).not.toContain('API migration')
  expect(menu).not.toContain('Opus')
  /* A roster that never arrived is not an empty room, and only one of those
     two is a claim this surface may make on the host's behalf. */
  expect(menu).toContain('Loading the Team’s members')
})

/**
 * The pill counts what the reader will see, and calls it what it is.
 *
 * It counted raw channel entries. A post to everyone is stored once per
 * recipient and drawn once, so one sentence to two agents said "2 new
 * messages" over one new row — and a signal, which is an entry too, was
 * counted as a message. Both are the same mistake: counting the record instead
 * of the reading.
 */
it('counts one broadcast once, and does not call a signal a message', async () => {
  const { store, broadcasts, signals } = rig()
  await render(store)
  await act(async () => row('Chat').click())

  const stream = container.querySelector('[data-slot="room-stream"]') as HTMLDivElement
  Object.defineProperty(stream, 'scrollHeight', { value: 1000, configurable: true })
  Object.defineProperty(stream, 'clientHeight', { value: 400, configurable: true })
  stream.scrollTop = 0
  act(() => stream.dispatchEvent(new Event('scroll', { bubbles: true })))

  // Two stored entries, one thing said.
  await broadcasts('ship it when the gate is green')
  expect(container.textContent).toContain('1 new message')
  expect(container.textContent).not.toContain('2 new')

  // A claim is not a message, so the batch stops calling itself one.
  await signals()
  expect(container.textContent).toContain('2 new updates')
  expect(container.textContent).not.toContain('2 new messages')
})

/**
 * The roster answers "is anything running" without anything being opened.
 *
 * The old row spent its one grey line joining three facts with a middle dot
 * and then truncated, so whether an agent was mid-turn survived only when it
 * happened to be the shortest of the three. It is a light now. The head used
 * to count the same fact beside two others ("1 working · 2 here · 1
 * claimed"); it keeps one — who is here — since who is working is the
 * thread's own live line and what is claimed is the board's.
 */
it('says which members are working on their rows, and keeps one presence fact in the head', async () => {
  const { store } = rig()
  await render(store)

  const bar = container.querySelector('header')!
  expect(memberList().querySelectorAll('[data-slot="list-row"]')).toHaveLength(2)
  expect(bar.textContent).not.toContain('working')
  expect(bar.textContent).not.toContain('claimed')
  /* Read as text first: that is the half that has to be right for a reader who
     cannot see a ring turn. */
  expect(row('API migration').textContent).toContain('Working')
  expect(row('Opus').textContent).not.toContain('working')
  const mark = (name: string): Element => row(name).querySelector('[data-slot="state-mark"]')!
  expect([mark('API migration').textContent, mark('API migration').getAttribute('data-state')]).toEqual(['Working', 'working'])
  expect(row('API migration').getAttribute('aria-label')).toContain('#1 Migrate auth callers')
  expect(mark('Opus').getAttribute('data-state')).toBe('quiet')
  // The room's top row is the window's bar, as a header.
  expect(bar.getAttribute('data-slot')).toBe('bar')
})

/**
 * Watching beside is one verb, and a verb that appears and disappears is a
 * verb nobody learns.
 *
 * It used to be drawn only once a member was already up, on the theory that
 * with nothing on screen there is nothing to sit beside — which is true of the
 * second column and false of the first.
 */
it('offers Watch in every Seat’s actions before anything is being watched', async () => {
  const { store } = rig()
  await render(store)
  for (const name of ['Codex', 'Opus']) {
    const watch = watchAction(name)
    expect(watch.getAttribute('aria-disabled')).not.toBe('true')
    act(() => row(name).querySelector<HTMLButtonElement>('button[title^="Actions for "]')!.click())
  }
  await clickRailWatch(container, 'Opus')
  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(1)
})

/**
 * A member that advertises the board and never touches it.
 *
 * The rail's "cannot take jobs" chip reads `capabilities.pluginTools`, which is
 * the runtime's claim about itself. A real member advertised the tools, listed
 * them back accurately when asked, and could not invoke one — so the chip built
 * for exactly that case stayed silent and the board simply looked unpopular.
 */
it('says when a member has not used the board, once there is something to take', async () => {
  const idle: TeamPeerInfo = { ...CLAUDE, usedBoard: false }
  const busyOne: TeamPeerInfo = { ...CODEX, usedBoard: true }
  const { store } = rig([busyOne, idle])
  await render(store)

  expect(row('Opus').getAttribute('aria-label')).toContain('has not used the board')
  expect(row('Codex').getAttribute('aria-label')).not.toContain('has not used the board')
})

it('says the board caution once, for the group, when every agent shown would carry it', async () => {
  // One open card and nobody on it: both members are equally idle on the board.
  const open = state.intents.filter((one) => one.state === 'open')
  const { store } = rig([{ ...CODEX, usedBoard: false }, { ...CLAUDE, usedBoard: false }], undefined, { intents: open })
  await render(store)

  expect(memberList().textContent).toContain('None of these agents has used the board yet.')
  expect(row('Opus').getAttribute('aria-label')).not.toContain('has not used the board')
  expect(row('Codex').getAttribute('aria-label')).not.toContain('has not used the board')
})

it('the shared caution leaves each member\u2019s own card saying it', async () => {
  // The rail says it once; the card is read one member at a time, so it keeps it.
  const open = state.intents.filter((one) => one.state === 'open')
  const { store } = rig([{ ...CODEX, usedBoard: false }, { ...CLAUDE, usedBoard: false }], undefined, { intents: open })
  await render(store)
  expect(row('Opus').getAttribute('aria-label')).not.toContain('has not used the board')
  // The row is the card's trigger: hovering it opens the member's card.
  const target = row('Opus')
  const trigger = target.closest('[data-slot="hover-card-trigger"]') ?? target.querySelector('[data-slot="hover-card-trigger"]') ?? target
  await act(async () => {
    trigger.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
    trigger.dispatchEvent(new MouseEvent('mouseenter'))
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1000)) })
  const card = document.body.querySelector('[data-popup-kind="info-card"]')
  expect(card, 'the member card opened').not.toBeNull()
  expect(card!.textContent).toContain('Reachable, but has taken nothing from the board this run.')
})

it('shows the claimed task rather than “has not used the board” when a member holds a claim (#375)', async () => {
  // A member that has not used the board this run (e.g. after restart), but holds a claimed intent on the board
  const onClaim: TeamPeerInfo = { ...CODEX, usedBoard: false }
  const { store } = rig([onClaim, CLAUDE])
  await render(store)

  expect(row('Codex').getAttribute('aria-label')).toContain('#1')
  expect(row('Codex').getAttribute('aria-label')).toContain('Migrate auth callers')
  expect(row('Codex').getAttribute('aria-label')).not.toContain('has not used the board')
})

it('says nothing about board use while the board is empty', async () => {
  // Nothing has been asked of anyone, so nobody has failed to answer.
  const { store } = rig([{ ...CODEX, usedBoard: false }], undefined, { intents: [], channel: [] })
  await render(store)
  expect(container.textContent).not.toContain('has not used the board')
})

/**
 * The room's one top row.
 *
 * It replaced three stacked bars: the pane's strip printing `Room — <name>`,
 * the rail's head printing `<name>` again under it, and the chat's head
 * printing back the rail row that had just been pressed. Each of the four
 * claims below is one of the things that were true of that arrangement and
 * must not become true again.
 */
it('has Together and Split first in More when the bar has no room for them, and says which is on', async () => {
  const wide: Record<string, number> = { 'data-topbar-title': 180, 'data-bar-views': 190, 'data-bar-act': 100, 'data-topbar-full-tools': 200 }
  const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, this.dataset.slot === 'top-bar' ? 456 : Object.entries(wide).find(([name]) => this.hasAttribute(name) && !this.hidden)?.[1] ?? 0, 28)
  })
  try {
    const { store } = rig()
    await render(store)
    const chat = [...container.querySelectorAll<HTMLElement>('[data-bar-tab]')].find(one => one.dataset.barTab === 'room')!
    await act(async () => chat.click())
    expect(container.querySelector('[data-topbar="acts"] button')).toBeNull()
    await act(async () => container.querySelector<HTMLButtonElement>('[data-topbar="more"] button')!.click())
    const rows = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]')]
    expect(rows.slice(0, 2).map(row => row.textContent)).toEqual(['Together', 'Split'])
    expect(rows.slice(0, 2).map(row => row.getAttribute('aria-checked'))).toEqual(['true', 'false'])
  } finally { bounds.mockRestore() }
})

it('names the room once, on a row that is also the window’s handle', async () => {
  const { store } = rig()
  await render(store)

  const bar = container.querySelector('header')
  if (!bar) throw new Error('no top row')
  // The room's name, its live counts and the switch, all on one row.
  expect(bar.textContent).toContain('Checkout rewrite')
  expect(memberList().querySelectorAll('[data-slot="list-row"]')).toHaveLength(2)
  const toggle = bar.querySelector('button[title="More"]')
  expect(toggle, 'the messaging toggle is on this row').not.toBeNull()
  // Said once, by the bar: the name with its menu, then the Team's views. The
  // name used to be printed by a title over the tabs as well, and before that
  // by a strip above and the rail head below it.
  const named = container.textContent?.split('Checkout rewrite').length ?? 1
  expect(named - 1, 'the bar names the room').toBe(1)
  // A top row moves the window, like the conversation's header and the
  // sidebar's title bar. Read as a class rather than a computed style: the
  // property is Electron's and jsdom has never heard of it.
  expect(bar.className).toContain('hd-drag')
  // And its controls opt back out, or the press is eaten by the drag.
  expect(toggle?.closest('.hd-no-drag'), 'the switch is out of the drag region').not.toBeNull()
})

/**
 * A Goal or room page used to stack two headers: a `subject heading` naming the
 * Goal, its state and its full folder — the folder run across two visible
 * lines — directly over this row naming the room again with its own facts.
 * Redesigned into the one row above: this pins that the page now renders
 * exactly one `<header>`, that it names the Goal once, and that no absolute
 * folder path ever appears as visible text — the project's own short name is
 * what shows, and its home-shortened path is one hover away.
 */
it('renders exactly one header, naming the Goal once, with the project’s short name and no absolute path as visible text', async () => {
  const { store } = rig(undefined, undefined, { root: '/work/widgets' }, GOAL)
  // `useSyncExternalStore` needs a stable reference back for an unchanged
  // snapshot, so this is computed once rather than on every read.
  const withHome = { ...store.getSnapshot(), home: '/work' }
  Object.assign(store, { getSnapshot: () => withHome })
  await render(store)

  const headers = container.querySelectorAll('header')
  expect(headers.length, 'exactly one header').toBe(1)
  const bar = headers[0]!
  expect(container.textContent?.split('Checkout rewrite').length ?? 1, 'named by the bar').toBe(2)
  // The state, on the header's own line, as a chip.
  expect(bar.querySelector('[data-slot="dot"]')?.getAttribute('aria-label')).toBe('Running')
  // The project's short name is visible; its absolute path is not, anywhere.
  expect(bar.querySelector('[data-topbar-title] [data-slot="text"]')?.textContent).toBe('Checkout rewrite')
  expect(container.textContent).not.toContain('/work/widgets')
  const projectMark = bar
  expect(projectMark?.querySelectorAll('[data-work-tool]')).toHaveLength(4)
})

it('a trigger Goal is named by its subject, with source and URL in persistent Details', async () => {
  const goal = { ...GOAL, goal: { ...GOAL.goal, sentence: 'Issue #43, from trigger triage-issue', origin: { kind: 'trigger', trigger: 'triage-issue', event: 'e1' } } } as GoalView
  const { store } = rig(undefined, undefined, {}, goal)
  const triggerGoal = vi.fn(async () => ({ goal: ROOM, trigger: 'triage-issue', source: 'issue' as const,
    label: 'from issue #43', url: 'https://github.com/acme/widgets/issues/43', budget: null, waits: [] }))
  Object.assign(store, { triggerGoal })
  await render(store)
  const bar = container.querySelector('[data-slot="top-bar"]')!
  expect(bar.querySelector('[data-topbar-title] [data-slot="text"]')?.textContent).toBe('Issue #43')
  expect(bar.textContent).not.toContain('triage-issue')
  expect(teamFact('Trigger')?.textContent).toContain('Issue #43')
  expect(teamFact('Trigger')?.querySelector('button')?.textContent).toBe('Open')
  expect(triggerGoal).toHaveBeenCalledWith(ROOM)
})

/**
 * One chip, one vocabulary: `FlowRunStatus` used to draw a second chip in
 * the body, in different words, that never actually disagreed with this
 * one. A pending approval for any member of the room pulses it — the same
 * fact the composer's own approval card and the room's live line both read.
 */
it('the header\'s one state chip reads "Needs you" and pulses while a member\'s approval is pending', async () => {
  const { store } = rig(undefined, undefined, {}, GOAL)
  const withApproval = {
    ...store.getSnapshot(),
    approvals: [{ key: sessionKey('codex', 'c1'), approval: { id: 'a1', type: 'command', kind: 'shell', command: 'ls -la', cwd: '/repo' } }] as never,
  }
  Object.assign(store, { getSnapshot: () => withApproval })
  await render(store)

  const bar = container.querySelector('header')!
  const chip = bar.querySelector('[data-slot="dot"][aria-label="Needs you"]')
  expect(chip, 'the one state chip reads Needs you').toBeTruthy()
  expect(chip?.hasAttribute('data-pulse'), 'and it pulses').toBe(true)
})

/**
 * A Seat's usage-limit card is a card that needs the person like any other
 * (#2317): while it waits for an answer the run reads "Needs you", never
 * "Running", and the Seat's own row says the same rather than "Idle".
 */
it('reads "Needs you" while a Seat\'s usage-limit card waits for an answer, and not once it has one', async () => {
  const { store } = rig(undefined, undefined, {}, GOAL)
  const key = sessionKey('codex', 'c1')
  const incident = (state: string) => new Map([[String(key), { incidentId: 'i1', runtime: 'codex', sessionId: 'c1', owner: 'seat', state, cause: 'limit', from: {}, openedAt: 0, choices: { wait: true }, others: [], alwaysScope: 'desk' }]])
  const asked = { ...store.getSnapshot(), seatCarryOn: incident('asked') as never }
  Object.assign(store, { getSnapshot: () => asked })
  await render(store)
  expect(container.querySelector('header [data-slot="dot"][aria-label="Needs you"]'), 'the run waits on the card').toBeTruthy()

  const waiting = { ...store.getSnapshot(), seatCarryOn: incident('waiting-reset') as never }
  Object.assign(store, { getSnapshot: () => waiting })
  await render(store)
  expect(container.querySelector('header [data-slot="dot"][aria-label="Needs you"]'), 'a wait for the reset waits on the clock, not the person').toBeNull()
})

/**
 * The thread's own tail, at the room's default (plain-chat) view: one live
 * line, naming whoever is on it and for how long — or what it is waiting on
 * a person for, which outranks merely working (the header's own rule,
 * repeated here for the one line under the chat that reads the same fact).
 */
it("the Chat queue names its working count without repeating a generic working clock", async () => {
  // The default rig's Codex session is already `status: 'active'`, so the
  // roster already reads it as busy; a turn is what the elapsed reading
  // needs, and this session starts with none.
  const { store } = rig()
  const base = store.getSnapshot()
  const withTurn = {
    ...base,
    sessions: new Map(base.sessions).set(sessionKey('codex', 'c1'), {
      ...base.sessions.get(sessionKey('codex', 'c1')),
      turns: [{ id: 't1', status: 'inProgress', startedAt: Date.now() - 42_000, items: [] }],
    } as never),
  }
  Object.assign(store, { getSnapshot: () => withTurn })
  await render(store)
  await act(async () => row('Chat').click())
  // At rest the box leaves the tail to who is working; opened, it says when a message goes.
  act(() => container.querySelector<HTMLElement>('[data-slot="composer"]')!.click())

  expect(container.querySelector('[data-slot="room-live-line"]')).toBeNull()
  expect(container.querySelector('[data-slot="room-composer-notice"]')?.textContent).toContain('1 agent working')
})

/**
 * The tail under the chat speaks in one voice: who is working and what
 * sending will do are both the transcript's live line, in its one box, size
 * and ink — not a 14px line over a 12px one.
 */
it("keeps a concise unboxed queue notice beside the live status in the composer tail", async () => {
  const { store } = rig()
  await render(store)
  await act(async () => row('Chat').click())
  // At rest the box leaves the tail to who is working; opened, it says when a message goes.
  act(() => container.querySelector<HTMLElement>('[data-slot="composer"]')!.click())
  const line = container.querySelector<HTMLElement>('[data-slot="room-live-line"]')
  const notice = container.querySelector<HTMLElement>('[data-slot="room-composer-notice"]')
  const tail = container.querySelector('[data-slot="composer-tail"]')
  expect(line).toBeNull()
  expect(tail?.getAttribute('data-variant')).toBe('plain')
  expect(tail?.contains(notice)).toBe(true)
  expect(notice?.textContent).toContain('1 agent working · Their copy sends after the turn')
  expect(notice?.getAttribute('aria-live')).toBe('polite')
  expect(notice?.hasAttribute('data-settled')).toBe(false)
  // A copy that waits is not a warning: it is the live line's own muted ink.
  expect(notice?.querySelector('[data-tone]')).toBeNull()
  // One part draws both, so their box is one box.
  expect(notice?.className).not.toBe(line?.className)
})

/**
 * The clock ticks every second and the live region must not: a screen reader
 * would read it out once a second. Only who is working is announced, when
 * that changes; the elapsed reading sits beside the region.
 */
it("the concise Chat queue does not reannounce elapsed seconds", async () => {
  const { store } = rig()
  const base = store.getSnapshot()
  const withTurn = {
    ...base,
    sessions: new Map(base.sessions).set(sessionKey('codex', 'c1'), {
      ...base.sessions.get(sessionKey('codex', 'c1')),
      turns: [{ id: 't1', status: 'inProgress', startedAt: Date.now() - 42_000, items: [] }],
    } as never),
  }
  Object.assign(store, { getSnapshot: () => withTurn })
  await render(store)
  await act(async () => row('Chat').click())
  // At rest the box leaves the tail to who is working; opened, it says when a message goes.
  act(() => container.querySelector<HTMLElement>('[data-slot="composer"]')!.click())

  const live = container.querySelector('[data-slot="room-composer-notice"]')!
  expect(live.getAttribute('aria-live')).toBe('polite')
  const before = live.textContent
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_100)) })
  expect(live.textContent, 'unchanged queue status stays quiet').toBe(before)
  expect(container.querySelector('[data-slot="room-live-line"]')).toBeNull()
})

it("the Chat request identifies its requester without a repeated approval live line", async () => {
  const { store } = rig()
  const withApproval = {
    ...store.getSnapshot(),
    approvals: [{ key: sessionKey('codex', 'c1'), approval: { id: 'a1', type: 'command', kind: 'shell', command: 'ls -la', cwd: '/repo' } }] as never,
  }
  Object.assign(store, { getSnapshot: () => withApproval })
  await render(store)
  await act(async () => row('Chat').click())

  expect(container.querySelector('[data-slot="room-live-line"]')).toBeNull()
  expect(container.querySelector('[data-slot="approval-card"]')?.textContent).toContain('Codex')
  expect(row('Chat').querySelector('[data-slot="dot"][data-pulse]')).not.toBeNull()
})

/** More than one member holding a question is a count, not a fact the line drops (#917). */
it("the Chat badge counts every waiting member while the request identifies its requester", async () => {
  const { store } = rig()
  const withApprovals = {
    ...store.getSnapshot(),
    approvals: [
      { key: sessionKey('codex', 'c1'), approval: { id: 'a1', type: 'command', kind: 'shell', command: 'ls -la', cwd: '/repo' } },
      { key: sessionKey('claude', 'k1'), approval: { id: 'a2', type: 'command', kind: 'shell', command: 'rm -rf tmp', cwd: '/repo' } },
    ] as never,
  }
  Object.assign(store, { getSnapshot: () => withApprovals })
  await render(store)
  act(() => row('Chat').click())
  await act(async () => {})

  expect(container.querySelector('[data-slot="room-live-line"]')).toBeNull()
  expect(row('Chat').textContent).toBe('Chat2')
  expect(container.querySelector('[data-slot="approval-card"]')?.textContent).toContain('Codex')
})

it('keeps a running idle Run’s waiting reason in the production Overview', async () => {
  const reason = 'waiting for recorded evidence for round 2'
  const execution: FlowExecution = {
    version: 2, id: 'run-1', goal: ROOM, document: FLOW_DOCUMENT, state: 'running',
    rounds: [], operations: [], legacyRun: null, reason,
  }
  const { store } = rig([CLAUDE], undefined, { intents: [] }, GOAL, new Map([[execution.id, execution]]))
  await render(store)
  const run = container.querySelector('[data-slot="team-overview"] [aria-label="Run"]')!
  expect(run.textContent).toContain('Waiting for recorded evidence for round 2')
  expect(run.textContent?.split('Waiting for recorded evidence for round 2')).toHaveLength(2)
})

it('keeps an unrouted settled Run’s reason once in the production Work need', async () => {
  const reason = 'Review the change (#2) answered revise; no rule continues from reviewer, so this waits for you'
  const execution: FlowExecution = {
    version: 2, id: 'run-1', goal: ROOM, document: FLOW_DOCUMENT, state: 'settled',
    rounds: [], operations: [], legacyRun: null, reason,
    end: { kind: 'unrouted', card: 2, outcome: 'revise' },
  }
  const { store } = rig([CLAUDE], undefined, { intents: [] }, GOAL, new Map([[execution.id, execution]]))
  await render(store)
  const run = container.querySelector('[data-slot="run-need"]')!
  const story = 'Run again from the first step, or decide the task yourself on the Board.'
  expect(run.textContent).toContain('A step answered “revise”, and the Flow has no next step for that answer.')
  // The host's sentence, with its card number, waits under Details.
  expect(run.textContent).not.toContain(reason)
  expect(run.textContent).toContain(story)
  expect(container.textContent?.split(story)).toHaveLength(2)
})

it('reads a retained claim as Stopping in Overview, the timeline and inspector after Stop', async () => {
  const execution: FlowExecution = {
    version: 2, id: 'run-1', goal: ROOM, document: FLOW_DOCUMENT, state: 'stopped', endedAt: 60_001, currentEndedAt: 60_001,
    rounds: [{ n: 1, role: 'writer', cards: [1], seats: [], state: 'closed', cause: 'seed', evidence: [] }],
    operations: [], legacyRun: null, reason: null,
  }
  const { store } = rig(undefined, undefined, {}, GOAL, new Map([[execution.id, execution]]))
  await render(store)
  const overview = container.querySelector('[data-slot="team-overview"] [aria-label="Run"]')!
  expect(overview.textContent).toContain('Stopping')
  expect(overview.textContent).not.toContain('is working')
  const nav = row('Run') as HTMLButtonElement
  await act(async () => nav.click())
  const card = container.querySelector<HTMLButtonElement>('[data-row="card-1-1"]')!
  expect(card.textContent).toContain('Stopping')
  expect(card.textContent).not.toMatch(/Working|so far/)
  await act(async () => card.click())
  expect(container.querySelector('[data-slot="run-inspector"]')?.textContent).toContain('Stopping')
})

/**
 * A flow a person started carries no trigger status, so its own stop reason
 * is what the live line has left to read (#917). The host's own default —
 * `stop(id, why = 'the person stopped this flow')` in flow-execution.ts — is
 * a lowercase fragment, not a sentence, so the live line reads it as one.
 */
it("names a person-started flow's own stop reason on the live line, as a proper sentence, since no trigger status carries one for it", async () => {
  const execution: FlowExecution = {
    version: 2, id: 'run-1', goal: ROOM, document: FLOW_DOCUMENT, state: 'stopped',
    rounds: [], operations: [], legacyRun: null, reason: 'the person stopped this flow',
  }
  const { store } = rig(undefined, undefined, {}, GOAL, new Map([['run-1', execution]]))
  await render(store)
  expect(container.querySelector('[data-slot="team-overview"] [data-kind="stop"]')?.textContent).toBe('The person stopped this flow')
  expect(container.querySelector('[data-slot="team-overview"] [aria-label="Run"]')?.textContent?.split('The person stopped this flow')).toHaveLength(2)
  act(() => row('Chat').click())
  await act(async () => {})

  const line = container.querySelector('[data-slot="room-live-line"]')!
  expect(line.textContent).toBe('The person stopped this flow')
  expect(line.getAttribute('data-kind')).toBe('stop')
  // A stop is a state, not motion: the live line settled, no shimmer.
  expect(line.hasAttribute('data-settled')).toBe(true)
  expect(line.querySelector('[data-slot="dot"]')).toBeNull()
})

/**
 * A run stalled on a round's Seat that would not open read "Needs you" in the
 * header and said nothing about why anywhere in the room; a card's own
 * "Give this to…" was the only way on in sight. The live line now carries the
 * run's own reason — the refusal, the siblings its round held back, the next
 * step — each line as the host wrote it.
 */
it('routes a Seat-opening refusal to Run without repeating its full reason in Overview or Chat', async () => {
  const reason = 'The Seat for card #1 could not be opened: the model is unavailable.\nNext: choose an available model, then choose Run again.'
  const execution: FlowExecution = { version: 2, id: 'run-1', goal: ROOM, document: FLOW_DOCUMENT, state: 'stalled', end: { kind: 'stalled' }, rounds: [], operations: [], legacyRun: null, reason }
  const { store } = rig(undefined, undefined, {}, GOAL, new Map([['run-1', execution]]))
  await render(store)
  expect(container.textContent).toContain(reason)
  act(() => row('Chat').click())
  await act(async () => {})
  expect(container.textContent).not.toContain(reason)
  const review = [...container.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Review stopped Run')!
  act(() => review.click())
  await act(async () => {})
  // This harness draws the Details panel open at all times; with no row chosen it holds the Run's own facts, reason included.
  const page = container.cloneNode(true) as HTMLElement
  page.querySelectorAll('[data-slot="run-inspector"]').forEach(one => one.remove())
  expect(page.textContent?.split(reason)).toHaveLength(2)
})

it('offers to continue a kept answer and disables the action with the visible refusal when its Seat is gone', async () => {
  const reason = 'The Seat for card #1 is no longer recorded, so it cannot be handed your answer. Start a new run to pick up the work.'
  const execution: FlowExecution = {
    version: 2, id: 'run-1', goal: ROOM, document: FLOW_DOCUMENT, state: 'stalled',
    rounds: [], operations: [], legacyRun: null, reason: 'Card #1: your answer could not be handed to its Seat after two attempts: it started another turn first. It is kept on this run.',
    keptAnswer: { card: 1, seat: 'seat-1', question: 'Which base branch?', answer: 'main', at: 1, canContinue: false, refusal: reason },
  }
  const { store } = rig(undefined, undefined, {}, GOAL, new Map([['run-1', execution]]))
  await render(store)
  const overviewButton = container.querySelector<HTMLButtonElement>('[data-slot="team-overview"] [data-kind="stall"] button')
  expect(overviewButton?.disabled).toBe(true)
  expect(overviewButton?.title).toBe(reason)
  act(() => row('Chat').click())
  await act(async () => {})
  const button = document.querySelector<HTMLButtonElement>('[data-kind="stall"] button')!
  expect(button.textContent).toBe('Continue with this answer')
  expect(button.disabled).toBe(true)
  expect(button.title).toBe(reason)
  expect(document.querySelector('[data-kind="stall"]')?.textContent).toContain(reason)
})

it('sends an enabled kept answer through the store verb with its run id', async () => {
  const execution: FlowExecution = {
    version: 2, id: 'run-1', goal: ROOM, document: FLOW_DOCUMENT, state: 'stalled',
    rounds: [], operations: [], legacyRun: null, reason: 'Card #1: your answer could not be handed to its Seat after two attempts: it started another turn first. It is kept on this run.',
    // A kept answer carries what was typed and the agent's labels: shown as sanitized text, like any transcript words.
    keptAnswer: { card: 1, seat: 'seat-1', question: 'Which base branch?', answer: 'main, \x1b[31mtyped\x1b[0m\x07', at: 1, canContinue: true, refusal: null },
  }
  const { store } = rig(undefined, undefined, {}, GOAL, new Map([['run-1', execution]]))
  await render(store)
  const overviewButton = container.querySelector<HTMLButtonElement>('[data-slot="team-overview"] [data-kind="stall"] button')
  expect(overviewButton).not.toBeNull()
  expect(overviewButton!.title).toBe('Sends “main, typed” to the Seat for card #1 again.')
  act(() => overviewButton!.click())
  expect(store.continueFlowAnswer).toHaveBeenCalledWith('run-1')
  vi.mocked(store.continueFlowAnswer).mockClear()
  act(() => row('Chat').click())
  await act(async () => {})
  const button = document.querySelector<HTMLButtonElement>('[data-kind="stall"] button')!
  act(() => button.click())
  expect(store.continueFlowAnswer).toHaveBeenCalledWith('run-1')
})

/**
 * A release still waiting on a Seat's turn to end names the card and the
 * Seat on a line of its own, whatever the run above it is doing (#1027;
 * review #1050 finding 3, round 3). None of the branches above ever read a
 * settled run's own `reason` at all, so before this the pending release went
 * unsaid entirely for exactly this run — its own line is the only place it
 * ever reaches the screen.
 */
it('shows a pending release’s own sentence on its own line for a settled run, whose own reason no branch above ever names', async () => {
  const note = 'Waiting for Codex’s turn to end before releasing card #1.'
  const execution: FlowExecution = {
    version: 2, id: 'run-1', goal: ROOM, document: FLOW_DOCUMENT, state: 'settled',
    rounds: [], operations: [], legacyRun: null, reason: 'no rule continues from it, so this waits for you',
    pendingReleaseNote: note,
  }
  const { store } = rig(undefined, undefined, {}, GOAL, new Map([['run-1', execution]]))
  await render(store)
  expect(container.querySelector('[data-slot="team-overview"] [data-slot="room-pending-release-line"]')?.textContent).toBe(note)
  act(() => row('Chat').click())
  await act(async () => {})

  // The primary line still says whatever it would without the pending release at all — here, the roster's own default, a member at work — and never the settled run's own reason.
  expect(container.querySelector('[data-slot="room-live-line"]')?.textContent ?? '').not.toContain('no rule continues')
  const line = container.querySelector('[data-slot="room-pending-release-line"]')!
  expect(line.textContent).toBe(note)
  expect(line.hasAttribute('data-settled')).toBe(true)
})

/**
 * A trigger-started run stopped on its own time or round budget reads the
 * trigger's own stop line, never the run's `reason` (`stopText`, above) —
 * the #1027 case the fix is for. The pending release's sentence names the
 * card and the Seat on its own line regardless, right under it.
 */
it('shows a pending release’s own sentence for a trigger-stopped run too, alongside the trigger’s own stop line', async () => {
  const note = 'Card #1 is still claimed by Codex, whose turn has not ended, so it could not be released. Stop that Seat’s turn, or release card #1 by hand.'
  const detail = 'Timed out: this Goal reached its time budget.'
  const execution: FlowExecution = {
    version: 2, id: 'run-1', goal: ROOM, document: FLOW_DOCUMENT, state: 'stopped',
    rounds: [], operations: [], legacyRun: null, reason: 'Timed out: this Goal reached its time budget.',
    pendingReleaseNote: note,
  }
  const { store } = triggerRig([], { stop: { reason: 'timed out', detail, at: Date.now() } }, [], new Map([['run-1', execution]]))
  await render(store)
  await act(async () => row('Chat').click())
  act(() => row('Chat').click())
  await act(async () => {})

  const stop = container.querySelector('[data-slot="room-live-line"]')!
  expect(stop.getAttribute('data-kind')).toBe('stop')
  expect(stop.textContent).toBe(detail)
  const pending = container.querySelector('[data-slot="room-pending-release-line"]')!
  expect(pending.textContent).toBe(note)
})

/**
 * The header reads "Needs you" over "Stopped" for an open person wait
 * (`runState`'s own ternary order); the live line now agrees, rather than
 * naming the stop while the header already moved past it.
 */
it('agrees with the header rather than naming a stop reason when a stopped run still has an open person wait', async () => {
  const { store } = triggerRig([], { stop: { reason: 'needs a person', detail: 'It needs a person.', at: Date.now() } }, [
    wait({ id: 'w1', kind: 'question', waitingOn: { kind: 'person', label: 'you' }, sentence: 'A Seat asked a question and nobody answered in time.' }),
  ])
  await render(store)
  act(() => row('Chat').click())
  await act(async () => {})
  await act(async () => {})

  expect(container.querySelector('header [data-slot="dot"]')?.getAttribute('aria-label')).toBe('Needs you')
  const line = container.querySelector('[data-slot="room-live-line"]')!
  expect(line.getAttribute('data-kind')).toBe('wait')
  expect(line.textContent).toContain('A Seat asked a question and nobody answered in time.')
  expect(line.textContent).not.toContain('It needs a person.')
})

/**
 * The owner's own design for #905's four body elements: nothing sits between
 * the one-row header and the conversation — the origin line, the budget
 * sentence and the "Needs you" card are gone from the page body outright.
 */
it('has no body elements between the header and the conversation — the origin, budget and Needs-you card are gone', async () => {
  const TRIGGER_GOAL: GoalView = {
    ...GOAL,
    goal: { ...GOAL.goal, origin: { kind: 'trigger', trigger: 'triage-issue', event: 'e1' } },
  }
  const { store } = rig(undefined, undefined, {}, TRIGGER_GOAL)
  const triggerGoal = vi.fn(async () => ({
    goal: ROOM, trigger: 'triage-issue', source: 'issue' as const, label: 'from issue #42',
    url: 'https://github.com/acme/widgets/issues/42',
    budget: {
      goal: ROOM, startedAt: Date.now() - 12 * 60_000, deadline: Date.now() + 48 * 60_000,
      budget: { usd: 5, rounds: 1, hours: 1, withoutProgress: 1 },
      spentMicros: 1_200_000, reservedMicros: 0, provenance: 'vendorMetered' as const,
      closedRounds: [], idleRounds: 0, stop: null,
    },
    waits: [{
      id: 'wait-1', goal: ROOM, trigger: 'triage-issue', kind: 'approval' as const,
      waitingOn: { kind: 'person' as const, label: 'you' }, sentence: 'Codex is waiting for your approval: run ls -la',
      action: 'open-goal' as const, createdAt: 1, resolvedAt: null, notification: 'delivered' as const,
    }],
  }))
  Object.assign(store, { triggerGoal })
  await render(store)
  await act(async () => row('Chat').click())
  await act(async () => {})

  const header = container.querySelector('header')!
  const afterHeader = header.nextElementSibling
  expect(afterHeader?.getAttribute('data-slot')).toBe('team-room')
  expect(container.querySelector(`.${styles.split}`)?.closest('[data-slot="team-room"]')).toBe(afterHeader)
  expect(container.textContent).not.toContain('Opened from issue #42')
  expect(container.textContent).not.toContain('Up to $5')
  // The wait is named once, at the thread's tail — its live line — not in a
  // card between the header and the conversation.
  expect(container.querySelector('[data-slot="room-live-line"]')?.textContent).toBe('Codex is waiting for your approval: run ls -la')
  expect(container.textContent?.split('is waiting for your approval: run ls -la').length).toBe(2)
})

/**
 * The composer's own footer meter: filled with what is left, and its hover
 * card carries the exact numbers the ring itself rounds away — spend,
 * rounds and time, each read as used of its own total.
 */
it("the composer's own budget meter reads what is left, and its hover card has the exact rows", async () => {
  const TRIGGER_GOAL: GoalView = {
    ...GOAL,
    goal: { ...GOAL.goal, origin: { kind: 'trigger', trigger: 'triage-issue', event: 'e1' } },
  }
  const { store } = rig(undefined, undefined, {}, TRIGGER_GOAL)
  const triggerGoal = vi.fn(async () => ({
    goal: ROOM, trigger: 'triage-issue', source: 'issue' as const, label: 'from issue #42',
    url: 'https://github.com/acme/widgets/issues/42',
    budget: {
      goal: ROOM, startedAt: Date.now() - 12 * 60_000, deadline: Date.now() + 48 * 60_000,
      budget: { usd: 5, rounds: 1, hours: 1, withoutProgress: 1 },
      spentMicros: 1_200_000, reservedMicros: 0, provenance: 'vendorMetered' as const,
      closedRounds: [], idleRounds: 0, stop: null,
    },
    waits: [],
  }))
  Object.assign(store, { triggerGoal })
  await render(store)
  await act(async () => row('Chat').click())
  await act(async () => {})

  expect(container.textContent).toContain('$3.80 left')

  const trigger = [...container.querySelectorAll('[data-slot="hover-card-trigger"]')].find((one) => one.textContent?.includes('$3.80 left'))!
  await act(async () => {
    trigger.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true, pointerType: 'mouse' }))
    trigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    trigger.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)) })

  expect(document.body.textContent).toContain('$1.20 of $5')
  // The same meaning as the footer's own "Round 1 of 1": the round being
  // worked, never a count of rounds used beside it.
  const rows = [...document.body.querySelectorAll('[data-info-pair]')].map((one) => one.textContent)
  expect(rows).toContain('Round1 of 1')
  expect(rows.some((one) => one?.startsWith('Rounds'))).toBe(false)
  expect(document.body.textContent).toContain('12 of 60 min')
  expect(document.body.textContent).toContain('Stops after a round with no progress.')
})

/**
 * The composer's own slot: a pending approval takes it, the same live
 * `Approvals` surface a conversation's own pane draws — numbered choices
 * answer to keys 1, 2 and 3 pressed in the card, and answering any of them
 * clears the approval and brings the composer back. Focus is not handed to
 * it: nobody was in it when the card arrived (see the mid-sentence test).
 */
it("the composer's own slot is a pending approval; a numbered choice answers it, and the composer comes back", async () => {
  const { store } = rig()
  const base = store.getSnapshot()
  const pendingApprovals = [{
    key: sessionKey('codex', 'c1'),
    approval: {
      id: 'a1', type: 'command', kind: 'shell', command: 'ls -la', cwd: '/repo',
      options: [
        { id: 'yes', label: 'Yes', intent: 'approve' },
        { id: 'always', label: 'Yes, always', intent: 'approveAlways' },
        { id: 'no', label: 'No, tell it instead', intent: 'deny' },
      ],
    },
  }]
  // `useSyncExternalStore` needs a stable reference back for an unchanged
  // snapshot, so the object is cached and only replaced when `approvals`
  // itself changes — a fresh literal on every read is an infinite loop.
  let snapshot: typeof base = { ...base, approvals: pendingApprovals as never }
  // Every component that calls `useSnapshot()` subscribes independently —
  // `TeamRoomPane`, `Room` and `Approvals` all have their own listener. A
  // mock that only remembers the *last* one silently drops the others, so
  // only the deepest subscriber ever re-renders and its ancestors' own
  // props (`pendingApproval`) go stale — exactly the bug this test exists
  // to catch, so the mock itself must not reproduce a smaller version of it.
  const listeners = new Set<() => void>()
  const respondToApproval = vi.fn(() => {
    snapshot = { ...snapshot, approvals: [] as never }
    for (const listener of listeners) listener()
  })
  Object.assign(store, {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    getSnapshot: () => snapshot,
    respondToApproval,
  })
  await render(store)
  await act(async () => row('Chat').click())

  expect(container.textContent).toContain('Run this command?')
  expect(container.querySelector('textarea')!.closest('[hidden]')).toBeNull()

  const three = [...document.body.querySelectorAll('button')].find((one) => one.textContent?.includes('No, tell it instead'))!
  expect(three.textContent).toContain('1')
  act(() => three.click())
  expect(respondToApproval).toHaveBeenCalledWith(sessionKey('codex', 'c1'), 'a1', { type: 'option', optionId: 'no' })

  // Answered — the approval clears, and the composer is back.
  await act(async () => {})
  expect(container.textContent).not.toContain('Run this command?')
  const textarea = container.querySelector('textarea')
  expect(textarea).not.toBeNull()
  expect(textarea!.closest('[hidden]')).toBeNull()
})

/** A pending command approval for Codex's member, with three numbered answers. */
const PENDING = [{
  key: sessionKey('codex', 'c1'),
  approval: {
    id: 'a1', type: 'command', kind: 'shell', command: 'ls -la', cwd: '/repo',
    options: [
      { id: 'yes', label: 'Yes', intent: 'approve' },
      { id: 'always', label: 'Yes, always', intent: 'approveAlways' },
      { id: 'no', label: 'No, tell it instead', intent: 'deny' },
    ],
  },
}]

/** A trigger's Goal with a live budget, and a store whose approvals can be answered. */
const triggerRig = (
  approvals: readonly unknown[],
  budget: Record<string, unknown> = {},
  waits: readonly unknown[] = [],
  /** A reused Goal's own cached runs — see `rig`'s own last parameter. */
  flowExecutions: ReadonlyMap<string, FlowExecution> = new Map(),
) => {
  const TRIGGER_GOAL: GoalView = {
    ...GOAL,
    goal: { ...GOAL.goal, origin: { kind: 'trigger', trigger: 'triage-issue', event: 'e1' } },
  }
  const { store } = rig(undefined, undefined, {}, TRIGGER_GOAL, flowExecutions)
  const base = store.getSnapshot()
  let snapshot: typeof base = { ...base, approvals: approvals as never }
  const listeners = new Set<() => void>()
  const respondToApproval = vi.fn(() => {
    snapshot = { ...snapshot, approvals: [] as never }
    for (const listener of listeners) listener()
  })
  const triggerGoal = vi.fn(async () => ({
    goal: ROOM, trigger: 'triage-issue', source: 'issue' as const, label: 'from issue #42',
    url: 'https://github.com/acme/widgets/issues/42',
    budget: {
      goal: ROOM, startedAt: Date.now() - 12 * 60_000, deadline: Date.now() + 48 * 60_000,
      budget: { usd: 5, rounds: 1, hours: 1, withoutProgress: 1 },
      spentMicros: 1_200_000, reservedMicros: 0, provenance: 'vendorMetered' as const,
      closedRounds: [], idleRounds: 0, stop: null,
      ...budget,
    },
    waits: waits as never,
  }))
  Object.assign(store, {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    getSnapshot: () => snapshot,
    respondToApproval,
    triggerGoal,
  })
  /** A member's approval arriving while the room is already open. */
  const raise = (next: readonly unknown[]): void => {
    snapshot = { ...snapshot, approvals: next as never }
    for (const listener of listeners) listener()
  }
  /** A `trigger/attention` push landing in `snapshot.triggerAttention`, the way the real one does. */
  const raiseAttention = (attention: { readonly id: string }): void => {
    snapshot = { ...snapshot, triggerAttention: { ...snapshot.triggerAttention, [attention.id]: attention as never } }
    for (const listener of listeners) listener()
  }
  return { store, respondToApproval, raise, raiseAttention, triggerGoal }
}

/** A key pressed where focus actually is — the event starts at that element and bubbles, as a real keystroke does. */
const press = (at: Element, key: string): void => {
  act(() => { at.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
}

/** An editable field somewhere else in the window — another pane's box, the sidebar's search. */
const elsewhere = (): HTMLInputElement => {
  const input = document.createElement('input')
  document.body.append(input)
  input.focus()
  return input
}

/**
 * The approval takes the composer's slot, not the pane: a card in normal
 * flow where the composer stood, with the thread above it whole — no scrim,
 * no dialog, nothing inert or hidden from a screen reader. A room is
 * everyone's conversation; one member's question does not cover it.
 */
it('draws a pending approval in flow, in the composer’s slot — not a dialog, no scrim, the thread still readable', async () => {
  const { store } = triggerRig(PENDING)
  await render(store)
  await act(async () => row('Chat').click())
  await act(async () => {})

  const card = container.querySelector<HTMLElement>('[data-slot="approval-card"]')
  expect(card, 'the approval is drawn as a docked card').not.toBeNull()
  expect(card?.getAttribute('role')).not.toBe('dialog')
  expect(card?.getAttribute('aria-modal')).toBeNull()
  // In the room's own tree, where the composer stood — never portalled.
  expect(container.contains(card)).toBe(true)
  // The composer gives up its slot, but stays mounted — hidden, so what was
  // being written survives the approval.
  const box = container.querySelector('textarea')
  expect(box, 'the composer stays mounted').not.toBeNull()
  expect(box!.closest('[hidden]'), 'and stays visible below the request').toBeNull()
  // The live line is the tail's first line and stays, where it says who is waiting;
  // the notice about what sending would do goes with the box it describes.
  const live = container.querySelector('[data-slot="room-live-line"]')
  expect(live, 'the request card owns its approval status').toBeNull()
  expect(container.querySelector('[data-slot="room-composer-notice"]')?.closest('[hidden]') ?? null).toBeNull()
  expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull()
  expect(document.querySelector('[data-slot="dialog-overlay"], [data-chat-request]')).toBeNull()
  // The thread above it stays in the accessibility tree, and interactive.
  const stream = container.querySelector<HTMLElement>('[data-slot="room-stream"]')!
  expect(stream.closest('[inert]')).toBeNull()
  expect(stream.closest('[aria-hidden="true"]')).toBeNull()
  // Its answers for this once are numbered, denying with a reason is offered beside the deny, and exactly one is the filled act.
  const choices = [...card!.querySelectorAll<HTMLElement>('[data-slot="approval-choices"] button')]
  expect(choices.map((one) => one.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['No, tell it instead1', 'Decline with a reason…', 'Yes, always', 'Allow once2'])
  expect(choices.filter((one) => one.hasAttribute('data-filled'))).toHaveLength(1)
  // The folder is named like any other folder: the project's short name,
  // the full path on hover.
  const folder = card!.querySelector('[data-slot="approval-meta"][data-kind="folder"]')
  expect(folder?.textContent).toBe('inrepo')
  expect(folder?.getAttribute('title')).toBe('/repo')
})

it.each([
  // Numbered in the order drawn (#2388): the refusal leftmost, the plain yes last.
  ['1', 'no'],
  ['2', 'yes'],
])('key %s pressed in the docked card answers it with its numbered choice', async (key, optionId) => {
  const { store, respondToApproval } = triggerRig(PENDING)
  await render(store)
  await pickTeamPage('Chat')

  const card = container.querySelector<HTMLElement>('[data-slot="approval-card"]')!
  act(() => card.focus())
  await settled()
  press(card, key)
  // Nobody pressed the card itself, so the digit may begin a message.
  await settled(450)
  expect(respondToApproval).toHaveBeenCalledWith(sessionKey('codex', 'c1'), 'a1', { type: 'option', optionId })
  await act(async () => {})
  expect(container.querySelector('[data-slot="approval-card"]')).toBeNull()
})

/**
 * The docked card is not a dialog and traps nothing, so its keys are its own:
 * a digit or an Escape typed in any other field in the window — the rail's
 * filter, the sidebar's search, another pane's composer — is that field's.
 * A denial cannot be taken back.
 */
it.each(['1', '2', '3', 'Escape'])('key %s typed in a field outside the docked card never answers it', async (key) => {
  const { store, respondToApproval } = triggerRig(PENDING)
  await render(store)
  await act(async () => row('Chat').click())
  await act(async () => {})

  const input = elsewhere()
  press(input, key)
  expect(respondToApproval).not.toHaveBeenCalled()
  expect(container.querySelector('[data-slot="approval-card"]')).not.toBeNull()
  input.remove()
})

it('a key on the room’s own thread, outside the card, does not answer it either', async () => {
  const { store, respondToApproval } = triggerRig(PENDING)
  await render(store)
  await act(async () => row('Chat').click())
  await act(async () => {})
  press(container.querySelector('[data-slot="room-stream"]')!, '1')
  press(document.body, '1')
  expect(respondToApproval).not.toHaveBeenCalled()
})

/**
 * An approval arriving mid-sentence neither throws the sentence away nor
 * lets the next keystroke of it answer a command nobody has read. The card
 * arrives in the thread while the composer keeps its caret and selection;
 * only deliberately entering the card arms its numbered answers.
 */
it('an approval arriving mid-sentence keeps the draft, caret and scroll position without arming its shortcuts', async () => {
  const { store, respondToApproval, raise } = triggerRig([])
  await render(store)
  await act(async () => row('Chat').click())
  await act(async () => {})

  const box = container.querySelector<HTMLTextAreaElement>('textarea')!
  act(() => box.focus())
  act(() => type(box, 'half a thought about step 3'))
  box.setSelectionRange(5, 12)
  const stream = container.querySelector<HTMLDivElement>('[data-slot="room-stream"]')!
  Object.defineProperty(stream, 'scrollHeight', { value: 1000, configurable: true })
  Object.defineProperty(stream, 'clientHeight', { value: 400, configurable: true })
  stream.scrollTop = 120
  act(() => stream.dispatchEvent(new Event('scroll', { bubbles: true })))
  await act(async () => raise(PENDING))

  const card = container.querySelector<HTMLElement>('[data-slot="approval-card"]')!
  expect(document.activeElement, 'the inline card does not interrupt typing').toBe(box)
  expect([box.selectionStart, box.selectionEnd]).toEqual([5, 12])
  expect(stream.scrollTop).toBe(120)
  for (const key of ['1', '2', '3', 'Escape']) press(box, key)
  expect(respondToApproval, 'composer keys remain text editing, not answers').not.toHaveBeenCalled()

  act(() => card.focus())
  await settled(1_100)
  press(card, '2')
  expect(respondToApproval).toHaveBeenCalledWith(sessionKey('codex', 'c1'), 'a1', { type: 'option', optionId: 'yes' })
  await act(async () => {})

  const back = container.querySelector<HTMLTextAreaElement>('textarea')!
  expect(back).toBe(box)
  expect(back.value).toBe('half a thought about step 3')
  expect([back.selectionStart, back.selectionEnd]).toEqual([5, 12])
  expect(back.closest('[hidden]')).toBeNull()
  expect(stream.scrollTop).toBe(120)
})

/**
 * Inside the card too, a field's number keys are the field's: a typed "1" in a
 * free-text answer must never approve a command.
 */
it.each(['input', 'textarea', 'contenteditable'])('a key typed in a %s inside the docked card never answers it', async (kind) => {
  const { store, respondToApproval } = triggerRig(PENDING)
  await render(store)
  await act(async () => row('Chat').click())
  await act(async () => {})
  const card = container.querySelector<HTMLElement>('[data-slot="approval-card"]')!
  const field = kind === 'contenteditable' ? document.createElement('div') : document.createElement(kind)
  if (kind === 'contenteditable') field.setAttribute('contenteditable', 'true')
  card.append(field)
  act(() => field.focus())
  for (const key of ['1', '2']) press(field, key)
  expect(respondToApproval).not.toHaveBeenCalled()
  // The control: the same key on the card itself answers.
  await settled(1_100)
  press(card, '1')
  await settled(450)
  expect(respondToApproval).toHaveBeenCalledOnce()
})

/**
 * Moving on — to another field, another pane — is a choice, and the answer
 * vanishing must not undo it.
 */
it('keeps focus in another field when an inline approval clears', async () => {
  const { store, raise } = triggerRig([])
  await render(store)
  await act(async () => row('Chat').click())
  await act(async () => {})

  const box = container.querySelector<HTMLTextAreaElement>('textarea')!
  act(() => box.focus())
  await act(async () => raise(PENDING))
  expect(document.activeElement, 'the composer keeps its caret on arrival').toBe(box)

  const input = elsewhere()
  const allow = [...container.querySelectorAll<HTMLButtonElement>('[data-slot="approval-choices"] button')].find((one) => one.getAttribute('aria-label') === 'Allow once')!
  act(() => allow.click())
  await act(async () => {})
  expect(container.querySelector('[data-slot="approval-card"]')).toBeNull()
  expect(document.activeElement, 'where the person put it, not the composer').toBe(input)
  input.remove()
})

it('an approval arriving while the person works elsewhere takes no focus, and gives none back to the composer', async () => {
  const { store, raise } = triggerRig([])
  await render(store)
  await act(async () => row('Chat').click())
  await act(async () => {})

  const input = elsewhere()
  raise(PENDING)
  await act(async () => {})
  expect(document.activeElement, 'the card does not steal focus').toBe(input)

  const allow = [...container.querySelectorAll<HTMLButtonElement>('[data-slot="approval-choices"] button')].find((one) => one.getAttribute('aria-label') === 'Allow once')!
  act(() => allow.click())
  await act(async () => {})
  expect(document.activeElement, 'nor hand it to the composer on the way out').toBe(input)
  input.remove()
})

/**
 * The composer's footer strip carries the budget, and stays put under
 * whichever of the two holds the slot: what a run has left is as true while
 * it waits on a person as while it works.
 */
it('keeps the budget in the footer strip with and without a pending approval', async () => {
  const { store } = triggerRig(PENDING)
  await render(store)
  await act(async () => row('Chat').click())
  await act(async () => {})

  const waiting = container.querySelector<HTMLElement>('[data-slot="room-budget"]')
  expect(waiting?.textContent).toBe('$3.80 left · Round 1 of 1')
  // The bar fills with what is left — $3.80 of $5 is 76% — in the ink a
  // meter with plenty left wears, so a full bar never reads as an empty one.
  const bar = waiting!.querySelector<HTMLElement>('[data-slot="progress"]')!
  expect(bar.getAttribute('aria-valuenow')).toBe('76')
  expect(bar.querySelector<HTMLElement>('[data-slot="progress-fill"]')!.style.width).toBe('76%')
  expect(bar.getAttribute('data-tone')).toBe('brand')
  // Under the card, not above it.
  const card = container.querySelector('[data-slot="approval-card"]')!
  expect(card.compareDocumentPosition(waiting!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

  const card2 = container.querySelector<HTMLElement>('[data-slot="approval-card"]')!
  act(() => card2.focus())
  press(card2, '1')
  await act(async () => {})
  const working = container.querySelector<HTMLElement>('[data-slot="room-budget"]')
  expect(working?.textContent).toBe('$3.80 left · Round 1 of 1')
  expect(container.querySelector('textarea')!.compareDocumentPosition(working!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

const wait = (over: Record<string, unknown>) => ({
  id: 'w1', goal: ROOM, trigger: 'triage-issue', kind: 'message', waitingOn: { kind: 'person', label: 'you' },
  sentence: 'A message is held for your review before it sends.', action: 'open-goal',
  createdAt: 1, resolvedAt: null, notification: 'delivered', ...over,
})

it('keeps a trigger action and pending release in Overview alongside an actionable findings wait',async()=>{
  const evidenceReason='Waiting for 3 open blocking findings to be confirmed resolved.'
  const triggerReason='Review this project’s trigger permission before the next firing.'
  const releaseReason='Waiting for a Seat to finish before releasing its checkout.'
  const execution:FlowExecution={version:2,id:'run-1',goal:ROOM,document:FLOW_DOCUMENT,state:'running',
    rounds:[{n:1,role:'writer',cards:[1],seats:[],state:'waiting-evidence',cause:'seed',evidence:[]}],
    operations:[],legacyRun:null,reason:`Rule after-review: ${evidenceReason}`,pendingReleaseNote:releaseReason}
  const {store}=triggerRig([],{},[wait({sentence:triggerReason,action:'open-permissions'})],new Map([[execution.id,execution]]))
  const askSettings=vi.fn();Object.assign(store,{askSettings})
  await render(store)
  const overview=container.querySelector('[data-slot="team-overview"]')!
  for(const sentence of [evidenceReason,triggerReason,releaseReason])expect(overview.textContent?.split(sentence)).toHaveLength(2)
  const action=overview.querySelector<HTMLButtonElement>('[data-slot="room-live-line"] button')!
  expect(action.textContent).toBe('Open')
  act(()=>action.click());expect(askSettings).toHaveBeenCalledWith('permissions','ceilings')
  expect(overview.querySelector('[aria-label="Pending"]')?.textContent).toContain('Open findings')
})

/**
 * A trigger's own named waits — a held message, a held action, a question
 * nobody answered — have one home in the new design: the thread's live line
 * says which, and the header's one chip reads Needs you for it. A wait
 * already resolved is history and says nothing.
 */
it.each([
  ['a held message', wait({}), 'A message is held for your review before it sends.'],
  ['a held action', wait({ id: 'w2', kind: 'approval', sentence: 'An action is held for your approval.' }), 'An action is held for your approval.'],
  ['a question nobody answered', wait({ id: 'w3', kind: 'question', sentence: 'A Seat asked a question and nobody answered in time.' }), 'A Seat asked a question and nobody answered in time.'],
])('%s reads Needs you in the header and names itself on the live line', async (_name, one, sentence) => {
  const { store } = triggerRig([], {}, [one, wait({ id: 'old', sentence: 'Answered long ago.', resolvedAt: 5 })])
  await render(store)
  await act(async () => {})
  expect(container.querySelector('[data-slot="top-bar"]')?.getAttribute('data-fold')).toBe('0')
  expect(container.querySelector('[data-topbar-title]')!.getBoundingClientRect().width).toBe(FRAME.bar.titleMin)

  await pickTeamPage('Chat')
  const chip = container.querySelector('header [data-slot="dot"][aria-label="Needs you"]')
  expect(chip).toBeTruthy()
  const line = container.querySelector('[data-slot="room-live-line"]')!
  expect(line.textContent).toBe(sentence)
  expect(container.textContent).not.toContain('Answered long ago.')
  // Each of these waits on a person, so each leads with the pulsing light.
  expect(line.querySelector('[data-slot="dot"][data-pulse]')).not.toBeNull()

})

/**
 * A wait on a service is a fact, not a call for a person: no light. And a
 * wait the reader can act on keeps its "Open" beside the words, outside the
 * live region — a control is not news.
 */
it('leads a wait with the light only when a person is needed, and keeps its Open beside the words', async () => {
  const { store } = triggerRig([], {}, [
    wait({ id: 'w9', kind: 'limit', waitingOn: { kind: 'service', label: 'the usage window' }, sentence: 'Waiting for the usage window to reset.', action: 'open-usage' }),
  ])
  await render(store)
  await act(async () => row('Chat').click())
  await act(async () => {})
  const line = container.querySelector('[data-slot="room-live-line"]')!
  expect(line.getAttribute('data-kind')).toBe('wait')
  expect(line.querySelector('[data-slot="dot"]')).toBeNull()
  const open = [...line.querySelectorAll('button')].find((one) => one.textContent === 'Open')
  expect(open, 'the wait keeps its Open').toBeDefined()
  expect(open?.closest('[data-mark="turn-work-live-trail"]')).not.toBeNull()
  expect(open?.closest('[role="status"]')).toBeNull()
})

/**
 * A budget stop names its exact reason where the run's state is read — the
 * live line, and "Stopped" in the header — and the footer keeps what was
 * spent: the partial work stands, the meter says what it cost.
 *
 * A real host pairs every budget stop with a person-kind wait of its own
 * (`packages/server/src/intake/waits.ts`'s own `if (input.stop)` branch), so
 * that is the fixture here: the wait's sentence is what shows, the same rule
 * that reads Needs you in the header for any other person-kind wait.
 */
it('a budget stop shows the person-kind wait a real host pairs with it, and reads Stopped in the header', async () => {
  const detail = 'Out of budget: this Goal reached its round limit.'
  const { store } = triggerRig([], { stop: { reason: 'out of budget', detail, at: Date.now() } }, [
    wait({
      id: 'wb', kind: 'budget', waitingOn: { kind: 'person', label: 'you' },
      sentence: `This Goal stopped: ${detail} Its cards, answers and findings are kept.`,
      action: 'open-usage',
    }),
  ])
  await render(store)
  await act(async () => row('Chat').click())
  await act(async () => {})

  expect(container.querySelector('header [data-slot="dot"]')?.getAttribute('aria-label')).toBe('Needs you')
  const line = container.querySelector('[data-slot="room-live-line"]')!
  // The label appears exactly once, inside the host's own sentence — never a
  // second time from intakeStopWords's own fallback label (#917). The
  // budget wait's own action ("open-usage") also draws an Open link, so the
  // sentence is checked as a prefix rather than the row's whole text.
  expect(line.textContent).toContain(`This Goal stopped: ${detail} Its cards, answers and findings are kept.`)
  expect(line.textContent?.match(/Out of budget/g)).toHaveLength(1)
  expect(container.querySelector('[data-slot="room-budget"]')!.textContent).toContain('$3.80 left')
})

/**
 * A `trigger/attention` push for this Goal re-asks right away rather than
 * waiting out the slow poll — without shortening that poll itself, which
 * still exists at its own 60s (never a faster interval added beside it).
 */
it("refreshes this Goal's waits the moment a trigger/attention push touches it, not once a minute", async () => {
  const { store, triggerGoal, raiseAttention } = triggerRig([])
  await render(store)
  await act(async () => {})
  const before = triggerGoal.mock.calls.length

  act(() => raiseAttention(wait({})))
  await act(async () => {})

  expect(triggerGoal.mock.calls.length).toBeGreaterThan(before)
})

/**
 * The host stops a run whose spend it cannot read (`budgetRefusal`: "Spend is
 * unknown"), so a meter that read an unknown spend as nothing spent — a full
 * ring and "$5.00 left" — said the opposite of what the run was about to do.
 */
it('says spend is unknown, with an unfilled ring, when the host cannot read it', async () => {
  const { store } = triggerRig([], { spentMicros: null })
  await render(store)
  await act(async () => row('Chat').click())
  await act(async () => {})

  const footer = container.querySelector<HTMLElement>('[data-slot="room-budget"]')!
  expect(footer.textContent).toBe('Spend unknown · Round 1 of 1')
  expect(footer.textContent).not.toContain('left')
  const bar = footer.querySelector<HTMLElement>('[data-slot="progress"]')!
  expect(bar.hasAttribute('data-unknown')).toBe(true)
  expect(bar.getAttribute('aria-valuenow')).toBeNull()

  const trigger = footer.querySelector('[data-slot="hover-card-trigger"]')!
  await act(async () => {
    trigger.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true, pointerType: 'mouse' }))
    trigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    trigger.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)) })
  const card = document.body.querySelector('[data-slot="hover-card-content"]')!
  expect(card.textContent).toContain('Unknown of $5.00')
  expect(card.textContent).toContain('The run stops while its spend cannot be read.')
})

it('says its plan pays, not that it is about to stop, when that is why no spend is reported', async () => {
  const { store } = triggerRig([], { spentMicros: null, planBilled: true })
  await render(store)
  await act(async () => row('Chat').click())
  await act(async () => {})
  const footer = container.querySelector<HTMLElement>('[data-slot="room-budget"]')!
  expect(footer.textContent).toBe('Billed by plan · Round 1 of 1')
  expect(footer.querySelector('[data-slot="progress"]')!.hasAttribute('data-unknown')).toBe(true)
})

/**
 * The removed `subject heading` used to show `goal.cwd` directly; folded into one
 * header row, that fact had nowhere left until a review of #905 asked for it
 * back — an own checkout or a subfolder is a different folder than the
 * project's own root, and a person working in one needs to be able to tell.
 */
it('names the Goal\'s own working folder on the project fact\'s hover, when it differs from the Goal\'s root', async () => {
  const OWN_CHECKOUT: GoalView = {
    ...GOAL,
    goal: { ...GOAL.goal, root: '/repo', cwd: '/repo/.harnessdesk/agents/reviewer/checkout' },
  }
  const { store } = rig(undefined, undefined, { root: '/repo' }, OWN_CHECKOUT)
  await render(store)

  const bar = container.querySelector('header')!
  const projectMark = bar
  expect(projectMark?.querySelector('[data-topbar-title] [data-slot="text"]')?.textContent).toBe('Checkout rewrite')
  expect(store.getSnapshot().goals.get(ROOM)?.goal.cwd).toBe('/repo/.harnessdesk/agents/reviewer/checkout')
})

it('says nothing extra on the hover when the Goal works at its own root, unchanged from before', async () => {
  const { store } = rig(undefined, undefined, { root: '/repo' }, GOAL)
  await render(store)

  const bar = container.querySelector('header')!
  const projectMark = bar
  expect(projectMark?.querySelector('[data-topbar-title] [data-slot="text"]')?.textContent).toBe('Checkout rewrite')
  expect(store.getSnapshot().goals.get(ROOM)?.goal.cwd).toBe('/repo')
})

/**
 * The bar's own Wrap button used to be tested only for its presence; a
 * review of #905 pointed out nothing pinned when it is refused — wrapped,
 * still wrapping, or the board could not be saved (the one case
 * `goalActions` itself does not cover, read straight off `problem`).
 */
it('keeps Wrap in More, hides it after wrapping, and refuses it while wrapping or when a problem remains', async () => {
  const wrapItem = (): HTMLElement | undefined => {
    const more = container.querySelector<HTMLButtonElement>('[data-topbar-title] button')!
    if (more.getAttribute('aria-expanded') !== 'true') act(() => more.click())
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.textContent === 'Wrap…')
  }
  const { store: open } = rig(undefined, undefined, {}, GOAL)
  await render(open)
  expect(wrapItem()?.getAttribute('aria-disabled')).not.toBe('true')
  const { store: wrapped } = rig(undefined, undefined, {}, { ...GOAL, goal: { ...GOAL.goal, state: 'wrapped' } })
  await render(wrapped)
  expect(wrapItem()).toBeUndefined()
  const { store: wrapping } = rig(undefined, undefined, {}, { ...GOAL, goal: { ...GOAL.goal, state: 'wrapping' } })
  await render(wrapping)
  expect(wrapItem()?.getAttribute('aria-disabled')).toBe('true')
  const { store: problem } = rig(undefined, undefined, {}, { ...GOAL, problem: 'The board could not be saved.' })
  await render(problem)
  expect(wrapItem()?.getAttribute('aria-disabled')).toBe('true')
})

/** The shell keeps Wrap; Hold belongs to Chat's audience menu at every bar width. */
it('keeps Wrap reachable through More and Hold only through Chat Send to', async () => {
  const { store } = rig(undefined, undefined, {}, GOAL)
  await render(store)
  const bar = container.querySelector('header')!
  expect([...bar.querySelectorAll('button')].some(one => one.textContent === 'Wrap')).toBe(false)
  expect(bar.querySelector('[aria-label="Hold messages at the board"]')).toBeNull()
  act(()=>container.querySelector<HTMLButtonElement>('[data-topbar-title] button')!.click())
  expect(menuRows().some(one => one.textContent?.includes('Hold messages'))).toBe(false)
  const wrapItem = menuRow('Wrap…')
  act(() => wrapItem.click())
  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
})

it('draws the chat with no header of its own', async () => {
  const { store } = rig()
  await render(store)

  // The destination is the single Chat rail row; the audience hint is only on
  // its title, not repeated as a visible line in the stream or rail.
  expect(container.textContent).not.toContain('Everyone in this room reads this')
  expect(container.textContent).not.toContain('Everyone in this room')
  const rows = [...container.querySelectorAll('[data-bar-tab="room"]')]
  expect(rows, 'Chat is one section tab').toHaveLength(1)
})

it('carries the panel’s verbs on its own row, so the pane draws no strip', async () => {
  const { store } = rig()
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <MountProvider scope={{ area: 'main', id: 'pane-1', view: { kind: 'room', room: ROOM } }}>
          <TeamTest room={ROOM} />
        </MountProvider>
      </StoreProvider>,
    )
  })
  await act(async () => {})

  // In the middle, "the whole area" is what a room already has — so the verb
  // it is offered is the one that means something.
  const bar = container.querySelector('header')
  act(() => (bar!.querySelector('[title="More"]') as HTMLButtonElement).click())
  expect([...document.querySelectorAll('[role="menuitem"]')].some(one => one.textContent === 'Fill the window')).toBe(true)
  // And the registry agrees, which is what stops `Panes` drawing a strip above
  // this row. `chrome.test.ts` holds the other half of that bargain.
  expect(views.get('room')?.ownsChrome).toBe(true)
})

/** The composer's existing trouble boundary carries a refused Hold change. */
it('says so when the host will not take the board-only switch', async () => {
  const { store } = rig()
  const refusing = {
    ...store,
    teamMessaging: vi.fn().mockRejectedValue(new Error('nope')),
  } as unknown as AppStore
  await render(refusing)
  await act(async () => row('Chat').click())

  sendTo()
  const toggle = menuRow('Board-only')
  if (!toggle) throw new Error('no messaging switch')
  await act(async () => {
    toggle.click()
  })
  await act(async () => {})

  const alert = container.querySelector('[role="alert"]')
  expect(alert?.textContent).toContain('The host did not take the change')
  // And the switch still reads as it really is, rather than as it was pressed.
  sendTo()
  expect(menuRow('Board-only').getAttribute('aria-checked')).toBe('false')
})

/**
 * The room after a quit: every member still on the rail, none of them open.
 *
 * The bug this pins was reported as chat history not being stored. The history
 * was stored; the roster was not drawn. A room's members are persisted, and
 * the desk holds no conversation until somebody opens one — so the rail read
 * "Nobody here yet" over a channel full of what those members had said, beside
 * a sidebar that drew every one of them under the room's own row. Two surfaces,
 * one room, and only one of them was right.
 */
it('draws the members of a room the desk has not opened, and says they are not open', async () => {
  const { store } = rig([
    { ...CODEX, here: false },
    { ...CLAUDE, here: false },
  ])
  await render(store)

  // Current work and reopening guidance remain in the accessible context;
  // the visible state says Not open for both members.
  expect(row('Opus').getAttribute('aria-label')).toContain('not open — a message opens it')
  expect(row('Codex').getAttribute('aria-label')).toContain('Migrate auth callers')
  expect(row('Codex').getAttribute('aria-label')).toContain('not open')
  expect(row('Codex').querySelector('[data-slot="state-mark"]')?.textContent).toBe('Not open')
  // And the head counts both facts rather than collapsing them into one.
  expect(memberList().querySelectorAll('[data-slot="list-row"]')).toHaveLength(2)
  expect(container.textContent).not.toContain('No agents in this Team yet')
})

/**
 * "Has not used the board" is evidence from *this* run, and a member nobody
 * has opened this run has provided none. Without the gate, the first launch of
 * the day accused every member of every room of ignoring the board.
 */
it('does not accuse a member that is not open of ignoring the board', async () => {
  const { store } = rig([{ ...CLAUDE, here: false, usedBoard: false }])
  await render(store)
  expect(container.textContent).not.toContain('has not used the board')
})

/**
 * Leaving is a gesture now, because it stopped being a side effect.
 *
 * Membership used to end whenever a conversation stopped being open, which is
 * what emptied every room after a relaunch. A room keeps its members, so the
 * way out has to be something a person does — release the durable Goal Seat.
 * On the card with Open and
 * Watch, never on the row: a destructive verb one pixel from the thing it
 * destroys is how a roster gets emptied by accident.
 */
it('releases a Goal member from its card, and leaves the conversation alone', async () => {
  vi.useFakeTimers()
  const goal = {
    goal: { id: ROOM, root: '/repo', cwd: '/repo', sentence: 'Checkout rewrite', state: 'open', revision: 1, checkout: 'shared', dependsOn: [], origin: { kind: 'person' }, createdAt: 1, updatedAt: 1, receipt: null },
    activity: 'working', waitingOn: [],
    members: [{ id: 'seat-1', closed: null, session: { runtime: 'codex', sessionId: 'c1' } }],
    board: state, receipt: null, problem: null,
  } as unknown as GoalView
  const { store } = rig(undefined, undefined, {}, goal)
  await render(store)

  seatMenu(row('Codex'))
  const remove = menuRow('Remove from Team')
  expect(remove).toBeDefined()

  act(() => (remove as HTMLButtonElement).click())
  expect(store.releaseGoal).toHaveBeenCalledWith(ROOM, 'seat-1')
  // The conversation itself is untouched: nothing here closes or deletes it.
  expect(store.openSession).not.toHaveBeenCalled()
  vi.useRealTimers()
})

const seatGoal = (): GoalView => ({ ...GOAL, members: [{ id: 'seat-1', closed: null, session: { runtime: 'codex', sessionId: 'c1' } }] } as unknown as GoalView)

it('stops one Seat only after its question, and keeps it on the Team', async () => {
  const { store } = rig(undefined, undefined, {}, seatGoal())
  await render(store)
  await seatAction('Codex', 'Stop this seat…')
  expect(store.stopSeat).not.toHaveBeenCalled()
  const question = document.body.querySelector('[role="alertdialog"]')!
  expect(question.textContent).toContain('Its conversation is kept.')
  await act(async () => [...question.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Stop seat')!.click())
  expect(store.stopSeat).toHaveBeenCalledExactlyOnceWith(ROOM, 'seat-1')
  expect(store.releaseGoal).not.toHaveBeenCalled()
  expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
})

const stoppedGoal = (): GoalView => ({ ...GOAL, members: [
  { id: 'seat-1', openedAt: 1, closed: null, session: { runtime: 'codex', sessionId: 'c1' }, agent: { name: 'Writer' } },
  { id: 'seat-2', openedAt: 2, closed: { at: 3 }, session: { runtime: 'claude', sessionId: 'k1' }, agent: { name: 'Reviewer' }, seatLabel: 'Claude Code · Haiku', ran: { on: [{ model: 'Haiku', effort: null }], workedMs: 1000 } },
] } as unknown as GoalView)

it('opens the kept conversation of a stopped Seat, not the Team’s Chat (#2830)', async () => {
  const { store, says } = rig([CODEX], undefined, {}, stoppedGoal())
  await render(store)
  await seatAction('Reviewer', 'Open conversation')
  // The Team goes on; news from it does not take the reader back to the Chat.
  await says('Still working.')
  expect(row('Reviewer').closest('[data-slot="list-row"]')?.getAttribute('aria-current')).toBe('true')
  expect(container.querySelector('[data-columns="1"]')).not.toBeNull()
  expect(store.openTeamMemberChat).toHaveBeenCalledWith(ROOM, sessionKey('claude', 'k1'))
})

it('keeps a stopped Seat’s agent on its row, and does not offer to stop it again (#2830)', async () => {
  const { store } = rig([CODEX], undefined, {}, stoppedGoal())
  await render(store)
  expect(row('Reviewer').textContent).toContain('Haiku')
  expect(row('Reviewer').closest('[data-slot="list-row"]')?.querySelector('svg.brand')?.getAttribute('class')).toContain('brand-claude')
  expect(row('Reviewer').closest('[data-slot="list-row"]')?.getAttribute('aria-label')).toBe('Reviewer · Claude Code · Haiku · Stopped')
  seatMenu(row('Reviewer'))
  expect(menuRow('Open conversation').disabled).toBe(false)
  expect(menuRows().some(one => one.textContent?.includes('Stop this seat'))).toBe(false)
})

it('says Done of a Seat that had finished its card when the Run was stopped, and Stopped of the one at work', async () => {
  const card = state.intents[0]!
  const execution: FlowExecution = { version: 2, id: 'stopped-run', goal: ROOM, document: FLOW_DOCUMENT, state: 'stopped', end: { kind: 'stopped', by: 'person' },
    reason: 'You stopped this Run.', operations: [], legacyRun: null, rounds: [
      { n: 1, role: 'writer', cards: [81], seats: ['seat-1'], state: 'closed', cause: 'seed', evidence: [] },
      { n: 2, role: 'reviewer', cards: [82], seats: ['seat-2'], state: 'running', cause: 'rule', evidence: [] },
    ] }
  const { store } = rig(undefined, undefined, { intents: [{ ...card, id: 81, state: 'done' }, { ...card, id: 82, state: 'claimed' }] },
    { ...stoppedGoal(), members: stoppedGoal().members.map(one => ({ ...one, closed: { at: 3 } })) } as unknown as GoalView, new Map([[execution.id, execution]]))
  await render(store)
  const said = (name: string) => row(name).closest('[data-slot="list-row"]')?.getAttribute('aria-label')
  expect(said('Writer')).toMatch(/· Done$/)
  expect(said('Reviewer')).toMatch(/· Stopped$/)
})

it('says Done of the Seat that took a card over from one out of quota, and not of the one that left it', async () => {
  const card = state.intents[0]!
  const execution: FlowExecution = { version: 2, id: 'stopped-run', goal: ROOM, document: FLOW_DOCUMENT, state: 'stopped', end: { kind: 'stopped', by: 'person' },
    reason: 'You stopped this Run.', operations: [{ key: 'seat:1', kind: 'seat', state: 'finished', card: 81, seat: 'seat-2' }], legacyRun: null, rounds: [
      // The Seat that takes over is added behind the one it takes over from.
      { n: 1, role: 'writer', cards: [81], seats: ['seat-1', 'seat-2'], state: 'closed', cause: 'seed', evidence: [] },
    ] }
  const { store } = rig(undefined, undefined, { intents: [{ ...card, id: 81, state: 'done' }] },
    { ...stoppedGoal(), members: stoppedGoal().members.map(one => ({ ...one, closed: { at: 3 } })) } as unknown as GoalView, new Map([[execution.id, execution]]))
  await render(store)
  const said = (name: string) => row(name).closest('[data-slot="list-row"]')?.getAttribute('aria-label')
  expect(said('Writer')).toMatch(/· Stopped$/)
  expect(said('Reviewer')).toMatch(/· Done$/)
})

it('keeps the question open and says why when a Seat could not be stopped', async () => {
  const { store } = rig(undefined, undefined, {}, seatGoal())
  vi.mocked(store.stopSeat).mockRejectedValueOnce(new Error('Card storage unavailable.'))
  await render(store)
  await seatAction('Codex', 'Stop this seat…')
  const question = document.body.querySelector('[role="alertdialog"]')!
  await act(async () => [...question.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Stop seat')!.click())
  expect(question.textContent).toContain('Card storage unavailable.')
})

it('sends the body back to the chat when the member opened on its own is released', async () => {
  const goal = {
    goal: { id: ROOM, root: '/repo', cwd: '/repo', sentence: 'Checkout rewrite', state: 'open', revision: 1, checkout: 'shared', dependsOn: [], origin: { kind: 'person' }, createdAt: 1, updatedAt: 1, receipt: null },
    activity: 'working', waitingOn: [],
    members: [{ id: 'seat-1', closed: null, session: { runtime: 'codex', sessionId: 'c1' } }],
    board: state, receipt: null, problem: null,
  } as unknown as GoalView
  const { store } = rig(undefined, undefined, {}, goal)
  await render(store)
  memberList()
  await act(async () => { row('Codex').click() })
  memberList()
  expect(row('Codex').closest('[data-slot="list-row"]')?.getAttribute('aria-current')).toBe('true')

  seatMenu(row('Codex'))
  const remove = menuRow('Remove from Team')
  await act(async () => { remove.click() })
  await act(async () => {})
  await expectChatSelected()
})

it.each([false, true])('reports a refused Remove using the refreshed membership (Seat closed: %s)', async closed => {
  const seat = { id: 'seat-1', closed: null, session: { runtime: 'codex', sessionId: 'c1' } } as GoalView['members'][number]
  const active = { ...GOAL, members: [seat] }
  const { store } = rig([CODEX], undefined, {}, active)
  const original = store.getSnapshot()
  const failure = 'Card storage unavailable.'
  const refreshed: GoalView = closed ? { ...active, members: [], problem: failure, retryRelease: { seat: seat.id, label: 'Reviewer' } } : active
  const afterRelease = { ...original, goals: new Map([[ROOM, refreshed]]) }
  vi.mocked(store.releaseGoal).mockImplementationOnce(async () => {
    Object.assign(store, { getSnapshot: () => afterRelease })
    throw new Error(failure)
  })
  await render(store)
  await seatAction('Codex', 'Remove from Team')
  await render(store)
  expect(store.releaseGoal).toHaveBeenCalledWith(ROOM, seat.id)
  expect(container.textContent).not.toContain('the member is still in the room')
  expect(container.textContent?.split(failure)).toHaveLength(2)
  expect([...container.querySelectorAll('button')].some(button => button.textContent === 'Retry release')).toBe(closed)
})

it('takes a released member’s tile off the grid with it', async () => {
  const goal = {
    goal: { id: ROOM, root: '/repo', cwd: '/repo', sentence: 'Checkout rewrite', state: 'open', revision: 1, checkout: 'shared', dependsOn: [], origin: { kind: 'person' }, createdAt: 1, updatedAt: 1, receipt: null },
    activity: 'working', waitingOn: [],
    members: [{ id: 'seat-1', closed: null, session: { runtime: 'codex', sessionId: 'c1' } }],
    board: state, receipt: null, problem: null,
  } as unknown as GoalView
  const { store } = rig(undefined, undefined, {}, goal)
  await render(store)
  const watch = watchAction('Codex')
  await act(async () => { watch.click() })
  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(1)

  seatMenu(row('Codex'))
  const remove = menuRow('Remove from Team')
  await act(async () => { remove.click() })
  await act(async () => {})
  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(0)
  expect(store.lastView().sideBySide).toBeUndefined()
  // The rail and the body agree: the room's chat is open, not an empty Side by side.
  await expectChatSelected()
})

/**
 * A column opens the conversation it is about to draw.
 *
 * Every other surface that puts a transcript on screen opens it first. This
 * one never had to: the rail could only list a member the desk was already
 * holding, so the session was always in the snapshot by the time a column
 * mounted. Listing members that are *not* open broke that assumption, and
 * without the fix a click on one mounted `Conversation` over nothing — the
 * generic empty state, in a column headed by the member's own name.
 *
 * `reveal: false` is the load-without-navigating half: the column already is
 * the pane, and revealing would replace the room around it.
 */
it('opens an away member’s conversation when it goes into a column', async () => {
  const { store } = rig([{ ...CLAUDE, here: false }])
  await render(store)

  memberList()
  act(() => row('Opus').click())
  await act(async () => {})

  expect(store.openSession).toHaveBeenCalledWith('k1', { runtime: 'claude', reveal: false, shown: true })
})

it('does not re-open a member the desk already holds', async () => {
  // CODEX is `here`, and the rig's snapshot carries its session.
  const { store } = rig([CODEX])
  await render(store)

  memberList()
  act(() => row('Codex').click())
  await act(async () => {})

  expect(store.openSession).not.toHaveBeenCalled()
})

it.each(['column', 'tile'] as const)('hydrates retained metadata in a member %s and reloads it after reconnect', async (surface) => {
  const { store } = rig([CODEX])
  const key = sessionKey('codex', 'c1')
  const full = store.getSnapshot().sessions.get(key)!
  const metadata = { ...full, itemsLoaded: false, turns: [] }
  let snapshot: AppSnapshot = { ...store.getSnapshot(), sessions: new Map([[key, metadata]]) }
  vi.spyOn(store, 'getSnapshot').mockImplementation(() => snapshot)
  let finish!: () => void
  const open = store.openSession as ReturnType<typeof vi.fn>
  open.mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
  await render(store)
  // A member that is not on screen stays metadata-only.
  expect(open).not.toHaveBeenCalled()
  if (surface === 'column') await clickRailOpen(container, 'Codex')
  else await clickRailWatch(container, 'Codex')
  expect(open).toHaveBeenCalledExactlyOnceWith('c1', { runtime: 'codex', reveal: false, shown: true })

  // Unrelated traffic and repeated metadata syncs do not duplicate an in-flight read.
  snapshot = { ...snapshot, sessions: new Map([[key, { ...metadata }]]) }
  await render(store)
  expect(open).toHaveBeenCalledTimes(1)
  snapshot = { ...snapshot, sessions: new Map([[key, full]]) }
  await act(async () => { finish() })
  await render(store)
  expect(open).toHaveBeenCalledTimes(1)

  // The same mounted column must ask again when a reconnect unloads its body.
  snapshot = { ...snapshot, sessions: new Map([[key, metadata]]) }
  await render(store)
  expect(open).toHaveBeenCalledTimes(2)
  expect(container.querySelector('[data-testid="conversation"]')?.textContent).toContain(String(key))
  await act(async () => { finish() })
})

it('hydrates retained metadata in restored Side by side tiles', async () => {
  const { store } = rig([CODEX, CLAUDE])
  const first = sessionKey('codex', 'c1')
  const second = sessionKey('claude', 'k1')
  const full = store.getSnapshot().sessions.get(first)!
  const snapshot = { ...store.getSnapshot(), sessions: new Map([
    [first, { ...full, itemsLoaded: false }],
    [second, { ...full, id: sessionId('k1'), runtime: runtimeId('claude') }],
  ]) }
  vi.spyOn(store, 'getSnapshot').mockReturnValue(snapshot)
  await act(async () => {
    root.render(<StoreProvider store={store}><MountProvider scope={{ area: 'main', id: 'pane-1',
      view: { kind: 'room', room: ROOM, framePage: 'room', watching: [first, second] } }}>
      <TeamTest room={ROOM} />
    </MountProvider></StoreProvider>)
  })
  expect(store.openSession).toHaveBeenCalledExactlyOnceWith('c1', { runtime: 'codex', reveal: false, shown: true })
  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(2)
})

it('retries an unread member on reconnect without retrying on unrelated traffic', async () => {
  const { store } = rig([CODEX])
  const key = sessionKey('codex', 'c1')
  const metadata = { ...store.getSnapshot().sessions.get(key)!, itemsLoaded: false }
  let snapshot: AppSnapshot = { ...store.getSnapshot(), sessions: new Map([[key, metadata]]) }
  vi.spyOn(store, 'getSnapshot').mockImplementation(() => snapshot)
  // openSession reports a failed read and resolves without hydrating the body.
  await render(store)
  await clickRailOpen(container, 'Codex')
  expect(store.openSession).toHaveBeenCalledTimes(1)
  snapshot = { ...snapshot, sessions: new Map([[key, { ...metadata }]]) }
  await render(store)
  expect(store.openSession).toHaveBeenCalledTimes(1)
  snapshot = { ...snapshot, status: 'connecting' }
  await render(store)
  expect(store.openSession).toHaveBeenCalledTimes(1)
  snapshot = { ...snapshot, status: 'open' }
  await render(store)
  expect(store.openSession).toHaveBeenCalledTimes(2)
})

/**
 * A column that failed to open tries again when it is put up again.
 *
 * The guard remembered the *attempt*, not the outcome, so one transient
 * failure — the agent briefly down, a timeout — was permanent for the life of
 * the pane: the agent comes back, the person closes the column and reopens
 * it, and nothing asks a second time. The column sits on the conversation's
 * own empty state with no way back but a remount. Both round-two reviewers
 * found this independently.
 */
it('asks again for a member whose conversation failed to open', async () => {
  const { store } = rig([{ ...CLAUDE, here: false }])
  ;(store.openSession as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('the agent is down'))
  await render(store)

  // Open it — the attempt fails.
  memberList()
  act(() => row('Opus').click())
  await act(async () => {})
  expect(store.openSession).toHaveBeenCalledTimes(1)

  // Close the column and open it again: the guard must not still be holding
  // the failure from a moment ago.
  act(() => row('Chat').click())
  await act(async () => {})
  memberList()
  act(() => row('Opus').click())
  await act(async () => {})
  expect(store.openSession).toHaveBeenCalledTimes(2)
})

/**
 * One member set to hold, in a room where the others may talk.
 *
 * Board-only is this decision taken for everybody at once, and it was the
 * only one on offer: `team/inbound` carried the per-conversation setting the
 * whole time with nothing anywhere to press. A room is rarely uniform — one
 * member is mid-refactor and the other nine may be interrupted — and saying
 * so used to mean silencing the room.
 */
it('sets one member’s inbound from Seat More, leaving the room’s own switch alone', async () => {
  const { store } = rig()
  await render(store)
  await act(async () => row('Chat').click())
  seatMenu(row('Codex'))
  for (const mode of ['Accept messages', 'Hold messages', 'Refuse messages']) expect(menuRow(mode)).toBeTruthy()
  await act(async () => menuRow('Hold messages').click())
  expect(store.setTeamInbound).toHaveBeenCalledWith('codex', 'c1', 'hold')
  expect(store.teamMessaging).not.toHaveBeenCalled()
  expect(container.textContent).toContain('Talk to the whole Team')
})

/** A person's post goes to every Seat; only an agent's message can be held or refused. */
it('counts a Seat that refuses agents’ messages among those who read what a person writes', async () => {
  const { store } = rig([{ ...CODEX, inbound: 'refuse' }, { ...CLAUDE, inbound: 'hold' }])
  await render(store)
  await act(async () => row('Chat').click())
  expect(container.textContent).toContain('Talk to the whole Team')
  expect(container.textContent).toContain('both read what you write here.')
})

/* A mouse entering emits both pointer compatibility and native mouse events.
   Base UI owns the latter; HarnessDesk's control exclusion owns the former. */
const rest = (spot: Element): void => {
  act(() => {
    spot.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
    spot.closest('[data-slot="hover-card-trigger"]')?.dispatchEvent(new MouseEvent('mouseenter'))
  })
  act(() => {
    vi.advanceTimersByTime(1000)
  })
}

const leave = (spot: Element): void => {
  act(() => {
    spot.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }))
    const trigger = spot.closest('[data-slot="hover-card-trigger"]') ?? spot
    trigger.dispatchEvent(
      new MouseEvent('mouseleave', { relatedTarget: document.body, clientX: -1, clientY: -1 }),
    )
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: -1, clientY: -1 }))
  })
  act(() => {
    vi.advanceTimersByTime(1000)
  })
}

/** The element holding these words: what a pointer is on when it rests on them. */
const textAt = (within: Element, text: string): Element => {
  const walker = document.createTreeWalker(within, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent?.trim() === text && node.parentElement) return node.parentElement
  }
  throw new Error(`nothing here reads “${text}”`)
}

/**
 * The words open the card, not only the tile.
 *
 * The rail's card hung off the member's mark alone, so resting on the nickname
 * — or on the line under it, "has not used the board" — did nothing, while the
 * icon a few pixels to the left opened it. The whole row is the trigger now.
 */
it('opens member information from its mark while Seat actions remain separate', async () => {
  vi.useFakeTimers()
  const { store } = rig([CODEX, { ...CLAUDE, here: false }])
  await render(store)
  const mark = row('Opus').querySelector('[data-slot="hover-card-trigger"]')!
  rest(mark)
  expect(document.querySelector('[data-popup-kind="info-card"]')?.textContent).toContain('Opus')
  leave(mark)
  expect(mark.hasAttribute('data-popup-open')).toBe(false)
  vi.useRealTimers()
})

it('Open conversation in Seat actions opens exactly that member', async () => {
  const { store } = rig()
  await render(store)
  await seatAction('Opus', 'Open conversation')
  expect(container.querySelector('[data-testid="conversation"]')?.textContent).toContain(sessionKey('claude', 'k1'))
  await expectChatSelected()
})

it('Watch beside in Seat actions opens the grid without opening a full member page', async () => {
  const { store } = rig()
  await render(store)
  await clickRailWatch(container, 'Opus')
  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(1)
  expect(store.lastView().sideBySide?.tiles).toEqual([sessionKey('claude', 'k1')])
  await expectChatSelected()
})

it('a pointer over Seat More does not open member information, then the mark does', async () => {
  vi.useFakeTimers()
  const { store } = rig()
  await render(store)
  const opus = row('Opus')
  const more = opus.querySelector('button[title="Actions for Opus"]')!
  const mark = opus.querySelector('[data-slot="hover-card-trigger"]')!
  rest(more)
  expect(mark.hasAttribute('data-popup-open')).toBe(false)
  rest(mark)
  expect(mark.hasAttribute('data-popup-open')).toBe(true)
  vi.useRealTimers()
})

it('keyboard focus on Seat More opens no hover card', async () => {
  vi.useFakeTimers()
  const { store } = rig()
  await render(store)
  const more = row('Opus').querySelector<HTMLButtonElement>('button[title="Actions for Opus"]')!
  act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Tab' })); more.focus() })
  act(() => vi.advanceTimersByTime(1000))
  expect(document.activeElement).toBe(more)
  expect(document.querySelector('[data-popup-kind="info-card"]')).toBeNull()
  vi.useRealTimers()
})

it('Seat More is the row’s native keyboard action and exposes a native Open action', async () => {
  const { store } = rig()
  await render(store)
  const more = row('Opus').querySelector<HTMLButtonElement>('button[title="Actions for Opus"]')!
  expect(more.tagName).toBe('BUTTON')
  expect(more.tabIndex).toBe(0)
  act(() => { more.focus(); more.click() })
  const open = menuRow('Open conversation')
  expect(open.tagName).toBe('BUTTON')
  act(() => open.click())
  expect(container.querySelector('[data-testid="conversation"]')?.textContent).toContain(sessionKey('claude', 'k1'))
})

it('opens the room member card from a tile identity', async () => {
  vi.useFakeTimers()
  const { store } = rig()
  await render(store)

  memberList()
  await clickRailWatch(container, 'Opus')
  await act(async () => {})
  const head = [...container.querySelectorAll('[data-slot="side-by-side-tile"] header')].find((one) =>
    one.textContent?.includes('Opus'),
  )
  if (!head) throw new Error('no tile head for the watched member')

  rest(textAt(head, 'Opus'))
  expect(document.querySelector('[data-popup-kind="info-card"]')?.textContent).toContain('Opus')
  vi.useRealTimers()
})

it('a held member says so on its row, and an accepting one says nothing', async () => {
  const { store } = rig([{ ...CODEX, inbound: 'hold' }, CLAUDE])
  await render(store)

  expect(row('Codex').getAttribute('aria-label')).toContain('messages held')
  /* The control, and the reason `accept` has no words: it is the default on
     every member of every room, and a row that announced it would announce it
     forever. */
  expect(row('Opus').textContent).not.toContain('messages')
})

it('a refused member outranks what it is holding, because it explains the silence', async () => {
  /* The one second line somebody chose. A member set to refuse that is also
     on a task used to show the task and hide the reason its messages were
     going nowhere — which is the state this control exists to make visible. */
  const { store } = rig([{ ...CODEX, inbound: 'refuse' }, CLAUDE])
  await render(store)
  // Codex holds intent #1 in this fixture, so the row has two things it
  // could say and this asserts which one wins.
  expect(row('Codex').getAttribute('aria-label')).toContain('messages refused')
  expect(row('Codex').getAttribute('aria-label')).not.toContain('Migrate auth callers')
})

it('the room’s top row carries the window’s own controls when the sidebar is not beside it', async () => {
  /* A room is the other thing the middle can show, and in a window too narrow
     for the sidebar's column this row is the only way back to the sidebar —
     without the controls a room was somewhere to arrive and not leave but by
     ⌘B, which a phone does not have. */
  const { store } = rig()
  const bar = (): Element | null => container.querySelector('header')
  const toggle = (): Element | null => bar()?.querySelector('button[aria-label="Show sidebar"]') ?? null

  await render(store)
  expect(toggle()).toBeNull()

  const snapshot = { ...store.getSnapshot(), narrowWindow: true }
  await render({ ...store, getSnapshot: () => snapshot } as unknown as AppStore)
  expect(toggle()).not.toBeNull()
})

it('a name or a mode set in another view is drawn here when the room’s state arrives', async () => {
  /* Two panes on one room, or two windows, or another client: the one that
     sets a member to hold is told by its own answer, and every other view only
     by the room's state. The roster is a pull, and before the state carried
     the mode the others kept drawing the old one. */
  const { store, pushes } = rig()
  await render(store)
  // The control: the roster as fetched, holding nothing.
  expect(row('Codex').getAttribute('aria-label')).not.toContain('messages held')

  await pushes({
    nicknames: { [sessionKey('codex', 'c1')]: 'Mender' },
    inbound: { [sessionKey('codex', 'c1')]: 'hold' },
  })
  expect(row('Mender').getAttribute('aria-label')).toContain('messages held')
  // From the push alone: the roster was not asked for again.
  expect(store.teamPeers).toHaveBeenCalledTimes(1)
})

/*
 * A wrapped Goal's receipt is where its unresolved findings are carried
 * from, and where each is opened: the carry action and the finding's own
 * history are reached from there, not from anywhere a live Goal draws.
 */
it('a wrapped Goal’s receipt offers to carry its unresolved findings and opens a finding’s history', async () => {
  const A = 'a'.repeat(40)
  const unresolved = {
    id: 'finding-open', origin: { goal: ROOM, run: 'run-1', round: 2, card: 1, seat: 'seat-1', at: A }, ownerGoal: ROOM,
    title: 'Still open', body: '', category: 'ordinary', blocking: true, related: null, anchor: null,
    lifecycle: { state: 'open', confirmed: false, repairs: [] }, sequence: 1, evidence: [], posted: [], restored: false, problem: null,
  }
  const receipt = {
    version: 1, id: 'receipt-1', goal: ROOM, sentence: 'Checkout rewrite', wrappedAt: 1, summary: 'Done.',
    cards: [], seats: [], evidence: [], answers: [], lanes: [], citations: [], gaps: [], revisions: [],
    findings: { version: 1, evidence: [], overrides: [], findings: [unresolved] },
  }
  const goal = {
    goal: { id: ROOM, root: '/repo', cwd: '/repo', sentence: 'Checkout rewrite', state: 'wrapped', revision: 5, checkout: 'shared', dependsOn: [], origin: { kind: 'person' }, createdAt: 1, updatedAt: 1, receipt: 'receipt-1' },
    activity: null, waitingOn: [], members: [], board: state, receipt, problem: null,
  } as unknown as GoalView
  const { store } = rig(undefined, undefined, {}, goal)
  Object.assign(store, { readFinding: vi.fn(async () => ({ finding: unresolved, records: [], seat: null, next: null, problem: null })) })
  await render(store)
  await pickTeamPage('Receipt')
  const carry = [...document.body.querySelectorAll('button')].find((one) => one.textContent === 'Carry unresolved findings…')
  expect(carry).toBeDefined()
  const opener = [...document.body.querySelectorAll('button')].find((one) => one.textContent?.includes('Still open'))!
  await act(async () => { opener.click() })
  expect(store.readFinding).toHaveBeenCalledWith(ROOM, 'finding-open')
})

it('lists Flow Seats from the Goal when the older roster is empty, and defaults to Overview', async () => {
 const view = { ...GOAL, members: [
  { id:'writer-seat', session:{runtime:'codex',sessionId:'c1'}, role:'writer', openedAt:1, closed:null, agent:{name:'Writer'} },
  { id:'reviewer-seat', session:{runtime:'claude',sessionId:'k1'}, role:'reviewer', openedAt:1, closed:null, agent:{name:'Reviewer'} },
 ] } as unknown as GoalView
 const execution = {version:2,id:'overview-run',goal:ROOM,state:'settled',reason:null,legacyRun:null,operations:[],rounds:[],document:{format:'agents',flow:{...FLOW_DOCUMENT.flow,name:'Build and review',roles:[],rules:[]}}} as unknown as FlowExecution
 const {store}=rig([],undefined,{members:[],intents:[]},view,new Map([[execution.id,execution]]))
 await render(store)
 expect(container.querySelector('[data-slot="team-overview"]')).not.toBeNull()
 expect(memberList().querySelectorAll('[data-slot="hover-card-trigger"]')).toHaveLength(2)
 expect(container.textContent).not.toContain('No agents in this Team yet')
 expect(memberList().querySelectorAll('[data-slot="list-row"]')).toHaveLength(2)
})

it('says every Seat has stopped, not that the Team has no agents, when Details still lists its Seats (#2322)', async () => {
 const view = { ...GOAL, members: [], pastMembers: [
  { id:'writer-seat', session:{runtime:'codex',sessionId:'c1'}, role:'writer', openedAt:1, closed:{at:2,reason:'released'}, agent:{name:'Writer'} },
  { id:'reviewer-seat', session:{runtime:'claude',sessionId:'k1'}, role:'reviewer', openedAt:1, closed:{at:2,reason:'released'}, agent:{name:'Reviewer'} },
 ] } as unknown as GoalView
 const execution = {version:2,id:'overview-run',goal:ROOM,state:'stopped',reason:null,legacyRun:null,operations:[],rounds:[],document:{format:'agents',flow:{...FLOW_DOCUMENT.flow,name:'Build and review',roles:[],rules:[]}}} as unknown as FlowExecution
 const {store}=rig([],undefined,{members:[],intents:[]},view,new Map([[execution.id,execution]]))
 await render(store)
 await pickTeamPage('Chat')
 expect(container.textContent).toContain('Every Seat in this Team has stopped. Add one from Seats in Details.')
 expect(container.textContent).not.toContain('No agents in this Team yet')
})

it('opens Overview when the cached Run arrives, and preserves a later choice of Chat', async () => {
  const runs = new Map<string, FlowExecution>()
  const { store, pushes } = rig([], undefined, { members: [] }, GOAL, runs)
  await render(store)
  expect(container.querySelector('[data-slot="team-overview"]')).not.toBeNull()
  const execution = {
    version: 2, id: 'later-run', goal: ROOM, state: 'settled', reason: null,
    legacyRun: null, operations: [], rounds: [],
    document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Build and review', roles: [], rules: [] } },
  } as unknown as FlowExecution
  runs.set(execution.id, execution)
  await pushes({ updatedAt: 2 })
  expect(container.querySelector('[data-slot="team-overview"]')).not.toBeNull()
  const chat = row('Chat')
  await act(async () => { chat.click() })
  await pushes({ updatedAt: 3 })
  expect(container.querySelector('[data-slot="team-overview"]')).toBeNull()
})

it('keeps a finished Seat on the rail with a quiet Done state after its process rests', async () => {
  const view = { ...GOAL, members: [{
    id: 'reviewer-seat', session: { runtime: 'claude', sessionId: 'k1' },
    role: 'reviewer', openedAt: 1, closed: null, agent: { name: 'Reviewer' },
  }] } as unknown as GoalView
  const finished = { ...state.intents[0]!, state: 'done', claim: null } as Intent
  const { store } = rig([], undefined, { members: [], intents: [finished], channel: [{
    id: 'completed-review', kind: 'signal', at: 2, signal: 'completed', intent: finished.id, title: finished.title,
    by: { kind: 'agent', runtime: runtimeId('claude'), sessionId: 'k1', title: 'Reviewer' },
  }] }, view)
  await render(store)
  const rail = memberList()!
  expect(rail.textContent).toContain('Reviewer')
  expect(rail.textContent).toContain('Done')
  expect(rail.querySelector('[data-slot="list-row"] [data-slot="state-mark"][data-state="done"]')?.textContent).toBe('Done')
})

it('includes recorded spend from earlier Seats using the runtime capabilities already in the window', async () => {
  const execution = {
    version: 2, id: 'spend-run', goal: ROOM, state: 'settled', reason: null,
    legacyRun: null, operations: [], rounds: [],
    document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Build and review', roles: [], rules: [] } },
  } as unknown as FlowExecution
  const metric = (value: number) => ({ value, quality: 'exact', coverage: 'complete', basis: 'vendorMetered' })
  const usage = {
    goal: ROOM, provenance: { state: 'available' }, totals: { turns: metric(3) }, seats: [],
    breakdowns: [{ dimension: 'seat', rows: [{
      goal: ROOM, seat: 'earlier-writer', session: { runtime: 'codex', sessionId: 'earlier-session' },
      amounts: { usd: metric(0.8) },
    }] }],
  } as unknown as InsightReport
  const { store } = rig([], [{ id: 'codex', presentation: { name: 'Assistant' }, capabilities: { metered: true } }],
    { members: [] }, GOAL, new Map([[execution.id, execution]]))
  Object.assign(store, { readGoalInsight: vi.fn(async () => usage) })
  await render(store)
  expect(store.readGoalInsight).toHaveBeenCalledWith(ROOM)
  expect(container.querySelector('[aria-label="Run"]')?.textContent).not.toContain('$0.80')
})

it('shares one usage reader between Work and its Run and stops polling when both are left', async () => {
 const runs = new Map<string,FlowExecution>()
 const {store,pushes}=rig([],undefined,{members:[]},GOAL,runs)
 const readGoalInsight=vi.fn(async()=>null)
 Object.assign(store,{readGoalInsight})
 await render(store)
 expect(readGoalInsight).toHaveBeenCalledTimes(1)
 const pick=pickTeamPage
 await pick('Work')
 expect(readGoalInsight).toHaveBeenCalledTimes(1)
 await pick('Chat')
 await pushes({intents:state.intents.map(one=>({...one,state:'done',claim:null})) as Intent[]})
 expect(readGoalInsight).toHaveBeenCalledTimes(1)
 runs.set('usage-run',{version:2,id:'usage-run',goal:ROOM,state:'running',reason:null,legacyRun:null,operations:[],rounds:[],document:{format:'agents',flow:{...FLOW_DOCUMENT.flow,name:'Build',roles:[],rules:[]}}} as unknown as FlowExecution)
 await pushes({updatedAt:3})
 expect(readGoalInsight).toHaveBeenCalledTimes(1)
 vi.useFakeTimers()
 try {
  await pick('Work')
  expect(readGoalInsight).toHaveBeenCalledTimes(2)
  await act(async()=>{await vi.advanceTimersByTimeAsync(60_000)})
  expect(readGoalInsight).toHaveBeenCalledTimes(3)
  await pick('Chat')
  await act(async()=>{await vi.advanceTimersByTimeAsync(60_000)})
  expect(readGoalInsight).toHaveBeenCalledTimes(3)
 } finally {vi.useRealTimers()}
})

it('keeps a single room usage poller for a historical Run while the current Run is active', async () => {
  const current: FlowExecution = { version: 2, id: 'current-usage', goal: ROOM, state: 'running', reason: null,
    legacyRun: null, operations: [], rounds: [], document: FLOW_DOCUMENT }
  const previous: FlowExecution = { ...current, id: 'previous-usage', state: 'stopped' }
  const { store } = rig([], undefined, { members: [] }, GOAL, new Map([[previous.id, previous], [current.id, current]]))
  const read = vi.fn(async () => null)
  Object.assign(store, { readGoalInsight: read })
  vi.useFakeTimers()
  try {
    await render(store)
    expect(read).toHaveBeenCalledOnce()
    const choose = container.querySelector<HTMLSelectElement>('select[aria-label="Choose a Run"]')!
    expect(choose.value).toBe(current.id)
    await act(async () => { choose.value = previous.id; choose.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(choose.value).toBe(previous.id)
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(read).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})
it('reads shared usage for open Details in Chat and stops when Details closes', async () => {
  const execution: FlowExecution = { version: 2, id: 'details-usage', goal: ROOM, state: 'running', reason: null,
    legacyRun: null, operations: [], rounds: [], document: FLOW_DOCUMENT }
  const { store } = rig([], undefined, { members: [] }, GOAL, new Map([[execution.id, execution]]))
  let snapshot = store.getSnapshot()
  const read = vi.fn(async () => null)
  Object.assign(store, { getSnapshot: () => snapshot, readGoalInsight: read })
  vi.useFakeTimers()
  try {
    await render(store)
    expect(read).toHaveBeenCalledOnce()
    await pickTeamPage('Chat')
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(read).toHaveBeenCalledOnce()
    snapshot = { ...snapshot, workbench: { ...snapshot.workbench, frameTools: { [`team:${ROOM}`]: { tool: 'details', mode: 'details', open: true } } } }
    await render(store)
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(read).toHaveBeenCalledTimes(3)
    snapshot = { ...snapshot, workbench: { ...snapshot.workbench, frameTools: {} } }
    await render(store)
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(read).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})

it('keeps shared Run usage through pending and failed refreshes, ordered against older or other-owner answers', async () => {
  const { overviewReport, overviewTeamStore } = await import('../preview/team-overview-fixture')
  const report = overviewReport()
  const usage = { ...report, goal: ROOM, breakdowns: report.breakdowns.map(part => ({ ...part,
    rows: part.rows.filter(row => row.seat === 'seat-0').map(row => ({ ...row, goal: ROOM, seat: 'writer' })),
  })) }
  const execution: FlowExecution = { version: 2, id: 'usage-retained', goal: ROOM, document: FLOW_DOCUMENT,
    state: 'running', reason: null, legacyRun: null, operations: [{ key: 'seat-1', kind: 'seat', state: 'finished', card: 1, seat: 'writer' }],
    rounds: [{ n: 1, role: 'reviewer', cards: [1], seats: ['writer'], state: 'running', cause: 'seed', evidence: [] }] }
  const make = () => rig([], [{ id: 'codex', presentation: { name: 'Assistant' }, capabilities: { metered: true } }], {},
    { ...GOAL, members: [{ ...overviewTeamStore().getSnapshot().goals.get('overview-team')!.members[0]!, id: 'writer', session: { runtime: runtimeId('codex'), sessionId: sessionId('c1') } }] },
    new Map([[execution.id, execution]]))
  const newer = { ...usage, breakdowns: usage.breakdowns.map(part => ({ ...part, rows: part.rows.map(row => ({ ...row,
    amounts: { ...row.amounts, usd: { ...row.amounts.usd, value: 1.28 } },
  })) })) }
  let finish!: (value: InsightReport) => void
  const read = vi.fn().mockResolvedValueOnce(usage).mockRejectedValueOnce(new Error('Unavailable'))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValueOnce(newer)
    .mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const first = make()
  Object.assign(first.store, { readGoalInsight: read })
  vi.useFakeTimers()
  try {
    await render(first.store)
    // In Recent activity, a linked agent row opens its conversation. Read the recorded row in the timeline.
    const fullRecord = [...container.querySelectorAll('button')].find(button => button.textContent === 'Full record')!
    await act(async () => fullRecord.click())
    await act(async () => container.querySelector<HTMLButtonElement>('[data-row="card-1-1"]')!.click())
    const cost = () => container.querySelector('[data-slot="run-inspector"]')?.textContent ?? ''
    expect(cost()).toContain('$0.64')
    expect(read).toHaveBeenCalledOnce()
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(read).toHaveBeenCalledTimes(2)
    expect(cost()).toContain('$0.64')
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(read).toHaveBeenCalledTimes(3)
    expect(cost()).toContain('$0.64')
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(read).toHaveBeenCalledTimes(4)
    expect(cost()).toContain('$1.28')
    await act(async () => finish(usage))
    expect(cost()).toContain('$1.28')
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(read).toHaveBeenCalledTimes(5)
    const next = make()
    const nextRead = vi.fn().mockImplementation(() => new Promise(() => {}))
    Object.assign(next.store, { readGoalInsight: nextRead })
    await render(next.store)
    expect(nextRead).toHaveBeenCalledOnce()
    expect(cost()).toContain('Not recorded')
    expect(cost()).not.toContain('$0.00')
    await act(async () => finish(usage))
    expect(cost()).toContain('Not recorded')
    expect(cost()).not.toContain('$0.64')
  } finally { vi.useRealTimers() }
})

it('opens a read-only Run from the rail and Overview, and keeps selection in the pane', async () => {
  const execution = { version: 2, id: 'timeline-run', goal: ROOM, state: 'running', brief: 'Retry the request', startedAt: 1, reason: null, legacyRun: null, operations: [], rounds: [{ n: 1, role: 'writer', cards: [1], seats: [], evidence: [], state: 'running', cause: 'seed' }], document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Build and review', roles: [], rules: [] } } } as unknown as FlowExecution
  const { store } = rig([], undefined, { members: [] }, GOAL, new Map([[execution.id, execution]]))
  Object.assign(store, { loadFindings: vi.fn().mockResolvedValue(undefined) })
  await render(store)
  const nav = row('Run') as HTMLButtonElement
  expect(nav, 'Run has a rail destination').toBeTruthy()
  expect(nav.textContent).toBe('Work')
  await act(async () => nav.click())
  const card = container.querySelector('[data-row="card-1-1"]') as HTMLButtonElement
  expect(card).not.toBeNull()
  await act(async () => card.click())
  expect(store.readFindingPublications).not.toHaveBeenCalled()
  expect(container.querySelector('[data-row="card-1-1"][aria-current="true"]')).not.toBeNull()
  const overview = row('Work') as HTMLButtonElement
  await act(async () => overview.click())
  expect(container.querySelector('[data-row="card-1-1"][aria-current="true"]')).not.toBeNull()
})

it('warns when a Run reads only part of the findings ledger', async () => {
  const execution = { version: 2, id: 'partial-run', goal: ROOM, state: 'running', reason: null, operations: [], rounds: [], document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Build', roles: [], rules: [] } } } as unknown as FlowExecution
  const { store } = rig([], undefined, { members: [] }, GOAL, new Map([[execution.id, execution]]))
  const snapshot = { ...store.getSnapshot(), findings: new Map([[ROOM, { rows: [], filter: 'all' as const, next: null, loading: false, error: null, problem: 'One finding could not be read.' }]]) }
  Object.assign(store, { getSnapshot: () => snapshot, loadFindings: vi.fn().mockResolvedValue(undefined) })
  await render(store)
  const nav = row('Run') as HTMLButtonElement
  await act(async () => nav.click())
  expect(container.querySelector('[data-slot="run-view"]')?.textContent).toContain('One finding could not be read.')
})

it('an unrouted settled Run says Needs you once and keeps its Work need reason', async () => {
  const execution = { version: 2, id: 'unrouted-run', goal: ROOM, state: 'settled', end: { kind: 'unrouted', card: 1, outcome: 'no-pr' }, reason: 'No rule follows no-pr.', operations: [], rounds: [], document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Build', roles: [], rules: [] } } } as unknown as FlowExecution
  const { store } = rig([], undefined, { members: [] }, GOAL, new Map([[execution.id, execution]]))
  await render(store)
  expect(container.querySelector('header [data-slot="dot"]')?.getAttribute('aria-label')).toBe('Needs you')
  const story = 'answered “no-pr”, and the Flow has no next step for that answer.'
  expect(container.querySelector('[data-slot="run-need"]')?.textContent).toContain(story)
  expect(container.textContent?.split(story)).toHaveLength(2)
  expect(container.querySelector('[aria-label="Run"] [data-slot="chip"]')).toBeNull()
})

it('does not carry a Run again dialog into another Team in the same pane', async () => {
  const execution = { version: 2, id: 'stopped-run', goal: ROOM, state: 'stopped', end: { kind: 'stopped', by: 'person' }, reason: 'Stopped.', operations: [], rounds: [], document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Build', roles: [], rules: [] } } } as unknown as FlowExecution
  const { store } = rig([], undefined, { members: [] }, GOAL, new Map([[execution.id, execution]]))
  Object.assign(store, { flowExecutionSource: vi.fn(() => new Promise(() => {})) })
  await render(store)
  const nav = row('Run') as HTMLButtonElement
  await act(async () => nav.click())
  await act(async () => ([...container.querySelectorAll<HTMLButtonElement>('[data-slot="run-ending"] button')].find(button => button.textContent === 'Run again…')!).click())
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Run again')
  const snapshot = store.getSnapshot()
  const next = { ...snapshot, teams: new Map(snapshot.teams).set('room-2', { ...state, id: 'room-2', members: [] }),
    goals: new Map(snapshot.goals).set('room-2', { ...GOAL, goal: { ...GOAL.goal, id: 'room-2' } }) }
  Object.assign(store, { getSnapshot: () => next })
  await render(store, 'room-2')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await render(store)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('loads older Runs for the chooser and keeps each Run’s own selected row', async () => {
  const execution = { version: 2, id: 'new-run', goal: ROOM, state: 'running', startedAt: 2, reason: null, operations: [], rounds: [{ n: 1, role: 'writer', cards: [1], seats: [], evidence: [], state: 'running', cause: 'seed' }], document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Build', roles: [], rules: [] } } } as unknown as FlowExecution
  const runs = new Map([[execution.id, execution]])
  const { store, pushes } = rig([], undefined, { members: [] }, GOAL, runs)
  const loadTeamRuns = vi.fn(async () => { runs.set('old-run', { ...execution, id: 'old-run', state: 'settled', startedAt: 1 }) })
  Object.assign(store, { loadTeamRuns, loadFindings: vi.fn().mockResolvedValue(undefined) })
  await render(store)
  expect(loadTeamRuns).toHaveBeenCalledWith(ROOM)
  await pushes({ updatedAt: 3 })
  const nav = row('Run') as HTMLButtonElement
  expect(nav.textContent).toBe('Work')
  await act(async () => nav.click())
  const choose = async (label: string) => { await act(async () => { const select = container.querySelector<HTMLSelectElement>('select[aria-label="Choose a Run"]')!; select.value = [...select.options].find(one => one.textContent === label)!.value; select.dispatchEvent(new Event('change', {bubbles:true})) }) }
  await choose('Run 1')
  await act(async () => (container.querySelector('[data-row="card-1-1"]') as HTMLButtonElement).click())
  expect(store.readFindingPublications).not.toHaveBeenCalled()
  expect(container.querySelector('[data-row="card-1-1"][aria-current="true"]')).not.toBeNull()
  await choose('Run 2')
  expect(container.querySelector('[aria-current="true"][data-row]')).toBeNull()
  await choose('Run 1')
  expect(container.querySelector('[data-row="card-1-1"][aria-current="true"]')).not.toBeNull()
})

it.each(['running', 'settled'] as const)('discovers an uncached %s Run when opening a trigger Team', async state => {
  const goal: GoalView = { ...GOAL, reservation: undefined,
    goal: { ...GOAL.goal, origin: { kind: 'trigger', trigger: 'triage-issue', event: 'e1' } } }
  const runs = new Map<string, FlowExecution>()
  const { store, pushes } = rig([], undefined, { members: [] }, goal, runs)
  const execution = { version: 2, id: 'trigger-run', goal: ROOM, state, startedAt: 1, reason: null,
    operations: [], rounds: [], document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Triage', roles: [], rules: [] } } } as unknown as FlowExecution
  const loadTeamRuns = vi.fn(async () => { runs.set(execution.id, execution) })
  Object.assign(store, { loadTeamRuns, triggerGoal: vi.fn().mockResolvedValue(null), loadFindings: vi.fn().mockResolvedValue(undefined) })
  await render(store)
  expect(loadTeamRuns).toHaveBeenCalledWith(ROOM)
  await pushes({ updatedAt: 3 })
  const nav = row('Runs') as HTMLButtonElement
  expect(nav.textContent).toContain('Run history')
  expect(container.querySelector('[aria-label="Choose a Run"]')).toBeNull()
  await act(async () => nav.click())
  expect(container.querySelector('table[aria-label="Runs"]')).not.toBeNull()
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open Run 1: Triage"]')!.click())
  expect(container.querySelector('[aria-label="Team Run facts"]')?.textContent).toContain('Triage')
})

const chooseRunsFilter = async (label: string): Promise<void> => {
  await act(async () => container.querySelector<HTMLButtonElement>(':is([data-bar-act], [data-slot="work-view-row"]) button[title="View"]')!.click())
  const choice = [...document.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(one => one.textContent?.startsWith(label))!
  expect(choice).toBeDefined()
  await act(async () => choice.click())
}
const runsAction = async (label: string): Promise<HTMLButtonElement> => {
  await act(async () => container.querySelector<HTMLButtonElement>('[data-topbar="more"] button')!.click())
  const choice = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(one => one.textContent?.startsWith(label))!
  expect(choice).toBeDefined()
  return choice
}

it('lists a trigger Team’s Runs newest first, filters them, and returns from a selected timeline', async () => {
  const old = { version: 2, id: 'old', goal: ROOM, state: 'settled', startedAt: 1, currentEndedAt: 60_001,
    reason: null, operations: [], rounds: [], legacyRun: null,
    target: { kind: 'pull-request', label: 'Retry checkout', pr: 7, head: null, base: null, dirty: false },
    document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Review changes', roles: [], rules: [] } } } as unknown as FlowExecution
  const fresh = { ...old, id: 'fresh', startedAt: 100_000, currentEndedAt: null, state: 'running' as const }
  const { store } = triggerRig([], {}, [], new Map([[old.id, old], [fresh.id, fresh]]))
  await render(store)
  await pickTeamPage('Runs')
  expect([...container.querySelectorAll('[data-run]')].map(one => one.getAttribute('data-run'))).toEqual(['fresh', 'old'])
  expect(container.querySelector('[data-run="old"]')!.textContent).toContain('Run 1 · pull request #7')
  await chooseRunsFilter('Done')
  expect(container.querySelectorAll('[data-run]')).toHaveLength(1)
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Open Run 1: Retry checkout"]')!.click())
  expect(container.querySelector('[data-slot="run-view"]')).not.toBeNull()
  await pickTeamPage('Runs')
  expect(container.querySelectorAll('[data-run]')).toHaveLength(1)
})

it('loads reviewer details only for Runs in view and releases them when they leave view', async () => {
  const runs = new Map(['newest', 'middle', 'oldest'].map((id, index) => [id, {
    version: 2, id, goal: ROOM, state: 'settled', startedAt: 3 - index,
    reason: null, operations: [], rounds: [], legacyRun: null, document: FLOW_DOCUMENT,
  } as FlowExecution]))
  const observers: Array<{ fire: (target: Element, visible: boolean) => void; targets: Element[] }> = []
  vi.stubGlobal('IntersectionObserver', class {
    readonly targets: Element[] = []
    constructor(private readonly callback: IntersectionObserverCallback) {
      observers.push({ targets: this.targets, fire: (target, visible) => this.callback([
        { target, isIntersecting: visible, intersectionRatio: visible ? 1 : 0 },
      ] as IntersectionObserverEntry[], this as unknown as IntersectionObserver) })
    }
    observe(target: Element) { this.targets.push(target) }
    unobserve() {}
    disconnect() {}
    takeRecords() { return [] }
  })
  try {
    const { store } = triggerRig([], {}, [], runs)
    const loadFindingRun = vi.fn().mockResolvedValue(undefined)
    const loadVisibleFindingRun = vi.fn().mockResolvedValue(undefined)
    const releaseVisibleFindingRun = vi.fn()
    Object.assign(store, { loadFindingRun, loadVisibleFindingRun, releaseVisibleFindingRun })
    await render(store)
    await pickTeamPage('Runs')

    expect(loadFindingRun).toHaveBeenCalledTimes(2) // The current Run is read by Work and its room-level reader.
    expect(loadFindingRun.mock.calls.map(([, run]) => run)).not.toEqual(expect.arrayContaining(['newest', 'middle', 'oldest']))
    const observed = observers[0]!
    expect(observed.targets).toHaveLength(3)
    const observedRow = observed.targets.find(target => (target as HTMLElement).dataset.run === 'newest')!
    act(() => observed.fire(observedRow, true))
    expect(loadVisibleFindingRun).toHaveBeenCalledWith(ROOM, 'newest')
    act(() => observed.fire(observedRow, false))
    expect(releaseVisibleFindingRun).toHaveBeenCalledWith(ROOM, 'newest')
  } finally {
    vi.unstubAllGlobals()
  }
})

it('B6 moves Runs controls into View and More while keeping content facts', async () => {
  const { store } = triggerRig([])
  await render(store)
  await pickTeamPage('Runs')
  const page = container.querySelector('[data-slot="team-runs"]')!
  expect(page.querySelector('[data-slot="page-head"]')).toBeNull()
  expect(page.querySelector('input')).toBeNull()
  expect(page.querySelector('[aria-label="Runs summary"]')).not.toBeNull()
  expect(container.querySelector('[data-topbar="verb"] button')).toBeNull()
  await act(async () => container.querySelector<HTMLButtonElement>('button[title="View"]')!.click())
  expect(document.querySelector('input[placeholder="Filter Runs"]')).not.toBeNull()
  expect([...document.querySelectorAll('[role="switch"]')].map(one => one.textContent)).toEqual(['All0', 'Running0', 'Needs you0', 'Done0', 'Stopped0'])
})

it('opens the empty Runs page and pauses using the recorded machine revision and cap', async () => {
  const { store } = triggerRig([])
  const prefs = triggerPreferences({ revision: 8, paused: false, dailyUsd: 25, chargedUsd: null })
  const projectTriggers = vi.fn(async () => triggerProjectView({ triggers: [triggerView({ id: 'triage-issue', armed: true, state: 'armed' })] }))
  const readPrefs = vi.fn(async () => prefs)
  const setTriggerPreferences = vi.fn(async () => { throw new Error('The revision changed; read again.') })
  const openFile = vi.fn()
  Object.assign(store, { projectTriggers, triggerPreferences: readPrefs, setTriggerPreferences, openFile })
  await render(store)
  const tab = row('Runs') as HTMLButtonElement
  expect(tab.disabled).toBe(false)
  expect(teamFact('Trigger')?.textContent).toContain('Armed')
  await act(async () => tab.click())
  expect(container.textContent).toContain('No Runs yet')
  expect(container.textContent).toContain('Unknown spend of $25.00 daily cap')
  expect(container.querySelector('[data-slot="team-runs"]')!.textContent).toContain('interrupting its turns and checks')
  const pause = await runsAction('Pause every trigger')
  expect(pause.textContent).toBe('Pause every trigger')
  await act(async () => pause.click())
  expect(setTriggerPreferences).toHaveBeenCalledWith(8, true, 25)
  expect(container.textContent).toContain('The revision changed; read again.')
  expect(teamFact('Trigger')?.textContent).toContain('Armed')
  const edit = await runsAction('Edit the trigger')
  await act(async () => edit.click())
  expect(openFile).toHaveBeenCalledWith(`${GOAL.goal.root}/.harnessdesk/triggers.yml`)
})

it.each([
  ['running', 'Running'], ['stalled', 'Needs you'], ['settled', 'Done'], ['stopped', 'Stopped'],
] as const)('keeps the %s Run state beside trigger consent after the declaration loads', async (state, label) => {
  const execution = { version: 2, id: 'consent-run', goal: ROOM, state, startedAt: 1,
    reason: null, operations: [], rounds: [], legacyRun: null, document: FLOW_DOCUMENT } as FlowExecution
  const { store } = triggerRig([], {}, [], new Map([[execution.id, execution]]))
  Object.assign(store, {
    projectTriggers: vi.fn(async () => triggerProjectView({ triggers: [triggerView({ id: 'triage-issue', armed: true, state: 'armed' })] })),
    triggerPreferences: vi.fn(async () => triggerPreferences()),
  })
  await render(store)
  const header = container.querySelector('header')!
  expect(teamFact('Trigger')?.textContent).toContain('Armed')
  expect(header.querySelector('[data-slot="dot"]')?.getAttribute('aria-label')).toBe(label)
})

it('says Stopped, never a green Done, for a Run the person’s own answer ended, read from a record written before that rule', async () => {
  // Recorded as `settled` with the host's routing note, as an older desk wrote it.
  const document = { ...FLOW_DOCUMENT, flow: { ...FLOW_DOCUMENT.flow, name: 'Alignment', roles: [
    { id: 'propose', kind: 'agent' as const, uses: ['requirements-analyst'], seats: [], isolate: false, grant: 'read' as const, independentOf: [] },
    { id: 'align', kind: 'person' as const, outcomes: ['agreed', 'disagree'] },
    { id: 'build', kind: 'agent' as const, uses: ['implementer'], seats: [], isolate: false, grant: 'edit' as const, independentOf: [] },
  ] } }
  const execution = { version: 2, id: 'declined-run', goal: ROOM, state: 'settled', startedAt: 1, legacyRun: null, operations: [], document,
    end: { kind: 'unrouted', card: 2, outcome: 'disagree' },
    reason: '"Agree the plan" (#2) answered disagree; no rule continues from it, so this waits for you',
    rounds: [{ n: 1, role: 'propose', cards: [1], seats: [], evidence: [], state: 'closed', cause: 'seed' },
      { n: 2, role: 'align', cards: [2], seats: [], evidence: [], state: 'closed', cause: 'rule' }] } as unknown as FlowExecution
  const { store } = triggerRig([], {}, [], new Map([[execution.id, execution]]))
  await render(store)
  const dot = container.querySelector('header [data-slot="dot"]')
  expect(dot?.getAttribute('aria-label')).toBe('Stopped')
  expect(dot?.getAttribute('data-tone') ?? '').not.toBe('success')
})

it.each(['message', 'approval', 'question', 'budget'] as const)('keeps Needs you beside an Off trigger for a %s wait', async kind => {
  const { store } = triggerRig([], kind === 'budget' ? { stop: { reason: 'out of budget', detail: 'Round limit reached.', at: 1 } } : {}, [wait({ kind })])
  Object.assign(store, {
    projectTriggers: vi.fn(async () => triggerProjectView({ triggers: [triggerView({ id: 'triage-issue', armed: false, state: 'off' })] })),
    triggerPreferences: vi.fn(async () => triggerPreferences()),
  })
  await render(store)
  const header = container.querySelector('header')!
  expect(teamFact('Trigger')?.textContent).toContain('Off')
  expect(header.querySelector('[data-slot="dot"]')?.getAttribute('aria-label')).toBe('Needs you')
})

it('opens the current trigger Run directly from Overview even after choosing another timeline', async () => {
  const execution = { version: 2, id: 'current-trigger-run', goal: ROOM, state: 'running', startedAt: 2,
    reason: null, operations: [], rounds: [], legacyRun: null, document: FLOW_DOCUMENT } as FlowExecution
  const old = { ...execution, id: 'old-trigger-run', startedAt: 1, state: 'settled' as const }
  const { store } = triggerRig([], {}, [], new Map([[old.id, old], [execution.id, execution]]))
  await render(store)
  const openOverviewRun = async () => {
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Run"] button')!.click())
    expect(container.querySelector('[data-slot="run-view"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Team Run facts"]')!.textContent).toContain('Run 2')
  }
  await openOverviewRun()
  await pickTeamPage('Runs')
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label^="Open Run 1:"]')!.click())
  await act(async () => container.querySelector<HTMLButtonElement>('[data-bar-tab="overview"]')!.click())
  await openOverviewRun()
})

it.each([1, 2])('uses singular Run counts with %s recorded Runs, including a filtered result', async count => {
  const execution = { version: 2, id: 'single-run', goal: ROOM, state: 'settled', startedAt: 1,
    reason: null, operations: [], rounds: [], legacyRun: null, document: FLOW_DOCUMENT } as FlowExecution
  const runs = new Map([[execution.id, execution]])
  if (count === 2) runs.set('running-run', { ...execution, id: 'running-run', state: 'running', startedAt: 2 })
  const { store } = triggerRig([], {}, [], runs)
  await render(store)
  await pickTeamPage('Runs')
  const page = container.querySelector('[data-slot="team-runs"]')!
  expect(page.textContent).toContain(`${count} ${count === 1 ? 'Run' : 'Runs'} ·`)
  await chooseRunsFilter('Done')
  expect(page.querySelector('[data-slot="content-footer"]')!.textContent).toContain(count === 1 ? '1 Run' : '1 Run of 2')
  expect(page.textContent).not.toContain('1 Runs')
})

it('attributes findings to the Run that raised them instead of repeating the Goal total on every Run', async () => {
  const old = { version: 2, id: 'review-old', goal: ROOM, state: 'settled', startedAt: 1,
    reason: null, operations: [], rounds: [], legacyRun: null,
    document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Review', roles: [], rules: [] } } } as unknown as FlowExecution
  const fresh = { ...old, id: 'review-fresh', state: 'running' as const, startedAt: 2 }
  const { store } = triggerRig([], {}, [], new Map([[old.id, old], [fresh.id, fresh]]))
  const finding = { ...PREVIEW_FINDINGS[0]!, ownerGoal: ROOM,
    origin: { ...PREVIEW_FINDINGS[0]!.origin, goal: ROOM, run: old.id } }
  const snapshot = { ...store.getSnapshot(), findings: new Map([[ROOM, {
    ...emptyFindingsState(), rows: [finding], totals: { all: 1, open: 1, blocking: 1 },
  }]]), findingRuns: new Map([old, fresh].map(run => [run.id, {
    run: run.id, goal: ROOM, open: 1, blocking: 1, rounds: [], reviewersFinished: 2, reviewersTotal: 3,
    round: 1, finished: 1, total: 1, embargoed: false, reason: null, ceilingStop: false, stamp: 'preview',
    publication: 'local', pendingExceptions: [], repair: null, boundPr: null, unbound: null, undecidable: null,
  } satisfies FindingRunView])) }
  Object.assign(store, { getSnapshot: () => snapshot, loadFindings: vi.fn().mockResolvedValue(undefined) })
  await render(store)
  await pickTeamPage('Runs')
  expect(container.querySelector('[data-run="review-old"]')!.textContent).toContain('1 finding')
  expect(container.querySelector('[data-run="review-fresh"]')!.textContent).toContain('2 of 3 answered')
  expect(container.querySelector('[data-run="review-fresh"]')!.textContent).not.toContain('1 finding')
})

it.each(['off', 'changed', 'refused'] as const)('keeps an unarmed trigger’s %s state while the machine is paused', async state => {
  const { store } = triggerRig([])
  Object.assign(store, {
    projectTriggers: vi.fn(async () => triggerProjectView({ triggers: [triggerView({ id: 'triage-issue', armed: false, state })] })),
    triggerPreferences: vi.fn(async () => triggerPreferences({ paused: true })),
  })
  await render(store)
  const header = container.querySelector('header')!
  expect(teamFact('Trigger')?.textContent).toContain(state[0]!.toUpperCase() + state.slice(1))
  expect(teamFact('Trigger')?.textContent).not.toContain('Paused')
})

it('uses the recorded trigger subject when an unattended Run has no front-door target', async () => {
  const execution = { version: 2, id: 'subject-run', goal: ROOM, state: 'stopped', startedAt: Date.now() - 86_400_000,
    currentEndedAt: null, endedAt: Date.now() - 82_800_000, reason: null, operations: [], rounds: [], legacyRun: null,
    document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Triage', roles: [], rules: [] } } } as unknown as FlowExecution
  const { store } = triggerRig([], {}, [], new Map([[execution.id, execution]]))
  await render(store)
  await pickTeamPage('Runs')
  const subject = container.querySelector('[data-run="subject-run"]')!
  expect(subject.querySelector('button')?.textContent).toBe('Issue #42')
  expect(subject.textContent).toContain('1d ago')
  const cells = subject.querySelectorAll('td')
  expect(cells[3]?.textContent).toBe('—')
})

it('uses the completed trigger read reason in the source chip instead of a loading tooltip', async () => {
  const { store } = triggerRig([])
  const reason = 'The committed trigger needs review.'
  Object.assign(store, {
    projectTriggers: vi.fn(async () => triggerProjectView({ triggers: [triggerView({
      id: 'triage-issue', definition: null, reason,
    })] })),
    triggerPreferences: vi.fn(async () => triggerPreferences()),
  })
  await render(store)
  const source = teamFact('Trigger')!
  expect(source.textContent).toContain(reason)
  expect(source.textContent).not.toContain('being read')
})

it('does not keep a loading tooltip when the completed trigger read has no declaration', async () => {
  const { store } = triggerRig([])
  Object.assign(store, {
    projectTriggers: vi.fn(async () => triggerProjectView({ triggers: [] })),
    triggerPreferences: vi.fn(async () => triggerPreferences()),
  })
  await render(store)
  const source = teamFact('Trigger')!
  expect(source.textContent).not.toContain('being read')
})

it('draws a check run more than once with each attempt under it, and asks the desk for them only while the Run is on show', async () => {
  const gate = { version: 2, id: 'gate-run', goal: ROOM, state: 'running', startedAt: 1, reason: null, legacyRun: null,
    operations: [{ key: 'check:1:0', kind: 'check', state: 'finished', card: 1, seat: null }],
    rounds: [{ n: 1, role: 'verify', cards: [1], seats: [], evidence: [], state: 'closed', cause: 'seed' }],
    document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Gate', rules: [], roles: [{ id: 'verify', kind: 'check', check: { run: 'pnpm verify', timeout: 60, exits: { '0': 'pass' }, otherwise: 'fail' } }] } } } as unknown as FlowExecution
  const card = { id: 1, title: 'Verify', state: 'done', outcome: 'pass', files: [], dependsOn: [], createdAt: 1, updatedAt: 2 }
  const { store } = rig([], undefined, { members: [], intents: [card] } as never, GOAL, new Map([[gate.id, gate]]))
  const attempts = [
    { id: 'attempt-1', n: 1, at: Date.now() - 600_000, commit: 'c0ffee1', exit: 1, timedOut: false, outcome: 'fail', tail: 'FAIL: one test' },
    { id: 'attempt-2', n: 2, at: Date.now() - 60_000, commit: 'c0ffee2', exit: 0, timedOut: false, outcome: 'pass', tail: 'ok' },
  ]
  const readCheckAttempts = vi.fn(async () => ({ attempts, complete: true }))
  Object.assign(store, { loadFindings: vi.fn().mockResolvedValue(undefined), readCheckAttempts })
  await render(store)
  expect(readCheckAttempts, 'Work reads the recorded Run directly').toHaveBeenCalledWith('gate-run', 1)
  const nav = row('Run') as HTMLButtonElement
  await act(async () => nav.click())
  expect(readCheckAttempts).toHaveBeenCalledWith('gate-run', 1)
  expect([...container.querySelectorAll('[data-row]')].map(one => one.getAttribute('data-row'))).toEqual(['check-1-1'])
  await act(async () => (container.querySelector('[data-row="check-1-1"]') as HTMLButtonElement).click())
  expect([...container.querySelectorAll('button')].some(one => one.textContent === 'Run again…')).toBe(true)
  const inspector = container.querySelector('[data-slot="run-inspector"]')!
  expect([...inspector.querySelectorAll('section')].find(one => one.textContent?.startsWith('Attempts'))?.textContent).toContain('Attempt 2')
})

it('says a check’s attempts could not be read — in the Run’s warning and in the check’s inspector — rather than that it ran once', async () => {
  const gate = { version: 2, id: 'gate-run', goal: ROOM, state: 'running', startedAt: 1, reason: null, legacyRun: null,
    operations: [{ key: 'check:1:0', kind: 'check', state: 'finished', card: 1, seat: null }],
    rounds: [{ n: 1, role: 'verify', cards: [1], seats: [], evidence: [], state: 'closed', cause: 'seed' }],
    document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Gate', rules: [], roles: [{ id: 'verify', kind: 'check', check: { run: 'pnpm verify', timeout: 60, exits: { '0': 'pass' }, otherwise: 'fail' } }] } } } as unknown as FlowExecution
  const card = { id: 1, title: 'Verify', state: 'done', outcome: 'pass', files: [], dependsOn: [], createdAt: 1, updatedAt: 2 }
  const { store } = rig([], undefined, { members: [], intents: [card] } as never, GOAL, new Map([[gate.id, gate]]))
  let answer: (() => void) | null = null
  const readCheckAttempts = vi.fn(() => new Promise<never[]>((_resolve, reject) => { answer = () => reject(new Error('The desk did not answer.')) }))
  Object.assign(store, { loadFindings: vi.fn().mockResolvedValue(undefined), readCheckAttempts })
  await render(store)
  const nav = row('Run') as HTMLButtonElement
  await act(async () => nav.click())
  await act(async () => (container.querySelector('[data-row="check-1-1"]') as HTMLButtonElement).click())
  const inspector = () => container.querySelector('[data-slot="run-inspector"]')!.textContent ?? ''
  expect(inspector()).toContain('Reading attempts…')
  await act(async () => { answer!() })
  expect(inspector()).toContain('Earlier attempts could not be read')
  expect(container.querySelector('[data-slot="run-view"]')!.textContent).toContain('Earlier attempts of a check could not be read.')
})

it('a new attempt appears under the check when its result lands, and the earlier attempts stay as they were', async () => {
  const gate = { version: 2, id: 'gate-run', goal: ROOM, state: 'running', startedAt: 1, reason: null, legacyRun: null,
    operations: [{ key: 'check:1:0', kind: 'check', state: 'finished', card: 1, seat: null }],
    rounds: [{ n: 1, role: 'verify', cards: [1], seats: [], evidence: [], state: 'closed', cause: 'seed' }],
    document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Gate', rules: [], roles: [{ id: 'verify', kind: 'check', check: { run: 'pnpm verify', timeout: 60, exits: { '0': 'pass' }, otherwise: 'fail' } }] } } } as unknown as FlowExecution
  const card = { id: 1, title: 'Verify', state: 'done', outcome: 'pass', files: [], dependsOn: [], createdAt: 1, updatedAt: 2 }
  const { store } = rig([], undefined, { members: [], intents: [card] } as never, GOAL, new Map([[gate.id, gate]]))
  const attempt = (n: number) => ({ id: `attempt-${n}`, n, at: n * 1000, commit: `c0ffee${n}`, exit: n === 2 ? 0 : 1, timedOut: false, outcome: n === 2 ? 'pass' : 'fail', tail: `output ${n}` })
  let recorded = [attempt(1), attempt(2)]
  const readCheckAttempts = vi.fn(async () => ({ attempts: recorded, complete: true }))
  const evidenceWith = (id: string) => ({ room: ROOM, stamp: 1, checks: [], refused: [], unreadable: null, cards: [{ card: 1, running: [], facts: [{ freshness: { state: 'fresh' }, by: null,
    record: { id, observedAt: 1, round: 1, fact: { kind: 'check', name: 'verify', run: 'pnpm verify', exit: 0, timedOut: false, at: 'abc', dirty: false, tail: '' } } }] }] })
  const base = store.getSnapshot()
  // One snapshot per state of the board, as the store holds them: a new object on every read is a store that never settles.
  const snapshotWith = (id: string) => ({ ...base, boardEvidence: new Map([[ROOM, evidenceWith(id)]]) })
  let snapshot = snapshotWith('f2')
  Object.assign(store, { loadFindings: vi.fn().mockResolvedValue(undefined), readCheckAttempts, getSnapshot: () => snapshot })
  await render(store)
  const nav = row('Run') as HTMLButtonElement
  await act(async () => nav.click())
  await act(async () => (container.querySelector('[data-row="check-1-1"]') as HTMLElement).click())
  const rows = () => [...container.querySelectorAll('[data-slot="run-inspector"] [data-attempt]')].map(one => one.getAttribute('data-attempt'))
  expect(rows()).toEqual(['2', '1'])
  // The person ran it again; its result lands as new evidence on the card, and the pane asks again.
  recorded = [...recorded, attempt(3)]
  snapshot = snapshotWith('f3')
  await render(store)
  expect(readCheckAttempts).toHaveBeenCalledTimes(2)
  expect(rows()).toEqual(['3', '2', '1'])
  await act(async () => (container.querySelector('[data-row="check-1-1"]') as HTMLButtonElement).click())
  const attempts = container.querySelector('[data-slot="run-inspector"] [data-attempt="1"]')!
  await act(async () => { [...attempts.querySelectorAll('button')].find(one => one.textContent === 'Show output')!.click() })
  expect(attempts.textContent).toContain('output 1')
})

/**
 * What needs you, answered from the Overview. Each answer is the request the
 * surface that already answers it makes — the board's menu for a person's
 * card, the docked approval for a request — so whichever door answers first
 * wins, and the host sees one request either way.
 */
const personRun = (rules: readonly unknown[] = [], extraRoles: readonly unknown[] = []): FlowExecution => ({
  version: 2, id: 'run-1', goal: ROOM, state: 'running', startedAt: 1, reason: null, legacyRun: null, operations: [],
  rounds: [{ n: 1, role: 'decide', cards: [5], seats: [], evidence: [], state: 'running', cause: 'seed' }],
  document: { format: 'agents', flow: {
    version: 2, name: 'Ship', inputs: [], roles: [{ id: 'decide', kind: 'person', outcomes: ['approved', 'request-changes'] }, ...extraRoles],
    rules, seed: { role: 'decide', title: 'Go' }, messaging: 'board-only', wait: 240,
  } },
} as unknown as FlowExecution)
const personCard = { ...state.intents[1]!, id: 5, title: 'Decide whether to ship', state: 'open', role: 'decide', claim: null } as Intent
const needsYouRow = (): HTMLElement => container.querySelector('[data-slot="run-inspector"]') as HTMLElement
const inNeedsYou = (label: string): HTMLButtonElement =>
  [...needsYouRow().querySelectorAll('button')].find((one) => one.textContent === label) as HTMLButtonElement

it("answers a person's step from the Overview with the request the board's own question makes", async () => {
  const execution = personRun([{ id: 'ship', on: 'decide', when: { every: ['approved'] }, then: { role: 'decide', title: 'Again' } }])
  const { store } = rig(undefined, undefined, { intents: [personCard] }, GOAL, new Map([[execution.id, execution]]))
  await render(store)
  await act(async () => container.querySelector<HTMLButtonElement>('[data-row="person-1-5"]')!.click())
  expect(needsYouRow().textContent).toContain('Decide whether to ship')
  expect(needsYouRow().textContent).toContain('Approved opens a step for you.')
  expect(needsYouRow().textContent).toContain('Request changes ends the Run without a next step.')
  await act(async () => inNeedsYou('Approved').click())
  expect(store.teamIntent).toHaveBeenCalledTimes(1)
  const fromOverview = vi.mocked(store.teamIntent).mock.lastCall
  expect(fromOverview).toEqual([ROOM, 5, 'done', undefined, 'approved'])

  // The board's menu opens the question; the same card and the same word are recorded from there.
  act(() => row('Board').click())
  await act(async () => {})
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="What to do with #5"]')!
  act(() => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    trigger.click()
  })
  await act(async () => {})
  const item = [...document.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-item"]')].find((one) => one.textContent?.includes('Answer…'))!
  await act(async () => item.click())
  expect(store.teamIntent).toHaveBeenCalledTimes(1)
  await act(async () => document.querySelector<HTMLElement>('[role="dialog"] [role="radio"]')!.click())
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(one => one.textContent === 'Record answer')!.click())
  expect(store.teamIntent).toHaveBeenCalledTimes(2)
  expect(vi.mocked(store.teamIntent).mock.lastCall).toEqual(fromOverview)
})

it('gives the note the person wrote as the context the next round reads, and shows the host\'s refusal', async () => {
  const execution = personRun()
  const { store } = rig(undefined, undefined, { intents: [personCard] }, GOAL, new Map([[execution.id, execution]]))
  vi.mocked(store.teamIntent).mockRejectedValueOnce(new Error('This card was already answered.'))
  await render(store)
  await act(async () => container.querySelector<HTMLButtonElement>('[data-row="person-1-5"]')!.click())
  const note = needsYouRow().querySelector<HTMLTextAreaElement>('textarea')!
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => { setter.call(note, 'Ship it once the retry has a ceiling.'); note.dispatchEvent(new Event('input', { bubbles: true })) })
  await act(async () => inNeedsYou('Request changes').click())
  expect(store.teamIntent).toHaveBeenCalledWith(ROOM, 5, 'done', undefined, 'request-changes', 'Ship it once the retry has a ceiling.')
  expect(needsYouRow().querySelector('[role="alert"]')?.textContent).toBe('This card was already answered.')
  expect(inNeedsYou('Request changes').disabled).toBe(true)
})

it('opens the picker over a review step’s attempts where it is asked, not on the board', async () => {
  const execution = personRun(
    [{ id: 'land', on: 'decide', when: { every: ['approved'], evidence: [{ review: 'approved' }] }, then: { role: 'merge', title: 'Merge' } }],
    [{ id: 'merge', kind: 'person', outcomes: ['merged'] }],
  )
  const { store } = rig(undefined, undefined, { intents: [personCard] }, GOAL, new Map([[execution.id, execution]]))
  Object.assign(store, { flowReviewCandidates: vi.fn().mockResolvedValue([]) })
  await render(store)
  await act(async () => container.querySelector<HTMLButtonElement>('[data-row="person-1-5"]')!.click())
  expect(inNeedsYou('Approved')).toBeUndefined()
  await act(async () => inNeedsYou('Pick an attempt…').click())
  expect(document.body.textContent).toContain('Choose the attempt this step answers for.')
  expect(store.flowReviewCandidates).toHaveBeenCalledWith(execution.id, 5)
  expect(container.querySelector('[data-slot="board-column"]')).toBeNull()
  expect(store.teamIntent).not.toHaveBeenCalled()
})

it("opens a pending Work request in Chat and answers through its existing approval card", async () => {
  const execution = personRun()
  const { store } = rig(undefined, undefined, {}, GOAL, new Map([[execution.id, execution]]))
  const approvals = [{
    key: sessionKey('codex', 'c1'),
    approval: {
      id: 'a1', sessionId: 'c1', requestedAt: 5, type: 'command', kind: 'command', command: 'pnpm verify', cwd: '/repo', actions: [],
      options: [
        { id: 'yes', label: 'Yes', intent: 'approve' },
        { id: 'always', label: 'Yes, always', intent: 'approveAlways' },
        { id: 'no', label: 'No, tell it instead', intent: 'deny' },
      ],
    },
  }]
  const snapshot = { ...store.getSnapshot(), approvals: approvals as never }
  const respondToApproval = vi.fn().mockResolvedValue({ ok: true })
  Object.assign(store, { getSnapshot: () => snapshot, respondToApproval })
  await render(store)
  expect(container.querySelector('[data-slot="approval-card"]')).toBeNull()
  expect(container.textContent).toContain('1 request needs your reply')
  expect(row('Work').textContent).toBe('Work')
  expect(row('Chat').textContent).toBe('Chat1')
  const openChat = [...container.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Open Chat')!
  await act(async () => openChat.click())
  const docked = [...container.querySelectorAll<HTMLButtonElement>('[data-slot="approval-card"] button')].find(one => one.getAttribute('aria-label') === 'Allow once')!
  await act(async () => docked.click())
  expect(respondToApproval).toHaveBeenCalledExactlyOnceWith(sessionKey('codex', 'c1'), 'a1', { type: 'option', optionId: 'yes' })
})

it('answers a person\'s step and sends a review to the board from the Run inspector too', async () => {
  const execution = personRun()
  const { store } = rig(undefined, undefined, { intents: [personCard] }, GOAL, new Map([[execution.id, execution]]))
  Object.assign(store, { loadFindings: vi.fn().mockResolvedValue(undefined) })
  await render(store)
  const nav = row('Run') as HTMLButtonElement
  await act(async () => nav.click())
  await act(async () => (container.querySelector('[data-row="person-1-5"]') as HTMLButtonElement).click())
  const inspector = container.querySelector('[data-slot="run-inspector"]')!
  await act(async () => ([...inspector.querySelectorAll('button')].find(one => one.textContent === 'Request changes') as HTMLButtonElement).click())
  expect(store.teamIntent).toHaveBeenCalledWith(ROOM, 5, 'done', undefined, 'request-changes')
})

it('opens the picker over a review step from the Run inspector', async () => {
  const execution = personRun(
    [{ id: 'land', on: 'decide', when: { every: ['approved'], evidence: [{ review: 'approved' }] }, then: { role: 'merge', title: 'Merge' } }],
    [{ id: 'merge', kind: 'person', outcomes: ['merged'] }],
  )
  const { store } = rig(undefined, undefined, { intents: [personCard] }, GOAL, new Map([[execution.id, execution]]))
  Object.assign(store, { loadFindings: vi.fn().mockResolvedValue(undefined), flowReviewCandidates: vi.fn().mockResolvedValue([]) })
  await render(store)
  const nav = row('Run') as HTMLButtonElement
  await act(async () => nav.click())
  await act(async () => (container.querySelector('[data-row="person-1-5"]') as HTMLButtonElement).click())
  const pick = [...container.querySelector('[data-slot="run-inspector"]')!.querySelectorAll('button')].find(one => one.textContent === 'Pick an attempt…') as HTMLButtonElement
  await act(async () => pick.click())
  expect(document.body.textContent).toContain('Choose the attempt this step answers for.')
  expect(container.querySelector('[data-slot="board-column"]')).toBeNull()
})

it('a wrapped Team keeps receipt Seats and its Run readable while dispatching verbs are disabled', async () => {
 const execution = {version:2,id:'wrapped-run',goal:ROOM,state:'settled',reason:null,operations:[],rounds:[],document:{format:'agents',flow:{...FLOW_DOCUMENT.flow,name:'Completed review',roles:[],rules:[]}}} as unknown as FlowExecution
 const goal: GoalView = {...GOAL,goal:{...GOAL.goal,state:'wrapped',origin:{kind:'flow',run:execution.id}},members:[],receipt:{version:1,id:'receipt',goal:ROOM,sentence:GOAL.goal.sentence,summary:'Reviewed.',wrappedAt:2,cards:[],seats:['kept','lost'],members:[{seat:'kept',agent:'Writer',seatLabel:'Alpha',session:{runtime:'codex',sessionId:'c1'}},{seat:'lost',agent:null,seatLabel:'Gamma'}],answers:[],evidence:[],lanes:[],revisions:[],citations:[],gaps:[]}}
 const {store}=rig([],undefined,{members:[]},goal,new Map([[execution.id,execution]]))
 await render(store)
 expect(memberList()?.textContent).toContain('Writer')
 expect(memberList()?.textContent).toContain('Gamma')
 expect(memberList().querySelector('[title="Conversation not kept"]')).toBeTruthy()
 act(()=>row('Chat').click());await act(async()=>{})
 sendTo()
 const hold = menuRow('Board-only')
 expect(hold.getAttribute('aria-disabled')).toBe('true');expect(hold.title).toBe('This Team is wrapped');expect(hold.textContent).toContain('This Team is wrapped')
 act(()=>audience().click())
 const pick=pickTeamPage
 await pick('Run');expect(container.querySelector('[aria-label="Team Run facts"]')?.textContent).toContain('Completed review')
 await pick('Receipt');expect(container.textContent).toContain('this page shows the Team as it was then')
 memberList();act(()=>row('Writer').click());await act(async()=>{})
 expect(container.querySelector('[data-testid="conversation"]')?.textContent).toContain(String(sessionKey('codex','c1')))
})

/* A wrapped Team's receipt, as the host keeps it: every Seat that was ever retained, each with the conversation it
   had (or, on an older receipt, none). */
const receiptGoal = (seats: readonly string[], members: readonly unknown[]): GoalView => ({
 ...GOAL, goal: { ...GOAL.goal, state: 'wrapped' }, members: [],
 receipt: { version: 1, id: 'receipt', goal: ROOM, sentence: GOAL.goal.sentence, summary: 'Reviewed.', wrappedAt: 2, cards: [], seats, members, answers: [], evidence: [], lanes: [], revisions: [], citations: [], gaps: [] },
} as unknown as GoalView)

/** The rail's rows, as a person reads them. */
const railRows = (): string[] => [...memberList().querySelectorAll('[data-slot="list-row"]')].map(one => one.textContent ?? '')

/* A conversation can be seated more than once in a Team's life, and the receipt keeps every Seat. The rail lists
   conversations, so it names each one once — and does not draw two rows under one React key (#1317, round 1). */
it('a wrapped Team lists a conversation once however many Seats were retained for it', async () => {
 const goal = receiptGoal(['first', 'again', 'other'], [
  { seat: 'first', agent: 'Writer', seatLabel: 'Alpha', session: { runtime: 'codex', sessionId: 'c1' } },
  { seat: 'again', agent: 'Reviewer', seatLabel: 'Alpha again', session: { runtime: 'codex', sessionId: 'c1' } },
  { seat: 'other', agent: 'Judge', seatLabel: 'Beta', session: { runtime: 'codex', sessionId: 'c2' } },
 ])
 const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
 try {
  const { store } = rig([], undefined, { members: [] }, goal)
  await render(store)
  // The latest Seat to hold the conversation names it: `Writer` held it first and is not a second row.
  expect(railRows().filter(text => /Writer|Reviewer|Judge/.test(text))).toHaveLength(2)
  expect(railRows().some(text => text.includes('Reviewer'))).toBe(true)
  expect(railRows().some(text => text.includes('Judge'))).toBe(true)
  expect(railRows().some(text => text.includes('Writer'))).toBe(false)
  // And the roster counts conversations, as it lists them.
  expect(memberList().querySelectorAll('[data-slot="list-row"]')).toHaveLength(2)
  expect(errors.mock.calls.map(call => String(call[0])).filter(text => text.includes('same key'))).toEqual([])
 } finally { errors.mockRestore() }
})

/* An older receipt may keep Seats without a conversation: the rail lists each as a name and says the conversation
   was not kept. It cannot also say there are no Agents — it is looking at them (#1317, round 1). */
it('an older receipt whose Seats were all kept without a conversation lists them and does not say there are none', async () => {
 const goal = receiptGoal(['lost', 'lost-too'], [
  { seat: 'lost', agent: 'Writer', seatLabel: 'Alpha' },
  { seat: 'lost-too', agent: null, seatLabel: 'Gamma' },
 ])
 const { store } = rig([], undefined, { members: [] }, goal)
 await render(store)
 const rail = memberList()!.textContent ?? ''
 expect(railRows().filter(text => /Writer|Gamma/.test(text))).toHaveLength(2)
 expect(memberList().querySelectorAll('[title="Conversation not kept"]')).toHaveLength(2)
 expect(rail).not.toContain('No Agents were kept')
})

it('a receipt that kept no Seat at all shows its zero count', async () => {
 const { store } = rig([], undefined, { members: [] }, receiptGoal([], []))
 await render(store)
 expect(memberList()?.textContent).toBe('Seats0 · Read only')
 expect(memberList().querySelector<HTMLButtonElement>('button[aria-label="Seat an Agent in this Team"]')?.disabled).toBe(true)
})

/* The pane is two columns at width and one at a time without it, and `data-showing` names the one on show. A wrapped
   Team opens on its Receipt, so in a narrow pane the Receipt has to be the half that shows — whether or not the Team
   ever had a Run. A Team with no Run used to start on the Agents list, as an open one does, and a person-made Team
   that wrapped read as a list of names with the record behind a way back (#1317). `receiptGoal` is exactly that Team:
   made by a person, never given a Flow. */
const showing = (): string | null => container.querySelector('[data-bar-tab][aria-selected="true"]')?.getAttribute('data-bar-tab') ?? null
const KEPT = [{ seat: 'kept', agent: 'Writer', seatLabel: 'Alpha', session: { runtime: 'codex', sessionId: 'c1' } }]

it.each([true, false])('an empty wrapped Chat makes no delivery promise to a kept Seat (messaging: %s)', async messaging => {
  const { store } = rig([], undefined, { members: [], channel: [], messaging }, receiptGoal(['kept'], KEPT))
  await render(store)
  await act(async () => row('Chat').click())

  expect(memberList().textContent).toContain('Writer')
  expect.soft(container.textContent).not.toContain('Talk to')
  expect.soft(container.textContent).not.toContain('reads what you write here')
  expect.soft(container.textContent).not.toContain('Turn messaging back on')
  expect.soft(container.textContent).toContain('No messages')
})

it('a wrapped Team without a Run opens Work and retains secondary Receipt access', async () => {
 const { store } = rig([], undefined, { members: [] }, receiptGoal(['kept'], KEPT))
 await render(store)
 expect(showing()).toBe('overview')
 await pickTeamPage('Receipt')
 expect(container.querySelector('[data-slot="goal-receipt"]')).not.toBeNull()
 expect(container.textContent).toContain('this page shows the Team as it was then')
})

it('an open Team without a Run shows Work at narrow widths', async () => {
 const { store } = rig([], undefined, { members: [] }, GOAL)
 await render(store)
 expect(showing()).toBe('overview')
 expect(container.querySelector('aside')).toBeNull()
})

it('a Team without a Run stays on Work when wrapped and offers its Receipt', async () => {
 const { store } = rig([], undefined, { members: [] }, GOAL)
 await render(store)
 expect(showing()).toBe('overview')
 expect(container.querySelector('aside')).toBeNull()
 const open = store.getSnapshot()
 const wrapped = { ...open, goals: new Map([[ROOM, receiptGoal(['kept'], KEPT)]]) }
 Object.assign(store, { getSnapshot: () => wrapped })
 await render(store)
 expect(showing()).toBe('overview')
 await pickTeamPage('Receipt')
 expect(container.querySelector('[data-slot="goal-receipt"]')).not.toBeNull()
})

it('a person who already chose where to look is not moved when a Team with no Run wraps', async () => {
 const { store } = rig([], undefined, { members: [] }, GOAL)
 await render(store)
 act(() => row('Board').click())
 await act(async () => {})
 expect(row('Board').getAttribute('aria-selected')).toBe('true')
 const open = store.getSnapshot()
 const wrapped = { ...open, goals: new Map([[ROOM, receiptGoal(['kept'], KEPT)]]) }
 Object.assign(store, { getSnapshot: () => wrapped })
 await render(store)
 expect(row('Board').getAttribute('aria-selected')).toBe('true')
 expect(showing()).toBe(container.querySelector('[data-slot="goal-receipt"]') ? 'receipt' : 'board')
})

it('a wrapped receipt has one state, a reading gutter, and a rail without moot controls', async () => {
 const { store } = rig([], undefined, { members: [] }, receiptGoal(['kept'], KEPT))
 await render(store)
  await pickTeamPage('Receipt')
 expect(container.textContent).toContain('Wrapped')
 expect(container.textContent).not.toContain('This Team is wrapped. Its receipt is kept here.')
 expect(container.querySelector<HTMLButtonElement>('button[aria-label="Seat an Agent in this Team"]')?.disabled).toBe(true)
 expect(railRows().some(text => text.includes('Side by side'))).toBe(false)
 expect(railRows().some(text => text.includes('unclaimed'))).toBe(false)
 expect([...container.querySelectorAll('button')].some(one => one.textContent === 'Wrap')).toBe(false)
 expect(container.querySelector('[data-slot="tool-pane-header-divider"]')).toBeNull()
 expect(container.querySelector('[data-slot="goal-receipt"]')?.closest('[data-inset="reading"]')).toBeTruthy()
 expect(memberList().querySelector('[data-slot="member-done"]')).toBeNull()
 const kept = railRows().find(text => text.includes('Writer'))!
 expect(kept).not.toContain('conversation')
})

it('wrapped Agent destinations have native keyboard Open actions', async () => {
 const { store } = rig([], undefined, { members: [] }, receiptGoal(['kept'], KEPT))
 await render(store)
 seatMenu(row('Writer'))
 const open = menuRow('Open conversation')
 expect(open.tagName).toBe('BUTTON')
 expect(open.getAttribute('aria-disabled')).not.toBe('true')
 await act(async () => open.click())
 expect(container.querySelector('[data-testid="conversation"]')?.textContent).toContain(sessionKey('codex','c1'))
})

it('the Team frame puts worded page tabs and four standing tools in its canonical row', async () => {
 const {store}=rig(undefined,undefined,{},GOAL)
 await render(store)
 const bar=container.querySelector('[data-slot="top-bar"]')!
 expect([...bar.querySelectorAll('[role="tab"][data-bar-tab]')].map(one=>one.getAttribute('data-bar-tab'))).toEqual(['overview','board','room'])
 expect([...bar.querySelectorAll('[data-work-tool]')].map(one=>one.getAttribute('data-work-tool'))).toEqual(['terminal','changes','browser','files'])
 expect(bar.querySelector('[data-slot="avatar-stack"]')).toBeNull()
 act(()=>row('Overview').click()); await act(async()=>{})
 expect(container.querySelector('[data-slot="team-overview"]')).not.toBeNull()
})

it('keeps worded tab counts and no-Run refusal accessible in the canonical bar', async () => {
 const {store}=rig(undefined,undefined,{},GOAL)
 await render(store)
 const board=container.querySelector<HTMLButtonElement>('[data-bar-tab="board"]')!
 expect(board.textContent).toContain('Tasks2')
 expect(board.querySelector('svg')).toBeNull()
 expect(container.querySelector('[data-bar-tab="run"]')).toBeNull()
 expect(row('Work').getAttribute('aria-selected')).toBe('true')
})

it('Chat View chooses Split and Together while keeping Chat selected', async () => {
 const {store}=rig(undefined,undefined,{},GOAL)
 await render(store)
 act(()=>row('Board').click()); await act(async()=>{})
 const side = row('Side by side')
 await act(async()=>side.click())
 expect(container.querySelector('[data-slot="side-by-side-grid"]')).not.toBeNull()
 await expectChatSelected()
 act(()=>container.querySelector<HTMLButtonElement>('button[title="Together"], button[title="Split"]')!.click())
 await act(async()=>menuRow('Together').click())
 expect(container.querySelector('[data-slot="room-stream"]')).not.toBeNull()
 expect(container.querySelector('[data-slot="side-by-side-grid"]')).toBeNull()
 await expectChatSelected()
})

it('a ready Team puts Wrap on Overview and preserves Wrap in More', async () => {
 const {store}=rig(undefined,undefined,{},{...GOAL,activity:'ready-to-wrap'})
 await render(store)
 expect([...container.querySelectorAll('header button')].some(one=>one.textContent==='Wrap')).toBe(false)
 expect([...container.querySelectorAll('[data-slot="team-overview"] button')].some(one=>one.textContent==='Wrap')).toBe(true)
 act(()=>container.querySelector<HTMLButtonElement>('[data-topbar-title] button')!.click()); expect(menuRow('Wrap…').getAttribute('aria-disabled')).not.toBe('true')
})

it('a member page normalizes its destination to Chat', async () => {
 const {store}=rig(undefined,undefined,{},GOAL)
 await render(store)
 await clickRailOpen(container,'Codex')
 await expectChatSelected()
 expect(store.lastView().framePage).toBe('room')
})

it('keeps Work usable for a Team with no Run', async () => {
 const {store}=rig(); await render(store)
 expect(row('Work').getAttribute('aria-selected')).toBe('true')
 expect(container.textContent).toContain('No Run recorded.')
 expect(container.querySelector('[data-bar-tab="run"]')).toBeNull()
})

it('keeps held board messages checked in Chat Send to', async () => {
 const {store}=rig(undefined,undefined,{messaging:false},GOAL); await render(store)
 act(()=>row('Chat').click());await act(async()=>{})
 sendTo(); expect(menuRow('Board-only').getAttribute('aria-checked')).toBe('true')
 expect(container.querySelector('[data-slot="composer-chip"]')?.textContent).toBe('Board-only')
})

it('Details lists retained members including unavailable conversations', async () => {
 const members=[{id:'missing',session:{runtime:'codex',sessionId:'missing'},agent:{name:'Gamma'},openedAt:1,closed:null}]
 const {store}=rig(undefined,undefined,{}, {...GOAL,members:members as unknown as GoalView['members']}); await render(store)
 expect(memberList().querySelectorAll('[data-slot="list-row"]')).toHaveLength(3)
 expect(row('Gamma').textContent).toContain('Not open')
})

it('shows an unavailable runtime on Work and in the Seats inspector', async () => {
 const members = [{ id: 'missing', session: { runtime: 'codex', sessionId: 'c1' }, agent: { name: 'Reviewer' }, openedAt: 1, closed: null }]
 const { store } = rig([CODEX], [], {}, { ...GOAL, members: members as unknown as GoalView['members'] })
 await render(store)
 expect(container.querySelector('[data-seat="missing"]')?.textContent).toContain('This agent is not added to HarnessDesk.')
 expect(row('This agent is not added to HarnessDesk.').textContent).toContain('Unavailable')
 expect(memberList().textContent).toContain('Add a runtime')
})

it('Details keeps receipt Seats whose conversations were not kept',async()=>{
 const {store}=rig([],undefined,{members:[]},receiptGoal(['lost','lost-too'],[
  {seat:'lost',agent:'Writer',seatLabel:'Alpha'}, {seat:'lost-too',agent:null,seatLabel:'Gamma'},
 ])); await render(store)
 expect(memberList().querySelectorAll('[data-slot="list-row"]')).toHaveLength(2)
 for(const name of ['Writer','Gamma']) {expect(row(name).querySelector('[data-slot="list-row-subtitle"]')?.hasAttribute('data-wrap-subtitle')).toBe(true);seatMenu(row(name));expect(menuRow('Open conversation').getAttribute('aria-disabled')).toBe('true');act(()=>row(name).querySelector<HTMLButtonElement>('button[title^="Actions for "]')!.click())}
})

it('the persistent Seats section keeps its native Add action before any Agent is seated',async()=>{
 const {store}=rig([],undefined,{members:[]},GOAL); await render(store)
 const add=memberList().querySelector<HTMLButtonElement>('button[aria-label="Seat an Agent in this Team"]')!
 expect(add).not.toBeNull();expect(add.disabled).toBe(false);expect(add.querySelector('svg')).not.toBeNull()
})

it('reads publication actions when the selected card holds a completed recorded review', async () => {
  const execution = { version: 2, id: 'review-run', goal: ROOM, state: 'running', reason: null, operations: [],
    rounds: [{ n: 1, role: 'reviewer', cards: [1], seats: [], evidence: [], state: 'closed', cause: 'seed' }],
    document: { format: 'agents', flow: { ...FLOW_DOCUMENT.flow, name: 'Review', roles: [], rules: [] } } } as unknown as FlowExecution
  const card = { ...state.intents[0]!, state: 'done' as const, claim: null, handoff: 'The change is ready to review.' }
  const { store } = rig([], undefined, { members: [], intents: [card] }, GOAL, new Map([[execution.id, execution]]))
  const snapshot = store.getSnapshot()
  const review: FindingRunView = {
    run: execution.id, goal: ROOM, stamp: 'recorded-review', publication: 'local', round: 1, total: 1, finished: 1,
    embargoed: false, open: 0, blocking: 0, reason: null, ceilingStop: false,
    rounds: [{ round: 1, state: 'local', reason: null, pr: null, cards: [1] }],
    reviewersFinished: null, reviewersTotal: null, pendingExceptions: [], repair: null, boundPr: null, unbound: null, undecidable: null,
  }
  const reviewed = { ...snapshot, findingRuns: new Map([[execution.id, review]]) }
  Object.assign(store, { getSnapshot: () => reviewed, loadFindings: vi.fn().mockResolvedValue(undefined) })
  await render(store)
  const nav = row('Run')
  await act(async () => nav.click())
  await act(async () => (container.querySelector('[data-row="card-1-1"]') as HTMLButtonElement).click())
  expect(container.querySelector('[data-row="card-1-1"][aria-current="true"]')).not.toBeNull()
  expect(store.readFindingPublications).toHaveBeenCalledWith(ROOM, execution.id)
})


it('consumes Board beyond the Team component lifetime, accepts another room and a fresh explicit open', async () => {
  const { store: dependencies } = rig()
  const actual = previewStore(dependencies.getSnapshot())
  const store = { ...dependencies, subscribe: actual.subscribe, getSnapshot: actual.getSnapshot,
    consumeTeamFrame: (room: string, serial: number) => actual.consumeTeamFrame(room, serial),
  } as unknown as AppStore
  actual.openTeamBoard(ROOM)
  await render(store)
  expect(row('Board').getAttribute('aria-selected')).toBe('true')
  expect(actual.getSnapshot().teamFrameRequests[ROOM]).toBeUndefined()
  act(() => row('Chat').click())
  await expectChatSelected()
  act(() => root.render(<div>Conversation</div>))
  await render(store)
  expect(row('Board').getAttribute('aria-selected')).toBe('false')
  act(() => actual.requestTeamFrame('another-room', 'board'))
  await render(store, 'another-room')
  expect(row('Board').getAttribute('aria-selected')).toBe('true')
  expect(actual.getSnapshot().teamFrameRequests['another-room']).toBeUndefined()
  await render(store)
  expect(row('Board').getAttribute('aria-selected')).toBe('false')
  act(() => actual.openTeamBoard(ROOM))
  await act(async () => {})
  expect(row('Board').getAttribute('aria-selected')).toBe('true')
  expect(actual.getSnapshot().teamFrameRequests[ROOM]).toBeUndefined()
})

it('opens a waiting decision from an Inbox alert at its card, not at the Team’s Chat', async () => {
  const { store: dependencies } = rig()
  const actual = previewStore(dependencies.getSnapshot())
  const store = { ...dependencies, subscribe: actual.subscribe, getSnapshot: actual.getSnapshot,
    consumeTeamFrame: (room: string, serial: number) => actual.consumeTeamFrame(room, serial),
  } as unknown as AppStore
  actual.openTeamDecision(ROOM, 3)
  expect(actual.getSnapshot().teamFrameRequests[ROOM]).toMatchObject({ page: 'board', decision: 3 })
  await render(store)
  expect(row('Board').getAttribute('aria-selected')).toBe('true')
  expect(actual.getSnapshot().teamFrameRequests[ROOM]).toBeUndefined()
})

it('opens the attempt picker from an Inbox alert or a #card link in Chat, staying in Chat', async () => {
  const execution = personRun(
    [{ id: 'land', on: 'decide', when: { every: ['approved'], evidence: [{ review: 'approved' }] }, then: { role: 'merge', title: 'Merge' } }],
    [{ id: 'merge', kind: 'person', outcomes: ['merged'] }],
  )
  const { store: dependencies } = rig(undefined, undefined, { intents: [personCard], channel: [{
    id: 'added-decide', kind: 'signal', at: 2, signal: 'added', intent: 5, title: personCard.title, by: { kind: 'flow', name: 'Ship' },
  }] }, GOAL, new Map([[execution.id, execution]]))
  const actual = previewStore(dependencies.getSnapshot())
  const store = { ...dependencies, subscribe: actual.subscribe, getSnapshot: actual.getSnapshot,
    consumeTeamFrame: (room: string, serial: number) => actual.consumeTeamFrame(room, serial),
    flowReviewCandidates: vi.fn().mockResolvedValue([]),
  } as unknown as AppStore
  await render(store)
  act(() => row('Chat').click())
  await act(async () => {})
  // The Inbox's live Needs you row finds the card the Team waits on, and the alert opens it.
  expect(waitingDecisionOf(ROOM, actual.getSnapshot())).toBe(5)
  await act(async () => actual.openTeamDecision(ROOM, 5))
  expect(document.body.textContent).toContain('Choose the attempt this step answers for.')
  expect(row('Chat').getAttribute('aria-selected')).toBe('true')
  expect(actual.getSnapshot().teamFrameRequests[ROOM]).toBeUndefined()
  // Closed, then the #5 link in Chat opens the same picker, with no trip to the board.
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Cancel')!.click())
  expect(document.body.textContent).not.toContain('Choose the attempt this step answers for.')
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label^="Open task #5"]')!.click())
  expect(document.body.textContent).toContain('Choose the attempt this step answers for.')
  expect(row('Chat').getAttribute('aria-selected')).toBe('true')
})

it('restores a persisted Board without treating remembered tiles as a new navigation choice', async () => {
  const key = sessionKey('codex', 'a')
  const {store} = await renderRoom({members:[key],view:{framePage:'board',sideBySide:{tiles:[key]}}})
  expect(row('Board').getAttribute('aria-selected')).toBe('true')
  expect(container.querySelector('[data-slot="side-by-side-grid"]')).toBeNull()
  const side = row('Side by side')
  await act(async()=>side.click())
  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(1)
  expect(store.lastView().framePage).toBe('room')
})

it('keeps a Seat Message address while approval temporarily removes the Room composer', async () => {
  const {store} = rig()
  let snapshot = {...store.getSnapshot(),approvals:[{key:sessionKey('codex','c1'),approval:{id:'approval-address',type:'command',kind:'shell',command:'ls',cwd:'/repo'}}] as unknown as AppSnapshot['approvals']}
  Object.assign(store,{getSnapshot:()=>snapshot})
  await render(store)
  expect(container.querySelector('[data-slot="composer-text"]')?.closest('[hidden]')).not.toBeNull()
  await seatAction('Opus','Message')
  snapshot = {...snapshot,approvals:[]}
  await render(store)
  expect(audience().textContent).toContain('Opus')
  act(()=>type(sharedBox(),'Keep the retry bounded'))
  sharedEnter()
  await act(async()=>{})
  expect(store.teamPost).toHaveBeenCalledWith(ROOM,'Keep the retry bounded',{runtime:'claude',sessionId:'k1'})
  expect(store.teamHandout).not.toHaveBeenCalled()
})

it('keeps selected older Run target and PR facts on Board and Chat without borrowing the latest target', async () => {
  const old = {version:2,id:'facts-old',goal:ROOM,state:'settled',startedAt:1,reason:null,operations:[],rounds:[{n:1,role:'Earlier reviewer',cards:[1],seats:['former-reviewer'],evidence:[],state:'closed',cause:'seed'}],legacyRun:null,document:FLOW_DOCUMENT,
    target:{kind:'pull-request',label:'Old subject',pr:4,url:'https://example.com/pull/4',head:'old-head',base:null,dirty:false}} as unknown as FlowExecution
  const current = {...old,id:'facts-new',continues:old.id,startedAt:2,state:'running' as const,target:{...old.target!,label:'New subject',pr:9,url:'https://example.com/pull/9',head:'new-head'}}
  current.rounds=[{...old.rounds[0]!,cards:[2],seats:[]}]
  const {store}=rig(undefined,undefined,{},GOAL,new Map([[old.id,old],[current.id,current]]))
  const base=store.getSnapshot()
  const evidence={room:ROOM,stamp:1,checks:[],refused:[],unreadable:null,cards:[1,2].map(card=>({card,running:[],facts:[{by:null,freshness:{state:'fresh'},record:{id:`pr-${card}`,observedAt:card,fact:{kind:'pr',number:card===1?4:9,url:`https://example.com/pull/${card===1?4:9}`,head:card===1?'old-head':'new-head',state:'open'}}}]}))} as unknown as import('@harnessdesk/protocol').BoardEvidence
  const scoped={...base,boardEvidence:new Map([[ROOM,evidence]])}
  Object.assign(store,{getSnapshot:()=>scoped})
  await render(store)
  expect(teamFact('Continues')?.textContent).toContain('Run 1')
  const choose = container.querySelector<HTMLSelectElement>('select[aria-label="Run in Details"]')!
  await act(async () => { choose.value = old.id; choose.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(memberList().textContent).toContain('Read only')
  expect(memberList().textContent).toContain('Earlier reviewer')
  expect(memberList().textContent).not.toContain('Opus')
  expect(memberList().querySelector('[aria-label="Seat an Agent in this Team"]')).toBeNull()
  expect(container.querySelector('section[aria-label="Run"] [data-slot="tool-section-value"]')?.textContent).toBe('Recorded')
  for(const page of ['Board','Chat']) {
    await act(async()=>row(page).click())
    expect(teamFact('At')?.textContent).toContain('old-head on Old subject')
    expect(teamFact('Pull request')?.textContent).toContain('#4')
    expect(teamFact('At')?.textContent).not.toContain('new-head')
    expect(teamFact('Pull request')?.textContent).not.toContain('#9')
  }
})

it('remounts the chosen Thread while retaining the Side by side arrangement', async () => {
  const key = sessionKey('codex', 'a')
  const arrangement = {tiles:[key],pinned:[key],focused:key,modes:{[key]:'browser' as const}}
  const {store} = await renderRoom({members:[key],view:{framePage:'room',chatLayout:'side-by-side',sideBySide:arrangement}})
  expect(container.querySelector('[data-slot="side-by-side-grid"]')).not.toBeNull()
  act(()=>container.querySelector<HTMLButtonElement>('button[title="Together"], button[title="Split"]')!.click())
  await act(async()=>menuRow('Together').click())
  expect(container.querySelector('[data-slot="side-by-side-grid"]')).toBeNull()
  expect(store.lastView()).toMatchObject({framePage:'room',chatLayout:'thread',sideBySide:arrangement})
  act(()=>root.render(<div>Another view</div>))
  const restored=await renderRoom({members:[key],view:store.lastView()})
  expect(container.querySelector('[data-slot="side-by-side-grid"]')).toBeNull()
  const side=row('Side by side')
  await act(async()=>side.click())
  expect(container.querySelector('[data-slot="side-by-side-grid"]')).not.toBeNull()
  expect(restored.store.lastView()).toMatchObject({chatLayout:'side-by-side',sideBySide:arrangement})
  act(()=>root.render(<div>Another view</div>))
  await renderRoom({members:[key],view:restored.store.lastView()})
  expect(container.querySelector('[data-slot="side-by-side-grid"]')).not.toBeNull()
})

it('reads Seat model names from each runtime catalog rather than the active catalog', async () => {
  const peers = [{...CODEX,model:'shared-model'}, {...CLAUDE,model:'shared-model'}]
  const {store}=rig(peers)
  const snapshot={...store.getSnapshot(),activeRuntime:runtimeId('codex'),models:[{id:'shared-model',displayName:'First model',isDefault:true,reasoningLevels:[],supportsImages:false}]} as AppSnapshot
  Object.assign(store,{getSnapshot:()=>snapshot, modelsFor:vi.fn(async (runtime:string)=>[{id:'shared-model',displayName:runtime==='codex'?'First model':'Second model'}])})
  await render(store)
  const rows=[...memberList().querySelectorAll('[data-slot="list-row"]')]
  expect(rows.find(one=>one.textContent?.includes('Opus'))?.textContent).toContain('Second model')
  expect(rows.find(one=>one.textContent?.includes('Codex'))?.textContent).toContain('First model')
})

it('ignores stale runtime catalogs after the active runtime and Team change', async () => {
  const peers=[{...CODEX,model:'shared-model'},{...CLAUDE,model:'shared-model'}]
  const {store}=rig(peers)
  const initial=store.getSnapshot()
  let snapshot={...initial,activeRuntime:runtimeId('codex'),models:[{id:'shared-model',displayName:'Active first',isDefault:true,reasoningLevels:[],supportsImages:false}]} as AppSnapshot
  const requests: Array<{runtime:string;resolve:(models:unknown[])=>void}>=[]
  Object.assign(store,{getSnapshot:()=>snapshot,modelsFor:vi.fn((runtime:string)=>new Promise(resolve=>requests.push({runtime,resolve})))})
  await render(store)
  const old=requests.splice(0)
  const nextRoom='next-team'
  snapshot={...snapshot,activeRuntime:runtimeId('claude'),models:[{...snapshot.models[0]!,displayName:'Active second'}],
    teams:new Map([[nextRoom,{...state,id:nextRoom}]]),goals:new Map([[nextRoom,{...GOAL,goal:{...GOAL.goal,id:nextRoom}}]])}
  await render(store,nextRoom)
  await act(async()=>old.forEach(request=>request.resolve([{id:'shared-model',displayName:'Obsolete catalog'}])))
  expect(memberList().textContent).not.toContain('Obsolete catalog')
  expect(memberList().textContent).toContain('Active second')
  await act(async()=>requests.forEach(request=>request.resolve([{id:'shared-model',displayName:request.runtime==='codex'?'Fresh first':'Fresh second'}])))
  expect(memberList().textContent).toContain('Fresh first')
  expect(memberList().textContent).toContain('Fresh second')
  expect(memberList().textContent).not.toContain('Obsolete catalog')
})

it('returns to the last chosen Chat view after another Team page without clearing tiles', async () => {
  const key=sessionKey('codex','a')
  const {store}=await renderRoom({members:[key]})
  const side=row('Side by side')
  await act(async()=>side.click())
  await act(async()=>row('Board').click())
  await act(async()=>row('Chat').click())
  expect(container.querySelector('[data-slot="side-by-side-grid"]')).not.toBeNull()
  expect(store.lastView().chatLayout).toBe('side-by-side')
  act(()=>container.querySelector<HTMLButtonElement>('button[title="Together"], button[title="Split"]')!.click())
  await act(async()=>menuRow('Together').click())
  await act(async()=>row('Board').click())
  await act(async()=>row('Chat').click())
  expect(container.querySelector('[data-slot="side-by-side-grid"]')).toBeNull()
  expect(store.lastView()).toMatchObject({chatLayout:'thread',sideBySide:{tiles:[key]}})
})

it('refreshes Seat display names when the active catalog changes without accepting stale or foreign names', async () => {
  const {store}=rig([{...CODEX,model:'shared-model'},{...CLAUDE,model:'shared-model'}])
  let snapshot={...store.getSnapshot(),activeRuntime:runtimeId('codex'),models:[]} as AppSnapshot
  const requests:Array<{runtime:string;resolve:(models:unknown[])=>void}>=[]
  Object.assign(store,{getSnapshot:()=>snapshot,modelsFor:vi.fn((runtime:string)=>new Promise(resolve=>requests.push({runtime,resolve})))})
  const detail=(name:string)=>[...memberList().querySelectorAll('[data-slot="list-row"]')].find(one=>one.querySelector('[data-slot="list-row-title"]')?.textContent===name)!.textContent
  await render(store)
  await act(async()=>requests.splice(0).forEach(request=>request.resolve([])))
  expect(detail('Codex')).toContain('Model not recorded')
  const model={id:'shared-model',displayName:'First catalog label',isDefault:true,reasoningLevels:[],supportsImages:false}
  snapshot={...snapshot,models:[model]}
  await render(store)
  expect(detail('Codex')).toContain('First catalog label')
  expect(detail('Opus')).toContain('Model not recorded')
  expect(detail('Opus')).not.toContain('First catalog label')
  const older=requests.splice(0)
  expect(older).toHaveLength(2)
  snapshot={...snapshot,models:[{...model,displayName:'Refreshed catalog label'}]}
  await render(store)
  expect(detail('Codex')).toContain('Refreshed catalog label')
  expect(row('Codex').querySelector('[data-slot="list-row-subtitle"] [title]')?.getAttribute('title')).toBe('Refreshed catalog label')
  await act(async()=>older.forEach(request=>request.resolve([{...model,displayName:'Stale catalog label'}])))
  expect(detail('Codex')).toContain('Refreshed catalog label')
  expect(memberList().textContent).not.toContain('Stale catalog label')
  await act(async()=>requests.forEach(request=>request.resolve([])))
  expect(detail('Codex')).toContain('Refreshed catalog label')
  expect(detail('Opus')).toContain('Model not recorded')
  const count=(store.modelsFor as ReturnType<typeof vi.fn>).mock.calls.length
  snapshot={...snapshot,models:[{...snapshot.models[0]!,description:'Catalog metadata',reasoningLevels:[{id:'high',label:'High'}]}]}
  await render(store)
  expect((store.modelsFor as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(count)
  expect(detail('Codex')).toContain('Refreshed catalog label')
})

it('names the disabled Findings tab without an internal Team noun', async () => {
  await render(rig().store)
  const findings = row('Findings')
  expect((findings as HTMLButtonElement).disabled).toBe(true)
})


it('stopped Seats stay readable while their agent actions and composer recipients are refused', async () => {
 const stopped={id:'stopped-seat',session:{runtime:'codex',sessionId:'c1'},agent:{name:'Writer'},openedAt:1,closed:2,role:'writer'}
 const {store}=rig(undefined,undefined,{}, {...GOAL,pastMembers:[stopped]} as unknown as GoalView)
 await render(store)
 expect(row('Writer').textContent).toContain('Stopped')
 seatMenu(row('Writer'))
 for(const label of ['Message','Watch beside','Remove from Team']) {
   const action=[...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one=>one.textContent?.startsWith(label))
   expect(action,label).toBeTruthy()
   expect(action!.getAttribute('aria-disabled')).toBe('true')
 }
 act(()=>row('Writer').querySelector<HTMLButtonElement>('button[title^="Actions for "]')!.click())
 act(()=>row('Chat').click());await act(async()=>{})
 sendTo()
 expect([...document.querySelectorAll('[role="switch"]')].some(one=>one.textContent?.includes('Codex'))).toBe(false)
})


it('refreshes the actual Overview pick wording when board evidence arrives', async () => {
  const { teamWordsRepairFixture } = await import('../preview/team-words-repairs-fixture')
  const { view, store } = teamWordsRepairFixture()
  const withEvidence = store.getSnapshot()
  let current: AppSnapshot = { ...withEvidence, boardEvidence: new Map() }
  store.getSnapshot = () => current
  await render(store, view.goal.id)
  await act(async () => row('Overview').click())
  const overview = () => container.querySelector('[data-slot="run-view"]')!.textContent
  expect(container.querySelector('[data-slot="run-view"]')).not.toBeNull()
  expect(overview()).not.toContain('Referee picked')
  current = withEvidence
  await render(store, view.goal.id)
  expect(overview()).toContain('Picked')
})

it.each([false, true])('opens a comparison on its tiles with a late Run %s and leaves Overview one tab away', async late => {
  const { TEAM_START_POLICIES } = await import('../preview/team-start-fixture')
  const execution = { version: 2, id: 'comparison-start', goal: ROOM, state: 'running', reason: null, legacyRun: null, operations: [], rounds: [],
    document: { format: 'agents', flow: TEAM_START_POLICIES.comparison } } as unknown as FlowExecution
  const runs = new Map<string, FlowExecution>(late ? [] : [[execution.id, execution]])
  const { store, pushes } = rig(undefined, undefined, undefined, GOAL, runs)
  await render(store)
  if (late) { runs.set(execution.id, execution); await pushes({ updatedAt: 2 }) }
  expect(row('Work').getAttribute('aria-selected')).toBe('true')
  const side = row('Side by side'); await act(async () => side.click())
  expect(container.querySelector('[data-slot="side-by-side-tile"]')).not.toBeNull()
  expect(container.querySelector('[data-slot="team-overview"]')).toBeNull()
  await act(async () => row('Overview').click())
  await pushes({ updatedAt: 3 })
  expect(container.querySelector('[data-slot="team-overview"]')).not.toBeNull()
})

it('opens only the two comparison attempts, leaving its agent judge off the initial tiles', async () => {
  const { TEAM_START_POLICIES } = await import('../preview/team-start-fixture')
  const execution = { version: 2, id: 'comparison-with-judge', goal: ROOM, state: 'running', reason: null, legacyRun: null, operations: [], rounds: [],
    document: { format: 'agents', flow: TEAM_START_POLICIES.comparison } } as unknown as FlowExecution
  const view = { ...GOAL, members: [
    { id: 'attempt-a', session: { runtime: 'codex', sessionId: 'c1' }, role: 'competitor', openedAt: 1, closed: null, agent: { name: 'Attempt A' } },
    { id: 'attempt-b', session: { runtime: 'claude', sessionId: 'k1' }, role: 'competitor', openedAt: 1, closed: null, agent: { name: 'Attempt B' } },
    { id: 'judge-seat', session: { runtime: 'codex', sessionId: 'judge-session' }, role: 'judge', openedAt: 1, closed: null, agent: { name: 'Judge' } },
  ] } as unknown as GoalView
  const { store } = rig(undefined, undefined, undefined, view, new Map([[execution.id, execution]]))
  await render(store)
  const side = row('Side by side'); await act(async () => side.click())
  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(2)
})

it.each([
  { withChecks: false, files: 1, fileLabel: '1 file' },
  { withChecks: true, files: 2, fileLabel: '2 files' },
])('keeps the judge and attempt identities in a merge receipt with $fileLabel', async ({ withChecks, files, fileLabel }) => {
  const { comparisonVerdictStore } = await import('../preview/comparison-verdict-fixture')
  const store = comparisonVerdictStore('merged')
  const snapshot = store.getSnapshot()
  const run = snapshot.flowExecutions.get('run-comparison')!
  if (run.document.format !== 'agents') throw new Error('Expected a comparison Flow')
  const room = run.goal
  const evidence = snapshot.boardEvidence.get(room)!
  const review = evidence.cards.find(one => one.card === 5)!.facts[0]!
  if (review.record.fact.kind !== 'review') throw new Error('Expected a recorded pick')
  const reason = 'Attempt A keeps retries inside the client.'
  const team = snapshot.teams.get(room)!
  const board = { ...team, intents: team.intents.filter(card => withChecks || card.role !== 'verify').map(card =>
    card.id === 5 ? { ...card, note: reason } : card) }
  const goal = snapshot.goals.get(room)!
  const execution = { ...run, rounds: run.rounds.filter(round => withChecks || round.role !== 'verify'),
    document: { ...run.document, flow: { ...run.document.flow, roles: run.document.flow.roles.map(role =>
      role.kind === 'person' ? { ...role, unchanged: 'accepted' } : role) } } }
  const mergedReview = { ...review, record: { ...review.record, id: 'merge-review', card: { board: room, id: 6 },
    fact: { ...review.record.fact, verdict: 'merged', by: 'person' } } } as typeof review
  vi.spyOn(store, 'getSnapshot').mockReturnValue({ ...snapshot,
    flowExecutions: new Map([[run.id, execution]]),
    teams: new Map([[room, board]]), goals: new Map([[room, { ...goal, board }]]),
    boardEvidence: new Map([[room, { ...evidence, cards: [
      ...evidence.cards.filter(one => withChecks || (one.card !== 3 && one.card !== 4)).map(one => one.card !== 1 ? one : {
        ...one, facts: one.facts.map(view => view.record.fact.kind !== 'diff' ? view : {
          ...view, record: { ...view.record, fact: { ...view.record.fact, files } },
        }),
      }),
      { card: 6, running: [], facts: [mergedReview] },
    ] }]]),
  })
  await render(store, room)
  const side = row('Side by side'); await act(async () => side.click())
  const receipt = container.querySelector('[data-slot="comparison-summary"]')!
  expect(receipt.querySelector('h2')?.textContent).toBe('A is in main')
  expect.soft(receipt.textContent).toContain(`“${reason}”`)
  expect.soft(receipt.textContent).toContain('Merged by a person')
  expect.soft(receipt.textContent).toContain('Assistant A · Model A · merged into main')
  expect.soft(receipt.textContent).toContain('Assistant B · Model B · not kept')
  expect.soft(receipt.textContent).toContain(` · ${fileLabel} · `)
  expect.soft(receipt.textContent?.includes('Checks')).toBe(withChecks)
  if (withChecks) expect(receipt.textContent).toContain('pnpm test')
})

it.each([1, 2])('keeps %s removed comparison tiles off the grid after remount', async count => {
  const { TEAM_START_POLICIES } = await import('../preview/team-start-fixture')
  const execution = { version: 2, id: 'comparison-grid-choice', goal: ROOM, state: 'running', reason: null, legacyRun: null, operations: [], rounds: [],
    document: { format: 'agents', flow: TEAM_START_POLICIES.comparison } } as unknown as FlowExecution
  const { store } = rig(undefined, undefined, undefined, GOAL, new Map([[execution.id, execution]]))
  const mount = async (view: ReturnType<typeof store.lastView> = {}) => {
    await act(async () => root.render(
      <StoreProvider store={store}>
        <MountProvider scope={{ area: 'main', id: 'pane-1', view: { kind: 'room', room: ROOM, framePage: 'room', ...view } }}>
          <TeamTest room={ROOM} />
        </MountProvider>
      </StoreProvider>,
    ))
  }
  await mount()
  const side = row('Side by side'); await act(async () => side.click())
  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(2)
  for (let index = 0; index < count; index++) {
    const actions = [...container.querySelectorAll<HTMLButtonElement>('button[title="Tile actions"]')]
    await act(async () => actions.at(-1)!.click())
    const remove = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.textContent === 'Take off the grid')!
    await act(async () => remove.click())
  }
  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(2 - count)
  const saved = store.lastView()
  act(() => root.render(<div>Another view</div>))
  await mount(saved)
  expect(container.querySelectorAll('[data-slot="side-by-side-tile"]')).toHaveLength(2 - count)
  expect(store.lastView().sideBySide?.tiles ?? []).toEqual(saved.sideBySide?.tiles ?? [])
})

it('a ready Team without a Run says Done in its header and keeps Overview uncounted', async () => {
 const {store}=rig([],undefined,{intents:[]},{...GOAL,activity:'ready-to-wrap'})
 await render(store)
 expect(container.querySelector('header [data-slot="dot"]')?.getAttribute('aria-label')).toBe('Done')
 expect(container.querySelector('[data-bar-tab="overview"]')?.textContent).toBe('Work')
})

it('opening another Team tab acknowledges its news through the host', async () => {
 const {store}=rig([],undefined,{intents:[]},{...GOAL,activity:'ready-to-wrap'})
 await render(store)
 vi.mocked(store.markTeamSeen).mockClear()
 act(()=>row('Board').click())
 await act(async()=>{})
 expect(store.markTeamSeen).toHaveBeenCalledWith(ROOM,0)
})

it('a ready Goal with a stopped Run keeps the stopped header state', async () => {
 const execution={version:2,id:'stopped',goal:ROOM,state:'stopped',reason:null,operations:[],rounds:[],legacyRun:null,document:FLOW_DOCUMENT} as FlowExecution
 const {store}=rig([],undefined,{intents:[]},{...GOAL,activity:'ready-to-wrap'},new Map([[execution.id,execution]]))
 await render(store)
 expect(container.querySelector('header [data-slot="dot"]')?.getAttribute('aria-label')).toBe('Stopped')
})


it('a ready Goal’s completed Run says the Team waits to be wrapped up, not that nothing waits', async () => {
 const execution={version:2,id:'complete',goal:ROOM,state:'settled',reason:null,end:{kind:'complete'},endedAt:20,operations:[],rounds:[],legacyRun:null,document:FLOW_DOCUMENT} as unknown as FlowExecution
 const {store}=rig([],undefined,{intents:[]},{...GOAL,activity:'ready-to-wrap'},new Map([[execution.id,execution]]))
 await render(store)
 expect(container.textContent).toContain('Every step finished. Wrap up the Team when you are ready.')
 expect(container.textContent).not.toContain('Nothing waits.')
})

it('shows where the finished work stays and merges only after confirmation', async () => {
  const execution = { version: 2, id: 'finished-branch', goal: ROOM, state: 'settled', reason: null,
    end: { kind: 'complete' }, endedAt: 20, operations: [], rounds: [], legacyRun: null, document: FLOW_DOCUMENT } as unknown as FlowExecution
  const { store } = rig([], undefined, { intents: [] }, { ...GOAL, activity: 'ready-to-wrap' }, new Map([[execution.id, execution]]))
  const work = { branch: 'team/fix-import', revision: 'abc1234', destination: 'main', base: 'def1234' }
  let merged = false
  const merge = vi.fn().mockRejectedValueOnce(new Error('The destination moved.')).mockImplementationOnce(async () => {
    merged = true
    return { branch: 'main', commit: work.revision, note: 'Your own changes are in stash@{0}.' }
  })
  const request = vi.fn(async (method: string, params: unknown) => {
    if (method === 'flow/branch-work') return merged ? null : work
    if (method === 'flow/branch-work/merge') return merge(params)
    return null
  })
  Object.assign(store, { transport: { request } })
  const click = async (label: string) => {
    const button = [...document.querySelectorAll('button')].find(one => one.textContent?.trim() === label)
    expect(button, label).toBeDefined()
    await act(async () => button!.click())
  }
  await render(store)
  expect(container.querySelector('[data-slot="run-ending"]')?.textContent).toContain('The Team’s committed work is still on team/fix-import.')
  expect(merge).not.toHaveBeenCalled()
  await click('Merge into main…')
  await click('Cancel')
  expect(merge).not.toHaveBeenCalled()
  await click('Merge into main…')
  await click('Merge')
  expect(document.body.textContent).toContain('The destination moved.')
  expect(container.textContent).not.toContain('The Team’s revision is on main.')
  await click('Merge')
  expect(merge).toHaveBeenLastCalledWith({ run: execution.id, ...work })
  expect(container.textContent).toContain('The Team’s revision is on main. Your own changes are in stash@{0}.')
  expect(container.textContent).not.toContain('Merge into main…')
})

it('acknowledges ready, ended Run and unread Seat news arriving while the Team is open', async () => {
 const execution={version:2,id:'watched-run',goal:ROOM,state:'running',reason:null,endedAt:null,operations:[],rounds:[],legacyRun:null,document:FLOW_DOCUMENT} as FlowExecution
 const {store}=rig([],undefined,{intents:[]},{...GOAL,activity:'working',readyAt:1,lastSeenAt:1},new Map([[execution.id,execution]]))
 let snapshot=store.getSnapshot()
 const listeners=new Set<()=>void>()
 Object.assign(store,{getSnapshot:()=>snapshot,subscribe:(fn:()=>void)=>{listeners.add(fn);return ()=>listeners.delete(fn)}})
 const update=async (patch:Partial<AppSnapshot>)=>{
  await act(async()=>{snapshot={...snapshot,...patch};listeners.forEach(fn=>fn())})
 }
 await render(store)
 expect(store.markTeamSeen).toHaveBeenCalledTimes(1)
 vi.mocked(store.markTeamSeen).mockClear()
 await update({goals:new Map([[ROOM,{...GOAL,activity:'ready-to-wrap',readyAt:20,lastSeenAt:1}]])})
 expect(store.markTeamSeen).toHaveBeenCalledOnce()
 vi.mocked(store.markTeamSeen).mockClear()
 await update({flowExecutions:new Map([[execution.id,{...execution,state:'settled',endedAt:30}]])})
 expect(store.markTeamSeen).toHaveBeenCalledOnce()
 vi.mocked(store.markTeamSeen).mockClear()
 const member={id:'news-seat',session:{runtime:'codex',sessionId:'c1'},role:null,openedAt:1,closed:null,agent:null} as GoalView['members'][number]
 await update({goals:new Map([[ROOM,{...GOAL,members:[member],readyAt:20,lastSeenAt:30}]])})
 vi.mocked(store.markTeamSeen).mockClear()
 await update({inbox:[{id:'older-news',read:false,at:35,tone:'neutral',title:'Earlier output',from:{runtime:'codex',sessionId:'c1',name:'Agent'}},
 {id:'newest-news',read:false,at:40,tone:'neutral',title:'New output',from:{runtime:'codex',sessionId:'c1',name:'Agent'}}]})
 expect(store.markTeamSeen).toHaveBeenCalledOnce()
 expect(store.markTeamSeen).toHaveBeenCalledWith(ROOM,40)
 vi.mocked(store.markTeamSeen).mockClear()
 await update({inbox:snapshot.inbox.map(one=>one.id==='newest-news'?{...one,at:50}:one)})
 expect(store.markTeamSeen).toHaveBeenCalledOnce()
 expect(store.markTeamSeen).toHaveBeenCalledWith(ROOM,50)
})


it('keeps generated Seat identity and work context off the compact roster lines', async () => {
 const nickname = 'Implementer · Codex Model A · High'
 const peer = {...CODEX, nickname, model:'model-a', title:'Implementer'}
 const view = {...GOAL, members:[{id:'compact-seat', session:{runtime:'codex',sessionId:'c1'},role:'implementer',openedAt:1,closed:null,agent:{name:'Implementer'},seatLabel:'Codex Model A · High',ran:{on:[{model:'Model A',effort:null}],workedMs:0}}]} as unknown as GoalView
 const {store}=rig([peer],undefined,{},view)
 const snapshot={...store.getSnapshot(),models:[{id:'model-a',displayName:'Model A',reasoningLevels:[],supportsImages:false}]} as AppSnapshot
 Object.assign(store,{getSnapshot:()=>snapshot,modelsFor:vi.fn(async()=>[{id:'model-a',displayName:'Model A'}])})
 await render(store)
 const seat=row('Implementer')
 expect(seat.getAttribute('role')).toBe('group')
 expect(seat.querySelector('[data-slot="list-row-title"]')?.textContent).toBe('Implementer')
 expect(seat.querySelector('[data-slot="list-row-subtitle"]')?.textContent).toBe('Model A')
 expect(seat.textContent).toContain('Working')
 expect(seat.textContent).not.toContain('Codex')
 expect(seat.textContent).not.toContain('Edit')
 expect(seat.getAttribute('aria-label')).toContain(nickname)
 expect(seat.querySelector('[title]')?.getAttribute('title')).toContain(nickname)
 expect(seat.querySelector('button[title="Actions for Implementer"]')).not.toBeNull()
})

it('preserves a custom Seat nickname while keeping model and status separate', async () => {
 const {store}=rig([{...CODEX,nickname:'Jane Doe',model:'model-a'}])
 Object.assign(store,{modelsFor:vi.fn(async()=>[{id:'model-a',displayName:'Model A'}])})
 await render(store)
 const seat=row('Jane Doe')
 expect(seat.querySelector('[data-slot="list-row-title"]')?.textContent).toBe('Jane Doe')
 expect(seat.querySelector('[data-slot="list-row-subtitle"]')?.textContent).toBe('Model A')
 expect(seat.textContent).toContain('Working')
})

it('names on Work and in Details what the record says a Seat ran on, not the choice its loaded chat now shows', async () => {
 const member = {id:'reviewer', session:{runtime:'codex',sessionId:'c1'}, role:'reviewer', openedAt:1,
  closed:null, seat:{model:'model-c'}, seatLabel:'Codex · Model C', ran:{on:[{model:'Model A',effort:null}],workedMs:0}} as unknown as GoalView['members'][number]
 const {store}=rig([{...CODEX,nickname:'Reviewer',model:'model-a'}],undefined,{}, {...GOAL,members:[member]})
 const first=store.getSnapshot()
 const key=sessionKey('codex','c1')
 const session=first.sessions.get(key)!
 await render(store)
 const work=()=>container.querySelector('[data-slot="team-overview"]')!.textContent
 expect(work()).toContain('Model A')
 expect(memberList().textContent).toContain('Model A')
 // A model picked for the next turn has not run anything yet, and the asked-for one never did.
 const option = { id:'selected-model', label:'Model', category:'model', type:'select',
  currentValue:'model-b', choices:[{value:'model-b',label:'Model B'}] } as const
 const picked={...first,sessions:new Map(first.sessions).set(key,{...session,options:[option]})}
 Object.assign(store,{getSnapshot:()=>picked})
 await render(store)
 expect(work()).not.toContain('Model B')
 expect(memberList().textContent).not.toContain('Model B')
 expect(work()).not.toContain('Model C')
 // Its next turn ran on it, and the chat has since been put down.
 const goal=picked.goals.get(ROOM)!
 const after={...picked,sessions:new Map([...picked.sessions].filter(([one])=>one!==key)),goals:new Map(picked.goals).set(ROOM,{...goal,
  members:[{...member,ran:{on:[{model:'Model A',effort:null},{model:'Model B',effort:null}],workedMs:5000}}]})}
 Object.assign(store,{getSnapshot:()=>after})
 await render(store)
 expect(work()).toContain('Model B, earlier Model A')
 expect(memberList().textContent).toContain('Model B, earlier Model A')
})

it('keeps Work and Details seats in seating order when one finishes a turn', async () => {
 const {store}=rig([{...CODEX,nickname:'API reviewer'}, {...CLAUDE,nickname:'Code reviewer',busy:true}])
 const key=sessionKey('codex','c1')
 const secondKey=sessionKey('claude','k1')
 const initial=store.getSnapshot()
 const second={...initial.sessions.get(key)!,runtime:runtimeId('claude'),id:sessionId('k1')}
 const before={...initial,sessions:new Map(initial.sessions).set(secondKey,second)}
 Object.assign(store,{getSnapshot:()=>before})
 const workOrder=()=>[...container.querySelectorAll('[data-slot="team-overview"] [data-seat] button[aria-label^="Open "]')].map(one=>one.getAttribute('aria-label'))
 const detailsOrder=()=>[...memberList().querySelectorAll('[data-slot="list-row-title"]')].map(one=>one.textContent)
 await render(store)
 expect(workOrder()).toEqual(['Open API reviewer','Open Code reviewer'])
 expect(detailsOrder()).toEqual(['API reviewer','Code reviewer'])
 const after={...before,sessions:new Map(before.sessions).set(key,{...before.sessions.get(key)!,status:{type:'idle' as const}})}
 Object.assign(store,{getSnapshot:()=>after})
 await render(store)
 expect(workOrder()).toEqual(['Open API reviewer','Open Code reviewer'])
 expect(detailsOrder()).toEqual(['API reviewer','Code reviewer'])
})

it('omits empty destination counts and the redundant singular Run history count', async () => {
 const execution={version:2,id:'quiet-run',goal:ROOM,state:'running',reason:null,operations:[],rounds:[],legacyRun:null,document:FLOW_DOCUMENT} as FlowExecution
 const {store}=rig([],undefined,{intents:[]},{...GOAL,activity:'working'},new Map([[execution.id,execution]]))
 const snapshot={...store.getSnapshot(),findings:new Map([[ROOM,{rows:[],filter:'all' as const,next:null,loading:false,error:null,problem:null,totals:{all:0}}]])}
 Object.assign(store,{getSnapshot:()=>snapshot})
 await render(store)
 expect(container.querySelector('[data-bar-tab="run"]')).toBeNull()
 expect(container.querySelector('[data-bar-tab="board"]')?.textContent).toBe('Tasks')
 expect(container.querySelector('[data-bar-tab="findings"]')).toBeNull()
})

it('offers Work Tasks and Chat as the only primary Team destinations', async () => {
  const { store } = rig([], undefined, { members: [] }, GOAL)
  await render(store)
  expect([...container.querySelectorAll('[data-bar-tab]')].map(one => one.textContent?.replace(/\d+$/, ''))).toEqual(['Work', 'Tasks', 'Chat'])
  expect(container.querySelector('[data-slot="team-overview"]')).not.toBeNull()
  await act(async () => row('Tasks').click())
  expect([...container.querySelectorAll('button')].some(one => one.textContent?.startsWith('Findings'))).toBe(true)
})


it('marks Chat while requests wait and names the requester on its approval card', async () => {
 const {store,raise}=triggerRig(PENDING)
 await render(store)
 const chat = row('Chat')
 expect(chat.querySelector('[data-slot="dot"][data-tone="warning"][data-pulse]')).not.toBeNull()
 await pickTeamPage('Chat')
 expect(container.querySelector('[data-slot="approval-card"]')?.textContent).toContain('Codex')
 await act(async()=>raise([]))
 expect(row('Chat').querySelector('[data-slot="dot"]')).toBeNull()
})

it('keeps the drafted composer visible and its audience intact while an approval waits', async () => {
 const {store,raise,respondToApproval}=triggerRig([])
 await render(store)
 await pickTeamPage('Chat')
 const box=container.querySelector<HTMLTextAreaElement>('textarea')!
 act(()=>type(box,'Keep this draft while I review'))
 const audienceBefore=audience().textContent
 await act(async()=>raise(PENDING))
 expect(container.querySelector('[data-slot="approval-card"]')).not.toBeNull()
 expect(box.closest('[hidden]')).toBeNull()
 expect(box.value).toBe('Keep this draft while I review')
 expect(audience().textContent).toBe(audienceBefore)
 expect(container.querySelector('[data-slot="room-stream"]')).not.toBeNull()
 const yes=[...container.querySelectorAll<HTMLButtonElement>('[data-slot="approval-card"] button')].find(one=>one.getAttribute('aria-label')==='Allow once')!
 await act(async()=>yes.click())
 expect(respondToApproval).toHaveBeenCalledOnce()
 expect(box.value).toBe('Keep this draft while I review')
 expect(box.closest('[hidden]')).toBeNull()
})

it('offers a way to an approval arriving below the fold without moving the reader or losing the draft', async () => {
 const {store,raise,respondToApproval}=triggerRig([])
 await render(store)
 await pickTeamPage('Chat')
 const box=container.querySelector<HTMLTextAreaElement>('textarea')!
 act(()=>type(box,'Keep this draft while reading earlier messages'))
 const audienceBefore=audience().textContent
 const stream=container.querySelector<HTMLDivElement>('[data-slot="room-stream"]')!
 Object.defineProperty(stream,'scrollHeight',{value:1000,configurable:true})
 Object.defineProperty(stream,'clientHeight',{value:400,configurable:true})
 stream.scrollTop=120
 act(()=>stream.dispatchEvent(new Event('scroll',{bubbles:true})))
 await act(async()=>raise(PENDING))
 expect(stream.scrollTop).toBe(120)
 expect(box.value).toBe('Keep this draft while reading earlier messages')
 expect(audience().textContent).toBe(audienceBefore)
 const waiting=()=>[...container.querySelectorAll<HTMLButtonElement>('button')].find(one=>one.textContent==='Approval waiting')
 expect(waiting(),'the request has a pinned way down even without a channel message').toBeDefined()
 await act(async()=>raise(PENDING.map(one=>({...one,approval:{...one.approval}}))))
 act(()=>waiting()!.click())
 expect(stream.scrollTop).toBe(1000)
 expect(waiting()).toBeUndefined()
 await act(async()=>raise(PENDING.map(one=>({...one,approval:{...one.approval}}))))
 expect(waiting(),'the same request is not a new arrival').toBeUndefined()
 expect(respondToApproval).not.toHaveBeenCalled()
 const yes=[...container.querySelectorAll<HTMLButtonElement>('[data-slot="approval-card"] button')].find(one=>one.getAttribute('aria-label')==='Allow once')!
 await act(async()=>yes.click())
 expect(respondToApproval).toHaveBeenCalledWith(sessionKey('codex','c1'),'a1',{type:'option',optionId:'yes'})
 expect(box.value).toBe('Keep this draft while reading earlier messages')
 expect(audience().textContent).toBe(audienceBefore)
})

it('only marks a new pending request below the fold and clears its door when it resolves', async () => {
 const {store,raise}=triggerRig(PENDING)
 await render(store)
 await pickTeamPage('Chat')
 const waiting=()=>[...container.querySelectorAll<HTMLButtonElement>('button')].find(one=>one.textContent==='Approval waiting')
 expect(waiting()).toBeUndefined()
 const stream=container.querySelector<HTMLDivElement>('[data-slot="room-stream"]')!
 Object.defineProperty(stream,'scrollHeight',{value:1000,configurable:true})
 Object.defineProperty(stream,'clientHeight',{value:400,configurable:true})
 stream.scrollTop=120
 act(()=>stream.dispatchEvent(new Event('scroll',{bubbles:true})))
 await act(async()=>raise(PENDING.map(one=>({...one,approval:{...one.approval}}))))
 expect(waiting(),'refreshing the same approval is not another arrival').toBeUndefined()
 await act(async()=>raise(PENDING.map(one=>({...one,approval:{...one.approval,id:'a2'}}))))
 expect(waiting(),'another request from the same member is a new arrival').toBeDefined()
 expect(stream.scrollTop).toBe(120)
 await act(async()=>raise([]))
 expect(waiting()).toBeUndefined()
 expect(stream.scrollTop).toBe(120)
})

it('keeps duplicate generated Agent names distinct and their real glyphs unframed', async () => {
 const members=[
  {id:'first',session:{runtime:'codex',sessionId:'c1'},role:'implementer',agent:{name:'Implementer'},seatLabel:'GPT 5.5 · High',openedAt:1,closed:null},
  {id:'second',session:{runtime:'codex',sessionId:'c2'},role:'implementer',agent:{name:'Implementer'},seatLabel:'GPT 5.5 · Low',openedAt:2,closed:null},
 ] as unknown as GoalView['members']
 const peers=[{...CODEX,nickname:'Implementer · GPT 5.5 · High'},{...CODEX,sessionId:'c2',nickname:'Implementer · GPT 5.5 · Low'}]
 const {store}=rig(peers,undefined,{}, {...GOAL,members})
 await render(store)
 const seats=[...memberList().querySelectorAll('[data-slot="list-row-title"]')].map(one=>one.textContent)
 expect(seats).toEqual(['Implementer 1','Implementer 2'])
 for(const name of ['Implementer 1','Implementer 2']) {
  const seat=row(name)
  expect(seat.querySelector('[data-slot="icon-tile"]')).toBeNull()
  expect(seat.querySelector('svg [data-ink="mono"]')).not.toBeNull()
 }
})

it('names two Seats of one Agent on the same model by role and ordinal in Work, never by model', async () => {
 const members=[
  {id:'first',session:{runtime:'codex',sessionId:'c1'},role:'reviewer',agent:{name:'API reviewer'},seatLabel:'Codex · Model A · High',ran:{on:[{model:'Model A',effort:'High'}],workedMs:0},openedAt:1,closed:null},
  {id:'second',session:{runtime:'codex',sessionId:'c2'},role:'reviewer',agent:{name:'API reviewer'},seatLabel:'Codex · Model A · High',ran:{on:[{model:'Model A',effort:'High'}],workedMs:0},openedAt:2,closed:null},
 ] as unknown as GoalView['members']
 const peers=[{...CODEX,nickname:'API reviewer · Codex · Model A · High'},{...CODEX,sessionId:'c2',nickname:'API reviewer · Codex · Model A · High 2'}]
 const {store}=rig(peers,undefined,{}, {...GOAL,members})
 await render(store)
 const work=container.querySelector('[data-slot="team-overview"]')!
 const names=[...work.querySelectorAll('[aria-label="Seats"] button[aria-label^="Open "]')].map(one=>one.getAttribute('aria-label'))
 expect(names).toEqual(['Open API reviewer 1','Open API reviewer 2'])
 expect(work.textContent).not.toContain('High 2')
 // The second line carries the model, the one fact the name leaves out: the agent alone read "Codex" on both.
 expect(work.querySelector('[aria-label="Seats"]')!.textContent!.split('Codex · Model A · High').length - 1).toBe(2)
})

it('keeps a generated Seat ordinal when an earlier Seat closes', async () => {
 const members=[
  {id:'first',session:{runtime:'codex',sessionId:'c1'},role:'implementer',agent:{name:'Implementer'},seatLabel:'GPT 5.5 · High',openedAt:1,closed:null},
  {id:'second',session:{runtime:'codex',sessionId:'c2'},role:'implementer',agent:{name:'Implementer'},seatLabel:'GPT 5.5 · Low',openedAt:2,closed:null},
 ] as unknown as GoalView['members']
 const peers=[{...CODEX,nickname:'Implementer · GPT 5.5 · High'},{...CODEX,sessionId:'c2',nickname:'Implementer · GPT 5.5 · Low'}]
 const {store}=rig(peers,undefined,{nicknames:{[sessionKey('codex','c1')]:'Implementer · GPT 5.5 · High',[sessionKey('codex','c2')]:'Implementer · GPT 5.5 · Low'}}, {...GOAL,members})
 await render(store)
 expect(row('Implementer 2').getAttribute('aria-label')).toContain('Low')
 const before=store.getSnapshot()
 const goal=before.goals.get(ROOM)!
 const after={...before,goals:new Map(before.goals).set(ROOM,{...goal,members:[members[1]!],pastMembers:[{...members[0]!,closed:{at:3,why:'released'}}]})}
 Object.assign(store,{getSnapshot:()=>after})
 await render(store)
 expect(row('Implementer 2').getAttribute('aria-label')).toContain('Low')
 expect(row('Implementer 1').getAttribute('aria-label')).toContain('High')
})

it('keeps the Team request in the scrolling thread above an independent visible composer', async () => {
 const {store}=triggerRig(PENDING)
 await render(store)
 await pickTeamPage('Chat')
 const card=container.querySelector('[data-slot="approval-card"]')!
 expect(card.closest('[data-slot="room-stream"]')).not.toBeNull()
 expect(card.closest('[data-slot="composer-dock"]')).toBeNull()
 expect(container.querySelector('[data-slot="composer-dock"] textarea')?.closest('[hidden]')).toBeNull()
 expect(container.querySelector('[data-slot="room-live-line"]')).toBeNull()
})


it('returns from the originating pending approval conversation to Chat without answering it', async () => {
  const { store, respondToApproval } = triggerRig(PENDING)
  await render(store)
  await pickTeamPage('Chat')
  const request = store.getSnapshot().approvals[0]
  const open = [...container.querySelectorAll<HTMLButtonElement>('[data-slot="approval-card"] button')].find(one => one.textContent === 'Open conversation')!
  await act(async () => open.click())
  const scope = container.querySelector('[data-slot="conversation-dock"] [data-slot="approval-card"]')!
  expect(scope).not.toBeNull()
  expect(scope.closest(`.${styles.columnBody}`)).not.toBeNull()
  expect(row('Chat').closest(`.${styles.columnBody}`)).toBeNull()
  expect(container.querySelector('[data-testid="conversation"]')?.textContent).toContain(String(PENDING[0]!.key))
  await pickTeamPage('Chat')
  expect(container.querySelector('[data-slot="conversation-dock"] [data-slot="approval-card"]')).toBeNull()
  expect(container.querySelector('[data-slot="approval-card"]')).not.toBeNull()
  expect(store.getSnapshot().approvals[0]).toBe(request)
  expect(respondToApproval).not.toHaveBeenCalled()
})

it('folds Run facts and Seats with summaries while preserving the add-seat doorway', async () => {
  const { store } = rig(undefined, undefined, {}, GOAL)
  await render(store)
  const run = container.querySelector('[data-slot="tool-section"][aria-label="Run"]')!
  const seats = container.querySelector('[data-slot="tool-section"][aria-label="Seats"]')!
  const toggle = run.querySelector<HTMLButtonElement>('button[aria-controls]')!
  expect(toggle).not.toBeNull()
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(run.querySelector('[data-slot="tool-section-value"]')?.textContent).toBe('No Run')
  expect(seats.querySelector('button[aria-controls]')?.getAttribute('aria-expanded')).toBe('true')
  expect(seats.querySelector('[data-slot="tool-section-value"]')?.textContent).toContain('2')
  expect(seats.querySelector('button[aria-label="Seat an Agent in this Team"]')).not.toBeNull()
  act(() => toggle.click())
  expect(run.querySelector('[data-slot="tool-section-body"]')?.hasAttribute('hidden')).toBe(true)
})

it('stops a Run that waits for the person from its Run workspace', async () => {
  const execution: FlowExecution = { version: 2, id: 'waiting-run', goal: ROOM, document: FLOW_DOCUMENT, state: 'stalled',
    reason: 'A Seat asked a question.', end: { kind: 'stalled' }, operations: [], legacyRun: null, rounds: [] }
  const { store } = rig([], [], { members: [] }, GOAL, new Map([[execution.id, execution]]))
  const stopping = vi.fn(async () => execution)
  store.stopFlowExecution = stopping
  await render(store)
  act(() => row('Run').click()); await act(async () => {})
  const action = [...container.querySelectorAll<HTMLButtonElement>('[data-bar-act] button')].find(one => one.textContent === 'Stop run…')!
  expect(action.disabled).toBe(false)
  act(() => action.click())
  const dialog = document.body.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Stop this Run?')
  await act(async () => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Stop run')!.click())
  expect(stopping).toHaveBeenCalledExactlyOnceWith('waiting-run', 'You stopped this Run. No further step starts.')
})

it('allows a stopped protected Run to finish cleanup from its Run workspace after confirmation', async () => {
  const execution: FlowExecution = { version: 2, id: 'protected-stop', goal: ROOM, document: FLOW_DOCUMENT, state: 'stopped', canStop: true,
    reason: 'Stopped by a mention.', end: { kind: 'stopped', by: 'person' }, operations: [], legacyRun: null, rounds: [] }
  const { store } = rig([], [], { members: [] }, GOAL, new Map([[execution.id, execution]]))
  const stopping = vi.fn(async () => execution)
  store.stopFlowExecution = stopping
  await render(store)
  act(() => row('Run').click()); await act(async () => {})
  const action = [...container.querySelectorAll<HTMLButtonElement>('[data-bar-act] button')].find(one => one.textContent === 'Stop run…')!
  expect(action.disabled).toBe(false)
  expect(container.textContent).toContain('Stopped')
  act(() => action.click())
  expect(stopping).not.toHaveBeenCalled()
  const dialog = document.body.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Finish stopping this Run?')
  await act(async () => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Stop run')!.click())
  expect(stopping).toHaveBeenCalledExactlyOnceWith('protected-stop', 'You stopped this Run. No further step starts.')
})
