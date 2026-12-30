import { describe, expect, it, vi } from 'vitest'
import { approvalId, runtimeId, sessionId, sessionKey, turnId, type LeadInbox } from '@harnessdesk/protocol'
import type { AppSnapshot } from '../state/store'
import { inboxWaiting } from './use-inbox-waiting'

const inbox: LeadInbox = { version: 1, needsYou: 3, items: [
  { id: 'ask:m1', kind: 'ask', title: 'Which branch?', at: 3, needsYou: true, target: 'm1' },
  { id: 'team:goal-game', kind: 'team', title: 'build a game', project: 'Widgets', at: 2, needsYou: true, target: 'goal-game' },
  { id: 'chat:codex:s1', kind: 'chat', title: '\x1b[31mFix\n the tests', at: 1, needsYou: true, target: 'codex:s1' },
  { id: 'notice:n1', kind: 'notice', title: 'Usage is high', at: 0, needsYou: false },
] }

describe('inboxWaiting', () => {
  it('lists only what needs the person, as plain text, and opens each where it lives', () => {
    const open = { lead: vi.fn(), team: vi.fn(), chat: vi.fn() }
    const rows = inboxWaiting(inbox, open)
    expect(rows.map(row => row.id)).toEqual(['ask:m1', 'team:goal-game', 'chat:codex:s1'])
    expect(rows[1]!.place).toBe('Widgets')
    expect(rows[2]!.title).not.toContain('\x1b')
    rows.forEach(row => row.onOpen?.())
    expect(open.lead).toHaveBeenCalledTimes(1)
    expect(open.team).toHaveBeenCalledWith('goal-game')
    expect(open.chat).toHaveBeenCalledWith('codex', 's1')
  })

  it('calls a chat what this window calls it, not what the desk sends to every device', () => {
    const at = 1, rows = inboxWaiting({ version: 1, needsYou: 2, items: [
      { id: 'chat:codex:s', kind: 'chat', title: 'PATCH … route', at, needsYou: true, target: 'codex:s' },
      { id: 'chat:codex:far', kind: 'chat', title: 'Read … again', at, needsYou: true, target: 'codex:far' },
    ] }, { lead: vi.fn(), team: vi.fn(), chat: vi.fn() }, (runtime, session) => runtime === 'codex' && session === 's' ? 'PATCH /notes/:id route' : undefined)
    expect(rows.map(row => row.title)).toEqual(['PATCH /notes/:id route', 'Read … again'])
  })

  it('shows the words the host says a chat or a Team waits for', () => {
    const at = 1, rows = inboxWaiting({ version: 1, needsYou: 2, items: [
      { id: 'chat:codex:s', kind: 'chat', title: 'Read the README', detail: 'Waits for your approval', at, needsYou: true, target: 'codex:s' },
      { id: 'chat:codex:f', kind: 'chat', title: 'Fix it', detail: 'Its last turn failed', at, needsYou: true, target: 'codex:f' },
    ] }, { lead: vi.fn(), team: vi.fn(), chat: vi.fn() })
    expect(rows.map(row => row.detail)).toEqual(['Waits for your approval', 'Its last turn failed'])
  })

  it('reads an older host\'s stage reason in words, and leaves a reason it has no words for unsaid', () => {
    const at = 1, rows = inboxWaiting({ version: 1, needsYou: 3, items: [
      { id: 'team:t', kind: 'team', title: 'Approve the plan', detail: 'needs-you', at, needsYou: true, target: 't' },
      { id: 'chat:codex:s', kind: 'chat', title: 'Read the README', detail: 'worker-approval', at, needsYou: true, target: 'codex:s' },
      { id: 'chat:codex:u', kind: 'chat', title: 'Fix it', detail: 'something-new', at, needsYou: true, target: 'codex:u' },
      // A Team's detail can be the host's own sentence of why it waits.
      { id: 'team:w', kind: 'team', title: 'Ship the fix', detail: 'Jane Doe asks which branch to use', at, needsYou: true, target: 'w' },
    ] }, { lead: vi.fn(), team: vi.fn(), chat: vi.fn() })
    expect(rows.map(row => row.detail)).toEqual(['Waits for your answer', 'Waits for your approval', undefined, 'Jane Doe asks which branch to use'])
  })

  it('lists nothing before the desk has answered', () => {
    expect(inboxWaiting(null, { lead: vi.fn(), team: vi.fn(), chat: vi.fn() })).toEqual([])
  })
})

describe('useInboxWaiting', () => {
  it('reads nothing and throws nothing when the store has no transport or Lead yet', async () => {
    const { act } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { StoreProvider } = await import('../state/context')
    const { emptySnapshot } = await import('../state/store')
    const { useInboxWaiting } = await import('./use-inbox-waiting')
    vi.useFakeTimers()
    const snapshot = { ...emptySnapshot(), status: 'open' }
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as never
    const seen: number[] = []
    const Probe = () => { seen.push(useInboxWaiting().rows.length); return null }
    const host = document.createElement('div'), root = createRoot(host)
    act(() => root.render(<StoreProvider store={store}><Probe /></StoreProvider>))
    expect(() => act(() => { vi.advanceTimersByTime(60_000) })).not.toThrow()
    act(() => root.unmount())
    vi.useRealTimers()
    expect(seen.every(count => count === 0)).toBe(true)
  })
})

describe('useLeadInbox after an answer', () => {
  it('clears a resolved command approval while the conversation remains open', async () => {
    const { act } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { StoreProvider } = await import('../state/context')
    const { AppStore } = await import('../state/store')
    const { useInboxWaiting } = await import('./use-inbox-waiting')
    const store = new AppStore('ws://localhost:0/')
    const id = sessionId('approval-session'), key = sessionKey('test', id)
    const approval = { id: approvalId('command'), sessionId: id, requestedAt: 1, type: 'command', command: 'echo ready', cwd: '/project', actions: [], options: [] } as const
    const row = { id: 'chat:test:approval-session', kind: 'chat', target: 'test:approval-session', title: 'Run the check', detail: 'worker-approval', at: 1, needsYou: true } as const
    const listeners = new Set<() => void>()
    let snapshot: AppSnapshot = { ...store.getSnapshot(), approvals: [{ key, approval }] }
    vi.spyOn(store, 'getSnapshot').mockImplementation(() => snapshot)
    vi.spyOn(store, 'subscribe').mockImplementation(listener => { listeners.add(listener); return () => { listeners.delete(listener) } })
    vi.spyOn(store.transport, 'request').mockImplementation(async () => ({ version: 1, needsYou: snapshot.approvals.length, items: snapshot.approvals.length ? [row] : [] }) as never)
    const Probe = () => { const { rows, needs } = useInboxWaiting(); return <div>{needs} {rows.map(entry => entry.detail)}</div> }
    const host = document.createElement('div'), root = createRoot(host)
    vi.useFakeTimers()
    try {
      act(() => root.render(<StoreProvider store={store}><Probe /></StoreProvider>))
      await act(async () => { vi.advanceTimersByTime(500) })
      expect(host.textContent).toBe('1 Waits for your approval')
      act(() => {
        snapshot = { ...snapshot, approvals: [] }
        for (const listener of listeners) listener()
      })
      await act(async () => { vi.advanceTimersByTime(500) })
      expect(host.textContent).toBe('0 ')
    } finally {
      act(() => root.unmount())
      vi.useRealTimers()
    }
  })

  it('reads again when queued work or a failed turn changes, not half a minute later', async () => {
    const { act } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { StoreProvider } = await import('../state/context')
    const { emptySnapshot } = await import('../state/store')
    const { useLeadInbox } = await import('./use-inbox-waiting')
    vi.useFakeTimers()
    const key = sessionKey('codex', 's'), session = (status: string) => ({ id: 's', runtime: 'codex', status: { type: 'idle' }, turns: [{ id: 't', status, items: [] }] })
    let snapshot = { ...emptySnapshot(), status: 'open', sessions: new Map([[key, session('completed')]]) } as unknown as AppSnapshot, reads = 0
    const listeners = new Set<() => void>()
    const store = { subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, getSnapshot: () => snapshot,
      transport: { request: async () => { reads += 1; return { version: 1, needsYou: 0, items: [] } } } } as never
    const Probe = () => { useLeadInbox(); return null }
    const root = createRoot(document.createElement('div'))
    const after = async (next: object): Promise<number> => {
      const before = reads
      act(() => { snapshot = { ...snapshot, ...next }; for (const listener of listeners) listener() })
      await act(async () => { vi.advanceTimersByTime(500) })
      return reads - before
    }
    act(() => root.render(<StoreProvider store={store}><Probe /></StoreProvider>))
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(await after({ queues: new Map([[key, { status: 'paused', messages: [] }]]) })).toBe(1)
    expect(await after({ sessions: new Map([[key, session('failed')]]) })).toBe(1)
    // The same failure again, as while another chat writes, asks nothing.
    expect(await after({ sessions: new Map([[key, session('failed')]]) })).toBe(0)
    act(() => root.unmount())
    vi.useRealTimers()
  })

  it('#2105: reads the inbox again when what became of a question changes, so an answered question leaves the bell at once', async () => {
    const { act } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { StoreProvider } = await import('../state/context')
    const { emptySnapshot } = await import('../state/store')
    const { useLeadInbox } = await import('./use-inbox-waiting')
    vi.useFakeTimers()
    const snapshot = { ...emptySnapshot(), status: 'open' }
    const listeners = new Set<() => void>()
    let lead = { revision: 4, stage: 'idle', personActions: [], away: { version: 1, digest: null, brief: { enabled: false, at: '07:30' }, asks: [{ id: 'm4', status: 'open' }] } }
    const reads: string[] = []
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot,
      lead: { subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, get state() { return lead } },
      transport: { request: async (method: string) => { reads.push(method); return { version: 1, needsYou: 0, items: [] } } } } as never
    const Probe = () => { useLeadInbox(); return null }
    const host = document.createElement('div'), root = createRoot(host)
    act(() => root.render(<StoreProvider store={store}><Probe /></StoreProvider>))
    await act(async () => { vi.advanceTimersByTime(500) })
    const before = reads.length
    // The phone answered: the thread's revision has not moved yet, but the desk's record of the question has.
    lead = { ...lead, away: { ...lead.away, asks: [{ id: 'm4', status: 'answered' }] } }
    act(() => { for (const listener of listeners) listener() })
    await act(async () => { vi.advanceTimersByTime(500) })
    act(() => root.unmount())
    vi.useRealTimers()
    expect(reads.length).toBe(before + 1)
  })
})

it('lists background failures as outcomes, independently of needs-you rows', async () => {
  const { backgroundFailures } = await import('./use-inbox-waiting')
  const { emptySnapshot } = await import('../state/store')
  const key = sessionKey('agent', 'build')
  const snapshot = { ...emptySnapshot(),
    history: [{ runtime: runtimeId('agent'), id: sessionId('build'), title: 'Check the build',
      cwd: '/work', status: { type: 'idle' as const }, createdAt: 1, updatedAt: 2 }],
    tasks: new Map([[key, [
      { id: 'check', label: 'Check', kind: 'command', state: 'failed', stoppable: false },
      { id: 'stopped', label: 'Stopped by the person', kind: 'command', state: 'stopped', stoppable: false },
    ] as const]]),
  }
  const open = vi.fn()
  const rows = backgroundFailures(snapshot, open)
  expect(rows).toMatchObject([{ title: 'Check the build', detail: 'Background task failed' }])
  rows[0]?.onOpen?.()
  expect(open).toHaveBeenCalledWith('agent', 'build')
})

it('drops a command that failed during a completed turn and keeps later failures', async () => {
  const { backgroundFailures } = await import('./use-inbox-waiting')
  const { emptySnapshot } = await import('../state/store')
  const runtime = runtimeId('agent'), id = sessionId('build'), key = sessionKey(runtime, id)
  const startedAt = 1_800_000_000_000
  const session = { runtime, id, title: 'Check the build', cwd: '/work', status: { type: 'idle' } as const,
    createdAt: startedAt, updatedAt: startedAt + 3, itemsLoaded: true,
    turns: [{ id: turnId('reply'), status: 'completed' as const, startedAt, completedAt: startedAt + 3, items: [] }] }
  const command = { id: 'check', label: 'Check', kind: 'command', state: 'failed', stoppable: false,
    startedAt: startedAt + 1, endedAt: startedAt + 2 } as const
  const snapshot = { ...emptySnapshot(), sessions: new Map([[key, session]]), tasks: new Map([[key, [command]]]) }
  const open = vi.fn()
  expect(backgroundFailures(snapshot, open)).toEqual([])

  const server = { ...command, id: 'server', endedAt: startedAt + 4, server: { name: 'Preview', url: null } }
  const job = { ...command, id: 'job', kind: 'other' as const, endedAt: startedAt + 5,
    job: { plugin: 'build', kind: 'export', state: 'failed' as const } }
  expect(backgroundFailures({ ...snapshot, tasks: new Map([[key, [command, server, job]]]) }, open))
    .toMatchObject([{ title: 'Check the build', detail: '2 background tasks failed' }])
})

it('opens a consent by pending ID, without treating it as a Team or conversation', () => {
  const consent = vi.fn()
  const [row] = inboxWaiting({ version: 1, needsYou: 1, items: [{ id: 'consent:req', kind: 'consent', title: 'Publish?', at: 1, needsYou: true, target: 'req' }] }, { consent, lead: vi.fn(), team: vi.fn(), chat: vi.fn() })
  row!.onOpen?.()
  expect(consent).toHaveBeenCalledWith('req')
})
