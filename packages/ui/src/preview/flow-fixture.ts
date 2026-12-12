import { runtimeId, type CompiledFlow, type FlowEntry, type FlowExecution, type FlowPreview, type FlowPreviewSeat, type FlowStartTarget, type FlowUpdatePreview, type Intent, type SeatPlan } from '@harnessdesk/protocol'

import { PREVIEW_ROOT } from './sidebar-fixture'

/**
 * Every visible state of the project Flows section, the dry run and Update —
 * a project's own valid flow, an old one still on the legacy format, one
 * that ships and can only be customized, and one whose file will not parse —
 * so the preview harness draws all four without opening a real project.
 *
 * Seat candidates keep the anonymized display names the rest of this
 * directory's fixtures use (`Alpha`/`Beta`/`Gamma`), never a real runtime's
 * brand name: this data can end up in a public screenshot.
 */

const held: SeatPlan = {
  id: 'implementer',
  from: 'prefer',
  winner: 0,
  blocked: null,
  ceiling: { level: 'edit', hold: 'held' },
  candidates: [
    { seat: { runtime: 'alpha' }, label: 'Alpha', runtimeName: 'Alpha', state: 'taken', reason: null, fix: null },
  ],
}

const asked: SeatPlan = {
  id: 'reviewer',
  from: 'machine',
  winner: 2,
  blocked: null,
  ceiling: { level: 'read', hold: 'asked' },
  candidates: [
    { seat: { runtime: 'gamma' }, label: 'Gamma', runtimeName: 'Gamma', state: 'passed', reason: { kind: 'signedOut' }, fix: { kind: 'signIn', runtime: 'gamma' } },
    { seat: { runtime: 'delta' }, label: 'Delta', runtimeName: 'Delta', state: 'passed', reason: { kind: 'notInstalled', added: false }, fix: { kind: 'add', runtime: 'delta' } },
    { seat: { runtime: 'beta' }, label: 'Beta', runtimeName: 'Beta', state: 'taken', reason: null, fix: null },
  ],
}

export const FLOW_SEATS: readonly FlowPreviewSeat[] = [
  { role: 'fixer', index: 0, agent: 'implementer', isolate: true, reviews: false, plan: held },
  // Handed the isolated fixer's one commit through the check, so it opens in a worktree of its own at it (#1053).
  { role: 'reviewer', index: 0, agent: 'code-reviewer', isolate: false, atPredecessor: 'always', reviews: true, plan: asked },
]

const FIX_SOURCE = [
  'version: 2',
  'name: "Fix and review"',
  'description: "One implementer fixes it in isolation, then a reviewer looks."',
  'inputs:',
  '  task:',
  '    label: "Task"',
  'roles:',
  '  fixer:',
  '    kind: agent',
  '    uses: [implementer]',
  '    isolate: true',
  '    grant: edit',
  '    independentOf: []',
  '  verify:',
  '    kind: check',
  '    run: "pnpm verify"',
  '    timeout: 1800',
  '  reviewer:',
  '    kind: agent',
  '    uses: [code-reviewer]',
  '    grant: read',
  '    independentOf: []',
  'seed: { role: fixer, title: "{{task}}" }',
  'rules:',
  '  - id: to-verify',
  '    on: fixer',
  '    then: { role: verify, title: "Check the fix" }',
  '  - id: to-reviewer',
  '    on: verify',
  '    when: { every: [pass] }',
  '    then: { role: reviewer, title: "Review the fix" }',
  'messaging: board-only',
  'wait: 240',
  'layout: {"race":"fixer"}',
  '',
].join('\n')

const FIX_DOCUMENT: CompiledFlow['document'] = {
  format: 'agents',
  flow: {
    version: 2,
    name: 'Fix and review',
    description: 'One implementer fixes it in isolation, then a reviewer looks.',
    inputs: [{ id: 'task', label: 'Task' }],
    roles: [
      { id: 'fixer', kind: 'agent', uses: ['implementer'], seats: [], isolate: true, grant: 'edit', independentOf: [] },
      { id: 'verify', kind: 'check', check: { run: 'pnpm verify', timeout: 1800, exits: { 0: 'pass' }, otherwise: 'fail' } },
      { id: 'reviewer', kind: 'agent', uses: ['code-reviewer'], seats: [], isolate: false, grant: 'read', independentOf: [] },
    ],
    rules: [
      { id: 'to-verify', on: 'fixer', then: { role: 'verify', title: 'Check the fix' } },
      { id: 'to-reviewer', on: 'verify', when: { every: ['pass'] }, then: { role: 'reviewer', title: 'Review the fix' } },
    ],
    seed: { role: 'fixer', title: '{{task}}' },
    messaging: 'board-only',
    wait: 240,
    layout: { race: 'fixer' },
  },
}

export const FIX_PREVIEW: FlowPreview = {
  token: 'preview-fix-token',
  compiled: { document: FIX_DOCUMENT, bindings: [], problems: [] },
  seats: FLOW_SEATS,
  commands: [{ role: 'verify', run: 'pnpm verify', cwd: PREVIEW_ROOT, timeout: 1800 }],
  guards: [
    { rule: 'to-verify', unevidenced: true, requires: [] },
    { rule: 'to-reviewer', unevidenced: false, requires: [{ check: 'verify' }] },
  ],
  messaging: 'board-only',
  problems: [],
}

/**
 * The shipped dry-run states added by #1183 and #1194, composed from the
 * same FlowPreviewReport the front door uses. Names are fixture personas;
 * the Gemini refusal is the adapter's own presentation sentence.
 *
 * #1582: the reviewer's seat carries the host's dry-run of what its Agent
 * declares — one skill that loads, one that would not, one server — with the
 * matching problem sentence in `problems`, exactly as the host writes both.
 */
export const REVIEWER_REASONS_PREVIEW: FlowPreview = {
  ...FIX_PREVIEW,
  commands: [],
  seats: [{
    role: 'reviewer', index: 0, agent: 'code-reviewer', isolate: false, reviews: true,
    attachments: {
      skillsMode: 'allowlist', mcpMode: 'allowlist',
      declarations: [
        { kind: 'skill', name: 'review-checklist', identity: null, problem: null },
        { kind: 'skill', name: 'frontend-design', identity: null, problem: 'Review this content before loading it.' },
        { kind: 'mcp', name: 'browser', identity: null, problem: null },
      ],
      refusal: null,
    },
    plan: {
      id: 'reviewer', from: 'machine', winner: 1, blocked: null,
      ceiling: { level: 'read', hold: 'held' },
      candidates: [
        { seat: { runtime: 'alpha' }, label: 'Alpha', runtimeName: 'Alpha', state: 'passed', reason: { kind: 'sameProvider' }, fix: { kind: 'seats' } },
        { seat: { runtime: 'beta' }, label: 'Beta', runtimeName: 'Beta', state: 'taken', reason: null, fix: null },
        { seat: { runtime: 'gamma' }, label: 'Gamma', runtimeName: 'Gamma', state: 'passed', reason: { kind: 'unheld', level: 'read', detail: null }, fix: { kind: 'ceilings' } },
        { seat: { runtime: 'delta' }, label: 'Delta', runtimeName: 'Delta', state: 'passed', reason: { kind: 'unheld', level: 'read', detail: null }, fix: { kind: 'ceilings' }, alsoPassed: [{ kind: 'sameProvider' }] },
      ],
    },
  }],
  problems: [
    {
      level: 'warning', at: 'roles.reviewer',
      text: 'You said the agent on the reviewer step runs a model from a different company than the agent on the fixer step. They count as independent on your word, because which company runs each model can’t be told here.',
    },
    {
      level: 'warning', at: 'roles.reviewer.seat',
      text: 'reviewer[1] skill “frontend-design”: Review this content before loading it.',
    },
  ],
}

export const GEMINI_UNTRUSTED_PREVIEW: FlowPreview = {
  ...FIX_PREVIEW,
  // The refused seat alone: the preview page also carries the front door's own two-seat plan.
  seats: [{
    ...FIX_PREVIEW.seats.find((seat) => seat.role === 'reviewer')!,
    // #1582: a seat the host refused to open carries the refusal sentence,
    // which the problems list repeats with where to review it — the plane's
    // own `UnsuppressedAutoLoadError` words.
    attachments: {
      skillsMode: 'allowlist', mcpMode: 'runtime-defaults',
      declarations: [
        { kind: 'skill', name: 'review-checklist', identity: null, problem: null },
        { kind: 'skill', name: 'frontend-design', identity: null, problem: 'Review this content before loading it.' },
      ],
      refusal: 'This agent cannot be stopped from loading unapproved repository content on its own for this Seat.',
    },
  }],
  token: null,
  commands: [],
  problems: [
    {
      level: 'error', at: 'roles.reviewer.seat',
      text: "Gemini doesn't trust this folder, so it can't use the board. Open Gemini here, run /permissions trust, and start again.",
    },
    {
      level: 'error', at: 'roles.reviewer.seat',
      text: 'This agent cannot be stopped from loading unapproved repository content on its own for this Seat. Review it on the Agent page.',
    },
  ],
}

const LEGACY_SOURCE = [
  '---',
  'name: Old fix',
  'permission: read',
  '---',
  '',
  'Fix the reported issue and open a pull request.',
  '',
].join('\n')

export const PREVIEW_FLOWS: readonly FlowEntry[] = [
  { id: 'fix', origin: 'project', path: '.harnessdesk/flows/fix.yml', name: 'Fix and review', description: FIX_DOCUMENT.flow.description ?? null, format: 'agents', problem: null, shadows: [] },
  { id: 'old-fix', origin: 'project', path: '.harnessdesk/flows/old-fix.yml', name: 'Old fix', description: null, format: 'legacy', problem: null, shadows: [] },
  { id: 'comparison', origin: 'builtin', path: 'comparison.yml', name: 'Comparison', description: 'One task, two isolated agents, a check on each, then a person picks.', format: 'agents', problem: null, shadows: [] },
  { id: 'broken', origin: 'project', path: '.harnessdesk/flows/broken.yml', name: 'Broken flow', description: null, format: null, problem: 'roles.fixer.uses: there is no usable Agent called "ghost"', shadows: [{ origin: 'user', path: 'broken.yml' }] },
]

export const PREVIEW_FLOW_SOURCE: Readonly<Record<string, string>> = {
  fix: FIX_SOURCE,
  'old-fix': LEGACY_SOURCE,
  comparison: FIX_SOURCE,
}

/** The one live preview this fixture answers with — every catalogue id previews as the same worked example. */
export const previewFlowPreviewFor = (source: string): FlowPreview =>
  source === LEGACY_SOURCE
    ? { token: null, compiled: { document: { format: 'legacy', flow: { name: 'Old fix', inputs: [], roles: [], rules: [], seed: { role: 'fixer', title: 'Fix' }, wait: 240 } }, bindings: [], problems: [] }, seats: [], commands: [], guards: [], messaging: 'board-only', problems: [{ level: 'warning', at: 'format', text: 'This flow uses the old format' }] }
    : FIX_PREVIEW

export const PREVIEW_FLOW_UPDATE: FlowUpdatePreview = {
  token: 'update-token',
  resuming: false,
  edits: [
    { path: '.harnessdesk/agents/old-fix-fixer/AGENT.md', before: null, after: '---\nname: "Old fix — fixer"\nceiling: edit\nanswers: []\n---\n\nFix the reported issue and open a pull request.\n' },
    { path: '.harnessdesk/flows/old-fix.yml', before: LEGACY_SOURCE, after: FIX_SOURCE },
  ],
  problems: [],
}

/** Customize copies one file verbatim — no Agent conversion, unlike Update above. */
export const PREVIEW_FLOW_CUSTOMIZE: FlowUpdatePreview = {
  token: 'customize-token',
  resuming: false,
  edits: [
    { path: '.harnessdesk/flows/comparison.yml', before: null, after: FIX_SOURCE },
  ],
  problems: [],
}

/**
 * A front-door start's own resolved target, three ways: a branch's head (a
 * pinned revision, shown as "at a1b2c3d on branch feature"), a diff's own
 * range (no head repeated — its label already carries both ends), and a
 * working tree's bounded snapshot (`head: null`, `dirty: true` — never a
 * committed head to pin).
 */
const FLOW_TARGETS: Readonly<Record<'branch' | 'diff' | 'working-diff', FlowStartTarget>> = {
  branch: { kind: 'branch', label: 'branch feature', base: 'main', head: 'a1b2c3d4e5f678901234567890abcdef12345678', pr: null, dirty: false },
  diff: { kind: 'diff', label: 'changes from abc123 to def456', base: 'abc1234567890123456789012345678901234567', head: 'def4567890123456789012345678901234567890', pr: null, dirty: false },
  'working-diff': { kind: 'working-diff', label: 'the working tree', base: null, head: null, pr: null, dirty: true },
}

const FLOW_EXECUTION = (over: Partial<FlowExecution> = {}): FlowExecution => ({
  version: 2,
  id: 'preview-flow-run',
  goal: 'goal-flow',
  document: FIX_DOCUMENT,
  state: 'running',
  rounds: [{ n: 1, role: 'fixer', cards: [1], seats: [], evidence: [], state: 'running', cause: 'seed' }],
  operations: [],
  legacyRun: null,
  reason: null,
  ...over,
})

export const FLOW_EXECUTION_SCENES = ['pinned', 'stopped', 'question', 'answer-kept', 'answer-seat-gone', 'seat-refused', 'pending-release', 'diff', 'working-diff'] as const
export type FlowExecutionScene = (typeof FLOW_EXECUTION_SCENES)[number]

/** `seatRefused`'s own words for card #1 of two, around a seating refusal as `agent-seating.ts` writes one. */
export const SEAT_REFUSED_REASON =
  'The Seat for card #1 could not be opened: No seat could be opened for this Agent:\n' +
  '  worker=large — worker could not open a conversation: the agent is not running\n' +
  'A round’s cards start together, so card #2 was not started either.\n' +
  'Next: wrap this Goal, which stops this run, then fix what stopped card #1 and start the flow again in a new Goal.'

/** `FlowExecutions`'s own overdue sentence (`#sentenceFor`, flow-execution.ts), for a release still waiting on a Seat's turn to end past the bound. */
export const PENDING_RELEASE_NOTE =
  'Card #1 is still claimed by Alpha, whose turn has not ended, so it could not be released. Stop that Seat’s turn, or release card #1 by hand.'

/** What the "flow scene" Dial in the preview harness stages for `goal-flow`'s own reserved run. */
export const sceneFlowExecution = (scene: FlowExecutionScene): FlowExecution => {
  if (scene === 'pinned') return FLOW_EXECUTION({ target: FLOW_TARGETS.branch })
  if (scene === 'diff') return FLOW_EXECUTION({ target: FLOW_TARGETS.diff })
  if (scene === 'working-diff') return FLOW_EXECUTION({ target: FLOW_TARGETS['working-diff'] })
  // Stopped for its person on its Seat's unanswered question: the host's exact sentence (`questionStall`, flow-execution.ts).
  if (scene === 'question') {
    return FLOW_EXECUTION({ target: FLOW_TARGETS.branch, state: 'stalled', reason: 'Card #1: its Seat asked a question nobody can answer. Its answer so far is kept.' })
  }
  if (scene === 'answer-kept') {
    return FLOW_EXECUTION({ target: FLOW_TARGETS.branch, state: 'stalled', reason: 'Card #1: your answer could not be handed to its Seat after two attempts: it started another turn first. It is kept on this run.',
      keptAnswer: { card: 1, seat: 'preview-seat', question: 'Which base branch?', answer: 'main', at: 1_799_000_000_000, canContinue: true, refusal: null } })
  }
  if (scene === 'answer-seat-gone') {
    const refusal = 'The Seat for card #1 is no longer recorded, so it cannot be handed your answer. Start a new run to pick up the work.'
    return FLOW_EXECUTION({ target: FLOW_TARGETS.branch, state: 'stalled', reason: 'Card #1: your answer could not be handed to its Seat after two attempts: it started another turn first. It is kept on this run.',
      keptAnswer: { card: 1, seat: 'preview-seat', question: 'Which base branch?', answer: 'main', at: 1_799_000_000_000, canContinue: false, refusal } })
  }
  // Stalled for its person on a round whose first Seat would not open: the
  // host's exact sentence (`seatRefused`, flow-execution.ts), the Agent's own
  // refusal in the middle and the sibling its round held back after it.
  if (scene === 'seat-refused') {
    return FLOW_EXECUTION({
      target: FLOW_TARGETS.branch,
      state: 'stalled',
      end: { kind: 'stalled' },
      rounds: [{ n: 1, role: 'fixer', cards: [1, 2], seats: [], evidence: [], state: 'running', cause: 'seed' }],
      reason: SEAT_REFUSED_REASON,
    })
  }
  // Stopped on its time budget while its Seat was still busy: the card stays
  // claimed, and the release waiting on that Seat's turn to end is a field
  // of its own (`pendingReleaseNote`), never the reason a run stopped or
  // settled for (#1027).
  if (scene === 'pending-release') {
    return FLOW_EXECUTION({
      target: FLOW_TARGETS.branch,
      state: 'stopped',
      reason: 'Timed out: this Goal reached its time budget.',
      pendingReleaseNote: PENDING_RELEASE_NOTE,
    })
  }
  // A person's own stop, never a service's: the host's exact default
  // sentence (`packages/server/src/flow-execution.ts`), read lowercase and
  // shown by `TeamRoomPane`'s own `sentence()` as "The person stopped this flow."
  return FLOW_EXECUTION({ target: FLOW_TARGETS.branch, state: 'stopped', reason: 'the person stopped this flow' })
}

/**
 * The front-door run's own card, held by the preview's Seat: what its board
 * draws. Working while the run goes on; in Needs you while the run is stopped
 * on the question that Seat asked.
 */
export const PREVIEW_FLOW_CARD: Intent = {
  id: 1,
  title: 'Retry the checkout call on a 502',
  detail: null,
  state: 'claimed',
  role: 'fixer',
  files: [],
  dependsOn: [],
  claim: { runtime: runtimeId('codex'), sessionId: 's1', at: 1_799_000_000_000 },
  blockedReason: null,
  handoff: null,
  note: null,
  createdAt: 1_799_000_000_000,
  updatedAt: 1_799_000_000_000,
}
