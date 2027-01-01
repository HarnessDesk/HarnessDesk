import type { RuntimeId, SessionId } from '@harnessdesk/protocol'

import { HomeFileReadError, readSavedFile, savedRecord, writeHomeFile } from './home-file.js'
import type { RemoteEventsSource } from './ledger/remote.js'
import type { UsageRow } from './ledger/store.js'
import { NAMES_LIMIT, NAME_LENGTH_LIMIT } from './names.js'

/** What one question for a name used, as the agent counted it. */
export interface NamingUse {
  readonly runtime: string
  readonly at: number
  /** The model asked, `unknown` where the agent did not say which. */
  readonly model: string
  /** The project the chat belongs to, whose spend this is. */
  readonly project: string
  readonly input: number
  readonly cached: number
  readonly output: number
}

interface Entry {
  readonly runtime: string
  readonly sessionId: string
  /** How often its agent was asked. Written before each question, so a crash in the middle of one still counts. */
  readonly tries: number
  readonly name?: string
  /** The person named the chat, so no agent is asked about it. */
  readonly settled?: true
  /** The words somebody chose for it, whoever keeps the name: a title that is these words is a name, however it reads. */
  readonly given?: string
}

/** Words somebody chose for a chat, as a backup carries them. */
interface Given { readonly runtime: string; readonly sessionId: string; readonly name: string }

const FORMAT = 1
/** The questions kept for the usage pages: longer than any of them looks back. */
const USES_MS = 400 * 24 * 60 * 60_000
const keyOf = (runtime: string, id: string): string => `${runtime} ${id}`
const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

/**
 * The names chats got from their own agents (`<state>/chat-names.json`), how often each agent was asked, and what the
 * questions used. A name the person gave is kept in `SessionNames` or by the agent; here are only the words they chose, to
 * know them by: this file is what lets the desk tell its own naming from theirs.
 */
export class ChatNames {
  readonly #path: string
  readonly #entries = new Map<string, Entry>()
  #uses: NamingUse[] = []
  #loaded = false
  /** The last write failed, so what is here is not in the file yet. */
  #unwritten = false
  #loading: Promise<void> | null = null
  #writes: Promise<void> = Promise.resolve()

  constructor(path: string) { this.#path = path }

  /** False while the file is there and cannot be read: nothing is asked then, since nobody knows who was asked before. */
  async load(): Promise<boolean> {
    try { await this.#read() } catch (error) { if (!(error instanceof HomeFileReadError)) throw error }
    return this.#loaded
  }

  /** Refuses where the file cannot be read, so nothing is ever written over it. */
  async #read(): Promise<void> {
    if (this.#loaded) return
    this.#loading ??= (async () => {
      const raw = await readSavedFile(this.#path, text => savedRecord(this.#path, text, FORMAT) as { entries?: unknown; uses?: unknown })
      for (const one of Array.isArray(raw?.entries) ? raw.entries as Partial<Entry>[] : []) {
        if (typeof one?.runtime !== 'string' || typeof one.sessionId !== 'string') continue
        this.#entries.set(keyOf(one.runtime, one.sessionId), { runtime: one.runtime, sessionId: one.sessionId, tries: count(one.tries),
          ...(typeof one.name === 'string' && one.name ? { name: one.name } : {}), ...(one.settled === true ? { settled: true } : {}),
          ...(typeof one.given === 'string' && one.given ? { given: one.given } : {}) })
      }
      for (const one of Array.isArray(raw?.uses) ? raw.uses as Partial<NamingUse>[] : []) {
        if (typeof one?.runtime !== 'string' || !count(one.at)) continue
        this.#uses.push({ runtime: one.runtime, at: count(one.at), model: typeof one.model === 'string' ? one.model : 'unknown',
          project: typeof one.project === 'string' ? one.project : '', input: count(one.input), cached: count(one.cached), output: count(one.output) })
      }
      this.#loaded = true
    })().finally(() => { this.#loading = null })
    await this.#loading
  }

  nameOf(runtime: RuntimeId, id: SessionId): string | null { return this.#entries.get(keyOf(runtime, id))?.name ?? null }
  tries(runtime: RuntimeId, id: SessionId): number { return this.#entries.get(keyOf(runtime, id))?.tries ?? 0 }
  settled(runtime: RuntimeId, id: SessionId): boolean { return this.#entries.get(keyOf(runtime, id))?.settled === true }
  given(runtime: RuntimeId, id: SessionId): string | null { return this.#entries.get(keyOf(runtime, id))?.given ?? null }
  uses(runtime: string): readonly NamingUse[] { return this.#uses.filter(one => one.runtime === runtime) }

  #person(runtime: RuntimeId, id: SessionId): Pick<Entry, 'settled' | 'given'> {
    const { settled, given } = this.#entries.get(keyOf(runtime, id)) ?? {}
    return { ...(settled ? { settled } : {}), ...(given ? { given } : {}) }
  }

  async asking(runtime: RuntimeId, id: SessionId): Promise<void> {
    await this.#read()
    this.#entries.set(keyOf(runtime, id), { runtime, sessionId: id, tries: this.tries(runtime, id) + 1, ...this.#person(runtime, id) })
    await this.#write()
  }

  async keep(runtime: RuntimeId, id: SessionId, name: string): Promise<void> {
    await this.#read()
    if (this.settled(runtime, id)) return
    this.#entries.set(keyOf(runtime, id), { runtime, sessionId: id, tries: this.tries(runtime, id), ...this.#person(runtime, id), name })
    await this.#write()
  }

  /** The person named the chat. What its agent called it is let go. Known from this call on, written after it. */
  async settle(runtime: RuntimeId, id: SessionId): Promise<void> {
    await this.#read()
    if (this.settled(runtime, id)) return
    this.#entries.set(keyOf(runtime, id), { runtime, sessionId: id, tries: this.tries(runtime, id), ...this.#person(runtime, id), settled: true })
    await this.#write()
  }

  /**
   * The words chats were just named with. An empty name takes them back, and so does one nobody chose (`null`). Known from
   * this call on, before the list says the new name, and written after it.
   */
  async give(names: readonly { readonly runtime: RuntimeId; readonly id: SessionId; readonly name: string | null }[]): Promise<void> {
    if (!this.#loaded) await this.#read()
    let changed = false
    for (const { runtime, id, name } of names) {
      const given = name?.trim() || null
      if (given === this.given(runtime, id)) continue
      changed = true
      this.#entries.set(keyOf(runtime, id), { runtime, sessionId: id, tries: this.tries(runtime, id), settled: true, ...(given ? { given } : {}) })
    }
    if (changed || this.#unwritten) await this.#write()
  }

  /** The words somebody chose, for a backup: those of chats whose agent keeps the name too. */
  async chosen(): Promise<Given[]> {
    await this.#read()
    return [...this.#entries.values()].flatMap(({ runtime, sessionId, given }) => given ? [{ runtime, sessionId, name: given }] : [])
  }

  /**
   * Adds those a backup carried, never over words chosen here. They say nothing by themselves, only a title that is these
   * words is a name, so what is known of the chat here stays.
   */
  async restore(raw: unknown): Promise<void> {
    await this.#read()
    let changed = false
    for (const one of Array.isArray(raw) ? raw.slice(0, NAMES_LIMIT) : []) {
      const { runtime, sessionId, name } = (one ?? {}) as Partial<Record<keyof Given, unknown>>, given = typeof name === 'string' ? name.trim() : ''
      if (typeof runtime !== 'string' || !runtime || runtime.includes(' ') || typeof sessionId !== 'string' || !sessionId ||
        !given || given.length > NAME_LENGTH_LIMIT) continue
      const key = keyOf(runtime, sessionId), known = this.#entries.get(key)
      if (known?.given) continue
      changed = true
      this.#entries.set(key, { ...(known ?? { runtime, sessionId, tries: 0 }), given })
    }
    if (changed) await this.#write()
  }

  async used(use: NamingUse): Promise<void> {
    await this.#read()
    this.#uses = [...this.#uses.filter(one => one.at > use.at - USES_MS), use]
    await this.#write()
  }

  /** For a chat deleted for good. What its name used stays counted. */
  async forget(runtime: RuntimeId, id: SessionId): Promise<void> {
    await this.#read()
    if (this.#entries.delete(keyOf(runtime, id))) await this.#write()
  }

  async #write(): Promise<void> {
    const current = this.#writes.then(() =>
      writeHomeFile(this.#path, `${JSON.stringify({ version: FORMAT, entries: [...this.#entries.values()], uses: this.#uses }, null, 2)}\n`))
    this.#writes = current.catch(() => {})
    try { await current; this.#unwritten = false } catch (error) { this.#unwritten = true; throw error }
  }
}

const startOfDay = (at: number): number => new Date(at).setHours(0, 0, 0, 0)

/**
 * What the questions for names used, for the usage pages. An agent asked this way keeps no transcript, so no scan of its
 * files finds them and nothing is counted twice. It answers for these questions only, never for a whole day.
 */
export class ChatNamingUsage implements RemoteEventsSource {
  readonly syncEveryScan = true
  readonly accounting = false as const

  constructor(readonly runtime: string, private readonly names: ChatNames) {}

  /** Null until a question was asked, so a desk that asks none reads as it did without this. */
  async resolveFile(): Promise<string | null> { return await this.names.load() && this.names.uses(this.runtime).length ? `chat-names:${this.runtime}` : null }

  async sync(range: { readonly from: number; readonly to: number }, file: string): Promise<{ readonly rows: readonly UsageRow[] } | null> {
    if (!await this.names.load()) return null
    const rows = new Map<string, UsageRow>()
    for (const use of this.names.uses(this.runtime)) {
      if (use.at < range.from || use.at >= range.to) continue
      const day = startOfDay(use.at), key = JSON.stringify([day, use.model, use.project]), row = rows.get(key)
      rows.set(key, { file, day, runtime: this.runtime, model: use.model, project: use.project,
        input: (row?.input ?? 0) + use.input, output: (row?.output ?? 0) + use.output, cacheRead: (row?.cacheRead ?? 0) + use.cached,
        cacheWrite: 0, reasoning: 0, requests: (row?.requests ?? 0) + 1, turns: 0, vendorCost: null })
    }
    return { rows: [...rows.values()] }
  }
}
