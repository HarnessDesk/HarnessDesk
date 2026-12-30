/** These waits need a changed request, configuration or explicit person action.
 * Repeating the same continuation cannot repair them; clients keep the composer available. */
export const LEAD_SETUP_WAITS = [
  'lead-chat-effect-uncertain', 'lead-plan-unseatable', 'lead-plan-not-independent', 'lead-plan-refused',
  'lead-card-too-large', 'lead-start-binding-failed', 'lead-result-revisions-exhausted',
  // The child stopped the same way twice with nothing completed between: Resume would repeat the same step (#2085).
  'lead-child-exited-again',
  ...['lead-request-unsent', 'lead-request-unsent-again', 'lead-request-withheld', 'lead-request-held', 'lead-request-held-again'] as const,
  // The model key is missing, unreadable here or refused: the same request fails the same way until the key is fixed.
  ...['lead-request-key-missing', 'lead-request-key-unreadable', 'lead-request-key-refused'] as const,
  // No agent can answer until the person signs in to one or chooses another.
  ...['lead-request-agent-missing', 'lead-request-agent-breach'] as const,
  // Only the person opening the folder ends it.
  'lead-request-project-closed',
] as const

/** Waits only a new model key ends. A surface offers the way to Settings › Lead in place of Resume. */
export const LEAD_KEY_WAITS = ['lead-request-key-missing', 'lead-request-key-unreadable', 'lead-request-key-refused'] as const
export const leadWaitNeedsKey = (reason: string | null | undefined): boolean =>
  (LEAD_KEY_WAITS as readonly (string | null | undefined)[]).includes(reason)

/** Waits only a signed-in agent ends: Settings › Lead is where the person signs in to one or chooses another. */
export const LEAD_AGENT_WAITS = ['lead-request-agent-missing', 'lead-request-agent-breach'] as const
export const leadWaitNeedsAgent = (reason: string | null | undefined): boolean =>
  (LEAD_AGENT_WAITS as readonly (string | null | undefined)[]).includes(reason)

/** Waits for what ran the Lead: its key, or its agent. They are over when another one runs it, whatever became of the one before. */
export const LEAD_RUNNER_WAITS = [...LEAD_KEY_WAITS, 'lead-request-key-locked', ...LEAD_AGENT_WAITS, 'lead-request-agent-signed-out', 'lead-request-agent-limit'] as const
export const leadWaitForRunner = (reason: string | null | undefined): boolean =>
  (LEAD_RUNNER_WAITS as readonly (string | null | undefined)[]).includes(reason)

/** The desk refused the request before it was sent, so no reply is owed. A surface says the
 * request was not sent, and why, rather than that the Lead is waiting on the person. */
export const LEAD_UNSENT_WAITS = ['lead-request-unsent', 'lead-request-unsent-again', 'lead-request-withheld', 'lead-request-held', 'lead-request-held-again'] as const
export const leadWaitUnsent = (reason: string | null | undefined): boolean =>
  (LEAD_UNSENT_WAITS as readonly (string | null | undefined)[]).includes(reason)

export const leadWaitNeedsChange = (reason: string | null | undefined): boolean =>
  (LEAD_SETUP_WAITS as readonly (string | null | undefined)[]).includes(reason)

/** A Lead request that did not complete, as each surface names it. `{label}` is the Lead's name. These are the request
 * waits a person reads as a failure of the request, not as the Lead waiting on them; a cancelled request is neither.
 * A sentence says what happened and what to do, never what the try cost: Usage says that. */
export const LEAD_REQUEST_FAILURE_TEXT = {
  'lead-request-refused': '{label} could not send its request. Sending a message tries again.',
  'lead-request-rate-limited': 'The model service is limiting requests, and {label} stopped retrying. Try again in a few minutes.',
  'lead-request-failed': 'The request was interrupted. Sending a message also continues.',
  'lead-request-max-tokens': 'The request reached its response limit.',
  'lead-request-invalid-response': 'The provider returned an unreadable response.',
  // Handed to the model service with no answer the desk could settle: the ledger counts the whole amount held for it.
  'lead-request-uncertain': "The request was interrupted before an answer came back. Try again.",
  'lead-request-unsent': "This computer did not send {label}'s last request. Sending a message tries again.",
  'lead-request-unsent-again': "This computer again did not send {label}'s request. This computer's log names the check that stopped it. Sending a message tries again.",
  'lead-request-held': "This computer held back {label}'s last request because part of the conversation looked like a password, key or token. Sending a message tries again.",
  'lead-request-held-again': "This computer held back {label}'s request again because part of the conversation still looks like a password, key or token. This computer's log names the request.",
  'lead-request-withheld': "{label}'s instructions, memory or rules look like they hold a password, key or token, so this computer did not send its request. Remove it from {label}'s memory or rules, then send a message.",
  // One cause, one sentence, and what to do. The words name no provider: a surface that shows one takes it from data.
  'lead-request-key-missing': '{label} has no model key, so nothing was sent. Add a model key in Settings › Lead.',
  'lead-request-key-unreadable': "This computer can't read the saved model key, so nothing was sent. Enter it again in Settings › Lead.",
  // The keystore would not hand the key over just now (locked, or asleep): the key itself may be fine, so this one may be tried again.
  'lead-request-key-locked': "The computer's keychain did not release the model key, so nothing was sent. Unlock the computer and try again.",
  'lead-request-key-refused': 'The model service refused the saved model key. Enter a working key in Settings › Lead.',
  'lead-request-rejected': "The model service refused {label}'s request. Try again, or send it in other words.",
  'lead-request-too-long': "The conversation is too long for the model. Summarise it from {label}'s menu, or start a new request.",
  // A server error can follow a request the model service ran, so the ledger never counts it as free.
  'lead-request-provider-error': "The model service had an error. Try again.",
  'lead-request-unreachable': "This computer couldn't reach the model service, so nothing was sent. Check the connection, then try again.",
  'lead-request-timed-out': "The model service took too long to answer. Try again.",
  'lead-request-agent-missing': 'No signed-in agent here can run {label}. Sign in to one in Settings › Lead.',
  'lead-request-agent-signed-out': 'The agent that runs {label} is signed out. Sign in to it on this computer, then try again.',
  'lead-request-agent-limit': 'The agent that runs {label} has used up its allowance. Try again later, or choose another agent in Settings › Lead.',
  'lead-request-agent-breach': 'The agent that runs {label} tried to do something other than manage, so this computer stopped it. Choose another agent in Settings › Lead.',
  'lead-request-agent-failed': 'The agent that runs {label} stopped before it answered. Try again.',
  'lead-request-agent-away': 'Nobody was here, so {label} did not go on by itself. Send a message to go on.',
  'lead-request-project-closed': "{label}'s project folder needs to be opened again on this computer.",
} as const
export type LeadRequestFailureReason = keyof typeof LEAD_REQUEST_FAILURE_TEXT
/**
 * What a thread keeps of a request that did not complete, once the conversation has moved on: the fact, without the
 * way out a live notice offers. Every failure sentence opens with what happened and follows with what to do.
 */
export const leadFailureRecord = (detail: string): string => /^.*?[.!?](?=\s|$)/.exec(detail.trim())?.[0] ?? detail.trim()
/**
 * What a thread keeps of a stop, once the conversation has moved on: one plain line that says what stopped. The line is
 * written when the thread moves on, so it carries the stop's own time (`LeadMessage.at`), not the time it was written.
 */
export const LEAD_STOP_RECORD = {
  cancelled: 'This goal was stopped.',
  budget: 'Stopped at the spending limit.',
  rounds: 'Stopped at the round limit.',
  'unknown-spend': 'Stopped because the desk could not verify that the goal could continue.',
  'connection-lost': 'Stopped when the connection to the workers was lost.',
  recovery: 'Stopped, because the work could not be recovered.',
  error: 'Stopped by an error.',
  deadline: 'Stopped at the deadline.',
} as const satisfies Record<import('./lead.js').LeadStopReason, string>
export const LEAD_REQUEST_FAILURES = Object.keys(LEAD_REQUEST_FAILURE_TEXT) as readonly LeadRequestFailureReason[]
/** What the person does first, when trying again cannot work: `model-key` is Settings › Lead, where the key is entered;
 * `agent` is the same page, where an agent is signed in or chosen. */
export const LEAD_REQUEST_FIXES = ['model-key', 'agent'] as const
export type LeadRequestFix = typeof LEAD_REQUEST_FIXES[number]
/** Why the Lead's last request did not complete: a reason code and the plain sentence a surface shows for it. `fix` is
 * present only when the person must change something before another try can work; a surface then offers that in place
 * of Resume. A reader that does not know a reason shows `detail`, and one that does not know `fix` offers nothing. */
export interface LeadRequestFailure {
  readonly reason: LeadRequestFailureReason; readonly detail: string; readonly fix?: LeadRequestFix
  /** The kind of cause, when the reason has one (`LEAD_REQUEST_CAUSES`). */
  readonly cause?: LeadRequestCause
  /** Milliseconds since 1970 when the wait ends; only with `lead-request-rate-limited` and `lead-request-agent-limit`, and
   * only when the service or the agent named one. `detail` already says how long; a surface may show the clock time. */
  readonly retryAt?: number
  /** When the request failed, epoch ms: when the desk recorded the wait. Absent when that record carried no time. */
  readonly at?: number
}
/**
 * The kind of cause, for a surface that words or marks a failure by kind without knowing every reason: `auth` is the
 * model key (missing, unreadable here or refused), `network` a connection never made, `provider` an error at the model
 * service, `timeout` no answer in time, `rate-limit` the service limiting requests, `request` a request the service
 * would not take. A failure outside these (not sent by the desk's own checks, interrupted, cancelled) carries none, and
 * so does an agent that is missing or signed out: a phone from before agents ran the Lead reads `auth` as "needs a
 * model key", and would send the person to look for one.
 */
export const LEAD_REQUEST_CAUSES = ['auth', 'network', 'provider', 'timeout', 'rate-limit', 'request'] as const
export type LeadRequestCause = typeof LEAD_REQUEST_CAUSES[number]
const REQUEST_CAUSES: Readonly<Partial<Record<LeadRequestFailureReason, LeadRequestCause>>> = {
  'lead-request-key-missing': 'auth', 'lead-request-key-unreadable': 'auth', 'lead-request-key-locked': 'auth', 'lead-request-key-refused': 'auth',
  'lead-request-unreachable': 'network', 'lead-request-provider-error': 'provider', 'lead-request-timed-out': 'timeout',
  'lead-request-agent-limit': 'rate-limit', 'lead-request-agent-failed': 'provider',
  'lead-request-rate-limited': 'rate-limit', 'lead-request-rejected': 'request', 'lead-request-too-long': 'request',
}
/** What the host knows about a rate limit it gave up on: when the wait the model service asked for ends, and how long
 * that wait was when it was asked. Both absent when the service named no wait. */
export interface LeadRateLimitFacts { readonly retryAt: number; readonly waitMs: number }
/** A wait in the words a person says: `45 seconds`, `2 minutes`, `3 hours`. */
export const leadWaitWords = (ms: number): string => {
  const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`
  const seconds = Math.max(1, Math.ceil(ms / 1000))
  if (seconds < 90) return count(seconds, 'second')
  const minutes = Math.ceil(seconds / 60)
  return minutes < 90 ? count(minutes, 'minute') : count(Math.ceil(minutes / 60), 'hour')
}
/** The rate-limit sentence when the model service said how long to wait. */
export const LEAD_RATE_LIMIT_WAIT_TEXT = 'The model service is limiting requests and asked for a wait of about {wait}, so {label} stopped. Try again after that.'
/** The same for an agent whose allowance ran out and that said when it has room again. */
export const LEAD_AGENT_LIMIT_WAIT_TEXT = 'The agent that runs {label} has used up its allowance. It has room again in about {wait}.'
/** Why a message was not taken, in words, for a client that knows no code for it. */
export const LEAD_AGENT_REFUSAL_TEXT: Readonly<Record<string, string>> = {
  'lead-agent-missing': 'No signed-in agent on your computer can answer. Sign in to one there, in Settings › Lead.',
  'lead-agent-signed-out': 'The agent that answers is signed out. Sign in to it on your computer, then send this again.',
  'lead-agent-stopped': 'Your computer stopped the agent that answers, because it tried to do more than manage. Choose another one there, in Settings › Lead.',
  'lead-project-closed': 'The project folder needs to be opened again on your computer. Then send this again.',
}
export const leadRequestFailure = (reason: string | null | undefined, label: string, rateLimit?: LeadRateLimitFacts | null): LeadRequestFailure | null => {
  if (!reason || !Object.hasOwn(LEAD_REQUEST_FAILURE_TEXT, reason)) return null
  const limited = reason === 'lead-request-agent-limit'
  const waited = (limited || reason === 'lead-request-rate-limited') && rateLimit ? rateLimit : null
  const text = waited ? (limited ? LEAD_AGENT_LIMIT_WAIT_TEXT : LEAD_RATE_LIMIT_WAIT_TEXT).replace('{wait}', leadWaitWords(waited.waitMs)) : LEAD_REQUEST_FAILURE_TEXT[reason as LeadRequestFailureReason]
  const cause = REQUEST_CAUSES[reason as LeadRequestFailureReason]
  return { reason: reason as LeadRequestFailureReason, detail: text.replace(/\{label\}/g, label),
    ...(cause ? { cause } : {}), ...(leadWaitNeedsKey(reason) ? { fix: 'model-key' as const } : leadWaitNeedsAgent(reason) ? { fix: 'agent' as const } : {}), ...(waited ? { retryAt: waited.retryAt } : {}) }
}
