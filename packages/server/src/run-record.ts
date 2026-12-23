import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, realpath, rename, stat } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import {
  RUN_RECORD_LIMITS,
  parseRunRecordQuery,
  runRecordMatches,
  runRecordPage,
  type AgentItem,
  type ConsentRecordEntry,
  type PluginJob,
  type RunRecordChange,
  type RunRecordEntry,
  type RunRecordFile,
  type RunRecordPublication,
  type RunRecordQuery,
  type RunRecordTurn,
  type RunRecordTurnRef,
  type RunRecordView,
} from '@harnessdesk/protocol'
import { pathWithin } from '@harnessdesk/cordis-host'
import { consentProject } from './consent/policy.js'
import type { GitRecordEntry } from './git-gateway/record.js'
import { readGit } from './git-read.js'

/**
 * A project's run record (`@harnessdesk/protocol`'s `run-record.ts`): one
 * view over three records, and one small log of its own.
 *
 * Answers to plugin steps are read from the consent record and what left the
 * machine from the git record, filtered to the project; neither is copied.
 * What had no home — a job's end with the commit it ran at, a turn's changed
 * files, a turn's delivered files — is appended to `record.jsonl` in a folder
 * of its own per project, one JSON line each, rotated once so it never grows
 * without bound. Nothing here rewrites or removes a line: there is no method
 * for it, on this class or on any wire.
 */

/** Past this a project's log is moved aside to `record.jsonl.1`, replacing the one before. */
const ROTATE_BYTES = 8 * 1024 * 1024
/** How many git record rows the first step of a read asks for, walking back from the newest; each step after asks for twice as many. */
const PUBLICATION_ROWS = 2_000
/** Operations the git record keeps that sent something off the machine. */
const PUBLISHED: ReadonlySet<GitRecordEntry['outcome']> = new Set(['ok', 'observed-merged', 'unknown'])

export interface RunRecordOptions {
  /** `<state>/run-record`. */
  readonly directory: string
  /** Every answer the consent record still holds, oldest first. */
  readonly consent: () => Promise<readonly ConsentRecordEntry[]>
  /** The newest `limit` of the git record's rows for the repository a project publishes to, newest first; none when it has no pin. */
  readonly published: (project: string, limit: number) => Promise<readonly GitRecordEntry[]>
  /** The project key of a folder; the consent record's by default, so the two agree. */
  readonly projectOf?: (folder: string) => Promise<string | null>
  readonly onError?: (message: string, error: unknown) => void
}

/** What a turn's changed or delivered paths are kept relative to. */
export interface RunRecordCheckout {
  /** The folder the turn worked in, as the conversation spelled it. */
  readonly cwd: string
  /**
   * The project the conversation was admitted to, as `deliver_files` keeps its deliveries under: the record the turn
   * goes in, and the top its paths are read from when no Git checkout holds it.
   */
  readonly root?: string
}

const NO_PROJECT = 'The desk could not tell which project this folder belongs to, so it has no run record.'

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g

/** A path as an entry keeps it: `/` between folders, no control characters, bounded. */
const keptPath = (path: string): string =>
  path.split(sep).join('/').replace(CONTROL, '').slice(0, RUN_RECORD_LIMITS.pathChars)

/** Where the checkout begins, and how the conversation's folder sits inside it. */
export interface RunRecordPlacement {
  /** The checkout's top folder, as the disk spells it. */
  readonly top: string
  /** The conversation's folder relative to `top`, `''` when it is the top. */
  readonly within: string
  /** Spellings of the conversation's folder an agent might use, each mapped to `within`. */
  readonly spellings: readonly string[]
}

/**
 * Where `cwd` sits: in the Git checkout that holds it, or, given the project it was admitted to (`root`), in that
 * project's own folder when no checkout holds the project, as for a project with no Git repository.
 */
export const runRecordPlacement = async (cwd: string, root?: string): Promise<RunRecordPlacement | null> => {
  if (!isAbsolute(cwd)) return null
  const realRoot = root === undefined ? undefined : await realpath(root).catch(() => null)
  if (realRoot === null) return null
  const realCwd = await realpath(cwd).catch(() => null)
  // A folder outside the project it was admitted to is read from the project's own folder, as `deliver_files` reads it.
  const outside = realRoot !== undefined && (realCwd === null || !pathWithin(realRoot, realCwd))
  const real = outside ? realRoot! : realCwd
  if (real === null) return null
  const spellings = [...new Set([real, outside ? resolve(root!) : resolve(cwd)])]
  const top = await readGit(real, ['rev-parse', '--show-toplevel'], { timeout: 5_000 })
    .then(({ stdout }) => stdout.trim(), () => '')
  const checkoutTop = top ? await realpath(top).catch(() => real) : real
  const realTop = realRoot === undefined || pathWithin(checkoutTop, realRoot) ? checkoutTop : realRoot
  const within = relative(realTop, real)
  if (within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) return { top: real, within: '', spellings }
  return { top: realTop, within, spellings }
}

/** A path an agent reported, relative to the checkout's top, or null when it lies outside it. */
export const runRecordPlaced = (placement: RunRecordPlacement, path: string): string | null => {
  if (typeof path !== 'string' || path.length === 0 || path.includes('\0')) return null
  let fromTop: string | null = null
  if (isAbsolute(path)) {
    const inside = (root: string): string | null => {
      const rest = relative(root, resolve(path))
      return rest === '..' || rest.startsWith(`..${sep}`) || isAbsolute(rest) ? null : rest
    }
    const fromTopDirect = inside(placement.top)
    if (fromTopDirect !== null) fromTop = fromTopDirect
    else for (const spelling of placement.spellings) {
      const rest = inside(spelling)
      if (rest !== null) { fromTop = join(placement.within, rest); break }
    }
  } else {
    fromTop = join(placement.within, path)
  }
  if (fromTop === null) return null
  const normal = posix.normalize(fromTop.split(sep).join('/'))
  if (normal === '..' || normal.startsWith('../') || normal.startsWith('/')) return null
  return normal === '.' ? '' : normal
}

/** The files a turn's completed changes touched, in the order the agent reported them, each once. */
export const turnChanges = (placement: RunRecordPlacement, items: readonly AgentItem[]): Omit<RunRecordTurn, 'kind' | 'at' | 'turn'> => {
  const changed = new Map<string, { path: string; change: RunRecordChange; from?: string }>()
  let outside = 0
  for (const item of items) {
    if (item.type !== 'fileChange' || item.status !== 'completed') continue
    for (const change of item.changes) {
      const path = runRecordPlaced(placement, change.path)
      const movePath = change.kind.type === 'update' ? change.kind.movePath : undefined
      const moved = typeof movePath === 'string' && movePath.length > 0
      const to = moved ? runRecordPlaced(placement, movePath) : path
      if (path === null || to === null || to === '') { outside += 1; continue }
      const kind: RunRecordChange = moved ? 'move' : change.kind.type
      const key = keptPath(to)
      const before = changed.get(key)
      // A file added and then edited in one turn was added; one edited and then deleted was deleted.
      const settled: RunRecordChange = before?.change === 'add' && kind === 'update' ? 'add' : kind
      changed.delete(key)
      changed.set(key, { path: key, change: settled, ...(moved ? { from: keptPath(path) } : before?.from ? { from: before.from } : {}) })
    }
  }
  const all = [...changed.values()]
  const kept = all.slice(0, RUN_RECORD_LIMITS.changedFiles)
  return {
    changed: kept,
    ...(all.length > kept.length ? { more: all.length - kept.length } : {}),
    ...(outside > 0 ? { outside } : {}),
  }
}

const conversationOf = (runtime?: string, sessionId?: string): { conversation?: { runtime: string; sessionId: string } } =>
  runtime && sessionId ? { conversation: { runtime, sessionId } } : {}

const fromConsent = (entry: ConsentRecordEntry): RunRecordEntry => ({
  kind: 'consent',
  at: entry.at,
  plugin: entry.plugin,
  action: entry.action,
  sentence: entry.sentence,
  mode: entry.mode,
  answer: entry.answer,
  by: entry.by,
  ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
  ...conversationOf(entry.runtime, entry.sessionId),
})

const fromGit = (row: GitRecordEntry): RunRecordPublication | null => {
  if (row.op === 'observed' || !PUBLISHED.has(row.outcome) || row.requester.kind === 'outside') return null
  const requester = row.requester
  return {
    kind: 'publication',
    at: row.at,
    op: row.op,
    repository: row.repository,
    ...(row.branch !== undefined ? { branch: row.branch } : {}),
    ...(row.number !== undefined ? { number: row.number } : {}),
    ...(row.sha !== undefined ? { sha: row.sha } : {}),
    outcome: row.outcome as RunRecordPublication['outcome'],
    by: requester.kind,
    ...(requester.conversation ? conversationOf(requester.conversation.runtime, requester.conversation.sessionId) : {}),
    approval: row.approval,
  }
}

/** One row of the git record, not another of the same operation: each row names the row written before it. */
const sameRow = (a: GitRecordEntry, b: GitRecordEntry): boolean =>
  a.id === b.id && a.prev === b.prev && a.at === b.at && a.outcome === b.outcome

const readLines = (text: string): RunRecordEntry[] => {
  const out: RunRecordEntry[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line) as RunRecordEntry
      if (entry && typeof entry === 'object' && typeof entry.at === 'number' && typeof entry.kind === 'string') out.push(entry)
    } catch {
      // A torn last line from a crash is skipped, not fatal.
    }
  }
  return out
}

export class RunRecord {
  readonly #options: RunRecordOptions
  readonly #writes = new Map<string, Promise<void>>()

  constructor(options: RunRecordOptions) {
    this.#options = options
  }

  /** The project a folder's record is kept under, or null when there is no telling. */
  projectOf(folder: string): Promise<string | null> {
    return (this.#options.projectOf ?? consentProject)(folder)
  }

  #file(project: string): string {
    return join(this.#options.directory, createHash('sha256').update(project).digest('hex').slice(0, 16), 'record.jsonl')
  }

  /** Appends one line to a project's log, after every append before it to that project. */
  #append(project: string, entry: RunRecordEntry): Promise<void> {
    const file = this.#file(project)
    const run = (this.#writes.get(file) ?? Promise.resolve()).then(async () => {
      await mkdir(join(file, '..'), { recursive: true, mode: 0o700 })
      const size = await stat(file).then((info) => info.size, () => 0)
      if (size > ROTATE_BYTES) await rename(file, `${file}.1`).catch(() => {})
      await appendFile(file, `${JSON.stringify({ ...entry, project })}\n`, { mode: 0o600 })
    })
    const tail = run.catch((error: unknown) => this.#options.onError?.('a run record line could not be written', error))
    this.#writes.set(file, tail)
    void tail.then(() => { if (this.#writes.get(file) === tail) this.#writes.delete(file) })
    return run
  }

  async #own(project: string): Promise<RunRecordEntry[]> {
    const file = this.#file(project)
    await this.#writes.get(file)
    const older = await readFile(`${file}.1`, 'utf8').catch(() => '')
    const current = await readFile(file, 'utf8').catch(() => '')
    // A folder's hash could in principle be shared; a line names the project it was written for.
    return [...readLines(older), ...readLines(current)].filter((entry) => (entry as { project?: unknown }).project === project)
      .map((entry) => { const { project: _project, ...rest } = entry as RunRecordEntry & { project?: string }; return rest as RunRecordEntry })
  }

  /** One page of a project's record, newest first. `folder` is the project or any checkout of it. */
  async read(folder: string, asked: RunRecordQuery = {}): Promise<RunRecordView> {
    // Every caller's query is checked here, not only the ones that came over the wire.
    const query = parseRunRecordQuery(asked, 'query')
    const project = await this.projectOf(folder)
    if (project === null) throw new Error(NO_PROJECT)
    const wanted = (kind: RunRecordEntry['kind']): boolean => query.kinds === undefined || query.kinds.includes(kind)
    const [own, consent, published] = await Promise.all([
      wanted('job') || wanted('turn') || wanted('delivered') ? this.#own(project) : Promise.resolve([]),
      wanted('consent') && query.turnId === undefined
        ? this.#options.consent().then((all) => all.filter((entry) => entry.project === project).map(fromConsent),
          (error: unknown) => { this.#options.onError?.('the consent record could not be read for a run record', error); return [] })
        : Promise.resolve([]),
      wanted('publication') && query.turnId === undefined
        ? this.#publications(project, query).catch(
          (error: unknown) => { this.#options.onError?.('the git record could not be read for a run record', error); return [] })
        : Promise.resolve([]),
    ])
    // Oldest first into the page, so entries made in one millisecond keep the order they were made in.
    return runRecordPage(project, [...[...published].reverse(), ...consent, ...own], query)
  }

  /**
   * The publications a page can draw on, newest first: walking back through
   * the git record, past rows that are not publications or that the query
   * leaves out, until it has the page's worth, every one that shares the last
   * one's time, and one older, so the page knows there is more. The git record
   * is written as things happen, so its rows run newest first by time as well
   * as by place.
   *
   * Each step asks for a longer newest-first window and carries on below the
   * last row it looked at, found again by the row itself. An operation's rows
   * share one id, so an id would not say where a step stopped; and rows
   * written between steps arrive at the top of the window, above that row.
   */
  async #publications(project: string, query: RunRecordQuery): Promise<RunRecordPublication[]> {
    const limit = query.limit ?? RUN_RECORD_LIMITS.defaultRead
    const out: RunRecordPublication[] = []
    let last: GitRecordEntry | undefined
    for (let window = PUBLICATION_ROWS; ; window *= 2) {
      const rows = await this.#options.published(project, window)
      const seen = last === undefined ? -1 : rows.findIndex((row) => sameRow(row, last!))
      if (last !== undefined && seen < 0) {
        // Rows written since the last step pushed it out of this window; a longer one finds it, unless the record ends first.
        if (rows.length < window) return out
        continue
      }
      for (const row of rows.slice(seen + 1)) {
        last = row
        const entry = fromGit(row)
        if (entry === null || !runRecordMatches(entry, query)) continue
        out.push(entry)
        if (out.length > limit && entry.at !== out[out.length - 2]!.at) return out
      }
      if (rows.length < window) return out
    }
  }

  /** A plugin job ended. Its project is the checkout it ran in; a job with none is not a project's. */
  async job(job: PluginJob, commit: string | null): Promise<void> {
    if (!job.project) return
    const project = await this.projectOf(job.project)
    if (project === null) return
    await this.#append(project, {
      kind: 'job',
      at: job.endedAt ?? Date.now(),
      job: job.id,
      plugin: job.plugin,
      jobKind: job.kind,
      title: job.title,
      state: job.state,
      startedBy: job.startedBy,
      commit,
      artifacts: [...job.artifacts],
      ...(job.error !== undefined ? { error: job.error } : {}),
      ...(job.conversation ? { conversation: { runtime: job.conversation.runtime, sessionId: job.conversation.sessionId } } : {}),
      ...(job.startedAt !== undefined ? { startedAt: job.startedAt } : {}),
    })
  }

  /** A turn the desk saw run has ended: the files its agent reported changing, when it reported any. */
  async turn(turn: RunRecordTurnRef, checkout: RunRecordCheckout, items: readonly AgentItem[]): Promise<void> {
    if (!items.some((item) => item.type === 'fileChange' && item.status === 'completed')) return
    const placement = await runRecordPlacement(checkout.cwd, checkout.root)
    if (placement === null) return
    const project = await this.projectOf(checkout.root ?? placement.top)
    if (project === null) return
    const changes = turnChanges(placement, items)
    if (changes.changed.length === 0 && !changes.outside) return
    await this.#append(project, { kind: 'turn', at: Date.now(), turn, ...changes })
  }

  /** A turn delivered finished files, already kept as artifacts. */
  async delivered(turn: RunRecordTurnRef, project: string, commit: string | null, files: readonly RunRecordFile[]): Promise<void> {
    await this.#append(project, { kind: 'delivered', at: Date.now(), turn, commit, files: files.map((file) => ({ ...file, path: keptPath(file.path) })) })
  }

  /** Every append asked for so far has been written or has failed. */
  async settled(): Promise<void> {
    await Promise.all([...this.#writes.values()])
  }
}
