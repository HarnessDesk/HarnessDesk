import { leadThreadStage } from './projection.js'
import { LEAD_STEP_THINKING, LEAD_STOP_RECORD, boundLeadApprovalHistory, leadFailureRecord, leadModelName, leadSurfaceOf, leadDisplayName, leadHasGoal, leadStopLine, leadRequestFailure, leadWorkerApprovalEntries } from '@harnessdesk/protocol'
import {
  parseLeadApprovalRevoke, parseLeadMessage, parseLeadAsk, parseLeadProactiveOutput, leadProactiveReport, leadWaitForRunner, leadWaitNeedsChange, LEAD_CONTROL_REFUSALS, LEAD_MANAGEMENT_REASONS, parseLeadCardDecisionFor, parseLeadWindowProjection, parseLeadSettingsProjection, parseLeadSettingsUpdate, parseLeadNameReceipt,
  parseLeadOrigin, type LeadOrigin, type LeadMessageTrigger, parseLeadThreadSend, parseLeadWaitingChange, type LeadWaitingChange, type LeadSendReceipt, parseLeadResume, parseLeadActionInput, parseLeadSteerInput, type LeadSteer, type LeadAction, type LeadActionInput,
  parseLeadBudgetRaise, parseLeadSpendLimitSet, leadNoSpendLimit, leadStoppedAtCeiling, type LeadBudgetRaise, type LeadSpendLimitSet, type LeadScheduledTask, type LeadAcceptanceContract, type LeadCard, type LeadCardDecision, type LeadWindowProjection, type LeadControlRefusal, type LeadProject,
  type LeadSettingsProjection, type LeadSettingsUpdate, type LeadNameReceipt, type LeadThreadSend, type WireNotification, type LeadPresence,
} from '@harnessdesk/protocol'
import { isLeadPlanRenewal, hasUncertainLeadChatEffect, leadDecisionRevisionMatches, canOfferAutomaticLeadGoal, canBeginLeadGoal, canReplaceLeadPlan, leadPlanRuns, leadBudgetWorkHeld, leadLimitedCaps, leadApprovedPlan, leadPlanMoment, leadWithPlan, leadHistory, leadAppendUser, LEAD_NEWEST_FIRST, LEAD_PERSON_REFERENCE, type LeadContextMark, type LeadJournal, type LeadState, type LeadStopFrom, type MessagesTurn } from '@harnessdesk/lead'
import type { LeadService, LeadServiceStatus } from './service.js'
import { admitLeadCard, leadApprovalCards, leadProgress, leadRunTeam, leadWindowThread } from './projection.js'
import { leadContainsSecret } from './secrets.js'
import { fitLeadTrigger } from './automatic-goals.js'
import { leadMemoryScan, leadRememberRequest } from './memory-scan.js'
import { LEAD_REPEAT_REDRAFT, LEAD_SCHEDULED } from './scheduled-words.js'
import type { LeadContextStore } from './context-store.js'
import type { LeadWaitingMessages } from './waiting.js'
import type { LeadContextFacts } from '@harnessdesk/protocol'

export const LEAD_PLAN_CONSENT_MS = 86_400_000
/** How long a click on a withdrawn result waits for the Lead to offer that same card again: one read of the desk. */
export const LEAD_REOFFER_WAIT_MS = 15_000
/** How long a request waits for a settings mark still being written before it reads the mark as it stands. */
const LEAD_SHOWN_WRITE_WAIT_MS = 3_000

/** The Lead's project is not open here. Only the person opens a folder, so nothing is asked of a model until they have. */
const PROJECT_CLOSED = 'lead-request-project-closed'
/** How long a window's read believes the last answer about the project. Asking starts Git; whatever would reach a model asks anew. */
const PROJECT_READ_MS = 5_000

/** Trusted host feedback survives the resume transition that clears the wait.
 * It is supplied as current context, rather than fabricated assistant history. */
const leadRecoveryContext = (reason: string | null): string | null => {
  if (reason === PROJECT_CLOSED) return 'Desk observation: The person has opened your project folder again, so your tools answer again. Go on with what they asked.'
  const fixes: Record<string, string> = {
    'lead-plan-not-independent': 'The previous reviewed plan was refused because its reviewer could not be shown to use a different provider from its implementer.',
    'lead-plan-unseatable': 'The previous reviewed plan was refused because an agent could not hold its required permissions.',
    'lead-plan-refused': 'The previous plan could not be validated and was not offered.',
    'lead-card-too-large': 'The previous request exceeded the decision size limit. Reduce its scope or use fewer steps.',
    'lead-start-binding-failed': 'The previous run could not be linked to its approved plan. Inspect existing work before trying to start anything again.',
    'lead-result-revisions-exhausted': 'The previous result reached its revision limit. Inspect existing work and ask for a changed request.',
  }
  const detail = reason === null ? null : fixes[reason]
  return detail ? `Desk observation: ${detail} Explain this once if still relevant. Do not repeat the unchanged rejected plan. Continue the conversation, or use an ordinary chat for a simple task requested by the person. An ordinary chat does not provide reviewed-plan acceptance.` : null
}
/** What the Lead already did since it last spoke, said as a desk observation. */
const leadEffectsObservation = ({ started, sent, stopped }: { readonly started: number; readonly sent: number; readonly stopped: number }): string => {
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
  const did = [started ? `started ${count(started, 'chat')}` : '', sent ? `sent ${count(sent, 'message')} to chats` : '', stopped ? `asked ${count(stopped, 'chat')} to stop` : '']
    .filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' and $1')
  return `Desk observation: since your last reply to the person you already ${did}. Those actions are done: do not repeat them. Use chat_list to see where each chat stands, then tell the person what you did and what happens next.`
}
/** Waits that cut a turn short before its answer. A desk that closed, or a wait for the person's own answer, is not one. */
const cutShort = (reason: string | null): boolean => reason !== null &&
  (reason.startsWith('lead-request-') || ['lead-tools-refused', 'lead-send-deadline', 'lead-child-exited', 'lead-child-exited-again', 'lead-activity-failed'].includes(reason))
export const LEAD_OUTPUT_TOKENS = 4096

/**
 * Words for the worker that may have been taken: the request left, and what came back does not say it was refused.
 * Not one of the Lead's refusals, each of which says nothing was done: it carries no code, and a caller that sends
 * once per key (a phone) keeps the key taken for it. Its message is fixed, so nothing a person wrote leaves with it.
 */
export class LeadSteerUnsure extends Error {
  constructor() { super('The worker may already have these words.') }
}

/**
 * Hands words to the first seat that takes them. A seat known not to have taken them is passed over: one that could
 * not be reached at all (`reach` threw, so nothing was sent), or one whose error `sentNothing` reads as a refusal.
 * Any other failure may have delivered the words. The walk stops there, so they are never handed to a second seat on
 * a guess, and it is passed on as `LeadSteerUnsure`. False when every seat is known to have taken nothing.
 */
export const steerFirstSeat = async <Seat>(seats: readonly Seat[], port: {
  readonly reach: (seat: Seat) => Promise<void>
  readonly send: (seat: Seat) => Promise<void>
  readonly sentNothing: (error: unknown) => boolean
}): Promise<boolean> => {
  for (const seat of seats) {
    try { await port.reach(seat) } catch { continue }
    try {
      await port.send(seat)
      return true
    } catch (error) {
      if (!port.sentNothing(error)) throw new LeadSteerUnsure()
    }
  }
  return false
}

export const leadRefusal = (wireCode: LeadControlRefusal): Error & { wireCode: LeadControlRefusal } => Object.assign(new Error(wireCode), { wireCode })
interface LeadControlsOptions {
  readonly journal: LeadJournal
  /** The person's message is in the journal at this revision, from this device; none named is a window. */
  readonly personWrote?: (device: LeadThreadSend['device'], revision: number) => void
  readonly service: Pick<LeadService, 'status' | 'setKey' | 'deleteKey' | 'send' | 'assertPublic'>
  readonly automaticProject?: (path: string) => Promise<void>
  /** Whether the desk may wake the Lead by itself now. Left out: it may. */
  readonly mayWake?: () => Promise<boolean>
  /** Whether the Lead's project is a folder open here now. Left out: it is. */
  readonly projectOpen?: () => Promise<boolean>
  readonly project: LeadProject
  readonly model: string
  readonly now: () => number
  readonly nextId: () => string
  readonly push: (notification: WireNotification) => void
  /** What the person wrote while the Lead was at work. Absent, a message sent then is refused. */
  readonly waiting?: LeadWaitingMessages
  /** Live host registry relays, never child proposals or person decisions. */
  readonly readWorkerApprovals?: () => readonly Extract<LeadCard, { type: 'waiting' }>[]
  readonly readPersonActions?: () => Promise<readonly LeadAction[]>
  readonly revokeApproval?: (input: { readonly id: string; readonly contractDigest: string }) => Promise<void>
  readonly performAction?: (input: LeadActionInput) => Promise<void>
  /** Host revalidates the live Flow, card and evidence on the journal's decision queue. */
  readonly decidePerson: (card: Extract<LeadCard, { type: 'waiting' }>, decision: LeadCardDecision, contract: LeadAcceptanceContract) => Promise<void>
  readonly decideResult: (card: Extract<LeadCard, { type: 'result' }>, decision: LeadCardDecision, contract: LeadAcceptanceContract) => Promise<void>
  readonly publishResult?: (card: Extract<LeadCard, { type: 'result' }>, decision: LeadCardDecision, contract: LeadAcceptanceContract, requireRunning: () => void) => Promise<void>
  readonly reclaimBranch?: (card: Extract<LeadCard, { type: 'branch-ownership' }>, decision: LeadCardDecision) => Promise<void>
  readonly approveRepeat?: (cardId: string, contract: LeadAcceptanceContract, reactivate: boolean) => Promise<void>
  readonly validateRepeat?: (contract: LeadAcceptanceContract) => Promise<string | null>
  readonly freezeRepeat?: (contract: LeadAcceptanceContract) => Promise<LeadAcceptanceContract>
  readonly stopRequest?: () => Promise<void>
  readonly personStopRequest?: (goalStartedSeq: number, stopSeq: number | null) => Promise<void>
  /** Reads the workers' spend again; a Lead request is refused while that spend is not known. */
  readonly meterSpend?: () => Promise<void>
  readonly stopEffects?: () => Promise<void>
  /** Child execution may continue across multiple service.send results. */
  readonly readRequestInFlight?: () => boolean
  /** A request or compaction that failed and was turned into a wait: `stage` and the caught failure, for the host log. */
  readonly onFailure?: (stage: 'request' | 'compaction', failure: unknown) => void
  readonly readActiveTool?: () => string | null
  readonly readChatEffectQueued?: () => boolean
  /** The Lead's latest checks between turns; shown only while a goal runs. */
  readonly readPresence?: () => LeadPresence | null
  /** Hands the text to the goal's worker that is in a turn; false when none took it. */
  readonly steerWorker?: (text: string) => Promise<boolean>
  /** The open work cards, already bounded; they ride the end of each request and are never stored in the thread. */
  readonly readWorkContext?: (turn: { readonly proactive: boolean }) => Promise<string | null>
  /** What is in memory now and what became of the Lead's proposals, as desk context that closes each request. */
  readonly readMemoryContext?: () => Promise<string | { readonly text: string; readonly settingsShownAt?: number } | null>
  /** Told once the Lead's reply to the person is stored, with the `settingsShownAt` the request that got it read. */
  readonly settingsShown?: (at: number) => Promise<void>
  /** The stored conversation. Absent, each request is rebuilt from the words the person can read, as before. */
  readonly context?: Pick<LeadContextStore, 'request' | 'due' | 'compact' | 'facts' | 'readFacts' | 'compacting' | 'epoch'> & Partial<Pick<LeadContextStore, 'settle'>>
  /** Test seam for the idle check after a step was recorded. */
  readonly scheduleContextCheck?: (run: () => void) => void
  /** The Lead's current step in plain words, from the desk call in flight; null while it has named none. */
  readonly readActiveStep?: () => string | null
  /** The wait the model service asked for when the Lead last gave up on a rate limit, or null. */
  readonly readRateLimit?: () => import('@harnessdesk/protocol').LeadRateLimitFacts | null
}
const written = (message: { readonly id: string }) => Number(message.id.slice('message-'.length))
/** Whether the Lead model answered the request that left when the journal stood at `seq`: a reply of its own words (not
 * proactive, not a host notice) written past `seq` and before any later user turn. Its id carries the seq it was written
 * at, which a later revision never changes. A reminder's or another message's turn starts with a user message of its
 * own, so a reply after one answers that turn, never this request (#2180). */
const leadAnsweredRequest = (journal: LeadJournal, seq: number): boolean => {
  for (const message of journal.state.messages) {
    if (written(message) <= seq) continue
    if (message.role === 'user') return false
    if (message.role === 'assistant' && !message.proactive && journal.isModelReply(message.id)) return true
  }
  return false
}

/**
 * What stands in the way of a request when an agent runs the Lead: nobody can, it is signed out, or the desk stopped it.
 * A spent allowance refuses nothing here. The message is kept, and the wait it ends in says when there is room again.
 */
const AGENT_REFUSALS = { missing: 'lead-agent-missing', 'signed-out': 'lead-agent-signed-out', stopped: 'lead-agent-stopped' } as const
const agentRefusal = ({ agent }: { readonly agent?: LeadServiceStatus['agent'] }): LeadControlRefusal | null =>
  agent?.problem && Object.hasOwn(AGENT_REFUSALS, agent.problem) ? AGENT_REFUSALS[agent.problem as keyof typeof AGENT_REFUSALS] : null
const refuseForAgent = (status: { readonly agent?: LeadServiceStatus['agent'] }): void => { const refusal = agentRefusal(status); if (refusal) throw leadRefusal(refusal) }

/** One host owner, no transport or rendering. Child ports never contain these operations. */
export class LeadControls {
  #tail: Promise<unknown> = Promise.resolve()
  #pendingStop: { readonly goal: number } | null = null
  #spendWaits = new Set<{ readonly goal: number; release(): void }>()
  #notifications: Promise<void> = Promise.resolve()
  #failedRevision: number | null = null
  // Steers live with the goal they were sent in; a new goal starts an empty list.
  #steers: { readonly goal: string | null; readonly list: LeadSteer[] } = { goal: null, list: [] }
  #replySince: number | null = null
  #runningSince: { readonly goal: string | null; readonly at: number } | null = null
  #continuation: Promise<void> | null = null
  #continueAgain = false
  /** The last answer about the Lead's project; undefined before anybody asked. */
  #projectClosed: boolean | undefined
  /** When that was, and what the journal had come to. */
  #projectRead = { at: 0, seq: -1 }
  #requestInFlight = false
  /** What waits has its turn in the queue already. */
  #passing = false
  #automaticRequest = false
  /** Set only by a path the person took (their own message, their plan approval, their resume); read once by the next request. */
  #personRequest = false
  /** The device the person's latest message came from, as its send named it: the next person turn says where (#2146). */
  #requestWaitReason: string | null = null
  /** The request in hand is a desk wake the schedule made (a reminder), whatever the thread's origin. */
  #scheduleRequest = false
  #requestConversation = true
  #closed = false
  #lastRevision = -1
  #actionsGeneration = 0
  #actions: { readonly scope: string; readonly generation: number; readonly value: readonly LeadAction[] } | null = null
  readonly #detach: () => void
  /** A person request that read the settings and returned before its reply was stored (the child stores it from a
   * continuation after a tool call): kept when a reply of the Lead's lands past `seq` (#2180). */
  #shownPending: { readonly at: number; readonly seq: number } | null = null
  /** The latest settings mark being written: the next request waits for it before it reads the settings, so a request
   * from another device never reads the mark from before it and says the same news again. */
  #shownWrite: Promise<void> = Promise.resolve()
  #contextWork: Promise<unknown> = Promise.resolve()
  #contextCheck = false
  /** The thread's revision when this owner took it up. */
  readonly #openedSeq: number
  constructor(private readonly options: LeadControlsOptions) {
    this.#openedSeq = options.journal.state.seq
    this.#detach = options.journal.onChange(() => { this.#settleShown(); void this.#notify(); this.#passOn() })
  }
  #notify(liveApprovals = false): Promise<void> {
    this.#notifications = this.#notifications.then(async () => {
      // Coalesced journal writes often leave many notifications at the same
      // revision. Do not repeat live evidence reads for each superseded entry.
      if (!liveApprovals && this.options.journal.state.seq <= this.#lastRevision) return
      const projection = await this.#projection(liveApprovals)
      if (projection.revision < this.#lastRevision || !liveApprovals && projection.revision === this.#lastRevision) return
      try { this.options.push({ method: 'lead/changed', params: projection }) }
      catch { this.#failedRevision = projection.revision; throw leadRefusal('lead-projection-failed') }
      this.#lastRevision = projection.revision
    }).catch(() => {
      const revision = this.options.journal.state.seq
      if (revision < this.#lastRevision || !liveApprovals && revision === this.#lastRevision) return
      try { this.options.push({ method: 'lead/changed', params: { version: 1, revision, error: 'lead-projection-failed' } }); this.#lastRevision = revision }
      catch { this.#failedRevision = revision }
    })
    return this.#notifications
  }
  close(): void { this.#closed = true; this.#detach() }
  /** The pending settings mark, kept once the reply it waited for is stored. */
  #settleShown(): void {
    const pending = this.#shownPending
    if (!pending || !leadAnsweredRequest(this.options.journal, pending.seq)) return
    this.#shownPending = null
    const shown = this.options.settingsShown
    if (shown) this.#shownWrite = this.#shownWrite.then(() => shown(pending.at)).catch(() => { /* The next reply keeps it. */ })
  }
  async idle(): Promise<void> {
    for (let tail; tail !== this.#tail || this.#continuation;) { tail = this.#tail; await tail; await this.#continuation }
    await this.#notifications
  }
  #refuse(error: unknown): never {
    const code = (error as { wireCode?: unknown })?.wireCode
    if (typeof code === 'string' && (LEAD_CONTROL_REFUSALS as readonly string[]).includes(code)) throw leadRefusal(code as LeadControlRefusal)
    throw leadRefusal('lead-operation-refused')
  }
  #queue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(async () => {
      const uncapped = this.#uncapped()
      try { return await operation() } finally { if (uncapped && !this.#uncapped()) this.#readNewLimit() }
    }).catch(error => {
      // Not a refusal, and its words are fixed: it leaves as it is, so nobody reads it as "nothing was done".
      if (error instanceof LeadSteerUnsure) throw error
      // Provider, cipher and validation errors may contain user input. Only closed codes leave this owner.
      const code = (error as { wireCode?: unknown })?.wireCode
      if (typeof code === 'string' && (LEAD_CONTROL_REFUSALS as readonly string[]).includes(code)) throw leadRefusal(code as LeadControlRefusal)
      throw leadRefusal('lead-operation-refused')
    })
    this.#tail = next.catch(() => {})
    return next
  }
  #uncapped(): boolean {
    const budget = this.options.journal.state.budget
    return !!budget && leadNoSpendLimit(budget.caps.usdMicros)
  }
  /** Without a limit an unreadable cost held nothing. A goal that has just been given one, from Settings, its own Limits
   * or a card, has to know it now, not at the next reading. Nobody waits for the reading: a slow one never holds the
   * person's Stop, which takes its turn in the same queue. */
  #readNewLimit(): void {
    if (this.#closed) return
    void Promise.resolve().then(() => this.options.meterSpend?.()).catch(() => { /* The next round and the Lead's own requests still check the ledger. */ })
  }
  /** A usage read can finish on its own while Stop takes its turn. */
  async #meterSpend(): Promise<boolean> {
    const goal = this.options.journal.state.goalStartedSeq
    if (this.#pendingStop?.goal === goal) return false
    if (!this.options.meterSpend) return true
    let release!: () => void
    const interrupted = new Promise<false>(resolve => { release = () => resolve(false) })
    const wait = { goal, release }
    this.#spendWaits.add(wait)
    try { return await Promise.race([this.options.meterSpend().then(() => true), interrupted]) }
    catch { return true } // The action still checks the ledger.
    finally { this.#spendWaits.delete(wait) }
  }
  #expectRevision(revision: number): void {
    if (!leadDecisionRevisionMatches(this.options.journal.state, revision)) throw leadRefusal('lead-revision-stale')
  }
  async #settings(): Promise<LeadSettingsProjection> {
    const { policy, budget } = this.options.journal.state
    if (!policy || !budget) throw leadRefusal('lead-unavailable')
    const key = await this.options.service.status('anthropic')
    return parseLeadSettingsProjection({ version: 1, name: this.options.journal.state.name, nameChosen: this.options.journal.state.nameChosen,
      ...(key.agent ? { model: key.agent.model ?? key.agent.name ?? 'agent', runsOn: { name: key.agent.name, ...(key.agent.problem ? { problem: key.agent.problem } : {}), ...(key.agent.retryAt === undefined ? {} : { retryAt: key.agent.retryAt }) } }
        : { model: this.options.model, ...(leadModelName(this.options.model) ? { modelName: leadModelName(this.options.model)! } : {}) }),
      ...(key.unavailable ? { unavailable: key.unavailable, ...(key.unavailableReason ? { unavailableReason: key.unavailableReason } : {}) } : {}),
      follow: this.options.journal.state.follow, key: { configured: key.configured, protection: key.protection === 'file permissions only' ? 'unavailable' : 'encrypted', ...(key.configured && key.readable === false ? { unreadable: true } : {}) }, policy, caps: budget.caps,
      ...(this.options.journal.state.spendLimit ? { spendLimitUsdMicros: this.options.journal.state.spendLimit.usdMicros } : {}) })
  }
  async #projection(liveActions = true): Promise<LeadWindowProjection> {
    // Renewal is opportunistic. A refusal must leave reads and key removal usable.
    try { await this.options.journal.renewPlan(this.options.now(), card =>
      admitLeadCard(this.options.journal.state, card, this.options.project, this.options.model)) } catch { /* Keep the last durable projection readable. */ }
    const settings = await this.#settings()
    let state = this.options.journal.state
    // Settings reads may yield to a journal write. Retry from one coherent revision.
    if (settings.name !== state.name || settings.policy.revision !== state.policy?.revision || JSON.stringify(settings.caps) !== JSON.stringify(state.budget?.caps) || settings.spendLimitUsdMicros !== state.spendLimit?.usdMicros || JSON.stringify(settings.follow) !== JSON.stringify(state.follow)) return this.#projection(liveActions)
    if (this.#failedRevision === state.seq) throw leadRefusal('lead-projection-failed')
    // The disk is asked now and then for a window's read, and at once for a turn that stopped on it since. Any other
    // notification, which may come many times a second, says what was found last.
    const stood = state.managementReason === PROJECT_CLOSED, read = this.#projectRead
    if (this.#projectClosed === undefined || (liveActions || stood) && performance.now() - read.at >= PROJECT_READ_MS || stood && !this.#projectClosed && read.seq !== state.seq) await this.#readProject()
    let thread: ReturnType<typeof leadWindowThread>
    // Journaled tool reads and wake rows do not change worker requests or check
    // evidence. Only notifications may reuse these facts; window reads stay live.
    const scope = JSON.stringify([state.contract, state.runs]), generation = this.#actionsGeneration
    const personActions = !liveActions && this.#actions?.scope === scope && this.#actions.generation === generation
      ? this.#actions.value : await this.options.readPersonActions?.() ?? []
    if (generation === this.#actionsGeneration) this.#actions = { scope, generation, value: personActions }
    const latest = this.options.journal.state
    if (latest.seq !== state.seq) {
      // Journaled reads and wake bookkeeping can advance while live actions
      // are read. Publish those updates together instead of rereading evidence
      // once per superseded notification. A changed action scope or settings
      // still needs a new coherent read.
      if (JSON.stringify([state.contract, state.runs]) !== JSON.stringify([latest.contract, latest.runs]) ||
        settings.name !== latest.name || settings.nameChosen !== latest.nameChosen || settings.policy.revision !== latest.policy?.revision ||
        JSON.stringify(settings.caps) !== JSON.stringify(latest.budget?.caps) || settings.spendLimitUsdMicros !== latest.spendLimit?.usdMicros || JSON.stringify(settings.follow) !== JSON.stringify(latest.follow)) return this.#projection(liveActions)
      state = latest
    }
    if (this.#failedRevision === state.seq) throw leadRefusal('lead-projection-failed')
    // The journal keeps why a wait began. A key known by now to be unreadable is shown as that: no unlocking ends it, and its way out is Settings.
    if (settings.key.unreadable && state.managementReason === 'lead-request-key-locked') state = { ...state, managementReason: 'lead-request-key-unreadable' }
    const waiting = this.options.waiting?.shown(id => state.sends.some(send => send.key === id))
    try { thread = leadWindowThread(state, this.options.project, settings, this.options.now(), [
      ...(this.options.readWorkerApprovals?.() ?? []), ...leadApprovalCards(personActions, state.contract?.digest ?? '')], waiting ? Buffer.byteLength(JSON.stringify(waiting)) : 0) }
    catch { this.#failedRevision = state.seq; throw leadRefusal('lead-projection-failed') }
    // It stands before every other wait: whatever the person does about those is refused while the folder is not open.
    const closed = this.#projectClosed === true && !settings.unavailable && !this.#inFlight()
    const wayOut = settings.unavailable || closed && this.#wayOut(state) === 'resume' ? null : this.#wayOut(state)
    const waitReason = closed ? PROJECT_CLOSED : hasUncertainLeadChatEffect(state) && !state.chatEffectsAcknowledged ? 'lead-chat-effect-uncertain' : state.phase === 'waiting-for-user' && state.managementReason !== PROJECT_CLOSED && (LEAD_MANAGEMENT_REASONS as readonly (string | null)[]).includes(state.managementReason)
      ? state.managementReason : null
    const running = leadProgress(state), team = leadRunTeam(state)
    // The journal keeps no clock for the phase change; the host remembers when it first saw this goal run.
    const goal = state.budget?.logicalGoalId ?? null
    if (!running) this.#runningSince = null
    else if (this.#runningSince?.goal !== goal) this.#runningSince = { goal, at: this.options.now() }
    const progress = running && this.#runningSince ? { ...running, since: this.#runningSince.at } : running
    const presence = running ? this.options.readPresence?.() ?? null : null
    if (this.#steers.goal !== goal) this.#steers = { goal, list: [] }
    const steers = this.#steers.list.slice(-64)
    const auditFailed = state.managementReason === 'lead-worker-audit-failed'
    const approvalHistory = boundLeadApprovalHistory(state.workerApprovals.map(rule => ({ ...rule, entries: auditFailed ? leadWorkerApprovalEntries(rule) : rule.entries ?? [] })))
    const requestInFlight = this.#inFlight()
    // A recorded desk call can outlive the model request and blocks a new goal.
    const recordedStepInFlight = [...state.attempts.values()].some(attempt => attempt.phase !== 'finished')
    if (!requestInFlight) this.#replySince = null
    else this.#replySince ??= this.options.now()
    const step = this.options.readActiveStep?.() ?? null
    const activity = requestInFlight ? { since: this.#replySince!, method: this.options.readActiveTool?.() ?? null, step: step ?? LEAD_STEP_THINKING } : null
    const { stage, reason: stageReason } = leadThreadStage(state, thread, personActions, waitReason as LeadWindowProjection['waitReason'], requestInFlight, this.options.readChatEffectQueued?.() ?? false)
    const failed = leadRequestFailure(waitReason, leadDisplayName(settings.name), this.options.readRateLimit?.() ?? null)
    // The wait's own time, when the record that began it carried one: a failure the journal dated, never the read time.
    const failure = failed && waitReason === state.managementReason && state.managementAt !== null ? { ...failed, at: state.managementAt } : failed
    const result = parseLeadWindowProjection({ stage, stageReason, version: 1, revision: state.seq, thread, settings, wayOut, waitReason,
      ...(this.#canStop(state) ? { canStop: true } : {}), ...(failure && { failure }),
      planConsentExpiresAt: state.consent?.expiresAt ?? null, requestInFlight, ...(recordedStepInFlight && { recordedStepInFlight }), ...(activity && { activity }), ...(waiting && { waiting }), personActions, savedApprovals: approvalHistory.filter(rule => !rule.revoked).map(({ id, target, count, entries, dispatch }) => ({ id, target, count, ...(dispatch && auditFailed ? { uncertain: true } : {}), ...(entries?.length ? { entries } : {}) })), revokedApprovals: approvalHistory.filter(rule => rule.revoked).map(({ id, target, count, entries }) => ({ id, target, count, ...(entries?.length ? { entries } : {}) })), ...(progress && { progress }), ...(team && { team }), ...(presence && { presence }), ...(steers.length && { steers }) })
    try { await this.options.service.assertPublic(result, state.seq) } catch (error) { this.#publicFailure(error) }
    return result
  }
  /**
   * Whether the person's Stop would do something now: end a goal or a reply under way, settle an operation whose outcome
   * nobody knows, or finish a stop that was not confirmed. The window offers its own Stop by the same facts (`LeadPage`),
   * so every surface that goes by this one offers it at the same moments.
   */
  #canStop(state: LeadState): boolean {
    if (hasUncertainLeadChatEffect(state) && !state.chatEffectsAcknowledged) return true
    if (['stopped', 'accepted', 'declined'].includes(state.phase)) return state.phase === 'stopped' && (state.mentionStopOneShot || state.personStopAfterMention || state.personStopProcessSeq !== null)
    return leadHasGoal(state) || this.#inFlight()
  }
  /** Whether a reply is under way, from the message that asked for it until the Lead has said or done all it will. */
  get answering(): boolean { return this.#inFlight() }
  #inFlight(): boolean {
    return this.#requestInFlight || this.options.readRequestInFlight?.() === true
  }
  #resumable(state: LeadState, explicit = false): boolean {
    if (state.orphanedWorkerDispatch && !explicit) return false
    if (state.workerApprovals.some(rule => rule.dispatch) || ['stopped', 'accepted', 'declined', 'following'].includes(state.phase) || state.budget?.stop || state.recoveryBlocked || this.#inFlight()) return false
    const cards = state.cards.filter(card => !state.decidedCards.includes(`${card.id}:${card.revision}`))
    return !cards.some(card => card.type === 'plan' || card.type === 'result' || card.type === 'waiting' && card.kind === 'person') &&
      (!state.consent || state.consent.expiresAt > this.options.now()) &&
      (state.phase === 'waiting-for-user' || this.#unanswered())
  }
  #wayOut(state: LeadState): LeadWindowProjection['wayOut'] {
    if (['stopped', 'accepted', 'declined'].includes(state.phase) || state.budget?.stop || state.recoveryBlocked) return null
    if (state.cards.some(card => card.type === 'plan' && !state.decidedCards.includes(`${card.id}:${card.revision}`))) return 'decide-plan'
    // The folder can be open again by now. Then the wait is over, and what is left is to go on.
    if (leadWaitNeedsChange(state.managementReason) && state.managementReason !== PROJECT_CLOSED) return null
    if (state.managementReason === 'lead-predecessor-unavailable' || state.managementReason === 'lead-predecessor-unverifiable') return null
    return this.#resumable(state, true) ? 'resume' : null
  }
  async #readProject(): Promise<boolean> {
    const { seq } = this.options.journal.state, closed = await this.options.projectOpen?.() === false
    this.#projectRead = { at: performance.now(), seq }
    return this.#projectClosed = closed
  }
  /** For whoever decides by the Lead being free, which a wait can change: an answer a few seconds old will do. */
  async projectOpenLately(): Promise<boolean> {
    return !(this.#projectClosed === undefined || performance.now() - this.#projectRead.at >= PROJECT_READ_MS ? await this.#readProject() : this.#projectClosed)
  }
  /** Refused before anything is written down: the words stay in the box they were written in, and the open window says why. */
  async #refuseClosedProject(): Promise<void> {
    if (!await this.#readProject()) return
    void this.#notify(true)
    throw leadRefusal('lead-project-closed')
  }
  /**
   * Folders were opened or closed here. The window is told when that changes what the Lead waits on, and a thread that
   * stopped only for this goes on: opening the folder was the person's answer. True when its project is open again.
   */
  projectChanged(): Promise<boolean> { return this.#queue(async () => {
    if (this.#closed) return false
    const before = this.#projectClosed, closed = await this.#readProject(), { journal } = this.options
    const stood = journal.state.phase === 'waiting-for-user' && journal.state.managementReason === PROJECT_CLOSED
    if (closed === before && !stood) return false
    if (!closed && stood && this.#resumable(journal.state, true)) {
      await this.#keepStanding()
      await this.#commitRequest(committed => journal.resume(journal.state.seq, this.#unanswered(), committed), false, PROJECT_CLOSED, false)
    } else void this.#notify(true)
    return !closed
  }) }
  /**
   * Another agent runs the Lead now, or the key in place of one. A wait for the one before is over: what it was stays in
   * the thread, and going on is the person's. Every other wait stands, and a Lead that waits for nothing is told nothing.
   */
  runnerChanged(): Promise<void> { return this.#queue(async () => {
    const { journal } = this.options
    await this.#holdForRunner()
    if (this.#closed || journal.state.phase !== 'waiting-for-user' || !leadWaitForRunner(journal.state.managementReason)) return
    await this.#keepStanding()
    await journal.setManagementPhase('waiting-for-user', 'lead-agent-changed')
  }) }
  /** Another account is signed in to the agent that runs the Lead. */
  accountChanged(): Promise<void> { return this.#queue(() => this.#holdForRunner()) }
  /** What waits was written for who ran the Lead then: whether it goes to another is the person's to say. */
  async #holdForRunner(): Promise<void> {
    const { waiting } = this.options
    if (this.#closed || !waiting?.messages.length || waiting.held) return
    await waiting.hold('runner').catch(() => { /* Held in this desk all the same. */ })
    void this.#notify(true)
  }
  /** A press may be what found the key unreadable, and the journal does not move: the open window is told, so its card changes too. */
  #refuseUnreadable(): never {
    void this.#notify(true)
    throw leadRefusal('lead-key-unreadable')
  }
  #publicFailure(error: unknown): never {
    const code = (error as { wireCode?: unknown })?.wireCode
    throw leadRefusal(code === 'lead-protection-unavailable' || code === 'lead-key-locked' ? code : 'lead-secret-refused')
  }
  #unanswered(): boolean {
    const state = this.options.journal.state
    // A desk wake the Lead let pass is not the person's message left unanswered: Resume would only wake it again.
    const last = state.messages.findLast(message => message.role === 'user' || message.role === 'assistant')
    return !this.#continuation && last?.role === 'user' && !last.wake
  }
  /**
   * Whether the person wrote more than once since the Lead last answered, and it had not begun on the earlier message:
   * one it has called a tool for is under way in `conversation`, and goes on beside the new one.
   */
  #leftUnanswered(conversation: readonly MessagesTurn[]): boolean {
    const { messages } = this.options.journal.state
    const answered = messages.findLastIndex(message => message.role === 'assistant' && message.reminded === undefined)
    const waiting = messages.slice(answered + 1).filter(message => message.role === 'user' && !message.wake && (message.source ?? 'person') === 'person')
    if (waiting.length < 2) return false
    const from = conversation.findLastIndex(turn => turn.content.some(block => block.type === 'text' && block.text === `${LEAD_PERSON_REFERENCE}${waiting[0]!.id}`))
    return from < 0 || !conversation.slice(from + 1).some(turn => turn.content.some(block => block.type === 'tool_use'))
  }
  /**
   * What became of the wake sent under `key`: `pending` while a request (the host's or the Lead's own tool loop) or a
   * summary may still write after it, `said` once the Lead wrote a message after it before the next user turn (the person's or another wake), and
   * `silent` when it ended without one (quiet, refused or failed).
   */
  wakeOutcome(key: string): 'pending' | 'said' | 'silent' {
    const state = this.options.journal.state, send = state.sends.find(one => one.key === key)
    if (this.#inFlight() || this.#continuation || this.options.context?.compacting) return 'pending'
    const at = send ? state.messages.findIndex(message => message.id === send.messageId) : -1
    if (at < 0) return 'silent'
    // Only the Lead's turn that answers this wake counts: it ends at the next user turn, a person's message or another
    // wake, so a later wake's reply or a queued turn's text never says this one was said.
    const after = state.messages.slice(at + 1), next = after.findIndex(message => message.role === 'user')
    return (next < 0 ? after : after.slice(0, next)).some(message => message.role === 'assistant' && message.text.trim()) ? 'said' : 'silent'
  }
  workerApprovalsChanged(): Promise<void> {
    this.#actionsGeneration++
    return this.#queue(async () => { if (!this.#closed) await this.#notify(true) })
  }
  async readWakes() { const state = this.options.journal.state; return { revision: state.seq, wakes: state.wakes } }
  readThread(): Promise<LeadWindowProjection> { return this.#projection().catch(error => this.#refuse(error)) }
  readSettings(): Promise<LeadWindowProjection> { return this.#projection().catch(error => this.#refuse(error)) }
  revokeApproval(value: { readonly id: string; readonly contractDigest: string }): Promise<LeadWindowProjection> { return this.#queue(async () => {
    const input = parseLeadApprovalRevoke(value)
    if (!this.options.revokeApproval) throw leadRefusal('lead-operation-refused')
    await this.options.revokeApproval(input)
    void this.#notify(true)
    return this.#projection()
  }) }
  perform(value: LeadActionInput): Promise<LeadWindowProjection> { return this.#queue(async () => {
    const input = parseLeadActionInput(value)
    if (input.contractDigest !== this.options.journal.state.contract?.digest) throw leadRefusal('lead-card-stale')
    if (!this.options.performAction) throw leadRefusal('lead-operation-refused')
    await this.options.performAction(input)
    void this.#notify(true)
    return this.#projection()
  }) }
  /** The receipt of a message already sent under this key in these words, for a sender that never got it. */
  sentBefore({ idempotencyKey, text }: LeadThreadSend): LeadSendReceipt | null {
    const { sends, messages } = this.options.journal.state, sent = sends.find(send => send.key === idempotencyKey)
    return sent && messages.some(message => message.id === sent.messageId && message.text === text) ? { messageId: sent.messageId, revision: sent.revision } : null
  }
  /** `automaticTrigger` describes the event an automatic goal opened on; the journal keeps it with the model's text (#2183). */
  send(value: LeadThreadSend, automaticOrigin?: LeadOrigin, automaticProject?: string, automaticTrigger?: LeadMessageTrigger,
    /** Asked right before the message is written down, and before a goal is opened for it: throws when who sent it may no longer. */
    stillAllowed?: () => void) { return this.#queue(() => this.#send(value, automaticOrigin, automaticProject, automaticTrigger, stillAllowed)) }
  async #send(value: LeadThreadSend, automaticOrigin?: LeadOrigin, automaticProject?: string, automaticTrigger?: LeadMessageTrigger, stillAllowed?: () => void): Promise<LeadSendReceipt> {
    const input = parseLeadThreadSend(value), { journal, service, waiting } = this.options
    // The trigger only describes the turn: what fails it is dropped, never a reason to refuse the send (#2183).
    const trigger = automaticOrigin ? fitLeadTrigger(automaticTrigger) : undefined
    if (!automaticOrigin) this.#refuseWords(input)
    else if (leadContainsSecret(input)) throw leadRefusal('lead-secret-refused')
    const previous = journal.state.sends.find(send => send.key === input.idempotencyKey)
    if (previous) return { messageId: previous.messageId, revision: previous.revision }
    // Before anything looks whether the Lead is free, since this takes a moment. An automatic goal may move the Lead to a
    // project of its own, which is looked at there.
    if (!automaticProject || automaticProject === this.options.project.path) await this.#refuseClosedProject()
    // What is typed while the Lead's question holds the others is the answer to it, and goes before them.
    if (input.queue && waiting && !automaticOrigin && (this.#inFlight() || waiting.messages.length && waiting.held !== 'question')) {
      const { idempotencyKey: id, text, device } = input
      if (!waiting.messages.some(message => message.id === id)) {
        try { await service.assertPublic(input) } catch (error) { this.#publicFailure(error) }
        stillAllowed?.()
        if (!await waiting.add({ id, text, ...(device ? { device } : {}) })) throw leadRefusal('lead-request-in-flight')
        void this.#notify(true)
        this.#passOn()
      }
      return { messageId: id, revision: journal.state.seq, waiting: true }
    }
    const origin = automaticOrigin ? parseLeadOrigin(automaticOrigin) : null
    const idle = () => canOfferAutomaticLeadGoal(journal.state, input.idempotencyKey)
    if (origin && !idle()) throw leadRefusal('lead-request-in-flight')
    const newGoal = canBeginLeadGoal(journal.state)
    if (!newGoal && hasUncertainLeadChatEffect(journal.state) && !journal.state.chatEffectsAcknowledged) throw leadRefusal('lead-chat-effect-uncertain')
    if (journal.state.budget?.stop && journal.state.budget.stop.reason !== 'cancelled' && !newGoal) throw leadRefusal('lead-budget-stopped')
    if (['accepted', 'declined', 'stopped'].includes(journal.state.phase) && !newGoal) throw leadRefusal('lead-thread-closed')
    if (this.#inFlight()) throw leadRefusal('lead-request-in-flight')
    let configured: boolean
    const status = await service.status('anthropic', !origin).catch(() => { throw leadRefusal('lead-protection-unavailable') })
    if (status.unavailable) throw leadRefusal('lead-runtime-unsupported')
    configured = status.configured
    refuseForAgent(status)
    if (!configured) throw leadRefusal('lead-key-missing')
    // A key this build cannot read sends nothing either: say so now, where the person can act, never after a request.
    if (status.readable === false) this.#refuseUnreadable()
    // A keystore that did not release the key this time may release it the next: unlock and try again, never enter it again.
    if (status.locked) throw leadRefusal('lead-key-locked')
    try { await service.assertPublic(input) } catch (error) { this.#publicFailure(error) }
    if (origin && !idle()) throw leadRefusal('lead-request-in-flight')
    // Record terminal host observations before the new message, so an earlier
    // request cannot become permission to replace work when it later settles.
    if (!newGoal && journal.state.steps.length && journal.state.steps.every(step => step.state === 'started')) {
      await this.#meterSpend()
    }
    if (newGoal) {
      // Flow cleanup alone cannot prove that the old model process has ended.
      // Retry its stop even after a previous cancellation marker was acknowledged.
      await this.options.stopRequest?.()
      if (this.#continuation) await this.#continuation
      // The person's own message moves the thread on: what it stood on is kept first, where it happened. Only once
      // nothing above can still refuse the message, so a refused one writes nothing.
      stillAllowed?.()
      if (!origin) await this.#keepStanding()
      await journal.beginGoal(this.options.nextId(), this.options.now())
    }
    if (origin && automaticProject && automaticProject !== this.options.project.path) {
      if (!this.options.automaticProject) throw leadRefusal('lead-project-missing')
      await this.options.automaticProject(automaticProject)
    }
    if (origin) {
      if (journal.state.origin && JSON.stringify(journal.state.origin) !== JSON.stringify(origin)) throw leadRefusal('lead-request-in-flight')
      if (!journal.state.origin) await journal.setOrigin(origin, input.idempotencyKey)
    }
    const resume = !newGoal && this.#resumable(journal.state)
    if (journal.state.phase === 'waiting-for-user' && (journal.state.recoveryBlocked ||
      journal.state.consent && journal.state.consent.expiresAt <= this.options.now())) throw leadRefusal('lead-no-person-wait')
    if (!newGoal) stillAllowed?.()
    if (!origin && !newGoal) await this.#keepStanding()
    return this.#commitRequest(async committed => {
      // The surface stays with the person's message (#2166): a tool continuation and every later turn read it there.
      const receipt = await journal.appendMessage(input.idempotencyKey, input.text, origin ? origin.source === 'schedule' ? 'schedule' : 'automatic' : 'person', committed,
        undefined, !origin && input.device ? leadSurfaceOf(input.device) : undefined, trigger)
      if (!origin) this.options.personWrote?.(input.device, receipt.revision)
      if (resume) await journal.resume(undefined, true, committed)
      return receipt
    }, !!origin)
  }
  /** The Lead may be free now: what waits goes in its turn, after everything asked before. */
  #passOn(): void {
    const { waiting } = this.options
    if (this.#passing || this.#closed || !waiting?.messages.length) return
    const answered = () => waiting.held === 'question' && !this.#asksPerson()
    if (!answered() && (waiting.held || this.#inFlight() || this.#continuation)) return
    this.#passing = true
    void this.#queue(async () => {
      this.#passing = false
      if (answered()) { await waiting.hold(null).catch(() => { /* Let go in this desk all the same. */ }); void this.#notify(true) }
      await this.#passWaiting()
    }).catch(() => { /* What did not go still waits. */ })
  }
  /** Sends what waits, the first one first, until the Lead is at work again. `asked`: the person said so, past what the Lead stopped on. */
  async #passWaiting(asked = false): Promise<void> {
    const { journal, waiting } = this.options
    for (let first; !this.#closed && waiting && !waiting.held && !this.#inFlight() && !this.#continuation && (first = waiting.messages[0]);) {
      // What the Lead was doing ended without its answer. Words written for after it are not the answer to that.
      if (!asked && journal.state.phase === 'waiting-for-user' && journal.state.managementReason) {
        await waiting.hold('unfinished')
        void this.#notify(true)
        return
      }
      if (!asked && this.#asksPerson()) {
        await waiting.hold('question')
        void this.#notify(true)
        return
      }
      if (!await this.#passOne(first)) return
    }
  }
  /**
   * The Lead put something to the person after the last thing they said: a question, or a card to decide. Words written
   * before that are no answer to it, and the model would take a waiting "ok, go ahead" for one.
   */
  #asksPerson(): boolean {
    const { messages, cards, decidedCards, cardPositions } = this.options.journal.state
    const said = messages.findLastIndex(message => message.role === 'user' && !message.wake && (message.source === undefined || message.source === 'person'))
    return messages.slice(said + 1).some(message => message.role === 'assistant' && (!!message.ask || !!message.proactive || asksInWords(message.text))) ||
      cards.some(card => (card.type === 'plan' || card.type === 'result' || card.type === 'waiting' && card.kind === 'person') &&
        !decidedCards.includes(`${card.id}:${card.revision}`) && (cardPositions[card.id] ?? 0) > (messages[said]?.revision ?? 0))
  }
  /** False when it did not go, and still waits. */
  async #passOne({ id: idempotencyKey, text, device }: LeadWaitingMessages['messages'][number]): Promise<boolean> {
    const waiting = this.options.waiting!
    try { await this.#send({ idempotencyKey, text, ...(device ? { device } : {}) }) }
    catch (error) {
      const code = (error as { wireCode?: unknown })?.wireCode
      if (code !== 'lead-request-in-flight') await waiting.hold('refused', code)
      void this.#notify(true)
      return false
    }
    await waiting.sent(idempotencyKey).catch(() => { /* It is in the thread, which is what a restart goes by. */ })
    void this.#notify(true)
    return true
  }
  /** The person's own acts on what waits. */
  async changeWaiting(value: LeadWaitingChange): Promise<LeadWindowProjection> {
    const { journal, service, waiting } = this.options
    let input: LeadWaitingChange
    try { input = parseLeadWaitingChange(value) } catch (error) { return this.#refuse(error) }
    if (!waiting) throw leadRefusal('lead-unavailable')
    const shown = (): LeadWaitingMessages['messages'][number] | undefined => {
      const message = 'id' in input ? waiting.messages.find(one => one.id === input.id) : undefined
      if (message ? 'rev' in input && message.rev !== input.rev : input.action === 'edit') throw leadRefusal('lead-waiting-changed')
      return message
    }
    if (input.action === 'now' && shown() && this.#inFlight()) {
      if (leadHasGoal(journal.state)) throw leadRefusal('lead-request-in-flight')
      await this.stop({ expectedRevision: journal.state.seq })
    }
    return this.#queue(async () => {
      const message = shown()
      if (input.action === 'clear') await waiting.clear()
      else if (input.action === 'continue') { await waiting.hold(null); await this.#passWaiting(true) }
      else if (!message) { /* Gone already: it was sent, or taken back elsewhere. */ }
      else if (input.action === 'remove') await waiting.remove(message.id)
      else if (input.action === 'move') await waiting.move(message.id, input.to)
      else if (input.action === 'edit') {
        this.#refuseWords(input)
        try { await service.assertPublic(input) } catch (error) { this.#publicFailure(error) }
        if (!await waiting.edit(message.id, input.text)) throw leadRefusal('lead-request-in-flight')
      // The others follow it, as in a chat.
      } else if (await this.#passOne(message)) await waiting.hold(null).catch(() => { /* It went: a refusal would say it had not. */ })
      void this.#notify(true)
      return this.#projection()
    })
  }
  /** Words the Lead must not get, sent or changed while they wait. */
  #refuseWords(input: { readonly text: string }): void {
    if (leadContainsSecret(input)) throw leadRefusal('lead-secret-refused')
    // A request to keep words aimed at an agent is refused here, before the model reads it: memory is read on every
    // later turn, so the scan every proposal passes runs on the person's request too (docs/decisions.md).
    const kept = leadRememberRequest(input.text, leadDisplayName(this.options.journal.state.name))
    if (kept === null) return
    const scan = leadMemoryScan(kept)
    if (!scan.ok && scan.reason === 'instruction') throw leadRefusal('lead-memory-instruction-refused')
  }
  async #commitRequest<T>(commit: (committed: () => void) => Promise<T>, proactive = false,
    waitReason = this.options.journal.state.managementReason, conversation = true, person = !proactive): Promise<T> {
    let committed = false
    try { return await commit(() => { committed = true; this.#requestInFlight = true; this.#automaticRequest = proactive; if (person) this.#personRequest = true; this.#requestWaitReason = waitReason; this.#requestConversation = conversation }) }
    finally { if (committed) this.#detachContinue() }
  }
  #detachContinue(forcePublication = false): void {
    if (this.#closed) return
    const publishFlight = forcePublication || !this.#requestInFlight
    this.#requestInFlight = true
    if (this.#continuation) { this.#continueAgain = true; return }
    // A timer yields the durable receipt/projection to the caller before any paid work.
    const work = new Promise<void>(resolve => setTimeout(resolve, 0)).then(async () => {
      this.#continueAgain = false
      if (!this.#closed) {
        if (publishFlight) await this.options.journal.settingsChanged()
        await this.#continue()
      }
    }).catch(() => {
      // Even a failed journal write must not become an unhandled detached rejection.
      const revision = this.options.journal.state.seq
      this.#failedRevision = revision
      try { this.options.push({ method: 'lead/changed', params: { version: 1, revision, error: 'lead-projection-failed' } }) } catch { /* Reads carry the same code. */ }
    }).finally(() => {
      if (this.#continuation !== work) return
      this.#continuation = null
      if (this.#continueAgain && !this.#closed) this.#detachContinue(true)
      else { this.#requestInFlight = false; this.#passOn() }
    })
    this.#continuation = work
  }
  async #continue(): Promise<void> {
    const { journal, service } = this.options
    const proactive = this.#automaticRequest, person = this.#personRequest, scheduled = this.#scheduleRequest
    this.#automaticRequest = false; this.#personRequest = false; this.#scheduleRequest = false
    if (['accepted', 'declined', 'stopped'].includes(journal.state.phase) || journal.state.budget?.stop || journal.state.managementReason === 'lead-worker-audit-failed') {
      this.#requestInFlight = false
      await journal.settingsChanged()
      return
    }
    try {
      if (!await this.#meterSpend()) return
      const waitReason = this.#requestWaitReason
      this.#requestWaitReason = null
      const { context } = this.options
      let persons: readonly string[] = []
      // When the request that was sent read the settings; kept only once its reply to the person is stored. A new
      // message from the person supersedes an earlier one still waiting for its reply: this request reads the settings
      // again, and a wake, a reminder or a proactive turn leaves the person's mark to their own reply.
      let settingsShownAt: number | undefined
      if (person) this.#shownPending = null
      const build = async () => {
        // With the context engine the request starts from the stored conversation, tool pairs and all; without it,
        // from the words the person can read. Either way no reasoning from an earlier request is carried.
        const stored = context ? await context.request() : null
        persons = stored?.persons ?? []
        let messages: MessagesTurn[] = stored ? [...stored.messages] : leadHistory(journal.state.messages)
        // Once a plan is approved every request carries the contract, because the standing instructions say it
        // arrives in a message. It is the host's own words, kept in the stored conversation as they are (`kept`), so
        // a later wake still reads the plan's step ids. With the context engine it is stored once: a conversation that
        // already carries it gets no second copy, and one a checkpoint took it from gets it again. Without it, the
        // words the person can read never hold it, so it goes on every request.
        const { contract, steps } = journal.state
        let kept: LeadContextMark | null = null
        // What follows is desk context of this moment: after the cache mark, and stubbed when the step is stored.
        const desk: { type: 'text'; text: string }[] = []
        if (contract) {
          const planned = leadWithPlan(messages, leadApprovedPlan(contract))
          messages = planned.messages; kept = stored ? planned.kept ?? null : null
          // Where the plan stands now (step states, its runs, the open waits) is of this moment, never kept verbatim.
          desk.push(...leadPlanMoment({ contract, steps, runs: leadPlanRuns(journal.state), mayProposeNewPlan: canReplaceLeadPlan(journal.state),
            personActions: await this.options.readPersonActions?.() ?? [] }))
        }
        const recovery = leadRecoveryContext(waitReason)
        if (recovery) desk.push({ type: 'text', text: recovery })
        // Chats the Lead already started or wrote to since its last reply are not in the words above, so a Lead resumed
        // after a silent or failed turn is told, or it reads the request as undone and repeats it.
        const done = journal.state.chatEffectsSinceReply
        if (done.started || done.sent || done.stopped) desk.push({ type: 'text', text: leadEffectsObservation(done) })
        // Before a plan is approved a request still ends in a user turn.
        if (!contract && messages.at(-1)?.role !== 'user' && !desk.length) desk.push({ type: 'text',
          text: 'Continue the conversation from the person\'s latest message. Answer directly or use an ordinary chat for a task. Offer a reviewed plan only when the work needs that workflow; no plan has been approved.' })
        // The work ledger is desk context, read fresh for each request: it closes the request and is never kept in history.
        let work: string | null = null
        try { work = await this.options.readWorkContext?.({ proactive: !!proactive }) ?? null } catch { /* A request without the cards still answers. */ }
        if (work) desk.push({ type: 'text', text: work })
        // Memory as the desk holds it now: the Core in the standing instructions is frozen for the epoch, so a Keep, a No
        // or a Forget since then reaches the model here, every request, and it never calls a declined note recorded.
        let memory: string | null = null
        settingsShownAt = undefined
        // A mark still being written is read as written, never as the one before it; a write that hangs holds no request
        // up for longer than a few seconds, and the request then reads the mark as it stands.
        let wait: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([this.#shownWrite, new Promise<void>(resolve => { wait = setTimeout(resolve, LEAD_SHOWN_WRITE_WAIT_MS) })])
        } finally { clearTimeout(wait) }
        try {
          const note = await this.options.readMemoryContext?.() ?? null
          memory = typeof note === 'string' ? note : note?.text ?? null
          if (note && typeof note === 'object') settingsShownAt = note.settingsShownAt
        } catch { /* A request without it still answers. */ }
        if (memory) desk.push({ type: 'text', text: memory })
        // The conversation still holds the older request, so a Lead that stopped on it goes back to that and never says a
        // word about the new one. Only for a message just written: Resume and the desk's own turns are for the older one.
        if (person && this.#requestConversation && (cutShort(waitReason) || this.#leftUnanswered(messages))) desk.push({ type: 'text', text: LEAD_NEWEST_FIRST })
        // One user turn: the person's words, the plan and the desk's context of this moment are never two turns in a row.
        messages = leadAppendUser(messages, desk)
        return { maxTokens: LEAD_OUTPUT_TOKENS, messages, conversation: this.#requestConversation,
          ...(stored ? { epoch: stored.epoch, ...(stored.base ? { base: stored.base } : {}), ...(stored.stable ? { stable: stored.stable } : {}), ...(kept ? { kept } : {}) } : {}),
          ...(proactive ? { proactive: true } : {}),
          // Only the person's own path is the person's; every other request (a scheduled run, a trigger's) names its source, and one that names none is automatic.
          wakeSource: person ? 'person' as const : scheduled || journal.state.origin?.source === 'schedule' ? 'schedule' as const : 'trigger' as const }
      }
      // A compaction under way finishes first; past the hard line one runs now, whatever else is happening.
      await this.#contextWork
      if (context?.due() === 'hard') await this.#compactContext('hard')
      // Where the journal stood when the request left: a reply of the Lead's stored past it answered this request.
      const sentAt = journal.state.seq
      let result = await service.send(await build())
      // The provider counted more than the window: compact and try once more.
      if (context && result.status === 'failed' && result.reason === 'lead-messages-too-long') {
        await this.#compactContext('overflow')
        result = await service.send(await build())
      }
      // A reply whose step could not be stored still answered the person: store their words with it.
      if (persons.length) try { await context?.settle?.(persons) } catch { /* The next request sends them again. */ }
      if (result.text) await service.assertPublic(result.text)
      if (result.ask) {
        parseLeadMessage({ version: 1, id: 'reply', revision: 1, role: 'assistant', text: result.text ?? '', ask: result.ask, ...(result.proactive ? { proactive: result.proactive } : {}) })
        await service.assertPublic(parseLeadAsk(result.ask))
      }
      this.#requestInFlight = this.#continueAgain
      if ((proactive ? result.proactive : result.text || result.ask) && !['accepted', 'declined', 'stopped'].includes(journal.state.phase)) {
        if (proactive) {
          const report = leadProactiveReport(parseLeadProactiveOutput(result.proactive!), 0, 1, false)
          await service.assertPublic(report)
          await journal.appendModelReply([report.finding, report.caveat, report.ask].join('\n'), report)
        } else {
          await journal.appendModelReply(result.text ?? '', undefined, result.ask, result.refs)
        }
      }
      else if (result.status === 'refused' && !['accepted', 'declined', 'stopped', 'waiting-for-user'].includes(journal.state.phase) && journal.state.budget &&
        leadBudgetWorkHeld(journal.state.budget, this.options.now())) {
        // Explain a ledger or spending-limit hold so a refusal does not leave the message unanswered.
        await journal.setManagementPhase('waiting-for-user', 'lead-budget-unknown')
      }
      else await journal.settingsChanged()
      // The person read a reply from a request that carried the settings: they are no longer news to the Lead. Decided
      // from the journal, since the child stores its reply itself and returns a result without the words (#2170); a
      // reply that comes from the child's continuation after a tool call lands after this, and keeps it then (#2180).
      if (person && !proactive && settingsShownAt !== undefined && result.status === 'completed') {
        this.#shownPending = { at: settingsShownAt, seq: sentAt }
        this.#settleShown()
      }
      this.contextChanged()
    } catch (failure) {
      try { this.options.onFailure?.('request', failure) } catch { /* A log never owns the request. */ }
      this.#requestInFlight = this.#continueAgain
      const revision = journal.state.seq
      // The service may already have latched the repeat-stop wait for this same failure (its exit can land before
      // this catch runs); a generic failure never overwrites it, whichever order the two arrive in.
      // A child that could not start for want of a key is that cause, by name, never a generic failed request.
      const code = (failure as { wireCode?: unknown } | null)?.wireCode
      const reason = code === 'lead-key-missing' ? 'lead-request-key-missing' : code === 'lead-key-unreadable' ? 'lead-request-key-unreadable' : code === 'lead-key-locked' ? 'lead-request-key-locked'
        : code === 'lead-agent-missing' ? 'lead-request-agent-missing' : 'lead-request-failed'
      if (!['accepted', 'declined', 'stopped'].includes(journal.state.phase) && !['lead-child-exited-again', 'lead-worker-completion-unconfirmed'].includes(journal.state.managementReason ?? '')) await journal.setManagementPhase('waiting-for-user', reason)
      if (journal.state.seq === revision) await journal.settingsChanged()
    }
  }
  /**
   * A stop and a request that did not complete are part of the record. Both surfaces draw them from the thread's
   * present state, so the line went the moment the conversation moved on: a stop, then a new message, read as if
   * nothing had been stopped, and a failure was gone after Resume. Just before an admitted message or Resume moves
   * the thread on, the line it stands on is written into the thread, where it happened. While it is still the latest
   * thing nothing is written, and the live line (with its way out) is the only one shown. A thread that cannot take
   * the line moves on without it. True when a line was written.
   */
  async #keepStanding(): Promise<boolean> {
    const state = this.options.journal.state
    const stopped = state.phase === 'stopped' && !state.cards.some(card => card.type === 'stopped' && !state.decidedCards.includes(`${card.id}:${card.revision}`))
    // A failure is one by the projection's own rule: a wait on the person whose reason is a request that did not complete.
    const failure = stopped || state.phase !== 'waiting-for-user' ? null : leadRequestFailure(state.managementReason, leadDisplayName(state.name), this.options.readRateLimit?.() ?? null)
    const budget = state.budget, stop = budget?.stop?.reason ?? 'cancelled'
    const safeguard = stop === 'budget' && !!budget && leadStoppedAtCeiling(budget)
    // Before a plan is agreed there is no goal to name: the same line the page showed live, with the Lead's name.
    const line = stopped ? !leadHasGoal(state) ? leadStopLine(state, stop, safeguard) : safeguard ? 'Stopped by a spending safeguard.' : LEAD_STOP_RECORD[stop] : failure ? leadFailureRecord(failure.detail) : null
    if (!line) return false
    // The line is written when the thread moves on, which may be long after (a message queued while the desk was away);
    // it carries the time of what it records, so a surface dates it there and not at the moment it was written.
    const at = stopped ? state.budget?.stop?.at ?? state.stoppedAt : state.managementAt
    // Already the latest line (an earlier send or Resume wrote it, then did not go through): not written twice.
    const last = state.messages.at(-1)
    if (last?.role === 'system' && last.text === line && (at == null || last.at === at)) return true
    try { await this.options.journal.receipt(line, undefined, undefined, at ?? undefined); return true } catch { return false }
  }

  /** One compaction at a time, the person's request behind it; a failure leaves the conversation as it was. */
  #compactContext(trigger: 'soft' | 'hard' | 'manual' | 'overflow'): Promise<unknown> {
    const context = this.options.context
    if (!context || this.#stopped()) return Promise.resolve()
    const work = this.#contextWork.then(() => context.compact(trigger, input => this.options.service.send(input)))
    this.#contextWork = work.catch(() => {}).finally(() => this.#notify())
    void this.#notify()
    return work.catch(failure => { try { this.options.onFailure?.('compaction', failure) } catch { /* A log never owns a compaction. */ } })
  }
  /**
   * A step was stored: past the soft line, compact once the Lead is idle (no request of the host's and none of the
   * child's in flight), so the person never waits on it. Checked again until idle, at most once a second.
   */
  contextChanged(): void {
    if (!this.options.context || this.#contextCheck || this.#closed) return
    this.#contextCheck = true
    const check = () => {
      this.#contextCheck = false
      if (this.#closed || this.#stopped() || this.options.context?.due() == null) return
      if (this.#continuation || this.options.readRequestInFlight?.() || this.options.context.compacting) { this.contextChanged(); return }
      void this.#compactContext('soft')
    }
    ;(this.options.scheduleContextCheck ?? (run => { setTimeout(run, 1000).unref?.() }))(check)
  }
  /** Stopped, finished or out of budget: no compaction spends. */
  #stopped(): boolean {
    const state = this.options.journal.state
    return ['accepted', 'declined', 'stopped'].includes(state.phase) || !!state.budget?.stop
  }
  /**
   * Before a desk wake, from the child, outside its turn queue: compact past the hard line (`due`), or because the
   * provider refused the wake as too long (`overflow`). True when the stored conversation moved to a new epoch.
   */
  async compactForWake(trigger: 'due' | 'overflow'): Promise<boolean> {
    const context = this.options.context
    if (!context || this.#closed || this.#stopped()) return false
    const before = context.epoch
    await this.#contextWork
    if (trigger === 'overflow' || context.due() === 'hard') await this.#compactContext(trigger === 'overflow' ? 'overflow' : 'hard')
    return context.epoch !== before
  }
  async readContext(): Promise<LeadContextFacts> {
    if (!this.options.context) throw leadRefusal('lead-unavailable')
    return this.options.context.readFacts()
  }
  /** The person's "Summarise now": refused while the Lead is answering, so it never cuts a turn in half. */
  compactContext(): Promise<LeadContextFacts> {
    return this.#queue(async () => {
      const { context } = this.options
      if (!context) throw leadRefusal('lead-unavailable')
      if (this.#continuation || this.options.readRequestInFlight?.() || context.compacting) throw leadRefusal('lead-request-in-flight')
      await this.#compactContext('manual')
      return context.facts()
    })
  }
  /**
   * A person's decision on a card. The Lead withdraws every undecided result
   * while observations coalesce and restores it once it has read them again,
   * so a click can land on a result taken back a moment before. Then the
   * decision waits, outside the queue, for that same card — same id and
   * revision, so the same evidence — to be offered again, and is made on it;
   * a card offered at another revision, or not again within
   * `LEAD_REOFFER_WAIT_MS`, is refused as before. A card a person decided is
   * never waited for, and nothing whose effect began is decided again.
   */
  async decide(decision: LeadCardDecision): Promise<LeadWindowProjection> {
    for (let attempt = 1; ; attempt++) {
      try { return await this.#decideOnce(decision) } catch (error) {
        const code = (error as { wireCode?: unknown })?.wireCode
        if ((code !== 'lead-card-stale' && code !== 'lead-card-decided') || attempt >= 3 ||
          !this.options.journal.withdrawn(decision.cardId, decision.expectedRevision) || !await this.#offeredAgain(decision)) throw error
      }
    }
  }
  /** Resolves true once the card is undecided again at the same revision; false when it moved on or did not come back in time. */
  #offeredAgain(decision: LeadCardDecision): Promise<boolean> {
    const { journal } = this.options, key = `${decision.cardId}:${decision.expectedRevision}`
    return new Promise(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined, detach = () => {}
      const done = (again: boolean) => { if (timer) clearTimeout(timer); detach(); resolve(again) }
      const check = () => {
        const state = journal.state, card = state.cards.find(one => one.id === decision.cardId)
        if (this.#closed || !card || card.revision !== decision.expectedRevision) done(false)
        else if (!state.decidedCards.includes(key)) done(true)
      }
      detach = journal.onChange(check)
      timer = setTimeout(() => done(false), LEAD_REOFFER_WAIT_MS)
      timer.unref?.()
      check()
    })
  }
  #decideOnce(decision: LeadCardDecision): Promise<LeadWindowProjection> { return this.#queue(async () => {
    const { journal } = this.options, state = journal.state
    if (this.options.readWorkerApprovals?.().some(card => card.id === decision.cardId)) throw leadRefusal('lead-worker-approval')
    if ((await this.options.readPersonActions?.() ?? []).some(action => action.kind === 'worker-approval' && action.id === decision.cardId)) throw leadRefusal('lead-worker-approval')
    const card = state.cards.find(card => card.id === decision.cardId)
    if (state.decidedCards.includes(`${decision.cardId}:${decision.expectedRevision}`)) throw leadRefusal('lead-card-decided')
    if (!card) throw leadRefusal('lead-card-stale')
    if (card.type === 'waiting' && card.kind === 'worker-approval') throw leadRefusal('lead-worker-approval')
    if (state.decidedCards.includes(`${card.id}:${card.revision}`)) throw leadRefusal('lead-card-decided')
    try { parseLeadCardDecisionFor(decision, card) } catch { throw leadRefusal('lead-card-stale') }
    if (card.type !== 'plan' && card.contractDigest !== (state.contract?.digest ?? null)) throw leadRefusal('lead-card-stale')
    const commit = async (committed?: () => void) => { await journal.decideCard(decision, card.type === 'plan' && decision.choice === 'approve' ? this.options.now() + LEAD_PLAN_CONSENT_MS : null,
      this.options.stopEffects, card.type === 'waiting' || card.type === 'result' ? async () => {
        const contract = journal.state.contract
        if (!contract || contract.digest !== card.contractDigest) throw leadRefusal('lead-card-stale')
        if (card.type === 'waiting') await this.options.decidePerson(card, decision, contract)
        else if (!(card.publication === 'push' && decision.choice === 'decline')) await this.options.decideResult(card, decision, contract)
      } : undefined, committed)
      if (card.type === 'plan' && decision.choice === 'approve' && card.contract.repeat) {
        try { await this.options.approveRepeat?.(card.id, card.contract, !isLeadPlanRenewal(state, card)) }
        catch { await journal.appendReply('The repeat could not be saved. This approval applies to this run only.') }
      }
    }
    if (card.type === 'plan' && decision.choice === 'approve') await this.#commitRequest(commit, false, null, false)
    else {
      // Result/person validation can read several runs while holding the writer.
      // Give it a fresh spend reading even when the previous one is still young;
      // half of a short freshness window may not cover those evidence reads.
      const budget = journal.state.budget, observed = budget?.observation?.at
      const needsSpend = card.type !== 'plan' && budget && !leadNoSpendLimit(budget.caps.usdMicros) && (card.type === 'result' || card.type === 'waiting' && card.kind === 'person' ||
        observed === undefined || this.options.now() - observed > budget.freshnessMs / 2)
      const interrupted = needsSpend && !await this.#meterSpend()
      if (card.type === 'branch-ownership' && decision.choice === 'reclaim-branch') {
        if (!this.options.reclaimBranch) throw leadRefusal('lead-operation-refused')
        try { await this.options.reclaimBranch(card, decision) } catch { throw leadRefusal('lead-card-stale') }
      } else if (card.type === 'result' && (decision.choice === 'accept-open-pr' || card.publication === 'push' && decision.choice === 'accept')) {
        const requireRunning = () => {
          if (this.#pendingStop?.goal === state.goalStartedSeq || journal.state.phase === 'stopped') throw new Error('lead-decision-stopped')
        }
        if (interrupted) throw leadRefusal('lead-decision-stopped')
        if (!this.options.publishResult || !journal.state.contract) throw leadRefusal('lead-operation-refused')
        try {
          requireRunning()
          await this.options.publishResult(card, decision, journal.state.contract, requireRunning)
        } catch (error) {
          const code = error instanceof Error ? error.message : ''
          throw leadRefusal(code === 'lead-card-stale' || code === 'lead-decision-stopped' ? code : 'lead-operation-refused')
        }
      } else await commit()
    }
    return this.#projection()
  }) }
  raiseBudget(value: LeadBudgetRaise): Promise<LeadWindowProjection> { return this.#queue(async () => {
    const input = parseLeadBudgetRaise(value)
    await this.options.journal.raiseBudget(input.logicalGoalId, input.caps, input.expectedRevision, this.options.now())
    return this.#projection()
  }) }
  /** The person's money limit, or Off. Like a raise it is the person's own decision, so it applies to the goal in hand
   * without a card, behind the same revision fence; it never touches rounds or permissions. */
  setSpendLimit(value: LeadSpendLimitSet): Promise<LeadWindowProjection> { return this.#queue(async () => {
    const input = parseLeadSpendLimitSet(value)
    await this.options.journal.setSpendLimit(input.usdMicros, input.expectedRevision, this.options.now(), this.options.stopEffects)
    // Turned Off, an unreadable cost holds nothing more: a thread that waited on it alone goes on. The setting asks the
    // model nothing itself, so a message left unanswered keeps its Resume. Asked only once earlier writes are in: the
    // wait may be among them, and one for another reason that landed meanwhile is not this one's to end.
    const costOnly = (state: LeadState) => state.managementReason === 'lead-budget-unknown' && !leadBudgetWorkHeld(state.budget, this.options.now()) && this.#wayOut(state) === 'resume'
    if (input.usdMicros === null) await this.options.journal.resume(undefined, false, undefined, costOnly)
    return this.#projection()
  }) }
  /** A schedule slot redeems only a previously person-approved contract, and gets
   * its own logical goal, step ids, budget and fresh host-clock consent. */
  /**
   * A reminder that came due wakes the Lead as a desk wake: a schedule-sourced turn the journal marks `wake`, so no
   * surface draws it as the person's message. One the person asked for (`wake.person`) is said in plain words, like a
   * reply, and the Lead is pressed once more if it stays quiet; the Lead's own check-back keeps the proactive envelope,
   * where silence is a fair answer. `begin` opens a goal first when the thread has closed, the way a scheduled run
   * does. A thread that waits on the person cannot take a wake, so the person's reminder is said there in the Lead's
   * name without a model request, and the thread goes on waiting. False when it cannot go now (a request in flight,
   * an uncertain effect, a waiting thread or one somebody stopped for the Lead's own check-back, no key); the host's timer offers it again.
   */
  remind(key: string, text: string, wake?: { readonly reminder: string; readonly text: string; readonly person: boolean }, begin = false): Promise<boolean> { return this.#queue(async () => {
    const { journal, service } = this.options
    const said = wake?.person ? `You asked me to remind you: ${wake.text.trim().replace(/[.!?]$/, '')}.` : ''
    const sent = journal.state.sends.find(send => send.key === key)
    if (sent) {
      // A desk stopped between the entry and its line writes the line now, for the entry already there, while the
      // thread still waits on the person and nothing came after the entry.
      const messages = journal.state.messages, at = messages.findIndex(message => message.id === sent.messageId)
      if (wake?.person && at >= 0 && messages[at]!.wake && !this.#inFlight() && leadWaitsOnPerson(journal.state) &&
        !messages.slice(at + 1).some(message => message.role === 'user' || message.role === 'assistant' && message.text.trim()))
        await journal.appendReply(said, undefined, undefined, undefined, wake.reminder)
      return true
    }
    if (this.#inFlight() || leadContainsSecret([text, wake?.text ?? ''])) return false
    // Somebody stopped the Lead: its own check-back does not start it again. It waits, still set, until the person is
    // back, also in a thread that a reminder of theirs or a schedule has opened since.
    if (wake && !wake.person && journal.state.held) return false
    const marked = wake ? { kind: 'reminder' as const, reminder: wake.reminder, text: wake.text } : undefined
    if (wake?.person && leadWaitsOnPerson(journal.state)) {
      // Marked as the desk's line: no model wrote it, so it is not the Lead's reply to the chats it started before.
      await journal.appendMessage(key, text, 'schedule', undefined, marked)
      await journal.appendReply(said, undefined, undefined, undefined, wake.reminder)
      return true
    }
    if (this.options.mayWake && !await this.options.mayWake()) {
      // Nobody is there and no agent may work alone. The person's own reminder needs none: the desk says it on time.
      // The Lead's own look at the work waits for them.
      if (!wake?.person || !['draft', 'running', 'following'].includes(journal.state.phase)) return false
      await journal.appendMessage(key, text, 'schedule', undefined, marked)
      await journal.appendReply(said, undefined, undefined, undefined, wake.reminder)
      return true
    }
    const status = await service.status('anthropic').catch(() => null)
    if (!status?.configured || status.unavailable || status.agent && agentRefusal(status)) return false
    if (begin && wake && canBeginLeadGoal(journal.state)) {
      try { await this.options.stopRequest?.() } catch { return false }
      if (this.#continuation) await this.#continuation
      if (!canBeginLeadGoal(journal.state) || this.#inFlight()) return false
      await journal.beginGoal(this.options.nextId(), this.options.now())
      await journal.setOrigin({ source: 'schedule', event: 'work-reminder', subject: wake.reminder, url: null }, key)
    }
    if (hasUncertainLeadChatEffect(journal.state) || journal.state.budget?.stop) return false
    if (!['draft', 'running', 'following'].includes(journal.state.phase)) return false
    const person = wake?.person === true
    await this.#commitRequest(committed => journal.appendMessage(key, text, 'schedule', () => { committed(); this.#scheduleRequest = true }, marked), !person, undefined, true, false)
    return true
  }) }
  runScheduled(task: LeadScheduledTask, slot: number): Promise<{ logicalGoalId: string; approved: boolean; reason?: string }> { return this.#queue(async () => {
    const { journal, service } = this.options
    // By an answer a few seconds old, so that the Lead is not found busy only because of the wait. The request itself asks anew.
    if ((!task.project || task.project === this.options.project.path) && !await this.projectOpenLately()) throw leadRefusal('lead-project-closed')
    if (this.#inFlight() || !(canBeginLeadGoal(journal.state) || journal.state.phase === 'draft' && !journal.state.messages.length)) throw leadRefusal('lead-request-in-flight')
    // The same scan as a typed send: a scheduled title or goal reaches the thread and the model.
    if (leadContainsSecret([task.title, task.goal])) throw leadRefusal('lead-secret-refused')
    const status = await service.status('anthropic')
    refuseForAgent(status)
    if (!status.configured || status.unavailable) throw leadRefusal('lead-key-missing')
    if (status.readable === false) throw leadRefusal('lead-key-unreadable')
    if (status.locked) throw leadRefusal('lead-key-locked')
    if (canBeginLeadGoal(journal.state)) {
      try { await this.options.stopRequest?.() } catch { throw leadRefusal('lead-repeat-cleanup-pending') }
      if (this.#continuation) await this.#continuation
      if (!canBeginLeadGoal(journal.state)) throw leadRefusal('lead-repeat-cleanup-pending')
      await journal.beginGoal(this.options.nextId(), this.options.now())
    }
    if (task.project && task.project !== this.options.project.path) await this.options.automaticProject?.(task.project)
    const key = `schedule-${task.id}-${slot}`
    await journal.setOrigin({ source: 'schedule', event: 'scheduled-run', subject: String(slot), url: null }, key)
    await journal.appendMessage(key, `${LEAD_SCHEDULED}${task.title}${task.goal.trim() === task.title.trim() ? '' : `\n${task.goal}`}`, 'schedule')
    const logicalGoalId = journal.state.budget!.logicalGoalId
    if (!task.approved || !this.options.freezeRepeat || !this.options.validateRepeat) {
      this.#requestInFlight = true; this.#automaticRequest = true; this.#detachContinue()
      return { logicalGoalId, approved: false }
    }
    const reason = await this.options.validateRepeat(task.approved.contract)
    const original = task.approved.contract
    // Each run takes the person's limit as it stands now: a set limit caps the figure the repeat was approved with, Off keeps it.
    const perRun = leadLimitedCaps(journal.state.spendLimit, task.perRunCaps ?? original.caps)
    if (reason) {
      await journal.appendReply(`This run needs your approval: ${reason}`)
      await journal.appendMessage(`${key}-changed`, `${LEAD_REPEAT_REDRAFT} Repeat ${task.every} at ${task.at}, with ${leadNoSpendLimit(perRun.usdMicros) ? 'no spending limit' : `up to ${perRun.usdMicros} microdollars`} and ${perRun.rounds} rounds per run. ${task.goal}`, 'schedule')
      this.#requestInFlight = true; this.#requestConversation = false; this.#detachContinue()
      return { logicalGoalId, approved: false, reason }
    }
    const contract = await this.options.freezeRepeat({ ...original, revision: Math.max(original.revision + 1, journal.state.seq + 1), digest: '0'.repeat(64), policyRevision: journal.state.policy!.revision,
      steps: original.steps.map(step => ({ ...step, id: this.options.nextId() })), caps: perRun })
    const card = await journal.offerCard({ version: 1, id: this.options.nextId(), revision: 1, type: 'plan', contractDigest: contract.digest, contract }, card =>
      admitLeadCard(journal.state, card, this.options.project, this.options.model))
    const recheck = await this.options.validateRepeat(original)
    if (recheck) { await journal.appendReply(`This run needs your approval: ${recheck}`); return { logicalGoalId, approved: false, reason: recheck } }
    await this.#commitRequest(committed => journal.decideCard({ version: 1, cardId: card.id, cardType: 'plan', expectedRevision: card.revision,
      contractDigest: card.contractDigest, choice: 'approve' }, this.options.now() + LEAD_PLAN_CONSENT_MS, this.options.stopEffects, undefined, committed, true), false, null, false, false)
    return { logicalGoalId, approved: true }
  }) }
  updateSettings(value: LeadSettingsUpdate): Promise<LeadWindowProjection | LeadNameReceipt> { return this.#queue(async () => {
    const input = parseLeadSettingsUpdate(value), { journal, service } = this.options
    // Credentials stay exclusive; combined authority changes are preflighted together.
    if (input.name !== undefined && (input.policy !== undefined || input.caps !== undefined || input.follow !== undefined)) throw leadRefusal('lead-settings-combination')
    if (input.credential ? input.name !== undefined || input.policy !== undefined || input.caps !== undefined || input.follow !== undefined : input.name === undefined && !input.policy && !input.caps && !input.follow) throw leadRefusal('lead-settings-combination')
    if (input.name !== undefined) {
      // This closed choice has no authority or untrusted prose. Acknowledge the
      // write without resolving a key; every later full projection still scans.
      await journal.settingsChanged(input.name)
      return parseLeadNameReceipt({ version: 1, revision: journal.state.seq, settings: { name: journal.state.name, nameChosen: journal.state.nameChosen } })
    }
    this.#expectRevision(input.expectedRevision)
    if (input.follow && (input.policy || input.caps)) throw leadRefusal('lead-settings-combination')
    if (input.follow) {
      await journal.settingsChanged(undefined, input.follow)
      return this.#projection()
    }
    if (input.credential) {
      const { provider, key } = input.credential
      if (key === null) await service.deleteKey(provider)
      else {
        const state = journal.state
        if (leadContainsSecret([this.options.waiting?.messages ?? [], state.messages, state.decisionMessages, state.cards.filter(card => !state.decidedCards.includes(`${card.id}:${card.revision}`))], key))
          throw leadRefusal('lead-secret-in-thread')
        await service.setKey(provider, key)
      }
      await journal.settingsChanged(undefined, undefined, 'credential')
    } else {
      try { await service.assertPublic(input) } catch (error) { this.#publicFailure(error) }
      if (input.policy && input.caps) await journal.changePolicyAndBudgetCaps(input.policy, input.caps, input.expectedRevision,
        { policy: this.options.nextId(), caps: this.options.nextId() }, this.options.now(), this.options.stopEffects,
        (state, card) => admitLeadCard(state, card, this.options.project, this.options.model))
      else if (input.policy) await journal.changePolicy(input.policy, input.expectedRevision, this.options.nextId(), card =>
        admitLeadCard(journal.state, card, this.options.project, this.options.model))
      else if (input.caps) await journal.changeBudgetCaps(input.caps, { id: this.options.nextId(), revision: 1 }, this.options.now(), this.options.stopEffects, input.expectedRevision, card =>
        admitLeadCard(journal.state, card, this.options.project, this.options.model))
    }
    return this.#projection()
  }) }
  async stop(value: { readonly expectedRevision: number }): Promise<LeadWindowProjection> {
    let expectedRevision: number
    try { ({ expectedRevision } = parseLeadResume(value)) } catch (error) { return this.#refuse(error) }
    const { journal } = this.options, { goalStartedSeq: goal, seq, completedBudgets } = journal.state
    // A revision from anywhere in this goal still identifies the work the person saw. An older saved thread does not say
    // where a later goal began, so there only a revision since it was opened does.
    const from = goal === 0 && completedBudgets.length ? this.#openedSeq : goal
    if (expectedRevision < from || expectedRevision > seq) throw leadRefusal('lead-revision-stale')
    const pending = { goal }
    this.#pendingStop = pending
    for (const wait of this.#spendWaits) if (wait.goal === goal) wait.release()
    return this.#queue(async () => {
      const state = journal.state
      if (state.goalStartedSeq !== goal) throw leadRefusal('lead-revision-stale')
      if (['accepted', 'declined', 'stopped'].includes(state.phase) && !state.mentionStopOneShot && !state.personStopAfterMention && state.personStopProcessSeq === null &&
        !(hasUncertainLeadChatEffect(state) && !state.chatEffectsAcknowledged)) throw leadRefusal('lead-thread-closed')
      this.#continueAgain = false
      await this.options.waiting?.hold('stopped').catch(() => { /* Held in this desk all the same. */ })
      if (state.mentionStopOneShot) await journal.stopAfterMention(this.options.stopEffects)
      else if (state.personStopAfterMention || state.personStopProcessSeq !== null) await journal.retryPersonStopProcess(this.options.stopEffects)
      else await journal.stop(this.options.stopEffects)
      const personStopSeq = journal.state.personStopProcessSeq
      // The independent Flow cleanup owner may already have cleared its marker.
      // Process cancellation is unconditional and must succeed in its own right.
      if (this.options.personStopRequest) await this.options.personStopRequest(goal, personStopSeq)
      else await this.options.stopRequest?.()
      if (personStopSeq !== null) await journal.completePersonStopProcess(personStopSeq, goal)
      // Cancellation settles the old detached continuation before another goal is admitted.
      if (this.#continuation) await this.#continuation
      return this.#projection()
    }).finally(() => { if (this.#pendingStop === pending) this.#pendingStop = null })
  }
  /**
   * A stop asked for elsewhere than the person's Stop — a comment on the thread that opened this goal — taken exactly as
   * Stop takes it: journaled with where it came from, the goal's owned runs stopped, then the model process ended. `owns`
   * is read on the queue, against the journal as it is then, so a goal begun meanwhile is never the one stopped. False
   * when `owns` refuses or the goal has already ended, and nothing is done.
   */
  stopAsked(from: LeadStopFrom, owns: (state: LeadState) => boolean): Promise<boolean> { return this.#queue(async () => {
    const { journal } = this.options
    if (['accepted', 'declined', 'stopped'].includes(journal.state.phase) || !owns(journal.state)) return false
    this.#continueAgain = false
    await this.options.waiting?.hold('stopped').catch(() => { /* Held in this desk all the same. */ })
    await journal.stop(this.options.stopEffects, from)
    await this.options.stopRequest?.()
    if (this.#continuation) await this.#continuation
    return true
  }) }
  steer(value: { readonly text: string }): Promise<LeadWindowProjection> { return this.#queue(async () => {
    const input = parseLeadSteerInput(value), { journal } = this.options
    if (leadContainsSecret(input)) throw leadRefusal('lead-secret-refused')
    if (journal.state.phase !== 'running' || !this.options.steerWorker) throw leadRefusal('lead-steer-unavailable')
    // Unsure is passed on as it is. Any other failure happened before a seat was asked: nothing was sent.
    const taken = await this.options.steerWorker(input.text).catch((error: unknown) => { if (error instanceof LeadSteerUnsure) throw error; return false })
    if (!taken) throw leadRefusal('lead-steer-unavailable')
    // The words have gone. Whatever fails from here on must not read as a refusal, which would say they had not.
    try {
      const goal = journal.state.budget?.logicalGoalId ?? null
      if (this.#steers.goal !== goal) this.#steers = { goal, list: [] }
      this.#steers.list.push({ id: this.options.nextId(), text: input.text, at: this.options.now(), state: 'acknowledged', after: journal.state.seq })
      void this.#notify(true)
      return this.#projection()
    } catch { throw new LeadSteerUnsure() }
  }) }
  resume(input: { readonly expectedRevision: number }): Promise<LeadWindowProjection> { return this.#queue(async () => {
    const status = await this.options.service.status('anthropic', true)
    if (status.unavailable) throw leadRefusal('lead-runtime-unsupported')
    const parsed = parseLeadResume(input)
    await this.#refuseClosedProject()
    this.#expectRevision(parsed.expectedRevision)
    const reason = this.options.journal.state.managementReason
    if (reason === 'lead-predecessor-unavailable' || reason === 'lead-predecessor-unverifiable') throw leadRefusal('lead-no-person-wait')
    const wayOut = this.#wayOut(this.options.journal.state)
    if (wayOut === 'decide-plan') throw leadRefusal('lead-plan-pending')
    if (this.#inFlight()) throw leadRefusal('lead-request-in-flight')
    if (wayOut !== 'resume') throw leadRefusal('lead-no-person-wait')
    // Resuming without a key the desk can use would only fail the same way: the reason comes back at once, nothing
    // is recorded, and the wait stands as it was.
    refuseForAgent(status)
    if (!status.configured) throw leadRefusal('lead-key-missing')
    if (status.readable === false) this.#refuseUnreadable()
    if (status.locked) throw leadRefusal('lead-key-locked')
    // The line the thread stood on is written first, so the journal's position is read again for the resume itself.
    const kept = await this.#keepStanding()
    await this.#commitRequest(committed => this.options.journal.resume(kept ? this.options.journal.state.seq : parsed.expectedRevision, this.#unanswered(), committed), false, reason, false)
    return this.#projection()
  }) }
}

/** A question in a reply's own words, wherever it stands: a mark at the end of a word, and not one in code or an address. */
const asksInWords = (text: string): boolean => /？|\?(?=["'”’)\]*_]*(?:\s|$))/.test(text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, ' '))

/**
 * The thread waits on the person: a stop they must answer (a failed or held request, a summary to resume from, an
 * uncertain effect, a spent budget) or a plan they have not decided. The loop takes no wake in that state.
 */
function leadWaitsOnPerson(state: LeadState): boolean {
  if (['stopped', 'accepted', 'declined'].includes(state.phase)) return false
  return state.phase === 'waiting-for-user' || state.phase === 'awaiting-plan' || hasUncertainLeadChatEffect(state) || !!state.budget?.stop
}
