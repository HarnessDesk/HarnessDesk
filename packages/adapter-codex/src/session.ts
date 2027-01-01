import { CodexRpcError, type CodexAppServer, type CodexProtocol } from '@harnessdesk/codex'
import {
  findOption,
  OptionRefusedError,
  refuseOptionValue,
  sessionId as makeSessionId,
  turnId as makeTurnId,
  type AgentEvent,
  type AgentSession,
  type ApprovalDecision,
  type ApprovalId,
  type ConfigOption,
  type OptionValue,
  type ResolvedModelRoute,
  type ReviewRequest,
  type RuntimeId,
  type SessionId,
  type CapabilityRegistry,
  type SessionSettings,
  type SessionSummary,
  type SessionUsage,
  type TurnId,
  type UserContent,
  openingOf,
  openingOfContent,
  recordDeskInput,
  deskContextContent,
  type UserMessageItem,
  type WriteRootsReadback,
} from '@harnessdesk/protocol'

import { automaticContext, contextPreamble, type ToolProjection } from './capabilities.js'
import type { ApprovalRouter } from './approvals.js'
import { undoTurns } from './history.js'
import {
  sameSandbox,
  markCodexOptions,
  sessionOptions,
  settingsFromState,
  settingsUpdateFor,
  startParamsLike,
  stateFromThreadSettings,
  writeRootsReadback,
  type Catalog,
  type LikeParams,
  type ThreadState,
} from './mapping/options.js'
import type { StartedCommand } from './mapping/approvals.js'
import { CODEX_RUNTIME_ID, mapSummary, mapUsage, nameFromMessage, stripContext } from './mapping/session.js'

/**
 * One live Codex thread.
 *
 * The thread's settings are held in Codex's own vocabulary (`ThreadState`) and
 * projected into options on demand. Changes go through
 * `thread/settings/update`, and Codex follows every one that changes anything
 * with a `thread/settings/updated` notification carrying the whole settings
 * record — that notification, not the request, is what the state is replaced
 * from, so the interface always shows what Codex believes rather than what was
 * asked. `setOption` says how a change waits for it.
 */

/**
 * How long a settings change waits for Codex to say where it landed, once
 * Codex has taken it without saying so yet.
 *
 * Codex writes `thread/settings/updated` straight after its answer — a
 * millisecond after it, measured on 0.149.0 — so this only runs out when that
 * word is not coming, and running out refuses a change that may have been
 * made. Generous for that reason: it ends a wait, it does not race one.
 */
const SETTLE_MS = 5_000

/** How long a Stop waits on its sub-agents' stops before it settles; the sweep runs on. */
const TREE_WAIT_MS = 3_000

export interface CodexSessionDeps {
  /** Which Codex account owns this thread — the runtime it was started on. */
  readonly runtime?: RuntimeId
  readonly server: CodexAppServer
  readonly approvals: ApprovalRouter
  readonly thread: CodexProtocol.v2.Thread
  readonly state: ThreadState
  readonly catalog: Catalog
  /** Maps Codex's tool callbacks back to the contributions that produced them. */
  readonly projection: ToolProjection
  readonly capabilities?: CapabilityRegistry
  /** Codex is about to be asked to unsubscribe the thread: a notice of the thread closing from here on is the close this asked for. */
  readonly onReleasing?: (id: string) => void
  /** The handle was closed; `status` is Codex's answer to the unsubscribe, and nothing when it gave none. */
  readonly onReleased?: (id: string, status: CodexProtocol.v2.ThreadUnsubscribeStatus | undefined) => void
  readonly onClosed: (id: string, closing: Promise<void>) => void
  readonly emit: (event: AgentEvent) => void
  /**
   * True when this thread was opened here rather than resumed from Codex's
   * own store. Only a thread HarnessDesk started is a thread HarnessDesk may
   * name; anything Codex made is Codex's to name, and it does.
   */
  readonly created?: boolean
  /** How long a settings change waits for Codex's word on it; `SETTLE_MS` when absent. */
  readonly settleMs?: number
  /**
   * The model route this thread was opened on, if any. Its provider is
   * defined only in the `config` the thread was started with, so a thread set
   * up like this one needs the route again, not just the provider's name.
   */
  readonly route?: ResolvedModelRoute | null
  readonly environment?: Readonly<Record<string, string>> | undefined
  /**
   * Starts a new thread set up like the one given and registers it with the
   * runtime, as `createSession` would — see `CodexRuntime.#startBeside`.
   */
  readonly startBeside?: (like: CodexSession) => Promise<CodexSession>
  /**
   * The turn `turn/interrupt` has to name to stop the one given, which is not
   * always that one: a review's is its reviewer's (`ReviewTurns.interruptible`).
   */
  readonly interruptible?: (threadId: string, turnId: string) => string
  /**
   * Stops every in-progress turn below this thread — its sub-agents, theirs,
   * and so on — leaving each subscribed. Never rejects; bounded by the runtime.
   */
  readonly stopDescendants?: (threadId: string) => Promise<void>
  /**
   * Whether a sub-agent below this thread still has a turn running, by what
   * Codex has announced. Lets Stop reach sub-agents that outlast this
   * thread's own turn.
   */
  readonly subagentsRunning?: (threadId: string) => boolean
  /** See `AgentSession.outlasting`. */
  readonly outlasting?: (threadId: string) => readonly string[]
  /** Every send on this conversation has had its `turn/start` answered or refused. */
  readonly startSettled?: (threadId: string) => void
}

export class CodexSession implements AgentSession {
  readonly id: SessionId
  readonly runtime: RuntimeId
  #state: ThreadState
  #catalog: Catalog
  /** Overrides to attach to the next turn, then clear. */
  #pendingOverrides: Record<string, unknown> = {}
  /**
   * File-change diffs seen on items, so a later approval request for the same
   * item can show what it is approving — Codex does not repeat the diff.
   */
  readonly #fileChanges = new Map<string, readonly CodexProtocol.v2.FileUpdateChange[]>()
  /** Command items by id, for the stdin approvals that only name the item. */
  readonly #commands = new Map<string, StartedCommand>()
  /**
   * The commands a turn has started that Codex still runs, by item id, with
   * the turn that started them and the process id Codex gave them — what Stop
   * ends with that turn. A turn's end lets go of its own: a command still
   * running after its turn finished is work left running on purpose (a dev
   * server), kept as Codex keeps it, and the Tasks panel ends it.
   */
  readonly #runningCommands = new Map<string, { readonly turnId: string; readonly processId: string | null }>()
  /**
   * Codex requires the active turn id on `turn/steer` (as a precondition) and on
   * `turn/interrupt`, so the session has to know which turn is live.
   */
  #currentTurnId: string | null = null
  /** Sends still starting a turn here: asked for, not yet answered with the turn they started. */
  #starting = 0
  #turnRevision = 0
  readonly #interruptions = new Map<string, { readonly pending: Promise<void>; readonly commands: readonly string[] }>()
  readonly #turnEndWaiters = new Set<() => void>()
  readonly #pendingInputs: (readonly UserContent[])[] = []
  readonly #recordedInputs = new Map<string, readonly UserContent[]>()

  /** Bind sent input to the runtime's own item id before its mapper peels text. */
  noteUserInput(id: string, text: string): void {
    if (this.#recordedInputs.has(id)) return
    const at = this.#pendingInputs.findIndex(input =>
      input.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n') === text)
    if (at === -1) return
    const input = this.#pendingInputs.splice(at, 1)[0]
    if (input) this.#recordedInputs.set(id, input)
  }

  recordedUserInput(item: UserMessageItem, completed = false): UserMessageItem {
    const id = String(item.id)
    const input = this.#recordedInputs.get(id)
    if (!input) return item
    if (completed) this.#recordedInputs.delete(id)
    const { context: _context, ...rest } = item
    return { ...rest, content: input }
  }
  /**
   * Turns opened with `recordAs: 'notice'` — an Agent's standing order, not a
   * person's words. Codex still runs the turn and reports its opening item
   * back as `userMessage` on its own wire; this is what tells `#track`
   * (`CodexRuntime`) to hand that one item back to the host as a `notice`
   * instead. Cleared once the turn ends: only its opening item needs this.
   */
  readonly #silentTurnIds = new Map<string, { kind?: 'agentBrief'; opening?: string }>()
  /**
   * A silent `turn/start` whose id is not known yet. Armed before the request
   * is written, then consumed by `noteTurnStarted`: the app-server can put its
   * response and opening notifications in one stdout chunk, whose synchronous
   * dispatch runs before the request promise resumes.
   */
  #pendingSilentOrder = false
  #pendingNoticeKind: 'agentBrief' | undefined
  /** Tool count Codex was told about at thread/start, for staleness detection. */
  /**
   * Whether this thread is still a candidate for the name below. False once
   * it has been named, or from the start for a thread that arrived with a
   * name or was not opened here.
   */
  #nameable: boolean
  /** What this thread is called, as of the last thing either side said. */
  #name: string | null
  /** Names asked for here, so an answer to an older one can tell that it is. */
  #namesAsked = 0
  /** Set while the name is that of an opening message whose turn was refused: the message that does open it names it, context or not. */
  #misnamed = false
  /**
   * The message this thread opened with, kept because Codex has not written
   * one to its store yet: a thread is absent from `thread/list` until its
   * first turn is stored, so the only account of a working conversation is
   * this one. Envelope stripped — the list shows the ask, not the plumbing.
   */
  #opening: string | null = null
  /** When the thread last did something here, so a working row sorts first. */
  #touchedAt: number
  /**
   * The last token figures Codex reported for this thread.
   *
   * Codex sends these as a passing notification and `thread/read` answers with
   * no token fields at all, so unless the session keeps them, re-opening a
   * conversation puts the context ring out until the next turn. Held here for
   * the same reason, and in the same place, `AcpSession` holds its own.
   */
  #usage: SessionUsage | null = null
  /**
   * How many times Codex has said what this thread's settings are
   * (`thread/settings/updated`). A setter compares it before and after its
   * call: whatever Codex said while the call was open is its word on where the
   * change landed, and the state already holds it.
   */
  #announced = 0
  /** Setters waiting on Codex's next word about the settings; `noteSettings` wakes them. */
  readonly #listening = new Set<() => void>()

  constructor(private readonly deps: CodexSessionDeps) {
    this.runtime = deps.runtime ?? CODEX_RUNTIME_ID
    this.id = makeSessionId(deps.thread.id)
    this.#state = deps.state
    this.#catalog = deps.catalog
    this.#nameable = Boolean(deps.created) && (deps.thread.name ?? null) === null
    this.#name = deps.thread.name ?? null
    this.#touchedAt = Date.now()
  }

  /**
   * This thread as a row for the session list, from what is known here.
   *
   * Codex's own listing only knows a thread once a turn of it has been
   * stored, which leaves a conversation that is *working* — the one moment
   * someone is most likely to look for it — missing from the sidebar
   * entirely. The runtime merges this over the stored page so the row exists
   * from the first turn, under the name the conversation is already shown by.
   */
  summary(): SessionSummary {
    // One predicate for the row. It is read here rather than kept, because a
    // plugin can be enabled or disabled while this session is open — but the
    // preview `mapSummary` computes is overridden on the very next line, so
    // building a second predicate only to throw the first one's answer away
    // was work for nothing (#274).
    const skip = automaticContext(this.deps.capabilities)
    return {
      ...mapSummary(this.deps.thread, this.runtime, skip),
      title: this.#name === null ? null : stripContext(this.#name) || null,
      preview: openingOf(this.deps.thread.preview ?? '', { skip }).slice(0, 120) || this.#opening,
      cwd: this.#state.cwd,
      status: this.#currentTurnId === null ? { type: 'idle' } : { type: 'active' },
      updatedAt: this.#touchedAt,
    }
  }

  /** Called by the runtime on `thread/name/updated` — Codex's word on the name. */
  noteName(name: string | null): void {
    this.#name = name
  }

  /** Called by the runtime on `thread/tokenUsage/updated` — Codex's word on the tokens. */
  noteUsage(usage: CodexProtocol.v2.ThreadTokenUsage): void {
    this.#usage = mapUsage(usage)
  }

  /**
   * The last usage Codex reported, for a read that would otherwise carry none.
   * Null until the first turn of this session reports any: an unopened thread
   * has nothing to say, and saying nothing is what the ring is absent for.
   */
  get usage(): SessionUsage | null {
    return this.#usage
  }

  settings(): SessionSettings {
    return settingsFromState(this.#state)
  }

  /** The profile this thread runs under, so a terminal opened for it matches. */
  permissionProfile(): string {
    return this.#state.permissions
  }

  /**
   * How a new thread is set up like this one, as of now: the fields
   * `thread/start` takes, the route those fields cannot carry on their own,
   * the sandbox when no profile is active, for what of it they cannot say
   * either (`setSandbox`), and the controls the verb has no field for — mode
   * before effort, since a mode brings an effort of its own and this
   * thread's is the one to keep. Only controls this thread declares: a model
   * the catalogue does not know has no effort to carry.
   */
  startLike(): {
    readonly start: LikeParams
    readonly route: ResolvedModelRoute | null
    readonly environment: Readonly<Record<string, string>> | undefined
    readonly sandbox: CodexProtocol.v2.SandboxPolicy | null
    readonly after: readonly (readonly [string, OptionValue])[]
  } {
    const options = this.options()
    return {
      start: startParamsLike(this.#state),
      route: this.deps.route ?? null,
      environment: this.deps.environment,
      sandbox: this.#state.sandbox,
      after: ['mode', 'effort'].flatMap((id) => {
        const value = findOption(options, id)?.currentValue
        return value === undefined || value === null ? [] : [[id, value] as const]
      }),
    }
  }

  options(): readonly ConfigOption[] {
    return sessionOptions(this.#state, this.#catalog)
  }

  markedOptions(): readonly ConfigOption[] { return markCodexOptions(this.options()) }

  /** The folders this thread may change, read back from what Codex last reported. */
  async writeRoots(): Promise<WriteRootsReadback> {
    return writeRootsReadback(this.#state, this.#catalog, 'runtimeWorkspaceRoots' in this.#pendingOverrides)
  }

  /**
   * Asks Codex to move one control, and then holds where Codex says it moved
   * to — which need not be where it was asked to go.
   *
   * The value is checked against the declared choices first: Codex accepts an
   * unknown model id without complaint and only fails later, at the first turn.
   *
   * `thread/settings/update` is answered with `{}`, which says only that the
   * change was taken; where it landed is `thread/settings/updated`, and the
   * state is replaced from that (`noteSettings`), never from the request. This
   * once wrote the request in the moment the answer came. Where Codex put a
   * change elsewhere, the thread reported the request until the notification
   * caught up — and when both arrived in one read, for good, because the
   * notification is dispatched before the answer's continuation runs, so the
   * request was written over it. Every reader above repeated the claim as a
   * fact: a seat's read-back, a flow's label, the picker.
   *
   * So the call resolves when Codex has said where the change landed: at its
   * answer when that word came before it or with it, or when it follows. An
   * update that moves nothing Codex last reported is announced by nothing at
   * all (measured on 0.149.0: `{}`, and no notification), so that one resolves
   * at its answer, on what Codex already said. A change Codex took and never
   * announced within `settleMs` is refused out loud, as a feature Codex
   * silently declines to flip is: the control keeps what Codex last said, and
   * the request is written nowhere a reader could take it for a reading.
   */
  async setOption(id: string, value: OptionValue): Promise<void> {
    const option = findOption(this.options(), id)
    if (!option) throw new OptionRefusedError(`This session has no option named ${JSON.stringify(id)}.`, id, value, true)
    const refusal = refuseOptionValue(option, value)
    if (refusal) throw new OptionRefusedError(refusal, id, value, false)
    const update = settingsUpdateFor(id, value, this.#state, this.#catalog)
    const moves = movesAnything(this.#state, update)
    const before = this.#announced
    await this.deps.server.request('thread/settings/update', { threadId: this.id, ...update })
    if (moves && this.#announced === before && !(await this.#nextAnnouncement())) {
      const held = findOption(this.options(), id) ?? option
      throw new Error(
        `Codex took the change to ${option.label} (${labelOf(option, value)}) without saying where it landed — the last it said was ${labelOf(held, held.currentValue)}.`,
      )
    }
    this.deps.emit({ type: 'session/options', sessionId: this.id, options: this.options() })
  }

  /**
   * Puts this thread under exactly `policy`, as `setOption` moves a control:
   * the call resolves when Codex has said where the sandbox landed, and one
   * Codex took without saying so is refused out loud. So is one Codex put
   * anywhere else, since a sandbox is not a setting to come near: given a
   * workspace sandbox, Codex adds the configuration's writable roots to it
   * (measured on 0.145.0 and 0.155.0), which is a larger one. The thread is
   * held where Codex put it, as a control is.
   *
   * For what `thread/start` cannot say (`startParamsLike`): a read-only
   * sandbox with network access, and an external sandbox. Codex takes both
   * as given (measured on the same versions). A thread already under this
   * policy is left alone.
   */
  async setSandbox(policy: CodexProtocol.v2.SandboxPolicy): Promise<void> {
    if (sameSandbox(this.#state.sandbox, policy)) return
    const before = this.#announced
    await this.deps.server.request('thread/settings/update', { threadId: this.id, sandboxPolicy: policy })
    if (this.#announced === before && !(await this.#nextAnnouncement())) {
      throw new Error('Codex took the sandbox without saying where it landed.')
    }
    if (!sameSandbox(this.#state.sandbox, policy)) {
      throw new Error('Codex put the thread in a different sandbox from the one asked for.')
    }
  }

  /**
   * True at Codex's next word on this thread's settings; false once `settleMs`
   * has passed without one.
   *
   * Running out is only decided after the pipe has been read once more: a
   * timer due while the host was busy runs before the input that waited
   * behind it, so a notification already written would lose to its own
   * deadline — `setImmediate` runs after that read. Never unref'd: the timer
   * is the promise's one sure resolver, and an awaited promise whose resolver
   * does not hold the event loop is one Node 22 abandons.
   */
  #nextAnnouncement(): Promise<boolean> {
    return new Promise((resolve) => {
      const settle = (said: boolean) => {
        clearTimeout(timer)
        this.#listening.delete(heard)
        resolve(said)
      }
      const heard = () => settle(true)
      const timer = setTimeout(() => setImmediate(() => settle(false)), this.deps.settleMs ?? SETTLE_MS)
      this.#listening.add(heard)
    })
  }

  /** Called by the runtime on `thread/settings/updated` — Codex's word on the matter. */
  noteSettings(settings: CodexProtocol.v2.ThreadSettings): void {
    this.#announced += 1
    this.#replaceState(stateFromThreadSettings(settings, this.#state))
    for (const heard of [...this.#listening]) heard()
  }

  /** Called by the runtime when the catalogue was refetched, e.g. after sign-in. */
  noteCatalog(catalog: Catalog): void {
    this.#catalog = catalog
    this.deps.emit({ type: 'session/options', sessionId: this.id, options: this.options() })
  }

  /** Whose models this conversation is on, by Codex's own name for it. */
  get modelProvider(): string | null { return this.#state.modelProvider ?? null }
  /** The name of the model service the desk routed this thread to, when it did. */
  get routeName(): string | null { return this.deps.route?.name ?? null }

  #replaceState(next: ThreadState): void {
    const previous = this.#state
    this.#state = next
    if (settingsChanged(previous, next)) {
      this.deps.emit({ type: 'session/settings', sessionId: this.id, settings: this.settings() })
    }
    this.deps.emit({ type: 'session/options', sessionId: this.id, options: this.options() })
  }

  get projection(): ToolProjection {
    return this.deps.projection
  }

  /**
   * The plugin tools the desk has now that this thread was never offered.
   *
   * Codex accepts `dynamicTools` only on `thread/start`, so a plugin loaded
   * while the thread is open is genuinely unavailable to it; the host says so
   * in the conversation rather than leave the person to find out from the
   * agent. A tool taken away is not counted: its call fails with a reason.
   */
  unofferedTools(): readonly string[] {
    const registry = this.deps.capabilities
    if (!registry) return []
    // Asked the way the thread's tools were projected as it started: by its
    // folder and runtime, and not by a conversation that did not exist yet.
    return this.deps.projection.unoffered(registry, { runtime: this.runtime, workspaceRoot: this.#state.cwd })
  }

  /** Called by the runtime when a `fileChange` item is seen for this thread. */
  recordFileChanges(
    itemId: string,
    changes: readonly CodexProtocol.v2.FileUpdateChange[],
  ): void {
    this.#fileChanges.set(itemId, changes)
  }

  pendingFileChanges(itemId: string): readonly CodexProtocol.v2.FileUpdateChange[] | undefined {
    return this.#fileChanges.get(itemId)
  }

  /**
   * Called by the runtime when a `commandExecution` item is seen for this
   * thread. A later stdin approval names only the item, so the command it
   * started has to be remembered here for the dialog to say where the input
   * is going.
   */
  recordCommand(itemId: string, started: StartedCommand): void {
    this.#commands.set(itemId, started)
  }

  commandOf(itemId: string): StartedCommand | undefined {
    return this.#commands.get(itemId)
  }

  /**
   * Called by the runtime for every `commandExecution` item of this thread: a
   * command a turn started, still `inProgress`, is remembered with its turn;
   * one that has ended is let go.
   */
  noteCommandItem(itemId: string, turnId: string | undefined, processId: string | null, running: boolean): void {
    if (!running || !turnId) { this.#runningCommands.delete(itemId); return }
    const known = this.#runningCommands.get(itemId)
    this.#runningCommands.set(itemId, { turnId, processId: processId ?? known?.processId ?? null })
  }

  /** Called by the runtime as turns open and close on this thread. */
  noteTurnStarted(turnId: string): void {
    this.#turnRevision++
    this.#currentTurnId = turnId
    if (this.#pendingSilentOrder) {
      this.#silentTurnIds.set(turnId, { kind: this.#pendingNoticeKind })
      this.#pendingNoticeKind = undefined
      this.#pendingSilentOrder = false
    }
  }

  noteTurnEnded(turnId: string): void {
    this.#turnRevision++
    if (this.#currentTurnId === turnId) {
      this.#currentTurnId = null
      this.#pendingInputs.length = 0
    }
    this.#silentTurnIds.delete(turnId)
    this.#interruptions.delete(turnId)
    for (const [item, command] of this.#runningCommands) if (command.turnId === turnId) this.#runningCommands.delete(item)
    for (const settled of this.#turnEndWaiters) settled()
  }

  commandsAtInterrupt(turnId: string): readonly string[] | undefined {
    return this.#interruptions.get(turnId)?.commands
  }

  get activeTurnId(): TurnId | null {
    return this.#currentTurnId ? makeTurnId(this.#currentTurnId) : null
  }

  /** A resume subscribes to a running thread without repeating its turn/started. */
  async recoverActiveTurn(): Promise<void> {
    const revision = this.#turnRevision
    const turns = await this.deps.server.request('thread/turns/list', {
      threadId: this.id, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded',
    })
    // A notification heard during the read is newer than its snapshot.
    if (this.#closing || this.#turnRevision !== revision) return
    const active = turns.data.find((turn) => turn.status === 'inProgress')
    if (active) this.noteTurnStarted(active.id)
  }

  /** Both events for the brief use one id. Later messages in this turn are the person's. */
  silentOpening(turnId: string, itemId: string): { kind?: 'agentBrief' } | undefined {
    const order = this.#silentTurnIds.get(turnId)
    if (!order) return
    order.opening ??= itemId
    return order.opening === itemId ? order : undefined
  }

  async send(input: readonly UserContent[], opts?: { readonly recordAs?: 'user' | 'notice'; readonly noticeKind?: 'agentBrief'; readonly signal?: AbortSignal }): Promise<TurnId> {
    this.#starting += 1
    try {
      return await this.#send(input, opts)
    } finally {
      this.#starting -= 1
      // Said after the send's own outcome, never in place of it: a throw here
      // must not replace the rejection the caller is waiting on.
      if (this.#starting === 0) {
        try { this.deps.startSettled?.(this.id) } catch { /* the next status says it */ }
      }
    }
  }

  /** Sends still waiting on Codex to start their turn: no idle is said over one. */
  get starting(): number {
    return this.#starting
  }

  async #send(input: readonly UserContent[], opts?: { readonly recordAs?: 'user' | 'notice'; readonly noticeKind?: 'agentBrief'; readonly signal?: AbortSignal }): Promise<TurnId> {
    const signal = opts?.signal
    if (signal?.aborted) throw signal.reason
    const overrides = this.#pendingOverrides
    this.#pendingOverrides = {}
    const enriched = await this.#withContext(recordDeskInput(input))
    // Withdrawn while its context resolved: nothing is written, and the overrides wait for the next turn.
    if (signal?.aborted) {
      this.#pendingOverrides = { ...overrides, ...this.#pendingOverrides }
      throw signal.reason
    }
    this.#pendingInputs.push(enriched)
    const silent = opts?.recordAs === 'notice'
    if (silent) {
      this.#pendingSilentOrder = true
      this.#pendingNoticeKind = opts.noticeKind
    }
    // Asked just before the turn, and not waited for. Codex 0.173 takes the two in order, while a name that reaches it as the
    // turn begins is refused now and then: the thread's file is still empty (4 of 20, 2026-12-25).
    // Skipped for a standing order: it is not what opened this conversation for a person, and must not name the row after it.
    const unname = silent ? null : this.#nameFromOpeningMessage(enriched)
    const revision = this.#turnRevision
    let response: CodexProtocol.v2.TurnStartResponse
    try {
      response = await this.deps.server.request('turn/start', {
        threadId: this.id,
        input: enriched.map(toCodexInput),
        ...overrides,
      })
    } catch (error) {
      const at = this.#pendingInputs.indexOf(enriched)
      if (at !== -1) this.#pendingInputs.splice(at, 1)
      if (silent) {
        this.#pendingSilentOrder = false
        this.#pendingNoticeKind = undefined
      }
      // The turn did not start, so what it was to carry is still to be carried, by the next one, unless a newer value was told
      // while it was being refused. Without it, the folders a person was told were set would be gone, and a hold that read them
      // back would read the sandbox they were never applied to.
      this.#pendingOverrides = { ...overrides, ...this.#pendingOverrides }
      // Nor did this message open the conversation: the one that does will name it.
      unname?.()
      throw error
    }
    if (this.#turnRevision === revision) this.#currentTurnId = response.turn.id
    // Withdrawn while the agent was accepting it: the turn it started is stopped, not left to run.
    if (signal?.aborted) {
      const stopping: Promise<unknown> = this.#currentTurnId === response.turn.id
        ? this.interruptTurn()
        : this.deps.server.request('turn/interrupt', { threadId: this.id, turnId: response.turn.id }, { timeoutMs: 2_000 })
      await stopping.catch(() => undefined)
      throw signal.reason
    }
    if (!silent) {
      // What the person sent, not what the adapter put in front of it: a hand-off to Codex was called "Git" (review of #231).
      // Skipped for a standing order, like the name above.
      this.#noteOpening(input)
      this.#nameable = false
    }
    return makeTurnId(response.turn.id)
  }

  /**
   * Remembers how the conversation opened, for the row above. Only the first
   * ask: what a list shows is where a conversation started, and a follow-up
   * that renamed the row every turn would be a moving target.
   */
  #noteOpening(input: readonly UserContent[]): void {
    this.#touchedAt = Date.now()
    // Only where the first message sent here really is the first message:
    // on a resumed thread it is a follow-up, and Codex's stored preview is
    // the opening.
    if (!this.deps.created || this.#opening !== null) return
    const text = openingOfContent(recordDeskInput(input))
    this.#opening = text.slice(0, 120) || null
  }

  /**
   * Names a thread Codex will not name itself — but only when the message
   * that opened it was not the person's words alone.
   *
   * Codex shows a thread's `name`, and falls back to the first message when
   * there is none. That fallback reads fine until HarnessDesk prepends its
   * own `<context source=…>` block for a chip or a hand-off packet: Codex's
   * window then shows the envelope, while this one shows the ask, and one
   * conversation has two names. So where HarnessDesk caused the problem,
   * HarnessDesk cleans up after itself, through Codex's own naming call.
   *
   * Never otherwise: a plain first message already reads the same in both
   * windows, and leaving those unnamed keeps whatever Codex Desktop would
   * name them if the thread is opened there. Once only, and never over a
   * name — a rename in either window is the last word. The answer takes the
   * claim back, for a turn that Codex refused.
   */
  #nameFromOpeningMessage(input: readonly UserContent[]): (() => void) | null {
    if (!this.#nameable) return null
    if (!this.#misnamed && !input.some(part => part.type === 'text' && part.deskContext && part.deskContext.prefixLength > 0)) return null
    const name = nameFromMessage(openingOfContent(input))
    if (!name) return null
    // A name is a courtesy. A thread that would not take one still runs,
    // and shows the message it opened with — the state it was already in.
    void this.setTitle(name).catch(() => {})
    const asked = this.#namesAsked
    return () => { if (this.#namesAsked === asked) this.#nameable = this.#misnamed = true }
  }

  async steer(input: readonly UserContent[]): Promise<void> {
    const turnId = this.#requireActiveTurn('steer')
    const recorded = recordDeskInput(input)
    this.#pendingInputs.push(recorded)
    try {
      await this.deps.server.request('turn/steer', {
        threadId: this.id,
        input: recorded.map(toCodexInput),
        // Codex treats this as a precondition and rejects the call if the turn
        // moved on, which is the behaviour we want: steering the wrong turn is
        // worse than failing.
        expectedTurnId: turnId,
      })
    } catch (error) {
      const at = this.#pendingInputs.indexOf(recorded)
      if (at !== -1) this.#pendingInputs.splice(at, 1)
      throw error
    }
  }

  /**
   * Stop: ends the turn running on this thread and every sub-agent turn below
   * it, so nothing this conversation started keeps working after a person
   * presses Stop.
   *
   * Codex stops only the thread it is asked about (`Session::interrupt_task`
   * aborts that thread's own turn, 0.167.1) and its sub-agents are threads of
   * their own, so the runtime asks each of them in turn. This thread's own
   * stop is written first and the descendants are asked in the same tick.
   * The call settles once this thread has answered and the tree has been
   * asked, or after `TREE_WAIT_MS` of the tree at most, so a stalled process
   * cannot hold a Stop for the sum of its per-request bounds; the sweep goes
   * on in the background. Only this thread's own answer can make it fail.
   * Nothing is unsubscribed: the conversation stays open.
   *
   * With this thread's own turn over and sub-agents below it still working
   * (`subagentsRunning`), Stop asks only the tree: there is no turn here to
   * stop, and nothing is started on this thread. With neither, it is refused
   * as before. So is a Stop that lands while a send is still starting a turn
   * here (`#starting`): stopping only the tree would leave the turn being
   * started to run as if Stop had covered it, so nothing is stopped and the
   * refusal says no turn is running yet; the next Stop finds it running.
   */
  async interrupt(): Promise<void> {
    if (this.#currentTurnId === null && this.#starting === 0 && this.deps.subagentsRunning?.(this.id)) {
      await this.#stopTree()
      return
    }
    const turnId = this.#requireActiveTurn('interrupt')
    // Read before the stop is asked: the turn's end lets go of its commands.
    const commands = [...this.#runningCommands].filter(([, command]) => command.turnId === turnId)
    const own = this.interruptTurn()
    const [result] = await Promise.allSettled([own.then(() => this.#endCommands(commands)), this.#stopTree()])
    if (result.status === 'rejected') throw result.reason
  }

  outlasting(): readonly string[] {
    return this.deps.outlasting?.(this.id) ?? []
  }

  /**
   * Ends the commands the stopped turn was still running.
   *
   * `turn/interrupt` aborts the turn and leaves the processes its commands
   * started running under the app-server (iOS hands-on 12-17: a stopped
   * turn's `sleep 60` ran its full minute and completed after the Stop). A
   * command Codex runs through its unified exec keeps a process id, and
   * Codex's own `thread/backgroundTerminals/terminate` ends it by that id; a
   * command whose id was not yet told is found by its item in
   * `thread/backgroundTerminals/list`. Nothing is killed here: Codex ends its
   * own process. Each call is bounded to two seconds and a failure is ignored,
   * like the sub-agent sweep, so a Codex without the calls still stops the turn.
   */
  async #endCommands(commands: readonly (readonly [string, { readonly processId: string | null }])[]): Promise<void> {
    if (commands.length === 0) return
    const processIds = new Set(commands.flatMap(([, command]) => command.processId ? [command.processId] : []))
    const unnamed = new Set(commands.flatMap(([item, command]) => command.processId ? [] : [item]))
    if (unnamed.size > 0) {
      try {
        const listed = await this.deps.server.request('thread/backgroundTerminals/list', { threadId: this.id }, { timeoutMs: 2_000 })
        for (const terminal of listed.data) if (unnamed.has(terminal.itemId)) processIds.add(terminal.processId)
      } catch {
        // An older Codex, or one that did not answer: what was named is still ended.
      }
    }
    await Promise.all([...processIds].map(async (processId) => {
      try {
        await this.deps.server.request('thread/backgroundTerminals/terminate', { threadId: this.id, processId }, { timeoutMs: 2_000 })
      } catch {
        // Ended on its own since, or refused: the turn is stopped either way.
      }
    }))
  }

  /** Asks every sub-agent turn below this thread to stop; settles within `TREE_WAIT_MS` and never rejects. */
  #stopTree(): Promise<void> {
    const tree = this.deps.stopDescendants?.(this.id) ?? Promise.resolve()
    let timer: ReturnType<typeof setTimeout> | undefined
    return Promise.race([tree, new Promise<void>(resolve => { timer = setTimeout(resolve, TREE_WAIT_MS) })])
      .finally(() => clearTimeout(timer))
  }

  /**
   * Stops the turn running on this thread, and only that one.
   *
   * Codex checks a stop against the turn it holds as running and, refusing
   * one that names another, says which it holds: "expected active turn id …
   * but found …". Codex's own terminal client stops that turn instead, once
   * — "Review flows can swap the active turn before the TUI processes the
   * corresponding notification" (`tui/src/app/thread_routing.rs`, 0.145.0;
   * the same retry in 0.155.0) — and so does this. The turn named first is
   * the one `interruptible` says, which for a review is already the one
   * Codex holds; the retry is for a Codex that holds another.
   */
  async interruptTurn(): Promise<void> {
    const turnId = this.#requireActiveTurn('interrupt')
    const prior = this.#interruptions.get(turnId)
    if (prior) return prior.pending
    // The interrupt can turn a running command into a failed completion before
    // the turn ends. Remember which commands were still running when Stop came.
    const commands = [...this.#runningCommands].flatMap(([id, command]) => command.turnId === turnId ? [id] : [])
    const named = this.deps.interruptible?.(this.id, turnId) ?? turnId
    const request = (id: string) => this.deps.server.request('turn/interrupt',
      { threadId: this.id, turnId: id }, { timeoutMs: 2_000 })
    const interruption = (async () => {
      try {
        try { await request(named) } catch (error) {
          const held = heldTurn(error)
          if (held === null || held === named) throw error
          await request(held)
        }
      } catch (error) {
        this.#interruptions.delete(turnId)
        throw error
      }
    })()
    // Keep an acknowledged interrupt until completion, so close after Stop
    // never repeats a request the app-server can leave unanswered.
    this.#interruptions.set(turnId, { pending: interruption, commands })
    return interruption
  }

  #waitForTurnEnd(turnId: string): Promise<void> {
    if (this.#currentTurnId !== turnId) return Promise.resolve()
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer)
        this.#turnEndWaiters.delete(settled)
        resolve()
      }
      const settled = () => { if (this.#currentTurnId !== turnId) finish() }
      // An acknowledged interrupt can precede its notice. Hear the notice
      // before unsubscribing, but do not hold a close forever if it is lost.
      const timer = setTimeout(finish, 2_000)
      this.#turnEndWaiters.add(settled)
    })
  }

  /**
   * Prepends plugin-contributed context to the turn.
   *
   * Context is not a tool on purpose: the agent should not have to decide to
   * call something in order to learn the conventions of the repository it is
   * already working in.
   */
  async #withContext(input: readonly UserContent[]): Promise<readonly UserContent[]> {
    const registry = this.deps.capabilities
    if (!registry) return input
    try {
      const entries = await registry.resolveContext({
        sessionId: this.id,
        runtime: this.runtime,
        workspaceRoot: this.#state.cwd,
      })
      const preamble = contextPreamble(entries)
      if (!preamble) return input
      return [deskContextContent(preamble), ...input]
    } catch {
      // Context is an enhancement; failing to resolve it must not block a turn.
      return input
    }
  }

  #requireActiveTurn(action: string): string {
    if (!this.#currentTurnId) {
      throw new Error(`Cannot ${action}: no turn is currently running in this session.`)
    }
    return this.#currentTurnId
  }

  async respondToApproval(id: ApprovalId, decision: ApprovalDecision): Promise<void> {
    this.deps.approvals.respond(id, decision)
  }

  /**
   * The settings that are not options. `cwd` goes through
   * `thread/settings/update` like everything else; workspace roots are only
   * accepted on `turn/start`, so they ride along with the next turn.
   */
  async updateSettings(patch: Partial<SessionSettings>): Promise<void> {
    if (patch.model !== undefined) await this.setOption('model', patch.model)
    if (patch.cwd !== undefined) {
      await this.deps.server.request('thread/settings/update', { threadId: this.id, cwd: patch.cwd })
      this.#replaceState({ ...this.#state, cwd: patch.cwd })
    }
    if (patch.workspaceRoots !== undefined) {
      this.#pendingOverrides['runtimeWorkspaceRoots'] = [...patch.workspaceRoots]
      this.#replaceState({ ...this.#state, workspaceRoots: [...patch.workspaceRoots] })
    }
  }

  /**
   * Drops the last `turns` turns. Codex changes the thread; the files it
   * wrote stay on disk, which the interface warns about before calling.
   *
   * With the verb the thread's history takes (`undoTurns`): `thread/rollback`
   * is refused a paginated thread — every thread Codex has started since
   * 0.151.0 — and removed in 0.160.0, so newer Codex versions cannot undo a
   * legacy thread either.
   */
  async rollback(turns: number): Promise<void> {
    await undoTurns(this.deps.server, this.deps.thread, turns)
  }

  async compact(): Promise<void> {
    await this.deps.server.request('thread/compact/start', { threadId: this.id })
  }

  async setMemoryMode(enabled: boolean): Promise<void> {
    await this.deps.server.request('thread/memoryMode/set', {
      threadId: this.id,
      mode: enabled ? 'enabled' : 'disabled',
    })
    // Codex sends no notification for this, so the change is announced here;
    // the fold keeps `session.memory` current for the menu's checkmark.
    this.deps.emit({ type: 'session/memory', sessionId: this.id, enabled })
  }

  /**
   * Reviews a set of changes — and never with Codex's own `"detached"`
   * delivery.
   *
   * That delivery forked this thread's whole history into a sub-agent. Codex
   * 0.155.0 deprecates it: every request for it is answered with a
   * `deprecationNotice`, which reached the person as a toast of wire names,
   * and one on a thread with paginated history — every thread 0.155.0 starts
   * — is then refused outright. Codex's advice is the route taken here: a new
   * thread (`thread/start`), and an inline review on it. 0.145.0, the oldest
   * Codex this adapter runs, takes every call of it; the evidence is
   * `script/probe/review-side-thread.mjs`, run against both.
   *
   * So `detached` is a conversation of its own: set up like this one, named
   * for what it reviews, registered like any other so its turn streams to the
   * interface, and handed back for the shell to open. This thread hears
   * nothing of it. The reviewer reads the working tree, not this
   * conversation, as Codex's own inline review always has.
   */
  async review(target: ReviewRequest): Promise<CodexSession | null> {
    if (target.delivery !== 'detached') {
      await this.#startReview(target)
      return null
    }
    if (!this.deps.startBeside) throw new Error('This Codex session cannot start another beside it.')
    const side = await this.deps.startBeside(this)
    try {
      await side.#startReview(target)
    } catch (error) {
      await side.close()
      throw error
    }
    // Named once the review is under way, so one Codex refused leaves no
    // named, empty thread behind. A name is a courtesy: a thread that will
    // not take one is still reviewing.
    await side.setTitle(reviewTitle(target)).catch(() => {})
    return side
  }

  /**
   * `review/start`, inline on this thread. The review's turn is not taken
   * from the answer, as a sent message's is: the notifications carry its
   * start and its end in order (`ReviewTurns`), and the answer is not ordered
   * against them — taken after a quick review's end, it would hold the
   * thread busy for good.
   */
  async #startReview(target: ReviewRequest): Promise<void> {
    await this.deps.server.request('review/start', {
      threadId: this.id,
      target: toCodexReviewTarget(target),
      delivery: 'inline',
    })
    this.#touchedAt = Date.now()
  }

  /** Sets or clears the session's standing objective. */
  async setGoal(objective: string | null): Promise<void> {
    if (objective === null) {
      await this.deps.server.request('thread/goal/clear', { threadId: this.id })
      return
    }
    await this.deps.server.request('thread/goal/set', { threadId: this.id, objective })
  }

  async setTitle(title: string): Promise<void> {
    // Named from the moment it is asked for, so the opening message never names it again: Codex can answer after the turn
    // has begun, and the message's own name would then be the last word. A review's side thread is named before anyone
    // has written in it.
    const asked = ++this.#namesAsked, nameable = this.#nameable
    this.#nameable = false
    try {
      await this.deps.server.request('thread/name/set', { threadId: this.id, name: title })
    } catch (error) {
      // Refused before anything opened the thread: the opening message may still name it.
      if (asked === this.#namesAsked && this.#opening === null) this.#nameable = nameable
      throw error
    }
    if (asked === this.#namesAsked) this.#name = title
  }

  #closing: Promise<void> | null = null

  close(): Promise<void> {
    if (this.#closing) return this.#closing
    this.#closing = Promise.resolve().then(() => this.#close()).catch((error: unknown) => {
      this.#closing = null
      throw error
    })
    this.deps.onClosed(this.id, this.#closing)
    return this.#closing
  }

  async #close(): Promise<void> {
    // Closing a pane ends its work before dropping the subscription that
    // carries completion and approvals back to the host. Other threads stay live.
    const turnId = this.#currentTurnId
    if (turnId !== null) {
      try { await this.interruptTurn() } catch (error) {
        if (!(error instanceof CodexRpcError) || error.message !== 'no active turn to interrupt') throw error
        this.noteTurnEnded(turnId)
      }
      await this.#waitForTurnEnd(turnId)
    }
    this.deps.onReleasing?.(this.id)
    let status: CodexProtocol.v2.ThreadUnsubscribeStatus | undefined
    try {
      status = (await this.deps.server.request('thread/unsubscribe', { threadId: this.id }, { timeoutMs: 2_000 })).status
    } catch {
      // Unsubscribing is best-effort — the thread is already detached on our
      // side, and a dead app-server has nothing to unsubscribe from.
    } finally {
      this.deps.onReleased?.(this.id, status)
    }
  }
}

const settingsChanged = (a: ThreadState, b: ThreadState): boolean =>
  a.cwd !== b.cwd ||
  a.model !== b.model ||
  a.modelProvider !== b.modelProvider ||
  a.workspaceRoots.join('\0') !== b.workspaceRoots.join('\0')

/**
 * Whether an update moves anything Codex last reported — which is whether
 * Codex will say anything about it: it announces a change, and answers one
 * that moves nothing with `{}` alone (measured on 0.149.0). Every value an
 * option writes is a string or null, so identity is the comparison.
 */
const movesAnything = (
  state: ThreadState,
  update: Omit<CodexProtocol.v2.ThreadSettingsUpdateParams, 'threadId'>,
): boolean => {
  const next = applyUpdate(state, update)
  return (Object.keys(next) as (keyof ThreadState)[]).some((key) => next[key] !== state[key])
}

/** A value as its control words it: the choice's label, or the value itself where the control has none. */
const labelOf = (option: ConfigOption, value: OptionValue): string =>
  (option.type === 'select' ? option.choices.find((choice) => choice.value === value)?.label : undefined) ??
  String(value)

/** What a `thread/settings/update` with these fields asks for, laid over the state — a prediction, never a reading. */
const applyUpdate = (
  state: ThreadState,
  update: Omit<CodexProtocol.v2.ThreadSettingsUpdateParams, 'threadId'>,
): ThreadState => ({
  ...state,
  ...(update.model != null ? { model: update.model } : {}),
  ...(update.effort !== undefined ? { effort: update.effort } : {}),
  ...(update.approvalPolicy != null ? { approvalPolicy: update.approvalPolicy } : {}),
  ...(update.approvalsReviewer != null ? { approvalsReviewer: update.approvalsReviewer } : {}),
  ...(update.permissions != null ? { permissions: update.permissions, sandbox: null } : {}),
  ...(update.serviceTier !== undefined ? { serviceTier: update.serviceTier } : {}),
  ...(update.collaborationMode
    ? {
        mode: update.collaborationMode.mode,
        effort: update.collaborationMode.settings.reasoning_effort,
      }
    : {}),
})

const toCodexInput = (content: UserContent): CodexProtocol.v2.UserInput => {
  switch (content.type) {
    case 'text':
      return { type: 'text', text: content.text, text_elements: [] }
    case 'image':
      return { type: 'image', url: content.url }
    case 'localImage':
      return { type: 'localImage', path: content.path }
    case 'skill':
      return { type: 'skill', name: content.name, path: content.path }
    case 'mention':
      return { type: 'mention', name: content.name, path: content.path }
  }
}

/**
 * The turn Codex holds as running, from its refusal of a stop that named
 * another — read the way Codex's own terminal client reads it
 * (`active_turn_interrupt_race`, `tui/src/app.rs`, 0.145.0 and 0.155.0),
 * and checked against both by `script/probe/review-side-thread.mjs`. Null for
 * any other failure.
 */
const heldTurn = (error: unknown): string | null => {
  if (!(error instanceof CodexRpcError)) return null
  return /^expected active turn id .*? but found (.+)$/.exec(error.message)?.[1] ?? null
}

/**
 * What a review's own thread is called: what it reviews, since that is all
 * there is to tell one from another in a list.
 */
const reviewTitle = (target: ReviewRequest): string => {
  switch (target.type) {
    case 'uncommitted':
      return 'Review of uncommitted changes'
    case 'baseBranch':
      return `Review of changes against ${target.branch}`
    case 'commit':
      return `Review of commit ${target.sha.slice(0, 7)}`
    case 'custom':
      return `Review: ${nameFromMessage(target.instructions) ?? 'custom instructions'}`
  }
}

const toCodexReviewTarget = (target: ReviewRequest): CodexProtocol.v2.ReviewTarget => {
  switch (target.type) {
    case 'uncommitted':
      return { type: 'uncommittedChanges' }
    case 'baseBranch':
      return { type: 'baseBranch', branch: target.branch }
    case 'commit':
      return { type: 'commit', sha: target.sha, title: null }
    case 'custom':
      return { type: 'custom', instructions: target.instructions }
  }
}
