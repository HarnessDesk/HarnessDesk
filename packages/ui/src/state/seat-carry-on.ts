import { sessionKey, type CarryOnDecision, type CarryOnIncidentView, type HostMethodName, type HostParams, type HostResult, type WireNotification } from '@harnessdesk/protocol'

interface SeatCarryOnTransport {
  request<M extends HostMethodName>(method: M, params: HostParams<M>): Promise<HostResult<M>>
}

/** A seat's finished move, kept for its notice: the incident as it moved, and the seat that asked. */
export interface SeatMove {
  /** The session key of the seat whose question this was — the one that moved, not its replacement. */
  readonly seat: string
  readonly incident: CarryOnIncidentView
}

/**
 * Carry-on incidents of Team and Flow seats, keyed by the seat's
 * conversation. A seat's question is asked on its Team's Work page, never
 * over a composer, so the window keeps only the seat-owned ones here; the
 * host owns the incident and the decision, and a refusal reaches the caller
 * as the host's error.
 *
 * A finished move outlives the incident in `moves`. The host lets a moved
 * incident go as soon as its marker is written, and a same-thread move
 * re-keys it to the conversation it continued in first, so the notice that
 * says where a seat went keeps the move under the seat that asked, until the
 * person puts it away. It lasts as long as the window: the durable record of
 * a move is the replaced seat itself, closed for its limit.
 */
export const createSeatCarryOnState = (transport: SeatCarryOnTransport) => {
  let state: ReadonlyMap<string, CarryOnIncidentView> = new Map()
  let moves: ReadonlyMap<string, SeatMove> = new Map()
  /** Where each incident was first seen — the seat that asked. */
  const origin = new Map<string, string>()
  const dismissed = new Set<string>()
  const listeners = new Set<() => void>()
  const notify = () => { for (const listener of listeners) listener() }
  const note = (key: string, incident: CarryOnIncidentView) => {
    if (!origin.has(incident.incidentId)) origin.set(incident.incidentId, key)
    if (incident.state !== 'moved' || dismissed.has(incident.incidentId)) return
    const next = new Map(moves)
    next.set(incident.incidentId, { seat: origin.get(incident.incidentId)!, incident })
    moves = next
  }
  const keep = (key: string, incident: CarryOnIncidentView | null) => {
    const next = new Map(state)
    if (incident && incident.owner === 'seat') {
      next.set(key, incident)
      note(key, incident)
    } else next.delete(key)
    state = next
    notify()
  }
  return {
    get state(): ReadonlyMap<string, CarryOnIncidentView> { return state },
    /** Finished moves, by incident, until each is put away. */
    get moves(): ReadonlyMap<string, SeatMove> { return moves },
    reset(): void { state = new Map(); moves = new Map(); origin.clear(); dismissed.clear(); notify() },
    subscribe(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } },
    changed(notification: WireNotification): void {
      if (notification.method !== 'carryOn/changed') return
      const { key, incident } = notification.params
      keep(sessionKey(key.runtime, key.sessionId), incident)
    },
    /** A whole list from the host: the seats' questions still open. The store's one carry-on read hands it on. */
    listed(incidents: readonly CarryOnIncidentView[]): void {
      const seats = incidents.filter((one) => one.owner === 'seat')
      for (const one of seats) note(sessionKey(one.runtime, one.sessionId), one)
      state = new Map(seats.map((one) => [sessionKey(one.runtime, one.sessionId), one]))
      notify()
    },
    async refresh(): Promise<void> {
      const { incidents } = await transport.request('carryOn/list', {})
      this.listed(incidents)
    },
    async decide(decision: CarryOnDecision): Promise<void> {
      const { incident } = await transport.request('carryOn/decide', decision)
      keep(sessionKey(incident.runtime, incident.sessionId), incident)
    },
    /** The person put a moved seat's notice away. */
    dismissMove(incidentId: string): void {
      dismissed.add(incidentId)
      if (!moves.has(incidentId)) return
      const next = new Map(moves)
      next.delete(incidentId)
      moves = next
      notify()
    },
  }
}
