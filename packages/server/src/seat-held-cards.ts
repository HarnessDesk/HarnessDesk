import type { Intent, SeatRecord, SessionPointer, TeamState } from '@harnessdesk/protocol'
import { Serial } from './goals/assignments.js'
import { HomeFileReadError, readSavedFile, writeHomeFile } from './home-file.js'

type HeldCard = Pick<Intent, 'id' | 'state' | 'updatedAt'>
type Binding = (card: number) => SessionPointer | null | undefined

/** The whole file is checked before any completion from it is trusted. */
const parseHeld = (text: string): Map<string, Map<number, HeldCard>> => {
  const data = JSON.parse(text) as { version?: unknown; seats?: unknown } | null
  if (data?.version !== 1 || !Array.isArray(data.seats)) throw new Error('The Seat held-card history cannot be read.')
  const loaded = new Map<string, Map<number, HeldCard>>()
  for (const row of data.seats) {
    if (typeof row?.seat !== 'string' || !Array.isArray(row.cards)) throw new Error('The Seat held-card history cannot be read.')
    const cards = new Map<number, HeldCard>()
    for (const card of row.cards) {
      if (!Number.isSafeInteger(card?.id) || card.id <= 0 || !['open', 'claimed', 'blocked', 'done', 'abandoned'].includes(card.state) ||
        !Number.isFinite(card.updatedAt) || card.updatedAt < 0) throw new Error('The Seat held-card history cannot be read.')
      cards.set(card.id, { id: card.id, state: card.state, updatedAt: card.updatedAt })
    }
    loaded.set(row.seat, cards)
  }
  return loaded
}

const textOf = (held: ReadonlyMap<string, ReadonlyMap<number, HeldCard>>): string =>
  JSON.stringify({ version: 1, seats: [...held].map(([seat, cards]) => ({ seat, cards: [...cards.values()] })) })

/** Host-owned rest bookkeeping; never changes cards or the durable Seat record. */
export class SeatHeldCards {
  readonly #held = new Map<string, Map<number, HeldCard>>()
  readonly #writes = new Serial()
  #snapshot = ''
  #loaded = false

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    if (this.#loaded) return
    const loaded = await readSavedFile(this.file, 'Which cards each Seat held', parseHeld)
    this.#snapshot = loaded ? textOf(loaded) : ''
    // A Seat may have been followed already while the file could not be read: the later fact of each card stands.
    for (const [seat, cards] of loaded ?? []) {
      for (const [id, card] of this.#held.get(seat) ?? []) if (card.updatedAt >= (cards.get(id)?.updatedAt ?? 0)) cards.set(id, card)
      this.#held.set(seat, cards)
    }
    this.#loaded = true
  }

  cardsFor(seat: SeatRecord, board: TeamState, binding: Binding): readonly HeldCard[] {
    const mine = (pointer: SessionPointer | null | undefined): boolean =>
      pointer?.runtime === seat.session.runtime && pointer.sessionId === seat.session.sessionId
    const held = this.#held.get(seat.id) ?? new Map<number, HeldCard>()
    for (const entry of board.channel) {
      if (entry.kind === 'signal' && entry.signal === 'claimed' && entry.by.kind === 'agent' && mine(entry.by) && !held.has(entry.intent)) {
        // A missing card without recorded completion is unknown, never done.
        held.set(entry.intent, { id: entry.intent, state: 'open', updatedAt: seat.openedAt })
      }
    }
    for (const card of board.intents) {
      if (held.has(card.id) || mine(card.claim) || mine(binding(card.id))) {
        held.set(card.id, { id: card.id, state: card.claim ? 'claimed' : card.state, updatedAt: card.updatedAt })
      }
    }
    this.#held.set(seat.id, held)
    return [...held.values()]
  }

  /** Awaited before a board save: no completion or trimmed card loses its prior holder. */
  async observe(seats: readonly SeatRecord[], board: TeamState, binding: Binding): Promise<void> {
    await this.#writes.run(async () => {
      for (const seat of seats) {
        if (seat.board === board.id && !seat.closed && !seat.restored) this.cardsFor(seat, board, binding)
      }
      // A file that cannot be read is not written over. The board's own save goes on: this is bookkeeping beside it.
      try { await this.load() } catch (error) { if (error instanceof HomeFileReadError) return; throw error }
      const snapshot = this.#text()
      if (snapshot === this.#snapshot) return
      await writeHomeFile(this.file, `${snapshot}\n`)
      this.#snapshot = snapshot
    })
  }

  #text(): string { return textOf(this.#held) }
}
