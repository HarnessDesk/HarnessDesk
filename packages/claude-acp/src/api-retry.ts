/**
 * The retry extension to ACP, agent side. Copied into
 * `@harnessdesk/transport-acp`, the client half, for the same reason as the
 * strings in `own-turn-wire.ts`. Change one, change the other.
 */
export const RETRY_NOTIFICATION = '_harnessdesk/turn/retrying'

/** How long an interrupted turn has to end before the bridge ends it: the wait a Stop gets in the adapter. */
export const SIGNED_OUT_GRACE_MS = 5_000

/** Refusals of the account itself, which signing in again does not lift. Claude Code ends these in its own words. */
const NOT_THE_SIGN_IN = new Set(['account_on_hold', 'verification_required', 'billing_error', 'cloud_credential_error'])

interface ApiRetry { readonly attempt: unknown; readonly of: unknown; readonly signInRefused: boolean }

/**
 * Claude Code's own word that a request failed and is sent again, or null for any other message.
 *
 * It never says there was no connection: a request nothing answered has no
 * status and no reason, which is also how other failures look. So a retry is
 * only ever a retry; how it ended is said when it ends.
 *
 * Only a 401 is told apart as the sign-in. This message labels every 403
 * `authentication_failed` and carries none of its text, and a blocked network,
 * a proxy, a region or a model answers 403 too. When Claude Code gives up it
 * has read the text, and says which it was.
 */
export const apiRetryOf = (message: unknown): ApiRetry | null => {
  if (typeof message !== 'object' || message === null) return null
  const at = message as Record<string, unknown>
  if (at['type'] !== 'system' || at['subtype'] !== 'api_retry') return null
  const status = at['error_status']
  return { attempt: at['attempt'], of: at['max_retries'], signInRefused: status === 401 && !NOT_THE_SIGN_IN.has(String(at['error'])) }
}

/**
 * How a turn gave up, as the adapter is told it: nothing answered, the answer
 * did not come in time, or a failure whose remedy only Claude Code's own words
 * give. Each is said once, in the turn's failure and not as an answer.
 */
export type GaveUp = 'no_connection' | 'no_answer' | 'own_words'

/**
 * Claude Code's own words for a request that never got an answer. A certificate
 * it will not accept and a network that asks to be signed in to are not among
 * them: each has a remedy that only its words give.
 */
const CONNECTION_LOST = /^API Error: (?:Connection (?:error|refused|dropped|lost|closed)|Can[’']t reach the API server|No internet route|Couldn[’']t connect through your proxy|Unable to connect to API(?![^\n]*(?:SSL|certificate|sign in)))/

export const isConnectionLost = (words: string): boolean => CONNECTION_LOST.test(words)

/** Claude Code's own name for a failure, where it is a service that is there, whatever its words say. */
const THERE_BUT_SLOW: ReadonlySet<unknown> = new Set(['no_response', 'request_timeout'])
const TIMED_OUT = /^(?:API Error: )?Request timed out/
/** What is left of `Unable to connect` once a lost connection is taken out: the certificate and the sign-in page. */
const OWN_REMEDY = /^API Error: Unable to connect to API/

const gaveUpHow = (words: string, category: unknown): GaveUp | null =>
  THERE_BUT_SLOW.has(category) || TIMED_OUT.test(words) ? 'no_answer'
    : isConnectionLost(words) ? 'no_connection'
      : OWN_REMEDY.test(words) ? 'own_words' : null

/** What Claude Code wrote in the agent's place when a turn gave up, and the id that message is known by. */
export interface GaveUpLine { readonly id: string; readonly words: string; readonly how: GaveUp }

/**
 * Reads one message, live or stored, for such a line; null for any other. The
 * message is marked as an error and as no model's: an answer that quotes these
 * words is neither.
 */
export const gaveUpLine = (entry: unknown): GaveUpLine | null => {
  const at = (entry ?? {}) as {
    type?: unknown; error?: unknown; isApiErrorMessage?: unknown; apiError?: unknown; api_error?: unknown; uuid?: unknown
    parent_tool_use_id?: unknown; isSidechain?: unknown; message?: { id?: unknown; model?: unknown; content?: unknown }
  }
  if (at.type !== 'assistant' || at.message?.model !== '<synthetic>' || at.parent_tool_use_id != null || at.isSidechain === true) return null
  if (typeof at.error !== 'string' && at.isApiErrorMessage !== true) return null
  const content = at.message.content
  if (!Array.isArray(content) || content.length !== 1) return null
  const words = (content[0] as { text?: unknown } | null)?.text
  // The id a replay's update carries (`messageIdForGrouping`).
  const id = typeof at.message.id === 'string' && at.message.id ? at.message.id : at.uuid
  if (typeof words !== 'string' || typeof id !== 'string') return null
  const how = gaveUpHow(words, at.api_error ?? at.apiError)
  return how ? { id, words, how } : null
}

/**
 * Tells when a conversation is only waiting to be refused again.
 *
 * One refusal is not enough: Claude Code reads or renews its sign-in after the
 * first and sends the request once more, and that try can work. A second in a
 * row was made with whatever it found, and the ones after it, minutes of them,
 * end the same way.
 */
export class SignInRefusals {
  #inARow = 0

  /** Reads one message of the stream; true when the wait should end. */
  observe(message: unknown): boolean {
    const retry = apiRetryOf(message)
    if (retry) this.#inARow = retry.signInRefused ? this.#inARow + 1 : 0
    // Status lines come between two tries. Anything the model or a tool said means a request got through.
    else if (['stream_event', 'assistant', 'user', 'result'].includes(String((message as { type?: unknown } | null)?.type))) this.#inARow = 0
    return this.#inARow >= 2
  }
}
