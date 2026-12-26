import { randomUUID } from 'node:crypto'
import { LEAD_LIMITS, LEAD_STEP_REPLYING, LEAD_STEP_THINKING, LEAD_STEP_WORKING, leadRateLimitStep, leadStepWords, type LeadAcceptanceContract, type LeadRateLimitFacts, type LeadPermissionPolicy, type LeadProject, type LeadControlRefusal, type LeadPresence } from '@harnessdesk/protocol'
import type { LeadAcceptanceEvidence, LeadJournal, LeadMessagesRequest, LeadMessagesResult, LeadPermissionCall, LeadResolvedTool, LeadSeatChoices, MessagesPrice, MessagesUsage, MessagesTransport, MessagesHttpResponse, LeadWithheldPiece } from '@harnessdesk/lead'
import { LEAD_MESSAGES_DEFAULTS, LEAD_PROVIDER_TIMEOUT, leadRateLimitWait, leadRememberLines, leadRetryAfterMs, parseLeadMessagesBody, resolveLeadChatCall, LeadProjectUnknownError, type LeadProviderNotSent } from '@harnessdesk/lead'
import { LEAD_SEND_DEADLINE_MS, LeadSupervisor, chooseLeadRuntime, hostLeadRuntime, type LeadRuntime, type LeadRuntimeProber, type LeadSupervisorOptions } from '@harnessdesk/lead/supervisor'
import { leadKeyProblem, type CredentialBroker } from '../credentials.js'
import type { ClientDoor } from '../client-door.js'
import type { LeadAdmission } from './admission.js'
import type { LeadManagerStanding } from './manager.js'
import { leadProviderProcessing, leadProviderTransport } from './provider-transport.js'
import { loadLeadProjectPolicy } from './project-policy.js'
import { admitLeadCard } from './projection.js'
import { leadContainsSecret, leadMessagesContainSecret } from './secrets.js'

const publicRefusal = (wireCode: LeadControlRefusal) => Object.assign(new Error(wireCode), { wireCode })
/** The check that kept a request on this machine: its shape, its size against the body or the reservation, its model or
 * reply allowance, or credential-shaped text. A code only — the host log never carries the body. */
export type LeadRequestGuard = 'shape' | 'size' | 'model' | 'max-tokens' | 'credential' | 'worker-completion'
export interface LeadRequestRefusal { readonly requestId: string; readonly guard: LeadRequestGuard; readonly bodyBytes: number; readonly reservedTokens: number | null }
/** A request the child built with parts withheld: where and how many, by kind. Like a refusal, it never carries content. */
export interface LeadRequestWithheld { readonly requestId: string; readonly bodyBytes: number; readonly reservedTokens: number; readonly withheld: readonly LeadWithheldPiece[] }
const refusedBy = (guard: LeadRequestGuard) => Object.assign(new Error('lead-provider-refused'), { leadRequestGuard: guard })
/**
 * One Lead request that failed, for the host log: how far it got and why, as static names. `before-send` is a request
 * this host never handed to the transport, `transport` one handed over with no usable answer, `provider` one the model
 * service answered with an error. `spent` is `nothing` when the host can
 * prove the request never left or was refused before any processing, and `unknown` otherwise. Never the key, the body
 * or a provider's words.
 */
export type LeadRequestStage = 'before-send' | 'transport' | 'provider'
export interface LeadRequestFailed { readonly requestId: string; readonly stage: LeadRequestStage; readonly reason: string; readonly spent: 'nothing' | 'unknown'; readonly status?: number }
/** How many tries, over at least how long, before a keystore that keeps refusing a key is read as a key to enter again. */
export const LEAD_KEY_LOCKED_TRIES = 3, LEAD_KEY_LOCKED_MS = 60_000
/** A provider send that failed for a cause this host can name. The message stays the one bare code a caller may see. */
const sendFailed = (code: string) => Object.assign(new Error('lead-provider-failed'), { leadFailure: code })
/** Causes that stop a send before the transport without touching its reservation: the child settles it at zero. */
const NOT_SENT: Readonly<Record<string, LeadProviderNotSent>> = Object.freeze({
  'lead-key-missing': 'lead-provider-key-missing', 'lead-key-unreadable': 'lead-provider-key-unreadable', 'lead-key-locked': 'lead-provider-key-locked', 'lead-key-unavailable': 'lead-provider-not-sent',
  'lead-lifecycle-changed': 'lead-provider-not-sent', 'lead-closed': 'lead-provider-not-sent', 'lead-disabled': 'lead-provider-not-sent',
  'lead-agent-missing': 'lead-provider-agent-missing', 'lead-agent-signed-out': 'lead-provider-agent-signed-out', 'lead-agent-limit': 'lead-provider-agent-limit',
  'lead-agent-breach': 'lead-provider-agent-breach', 'lead-agent-failed': 'lead-provider-agent-failed', 'lead-agent-away': 'lead-provider-agent-away',
  'lead-cleanup-pending': 'lead-provider-not-sent', 'lead-send-cancelled': 'lead-provider-not-sent', 'lead-provider-unreachable': 'lead-provider-unreachable',
})
const failureCode = (error: unknown): string => {
  const named = (error as { leadFailure?: unknown } | null)?.leadFailure, message = (error as { message?: unknown } | null)?.message
  return typeof named === 'string' ? named : typeof message === 'string' && /^lead-[a-z-]{1,60}$/.test(message) ? message : 'lead-provider-failed'
}

export interface LeadProcess {
  readonly live: boolean
  ensure(): Promise<void>
  send(input: LeadMessagesRequest): Promise<LeadMessagesResult>
  stop(reason?: string): Promise<void>
  ownershipWithdrawn(runId: string): void
  evidenceChanged?(): void
  holdMentionExit?(): LeadMentionHold | null
  releaseMentionExitForPerson?(guard: () => boolean): void
}
export interface LeadMentionHold {
  readonly done: Promise<void>
  resolve(policy: 'ordinary' | 'one-shot'): void
  authorizeStop(): void
  requestStop(): void
}
/** A signed-in agent answers in place of the model key (`LeadManager`). */
export interface LeadServiceAgents {
  /** Whether the Lead runs on an agent now. Asked when its child starts, and held for that child. */
  readonly active: () => Promise<boolean>
  readonly standing: () => Promise<LeadManagerStanding>
  readonly transport: MessagesTransport & { reset(): Promise<void> }
}
/** An agent takes as long as a person at work takes: the wait ends when it goes quiet (`LeadAgentTransport`), and this
 * is only the outer bound, so a hung desk still ends. */
const AGENT_SEND_MS = 10 * 60_000, AGENT_STEP_MS = AGENT_SEND_MS + 60_000
const FREE: MessagesPrice = Object.freeze({ inputUsdMicrosPerMillion: 0, outputUsdMicrosPerMillion: 0, cacheReadUsdMicrosPerMillion: 0, cacheWriteUsdMicrosPerMillion: 0 })
/** The stored key's standing, or `agent` when a signed-in agent answers: a reader that knows only about keys then finds nothing missing. */
export type LeadServiceStatus = Awaited<ReturnType<CredentialBroker['leadStatus']>> & {
  readonly unavailable?: 'runtime'; readonly unavailableReason?: string; readonly agent?: LeadManagerStanding }
export interface LeadServiceOptions {
  readonly agents?: LeadServiceAgents
  /** The host may fence admission while a feature transition needs repair. */
  readonly available?: () => boolean
  /** Read the committed board and the current plan again at the provider boundary. */
  readonly currentWorkerCompletions?: (notices: readonly import('@harnessdesk/protocol').LeadWorkerCompletion[]) => boolean
  /** The runtimes the child may run on, in order of preference; absent is this host's own. */
  readonly runtimes?: readonly LeadRuntime[]
  /** Test seam for the capability probe; absent is the real, cached one. */
  readonly probeRuntime?: LeadRuntimeProber
  /** Told once, the first time no runtime passes the probe, so the host can log why. */
  readonly onRuntimeUnavailable?: (reason: string) => void
  /** Told once for each request refused before it was sent: which check, the request id and the sizes, never content. */
  readonly onRequestRefused?: (refusal: LeadRequestRefusal) => void
  /** Told once for each request that failed any other way: the stage it reached and a reason code, never content. */
  readonly onRequestFailed?: (failure: LeadRequestFailed) => void
  /** Test seam for the clock that spaces out repeated keystore failures. */
  readonly now?: () => number
  readonly onRequestWithheld?: (report: LeadRequestWithheld) => void
  readonly journal: LeadJournal
  readonly project: LeadProject
  readonly broker: Pick<CredentialBroker, 'leadStatus' | 'resolveLead' | 'storeLead' | 'deleteLead'>
  readonly messagesTransport?: MessagesTransport
  readonly model?: string
  /** The seats a plan's assignments may name, which the model is told. The host that composes this service
   * supplies them from its own configuration; absent means the desk offers none and the model says so. */
  readonly seats?: LeadSeatChoices
  readonly prices: Readonly<Record<string, MessagesPrice>>
  readonly resolveTool: (call: LeadPermissionCall) => Promise<LeadResolvedTool>
  /** Which of the person's projects a call is about, and the call with that project as its folder; null for a name no open
   * project has. Absent, every call is about the selected one. */
  readonly target?: (call: LeadPermissionCall) => Promise<{ readonly project: LeadProject; readonly call: LeadPermissionCall } | null>
  readonly freezePlan: (proposal: LeadAcceptanceContract) => Promise<LeadAcceptanceContract>
  readonly readEvidence: (runId: string, read: (call: LeadPermissionCall) => Promise<unknown>) => Promise<LeadAcceptanceEvidence>
  readonly register: () => { readonly admission: LeadAdmission; close(): void }
  readonly childStarted: () => () => void
  readonly recover: () => Promise<void>
  readonly openDoor: (admission: LeadAdmission) => Promise<ClientDoor | null>
  readonly stopOwned: (reason: string) => Promise<void>
  readonly createSupervisor?: (options: LeadSupervisorOptions) => LeadProcess
  /** Revoke delegated recovery immediately; desk shutdown preserves durable waits. */
  readonly onManagementStopped?: (reason: string) => void
  /** The Lead's checks between model turns, as the child reports them. */
  readonly onPresence?: (presence: LeadPresence) => void
  /** Lines a reply offered to keep: each is a memory proposal, scanned before it reaches the person's inbox. */
  readonly onRemember?: (lines: readonly string[]) => void
  /** The host's stored conversation: what each step adds, and the conversation again after a compaction. */
  readonly recordContext?: LeadSupervisorOptions['recordContext']
  readonly readContext?: LeadSupervisorOptions['readContext']
  readonly readMemoryStatus?: LeadSupervisorOptions['readMemoryStatus']
  readonly mayWake?: LeadSupervisorOptions['mayWake']
  readonly compactContext?: LeadSupervisorOptions['compactContext']
  /** Where the child failed and its code, for the host log; never content. */
  readonly onFailure?: LeadSupervisorOptions['onFailure']
}
/** The host owns this lifecycle and its only journal writer. This service never
 * stores a plaintext key: resolution is transient and host-only.
 * Lifecycle operations serialize; a long model send does not hold that queue. */
export class LeadService {
  readonly #supervisor: LeadProcess
  #publicProjection: { revision: number; generation: number; clean: true } | null = null
  #publicScans: Promise<void> = Promise.resolve()
  #enabled = false
  #requestInFlight = false
  readonly #activeTools = new Map<symbol, LeadPermissionCall['method']>()
  get activeTool(): LeadPermissionCall['method'] | null { return [...this.#activeTools.values()].at(-1) ?? null }
  // The step the live line names: thinking until a desk call has words, then that call's words until the next one,
  // then the reply. Calls take milliseconds; between them the model is reading what the last one returned.
  #step: string | null = null
  /** The current step in plain words while a request runs; null when none does. */
  get step(): string | null { return this.#requestInFlight ? this.#step ?? LEAD_STEP_THINKING : null }
  // The step is the wait the model service asked for, until the request is sent again.
  #rateLimitStep = false
  // How many rate-limit answers each open request has had, so the host knows the one the child gives up on.
  readonly #rateLimited = new Map<string, number>()
  #rateLimit: LeadRateLimitFacts | null = null
  /** The wait the model service asked for when the Lead last gave up on a rate limit, until a request is answered. */
  get rateLimit(): LeadRateLimitFacts | null { return this.#rateLimit }
  #requestFailed(failure: LeadRequestFailed): void {
    try { this.options.onRequestFailed?.(failure) } catch { /* A log never owns the request. */ }
  }
  /**
   * Tries that met a keystore that would not release a key this process has never read: how many, and when the first
   * was. One failure says nothing (a locked keystore after sleep throws once and then works), so the person is told to
   * unlock and try again. Three tries over a minute or more, each the person's own send or Resume or a request made
   * for them, are a keystore that will not give this key up: only then is the key called unreadable and entering it
   * again offered. A read of the window never counts, and any success, or a new key, starts over.
   */
  #keyLocked: { readonly attempts: number; readonly firstAt: number } | null = null
  #keyLockedAttempt(): void {
    const now = (this.options.now ?? Date.now)()
    this.#keyLocked = this.#keyLocked ? { attempts: this.#keyLocked.attempts + 1, firstAt: this.#keyLocked.firstAt } : { attempts: 1, firstAt: now }
  }
  /** The stored key's standing as every caller here reads it, with a keystore that keeps failing read as unreadable. */
  async #keyStatus(attempt: boolean) {
    const status = await this.options.broker.leadStatus('anthropic')
    if (!status.locked) { this.#keyLocked = null; return status }
    if (attempt) this.#keyLockedAttempt()
    const tried = this.#keyLocked
    if (!tried || tried.attempts < LEAD_KEY_LOCKED_TRIES || (this.options.now ?? Date.now)() - tried.firstAt < LEAD_KEY_LOCKED_MS) return status
    const { locked: _locked, ...rest } = status
    return { ...rest, readable: false }
  }
  get requestInFlight(): boolean { return this.#requestInFlight }
  /** Host dispatches, including accepted queued work, must observe lifecycle revocation immediately. */
  get managementAvailable(): boolean { return this.options.available?.() !== false && this.#enabled && !this.#closed && !this.#changingKeys && !this.#cleanupFailed }
  holdMentionExit(): LeadMentionHold | null {
    if (!this.managementAvailable || this.#exiting) return null
    return this.#supervisor.holdMentionExit?.() ?? null
  }
  #activity(busy: boolean): void {
    const next = busy && !this.#closed
    if (this.#requestInFlight === next) return
    this.#requestInFlight = next
    this.#step = null; this.#rateLimitStep = false
    if (!next) this.#activeTools.clear()
    // Activity outlives an individual send response; give its projection a fresh
    // revision without deriving liveness from durable billing reservations.
    void this.options.journal.settingsChanged().catch(() => {})
  }
  #closed = false
  #closing: Promise<void> | null = null
  #generation = 0
  #changingKeys = 0
  #idleChange = false
  readonly #providerSends = new Set<string>()
  readonly #reservedHere = new Set<string>()
  // Requests this host handed to the transport in this lifetime. One reserved here and never handed over was never
  // sent: recovery settles it at zero instead of writing its reservation off.
  readonly #handed = new Set<string>()
  // Final admission is synchronous; the journal's durable settlement may still
  // be queued when the next child frame arrives. Request ids cannot be reused.
  readonly #providerFinalized = new Set<string>()
  // Absent means no send in this lifetime; null means unproven billing. Never erase
  // ambiguity with a later retry's usage or an unprocessed response.
  readonly #providerUsage = new Map<string, MessagesUsage | null>()
  #cleanupFailed = false
  /** What the current child runs on: an agent, or null for the key. The stand-in key is compared as a key would be and opens nothing. */
  #agentRun: { readonly standIn: string } | null = null
  get #model(): string { return this.options.model ?? LEAD_MESSAGES_DEFAULTS.model }
  /** An agent's requests are on the person's own plan, so the desk's ledger counts them at nothing. */
  get #prices(): Readonly<Record<string, MessagesPrice>> { return this.#agentRun ? { [this.#model]: FREE } : this.options.prices }
  #runtimeReported = false
  #tail: Promise<unknown> = Promise.resolve()
  #registration: ReturnType<LeadServiceOptions['register']> | null = null
  #door: ClientDoor | null = null
  #endLive: (() => void) | null = null
  #policy: LeadPermissionPolicy | null = null
  #exiting: Promise<void> | null = null
  /** The logged failure that stopped the current child, and the last unexpected exit it led to, until a request
   * comes back, the Lead is switched off or on, or the key changes. */
  #stoppedBy: { readonly stage: string; readonly code: string } | null = null
  #lastExit: string | null = null
  constructor(private readonly options: LeadServiceOptions) {
    this.#supervisor = (options.createSupervisor ?? (settings => new LeadSupervisor(settings)))({
      ...(options.runtimes === undefined ? {} : { runtimes: options.runtimes }),
      ...(options.probeRuntime === undefined ? {} : { probeRuntime: options.probeRuntime }),
      ...(options.agents ? { sendDeadlineMs: () => this.#agentRun ? AGENT_STEP_MS : LEAD_SEND_DEADLINE_MS } : {}),
      journal: options.journal,
      bootstrap: async (signal?: AbortSignal) => {
        this.#assertOpen()
        const checkStartup = () => { if (signal?.aborted) throw new Error('lead-start-cancelled') }
        checkStartup()
        const generation = this.#generation
        const desk = options.journal.state.policy
        if (!desk) throw new Error('lead-policy-unavailable')
        this.#policy = await loadLeadProjectPolicy(options.project.path, desk)
        checkStartup()
        this.#registration = options.register()
        try {
          await this.#recoverRequests()
          await options.recover()
          checkStartup()
          this.#door = await options.openDoor(this.#registration.admission)
          if (!this.#door) throw new Error('lead-client-unavailable')
          this.#agentRun = await options.agents?.active() ? { standIn: `agent-${randomUUID()}` } : null
          const key = this.#agentRun?.standIn ?? await options.broker.resolveLead('anthropic')
          checkStartup()
          this.#assertOpen()
          if (generation !== this.#generation) throw new Error('lead-lifecycle-changed')
          return { key, descriptor: this.#door.descriptor,
            project: options.project, prices: this.#prices, ...(options.model === undefined ? {} : { model: options.model }), projectPolicy: this.#policy,
            ...(options.seats ? { seats: options.seats } : {}) }
        } catch (error) { await this.#release(); throw error }
      },
      onActivity: busy => this.#activity(busy),
      onReplying: () => {
        if (!this.#requestInFlight) return
        this.#step = LEAD_STEP_REPLYING
        void options.journal.settingsChanged().catch(() => {})
      },
      onToolActivity: method => {
        const key = Symbol()
        this.#activeTools.set(key, method)
        this.#step = leadStepWords(method) ?? LEAD_STEP_WORKING
        void options.journal.settingsChanged().catch(() => {})
        return () => {
          if (this.#activeTools.delete(key)) void options.journal.settingsChanged().catch(() => {})
        }
      },
      ...(options.onPresence ? { onPresence: options.onPresence } : {}),
      admitCardOffer: card => admitLeadCard(options.journal.state, card, options.project, options.model ?? LEAD_MESSAGES_DEFAULTS.model),
      // What the model says is written for the person to read, so it gets the scan every other public text gets.
      admitReply: async text => {
        await this.assertPublic(text)
        const lines = leadRememberLines(text)
        if (lines.length) options.onRemember?.(lines)
      },
      admitBudgetEvent: event => {
        if (event.type === 'reserve') {
          if (event.workerCompletions && !options.currentWorkerCompletions?.(event.workerCompletions)) throw refusedBy('worker-completion')
          const model = this.#model, prices = this.#prices, price = prices[model]
          if (!Object.hasOwn(prices, model) || !price ||
            event.inputUsdMicrosPerMillion !== price.inputUsdMicrosPerMillion || event.outputUsdMicrosPerMillion !== price.outputUsdMicrosPerMillion ||
            event.cacheReadUsdMicrosPerMillion !== price.cacheReadUsdMicrosPerMillion || event.cacheWriteUsdMicrosPerMillion !== price.cacheWriteUsdMicrosPerMillion) throw new Error('lead-budget-price')
          if (options.journal.state.budget?.requests.some(request => request.reservation.requestId === event.requestId) ||
            options.journal.state.budget?.settled.some(item => item.id === event.requestId)) throw new Error('lead-budget-request')
        } else if (event.type === 'settle') {
          const recorded = this.#providerUsage.get(event.requestId)
          if (event.workerCompletionsUnsent && this.#providerUsage.has(event.requestId)) throw new Error('lead-completion-receipt')
          if (!this.#reservedHere.has(event.requestId) || options.journal.state.budget?.requests.some(request => request.reservation.requestId === event.requestId && request.uncertain) ||
            this.#providerSends.has(event.requestId) || recorded === null ||
            event.inputTokens !== (recorded?.inputTokens ?? 0) || event.outputTokens !== (recorded?.outputTokens ?? 0) ||
            (event.cacheReadTokens ?? 0) !== (recorded?.cacheReadTokens ?? 0) || (event.cacheWriteTokens ?? 0) !== (recorded?.cacheWriteTokens ?? 0)) throw new Error('lead-budget-usage')
          this.#providerFinalized.add(event.requestId)
          this.#providerUsage.delete(event.requestId)
        } else if (event.type === 'write-off') {
          this.#providerFinalized.add(event.requestId)
          this.#providerUsage.delete(event.requestId)
        }
      },
      committedBudgetEvent: event => {
        if (event.type === 'reserve') this.#reservedHere.add(event.requestId)
        else if (event.type === 'settle' || event.type === 'write-off') { this.#reservedHere.delete(event.requestId); this.#handed.delete(event.requestId); this.#rateLimited.delete(event.requestId) }
      },
      providerSend: async (requestId, body, signal, withheld) => {
        let admitted = false, reservedTokens: number | null = null
        // How far this send got. Nothing has left the machine before `transport`.
        let stage: LeadRequestStage = 'before-send'
        const bodyBytes = Buffer.byteLength(body)
        const logId = /^[A-Za-z0-9._:/-]{1,100}$/.test(requestId) ? requestId : 'invalid'
        try {
          this.#assertOpen()
          if (this.#changingKeys) throw new Error('lead-lifecycle-changed')
          const generation = this.#generation
          let payload: ReturnType<typeof parseLeadMessagesBody>
          try { payload = parseLeadMessagesBody(body) } catch { throw refusedBy('shape') }
          body = JSON.stringify(payload)
          if (Buffer.byteLength(body) > 1_048_576) throw refusedBy('size')
          const budget = options.journal.state.budget
          const request = budget?.requests.find(item => item.reservation.requestId === requestId)
          if (!request || request.uncertain || this.#providerUsage.get(requestId) === null || this.#providerFinalized.has(requestId) || budget?.settled.some(item => item.id === requestId)) throw sendFailed('lead-reservation-not-open')
          const reservation = request.reservation
          reservedTokens = reservation.inputTokens
          // Reported once, for a request this host reserved: the child sends its counts with the first send only.
          if (withheld?.length && this.#reservedHere.has(requestId)) options.onRequestWithheld?.({ requestId, bodyBytes, reservedTokens, withheld: withheld.map(({ turn, kind, count }) => ({ turn, kind, count })) })
          if (payload.model !== this.#model) throw refusedBy('model')
          if (payload.max_tokens > reservation.maxOutputTokens) throw refusedBy('max-tokens')
          if (Buffer.byteLength(body) + 1024 > reservation.inputTokens) throw refusedBy('size')
          if (this.#providerSends.has(requestId) || this.#providerSends.size >= 2) throw sendFailed('lead-send-busy')
          // Hold the slot across key resolution and transport; retries may reuse it only after settlement of this send.
          this.#providerSends.add(requestId); admitted = true
          // A key that is missing, or that this build cannot decrypt, is a named cause: the request was never made.
          let key: string
          const agent = this.#agentRun
          try { key = agent?.standIn ?? await options.broker.resolveLead('anthropic') }
          catch (error) {
            const problem = leadKeyProblem(error)
            // A request made and stopped by the keystore is one of the tries that decide whether the key is called unreadable.
            if (problem === 'locked') this.#keyLockedAttempt()
            throw sendFailed(problem ? `lead-key-${problem}` : 'lead-key-unavailable')
          }
          this.#assertOpen()
          if (generation !== this.#generation || this.#changingKeys) throw new Error('lead-lifecycle-changed')
          if (signal.aborted) throw sendFailed('lead-send-cancelled')
          if (reservation.workerCompletions && !options.currentWorkerCompletions?.(reservation.workerCompletions)) throw refusedBy('worker-completion')
          if (leadMessagesContainSecret(payload, key)) throw refusedBy('credential')
          const previousUsage = this.#providerUsage.get(requestId), handedBefore = this.#handed.has(requestId)
          this.#providerUsage.set(requestId, null); this.#handed.add(requestId)
          // The wait the model service asked for is over: the step is the model's again.
          if (this.#rateLimitStep) { this.#rateLimitStep = false; this.#step = null; void options.journal.settingsChanged().catch(() => {}) }
          stage = 'transport'
          const deadline = AbortSignal.timeout(agent ? AGENT_SEND_MS : 30_000)
          const response = await (agent ? options.agents!.transport : options.messagesTransport ?? leadProviderTransport).send({
            requestId, origin: 'https://api.anthropic.com', path: '/v1/messages', method: 'POST', body,
            headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': key },
            maxResponseBytes: 1_048_576, signal: AbortSignal.any([signal, deadline]),
          }).catch((error: unknown) => {
            const kind = (error as { leadTransport?: unknown } | null)?.leadTransport
            const unanswered = agent && typeof kind === 'string' && kind.startsWith('agent-') ? `lead-${kind}` : null
            if (kind === 'unreachable' || unanswered) {
              // No connection was made, so no request left: the reservation stands as it did before this send. The same
              // goes for an agent that did not answer: what it used is on its own plan, and this ledger never held it.
              if (previousUsage === undefined) this.#providerUsage.delete(requestId); else this.#providerUsage.set(requestId, previousUsage)
              if (!handedBefore) this.#handed.delete(requestId)
              if (unanswered) {
                const at = (error as { retryAt?: unknown }).retryAt, now = (this.options.now ?? Date.now)()
                this.#rateLimit = typeof at === 'number' && at > now ? { retryAt: at, waitMs: at - now } : null
              }
              throw sendFailed(unanswered ?? 'lead-provider-unreachable')
            }
            throw sendFailed(kind === 'timeout' || deadline.aborted && !signal.aborted ? 'lead-provider-timeout' : 'lead-transport-failed')
          })
          if (typeof response.body !== 'string' || Buffer.byteLength(response.body) > 1_048_576 ||
            !Number.isSafeInteger(response.status) || response.status < 100 || response.status > 599 ||
            response.retryAfter !== undefined && (typeof response.retryAfter !== 'string' || response.retryAfter.length > 128) ||
            response.processing !== undefined && !['unknown', 'not-started'].includes(response.processing)) throw sendFailed('lead-response-invalid')
          let decoded: unknown
          try { decoded = JSON.parse(response.body) } catch { /* Non-JSON errors still pass the literal scan. */ }
          // An error the model service answered with its own error and no usage was not processed, whichever transport
          // carried it: the child settles it at zero. A transport that says the billing is unknown is believed.
          const processing = response.processing ?? leadProviderProcessing(response.status, decoded)
          const result: MessagesHttpResponse = { status: response.status, body: response.body,
            ...(response.retryAfter === undefined ? {} : { retryAfter: response.retryAfter }),
            ...(processing === undefined ? {} : { processing }) }
          const scan = (value: unknown): void => {
            if (typeof value === 'string' && value.includes(key)) throw sendFailed('lead-response-refused')
            if (value !== null && typeof value === 'object') for (const [name, child] of Object.entries(value)) { scan(name); scan(child) }
          }
          scan(result)
          scan(decoded)
          stage = 'provider'
          // A provider answer, whatever its status, proves the child got past every step before the request: the count of repeated exits starts over.
          this.#lastExit = null
          if (this.#providerFinalized.has(requestId)) return result
          if (response.status >= 200 && response.status < 300) {
            const rawUsage = decoded !== null && typeof decoded === 'object' && !Array.isArray(decoded)
              ? (decoded as Record<string, unknown>).usage : null
            const usage = rawUsage !== null && typeof rawUsage === 'object' && !Array.isArray(rawUsage) ? rawUsage as Record<string, unknown> : null
            const count = (name: string, optional = false): number => {
              const value = usage?.[name] ?? (optional && usage?.[name] === undefined ? 0 : NaN)
              if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 100_000_000) throw sendFailed('lead-response-usage')
              return value
            }
            const used: MessagesUsage = { inputTokens: count('input_tokens'), outputTokens: count('output_tokens'),
              cacheReadTokens: count('cache_read_input_tokens', true), cacheWriteTokens: count('cache_creation_input_tokens', true) }
            if (previousUsage !== null) this.#providerUsage.set(requestId, {
              inputTokens: (previousUsage?.inputTokens ?? 0) + used.inputTokens, outputTokens: (previousUsage?.outputTokens ?? 0) + used.outputTokens,
              cacheReadTokens: (previousUsage?.cacheReadTokens ?? 0) + used.cacheReadTokens, cacheWriteTokens: (previousUsage?.cacheWriteTokens ?? 0) + used.cacheWriteTokens,
            })
            this.#rateLimit = null
            return result
          }
          if (processing === 'not-started') {
            if (previousUsage === undefined) this.#providerUsage.delete(requestId)
            else this.#providerUsage.set(requestId, previousUsage)
          }
          if ((response.status === 429 || response.status === 529) && processing === 'not-started') {
            // The child's own rule, read here: a wait it will sit out is named as the step, and one it gives up on
            // is logged once, with the wait the model service asked for kept for the person.
            const retry = this.#rateLimited.get(requestId) ?? 0, now = (this.options.now ?? Date.now)()
            const wait = leadRateLimitWait(retry, response.retryAfter, now)
            if (wait !== null) {
              this.#rateLimited.set(requestId, retry + 1)
              if (wait > 0 && this.#requestInFlight) { this.#rateLimitStep = true; this.#step = leadRateLimitStep(wait); void options.journal.settingsChanged().catch(() => {}) }
              return result
            }
            const asked = leadRetryAfterMs(response.retryAfter, now)
            this.#rateLimit = asked === null ? null : { retryAt: now + asked, waitMs: asked }
            this.#requestFailed({ requestId: logId, stage, reason: 'lead-provider-rate-limit', spent: 'nothing', status: response.status })
            return result
          }
          this.#requestFailed({ requestId: logId, stage, reason: 'lead-provider-http-error', spent: processing === 'not-started' ? 'nothing' : 'unknown', status: response.status })
          return result
        } catch (error) {
          // Refused by name and never handed to the transport: the child settles it at zero rather than writing it off.
          const guard = (error as { leadRequestGuard?: LeadRequestGuard }).leadRequestGuard
          const open = options.journal.state.budget?.requests.some(item => item.reservation.requestId === requestId && !item.uncertain)
          const settleable = open && this.#reservedHere.has(requestId) && !this.#providerFinalized.has(requestId) && this.#providerUsage.get(requestId) !== null
          if (guard && settleable) {
            options.onRequestRefused?.({ requestId: logId, guard, bodyBytes, reservedTokens })
            throw Object.assign(new Error('lead-provider-refused'), { leadRequestRefused: guard })
          }
          // Any other failure is logged once, by its stage and a code. One this host can prove never left (the key, the
          // lifecycle, a connection never made) is named to the child, which settles it at zero; a timeout is named
          // too, so the wait says so, and stays uncertain. Everything else is the bare failure it always was.
          const code = guard ? `lead-refused-${guard}` : failureCode(error)
          const notSent = settleable && !guard && (stage === 'before-send' || code === 'lead-provider-unreachable' || code.startsWith('lead-agent-')) && Object.hasOwn(NOT_SENT, code) ? NOT_SENT[code]! : null
          this.#requestFailed({ requestId: logId, stage, reason: code, spent: stage === 'before-send' || code === 'lead-provider-unreachable' || code.startsWith('lead-agent-') ? 'nothing' : 'unknown' })
          const reply = notSent ?? (code === 'lead-provider-timeout' ? LEAD_PROVIDER_TIMEOUT : null)
          throw Object.assign(new Error('lead-provider-failed'), reply ? { leadProviderReply: reply } : {})
        }
        finally { if (admitted) this.#providerSends.delete(requestId) }
      },
      resolveTool: async call => {
        this.#assertOpen()
        if (this.#changingKeys) throw new Error('lead-lifecycle-changed')
        const generation = this.#generation
        // Re-read repository restrictions on each operation. Neither a child
        // claim nor an on-disk widening can manufacture management authority.
        const desk = options.journal.state.policy
        if (!desk) throw new Error('lead-policy-unavailable')
        this.#policy = await loadLeadProjectPolicy(options.project.path, desk)
        // A chat the Lead named by its handle becomes its id here, before any scope or permission is derived, so
        // everything that decides sees the id alone and a handle reaches nothing its id could not. A handle nobody
        // holds is refused by name.
        const named = resolveLeadChatCall(call, options.journal.state.chatHandles)
        // Then the project it is about, by the same rule: a name becomes a folder here, and each project's own file decides.
        const target = options.target ? await options.target(named) : { project: options.project, call: named }
        if (!target) throw new LeadProjectUnknownError()
        const elsewhere = target.project.path !== options.project.path
        const projectPolicy = elsewhere ? await loadLeadProjectPolicy(target.project.path, desk) : this.#policy
        const resolved = await options.resolveTool(target.call)
        this.#assertOpen()
        if (generation !== this.#generation || this.#changingKeys) throw new Error('lead-lifecycle-changed')
        return { ...resolved, project: target.project,
          context: { ...resolved.context, desk, project: target.project, projectPolicy },
          ...(target.call !== call ? { call: target.call } : {}) }
      },
      freezePlan: options.freezePlan, readEvidence: options.readEvidence,
      ...(options.recordContext ? { recordContext: async record => { this.#assertOpen(); await options.recordContext!(record) } } : {}),
      ...(options.readContext ? { readContext: async (epoch, room) => { this.#assertOpen(); return options.readContext!(epoch, room) } } : {}),
      ...(options.compactContext ? { compactContext: async trigger => { this.#assertOpen(); return options.compactContext!(trigger) } } : {}),
      ...(options.readMemoryStatus ? { readMemoryStatus: async () => { this.#assertOpen(); return options.readMemoryStatus!() } } : {}),
      ...(options.mayWake ? { mayWake: async () => { this.#assertOpen(); return options.mayWake!() } } : {}),
      onStarted: () => { this.#endLive = options.childStarted() },
      onExit: (reason, policy) => this.#exited(reason, policy ?? 'ordinary'),
      onFailure: failure => {
        // A failure the child caught and carried on from is only logged; one that stopped the child also keys its exit.
        if (failure.stopped) this.#stoppedBy = { stage: failure.stage, code: failure.code }
        try { options.onFailure?.(failure) } catch { /* A log never owns the lifecycle. */ }
      },
    })
  }
  #queue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(task)
    this.#tail = next.catch(() => {})
    return next
  }
  #assertOpen(): void {
    if (this.#closed) throw new Error('lead-closed')
    if (!this.#enabled || this.options.available?.() === false) throw new Error('lead-disabled')
    if (this.#cleanupFailed) throw new Error('lead-cleanup-pending')
  }
  async #latch(reason: string): Promise<void> {
    const { journal } = this.options
    if (['stopped', 'accepted', 'declined', 'following'].includes(journal.state.phase)) return
    if (reason === 'lead-host-shutdown' && journal.state.handbacks.some(op => op.stage === 'prepared' || op.stage === 'running' || op.stage === 'awaiting-ci')) return
    if (reason === 'lead-agent-changed' && this.#idleChange) return
    // A desk closing under a Lead that was already waiting for the person interrupted nothing: the person's wait stands.
    if (reason === 'lead-host-shutdown' && journal.state.phase === 'waiting-for-user') return
    await journal.setManagementPhase('waiting-for-user', reason)
  }
  /** No child remains to settle these requests. Provider-observed usage wins;
   * interrupted or inherited requests consume their entire durable reservation. */
  async #recoverRequests(): Promise<void> {
    for (const request of this.options.journal.state.budget?.requests ?? []) {
      const requestId = request.reservation.requestId, usage = this.#providerUsage.get(requestId)
      // Reserved by this host and never handed to its transport: nothing was sent, so nothing is written off. Any
      // worker completions it carried were not delivered either, and are owed again.
      const neverSent = this.#reservedHere.has(requestId) && !this.#handed.has(requestId) && !this.#providerUsage.has(requestId) && !this.#providerFinalized.has(requestId) && !request.uncertain
      this.#providerFinalized.add(requestId)
      if (usage) await this.options.journal.updateBudget({ version: 1, type: 'settle', now: this.options.journal.state.budget!.now, requestId, ...usage })
      else if (neverSent) await this.options.journal.updateBudget({ version: 1, type: 'settle', now: this.options.journal.state.budget!.now, requestId,
        ...(request.reservation.workerCompletions?.length ? { workerCompletionsUnsent: true as const } : {}), inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
      else {
        const { journal } = this.options
        if (request.reservation.workerCompletions?.length && !journal.state.budget?.stop &&
          (journal.state.phase === 'running' || journal.state.phase === 'waiting-for-user' &&
            ['lead-host-shutdown', 'lead-child-exited', 'lead-request-failed'].includes(journal.state.managementReason ?? '')))
          await journal.setManagementPhase('waiting-for-user', 'lead-worker-completion-unconfirmed')
        if (!request.uncertain) await this.options.journal.updateBudget({ version: 1, type: 'uncertain', now: this.options.journal.state.budget!.now, requestId })
        await this.options.journal.updateBudget({ version: 1, type: 'write-off', now: this.options.journal.state.budget!.now, requestId })
      }
      this.#providerUsage.delete(requestId)
      this.#reservedHere.delete(requestId); this.#handed.delete(requestId); this.#rateLimited.delete(requestId)
    }
  }
  async #release(): Promise<void> {
    this.#endLive?.(); this.#endLive = null
    const door = this.#door; this.#door = null
    // The agent's session belongs to this child: whatever it still says has nobody to hear it.
    if (this.#agentRun) void this.options.agents?.transport.reset().catch(() => {})
    try { await door?.close() }
    finally { this.#registration?.close(); this.#registration = null }
  }
  #exited(reason: string, policy: 'ordinary' | 'one-shot'): Promise<void> {
    this.#activity(false)
    // Taken on every exit, before the guard below, so a failure never attaches to a later exit it did not cause.
    const stoppedBy = this.#stoppedBy; this.#stoppedBy = null
    if (this.#exiting) return this.#exiting
    // Called only after the child has fully exited and its pending dispatches
    // have rejected. Recovery never races a live dispatch from that child.
    const task = (async () => {
      try {
        // This child belongs to a saved one-shot mention attempt. Dynamic
        // cleanup and recovery read the current goal and could stop newer work.
        if (policy === 'one-shot') return
        try { await this.#latch(['lead-disabled', 'lead-key-changed', 'lead-agent-changed', 'lead-host-shutdown', 'lead-send-deadline'].includes(reason) ? this.#expectedExit(reason) : this.#unexpectedExit(reason, stoppedBy)) }
        finally { await this.options.stopOwned(reason) }
        this.#endLive?.(); this.#endLive = null
        await this.#recoverRequests()
        await this.options.recover()
      } catch (error) { this.#cleanupFailed = true; throw error }
      finally { await this.#release() }
    })()
    this.#exiting = task
    void task.finally(() => { if (this.#exiting === task) this.#exiting = null }).catch(() => {})
    return task
  }
  #expectedExit(reason: string): string { this.#lastExit = null; return reason }
  /**
   * An exit nobody asked for. The same exit after the same logged failure, with no request come back between, is
   * `lead-child-exited-again`: Resume would only start a child that stops at the same step, so the person is told the
   * desk log names it instead of being offered Resume once more (#2085). An exit with no logged failure (the process
   * was killed, the desk went away, startup timed out) is never called a repeat: nothing in the log would name it.
   */
  #unexpectedExit(reason: string, failure: { readonly stage: string; readonly code: string } | null): 'lead-child-exited' | 'lead-child-exited-again' {
    const key = failure ? [reason, failure.stage, failure.code].join('\u0000') : null
    const again = key !== null && this.#lastExit === key
    this.#lastExit = key
    return again ? 'lead-child-exited-again' : 'lead-child-exited'
  }
  async #halt(reason: string, finishExitedRecovery = false): Promise<void> {
    this.options.onManagementStopped?.(reason)
    this.#activity(false)
    try { await this.#latch(reason) }
    catch (error) { this.#cleanupFailed = true; throw error }
    finally {
      // A broken journal must never keep the key-bearing pid alive.
      try { await this.#supervisor.stop(reason) }
      catch (error) {
        this.#cleanupFailed = true
        // The process deadline also covers onExit's host recovery. Once the
        // child has exited, finish that same recovery before replacing its goal.
        // Capture it before release can finish and clear the exit promise.
        if (!(finishExitedRecovery && error instanceof Error && error.message === 'lead-child-shutdown-timeout' && !this.#supervisor.live && this.#exiting)) throw error
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([this.#exiting, new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('lead-exit-recovery-pending')), 30_000)
          })])
        } finally { if (timer) clearTimeout(timer) }
      }
      finally { await this.#release() }
    }
  }
  /** Only host-built projections opt into revision caching. Other inputs always scan.
   * The queue resolves to void; only a clean boolean survives, never a key or broker promise. */
  assertPublic(value: unknown, projectionRevision?: number): Promise<void> {
    const scan = async (): Promise<void> => {
      const revision = this.options.journal.state.seq, generation = this.#generation
      const projection = projectionRevision === revision
      if (projection && this.#publicProjection?.revision === revision && this.#publicProjection.generation === generation) return
      let key: string | null
      const onAgent = await this.options.agents?.active().catch(() => false) ?? false
      try {
        // A key stored under another protection cannot be compared against, and no child of this host can hold it
        // either: the thread stays readable, and the person is told to enter the key again. A keystore that did not
        // release the key just now is different: the key may be in use, so nothing is shown unchecked, and the
        // refusal says to unlock and try again.
        // On an agent the key is not in use, so one that cannot be read now holds nothing up. One that can is still kept out.
        const status = await this.#keyStatus(false)
        if (status.locked && !onAgent) throw publicRefusal('lead-key-locked')
        key = !status.configured || status.locked || status.readable === false ? null
          : await this.options.broker.resolveLead('anthropic').catch(error => { if (onAgent) return null; throw error })
      } catch (error) {
        throw publicRefusal((error as { wireCode?: unknown } | null)?.wireCode === 'lead-key-locked' || leadKeyProblem(error) === 'locked' ? 'lead-key-locked' : 'lead-protection-unavailable')
      }
      if (generation !== this.#generation) return scan()
      if ((key || onAgent || this.#agentRun) && leadContainsSecret(value, key ?? undefined)) throw publicRefusal('lead-secret-refused')
      if (projection && revision === this.options.journal.state.seq) this.#publicProjection = { revision, generation, clean: true }
    }
    const next = this.#publicScans.then(scan)
    this.#publicScans = next.catch(() => {})
    return next
  }
  /** Why no runtime can run the child, or null when one can. The probe behind it is cached. */
  async #runtimeUnavailable(): Promise<string | null> {
    const choice = await chooseLeadRuntime(this.options.runtimes ?? [hostLeadRuntime()], this.options.probeRuntime)
    if (choice.runtime) return null
    if (!this.#runtimeReported) { this.#runtimeReported = true; this.options.onRuntimeUnavailable?.(choice.reason) }
    return choice.reason
  }
  /** `attempt`: the person is sending or resuming, which counts toward calling a keystore that keeps failing unreadable. */
  async status(provider: 'anthropic', attempt = false): Promise<LeadServiceStatus> {
    // Disabled owners can serve window reads and receipts without a child.
    const status: Awaited<ReturnType<CredentialBroker['leadStatus']>> = await this.#keyStatus(attempt)
    const reason = this.#enabled ? await this.#runtimeUnavailable() : null
    // On an agent there is no key to miss: a reader that knows only about keys sees nothing wrong with one.
    const agent = await this.options.agents?.active() ? await this.options.agents!.standing() : null
    return { ...(agent ? { configured: true, protection: status.protection, readable: true, agent } : status), ...(reason === null ? {} : { unavailable: 'runtime' as const, unavailableReason: reason.slice(0, LEAD_LIMITS.unavailableReasonChars) }) }
  }
  setEnabled(enabled: boolean): Promise<void> {
    if (this.#closed) return Promise.reject(new Error('lead-closed'))
    this.#enabled = enabled; this.#lastExit = null; this.#rateLimit = null
    if (!enabled) this.options.onManagementStopped?.('lead-disabled')
    const generation = ++this.#generation
    return this.#queue(async () => {
      if (!enabled) {
        const hadChild = this.#supervisor.live
        await this.#halt('lead-disabled')
        // An already absent child has no exit callback to settle its reviewed Flow.
        // This is also the retry after an earlier stop's cleanup failed.
        if (!hadChild) {
          try {
            await this.options.stopOwned('lead-disabled')
            await this.#recoverRequests()
            await this.options.recover()
            this.#cleanupFailed = false
          } catch (error) { this.#cleanupFailed = true; throw error }
        }
      } else if (generation !== this.#generation) return
    })
  }
  async send(input: LeadMessagesRequest): Promise<LeadMessagesResult> {
    this.#assertOpen()
    if (await this.#runtimeUnavailable() !== null) throw publicRefusal('lead-runtime-unsupported')
    const generation = this.#generation
    await this.#queue(async () => {
      this.#assertOpen()
      if (generation !== this.#generation) throw new Error('lead-lifecycle-changed')
      if (this.#exiting) await this.#exiting
      try { await this.#supervisor.ensure() }
      catch (error) {
        ++this.#generation
        try { await this.#supervisor.stop('startup-failed') }
        catch { this.#cleanupFailed = true }
        finally { await this.#release() }
        // A child that could not start for want of a readable key made no request: the caller is told which, by name.
        const problem = leadKeyProblem(error)
        if (problem === 'locked') this.#keyLockedAttempt()
        throw problem ? publicRefusal(`lead-key-${problem}`) : error
      }
    })
    this.#assertOpen()
    if (generation !== this.#generation) throw new Error('lead-lifecycle-changed')
    const result = await this.#supervisor.send(input)
    // Any result that came back, failed or refused included, proves the child ran: the count of repeated exits starts over
    // (a provider answer during the request already reset it).
    this.#lastExit = null
    return result
  }
  /** Another agent, or the key in place of one. The running child stops first, so nothing it asked for lands after. */
  changeAgent(write: () => Promise<unknown>): Promise<void> { return this.#changeBrain('lead-agent-changed', write) }
  #changeKey(provider: 'anthropic', write: () => Promise<unknown>, deleting = false): Promise<void> {
    return provider === 'anthropic' ? this.#changeBrain('lead-key-changed', write, deleting) : Promise.reject(new Error('lead-provider-unsupported'))
  }
  #changeBrain(reason: 'lead-key-changed' | 'lead-agent-changed', write: () => Promise<unknown>, deleting = false): Promise<void> {
    if (this.#closed) return Promise.reject(new Error('lead-closed'))
    this.#publicProjection = null; this.#lastExit = null; this.#rateLimit = null; this.#keyLocked = null
    ++this.#generation; ++this.#changingKeys
    return this.#queue(async () => {
      // A Lead with no request out and no plan at work is interrupted by nothing, so it is not shown stopped.
      this.#idleChange = !this.#requestInFlight && !['prepared', 'running', 'awaiting-ci'].some(stage => this.options.journal.state.handbacks.some(op => op.stage === stage)) && !this.options.journal.state.contract
      try {
        try { await this.#halt(reason) }
        catch (error) {
          try { if (deleting && !this.#supervisor.live) await write() }
          finally { throw error }
        }
        await write()
      }
      finally { --this.#changingKeys; this.#idleChange = false }
    })
  }
  setKey(provider: 'anthropic', key: string): Promise<void> {
    const check = () => {
      const state = this.options.journal.state
      if (leadContainsSecret([state.messages, state.decisionMessages, state.cards.filter(card => !state.decidedCards.includes(`${card.id}:${card.revision}`))], key))
        throw publicRefusal('lead-secret-in-thread')
    }
    try { check() } catch (error) { return Promise.reject(error) }
    return this.#changeKey(provider, async () => { check(); await this.options.broker.storeLead(provider, key) })
  }
  deleteKey(provider: 'anthropic'): Promise<void> { return this.#changeKey(provider, () => this.options.broker.deleteLead(provider), true) }
  /** A host that ended without its shutdown (a crash, a force quit) left the goal running with no process to watch it:
   * the person is shown it stopped, with Resume, as after a clean quit. */
  recoverInterrupted(): Promise<void> {
    return this.#queue(async () => {
      const phase = this.options.journal.state.phase
      if (!this.#closed && !this.#supervisor.live && (phase === 'running' || phase === 'planning')) await this.#latch('lead-host-shutdown')
    })
  }
  async recover(): Promise<void> {
    if (this.#supervisor.live) throw new Error('lead-child-live')
    await this.#queue(async () => {
      if (this.#supervisor.live) throw new Error('lead-child-live')
      if (this.#exiting) await this.#exiting.catch(() => {})
      const temporary = this.#registration === null ? this.options.register() : null
      try {
        if (this.#cleanupFailed) { await this.#latch('lead-child-exited'); await this.options.stopOwned('lead-child-exited') }
        await this.#recoverRequests()
        await this.options.recover()
        this.#cleanupFailed = false
      } finally { temporary?.close() }
    })
  }
  async ownershipWithdrawn(runId: string): Promise<void> {
    ++this.#generation
    this.#supervisor.ownershipWithdrawn(runId)
    try { await this.#latch('lead-ownership-withdrawn') }
    finally { await this.options.stopOwned('lead-ownership-withdrawn').catch(error => { this.#cleanupFailed = true; throw error }) }
  }
  /** A check or other evidence landed on a Team this goal owns; no desk event carries it to the loop. */
  evidenceChanged(): void { this.#supervisor.evidenceChanged?.() }
  /** Stop the model process too, so no old reply or dispatch can reach a new goal. */
  /** The caller has durably recorded a new person Stop for this goal. */
  stopGoalForPerson(guard: () => boolean): Promise<void> {
    ++this.#generation
    return this.#queue(async () => {
      if (!guard()) throw new Error('lead-person-stop-goal-changed')
      this.#supervisor.releaseMentionExitForPerson?.(guard)
      await this.#halt('lead-request-cancelled', true)
      await this.#recoverRequests()
    }).then(() => this.recover())
  }
  stopGoal(): Promise<void> {
    ++this.#generation
    return this.#queue(async () => { await this.#halt('lead-request-cancelled', true); await this.#recoverRequests() }).then(() => this.recover())
  }
  close(): Promise<void> {
    if (this.#closing) return this.#closing
    this.options.onManagementStopped?.('lead-host-shutdown')
    this.#publicProjection = null; this.#closed = true; this.#activity(false); this.#enabled = false; ++this.#generation
    this.#closing = this.#queue(async () => {
      await this.#halt('lead-host-shutdown')
    }).catch(error => { this.#closing = null; throw error })
    return this.#closing
  }
}
