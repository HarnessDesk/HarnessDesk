import { runtimeId, type AccountStatus, type RuntimeId, type RuntimeInfo, type UsageLane, type UsageReport } from '@harnessdesk/protocol'

import type { AppSnapshot } from '../state/store'

/**
 * A sign-in page with every state on it at once.
 *
 * The page's other fixture has three agents, all signed in, which is the one
 * roster the Sign in dialog never needs to help with. This one is the roster
 * a person opens it for: some connected, one at a limit, one that refused a
 * session and said why, one with a key and nothing else, one with a browser
 * flow *and* a key, and a code being typed on another device. Identities are
 * the demo persona and placeholders — this page is photographed.
 */

const agent = (id: string, name: string, tagline: string, over: Record<string, unknown> = {}): RuntimeInfo =>
  ({
    id: runtimeId(id),
    name,
    version: '1.0.0',
    capabilities: { account: true },
    presentation: { name, tagline },
    ...over,
  }) as unknown as RuntimeInfo

/**
 * A whole report, typed, as a host sends one. These reach the same usage cards a host's do, and a partial one built
 * behind a cast (no `credits`, no `error`) read as a kept reading and blanked the page.
 */
const usageReport = (runtime: RuntimeId, account: string, plan: string, lanes: readonly UsageLane[], reached: string | null = null): UsageReport => ({
  runtime,
  account,
  plan,
  lanes,
  credits: null,
  spend: null,
  reached,
  source: { kind: 'runtime', label: 'Preview fixture' },
  fetchedAt: Date.now(),
  staleAfterMs: 600_000,
  error: null,
})

const RUNTIMES: readonly RuntimeInfo[] = [
  agent('codex', 'Codex', 'Coding agent that reads, edits and runs code', {
    presentation: { name: 'Codex', tagline: 'Coding agent that reads, edits and runs code', configLocation: '~/.codex' },
    slot: { agent: runtimeId('codex'), home: '/home/dev/.codex', removable: false, canAdd: true, gateways: true },
  }),
  agent('claude', 'Claude Code', 'Agentic coding in your terminal'),
  agent('cursor', 'Cursor', 'The agent from the Cursor editor'),
  agent('deepseek', 'DeepSeek', 'DeepSeek models in a coding harness'),
  agent('gemini', 'Gemini CLI', 'Open-source agent for the terminal'),
  agent('qwen', 'Qwen Code', 'Coding agent for Qwen models'),
  agent('devin', 'Devin', 'Autonomous software engineer'),
  agent('opencode', 'OpenCode', 'Open-source coding agent'),
]

const oauth = (label: string, planType?: string) => ({ kind: 'oauth', label, email: label, ...(planType ? { planType } : {}) })

const ACCOUNTS: Record<string, AccountStatus> = {
  // `UsageService` keeps exactly one report per runtime, so a runtime never
  // really carries two accounts with reports of their own — the second,
  // key-flavoured Codex account this fixture used to add distorted the
  // Runtimes preview's own grouping on a premise the real host can't
  // produce. The Plan card's "budget on a key account" row is demonstrated
  // on the catalogue board instead, with props rather than a second account
  // wedged into this shared fixture.
  codex: { accounts: [oauth('shane@harnessdesk.app', 'plus')], signInMethods: [] },
  claude: { accounts: [oauth('shane@harnessdesk.app', 'Max 20x')], signInMethods: [] },
  cursor: { accounts: [oauth('dev@example.com')], signInMethods: [] },
  deepseek: {
    accounts: [],
    signInMethods: [{
      id: 'key',
      label: 'API key',
      keyLabel: 'DeepSeek API key',
      flow: 'apiKey',
      helpUrl: 'https://platform.deepseek.com/api_keys',
    }],
  },
  gemini: {
    accounts: [],
    signInMethods: [
      { id: 'google', label: 'Sign in with Google', flow: 'browser' },
      { id: 'key', label: 'Gemini API key', keyLabel: 'Gemini API key', flow: 'apiKey', description: 'From Google AI Studio.' },
    ],
  },
  qwen: {
    accounts: [],
    signInMethods: [
      { id: 'acp:openai', label: 'Use OpenAI API key', flow: 'browser', description: 'Requires setting the `OPENAI_API_KEY` environment variable' },
      { id: 'acp:responses', label: 'Use OpenAI Responses API key', flow: 'browser', description: 'Requires setting the `OPENAI_API_KEY` environment variable' },
    ],
    refusal: 'Authentication required: Use Qwen Code CLI to authenticate first.',
  },
  devin: {
    accounts: [],
    signInMethods: [{ id: 'device', label: 'Sign in on another device', flow: 'deviceCode' }],
  },
  opencode: { accounts: [{ kind: 'agent', label: 'Signed in', anonymous: true }], signInMethods: [] },
} as unknown as Record<string, AccountStatus>

export const SIGN_IN_SCENES = [
  'refused',
  'key only',
  'key elsewhere',
  'store first',
  'store first, copy kept',
  'browser and key',
  'code',
  'paste code',
  'connected',
  'connected, on its own',
  'not checked',
] as const
export type SignInScene = (typeof SIGN_IN_SCENES)[number]

/** Which agent each scene opens on. */
export const SIGN_IN_SELECTED: Record<SignInScene, RuntimeId> = {
  refused: runtimeId('qwen'),
  'key only': runtimeId('deepseek'),
  'key elsewhere': runtimeId('deepseek'),
  'store first': runtimeId('deepseek'),
  'store first, copy kept': runtimeId('deepseek'),
  'browser and key': runtimeId('gemini'),
  code: runtimeId('devin'),
  'paste code': runtimeId('claude'),
  connected: runtimeId('claude'),
  'connected, on its own': runtimeId('codex'),
  'not checked': runtimeId('gemini'),
}

/**
 * Claude signing in again, its command having asked for the code a browser
 * page shows when the page cannot hand the result back by itself — the field
 * the desk puts where the command's input would be.
 */
const PASTE_CODE_ACCOUNTS: Record<string, AccountStatus> = {
  ...ACCOUNTS,
  claude: { accounts: [], signInMethods: [{ id: 'cli-browser', label: 'Sign in in your browser', flow: 'browser' }] },
} as unknown as Record<string, AccountStatus>

/**
 * DeepSeek's key already lives somewhere else, in the three ways the dialog
 * tells apart: a file read after the key this app hands over, the agent's own
 * store read before it with nothing saved here, and the same with a copy
 * saved here that is not the one in use.
 */
const KEY_ELSEWHERE: Partial<Record<SignInScene, Record<string, unknown>>> = {
  'key elsewhere': { planType: 'a .env in its home' },
  'store first': { planType: "DeepSeek's own store (.credentials.yaml in its home)", outranksHandedKey: true },
  'store first, copy kept': {
    planType: "DeepSeek's own store (.credentials.yaml in its home)",
    outranksHandedKey: true,
    storedCopy: true,
  },
}

const accountsFor = (scene: SignInScene): Record<string, AccountStatus> => {
  if (scene === 'paste code') return PASTE_CODE_ACCOUNTS
  // Nobody has asked Gemini yet (#1759): no verdict, its own ways in kept.
  if (scene === 'not checked') {
    return { ...ACCOUNTS, gemini: { ...ACCOUNTS['gemini']!, unchecked: true } } as unknown as Record<string, AccountStatus>
  }
  const elsewhere = KEY_ELSEWHERE[scene]
  if (!elsewhere) return ACCOUNTS
  return {
    ...ACCOUNTS,
    deepseek: {
      ...ACCOUNTS['deepseek']!,
      accounts: [{ kind: 'externalKey', label: 'DeepSeek API key', ...elsewhere }],
    },
  } as unknown as Record<string, AccountStatus>
}

export const signInSeed = (scene: SignInScene): Partial<AppSnapshot> => ({
  runtimes: RUNTIMES,
  activeRuntime: runtimeId('codex'),
  accountsByRuntime: accountsFor(scene),
  healthByRuntime: {},
  credentialProtection: 'macOS Keychain',
  // One lane spent on the first account, so the rail shows the limit tone.
  // `plan` on the codex and claude reports is what Settings › Agents' Plan
  // card reads to pick a matching suggestion (see `harness.tsx`'s
  // `#plans`/`#planSuggestions`) — the codex report's "plus" matches its own
  // account's `planType` above, and the claude report's "Max 20x" has none
  // (this account already set its own $200 in `harness.tsx`'s `#plans`).
  usage: [
    usageReport(runtimeId('codex'), 'shane@harnessdesk.app', 'plus', [{ id: 'weekly', label: 'Weekly', usedPercent: 100, windowMinutes: 10_080, resetsAt: Date.now() + 86_400_000 }], 'weekly'),
    usageReport(runtimeId('claude'), 'shane@harnessdesk.app', 'Max 20x', []),
  ],
  logins: scene === 'code'
    ? {
        [runtimeId('devin')]: {
          method: 'device',
          start: { type: 'deviceCode', loginId: 'l1', url: 'https://example.com/device', code: 'WDJB-MJHT' },
          outcome: { type: 'pending' },
          awaitingCode: false,
          codeRefusals: 0,
        },
      }
    : scene === 'paste code'
      ? {
          [runtimeId('claude')]: {
            method: 'cli-browser',
            start: { type: 'browser', loginId: 'l2', url: 'https://example.com/oauth/authorize', pasteCode: true },
            outcome: { type: 'pending' },
            awaitingCode: true,
            codeRefusals: 0,
          },
        }
      : {},
} as unknown as Partial<AppSnapshot>)

/**
 * The same roster for Settings › Runtimes, with one agent that did not start
 * as well — so the page's "Needs you" group holds every kind of
 * attention at once: signed out, at a limit, and unavailable — and two that
 * have not answered yet. A scene says where DeepSeek's key already lives, for
 * the page that names where a key is read from.
 */
export const runtimesSeed = (scene: SignInScene = 'refused'): Partial<AppSnapshot> => ({
  ...signInSeed(scene),
  // Two that have not answered yet (#1038): a second Codex account, whose
  // row on Codex's own page names its credential home, and a whole agent,
  // which the list puts under a heading of its own.
  runtimes: [
    ...RUNTIMES,
    agent('codex#2', 'Codex', 'Coding agent that reads, edits and runs code', {
      slot: { agent: runtimeId('codex'), home: '/home/dev/.harnessdesk/accounts/codex-a1b2c3', removable: true, canAdd: true, gateways: true },
    }),
    agent('amp', 'Amp', 'Frontier coding agent'),
  ],
  home: '/home/dev',
  healthByRuntime: {
    [runtimeId('opencode')]: {
      state: 'unavailable',
      reason: 'crashed',
      message: 'OpenCode exited before it was ready.',
      remediation: 'Check that `opencode` runs from a terminal.',
    },
  },
} as unknown as Partial<AppSnapshot>)

/**
 * Settings › Runtimes for an agent whose accounts take turns: the first Codex
 * account is at its limit, the second has room, and the rule moved new
 * sessions to it. `?accounts=pool` on the Runtimes preview.
 */
export const accountPoolSeed = (): Partial<AppSnapshot> => {
  const seed = runtimesSeed() as AppSnapshot
  const second = runtimeId('codex#2')
  return {
    ...seed,
    activeRuntime: second,
    accountsByRuntime: { ...seed.accountsByRuntime, [second]: { accounts: [oauth('dev@example.com', 'plus')], signInMethods: [] } },
    usage: [...seed.usage, usageReport(second, 'dev@example.com', 'plus', [{ id: 'weekly', label: 'Weekly', usedPercent: 38, windowMinutes: 10_080, resetsAt: Date.now() + 4 * 86_400_000 }])],
    accountPools: { codex: { order: [runtimeId('codex'), second], whenOut: 'next' } },
  } as unknown as Partial<AppSnapshot>
}
