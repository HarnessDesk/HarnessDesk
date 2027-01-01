import { OpenCoordinator, OpenUnavailableError, type OpenAttempt, type OpenAuthority } from './open-coordinator.js'
import { randomUUID } from 'node:crypto'
import type { DispatchAdmission, EffectStarted, QueuedHold } from './dispatch-admission.js'
import { asksThePerson } from './switch-permissions.js'
import {
  emptyQueue,
  isDueQueued,
  revisedQueued,
  queueAt,
  mergeRead,
  PendingConversationNotices,
  permissionOfCeiling,
  preserveNoticeItems,
  reduceSession,
  sessionKey,
  subagentsOutlastTurn,
  type AgentEvent,
  type AgentSession,
  type Approval,
  type ApprovalId,
  type BackgroundTask,
  type CapabilityGrant,
  type OptionValue,
  type QueuedMessage,
  type RuntimeId,
  type SeatCandidate,
  type SeatCeiling,
  type SeatId,
  type Session,
  type SessionId,
  type SessionKey,
  type SessionQueue,
  type SessionSettings,
  type StandingOrder,
  type Turn,
  type TurnId,
  type UserContent,
} from '@harnessdesk/protocol'
import { hasCopy } from './adopt-replay.js'

export const hasQueuedContent = (input: readonly UserContent[]): boolean =>
  input.some((part) => part.type !== 'text' || part.text.trim().length > 0)

/**
 * Authoritative session state on the host side.
 *
 * The renderer is a projection, not the source of truth: it can reload, crash,
 * or open a second window mid-turn, and must be able to rejoin without asking
 * the runtime to replay anything. So the host folds the event stream itself and
 * hands a late joiner the current state plus any approvals still waiting.
 */

export interface SessionRecord {
  /** Host-assigned shell checkout, separate from every runtime read and replay. */
  shellCheckout: { readonly project: string; readonly cwd: string; readonly source: 'own' | 'fallback' } | null
  session: Session
  /** Identity and monotonic revision of this record within one host incarnation. */
  readonly bodyGeneration: string
  readonly bodyRevision: number
  /** Advances at removal/undo boundaries independently of ordinary operations. */
  readonly bodyAuthorityEpoch: number
  /** The saved base is unavailable and new body events are held separately. */
  transcriptIncomplete: boolean
  /** This Host observed an explicit session/close for the current record. */
  cacheClosed: boolean
  invalidateBodyRevision(): void
  invalidateBodyAuthority(): void
  readonly runtime: RuntimeId
  /** Present only while the session is attached to a live runtime handle. */
  live: AgentSession | null
  /**
   * How many handles have been attached to this record, ever. An opener that saw it at n before its own await and
   * n + 1 after knows the one attachment between was its own; more means somebody attached alongside.
   */
  readonly liveAttaches: number
  /** Background tasks that ended with a process of the agent's, kept on the list as stopped until the person clears it. */
  cutTasks?: readonly BackgroundTask[]
  /** Picks held across a host-initiated quiet release, until reopen succeeds. */
  restedOptions?: Readonly<Record<string, OptionValue>>
  /** When the last turn ran, kept while the body is let go and `session.turns` is empty. */
  lastRan?: Pick<Turn, 'startedAt' | 'completedAt'>
  /** The numbers of the turns it was let go of with. They are taken, also while the saved copy cannot be read. */
  letGoTurns?: readonly TurnId[]
  /**
   * The handle was lost to the agent restarting under it, not to anybody
   * closing the conversation — so it can be remade on the next use, the way
   * `Host#liveFor` remakes it for the user's own message.
   *
   * The team plane needs the distinction. A room member whose agent was
   * restarted for a catalogue refresh is still in the room and still
   * answers; a conversation the user stopped is not. Both have `live` null,
   * and reading only `live` made every idle member of every room vanish the
   * first time the window came back into focus — the rail said "Nobody
   * here yet" beside a sidebar drawing three members, and a post to the room
   * was refused with "Nothing is live on this board".
   */
  detached: boolean
  /**
   * Reopen attempts on a detached record that failed for a reason that may
   * pass — the agent was up and answered with something other than "gone".
   * Reset whenever a handle attaches, and on the next restart: a fresh
   * process deserves fresh tries. The team plane lets a member go once these
   * stack up; see `Host#teamLive`.
   */
  reopenRefusals: number
  /** Approvals that have been asked and not yet answered. */
  approvals: Map<string, Approval>
  /**
   * Turns this host watched start. A turn in here is ours: the agent's own
   * store may not have caught up with it, but we saw every item of it, so a
   * read that omits it is behind rather than right. A rollback is the one
   * thing that takes a turn out again.
   */
  readonly watched: Set<TurnId>
  /** Of those, the ones still running here. Empty means nothing is working. */
  readonly running: Set<TurnId>
  /**
   * Messages the user wrote while a turn was running, still waiting.
   *
   * Beside the session rather than inside it, for the same reason approvals
   * are: an adapter re-emitting a whole `Session` — a resume, a re-read —
   * must not be able to erase what the user has queued.
   */
  queue: SessionQueue
  /**
   * What the runtime says this conversation has running in the background.
   *
   * Held here so a reloading client gets it back without asking, and beside
   * the session rather than inside it for the same reason the queue is: an
   * adapter re-emitting a whole `Session` must not be able to erase it. The
   * runtime remains the owner — this is the last thing it said, never a
   * second registry that could disagree with it.
   */
  tasks: readonly BackgroundTask[]
  /**
   * The Agent this conversation was seated as, the brief it was handed and the
   * permission it was told it holds, or null when it was not seated as one.
   *
   * Beside the session rather than only inside it, for the reason the queue
   * is: a runtime re-announcing its settings — a model change does — replaces
   * them whole, and has never heard of any of it. So it is kept here and
   * laid back over the settings on every fold (`seatedSession`).
   */
  seatedAs: SeatedAs | null
  /**
   * Which of the conversation's extra folders the host judged to be its own, for the folders it judged
   * (`judgedSettings`). Beside the session for the same reason `seatedAs` is: a runtime re-announcing its settings has
   * never heard of it, and is laid back over them on every fold. `null` until the host has judged.
   */
  rootsJudged: JudgedRoots | null
  /**
   * Every folder the host has judged its own gift to the conversation (`JudgedRoots.projectRoots`), kept after a later
   * judgement no longer names it: a repository unlinked since is saved under no project, and this is what still tells it
   * from a folder the person added. Held while the conversation is held here, and not past it, as the host's own record
   * of what it knows of the conversation.
   */
  rootsGiven: readonly string[]
  /**
   * The Seat this conversation's attachments were frozen under, when it has
   * one — kept beside the session for the same reason `seatedAs` is: a
   * runtime re-announcing its settings has never heard of it, and folding a
   * fresh read must not lose the desk's own record of what this conversation
   * was scoped to. `null` for a plain conversation, and for one seated before
   * this field existed. This is the tool gateway's own way to resolve a live
   * caller token back to the Seat whose frozen server list it may reach —
   * never laid over `session.settings`, unlike `seatedAs`.
   */
  attachmentSeat: SeatId | null
}

/**
 * Which Agent a conversation was seated as, the digest of the brief it was
 * handed, the permission its standing order told it it holds, what the seat
 * runs as read back when it was kept, and the candidates passed over on the way.
 */
export interface SeatedAs {
  readonly agent: string
  /**
   * The Agent's name when it was seated — what a room calls the member. Not
   * laid over the conversation's settings: a renderer reads the Agent itself
   * (`agent/read`) for what it is called now.
   */
  readonly name: string
  readonly briefDigest: string
  readonly runtimeServers?: readonly string[]
  /** The order in the vocabulary its Agent file used. */
  readonly standing: StandingOrder
  readonly seatLabel: string
  readonly passedOver: readonly SeatCandidate[]
  /**
   * The ceiling this seat actually runs under, and whether the runtime holds it
   * or it was only asked of the agent — the seam with phase 3, which fills it.
   * Null until then. Not laid over the conversation's settings here: which
   * surface draws it, and how, is phase 3's.
   */
  readonly ceiling: SeatCeiling | null
  readonly ceilingNote: string | null
  readonly grant?: CapabilityGrant
}

/**
 * Settings with the host's record of which Agent this is laid over them — and
 * nobody else's.
 *
 * All five fields are the host's to write. A runtime that re-announces its
 * settings drops them; a renderer can name them in a patch that a runtime
 * echoes back, or in the options it opens a conversation with. So they are put
 * back from the record after every fold, and taken off a conversation the host
 * never seated as an Agent: when one is there, it is the host's. A permission
 * anybody could write would be a permission anybody could raise.
 */
export const seatedSettings = (settings: SessionSettings, seated: SeatedAs | null): SessionSettings => {
  if (seated) {
    if (
      settings.agent === seated.agent &&
      settings.briefDigest === seated.briefDigest &&
      settings.ceiling === (seated.ceiling ?? undefined) &&
      settings.ceilingNote === (seated.ceilingNote ?? undefined) &&
      settings.permission === permissionOfCeiling(seated.ceiling?.level ?? 'read') &&
      settings.seatLabel === seated.seatLabel &&
      settings.passedOver === seated.passedOver
    ) {
      return settings
    }
    const { ceiling: _theirCeiling, ceilingNote: _theirCeilingNote, permission: _theirPermission, ...rest } = settings
    const permission = permissionOfCeiling(seated.ceiling?.level ?? 'read')
    return {
      ...rest,
      agent: seated.agent,
      briefDigest: seated.briefDigest,
      ...(seated.ceiling ? { ceiling: seated.ceiling } : {}),
      ...(seated.ceilingNote ? { ceilingNote: seated.ceilingNote } : {}),
      ...(permission ? { permission } : {}),
      seatLabel: seated.seatLabel,
      passedOver: seated.passedOver,
    }
  }
  if (
    settings.agent === undefined &&
    settings.briefDigest === undefined &&
    settings.ceiling === undefined &&
    settings.ceilingNote === undefined &&
    settings.permission === undefined &&
    settings.seatLabel === undefined &&
    settings.passedOver === undefined
  ) {
    return settings
  }
  const {
    agent: _agent,
    briefDigest: _briefDigest,
    ceiling: _ceiling,
    ceilingNote: _ceilingNote,
    permission: _permission,
    seatLabel: _seatLabel,
    passedOver: _passedOver,
    ...theirs
  } = settings
  return theirs
}

/**
 * The host's judgement of a conversation's extra folders: which of `workspaceRoots` it gave the conversation itself, and
 * which it did not, as asked of it for these folders, in this working folder.
 */
export interface JudgedRoots {
  readonly cwd: string
  readonly workspaceRoots: readonly string[]
  /** Of `workspaceRoots`, the folders other than `cwd` that the host did not take from a caller. */
  readonly projectRoots: readonly string[]
}

const sameList = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean =>
  a === b || a !== undefined && b !== undefined && a.length === b.length && a.every((entry, at) => entry === b[at])

/** Whether a judgement was made of the folders these settings name, in the working folder they name. */
export const judgementHolds = <J extends Pick<JudgedRoots, 'cwd' | 'workspaceRoots'>>(judged: J | null | undefined, settings: SessionSettings): judged is J =>
  judged != null && settings.cwd === judged.cwd && sameList(settings.workspaceRoots, judged.workspaceRoots)

/**
 * Settings with the host's judgement of their extra folders laid over them — and nobody else's.
 *
 * `projectRoots` is the host's to write. A runtime that re-announces its settings drops it, and a caller can name it in
 * a patch that a runtime echoes back, or in the options it opens a conversation with. So it is put back from the
 * judgement after every fold, and taken off a conversation the host has not judged: when it is there, it is the host's.
 * The judgement was of these folders in this working folder, so it is laid over only settings that still name exactly
 * those; any others are folders it has not seen, and are left without it until it has.
 */
export const judgedSettings = (settings: SessionSettings, judged: JudgedRoots | null): SessionSettings => {
  if (judgementHolds(judged, settings)) return sameList(settings.projectRoots, judged.projectRoots) ? settings : { ...settings, projectRoots: judged.projectRoots }
  if (settings.projectRoots === undefined) return settings
  const { projectRoots: _theirs, ...rest } = settings
  return rest
}

/** `seatedSettings` and `judgedSettings`, on a whole session. One without settings has nothing to lay them over yet. */
export const seatedSession = (session: Session, seated: SeatedAs | null, judged: JudgedRoots | null = null): Session => {
  if (!session.settings) return session
  const settings = judgedSettings(seatedSettings(session.settings, seated), judged)
  return settings === session.settings ? session : { ...session, settings }
}

/**
 * Work goes on in a conversation though no turn of its runs: a background task,
 * or a sub-agent. The one test for whatever would end it (a rest, a closed pane,
 * an agent switch, a quit), so that none forgets a kind.
 *
 * What the agent itself runs is the handle's word (`AgentSession.outlasting`),
 * asked only while there is one: the work was in that process, so nothing that
 * said it runs for ever keeps an agent once its process has gone.
 */
export const workOutlastsTurn = (record: SessionRecord): boolean =>
  record.tasks.some((task) => task.state === 'running') ||
  (record.live !== null && (subagentsOutlastTurn(record.session) || (record.live.outlasting?.().length ?? 0) > 0))

/** The agent's own tasks that still run, as they stand once its process has gone. What the desk runs itself goes on. */
export const cutTasksOf = (tasks: readonly BackgroundTask[]): readonly BackgroundTask[] =>
  tasks.filter((task) => task.state === 'running' && !task.server && !task.job)
    .map((task) => ({ ...task, state: 'stopped', endedAt: Date.now(), stoppable: false }))

/** An agent's list, and what ended with an earlier process of it, which that list no longer knows. */
export const withCutTasks = (record: Pick<SessionRecord, 'cutTasks'>, tasks: readonly BackgroundTask[]): readonly BackgroundTask[] =>
  record.cutTasks?.length ? [...tasks, ...record.cutTasks.filter((cut) => !tasks.some((task) => task.id === cut.id))] : tasks

/**
 * Queue limits. Small enough that a runaway sender — a plugin, later an agent
 * (docs/multi-agent.md) — cannot fill memory or spend a fortune of turns, and
 * far larger than anything a person types by hand.
 */
export const QUEUE_LIMIT = 25
export const QUEUE_CHAR_LIMIT = 100_000

/**
 * A fork copies history under a new session id. Carry only the source's
 * notice classifications into that copied history: the fork itself is not a
 * seated Agent, and its next message must remain ordinary speech.
 */
const noticesFromFork = (fork: Session, source: Session | undefined): Session => {
  if (!source) return fork
  const held = source.turns.flatMap((turn) => turn.items)
  let changed = false
  const turns = fork.turns.map((turn) => {
    const items = preserveNoticeItems(turn.items, held)
    if (items === turn.items) return turn
    changed = true
    return { ...turn, items }
  })
  return changed ? { ...fork, turns } : fork
}

const charsOf = (input: readonly UserContent[]): number =>
  input.reduce((total, part) => total + (part.type === 'text' ? part.text.length : 0), 0)

/** The check of whoever sent a waiting reply did not outlive its process: only the person, or that same device, lets it go. */
const restoredHolds = new WeakSet<QueuedHold>()
const restoredHold = (sender: string | undefined): QueuedHold => {
  const hold = Object.assign(() => { throw new Error('A paired device sent this before HarnessDesk restarted. Send now sends it anyway.') }, { sender })
  restoredHolds.add(hold)
  return hold
}

/**
 * Records are keyed by `(runtime, id)`. Session ids are the runtime's own and
 * two runtimes may issue the same one, so an id alone never identifies a
 * conversation here or anywhere above.
 */
export class SessionRegistry {
  #bodyChanged: ((record: SessionRecord) => void) | undefined
  #queueChanged: ((record: SessionRecord, previous: SessionQueue) => void) | undefined
  #deleted: ((record: SessionRecord) => void) | undefined
  #reconciled: ((record: SessionRecord, previous: Session) => void) | undefined
  #detached: ((record: SessionRecord, previous: Session) => void) | undefined
  #handleRetired: ((record: SessionRecord, hadTasks: boolean, cut: readonly BackgroundTask[]) => void) | undefined
  #liveChanged: ((previous: AgentSession | null, next: AgentSession | null) => void) | undefined

  onBodyChanged(listener: (record: SessionRecord) => void): void { this.#bodyChanged = listener }
  onQueueChanged(listener: (record: SessionRecord, previous: SessionQueue) => void): void { this.#queueChanged = listener }
  onDeleted(listener: (record: SessionRecord) => void): void { this.#deleted = listener }
  onReconciled(listener: (record: SessionRecord, previous: Session) => void): void { this.#reconciled = listener }
  onDetached(listener: (record: SessionRecord, previous: Session) => void): void { this.#detached = listener }
  /** `cut` is what the agent still ran in the background, which ended with its process. */
  onHandleRetired(listener: (record: SessionRecord, hadTasks: boolean, cut: readonly BackgroundTask[]) => void): void { this.#handleRetired = listener }
  onLiveChanged(listener: (previous: AgentSession | null, next: AgentSession | null) => void): void {
    this.#liveChanged = listener
  }
  readonly #records = new Map<SessionKey, SessionRecord>()
  readonly #removed = new Map<SessionKey, { record: SessionRecord; undoUntil: number }>()
  /**
   * Opens of each conversation, counted per call that asks for a handle — never per handle, which an adapter may
   * hand to several callers at once. Kept past a record's removal, so a count never runs backwards.
   */
  readonly #opens = new Map<SessionKey, { readonly opened: number; readonly pending: number }>()
  readonly #coordinatedOwners = new Map<SessionKey, { runtime: RuntimeId; owner: object; exactOwner?: object; observer?: object; unboundAdmission?: boolean }>()
  readonly #coordinated = new OpenCoordinator({ deadlineMs: 120_000, schedule: (callback, ms) => {
    const timer = setTimeout(callback, ms)
    return () => clearTimeout(timer)
  } })
  /** The caller supplies an exact owner generation, not a reusable runtime object. */
  coordinatedOpen<T, U = T>(runtime: RuntimeId, id: SessionId, owner: object,
    start: (authority: OpenAuthority) => OpenAttempt<T>,
    complete?: (handle: T, authority: OpenAuthority) => Promise<U>): Promise<U> {
    const key = sessionKey(runtime, id), prior = this.#coordinatedOwners.get(key)
    if (prior && prior.owner !== owner) return Promise.reject(new OpenUnavailableError())
    this.#coordinatedOwners.set(key, { runtime, owner })
    return this.#coordinated.open(owner, key, start, complete, this)
  }
  /** Admit callers before preparation; bind the exact adapter owner only at the raw open boundary. */
  coordinatedAdmission<T, U = T>(runtime: RuntimeId, id: SessionId, observer: object,
    start: (authority: OpenAuthority, bindOwner: (owner: object) => void, admission: object) => OpenAttempt<T>,
    complete?: (handle: T, authority: OpenAuthority) => Promise<U>): Promise<U> {
    const key = sessionKey(runtime, id)
    let binding = this.#coordinatedOwners.get(key)
    if (binding && !this.#coordinated.retained(binding.owner, key)) { this.#coordinatedOwners.delete(key); binding = undefined }
    if (!binding) { binding = { runtime, owner: {}, observer, unboundAdmission: true }; this.#coordinatedOwners.set(key, binding) }
    const held = binding
    return this.#coordinated.open(held.owner, key, authority => start(authority, owner => {
      if (!authority.current() || this.#coordinatedOwners.get(key) !== held) throw new OpenUnavailableError()
      if (held.exactOwner && held.exactOwner !== owner) throw new OpenUnavailableError()
      held.exactOwner = owner
      held.unboundAdmission = false
      held.observer = undefined
    }, held.owner), complete, this)
  }
  /** Opens that wait for their agent to start before they can be admitted: nothing else holds them yet. */
  readonly #waitingToOpen = new Set<{ readonly key: string; wanted: boolean }>()
  /** Waits for `ready` ahead of an open's admission. False when the conversation was closed or removed meanwhile. */
  async stillWantedAfter(runtime: RuntimeId, id: SessionId, ready: Promise<void>): Promise<boolean> {
    const waiting = { key: sessionKey(runtime, id), wanted: true }
    this.#waitingToOpen.add(waiting)
    try {
      await ready
      return waiting.wanted
    } finally {
      this.#waitingToOpen.delete(waiting)
    }
  }
  /** The owner must have confirmed the exact generation is dead before calling this. */
  coordinatedOwnerDied(runtime: RuntimeId, owner: object, released?: SessionId): void {
    const held = [...this.#coordinatedOwners].filter(([, binding]) => binding.runtime === runtime && (binding.exactOwner === owner || binding.owner === owner || binding.unboundAdmission && binding.observer === owner))
    if (!held.length) return
    for (const [key, binding] of held) {
      // A caller still waiting on this handle's planned release needs the next
      // owner. An unexpected death, or an attempt already bound to it, expires.
      if (released && key === sessionKey(runtime, released) && binding.unboundAdmission && binding.observer === owner) {
        binding.observer = undefined
        continue
      }
      this.#coordinated.runtimeDied(binding.owner)
      this.#coordinatedOwners.delete(key)
    }
  }


  /**
   * One caller is opening this conversation: counted at once, and outstanding until the release it returns. Each
   * caller is its own lease, even when it is handed the same handle as another, or joins another's reopen.
   */
  opening(runtime: RuntimeId, id: SessionId): () => void {
    const key = sessionKey(runtime, id)
    const held = this.#opens.get(key) ?? { opened: 0, pending: 0 }
    this.#opens.set(key, { opened: held.opened + 1, pending: held.pending + 1 })
    let released = false
    return () => {
      if (released) return
      released = true
      const now = this.#opens.get(key) ?? { opened: 0, pending: 0 }
      this.#opens.set(key, { opened: now.opened, pending: Math.max(0, now.pending - 1) })
    }
  }

  /** How many opens this conversation has had, and how many are still under way. */
  opens(runtime: RuntimeId, id: SessionId): { readonly opened: number; readonly pending: number } {
    const key = sessionKey(runtime, id), legacy = this.#opens.get(key) ?? { opened: 0, pending: 0 }
    const owner = this.#coordinatedOwners.get(key)?.owner
    const coordinated = this.#coordinated.counts(owner ?? this, key, this)
    return { opened: legacy.opened + coordinated.opened, pending: legacy.pending + coordinated.pending }
  }
  /** Recent withdrawals, distinct from an unknown id or a decision made in another window. */
  readonly #expiredApprovals = new Set<string>()
  readonly #pendingNotices = new PendingConversationNotices()
  /**
   * Where a conversation seen for the first time learns which Agent it was
   * seated as, from the desk's durable Seat records — so a restarted desk shows
   * a seated conversation as its Agent, not as a plain one. Null until the host
   * gives one (`restoreSeatedAs`); a registry with none restores nothing.
   */
  #restore: ((runtime: RuntimeId, id: SessionId) => SeatedAs | null) | null = null

  #leavesTurns: (read: Session) => boolean = () => false

  /**
   * Which reads never change the turns held here, whichever copy of them they hand back: those of an agent with a whole
   * record. What of it the desk's copy of a chat gets is decided by the host (`adopt-replay`), which puts it there
   * itself. Told once, by the host.
   */
  leavesTurns(leaves: (read: Session) => boolean): void {
    this.#leavesTurns = leaves
  }

  /** Gives the registry the durable record to restore a conversation's Agent from. Once, by the host. */
  restoreSeatedAs(restore: (runtime: RuntimeId, id: SessionId) => SeatedAs | null): void {
    this.#restore = restore
  }

  /**
   * Folds a read of a session — from a runtime's store, or the summary a
   * `session/started` carries — into what is held here.
   *
   * The read never wins outright: our turns and their items survive it
   * (`mergeRead`), and a turn the read calls in progress that nothing here is
   * driving is presented as stopped. The agent's process is our child, so a
   * turn we did not start cannot be running: it belonged to a session that
   * died with the app, and saying "working" about it would be a spinner that
   * never resolves.
   */
  upsert(session: Session, live: AgentSession | null): SessionRecord {
    session = this.#pendingNotices.apply(session)
    const existing = this.#records.get(sessionKey(session.runtime, session.id))
    if (existing) {
      const previous = existing.session
      // A read says how the agent keeps it, not that its earlier session is still ending: only the agent takes that back.
      if (previous.status.type === 'idle' && previous.status.endingEarlier && session.status.type === 'idle' && !live) session = { ...session, status: previous.status }
      const kept = previous.itemsLoaded && !previous.partialHistory && hasCopy(previous) && this.#leavesTurns(session)
      existing.session = this.#laid(
        existing,
        kept ? this.#settle(existing, { ...session, turns: previous.turns, usage: session.usage ?? previous.usage })
          : mergeRead(existing.session, this.#settle(existing, session), (turn) => existing.watched.has(turn.id)),
      )
      if (live) {
        live.reserveTurnIds?.([...existing.letGoTurns ?? [], ...existing.session.turns.map(turn => turn.id)])
        existing.live = live
        existing.detached = false
        existing.reopenRefusals = 0
      }
      this.#reconciled?.(existing, previous)
      return existing
    }
    const inherited = session.forkedFrom
      ? noticesFromFork(session, this.get(session.runtime, session.forkedFrom)?.session)
      : session
    live?.reserveTurnIds?.(inherited.turns.map(turn => turn.id))
    let heldSession = inherited
    let bodyRevision = 0
    let bodyAuthorityEpoch = 0
    let heldLive = live
    let liveAttaches = live ? 1 : 0
    let heldDetached = false
    let heldCacheClosed = false
    let heldQueue = emptyQueue()
    let heldTasks: readonly BackgroundTask[] = []
    const registry = this
    const record: SessionRecord = {
      get session() { return heldSession },
      set session(next: Session) { heldSession = next; bodyRevision++; registry.#bodyChanged?.(record) },
      get bodyRevision() { return bodyRevision },
      get bodyAuthorityEpoch() { return bodyAuthorityEpoch },
      invalidateBodyRevision() { bodyRevision++ },
      invalidateBodyAuthority() { bodyAuthorityEpoch++; bodyRevision++ },
      bodyGeneration: randomUUID(),
      transcriptIncomplete: false,
      get cacheClosed() { return heldCacheClosed },
      set cacheClosed(next: boolean) { if (heldCacheClosed !== next) { heldCacheClosed = next; bodyRevision++; registry.#bodyChanged?.(record) } },
      runtime: session.runtime,
      get live() { return heldLive },
      set live(next: AgentSession | null) {
        const previous = heldLive
        const changed = previous !== next
        if (!changed && !(next && heldCacheClosed)) return
        if (next && changed) liveAttaches++
        heldLive = next
        if (next) heldCacheClosed = false
        const retired = changed && previous !== null
        const hadTasks = heldTasks.length > 0
        // Only what was lost with its agent. A conversation closed here ends its own work, and keeps none of it on the list.
        const cut = retired && heldDetached ? cutTasksOf(heldTasks) : []
        if (cut.length > 0) record.cutTasks = withCutTasks(record, cut)
        if (retired) heldTasks = record.cutTasks ?? []
        bodyRevision++
        if (changed && registry.get(record.runtime, record.session.id) === record) {
          registry.#liveChanged?.(previous, next)
          if (retired) registry.#handleRetired?.(record, hadTasks, cut)
        }
        registry.#bodyChanged?.(record)
      },
      get liveAttaches() { return liveAttaches },
      get detached() { return heldDetached },
      set detached(next: boolean) { if (heldDetached !== next) { heldDetached = next; bodyRevision++; registry.#bodyChanged?.(record) } },
      reopenRefusals: 0,
      approvals: new Map(),
      watched: new Set(),
      running: new Set(),
      get queue() { return queueAt(heldQueue, Date.now()) },
      set queue(next: SessionQueue) {
        if (heldQueue === next) return
        const previous = heldQueue
        heldQueue = next.byReplies ? { messages: next.messages, status: 'waiting', reason: null } : next
        bodyRevision++
        registry.#bodyChanged?.(record)
        registry.#queueChanged?.(record, previous)
      },
      get tasks() { return heldTasks },
      set tasks(next: readonly BackgroundTask[]) { if (heldTasks !== next) { heldTasks = next; bodyRevision++; registry.#bodyChanged?.(record) } },
      seatedAs: this.#restore?.(session.runtime, session.id) ?? null,
      rootsJudged: null,
      rootsGiven: [],
      attachmentSeat: null,
      shellCheckout: null,
    }
    record.session = this.#laid(record, this.#settle(record, inherited))
    this.#records.set(sessionKey(session.runtime, session.id), record)
    if (live) this.#liveChanged?.(null, live)
    return record
  }

  /**
   * A session as this record holds it: what a runtime says of it with what only the host knows laid over — the Agent it was
   * seated as, and which of its extra folders the host gave it (`seatedSession`). Every fold of a conversation's settings
   * goes through here, since a runtime that announces them, or a read that carries them, knows none of it.
   */
  #laid(record: SessionRecord, session: Session): Session {
    return seatedSession(session, record.seatedAs, record.rootsJudged)
  }

  /** Rewrites what a read claims is running to what is actually running here. */
  #settle(record: SessionRecord, session: Session): Session {
    const stale = session.turns.some(
      (turn) => turn.status === 'inProgress' && !record.running.has(turn.id),
    )
    const claimsActive = session.status.type === 'active' && record.running.size === 0
    if (!stale && !claimsActive) return session
    const turns = session.turns.map((turn): Turn =>
      turn.status === 'inProgress' && !record.running.has(turn.id)
        ? { ...turn, status: 'interrupted' }
        : turn,
    )
    return {
      ...session,
      ...(claimsActive ? { status: { type: 'idle' as const } } : {}),
      turns,
    }
  }

  /**
   * Forgets the last `turns` turns, because the conversation itself dropped
   * them. Without this a later read that no longer lists them would have them
   * grafted back on as turns "the store had not caught up with".
   */
  forgetTurns(runtime: RuntimeId, id: SessionId, turns: number): void {
    const record = this.get(runtime, id)
    if (!record) return
    // By count kept rather than `slice(-turns)`, which for 0 is the whole list.
    const kept = Math.max(0, record.session.turns.length - turns)
    for (const turn of record.session.turns.slice(kept)) {
      record.watched.delete(turn.id)
      record.running.delete(turn.id)
    }
    /* And the turns themselves. Only the host's claims on them went; the turns
       stayed in its copy of the session until the next read replaced it, so a
       revert could still find, and undo the files of, a turn the conversation
       had dropped (#34). */
    record.session = { ...record.session, turns: record.session.turns.slice(0, kept) }
  }

  get(runtime: RuntimeId, id: SessionId): SessionRecord | undefined {
    return this.#records.get(sessionKey(runtime, id))
  }

  /** Reopen may read Undo's held picks without admitting a removed record. */
  forReopen(runtime: RuntimeId, id: SessionId): SessionRecord | undefined {
    const active = this.get(runtime, id)
    if (active) return active
    const held = this.#removed.get(sessionKey(runtime, id))
    return held && Date.now() < held.undoUntil ? held.record : undefined
  }

  delete(runtime: RuntimeId, id: SessionId): void {
    const record = this.#records.get(sessionKey(runtime, id)) ?? this.#removed.get(sessionKey(runtime, id))?.record
    if (record) this.clearQueue(record)
    this.#pendingNotices.delete(runtime, id)
    if (record) this.#deleted?.(record)
    this.#records.delete(sessionKey(runtime, id))
    this.#removed.delete(sessionKey(runtime, id))
    if (record?.live) this.#liveChanged?.(record.live, null)
  }

  /** Keep Undo's queue and picks outside every active lookup and sync projection. */
  holdRemoved(runtime: RuntimeId, id: SessionId, undoUntil: number): void {
    const key = sessionKey(runtime, id)
    const record = this.#records.get(key)
    if (!record) return
    record.invalidateBodyAuthority()
    this.#removed.set(key, { record, undoUntil })
    this.#records.delete(key)
    if (record.live) this.#liveChanged?.(record.live, null)
  }

  restoreRemoved(runtime: RuntimeId, id: SessionId): SessionRecord | undefined {
    const key = sessionKey(runtime, id)
    const held = this.#removed.get(key)
    this.#removed.delete(key)
    if (!held) return undefined
    if (Date.now() >= held.undoUntil) {
      this.clearQueue(held.record)
      return undefined
    }
    this.#records.set(key, held.record)
    return held.record
  }

  removalDeadlines(): number[] { return [...this.#removed.values()].map(held => held.undoUntil) }

  sweepRemoved(now: number): void {
    for (const [key, held] of this.#removed) {
      if (now < held.undoUntil) continue
      this.#removed.delete(key)
      this.clearQueue(held.record)
    }
  }

  all(): SessionRecord[] {
    return [...this.#records.values()]
  }

  /** Sessions in the shape a newly connected client should receive. */
  snapshot(): Session[] {
    return this.all().map((record) => record.session)
  }

  pendingApprovals(): Approval[] {
    return this.all().flatMap((record) => [...record.approvals.values()])
  }

  /** Every conversation with queued replies or an unconfirmed send to review. */
  queues(): { runtime: RuntimeId; sessionId: SessionId; queue: SessionQueue }[] {
    return this.all()
      .filter((record) => record.queue.messages.length > 0 || record.queue.unconfirmedSend)
      .map((record) => ({
        runtime: record.runtime,
        sessionId: record.session.id,
        queue: record.queue,
      }))
  }

  /** Every conversation with background work, for a client that just connected. */
  tasks(): { runtime: RuntimeId; sessionId: SessionId; tasks: readonly BackgroundTask[] }[] {
    return this.all()
      .filter((record) => record.tasks.length > 0)
      .map((record) => ({
        runtime: record.runtime,
        sessionId: record.session.id,
        tasks: record.tasks,
      }))
  }

  // ---------------------------------------------------------------- the queue

  /**
   * Adds a message to the end of the queue.
   *
   * Refuses rather than silently dropping: the whole point of queueing is that
   * a typed message is never lost, so a full queue has to be an error the user
   * can see and act on, not a message that quietly disappears.
   */
  readonly #queuedAdmissions = new WeakMap<SessionRecord, Map<string, DispatchAdmission<AgentSession>>>()

  /** Person provenance is host-only, scoped to the original record and queued id. */
  readonly #queuedPersonSeats = new WeakMap<SessionRecord, Map<string, string>>()

  queuedPersonSeat(record: SessionRecord, id: string): string | undefined { return this.#queuedPersonSeats.get(record)?.get(id) }

  /** Host-only authority stays with the queued id through edits and moves; it never enters the wire projection. */
  queuedAdmission(record: SessionRecord, id: string): (DispatchAdmission<AgentSession>) | undefined {
    return this.#queuedAdmissions.get(record)?.get(id)
  }

  /**
   * Conversations whose running turn has stood on a setting that does not leave the approving to the person. An agent
   * may keep to what a turn began on, so a more careful setting picked since says nothing of that turn.
   */
  readonly #turnsNotAsking = new WeakSet<SessionRecord>()

  /** Whether the turn running here, if any, asked all along. */
  turnAsks(record: SessionRecord): boolean { return record.running.size === 0 || !this.#turnsNotAsking.has(record) }

  /** Right before words go to the agent as a turn of their own. */
  turnBegins(record: SessionRecord, live: AgentSession): void {
    if (record.running.size === 0) this.#turnsNotAsking.delete(record)
    if (!asksThePerson(live)) this.#turnsNotAsking.add(record)
  }

  /** What a waiting message is held to until it goes (`EffectStarted.whenDelivered`). Host-only, like the admissions. */
  readonly #queuedHolds = new WeakMap<SessionRecord, Map<string, QueuedHold>>()

  queuedHold(record: SessionRecord, id: string): QueuedHold | undefined { return this.#queuedHolds.get(record)?.get(id) }

  /** Holds one waiting message to `hold`. */
  holdQueued(record: SessionRecord, hold: QueuedHold, id: string): void {
    let holds = this.#queuedHolds.get(record)
    if (!holds) this.#queuedHolds.set(record, holds = new Map())
    if (holds.get(id) === hold) return
    holds.set(id, hold)
    this.#queueChanged?.(record, record.queue)
  }

  /** Messages a device sent before the host restarted, whose check went with that process. */
  holdRestored(record: SessionRecord, held: readonly { readonly id: string; readonly sender?: string }[]): void {
    for (const { id, sender } of held) this.holdQueued(record, restoredHold(sender), id)
  }

  /** A device lets the queue go on: it answers for what it sent itself before the restart, and for nobody else's. */
  answerForRestored(record: SessionRecord, hold: QueuedHold): void {
    for (const [id, held] of this.#queuedHolds.get(record) ?? []) {
      if (restoredHolds.has(held) && held.sender !== undefined && held.sender === hold.sender) this.holdQueued(record, hold, id)
    }
  }

  /** Someone who may answer for the session sends it on: what it was held to is over, for one message or every one. */
  releaseHolds(record: SessionRecord, id?: string): void {
    const released = id === undefined ? this.#queuedHolds.delete(record) : this.#queuedHolds.get(record)?.delete(id)
    if (released) this.#queueChanged?.(record, record.queue)
  }

  enqueue(record: SessionRecord, id: string, input: readonly UserContent[], effectStarted?: EffectStarted,
    admitLive?: DispatchAdmission<AgentSession>, personSeat?: string, sendAt?: number, person = false): QueuedMessage {
    if (!hasQueuedContent(input)) throw new Error('A queued message must contain at least one non-empty content item.')
    const queue = record.queue
    if (queue.messages.length >= QUEUE_LIMIT) {
      throw new Error(
        `${QUEUE_LIMIT} messages are already waiting for this conversation. Send or clear some first.`,
      )
    }
    const size = queue.messages.reduce((total, message) => total + charsOf(message.input), 0)
    if (size + charsOf(input) > QUEUE_CHAR_LIMIT) {
      throw new Error('The queue for this conversation is full. Send or clear some of it first.')
    }
    admitLive?.assertDispatch?.()
    const ahead = queue.messages.find(one => one.held && isDueQueued(one, Date.now()))
    const message: QueuedMessage = {
      id, input, queuedAt: Date.now(), state: 'queued',
      ...(person ? { person: true } : {}),
      ...(admitLive?.fixedQueueEntry ? { fixed: true } : {}),
      ...(sendAt === undefined ? {} : { sendAt }),
      // Typed behind a held reply, it keeps its place there.
      ...(ahead?.held && sendAt === undefined ? { held: ahead.held } : {}),
    }
    effectStarted?.()
    if (admitLive) {
      let admissions = this.#queuedAdmissions.get(record)
      if (!admissions) this.#queuedAdmissions.set(record, admissions = new Map())
      admissions.set(id, admitLive)
    }
    if (personSeat) {
      let seats = this.#queuedPersonSeats.get(record)
      if (!seats) this.#queuedPersonSeats.set(record, seats = new Map())
      seats.set(id, personSeat)
    }
    record.queue = { ...queue, messages: [...queue.messages, message] }
    if (effectStarted?.whenDelivered) this.holdQueued(record, effectStarted.whenDelivered, id)
    return message
  }

  /** Removes one message. An id that is already gone is not an error — it left. */
  cancelQueued(record: SessionRecord, id: string): void {
    const admission = this.#queuedAdmissions.get(record)?.get(id)
    this.#queuedAdmissions.get(record)?.delete(id)
    this.#queuedPersonSeats.get(record)?.delete(id)
    const messages = record.queue.messages.filter((message) => message.id !== id)
    // Emptying a paused queue resolves the pause: there is nothing left to hold.
    // So does leaving only messages timed for later: the pause was about what
    // would have gone now, and each of those holds only itself. An unconfirmed
    // delivery still needs a review after its remaining replies are taken back.
    const now = Date.now()
    const released = messages.length === 0 || (record.queue.status === 'paused' && !messages.some(message => isDueQueued(message, now)))
    record.queue = released && !record.queue.unconfirmedSend ? { messages, status: 'waiting', reason: null } : { ...record.queue, messages }
    // After the message has gone: the queue is written at each change, and never with a device's message but not its check.
    this.releaseHolds(record, id)
    admission?.queueRemoved?.()
  }

  /** Replaces one waiting message's complete input without changing its identity or place. */
  updateQueued(record: SessionRecord, id: string, input: readonly UserContent[]): void {
    if (!hasQueuedContent(input)) throw new Error('A queued message cannot be updated to empty content.')
    const index = record.queue.messages.findIndex((message) => message.id === id)
    if (index === -1) throw new Error('This message is no longer waiting, so it could not be updated.')
    const message = record.queue.messages[index]!
    if (message.fixed) throw new Error('This waiting request cannot be edited.')
    if (message.state === 'sending') throw new Error('This message is being delivered and can no longer be updated.')
    const size = record.queue.messages.reduce(
      (total, queued, at) => total + charsOf(at === index ? input : queued.input),
      0,
    )
    if (size > QUEUE_CHAR_LIMIT) throw new Error('The queue for this conversation would be too large with these changes.')
    const messages = record.queue.messages.slice()
    messages[index] = revisedQueued({ ...message, input })
    record.queue = { ...record.queue, messages }
  }

  /**
   * A press on one waiting message is for what it said when it was shown (`QueuedMessage.rev`). Changed since, it is
   * refused before anything is done with it. One that is gone has nothing to compare, and no `rev` compares nothing.
   */
  assertQueuedRevision(record: SessionRecord, id: string, rev: number | undefined, undone: 'sent' | 'removed'): void {
    const message = rev === undefined ? undefined : record.queue.messages.find(one => one.id === id)
    if (message && (message.rev ?? 0) !== rev) {
      throw Object.assign(new Error(`That message was changed meanwhile. Nothing was ${undone}.`), { wireCode: 'replyChanged' })
    }
  }

  /** Moves one message to `to`, clamped into range. Unknown ids do nothing. */
  moveQueued(record: SessionRecord, id: string, to: number): void {
    const messages = record.queue.messages.slice()
    const from = messages.findIndex((message) => message.id === id)
    if (from === -1) return
    const [message] = messages.splice(from, 1)
    if (!message) return
    messages.splice(Math.max(0, Math.min(to, messages.length)), 0, message)
    record.queue = { ...record.queue, messages }
  }

  clearQueue(record: SessionRecord): void {
    const admissions = [...this.#queuedAdmissions.get(record)?.values() ?? []]
    this.#queuedAdmissions.delete(record)
    this.#queuedPersonSeats.delete(record)
    record.queue = emptyQueue()
    this.releaseHolds(record)
    for (const admission of admissions) admission.queueRemoved?.()
  }

  /**
   * Stops the queue and says why. Called when a turn ends any way but cleanly:
   * delivering into a rate limit, a crashed agent, or a turn the user just
   * stopped would spend a turn on a guess about what they meant.
   */
  pauseQueue(record: SessionRecord, reason: string, options?: { readonly afterUnconfirmedSend: boolean }): void {
    // Only what would go now is held. A message timed for later holds itself,
    // and a turn that failed tonight is no reason to keep tomorrow's back.
    // An unconfirmed delivery still needs a person after its message leaves the queue.
    const now = Date.now()
    if (!options?.afterUnconfirmedSend && (record.queue.unconfirmedSend || !record.queue.messages.some((message) => isDueQueued(message, now)))) return
    record.queue = { messages: record.queue.messages, status: 'paused', reason, ...(options?.afterUnconfirmedSend ? { unconfirmedSend: true } : {}) }
  }

  /** Ends a pause of the whole queue. A reply's own hold ends only for those the person `lets` go. */
  resumeQueue(record: SessionRecord, lets: (message: QueuedMessage) => boolean = () => false): void {
    record.queue = { messages: record.queue.messages.map(one => lets(one) ? { ...one, held: null } : one), status: 'waiting', reason: null }
  }

  /**
   * The agent refused a message sent straight out: what is `behind` it waits, unless the person let it go. With
   * `letGoToo` that is no exception: a later Stop is the newer word.
   */
  holdBehind(record: SessionRecord, behind: (id: string) => boolean, reason: string, letGoToo = false): void {
    record.queue = { ...record.queue, messages: record.queue.messages.map(one => !behind(one.id) || (letGoToo ? one.held : one.held !== undefined) ? one : { ...one, held: reason || 'The agent refused the message before this one.' }) }
  }

  /**
   * Marks the first message that may go now as being handed to the runtime,
   * so a client can show it going. Untimed messages are always due; a timed
   * one from its time on. A message timed for later is passed over, never
   * waited for: it holds only itself.
   */
  markSending(record: SessionRecord): QueuedMessage | null {
    const now = Date.now()
    const index = record.queue.messages.findIndex((message) => !message.held && isDueQueued(message, now))
    const head = record.queue.messages[index]
    // A head already going is not handed out twice: the drain holds a lock,
    // and this is the belt to that braces.
    if (!head || head.state === 'sending') return null
    const sending: QueuedMessage = { ...head, state: 'sending' }
    const messages = record.queue.messages.slice()
    messages[index] = sending
    record.queue = { ...record.queue, messages }
    return sending
  }

  /** Every waiting message's time, for the host's one alarm. */
  queuedTimes(): number[] {
    return this.all().flatMap((record) => record.queue.messages.flatMap((message) =>
      message.state === 'queued' && message.sendAt !== undefined ? [message.sendAt] : []))
  }

  /**
   * Folds one event into session state. The runtime is the one that emitted
   * the event — the host knows, the event does not say. Returns the affected
   * record so callers can react without a second lookup.
   */
  apply(runtime: RuntimeId, event: AgentEvent, preservePendingClose = false): SessionRecord | undefined {
    if (event.type === 'session/detached') this.detachAll(runtime, event.sessionId, undefined, event)
    if (event.type === 'session/closed' && !preservePendingClose) this.cancelPendingOpen(runtime, event.sessionId)
    if (event.type === 'session/started') {
      return this.upsert(event.session, this.get(runtime, event.session.id)?.live ?? null)
    }

    if (event.type === 'approval/requested') {
      const record = this.get(runtime, event.approval.sessionId)
      this.#expiredApprovals.delete(JSON.stringify([runtime, event.approval.sessionId, event.approval.id]))
      record?.approvals.set(String(event.approval.id), event.approval)
      return record
    }

    if (event.type === 'approval/resolved') {
      const record = this.get(runtime, event.sessionId)
      if (record?.approvals.delete(String(event.approvalId)) && event.resolution.outcome === 'expired') {
        this.#expiredApprovals.add(JSON.stringify([runtime, event.sessionId, event.approvalId]))
        if (this.#expiredApprovals.size > 2000) this.#expiredApprovals.delete(this.#expiredApprovals.values().next().value!)
      }
      return record
    }

    // What is ours to keep, and what is genuinely running, is learnt here:
    // these two events are the only ones that can change either.
    if (event.type === 'turn/started') {
      const record = this.get(runtime, event.sessionId)
      record?.watched.add(event.turn.id)
      record?.running.add(event.turn.id)
    }
    if (event.type === 'turn/completed') {
      this.get(runtime, event.sessionId)?.running.delete(event.turn.id)
    }

    const target = sessionOf(event)
    if (!target) return undefined
    const record = this.get(runtime, target)
    if (!record) {
      if (event.type === 'session/closed') this.#pendingNotices.delete(runtime, target)
      else this.#pendingNotices.keep(runtime, event)
      return undefined
    }
    if (event.type === 'turn/completed' && record.running.size === 0) this.#turnsNotAsking.delete(record)
    if ((event.type === 'turn/started' || event.type === 'session/options') && record.running.size > 0 && !(record.live && asksThePerson(record.live))) this.#turnsNotAsking.add(record)
    record.session = this.#laid(record, reduceSession(record.session, event))
    return record
  }

  /**
   * Records that a conversation was seated as an Agent, and lays it over its
   * settings from here on. Answers the record, now wearing it.
   *
   * Where the held session has no settings — a read that carried none replaced
   * them — the live handle is asked for them, so a conversation opened a moment
   * ago always wears the record at once. One with neither keeps it on the
   * record and wears it as soon as its settings arrive.
   */
  seatAs(runtime: RuntimeId, id: SessionId, seated: SeatedAs): SessionRecord {
    const record = this.get(runtime, id)
    if (!record) throw new Error(`No conversation ${id} is open to be seated.`)
    record.seatedAs = seated
    const settings = record.session.settings ?? record.live?.settings()
    record.session = this.#laid(record, settings ? { ...record.session, settings } : record.session)
    return record
  }

  /**
   * Records the host's judgement of a conversation's extra folders, and lays it over its settings from here on. It is
   * recorded only while the conversation still has the folders it was made of: one made of others (the conversation
   * moved on while the disk was asked) is of a conversation that is gone, and would displace the judgement of the one
   * that is here. Answers whether what the conversation says of itself changed, which the caller tells the windows
   * holding it.
   */
  judgeRoots(record: SessionRecord, judged: JudgedRoots): boolean {
    const settings = record.session.settings
    if (!settings || !judgementHolds(judged, settings)) return false
    record.rootsJudged = judged
    record.rootsGiven = [...new Set([...record.rootsGiven, ...judged.projectRoots])]
    const next = this.#laid(record, record.session)
    if (next === record.session) return false
    record.session = next
    return true
  }

  /**
   * Drops what the host judged of a conversation's extra folders, for when it can no longer stand for them: the
   * conversation says nothing of them again, and nothing is laid over what a runtime announces until they are judged
   * afresh. Answers whether what the conversation says of itself changed, which the caller tells the windows holding it.
   */
  forgetRootsJudged(record: SessionRecord): boolean {
    record.rootsJudged = null
    const next = this.#laid(record, record.session)
    if (next === record.session) return false
    record.session = next
    return true
  }

  /**
   * Records which Seat this conversation's attachments were frozen under —
   * called once, after phase 12's transaction durably opens the Seat. Kept
   * beside the session, like `seatedAs`, so a runtime re-announcing its
   * settings (`upsert`, `reduceSession`) can never make the desk forget it.
   */
  recordAttachmentSeat(runtime: RuntimeId, id: SessionId, seat: SeatId): void {
    const record = this.get(runtime, id)
    if (!record) throw new Error(`No conversation ${id} is open to record a Seat's attachments for.`)
    record.attachmentSeat = seat
  }

  /**
   * The Seat this live conversation's attachments were frozen under, or
   * `null` for a plain conversation, one seated before this field existed, or
   * one no longer open at all. The tool gateway's own way to resolve a live
   * caller token to the Seat whose frozen server list it may reach.
   */
  attachmentSeatOf(runtime: RuntimeId, id: SessionId): SeatId | null {
    return this.get(runtime, id)?.attachmentSeat ?? null
  }

  /** Revoke a pending reopen before an explicit close can take effect. */
  cancelPendingOpen(runtime: RuntimeId, id: SessionId): void {
    for (const waiting of this.#waitingToOpen) if (waiting.key === sessionKey(runtime, id)) waiting.wanted = false
    const key = sessionKey(runtime, id), binding = this.#coordinatedOwners.get(key)
    if (binding) this.#coordinated.detach(binding.owner, key)
  }

  /**
   * Drops live handles without discarding transcripts, e.g. on runtime
   * restart. Returns the conversations that lost one and whose queue is held,
   * which the host has to tell its clients about — a queue that quietly stopped
   * looks to the user like a message that vanished.
   */
  detachAll(runtime: RuntimeId, session?: SessionId, preserveAdmissions: ReadonlySet<object> = new Set(), told?: AgentEvent): SessionRecord[] {
    for (const [key, binding] of this.#coordinatedOwners) {
      if (binding.runtime === runtime && (session === undefined || key === sessionKey(runtime, session))) if (!preserveAdmissions.has(binding.owner)) this.#coordinated.detach(binding.owner, key)
    }
    const held: SessionRecord[] = []
    for (const record of this.#records.values()) {
      if (record.runtime !== runtime || (session !== undefined && record.session.id !== session)) continue
      // Only a handle that was there can be lost to a restart. A conversation
      // already closed by the user stays closed.
      const lost = record.live !== null || record.running.size > 0
      record.detached = record.live !== null || record.detached
      record.reopenRefusals = 0
      record.live = null
      record.approvals.clear()
      // The runtime restarted: whatever was in flight died with it, and the
      // next read must not be believed when it says otherwise.
      record.running.clear()
      const previous = record.session
      // An agent that says it ended by itself has its own word for how the turn did; else it was stopped.
      record.session = this.#settle(record, told ? reduceSession(record.session, told) : record.session)
      this.#detached?.(record, previous)
      // An agent says that it is starting on every start, also on the one a waiting message asked for in a conversation
      // that rested. Nothing stopped there: whoever opens it goes on with its queue, or holds it if the start fails.
      if (!lost) continue
      // A detached session has no turn to wait for, so nothing would ever
      // drain the queue. Hold it rather than dropping it: the agent came back
      // once already, and the user's words are the thing worth keeping. One
      // held before keeps its reason: an agent says it is starting on every
      // start, and that is not why a Stop or a quit held it.
      if (record.queue.status === 'waiting') this.pauseQueue(record, 'The agent stopped. Send this when it is back.')
      if (record.queue.status === 'paused') held.push(record)
    }
    return held
  }

  approvalExpired(runtime: RuntimeId, id: SessionId, approval: ApprovalId): boolean {
    return this.#expiredApprovals.has(JSON.stringify([runtime, id, approval]))
  }

  /** The requests of a conversation that its agent stopped waiting on, of those remembered. */
  expiredApprovals(runtime: RuntimeId, id: SessionId): readonly string[] {
    return [...this.#expiredApprovals].flatMap(one => {
      const [from, conversation, approval] = JSON.parse(one) as [string, string, string]
      return from === String(runtime) && conversation === String(id) ? [approval] : []
    })
  }

  hasApproval(runtime: RuntimeId, id: SessionId, approval: ApprovalId): boolean {
    return this.get(runtime, id)?.approvals.has(String(approval)) ?? false
  }
}

const sessionOf = (event: AgentEvent): SessionId | undefined => {
  if ('sessionId' in event && event.sessionId) return event.sessionId
  if (event.type === 'session/started') return event.session.id
  return undefined
}
