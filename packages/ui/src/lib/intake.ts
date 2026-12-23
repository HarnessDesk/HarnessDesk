import type {
  IssueEvent,
  TriggerAttention,
  PullRequestEvent,
  TriggerBudget,
  TriggerBudgetState,
  TriggerCommentFrom,
  TriggerDecision,
  TriggerDefinition,
  TriggerField,
  TriggerFiring,
  TriggerGoalStatus,
  TriggerSource,
  TriggerStopReason,
} from '@harnessdesk/protocol'
import { SUMMONS_WORD } from '@harnessdesk/protocol'

/**
 * Sentences for a project's `.harnessdesk/triggers.yml`, read the same way
 * `lib/agents.ts` and `lib/flows.ts` turn a typed fact into a row's words.
 *
 * Nothing here reaches into a source's own prose (`title`, `body`) — every
 * word is built from the declaration's own closed vocabulary, which is the
 * point of that vocabulary being closed.
 */

const PR_EVENT_WORDS: Readonly<Record<PullRequestEvent, string>> = {
  opened: 'opens',
  pushed: 'is pushed',
  'checks-failed': 'has failing checks',
  'review-commented': 'receives a review comment',
  mentioned: `is asked with ${SUMMONS_WORD}`,
}

const ISSUE_EVENT_WORDS: Readonly<Record<IssueEvent, string>> = {
  labelled: 'is labelled',
  closed: 'closes',
  commented: 'is commented on',
  mentioned: `is asked with ${SUMMONS_WORD}`,
}

const joinEither = (words: readonly string[]): string =>
  words.length === 1 ? words[0]! : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`

const scheduleWords = (everyMinutes: number): string => {
  if (everyMinutes % 60 === 0) {
    const hours = everyMinutes / 60
    return `${hours} hour${hours === 1 ? '' : 's'}`
  }
  return `${everyMinutes} minute${everyMinutes === 1 ? '' : 's'}`
}

const triggerWhenWords = (definition: TriggerDefinition): string => definition.on.kind === 'schedule'
  ? `Every ${scheduleWords(definition.on.everyMinutes)}`
  : definition.on.kind === 'pull-request'
    ? `When a pull request ${joinEither(definition.on.events.map((event) => PR_EVENT_WORDS[event]))}`
    : definition.on.kind === 'mention'
      ? `When a comment asks ${definition.handle ? `@${definition.handle}` : 'the Lead'}`
      : `When an issue ${joinEither(definition.on.events.map((event) => ISSUE_EVENT_WORDS[event]))}`

/** A trigger that reads only @harnessdesk requests on its source: the words a person writes are what it hands on. */
export const isRequestTrigger = (definition: TriggerDefinition): boolean =>
  (definition.on.kind === 'issue' || definition.on.kind === 'pull-request') &&
  definition.on.events.length === 1 && definition.on.events[0] === 'mentioned'

const REQUEST_WHO: Readonly<Record<TriggerCommentFrom, string>> = {
  me: 'you write',
  collaborators: 'you or a collaborator write',
  anyone: 'anyone writes',
}

/**
 * The list and both reviews name the target once, with the trigger id and concurrency below. A request trigger says
 * whose words it reads and who is handed them: `leadName` is the name the person chose in settings, or "the Lead".
 */
export const triggerRowWords = (definition: TriggerDefinition, leadName: string | null = null): { readonly title: string; readonly facts: string } => {
  const times = definition.concurrency === 1 ? 'once at a time' : `at most ${definition.concurrency} at once`
  if (isRequestTrigger(definition)) {
    const where = definition.on.kind === 'issue' ? 'an issue' : 'a pull request'
    return { title: `When ${REQUEST_WHO[definition.from ?? 'me']} ${SUMMONS_WORD} … on ${where}, hand it to ${leadName ?? 'the Lead'} as a request`, facts: `${definition.id} · ${times}` }
  }
  const opens = 'lead' in definition.opens ? 'a plan for approval' : 'flow' in definition.opens ? definition.opens.flow : definition.opens.agent
  const action = opens === 'review-pr' ? `review it (${opens})` : opens === 'triager' ? `triage it (${opens})` : opens === 'sweep' ? `run a sweep (${opens})` : `open ${opens}`
  return { title: `${triggerWhenWords(definition)}, ${action}`, facts: `${definition.id} · ${times}` }
}

/**
 * A trigger's budget, in one line: "Up to $5, 3 rounds, 4 hours; stops after 2 rounds with no progress." With every
 * seat paid by a plan the dollars are left out: that work may never have a figure, so they are no promise.
 */
export const triggerBudgetWords = (budget: TriggerBudget, everySeatByPlan = false): string => {
  const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`
  return `Up to ${everySeatByPlan ? '' : `$${budget.usd}, `}${plural(budget.rounds, 'round')}, ${plural(budget.hours, 'hour')}; stops after ${plural(budget.withoutProgress, 'round')} with no progress.`
}

/** What the dollar limit means for the seats a plan pays for, before a person arms the trigger. */
export const triggerPlanWords = (budget: TriggerBudget, names: readonly string[]): string =>
  `${names.join(' and ')} ${names.length === 1 ? 'is' : 'are'} billed by a plan. The run stops when the plan has no allowance left, or when what is left cannot be read. The $${budget.usd} limit counts only a cost that is reported.`

/** What became of one firing, for a project's visible history — a duplicate is always named as such. */
export const triggerSkipWords = (firing: TriggerFiring): string => {
  if (firing.outcome === 'duplicate') return 'Already recorded.'
  if (firing.outcome === 'pending') return 'Still being applied…'
  if (firing.outcome === 'recorded') return firing.reason ?? 'Recorded — joined its open Goal without a new round.'
  if (firing.outcome === 'skipped') return firing.reason ?? 'Skipped.'
  if (firing.outcome === 'set-aside') return firing.reason ?? 'Set aside for you; it does not run on its own.'
  return firing.reason ?? 'Fired.'
}

/** A trigger Goal's origin, from the host's own label: "Opened from PR #12." */
export const intakeOriginWords = (status: TriggerGoalStatus): string => `Opened ${status.label}`

/**
 * The bare "#42" a trigger Goal's origin chip shows beside its forge icon —
 * pulled from the host's own URL rather than re-parsed from `label`'s prose,
 * since a URL's trailing path segment is a number the host already resolved,
 * never guessed at. `null` for a schedule, or a source whose subject or
 * repository the host could not resolve — the chip has nothing to show then.
 */
export const originSubject = (status: TriggerGoalStatus): string | null => {
  if (!status.url) return null
  const match = /\/(\d+)(?:[/?#]|$)/.exec(status.url)
  return match ? `#${match[1]}` : null
}

/**
 * The fact line under a trigger Goal's name in its origin hover card: the
 * source and its number, then what it did — "Issue #42 · started this Goal",
 * or only what it did when the card's heading is already that source.
 * The forge's own state (open, closed) is not here because the host keeps no
 * copy of it; a line that guessed would be wrong the moment the issue moved.
 */
export const originHoverWords = (status: TriggerGoalStatus, heading?: string): string => {
  const subject = originSubject(status)
  if (!subject) return 'A scheduled run started this Goal.'
  const kind = status.source === 'pull-request' ? 'Pull request' : 'Issue'
  // Under a heading that already is the source ("Issue #42"), the line says
  // only what it did — never the same name twice, one line apart.
  return heading === `${kind} ${subject}` ? 'Started this Goal' : `${kind} ${subject} · started this Goal`
}

/**
 * A trigger Goal's live budget, read for its meter: what is left to spend,
 * rounds and time both used and left. The meter itself fills with what
 * remains — the app's own convention — so this is the number every reading
 * of it starts from.
 */
export interface BudgetMeterWords {
  /** Null when the host cannot read the spend — which is not nothing spent: the host stops the run on it, unless a plan pays for it (`TriggerBudgetState.planBilled`). */
  readonly spentUsd: number | null
  readonly totalUsd: number
  readonly leftUsd: number | null
  /** 0–100, floored at 0 and capped at 100 — what the ring itself fills to; null while the spend is unknown. */
  readonly percentLeft: number | null
  readonly roundsUsed: number
  /** The round being worked, 1-based ("Round 1", never "Round 0"); null when the budget allows no round at all. */
  readonly roundNow: number | null
  readonly roundsTotal: number
  readonly minutesUsed: number
  readonly minutesTotal: number
  readonly minutesLeft: number
}

export const budgetMeterWords = (state: TriggerBudgetState, now: number): BudgetMeterWords => {
  const spentUsd = state.spentMicros === null ? null : state.spentMicros / 1_000_000
  const totalUsd = state.budget.usd
  const leftUsd = spentUsd === null ? null : Math.max(0, totalUsd - spentUsd)
  const percentLeft = leftUsd === null ? null : totalUsd > 0 ? Math.max(0, Math.min(100, Math.round((leftUsd / totalUsd) * 100))) : 0
  // The host's own window — `startedAt` to `deadline` — and a clock that
  // stops where the run stopped, rather than counting on after it.
  const until = Math.min(now, state.stop?.at ?? now, state.deadline)
  const minutesUsed = Math.max(0, Math.round((until - state.startedAt) / 60_000))
  const minutesTotal = Math.max(0, Math.round((state.deadline - state.startedAt) / 60_000))
  const rounds = state.budget.rounds
  return {
    spentUsd,
    totalUsd,
    leftUsd,
    percentLeft,
    roundsUsed: state.closedRounds.length,
    roundNow: rounds > 0 ? Math.max(1, Math.min(rounds, state.closedRounds.length + 1)) : null,
    roundsTotal: rounds,
    minutesUsed,
    minutesTotal,
    minutesLeft: Math.max(0, minutesTotal - minutesUsed),
  }
}

/**
 * A trigger Goal's waits that are still open, a person's first — what the
 * room's live line names and the header's state counts. Resolved waits are
 * history, not something anyone is waiting on.
 */
export const openTriggerWaits = (status: TriggerGoalStatus | null): readonly TriggerAttention[] => {
  const open = (status?.waits ?? []).filter((wait) => wait.resolvedAt === null)
  return [...open.filter((wait) => wait.waitingOn.kind === 'person'), ...open.filter((wait) => wait.waitingOn.kind !== 'person')]
}

/** A dollar figure the meter or its hover card shows — always two places, since a spend is rarely a whole dollar. */
export const formatMeterUsd = (amount: number): string => `$${amount.toFixed(2)}`

/**
 * Why unattended work on a trigger's Goal stopped, as a full sentence — the
 * protocol's own exact words always appear in it, verbatim, so a person who
 * has read one stop reason recognises every other one that means the same
 * thing.
 */
export const intakeStopWords = (reason: TriggerStopReason): string => {
  switch (reason) {
    case 'answered':
      return 'Answered.'
    case 'crashed':
      return 'It crashed.'
    case 'timed out':
      return 'Timed out.'
    case 'lease expired':
      return 'Its lease expired.'
    case 'cancelled':
      return 'Cancelled.'
    case 'out of budget':
      return 'Out of budget.'
    case 'asked a question nobody can answer':
      return 'It asked a question nobody can answer.'
    case 'needs a person':
      return 'It needs a person.'
    default:
      return reason
  }
}

const FIELD_WORDS: Readonly<Record<TriggerField, string>> = {
  pr: 'pull request',
  head: 'head commit',
  event: 'event',
  issue: 'issue',
  slot: 'scheduled time',
  thread: 'thread',
}

const joinBoth = (words: readonly string[]): string =>
  words.length <= 1 ? words[0] ?? '' : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`

/** How a trigger's firings share Goals, in words rather than its field ids: "One Goal per pull request." */
export const triggerGroupingWords = (fields: readonly TriggerField[]): string =>
  `One Goal per ${joinBoth(fields.map((field) => FIELD_WORDS[field]))}.`

/** What a later firing on an open Goal is, as the row that says what it does: a new head, a later issue event. */
export const triggerAgainLabel = (source: TriggerSource): string | null =>
  source === 'pull-request' ? 'A new head on an open pull request' : source === 'issue' ? 'A later event on an open issue' : null

/** Whose comments fire a trigger, for the review that arms it. */
export const triggerCommentWords = (from: TriggerCommentFrom): string => {
  switch (from) {
    case 'me':
      return 'Only yours: comments by the forge account this trigger is armed with.'
    case 'collaborators':
      return 'Yours, and anyone the forge says can write to the repository.'
    case 'anyone':
      return 'Anyone who can comment on the repository.'
  }
}

const KEY_WORDS: Readonly<Record<string, string>> = {
  id: 'its id', on: 'its source', events: 'its events', label: 'its label', from: 'whose comments count',
  opens: 'what it opens', goal: 'how it groups Goals', again: 'its later rounds', dedupe: 'what makes a firing new',
  concurrency: 'how many run at once', forks: 'forks', budget: 'its budget', every: 'its interval',
}

/**
 * Where a problem in a triggers file is, in words — "Trigger 1, its budget",
 * "Line 7", "Forge sign-in" — rather than the wire path it arrives as
 * (`[0].budget.usd`), which a surface keeps only as a hover title.
 */
export const triggerProblemPlace = (at: string): string => {
  if (at === '' || at === 'file') return 'The file'
  const line = /^line (\d+)$/.exec(at)
  if (line) return `Line ${line[1]}`
  const entry = /^\[(\d+)\](?:\.([a-z-]+))?/.exec(at)
  if (entry) {
    const words = entry[2] ? KEY_WORDS[entry[2]] : undefined
    return `Trigger ${Number(entry[1]) + 1}${words ? `, ${words}` : ''}`
  }
  if (at === 'account') return 'Forge sign-in'
  if (at === 'repository') return 'Forge repository'
  if (at === 'id') return 'This trigger'
  if (at === 'opens') return 'What it opens'
  if (at === 'forks') return 'Forks'
  const role = /^(?:flow\.)?roles\.([^.]+)/.exec(at)
  if (role) return `Its role ${role[1]}`
  if (at === 'flow' || at.startsWith('flow.')) return 'Its flow'
  return 'This trigger'
}

/**
 * One triage decision's verdict as its chip reads: an accept in observe mode
 * is "Would accept", since it opened nothing.
 */
export const triageWords = (decision: Pick<TriggerDecision, 'decision' | 'mode' | 'acted'>): string => {
  switch (decision.decision) {
    case 'accept':
      return decision.mode === 'observe' && !decision.acted ? 'Would accept' : 'Accepted'
    case 'ignore':
      return 'Ignored'
    case 'stop':
      return !decision.acted ? 'Would stop' : 'Stopped'
    case 'ask':
      return 'Waits for you'
  }
}

/** Where a triage decision's comment was: "Issue #42", "Pull request #7". */
export const triageThreadWords = (thread: TriggerDecision['thread']): string =>
  `${thread.kind === 'pull-request' ? 'Pull request' : 'Issue'} #${thread.number}`
