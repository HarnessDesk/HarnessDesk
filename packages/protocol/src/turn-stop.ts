import { deskContextContent, wrapContext } from './context-envelope.js'
import type { UserContent } from './items.js'
import type { Turn } from './session.js'

/** The line under a turn a person stopped. The next message, or the desk's Continue, carries on. */
export const STOPPED_TURN_LINE = 'Stopped. Send a message to continue.'

/** How to carry on is said once, under the latest turn; an earlier stopped turn was carried on already. */
const CARRY_ON = /\s*Send a message to continue\.?$/

/**
 * What a stopped turn says under it, read from the host's own record of how
 * it ended, so every surface that draws a transcript — the desk and the phone
 * — marks it the same way. A person's stop leaves the turn `interrupted`; a
 * quit or a dead process leaves it failed with the `interrupted` code and a
 * message naming why. Null for a turn that was not stopped. Only the latest
 * turn says how to carry on; an earlier one says only that it stopped.
 */
export const stoppedTurnLine = (turn: Pick<Turn, 'status' | 'error'>, latest = true): string | null => {
  const line = turn.status === 'interrupted' ? STOPPED_TURN_LINE
    : turn.status === 'failed' && turn.error?.code === 'interrupted' ? turn.error.message
      : null
  if (line === null || latest) return line
  return line.replace(CARRY_ON, '') || 'Stopped.'
}

/** How much of a stopped answer the carry-on message quotes back: enough to find the place, never the whole of a long answer. */
const CARRIED_TAIL = 400

/**
 * What Continue sends after a stopped turn. A bare "Continue" reads as a new
 * request, and an agent whose runtime dropped the cut-off reply from its own
 * context starts the work again from the top. This says the last reply was
 * interrupted, asks for the rest rather than a fresh start, and quotes where
 * the reply ended, so the agent can find its place whether or not its runtime
 * kept the partial reply. `partial` is the stopped turn's answer as the host
 * recorded it.
 */
export const continueStoppedTurnText = (partial: string): string => {
  const ask = 'Your last reply was stopped before it finished. Continue from where it stopped: do not start over or repeat what is already written.'
  const text = partial.trimEnd()
  if (text.trim().length === 0) return ask
  const cut = text.length > CARRIED_TAIL
  // Cut on a code point: a start inside a surrogate pair would quote half an emoji.
  let start = cut ? text.length - CARRIED_TAIL : 0
  if (cut && /[\uDC00-\uDFFF]/.test(text[start] ?? '')) start += 1
  const tail = text.slice(start)
  // Start the quote on a line break when one is near, so it does not begin mid-line.
  const lineStart = cut ? tail.indexOf('\n') : -1
  const quoted = lineStart >= 0 && lineStart < CARRIED_TAIL / 2 ? tail.slice(lineStart + 1) : tail
  const lines = quoted.split('\n').map((line) => `> ${line}`.trimEnd())
  return `${ask} It ended here:\n\n${cut ? '> …\n' : ''}${lines.join('\n')}`
}

/** What the person sees in their own bubble when Continue carries a stopped turn on. */
export const CONTINUE_STOPPED_WORD = 'Continue'
/** The label of the folded block that carries the resume request to the agent. */
export const CONTINUE_STOPPED_SOURCE = 'Where the stopped reply ended'

/**
 * The message Continue sends: the resume request travels as a desk context
 * block, the same envelope a plan edit or a hand-off uses, so the person's
 * bubble says only "Continue" — they did not write the request — while the
 * agent still receives it whole.
 */
export const continueStoppedTurnContent = (partial: string): readonly UserContent[] => [
  deskContextContent(wrapContext(CONTINUE_STOPPED_SOURCE, continueStoppedTurnText(partial))),
  { type: 'text', text: CONTINUE_STOPPED_WORD },
]
