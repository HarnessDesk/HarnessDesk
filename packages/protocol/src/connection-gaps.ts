import type { AgentEvent } from './events.js'
import type { AgentItem } from './items.js'
import type { ConnectionGap } from './session.js'

/**
 * The stretches a turn spent without a connection, as the desk hears them.
 *
 * One starts with the only thing that makes a chat say "No connection. Trying
 * again…": a retry the adapter marked `offline`. A slow service, a full limit
 * or a plain retry never starts one. It ends with the first thing that says the
 * connection is back, or with the turn. Nothing is inferred from silence, so a
 * turn nobody heard such a retry in has no record at all.
 */

/** What an agent's model sends; everything else in a turn is written on this computer. */
const FROM_THE_MODEL: ReadonlySet<AgentItem['type']> = new Set(['assistantMessage', 'reasoning', 'command', 'fileChange', 'toolCall', 'subagent', 'webSearch', 'plan', 'image'])

/**
 * Whether an event shows the agent got through. A command already running goes
 * on printing, and finishes, with no connection at all, and a person can send a
 * message into the turn: none of that says the network is back.
 */
export const agentAnswered = (event: AgentEvent): boolean => {
  switch (event.type) {
    case 'item/started':
      return FROM_THE_MODEL.has(event.item.type) && (event.item.type !== 'command' || event.item.origin === 'agent')
    case 'item/completed':
      // A compaction is a request to the model too, but it starts before the request goes, so only its end counts.
      return event.item.type === 'assistantMessage' || event.item.type === 'reasoning' || event.item.type === 'compaction'
    case 'item/delta':
      return event.delta.kind !== 'commandOutput' && event.delta.kind !== 'toolProgress'
    case 'turn/plan':
    case 'turn/diff':
    case 'approval/requested':
      return true
    default:
      return false
  }
}

const isOpen = (gap: ConnectionGap): boolean => gap.backAt === undefined && gap.endedAt === undefined

const closed = (gaps: readonly ConnectionGap[], end: 'backAt' | 'endedAt', at: number): readonly ConnectionGap[] =>
  gaps.map(gap => isOpen(gap) ? { ...gap, [end]: Math.max(gap.wentAt, at) } : gap)

/**
 * A turn's gaps after one event of its conversation, heard at `at`; null when
 * the event changes nothing.
 */
export const connectionGapsAfter = (gaps: readonly ConnectionGap[] = [], event: AgentEvent, at: number): readonly ConnectionGap[] | null => {
  const last = gaps.at(-1)
  const out = last !== undefined && isOpen(last)
  if (event.type === 'error' && event.error.retrying) {
    if (event.error.retry?.offline) return out ? null : [...gaps, { wentAt: at }]
    // Another kind of retry: something answered, and the chat stops saying "No connection".
    return out ? closed(gaps, 'backAt', at) : null
  }
  if (!out) return null
  if (agentAnswered(event)) return closed(gaps, 'backAt', at)
  if (event.type === 'turn/completed') return closed(gaps, event.turn.status === 'completed' ? 'backAt' : 'endedAt', at)
  if (event.type === 'session/closed' || event.type === 'session/detached') return closed(gaps, 'endedAt', at)
  return null
}

/** A turn that ended at `at` without the connection: what was still out is out until then. */
export const endConnectionGaps = (gaps: readonly ConnectionGap[], at: number): readonly ConnectionGap[] =>
  Number.isFinite(at) ? closed(gaps, 'endedAt', at) : gaps

/** Of two tellings of one turn's gaps, the one that has heard more: an older read never opens a wait again. */
export const fullerGaps = (one: readonly ConnectionGap[] | undefined, other: readonly ConnectionGap[] | undefined): readonly ConnectionGap[] | undefined => {
  if (one === undefined || other === undefined) return one ?? other
  if (one.length !== other.length) return one.length > other.length ? one : other
  return one.some(isOpen) && !other.some(isOpen) ? other : one
}
