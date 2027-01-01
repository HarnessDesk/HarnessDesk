import { endConnectionGaps } from './connection-gaps.js'
import { deskContextContent, wrapContext } from './context-envelope.js'
import type { AgentItem, UserContent } from './items.js'
import type { Turn } from './session.js'

/** The line under a turn a person stopped. The next message, or the desk's Continue, carries on. */
export const STOPPED_TURN_LINE = 'Stopped. Send a message to continue.'

/** The line under a turn whose agent's program ended by itself, by the name the agent wears on screen. */
export const agentClosedMessage = (name: string): string => `${name} closed unexpectedly. Send a message to continue.`

/** What a turn reads when the agent's service refused its sign-in, by the name the agent wears on screen. */
export const signedOutMessage = (name: string): string => `${name} is signed out.`

/** The same refusal where the agent goes by a key the person set: nobody is signed out, and another key is the way on. */
export const REJECTED_KEY_MESSAGE = 'The provider rejected the configured API key.'

/**
 * What a turn reads when the agent's service had too many requests at once. That is over in moments: it is
 * not a usage limit, and no reason to change agents.
 */
export const tooManyRequestsMessage = (name: string): string => `${name} is getting too many requests. Try again in a moment.`

/**
 * What a turn reads when the app closed under it. The words are the stopped
 * turn's own vocabulary (`code: 'interrupted'`, a neutral notice, the next
 * message carries on), with the reason named.
 */
export const QUIT_CUT_MESSAGE = 'Stopped when HarnessDesk quit. Send a message to continue.'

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

type Step = Extract<AgentItem, { type: 'toolCall' | 'command' | 'subagent' }>
const isStep = (item: AgentItem): item is Step => item.type === 'toolCall' || item.type === 'command' || item.type === 'subagent'

const spanOf = (turn: Turn, endedAt: number): number | null =>
  typeof turn.startedAt === 'number' && Number.isFinite(turn.startedAt) && endedAt >= turn.startedAt ? endedAt - turn.startedAt : null

/**
 * The turn as it stood when the process ended, ended there: failed with the
 * `interrupted` code, its pending steps no longer pending, and its time
 * counted up to `endedAt` — the instant the host last knew it was alive —
 * never to a later replay, which would count the hours the app was closed.
 * `awaiting` names the commands whose approval was still open. One that already
 * has output or a process was asked about a second time, so it did start.
 */
export const cutTurn = (turn: Turn, endedAt: number, message = QUIT_CUT_MESSAGE, awaiting: ReadonlySet<string> = new Set()): Turn => {
  const pending = turn.items.filter(isStep).filter((item) => item.status === 'inProgress')
  const unstarted = pending.filter((item) => item.type === 'command' && awaiting.has(String(item.id)) && !item.output && !item.processId && !item.startedInBackground)
  const duration = spanOf(turn, endedAt)
  return {
    ...turn,
    items: pending.length ? turn.items.map((item): AgentItem => isStep(item) && item.status === 'inProgress' ? { ...item, status: 'failed' } : item) : turn.items,
    status: 'failed',
    error: { message, code: 'interrupted' },
    interruptedItems: pending.map((item) => item.id),
    ...(unstarted.length ? { unstartedItems: unstarted.map((item) => item.id) } : {}),
    completedAt: endedAt,
    durationMs: duration,
    ...(turn.connectionGaps ? { connectionGaps: endConnectionGaps(turn.connectionGaps, endedAt) } : {}),
  }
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
