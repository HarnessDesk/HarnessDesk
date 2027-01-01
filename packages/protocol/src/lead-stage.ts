/**
 * The host's closed, first-match table for who an item waits on. Every kind ends
 * in a catch-all. Surfaces asking what waits on the person must read this stage
 * rather than derive another one; the model never computes it. Facts contain
 * host state and validated card kinds, never model-written prose.
 */
import type { LEAD_MANAGEMENT_REASONS, LeadThreadState } from './lead.js'
import type { PhoneTeamStatus } from './phone.js'

export type LeadStage = 'you-answer' | 'you-review' | 'you-blocked' | 'working' | 'queued' | 'idle'
export const LEAD_STAGES = ['you-answer', 'you-review', 'you-blocked', 'working', 'queued', 'idle'] as const satisfies readonly LeadStage[]
export const isWaitingOnYou = (stage: LeadStage): boolean => stage === 'you-answer' || stage === 'you-review' || stage === 'you-blocked'

export type LeadStageFacts =
  | { readonly kind: 'lead'; readonly state: LeadThreadState
      readonly pendingPersonCard: 'plan' | 'permission-change' | 'budget-change' | 'branch-ownership' | 'waiting' | null
      readonly resultReady: boolean; readonly workerApproval: boolean; readonly checkToRun: boolean
      readonly waitReason: typeof LEAD_MANAGEMENT_REASONS[number] | null
      readonly requestInFlight: boolean; readonly chatEffectQueued: boolean }
  | { readonly kind: 'session'; readonly archived: boolean; readonly waiting: boolean; readonly failed: boolean; readonly queuePaused: boolean; readonly running: boolean; readonly queued: boolean
      readonly unconfirmedSend?: boolean
      /** A merge the person asked for ahead of the turn's end could not be made (`WorktreeMergeAsked`). */
      readonly mergeStopped?: boolean
      /** The latest turn was interrupted: the person (or a desk stop) stopped it, so nothing finished. */
      readonly stopped?: boolean }
  | { readonly kind: 'team'; readonly status: PhoneTeamStatus; readonly prepared: boolean
      /** Open, yet no Seat is busy and no run is live: nothing is happening until someone sends or starts something. */
      readonly quiet?: boolean
      /** The person ended the Run themselves: a `stopped` Team then asks nothing of them. */
      readonly stoppedByPerson?: boolean }

/** Deliberately explicit: a new management reason must make a classification choice. */
export const LEAD_WAIT_STAGES = {
  'lead-predecessor-unavailable': 'you-blocked', 'lead-predecessor-unverifiable': 'you-blocked', 'lead-renewal-blocked': 'you-blocked',
  'lead-disabled': 'you-blocked', 'lead-key-changed': 'you-blocked', 'lead-agent-changed': 'you-blocked', 'lead-host-shutdown': 'you-blocked', 'lead-worker-completion-unconfirmed': 'you-blocked', 'lead-child-exited': 'you-blocked', 'lead-child-exited-again': 'you-blocked', 'lead-ownership-withdrawn': 'you-blocked',
  'lead-result-awaiting-person': 'you-answer', 'lead-handback-limit': 'you-blocked', 'lead-handback-pending': 'you-answer', 'lead-publication-needs-you': 'you-blocked',
  'lead-pr-head-changed': 'you-answer', 'lead-pr-branch-rewritten': 'you-blocked', 'lead-result-revisions-exhausted': 'you-blocked', 'lead-start-binding-failed': 'you-blocked',
  'lead-plan-refused': 'you-blocked', 'lead-activity-failed': 'you-blocked', 'lead-subscription-failed': 'you-blocked', 'lead-tools-refused': 'you-blocked',
  'lead-repair-failed': 'you-blocked', 'lead-repair-withdrawn': 'you-blocked', 'lead-repair-abandoned': 'you-blocked', 'lead-repair-unverified': 'you-blocked', 'lead-repair-recovery-failed': 'you-blocked',
  'lead-card-too-large': 'you-blocked', 'lead-send-deadline': 'you-blocked', 'lead-request-refused': 'you-blocked', 'lead-request-rate-limited': 'you-blocked',
  'lead-request-failed': 'you-blocked', 'lead-request-max-tokens': 'you-blocked', 'lead-request-invalid-response': 'you-blocked', 'lead-request-cancelled': 'you-blocked', 'lead-request-uncertain': 'you-blocked',
  'lead-worker-audit-failed': 'you-blocked', 'lead-chat-effect-uncertain': 'you-blocked', 'lead-run-not-started': 'you-blocked', 'lead-budget-unknown': 'you-blocked',
  'lead-plan-unseatable': 'you-blocked', 'lead-plan-not-independent': 'you-blocked',
  // The desk did not send the request: nothing waits on the person's answer, and the person is told why instead.
  'lead-request-unsent': 'idle', 'lead-request-unsent-again': 'idle', 'lead-request-withheld': 'idle', 'lead-request-held': 'idle', 'lead-request-held-again': 'idle', 'lead-request-agent-away': 'idle',
  // A cause the person can act on: a key to enter, a connection to check, or another try.
  'lead-request-key-missing': 'you-blocked', 'lead-request-key-unreadable': 'you-blocked', 'lead-request-key-locked': 'you-blocked', 'lead-request-key-refused': 'you-blocked', 'lead-request-rejected': 'you-blocked', 'lead-request-too-long': 'you-blocked',
  'lead-request-provider-error': 'you-blocked', 'lead-request-unreachable': 'you-blocked', 'lead-request-timed-out': 'you-blocked',
  'lead-request-agent-missing': 'you-blocked', 'lead-request-agent-signed-out': 'you-blocked', 'lead-request-agent-limit': 'you-blocked', 'lead-request-agent-breach': 'you-blocked', 'lead-request-agent-failed': 'you-blocked',
  'lead-request-project-closed': 'you-blocked',
} as const satisfies Record<typeof LEAD_MANAGEMENT_REASONS[number], 'you-answer' | 'you-blocked' | 'idle'>

type Row = { readonly kind: LeadStageFacts['kind']; readonly when: (facts: LeadStageFacts) => boolean; readonly stage: LeadStage; readonly reason: string }
export const LEAD_STAGE_TABLE: readonly Row[] = [
  ...(['plan', 'permission-change', 'budget-change', 'branch-ownership', 'waiting'] as const).map(card => ({
    kind: 'lead' as const, when: (facts: LeadStageFacts) => facts.kind === 'lead' && facts.pendingPersonCard === card,
    stage: 'you-answer' as const, reason: `card-${card}`,
  })),
  { kind: 'lead', when: f => f.kind === 'lead' && f.resultReady, stage: 'you-review', reason: 'result-ready' },
  { kind: 'lead', when: f => f.kind === 'lead' && f.workerApproval, stage: 'you-answer', reason: 'worker-approval' },
  { kind: 'lead', when: f => f.kind === 'lead' && f.checkToRun, stage: 'you-answer', reason: 'check-to-run' },
  ...Object.entries(LEAD_WAIT_STAGES).map(([reason, stage]) => ({ kind: 'lead' as const,
    when: (f: LeadStageFacts) => f.kind === 'lead' && f.waitReason === reason, stage, reason: reason.slice(5) })),
  { kind: 'lead', when: f => f.kind === 'lead' && f.state === 'waiting-for-user', stage: 'you-answer', reason: 'waiting-for-user' },
  { kind: 'lead', when: f => f.kind === 'lead' && (f.requestInFlight || ['planning', 'running', 'following'].includes(f.state)), stage: 'working', reason: 'running' },
  { kind: 'lead', when: f => f.kind === 'lead' && f.chatEffectQueued, stage: 'queued', reason: 'chat-effect-queued' },
  { kind: 'lead', when: () => true, stage: 'idle', reason: 'idle' },
  { kind: 'session', when: f => f.kind === 'session' && f.archived, stage: 'idle', reason: 'archived' },
  { kind: 'session', when: f => f.kind === 'session' && f.waiting, stage: 'you-answer', reason: 'worker-approval' },
  { kind: 'session', when: f => f.kind === 'session' && f.unconfirmedSend === true, stage: 'you-blocked', reason: 'queued-send-unconfirmed' },
  { kind: 'session', when: f => f.kind === 'session' && f.failed, stage: 'you-blocked', reason: 'failed' },
  { kind: 'session', when: f => f.kind === 'session' && f.queuePaused, stage: 'you-blocked', reason: 'queue-paused' },
  { kind: 'session', when: f => f.kind === 'session' && f.mergeStopped === true, stage: 'you-blocked', reason: 'merge-stopped' },
  { kind: 'session', when: f => f.kind === 'session' && f.running, stage: 'working', reason: 'running' },
  { kind: 'session', when: f => f.kind === 'session' && f.queued, stage: 'queued', reason: 'send-queued' },
  { kind: 'session', when: f => f.kind === 'session' && f.stopped === true, stage: 'idle', reason: 'stopped' },
  { kind: 'session', when: () => true, stage: 'idle', reason: 'idle' },
  { kind: 'team', when: f => f.kind === 'team' && f.status === 'needs-you', stage: 'you-answer', reason: 'needs-you' },
  { kind: 'team', when: f => f.kind === 'team' && f.status === 'ready', stage: 'you-review', reason: 'result-ready' },
  { kind: 'team', when: f => f.kind === 'team' && f.status === 'stopped' && f.stoppedByPerson === true, stage: 'idle', reason: 'stopped' },
  { kind: 'team', when: f => f.kind === 'team' && f.status === 'stopped', stage: 'you-blocked', reason: 'stopped' },
  { kind: 'team', when: f => f.kind === 'team' && f.prepared && f.status === 'working', stage: 'queued', reason: 'start-queued' },
  { kind: 'team', when: f => f.kind === 'team' && f.status === 'working' && f.quiet === true, stage: 'idle', reason: 'idle' },
  { kind: 'team', when: f => f.kind === 'team' && f.status === 'working', stage: 'working', reason: 'running' },
  { kind: 'team', when: () => true, stage: 'idle', reason: 'idle' },
]

/** Why a chat or a Team waits on the person, as its row says it under the title, by the stage reason the host gave it. */
const WAIT_WORDS: ReadonlyMap<string, string> = new Map([
  ['worker-approval', 'Waits for your approval'],
  ['failed', 'Its last turn failed'],
  ['queue-paused', 'Queued work is paused'],
  ['queued-send-unconfirmed', 'A queued message could not be confirmed'],
  ['merge-stopped', 'The merge you asked for stopped'],
  ['needs-you', 'Waits for your answer'],
  ['stopped', 'Its run stopped'],
])

/** The words for a chat's or a Team's stage reason, or undefined for a reason with none, which is then left unsaid. */
export const workWaitWords = (reason: string | null | undefined): string | undefined => reason ? WAIT_WORDS.get(reason) : undefined

/** A bare stage reason (`worker-approval`), never words: what an older host sent as a chat's detail. */
export const isLeadReasonSlug = (text: string): boolean => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text)

export const leadStage = (facts: LeadStageFacts): { stage: LeadStage; reason: string } => {
  const row = LEAD_STAGE_TABLE.find(row => row.kind === facts.kind && row.when(facts))!
  return { stage: row.stage, reason: row.reason }
}
