import type { FlowHostRole, FlowJson, FlowProviderPin, FlowStepEnd, FlowStepEvent } from './flow-steps.js'
import type { AgentDefinition, AgentEntry, SeatPlan } from './agent.js'
import type { AttachmentDeclaration } from './attachments.js'
import type { PluginFlowSource, StartContext } from './authoring.js'
import type { CeilingLevel, ReviewTargetBinding } from './evidence.js'
import type { LandedRevision } from './merge-branch.js'
import type { FindingRunState } from './findings.js'
import type { Flow, FlowCheck, FlowInput, FlowProblem, FlowRun, FlowSeat, FlowThen } from './flow.js'

/** The second-generation, Agent-routed flow document. */
export interface FlowAgentRole {
  readonly id: string
  readonly kind: 'agent'
  readonly uses: readonly string[]
  readonly seats: readonly FlowSeat[]
  readonly count?: number
  readonly isolate: boolean
  readonly grant: CeilingLevel
  readonly independentOf: readonly string[]
  /**
   * Whether this role's siblings in one round are blind to each other's
   * packages and findings until it closes. Absent means true, and the file
   * says `blind: false` to let them see; publication waits for the round to
   * close either way. Only an Agent role says it.
   */
  readonly blind?: boolean
  /** Agents this role's seats may consult with `ask_agent`, read-only, one level deep. Absent: none. */
  readonly ask?: FlowAsk
}

/**
 * Who a role's seats may ask, and how much. `agent` in the tool names one of
 * `seats`' runtimes; the asked agent runs held at the read ceiling, cannot ask
 * again, and is discarded after it answers.
 */
export interface FlowAsk {
  readonly seats: readonly FlowSeat[]
  /** Asks per seat, per run: 1 to 20. */
  readonly times: number
  /** How long one ask may take, 30 to 900 seconds; absent is 300. */
  readonly timeoutSeconds?: number
}

/** The bounds of `ask`, shared by the file's parser, the wire and the engine. */
export const FLOW_ASK_LIMITS = {
  seats: 4,
  times: { min: 1, max: 20 },
  timeoutSeconds: { min: 30, max: 900, default: 300 },
} as const

export type FlowPolicyRole = FlowAgentRole | FlowHostRole
  | { readonly id: string; readonly kind: 'check'; readonly check: FlowCheck }
  | {
    readonly id: string
    readonly kind: 'person'
    readonly outcomes: readonly string[]
    /** Choose a predecessor revision, including at a terminal step. */
    readonly review?: boolean
    /** This outcome requires a clean, explicitly observed empty diff on the selected attempt. */
    readonly unchanged?: string
  }

export type FlowEvidenceGuard =
  | { readonly check: string }
  | { readonly ci: 'green' }
  | { readonly review: string }
  | { readonly pr: 'open' | 'merged' }
  | { readonly diff: true }

export interface FlowPolicyRule {
  readonly id: string
  readonly on: string
  readonly when?: {
    readonly every?: readonly string[]
    readonly any?: readonly string[]
    readonly evidence?: readonly FlowEvidenceGuard[]
    /**
     * `open`: the round that just finished raised findings that are still open, and no person has declined.
     * A rule that names it fires at most once in a run, and only while the run's round budget has room
     * for the repair, its re-review and the handoff.
     */
    readonly findings?: 'open'
  }
  readonly then: FlowThen
}

/**
 * How long a run may go before it stops for a person: `rounds` closed rounds
 * in all, and `withoutProgress` closed rounds in a row that brought no new
 * evidence. YAML spells the second `without-progress`.
 */
export interface FlowBudget {
  readonly rounds: number
  readonly withoutProgress: number
}

/** What a new-format run gets when its file names no budget. */
export const DEFAULT_FLOW_BUDGET: FlowBudget = { rounds: 3, withoutProgress: 2 }

/** Fetch a configured remote at start; absent branch means its advertised default (HEAD). */
export interface FlowBase {
  readonly remote: string
  readonly branch?: string
}

/** Frozen before any Seat opens, and reused by every later or recovered round. */
export interface FlowBasePin extends FlowBase {
  readonly at: string
}

export interface FlowPolicy {
  readonly version: 2
  readonly name: string
  readonly description?: string
  /** Short, single-line picker copy; the description remains the full explanation. */
  readonly summary?: string
  readonly base?: FlowBase
  readonly inputs: readonly FlowInput[]
  readonly roles: readonly FlowPolicyRole[]
  /** Successful outcomes by role, read after no continuation rule matches. */
  readonly complete?: Readonly<Record<string, readonly string[]>>
  readonly rules: readonly FlowPolicyRule[]
  readonly seed: FlowThen
  readonly messaging: 'board-only' | 'members'
  readonly wait: number
  readonly rearm?: number
  /** Absent in a file that names none: a run started from it freezes `DEFAULT_FLOW_BUDGET`. */
  readonly budget?: FlowBudget
  readonly layout?: unknown
}

/** A person may explicitly choose a revision, or be required to by an outgoing review guard. */
export const isPersonReviewStep = (policy: FlowPolicy, roleId: string): boolean => {
  const role = policy.roles.find((role) => role.id === roleId)
  if (role?.kind !== 'person') return false
  if (role.review === true) return true
  return policy.rules?.some((rule) =>
    rule.on === roleId && rule.when?.evidence?.some((guard) => 'review' in guard) === true,
  ) ?? false
}

export type FlowDocument =
  | { readonly format: 'legacy'; readonly flow: Flow }
  | { readonly format: 'agents'; readonly flow: FlowPolicy }

export interface FlowBinding {
  readonly role: string
  readonly index: number
  readonly agent: AgentDefinition
  readonly origin: AgentEntry['origin']
  readonly digest: string
  readonly seats: readonly FlowSeat[]
  readonly grant: CeilingLevel
}

export interface CompiledFlow {
  readonly pluginSource?: PluginFlowSource
  /** Selected source provider incarnation and canonical project identity, frozen together. */
  readonly sourceProjectDigest?: string
  readonly providers?: Readonly<Record<string, FlowProviderPin>>
  readonly document: FlowDocument
  readonly bindings: readonly FlowBinding[]
  readonly problems: readonly FlowProblem[]
}

/** A change that moved past its review: `approved` is what was read, `at` what the branch is at. */
export interface FlowUnreviewed {
  readonly approved: string
  readonly at: string
}

/**
 * One round of a run on a Goal: the cards it opened, the Seats that hold
 * them, and the evidence it was opened on. `cause` is the idempotency key the
 * round was opened under, so a repeated notice can never open it twice.
 */
export interface FlowRoundState {
  readonly n: number
  readonly role: string
  readonly cards: readonly number[]
  readonly seats: readonly string[]
  readonly evidence: readonly string[]
  readonly state: 'opening' | 'running' | 'waiting-evidence' | 'closed'
  readonly cause: string
  /** The person round that requested this work. These rounds are recorded without using the automatic round budget. */
  readonly personRequested?: number
  /** Card whose revision needs a person to provide pull request evidence. */
  readonly pullRequestWait?: number
  /** What a person's round asked to approve where it already was: the commit and the branch it was whole on when the round opened, though the change's own branch has another name (#2932). */
  readonly inPlace?: FlowStartedOn
  /**
   * A person's review step whose change moved after the review approved it: the commit that was approved, and the one
   * the branch is at, which nobody has reviewed. The host's last answer of the question's own rule, so the Run can say
   * it before the question is opened: read when the step opens, when a turn of the Team ends and when the question is
   * asked. Absent when the branch had not moved.
   */
  readonly unreviewed?: FlowUnreviewed
  /** Host projection: whether this live round currently seals its siblings’ work. Absent on older hosts. */
  readonly blind?: boolean
}

type BudgetRound = Pick<FlowRoundState, 'n' | 'personRequested'>

export const automaticRoundNumber = (n: number, rounds: readonly BudgetRound[]): number =>
  n - rounds.filter(round => round.n <= n && round.personRequested !== undefined).length

export const automaticRoundsClosed = (closed: readonly number[], rounds: readonly BudgetRound[]): number =>
  closed.length - rounds.filter(round => round.personRequested !== undefined && closed.includes(round.n)).length

/**
 * One piece of external work a run did or tried to do, journaled before it
 * started. `uncertain` means the desk stopped between starting it and
 * learning how it ended, and a person has to look before it is tried again.
 */
export interface FlowOperation {
  readonly key: string
  readonly kind: 'seat' | 'turn' | 'check' | 'round'
  readonly state: 'prepared' | 'started' | 'finished' | 'uncertain'
  readonly card: number | null
  readonly seat: string | null
  /** A finished check: how its command ended, which the answer the Flow reads from it does not say. */
  readonly exit?: number | null
  readonly timedOut?: boolean
}

/**
 * Why a check cannot be run again from what its run and its own operation
 * already say, in the sentence the host refuses with (`flow/preview`'s `retry`).
 * A window holds both, so it can show the reason beside a disabled control
 * without asking. Null when neither says no: the host can still refuse for what
 * only it sees — a checkout that moved, cleanup still pending, a held or
 * wrapped Team — and does, in the consent dialog. A test holds the two
 * sentences to the host's (`flow-checks.test.ts`).
 */
export const checkRetryRefusal = (run: FlowExecution['state'], operation: FlowOperation['state'] | null): string | null => {
  if (operation !== 'finished' && operation !== 'uncertain') return 'This check is not waiting to be run again.'
  return run === 'settled' || run === 'stopped' ? `This run is ${run === 'settled' ? 'done' : run}. Start a new run to run this check again.` : null
}

/**
 * One result the desk recorded for a check card's command: what it exited with
 * and printed, the commit it ran at, and the word the Flow reads it as.
 *
 * A check run again adds one and rewrites none, because each is a durable
 * evidence record of its own; `FlowOperation` is a single record a retry
 * overwrites, and `evidence/board` folds a card to its latest fact, so
 * `flow/check/attempts` is the read that returns the earlier ones. An attempt
 * exists once its result is recorded: one still running, or interrupted before
 * the desk could keep what it printed, is the card's operation, not yet an
 * attempt.
 */
export interface FlowCheckAttempt {
  /** The evidence record that holds this result. */
  readonly id: string
  /** 1 for the first result recorded, when its history is complete; null when skipped evidence may hide earlier results. */
  readonly n: number | null
  /** When the desk recorded it, in host milliseconds. */
  readonly at: number
  /** The commit it ran at. */
  readonly commit: string
  /** Its exit status; null when it did not exit by itself — it ran over its limit, was stopped, or never started. */
  readonly exit: number | null
  /** It ran over the check's limit and was stopped. */
  readonly timedOut: boolean
  /**
   * What the Flow's own mapping says this result is: its `exits` entry for the
   * exit status, else its `otherwise` (a timeout included). It is the word the
   * engine answers a completed check's card with; a result the desk stopped
   * part-way is mapped the same way, though the card took no answer from it.
   */
  readonly outcome: string
  /**
   * The last of what the command printed, at most 4,000 characters, exactly as
   * recorded. It is command output, which can hold anything a repository or a
   * tool printed: a surface shows it as text, through its sanitiser.
   */
  readonly tail: string
}

/** The readable check results and whether damaged evidence may hide earlier attempts. */
export interface FlowCheckAttempts {
  readonly attempts: readonly FlowCheckAttempt[]
  /** False when a skipped evidence line could belong to this check card. */
  readonly complete: boolean
}

/**
 * A run a trigger started (phase 8): the firing that started it, the trigger,
 * the closure digest its arm consented to, and whether its dispatch is held.
 * `dispatchHeld` is set before every start or later round a firing opens and
 * cleared only once that firing is durably recorded and every gate allows
 * work: while it is set, no Seat is opened, no card is handed over and no
 * check runs. `again` is the round a later firing opens, frozen at the start.
 */
export interface FlowIntake {
  readonly key: string
  readonly trigger: string
  readonly closureDigest: string
  readonly dispatchHeld: boolean
  readonly again: FlowThen | null
  /**
   * Why a gate that lifts on its own — the machine paused, the daily cap
   * below what is committed — holds this run's dispatch; null or absent when
   * nothing like that does. Such a hold records no stop: the run stays
   * running, and its release continues it.
   */
  readonly heldFor?: string | null
  /** Increases for each new transient hold, so interruption completion belongs to that hold alone. */
  readonly holdGeneration?: number
  /** The Seats whose turn ended while that hold stood: each is handed its card again once it lifts. */
  readonly rearm?: readonly string[]
  /** Rounds through this number were superseded and their cards cannot be handed out again. */
  readonly supersededThrough?: number
  /** Firing that last established the supersession boundary, including before its round exists. */
  readonly supersessionKey?: string
}

/** How a failed check's card begins the output it carries, so a reader of the card can tell that output apart. */
export const CHECK_OUTPUT_LEAD = 'Check output:\n'
/** The same, where the output was longer than the desk keeps: its first line may be the end of a longer one. */
export const CHECK_OUTPUT_END_LEAD = 'Check output, its end only:\n'
/** The most of a check's output the desk keeps: its last characters. */
export const CHECK_TAIL_LIMIT = 4_000
/** The host's own words before it says why each rule was passed over, in the reason of a Run that waits for a person. */
export const WAITS_FOR_YOU = 'so this waits for you'
/** What a passed-over rule says of a step that committed nothing: written by the host, read by a Run's story. */
export const NO_COMMITTED_CHANGE = 'checkout has no committed change since its step began'

/** Structured cause of a Run's departure from running. */
export type FlowExecutionEnd =
  | FlowStepEnd
  | { readonly kind: 'complete' }
  /** `unchanged`: a rule that takes this answer was passed over because this card committed nothing. */
  | { readonly kind: 'unrouted'; readonly card: number; readonly outcome: string; readonly unchanged?: true }
  /**
   * `by` is what the engine acts on: a stop somebody asked for, or the desk's own. `via` says who asked and through
   * which door, stamped by the host. Absent when it was the person in the window, and on older records.
   */
  | { readonly kind: 'stopped'; readonly by: 'person' | 'desk'; readonly via?: FlowStoppedVia }
  | { readonly kind: 'budget'; readonly which: 'rounds' | 'without-progress'; readonly used: number }
  | { readonly kind: 'stalled' }

/** Where a Run came from when it did not start in the window (`FlowExecution.startedBy`). */
export type FlowStartedBy =
  | { readonly via: 'cli' | 'mcp'; readonly client: string }
  /** A paired device, by its id here: a phone, a browser, or an assistant connected through the account. */
  | { readonly via: 'phone' | 'browser' | 'assistant'; readonly client: string; readonly name?: string; readonly request?: string }

/** Through which door a Run was stopped, when it was not the window (`FlowExecutionEnd`). */
export type FlowStoppedVia =
  | { readonly via: 'cli' | 'mcp'; readonly client: string }
  /** A paired phone, by its id here and what it was called. */
  | { readonly via: 'phone'; readonly client: string; readonly name?: string }
  | { readonly via: 'lead' }

/**
 * A flow run as execution state attached to one Goal. Its membership is the
 * Goal's Seats; this holds no member list of its own.
 */
export interface FlowExecution {
  /** Present only for a source explicitly selected from a plugin. */
  readonly pluginSource?: PluginFlowSource
  readonly providers?: Readonly<Record<string, FlowProviderPin>>
  readonly steps?: readonly FlowStepEvent[]
  readonly version: 2
  readonly id: string
  readonly goal: string
  /**
   * The questions the person said yes to at start, by `FlowProblem.confirm.id`:
   * seats confirmed as independent of the work they review although a provider
   * could not be read. Recorded on the run, so a restart seats them without
   * asking again; a known shared provider is still refused. A run from before
   * each seat had its own question holds the role's id, for every seat of it.
   */
  readonly independent?: readonly string[]
  /** Absent on older runs: attended, except trigger-origin work. */
  readonly attended?: boolean
  readonly overrides?: Readonly<Record<string, readonly FlowSeat[]>>
  readonly base?: FlowBasePin
  readonly document: FlowDocument
  /** Canonical parsed document's short digest, frozen at start; absent on older records. */
  readonly revision?: string | null
  /** Earlier Run this start continues; a link only, never permission to resume it. */
  readonly continues?: string | null
  /** The declared brief input, frozen at start; null when the Flow declares none. */
  readonly brief?: string | null
  readonly startedAt?: number
  /**
   * Who started the run when it came through a door other than the window:
   * the command line or an MCP client and the name it stated, or a paired
   * phone (`client` is the paired device's id, `name` what the phone was
   * called then, `request` the key its start carried, so one request is one
   * Run across a restart). Stamped by the host, never taken from a request;
   * absent on older runs and on runs started in the window, by a trigger or
   * by the Lead.
   */
  readonly startedBy?: FlowStartedBy | null
  /**
   * The branch checked out in the Team's folder when the Run began, and the
   * commit it stood on: what everything this Team did since is compared with
   * when that branch is where the change lands. Kept with the first round and
   * never rewritten. Absent when that folder was on no branch, and on a Run
   * begun before the desk kept it.
   */
  readonly startedOn?: FlowStartedOn
  /** First departure from running, stamped once; null until then. Absent on older records. */
  readonly endedAt?: number | null
  /** Current departure from running; cleared on resume. Absent on older records. */
  readonly currentEndedAt?: number | null
  /** Structured cause of the current departure; reason retains its existing sentence. */
  readonly end?: FlowExecutionEnd | null
  readonly state: 'running' | 'settled' | 'stopped' | 'stalled'
  /** A person may finish cleanup of this protected stopped run; absent for ordinary ended runs. */
  readonly canStop?: true
  readonly rounds: readonly FlowRoundState[]
  readonly operations: readonly FlowOperation[]
  readonly legacyRun: FlowRun | null
  readonly reason: string | null
  /** Asks used with `ask_agent`, by seat key, written by the host so a restarted desk keeps the count. */
  readonly asks?: Readonly<Record<string, number>>
  /**
   * A person's answer to a Seat's question that the Seat would not take,
   * even when asked twice. The question is already closed, so the answer is
   * kept here, on a stopped run, until `flow/answer/continue` hands it to
   * that Seat again. `canContinue` and `refusal` are read fresh on every
   * projection: `refusal` says why it cannot be sent now (the Seat is gone,
   * the card finished), and is null when it can.
   */
  readonly keptAnswer?: {
    readonly card: number
    readonly seat: string
    readonly question: string
    readonly answer: string
    readonly at: number
    readonly canContinue: boolean
    readonly refusal: string | null
  }
  /** The run's findings bookkeeping; absent on a run saved before it existed, which keeps its old behaviour. */
  readonly findings?: FindingRunState
  /** Set only on a run a trigger started. */
  readonly intake?: FlowIntake
  /**
   * Set on a run started from a front-door preview: every Seat it ever opens,
   * later and recovered rounds included, must hold its ceiling before it is
   * given work. Frozen at the start; a record that should carry it and does
   * not stops the run rather than seating under a weaker policy.
   */
  readonly requireHeld?: true
  /**
   * Set on a run started from a front-door preview of a branch, a pull
   * request, a diff or a working tree: what it works on, as the host
   * resolved it when the preview was taken and the token bound it.
   */
  readonly target?: FlowStartTarget
  /**
   * A plain-word sentence naming a card and the Seat still holding it, while
   * a release on this run is waiting on that Seat's turn to end — present
   * whenever one is, whatever `state` reads (`running`, `stalled`, `stopped`
   * or `settled`), and absent the moment nothing is pending any more. A
   * result field, computed fresh on every read from the in-memory pending
   * release itself and never stored: a restart drops it along with the
   * pending release it names, never leaving a stale sentence with no real
   * reason left to fall back to (#1027; review #1050 finding 3, round 3 —
   * `reason` itself is never touched by a pending release, so a surface
   * reading only `reason` still sees exactly what stopped or settled the
   * run).
   */
  readonly pendingReleaseNote?: string
}

/** Where a Run began (`FlowExecution.startedOn`): a branch and the commit it stood on. */
export interface FlowStartedOn {
  readonly branch: string
  readonly at: string
}

/**
 * Work of a Run's own that is already on the branch a person's answer merges
 * into, put there by an earlier round or before its writer moved to a branch
 * of its own. `at` is the newest such commit and `since` the commit the branch
 * stood on when the Run began.
 */
export interface FlowLanded extends LandedRevision {
  readonly since: string
  /** With `whole`: it was there when the person was asked, so the answer approves it. Absent, a person merged it since. */
  readonly inPlace?: true
}

/**
 * What a front-door run works on, resolved on the host and never taken from
 * a request. `head` is the commit every Seat of the run works at — each in
 * its own checkout of it — and null for a working tree, whose uncommitted
 * snapshot is only ever read in the project's own checkout.
 */
export interface FlowStartTarget {
  readonly kind: 'branch' | 'pull-request' | 'diff' | 'working-diff'
  readonly label: string
  readonly base: string | null
  /** PR destination branch name, observed by the host; absent on older runs. */
  readonly baseRef?: string
  /** Canonical repository observed by the host, absent on older runs. */
  readonly repository?: string
  /** The repository was only an origin proposal; this run can never earn merge authority. */
  readonly reviewBound?: false
  readonly head: string | null
  readonly pr: number | null
  readonly dirty: boolean
}

// ---------------------------------------------------------------- review

/**
 * One observed predecessor a review may name: a host-minted id bound to the
 * claimed card and frozen subject snapshot, never an arbitrary Git revision.
 */
export interface ReviewCandidate {
  readonly id: string
  readonly card: number
  readonly at: string
  readonly branch: string | null
  readonly evidence: readonly string[]
  readonly reviewTarget?: ReviewTargetBinding
  /** The Agent name that held this attempt, when the flow opened one. */
  readonly holder?: string
  /**
   * Set on a `review: true` person step's candidate whose branch moved after the agent review that approved it:
   * no agent review read `at`, and `approved` is the commit the review did approve. Absent when the approved
   * commit is the head offered.
   */
  readonly unreviewed?: { readonly approved: string }
  /** Set where this Run already put work on the branch the answer merges into. */
  readonly landed?: FlowLanded
  /** A clean, observed empty diff at this candidate’s revision. */
  readonly unchanged?: true
  /** Completion actions for this attempt when the card has an unchanged outcome. */
  readonly outcomes?: readonly string[]
  /** The attempt picked by the review that opened this decision. */
  readonly recommended?: true
}

/** What `record_review` takes: a structured verdict against one observed candidate, never prose. */
export interface ReviewInput {
  readonly intent: number
  readonly candidate: string
  readonly verdict: string
  readonly against?: readonly string[]
}

// --------------------------------------------------------------- catalogue

export type FlowOrigin = 'project' | 'user' | 'plugin' | 'builtin'

export interface FlowPluginProvider {
  readonly id: string
  readonly name: string
  readonly version: string | null
  readonly contributionId: string
  readonly revision: number
}

/** One flow the catalogue offers, from whichever layer's file wins. */
export interface FlowEntry {
  readonly id: string
  readonly origin: FlowOrigin
  readonly provider?: FlowPluginProvider
  readonly path: string
  readonly name: string
  readonly description: string | null
  readonly summary?: string | null
  readonly format: 'legacy' | 'agents' | null
  readonly problem: string | null
  /** A refused plugin template that can still be copied to the project. */
  readonly copyable?: true
  /** The policy already parsed by the catalogue, for miniature graphs; absent on older hosts. */
  readonly policy?: FlowPolicy | null
  readonly inputs?: FlowPolicy['inputs']
  readonly roles?: readonly Pick<FlowPolicyRole, 'id' | 'kind'>[]
  readonly shadows: readonly { readonly origin: FlowOrigin; readonly path: string; readonly provider?: FlowPluginProvider }[]
  /**
   * What this entry's own `layout.frontDoor` says, read once when the
   * catalogue is listed rather than by a second bulk call: `order` positions
   * it among the others, `contexts` names which starts it accepts. Absent or
   * `null` for a legacy-format, broken, or unlisted-layout flow — every
   * caller must read a missing value the same way it reads `null`. A present
   * `contexts` that omits a start means this shape refuses it; a `null` or
   * missing `contexts` means every start is accepted — absence is never a
   * refusal.
   */
  readonly frontDoor?: { readonly order: number | null; readonly contexts: readonly StartContext['kind'][] | null } | null
}

// ----------------------------------------------------------------- update

export interface FlowFileEdit {
  readonly path: string
  readonly before: string | null
  readonly after: string
}
export interface FlowUpdatePreview {
  readonly token: string
  readonly resuming: boolean
  readonly edits: readonly FlowFileEdit[]
  readonly problems: readonly FlowProblem[]
}
export interface FlowUpdateResult {
  readonly state: 'applied' | 'partial' | 'refused'
  readonly written: readonly string[]
  readonly message: string
}

// ---------------------------------------------------------------- preview

/** One role's slot in a dry run: the Agent it resolved to and how it would be seated. */
export interface FlowPreviewSeat {
  readonly role: string
  readonly index: number
  readonly agent: string | null
  readonly plan: SeatPlan
  readonly isolate: boolean
  /**
   * Whether a run opens this Seat in a worktree of its own, cut from the one
   * earlier step's commit it is handed, though its role does not say
   * `isolate` (#1053): `always` is every route into the role, `may` only some.
   */
  readonly atPredecessor?: 'always' | 'may'
  /** Whether this Seat is there to review, as the server decides it (`reviewsIn`): its round is a review series's round. */
  readonly reviews: boolean
  /** Host-computed dry decisions for a winning Seat whose Agent declares attachments. */
  readonly attachments?: {
    readonly skillsMode: 'runtime-defaults' | 'allowlist'
    readonly mcpMode: 'runtime-defaults' | 'allowlist'
    /** A null problem means this declaration would load when the Seat opens. */
    readonly declarations: readonly AttachmentDeclaration[]
    readonly refusal: string | null
  }
}

/**
 * A non-executing statement of what a flow would do: every seat it would
 * open, every check command verbatim, every guard's requirements, and
 * everything wrong with it. Opens no session, allocates no lane, sends no
 * turn, runs no command and creates no Goal.
 */
export interface FlowPreviewHostStep {
  /** The project's effective consent policy at preview time. */
  readonly mode?: import('./plugin-actions.js').ConsentMode
  readonly standingAt?: number
  readonly target?: string
  readonly role: string
  readonly kind: FlowHostRole['kind']
  readonly plugin: string
  readonly version: string | null
  readonly available: boolean
  readonly description: string
  readonly input: FlowJson
  /** Seconds after this step starts. */
  readonly timeout: number
  readonly unresolved: readonly string[]
}

export interface FlowPreview {
  readonly hostSteps?: readonly FlowPreviewHostStep[]
  /** Null when the flow has an error a start could not get past. */
  readonly token: string | null
  readonly attended?: boolean
  readonly overrides?: Readonly<Record<string, { readonly file: readonly FlowSeat[]; readonly run: readonly FlowSeat[] }>>
  readonly compiled: CompiledFlow
  readonly seats: readonly FlowPreviewSeat[]
  readonly commands: readonly {
    readonly role: string
    readonly run: string
    readonly cwd: string
    readonly timeout: number
  }[]
  readonly guards: readonly {
    readonly rule: string
    readonly unevidenced: boolean
    readonly requires: readonly FlowEvidenceGuard[]
  }[]
  readonly messaging: 'board-only' | 'members'
  readonly problems: readonly FlowProblem[]
}

/**
 * A seat that leaves its model to be chosen for it: it names no model and no effort, and says nothing of thinking.
 * Whether an agent can think, and how hard, depends on the model, so a seat that asks for either is opened as listed.
 */
export const leftToChoose = (seat: FlowSeat): boolean => !seat.model && !seat.effort && seat.thinking === undefined

/**
 * What a new conversation with an agent in the project would start on, as the window that asked resolved it: offered
 * to a Seat left to choose (`leftToChoose`), and left out wherever it cannot be used.
 */
export type SeatStart = { readonly model: string; readonly effort?: string }

/** By runtime. */
export type SeatStarts = Readonly<Record<string, SeatStart>>

/** Per-run choices; the flow's own document remains the file's. */
export interface FlowRunOptions {
  readonly seats?: Readonly<Record<string, readonly FlowSeat[]>>
  readonly attended?: boolean
}

/** What `flow/start-goal` takes: a frozen preview token, redeemed once. */
export interface FlowStartRequest extends FlowRunOptions {
  readonly root: string
  readonly source: string
  readonly token: string
  readonly sentence: string
  readonly vars?: Readonly<Record<string, string>>
  /** Earlier Run this start continues. This never resumes or changes the earlier Run. */
  readonly continues?: string | null
  /** The empty Goal a front-door start reuses, at the revision its preview saw; it must match the preview's own. */
  readonly goal?: { readonly id: string; readonly revision: number }
  /** The Lead's own door only: what caused this start, so automatic work keeps the person's room. */
  readonly cause?: 'person' | 'automatic'
}

/** Bounded, host-derived context a check command reads from `HARNESSDESK_FLOW_CONTEXT`. */
export interface FlowCheckContext {
  readonly version: 1
  readonly goal: string
  readonly round: number
  readonly subjects: readonly {
    readonly card: number
    readonly at: string
    readonly cwd: string
    readonly branch: string | null
    readonly portStart: number | null
    readonly portEnd: number | null
  }[]
}
