/**
 * What a Seat ran on and how long it worked, as the desk saw its turns, and the
 * one wording of it. Every surface that names a member's model or time reads
 * it here — the window, the receipt, the phone, the command line — so a
 * member says the same thing while it works, once its chat is put down, after
 * a restart and after its Team is wrapped.
 *
 * What an Agent or a Flow *asked* for (`SeatRecord.seat`) is never what ran,
 * and nothing here reads it.
 */

import type { Turn } from './session.js'

/** A model and an effort, in the agent's own words; null where it named none, as its automatic choice does. */
export interface SeatRunningOn {
  readonly model: string | null
  readonly effort: string | null
}

export interface SeatRan {
  /** Each model and effort its turns did work on, once each, the one it last ran on last. */
  readonly on: readonly SeatRunningOn[]
  /**
   * The time its ended turns worked, without time it had no connection. Null
   * when the desk does not know every turn's: a sum of some of them would
   * read as all of them.
   */
  readonly workedMs: number | null
  /** When the turn running now began; absent between turns. */
  readonly runningSince?: number
}

/** A Seat's record, or a receipt's line about one, as far as these words need it. */
export interface SeatSaid {
  /** What it was seated on, read back when the Seat was kept: the agent, then its model and effort. */
  readonly seatLabel: string
  readonly ran?: SeatRan | null
}

/**
 * Whether the agent did anything in a turn: said, thought or did something. A
 * turn that failed at once, or was stopped before anything came, is not one a
 * model ran. Nor is a refusal written in the answer's place: a failed turn
 * whose only words are the failure's own.
 */
export const agentDidWork = (turn: Pick<Turn, 'status' | 'items' | 'error' | 'diff' | 'plan'>): boolean => {
  if (turn.diff || (turn.plan?.length ?? 0) > 0) return true
  const failure = turn.status === 'failed' ? [turn.error?.message, turn.error?.providerReason].filter((words): words is string => Boolean(words)) : []
  return turn.items.some((item) => {
    switch (item.type) {
      // What was said to the agent, and what the desk or the agent's program says about the turn.
      case 'userMessage': case 'notice': case 'error': case 'carryOn': return false
      case 'review': return item.phase === 'exited'
      case 'assistantMessage': {
        const said = item.text.trim()
        return said !== '' && !(said.length >= 12 && failure.some((words) => words.includes(said)))
      }
      default: return true
    }
  })
}

const AUTOMATIC = /^(?:auto|automatic|default)(?:\s*\([^()]*\))?$/i

/** Whether a choice's name is an agent's automatic one, which names no model and no effort. */
export const namesNothing = (label: string): boolean => AUTOMATIC.test(label.trim())

/** The agent's name, which a seat label starts with. An account's own name may hold the mark between the parts. */
const agentPart = (label: string, agentName: string | undefined): string =>
  agentName && (label === agentName || label.startsWith(`${agentName} · `) || label.startsWith(`${agentName} `)) ? agentName : label.split(' · ')[0]!

const openedOn = (label: string, agentName: string | undefined): string | null => {
  if (!label) return null
  // A label kept by an older desk may have only a space after the agent's name.
  const rest = label.slice(agentPart(label, agentName).length).split(' · ').map((part) => part.trim())
    .filter((part) => part !== '' && !namesNothing(part))
  return rest.join(' · ') || null
}

const onWords = (one: SeatRunningOn): string => [one.model, one.effort].filter(Boolean).join(' · ')

/**
 * The model and effort: what it last ran on, then any other it ran on before.
 * Where no turn did work on a model the desk can name, what it was seated on is
 * said as that — a chat's model can be changed after it is seated, so it is not
 * offered as what ran. Null when there is nothing to say.
 */
export const seatModelWords = (seat: SeatSaid, agentName?: string): string | null => {
  const on = seat.ran?.on ?? []
  if (on.length > 0) {
    const last = onWords(on.at(-1)!)
    const earlier = [...new Set(on.slice(0, -1).reverse().map(onWords))].filter((words) => words !== '' && words !== last)
    return earlier.length === 0 ? last || null : `${last || 'Automatic'}, earlier ${earlier.join(', ')}`
  }
  const opened = openedOn(seat.seatLabel, agentName)
  return opened === null ? null : `seated on ${opened}`
}

/** The agent, then what it ran on: "Claude · Opus · High". The agent alone when nothing more is known. */
export const seatRunsWords = (seat: SeatSaid, agentName?: string): string =>
  [agentPart(seat.seatLabel, agentName), seatModelWords(seat, agentName)].filter(Boolean).join(' · ')

/**
 * The time a Seat has worked, the running turn counted up to `now` less the
 * `offlineMs` of it that had no connection. A wait for an approval is in it, as
 * it is in a chat's "Worked for". Null when the desk does not know, and where
 * nothing has run or taken time: "0s" would be a figure about nothing.
 */
export const seatWorkedMs = (ran: SeatRan | null | undefined, now: number, offlineMs = 0): number | null => {
  if (!ran || ran.workedMs === null || (ran.on.length === 0 && ran.workedMs === 0 && ran.runningSince === undefined)) return null
  return ran.workedMs + (ran.runningSince === undefined ? 0 : Math.max(0, now - ran.runningSince - offlineMs))
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isName = (value: unknown): boolean => value === null || typeof value === 'string'

/** Whether a kept `ran` can be read: a receipt is read back from disk. */
export const isSeatRan = (value: unknown): value is SeatRan =>
  isRecord(value) && Array.isArray(value['on']) && value['on'].every((one) => isRecord(one) && isName(one['model']) && isName(one['effort'])) &&
  (value['workedMs'] === null || Number.isFinite(value['workedMs'])) &&
  (value['runningSince'] === undefined || Number.isFinite(value['runningSince']))
