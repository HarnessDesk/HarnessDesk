import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, itemId, approvalId, turnId, type AgentItem, type Turn } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { TurnWork } from './TurnWork'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

it('opens a failed turn on a fresh read, its failed step\'s output still behind its own row', () => {
  const command = {
    id: 'command-1',
    type: 'command',
    command: 'pnpm test',
    cwd: '/work',
    origin: 'agent',
    actions: [{ type: 'unknown', command: 'pnpm test' }],
    status: 'failed',
    exitCode: 1,
    output: 'one suite failed',
  } as unknown as AgentItem
  const turn: Turn = {
    id: turnId('turn-1'),
    items: [command],
    status: 'failed',
    durationMs: 25_000,
    diff: null,
  }
  const snapshot = emptySnapshot()
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
  } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TurnWork turn={turn} work={[command]} root="/work" />
      </StoreProvider>,
    )
  })

  const fold = container.querySelector<HTMLButtonElement>('[data-testid="turn-work"] > button')
  // A turn reopened later shows the failure it summarises where it happened
  // (blind test, 2026-12-15: a finished turn's "· 1 failed" sat folded on return).
  expect(fold?.getAttribute('aria-expanded')).toBe('true')
  expect(fold?.title).toBe('Fold the work away')
  // A turn in trouble says so in the fold's label and its chevron.
  // The label composes the system's own `Text`, so its slot reads `text`
  // like every other one; `data-state` is the header label's own mark.
  expect(container.querySelector<HTMLElement>('[data-testid="turn-work"] [data-state]')?.dataset['state']).toBe('trouble')
  const chevron = container.querySelector('[data-slot="disclosure-chevron"]')
  expect(chevron?.getAttribute('data-tone')).toBe('warning')
  expect(chevron?.getAttribute('class')).toContain('text-(--hd-warning-ink)')
  expect(container.textContent).not.toContain('one suite failed')

  const step = [...container.querySelectorAll<HTMLButtonElement>('button')].find((entry) =>
    entry.textContent?.includes('pnpm test'),
  )
  expect(step?.textContent).toContain('failed')
  expect(step?.getAttribute('aria-expanded')).toBe('false')
  expect(container.textContent).not.toContain('one suite failed')

  act(() => step?.click())
  expect(container.textContent).toContain('one suite failed')

  // Its own chevron still folds it, and folded it keeps the count on the line.
  act(() => fold?.click())
  expect(fold?.getAttribute('aria-expanded')).toBe('false')
  expect(fold?.textContent).toContain('· 1 failed')
})

it.each([[{ attempt: 3, of: 5 }, 'Trying again, 3 of 5…'], [{ attempt: 7 }, 'Trying again…'], [{}, 'Trying again…'], [{ attempt: 3, of: 10, offline: true }, 'No connection. Trying again…']] as const)('says a retry in the live line, in place of the step (%o)', (retry, words) => {
  const turn: Turn = { id: turnId('turn-live'), items: [], status: 'inProgress', startedAt: Date.now() - 60_000, diff: null }
  const key = sessionKey(runtimeId('fake'), sessionId('s1'))
  const snapshot = { ...emptySnapshot(), activeSessionKey: key, retries: new Map([[key, retry]]) }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><TurnWork turn={turn} work={[]} root="/work" /></StoreProvider>))
  expect(container.textContent).toContain(words)
  expect(container.textContent).not.toContain('Thinking')
  act(() => root.render(<StoreProvider store={store}><TurnWork turn={{ ...turn, status: 'failed' }} work={[]} root="/work" /></StoreProvider>))
  expect(container.textContent).not.toContain('Trying again')
})

it('draws a step the person\'s Stop cut as Stopped, never failed (#2370)', () => {
  const cut = {
    id: 'tool-cut', type: 'toolCall', tool: 'run_page_script', source: { kind: 'builtin' }, args: null, status: 'failed', completedAt: 1,
  } as unknown as AgentItem
  const edit = {
    id: 'edit-cut', type: 'fileChange', changes: [{ path: '/work/a.ts', kind: { type: 'update' }, diff: '' }], status: 'failed', completedAt: 1,
  } as unknown as AgentItem
  const turn: Turn = { id: turnId('turn-stop'), items: [cut, edit], status: 'interrupted', interruptedItems: ['tool-cut', 'edit-cut'], durationMs: 46_000, diff: null }
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => {
    root.render(<StoreProvider store={store}><TurnWork turn={turn} work={[cut, edit]} root="/work" /></StoreProvider>)
  })
  const fold = container.querySelector<HTMLButtonElement>('[data-testid="turn-work"] > button')
  expect(fold?.textContent).toContain('Stopped after 46s')
  expect(fold?.textContent).not.toContain('failed')
  act(() => fold?.click())
  const body = container.querySelector('[data-testid="turn-work"]')
  expect(body?.textContent).not.toContain('failed')
  // The step's own mark, beside its row, says Stopped.
  const steps = [...container.querySelectorAll<HTMLButtonElement>('[data-testid="turn-work"] button')].filter(one => one !== fold && one.textContent?.includes('Stopped'))
  // The tool call and the edit both read Stopped.
  expect(steps.length).toBeGreaterThanOrEqual(2)
})

it.each(['command', 'toolCall'] as const)('keeps a stopped %s quiet and counts only the earlier failure', kind => {
  const failed: Extract<AgentItem, { type: 'command' }> = {
    id: itemId('earlier'), type: 'command', command: 'false', cwd: '/work', origin: 'agent',
    status: 'failed', exitCode: 1, actions: [],
  }
  const stopped: AgentItem = kind === 'command'
    ? { ...failed, id: itemId('cut'), command: 'sleep 60', exitCode: 137, output: 'Partial output' }
    : { id: itemId('cut'), type: 'toolCall', tool: 'Wait for the scripted process', source: { kind: 'builtin' },
        status: 'failed', args: { command: 'sleep 60' } }
  const items = [failed, stopped]
  const turn: Turn = { id: turnId('stop'), items, status: 'interrupted', interruptedItems: [stopped.id] }
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><TurnWork turn={turn} work={items} root="/work" /></StoreProvider>))

  const fold = container.querySelector<HTMLButtonElement>('[data-testid="turn-work"] > button')!
  if (fold.getAttribute('aria-expanded') === 'false') act(() => fold.click())
  const cut = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('sleep 60'))!
  expect(cut.querySelector('[data-slot="chip"][data-tone="neutral"]')?.textContent).toBe('Stopped')
  expect(cut.textContent).toMatch(/^sleep 60\s*Stopped$/)
  act(() => cut.click())
  if (kind === 'command') expect(container.textContent).toContain('Partial output')
  expect(container.textContent).not.toContain('137')
  act(() => fold.click())
  expect(fold.textContent).toContain('· 1 failed')
})

it('keeps an expanded step surface-free in the light work register', () => {
  const command = {
    id: 'command-1',
    type: 'command',
    command: 'pnpm test',
    cwd: '/work',
    origin: 'agent',
    actions: [{ type: 'unknown', command: 'pnpm test' }],
    status: 'completed',
    output: 'all clear',
  } as unknown as AgentItem
  const turn: Turn = {
    id: turnId('turn-1'),
    items: [command],
    status: 'completed',
    durationMs: 25_000,
    diff: null,
  }
  const snapshot = emptySnapshot()
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
  } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TurnWork turn={turn} work={[command]} root="/work" />
      </StoreProvider>,
    )
  })

  const fold = container.querySelector<HTMLButtonElement>('[data-testid="turn-work"] > button')
  act(() => fold?.click())

  const row = container.querySelector<HTMLElement>('[data-testid="turn-work"] [class*="_row_"]')
  expect(row?.className).not.toContain('rounded-(--hd-radius)')
  expect(row?.className).not.toContain('bg-(--hd-card)')
  expect(row?.className).not.toContain('shadow-(--hd-hairline)')
})

it('keeps live file read and search output behind their disclosures', () => {
  const read: AgentItem = {
    id: itemId('live-read'), type: 'toolCall', tool: 'read', source: { kind: 'builtin' },
    status: 'inProgress', args: { filePath: '/work/src/view.ts' },
    result: [{ type: 'text', text: 'Page source contents' }],
  }
  const search: AgentItem = {
    id: itemId('live-search'), type: 'toolCall', tool: 'glob', source: { kind: 'builtin' },
    status: 'inProgress', args: { pattern: '*.ts' },
    result: [{ type: 'text', text: '/work/src/view.ts\n/work/src/model.ts' }],
  }
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  const draw = (items: readonly AgentItem[]) => {
    const turn: Turn = { id: turnId('inspect-files'), status: 'inProgress', items }
    act(() => root.render(<StoreProvider store={store}><TurnWork turn={turn} work={items} root="/work" /></StoreProvider>))
  }
  const button = (words: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent?.includes(words))

  draw([read])
  expect(button('Read view.ts')?.getAttribute('aria-expanded')).toBe('false')
  expect(container.textContent).not.toContain('Page source contents')
  act(() => button('Read view.ts')?.click())
  expect(container.textContent).toContain('Page source contents')

  const model: AgentItem = { ...read, id: itemId('read-model'), args: { filePath: '/work/src/model.ts' }, status: 'completed' }
  draw([{ ...read, status: 'completed' }, model, search])
  const group = button('Read 2 files, searched 1 time')
  expect(group?.getAttribute('aria-expanded')).toBe('false')
  expect(button('Searched for *.ts')).toBeUndefined()
  act(() => group?.click())
  expect(button('Searched for *.ts')?.getAttribute('aria-expanded')).toBe('false')
  act(() => button('Searched for *.ts')?.click())
  expect(container.textContent).toContain('/work/src/model.ts')
})

it('says a running turn is running in its ink, its live line, and its fold', () => {
  const command = {
    id: 'command-2',
    type: 'command',
    command: 'cat src/c.ts',
    cwd: '/work',
    origin: 'agent',
    actions: [{ type: 'read', command: 'cat src/c.ts', name: 'c.ts', path: 'src/c.ts' }],
    status: 'inProgress',
    output: '',
  } as unknown as AgentItem
  const running: Turn = { id: turnId('turn-3'), items: [command], status: 'inProgress', startedAt: Date.now() - 3000, diff: null } as Turn
  const done: Turn = { ...running, id: turnId('turn-4'), status: 'completed', durationMs: 3000, items: [{ ...command, status: 'completed' } as unknown as AgentItem] }
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  // The label composes the system's own `Text`, so its slot reads `text` like
  // every other one; `data-state` is the header label's own mark.
  const label = () => container.querySelector<HTMLElement>('[data-testid="turn-work"] [data-state]')

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TurnWork turn={running} work={running.items} root="/work" />
      </StoreProvider>,
    )
  })
  expect(label()?.dataset['state']).toBe('running')
  expect(label()?.className).toContain('text-(--hd-secondary-foreground)')
  expect(container.querySelector('[data-testid="turn-work"]')?.hasAttribute('data-running')).toBe(true)
  expect(container.querySelector('[data-slot="turn-work-live"]')?.getAttribute('role')).toBe('status')
  // Open while it runs, and the chevron says so, in the quiet ink: nothing is wrong.
  expect(container.querySelector('[data-slot="disclosure-chevron"]')?.hasAttribute('data-open')).toBe(true)
  expect(container.querySelector('[data-slot="disclosure-chevron"]')?.getAttribute('data-tone')).toBe('neutral')

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TurnWork turn={done} work={done.items} root="/work" />
      </StoreProvider>,
    )
  })
  expect(label()?.dataset['state']).toBe('done')
  // Done keeps the row's own ink, composed rather than left to inherit —
  // the same colour (`--hd-foreground` is the app's own default ink).
  expect(label()?.className).toContain('text-(--hd-foreground)')
  expect(container.querySelector('[data-slot="turn-work-live"]')).toBeNull()
})

it('says Thinking through a silent stretch between steps, and how long once it is long', () => {
  vi.useFakeTimers()
  try {
    const command = {
      id: 'command-9', type: 'command', command: 'ls', cwd: '/work', origin: 'agent',
      actions: [{ type: 'listFiles', command: 'ls', path: '.' }], status: 'completed', output: '',
    } as unknown as AgentItem
    // The step finished and nothing has arrived since: a model at a high
    // effort is thinking, with no text to stream.
    const turn: Turn = { id: turnId('turn-9'), items: [command], status: 'inProgress', startedAt: Date.now(), diff: null } as Turn
    const snapshot = emptySnapshot()
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
    const live = () => container.querySelector('[data-slot="turn-work-live"]')?.textContent
    const trail = () => container.querySelector('[data-mark="turn-work-live-trail"]')?.textContent ?? null
    const draw = (shown: Turn) => act(() => {
      root.render(<StoreProvider store={store}><TurnWork turn={shown} work={shown.items} root="/work" /></StoreProvider>)
    })
    draw(turn)
    expect(live()).toBe('Thinking')
    expect(trail()).toBeNull()
    act(() => { vi.advanceTimersByTime(9_000) })
    expect(trail()).toBeNull()
    act(() => { vi.advanceTimersByTime(3_000) })
    expect(live()).toBe('Thinking')
    expect(trail()).toBe('· 12s')
    // The answer starting to arrive is not thinking: its caret says so.
    const answer = { id: 'answer-9', type: 'assistantMessage', text: 'Here', phase: 'final' } as unknown as AgentItem
    const writing: Turn = { ...turn, items: [command, answer] }
    act(() => {
      root.render(<StoreProvider store={store}><TurnWork turn={writing} work={[command]} root="/work" /></StoreProvider>)
    })
    expect(live()).toBeUndefined()
    // A finished sentence followed by a silent think: once the text has sat
    // still for a few seconds, the line says Thinking again.
    act(() => { vi.advanceTimersByTime(4_000) })
    expect(live()).toBe('Thinking')
    // More text is writing again.
    const more: Turn = { ...turn, items: [command, { ...answer, text: 'Here is more' } as AgentItem] }
    act(() => {
      root.render(<StoreProvider store={store}><TurnWork turn={more} work={[command]} root="/work" /></StoreProvider>)
    })
    expect(live()).toBeUndefined()
    // A message the runtime marked complete is not being written.
    const ended: Turn = { ...turn, items: [command, { ...answer, text: 'Here is more', completedAt: Date.now() } as AgentItem] }
    act(() => {
      root.render(<StoreProvider store={store}><TurnWork turn={ended} work={[command]} root="/work" /></StoreProvider>)
    })
    expect(live()).toBe('Thinking')
  } finally {
    vi.useRealTimers()
  }
})

it('counts a step from when it started, not from when the view opened', () => {
  vi.useFakeTimers()
  try {
    // A conversation opened on a command already five minutes in.
    const running = {
      id: 'command-long', type: 'command', command: 'pnpm test', cwd: '/work', origin: 'agent',
      actions: [{ type: 'unknown', command: 'pnpm test' }], status: 'inProgress', output: '',
      startedAt: Date.now() - 300_000,
    } as unknown as AgentItem
    const turn: Turn = { id: turnId('turn-long'), items: [running], status: 'inProgress', startedAt: Date.now() - 310_000, diff: null } as Turn
    const snapshot = emptySnapshot()
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
    act(() => {
      root.render(<StoreProvider store={store}><TurnWork turn={turn} work={turn.items} root="/work" /></StoreProvider>)
    })
    expect(container.querySelector('[data-mark="turn-work-live-trail"]')?.textContent).toBe('· 5m 0s')
    // A stamp that cannot be an instant (seconds, a sentinel) is not believed:
    // the step counts from first sight instead of reading thousands of hours.
    const odd: Turn = { ...turn, items: [{ ...running, id: 'command-odd', startedAt: 1 } as AgentItem] }
    act(() => {
      root.render(<StoreProvider store={store}><TurnWork turn={odd} work={odd.items} root="/work" /></StoreProvider>)
    })
    expect(container.querySelector('[data-mark="turn-work-live-trail"]')).toBeNull()
    act(() => { vi.advanceTimersByTime(12_000) })
    expect(container.querySelector('[data-mark="turn-work-live-trail"]')?.textContent).toBe('· 12s')
  } finally {
    vi.useRealTimers()
  }
})

it('counts a pause after a streamed answer from the pause, not from the step before it', () => {
  vi.useFakeTimers()
  try {
    // A command that ended five minutes ago, then an answer streamed since.
    const command = {
      id: 'command-old', type: 'command', command: 'ls', cwd: '/work', origin: 'agent',
      actions: [{ type: 'listFiles', command: 'ls', path: '.' }], status: 'completed', output: '',
      startedAt: Date.now() - 301_000, completedAt: Date.now() - 300_000,
    } as unknown as AgentItem
    const answer = { id: 'answer-old', type: 'assistantMessage', text: 'Long answer', phase: 'final' } as unknown as AgentItem
    const turn: Turn = { id: turnId('turn-after'), items: [command, answer], status: 'inProgress', startedAt: Date.now() - 302_000, diff: null } as Turn
    const snapshot = emptySnapshot()
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
    act(() => {
      root.render(<StoreProvider store={store}><TurnWork turn={turn} work={[command]} root="/work" /></StoreProvider>)
    })
    const live = () => container.querySelector('[data-slot="turn-work-live"]')?.textContent
    const trail = () => container.querySelector('[data-mark="turn-work-live-trail"]')?.textContent ?? null
    // The answer stops growing; the pause that follows is new.
    act(() => { vi.advanceTimersByTime(4_000) })
    expect(live()).toBe('Thinking')
    expect(trail()).toBeNull()
    act(() => { vi.advanceTimersByTime(11_000) })
    expect(trail()).toBe('· 11s')
  } finally {
    vi.useRealTimers()
  }
})

it('survives a running turn that ends with nothing to show', () => {
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  const empty: Turn = { id: turnId('turn-empty'), items: [], status: 'inProgress', startedAt: Date.now(), diff: null } as Turn
  const draw = (shown: Turn) => act(() => {
    root.render(<StoreProvider store={store}><TurnWork turn={shown} work={shown.items} root="/work" /></StoreProvider>)
  })
  draw(empty)
  expect(container.querySelector('[data-testid="turn-work"]')).not.toBeNull()
  // The section disappears; every hook still ran in the same order.
  expect(() => draw({ ...empty, status: 'completed' })).not.toThrow()
  expect(container.querySelector('[data-testid="turn-work"]')).toBeNull()
  expect(() => draw(empty)).not.toThrow()
})

it("draws a turn's own ACP plan as a checklist, priority chip included", () => {
  const turn = {
    id: turnId('turn-plan'),
    items: [{ id: 'msg-1', type: 'assistantMessage', text: 'On it.' }],
    status: 'completed',
    plan: [
      { step: 'ship the fix', status: 'inProgress', priority: 'high' },
      { step: 'write the tests', status: 'pending' },
    ],
  } as unknown as Turn
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TurnWork turn={turn} work={turn.items} root="/work" />
      </StoreProvider>,
    )
  })

  // A plan the turn carries is worth opening for by itself, without a click.
  const fold = container.querySelector<HTMLButtonElement>('[data-testid="turn-work"] > button')
  expect(fold?.getAttribute('aria-expanded')).toBe('true')
  expect(container.textContent).toContain('ship the fix')
  expect(container.textContent).toContain('write the tests')
  expect(container.textContent).toContain('high')
})

it('shows the plan once when a turn carries both its own ACP plan and a matching plan tool call', () => {
  const planCall = {
    id: 'call-1',
    type: 'toolCall',
    tool: 'TodoWrite',
    source: { kind: 'builtin' },
    status: 'completed',
    args: { todos: [{ content: 'ship the fix', status: 'in_progress' }, { content: 'write the tests', status: 'pending' }] },
  } as unknown as AgentItem
  const turn = {
    id: turnId('turn-both'),
    items: [planCall],
    status: 'completed',
    plan: [
      { step: 'ship the fix', status: 'inProgress' },
      { step: 'write the tests', status: 'pending' },
    ],
  } as unknown as Turn
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TurnWork turn={turn} work={[planCall]} root="/work" />
      </StoreProvider>,
    )
  })

  const fold = container.querySelector<HTMLButtonElement>('[data-testid="turn-work"] > button')
  // The plan call carries no `description`, so nothing here is a described
  // step and the finished turn folds; open it to see the one list.
  expect(fold?.getAttribute('aria-expanded')).toBe('false')
  act(() => fold?.click())
  // The step row itself folds independently of the turn — opened the same
  // way the first test in this file opens a failed step.
  const step = [...container.querySelectorAll<HTMLButtonElement>('button')].find((entry) =>
    entry.getAttribute('aria-expanded') === 'false',
  )
  if (step) act(() => step.click())

  // One list, not two: the tool call's own describes the plan already, so
  // `turn.plan` does not draw a second copy beside it.
  expect(container.querySelectorAll('ul').length).toBe(1)
  expect(container.textContent?.match(/ship the fix/g)?.length).toBe(1)
})

it('shows the plan even in a turn with nothing else — an agent may send only that', () => {
  const turn = {
    id: turnId('turn-plan-only'),
    items: [],
    status: 'completed',
    plan: [{ step: 'listen', status: 'completed' }],
  } as unknown as Turn
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TurnWork turn={turn} work={[]} root="/work" />
      </StoreProvider>,
    )
  })

  expect(container.querySelector('[data-testid="turn-work"]')).not.toBeNull()
  expect(container.textContent).toContain('listen')
})


it('waits on a command approval and describes running only after it is allowed', () => {
  const command: AgentItem = { id: itemId('waiting-list'), type: 'command', origin: 'agent', command: 'ls -la', cwd: '/work/storefront',
    actions: [{ type: 'listFiles', command: 'ls -la', path: '/work/storefront' }], status: 'inProgress' }
  const turn: Turn = { id: turnId('waiting-turn'), status: 'inProgress', items: [command] }
  const key = sessionKey(runtimeId('fixture'), sessionId('session-one'))
  const snapshot = { ...emptySnapshot(), activeSessionKey: key,
    sessions: new Map([[key, { runtime: runtimeId('fixture'), id: sessionId('session-one'), cwd: '/work/storefront', createdAt: 1, updatedAt: 1,
      status: { type: 'active' as const }, quietSince: 1, itemsLoaded: true, turns: [turn] }]]),
    approvals: [{ key, approval: { id: approvalId('waiting-request'), sessionId: sessionId('session-one'), itemId: command.id, turnId: turn.id,
      requestedAt: 1, type: 'command' as const, command: 'ls -la', cwd: '/work/storefront', actions: [], options: [] } }] }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  const draw = () => act(() => root.render(<StoreProvider store={store}><TurnWork turn={turn} work={[command]} root="/work/storefront" /></StoreProvider>))
  draw()
  // The step says it, once; the line that tells what goes on says nothing, for nothing does.
  expect(container.textContent!.split('Waiting for approval').length).toBe(2)
  expect(container.querySelector('[data-slot="turn-work-live"]')).toBeNull()
  expect(container.textContent).not.toContain('Listing files')
  const fold = container.querySelector<HTMLButtonElement>('[data-testid="turn-work"] > button')!
  for (const expanded of [true, false]) {
    expect(fold.getAttribute('aria-expanded')).toBe(String(expanded))
    expect(container.querySelector('[data-slot="turn-work-live"]')).toBeNull()
    expect(fold.textContent).toContain('Work paused')
    expect(container.querySelector('[data-slot="conversation-quiet"]')).toBeNull()
    if (expanded) act(() => fold.click())
  }
  snapshot.approvals = [{ ...snapshot.approvals[0]!, key: sessionKey(runtimeId('other-fixture'), sessionId('session-one')) }]
  draw()
  expect(container.querySelector('[data-slot="turn-work-live"]')?.textContent).toBe('Listing files')
  expect(container.querySelector('[data-slot="turn-work-live"]')?.hasAttribute('data-settled')).toBe(false)
  expect(container.querySelector('[data-slot="conversation-quiet"]')).not.toBeNull()
  snapshot.approvals = []
  draw()
  expect(container.querySelector('[data-slot="turn-work-live"]')?.textContent).toBe('Listing files')
})


it('leaves a running command to the command strip instead of saying it twice', () => {
  const command: AgentItem = { id: itemId('commit-step'), type: 'command', origin: 'agent', cwd: '/work/storefront',
    command: 'node -p "require(\'./package.json\').version"; git commit -m "Bump"', actions: [], status: 'inProgress' }
  const turn: Turn = { id: turnId('strip-turn'), status: 'inProgress', items: [command] }
  const key = sessionKey(runtimeId('fixture'), sessionId('session-one'))
  const snapshot = { ...emptySnapshot(), activeSessionKey: key,
    sessions: new Map([[key, { runtime: runtimeId('fixture'), id: sessionId('session-one'), cwd: '/work/storefront', createdAt: 1, updatedAt: 1,
      status: { type: 'active' as const }, itemsLoaded: true, turns: [turn] }]]) }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  const draw = (commandStrip: boolean) => act(() => root.render(<StoreProvider store={store}>
    <TurnWork turn={turn} work={[command]} root="/work/storefront" commandStrip={commandStrip} />
  </StoreProvider>))
  const live = () => container.querySelector('[data-slot="turn-work-live"]')
  // Where no strip is drawn, the line still says the command.
  draw(false)
  expect(live()?.textContent).toContain('Running node -p')
  // The strip lists it, with its clock: the line says nothing for it, and
  // its row keeps the output it prints but not its name.
  draw(true)
  expect(live()).toBeNull()
  expect(container.textContent).not.toContain('git commit')
  expect(container.textContent).toContain('Running a command')
  expect(container.querySelector('[data-slot="code-block-command"]')).toBeNull()
  expect(container.querySelector('[data-testid="turn-work"]')?.hasAttribute('data-running')).toBe(true)
  // A command a background task took over is not in the strip, so the line says it.
  const withTask = { ...snapshot, tasks: new Map([[key, [{ id: 'task-1', itemId: command.id, label: 'commit', kind: 'command', state: 'running' }]]]) }
  const taskStore = { subscribe: () => () => {}, getSnapshot: () => withTask } as unknown as AppStore
  act(() => root.render(<StoreProvider store={taskStore}><TurnWork turn={turn} work={[command]} root="/work/storefront" commandStrip /></StoreProvider>))
  expect(live()?.textContent).toContain('Running node -p')
  expect(container.querySelector('[data-slot="code-block-command"]')?.textContent).toContain('git commit')
})

it('an ACP permission waits at its tool row, scoped by runtime', () => {
  const key = sessionKey(runtimeId('fixture'), sessionId('session-one'))
  const tool: AgentItem = { id: itemId('permission-tool'), type: 'toolCall', tool: 'bash', args: {command:'ls -la'},
    source: {kind:'builtin'}, status:'inProgress' } as AgentItem
  const turn: Turn = {id:turnId('permission-turn'),status:'inProgress',startedAt:Date.now()-3000,items:[tool]}
  const snapshot = {...emptySnapshot(), activeSessionKey:key, approvals:[{key, approval:{
    id:approvalId('permission'),type:'permission' as const,summary:'Allow this tool',sessionId:sessionId('session-one'),itemId:tool.id,turnId:turn.id,requestedAt:1,options:[],
  }}]}
  const store = {subscribe:()=>()=>{},getSnapshot:()=>snapshot} as unknown as AppStore
  const draw = () => act(() => root.render(<StoreProvider store={store}><TurnWork turn={turn} work={[tool]} root="/work" /></StoreProvider>))
  draw()
  expect(container.querySelector('[data-slot="turn-work-live"]')).toBeNull()
  expect(container.textContent!.split('Waiting for approval ·').length).toBe(2)
  expect(container.querySelector('[aria-label="Running"]')).toBeNull()
  expect(container.textContent).not.toContain('Working for')
  snapshot.approvals = [{...snapshot.approvals[0]!,key:sessionKey(runtimeId('other-fixture'),sessionId('session-one'))}]
  draw()
  expect(container.textContent).not.toContain('Waiting for approval')
})

it('keeps a successful attempt neutral when one of its commands failed', () => {
  const command = { id: 'retry', type: 'command', command: 'pnpm test', cwd: '/work', origin: 'agent', actions: [], status: 'failed', exitCode: 1, output: 'First run failed' } as unknown as AgentItem
  const turn: Turn = { id: turnId('success'), status: 'completed', durationMs: 42_000, items: [command] }
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><TurnWork turn={turn} work={turn.items} root="/work" /></StoreProvider>))
  const fold = container.querySelector<HTMLButtonElement>('[data-testid="turn-work"] > button')!
  expect(fold.textContent).toContain('Worked for 42s')
  expect(container.textContent).toContain('failed')
  act(() => fold.click())
  expect(fold.textContent).toContain('1 failed')
  expect(container.querySelector('[data-trouble]')).toBeNull()
  expect(fold.querySelector('[data-tone="danger"], [data-tone="warning"]')).toBeNull()
})

it('keeps a watched turn open when it ends with a step that failed, and folds a clean one', () => {
  const search = (status: string) => ({ id: 'search', type: 'command', command: 'rg kite.run MEMORY.md', cwd: '/work', origin: 'agent',
    actions: [{ type: 'search', command: 'rg kite.run MEMORY.md', query: 'kite.run', path: 'MEMORY.md' }], status, exitCode: status === 'failed' ? 2 : 0, output: 'MEMORY.md: No such file' }) as unknown as AgentItem
  const serve = (status: string) => ({ id: 'serve', type: 'command', command: 'npm run dev', cwd: '/work', origin: 'agent', actions: [], status, output: 'ready' }) as unknown as AgentItem
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  const draw = (turn: Turn) => act(() => root.render(<StoreProvider store={store}><TurnWork turn={turn} work={turn.items} root="/work" /></StoreProvider>))
  const fold = () => container.querySelector<HTMLButtonElement>('[data-testid="turn-work"] > button')
  const watch = (id: string, searched: string) => {
    draw({ id: turnId(id), status: 'inProgress', startedAt: Date.now() - 9_000, items: [search(searched), serve('inProgress')] } as Turn)
    expect(fold()?.getAttribute('aria-expanded')).toBe('true')
    draw({ id: turnId(id), status: 'completed', durationMs: 13_000, items: [search(searched), serve('completed')] })
  }
  // The failure the person saw happen stays on screen as the turn ends.
  watch('watched-failure', 'failed')
  expect(fold()?.getAttribute('aria-expanded')).toBe('true')
  expect(container.textContent).toContain('Searched for kite.run in MEMORY.md')
  // Its own chevron still closes it.
  act(() => fold()?.click())
  expect(fold()?.getAttribute('aria-expanded')).toBe('false')
  expect(fold()?.textContent).toContain('· 1 failed')

  act(() => root.unmount())
  root = createRoot(container)
  // A turn whose work went well folds, as it always has.
  watch('watched-clean', 'completed')
  expect(fold()?.getAttribute('aria-expanded')).toBe('false')
})

describe('a turn of described steps', () => {
  const shell = (id: string, description: string, extra: Record<string, unknown> = {}): AgentItem =>
    ({ id, type: 'toolCall', tool: 'Bash', source: { kind: 'builtin' }, status: 'completed', args: { command: 'npm test', description }, ...extra }) as unknown as AgentItem
  const sentences = ['Run the tests', 'Check the cart module', 'Read the total rule', 'Run the tests again', 'Run only the cart tests', 'Run the whole suite']
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  const draw = (turn: Turn) =>
    act(() => root.render(<StoreProvider store={store}><TurnWork turn={turn} work={turn.items} root="/shop" /></StoreProvider>))
  const fold = () => container.querySelector<HTMLButtonElement>('[data-testid="turn-work"] > button')
  const long = (): Turn => ({ id: turnId('long'), status: 'completed', durationMs: 74_000, items: sentences.map((sentence, index) => shell(`s${index}`, sentence)) })

  it('folds a long finished one to a tally, and opening it shows every sentence', () => {
    draw(long())
    expect(fold()?.getAttribute('aria-expanded')).toBe('false')
    expect(fold()?.textContent).toContain('Worked for 1m 14s')
    expect(fold()?.textContent).toContain('· ran 6 commands')
    // Folded, no sentence is on screen: not as rows, not joined on the line.
    for (const sentence of sentences) expect(container.textContent).not.toContain(sentence)

    act(() => fold()?.click())
    expect(fold()?.getAttribute('aria-expanded')).toBe('true')
    for (const sentence of sentences) expect(container.textContent).toContain(sentence)
    // Open, the rows say it; the receipt does not repeat them above.
    expect(fold()?.textContent).not.toContain('ran 6 commands')

    // The choice is remembered across a redraw of the same turn.
    draw(long())
    expect(fold()?.getAttribute('aria-expanded')).toBe('true')
    act(() => fold()?.click())
    draw(long())
    expect(fold()?.getAttribute('aria-expanded')).toBe('false')
  })

  it('lets a short finished one stand, one line per sentence', () => {
    const turn: Turn = { id: turnId('short'), status: 'completed', durationMs: 9_000, items: [shell('a', 'Run the cart tests'), shell('b', 'Read the failing case')] }
    draw(turn)
    expect(fold()?.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('Run the cart tests')
    expect(container.textContent).toContain('Read the failing case')
  })

  it('shows a long running one step by step', () => {
    const items = sentences.map((sentence, index) => shell(`s${index}`, sentence, index === sentences.length - 1 ? { status: 'inProgress' } : {}))
    draw({ id: turnId('running'), status: 'inProgress', startedAt: Date.now() - 20_000, items } as Turn)
    expect(fold()?.getAttribute('aria-expanded')).toBe('true')
    for (const sentence of sentences.slice(0, -1)) expect(container.textContent).toContain(sentence)
  })

  it('opens a long one with a failed step, even on a fresh read, and keeps the count when folded', () => {
    const items = [
      ...sentences.map((sentence, index) => shell(`s${index}`, sentence)),
      shell('f', 'Run the tests once more', { result: [{ type: 'json', value: { commandLine: 'npm test', combinedOutput: '1 failing', exitCode: 1 } }] }),
    ]
    draw({ id: turnId('failing'), status: 'completed', durationMs: 74_000, items })
    expect(fold()?.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('Run the tests once more')
    act(() => fold()?.click())
    expect(fold()?.getAttribute('aria-expanded')).toBe('false')
    expect(fold()?.textContent).toContain('· 1 failed')
    expect(container.textContent).not.toContain('Run the tests once more')
  })

  it('opens a long failed one too, keeping its trouble ink, and its failed count on the folded line', () => {
    const items = [
      ...sentences.map((sentence, index) => shell(`s${index}`, sentence)),
      shell('f', 'Run the tests once more', { status: 'failed', result: [{ type: 'json', value: { commandLine: 'npm test', combinedOutput: '1 failing', exitCode: 1 } }] }),
    ]
    draw({ id: turnId('failed-turn'), status: 'failed', durationMs: 74_000, items })
    expect(fold()?.getAttribute('aria-expanded')).toBe('true')
    act(() => fold()?.click())
    expect(fold()?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-testid="turn-work"]')?.hasAttribute('data-trouble')).toBe(true)
    expect(container.querySelector<HTMLElement>('[data-testid="turn-work"] [data-state]')?.dataset['state']).toBe('trouble')
    expect(container.querySelector('[data-slot="disclosure-chevron"]')?.getAttribute('data-tone')).toBe('warning')
    expect(fold()?.textContent).toContain('· ran 7 commands')
    expect(fold()?.textContent).toContain('· 1 failed')
  })

  it('folds a long turn the person watched once it finishes, as a templated turn does', () => {
    const running = (): Turn => ({
      id: turnId('watched'), status: 'inProgress', startedAt: Date.now() - 20_000,
      items: sentences.map((sentence, index) => shell(`s${index}`, sentence, index === sentences.length - 1 ? { status: 'inProgress' } : {})),
    } as Turn)
    const finished = (): Turn => ({ id: turnId('watched'), status: 'completed', durationMs: 74_000, items: sentences.map((sentence, index) => shell(`s${index}`, sentence)) })
    draw(running())
    expect(fold()?.getAttribute('aria-expanded')).toBe('true')
    draw(finished())
    // Never touched: it takes the posture its steps earn, and the answer is
    // what the person came back for.
    expect(fold()?.getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps a focused command mounted as the turn finishes without scrolling', () => {
    const running: Turn = {
      id: turnId('long'), status: 'inProgress', startedAt: Date.now() - 20_000,
      items: sentences.map((sentence, index) => shell(`s${index}`, sentence, index === sentences.length - 1 ? { status: 'inProgress' } : {})),
    }
    draw(running)
    const step = container.querySelector<HTMLButtonElement>('[data-slot="turn-work-body"] button')!
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
      step.focus()
    })
    expect(document.activeElement).toBe(step)
    draw(long())
    expect(fold()?.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(step)
  })

  it('keeps a long turn open as it finishes when the person scrolled back and is reading it', () => {
    const running = (): Turn => ({
      id: turnId('read'), status: 'inProgress', startedAt: Date.now() - 20_000,
      items: sentences.map((sentence, index) => shell(`s${index}`, sentence, index === sentences.length - 1 ? { status: 'inProgress' } : {})),
    } as Turn)
    const finished = (): Turn => ({ id: turnId('read'), status: 'completed', durationMs: 74_000, items: sentences.map((sentence, index) => shell(`s${index}`, sentence)) })
    const scroll = (turn: Turn) =>
      act(() => root.render(<StoreProvider store={store}><div data-live-transcript=""><TurnWork turn={turn} work={turn.items} root="/shop" /></div></StoreProvider>))
    scroll(running())
    const scroller = container.querySelector<HTMLElement>('[data-live-transcript]')!
    // Scrolled back from the end, with the turn in view.
    Object.defineProperties(scroller, { scrollHeight: { value: 4000 }, scrollTop: { value: 1000 }, clientHeight: { value: 800 } })
    scroller.getBoundingClientRect = () => ({ top: 0, bottom: 800, left: 0, right: 600, width: 600, height: 800, x: 0, y: 0, toJSON: () => ({}) })
    container.querySelector<HTMLElement>('[data-testid="turn-work"]')!.getBoundingClientRect =
      () => ({ top: 200, bottom: 700, left: 0, right: 600, width: 600, height: 500, x: 0, y: 200, toJSON: () => ({}) })
    scroll(finished())
    expect(fold()?.getAttribute('aria-expanded')).toBe('true')
    for (const sentence of sentences) expect(container.textContent).toContain(sentence)
  })

  it('keeps a long turn open after it finishes when it was opened by hand while running', () => {
    const running: Turn = {
      id: turnId('held'), status: 'inProgress', startedAt: Date.now() - 20_000,
      items: sentences.map((sentence, index) => shell(`s${index}`, sentence, index === sentences.length - 1 ? { status: 'inProgress' } : {})),
    } as Turn
    draw(running)
    // Open while it runs; closing and opening it again is the person's choice.
    act(() => fold()?.click())
    expect(fold()?.getAttribute('aria-expanded')).toBe('false')
    act(() => fold()?.click())
    expect(fold()?.getAttribute('aria-expanded')).toBe('true')
    draw({ id: turnId('held'), status: 'completed', durationMs: 74_000, items: sentences.map((sentence, index) => shell(`s${index}`, sentence)) })
    expect(fold()?.getAttribute('aria-expanded')).toBe('true')
    for (const sentence of sentences) expect(container.textContent).toContain(sentence)
  })

  it('opened, draws described steps standing and the templated steps between them as a group', () => {
    const read = (id: string, path: string): AgentItem =>
      ({ id, type: 'toolCall', tool: 'Read', source: { kind: 'builtin' }, status: 'completed', args: { file_path: `/shop/${path}` } }) as unknown as AgentItem
    const items = [
      shell('s0', 'Run the tests'),
      read('r1', 'src/cart.js'),
      read('r2', 'src/prices.js'),
      read('r3', 'test/cart.test.js'),
      shell('s1', 'Check the total for the failing case'),
      shell('s2', 'Run the cart tests'),
      shell('s3', 'Run the whole suite'),
    ]
    draw({ id: turnId('mixed'), status: 'completed', durationMs: 74_000, items })
    expect(fold()?.getAttribute('aria-expanded')).toBe('false')
    expect(fold()?.textContent).toContain('· ran 4 commands, read 3 files')
    act(() => fold()?.click())
    for (const sentence of ['Run the tests', 'Check the total for the failing case', 'Run the cart tests', 'Run the whole suite']) {
      expect(container.textContent).toContain(sentence)
    }
    // The three reads between the sentences fold into one group, closed.
    const group = [...container.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === 'Read 3 files')
    expect(group?.getAttribute('aria-expanded')).toBe('false')
  })

  it('opens a long turn that carries its own plan, as any turn with a plan opens', () => {
    const turn = {
      id: turnId('planned'), status: 'completed', durationMs: 74_000,
      items: sentences.slice(0, 4).map((sentence, index) => shell(`s${index}`, sentence)),
      plan: [{ step: 'Fix the cart total', status: 'completed' }],
    } as unknown as Turn
    draw(turn)
    expect(fold()?.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('Fix the cart total')
  })
})

it('shows the quiet line by the live line and addresses both actions to the newest segment', () => {
  vi.spyOn(Date, 'now').mockReturnValue(13 * 60_000)
  try {
    const runtime = runtimeId('fixture'), next = runtimeId('second-fixture')
    const first = sessionId('first'), last = sessionId('last')
    const rootKey = sessionKey(runtime, first), activeKey = sessionKey(next, last)
    const lineage = { conversationId: 'linked', segments: [{ runtime, sessionId: first }, { runtime: next, sessionId: last }] }
    const turn: Turn = { id: turnId('working'), status: 'inProgress', items: [] }
    const row = { runtime: next, id: last, cwd: '/work', createdAt: 1, updatedAt: 1, status: { type: 'active' }, quietSince: 60_000 } as const
    const snapshot = { ...emptySnapshot(), activeSessionKey: activeKey,
      conversationLineages: new Map([[rootKey, lineage], [activeKey, lineage]]), historyIdentity: [row],
      sessions: new Map([[activeKey, { ...row, itemsLoaded: true, turns: [turn] }]]) }
    const interrupt = vi.fn(), keepWaiting = vi.fn()
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, interrupt, keepWaiting } as unknown as AppStore
    const draw = (value: Turn) => act(() => root.render(<StoreProvider store={store}><TurnWork turn={value} work={[]} root="/work" /></StoreProvider>))
    draw(turn)
    const line = container.querySelector('[data-slot="conversation-quiet"]')
    expect(line?.textContent).toContain('No activity for 12 min.')
    expect(container.textContent).toContain('Thinking')
    const buttons = [...line!.querySelectorAll('button')]
    act(() => buttons.find(button => button.textContent === 'Stop')!.click())
    act(() => buttons.find(button => button.textContent === 'Keep waiting')!.click())
    expect(interrupt).toHaveBeenCalledExactlyOnceWith(activeKey, 'working')
    expect(keepWaiting).toHaveBeenCalledExactlyOnceWith(activeKey, 60_000)
    draw({ ...turn, status: 'completed' })
    expect(container.querySelector('[data-slot="conversation-quiet"]')).toBeNull()
  } finally {
    vi.restoreAllMocks()
  }
})

it('shows the waiting site without the internal tool or input fields', () => {
  const key = sessionKey('fixture', 'session-one')
  const networkAccess = { host: 'example.com' }
  const tool: AgentItem = { id: itemId('site'), type: 'toolCall', tool: 'SandboxNetworkAccess', args: networkAccess,
    source: { kind: 'builtin' }, status: 'inProgress', networkAccess }
  const turn: Turn = { id: turnId('site-turn'), status: 'inProgress', items: [tool] }
  const snapshot = { ...emptySnapshot(), activeSessionKey: key, approvals: [{ key, approval: {
    id: approvalId('ask'), type: 'permission', summary: 'Access example.com', sessionId: sessionId('session-one'),
    itemId: tool.id, turnId: turn.id, requestedAt: 1, options: [], networkAccess,
  } }] }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><TurnWork turn={turn} work={[tool]} root="/work" /></StoreProvider>))
  expect(container.textContent).toContain('Waiting for approval · Access example.com')
  expect(container.textContent).not.toMatch(/SandboxNetworkAccess|host/)
})
