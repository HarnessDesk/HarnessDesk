import type { RuntimeId, SessionId, UnsentMessage } from '@harnessdesk/protocol'
import { sessionKey, unsentPrint, unsentText } from '@harnessdesk/protocol'

import { HomeFileReadError, readSavedFile, savedRecord, writeHomeFile } from './home-file.js'

/**
 * How much is kept: characters of one box, of all of them together, and days since it was last changed. What a person
 * types can be a secret, so words nobody came back to do not stay for good.
 */
export const UNSENT_LIMITS = { each: 200_000, all: 2_000_000, days: 30 } as const

const FORMAT = 1
/** Somebody typing changes a box several times a second: the file is written once in this time. */
const WRITE_MS = 1_000
/** How many boxes that were sent or cleared are remembered while the desk runs. */
const GONE_MAX = 1_000

interface Entry { readonly at: number; readonly draft: UnsentMessage['draft']; readonly size: number }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The words written in a window and not sent, over a quit: `<state>/unsent.json`, for its owner's eyes only. Whole, so
 * that what was sent or cleared is out of the file with the next write, which a clear does not wait for. A file that
 * cannot be read or written is said once, and until it can the words are kept in memory: no window hears of it.
 */
export class UnsentMessages {
  #entries: Map<string, Entry> | null = null
  /** The boxes sent or cleared since the desk started, the latest last: another window can still hold their words. */
  readonly #gone = new Set<string>()
  /** The file could not be read, so nothing is written over it: it is read again before each use. */
  #unread = false
  /** Memory holds what the file does not. */
  #unwritten = false
  #said = false
  #timer: ReturnType<typeof setTimeout> | null = null
  #writtenAt = 0
  #work: Promise<unknown> = Promise.resolve()
  #closed = false

  constructor(private readonly file: string, private readonly failed: (error: unknown) => void = () => {}, private readonly now: () => number = Date.now) {}

  list(): Promise<readonly UnsentMessage[]> {
    return this.#next(async () => [...await this.#read()].map(([key, { draft }]) => ({ key, draft })))
  }

  /**
   * Keeps what a box holds now, or with null forgets it. `false` when it is too long to be kept; its older version goes
   * too, since that would come back as if it were the last. `gone` for words nobody just wrote (`again`), over
   * others than it last knew here (`over`), or that were sent or cleared, and for a clear where others than `over` are.
   */
  keep(key: string, draft: UnsentMessage['draft'] | null, { again, over }: { readonly again?: boolean; readonly over?: readonly string[] } = {}): Promise<boolean | 'gone'> {
    return this.#next(async () => {
      if (this.#closed) return false
      const entries = await this.#read()
      const held = entries.get(key), print = (one: UnsentMessage['draft']): string => unsentPrint(unsentText(one))
      const refused = held ? (again || (draft === null && over)) && !over?.includes(print(held.draft))
        : again && draft !== null && this.#gone.has(key) && (!over || over[0] === print(draft))
      if (refused) return 'gone'
      const size = draft === null ? 0 : JSON.stringify(draft).length
      if (draft === null || size > UNSENT_LIMITS.each) {
        this.#gone.delete(key)
        this.#gone.add(key)
        for (const oldest of this.#gone) { if (this.#gone.size <= GONE_MAX) break; this.#gone.delete(oldest) }
        if (entries.delete(key)) this.#unwritten = true
        if (this.#unwritten) await this.#write()
        return draft === null
      }
      this.#gone.delete(key)
      // Set anew, so that the map stays in the order the boxes were last changed in.
      entries.delete(key)
      entries.set(key, { at: this.now(), draft, size })
      this.#fit(entries)
      this.#unwritten = true
      this.#timer ??= setTimeout(() => void this.#next(() => this.#write()), Math.max(0, this.#writtenAt + WRITE_MS - Date.now()))
      return true
    })
  }

  async forget(runtime: RuntimeId, id: SessionId): Promise<void> { await this.keep(sessionKey(runtime, id), null) }

  /** What still waits to be written is written, and nothing after it. */
  close(): Promise<void> {
    return this.#next(async () => {
      this.#closed = true
      if (this.#unwritten) await this.#write()
    })
  }

  #next<T>(run: () => Promise<T>): Promise<T> {
    const current = this.#work.then(run)
    this.#work = current.catch(() => {})
    return current
  }

  /** The boxes left alone longest go first. */
  #fit(entries: Map<string, Entry>): void {
    let all = [...entries.values()].reduce((sum, entry) => sum + entry.size, 0)
    for (const [oldest, entry] of entries) {
      if (all <= UNSENT_LIMITS.all) break
      entries.delete(oldest)
      all -= entry.size
    }
  }

  #say(error: unknown): void {
    if (!this.#said) this.failed(error)
    this.#said = true
  }

  async #read(): Promise<Map<string, Entry>> {
    if (!this.#entries || this.#unread) {
      const written = this.#entries
      try {
        this.#entries = await readSavedFile(this.file, text => {
          const { kept } = savedRecord(this.file, text, FORMAT)
          if (!Array.isArray(kept)) throw new TypeError('Not the unsent messages')
          return new Map(kept.filter(isRecord).flatMap(({ key, at, draft }): [string, Entry][] =>
            typeof key === 'string' && typeof at === 'number' && isRecord(draft) ? [[key, { at, draft, size: JSON.stringify(draft).length }]] : []))
        }) ?? new Map()
        this.#unread = false
        // It can be read again: what was written and sent meanwhile is newer than what it holds.
        for (const [key, entry] of written ?? []) { this.#entries.delete(key); this.#entries.set(key, entry) }
        for (const key of this.#gone) this.#entries.delete(key)
        if (written) this.#fit(this.#entries)
      } catch (error) {
        this.#say(error)
        this.#unread = true
        this.#entries ??= new Map()
      }
    }
    const entries = this.#entries!
    const oldest = this.now() - UNSENT_LIMITS.days * 24 * 60 * 60_000
    let gone = false
    for (const [key, { at }] of entries) if (at < oldest) gone = entries.delete(key)
    // Not only out of sight: out of the file. One that cannot be written now is with the next change.
    if (gone) this.#unwritten = true
    if (gone && !this.#closed) await this.#write()
    return entries
  }

  async #write(): Promise<void> {
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = null
    if (this.#unread) await this.#read()
    if (!this.#entries || this.#unread) return
    this.#writtenAt = Date.now()
    try {
      await writeHomeFile(this.file, JSON.stringify({ version: FORMAT, kept: [...this.#entries].map(([key, { at, draft }]) => ({ key, at, draft })) }), 0o600)
      this.#unwritten = this.#said = false
    } catch (error) { this.#say(error) }
  }
}

/** A file that could not be read is told once by the Inbox (`filesUnreadable`), and never by its text. */
export const unsentTrouble = (error: unknown): string => error instanceof HomeFileReadError ? error.shortMessage : (error as NodeJS.ErrnoException | null)?.code ?? 'unknown'
