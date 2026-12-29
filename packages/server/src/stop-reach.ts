import { stoppableTurnId, subagentsOutlastTurn, type BackgroundTask, type TurnId } from '@harnessdesk/protocol'

import { scrub, scrubStrict } from './phone-redact.js'
import type { SessionRecord } from './registry.js'

/**
 * What Stop does in a conversation whose turn is over and whose work is not.
 *
 * It ends the turn and what the turn delegated. A background command the conversation started itself goes on, with a Stop
 * of its own: it is often a server the person wanted (docs/decisions.md, "Stop ends what a conversation delegated, and
 * says what it leaves").
 */

/**
 * The turn whose sub-agents still work, where Stop reaches them: the newest one, while no turn runs and no message is
 * on its way (`busy`). An agent knows a sub-agent by its conversation, not by its turn, so once anything newer has begun
 * what works may be the newer turn's, and a Stop for the older one leaves it.
 */
export const outlastedTurn = (record: SessionRecord, busy: boolean): TurnId | undefined =>
  !busy && record.running.size === 0 && subagentsOutlastTurn(record.session) ? stoppableTurnId(record.session) : undefined

/**
 * What Stop leaves at work, by names a phone may show: what has a stop of its own, a sub-agent that was told to stop and
 * has not yet, and what its agent cannot stop at all.
 */
export interface LeftByStop {
  readonly own: readonly string[]
  readonly late: readonly string[]
  readonly beyond: readonly string[]
}

/** A command keeps the strict rule for what looks like a key; a sub-agent's name is words. */
const nameOf = (task: BackgroundTask): string => (task.kind === 'agent' ? scrub : scrubStrict)(task.label, 80)

export const leftByStop = (record: SessionRecord): LeftByStop => {
  const tasks = record.tasks.filter(task => task.state === 'running')
  // An agent that only reports its sub-agents keeps the row of one at work open. One that keeps them as tasks has said
  // there which of them run. A turn that was cut short leaves rows open that nobody speaks for any more, and an agent
  // that is gone says nothing.
  const reported = record.live === null || subagentsOutlastTurn(record.session) || record.tasks.some(task => task.kind === 'agent') ? []
    : record.session.turns.filter(turn => turn.status === 'completed').flatMap(turn => turn.items)
      .flatMap(item => item.type === 'subagent' && item.status === 'inProgress' ? [scrub(item.members[0]?.nickname || 'A sub-agent', 80)] : [])
  return {
    own: tasks.filter(task => task.kind !== 'agent' && task.stoppable).map(nameOf),
    late: tasks.filter(task => task.kind === 'agent' && task.stoppable).map(nameOf),
    beyond: [...tasks.filter(task => !task.stoppable).map(nameOf), ...reported],
  }
}

const named = (names: readonly string[]): string => {
  const [first, second] = names.map(name => `“${name}”`)
  return names.length === 1 ? first! : names.length === 2 ? `${first} and ${second}` : `${first} and ${names.length - 1} more`
}

/** What still works after a Stop, and why, as a person and the Lead read it. Undefined when nothing does. */
export const stillWorksLine = ({ own, late, beyond }: LeftByStop): string | undefined => [
  own.length ? `${named(own)} still ${own.length === 1 ? 'runs in the background. It has its' : 'run in the background. Each has its'} own Stop.` : '',
  late.length ? `${named(late)} ${late.length === 1 ? 'has' : 'have'} not stopped yet.` : '',
  beyond.length ? `${named(beyond)} still ${beyond.length === 1 ? 'works. This agent cannot stop it.' : 'work. This agent cannot stop them.'}` : '',
].filter(Boolean).join(' ') || undefined
