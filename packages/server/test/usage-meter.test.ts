import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { LIMIT_REACHED, bindingLane, usageStandingOf, type UsageReport } from '@harnessdesk/protocol'

import { tempDir } from './scratch.js'

import { ClaudeFileMeter } from '../src/usage/claude-file.js'
import { allowanceOfReport, limitReadingOf } from '../src/usage/limit-reading.js'
import { planStandingOf } from '../src/usage/plan-standing.js'

/**
 * The file-backed meter, against the shape the agent actually writes.
 *
 * The fixtures are trimmed copies of a real cache: what matters is that a
 * model-scoped lane keeps its scope and its severity, that an older file with
 * only the two named windows still reports, and that an absent or unusable
 * file is silence rather than an error.
 */

const scratch = (): string => tempDir('hd-meter-')

const RESET = '2026-08-26T01:00:00.000Z'

const file = (body: unknown): string => {
  const dir = scratch()
  const path = join(dir, '.claude.json')
  writeFileSync(path, JSON.stringify(body))
  return path
}

test('a cache without an observation timestamp is never made fresh by reading it', async () => {
  const path = file({ cachedUsageUtilization: { utilization: { seven_day: { utilization: 0 } } } })
  assert.equal((await new ClaudeFileMeter(path).read())?.fetchedAt, 0)
})

test('inactive scoped limits do not become measured allowances', async () => {
  const path = file({ cachedUsageUtilization: { fetchedAtMs: 1, utilization: { limits: [
    { kind: 'weekly_all', group: 'weekly', percent: 99, is_active: true },
    { kind: 'weekly_scoped', group: 'weekly', percent: 0, is_active: false, scope: { model: { display_name: 'Fable' } } },
  ] } } })
  assert.deepEqual((await new ClaudeFileMeter(path).read())?.lanes.map(lane => lane.usedPercent), [99])
})

test('the account\'s own weekly stays when a model\'s limit is the tighter, active one', async () => {
  const path = file({ cachedUsageUtilization: { fetchedAtMs: 1, utilization: { seven_day: { utilization: 96 }, limits: [
    { kind: 'weekly_all', group: 'weekly', percent: 96, severity: 'critical', resets_at: RESET, is_active: false },
    { kind: 'weekly_scoped', group: 'weekly', percent: 97, severity: 'critical', resets_at: RESET, is_active: true, scope: { model: { id: null, display_name: 'Fable' } } },
  ] } } })
  const lanes = (await new ClaudeFileMeter(path).read())!.lanes
  assert.deepEqual(lanes.map(lane => [lane.id, lane.usedPercent]), [['weekly_all', 96], ['weekly_scoped:fable', 97]])
  assert.equal(bindingLane(lanes)?.id, 'weekly_all', 'the account is led by the limit that stops all work')
})

test('a spent model that is not in use stays a figure: nothing reached, nothing spent, nothing to wait for', async () => {
  const now = Date.now()
  const at = (hours: number): string => new Date(now + hours * 3_600_000).toISOString()
  const rows = (session: number, weekly: number, model: number, active: 'session' | 'weekly' | 'model') => file({ cachedUsageUtilization: { fetchedAtMs: now, utilization: { limits: [
    { kind: 'session', group: 'session', percent: session, severity: session >= 100 ? 'critical' : 'normal', resets_at: at(2), is_active: active === 'session' },
    { kind: 'weekly_all', group: 'weekly', percent: weekly, severity: weekly >= 100 ? 'critical' : 'normal', resets_at: at(70), is_active: active === 'weekly' },
    { kind: 'weekly_scoped', group: 'weekly', percent: model, severity: model >= 100 ? 'critical' : 'normal', resets_at: at(90), is_active: active === 'model', scope: { model: { display_name: 'Fable' } } },
  ] } } })
  const read = async (path: string): Promise<UsageReport> =>
    ({ runtime: 'claude', spend: null, error: null, source: { kind: 'file', label: 'test' }, ...(await new ClaudeFileMeter(path).read())! }) as unknown as UsageReport
  const all = (one: UsageReport) => ({ reached: one.reached, allowance: allowanceOfReport(one, now), plan: planStandingOf(one, now), meter: limitReadingOf(one, now) })

  const other = await read(rows(40, 60, 100, 'session'))
  assert.deepEqual(other.lanes.map(lane => [lane.id, lane.usedPercent, lane.inactive ?? false]),
    [['session', 40, false], ['weekly_all', 60, false], ['weekly_scoped:fable', 100, true]], 'its figure is shown')
  assert.deepEqual(all(other), { reached: null, allowance: 'available', plan: 'covered',
    meter: { reached: false, blocked: false, resetsAt: Date.parse(at(2)), known: true } })

  // The account's own weekly is spent while its source marks another limit: it stops all work, and its reset is the one to wait for.
  const out = await read(rows(100, 100, 100, 'session'))
  assert.deepEqual(all(out), { reached: 'weekly_all', allowance: 'spent', plan: 'past',
    meter: { reached: true, blocked: true, resetsAt: Date.parse(at(70)), known: true } })

  // The model in use is spent: the refused turn was its limit, and the account itself is not out.
  const model = await read(rows(40, 60, 100, 'model'))
  assert.deepEqual([model.reached, limitReadingOf(model, now)?.blocked, limitReadingOf(model, now)?.reached], ['weekly_scoped:fable', false, true])

  // A window the source does not call critical can still be the one that keeps the account out.
  const both = { ...out, lanes: out.lanes.map(lane => lane.id === 'weekly_all' ? { ...lane, severity: null } : lane), reached: 'session' }
  assert.equal(limitReadingOf(both, now)?.resetsAt, Date.parse(at(70)))
  assert.equal(limitReadingOf({ ...other, reached: 'spend_limit_reached' }, now)?.resetsAt, null)
  // An agent that says only that a limit was reached is out until what is spent among its own figures refills.
  assert.deepEqual(limitReadingOf({ ...out, reached: LIMIT_REACHED }, now), { reached: true, blocked: true, resetsAt: Date.parse(at(70)), known: true })

  // Figures of models nobody uses say nothing of the account: neither room nor a stop.
  for (const percent of [0, 100]) {
    const alone = await read(file({ cachedUsageUtilization: { fetchedAtMs: now, utilization: { limits: [
      { kind: 'weekly_scoped', percent, severity: 'critical', is_active: false, scope: { model: { display_name: 'Fable' } } }] } } }))
    assert.deepEqual([alone.lanes.length, alone.reached, allowanceOfReport(alone, now), usageStandingOf(alone, now).status], [1, null, 'unknown', 'unknown'])
  }
})

test('a limit for one model that names no model is still not the account\'s', async () => {
  for (const scope of [{ model: { id: null, display_name: null } }, null]) {
    const reading = await new ClaudeFileMeter(file({ cachedUsageUtilization: { fetchedAtMs: 1, utilization: { limits: [
      { kind: 'session', percent: 40, severity: 'normal', is_active: true, scope: { model: null, surface: null } },
      { kind: 'weekly_all', percent: 60, severity: 'normal', is_active: false, scope: null },
      { kind: 'weekly_scoped', percent: 100, severity: 'critical', is_active: false, scope },
    ] } } })).read()
    assert.deepEqual(reading?.lanes?.map(lane => [lane.id, lane.scope, lane.inactive ?? false]),
      [['session', null, false], ['weekly_all', null, false], ['weekly_scoped:one-model', 'One model', true]])
    assert.equal(reading?.reached, null)
  }
})

test('the session and the whole week are the account\'s own, whatever scope is written beside them', async () => {
  const reading = await new ClaudeFileMeter(file({ cachedUsageUtilization: { fetchedAtMs: Date.parse(RESET), utilization: { limits: [
    { kind: 'session', percent: 40, is_active: true },
    { kind: 'weekly_all', percent: 100, severity: 'critical', is_active: false, scope: { surface: 'Desktop' } },
  ] } } })).read()
  assert.deepEqual(reading?.lanes.map(lane => [lane.id, lane.scope, lane.inactive ?? false]), [['session', null, false], ['weekly_all', null, false]])
  assert.equal(reading?.reached, 'weekly_all')
})

test('two limits that name their model alike each keep an id, so the one that was hit is the one waited for', async () => {
  const now = Date.parse('2026-12-24T18:00:00Z')
  const row = (hours: number, active: boolean) => ({ kind: 'weekly_scoped', percent: 100, severity: 'critical', is_active: active,
    resets_at: new Date(now + hours * 3_600_000).toISOString(), scope: { model: { id: null, display_name: null } } })
  const read = async (...rows: readonly object[]) => {
    const reading = await new ClaudeFileMeter(file({ cachedUsageUtilization: { fetchedAtMs: now, utilization: { limits: [{ kind: 'session', percent: 40 }, ...rows] } } })).read()
    return { ...reading, error: null } as unknown as UsageReport
  }
  const one = await read(row(1, false), row(72, true))
  assert.deepEqual(one.lanes.map(lane => lane.id), ['session', 'weekly_scoped:one-model', 'weekly_scoped:one-model-2'])
  assert.equal(one.reached, 'weekly_scoped:one-model-2')
  assert.equal(limitReadingOf(one, now)?.resetsAt, now + 72 * 3_600_000)
  // A number the source itself wrote is not taken twice either.
  const named = (display_name: string, hours: number, active: boolean) => ({ ...row(hours, active), scope: { model: { display_name } } })
  const three = await read(named('Fable', 1, false), named('Fable', 2, false), named('Fable 2', 72, true))
  assert.equal(new Set(three.lanes.map(lane => lane.id)).size, 4)
  assert.equal(limitReadingOf(three, now)?.resetsAt, now + 72 * 3_600_000)
  // An unused one is not shown, and still does not lend its id to the next.
  assert.deepEqual((await read({ ...row(1, false), percent: 0 }, row(72, true))).lanes.map(lane => lane.id), ['session', 'weekly_scoped:one-model-2'])
})

test('a spend limit that was reached is a reading of its own beside figures of models nobody uses', async () => {
  const now = Date.parse('2026-12-24T18:00:00Z')
  const read = async (percent: number, stopped: boolean) => new ClaudeFileMeter(file({ cachedUsageUtilization: { fetchedAtMs: now, utilization: {
    limits: [{ kind: 'weekly_scoped', percent, severity: 'critical', is_active: false, scope: { model: { display_name: 'Fable' } } }],
    extra_usage: { is_enabled: true, monthly_limit: 50, used_credits: 50, spend_limit_reached: stopped } } } })).read()
  for (const percent of [0, 100]) {
    const reading = await read(percent, true)
    assert.deepEqual([reading?.reached, reading?.credits?.remaining], ['spend_limit_reached', 0])
    const one = { ...reading, error: null } as unknown as UsageReport
    assert.deepEqual([allowanceOfReport(one, now), limitReadingOf(one, now)?.blocked, limitReadingOf(one, now)?.resetsAt], ['spent', true, null])
    // Without the stop, what is left to spend on top says nothing of the plan.
    const going = { ...await read(percent, false), error: null } as unknown as UsageReport
    assert.deepEqual([allowanceOfReport(going, now), usageStandingOf(going, now).status, planStandingOf(going, now)], ['unknown', 'unknown', 'unread'])
  }
})

test('figures of models nobody uses never let unattended work start', () => {
  const now = Date.parse('2026-12-24T18:00:00Z')
  const one = { runtime: 'claude', lanes: [{ id: 'weekly:fable', label: 'Weekly', scope: 'Fable', usedPercent: 100, windowMinutes: 10_080, resetsAt: null, inactive: true }],
    credits: null, reached: null, error: null, fetchedAt: now, staleAfterMs: 120_000 } as unknown as UsageReport
  assert.equal(allowanceOfReport(one, now), 'unknown')
  assert.equal(allowanceOfReport({ ...one, lanes: [] }, now), 'available', 'an account that reports no limits at all is not one of these')
  // Nor does a lane that only stands in for one nobody measured, unless a prepaid balance speaks for the account.
  const standIn = { ...one, lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 0, windowMinutes: 10_080, resetsAt: null, placeholder: true }] } as UsageReport
  assert.equal(allowanceOfReport(standIn, now), 'unknown')
  assert.equal(allowanceOfReport({ ...standIn, credits: { remaining: 5, unit: 'USD' } } as UsageReport, now), 'available')
})

test('scopes keep model ids and structured surface names when no model display name is supplied', async () => {
  const path = file({ cachedUsageUtilization: { fetchedAtMs: 1, utilization: { limits: [
    { kind: 'weekly_scoped', percent: 100, severity: 'critical', scope: { model: { id: 'sample-model' } } },
    { kind: 'daily_custom', group: 'daily', percent: 20, scope: { surface: { display_name: 'Desktop' } } },
  ] } } })
  const result = await new ClaudeFileMeter(path).read()
  assert.deepEqual(result?.lanes.map(lane => [lane.id, lane.scope]), [
    ['weekly_scoped:sample-model', 'sample-model'], ['daily_custom:desktop', 'Desktop'],
  ])
})

test('a cache for another OAuth account is not attributed to the current login', async () => {
  const path = file({ oauthAccount: { accountUuid: 'current', emailAddress: 'dev@example.com' },
    cachedUsageUtilization: { accountUuid: 'previous', fetchedAtMs: 1, utilization: { seven_day: { utilization: 0 } } } })
  assert.equal(await new ClaudeFileMeter(path).read(), null)
})

test('reads every lane the agent cached, with its scope and its severity', async () => {
  const path = file({
    cachedUsageUtilization: {
      fetchedAtMs: 1_787_525_595_363,
      utilization: {
        limits: [
          { kind: 'session', group: 'session', percent: 29, severity: 'normal', resets_at: RESET },
          { kind: 'weekly_all', group: 'weekly', percent: 72, severity: 'normal', resets_at: RESET },
          {
            kind: 'weekly_scoped',
            group: 'weekly',
            percent: 100,
            severity: 'critical',
            resets_at: RESET,
            scope: { model: { id: null, display_name: 'Fable' } },
          },
        ],
      },
    },
    oauthAccount: { emailAddress: 'someone@example.com', organizationRateLimitTier: 'default_claude_max_20x' },
  })

  const reading = await new ClaudeFileMeter(path).read()
  assert.ok(reading)
  assert.equal(reading.account, 'someone@example.com')
  assert.equal(reading.plan, 'Max 20x', 'a tier id is not something to show a person')
  assert.equal(reading.fetchedAt, 1_787_525_595_363, 'the cache says when it was fetched, and we say so too')
  assert.equal(reading.lanes.length, 3)

  const scoped = reading.lanes.find((lane) => lane.scope === 'Fable')
  assert.equal(scoped?.id, 'weekly_scoped:fable', 'the scope is part of the id, not just the label')
  assert.equal(scoped?.label, 'Weekly')
  assert.equal(scoped?.severity, 'critical')
  assert.equal(scoped?.windowMinutes, 10_080)
  assert.equal(reading.reached, 'weekly_scoped:fable', 'a spent lane the source calls critical is reached')

  const session = reading.lanes.find((lane) => lane.id === 'session')
  assert.equal(session?.windowMinutes, 300)
  assert.equal(session?.resetsAt, Date.parse(RESET))
  assert.deepEqual(reading.billing, { kinds: ['windows'] }, 'no extra usage on this account: windows alone')
})

test('falls back to the two named windows, and never reports a lane twice', async () => {
  const path = file({
    cachedUsageUtilization: {
      fetchedAtMs: 1,
      utilization: {
        five_hour: { utilization: 12, resets_at: RESET },
        seven_day: { utilization: 40, resets_at: RESET },
      },
    },
  })
  const reading = await new ClaudeFileMeter(path).read()
  assert.deepEqual(
    reading?.lanes.map((lane) => [lane.id, lane.usedPercent]),
    [
      ['session', 12],
      ['weekly', 40],
    ],
  )
  assert.equal(reading?.reached, null)
})

test('extra usage earns a lane only once it is turned on', async () => {
  const off = await new ClaudeFileMeter(
    file({
      cachedUsageUtilization: {
        utilization: {
          limits: [{ kind: 'session', group: 'session', percent: 5, resets_at: RESET }],
          extra_usage: { is_enabled: false, utilization: 0, user_disabled: true },
        },
      },
    }),
  ).read()
  assert.equal(off?.lanes.length, 1)

  const on = await new ClaudeFileMeter(
    file({
      cachedUsageUtilization: {
        utilization: {
          limits: [{ kind: 'session', group: 'session', percent: 5, resets_at: RESET }],
          extra_usage: { is_enabled: true, utilization: 60, monthly_limit: 50, used_credits: 30, currency: 'USD' },
        },
      },
    }),
  ).read()
  assert.equal(on?.lanes.length, 2)
  assert.equal(on?.lanes[1]?.id, 'extra-usage')
  assert.deepEqual(on?.credits, { remaining: 20, unit: 'USD' })
  assert.deepEqual(off?.billing, { kinds: ['windows'] })
  assert.deepEqual(on?.billing, { kinds: ['windows', 'metered'] }, 'extra usage turned on rides beside the windows')
})

test('an absent, unparseable, or empty file is silence, not an error', async () => {
  assert.equal(await new ClaudeFileMeter(join(scratch(), 'nothing.json')).read(), null)

  const broken = join(scratch(), '.claude.json')
  writeFileSync(broken, '{ not json')
  assert.equal(await new ClaudeFileMeter(broken).read(), null)

  assert.equal(await new ClaudeFileMeter(file({ oauthAccount: { emailAddress: 'a@b.c' } })).read(), null)
  assert.equal(
    await new ClaudeFileMeter(file({ cachedUsageUtilization: { utilization: { limits: [] } } })).read(),
    null,
    'a cache with no lanes has nothing to say',
  )
})

test('a lane with no percentage is skipped rather than reported as zero', async () => {
  const path = file({
    cachedUsageUtilization: {
      utilization: {
        limits: [
          { kind: 'session', group: 'session', percent: 10, resets_at: RESET },
          { kind: 'weekly_scoped', group: 'weekly', resets_at: RESET, scope: { model: { display_name: 'Later' } } },
        ],
      },
    },
  })
  const reading = await new ClaudeFileMeter(path).read()
  assert.equal(reading?.lanes.length, 1)
})

/**
 * `plan-prices.ts`'s Claude Code "Pro" suggestion row is pinned to exactly
 * this: a `default_claude_pro` tier — the same `default_<tier>` shape the
 * fixture above already uses for Max 20x — reads back as `'Pro'`, never a
 * guess at what the vendor page calls it.
 */
test('a "default_claude_pro" tier reads back as "Pro"', async () => {
  const path = file({
    cachedUsageUtilization: {
      fetchedAtMs: 1,
      utilization: { limits: [{ kind: 'session', group: 'session', percent: 10, severity: 'normal', resets_at: RESET }] },
    },
    oauthAccount: { emailAddress: 'someone@example.com', organizationRateLimitTier: 'default_claude_pro' },
  })
  const reading = await new ClaudeFileMeter(path).read()
  assert.equal(reading?.plan, 'Pro')
})
