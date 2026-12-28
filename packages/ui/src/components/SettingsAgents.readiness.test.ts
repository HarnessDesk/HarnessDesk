import { describe, expect, it } from 'vitest'

import { runtimeId, type AccountStatus, type RuntimeInfo } from '@harnessdesk/protocol'

import { agentReadiness } from './SettingsAgents'

/**
 * The agent list's aggregate readiness, over an agent's own runtimes (#986).
 *
 * `agentReadiness` used to fall to `signin` the moment no sibling had
 * answered with an account, whether or not any of them had actually said so
 * — an unanswered `runtime/account` and a confirmed sign-out read the same.
 */

const runtime = (id: string, name: string, over: Partial<RuntimeInfo> = {}): RuntimeInfo =>
  ({ id: runtimeId(id), name, capabilities: { account: true }, presentation: { name }, ...over }) as unknown as RuntimeInfo

const signedOut: AccountStatus = {
  accounts: [],
  signInMethods: [{ id: 'browser', label: 'Sign in', flow: 'browser' }],
} as unknown as AccountStatus

const view = (accountsByRuntime: Record<string, AccountStatus>) => ({
  accountsByRuntime: accountsByRuntime as never,
  accountPrefs: {},
  healthByRuntime: {},
  usage: [],
})

describe('agentReadiness', () => {
  it('is not signin before any sibling has answered who is signed in', () => {
    const solo = runtime('solo', 'Solo Agent')
    expect(agentReadiness([solo], view({}))).toBe('unknown')
  })

  it('is signin once every sibling has answered and confirmed nobody is', () => {
    const solo = runtime('solo', 'Solo Agent')
    expect(agentReadiness([solo], view({ solo: signedOut }))).toBe('signin')
  })

  it('is ready when the agent says its provider needs no sign-in', () => {
    const solo = runtime('solo', 'Solo Agent')
    const notRequired = { accounts: [], signInMethods: [], signInNotRequired: true } as AccountStatus
    expect(agentReadiness([solo], view({ solo: notRequired }))).toBe('ready')
  })

  it('stays unknown while any sibling has not answered, even if another has', () => {
    const first = runtime('first', 'Agent')
    const second = runtime('second', 'Agent')
    expect(agentReadiness([first, second], view({ first: signedOut }))).toBe('unknown')
  })

  it('reads ready for an agent that never does accounts through the desk', () => {
    const cline = runtime('cline', 'Cline', { capabilities: { account: false } } as Partial<RuntimeInfo>)
    expect(agentReadiness([cline], view({}))).toBe('ready')
  })
})

describe('a limit a failed turn stated (#2317)', () => {
  it('reads Limit reached for an agent with no usage reading until the stated reset, then clears', () => {
    const reset = Date.now() + 2 * 60 * 60_000
    const opencode = runtime('opencode', 'OpenCode', { capabilities: { account: false } } as Partial<RuntimeInfo>)
    const turns = [{ id: 't1', items: [], status: 'failed', startedAt: Date.now() - 60_000, error: { message: 'OpenCode reached its usage limit.', code: 'credits', resetsAt: reset } }]
    const sessions = new Map([['k', { runtime: 'opencode', turns }]]) as never
    expect(agentReadiness([opencode], { ...view({}), sessions })).toBe('limit')
    const past = new Map([['k', { runtime: 'opencode', turns: [{ ...turns[0], error: { ...turns[0]!.error, resetsAt: Date.now() - 1 } }] }]]) as never
    expect(agentReadiness([opencode], { ...view({}), sessions: past })).toBe('ready')
  })
})
