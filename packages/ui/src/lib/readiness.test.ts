import { describe, expect, it } from 'vitest'

import { runtimeId, type AccountStatus, type RuntimeHealth, type RuntimeId, type RuntimeInfo, type UsageLane, type UsageReport } from '@harnessdesk/protocol'

import { accountsOnRuntime, hasCompletedTurn, isBlocking, readinessOf, readinessOfRuntime, readyInsteadOf, staleReading, statedLimitUntil, worstReadiness, type Readiness } from './readiness'

// Keys of a full record, so a state added later is a compile error here.
const STATES = Object.keys({
  broken: true,
  missing: true,
  signin: true,
  limit: true,
  available: true,
  ready: true,
  unknown: true,
  starting: true,
} satisfies Record<Readiness, true>) as Readiness[]

const account: AccountStatus = {
  accounts: [{ kind: 'chatgpt', label: 'olivia@acme.dev' }],
  signInMethods: [],
}
const noAccount: AccountStatus = { accounts: [], signInMethods: [] }

/**
 * The fixtures are typed rather than cast, so a renamed protocol field breaks
 * the build here instead of arriving as a silently absent property.
 */
const lane = (over: Partial<UsageLane> & Pick<UsageLane, 'id' | 'usedPercent'>): UsageLane => ({
  label: 'Weekly',
  windowMinutes: 10_080,
  resetsAt: null,
  ...over,
})

const report = (reached: string | null, over: Partial<UsageReport> = {}): UsageReport => ({
  runtime: runtimeId('codex'),
  account: null,
  plan: null,
  lanes: [],
  credits: null,
  spend: null,
  reached,
  source: { kind: 'runtime', label: 'from its own API' },
  fetchedAt: 0,
  staleAfterMs: 0,
  error: null,
  ...over,
})

describe('readinessOf', () => {
  it('calls an unregistered agent available', () => {
    expect(readinessOf({ registered: false, health: null, account: null })).toBe('available')
  })

  it('puts a broken host ahead of a missing credential', () => {
    const health = { state: 'unavailable', reason: 'spawnFailed', message: 'would not start' } as const
    expect(readinessOf({ registered: true, health, account: noAccount })).toBe('broken')
  })

  it('calls an agent whose program is not on this machine missing, not broken', () => {
    const health = { state: 'unavailable', reason: 'notInstalled', message: 'no binary' } as const
    expect(readinessOf({ registered: true, health, account: noAccount })).toBe('missing')
    expect(isBlocking('missing')).toBe(true)
    for (const reason of ['unreadable', 'versionTooOld', 'spawnFailed', 'crashed', 'unknown'] as const) {
      expect(readinessOf({ registered: true, health: { state: 'unavailable', reason, message: 'there, and not running' }, account })).toBe('broken')
    }
  })

  it('asks for a sign-in when no identity is present', () => {
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: noAccount })).toBe('signin')
  })

  it('says it has not answered yet rather than guessing a sign-in is needed', () => {
    // No account object at all — still loading, or a read that failed and
    // left nothing behind — is not the same fact as one that came back with
    // an empty list. Before this both read `signin`.
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: null })).toBe('unknown')
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: undefined })).toBe('unknown')
  })

  it('is ready with nobody signed in when the agent says it needs no sign-in', () => {
    const notRequired = { accounts: [], signInMethods: [], signInNotRequired: true }
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: notRequired })).toBe('ready')
  })

  it('does not ask for a sign-in from an agent nobody has asked yet', () => {
    // #1759: an empty list the agent has not been asked for is not "signed
    // out". Only its first session asks, so it is ready to be given one —
    // as it read before it had an account surface at all.
    const unchecked = { accounts: [], signInMethods: [], unchecked: true }
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: unchecked })).toBe('ready')
    // Not asked about its sign-in is not a pass on its plan window.
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: unchecked, usage: [report('weekly')] })).toBe('limit')
  })

  it('reads a spent window from the agent, not from a failure', () => {
    expect(
      readinessOf({
        registered: true,
        health: { state: 'ready' },
        account,
        usage: [report('weekly')],
      }),
    ).toBe('limit')
  })

  it('will not call an account limited because one of its models is', () => {
    // Claude Code with the Fable week gone: `reached` names a scoped window,
    // and every other model still answers. Only `isBlocked` may say limit.
    const fable = report('weekly:fable', {
      lanes: [
        lane({ id: 'weekly', usedPercent: 63 }),
        lane({ id: 'weekly:fable', usedPercent: 100, scope: 'Fable' }),
      ],
    })
    expect(
      readinessOf({ registered: true, health: { state: 'ready' }, account, usage: [fable] }),
    ).toBe('ready')
  })

  it('reads a spent account-wide window the source never named', () => {
    const out = report(null, { lanes: [lane({ id: 'weekly', usedPercent: 100 })] })
    expect(
      readinessOf({ registered: true, health: { state: 'ready' }, account, usage: [out] }),
    ).toBe('limit')
  })

  it('asks the account that would run the turn, not whichever one is worst', () => {
    // Accounts are disjunctive: signed in to two, either one will do it.
    const out = report('weekly', { account: 'work', lanes: [lane({ id: 'weekly', usedPercent: 100 })] })
    const spare = report(null, { account: 'personal', lanes: [lane({ id: 'weekly', usedPercent: 12 })] })
    expect(
      readinessOf({ registered: true, health: { state: 'ready' }, account, usage: [out, spare] }),
    ).toBe('ready')
    expect(
      readinessOf({ registered: true, health: { state: 'ready' }, account, usage: [out] }),
    ).toBe('limit')
  })

  it('is ready when nothing is in the way', () => {
    expect(
      readinessOf({ registered: true, health: { state: 'ready' }, account, usage: [report(null)] }),
    ).toBe('ready')
  })

  it('names a starting host before its account answer', () => {
    expect(readinessOf({ registered: true, health: { state: 'starting' }, account })).toBe('starting')
    expect(readinessOf({ registered: true, health: { state: 'starting' }, account: null })).toBe('starting')
  })
})

describe('worstReadiness', () => {
  it('ranks by what stops a session first', () => {
    expect(worstReadiness(['ready', 'limit', 'signin'])).toBe('signin')
    expect(worstReadiness(['ready', 'limit'])).toBe('limit')
    expect(worstReadiness(['ready', 'ready'])).toBe('ready')
    expect(worstReadiness([])).toBe('ready')
  })

  it('lets a broken agent outrank everything', () => {
    expect(worstReadiness(['signin', 'broken', 'limit'])).toBe('broken')
  })

  it('never lets not-having-answered hide an answer that did arrive', () => {
    expect(worstReadiness(['unknown', 'ready'])).toBe('ready')
    expect(worstReadiness(['unknown', 'signin'])).toBe('signin')
  })

  it('does not turn a lone "not answered" into "ready"', () => {
    // Seeding from 'ready' let 'unknown' (which ranks below it) never win,
    // so a single unanswered account read as a fact it never asserted.
    expect(worstReadiness(['unknown'])).toBe('unknown')
    expect(worstReadiness(['unknown', 'unknown'])).toBe('unknown')
  })
})

describe('isBlocking', () => {
  it('leaves a registry entry quiet', () => {
    expect(isBlocking('available')).toBe(false)
    expect(isBlocking('ready')).toBe(false)
    expect(isBlocking('signin')).toBe(true)
  })

  it('leaves an agent that has not answered yet quiet too', () => {
    expect(isBlocking('unknown')).toBe(false)
  })

  it('answers for every state', () => {
    const answers = Object.fromEntries(STATES.map((state) => [state, isBlocking(state)]))
    expect(answers).toEqual({ broken: true, missing: true, signin: true, limit: true, available: false, ready: false, unknown: false, starting: false })
  })

  // The nav dot asks `isBlocking(worstReadiness(...))` and the Runtimes page
  // groups each agent by `isBlocking` — they agree only while every blocking
  // state outranks every quiet one.
  it('ranks every blocking state above every quiet one', () => {
    for (const loud of STATES.filter(isBlocking)) {
      for (const quiet of STATES.filter((state) => !isBlocking(state))) {
        expect(worstReadiness([quiet, loud])).toBe(loud)
        expect(worstReadiness([loud, quiet])).toBe(loud)
      }
    }
  })
})

describe('an agent that keeps its own credential', () => {
  it('is never asked to sign in here: an empty account list is not ours to know', () => {
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: noAccount, accounts: false })).toBe('ready')
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: null, accounts: false })).toBe('ready')
  })

  it('is still broken when its host is down', () => {
    expect(
      readinessOf({
        registered: true,
        health: { state: 'unavailable', reason: 'crashed', message: 'Exited.' },
        account: noAccount,
        accounts: false,
      }),
    ).toBe('broken')
  })

  it('reads as before when the flag is absent or true', () => {
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: noAccount })).toBe('signin')
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: noAccount, accounts: true })).toBe('signin')
  })
})

describe('an agent that has completed a turn', () => {
  it('is ready before its account has answered, which is what "Not checked yet" cannot say of it', () => {
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: null })).toBe('unknown')
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: null, completedTurn: true })).toBe('ready')
  })

  it('still says what the agent reports now: dead, signed out or out of credit', () => {
    const dead = { state: 'unavailable', reason: 'notInstalled', message: 'no binary' } as const
    expect(readinessOf({ registered: true, health: dead, account: null, completedTurn: true })).toBe('missing')
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: noAccount, completedTurn: true })).toBe('signin')
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account, completedTurn: true, usage: [report('weekly', { lanes: [lane({ id: 'weekly', usedPercent: 100 })] })] })).toBe('limit')
  })

  it('is not taken back to unknown by an old plan reading', () => {
    expect(staleReading('ready', true, false)).toBe('unknown')
    expect(staleReading('limit', true, false)).toBe('unknown')
    expect(staleReading('limit', true, true)).toBe('unknown')
    expect(staleReading('ready', true, true)).toBe('ready')
    expect(staleReading('ready', false, false)).toBe('ready')
    expect(staleReading('signin', true, false)).toBe('signin')
  })

  it('is read from a finished turn only', () => {
    const turn = (id: string, status: string) => ({ id, items: [], status })
    const held = (turns: unknown[], runtime = 'claude') => new Map([['k', { runtime, turns }]]) as never
    expect(hasCompletedTurn(held([turn('t1', 'completed')]), runtimeId('claude'), 1)).toBe(true)
    expect(hasCompletedTurn(held([turn('t1', 'failed'), turn('t2', 'interrupted')]), runtimeId('claude'), 1)).toBe(false)
    expect(hasCompletedTurn(held([turn('notice:1', 'completed')]), runtimeId('claude'), 1)).toBe(false)
    expect(hasCompletedTurn(held([turn('t1', 'completed')], 'codex'), runtimeId('claude'), 1)).toBe(false)
    expect(hasCompletedTurn(undefined, runtimeId('claude'), 1)).toBe(false)
  })

  it('proves only a runtime with one account, since no turn records which account answered', () => {
    const turn = { id: 't1', items: [], status: 'completed' }
    const held = new Map([['k', { runtime: 'claude', turns: [turn] }]]) as never
    expect(hasCompletedTurn(held, runtimeId('claude'), 0)).toBe(true)
    expect(hasCompletedTurn(held, runtimeId('claude'), 1)).toBe(true)
    expect(hasCompletedTurn(held, runtimeId('claude'), 2)).toBe(false)
    expect(hasCompletedTurn(held, runtimeId('claude'), 3)).toBe(false)
  })

  it('counts an identity a runtime only reports as an account of it', () => {
    const rep = (runtime: string, account: string | null) => ({ runtime: runtimeId(runtime), account }) as never
    const one = { accounts: [{ kind: 'oauth', label: 'a@example.com' }] } as never
    expect(accountsOnRuntime(one, [rep('claude', 'a@example.com')], runtimeId('claude'))).toBe(1)
    expect(accountsOnRuntime(one, [rep('claude', 'a@example.com'), rep('claude', 'b@example.com')], runtimeId('claude'))).toBe(2)
    expect(accountsOnRuntime(undefined, [rep('claude', 'a@example.com'), rep('codex', 'b@example.com')], runtimeId('claude'))).toBe(1)
    expect(accountsOnRuntime(undefined, [], runtimeId('claude'))).toBe(0)
  })
})


describe('readyInsteadOf (#2333)', () => {
  const now = Date.now()
  const runtime = (id: string) => ({ id: id as RuntimeId, capabilities: { account: false } as RuntimeInfo['capabilities'] })
  const out = (id: string) => ({ runtime: id, account: null, reached: 'session',
    fetchedAt: now, staleAfterMs: 60_000,
    lanes: [{ id: 'session', label: 'Session', usedPercent: 100, windowMinutes: 300, resetsAt: null }] }) as unknown as UsageReport
  const view = (usage: readonly UsageReport[], healthByRuntime: Record<string, RuntimeHealth> = {}) =>
    ({ healthByRuntime, accountsByRuntime: {}, usage })
  const roster = [runtime('alpha'), runtime('beta'), runtime('gamma')]

  it('steps off a runtime that cannot run onto the first that reads ready', () => {
    expect(readyInsteadOf('alpha' as RuntimeId, roster, view([out('alpha')]))).toBe('beta')
    expect(readyInsteadOf('alpha' as RuntimeId, roster, view([out('alpha'), out('beta')]))).toBe('gamma')
  })

  it('keeps a runtime that can run, and one nothing ready can replace', () => {
    expect(readyInsteadOf('alpha' as RuntimeId, roster, view([]))).toBeNull()
    expect(readyInsteadOf('alpha' as RuntimeId, roster, view([out('alpha'), out('beta'), out('gamma')]))).toBeNull()
  })

  it('never takes a runtime that is still starting', () => {
    const starting = { state: 'starting' } as RuntimeHealth
    expect(readyInsteadOf('alpha' as RuntimeId, roster.slice(0, 2), view([out('alpha')], { beta: starting }))).toBeNull()
  })

  it('does not leave a runtime because of an expired usage limit', () => {
    const stale = { ...out('alpha'), fetchedAt: now - 60_000 }
    expect(readyInsteadOf('alpha' as RuntimeId, roster, view([stale]), now)).toBeNull()
  })

  it('does not choose an alternative using an expired healthy reading', () => {
    const stale = { ...out('beta'), reached: null, fetchedAt: now - 60_000,
      lanes: [{ ...out('beta').lanes[0]!, usedPercent: 10 }] }
    expect(readyInsteadOf('alpha' as RuntimeId, roster, view([out('alpha'), stale]), now)).toBe('gamma')
  })
})

describe('a limit a failed turn stated (#2317)', () => {
  const NOW = Date.parse('2026-11-21T14:00:00Z')
  const RESET = Date.parse('2026-11-21T16:19:00Z')
  const failed = (id: string, at: number, error: Record<string, unknown>) => ({ id, items: [], status: 'failed', startedAt: at, completedAt: at, error })
  const done = (id: string, at: number) => ({ id, items: [], status: 'completed', startedAt: at, completedAt: at })
  const held = (...sessions: { runtime: string; turns: unknown[] }[]) => new Map(sessions.map((one, index) => [`k${index}`, one])) as never
  const spent = failed('t2', NOW - 60_000, { message: 'OpenCode reached its usage limit.', code: 'credits', resetsAt: RESET })
  const opencode = runtimeId('opencode')

  it('holds until the stated reset, on a runtime with no usage reading', () => {
    expect(statedLimitUntil(held({ runtime: 'opencode', turns: [done('t1', NOW - 120_000), spent] }), opencode, [], NOW)).toBe(RESET)
    expect(statedLimitUntil(held({ runtime: 'opencode', turns: [{ ...spent, error: { ...spent.error, code: 'rateLimit' } }] }), opencode, [], NOW)).toBe(RESET)
  })

  it('clears at the reset, and says nothing without a stated time', () => {
    expect(statedLimitUntil(held({ runtime: 'opencode', turns: [spent] }), opencode, [], RESET)).toBeNull()
    expect(statedLimitUntil(held({ runtime: 'opencode', turns: [failed('t2', NOW - 60_000, { message: 'x', code: 'credits' })] }), opencode, [], NOW)).toBeNull()
    expect(statedLimitUntil(held({ runtime: 'opencode', turns: [failed('t2', NOW - 60_000, { message: 'x', code: 'network', resetsAt: RESET })] }), opencode, [], NOW)).toBeNull()
  })

  it('is said only of a runtime with one account: a turn records none, so it cannot say which was spent (#2546)', () => {
    const sessions = held({ runtime: 'opencode', turns: [spent] })
    expect(statedLimitUntil(sessions, opencode, [], NOW, 1)).toBe(RESET)
    expect(statedLimitUntil(sessions, opencode, [], NOW, 2)).toBeNull()
    const two = { accounts: [{ kind: 'cli', label: 'Jane Doe' }, { kind: 'cli', label: 'dev@example.com' }] }
    expect(statedLimitUntil(sessions, opencode, [], NOW, accountsOnRuntime(two, [], opencode))).toBeNull()
  })

  it('is over once a later turn on the runtime finished, in any conversation', () => {
    expect(statedLimitUntil(held({ runtime: 'opencode', turns: [spent, done('t3', NOW - 30_000)] }), opencode, [], NOW)).toBeNull()
    expect(statedLimitUntil(held({ runtime: 'opencode', turns: [spent] }, { runtime: 'opencode', turns: [done('t9', NOW - 30_000)] }), opencode, [], NOW)).toBeNull()
    expect(statedLimitUntil(held({ runtime: 'opencode', turns: [spent] }, { runtime: 'codex', turns: [done('t9', NOW - 30_000)] }), opencode, [], NOW)).toBe(RESET)
  })

  it('keeps the stated limit when a failed refresh has no actual reading', () => {
    const sessions = held({ runtime: 'opencode', turns: [spent] })
    for (const lanes of [[], [lane({ id: 'unknown', usedPercent: 0, usageKnown: false })], [lane({ id: 'placeholder', usedPercent: 0, placeholder: true })]]) {
      const usage = [report(null, { runtime: opencode, error: { message: 'Meter unavailable' }, lanes })]
      const until = statedLimitUntil(sessions, opencode, usage, NOW)
      expect(until).toBe(RESET)
      expect(readinessOf({ registered: true, health: { state: 'ready' }, account: null, accounts: false, usage, statedLimitUntil: until })).toBe('limit')
      expect(statedLimitUntil(sessions, opencode, usage, RESET)).toBeNull()
    }
  })

  it('still gives actual readings precedence, including kept figures and prepaid balances', () => {
    const sessions = held({ runtime: 'opencode', turns: [spent] })
    const kept = report(null, { runtime: opencode, error: { message: 'Refresh failed' }, lanes: [lane({ id: 'weekly', usedPercent: 40 })] })
    const balance = report(null, { runtime: opencode, credits: { remaining: 10 } as UsageReport['credits'] })
    for (const reading of [kept, balance]) expect(statedLimitUntil(sessions, opencode, [reading], NOW)).toBeNull()
  })

  it('leaves a runtime that reports its usage to that reading', () => {
    const metered = [report(null, { runtime: opencode, lanes: [lane({ id: 'weekly', usedPercent: 40 })] })]
    expect(statedLimitUntil(held({ runtime: 'opencode', turns: [spent] }), opencode, metered, NOW)).toBeNull()
  })

  it('reads as a limit reached, below what the agent says of itself now', () => {
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: null, accounts: false, statedLimitUntil: RESET })).toBe('limit')
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: null, accounts: false, statedLimitUntil: null })).toBe('ready')
    expect(readinessOf({ registered: true, health: { state: 'ready' }, account: noAccount, statedLimitUntil: RESET })).toBe('signin')
  })
})

/* The age of a plan reading says nothing about whether the agent works. An
   agent that is up and has just named its one signed-in account was "Not checked
   yet" for good, when its usage figures were read from a file of any age. */
describe('an agent that has just named its signed-in account', () => {
  const now = 1_000_000_000
  const alpha = runtimeId('alpha')
  const info = { id: alpha, capabilities: { account: true } } as unknown as RuntimeInfo
  const old = (over: Partial<UsageReport> = {}) =>
    report(null, { runtime: alpha, account: 'olivia@acme.dev', lanes: [lane({ id: 'weekly', usedPercent: 10 })], fetchedAt: now - 600_000, staleAfterMs: 120_000, ...over })
  const read = (over: { health?: RuntimeHealth; account?: AccountStatus; usage?: UsageReport[]; sessions?: never } = {}) =>
    readinessOfRuntime(info, {
      healthByRuntime: { alpha: over.health ?? { state: 'ready' } },
      accountsByRuntime: { [alpha]: over.account ?? account },
      usage: over.usage ?? [old()],
      ...(over.sessions ? { sessions: over.sessions } : {}),
    }, now)

  it('is ready, however old its usage reading is', () => {
    expect(read()).toBe('ready')
  })

  it('never draws a limit from that old reading as current', () => {
    expect(read({ usage: [old({ lanes: [lane({ id: 'weekly', usedPercent: 100 })] })] })).toBe('unknown')
  })

  it('does not speak over a signed-out answer, or an agent that did not start', () => {
    expect(read({ account: noAccount })).toBe('signin')
    expect(read({ health: { state: 'unavailable', reason: 'notInstalled', message: 'no binary' } })).toBe('missing')
  })

  it('is no proof when the answer is not this one: last known, or from an agent that is not up', () => {
    expect(read({ account: { ...account, lastKnown: true } })).toBe('unknown')
    expect(read({ health: { state: 'idle' } })).toBe('unknown')
  })

  it('stands for one account only (#2490)', () => {
    expect(read({ usage: [old(), old({ account: 'dev@example.com' })] })).toBe('unknown')
    expect(read({ account: { ...account, accounts: [...account.accounts, { kind: 'apiKey', label: 'API key' }] } })).toBe('unknown')
  })

  it('does not stand once the service has refused the sign-in the usage was read with', () => {
    expect(read({ usage: [old({ error: { message: 'The key was refused.', needsSignIn: true } })] })).toBe('unknown')
  })

  const failed = (code: string, over: Record<string, unknown> = {}) =>
    new Map([['k', { runtime: alpha, turns: [{ id: 't1', items: [], status: 'failed', completedAt: now - 1, error: { message: 'refused', code, ...over } }] }]]) as never

  it.each([
    ['for its sign-in', 'auth', {}],
    ['for its credit, with no reset said', 'credits', {}],
    ['for a rate limit, with no reset said', 'rateLimit', {}],
    ['for a limit that still holds', 'rateLimit', { resetsAt: now + 60_000 }],
  ])('does not stand after the latest turn was refused %s', (_, code, over) => {
    expect(read({ sessions: failed(code, over) })).toBe('unknown')
  })

  it.each(['credits', 'rateLimit'])('stands again once the reset a %s refusal stated has passed', (code) => {
    expect(read({ sessions: failed(code, { resetsAt: now - 1 }) })).toBe('ready')
  })

  it('still stands after a turn that failed for a reason that says nothing about the account', () => {
    expect(read({ sessions: failed('network') })).toBe('ready')
  })
})
