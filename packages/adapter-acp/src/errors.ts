import {
  isFolderGone, limitSentence, namesCertificate, noAnswerMessage, noConnectionMessage, providerReasonWords, readLimitRefusal, spentLimitOf,
  statedResetOf, tooManyRequestsMessage, type AgentError, type LimitRefusal, type SpentLimit,
} from '@harnessdesk/protocol'
import { AcpError } from '@harnessdesk/transport-acp'

/**
 * Error taxonomy for an ACP turn.
 *
 * A failed turn says what kind of failure it was, so the transcript can offer
 * the one thing that helps — a sign-in, the usage window, the agent's page in
 * Settings, or another try. ACP agents report failures as JSON-RPC errors
 * with few conventions beyond the spec's own codes, so the structured signals
 * are read first and the words only after, and only for the few phrases that
 * cannot mean anything else. When nothing fits the answer is `unknown`: a
 * wrong remedy offered with confidence is worse than none.
 */

/**
 * ACP's own refusal for a session that needs a sign-in first is `-32000
 * auth_required` with the words "Authentication required" — but -32000 is
 * also the head of JSON-RPC's reserved server-error range, and an agent's
 * "internal server error" wears the same number. So the words decide, in
 * the message or in the details the agent attached: Antigravity's
 * server sends the code and the words, a bridge may send the words alone,
 * and a bare -32000 is a failure of some other kind.
 */
const AUTH_REQUIRED_WORDS =
  /authentication required|requires re-authentication|not authenticated|unauthenticated|auth(?:Required|[_ -]required)|login required|sign[- ]?in required|not (?:signed|logged) in|please (?:log|sign) in|(?:log|sign) in to (?:use|continue|access)|authenticate again/i

const MISSING_API_KEY = /\b(?:api key is missing|api key not found|missing api key|no api key found)\b/i
const INVALID_API_KEY = /\b(?:api[_ ]key[_ ](?:invalid|not valid)|invalid api key)\b/i

const said = (error: Error): string => `${error.message}\n${(error as AcpError).details ?? ''}`

/** Providers can wrap an invalid-key response in more than one JSON error envelope. */
export const isRejectedApiKey = (error: unknown): boolean =>
  error instanceof Error && INVALID_API_KEY.test(said(error))

/** Whether an agent refused for want of a sign-in, in its own words. A folder that is gone is the host's word, and its name can say anything. */
export const isAuthRefusal = (error: unknown): boolean => {
  if (!(error instanceof Error) || isFolderGone(error)) return false
  return authRefusalWords(said(error))
}

const authRefusalWords = (text: string): boolean =>
  AUTH_REQUIRED_WORDS.test(text) || MISSING_API_KEY.test(text) || INVALID_API_KEY.test(text)

/** ACP's code for a request that names a session the agent does not have open. */
const UNKNOWN_SESSION = -32002
const SESSION_NOT_FOUND = /\bsession\b[^\n]{0,120}?\bnot found\b|\b(?:unknown|no such) session\b/i

/**
 * Whether an agent's refusal of `session/close` says the session is already
 * gone, which ACP counts as closed: closing is idempotent, an agent should
 * answer a close of an unknown session with an empty result, and a client
 * should take `-32002` as a successful close.
 *
 * Gemini CLI 0.73.0 — the first release with `session/close` — answers a
 * second close of the same session with `-32602 Session not found: <id>`
 * instead (measured). -32602 is every other invalid-params refusal too, so
 * there the words decide.
 */
export const isAlreadyClosed = (error: unknown): boolean => {
  if (!(error instanceof AcpError)) return false
  if (error.code === UNKNOWN_SESSION) return true
  return error.code === -32602 && SESSION_NOT_FOUND.test(said(error))
}

/**
 * An agent whose model catalogue is empty or not ready refuses to open a
 * conversation: OpenCode 2.6.3 answers `session/new` with `-32603 Internal
 * error` and "No models are available" (its `CatalogNotReady`) when the
 * account it runs as has no usable model. The words decide, in the message,
 * the readable details or the structured data, because the code is the
 * generic internal error every other failure wears too.
 */
const NO_MODELS = /\bno models? (?:are |is )?(?:currently )?available\b|\bcatalog[ _-]?not[ _-]?ready\b/i

/** Whether an agent refused because it has no models to offer, in its own words or its error's name. */
export const isNoModelsRefusal = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  if (NO_MODELS.test(said(error))) return true
  const data = error instanceof AcpError ? error.data : undefined
  if (data === undefined || data === null) return false
  try { return NO_MODELS.test(JSON.stringify(data).slice(0, 4_000)) } catch { return false }
}

/** JSON-RPC's codes for a request the agent could not read or does not serve. */
const PROTOCOL_CODES = new Set([-32700, -32600, -32601, -32602])
/** ACP's code for a request the client cancelled. */
const REQUEST_CANCELLED = -32800

/** What the transport says when the agent's process is gone or never started. */
const PROCESS_GONE = /^(?:the agent is not running|agent failed to start|the agent exited)/i

const AUTH_FAILURE = /\b401\b|unauthori[sz]ed|invalid api key|not logged in|\btoken (?:has |is )?expired\b|\brun \/login\b/i
const NETWORK_FAILURE = /econnrefused|econnreset|enotfound|etimedout|eai_again|network (?:error|is unreachable)|fetch failed|socket hang up/i

const ACCESS_REFUSAL = /\b(?:403|forbidden|EACCES|EPERM|(?:access|permission) denied)\b/i
const FOLDER_REFUSAL = /\b(?:ENOTDIR|chdir)\b|\b(?:invalid|missing|inaccessible|unavailable|unknown|no such) (?:working )?(?:directory|cwd|folder|workspace)\b|\b(?:directory|cwd|folder|workspace)\b[^,:{}\n]{0,200}\b(?:not found|does not exist|no longer exists|not (?:absolute|accessible|available)|must be absolute|is (?:missing|invalid)|was (?:removed|deleted))\b/i
const TRANSPORT_REFUSAL = /\b(?:disconnect(?:ed)?|timed?\s*out|cancelled|canceled|broken pipe|EPIPE)\b|\b(?:connection|transport|socket|stream|pipe) (?:was |is )?(?:lost|closed|reset|refused|terminated|error|failure)\b/i

// RPC data can put a diagnostic code beside its display message or inside a cause.
// Inspect only diagnostic fields. Request metadata such as the cwd can contain any words.
const LOAD_DIAGNOSTIC_FIELDS = ['message', 'details', 'reason', 'code', 'errno', 'type', 'kind', 'name', 'syscall',
  'status', 'statusCode', 'status_code', 'httpStatus', 'error', 'cause', 'data', 'response'] as const
const loadDiagnostic = (data: unknown, depth = 0): string => {
  if (typeof data === 'string' || typeof data === 'number') return String(data).slice(0, 2_000)
  if (!data || typeof data !== 'object' || depth >= 4) return ''
  const record = data as Record<string, unknown>
  return LOAD_DIAGNOSTIC_FIELDS.filter(key => Object.hasOwn(record, key))
    .map(key => loadDiagnostic(record[key], depth + 1)).join('\n')
}

/** Unified peers do not promise an error code or message for a saved chat they cannot open. */
export const refusedUnifiedLoad = (error: unknown): boolean => {
  if (!(error instanceof AcpError) || typeof error.code !== 'number' || error.code === REQUEST_CANCELLED || error.exitCode !== undefined) return false
  const data = error.data === undefined ? error.details : loadDiagnostic(error.data)
  // Structured codes often spell the same diagnostic with underscores or dashes.
  const words = `${error.code}\n${error.message}\n${data ?? ''}`
  const diagnostic = `${words}\n${words.replace(/[_-]/g, ' ')}`
  return !authRefusalWords(diagnostic) && !AUTH_FAILURE.test(diagnostic) && !ACCESS_REFUSAL.test(diagnostic) &&
    !FOLDER_REFUSAL.test(diagnostic) && !NETWORK_FAILURE.test(diagnostic) && !TRANSPORT_REFUSAL.test(diagnostic)
}

/**
 * Words that name one kind of failure and nothing else. Read in this order:
 * words that can only mean a spent allowance come first, because a provider
 * may send spent credit as a 429 ("429 You exceeded your current quota,
 * please check your plan and billing details"), which waiting never clears;
 * then an explicit 429 or rate limit wins over the bare word "quota", because
 * a per-minute request quota is a throttle that clears by waiting.
 */
/** Words that say the named model is the problem, not the account or the connection. */
const MODEL_FAILURE = /(?:unknown|invalid|unsupported|unavailable|retired) model|model\b[^\n.]{0,60}(?:not found|not available|unavailable|not supported|unsupported|does not exist|not exist)|model_not_found/i
const MODEL_ACCESS = /\b(?:account|organisation|organization|project)\b[^\n.]{0,96}\b(?:does not have access to|is not (?:allowed|entitled|authorized) to (?:use|access))\b[^\n.]{0,48}\bmodel\b/i
const MODEL_DATA_POLICY = /\b(?:all|every) providers?\b[^\n.]{0,80}\bmodel\b[^\n.]{0,48}\btrains? on request data\b/i

/** Read recognized machine values before falling back to a provider's sentence. */
const structuredLimit = (data: unknown): 'credits' | 'rateLimit' | undefined => {
  if (data === null || typeof data !== 'object') return undefined
  const record = data as Record<string, unknown>
  const nested = record.error
  const error = nested !== null && typeof nested === 'object' ? nested as Record<string, unknown> : undefined
  for (const entry of [record, error]) {
    for (const kind of [entry?.kind, entry?.type, entry?.code]) {
      if (typeof kind !== 'string') continue
      const value = kind.toLowerCase().replace(/[- ]/g, '_')
      if (['credits', 'usage_limit', 'usage_limit_error', 'usage_limit_reached'].includes(value)) return 'credits'
      if (['ratelimit', 'rate_limit', 'rate_limited', 'rate_limit_error'].includes(value)) return 'rateLimit'
    }
  }
  return undefined
}

/**
 * What the agent itself says of the account's window beside a refusal. The Claude Code bridge puts Claude Code's
 * last word on it in `data.rateLimit`: `rejected` is a spent window, unless paid extra usage goes on past it, and
 * anything else is a window still open, so the refusal was a throttle.
 */
const windowOf = (error: unknown): { readonly spent: boolean; readonly resetsAt?: number } | undefined => {
  const data = error instanceof AcpError && error.data !== null && typeof error.data === 'object' ? error.data as Record<string, unknown> : undefined
  const said = data?.['rateLimit']
  if (said === null || typeof said !== 'object') return undefined
  const { status, resetsAt, isUsingOverage, overageStatus } = said as Record<string, unknown>
  if (typeof status !== 'string') return undefined
  return { spent: status === 'rejected' && (isUsingOverage !== true || overageStatus === 'rejected'), ...(typeof resetsAt === 'number' ? { resetsAt } : {}) }
}

/** The refusal read whole (`readLimitRefusal`), wherever the agent put its words. */
const refusalOf = (error: unknown): LimitRefusal | null => error instanceof Error
  ? readLimitRefusal(error.message) ?? readLimitRefusal((error as AcpError).details ?? '') : readLimitRefusal(String(error))

/** What ran out: as the agent's bridge says it (`data.limit`), else as its words do. Undefined when neither names a limit. */
const namedLimit = (error: unknown): SpentLimit | undefined => {
  const data = error instanceof AcpError && error.data !== null && typeof error.data === 'object' ? error.data as Record<string, unknown> : undefined
  const read = refusalOf(error)
  return spentLimitOf(data?.['limit']) ?? (read && !read.throttle ? read.limit : undefined)
}

/** What ran out, for a turn that failed on a usage limit and a refusal that says more of it than that. */
export const refusedLimit = (error: unknown, code: AgentError['code']): SpentLimit | undefined => {
  const limit = code === 'credits' && !isBillingRefusal(code, error) ? namedLimit(error) : undefined
  return limit && Object.keys(limit).length > 0 ? limit : undefined
}

const SNIFFED: readonly (readonly [RegExp, AgentError['code']])[] = [
  [/requires a newer version/i, 'versionGate'],
  [AUTH_FAILURE, 'auth'],
  [/insufficient[_ ]quota|exceeded your current quota|out of credits|insufficient (?:credits?|balance|funds)|credit balance|billing/i, 'credits'],
  [/\b429\b|rate[- ]?limit|too many requests/i, 'rateLimit'],
  [/quota|usage limit|spend cap|\bhit your (?:weekly|daily|session) limit\b/i, 'credits'],
  [MODEL_FAILURE, 'modelUnavailable'],
  [MODEL_ACCESS, 'modelUnavailable'],
  [MODEL_DATA_POLICY, 'modelUnavailable'],
  [NETWORK_FAILURE, 'network'],
]

/**
 * The code for a failure a turn ended on. Pure: an `AcpError`'s JSON-RPC
 * code, exit code and details, or any thrown value's message, in.
 */
export const classifyAcpError = (error: unknown): AgentError['code'] => {
  if (error instanceof AcpError) {
    if (error.exitCode !== undefined) return 'runtimeUnavailable'
    if (error.code === undefined && PROCESS_GONE.test(error.message)) return 'runtimeUnavailable'
    if (error.code === REQUEST_CANCELLED) return 'interrupted'
    const limit = structuredLimit(error.data)
    if (limit) return limit
    // A bridge of the desk's own that watched a turn give up says so by name.
    if (GAVE_UP.has(dataOf(error)?.errorKind)) return 'network'
  }
  const window = windowOf(error)
  if (window?.spent) return 'credits'
  // An empty catalogue is the account's models, not its sign-in: no model to pick is the remedy's subject.
  if (isNoModelsRefusal(error)) return 'modelUnavailable'
  if (isAuthRefusal(error)) return 'auth'
  if (error instanceof AcpError && error.code !== undefined && PROTOCOL_CODES.has(error.code)) return 'protocol'
  const text = error instanceof Error ? said(error) : String(error)
  // A 429 while the agent says the window is open is a throttle, whatever the provider calls it.
  const limit = namedLimit(error)
  if (limit && !(window && /\bAPI Error:/i.test(text))) return 'credits'
  for (const [words, code] of SNIFFED) if (words.test(text)) return code
  return 'unknown'
}

/** How a bridge of the desk's own says a turn gave up, having watched every try (`claude-acp`'s `GaveUp`). */
const GAVE_UP: ReadonlySet<unknown> = new Set(['no_connection', 'no_answer', 'own_words'])

const dataOf = (error: unknown): { errorKind?: unknown; reason?: unknown } | null =>
  error instanceof AcpError && error.data && typeof error.data === 'object' ? error.data as { errorKind?: unknown; reason?: unknown } : null

/**
 * What a turn that gave up says, by the agent's name, and why as it may be
 * asked for; null for a failure that is said as the agent said it.
 */
export const gaveUpOf = (error: unknown, code: AgentError['code'], agent: string): { readonly message: string; readonly reason: string } | null => {
  if (code !== 'network') return null
  const data = dataOf(error)
  if (data && GAVE_UP.has(data.errorKind)) {
    const words = typeof data.reason === 'string' ? data.reason : ''
    // Only the agent's words say what to do: they are the whole of what is said.
    if (data.errorKind === 'own_words') return words ? { message: words, reason: '' } : null
    return { message: data.errorKind === 'no_answer' ? noAnswerMessage(agent) : noConnectionMessage(agent), reason: providerReasonWords(words) }
  }
  const words = error instanceof Error ? said(error) : String(error)
  let all = words
  try { if (data) all = `${words}\n${JSON.stringify(data).slice(0, 4_000)}` } catch { /* Data that cannot be written is not read. */ }
  if (namesCertificate(all)) return null
  const reason = all.replace(/\binternal error\b:?\s*/gi, '').replace(/:?\s*\{[\s\S]*$/, '')
  return { message: noConnectionMessage(agent), reason: providerReasonWords(reason) }
}

/**
 * When a usage limit the turn failed on resets, as the failure's own words
 * state it — for `credits` and `rateLimit` only, and never shown: the text is
 * the agent's, read for one timestamp (`statedResetOf`). OpenCode's spent
 * window, for one, says when it comes back and has no meter to ask (#2331).
 * A window the agent reports beside the refusal gives its own reset when it is
 * spent; the reset of one still open is not when a throttle ends.
 */
export const statedLimitReset = (error: unknown, code: AgentError['code'], now = Date.now()): number | undefined => {
  if (code !== 'credits' && code !== 'rateLimit') return undefined
  const window = windowOf(error)
  const reported = window?.spent && window.resetsAt !== undefined ? statedResetOf(JSON.stringify({ resetsAt: window.resetsAt }), now) : undefined
  if (reported !== undefined) return reported
  const text = !(error instanceof Error) ? String(error) : window ? error.message : said(error)
  // The transport's readable details may omit sibling reset fields. Read only
  // the scalar reset fields from the original data, without displaying them.
  const data = error instanceof AcpError ? error.data : null
  const fields = data && typeof data === 'object' ? Object.entries(data).filter(([key, value]) =>
    /^(?:retry[-_]?after(?:_?ms)?|resets?_?at)$/i.test(key) && (typeof value === 'string' || typeof value === 'number'))
    .map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, 200) : value]) : []
  return statedResetOf(text, now) ?? statedResetOf(JSON.stringify(Object.fromEntries(fields)), now)
}

/**
 * What a turn that failed on a usage limit says, in the host's own words. The
 * agent's refusal is untrusted and, for an ACP agent, often a provider's raw
 * JSON under a bare "Internal error" (#2317): it is read for its reset
 * (`statedLimitReset`) and its kind, and never shown. When the limit resets
 * travels on the turn beside this sentence, for the transcript to say.
 */
export const limitRefusalWords = (agent: string, code: 'credits' | 'rateLimit', error?: unknown): string => {
  // A billing or balance refusal is not a window that comes back: its own reason says what to do (#2511).
  if (isBillingRefusal(code, error)) return billingWords(agent, refusalText(error))
  return code === 'credits' ? limitSentence(agent, refusedLimit(error, code)) : tooManyRequestsMessage(agent)
}

const refusalText = (error: unknown): string => error === undefined ? '' : error instanceof Error ? said(error) : String(error)

/** The provider's reason without response metadata or account settings links. */
export const modelRefusalDetails = (error: unknown): string => {
  const text = refusalText(error)
  if (MODEL_DATA_POLICY.test(text)) return 'The providers that offer this model train on request data, which your current data policy does not allow.'
  const quoted = quotedMessages(text)
  for (const line of [...quoted, ...text.split('\n')]) {
    const reason = line.replace(/^\s*(?:internal\s+)?error\s*:\s*/i, '')
      .replace(/^(?:HTTP|API Error:)\s*\d{3}\s*:?\s*/i, '')
      .split(/https?:\/\/|\s*[{[]/i, 1)[0]?.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
    if (reason && (MODEL_FAILURE.test(reason) || MODEL_ACCESS.test(reason))) return reason.slice(0, 240)
  }
  return 'The provider refused the selected model.'
}

const quotedMessages = (text: string): string[] =>
  [...text.matchAll(/"message"\s*:\s*"((?:[^"\\]|\\.){1,400})"/g)]
    .map((match) => match[1]!.replace(/\\[nrt]/g, ' ').replace(/\\(.)/g, '$1'))

/** Whether a `credits` refusal is about the account's money rather than a usage window: credit to add, no reset to wait for. */
export const isBillingRefusal = (code: string, error: unknown): boolean => {
  const text = refusalText(error)
  // A limit read whole is one, whatever its address or its offers call it.
  const read = refusalOf(error)
  return code === 'credits' && BILLING.test(text) && !SPENT_WINDOW.test(text) && !(read && !read.throttle)
}

/** A `credits` failure that is about the account's money, not a usage window. */
const BILLING = /billing|credit balance|out of credits|insufficient[_ ](?:quota|credits?|balance|funds)|exceeded your current quota/i
/** Words that make it a usage window after all, however the provider names its billing. */
const SPENT_WINDOW = /usage limit|rate[- ]?limit|too many requests|resets?\s+(?:in|at)|try\s+again\s+in|\bwindow\b/i

/**
 * A billing refusal in the agent's own reason, cleaned: the provider's `"message"` when the refusal is its JSON,
 * else the first line that names the billing problem, with any record after it cut, control characters gone and at
 * most 200 characters. With no such sentence it is the host's own, never the raw refusal.
 */
const billingWords = (agent: string, text: string): string => {
  for (const raw of [...quotedMessages(text), ...text.split('\n')]) {
    const plain = raw.replace(/^\s*(?:internal\s+)?error\s*:\s*/i, '').replace(/\s*:?\s*[{[][\s\S]*$/, '')
      .replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200)
    if (plain && BILLING.test(plain)) return `${agent} was refused for billing: ${/[.!?]$/.test(plain) ? plain : `${plain}.`}`
  }
  return `${agent} was refused for its account’s billing or credit balance.`
}
