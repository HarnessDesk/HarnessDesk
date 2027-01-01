import { ceilingOfPermission, sessionKey, type FlowSeatRecord, type SeatId, type SeatRecord } from '@harnessdesk/protocol'

import { foldSeats, foldTurn, mintId, ranOf, type ConsultUsage, type SeatConsult, type SeatOpening, type SeatTurn } from './records.js'
import { projectOf, revisionOf } from './revision.js'
import type { EvidenceStore } from './store.js'

/**
 * Every Seat this desk kept, durable, and each conversation's in the order it
 * was seated.
 *
 * The store is the truth and this is its index: read whole at start (`load`),
 * then kept current by the writes a Seat gets — its opening, when the seat is
 * kept, its closing, when the desk lets it go, and between them each of its
 * turns, from which `ran` is read. The opening and the closing are awaited, so
 * a Seat the desk answers with is a Seat already on disk.
 *
 * A Seat a backup brought (`restored`) is history. It is indexed and drawn,
 * but a Seat this desk kept always comes first for a conversation, and the
 * desk never closes a restored one: what it says about that conversation was
 * said somewhere else.
 */

/** What the desk knows when it keeps a seat. The checkout, the id and the time are read here. */
export type SeatOpeningInput = Omit<SeatOpening, 'id' | 'checkout' | 'openedAt'> & {
  /** The folder the conversation works in. */
  readonly cwd: string
  /** The independently admitted project, when opening through the host. */
  readonly project?: string
}

/**
 * What a flow's seat records: a runtime on a seat in a role on a board, and no
 * Agent — a flow seats runtimes until phase 6 gives its roles Agents. Its
 * standing order is the role's `permission:`; `ceiling` is the one value
 * phase 3 changes here.
 */
export const flowSeatInput = (room: string, seat: FlowSeatRecord): SeatOpeningInput => ({
  agent: null,
  briefDigest: null,
  seat: seat.spec,
  seatLabel: seat.seat,
  passedOver: [],
  standing: { kind: 'permission', permission: seat.permission },
  ceiling: { level: ceilingOfPermission(seat.permission), hold: 'asked' },
  cwd: seat.cwd,
  session: { runtime: seat.runtime, sessionId: seat.sessionId },
  board: room,
  role: seat.role,
})

export class SeatBook {
  readonly #store: EvidenceStore
  readonly #now: () => number
  readonly #byId = new Map<SeatId, SeatRecord>()
  readonly #bySession = new Map<string, SeatId[]>()
  /** The project each Seat's record is kept under, so its closing goes beside its opening. */
  readonly #projects = new Map<SeatId, string>()
  /** Consults each Seat opened with `ask_agent`, by the consult's conversation. */
  readonly #consults = new Map<string, SeatConsult>()
  /** Each Seat's turns, by turn id: the ending of one over its beginning. */
  readonly #turns = new Map<SeatId, Map<string, SeatTurn>>()
  /** The turns running in this process: a beginning read back that is not one of them never ended. */
  readonly #running = new Set<string>()
  /** Openings still reading git before they write: a quit waits for them too (`settled`). */
  readonly #inFlight = new Set<Promise<unknown>>()
  /** Where a Team's Seat is being recorded: it may have read its branch, and no record names it yet. */
  readonly #recording = new Map<Promise<unknown>, string>()
  #read = false
  #unread: string | null = null

  constructor(store: EvidenceStore, now: () => number = Date.now) {
    this.#store = store
    this.#now = now
  }

  /** Reads every project's Seats, whole: at start, and again after a restore. */
  async load(): Promise<void> {
    this.#read = false
    this.#unread = null
    this.#byId.clear()
    this.#bySession.clear()
    this.#projects.clear()
    this.#consults.clear()
    this.#turns.clear()
    const at = (path: string) => (error: unknown): never => {
      this.#unread = path
      throw error
    }
    for (const project of await this.#store.projects().catch(at(this.#store.directory))) {
      const { lines } = await this.#store.read(project, 'seats').catch(at(this.#store.pathOf(project, 'seats')))
      for (const seat of foldSeats(lines)) this.#index(seat, project)
      for (const line of lines) {
        if (line.type === 'seat-consult') this.#foldConsult(line.consult)
        if (line.type === 'seat-turn') this.#foldTurn(line.turn)
      }
    }
    for (const id of this.#byId.keys()) this.#settle(id)
    this.#read = true
  }

  #foldTurn(turn: SeatTurn): boolean {
    const seat = turn.seat as SeatId
    const turns = this.#turns.get(seat) ?? new Map<string, SeatTurn>()
    this.#turns.set(seat, turns)
    return foldTurn(turns, turn)
  }

  /** Reads a Seat's `ran` again from its turns. */
  #settle(id: SeatId): void {
    const seat = this.#byId.get(id)
    if (!seat) return
    const ran = ranOf(seat, [...this.#turns.get(id)?.values() ?? []], (turn) => this.#running.has(JSON.stringify([id, turn.turn])))
    const { ran: _before, ...rest } = seat
    this.#byId.set(id, ran ? { ...rest, ran } : rest)
  }

  /**
   * A Seat's record as it stood at `at`, for words that have to read the same
   * when they are built again later: only the turns begun by then, and of them
   * only what was known by then.
   */
  asOf(id: SeatId, at: number): SeatRecord | null {
    const seat = this.#byId.get(id)
    if (!seat) return null
    const { ran: _now, ...rest } = seat
    const turns = this.turnsOf(id).filter((turn) => turn.on.some((one) => one.at <= at))
    const ran = turns.length === 0 ? undefined : ranOf(seat, turns, (turn) => this.#running.has(JSON.stringify([id, turn.turn])), at)
    return ran ? { ...rest, ran } : rest
  }

  /** A Seat's turns, oldest first. */
  turnsOf(id: SeatId): readonly SeatTurn[] {
    return [...this.#turns.get(id)?.values() ?? []].sort((a, b) => a.startedAt - b.startedAt)
  }

  /**
   * A turn of a Seat as it stands: begun, further on, or ended. Held at once,
   * so a read sees it, and written behind that. One the desk has not seen end
   * counts as running for as long as this process lives.
   */
  async keepTurn(id: SeatId, turn: Omit<SeatTurn, 'seat'>): Promise<void> {
    const key = JSON.stringify([id, turn.turn])
    if (turn.endedAt === null) this.#running.add(key)
    else this.#running.delete(key)
    const line: SeatTurn = { seat: id, ...turn }
    const project = this.#projects.get(id)
    const added = project !== undefined && this.#foldTurn(line)
    this.#settle(id)
    if (added) await this.#store.append(project, 'seats', [{ type: 'seat-turn', turn: line }])
  }

  /** Whether every Seat this desk kept is held here: false while they are read, and when they could not be. */
  get complete(): boolean {
    return this.#read
  }

  /** The file or folder that could not be read, which left this without the Seats it holds: null when none did. */
  get unread(): string | null {
    return this.#unread
  }

  /** The project, or else the folder, of each Team's Seat being recorded now. */
  recording(): readonly string[] {
    return [...this.#recording.values()]
  }

  /** An opening, then the first closing: a second of either changes nothing. */
  #foldConsult(consult: SeatConsult): boolean {
    const key = sessionKey(consult.runtime, consult.sessionId)
    const known = this.#consults.get(key)
    if (known && (known.closedAt !== null || consult.closedAt === null)) return false
    this.#consults.set(key, known ? { ...known, closedAt: consult.closedAt, usage: consult.usage ?? null } : consult)
    return true
  }

  /**
   * A Seat is about to ask another agent: whose consult it is, written
   * beside the Seat's own record before the question is sent, so what the
   * consult spends stays the Seat's after the conversation is gone, after a
   * restart, and after a desk that stopped mid-consult. Nothing is written
   * for a Seat this desk does not hold.
   */
  async consultOpened(consult: Omit<SeatConsult, 'closedAt' | 'usage'>): Promise<void> {
    await this.#writeConsult({ ...consult, closedAt: null })
  }

  /** The consult ended: when, and what its live conversation reported it spent (null: unknown). */
  async consultClosed(consult: Omit<SeatConsult, 'closedAt' | 'usage'>, closedAt: number, usage: ConsultUsage | null): Promise<void> {
    await this.#writeConsult({ ...consult, closedAt, usage })
  }

  async #writeConsult(consult: SeatConsult): Promise<void> {
    const project = this.#projects.get(consult.seat as SeatId)
    const known = this.#consults.get(sessionKey(consult.runtime, consult.sessionId))
    if (!project || (known && (known.closedAt !== null || consult.closedAt === null))) return
    await this.#store.append(project, 'seats', [{ type: 'seat-consult', consult }])
    this.#foldConsult(consult)
  }

  /** Every consult a Seat here opened, as written. */
  consults(): readonly SeatConsult[] {
    return [...this.#consults.values()]
  }

  /** Writes a kept seat's record, and answers it once it is on disk. */
  opened(input: SeatOpeningInput): Promise<SeatRecord> {
    const writing = this.#open(input)
    this.#inFlight.add(writing)
    if (input.board !== null) this.#recording.set(writing, input.project ?? input.cwd)
    const done = (): void => {
      this.#inFlight.delete(writing)
      this.#recording.delete(writing)
    }
    writing.then(done, done)
    return writing
  }

  /** Resolves once every opening already asked for has been written, or has failed. */
  async settled(): Promise<void> {
    await Promise.allSettled([...this.#inFlight])
  }

  async #open(input: SeatOpeningInput): Promise<SeatRecord> {
    const { cwd, project: admitted, ...rest } = input
    const project = admitted ?? await projectOf(cwd)
    const revision = await revisionOf(cwd)
    const opening: SeatOpening = {
      ...rest,
      recordsTurns: true,
      id: mintId(),
      checkout: { cwd, project, branch: revision?.branch ?? null, head: revision?.head ?? null },
      openedAt: this.#now(),
    }
    await this.#store.append(project, 'seats', [{ type: 'seat', record: opening }])
    this.#index({ ...opening, closed: null }, project)
    this.#settle(opening.id)
    return this.#byId.get(opening.id)!
  }

  /** Closes this desk's open records for a deleted conversation, once each. */
  async closed(runtime: string, sessionId: string, why: string): Promise<SeatRecord[]> {
    const open = this.of(runtime, sessionId).filter((seat) => seat.closed === null && !seat.restored)
    const out: SeatRecord[] = []
    for (const seat of open) out.push(await this.closeId(seat.id, why))
    return out
  }

  /** A conversation's Seats, oldest first. */
  of(runtime: string, sessionId: string): SeatRecord[] {
    return (this.#bySession.get(sessionKey(runtime, sessionId)) ?? [])
      .flatMap((id) => {
        const seat = this.#byId.get(id)
        return seat ? [seat] : []
      })
      .sort((a, b) => a.openedAt - b.openedAt)
  }

  /**
   * The Seat a conversation holds now: its latest one this desk kept — or,
   * when this desk kept none, the latest a backup brought, as history — or
   * null when it was never seated.
   */
  latestOf(runtime: string, sessionId: string): SeatRecord | null {
    const seats = this.of(runtime, sessionId)
    return seats.filter((seat) => !seat.restored).at(-1) ?? seats.at(-1) ?? null
  }

  /** The latest Seat this desk itself kept for a conversation, or null: only these say which Agent it is. */
  latestKeptOf(runtime: string, sessionId: string): SeatRecord | null {
    return this.of(runtime, sessionId).filter((seat) => !seat.restored).at(-1) ?? null
  }

  byId(id: SeatId): SeatRecord | null {
    return this.#byId.get(id) ?? null
  }

  projectFor(id: SeatId): string | null { return this.#projects.get(id) ?? null }

  all(): readonly SeatRecord[] {
    return [...this.#byId.values()]
  }

  async importOpening(project: string, opening: SeatOpening): Promise<SeatRecord> {
    const canonical = (value: unknown): string => {
      if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
      if (value !== null && typeof value === 'object') {
        return `{${Object.entries(value).filter(([, field]) => field !== undefined)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, field]) => `${JSON.stringify(key)}:${canonical(field)}`).join(',')}}`
      }
      return JSON.stringify(value) ?? 'null'
    }
    await this.#store.merge(project, 'seats', [{ type: 'seat', record: opening }], (line, here, added) => {
      const previous = [...here, ...added].find((one) => one.type === 'seat' && one.record.id === opening.id)
      if (!previous) return 'add'
      if (previous.type !== 'seat' || line.type !== 'seat' || canonical(previous.record) !== canonical(line.record)) {
        throw new Error('A different Seat already has this id. The existing evidence was kept.')
      }
      return 'duplicate'
    })
    const { lines } = await this.#store.read(project, 'seats')
    const record = foldSeats(lines).find((one) => one.id === opening.id)
    if (!record) throw new Error('The imported Seat could not be read back. Repair the evidence store and retry.')
    this.#index(record, project)
    this.#byId.set(record.id, record)
    this.#settle(record.id)
    return this.#byId.get(record.id)!
  }

  async closeId(id: SeatId, why: string): Promise<SeatRecord> {
    const seat = this.#byId.get(id)
    if (!seat) throw new Error('That Seat is not recorded on this desk.')
    if (seat.restored) throw new Error('A restored Seat is history and cannot be closed here.')
    const project = this.#projects.get(id) ?? seat.checkout.project
    await this.#store.merge(project, 'seats', [
      { type: 'seat-closed', closing: { seat: id, at: this.#now(), why } },
    ], (_line, here, added) =>
      [...here, ...added].some((line) => line.type === 'seat-closed' && line.closing.seat === id)
        ? 'duplicate'
        : 'add',
    )
    const { lines } = await this.#store.read(project, 'seats')
    const closed = foldSeats(lines).find((record) => record.id === id)
    if (!closed) throw new Error('The Seat closing could not be read back. Retry after fixing the evidence store.')
    this.#byId.set(id, closed)
    this.#settle(id)
    return this.#byId.get(id)!
  }

  #index(seat: SeatRecord, project: string): void {
    if (this.#byId.has(seat.id)) return
    this.#byId.set(seat.id, seat)
    this.#projects.set(seat.id, project)
    const key = sessionKey(seat.session.runtime, seat.session.sessionId)
    this.#bySession.set(key, [...(this.#bySession.get(key) ?? []), seat.id])
  }
}
