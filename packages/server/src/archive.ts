import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import type { RuntimeId, SessionId } from '@harnessdesk/protocol'
import { HomeFileReadError, readHomeFile } from './home-file.js'

/**
 * The archive for agents that keep none.
 *
 * Codex has a real archive: `thread/archive` moves a thread out of its own
 * list, and Codex Desktop agrees the next time it looks. ACP has no such
 * method at all — its whole session surface is `new`, `load`, `resume`,
 * `fork`, `list`, `prompt`, `cancel` — so Claude Code, Cursor and every other
 * agent behind the bridge had nowhere to put an archived conversation, and
 * archiving one failed with "keeps no session archive".
 *
 * That is a gap in the agent, not a reason for the app to be missing a verb.
 * Taking a finished conversation out of the list is the most ordinary thing a
 * person does with a list of conversations, and it loses nothing: the
 * transcript stays where the agent wrote it, and the mark is one line in one
 * file here. So the host keeps it, for exactly the runtimes that cannot.
 *
 * The same exception the transcript store earned, for the same reason and
 * with the same limit: HarnessDesk holds what the agent does not, and never
 * shadows what it does. A runtime whose `archiveHistory` capability is true
 * is never written down here — its own archive is the authority, and two
 * archives disagreeing is worse than one that is only ours.
 *
 * `<state>/archive.json`:
 *
 * ```json
 * { "version": 1, "entries": [{ "runtime": "claude-code", "sessionId": "x", "archivedAt": 0 }] }
 * ```
 */

interface Entry {
  readonly runtime: string
  readonly sessionId: string
  /** When the user archived it, for the archive screen's "Archived <when>". */
  readonly archivedAt: number
}

interface Stored {
  readonly version: 1
  readonly entries: readonly Entry[]
}

const FORMAT = 1

const keyOf = (runtime: string, id: string): string => `${runtime} ${id}`

export class SessionArchive {
  #entries = new Map<string, Entry>()
  #loaded = false
  #writes: Promise<void> = Promise.resolve()

  constructor(private readonly file: string) {}

  /** Listings can proceed without marks. Only a successful load can confirm them. */
  async load(): Promise<boolean> {
    if (this.#loaded) return true
    await this.#enqueue(async () => {
      if (this.#loaded) return
      try {
        this.#entries = await this.#readEntries()
        this.#loaded = true
      } catch (error) {
        if (!(error instanceof HomeFileReadError)) throw error
      }
    })
    return this.#loaded
  }

  async #readEntries(): Promise<Map<string, Entry>> {
    const entries = new Map<string, Entry>()
    const raw = await readHomeFile(this.file)
    if (raw === undefined) return entries
    try {
      const parsed = JSON.parse(raw) as Partial<Stored> | null
      if (parsed?.version !== FORMAT || !Array.isArray(parsed.entries)) throw new TypeError('Invalid archive')
      for (const entry of parsed.entries) {
        if (typeof entry?.runtime !== 'string' || typeof entry?.sessionId !== 'string') continue
        entries.set(keyOf(entry.runtime, entry.sessionId), {
          runtime: entry.runtime,
          sessionId: entry.sessionId,
          archivedAt: typeof entry.archivedAt === 'number' ? entry.archivedAt : 0,
        })
      }
      return entries
    } catch (error) {
      throw new HomeFileReadError(this.file, error)
    }
  }

  /** Check before restoring a worktree for a conversation being unarchived. */
  async requireReadable(): Promise<void> {
    await this.#readEntries()
  }

  has(runtime: RuntimeId, id: SessionId): boolean {
    return this.#entries.has(keyOf(String(runtime), String(id)))
  }

  /** When a session was archived, or null if it is not. */
  archivedAt(runtime: RuntimeId, id: SessionId): number | null {
    return this.#entries.get(keyOf(String(runtime), String(id)))?.archivedAt ?? null
  }

  /** How many of one runtime's sessions are archived here. */
  count(runtime: RuntimeId): number {
    let total = 0
    for (const entry of this.#entries.values()) if (entry.runtime === String(runtime)) total += 1
    return total
  }

  set(runtime: RuntimeId, id: SessionId, archived: boolean): Promise<void> {
    return this.#enqueue(async () => {
      const entries = await this.#readEntries()
      const key = keyOf(String(runtime), String(id))
      if (archived !== entries.has(key)) {
        if (archived) entries.set(key, { runtime: String(runtime), sessionId: String(id), archivedAt: Date.now() })
        else entries.delete(key)
        await this.#persist(entries)
      }
      this.#entries = entries
      this.#loaded = true
    })
  }

  /** Drops the mark without unarchiving anything — what a delete leaves behind. */
  forget(runtime: RuntimeId, id: SessionId): Promise<void> {
    return this.set(runtime, id, false)
  }

  #enqueue(run: () => Promise<void>): Promise<void> {
    const current = this.#writes.then(run)
    this.#writes = current.catch(() => {})
    return current
  }

  async #persist(entries: ReadonlyMap<string, Entry>): Promise<void> {
    const snapshot = JSON.stringify(
      { version: FORMAT, entries: [...entries.values()] } satisfies Stored,
      null,
      2,
    )
    await mkdir(dirname(this.file), { recursive: true })
    // Write-then-rename, so a crash mid-write leaves the saved marks intact.
    const temp = `${this.file}.${process.pid}.tmp`
    await writeFile(temp, `${snapshot}\n`)
    await rename(temp, this.file)
  }
}
