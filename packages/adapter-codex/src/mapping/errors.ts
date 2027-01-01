import {
  limitSentence, namesCertificate, noConnectionMessage, providerReasonWords, readLimitRefusal, signedOutMessage, statedResetOf,
  withoutGatewayAddress, type AgentError, type TurnRetry,
} from '@harnessdesk/protocol'
import { CodexError, CodexRpcError, type CodexProtocol } from '@harnessdesk/codex'

import { CODEX_NAME } from '../name.js'

/**
 * Error taxonomy.
 *
 * Codex reports failures in three shapes — a `CodexErrorInfo` discriminant on
 * turn errors, a JSON-RPC error object, and free-form message text. The UI wants
 * one stable code per remediation, so this is where the three collapse into
 * `AgentError['code']`.
 */

type CodexErrorInfo = CodexProtocol.v2.CodexErrorInfo

/** The HTTP status Codex forwards on the kinds that have one. */
const statusOf = (info: CodexErrorInfo | null | undefined): number | null => {
  if (typeof info !== 'object' || info === null) return null
  for (const detail of Object.values(info)) {
    const status = (detail as { httpStatusCode?: unknown } | null)?.httpStatusCode
    if (typeof status === 'number') return status
  }
  return null
}

/** Codex's words for a request refused with a 401, whichever kind it arrives under. */
const UNAUTHORIZED = /\bstatus:? 401\b|\b401 unauthorized\b/i

/** Words that put a refusal down to the sign-in, for a 403, which is also what a blocked network, region or model answers. */
const SIGN_IN_RAN_OUT = /\b(?:token|session|sign ?in|login|credentials?)\b[^.\n]{0,40}\b(?:expired|revoked|invalidated|ended)\b|\b(?:expired|revoked|invalidated)\b[^.\n]{0,20}\b(?:token|session|credentials?)\b|\b(?:sign|log)(?:ing)? in again\b|\bnot logged in\b/i
const FORBIDDEN = /\bstatus:? 403\b|\b403 forbidden\b/i

/** Codex tells a retry in its message alone: "Reconnecting... 3/5". */
const retryIn = (message: string): TurnRetry | undefined => {
  const said = /(\d+)\s*\/\s*(\d+)\s*$/.exec(message.trim())
  return said ? { attempt: Number(said[1]), of: Number(said[2]) } : undefined
}

/** What Codex says while it waits for a network it cannot reach. */
const WAITING_FOR_NETWORK = /\bwaiting for network\b/i
/** A request that never got there. */
const UNREACHED = /error sending request|connection (?:failed|refused|reset|aborted)|connection closed by peer|network (?:is )?(?:unreachable|down|error)|no route to host|failed to lookup address|dns error|tcp connect error|broken pipe|econnrefused|enotfound/i
/** The desk's own gateway, saying it could not reach the service behind it: a 502 it made itself. */
const GATEWAY_UNREACHED = /\bgateway: (?:(?:connect|read|write|getaddrinfo) E[A-Z_]+|socket hang up)/

/**
 * Whether nothing answered. A status means something did, unless the desk's own
 * gateway gave it. A stream that broke off can be the service's own failure, so
 * its words have to say it was the way there. A certificate that would not be
 * accepted is never this.
 */
const lostConnection = (info: CodexErrorInfo | null | undefined, words: string, service: string | null): boolean => {
  if (namesCertificate(words)) return false
  if (service !== null && GATEWAY_UNREACHED.test(words)) return true
  if (statusOf(info) !== null) return false
  if (WAITING_FOR_NETWORK.test(words) || UNREACHED.test(words)) return true
  return typeof info === 'object' && info !== null && ('httpConnectionFailed' in info || 'responseStreamConnectionFailed' in info)
}

const fromErrorInfo = (info: CodexErrorInfo | null | undefined): AgentError['code'] | null => {
  if (info === null || info === undefined) return null
  if (typeof info === 'object') {
    if ('httpConnectionFailed' in info || 'responseStreamConnectionFailed' in info) return 'network'
    if ('responseStreamDisconnected' in info || 'responseTooManyFailedAttempts' in info) {
      return 'network'
    }
    if ('activeTurnNotSteerable' in info) return 'protocol'
    return 'unknown'
  }
  switch (info) {
    case 'usageLimitExceeded':
    case 'apiKeySpendLimitExceeded':
    case 'projectSpendLimitExceeded':
    case 'organizationSpendLimitExceeded':
      return 'credits'
    case 'unauthorized':
      return 'auth'
    case 'serverOverloaded':
    case 'rateLimitExceeded':
      return 'rateLimit'
    case 'sandboxError':
      return 'sandboxDenied'
    // 0.167: a model the provider does not know is terminal, and a capacity
    // failure caused by policy is not a busy server — neither clears by
    // waiting, so neither is read as a rate limit that would be retried.
    case 'modelNotFound':
    case 'policyCapacityUnavailable':
    case 'internalServerError':
    case 'badRequest':
    case 'contextWindowExceeded':
    case 'cyberPolicy':
    case 'threadRollbackFailed':
      return 'unknown'
    default:
      return 'unknown'
  }
}

/**
 * Last-resort classification from message text.
 *
 * Codex sometimes forwards an upstream error body verbatim with
 * `codexErrorInfo: "other"` — the version gate in particular arrives that way
 * ("The 'gpt-5.6-sol' model requires a newer version of Codex"), and it is a
 * case the user must be told how to fix.
 */
const fromMessage = (message: string): AgentError['code'] => {
  const text = message.toLowerCase()
  if (text.includes('requires a newer version')) return 'versionGate'
  if (text.includes('out of credits') || text.includes('add credits')) return 'credits'
  // Codex's own words for a workspace that has run out: "You hit your spend
  // cap set by the owner of your workspace." Measured 2026-09-06, mid-review,
  // on codex-cli 0.149.0 — it arrives with no usable discriminant, and read as
  // `unknown` it was indistinguishable from a crash.
  if (text.includes('spend cap') || text.includes('usage limit')) return 'credits'
  if (text.includes('rate limit') || text.includes('too many requests')) return 'rateLimit'
  if (text.includes('unauthorized') || text.includes('not logged in') || text.includes('sign in')) {
    return 'auth'
  }
  if (/(?:unknown|invalid|unsupported|unavailable) model|model_not_found|model\b[^\n.]{0,60}(?:not found|not available|does not exist|is not supported)/.test(text)) return 'modelUnavailable'
  if (text.includes('sandbox') && text.includes('denied')) return 'sandboxDenied'
  if (text.includes('interrupted') || text.includes('cancelled')) return 'interrupted'
  if (text.includes('econnrefused') || text.includes('network') || text.includes('timed out')) {
    return 'network'
  }
  return 'unknown'
}

export const mapTurnError = (
  given: {
    message: string
    codexErrorInfo?: CodexErrorInfo | null
    additionalDetails?: string | null
    misalignment?: CodexProtocol.v2.MisalignmentErrorDetails | null
  },
  willRetry = false,
  /** The model service the thread is on, when that service has a key of its own; see `keyedService`. */
  service: string | null = null,
  /** When the turn ended, which a clock time in its refusal counts from. */
  at = Date.now(),
): AgentError => {
  // Before anything reads it: whatever the desk's own gateway answered, its address and token go no further.
  const error = {
    ...given,
    message: withoutGatewayAddress(given.message),
    ...(given.additionalDetails ? { additionalDetails: withoutGatewayAddress(given.additionalDetails) } : {}),
  }
  const fromInfo = fromErrorInfo(error.codexErrorInfo)
  // Message sniffing wins over a bare `other`, which carries no information.
  // A refused sign-in can end as a failed connection or as too many failed
  // attempts, and connecting again never gets past it. A 403 is one only when
  // its words say so: a blocked network or region answers one too, and no
  // sign-in fixes that.
  const status = statusOf(error.codexErrorInfo)
  const forbidden = status === 403 || FORBIDDEN.test(error.message)
  const refused = status === 401 || UNAUTHORIZED.test(error.message) ||
    forbidden && SIGN_IN_RAN_OUT.test(`${error.message}\n${error.additionalDetails ?? ''}`.replaceAll('_', ' '))
  const read = refused ? 'auth' : fromInfo && fromInfo !== 'unknown' ? fromInfo : fromMessage(error.message)
  const throughGateway = service !== null && GATEWAY_UNREACHED.test(error.message)
  const code = read === 'auth' && service !== null ? 'unknown' : throughGateway ? 'network' : read
  if (read === 'auth' && service !== null && !willRetry) {
    // The address can hold the desk's own token for a service it routes to.
    return { message: `The model service${service && ` ${service}`} did not accept its key.`, code, retrying: false, details: humanize(error.message).replace(/,?\s*url: \S+/g, '') }
  }
  // The refusal holds a status, an address and the service's own text.
  if (code === 'auth' && !willRetry) return { message: signedOutMessage(CODEX_NAME), code, retrying: false, details: null }
  // A spent limit is said in the desk's words. Codex's own sell more of it at an address, and name the reset, which is
  // read; one that says anything else, such as whom to ask for a higher cap, is kept as it came.
  const limited = !willRetry && (code === 'credits' || code === 'rateLimit')
  const refusal = limited ? readLimitRefusal(error.message) : null, resetsAt = limited ? statedResetOf(error.message, at) : undefined
  if (refusal && !refusal.throttle) {
    return { message: limitSentence(CODEX_NAME, refusal.limit), code: 'credits', retrying: false, details: null,
      ...(resetsAt === undefined ? {} : { resetsAt }), ...(Object.keys(refusal.limit).length ? { limit: refusal.limit } : {}) }
  }
  const lost = code === 'network' && lostConnection(error.codexErrorInfo, `${error.message}\n${error.additionalDetails ?? ''}`, service)
  // What failed is an address and the transport's own words: kept to be asked for, since a wrong port is the way out.
  if (lost && !willRetry) {
    const why = providerReasonWords([humanize(error.message), error.additionalDetails ?? ''].filter(Boolean).join(' '))
    return { message: noConnectionMessage(CODEX_NAME, service), code, retrying: false, details: null, ...(why ? { providerReason: why } : {}) }
  }
  const counted = willRetry ? retryIn(error.message) : undefined
  const retry = willRetry && lost ? { ...counted, offline: true } : counted
  // 0.153.0: a turn blocked for misalignment carries its own explanation and,
  // when continuing is allowed, the instruction to send as the next turn.
  // Both are the whole point of the block being shown to a person; without
  // them the pane said only that the turn had stopped.
  const misalignment = error.misalignment
  const explanation = misalignment?.detailedExplanation?.trim()
  const steer = misalignment?.steer?.message?.trim()
  const detailLines = [
    ...(error.additionalDetails ? [error.additionalDetails] : []),
    ...(explanation ? [explanation] : []),
    ...(steer ? [`To continue anyway, send: ${steer}`] : []),
  ]
  return {
    message: humanize(error.message),
    code,
    retrying: willRetry,
    ...(retry ? { retry } : {}),
    ...(resetsAt === undefined ? {} : { resetsAt }),
    details: detailLines.length > 0 ? detailLines.join('\n\n') : null,
  }
}

export const mapThrown = (error: unknown): AgentError => {
  if (error instanceof CodexRpcError) {
    return { message: withoutGatewayAddress(error.message), code: fromMessage(error.message), details: null }
  }
  if (error instanceof CodexError) {
    const code: AgentError['code'] =
      error.code === 'notInstalled' || error.code === 'unreadable' || error.code === 'versionTooOld'
        ? 'runtimeUnavailable'
        : error.code === 'crashed' || error.code === 'notRunning' || error.code === 'spawnFailed' || error.code === 'initializeTimeout'
          ? 'runtimeUnavailable'
          : error.code === 'cancelled'
            ? 'interrupted'
            : error.code === 'timeout'
              ? 'network'
              : 'protocol'
    return { message: withoutGatewayAddress(error.message), code, details: null }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { message: withoutGatewayAddress(message), code: fromMessage(message), details: null }
}

/**
 * Codex forwards some upstream errors as a raw JSON body. Showing that to a user
 * is not acceptable, so unwrap the human-readable message when one is in there.
 */
const humanize = (message: string): string => {
  const trimmed = message.trim()
  if (!trimmed.startsWith('{')) return trimmed
  try {
    const parsed = JSON.parse(trimmed) as { error?: { message?: string }; message?: string }
    return parsed.error?.message ?? parsed.message ?? trimmed
  } catch {
    return trimmed
  }
}
