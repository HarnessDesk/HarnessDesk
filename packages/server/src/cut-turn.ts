import type { AgentItem, SubagentItem, Turn } from '@harnessdesk/protocol'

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

/** Why a waiting message is held whose picture the disk no longer has: what is left of it is not what the person wrote. */
export const PICTURE_HELD = 'A picture of this message could not be read.'

/** A turn the host recorded as cut off, rather than one that finished or failed. */
export const isCutOff = (turn: Turn): boolean => turn.status === 'failed' && turn.error?.code === 'interrupted'

/** Background work by name, as part of a sentence: the first three, and how many more. */
export const namedWork = (names: readonly string[]): string => {
  const shown = names.slice(0, 3).map((name) => `“${name.length > 60 ? `${name.slice(0, 59)}…` : name}”`), more = names.length - shown.length
  const all = more > 0 ? [...shown, `${more} more`] : shown
  return all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : all[0] ?? ''
}

/** The line in a chat whose background work went with the agent, or with the app. */
export const cutWorkText = (names: readonly string[], by: string): string => `${namedWork(names)} stopped when ${by}.`

/** A sub-agent that still worked when its agent went: stopped, or its row would say "Working" for good. */
export const cutChild = (item: SubagentItem, endedAt: number): SubagentItem => ({
  ...item,
  status: 'completed',
  completedAt: endedAt,
  members: item.members.map((member) => (member.state === 'running' || !member.state ? { ...member, state: 'stopped' } : member)),
})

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
