import { afterEach, describe, expect, it, vi } from 'vitest'

import { runtimeId, type AccountStatus, type RuntimeInfo, type UsageLane, type UsageReport } from '@harnessdesk/protocol'

import { describeTray, startTrayUpdates } from './tray'

/**
 * What the menu bar says with no window open.
 *
 * The claims worth pinning are the ones read at a glance: the figure on the
 * status item is the current agent's, each row says what that agent has
 * left in the words the header strip uses, a row with no figure says its state
 * instead, and every row carries the mark the menu draws beside it — and the
 * figure the shell needs to draw a bar.
 */

const NOON = new Date('2026-08-22T12:00:00').getTime()
const HOUR = 3_600_000

const runtime = (id: string, name: string): RuntimeInfo =>
  ({ id, name, capabilities: {}, presentation: { name } }) as unknown as RuntimeInfo

const lane = (over: Partial<UsageLane> & Pick<UsageLane, 'id' | 'usedPercent'>): UsageLane => ({
  label: over.label ?? over.id,
  windowMinutes: 10_080,
  resetsAt: null,
  ...over,
})

const report = (id: string, lanes: readonly UsageLane[], over: Partial<UsageReport> = {}): UsageReport =>
  ({
    runtime: id,
    account: null,
    plan: null,
    lanes,
    credits: null,
    spend: null,
    reached: null,
    source: { kind: 'runtime', label: 'from its own API' },
    fetchedAt: NOON,
    staleAfterMs: 5 * 60_000,
    error: null,
    ...over,
  }) as unknown as UsageReport

const signedIn = { accounts: [{ id: 'me' }], signInMethods: [] } as unknown as AccountStatus
const signedOut = { accounts: [], signInMethods: [{ id: 'browser', label: 'Sign in', flow: 'browser' }] } as unknown as AccountStatus

const tray = (over: Partial<Parameters<typeof describeTray>[0]> = {}) =>
  describeTray({
    runtimes: [],
    usage: [],
    accountsByRuntime: {},
    accountPrefs: {},
    health: null,
    activeRuntime: null,
    now: NOON,
    ...over,
  })

describe('tray update lifetime', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('publishes immediately, refreshes from the clock, and stops after cleanup', () => {
    vi.useFakeTimers(); vi.setSystemTime(NOON)
    const publish = vi.fn()
    vi.stubGlobal('harnessdesk', { setTraySummary: publish })
    const input = { runtimes: [runtime('agent', 'Agent')], usage: [report('agent', [lane({ id: 'session', usedPercent: 17, resetsAt: NOON + 3 * HOUR })])],
      accountsByRuntime: { agent: signedIn }, accountPrefs: {}, health: null, activeRuntime: null, hideAddresses: false } as Parameters<typeof startTrayUpdates>[0]
    const stop = startTrayUpdates(input)
    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenLastCalledWith(describeTray({ ...input, now: NOON }))
    vi.advanceTimersByTime(60_000)
    expect(publish).toHaveBeenCalledTimes(2)
    expect(publish).toHaveBeenLastCalledWith(describeTray({ ...input, now: NOON + 60_000 }))
    stop?.()
    vi.advanceTimersByTime(120_000)
    expect(publish).toHaveBeenCalledTimes(2)
  })

  it('does not start a timer outside the desktop', () => {
    vi.useFakeTimers(); vi.stubGlobal('harnessdesk', undefined)
    const input = { runtimes: [], usage: [], accountsByRuntime: {}, accountPrefs: {}, health: null, activeRuntime: null, hideAddresses: false }
    expect(startTrayUpdates(input)).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('replaces the old timer when the tray inputs change', () => {
    vi.useFakeTimers(); vi.setSystemTime(NOON)
    const publish = vi.fn()
    vi.stubGlobal('harnessdesk', { setTraySummary: publish })
    const input = { runtimes: [runtime('first', 'First')], usage: [], accountsByRuntime: {}, accountPrefs: {}, health: null, activeRuntime: null, hideAddresses: false }
    const stopFirst = startTrayUpdates(input)
    expect(publish.mock.lastCall?.[0].agents[0].name).toBe('First')
    stopFirst?.()
    const stopSecond = startTrayUpdates({ ...input, runtimes: [runtime('second', 'Second')] })
    expect(publish.mock.lastCall?.[0].agents[0].name).toBe('Second')
    vi.advanceTimersByTime(60_000)
    expect(publish).toHaveBeenCalledTimes(3)
    expect(publish.mock.lastCall?.[0].agents[0].name).toBe('Second')
    stopSecond?.()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('describeTray', () => {
  it('puts the current agent in the menu bar, not the one with least left', () => {
    const summary = tray({
      runtimes: [runtime('claude', 'Claude Code'), runtime('cursor', 'Cursor Agent')],
      accountsByRuntime: { claude: signedIn, cursor: signedIn } as never,
      activeRuntime: runtimeId('claude'),
      usage: [
        report('claude', [lane({ id: 'weekly', usedPercent: 42 })]),
        report('cursor', [lane({ id: 'weekly', usedPercent: 88 })]),
      ],
    })
    expect(summary.title).toBe('58%')
    expect(summary.tooltip).toBe('Claude Code — 58% left')
    expect(summary.agents.map((agent) => agent.current)).toEqual([true, false])
    expect(summary.agents.map((agent) => agent.detail)).toEqual(['58% left', '12% left'])
  })

  it('says when the current agent is back, rather than 0%, once it is out', () => {
    const summary = tray({
      runtimes: [runtime('cursor', 'Cursor Agent')],
      accountsByRuntime: { cursor: signedIn } as never,
      activeRuntime: runtimeId('cursor'),
      usage: [report('cursor', [lane({ id: 'weekly', usedPercent: 100, resetsAt: NOON + 3 * HOUR })])],
    })
    expect(summary.title).toBe('↻3h')
    expect(summary.tooltip).toBe('Cursor Agent — 0% left, resets in 3h')
  })

  it('says 0% when the current agent is out and nothing says when it is back', () => {
    const summary = tray({
      runtimes: [runtime('cursor', 'Cursor Agent')],
      accountsByRuntime: { cursor: signedIn } as never,
      activeRuntime: runtimeId('cursor'),
      usage: [report('cursor', [lane({ id: 'weekly', usedPercent: 100 })])],
    })
    expect(summary.title).toBe('0%')
  })

  it('does not let a spent agent that is not current pin the menu bar', () => {
    const summary = tray({
      runtimes: [runtime('claude', 'Claude Code'), runtime('cursor', 'Cursor Agent')],
      accountsByRuntime: { claude: signedIn, cursor: signedIn } as never,
      activeRuntime: runtimeId('claude'),
      usage: [
        report('claude', [lane({ id: 'weekly', usedPercent: 42 })]),
        report('cursor', [lane({ id: 'weekly', usedPercent: 100, resetsAt: NOON + 3 * HOUR })]),
      ],
    })
    expect(summary.title).toBe('58%')
  })

  it('leaves the mark alone, named for the app, when there is no current agent', () => {
    const summary = tray({
      runtimes: [runtime('claude', 'Claude Code')],
      accountsByRuntime: { claude: signedIn } as never,
      activeRuntime: null,
      usage: [report('claude', [lane({ id: 'weekly', usedPercent: 42 })])],
    })
    expect(summary.title).toBe('')
    expect(summary.tooltip).toBe('HarnessDesk')
    expect(summary.agents.map((agent) => agent.current)).toEqual([false])
  })

  it('leaves the mark alone while the current agent still needs a sign-in', () => {
    const summary = tray({
      runtimes: [runtime('codex', 'OpenAI Codex')],
      accountsByRuntime: { codex: signedOut } as never,
      activeRuntime: runtimeId('codex'),
      usage: [report('codex', [lane({ id: 'weekly', usedPercent: 42 })])],
    })
    expect(summary.agents[0]).toMatchObject({ needsSignIn: true, current: true })
    expect(summary.title).toBe('')
  })

  it('leaves the mark alone while the current agent has no reading', () => {
    const summary = tray({
      runtimes: [runtime('claude', 'Claude Code')],
      accountsByRuntime: { claude: signedIn } as never,
      activeRuntime: runtimeId('claude'),
    })
    expect(summary.title).toBe('')
  })

  it('says what a row has left and when it comes back, in the strip’s own words', () => {
    const summary = tray({
      runtimes: [runtime('claude', 'Claude Code')],
      accountsByRuntime: { claude: signedIn } as never,
      usage: [report('claude', [lane({ id: 'session', usedPercent: 17, resetsAt: NOON + 3 * HOUR })])],
    })
    expect(summary.agents[0]?.detail).toBe('83% left, resets in 3h')
  })

  it('names the state when there is no figure, rather than an empty row', () => {
    // Codex has answered — signed out, not merely unheard from — so the row
    // says the real thing rather than staying quiet.
    const summary = tray({
      runtimes: [runtime('claude', 'Claude Code'), runtime('codex', 'OpenAI Codex')],
      accountsByRuntime: { claude: signedIn, codex: signedOut } as never,
      usage: [report('claude', [lane({ id: 'weekly', usedPercent: 10 })])],
    })
    expect(summary.agents[1]).toMatchObject({ id: 'codex', detail: 'Sign in needed', needsSignIn: true })
  })

  it('does not call an agent needing sign-in before it has answered who is signed in', () => {
    // Codex is absent from accountsByRuntime altogether: still loading, or a
    // read that failed silently — not the same fact as a confirmed sign-out,
    // and the menu bar must not claim it is.
    const summary = tray({
      runtimes: [runtime('claude', 'Claude Code'), runtime('codex', 'OpenAI Codex')],
      accountsByRuntime: { claude: signedIn } as never,
      usage: [report('claude', [lane({ id: 'weekly', usedPercent: 10 })])],
    })
    expect(summary.agents[1]).toMatchObject({ id: 'codex', needsSignIn: false, detail: 'Not checked yet' })
  })

  it('reads an agent ready once a conversation has completed a turn on it, though its account read has not answered', () => {
    // The same proof Settings, Setup, Sign in and the account menu take: a
    // reply that came back is an answer the missing account read cannot give.
    const summary = tray({
      runtimes: [runtime('codex', 'OpenAI Codex')],
      activeRuntime: runtimeId('codex'),
      provenRuntimes: [runtimeId('codex')],
    })
    expect(summary.agents[0]).toMatchObject({ id: 'codex', needsSignIn: false, detail: 'Ready' })
    expect(summary.tooltip).toBe('OpenAI Codex — Ready')
    // Without the proof, the same agent is still waiting on its account read.
    expect(tray({ runtimes: [runtime('codex', 'OpenAI Codex')] }).agents[0]?.detail).toBe('Not checked yet')
  })

  it('names the account when two agents share a display name, as the strip does', () => {
    // The symlink farm: one Codex account per runtime, so the roster holds two
    // agents of the same name and a row of its own cannot tell.
    const summary = tray({
      runtimes: [runtime('codex', 'OpenAI Codex'), runtime('codex-3205b2', 'OpenAI Codex')],
      accountsByRuntime: { codex: signedIn, 'codex-3205b2': signedIn } as never,
      usage: [
        report('codex', [lane({ id: 'weekly', usedPercent: 42 })], { account: 'olivia@acme.dev' }),
        report('codex-3205b2', [lane({ id: 'weekly', usedPercent: 88 })], {
          account: 'sam@acme.dev',
        }),
      ],
    })
    expect(summary.agents.map((agent) => agent.name)).toEqual([
      'OpenAI Codex · olivia@acme.dev',
      'OpenAI Codex · sam@acme.dev',
    ])
    // The account is the only addition: each row still says what it has left.
    expect(summary.agents.map((agent) => agent.detail)).toEqual(['58% left', '12% left'])
  })

  it('leaves a name alone while it is the agent’s own, which is nearly every setup', () => {
    const summary = tray({
      runtimes: [runtime('claude', 'Claude Code'), runtime('codex', 'OpenAI Codex')],
      accountsByRuntime: { claude: signedIn, codex: signedIn } as never,
      usage: [
        report('claude', [lane({ id: 'weekly', usedPercent: 42 })], { account: 'me@example.com' }),
        report('codex', [lane({ id: 'weekly', usedPercent: 88 })], { account: 'me@example.com' }),
      ],
    })
    expect(summary.agents.map((agent) => agent.name)).toEqual(['Claude Code', 'OpenAI Codex'])
  })

  it('says which account a row shows when one agent holds several', () => {
    const summary = tray({
      runtimes: [runtime('codex', 'OpenAI Codex')],
      accountsByRuntime: { codex: signedIn } as never,
      usage: [
        report('codex', [lane({ id: 'weekly', usedPercent: 42 })], { account: 'olivia@acme.dev' }),
        report('codex', [lane({ id: 'weekly', usedPercent: 88 })], { account: 'sam@acme.dev' }),
      ],
    })
    expect(summary.agents[0]?.name).toBe('OpenAI Codex · olivia@acme.dev')
  })

  it('names the account without its address while addresses are hidden', () => {
    const summary = tray({
      runtimes: [runtime('codex', 'OpenAI Codex')],
      accountsByRuntime: { codex: signedIn } as never,
      usage: [
        report('codex', [lane({ id: 'weekly', usedPercent: 42 })], { account: 'olivia@acme.dev' }),
        report('codex', [lane({ id: 'weekly', usedPercent: 88 })], { account: 'sam@acme.dev' }),
      ],
      hideAddresses: true,
    })
    expect(summary.agents[0]?.name).toBe('OpenAI Codex · olivia')
  })

  it('has nothing to add to a shared name when the reading carries no account', () => {
    const summary = tray({
      runtimes: [runtime('codex', 'OpenAI Codex'), runtime('codex-3205b2', 'OpenAI Codex')],
      accountsByRuntime: { codex: signedIn } as never,
      usage: [report('codex', [lane({ id: 'weekly', usedPercent: 42 })])],
    })
    expect(summary.agents.map((agent) => agent.name)).toEqual(['OpenAI Codex', 'OpenAI Codex'])
  })

  it('hands the shell each agent’s mark, which is what draws it in the menu', () => {
    const summary = tray({
      runtimes: [runtime('claude', 'Claude Code'), runtime('mystery', 'Something Else')],
      accountsByRuntime: {},
    })
    expect(summary.agents.map((agent) => agent.brand)).toEqual(['claudecode', null])
  })

  it('has nothing to say in the menu bar when no runtime reports a figure', () => {
    expect(tray().title).toBe('')
    expect(tray().agents).toEqual([])
  })

  it('hands the shell the figure its bar is drawn from, not only the sentence', () => {
    const summary = tray({
      runtimes: [runtime('claude', 'Claude Code'), runtime('codex', 'OpenAI Codex')],
      accountsByRuntime: { claude: signedIn } as never,
      usage: [report('claude', [lane({ id: 'weekly', usedPercent: 42 })])],
    })
    expect(summary.agents[0]).toMatchObject({ left: 58 })
    // No account is no reading, and no reading is no bar: the shell must not
    // be handed a zero it would draw as an empty plan.
    expect(summary.agents[1]).toMatchObject({ left: null })
  })

  it('uses an account pinned usage window for the menu bar figure', () => {
    const summary = tray({
      runtimes: [runtime('claude', 'Claude Code')],
      accountsByRuntime: {
        claude: { accounts: [{ kind: 'oauth', label: 'me@example.com' }], signInMethods: [] },
      } as never,
      accountPrefs: { 'claude:oauth:me@example.com': { pinLaneId: 'weekly' } },
      usage: [
        report('claude', [
          lane({ id: 'session', label: 'Session', usedPercent: 90, windowMinutes: 300 }),
          lane({ id: 'weekly', label: 'Weekly', usedPercent: 12 }),
        ], { account: 'me@example.com' }),
      ],
    })
    expect(summary.agents[0]?.detail).toBe('88% left')
  })
})

/*
 * A report whose only figures are another sign-in's (#769): Antigravity's quota
 * read through the separately signed-in `agy` CLI, every group spent. Its own
 * lanes are empty, which is what this surface reads; the figures sit under
 * `unverified`, where only the Dashboard card draws them.
 */
const OTHER_SIGN_IN = {
  whose: 'agy CLI sign-in',
  lanes: [
    { id: 'gemini-weekly', label: 'Weekly', scope: 'Gemini Models', usedPercent: 100, windowMinutes: 10_080, resetsAt: null },
    { id: '3p-weekly', label: 'Weekly', scope: 'Claude and GPT models', usedPercent: 100, windowMinutes: 10_080, resetsAt: null },
  ],
  reached: 'gemini-weekly',
  fetchedAt: NOON,
  staleAfterMs: 5 * 60_000,
}

describe("another sign-in's figures", () => {
  it('put no figure on the menu bar or the agent row', () => {
    const summary = tray({
      runtimes: [runtime('antigravity', 'Antigravity')],
      accountsByRuntime: { antigravity: signedIn } as never,
      usage: [report('antigravity', [], { unverified: OTHER_SIGN_IN } as Partial<UsageReport>)],
    })
    expect(summary.title).not.toBe('0%')
    expect(JSON.stringify(summary)).not.toMatch(/Gemini Models|0% left/)
  })
})
