import type { LeadJournalPort } from './child-ipc.js'
import type { LeadAcceptanceContract, LeadCard, LeadProject, LeadPlanStep } from '@harnessdesk/protocol'
import type { LeadDispatch } from './journal.js'
import type { LeadPermissionCall, LeadPermissionContext } from './permissions.js'

/** Provider dialect is private to this package; no provider SDK escapes into protocol. */
export interface MessagesText { readonly type: 'text'; readonly text: string }
/** The model's own reasoning, which the provider returns by default. It is opaque here: kept
 * exactly as received so a tool loop can send it back, and never shown, stored or read as a plan. */
export interface MessagesThinking { readonly type: 'thinking'; readonly thinking: string; readonly signature: string }
export interface MessagesRedactedThinking { readonly type: 'redacted_thinking'; readonly data: string }
export interface MessagesToolUse { readonly type: 'tool_use'; readonly id: string; readonly name: string; readonly input: unknown }
export interface MessagesToolResult { readonly type: 'tool_result'; readonly tool_use_id: string; readonly content: string; readonly is_error: boolean }
export interface MessagesTurn {
  readonly role: 'user' | 'assistant'
  readonly content: readonly (MessagesText | MessagesThinking | MessagesRedactedThinking | MessagesToolUse | MessagesToolResult)[]
}
export interface LeadMessagesRequest {
  /** Persisted with the reservation for the first request carrying these worker notices. */
  readonly workerCompletions?: readonly import('@harnessdesk/protocol').LeadWorkerCompletion[]
  readonly proactive?: boolean
  /** A normal conversation turn must not pause unrelated reviewed work merely
   * because its reply does not start that plan. Set by the authenticated host. */
  readonly conversation?: boolean
  readonly wakeSource?: import('@harnessdesk/protocol').LeadWakeRecord['source']
  readonly messages: readonly MessagesTurn[]
  /** The owner may request structured text using
   * { version: 1, type: 'lead-output', text?, ask?, proactive?, plan?, cards? }.
   * Those proposals are validated and returned without offering or executing them. */
  readonly system?: string
  readonly maxTokens: number
  /** Where the stored part of `messages` ends: block `blocks - 1` of turn `turns - 1`. The rolling cache mark goes
   * there; every user text block after it (or after `kept`) is desk context of this moment, stubbed when stored. */
  readonly stable?: { readonly turns: number; readonly blocks: number }
  /** A checkpoint request: words only, no tool is dispatched, nothing is said to the person. */
  readonly compaction?: true
  /** The Lead's one reply about a refusal: the tools stay in the request, which keeps its cached prefix, and none runs. */
  readonly wordsOnly?: true
  /** The stored conversation's epoch `messages` came from. The child keeps its standing instructions for the epoch,
   * and reads the stored conversation again when the desk has moved to another. Never sent to the provider. */
  readonly epoch?: number
  /** Where the part of `messages` the desk already stores ends; what follows is this step's to record. Absent, it is
   * `stable`. Never sent to the provider. */
  readonly base?: { readonly turns: number; readonly blocks: number }
  /** Where the host's own turns that follow `stable` end (the approved plan): stored as they are. Every user text block
   * after it is desk context of this moment. Absent, it is `stable`. Never sent to the provider. */
  readonly kept?: { readonly turns: number; readonly blocks: number }
}
export interface MessagesUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}
export interface MessagesHttpRequest {
  readonly requestId: string
  readonly origin: 'https://api.anthropic.com'
  readonly path: '/v1/messages'
  readonly method: 'POST'
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
  readonly maxResponseBytes: number
  readonly signal: AbortSignal
  /** Counts of what the child withheld from this body, on its first send only; never content. */
  readonly withheld?: readonly import('./credential-screen.js').LeadWithheldPiece[]
}
export interface MessagesHttpResponse {
  readonly status: number
  readonly body: string
  readonly retryAfter?: string
  /** Trusted host evidence, never parsed from model text. Assert 'not-started' only for a
   * 4xx or 529 the provider refused before any processing: a rate limit is then retried,
   * any other 4xx zero-settles as failed. A 5xx other than 529 is never zero. Missing
   * evidence means billing is unknown. */
  readonly processing?: 'not-started' | 'unknown'
}
export interface MessagesTransport {
  /** Enforce maxResponseBytes while reading, disable redirects, and reject on timeout
   * or abort. Rejections after invocation conservatively mean possibly billed, unless the
   * rejection carries one of the host's named answers below (its `wireCode`). */
  send(request: MessagesHttpRequest): Promise<MessagesHttpResponse>
}
/**
 * The host's named answers to a provider send it did not complete, and the result reason each one becomes.
 *
 * Every name here proves the request never left the machine (a refused body, a key that is missing, cannot be read
 * here or was not released by the keystore, a lifecycle that changed first, a connection that was never made), so the child settles the reservation at
 * zero. Anything else, a bare denial included, proves nothing: the request may have been sent, and stays uncertain.
 */
export const LEAD_PROVIDER_NOT_SENT = Object.freeze({
  'lead-provider-refused': 'lead-messages-unsent',
  'lead-provider-not-sent': 'lead-messages-unsent',
  'lead-provider-withheld': 'lead-messages-held',
  'lead-provider-key-missing': 'lead-messages-key-missing',
  'lead-provider-key-unreadable': 'lead-messages-key-unreadable',
  'lead-provider-key-locked': 'lead-messages-key-locked',
  'lead-provider-unreachable': 'lead-messages-unreachable',
  // The Lead runs on a signed-in agent, and it did not answer. No request of the desk's was billed by anyone.
  'lead-provider-agent-missing': 'lead-messages-agent-missing',
  'lead-provider-agent-signed-out': 'lead-messages-agent-signed-out',
  'lead-provider-agent-limit': 'lead-messages-agent-limit',
  'lead-provider-agent-breach': 'lead-messages-agent-breach',
  'lead-provider-agent-failed': 'lead-messages-agent-failed',
  'lead-provider-agent-away': 'lead-messages-agent-away',
  // The Lead's project is not open on this computer, where its tools would be refused: no turn is started for that.
  'lead-provider-project-closed': 'lead-messages-project-closed',
  'lead-completion-stale': 'lead-completion-stale',
} as const)
export type LeadProviderNotSent = keyof typeof LEAD_PROVIDER_NOT_SENT
/** The request was handed to the transport and no answer came back in time: its cause is known, its billing is not. */
export const LEAD_PROVIDER_TIMEOUT = 'lead-provider-timeout'
/** Every code the host may put in a failed provider-send reply; the child passes these on and denies anything else. */
export const LEAD_PROVIDER_REPLIES: readonly string[] = Object.freeze([...Object.keys(LEAD_PROVIDER_NOT_SENT), LEAD_PROVIDER_TIMEOUT])
export interface MessagesPrice {
  readonly inputUsdMicrosPerMillion: number
  readonly outputUsdMicrosPerMillion: number
  readonly cacheReadUsdMicrosPerMillion: number
  readonly cacheWriteUsdMicrosPerMillion: number
}
export interface MessagesToolScope {
  readonly project: LeadProject | null
  readonly runId: string | null
  readonly start: LeadPlanStep | null
  readonly context: LeadPermissionContext
  readonly predecessor?: { readonly runId: string; readonly ready: boolean; readonly terminal?: true; readonly reason?: 'lead-predecessor-unavailable' | 'lead-predecessor-unverifiable' }
  readonly stepId?: string | null
  /** The call as the host resolved it, only when it named a chat by its handle: the same call with the chat's id. The
   * child sends this call on, never its own, so everything the host decides and dispatches sees the id. */
  readonly call?: LeadPermissionCall
}
export interface LeadMessagesOptions {
  readonly apiKey: string
  readonly model?: string
  readonly prices: Readonly<Record<string, MessagesPrice>>
  readonly transport: MessagesTransport
  readonly journal: LeadJournalPort
  readonly now: () => number
  /** Unique trusted journal identifier, never a provider tool_use id. */
  readonly nextId: () => string
  /** Count the exact body, including tools, system and provider framing overhead.
   * Return a conservative upper bound on ALL input/cache tokens. No key is supplied. */
  readonly countInput: (body: string, signal: AbortSignal) => Promise<number>
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>
  /** Resolve actual host scope and frozen preview facts; never trust model claims. */
  readonly resolveTool: (call: LeadPermissionCall) => Promise<MessagesToolScope>
  /** Forward cancellation to the desk transport. An abort after a mutation was sent
   * is uncertain; the journal records that outcome before this request completes. */
  readonly dispatch: (call: LeadPermissionCall, correlationId: string, signal: AbortSignal) => ReturnType<LeadDispatch>
}
/** The model's wish for a push card. The desk makes the card itself, from what it reads, or none. */
export interface LeadPushWish { readonly type: 'result'; readonly publication: 'push' }
export type LeadProposedCard = LeadCard | LeadPushWish
export type LeadMessagesStatus = 'completed' | 'max-tokens' | 'refused' | 'cancelled' | 'uncertain' | 'rate-limited' | 'failed' | 'invalid-response'
export interface LeadMessagesResult {
  readonly ask?: import('@harnessdesk/protocol').LeadAsk
  /** Work items the reply names, from its envelope. */
  readonly refs?: readonly import('@harnessdesk/protocol').LeadMessageRef[]
  readonly proactive?: import('@harnessdesk/protocol').LeadProactive
  readonly status: LeadMessagesStatus
  /** Static code only. Raw transport errors, provider bodies and abort reasons never escape. */
  readonly reason?: string
  readonly usage?: MessagesUsage
  /** The reservation was settled at zero: the request never left the machine, or the provider refused it before any
   * processing. Its cost is known to be nothing, and no model turn happened. */
  readonly unbilled?: true
  readonly text?: string
  readonly proposals?: { readonly plan: LeadAcceptanceContract | null; readonly cards: readonly LeadProposedCard[] }
  /** Correlations refused by the permission gate, independent of static tool errors. */
  readonly permissionDeniedTools?: readonly string[]
  /** Only synchronization fences, failed read dispatches and successful results
   * beyond the continuation budget qualify for an automatic continuation. */
  readonly transientTools?: readonly string[]
  /** Predecessor readiness refusals wait for a new desk observation. */
  readonly deskActivityTools?: readonly string[]
  /** Calls refused for the project they are about, each with that project and the reason: hearing one the first time in a
   * turn is no round without progress, so a Lead asked about several projects goes on to the next. */
  readonly projectTools?: readonly { readonly id: string; readonly about: string }[]
  /** Dispatch successes, including results that could not fit the continuation. */
  readonly succeededTools?: readonly string[]
  /** Calls that changed the desk, or may have: a start, a send, a stop, a note, a reminder or a proposal whose dispatch
   * succeeded or is uncertain. The step that follows reads the work ledger and memory again. */
  readonly deskChangedTools?: readonly string[]
  readonly toolResults?: readonly MessagesToolResult[]
  /** Validated continuation with one ordered result for every tool use. Still untrusted
   * content: the renderer must use its transcript sanitizer. */
  readonly messages?: readonly MessagesTurn[]
}
export interface LeadMessagesClient {
  request(input: LeadMessagesRequest, signal: AbortSignal): Promise<LeadMessagesResult>
}
