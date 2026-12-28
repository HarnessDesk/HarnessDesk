import { describe, expect, it } from 'vitest'

import * as protocol from '@harnessdesk/protocol'
import { runtimeId, type UsageLane, type UsageReport } from '@harnessdesk/protocol'

import {
  bindingLane,
  accountActivitySummary,
  byUrgency,
  describeLane,
  describeReport,
  describeHostReport,
  drawnReport,
  formatAge,
  formatCountdown,
  formatResetCountdown,
  formatCountdownShort,
  formatMoney,
  gatedUntil,
  pacingNote,
  isBlocked,
  pace,
  costClause,
  planLabel,
  pricedNote,
  provenanceLabel,
  rightNow,
  runway,
  spendHint,
  standingSentence,
  usageStandingOf,
  workingAccount,
  todaySpendTitle,
} from './usage'

const NOON = new Date('2026-08-22T12:00:00').getTime()
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const lane = (over: Partial<UsageLane> & Pick<UsageLane, 'id' | 'usedPercent'>): UsageLane => ({
  label: over.label ?? over.id,
  windowMinutes: 10_080,
  resetsAt: null,
  ...over,
})

const report = (over: Partial<UsageReport>): UsageReport => ({
  runtime: runtimeId('a'),
  account: null,
  plan: null,
  lanes: [],
  credits: null,
  spend: null,
  reached: null,
  source: { kind: 'runtime', label: 'from its own API' },
  fetchedAt: NOON,
  staleAfterMs: 5 * MINUTE,
  error: null,
  ...over,
})

describe('bindingLane', () => {
  it('picks the shortest account-wide lane, not the first or the longest', () => {
    const lanes = [
      lane({ id: 'session', usedPercent: 29, windowMinutes: 300 }),
      lane({ id: 'weekly', usedPercent: 72 }),
      lane({ id: 'review', usedPercent: 88 }),
    ]
    expect(bindingLane(lanes)?.id).toBe('session')
  })

  it('will not let one spent model speak for the whole account', () => {
    const lanes = [
      lane({ id: 'session', usedPercent: 29, windowMinutes: 300 }),
      lane({ id: 'weekly', usedPercent: 72 }),
      lane({ id: 'weekly:fable', usedPercent: 100, scope: 'Fable' }),
    ]
    // 0% left is true about Fable and false about the account, which still has
    // 28% and every other model.
    expect(bindingLane(lanes)?.id).toBe('session')
  })

  it('falls back to a scoped lane when there is nothing else to go on', () => {
    const lanes = [lane({ id: 'weekly:fable', usedPercent: 40, scope: 'Fable' })]
    expect(bindingLane(lanes)?.id).toBe('weekly:fable')
  })

  it('keeps the source order on a tie', () => {
    const lanes = [lane({ id: 'first', usedPercent: 50 }), lane({ id: 'second', usedPercent: 50 })]
    expect(bindingLane(lanes)?.id).toBe('first')
  })

  it('will not let an unmeasured lane outrank a measured one', () => {
    const lanes = [
      lane({ id: 'unknown', usedPercent: 0, usageKnown: false }),
      lane({ id: 'weekly', usedPercent: 90 }),
    ]
    expect(bindingLane(lanes)?.id).toBe('weekly')
  })

  it('never chooses a placeholder', () => {
    const lanes = [
      lane({ id: 'session', usedPercent: 0, placeholder: true }),
      lane({ id: 'weekly', usedPercent: 40 }),
    ]
    expect(bindingLane(lanes)?.id).toBe('weekly')
  })

  it('returns nothing for an agent with no lanes', () => {
    expect(bindingLane([])).toBeNull()
  })

  it('prefers the shortest account-wide window when no longer window is spent', () => {
    const lanes = [
      lane({ id: 'weekly', usedPercent: 72, windowMinutes: 10_080 }),
      lane({ id: 'session', usedPercent: 29, windowMinutes: 300 }),
      lane({ id: 'monthly', usedPercent: 10, windowMinutes: 43_200 }),
    ]
    expect(bindingLane(lanes)?.id).toBe('session')
  })

  it('keeps a spent longer-term window ahead of a live shorter window', () => {
    const lanes = [
      lane({ id: 'session', usedPercent: 20, windowMinutes: 300 }),
      lane({ id: 'weekly', usedPercent: 100, windowMinutes: 10_080 }),
    ]
    expect(bindingLane(lanes)?.id).toBe('weekly')
  })

  it('lets a valid pin choose a live window after safety blockers are considered', () => {
    const lanes = [
      lane({ id: 'session', usedPercent: 20, windowMinutes: 300 }),
      lane({ id: 'weekly', usedPercent: 72, windowMinutes: 10_080 }),
    ]
    expect(bindingLane(lanes, { pinLaneId: 'weekly' })?.id).toBe('weekly')
  })

  it('falls back to automatic selection when the pinned lane is absent', () => {
    const lanes = [
      lane({ id: 'session', usedPercent: 20, windowMinutes: 300 }),
      lane({ id: 'weekly', usedPercent: 72, windowMinutes: 10_080 }),
    ]
    expect(bindingLane(lanes, { pinLaneId: 'monthly' })?.id).toBe('session')
  })
})

describe('accountActivitySummary', () => {
  it('sums the current 30 local days and fills missing days with zero', () => {
    const now = new Date(2026, 2, 31, 15).getTime()
    const day = (offset: number): number => new Date(2026, 2, 31 + offset).getTime()
    const activity = {
      days: [
        { day: day(-29), tokens: 11 },
        { day: day(-27), tokens: 20 },
        { day: day(0), tokens: 7 },
        { day: day(1), tokens: 100 },
        { day: day(-30), tokens: 200 },
      ],
      lifetimeTokens: 900,
      peakDailyTokens: null,
      currentStreakDays: 4,
      longestStreakDays: null,
    }

    const summary = accountActivitySummary(activity, now)

    expect(summary?.last30).toBe(38)
    expect(summary?.series).toHaveLength(30)
    expect(summary?.series[0]).toBe(11)
    expect(summary?.series[1]).toBe(0)
    expect(summary?.series[2]).toBe(20)
    expect(summary?.series[29]).toBe(7)
    expect(summary?.streak).toBe(4)
    expect(summary?.lifetime).toBe(900)
  })

  it('uses local calendar days through daylight-saving transitions', () => {
    const now = new Date(2026, 2, 15, 12).getTime()
    const activity = {
      days: [
        { day: new Date(2026, 1, 14).getTime(), tokens: 5 },
        { day: new Date(2026, 1, 13).getTime(), tokens: 50 },
        { day: new Date(2026, 2, 7).getTime(), tokens: 7 },
        { day: new Date(2026, 2, 9).getTime(), tokens: 11 },
      ],
      lifetimeTokens: null,
      peakDailyTokens: null,
      currentStreakDays: null,
      longestStreakDays: null,
    }

    const summary = accountActivitySummary(activity, now)

    // These local dates bracket the usual March spring-forward. On a UTC
    // runner they still verify local-calendar slots, but do not exercise a
    // 23-hour local day.
    expect(summary?.last30).toBe(23)
    expect(summary?.series[0]).toBe(5)
    expect(summary?.series[21]).toBe(7)
    expect(summary?.series[23]).toBe(11)
  })

  it('returns null when only peak tokens are available', () => {
    expect(
      accountActivitySummary(
        { days: [], lifetimeTokens: null, peakDailyTokens: 10, currentStreakDays: null, longestStreakDays: null },
        NOON,
      ),
    ).toBeNull()
  })

  it('returns null when only the longest streak is available', () => {
    expect(
      accountActivitySummary(
        { days: [], lifetimeTokens: null, peakDailyTokens: null, currentStreakDays: null, longestStreakDays: 8 },
        NOON,
      ),
    ).toBeNull()
  })

  it('omits unavailable summaries and returns null for entirely empty activity', () => {
    expect(
      accountActivitySummary(
        { days: [], lifetimeTokens: null, peakDailyTokens: null, currentStreakDays: null, longestStreakDays: null },
        NOON,
      ),
    ).toBeNull()

    const summary = accountActivitySummary(
      { days: [], lifetimeTokens: null, peakDailyTokens: null, currentStreakDays: 0, longestStreakDays: null },
      NOON,
    )
    expect(summary).toEqual({ last30: null, streak: 0, lifetime: null, series: Array(30).fill(0) })
  })
})

describe('gatedUntil', () => {
  const session = lane({ id: 'session', usedPercent: 10, windowMinutes: 300, resetsAt: NOON + 3 * HOUR })

  it('holds a fresh session behind a spent weekly, and takes the later reset', () => {
    const weekly = lane({ id: 'weekly', usedPercent: 100, resetsAt: NOON + 2 * DAY })
    expect(gatedUntil(session, [session, weekly], NOON)).toBe(NOON + 2 * DAY)
  })

  it('waits for the last of several gates', () => {
    const weekly = lane({ id: 'weekly', usedPercent: 100, resetsAt: NOON + 2 * DAY })
    const monthly = lane({ id: 'monthly', usedPercent: 100, windowMinutes: 43_200, resetsAt: NOON + 9 * DAY })
    expect(gatedUntil(session, [session, weekly, monthly], NOON)).toBe(NOON + 9 * DAY)
  })

  it('withholds a date rather than promise the early one when a blocker has no reset', () => {
    const weekly = lane({ id: 'weekly', usedPercent: 100, resetsAt: NOON + 2 * DAY })
    const opaque = lane({ id: 'opaque', usedPercent: 100, windowMinutes: 20_000, resetsAt: null })
    expect(gatedUntil(session, [session, weekly, opaque], NOON)).toBeNull()
  })

  it('ignores a shorter spent lane — it does not gate a longer one', () => {
    const weekly = lane({ id: 'weekly', usedPercent: 20 })
    const spentSession = lane({ id: 'session', usedPercent: 100, windowMinutes: 300, resetsAt: NOON + HOUR })
    expect(gatedUntil(weekly, [weekly, spentSession], NOON)).toBeNull()
  })

  it('ignores a gate that has already reset', () => {
    const stale = lane({ id: 'weekly', usedPercent: 100, resetsAt: NOON - HOUR })
    expect(gatedUntil(session, [session, stale], NOON)).toBeNull()
  })
})

describe('pace', () => {
  it('calls an even burn on track and says it lasts', () => {
    // Half the week gone, half the quota gone.
    const weekly = lane({ id: 'weekly', usedPercent: 50, resetsAt: NOON + 3.5 * DAY })
    const view = pace(weekly, NOON)
    expect(view?.stage).toBe('onTrack')
    expect(view?.willLastToReset).toBe(true)
    expect(view?.text).toBe('On pace · lasts to reset')
  })

  it('says how long is left when the burn will not reach the reset', () => {
    // Half the week gone, 90% spent: the rest goes in well under the remaining half.
    const weekly = lane({ id: 'weekly', usedPercent: 90, resetsAt: NOON + 3.5 * DAY })
    const view = pace(weekly, NOON)
    expect(view?.stage).toBe('ahead')
    expect(view?.willLastToReset).toBe(false)
    expect(view?.text).toMatch(/^40% ahead of pace · runs out in /)
    expect(view?.tone).toBe('warn')
  })

  it('stays quiet in the first moments of a window, where the arithmetic is noise', () => {
    const weekly = lane({ id: 'weekly', usedPercent: 3, resetsAt: NOON + 6.9 * DAY })
    expect(pace(weekly, NOON)).toBeNull()
  })

  it('stays quiet without a reset or a window length', () => {
    expect(pace(lane({ id: 'w', usedPercent: 50, resetsAt: null }), NOON)).toBeNull()
    expect(pace(lane({ id: 'w', usedPercent: 50, windowMinutes: null, resetsAt: NOON + HOUR }), NOON)).toBeNull()
  })

  it('says nothing about a lane whose usage was never reported', () => {
    const unknown = lane({ id: 'w', usedPercent: 0, usageKnown: false, resetsAt: NOON + 3.5 * DAY })
    expect(pace(unknown, NOON)).toBeNull()
  })
})

describe('describeReport', () => {
  const lanes = [
    lane({ id: 'session', label: 'Session', usedPercent: 29, windowMinutes: 300, resetsAt: NOON + 3 * HOUR + 20 * MINUTE }),
    lane({ id: 'weekly', label: 'Weekly', usedPercent: 72, resetsAt: NOON + 3.5 * DAY }),
    lane({ id: 'weekly:fable', label: 'Weekly', scope: 'Fable', usedPercent: 100, severity: 'critical', resetsAt: NOON + 3.5 * DAY }),
    lane({ id: 'routines', label: 'Routines', usedPercent: 0, usageKnown: false, resetsAt: NOON + 3.5 * DAY }),
    lane({ id: 'review', label: 'Code review', usedPercent: 35, resetsAt: NOON + 3.5 * DAY }),
  ]

  it('leads with the binding lane and names both forms of its reset', () => {
    const view = describeReport(report({ lanes }), { now: NOON, maxLanes: 2 })
    // Fable is spent, but the account is not: the headline is the shortest
    // account-wide window, not the model-scoped lane.
    expect(view.hero?.id).toBe('session')
    expect(view.hero?.remainingPercent).toBe(71)
    expect(view.hero?.title).toBe('Session')
    expect(view.hero?.countdown).toBe('3h 20m')
    expect(view.tone).toBe('good')
    expect(view.blocked).toBe(false)
  })

  it('counts every hidden lane, not just the ones the cap dropped', () => {
    const view = describeReport(report({ lanes }), { now: NOON, maxLanes: 2 })
    expect(view.lanes.map((row) => row.id)).toEqual(['weekly', 'weekly:fable'])
    expect(view.overflow).toBe(2)
  })

  it('draws the headline among its peers, in the source’s own order', () => {
    const view = describeReport(report({ lanes }), { now: NOON, maxLanes: 2 })
    // Source order, and `weekly` — the headline — is back in the list rather
    // than pulled out of it: the card's table is one scale, and the big figure
    // is the lowest row of that table promoted.
    expect(view.all.map((row) => row.id)).toEqual(['session', 'weekly', 'weekly:fable'])
    expect(view.heroId).toBe('session')
    expect(view.all.every((row) => row.remainingPercent !== 0 || row.spent)).toBe(true)
  })

  it('has no headline row to promote when nothing is measurable', () => {
    const view = describeReport(report({ lanes: [] }), { now: NOON })
    expect(view.all).toEqual([])
    expect(view.heroId).toBeNull()
  })

  it('names the model that is out without claiming the account is', () => {
    const view = describeReport(report({ lanes, reached: 'weekly:fable' }), { now: NOON, maxLanes: 3 })
    expect(view.blocked).toBe(false)
    expect(view.reachedLane?.scope).toBe('Fable')
    expect(view.tone).toBe('warn')
  })

  it('is blocked when the account-wide lane is the one that was reached', () => {
    const spent = [lane({ id: 'weekly', usedPercent: 100 }), lane({ id: 'session', usedPercent: 10, windowMinutes: 300 })]
    const view = describeReport(report({ lanes: spent, reached: 'weekly' }), { now: NOON, maxLanes: 3 })
    expect(view.blocked).toBe(true)
    expect(view.tone).toBe('bad')
  })

  it('steps around a spent scope when the account reports no wide lane', () => {
    // Antigravity's shape, measured 2026-09-17: a weekly limit per group of
    // models and none for the account. The Gemini group is spent and the
    // Claude one is untouched, and the agent runs Claude Opus as happily as
    // ever — so the account is not out, and its headline is the scope that
    // still has room, not the one that has none.
    const groups = [
      lane({ id: 'gemini-weekly', usedPercent: 100, scope: 'Gemini Models', resetsAt: NOON + 6 * DAY }),
      lane({ id: '3p-weekly', usedPercent: 0, scope: 'Claude and GPT models', resetsAt: null }),
    ]
    const view = describeReport(report({ lanes: groups, reached: 'gemini-weekly' }), { now: NOON, maxLanes: 3 })
    expect(view.blocked).toBe(false)
    expect(view.hero?.id).toBe('3p-weekly')
    expect(view.hero?.remainingPercent).toBe(100)
    // The spent one is still on the card, and still named as what ran out.
    expect(view.all.map((row) => row.id)).toEqual(['gemini-weekly', '3p-weekly'])
    expect(view.reachedLane?.scope).toBe('Gemini Models')
    expect(view.tone).toBe('warn')
    // And with an account-wide lane beside them it is a fact about one model,
    // whichever of them is spent, exactly as before.
    const withWide = describeReport(
      report({ lanes: [...groups, lane({ id: 'weekly', usedPercent: 63 })] }),
      { now: NOON, maxLanes: 4 },
    )
    expect(withWide.blocked).toBe(false)
    expect(withWide.hero?.id).toBe('weekly')
  })

  it('waits for the first scope back when every scope is spent', () => {
    const spent = [
      lane({ id: 'gemini-weekly', usedPercent: 100, scope: 'Gemini Models', resetsAt: NOON + 6 * DAY }),
      lane({ id: '3p-weekly', usedPercent: 100, scope: 'Claude and GPT models', resetsAt: NOON + 2 * DAY }),
      lane({ id: 'other', usedPercent: 100, scope: 'Other', resetsAt: null }),
    ]
    const view = describeReport(report({ lanes: spent }), { now: NOON, maxLanes: 3 })
    expect(view.blocked).toBe(true)
    expect(view.hero?.id).toBe('3p-weekly')
    expect(view.tone).toBe('bad')
  })

  it('does not let an unmeasured scope stand in for a spent one', () => {
    // Unknown is not evidence of room, but it is not evidence of none either:
    // the account is not called out while a scope might still answer.
    const view = describeReport(
      report({
        lanes: [
          lane({ id: 'a', usedPercent: 100, scope: 'A' }),
          lane({ id: 'b', usedPercent: 0, scope: 'B', usageKnown: false }),
        ],
      }),
      { now: NOON, maxLanes: 3 },
    )
    expect(view.blocked).toBe(false)
    expect(view.hero?.id).toBe('b')
  })

  it("draws another sign-in's figures without making them the account's", () => {
    const other = {
      whose: 'agy CLI sign-in',
      lanes: [lane({ id: 'gemini-weekly', usedPercent: 100, scope: 'Gemini Models' })],
      reached: 'gemini-weekly',
      fetchedAt: NOON - HOUR,
      staleAfterMs: HOUR,
    }
    const borrowed = report({ account: 'Google account', unverified: other })
    const drawn = drawnReport(borrowed)
    expect(drawn.account).toBe('agy CLI sign-in')
    expect(drawn.lanes).toBe(other.lanes)
    expect(drawn.reached).toBe('gemini-weekly')
    expect(drawn.fetchedAt).toBe(NOON - HOUR)
    // The report itself is untouched, and it is the one everything else reads.
    expect(borrowed.lanes).toEqual([])
    expect(isBlocked(borrowed)).toBe(false)
    // An account with lanes of its own is drawn as itself.
    const own = report({ lanes: [lane({ id: 'weekly', usedPercent: 10 })], unverified: other })
    expect(drawnReport(own)).toBe(own)
    // Its source failing is drawn with its figures, and is not the report's.
    const failing = report({ unverified: { ...other, error: { message: 'agy /usage failed: HTTP 503' } } })
    expect(drawnReport(failing).error?.message).toBe('agy /usage failed: HTTP 503')
    expect(failing.error).toBeNull()
  })

  it('marks a lane with no usage figure as unknown rather than empty', () => {
    const view = describeReport(report({ lanes }), { now: NOON, maxLanes: 5 })
    const routines = view.lanes.find((row) => row.id === 'routines')
    expect(routines?.known).toBe(false)
    expect(routines?.remainingPercent).toBeNull()
    expect(routines?.usedPercent).toBeNull()
  })

  it('escalates a healthy figure whose pace will not reach the reset', () => {
    const burning = [lane({ id: 'weekly', label: 'Weekly', usedPercent: 90, resetsAt: NOON + 3.5 * DAY })]
    const view = describeReport(report({ lanes: burning }), { now: NOON })
    expect(view.hero?.remainingPercent).toBe(10)
    expect(view.pace?.willLastToReset).toBe(false)
    expect(view.tone).toBe('warn')
  })

  it('marks a fresh session as unusable while a longer lane is spent', () => {
    const view = describeReport(
      report({
        lanes: [
          lane({ id: 'session', label: 'Session', usedPercent: 0, windowMinutes: 300, resetsAt: NOON + HOUR }),
          lane({ id: 'weekly', label: 'Weekly', usedPercent: 100, resetsAt: NOON + 2 * DAY }),
        ],
      }),
      { now: NOON },
    )
    // The spent weekly is the binding lane, so it leads; the session it blocks
    // shows its own 100% left but says it cannot be spent until the weekly is back.
    expect(view.hero?.id).toBe('weekly')
    const session = view.lanes.find((row) => row.id === 'session')
    expect(session?.remainingPercent).toBe(100)
    expect(session?.gatedUntil).toBe(NOON + 2 * DAY)
    expect(session?.gatedFor).toBe('2d')
    expect(view.gated).toBe(true)
    expect(view.tone).toBe('bad')
  })

  it('knows when its own reading has gone stale', () => {
    const fresh = describeReport(report({ fetchedAt: NOON - MINUTE }), { now: NOON })
    const old = describeReport(report({ fetchedAt: NOON - 30 * MINUTE }), { now: NOON })
    expect(fresh.stale).toBe(false)
    expect(old.stale).toBe(true)
    expect(old.age).toBe('30m ago')
  })

  it('uses the account pin for the hero while preserving the report lanes', () => {
    const view = describeReport(
      report({
        lanes: [
          lane({ id: 'session', label: 'Session', usedPercent: 90, windowMinutes: 300 }),
          lane({ id: 'weekly', label: 'Weekly', usedPercent: 12, windowMinutes: 10_080 }),
        ],
      }),
      { now: NOON, preference: { pinLaneId: 'weekly' } },
    )
    expect(view.heroId).toBe('weekly')
    expect(view.all.map((entry) => entry.id)).toEqual(['session', 'weekly'])
  })
})

describe('byUrgency', () => {
  it('puts what is about to bite first, and an empty agent last', () => {
    const spent = report({ runtime: runtimeId('spent'), lanes: [lane({ id: 'w', usedPercent: 100 })] })
    const low = report({ runtime: runtimeId('low'), lanes: [lane({ id: 'w', usedPercent: 88 })] })
    const fine = report({ runtime: runtimeId('fine'), lanes: [lane({ id: 'w', usedPercent: 4 })] })
    const ledgerOnly = report({
      runtime: runtimeId('ledger'),
      spend: {
        currency: 'USD',
        todayCost: 1,
        windowCost: 18,
        windowDays: 30,
        todayTokens: null,
        windowTokens: null,
        provenance: 'listPrice',
        coverage: null,
      },
    })
    const nothing = report({ runtime: runtimeId('nothing') })
    const order = byUrgency([nothing, fine, ledgerOnly, low, spent], NOON).map((row) => row.runtime)
    expect(order).toEqual(['spent', 'low', 'fine', 'ledger', 'nothing'])
  })

  it('orders by the standing the card says, and puts a failed read after every one that answered', () => {
    // A failed read whose cached figure is the lowest of all: Unknown, so it sorts on no figure.
    const failed = report({
      runtime: runtimeId('failed'),
      lanes: [lane({ id: 'w', usedPercent: 99 })],
      error: { message: 'HTTP 503' } as UsageReport['error'],
    })
    // Short at 40% left (it runs dry before its reset) outranks a Low at 15% left that lasts.
    const short = report({
      runtime: runtimeId('short'),
      lanes: [lane({ id: 'session', usedPercent: 60, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })],
    })
    const low = report({ runtime: runtimeId('low'), lanes: [lane({ id: 'w', usedPercent: 85 })] })
    const fine = report({ runtime: runtimeId('fine'), lanes: [lane({ id: 'w', usedPercent: 4 })] })
    const debt = report({ runtime: runtimeId('debt'), credits: { remaining: -2, used: null, unit: 'USD' } as UsageReport['credits'] })
    const order = byUrgency([fine, failed, low, short, debt], NOON).map((row) => String(row.runtime))
    expect(order).toEqual(['debt', 'short', 'low', 'fine', 'failed'])
  })
})

describe('runway', () => {
  const nameFor = (row: UsageReport): string => String(row.runtime)

  it('names the one agent that is out, and when it comes back', () => {
    const summary = runway(
      [
        report({ runtime: runtimeId('alpha'), lanes: [lane({ id: 'w', usedPercent: 100, resetsAt: NOON + 2 * DAY })] }),
        report({ runtime: runtimeId('beta'), lanes: [lane({ id: 'w', usedPercent: 10 })] }),
      ],
      nameFor,
      NOON,
    )
    expect(summary.headline).toBe('alpha is out of quota.')
    expect(summary.detail).toBe('Back in 2d · 2 of 2 runtimes report usage')
  })

  it('counts them once there is more than one', () => {
    const out = (id: string): UsageReport =>
      report({ runtime: runtimeId(id), lanes: [lane({ id: 'w', usedPercent: 100, resetsAt: NOON + DAY })] })
    expect(runway([out('a'), out('b')], nameFor, NOON).headline).toBe('2 runtimes are out of quota.')
  })

  it('says so plainly when nothing is close', () => {
    const summary = runway([report({ lanes: [lane({ id: 'w', usedPercent: 5 })] })], nameFor, NOON)
    expect(summary.headline).toBeNull()
  })

  it('includes a reported stop without figures in the runway summary', () => {
    const stopped = report({ reached: 'spend_limit_reached', fetchedAt: 0, error: { message: 'Refresh failed' } })
    const summary = runway([stopped], nameFor, NOON)
    expect(summary.exhausted).toEqual([stopped])
    expect(summary.nextReturn).toBeNull()
  })

  it('does not pretend an unmetered roster is healthy', () => {
    expect(runway([report({})], nameFor, NOON).headline).toBe('No runtime here reports plan usage.')
    // Another sign-in's figures are not the agent's, so they are still not
    // "plan usage" here — but the line says what the card below is showing,
    // rather than contradicting it (#769, found launching the app).
    const other = {
      whose: 'agy CLI sign-in',
      lanes: [lane({ id: 'gemini-weekly', usedPercent: 100, scope: 'Gemini Models' })],
      reached: 'gemini-weekly',
      fetchedAt: NOON,
      staleAfterMs: HOUR,
    }
    const borrowed = runway([report({ unverified: other })], nameFor, NOON)
    expect(borrowed.headline).toBe("No runtime here reports its own plan usage — a shows another sign-in's.")
    expect(borrowed.metered).toBe(0)
    expect(borrowed.exhausted).toEqual([])
  })

  it('counts a prepaid balance as usage reported, and says one below zero as overdrawn, as its card does', () => {
    // Amp and Cline have a balance and nothing else. The line above the cards
    // once said "No agent here reports plan usage." beside a card reading
    // "Limit reached" for an overdrawn Cline account.
    const funded = report({ runtime: runtimeId('amp'), credits: { remaining: 10, unit: 'USD' } })
    const overdrawn = report({ runtime: runtimeId('cline'), credits: { remaining: -0.016, unit: 'USD' }, reached: 'credits' })
    const healthy = runway([funded, report({})], nameFor, NOON)
    expect(healthy.headline).toBeNull()
    expect(healthy.metered).toBe(1)
    const spent = runway([funded, overdrawn], nameFor, NOON)
    expect(spent.exhausted).toEqual([overdrawn])
    expect(spent.headline).toBe(`${nameFor(overdrawn)} is overdrawn.`)
    // At zero with no `reached` from the source, the card says Out, so the line above it does too.
    const empty = report({ runtime: runtimeId('amp'), credits: { remaining: 0, unit: 'USD' } })
    expect(runway([empty, report({})], nameFor, NOON).headline).toBe(`${nameFor(empty)} is out of credits.`)
    // A balance that cannot be named is not one.
    expect(runway([report({ credits: { remaining: Number.NaN, unit: 'USD' } })], nameFor, NOON).metered).toBe(0)
  })

  it('calls more than one spent account by what it actually ran out of', () => {
    // Two spent balances have no quota at all; the plural line used to say
    // "quota" for them regardless (#772, review round 4).
    const ampOut = report({ runtime: runtimeId('amp'), credits: { remaining: 0, unit: 'USD' }, reached: 'credits' })
    const clineOut = report({ runtime: runtimeId('cline'), credits: { remaining: -0.016, unit: 'USD' }, reached: 'credits' })
    const windowOut = report({
      runtime: runtimeId('alpha'),
      lanes: [lane({ id: 'w', usedPercent: 100 })],
      reached: 'w',
    })
    expect(runway([ampOut, clineOut], nameFor, NOON).headline).toBe('2 runtimes are out of credits.')
    expect(runway([windowOut, report({ runtime: runtimeId('beta'), lanes: [lane({ id: 'w2', usedPercent: 100 })], reached: 'w2' })], nameFor, NOON).headline).toBe(
      '2 runtimes are out of quota.',
    )
    expect(runway([ampOut, windowOut], nameFor, NOON).headline).toBe('2 runtimes are out of credits or quota.')
    // A debt the source reached beside a healthy key limit is credits too, not quota.
    const keyDebt = report({
      runtime: runtimeId('router'),
      lanes: [lane({ id: 'key', usedPercent: 20 })],
      credits: { remaining: -0.4, unit: 'USD' },
      reached: 'credits',
    })
    expect(runway([ampOut, keyDebt], nameFor, NOON).headline).toBe('2 runtimes are out of credits.')
  })

  it('treats a reached limit as out even when the lane reads fine', () => {
    const summary = runway(
      [report({ runtime: runtimeId('alpha'), reached: 'rate_limit_reached', lanes: [lane({ id: 'w', usedPercent: 40 })] })],
      nameFor,
      NOON,
    )
    expect(summary.exhausted).toHaveLength(1)
  })
})

describe('spendHint', () => {
  it('says what the money band is made of, and never calls an agent’s own cost a list price', () => {
    expect(spendHint('listPrice')).toBe('what these tokens would have cost at public API rates. Not a bill.')
    expect(spendHint(undefined)).toBe(spendHint('listPrice'))
    expect(spendHint('vendorMetered')).toBe('what the runtimes recorded these tokens cost.')
    expect(spendHint('mixed')).toContain('what the runtimes recorded')
    expect(spendHint('mixed')).toContain('public API rates')
  })
})

describe('costClause', () => {
  it('calls the work public-rate cost only when every price is a public one', () => {
    expect(costClause('listPrice')).toBe('what the work cost at public rates')
    expect(costClause(undefined)).toBe(costClause('listPrice'))
    expect(costClause('vendorMetered')).not.toContain('public rates')
    expect(costClause('mixed')).toBe('what the work cost as the runtimes recorded it or at public rates')
  })
})

describe('pricedNote', () => {
  it('claims a public price for every call only when every price is one', () => {
    expect(pricedNote(0, 'listPrice')).toBe('Every call in this window has a public price, so these figures are exact.')
    expect(pricedNote(0, undefined)).toBe(pricedNote(0, 'listPrice'))
    expect(pricedNote(0, 'vendorMetered')).not.toContain('public price')
    expect(pricedNote(0, 'vendorMetered')).toContain('its runtime recorded')
    expect(pricedNote(0, 'mixed')).toContain("its runtime's record or a public price")
  })

  it('names the rows that are short, whatever priced the rest', () => {
    expect(pricedNote(1, 'mixed')).toBe(
      'One of these rows includes a model with no public price, so the real cost is higher than shown.',
    )
    expect(pricedNote(3, 'listPrice')).toBe(
      '3 of these rows include models with no public price, so the real cost is higher than shown.',
    )
  })
})

describe('provenanceLabel', () => {
  it('names no pricing basis for a value outside the protocol union', () => {
    expect(provenanceLabel({ provenance: 'priced' as never })).toBe('Pricing method unknown')
  })
})

describe('formatting', () => {
  it('rounds a countdown to the unit a person would say', () => {
    expect(formatCountdown(47.9 * HOUR)).toBe('2d')
    expect(formatCountdown(2 * DAY + 9 * HOUR)).toBe('2d 9h')
    expect(formatCountdown(3 * HOUR + 20 * MINUTE)).toBe('3h 20m')
    expect(formatCountdown(45 * MINUTE)).toBe('45m')
    expect(formatCountdown(-1)).toBeNull()
  })

  it('rolls a rounded unit over into the next one at every boundary (#107)', () => {
    // Just under a day: 59.5 minutes rounds to 60, which carries into a
    // twenty-fourth hour — a count only the day branch has a word for.
    expect(formatCountdown(23 * HOUR + 59 * MINUTE + 40 * 1000)).toBe('1d')
    expect(formatCountdown(23 * HOUR + 59 * MINUTE + 30 * 1000)).toBe('1d')
    expect(formatCountdown(23 * HOUR + 59 * MINUTE + 29 * 1000)).toBe('23h 59m')
    expect(formatCountdown(23 * HOUR + 29 * MINUTE)).toBe('23h 29m')
    // The same carry below that boundary stays in hours.
    expect(formatCountdown(HOUR + 59 * MINUTE + 40 * 1000)).toBe('2h')
    // Just under an hour — the one boundary left where a rounded unit did not
    // roll over, so a reset 59½ minutes away read "60m".
    expect(formatCountdown(59 * MINUTE + 30 * 1000)).toBe('1h')
    expect(formatCountdown(59 * MINUTE + 29 * 1000)).toBe('59m')
    // The short form has the same boundaries.
    expect(formatCountdownShort(23 * HOUR + 59 * MINUTE + 40 * 1000)).toBe('1d')
    expect(formatCountdownShort(23 * HOUR + 29 * MINUTE)).toBe('23h')
    expect(formatCountdownShort(59 * MINUTE + 30 * 1000)).toBe('1h')
    expect(formatCountdownShort(59 * MINUTE + 29 * 1000)).toBe('59m')
  })

  it('carries the rollover to the card, not just the helper', () => {
    const near = NOON + 23 * HOUR + 59 * MINUTE + 40 * 1000
    const view = describeReport(
      report({ lanes: [lane({ id: 'weekly', label: 'Weekly', usedPercent: 72, resetsAt: near })] }),
      { now: NOON, maxLanes: 2 },
    )
    expect(view.hero?.countdown).toBe('1d')
    expect(view.hero?.shortCountdown).toBe('1d')
  })

  it('spends cents only where they carry information', () => {
    expect(formatMoney(2.92)).toBe('$2.92')
    expect(formatMoney(373.01)).toBe('$373.01')
    expect(formatMoney(0)).toBe('$0')
  })

  it('says just now before it says a number', () => {
    expect(formatAge(NOON - 10_000, NOON)).toBe('just now')
    expect(formatAge(0, NOON)).toBe('read time unknown')
    expect(formatAge(NOON - 2 * MINUTE, NOON)).toBe('2m ago')
  })

  it('rounds an age down, as the phone does, so 14h 50m reads 14h ago (#2150)', () => {
    expect(formatAge(NOON - (14 * 60 + 50) * MINUTE, NOON)).toBe('14h ago')
    expect(formatAge(NOON - 50 * MINUTE, NOON)).toBe('50m ago')
  })

  it('reads a plan the same on every badge, without rewriting what the source wrote', () => {
    // Codex reports its login method, in lower case; Cursor already title-cases.
    expect(planLabel('team')).toBe('Team')
    expect(planLabel('pro trial')).toBe('Pro Trial')
    // An identifier written with underscores reads as words, not as a symbol.
    expect(planLabel('self_serve_team')).toBe('Self Serve Team')
    expect(planLabel(' __team__ ')).toBe('Team')
    // Nothing but underscores is no name, never a blank one.
    expect(planLabel('___')).toBeNull()
    expect(planLabel('Max 20x')).toBe('Max 20x')
    expect(planLabel('Pro')).toBe('Pro')
    expect(planLabel('  ')).toBeNull()
    expect(planLabel(null)).toBeNull()
  })
})

describe('workingAccount', () => {
  const spent = (account: string, resetsAt: number | null) =>
    report({
      account,
      lanes: [lane({ id: 'weekly', usedPercent: 100, resetsAt })],
      reached: 'weekly',
    })

  it('picks the account with most left, since either one will run the turn', () => {
    const chosen = workingAccount([
      report({ account: 'work', lanes: [lane({ id: 'weekly', usedPercent: 91 })] }),
      report({ account: 'personal', lanes: [lane({ id: 'weekly', usedPercent: 12 })] }),
    ])
    expect(chosen?.account).toBe('personal')
  })

  it('does not let a spent account speak for an agent that has a working one', () => {
    const chosen = workingAccount([spent('work', NOON + HOUR), report({ account: 'personal', lanes: [lane({ id: 'weekly', usedPercent: 30 })] })])
    expect(chosen?.account).toBe('personal')
  })

  it('prefers a measured account to an unmeasured one, because silence is not evidence', () => {
    const chosen = workingAccount([
      report({ account: 'quiet', lanes: [] }),
      report({ account: 'loud', lanes: [lane({ id: 'weekly', usedPercent: 97 })] }),
    ])
    expect(chosen?.account).toBe('loud')
  })

  it('falls back to the soonest return when every account is spent', () => {
    const chosen = workingAccount([spent('later', NOON + 3 * HOUR), spent('sooner', NOON + HOUR)])
    expect(chosen?.account).toBe('sooner')
  })

  it('keeps the source order on a tie, and has nothing to say about nothing', () => {
    const chosen = workingAccount([
      report({ account: 'first', lanes: [lane({ id: 'weekly', usedPercent: 40 })] }),
      report({ account: 'second', lanes: [lane({ id: 'weekly', usedPercent: 40 })] }),
    ])
    expect(chosen?.account).toBe('first')
    expect(workingAccount([])).toBeNull()
  })
})

 it('formats meter resets with the same two-unit countdown and quiet missing value', () => {
  expect(formatResetCountdown(3 * DAY)).toBe('in 3 d')
  expect(formatResetCountdown(2 * HOUR + 14 * MINUTE)).toBe('in 2 h 14 m')
  expect(formatResetCountdown(null)).toBe('—')
  expect(formatResetCountdown(-1)).toBe('—')
 })

describe('standingSentence', () => {
  const at = (hours: number): number => NOON + hours * HOUR

  it('says a lasting window as its reset time, and a spent one as when it is back', () => {
    const lasting = usageStandingOf(report({ lanes: [lane({ id: 'session', usedPercent: 30, windowMinutes: 300, resetsAt: at(1) })] }), NOON)
    expect(standingSentence(lasting, NOON)).toMatch(/^Lasts to its \d{1,2}:00 PM reset$/)
    const spent = usageStandingOf(report({ lanes: [lane({ id: 'weekly', usedPercent: 100, resetsAt: at(3 * 24) })] }), NOON)
    expect(spent.status).toBe('out')
    expect(standingSentence(spent, NOON)).toMatch(/^Back [A-Z][a-z]{2} \d{1,2}:00 PM$/)
  })

  it('says a window that will not last as the time it runs out, before its reset', () => {
    const short = usageStandingOf(report({ lanes: [lane({ id: 'session', usedPercent: 60, windowMinutes: 300, resetsAt: at(4) })] }), NOON)
    expect(short.status).toBe('short')
    expect(standingSentence(short, NOON)).toMatch(/^Runs out ~12:40 PM, before its 4:00 PM reset$/)
  })

  it('gives a lane no reset clock once its reset has passed', () => {
    const view = describeReport(report({ lanes: [lane({ id: 'weekly', usedPercent: 100, scope: 'Opus', resetsAt: at(-2) })] }), { now: NOON })
    expect(view.all[0]?.resetClock).toBeNull()
  })

  it('says no Back time once the reset has passed but the report has not been read again', () => {
    const spent = usageStandingOf(report({ lanes: [lane({ id: 'weekly', usedPercent: 100, resetsAt: at(-2) })] }), NOON)
    expect(spent.status).toBe('out')
    expect(standingSentence(spent, NOON)).toBeNull()
  })

  it('never says pace in words that need a legend', () => {
    const text = [30, 60, 95].map((used) =>
      standingSentence(usageStandingOf(report({ lanes: [lane({ id: 's', usedPercent: used, windowMinutes: 300, resetsAt: at(2) })] }), NOON), NOON),
    )
    for (const line of text) expect(line ?? '').not.toMatch(/pace/)
  })
})

describe('rightNow', () => {
  const name = (r: UsageReport): string => (r.runtime === runtimeId('a') ? 'Agent A' : 'Agent B')

  it('names the agent with the most room, and the one that is out with when it is back', () => {
    const line = rightNow(
      [
        report({ runtime: runtimeId('a'), lanes: [lane({ id: 'session', usedPercent: 15, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })] }),
        report({ runtime: runtimeId('b'), lanes: [lane({ id: 'session', usedPercent: 100, windowMinutes: 300, resetsAt: NOON + 2 * HOUR })] }),
      ],
      name,
      NOON,
    )
    expect(line).toBe('Start on Agent A — 85% left, and it lasts to its 4:00 PM reset. Agent B is out until 2:00 PM.')
  })

  it('says when the first agent is back when nothing has room', () => {
    const line = rightNow(
      [
        report({ runtime: runtimeId('a'), lanes: [lane({ id: 'w', usedPercent: 100, windowMinutes: 300, resetsAt: NOON + 3 * HOUR })] }),
        report({ runtime: runtimeId('b'), lanes: [lane({ id: 'w', usedPercent: 100, windowMinutes: 300, resetsAt: NOON + HOUR })] }),
      ],
      name,
      NOON,
    )
    expect(line).toBe('Nothing has room right now — Agent B is back first, at 1:00 PM.')
  })

  it('recommends nothing while an account with no window failed to read', () => {
    const line = rightNow(
      [
        report({ runtime: runtimeId('a'), lanes: [lane({ id: 'session', usedPercent: 15, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })] }),
        report({ runtime: runtimeId('b'), lanes: [lane({ id: 'session', usedPercent: 40, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })] }),
        report({ runtime: runtimeId('c'), account: 'jane@example.com', error: { message: 'HTTP 503' } as UsageReport['error'] }),
      ],
      name,
      NOON,
    )
    expect(line).toBeNull()
  })

  it('makes no nothing-has-room claim while one reading is unknown', () => {
    const line = rightNow(
      [
        report({ runtime: runtimeId('a'), lanes: [lane({ id: 'w', usedPercent: 100, windowMinutes: 300, resetsAt: NOON + HOUR })] }),
        report({ runtime: runtimeId('b'), lanes: [lane({ id: 'w', usedPercent: 20, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })], error: { message: 'no answer' } }),
      ],
      name,
      NOON,
    )
    expect(line).toBeNull()
  })

  it('makes no nothing-has-room claim while a balance-only account still has credit', () => {
    const line = rightNow(
      [
        report({ runtime: runtimeId('a'), lanes: [lane({ id: 'w', usedPercent: 100, windowMinutes: 300, resetsAt: NOON + 3 * HOUR })] }),
        report({ runtime: runtimeId('b'), lanes: [lane({ id: 'w', usedPercent: 100, windowMinutes: 300, resetsAt: NOON + HOUR })] }),
        report({ runtime: runtimeId('c'), lanes: [], credits: { remaining: 12, unit: 'USD' } as UsageReport['credits'] }),
      ],
      name,
      NOON,
    )
    expect(line).toBeNull()
  })

  it('recommends nothing while another account has a window with no reading', () => {
    const line = rightNow(
      [
        report({ runtime: runtimeId('a'), lanes: [lane({ id: 'w', usedPercent: 40, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })] }),
        report({ runtime: runtimeId('b'), lanes: [lane({ id: 'g', usedPercent: 0, usageKnown: false, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })] }),
      ],
      name,
      NOON,
    )
    expect(line).toBeNull()
  })

  it('recommends nothing while another account read failed, even with a cached figure', () => {
    const line = rightNow(
      [
        report({ runtime: runtimeId('a'), lanes: [lane({ id: 'w', usedPercent: 40, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })] }),
        report({ runtime: runtimeId('b'), lanes: [lane({ id: 'w', usedPercent: 10, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })], error: { message: 'no answer' } }),
      ],
      name,
      NOON,
    )
    expect(line).toBeNull()
  })

  it('recommends nothing beside a funded balance-only account it cannot weigh', () => {
    const line = rightNow(
      [
        report({ runtime: runtimeId('a'), lanes: [lane({ id: 'w', usedPercent: 40, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })] }),
        report({ runtime: runtimeId('b'), lanes: [lane({ id: 'w', usedPercent: 70, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })] }),
        report({ runtime: runtimeId('c'), lanes: [], credits: { remaining: 12, unit: 'USD' } as UsageReport['credits'] }),
      ],
      name,
      NOON,
    )
    expect(line).toBeNull()
  })

  it('makes no back-first claim while an account is overdrawn, since a top-up can beat any reset', () => {
    const line = rightNow(
      [
        report({ runtime: runtimeId('a'), lanes: [lane({ id: 'key', usedPercent: 20, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })], credits: { remaining: -0.4, unit: 'USD' } as UsageReport['credits'], reached: 'credits' }),
        report({ runtime: runtimeId('b'), lanes: [lane({ id: 'w', usedPercent: 100, windowMinutes: 300, resetsAt: NOON + HOUR })] }),
      ],
      name,
      NOON,
    )
    expect(line).toBeNull()
  })

  it('recommends nothing when two of one name have no account to tell them apart', () => {
    const line = rightNow(
      [
        report({ runtime: runtimeId('a'), lanes: [lane({ id: 'session', usedPercent: 15, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })] }),
        report({ runtime: runtimeId('b'), lanes: [lane({ id: 'session', usedPercent: 60, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })] }),
      ],
      () => 'Agent',
      NOON,
    )
    expect(line).toBeNull()
  })

  it('names the account when two runtimes share one name', () => {
    const line = rightNow(
      [
        report({ runtime: runtimeId('a'), account: 'jane@example.com', lanes: [lane({ id: 'session', usedPercent: 15, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })] }),
        report({ runtime: runtimeId('b'), account: 'dev@example.com', lanes: [lane({ id: 'session', usedPercent: 60, windowMinutes: 300, resetsAt: NOON + 4 * HOUR })] }),
      ],
      () => 'Agent',
      NOON,
    )
    expect(line).toMatch(/^Start on Agent \(jane@example\.com\) — 85% left/)
  })

  it('has nothing to choose between with one measured account', () => {
    expect(rightNow([report({ lanes: [lane({ id: 'w', usedPercent: 10 })] })], name, NOON)).toBeNull()
  })
})

describe('pacingNote', () => {
  const name = (): string => 'Agent A'
  const weekly = (usedPercent: number, resetsAt: number): UsageLane =>
    lane({ id: 'weekly', label: 'Weekly', usedPercent, windowMinutes: 10_080, resetsAt })

  it('names the account whose window refills soon with most of it unspent, with its reset (Q15)', () => {
    const line = pacingNote(
      [
        report({ account: 'dev@example.com', lanes: [weekly(10, NOON + 6 * DAY)] }),
        report({ account: 'team@acme.dev', lanes: [weekly(30, NOON + 20 * HOUR)] }),
      ],
      name,
      NOON,
    )
    expect(line).toBe(`Use Agent A (team@acme.dev) first — its Weekly has 70% left and resets ${new Date(NOON + 20 * HOUR).toLocaleDateString(undefined, { weekday: 'short' })} 8:00 AM.`)
  })

  it('says nothing when no allowance is about to be lost', () => {
    expect(pacingNote(
      [
        report({ account: 'dev@example.com', lanes: [weekly(10, NOON + 6 * DAY)] }),
        report({ account: 'team@acme.dev', lanes: [weekly(30, NOON + 5 * DAY)] }),
      ],
      name,
      NOON,
    )).toBeNull()
  })

  it('never decides on a failed refresh, whatever its kept figures say', () => {
    expect(pacingNote(
      [
        report({ account: 'dev@example.com', lanes: [weekly(10, NOON + 6 * DAY)] }),
        report({ account: 'team@acme.dev', lanes: [weekly(30, NOON + 20 * HOUR)], error: { message: 'HTTP 503' } as UsageReport['error'] }),
      ],
      name,
      NOON,
    )).toBeNull()
  })

  it('has no first to name with one account', () => {
    expect(pacingNote([report({ lanes: [weekly(30, NOON + 20 * HOUR)] })], name, NOON)).toBeNull()
  })
})

describe('the countdown the Lead is told (#2174)', () => {
  it('is the Dashboard\'s own formatter, from the protocol, so the host and the UI say the same words', () => {
    expect(formatCountdown).toBe(protocol.formatCountdown)
    expect(formatResetCountdown).toBe(protocol.formatResetCountdown)
    expect(formatCountdownShort).toBe(protocol.formatCountdownShort)
    expect(formatResetCountdown(21.14 * DAY)).toBe(`in ${protocol.formatResetIn(21.14 * DAY)}`)
  })
})


describe('Host time usage presentation', () => {
  it.each(['straddled', 'expired'])('withholds reset wording when freshness is %s', kind => {
    const reading = report({ fetchedAt: NOON - 1000, staleAfterMs: 1050, lanes: [lane({ id: 'weekly', usedPercent: 100, resetsAt: NOON + 3 * DAY })], reached: 'weekly' })
    const interval = kind === 'straddled' ? { lowerMs: NOON, upperMs: NOON + 100 } : { lowerMs: NOON + 100, upperMs: NOON + 200 }
    const view = describeHostReport(reading, interval)
    expect(view.stale).toBe(true)
    for (const item of [view.hero, view.reachedLane, ...view.lanes, ...view.all].filter(Boolean)) {
      expect(item).toMatchObject({ countdown: null, shortCountdown: null, resetCountdown: '—', resetClock: null, remainingPercent: 0 })
    }
    expect(reading.fetchedAt).toBe(NOON - 1000)
  })

  it('retains reset wording when both endpoints see a fresh reading', () => {
    const reading = report({ lanes: [lane({ id: 'weekly', usedPercent: 50, resetsAt: NOON + 3 * DAY })] })
    const view = describeHostReport(reading, { lowerMs: NOON, upperMs: NOON + 1 })
    expect(view.stale).toBe(false)
    expect(view.hero?.resetCountdown).not.toBe('—')
    expect(view.hero?.resetClock).not.toBeNull()
  })
  it('qualifies freshness across the entire interval and leaves unsupported time unverified', () => {
    const reading = report({ fetchedAt: NOON - MINUTE })
    for (const offset of [-30 * MINUTE, 30 * MINUTE]) {
      expect(describeReport(reading, { now: NOON + offset }).stale).toBe(true)
      expect(describeHostReport(reading, { lowerMs: NOON, upperMs: NOON + 100 }).stale).toBe(false)
    }
    expect(describeHostReport(reading, null)).toMatchObject({ stale: true, age: 'read time unverified' })
    expect(describeHostReport(reading, { lowerMs: NOON + 3 * MINUTE, upperMs: NOON + 4 * MINUTE }).stale).toBe(true)
  })
  it('keeps a stable narrow-interval burn and pace at Host time', () => {
    const reading = report({ lanes: [lane({ id: 'weekly', usedPercent: 70, windowMinutes: 10_080, resetsAt: NOON + 3 * DAY })] })
    const expected = describeReport(reading, { now: NOON })
    const actual = describeHostReport(reading, { lowerMs: NOON, upperMs: NOON + 1 })
    expect(expected.pace).not.toBeNull()
    expect(actual.pace?.text).toBe(expected.pace?.text)
    expect(actual.hero?.burn?.status).toBe(expected.hero?.burn?.status)
    expect(actual.hero?.burn).not.toBeNull()
  })
  it('withholds chart geometry that differs across a wide but fresh interval', () => {
    const reading = report({ staleAfterMs: DAY, lanes: [lane({ id: 'weekly', usedPercent: 70, windowMinutes: 10_080, resetsAt: NOON + 3 * DAY })] })
    const actual = describeHostReport(reading, { lowerMs: NOON, upperMs: NOON + HOUR })
    expect(actual.stale).toBe(false)
    expect(actual.hero?.burn).toBeNull()
  })
  it('withholds burn and pace when the interval crosses a reset', () => {
    const reading = report({ lanes: [lane({ id: 'weekly', usedPercent: 70, windowMinutes: 10_080, resetsAt: NOON + 50 })] })
    const actual = describeHostReport(reading, { lowerMs: NOON, upperMs: NOON + 100 })
    expect(actual.hero?.burn).toBeNull()
    expect(actual.pace).toBeNull()
  })
  it('does not present a countdown when uncertainty straddles a reset', () => {
    const reading = report({ lanes: [lane({ id: 'weekly', usedPercent: 100, resetsAt: NOON + 50 })] })
    const view = describeHostReport(reading, { lowerMs: NOON, upperMs: NOON + 100 })
    expect(view.stale).toBe(true)
    expect(view.hero?.countdown).toBeNull()
    expect(view.hero?.resetClock).toBeNull()
  })
})

it("says what an agent's spend today counts, and whether it is a price or a bill", () => {
  expect(todaySpendTitle('listPrice')).toBe('Everything this agent ran on this Mac today, in HarnessDesk or not, priced at public API rates. An estimate, not a bill.')
  expect(todaySpendTitle('vendorMetered')).toBe('Everything this agent ran on this Mac today, in HarnessDesk or not, at the cost the agent recorded.')
  expect(todaySpendTitle('mixed')).toMatch(/Not all of it is a bill\.$/)
})

// Blind review, round 28: "Ready" stood over "Monthly credits 0%" with no word why.
describe('a window whose figure alone would mislead', () => {
  const NOW = Date.UTC(2026, 11, 10, 12)
  const weekly = lane({ id: 'weekly', usedPercent: 52 })
  const credits = lane({ id: 'credits', usedPercent: 100, label: 'Monthly credits', beyondPlan: true })
  it('says an empty credit cap stops nothing while the plan has room, and marks it as extra credit', () => {
    const view = describeLane(credits, NOW, [weekly, credits])
    expect(view.extra).toBe(true)
    expect(view.note).toBe('Extra credit on top of the plan. None is left, which stops nothing while the plan still has room.')
    expect(describeLane(weekly, NOW, [weekly, credits]).note).toBeNull()
  })
  it('says so differently once the plan is used up too, and nothing for a cap that is the whole allowance', () => {
    const spent = { ...weekly, usedPercent: 100 }
    expect(describeLane(credits, NOW, [spent, credits]).note).toMatch(/the plan is used up too, so work waits/)
    expect(describeLane({ ...credits, usedPercent: 10 }, NOW, [spent, credits]).note).toMatch(/The plan is used up, so work draws on this now/)
    expect(describeLane(credits, NOW, [credits]).note).toBeNull()
  })
  it('says one used-up model leaves the others working', () => {
    const fable = lane({ id: 'weekly:fable', usedPercent: 100, scope: 'Fable' })
    expect(describeLane(fable, NOW, [weekly, fable]).note).toBe('Only Fable is used up. Other models still work.')
  })
})
