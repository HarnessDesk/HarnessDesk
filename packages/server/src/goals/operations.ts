import type { EvidenceRecord, GoalReceipt, SeatId } from '@harnessdesk/protocol'

import type { SeatOpening } from '../evidence/records.js'
import type { LaneClearing } from './leftovers.js'

/** Written before any cross-store mutation. A retry keeps these ids. */
export type GoalOperation =
  | {
      kind: 'assignment'
      id: string
      goal: string
      card: number | null
      opening: SeatOpening
      close: readonly SeatId[]
    }
  | {
      kind: 'release'
      id: string
      goal: string
      seat: SeatId
      reason: 'released'
      /** Where the checkout stood, read before staging ever closes the Seat; null on a failed, timed-out or empty read (issue #1042 P1). */
      until: string | null
    }
  | {
      kind: 'wrap'
      id: string
      goal: string
      stamp: string
      receipt: GoalReceipt
      /**
       * Where each receipt Seat's checkout stood, read once for every one of
       * them before any was closed — the same moment `release`'s own `until`
       * is read, and for the same reason: once a Seat closes, there may be no
       * live session left to ask (issue #1042 P2). Keyed by Seat id; absent
       * or missing an entry gives that Seat's release nothing, never a guess.
       * Optional so a wrap staged before this shipped still replays.
       */
      stops?: Readonly<Record<string, string | null>>
      /** The lanes' branches that may go, each at the commit it was looked at with. Absent on a wrap staged before the desk looked: none goes. */
      lanes?: LaneClearing
      /** A phone asked for it, and is not shown what went to the Trash: no test report goes there, after a restart neither. */
      untold?: true
    }
  /**
   * A person carrying unresolved findings into this Goal: the dependency it
   * gains on the wrapped source and the carry events, fixed together before
   * either is applied, so a stop part-way finishes both once.
   */
  | {
      kind: 'carry'
      id: string
      goal: string
      source: string
      receipt: string
      dependsOn: readonly string[]
      records: readonly EvidenceRecord[]
    }

export interface GoalOperationPort {
  importOpening(project: string, opening: SeatOpening): Promise<void>
  closeId(seat: SeatId, reason: string): Promise<void>
  claim(goal: string, card: number, seat: SeatOpening): Promise<void>
  /** `until` is the stop already read for this release, if any (issue #1042 P1); a recovered wrap's per-seat release has none to give. */
  releaseClaim(goal: string, seat: SeatId, until: string | null): Promise<void>
  refuseMail(goal: string, seat: SeatId): Promise<void>
  /** Keep the departing member addressable until closing, claim release and mail refusal settle. */
  trackRelease?(goal: string, seat: SeatId, release: (closed?: () => void) => Promise<void>): Promise<void>
  retainLane(seat: SeatId): Promise<void>
  /** Lets go of a lane opened only for this reading Seat (#1053) once it has closed; any other lane is left as it is. */
  releaseReadingLane?(seat: SeatId): Promise<void>
  wake(goal: string): void
  finish(goal: string, operation: string): Promise<void>
  /** Archives the members and lets their lanes go. Safe to do again. */
  clearWrap?(operation: Extract<GoalOperation, { kind: 'wrap' }>): Promise<WrapLeft>
  /** Writes the receipt. Without `left`, as after a restart, it clears first. */
  finishWrap(operation: Extract<GoalOperation, { kind: 'wrap' }>, left?: WrapLeft): Promise<void>
}

/** What a wrap's receipt says of its members and lanes once they are cleared. */
export type WrapLeft = Pick<GoalReceipt, 'conversations' | 'kept'>

/** A carry's two sides: its events, appended once each, and the Goal's own finish. */
export interface CarryPort {
  append(records: readonly EvidenceRecord[]): Promise<void>
  finish(operation: Extract<GoalOperation, { kind: 'carry' }>): Promise<void>
}

/** One departure, from the live roster through its durable claim and mail receipts. */
export function releaseSeat(
  port: GoalOperationPort, goal: string, seat: SeatId, reason: 'released' | 'wrapped', until: string | null, alreadyClosed = false,
): Promise<void> {
  const release = async (closed?: () => void): Promise<void> => {
    if (!alreadyClosed) await port.closeId(seat, reason)
    closed?.()
    await port.releaseClaim(goal, seat, until)
    await port.refuseMail(goal, seat)
  }
  return port.trackRelease ? port.trackRelease(goal, seat, release) : release()
}

/** All effects are idempotent. The operation stays in the document until the last write. */
export async function recoverOperation(operation: GoalOperation, port: GoalOperationPort, carry?: CarryPort | null): Promise<void> {
  switch (operation.kind) {
    case 'assignment':
      for (const id of operation.close) {
        await port.closeId(id, 'assigned')
        await port.retainLane(id)
      }
      await port.importOpening(operation.opening.checkout.project, operation.opening)
      if (operation.card !== null) await port.claim(operation.goal, operation.card, operation.opening)
      await port.finish(operation.goal, operation.id)
      port.wake(operation.goal)
      return
    case 'release':
      await releaseSeat(port, operation.goal, operation.seat, operation.reason, operation.until)
      // Its ports stay with the Team, and are listed now rather than after the next start.
      await port.retainLane(operation.seat)
      await port.releaseReadingLane?.(operation.seat)
      await port.finish(operation.goal, operation.id)
      port.wake(operation.goal)
      return
    case 'wrap':
      for (const seat of operation.receipt.seats) {
        await releaseSeat(port, operation.goal, seat, 'wrapped', operation.stops?.[seat] ?? null)
        await port.retainLane(seat)
        await port.releaseReadingLane?.(seat)
      }
      await port.finishWrap(operation)
      return
    case 'carry':
      if (!carry) throw new Error('This desk cannot finish carrying findings. Restart it to retry recovery.')
      await carry.append(operation.records)
      await carry.finish(operation)
      port.wake(operation.goal)
  }
}

/**
 * An existing empty Goal reserved for one front-door run, decided inside the
 * Goal queue against the revision the person previewed: open, ready, no card,
 * no Seat, not already reserved. The same run and operation asking again is
 * answered as done — a retry after a lost answer never reserves twice — and
 * anything else refuses. `commit` is one durable Goal document write that
 * names the run and advances the revision; nothing else holds it.
 */
export interface ReservationState {
  readonly revision: number
  readonly open: boolean
  readonly ready: boolean
  readonly cards: number
  readonly seats: number
  readonly reservation: { readonly run: string; readonly operation: string } | null
}

export interface ReservationPort {
  serial<T>(operation: () => Promise<T>): Promise<T>
  read(): Promise<ReservationState>
  commit(input: { run: string; operation: string; revision: number }): Promise<void>
}

export const GOAL_TAKEN = 'This Goal changed or already has work. Open it before starting a shape.'

export async function reserveEmpty(
  port: ReservationPort,
  input: { run: string; operation: string; revision: number },
): Promise<void> {
  await port.serial(async () => {
    const state = await port.read()
    if (
      state.reservation?.run === input.run &&
      state.reservation.operation === input.operation
    ) {
      return
    }
    if (
      !state.open ||
      !state.ready ||
      state.revision !== input.revision ||
      state.cards !== 0 ||
      state.seats !== 0 ||
      state.reservation !== null
    ) {
      throw new Error(GOAL_TAKEN)
    }
    await port.commit(input)
  })
}
