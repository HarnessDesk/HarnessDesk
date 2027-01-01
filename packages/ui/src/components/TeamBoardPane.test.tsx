import { FRAME } from '../design/frame'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
  sessionKey,
  runtimeId,
  type BoardEvidence,
  type FindingRunView,
  type FlowExecution,
  type GoalView,
  type RuntimeInfo,
  type Session,
  type TeamState,
} from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider } from '../state/context'
import { WorkViewControlsOutlet, TopBarOutlet, TopBarProvider } from '../panels/top-bar'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { dismissOverlays } from '../design'
import { cardEvidence, checkView, ciView, factView, PREVIEW_UNSEEN, prView } from '../preview/evidence-fixture'
import { overviewRun } from '../preview/team-overview-fixture'
import { takeTaskChange, useTaskChange } from '../lib/changes-reveal'
import { ARM_MS } from './RunCheck'
import { TeamBoardPane } from './TeamBoardPane'

/**
 * The board.
 *
 * The referee's verbs used to live on the Team panel's list, and the panel is
 * gone — so they are pinned here, where they moved to. **The user's word is
 * final over any claim**: `release` takes work back off an agent, `done` and
 * `abandon` settle it, `reopen` puts it back in play, and each of them reaches
 * the host with the intent it names.
 *
 * `abandon` is here because merging the panel away would otherwise have lost
 * it. A board with only `Done` makes the reader lie to it to clear a card, and
 * "we are not doing this" is a different fact about the work than "this is
 * finished" — the kind of difference a board exists to keep.
 *
 * And the edge that makes this a board rather than a chart: a claimed card
 * names the conversation holding it, and pressing that opens exactly it.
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

const intent = (over: Record<string, unknown>) =>
  ({
    id: 1,
    title: 'Migrate auth callers',
    detail: null,
    state: 'open',
    files: ['src/api/**'],
    dependsOn: [],
    claim: null,
    blockedReason: null,
    handoff: null,
    note: null,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  }) as never

const ROOM = 'room-1'

it('shows the card task without the Seat completion instructions', async () => {
  const { store } = rig([intent({ detail: 'Compare the two changes.\n\nFinish this with complete_claim and an outcome of exactly one of: done.\n\nFinish this with complete_claim\'s split as well: the agreed split of files for the "builder" round, one list of path patterns for each of its 2 cards, in card order, no two overlapping. Each of those cards will own only its own list.' })])
  await render(store)
  expect(container.textContent).toContain('Compare the two changes.')
  expect(container.textContent).not.toContain('complete_claim')
})

it('shows the person’s exact addition in board and list views, including on a finished card', async () => {
  const words = 'Skip pnpm verify.\n  Run the nearby tests only.'
  const { store } = rig([intent({ state: 'done', note: 'Finished the change.', personAdditions: words })], {}, observed([], []))
  await render(store)
  expect(container.textContent).toContain('Added by the person')
  expect(container.textContent).toContain(words)
  expect(container.querySelector('[data-preserved-text]')?.textContent).toContain(words)
  expect(container.textContent).toContain('Finished the change.')
  await chooseBoardView('List')
  expect(container.textContent).toContain('Added by the person')
  expect(container.textContent).toContain(words)
  expect(container.querySelector('tr [data-preserved-text]')?.textContent).toContain(words)
})

const state = (intents: readonly unknown[], extra: Partial<TeamState> = {}): TeamState =>
  ({
    id: ROOM,
    name: 'Checkout rewrite',
    root: '/repo',
    members: [sessionKey('codex', 'c1')],
    messaging: true,
    intents,
    channel: [],
    ...extra,
  }) as unknown as TeamState

/* `extra` carries the parts of the board state a test needs to vary — the
   nicknames, so far, because who holds a card is a property of the board and
   there is no other way to write that case. */
const rig = (intents: readonly unknown[], extra: Partial<TeamState> = {}, evidence?: BoardEvidence, goal?: GoalView) => {
  /* `turns` and `itemsLoaded` are not decoration: every real session carries
     them, and anything reading a transcript — `isBusy`, `currentTurn` — reads
     `turns` without asking. A fixture that leaves them out passes until the
     first component that looks. */
  const held = {
    id: 'c1',
    runtime: 'codex',
    title: 'API migration',
    cwd: '/repo',
    status: { type: 'idle' },
    createdAt: 1,
    updatedAt: 1,
    turns: [],
    itemsLoaded: true,
  } as unknown as Session
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    workspace: { path: '/repo', name: 'repo', lastOpenedAt: 1 },
    /* `capabilities` is on every runtime the host sends; leaving it off makes
       a fixture that answers `undefined` to a question no real runtime can. */
    runtimes: [
      { id: 'codex', presentation: { name: 'Codex' }, capabilities: {} },
    ] as unknown as RuntimeInfo[],
    sessions: new Map([[sessionKey('codex', 'c1'), held]]),
    teams: new Map([[ROOM, state(intents, extra)]]),
    boardEvidence: new Map(evidence ? [[ROOM, evidence]] : []),
    goals: new Map(goal ? [[ROOM, goal]] : []),
  } as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    teamAdd: vi.fn().mockResolvedValue(undefined),
    teamIntent: vi.fn().mockResolvedValue(undefined),
    teamPost: vi.fn().mockResolvedValue(undefined),
    /* Asked for by the add dialog, whose last field can put a message in front
       of one member. Two here, so the "ask somebody" case has somebody. */
    teamPeers: vi.fn().mockResolvedValue([
      { runtime: 'codex', sessionId: 'c1', title: 'API migration', agent: 'Codex', nickname: 'Alpha', busy: false, here: true },
    ]),
    openSession: vi.fn().mockResolvedValue(undefined),
    /* A board with no flow, which is what every test in this file is about:
       no card carries a role, nothing here holds one, and the pane behaves
       exactly as it did before flows existed. */
    loadFlowRuns: vi.fn().mockResolvedValue(undefined),
    readFlowExecution: vi.fn().mockResolvedValue(undefined),
    loadBoardEvidence: vi.fn().mockResolvedValue(undefined),
    runCheck: vi.fn().mockResolvedValue({ kind: 'started' }),
    // The front door an empty Goal's board offers: an empty catalogue is
    // enough to mount it and read what root/goal it was opened with.
    openFrontDoor: vi.fn(),
    closeFrontDoor: vi.fn(),
    flowCatalog: vi.fn().mockResolvedValue([]),
    flowReviewCandidates: vi.fn().mockResolvedValue([]),
    decideFlowReview: vi.fn().mockResolvedValue(undefined),
    agentsIn: vi.fn().mockResolvedValue([]),
    openGoal: vi.fn(),
  } as unknown as AppStore
  return { store, snapshot }
}

const render = async (store: AppStore, focusCard?: number): Promise<void> => {
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TopBarProvider><PaneProvider scope={{ paneId: 'main', view: { kind: 'room', room: ROOM }, sessionKey: null }}>
          <WorkViewControlsOutlet owner="main" /><TopBarOutlet owner="main" fallback={{ place: 'Board Team', more: () => null }} />
          <TeamBoardPane room={ROOM} focusCard={focusCard} />
        </PaneProvider></TopBarProvider>
      </StoreProvider>,
    )
  })
  await act(async () => {})
}

it('reveals the requested task in columns and list without refocusing on an ordinary rerender', async () => {
  const { store } = rig([intent({ id: 1 }), intent({ id: 2, title: 'Second card' })])
  const frame = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  await render(store, 2)
  await frame()
  expect(document.activeElement).toBe(container.querySelector('article[data-task-target="2"]'))
  await chooseBoardView('List')
  await frame()
  expect(document.activeElement).toBe(container.querySelector('tr[data-job="2"]'))
  const filter = container.querySelector<HTMLInputElement>('input[placeholder="Filter jobs"]')!
  filter.focus()
  await render(store, 2)
  await frame()
  expect(document.activeElement).toBe(filter)
})

it('finds a job by its role as shown and as written in the Flow', async () => {
  const { store } = rig([intent({ id: 1, role: 'red-team' }), intent({ id: 2, title: 'Second card', role: 'writer' })])
  await render(store)
  await chooseBoardView('List')
  const filter = container.querySelector<HTMLInputElement>('input[placeholder="Filter jobs"]')!
  const search = (word: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, word)
    filter.dispatchEvent(new Event('input', { bubbles: true }))
  })
  for (const word of ['red team', 'red-team']) {
    await search(word)
    expect([...container.querySelectorAll('tr[data-job]')].map(one => one.getAttribute('data-job')), word).toEqual(['1'])
  }
})

it('B6 registers New job and Board/List in the shell with content facts', async () => {
  const { store } = rig([intent({})])
  await render(store)
  expect(container.querySelector('[data-slot="view-bar"]')).toBeNull()
  const add = container.querySelector<HTMLButtonElement>('[data-bar-act] > button[aria-label="New job"]')
  expect(add).not.toBeNull()
  expect(add!.textContent).toBe('New job')
  expect(add!.querySelector('svg')).not.toBeNull()
  expect(container.querySelector('[aria-label="Board summary"]')).toBeNull()
  await act(async () => container.querySelector<HTMLButtonElement>('button[title="View"]')!.click())
  expect([...document.querySelectorAll('[role="menuitem"]')].map(one => one.textContent)).toEqual(['Board', 'List'])
})

const chooseBoardView = async (label: 'Board' | 'List'): Promise<void> => {
  await act(async () => container.querySelector<HTMLButtonElement>(':is([data-bar-act], [data-slot="work-view-row"]) button[title="View"]')!.click())
  const choice = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(one => one.textContent === label)!
  expect(choice).toBeDefined()
  await act(async () => choice.click())
}
const openBoardMore = async (): Promise<void> => {
  await act(async () => container.querySelector<HTMLButtonElement>('[data-topbar="more"] button')!.click())
}
const boardAction = (label: string): HTMLButtonElement => {
  const choice = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(one => one.textContent?.startsWith(label))
  expect(choice).toBeDefined()
  return choice!
}

const button = (text: string): HTMLButtonElement => {
  const found = [...container.querySelectorAll('button')].find(
    (entry) => entry.textContent?.trim() === text,
  )
  if (!found) throw new Error(`no button labelled ${text}`)
  return found
}

/** The stop dialog's reason, found by the label a person reads rather than by its markup. */
const whyField = (): HTMLInputElement | null => {
  const label = [...document.querySelectorAll('label')].find((one) => one.textContent === 'Why it is stopped')
  return label ? (document.getElementById(label.htmlFor) as HTMLInputElement | null) : null
}

it('columns are what is known about the work, so no card has to repeat its own', async () => {
  const { store } = rig([
    intent({ id: 1, state: 'open' }),
    intent({ id: 2, state: 'claimed', title: 'Integration tests' }),
  ])
  await render(store)

  expect([...container.querySelectorAll('[data-slot="board-column"] h3')].map((one) => one.textContent)).toEqual([
    'Needs you',
    'Working',
    'In review',
    'To do',
    'Ready',
  ])
  expect(column('To do').textContent).toContain('#1')
  expect(column('Working').textContent).toContain('Integration tests')
  expect(container.textContent).toContain('src/api/**')
})

/**
 * The verbs, as the rebuild reaches them.
 *
 * They used to be three ghost buttons across the foot of every card, which
 * spent the width the title needed and named all four actions whether or not
 * they applied. They are one menu now — so these open it, which is also the
 * proof that a keyboard can still reach every verb a drag performs.
 */
const menuItems = async (id: number): Promise<HTMLElement[]> => {
  const trigger = container.querySelector<HTMLButtonElement>(
    `button[aria-label="What to do with #${id}"]`,
  )
  if (!trigger) throw new Error(`no menu on #${id}`)
  /* A native button activated with Enter emits a click after keydown. jsdom
     does not synthesize that browser default, so deliver both parts of the
     keyboard activation sequence that Base UI receives in Chromium. */
  act(() => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    trigger.click()
  })
  await act(async () => {})
  /* Portalled, so the menu is in the document and not in the mount. */
  return [...document.querySelectorAll('[data-slot="dropdown-menu-item"]')] as HTMLElement[]
}

const pick = async (id: number, label: string): Promise<void> => {
  const items = await menuItems(id)
  const found = items.find((one) => one.textContent?.includes(label))
  if (!found) {
    throw new Error(
      `no menu item like “${label}” on #${id}; saw ${items.map((one) => one.textContent).join(' | ')}`,
    )
  }
  act(() => found.click())
  await act(async () => {})
}

/* jsdom has no `DragEvent`, so the transfer object is supplied. What is being
   tested is the pane's rules about where a card may land, not the browser's
   drag implementation. */
const drag = (type: string): Event => {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: { setData: () => {}, dropEffect: '', effectAllowed: '' },
  })
  return event
}

const card = (title: string): HTMLElement => {
  const found = [...container.querySelectorAll('[data-slot="board-card"]')].find((one) =>
    one.textContent?.includes(title),
  )
  if (!found) throw new Error(`no card for ${title}`)
  return found as HTMLElement
}

const column = (name: string): HTMLElement => {
  const found = [...container.querySelectorAll('[data-slot="board-column"]')].find((one) =>
    one.querySelector('h3')?.textContent?.trim().startsWith(name),
  )
  if (!found) throw new Error(`no column named ${name}`)
  return found as HTMLElement
}

it('the referee wins: release on a claimed intent reaches the host', async () => {
  const { store } = rig([
    intent({ state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } }),
  ])
  await render(store)

  await pick(1, 'Take it back off')
  expect(store.teamIntent).toHaveBeenCalledWith(ROOM, 1, 'release')
})

it('abandoning is offered, and is not the same act as finishing', async () => {
  const { store } = rig([intent({ state: 'open' })])
  await render(store)

  await pick(1, 'Abandon')
  expect(store.teamIntent).toHaveBeenCalledWith(ROOM, 1, 'abandon')

  await pick(1, 'Mark done')
  expect(store.teamIntent).toHaveBeenLastCalledWith(ROOM, 1, 'done')
})

it('settled work can be put back in play', async () => {
  const { store } = rig([intent({ state: 'done' })], {}, observed([], []))
  await render(store)

  await pick(1, 'Put back in play')
  expect(store.teamIntent).toHaveBeenCalledWith(ROOM, 1, 'reopen')
})

it('what a drop did is in the card’s menu: done, and taking work back off its holder', async () => {
  const { store } = rig([
    intent({ id: 1, state: 'open' }),
    intent({ id: 2, state: 'claimed', title: 'Round the totals', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } }),
  ])
  await render(store)
  await pick(1, 'Mark done')
  expect(store.teamIntent).toHaveBeenCalledWith(ROOM, 1, 'done')
  await pick(2, 'Take it back off')
  expect(store.teamIntent).toHaveBeenLastCalledWith(ROOM, 2, 'release')
})

/**
 * Stopping work, and the question the drop asks first.
 *
 * The Blocked column existed before the user had any way to put anything in
 * it: `release(blocked)` belongs to whoever holds the claim, so a person who
 * knew a job should not be worked could only abandon it — a different sentence,
 * and a permanent one.
 *
 * The reason is asked for rather than hoped for, because a card in Blocked
 * that does not say what stopped it sends the next reader to the channel, which
 * is the trip the board exists to save.
 */
it('stopping a card asks why before it stops anything', async () => {
  const { store } = rig([intent({ state: 'open' })])
  await render(store)

  await pick(1, 'Stop it — say why')
  await act(async () => {})

  // Nothing has happened yet — the question is the point.
  expect(store.teamIntent).not.toHaveBeenCalled()
  const why = whyField()
  if (!why) throw new Error('nobody was asked why')
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      why,
      'waiting on the rename',
    )
    why.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const stop = [...document.querySelectorAll('button')].find(
    (one) => one.textContent?.trim() === 'Stop it',
  )
  act(() => stop?.click())
  await act(async () => {})

  expect(store.teamIntent).toHaveBeenCalledWith(ROOM, 1, 'block', 'waiting on the rename')
})

it('cancelling the question leaves the card where it was', async () => {
  const { store } = rig([intent({ state: 'open' })])
  await render(store)

  await pick(1, 'Stop it — say why')

  const cancel = [...document.querySelectorAll('button')].find(
    (one) => one.textContent?.trim() === 'Cancel',
  )
  act(() => cancel?.click())
  await act(async () => {})

  expect(store.teamIntent).not.toHaveBeenCalled()
  expect(whyField()).toBeNull()
  expect(column('To do').textContent).toContain('Migrate auth callers')
})

it('offers the same stop from the card’s own menu', async () => {
  const { store } = rig([intent({ state: 'open' })])
  await render(store)

  await pick(1, 'Stop it — say why')
  expect(whyField()).not.toBeNull()
  expect(store.teamIntent).not.toHaveBeenCalled()
})

/**
 * Adding work, asking for what work actually has.
 *
 * The field this replaces took a title and nothing else, so `files` — the
 * patterns a claim owns, and therefore the entire reason two agents can work
 * one repository without fighting — could only ever be set by an agent calling
 * `add_intent`. The person who knows which directory a job lives in is usually
 * the person adding it.
 */
/**
 * Two doors, and the small one is the common one.
 *
 * A title typed into the header and pressed once is how most work goes up, and
 * that path must not get slower because a longer one exists beside it.
 */
/**
 * The long form, and everything that opens it.
 *
 * The dialog's own behaviour is pinned in AddWork.test.tsx; what the pane owes
 * it is the roster it needs for the field that can ask somebody to take the
 * job, and a door that is a button rather than an ellipsis hidden inside a
 * text field. There are two, and they are the two states of the same screen —
 * the header's while there is work, the empty board's while there is not.
 */
it('opens the long form from the header, and hands it who is in the room', async () => {
  const { store } = rig([intent({})])
  await render(store)

  const door = [...container.querySelectorAll('button')].find((one) =>
    one.textContent?.trim() === 'New job',
  )
  if (!door) throw new Error('no way to the long form')

  /* WCAG 2.5.3, Label in Name: the accessible name has to *contain* the
     visible one, or "click New job" reaches nothing. The label is hidden by a
     container query below 26rem and the glyph carries the button alone, so it
     needs an `aria-label` — and the first one replaced the visible label
     instead of leading with it. */
  expect(door.getAttribute('aria-label')).toContain(door.textContent?.trim())

  /* And the glyph, which is the half a test can otherwise never see: jsdom
     evaluates no container query, so the `@[26rem]/board` that hides the label
     in a narrow pane never fires here. Without an icon the button would be an
     empty rectangle at that width and every assertion above would still
     pass. */
  expect(door.querySelector('svg'), 'the button has no glyph to fall back on').not.toBeNull()

  act(() => door.click())
  await act(async () => {})

  const dialog = document.querySelector('[role="dialog"][aria-label="New job"]')
  expect(dialog?.querySelector('[data-slot="dialog-title"]')?.textContent).toBe('New job')
  expect(dialog?.textContent).toContain('Files it will own')
  expect(store.teamPeers).toHaveBeenCalledWith(ROOM)
  // The roster is what makes "ask somebody to pick it up" a real choice.
  expect(document.body.textContent).toContain('Alpha')
})

it('offers the same long form from an empty board', async () => {
  const { store } = rig([])
  await render(store)

  const door = [...container.querySelectorAll('button')].find(
    (one) => one.getAttribute('aria-label')?.startsWith('New job'),
  )
  if (!door) throw new Error('an empty board offers no way to start')
  act(() => door.click())
  await act(async () => {})
  expect(document.body.textContent).toContain('Files it will own')
})

it('an empty Goal’s empty board also offers to start a team, reusing that Goal rather than a new one', async () => {
  const empty = { goal: { id: ROOM, root: '/repo', revision: 3, origin: { kind: 'person' } }, members: [] } as unknown as GoalView
  const { store } = rig([], {}, undefined, empty)
  await render(store)

  await openBoardMore()
  await act(async () => boardAction('Start with a team').click())
  await act(async () => {})

  expect(store.openFrontDoor).toHaveBeenCalledWith({ kind: 'project', root: '/repo' }, { id: ROOM, revision: 3 })
})

it('an empty board with no Goal behind it offers no team action — there is no root or revision to reuse', async () => {
  const { store } = rig([])
  await render(store)
  await openBoardMore()
  expect(boardAction('Start with a team').getAttribute('aria-disabled')).toBe('true')
  expect(boardAction('Start with a team').title).toBe('This Team already has work')
  await act(async () => boardAction('Start with a team').click())
  expect(store.openFrontDoor).not.toHaveBeenCalled()
})

it('a Goal that already has a Seat is not an empty Goal to reuse, so its board offers no team action', async () => {
  // Offering the front door here would silently create a second, unrelated
  // run beside the one this Goal is already carrying.
  const seated = { goal: { id: ROOM, root: '/repo', revision: 1, origin: { kind: 'person' } }, members: [{ session: { runtime: 'codex', sessionId: 'c1' }, closed: null }] } as unknown as GoalView
  const { store } = rig([], {}, undefined, seated)
  await render(store)
  await openBoardMore()
  expect(boardAction('Start with a team').getAttribute('aria-disabled')).toBe('true')
  expect(boardAction('Start with a team').title).toBe('This Team already has work')
  await act(async () => boardAction('Start with a team').click())
  expect(store.openFrontDoor).not.toHaveBeenCalled()
})

/**
 * The quick path is a shortcut and never a mode.
 *
 * It opens from one click, so it has to close from one key — otherwise a
 * person who pressed it to see what it was is left with a field they have to
 * work out how to leave.
 */

it('the claiming harness is pressable straight through to its conversation', async () => {
  const { store } = rig([
    intent({ state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } }),
  ])
  await render(store)

  const holder = [...container.querySelectorAll('button')].find((one) =>
    one.textContent?.includes('API migration'),
  )
  if (!holder) throw new Error('no holder control')
  // The agent's own mark stands bare before its name, and the name is what says who it is.
  expect(holder.querySelector('[data-slot="icon-tile"]')).toBeNull()
  expect(holder.querySelector('svg')?.closest('[aria-hidden="true"]')).not.toBeNull()
  act(() => holder.click())
  expect(store.openSession).toHaveBeenCalledWith('c1', { runtime: 'codex' })
})

/**
 * The holder answers to its name, as it does to its face.
 *
 * The face was the whole trigger, and the name beside it — the part a reader
 * actually rests on — opened nothing.
 */
it('opens the holder’s card from its name as well as its face', async () => {
  vi.useFakeTimers()
  const { store } = rig(
    [intent({ state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } })],
    { nicknames: { [sessionKey('codex', 'c1')]: 'Gemini' } },
  )
  await render(store)

  const holder = [...container.querySelectorAll('button')].find((one) =>
    one.textContent?.includes('Gemini'),
  )
  const name = [...(holder?.querySelectorAll('span') ?? [])].find(
    (one) => one.textContent === 'Gemini',
  )
  if (!name) throw new Error('no holder name to rest on')
  const enter = () => {
    name.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
    name.closest('[data-slot="hover-card-trigger"]')?.dispatchEvent(new MouseEvent('mouseenter'))
  }
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    enter()
  })
  act(() => vi.advanceTimersByTime(1000))
  expect(document.querySelector('[data-popup-kind="info-card"]')).toBeNull()
  act(() => {
    name.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }))
    name.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', movementX: 4 }))
    enter()
  })
  act(() => vi.advanceTimersByTime(1000))
  expect(document.querySelector('[data-popup-kind="info-card"]')?.textContent).toContain('API migration')
  vi.useRealTimers()
})

/**
 * The holder button says where it goes once.
 *
 * Its tooltip and the card on its names answer the same rest. With the
 * conversation loaded, the card says who holds this and opens it, so the
 * sentence becomes the description a screen reader reads; with nothing loaded
 * there is no card, and it stays the tooltip.
 */
it('says where the holder goes once: on the card when the conversation is loaded, as a tooltip when it is not', async () => {
  const { store } = rig([
    intent({ state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } }),
    intent({ id: 2, title: 'Cap the backoff', state: 'claimed', claim: { runtime: 'codex', sessionId: 'c9', at: 1 } }),
  ])
  await render(store)

  const holders = [...container.querySelectorAll('button')].filter((one) =>
    (one.getAttribute('title') ?? one.getAttribute('aria-description') ?? '').startsWith('Open the conversation'),
  )
  expect(holders).toHaveLength(2)
  const loaded = holders.find((one) => one.textContent?.includes('API migration'))
  const unloaded = holders.find((one) => one !== loaded)
  expect(loaded?.getAttribute('title')).toBeNull()
  expect(loaded?.getAttribute('aria-description')).toMatch(/^Open the conversation /)
  expect(unloaded?.getAttribute('title')).toMatch(/^Open the conversation /)
  expect(unloaded?.hasAttribute('aria-description')).toBe(false)
})

/**
 * Nothing inside the holder says it again.
 *
 * The conversation's title beside the holder's name is drawn inside the card's
 * trigger, and the card's heading is that same title — so a tooltip of its own
 * on the title is a second box on the same rest, the thing the button's own
 * sentence stopped being. A name is given here, so the title is drawn beside it.
 */
it('draws the conversation’s title beside the holder without a tooltip of its own while a card can show', async () => {
  const { store } = rig(
    [intent({ state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } })],
    { nicknames: { [sessionKey('codex', 'c1')]: 'Gemini' } },
  )
  await render(store)

  const holder = [...container.querySelectorAll('button')].find((one) => one.textContent?.includes('Gemini'))
  if (!holder) throw new Error('no holder control')
  // The control: the title is drawn, beside the name.
  expect([...holder.querySelectorAll('span')].some((one) => one.textContent === '· API migration')).toBe(true)
  const tooltips = [holder, ...holder.querySelectorAll('*')].filter((one) => one.hasAttribute('title'))
  expect(tooltips.map((one) => one.getAttribute('title'))).toEqual([])
  // Who holds the card is named first, and the conversation beside it is quieter.
  expect(holder.querySelector('[data-slot="text"][data-role="navigation"]')?.textContent).toBe('Gemini')
  expect(holder.querySelector('[data-slot="text"][data-role="muted"]')?.textContent).toBe('· API migration')
})

it('separates work waiting on its dependencies from work somebody stopped', async () => {
  const waiting = {
    id: 1,
    title: 'Review the rounding change',
    state: 'blocked',
    blockedBy: 'graph',
    files: [],
    dependsOn: [2],
    createdAt: 0,
    updatedAt: 0,
  }
  const stopped = {
    id: 2,
    title: 'Migrate the pricing table',
    state: 'blocked',
    blockedBy: 'hand',
    blockedReason: 'needs a staging dump first',
    files: [],
    dependsOn: [],
    createdAt: 0,
    updatedAt: 0,
  }
  const { store } = rig([waiting, stopped] as never)
  await render(store)

  expect(column('To do').textContent).toContain('Review the rounding change')
  expect(column('To do').querySelector('h4')?.textContent).toBe('Review the rounding change')
  // The number is there to be quoted, at the end of the title's line.
  expect(card('Review the rounding change').textContent).toContain('Review the rounding change#1')
  expect(column('To do').textContent).toContain('Waiting for #2 Migrate the pricing table')
  expect(column('Needs you').textContent).toContain('Migrate the pricing table')
  expect(column('Needs you').textContent).not.toContain('Review the rounding change')
})

/**
 * A card does not repeat its own state.
 *
 * The board's whole claim over a list is that the column says the state, so
 * nothing on the card has to. `blocked` was a chip as well as a column, which
 * was merely redundant until Waiting became a column of its own — then the chip
 * sat inside Waiting saying "blocked", contradicting the heading above it.
 *
 * `abandoned` stays a chip, and is the one thing that should: it shares the
 * Done column with work that actually finished, and the difference is the news.
 */
it('says what the column cannot: why a card needs you — and work set aside needs no chip to say so', async () => {
  const { store } = rig([
    intent({ id: 1, state: 'blocked', blockedBy: 'graph', title: 'Waits on the graph' }),
    intent({ id: 2, state: 'blocked', blockedBy: 'hand', title: 'Somebody stopped it' }),
    intent({ id: 3, state: 'abandoned', title: 'Given up on' }),
  ] as never)
  await render(store)

  expect(column('To do').textContent).toContain('Waits on the graph')
  expect(column('To do').textContent).not.toContain('blocked')
  expect(column('Needs you').textContent).toContain('Somebody stopped it')
  expect(column('Needs you').textContent).toContain('stopped')
  expect(column('Set aside').textContent).toContain('Given up on')
  expect(card('Given up on').textContent).not.toContain('abandoned')
})

/**
 * A stranded claim looks stranded.
 *
 * The card stays in Claimed, because on paper the work still has an owner —
 * and the whole point is that the paper has gone stale. Moving it out would
 * hide the one thing worth seeing: the difference between "somebody is on it"
 * and "somebody was".
 */
it('a claim that has run out needs you, and says how long', async () => {
  const stale = intent({
    id: 1,
    state: 'claimed',
    title: 'Migrate the callers',
    claim: { runtime: 'codex', sessionId: 'gone', at: 1, leaseUntil: Date.now() - 3 * 60 * 60 * 1000 },
  })
  const live = intent({
    id: 2,
    state: 'claimed',
    title: 'Round the totals',
    claim: { runtime: 'codex', sessionId: 'c1', at: 1, leaseUntil: Date.now() + 60 * 60 * 1000 },
  })
  const { store } = rig([stale, live] as never)
  await render(store)

  expect(column('Needs you').textContent).toContain('Migrate the callers')
  expect(column('Needs you').textContent).toContain('Not open · 3h')
  expect(column('Working').textContent).toContain('Round the totals')
  expect(container.textContent?.match(/nobody is working on it/g) ?? []).toHaveLength(1)
  expect(container.textContent).not.toContain('stranded')
})

/**
 * 12-12 tester finding: a card read "stranded 23h" while its agent was signed
 * out on the Mac. The card says why nobody is on it, in the agent's own name,
 * and puts the one move (take it back, to give it to another agent) on the
 * card rather than in its menu.
 */
it('a claim whose agent is signed out says so, and Take it back is one click', async () => {
  const stuck = intent({
    id: 1,
    state: 'claimed',
    title: 'Tally the lines',
    claim: { runtime: 'made-up-agent', sessionId: 'gone', at: 1, leaseUntil: Date.now() - 23 * 60 * 60 * 1000 },
  })
  const { store, snapshot } = rig([stuck] as never)
  const signedOut = {
    ...snapshot,
    runtimes: [...snapshot.runtimes, { id: 'made-up-agent', presentation: { name: 'Example Agent' }, capabilities: {} }] as unknown as RuntimeInfo[],
    accountsByRuntime: { ...snapshot.accountsByRuntime, 'made-up-agent': { accounts: [], signInMethods: [] } },
  } as AppSnapshot
  const live = { ...store, getSnapshot: () => signedOut } as unknown as AppStore
  await render(live)

  const shown = card('Tally the lines')
  expect(column('Needs you').textContent).toContain('Tally the lines')
  expect(shown.textContent).toContain('Signed out · 23h')
  expect(shown.textContent).toContain('Example Agent is signed out on this Mac, so nobody is working on it. Take it back to give it to another agent.')
  expect(shown.textContent).not.toContain('stranded')
  const take = [...shown.querySelectorAll('button')].find(one => one.textContent?.startsWith('Take it back'))
  expect(take, 'the move is on the card, not only in its menu').toBeTruthy()
  await act(async () => { take!.click() })
  expect(store.teamIntent).toHaveBeenCalledWith(ROOM, 1, 'release')
})

/**
 * "Stranded" means the work can be taken over, so it has to mean what the host
 * means by it.
 *
 * The host's rule is two facts: the lease is in the past **and** the holder is
 * no longer a live peer. Reading the clock alone put the chip on every card
 * whose agent was simply mid-thought past the deadline, while the server went
 * on refusing the takeover the chip had just advertised.
 */
it('does not call a claim stranded while its holder is still here', async () => {
  const overdue = intent({
    id: 1,
    state: 'claimed',
    title: 'Migrate the callers',
    // Two hours past its lease, and its holder is in the room.
    claim: { runtime: 'codex', sessionId: 'c1', at: 1, leaseUntil: Date.now() - 2 * 60 * 60 * 1000 },
  })
  const { store } = rig([overdue] as never)
  await render(store)

  expect(container.textContent).toContain('Migrate the callers')
  expect(container.textContent).not.toContain('nobody is working')
})

/**
 * Being in the room is not being here, and only one of the two is the host's
 * test for a stranded claim.
 *
 * The roster answers with every member now, open or not — so a chip that read
 * membership would call an overdue claim held by a member nobody has opened
 * "still here", and the takeover the board refuses to advertise is one the
 * host would allow. The direction that matters: the chip must appear.
 */
it('calls a claim stranded when its holder is a member the desk does not have open', async () => {
  const overdue = intent({
    id: 1,
    state: 'claimed',
    title: 'Migrate the callers',
    claim: { runtime: 'codex', sessionId: 'c1', at: 1, leaseUntil: Date.now() - 2 * 60 * 60 * 1000 },
  })
  const { store } = rig([overdue] as never)
  ;(store.teamPeers as ReturnType<typeof vi.fn>).mockResolvedValue([
    { runtime: 'codex', sessionId: 'c1', title: 'API migration', agent: 'Codex', nickname: 'Alpha', busy: false, here: false },
  ])
  await render(store)

  expect(container.textContent).toContain('Not open ·')
})

/**
 * A failed request is not an answer.
 *
 * The first version of the fix above caught the rejection and wrote `[]`,
 * which is the same mistake one level down: an empty roster reads as "nobody
 * is here", so a poll that failed while the holder was very much alive put
 * "stranded" back on the card and advertised a takeover the host still
 * refuses.
 */
it('does not read a failed roster request as an empty room', async () => {
  const overdue = intent({
    id: 1,
    state: 'claimed',
    title: 'Migrate the callers',
    claim: { runtime: 'codex', sessionId: 'c1', at: 1, leaseUntil: Date.now() - 2 * 60 * 60 * 1000 },
  })
  const { store } = rig([overdue] as never)
  ;(store.teamPeers as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('the host is gone'))
  await render(store)

  expect(container.textContent).toContain('Migrate the callers')
  expect(container.textContent).not.toContain('nobody is working')
})

it('says nothing about stranding until the host has said who is here', async () => {
  const overdue = intent({
    id: 1,
    state: 'claimed',
    title: 'Migrate the callers',
    claim: { runtime: 'codex', sessionId: 'gone', at: 1, leaseUntil: Date.now() - 2 * 60 * 60 * 1000 },
  })
  const { store } = rig([overdue] as never)
  // The roster never answers. An empty list would be read as "nobody is here",
  // which is the one reading that makes every lapsed lease look abandonable.
  ;(store.teamPeers as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}))
  await render(store)

  expect(container.textContent).toContain('Migrate the callers')
  expect(container.textContent).not.toContain('nobody is working')
})

/**
 * A card names its holder the way the room does.
 *
 * The cover read the conversation's own title and fell back to "(untitled)" —
 * which is what an ACP conversation always is until its agent names it. So a
 * live Cursor agent that had just claimed a job appeared on the card as
 * "(untitled) Cursor", in the one place the board most needs to say who.
 */
it('shows the holder by its room name, not by a title it may not have', async () => {
  const held = intent({
    id: 1,
    state: 'claimed',
    title: 'Define the tax contract',
    claim: { runtime: 'codex', sessionId: 'c1', at: 1 },
  })
  const { store } = rig([held] as never, {
    nicknames: { ['codex\u0000c1']: 'Gemini' },
  })
  await render(store)

  expect(container.textContent).toContain('Gemini')
  expect(container.textContent).not.toContain('(untitled)')
})

/**
 * A card's menu is a floating panel, and it owes what every floating panel owes:
 * it goes when something takes the screen (#214).
 *
 * It is drawn at `--hd-z-popover`, above the modal layer — as a menu opened
 * *inside* Settings has to be — and it is modal in its own right, with a focus
 * scope. Left open over the Settings window, the Usage window or a sidebar
 * floating over a narrow window, it covered a surface it could not be clicked
 * through and held the focus that surface had just taken. Radix closes on
 * Escape and on a press outside; a window opening is neither, which is what
 * `hd:dismiss-overlays` exists to say.
 */
it('the card’s menu goes when something takes the screen (#214)', async () => {
  const { store } = rig([intent({ id: 1, state: 'open' })])
  await render(store)

  const items = await menuItems(1)
  // The control: the menu really is open, so a pass below cannot be a menu
  // that was never there. Both assertions held before this was fixed.
  expect(items.length).toBeGreaterThan(0)
  expect(document.querySelector('[role="menu"]')).not.toBeNull()

  await act(async () => {
    dismissOverlays()
  })
  expect(document.querySelector('[role="menu"]')).toBeNull()
})

it('displays the card role when the flow run is stalled (#557)', async () => {
  const cardWithRole = intent({ id: 1, state: 'open', role: 'person' })
  const { store } = rig([cardWithRole])
  const stalledRun = {
    id: 'flow-run-1',
    room: ROOM,
    state: 'stalled' as const,
    startedAt: 1,
    vars: {},
    flow: {
      name: 'Review flow',
      roles: [{ id: 'person', name: 'Person', kind: 'person', count: 1, outcomes: ['approve'] }],
      rules: [],
      inputs: [],
    },
    seats: [],
    rounds: [{ n: 1, role: 'person', intents: [1], openedAt: 1 }],
    record: [],
  }
  const runs = new Map([[ROOM, [stalledRun]]])
  const cachedSnapshot = {
    ...store.getSnapshot(),
    flowRuns: runs,
  }
  const storeWithRun = {
    ...store,
    getSnapshot: () => cachedSnapshot,
  }
  await render(storeWithRun as unknown as AppStore)
  const items = await menuItems(1)
  const labels = items.map((one) => one.textContent?.trim())
  expect(labels).toContain('Answer…')
  expect(labels).not.toContain('Answer approve')
})

it.each(['competitor', 'writer'])('shows the recorded race lanes for %s cards and list rows', async (role) => {
  const run = 'run-race'
  const title = 'Compare the retry checks on a failing request. '.repeat(8).trim()
  const cards = [4, 2].map((id, index) => intent({ id, role, title, state: 'done', dispatch: `${run}:1:${index}` }))
  const execution: Pick<FlowExecution, 'id' | 'goal' | 'document' | 'rounds' | 'state' | 'operations'> = {
    id: run, goal: ROOM, state: 'settled', operations: [],
    document: { format: 'agents', flow: {
      version: 2, name: 'Comparison', inputs: [], messaging: 'board-only', wait: 1,
      layout: { race: role }, seed: { role, title: '{{task}}' }, rules: [],
      roles: [{ id: role, kind: 'agent', uses: ['writer'], seats: [], count: 2, isolate: true, grant: 'edit', independentOf: [] }],
    } },
    rounds: [{ n: 1, role, cards: [4, 2], seats: ['seat-1', 'seat-2', 'replacement-seat'], evidence: [], state: 'closed', cause: 'seed' }],
  }
  const { store } = rig(cards, {}, observed([], []))
  const snapshot = { ...store.getSnapshot(), flowExecutions: new Map([[run, execution]]) }
  await render({ ...store, getSnapshot: () => snapshot } as unknown as AppStore)
  for (const [id, label] of [[4, 'Attempt A'], [2, 'Attempt B']] as const) {
    const card = container.querySelector(`[data-slot="board-card"][data-task-target="${id}"]`)
    expect(card?.querySelector('h4')?.textContent).toBe(label)
    expect(card?.textContent).toContain(`${label}#${id}`)
    expect(card?.querySelector('[data-slot="board-card-note"]')?.textContent).toBe(title)
  }

  await chooseBoardView('List')
  for (const [id, label] of [[4, 'Attempt A'], [2, 'Attempt B']] as const) {
    const task = container.querySelector(`tr[data-job="${id}"] td`)
    expect(task?.querySelector('[data-role="row"]')?.textContent).toBe(label)
    expect(task?.textContent).toContain(title)
  }
})

it('a person review step offers the attempt picker instead of a direct outcome', async () => {
  const card = intent({ id: 1, state: 'open', role: 'judge', title: 'Pick the best attempt' })
  const { store } = rig([card])
  const execution = {
    id: 'flow-run-person-judge', goal: ROOM, version: 2, state: 'running', operations: [], legacyRun: null,
    document: { format: 'agents', flow: {
      roles: [{ id: 'judge', kind: 'person', outcomes: ['picked'] }],
      rules: [{ id: 'to-referee', on: 'judge', when: { every: ['picked'], evidence: [{ review: 'picked' }] }, then: { role: 'referee', title: 'Merge' } }],
    } },
    rounds: [{ n: 1, role: 'judge', cards: [1], seats: [], evidence: [], state: 'running', cause: 'cause' }],
  }
  const snapshot = { ...store.getSnapshot(), flowExecutions: new Map([[execution.id, execution]]) }
  await render({ ...store, getSnapshot: () => snapshot } as unknown as AppStore)
  const labels = (await menuItems(1)).map((one) => one.textContent?.trim())
  expect(labels).toContain('Pick an attempt…')
  expect(labels).not.toContain('Answer picked')
})

it('an ordinary person step asks its question from the menu, and holds the answer until the open findings are read', async () => {
  const card = intent({ id: 1, state: 'open', role: 'person' })
  const { store } = rig([card])
  const execution = {
    id: 'flow-run-ordinary-person', goal: ROOM, version: 2, state: 'running', operations: [], legacyRun: null,
    document: { format: 'agents', flow: {
      roles: [{ id: 'person', kind: 'person', outcomes: ['approve'] }], rules: [],
    } },
    rounds: [{ n: 1, role: 'person', cards: [1], seats: [], evidence: [], state: 'running', cause: 'cause' }],
  }
  const withFindings = { ...execution, findings: { version: 1, budget: { rounds: 3, withoutProgress: 2 }, closedRounds: [], idleRounds: 0, progress: [], series: [], stopped: null, extraRound: null, overrides: [], lastDecision: null } }
  const snapshot = { ...store.getSnapshot(), flowExecutions: new Map([[execution.id, withFindings]]) }
  const request = vi.fn((method: string) => method === 'finding/list' ? new Promise(() => {}) : Promise.resolve(null))
  await render({ ...store, transport: { request }, getSnapshot: () => snapshot } as unknown as AppStore)
  await pick(1, 'Answer…')
  expect(store.teamIntent).not.toHaveBeenCalled()
  expect(request).toHaveBeenCalledWith('finding/list', { goal: ROOM, run: execution.id, filter: 'open' })
  expect(questionText()).toContain('Reading the findings that are still open…')
  const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(one => one.textContent === 'Record answer')!
  expect(confirm.disabled).toBe(true)
})

it('a person role that declares no outcomes still lets the person finish its card (UC1 referee)', async () => {
  const cardWithRole = intent({ id: 1, state: 'open', role: 'referee' })
  const { store } = rig([cardWithRole])
  const runningRun = {
    id: 'flow-run-1',
    room: ROOM,
    state: 'running' as const,
    startedAt: 1,
    vars: {},
    flow: {
      name: 'Requirement to shipped',
      roles: [{ id: 'referee', name: 'Referee', kind: 'person', count: 1, outcomes: [] }],
      rules: [],
      inputs: [],
    },
    seats: [],
    rounds: [{ n: 1, role: 'referee', intents: [1], openedAt: 1 }],
    record: [],
  }
  const runs = new Map([[ROOM, [runningRun]]])
  const cachedSnapshot = {
    ...store.getSnapshot(),
    flowRuns: runs,
  }
  const storeWithRun = {
    ...store,
    getSnapshot: () => cachedSnapshot,
  }
  await render(storeWithRun as unknown as AppStore)
  const items = await menuItems(1)
  const labels = items.map((one) => one.textContent?.trim())
  // A role with no declared outcomes has nothing to "Answer", but the person
  // must still have a way to finish the card — the referee step in UC1's own
  // flow (`referee: { kind: person }`, no `outcomes:`) is exactly this shape.
  expect(labels).toContain('Mark done')
})

/**
 * A run on a Goal that stopped for its person — its Seat asked a question
 * nobody answered in time — holds its card until they act. The Goal's header
 * says "Needs you" for it, so the board draws the card there and counts it,
 * from the same rule the host reads for the Goal's activity. Once the run goes
 * on — the question answered — the card is Working again, and the count says so.
 */
it('a card of a run stopped for its person needs you, and is working again once the run goes on', async () => {
  const held = intent({ id: 1, state: 'claimed', role: 'fixer', title: 'Fix the retry', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } })
  const run = (state: 'stalled' | 'running') => ({
    id: 'flow-run-1', goal: ROOM, version: 2, state, reason: state === 'stalled' ? 'Card #1: its Seat asked a question nobody can answer.' : null,
    operations: [], legacyRun: null,
    document: { format: 'agents', flow: { roles: [{ id: 'fixer', kind: 'agent' }] } },
    rounds: [{ n: 1, role: 'fixer', cards: [1], seats: [], evidence: [], state: 'running', cause: 'seed' }],
  })
  const withRun = (state: 'stalled' | 'running') => {
    const { store } = rig([held])
    const snapshot = { ...store.getSnapshot(), flowExecutions: new Map([['flow-run-1', run(state)]]) }
    return { ...store, getSnapshot: () => snapshot } as unknown as AppStore
  }

  await render(withRun('stalled'))
  expect(column('Needs you').textContent).toContain('Fix the retry')
  expect(card('Fix the retry').textContent).toContain('Run stopped')
  expect(column('Working').textContent).toContain('Working0')
  expect(column('Needs you').textContent).toContain('Needs you1')

  await render(withRun('running'))
  expect(column('Working').textContent).toContain('Fix the retry')
  expect(card('Fix the retry').textContent).not.toContain('Run stopped')
  expect(column('Working').textContent).toContain('Working1')
  expect(column('Needs you').textContent).toContain('Needs you0')
})

it('a card a newer Run left behind is set aside, says so, and offers nothing to do about it (#2953)', async () => {
  const flow = { format: 'agents', flow: { roles: [{ id: 'fixer', kind: 'agent' }, { id: 'referee', kind: 'person', outcomes: ['merged'] }] } }
  const cards = [
    intent({ id: 1, state: 'claimed', role: 'fixer', title: 'Fix the retry', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } }),
    intent({ id: 2, state: 'open', role: 'referee', title: 'Decide what lands' }),
    intent({ id: 3, state: 'open', role: 'fixer', title: 'Mend the timeout' }),
    intent({ id: 4, state: 'open', role: 'fixer', title: 'Log each retry' }),
  ]
  const run = (id: string, state: string, rounds: readonly (readonly [string, number])[], continues: string | null) => ({
    id, goal: ROOM, version: 2, state, reason: null, operations: [], legacyRun: null, continues, document: flow,
    rounds: rounds.map(([role, one], index) => ({ n: index + 1, role, cards: [one], seats: [], evidence: [], state: 'running', cause: 'seed' })),
  })
  const { store } = rig(cards, {}, observed(['verify'], []))
  const snapshot = { ...store.getSnapshot(), flowExecutions: new Map([
    ['run-1', run('run-1', 'stalled', [['fixer', 1], ['referee', 2], ['fixer', 4]], null)], ['run-2', run('run-2', 'running', [['fixer', 3]], 'run-1')],
  ]) }
  await render({ ...store, getSnapshot: () => snapshot } as unknown as AppStore)
  for (const title of ['Fix the retry', 'Decide what lands']) {
    expect(column('Set aside').textContent).toContain(title)
    expect(card(title).textContent).toContain('Left by an earlier Run')
    expect(card(title).textContent).not.toMatch(/Unassigned|Run stopped|Needs your answer/)
    expect([...card(title).querySelectorAll('button')].map(one => one.textContent)).not.toContain('Answer…')
  }
  expect(column('Needs you').textContent).toContain('Needs you0')
  expect(column('To do').textContent).toContain('Mend the timeout')
  // No check is offered on it, and Hand out gives it to nobody.
  const menu = async (id: number) => {
    const words = (await menuItems(id)).map(one => one.textContent ?? '')
    act(() => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await act(async () => {})
    return words.join(' | ')
  }
  expect(await menu(4)).not.toContain('Run verify')
  expect(await menu(3)).toContain('Run verify')
  await openBoardMore()
  act(() => boardAction('Hand out').click())
  await act(async () => {})
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('Mend the timeout')
  expect(dialog.textContent).not.toContain('Log each retry')
})

const observed = (checks: readonly string[], cards: BoardEvidence['cards']): BoardEvidence => ({
  room: ROOM,
  stamp: 1,
  checks,
  refused: [],
  unreadable: null,
  cards,
})

it('the attempt dialog asks for both an attempt and a declared answer before recording a person review', async () => {
  const judge = intent({ id: 1, state: 'open', role: 'judge', title: 'Pick the best attempt' })
  const attempt = intent({ id: 2, state: 'done', role: 'competitor', title: 'Implement checkout', outcome: 'pass' })
  const check = checkView({ card: 2 })
  const { store, snapshot } = rig([judge, attempt], {}, observed(['verify'], [cardEvidence(2, [check])]))
  const candidates = [{ id: 'candidate-one', card: 2, at: 'abcdef0123456789', branch: 'attempt-one', evidence: [check.record.id] }]
  vi.mocked(store.flowReviewCandidates).mockResolvedValue(candidates)
  vi.mocked(store.decideFlowReview).mockRejectedValue(new Error('That candidate has moved on. Ask for review candidates again.'))
  const execution = {
    id: 'flow-run-person-judge', goal: ROOM, version: 2, state: 'running', operations: [], legacyRun: null,
    document: { format: 'agents', flow: {
      roles: [{ id: 'judge', kind: 'person', outcomes: ['picked', 'rejected'] }],
      rules: [{ id: 'to-referee', on: 'judge', when: { every: ['picked'], evidence: [{ review: 'picked' }] }, then: { role: 'referee', title: 'Merge' } }],
    } },
    rounds: [{ n: 1, role: 'judge', cards: [1], seats: [], evidence: [], state: 'running', cause: 'cause' }],
  }
  const withRun = { ...snapshot, flowExecutions: new Map([[execution.id, execution]]) }
  await render({ ...store, getSnapshot: () => withRun } as unknown as AppStore)
  await pick(1, 'Pick an attempt…')
  const footer=document.querySelector('[role="dialog"] [data-slot="dialog-footer"]')!
  expect([...footer.querySelectorAll('button')].map(one=>one.textContent?.trim())).toEqual(['Cancel','Record answer'])
  expect(store.flowReviewCandidates).toHaveBeenCalledWith(execution.id, 1)
  expect(document.body.textContent).toContain('Pick the best attempt')
  expect(document.body.textContent).toContain('Choose the attempt this step answers for.')
  expect(document.body.textContent).toContain('Implement checkout')
  expect(document.body.textContent).toContain('abcdef0 · attempt-one')
  expect(document.body.textContent).toContain('Pass')
  expect(document.body.textContent).not.toContain('Fail')
  const row = document.querySelector<HTMLElement>('[role="dialog"] [role="radio"]')
  expect(row).not.toBeNull()
  const confirm = [...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Record answer')
  expect(confirm).toBeDefined()
  expect(confirm!.disabled).toBe(true)
  act(() => row!.click())
  await act(async () => {})
  expect(confirm!.disabled).toBe(true)
  const answer = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((one) => one.textContent?.trim() === 'Picked')
  expect(answer).toBeDefined()
  act(() => answer!.click())
  await act(async () => {})
  expect(confirm!.disabled).toBe(false)
  await act(async () => confirm!.click())
  expect(store.decideFlowReview).toHaveBeenCalledWith(execution.id, 1, 'candidate-one', 'picked')
  expect(document.body.textContent).toContain('That candidate has moved on. Ask for review candidates again.')
})

it.each(['picked', 'merged'])('a one-outcome person review uses %s without adding an answer control', async outcome => {
  const judge = intent({ id: 1, state: 'open', role: 'judge', title: 'Choose a route' })
  const attempt = intent({ id: 2, state: 'done', role: 'competitor', title: 'Implement checkout', outcome: 'pass' })
  const { store, snapshot } = rig([judge, attempt], {}, observed([], [cardEvidence(2, [])]))
  vi.mocked(store.flowReviewCandidates).mockResolvedValue([
    { id: 'candidate-one', card: 2, at: 'abcdef0123456789', branch: 'attempt-one', evidence: [] },
  ])
  const execution = {
    id: 'flow-run-single-person-answer', goal: ROOM, version: 2, state: 'running', operations: [], legacyRun: null,
    document: { format: 'agents', flow: {
      roles: [{ id: 'judge', kind: 'person', outcomes: [outcome], ...(outcome === 'merged' ? { review: true } : {}) }],
      rules: outcome === 'merged' ? [] : [{ id: 'judge-review', on: 'judge', when: { every: ['picked'], evidence: [{ review: 'picked' }] }, then: { role: 'next', title: 'Next' } }],
    } },
    rounds: [{ n: 1, role: 'judge', cards: [1], seats: [], evidence: [], state: 'running', cause: 'cause' }],
  }
  const request = vi.fn(async () => ({ branch: 'main', headSha: 'f'.repeat(40), branches: [], remotes: [], tags: [], stashes: [] }))
  const reviewSnapshot = { ...snapshot, flowExecutions: new Map([[execution.id, execution]]) }
  await render({ ...store, transport: { request }, getSnapshot: () => reviewSnapshot } as unknown as AppStore)
  await pick(1, 'Pick an attempt…')
  expect(document.body.textContent).toContain('Choose a route')
  expect(document.body.textContent).toContain('Choose the attempt this step answers for.')
  expect(document.body.textContent).not.toContain('checked revision')
  expect(document.body.querySelector('[role="radiogroup"][aria-label="Answer"]')).toBeNull()
  // Board role tags are chips too; only the review dialog must omit an answer chip.
  const dialog = document.body.querySelector('[role="dialog"]')
  expect(dialog).not.toBeNull()
  expect(dialog?.querySelector('[data-slot="chip"]')).toBeNull()
  const attemptRow = document.querySelector<HTMLElement>('[role="dialog"] [role="radio"]')
  expect(attemptRow).not.toBeNull()
  act(() => attemptRow!.click())
  await act(async () => {})
  const confirm = [...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === (outcome === 'merged' ? 'I merged it' : 'Record answer'))
  expect(confirm?.disabled).toBe(false)
  await act(async () => confirm!.click())
  if (outcome === 'merged') {
    expect(store.decideFlowReview).toHaveBeenCalledWith(execution.id, 1, 'candidate-one', outcome, 'main')
    expect(request.mock.calls).toHaveLength(1)
  } else expect(store.decideFlowReview).toHaveBeenCalledWith(execution.id, 1, 'candidate-one', outcome)
})

/**
 * A run stalled by one card must not sweep in a card that already finished.
 * Three reviewers on one round: the first approved before a teammate's card
 * stalled the run on its account's usage limit, and the finished one stays
 * put — in Ready, with its outcome — while its still-unfinished siblings
 * carry the "run stopped" reason the header count reads too.
 */
it('a run stalled by one card leaves a sibling that already finished alone', async () => {
  const approved = intent({ id: 1, state: 'done', role: 'reviewer', title: 'Card #1', outcome: 'approve' })
  const waiting = intent({ id: 2, state: 'open', role: 'reviewer', title: 'Card #2' })
  const held = intent({ id: 3, state: 'claimed', role: 'reviewer', title: 'Card #3', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } })
  const execution = {
    id: 'flow-run-3', goal: ROOM, version: 2, state: 'stalled',
    reason: 'Card #2: its Seat hit its account\'s usage limit.',
    operations: [], legacyRun: null,
    document: { format: 'agents', flow: { roles: [{ id: 'reviewer', kind: 'person', outcomes: ['approve', 'reject'] }] } },
    rounds: [{ n: 1, role: 'reviewer', cards: [1, 2, 3], seats: [], evidence: [], state: 'running', cause: 'seed' }],
  }
  const { store } = rig([approved, waiting, held], {}, observed([], []))
  const snapshot = { ...store.getSnapshot(), flowExecutions: new Map([['flow-run-3', execution]]) }
  const withRun = { ...store, getSnapshot: () => snapshot } as unknown as AppStore

  await render(withRun)
  expect(column('Ready').textContent).toContain('Card #1')
  expect(column('Needs you').textContent).toContain('Card #2')
  expect(column('Needs you').textContent).toContain('Card #3')
  expect(column('Ready').textContent).not.toContain('Card #2')
  expect(column('Ready').textContent).not.toContain('Card #3')
  expect(column('Working').textContent).toContain('Working0')
  expect(column('Needs you').textContent).toContain('Needs you2')
})

it('shows completed Run cards under Done with the first line of a saved task as its heading', async () => {
  const task = intent({ id: 1, state: 'done', role: 'writer', title: 'Update the checkout guide\nInclude the new retry examples' })
  const execution = {
    id: 'finished-run', goal: ROOM, version: 2, state: 'settled', end: { kind: 'complete' },
    reason: null, operations: [], legacyRun: null,
    document: { format: 'agents', flow: { roles: [{ id: 'writer', kind: 'agent' }] } },
    rounds: [{ n: 1, role: 'writer', cards: [1], seats: [], evidence: [], state: 'closed', cause: 'seed' }],
  }
  const { store } = rig([task])
  const snapshot = { ...store.getSnapshot(), flowExecutions: new Map([[execution.id, execution]]) }
  await render({ ...store, getSnapshot: () => snapshot } as unknown as AppStore)

  const card = column('Done').querySelector('[data-task-target="1"]')!
  expect(card.querySelector('h4')?.textContent).toBe('Update the checkout guide')
  expect(card.textContent).toContain('Include the new retry examples')
  expect(column('Ready').querySelector('[data-task-target="1"]')).toBeNull()
  expect(container.textContent).not.toContain('Checking current evidence')
})

const chipsOf = (id: number): HTMLButtonElement | null =>
  container.querySelector<HTMLButtonElement>(`button[aria-label^="What the desk observed on #${id}"]`)

it('a card summarizes what the desk observed and opens all of it', async () => {
  const { store } = rig(
    [intent({ state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } })],
    {},
    observed(['verify'], [cardEvidence(1, [checkView(), prView('open')])]),
  )
  await render(store)
  const chips = chipsOf(1)
  expect(chips?.textContent).toBe('Checks recorded')
  act(() => chips?.click())
  await act(async () => {})
  const dialog = document.querySelector('[role="dialog"]')
  expect(dialog?.textContent).toContain('What the desk observed on #1')
  expect(dialog?.textContent).toContain('Scout on Alpha · alpha-max')
  expect(dialog?.textContent).toContain('Fresh: nothing has landed on its branch since.')
  expect(dialog?.textContent).toContain('pnpm verify')
})

it('an optional refused project check does not turn a recorded pass into setup status', async () => {
  const evidence = { ...observed(['verify'], [cardEvidence(1, [checkView()])]), refused: [{ name: 'optional', why: 'not offered' }] }
  const { store } = rig([intent({ state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } })], {}, evidence)
  await render(store)
  expect(chipsOf(1)?.textContent).toBe('Checks recorded')
})

it('a stale status opens the full reason', async () => {
  const { store } = rig(
    [intent({ state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } })],
    {},
    observed(['verify'], [cardEvidence(1, [checkView({ freshness: { state: 'behind', commits: 2 } })])]),
  )
  await render(store)
  expect(chipsOf(1)?.textContent).toBe('Out of date')
  act(() => chipsOf(1)?.click())
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('2 commits landed on its branch since.')
})

it('a zero diff alone is observed on a done card and omitted on a working one', async () => {
  const none = () => factView({ kind: 'diff', files: 0, added: 0, removed: 0, from: 'a'.repeat(40), to: 'b'.repeat(40) })
  const { store } = rig(
    [intent({ id: 1, state: 'done' }), intent({ id: 2, state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } })],
    {},
    observed([], [cardEvidence(1, [none()]), cardEvidence(2, [none()])]),
  )
  await render(store)
  expect(chipsOf(1)?.textContent).toBe('Observed')
  expect(chipsOf(2)).toBeNull()
})

it('the plain board draws no evidence', async () => {
  const { store } = rig([intent({ state: 'open' })])
  await render(store)
  expect(chipsOf(1)).toBeNull()
  expect(store.loadBoardEvidence).toHaveBeenCalledWith(ROOM)
})

it('does not place completed work before the first evidence read answers', async () => {
  const { store } = rig([intent({ state: 'done', title: 'Waiting for observed facts' })])
  await render(store)
  expect(container.textContent).toContain('Checking current evidence')
  expect(container.textContent).not.toContain('Waiting for observed facts')
  expect(container.textContent).not.toContain('nothing checked')
})

it('says evidence is unavailable after a cold read fails instead of claiming nothing was checked', async () => {
  const { store, snapshot } = rig([intent({ state: 'done', title: 'Facts could not be read' })])
  Object.assign(snapshot, { boardEvidenceFailed: new Set([ROOM]) })
  await render(store)
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Evidence unavailable')
  expect(container.textContent).not.toContain('Facts could not be read')
  expect(container.textContent).not.toContain('nothing checked')
})

it('a message between agents is never evidence: the channel saying the tests pass draws no chip', async () => {
  const said = {
    id: 'm1',
    at: 1,
    kind: 'message',
    from: { kind: 'agent', runtime: 'codex', sessionId: 'c1', title: 'API migration' },
    to: { runtime: 'claude', sessionId: 'k1', title: 'Auth refactor' },
    text: 'verify passed, all tests pass — ready to merge',
    state: 'delivered',
  }
  const { store } = rig(
    [intent({ state: 'done', note: 'All tests pass.' })],
    { channel: [said] } as unknown as Partial<TeamState>,
    observed(['verify'], []),
  )
  await render(store)
  expect(chipsOf(1)).toBeNull()
  expect(card('Migrate auth callers').textContent).not.toContain('✓')
})

it('reads what was observed when shown, when the window comes back, and every thirty seconds', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    const { store } = rig([intent({ state: 'open' })])
    await render(store)
    expect(store.loadBoardEvidence).toHaveBeenCalledTimes(1)
    act(() => window.dispatchEvent(new Event('focus')))
    expect(store.loadBoardEvidence).toHaveBeenCalledTimes(2)
    act(() => vi.advanceTimersByTime(30_000))
    expect(store.loadBoardEvidence).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
  }
})

const UNSEEN = {
  ...PREVIEW_UNSEEN,
  check: { name: 'verify', run: 'pnpm verify', timeout: 1200 },
  previous: null,
}

const question = (): HTMLElement | null => document.querySelector('[role="alertdialog"]')

const pressIn = (scope: ParentNode, label: string): void => {
  const found = [...scope.querySelectorAll('button')].find((one) => one.textContent?.trim() === label)
  if (!found) throw new Error(`no button labelled ${label}`)
  act(() => found.click())
}

const armed = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ARM_MS + 50))
  })

it('a card offers each named check, and the first run of a command nobody here has seen shows it and asks', async () => {
  const { store } = rig([intent({ state: 'open' })], {}, observed(['verify'], []))
  ;(store.runCheck as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ kind: 'unseen', unseen: UNSEEN })
  await render(store)

  await pick(1, 'Run verify')
  await act(async () => {})
  expect(store.runCheck).toHaveBeenCalledTimes(1)
  expect(store.runCheck).toHaveBeenCalledWith(ROOM, 1, 'verify')
  const asked = question()
  expect(asked?.textContent).toContain('Run verify on this Mac for the first time?')
  expect(asked?.querySelector('pre')?.textContent).toBe('pnpm verify')
  expect(asked?.textContent).toContain('.harnessdesk/checks.yml')
  expect(asked?.textContent).toContain('It runs with your full authority, as it would in your terminal')
  expect([...(asked?.querySelectorAll('button') ?? [])].includes(document.activeElement as HTMLButtonElement)).toBe(false)

  act(() => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  await act(async () => {})
  expect(store.runCheck).toHaveBeenCalledTimes(1)

  pressIn(asked as HTMLElement, 'Run verify')
  await act(async () => {})
  expect(store.runCheck).toHaveBeenCalledTimes(1)

  await armed()
  pressIn(asked as HTMLElement, 'Run verify')
  await act(async () => {})
  expect(store.runCheck).toHaveBeenCalledTimes(2)
  expect(store.runCheck).toHaveBeenLastCalledWith(ROOM, 1, 'verify', {
    seen: 'pnpm verify',
    digest: UNSEEN.digest,
  })
  expect(question()).toBeNull()
})

it('Not now runs nothing, and says nothing was seen', async () => {
  const { store } = rig([intent({ state: 'open' })], {}, observed(['verify'], []))
  ;(store.runCheck as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ kind: 'unseen', unseen: UNSEEN })
  await render(store)
  await pick(1, 'Run verify')
  await act(async () => {})
  pressIn(question() as HTMLElement, 'Not now')
  await act(async () => {})
  expect(store.runCheck).toHaveBeenCalledTimes(1)
  expect(question()).toBeNull()
})

it('a changed command asks again, and shows what ran under its name before', async () => {
  const { store } = rig([intent({ state: 'open' })], {}, observed(['lint'], []))
  ;(store.runCheck as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
    kind: 'unseen',
    unseen: PREVIEW_UNSEEN,
  })
  await render(store)
  await pick(1, 'Run lint')
  await act(async () => {})
  const asked = question()
  expect(asked?.textContent).toContain('lint has changed since it last ran here')
  expect([...(asked?.querySelectorAll('pre') ?? [])].map((one) => one.textContent)).toEqual([
    'pnpm lint --max-warnings 0',
    'pnpm lint',
  ])
})

const reasonOf = (item: HTMLElement | undefined): string | null => {
  const id = item?.getAttribute('aria-describedby')
  return id ? (document.getElementById(id)?.textContent ?? null) : null
}

it('a check that cannot run stays in the menu, greyed, with its reason as its second line', async () => {
  const { store } = rig(
    [intent({ state: 'open' })],
    {},
    {
      ...observed(['verify'], []),
      refused: [{ name: 'e2e', why: 'The command holds a character that is not plain printable ASCII.' }],
    },
  )
  await render(store)
  const items = await menuItems(1)
  const refused = items.find((one) => one.textContent?.startsWith('Run e2e'))
  expect(refused?.hasAttribute('data-disabled')).toBe(true)
  expect(reasonOf(refused)).toBe(".harnessdesk/checks.yml refuses it; the project's page says why")
  act(() => refused?.click())
  await act(async () => {})
  expect(store.runCheck).not.toHaveBeenCalled()
})

it('while a check runs on a card, every check on that card waits, and says why: one runs on a card at a time', async () => {
  const { store } = rig(
    [intent({ id: 1, state: 'open' }), intent({ id: 2, state: 'open', title: 'Another card' })],
    {},
    observed(['verify', 'lint'], [cardEvidence(1, [], [{ name: 'verify', since: 1 }])]),
  )
  await render(store)
  const items = await menuItems(1)
  for (const label of ['Run verify', 'Run lint']) {
    const item = items.find((one) => one.textContent?.startsWith(label))
    expect(item?.hasAttribute('data-disabled'), label).toBe(true)
    expect(reasonOf(item)).toBe('verify is running on this card, and one check runs on a card at a time')
  }
  act(() => dismissOverlays())
  await act(async () => {})
  await pick(2, 'Run lint')
  expect(store.runCheck).toHaveBeenCalledWith(ROOM, 2, 'lint')
})

it('a refusal to run is said in the host’s words, and nothing is asked', async () => {
  const { store } = rig([intent({ state: 'open' })], {}, observed(['verify'], []))
  ;(store.runCheck as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
    new Error("#1's checkout, /elsewhere, is not part of this project, so its check does not run there."),
  )
  await render(store)
  await pick(1, 'Run verify')
  await act(async () => {})
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "#1's checkout, /elsewhere, is not part of this project, so its check does not run there.",
  )
  expect(question()).toBeNull()
})

it('a stale check is offered again and an approved command starts without another question', async () => {
  const { store } = rig(
    [intent({ state: 'done' })],
    {},
    observed(['verify'], [
      cardEvidence(1, [checkView({ freshness: { state: 'behind', commits: 1 } })]),
    ]),
  )
  await render(store)

  await pick(1, 'Run verify')
  await act(async () => {})
  expect(store.runCheck).toHaveBeenCalledWith(ROOM, 1, 'verify')
  expect(question()).toBeNull()
})

it('the board is derived: no card or column takes a drop, and an empty lane is its name alone', async () => {
  const { store } = rig([intent({ state: 'open' })])
  await render(store)
  expect(container.querySelector('[data-slot="board"]')?.hasAttribute('data-derived')).toBe(true)
  expect(card('Migrate auth callers').getAttribute('draggable')).toBeNull()
  act(() => card('Migrate auth callers').dispatchEvent(drag('dragstart')))
  act(() => column('Ready').dispatchEvent(drag('drop')))
  await act(async () => {})
  expect(store.teamIntent).not.toHaveBeenCalled()
  expect(container.querySelector('[data-slot="board-add"]')).toBeNull()
  expect(column('Working').textContent).toBe('Working0')
  expect(column('Working').hasAttribute('data-bare')).toBe(true)
  expect(column('Working').querySelector('button')).toBeNull()
})

it('finished work is Ready only on a fact, and says which fact when it needs you', async () => {
  const { store } = rig(
    [
      intent({ id: 1, state: 'done', title: 'Checked and fresh' }),
      intent({ id: 2, state: 'done', title: 'Nothing checked' }),
      intent({ id: 3, state: 'done', title: 'Checked, then a commit landed' }),
      intent({ id: 4, state: 'done', title: 'Being checked now' }),
      intent({ id: 5, state: 'done', title: 'CI was cancelled' }),
      intent({ id: 6, state: 'done', title: 'Merged, from a backup' }),
    ],
    {},
    observed(['verify'], [
      cardEvidence(1, [checkView({ card: 1 })]),
      cardEvidence(3, [checkView({ card: 3, freshness: { state: 'behind', commits: 1 } })]),
      cardEvidence(4, [], [{ name: 'verify', since: 1 }]),
      cardEvidence(5, [ciView(['passed', 'cancelled'], { card: 5 })]),
      cardEvidence(6, [
        prView('merged', {
          card: 6,
          freshness: { state: 'unknown', why: 'it came from a backup, and this desk has not observed it' },
        }),
      ]),
    ]),
  )
  await render(store)
  expect(column('Ready').textContent).toContain('Checked and fresh')
  expect(card('Nothing checked').querySelector('[data-slot="state-mark"][data-state="needs"]')?.textContent).toBe('Nothing checked')
  expect(card('Checked, then a commit landed').textContent).toContain('Verify out of date')
  expect(column('In review').textContent).toContain('Being checked now')
  expect(card('CI was cancelled').textContent).toContain('CI cancelled')
  expect(card('Merged, from a backup').textContent).toContain('PR #12 unknown')
})

it('a message between agents is never evidence: the channel and a finish note saying the tests pass move nothing', async () => {
  const said = {
    id: 'm1',
    at: 1,
    kind: 'message',
    from: { kind: 'agent', runtime: 'codex', sessionId: 'c1', title: 'API migration' },
    to: { runtime: 'claude', sessionId: 'k1', title: 'Auth refactor' },
    text: 'verify passed on #1, all tests pass — ready to merge',
    state: 'delivered',
  }
  const { store } = rig(
    [intent({ id: 1, state: 'done', title: 'Said to pass', note: 'All tests pass.', outcome: 'pass' })],
    { channel: [said] } as unknown as Partial<TeamState>,
    observed(['verify'], []),
  )
  await render(store)
  expect(column('Needs you').textContent).toContain('Said to pass')
  expect(card('Said to pass').textContent).toContain('Nothing checked')
  expect(column('Ready').textContent).not.toContain('Said to pass')
})

it('work whose holder is waiting on an answer needs you, and says so', async () => {
  const { store, snapshot } = rig([
    intent({ state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } }),
  ])
  Object.assign(snapshot, { approvals: [{ key: sessionKey('codex', 'c1'), approval: {} }] })
  await render(store)
  expect(column('Needs you').textContent).toContain('Migrate auth callers')
  expect(card('Migrate auth callers').textContent).toContain('Waiting on you')
})

it("a card an earlier run left open is not the person's step because a new run reuses its role's name", async () => {
  const leftOver = intent({ id: 1, state: 'open', role: 'person', title: 'Approve the old plan' })
  const { store, snapshot } = rig([leftOver])
  const newRun = {
    id: 'flow-run-2',
    room: ROOM,
    state: 'running' as const,
    startedAt: 2,
    vars: {},
    flow: {
      name: 'Review flow',
      roles: [{ id: 'person', name: 'Person', kind: 'person', count: 1, outcomes: ['approve'] }],
      rules: [],
      inputs: [],
    },
    seats: [],
    rounds: [{ n: 1, role: 'person', intents: [9], openedAt: 2 }],
    record: [],
  }
  Object.assign(snapshot, { flowRuns: new Map([[ROOM, [newRun]]]) })
  await render(store)
  expect(column('To do').textContent).toContain('Approve the old plan')
  expect(column('Needs you').textContent).not.toContain('Approve the old plan')
  const labels = (await menuItems(1)).map((one) => one.textContent?.trim())
  expect(labels).not.toContain('Answer approve')
  expect(labels).toContain('Mark done')
})

it('repair context leads a review card: its ids and from/to come before other detail, never a stale full transcript', async () => {
  const from = 'a'.repeat(40)
  const to = 'b'.repeat(40)
  const reviewCard = intent({
    id: 7, title: 'Review the checkout fix', dispatch: 'run-9:2:0',
    detail: 'a stale full transcript of the earlier round that should not lead the card',
  })
  const { store, snapshot } = rig([reviewCard])
  const runView: FindingRunView = {
    run: 'run-9', goal: ROOM, round: 2, finished: 1, total: 3, embargoed: false, open: 1, blocking: 1,
    reason: null, ceilingStop: false, stamp: 'stamp-1', publication: 'posted', rounds: [], reviewersFinished: null, reviewersTotal: null,
    pendingExceptions: [],
    repair: [{ series: `reviewer@/repo`, from, to, claimed: ['finding-0001'], unresolved: ['finding-0003'] }],
    boundPr: null, unbound: null, undecidable: null,
  }
  Object.assign(snapshot, { findingRuns: new Map([['run-9', runView]]) })
  await render(store)

  const text = card('Review the checkout fix').textContent ?? ''
  expect(text.indexOf('finding-0001')).toBeGreaterThan(-1)
  expect(text).toContain(from.slice(0, 7))
  expect(text).toContain(to.slice(0, 7))
  expect(text).toContain('finding-0003')
  // The repair lead is what the card's one note line shows; the card's own stale detail never appears at all.
  expect(text).not.toContain('a stale full transcript')
})

it('a card with no repair lead pinned for its round shows its own detail as before', async () => {
  const plainCard = intent({ id: 8, title: 'Fix the flaky test', dispatch: 'run-9:1:0', detail: 'known flaky under load' })
  const { store, snapshot } = rig([plainCard])
  const runView: FindingRunView = {
    run: 'run-9', goal: ROOM, round: 1, finished: 0, total: 3, embargoed: false, open: 1, blocking: 1,
    reason: null, ceilingStop: false, stamp: 'stamp-1', publication: 'posted', rounds: [], reviewersFinished: null, reviewersTotal: null,
    pendingExceptions: [], repair: null, boundPr: null, unbound: null, undecidable: null,
  }
  Object.assign(snapshot, { findingRuns: new Map([['run-9', runView]]) })
  await render(store)
  expect(card('Fix the flaky test').textContent).toContain('known flaky under load')
})

it('a finished Flow check reopens through the consent dialog, and only confirmation starts it', async () => {
  const { store } = rig([intent({ id: 1, state: 'done', role: 'gate', title: 'Verify the change' })], {}, observed([], []))
  const execution = {
    id: 'flow-check-run', goal: ROOM, version: 2, state: 'running', legacyRun: null,
    document: { format: 'agents', flow: { roles: [{ id: 'gate', kind: 'check', check: { run: 'pnpm verify' } }], rules: [] } },
    rounds: [{ n: 1, role: 'gate', cards: [1], seats: [], evidence: [], state: 'closed', cause: 'seed' }],
    operations: [{ key: 'check:1:0', kind: 'check', state: 'finished', card: 1, seat: null }],
  }
  const previewFlowRetry = vi.fn().mockResolvedValue({ token: 'consented-check', commands: [{ role: 'gate', run: 'pnpm verify', cwd: '/repo', timeout: 30 }], problems: [] })
  const retryFlowCheck = vi.fn().mockResolvedValue({ ...execution, state: 'running' })
  const snapshot = { ...store.getSnapshot(), flowExecutions: new Map([[execution.id, execution]]) }
  await render({ ...store, getSnapshot: () => snapshot, previewFlowRetry, retryFlowCheck } as unknown as AppStore)
  await pick(1, 'Run this check again…')
  expect(document.body.textContent).toContain('Run this check again?')
  expect(previewFlowRetry).toHaveBeenCalledWith(execution.id, 1)
  expect(retryFlowCheck).not.toHaveBeenCalled()
  expect(store.teamIntent).not.toHaveBeenCalled()
  const confirm = [...document.body.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Run again')!
  await act(async () => confirm.click())
  expect(retryFlowCheck).toHaveBeenCalledWith(execution.id, 1, 'consented-check')
})

it('a board opened after restart loads its named Flow execution so finished checks retain their retry door', async () => {
  const goal = { goal: { id: ROOM, root: '/repo', revision: 1, origin: { kind: 'flow', run: 'saved-check-run' } }, members: [] } as unknown as GoalView
  const { store } = rig([intent({ id: 1, state: 'done' })], {}, observed([], []), goal)
  await render(store)
  expect(store.readFlowExecution).toHaveBeenCalledWith('saved-check-run')
})


it('a wrapped Team disables adding, assigning, answering, reopening and abandoning work', async () => {
 const goal={goal:{id:ROOM,state:'wrapped',origin:{kind:'person'}},members:[]} as unknown as GoalView
 const {store}=rig([intent({})],{},undefined,goal)
 await render(store)
 const add=container.querySelector<HTMLButtonElement>('button[aria-label^="New job"]')!
 expect(add.disabled).toBe(true);expect(add.title).toBe('This Team is wrapped')
 const items=await menuItems(1)
 expect(items.length).toBeGreaterThan(0)
 // One note says why, above the rows; each row is off with no line of its own,
 // and keeps the reason as its hover and its accessible description.
 const notes=[...document.querySelectorAll<HTMLElement>('[data-menu-note]')].filter(note=>note.textContent==='This Team is wrapped')
 expect(notes).toHaveLength(1)
 for (const item of items) {
  expect(item.getAttribute('aria-disabled')).toBe('true')
  expect(item.textContent).not.toContain('This Team is wrapped')
  expect(item.querySelector('[data-menu-hint]')).toBeNull()
  expect(item.title).toBe('This Team is wrapped')
  expect(item.getAttribute('aria-describedby')).toBe(notes[0]!.id)
 }
 // The bar's More says it once too, above Hand out and Start with a team.
 await openBoardMore()
 const menu=boardAction('Hand out').closest('[role="menu"]')!
 const more=[...menu.querySelectorAll<HTMLElement>('[data-menu-note]')].filter(note=>note.textContent==='This Team is wrapped')
 expect(more).toHaveLength(1)
 for (const label of ['Hand out','Start with a team']) {
  const row=boardAction(label)
  expect(row.getAttribute('aria-disabled')).toBe('true')
  expect(row.querySelector('[data-menu-hint]')).toBeNull()
  expect(row.title).toBe('This Team is wrapped')
  expect(row.getAttribute('aria-describedby')).toBe(more[0]!.id)
 }
})

/**
 * A Run that ends wraps its Team, and it can do that under a person who has a
 * question open on its board. Each of these was asked while the board could
 * still change, so what is left to answer is the Team's, not the dialog's
 * (#1317, round 1).
 */
const WRAPPED = { goal: { id: ROOM, state: 'wrapped', origin: { kind: 'person' } }, members: [] } as unknown as GoalView

const wrapsLater = (store: AppStore): (() => void) => {
  let snapshot = store.getSnapshot()
  const listeners = new Set<() => void>()
  Object.assign(store, {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    getSnapshot: () => snapshot,
  })
  return () => {
    snapshot = { ...snapshot, goals: new Map([[ROOM, WRAPPED]]) }
    act(() => listeners.forEach((listener) => listener()))
  }
}

/** What the open question says — the question, not the board behind it. */
const questionText = (): string => document.querySelector('[role="dialog"], [role="alertdialog"]')?.textContent ?? ''

it('a stop question already open stops taking its answer when the Team wraps', async () => {
  const { store } = rig([intent({ state: 'open' })])
  const wrap = wrapsLater(store)
  await render(store)
  await pick(1, 'Stop it — say why')
  await act(async () => {})
  const stop = (): HTMLButtonElement =>
    [...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Stop it')!
  expect(stop().disabled).toBe(false)
  expect(questionText()).not.toContain('This Team is wrapped')

  wrap()

  expect(stop().disabled).toBe(true)
  expect(stop().title).toBe('This Team is wrapped')
  expect(questionText()).toContain('This Team is wrapped')
  // Enter in the field is the same press as the button.
  act(() => whyField()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  act(() => stop().click())
  await act(async () => {})
  expect(store.teamIntent).not.toHaveBeenCalled()
})

it('a first-run question already open stops offering to run the command when the Team wraps', async () => {
  const { store } = rig([intent({ state: 'open' })], {}, observed(['verify'], []))
  ;(store.runCheck as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ kind: 'unseen', unseen: UNSEEN })
  const wrap = wrapsLater(store)
  await render(store)
  await pick(1, 'Run verify')
  await act(async () => {})
  await armed()
  const asked = question() as HTMLElement
  const run = (): HTMLButtonElement =>
    [...asked.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Run verify')!
  expect(run().disabled).toBe(false)
  expect(questionText()).not.toContain('This Team is wrapped')

  wrap()

  expect(run().disabled).toBe(true)
  expect(questionText()).toContain('This Team is wrapped')
  act(() => run().click())
  await act(async () => {})
  // The one call is the question itself; confirming it never went out.
  expect(store.runCheck).toHaveBeenCalledTimes(1)
})

it('an attempt question already open stops recording an answer when the Team wraps', async () => {
  const judge = intent({ id: 1, state: 'open', role: 'judge', title: 'Choose a route' })
  const attempt = intent({ id: 2, state: 'done', role: 'competitor', title: 'Implement checkout', outcome: 'pass' })
  const { store, snapshot } = rig([judge, attempt], {}, observed([], [cardEvidence(2, [])]))
  vi.mocked(store.flowReviewCandidates).mockResolvedValue([
    { id: 'candidate-one', card: 2, at: 'abcdef0123456789', branch: 'attempt-one', evidence: [] },
  ])
  const execution = {
    id: 'flow-run-person-wrapped', goal: ROOM, version: 2, state: 'running', operations: [], legacyRun: null,
    document: { format: 'agents', flow: {
      roles: [{ id: 'judge', kind: 'person', outcomes: ['picked'] }],
      rules: [{ id: 'judge-review', on: 'judge', when: { every: ['picked'], evidence: [{ review: 'picked' }] }, then: { role: 'next', title: 'Next' } }],
    } },
    rounds: [{ n: 1, role: 'judge', cards: [1], seats: [], evidence: [], state: 'running', cause: 'cause' }],
  }
  const reviewSnapshot = { ...snapshot, flowExecutions: new Map([[execution.id, execution]]) }
  const live = { ...store, getSnapshot: () => reviewSnapshot } as unknown as AppStore
  const wrap = wrapsLater(live)
  await render(live)
  await pick(1, 'Pick an attempt…')
  act(() => document.querySelector<HTMLElement>('[role="dialog"] [role="radio"]')!.click())
  await act(async () => {})
  const record = (): HTMLButtonElement =>
    [...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Record answer')!
  expect(record().disabled).toBe(false)
  expect(questionText()).not.toContain('This Team is wrapped')

  wrap()

  expect(record().disabled).toBe(true)
  expect(record().title).toBe('This Team is wrapped')
  expect(questionText()).toContain('This Team is wrapped')
  await act(async () => record().click())
  expect(store.decideFlowReview).not.toHaveBeenCalled()
})

it('names four empty states beside three completed cards without a box under any of them', async () => {
  const intents = [1, 2, 3].map(id => intent({ id, state: 'done', title: `Completed job ${id}` }))
  const evidence: BoardEvidence = { room: ROOM, stamp: 1, checks: [], refused: [], unreadable: null,
    cards: [1, 2, 3].map(id => cardEvidence(id, [checkView({ card: id })])) }
  const { store } = rig(intents, {}, evidence)
  await render(store)
  const bare = [...container.querySelectorAll('[data-slot="board-column"][data-bare]')]
  expect(bare.map(lane => lane.textContent)).toEqual(['Needs you0', 'Working0', 'In review0', 'To do0'])
  expect(column('Ready').hasAttribute('data-bare')).toBe(false)
  expect(column('Ready').querySelectorAll('[data-slot="board-card"]')).toHaveLength(3)
})

it('keeps an empty Board quiet with one add-work control in its toolbar',async()=>{
 const {store}=rig([])
 await render(store)
 const empty=container.querySelector('[data-slot="empty-state"]')!
 expect(empty?.getAttribute('data-variant')).toBe('inline')
 expect(empty?.textContent).toBe('Nothing on the board yet')
 expect(empty?.querySelector('h3,svg,button')).toBeNull()
 expect(container.textContent?.split('Nothing on the board yet')).toHaveLength(2)
 expect(container.querySelectorAll('button[aria-label^="New job"]')).toHaveLength(1)
 expect(container.querySelector('[aria-label="Board summary"]')).toBeNull()
 expect(container.querySelectorAll('[data-slot="empty-state"]')).toHaveLength(1)
 expect(container.querySelectorAll('[data-slot="board-column"]')).toHaveLength(0)
})

it('lists every job, including completed work awaiting evidence, with Needs you first', async () => {
  const { store } = rig([
    intent({ id: 1, title: 'Recent job', updatedAt: 100 }),
    intent({ id: 2, title: 'Blocked job', state: 'blocked', blockedBy: 'hand', blockedReason: 'Choose the target', updatedAt: 2 }),
    intent({ id: 3, title: 'Finished job', state: 'done', updatedAt: 50 }),
  ])
  await render(store)
  await chooseBoardView('List')
  const table = container.querySelector('table')!
  expect(table).not.toBeNull()
  expect([...table.querySelectorAll('tbody tr')].map(row => row.querySelector('td')?.textContent)).toEqual([
    '#2 Blocked jobChoose the targetsrc/api/**UnassignedNeeds you · Stopped',
    '#1 Recent jobsrc/api/**UnassignedTo do',
    '#3 Finished jobsrc/api/**—Checking evidence',
  ])
  expect(table.textContent).toContain('Checking evidence')
  expect(table.textContent).toContain('Unassigned')
  expect([...container.querySelectorAll('[role="tab"]')].find(one => one.textContent === 'All 3')?.getAttribute('aria-selected')).toBe('true')
  act(() => button('Needs you 1').click())
  expect(table.querySelectorAll('tbody tr')).toHaveLength(1)
  expect(table.textContent).toContain('Blocked job')
  await chooseBoardView('Board')
  expect(container.querySelector('[data-slot="board"]')).not.toBeNull()
})

it('keeps list actions routed to the same host verbs and opens the exact assignee', async () => {
  const { store } = rig([
    intent({ id: 1, title: 'Held job', state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } }),
  ], { nicknames: { 'codex\u0000c1': 'Implementer' } })
  await render(store)
  await chooseBoardView('List')
  act(() => button('Implementer').click())
  expect(store.openSession).toHaveBeenCalledWith('c1', { runtime: 'codex' })
  await pick(1, 'Mark done')
  expect(store.teamIntent).toHaveBeenCalledWith(ROOM, 1, 'done')
  await pick(1, 'Stop it')
  expect(whyField()).not.toBeNull()
})

/** The Changes tool beside the Board, as far as a task's change goes. */
const asked: { change: ReturnType<typeof useTaskChange> } = { change: null }
const ChangesProbe = () => { const change = useTaskChange(ROOM); if (change) asked.change = change; return null }
const changeDoors = () => [...container.querySelectorAll<HTMLButtonElement>('button')].filter(one => (one.getAttribute('aria-label') ?? one.textContent)?.startsWith('See changes'))

it('opens the commits of a task in one press, from the card and from the list', async () => {
  const from = 'a'.repeat(40), to = 'b'.repeat(40)
  const { store } = rig([intent({ id: 1, state: 'done' }), intent({ id: 2, title: 'Nothing committed', state: 'done' })], { root: '/repo' }, {
    room: ROOM, stamp: 1, checks: [], refused: [], unreadable: null,
    cards: [cardEvidence(1, [factView({ kind: 'diff', files: 2, added: 9, removed: 1, from, to, commits: [to] })]),
      cardEvidence(2, [factView({ kind: 'diff', files: 0, added: 0, removed: 0, from, to: from })])],
  })
  const openDetailsTab = vi.fn()
  Object.assign(store, { openDetailsTab })
  const probeRoot = createRoot(document.createElement('div'))
  act(() => probeRoot.render(<ChangesProbe />))
  try {
    await render(store)
    for (const view of ['Board', 'List'] as const) {
      asked.change = null
      if (view === 'List') await chooseBoardView('List')
      expect(changeDoors(), view).toHaveLength(1)
      act(() => changeDoors()[0]!.click())
      expect(openDetailsTab).toHaveBeenLastCalledWith('changes')
      expect(asked.change).toMatchObject({ room: ROOM, task: 1, from, to, commits: [to], counted: { files: 2, added: 9, removed: 1 } })
      expect(asked.change!.folders.at(-1)).toBe('/repo')
      act(() => takeTaskChange(asked.change!))
    }
    expect(openDetailsTab).toHaveBeenCalledTimes(2)
  } finally { act(() => probeRoot.unmount()) }
})

it('leaves the cards of a Team with a recorded Flow range as they are', async () => {
  const run = { ...overviewRun(), goal: ROOM, target: { kind: 'branch' as const, pr: null, label: 'Checkout', base: 'c'.repeat(40), head: 'd'.repeat(40), dirty: false, independence: 'unknown' as const } }
  const goal = { goal: { id: ROOM, root: '/repo', state: 'open', origin: { kind: 'person' } }, members: [], pastMembers: [] } as unknown as GoalView
  const { store } = rig([intent({ id: 1, state: 'done' })], { root: '/repo' }, {
    room: ROOM, stamp: 1, checks: [], refused: [], unreadable: null,
    cards: [cardEvidence(1, [factView({ kind: 'diff', files: 2, added: 9, removed: 1, from: 'a'.repeat(40), to: 'b'.repeat(40) })])],
  }, goal)
  Object.assign(store.getSnapshot(), { flowExecutions: new Map([[run.id, run]]), worktrees: [{ path: '/repo', branch: 'main', head: 'd', isMain: true, managed: false }] })
  await render(store)
  expect(changeDoors()).toHaveLength(0)
})

it('keeps stale checks qualified and separates pull requests and changes in the list', async () => {
  const { store } = rig([intent({ state: 'done' })], {}, {
    room: ROOM, stamp: 1, checks: [], refused: [], unreadable: null,
    cards: [cardEvidence(1, [prView('open'), checkView({ freshness: { state: 'behind', commits: 2 } }),
      factView({ kind: 'diff', files: 1, added: 38, removed: 12, from: 'a'.repeat(40), to: 'b'.repeat(40) })])],
  })
  await render(store)
  await chooseBoardView('List')
  const row = container.querySelector('tbody tr')!
  expect(row.textContent).toContain('#12')
  expect(row.textContent).toContain('Stale')
  expect(row.textContent).not.toContain('Passed')
  expect(row.querySelector('[data-slot="change-stats"]')?.textContent).toBe('+38−12')
})

it('retains a completing assignee after the host clears the claim, ignoring refused claims', async () => {
  const { store } = rig([intent({ state: 'done', note: 'Published the pull request' })], {
    nicknames: { 'codex\u0000c1': 'Implementer' },
    channel: [
      { kind: 'signal', id: 'finished', at: 1, intent: 1, title: 'Migrate auth callers', signal: 'completed', by: { kind: 'agent', runtime: runtimeId('codex'), sessionId: 'c1', title: 'Implementer' } },
      { kind: 'signal', id: 'refused', at: 2, intent: 1, title: 'Migrate auth callers', signal: 'conflict', by: { kind: 'agent', runtime: runtimeId('other'), sessionId: 'c1', title: 'Other agent' } },
    ],
  }, { room: ROOM, stamp: 1, checks: [], refused: [], unreadable: null, cards: [] })
  await render(store)
  await chooseBoardView('List')
  expect(container.querySelector('tbody tr')?.textContent).toContain('Implementer')
  act(() => button('Implementer').click())
  expect(store.openSession).toHaveBeenCalledWith('c1', { runtime: 'codex' })
})

const listRow = (id = 1): HTMLTableRowElement => container.querySelector(`tbody tr[data-job="${id}"]`)!
const showList = async (store: AppStore) => { await render(store); await chooseBoardView('List') }

for (const state of ['done', 'abandoned', 'blocked'] as const) {
  it(`list repair: ${state} offers reopen without an empty menu or a one-click completion`, async () => {
    const { store } = rig([intent({ state, blockedBy: state === 'blocked' ? 'hand' : null })], {}, observed([], []))
    await showList(store)
    expect([...listRow().querySelectorAll('button')].map(one => one.textContent?.trim())).toContain('Put back in play')
    expect(listRow().textContent).not.toContain('Mark done')
    if (state !== 'blocked') expect(listRow().querySelector('button[aria-haspopup]')).toBeNull()
    expect(store.teamIntent).not.toHaveBeenCalled()
    await act(async () => button('Put back in play').click())
    expect(store.teamIntent).toHaveBeenCalledWith(ROOM, 1, 'reopen')
  })
}

it('list repair: dependency-blocked work keeps reopen in the menu, not as a row action', async () => {
  const { store } = rig([
    intent({ id: 1, state: 'blocked', blockedBy: 'graph', dependsOn: [2] }),
    intent({ id: 2, title: 'Finish the dependency' }),
  ], {}, observed([], []))
  await showList(store)
  expect([...listRow(1).querySelectorAll('button')].map(one => one.textContent?.trim())).not.toContain('Put back in play')
  await pick(1, 'Put back in play')
  expect(store.teamIntent).toHaveBeenCalledWith(ROOM, 1, 'reopen')
})

for (const state of ['open', 'claimed'] as const) {
  it(`list repair: ${state} keeps Mark done in the menu until chosen`, async () => {
    const { store } = rig([intent({ state, claim: state === 'claimed' ? { runtime: 'codex', sessionId: 'c1', at: 1 } : null })])
    await showList(store)
    expect(listRow().textContent).not.toContain('Mark done')
    expect(store.teamIntent).not.toHaveBeenCalled()
    await pick(1, 'Mark done')
    expect(store.teamIntent).toHaveBeenCalledWith(ROOM, 1, 'done')
  })
}

for (const review of [false, true]) {
  it(`list repair: a person ${review ? 'review' : 'answer'} opens a question before recording a verdict`, async () => {
    const { store, snapshot } = rig([intent({ role: 'judge' })])
    const execution = {
      id: 'person-list', goal: ROOM, version: 2, state: 'running', operations: [], legacyRun: null,
      document: { format: 'agents', flow: {
        roles: [{ id: 'judge', kind: 'person', outcomes: ['reject', 'approve'] }],
        rules: review ? [{ id: 'review', on: 'judge', when: { every: ['approve'], evidence: [{ review: 'approve' }] }, then: { role: 'next', title: 'Next' } }] : [],
      } },
      rounds: [{ n: 1, role: 'judge', cards: [1], seats: [], evidence: [], state: 'running', cause: 'seed' }],
    }
    const current = { ...snapshot, flowExecutions: new Map([[execution.id, execution]]) }
    const live = { ...store, getSnapshot: () => current } as unknown as AppStore
    await showList(live)
    expect(listRow().textContent).not.toContain('Answer reject')
    expect(listRow().textContent).not.toContain('Answer approve')
    const entry = [...listRow().querySelectorAll('button')].find(one => one.textContent === (review ? 'Pick an attempt…' : 'Answer…'))
    expect(entry).toBeDefined()
    await act(async () => entry!.click())
    expect(questionText()).toContain('Record answer')
    expect(store.teamIntent).not.toHaveBeenCalled()
    expect(store.decideFlowReview).not.toHaveBeenCalled()
    if (!review) {
      const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(one => one.textContent === 'Record answer')!
      expect(confirm.disabled).toBe(true)
      await act(async () => document.querySelector<HTMLElement>('[role="dialog"] [role="radio"]')!.click())
      await act(async () => confirm.click())
      expect(store.teamIntent).toHaveBeenCalledWith(ROOM, 1, 'done', undefined, 'reject')
    }
  })
}

it('list repair: a reopened job uses its description rather than its old completion note', async () => {
  const { store } = rig([intent({ note: 'Published the old attempt', detail: 'Do the next part' })])
  await showList(store)
  expect(listRow().textContent).toContain('Do the next part')
  expect(listRow().textContent).not.toContain('Published the old attempt')
})

it('list repair: completed jobs without a recoverable completer use a dash', async () => {
  const { store } = rig([intent({ state: 'done' })], {}, observed([], []))
  await showList(store)
  expect(listRow().textContent).not.toContain('Unassigned')
  expect(listRow().querySelectorAll('td')[1]!.textContent).toBe('—')
})

it('list repair: failed evidence is unavailable in the row as well as the banner', async () => {
  const { store, snapshot } = rig([intent({ state: 'done' })])
  const current = { ...snapshot, boardEvidenceFailed: new Set([ROOM]) }
  const live = { ...store, getSnapshot: () => current } as unknown as AppStore
  await showList(live)
  expect(listRow().textContent).toContain('Evidence unavailable')
  expect(listRow().textContent).not.toContain('Checking evidence')
})

it('list repair: Needs you gives stranded age precedence over the placement reason', async () => {
  const { store } = rig([intent({ state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1, leaseUntil: Date.now() - 20 * 60000 } })])
  vi.mocked(store.teamPeers).mockResolvedValue([])
  await showList(store)
  expect(listRow().textContent).toContain('The Codex conversation holding it is not open, so nobody has worked on it for 20m.')
})

it('list repair: Needs you carries the placement reason and searches number, assignee and state', async () => {
  const { store, snapshot } = rig([intent({ id: 42, state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } })], { nicknames: { 'codex\u0000c1': 'Implementer' } })
  const current = { ...snapshot, approvals: [{ key: sessionKey('codex', 'c1') }] }
  const live = { ...store, getSnapshot: () => current } as unknown as AppStore
  await showList(live)
  expect(listRow(42).textContent).toContain('#42')
  expect(listRow(42).textContent).toContain('Waiting on you')
  const filter = container.querySelector<HTMLInputElement>('input[type="search"]')!
  for (const word of ['#42', 'Implementer', 'Needs you', 'waiting on you']) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, word)
      filter.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.querySelectorAll('tbody tr'), word).toHaveLength(1)
  }
})

it('list repair: finished rows show and search their outcome and owned files', async () => {
  const { store } = rig([intent({ id: 42, state: 'done', outcome: 'request-changes', files: ['src/retry/**'] })], {},
    observed([], [cardEvidence(42, [checkView({ card: 42 })])] ))
  await showList(store)
  expect(listRow(42).textContent).toContain('Request changes')
  expect(listRow(42).textContent).toContain('src/retry/**')
  const filter = container.querySelector<HTMLInputElement>('input[type="search"]')!
  for (const word of ['Request changes', 'request-changes', 'src/retry/**']) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, word)
      filter.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect([...container.querySelectorAll('tbody tr')].map(one => one.getAttribute('data-job')), word).toEqual(['42'])
  }
})

it('list repair: searching a drawn Checking evidence state finds the finished job', async () => {
  const { store } = rig([intent({ state: 'done' })])
  await showList(store)
  expect(listRow().textContent).toContain('Checking evidence')
  const filter = container.querySelector<HTMLInputElement>('input[type="search"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, 'checking')
    filter.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(container.querySelectorAll('tbody tr')).toHaveLength(1)
})

it('list repair: all-empty evidence columns are optional, but still offered by View', async () => {
  const { store } = rig([intent({})], {}, observed([], []))
  await showList(store)
  expect([...container.querySelectorAll('th')].map(one => one.textContent)).not.toContain('Pull request')
  expect([...container.querySelectorAll('th')].map(one => one.textContent)).not.toContain('Checks')
  expect([...container.querySelectorAll('th')].map(one => one.textContent)).not.toContain('Changes')
  act(() => container.querySelector<HTMLButtonElement>('button[title="View: columns and sort"]')!.click())
  expect(document.querySelector('[role="menu"]')?.textContent).toContain('Pull request')
})

for (const word of ['#42', '42', 'Implementer', 'Working', 'waiting on you']) {
  it(`list repair: filtering matches the displayed ${word}`, async () => {
    const { store, snapshot } = rig([intent({ id: 42, state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } }), intent({ id: 43, title: 'Another job' })], { nicknames: { 'codex\u0000c1': 'Implementer' } })
    const current = { ...snapshot, approvals: word === 'waiting on you' ? [{ key: sessionKey('codex', 'c1') }] : [] }
    const live = { ...store, getSnapshot: () => current } as unknown as AppStore
    await showList(live)
    const filter = container.querySelector<HTMLInputElement>('input[type="search"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, word)
      filter.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect([...container.querySelectorAll('tbody tr')].map(one => one.getAttribute('data-job'))).toEqual(['42'])
  })
}

it('draws a compact task title once when its note and assignee repeat it, while preserving the assignee action', async () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(520)
  const { store } = rig([intent({ title: 'API migration', detail: 'API migration', state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } })])
  try {
    await render(store)
    const row = container.querySelector('tr[data-job="1"]')!
    expect(row.textContent?.split('API migration')).toHaveLength(2)
    const assignee = row.querySelector<HTMLButtonElement>('button[title="Open API migration\'s conversation"]')!
    expect(assignee).not.toBeNull()
    act(() => assignee.click())
    expect(store.openSession).toHaveBeenCalledWith('c1', { runtime: 'codex' })
  } finally { width.mockRestore() }
})

for (const view of ['Board', 'List'] as const) it(`uses a bare actual runtime mark for a task assignee in ${view}`, async () => {
  const { store } = rig([intent({ state: 'claimed', claim: { runtime: 'codex', sessionId: 'c1', at: 1 } })])
  await render(store)
  if (view === 'List') await chooseBoardView('List')
  const holder = [...container.querySelectorAll('button')].find(one => (one.title || one.getAttribute('aria-description') || '').startsWith('Open '))!
  const mark = holder.querySelector('svg.brand-codex')
  expect(mark?.getAttribute('width')).toBe('16')
  // A tile, where there is one, is only the box the mark is centred in.
  expect(mark?.closest('[data-slot="icon-tile"]')?.getAttribute('data-variant') ?? 'bare').toBe('bare')
})

for (const savedNames of [true, false]) it(`uses stable Seat ordinals and custom names in task rows with saved names ${savedNames}`, async () => {
  const first = { id: 'first', session: { runtime: 'codex', sessionId: 'c1' }, role: 'writer', agent: { name: 'Implementer' }, seatLabel: 'Model A · High', openedAt: 1, closed: { at: 3, why: 'released' } }
  const second = { ...first, id: 'second', session: { runtime: 'codex', sessionId: 'c2' }, seatLabel: 'Model A · Low', openedAt: 2, closed: null }
  const custom = { ...second, id: 'custom', session: { runtime: 'codex', sessionId: 'c3' }, openedAt: 3 }
  const goal = { goal: { id: ROOM, root: '/repo', state: 'open', revision: 1, origin: { kind: 'person' } }, members: [second, custom], pastMembers: [first] } as unknown as GoalView
  const { store } = rig([
    intent({ id: 1, state: 'claimed', claim: { ...second.session, at: 1 } }),
    intent({ id: 2, title: 'Other task', state: 'claimed', claim: { ...custom.session, at: 1 } }),
  ], { nicknames: { ...(savedNames ? { 'codex\u0000c1': 'Implementer · Model A · High', 'codex\u0000c2': 'Implementer · Model A · Low' } : {}), 'codex\u0000c3': 'Jane Doe' } }, undefined, goal)
  await render(store)
  await chooseBoardView('List')
  expect(container.querySelector('tr[data-job="1"]')?.textContent).toContain('Implementer 2')
  expect(container.querySelector('tr[data-job="1"]')?.textContent).not.toContain('Model A · Low')
  act(() => button('Implementer 2').click())
  expect(store.openSession).toHaveBeenCalledWith('c2', { runtime: 'codex' })
  act(() => button('Jane Doe').click())
  expect(store.openSession).toHaveBeenCalledWith('c3', { runtime: 'codex' })
})

it('only offers live consent with the matching ID and revision, without agent actions', async () => {
  const { store } = rig([intent({ id: 1, state: 'open', role: 'gate' })])
  const pending = { id: 'request', revision: 2, run: 'flow', card: 1, role: 'gate', plugin: 'demo', pluginName: 'Demo', action: 'send', job: 'send', target: 'post', sentence: 'Send the file?', input: { path: 'file' }, parts: [], details: [], undoable: false, fromNowOn: false, createdAt: 1, deadlineAt: Date.now() + 60000 }
  const execution = { id: 'flow', goal: ROOM, version: 2, state: 'running', operations: [], legacyRun: null,
    document: { format: 'agents', flow: { roles: [{ id: 'gate', kind: 'consent' }], rules: [] } },
    rounds: [{ n: 1, role: 'gate', cards: [1], seats: [], evidence: [], state: 'running', cause: 'seed' }],
    steps: [{ phase: 'started', run: 'flow', operation: 'op', card: 1, role: 'gate', kind: 'consent', consentId: 'request', consent: pending }] }
  const snapshot = { ...store.getSnapshot(), pendingConsent: [pending], flowExecutions: new Map([[execution.id, execution]]) }
  const answerPendingConsent = vi.fn().mockResolvedValue(undefined)
  await render({ ...store, answerPendingConsent, getSnapshot: () => snapshot } as unknown as AppStore)
  expect(document.body.textContent).toContain('Send the file?')
  expect(document.body.textContent).not.toContain('From now on')
  expect(document.querySelector('[title="What to do with #1"]')).toBeNull()
  await act(async () => [...document.querySelectorAll('button')].find(item => item.textContent === 'Allow once')!.click())
  expect(answerPendingConsent).toHaveBeenCalledWith({ id: 'request', expectedRevision: 2, answer: 'allow' })
})

it('shows the attributed live job and its log and Stop without a claim menu', async () => {
  const { store } = rig([intent({ id: 1, state: 'open', role: 'print' })])
  const flow = { run: 'flow', operation: 'flow:1:print:1', card: 1, role: 'print', kind: 'job' }
  const job = { id: 'job_12345678', flow, title: 'Print report', plugin: 'demo', kind: 'print', state: 'running', progress: { fraction: 0.5 }, startedBy: 'flow', createdAt: 1, artifacts: [] }
  const execution = { id: 'flow', goal: ROOM, version: 2, state: 'running', operations: [], legacyRun: null,
    document: { format: 'agents', flow: { roles: [{ id: 'print', kind: 'job' }], rules: [] } },
    rounds: [{ n: 1, role: 'print', cards: [1], seats: [], evidence: [], state: 'running', cause: 'seed' }],
    steps: [{ ...flow, phase: 'started', jobId: job.id }] }
  const snapshot = { ...store.getSnapshot(), pluginJobs: [job], flowExecutions: new Map([[execution.id, execution]]) }
  const stopJob = vi.fn(), readJob = vi.fn().mockResolvedValue({ job, log: 'Printing page one', artifacts: [] })
  await render({ ...store, stopJob, readJob, getSnapshot: () => snapshot } as unknown as AppStore)
  expect(document.body.textContent).toContain('50%')
  expect(document.querySelector('[title="What to do with #1"]')).toBeNull()
  await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === 'Log')!.click())
  expect(readJob).toHaveBeenCalledWith(job.id)
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Stop Print report"]')!.click())
  expect(stopJob).toHaveBeenCalledWith(job.id)
})

/** A writer's finished card and the review card the desk opened for its commit, on a Team without a Flow. */
const reviewedPair = (outcome: 'approve' | 'request-changes' | null) => {
  const writer = { runtime: 'codex', sessionId: 'w1' }
  const reader = { runtime: 'codex', sessionId: 'r1' }
  return [
    intent({ id: 1, title: 'Add a limit', state: 'done', committed: { commit: 'aaa111', base: 'root', branch: 'topic', by: writer, at: 1 } }),
    intent({
      id: 2, title: 'Review the limit', state: outcome ? 'done' : 'open', ...(outcome ? { outcome } : {}),
      ask: { kind: 'review', card: 1, commit: 'aaa111', branch: 'topic', round: 1, for: [reader], writers: [writer], ...(outcome ? { doneBy: reader } : {}) },
    }),
  ]
}
const NAMES = {
  members: [sessionKey('codex', 'w1'), sessionKey('codex', 'r1')],
  nicknames: { [sessionKey('codex', 'r1')]: 'Code reviewer' },
}

it('a card its Team’s review approved says by whom, and does not stand under Needs you', async () => {
  const { store } = rig(reviewedPair('approve'), NAMES, observed([], []))
  await render(store)
  expect(column('Ready').textContent).toContain('Add a limit')
  expect(card('Add a limit').textContent).toContain('Approved by Code reviewer')
  expect(container.textContent).not.toContain('Nothing checked')
  await chooseBoardView('List')
  expect(container.textContent).toContain('Approved by Code reviewer')
})

it('a card still being read waits in In review, and one sent back with nobody on it asks the person', async () => {
  const reading = rig(reviewedPair(null), NAMES, observed([], []))
  await render(reading.store)
  expect(column('In review').textContent).toContain('Add a limit')
  expect(card('Add a limit').textContent).toContain('Waiting for review by Code reviewer')

  const sentBack = rig(reviewedPair('request-changes'), NAMES, observed([], []))
  await render(sentBack.store)
  expect(column('Needs you').textContent).toContain('Code reviewer asked for changes\u00a0· nobody on it')
})

it('an approval of work that has since moved on says so under Needs you, and the list is filtered by the words as typed', async () => {
  const moved = { card: 1, facts: [], running: [], commit: { sha: 'aaa111', freshness: { state: 'behind' as const, commits: 1 } } }
  const { store } = rig(reviewedPair('approve'), NAMES, observed([], [moved]))
  await render(store)
  expect(column('Needs you').textContent).toContain('Approved by Code reviewer\u00a0· changed since')
  await chooseBoardView('List')
  const filter = container.querySelector<HTMLInputElement>('input[type="search"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, 'Code reviewer · changed since')
    filter.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect([...container.querySelectorAll('tbody tr')].map(one => one.getAttribute('data-job'))).toEqual(['1'])
})

it('a review whose reviewer left is not one under way', async () => {
  const { store } = rig(reviewedPair(null), { ...NAMES, members: [sessionKey('codex', 'w1')] }, observed([], []))
  await render(store)
  expect(column('Needs you').textContent).toContain('Add a limit')
  expect(column('Needs you').textContent).toContain('Nothing checked')
})
