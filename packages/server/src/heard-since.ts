import { applyDelta, fullerGaps, reduceSession, type AgentEvent, type Session, type Turn, type TurnId } from '@harnessdesk/protocol'
import { publicationsIn, withPublications } from './publications.js'

type RowEvent = Extract<AgentEvent, { type: 'item/started' | 'item/completed' }>
const isRow = (event: AgentEvent): event is RowEvent => event.type === 'item/started' || event.type === 'item/completed'

/**
 * What comes in for a chat whose saved copy cannot be read: what its agent told of the past as it opened it, and what was
 * said since. Nothing is joined here. Once the copy can be read, the host weighs the agent's record against it as at any
 * opening, and what was said since goes behind that (`on`), so the chat is what it would be if it could have been read all
 * the time (decisions, 2026-12-30).
 */
export class HeardSince {
  readonly #events: AgentEvent[] = []
  #told: { readonly session: Session; readonly reading: boolean } | null = null

  /** `before`: the chat as the desk had let go of it, without its turns. */
  constructor(readonly before: Session) {}

  get size(): number { return this.#events.length }

  /** The agent's record, as it was told last before anything new was said. */
  get told(): { readonly session: Session; readonly reading: boolean } | null { return this.#told }

  /** A record that is told after new words has them in it as well. It is left to the next read, which brings what else it has. */
  tell(session: Session, reading: boolean): void {
    if (session.itemsLoaded && !this.#events.some(({ type }) => type.startsWith('turn/') || type.startsWith('item/'))) this.#told = { session, reading }
  }

  /** Keeps what the chat's turns, its name and its figures are made of. A row takes two places at most, however often it is told. */
  hear(event: AgentEvent): void {
    switch (event.type) {
      case 'item/delta': {
        const at = this.#events.findLastIndex(one => isRow(one) && one.turnId === event.turnId && one.item.id === event.itemId), row = this.#events[at]
        if (row && isRow(row)) this.#events[at] = { ...row, item: applyDelta(row.item, event.delta) }
        else this.#events.push(event)
        return
      }
      case 'item/started': case 'item/completed': {
        // The first says where it stands, the last how it is now, with what it leaves out of the one it replaces.
        const same = this.#events.filter(one => isRow(one) && one.turnId === event.turnId && one.item.id === event.item.id), last = same.at(-1)
        if (same.length < 2 || !last || !isRow(last)) break
        this.#events.splice(this.#events.indexOf(last), 1)
        const [turn] = reduceSession({ ...this.before, turns: [{ id: event.turnId, status: 'inProgress', items: [last.item] }] }, event).turns
        this.#events.push({ ...event, item: turn!.items[0]! })
        return
      }
      case 'turn/diff': case 'turn/plan': case 'turn/connection': this.#forget(one => one.type === event.type && one.turnId === event.turnId); break
      case 'session/title': case 'usage/updated': this.#forget(one => one.type === event.type); break
      case 'turn/started': case 'turn/completed': case 'notice': case 'error': case 'session/detached': break
      default: return
    }
    this.#events.push(event)
  }

  #forget(told: (event: AgentEvent) => boolean): void {
    const at = this.#events.findIndex(told)
    if (at >= 0) this.#events.splice(at, 1)
  }

  /**
   * `body` with what was said since, each row in its own turn. A saved row stays as it is unless it was still running,
   * and so does the way a saved turn ended. A turn that `body` does not hold has just what was heard of it.
   */
  on(body: Session): Session {
    const begun = new Set<TurnId>(), heard = new Set<string>()
    return this.#events.reduce((session, event) => {
      if (event.type === 'turn/started') begun.add(event.turn.id)
      if (!isRow(event) && event.type !== 'item/delta' && event.type !== 'turn/completed' && event.type !== 'turn/diff' && event.type !== 'turn/plan' && event.type !== 'turn/connection') return reduceSession(session, event)
      const id = event.type === 'turn/completed' ? event.turn.id : event.turnId
      const turn = session.turns.find(one => one.id === id), ended = !!turn && turn.status !== 'inProgress' && !begun.has(id)
      if (isRow(event) || event.type === 'item/delta') {
        const row = isRow(event) ? event.item.id : event.itemId, own = turn?.items.find(item => item.id === row), key = `${id}\u0000${row}`
        if (own && !heard.has(key) && ('status' in own ? own.status !== 'inProgress' : ended)) return session
        if (isRow(event)) heard.add(key)
        return reduceSession(turn || !isRow(event) ? session : { ...session, turns: [...session.turns, { id, status: 'completed', items: [] }] }, event)
      }
      if (!turn) return session
      if (event.type === 'turn/connection') {
        // Waits are the desk's alone: what was heard since takes away none that the copy has, and an ended turn keeps them too.
        const connectionGaps = fullerGaps(event.gaps, turn.connectionGaps)
        return { ...session, turns: session.turns.map(one => one === turn ? { ...turn, connectionGaps } : one) }
      }
      const told = reduceSession({ ...session, turns: [turn] }, event).turns[0]!
      const next = !ended ? { ...told, items: withPublications(told.items, publicationsIn(turn.items)) }
        : { ...filled(turn, told), items: event.type !== 'turn/completed' ? turn.items : [...turn.items, ...event.turn.items.filter(item => !turn.items.some(own => own.id === item.id))] }
      return { ...session, turns: session.turns.map(one => one === turn ? next : one) }
    }, body)
  }

  /** What can be shown while no copy can be read. It is never the body of the chat. Null when that is nothing. */
  alone(): Session | null {
    const shown = this.on({ ...this.before, turns: this.#told?.session.turns ?? [], itemsLoaded: true, partialHistory: true })
    return shown.turns.some(turn => turn.items.length > 0) ? shown : null
  }
}

/** `turn` as it is, with what it leaves out. */
const filled = (turn: Turn, told: Turn): Turn =>
  ({ ...turn, ...Object.fromEntries(Object.entries(told).filter(([field, value]) => value != null && turn[field as keyof Turn] == null)) })
