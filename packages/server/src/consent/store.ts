import { appendFile, mkdir, readFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { CONSENT_MODES, type ConsentMode, type ConsentRecordEntry } from '@harnessdesk/protocol'

import { readBoundedJsonResult, writeAtomicJson } from '../lead/bounded-json.js'

/**
 * The person's table of modes for plugin actions, one per project, and the
 * record of every answer given under it.
 *
 * The table holds only what the person chose: a row they never touched is
 * absent, and the plugin's declared default applies. A Lead's proposal is
 * kept beside it, never in it: only `set` writes a mode.
 */

const POLICY_MAX_BYTES = 1 << 20
const RECORD_ROTATE_BYTES = 4 << 20

type Rows = Record<string, Record<string, ConsentMode>>
interface PolicyFile {
  readonly version: 1
  readonly projects: Record<string, Rows>
  readonly proposals: Record<string, Rows>
}

const isMode = (value: unknown): value is ConsentMode => typeof value === 'string' && (CONSENT_MODES as readonly string[]).includes(value)

const readRows = (value: unknown): Record<string, Rows> => {
  const out: Record<string, Rows> = {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return out
  for (const [project, plugins] of Object.entries(value as Record<string, unknown>)) {
    if (typeof plugins !== 'object' || plugins === null || Array.isArray(plugins)) continue
    const rows: Rows = {}
    for (const [plugin, actions] of Object.entries(plugins as Record<string, unknown>)) {
      if (typeof actions !== 'object' || actions === null || Array.isArray(actions)) continue
      const modes: Record<string, ConsentMode> = {}
      for (const [action, mode] of Object.entries(actions as Record<string, unknown>)) if (isMode(mode)) modes[action] = mode
      if (Object.keys(modes).length) rows[plugin] = modes
    }
    if (Object.keys(rows).length) out[project] = rows
  }
  return out
}

const empty = (): PolicyFile => ({ version: 1, projects: {}, proposals: {} })

const setIn = (table: Record<string, Rows>, project: string, plugin: string, action: string, mode: ConsentMode | null): Record<string, Rows> => {
  const rows: Rows = { ...(table[project] ?? {}) }
  const modes: Record<string, ConsentMode> = { ...(rows[plugin] ?? {}) }
  if (mode === null) delete modes[action]
  else modes[action] = mode
  if (Object.keys(modes).length) rows[plugin] = modes
  else delete rows[plugin]
  const next = { ...table }
  if (Object.keys(rows).length) next[project] = rows
  else delete next[project]
  return next
}

export class ConsentPolicyStore {
  readonly #file: string
  #data: PolicyFile = empty()
  #loading: Promise<void> | null = null
  /**
   * The file was there but could not be read. Until the person sets a row
   * again every action is asked about, whatever its default: a choice that
   * cannot be read is never replaced by a looser one.
   */
  #damaged = false
  #writes: Promise<void> = Promise.resolve()

  constructor(directory: string) {
    this.#file = join(directory, 'policy.json')
  }

  get file(): string {
    return this.#file
  }

  async #load(): Promise<void> {
    this.#loading ??= (async () => {
      const read = await readBoundedJsonResult(this.#file, POLICY_MAX_BYTES)
      if (read.kind === 'missing') return
      if (read.kind !== 'value') {
        this.#damaged = true
        return
      }
      const value = read.value as Partial<PolicyFile> | null
      if (typeof value !== 'object' || value === null || value.version !== 1) {
        this.#damaged = true
        return
      }
      this.#data = { version: 1, projects: readRows(value.projects), proposals: readRows(value.proposals) }
    })()
    return this.#loading
  }

  /** The person's mode for one row, `ask` for every row while the file cannot be read, or undefined where they chose none. */
  async modeFor(project: string, plugin: string, action: string): Promise<ConsentMode | undefined> {
    await this.#load()
    if (this.#damaged) return 'ask'
    return this.#data.projects[project]?.[plugin]?.[action]
  }

  /** Every mode the person chose for a project, and every proposal waiting there. */
  async project(project: string): Promise<{ readonly chosen: Rows; readonly proposals: Rows; readonly damaged: boolean }> {
    await this.#load()
    return { chosen: this.#data.projects[project] ?? {}, proposals: this.#data.proposals[project] ?? {}, damaged: this.#damaged }
  }

  /** The person's choice for one row; null goes back to the plugin's default. Settles any proposal for that row. */
  async set(project: string, plugin: string, action: string, mode: ConsentMode | null): Promise<void> {
    await this.#change((data) => ({
      version: 1,
      projects: setIn(data.projects, project, plugin, action, mode),
      proposals: setIn(data.proposals, project, plugin, action, null),
    }))
  }

  /** A mode someone proposes for a row, waiting for the person. */
  async propose(project: string, plugin: string, action: string, mode: ConsentMode): Promise<void> {
    await this.#change((data) => ({ ...data, proposals: setIn(data.proposals, project, plugin, action, mode) }))
  }

  /** The person said no to a proposal; the row keeps its mode. */
  async decline(project: string, plugin: string, action: string): Promise<void> {
    await this.#change((data) => ({ ...data, proposals: setIn(data.proposals, project, plugin, action, null) }))
  }

  async #change(next: (data: PolicyFile) => PolicyFile): Promise<void> {
    const run = this.#writes.then(async () => {
      await this.#load()
      if (this.#damaged) {
        // The unreadable file is kept beside the new one, never overwritten.
        await rename(this.#file, `${this.#file}.damaged-${Date.now()}`).catch(() => {})
        this.#damaged = false
        this.#data = empty()
      }
      const value = next(this.#data)
      await writeAtomicJson(this.#file, value, async () => {})
      this.#data = value
    })
    this.#writes = run.catch(() => {})
    return run
  }
}

/** Every answer, one JSON line each, newest last. Rotated once at a few megabytes, so it never grows without bound. */
export class ConsentRecordLog {
  readonly #file: string
  #writes: Promise<void> = Promise.resolve()

  constructor(directory: string) {
    this.#file = join(directory, 'record.jsonl')
  }

  get file(): string {
    return this.#file
  }

  append(entry: ConsentRecordEntry): Promise<void> {
    const run = this.#writes.then(async () => {
      await mkdir(join(this.#file, '..'), { recursive: true, mode: 0o700 })
      const size = await stat(this.#file).then((info) => info.size, () => 0)
      if (size > RECORD_ROTATE_BYTES) await rename(this.#file, `${this.#file}.1`).catch(() => {})
      await appendFile(this.#file, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
    })
    this.#writes = run.catch(() => {})
    return run
  }

  /** The newest entries, newest last. */
  async recent(limit = 200): Promise<readonly ConsentRecordEntry[]> {
    await this.#writes
    const text = await readFile(this.#file, 'utf8').catch(() => '')
    const out: ConsentRecordEntry[] = []
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        out.push(JSON.parse(line) as ConsentRecordEntry)
      } catch {
        // A torn last line from a crash is skipped, not fatal.
      }
    }
    return out.slice(-limit)
  }
}
