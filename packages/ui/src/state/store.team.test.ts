import { beforeEach, expect, it, vi } from 'vitest'

import {
  runtimeId,
  sessionId,
  sessionKey,
  type HostMethodName,
  type Session,
} from '@harnessdesk/protocol'

import { AppStore } from './store'
import { panes } from './layout'
import { dockViews } from './workbench'
import { emptySideBySide, placeTile } from '../lib/side-by-side'
import { newSessionDraftKey } from './drafts'
/* The real registry, so `defaultArea` answers the way it does in the app. */
import '../panels/builtins'

/**
 * Which room "the room" means, when nobody said.
 *
 * It used to be a folder question, and the answer was wrong in a way nothing
 * could see: `openTeamRoom()` preferred the active conversation's `cwd`, so
 * from a worktree the command palette opened an empty board keyed by the
 * worktree while every claim, post and referee verb went to the project's.
 *
 * A project holds as many rooms as the work wants now, so a folder cannot name
 * one at all and the guessing is gone. What is left is a room already on
 * screen, then the room the conversation you are reading belongs to, and then
 * nothing — because inventing a room to satisfy a menu item would open a board
 * nobody made.
 *
 * Git is the opposite case and stays a folder question: a worktree is a real
 * checkout with a history of its own, so `openGitHistory()` prefers it.
 */

const RUNTIME = runtimeId('codex')
const ID = sessionId('01a04ec8-90f2-70b0')
const KEY = sessionKey(RUNTIME, ID)

const PROJECT = '/repo'
const WORKTREE = '/repo/.harnessdesk/worktrees/feature'

const session = (): Session =>
  ({
    id: ID,
    runtime: RUNTIME,
    cwd: WORKTREE,
    status: { type: 'idle' },
    createdAt: 0,
    updatedAt: 0,
    turns: [],
    itemsLoaded: true,
  }) as Session

let store: AppStore
let workspace: { path: string; name: string; lastOpenedAt: number } | null

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  workspace = { path: PROJECT, name: 'repo', lastOpenedAt: 1 }
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'workspace/open') return workspace
    if (method === 'session/read') return session()
    if (method === 'workspace/recent') return []
    return null
  }) as never)
})

/**
 * A conversation living in a worktree, with the project open beside it —
 * built through the store's own doors, so the state under test is the state
 * the app actually reaches.
 */
const inAWorktree = async (): Promise<void> => {
  if (workspace) await store.openWorkspace(PROJECT)
  await store.openSession(ID, { runtime: RUNTIME })
  expect(store.getSnapshot().sessions.get(KEY)?.cwd).toBe(WORKTREE)
}

const ROOM = 'room-1'

const roomsOf = (kind: string): string[] =>
  panes(store.getSnapshot().layout.root)
    .filter((pane) => pane.view.kind === kind)
    .map((pane) => (pane.view as { room: string }).room)

/**
 * The same question asked of a docked panel.
 *
 * The board is not a pane: it declares the edges, and `openTeamBoard` sends it
 * to the one its definition names. It used to open in the middle, which the
 * middle refuses on the way back in — so a board opened as a pane was a board
 * that had gone by the next launch.
 */
const dockedRooms = (kind: string): string[] =>
  (['sidebar', 'right', 'bottom'] as const)
    .flatMap((area) => dockViews(store.getSnapshot().workbench[area]))
    .filter((mounted) => mounted.view.kind === kind)
    .map((mounted) => (mounted.view as { room: string }).room)

/** A Goal board projected through the compatibility team read. */
const roomState = (members: readonly string[] = []) => ({
  id: ROOM,
  name: 'Checkout rewrite',
  root: PROJECT,
  members,
  messaging: true,
  intents: [],
  channel: [],
})

/**
 * A room the store knows about but is not showing.
 *
 * Delivered through the same Goal event the host uses, then navigated away.
 */
const knownRoom = async (members: readonly string[] = []): Promise<void> => {
  ;(store.transport as unknown as { handlers: { onNotification(notification: unknown): void } }).handlers.onNotification({
    method: 'goal/changed',
    params: {
      view: {
        goal: { id: ROOM, root: PROJECT, revision: 1, sentence: 'Checkout rewrite', origin: { kind: 'person' }, state: 'open', updatedAt: 1 },
        board: roomState(members),
        members: [],
      },
    },
  })
  await store.openSession(ID, { runtime: RUNTIME })
}

it('with nothing open and nothing to belong to, there is no room to mean', async () => {
  /* And nothing happens, rather than a board keyed by the folder appearing.
     That surface was never created, never listed, and gone by the next
     launch — a menu item that manufactured one was the whole defect. */
  await inAWorktree()
  store.openTeamRoom()
  expect(roomsOf('room')).toEqual([])
})

it('means the room the conversation you are reading is in', async () => {
  await inAWorktree()
  await knownRoom([KEY])
  expect(roomsOf('room')).toEqual([])

  store.openTeamRoom()
  expect(roomsOf('room')).toEqual([ROOM])
})

it('the board routes to its Team frame with a page request', async () => {
  await inAWorktree()
  await knownRoom([KEY])
  store.openTeamBoard()
  expect(roomsOf('room')).toEqual([ROOM])
  expect(dockedRooms('board')).toEqual([])
  expect(roomsOf('board')).toEqual([])
  expect(store.getSnapshot().teamFrameRequests[ROOM]).toMatchObject({ page: 'board' })
})

it('a routed board names the room a bare "show me" means', async () => {
  await inAWorktree()
  await knownRoom([]) // Explicit routing still wins without membership.
  store.openTeamBoard(ROOM)
  expect(roomsOf('room')).toEqual([ROOM])
  expect(dockedRooms('board')).toEqual([])
  expect(store.getSnapshot().teamFrameRequests[ROOM]).toMatchObject({ page: 'board' })

  store.openTeamRoom()
  expect(roomsOf('room')).toEqual([ROOM])
})

it('a room the conversation is not in is not the room it means', async () => {
  // Membership is the whole rule. A room in the same project that this
  // conversation never joined is somebody else's board.
  await inAWorktree()
  await knownRoom([])
  store.openTeamRoom()
  expect(roomsOf('room')).toEqual([])
})

it('an explicit room still wins over both', async () => {
  await inAWorktree()
  await knownRoom([KEY])
  store.openTeamRoom('room-2')
  expect(roomsOf('room')).toEqual(['room-2'])
})

it('a deleted room leaves the snapshot, and takes its pane with it', async () => {
  /* `team/changed` can only ever say what a room *is*, so without a word of
     its own a deleted room stayed in the sidebar until the next launch —
     present, openable, and backed by nothing. A pane still pointed at it would
     draw the empty board rather than say why. */
  await inAWorktree()
  await knownRoom([])
  store.openTeamRoom(ROOM)
  expect(roomsOf('room')).toEqual([ROOM])

  // As the host pushes it. Nothing is connected; nothing reaches a wire.
  ;(
    store.transport as unknown as {
      handlers: { onNotification(notification: unknown): void }
    }
  ).handlers.onNotification({ method: 'team/removed', params: { room: ROOM } })

  expect(store.getSnapshot().teams.has(ROOM)).toBe(false)
  expect(roomsOf('room')).toEqual([])
  expect(panes(store.getSnapshot().layout.root)).toHaveLength(1)
})

/**
 * The middle holds one thing, through the store's own doors.
 *
 * Reported from the running app: opening the Room drew it beside the
 * conversation, so the middle held both. `layout.test.ts` pins the primitive;
 * this pins the *journey*, because the defect was never in the primitive — it
 * was that `openTeamRoom` reached the middle through a path that split.
 */
it('opening the Room replaces the conversation, and opening a session replaces the Room', async () => {
  await inAWorktree()

  store.openTeamRoom(ROOM)
  const roomOnly = panes(store.getSnapshot().layout.root)
  expect(roomOnly).toHaveLength(1)
  expect(roomOnly[0]?.view).toEqual({ kind: 'room', room: ROOM })

  // Back to a conversation: a jump, not an accumulation.
  await store.openSession(ID, { runtime: RUNTIME })
  const chatOnly = panes(store.getSnapshot().layout.root)
  expect(chatOnly).toHaveLength(1)
  expect(chatOnly[0]?.view.kind).toBe('conversation')

  // And back again, any number of times.
  store.openTeamRoom(ROOM)
  await store.openSession(ID, { runtime: RUNTIME })
  store.openTeamRoom(ROOM)
  expect(panes(store.getSnapshot().layout.root)).toHaveLength(1)
  expect(store.getSnapshot().layout.expanded).toBeNull()
})

it('opens a Team at the requested member in one visit and remembers that chat', async () => {
  await inAWorktree()
  const original = store.getSnapshot().workbench.navigation.current
  const member = sessionKey(RUNTIME, sessionId('waiting'))

  store.openTeamRoom(ROOM, member)
  const opened = store.getSnapshot().workbench.navigation
  expect(opened.current).toMatchObject({ kind: 'work', view: { room: ROOM, framePage: 'room', chatLayout: 'thread', chatMember: member } })
  expect(opened.back.at(-1)).toEqual(original)

  await store.navigateBack()
  expect(store.getSnapshot().workbench.navigation.current).toEqual(original)
  await store.navigateForward()
  await store.openSession(ID, { runtime: RUNTIME })
  store.openTeamRoom(ROOM)
  expect(store.getSnapshot().workbench.navigation.current).toEqual(opened.current)
})

/**
 * Back reaches a room, not only a conversation.
 *
 * The history held session keys, which was right while a room lived *beside*
 * the conversation — you never navigated away from one, so there was nothing to
 * return to. Making main a slot changed that, and this test exists because I
 * shipped the slot without changing the history: opening a session replaced the
 * room, and the only way back was to find it in the tree again.
 */
it('steps back to the room it replaced, and forward again', async () => {
  await inAWorktree()

  store.openTeamRoom(ROOM)
  expect(roomsOf('room')).toEqual([ROOM])

  await store.openSession(ID, { runtime: RUNTIME })
  expect(roomsOf('room')).toEqual([])
  expect(store.getSnapshot().navCanBack).toBe(true)

  await store.navigateBack()
  expect(roomsOf('room')).toEqual([ROOM])

  await store.navigateForward()
  expect(roomsOf('room')).toEqual([])
  expect(panes(store.getSnapshot().layout.root)[0]?.view.kind).toBe('conversation')
})

/**
 * And back to the room as it *was*, not merely a room with the same root.
 *
 * A room view carries the members it has up as columns. Back rebuilt one from
 * `target.root` alone, so an arrangement of two transcripts came back as an
 * empty room — the same lost place Back exists to prevent, one level down.
 */
it('brings the room back still watching what it was watching', async () => {
  await inAWorktree()

  store.openTeamRoom(ROOM)
  const pane = panes(store.getSnapshot().layout.root)[0]
  if (!pane) throw new Error('the room did not open')
  const watching = [sessionKey(RUNTIME, sessionId('m-1'))]
  store.setRoomWatching(pane.id, watching)

  await store.openSession(ID, { runtime: RUNTIME })
  await store.navigateBack()

  const back = panes(store.getSnapshot().layout.root)[0]?.view
  expect(back?.kind).toBe('room')
  expect(back?.kind === 'room' ? back.watching : null).toEqual(watching)
})

it('returns from a member Chat to the Team tab it came from', async () => {
  await inAWorktree()
  await knownRoom([KEY])
  store.openTeamRoom(ROOM)
  store.setTeamFramePage(ROOM, 'overview')

  store.openTeamMemberChat(ROOM, KEY)
  expect(panes(store.getSnapshot().layout.root)[0]?.view).toMatchObject({
    kind: 'room', room: ROOM, framePage: 'room', chatMember: KEY,
  })

  await store.navigateBack()
  expect(panes(store.getSnapshot().layout.root)[0]?.view).toMatchObject({
    kind: 'room', room: ROOM, framePage: 'overview',
  })

  await store.navigateForward()
  expect(panes(store.getSnapshot().layout.root)[0]?.view).toMatchObject({
    kind: 'room', room: ROOM, framePage: 'room', chatMember: KEY,
  })
})

it('Back returns from a conversation to the new-session draft with its text intact', async () => {
  if (workspace) await store.openWorkspace(PROJECT)
  store.newDraft()
  const draftKey = newSessionDraftKey(store.getSnapshot())
  store.drafts.setLive(draftKey, { text: 'Keep this draft open.', attachments: [] })

  await store.openSession(ID, { runtime: RUNTIME })
  expect(store.getSnapshot().navCanBack).toBe(true)

  await store.navigateBack()

  expect(panes(store.getSnapshot().layout.root)[0]?.view).toEqual({ kind: 'conversation', session: null })
  expect(store.drafts.live(draftKey)?.text).toBe('Keep this draft open.')
})

it('stores side-by-side tiles on the room view and removes an empty grid', async () => {
  await inAWorktree()
  store.openTeamRoom(ROOM)
  const pane = panes(store.getSnapshot().layout.root)[0]
  if (!pane) throw new Error('the room did not open')

  const grid = placeTile(emptySideBySide(), KEY)
  store.setRoomSideBySide(pane.id, grid)
  const saved = panes(store.getSnapshot().layout.root)[0]?.view
  expect(saved?.kind === 'room' ? saved.sideBySide?.tiles : null).toEqual([KEY])

  const snapshot = store.getSnapshot()
  store.setRoomSideBySide(pane.id, grid)
  expect(store.getSnapshot()).toBe(snapshot)

  store.setRoomSideBySide(pane.id, emptySideBySide())
  const cleared = panes(store.getSnapshot().layout.root)[0]?.view
  expect(cleared?.kind === 'room' ? cleared.sideBySide : undefined).toBeUndefined()
})

it('keeps seat/activity as fallback data without replacing Teams or local sessions', () => {
  const before = store.getSnapshot()
  const activity = { goal: 'room-1', seat: 'fake:s1', role: 'reviewer', card: 1, state: 'working', doing: { kind: 'thinking' }, since: 5 }
  ;(store.transport as unknown as { handlers: { onNotification(notification: unknown): void } }).handlers.onNotification({
    method: 'seat/activity', params: activity,
  })
  const after = store.getSnapshot()
  expect([...after.seatActivities.values()]).toEqual([activity])
  expect(before.seatActivities.size).toBe(0)
  expect(after.teams).toBe(before.teams)
  expect(after.sessions).toBe(before.sessions)
})


it('consumes matching Team requests once and a stale acknowledgement leaves the newer serial and other room intact', () => {
  store.requestTeamFrame(ROOM, 'board')
  const first = store.getSnapshot().teamFrameRequests[ROOM]!
  store.requestTeamFrame('another-room', 'run', 'flow')
  store.requestTeamFrame(ROOM, 'run')
  const newer = store.getSnapshot().teamFrameRequests[ROOM]!
  expect(newer.serial).toBeGreaterThan(first.serial)
  expect(store.consumeTeamFrame(ROOM, first.serial)).toBe(false)
  expect(store.getSnapshot().teamFrameRequests[ROOM]).toEqual(newer)
  expect(store.consumeTeamFrame(ROOM, newer.serial)).toBe(true)
  expect(store.getSnapshot().teamFrameRequests[ROOM]).toBeUndefined()
  expect(store.getSnapshot().teamFrameRequests['another-room']?.runView).toBe('flow')
  expect(store.consumeTeamFrame(ROOM, newer.serial)).toBe(false)
  store.openTeamBoard(ROOM)
  const repeated = store.getSnapshot().teamFrameRequests[ROOM]!
  expect(repeated.page).toBe('board')
  expect(repeated.serial).toBeGreaterThan(newer.serial)
  expect(store.consumeTeamFrame(ROOM, newer.serial)).toBe(false)
  expect(store.getSnapshot().teamFrameRequests[ROOM]).toEqual(repeated)
})
