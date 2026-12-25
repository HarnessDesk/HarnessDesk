import { randomUUID } from 'node:crypto'
import { copyFile, open, readFile, rename, rm } from 'node:fs/promises'

import { MCP_DAILY_STARTS_DEFAULT, MCP_DAILY_STARTS_MAX, type McpStartsView } from '@harnessdesk/protocol'

/**
 * How many starts assistants have had on this desk today, together.
 *
 * Whether an assistant may start work is its own permission
 * (`assistants.ts`). This is the bound on top of it: a count of starts per
 * local day, not money, because money is known only after a run, and a
 * subscription seat reports none, so a cap in dollars would admit work it
 * cannot price. A count is exact at the one moment a gate can act, admission.
 *
 * The gate belongs to the host, never to the command line, because a number
 * the caller holds is the caller's to change (`docs/decisions.md`).
 */
export interface McpStartsState {
  readonly version: 1
  readonly revision: number
  readonly dailyStarts: number
  /** The local day `started` counts, `YYYY-MM-DD`. It never moves backward. */
  readonly day: string
  readonly started: number
}

/** What an admission hands back, for a refund if the start then fails. */
export interface McpStartTicket { readonly day: string }

export type McpAdmission =
  | { readonly ok: true; readonly ticket: McpStartTicket }
  | { readonly ok: false; readonly code: 'mcpDailyCap'; readonly detail: string }

export interface McpStartsClock {
  now(): number
  /** The desk's local calendar day for an instant, `YYYY-MM-DD`. */
  localDay(ms: number): string
}

/** The person's own day, not UTC: "20 a day" is read in their day. */
export const localDay = (ms: number): string => {
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

const systemClock: McpStartsClock = { now: () => Date.now(), localDay }
const coded = (message: string, code: string): Error => Object.assign(new Error(message), { code })
const NEWER_FILE = 'A newer HarnessDesk counts today’s starts, and this one cannot read its count, so assistants start nothing. The person can update HarnessDesk.'

export class McpStarts {
  readonly #path: string
  readonly #clock: McpStartsClock
  #state: McpStartsState | null = null
  /** The file is a newer desk's. It is left as it is, and nothing starts. */
  #newer = false
  /** Every read and change goes through one chain, so two admissions never see the same count. */
  #chain: Promise<unknown> = Promise.resolve()

  constructor(path: string, clock: McpStartsClock = systemClock) {
    this.#path = path
    this.#clock = clock
  }

  view(): Promise<McpStartsView> {
    return this.#transact(state => ({ next: null, value: this.#viewOf(state) }))
  }

  set(revision: number, dailyStarts: number): Promise<McpStartsView> {
    return this.#transact(state => {
      if (this.#newer) throw Object.assign(new Error(NEWER_FILE), { wireCode: 'refused' })
      if (revision !== state.revision) throw coded('This number changed. Read it again before saving.', 'HD_MCP_STARTS_STALE')
      if (!Number.isSafeInteger(dailyStarts) || dailyStarts < 1 || dailyStarts > MCP_DAILY_STARTS_MAX) {
        throw Object.assign(new Error(`Starts a day must be a whole number from 1 to ${MCP_DAILY_STARTS_MAX}.`), { wireCode: 'badRequest' })
      }
      // Lowering the number below what today has used is allowed: the rest of the day is refused.
      const next: McpStartsState = { ...state, revision: state.revision + 1, dailyStarts }
      return { next, value: this.#viewOf(next) }
    })
  }

  admit(now = this.#clock.now()): Promise<McpAdmission> {
    return this.#transact<McpAdmission>(state => {
      if (this.#newer) return { next: null, value: { ok: false, code: 'mcpDailyCap', detail: NEWER_FILE } }
      if (state.started >= state.dailyStarts) {
        return { next: null, value: { ok: false, code: 'mcpDailyCap', detail: `Today's ${state.dailyStarts} starts from assistants are used. They reset at midnight, and the person can change the number in HarnessDesk.` } }
      }
      return { next: { ...state, started: state.started + 1 }, value: { ok: true, ticket: { day: state.day } } }
    }, now)
  }

  /** A start that failed costs nothing. One that began and then stopped still counts, and so does yesterday's. */
  refund(ticket: McpStartTicket): Promise<void> {
    return this.#transact(state => ({
      next: state.day === ticket.day && state.started > 0 ? { ...state, started: state.started - 1 } : null,
      value: undefined,
    }))
  }

  #viewOf(state: McpStartsState): McpStartsView {
    return { ...state, remaining: Math.max(0, state.dailyStarts - state.started) }
  }

  #transact<T>(change: (state: McpStartsState) => { readonly next: McpStartsState | null; readonly value: T }, now?: number): Promise<T> {
    const run = this.#chain.then(async () => {
      const at = now ?? this.#clock.now()
      const loaded = this.#state ?? await this.#load(at)
      // A new local day starts the count again. A clock set back keeps the
      // stored day and its count, so changing the clock cannot reset the cap.
      const today = this.#clock.localDay(at)
      const current = today > loaded.day && !this.#newer ? { ...loaded, day: today, started: 0 } : loaded
      this.#state = current
      const { next, value } = change(current)
      if (next) {
        await this.#write(next)
        this.#state = next
      }
      return value
    })
    this.#chain = run.catch(() => {})
    return run
  }

  async #load(now: number): Promise<McpStartsState> {
    const fresh: McpStartsState = { version: 1, revision: 0, dailyStarts: MCP_DAILY_STARTS_DEFAULT, day: this.#clock.localDay(now), started: 0 }
    // How much of today a file that cannot be read had used is not known, so today counts as used. The number, set again, lets work start.
    const used: McpStartsState = { ...fresh, started: fresh.dailyStarts }
    let text: string
    try { text = await readFile(this.#path, 'utf8') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fresh
      throw error
    }
    // An earlier desk's file also held a switch; the number and the day's count still stand.
    try {
      const raw = JSON.parse(text) as Partial<Record<keyof McpStartsState, unknown>>
      if (Number.isSafeInteger(raw.version) && (raw.version as number) > 1) { this.#newer = true; return used }
      const integer = (value: unknown, minimum: number, maximum = Number.MAX_SAFE_INTEGER): value is number =>
        Number.isSafeInteger(value) && (value as number) >= minimum && (value as number) <= maximum
      if (raw.version === 1 && integer(raw.revision, 0) && integer(raw.dailyStarts, 1, MCP_DAILY_STARTS_MAX) &&
          typeof raw.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.day) && integer(raw.started, 0)) {
        // Until the person chooses a number (the first revision), the number is this desk's default, whatever an earlier one's was.
        return { version: 1, revision: raw.revision, dailyStarts: raw.revision === 0 ? MCP_DAILY_STARTS_DEFAULT : raw.dailyStarts, day: raw.day, started: raw.started }
      }
    } catch { /* said below: today counts as used */ }
    // Kept beside it, and today said as used in its place, once: read as damaged again at every launch, no day would ever be a new one.
    await copyFile(this.#path, `${this.#path}.corrupt-${now}`)
    await this.#write(used)
    return used
  }

  async #write(state: McpStartsState): Promise<void> {
    const temporary = `${this.#path}.${randomUUID()}.tmp`
    try {
      const handle = await open(temporary, 'wx', 0o600)
      try {
        await handle.writeFile(JSON.stringify(state))
        await handle.sync()
      } finally { await handle.close() }
      await rename(temporary, this.#path)
    } finally {
      await rm(temporary, { force: true })
    }
  }
}
