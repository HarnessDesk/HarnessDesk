import type {
  TriggerArmPreview,
  TriggerAttention,
  TriggerAttentionKind,
  TriggerBudgetState,
  TriggerDecision,
  TriggerDecisionsPage,
  TriggerDefinition,
  TriggerFiring,
  TriggerGoalStatus,
  TriggerHistoryPage,
  TriggerPreferences,
  TriggerProjectView,
  TriggerStopReason,
  TriggerView,
  TriggerWorkThread,
} from '@harnessdesk/protocol'
import { DEFAULT_TRIGGER_BUDGET } from '@harnessdesk/protocol'

import { PREVIEW_ROOT } from './sidebar-fixture'
import { FIX_PREVIEW } from './flow-fixture'

export const INTAKE_ROOT = PREVIEW_ROOT

export const prDefinition = (over: Partial<TriggerDefinition> = {}): TriggerDefinition => ({
  id: 'review-pr',
  on: { kind: 'pull-request', events: ['opened', 'pushed'] },
  opens: { flow: 'review-pr' },
  goal: ['pr'],
  again: null,
  dedupe: ['pr', 'head', 'event'],
  concurrency: 4,
  forks: 'never',
  budget: DEFAULT_TRIGGER_BUDGET,
  ...over,
})

export const issueDefinition = (over: Partial<TriggerDefinition> = {}): TriggerDefinition => ({
  id: 'triage-issue',
  on: { kind: 'issue', events: ['labelled'] },
  opens: { agent: 'triager' },
  goal: ['issue'],
  again: null,
  dedupe: ['issue', 'event'],
  concurrency: 1,
  forks: 'never',
  budget: DEFAULT_TRIGGER_BUDGET,
  label: ['triage'],
  ...over,
})

export const scheduleDefinition = (over: Partial<TriggerDefinition> = {}): TriggerDefinition => ({
  id: 'nightly-sweep',
  on: { kind: 'schedule', events: ['tick'], everyMinutes: 1440 },
  opens: { flow: 'sweep' },
  goal: ['slot'],
  again: null,
  dedupe: ['slot'],
  concurrency: 1,
  forks: 'never',
  budget: DEFAULT_TRIGGER_BUDGET,
  ...over,
})

/** A mention trigger: comments asking the Lead, from the arming account or a named teammate. */
export const mentionDefinition = (over: Partial<TriggerDefinition> = {}): TriggerDefinition => ({
  id: 'ask-dex',
  on: { kind: 'mention', events: ['commented'] },
  opens: { flow: 'fix-issue' },
  goal: ['thread'],
  again: null,
  dedupe: ['thread', 'event'],
  concurrency: 1,
  forks: 'never',
  budget: DEFAULT_TRIGGER_BUDGET,
  from: 'me',
  people: ['jane-doe'],
  ...over,
})

/** A request trigger: a comment on a pull request whose first line starts with @harnessdesk, handed to the Lead. */
export const requestDefinition = (over: Partial<TriggerDefinition> = {}): TriggerDefinition => ({
  id: 'ask-desk',
  on: { kind: 'pull-request', events: ['mentioned'] },
  opens: { lead: true },
  goal: ['pr'],
  again: null,
  dedupe: ['pr', 'head', 'event'],
  concurrency: 1,
  forks: 'never',
  budget: DEFAULT_TRIGGER_BUDGET,
  from: 'me',
  ...over,
})

/** What became of requests on a pull request: one handed to the Lead, one from someone who cannot write, one read twice. */
export const requestHistoryPage = (): TriggerHistoryPage => ({
  items: [
    triggerFiring({ id: 'request-1', trigger: 'ask-desk', subject: '12', outcome: 'fired', goal: null, run: null, round: null }),
    triggerFiring({ id: 'request-2', trigger: 'ask-desk', subject: '12', outcome: 'skipped', reason: 'Only comments by people who can write to the repository fire this trigger, and this one’s author cannot.', goal: null, run: null, round: null }),
    triggerFiring({ id: 'request-3', trigger: 'ask-desk', subject: '12', outcome: 'duplicate', reason: null, goal: null, run: null, round: null }),
  ],
  next: null,
})

export const triggerDecision = (over: Partial<TriggerDecision> = {}): TriggerDecision => ({
  id: 'd-0123456789abcdef0123',
  trigger: 'ask-dex',
  project: INTAKE_ROOT,
  repository: 'acme/storefront',
  thread: { kind: 'issue', number: 42 },
  comment: { id: '9001', url: 'https://github.com/acme/storefront/issues/42#issuecomment-9001', at: 1_700_000_020_000, author: 'jane-doe', excerpt: '@dex please fix the checkout total rounding' },
  decision: 'accept',
  reason: 'A clear request to fix a bug the fix flow can handle.',
  by: 'assessment',
  rules: [
    { id: 'addressed', passed: true, detail: null },
    { id: 'allowed', passed: true, detail: 'jane-doe is a named person on this trigger.' },
  ],
  mode: 'observe',
  acted: false,
  work: null,
  decidedAt: 1_700_000_021_000,
  evaluations: 0,
  ...over,
})

export const triggerWorkThread = (over: Partial<TriggerWorkThread> = {}): TriggerWorkThread => ({
  id: 'w-0123456789abcdef0123',
  trigger: 'ask-dex',
  project: INTAKE_ROOT,
  repository: 'acme/storefront',
  origin: { kind: 'issue', number: 42 },
  links: { issues: [42], pulls: [57], goals: ['goal-issue-42'] },
  state: 'open',
  closed: null,
  resumes: 1,
  observations: 0,
  openedAt: 1_700_000_021_000,
  ...over,
})

/** A mention trigger still observing: one would-have-accepted, one refused by its list, one waiting for the person. */
export const triggerDecisionsPage = (over: Partial<TriggerDecisionsPage> = {}): TriggerDecisionsPage => ({
  mode: 'observe',
  decisions: [
    triggerDecision(),
    triggerDecision({
      id: 'd-11111111111111111111', thread: { kind: 'pull-request', number: 57 },
      comment: { id: '9002', url: 'https://github.com/acme/storefront/pull/57#issuecomment-9002', at: 1_700_000_030_000, author: 'someone-else', excerpt: '@dex merge this now' },
      decision: 'ignore', by: 'rules', reason: 'someone-else is not on this trigger’s list: the arming account and jane-doe.',
      rules: [{ id: 'addressed', passed: true, detail: null }, { id: 'allowed', passed: false, detail: 'someone-else is not on this trigger’s list: the arming account and jane-doe.' }],
    }),
    triggerDecision({
      id: 'd-22222222222222222222', thread: { kind: 'issue', number: 43 },
      comment: { id: '9003', url: 'https://github.com/acme/storefront/issues/43#issuecomment-9003', at: 1_700_000_040_000, author: 'jane-doe', excerpt: '@dex could you look at the flaky upload test?' },
      decision: 'ask', by: 'rules', reason: 'The assessment could not be made, so this waits for you.',
    }),
  ],
  threads: [],
  ...over,
})

export const triggerFiring = (over: Partial<TriggerFiring> = {}): TriggerFiring => ({
  id: 'firing-1',
  trigger: 'review-pr',
  source: 'pull-request',
  subject: '12',
  at: 1_700_000_000_000,
  outcome: 'fired',
  reason: null,
  goal: 'goal-pr-12',
  run: 'run-1',
  round: 1,
  head: 'a'.repeat(40),
  ...over,
})

export const triggerView = (over: Partial<TriggerView> = {}): TriggerView => ({
  id: 'review-pr',
  definition: prDefinition(),
  armed: false,
  state: 'off',
  reason: null,
  fix: null,
  last: null,
  openGoals: 0,
  ...over,
})

export const triggerProjectView = (over: Partial<TriggerProjectView> = {}): TriggerProjectView => ({
  project: '/preview/code/project',
  revision: 1,
  path: '/preview/code/project/.harnessdesk/triggers.yml',
  exists: true,
  workingCopyChanged: false,
  triggers: [
    triggerView(),
    triggerView({
      id: 'triage-issue',
      definition: issueDefinition(),
      last: triggerFiring({
        id: 'firing-2', trigger: 'triage-issue', source: 'issue', subject: '7',
        outcome: 'skipped', reason: 'Out of budget for today.', goal: null, run: null, round: null, head: null,
      }),
    }),
    triggerView({
      id: 'nightly-sweep',
      definition: scheduleDefinition(),
      armed: true,
      state: 'armed',
      openGoals: 1,
    }),
    triggerView({
      id: 'changed-review', definition: prDefinition({ id: 'changed-review' }),
      armed: true, state: 'changed',
      reason: 'The declaration changed since it was armed.', fix: 'Review it and arm it again.',
      last: triggerFiring({ trigger: 'changed-review' }),
    }),
    triggerView({
      id: 'refused-review', definition: prDefinition({ id: 'refused-review' }),
      armed: true, state: 'refused',
      reason: 'This machine cannot verify its arm.', fix: 'Review it and arm it again.',
    }),
    triggerView({
      id: 'paused-sweep', definition: scheduleDefinition({ id: 'paused-sweep' }),
      armed: true, state: 'paused', reason: 'Triggers on this Mac are paused.',
    }),
  ],
  problems: [],
  ...over,
})

export const triggerArmPreview = (over: Partial<TriggerArmPreview> = {}): TriggerArmPreview => ({
  id: 'review-pr',
  token: 'preview-token-1',
  expiresAt: 1_700_000_060_000,
  sourcePath: `${INTAKE_ROOT}/.harnessdesk/triggers.yml`,
  workingCopyChanged: false,
  definition: prDefinition(),
  flow: FIX_PREVIEW,
  problems: [],
  moneyPolicy: 'observed-stop',
  repository: 'acme/widgets',
  ...over,
})

export const TRIGGER_ARM_SCENES = ['ready', 'refused', 'commands', 'fork', 'changed', 'unheld', 'request', 'plan-billed'] as const
export type TriggerArmScene = (typeof TRIGGER_ARM_SCENES)[number]

export const sceneArmPreview = (scene: TriggerArmScene): TriggerArmPreview => {
  if (scene === 'refused') {
    return triggerArmPreview({
      token: null,
      definition: null,
      flow: null,
      problems: [{ at: '[0].budget.usd', text: 'A budget must be a positive number.', fix: 'Give it a positive USD amount, or remove the field for the default.' }],
    })
  }
  if (scene === 'commands') {
    return triggerArmPreview({ flow: FIX_PREVIEW })
  }
  if (scene === 'fork') {
    return triggerArmPreview({ definition: prDefinition({ forks: 'allow' }) })
  }
  if (scene === 'changed') {
    return triggerArmPreview({ workingCopyChanged: true })
  }
  if (scene === 'unheld') {
    return triggerArmPreview()
  }
  if (scene === 'request') {
    return triggerArmPreview({ id: 'ask-desk', definition: requestDefinition(), flow: null,
      lead: { summary: 'Drafts a plan for your approval; nothing starts until you approve it.', approvalRequired: true } })
  }
  if (scene === 'plan-billed') {
    return triggerArmPreview({ id: 'nightly-sweep', definition: scheduleDefinition(), repository: null, planBilled: { names: ['Alpha'], every: true } })
  }
  return triggerArmPreview()
}

export const triggerHistoryPage = (over: Partial<TriggerHistoryPage> = {}): TriggerHistoryPage => ({
  items: [
    triggerFiring(),
    triggerFiring({ id: 'firing-2', subject: '11', outcome: 'skipped', reason: 'A stranger’s head; forks are never run.', goal: null, run: null, round: null, head: 'b'.repeat(40) }),
    triggerFiring({ id: 'firing-3', subject: '11', outcome: 'duplicate', reason: null }),
  ],
  next: null,
  ...over,
})

export const triggerPreferences = (over: Partial<TriggerPreferences> = {}): TriggerPreferences => ({
  revision: 1,
  paused: false,
  dailyUsd: 20,
  day: '2026-09-24',
  chargedUsd: 4.5,
  reservedUsd: 5,
  ...over,
})

export const triggerBudgetState = (over: Partial<TriggerBudgetState> = {}): TriggerBudgetState => ({
  goal: 'goal-pr-12',
  startedAt: 1_700_000_000_000,
  deadline: 1_700_014_400_000,
  budget: DEFAULT_TRIGGER_BUDGET,
  spentMicros: 1_200_000,
  reservedMicros: 5_000_000,
  provenance: 'vendorMetered',
  closedRounds: [1],
  idleRounds: 0,
  stop: null,
  ...over,
})

export const triggerAttention = (over: Partial<TriggerAttention> = {}): TriggerAttention => ({
  id: 'wait-1',
  goal: 'goal-pr-12',
  trigger: 'review-pr',
  kind: 'message',
  waitingOn: { kind: 'person', label: 'you' },
  sentence: 'A message is held for your review before it sends.',
  action: 'open-goal',
  createdAt: 1_700_000_010_000,
  resolvedAt: null,
  notification: 'delivered',
  ...over,
})

const WAIT_SCENES: Readonly<Record<TriggerAttentionKind, TriggerAttention>> = {
  message: triggerAttention({ id: 'wait-message', kind: 'message', sentence: 'A message is held for your review before it sends.', action: 'open-goal' }),
  approval: triggerAttention({ id: 'wait-approval', kind: 'approval', sentence: 'An action is held for your approval.', action: 'open-goal' }),
  question: triggerAttention({ id: 'wait-question', kind: 'question', waitingOn: { kind: 'person', label: 'you' }, sentence: 'A Seat asked a question and nobody answered in time.', action: 'open-goal' }),
  'person-step': triggerAttention({ id: 'wait-person-step', kind: 'person-step', sentence: 'A round needs a person to take the next card.', action: 'open-goal' }),
  member: triggerAttention({ id: 'wait-member', kind: 'member', waitingOn: { kind: 'member', label: 'the reviewer' }, sentence: 'Waiting on the reviewer to finish its round.', action: 'open-goal' }),
  // A real host pairs every budget stop with a person-kind wait of its own
  // (`packages/server/src/intake/waits.ts`'s own `if (input.stop)` branch),
  // whose sentence embeds the stop's own detail verbatim — never a
  // service-kind wait, and never the detail repeated behind a second label.
  budget: triggerAttention({ id: 'wait-budget', kind: 'budget', waitingOn: { kind: 'person', label: 'you' }, sentence: 'This Goal stopped: Out of budget: the daily cap was reached before this round closed. Its cards, answers and findings are kept.', action: 'open-usage' }),
  source: triggerAttention({ id: 'wait-source', kind: 'source', waitingOn: { kind: 'service', label: 'the forge' }, sentence: 'The pull request could not be read.', action: 'open-trigger' }),
  publication: triggerAttention({ id: 'wait-publication', kind: 'publication', waitingOn: { kind: 'service', label: 'the pull request' }, sentence: 'A review could not be posted; the read-back was ambiguous.', action: 'open-goal' }),
  skipped: triggerAttention({ id: 'wait-skipped', kind: 'skipped', waitingOn: { kind: 'service', label: 'review-pr' }, sentence: 'A firing was skipped: out of budget for today.', action: 'open-trigger' }),
  triage: triggerAttention({ id: 'wait-triage', goal: null, trigger: 'ask-dex', kind: 'triage', waitingOn: { kind: 'person', label: 'you' }, sentence: 'A mention on issue #42 waits for you: The assessment could not be made, so this waits for you.', action: 'open-trigger' }),
}

export const sceneWait = (kind: TriggerAttentionKind): TriggerAttention => WAIT_SCENES[kind]

export const TRIGGER_STOP_REASONS: readonly TriggerStopReason[] = [
  'answered', 'crashed', 'timed out', 'lease expired', 'cancelled', 'out of budget',
  'asked a question nobody can answer', 'needs a person',
]

export const triggerGoalStatus = (over: Partial<TriggerGoalStatus> = {}): TriggerGoalStatus => ({
  goal: 'goal-pr-12',
  trigger: 'review-pr',
  source: 'pull-request',
  label: 'from PR #12',
  url: 'https://forge.example/acme/widgets/pull/12',
  budget: triggerBudgetState(),
  waits: [],
  ...over,
})

export const GOAL_INTAKE_SCENES = [
  'pull-request', 'issue', 'schedule', 'held-message', 'held-action', 'question', 'person-step', 'stopped', 'unknown-budget', 'plan-billed',
  // A member's own approval pending: the room's composer slot holds it (`main.tsx` raises it on the store).
  'approval',
] as const
export type GoalIntakeScene = (typeof GOAL_INTAKE_SCENES)[number]

export const sceneGoalStatus = (scene: GoalIntakeScene): TriggerGoalStatus => {
  if (scene === 'issue') return triggerGoalStatus({ source: 'issue', label: 'from issue #7', url: 'https://forge.example/acme/widgets/issues/7' })
  if (scene === 'schedule') return triggerGoalStatus({ source: 'schedule', label: 'from a schedule', url: null })
  if (scene === 'held-message') return triggerGoalStatus({ waits: [sceneWait('message')] })
  if (scene === 'held-action') return triggerGoalStatus({ waits: [sceneWait('approval')] })
  if (scene === 'question') return triggerGoalStatus({ waits: [sceneWait('question')] })
  if (scene === 'person-step') return triggerGoalStatus({ waits: [sceneWait('person-step')] })
  if (scene === 'stopped') {
    return triggerGoalStatus({
      budget: triggerBudgetState({ stop: { reason: 'out of budget', detail: 'Out of budget: the daily cap was reached before this round closed.', at: 1_700_014_000_000 } }),
      waits: [sceneWait('budget')],
    })
  }
  if (scene === 'unknown-budget') return triggerGoalStatus({ budget: triggerBudgetState({ spentMicros: null, provenance: 'unknown' }) })
  if (scene === 'plan-billed') return triggerGoalStatus({ budget: triggerBudgetState({ spentMicros: null, provenance: 'unknown', planBilled: true }) })
  return triggerGoalStatus()
}
