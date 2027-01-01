import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { turnId, wrapContext, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { Trajectory, trajectoryElapsed, trajectorySpend, trajectorySummary } from './Trajectory'
import styles from './Trajectory.module.css'
import sheet from './Trajectory.module.css?raw'

/**
 * The trajectory ledger, as a reader meets it.
 *
 * Each claim here is one the panel once got wrong: roles in capitals, labels
 * cut at a character count with no ellipsis, a turn heading that scrolled
 * away with its rows, and the wire's own spelling of a turn's state and of
 * the kinds it had no word for.
 */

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

const item = (id: string, rest: Record<string, unknown>): AgentItem => ({ id, ...rest }) as unknown as AgentItem

const LONG =
  'The worktree list is showing branches that were deleted on the remote. Can you find where we read them and only keep the ones that still resolve?'

/* The headline left the overview's group line (the card's head says the elapsed time); it is still the footer's reading. */
let lastFoot = vi.fn()
const headline = (): string => lastFoot.mock.lastCall?.[1] ?? ''
const render = async (turns: readonly Turn[], query = '', timedOnly = false, onFoot = vi.fn()) => {
  lastFoot = onFoot
  const session = { id: 's1', cwd: '/work/storefront', turns, usage: null } as unknown as Session
  const snapshot = {
    ...emptySnapshot(),
    activeSessionKey: 'k1',
    sessions: new Map([['k1', session]]),
  } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <Trajectory query={query} timedOnly={timedOnly} onFoot={onFoot} />
      </StoreProvider>,
    )
  })
}

const TURN = {
  id: turnId('t1'),
  status: 'inProgress',
  diff: null,
  items: [
    item('i1', { type: 'userMessage', content: [{ type: 'text', text: LONG }] }),
    item('i2', { type: 'command', command: 'git worktree list --porcelain', status: 'completed', durationMs: 1400, actions: [] }),
    item('i3', { type: 'subagent', action: 'spawn', status: 'completed', prompt: null, members: [{ sessionId: 'c1', nickname: 'Reviewer' }] }),
    item('i4', {
      type: 'publication',
      reference: { kind: 'pullRequest', action: 'opened', repo: 'o/r', number: 12, url: 'https://example.com/12', via: 'gh', state: 'open', title: 'Retry on 502' },
    }),
  ],
} as unknown as Turn

const rows = (): HTMLElement[] => [...container.querySelectorAll<HTMLElement>('[data-slot="inspector-row"]')]
const leads = (): string[] => rows().map((row) => row.querySelector('[data-slot="inspector-row-mark"] > [title]')?.getAttribute('title') ?? '')

it('keeps the folded card summary to elapsed time and the largest measured kind', () => {
  const turn = { ...TURN, status: 'completed', durationMs: 6 * 60_000, items: [
    item('command-time', { type: 'command', command: 'test', durationMs: 60_000 }),
    item('tool-time', { type: 'toolCall', tool: 'read', durationMs: 30_000 }),
  ] } as unknown as Turn
  expect(trajectorySummary([turn])).toBe('6m · 1m in commands')
  expect(trajectoryElapsed([turn])).toBe('6m')
})

it('folds to the elapsed time alone, which fits where the phrase was cut', () => {
  const untimed = { ...TURN, status: 'completed', durationMs: 2 * 60_000, items: [
    item('untimed-tool', { type: 'toolCall', tool: 'read' }),
  ] } as unknown as Turn
  expect(trajectoryElapsed([untimed])).toBe('2m')
  expect(trajectorySummary([untimed])).toBe('2m · no measured steps')
  expect(trajectoryElapsed([])).toBe('')
})

it('leaves the footer empty when the current filter has no steps', async () => {
  const onFoot = vi.fn()
  await render([TURN], 'no matching step', false, onFoot)
  expect(onFoot).toHaveBeenLastCalledWith('', '')
})

it('says who produced each step with a glyph whose title and spoken word are in sentence case', async () => {
  await render([TURN])
  expect(leads()).toEqual(['You', 'Shell', 'Sub-agent', 'Post'])
  const inks = [...container.querySelectorAll<HTMLElement>('[data-slot="inspector-row-mark"] > [title]')].map(one => [one.dataset['kind'], one.className.match(/text-\(--hd-[a-z-]+\)/)?.[0]])
  expect(inks[0]).toEqual(['userMessage', 'text-(--hd-secondary-foreground)'])
  expect(inks[1]).toEqual(['command', 'text-(--hd-tint-orange-ink)'])
  for (const row of rows()) {
    const mark = row.firstElementChild as HTMLElement
    expect(mark.dataset['slot']).toBe('inspector-row-mark')
    expect(mark.querySelector('svg')).not.toBeNull()
    expect(mark.querySelector(':scope > [title] > .sr-only')?.textContent).toBe(mark.querySelector(':scope > [title]')?.getAttribute('title'))
    // The glyph wears its kind's colour, which is what ties a row to its segment of the time bar.
    expect(mark.querySelector(':scope > [title]')?.className).toMatch(/text-\(--hd-/)
    // Nothing in the row sets its words in capitals, however it is spelled.
    expect(row.querySelectorAll('[class*="uppercase"]')).toHaveLength(0)
  }
})

it('keeps a message whole and allows the sentence to wrap instead of ellipsising it', async () => {
  await render([TURN])
  const label = rows()[0]?.querySelector(`.${styles.label}`)
  expect(label?.textContent).toBe(LONG)
  expect(sheet).toMatch(/\.messageLabel\s*\{[^}]*-webkit-line-clamp:\s*2/s)
  expect(sheet).not.toMatch(/\.messageLabel\s*\{[^}]*text-overflow:\s*ellipsis/s)
  expect(rows()[0]?.getAttribute('title')).toBe(LONG)
})

it('uses summed turn wall time and shows the waiting remainder beside measured commands', async () => {
  const timed = {
    ...TURN,
    status: 'completed',
    durationMs: 60 * 60_000,
    items: [
      item('command-1', { type: 'command', command: 'first', durationMs: 20 * 60_000 }),
      item('command-2', { type: 'command', command: 'second', durationMs: 16 * 60_000 }),
    ],
  } as unknown as Turn
  const onFoot = vi.fn()
  await render([timed], '', false, onFoot)
  const overview = container.querySelector('[aria-label="Where the time went"]')
  expect(headline()).toBe('60m · 36m in commands')
  // The overview says what was measured; the wall time is the card head's and the footer's.
  expect(overview?.textContent).not.toContain('60m · 36m in commands')
  expect(overview?.textContent).toContain('Where the time went36m in commands')
  expect(overview?.textContent).toContain('Model and waiting24m')
  const parts = [...(overview?.querySelectorAll<HTMLElement>('[data-slot="progress-stack-part"]') ?? [])]
  expect(parts.map((part) => part.style.width)).toEqual(['60%', '40%'])
  expect(onFoot).toHaveBeenLastCalledWith('2 steps', '60m · 36m in commands')
})

it('caps measured time at wall time and names overlapping measurements in the title', async () => {
  const timed = {
    ...TURN,
    status: 'completed',
    durationMs: 30 * 60_000,
    items: [item('command-1', { type: 'command', command: 'long', durationMs: 45 * 60_000 })],
  } as unknown as Turn
  const onFoot = vi.fn()
  await render([timed], '', false, onFoot)
  const overview = container.querySelector('[aria-label="Where the time went"]')
  expect(headline()).toBe('30m · 30m in commands')
  expect(overview?.textContent).not.toContain('30m · 30m in commands')
  expect(overview?.textContent).not.toContain('Model and waiting')
  expect(overview?.querySelector('[data-slot="progress-stack"]')?.getAttribute('title')).toMatch(/overlap/i)
  expect(onFoot).toHaveBeenLastCalledWith('1 step', '30m · 30m in commands')
})

it('caps overlap independently for completed turns with different overlap ratios', async () => {
  const first = {
    ...TURN,
    id: turnId('first-overlap'),
    status: 'completed',
    durationMs: 10 * 60_000,
    items: [item('first-command', { type: 'command', command: 'first', durationMs: 20 * 60_000 })],
  } as unknown as Turn
  const second = {
    ...TURN,
    id: turnId('second-overlap'),
    status: 'completed',
    durationMs: 20 * 60_000,
    items: [item('second-command', { type: 'command', command: 'second', durationMs: 30 * 60_000 })],
  } as unknown as Turn
  await render([first, second])
  const overview = container.querySelector('[aria-label="Where the time went"]')
  expect(headline()).toBe('30m · 30m in commands')
  expect(overview?.textContent).not.toContain('30m · 30m in commands')
  expect(overview?.querySelector('[data-slot="progress-stack"]')?.getAttribute('title')).toMatch(/overlap/i)
})

it('keeps the item-based measured summary when turn wall time is unavailable', async () => {
  const timed = {
    ...TURN,
    items: [item('command-1', { type: 'command', command: 'first', durationMs: 36 * 60_000 })],
  } as unknown as Turn
  const onFoot = vi.fn()
  await render([timed], '', false, onFoot)
  expect(container.querySelector('[aria-label="Where the time went"]')).toBeNull()
  expect(onFoot).toHaveBeenLastCalledWith('1 step', '')
})

it('draws no time bar when an ACP turn measured none of its steps, leaving its wall time on the turn line', async () => {
  // ACP tool updates carry status, not item durationMs; the turn has its own
  // wall clock duration from send() through completion.
  const acpTurn = {
    ...TURN,
    status: 'completed',
    durationMs: 10 * 60_000,
    items: [
      item('acp-user', { type: 'userMessage', content: [{ type: 'text', text: 'inspect this issue' }] }),
      item('acp-tool', { type: 'toolCall', tool: 'Read', source: { kind: 'builtin' }, status: 'completed', args: {} }),
    ],
  } as unknown as Turn
  await render([acpTurn])
  expect(container.querySelector('[aria-label="Where the time went"]')).toBeNull()
  expect(container.querySelector('[data-slot="inspector-group"][data-sticky]')?.textContent).toContain('10m')
})

it('reads a user step without its Markdown markers', async () => {
  await render([{ ...TURN, items: [item('md-user', { type: 'userMessage', content: [{ type: 'text', text: '# Fix **urgent** retries' }] })] } as unknown as Turn])
  const text = container.textContent ?? ''
  expect(text).toContain('Fix urgent retries')
  expect(text).not.toContain('**')
})

it('keeps model and waiting as the remainder when every timeable step was timed', async () => {
  const acpTurn = {
    ...TURN,
    status: 'completed',
    durationMs: 10 * 60_000,
    items: [
      item('timed-tool', { type: 'toolCall', tool: 'Read', source: { kind: 'builtin' }, status: 'completed', durationMs: 2 * 60_000 }),
    ],
  } as unknown as Turn
  await render([acpTurn])
  const overview = container.querySelector('[aria-label="Where the time went"]')
  expect(overview?.textContent).toContain('Model and waiting8m')
  expect(overview?.textContent).not.toContain('Not measured')
})

it('keeps a running turn out of both sides of the time reconciliation', async () => {
  const completed = {
    ...TURN,
    status: 'completed',
    durationMs: 60 * 60_000,
    items: [item('done-command', { type: 'command', command: 'completed', durationMs: 20 * 60_000 })],
  } as unknown as Turn
  const running = {
    ...TURN,
    id: turnId('running'),
    status: 'inProgress',
    durationMs: 8 * 60_000,
    items: [item('running-command', { type: 'command', command: 'still running', durationMs: 8 * 60_000 })],
  } as unknown as Turn
  await render([completed, running])
  const overview = container.querySelector('[aria-label="Where the time went"]')
  expect(headline()).toBe('60m · 20m in commands')
  expect(overview?.textContent).not.toContain('60m · 20m in commands')
  expect(overview?.textContent).toContain('Model and waiting40m')
  expect(overview?.textContent).not.toContain('68m')
})

it('shows the first line of an ACP thought body, and folds only empty thoughts', async () => {
  const acpThought = item('acp-thought', {
    type: 'reasoning', summary: [], content: ['Considering the failing branch.\nSecond private line.'],
  })
  const emptyThought = item('acp-empty-thought', { type: 'reasoning', summary: [], content: [] })
  await render([{ ...TURN, items: [acpThought, emptyThought] } as unknown as Turn])
  expect(rows().map((row) => row.textContent)).toEqual([
    'ThinkingConsidering the failing branch.',
    'Thinking1 step, no summary given',
  ])
})

it('folds consecutive reasoning without summaries, while summary rows break the fold', async () => {
  const reasoning = (id: string, summary: string[] = [], durationMs?: number) => item(id, {
    type: 'reasoning', summary, content: [], ...(durationMs === undefined ? {} : { durationMs }),
  })
  const turn = { ...TURN, items: [
    reasoning('r1', [], 100), reasoning('r2', [], 200), reasoning('r3', []),
    reasoning('r4', [' ', 'Useful summary']), reasoning('r5', []), reasoning('r6', []),
  ] } as unknown as Turn
  await render([turn])
  expect(leads()).toEqual(['Thinking', 'Thinking', 'Thinking'])
  expect(rows().map((row) => row.textContent)).toEqual([
    'Thinking3 steps, no summary given300ms',
    'ThinkingUseful summary',
    'Thinking2 steps, no summary given',
  ])
})

it('filters and times folded reasoning rows while the footer counts their real items', async () => {
  const turn = { ...TURN, items: [
    item('r1', { type: 'reasoning', summary: [], content: [], durationMs: 100 }),
    item('r2', { type: 'reasoning', summary: [], content: [], durationMs: 200 }),
    item('r3', { type: 'command', command: 'other', durationMs: 10 }),
  ] } as unknown as Turn
  const onFoot = vi.fn()
  await render([turn], 'no summary', true, onFoot)
  expect(rows()).toHaveLength(1)
  expect(rows()[0]?.textContent).toContain('2 steps, no summary given')
  expect(onFoot).toHaveBeenLastCalledWith('2 steps', '')
})

it('keeps each turn heading on the panel while its rows scroll, with its state in words', async () => {
  await render([TURN, { ...TURN, id: turnId('t2'), status: 'interrupted' } as Turn])
  const heads = [...container.querySelectorAll<HTMLElement>('[data-slot="inspector-group"][data-sticky]')]
  expect(heads.map((head) => head.textContent)).toEqual(['Turn 1running', 'Turn 2stopped'])
  expect(container.textContent).not.toContain('inProgress')
  expect(container.textContent).not.toContain('interrupted')
})

it('names a sub-agent and a publication in words, not by their wire type', async () => {
  await render([TURN])
  const titles = rows().map((row) => row.getAttribute('title'))
  expect(titles[2]).toBe('Handed to Reviewer')
  expect(titles[3]).toBe('Opened a pull request #12 · Retry on 502')
  expect(container.textContent).not.toMatch(/\bsubagent\b|\bpublication\b|\bspawn\b/)
})

it('finds a step by the role a reader sees, in any case', async () => {
  await render([TURN], 'SHELL')
  expect(leads()).toEqual(['Shell'])
})

it('strips shared context envelopes from user labels across runtime transcripts', async () => {
  const turn = {
    ...TURN,
    items: [item('wrapped-user', {
      type: 'userMessage',
      content: [{ type: 'text', text: `${wrapContext('Git', 'On branch main')}\n\nFix the stale branch filter.` }],
    })],
  } as unknown as Turn
  await render([turn])
  expect(rows()[0]?.textContent).toContain('Fix the stale branch filter.')
  expect(rows()[0]?.textContent).not.toContain('<context source=')
  expect(rows()[0]?.getAttribute('title')).toBe('Fix the stale branch filter.')
})

it('keeps a recorded lookalike in the person’s trajectory label', async () => {
  const raw = `${wrapContext('Git', 'my words')}\n\nExplain it`
  await render([{ ...TURN, items: [item('forged-user', { type: 'userMessage',
    content: [{ type: 'text', text: raw, deskContext: { prefixLength: 0 } }],
  })] } as unknown as Turn])
  expect(rows()[0]?.getAttribute('title')).toBe(raw)
})


it('names the runtime in an ordinary conversation with no steps yet', async () => {
  await render([])
  expect(container.textContent).toContain('runtime took, and where the time went.')
})

it('attributes an ordinary conversation’s answer to its runtime', async () => {
  await render([{ ...TURN, items: [item('answer', { type: 'assistantMessage', text: 'Ready to review.' })] }])
  expect(leads()).toEqual(['Runtime'])
})


it('labels a branch publication with its address', async () => {
  await render([{ ...TURN, items: [item('branch', { type: 'publication', reference: {
    kind: 'branch', action: 'opened', repo: 'acme/widgets', ref: 'feature/widgets', title: 'feature/widgets',
  } })] } as unknown as Turn])
  expect(rows()[0]?.getAttribute('title')).toContain('acme/widgets feature/widgets')
  expect(container.textContent).not.toContain('#undefined')
})

it('labels a carry-on marker with both sides, as the transcript says it', async () => {
  await render([{ ...TURN, items: [item('carry', { type: 'carryOn', phase: 'switched', cause: 'credits',
    from: { name: 'Codex', account: 'work' }, to: { name: 'Codex', account: 'personal' } })] } as unknown as Turn])
  expect(rows()[0]?.getAttribute('title')).toContain('Switched from Codex · work to Codex · personal')
  expect(leads()).toEqual(['System'])
})

it('strips terminal controls from a carry-on label', async () => {
  await render([{ ...TURN, items: [item('carry', { type: 'carryOn', phase: 'left', cause: 'credits',
    from: { name: 'Codex', account: 'work' }, to: { name: '\x1b[31mClaude Code\x1b[0m', model: 'Opus\x07' } })] } as unknown as Turn])
  const title = rows()[0]?.getAttribute('title') ?? ''
  expect(title).toContain('Continued in a new conversation with Claude Code · Opus')
  expect(title).not.toMatch(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/)
  expect(container.textContent).not.toContain('[31m')
})

// UX round 12-15: three attempts at one prompt compared on 9.5s, 13.8s and
// 18.9s, with no spend beside any of them and no word on why.
it('says what the conversation spent beside its time, or that the runtime did not report it', async () => {
  const done = { ...TURN, status: 'completed', durationMs: 9_500, items: [item('u', { type: 'userMessage', content: [{ type: 'text', text: 'Read it' }] })] } as unknown as Turn
  const usage = (extra: Record<string, unknown> = {}) => ({ total: { totalTokens: 42_300, inputTokens: 40_000, cachedInputTokens: 0, outputTokens: 2_300, reasoningOutputTokens: 0 }, ...extra })
  expect(trajectorySpend({ turns: [done], usage: usage({ cost: { amount: 0.1234, currency: 'USD' } }) } as never))
    .toEqual({ short: '$0.123', words: '42.3K tokens · $0.123' })
  const zero = { amount: 0, currency: 'USD' }
  expect(trajectorySpend({ turns: [done], usage: usage({ cost: zero }) } as never))
    .toEqual({ short: 'Free', words: '42.3K tokens · free' })
  expect(trajectorySpend({ turns: [done], usage: usage({ cost: zero, total: { totalTokens: 0 } }) } as never))
    .toEqual({ short: null, words: 'tokens not reported · cost not reported' })
  expect(trajectorySpend({ turns: [done], usage: usage() } as never)).toEqual({ short: null, words: '42.3K tokens · cost not reported' })
  expect(trajectorySpend({ turns: [done], usage: null } as never).words).toBe('tokens not reported · cost not reported')
  expect(trajectorySpend({ turns: [{ ...done, status: 'inProgress' }], usage: usage({ cost: { amount: 2, currency: 'USD' } }) } as never).short).toBe('$2.00 so far')

  await render([done])
  const spent = [...container.querySelectorAll('[data-slot="inspector-group"]')].find(group => group.textContent?.startsWith('Spent'))
  expect(spent?.textContent).toBe('Spenttokens not reported · cost not reported')
})

it('shows the time without a connection as its own part, apart from the model and waiting', async () => {
  const T0 = Date.UTC(2026, 11, 30, 12)
  const answer = item('a', { type: 'assistantMessage', text: 'Done.', startedAt: T0 + 30_000, durationMs: 270_000 })
  const offline = {
    id: turnId('t1'), status: 'completed', diff: null, startedAt: T0, completedAt: T0 + 360_000, durationMs: 360_000,
    connectionGaps: [{ wentAt: T0 + 60_000, backAt: T0 + 300_000 }], items: [answer],
  } as unknown as Turn
  await render([offline])
  const bar = container.querySelector('[aria-label="Time by kind of step"]')!
  expect(bar.textContent).toContain('No connection')
  expect(bar.textContent).toContain('4m')
  // Of 4m 30s the answer was open, 4m were the wait: 30s of response, and the rest of the 2m is the model and waiting.
  // Its own row says the same 30s as the key.
  expect(rows()[0]!.textContent).toContain('30.0s')
  expect(headline()).toBe('6m · 30.0s in responses')
})
