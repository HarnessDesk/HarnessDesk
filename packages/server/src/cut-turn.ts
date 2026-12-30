import { cutTurn, QUIT_CUT_MESSAGE, turnWasStopped, type SubagentItem, type Turn } from '@harnessdesk/protocol'

export { cutTurn, QUIT_CUT_MESSAGE } from '@harnessdesk/protocol'

/**
 * After a quit everything that stopped with the app says so in these words; after a crash or a power cut, in the ones
 * below. The turn, the message that waited behind it and what worked on beside it never tell two different ends.
 */
export const QUIT_HELD = 'Stopped when HarnessDesk quit.'
export const CLOSED_HELD = 'HarnessDesk closed unexpectedly.'

/** What a turn the host saw begin and never end says. */
export const CLOSED_CUT_MESSAGE = `${CLOSED_HELD} Send a message to continue.`

/**
 * Whether the Lead reads a turn as stopped: somebody stopped it, or its agent or the app went away under it, so it
 * finished nothing to check. A quit is not one. Nobody stopped the work, and a stop drops the answer the person gave
 * before it about trying again.
 */
export const endedUnfinished = (turn: Pick<Turn, 'status' | 'error'> | undefined): boolean =>
  turn !== undefined && turnWasStopped(turn) && turn.error?.message !== QUIT_CUT_MESSAGE

/** A turn the host recorded as cut off, rather than one that finished or failed. */
export const isCutOff = (turn: Turn): boolean => turn.status === 'failed' && turn.error?.code === 'interrupted'

/** A turn that is only the line an agent's own record has where a turn was stopped. */
const onlySaysStopped = (turn: Turn): boolean =>
  turn.items.length > 0 && turn.items.every((item) => item.type === 'notice' && !item.kind && item.text === 'Interrupted')

/**
 * The turns without a stop told twice. An agent can write a line of its own where it was stopped, and its replay gives
 * that line a turn. Under a turn that says itself that it was stopped it adds nothing, and as the last turn it takes
 * that turn's Continue. Where the turn before says nothing of a stop, the line is all there is of it and stays.
 */
export const stopsOnce = (turns: readonly Turn[]): readonly Turn[] => {
  const kept: Turn[] = []
  for (const turn of turns) if (!(onlySaysStopped(turn) && kept.length > 0 && turnWasStopped(kept.at(-1)!))) kept.push(turn)
  return kept.length === turns.length ? turns : kept
}

/** Why a message set for later is held when the app opens again after its time. */
export const LATE_HELD = 'The time to send passed while HarnessDesk was closed.'

/** Why a waiting message is held when the disk would not let go of it: sent all the same, the next start could send it again. */
export const UNWRITTEN_HELD = 'HarnessDesk could not write to the disk.'

/** Why a waiting message is held whose picture the disk no longer has: what is left of it is not what the person wrote. */
export const PICTURE_HELD = 'A picture of this message could not be read.'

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

/** The turns of a desk that was killed, as they stood at its last save: what still ran in them ended then. */
export const closedTurns = (turns: readonly Turn[], savedAt: number): readonly Turn[] => turns.map((turn) => {
  if (turn.status === 'inProgress') return cutTurn(turn, savedAt, CLOSED_CUT_MESSAGE)
  const works = (item: Turn['items'][number]): item is SubagentItem => item.type === 'subagent' && item.status === 'inProgress'
  return turn.items.some(works) ? { ...turn, items: turn.items.map((item) => (works(item) ? cutChild(item, savedAt) : item)) } : turn
})
