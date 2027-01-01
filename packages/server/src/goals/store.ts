import { isSeatRan, parseClientMessage, sessionKey } from '@harnessdesk/protocol'
import { createHash, randomUUID } from 'node:crypto'
import { open, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type { Goal, GoalBoard, GoalCitation, GoalId, GoalMemoryIndex, GoalReceipt, Lane, Plan, SeatId } from '@harnessdesk/protocol'

import { changedClaims, checkoutRetirements, checkoutWorkKey, retainedWorkExpired, validCheckoutRetirements, type CheckoutRetirements } from '../card-claims.js'
import { compareClaimCheckouts } from '../claim-checkouts.js'
import { evidenceRecordOf } from '../evidence/records.js'
import type { RememberedMember } from './migration.js'
import type { GoalOperation } from './operations.js'
import { syncDirectory } from '../directory-sync.js'

export interface GoalDocument {
  readonly version: 1
  readonly lastSeenAt?: number
  readonly readyAt?: number
  readonly restored?: { readonly at: number }
  readonly goal: Goal
  readonly board: GoalBoard
  /** Former ownership superseded by claims this Goal durably saved. Host-only. */
  readonly retiredWork?: CheckoutRetirements
  readonly legacy?: {
    readonly source: string
    readonly plans: readonly Plan[]
    readonly nicknames: Readonly<Record<string, string>>
    readonly roster: Readonly<Record<string, RememberedMember>>
    readonly sourceSha256: string
    readonly seatLocations: Readonly<Record<SeatId, 'remembered' | 'inferred'>>
  }
  readonly citations: readonly GoalCitation[]
  /**
   * Phase 12's citation archive references and citation-created dependency
   * markers. Optional: missing means legacy, never corrupted, and a document
   * with citations but no `memory` simply has nothing retained for any of
   * them yet.
   */
  readonly memory?: GoalMemoryIndex
  readonly receipt: GoalReceipt | null
  readonly operation: GoalOperation | null
  /**
   * The front-door run this existing empty Goal was reserved for, written in
   * the same save that advanced its revision. Absent on every other Goal.
   * It stays after an uncertain start: that run's recovery finds it here.
   */
  readonly flowReservation?: { readonly run: string; readonly operation: string }
}

/** A restored Goal is inert history: its bytes survive, its executable journal does not. */
export function restoredGoal(document: GoalDocument, at: number): GoalDocument {
  const { retiredWork: _local, ...history } = structuredClone(document)
  return { ...history, restored: { at }, operation: null }
}

/** Imported lanes describe retained history but confer no local port, Seat or profile authority. */
export function restoredLane(lane: Lane): Lane {
  return { ...structuredClone(lane), state: 'released', seat: null, browserProfile: null }
}

export const GOAL_DOCUMENT_LIMIT = 8 * 1024 * 1024

/** Human-readable encoded names where possible; collision-resistant names for long historical ids. */
/** The Runs a Goal belongs to: the one that made it, and one that reserved it to continue in. */
const runsOf = (document: GoalDocument): readonly string[] =>
  [...(document.goal.origin.kind === 'flow' ? [document.goal.origin.run] : []), ...(document.flowReservation ? [document.flowReservation.run] : [])]

export const goalFile = (id: string): string => {
  if (!id || id.length > 4096) {
    throw new Error('This Goal id cannot be stored under the current file naming rule. The original file was kept.')
  }
  const encoded = `${encodeURIComponent(id)}.json`
  if (encoded === 'index.json') {
    throw new Error('This Goal id cannot be stored under the current file naming rule. The original file was kept.')
  }
  return Buffer.byteLength(encoded) <= 255
    ? encoded
    : `h-${createHash('sha256').update(id).digest('hex')}.json`
}

export { syncDirectory }

/** A rename may already have landed when its directory sync fails. The caller must stop writing. */
export async function atomicJson(file: string, value: unknown): Promise<void> {
  const text = JSON.stringify(value)
  if (Buffer.byteLength(text) > GOAL_DOCUMENT_LIMIT) {
    throw new Error('This Goal document is larger than 8 MiB. Nothing was written.')
  }
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    const handle = await open(temporary, 'wx', 0o600)
    try {
      await handle.writeFile(text)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporary, file)
    await syncDirectory(dirname(file))
  } finally {
    await rm(temporary, { force: true })
  }
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((one) => typeof one === 'string')

const sha = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)

/** Shared with `memory/plane.ts`, which reads a retained snapshot's own citation back through the same rule this store already applies to `GoalDocument.citations`. */
export const citationOf = (value: unknown): value is GoalCitation =>
  object(value) && typeof value.goal === 'string' && typeof value.receipt === 'string' &&
  typeof value.project === 'string' && typeof value.path === 'string' && sha(value.at)

/** Shared with `memory/plane.ts`: a retained snapshot's own receipt is read back exactly as strictly as this store already reads a wrapped Goal's. */
export const receiptOf = (value: unknown, goal: string, id: unknown): value is GoalReceipt => {
  if (!object(value) || value.version !== 1 || value.goal !== goal || value.id !== id ||
    typeof value.id !== 'string' || typeof value.sentence !== 'string' ||
    !Number.isFinite(value.wrappedAt) || typeof value.summary !== 'string' ||
    !Array.isArray(value.cards) || !strings(value.seats) || !strings(value.evidence) ||
    !Array.isArray(value.answers) || !Array.isArray(value.lanes) ||
    !Array.isArray(value.revisions) || !Array.isArray(value.citations) || !strings(value.gaps)) return false
  if (!value.cards.every((card) => object(card) && Number.isSafeInteger(card.id) && Number(card.id) > 0 &&
    ['finished', 'dropped'].includes(String(card.resolution)) && (card.reason === null || typeof card.reason === 'string') &&
    (card.notKept === undefined || (card.notKept === true && card.resolution === 'dropped')) &&
    (card.title === undefined || typeof card.title === 'string') && (card.seat === undefined || typeof card.seat === 'string'))) return false
  if (!value.answers.every((answer) => object(answer) && typeof answer.seat === 'string' &&
    object(answer.session) && typeof answer.session.runtime === 'string' && typeof answer.session.sessionId === 'string' &&
    (answer.turn === null || typeof answer.turn === 'string') && typeof answer.text === 'string' &&
    typeof answer.partial === 'boolean' && (answer.stopReason === null || typeof answer.stopReason === 'string'))) return false
  // Both optional: a receipt wrapped before either field existed has neither.
  if (value.members !== undefined && (!Array.isArray(value.members) || !value.members.every((member) =>
    object(member) && typeof member.seat === 'string' &&
    (member.agent === null || typeof member.agent === 'string') && typeof member.seatLabel === 'string' &&
    (member.name === undefined || typeof member.name === 'string') &&
    (member.model === undefined || member.model === null || typeof member.model === 'string') &&
    (member.ran === undefined || isSeatRan(member.ran)) &&
    (member.role === undefined || member.role === null || typeof member.role === 'string') &&
    (member.session === undefined || (object(member.session) && typeof member.session.runtime === 'string' && member.session.runtime.length > 0 &&
      typeof member.session.sessionId === 'string' && member.session.sessionId.length > 0))))) return false
  if (value.evidenceSeats !== undefined && (!Array.isArray(value.evidenceSeats) || !value.evidenceSeats.every((ref) =>
    object(ref) && typeof ref.id === 'string' && (ref.seat === null || typeof ref.seat === 'string') &&
    (ref.seatLabel === undefined || ref.seatLabel === null || typeof ref.seatLabel === 'string')))) return false
  if (!value.lanes.every((lane) => object(lane) && typeof lane.lane === 'string' && typeof lane.cwd === 'string' &&
    (lane.dirty === null || typeof lane.dirty === 'boolean') && lane.retained === true)) return false
  if (value.kept !== undefined && (!Array.isArray(value.kept) || !value.kept.every((one) => object(one) &&
    ['branch', 'worktree'].includes(String(one.what)) && strings(one.names) && typeof one.why === 'string' &&
    (one.seats === undefined || strings(one.seats)) && (one.todo === undefined || typeof one.todo === 'string')))) return false
  if (!value.revisions.every((revision) => object(revision) && typeof revision.cwd === 'string' &&
    (revision.head === null || sha(revision.head)) && (revision.dirty === null || typeof revision.dirty === 'boolean'))) return false
  if (value.runs !== undefined && (!Array.isArray(value.runs) || !value.runs.every(run => {
    if (!object(run) || typeof run.run !== 'string' || !run.run || typeof run.attended !== 'boolean') return false
    if (run.overrides === undefined) return true
    if (!object(run.overrides)) return false
    try { parseClientMessage({ id: 1, method: 'flow/preview', params: { root: '', source: '', seats: run.overrides } }); return true } catch { return false }
  }))) return false
  if (!value.citations.every(citationOf)) return false
  return value.findings === undefined || findingReceiptOf(value.findings)
}

const archiveKeyOf = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

/** Phase 12's optional `memory` field: archive references and citation-created dependency markers, read no more leniently than anything else here. */
export const memoryIndexOf = (value: unknown): value is GoalMemoryIndex =>
  object(value) &&
  Array.isArray(value.citations) &&
  value.citations.every((one) => object(one) && citationOf(one.citation) && archiveKeyOf(one.archive)) &&
  Array.isArray(value.satisfiedCitationSources) &&
  value.satisfiedCitationSources.every((one) => object(one) && typeof one.goal === 'string' && typeof one.receipt === 'string')

/** A wrap's frozen findings: their event ids and the views they folded to. Shape only; the views are the host's own. */
const findingReceiptOf = (value: unknown): boolean =>
  object(value) && value.version === 1 && strings(value.evidence) && Array.isArray(value.findings) &&
  value.findings.every((view) => object(view) && typeof view.id === 'string' && object(view.origin) && object(view.lifecycle) &&
    typeof view.ownerGoal === 'string' && strings(view.evidence)) &&
  Array.isArray(value.overrides) && value.overrides.every((override) => object(override) && override.by === 'person' &&
    typeof override.run === 'string' && strings(override.findings) && typeof override.reason === 'string')

/** Refuse a partial or newer document; do not repair it by dropping fields. */
export function documentOf(value: unknown): GoalDocument {
  const bad = (): never => { throw new Error('A Goal document cannot be read. Its original bytes were kept.') }
  if (!object(value) || value.version !== 1 || !object(value.goal) || !object(value.board)) return bad()
  if ([value.lastSeenAt, value.readyAt].some(at => at !== undefined && (typeof at !== 'number' || !Number.isFinite(at) || at < 0))) return bad()
  const goal = value.goal
  const board = value.board
  if (
    typeof goal.id !== 'string' || goal.id.length > 4096 || typeof goal.root !== 'string' || typeof goal.cwd !== 'string' ||
    typeof goal.sentence !== 'string' || !goal.sentence.trim() ||
    !['open', 'wrapping', 'wrapped'].includes(String(goal.state)) ||
    !Number.isSafeInteger(goal.revision) || Number(goal.revision) < 0 ||
    !['shared', 'isolated'].includes(String(goal.checkout)) || !strings(goal.dependsOn) ||
    !Number.isFinite(goal.createdAt) || !Number.isFinite(goal.updatedAt) ||
    !object(goal.origin) || !['person', 'legacy', 'flow', 'trigger'].includes(String(goal.origin.kind)) ||
    !(goal.receipt === null || typeof goal.receipt === 'string') ||
    !(goal.findingPublication === undefined || typeof goal.findingPublication === 'boolean') ||
    !(goal.at === undefined || (typeof goal.at === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(goal.at))) ||
    'members' in goal || 'members' in board || 'roles' in board || 'plans' in board ||
    (value.retiredWork !== undefined && !validCheckoutRetirements(value.retiredWork)) ||
    !Number.isSafeInteger(board.nextIntent) || Number(board.nextIntent) < 1 ||
    typeof board.messaging !== 'boolean' || !Array.isArray(board.intents) || !Array.isArray(board.channel) ||
    !Array.isArray(value.citations) || !value.citations.every(citationOf) ||
    (value.memory !== undefined && !memoryIndexOf(value.memory)) ||
    (value.flowReservation !== undefined && (!object(value.flowReservation) ||
      typeof value.flowReservation.run !== 'string' || !value.flowReservation.run ||
      typeof value.flowReservation.operation !== 'string' || !value.flowReservation.operation)) ||
    !('receipt' in value) || !('operation' in value)
  ) return bad()
  for (const card of board.intents) {
    if (!object(card) || !Number.isSafeInteger(card.id) || Number(card.id) < 1 ||
      typeof card.title !== 'string' || !['open', 'claimed', 'blocked', 'done', 'abandoned'].includes(String(card.state)) ||
      !strings(card.files) || !Array.isArray(card.dependsOn) ||
      !card.dependsOn.every((id) => Number.isSafeInteger(id) && id > 0) ||
      !Number.isFinite(card.createdAt) || !Number.isFinite(card.updatedAt)) return bad()
  }
  for (const entry of board.channel) {
    if (!object(entry) || typeof entry.id !== 'string' || !Number.isFinite(entry.at) ||
      !['message', 'signal', 'notice'].includes(String(entry.kind))) return bad()
    if (entry.kind === 'message' && (typeof entry.text !== 'string' || !object(entry.from) ||
      !['delivered', 'queued', 'held', 'refused', 'shown'].includes(String(entry.state)))) return bad()
  }
  if (value.receipt !== null && !receiptOf(value.receipt, String(goal.id), goal.receipt)) return bad()
  if (value.operation !== null && (!object(value.operation) || value.operation.goal !== goal.id ||
    typeof value.operation.id !== 'string' || !['assignment', 'release', 'wrap', 'carry'].includes(String(value.operation.kind)))) return bad()
  if (value.operation !== null && value.operation.kind === 'carry' &&
    (goal.state !== 'open' || typeof value.operation.source !== 'string' || typeof value.operation.receipt !== 'string' ||
      !strings(value.operation.dependsOn) || !Array.isArray(value.operation.records) ||
      !value.operation.records.every((record) => evidenceRecordOf(record) !== null))) return bad()
  if (value.operation !== null && value.operation.kind === 'wrap' &&
    (goal.state !== 'wrapping' || !sha(value.operation.stamp) ||
      !receiptOf(value.operation.receipt, String(goal.id), object(value.operation.receipt) ? value.operation.receipt.id : null))) return bad()
  if ((goal.state === 'wrapped') !== (value.receipt !== null) ||
    (value.restored === undefined && (goal.state === 'wrapping') !== (object(value.operation) && value.operation.kind === 'wrap'))) return bad()
  if (value.restored !== undefined && (!object(value.restored) || !Number.isFinite(value.restored.at))) return bad()
  goalFile(goal.id)
  return value as unknown as GoalDocument
}

export interface GoalIndex {
  readonly version: 1
  readonly noticeSeen: boolean
  readonly ids: readonly string[]
}

export function indexOf(value: unknown): GoalIndex {
  if (!object(value) || value.version !== 1 || typeof value.noticeSeen !== 'boolean' ||
    !strings(value.ids) || new Set(value.ids).size !== value.ids.length) {
    throw new Error('The Goal index cannot be read. Its original bytes were kept.')
  }
  value.ids.forEach(goalFile)
  return value as unknown as GoalIndex
}

/** The conversations a receipt keeps: where each Seat sat, and where each answer came from. */
const conversationsOf = (receipt: GoalReceipt): string[] => [
  ...(receipt.members ?? []).flatMap((one) => one.session ? [String(sessionKey(one.session.runtime, one.session.sessionId))] : []),
  ...receipt.answers.map((one) => String(sessionKey(one.session.runtime, one.session.sessionId))),
]

/** One queue for file writes. The Goal transaction queue never calls itself recursively. */
export class GoalStore {
  readonly #directory: string
  readonly #write: typeof atomicJson
  #documents = new Map<string, GoalDocument>()
  /**
   * Which conversations a wrapped Goal's receipt keeps, and so which Goals keep each one. A receipt is written once and
   * read-only after, so this is complete the moment a document is put in `#documents` — through `#hold` — and is never
   * walked: the question it answers is asked before every send.
   */
  #kept = new Map<string, Set<GoalId>>()
  #index: GoalIndex = { version: 1, noticeSeen: true, ids: [] }
  #tail: Promise<void> = Promise.resolve()
  #problem: Error | null = null
  /** Runs whose Goal a failed save may have left on disk, where the file could not be read to say: see `forRun`. */
  readonly #inDoubt = new Set<string>()

  /** This store's own machine-state directory — never a repository path — for a sibling like the memory citation archive to be placed under. */
  get directory(): string {
    return this.#directory
  }

  constructor(home: string, write: typeof atomicJson = atomicJson) {
    this.#directory = join(home, 'goals')
    this.#write = write
  }

  get problem(): string | null { return this.#problem?.message ?? null }
  get noticeSeen(): boolean { return this.#index.noticeSeen }

  async load(): Promise<void> {
    const files = await readdir(this.#directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (files === null) {
      throw new Error('The Goal store is not activated. Finish the room upgrade first.')
    }
    const index = indexOf(JSON.parse(await readFile(join(this.#directory, 'index.json'), 'utf8')))
    const documents = new Map<string, GoalDocument>()
    for (const file of files.filter((one) => one.endsWith('.json') && one !== 'index.json').sort()) {
      const path = join(this.#directory, file)
      if ((await stat(path)).size > GOAL_DOCUMENT_LIMIT) throw new Error(`Goal file ${file} is larger than 8 MiB.`)
      const document = documentOf(JSON.parse(await readFile(path, 'utf8')))
      if (goalFile(document.goal.id) !== file || documents.has(document.goal.id)) {
        throw new Error(`Goal file ${file} does not match its id. Its original bytes were kept.`)
      }
      documents.set(document.goal.id, document)
    }
    for (const id of index.ids) {
      if (!documents.has(id)) throw new Error(`The indexed Goal ${id} is missing. The desk was not opened empty.`)
    }
    const recovered: GoalIndex = { ...index, ids: [...documents.keys()].sort() }
    if (JSON.stringify(recovered.ids) !== JSON.stringify([...index.ids].sort())) {
      await this.#persist(join(this.#directory, 'index.json'), recovered)
    }
    this.#documents = new Map()
    this.#kept = new Map()
    for (const document of documents.values()) this.#hold(document)
    this.#index = recovered
    this.#problem = null
  }

  checkoutRetirements(id: string): CheckoutRetirements {
    const held = this.#documents.get(id)
    return held && !held.restored ? held.retiredWork ?? [] : []
  }

  list(): readonly GoalDocument[] { return [...this.#documents.values()].map((one) => structuredClone(one)) }

  /** Enumerate identities without copying boards, channels or receipts. */
  ids(): readonly GoalId[] { return [...this.#documents.keys()] }

  /**
   * Whether a save that failed left this document on disk: true, false, or null when the file cannot be read to say.
   * No file is a certain no; a file holding this Goal at an earlier revision is the save before this one.
   */
  async #landed(file: string, document: GoalDocument): Promise<boolean | null> {
    try {
      const found = documentOf(JSON.parse(await readFile(file, 'utf8')))
      return found.goal.id === document.goal.id && found.goal.revision === document.goal.revision
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? false : null
    }
  }

  /**
   * Recovery needs only identities, including a continuation's reserved Run. Refused for a Run whose Goal a failed
   * save may or may not have left on disk: "none" would be a guess, and the caller would end the Run on it. The next
   * start of the desk reads the files and knows.
   */
  forRun(run: string): readonly GoalId[] {
    if (this.#inDoubt.has(run)) throw new Error('This desk could not tell whether the Goal of that run was saved. It is settled when the desk starts again.')
    const ids: GoalId[] = []
    for (const document of this.#documents.values()) {
      if ((document.goal.origin.kind === 'flow' && document.goal.origin.run === run) || document.flowReservation?.run === run) {
        ids.push(document.goal.id)
      }
    }
    return ids
  }

  read(id: GoalId): GoalDocument {
    const document = this.#documents.get(id)
    if (!document) throw new Error('That Goal is not on this desk.')
    return structuredClone(document)
  }

  /** How a Goal stands, read in place: the two facts a question asked on every send needs, without a copy of the document. */
  standing(id: GoalId): { readonly state: Goal['state']; readonly restored: boolean } | undefined {
    const document = this.#documents.get(id)
    return document && { state: document.goal.state, restored: document.restored !== undefined }
  }

  /**
   * The Goals whose receipt keeps this conversation — every Seat it sat as and every answer it gave. A lookup: asked
   * before every send, steer and queued delivery, so it cannot cost what the desk has wrapped.
   */
  keptBy(runtime: string, sessionId: string): readonly GoalId[] {
    return [...(this.#kept.get(String(sessionKey(runtime, sessionId))) ?? [])]
  }

  /** Co-commit retirement with its winning claim, including during startup before Team projections exist. */
  #retiredWork(current: GoalDocument | undefined, proposed: GoalDocument): CheckoutRetirements {
    const prior = current?.board.intents ?? [], cards = proposed.board.intents
    const claimed = changedClaims(prior, cards)
    const held = new Set(prior.filter(card => card.claim).map(card => card.id))
    const released = cards.filter(card => card.previousClaim?.cwd && held.has(card.id))
    const added: [string, number][] = []
    if ((claimed.length || released.length) && !proposed.restored) {
      const sameCheckout = compareClaimCheckouts(), at = Date.now()
      for (const source of this.#documents.values()) {
        if (source.restored || source.goal.state !== 'open' || source.operation?.kind === 'wrap') continue
        const sameGoal = source.goal.id === proposed.goal.id
        for (const card of source.board.intents) {
          const previous = card.previousClaim
          if (previous?.cwd && !retainedWorkExpired(previous) && claimed.some(winner =>
            (!sameGoal || card.id !== winner.id) && winner.claim?.cwd && sameCheckout(winner.claim.cwd, previous.cwd!))) {
            added.push([checkoutWorkKey(source.goal.id, card.id, previous), at])
          }
        }
        // This release can have been prepared while a different claim still waited for storage.
        // The serialized write sees exactly which other holders actually landed.
        const others = sameGoal ? cards : source.board.intents
        for (const card of released) {
          const previous = card.previousClaim!
          if (others.some(other => (!sameGoal || other.id !== card.id) && other.claim?.cwd && sameCheckout(previous.cwd!, other.claim.cwd))) {
            added.push([checkoutWorkKey(proposed.goal.id, card.id, previous), at])
          }
        }
      }
    }
    return checkoutRetirements(current?.retiredWork ?? [], [...(proposed.retiredWork ?? []), ...added])
  }

  /** `stillAllowed` throws once whoever asked for this may no longer have it: it is asked in this queue, with nothing left to wait for before the write. */
  save(document: GoalDocument, expectedRevision: number | null, stillAllowed?: () => void): Promise<void> {
    const copy = structuredClone(document)
    return this.#enqueue(async () => {
      documentOf(copy)
      const current = this.#documents.get(copy.goal.id)
      if (expectedRevision === null ? current !== undefined : current?.goal.revision !== expectedRevision) {
        throw new Error('This Goal changed. Read it again before saving.')
      }
      if (current && (current.goal.id !== copy.goal.id || current.goal.root !== copy.goal.root)) {
        throw new Error('A Goal cannot change its identity or project.')
      }
      if (copy.goal.revision !== (expectedRevision === null ? 0 : expectedRevision + 1)) {
        throw new Error('Every Goal change must advance its revision exactly once.')
      }
      if (current?.goal.state === 'wrapped') throw new Error('A wrapped Goal is read-only. Start another Goal for new work.')
      // Read/news metadata has its own serialized writes, without advancing
      // a Goal revision. A concurrent board save must preserve those marks.
      const retiredWork = this.#retiredWork(current, copy)
      const discarded = new Set(retiredWork.map(([key]) => key))
      const board = discarded.size ? { ...copy.board, intents: copy.board.intents.map(card =>
        card.previousClaim && discarded.has(checkoutWorkKey(copy.goal.id, card.id, card.previousClaim))
          ? { ...card, previousClaim: null } : card) } : copy.board
      const retained = { ...copy, board, ...(retiredWork.length || copy.retiredWork ? { retiredWork } : {}), ...(current?.lastSeenAt === undefined ? {} : { lastSeenAt: current.lastSeenAt }),
        ...(current?.readyAt === undefined ? {} : { readyAt: current.readyAt }) }
      stillAllowed?.()
      const file = join(this.#directory, goalFile(copy.goal.id))
      try {
        await this.#persist(file, retained)
      } catch (error) {
        // The file is renamed into place before its folder is flushed, so a save that failed may have landed. It is
        // looked at, by the id and revision this save gave it, before anything says there is no such Goal.
        const landed = await this.#landed(file, retained)
        if (landed) this.#hold(retained)
        else if (landed === null) for (const run of runsOf(retained)) this.#inDoubt.add(run)
        throw error
      }
      // Held as soon as its own file is written. That file is what the store is read back from, and the index is
      // put right from the files at the next start; so a Goal whose index write then fails is a Goal all the same,
      // now as after a restart. A start that looks for the Goal of its Run must find it, or it would end the Run
      // as having none and leave the Goal without one.
      this.#hold(retained)
      if (!current) {
        const index: GoalIndex = { ...this.#index, ids: [...this.#index.ids, copy.goal.id].sort() }
        await this.#persist(join(this.#directory, 'index.json'), index)
        this.#index = index
      }
    })
  }

  /** Machine read/news state shares the Goal file and queue, never its revision. */
  mark(id: string, patch: { lastSeenAt?: number; readyAt?: number }): Promise<void> {
    return this.#enqueue(async () => {
      const current = this.read(id)
      const next = { ...current,
        ...(patch.lastSeenAt === undefined ? {} : { lastSeenAt: Math.max(current.lastSeenAt ?? 0, patch.lastSeenAt) }),
        ...(patch.readyAt === undefined ? {} : { readyAt: Math.max(current.readyAt ?? 0, patch.readyAt) }),
      }
      await this.#persist(join(this.#directory, goalFile(id)), next)
      this.#hold(next)
    })
  }

  acknowledgeMigration(): Promise<void> {
    return this.#enqueue(async () => {
      const index: GoalIndex = { ...this.#index, noticeSeen: true }
      await this.#persist(join(this.#directory, 'index.json'), index)
      this.#index = index
    })
  }

  restore(document: GoalDocument, at: number): Promise<'restored' | 'duplicate' | 'conflict'> {
    const imported = restoredGoal(documentOf(structuredClone(document)), at)
    documentOf(imported)
    const canonical = (value: GoalDocument): string => JSON.stringify({ ...value, restored: undefined, retiredWork: undefined, operation: null, lastSeenAt: undefined, readyAt: undefined })
    return this.#enqueue(async () => {
      const current = this.#documents.get(imported.goal.id)
      if (current) return canonical(current) === canonical(imported) ? 'duplicate' : 'conflict'
      await this.#persist(join(this.#directory, goalFile(imported.goal.id)), imported)
      const index: GoalIndex = { ...this.#index, ids: [...this.#index.ids, imported.goal.id].sort() }
      await this.#persist(join(this.#directory, 'index.json'), index)
      this.#hold(imported)
      this.#index = index
      return 'restored'
    })
  }

  /**
   * The one place a document enters `#documents`: load, save and restore all come through it, so what `keptBy` says
   * cannot drift from what is held. A wrapped Goal is read-only and a restore never replaces one, so a receipt is
   * never swapped for another and there is nothing to take back out of the index.
   */
  #hold(document: GoalDocument): void {
    this.#documents.set(document.goal.id, document)
    if (!document.receipt) return
    for (const key of conversationsOf(document.receipt)) {
      const keeping = this.#kept.get(key) ?? new Set<GoalId>()
      keeping.add(document.goal.id)
      this.#kept.set(key, keeping)
    }
  }

  #enqueue<T>(write: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(async () => {
      if (this.#problem) throw this.#problem
      return write()
    })
    this.#tail = result.then(() => undefined, () => undefined)
    return result
  }

  async #persist(file: string, value: unknown): Promise<void> {
    try {
      await this.#write(file, value)
    } catch (error) {
      this.#problem = error instanceof Error ? error : new Error(String(error))
      throw this.#problem
    }
  }

  async flush(): Promise<void> {
    await this.#tail
    if (this.#problem) throw this.#problem
  }
}
