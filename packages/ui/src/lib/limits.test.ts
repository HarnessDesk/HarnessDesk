import { describe, expect, it } from 'vitest'

import { describeLimits, hostLimits, retainedLimits, formatReset, usageReadingTone } from './limits'

const NOON = new Date('2026-08-22T12:00:00').getTime()
const weekly = { id: 'weekly', label: 'Weekly', usedPercent: 99, windowMinutes: 10080, resetsAt: NOON + 86_400_000 }

describe('describeLimits', () => {
  it('retains undated limits but does not qualify them with Host time', () => {
    const limits = { lanes: [weekly], reached: 'weekly' }
    expect(retainedLimits(limits, NOON)?.windows[0]?.usedPercent).toBe(99)
    expect(hostLimits(limits, { lowerMs: NOON, upperMs: NOON + 1 })).toBeNull()
    for (const fetchedAt of [0, NaN, Infinity]) expect(hostLimits({ ...limits, fetchedAt }, { lowerMs: NOON, upperMs: NOON + 1 })).toBeNull()
    expect(hostLimits({ ...limits, fetchedAt: NOON - 1, staleAfterMs: 120_000 }, { lowerMs: NOON, upperMs: NOON + 1 })).not.toBeNull()
  })

  it('does not present undated, expired or future dated observations as current allowance', () => {
    for (const fetchedAt of [0, NaN, NOON + 1, NOON - 120_000]) {
      expect(describeLimits({ lanes: [weekly], fetchedAt, staleAfterMs: 120_000 }, NOON)).toBeNull()
    }
    expect(describeLimits({ lanes: [{ ...weekly, resetsAt: NOON }], fetchedAt: NOON, staleAfterMs: 120_000 }, NOON)).toBeNull()
  })

  it('uses the account-wide lane instead of declaring a spent model blocks the account', () => {
    const scoped = { ...weekly, id: 'weekly:model', scope: 'Example model', usedPercent: 100 }
    const view = describeLimits({ lanes: [weekly, scoped], reached: scoped.id, fetchedAt: NOON, staleAfterMs: 120_000,
      windows: [weekly, { ...scoped, label: 'Weekly · Example model' }] }, NOON)
    expect(view?.blocked).toBeNull()
    expect(view?.usage?.label).toBe('1% left')
    expect(view?.windows).toHaveLength(2)
    expect(describeLimits({ lanes: [{ ...weekly, usedPercent: 100 }], fetchedAt: NOON }, NOON)?.blocked?.title).toBe('Limit reached')
  })

  it('does not let a spent cap on spend past the plan stand for the allowance while the plan has room (#2564)', () => {
    const cap = { label: 'Monthly credits', usedPercent: 100, windowMinutes: null, resetsAt: NOON + 9 * 86_400_000, beyondPlan: true }
    const plan = { label: 'Weekly', usedPercent: 46, windowMinutes: 10080, resetsAt: NOON + 86_400_000 }
    const fromWindows = describeLimits({ windows: [plan, cap] }, NOON)
    expect(fromWindows?.blocked).toBeNull()
    expect(fromWindows?.usage?.label).toBe('54% left')
    const fromLanes = describeLimits({ lanes: [{ ...plan, id: 'weekly' }, { ...cap, id: 'monthly-credits' }] }, NOON)
    expect(fromLanes?.blocked).toBeNull()
    expect(fromLanes?.usage?.detail).toMatch(/^Weekly/)
    const spent = describeLimits({ lanes: [{ ...plan, id: 'weekly', usedPercent: 100 }, { ...cap, id: 'monthly-credits' }] }, NOON)
    expect(spent?.blocked).not.toBeNull()
    const covered = describeLimits({ lanes: [{ ...plan, id: 'weekly', usedPercent: 100 }, { ...cap, id: 'monthly-credits', usedPercent: 30 }] }, NOON)
    expect(covered?.blocked).toBeNull()
    expect(describeLimits({ windows: [{ ...plan, usedPercent: 100 }, { ...cap, usedPercent: 30 }] }, NOON)?.usage?.label).toBe('70% left')
  })

  it('does not call a plan user with no prepaid credits blocked', () => {
    const view = describeLimits(
      {
        hasCredits: false,
        unlimited: false,
        planType: 'team',
        windows: [
          { label: '5-hour', usedPercent: 10, windowMinutes: 300, resetsAt: null },
          { label: 'Weekly', usedPercent: 96, windowMinutes: 10080, resetsAt: NOON + 4 * 3_600_000 },
        ],
        reached: null,
      },
      NOON,
    )
    expect(view?.blocked).toBeNull()
    expect(view?.credits).toBeNull()
    expect(view?.usage).toMatchObject({ label: '4% left', remainingPercent: 4, tone: 'warn' })
    expect(view?.usage?.detail).toBe('Weekly · resets 4:00 PM')
  })

  it('blocks only on a limit the backend says was reached', () => {
    const view = describeLimits({ reached: 'workspace_member_credits_depleted', windows: [] })
    expect(view?.blocked?.title).toBe('Credits depleted')
    expect(view?.usage).toBeNull()
  })

  it('names an unknown reached type without crashing', () => {
    expect(describeLimits({ reached: 'something_new' })?.blocked?.title).toBe('Limit reached')
  })

  it('shows a prepaid balance when there is one', () => {
    const view = describeLimits({ hasCredits: true, balance: 1200, windows: [] })
    expect(view?.credits?.label).toBe('1,200 credits')
  })

  it('shows a prepaid balance of zero, rather than nothing', () => {
    // #85: `hasCredits && balance` was false at 0, so an empty balance read as no balance at all.
    expect(describeLimits({ hasCredits: true, balance: 0, windows: [] })?.credits).toEqual({ label: '0 credits', tone: 'bad' })
    expect(describeLimits({ hasCredits: true, balance: 1200, windows: [] })?.credits).toEqual({ label: '1,200 credits', tone: 'good' })
  })

  it('reads a balance only where there is a number to read', () => {
    // Round 1 of #177: NaN is a number to typeof, and read as one it was "NaN credits".
    expect(describeLimits({ hasCredits: true, balance: Number.NaN, windows: [] })?.credits).toBeNull()
    expect(describeLimits({ hasCredits: true, balance: null, windows: [] })?.credits).toBeNull()
    expect(describeLimits({ hasCredits: true, windows: [] })?.credits).toBeNull()
    expect(describeLimits({ hasCredits: false, balance: 0, windows: [] })?.credits).toBeNull()
    expect(describeLimits({ hasCredits: true, balance: -5, windows: [] })?.credits).toEqual({ label: '-5 credits', tone: 'bad' })
  })

  it('returns nothing for an unmetered runtime', () => {
    expect(describeLimits(null)).toBeNull()
  })
})

describe('formatReset', () => {
  it('rounds a reset timestamp to the nearest minute', () => {
    expect(formatReset(NOON + 3_600_000 - 1_000, NOON)).toBe('1:00 PM')
  })
  it('drops the day when the reset is today', () => {
    expect(formatReset(NOON + 3_600_000, NOON)).toBe('1:00 PM')
  })
  it('names the weekday otherwise', () => {
    expect(formatReset(NOON + 2 * 86_400_000, NOON)).toBe('Mon 12:00 PM')
  })
  it('keeps the weekday for a reset in another year', () => {
    expect(formatReset(new Date('2025-08-22T13:00:00').getTime(), NOON)).toBe('Fri 1:00 PM')
  })
  it('writes the clock of the zone the machine is in now, after it changes zone', () => {
    const previous = process.env.TZ
    const at = Date.UTC(2026, 10, 21, 20, 30)
    const clock = () => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    try {
      process.env.TZ = 'America/Los_Angeles'
      expect(formatReset(at, at)).toBe(clock())
      process.env.TZ = 'Asia/Tokyo'
      expect(formatReset(at, at)).toBe(clock())
      expect(formatReset(at, at)).not.toBe('12:30 PM')
    } finally {
      if (previous === undefined) delete process.env.TZ
      else process.env.TZ = previous
    }
  })
})

describe('usageReadingTone', () => {
  it('leaves a healthy reading untoned and colours only warning and danger', () => {
    expect(usageReadingTone('good')).toBeUndefined()
    expect(usageReadingTone('warn')).toBe('warning')
    expect(usageReadingTone('bad')).toBe('danger')
  })
})
