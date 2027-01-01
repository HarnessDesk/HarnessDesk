import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { basename, isAbsolute, normalize, join } from 'node:path'

import { CheckUnseenError, factsOfGoal, parseGrant, seatRunsWords, UNREADABLE_GRANT, type BackupFile, type BoardEvidence, type EvidenceRecord, type EvidenceView, type GoalReceiptEvidenceSeat, type Intent, type NamedCheck, type ProjectChecks, type SeatRecord, type TeamState, type TriggerFact, type WireNotification } from '@harnessdesk/protocol'

import { repositoryRoot, testCommitOf } from '../worktree.js'
import type { FlowSubject, ReviewAppendOutcome } from '../flow-evidence.js'
import type { CredentialCipher } from '../credentials.js'
import { HomeFileReadError, type Missing } from '../home-file.js'
import type { SeatedAs } from '../registry.js'
import { boardEvidence, freshnessReader, RunningChecks } from './board.js'
import { assertCheckCleanup, recoverCheckProcesses } from './check-processes.js'
import { CheckRuns } from './check-runs.js'
import { readChecks, readChecksAt, type ChecksFile } from './checks-file.js'
import { readPullRequest, type GhInCheckout, type PullRequestRead } from './forge.js'
import { boundPullRequest, repositoryOf } from '../findings/publication.js'
import { Observer, type Look } from './observe.js'
import { idOfLine, LINE_LIMIT, lineOf, LINE_VERSION, mintId, type StoreFile, type StoredLine } from './records.js'
import { canonical, headMarkOf, headOf, projectOf, revisionOf } from './revision.js'
import { runCommand, TAIL_LIMIT, type CommandRun } from './run.js'
import { SeatBook } from './seats.js'
import { CommandsSeen, incarnationOf } from './seen.js'
import { EvidenceMergeError, EvidenceStore, type Admit } from './store.js'

/**
 * The evidence plane: the store, the Seats it indexes, and — as later tasks
 * add them — the checks it runs and the facts it observes.
 *
 * Held by the host for the reason the team plane is: the host owns every
 * conversation and every room, so it is the one place a fact can be observed
 * with the seat that produced it and the card it was for. Wire methods reach it
 * as `ctx.evidence`, never around it.
 */

/** What the plane may ask of the host. */
export interface EvidencePort {
  /** A room's board, or null when the desk has no such room. */
  board(room: string): TeamState | null
  /** The folder a conversation works in, when the desk holds it. */
  cwdOf(runtime: string, sessionId: string): string | null
  /** Tells every window. */
  push(notification: WireNotification): void
  log(message: string, details?: Readonly<Record<string, unknown>>): void
  canMutateBoard?(board: string): boolean
  leftBehind?(room: string, card: number): boolean
  watchingPullRequest?(room: string, cwd: string): boolean
  /**
   * New facts are on the disk for these boards — whoever appended them: a
   * check, an observed branch, a structured review, a restore. Called once
   * per durable append, after it is synced, never for a line that is not.
   */
  appended?(boards: readonly string[]): void
}

export interface EvidenceOptions {
  /** `evidence/` in the desk's state directory. */
  readonly dir: string
  /** `commands-seen.json` in the desk's state directory: what a person has approved on this machine. */
  readonly seenFile: string
  /** How a branch's pull request is read; the person's own `gh` when absent. */
  readonly gh?: GhInCheckout
  /** Seals the key the approvals are signed with; the desktop app's is backed by the OS keychain. */
  readonly cipher?: CredentialCipher
  readonly now?: () => number
  /** How long closing waits for card looks still running; `LOOK_DRAIN_MS` when absent. */
  readonly lookDrainMs?: number
}

/**
 * How long closing the desk waits for card looks still in flight. A look is a
 * few git reads and one `gh` read, each under its own timeout, and on a
 * healthy checkout it is over in well under a second. This bound is for the
 * one that is not: a hung git must not hold the quit open.
 */
export const LOOK_DRAIN_MS = 10_000

/**
 * Where a card's work began, for its diff: its claim's own record; else where
 * its last diff was measured from; else the head its Seat opened on. A
 * claim's record that is missing — never written, or null because the head
 * could not be read — falls through, never stopping the search.
 */
export const cardStart = (
  claimed: string | null | undefined,
  lastDiffFrom: string | null | undefined,
  seatOpened: string | null | undefined,
): string | null => claimed ?? lastDiffFrom ?? seatOpened ?? null

interface RoomRecords {
  readonly records: EvidenceRecord[]
  readonly lastCheckout: Map<number, EvidenceRecord>
  readonly lastDiff: Map<number, EvidenceRecord>
}

interface BoardProjectRead {
  readonly rooms: ReadonlyMap<string, RoomRecords>
  readonly checks: ChecksFile
}

/** A read of a project's records, and how many writes the store had been asked for when it began. */
interface HeldRead<T> {
  readonly written: number
  readonly value: Promise<T>
}

/** The records one refresh has read, by project. */
interface RefreshReads {
  readonly projects: Map<string, HeldRead<readonly EvidenceRecord[]>>
  open: boolean
}

const saidOf = (seat: SeatRecord | null): string | null => seat ? seatRunsWords(seat) : null

export class EvidencePlane {
  readonly #refresh = new AsyncLocalStorage<RefreshReads>()
  readonly #gh: GhInCheckout | undefined
  readonly #settling = new Map<string, Set<Promise<void>>>()
  readonly #flowChecking = new Map<string, Set<Promise<unknown>>>()
  readonly #looks = new Set<Promise<void>>()
  readonly store: EvidenceStore
  readonly seats: SeatBook
  readonly seen: CommandsSeen
  /** Named checks running now, by room and card. */
  readonly running = new RunningChecks()
  /** Runs a project's named checks, once a person has seen them (`check-runs.ts`). */
  readonly checks: CheckRuns
  /** Looks at a card's branch: its diff, its pull request and the forge's checks (`observe.ts`). */
  readonly observer: Observer
  readonly #checkProcessDir: string
  readonly #port: EvidencePort
  readonly #now: () => number
  /** The last stamp a board read took: each is later than the one before, whatever the clock does. */
  #lastStamp = 0
  #closed = false
  readonly #lookDrainMs: number

  constructor(options: EvidenceOptions, port: EvidencePort) {
    this.#gh = options.gh
    this.#checkProcessDir = join(options.dir, 'check-processes')
    this.#port = port
    this.#now = options.now ?? Date.now
    this.#lookDrainMs = options.lookDrainMs ?? LOOK_DRAIN_MS
    this.store = new EvidenceStore(options.dir, (message, details) => port.log(message, details))
    this.seats = new SeatBook(this.store, options.now)
    this.store.onDurable((_project, file, lines) => {
      if (file !== 'evidence' || !port.appended) return
      const boards = new Set<string>()
      for (const line of lines) {
        if (line.type !== 'evidence') continue
        if (line.record.card?.board) boards.add(line.record.card.board)
        const board = line.record.seat ? this.seats.byId(line.record.seat)?.board : null
        if (board) boards.add(board)
      }
      if (boards.size > 0) port.appended([...boards])
    })
    this.seen = new CommandsSeen(options.seenFile, {
      ...(options.cipher ? { cipher: options.cipher } : {}),
      ...(options.now ? { now: options.now } : {}),
    })
    this.checks = new CheckRuns({
      processDir: this.#checkProcessDir,
      store: this.store,
      seen: this.seen,
      seats: this.seats,
      running: this.running,
      port: {
        board: (room) => port.board(room),
        cwdOf: (runtime, sessionId) => port.cwdOf(runtime, sessionId),
        changed: (room) => this.announce(room),
        log: (message, details) => port.log(message, details),
        canMutateBoard: (room) => port.canMutateBoard?.(room) ?? true,
        leftBehind: (room, card) => port.leftBehind?.(room, card) ?? false,
      },
      ...(options.now ? { now: options.now } : {}),
    })
    this.observer = new Observer({
      store: this.store,
      ...(options.gh ? { gh: options.gh } : {}),
      ...(options.now ? { now: options.now } : {}),
      log: (message, details) => port.log(message, details),
    })
  }

  /** Must succeed before startup can recover any Flow, independently of optional Seat reads. */
  async recoverProcesses(): Promise<void> {
    await recoverCheckProcesses(this.#checkProcessDir)
  }

  /** Reads what a previous launch recorded. Once, at start. */
  async load(): Promise<void> {
    await this.seats.load()
  }

  /**
   * A project's checks, each with whether this machine has approved its
   * command as the file is now: `changed` when it approved another command
   * under that name before the file changed. `folder` may be anywhere in the
   * project; the file is read as committed at the top of its main checkout,
   * and nowhere else. Reading it drops every approval the file no longer
   * holds (`CommandsSeen.reconcile`).
   */
  async projectChecks(folder: string): Promise<ProjectChecks> {
    const project = await projectOf(folder)
    const read = await readChecks(project)
    const checks: ProjectChecks['checks'][number][] = []
    if (read.digest !== null) {
      const scope = { project, incarnation: await incarnationOf(project), digest: read.digest }
      await this.seen.reconcile(
        scope,
        read.checks.map((check) => check.name),
      )
      for (const check of read.checks) {
        const seen = (await this.seen.approved(scope, check))
          ? 'yes'
          : (await this.seen.previous(scope, check.name, check.run)) !== null
            ? 'changed'
            : 'no'
        checks.push({ ...check, seen })
      }
    }
    return {
      project,
      file: read.file,
      exists: read.exists,
      at: read.at,
      uncommitted: read.uncommitted,
      checks,
      problems: read.problems,
    }
  }

  /**
   * The Agent a conversation was seated as, from the latest Seat this desk
   * kept for it, in the shape the registry keeps it — or null when that Seat
   * was no Agent's (a flow's runtime seat), or this desk never seated it.
   * Closed or not: a conversation seated as an Agent is that Agent's for as
   * long as it lasts. A Seat a backup brought never answers this: it is history,
   * and it does not say what a conversation on this desk is.
   *
   * `SeatedAs` speaks today's generation of standing order; a Seat whose order
   * was a `ceiling:` is restored by phase 3, which adds that arm here when it
   * adds Agents that say only `ceiling:`.
   */
  seatedAs(runtime: string, sessionId: string): SeatedAs | null {
    const seat = this.seats.latestKeptOf(runtime, sessionId)
    if (!seat?.agent || seat.briefDigest === null) return null
    return {
      agent: seat.agent.id,
      name: seat.agent.name,
      briefDigest: seat.briefDigest,
      ...(seat.runtimeServers !== undefined ? { runtimeServers: seat.runtimeServers } : {}),
      // The ledger line is read as written, so a grant on it is read through `parseGrant`. One that no longer parses (a
      // damaged or hand-edited line, `null` included) is the narrowest grant, never none: only an absent grant is no limit.
      ...(seat.grant !== undefined ? { grant: parseGrant(seat.grant) ?? UNREADABLE_GRANT } : {}),
      standing: seat.standing,
      seatLabel: seat.seatLabel,
      passedOver: seat.passedOver,
      ceiling: seat.ceiling,
      ceilingNote: null,
    }
  }

  /**
   * A room's evidence, read now: its project's facts for the room's cards, each
   * against its branch as it stands. Refuses a room the desk does not have.
   */
  board(room: string): Promise<BoardEvidence> {
    return this.#board(room, project => this.#readBoardProject(project))
  }

  /** A Team list holds one project read, including for rooms reached through different worktrees. */
  boardReader(): (room: string) => Promise<BoardEvidence> {
    const projects = new Map<string, HeldRead<BoardProjectRead>>()
    return room => this.#board(room, project => this.#kept(projects, project, () => this.#readBoardProject(project)))
  }

  /**
   * One refresh of a list reads each project's records once, whoever in it asks: the Team rows, and what is said of
   * each Team's Run. A refresh can wait a while on an agent, so a read is used again only while nothing has been
   * written since it began, and nothing is held past `build`.
   */
  async withOneRead<T>(build: () => Promise<T>): Promise<T> {
    const scope: RefreshReads = { projects: new Map(), open: true }
    try {
      return await this.#refresh.run(scope, build)
    } finally {
      scope.open = false
      scope.projects.clear()
    }
  }

  #records(project: string): Promise<readonly EvidenceRecord[]> {
    const read = async () => (await this.store.read(project, 'evidence')).lines.flatMap((line) => (line.type === 'evidence' ? [line.record] : []))
    const scope = this.#refresh.getStore()
    // Work a refresh left running behind it reads for itself.
    return scope?.open ? this.#kept(scope.projects, project, read) : read()
  }

  /** The read held for a project, unless anything has been written since that read began. */
  #kept<T>(held: Map<string, HeldRead<T>>, project: string, read: () => Promise<T>): Promise<T> {
    const written = this.store.generation
    const one = held.get(project)
    if (one?.written === written) return one.value
    const value = read()
    held.set(project, { written, value })
    return value
  }

  async #readBoardProject(project: string): Promise<BoardProjectRead> {
    const rooms = new Map<string, RoomRecords>()
    for (const record of await this.#records(project)) {
      const card = record.card
      if (!card) continue
      let room = rooms.get(card.board)
      if (!room) {
        room = { records: [], lastCheckout: new Map(), lastDiff: new Map() }
        rooms.set(card.board, room)
      }
      room.records.push(record)
      // For the next look, use the last local fact in ledger order.
      if (record.restored) continue
      if (record.checkout) room.lastCheckout.set(card.id, record)
      if (record.fact.kind === 'diff') room.lastDiff.set(card.id, record)
    }
    return { rooms, checks: await readChecks(project) }
  }

  async #board(room: string, readProject: (project: string) => Promise<BoardProjectRead>): Promise<BoardEvidence> {
    // Taken first, so a read that began later always carries the later stamp.
    const stamp = this.#nextStamp()
    const board = this.#port.board(room)
    if (!board) throw new Error(`There is no room ${room} on this desk.`)
    const project = await projectOf(board.cwd ?? board.root, board.root)
    const { rooms, checks } = await readProject(project)
    const records = rooms.get(room)
    this.#lookAround(room, board, project, records)
    // One reason per check the file refuses — its first — and the file's own, when nothing in it can be read.
    const refused = new Map<string, string>()
    for (const problem of checks.problems) {
      if (problem.check !== undefined && !refused.has(problem.check)) refused.set(problem.check, problem.text)
    }
    return boardEvidence({
      room,
      stamp,
      project,
      records: records?.records ?? [],
      checks: checks.checks.map((check) => check.name),
      refused: [...refused].map(([name, why]) => ({ name, why })),
      unreadable: checks.problems.find((problem) => problem.check === undefined)?.text ?? null,
      running: this.running.of(room),
      // Only a Team that has asked for a review reads this, so no other board pays Git for it.
      commits: board.intents.some((one) => one.ask?.kind === 'review')
        ? board.intents.flatMap((one) => one.state === 'done' && one.committed && one.ask?.kind !== 'review'
          ? [{ card: one.id, sha: one.committed.commit, branch: one.committed.branch, cwd: records?.lastCheckout.get(one.id)?.checkout?.cwd ?? null }]
          : [])
        : [],
      seatWords: (id) => {
        const seat = this.seats.byId(id)
        return seat ? { agent: seat.agent?.name ?? null, seat: seatRunsWords(seat) } : null
      },
    })
  }

  /**
   * Every check result recorded for one card of a room, in the order written —
   * the whole append-only sequence, where `board()` folds a card to the latest
   * fact of each question and `factsForGoal()` judges every fact it returns
   * against git. This reads the store and nothing else: it starts no look at
   * the branch and costs no git read beyond finding the project, so a surface
   * can ask again whenever a result lands. Refuses a room the desk does not have.
   */
  async checkResults(room: string, card: number): Promise<{ readonly records: readonly EvidenceRecord[]; readonly complete: boolean }> {
    const board = this.#port.board(room)
    if (!board) throw new Error(`There is no room ${room} on this desk.`)
    const project = await projectOf(board.cwd ?? board.root, board.root)
    const read = await this.store.read(project, 'evidence')
    const records = read.lines.flatMap((line) =>
      line.type === 'evidence' && line.record.fact.kind === 'check' && line.record.card?.board === room && line.record.card.id === card
        ? [line.record]
        : [])
    const matchingUnreadable = read.unreadableCards.some((hint) => hint.board === room && hint.id === card)
    return { records, complete: read.unscopedSkipped === 0 && !matchingUnreadable }
  }

  /**
   * Every fact attributable to a Goal, including Seat-scoped facts without a
   * card — each with the Seat (if any) that produced it, so a wrap can name
   * it in the receipt rather than only carrying its bare id.
   *
   * `seatLabel` is read from the Seat's own record here, by `byId`, which
   * resolves a restored Seat exactly as it does a live one — unlike a wrap's
   * `members`, built only from Seats it still holds. Evidence a restored
   * Seat produced is real and stays attributed; a receipt built from `seat`
   * alone would have nowhere else to learn that Seat's name from.
   */
  async factIdsOfGoal(goal: string, project: string): Promise<GoalReceiptEvidenceSeat[]> {
    const { lines } = await this.store.read(project, 'evidence')
    const records = lines.flatMap((line) => line.type === 'evidence' ? [line.record] : [])
    return factsOfGoal(goal, this.seats.all(), records)
      .map((record) => ({
        id: record.id,
        seat: record.seat ?? null,
        seatLabel: record.seat ? saidOf(this.seats.byId(record.seat)) : null,
      }))
      .sort((left, right) => left.id.localeCompare(right.id))
  }

  /**
   * Every fact attributable to a Goal, as written and in the order written,
   * judged against nothing: no look at any branch and no git read beyond
   * finding the project. For a reader that compares each fact's own commit
   * with one it read itself. Refuses a Goal the desk does not have.
   */
  async recordsForGoal(goal: string): Promise<readonly EvidenceRecord[]> {
    const board = this.#port.board(goal)
    if (!board) throw new Error(`There is no room ${goal} on this desk.`)
    const project = await projectOf(board.cwd ?? board.root, board.root)
    return factsOfGoal(goal, this.seats.all(), await this.#records(project))
  }

  /**
   * Every fact attributable to a Goal, in the order they were appended, each
   * carrying its own freshly computed freshness. Unlike `board()`, this is
   * never folded to one winner per card and kind: a flow's evidence guard
   * reads the whole append-only sequence itself, so a later failure can
   * defeat an earlier pass at the exact revision it names.
   */
  async factsForGoal(goal: string, project: string): Promise<readonly EvidenceView[]> {
    const { lines } = await this.store.read(project, 'evidence')
    const records = lines.flatMap((line) => (line.type === 'evidence' ? [line.record] : []))
    const scoped = factsOfGoal(goal, this.seats.all(), records)
    const freshness = freshnessReader(project)
    const out: EvidenceView[] = []
    for (const record of scoped) {
      const seat = record.seat ? this.seats.byId(record.seat) : null
      out.push({ record, freshness: await freshness(record), by: seat ? { agent: seat.agent?.name ?? null, seat: seatRunsWords(seat) } : null })
    }
    return out
  }

  /** A review-first card's explicit or Goal-bound PR, observed now regardless of who opened it. */
  async reviewTarget(
    goal: string, card: Pick<Intent, 'title' | 'detail'> & { readonly id?: number }, number?: number | null,
    checkout?: { readonly cwd: string; readonly branch: string | null },
  ): Promise<{ readonly at: string; readonly number: number } | { readonly why: string }> {
    const board = this.#port.board(goal)
    if (!board) return { why: 'This review card’s Team is no longer available.' }
    const project = await projectOf(board.cwd ?? board.root, board.root)
    const facts = await this.factsForGoal(goal, project)
    const bound = boundPullRequest(facts)
    // The host's last refusal is not a new instruction naming a PR.
    const detail = card.detail?.startsWith('Review candidates unavailable: ') ? ''
      : (card.detail ?? '').split('\n\nReview candidates unavailable: ')[0]!
    const text = `${card.title}\n${detail}`
    const urls = [...text.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)\b/g)]
    const named = [...text.matchAll(/\b(?:PR|pull request)\s*#?([1-9]\d*)\b/gi)]
    const numbers = new Set([...urls.map((one) => Number(one[2])), ...named.map((one) => Number(one[1]))])
    if (numbers.size > 1 || new Set(urls.map((one) => one[1]!.toLowerCase())).size > 1) {
      return { why: 'This review card names more than one pull request. Name one PR to offer a candidate.' }
    }
    const explicit = [...numbers][0] ?? number ?? null
    const pr = explicit ?? (bound.kind === 'bound' ? bound.pr : null)
    if (pr === null) return { why: 'No open pull request is bound to this Team or named on this card, and there is no predecessor revision to review.' }
    if (!Number.isSafeInteger(pr) || pr < 1) return { why: 'This pull request number is not valid, so no review candidate is available.' }
    const expectedRepo = urls[0]?.[1] ?? (explicit === null && bound.kind === 'bound' ? bound.repo : null)
    const read = await readPullRequest(project, this.#gh, pr)
    if (read.kind === 'none') return { why: `Pull request #${pr} was not found, so no review candidate is available.` }
    if (read.kind === 'unreachable') return { why: `Pull request #${pr} could not be read, so no review candidate is available: ${read.why}` }
    const repo = repositoryOf(read.pr.url, pr)
    if (!repo || (expectedRepo && expectedRepo.toLowerCase() !== repo.toLowerCase())) return { why: `Pull request #${pr} could not be bound to the named repository, so no review candidate is available.` }
    await this.observeReviewPullRequest(project, goal, card.id, read.pr, checkout)
    if (read.pr.state !== 'open') return { why: `Pull request #${pr} is ${read.pr.state}, so no open review candidate is available.` }
    return { at: read.pr.head, number: pr }
  }

  /** Record an observed PR for a review card, regardless of which trusted read supplied it. */
  async observeReviewPullRequest(project: string, goal: string, card: number | undefined, pr: Extract<PullRequestRead, { kind: 'found' }>['pr'], checkout?: { readonly cwd: string; readonly branch: string | null }): Promise<void> {
    if (card !== undefined) {
      const record: EvidenceRecord = {
        id: mintId(), fact: { kind: 'pr', ...pr }, card: { board: goal, id: card },
        checkout: checkout ?? null, seat: null, round: null, observedAt: this.#now(), posted: null,
      }
      await this.store.merge(project, 'evidence', [{ type: 'evidence', record }], (line, here, added) => {
        if (line.type !== 'evidence') return 'refused'
        const previous = [...here, ...added].filter((one) => one.type === 'evidence' && !one.record.restored &&
          one.record.card?.board === goal && one.record.card.id === card && one.record.fact.kind === 'pr').at(-1)
        return previous?.type === 'evidence' && JSON.stringify([previous.record.fact, previous.record.checkout]) === JSON.stringify([record.fact, record.checkout])
          ? 'duplicate' : 'add'
      })
    }
  }

  /**
   * Appends one structured review through the store's own compare-and-swap
   * merge, so two callers racing the same verdict can never both write, and
   * a caller naming a different one for the same question is told so rather
   * than silently dropped or silently overwritten.
   */
  async appendReview(project: string, record: EvidenceRecord, assertClaim?: () => void): Promise<ReviewAppendOutcome> {
    const fact = record.fact
    if (fact.kind !== 'review') throw new Error('appendReview only appends review facts.')
    const sameQuestion = (candidate: EvidenceRecord): candidate is EvidenceRecord & { fact: typeof fact } =>
      candidate.fact.kind === 'review' &&
      candidate.fact.by === fact.by &&
      candidate.fact.at === fact.at &&
      candidate.card?.id === record.card?.id &&
      candidate.round === record.round
    const sameTarget = (a: typeof fact.reviewTarget, b: typeof fact.reviewTarget): boolean =>
      a === undefined && b === undefined || !!a && !!b && a.repository === b.repository && a.number === b.number &&
        a.head === b.head && a.baseRef === b.baseRef && a.baseTip === b.baseTip
    let outcome: ReviewAppendOutcome = { outcome: 'added', record }
    await this.store.merge(project, 'evidence', [{ type: 'evidence', record }], (line, here, added) => {
      assertClaim?.()
      if (line.type !== 'evidence') return 'refused'
      const existing = [...here, ...added].flatMap((one) => (one.type === 'evidence' && sameQuestion(one.record) ? [one.record] : []))
      const matching = existing.find((one) => one.fact.verdict === fact.verdict && sameTarget(one.fact.reviewTarget, fact.reviewTarget))
      if (matching) {
        outcome = { outcome: 'duplicate', record: matching }
        return 'duplicate'
      }
      if (existing.length > 0) {
        outcome = { outcome: 'conflict' }
        return 'refused'
      }
      return 'add'
    })
    if (outcome.outcome === 'added' && record.card) this.announce(record.card.board)
    return outcome
  }

  /**
   * Records what a trigger firing observed on the forge as evidence of its
   * Goal (phase 8): for a pull-request fact, the pull request at the head the
   * desk read, open. Issue, comment and schedule facts are source input, not
   * evidence, and record nothing. Idempotent on `(firing, part)` through the
   * store's compare-and-merge: a recovery that observes the same part again
   * gets the existing fact's id back, and a different fact under the same
   * firing and part is refused with both kept as they were — never a second
   * record, never a rewritten one. Answers the fact ids, in part order.
   */
  async observeTrigger(firing: string, goal: string, fact: TriggerFact): Promise<readonly string[]> {
    if (fact.source !== 'pull-request' || fact.head === null || fact.repository === null) return []
    const number = Number(fact.subject)
    if (!Number.isSafeInteger(number) || number < 1) throw new Error('This pull request’s number cannot be recorded.')
    const record: EvidenceRecord = {
      id: mintId(),
      fact: { kind: 'pr', number, head: fact.head, state: 'open', url: fact.url },
      card: null,
      checkout: null,
      seat: null,
      round: null,
      observedAt: this.#now(),
      intake: { firing, part: 'pr', goal },
    }
    const same = (one: EvidenceRecord): boolean => JSON.stringify(one.fact) === JSON.stringify(record.fact) && one.intake?.goal === goal
    const outcome: { id: string | null; conflict: boolean } = { id: null, conflict: false }
    await this.store.merge(fact.project, 'evidence', [{ type: 'evidence', record }], (line, here, added) => {
      if (line.type !== 'evidence') return 'refused'
      const existing = [...here, ...added].flatMap((one) =>
        one.type === 'evidence' && one.record.intake?.firing === firing && one.record.intake.part === 'pr' ? [one.record] : [])
      if (existing.length === 0) {
        outcome.id = record.id
        return 'add'
      }
      const match = existing.find(same)
      if (match) {
        outcome.id = match.id
        return 'duplicate'
      }
      outcome.conflict = true
      return 'refused'
    })
    if (outcome.conflict || outcome.id === null) {
      throw new Error('This firing already recorded a different pull request fact. Both are kept; nothing was rewritten.')
    }
    this.announce(goal)
    return [outcome.id]
  }

  /** A nonempty, head-bound aggregate observed by the owned PR watcher. One fact per published head. */
  async observeLeadCi(project: string, goal: string, key: string, head: string): Promise<void> {
    const firing = createHash('sha256').update(JSON.stringify(['lead-ci', goal, key, head])).digest('hex')
    const record: EvidenceRecord = { id: mintId(), fact: { kind: 'ci', at: head as import('@harnessdesk/protocol').Sha,
      checks: [{ name: 'CI passed', state: 'passed', url: null }] }, card: null, checkout: null, seat: null, round: null,
      observedAt: this.#now(), intake: { firing, part: 'ci', goal } }
    await this.store.merge(project, 'evidence', [{ type: 'evidence', record }], (_line, here, added) =>
      [...here, ...added].some(one => one.type === 'evidence' && one.record.intake?.firing === firing && one.record.intake.part === 'ci') ? 'duplicate' : 'add')
    this.announce(goal)
  }

  /** Tells every window a room's evidence moved. Never throws: a fact is kept whether or not a window hears of it. */
  announce(room: string): void {
    void this.board(room).then(
      (evidence) => this.#port.push({ method: 'evidence/changed', params: { room, evidence } }),
      (error: unknown) =>
        this.#port.log("a room's evidence could not be read to tell the windows", {
          room,
          error: error instanceof Error ? error.message : String(error),
        }),
    )
  }

  /** A board read's stamp: now, and always later than the last one. */
  #nextStamp(): number {
    this.#lastStamp = Math.max(this.#now(), this.#lastStamp + 1)
    return this.#lastStamp
  }

  /**
   * A card was finished. While its holder's checkout is still known, the
   * desk looks at the branch once more, right away, so the diff it left shows
   * without waiting for a board to next be opened. Where the checkout stood
   * at this same moment is recorded separately, durably, on the card itself
   * (`Team#captureStop` — every way a claim clears, not only a finish) and is
   * what bounds every later look once the card is no longer held
   * (`Intent.until`, `#lookAround`). Completion waits for that stop before
   * this callback, whose retained claim still names the holder's checkout.
   * Tells every window when this look recorded something. Never
   * awaited by the board.
   */
  settled(room: string, intent: Intent): void {
    if (this.#closed || intent.state !== 'done' || !intent.claim) return
    const cwd = this.#port.cwdOf(intent.claim.runtime, intent.claim.sessionId)
    const board = this.#port.board(room)
    if (!cwd || !board) return
    const kept = this.seats.latestKeptOf(intent.claim.runtime, intent.claim.sessionId)
    const seat = kept?.id ?? null
    const since = cardStart(intent.claim.head, null, kept?.checkout.head)
    const upstream = intent.claim.upstream
    const sinceDirtyPaths = intent.claim.dirtyPaths
    const stopped = board.intents.find((one) => one.id === intent.id && one.state === 'done' && !one.claim)
    const work = (async () => {
      const look: Look = {
        room, card: intent.id, project: await projectOf(board.cwd ?? board.root, board.root), cwd, seat, since,
        ...(stopped?.until != null ? { until: stopped.until } : {}),
        ...(stopped?.untilBranch !== undefined ? { untilBranch: stopped.untilBranch } : {}),
        ...(upstream !== undefined ? { upstream } : {}),
        ...(sinceDirtyPaths !== undefined ? { sinceDirtyPaths } : {}),
      }
      if (await this.observer.observe(look)) this.announce(room)
    })()
    this.#trackLook(work)
    let pending = this.#settling.get(room)
    if (!pending) {
      pending = new Set()
      this.#settling.set(room, pending)
    }
    pending.add(work)
    void work.finally(() => {
      pending!.delete(work)
      if (pending!.size === 0) this.#settling.delete(room)
    }).catch(() => undefined)
    void work.catch((error: unknown) =>
      this.#port.log('a finished card could not be looked at', {
        room,
        card: intent.id,
        error: error instanceof Error ? error.message : String(error),
      }),
    )
  }

  /** Waits for the diff observations already started by completed cards. */
  async settledDiffsFor(room: string): Promise<void> {
    await Promise.allSettled(this.#settling.get(room) ?? [])
  }

  /** Drains evidence work already attached to one board; it never starts a look or check. */
  async settledFor(room: string): Promise<void> {
    await this.seats.settled()
    await Promise.all([...(this.#settling.get(room) ?? [])])
    await this.checks.settledFor(room)
    await Promise.all([...(this.#flowChecking.get(room) ?? [])])
    await this.store.flush()
  }

  /** A Flow's own branch look bypasses the board's throttle and leaves its diff alone. */
  async lookForPullRequest(room: string, subject: FlowSubject, current: () => boolean): Promise<void> {
    const board = this.#port.board(room)
    const { cwd, branch } = subject.checkout
    if (this.#closed || !board || branch === null) return
    const work = (async () => {
      const project = await projectOf(board.cwd ?? board.root, board.root)
      const recorded = await this.observer.observe({
        room, card: subject.card, project, cwd, seat: null, skipDiff: true,
        pullRequestWait: { branch, current: () => !this.#closed && current() },
      })
      if (recorded) this.announce(room)
    })()
    this.#trackLook(work)
    await work
  }

  /**
   * On a board read, the cards due another look — each at most once every few
   * minutes — are looked at in the background, one at a time: a claimed card in
   * its holder's checkout, a settled one where its latest fact was observed.
   * A card with neither is not looked at, since there is nowhere to look. A
   * settled card's diff is bounded to where it stopped (`until`, below); a
   * claimed one is measured all the way to its checkout's HEAD.
   */
  #lookAround(room: string, board: TeamState, project: string, records: RoomRecords | undefined): void {
    if (this.#closed) return
    const looks: Look[] = []
    for (const intent of board.intents) {
      const holder =
        intent.state === 'claimed' && intent.claim ? this.#port.cwdOf(intent.claim.runtime, intent.claim.sessionId) : null
      // Where this desk last observed it: a fact a backup brought never says where to look.
      const last = records?.lastCheckout.get(intent.id)
      const cwd = holder ?? last?.checkout?.cwd ?? null
      if (!cwd || !this.observer.take(room, intent.id)) continue
      const seat = holder && intent.claim ? (this.seats.latestKeptOf(intent.claim.runtime, intent.claim.sessionId)?.id ?? null) : null
      /* Where the card's work began: its claim's own start while it is held;
         once it is not, the start its last diff was measured from — else the
         Seat this desk last saw on it. */
      const lastDiff = records?.lastDiff.get(intent.id)
      const began = seat ?? (last?.seat ?? null)
      const since = cardStart(holder ? intent.claim?.head : null, lastDiff?.fact.kind === 'diff' ? lastDiff.fact.from : null,
        began ? this.seats.byId(began)?.checkout.head : null)
      /*
       * A card no longer held has stopped, and a stopped card's diff is
       * bounded to where its own checkout stood at that moment — `until` —
       * never to HEAD as the checkout stands now: HEAD keeps moving as a
       * later card commits on a checkout this one shared, and a finished
       * card's own diff must not (issue #1035). That bound is `Intent.until`:
       * recorded durably, host-side, the moment the card's claim actually
       * cleared, by the one choke point every way a claim clears goes through
       * (`Team#captureStop`, or the Goal wrap's own equivalent) — never
       * derived here from a fact this desk happened to observe, since a fact
       * observed late, or never, is not where the card stopped.
       *
       * A stopped card with no recorded `until` — one that stopped before
       * this existed, or whose stop could not be read at the time — is never
       * diffed unbounded to make up for that: it keeps whatever its last
       * diff already showed, or none at all if it never had one. Recomputing
       * it against today's HEAD, once, the first time it was ever looked at
       * without a bound, was #1035 made permanent — a card diffed unbounded
       * exactly once and then, having a diff fact at last, bounded to that
       * one wrong reading forever after. So this only ever diffs a stopped
       * card when `until` is actually known.
       *
       * A card still held (`holder` set) gets no bound, and is measured to
       * HEAD, because its own work is still landing there. Uncommitted work
       * a card leaves behind at the moment it stops is not part of any diff
       * fact, exactly as it never was: `diffOf` reads committed history
       * only. If a later card, sharing this checkout, commits it, the commit
       * lands after `until` and inside that later card's own
       * `since..until` — it is credited there, to whichever window the desk
       * can actually bound.
       */
      const until = holder ? null : (intent.until ?? null)
      const skipDiff = !holder && until === null
      const upstream = intent.claim?.upstream
      looks.push({
        room, card: intent.id, project, cwd, seat, since,
        skipForge: () => this.#port.watchingPullRequest?.(room, cwd) ?? false,
        ...(until !== null ? { until } : {}),
        ...(!holder && intent.untilBranch !== undefined ? { untilBranch: intent.untilBranch } : {}),
        ...(skipDiff ? { skipDiff: true } : {}),
        ...(upstream !== undefined ? { upstream } : {}),
      })
    }
    if (looks.length === 0) return
    const work = (async () => {
      let recorded = false
      for (const look of looks) {
        // Closing waits for the look under way, never for the rest of its batch.
        if (this.#closed) break
        try {
          recorded = (await this.observer.observe(look)) || recorded
        } catch (error) {
          this.#port.log('a card could not be looked at', {
            room,
            card: look.card,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
      if (recorded) this.announce(room)
    })()
    this.#trackLook(work)
  }

  /** Every background look must finish before the store is flushed for quit. */
  #trackLook(work: Promise<void>): void {
    this.#looks.add(work)
    void work.finally(() => this.#looks.delete(work)).catch(() => undefined)
  }

  /**
   * A flow's check step, run as the flow engine always runs one — its command
   * was shown verbatim in the flow's dry run and named in its start dialog
   * before anything was seated — and, when it is for a card, recorded as that
   * card's check evidence, bound to the commit it started at, in its round.
   * The flow's runner keeps no output and does not tell a timeout from a
   * command that never started; phase 6 moves flows onto `run.ts`.
   */
  async flowCheck(
    command: string,
    where: {
      readonly cwd: string
      readonly timeoutSec: number
      readonly card?: { readonly room: string; readonly intent: number; readonly name: string; readonly round: number }
    },
    run: (command: string, where: Parameters<typeof runCommand>[1]) => Promise<{ readonly status: number | null }>,
  ): Promise<{ readonly status: number | null }> {
    const card = where.card
    const revision = card ? await revisionOf(where.cwd) : null
    const result = await run(command, {
      cwd: where.cwd, timeoutSec: where.timeoutSec, processDir: this.#checkProcessDir,
      flowAdvisory: false,
      ...(card ? { processOwner: { board: card.room, card: card.intent } } : {}),
    })
    const board = card ? this.#port.board(card.room) : null
    if (!card || !revision || !board) return result
    const project = await projectOf(board.cwd ?? board.root, board.root)
    await this.store
      .append(project, 'evidence', [
        {
          type: 'evidence',
          record: {
            id: mintId(),
            fact: {
              kind: 'check',
              name: card.name,
              run: command,
              exit: result.status,
              timedOut: result.status === null,
              at: revision.head,
              dirty: revision.dirty,
              tail: '',
            },
            card: { board: card.room, id: card.intent },
            checkout: { cwd: where.cwd, branch: revision.branch },
            seat: null,
            round: card.round,
            observedAt: this.#now(),
            posted: null,
          },
        },
      ])
      .then(
        () => this.announce(card.room),
        (error: unknown) =>
          this.#port.log("a flow check's result could not be recorded", {
            room: card.room,
            card: card.intent,
            error: error instanceof Error ? error.message : String(error),
          }),
      )
    return result
  }

  /**
   * The v2 flow check path: runs through the same bounded `runCommand` a
   * person's own check uses, and — unlike the legacy `flowCheck` above —
   * awaits its evidence append before answering, so a card is never marked
   * done on an unsaved fact. One append, never two: the caller consumes
   * `FlowCheckResult` directly rather than the compatibility `{status}` the
   * legacy path still returns.
   */
  async runFlowCheck(
    command: string,
    where: { readonly cwd: string; readonly timeoutSec: number; readonly flowContext?: string; readonly signal?: AbortSignal; readonly onStarted?: () => void },
    card: { readonly goal: string; readonly card: number; readonly name: string; readonly round: number; readonly advisory?: true },
  ): Promise<{ readonly result: CommandRun; readonly evidence: string | null; readonly problem: string | null }> {
    this.assertFlowCheckCleanup(card.goal, card.card)
    const busy = this.running.start(card.goal, card.card, card.name, this.#now())
    if (busy) throw new Error(`${busy.name} is running on #${card.card}, and one check runs on a card at a time.`)
    const pending = this.#flowChecking.get(card.goal) ?? new Set<Promise<unknown>>()
    this.#flowChecking.set(card.goal, pending)
    const work = this.#runFlowCheck(command, where, card).finally(() => {
      this.running.end(card.goal, card.card)
      pending.delete(work)
      if (pending.size === 0) this.#flowChecking.delete(card.goal)
      this.announce(card.goal)
    })
    pending.add(work)
    this.announce(card.goal)
    return work
  }

  async #runFlowCheck(
    command: string,
    where: Parameters<EvidencePlane['runFlowCheck']>[1],
    card: Parameters<EvidencePlane['runFlowCheck']>[2],
  ): Promise<{ readonly result: CommandRun; readonly evidence: string | null; readonly problem: string | null }> {
    const revision = await revisionOf(where.cwd)
    const beforeMark = revision ? await headMarkOf(where.cwd, revision.branch) : null
    const before = revision ? await headOf(where.cwd) : null
    if (revision && before === revision.head && beforeMark !== null) {
      this.running.target(card.goal, card.card, { at: revision.head, cwd: where.cwd, branch: revision.branch })
      this.announce(card.goal)
    }
    const result = await runCommand(command, {
      cwd: where.cwd, timeoutSec: where.timeoutSec, processDir: this.#checkProcessDir,
      processOwner: { board: card.goal, card: card.card },
      flowAdvisory: card.advisory === true,
      ...(where.onStarted ? { onStarted: where.onStarted } : {}),
      ...(where.flowContext !== undefined ? { flowContext: where.flowContext } : {}),
      ...(where.signal ? { signal: where.signal } : {}),
    })
    if (!revision) return { result, evidence: null, problem: null }
    const after = await headOf(where.cwd)
    const afterMark = await headMarkOf(where.cwd, revision.branch)
    const counted = before === revision.head && after === revision.head && beforeMark !== null && afterMark === beforeMark
    let movement = ''
    if (!counted) {
      if (beforeMark === null || afterMark === null) movement = 'Not counted: HEAD continuity could not be observed while this check ran.'
      else if (after === revision.head) movement = `Not counted: HEAD moved away from ${revision.head} and returned while this check ran.`
      else if (after === null) movement = `Not counted: HEAD moved away from ${revision.head} while this check ran.`
      else movement = `Not counted: HEAD moved from ${revision.head} to ${after} while this check ran.`
    }
    const tail = (result.tail + (result.tail && movement ? '\n\n' : '') + movement).slice(-TAIL_LIMIT)
    const board = this.#port.board(card.goal)
    if (!board) return { result, evidence: null, problem: null }
    const project = await projectOf(board.cwd ?? board.root, board.root)
    const record: EvidenceRecord = {
      id: mintId(),
      fact: {
        kind: 'check', name: card.name, run: command, exit: result.exit, timedOut: result.timedOut, at: revision.head,
        ...(!counted ? { counted: false } : {}),
        // A Seat's `run_check`: shown on its card, never a rule's evidence (#1082).
        ...(card.advisory ? { counted: false, advisory: true as const } : {}),
        dirty: revision.dirty, tail,
      },
      card: { board: card.goal, id: card.card },
      checkout: { cwd: where.cwd, branch: revision.branch },
      seat: null,
      round: card.round,
      observedAt: this.#now(),
      posted: null,
    }
    try {
      await this.store.append(project, 'evidence', [{ type: 'evidence', record }])
    } catch (error) {
      this.#port.log("a flow check's result could not be recorded", {
        goal: card.goal, card: card.card, error: error instanceof Error ? error.message : String(error),
      })
      return { result, evidence: null, problem: 'The check finished, but its evidence could not be saved. Fix storage before continuing.' }
    }
    this.announce(card.goal)
    return { result, evidence: record.id, problem: null }
  }

  /**
   * The project's checks as a chat's folder has them committed, each with whether a person approved that exact command
   * on this machine; with `commit`, as that commit has them. The same file, the same approval and the same runner as a
   * card's check (`check-runs.ts`): only who asks is different.
   */
  async chatChecks(cwd: string, commit?: string): Promise<{ readonly file: string; readonly digest: string | null; readonly checks: readonly (NamedCheck & { readonly approved: boolean })[] }> {
    const project = await repositoryRoot(cwd), head = commit === undefined ? await headOf(cwd) : (await testCommitOf(cwd, commit).catch(() => null))?.hash as Awaited<ReturnType<typeof headOf>> ?? null
    if (project === null || head === null) return { file: '', digest: null, checks: [] }
    const read = await readChecksAt(await canonical(cwd), head)
    if (read.digest === null) return { file: read.file, digest: null, checks: [] }
    const scope = { project, incarnation: await incarnationOf(project), digest: read.digest }
    // Only the project's own commit says which approvals still hold: reading another one (a test of an older commit, a
    // branch in a checkout of its own) drops none of them.
    if (await headOf(project) === head) await this.seen.reconcile(scope, read.checks.map(one => one.name))
    return { file: read.file, digest: read.digest, checks: await Promise.all(read.checks.map(async one => ({ ...one, approved: await this.seen.approved(scope, one) }))) }
  }

  /** The person's answer to one check's question, or the question itself: `CheckUnseenError` with the command as it would run. */
  async approveChatCheck(cwd: string, name: string, answer: { readonly seen?: string; readonly digest?: string; readonly folder?: string }): Promise<void> {
    const { file, digest, checks } = await this.chatChecks(cwd), check = checks.find(one => one.name === name)
    if (!check || digest === null) throw new Error(`This project has no check called “${name}”.`)
    if (check.approved) return
    const project = (await repositoryRoot(cwd))!, scope = { project, incarnation: await incarnationOf(project), digest }
    const { approved: _approved, ...named } = check
    // Two projects can hold the same checks file: the answer is for the folder the question named.
    if (answer.seen !== check.run || answer.digest !== digest || answer.folder !== cwd) {
      throw new CheckUnseenError(`${name} runs a command this machine has not approved as it is written now, so it has not run.`,
        { check: named, previous: await this.seen.previous(scope, name, check.run), cwd, file, digest })
    }
    await this.seen.approve(scope, check)
  }

  /** Runs an approved check for a piece of the Lead's work. One runs for a piece of work at a time; the desk's close stops it. */
  runChatCheck(check: { readonly run: string; readonly timeout: number }, cwd: string, work: number, signal: AbortSignal): Promise<CommandRun> {
    return runCommand(check.run, { cwd, timeoutSec: check.timeout, signal, processDir: this.#checkProcessDir, processOwner: { board: 'lead-work', card: work } })
  }

  /** A retry preview and its redemption both refuse a card's unresolved recorded cleanup. */
  assertFlowCheckCleanup(goal: string, card: number): void {
    assertCheckCleanup(this.#checkProcessDir, { board: goal, card })
  }

  /**
   * Every project's store, for a backup: each line this build can read, as it
   * is written, and how many it could not — left out, and counted, so an
   * export says it is not whole. Never the commands this machine approved
   * (`seen.ts`), nor its key. A file that cannot be read is told to `missing`
   * and left out: one project never costs the others their backup.
   */
  async backup(missing: Missing = () => {}): Promise<NonNullable<BackupFile['evidence']>> {
    const out: { project: string; seats: unknown[]; facts: unknown[]; unreadable: number }[] = []
    const said = (file: string, error: unknown): string =>
      error === undefined ? `${file} is damaged.` : new HomeFileReadError(file, error).shortMessage
    const projects = await this.store.projects((label, error) =>
      missing(`Records of seats and work evidence for ${label}`, said('project.json', error)))
    for (const project of projects) {
      const written = (line: StoredLine): unknown => ({ v: LINE_VERSION, ...line })
      const read = async (file: 'seats' | 'evidence', what: string) => this.store.read(project, file).catch((error: unknown) => {
        missing(`${what} for ${basename(project)}`, said(`${file}.ndjson`, error))
        return null
      })
      const seats = await read('seats', 'Records of seats')
      const facts = await read('evidence', 'Work evidence')
      if (!seats && !facts) continue
      // A turn that ended says everything its beginning did, so only the ending travels.
      const ended = new Set((seats?.lines ?? []).flatMap((line) => line.type === 'seat-turn' && line.turn.endedAt !== null ? [`${line.turn.seat}\0${line.turn.turn}`] : []))
      out.push({
        project,
        seats: (seats?.lines ?? []).filter((line) => !(line.type === 'seat-turn' && line.turn.endedAt === null && ended.has(`${line.turn.seat}\0${line.turn.turn}`))).map(written),
        facts: (facts?.lines ?? []).map(written),
        unreadable: (seats?.skipped ?? 0) + (facts?.skipped ?? 0),
      })
    }
    return out
  }

  /**
   * Adds a backup's records to this desk's stores, and counts what became of
   * each. Additive, as every restore is, and **what this desk wrote wins**:
   *
   * - Every line is read by the one rule the store reads with (`lineOf`, where
   *   it is going), and past `RESTORE_PROJECT_LIMIT` projects or
   *   `RESTORE_LINE_LIMIT` lines, or a line over `LINE_LIMIT`, nothing is read.
   * - A record already here, by id, is a duplicate, and left as it is.
   * - A restored record is marked `restored`, and stays history: a restored
   *   fact stands as unknown until the desk observes the question itself, and
   *   never makes a card *Ready*; a restored Seat never says which Agent a
   *   conversation here is (`seatedAs` reads only Seats this desk kept).
   * - A Seat is refused for a conversation this desk already keeps a Seat for.
   * - A closing is admitted only for a Seat opened in the same entry of the
   *   same backup and restored beside it: a backup can never close a Seat this
   *   desk kept.
   *
   * Each file is read, judged and appended as one queued step of the store's
   * (`merge`), so two restores at once cannot both add a record. One line, or
   * one project, that cannot be restored never stops the rest.
   */
  async restore(entries: unknown): Promise<{
    readonly restored: number
    readonly duplicate: number
    readonly refused: number
    readonly failed: number
  }> {
    const count = { restored: 0, duplicate: 0, refused: 0, failed: 0 }
    const at = this.#now()
    let budget = RESTORE_LINE_LIMIT
    const list = Array.isArray(entries) ? entries : []
    for (const [index, entry] of list.entries()) {
      const one = (entry ?? {}) as { project?: unknown; seats?: unknown; facts?: unknown }
      const seats = Array.isArray(one.seats) ? one.seats : []
      const facts = Array.isArray(one.facts) ? one.facts : []
      const project = one.project
      if (
        index >= RESTORE_PROJECT_LIMIT ||
        typeof project !== 'string' ||
        !isAbsolute(project) ||
        normalize(project) !== project ||
        project.length > 4_096
      ) {
        count.refused += seats.length + facts.length
        continue
      }
      // The openings this entry brings: a closing is admitted beside its own opening, and no other.
      const opened = new Set<string>()
      for (const [file, raw] of [['seats', seats], ['evidence', facts]] as const) {
        const lines: StoredLine[] = []
        for (const value of raw) {
          if (budget <= 0) {
            count.refused += 1
            continue
          }
          budget -= 1
          const line = readRestored(value, { file, project })
          if (!line) {
            count.refused += 1
            continue
          }
          if (line.type === 'seat') opened.add(line.record.id)
          lines.push(markRestored(line, at))
        }
        try {
          const merged = await this.store.merge(project, file, lines, admitRestored(opened))
          count.restored += merged.added
          count.duplicate += merged.duplicate
          count.refused += merged.refused
        } catch (error) {
          if (error instanceof EvidenceMergeError) {
            count.restored += error.count.added
            count.duplicate += error.count.duplicate
            count.refused += error.count.refused
            count.failed += error.count.failed
          } else {
            count.failed += lines.length
          }
          this.#port.log("a project's records from a backup could not be restored", {
            project,
            file,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
    }
    if (count.refused > 0 || count.failed > 0) this.#port.log('a backup was restored in part', { ...count })
    if (count.restored > 0) await this.seats.load()
    return count
  }


  /**
   * The desk is closing: no new looks start, running checks are stopped, and
   * every look and Seat settles before the store flush. Looks come first so
   * none can append to the evidence folder after that flush (#1141). The wait
   * for looks is bounded (`LOOK_DRAIN_MS`). Past it, the quit goes on and says
   * so once, and whatever is still running may land late, which only a hung
   * git or `gh` can cause.
   */
  async close(): Promise<void> {
    this.#closed = true
    await this.checks.stop()
    if (this.#looks.size > 0) {
      let deadline: ReturnType<typeof setTimeout> | undefined
      const late = await Promise.race([
        Promise.allSettled([...this.#looks]).then(() => false),
        new Promise<boolean>((resolve) => { deadline = setTimeout(() => resolve(true), this.#lookDrainMs) }),
      ])
      clearTimeout(deadline)
      if (late) this.#port.log('some card looks were still running when the desk closed', { looks: this.#looks.size })
    }
    await this.seats.settled()
    // A write that failed was refused to its caller already; the quit says so again, where it is read.
    await this.store.flush().catch((error: unknown) =>
      this.#port.log('some evidence records could not be written before the desk closed', {
        error: error instanceof Error ? error.message : String(error),
      }),
    )
  }
}

/** The most projects, and lines across them, one restore reads; the rest are refused and counted. */
export const RESTORE_PROJECT_LIMIT = 200
export const RESTORE_LINE_LIMIT = 100_000

/** A backup's line, read by the store's own rule for where it is going — and refused whole when it is over the line limit. */
const readRestored = (value: unknown, where: { readonly file: StoreFile; readonly project: string }): StoredLine | null => {
  let size: number
  try {
    size = Buffer.byteLength(JSON.stringify(value) ?? '')
  } catch {
    return null
  }
  return size > LINE_LIMIT ? null : lineOf(value, where)
}

/** A restored line carries when it came, or keeps the mark it came with: it was never observed here. */
const markRestored = (line: StoredLine, at: number): StoredLine => {
  if (line.type === 'seat') return { type: 'seat', record: { ...line.record, restored: line.record.restored ?? { at } } }
  if (line.type === 'evidence') return { type: 'evidence', record: { ...line.record, restored: line.record.restored ?? { at } } }
  return line
}

/** What a backup may add to a file here: nothing already here, no Seat for a conversation this desk seated, no closing but its own. */
const admitRestored =
  (opened: ReadonlySet<string>): Admit =>
  (line, here, added) => {
    const all = [...here, ...added]
    if (all.some((one) => idOfLine(one) === idOfLine(line))) return 'duplicate'
    if (line.type === 'seat') {
      const { runtime, sessionId } = line.record.session
      const kept = here.some(
        (one) =>
          one.type === 'seat' &&
          !one.record.restored &&
          one.record.session.runtime === runtime &&
          one.record.session.sessionId === sessionId,
      )
      return kept ? 'refused' : 'add'
    }
    // A consult link comes only beside the opening of the Seat that asked, and a turn beside the Seat that ran it.
    if (line.type === 'seat-consult') return opened.has(line.consult.seat) ? 'add' : 'refused'
    if (line.type === 'seat-turn') return opened.has(line.turn.seat) ? 'add' : 'refused'
    if (line.type === 'seat-closed') {
      if (!opened.has(line.closing.seat)) return 'refused'
      const opening = all.find((one) => one.type === 'seat' && one.record.id === line.closing.seat)
      return opening?.type === 'seat' && opening.record.restored ? 'add' : 'refused'
    }
    return 'add'
  }
