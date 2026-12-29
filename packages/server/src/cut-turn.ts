import type { AgentItem, Turn } from '@harnessdesk/protocol'

/**
 * What a turn reads when the app closed under it. The words are the stopped
 * turn's own vocabulary (`code: 'interrupted'`, a neutral notice, the next
 * message carries on), with the reason named.
 */
export const QUIT_CUT_MESSAGE = 'Stopped when HarnessDesk quit. Send a message to continue.'

/** Why a reply that waited behind that turn is held when the app opens again. */
export const QUIT_HELD = 'Stopped when HarnessDesk quit.'

/** Why a message set for later is held when the app opens again after its time. */
export const LATE_HELD = 'The time to send passed while HarnessDesk was closed.'

/** Why a waiting message is held when the disk would not let go of it: sent all the same, the next start could send it again. */
export const UNWRITTEN_HELD = 'HarnessDesk could not write to the disk.'

/** A turn the host recorded as cut off, rather than one that finished or failed. */
export const isCutOff = (turn: Turn): boolean => turn.status === 'failed' && turn.error?.code === 'interrupted'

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
  }
}
