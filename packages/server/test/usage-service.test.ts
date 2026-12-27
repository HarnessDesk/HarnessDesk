import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './scratch.js'

import { isSilentUsage, runtimeId, trackedUsage, usageStandingOf, type AgentRuntime, type RateLimits, type RuntimeId, type SpendSummary, type Turn, type UsageReport } from '@harnessdesk/protocol'

import { localUsageFor } from '../src/bootstrap.js'
import { UsageService } from '../src/usage/service.js'
import { allowanceOfReport } from '../src/usage/limit-reading.js'
import { MeterAuthError, type MeterReading, type UsageMeter } from '../src/usage/meter.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { LedgerStore } from '../src/ledger/store.js'

/**
 * What the service does when the ledger finishes after the screen is open.
 *
 * A first scan of a machine takes tens of seconds and lands long after the
 * cards are drawn. Ledger-derived fields have to reach them without any
 * account being asked a second time — that is the point of `settleLedger`.
 */

const METERED = runtimeId('metered')
const SILENT = runtimeId('silent')

test('an explicit usage refresh gets a fresh account after a pending background report', async t => {
  const methods: string[] = []
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const status = (label: string) => ({ accounts: [{ kind: 'oauth', label }], signInMethods: [] })
  const agent = { ...runtime(SILENT),
    getAccountForPolling: async () => { methods.push('poll'); await held; return status('first') },
    getAccount: async () => { methods.push('refresh'); return status('second') },
  }
  const usage = new UsageService({ runtimes: () => [agent], meters: new Map(), onReport: () => {},
    spend: { spendFor: () => money(1) } })
  t.after(() => usage.dispose())
  const poll = usage.reports()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(methods, ['poll'])
  const first = usage.refresh(SILENT), second = usage.refresh(SILENT)
  release()
  assert.equal((await poll)[0]?.account, 'first')
  assert.equal((await first)[0]?.account, 'second')
  assert.equal((await second)[0]?.account, 'second')
  assert.deepEqual(methods, ['poll', 'refresh'])
})

test('file-only reads push changed observations, not identical rewrites', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let used = 99
  const pushed: UsageReport[] = []
  const usage = new UsageService({ runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, { ...meter, read: async () => ({ ...(await meter.read())!, fetchedAt: 100_000,
      lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: used, windowMinutes: 10_080, resetsAt: null }] }) }]]),
    now: () => 110_000, onReport: report => pushed.push(report) })
  t.after(() => usage.dispose())
  await usage.reports()
  for (const value of [99, 99, 100]) {
    used = value
    usage.invalidate(METERED, 'file')
    t.mock.timers.tick(150)
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.deepEqual(pushed.map(report => report.lanes[0]?.usedPercent), [99, 100])
})

test('a missing version retains the Cursor quota and ledger until the peer reports a unified build', async t => {
  let version: string | null = null
  const config = { id: METERED, name: 'Fixture', command: 'cursor-agent' }
  const bound = localUsageFor(config, undefined, undefined, () => version)
  const appliesToAccount = bound?.meter?.appliesToAccount
  assert.ok(appliesToAccount)
  const removed: RuntimeId[] = []
  const agent = runtime(METERED)
  const usage = new UsageService({
    runtimes: () => [agent],
    meters: new Map([[METERED, { ...meter, appliesToAccount }]]),
    spend: { spendFor: () => money(42) },
    now: () => 1_000,
    onReport: () => {},
    onRemoved: id => removed.push(id),
  })
  t.after(() => usage.dispose())
  assert.equal((await usage.reports())[0]?.spend?.windowCost, 42)
  assert.equal(usage.cached(METERED)?.lanes.length, 1)
  version = '2026.12.01-abc123'
  assert.equal((await usage.refresh())[0]?.lanes.length, 1)
  version = null
  assert.equal(usage.cached(METERED)?.lanes.length, 1)
  await usage.settleLedger()
  assert.equal((await usage.reports())[0]?.spend?.windowCost, 42)
  assert.deepEqual(removed, [])
  version = '2.0.6 [unified]'
  assert.deepEqual(await usage.reports(), [])
  assert.equal(usage.cached(METERED), null)
  assert.equal(await usage.limitsFor(agent), null)
  await usage.settleLedger()
  assert.deepEqual(await usage.refresh(), [])
  assert.deepEqual(removed, [METERED])
})

test('legacy limits prefer a newer fresh observation for the same account', async t => {
  let live = false
  const agent = { ...runtime(METERED), getRateLimits: async () => live ? {
    lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 0, windowMinutes: 10_080, resetsAt: null }],
    account: 'someone@example.com', fetchedAt: 0,
  } : null }
  const usage = new UsageService({ runtimes: () => [agent],
    meters: new Map([[METERED, { ...meter, read: async () => ({ ...(await meter.read())!, fetchedAt: 100_000 }) }]]),
    now: () => 110_000, onReport: () => {} })
  t.after(() => usage.dispose())
  await usage.reports()
  live = true
  assert.equal((await usage.limitsFor(agent))?.lanes?.[0]?.usedPercent, 40)
  assert.equal((await usage.limitsFor(agent))?.fetchedAt, 100_000)
  const different = { ...agent, getRateLimits: async () => ({ ...(await agent.getRateLimits())!, account: 'other@example.com' }) }
  assert.equal((await usage.limitsFor(different))?.account, 'other@example.com', 'never borrow a different account')
})

test('rechecking an old source does not cause unbounded reads or change its observation time', async t => {
  let now = 10 * 86_400_000
  let reads = 0
  const usage = new UsageService({ runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, { ...meter, read: async () => { reads++; return { ...(await meter.read())!, fetchedAt: 1 } } }]]),
    now: () => now, onReport: () => {} })
  t.after(() => usage.dispose())
  await usage.reports()
  await Promise.all(Array.from({ length: 10 }, () => usage.reports()))
  assert.equal(reads, 1, 'source age and next permitted read are separate clocks')
  assert.equal(usage.cached(METERED)?.fetchedAt, 1)
  now += 66_000
  await usage.reports()
  assert.equal(reads, 2)
})

test('billing-only reads never start a runtime or ask for an interactive account', async t => {
  let calls = 0
  const forbidden = async (): Promise<never> => { calls++; throw new Error('unexpected runtime access') }
  const agent = { ...runtime(METERED), info: { ...runtime(METERED).info, capabilities: { metered: true } },
    getRateLimits: forbidden, getAccountActivity: forbidden, getAccountForPolling: forbidden, getAccount: forbidden } as unknown as AgentRuntime
  let key = 'fixture'
  const local = localUsageFor({ id: METERED, name: 'Fixture', command: 'agy' }, undefined, () => key)
  const usage = new UsageService({ runtimes: () => [agent], meters: new Map([[METERED, local!.meter!]]),
    wakeRuntime: forbidden, withRuntimeRead: forbidden, onReport: () => {} })
  t.after(() => usage.dispose())
  assert.deepEqual((await usage.reports())[0]?.billing?.kinds, ['metered'])
  assert.deepEqual((await usage.refresh(METERED, { byPerson: true }))[0]?.lanes, [])
  assert.equal(await usage.limitsFor(agent), null)
  key = ''
  await usage.refreshLocalBilling(METERED)
  assert.equal(usage.cached(METERED), null)
  key = 'changed'
  await usage.refreshLocalBilling(METERED)
  assert.deepEqual(usage.cached(METERED)?.billing?.kinds, ['metered'])
  assert.equal(calls, 0)
})

test('automatic reads back off on failure and explicit refresh may retry', async t => {
  let now = 1_000_000
  let reads = 0
  const usage = new UsageService({ runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, { ...meter, read: async () => { reads++; throw new Error('offline') } }]]),
    now: () => now, onReport: () => {} })
  t.after(() => usage.dispose())
  await usage.reports()
  await usage.reports()
  assert.equal(reads, 1, 'a failed first reading also has a retry budget')
  now += 14 * 60_000
  await usage.reports()
  await usage.refresh(METERED)
  assert.equal(reads, 1, 'internal requests respect the failure floor')
  now += 3 * 60_000
  await usage.reports()
  assert.equal(reads, 2)
  now += 29 * 60_000
  await usage.reports()
  assert.equal(reads, 2, 'the second failure lengthens the cooldown')
  await usage.refresh(METERED, { byPerson: true })
  assert.equal(reads, 3)
})

test('changed credentials recover a sign-in failure within the floor rather than the escalated backoff', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000_000, reads = 0, signedIn = false
  const usage = new UsageService({ runtimes: () => [runtime(METERED)], meters: new Map([[METERED, {
    ...meter, source: { kind: 'api', label: 'from a fixture' }, read: async () => {
      reads++
      if (!signedIn) throw new MeterAuthError('sign in required')
      return { ...(await meter.read())!, fetchedAt: now }
    },
  }]]), now: () => now, onReport: () => {} })
  t.after(() => usage.dispose())
  for (let index = 0; index < 5; index++) await usage.refresh(undefined, { byPerson: true })
  assert.equal(reads, 5)
  signedIn = true
  now += 10_000
  for (let index = 0; index < 20; index++) usage.invalidate(METERED, 'file')
  t.mock.timers.tick(150)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(reads, 5, 'credential rewrite bursts cannot bypass the one-minute floor')
  now += 50_000
  t.mock.timers.tick(50_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(reads, 6, 'a new login need not wait for the hourly failure cap')
  assert.equal(usage.cached(METERED)?.error, null)
})

for (const fallbackAt of [1_000, 100_000]) test(`a fallback at ${fallbackAt} cannot hide a failed live refresh`, async t => {
  let fails = false
  const agent = { ...runtime(METERED), info: { ...runtime(METERED).info, capabilities: { metered: true } },
    getAccount: async () => ({ accounts: [{ kind: 'oauth', label: 'someone@example.com' }], signInMethods: [] }),
    getRateLimits: async () => {
      if (fails) throw new Error('offline')
      return { lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 99, resetsAt: null, windowMinutes: 10_080 }], fetchedAt: 100_000, staleAfterMs: 60_000 }
    } } as unknown as AgentRuntime
  const fallback = { ...meter, read: async () => ({ ...(await meter.read())!, fetchedAt: fallbackAt }) }
  const usage = new UsageService({ runtimes: () => [agent], meters: new Map([[METERED, fallback]]), now: () => 110_000, onReport: () => {} })
  t.after(() => usage.dispose())
  assert.equal((await usage.refresh())[0]?.fetchedAt, 100_000)
  fails = true
  const report = (await usage.refresh())[0]!
  assert.equal(report.lanes[0]?.usedPercent, 99)
  assert.equal(report.fetchedAt, 100_000)
  assert.ok(report.error, 'a successful read of an old file does not hide the failed refresh')
})

test('a stop without figures outlasts older readings and failed refreshes', async t => {
  let now = 100_000
  const old = { ...(await meter.read())!, fetchedAt: now - 30_000 }
  let file = old
  let live: RateLimits | Error | null = { account: old.account, lanes: [], reached: 'spend_limit_reached', fetchedAt: 0 }
  const base = runtime(METERED)
  const agent: AgentRuntime = { ...base, info: { ...base.info, capabilities: { ...base.info.capabilities, metered: true } },
    getRateLimits: async () => { if (live instanceof Error) throw live; return live },
  }
  const usage = new UsageService({ runtimes: () => [agent], meters: new Map([[METERED, { ...meter, read: async () => file }]]),
    now: () => now, onReport: () => {} })
  t.after(() => usage.dispose())
  const refresh = async () => (await usage.refresh(METERED, { byPerson: true }))[0]!

  assert.equal(allowanceOfReport(await refresh(), now), 'spent', 'the older file cannot replace the stop on the first read')
  live = new Error('offline')
  now += 10_000
  const failed = await refresh()
  assert.equal(allowanceOfReport(usage.cached(METERED), now), 'spent')
  assert.equal(usageStandingOf(failed, now).status, 'out')
  assert.equal(failed.error?.message, 'offline')

  live = { account: old.account, lanes: [], reached: 'spend_limit_reached', fetchedAt: 0 }
  assert.equal(allowanceOfReport(await refresh(), now), 'spent')
  live = { account: old.account, lanes: old.lanes, fetchedAt: 0 }
  assert.equal(allowanceOfReport(await refresh(), now), 'spent', 'an undated reply cannot lift the stop')
  live = null
  file = { ...old, fetchedAt: 100_000 }
  assert.equal(allowanceOfReport(await refresh(), now), 'spent', 'an equally dated reading cannot lift the stop')
  file = { ...old, fetchedAt: now, lanes: [] }
  assert.equal(allowanceOfReport(await refresh(), now), 'spent', 'a newer reply without allowance cannot lift the stop')
  file = { ...file, credits: { remaining: 0, unit: 'USD' } }
  assert.equal(allowanceOfReport(await refresh(), now), 'spent', 'a newer empty balance cannot lift the stop')
  file = { ...old, account: 'other@example.com' }
  assert.equal((await refresh()).account, old.account, 'a different account in an old file does not establish a sign-in change')
  file = { ...old, account: null, fetchedAt: now }
  assert.equal(allowanceOfReport(await refresh(), now), 'spent', 'an unidentified reading is not evidence for this account')
  file = { ...old, fetchedAt: now }
  assert.equal(allowanceOfReport(await refresh(), now), 'available')

  now += 1
  live = { account: old.account, lanes: [], reached: 'spend_limit_reached', fetchedAt: now }
  assert.equal(allowanceOfReport(await refresh(), now), 'spent', 'a newly dated stop can still hold the account')
  live = { account: 'other@example.com', lanes: old.lanes, fetchedAt: now }
  const replacement = await refresh()
  assert.equal(replacement.account, 'other@example.com')
  assert.equal(allowanceOfReport(replacement, now), 'available', 'a different signed-in account has its own allowance')
})

for (const path of ['stop', 'figures', 'file-only update']) test(`a newer meter can recover from repeated undated usage via ${path}`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 100_000
  const original = (await meter.read())!
  const stop = { account: original.account, lanes: [], reached: 'spend_limit_reached', fetchedAt: 0 }
  let live: RateLimits = stop
  let file: MeterReading | null = original
  const base = runtime(METERED)
  const agent: AgentRuntime = { ...base, info: { ...base.info, capabilities: { ...base.info.capabilities, metered: true } },
    getRateLimits: async () => live,
  }
  const usage = new UsageService({ runtimes: () => [agent], meters: new Map([[METERED, { ...meter, read: async () => file }]]),
    now: () => now, onReport: () => {} })
  t.after(() => usage.dispose())
  const refresh = async () => (await usage.refresh(METERED, { byPerson: true }))[0]!
  assert.equal(allowanceOfReport(await refresh(), now), 'spent')
  now += 10_000
  file = { ...original, fetchedAt: now }
  if (path === 'figures') live = { ...stop, reached: null, lanes: original.lanes }
  if (path === 'file-only update') {
    usage.invalidate(METERED, 'file')
    t.mock.timers.tick(150)
    await new Promise(resolve => setImmediate(resolve))
  } else await refresh()
  assert.equal(allowanceOfReport(usage.cached(METERED), now), 'available', 'the newer verified file must get a chance to answer')
  live = stop
  file = null
  const repeated = await refresh()
  assert.equal(repeated.reached, null, 'the undated stop cannot reopen after recovery')
  assert.equal(allowanceOfReport(repeated, now), 'available', 'the current verified reading still stands')
})

test('changing organizations under the same email drops the old stop and requires current allowance', async t => {
  let now = 100_000
  const original = (await meter.read())!
  let live: RateLimits = { account: original.account, accountIdentity: 'fixture-org-one',
    lanes: [], reached: 'spend_limit_reached', fetchedAt: 0 }
  let file: MeterReading | null = { ...original, historyIdentity: 'fixture-org-one', fetchedAt: now - 1_000 }
  const base = runtime(METERED)
  const agent: AgentRuntime = { ...base, info: { ...base.info, capabilities: { ...base.info.capabilities, metered: true } },
    getRateLimits: async () => live,
  }
  const usage = new UsageService({ runtimes: () => [agent], meters: new Map([[METERED, { ...meter, read: async () => file }]]),
    now: () => now, onReport: () => {} })
  t.after(() => usage.dispose())
  const refresh = async () => (await usage.refresh(METERED, { byPerson: true }))[0]!
  assert.equal(allowanceOfReport(await refresh(), now), 'spent')
  now += 10_000
  live = { ...live, accountIdentity: 'fixture-org-two', lanes: original.lanes, reached: null }
  const unknown = await refresh()
  assert.equal(usageStandingOf(unknown, now).status, 'unknown')
  assert.equal(allowanceOfReport(unknown, now), 'unknown')
  assert.equal(unknown.error, null, 'an undated reply is not a failed refresh')
  assert.doesNotMatch(JSON.stringify(await usage.limitsFor(agent)), /fixture-org-two|accountIdentity/)
  now += 1_000
  file = { ...original, historyIdentity: 'fixture-org-two', fetchedAt: now }
  assert.equal(allowanceOfReport(await refresh(), now), 'available')
})

for (const change of ['a different lane', 'a different reset', 'different words', 'a later turn']) test(`a new undated stop after recovery is held with ${change}`, async t => {
  let now = 100_000
  const reading = (await meter.read())!
  const lane = { ...reading.lanes[0]!, usageKnown: false, resetsAt: 160_000 }
  const stop = { account: reading.account, lanes: [lane], reached: lane.id, fetchedAt: 0 }
  let live: RateLimits = stop
  const base = runtime(METERED)
  const agent: AgentRuntime = { ...base, info: { ...base.info, capabilities: { ...base.info.capabilities, metered: true } },
    getRateLimits: async () => live,
  }
  let entered!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const hold = new Promise<void>(resolve => { release = resolve })
  let delay = false
  const usage = new UsageService({ runtimes: () => [agent], meters: new Map([[METERED, { ...meter,
    read: async () => ({ ...reading, fetchedAt: 115_000 }),
  }]]), now: () => now, onReport: () => {}, overlay: async report => {
    if (delay) { entered(); await hold }
    return report
  } })
  t.after(() => usage.dispose())
  const refresh = async () => (await usage.refresh(METERED, { byPerson: true }))[0]!
  assert.equal(allowanceOfReport(await refresh(), now), 'spent')
  now = 110_000
  live = { ...stop, lanes: reading.lanes, reached: null, fetchedAt: now }
  assert.equal(allowanceOfReport(await refresh(), now), 'available')
  now = 120_000
  if (change === 'a later turn') {
    const refusal = { status: 'failed', error: { code: 'credits', message: 'Weekly usage limit reached.' } } satisfies Partial<Turn>
    usage.invalidate(METERED, 'activity', { ...refusal, startedAt: 109_000 })
    assert.equal(allowanceOfReport(usage.cached(METERED), now), 'available', 'a turn already in flight at recovery is not new evidence')
    delay = true
    const finishing = refresh()
    await started
    usage.invalidate(METERED, 'activity', { ...refusal, startedAt: 119_000 })
    assert.equal(allowanceOfReport(usage.cached(METERED), now), 'spent', 'a new turn refusal holds before another read')
    delay = false
    release()
    assert.equal(allowanceOfReport(await finishing, now), 'spent', 'the in-flight reading cannot overwrite the refusal')
    live = stop
  } else {
    const changed = { ...lane, ...(change === 'a different lane' ? { id: 'session', usedPercent: 100, usageKnown: true }
      : change === 'a different reset' ? { resetsAt: 180_000 } : { label: 'Weekly spend cap' }) }
    live = { ...stop, lanes: [changed], reached: changed.id }
  }
  assert.equal(allowanceOfReport(await refresh(), now), 'spent', 'a file from before the new stop cannot clear it')
})

test('an unreadable file-only update preserves the stop beside recorded spend', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 100_000
  const reading = (await meter.read())!
  const base = runtime(METERED)
  const agent: AgentRuntime = { ...base, info: { ...base.info, capabilities: { ...base.info.capabilities, metered: true } },
    getRateLimits: async () => ({ account: reading.account, lanes: [], reached: 'spend_limit_reached', fetchedAt: 0 }),
  }
  let fileReads = 0
  const usage = new UsageService({ runtimes: () => [agent], meters: new Map([[METERED, { ...meter, read: async () => { fileReads++; return null } }]]),
    spend: { spendFor: () => money(1) }, now: () => now, onReport: () => {} })
  t.after(() => usage.dispose())
  assert.equal(allowanceOfReport((await usage.refresh())[0]!, now), 'spent')
  const before = fileReads
  now += 60_000
  usage.invalidate(METERED, 'file')
  t.mock.timers.tick(150)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(fileReads, before + 1)
  assert.equal(allowanceOfReport(usage.cached(METERED), now), 'spent')
})

test('a stop without figures expires at its named limit reset', async t => {
  let now = 100_000
  const old = { ...(await meter.read())!, fetchedAt: now - 30_000 }
  const resetsAt = now + 10_000
  const base = runtime(METERED)
  const agent: AgentRuntime = { ...base, info: { ...base.info, capabilities: { ...base.info.capabilities, metered: true } },
    getRateLimits: async () => ({ account: old.account, lanes: [{ ...old.lanes[0]!, usageKnown: false, resetsAt }], reached: 'weekly', fetchedAt: 0 }),
  }
  const usage = new UsageService({ runtimes: () => [agent], meters: new Map(), now: () => now, onReport: () => {} })
  t.after(() => usage.dispose())
  assert.equal(allowanceOfReport((await usage.refresh())[0]!, now), 'spent')
  now = resetsAt
  assert.equal(allowanceOfReport(usage.cached(METERED), now), 'unknown')
  assert.equal(allowanceOfReport((await usage.refresh())[0]!, now), 'unknown', 'an undated repeat after the reset does not restore the stop')
})

test('an undated stop with no reset becomes unknown when its observation expires', async t => {
  let now = 100_000
  const base = runtime(METERED)
  const agent: AgentRuntime = { ...base, info: { ...base.info, capabilities: { ...base.info.capabilities, metered: true } },
    getRateLimits: async () => ({ lanes: [], reached: 'spend_limit_reached', fetchedAt: 0, staleAfterMs: 120_000 }),
  }
  const usage = new UsageService({ runtimes: () => [agent], meters: new Map(), now: () => now, onReport: () => {} })
  t.after(() => usage.dispose())
  const refresh = async () => (await usage.refresh(METERED, { byPerson: true }))[0]!
  assert.equal(allowanceOfReport(await refresh(), now), 'spent')
  now += 110_000
  assert.equal(allowanceOfReport(await refresh(), now), 'spent')
  now += 10_000
  assert.equal(allowanceOfReport(usage.cached(METERED), now), 'unknown')
  assert.equal(usageStandingOf(await refresh(), now).status, 'unknown')
  assert.equal((await usage.limitsFor(agent))?.reached, null, 'compact limits must not resurrect the old stop')
})

test('a ledger update overtaken by a reported stop cannot publish the old allowance', async t => {
  const now = 100_000
  const old = (await meter.read())!
  let limits: RateLimits = { account: old.account, lanes: old.lanes, fetchedAt: now - 1_000 }
  const base = runtime(METERED)
  const agent: AgentRuntime = { ...base, info: { ...base.info, capabilities: { ...base.info.capabilities, metered: true } },
    getRateLimits: async () => limits,
  }
  let start!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { start = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  let settling = false
  const usage = new UsageService({ runtimes: () => [agent], meters: new Map(), now: () => now, onReport: () => {},
    spend: { spendFor: () => money(1) }, overlay: async report => {
      if (settling && report.reached === null) { start(); await held }
      return report
    },
  })
  t.after(() => usage.dispose())
  await usage.refresh()
  settling = true
  const ledger = usage.settleLedger()
  await started
  limits = { account: old.account, lanes: [], reached: 'spend_limit_reached', fetchedAt: 0 }
  await usage.refresh(METERED, { byPerson: true })
  release()
  await ledger
  assert.equal(allowanceOfReport(usage.cached(METERED), now), 'spent')
})

test('activity during an in-flight read gets a trailing read after the cooldown', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000_000, used = 0, reads = 0
  let resume!: () => void
  const held = new Promise<void>(resolve => { resume = resolve })
  const agent = { ...runtime(METERED), getAccount: async () => { await held; return { accounts: [], signInMethods: [] } } }
  const usage = new UsageService({ runtimes: () => [agent], meters: new Map([[METERED,
    { ...meter, read: async () => { reads++; return { ...(await meter.read())!, account: null, fetchedAt: 1,
      lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: used, windowMinutes: 10_080, resetsAt: null }] } } }]]),
    now: () => now, onReport: () => {} })
  t.after(() => usage.dispose())
  const first = usage.reports()
  await new Promise(resolve => setImmediate(resolve))
  used = 99
  usage.invalidate(METERED)
  t.mock.timers.tick(150)
  resume()
  await first
  now += 60_000
  t.mock.timers.tick(60_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(reads, 2)
  assert.equal(usage.cached(METERED)?.lanes[0]?.usedPercent, 99)
})

test('an effective credential without plan limits does not borrow the global OAuth cache', async t => {
  let reads = 0
  const agent = { ...runtime(METERED), info: { ...runtime(METERED).info, capabilities: { metered: true } },
    getRateLimits: async () => ({ lanes: [], planLimitsUnavailable: true }) } as unknown as AgentRuntime
  const usage = new UsageService({ runtimes: () => [agent],
    meters: new Map([[METERED, { ...meter, read: async () => { reads++; return meter.read() } }]]), onReport: () => {} })
  t.after(() => usage.dispose())
  assert.deepEqual(await usage.refresh(), [])
  assert.equal(reads, 0)
})

test('a later runtime check with no live query retires an earlier no-plan exclusion', async t => {
  let noPlan = true
  const agent = { ...runtime(METERED), info: { ...runtime(METERED).info, capabilities: { metered: true } },
    getRateLimits: async () => noPlan ? { lanes: [], planLimitsUnavailable: true } : null } as unknown as AgentRuntime
  const usage = new UsageService({ runtimes: () => [agent], meters: new Map([[METERED, meter]]), onReport: () => {} })
  t.after(() => usage.dispose())
  assert.deepEqual(await usage.refresh(), [])
  noPlan = false
  assert.equal((await usage.refresh())[0]?.lanes[0]?.usedPercent, 40)
})

test('a live read writing its own watched cache cannot start a perpetual API refresh loop', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const path = join(tempDir('usage-self-write-'), 'cache.json')
  writeFileSync(path, '{}')
  let now = 1_000_000, liveReads = 0, fileReads = 0
  const agent = { ...runtime(METERED), info: { ...runtime(METERED).info, capabilities: { metered: true } },
    getRateLimits: async () => { liveReads++; writeFileSync(path, JSON.stringify({ at: now }));
      return { lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 99, windowMinutes: 10_080, resetsAt: null }], fetchedAt: now } } } as unknown as AgentRuntime
  const usage = new UsageService({ runtimes: () => [agent], meters: new Map([[METERED,
    { ...meter, watchPaths: () => [path], read: async () => { fileReads++; return meter.read() } }]]), now: () => now, onReport: () => {} })
  t.after(() => usage.dispose())
  await usage.reports()
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  // Replay the observed file-change boundary explicitly: native fs.watch scheduling varies by platform.
  usage.invalidate(METERED, 'file')
  now += 61_000
  t.mock.timers.tick(61_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(liveReads, 1, 'the file event ingests an observation rather than calling its producer again')
  assert.ok(fileReads > 0)
  now += 61_000
  t.mock.timers.tick(61_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(liveReads, 1, 'ingestion does not leave another live refresh scheduled')
})

test('usage carries adapter plan presentation beside its raw type', async () => {
  const agent = runtime(METERED)
  const reporting = { ...agent, info: { ...agent.info, capabilities: { ...agent.info.capabilities, metered: true } },
    getRateLimits: async () => ({ planType: 'self_serve_business_prolite', planLabel: 'Business Pro Lite',
      windows: [{ label: 'Weekly', usedPercent: 30, windowMinutes: 10_080, resetsAt: null }] }) }
  const usage = new UsageService({ runtimes: () => [reporting], meters: new Map(), onReport: () => {} })
  try {
    const report = (await usage.reports())[0]!
    assert.equal(report.plan, 'self_serve_business_prolite')
    assert.equal(report.planLabel, 'Business Pro Lite')
  } finally { usage.dispose() }
})

const runtime = (id: RuntimeId): AgentRuntime =>
  ({
    info: { id, name: String(id), capabilities: { metered: false }, presentation: { name: String(id) } },
    health: () => ({ state: 'ready' }),
    getRateLimits: async () => null,
    getAccount: async () => ({ accounts: [], signInMethods: [] }),
  }) as unknown as AgentRuntime

const meter: UsageMeter = {
  id: 'test',
  source: { kind: 'file', label: 'from a fixture' },
  read: async (): Promise<MeterReading> => ({
    lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 40, windowMinutes: 10_080, resetsAt: null }],
    plan: 'Test',
    account: 'someone@example.com',
    credits: null,
    reached: null,
    fetchedAt: 1_000,
    staleAfterMs: 60_000,
  }),
  watchPaths: () => [],
}

const money = (windowCost: number): SpendSummary => ({
  currency: 'USD',
  todayCost: 1,
  windowCost,
  windowDays: 30,
  todayTokens: 10,
  windowTokens: 100,
  provenance: 'listPrice',
  coverage: { priced: 1, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: 1, daysRequested: 30 },
  daily: [],
})

const service = (spendFor: (id: RuntimeId) => SpendSummary | null, seen: UsageReport[]): UsageService =>
  new UsageService({
    runtimes: () => [runtime(METERED), runtime(SILENT)],
    meters: new Map([[METERED, meter]]),
    spend: { spendFor },
    onReport: (report) => seen.push(report),
  })

test('a scan that lands late restates the money without asking again', async () => {
  const seen: UsageReport[] = []
  let scanned = false
  const usage = service((id) => (scanned && id === METERED ? money(12.5) : null), seen)

  const first = await usage.reports()
  assert.equal(first.length, 1, 'only the agent with a meter has anything to say yet')
  assert.equal(first[0]?.spend, null)

  scanned = true
  await usage.settleLedger()

  const restated = usage.cached(METERED)
  assert.equal(restated?.spend?.windowCost, 12.5)
  assert.equal(restated?.fetchedAt, 1_000, 'the reading itself is untouched — only the money changed')
  assert.equal(seen.at(-1)?.runtime, METERED, 'and the renderer hears about it')
  usage.dispose()
})

test('a scan still being settled when its agent is replaced leaves the new account alone', async () => {
  const seen: UsageReport[] = []
  let account = 'first', scanned = false
  let entered!: () => void, release!: () => void
  const settling = new Promise<void>(resolve => { entered = resolve }), held = new Promise<void>(resolve => { release = resolve })
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, { ...meter, read: async () => ({ ...(await meter.read())!, account }) }]]),
    spend: { spendFor: () => scanned ? money(12.5) : null },
    overlay: async report => { if (scanned && report.account === 'first') { entered(); await held } return report },
    onReport: report => seen.push(report),
  })
  await usage.reports()
  scanned = true
  const settled = usage.settleLedger()
  await settling
  await usage.unregister(METERED)
  account = 'second'
  assert.equal((await usage.reports())[0]?.account, 'second')
  release()
  await settled
  assert.equal(usage.cached(METERED)?.account, 'second')
  assert.deepEqual(seen.map(report => report.account), ['first', 'second'])
  usage.dispose()
})

for (const method of ['reports', 'refresh'] as const) test(`a usage ${method} batch drops a finished reading if its agent was replaced before handoff`, { timeout: 2000 }, async t => {
  let release!: () => void, enter!: () => void, finish!: () => void
  const slow = new Promise<void>(resolve => { release = resolve })
  const blocked = new Promise<void>(resolve => { enter = resolve })
  const finished = new Promise<void>(resolve => { finish = resolve })
  const status = (label: string) => ({ accounts: [{ kind: 'oauth', label }], signInMethods: [] })
  const agent = (label: string) => {
    const getAccount = async () => status(label)
    return { ...runtime(METERED), getAccount, getAccountForPolling: getAccount }
  }
  const readSlow = async () => { enter(); await slow; return status('other') }
  const other = { ...runtime(SILENT), getAccount: readSlow, getAccountForPolling: readSlow }
  let agents = [agent('old'), other]
  const usage = new UsageService({
    runtimes: () => agents, meters: new Map(), spend: { spendFor: () => money(1) },
    onReport: report => { if (report.runtime === METERED) finish() },
  })
  t.after(() => { release(); usage.dispose() })
  const batch = usage[method]()
  await Promise.all([blocked, finished])
  // Let the first read return to Promise.all, while the second is still held.
  await new Promise(resolve => setImmediate(resolve))
  agents = [other]
  await usage.unregister(METERED)
  agents = [agent('new'), other]
  assert.equal((await usage.refresh(METERED))[0]?.account, 'new')
  release()
  assert.deepEqual((await batch).map(report => report.account), ['other'])
})

test('removing one account of an agent keeps the other account’s reading and saved history', async t => {
  const { UsageHistory } = await import('../src/usage/history.js')
  const path = join(tempDir('hd-usage-two-accounts-'), 'history')
  const kept = runtimeId('metered-2')
  const reads: string[] = []
  const metered = (id: RuntimeId): [RuntimeId, UsageMeter] => [id, { ...meter, read: async () => {
    reads.push(id)
    return { ...(await meter.read())!, account: id, fetchedAt: 100_000 }
  } }]
  let agents = [runtime(METERED), runtime(kept)]
  const usage = new UsageService({ runtimes: () => agents, meters: new Map([metered(METERED), metered(kept)]),
    now: () => 110_000, onReport: () => {}, historyPath: path, historyAllowed: id => agents.some(agent => agent.info.id === id) })
  t.after(() => usage.dispose())
  await usage.reports()
  await usage.flushHistory()
  agents = [runtime(kept)]
  await usage.unregister(METERED)
  assert.deepEqual((await usage.reports()).map(report => report.account), [kept])
  assert.deepEqual(reads, [METERED, kept], 'the kept account is not asked again')
  const saved = new UsageHistory(path, () => 110_000)
  assert.equal((await saved.read(kept))?.lanes[0]?.usedPercent, 40)
  assert.equal(await saved.read(METERED), null)
})

test('money alone earns a card for an agent that had nothing to report', async () => {
  const seen: UsageReport[] = []
  let scanned = false
  const usage = service((id) => (scanned && id === SILENT ? money(3) : null), seen)

  assert.equal((await usage.reports()).length, 1)
  assert.equal(usage.cached(SILENT), null, 'nothing to say is no card')

  scanned = true
  await usage.settleLedger()
  assert.equal(usage.cached(SILENT)?.spend?.windowCost, 3)
  assert.equal(usage.cached(SILENT)?.source.kind, 'ledger', 'a card made of money says where the money came from')
  usage.dispose()
})

test('a source that fails keeps the last good reading, with the failure beside it', async () => {
  const seen: UsageReport[] = []
  let failing = false
  const flaky: AgentRuntime = {
    info: { id: METERED, name: 'metered', capabilities: { metered: true }, presentation: { name: 'metered' } },
    health: () => ({ state: 'ready' }),
    getRateLimits: async () => {
      if (failing) throw new Error('the provider is down')
      return { planType: 'Pro', windows: [{ label: 'Weekly', usedPercent: 30, windowMinutes: 10_080, resetsAt: null }] }
    },
    getAccount: async () => ({ accounts: [], signInMethods: [] }),
  } as unknown as AgentRuntime

  const usage = new UsageService({
    runtimes: () => [flaky],
    meters: new Map(),
    spend: { spendFor: () => null },
    onReport: (report) => seen.push(report),
    now: () => 5_000,
  })

  const good = (await usage.reports())[0]
  assert.equal(good?.lanes.length, 1)

  failing = true
  const after = (await usage.refresh())[0]
  assert.equal(after?.lanes.length, 1, 'the lanes we knew about are still the best we have')
  assert.equal(after?.fetchedAt, good?.fetchedAt, 'and they are still dated when they were read')
  assert.equal(after?.error?.message, 'the provider is down')
  usage.dispose()
})

test('synchronous runtime throws are isolated and do not prevent the usage report', async () => {
  const throwing: AgentRuntime = {
    info: { id: METERED, name: 'metered', capabilities: { metered: true }, presentation: { name: 'metered' } },
    health: () => ({ state: 'ready' }),
    getRateLimits: () => { throw new Error('sync limits failure') },
    getAccountActivity: () => { throw new Error('sync activity failure') },
    getAccount: async () => ({ accounts: [], signInMethods: [] }),
  } as unknown as AgentRuntime
  const usage = new UsageService({
    runtimes: () => [throwing],
    meters: new Map(),
    spend: { spendFor: () => null },
    onReport: () => undefined,
  })

  const [report] = await usage.reports()
  assert.equal(report?.error?.message, 'sync limits failure')
  assert.equal(Object.hasOwn(report ?? {}, 'accountActivity'), false)
  usage.dispose()
})

test('account activity is attached for supporting runtimes and absent for others', async () => {
  const activity = {
    days: [{ day: new Date(2026, 8, 29).getTime(), tokens: 123 }],
    lifetimeTokens: 456,
    peakDailyTokens: null,
    currentStreakDays: 2,
    longestStreakDays: null,
  }
  let activityReads = 0
  const supporting = new FakeRuntime({
    id: METERED,
    name: 'metered',
    capabilities: { metered: true },
    accountActivity: activity,
  })
  const readActivity = supporting.getAccountActivity!
  supporting.getAccountActivity = async () => { activityReads += 1; return readActivity() }
  const legacy = new FakeRuntime({ id: SILENT, name: 'silent', capabilities: { metered: true } })
  const activityOnly = new FakeRuntime({ id: runtimeId('activity-only'), name: 'activity-only', accountActivity: activity })
  const readActivityOnly = activityOnly.getAccountActivity!
  activityOnly.getAccountActivity = async () => { activityReads += 1; return readActivityOnly() }
  const usage = new UsageService({
    runtimes: () => [supporting, legacy, activityOnly],
    meters: new Map(),
    spend: { spendFor: () => null },
    onReport: () => undefined,
  })

  const reports = await usage.reports()
  assert.deepEqual((reports[0] as unknown as { accountActivity?: unknown }).accountActivity, activity)
  assert.equal(Object.hasOwn(reports[1] ?? {}, 'accountActivity'), false)
  assert.deepEqual((reports[2] as unknown as { accountActivity?: unknown }).accountActivity, activity)
  assert.equal(activityReads, 2)
  usage.dispose()
})

/** A meter that answers from a script, one step per read, and throws on a string. */
const scriptedMeter = (steps: (MeterReading | string | Error | null)[]): UsageMeter => ({
  id: 'scripted',
  source: { kind: 'api', label: 'from a script' },
  read: async () => {
    const step = steps.shift()
    if (typeof step === 'string') throw new Error(step)
    if (step instanceof Error) throw step
    return step ?? null
  },
  watchPaths: () => [],
})

const weekly = (usedPercent: number, fetchedAt: number): MeterReading => ({
  lanes: [{ id: 'weekly', label: 'Weekly', usedPercent, windowMinutes: 10_080, resetsAt: null }],
  plan: null,
  account: null,
  credits: null,
  reached: usedPercent >= 100 ? 'weekly' : null,
  fetchedAt,
  staleAfterMs: 60_000,
})

test('a meter going silent removes its cached account and tells clients once', async () => {
  const removed: { runtime: RuntimeId; account: string | null }[] = []
  const reading = { ...weekly(30, 1_000), account: 'dev@example.com' }
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter([reading, 'the quota service is down', null, null, reading])]]),
    onReport: () => undefined,
    onRemoved: (runtime, account) => removed.push({ runtime, account }),
  })
  try {
    await usage.refresh(METERED)
    const [failed] = await usage.refresh(METERED)
    assert.equal(failed?.error?.message, 'the quota service is down')
    assert.deepEqual(removed, [], 'an outage retains its reading')

    assert.deepEqual(await usage.refresh(METERED, { byPerson: true }), [])
    assert.equal(usage.cached(METERED), null)
    assert.deepEqual(removed, [{ runtime: METERED, account: 'dev@example.com' }])
    await usage.refresh(METERED)
    assert.equal(removed.length, 1, 'continued silence does not repeat the removal')

    const [returned] = await usage.refresh(METERED)
    assert.equal(returned?.lanes[0]?.usedPercent, 30, 'a new reading restores the report')
    assert.equal(returned?.error, null, 'the previous failure is gone')
  } finally { usage.dispose() }
})

test('an expired cached runtime reading going silent tells clients on an ordinary read', async () => {
  let now = 1_000
  let limits: Awaited<ReturnType<AgentRuntime['getRateLimits']>> = {
    windows: [{ label: 'Weekly', usedPercent: 30, windowMinutes: 10_080, resetsAt: null }],
  }
  const metered = {
    ...runtime(METERED),
    info: { ...runtime(METERED).info, capabilities: { metered: true } },
    getRateLimits: async () => limits,
  } as unknown as AgentRuntime
  const removed: RuntimeId[] = []
  const usage = new UsageService({
    runtimes: () => [metered], meters: new Map(), onReport: () => undefined,
    onRemoved: (runtime) => removed.push(runtime),
    now: () => now,
  })
  try {
    await usage.reports()
    limits = null
    now += 5 * 60_000
    assert.deepEqual(await usage.reports(), [])
    assert.deepEqual(removed, [METERED])
  } finally { usage.dispose() }
})

test('silence with no cached report or with ledger spend emits no removal', async () => {
  const removed: RuntimeId[] = []
  let spend: SpendSummary | null = null
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)], meters: new Map(),
    spend: { spendFor: () => spend }, onReport: () => undefined,
    onRemoved: (runtime) => removed.push(runtime),
  })
  try {
    assert.deepEqual(await usage.refresh(), [])
    spend = money(3)
    assert.equal((await usage.refresh())[0]?.spend?.windowCost, 3)
    assert.equal((await usage.refresh())[0]?.spend?.windowCost, 3)
    assert.deepEqual(removed, [])
  } finally { usage.dispose() }
})

test('silence replaces a named quota report with ledger spend, removing its old account first', async () => {
  const events: (UsageReport | { runtime: RuntimeId; account: string | null })[] = []
  const reading = { ...weekly(30, 1_000), account: 'dev@example.com' }
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter([reading, 'the quota service is down', null, null, reading])]]),
    spend: { spendFor: () => money(3) },
    onReport: (report) => events.push(report),
    onRemoved: (runtime, account) => events.push({ runtime, account }),
  })
  try {
    await usage.refresh()
    await usage.refresh()
    events.length = 0
    const [ledger] = await usage.refresh(undefined, { byPerson: true })
    assert.equal(ledger?.source.kind, 'ledger')
    assert.equal(ledger?.account, null)
    assert.deepEqual(ledger?.lanes, [])
    assert.equal(ledger?.error, null)
    assert.equal(ledger?.spend?.windowCost, 3)
    assert.deepEqual(events, [{ runtime: METERED, account: reading.account }, ledger])
    assert.equal(usage.cached(METERED), ledger)

    events.length = 0
    const [again] = await usage.refresh()
    assert.deepEqual(events, [again], 'continued silence keeps only the ledger report')
    events.length = 0
    const [returned] = await usage.refresh()
    assert.deepEqual(events, [{ runtime: METERED, account: null }, returned])
    assert.equal(returned?.lanes[0]?.usedPercent, 30)
  } finally { usage.dispose() }
})

test('a pending silent read emits no removal after disposal', async () => {
  let finish: (reading: MeterReading | null) => void = () => undefined
  const removed: RuntimeId[] = []
  let waiting = false
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, { ...meter, read: () => waiting
      ? new Promise<MeterReading | null>((resolve) => { finish = resolve })
      : Promise.resolve(weekly(30, 1_000)) }]]),
    onReport: () => undefined,
    onRemoved: (runtime) => removed.push(runtime),
  })
  await usage.refresh()
  waiting = true
  const pending = usage.refresh()
  usage.dispose()
  finish(null)
  assert.deepEqual(await pending, [])
  assert.deepEqual(removed, [])
})

test('a meter that fails keeps its last good reading, with the failure beside it', async () => {
  // It used to be dropped as silence however recently it had answered, so a
  // single 503 took the card back to "no source available".
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter([weekly(30, 1_000), 'the quota service is down'])]]),
    onReport: () => undefined,
  })
  const good = (await usage.refresh(METERED))[0]
  assert.equal(good?.lanes[0]?.usedPercent, 30)

  const after = (await usage.refresh(METERED))[0]
  assert.equal(after?.lanes[0]?.usedPercent, 30, 'the lanes we knew about are still the best we have')
  assert.equal(after?.fetchedAt, 1_000, 'and they are still dated when they were read')
  assert.equal(after?.error?.message, 'the quota service is down')
  usage.dispose()
})

test('a prepaid balance whose refresh fails keeps its last amount and read time, with the failure beside it (#2094)', async () => {
  // A balance-only account has no window, and a failed refresh used to read as silence: the card and its amount went.
  const removed: unknown[] = []
  const balance: MeterReading = { lanes: [], plan: null, account: null, credits: { remaining: 4.58, unit: 'USD', unlimited: false }, reached: null, fetchedAt: 1_000, staleAfterMs: 60_000 }
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter([balance, 'the balance service is down'])]]),
    onReport: () => undefined,
    onRemoved: (...args) => removed.push(args),
  })
  const good = (await usage.refresh(METERED))[0]
  assert.equal(good?.credits?.remaining, 4.58)

  const after = (await usage.refresh(METERED))[0]
  assert.equal(after?.credits?.remaining, 4.58, 'the amount we knew is still the best we have')
  assert.equal(after?.fetchedAt, 1_000, 'dated when it was read')
  assert.equal(after?.error?.message, 'the balance service is down')
  assert.deepEqual(removed, [], 'and the account is not dropped')
  usage.dispose()
})

test('a meter that fails before it has ever answered is still no card', async () => {
  const logged: string[] = []
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter(['the quota service is down'])]]),
    onReport: () => undefined,
    log: (message) => logged.push(message),
  })
  assert.deepEqual(await usage.refresh(METERED), [])
  assert.deepEqual(logged, ['a usage meter failed'])
  usage.dispose()
})

test('a meter that has never answered but says the key itself is wrong is a card, not silence', async () => {
  // Unlike a plain outage above: a 401 means "sign in / check key", which is
  // worth a card even with nothing earlier to keep it company.
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter([new MeterAuthError('sign in, or check the API key')])]]),
    onReport: () => undefined,
  })
  const [report] = await usage.refresh(METERED)
  assert.ok(report, 'a card, even with no prior reading')
  assert.deepEqual(report?.lanes, [])
  assert.equal(report?.error?.needsSignIn, true)
  assert.equal(report?.error?.message, 'sign in, or check the API key')
  usage.dispose()
})

const creditsReading = (
  remaining: number | null,
  unit: string,
  fetchedAt: number,
  unlimited = false,
): MeterReading => ({
  ...weekly(20, fetchedAt),
  account: null,
  credits: { remaining, unit, unlimited },
})

test('a balance report records the current reading and attaches only same-unit history with two points', async () => {
  let now = 1_000_000
  const recorded: unknown[][] = []
  let overlaySawHistory = false
  let historySince: number | undefined
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter([creditsReading(8, 'USD', 1)])]]),
    onReport: () => undefined,
    now: () => now,
    balances: {
      record: (...args: [RuntimeId, string, number, number, string, number]) => { recorded.push(args) },
      history: (_runtime, _account, since) => {
        historySince = since
        return [
          { at: now - 3_000, remaining: 12, unit: 'USD' },
          { at: now - 2_000, remaining: 9, unit: 'credits' },
          { at: now - 1_000, remaining: 8, unit: 'USD' },
        ]
      },
    },
    overlay: async (report) => {
      overlaySawHistory = report.balanceHistory !== undefined
      return { ...report, plan: 'Overlay' }
    },
  })
  try {
    const [report] = await usage.refresh(METERED)
    assert.deepEqual(recorded, [[METERED, '', 1, 8, 'USD', now]])
    assert.equal(historySince, now - 30 * 86_400_000)
    assert.deepEqual(report?.balanceHistory, {
      unit: 'USD',
      points: [{ at: now - 3_000, remaining: 12 }, { at: now - 1_000, remaining: 8 }],
    })
    assert.equal(overlaySawHistory, true, 'the overlay receives the report after history is attached')
    assert.equal(report?.plan, 'Overlay')
  } finally { usage.dispose() }
})

test('a cached balance restated more than an hour later is not recorded as a new reading', async () => {
  const fetchedAt = Date.parse('2026-08-22T12:00:00Z')
  let now = fetchedAt
  let ledgerHasSpend = false
  const store = new LedgerStore(':memory:')
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter([creditsReading(8, 'USD', fetchedAt)])]]),
    spend: { spendFor: () => ledgerHasSpend ? money(1) : null },
    onReport: () => undefined,
    now: () => now,
    balances: {
      record: (id, account, at, remaining, unit, pruneAt) => store.recordBalance(id, account, at, remaining, unit, pruneAt),
      history: (id, account, since) => store.balanceHistory(id, account, since),
    },
  })
  try {
    const [first] = await usage.refresh(METERED)
    assert.equal(first?.fetchedAt, fetchedAt)
    now += 2 * 60 * 60 * 1_000
    ledgerHasSpend = true
    await usage.settleLedger()
    const restated = usage.cached(METERED)
    assert.equal(restated?.fetchedAt, fetchedAt, 'the cached figure keeps its original observation time')
    assert.deepEqual(store.balanceHistory(METERED, '', fetchedAt).map(({ at, remaining }) => [at, remaining]), [[fetchedAt, 8]])
  } finally {
    usage.dispose()
    store.close()
  }
})

test('a balance report does not attach a single historical point', async () => {
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter([creditsReading(8, 'USD', 1)])]]),
    onReport: () => undefined,
    now: () => 1_000,
    balances: {
      record: () => undefined,
      history: () => [{ at: 500, remaining: 9, unit: 'USD' }],
    },
  })
  try {
    const [report] = await usage.refresh(METERED)
    assert.equal(report?.balanceHistory, undefined)
  } finally { usage.dispose() }
})

test('unlimited and unknown balances are not recorded', async () => {
  const recorded: unknown[][] = []
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter([
      creditsReading(8, 'USD', 1, true),
      creditsReading(null, 'USD', 2),
    ])]]),
    onReport: () => undefined,
    now: () => 2_000,
    balances: {
      record: (...args: [RuntimeId, string, number, number, string]) => { recorded.push(args) },
      history: () => [],
    },
  })
  try {
    await usage.refresh(METERED)
    await usage.refresh(METERED)
    assert.deepEqual(recorded, [])
  } finally { usage.dispose() }
})

test('a balance history write failure is logged without breaking the report', async () => {
  const logged: string[] = []
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter([creditsReading(8, 'USD', 1)])]]),
    onReport: () => undefined,
    log: (message) => logged.push(message),
    now: () => 2_000,
    balances: {
      record: () => { throw new Error('database unavailable') },
      history: () => [],
    },
  })
  try {
    const [report] = await usage.refresh(METERED)
    assert.equal(report?.credits?.remaining, 8)
    assert.deepEqual(logged, ['a prepaid balance could not be recorded'])
  } finally { usage.dispose() }
})

test('a meter with a good reading that later says the key is wrong keeps the reading, with needsSignIn on the failure', async () => {
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter([weekly(30, 1_000), new MeterAuthError('sign in, or check the API key')])]]),
    onReport: () => undefined,
  })
  const good = (await usage.refresh(METERED))[0]
  assert.equal(good?.lanes[0]?.usedPercent, 30)
  const after = (await usage.refresh(METERED))[0]
  assert.equal(after?.lanes[0]?.usedPercent, 30, 'the last good reading stands')
  assert.equal(after?.error?.needsSignIn, true)
  usage.dispose()
})

test("another sign-in's figures are drawn beside the report and never read as the agent's own", async () => {
  // Antigravity's: the `agy` CLI signs in apart from the ACP server, so its
  // quota may be another Google account's. Readiness, the strip and the tray
  // reduce over `lanes`; with the figures elsewhere, none of them can gate
  // the agent on them.
  const spentElsewhere: MeterReading = { ...weekly(100, 2_000), unverified: 'agy CLI sign-in' }
  const signedIn = {
    ...runtime(METERED),
    getAccount: async () => ({ accounts: [{ kind: 'agent', label: 'Google account' }], signInMethods: [] }),
  } as unknown as AgentRuntime
  const usage = new UsageService({
    runtimes: () => [signedIn],
    meters: new Map([[METERED, scriptedMeter([spentElsewhere, 'agy /usage failed: HTTP 503'])]]),
    onReport: () => undefined,
    // Inside the reading's freshness, so `limitsFor` answers from the cache.
    now: () => 3_000,
  })

  const report = (await usage.refresh(METERED))[0]
  assert.deepEqual(report?.lanes, [], 'nothing in the lanes that decide whether the agent can run')
  assert.equal(report?.reached, null)
  assert.equal(report?.unverified?.whose, 'agy CLI sign-in')
  assert.equal(report?.unverified?.lanes[0]?.usedPercent, 100)
  assert.equal(report?.unverified?.reached, 'weekly')
  assert.equal(report?.account, 'Google account', "the agent's own account is not lent to another sign-in's quota")
  assert.equal(report?.source.label, 'from a script')
  assert.equal(await usage.limitsFor(signedIn), null, 'the strip, the ring and the Settings card see nothing')

  // A failure keeps those figures the way it keeps an agent's own — and it is
  // that sign-in's failure, not the agent's: `report.error` is what makes the
  // chip read "Unavailable", and a failing `agy` says nothing about the agent.
  const after = (await usage.refresh(METERED))[0]
  assert.equal(after?.unverified?.lanes[0]?.usedPercent, 100)
  assert.equal(after?.unverified?.fetchedAt, 2_000, 'still dated when they were read')
  assert.equal(after?.unverified?.error?.message, 'agy /usage failed: HTTP 503')
  assert.equal(after?.error, null)
  usage.dispose()
})

/**
 * BLOCKING 1: a stored plan fee has to reach `usage/updated` — the push
 * `onReport` sends on every report, not only the two request paths — or a
 * fresh push wipes it off the card the moment it lands. `UsageService`'s
 * `overlay` option is the one seam every exit (`reports()`, `refresh()`,
 * the "kept" branches, `settleLedger()`) funnels through, so this proves the
 * merge happens without going anywhere near `host.ts`'s real `PlanStore`.
 */
test('a stored plan folds into every report the overlay sees, including the onReport push behind usage/updated', async () => {
  const pushed: UsageReport[] = []
  let spend: SpendSummary | null = null
  let turns: { readonly count: number; readonly since: number; readonly source: 'agent' | 'desk' } | null = null
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, meter]]),
    spend: { spendFor: () => spend, turnsFor: () => turns },
    onReport: (report) => pushed.push(report),
    overlay: async (report) => ({
      ...report,
      billing: { kinds: report.billing?.kinds ?? [], fee: { amount: 20, currency: 'USD', period: 'month', source: 'user' } },
    }),
  })

  const [first] = await usage.reports()
  assert.deepEqual(first?.billing?.fee, { amount: 20, currency: 'USD', period: 'month', source: 'user' })
  assert.deepEqual(pushed.at(-1)?.billing?.fee, { amount: 20, currency: 'USD', period: 'month', source: 'user' }, 'the push carries the stored fee too')
  assert.deepEqual(usage.cached(METERED)?.billing?.fee, { amount: 20, currency: 'USD', period: 'month', source: 'user' }, 'and so does the cache reports()/refresh() read from next time')

  spend = money(12.5)
  turns = { count: 12, since: 1, source: 'agent' }
  await usage.settleLedger()
  const settled = pushed.at(-1)
  assert.deepEqual(settled?.billing?.fee, { amount: 20, currency: 'USD', period: 'month', source: 'user' }, 'settlement preserves the stored plan overlay')
  assert.equal(settled?.turns?.count, 12)
  assert.equal(settled?.spend?.windowCost, 12.5)
  assert.equal(settled?.fetchedAt, first?.fetchedAt, 'settlement keeps the original meter reading')
  assert.deepEqual(usage.cached(METERED), settled, 'the cache and emitted report stay aligned')
  usage.dispose()
})

test('one agent whose read throws on a fresh start does not sink the others: it reads Unknown, and every agent asked is asked', async () => {
  const BROKEN = runtimeId('broken')
  const seen: UsageReport[] = []
  // `spendFor` throwing escapes the runtime's own guards: the whole read of that one agent rejects.
  const usage = new UsageService({
    runtimes: () => [runtime(METERED), runtime(SILENT), runtime(BROKEN)],
    meters: new Map([[METERED, meter]]),
    spend: { spendFor: (id) => { if (id === BROKEN) throw new Error('ledger unreadable'); return null } },
    onReport: (report) => seen.push(report),
  })
  try {
    const reports = await usage.reports()
    const byId = new Map(reports.map((report) => [report.runtime, report]))
    assert.equal(byId.get(METERED)?.lanes[0]?.usedPercent, 40, 'the agent that answered still shows')
    assert.equal(byId.has(SILENT), false, 'the silent agent has no reading, so the surfaces stand it in as Not reporting')
    assert.equal(byId.get(BROKEN)?.error?.message, 'ledger unreadable', 'the failed read is its own error, which reads Unknown')
    assert.deepEqual(byId.get(BROKEN)?.lanes, [])
    for (const id of [METERED, SILENT, BROKEN]) assert.equal(usage.asked(id), true, `${id} was asked`)
    assert.equal(usage.cached(BROKEN)?.error?.message, 'ledger unreadable', 'the host\'s cached view says the same')
    // What every surface lists from that: the answer, the failure as its own card, and the silent agent's Not reporting.
    const listed = trackedUsage([METERED, SILENT, BROKEN].map((id) => ({ id })), reports, [], Date.now(), (id) => usage.asked(id))
    assert.deepEqual(listed.filter(isSilentUsage).map((report) => report.runtime), [SILENT])
    assert.deepEqual(listed.filter((report) => !isSilentUsage(report)).map((report) => report.runtime).sort(), [BROKEN, METERED].sort())
  } finally { usage.dispose() }
})

test('a read that throws after the meter said to sign in keeps needsSignIn, so a carried-on turn never picks that account', async () => {
  // A throw says nothing about sign-in; the last thing the meter said about it still stands (review of the #2128 merge).
  let ledger = true
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter([new MeterAuthError('sign in, or check the API key'), new MeterAuthError('sign in, or check the API key')])]]),
    spend: { spendFor: () => { if (!ledger) throw new Error('ledger unreadable'); return null } },
    onReport: () => undefined,
  })
  try {
    assert.equal((await usage.refresh(METERED))[0]?.error?.needsSignIn, true)
    ledger = false
    const [after] = await usage.refresh(METERED, { byPerson: true })
    assert.equal(after?.error?.message, 'ledger unreadable')
    assert.equal(after?.error?.needsSignIn, true, 'the failure keeps the sign-in fact it cannot speak to')
    assert.equal(usage.cached(METERED)?.error?.needsSignIn, true)
  } finally { usage.dispose() }
})

/* A failure that is not about sign-in says nothing about sign-in (#2141): the last report's needsSignIn stands until a
   reading or a fresh answer from the source replaces it, since a carried-on turn reads it to pass over an account. */

test('a plain meter failure after one that said to sign in keeps needsSignIn beside the kept reading, until a reading clears it (#2141)', async () => {
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter([weekly(30, 1_000), new MeterAuthError('sign in, or check the API key'), 'the quota service is down', weekly(40, 2_000)])]]),
    onReport: () => undefined,
  })
  try {
    await usage.refresh(METERED)
    assert.equal((await usage.refresh(METERED))[0]?.error?.needsSignIn, true)
    const [down] = await usage.refresh(METERED, { byPerson: true })
    assert.equal(down?.lanes[0]?.usedPercent, 30, 'the last good reading stands')
    assert.equal(down?.error?.message, 'the quota service is down')
    assert.equal(down?.error?.needsSignIn, true, 'an outage says nothing about sign-in')
    const [read] = await usage.refresh(METERED, { byPerson: true })
    assert.equal(read?.lanes[0]?.usedPercent, 40)
    assert.equal(read?.error, null, 'a reading is what clears the mark')
  } finally { usage.dispose() }
})

test('a plain meter failure after a sign-in card with no reading keeps the card and its needsSignIn, rather than dropping it (#2141)', async () => {
  const removed: RuntimeId[] = []
  const usage = new UsageService({
    runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, scriptedMeter([new MeterAuthError('sign in, or check the API key'), 'the quota service is down'])]]),
    onReport: () => undefined,
    onRemoved: (id) => removed.push(id),
  })
  try {
    assert.equal((await usage.refresh(METERED))[0]?.error?.needsSignIn, true)
    const [down] = await usage.refresh(METERED, { byPerson: true })
    assert.ok(down, 'still a card')
    assert.equal(down?.error?.message, 'the quota service is down')
    assert.equal(down?.error?.needsSignIn, true)
    assert.equal(usage.cached(METERED)?.error?.needsSignIn, true)
    assert.deepEqual(removed, [])
  } finally { usage.dispose() }
})

test('a runtime whose own limits throw, with a meter that then fails plainly, keeps the needsSignIn the meter gave before (#2141)', async () => {
  const agent = runtime(METERED)
  const unreachable = {
    ...agent,
    info: { ...agent.info, capabilities: { ...agent.info.capabilities, metered: true } },
    getRateLimits: async () => { throw new Error('limits unreachable') },
  } as unknown as AgentRuntime
  const usage = new UsageService({
    runtimes: () => [unreachable],
    meters: new Map([[METERED, scriptedMeter([new MeterAuthError('sign in, or check the API key'), 'the quota service is down'])]]),
    onReport: () => undefined,
  })
  try {
    assert.equal((await usage.refresh(METERED))[0]?.error?.needsSignIn, true)
    const [down] = await usage.refresh(METERED)
    assert.ok(down)
    assert.equal(down?.error?.needsSignIn, true, 'neither failure was about sign-in')
  } finally { usage.dispose() }
})

test('restart keeps a failed first reading as display-only history, never live authority', async t => {
  const dir = tempDir('hd-usage-previous-'), path = join(dir, 'history.json')
  let failed = false
  const agent = runtime(METERED)
  const source = { ...meter, read: async () => {
    if (failed) throw new MeterAuthError('synthetic failure')
    return { ...(await meter.read())!, fetchedAt: 100_000 }
  } }
  const options = { runtimes: () => [agent], meters: new Map([[METERED, source]]), now: () => 110_000, onReport: () => {}, historyPath: path }
  const first = new UsageService(options)
  t.after(() => first.dispose())
  assert.equal((await first.refresh())[0]?.lanes[0]?.usedPercent, 40)
  first.dispose()
  failed = true
  const restarted = new UsageService(options)
  t.after(() => restarted.dispose())
  const report = (await restarted.refresh())[0]!
  assert.equal(report.error?.needsSignIn, true)
  assert.deepEqual(report.lanes, [])
  assert.equal(report.credits, null)
  assert.equal(report.reached, null)
  assert.equal((report as UsageReport & { historical?: { lanes: readonly { usedPercent: number }[]; fetchedAt: number } }).historical?.lanes[0]?.usedPercent, 40)
  assert.equal((report as UsageReport & { historical?: { fetchedAt: number } }).historical?.fetchedAt, 100_000)
  assert.equal((restarted.cached(METERED) as (UsageReport & { historical?: unknown }) | null)?.historical, undefined)
  assert.deepEqual(restarted.cached(METERED)?.lanes, [])
})

test('history cleanup failure warns without changing current cache and suppresses prior figures in this process', async t => {
  const { renameSync, rmSync } = await import('node:fs')
  const dir = tempDir('hd-usage-forget-'), folder = join(dir, 'store'), path = join(folder, 'history.json')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let fail = false, warnings = 0
  const source = { ...meter, read: async () => { if (fail) throw new MeterAuthError('private provider detail'); return { ...(await meter.read())!, fetchedAt: 100_000 } } }
  const options = { runtimes: () => [runtime(METERED)], meters: new Map([[METERED, source]]), now: () => 110_000,
    onReport: () => {}, historyPath: path, historyWarning: () => { warnings++ } }
  const first = new UsageService(options); await first.refresh(); first.dispose()
  fail = true
  const next = new UsageService(options); t.after(() => next.dispose())
  assert.ok((await next.refresh())[0]?.historical)
  const current = next.cached(METERED)
  renameSync(folder, join(dir, 'saved'))
  writeFileSync(folder, 'not a directory')
  await next.forgetHistory(METERED)
  assert.equal(warnings, 1)
  assert.deepEqual(next.cached(METERED), current)
  assert.equal((await next.refresh())[0]?.historical, undefined)
})

test('successful forget fences an in-flight prior observation and prevents replay after restart', async t => {
  const { rmSync } = await import('node:fs')
  const dir = tempDir('hd-usage-epoch-'), path = join(dir, 'history.json')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve }), gate = new Promise<void>(resolve => { release = resolve })
  const source = { ...meter, read: async () => { enter(); await gate; return { ...(await meter.read())!, fetchedAt: 100_000 } } }
  const options = { runtimes: () => [runtime(METERED)], meters: new Map([[METERED, source]]), now: () => 110_000, onReport: () => {}, historyPath: path }
  const usage = new UsageService(options); t.after(() => usage.dispose())
  const pending = usage.refresh(); await entered
  await usage.forgetHistory(METERED); release(); await pending; usage.dispose()
  const failed = { ...source, read: async () => { throw new MeterAuthError('offline') } }
  const next = new UsageService({ ...options, meters: new Map([[METERED, failed]]) }); t.after(() => next.dispose())
  assert.equal((await next.refresh())[0]?.historical, undefined)
})

test('a failed first meter read, but not a silent or disabled read, may show history without creating live cache', async t => {
  const dir = tempDir('hd-usage-silent-'), path = join(dir, 'history.json')
  let mode: 'good' | 'failure' | 'silent' = 'good', allowed = true, reads = 0
  const source = { ...meter, read: async () => {
    reads++
    if (mode === 'failure') throw new Error('fixture failure')
    if (mode === 'silent') return null
    return { ...(await meter.read())!, fetchedAt: 100_000 }
  } }
  const options = { runtimes: () => allowed ? [runtime(METERED)] : [], meters: new Map([[METERED, source]]), now: () => 110_000,
    onReport: () => {}, historyPath: path, historyAllowed: () => allowed }
  const seed = new UsageService(options); await seed.refresh(); seed.dispose()
  mode = 'silent'
  const silent = new UsageService(options); assert.deepEqual(await silent.refresh(), []); silent.dispose()
  mode = 'failure'
  const failed = new UsageService(options); t.after(() => failed.dispose())
  const result = (await failed.refresh())[0]!
  assert.equal(result.historical?.lanes[0]?.usedPercent, 40)
  assert.equal(failed.cached(METERED), null, 'display-only failure shell is not live cache')
  assert.equal((await failed.reports())[0]?.historical?.fetchedAt, 100_000, 'history survives the read cooldown')
  allowed = false
  const before = reads
  assert.deepEqual(await failed.refresh(), [])
  assert.equal(reads, before, 'disabled tracking does not ask the source')
})

test('persisted history contains only quota facts, not account labels or failures', async t => {
  const { readFileSync, readdirSync, statSync } = await import('node:fs')
  const dir = tempDir('hd-usage-private-'), path = join(dir, 'history.json')
  const source = { ...meter, read: async () => ({ ...(await meter.read())!, account: 'dev@example.com', fetchedAt: 100_000 }) }
  const usage = new UsageService({ runtimes: () => [runtime(METERED)], meters: new Map([[METERED, source]]), now: () => 110_000,
    onReport: () => {}, historyPath: path }); t.after(() => usage.dispose())
  await usage.refresh()
  const file = join(`${path}.d`, readdirSync(`${path}.d`)[0]!)
  const bytes = readFileSync(file, 'utf8')
  assert.doesNotMatch(bytes, /dev@example\.com|account|billing|spend|error/)
  assert.equal(statSync(file).mode & 0o777, 0o600)
})

test('a watched credential change invalidates saved history before the next process', async t => {
  const { readdir } = await import('node:fs/promises')
  const dir = tempDir('hd-usage-file-change-'), path = join(dir, 'history.json')
  const source = { ...meter, source: { kind: 'api' as const, label: 'fake' }, read: async () => ({ ...(await meter.read())!, fetchedAt: 100_000 }) }
  const options = { runtimes: () => [runtime(METERED)], meters: new Map([[METERED, source]]), now: () => 110_000, onReport: () => {}, historyPath: path }
  const first = new UsageService(options); t.after(() => first.dispose()); await first.refresh()
  assert.equal((await readdir(`${path}.d`)).length, 1)
  first.invalidate(METERED, 'file')
  await first.flushHistory()
  assert.deepEqual(await readdir(`${path}.d`), [])
  const next = new UsageService({ ...options, meters: new Map([[METERED, { ...source, read: async () => { throw new MeterAuthError('offline') } }]]) })
  t.after(() => next.dispose())
  assert.equal((await next.refresh())[0]?.historical, undefined)
})

test('turning tracking off while a read is in flight does not open saved history', async t => {
  const { UsageHistory } = await import('../src/usage/history.js')
  const dir = tempDir('hd-usage-off-'), path = join(dir, 'history.json')
  let enabled = true, release!: () => void, started!: () => void
  const startedReading = new Promise<void>(resolve => { started = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  const source = { ...meter, read: async () => { started(); await gate; throw new MeterAuthError('offline') } }
  const read = t.mock.method(UsageHistory.prototype, 'read')
  const usage = new UsageService({ runtimes: () => enabled ? [runtime(METERED)] : [], meters: new Map([[METERED, source]]),
    now: () => 110_000, onReport: () => {}, historyPath: path, historyAllowed: () => enabled }); t.after(() => usage.dispose())
  const pending = usage.refresh(); await startedReading; enabled = false; release(); await pending
  assert.equal(read.mock.callCount(), 0)
  assert.deepEqual(await usage.reports(), [])
})

test('disposing during the first failed refresh cannot start a history read afterward', async t => {
  const { UsageHistory } = await import('../src/usage/history.js')
  const path = join(tempDir('hd-usage-dispose-'), 'history')
  let release!: () => void, started!: () => void
  const startedReading = new Promise<void>(resolve => { started = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  const source = { ...meter, read: async () => { started(); await gate; throw new MeterAuthError('offline') } }
  const read = t.mock.method(UsageHistory.prototype, 'read')
  const usage = new UsageService({ runtimes: () => [runtime(METERED)], meters: new Map([[METERED, source]]),
    now: () => 110_000, onReport: () => {}, historyPath: path })
  const pending = usage.refresh(); await startedReading
  usage.dispose(); await usage.flushHistory()
  release(); await pending
  assert.equal(read.mock.callCount(), 0)
})

test('disposing while history admission waits does not start the provider afterward', async t => {
  const { UsageHistory } = await import('../src/usage/history.js')
  let release!: () => void, reads = 0
  const gate = new Promise<void>(resolve => { release = resolve })
  t.mock.method(UsageHistory.prototype, 'begin', async () => { await gate; return null })
  const source = { ...meter, read: async () => { reads++; return null } }
  const service = new UsageService({ runtimes: () => [runtime(METERED)], meters: new Map([[METERED, source]]),
    historyPath: join(tempDir('hd-usage-dispose-begin-'), 'history'), onReport: () => {} })
  const pending = service.refresh()
  service.dispose(); release(); await pending
  assert.equal(reads, 0)
})

test('turning tracking off while history admission waits does not start the provider afterward', async t => {
  const { UsageHistory } = await import('../src/usage/history.js')
  const path = join(tempDir('hd-usage-off-begin-'), 'history')
  const store = new UsageHistory(path, () => 110_000)
  await store.write(METERED, await store.begin(METERED), { lanes: [{ id: 'week', label: 'Week', usedPercent: 40, windowMinutes: 60, resetsAt: null }], credits: null, fetchedAt: 100_000 })
  let release!: () => void, reads = 0, enabled = true
  const gate = new Promise<void>(resolve => { release = resolve })
  const begin = t.mock.method(UsageHistory.prototype, 'begin', async () => { await gate; return null })
  const source = { ...meter, read: async () => { reads++; throw new MeterAuthError('offline') } }
  const service = new UsageService({ runtimes: () => enabled ? [runtime(METERED)] : [], meters: new Map([[METERED, source]]), historyAllowed: () => enabled,
    historyPath: path, now: () => 110_000, onReport: () => {} })
  t.after(() => service.dispose())
  const pending = service.refresh()
  enabled = false; release(); await pending
  assert.equal(reads, 0)
  assert.equal(service.asked(METERED), false, 'a cancelled admission is not an attempted first reading')
  begin.mock.restore(); enabled = true
  assert.equal((await service.refresh())[0]?.historical?.lanes[0]?.usedPercent, 40)
})

test('concurrent refreshes coalesce while history admission is pending', async t => {
  const { UsageHistory } = await import('../src/usage/history.js')
  let release!: () => void, reads = 0
  const gate = new Promise<void>(resolve => { release = resolve })
  const begin = t.mock.method(UsageHistory.prototype, 'begin', async () => { await gate; return null })
  const source = { ...meter, read: async () => { reads++; return meter.read() } }
  const service = new UsageService({ runtimes: () => [runtime(METERED)], meters: new Map([[METERED, source]]),
    historyPath: join(tempDir('hd-usage-coalesce-begin-'), 'history'), onReport: () => {} })
  t.after(() => service.dispose())
  const first = service.refresh(), second = service.refresh()
  assert.equal(begin.mock.callCount(), 1)
  release(); await Promise.all([first, second])
  assert.equal(reads, 1)
})

test('forgetting a disabled runtime preserves another runtime’s displayed history', async t => {
  const { UsageHistory } = await import('../src/usage/history.js')
  const path = join(tempDir('hd-usage-two-history-'), 'history')
  const other = runtimeId('other-history'), store = new UsageHistory(path, () => 110_000)
  const previous = { lanes: [{ id: 'week', label: 'Week', usedPercent: 40, windowMinutes: 10080, resetsAt: null }], credits: null, fetchedAt: 100_000 }
  await store.write(other, await store.begin(other), previous)
  const source = { ...meter, read: async () => { throw new MeterAuthError('offline') } }
  const usage = new UsageService({ runtimes: () => [runtime(other)], meters: new Map([[other, source]]),
    now: () => 110_000, onReport: () => {}, historyPath: path, historyAllowed: id => id === other })
  t.after(() => usage.dispose())
  assert.equal((await usage.refresh())[0]?.historical?.lanes[0]?.usedPercent, 40)
  await usage.forgetHistory(METERED)
  assert.equal((await usage.reports())[0]?.historical?.lanes[0]?.usedPercent, 40)
})

test('concurrent failed first refreshes recover each runtime’s history', async t => {
  const { UsageHistory } = await import('../src/usage/history.js')
  const path = join(tempDir('hd-usage-concurrent-history-'), 'history')
  const store = new UsageHistory(path, () => 110_000)
  const saved = (usedPercent: number) => ({ lanes: [{ id: 'week', label: 'Week', usedPercent, windowMinutes: 60, resetsAt: null }], credits: null, fetchedAt: 100_000 })
  await store.write(METERED, await store.begin(METERED), saved(20))
  await store.write(SILENT, await store.begin(SILENT), saved(70))
  const failing = { ...meter, read: async () => { throw new MeterAuthError('offline') } }
  const service = new UsageService({ runtimes: () => [runtime(METERED), runtime(SILENT)], meters: new Map([[METERED, failing], [SILENT, failing]]), historyPath: path, now: () => 110_000, onReport: () => {} })
  t.after(() => service.dispose())
  const reports = await service.refresh()
  assert.deepEqual(reports.map(report => report.historical?.lanes[0]?.usedPercent), [20, 70])
})

test('a file quota update preserves its latest history for a failed refresh after restart', async t => {
  const { ClaudeFileMeter } = await import('../src/usage/claude-file.js')
  const dir = tempDir('hd-usage-file-quota-'), path = join(dir, 'history'), quota = join(dir, 'quota.json')
  const put = (percent: number, fetchedAtMs: number) => writeFileSync(quota, JSON.stringify({ oauthAccount: { emailAddress: 'dev@example.com' }, cachedUsageUtilization: { fetchedAtMs, utilization: { seven_day: { utilization: percent } } } }))
  put(40, 100_000)
  let seen!: () => void
  const updated = new Promise<void>(resolve => { seen = resolve })
  const service = new UsageService({ runtimes: () => [runtime(METERED)], meters: new Map([[METERED, new ClaudeFileMeter(quota)]]), historyPath: path, now: () => 110_000,
    onReport: report => { if (report.lanes[0]?.usedPercent === 55) seen() } })
  t.after(() => service.dispose())
  await service.refresh()
  put(55, 105_000)
  service.invalidate(METERED, 'file')
  const timeout = setTimeout(() => seen(), 2_000)
  await updated; clearTimeout(timeout)
  assert.equal((await service.reports())[0]?.lanes[0]?.usedPercent, 55, 'the file update was observed')
  await service.flushHistory(); service.dispose()
  const failed = new UsageService({ runtimes: () => [runtime(METERED)], meters: new Map([[METERED, { ...meter, read: async () => { throw new MeterAuthError('offline') } }]]), historyPath: path, now: () => 110_000, onReport: () => {} })
  t.after(() => failed.dispose())
  assert.equal((await failed.refresh())[0]?.historical?.lanes[0]?.usedPercent, 55)
})

test('a file account replacement with the same email fences the old reading even if the new save fails', async t => {
  const { ClaudeFileMeter } = await import('../src/usage/claude-file.js')
  const { UsageHistory } = await import('../src/usage/history.js')
  const dir = tempDir('hd-usage-file-replace-'), path = join(dir, 'history'), quota = join(dir, 'quota.json')
  const put = (id: string, percent: number) => writeFileSync(quota, JSON.stringify({ oauthAccount: { accountUuid: id, emailAddress: 'dev@example.com' }, cachedUsageUtilization: { accountUuid: id, fetchedAtMs: 100_000 + percent, utilization: { seven_day: { utilization: percent } } } }))
  const original = UsageHistory.prototype.write
  t.mock.method(UsageHistory.prototype, 'write', async function (this: InstanceType<typeof UsageHistory>, ...args: Parameters<InstanceType<typeof UsageHistory>['write']>) {
    if (args[2].lanes[0]?.usedPercent === 55) return
    await original.apply(this, args)
  })
  let seen!: () => void
  const emitted: UsageReport[] = []
  const updated = new Promise<void>(resolve => { seen = resolve })
  put('fake-first', 40)
  const service = new UsageService({ runtimes: () => [runtime(METERED)], meters: new Map([[METERED, new ClaudeFileMeter(quota)]]), historyPath: path, now: () => 110_000,
    onReport: report => { emitted.push(report); if (report.lanes[0]?.usedPercent === 55) seen() } })
  t.after(() => service.dispose())
  await service.refresh(); put('fake-second', 55); service.invalidate(METERED, 'file')
  const timeout = setTimeout(() => seen(), 2_000)
  await updated; clearTimeout(timeout)
  assert.equal((await service.reports())[0]?.lanes[0]?.usedPercent, 55)
  await service.flushHistory(); service.dispose()
  const failed = new UsageService({ runtimes: () => [runtime(METERED)], meters: new Map([[METERED, { ...meter, read: async () => { throw new MeterAuthError('offline') } }]]), historyPath: path, now: () => 110_000, onReport: () => {} })
  t.after(() => failed.dispose())
  assert.equal((await failed.refresh())[0]?.historical, undefined, 'the old account is not replayed after a successful fence')
  assert.doesNotMatch(JSON.stringify(emitted), /fake-first|fake-second|historyIdentity/, 'account identifiers stay inside the service')
})

test('a different process forgetting during a captured file reading cannot be undone by an identity fence', async t => {
  const { ClaudeFileMeter } = await import('../src/usage/claude-file.js')
  const { UsageHistory } = await import('../src/usage/history.js')
  const { execFileSync } = await import('node:child_process')
  const dir = tempDir('hd-usage-file-cross-forget-'), path = join(dir, 'history'), quota = join(dir, 'quota.json')
  const put = (id: string, percent: number) => writeFileSync(quota, JSON.stringify({ oauthAccount: { accountUuid: id, emailAddress: 'dev@example.com' }, cachedUsageUtilization: { accountUuid: id, fetchedAtMs: 100_000 + percent, utilization: { seven_day: { utilization: percent } } } }))
  let release!: () => void, captured!: () => void, seen!: () => void, didCapture = false, didUpdate = false
  const gate = new Promise<void>(resolve => { release = resolve }), started = new Promise<void>(resolve => { captured = resolve }), updated = new Promise<void>(resolve => { seen = resolve })
  const original = ClaudeFileMeter.prototype.read
  t.mock.method(ClaudeFileMeter.prototype, 'read', async function (this: InstanceType<typeof ClaudeFileMeter>) {
    const reading = await original.call(this)
    if (reading?.lanes[0]?.usedPercent === 55) { didCapture = true; captured(); await gate }
    return reading
  })
  put('fake-first', 40)
  const service = new UsageService({ runtimes: () => [runtime(METERED)], meters: new Map([[METERED, new ClaudeFileMeter(quota)]]), historyPath: path, now: () => 110_000,
    onReport: report => { if (report.lanes[0]?.usedPercent === 55) { didUpdate = true; seen() } } })
  t.after(() => { release(); service.dispose() })
  await service.refresh(); put('fake-second', 55); service.invalidate(METERED, 'file')
  const timeout = setTimeout(() => captured(), 2_000)
  await started; clearTimeout(timeout)
  assert.equal(didCapture, true, 'the replacement reading was captured before the other process forgot it')
  const moduleUrl = new URL('../src/usage/history.js', import.meta.url).href
  execFileSync(process.execPath, ['--input-type=module', '-e', `import { UsageHistory } from ${JSON.stringify(moduleUrl)}; await new UsageHistory(process.argv[1]).forget(${JSON.stringify(METERED)})`, path])
  release()
  const done = setTimeout(() => seen(), 2_000)
  await updated; clearTimeout(done)
  assert.equal(didUpdate, true, 'the captured reading finished processing')
  assert.equal((await service.reports())[0]?.lanes[0]?.usedPercent, 55)
  await service.flushHistory(); service.dispose()
  assert.equal(await new UsageHistory(path, () => 110_000).read(METERED), null)
  const fresh = new UsageService({ runtimes: () => [runtime(METERED)], meters: new Map([[METERED, new ClaudeFileMeter(quota)]]), historyPath: path, now: () => 110_000, onReport: () => {} })
  t.after(() => fresh.dispose())
  await fresh.refresh(); await fresh.flushHistory()
  assert.equal((await new UsageHistory(path, () => 110_000).read(METERED))?.lanes[0]?.usedPercent, 55, 'a new read can save after the forget')
})

test('a reading whose window refilled since it was read leaves the host marked, with no current figure (owner, 2026-12-09)', async t => {
  const DAY = 86_400_000
  const read = 1_000 * DAY, resets = read + 6 * DAY
  let now = read + 60_000
  const pushed: UsageReport[] = []
  const usage = new UsageService({ runtimes: () => [runtime(METERED)],
    meters: new Map([[METERED, { ...meter, read: async () => ({ ...(await meter.read())!, fetchedAt: read,
      lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 3, windowMinutes: 10_080, resetsAt: resets }] }) }]]),
    now: () => now, onReport: report => pushed.push(report) })
  t.after(() => usage.dispose())
  const [inside] = await usage.reports()
  assert.equal(inside?.stale, undefined, 'an old reading still inside its window is kept as it is')
  assert.equal(inside?.lanes[0]?.usageKnown, undefined)
  now = resets + DAY
  const [after] = await usage.reports()
  assert.equal(after?.stale, 'reset')
  assert.equal(after?.lanes[0]?.usageKnown, false, 'last cycle\'s 3% is never drawn as 97% left')
  assert.equal(after?.fetchedAt, read, 'the read time stays the source\'s own')
  assert.equal(usage.cached(METERED)?.stale, 'reset', 'every decider reads the same mark')
})

// A metered agent at rest (`idle`) that answers only once woken, beside a file meter whose copy is two hours old.
const restingAgent = (clock: { now: number }, options: { live?: () => number | null; state?: 'idle' | 'ready' | 'starting' } = {}) => {
  const HOUR = 3_600_000
  const seen = { state: options.state ?? 'idle' as 'idle' | 'ready' | 'starting', asked: [] as (boolean | undefined)[], woken: [] as RuntimeId[] }
  const agent = { ...runtime(METERED),
    info: { id: METERED, name: 'metered', capabilities: { metered: true }, presentation: { name: 'metered' } },
    health: () => ({ state: seen.state }),
    getRateLimits: async (options_?: { refresh?: boolean }) => {
      seen.asked.push(options_?.refresh)
      const live = options?.live?.() ?? null
      if (seen.state !== 'ready' || live === null) return null
      return { lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: live, windowMinutes: 10_080, resetsAt: clock.now + 48 * HOUR }], fetchedAt: clock.now, staleAfterMs: 120_000 }
    },
  } as unknown as AgentRuntime
  const file = (): UsageMeter => ({ ...meter, read: async () => ({ ...(await meter.read())!, fetchedAt: clock.now - 2 * HOUR, staleAfterMs: 120_000,
    lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 3, windowMinutes: 10_080, resetsAt: clock.now + 24 * HOUR }] }) })
  const wakeRuntime = async (target: AgentRuntime, read: () => Promise<UsageReport | null>) => {
    seen.woken.push(target.info.id)
    if (seen.state === 'idle') seen.state = 'ready'
    return read()
  }
  return { agent, file, wakeRuntime, seen }
}

test('a headless source refreshes on cold start and respects the resting wake floor', async t => {
  const clock = { now: 10_000_000 }
  const { agent, file, wakeRuntime, seen } = restingAgent(clock, { live: () => 38 })
  const usage = new UsageService({ runtimes: () => [agent], now: () => clock.now, onReport: () => {},
    meters: new Map([[METERED, { ...file(), headlessRefresh: true }]]), wakeRuntime })
  t.after(() => usage.dispose())
  assert.equal((await usage.reports())[0]?.lanes[0]?.usedPercent, 38)
  assert.deepEqual(seen.asked, [true])
  seen.state = 'idle'
  clock.now += 3 * 60_000
  await usage.reports()
  assert.equal(seen.woken.length, 1)
})

test('an out-of-date reading wakes a resting agent once to ask again, at most once in 15 minutes (owner, 2026-12-09)', async t => {
  const HOUR = 3_600_000
  const clock = { now: 1_000 * HOUR }
  let live: number | null = null
  const { agent, file, wakeRuntime, seen } = restingAgent(clock, { live: () => live })
  const usage = new UsageService({ runtimes: () => [agent], now: () => clock.now, onReport: () => {},
    meters: new Map([[METERED, file()]]), wakeRuntime })
  t.after(() => usage.dispose())

  // First read: nothing cached, so nothing to call out of date; the old file stands and is not woken for.
  const [first] = await usage.reports()
  assert.equal(first?.lanes[0]?.usedPercent, 3)
  assert.deepEqual(seen.woken, [])

  // A minute later the reading is two hours old: the agent is woken and asked to refresh. It answered and had nothing
  // newer for the file to be replaced with: no failure, the figures stand with when they were read.
  clock.now += 61_000
  const [second] = await usage.reports()
  assert.deepEqual(seen.woken, [METERED])
  assert.equal(seen.asked.at(-1), true)
  assert.equal(second?.lanes[0]?.usedPercent, 3)
  assert.equal(second?.error, null, 'a refresh that reached its source is no failure')

  // Within the floor nothing wakes it again, however often a surface or the host's own refresh asks.
  seen.state = 'idle'
  clock.now += 5 * 60_000
  await usage.reports()
  await usage.refresh(METERED)
  await usage.refresh()
  assert.equal(seen.woken.length, 1, 'the host\'s own refresh is held to the floor too')

  // Past the floor the agent answers live.
  clock.now += 15 * 60_000
  live = 40
  const [third] = await usage.reports()
  assert.equal(seen.woken.length, 2)
  assert.equal(third?.lanes[0]?.usedPercent, 40)
  assert.equal(third?.error, null)
})

test('only the person\'s own refresh wakes an agent inside the floor; with no agent named, it asks every agent shown (review, 2026-12-09)', async t => {
  const HOUR = 3_600_000
  const clock = { now: 1_000 * HOUR }
  const { agent, file, wakeRuntime, seen } = restingAgent(clock)
  const usage = new UsageService({ runtimes: () => [agent], now: () => clock.now, onReport: () => {},
    meters: new Map([[METERED, file()]]), wakeRuntime })
  t.after(() => usage.dispose())
  await usage.reports()
  clock.now += 61_000
  await usage.reports()
  assert.equal(seen.woken.length, 1)
  seen.state = 'idle'
  clock.now += 61_000
  // A goal's allowance check and the Lead's meter call refresh(id) with no person behind it.
  await usage.refresh(METERED)
  assert.equal(seen.woken.length, 1)
  await usage.refresh(METERED, { byPerson: true })
  assert.equal(seen.woken.length, 2, 'the person\'s Refresh is not held back')
  seen.state = 'idle'
  clock.now += 61_000
  await usage.refresh(undefined, { byPerson: true })
  assert.equal(seen.woken.length, 3, 'the Dashboard\'s one Refresh is the person\'s act for every agent it shows')
})

test('an agent whose last answer was that it needs signing in is never woken automatically; the person\'s refresh may (review, 2026-12-09)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const HOUR = 3_600_000
  const clock = { now: 1_000 * HOUR }
  const { agent, wakeRuntime, seen } = restingAgent(clock)
  const signedOut: UsageMeter = { ...meter, read: async () => { throw new MeterAuthError('Sign in again') } }
  const usage = new UsageService({ runtimes: () => [agent], now: () => clock.now, onReport: () => {},
    meters: new Map([[METERED, signedOut]]), wakeRuntime })
  t.after(() => usage.dispose())
  const [first] = await usage.reports()
  assert.equal(first?.error?.needsSignIn, true)
  for (const step of [61_000, 2 * HOUR, 3 * HOUR]) {
    clock.now += step
    t.mock.timers.tick(step)
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
    await usage.reports()
    await usage.refresh(METERED)
  }
  assert.deepEqual(seen.woken, [], 'neither a poll, the recheck timer nor the host\'s refresh starts it')
  await usage.refresh(METERED, { byPerson: true })
  assert.deepEqual(seen.woken, [METERED])
})

test('a refresh that cannot reach the agent says so beside the old figures (review, 2026-12-09)', async t => {
  const HOUR = 3_600_000
  const clock = { now: 1_000 * HOUR }
  const { agent, file, wakeRuntime } = restingAgent(clock, { state: 'starting' })
  const usage = new UsageService({ runtimes: () => [agent], now: () => clock.now, onReport: () => {},
    meters: new Map([[METERED, file()]]), wakeRuntime })
  t.after(() => usage.dispose())
  await usage.reports()
  const [report] = await usage.refresh(METERED, { byPerson: true })
  assert.equal(report?.lanes[0]?.usedPercent, 3)
  assert.equal(report?.error?.message, 'the agent could not be asked for a newer reading')
})

test('a live read that fails is not cleared by an old file read beside it (owner, 2026-12-09)', async t => {
  const agent = { ...runtime(METERED),
    info: { id: METERED, name: 'metered', capabilities: { metered: true }, presentation: { name: 'metered' } },
    getRateLimits: async () => { throw new Error('Could not refresh usage from the running agent.') },
  } as unknown as AgentRuntime
  const usage = new UsageService({ runtimes: () => [agent], now: () => 10_000_000, onReport: () => {},
    meters: new Map([[METERED, meter]]) })
  t.after(() => usage.dispose())
  const [report] = await usage.reports()
  assert.equal(report?.lanes[0]?.usedPercent, 40)
  assert.equal(report?.error?.message, 'Could not refresh usage from the running agent.')
})

test('a host that can wake agents rechecks a metered reading on its own after its window refills (owner, 2026-12-09)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000_000
  let calls = 0
  const agent = { ...runtime(METERED),
    info: { id: METERED, name: 'metered', capabilities: { metered: true }, presentation: { name: 'metered' } },
    getRateLimits: async () => { calls++; return { lanes: [{ id: 'session', label: 'Session', usedPercent: 10, windowMinutes: 300, resetsAt: now + 10 * 60_000 }], fetchedAt: now, staleAfterMs: 120_000 } },
  } as unknown as AgentRuntime
  const usage = new UsageService({ runtimes: () => [agent], now: () => now, onReport: () => {}, meters: new Map(),
    wakeRuntime: async (_runtime, read) => read() })
  t.after(() => usage.dispose())
  await usage.reports()
  assert.equal(calls, 1)
  now += 11 * 60_000
  t.mock.timers.tick(11 * 60_000)
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 2, 'asked again a minute after the window refilled, with no surface open')
})
