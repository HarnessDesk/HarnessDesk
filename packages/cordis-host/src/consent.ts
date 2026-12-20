import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomBytes } from 'node:crypto'

import { Service, type Context } from '@deepseek-ai/cordis'
import {
  actionPlaceholders,
  actionSentenceText,
  consentDeadline,
  consentDetails,
  fillActionSentenceParts,
  PLUGIN_ACTION_LIMITS,
  type ActionSentencePart,
  type ConsentDetail,
  type ConsentMode,
  type PluginAction,
  type ScopeQuery,
  type ToolContribution,
  type ToolResult,
} from '@harnessdesk/protocol'

import type { HostRuntime } from './runtime.js'

/**
 * The person's say over a plugin's declared steps (`plugin-actions.ts` in the
 * protocol), on the plugin side of the line.
 *
 * Two doors lead to one decision. A tool that names an action, or that asks
 * before every call, is decided by the host before its executor runs: the
 * kernel (in this process) or the supervisor (for a plugin in a process of
 * its own) asks the installed `ConsentPort`, and the executor runs only with a
 * single-use token the host issued for that call. And a plugin can ask in the
 * middle of its own work with `ctx.consent.request`, which goes to the same
 * port and hands back a token of its own.
 *
 * The port is the host's: the project's policy, the question on the person's
 * card, the record. Nothing here decides anything; it carries the question
 * there and the answer back, and refuses whenever there is nobody to carry it
 * to.
 */

export type ConsentVerdict = 'yes' | 'no' | 'observe'

/** What the host is asked to decide. Every field is the host's reading, never the plugin's say. */
export interface ConsentQuestion {
  /** The plugin's id. */
  readonly plugin: string
  readonly pluginName: string
  /** The declared action, as read from the manifest the person agreed to. Null for a step the plugin did not declare. */
  readonly action: PluginAction | null
  /** The action id the plugin named when it is not one it declared. */
  readonly named?: string
  readonly sentence: string
  /** The sentence in pieces, its filled values marked as values. Absent for a step the plugin did not declare. */
  readonly parts?: readonly ActionSentencePart[]
  readonly details: readonly ConsentDetail[]
  /** When an unanswered question is read as no. */
  readonly deadlineAt: number
  /** The calling conversation and checkout. */
  readonly scope: ScopeQuery
  /** The call that asks: once it is gone — cancelled, timed out, its turn over — the question is withdrawn, and no yes comes of it. */
  readonly signal?: AbortSignal
}

export interface ConsentAnswer {
  readonly answer: ConsentVerdict
  /** The mode the answer came from: Ask when the person answered, or the policy's Off, Observe or Act. */
  readonly mode: ConsentMode
  /** Why the answer is no, said to the plugin and, through its result, to the agent. */
  readonly reason?: string
}

/** Where a plugin spent a yes it asked for itself (`ctx.consent.use`): kept in the host's record beside the answer. */
export interface ConsentSpend {
  readonly plugin: string
  readonly action: string | null
  readonly sentence: string
  readonly details: readonly ConsentDetail[]
  readonly mode: ConsentMode
  readonly answer: 'yes' | 'observe'
  /** The call it was spent in. */
  readonly scope: ScopeQuery
}

/** The host's decision-maker. Installed once, by whoever holds the person's say. */
export interface ConsentPort {
  decide(question: ConsentQuestion): Promise<ConsentAnswer>
  /** Notes where a yes was spent. Never refuses the spend: the yes was given, and the record says where it went. */
  spent?(spend: ConsentSpend): Promise<void> | void
}

const state: { port: ConsentPort | null; engine: ConsentEngine | null } = { port: null, engine: null }

export const setConsentPort = (port: ConsentPort | null): void => {
  state.port = port
}

/** The port this process installed: how a plugin host's parent answers for a plugin in a process of its own. */
export const consentPort = (): ConsentPort | null => state.port

const NO_ONE_TO_ASK = 'Refused: this step waits for a person, and nothing here can ask one.'

/** The port's answer, or no. A port that fails is a no, never a yes. */
export const decideConsent = async (question: ConsentQuestion): Promise<ConsentAnswer> => {
  const port = state.port
  if (!port) return { answer: 'no', mode: 'ask', reason: NO_ONE_TO_ASK }
  try {
    const answer = await port.decide(question)
    if (answer.answer !== 'yes' && answer.answer !== 'observe') {
      return { answer: 'no', mode: answer.mode, reason: answer.reason ?? 'Refused.' }
    }
    return answer
  } catch (error) {
    return { answer: 'no', mode: 'ask', reason: `Refused: the step could not be put to the person (${error instanceof Error ? error.message : String(error)}).` }
  }
}

// ------------------------------------------------------------------ tokens

/** What a token stands for: one yes or one dry run, for one plugin, for one call or one named step. */
export interface ConsentGrant {
  /** The plugin instance the yes was given to. */
  readonly owner: string
  /** The tool contribution id for a gated call; `action:<id>` for a plugin's own request. */
  readonly target: string
  readonly answer: 'yes' | 'observe'
  readonly mode: ConsentMode
  readonly action: string | null
  readonly sentence: string
  readonly details: readonly ConsentDetail[]
  /** The plugin's id, for the record. */
  readonly plugin?: string
  /** The conversation and checkout the yes was given in: a token is spent there or not at all. */
  readonly scope?: ScopeQuery
  /** What exactly was asked about (`consentRequestDigest`): a token is spent on that or not at all. */
  readonly digest?: string
}

/** What a spend must match, beyond the plugin presenting it. */
export interface ConsentSpendCheck {
  readonly target?: string
  readonly digest?: string
  readonly scope?: ScopeQuery
}

/** The same conversation in the same checkout: runtime, session and folder all as the yes was given. */
const sameCall = (given: ScopeQuery | undefined, now: ScopeQuery): boolean =>
  given !== undefined &&
  String(given.runtime ?? '') === String(now.runtime ?? '') &&
  String(given.sessionId ?? '') === String(now.sessionId ?? '') &&
  (given.workspaceRoot ?? '') === (now.workspaceRoot ?? '')

/** Only the scope fields a spend is matched on, so nothing else a scope carries is kept with a token. */
const callScope = (scope: ScopeQuery): ScopeQuery => ({
  ...(scope.runtime !== undefined ? { runtime: scope.runtime } : {}),
  ...(scope.sessionId !== undefined ? { sessionId: scope.sessionId } : {}),
  ...(scope.workspaceRoot !== undefined ? { workspaceRoot: scope.workspaceRoot } : {}),
})

/** How long an issued token stays good if nobody uses it. The ask itself can wait far longer; this starts at the answer. */
export const CONSENT_TOKEN_TTL_MS = 10 * 60_000

/**
 * Single-use consent tokens. A token is 256 random bits the host made; it is
 * good for exactly one redemption, by the plugin it was issued to, for the
 * target it was issued for, before it expires. Anything else — no token, a
 * token used before, a string nobody issued, another plugin's — redeems as
 * nothing.
 */
export class ConsentLedger {
  readonly #grants = new Map<string, { readonly grant: ConsentGrant; readonly expiresAt: number }>()
  readonly #now: () => number

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  issue(grant: ConsentGrant, ttlMs = CONSENT_TOKEN_TTL_MS): string {
    this.#sweep()
    const token = `hdc_${randomBytes(32).toString('base64url')}`
    const kept = { ...grant, details: Object.freeze([...grant.details]), ...(grant.scope ? { scope: Object.freeze(callScope(grant.scope)) } : {}) }
    this.#grants.set(token, { grant: Object.freeze(kept), expiresAt: this.#now() + ttlMs })
    return token
  }

  /**
   * The grant, once. A token presented by the wrong plugin, for the wrong target, for anything other than what was
   * asked about, or in another conversation or checkout than the one it was given in, stays unredeemed.
   */
  redeem(token: unknown, owner: string, check: string | ConsentSpendCheck = {}): ConsentGrant | null {
    if (typeof token !== 'string') return null
    const held = this.#grants.get(token)
    if (!held) return null
    if (held.expiresAt <= this.#now()) {
      this.#grants.delete(token)
      return null
    }
    const { target, digest, scope } = typeof check === 'string' ? { target: check } as ConsentSpendCheck : check
    if (held.grant.owner !== owner || (target !== undefined && held.grant.target !== target)) return null
    if (digest !== undefined && held.grant.digest !== digest) return null
    if (scope !== undefined && !sameCall(held.grant.scope, scope)) return null
    this.#grants.delete(token)
    return held.grant
  }

  get size(): number {
    this.#sweep()
    return this.#grants.size
  }

  #sweep(): void {
    const now = this.#now()
    for (const [token, held] of this.#grants) if (held.expiresAt <= now) this.#grants.delete(token)
  }
}

/** This process's tokens. One ledger per process: a token never crosses a process boundary as authority. */
export const consentLedger = new ConsentLedger()

/** The token the host issued for the tool call now running, read once by that tool's executor. */
const callToken = new AsyncLocalStorage<string | undefined>()
export const withConsentToken = <T>(token: string | undefined, run: () => T): T => callToken.run(token, run)
export const currentConsentToken = (): string | undefined => callToken.getStore()

/**
 * The agent's tool call now running, as an abort signal: aborted when the call is gone — the agent cancelled it, its
 * bridge gave up, its turn ended or was interrupted. Set by the host around each call; a question the call puts to the
 * person is withdrawn with it, and a yes that arrives after is never acted on.
 */
const callSignal = new AsyncLocalStorage<AbortSignal | undefined>()
export const withToolCallSignal = <T>(signal: AbortSignal | undefined, run: () => T): T => {
  const outer = callSignal.getStore()
  return callSignal.run(outer && signal ? AbortSignal.any([outer, signal]) : signal ?? outer, run)
}
export const toolCallSignal = (): AbortSignal | undefined => callSignal.getStore()

/** What a call was gone before: said to the agent when an answer came too late to act on. */
export const CONSENT_WITHDRAWN = 'Not done: the call was gone — cancelled, timed out or its turn over — before the answer could be acted on.'

// ------------------------------------------------------------- a parent's say

/** The decision a plugin host's parent made for one call, carried in that call's frame. */
export interface UpstreamConsent {
  readonly answer: 'yes' | 'observe'
  readonly mode: ConsentMode
  readonly action: string | null
  readonly sentence: string
  readonly details: readonly ConsentDetail[]
}

const upstream = new AsyncLocalStorage<{ readonly grant: UpstreamConsent; used: boolean } | undefined>()

/** Runs one invocation with the decision its frame carried. Called only by the plugin host's frame handler. */
export const withUpstreamConsent = <T>(grant: UpstreamConsent | undefined, run: () => T): T =>
  upstream.run(grant ? { grant, used: false } : undefined, run)

/** The parent's decision for the call now running, taken once. */
export const takeUpstreamConsent = (): UpstreamConsent | null => {
  const held = upstream.getStore()
  if (!held || held.used) return null
  held.used = true
  return held.grant
}

// ------------------------------------------------------------- gated tool calls

/** Whether a tool's every call waits for the host's decision. */
export const toolIsGated = (tool: Pick<ToolContribution, 'requiresApproval' | 'action'>): boolean =>
  tool.requiresApproval === true || tool.action !== undefined

/** The question for one gated call: the declared action's sentence, or a plain one for a step the plugin did not declare. */
export const toolConsentQuestion = (input: {
  readonly plugin: string
  readonly pluginName: string
  readonly actions: readonly PluginAction[]
  readonly tool: Pick<ToolContribution, 'name' | 'title' | 'action'> & { readonly inputSchema?: unknown }
  readonly args: unknown
  readonly scope: ScopeQuery
  readonly now: number
  readonly signal?: AbortSignal
}): ConsentQuestion => {
  const declared = input.tool.action === undefined ? undefined : input.actions.find((action) => action.id === input.tool.action)
  const parts = declared ? fillActionSentenceParts(declared.sentence, input.args) : undefined
  return {
    plugin: input.plugin,
    pluginName: input.pluginName,
    action: declared ?? null,
    ...(input.tool.action !== undefined && !declared ? { named: input.tool.action } : {}),
    sentence: actionSentenceText(parts ?? [{ text: `Run ${input.tool.title ?? input.tool.name}` }]),
    ...(parts ? { parts } : {}),
    // The sentence's own values first, then the tool's parameters in the order it declares them.
    details: consentDetails(input.args, [...(declared ? actionPlaceholders(declared.sentence) : []), ...schemaOrder(input.tool.inputSchema)]),
    deadlineAt: input.now + PLUGIN_ACTION_LIMITS.defaultWaitMs,
    scope: input.scope,
    ...(input.signal ? { signal: input.signal } : {}),
  }
}

/** The parameters a tool's input schema declares, in its order. */
const schemaOrder = (schema: unknown): readonly string[] => {
  const properties = typeof schema === 'object' && schema !== null ? (schema as { properties?: unknown }).properties : undefined
  return typeof properties === 'object' && properties !== null && !Array.isArray(properties) ? Object.keys(properties) : []
}

/** The decision, as the frame to a plugin's own process carries it. Null when the answer is no. */
export const upstreamFrom = (question: ConsentQuestion, answer: ConsentAnswer): UpstreamConsent | null =>
  answer.answer === 'no'
    ? null
    : { answer: answer.answer, mode: answer.mode, action: question.action?.id ?? null, sentence: question.sentence, details: question.details }

/** What a gated tool's executor is handed: whether to do the step or only rehearse it. */
export interface ToolConsent {
  /** `act`: do the step. `observe`: a dry run — stop before anything that cannot be taken back, and say what would have happened. */
  readonly mode: 'act' | 'observe'
  readonly action: string | null
  readonly sentence: string
  readonly details: readonly ConsentDetail[]
}

export const CONSENT_MISSING = 'Refused: this step runs only with the person’s say, and the host gave none for this call.'

/**
 * One line added to a gated call's result when the project's policy, not the person, settled it. A dry run says what
 * the host did — it handed the step to the plugin marked as one — and nothing about what the plugin then did, which the
 * host cannot see.
 */
export const consentResultNote = (grant: Pick<ConsentGrant, 'answer' | 'mode' | 'sentence'>): string | null =>
  grant.answer === 'observe'
    ? `Sent to the plugin as a dry run (\`consent.mode: observe\`): ${grant.sentence}.`
    : grant.mode === 'act'
      ? `Done under this project’s policy (Act): ${grant.sentence}.`
      : null

export const withConsentNote = (result: ToolResult, note: string | null): ToolResult =>
  note === null || !result.ok ? result : { ok: true, content: [...result.content, { type: 'text', text: note }] }

// ------------------------------------------------------------------ ctx.consent

/** The call `ctx.consent` serves: which plugin is running, for which conversation. Set by the kernel around a tool call. */
const consentCall = new AsyncLocalStorage<{ readonly owner: string; readonly scope: ScopeQuery; readonly signal?: AbortSignal } | undefined>()
export const withConsentCall = <T>(owner: string, scope: ScopeQuery, run: () => T): T => {
  const signal = toolCallSignal()
  return consentCall.run({ owner, scope, ...(signal ? { signal } : {}) }, run)
}

/**
 * What a token was issued for: the action and the details, as one digest. `ctx.consent.use` names both again, and the
 * token is good only if they are the same — a yes for one step, or for one build, is not a yes for another.
 */
export const consentRequestDigest = (action: string, details: ConsentRequest['details'] = {}): string =>
  createHash('sha256').update(JSON.stringify([action, Object.keys(details).sort().map((key) => [key, details[key]])])).digest('base64url')

/** What a plugin names when it spends a token: the same action and details it asked about. */
export interface ConsentSpendRequest {
  readonly action: string
  readonly details?: Readonly<Record<string, string | number | boolean>>
}

/** The request, as the plugin hands it over. */
export interface ConsentRequest {
  /** A declared action's id. */
  readonly action: string
  /** Facts the person sees under the sentence; also what fills its `{placeholders}`. */
  readonly details?: Readonly<Record<string, string | number | boolean>>
  /** When to stop waiting, as epoch milliseconds or an ISO time. Unanswered by then is no. Absent: 24 hours. */
  readonly deadline?: number | string
}

/** The answer. `token` is present for yes and observe, good once, for this plugin. */
export interface ConsentResponse {
  readonly answer: ConsentVerdict
  readonly mode: ConsentMode
  readonly token?: string
  readonly reason?: string
}

/** Who a request is from, as the kernel knows it. */
export interface ConsentOwner {
  readonly plugin: string
  readonly pluginName: string
  readonly actions: readonly PluginAction[]
}

/** The plane `ctx.consent` speaks to. In the host, the local one; in a plugin's own process, its parent. */
export interface ConsentEngine {
  request(input: ConsentRequest, owner: string): Promise<ConsentResponse>
  use(token: string, spend: ConsentSpendRequest, owner: string): Promise<boolean>
}

export const setConsentEngine = (engine: ConsentEngine | null): void => {
  state.engine = engine
}

const OUTSIDE_A_CALL = 'Refused: `ctx.consent` asks only during one of this plugin’s own tool calls, for that call’s conversation.'

/** A request's question, for the plugin that made it. Shared by the local engine and a plugin host's parent. */
export const requestConsentQuestion = (
  input: ConsentRequest,
  owner: ConsentOwner,
  scope: ScopeQuery,
  now: number,
  signal?: AbortSignal,
): ConsentQuestion | { readonly refused: string } => {
  const deadlineAt = consentDeadline(input.deadline, now)
  if (deadlineAt === null) return { refused: 'Refused: the step’s deadline is not a time still to come.' }
  const declared = owner.actions.find((action) => action.id === input.action)
  if (!declared && (input.action.length === 0 || input.action.length > PLUGIN_ACTION_LIMITS.namedChars)) {
    return { refused: `Refused: a step is named in 1 to ${PLUGIN_ACTION_LIMITS.namedChars} characters.` }
  }
  const parts = declared ? fillActionSentenceParts(declared.sentence, input.details) : undefined
  return {
    plugin: owner.plugin,
    pluginName: owner.pluginName,
    action: declared ?? null,
    ...(declared ? {} : { named: input.action }),
    sentence: parts ? actionSentenceText(parts) : `Take the step ${actionSentenceText([{ name: 'action', value: input.action }])}`,
    ...(parts ? { parts } : {}),
    details: consentDetails(input.details, declared ? actionPlaceholders(declared.sentence) : []),
    deadlineAt,
    scope,
    ...(signal ? { signal } : {}),
  }
}

/** Decides a request and issues its token, in the process that holds the port. */
export const answerConsentRequest = async (
  input: ConsentRequest | { readonly refused: string },
  instance: string,
  owner: ConsentOwner,
  scope: ScopeQuery,
  ledger: ConsentLedger = consentLedger,
  signal?: AbortSignal,
): Promise<ConsentResponse> => {
  if ('refused' in input) return { answer: 'no', mode: 'ask', reason: input.refused }
  const question = requestConsentQuestion(input, owner, scope, Date.now(), signal)
  if ('refused' in question) return { answer: 'no', mode: 'ask', reason: question.refused }
  const answer = await decideConsent(question)
  if (answer.answer === 'no') return { answer: 'no', mode: answer.mode, reason: answer.reason ?? 'Refused.' }
  // An answer for a call that is gone is not handed to anyone.
  if (signal?.aborted) return { answer: 'no', mode: answer.mode, reason: CONSENT_WITHDRAWN }
  const token = ledger.issue({
    owner: instance,
    target: `action:${input.action}`,
    answer: answer.answer,
    mode: answer.mode,
    action: question.action?.id ?? null,
    sentence: question.sentence,
    details: question.details,
    plugin: owner.plugin,
    scope,
    digest: consentRequestDigest(input.action, input.details),
  })
  return { answer: answer.answer, mode: answer.mode, token }
}

/**
 * Spends a token for the plugin that holds it, in the process that issued it: good only for the action and details it
 * was asked about, in the conversation and checkout it was asked in. The spend is noted in the host's record.
 */
export const spendConsentToken = async (
  token: unknown,
  spend: ReturnType<typeof cleanConsentSpend>,
  instance: string,
  scope: ScopeQuery,
  ledger: ConsentLedger = consentLedger,
): Promise<boolean> => {
  if ('refused' in spend) return false
  const grant = ledger.redeem(token, instance, {
    target: `action:${spend.action}`,
    digest: consentRequestDigest(spend.action, spend.details),
    scope,
  })
  if (!grant) return false
  // Noted before the plugin goes on to the step. The record is the host's to keep; a spend it could not note is still
  // the spend the person allowed.
  await Promise.resolve().then(() => state.port?.spent?.({
    plugin: grant.plugin ?? instance,
    action: grant.action ?? spend.action,
    sentence: grant.sentence,
    details: grant.details,
    mode: grant.mode,
    answer: grant.answer,
    scope: callScope(scope),
  })).catch(() => {})
  return true
}

const localEngine = (lookup: (owner: string) => ConsentOwner | undefined): ConsentEngine => ({
  async request(input, owner) {
    const call = consentCall.getStore()
    const known = lookup(owner)
    if (!call || call.owner !== owner || !known) return { answer: 'no', mode: 'ask', reason: OUTSIDE_A_CALL }
    return answerConsentRequest(input, owner, known, call.scope, consentLedger, call.signal)
  },
  async use(token, spend, owner) {
    const call = consentCall.getStore()
    if (!call || call.owner !== owner || call.signal?.aborted) return false
    return spendConsentToken(token, cleanConsentSpend(spend), owner, call.scope)
  },
})

const NOT_SCALAR = 'Refused: a step’s details are strings, numbers and true or false — nothing else, so the person sees all of what is asked.'

/** Details as given, or why not: every value a string, a finite number or a boolean. Nothing is dropped quietly. */
const asDetails = (value: unknown): ConsentRequest['details'] | { readonly refused: string } => {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { refused: NOT_SCALAR }
  const out: Record<string, string | number | boolean> = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === 'string' || typeof raw === 'boolean' || (typeof raw === 'number' && Number.isFinite(raw))) out[key] = raw
    else return { refused: NOT_SCALAR }
  }
  return out
}

/** The request copied field by field, so nothing else the plugin puts on it travels; or why it cannot be asked. */
export const cleanConsentRequest = (input: unknown): ConsentRequest | { readonly refused: string } => {
  const source = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {}
  const details = asDetails(source['details'])
  if (details && 'refused' in details) return details as { readonly refused: string }
  const deadline = source['deadline']
  return {
    action: String(source['action'] ?? ''),
    ...(details ? { details: details as ConsentRequest['details'] } : {}),
    ...(typeof deadline === 'number' || typeof deadline === 'string' ? { deadline } : {}),
  }
}

/** What a spend names, copied field by field. */
export const cleanConsentSpend = (input: unknown): ConsentSpendRequest | { readonly refused: string } => {
  const source = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {}
  if (typeof source['action'] !== 'string') return { refused: 'Refused: a spend names its action.' }
  const details = asDetails(source['details'])
  if (details && 'refused' in details) return details as { readonly refused: string }
  return { action: source['action'], ...(details ? { details: details as ConsentRequest['details'] } : {}) }
}

/**
 * `ctx.consent` — ask the person, through the project's policy, before a
 * declared step, and get a single-use token back.
 *
 *     const step = { action: 'upload-testing', details: { build: '42', app: 'Notes' } }
 *     const said = await ctx.consent.request(step)
 *     if (said.answer === 'no') return `Not uploaded: ${said.reason}`
 *     if (said.answer === 'observe') return describeWhatWouldHappen()
 *     if (!(await ctx.consent.use(said.token!, step))) return 'Not uploaded: the yes is not good for this.'
 *     await upload()
 *
 * It answers only during one of the plugin's own tool calls, for that call's
 * conversation, and the answer is the host's: the plugin cannot make one. A
 * token is spent on the action and details it was asked about, in that same
 * call's conversation, or not at all.
 */
export class ConsentService extends Service {
  static [Service.tracker] = { associate: 'consent', property: 'ctx' }

  constructor(
    ctx: Context,
    private readonly runtime: HostRuntime,
    private readonly lookup: (owner: string) => ConsentOwner | undefined,
  ) {
    super(ctx, 'consent')
  }

  // No `#private` members: Cordis hands a plugin this service through a proxy, which a private name does not pass.
  async request(input: ConsentRequest): Promise<ConsentResponse> {
    const owner = String(this.runtime.owner(this.ctx).instanceId)
    const clean = cleanConsentRequest(input)
    if ('refused' in clean) return { answer: 'no', mode: 'ask', reason: clean.refused }
    return (state.engine ?? localEngine(this.lookup)).request(clean, owner)
  }

  /**
   * Spends a token, right before the part that cannot be taken back, naming the step it is spent on: the same action
   * and details the request asked about. True once; false for anything not good now, or not good for this.
   */
  async use(token: string, spend: ConsentSpendRequest): Promise<boolean> {
    const owner = String(this.runtime.owner(this.ctx).instanceId)
    if (typeof token !== 'string') return false
    const clean = cleanConsentSpend(spend)
    if ('refused' in clean) return false
    return (state.engine ?? localEngine(this.lookup)).use(token, clean, owner)
  }
}
