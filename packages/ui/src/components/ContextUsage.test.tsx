import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionKey, type RuntimeInfo, type Session, type SessionUsage } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { formatReset } from '../lib/limits'
import { formatResetCountdown } from '../lib/usage'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { ContextUsage } from './ContextUsage'
import { HOVER_CARD_OPEN_DELAY } from '../design/ui/hover-card'

const toolbarStep = vi.hoisted(() => ({ folded: false, tight: false }))
vi.mock('./ComposerControls', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ComposerControls')>()),
  useNarrowToolbar: () => ({ ref: () => {}, ...toolbarStep }),
}))

/**
 * The ring's contract, through the DOM: absent until the runtime has said
 * anything, a fill only from `contextUsed / contextWindow`, a dashed ring
 * and a sentence in the agent's name when there is no window, and a panel
 * whose rows come from the session and the active runtime's limits alone.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  toolbarStep.folded = false
  toolbarStep.tight = false
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

const runtime = (id: string, name: string, metered: boolean): RuntimeInfo =>
  ({
    id,
    name,
    capabilities: { metered } as RuntimeInfo['capabilities'],
    presentation: { name },
  }) as RuntimeInfo

const session = (runtimeId: string, usage: SessionUsage | null): Session =>
  ({
    id: 's1',
    runtime: runtimeId,
    cwd: '/w',
    status: { type: 'idle' },
    createdAt: 0,
    updatedAt: 0,
    turns: [],
    itemsLoaded: true,
    usage,
  }) as unknown as Session

const tokens = (
  totalTokens: number,
  inputTokens = totalTokens,
  cachedInputTokens = 0,
  outputTokens = 0,
  reasoningOutputTokens = 0,
  /** Left off entirely by default — the shape every agent had before §38. */
  cacheWriteTokens?: number,
) => ({
  totalTokens,
  inputTokens,
  cachedInputTokens,
  outputTokens,
  reasoningOutputTokens,
  ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
})

/** A store that is only a snapshot; the component never writes. */
const storeOf = (snapshot: AppSnapshot, hostClock?: { lowerMs: number; upperMs: number } | null): AppStore =>
  ({
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    hostTime: () => hostClock === undefined ? { lowerMs: Date.now(), upperMs: Date.now() } : hostClock,
  }) as unknown as AppStore

const mount = (over: Partial<AppSnapshot>, hostClock?: { lowerMs: number; upperMs: number } | null): void => {
  const snapshot: AppSnapshot = { ...emptySnapshot(), ...over }
  act(() => {
    root.render(
      <StoreProvider store={storeOf(snapshot, hostClock)}>
        <ContextUsage />
      </StoreProvider>,
    )
  })
}

const withSession = (info: RuntimeInfo, usage: SessionUsage | null, extra: Partial<AppSnapshot> = {}): Partial<AppSnapshot> => {
  const key = sessionKey(info.id, 's1')
  return {
    runtimes: [info],
    activeRuntime: info.id,
    sessions: new Map([[key, session(info.id, usage)]]),
    activeSessionKey: key,
    ...extra,
  }
}

const bar = (): HTMLElement | null => container.querySelector('button [data-slot="progress"]')
const open = (): void => {
  const trigger = container.querySelector('button')
  if (!trigger) throw new Error('no trigger')
  // From the keyboard the card opens on Enter, never on focus alone.
  act(() => { trigger.focus() })
  act(() => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
}
const panelText = (): string => document.querySelector('[data-popup-kind="info-card"]')?.textContent ?? ''

describe('ContextUsage', () => {
  it('fits its icon-only button in the tight track', () => {
    toolbarStep.folded = true
    toolbarStep.tight = true
    mount({})

    const track = container.querySelector<HTMLElement>('[data-composer-track="context"]')
    const trigger = container.querySelector<HTMLButtonElement>('button')
    expect(track?.style.width).toBe('var(--hd-composer-track-context-tight)')
    expect(trigger?.className).toContain('size-(--hd-icon-target)')
    expect(trigger?.textContent).toBe('')
  })

  it('draws an empty bar until the runtime has reported usage', () => {
    mount(withSession(runtime('alpha', 'Assistant A', false), null))
    const trigger = container.querySelector<HTMLButtonElement>('button')
    expect(trigger?.getAttribute('aria-label')).toBe('Usage')
    expect(trigger?.getAttribute('title')).toBe('Usage')
    expect(trigger?.textContent).toBe('')
    expect(bar()?.getAttribute('aria-label')).toBe('No usage yet')
    mount({})
    expect(container.querySelector('button')).not.toBeNull()
    expect(container.querySelector<HTMLButtonElement>('button')?.getAttribute('aria-label')).toBe('Usage')
    expect(container.querySelector<HTMLButtonElement>('button')?.getAttribute('title')).toBe('Usage')
  })

  it('opens the empty context popover to No usage yet', () => {
    mount({})
    open()
    expect(panelText().match(/No usage yet/g)).toHaveLength(1)
    expect(panelText()).toContain('Usage')
  })

  it('fills from contextUsed over contextWindow, never the session total', () => {
    mount(
      withSession(runtime('alpha', 'Alpha Agent', false), {
        total: tokens(2_000_000, 1_900_000, 0, 100_000),
        last: tokens(50_000, 48_000, 40_000, 2000, 300),
        contextUsed: 171_000,
        contextWindow: 258_000,
        cost: { amount: 1.25, currency: 'USD' },
      }),
    )
    const glyph = bar()
    expect(glyph?.getAttribute('aria-label')).toBe('Context window 66% full — 171K of 258K tokens')
    expect(glyph?.dataset['tone']).toBe('brand')
    expect(glyph?.hasAttribute('data-unknown')).toBe(false)
    expect(glyph?.getAttribute('aria-valuenow')).toBe('66')
    // The bar has no figure beside it, so hovering the button gives the reading.
    expect(container.querySelector('button')?.getAttribute('title')).toBe('Context window 66% full — 171K of 258K tokens')
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('Usage')

    open()
    const text = panelText()
    expect(text).toContain('66% full')
    expect(text).toContain('171K of 258K tokens')
    expect(text).toContain('Input48K83% cached')
    expect(text).toContain('Output2K')
    expect(text).toContain('Thinking300')
    expect(text).toContain('Session tokens2M100K out')
    expect(text).toMatch(/Cost\$1\.25/)
    expect(text).toContain('Reported by Alpha Agent.')
    expect(text).not.toContain('5-hour46% left')
  })

  it.each([[1200, 'Free'], [0, 'Not reported']] as const)('qualifies a zero cost with %i session tokens', (count, label) => {
    mount(withSession(runtime('alpha', 'Alpha', false), {
      total: tokens(count), last: tokens(count), contextUsed: 1200, contextWindow: 10000,
      cost: { amount: 0, currency: 'USD' },
    }))
    open()
    expect(panelText()).toContain(`Cost${label}`)
    expect(panelText()).not.toContain('$0')
  })

  it('stays blue while there is room, then turns red as compaction nears', () => {
    const at = (used: number): string | undefined => {
      mount(withSession(runtime('alpha', 'Alpha', false), { total: tokens(1), last: tokens(1), contextUsed: used, contextWindow: 100 }))
      return bar()?.dataset['tone']
    }
    expect(at(50)).toBe('brand')
    expect(at(75)).toBe('brand')
    expect(at(89)).toBe('brand')
    expect(at(90)).toBe('danger')
    expect(at(95)).toBe('danger')
  })

  it('draws a dashed bar and says so, in the agent\'s name, when there is no window', () => {
    mount(withSession(runtime('beta', 'Beta Agent', false), { total: tokens(1280, 1200, 0, 80), last: tokens(1280, 1200, 0, 80) }))
    const glyph = bar()
    expect(glyph?.hasAttribute('data-unknown')).toBe(true)
    expect(glyph?.getAttribute('aria-label')).toBe('1.3K tokens this session — Beta Agent does not report its context window')
    open()
    expect(panelText()).toContain('Beta Agent does not report its context window size.')
    expect(panelText()).toContain('Session tokens1.3K80 out')
  })

  it('shows the plan windows only for the active, metered runtime', () => {
    const limits = {
      windows: [
        { label: '5-hour', usedPercent: 54, windowMinutes: 300, resetsAt: null },
        { label: 'Weekly', usedPercent: 45, windowMinutes: 10080, resetsAt: null },
        { label: 'Daily', usedPercent: 100, windowMinutes: 1440, resetsAt: null },
      ],
    }
    const usage: SessionUsage = { total: tokens(10), last: tokens(10), contextUsed: 10, contextWindow: 100 }
    mount(withSession(runtime('alpha', 'Alpha', true), usage, { limits }))
    open()
    expect(panelText()).toContain('5-hour46% left')
    // Left, not used: the same scale and the same direction as the sidebar
    // footer, the header strip and the Dashboard. A panel that said "54%
    // used" beside a footer saying "46% left" made a reader convert one into
    // the other before they could tell the two agreed.
    expect(panelText()).toContain('5-hour46% left')
    expect(panelText()).toContain('Weekly55% left')
    expect(panelText()).toContain('Daily0% left')
    const spent = [...document.querySelectorAll<HTMLElement>('[data-slot="text"]')].find((node) =>
      node.textContent === '0% left',
    )
    expect(spent?.dataset['tone']).toBe('danger')

    // Not metered: the same limits are somebody else's.
    mount(withSession(runtime('alpha', 'Alpha', false), usage, { limits }))
    open()
    expect(panelText()).not.toContain('5-hour46% left')

    // Metered, but the pane is on another runtime than the active one.
    const other = runtime('gamma', 'Gamma', true)
    const key = sessionKey(other.id, 's1')
    mount({
      runtimes: [other, runtime('alpha', 'Alpha', true)],
      activeRuntime: 'alpha' as RuntimeInfo['id'],
      sessions: new Map([[key, session(other.id, usage)]]),
      activeSessionKey: key,
      limits,
    })
    open()
    expect(panelText()).not.toContain('5-hour46% left')
  })

  it.each([-30, 30])('uses Host time for the context-panel reset at %s minute skew', offset => {
    const hostNow = Date.now()
    const resetsAt = hostNow + 139 * 60_000
    const limits = { fetchedAt: hostNow - 1000, staleAfterMs: 120_000, windows: [{ label: '5-hour', usedPercent: 54, windowMinutes: 300, resetsAt }] }
    const usage: SessionUsage = { total: tokens(10), last: tokens(10), contextUsed: 10, contextWindow: 100 }
    const expected = formatResetCountdown(resetsAt - hostNow)
    vi.spyOn(Date, 'now').mockReturnValue(hostNow + offset * 60_000)
    mount(withSession(runtime('alpha', 'Alpha', true), usage, { limits }), { lowerMs: hostNow, upperMs: hostNow + 1 })
    open()
    expect(panelText()).toContain(expected)
  })
  it('retains an undated context limit as unverified with a Host clock', () => {
    const now = Date.now()
    const limits = { windows: [{ label: '5-hour', usedPercent: 54, windowMinutes: 300, resetsAt: now + 139 * 60_000 }] }
    const usage: SessionUsage = { total: tokens(10), last: tokens(10), contextUsed: 10, contextWindow: 100 }
    mount(withSession(runtime('alpha', 'Alpha', true), usage, { limits }), { lowerMs: now, upperMs: now + 1 })
    open()
    expect(panelText()).toContain('5-hour46% left')
    expect(panelText()).toContain('Usage not current')
    expect(panelText()).not.toContain('resets')
  })
  it('retains a dated context reading without Host time under renderer skew', () => {
    const hostNow = Date.now()
    const limits = { fetchedAt: hostNow - 60_000, staleAfterMs: 120_000, windows: [{ label: '5-hour', usedPercent: 54, windowMinutes: 300, resetsAt: hostNow + 139 * 60_000 }] }
    const usage: SessionUsage = { total: tokens(10), last: tokens(10), contextUsed: 10, contextWindow: 100 }
    vi.spyOn(Date, 'now').mockReturnValue(hostNow + 30 * 60_000)
    mount(withSession(runtime('alpha', 'Alpha', true), usage, { limits }), null)
    open()
    expect(panelText()).toContain('5-hour46% left')
    expect(panelText()).toContain('Usage not current')
    expect(panelText()).not.toContain('resets')
  })
  it('withholds context countdown when observation freshness straddles Host interval', () => {
    const hostNow = Date.now()
    const limits = { fetchedAt: hostNow - 119_950, staleAfterMs: 120_000, windows: [{ label: '5-hour', usedPercent: 54, windowMinutes: 300, resetsAt: hostNow + 139 * 60_000 }] }
    const usage: SessionUsage = { total: tokens(10), last: tokens(10), contextUsed: 10, contextWindow: 100 }
    mount(withSession(runtime('alpha', 'Alpha', true), usage, { limits }), { lowerMs: hostNow, upperMs: hostNow + 100 })
    open()
    expect(panelText()).toContain('5-hour46% left')
    expect(panelText()).toContain('Usage not current')
    expect(panelText()).not.toContain('resets')
  })
  it('keeps the latest context-panel figure but withholds reset time without a Host clock', () => {
    const resetsAt = Date.now() + 139 * 60_000
    const limits = { windows: [{ label: '5-hour', usedPercent: 54, windowMinutes: 300, resetsAt }] }
    const usage: SessionUsage = { total: tokens(10), last: tokens(10), contextUsed: 10, contextWindow: 100 }
    mount(withSession(runtime('alpha', 'Alpha', true), usage, { limits }), null)
    open()
    expect(panelText()).toContain('5-hour46% left')
    expect(panelText()).not.toContain('resets')
  })
  it('withholds reset timing when the Host interval straddles the reset', () => {
    const hostNow = Date.now()
    const limits = { fetchedAt: hostNow - 1000, staleAfterMs: 120_000, windows: [{ label: '5-hour', usedPercent: 54, windowMinutes: 300, resetsAt: hostNow + 50 }] }
    const usage: SessionUsage = { total: tokens(10), last: tokens(10), contextUsed: 10, contextWindow: 100 }
    mount(withSession(runtime('alpha', 'Alpha', true), usage, { limits }), { lowerMs: hostNow, upperMs: hostNow + 100 })
    open()
    expect(panelText()).toContain('Usage not current')
    expect(panelText()).not.toContain('resets')
  })
  it('keeps the reset clock in the context-panel countdown title', () => {
    const now = Date.now()
    const resetsAt = now + 3 * 86_400_000
    const limits = {
      fetchedAt: now - 1000, staleAfterMs: 120_000,
      windows: [{ label: '5-hour', usedPercent: 54, windowMinutes: 300, resetsAt }],
    }
    const usage: SessionUsage = { total: tokens(10), last: tokens(10), contextUsed: 10, contextWindow: 100 }
    mount(withSession(runtime('alpha', 'Alpha', true), usage, { limits }))
    open()
    const countdown = [...document.querySelectorAll('[data-info-pair]')].find(row => row.querySelector('dt')?.textContent === '5-hour')?.querySelector('[data-info-pair-note]')
    expect(countdown?.textContent).toContain(formatResetCountdown(resetsAt - Date.now()))
    expect(countdown?.textContent).toContain(`resets ${formatReset(resetsAt)}`)
  })
  it('an agent that reports cache misses gets a verdict', () => {
    // Reads and writes both known: the panel can say the cache was cold, and
    // a cold cache is a bill, not an absence.
    mount(
      withSession(runtime('alpha', 'Alpha', false), {
        total: tokens(200_000),
        last: tokens(180_000, 180_000, 0, 500, 0, 180_000),
        contextUsed: 180_000,
        contextWindow: 258_000,
      }),
    )
    open()
    expect(panelText()).toContain('Input180Kcold cache')
  })

  it('an agent that reports only hits keeps the share it can vouch for, never a verdict', () => {
    // The same turn, from a runtime that has not been taught to report cache
    // writes. It gets the number it can stand behind and no more — see
    // `lib/cache-health.ts` for why the two must not read the same.
    mount(
      withSession(runtime('alpha', 'Alpha', false), {
        total: tokens(200_000),
        last: tokens(180_000, 180_000, 90_000, 500),
        contextUsed: 180_000,
        contextWindow: 258_000,
      }),
    )
    open()
    expect(panelText()).toContain('50% cached')
    expect(panelText()).not.toContain('cold cache')
  })

  it('splits the session total where a child spent part of it, and stays quiet otherwise', () => {
    mount(
      withSession(runtime('alpha', 'Alpha', false), {
        total: tokens(1_000_000, 900_000, 0, 100_000),
        last: tokens(50_000),
        contextUsed: 50_000,
        contextWindow: 258_000,
        delegated: tokens(400_000, 350_000, 0, 50_000),
      }),
    )
    open()
    expect(panelText()).toContain('Delegated400K40% of the session')

    // No delegated figure is the ordinary case; the row must not appear as a
    // zero, which would claim the session delegated nothing.
    mount(
      withSession(runtime('alpha', 'Alpha', false), {
        total: tokens(1_000_000),
        last: tokens(50_000),
        contextUsed: 50_000,
        contextWindow: 258_000,
      }),
    )
    open()
    expect(panelText()).not.toContain('Delegated')
  })

  it('keeps a reading and its note in one row, the note at the row\'s end', () => {
    mount(
      withSession(runtime('alpha', 'Alpha', false), {
        total: tokens(200_000),
        last: tokens(180_000, 180_000, 0, 500, 0, 180_000),
        contextUsed: 180_000,
        contextWindow: 258_000,
      }),
    )
    open()
    const input = [...document.querySelectorAll('[data-info-pair]')].find(row => row.querySelector('dt')?.textContent === 'Input')
    expect(input?.querySelector('dd')?.textContent).toBe('180K')
    expect(input?.querySelector('[data-info-pair-note]')?.textContent).toContain('cold cache')
  })

  it('a reading with nothing to note draws no second child', () => {
    mount(
      withSession(runtime('alpha', 'Alpha', false), {
        total: tokens(200_000),
        last: tokens(180_000, 180_000, 0, 500, 0, 180_000),
        contextUsed: 180_000,
        contextWindow: 258_000,
      }),
    )
    open()
    const output = [...document.querySelectorAll('[data-info-pair]')].find(row => row.querySelector('dt')?.textContent === 'Output')
    expect(output?.querySelector('dd')?.textContent).toBe('500')
    expect(output?.querySelector('[data-info-pair-note]')).toBeNull()
  })

  it('wraps the head\'s subtitle whole only when it has no window to draw', () => {
    // No window: the subtitle is a sentence ("Beta Agent does not report its
    // context window size."), and a sentence that does not fit wraps rather
    // than losing its end to an ellipsis.
    mount(withSession(runtime('beta', 'Beta Agent', false), { total: tokens(1280, 1200, 0, 80), last: tokens(1280, 1200, 0, 80) }))
    open()
    const noWindowSubtitle = document.querySelector('[data-info-pair-note]')
    expect(noWindowSubtitle?.textContent).toBe('Beta Agent does not report its context window size.')
    expect(noWindowSubtitle?.classList.contains('truncate')).toBe(false)
    // A window: the subtitle is a reading ("171K of 258K tokens in
    // context"), truncated like any other value rather than wrapped.
    // Same root, same trigger — the popover's own open state carries over
    // reconciliation the way a person's would, so this does not click it
    // shut again the way a second `open()` would.
    mount(
      withSession(runtime('alpha', 'Alpha Agent', false), {
        total: tokens(2_000_000, 1_900_000, 0, 100_000),
        last: tokens(50_000, 48_000, 40_000, 2000, 300),
        contextUsed: 171_000,
        contextWindow: 258_000,
      }),
    )
    const context = [...document.querySelectorAll('[data-info-pair]')].find(row => row.querySelector('dt')?.textContent === 'Context')
    expect(context?.querySelector('dd')?.textContent).toBe('171K of 258K tokens')
    expect(context?.querySelector('[data-info-pair-note]')).toBeNull()
  })
})

it('does not open its card when Tab only passes through the ring', () => {
  mount({})
  const trigger = container.querySelector<HTMLButtonElement>('button')!
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    act(() => { trigger.focus() })
    act(() => { vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY / 2) })
    act(() => { trigger.blur() })
    act(() => { vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY) })
    expect(document.querySelector('[data-popup-kind="info-card"]')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

/* A focus that rests on the ring still opens nothing: the card covered the
   transcript and the merge controls whenever Tab stopped there (mara-27).
   Enter opens it, and Escape and Enter again close it. */
it('opens its card on Enter, never on a focus that rests', () => {
  mount({})
  const trigger = container.querySelector<HTMLButtonElement>('button')!
  const card = () => document.querySelector('[data-popup-kind="info-card"]')
  const press = (key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    act(() => { trigger.dispatchEvent(event) })
    return event
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    act(() => { trigger.focus() })
    act(() => { vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY * 4) })
    expect(card()).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  } finally {
    vi.useRealTimers()
  }
  press('Enter')
  expect(card()).not.toBeNull()
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  expect(press('Escape').defaultPrevented).toBe(true)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  press(' ')
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  press('Enter')
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  // With the card closed, Escape is not the card's to take.
  expect(press('Escape').defaultPrevented).toBe(false)
})
