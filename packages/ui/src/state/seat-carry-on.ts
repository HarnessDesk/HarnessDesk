import { sessionKey, type CarryOnDecision, type CarryOnIncidentView, type HostMethodName, type HostParams, type HostResult, type WireNotification } from '@harnessdesk/protocol'

interface SeatCarryOnTransport {
  request<M extends HostMethodName>(method: M, params: HostParams<M>): Promise<HostResult<M>>
}

/** A seat's finished move, kept for its notice: the incident as it moved, and the seat that asked. */
export interface SeatMove {
  /** This hop's own key: an incident that moves twice has a notice for each hop (#2554). */
  readonly key: string
  /** The session key of the seat whose question this was — the one that moved, not its replacement. */
  readonly seat: string
  readonly incident: CarryOnIncidentView
}

/** One hop of an incident: the seat that asked this time, and how it moved, once it has. */
interface Hop {
  readonly n: number
  readonly seat: string
  readonly from?: string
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
 *
 * When the replacement reaches a limit too, the host reopens the same
 * incident under the replacement's conversation and moves it on. That is a
 * hop of its own: its notice names the replacement as the seat that asked,
 * and putting the first notice away does not hide it (#2554).
 */
export const createSeatCarryOnState = (transport: SeatCarryOnTransport) => {
  let state: ReadonlyMap<string, CarryOnIncidentView> = new Map()
  let moves: ReadonlyMap<string, SeatMove> = new Map()
  /** Each incident's current hop: where it was seen asking, and how it moved. */
  const hops = new Map<string, Hop>()
  /** Put-away notices, by hop key. */
  const dismissed = new Set<string>()
  const listeners = new Set<() => void>()
  const notify = () => { for (const listener of listeners) listener() }
  const note = (key: string, incident: CarryOnIncidentView) => {
    const id = incident.incidentId
    const from = JSON.stringify([incident.from.name, incident.from.model ?? null, incident.from.account ?? null])
    let hop = hops.get(id)
    // A moved incident seen again, asking, or moved from somewhere else, was
    // reopened under the seat that replaced the first one.
    if (!hop) hop = { n: 0, seat: key }
    else if (hop.from !== undefined && (incident.state !== 'moved' || hop.from !== from)) hop = { n: hop.n + 1, seat: key }
    if (incident.state === 'moved') hop = { ...hop, from }
    hops.set(id, hop)
    const moveKey = `${id}#${hop.n}`
    if (incident.state !== 'moved' || dismissed.has(moveKey)) return
    const next = new Map(moves)
    next.set(moveKey, { key: moveKey, seat: hop.seat, incident })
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
    /** Finished moves, by hop, until each is put away. */
    get moves(): ReadonlyMap<string, SeatMove> { return moves },
    reset(): void { state = new Map(); moves = new Map(); hops.clear(); dismissed.clear(); notify() },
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
    /** The person put a moved seat's notice away: one hop's, by its `SeatMove.key`. */
    dismissMove(key: string): void {
      dismissed.add(key)
      if (!moves.has(key)) return
      const next = new Map(moves)
      next.delete(key)
      moves = next
      notify()
    },
  }
}
