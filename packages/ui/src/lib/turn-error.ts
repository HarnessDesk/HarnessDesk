import type { RuntimeInfo, SeatFix, Turn, TurnError, UserContent } from '@harnessdesk/protocol'

import { fixWords } from './agents'
import { formatReset } from './limits'

/** A standalone provider refusal can arrive both as answer text and as a turn error. */
export const isUsageWindowRefusal = (text: string): boolean =>
  /^you['’]ve hit your (?:weekly|daily|session) limit(?:\s*·\s*resets?\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?(?:\s+\([\w+:/-]+\))?)?[.!]?$/i.test(text.trim())

export const reportedUsageLimit = (error: TurnError): 'credits' | 'rateLimit' | undefined => {
  if (error.code === 'credits' || error.code === 'rateLimit') return error.billing ? undefined : error.code
  if ((error.code === undefined || error.code === 'unknown') &&
      isUsageWindowRefusal(error.message.replace(/^internal error:\s*/i, ''))) return 'credits'
  return undefined
}

/**
 * The one thing that helps after a failed turn, chosen from what kind of
 * failure it was (`AgentError['code']`, which the adapter fills in).
 *
 * Every remedy is a door that already exists: the sign-in, the usage window
 * and the runtime's page in Settings are the same `SeatFix` routes the
 * refusal sheet uses (`app/seat-fixes.ts`), worded by `fixWords` from the
 * runtime's own presentation; another try queues the turn's own prompt again,
 * as the answer row's retry queues its message. Each is gated on what the
 * runtime can do, never on which runtime it is.
 *
 * Offered nothing: a turn being retried already, an interrupted turn (the
 * person stopped it), a sandbox refusal (the answer is in the approval policy,
 * not here), and a turn with no code at all — an agent that only said it
 * stopped, for a reason no remedy here is known to fix.
 */
export type TurnErrorAction =
  | { readonly kind: 'fix'; readonly fix: SeatFix; readonly label: string }
  | { readonly kind: 'retry'; readonly label: string }
  | { readonly kind: 'chooseModel'; readonly label: string }

export const turnErrorAction = (
  error: TurnError,
  runtime: RuntimeInfo | undefined,
  /** Whether this turn's prompt can be queued again: the last turn, in a conversation that can still run. */
  canRetry: boolean,
  canChooseModel = false,
): TurnErrorAction | null => {
  if (error.retrying) return null
  const fix = (made: SeatFix, info: RuntimeInfo): TurnErrorAction =>
    ({ kind: 'fix', fix: made, label: fixWords(made, info.presentation.name) })
  switch (error.code) {
    case 'auth':
      return runtime?.capabilities.account ? fix({ kind: 'signIn', runtime: runtime.id }, runtime) : null
    case 'credits':
    case 'rateLimit':
      return runtime?.capabilities.metered ? fix({ kind: 'usage', runtime: runtime.id }, runtime) : null
    case 'versionGate':
    case 'runtimeUnavailable':
      return runtime ? fix({ kind: 'runtime', runtime: runtime.id }, runtime) : null
    case 'modelUnavailable':
      return canChooseModel ? { kind: 'chooseModel', label: 'Choose another model' } : null
    case 'network':
    case 'protocol':
    case 'unknown':
      return canRetry ? { kind: 'retry', label: 'Try again' } : null
    default:
      return null
  }
}

/**
 * When a turn's usage limit resets, said after the turn's own sentence: the
 * reset the adapter read from the refusal (`TurnError.resetsAt`), for a limit
 * only, and only while it is still ahead. A runtime with no meter has no other
 * place that says it (#2317).
 */
export const turnErrorResetLine = (error: TurnError, now = Date.now()): string | null =>
  (error.code === 'credits' || error.code === 'rateLimit') && error.resetsAt !== undefined && error.resetsAt > now
    ? `It resets at ${formatReset(error.resetsAt, now)}.`
    : null

/**
 * What the person sent in a turn, to send again. Desk provenance stays with
 * the message it described: a second try is the person's own, sent now.
 */
export const promptOf = (turn: Turn): readonly UserContent[] => {
  const sent = turn.items.find(item => item.type === 'userMessage')
  if (!sent || sent.type !== 'userMessage') return []
  return sent.content.map(part => {
    if (part.type !== 'text' || part.deskContext === undefined) return part
    const { deskContext: _deskContext, ...rest } = part
    return rest
  })
}
