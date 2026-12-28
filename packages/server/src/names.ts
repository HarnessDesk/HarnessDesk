import type { RuntimeId, SessionId } from '@harnessdesk/protocol'

import { HomeFileReadError, readSavedFile, refuseNewerFile, writeHomeFile } from './home-file.js'

/**
 * The names for agents that keep none.
 *
 * Codex can name a thread: `thread/setTitle` writes it, and Codex Desktop
 * agrees the next time it looks. ACP has no such method — its whole session
 * surface is `new`, `load`, `resume`, `fork`, `list`, `prompt`, `cancel` — so
 * Claude Code, Cursor and every other agent behind the bridge had nowhere to
 * put a name, and renaming one failed with "does not support naming a
 * session". The rename was offered, went through the store, and threw at the
 * bottom; three conversations on the same agent stayed three rows all called
 * after the agent, which is exactly when a name matters most.
 *
 * That is a gap in the agent, not a reason for the app to be missing a verb.
 * Naming a conversation is the most ordinary thing a person does with a list
 * of them, and it costs nothing: the transcript stays where the agent wrote
 * it, and the name is one line in one file here.
 *
 * The same exception the transcript store and the archive earned, for the same
 * reason and with the same limit: HarnessDesk holds what the agent does not,
 * and never shadows what it does. A runtime whose `nameHistory` capability is
 * true is never written down here — its own title is the authority, and two
 * names disagreeing is worse than one that is only ours.
 *
 * `<state>/names.json`:
 *
 * ```json
 * { "version": 1, "entries": [{ "runtime": "cursor", "sessionId": "x", "name": "reviewer" }] }
 * ```
 */

interface Entry {
  readonly runtime: string
  readonly sessionId: string
  readonly name: string
}

interface Stored {
  readonly version: 1
  readonly entries: readonly Entry[]
}

const FORMAT = 1

/** The most names one restore reads, and the longest name it accepts: a backup is untrusted input. */
const NAMES_LIMIT = 100_000
const NAME_LENGTH_LIMIT = 1_000

const keyOf = (runtime: string, id: string): string => `${runtime} ${id}`

export class SessionNames {
  readonly #path: string
  #entries = new Map<string, string>()
  #loaded = false
  #loading: Promise<void> | null = null
  #writes: Promise<void> = Promise.resolve()

  constructor(path: string) {
    this.#path = path
  }

  /**
   * For a listing, which goes on without names while their file cannot be read: the agents' own titles stand, and the
   * next listing asks the file again.
   */
  async load(): Promise<void> {
    await this.requireReadable().catch(error => { if (!(error instanceof HomeFileReadError)) throw error })
  }

  /** For a change, or anything that says what the names are. Throws while the file is there and cannot be read. */
  async requireReadable(): Promise<void> {
    if (this.#loaded) return
    this.#loading ??= (async () => {
      const entries = await readSavedFile(this.#path, 'Conversation names', text => {
        const raw = JSON.parse(text) as Partial<Stored> | null
        refuseNewerFile(this.#path, raw?.version, FORMAT)
        if (raw?.version !== FORMAT || !Array.isArray(raw.entries)) throw new TypeError('Not a list of names')
        return raw.entries
      })
      for (const entry of entries ?? []) {
        if (typeof entry?.runtime !== 'string' || typeof entry.sessionId !== 'string') continue
        if (typeof entry.name !== 'string' || entry.name === '') continue
        this.#entries.set(keyOf(entry.runtime, entry.sessionId), entry.name)
      }
      this.#loaded = true
    })().finally(() => { this.#loading = null })
    return this.#loading
  }

  /** The name the user gave this conversation, or null when they gave none. */
  nameOf(runtime: RuntimeId, id: SessionId): string | null {
    return this.#entries.get(keyOf(String(runtime), String(id))) ?? null
  }

  /** Names a conversation, or — with an empty name — hands it back its own. */
  async set(runtime: RuntimeId, id: SessionId, name: string): Promise<void> {
    await this.requireReadable()
    const key = keyOf(String(runtime), String(id))
    const trimmed = name.trim()
    if (trimmed === '') this.#entries.delete(key)
    else this.#entries.set(key, trimmed)
    await this.#write()
  }

  /** Drops a name, for a conversation being deleted for good. */
  async forget(runtime: RuntimeId, id: SessionId): Promise<void> {
    await this.requireReadable()
    if (!this.#entries.delete(keyOf(String(runtime), String(id)))) return
    await this.#write()
  }

  /** Every name set here, for a backup. */
  async entries(): Promise<Entry[]> {
    await this.requireReadable()
    return [...this.#entries].map(([key, name]) => {
      const gap = key.indexOf(' ')
      return { runtime: key.slice(0, gap), sessionId: key.slice(gap + 1), name }
    })
  }

  /**
   * Adds the names a backup carried, never over a name already set here: a
   * restore adds what is missing and never rolls a rename back. Returns the
   * entries it wrote, so the caller can show them; anything malformed or
   * already named is counted as skipped.
   */
  /** `accepts` refuses a runtime before anything is stored: one that keeps its own names is never shadowed by ours. */
  async restore(raw: unknown, accepts: (runtime: string) => boolean = () => true): Promise<{ restored: Entry[]; skipped: number }> {
    await this.requireReadable()
    const restored: Entry[] = []
    let skipped = 0
    for (const entry of Array.isArray(raw) ? raw.slice(0, NAMES_LIMIT) : []) {
      const { runtime, sessionId, name } = (entry ?? {}) as Partial<Record<keyof Entry, unknown>>
      const trimmed = typeof name === 'string' ? name.trim() : ''
      if (typeof runtime !== 'string' || runtime === '' || runtime.includes(' ') ||
        typeof sessionId !== 'string' || sessionId === '' ||
        trimmed === '' || trimmed.length > NAME_LENGTH_LIMIT || !accepts(runtime)) {
        skipped += 1
        continue
      }
      const key = keyOf(runtime, sessionId)
      if (this.#entries.has(key)) {
        skipped += 1
        continue
      }
      this.#entries.set(key, trimmed)
      restored.push({ runtime, sessionId, name: trimmed })
    }
    if (Array.isArray(raw) && raw.length > NAMES_LIMIT) skipped += raw.length - NAMES_LIMIT
    if (restored.length > 0) await this.#write()
    return { restored, skipped }
  }

  async #write(): Promise<void> {
    const document: Stored = {
      version: FORMAT,
      entries: [...this.#entries].map(([key, name]) => {
        const gap = key.indexOf(' ')
        return { runtime: key.slice(0, gap), sessionId: key.slice(gap + 1), name }
      }),
    }
    const current = this.#writes.then(() => writeHomeFile(this.#path, `${JSON.stringify(document, null, 2)}\n`))
    this.#writes = current.catch(() => {})
    await current
  }
}
