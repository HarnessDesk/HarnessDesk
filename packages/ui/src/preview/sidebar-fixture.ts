import {
  NO_PERMISSIONS,
  pluginInstanceId,
  runtimeId,
  type Account,
  type AccountStatus,
  type PluginInstance,
  type AgentItem,
  type RuntimeId,
  type Session,
  type SessionId,
  type SessionSummary,
  type UsageReport,
} from '@harnessdesk/protocol'

/**
 * A sidebar with enough in it to judge its right edge.
 *
 * The column's trailing marks — counts, glyphs, the hover buttons — only
 * misalign when there is something in every slot at once: a badge on two nav
 * rows, a pinned project with a count, worktree sessions whose titles are
 * both short and long, and a fold of other projects. An empty store shows
 * none of it, which is why this fixture exists rather than a screenshot.
 */

const CODEX = runtimeId('codex')
const CURSOR = runtimeId('cursor')
const CLAUDE = runtimeId('claude')

/**
 * The folder the preview has open.
 *
 * Exported because it is one fact, not two: the sidebar groups by it, the
 * board is keyed on it, and the team room is opened at it. When those drifted
 * apart the board strip silently stopped rendering — nothing threw, the line
 * was simply never there.
 */
export const PREVIEW_ROOT = '/work/HarnessDesk'

const HOME = PREVIEW_ROOT

const account = (label: string): Account => ({ kind: 'oauth', label, email: label })

export const previewAccounts: Record<string, AccountStatus> = {
  [CODEX]: { signedIn: true, accounts: [account('shane@harnessdesk.app')] },
  // Keep the longest realistic account visible in the seat menu as a width
  // specimen; its usage row is the matching request-based fixture below.
  [CURSOR]: { signedIn: true, accounts: [account('reviewer@example.com'), account('legacy-account-with-a-long-label@example.com')] },
  [CLAUDE]: { signedIn: true, accounts: [account('shane@harnessdesk.app')] },
} as unknown as Record<string, AccountStatus>

/**
 * One rolling allowance.
 *
 * `elapsed` is what makes this fixture worth having: the burn-down draws the
 * *shape* of a window, so a lane has to say how far into its window it is as
 * well as how much of it is gone. A lane 60% through its week with 20% left
 * is the card that is about to bite; one 60% through with 80% left is the one
 * that is fine. Both read "20% used" and "80% used" without it.
 */
const lane = (
  id: string,
  label: string,
  usedPercent: number,
  windowMinutes: number,
  elapsed: number,
  over: Record<string, unknown> = {},
) => ({
  id,
  label,
  usedPercent,
  windowMinutes,
  resetsAt: Date.now() + windowMinutes * 60_000 * (1 - elapsed),
  ...over,
})

/**
 * Four accounts, chosen so every state the Dashboard draws is on the page at
 * once: one being outrun, one conserving, one with a model-scoped lane spent
 * behind a healthy account, one with a balance and no window at all.
 */
export const previewUsage: UsageReport[] = [
  {
    runtime: CLAUDE,
    account: 'shane@harnessdesk.app',
    plan: 'Max 20x',
    lanes: [
      lane('session', 'Session', 71, 300, 0.42),
      lane('weekly', 'Weekly', 88, 10_080, 0.55),
      lane('weekly:fable', 'Weekly', 100, 10_080, 0.55, { scope: 'Fable' }),
      lane('review', 'Code review', 0, 10_080, 0.55, { usageKnown: false }),
    ],
    credits: null,
    spend: null,
    reached: null,
    source: { kind: 'file', label: 'from its own cache' },
    fetchedAt: Date.now() - 4 * 60_000,
    staleAfterMs: 600_000,
    error: null,
    // A fee, for the Overview strip's Paid cell (`OverviewStrip.tsx`) — one
    // of two accounts here with a price set, so the strip's own "fee not set
    // for N" caption has something real to count against.
    billing: { kinds: ['windows'], fee: { amount: 200, currency: 'USD', period: 'month', source: 'user' } },
  },
  {
    runtime: CODEX,
    account: 'shane@harnessdesk.app',
    plan: 'Team',
    lanes: [
      lane('session', '5-hour', 22, 300, 0.61),
      lane('weekly', 'Weekly', 34, 10_080, 0.48),
    ],
    credits: null,
    spend: null,
    reached: null,
    source: { kind: 'runtime', label: 'from its own API' },
    fetchedAt: Date.now() - 40_000,
    staleAfterMs: 600_000,
    error: null,
    billing: { kinds: ['windows'], fee: { amount: 20, currency: 'USD', period: 'month', source: 'vendor' } },
  },
  {
    /*
     * A second account on the same agent, because one agent holding two is a
     * supported shape and every surface has to say *which* — the rail keys its
     * rows by `runtime:account`, and the burn-down band used to draw whichever
     * of them sorted first with its account named nowhere.
     */
    runtime: CLAUDE,
    account: 'jane@example.com',
    plan: 'Pro',
    lanes: [lane('session', 'Session', 12, 300, 0.31), lane('weekly', 'Weekly', 44, 10_080, 0.55)],
    credits: null,
    spend: null,
    reached: null,
    source: { kind: 'file', label: 'from its own cache' },
    fetchedAt: Date.now() - 2 * 60_000,
    staleAfterMs: 600_000,
    error: null,
  },
  {
    runtime: CURSOR,
    account: 'reviewer@example.com',
    plan: 'Pro',
    // Near its plan limit so the real sidebar's Dashboard attention badge is
    // present beside the destination, not only on the Dashboard screen.
    lanes: [lane('plan', 'Plan', 84, 30 * 1_440, 0.72)],
    credits: { remaining: 10.66, used: 39.34, unit: 'USD' },
    spend: null,
    reached: null,
    source: { kind: 'api', label: 'from its own API' },
    fetchedAt: Date.now() - 90_000,
    staleAfterMs: 600_000,
    error: null,
    billing: { kinds: ['allowance', 'metered'] },
  },
  {
    // A second Cursor account, on the older request-based tier: `usage-summary`
    // has no percent to give it at all, so its figure is the legacy requests
    // lane instead — see `packages/server/src/usage/cursor.ts`.
    runtime: CURSOR,
    account: 'legacy-account-with-a-long-label@example.com',
    plan: 'Pro',
    lanes: [
      lane('requests', 'Requests', (313 / 500) * 100, 30 * 1_440, 0.4, {
        unit: 'requests',
        used: 313,
        limit: 500,
        layer: 'plan',
      }),
      lane('overage', 'On-demand usage', 25, 30 * 1_440, 0.4, {
        unit: 'usd',
        used: 5,
        limit: 20,
        layer: 'overage',
      }),
    ],
    credits: null,
    spend: null,
    reached: null,
    source: { kind: 'api', label: 'from its own API' },
    fetchedAt: Date.now() - 90_000,
    staleAfterMs: 600_000,
    error: null,
    // On-demand spend enabled and already in use: the Plans table's own
    // "On overage" status, distinct from a plain "Ready".
    billing: { kinds: ['allowance', 'metered'], overage: { enabled: true, spent: 5, currency: 'USD' } },
  },
  /*
   * Three more accounts, one per shape the Plans table's own filter chips
   * name and the five above do not already cover — Windows (Claude, Codex)
   * and Allowance (Cursor) are already real reports; Balance, Key and Free
   * need one of their own. Each rides an existing, already-tracked runtime
   * rather than inventing a fourth `RuntimeInfo` this fixture's `runtimes`
   * array does not register — a report for an unregistered runtime draws
   * with no mark and no name, which is a bug in a fixture, not a shape.
   */
  {
    // Balance: a prepaid account with a real draw rate, so the table's own
    // runway bar (balance ÷ a recent daily draw, against 30 days) has
    // something to plot rather than reading as "no history yet".
    runtime: CODEX,
    account: 'balance@example.com',
    plan: null,
    lanes: [],
    credits: { remaining: 8.8, unit: 'USD' },
    spend: {
      currency: 'USD',
      todayCost: null,
      windowCost: null,
      windowDays: 7,
      todayTokens: null,
      windowTokens: null,
      provenance: 'vendorMetered',
      coverage: null,
      daily: [
        { day: Date.now() - 3 * 86_400_000, cost: 1.1, tokens: null },
        { day: Date.now() - 2 * 86_400_000, cost: 0.9, tokens: null },
        { day: Date.now() - 1 * 86_400_000, cost: 1.2, tokens: null },
      ],
    },
    reached: null,
    source: { kind: 'api', label: 'from its own balance API' },
    fetchedAt: Date.now() - 5 * 60_000,
    staleAfterMs: 600_000,
    error: null,
    billing: { kinds: ['balance'] },
  },
  {
    // Key: a metered account with a person's own budget set — the bar reads
    // what is left of that budget, never a vendor limit.
    runtime: CLAUDE,
    account: 'key@example.com',
    plan: null,
    lanes: [],
    credits: null,
    spend: {
      currency: 'USD',
      todayCost: 1.4,
      windowCost: 22.4,
      windowDays: 30,
      todayTokens: 180_000,
      windowTokens: 2_400_000,
      provenance: 'listPrice',
      coverage: null,
    },
    reached: null,
    source: { kind: 'ledger', label: 'from its own token ledger' },
    fetchedAt: Date.now() - 8 * 60_000,
    staleAfterMs: 600_000,
    error: null,
    billing: {
      kinds: ['metered'],
      budget: { amount: 50, currency: 'USD', period: 'month' },
    },
  },
  {
    // Free: local, no window and no balance to run out of — tokens and turns
    // are the whole story, and the table draws no bar at all for it.
    runtime: CURSOR,
    account: 'free-tier@example.com',
    plan: 'Hobby',
    lanes: [],
    credits: null,
    spend: {
      currency: 'USD',
      todayCost: null,
      windowCost: null,
      windowDays: 30,
      todayTokens: null,
      windowTokens: 1_140_000,
      provenance: 'listPrice',
      coverage: null,
    },
    reached: null,
    source: { kind: 'ledger', label: 'from its own token ledger' },
    fetchedAt: Date.now() - 12 * 60_000,
    staleAfterMs: 600_000,
    error: null,
    turns: { count: 64, unitsPerTurn: null, since: Date.now() - 14 * 86_400_000 },
    billing: { kinds: ['free'] },
  },
  {
    // Not reporting: signed in, answered, and has nothing at all to say —
    // the Plans table's own "Not reporting" row, distinct from an agent that
    // has never answered `runtime/account` (`silentAgentsOf`, which this
    // fixture's three registered runtimes are all past).
    runtime: CODEX,
    account: 'unused@example.com',
    plan: null,
    lanes: [],
    credits: null,
    spend: null,
    reached: null,
    source: { kind: 'runtime', label: 'from its own API' },
    fetchedAt: Date.now() - 20 * 60_000,
    staleAfterMs: 600_000,
    error: null,
  },
  {
    // Balance, spent: a negative remaining reads Out, with "top up to
    // continue" rather than a reset — a balance does not come back on its
    // own the way a window does.
    runtime: CLAUDE,
    account: 'spent-balance@example.com',
    plan: null,
    lanes: [],
    credits: { remaining: -2.15, unit: 'USD' },
    spend: null,
    reached: null,
    source: { kind: 'api', label: 'from its own balance API' },
    fetchedAt: Date.now() - 6 * 60_000,
    staleAfterMs: 600_000,
    error: null,
    billing: { kinds: ['balance'] },
  },
  {
    // Key, no budget set: "No limit" rather than a bar with nothing to
    // measure against — the vendor sets no cap on a metered key at all.
    runtime: CURSOR,
    account: 'key-no-budget@example.com',
    plan: null,
    lanes: [],
    credits: null,
    spend: {
      currency: 'USD',
      todayCost: 0.6,
      windowCost: 9.2,
      windowDays: 30,
      todayTokens: 90_000,
      windowTokens: 980_000,
      provenance: 'listPrice',
      coverage: null,
    },
    reached: null,
    source: { kind: 'ledger', label: 'from its own token ledger' },
    fetchedAt: Date.now() - 15 * 60_000,
    staleAfterMs: 600_000,
    error: null,
    billing: { kinds: ['metered'] },
  },
] as unknown as UsageReport[]

/**
 * A month of spend, split three ways — or, for the heatmap's own 365-day
 * request, a year of it.
 *
 * Deliberately uneven: a weekend of nothing, one day that dwarfs the rest,
 * and one agent that only appears halfway through. A smooth fixture makes
 * every chart look correct. The year request adds two more shapes "When it
 * ran" exists to draw: a stretch of the oldest ~11% of days with no rows at
 * all — the ledger not having scanned back that far, not a quiet spell — and
 * a scattering of ordinary weekday gaps, so the grid is not a solid block.
 * The 7/30/90-day money-band queries are unchanged.
 */
export const previewLedger = (days: number, groupBy: string): unknown => {
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const start = midnight.getTime()
  const daily: {
    day: number
    runtime: RuntimeId
    cost: number
    tokens: number
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    turns?: number
  }[] = []
  const yearRequest = days > 180
  const notScannedCount = yearRequest ? Math.floor(days * 0.11) : 0
  for (let index = days - 1; index >= 0; index -= 1) {
    // The oldest slice: nothing scanned yet, ever — not a quiet week.
    if (index >= days - notScannedCount) continue
    // Calendar stepping, not a fixed 86,400,000ms one — the exact DST bug
    // `lib/heat.ts`'s own header documents: a fixed step drifts an hour off
    // local midnight across a change, and this fixture's dates then miss the
    // grid's local-midnight keys for months at a time (review #990, item 9).
    const date = new Date(start)
    date.setDate(date.getDate() - index)
    const day = date.getTime()
    const weekend = [0, 6].includes(new Date(day).getDay())
    // Today always has a record and the six days before it always miss one
    // weekend day: any six days in a row hold one. Kept by index alone, a
    // Saturday kept both itself (0) and last Sunday (6), so the whole week
    // read as complete on Saturdays only (#2304).
    if (weekend && index !== 0 && (index < 7 || index % 3 !== 0)) continue
    // A handful of ordinary weekday gaps, so a scanned year is not a solid
    // block of colour — a day off is still the common case.
    if (yearRequest && index % 13 === 0 && index % 3 !== 0) continue
    const swell = index === 4 ? 3.4 : index === 11 ? 2.1 : 1
    const wobble = 0.55 + ((index * 37) % 100) / 100
    const claudeTokens = 4_100_000 * wobble
    daily.push({
      day,
      runtime: CLAUDE,
      cost: 41 * wobble * swell,
      tokens: claudeTokens,
      input: claudeTokens * 0.28,
      output: claudeTokens * 0.32,
      cacheRead: claudeTokens * 0.38,
      cacheWrite: claudeTokens * 0.02,
      // Claude Code reads its own turn boundary — see "Turns",
      // `docs/usage-dashboard.md` — so this account is turn-known.
      turns: 6 + (index % 4),
    })
    const codexTokens = 1_800_000 * wobble
    daily.push({
      day,
      runtime: CODEX,
      cost: 12 * wobble,
      tokens: codexTokens,
      input: codexTokens * 0.33,
      output: codexTokens * 0.29,
      cacheRead: codexTokens * 0.36,
      cacheWrite: codexTokens * 0.02,
      turns: 4 + (index % 3),
    })
    if (index < days / 2) {
      const cursorTokens = 320_000 * wobble
      // Cursor keeps no local transcript of its own (rule 3, AGENTS.md), so
      // it has no readable turn boundary here — turns stay unset, the
      // Overview strip's own "known for N of M agents" case.
      daily.push({
        day,
        runtime: CURSOR,
        cost: 3.2 * wobble,
        tokens: cursorTokens,
        input: cursorTokens * 0.4,
        output: cursorTokens * 0.35,
        cacheRead: cursorTokens * 0.24,
        cacheWrite: cursorTokens * 0.01,
      })
    }
  }
  // The same "22 of 30 days scanned" the coverage sentence already claims,
  // now given a real boundary the money chart's own "no record yet" hatch
  // can draw against — the money band's tests before this fixture existed
  // never needed one, because the old chart drew every day the same way.
  // `daily` is cut to the same boundary: a report that only claims to have
  // scanned the last 22 days cannot also carry priced rows from before
  // that, on pain of the exact contradiction review #1011 caught — bars
  // drawn hatched while the header total that should exclude them did not.
  const scannedDays = Math.min(days, 22)
  const earliestDay = new Date(start)
  earliestDay.setDate(earliestDay.getDate() - (scannedDays - 1))
  const covered = daily.filter((entry) => entry.day >= earliestDay.getTime())

  const totalCost = covered.reduce((sum, entry) => sum + entry.cost, 0)
  const byKey = new Map<string, { label: string; runtime: RuntimeId | null; cost: number; tokens: number }>()
  const put = (key: string, label: string, runtime: RuntimeId | null, cost: number, tokens: number): void => {
    const row = byKey.get(key) ?? { label, runtime, cost: 0, tokens: 0 }
    row.cost += cost
    row.tokens += tokens
    byKey.set(key, row)
  }
  for (const entry of covered) {
    if (groupBy === 'runtime') put(String(entry.runtime), String(entry.runtime), entry.runtime, entry.cost, entry.tokens)
    else if (groupBy === 'model') {
      const model = entry.runtime === CODEX ? 'gpt-6.2-sol' : entry.runtime === CLAUDE ? 'claude-opus-5-5' : 'composer-2'
      put(model, model, entry.runtime, entry.cost, entry.tokens)
    } else {
      put(PREVIEW_ROOT, 'HarnessDesk', entry.runtime, entry.cost * 0.8, entry.tokens)
      put(`${HOME}/site`, 'harnessdesk-site', entry.runtime, entry.cost * 0.2, entry.tokens * 0.2)
    }
  }
  return {
    days,
    currency: 'USD',
    totalCost,
    totalTokens: covered.reduce((sum, entry) => sum + entry.tokens, 0),
    provenance: 'mixed',
    coverage: {
      priced: 30_052,
      unpriced: 44,
      unmetered: 0,
      estimated: 0,
      daysCovered: scannedDays,
      daysRequested: days,
      earliestDay: earliestDay.getTime(),
      // Cursor is left out — see the "turns" comment above `daily.push` for
      // Cursor: this is the Overview strip's "known for N of M agents" case.
      turnsKnownFor: [CLAUDE, CODEX],
    },
    rows: [...byKey.entries()]
      .map(([key, row]) => ({ key, ...row, hasUnpriced: key.includes('composer') }))
      .sort((a, b) => b.cost - a.cost),
    daily: covered,
    scannedAt: Date.now() - 20 * 60_000,
    totals: {
      input: covered.reduce((sum, entry) => sum + entry.input, 0),
      output: covered.reduce((sum, entry) => sum + entry.output, 0),
      cacheRead: covered.reduce((sum, entry) => sum + entry.cacheRead, 0),
      cacheWrite: covered.reduce((sum, entry) => sum + entry.cacheWrite, 0),
      reasoning: 0,
      requests: covered.length,
      // `undefined` unless every runtime this window covers is turn-known —
      // Cursor's rows carry no `turns` at all, so the sum stays partial.
      turns: covered.every((entry) => entry.runtime !== CURSOR)
        ? covered.reduce((sum, entry) => sum + (entry.turns ?? 0), 0)
        : undefined,
    },
  }
}

const minutes = (n: number): number => Date.now() - n * 60_000

interface Seed {
  readonly title: string
  readonly cwd: string
  readonly branch: string
  readonly ago: number
  readonly runtime?: RuntimeId
}

const seed = (root: string, entries: readonly Seed[], offset = 0): SessionSummary[] =>
  entries.map(
    (entry, index) =>
      ({
        id: `s${offset + index}` as SessionId,
        runtime: entry.runtime ?? CODEX,
        title: entry.title,
        cwd: entry.cwd,
        status: { type: 'idle' },
        createdAt: minutes(entry.ago + 60),
        updatedAt: minutes(entry.ago),
        git: { branch: entry.branch, dirty: false },
        repo: { root, worktree: entry.cwd !== root, originUrl: null },
      }) as unknown as SessionSummary,
  )

const worktree = (name: string): string => `${HOME}/.claude/worktrees/${name}`

/**
 * The rows the screenshot showed, plus the two cases it did not: a title
 * short enough to leave the worktree glyph stranded mid-row, and one long
 * enough to truncate against it.
 */
export const previewHistory: SessionSummary[] = [
  ...seed(
    HOME,
    [
      { title: 'Pin the flaky inventory test after reconciling every retry branch', cwd: worktree('dupe-accounts-91c2'), branch: 'fix/dupe-accounts', ago: 4 },
      { title: 'Add fixtures for the refund path before extending the checkout matrix', cwd: worktree('worktree-mgmt-4f10'), branch: 'feat/worktrees', ago: 26 },
      { title: 'Draft the 2.5 migration notes after reviewing the sidebar target behavior', cwd: worktree('settings-audit-77aa'), branch: 'chore/settings-audit', ago: 90 },
      { title: 'Research the agent hand-off', cwd: worktree('research-2b41'), branch: 'docs/research', ago: 150, runtime: CURSOR },
      { title: 'Swap the agents icon for the circle gauge', cwd: worktree('agents-icon-7e7e24'), branch: 'claude/agents-icon', ago: 260 },
      { title: 'Panel system', cwd: HOME, branch: 'feat/panel-system', ago: 400 },
      { title: 'Delegation plane', cwd: HOME, branch: 'feat/runtime-frontier', ago: 520 },
      { title: 'Repo history pane', cwd: worktree('repo-history-1a09'), branch: 'feat/repo-history', ago: 900 },
    ],
    0,
  ),
  ...seed(
    '/work/harnessdesk-site',
    [
      { title: 'Hero recording over the recorded wire', cwd: '/work/harnessdesk-site', branch: 'main', ago: 1200 },
      { title: 'Launch checklist', cwd: '/work/harnessdesk-site', branch: 'main', ago: 2000 },
    ],
    20,
  ),
  ...seed(
    '/work/harnessdesk-mobile',
    [
      { title: 'Approvals are the product', cwd: '/work/harnessdesk-mobile', branch: 'main', ago: 3000, runtime: CURSOR },
    ],
    40,
  ),
]

export const previewWorkspace = { path: HOME, realPath: HOME, folderIdentity: 'preview-harnessdesk', name: 'HarnessDesk', lastOpenedAt: Date.now() }

export const previewWorkspaces = [
  previewWorkspace,
  { path: '/work/harnessdesk-site', name: 'harnessdesk-site', lastOpenedAt: minutes(1200) },
  { path: '/work/harnessdesk-mobile', name: 'harnessdesk-mobile', lastOpenedAt: minutes(3000) },
]

/**
 * Twelve live plugins: the count the Plugins row shows.
 *
 * Spelled out as real `PluginInstance`s rather than cast, so that a change to
 * the plugin shape fails this build instead of crashing the preview — the
 * point of a fixture is to be held to the contract it stands in for.
 */
export const previewPlugins: PluginInstance[] = Array.from({ length: 12 }, (_, index) => ({
  instanceId: pluginInstanceId(`plugin-${index}`),
  identity: {
    id: `plugin-${index}`,
    name: `Plugin ${index}`,
    version: '1.0.0',
    source: { kind: 'builtin' },
  },
  state: { type: 'active' },
  revision: 1,
  permissions: NO_PERMISSIONS,
  injects: [],
  provides: [],
  contributions: [],
  enabled: true,
}))

/**
 * One conversation with a real transcript.
 *
 * Two things need it and neither can be faked past. The **conversation view**
 * is the app's largest screen and renders nothing at all from an empty
 * `turns`; the **room** calls `isBusy(session)`, which reads `session.turns`,
 * so a `Session` cast from an object literal without it threw on render — the
 * long-standing "TeamRoomPane throws in the preview".
 *
 * The turn is chosen to put one of each thing on screen at once, because the
 * items that break a transcript's rhythm are the ones that sit *between* the
 * prose: a reasoning block, a shell command with output, a file change with a
 * diff, and a final answer. A transcript of four assistant messages looks
 * fine and proves nothing.
 */
const item = (id: string, rest: Record<string, unknown>): AgentItem =>
  ({ id: id as never, ...rest }) as unknown as AgentItem

export const previewTurns = [
  {
    id: 't1' as never,
    status: 'completed',
    durationMs: 6 * 60_000,
    startedAt: minutes(32),
    completedAt: minutes(26),
    items: [
      item('i1', {
        type: 'userMessage',
        content: [
          {
            type: 'text',
            text: 'The worktree list is showing branches that were deleted on the remote. Can you find where we read them and only keep the ones that still resolve?',
          },
        ],
      }),
      item('i2', {
        type: 'reasoning',
        summary: ['Finding where worktrees are listed'],
        content: [
          'The list almost certainly comes from `git worktree list --porcelain`, which reports the local registry and knows nothing about the remote. If a branch was deleted upstream the worktree entry survives, so the filter has to be a second question rather than a different parse.',
        ],
      }),
      /* The same thought, shaped the way a model that does not pre-summarise
         sends it: content and no summary. Claude and Codex fill `summary`, so
         only this shape exercises the derived row title — and before it did,
         a whole turn of these rendered as identical rows reading "Thinking". */
      item('i2b', {
        type: 'reasoning',
        summary: [],
        content: [
          '**Checking whether the registry is authoritative**',
          'The porcelain output is the local registry, so a branch deleted upstream still has a row. The check belongs next to the parse rather than inside it.',
        ],
      }),
      item('i2c', {
        type: 'reasoning',
        summary: [],
        content: ['The remote refs provide the independent evidence for whether that local branch still resolves.'],
      }),
      item('i3', {
        type: 'command',
        command: 'git worktree list --porcelain',
        durationMs: 80_000,
        cwd: '/work/harnessdesk',
        origin: 'agent',
        status: 'completed',
        actions: [{ type: 'unknown', command: 'git worktree list --porcelain' }],
        output:
          'worktree /work/harnessdesk\nHEAD 5a1253e9c0\nbranch refs/heads/main\n\nworktree /work/.claude/worktrees/dupe-accounts-91c2\nHEAD 8f21ab04d1\nbranch refs/heads/fix/dupe-accounts\n\nworktree /work/.claude/worktrees/settings-audit-77aa\nHEAD 1c07de5520\nbranch refs/heads/chore/settings-audit\n',
        exitCode: 0,
      }),
      item('i4', {
        type: 'assistantMessage',
        phase: 'commentary',
        text: 'Three registered, and the porcelain output is the whole of what the pane reads — so a branch deleted upstream still has a row here. The check belongs next to the parse.',
      }),
      item('i5', {
        type: 'fileChange',
        status: 'completed',
        changes: [
          {
            path: 'packages/server/src/git/worktrees.ts',
            kind: { type: 'update' },
            diff: `@@ -84,6 +84,17 @@ export const listWorktrees = async (root: string): Promise<Worktree[]> => {
   const raw = await git(root, ['worktree', 'list', '--porcelain'])
-  return parsePorcelain(raw)
+  const all = parsePorcelain(raw)
+
+  // \`worktree list\` reports the local registry, which outlives the remote:
+  // a branch deleted upstream keeps its row here forever. Ask git whether
+  // each ref still resolves, and drop the ones that do not.
+  const alive = await Promise.all(
+    all.map(async (one) =>
+      one.branch === null ? true : await refExists(root, one.branch),
+    ),
+  )
+  return all.filter((_, index) => alive[index] ?? false)
 }`,
          },
        ],
      }),
      item('i6', {
        type: 'assistantMessage',
        phase: 'final',
        text: 'The same **entry point** shows up in [a similar case](https://en.wikipedia.org/wiki/Foo_(bar)), and the check belongs beside `__init__.py` too — found it in `listWorktrees`, `packages/server/src/git/worktrees.ts`, which returned the porcelain parse unchanged.\n\nThe registry is local, so it outlives the remote: deleting a branch upstream leaves its worktree row in place indefinitely. I now ask git whether each branch still resolves and drop the ones that do not, leaving detached worktrees (`branch === null`) alone since they have no ref to check.\n\nOne thing worth deciding: a worktree whose branch is gone but which still has uncommitted work will now vanish from the list. If that is not what you want, the filter should mark it rather than hide it.',
      }),
    ],
  },
] as unknown as Session['turns']

/**
 * A long transcript — enough turns to fill the conversation map's rail from
 * top to bottom, for the one thing `previewTurns`' single exchange cannot
 * show: how tightly the marks pack once there are dozens of them, and
 * whether the last one really does sit near the pane's own bottom edge.
 * Loaded only on `preview.html?dense`.
 */
export const denseTurns = Array.from({ length: 14 }, (_, index) => ({
  id: `dense-${index}` as never,
  status: 'completed',
  startedAt: minutes(60 - index * 4),
  completedAt: minutes(59 - index * 4),
  items: [
    item(`dense-${index}-u`, {
      type: 'userMessage',
      content: [{ type: 'text', text: `Question ${index + 1}: does the retry path still cover a 502?` }],
    }),
    item(`dense-${index}-a`, {
      type: 'assistantMessage',
      phase: 'final',
      text: `Answer ${index + 1}: yes — the 502 case is listed alongside the others it already retried.`,
    }),
  ],
})) as unknown as Session['turns']

/** The conversation the preview opens: `s1`, with the transcript above. */
export const previewSession = {
  id: 's1' as SessionId,
  runtime: CODEX,
  title: 'Worktree Management',
  cwd: worktree('worktree-mgmt-4f10'),
  status: { type: 'idle' },
  createdAt: minutes(86),
  updatedAt: minutes(26),
  itemsLoaded: true,
  turns: previewTurns,
  git: { branch: 'feat/worktrees', dirty: true },
  /* `GoalBar`, over the transcript: a plain standing objective, not tied to
     any Goal fixture elsewhere on this page — the bar reads a session's own
     field, never the Team state's. */
  goal: { objective: 'Fix the worktree list dropping deleted-upstream branches', status: 'active', tokensUsed: 42_000, tokenBudget: 120_000, timeUsedSeconds: 900 },
  /* `ContextUsage`'s own ring, in the composer: a context window most of the
     way full, so the ring reads as something other than empty. */
  usage: {
    total: { totalTokens: 84_000, inputTokens: 80_000, cachedInputTokens: 60_000, outputTokens: 4_000, reasoningOutputTokens: 0 },
    last: { totalTokens: 9_000, inputTokens: 8_500, cachedInputTokens: 6_000, outputTokens: 500, reasoningOutputTokens: 0 },
    contextUsed: 96_000,
    contextWindow: 128_000,
  },
  /* A model list and a reasoning select, the way Codex declares them, so the
     composer draws its model control — and the reasoning flyout beside it,
     the one level of a menu that a pointer has to travel to reach. */
  options: [
    {
      id: 'model',
      type: 'select',
      label: 'Model',
      category: 'model',
      currentValue: 'gpt-6.2-sol',
      choices: [
        { value: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', description: 'Frontier agentic coding model for complex, long-running tasks.' },
        { value: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', description: 'Strong coding model for everyday work.' },
        { value: 'gpt-6-luna', label: 'GPT-6-Luna', description: 'Smaller, faster model for quick edits and small tasks.' },
        { value: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', description: 'Previous generation, balanced for coding and general work.' },
      ],
    },
    {
      id: 'reasoning_effort',
      type: 'select',
      label: 'Reasoning effort',
      category: 'thought_level',
      description: 'How hard the model thinks before answering.',
      currentValue: 'high',
      choices: [
        { value: 'low', label: 'Low', description: 'Fast responses with lighter reasoning' },
        { value: 'medium', label: 'Medium', description: 'Balances speed and reasoning depth for everyday tasks' },
        { value: 'high', label: 'High', description: 'Greater reasoning depth for complex problems' },
        { value: 'xhigh', label: 'Extra high', description: 'Extra high reasoning depth for complex problems' },
        { value: 'max', label: 'Max', description: 'Maximum reasoning depth for the hardest problems' },
        { value: 'ultra', label: 'Ultra', description: 'Maximum reasoning with automatic task delegation' },
      ],
    },
    {
      id: 'approval',
      type: 'select',
      label: 'Approval',
      category: '_permissions',
      currentValue: 'on-request',
      choices: [
        { value: 'untrusted', label: 'Untrusted commands' },
        { value: 'on-request', label: 'When it asks' },
        { value: 'never', label: 'Never', risk: 'high' },
      ],
    },
    {
      id: 'mode',
      type: 'select',
      label: 'Mode',
      category: 'mode',
      currentValue: 'plan',
      choices: [{ value: 'plan', label: 'Plan' }, { value: 'act', label: 'Act' }],
    },
    {
      id: 'verbose',
      type: 'boolean',
      label: 'Verbose output',
      category: 'other',
      currentValue: false,
    },
  ],
} as unknown as Session


/** Team marks: a waiting person is orange; unseen finished work is blue; seen work is quiet. */
export const sidebarTeamAttention = (seed: import('@harnessdesk/protocol').GoalView): readonly import('@harnessdesk/protocol').GoalView[] => {
  const at = Date.now() - 120_000
  return ['Waiting on you', 'Finished work', 'Seen work'].map((sentence, index) => {
    const id = `attention-${index}`
    return { ...seed, goal: { ...seed.goal, id, sentence, origin: { kind: 'person' } },
      board: { ...seed.board, id, name: sentence, members: [], intents: [], channel: [] }, members: [],
      activity: index === 0 ? 'needs-you' : 'ready-to-wrap', readyAt: at, lastSeenAt: index === 2 ? at : 0,
    }
  })
}

/** Public seat names used by the sidebar's hierarchy and narrow-width proof. */
export const sidebarSeatNames = ['Writer 2', 'Reviewer', 'Writer with a long seat label that must truncate'] as const
