import type { RuntimeId, SessionId, UnsentMessage } from '@harnessdesk/protocol'
import { sessionKey } from '@harnessdesk/protocol'

import { HomeFileReadError, readSavedFile, savedRecord, writeHomeFile } from './home-file.js'

/**
 * How much is kept: characters of one box, of all of them together, and days since it was last changed. What a person
 * types can be a secret, so words nobody came back to do not stay for good.
 */
export const UNSENT_LIMITS = { each: 200_000, all: 2_000_000, days: 30 } as const

const FORMAT = 1
/** Somebody typing changes a box several times a second: the file is written once in this time. */
const WRITE_MS = 1_000

interface Entry { readonly at: number; readonly draft: UnsentMessage['draft']; readonly size: number }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The words written in a window and not sent, over a quit: `<state>/unsent.json`, for its owner's eyes only. Whole, so
 * that what was sent or cleared is out of the file with the next write, which a clear does not wait for.
 */
export class UnsentMessages {
  #entries: Map<string, Entry> | null = null
  #timer: ReturnType<typeof setTimeout> | null = null
  #writtenAt = 0
  #work: Promise<unknown> = Promise.resolve()
  #closed = false

  constructor(private readonly file: string, private readonly failed: (error: unknown) => void = () => {}, private readonly now: () => number = Date.now) {}

  list(): Promise<readonly UnsentMessage[]> {
    return this.#next(async () => [...await this.#read()].map(([key, { draft }]) => ({ key, draft })))
  }

  /** Keeps what a box holds now, or with null forgets it. False when it is too long to be kept: what fitted before stays. */
  keep(key: string, draft: UnsentMessage['draft'] | null): Promise<boolean> {
    return this.#next(async () => {
      if (this.#closed) return false
      const entries = await this.#read()
      if (draft === null) {
        if (entries.delete(key)) await this.#write()
        return true
      }
      const size = JSON.stringify(draft).length
      if (size > UNSENT_LIMITS.each) return false
      // Set anew, so that the map stays in the order the boxes were last changed in.
      entries.delete(key)
      entries.set(key, { at: this.now(), draft, size })
      let all = [...entries.values()].reduce((sum, entry) => sum + entry.size, 0)
      for (const [oldest, entry] of entries) {
        if (all <= UNSENT_LIMITS.all) break
        entries.delete(oldest)
        all -= entry.size
      }
      this.#timer ??= setTimeout(() => void this.#next(() => this.#write()).catch(this.failed), Math.max(0, this.#writtenAt + WRITE_MS - Date.now()))
      return true
    })
  }

  async forget(runtime: RuntimeId, id: SessionId): Promise<void> { await this.keep(sessionKey(runtime, id), null) }

  /** What still waits to be written is written, and nothing after it. */
  close(): Promise<void> {
    return this.#next(async () => {
      this.#closed = true
      if (this.#timer !== null) await this.#write()
    })
  }

  #next<T>(run: () => Promise<T>): Promise<T> {
    const current = this.#work.then(run)
    this.#work = current.catch(() => {})
    return current
  }

  async #read(): Promise<Map<string, Entry>> {
    const entries = this.#entries ??= await readSavedFile(this.file, text => {
      const { kept } = savedRecord(this.file, text, FORMAT)
      if (!Array.isArray(kept)) throw new TypeError('Not the unsent messages')
      return new Map(kept.filter(isRecord).flatMap(({ key, at, draft }): [string, Entry][] =>
        typeof key === 'string' && typeof at === 'number' && isRecord(draft) ? [[key, { at, draft, size: JSON.stringify(draft).length }]] : []))
    }) ?? new Map()
    const oldest = this.now() - UNSENT_LIMITS.days * 24 * 60 * 60_000
    let gone = false
    for (const [key, { at }] of entries) if (at < oldest) gone = entries.delete(key)
    // Not only out of sight: out of the file. One that cannot be written now is with the next change.
    if (gone && !this.#closed) await this.#write().catch(this.failed)
    return entries
  }

  async #write(): Promise<void> {
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = null
    if (!this.#entries) return
    this.#writtenAt = Date.now()
    await writeHomeFile(this.file, JSON.stringify({ version: FORMAT, kept: [...this.#entries].map(([key, { at, draft }]) => ({ key, at, draft })) }), 0o600)
  }
}

/** A file that could not be read is told once by the Inbox (`filesUnreadable`), and never by its text. */
export const unsentTrouble = (error: unknown): string => error instanceof HomeFileReadError ? error.shortMessage : (error as NodeJS.ErrnoException | null)?.code ?? 'unknown'
