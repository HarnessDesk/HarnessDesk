import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { setImmediate as yieldToHost } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'

import type {
  AgentEvent,
  RuntimeId,
  Session,
  SessionId,
  SessionSource,
  SessionSummary,
  SessionUsage,
  TranscriptHit,
  Turn,
  AgentItem,
  TurnInsightContext,
} from '@harnessdesk/protocol'
import { isNoConnectionMessage, PendingTranscript, canonicalTranscriptBody, isNoticeTurn, namingOpeningOf, preserveDeskContext, preserveNoticeItems, reduceSession, stepWasStopped, typedUserText } from '@harnessdesk/protocol'

import { DurableReadback, decodeBody, durableStateIdentity, InvalidTranscriptBodyError, NewerTranscriptFormatError, readTranscriptFacts, TranscriptDatabase, TOOL_INDEX_CAP } from './transcript-database.js'
import { DailySessionSnapshots } from './session-snapshots.js'
import { publicationsIn, withPublications } from './publications.js'
import { mergeReplayItem } from './replay-item.js'
import { CLOSED_CUT_MESSAGE, cutTurn, isCutOff, stopsOnce } from './cut-turn.js'
import { isReplayOfNotice, reconcileProseReplay } from './reconcile-prose.js'

const SEARCH_TIME = 3000
const SEARCH_SLICE = 10
const SEARCH_INDEX_LIMIT = 512
const SEARCH_INDEX_WINDOW = 4096n

type SearchRow = { runtime: string; id: string; kind: string; text: string }
type SearchCandidate = { rowid: bigint; runtime: string; id: string; savedAt: number; turn: number; position: number; seq: number }
type SearchOptions = { readonly limit?: number; readonly includeTools?: boolean }
type SearchScan = {
  includeTools: boolean
  accept?: (runtime: string, id: string) => boolean
  visit: (row: SearchRow, db: DatabaseSync) => Generator<void, 'continue' | 'next' | 'stop'>
}

/** The runtime has no retained transcript store yet (or it became unavailable). */
export class MissingTranscriptRuntimeError extends Error {}

/** The owned body remains readable even though persistence was refused. */
export class TranscriptSaveRefusedError extends Error {}

/**
 * The transcript the host watched, kept.
 *
 * Backends are lossy about their own history. Codex's `thread/read` rebuilds
 * a turn from the rollout with only the messages and file changes in it —
 * its protocol says so: "we explicitly do not persist all agent interactions,
 * such as command executions". The seventy-six steps a person watched become
 * four the next morning. The host folded every one of those events into a
 * session as they happened (`SessionRegistry`), so it already holds the full
 * transcript; this writes that down and reads it back.
 *
 * Turn and item rows in the index's `<state>/sessions.sqlite`,
 * written a beat after the last event and at once when a turn completes. On
 * a read, the backend's turns are *enriched*, not replaced: a turn with the
 * same id keeps stored-only items alongside replay-only items, unless replay
 * split the turn across other turns. Shared items
 * preserve final saved fields unless replay equals or extends them; running
 * items accept replay rewrites and completion, retaining missing or truncated
 * fields. Replay-only items follow their preceding shared replay neighbour; the
 * backend's own turn status and diff still win wherever it has them. A turn
 * the backend no longer lists — after a rollback — is not brought back.
 *
 * The last token figures ride along for the same reason. Every adapter holds
 * its usage on the live session handle, which is gone the moment the host
 * restarts — so before this, *every* agent came back from a restart with the
 * context ring out until the next turn, and no backend will answer a read
 * with the tokens it once reported. This is the only place the host remembers
 * them, and `enrich` the only place it hands them back.
 */

export interface Stored {
  readonly version: 1
  readonly runtime: RuntimeId
  readonly id: SessionId
  readonly savedAt: number
  readonly turns: readonly Turn[]
  /**
   * The last usage the runtime reported, true as of the final turn above.
   * Optional: transcripts written before this existed simply have none, which
   * is why the format is not bumped — an old file is still a good transcript.
   */
  readonly usage?: SessionUsage | null
  /**
   * Enough of the session's face to make a search hit presentable without
   * asking the runtime — a hit is only useful if it can say which conversation
   * it is from. Optional for the same reason as `usage`: files written before
   * these existed are still good transcripts, they just introduce themselves
   * with less.
   */
  readonly title?: string | null
  readonly preview?: string | null
  readonly cwd?: string
  readonly createdAt?: number
  readonly updatedAt?: number
  /** Optional historical observation metadata; old transcript files deliberately read without it. */
  readonly insight?: readonly TurnInsightContext[]
}

const FORMAT = 1

/** What the person asked in a turn, to tell the same request by. */
const requestsOf = (turn: Turn) => turn.items.flatMap(item => item.type === 'userMessage' ? [item.content] : [])

/**
 * How the host remembers a turn ended, where a read says it completed. A cut
 * (recorded at the quit) keeps its words and time; a turn the host saw begin
 * and never end belonged to a process that died with the app, so it is cut at
 * the last moment the host could have known it was alive; a stopped one
 * stays stopped. Null when the host has nothing to correct.
 */
export const cutOverlay = (kept: Turn, savedAt: number | null, running: boolean): Partial<Turn> | null => {
  if (isCutOff(kept)) {
    return { status: 'failed', ...(kept.error ? { error: kept.error } : {}), interruptedItems: kept.interruptedItems ?? [],
      ...(kept.unstartedItems?.length ? { unstartedItems: kept.unstartedItems } : {}),
      ...(kept.completedAt != null ? { completedAt: kept.completedAt } : {}), ...(kept.durationMs != null ? { durationMs: kept.durationMs } : {}),
      ...(kept.connectionGaps ? { connectionGaps: kept.connectionGaps } : {}) }
  }
  if (kept.status === 'inProgress') {
    if (running) return null
    const cut = cutTurn(kept, savedAt ?? Number.NaN, CLOSED_CUT_MESSAGE)
    return { status: cut.status, error: cut.error, interruptedItems: cut.interruptedItems,
      ...(savedAt !== null ? { completedAt: cut.completedAt } : {}), ...(cut.durationMs != null ? { durationMs: cut.durationMs } : {}),
      ...(cut.connectionGaps ? { connectionGaps: cut.connectionGaps } : {}) }
  }
  if (kept.status === 'interrupted') {
    // The steps the Stop cut (#2370): a replay cannot say which they were.
    return { status: 'interrupted', ...(kept.interruptedItems?.length ? { interruptedItems: kept.interruptedItems } : {}), ...(kept.completedAt != null ? { completedAt: kept.completedAt } : {}), ...(kept.durationMs != null ? { durationMs: kept.durationMs } : {}) }
  }
  return null
}
const SETTLE_MS = 800
/**
 * An answer being written has no such pause, so it is saved this long after its first unsaved word at the latest: a
 * desk that is killed has what was on screen until then. A save holds up everything else the host does, so a slow one
 * waits ten times what its last save took, and never longer than the second number.
 */
const RUNNING_MS = 2_000, RUNNING_MAX_MS = 30_000
export const saveWait = (took = 0): number => Math.min(RUNNING_MAX_MS, Math.max(RUNNING_MS, 10 * took))

/** A backup is incomplete if the conversation database could not be read. */
const unexported = (error: unknown): Error =>
  new Error(
    `The backup was not made: the conversations this desk keeps could not all be read — ${
      error instanceof Error ? error.message : String(error)
    }. A backup without them would still look complete, and could not bring them back. Fix that store, then export again.`,
    { cause: error },
  )

/**
 * How a stored turn is recognised in a fresh read.
 *
 * Turn ids are minted by counter, and a replay that segments the conversation
 * differently mints different ones: the id "turn-1" names nine steps of work
 * today and a one-line notice tomorrow, and matching on it pastes the work
 * onto the notice while the replay's own copy stands beside it — the same
 * conversation twice. Tool-call ids are the runtime's own and survive any
 * segmentation, so content claims first: a stored turn belongs to the read
 * turn that carries its calls. The id is only trusted where content is
 * silent on both sides — a stored turn whose calls a lossy read dropped
 * entirely (Codex keeps four items of seventy-six) still matches by id, but
 * never one whose calls the read placed somewhere else.
 */
const pairTurns = (
  read: readonly Turn[],
  stored: readonly Turn[],
): ReadonlyMap<Turn, Turn> => {
  const ownerOf = new Map<string, Turn>()
  for (const turn of stored) {
    for (const item of turn.items) {
      if (item.type === 'toolCall') ownerOf.set(String(item.id), turn)
    }
  }
  const claims = new Map<Turn, Set<Turn>>()
  const carried = new Map<Turn, Set<Turn>>()
  for (const turn of read) {
    for (const item of turn.items) {
      if (item.type !== 'toolCall') continue
      const owner = ownerOf.get(String(item.id))
      if (!owner) continue
      const claim = claims.get(owner) ?? new Set<Turn>()
      claim.add(turn)
      claims.set(owner, claim)
      const carries = carried.get(turn) ?? new Set<Turn>()
      carries.add(owner)
      carried.set(turn, carries)
    }
  }
  const byId = new Map(stored.map((turn) => [turn.id, turn]))
  const pairs = new Map<Turn, Turn>()
  for (const turn of read) {
    const owners = carried.get(turn)
    if (owners) {
      // One stored turn, wholly here: a pair. Split or merged across other
      // read turns, the read's own segmentation wins and nothing is pasted.
      if (owners.size !== 1) continue
      const owner = [...owners][0] as Turn
      if (claims.get(owner)?.size === 1) pairs.set(turn, owner)
      continue
    }
    const sameId = byId.get(turn.id)
    if (sameId && !claims.has(sameId)) pairs.set(turn, sameId)
  }
  return pairs
}

/** Restore message records without copying the stored turn segmentation. */
const withDeskContext = (turns: readonly Turn[], stored: readonly Turn[]): readonly Turn[] => {
  const readItems = turns.flatMap(turn => turn.items)
  const recordedItems = preserveDeskContext(readItems, stored.flatMap(turn => turn.items))
  if (recordedItems === readItems) return turns
  let offset = 0
  return turns.map(turn => {
    const items = recordedItems.slice(offset, offset + turn.items.length)
    offset += turn.items.length
    return items.every((item, index) => item === turn.items[index]) ? turn : { ...turn, items }
  })
}

/**
 * The stored usage to put back on a read, or null to leave the read alone.
 *
 * Two conditions, both necessary. The read must have carried none: a runtime
 * that still holds the live figures is the authority, and the store never
 * argues with it. And the conversation must not have moved on — the number is
 * only true as of the last turn the host watched, so if the backend now ends
 * on a different turn, because someone carried the conversation on in Codex
 * Desktop or the Claude CLI, the figure describes a context that no longer
 * exists. There the ring stays out until the next turn reports a real one: a
 * wrong number near the limit is worse than no number at all, which is the
 * same rule that gives Cursor a dashed ring rather than a guess.
 */
const restorableUsage = (
  session: Session,
  stored: Pick<Stored, 'turns' | 'usage'>,
  pairs: ReadonlyMap<Turn, Turn>,
): SessionUsage | null => {
  if (session.usage) return null
  if (!stored.usage) return null
  const last = session.turns.at(-1)
  const lastStored = stored.turns.at(-1)
  if (last === undefined || lastStored === undefined) return null
  return pairs.get(last) === lastStored ? stored.usage : null
}

/**
 * One session's key in the store's queues. Spelled once: `forget()` built it
 * with a space where `record()` used a NUL, so the write still queued for a
 * deleted conversation was never found, and it wrote the transcript back a
 * moment after the delete (#36).
 */
const keyOf = (runtime: RuntimeId, id: SessionId): string => `${runtime}\0${id}`
export type DurableTranscriptBase = { readonly kind: 'missing' } | { readonly kind: 'body'; readonly identity: string }
type HostTranscriptNotice = { readonly turn: Turn['id']; readonly event: Extract<AgentEvent, { type: 'notice' }> }
type TranscriptAuthority = { generation: string; base: DurableTranscriptBase; partialPrefix?: Stored; hostNotices?: readonly HostTranscriptNotice[] }
type PendingWrite = { timer: ReturnType<typeof setTimeout>; session: Session; insight: readonly TurnInsightContext[]; generation?: string; revision?: number; authorityEpoch?: number }

/** The dates of a body, one written before bodies had them by its last save. */
const datesOf = (stored: Stored): { createdAt: number; updatedAt: number } => {
  const updatedAt = stored.updatedAt ?? stored.savedAt
  return { createdAt: stored.createdAt ?? updatedAt, updatedAt }
}

const sameStoredSessionFacts = (stored: Stored, session: Session): boolean => {
  const facts = { ...stored, ...datesOf(stored) }
  return (['title', 'preview', 'cwd', 'createdAt', 'updatedAt', 'usage'] as const)
    .every(field => isDeepStrictEqual(facts[field] ?? null, session[field] ?? null))
}

/** Exactly the session facts persisted by record(), shared with replay admission. */
export const transcriptSessionFacts = (value: Session) => ({ runtime: value.runtime, id: value.id, turns: value.turns,
  usage: value.usage ?? null, title: value.title ?? null, preview: value.preview ?? null,
  cwd: value.cwd, createdAt: value.createdAt, updatedAt: value.updatedAt })

export class TranscriptStore {
  /**
   * Whether the host has a turn running for a conversation right now. A turn
   * the store holds as in progress is read as cut only when this says no: a
   * live one is simply still going, however a backend read describes it.
   *
   * This covers this process's registry only. A conversation whose record is
   * not loaded here (nothing was opened since the app started) has no running
   * turn in this process, which is exactly the crash case: the agent that
   * ran it died with the last process, so the turn reads as cut. A host that
   * ever shares a runtime across processes must answer this for those too.
   */
  hasRunningTurn: (runtime: RuntimeId, id: SessionId) => boolean = () => false
  readonly #pending = new Map<string, PendingWrite>()
  /** By when a conversation that never pauses is saved, and how long its last save took. */
  readonly #saveBy = new Map<string, number>()
  readonly #saveTook = new Map<string, number>()
  /** One conversation's save at a time, so that several answers at once do not hold the host up for all of theirs together. */
  #saving: Promise<void> = Promise.resolve()
  readonly #generationConflicts = new Map<string, { owner: object; capture: PendingTranscript }>()
  readonly #writes = new Map<string, Promise<boolean>>()
  readonly #settling = new Map<string, Promise<void>>()
  /** A failed save must not reuse an older body's stamp or timestamp on retry. */
  readonly #failedWrites = new Set<string>()
  /** A failed CAS quarantines later ordinary writes until explicit reconciliation. */
  readonly #protectedWrites = new Set<string>()
  readonly #protectedNotified = new Set<string>()
  readonly #unboundWrites = new Set<string>()
  readonly #retryHeld = new Map<string, PendingWrite>()
  readonly #authorities = new Map<string, TranscriptAuthority>()
  readonly #verifiedRows = new Map<string, string>()
  readonly #readBases = new WeakMap<Session, DurableTranscriptBase>()
  readonly #insight = new Map<string, readonly TurnInsightContext[]>()
  readonly #database: TranscriptDatabase
  readonly #snapshots: DailySessionSnapshots

  constructor(
    directory: string,
    private readonly log: (message: string, details?: Record<string, unknown>) => void = () => {},
    private readonly onWrite: () => void = () => {},
    private readonly generationCurrent: (runtime: RuntimeId, id: SessionId, generation: string, session: Session, revision?: number, authorityEpoch?: number, allowPartial?: boolean) => boolean = () => true,
    private readonly baseAdvanced: (runtime: RuntimeId, id: SessionId, generation: string, base: DurableTranscriptBase) => void = () => {},
    private readonly onProtected: (runtime: RuntimeId, id: SessionId) => void = () => {},
    private readonly onDurableChange: (runtime: RuntimeId, id: SessionId, kind?: 'import') => void = () => {},
    private readonly onProtectionSettled: (runtime: RuntimeId, id: SessionId) => void = () => {},
  ) {
    this.#database = new TranscriptDatabase(join(dirname(directory), 'sessions.sqlite'))
    this.#snapshots = new DailySessionSnapshots(this.#database.file, {
      holds: () => this.#database.db.prepare('SELECT 1 FROM bodies LIMIT 1').get() !== undefined,
      onError: error => this.log('conversation snapshot not saved', { error: String(error) }),
    })
    this.#snapshots.schedule()
  }

  #notifyProtected(session: Session): void {
    const key = keyOf(session.runtime, session.id)
    this.#protectedWrites.add(key)
    if (!this.#protectedNotified.has(key)) {
      this.#protectedNotified.add(key)
      // A second try that fails too is no news.
      if (!this.#tryingAgain.delete(key)) this.onProtected(session.runtime, session.id)
    }
  }

  forgetMemory(rows: readonly { runtime: RuntimeId; id: SessionId }[]): void {
    for (const row of rows) {
      const key = keyOf(row.runtime, row.id)
      if (this.#protectedWrites.has(key) || this.#unboundWrites.has(key)) continue
      const pending = this.#pending.get(key)
      if (pending) clearTimeout(pending.timer)
      this.#pending.delete(key)
      this.#saveBy.delete(key)
      this.#saveTook.delete(key)
      this.#insight.delete(key)
      this.#failedWrites.delete(key)
      this.#written.delete(key)
    }
  }

  /** Logical pending-body pressure; excludes heap overhead and never exports payloads. */
  protectedPressure(): { bodies: number; bytes: number } {
    let bodies = 0, bytes = 0
    for (const key of new Set([...this.#protectedWrites, ...this.#unboundWrites])) {
      for (const entry of [this.#pending.get(key), this.#retryHeld.get(key)]) if (entry) {
        bodies++
        const { turns, ...metadata } = entry.session
        bytes += canonicalTranscriptBody(turns).bytes + Buffer.byteLength(JSON.stringify([metadata, entry.insight]), 'utf8')
      }
    }
    return { bodies, bytes }
  }

  /** Copies of unsaved bodies owned by this exact record incarnation. */
  pendingBodies(runtime: RuntimeId, id: SessionId, generation: string, epoch: number): readonly Session[] {
    const key = keyOf(runtime, id), bodies: Session[] = []
    for (const pending of [this.#pending.get(key), this.#retryHeld.get(key)]) {
      if (pending?.generation === generation && pending.authorityEpoch === epoch) bodies.push(structuredClone(pending.session))
    }
    return bodies
  }

  /** Quarantine owned pending bodies before a conflicting replay can replace them. */
  protectPending(runtime: RuntimeId, id: SessionId, generation: string, epoch: number): boolean {
    const key = keyOf(runtime, id)
    const owned = [this.#pending.get(key), this.#retryHeld.get(key)].filter((pending): pending is PendingWrite =>
      !!pending && pending.generation === generation && pending.authorityEpoch === epoch)
    if (!owned.length) return false
    for (const pending of owned) clearTimeout(pending.timer)
    this.#refusedSaves.delete(key)
    this.#notifyProtected(owned[0]!.session)
    return true
  }

  /** Carry the same host-owned fields that item completion preserves before comparing replay. */
  replayWithPendingMetadata(replay: Session, generation: string, epoch: number): Session {
    const pending = this.pendingBodies(replay.runtime, replay.id, generation, epoch)
    if (!replay.itemsLoaded || !pending.length) return replay
    const turns = replay.turns.map(turn => {
      const held = pending.flatMap(body => body.turns.filter(candidate => candidate.id === turn.id))
      if (held.length !== 1) return turn
      const items = turn.items.map(item => {
        const matches = held[0]!.items.filter(candidate => candidate.id === item.id)
        if (matches.length !== 1) return item
        const previous = matches[0]!
        const notice = isReplayOfNotice(previous, item)
          ? preserveNoticeItems([item], [previous], true)[0] ?? item : item
        const classified = preserveDeskContext([notice], [previous])[0] ?? notice
        return classified.startedAt === undefined && previous.startedAt !== undefined
          ? { ...classified, startedAt: previous.startedAt } : classified
      })
      return { ...turn, items }
    })
    return { ...replay, turns }
  }

  /** Detect, without choosing a winner, when a replay conflicts with unsaved items. */
  pendingReplayConflict(replay: Session, generation: string, epoch: number, held?: Session): boolean {
    if (!replay.itemsLoaded) return false
    const pending = this.pendingBodies(replay.runtime, replay.id, generation, epoch)
    if (!pending.length) return false
    replay = this.replayWithPendingMetadata(replay, generation, epoch)
    // A cold reopen queues the retained body before asking the agent to replay.
    // That queue entry is not unsaved activity. Compare only bodies that differ
    // from storage; ordinary lossy replay is reconciled by enrich, not quarantine.
    let durable: readonly Turn[] | undefined
    try { durable = this.#database.read(replay.runtime, replay.id)?.turns } catch { /* Unknown storage stays protected. */ }
    const durableBody = durable && canonicalTranscriptBody(durable).canonical
    const bodies = pending.filter(body =>
      durableBody === undefined || canonicalTranscriptBody(body.turns).canonical !== durableBody)
    if (bodies.length && held && held.runtime === replay.runtime && held.id === replay.id) bodies.push(held)
    for (const body of bodies) {
      const byTurn = new Map(body.turns.map(turn => [turn.id, turn]))
      for (const turn of replay.turns) {
        const saved = byTurn.get(turn.id)
        if (!saved) continue
        const byItem = new Map<string, AgentItem[]>()
        for (const item of saved.items) {
          const group = byItem.get(String(item.id)) ?? []
          group.push(item); byItem.set(String(item.id), group)
        }
        if (turn.items.some(item => byItem.get(String(item.id))?.some(previous => {
          // A queued body can mix saved items with genuinely new activity.
          // Only its unsaved values need protection against lossy replay.
          if (durable?.find(candidate => candidate.id === turn.id)?.items.some(candidate => isDeepStrictEqual(candidate, previous))) return false
          if (isDeepStrictEqual(previous, item)) return false
          if (previous.type !== 'assistantMessage' || item.type !== 'assistantMessage' || !item.text.startsWith(previous.text)) return true
          const { text: _oldText, ...oldFields } = previous
          const { text: _newText, ...newFields } = item
          return !isDeepStrictEqual(oldFields, newFields)
        }))) return true
      }
    }
    return false
  }

  /** A full replay agreed with the current held body; keep the existing CAS base. */
  resumeAfterReplay(session: Session, generation: string, epoch: number, capture: PendingTranscript): boolean {
    const key = keyOf(session.runtime, session.id)
    if (this.#generationConflicts.has(key) || this.#writes.has(key) || this.#retryHeld.has(key) ||
        this.#authorities.get(key)?.generation !== generation ||
        !this.generationCurrent(session.runtime, session.id, generation, session, undefined, epoch)) return false
    const pending = this.#pending.get(key)
    if (pending && (pending.generation !== generation || pending.authorityEpoch !== epoch)) return false
    const covers = (items: readonly AgentItem[], item: AgentItem): boolean => items.some(candidate => {
      if (isDeepStrictEqual(candidate, item)) return true
      if (item.type !== 'assistantMessage' || candidate.type !== 'assistantMessage' || !candidate.text.startsWith(item.text)) return false
      const { text: _old, ...previous } = item, { text: _new, ...next } = candidate
      return isDeepStrictEqual(previous, next)
    })
    // The queue can have been replaced since quarantine began. Its original
    // owned alternatives must also be covered before their capture is released.
    const captured = capture.inspect()
    if (captured.runtime !== session.runtime || captured.sessionId !== session.id ||
        !captured.local.turns.every(turn => {
          const agreed = session.turns.find(candidate => candidate.id === turn.id)
          return agreed && turn.items.every(item => [...item.candidates, ...(item.replacement ? [item.replacement] : [])]
            .every(candidate => covers(agreed.items, candidate)))
        })) return false
    if (pending && !pending.session.turns.every(turn => {
      const agreed = session.turns.find(candidate => candidate.id === turn.id)
      return agreed && turn.items.every(item => covers(agreed.items, item))
    })) return false
    this.#protectedWrites.delete(key)
    this.#protectedNotified.delete(key)
    this.record(session, { generation, authorityEpoch: epoch })
    return true
  }

  /**
   * The held body of a quarantined conversation, with what the agent's whole
   * record goes on with behind it (decisions, 2026-12-30). It was checked to
   * have every row that was protected, so the alternatives are released and
   * the body queued against the same CAS base, as `resumeAfterReplay` does for
   * an agreeing replay. Refused while another write or generation owns it.
   */
  adoptReplay(session: Session, generation: string, epoch: number): boolean {
    const key = keyOf(session.runtime, session.id)
    if (this.#generationConflicts.has(key) || this.#writes.has(key) || this.#retryHeld.has(key) ||
        this.#authorities.get(key)?.generation !== generation ||
        !this.generationCurrent(session.runtime, session.id, generation, session, undefined, epoch)) return false
    const pending = this.#pending.get(key)
    if (pending && (pending.generation !== generation || pending.authorityEpoch !== epoch)) return false
    this.#protectedWrites.delete(key)
    this.#protectedNotified.delete(key)
    this.record(session, { generation, authorityEpoch: epoch })
    return true
  }

  /** Unsaved turns belong to this exact record incarnation, not a later one. */
  pendingTurnIds(runtime: RuntimeId, id: SessionId, generation: string, epoch: number): ReadonlySet<string> {
    const key = keyOf(runtime, id), ids = new Set<string>()
    for (const pending of [this.#pending.get(key), this.#retryHeld.get(key)]) {
      if (pending?.generation !== generation || pending.authorityEpoch !== epoch) continue
      for (const turn of pending.session.turns) ids.add(String(turn.id))
    }
    return ids
  }

  hasGenerationConflict(runtime: RuntimeId, id: SessionId): boolean {
    return this.#generationConflicts.has(keyOf(runtime, id))
  }

  /** Any owner or in-flight writer prevents treating a registry fold as a durable no-op. */
  hasOutstandingWrite(runtime: RuntimeId, id: SessionId): boolean {
    const key = keyOf(runtime, id)
    return this.#pending.has(key) || this.#retryHeld.has(key) || this.#writes.has(key) || this.#settling.has(key) ||
      this.#protectedWrites.has(key) || this.#unboundWrites.has(key) || this.#generationConflicts.has(key)
  }

  hasProtectedChanges(runtime: RuntimeId, id: SessionId): boolean {
    const key = keyOf(runtime, id)
    return this.#protectedWrites.has(key) || this.#unboundWrites.has(key) || this.#retryHeld.has(key)
  }

  /** No previous writer or authority may be displaced by an unsolicited initial event. */
  mayObserveInitialBase(session: Session): boolean {
    const key = keyOf(session.runtime, session.id)
    return !this.#authorities.has(key) && !this.#pending.has(key) && !this.#retryHeld.has(key) &&
      !this.#writes.has(key) && !this.#settling.has(key) && !this.#protectedWrites.has(key) && !this.#unboundWrites.has(key)
  }

  /** Only this record's unbound snapshot can acquire a newly observed missing base. */
  ownsUnboundWrite(session: Session, generation: string, epoch: number): boolean {
    const key = keyOf(session.runtime, session.id), pending = this.#pending.get(key)
    return this.#unboundWrites.has(key) && !this.#protectedWrites.has(key) && !this.#writes.has(key) &&
      !this.#retryHeld.has(key) && !this.#settling.has(key) &&
      (!this.#authorities.has(key) || (this.#authorities.get(key)?.generation !== generation && this.#authorities.get(key)?.base.kind === 'missing')) &&
      pending?.generation === generation && pending.authorityEpoch === epoch && isDeepStrictEqual(pending.session, session)
  }

  evictCached(cap: number, live: (runtime: RuntimeId, id: SessionId) => boolean,
    evicted?: (runtime: RuntimeId, id: SessionId) => void): { count: number; bytes: number } {
    const result = this.#database.evictCached(cap, (runtime, id) => this.#protectedWrites.has(keyOf(runtime, id)) || this.#unboundWrites.has(keyOf(runtime, id)) || live(runtime, id))
    for (const row of result.removed) this.onDurableChange(row.runtime, row.id)
    this.forgetMemory(result.removed)
    for (const row of result.removed) evicted?.(row.runtime, row.id)
    return { count: result.count, bytes: result.bytes }
  }

  /**
   * Notes the session's current transcript for writing. `now` skips the
   * settle delay — the end of a turn is worth a write of its own.
   */
  record(session: Session, options: { readonly now?: boolean; readonly insight?: readonly TurnInsightContext[]; readonly generation?: string; readonly revision?: number; readonly authorityEpoch?: number; readonly hostNotice?: Extract<AgentEvent, { type: 'notice' }> } = {}): void {
    if (!session.itemsLoaded || this.#database.isRemoved(session.runtime, session.id)) return
    if (!session.turns.some((turn) => turn.items.length > 0) && !(options.insight?.length)) return
    const key = keyOf(session.runtime, session.id)
    let conflict = this.#generationConflicts.get(key)
    const earlier = [this.#pending.get(key), this.#retryHeld.get(key)].filter((entry): entry is PendingWrite => !!entry)
    if (!conflict && earlier.some(entry => entry.generation !== options.generation || entry.authorityEpoch !== options.authorityEpoch)) {
      const owner = {}, capture = new PendingTranscript({ runtime: String(session.runtime), sessionId: String(session.id), owner })
      for (const entry of earlier) {
        clearTimeout(entry.timer)
        if (!capture.retainLocal(entry.session, owner)) throw new Error('Cannot protect an earlier conversation generation')
      }
      conflict = { owner, capture }; this.#generationConflicts.set(key, conflict)
      this.#notifyProtected(session)
    }
    if (conflict) {
      if (!conflict.capture.retainLocal(session, conflict.owner)) throw new Error('Cannot protect conversation activity')
      return
    }
    // Only the host's own event path may authorize a notice added to a
    // completed turn. Replaying a runtime notice grants no such permission.
    const authority = this.#authorities.get(key), target = session.turns.at(-1)
    if (options.hostNotice && options.generation && authority?.generation === options.generation && target && session.partialHistory &&
        options.hostNotice.sessionId === session.id &&
        this.generationCurrent(session.runtime, session.id, options.generation, session, options.revision, options.authorityEpoch, true)) {
      authority.hostNotices = [...(authority.hostNotices ?? []), { turn: target.id, event: structuredClone(options.hostNotice) }]
    }
    if (options.generation && this.#authorities.get(key)?.generation !== options.generation) this.#unboundWrites.add(key)
    if (options.insight?.length) {
      const previous = this.#insight.get(key) ?? []
      const byTurn = new Map(previous.map((context) => [context.turn, context]))
      for (const context of options.insight) byTurn.set(context.turn, context)
      this.#insight.set(key, [...byTurn.values()].slice(-2000))
    }
    const pending = this.#pending.get(key)
    if (pending) clearTimeout(pending.timer)
    const now = Date.now(), saveBy = this.#saveBy.get(key) ?? now + saveWait(this.#saveTook.get(key))
    this.#saveBy.set(key, saveBy)
    const timer = setTimeout(() => {
      this.#saveBy.delete(key)
      this.#saving = this.#saving.then(async () => {
        if (this.#protectedWrites.has(key) && !this.#mayTryAgain(key)) return
        const began = Date.now()
        await this.#settle(session.runtime, session.id).catch(() => {})
        this.#saveTook.set(key, Date.now() - began)
        await new Promise(resolve => setImmediate(resolve))
      })
    }, options.now ? 0 : Math.min(SETTLE_MS, Math.max(0, saveBy - now)))
    this.#pending.set(key, { timer, session, insight: this.#insight.get(key) ?? [], generation: options.generation, revision: options.revision, authorityEpoch: options.authorityEpoch })
  }

  bindBase(session: Session, generation: string, base: DurableTranscriptBase): void {
    const key = keyOf(session.runtime, session.id)
    const previous = this.#authorities.get(key)
    this.#authorities.set(key, { generation, base,
      ...(previous?.generation === generation && isDeepStrictEqual(previous.base, base) ? { partialPrefix: previous.partialPrefix, hostNotices: previous.hostNotices } : {}) })
    const pending = this.#pending.get(key)
    if (!pending || pending.generation === generation) this.#unboundWrites.delete(key)
    if (pending?.generation === generation && !this.#protectedWrites.has(key)) {
      this.record(pending.session, { insight: pending.insight, generation, revision: pending.revision, authorityEpoch: pending.authorityEpoch })
    }
  }

  rememberReadBase(session: Session, base: DurableTranscriptBase | undefined): void {
    if (base) this.#readBases.set(session, base)
  }

  readBase(session: Session): DurableTranscriptBase | undefined { return this.#readBases.get(session) }

  unbindBase(session: Session, generation: string): void {
    const key = keyOf(session.runtime, session.id)
    if (this.#authorities.get(key)?.generation === generation && !this.#pending.has(key) && !this.#writes.has(key) && !this.#retryHeld.has(key) &&
        !this.#settling.has(key) && !this.#protectedWrites.has(key) && !this.#unboundWrites.has(key) && !this.#generationConflicts.has(key)) {
      this.#authorities.delete(key)
      this.#verifiedRows.delete(key)
    }
  }

  /** Caller supplies fresh-creation authority before a missing row can be trusted. */
  observeBase(session: Session, allowMissing: boolean): DurableTranscriptBase | undefined {
    const key = keyOf(session.runtime, session.id)
    if (this.#writes.has(key) || this.#protectedWrites.has(key) || !session.itemsLoaded) return undefined
    try {
      const observed = this.#database.observe(session.runtime, session.id)
      if (observed.removed) return undefined
      if (!observed.bodyPresent) return allowMissing ? { kind: 'missing' } : undefined
      const stored = observed.stored
      if (!stored || !observed.identity || !sameStoredSessionFacts(stored, session) || canonicalTranscriptBody(stored.turns).canonical !== canonicalTranscriptBody(session.turns).canonical) return undefined
      return { kind: 'body', identity: observed.identity }
    } catch { return undefined }
  }

  /** Adopt only the current generation's exact queued snapshot, then CAS its base. */
  async releaseFromBase(session: Session, generation: string, base: DurableTranscriptBase, authorityEpoch?: number): Promise<boolean> {
    const key = keyOf(session.runtime, session.id), pending = this.#pending.get(key)
    const current = () => this.generationCurrent(session.runtime, session.id, generation, session, undefined, authorityEpoch)
    if (!current() || this.#retryHeld.has(key) || this.#writes.has(key)) return false
    if (!pending) {
      const saved = await this.#persistEvolvedBody(session, base, [], current, undefined, true)
      if (saved && current() && this.#advanceBase(session, generation)) return true
      if (saved) this.#notifyProtected(session)
      return false
    }
    if (pending.generation !== generation || pending.authorityEpoch !== authorityEpoch || !isDeepStrictEqual(pending.session, session)) return false
    clearTimeout(pending.timer); this.#pending.delete(key); this.#retryHeld.set(key, pending)
    const saved = await this.#persistEvolvedBody(session, base, pending.insight, current, pending, false, verified => {
      const next = this.#pending.get(key), authority = this.#authorities.get(key)
      if (!next || next.generation !== generation || next.authorityEpoch !== authorityEpoch || authority?.generation !== generation ||
          !isDeepStrictEqual(authority.base, base) || !this.generationCurrent(session.runtime, session.id, generation, next.session, next.revision, authorityEpoch) ||
          !this.#bodyExtends(session, next.session)) return false
      authority.base = verified
      this.baseAdvanced(session.runtime, session.id, generation, verified)
      this.#retryHeld.delete(key); this.#protectedWrites.delete(key); this.#protectedNotified.delete(key)
      this.record(next.session, { insight: next.insight, generation, revision: next.revision, authorityEpoch })
      return true
    })
    if (saved && current() && this.#advanceBase(session, generation)) {
      this.#retryHeld.delete(key)
      this.onProtectionSettled(session.runtime, session.id)
      return true
    }
    if (saved) this.#notifyProtected(session)
    if (!this.#pending.has(key)) { this.#pending.set(key, pending); this.#retryHeld.delete(key) }
    return false
  }

  #advanceBase(session: Session, generation: string): boolean {
    const identity = this.#verifiedRows.get(keyOf(session.runtime, session.id))
    if (!identity || !this.#matchesStoredRow(session, identity)) return false
    const base: DurableTranscriptBase = { kind: 'body', identity }
    this.bindBase(session, generation, base)
    this.baseAdvanced(session.runtime, session.id, generation, base)
    return true
  }

  verifiedBase(session: Session): DurableTranscriptBase | undefined {
    const identity = this.#verifiedRows.get(keyOf(session.runtime, session.id))
    return identity && this.#matchesStoredRow(session, identity) ? { kind: 'body', identity } : undefined
  }

  async #write(session: Session, insight: readonly TurnInsightContext[] = [], refresh?: { source?: SessionSource | null; preserveSource?: boolean; preserveExactBody?: string; preserveStored?: Stored; expectedBase?: DurableTranscriptBase; current?: () => boolean; prepared?: (identity: string, turns: readonly Turn[]) => void; committed?: (identity: string) => void }): Promise<boolean> {
    const key = keyOf(session.runtime, session.id)
    if (this.#protectedWrites.has(key) && !refresh?.expectedBase) return false
    const previous = this.#writes.get(key) ?? Promise.resolve()
    const next = previous.then(async () => {
      if (this.#protectedWrites.has(key) && !refresh?.expectedBase) return false
      if (refresh?.current && !refresh.current()) return false
      const preserveSource = refresh?.preserveSource && !this.#failedWrites.has(key)
      let stored: Stored = refresh?.preserveStored ?? {
        version: FORMAT,
        savedAt: Date.now(),
        ...transcriptSessionFacts(session),
        ...(insight.length ? { insight } : {}),
      }
      try {
        // Only stored user messages are needed for provenance; large command
        // and tool payloads never make a round trip on the write path.
        let current: Stored | null = null
        let reconcile = false
        try { current = this.#database.read(session.runtime, session.id, true) }
        catch (error) {
          if (!(error instanceof InvalidTranscriptBodyError)) throw error
          reconcile = true
          this.log('invalid retained transcript ignored', { session: session.id, error: String(error) })
        }
        if (current && !refresh?.preserveStored) {
          const retained = new Set(stored.turns.map(turn => String(turn.id)))
          const contexts = new Map((current.insight ?? []).filter(context => retained.has(context.turn)).map(context => [context.turn, context]))
          for (const context of insight) contexts.set(context.turn, context)
          stored = { ...stored, turns: withDeskContext(stored.turns, current.turns),
            ...(preserveSource ? { savedAt: current.savedAt } : {}),
            ...(contexts.size ? { insight: [...contexts.values()] } : {}) }
        }
        // An event write has not replayed the source: even a stat that matches
        // now may describe unseen CLI work. Only a reconciled refresh can
        // stamp the body; ordinary writes force the next idle read to refresh.
        // A release adds no source work. Read the current stamp inside this
        // queued write, after any older event write has invalidated it.
        const source = preserveSource ? this.#storedSource(session.runtime, session.id) : refresh?.source ?? null
        const writtenIdentity = durableStateIdentity(stored, source)
        refresh?.prepared?.(writtenIdentity, stored.turns)
        this.#database.write(stored, session.runtime, session.id, { reconcile: reconcile || !!refresh, source, preserveExactBody: refresh?.preserveExactBody, expectedBase: refresh?.expectedBase })
        this.#written.set(key, writtenIdentity)
        refresh?.committed?.(writtenIdentity)
        // Exact verification of the same semantic row is not a cache change.
        if (!refresh?.preserveStored || refresh.expectedBase?.kind !== 'body' || refresh.expectedBase.identity !== writtenIdentity) {
          this.onDurableChange(session.runtime, session.id)
        }
        this.#snapshots.schedule()
        this.onWrite()
        this.#failedWrites.delete(key)
        return true
      } catch (error) {
        this.#failedWrites.add(key)
        this.log(error instanceof NewerTranscriptFormatError ? 'transcript from a newer format left untouched' : 'transcript not saved',
          { session: session.id, error: String(error) })
        return false
      }
    })
    this.#writes.set(key, next)
    try { return await next }
    finally { if (this.#writes.get(key) === next) this.#writes.delete(key) }
  }

  /**
   * Verify the exact ordered body against a fresh SQLite read after writing it.
   * This is a storage primitive, not an eviction receipt: the caller must fence
   * host identity, quiescence and all intervening mutations independently.
   */
  async persistExactBody(host: Session, candidate: Session, expectedBase?: DurableTranscriptBase): Promise<boolean> {
    if (host.runtime !== candidate.runtime || host.id !== candidate.id || !host.itemsLoaded || !candidate.itemsLoaded ||
        !host.turns.some(turn => turn.items.length > 0)) return false
    const body = canonicalTranscriptBody(host.turns).canonical
    if (body !== canonicalTranscriptBody(candidate.turns).canonical) return false
    const key = keyOf(host.runtime, host.id)
    if (this.#pending.has(key) || this.#writes.has(key) || this.#failedWrites.has(key)) return false
    let base: DurableTranscriptBase, storedForVerification: Stored | undefined
    try {
      const observed = this.#database.observe(host.runtime, host.id)
      const stored = observed.stored
      if (observed.removed || (observed.bodyPresent && !stored)) return false
      if (stored && observed.identity) {
        if (!sameStoredSessionFacts(stored, host)) return false
        const heldInsight = this.#insight.get(key)
        if (heldInsight?.length && !isDeepStrictEqual(heldInsight, stored.insight ?? [])) return false
        storedForVerification = stored
        base = { kind: 'body', identity: observed.identity }
      } else base = { kind: 'missing' }
    } catch { return false }
    if (expectedBase && (expectedBase.kind !== base.kind ||
      (expectedBase.kind === 'body' && (base.kind !== 'body' || expectedBase.identity !== base.identity)))) return false
    let prepared: string | undefined
    if (!await this.#write(host, this.#insight.get(key) ?? [], { preserveSource: true, preserveExactBody: body, preserveStored: storedForVerification, expectedBase: expectedBase ?? base, prepared: identity => { prepared = identity } })) return false
    if (this.#pending.has(key) || this.#writes.has(key)) return false
    if (!prepared || !this.#matchesStoredRow(host, prepared)) return false
    this.#verifiedRows.set(key, prepared)
    return true
  }

  /** Storage CAS only: the caller owns and fences the observed base and record. */
  async persistEvolvedBody(session: Session, expectedBase: { readonly kind: 'missing' } | { readonly kind: 'body'; readonly identity: string }, insight: readonly TurnInsightContext[] = [], current?: () => boolean): Promise<boolean> {
    return this.#persistEvolvedBody(session, expectedBase, insight, current)
  }

  #bodyExtends(old: Session, next: Session): boolean {
    if (old.runtime !== next.runtime || old.id !== next.id || old.cwd !== next.cwd || old.createdAt !== next.createdAt ||
        old.title !== next.title || old.preview !== next.preview || !isDeepStrictEqual(old.usage, next.usage) || old.turns.length > next.turns.length) return false
    return old.turns.every((turn, index) => {
      const newer = next.turns[index]
      if (!newer || turn.items.length > newer.items.length) return false
      const { items: _oldItems, ...oldFields } = turn, { items: _newItems, ...newFields } = newer
      return isDeepStrictEqual(oldFields, newFields) && turn.items.every((item, i) => isDeepStrictEqual(item, newer.items[i]))
    })
  }

  async #persistEvolvedBody(session: Session, expectedBase: DurableTranscriptBase, insight: readonly TurnInsightContext[] = [], current?: () => boolean, ownedHeld?: PendingWrite, preserveSource = false, acceptOvertaken?: (base: DurableTranscriptBase) => boolean): Promise<boolean> {
    if (!session.itemsLoaded || !session.turns.some(turn => turn.items.length > 0)) return false
    const key = keyOf(session.runtime, session.id)
    if (this.#pending.has(key) || this.#writes.has(key) || (this.#retryHeld.has(key) && this.#retryHeld.get(key) !== ownedHeld)) return false
    if (insight.length) {
      const byTurn = new Map((this.#insight.get(key) ?? []).map(context => [context.turn, context]))
      for (const context of insight) byTurn.set(context.turn, context)
      this.#insight.set(key, [...byTurn.values()].slice(-2000))
    }
    // Guard ordinary settles throughout the asynchronous CAS and readback.
    this.#protectedWrites.add(key)
    expectedBase = this.#goesOnFrom(session, expectedBase)
    let prepared: string | undefined
    const wrote = await this.#write(session, this.#insight.get(key) ?? [], { expectedBase, current, preserveSource, prepared: identity => { prepared = identity } })
    const verified = wrote && !!prepared && this.#matchesStoredRow(session, prepared)
    if (!verified) this.#noteRefused(key, wrote ? { base: expectedBase, prepared } : undefined)
    if (!verified || this.#pending.has(key) || (current && !current())) {
      // A newer event may arrive before the queued write even starts. Its full body
      // may take over only with the same verified base (or the exact row just written).
      const untouched = !prepared && current && !current() && acceptOvertaken &&
        this.#baseStillMatches(session, expectedBase)
      const base = verified && prepared ? { kind: 'body' as const, identity: prepared } : untouched ? expectedBase : undefined
      if (!(base && acceptOvertaken?.(base))) this.#notifyProtected(session)
      return false
    }
    this.#verifiedRows.set(key, prepared!)
    this.#protectedWrites.delete(key)
    this.#protectedNotified.delete(key)
    this.#refusedSaves.delete(key); this.#unread.delete(key)
    if (!ownedHeld) this.onProtectionSettled(session.runtime, session.id)
    return true
  }

  /** Storage retry only; the caller must fence the current Host record and generation. */
  async retryProtectedBody(session: Session, expectedBase: DurableTranscriptBase, current?: () => boolean): Promise<boolean> {
    const key = keyOf(session.runtime, session.id), pending = this.#pending.get(key)
    if ((current && !current()) || !this.#protectedWrites.has(key) || this.#retryHeld.has(key) || this.#writes.has(key)) return false
    // A failed recovered-body CAS may have no queued snapshot: the current
    // generation's fully materialized Host record owns that data instead.
    if (!pending) return this.#persistEvolvedBody(session, expectedBase, [], current)
    if (!isDeepStrictEqual(pending.session, session)) return false
    clearTimeout(pending.timer)
    this.#pending.delete(key)
    this.#retryHeld.set(key, pending)
    const saved = await this.#persistEvolvedBody(session, expectedBase, [], current, pending)
    if (saved) {
      this.#retryHeld.delete(key)
      this.onProtectionSettled(session.runtime, session.id)
      return true
    }
    if (!this.#pending.has(key)) { this.#pending.set(key, pending); this.#retryHeld.delete(key) }
    return false
  }

  /** A fresh connection checks that the exact body remains in SQLite. */
  matchesExactBody(session: Session): boolean {
    const key = keyOf(session.runtime, session.id)
    if (this.#protectedWrites.has(key) || this.#unboundWrites.has(key) || this.#pending.has(key) || this.#writes.has(key) || this.#retryHeld.has(key) || this.#settling.has(key)) return false
    return this.#matchesStoredBody(session)
  }

  #matchesStoredBody(session: Session): boolean {
    const verifier = new TranscriptDatabase(this.#database.file)
    try {
      if (verifier.isRemoved(session.runtime, session.id)) return false
      const stored = verifier.read(session.runtime, session.id)
      return !!stored && canonicalTranscriptBody(stored.turns).canonical === canonicalTranscriptBody(session.turns).canonical
    } catch { return false }
    finally { verifier.close() }
  }

  #matchesStoredRow(session: Session, identity: string): boolean {
    const readback = new DurableReadback(new TranscriptDatabase(this.#database.file))
    try { return this.#readsBack(readback, session, identity) }
    finally { readback.close() }
  }

  /**
   * `identity` is compared with a hash made here from the body just read, never with one kept beside it. When that
   * identity was made from these very turns, an equal hash has already compared the turns.
   */
  #readsBack(readback: DurableReadback, session: Session, identity: string, written?: readonly Turn[]): boolean {
    try {
      const observed = readback.observe(session.runtime, session.id)
      const stored = observed.stored
      return !observed.removed && !!stored && observed.identity === identity &&
        ((!!written && isDeepStrictEqual(written, session.turns)) ||
          canonicalTranscriptBody(stored.turns).canonical === canonicalTranscriptBody(session.turns).canonical)
    } catch { return false }
  }

  /** Persist before a closed handle lets go of its body; a failed save keeps it in memory. */
  async release(session: Session): Promise<boolean> {
    const key = keyOf(session.runtime, session.id)
    if (this.#protectedWrites.has(key)) return false
    const pending = this.#pending.get(key)
    if (pending) clearTimeout(pending.timer)
    this.#pending.delete(key)
    const saved = await this.#write(session, this.#insight.get(key) ?? [], { preserveSource: !pending })
    if (saved && !this.#pending.has(key) && !this.#writes.has(key)) {
      this.#insight.delete(key)
      this.#database.releaseMemory(session.runtime, session.id)
    }
    return saved
  }

  /** Conversations whose last save the database did not take, not those held back because two bodies disagree. */
  readonly #refusedSaves = new Set<string>()
  readonly #tryingAgain = new Set<string>()

  /**
   * Whether a save that was refused can be made again: the conversation is held as it was then or has only gone on, and
   * what is saved is still the copy that save went on from. So it left nothing behind (a full disk, a locked file), and
   * without another try every later word would be held back with it.
   */
  #mayTryAgain(key: string): boolean {
    const pending = this.#pending.get(key), authority = this.#authorities.get(key), refused = this.#retryHeld.get(key)
    if (!this.#refusedSaves.has(key) || !pending?.generation || authority?.generation !== pending.generation || this.#generationConflicts.has(key) ||
        (refused && (refused.generation !== pending.generation || refused.authorityEpoch !== pending.authorityEpoch)) ||
        this.#unboundWrites.has(key) || this.#writes.has(key) || this.#settling.has(key)) return false
    const { session } = pending
    return this.generationCurrent(session.runtime, session.id, pending.generation, session, pending.revision, pending.authorityEpoch) &&
      this.#baseStillMatches(session, this.#goesOnFrom(session, authority.base))
  }

  /**
   * Saves that were made and could not be read back, each with the copies it went on from. When it can be read again,
   * such a copy is no other writer's: what is saved next goes on from it.
   */
  readonly #unread = new Map<string, { readonly from: readonly DurableTranscriptBase[]; readonly identity: string }>()

  /** A save the database did not take, or one it took (`made`) and did not give back. */
  #noteRefused(key: string, made?: { readonly base: DurableTranscriptBase; readonly prepared: string | undefined }): void {
    this.#refusedSaves.add(key)
    if (!made?.prepared) return
    const before = this.#unread.get(key), { base } = made
    this.#unread.set(key, { from: [...(before && base.kind === 'body' && base.identity === before.identity ? before.from : []), base], identity: made.prepared })
  }

  /** The copy a save from `base` goes on from now. */
  #goesOnFrom(session: Session, base: DurableTranscriptBase): DurableTranscriptBase {
    const unread = this.#unread.get(keyOf(session.runtime, session.id))
    if (!unread?.from.some(one => isDeepStrictEqual(one, base))) return base
    const made: DurableTranscriptBase = { kind: 'body', identity: unread.identity }
    return this.#baseStillMatches(session, made) ? made : base
  }

  /** Flush a pending settle before reading, or await this conversation's in-flight write.
   * The writer reads rows directly and never calls this path, so it cannot wait on itself.
   */
  async #settle(runtime: RuntimeId, id: SessionId): Promise<void> {
    const key = keyOf(runtime, id)
    const inProgress = this.#settling.get(key)
    if (inProgress) { await inProgress; return this.#settle(runtime, id) }
    if (this.#protectedWrites.has(key) && this.#mayTryAgain(key)) {
      this.#protectedWrites.delete(key); this.#retryHeld.delete(key)
      if (this.#protectedNotified.delete(key)) this.#tryingAgain.add(key)
    }
    if (this.#protectedWrites.has(key)) throw new TranscriptSaveRefusedError('Transcript has protected changes that could not be saved')
    const pending = this.#pending.get(key)
    if (pending) {
      if (pending.generation) {
        const work = this.#settleGeneration(key, pending)
        this.#settling.set(key, work)
        try { await work } finally { if (this.#settling.get(key) === work) this.#settling.delete(key) }
        if (this.#protectedWrites.has(key)) throw new TranscriptSaveRefusedError('Transcript has protected changes that could not be saved')
        if (this.#pending.get(key) === pending) throw new Error('Transcript write authority is not established')
        return this.#settle(runtime, id)
      }
      clearTimeout(pending.timer)
      this.#pending.delete(key)
      await this.#write(pending.session, pending.insight)
      return
    }
    await this.#writes.get(key)?.catch(() => {})
  }

  /** Preserve committed history; only post-reopen turns still running may change. */
  #partialAppend(session: Session, authority: TranscriptAuthority, insight: readonly TurnInsightContext[]): Stored | undefined {
    const { base } = authority
    if (!session.partialHistory || base.kind !== 'body') return undefined
    try {
      const observed = this.#database.observe(session.runtime, session.id), stored = observed.stored
      if (observed.removed || !stored || observed.identity !== base.identity) return undefined
      const prefix = authority.partialPrefix ?? stored
      const expected = stored.turns.map(turn => (authority.hostNotices ?? []).reduce((held, notice) =>
        notice.turn === held.id ? reduceSession({ ...session, turns: [held] }, notice.event).turns[0]! : held, turn))
      if (prefix.turns.length > session.turns.length ||
          !expected.every((turn, index) =>
            (index >= prefix.turns.length && turn.status === 'inProgress') || isDeepStrictEqual(turn, session.turns[index])) ||
          !isDeepStrictEqual(stored.cwd ?? null, session.cwd ?? null) ||
          (prefix.turns.length === session.turns.length && !isDeepStrictEqual(stored.usage ?? null, session.usage ?? null))) return undefined
      const earlier = new Set(prefix.turns.map(turn => String(turn.id)))
      const contexts = new Map((stored.insight ?? []).map(value => [value.turn, value]))
      for (const value of insight) {
        const held = contexts.get(value.turn)
        if (held && earlier.has(value.turn) && !isDeepStrictEqual(held, value)) return undefined
        contexts.set(value.turn, value)
      }
      authority.partialPrefix ??= prefix
      return { ...stored, title: session.title, preview: session.preview, usage: session.usage, turns: session.turns, updatedAt: Math.max(stored.updatedAt ?? 0, session.updatedAt),
        ...(contexts.size ? { insight: [...contexts.values()] } : {}) }
    } catch { return undefined }
  }

  async #settleGeneration(key: string, pending: PendingWrite): Promise<void> {
    const readback = new DurableReadback(new TranscriptDatabase(this.#database.file))
    try { await this.#settleVerified(key, pending, readback) }
    finally { readback.close() }
  }

  async #settleVerified(key: string, pending: PendingWrite, readback: DurableReadback): Promise<void> {
    const generation = pending.generation!, session = structuredClone(pending.session), authority = this.#authorities.get(key)
    if (!authority) { clearTimeout(pending.timer); this.#unboundWrites.add(key); return }
    const hostNotices = authority.hostNotices
    authority.base = this.#goesOnFrom(session, authority.base)
    const partial = this.#partialAppend(session, authority, pending.insight)
    const allowPartial = !!partial
    if (authority.generation !== generation || !this.generationCurrent(session.runtime, session.id, generation, session, pending.revision, pending.authorityEpoch, allowPartial) || this.#retryHeld.has(key)) {
      this.#notifyProtected(session); return
    }
    clearTimeout(pending.timer); this.#pending.delete(key); this.#retryHeld.set(key, pending); this.#protectedWrites.add(key)
    const current = () => this.#authorities.get(key) === authority && this.generationCurrent(session.runtime, session.id, generation, session, pending.revision, pending.authorityEpoch, allowPartial)
    let prepared: string | undefined, written: readonly Turn[] | undefined, committed: string | undefined
    const saved = await this.#write(session, pending.insight, { expectedBase: authority.base, current, ...(partial ? { preserveStored: partial } : {}),
      prepared: (identity, turns) => { prepared = identity; written = turns }, committed: identity => {
        if (current() && this.#retryHeld.get(key) === pending && !this.#protectedNotified.has(key) &&
            !this.#generationConflicts.has(key) && this.#readsBack(readback, session, identity, written)) {
          committed = identity
          if (hostNotices) authority.hostNotices = authority.hostNotices?.filter(notice => !hostNotices.includes(notice))
          if (partial) {
            // Promote finished turns at the verified commit, before a queued
            // update can be checked against this new durable body.
            const running = session.turns.findIndex(turn => turn.status === 'inProgress')
            const length = Math.max(authority.partialPrefix?.turns.length ?? 0, running < 0 ? session.turns.length : running)
            authority.partialPrefix = { ...partial, turns: partial.turns.slice(0, length) }
          }
        }
      } })
    const next = this.#pending.get(key)
    // The old snapshot was current at the verified commit. A later event may
    // advance it while the write promise resolves; only that same owner's
    // current queued snapshot can continue from the still-exact committed row.
    const followed = !!committed && committed === prepared && this.#authorities.get(key) === authority &&
      this.#retryHeld.get(key) === pending && !this.#protectedNotified.has(key) && !this.#generationConflicts.has(key) &&
      !!next && next.generation === generation && next.authorityEpoch === pending.authorityEpoch &&
      this.generationCurrent(session.runtime, session.id, generation, next.session, next.revision, next.authorityEpoch,
        !!this.#partialAppend(next.session, { ...authority, base: { kind: 'body', identity: committed! } }, next.insight))
    if (saved && this.#retryHeld.get(key) === pending && !this.#protectedNotified.has(key) && !this.#generationConflicts.has(key) &&
        (current() || followed) && prepared &&
        // The commit was read back in full. Only a file nobody has written since can do without a second read,
        // which opens the path again: the first connection would follow a file that was moved away.
        ((committed === prepared && readback.untouched()) || this.#matchesStoredRow(session, prepared))) {
      const base: DurableTranscriptBase = { kind: 'body', identity: prepared }
      authority.base = base
      this.baseAdvanced(session.runtime, session.id, generation, base)
      // The callback can replace the owner or quarantine a conflicting body.
      // Do not clear or report settlement for state acquired during it.
      const queued = this.#pending.get(key)
      if (this.#authorities.get(key) !== authority || this.#retryHeld.get(key) !== pending ||
          this.#protectedNotified.has(key) || this.#generationConflicts.has(key) || (next && !queued) ||
          (queued && (queued.generation !== generation || queued.authorityEpoch !== pending.authorityEpoch ||
            !this.generationCurrent(session.runtime, session.id, generation, queued.session, queued.revision, queued.authorityEpoch,
              !!this.#partialAppend(queued.session, authority, queued.insight)))) ||
          (!queued && !current())) {
        this.#notifyProtected(session)
        return
      }
      this.#retryHeld.delete(key); this.#protectedWrites.delete(key)
      this.#protectedNotified.delete(key); this.#tryingAgain.delete(key); this.#refusedSaves.delete(key); this.#unread.delete(key)
      if (queued) this.record(queued.session, { insight: queued.insight, generation: queued.generation, revision: queued.revision, authorityEpoch: queued.authorityEpoch })
      this.onProtectionSettled(session.runtime, session.id)
      return
    }
    // Not where another body was set against this one meanwhile: that is no fault of the save.
    if (!saved || (!this.#protectedNotified.has(key) && !this.#generationConflicts.has(key))) this.#noteRefused(key, saved ? { base: authority.base, prepared } : undefined)
    this.#notifyProtected(session)
    if (!this.#pending.has(key)) { this.#pending.set(key, pending); this.#retryHeld.delete(key) }
  }

  async #read(runtime: RuntimeId, id: SessionId): Promise<Stored | null> {
    await this.#settle(runtime, id)
    if (this.#protectedWrites.has(keyOf(runtime, id))) return null
    try { return this.#database.read(runtime, id) }
    catch { return null }
  }

  /** Read a released body synchronously before folding an arriving event. */
  readRetainedTurns(runtime: RuntimeId, id: SessionId): readonly Turn[] | null {
    const key = keyOf(runtime, id)
    if (this.#protectedWrites.has(key) || this.#pending.has(key) || this.#writes.has(key)) return null
    try {
      if (this.#database.isRemoved(runtime, id)) return null
      return this.#database.read(runtime, id)?.turns ?? null
    } catch { return null }
  }

  readRetainedTurnsAtBase(runtime: RuntimeId, id: SessionId, identity: string): readonly Turn[] | null {
    const key = keyOf(runtime, id)
    if (this.#protectedWrites.has(key) || this.#unboundWrites.has(key) || this.#pending.has(key) || this.#writes.has(key)) return null
    const verifier = new TranscriptDatabase(this.#database.file)
    try {
      const observed = verifier.observe(runtime, id)
      return !observed.removed && observed.stored && observed.identity === identity ? observed.stored.turns : null
    } catch { return null }
    finally { verifier.close() }
  }

  /** What a conversation's saved copy is known by, whatever form it was saved in. */
  savedBase(runtime: RuntimeId, id: SessionId): DurableTranscriptBase | undefined {
    const saved = this.readOtherBody(runtime, id, '')
    return saved ? { kind: 'body', identity: saved.identity } : undefined
  }

  /**
   * The body kept now, where it is another than the one with `identity`: a read brought the agent's record into it, or
   * another writer did. Mostly it is a newer one; it can be older and shorter (a backup put back), and then it counts
   * all the same, since it is what is kept. Null where it is still that one, where it cannot be read, and while a write
   * of it is on its way.
   */
  readOtherBody(runtime: RuntimeId, id: SessionId, identity: string): { readonly stored: Stored; readonly identity: string } | null {
    const key = keyOf(runtime, id)
    if (this.#protectedWrites.has(key) || this.#unboundWrites.has(key) || this.#pending.has(key) || this.#writes.has(key)) return null
    const reader = new TranscriptDatabase(this.#database.file)
    try {
      const observed = reader.observe(runtime, id)
      return !observed.removed && observed.stored?.turns.length && observed.identity && observed.identity !== identity
        ? { stored: observed.stored, identity: observed.identity } : null
    } catch { return null }
    finally { reader.close() }
  }

  /**
   * Whether the conversation's latest kept turn was stopped. The registry forgets a conversation when the desk
   * restarts; this is how a stopped chat still reads Stopped afterwards. Unknown or unreadable storage reads not stopped.
   */
  lastTurnStopped(runtime: RuntimeId, id: SessionId): boolean {
    try { return !this.#database.isRemoved(runtime, id) && this.#database.lastTurnInterrupted(runtime, id) }
    catch { return false }
  }

  /** Metadata of a verified stored body, including conversations with no turns. */
  async readSummary(runtime: RuntimeId, id: SessionId): Promise<SessionSummary | null> {
    const stored = await this.#read(runtime, id)
    return stored ? { ...summaryOf(stored), runtime, id } : null
  }

  /** Historical metadata is unavailable, not person-caused, when an old file has none. */
  async readInsight(runtime: RuntimeId, id: SessionId): Promise<readonly TurnInsightContext[] | null> {
    const stored = await this.#read(runtime, id)
    return stored?.insight ?? null
  }

  /** Fingerprint and body are committed together; a failed refresh never blesses a stale body. */
  async source(runtime: RuntimeId, id: SessionId): Promise<SessionSource | null> {
    await this.#settle(runtime, id)
    if (this.#protectedWrites.has(keyOf(runtime, id))) return null
    return this.#database.notedSource(runtime, id) ?? this.#storedSource(runtime, id)
  }

  /**
   * Saves what waits of a conversation, and notes which state of its agent's file is in the copy then. The copy itself
   * is the conversation's own to write. Without a note, where it could not be saved or is not that body any more
   * (`still`), the agent is asked again the next time.
   */
  async noteSource(runtime: RuntimeId, id: SessionId, source: SessionSource | null, still: () => boolean): Promise<void> {
    try {
      await this.#settle(runtime, id)
      if (source && still()) this.#database.noteSource(runtime, id, source)
    } catch (error) { this.log('the state of an agent\'s file was not noted', { session: id, error: String(error) }) }
  }

  #storedSource(runtime: RuntimeId, id: SessionId): SessionSource | null {
    return this.#database.source(runtime, id)
  }

  /** The copy of each conversation this desk wrote last, by its identity. */
  readonly #written = new Map<string, string>()

  /** Whether this desk has itself saved a newer copy than `base` since: another read of the chat did, or what was said in it. */
  #overtaken(runtime: RuntimeId, id: SessionId, base: DurableTranscriptBase): boolean {
    const written = this.#written.get(keyOf(runtime, id))
    if (!written || (base.kind === 'body' && base.identity === written)) return false
    try { return this.#database.observe(runtime, id).identity === written } catch { return false }
  }

  /**
   * Persist only after enrich; omitted work turns, items, search and context leave together. With `giveWay`, a read that
   * this desk's own newer copy overtook leaves that copy alone and answers null: it holds nothing which a read made now
   * would not.
   */
  async refresh(session: Session, source: SessionSource | null, observedBase?: DurableTranscriptBase, check: () => void = () => {}, giveWay = false): Promise<{ saved: true; base: DurableTranscriptBase } | { saved: false; base: DurableTranscriptBase } | null> {
    await this.#settle(session.runtime, session.id)
    check()
    const key = keyOf(session.runtime, session.id)
    if (this.#protectedWrites.has(key)) throw new TranscriptSaveRefusedError('Transcript has protected changes that could not be saved')
    const retained = new Set(session.turns.map(turn => String(turn.id)))
    const contexts = (this.#insight.get(key) ?? []).filter(context => retained.has(context.turn))
    const base = observedBase ?? (session.partialHistory ? undefined : this.observeBase(session, true))
    let prepared: string | undefined, gave = false
    const written = base ? await this.#write(session, [], { source, expectedBase: base, current: () => {
      check()
      return !(gave = giveWay && this.#overtaken(session.runtime, session.id, base))
    }, prepared: identity => { prepared = identity } }) : false
    check()
    if (gave) return null
    if (!base || !written || !prepared || !this.#matchesStoredRow(session, prepared)) {
      // A read that could not be saved holds nothing back. What the desk has goes on being saved from the copy that is
      // there, and whoever keeps this read saves it from that copy as well.
      if (written && base) this.#noteRefused(key, { base, prepared })
      if (!this.#anothersCopy(session, base, written ? prepared : undefined)) {
        if (base) return { saved: false, base }
        throw new TranscriptSaveRefusedError('The saved conversation cannot be read now')
      }
      this.#notifyProtected(session)
      const timer = setTimeout(() => {}, 0); timer.unref()
      const held = { timer, session, insight: this.#insight.get(key) ?? [] }
      if (!this.#pending.has(key)) this.#pending.set(key, held)
      else if (!this.#retryHeld.has(key)) this.#retryHeld.set(key, held)
      if (base && this.#baseStillMatches(session, base)) return { saved: false, base }
      throw new TranscriptSaveRefusedError('Transcript refresh could not be verified; changes are protected')
    }
    check()
    this.#unread.delete(key)
    if (contexts.length) this.#insight.set(key, contexts)
    else this.#insight.delete(key)
    return { saved: true, base: { kind: 'body', identity: prepared } }
  }

  /** Whether a copy is there that is neither `base` nor what was `made` from it. One that cannot be read now says nothing. */
  #anothersCopy(session: Session, base: DurableTranscriptBase | undefined, made: string | undefined): boolean {
    const reader = new TranscriptDatabase(this.#database.file)
    try {
      const { identity, removed, bodyPresent } = reader.observe(session.runtime, session.id)
      if (removed || !base) return true
      if (made !== undefined && identity === made) return false
      return base.kind === 'missing' ? bodyPresent : identity !== base.identity
    } catch (error) { return error instanceof InvalidTranscriptBodyError || error instanceof NewerTranscriptFormatError }
    finally { reader.close() }
  }

  /** Compare the current durable base without settling or changing a live body. */
  matchesBase(session: Session, base: DurableTranscriptBase): boolean {
    return this.#baseStillMatches(session, base)
  }

  #baseStillMatches(session: Session, base: DurableTranscriptBase): boolean {
    const verifier = new TranscriptDatabase(this.#database.file)
    try {
      const observed = verifier.observe(session.runtime, session.id)
      if (observed.removed) return false
      if (base.kind === 'missing') return !observed.bodyPresent
      return !!observed.stored && observed.identity === base.identity
    } catch { return false }
    finally { verifier.close() }
  }

  /**
   * A session rebuilt purely from what the host stored, for when the backend
   * cannot serve it at all — an ACP agent restarted out of its idle sessions,
   * a Codex build that refuses its own rollout. Read-only by nature: idle,
   * no settings, no options. Null when the host never watched this session.
   */
  async recover(runtime: RuntimeId, id: SessionId): Promise<Session | null> {
    return (await this.recoverSaved(runtime, id))?.session ?? null
  }

  /** The same, with when it was saved: the last moment a turn it holds as still running is known to have run. */
  async recoverSaved(runtime: RuntimeId, id: SessionId): Promise<{ session: Session; savedAt: number } | null> {
    const stored = await this.#read(runtime, id)
    if (!stored || stored.turns.length === 0) return null
    return { savedAt: stored.savedAt, session: {
      id,
      runtime,
      cwd: stored.cwd ?? '',
      status: { type: 'idle' },
      ...datesOf(stored),
      itemsLoaded: true,
      turns: stored.turns,
      ...(stored.title !== undefined ? { title: stored.title } : {}),
      ...(stored.preview !== undefined ? { preview: stored.preview } : {}),
      ...(stored.usage != null ? { usage: stored.usage } : {}),
    } }
  }

  /**
   * The backend's read, with what the host remembers folded in. Items are
   * merged per turn, and the last usage is restored when the read carried
   * none; nothing else about the session changes.
   */
  async enrich(session: Session): Promise<Session> {
    const stored = await this.#read(session.runtime, session.id)
    return this.#enrichFromStored(session, stored, stored?.savedAt ?? null)
  }

  /** The base belongs to this individual read, never to a shared session-key slot. */
  async enrichForRefresh(session: Session): Promise<{ session: Session; base: DurableTranscriptBase | undefined }> {
    await this.#settle(session.runtime, session.id)
    let stored: Stored | null = null, base: DurableTranscriptBase | undefined
    if (!this.#protectedWrites.has(keyOf(session.runtime, session.id))) try {
      const observed = this.#database.observe(session.runtime, session.id)
      stored = observed.stored
      if (observed.identity) base = { kind: 'body', identity: observed.identity }
      else if (!observed.removed && !session.partialHistory && !observed.bodyPresent) base = { kind: 'missing' }
    } catch { /* An unavailable or undecodable base is not known missing. */ }
    return { session: this.#enrichFromStored(session, stored, stored?.savedAt ?? null), base }
  }

  /** Enrich a non-conflicting synchronous replay before it can queue a write. */
  enrichReplay(session: Session, held: Session): Session {
    return held.itemsLoaded ? this.#enrichFromStored(session, held, held.updatedAt) : session
  }

  #enrichFromStored(session: Session, stored: Pick<Stored, 'turns' | 'usage' | 'title' | 'preview'> | null, savedAt: number | null = null): Session {
    if (!stored) return session
    // A reopen that replayed nothing is as silent about the name and the
    // opening ask the agent gave before as about the turns: an agent that
    // names a conversation only in its listing has not been asked yet. The
    // kept ones stand, or the first append after the reopen would differ
    // from the stored body in its face and every later write be refused.
    if (session.partialHistory) {
      if (session.title == null && stored.title != null) session = { ...session, title: stored.title }
      if (session.preview == null && stored.preview != null) session = { ...session, preview: stored.preview }
    }
    // A backend that answers with no turns at all — an ACP agent restarted
    // out of its idle sessions serves the session but not its past — is not
    // making a claim about history the way a rollback is; the host watched
    // the turns happen, so they stand in whole.
    if (session.turns.length === 0 && stored.turns.length > 0) {
      return { ...session, turns: stored.turns, ...(session.usage ? {} : stored.usage != null ? { usage: stored.usage } : {}) }
    }
    // A read that begins at a reopen that replayed nothing is silent about
    // the turns before it; the stored ones ahead of the first turn it shares
    // stand in for them, so a reply after the reopen never shortens the
    // conversation the desk kept.
    if (session.partialHistory) {
      const readIds = new Set(session.turns.map((turn) => turn.id))
      const firstShared = stored.turns.findIndex((turn) => readIds.has(turn.id))
      const earlier = stored.turns.slice(0, firstShared === -1 ? stored.turns.length : firstShared)
      if (earlier.length > 0) session = { ...session, turns: [...earlier, ...session.turns] }
    }
    // Provenance belongs to a message even when replay changes its turn.
    // Restore it before turn pairing, without copying the old segmentation.
    const recordedTurns = withDeskContext(session.turns, stored.turns)
    if (recordedTurns !== session.turns) session = { ...session, turns: recordedTurns }
    // A turn that gave up for want of a connection. The agent's record calls it completed, with the desk's sentence
    // where its own error stood (the bridge puts it there, so that the turn stays a turn). The failure the desk saw
    // is what stands, for the same request only.
    if (stored.turns.some(turn => turn.status === 'failed' && turn.error?.code === 'network') && session.turns.length === stored.turns.length) {
      const turns = session.turns.map((turn, index) => {
        const kept = stored.turns[index]!
        if (turn.status !== 'completed' || kept.status !== 'failed' || kept.error?.code !== 'network') return turn
        const items = turn.items.filter(item => item.type !== 'assistantMessage' || !isNoConnectionMessage(item.text))
        if (items.length === turn.items.length || !isDeepStrictEqual(requestsOf(kept), requestsOf(turn))) return turn
        return { ...turn, items, status: kept.status, error: kept.error, ...(kept.model ? { model: kept.model } : {}) }
      })
      if (turns.some((turn, i) => turn !== session.turns[i])) session = { ...session, turns }
    }
    // A replay may label a rejected request completed and return just the prompt.
    // Preserve the observed failure only for the same request, never a reply or a retry.
    if (stored.turns.some(turn => turn.status === 'failed') && session.turns.length === stored.turns.length) {
      const turns = session.turns.map((turn, index) => {
        const kept = stored.turns[index]!
        if (turn.status !== 'completed' || kept.status !== 'failed' || isCutOff(kept) ||
          !turn.items.length || !turn.items.every(item => item.type === 'userMessage') || turn.plan || turn.diff) return turn
        if (!isDeepStrictEqual(requestsOf(kept), requestsOf(turn))) return turn
        if (kept.id !== turn.id && session.turns.length > 1) return turn
        return { ...turn, status: kept.status, ...(kept.error ? { error: kept.error } : {}), ...(kept.model ? { model: kept.model } : {}) }
      })
      if (turns.some((turn, i) => turn !== session.turns[i])) session = { ...session, turns }
    }
    const prose = reconcileProseReplay(session, stored)
    if (prose.kind === 'reconciled') {
      const usage = prose.advanced ? null : restorableUsage(session, stored, pairTurns(session.turns, stored.turns))
      return usage ? { ...prose.session, usage } : prose.session
    }
    if (prose.kind === 'ambiguous') return session
    const pairs = pairTurns(session.turns, stored.turns)
    // Where each item the read knows about lives. A stored turn that would
    // bring an item some other read turn already shows is a split the
    // pairing could not see — pasting it would show the item twice.
    const homes = new Map<string, Turn>()
    for (const turn of session.turns) {
      for (const entry of turn.items) homes.set(String(entry.id), turn)
    }
    let changed = false
    const turns = session.turns.map((turn) => {
      const kept = pairs.get(turn)
      if (!kept) return turn
      // What the host itself put in the turn. The backend has never heard of
      // a publication, so a read that otherwise wins on count — a Codex
      // rollout that stored more than it streamed — would drop the row the
      // host recorded. Put back at its place, whichever list stands.
      const published = publicationsIn(kept.items)
      // A replay can omit a tool step and renumber the answer that followed
      // it. Match unique identical replies within the same proven exchange
      // before preserving the saved-only steps alongside the replay.
      const prompts = (items: readonly AgentItem[]) => items.flatMap(item =>
        item.type === 'userMessage' ? [[item.id, item.content]] : [])
      const storedPrompts = prompts(kept.items)
      const sameExchange = storedPrompts.length > 0 && isDeepStrictEqual(storedPrompts, prompts(turn.items))
      const matchingReplies = (items: readonly AgentItem[], text: string) => items.filter(item =>
        item.type === 'assistantMessage' && item.text === text)
      const carry = (items: readonly AgentItem[]): readonly AgentItem[] => {
        const enriched = items.map(item => {
          const previous = kept.items.filter(candidate => candidate.id === item.id)
          if (previous.length === 1) return mergeReplayItem(previous[0]!, item)
          if (!sameExchange || item.type !== 'assistantMessage' || !item.text.trim()) return item
          const replies = matchingReplies(kept.items, item.text)
          if (replies.length !== 1 || homes.has(String(replies[0]!.id)) || matchingReplies(items, item.text).length !== 1) return item
          const saved = replies[0]!
          return mergeReplayItem(saved, { ...item, id: saved.id })
        })
        const restored = enriched.some((item, index) => item !== items[index]) ? enriched : items
        const classified = preserveDeskContext(preserveNoticeItems(restored, kept.items, true), kept.items)
        return published.every(({ item }) => classified.some((entry) => entry.id === item.id))
          ? classified
          : withPublications(classified, published)
      }
      // Use the same id merge regardless of counts. Do not copy an item the
      // runtime moved to another turn. Insert each new replay run immediately
      // after its preceding shared neighbour (or before all saved items).
      const replay = carry(turn.items)
      const byId = new Map(replay.map(item => [item.id, item]))
      // A split turn cannot claim the missing items' placement. Likewise a
      // renumbered, equally full turn may use fresh message ids for the same
      // prose. Preserve the existing segmentation guard in those cases.
      const moved = kept.items.some(item => homes.has(String(item.id)) && homes.get(String(item.id)) !== turn)
      const restoreMissing = !moved && (kept.id === turn.id || kept.items.length > turn.items.length)
      const retainedIds = new Set<AgentItem['id']>()
      const retained = (restoreMissing ? kept.items : replay).filter(item => {
        if (retainedIds.has(item.id)) return false
        retainedIds.add(item.id)
        return true
      })
      const storedIds = new Set(retained.map(item => item.id))
      const additions = new Map<AgentItem['id'] | null, AgentItem[]>()
      let anchor: AgentItem['id'] | null = null
      for (const item of replay) {
        if (storedIds.has(item.id)) anchor = item.id
        else {
          const group = additions.get(anchor) ?? []
          group.push(item)
          additions.set(anchor, group)
        }
      }
      const items = [...(additions.get(null) ?? []), ...retained.flatMap(item => [byId.get(item.id) ?? item, ...(additions.get(item.id) ?? [])])]
      // The host's own stored time, never the backend read's: a replay
      // that opens this turn again re-stamps `startedAt` at the moment it
      // was replayed (see the ACP adapter), and letting that win would
      // re-date a turn from months ago to today every time the session is
      // reopened -- and, since desk turn counting buckets by day, count it
      // again on whatever day it happens to be reopened (#1047 review).
      // A duration is the backend's where it measured one; an ACP load
      // measures nothing, and a replay as full as the stored turn used to
      // drop the time the desk watched it take (#2044). The completion time
      // only fills a gap the same way: a read with its own end time keeps it,
      // and a turn the read still has running (or has re-opened on the same
      // id) is not ended, whatever the stored copy says.
      // The plan and diff the host recorded fill in for a read silent on them,
      // as the branch below already does. Only what the host holds is laid
      // over: a turn with nothing to add stays the read's own object, so an
      // unchanged read writes nothing. A turn the read split differently is
      // not the one that was timed.
      const recorded = moved ? {} : {
        ...(turn.model === undefined && kept.model !== undefined ? { model: kept.model } : {}),
        ...(kept.startedAt != null ? { startedAt: kept.startedAt } : {}),
        ...(turn.completedAt == null && turn.status !== 'inProgress' && kept.completedAt != null ? { completedAt: kept.completedAt } : {}),
        ...(turn.durationMs == null && kept.durationMs != null ? { durationMs: kept.durationMs } : {}),
        // Only the desk heard the connection go.
        ...(turn.connectionGaps === undefined && kept.connectionGaps !== undefined ? { connectionGaps: kept.connectionGaps } : {}),
        ...(turn.plan === undefined && kept.plan !== undefined ? { plan: kept.plan } : {}),
        ...(turn.diff == null && kept.diff != null ? { diff: kept.diff } : {}),
      }
      const enriched = !restoreMissing || kept.items.length <= turn.items.length ? { ...turn, items, ...recorded } : {
        ...kept,
        ...turn,
        items,
        diff: turn.diff ?? kept.diff ?? null,
        plan: turn.plan ?? kept.plan,
        startedAt: kept.startedAt ?? turn.startedAt ?? null,
        completedAt: kept.completedAt ?? turn.completedAt ?? null,
        ...recorded,
      }
      // A backend that replays a turn the quit cut sees only that nothing
      // follows it, and says it completed. The host watched it end — or
      // watched it start and never end, which a crash leaves — and that
      // account of how it ended stands, with the time the host measured.
      // A backend that marks such a turn interrupted instead (Codex, after its process died with the desk) is the
      // same case: without the host's account it had no end, and its "Stopped after" counted on from now (#2701).
      const unended = turn.status === 'completed' || (turn.status === 'interrupted' && (kept.status === 'inProgress' || isCutOff(kept)))
      const ended = !moved && unended ? cutOverlay(kept, savedAt, this.hasRunningTurn(session.runtime, session.id))
        : !moved && turn.status === 'interrupted' && kept.status === 'interrupted' && kept.interruptedItems?.length && !turn.interruptedItems?.length
          ? { interruptedItems: kept.interruptedItems } : null
      const overlaid = ended ? { ...enriched, ...ended } : enriched
      // A step the Stop cut keeps the output the host recorded, which never
      // holds the agent's model-facing cancellation note (#2370); a replay
      // rebuilds that note as output, so the recorded result stands over it.
      const stopped = overlaid.status === 'interrupted' && kept.status === 'interrupted' ? new Set(kept.interruptedItems ?? []) : null
      const recordedResult = (id: string): AgentItem | undefined => kept.items.find(one => String(one.id) === id)
      const final = stopped?.size
        ? { ...overlaid, items: overlaid.items.map(item => {
            // A call is kept as a tool call (`result`) or, once projected, as
            // a command (`output`): either way the recorded output stands.
            const field = item.type === 'toolCall' ? 'result' : item.type === 'command' ? 'output' : null
            if (!field || !stopped.has(String(item.id)) || !stepWasStopped(item, kept)) return item
            const saved = recordedResult(String(item.id)) as Record<string, unknown> | undefined
            const recorded = saved?.['type'] === item.type ? saved[field] : undefined
            const replayed = (item as unknown as Record<string, unknown>)[field]
            if (recorded === replayed) return item
            const { [field]: _replayed, ...rest } = item as unknown as Record<string, unknown>
            return (recorded !== undefined ? { ...rest, [field]: recorded } : rest) as unknown as AgentItem
          }) }
        : overlaid
      if (isDeepStrictEqual(final, turn)) return turn
      changed = true
      return final
    })
    // These rows are host-owned and have no vendor turn to pair with.
    // Keep only their missing items; omitted work turns still belong to rollback.
    for (let index = 0; index < stored.turns.length; index++) {
      const held = stored.turns[index]!
      if (!isNoticeTurn(held) || turns.some(turn => turn.id === held.id)) continue
      const items = held.items.filter(item => item.type === 'notice' && !homes.has(String(item.id)))
      if (items.length === 0) continue
      const next = stored.turns.slice(index + 1).find(turn => turns.some(read => read.id === turn.id))
      const at = next ? turns.findIndex(turn => turn.id === next.id) : turns.length
      turns.splice(at, 0, { ...held, items })
      changed = true
    }
    const usage = prose.advanced ? null : restorableUsage(session, stored, pairs)
    const told = stopsOnce(turns)
    if (!changed && !usage && told === turns) return session
    return { ...session, turns: told, ...(usage ? { usage } : {}) }
  }

  /**
   * Search every stored transcript for the words themselves.
   *
   * This is the one search that treats every agent the same, because it reads
   * what the host watched rather than asking anyone. The adapters' own
   * searches also find what an agent keeps for itself, which is why neither
   * the palette nor the sidebar's filter asks them.
   *
   * What is searched is what a person would call the conversation: their own
   * messages and the agent's answers. Tool output is opt-in; reasoning and
   * client scaffolding stay excluded — matching a conversation on
   * a word that appears only in a command's stderr surprises more than it
   * helps. Matches are returned newest conversation first, so a result cap
   * keeps the newest matches.
   */
  async search(query: string, options?: SearchOptions): Promise<readonly TranscriptHit[]> {
    return (await this.searchPage(query, options)).hits
  }

  async searchPage(query: string, options: SearchOptions = {}): Promise<{ hits: TranscriptHit[]; complete: boolean }> {
    const limit = Math.max(0, Math.floor(options.limit ?? 20))
    const needle = query.trim().toLowerCase()
    const hits: TranscriptHit[] = []
    if (!needle || !limit) return { hits, complete: true }
    const now = () => performance.now()
    const log = this.log
    const complete = await this.#scanSearch(needle, {
      includeTools: options.includeTools === true, now, deadline: now() + SEARCH_TIME,
      *visit(row, db) {
        const message = row.kind === 'assistantMessage' || row.kind === 'userMessage'
        const hit = lineMatch(message ? row.text : row.text.slice(0, TOOL_INDEX_CAP), needle, message)
        if (!hit) return 'continue'
        try {
          const body = db.prepare('SELECT payload FROM bodies WHERE runtime=? AND id=?').get(row.runtime, row.id)
          const facts = readTranscriptFacts(String(body?.payload))
          if (!facts) return 'next'
          // Older bodies can lack a preview. Walk those user messages in the same time slices.
          const preview = facts.preview ?? (yield* searchPreview(db, row.runtime, row.id))
          const summary = summaryOf({ ...facts, turns: [], preview })
          if (hits.length === limit) return 'stop'
          hits.push({ summary, ...hit, source: message ? 'message' : 'tool' })
        } catch (error) {
          if (!(error instanceof InvalidTranscriptBodyError || error instanceof NewerTranscriptFormatError)) throw error
          log('invalid transcript omitted from search', { runtime: row.runtime, session: row.id, error: String(error) })
        }
        return 'next'
      },
    })
    return { hits, complete }
  }

  /**
   * The same search for a paired phone: messages only, at most one hit for each conversation `accept` admits.
   * Redact the whole message before choosing a line, so a value hidden across several lines stays hidden.
   * If `pick` declines a line, try the next one and then the conversation's next message.
   */
  async searchMessages<T>(query: string, options: { readonly limit: number; readonly deadline: number; readonly now: () => number;
    readonly accept: (runtime: string, id: string) => boolean;
    readonly view: (message: string) => string;
    readonly pick: (found: { runtime: string; id: string; role: 'person' | 'agent'; line: string }) => T | null }): Promise<{ hits: T[]; complete: boolean }> {
    const needle = query.trim().toLowerCase()
    const limit = Math.max(0, Math.floor(options.limit))
    const hits: T[] = []
    if (!needle || !limit) return { hits, complete: true }
    const complete = await this.#scanSearch(needle, {
      ...options, includeTools: false,
      *visit(row) {
        for (const found of matchingLines(options.view(row.text), needle, true)) {
          yield
          const hit = options.pick({ runtime: row.runtime, id: row.id, role: row.kind === 'userMessage' ? 'person' : 'agent', line: found.line })
          if (hit === null) continue
          // A full page is only incomplete when another readable conversation matches or time runs out.
          if (hits.length === limit) return 'stop'
          hits.push(hit)
          return 'next'
        }
        return 'continue'
      },
    })
    return { hits, complete }
  }

  async #scanSearch(needle: string, options: SearchScan & { deadline: number; now: () => number }): Promise<boolean> {
    const { deadline, now } = options
    if (now() >= deadline) return false
    const sliceStart = performance.now()
    const db = this.#database.openReader()
    try {
      // Keep one read snapshot across yields, on a connection independent of the host's writes.
      db.exec('BEGIN')
      const scan = this.#searchSteps(db, needle, options)
      try {
        let yieldAt = sliceStart + SEARCH_SLICE
        for (;;) {
          if (performance.now() >= yieldAt) {
            await yieldToHost()
            yieldAt = performance.now() + SEARCH_SLICE
          }
          if (now() >= deadline) return false
          const step = scan.next()
          if (step.done) return step.value && now() < deadline
        }
      } finally { scan.return(false) }
    } finally { db.close() }
  }

  *#searchSteps(db: DatabaseSync, needle: string, options: SearchScan): Generator<void, boolean> {
    const { includeTools, accept, visit } = options
    const matchingText = `CASE
      WHEN instr(message_text,?)>0 THEN text
      ${includeTools ? `WHEN instr(tool_text,?)>0 THEN substr(text,1,${TOOL_INDEX_CAP})` : ''}
      ELSE NULL END AS text`
    const params = includeTools ? [needle, needle] : [needle]
    const rowids = yield* indexedSearchRowids(db, needle, includeTools)
    if (rowids !== null) {
      if (rowids.length === 0) return true
      const candidates = yield* orderedSearchCandidates(db, rowids)
      const item = db.prepare(`SELECT kind,${matchingText} FROM items WHERE rowid=?`)
      let session: SearchCandidate | undefined
      let settled = false
      for (const candidate of candidates) {
        yield
        const { runtime, id, rowid } = candidate
        if (session?.runtime !== runtime || session.id !== id) {
          session = candidate
          settled = accept?.(runtime, id) === false
        }
        if (settled) continue
        const row = item.get(...params, rowid)
        if (!row || row.text === null) continue
        const action = yield* visit({ runtime, id, kind: String(row.kind), text: String(row.text) }, db)
        if (action === 'stop') return false
        settled = action === 'next'
      }
      return true
    }

    // Short terms and large posting lists walk in result order. Surface even nonmatches
    // as steps and skip the rest of a session once its result is settled.
    const sessions = db.prepare(`SELECT runtime,id FROM sessions INDEXED BY sessions_search_order
      WHERE origin='desk' AND removed_at IS NULL ORDER BY saved_at DESC,runtime,id`)
    const hasBody = db.prepare('SELECT 1 FROM bodies WHERE runtime=? AND id=?')
    const turns = db.prepare(`SELECT turn_id FROM turns INDEXED BY turns_search_order WHERE runtime=? AND id=? ORDER BY seq`)
    const items = db.prepare(`SELECT kind,${matchingText}
      FROM items INDEXED BY items_search_order WHERE runtime=? AND id=? AND turn_id=? ORDER BY position,seq`)
    sessions: for (const session of sessions.iterate()) {
      yield
      const runtime = String(session.runtime), id = String(session.id)
      if (accept?.(runtime, id) === false || !hasBody.get(runtime, id)) continue
      for (const turn of turns.iterate(runtime, id)) {
        yield
        for (const row of items.iterate(...params, runtime, id, turn.turn_id!)) {
          yield
          if (row.text === null) continue
          const action = yield* visit({ runtime, id, kind: String(row.kind), text: String(row.text) }, db)
          if (action === 'stop') return false
          if (action === 'next') continue sessions
        }
      }
    }
    return true
  }

  /** Every retained body in the existing version-1 backup shape. An unreadable database refuses the backup. */
  async exportAll(): Promise<readonly { runtime: string; id: string; data: unknown }[]> {
    await this.flush()
    try { return this.#export() }
    catch (error) { throw unexported(error) }
  }

  #export(runtime?: string): { runtime: string; id: string; data: unknown }[] {
    const rows = this.#database.db.prepare(`SELECT b.runtime,b.id,s.origin,s.last_opened_at FROM bodies b
      JOIN sessions s ON s.runtime=b.runtime AND s.id=b.id${runtime === undefined ? '' : ' WHERE b.runtime=?'} ORDER BY b.runtime,b.id`)
      .all(...(runtime === undefined ? [] : [runtime]))
    return rows.map(row => {
      const data = this.#database.read(String(row.runtime), String(row.id))
      if (!data) throw new Error('A stored transcript is invalid; its runtime export cannot replace the ledger window')
      return { runtime: String(row.runtime), id: String(row.id), data: row.origin === 'imported'
        ? { ...data, origin: 'imported', lastOpenedAt: Number(row.last_opened_at) } : data }
    })
  }

  /** An unavailable runtime store never replaces an already-counted ledger window. */
  async exportRuntime(runtime: string): Promise<readonly { runtime: string; id: string; data: unknown }[]> {
    await this.flush()
    if (!this.#database.db.prepare('SELECT 1 FROM meta WHERE key=?').get(`transcripts:runtime:${runtime}`)) {
      throw new MissingTranscriptRuntimeError('Transcript runtime has no stored conversations')
    }
    return this.#export(runtime)
  }

  /**
   * Puts one transcript from a backup into the store, additively and
   * verified. `skipped` when the local copy is at least as new — a restore
   * must never roll a conversation backwards — `refused` when the data is
   * not a transcript, and `restored` only after the written body was read
   * back and matched.
   */
  async importOne(
    runtime: string,
    id: string,
    data: unknown,
  ): Promise<'restored' | 'skipped' | 'refused'> {
    const incoming = data as Partial<Stored> & { origin?: 'desk' | 'imported'; lastOpenedAt?: number }
    if (
      typeof incoming !== 'object' ||
      incoming === null ||
      incoming.version !== FORMAT ||
      !Array.isArray(incoming.turns) ||
      incoming.turns.some((turn) => typeof turn !== 'object' || turn === null || !Array.isArray(turn.items)) ||
      typeof incoming.savedAt !== 'number' ||
      (incoming.origin !== undefined && incoming.origin !== 'desk' && incoming.origin !== 'imported') ||
      (incoming.lastOpenedAt !== undefined && (!Number.isFinite(incoming.lastOpenedAt) || incoming.lastOpenedAt < 0))
    ) {
      return 'refused'
    }
    await this.#settle(runtime as RuntimeId, id as SessionId)
    if (this.#protectedWrites.has(keyOf(runtime as RuntimeId, id as SessionId))) return 'refused'
    let existing: Stored | null, base: DurableTranscriptBase
    try {
      const observed = this.#database.observe(runtime, id)
      existing = observed.stored
      if (observed.removed || (observed.bodyPresent && !existing)) return 'refused'
      if (existing && existing.savedAt >= incoming.savedAt) return 'skipped'
      base = observed.identity ? { kind: 'body', identity: observed.identity } : { kind: 'missing' }
    } catch { return 'refused' }
    const { origin, lastOpenedAt, ...stored } = incoming
    try {
      this.#database.write(stored as Stored, runtime as RuntimeId, id as SessionId, { source: null, origin, lastOpenedAt, expectedBase: base, expectedSavedAt: existing?.savedAt ?? null })
      this.onDurableChange(runtime as RuntimeId, id as SessionId, 'import')
      this.#snapshots.schedule()
    }
    catch { return 'refused' }
    const verifier = new TranscriptDatabase(this.#database.file)
    try {
      const observed = verifier.observe(runtime, id), written = observed.stored
      if (!written || observed.removed || written.savedAt !== incoming.savedAt || observed.identity !== durableStateIdentity(stored as Stored, null)) return 'refused'
    } catch { return 'refused' }
    finally { verifier.close() }
    // Notify after verification: cache eviction may remove this body at once.
    this.onWrite()
    return 'restored'
  }

  /** Preserve the final write before opening the Remove Undo window. */
  async flushSession(runtime: RuntimeId, id: SessionId): Promise<void> { await this.#settle(runtime, id) }

  removedBodies(): readonly { runtime: RuntimeId; id: SessionId; removed_at: number }[] { return this.#database.removedBodies() }

  async sweepRemoved(before: number): Promise<void> {
    for (const row of this.removedBodies()) if (row.removed_at <= before) await this.forget(row.runtime, row.id, { removedBefore: before })
  }

  #forgotten: ((runtime: RuntimeId, id: SessionId) => void) | undefined

  /** Told once a conversation's body is gone from the database, never when dropping it failed. */
  onForgotten(listener: (runtime: RuntimeId, id: SessionId) => void): void { this.#forgotten = listener }

  /** Cancel queued writes and atomically drop this body, and optionally its index row. */
  async forget(runtime: RuntimeId, id: SessionId, options: { deleteIndex?: boolean; removedBefore?: number } = {}): Promise<void> {
    const key = keyOf(runtime, id)
    // A stale timed sweep is not authority to discard unresolved generations.
    if (options.removedBefore !== undefined && this.#generationConflicts.has(key)) return
    const pending = this.#pending.get(key)
    if (pending) {
      clearTimeout(pending.timer)
      this.#pending.delete(key)
    }
    this.#insight.delete(key)
    this.#saveBy.delete(key)
    this.#saveTook.delete(key)
    this.#written.delete(key)
    this.#tryingAgain.delete(key)
    this.#refusedSaves.delete(key)
    this.#unread.delete(key)
    // Wait out a write already in flight, or the deletion races it.
    await this.#writes.get(key)?.catch(() => {})
    this.#writes.delete(key)
    this.#failedWrites.delete(key)
    this.#protectedWrites.delete(key)
    this.#protectedNotified.delete(key)
    this.#unboundWrites.delete(key)
    this.#retryHeld.delete(key)
    this.#authorities.delete(key)
    this.#verifiedRows.delete(key)
    this.#generationConflicts.delete(key)
    // A timed sweep that finds the body reopened drops nothing, and confirms nothing.
    if (this.#database.forget(runtime, id, options)) this.#forgotten?.(runtime, id)
    this.onDurableChange(runtime, id)
  }

  /**
   * Drops a conversation's last `count` turns from what the store kept,
   * because the conversation itself dropped them: a rollback. Untold, the
   * store filled a later read in from the turns it had, and a relaunch
   * brought the dropped ones back (#156). A write still waiting goes out
   * first, so the turns counted from the end are the conversation's last,
   * and a transcript with no turn left is forgotten. It trims stored rows rather
   * than writing the host's copy over it, since that copy can be thinner
   * than the stored body, or not loaded (review of #236, round 1).
   */
  async dropTurns(runtime: RuntimeId, id: SessionId, count: number): Promise<void> {
    if (!(count > 0)) return
    const key = keyOf(runtime, id)
    if (this.#protectedWrites.has(key)) return
    const pending = this.#pending.get(key)
    if (pending) {
      clearTimeout(pending.timer)
      this.#pending.delete(key)
      await this.#write(pending.session, pending.insight)
    }
    await this.#writes.get(key)?.catch(() => {})
    const stored = await this.#read(runtime, id)
    if (!stored) return
    const kept = Math.max(0, stored.turns.length - count)
    if (kept === 0) await this.forget(runtime, id)
    else {
      const turns = stored.turns.slice(0, kept)
      const retainedSession = await this.recover(runtime, id)
      if (!retainedSession) return
      const retained = new Set(turns.map((turn) => String(turn.id)))
      const insight = (stored.insight ?? []).filter((context) => retained.has(context.turn))
      if (insight.length) this.#insight.set(key, insight)
      else this.#insight.delete(key)
      await this.#write({ ...retainedSession, turns }, insight)
    }
  }

  /** Writes whatever is still waiting. Call on shutdown. */
  async flush(): Promise<void> {
    const waiting = [...this.#pending].filter(([key]) => !this.#protectedWrites.has(key) || this.#mayTryAgain(key)).map(([, entry]) => entry)
    await Promise.all(waiting.map(entry => this.#settle(entry.session.runtime, entry.session.id)))
    await Promise.all([...this.#settling.values()])
    await Promise.all([...this.#writes.values()])
    if (this.#protectedWrites.size) throw new TranscriptSaveRefusedError('Transcript has protected changes that could not be saved')
  }
  async close(): Promise<void> {
    try { await this.flush() }
    finally {
      await this.#snapshots.close()
      this.#database.close()
      this.#failedWrites.clear()
    }
  }

}

/**
 * How the conversation opened: the first message that *says* something, read
 * whole — its text parts in order, a block each and the person's own words.
 *
 * The first message, full stop, was not the same thing. A message can carry
 * no text at all — a pasted screenshot, a file mention, a skill, and nothing
 * typed — and that one returned an empty string and stopped, so a transcript
 * whose *next* message asked in words was left with no name and read
 * "Untitled session" (review of #231, round 3). Nothing else in a user
 * message can speak: `UserContent` is text, image, localImage, skill or
 * mention, and a tool's result is an item of its own, never a message of the
 * person's. So a message of images alone says nothing, and this walks on to
 * the one that does — which is exactly what the other two producers of a
 * first ask do (`SessionTree`, and the renderer's store).
 */
const firstOpening = (turns: readonly Turn[]): string => {
  for (const turn of turns) {
    for (const item of turn.items) {
      if (item.type !== 'userMessage' || !Array.isArray(item.content)) continue
      const opening = namingOpeningOf(item.content)
      if (opening) return opening
    }
  }
  return ''
}

/**
 * A message line as it reads once rendered: the palette draws a snippet as
 * plain text, and `**Source:**` there is noise a person has to read past.
 * Emphasis, code ticks, a heading, list or quote mark and a link's target go;
 * the words stay.
 */
export const plainLine = (raw: string): string =>
  raw.trim()
    .replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?)/, '')
    .replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, '$1')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?!\w)/g, '$1$2')
    .replace(/`+([^`]+?)`+/g, '$1')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '$1')

/** Collect a small FTS posting list without letting one SQLite step walk the whole index. */
function* indexedSearchRowids(db: DatabaseSync, needle: string, includeTools: boolean): Generator<void, bigint[] | null> {
  if ([...needle.slice(0, 6)].length < 3 || needle.includes('\0')) return null
  const columns = includeTools ? '{message_text tool_text}' : 'message_text'
  const literal = (text: string) => `${columns} : "${text.replaceAll('"', '""')}"`
  const expression = literal(needle)
  // Every exact match contains this trigram. Seek directly to its next posting
  // to skip ranges with no possible match, even when the first trigram is common.
  const anchor = literal([...needle.slice(-6)].slice(-3).join(''))
  const first = db.prepare('SELECT rowid FROM items_fts WHERE items_fts MATCH ? ORDER BY rowid LIMIT 1')
  const next = db.prepare('SELECT rowid FROM items_fts WHERE items_fts MATCH ? AND rowid > ? ORDER BY rowid LIMIT 1')
  const matches = db.prepare('SELECT rowid FROM items_fts WHERE items_fts MATCH ? AND rowid BETWEEN ? AND ?')
  for (const statement of [first, next, matches]) statement.setReadBigInts(true)
  const found: bigint[] = []
  let start = first.get(anchor)?.rowid as bigint | undefined
  const maxRowid = (1n << 63n) - 1n
  while (start !== undefined) {
    // Bound SQLite's work even in a stretch where the phrase has no matches.
    yield
    const end = start + SEARCH_INDEX_WINDOW - 1n
    for (const posting of matches.iterate(expression, start, end < maxRowid ? end : maxRowid)) {
      yield
      if (found.length === SEARCH_INDEX_LIMIT) return null
      found.push(posting.rowid as bigint)
    }
    start = end < maxRowid ? next.get(anchor, end)?.rowid as bigint | undefined : undefined
  }
  return found
}

/** Read only ordering keys for the bounded posting list, then order it like the conversation scan. */
function* orderedSearchCandidates(db: DatabaseSync, rowids: readonly bigint[]): Generator<void, SearchCandidate[]> {
  const read = db.prepare(`SELECT i.runtime,i.id,s.saved_at,t.seq AS turn,i.position,i.seq
    FROM items i
    CROSS JOIN sessions s ON s.runtime=i.runtime AND s.id=i.id
    CROSS JOIN bodies b ON b.runtime=i.runtime AND b.id=i.id
    CROSS JOIN turns t ON t.runtime=i.runtime AND t.id=i.id AND t.turn_id=i.turn_id
    WHERE i.rowid=? AND s.origin='desk' AND s.removed_at IS NULL`)
  const candidates: SearchCandidate[] = []
  for (const rowid of rowids) {
    yield
    const row = read.get(rowid)
    if (!row) continue
    candidates.push({ rowid, runtime: String(row.runtime), id: String(row.id), savedAt: Number(row.saved_at ?? -Infinity),
      turn: Number(row.turn), position: Number(row.position), seq: Number(row.seq) })
  }
  // SQLite's default text order compares UTF-8 bytes.
  const binary = (a: string, b: string) => a === b ? 0 : Buffer.compare(Buffer.from(a), Buffer.from(b))
  return candidates.sort((a, b) => b.savedAt - a.savedAt || binary(a.runtime, b.runtime) || binary(a.id, b.id) ||
    a.turn - b.turn || a.position - b.position || a.seq - b.seq)
}

/**
 * Read the opening of an older body without materializing its turns or messages.
 * Check stored turn metadata and user payloads as a full transcript read would.
 */
function* searchPreview(db: DatabaseSync, runtime: string, id: string): Generator<void, string | null> {
  const turns = db.prepare(`SELECT turn_id,payload FROM turns INDEXED BY turns_search_order WHERE runtime=? AND id=? ORDER BY seq`)
  const items = db.prepare(`SELECT CASE WHEN kind='userMessage' THEN payload END AS payload FROM items INDEXED BY items_search_order
    WHERE runtime=? AND id=? AND turn_id=? ORDER BY position,seq`)
  let preview: string | null = null
  for (const turn of turns.iterate(runtime, id)) {
    yield
    decodeBody(() => {
      if (JSON.parse(String(turn.payload)).version !== 1) throw new Error('A stored turn has an unsupported format')
    })
    for (const row of items.iterate(runtime, id, turn.turn_id!)) {
      yield
      if (row.payload === null) continue
      const opening = decodeBody(() => {
        const item = JSON.parse(String(row.payload)) as AgentItem
        return !preview && item.type === 'userMessage' && Array.isArray(item.content) ? namingOpeningOf(item.content) : ''
      })
      if (opening) preview = opening.slice(0, 120)
    }
  }
  return preview
}

/** A literal match with the palette's existing clipping and offsets. */
/** Each line of `text` that holds `needle`, whole, and where in it, in reading order. */
function* matchingLines(text: string, needle: string, message = false): Generator<{ line: string; at: number }> {
  for (const raw of text.split('\n')) {
    const plain = message ? plainLine(raw) : raw.trim()
    // A needle that only matches with its marks (someone searching `**`) still finds the raw line.
    const line = plain.toLowerCase().includes(needle) ? plain : raw.trim()
    const at = line.toLowerCase().indexOf(needle)
    if (at !== -1) yield { line, at }
  }
}

const lineMatch = (text: string, needle: string, message = false): { line: string; start: number; end: number } | null => {
  const found = matchingLines(text, needle, message).next().value
  if (found) {
    const { line, at } = found
    if (line.length <= 200) return { line, start: at, end: at + needle.length }
    const from = Math.max(0, at - 60)
    const to = Math.min(line.length, at + needle.length + 120)
    const clipped = `${from > 0 ? '…' : ''}${line.slice(from, to)}${to < line.length ? '…' : ''}`
    const start = at - from + (from > 0 ? 1 : 0)
    return { line: clipped, start, end: start + needle.length }
  }
  return null
}

/**
 * A summary from the stored body alone. Backups written before the metadata
 * existed fall back to the transcript's own first words; `notLoaded` is the
 * honest status for a conversation nobody has opened this session.
 */
const summaryOf = (stored: Stored): SessionSummary => {
  // The first message whole, its blocks included: its first text part alone was often a block, and its first line the envelope's (#186).
  const preview = stored.preview ?? (firstOpening(stored.turns).slice(0, 120) || null)
  return {
    id: stored.id,
    runtime: stored.runtime,
    title: stored.title ?? null,
    preview,
    cwd: stored.cwd ?? '',
    status: { type: 'notLoaded' },
    ...datesOf(stored),
  }
}
