import { dockViews } from './workbench'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  approvalId,
  itemId,
  runtimeId,
  sessionId,
  sessionKey,
  turnId,
  deskContextContent,
  splitContext,
  wrapContext,
  type AgentEvent,
  type HostMethodName,
  type RuntimeId,
  type Session,
  type SessionSummary,
} from '@harnessdesk/protocol'

import type { TransportEvents } from '../lib/transport'
import { UNSCOPED_RECOVERY_KEY } from './drafts'
import type { PaneId } from './layout'
import { panes, sessionOf } from './layout'
import { AppStore } from './store'

/**
 * Reopening a conversation.
 *
 * The store shows a conversation by reading it and resuming it, every time —
 * including the switch back to one that is working. Neither answer may be
 * mistaken for the whole truth: a resume carries no transcript, and a read
 * taken while a turn is running knows less about that turn than this window,
 * which watched it stream.
 */

const RUNTIME = runtimeId('codex')
const ID = sessionId('s-1')
const KEY = sessionKey(RUNTIME, ID)

const session = (overrides: Partial<Session> = {}): Session => ({
  id: ID,
  runtime: RUNTIME,
  cwd: '/w',
  status: { type: 'idle' },
  createdAt: 0,
  updatedAt: 0,
  turns: [],
  itemsLoaded: true,
  ...overrides,
})

const working = session({
  status: { type: 'active' },
  turns: [
    {
      id: turnId('t-1'),
      status: 'inProgress',
      items: [{ id: itemId('i-1'), type: 'assistantMessage', text: 'half a thought' }],
    },
  ],
})

let store: AppStore
/** What the host answers, per method, for this test. */
let answers: Partial<Record<HostMethodName, unknown>>

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  answers = { 'runtime/sessionDefaults': [] }
  vi.spyOn(store.transport, 'request').mockImplementation(
    (async (method: HostMethodName) => answers[method] ?? null) as never,
  )
})

const panesOf = () => panes(store.getSnapshot().layout.root)

it('opens a removed agent’s saved transcript without requesting a live resume or showing a toast', async () => {
  const saved = session({ turns: [{ id: turnId('kept'), status: 'completed',
    items: [{ id: itemId('reply'), type: 'assistantMessage', text: 'The layout fits.' }] }] })
  Object.assign(store.getSnapshot(), { status: 'open', runtimes: [] })
  vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) => {
    if (method === 'session/read') return saved
    if (method === 'session/resume') throw new Error('No runtime is registered with id "synthetic"')
    return answers[method] ?? null
  }) as never)
  expect(await store.openSession(ID, { runtime: RUNTIME })).toBe(true)
  expect(store.getSnapshot().sessions.get(KEY)?.turns).toEqual(saved.turns)
  expect(store.transport.request).not.toHaveBeenCalledWith('session/resume', expect.anything())
  expect(await store.refreshTasks(KEY)).toBe('unsupported')
  expect(store.transport.request).not.toHaveBeenCalledWith('tasks/list', expect.anything())
  expect(store.getSnapshot().notices).toEqual([])
})

it('a metadata-only reconnect keeps an already displayed transcript after the host unloads it', async () => {
  const full = session({ turns: [{ id: turnId('finished'), status: 'completed',
    items: [{ id: itemId('output'), type: 'assistantMessage', text: 'Synthetic saved answer' }] }] })
  answers['session/read'] = full
  answers['session/resume'] = full
  await store.openSession(ID, { runtime: RUNTIME })
  const transport = store.transport as unknown as { handlers: TransportEvents }
  transport.handlers.onNotification({ method: 'sync', params: {
    sessions: [session({ turns: [], itemsLoaded: false, status: { type: 'notLoaded' } })],
    runtimes: [], health: [], queues: [], tasks: [], plugins: [], contributions: [],
  } })
  expect(store.getSnapshot().sessions.get(KEY)?.turns).toEqual(full.turns)
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(KEY)?.itemsLoaded).toBe(true))
})

it('reconnect reloads a visible turn that finished while this window was away', async () => {
  answers['session/read'] = working
  answers['session/resume'] = working
  await store.openSession(ID, { runtime: RUNTIME })
  const completed = session({ turns: working.turns.map(turn => ({ ...turn, status: 'completed' })) })
  answers['session/read'] = completed
  answers['session/resume'] = completed
  const transport = store.transport as unknown as { handlers: TransportEvents }
  transport.handlers.onNotification({ method: 'sync', params: {
    sessions: [session({ turns: [], itemsLoaded: false })],
    runtimes: [], health: [], queues: [], tasks: [], plugins: [], contributions: [],
  } })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(KEY)?.turns[0]?.status).toBe('completed'))
})

it('reconnect reads a completed turn that started and finished while this window was away', async () => {
  const full = session({ turns: [{ id: turnId('old'), status: 'completed',
    items: [{ id: itemId('old-output'), type: 'assistantMessage', text: 'Synthetic earlier answer' }] }] })
  answers['session/read'] = full
  answers['session/resume'] = full
  await store.openSession(ID, { runtime: RUNTIME })
  const updated = session({ turns: [...full.turns, { id: turnId('new'), status: 'completed',
    items: [{ id: itemId('new-output'), type: 'assistantMessage', text: 'Synthetic latest answer' }] }] })
  answers['session/read'] = updated
  answers['session/resume'] = updated
  const transport = store.transport as unknown as { handlers: TransportEvents }
  transport.handlers.onNotification({ method: 'sync', params: {
    sessions: [session({ turns: [], itemsLoaded: false })],
    runtimes: [], health: [], queues: [], tasks: [], plugins: [], contributions: [],
  } })
  expect(store.getSnapshot().sessions.get(KEY)?.turns).toEqual(full.turns)
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(KEY)?.turns).toEqual(updated.turns))
})

it.each([undefined, 'runtimeUnavailable', 'sessionGone'])(
  'reconnect keeps readable history when resume is refused (%s)',
  async (code) => {
    const full = session({ turns: [{ id: turnId('saved'), status: 'completed',
      items: [{ id: itemId('saved-output'), type: 'assistantMessage', text: 'Synthetic saved answer' }] }] })
    answers['session/read'] = full
    answers['session/resume'] = full
    await store.openSession(ID, { runtime: RUNTIME })
    const updated = session({ turns: [...full.turns, { id: turnId('latest'), status: 'completed',
      items: [{ id: itemId('latest-output'), type: 'assistantMessage', text: 'Synthetic latest answer' }] }] })
    answers['session/read'] = updated
    vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) => {
      if (method === 'session/resume') throw Object.assign(new Error('The agent is unavailable.'), { code })
      return answers[method] ?? null
    }) as never)
    const transport = store.transport as unknown as { handlers: TransportEvents }
    transport.handlers.onNotification({ method: 'sync', params: {
      sessions: [session({ turns: [], itemsLoaded: false, status: { type: 'notLoaded' } })],
      runtimes: [], health: [], queues: [], tasks: [], plugins: [], contributions: [],
    } })

    await vi.waitFor(() => expect(store.getSnapshot().loadingSessions.size).toBe(0))
    expect(panesOf().map(sessionOf)).toEqual([KEY])
    expect(store.getSnapshot().activeSessionKey).toBe(KEY)
    expect(store.getSnapshot().sessions.get(KEY)?.turns).toEqual(updated.turns)
    expect(store.getSnapshot().notices).toEqual([])
  },
)

it('repeated metadata reconnects keep displayed turns while the latest read is pending', async () => {
  const full = session({ turns: [{ id: turnId('saved'), status: 'completed',
    items: [{ id: itemId('saved-output'), type: 'assistantMessage', text: 'Synthetic saved answer' }] }] })
  answers['session/read'] = full
  answers['session/resume'] = full
  await store.openSession(ID, { runtime: RUNTIME })
  let finish!: (session: Session) => void
  const read = new Promise<Session>(resolve => { finish = resolve })
  vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) =>
    method === 'session/read' ? read : answers[method] ?? null) as never)
  const transport = store.transport as unknown as { handlers: TransportEvents }
  const sync = (updatedAt: number) => transport.handlers.onNotification({ method: 'sync', params: {
    sessions: [session({ turns: [], itemsLoaded: false, updatedAt, title: 'Updated title' })],
    runtimes: [], health: [], queues: [], tasks: [], plugins: [], contributions: [],
  } })
  const updated = session({ turns: [...full.turns, { id: turnId('latest'), status: 'completed',
    items: [{ id: itemId('latest-output'), type: 'assistantMessage', text: 'Synthetic latest answer' }] }] })
  answers['session/resume'] = session({ itemsLoaded: false })
  try {
    sync(1)
    expect(store.getSnapshot().sessions.get(KEY)?.turns).toEqual(full.turns)
    expect(store.getSnapshot().sessions.get(KEY)?.itemsLoaded).toBe(false)
    sync(2)
    expect(store.getSnapshot().sessions.get(KEY)).toMatchObject({ turns: full.turns, title: 'Updated title', updatedAt: 2 })
    expect(store.getSnapshot().loadingSessions.has(KEY)).toBe(true)
  } finally {
    finish(updated)
  }
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(KEY)?.turns).toEqual(updated.turns))
  await vi.waitFor(() => expect(store.getSnapshot().loadingSessions.size).toBe(0))
})

describe('opening a conversation', () => {
  it('adds a searched session to history once it is opened', async () => {
    const searched = session({
      id: sessionId('searched'),
      title: 'Found from search',
      cwd: '/searched-project',
      updatedAt: 20,
    })
    answers['session/read'] = searched
    answers['session/resume'] = searched

    await store.openSession(searched.id, { runtime: RUNTIME })
    await store.openSession(searched.id, { runtime: RUNTIME })

    const rows = store.getSnapshot().history.filter(
      (row) => row.runtime === RUNTIME && row.id === searched.id,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: searched.id,
      runtime: RUNTIME,
      title: 'Found from search',
      cwd: '/searched-project',
      updatedAt: 20,
    })
  })

  it('keeps the turn in flight when the read has not caught up with it', async () => {
    answers['session/read'] = working
    answers['session/resume'] = working
    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().sessions.get(KEY)?.turns).toHaveLength(1)

    // Leaving and coming back: the agent's store still has nothing to say
    // about the running turn, and the resume carries metadata only.
    answers['session/read'] = session({ status: { type: 'active' } })
    answers['session/resume'] = session({ status: { type: 'active' }, itemsLoaded: false })
    await store.openSession(ID, { runtime: RUNTIME })

    const shown = store.getSnapshot().sessions.get(KEY)
    expect(shown?.turns).toHaveLength(1)
    expect(shown?.turns[0]?.status).toBe('inProgress')
    expect(shown?.turns[0]?.items).toHaveLength(1)
  })

  it('takes the read’s word for turns that have ended', async () => {
    answers['session/read'] = session({
      turns: [{ id: turnId('t-1'), status: 'completed', items: [] }],
    })
    answers['session/resume'] = answers['session/read']
    await store.openSession(ID, { runtime: RUNTIME })

    // The conversation was rolled back elsewhere; the read no longer lists it.
    answers['session/read'] = session()
    answers['session/resume'] = session()
    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().sessions.get(KEY)?.turns).toHaveLength(0)
  })
})

describe('a conversation that could not be read (#800)', () => {
  const SAID = 'No stored conversation s-1.'

  it('keeps a saved conversation selected when its runtime is not installed, without inventing a transcript', async () => {
    const saved: SessionSummary = {
      id: ID,
      runtime: runtimeId('synthetic-missing'),
      title: 'Judge the storefront layout',
      preview: 'Review the saved layout notes.',
      cwd: '/work/storefront',
      status: { type: 'notLoaded' },
      createdAt: 1,
      updatedAt: 2,
    }
    answers['session/index'] = { data: [saved], nextCursor: null }
    await store.loadHistory({ reset: true })
    vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) => {
      if (method === 'session/read') throw new Error('The saved runtime is not installed.')
      return null
    }) as never)

    await store.openSession(ID, { runtime: saved.runtime })

    const key = sessionKey(saved.runtime, ID)
    expect(store.getSnapshot().activeSessionKey).toBe(key)
    expect(panesOf().map(sessionOf)).toEqual([key])
    expect(store.getSnapshot().sessions.get(key)).toMatchObject({
      id: ID,
      runtime: saved.runtime,
      title: saved.title,
      cwd: saved.cwd,
      turns: [],
      itemsLoaded: false,
    })
  })

  it.each([undefined, 'sessionFolderGone', 'sessionBusy'])(
    'returns the pane to a draft when the read fails (%s)',
    async (code) => {
      vi.mocked(store.transport.request).mockRejectedValue(Object.assign(new Error(SAID), { code }))

      await store.openSession(ID, { runtime: RUNTIME })

      expect(panesOf().map((pane) => pane.view)).toEqual([{ kind: 'conversation', session: null }])
      expect(store.getSnapshot().activeSessionKey).toBeNull()
      expect(store.getSnapshot().sessions.has(KEY)).toBe(false)
      expect(store.getSnapshot().loadingSessions.has(KEY)).toBe(false)
      expect(store.getSnapshot().notices.at(-1)?.message).toBe(SAID)
    },
  )

  it('creates a new conversation for the next composer send', async () => {
    const fresh = session({ id: sessionId('fresh') })
    answers['workspace/recent'] = [{ path: '/w', name: 'project', lastOpenedAt: 0 }]
    answers['worktree/list'] = []
    answers['session/create'] = fresh
    await store.selectRuntime(RUNTIME)
    await store.loadWorkspaces()
    vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) => {
      if (method === 'session/read') throw new Error(SAID)
      return answers[method] ?? null
    }) as never)
    await store.openSession(ID, { runtime: RUNTIME })

    expect(await store.queue([{ type: 'text', text: 'Start here.' }])).toBe(true)

    const calls = vi.mocked(store.transport.request).mock.calls
    expect(calls.find(([method]) => method === 'session/create')?.[1]).toMatchObject({
      runtime: RUNTIME, options: { cwd: '/w' },
    })
    expect(calls.filter(([method]) => method === 'turn/queue').map(([, params]) => params)).toEqual([
      { runtime: RUNTIME, sessionId: fresh.id, input: [{ type: 'text', text: 'Start here.' }], start: expect.any(String) },
    ])
  })

  it('does not clear a newer conversation when a delayed read fails', async () => {
    let refuse!: (error: Error) => void
    vi.mocked(store.transport.request).mockReturnValueOnce(new Promise((_, reject) => { refuse = reject }))
    const pending = store.openSession(ID, { runtime: RUNTIME })
    const newer = session({ id: sessionId('newer') })
    answers['session/read'] = newer
    answers['session/resume'] = newer
    await store.openSession(newer.id, { runtime: RUNTIME })

    refuse(new Error(SAID))
    await pending

    expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(RUNTIME, newer.id))
    expect(panesOf().map(sessionOf)).toEqual([sessionKey(RUNTIME, newer.id)])
  })

  it('saves a failed-key draft once even after navigation to a newer conversation', async () => {
    let refuse!: (error: Error) => void
    vi.mocked(store.transport.request).mockReturnValueOnce(new Promise((_, reject) => { refuse = reject }))
    const pending = store.openSession(ID, { runtime: RUNTIME })
    store.drafts.setLive(KEY, {
      text: 'Keep my draft.',
      attachments: [{ id: 'file-1', kind: 'file', name: 'plan.md', path: '/w/plan.md' }],
    })
    const newer = session({ id: sessionId('newer') })
    answers['session/read'] = newer
    answers['session/resume'] = newer
    await store.openSession(newer.id, { runtime: RUNTIME })
    const newerKey = sessionKey(RUNTIME, newer.id)
    store.drafts.setLive(newerKey, { text: 'A newer message.', attachments: [] })

    refuse(new Error(SAID))
    await pending
    vi.mocked(store.transport.request).mockRejectedValue(new Error(SAID))
    await store.openSession(ID, { runtime: RUNTIME, reveal: false })

    expect(panesOf().map(sessionOf)).toEqual([newerKey])
    expect(store.drafts.live(newerKey)?.text).toBe('A newer message.')
    expect(store.drafts.live(KEY)).toBeNull()
    expect(store.getSnapshot().recoverableDrafts.get(UNSCOPED_RECOVERY_KEY)).toEqual([
      expect.objectContaining({ text: 'Keep my draft.', attachments: [
        { id: 'file-1', kind: 'file', name: 'plan.md', path: '/w/plan.md' },
      ] }),
    ])
  })

  it('does not replace the current view for a failed background open', async () => {
    answers['session/read'] = session({ id: sessionId('current') })
    answers['session/resume'] = answers['session/read']
    await store.openSession(sessionId('current'), { runtime: RUNTIME })
    const layout = store.getSnapshot().layout
    vi.mocked(store.transport.request).mockRejectedValue(new Error(SAID))

    await store.openSession(ID, { runtime: RUNTIME, reveal: false })

    expect(store.getSnapshot().layout).toBe(layout)
  })

  it('still restores an unreadable conversation as a draft without a notice', async () => {
    vi.mocked(store.transport.request).mockRejectedValue(new Error(SAID))

    await store.openSession(ID, { runtime: RUNTIME, restoring: true })

    expect(panesOf().map((pane) => pane.view)).toEqual([{ kind: 'conversation', session: null }])
    expect(store.getSnapshot().notices).toEqual([])
  })

  it('still clears a restored pane when the read fails despite a cached transcript', async () => {
    answers['session/read'] = working
    answers['session/resume'] = working
    await store.openSession(ID, { runtime: RUNTIME })
    vi.mocked(store.transport.request).mockRejectedValue(new Error(SAID))

    await store.openSession(ID, { runtime: RUNTIME, restoring: true })

    expect(panesOf().map(sessionOf)).toEqual([null])
    expect(store.getSnapshot().notices).toEqual([])
  })

  it.each([undefined, 'sessionBusy'])('keeps a transcript when resuming fails (%s)', async (code) => {
    answers['session/read'] = working
    vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) => {
      if (method === 'session/resume') throw Object.assign(new Error('The agent is unavailable.'), { code })
      return answers[method] ?? null
    }) as never)

    await store.openSession(ID, { runtime: RUNTIME })

    expect(panesOf().map(sessionOf)).toEqual([KEY])
    expect(store.getSnapshot().sessions.get(KEY)?.turns).toEqual(working.turns)
    expect(store.getSnapshot().notices.at(-1)?.message).toBe('The agent is unavailable.')
  })
})

/**
 * Opening a second conversation.
 *
 * The middle holds one conversation at a time, so opening another replaces
 * what was there. Replacing is not closing. `session/close` detaches the
 * conversation from its agent, and a detached conversation is not a member of
 * the Room, has its queued messages pushed back, and reports nothing further —
 * so a middle that closed what it displaced made a room of three agents
 * impossible to assemble, because only the last one opened was ever live.
 */
describe('opening a second conversation', () => {
  const SECOND = sessionId('s-2')

  it('leaves the one it replaced attached to its agent', async () => {
    answers['session/read'] = session()
    answers['session/resume'] = session()
    await store.openSession(ID, { runtime: RUNTIME })

    answers['session/read'] = session({ id: SECOND })
    answers['session/resume'] = session({ id: SECOND })
    await store.openSession(SECOND, { runtime: RUNTIME })

    // The second one has the middle to itself...
    expect(store.getSnapshot().layout.root).toMatchObject({ kind: 'pane' })
    // ...and the first was never told to let go of its agent.
    const closed = vi
      .mocked(store.transport.request)
      .mock.calls.filter(([method]) => method === 'session/close')
    expect(closed).toHaveLength(0)
  })

  it('still closes a conversation when the pane is closed outright', async () => {
    answers['session/read'] = session()
    answers['session/resume'] = session()
    await store.openSession(ID, { runtime: RUNTIME })

    const pane = store.getSnapshot().layout.root
    store.closePane((pane as { id: PaneId }).id)

    const closed = vi
      .mocked(store.transport.request)
      .mock.calls.filter(([method]) => method === 'session/close')
    expect(closed).toHaveLength(1)
  })
})

/**
 * Which agent a conversation is read from.
 *
 * An id on its own does not name a conversation. ACP agents number their
 * sessions from one, so "1" exists under several of them at once, and reading
 * one id through the wrong agent is either a refusal — Codex answers
 * `invalid thread id` to a `claude-code…` string — or, worse, another
 * conversation returned with no sign that it is the wrong one. So the runtime
 * is an argument, never a default.
 */
describe('which agent a conversation is read from', () => {
  const OTHER = runtimeId('claude-code')

  /** Answers as the runtime it was asked, and records who was asked. */
  const recording = (): { readonly reads: RuntimeId[] } => {
    const reads: RuntimeId[] = []
    vi.spyOn(store.transport, 'request').mockImplementation((async (
      method: HostMethodName,
      params: { readonly runtime: RuntimeId },
    ) => {
      if (method === 'session/read') reads.push(params.runtime)
      return session({ runtime: params.runtime })
    }) as never)
    return { reads }
  }

  it('reads the id under the runtime it was given, not whichever agent is active', async () => {
    const { reads } = recording()

    await store.openSession(ID, { runtime: RUNTIME })
    await store.openSession(ID, { runtime: OTHER })

    expect(reads).toEqual([RUNTIME, OTHER])
    // One id, two agents, two conversations — both held, neither overwriting
    // the other.
    expect([...store.getSnapshot().sessions.keys()]).toEqual([KEY, sessionKey(OTHER, ID)])
  })

  it('will not compile a call that leaves the agent to be guessed', () => {
    // The guard is the type, not a branch: this is the whole fix. If either
    // argument goes back to being optional — or defaulted to the active
    // runtime — the suppression below stops suppressing anything and tsc
    // fails here, which is where the five callers that used to omit it went
    // wrong. Neither call runs.
    expect(() => {
      // @ts-expect-error openSession requires the runtime that holds the id
      if (false as boolean) void store.openSession(ID)
      // @ts-expect-error summariseSession requires it too
      if (false as boolean) void store.summariseSession(ID)
    }).not.toThrow()
  })

  it('summarises the conversation under the agent it was told', async () => {
    const { reads } = recording()

    await store.summariseSession(ID, OTHER)

    expect(reads).toEqual([OTHER])
  })


  it('summarises a recorded wrapper lookalike as the asked words', async () => {
    const raw = `${wrapContext('Git', 'Pasted summary words')}\n\nExplain it`
    answers['session/read'] = session({ runtime: OTHER, turns: [{
      id: turnId('typed'), status: 'completed', items: [{ id: itemId('typed'), type: 'userMessage',
        content: [{ type: 'text', text: raw, deskContext: { prefixLength: 0 } }] }],
    }] as never })
    expect(splitContext((await store.summariseSession(ID, OTHER))!).injections[0]?.text).toContain(`Asked: ${raw}`)
  })

  it('summarises typed words after a composed hand-off packet', async () => {
    const packet = deskContextContent(wrapContext('Handed off from Claude Code', '## Goal\ncontext-only-summary-marker'))
    answers['session/read'] = session({
      runtime: OTHER,
      turns: [{
        id: turnId('t-summary'),
        status: 'completed',
        items: [{
          id: itemId('u-summary'),
          type: 'userMessage',
          content: [packet, { type: 'text', text: 'Continue from the hand-off.' }],
        }],
      }] as never,
    })

    const summary = await store.summariseSession(ID, OTHER)

    expect(summary).toContain('Asked: Continue from the hand-off.')
    expect(summary).not.toContain('context-only-summary-marker')
  })
})

/**
 * What a new session carries.
 *
 * Draft picks live per agent. The snapshot's open draft follows the active
 * agent, so a session started on another runtime — a race, a hand-off — must
 * reach past it to that runtime's own picks: sending Codex's model to Claude
 * gets "not one of the values Model offers" and the session never opens.
 */
describe('what a new session starts with', () => {
  it('sends the target runtime’s own picks, never another agent’s', async () => {
    answers['runtime/sessionDefaults'] = []
    const other = runtimeId('claude-code')
    await store.setNewSessionDefault(RUNTIME, 'model', 'gpt-5.6-luna')
    await store.setNewSessionDefault(other, 'model', 'sonnet')

    answers['session/create'] = session({ runtime: other })
    await store.newSession({ cwd: '/w', runtime: other })

    const create = vi
      .mocked(store.transport.request)
      .mock.calls.find(([method]) => method === 'session/create')
    expect(create?.[1]).toMatchObject({
      runtime: other,
      options: { cwd: '/w', options: { model: 'sonnet' } },
    })
  })

  /**
   * The break this covers: Cursor's model families do not share a set of
   * controls. Turning thinking on under Claude Opus and then choosing Gemini
   * — which has no thinking mode — left `thinking: true` stored against a
   * model with no such control, and every later question re-sent it. The
   * runtime answered "Cursor has no session option named "thinking"", the
   * whole call failed, and the model change failed with it: choosing a model
   * became impossible until the picks were cleared.
   */
  it('forgets a pick the newly chosen model has no control for', async () => {
    answers['runtime/sessionDefaults'] = [
      { type: 'select', id: 'model', label: 'Model', currentValue: 'opus', choices: [
        { value: 'opus', label: 'Opus' },
        { value: 'gemini', label: 'Gemini' },
      ] },
      { type: 'boolean', id: 'thinking', label: 'Thinking', currentValue: true },
    ]
    await store.setNewSessionDefault(RUNTIME, 'model', 'opus')
    await store.setNewSessionDefault(RUNTIME, 'thinking', true)
    const asked = (): unknown => {
      const last = vi
        .mocked(store.transport.request)
        .mock.calls.filter(([method]) => method === 'runtime/sessionDefaults')
        .at(-1)?.[1] as { values?: unknown } | undefined
      return last?.values
    }
    expect(asked()).toEqual({ model: 'opus', thinking: true })

    // Gemini declares the switch — greyed, and off, because it cannot think.
    answers['runtime/sessionDefaults'] = [
      { type: 'select', id: 'model', label: 'Model', currentValue: 'gemini', choices: [
        { value: 'opus', label: 'Opus' },
        { value: 'gemini', label: 'Gemini' },
      ] },
      {
        type: 'boolean',
        id: 'thinking',
        label: 'Thinking',
        currentValue: false,
        disabled: 'Gemini has no thinking mode.',
      },
    ]
    await store.setNewSessionDefault(RUNTIME, 'model', 'gemini')

    expect(store.getSnapshot().notices.map((notice) => notice.message)).toContain(
      'Gemini has no thinking mode. Opus keeps Thinking on.',
    )
    // And the pick is gone, so the next question does not raise it again.
    await store.setNewSessionDefault(RUNTIME, 'model', 'gemini')
    expect(asked()).toEqual({ model: 'gemini' })
  })
})

/**
 * "New session" while the middle holds a room.
 *
 * `newDraft` replaces the focused conversation, and when there was none it
 * split beside whatever was there. That predates main being a slot: with a
 * room in the middle, a project's own "New session" opened a second pane to
 * the right of it instead of a draft, and the room stayed put.
 */
it('takes the middle rather than splitting beside a room', () => {
  store.openTeamRoom('/repo')
  expect(panesOf().map((pane) => pane.view.kind)).toEqual(['room'])

  store.newDraft()

  const after = panesOf()
  expect(after).toHaveLength(1)
  expect(after[0]?.view).toEqual({ kind: 'conversation', session: null })
})

/**
 * A conversation rolled back under the window.
 *
 * The host drops the turns from its own copy and pushes the conversation as it
 * now stands (#259). Every view of it has to fold that in and draw one turn
 * fewer — including a window that asked for none of it, which is the whole
 * point of pushing anything.
 */
describe('turns dropped under the window', () => {
  /** The socket's own callback, which is the only way an event enters the store. */
  const feed = (event: AgentEvent): void => {
    const transport = store.transport as unknown as { handlers: TransportEvents }
    transport.handlers.onEvent(RUNTIME, event)
  }

  const said = (id: string, text: string) => ({
    id: turnId(id),
    status: 'completed' as const,
    items: [{ id: itemId(`i-${id}`), type: 'assistantMessage' as const, text }],
  })

  const turnsHere = (): string[] => (store.getSnapshot().sessions.get(KEY)?.turns ?? []).map((turn) => String(turn.id))

  it('drops the turns the conversation no longer holds', async () => {
    answers['session/read'] = session({ turns: [said('t-1', 'one'), said('t-2', 'two')] })
    answers['session/resume'] = session({ turns: [said('t-1', 'one'), said('t-2', 'two')] })
    await store.openSession(ID, { runtime: RUNTIME })
    expect(turnsHere()).toEqual(['t-1', 't-2'])

    feed({ type: 'session/started', session: session({ turns: [said('t-1', 'one')] }) })

    expect(turnsHere()).toEqual(['t-1'])
  })

  it('handles sync notification with missing or malformed sessions array without crashing (#508)', () => {
    const transport = store.transport as unknown as { handlers: TransportEvents }
    expect(() => {
      transport.handlers.onNotification({
        method: 'sync',
        params: {} as never,
      })
    }).not.toThrow()

    expect(() => {
      transport.handlers.onNotification({
        method: 'sync',
        params: {
          sessions: null as never,
          runtimes: [],
        } as never,
      })
    }).not.toThrow()

    expect(() => {
      transport.handlers.onNotification({
        method: 'sync',
        params: {
          sessions: {} as never,
          runtimes: [],
        } as never,
      })
    }).not.toThrow()

    expect(() => {
      transport.handlers.onNotification({
        method: 'sync',
        params: {
          sessions: 42 as never,
          runtimes: null as never,
          queues: {} as never,
          tasks: 'bad' as never,
          health: 123 as never,
          plugins: null as never,
          contributions: {} as never,
        } as never,
      })
    }).not.toThrow()
  })

  it('keeps a turn still in flight, which no read can be right about yet', async () => {
    // The rule the fold has always had, and the reason a rollback can be sent
    // as a whole-session event at all: what a window watched stream is better
    // known here than in anything the host can send about it.
    answers['session/read'] = working
    answers['session/resume'] = working
    await store.openSession(ID, { runtime: RUNTIME })
    expect(turnsHere()).toEqual(['t-1'])

    feed({ type: 'session/started', session: session({ turns: [] }) })

    expect(turnsHere()).toEqual(['t-1'])
  })
})

/**
 * A conversation the host removed — deleted, or opened for a seat and passed
 * over. `session/removed` is all most windows hear of it, so it has to take out
 * everything in the window that points at it. The window that asked for a
 * delete hears it too, and first — the host tells every window before it
 * answers — so there the removal closes the pane rather than emptying it.
 */
describe('a conversation the host removed', () => {
  const handlers = () => (store.transport as unknown as { handlers: TransportEvents }).handlers
  const removed = (id = ID, deleted = true) =>
    handlers().onNotification({ method: 'session/removed', params: { runtime: RUNTIME, sessionId: id, deleted } })
  const asked = (method: HostMethodName) =>
    vi.mocked(store.transport.request).mock.calls.filter(([called]) => called === method)

  it('leaves the window that was showing it: its row and history row, its queue and tasks, its approvals, its pane and the focus', async () => {
    answers['session/read'] = session({ title: 'Code reviewer' })
    answers['session/resume'] = session({ title: 'Code reviewer' })
    await store.openSession(ID, { runtime: RUNTIME })
    handlers().onEvent(RUNTIME, {
      type: 'session/queue',
      sessionId: ID,
      queue: {
        status: 'waiting',
        reason: null,
        messages: [{ id: 'q-1', input: [{ type: 'text', text: 'And then?' }], queuedAt: 0, state: 'queued' }],
      },
    })
    handlers().onEvent(RUNTIME, {
      type: 'session/tasks',
      sessionId: ID,
      tasks: [{ id: 'task-1', label: 'npm test', kind: 'command', state: 'running', stoppable: true }],
    })
    handlers().onEvent(RUNTIME, {
      type: 'approval/requested',
      approval: {
        id: approvalId('ap-1'),
        sessionId: ID,
        requestedAt: 0,
        type: 'command',
        command: 'rm -rf build',
        cwd: '/w',
        actions: [],
        options: [{ id: 'opt-0', label: 'Allow', intent: 'approve' }],
      },
    })
    // Everything it is to be taken out of, it is in first.
    const before = store.getSnapshot()
    expect(before.sessions.has(KEY)).toBe(true)
    expect(before.history.some((row) => sessionKey(row.runtime, row.id) === KEY)).toBe(true)
    expect(before.queues.has(KEY)).toBe(true)
    expect(before.tasks.has(KEY)).toBe(true)
    expect(before.approvals.some((one) => one.key === KEY)).toBe(true)
    expect(panesOf().some((pane) => sessionOf(pane) === KEY)).toBe(true)
    expect(before.activeSessionKey).toBe(KEY)

    // This window asked for nothing: the notification is all it hears.
    removed()

    const after = store.getSnapshot()
    expect(after.sessions.has(KEY)).toBe(false)
    expect(after.history.some((row) => sessionKey(row.runtime, row.id) === KEY)).toBe(false)
    expect(after.queues.has(KEY)).toBe(false)
    expect(after.tasks.has(KEY)).toBe(false)
    expect(after.approvals.some((one) => one.key === KEY)).toBe(false)
    expect(panesOf().some((pane) => sessionOf(pane) === KEY)).toBe(false)
    // The split tree the window keeps and draws from, not only its mirror.
    expect(panes(after.workbench.main.root).some((pane) => sessionOf(pane) === KEY)).toBe(false)
    expect(after.activeSessionKey).toBe(null)
    // Nothing is asked of the host for a conversation it has already let go.
    expect(asked('session/close')).toHaveLength(0)
  })

  it('leaves a window that never held it exactly as it was', () => {
    handlers().onEvent(RUNTIME, { type: 'session/started', session: session({ title: 'Code reviewer' }) })
    const before = store.getSnapshot()

    removed(sessionId('held-elsewhere'))

    expect(store.getSnapshot()).toBe(before)
  })

  /** The conversation stays in main; a legacy split request retains its file on the right. */
  const split = async () => {
    await store.selectRuntime(RUNTIME)
    answers['session/read'] = session({ title: 'Code reviewer' })
    answers['session/resume'] = session({ title: 'Code reviewer' })
    await store.openSession(ID, { runtime: RUNTIME })
    store.openFile('/w/a.ts', { split: 'row' })
    expect(panesOf().map((pane) => [pane.view.kind, sessionOf(pane)])).toEqual([
      ['conversation', KEY],
    ])
  }

  it('clears the deleted conversation while its fixed file payload is retained', async () => {
    await split()
    // As the host answers a delete: every window is told first, the one that asked included.
    vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) => {
      if (method !== 'session/delete') return answers[method] ?? null
      removed()
      return { disposition: 'removed', removed: 1 }
    }) as never)

    await store.deleteSession(ID, RUNTIME)

    // Deletion clears main without releasing its retained file payload.
    expect(panesOf().map((pane) => [pane.view.kind, sessionOf(pane)])).toEqual([['conversation', null]])
    expect(dockViews(store.getSnapshot().workbench.right).map(one => one.view.kind)).toEqual(['file'])
    const file = dockViews(store.getSnapshot().workbench.right)[0]!
    store.revealView(file.id)
    expect(store.getSnapshot().activeSessionKey).toBeNull()
    expect(panesOf().map(sessionOf)).toEqual([null])
    expect(store.getSnapshot().workbench.toolOwners[file.id]).toBe(`session:${KEY}`)
    expect(store.getSnapshot().notices.at(-1)?.message).toContain('no longer available')
    expect(asked('session/close')).toHaveLength(0)
  })

  it.each([true, false])('empties the pane in any other window and retained tools never restore it (deleted=%s)', async (deleted) => {
    await split()

    store.openBrowser('https://example.com/retained', { profile: 'lane-removed' })
    const browser = dockViews(store.getSnapshot().workbench.right).find(one => one.view.kind === 'browser')!
    const file = dockViews(store.getSnapshot().workbench.right).find(one => one.view.kind === 'file')!
    // Removed in another window: the notification is all this one hears.
    removed(ID, deleted)

    expect(panesOf().map((pane) => [pane.view.kind, sessionOf(pane)])).toEqual([
      ['conversation', null],
    ])
    expect(dockViews(store.getSnapshot().workbench.right).map(one => one.view.kind)).toEqual(['file', 'browser'])
    store.revealView(file.id)
    store.focusDrivenBrowserTab('lane-removed')
    expect(store.getSnapshot().activeSessionKey).toBeNull()
    expect(panesOf().map(sessionOf)).toEqual([null])
    expect(store.getSnapshot().workbench.toolOwners[browser.id]).toBe(`session:${KEY}`)
    expect(dockViews(store.getSnapshot().workbench.right)).toContainEqual(browser)
    expect(asked('session/close')).toHaveLength(0)
  })
})

it('a delayed Back read cannot supersede a newly selected page', async () => {
  answers['session/read'] = session(); answers['session/resume'] = session()
  await store.openSession(ID, { runtime: RUNTIME })
  const settings = { kind: 'settings', route: { kind: 'section', section: 'appearance', focus: null } } as const
  store.openDestination(settings)
  let resolveRead!: (value: Session) => void
  const read = new Promise<Session>(resolve => { resolveRead = resolve })
  vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) =>
    method === 'session/read' ? read : answers[method] ?? null) as never)
  const back = store.navigateBack()
  await Promise.resolve()
  store.openDestination({ kind: 'dashboard', view: 'overview', scope: null })
  const before = store.getSnapshot().workbench.navigation
  resolveRead(session())
  await back
  expect(store.getSnapshot().workbench.navigation).toEqual(before)
})
it('a failed Back read skips the unavailable target instead of using its cached session', async () => {
  answers['session/read'] = session(); answers['session/resume'] = session()
  await store.openSession(ID, { runtime: RUNTIME })
  store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'appearance', focus: null } })
  const before = store.getSnapshot().workbench
  vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) => {
    if (method === 'session/read') throw new Error('Synthetic transcript is unavailable')
    return answers[method] ?? null
  }) as never)
  await store.navigateBack()
  expect(store.getSnapshot().workbench.navigation.current).toEqual({ kind: 'work', view: { kind: 'conversation', session: null } })
  expect(store.getSnapshot().workbench.navigation.back).toEqual([])
  expect(store.getSnapshot().layout).not.toEqual(before.main)
})
it('a readable history target with refused resume remains navigable', async () => {
  answers['session/read'] = session(); answers['session/resume'] = session()
  await store.openSession(ID, { runtime: RUNTIME })
  store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'appearance', focus: null } })
  vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) => {
    if (method === 'session/resume') throw new Error('Synthetic resume was refused')
    return answers[method] ?? null
  }) as never)
  await store.navigateBack()
  expect(store.getSnapshot().workbench.navigation.current).toEqual({ kind: 'work', view: { kind: 'conversation', session: KEY } })
})

it('a delayed Back read cannot cross a project selection', async () => {
  answers['session/read'] = session(); answers['session/resume'] = session()
  await store.openSession(ID, { runtime: RUNTIME })
  store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'general', focus: null } })
  let resolveRead!: (value: Session) => void
  const read = new Promise<Session>(resolve => { resolveRead = resolve })
  answers['workspace/open'] = { path: '/synthetic/other', name: 'Other', lastOpenedAt: 0 }
  vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) =>
    method === 'session/read' ? read : answers[method] ?? null) as never)
  const back = store.navigateBack()
  await Promise.resolve()
  await store.openWorkspace('/synthetic/other')
  const before = store.getSnapshot().workbench.navigation
  resolveRead(session())
  await back
  expect(store.getSnapshot().workbench.navigation).toBe(before)
})

it('a hidden transcript read never visits work or closes the current page', async () => {
  store.openDestination({ kind: 'dashboard', view: 'overview', scope: null })
  const before = store.getSnapshot().workbench.navigation
  answers['session/read'] = session(); answers['session/resume'] = session()
  expect(await store.openSession(ID, { runtime: RUNTIME, reveal: false })).toBe(true)
  expect(store.getSnapshot().workbench.navigation).toBe(before)
})

it('Settings departure skips an unreadable conversation and preserves Settings routes for Forward', async () => {
  answers['session/read'] = session(); answers['session/resume'] = session()
  store.openTeamRoom('fixture-earlier')
  await store.openSession(ID, { runtime: RUNTIME })
  store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'general', focus: null } })
  const route = { kind: 'settings', route: { kind: 'section', section: 'history', focus: null } } as const
  store.openDestination(route)
  vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) => {
    if (method === 'session/read') throw new Error('Synthetic transcript unavailable')
    return answers[method] ?? null
  }) as never)
  await store.leaveSettings()
  expect(store.getSnapshot().workbench.navigation.current).toMatchObject({ kind: 'work', view: { kind: 'room', room: 'fixture-earlier' } })
  await store.navigateForward()
  expect(store.getSnapshot().workbench.navigation.current).toMatchObject({ kind: 'settings' })
})
it('Forward skips an unreadable conversation and reaches the page beyond it', async () => {
  answers['session/read'] = session(); answers['session/resume'] = session()
  await store.openSession(ID, { runtime: RUNTIME })
  const route = { kind: 'settings', route: { kind: 'section', section: 'general', focus: null } } as const
  store.openDestination(route)
  await store.navigateBack(); await store.navigateBack()
  vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) => {
    if (method === 'session/read') throw new Error('Synthetic transcript unavailable')
    return answers[method] ?? null
  }) as never)
  await store.navigateForward()
  expect(store.getSnapshot().workbench.navigation.current).toEqual(route)
})
it('removed conversations are pruned from both history directions and review return scope', async () => {
  answers['session/read'] = session(); answers['session/resume'] = session()
  store.openTeamRoom('fixture-earlier')
  await store.openSession(ID, { runtime: RUNTIME })
  store.openReview()
  await store.navigateBack()
  await store.navigateBack()
  const transport = store.transport as unknown as { handlers: TransportEvents }
  transport.handlers.onNotification({ method: 'session/removed', params: { runtime: RUNTIME, sessionId: ID, deleted: true } })
  const history = store.getSnapshot().workbench.navigation
  expect(JSON.stringify(history)).not.toContain('s-1')
  await store.navigateForward()
  expect(store.getSnapshot().workbench.navigation.current).toMatchObject({ kind: 'changes-review', returnTo: { kind: 'conversation', session: null } })
})
it('a first send retains the draft tool intent and rekeys each retained tool owner', async () => {
  Object.assign(store.getSnapshot(), { activeRuntime: RUNTIME, workspace: { path: '/synthetic/project', name: 'Synthetic' } })
  store.newDraft()
  store.openBrowser('https://example.com/draft')
  store.openDetailsTab('changes')
  const before = store.getSnapshot().workbench
  const draft = store.workSubject()!
  const owners = Object.entries(before.toolOwners).filter(([, owner]) => owner === draft).map(([id]) => id)
  answers['session/create'] = session()
  await store.send([{ type: 'text', text: 'First message' }])
  const after = store.getSnapshot().workbench
  expect(after.main.focused).toBe(before.main.focused)
  expect(after.frameTools[`session:${KEY}`]).toEqual(before.frameTools[draft])
  expect(after.frameSubjects[`session:${KEY}`]?.view).toEqual({ kind: 'conversation', session: KEY })
  expect(owners.map(id => after.toolOwners[id])).toEqual(owners.map(() => `session:${KEY}`))
  expect(after.frameTools[draft]).toBeUndefined()
  expect(after.frameSubjects[draft]).toBeUndefined()
})

it('deleting the Settings history target leaves Settings navigable in one departure', async () => {
  answers['session/read'] = session(); answers['session/resume'] = session()
  store.openTeamRoom('fixture-earlier')
  await store.openSession(ID, { runtime: RUNTIME })
  store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'general', focus: null } })
  store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'history', focus: null } })
  const transport = store.transport as unknown as { handlers: TransportEvents }
  transport.handlers.onNotification({ method: 'session/removed', params: { runtime: RUNTIME, sessionId: ID, deleted: true } })
  expect(JSON.stringify(store.getSnapshot().workbench.navigation)).not.toContain('s-1')
  await store.leaveSettings()
  expect(store.getSnapshot().workbench.navigation.current).toMatchObject({ kind: 'work', view: { kind: 'room', room: 'fixture-earlier' } })
})
it('deleting the current review subject clears its return target and the Back visit', async () => {
  answers['session/read'] = session(); answers['session/resume'] = session()
  await store.openSession(ID, { runtime: RUNTIME })
  store.openReview()
  const transport = store.transport as unknown as { handlers: TransportEvents }
  transport.handlers.onNotification({ method: 'session/removed', params: { runtime: RUNTIME, sessionId: ID, deleted: true } })
  const history = store.getSnapshot().workbench.navigation
  expect(history.current).toMatchObject({ kind: 'changes-review', returnTo: { kind: 'conversation', session: null } })
  expect(JSON.stringify(history)).not.toContain('s-1')
  await store.navigateBack()
  expect(store.getSnapshot().workbench.navigation.current).toEqual({ kind: 'work', view: { kind: 'conversation', session: null } })
})

it('a legacy split creation does not transfer tools from the displaced draft', async () => {
  Object.assign(store.getSnapshot(), { activeRuntime: RUNTIME, workspace: { path: '/synthetic/project', name: 'Synthetic' } })
  store.newDraft(); store.openBrowser('https://example.com/draft')
  const before = store.getSnapshot().workbench, draft = store.workSubject()!
  const owners = Object.entries(before.toolOwners).filter(([, owner]) => owner === draft).map(([id]) => id)
  answers['session/create'] = session()
  await store.newSession({ split: 'row' })
  const after = store.getSnapshot().workbench
  expect(after.main.focused).not.toBe(before.main.focused)
  expect(after.frameTools[draft]).toEqual(before.frameTools[draft])
  expect(after.frameSubjects[draft]).toEqual(before.frameSubjects[draft])
  expect(owners.map(id => after.toolOwners[id])).toEqual(owners.map(() => draft))
  expect(after.frameTools[`session:${KEY}`]).toBeUndefined()
})
it('a creation finishing after a different draft is selected does not adopt the earlier draft tools', async () => {
  Object.assign(store.getSnapshot(), { activeRuntime: RUNTIME, workspace: { path: '/synthetic/project', name: 'Synthetic' } })
  store.newDraft(); store.openBrowser('https://example.com/draft')
  const before = store.getSnapshot().workbench, draft = store.workSubject()!
  let created!: (value: Session) => void
  const pending = new Promise<Session>(resolve => { created = resolve })
  vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) => method === 'session/create' ? pending : answers[method] ?? null) as never)
  const sending = store.send([{ type: 'text', text: 'First message' }])
  store.openTeamRoom('fixture-elsewhere'); store.newDraft()
  created(session()); await sending
  const after = store.getSnapshot().workbench
  expect(after.frameTools[draft]).toEqual(before.frameTools[draft])
  expect(after.frameSubjects[draft]).toEqual(before.frameSubjects[draft])
  expect(after.frameTools[`session:${KEY}`]).toBeUndefined()
})

describe('Back and Forward across conversations in different folders (#2351)', () => {
  const A = sessionId('s-a'), B = sessionId('s-b')
  const KEY_A = sessionKey(RUNTIME, A), KEY_B = sessionKey(RUNTIME, B)
  const folders: Record<string, string> = { [String(A)]: '/synthetic/shop-east/session-a', [String(B)]: '/synthetic/shop-west/session-b' }
  beforeEach(() => {
    vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName, params: { sessionId?: string; path?: string }) => {
      if (method === 'session/read' || method === 'session/resume') {
        return session({ id: sessionId(params.sessionId!), cwd: folders[params.sessionId!]! })
      }
      if (method === 'workspace/open') return { path: params.path, name: params.path!.split('/').at(-1), lastOpenedAt: 0 }
      return answers[method] ?? null
    }) as never)
  })
  const shown = () => panesOf().map(sessionOf)

  it('Back from B returns to A, in A\'s folder, and Forward returns to B', async () => {
    await store.openSession(A, { runtime: RUNTIME })
    await store.openSession(B, { runtime: RUNTIME })
    expect(shown()).toEqual([KEY_B])
    expect(store.getSnapshot().workspace?.path).toBe(folders[String(B)])

    await store.navigateBack()
    expect(store.getSnapshot().workbench.navigation.current).toEqual({ kind: 'work', view: { kind: 'conversation', session: KEY_A } })
    expect(shown()).toEqual([KEY_A])
    expect(store.getSnapshot().workspace?.path).toBe(folders[String(A)])

    await store.navigateForward()
    expect(store.getSnapshot().workbench.navigation.current).toEqual({ kind: 'work', view: { kind: 'conversation', session: KEY_B } })
    expect(shown()).toEqual([KEY_B])
    expect(store.getSnapshot().workspace?.path).toBe(folders[String(B)])
  })

  it('two Backs in a row cross two folders: the first switch does not cancel the queued second step', async () => {
    const C = sessionId('s-c')
    folders[String(C)] = '/synthetic/shop-north/session-c'
    await store.openSession(A, { runtime: RUNTIME })
    await store.openSession(B, { runtime: RUNTIME })
    await store.openSession(C, { runtime: RUNTIME })
    expect(store.getSnapshot().workspace?.path).toBe(folders[String(C)])

    await Promise.all([store.navigateBack(), store.navigateBack()])
    expect(store.getSnapshot().workbench.navigation.current).toEqual({ kind: 'work', view: { kind: 'conversation', session: KEY_A } })
    expect(shown()).toEqual([KEY_A])
    expect(store.getSnapshot().workspace?.path).toBe(folders[String(A)])
  })

  it('a first Back whose folder will not open does not drop the queued second Back', async () => {
    const C = sessionId('s-c2')
    folders[String(C)] = '/synthetic/shop-north/session-c2'
    await store.openSession(A, { runtime: RUNTIME })
    await store.openSession(B, { runtime: RUNTIME })
    await store.openSession(C, { runtime: RUNTIME })
    const open = vi.mocked(store.transport.request).getMockImplementation()!
    vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName, params: { path?: string }) =>
      method === 'workspace/open' && params.path === folders[String(B)] ? null : open(method, params as never)) as never)
    await Promise.all([store.navigateBack(), store.navigateBack()])
    expect(store.getSnapshot().workbench.navigation.current).toEqual({ kind: 'work', view: { kind: 'conversation', session: KEY_A } })
    expect(store.getSnapshot().workspace?.path).toBe(folders[String(A)])
  })

  it('a conversation removed while Back opens its folder stays gone (#2532)', async () => {
    const C = sessionId('s-c3')
    folders[String(C)] = '/synthetic/shop-north/session-c3'
    const KEY_C = sessionKey(RUNTIME, C)
    await store.openSession(A, { runtime: RUNTIME })
    await store.openSession(B, { runtime: RUNTIME })
    await store.openSession(C, { runtime: RUNTIME })
    const open = vi.mocked(store.transport.request).getMockImplementation()!
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let asked!: () => void
    const opening = new Promise<void>(resolve => { asked = resolve })
    vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName, params: { path?: string }) => {
      if (method === 'workspace/open' && params.path === folders[String(B)]) { asked(); await held }
      return open(method, params as never)
    }) as never)
    const back = store.navigateBack()
    await opening
    const transport = store.transport as unknown as { handlers: TransportEvents }
    transport.handlers.onNotification({ method: 'session/removed', params: { runtime: RUNTIME, sessionId: B, deleted: true } })
    release()
    await back
    const history = store.getSnapshot().workbench.navigation
    expect(JSON.stringify(history)).not.toContain(String(KEY_B))
    expect(shown()).not.toContain(KEY_B)
    // The step goes on through what history still holds, past the removed conversation.
    expect(history.current).toEqual({ kind: 'work', view: { kind: 'conversation', session: KEY_A } })
    expect(shown()).toEqual([KEY_A])
    expect(store.getSnapshot().workspace?.path).toBe(folders[String(A)])
    expect(history.forward.some(entry => entry.kind === 'work' && entry.view.kind === 'conversation' && entry.view.session === KEY_C)).toBe(true)
  })

  it('a navigation from outside still supersedes the queued Back', async () => {
    await store.openSession(A, { runtime: RUNTIME })
    await store.openSession(B, { runtime: RUNTIME })
    const back = store.navigateBack()
    store.openDestination({ kind: 'settings', route: { kind: 'general' } } as never)
    await back
    expect(store.getSnapshot().workbench.navigation.current.kind).toBe('settings')
  })
})

it('reads a closed segment afresh without resuming it or moving the current chat', async () => {
  const initial = session()
  answers['session/read'] = initial
  answers['session/resume'] = initial
  await store.openSession(ID, { runtime: RUNTIME })
  const next = session({ id: sessionId('destination') })
  answers['session/read'] = next
  answers['session/resume'] = next
  await store.openSession(next.id, { runtime: RUNTIME })

  const latest = session({ turns: [{ id: turnId('final'), status: 'completed',
    items: [{ id: itemId('answer'), type: 'assistantMessage', text: 'Last reply before the switch' }] }] })
  answers['session/read'] = latest
  const request = vi.mocked(store.transport.request)
  request.mockClear()
  const signal = new AbortController().signal
  expect(await store.readConversationSegment(RUNTIME, ID, signal)).toEqual(latest)
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(RUNTIME, next.id))
  expect(request.mock.calls).toEqual([['session/read', { runtime: RUNTIME, sessionId: ID }, { signal }]])
})

describe('⌘W on the last conversation', () => {
  const OTHER = sessionId('s-2')
  const both = () => vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName, params?: { id?: string }) =>
    method === 'session/read' || method === 'session/resume' ? session({ id: (params?.id ?? ID) as never }) : answers[method] ?? null) as never)

  it('goes back to the conversation viewed before it, not to a blank draft', async () => {
    both()
    await store.openSession(ID, { runtime: RUNTIME })
    await store.openSession(OTHER, { runtime: RUNTIME })
    expect(panesOf().map(sessionOf)).toEqual([sessionKey(RUNTIME, OTHER)])
    store.closePane(store.getSnapshot().layout.focused, { returnToPrevious: true })
    await vi.waitFor(() => expect(panesOf().map(sessionOf)).toEqual([KEY]))
  })

  it('leaves a draft when nothing was viewed before it, or when the close was not the person’s', async () => {
    both()
    await store.openSession(ID, { runtime: RUNTIME })
    store.closePane(store.getSnapshot().layout.focused, { returnToPrevious: true })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(panesOf().map(sessionOf)).toEqual([null])

    await store.openSession(ID, { runtime: RUNTIME })
    await store.openSession(OTHER, { runtime: RUNTIME })
    store.closePane(store.getSnapshot().layout.focused)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(panesOf().map(sessionOf)).toEqual([null])
  })
})
