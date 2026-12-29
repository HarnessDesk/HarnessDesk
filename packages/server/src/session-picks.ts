import { HOST_APPROVALS_OPTION_ID, type RuntimeId, type SessionId } from '@harnessdesk/protocol'

import { HomeFileReadError, readSavedFile, savedRecord, writeHomeFile } from './home-file.js'

/**
 * The model, effort and permission mode a conversation was last on, and the
 * host's own Approvals choice it was last set to.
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

/**
 * `entry` with the conversation's Approvals choice (`hostApprovalsOption`) set
 * to `value`, or taken out when the conversation no longer has the control.
 *
 * Approvals is written when the person changes it, not only when a turn
 * starts: a choice made after the last turn is still the conversation's after
 * a restart. It carries no category, and a reopen never reads it as a model.
 * An entry written before categories were kept stays without them, so its
 * other picks are still classified the way such an entry's are.
 */
export const withApprovalsPick = (entry: SessionPicksEntry | null, value: string | null): SessionPicksEntry => {
  const { [HOST_APPROVALS_OPTION_ID]: _was, ...picks } = entry?.picks ?? {}
  const { [HOST_APPROVALS_OPTION_ID]: _label, ...labels } = entry?.labels ?? {}
  const categories = entry ? entry.categories : {}
  return { picks: value === null ? picks : { ...picks, [HOST_APPROVALS_OPTION_ID]: value }, labels, ...(categories ? { categories } : {}), ...(entry?.away ? { away: true } : {}) }
}

/** What a kept pick is of. `mode` is the agent's own permission mode, kept so that a restart cannot bring a conversation back wider than it was left (D118). */
export type PickCategory = 'model' | 'thought_level' | 'mode'

export interface SessionPicksEntry {
  /** Option id to the value the last turn ran on. */
  readonly picks: Readonly<Record<string, string>>
  /** The words the person saw for each value, for saying one is gone. */
  readonly labels: Readonly<Record<string, string>>
  /** Semantic identity survives an agent renaming or removing the control. */
  readonly categories?: Readonly<Record<string, PickCategory>>
  /** Its model was last changed away from the desk: an open that sets it again watches what the agent loosens with it (`CarefulChanges`). */
  readonly away?: true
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
  /** Let go of while the file could not be read, so reading it later does not bring them back. */
  readonly #gone = new Set<string>()

  constructor(path: string) {
    this.#path = path
  }

  /** While the file cannot be read there are no remembered picks, never a failed open; the next use asks it again. */
  async load(): Promise<void> {
    await this.#read().catch(error => { if (!(error instanceof HomeFileReadError)) throw error })
  }

  async #read(): Promise<void> {
    if (this.#loaded) return
    this.#loading ??= (async () => {
      const entries = await readSavedFile(this.#path, text => {
        const raw = savedRecord(this.#path, text, FORMAT) as Partial<Stored>
        if (raw.version !== FORMAT || !Array.isArray(raw.entries)) throw new TypeError('Not a list of picks')
        return raw.entries
      })
      for (const entry of entries ?? []) {
        if (typeof entry?.runtime !== 'string' || typeof entry.sessionId !== 'string') continue
        if (!isStrings(entry.picks) || !isStrings(entry.labels)) continue
        const key = keyOf(entry.runtime, entry.sessionId)
        // Chosen or let go of since, while the file could not be read: the later one stands.
        if (this.#entries.has(key) || this.#gone.has(key)) continue
        this.#entries.set(key, { picks: entry.picks, labels: entry.labels,
          ...(isStrings(entry.categories) ? { categories: Object.fromEntries(Object.entries(entry.categories).filter((pair): pair is [string, PickCategory] => pair[1] === 'model' || pair[1] === 'thought_level' || pair[1] === 'mode')) } : {}),
          ...(entry.away === true ? { away: true } : {}) })
      }
      this.#gone.clear()
      this.#loaded = true
    })().finally(() => { this.#loading = null })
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
    this.#gone.delete(key)
    await this.#write()
  }

  /** Resolves once every write started so far has finished, failed or not. */
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending])
  }

  /**
   * Writes memory out once more when the last write failed, so the file is
   * not left behind it: a failed Ask me must not let an older Allow come back
   * after a restart. The next write rewrites the whole file anyway; a
   * shutdown calls this so an exit with nothing after the failure still
   * tries. Rejects when that write fails too.
   */
  async flush(): Promise<void> {
    await this.settled()
    if (this.#dirty) await this.#write()
  }

  async forget(runtime: RuntimeId, id: SessionId): Promise<void> {
    await this.load()
    const key = keyOf(String(runtime), String(id))
    if (!this.#loaded) this.#gone.add(key)
    if (!this.#entries.delete(key) && this.#loaded) return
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
    const current = this.#writes.then(async () => {
      try {
        // What the file holds is read before it is replaced, or the save fails with the file as it was.
        await this.#read()
        const document: Stored = {
          version: FORMAT,
          entries: [...this.#entries].map(([key, entry]) => {
            const gap = key.indexOf(' ')
            return { runtime: key.slice(0, gap), sessionId: key.slice(gap + 1), ...entry }
          }),
        }
        await writeHomeFile(this.#path, `${JSON.stringify(document, null, 2)}\n`)
        this.#dirty = false
      } catch (error) {
        // The file is behind memory until a write lands, so an unchanged answer must try again.
        this.#dirty = true
        throw error
      }
    })
    this.#writes = current.catch(() => {})
    await current
  }
}
