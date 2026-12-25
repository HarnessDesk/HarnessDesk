import { sessionKey, type CarryOnIncidentView, type SessionKey } from '@harnessdesk/protocol'

import { Banner, BannerAction, PageStack } from '../design'
import { carryOnAskedText, carryOnName } from '../lib/carry-on'
import { sanitizeText } from '../lib/sanitize'
import { useSnapshot, useStore } from '../state/context'
import { CarryOnDecisionCard } from './CarryOnNotice'

/** One seat of the Team, as the Work page names it. */
export interface CarryOnSeat {
  /** The seat's conversation (`sessionKey`). */
  readonly key: string
  readonly name: string
}

/** What a seat that stopped says while its move is asked: the reason the Agents table shows too. */
export const seatStuckReason = (incident: CarryOnIncidentView): string =>
  carryOnAskedText(incident, carryOnName(incident.from))

/** A seat row's stuck state while its move is asked, for the Agents table; null otherwise. */
export const stuckOf = (incident: CarryOnIncidentView | undefined): { reason: string; since: number } | null =>
  incident?.state === 'asked' ? { reason: seatStuckReason(incident), since: incident.openedAt } : null

/**
 * The seats' carry-on questions, on the Team's Work page where the person
 * already looks when a Run stops moving: one card per stopped seat whose
 * move is asked, and a notice once a seat moved. The Team's channel keeps
 * only the record (docs/decisions.md, 2026-11-22).
 *
 * Every name comes from the incident, which the host filled from the
 * runtime's presentation, or from the seat's own display name; nothing here
 * asks which backend is running (rule 8).
 */
export const SeatCarryOnNotices = ({ seats, onOpen }: {
  seats: readonly CarryOnSeat[]
  /** Opens a conversation by its session key: the one a moved seat continued in. */
  onOpen?: (key: SessionKey) => void
}) => {
  const store = useStore()
  const { seatCarryOn: incidents, seatMoves } = useSnapshot()
  const asked = seats.flatMap(seat => {
    const incident = incidents.get(seat.key)
    return incident?.state === 'asked' ? [{ seat, incident }] : []
  })
  // A move is kept under the seat that asked, not the key the host moved the
  // incident to, and after the host has let the incident go (`seatMoves`).
  const moved = [...seatMoves.values()].flatMap(move => {
    const seat = seats.find(one => one.key === move.seat)
    return seat ? [{ seat, key: move.key, incident: move.incident }] : []
  })
  if (asked.length === 0 && moved.length === 0) return null
  return (
    <PageStack spacing="compact" role="region" aria-label="Stopped agents" data-slot="seat-carry-on">
      {asked.map(({ seat, incident }) => (
        <CarryOnDecisionCard key={incident.incidentId} incident={incident}
          message={sanitizeText(`${seat.name} stopped: ${seatStuckReason(incident)}.`)}
          decide={decision => store.seatCarryOn.decide(decision)} />
      ))}
      {moved.map(({ seat, key, incident }) => {
        const to = incident.to ? sanitizeText(carryOnName(incident.to)) : null
        // A handoff names the new conversation; a same-thread move's incident
        // was re-keyed to the conversation it continued in, and links nothing.
        const link = incident.link ?? (incident.mode === 'sameThread' ? { runtime: incident.runtime, sessionId: incident.sessionId } : undefined)
        return (
          <Banner key={key} tone="success"
            title={sanitizeText(seat.name) + (to ? ` moved to ${to}` : ' moved')}
            onDismiss={() => store.seatCarryOn.dismissMove(key)}
            actions={link && onOpen ? <BannerAction variant="secondary" onClick={() => onOpen(sessionKey(link.runtime, link.sessionId))}>Open conversation</BannerAction> : undefined}>
            {incident.mode === 'sameThread'
              ? 'Same conversation, same task.'
              : 'A new conversation took the task, with a hand-over of what was done.'}
          </Banner>
        )
      })}
    </PageStack>
  )
}
