import { createHash } from 'node:crypto'
import { mkdir, open, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { errnoOf, NOTHING_YET } from '../errno.js'
import { cardHintOf, LINE_LIMIT, lineOf, lineText, type CardHint, type StoreFile, type StoredLine } from './records.js'

export type { CardHint, StoreFile } from './records.js'

/**
 * The evidence store: what the desk observed, and every Seat it kept.
 *
 * One folder per project under `~/.harnessdesk/evidence/`, named for the
 * project and a hash of its path — never inside the project, which is somebody
 * else's repository. Append-only NDJSON files: `seats.ndjson`
 * holds every Seat's opening and closing, `evidence.ndjson` every fact. They
 * are apart so that a launch, which needs every Seat, never reads a year of
 * facts to find them. Play reports and decisions use play.ndjson, under
 * the project for a run or pictures/<conversation digest> for an individual turn.
 *
 * Nothing here updates or deletes a line, and there is no method that could.
 *
 * **What an append promises.** Appends through one store are queued, one at a
 * time. Each line is written by one `write` of at most `LINE_LIMIT` bytes to a
 * file opened for appending, so two writers — a second store on the same
 * folder, another process — can put their lines in either order but never
 * inside each other's. A line a crash cut short is ended before the next one is
 * written, so it cannot swallow the line after it. And an append resolves only
 * after the file is synced: a Seat the desk answered with is on the disk, not in
 * a cache. A batch is written line by line, so a crash part-way leaves the
 * lines before it whole and nothing after.
 *
 * **One writer.** The host holds the only store on its state directory — the
 * desk runs one host per home — and everything that writes evidence goes
 * through it, so a read inside `merge` sees every line written before it. A
 * second store on the same folder (a test's reader, a restore's check) is safe
 * to write through, by the promise above, but only one queue orders its reads
 * against its own writes.
 *
 * A write that fails rejects its caller, and is kept to be reported again by
 * the next `flush()`: the desk's quit says what was lost rather than swallowing
 * it. A reader skips what it cannot read, and counts it (`records.ts`).
 */

/** What a read found: the lines this build can read, and how many it could not. */
export interface StoreRead {
  readonly lines: readonly StoredLine[]
  readonly skipped: number
  /** Which cards a skipped `evidence` line named, and which Goal each belongs to, when its envelope was readable that far. Empty on the `seats` file. */
  readonly unreadableCards: readonly CardHint[]
  /** Skipped lines whose card could not be identified; any may belong to a requested card. */
  readonly unscopedSkipped: number
}

/** What `merge` did with each line it was given. */
export interface MergeCount {
  readonly added: number
  readonly duplicate: number
  readonly refused: number
}

/** What a merge knew had happened when a later line in its append failed. */
export interface MergeFailureCount extends MergeCount {
  readonly failed: number
}

/** A merge can leave a durable prefix; its caller needs that count rather than an all-or-nothing lie. */
export class EvidenceMergeError extends Error {
  override readonly cause: unknown
  readonly count: MergeFailureCount

  constructor(cause: unknown, count: MergeFailureCount) {
    super(cause instanceof Error ? cause.message : String(cause))
    this.name = 'EvidenceMergeError'
    this.cause = cause
    this.count = count
  }
}

/** How much of one append reached the store's sync boundary before its failure. */
class EvidenceWriteError extends Error {
  override readonly cause: unknown
  readonly durable: number

  constructor(cause: unknown, durable: number) {
    super(cause instanceof Error ? cause.message : String(cause))
    this.name = 'EvidenceWriteError'
    this.cause = cause
    this.durable = durable
  }
}

/** `merge`'s question about each incoming line: add it, pass it over as already here, or refuse it. */
export type Admit = (
  line: StoredLine,
  here: readonly StoredLine[],
  added: readonly StoredLine[],
) => 'add' | 'duplicate' | 'refused'

const FILE_OF: Readonly<Record<StoreFile, string>> = {
  play: 'play.ndjson',
  seats: 'seats.ndjson',
  evidence: 'evidence.ndjson',
}

/** Where a folder says which project it belongs to: the hash in its name cannot be read backwards. */
const PROJECT_FILE = 'project.json'

export type BranchNow = (project: string, branch: string | null, since: number) => string | null

export class EvidenceStore {
  readonly #dir: string
  readonly #log: (message: string, details: Readonly<Record<string, unknown>>) => void
  #queue: Promise<void> = Promise.resolve()
  /** The first write that failed since the last `flush()`. */
  #failure: unknown = null
  #generation = 0
  get generation(): number { return this.#generation }
  readonly #goalGenerations = new Map<string, number>()
  readonly #unscopedGenerations = new Map<string, number>()
  readonly #seatBoards = new Map<string, string | null>()

  /** A queued write fences only its Goal, unless its scope cannot be proven. */
  generationFor(project: string, goal: string): string {
    return `${this.#unscopedGenerations.get(project) ?? 0}:${this.#goalGenerations.get(JSON.stringify([project, goal])) ?? 0}`
  }

  #seatKey(project: string, seat: string): string { return JSON.stringify([project, seat]) }

  #indexSeat(project: string, line: StoredLine): void {
    if (line.type !== 'seat') return
    const key = this.#seatKey(project, line.record.id)
    const board = line.record.board
    // A conflicting queued or restored opening cannot redirect a later closing
    // to a different Goal; keep that seat's scope conservatively unknown.
    if (this.#seatBoards.has(key) && this.#seatBoards.get(key) !== board) this.#seatBoards.set(key, null)
    else if (!this.#seatBoards.has(key)) this.#seatBoards.set(key, board)
  }

  #fenceQueued(project: string, lines: readonly StoredLine[]): void {
    const goals = new Set<string>()
    let unknown = false
    for (const line of lines) {
      this.#indexSeat(project, line)
      if (line.type === 'play') continue
      const goal = line.type === 'seat' ? this.#seatBoards.get(this.#seatKey(project, line.record.id)) : line.type === 'evidence' ? line.record.card?.board : this.#seatBoards.get(this.#seatKey(project, line.type === 'seat-closed' ? line.closing.seat : line.consult.seat))
      if (goal) goals.add(goal)
      else unknown = true
    }
    if (unknown) this.#unscopedGenerations.set(project, (this.#unscopedGenerations.get(project) ?? 0) + 1)
    for (const goal of goals) {
      const key = JSON.stringify([project, goal])
      this.#goalGenerations.set(key, (this.#goalGenerations.get(key) ?? 0) + 1)
    }
  }
  readonly #durable = new Set<(project: string, file: StoreFile, lines: readonly StoredLine[]) => void>()

  constructor(
    dir: string,
    log: (message: string, details: Readonly<Record<string, unknown>>) => void = () => {},
    /** What a branch recorded in a project at a time is called now (`BranchNames.now`): a line on disk keeps the name it was written with. */
    private readonly branchNow: BranchNow = (_project, branch) => branch,
  ) {
    this.#dir = dir
    this.#log = log
  }

  /**
   * Told of every line once it is synced — after each append and each merge,
   * and of a failed batch's synced prefix — and never of a line that is not
   * on the disk. How whatever reads facts learns there is a new one to read,
   * without a second path that could miss a writer. A listener that throws is
   * not the store's failure.
   */
  onDurable(listener: (project: string, file: StoreFile, lines: readonly StoredLine[]) => void): () => void {
    this.#durable.add(listener)
    return () => this.#durable.delete(listener)
  }

  #tell(project: string, file: StoreFile, lines: readonly StoredLine[]): void {
    if (lines.length === 0) return
    for (const listener of this.#durable) {
      try {
        listener(project, file, lines)
      } catch (error) {
        this.#log('a listener for new evidence records failed', { project, file, error: error instanceof Error ? error.message : String(error) })
      }
    }
  }

  /** The folder a project's records live in: its name and the first ten hex characters of its path's hash. */
  folderOf(project: string): string {
    if (/^conversation:[a-f0-9]{64}$/.test(project)) return join(this.#dir, 'pictures', project.slice(13))
    const hash = createHash('sha256').update(project).digest('hex').slice(0, 10)
    return join(this.#dir, `${basename(project) || 'root'}-${hash}`)
  }

  /** Appends lines to one of a project's files, after every write queued before them. Resolves once they are synced. */
  append(project: string, file: StoreFile, lines: readonly StoredLine[]): Promise<void> {
    return this.#enqueue(project, lines, () => this.#write(project, file, lines))
  }

  /**
   * Reads a file and appends to it as one queued step, so what `admit` was
   * shown is still what is there when the admitted lines go down. `admit` sees
   * every line already in the file and the ones this call admitted before, and
   * says of each incoming line whether it is added, already here, or refused.
   */
  merge(project: string, file: StoreFile, incoming: readonly StoredLine[], admit: Admit): Promise<MergeCount> {
    return this.#enqueue(project, incoming, async () => {
      const { lines: here } = await this.#readNow(project, file)
      const added: StoredLine[] = []
      let duplicate = 0
      let refused = 0
      for (const line of incoming) {
        const verdict = admit(line, here, added)
        if (verdict === 'add') added.push(line)
        else if (verdict === 'duplicate') duplicate += 1
        else refused += 1
      }
      try {
        await this.#write(project, file, added)
        return { added: added.length, duplicate, refused }
      } catch (error) {
        const durable = error instanceof EvidenceWriteError ? Math.min(error.durable, added.length) : 0
        throw new EvidenceMergeError(error instanceof EvidenceWriteError ? error.cause : error, {
          added: durable,
          duplicate,
          refused,
          failed: added.length - durable,
        })
      }
    })
  }

  /** Every line of one of a project's files this build can read there, in the order written. */
  async read(project: string, file: StoreFile): Promise<StoreRead> {
    await this.#queue
    return this.#readNow(project, file)
  }

  /**
   * Every project this store holds records for, as each folder names it. `unnamed` hears of a folder that has a name
   * file which cannot be read or is damaged (no error then), by its project's own folder name.
   */
  async projects(unnamed: (label: string, error: unknown) => void = () => {}): Promise<string[]> {
    let names: string[]
    try {
      names = await readdir(this.#dir)
    } catch (error) {
      if (NOTHING_YET.has(errnoOf(error))) return []
      throw error
    }
    const out: string[] = []
    for (const name of names.sort()) {
      try {
        const said = JSON.parse(await readFile(join(this.#dir, name, PROJECT_FILE), 'utf8')) as { root?: unknown }
        if (typeof said.root === 'string' && said.root !== '' && this.folderOf(said.root) === join(this.#dir, name)) {
          out.push(said.root)
        }
      } catch (error) {
        // A folder that does not say which project it is, or says one whose hash is not its name, is not read.
        if (!NOTHING_YET.has(errnoOf(error))) unnamed(name.replace(/-[0-9a-f]{10}$/, ''), errnoOf(error) ? error : undefined)
      }
    }
    return out
  }

  /**
   * Resolves once every write queued so far is synced — and rejects with the
   * first write that failed since the last flush, so a quit says what it lost.
   */
  async flush(): Promise<void> {
    await this.#queue
    const failure = this.#failure
    this.#failure = null
    if (failure !== null) throw failure
  }

  #enqueue<T>(project: string, incoming: readonly StoredLine[], step: () => Promise<T>): Promise<T> {
    this.#generation += 1
    this.#fenceQueued(project, incoming)
    const run = this.#queue.then(step)
    this.#queue = run.then(
      () => undefined,
      (error: unknown) => {
        this.#failure ??= error
      },
    )
    return run
  }

  async #write(project: string, file: StoreFile, lines: readonly StoredLine[]): Promise<void> {
    if (lines.length === 0) return
    const texts = lines.map((line) => Buffer.from(lineText(line)))
    const large = texts.find((text) => text.length > LINE_LIMIT)
    if (large) {
      throw new Error(`A record would be ${large.length} bytes and a line may be at most ${LINE_LIMIT}, so none of these was written.`)
    }
    let written = 0
    let durable = 0
    try {
      const folder = this.folderOf(project)
      await mkdir(folder, { recursive: true, mode: 0o700 })
      await writeFile(join(folder, PROJECT_FILE), `${JSON.stringify({ root: project })}\n`, {
        flag: 'wx',
        mode: 0o600,
      }).catch((error: unknown) => {
        if (errnoOf(error) !== 'EEXIST') throw error
      })
      const handle = await open(join(folder, FILE_OF[file]), 'a+', 0o600)
      try {
        try {
          const { size } = await handle.stat()
          if (size > 0) {
            // A line a crash cut short is ended here, so it cannot swallow the next one.
            const last = Buffer.alloc(1)
            await handle.read(last, 0, 1, size - 1)
            if (last[0] !== 0x0a) await handle.write(Buffer.from('\n'))
          }
          for (const text of texts) {
            // One write per line, on a file opened for appending: never inside another writer's line.
            const { bytesWritten } = await handle.write(text)
            if (bytesWritten !== text.length) throw new Error('A record was written short; the next write ends it.')
            written += 1
          }
          await handle.sync()
          durable = written
          this.#tell(project, file, lines)
        } catch (error) {
          // A later line can fail after a whole prefix was appended. Sync that
          // prefix before reporting it as restored. A failure of the batch's
          // own sync leaves the whole batch failed: presence is not durability.
          if (written > 0 && written < texts.length) {
            try {
              await handle.sync()
              durable = written
              this.#tell(project, file, lines.slice(0, durable))
            } catch {
              // The prefix did not reach the durability boundary either.
            }
          }
          throw error
        }
      } finally {
        await handle.close()
      }
    } catch (error) {
      throw new EvidenceWriteError(error, durable)
    }
  }

  /** A fact with its branch called what it is called now. One a backup brought was observed on another desk, and stays. */
  #named(project: string, line: StoredLine): StoredLine {
    if (line.type !== 'evidence' || !line.record.checkout || line.record.restored) return line
    const { checkout, observedAt } = line.record
    const branch = this.branchNow(project, checkout.branch, observedAt)
    return branch === checkout.branch ? line : { ...line, record: { ...line.record, checkout: { ...checkout, branch } } }
  }

  async #readNow(project: string, file: StoreFile): Promise<StoreRead> {
    let raw: string
    try {
      raw = await readFile(join(this.folderOf(project), FILE_OF[file]), 'utf8')
    } catch (error) {
      if (NOTHING_YET.has(errnoOf(error))) return { lines: [], skipped: 0, unreadableCards: [], unscopedSkipped: 0 }
      throw error
    }
    const lines: StoredLine[] = []
    let skipped = 0
    let unscopedSkipped = 0
    const unreadableCards = new Map<string, CardHint>()
    for (const text of raw.split('\n')) {
      if (text.trim() === '') continue
      if (Buffer.byteLength(text) > LINE_LIMIT) {
        skipped += 1
        unscopedSkipped += 1
        continue
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        skipped += 1
        unscopedSkipped += 1
        continue
      }
      const line = lineOf(parsed, { file, project })
      if (line) {
        this.#indexSeat(project, line)
        lines.push(this.#named(project, line))
        continue
      }
      skipped += 1
      const hint = cardHintOf(parsed)
      if (hint !== null) unreadableCards.set(`${hint.board}\u0000${hint.id}`, hint)
      else unscopedSkipped += 1
    }
    if (skipped > 0) {
      this.#log('some evidence records could not be read and were skipped', { project, file, skipped })
    }
    const sorted = [...unreadableCards.values()].sort((a, b) => (a.board === b.board ? a.id - b.id : a.board < b.board ? -1 : 1))
    return { lines, skipped, unreadableCards: sorted, unscopedSkipped }
  }
}
