import type { IntakeSpend, IntakeSpendProvenance } from '@harnessdesk/protocol'

import { seatFor, type SeatWindow } from '../insight/attribution.js'
import type { UsageSample } from '../ledger/insight.js'

/**
 * What a trigger's Goal has spent, Seat by Seat, from Insight's
 * source-qualified usage samples.
 *
 * - **Attributed, never divided.** A sample counts only when it belongs to
 *   exactly one of this desk's Seats — its runtime, session, project and a
 *   window inside that Seat's life (`insight/attribution.ts`). A
 *   runtime-wide total, an ambiguous window or an unrelated session counts
 *   for no Goal; nothing is shared out between Goals.
 * - **Counted once.** A cumulative session total is read as a delta from the
 *   Seat's own baseline, and moves only forward; a per-call sample counts
 *   once by its key. A replay is nothing — a session reading taken before the
 *   one already counted, at or below it, included, so a corpus that hands
 *   back what it found last time never reads as a total that went down; an
 *   older one above it is a total that went down. A session's two kinds of
 *   total are never added together.
 * - **Unknown is not zero.** No USD cost, a floor rather than a total, an
 *   unknown money basis, a list-price total whose model changed inside one
 *   cumulative figure, delegated work whose inclusion the desk cannot tell,
 *   a total that went down, or a session read without a baseline: each makes
 *   that Seat's spend unknown — and a Goal with one unknown Seat has unknown
 *   spend — until a person looks. A Seat that has had no turn has spent
 *   nothing; one that had a turn after its last reading has not been metered
 *   yet, which is unknown too.
 */

/** How stale a reading may be while its Seat is inside a turn. */
export const SPEND_FRESH_MS = 60_000
const CALL_KEYS = 10_000

export interface SessionMeter {
  readonly seat: string
  readonly runtime: string
  readonly sessionId: string
  readonly project: string
  readonly openedAt: number
  /** The desk opened this session for the Seat, so its cumulative totals start at zero. */
  readonly fresh: boolean
  /** Whether the Seat handed work to other sessions, as the host knows it. */
  readonly delegation: 'none' | 'some' | 'unknown'
  readonly scope: 'call' | 'session' | null
  readonly provenance: 'vendorMetered' | 'listPrice' | null
  readonly model: string | null
  readonly baselineMicros: number | null
  readonly lastMicros: number | null
  /**
   * When the reading behind `lastMicros` was taken: a session reading older
   * than it is one already read, or one overtaken — never a total that went
   * down. Absent on a meter saved before it was kept.
   */
  readonly lastAt?: number | null
  readonly callMicros: number
  readonly calls: readonly string[]
  readonly observedAt: number | null
  readonly turnStartedAt: number | null
  readonly turnEndedAt: number | null
  /** Why this Seat's spend cannot be vouched for; null while it can. */
  readonly unknown: string | null
  /** A turn of this Seat was read with its plan used up or not its payer, so some of its work was paid otherwise. Never cleared. */
  readonly pastPlan?: true
  /** When a reading made after this Seat's last turn showed its plan still paying: what uses the plan up later is not this Seat. */
  readonly planOkAt?: number
}

export const openMeter = (input: {
  readonly seat: string; readonly runtime: string; readonly sessionId: string; readonly project: string
  readonly openedAt: number; readonly fresh: boolean; readonly delegation: SessionMeter['delegation']
}): SessionMeter => ({
  ...input, scope: null, provenance: null, model: null, baselineMicros: input.fresh ? 0 : null, lastMicros: null, lastAt: null,
  callMicros: 0, calls: [], observedAt: null, turnStartedAt: null, turnEndedAt: null, unknown: null,
})

/** Dollars to integer micros; a non-finite or negative figure is no figure. */
const micros = (usd: number): number | null => (Number.isFinite(usd) && usd >= 0 ? Math.round(usd * 1_000_000) : null)

/** The Seat a sample belongs to, or null: exactly one Seat's window, never a runtime-wide or shared total. */
export const attributeSample = (sample: UsageSample, seats: readonly SeatWindow[]): string | null => seatFor(sample, seats)

/**
 * Why a consult's spend is unknown when its conversation closed with no
 * final reading: the one unknown a later reading repairs, and only a reading
 * taken at or after its turn ended — the consult is a single finished turn,
 * and a total read part-way through it is not the whole of it.
 */
export const CONSULT_USAGE_UNKNOWN = 'The agent this Seat asked reported no usage before its conversation closed, so what it spent is unknown.'

/** Why a consult's spend is unknown when its final total is below what was read of it earlier: a reset, or another epoch. */
export const CONSULT_TOTAL_WENT_DOWN = 'The agent this Seat asked reported a final total below what was read of it earlier, so what it spent is unknown.'

/** A meter that has read nothing yet, keeping its Seat, session, turns and the last time it was read. */
const unread = (meter: SessionMeter): SessionMeter => ({
  ...meter, scope: null, provenance: null, model: null, baselineMicros: meter.fresh ? 0 : meter.baselineMicros,
  lastMicros: null, lastAt: null, callMicros: 0, calls: [], unknown: null,
})

/**
 * One sample, folded into one Seat's meter. A sample for another session
 * changes nothing; anything the meter cannot vouch for makes it unknown, and
 * an unknown meter stays unknown — nothing later refunds or repairs it, but
 * for a consult that closed with no final reading (`CONSULT_USAGE_UNKNOWN`).
 * That one is repaired only by a reading proven final: one taken at or after
 * the consult's turn ended. An earlier reading is folded in — so a later
 * total below it still reads as gone down — but leaves the spend unknown;
 * a reading the meter cannot vouch for leaves it unknown for good.
 */
export function meterSample(meter: SessionMeter, sample: UsageSample): SessionMeter {
  if (sample.runtime !== meter.runtime || sample.sessionId !== meter.sessionId) return meter
  if (meter.unknown === CONSULT_USAGE_UNKNOWN) {
    const folded = meterSample({ ...meter, unknown: null }, sample)
    if (folded.unknown !== null) return { ...meter, unknown: folded.unknown }
    const final = meter.turnEndedAt !== null && (sample.to ?? Number.NEGATIVE_INFINITY) >= meter.turnEndedAt
    return final ? folded : { ...folded, unknown: CONSULT_USAGE_UNKNOWN }
  }
  if (meter.unknown !== null) return meter
  const unknown = (why: string): SessionMeter => ({ ...meter, unknown: why })
  const at = sample.to ?? sample.from ?? meter.observedAt ?? 0
  if (sample.usd.value === null || sample.usd.quality === 'unknown') return unknown('This session reported no cost in dollars.')
  if (sample.usd.quality === 'floor') return unknown('This session reported only part of its cost.')
  if (sample.moneyBasis === 'unknown') return unknown('This session’s cost has no known basis.')
  const value = micros(sample.usd.value)
  if (value === null) return unknown('This session reported a cost that is not a number.')
  if (meter.delegation === 'unknown' || (meter.delegation === 'some' && sample.includesChildren !== true)) {
    return unknown('This Seat handed work to other sessions, and its cost cannot be told apart from theirs.')
  }
  if (meter.scope !== null && meter.scope !== sample.scope) return unknown('This session reported its cost two ways at once.')
  if (meter.provenance !== null && meter.provenance !== sample.moneyBasis) return unknown('This session’s cost changed basis part-way.')
  if (sample.scope === 'session') {
    if (sample.moneyBasis === 'listPrice' && meter.model !== null && sample.model !== meter.model) {
      return unknown('The model changed inside one cumulative total, so its list price cannot be split.')
    }
    if (meter.baselineMicros === null) return unknown('This session was not new when it was seated, and no starting total was captured.')
    // A reading taken before the one already counted — the corpus replaying what it found last
    // time, or an older record found late — at or below that total says nothing new. One above
    // it is evidence the total once stood higher than what was counted after: a reset, unknown.
    const lastAt = meter.lastAt ?? null
    if (meter.lastMicros !== null && lastAt !== null && sample.to !== null && sample.to < lastAt) {
      return value <= meter.lastMicros ? meter : unknown('This session’s total went down, so what it spent is no longer known.')
    }
    if (meter.lastMicros !== null && value < meter.lastMicros) return unknown('This session’s total went down, so what it spent is no longer known.')
    return {
      ...meter, scope: 'session', provenance: sample.moneyBasis, model: sample.model,
      lastMicros: value, lastAt: sample.to ?? lastAt, observedAt: Math.max(meter.observedAt ?? 0, at),
    }
  }
  if (meter.calls.includes(sample.key)) return meter
  if (meter.calls.length >= CALL_KEYS) return unknown('This session reported more separate costs than the desk keeps.')
  return {
    ...meter, scope: 'call', provenance: sample.moneyBasis, model: sample.model,
    callMicros: meter.callMicros + value, calls: [...meter.calls, sample.key], observedAt: Math.max(meter.observedAt ?? 0, at),
  }
}

/**
 * A consult's meter closed with its final reading, taken from the live
 * conversation before it was discarded. A consult's spend is known only when
 * its final figure is.
 *
 * - `unsent`: the question never went, so nothing was spent — a meter that
 *   read nothing forgets the turn it was about to start, a known zero.
 * - `null`: no final reading. Whatever the corpus counted may have been read
 *   part-way through the turn, so the spend is unknown
 *   (`CONSULT_USAGE_UNKNOWN`) until a reading proven final repairs it.
 * - a sample: the final total, reconciled with what the corpus counted,
 *   never added to it. A final total at or above the corpus's stands as the
 *   whole. One below it — a total that went down, a reset — cannot be shown
 *   to share the corpus's epoch, so the spend is unknown; and so is a final
 *   reading the meter cannot vouch for.
 */
export function settleConsult(meter: SessionMeter, final: UsageSample | null | 'unsent'): SessionMeter {
  const counted = meter.scope !== null
  if (final === 'unsent') return !counted && meter.unknown === null ? { ...meter, turnStartedAt: null, turnEndedAt: null } : meter
  if (meter.unknown !== null && meter.unknown !== CONSULT_USAGE_UNKNOWN) return meter
  if (final === null) return { ...meter, unknown: CONSULT_USAGE_UNKNOWN }
  const alone = meterSample(unread(meter), final)
  if (alone.unknown !== null) return { ...meter, unknown: alone.unknown }
  if (!counted) return alone
  const corpus = meter.scope === 'call' ? meter.callMicros : (meter.lastMicros ?? 0) - (meter.baselineMicros ?? 0)
  const live = (alone.lastMicros ?? 0) - (alone.baselineMicros ?? 0)
  if (live < corpus) return { ...meter, unknown: CONSULT_TOTAL_WENT_DOWN }
  return { ...alone, observedAt: Math.max(meter.observedAt ?? 0, alone.observedAt ?? 0) }
}

/** A turn the host saw start or end on this Seat's session. */
export const meterTurn = (meter: SessionMeter, turn: { readonly started?: number; readonly ended?: number }): SessionMeter => ({
  ...meter,
  ...(turn.started !== undefined ? { turnStartedAt: Math.max(meter.turnStartedAt ?? 0, turn.started) } : {}),
  ...(turn.ended !== undefined ? { turnEndedAt: Math.max(meter.turnEndedAt ?? 0, turn.ended) } : {}),
})

/** What one Seat's readings add up to so far: all it spent only when nothing about the meter is unknown. */
const counted = (meter: SessionMeter): number =>
  meter.scope === 'call' ? meter.callMicros : (meter.lastMicros ?? 0) - (meter.baselineMicros ?? 0)

/** Whether the plan was read since this Seat last worked and still paid for it. */
export const planConfirmed = (meter: SessionMeter): boolean =>
  !meterInTurn(meter) && (meter.turnEndedAt === null || (meter.planOkAt ?? -1) >= meter.turnEndedAt)

/** Whether the Seat is inside a turn, as far as the desk saw. */
export const meterInTurn = (meter: SessionMeter): boolean =>
  meter.turnStartedAt !== null && (meter.turnEndedAt === null || meter.turnStartedAt > meter.turnEndedAt)

/** What one Seat has spent now, or null with why. */
export function meterTotal(meter: SessionMeter, now: number): { readonly micros: number | null; readonly why: string | null } {
  if (meter.unknown !== null) return { micros: null, why: meter.unknown }
  const turned = meter.turnStartedAt !== null || meter.turnEndedAt !== null
  if (meter.observedAt === null) {
    // Known zero only when the desk saw no turn at all.
    return turned ? { micros: null, why: 'This Seat has worked, and its cost has not been read yet.' } : { micros: 0, why: null }
  }
  if (meter.turnEndedAt !== null && meter.observedAt < meter.turnEndedAt) {
    return { micros: null, why: 'This Seat’s last turn has not been metered yet.' }
  }
  if (meterInTurn(meter) && now - meter.observedAt > SPEND_FRESH_MS) return { micros: null, why: 'This Seat’s cost was last read more than a minute ago.' }
  return { micros: counted(meter), why: null }
}

/** One Seat's spend as the protocol says it. */
export const spendOf = (meter: SessionMeter, now: number): IntakeSpend => {
  const total = meterTotal(meter, now)
  const provenance: IntakeSpendProvenance = total.micros === null || meter.provenance === null ? 'unknown' : meter.provenance
  return {
    seat: meter.seat, session: { runtime: meter.runtime, sessionId: meter.sessionId }, turn: null,
    observedAt: meter.observedAt ?? meter.openedAt, totalMicros: total.micros, provenance, complete: total.micros !== null,
  }
}

/** A Goal's spend: every Seat's, or unknown with the first reason; and where the money figure came from. */
export function goalSpend(meters: readonly SessionMeter[], now: number): {
  readonly spentMicros: number | null
  readonly provenance: 'vendorMetered' | 'listPrice' | 'mixed' | 'unknown'
  readonly why: string | null
} {
  let spent = 0
  const kinds = new Set<string>()
  for (const meter of meters) {
    const total = meterTotal(meter, now)
    if (total.micros === null) return { spentMicros: null, provenance: 'unknown', why: total.why }
    spent += total.micros
    if (meter.provenance !== null) kinds.add(meter.provenance)
  }
  // Nothing read yet is a known zero with no basis to name: never labelled as metered.
  const provenance = kinds.size === 0 ? 'unknown' : kinds.size === 1 ? [...kinds][0] as 'vendorMetered' | 'listPrice' : 'mixed'
  return { spentMicros: spent, provenance, why: null }
}

/**
 * What the dollar limit holds a Goal to now: its spend, where a Seat whose
 * figure is missing but whose own plan pays for it (`covered`) counts for what
 * it did report. That work is bounded by the plan's allowance, so a missing
 * figure there is no reason to stop; for any other Seat it still is, and the
 * answer is null with that Seat's reason and runtime.
 */
export function boundSpend(meters: readonly SessionMeter[], now: number, covered: (meter: SessionMeter) => boolean): {
  readonly spentMicros: number | null
  readonly why: string | null
  readonly runtime: string | null
  /** The Seat the figure is missing for worked past its plan. */
  readonly pastPlan?: true
} {
  let spent = 0
  for (const meter of meters) {
    const total = meterTotal(meter, now)
    if (total.micros === null && !covered(meter)) return { spentMicros: null, why: total.why, runtime: meter.runtime, ...(meter.pastPlan ? { pastPlan: true as const } : {}) }
    spent += total.micros ?? Math.max(0, counted(meter))
  }
  return { spentMicros: spent, why: null, runtime: null }
}
