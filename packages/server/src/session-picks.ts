import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import type { RuntimeId, SessionId } from '@harnessdesk/protocol'

/**
 * The model and effort a conversation last ran a turn on.
 *
 * An agent that reopens a conversation after the app restarts answers with its
 * own current default, not with what the conversation was on: a chat that ran
 * on one model came back on another, and the next reply ran there. The picks
 * a quiet release holds (`restedOptions`) live in memory and go with the
 * process, so a restart lost exactly the case they were made for.
 *
 * HarnessDesk keeps what the agent does not and never shadows what it does:
 * this is one small file of the last picks a turn started on, read back when
 * the conversation is reopened. It is a preference, not an order — a model the
 * agent no longer offers is reported to the person, never forced.
 *
 * `<state>/session-picks.json`:
 *
 * ```json
 * { "version": 1, "entries": [{ "runtime": "claude", "sessionId": "x",
 *   "picks": { "model": "sonnet" }, "labels": { "model": "Sonnet 5.5" } }] }
 * ```
 */

export interface SessionPicksEntry {
  /** Option id to the value the last turn ran on. */
  readonly picks: Readonly<Record<string, string>>
  /** The words the person saw for each value, for saying one is gone. */
  readonly labels: Readonly<Record<string, string>>
  /** Semantic identity survives an agent renaming or removing the control. */
  readonly categories?: Readonly<Record<string, 'model' | 'thought_level'>>
}

interface Entry extends SessionPicksEntry {
  readonly runtime: string
  readonly sessionId: string
}

interface Stored {
  readonly version: 1
  readonly entries: readonly Entry[]
}

const FORMAT = 1
const keyOf = (runtime: string, id: string): string => `${runtime} ${id}`
const isStrings = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' && value !== null && Object.values(value).every(item => typeof item === 'string')

export class SessionPicks {
  readonly #path: string
  #entries = new Map<string, SessionPicksEntry>()
  #loaded = false
  #loading: Promise<void> | null = null
  #writes: Promise<void> = Promise.resolve()
  /** Writes started and not finished, for a shutdown to wait on. */
  readonly #pending = new Set<Promise<unknown>>()
  /** The last write failed, so memory is ahead of the file. */
  #dirty = false

  constructor(path: string) {
    this.#path = path
  }

  /** A file nobody can read means no remembered picks, never a failed open. */
  async load(): Promise<void> {
    if (this.#loaded) return
    if (this.#loading) return this.#loading
    this.#loading = (async () => {
      try {
        const raw = JSON.parse(await readFile(this.#path, 'utf8')) as Partial<Stored>
        if (raw.version !== FORMAT || !Array.isArray(raw.entries)) return
        for (const entry of raw.entries) {
          if (typeof entry?.runtime !== 'string' || typeof entry.sessionId !== 'string') continue
          if (!isStrings(entry.picks) || !isStrings(entry.labels)) continue
          this.#entries.set(keyOf(entry.runtime, entry.sessionId), { picks: entry.picks, labels: entry.labels,
            ...(isStrings(entry.categories) ? { categories: Object.fromEntries(Object.entries(entry.categories).filter((pair): pair is [string, 'model' | 'thought_level'] => pair[1] === 'model' || pair[1] === 'thought_level')) } : {}) })
        }
      } catch {
        // No file yet, or one written by something else: nothing is remembered.
      } finally {
        this.#loaded = true
        this.#loading = null
      }
    })()
    return this.#loading
  }

  of(runtime: RuntimeId, id: SessionId): SessionPicksEntry | null {
    return this.#entries.get(keyOf(String(runtime), String(id))) ?? null
  }

  /** Remembers what a turn started on. An unchanged answer writes nothing. */
  set(runtime: RuntimeId, id: SessionId, entry: SessionPicksEntry): Promise<void> {
    // Tracked from the call, not from the write, so a shutdown that asks
    // straight after a turn starts still finds it.
    const work = this.#set(runtime, id, entry)
    const tracked = work.then(() => {}, () => {}).finally(() => this.#pending.delete(tracked))
    this.#pending.add(tracked)
    return work
  }

  async #set(runtime: RuntimeId, id: SessionId, entry: SessionPicksEntry): Promise<void> {
    await this.load()
    if (Object.keys(entry.picks).length === 0) { await this.forget(runtime, id); return }
    const key = keyOf(String(runtime), String(id))
    const before = this.#entries.get(key)
    // An unchanged answer writes nothing, unless the file is behind memory.
    if (before && !this.#dirty && JSON.stringify(before) === JSON.stringify(entry)) return
    this.#entries.set(key, entry)
    await this.#write()
  }

  /** Resolves once every write started so far has finished, failed or not. */
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending])
  }

  async forget(runtime: RuntimeId, id: SessionId): Promise<void> {
    await this.load()
    if (!this.#entries.delete(keyOf(String(runtime), String(id)))) return
    await this.#write()
  }

  /**
   * Lets go of every entry whose conversation the desk knows is gone. A file
   * that only ever grew would carry the picks of every conversation deleted
   * through a path that did not know to forget them.
   */
  async prune(gone: (runtime: RuntimeId, id: SessionId) => boolean): Promise<void> {
    await this.load()
    let dropped = false
    for (const key of [...this.#entries.keys()]) {
      const gap = key.indexOf(' ')
      if (gone(key.slice(0, gap) as RuntimeId, key.slice(gap + 1) as SessionId)) dropped = this.#entries.delete(key) || dropped
    }
    if (dropped) await this.#write()
  }

  async #write(): Promise<void> {
    const document: Stored = {
      version: FORMAT,
      entries: [...this.#entries].map(([key, entry]) => {
        const gap = key.indexOf(' ')
        return { runtime: key.slice(0, gap), sessionId: key.slice(gap + 1), ...entry }
      }),
    }
    const previous = this.#writes
    const current = (async () => {
      await previous.catch(() => {})
      const scratch = `${this.#path}.${process.pid}.${randomUUID()}.tmp`
      try {
        await mkdir(dirname(this.#path), { recursive: true })
        await writeFile(scratch, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
        await rename(scratch, this.#path)
        this.#dirty = false
      } catch (error) {
        // The file is behind memory until a write lands, so an unchanged
        // answer must try again; and a half-written scratch file is not left
        // to pile up beside the real one.
        this.#dirty = true
        await rm(scratch, { force: true }).catch(() => {})
        throw error
      }
    })()
    this.#writes = current.catch(() => {})
    await current
  }
}
