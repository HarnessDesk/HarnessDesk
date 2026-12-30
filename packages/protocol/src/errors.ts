import type { SeatCandidate } from './agent.js'
import type { CarryOnIncidentView } from './carry-on.js'
import type { CheckUnseen } from './evidence.js'

/**
 * Failures a client can do something about, named on the wire.
 *
 * Most of what goes wrong is one sentence and one shrug — the message is the
 * whole story and `methodFailed` is an honest code for it. A few failures are
 * different: they have a *way out*, and the interface can only offer it if it
 * can tell this failure from every other one without reading English. Those
 * carry a code.
 */

/** The wire code a failure asked for, read structurally. */
export const wireCodeOf = (error: unknown): string | null => {
  const code = error instanceof Error ? (error as { wireCode?: unknown })['wireCode'] : null
  return typeof code === 'string' && code.trim() ? code : null
}

/** A switch's durable outcome, so a surface can offer recovery without parsing a sentence. */
export class SwitchAgentError extends Error {
  constructor(
    readonly wireCode: 'switchUnconfirmed' | 'switchFailed' | 'handoffUnconfirmed',
    message: string,
    readonly wireData: {
      readonly attemptId?: string
      readonly targetRuntime?: import('./ids.js').RuntimeId
      /** A created, unlinked chat. Open it for inspection; never delete it automatically. */
      readonly sessionId?: import('./ids.js').SessionId
    } = {},
  ) { super(message); this.name = 'SwitchAgentError' }
}

/**
 * The conversation is open somewhere else, and that somewhere else is the only
 * thing that can continue it.
 *
 * Agents that keep their conversations in files on the machine tend to allow
 * one live writer each, so the second asker is refused — by design, because
 * two processes appending to one transcript would destroy it. The refusal is
 * not a fault and retrying will not help. What helps is naming the holder and
 * offering a copy, which is why this is a type and not a sentence.
 */
export class SessionBusyError extends Error {
  readonly wireCode = 'sessionBusy'
  constructor(
    message: string,
    /** What is holding it, in words a person recognises, when it can be found. */
    readonly holder: string | null = null,
  ) {
    super(message)
    this.name = 'SessionBusyError'
  }
}

export const isSessionBusy = (error: unknown): boolean => wireCodeOf(error) === 'sessionBusy'

/**
 * The agent keeps the conversation in its archive and will not reopen it from
 * there. A type because it has a way out: take it out of the archive, and the
 * same request is answered.
 */
export class SessionArchivedError extends Error {
  readonly wireCode = 'sessionArchived'
  constructor(message: string) {
    super(message)
    this.name = 'SessionArchivedError'
  }
}

/** What is holding a busy conversation, when the thrower could find out. */
export const holderOf = (error: unknown): string | null => {
  const holder = error instanceof Error ? (error as { holder?: unknown })['holder'] : null
  return typeof holder === 'string' && holder.trim() ? holder : null
}

/**
 * The agent was asked to reopen a conversation and answered that it cannot —
 * it keeps no store to reopen from, the conversation's folder is gone, or it
 * looked and no longer has the id. Not a fault of the moment: asking again
 * gets the same answer. Distinct from a reopen that merely failed — a
 * timeout, a pipe that closed, an agent that is down — which may pass. A
 * type rather than a sentence so a caller keeping a list of reachable
 * conversations can drop one the agent has disowned and keep one it only
 * could not reach.
 */
export class SessionGoneError extends Error {
  /* Declared as `string` rather than as the literal so a *kind* of gone can
     name itself — see `SessionFolderGoneError`. `wireCodeOf` reads it either
     way, and the narrowing bought nothing: nobody assigns this. */
  readonly wireCode: string = 'sessionGone'
  constructor(message: string) {
    super(message)
    this.name = 'SessionGoneError'
  }
}

/**
 * The conversation's own folder is gone, so the agent will not reopen it.
 *
 * A *kind* of gone, and given its own code because it is the one gone with a
 * way out. Every other reason a conversation will not come back leaves nothing
 * to offer — the agent keeps no store, or no longer has the id, and there is
 * no folder to blame and nothing to do. This one has both: the transcript is
 * still readable from the host's own store, and the work can go on somewhere
 * that exists. An interface can only offer that if it can tell this refusal
 * from every other gone without reading English, which is what the code is for.
 *
 * It stays a `SessionGoneError`, so every caller that only asks "will asking
 * again help" — `isSessionGone`, and the room that lets a member go — keeps
 * the answer it had.
 */
export class SessionFolderGoneError extends SessionGoneError {
  override readonly wireCode = 'sessionFolderGone'
  constructor(
    message: string,
    /** The folder that is no longer there, as the agent recorded it. */
    readonly folder: string | null = null,
  ) {
    super(message)
    this.name = 'SessionFolderGoneError'
  }
}

/** The agent refused this id, but the saved transcript can start a fresh conversation. */
export class SessionContinuationAvailableError extends Error {
  readonly wireCode = 'sessionContinuationAvailable'
}

export const isSessionGone = (error: unknown): boolean => {
  const code = wireCodeOf(error)
  return code === 'sessionGone' || code === 'sessionFolderGone'
}

/** Whether a refusal is the one with a folder to blame and a way forward. */
export const isFolderGone = (error: unknown): boolean =>
  wireCodeOf(error) === 'sessionFolderGone'

/** The folder a gone conversation named, when the thrower had it in hand. */
export const folderGoneOf = (error: unknown): string | null => {
  const folder = error instanceof Error ? (error as { folder?: unknown })['folder'] : null
  return typeof folder === 'string' && folder.trim() ? folder : null
}

/**
 * Whether an agent answered a reopen by saying the id names nothing.
 *
 * JSON-RPC's `-32602` is "invalid params", and for `session/load` the only
 * param is the id — the ACP bridges answer an unknown conversation with it
 * (`RequestError.invalidParams`). Read structurally off the code the transport
 * kept: `code` on an ACP error, `rpcCode` on a Codex one. Deliberately not
 * "any error code": `-32603` and the `-32000` range are what an agent says
 * when *it* could not, right now — Codex's "server overloaded; retry later"
 * is `-32001` — and those may pass. The one of that range that does not is
 * ACP's own word for an id it does not know ({@link recordGoneAtAgent}).
 */
export const reopenRefusedByAgent = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  const { code, rpcCode } = error as { code?: unknown; rpcCode?: unknown }
  return code === -32602 || rpcCode === -32602 || recordGoneAtAgent(error)
}

/** ACP's `-32002`, "Resource not found": the agent looked, and its record of this conversation is no longer there. */
export const recordGoneAtAgent = (error: unknown): boolean =>
  error instanceof Error && (error as { code?: unknown }).code === -32002

/** What a failure carries for the interface beyond its sentence, read structurally; null when nothing. */
export const wireDataOf = (error: unknown): unknown => {
  const data = error instanceof Error ? (error as { wireData?: unknown })['wireData'] : undefined
  return data ?? null
}

/**
 * No seat could be opened for an Agent, and here is every candidate and why.
 *
 * The sentence is the host's, for its log; a surface draws from `wireData`.
 * The candidates are what the refusal sheet is drawn from: a list with a fix
 * on every line is only possible when the list arrives as a list, and reading
 * it back out of the English would break the first time a sentence was
 * improved.
 */
export class SeatRefusedError extends Error {
  readonly wireCode = 'seatRefused'
  constructor(
    message: string,
    readonly wireData: { readonly candidates: readonly SeatCandidate[] },
  ) {
    super(message)
    this.name = 'SeatRefusedError'
  }
}

/**
 * Whether a failure is a seat refused, read from `wireCode` — the field only
 * the error the host itself throws carries. The host turns it into `code` for
 * the wire (`wireCodeOf`, `wireError`), and a renderer's caught rejection
 * (`rejectionFor` in the UI's transport) carries that `code`, never a
 * `wireCode` of its own — so this reads true on the host side only; a surface
 * tells a seat refusal apart from any other failure by reading
 * `error.code === 'seatRefused'` itself, the way it already reads every other
 * wire code.
 */
export const isSeatRefused = (error: unknown): boolean => wireCodeOf(error) === 'seatRefused'

/**
 * A seat was opened and then closed because handing its Agent's brief over
 * failed — the one failure that can happen only after a candidate is already
 * chosen, so it is neither a candidate a refusal sheet lists nor one a dry run
 * could ever have foreseen.
 *
 * The sentence names the Agent and, in its own words, why the hand-over
 * failed — never the seat's spec (`SeatCandidate.seat` is "never shown" for
 * the same reason): a person reads what ran in the words a surface already
 * shows it in, not its wire form. Given its own code, the way `SeatRefusedError`
 * carries one, so a caller can tell this apart from every other reason a
 * seating call can fail.
 */
export class BriefNotHandedOverError extends Error {
  readonly wireCode = 'briefNotHandedOver'
  constructor(message: string) {
    super(message)
    this.name = 'BriefNotHandedOverError'
  }
}

export const isBriefNotHandedOver = (error: unknown): boolean => wireCodeOf(error) === 'briefNotHandedOver'

/**
 * A project's check has not been approved, as its file is now, by a person on
 * this machine — so nothing ran. `wireData` carries the command verbatim, and
 * the file's generation, for the surface to show and ask about. The person's
 * answer is the same call with `seen` and `digest` set to exactly what they
 * were shown, which runs only while the file is still that.
 */
export class CheckUnseenError extends Error {
  readonly wireCode = 'checkUnseen'
  constructor(
    message: string,
    readonly wireData: CheckUnseen,
  ) {
    super(message)
    this.name = 'CheckUnseenError'
  }
}

/** Host-side, like `isSeatRefused`: a renderer reads `error.code === 'checkUnseen'`. */
export const isCheckUnseen = (error: unknown): boolean => wireCodeOf(error) === 'checkUnseen'

/**
 * A carry-on decision arrived for an incident that is no longer asking, or
 * named a target that is no longer a candidate — another surface answered, the
 * person used the conversation, or the account it named ran out too. Nothing
 * was done. `wireData` carries the incident as it is now (null when it is
 * over), so the card can redraw from it rather than guess.
 */
export class CarryOnStaleError extends Error {
  readonly wireCode = 'carryOnStale'
  constructor(
    message: string,
    readonly wireData: { readonly incident: CarryOnIncidentView | null },
  ) {
    super(message)
    this.name = 'CarryOnStaleError'
  }
}

/** Host-side, like `isSeatRefused`: a renderer reads `error.code === 'carryOnStale'`. */
export const isCarryOnStale = (error: unknown): boolean => wireCodeOf(error) === 'carryOnStale'

/** The wire code for an agent that has no models to offer the account it runs as. */
export const NO_MODELS_AVAILABLE = 'noModelsAvailable'

/**
 * What a person is told when an agent has no models to offer, naming the agent
 * only by its presentation name. A plan, a sign-in or a provider setting decides
 * what models an account may use, and all of them belong to the agent, so the
 * sentence says where to look rather than what went wrong inside it.
 */
export const noModelsAvailableMessage = (agent: string): string =>
  `${agent.trim() || 'This agent'} has no models available. Check its sign-in or plan, then try again.`

/**
 * The agent would not open a conversation because its model catalogue is empty
 * or not ready (ACP agents answer `session/new` with an internal error, "No
 * models are available"). An account state, not a crash: nothing HarnessDesk
 * does makes the next try succeed until the agent's account has a model, so a
 * surface refuses a start up front with this sentence and offers the agent's
 * page rather than a retry. `RuntimeInfo.modelsUnavailable` is the same fact
 * read before a start.
 */
export class NoModelsAvailableError extends Error {
  readonly wireCode = NO_MODELS_AVAILABLE
  constructor(agent: string) {
    super(noModelsAvailableMessage(agent))
    this.name = 'NoModelsAvailableError'
  }
}

export const isNoModelsAvailable = (error: unknown): boolean => wireCodeOf(error) === NO_MODELS_AVAILABLE

/**
 * Marks an agent's own answer to the request that opens a conversation, where that answer is a refusal: a JSON-RPC
 * error (a number for its code), or no models to open one on. Only the adapter knows which request an error came from.
 * A refusal of something asked later (an effort, a mode) comes back in the same shape with the conversation already
 * made, and is never marked, nor is a timeout, a lost link or a process that ended.
 */
export const refusedToOpen = <E>(error: E): E => {
  const said = error as { readonly code?: unknown; readonly rpcCode?: unknown; readonly exitCode?: unknown } | null
  if (typeof said === 'object' && said !== null && said.exitCode === undefined && (typeof said.rpcCode === 'number' || typeof said.code === 'number' || isNoModelsAvailable(said))) {
    Object.assign(said, { openedNone: true })
  }
  return error
}

/** Whether a failed start is known to have made no conversation. Without the mark, one may be there. */
export const openedNone = (error: unknown): boolean => (error as { readonly openedNone?: unknown } | null)?.openedNone === true

/**
 * Marks an agent's own refusal to work for want of a sign-in, by the adapter that read it, on the very error that is
 * thrown. The account's status keeps an earlier refusal, so it cannot say why this attempt failed; the mark does. The
 * error keeps its words and its code.
 */
export const asSignInRefusal = <E extends Error>(error: E): E => Object.assign(error, { signInRefused: true as const })
export const isSignInRefusal = (error: unknown): boolean =>
  error instanceof Error && (error as { readonly signInRefused?: unknown }).signInRefused === true
