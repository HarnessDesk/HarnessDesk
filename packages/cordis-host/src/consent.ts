import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomBytes } from 'node:crypto'

import {
  actionPlaceholders,
  actionSentenceText,
  consentDeadline,
  consentDetails,
  consentTooLarge,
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

import { callingPlugin, type PluginCaller } from './calling-plugin.js'
import { defineProposal, type ProposalScope } from './proposals.js'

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
  /** The plugin providing the tool when a hook asked for this decision, and its name. */
  readonly toolPlugin?: string
  readonly toolPluginName?: string
  /**
   * The plugin whose call this step is part of, when another plugin called the tool (`ctx.plugins.call`). The person is
   * asked every time and told both names: a lasting yes was given to the plugin that owns the step, not to its caller.
   */
  readonly callingPlugin?: PluginCaller
  /** A matching pre-tool hook requires an explicit answer for this call. */
  readonly hookAsk?: true
  /** Access limits that also require approval of this call. */
  readonly accessReasons?: readonly string[]
  /** The declared action, as read from the manifest the person agreed to. Null for a step the plugin did not declare. */
  readonly action: PluginAction | null
  /** The action id the plugin named when it is not one it declared. */
  readonly named?: string
  readonly sentence: string
  /** The sentence in pieces, its filled values marked as values. Absent for a step the plugin did not declare. */
  readonly parts?: readonly ActionSentencePart[]
  readonly details: readonly ConsentDetail[]
  /** When an unanswered question is read as no. Omit when it waits for the person. */
  readonly deadlineAt?: number
  /** The calling conversation and checkout. */
  readonly scope: ScopeQuery
  /**
   * Exactly what is asked about, from every value in full — never the shortened facts: the same step asked again with
   * the same values has the same digest, and one that differs anywhere, even past what the card shows, has another.
   */
  readonly digest: string
  /** The call that asks: once it is gone — cancelled, timed out, its turn over — the question is withdrawn, and no yes comes of it. */
  readonly signal?: AbortSignal
  /** Whether the registration that asked is still current. */
  readonly current?: () => boolean
  /** Checks that the same checkout is still admitted. */
  readonly recheck?: () => Promise<boolean>
  /** Told when the person's card for this call opens and closes, so a caller with a clock of its own stops it meanwhile. */
  readonly waiting?: (open: boolean) => void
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
  /**
   * Records where a yes was spent, before the step goes ahead. It throws when the line cannot be written, and then the
   * spend is refused: the token stays unspent, and the step waits for a record that can be kept.
   */
  spent(spend: ConsentSpend): Promise<void>
}

const state: { port: ConsentPort | null; engine: ConsentEngine | null } = { port: null, engine: null }

export const setConsentPort = (port: ConsentPort | null): void => {
  state.port = port
}

/** The port this process installed: how a plugin host's parent answers for a plugin in a process of its own. */
export const consentPort = (): ConsentPort | null => state.port

const NO_ONE_TO_ASK = 'Refused: this step waits for a person, and nothing here can ask one.'

/**
 * The question with the plugin that called for it, when one did. A step asked about for one caller is not the same step
 * asked about for another, or for the agent, so its digest says which: a retry takes over a card only of its own caller.
 */
export const askedByPlugin = (question: ConsentQuestion): ConsentQuestion => {
  const caller = callingPlugin()
  return caller ? { ...question, callingPlugin: caller, digest: JSON.stringify([question.digest, 'plugin', caller.id]) } : question
}

/** The port's answer, or no. A port that fails is a no, never a yes. */
export const decideConsent = async (asked: ConsentQuestion): Promise<ConsentAnswer> => {
  const question = askedByPlugin(asked)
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
  /** The tool call that asked, by identity: a token from `ctx.consent` is spent in that same call or not at all. */
  readonly call?: object
}

/** What a spend must match, beyond the plugin presenting it. */
export interface ConsentSpendCheck {
  readonly target?: string
  readonly digest?: string
  readonly scope?: ScopeQuery
  /** The call spending it. A token issued to one call is refused in any other, even in the same conversation. */
  readonly call?: object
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
    // The call is kept by identity, never copied: only that same call is ever the one that asked.
    const kept = { ...grant, details: Object.freeze([...grant.details]), ...(grant.scope ? { scope: Object.freeze(callScope(grant.scope)) } : {}) }
    this.#grants.set(token, { grant: Object.freeze(kept), expiresAt: this.#now() + ttlMs })
    return token
  }

  /**
   * The grant, once. A token presented by the wrong plugin, for the wrong target, for anything other than what was
   * asked about, in another conversation or checkout than the one it was given in, or in another call than the one
   * that asked, stays unredeemed.
   */
  redeem(token: unknown, owner: string, check: string | ConsentSpendCheck = {}): ConsentGrant | null {
    return this.take(token, owner, check)?.grant ?? null
  }

  /**
   * As `redeem`, with a way to hand the token back: taken out of the ledger at once, so two spends at the same moment
   * cannot both have it, and put back as it was when what the spend depends on — its record — could not be done.
   */
  take(token: unknown, owner: string, check: string | ConsentSpendCheck = {}): { readonly grant: ConsentGrant; putBack(): void } | null {
    if (typeof token !== 'string') return null
    const held = this.#grants.get(token)
    if (!held) return null
    if (held.expiresAt <= this.#now()) {
      this.#grants.delete(token)
      return null
    }
    const { target, digest, scope, call } = typeof check === 'string' ? { target: check } as ConsentSpendCheck : check
    if (held.grant.owner !== owner || (target !== undefined && held.grant.target !== target)) return null
    if (digest !== undefined && held.grant.digest !== digest) return null
    if (scope !== undefined && !sameCall(held.grant.scope, scope)) return null
    if (held.grant.call !== undefined && held.grant.call !== call) return null
    this.#grants.delete(token)
    return { grant: held.grant, putBack: () => { if (held.expiresAt > this.#now()) this.#grants.set(token, held) } }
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
 * The agent's tool call now running: its life, as an abort signal aborted when the call is gone — the agent cancelled
 * it, its bridge gave up, its turn ended or was interrupted — and, where its caller keeps a clock of its own, how to
 * tell that caller the call is waiting on the person's card. Set by the host around each call; a question the call
 * puts to the person is withdrawn with it, and a yes that arrives after is never acted on.
 */
export interface ToolCallLife {
  readonly signal?: AbortSignal
  readonly waiting?: (open: boolean) => void
}
const callLife = new AsyncLocalStorage<ToolCallLife | undefined>()
/** Runs a call with its life, joined to any it is already inside: gone when either is, and both told when it waits. */
export const withToolCall = <T>(life: ToolCallLife, run: () => T): T => {
  const outer = callLife.getStore()
  const signal = outer?.signal && life.signal ? AbortSignal.any([outer.signal, life.signal]) : life.signal ?? outer?.signal
  const waiting = outer?.waiting && life.waiting
    ? (open: boolean) => { outer.waiting!(open); life.waiting!(open) }
    : life.waiting ?? outer?.waiting
  return callLife.run({ ...(signal ? { signal } : {}), ...(waiting ? { waiting } : {}) }, run)
}
export const withToolCallSignal = <T>(signal: AbortSignal | undefined, run: () => T): T => withToolCall(signal ? { signal } : {}, run)
export const toolCallSignal = (): AbortSignal | undefined => callLife.getStore()?.signal
export const toolCallWaiting = (): ((open: boolean) => void) | undefined => callLife.getStore()?.waiting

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

/** JSON with every object's keys sorted, so one value always reads one way, whatever order it was built in. */
const canonical = (value: unknown): string =>
  Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
    : typeof value === 'object' && value !== null
      ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`
      : JSON.stringify(value) ?? 'null'

const digestOf = (value: unknown): string => createHash('sha256').update(canonical(value)).digest('base64url')

/**
 * The question for one gated call: the declared action's sentence, or a plain one for a step the plugin did not
 * declare. Refused when its arguments are more than the person can be shown in full.
 */
export const toolConsentQuestion = (input: {
  readonly plugin: string
  readonly pluginName: string
  readonly actions: readonly PluginAction[]
  readonly tool: Pick<ToolContribution, 'name' | 'title' | 'action'> & { readonly inputSchema?: unknown }
  readonly args: unknown
  readonly scope: ScopeQuery
  readonly now: number
  readonly signal?: AbortSignal
  readonly waiting?: (open: boolean) => void
}): ConsentQuestion | { readonly refused: string } => {
  const tooLarge = consentTooLarge(input.args)
  if (tooLarge !== null) return { refused: tooLarge }
  const declared = input.tool.action === undefined ? undefined : input.actions.find((action) => action.id === input.tool.action)
  const parts = declared ? fillActionSentenceParts(declared.sentence, input.args) : undefined
  const title = input.tool.title ?? input.tool.name
  return {
    plugin: input.plugin,
    pluginName: input.pluginName,
    action: declared ?? null,
    ...(input.tool.action !== undefined && !declared ? { named: input.tool.action } : {}),
    sentence: actionSentenceText(parts ?? [{ text: /^Run\b/i.test(title) ? title : `Run ${title}` }]),
    ...(parts ? { parts } : {}),
    // The sentence's own values first, then the tool's parameters in the order it declares them.
    details: consentDetails(input.args, [...(declared ? actionPlaceholders(declared.sentence) : []), ...schemaOrder(input.tool.inputSchema)]),
    deadlineAt: input.now + PLUGIN_ACTION_LIMITS.defaultWaitMs,
    scope: input.scope,
    digest: digestOf(['tool', input.tool.name, input.tool.action ?? null, input.args ?? null]),
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.waiting ? { waiting: input.waiting } : {}),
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

/**
 * The call `ctx.consent` serves: which plugin is running, for which conversation. Set by the kernel around a tool call,
 * one object per call — a token issued in it is spent in it, so this object is the call's identity.
 */
interface ConsentCall {
  readonly owner: string
  readonly scope: ScopeQuery
  /** The plugin running, as the kernel knows it now: absent once it is no longer loaded. */
  readonly known: () => ConsentOwner | undefined
  /** Aborted when the call is gone, and once the tool has answered: work it left running is no longer this call's. */
  readonly signal: AbortSignal
  readonly waiting?: (open: boolean) => void
}
const consentCall = new AsyncLocalStorage<ConsentCall | undefined>()
export const withConsentCall = async <T>(owner: string, scope: ScopeQuery, known: () => ConsentOwner | undefined, run: () => T | Promise<T>): Promise<T> => {
  const outer = toolCallSignal(), waiting = toolCallWaiting()
  const answered = new AbortController()
  const signal = outer ? AbortSignal.any([answered.signal, outer]) : answered.signal
  const call: ConsentCall = { owner, scope, known, signal, ...(waiting ? { waiting } : {}) }
  try {
    return await consentCall.run(call, run)
  } finally {
    answered.abort()
  }
}

/**
 * The tool call of `owner`'s now running in this process, while it runs: what a call to another plugin is made in.
 * `call` is the same object for one tool call, however often it is asked for.
 */
export const runningToolCall = (owner: string): { readonly call: object; readonly scope: ScopeQuery } & ToolCallLife | null => {
  const call = consentCall.getStore()
  return call && call.owner === owner && !call.signal.aborted && call.known() !== undefined
    ? { call, scope: call.scope, signal: call.signal, ...(call.waiting ? { waiting: call.waiting } : {}) }
    : null
}

/**
 * What a token was issued for: the action and every one of the details in full, as one digest. `ctx.consent.use`
 * names both again, and the token is good only if they are the same — a yes for one step, or for one build, is not a
 * yes for another, however alike the two read on a card that cuts long values short.
 */
export const consentRequestDigest = (action: string, details: ConsentRequest['details'] = {}): string =>
  digestOf(['request', action, details])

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
  life: ToolCallLife = {},
): ConsentQuestion | { readonly refused: string } => {
  const deadlineAt = consentDeadline(input.deadline, now)
  if (deadlineAt === null) return { refused: 'Refused: the step’s deadline is not a time still to come.' }
  const declared = owner.actions.find((action) => action.id === input.action)
  if (!declared && (input.action.length === 0 || input.action.length > PLUGIN_ACTION_LIMITS.namedChars)) {
    return { refused: `Refused: a step is named in 1 to ${PLUGIN_ACTION_LIMITS.namedChars} characters.` }
  }
  const tooLarge = consentTooLarge(input.details)
  if (tooLarge !== null) return { refused: tooLarge }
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
    digest: consentRequestDigest(input.action, input.details),
    ...(life.signal ? { signal: life.signal } : {}),
    ...(life.waiting ? { waiting: life.waiting } : {}),
  }
}

/** The call a `ctx.consent` request or spend belongs to, in the process that holds the ledger. */
export interface ConsentCallContext {
  /** The plugin instance asking. */
  readonly instance: string
  /** The call's conversation and checkout. */
  readonly scope: ScopeQuery
  /** The call itself, by identity: the token is issued to it, and spent in it or not at all. */
  readonly call: object
  readonly signal?: AbortSignal
  readonly waiting?: (open: boolean) => void
  readonly ledger?: ConsentLedger
  readonly current?: () => boolean
}

/** Decides a request and issues its token, in the process that holds the port. */
export const answerConsentRequest = async (
  input: ConsentRequest | { readonly refused: string },
  owner: ConsentOwner,
  at: ConsentCallContext,
): Promise<ConsentResponse> => {
  if ('refused' in input) return { answer: 'no', mode: 'ask', reason: input.refused }
  const { instance, scope, signal, ledger = consentLedger } = at
  const question = requestConsentQuestion(input, owner, scope, Date.now(), { ...(signal ? { signal } : {}), ...(at.waiting ? { waiting: at.waiting } : {}) })
  if ('refused' in question) return { answer: 'no', mode: 'ask', reason: question.refused }
  const answer = await decideConsent(at.current ? { ...question, current: at.current } : question)
  if (answer.answer === 'no') return { answer: 'no', mode: answer.mode, reason: answer.reason ?? 'Refused.' }
  // An answer for a call that is gone is not handed to anyone.
  if (signal?.aborted || at.current?.() === false) return { answer: 'no', mode: answer.mode, reason: CONSENT_WITHDRAWN }
  const token = ledger.issue({
    owner: instance,
    call: at.call,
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

/** Said to a plugin whose spend could not be recorded: the step does not go ahead, and the token is still its own. */
export const CONSENT_NOT_RECORDED = 'Not done: the host could not record this step, so it must not go ahead. The yes is unspent; try again once it can be recorded.'

/**
 * Spends a token for the plugin that holds it, in the process that issued it: good only for the action and details it
 * was asked about, in the call, conversation and checkout it was asked in. The spend is recorded first; when the host
 * cannot record it, nothing is spent and the plugin is told so by an error (`CONSENT_NOT_RECORDED`), so a plugin that
 * only checks for `true` still stops.
 */
export const spendConsentToken = async (
  token: unknown,
  spend: ReturnType<typeof cleanConsentSpend>,
  at: Pick<ConsentCallContext, 'instance' | 'scope' | 'call' | 'ledger' | 'signal' | 'current'>,
): Promise<boolean> => {
  if ('refused' in spend || at.signal?.aborted || at.current?.() === false) return false
  const { instance, scope, ledger = consentLedger } = at
  const taken = ledger.take(token, instance, {
    target: `action:${spend.action}`,
    digest: consentRequestDigest(spend.action, spend.details),
    scope,
    call: at.call,
  })
  if (!taken) return false
  const { grant } = taken
  try {
    const port = state.port
    if (!port) throw new Error('nothing here keeps the record')
    await port.spent({
      plugin: grant.plugin ?? instance,
      action: grant.action ?? spend.action,
      sentence: grant.sentence,
      details: grant.details,
      mode: grant.mode,
      answer: grant.answer,
      scope: callScope(scope),
    })
  } catch {
    taken.putBack()
    throw new Error(CONSENT_NOT_RECORDED)
  }
  return !at.signal?.aborted && at.current?.() !== false
}

/** The engine in the process that holds the port: the call the kernel set around the plugin's tool answers for it. */
const localEngine: ConsentEngine = {
  async request(input, owner) {
    const call = consentCall.getStore()
    const known = call?.owner === owner ? call.known() : undefined
    if (!call || !known || call.signal.aborted) return { answer: 'no', mode: 'ask', reason: OUTSIDE_A_CALL }
    return answerConsentRequest(input, known, {
      instance: owner, scope: call.scope, call, ledger: consentLedger, current: () => call.known() !== undefined,
      signal: call.signal, ...(call.waiting ? { waiting: call.waiting } : {}),
    })
  },
  async use(token, spend, owner) {
    const call = consentCall.getStore()
    if (!call || call.owner !== owner || call.signal.aborted) return false
    return spendConsentToken(token, cleanConsentSpend(spend), { instance: owner, scope: call.scope, call, current: () => call.known() !== undefined, signal: call.signal })
  },
}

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

/** What `ctx.consent` offers a plugin that names the `consent` proposal. */
export interface ConsentApi {
  /**
   * Asks the person, by the project's policy, before a step the manifest
   * declares: the answer, the mode that decided and, for a yes, a single-use
   * token.
   */
  request(input: ConsentRequest): Promise<ConsentResponse>
  /**
   * Spends a token, right before the part that cannot be taken back, naming the step it is spent on: the same action
   * and details the request asked about, in the same call. True once; false for anything not good now, or not good for
   * this. Throws when the host cannot record the spend: nothing is spent, and the step must not go ahead.
   */
  use(token: string, spend: ConsentSpendRequest): Promise<boolean>
}

declare module './proposals.js' {
  interface ProposedApis {
    /**
     * The person's say before a declared step (manifest `actions`): Off refuses,
     * Observe answers `observe` for a dry run, Ask puts it to the person, Act
     * goes ahead — by the project's policy. Answers only during one of the
     * plugin's own tool calls. A yes carries a single-use token to spend with
     * `use` right before the part that cannot be taken back, naming the same
     * action and details it asked about; it is good in that call's
     * conversation only.
     */
    readonly consent: ConsentApi
  }
}

/**
 * `ctx.consent` — ask the person, through the project's policy, before a
 * declared step, and get a single-use token back. A proposed API: a plugin
 * gets it by naming `consent` in its manifest's `proposedApi`.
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
 * call, or not at all; `use` throws when the host cannot record the spend,
 * and the token stays unspent. Once the plugin stops, the one it was given
 * answers no to everything.
 */
const consentFor = (scope: ProposalScope): ConsentApi => {
  const owner = String(scope.instanceId)
  let stopped = false
  scope.onDispose(() => { stopped = true })
  return Object.freeze({
    async request(input: ConsentRequest): Promise<ConsentResponse> {
      const clean = cleanConsentRequest(input)
      if ('refused' in clean) return { answer: 'no', mode: 'ask', reason: clean.refused }
      if (stopped) return { answer: 'no', mode: 'ask', reason: OUTSIDE_A_CALL }
      return (state.engine ?? localEngine).request(clean, owner)
    },
    async use(token: string, spend: ConsentSpendRequest): Promise<boolean> {
      if (stopped || typeof token !== 'string') return false
      const clean = cleanConsentSpend(spend)
      if ('refused' in clean) return false
      return (state.engine ?? localEngine).use(token, clean, owner)
    },
  })
}

defineProposal('consent', 'The person’s say before a step the plugin declared, by the project’s policy.', consentFor)
