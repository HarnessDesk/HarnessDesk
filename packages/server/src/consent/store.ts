import { appendFile, copyFile, readFile, rename, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { ensureDirectory, syncDirectory } from '../directory-sync.js'

import { CONSENT_MODES, type ConsentMode, type ConsentRecordEntry } from '@harnessdesk/protocol'

import { readBoundedJsonResult, writeAtomicJson } from '../lead/bounded-json.js'

/**
 * The person's table of modes for plugin actions, one per project, and the
 * record of every answer given under it.
 *
 * The table holds only what the person chose: a row they never touched is
 * absent, and the plugin's declared default applies. A Lead's proposal is
 * kept beside it, never in it: only `set` writes a mode.
 *
 * An Act is kept with what it was given to — the plugin's source and the
 * action as it was declared then (`ConsentBinding`) — and reads as Ask once
 * either differs: a plugin installed from somewhere else, or one that changed
 * what the step says, has not been given that yes.
 */

/** Rename was visible but its durability could not be confirmed. */
export class StandingWriteUncertain extends Error {}

const POLICY_MAX_BYTES = 1 << 20
const RECORD_ROTATE_BYTES = 4 << 20

/** What a lasting yes was given to: where the plugin came from, and the action as it declared it. */
export interface ConsentBinding {
  readonly source: string
  readonly digest: string
}

/** One row the person chose: a mode, or an Act with what it was given to. */
export type ConsentCell = ConsentMode | ({ readonly mode: 'act'; readonly at?: number } & ConsentBinding)
type Rows<Cell = ConsentMode> = Record<string, Record<string, Cell>>
interface PolicyFile {
  readonly version: 1
  readonly projects: Record<string, Rows<ConsentCell>>
  readonly proposals: Record<string, Rows>
  /**
   * Written once a table that could not be read has been set aside: every row
   * the person has not chosen since is asked about, whatever the plugin's
   * default. Only the person's own choice for a row lifts it, row by row.
   */
  readonly askUnchosen?: true
}

const isMode = (value: unknown): value is ConsentMode => typeof value === 'string' && (CONSENT_MODES as readonly string[]).includes(value)
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCell = (value: unknown): value is ConsentCell => isMode(value) || (isObject(value) && value.mode === 'act' &&
  typeof value.source === 'string' && typeof value.digest === 'string' &&
  (Object.keys(value).length === 3 || (Object.keys(value).length === 4 && typeof value.at === 'number' &&
    Number.isSafeInteger(value.at) && value.at >= 0 && value.at <= 8.64e15)))

/** A table as written, or null when any part of it is not: one bad row makes the whole table unreadable, never absent. */
const readRows = <Cell>(value: unknown, isCellOf: (cell: unknown) => cell is Cell): Record<string, Rows<Cell>> | null => {
  if (!isObject(value)) return null
  const out: Record<string, Rows<Cell>> = {}
  for (const [project, plugins] of Object.entries(value)) {
    if (!isObject(plugins)) return null
    const rows: Rows<Cell> = {}
    for (const [plugin, actions] of Object.entries(plugins)) {
      if (!isObject(actions)) return null
      const modes: Record<string, Cell> = {}
      for (const [action, mode] of Object.entries(actions)) {
        if (!isCellOf(mode)) return null
        modes[action] = mode
      }
      rows[plugin] = modes
    }
    out[project] = rows
  }
  return out
}

/** The whole file, or null when it is not one this host wrote. */
const readPolicy = (value: unknown): PolicyFile | null => {
  if (!isObject(value) || value.version !== 1) return null
  if (value.askUnchosen !== undefined && value.askUnchosen !== true) return null
  const projects = readRows(value.projects, isCell), proposals = readRows(value.proposals, isMode)
  if (!projects || !proposals) return null
  return { version: 1, projects, proposals, ...(value.askUnchosen ? { askUnchosen: true } : {}) }
}

const empty = (): PolicyFile => ({ version: 1, projects: {}, proposals: {} })

/**
 * A chosen row as the mode in force: an Act only while it is tied to the plugin as it is now (`binding`), Ask
 * otherwise — an Act kept with nothing to tie it to included.
 */
export const cellMode = (cell: ConsentCell, binding: ConsentBinding | null): ConsentMode => {
  if (typeof cell === 'string') return cell === 'act' ? 'ask' : cell
  return binding !== null && cell.source === binding.source && cell.digest === binding.digest ? 'act' : 'ask'
}

/** The table could not be read and the change is not the person's own choice of a row, so nothing is written. */
export class UnreadablePolicyError extends Error {
  constructor() {
    super('The table of plugin steps could not be read. Choose a row in Settings › Lead to start a new one.')
  }
}

const setIn = <Cell>(table: Record<string, Rows<Cell>>, project: string, plugin: string, action: string, mode: Cell | null): Record<string, Rows<Cell>> => {
  const rows: Rows<Cell> = { ...(table[project] ?? {}) }
  const modes: Record<string, Cell> = { ...(rows[plugin] ?? {}) }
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
  readonly #write: typeof writeAtomicJson

  constructor(directory: string, options: { readonly write?: typeof writeAtomicJson } = {}) {
    this.#file = join(directory, 'policy.json')
    this.#write = options.write ?? writeAtomicJson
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
      const value = readPolicy(read.value)
      if (!value) {
        this.#damaged = true
        return
      }
      this.#data = value
    })()
    return this.#loading
  }

  /**
   * The person's mode for one row; `ask` for a row they have not chosen since
   * a table could not be read; undefined where they chose none, so the
   * plugin's default holds.
   */
  async modeFor(project: string, plugin: string, action: string, binding: ConsentBinding | null): Promise<ConsentMode | undefined> {
    await this.#load()
    if (this.#damaged) return 'ask'
    const cell = this.#data.projects[project]?.[plugin]?.[action]
    return cell !== undefined ? cellMode(cell, binding) : this.#data.askUnchosen ? 'ask' : undefined
  }

  /**
   * Every mode the person chose for a project, every proposal waiting there,
   * and whether a row they have not chosen is asked about rather than left to
   * its plugin's default (a table that could not be read).
   */
  async project(project: string): Promise<{ readonly chosen: Rows<ConsentCell>; readonly proposals: Rows; readonly askUnchosen: boolean }> {
    await this.#load()
    if (this.#damaged) return { chosen: {}, proposals: {}, askUnchosen: true }
    return { chosen: this.#data.projects[project] ?? {}, proposals: this.#data.proposals[project] ?? {}, askUnchosen: this.#data.askUnchosen === true }
  }

  /** What the person chose for one plugin's rows in every project, by the project's folder; and `askUnchosen`, as in `project`. */
  async plugin(plugin: string): Promise<{ readonly chosen: ReadonlyMap<string, Readonly<Record<string, ConsentCell>>>; readonly askUnchosen: boolean }> {
    // A choice still being written counts: it will hold by the time the package is in place.
    await this.#writes
    await this.#load()
    if (this.#damaged) return { chosen: new Map(), askUnchosen: true }
    return {
      chosen: new Map(Object.entries(this.#data.projects).flatMap(([project, rows]) => Object.hasOwn(rows, plugin) ? [[project, rows[plugin]!] as const] : [])),
      askUnchosen: this.#data.askUnchosen === true,
    }
  }

  /**
   * The person's choice for one row; null clears it, back to the plugin's
   * default (or to Ask, after a table that could not be read). Settles any
   * proposal for that row.
   */
  async set(project: string, plugin: string, action: string, mode: ConsentMode | null, binding?: ConsentBinding, recheck?: () => Promise<void>): Promise<void> {
    // An Act is kept only with what it was given to; one with nothing to tie it to would read as Ask anyway.
    if (mode === 'act' && !binding) throw new Error('A lasting yes is kept only with the plugin it was given to.')
    const cell: ConsentCell | null = mode === 'act' && binding ? { mode: 'act', source: binding.source, digest: binding.digest, at: Date.now() } : mode
    await this.#change((data) => ({
      ...data,
      projects: setIn(data.projects, project, plugin, action, cell),
      proposals: setIn(data.proposals, project, plugin, action, null),
    }), 'person', recheck)
  }

  /** A mode someone proposes for a row, waiting for the person. Refused while the table cannot be read. */
  async propose(project: string, plugin: string, action: string, mode: ConsentMode): Promise<void> {
    await this.#change((data) => ({ ...data, proposals: setIn(data.proposals, project, plugin, action, mode) }), 'proposal')
  }

  /** The person said no to a proposal; the row keeps its mode. Nothing to do while the table cannot be read. */
  async decline(project: string, plugin: string, action: string): Promise<void> {
    await this.#change((data) => ({ ...data, proposals: setIn(data.proposals, project, plugin, action, null) }), 'decline')
  }

  async #change(next: (data: PolicyFile) => PolicyFile, by: 'person' | 'proposal' | 'decline', recheck?: () => Promise<void>): Promise<void> {
    const run = this.#writes.then(async () => {
      await this.#load()
      let base = this.#data
      if (this.#damaged) {
        // Only the person's own choice of a row starts a new table: a proposal never puts aside the rows they chose,
        // and there is no proposal to decline in a table that cannot be read.
        if (by === 'decline') return
        if (by === 'proposal') throw new UnreadablePolicyError()
        // The unreadable file is copied aside first and replaced only once the new one is written, which goes on
        // asking about every row the person has not chosen since. A write that fails leaves the damaged file where
        // it was, so the next start finds it damaged still: a plugin's looser default never comes back by a crash.
        await copyFile(this.#file, `${this.#file}.damaged-${Date.now()}`)
        base = { ...empty(), askUnchosen: true }
      }
      const value = next(base)
      try {
        await this.#write(this.#file, value, recheck ?? (async () => {}))
      } catch (error) {
        if (!recheck) throw error
        // A standing choice may already be installed when the rename's
        // directory sync fails. Inspect the exact image under the write queue.
        const read = await readBoundedJsonResult(this.#file, POLICY_MAX_BYTES)
        if (read.kind === 'io') {
          this.#damaged = true
          throw new StandingWriteUncertain('Could not read back the standing choice.')
        }
        if (read.kind !== 'value' || !isDeepStrictEqual(readPolicy(read.value), value)) throw error
        this.#data = value
        this.#damaged = false
        try { await syncDirectory(dirname(this.#file)) } catch {
          throw new StandingWriteUncertain('The standing choice is visible but its durability could not be confirmed.')
        }
      }
      this.#damaged = false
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
      const directory = dirname(this.#file)
      await ensureDirectory(directory)
      const size = await stat(this.#file).then((info) => info.size, () => 0)
      if (size > RECORD_ROTATE_BYTES) await rename(this.#file, `${this.#file}.1`).catch(() => {})
      await appendFile(this.#file, `${JSON.stringify(entry)}\n`, { mode: 0o600, flush: true })
      await syncDirectory(directory)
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

  /** Every entry the record still holds, the one rotated aside included, oldest first: the run record's read. */
  async all(): Promise<readonly ConsentRecordEntry[]> {
    await this.#writes
    const out: ConsentRecordEntry[] = []
    for (const file of [`${this.#file}.1`, this.#file]) {
      const text = await readFile(file, 'utf8').catch(() => '')
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        try {
          out.push(JSON.parse(line) as ConsentRecordEntry)
        } catch {
          // As in `recent`.
        }
      }
    }
    return out
  }
}
