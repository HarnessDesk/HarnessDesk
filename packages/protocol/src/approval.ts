import type { ApprovalId, ItemId, SessionId, TurnId } from './ids.js'
import type { CommandAction, FileChange } from './items.js'
import type { BrowserAsk } from './browser-access.js'

/**
 * Approvals — the moments a runtime stops and asks the user.
 *
 * Every runtime has some version of this. Normalising it here is what lets one
 * approval dialog serve every backend, and what keeps approval policy out of
 * runtime-specific React code.
 */

export interface ApprovalBase {
  readonly id: ApprovalId
  readonly sessionId: SessionId
  readonly turnId?: TurnId
  /** The transcript item this approval belongs to, so the UI can anchor it. */
  readonly itemId?: ItemId
  readonly requestedAt: number
  /** Runtime-supplied rationale, e.g. "needs network access to install". */
  readonly reason?: string | null
  /** Additional authority requested by this approval, normalized as complete display facts. */
  readonly extraGrants?: readonly { readonly label: string; readonly value: string }[]
  /** The agent left out what the request would do, such as its command. It is decided where the person can look, never from a device. `command` where a permission is to run one and does not carry it, `input` where the agent wrote that it left out a part, or where a run asks for more and does not say so, or not where. */
  readonly unsaid?: true | 'command' | 'input'
}

/** What a request for more room may do with a place it names: `none` takes away what a wider one gives. */
export type PlaceUse = 'read' | 'write' | 'none'

/** Extra scope an approval may grant beyond the single action. */
export interface ApprovalGrant {
  /** Remember this decision for the rest of the session. */
  readonly forSession?: boolean
  /** Additional filesystem root the agent may write to from now on. */
  readonly grantRoot?: string | null
  /** Hosts the agent may reach from now on. */
  readonly grantHosts?: readonly string[]
}

export interface CommandApproval extends ApprovalBase {
  readonly type: 'command'
  /**
   * What is being approved. `command` — the default, and what every approval
   * was before Codex 0.153.0 — asks to run `command`. `stdin` asks to type
   * `input` into the process that `command` started and is still running;
   * a policy rule written for commands must not answer it, because "yes" to
   * a running program's prompt is a different act from starting the program.
   */
  readonly kind?: 'command' | 'stdin'
  readonly command: string
  readonly cwd: string
  /** The text to be sent to the running command, when `kind` is `stdin`. */
  readonly input?: string
  readonly actions: readonly CommandAction[]
  /** Which buttons to offer, in the order the runtime prefers. */
  readonly options: readonly ApprovalOption[]
}

export interface FileChangeApproval extends ApprovalBase {
  readonly type: 'fileChange'
  readonly changes: readonly FileChange[]
  readonly grantRoot?: string | null
  readonly options: readonly ApprovalOption[]
}

// A single destination blocked by the command sandbox. The broader network
// grant list remains available to policy and other approval surfaces.
export interface NetworkAccess {
  readonly host: string
  readonly port?: number
}

export const networkDestination = ({ host, port }: NetworkAccess): string =>
  port === undefined || port === 443 || port === 80 ? host : `${host.includes(':') ? `[${host}]` : host}:${port}`

/** A request to widen the sandbox itself, rather than to run one thing. */
export interface PermissionApproval extends ApprovalBase {
  readonly type: 'permission'
  /** Host-owned publication question, shown in the conversation dock. */
  readonly gateway?: boolean
  readonly summary: string
  readonly cwd?: string
  /** Display facts the dialog shows as label and value: a held gateway write's, or a skill's shell command (its skill and the command), which a bridge HarnessDesk ships claims. */
  readonly facts?: readonly { readonly label: string; readonly value: string; /** Set on a plugin step's fact: the argument's own name, unique within the step. */ readonly key?: string; /** The full text of a fact shortened in `value`, shown on request. */ readonly full?: string }[]
  /** Structured provenance added by the desk's Claude bridge for its board server. */
  readonly flowBoardTool?: { readonly server: 'harnessdesk'; readonly tool: string }
  /**
   * Set only on a question the host asks itself about the browser: which site and
   * what for. A `handoff` is drawn as a bar in the browser pane, never as this card.
   */
  readonly browser?: BrowserAsk
  /**
   * Set when the request is to change files: each file it names, with the change where the agent sent one and an
   * empty `diff` where it did not. For display only, never a grant; the desk's own card names the files in `facts`.
   */
  readonly changes?: readonly FileChange[]
  readonly filesystem?: readonly string[]
  /** What may be done with each place in `filesystem`. One that is not here has no word of it (`placeUseSaid`). */
  readonly access?: readonly { readonly path: string; readonly may: PlaceUse }[]
  /** A trusted request to let the current command reach one site. */
  readonly networkAccess?: NetworkAccess
  readonly network?: readonly string[]
  /**
   * What the request is for when it is one thing rather than a wider
   * sandbox: `command` when the agent asks to run a shell line (its summary
   * says which, and `command` is the line). The dialog then asks "Run this
   * command?" — "Grant additional access?" is for a request that widens
   * what the agent may do. `plan` when the agent asks to leave planning
   * with the plan it wrote (ACP's `switch_mode` tool call): the dialog asks
   * "Approve this plan?". `tool` is a one-time tool confirmation with the call in `facts`.
   * `action` when a plugin's declared step waits
   * for the person (`step` says what it is): the dialog asks "Approve this
   * step?".
   */
  readonly asks?: 'command' | 'plan' | 'action' | 'tool'
  /** Set with `asks: 'action'`: what the step is, from the host's reading of the plugin's manifest. */
  readonly step?: ApprovalStep
  /**
   * The shell line itself when `asks` is `command`, as the agent sent it,
   * line breaks and all, which a one-line summary cannot carry. Approval
   * cards use it for display. Policy and the Lead read the summary.
   */
  readonly command?: string
  /** The agent sent the line, and it is longer than a card shows: `command` is absent for that, and nothing was left out. */
  readonly commandTooLong?: true
  readonly options: readonly ApprovalOption[]
}

/** What a request may do with a place it names, in the words every card uses; empty where the agent did not say. */
export const placeUseSaid = (approval: Pick<PermissionApproval, 'access'>, path: string): string =>
  (['read', 'write', 'none'] as const).filter(use => approval.access?.some(one => one.path === path && one.may === use))
    .map(use => use === 'none' ? 'no access' : use).join(' and ')

/**
 * Whether a change says nothing of what it does: an edit with no line that comes or goes, and no new name. A new empty
 * file, a deletion and a plain move are whole without a line. One that says it changes something else, as a file that is
 * no text or one whose mode changes does, has said it.
 */
export const changeUnsaid = ({ kind, diff }: FileChange): boolean => {
  const at = diff.search(/^@@ /m)
  return kind.type === 'update' && (at < 0 ? !kind.movePath && diff.trim() === '' : !/^[+-]/m.test(diff.slice(at)))
}

/** A plugin's step waiting for the person: whose it is, whether it can be undone, and when the wait ends. */
export interface ApprovalStep {
  /** The plugin's display name. */
  readonly plugin: string
  /** Null for a step the plugin did not declare, which says nothing either way. */
  readonly undoable: boolean | null
  /** When an unanswered question is read as no, in epoch milliseconds. Omitted when it waits for the person. */
  readonly deadlineAt?: number
  /**
   * The sentence in pieces — the plugin's words, and each value filled in from the call — so a card can show the
   * values as values. Absent on a step the plugin did not declare; `summary` is the same sentence as one line.
   */
  readonly parts?: readonly import('./plugin-actions.js').ActionSentencePart[]
}

/** Board tools whose permission titles may be named by ACP clients. */
export const FLOW_BOARD_TOOL_NAMES = [
  'list_intents', 'add_intent', 'claim_work', 'claim_next', 'await_work', 'await_member',
  'check_conflicts', 'complete_claim', 'commit_work', 'run_check', 'release_claim', 'get_context',
  'get_team_status', 'review_candidates', 'record_review', 'raise_finding', 'repair_finding',
  'decide_finding', 'list_findings',
] as const

export interface QuestionOption {
  readonly id: string
  readonly label: string
  readonly description?: string
}

/** A tool asking the user a structured question mid-turn. */
export interface UserInputApproval extends ApprovalBase {
  readonly type: 'userInput'
  readonly tool: string
  /** The agent takes an explicit no-answer response for this form. */
  readonly canDecline?: true
  readonly questions: readonly {
    readonly id: string
    readonly question: string
    readonly header?: string
    readonly multiSelect: boolean
    /** The agent's choices. Empty only for a question answered by typing (`text`). */
    readonly options: readonly QuestionOption[]
    /**
     * The agent accepts a typed answer: instead of a choice for a single
     * answer, beside the choices for several, or alone when there are no
     * choices. Absent means choices only, which is what every client before
     * this field knew how to answer.
     */
    readonly text?: true
    /** The form accepts this question left blank. */
    readonly optional?: true
  }[]
}

/** The longest typed answer the host passes to an agent, in UTF-16 code units. */
export const TYPED_ANSWER_MAX = 10_000

/**
 * The person's reason for a refusal, as the agent receives it. No runtime takes words with a deny, so the reason
 * follows as the person's next message, from the desk's card and the phone's alike (#2702).
 */
export const declinedWithReason = (reason: string): string => `I declined that: ${reason.trim()}`

/**
 * The most typed answers one decision carries, and so the most questions
 * taking one that a single card may ask. An adapter bounds what it asks to
 * this, so a card shown as answerable is never refused when it is sent.
 */
export const TYPED_ANSWERS_MAX = 64

/** An MCP server requesting structured input via the elicitation protocol. */
export interface ElicitationApproval extends ApprovalBase {
  readonly type: 'elicitation'
  readonly server: string
  readonly message: string
  /** JSON Schema describing the requested object. Rendered by a schema form. */
  readonly schema: unknown
}

export type Approval =
  | CommandApproval
  | FileChangeApproval
  | PermissionApproval
  | UserInputApproval
  | ElicitationApproval

/** It asks for an answer: there is nothing in it to approve. */
export const asksQuestion = (approval: Approval): approval is UserInputApproval | ElicitationApproval => approval.type === 'userInput' || approval.type === 'elicitation'

export type ApprovalType = Approval['type']

/**
 * One button. `id` is opaque to the UI and meaningful only to the adapter that
 * produced it, which is how runtime-specific choices (execpolicy amendments,
 * network rules) survive normalisation without leaking their shape.
 */
export interface ApprovalOption {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly intent: 'approve' | 'approveAlways' | 'alternative' | 'deny' | 'cancel'
  /**
   * For an `approveAlways` choice an adapter can scope: one tool for this session, a whole server for this session,
   * or beyond the session. Typed by the adapter from the agent's own option ids, so a card reads data and never
   * parses an agent's English.
   */
  readonly once?: boolean
  readonly grant?: 'session-tool' | 'session-server' | 'permanent'
  /**
   * For an `approve` that goes on holding past the one step it is asked for: until the turn ends, as long as the
   * conversation is there, or for the project. Whoever asks says so, also the desk of its own questions. A card gives
   * such an answer no number and no fill, and never calls it once.
   */
  readonly lasts?: 'turn' | 'conversation' | 'project'
  /**
   * For a `deny` whose own words promise the person a say ("No, and tell me what to do differently"): a card asks for
   * those words before it answers. The agent takes none with the choice, so they follow as the person's next message.
   */
  readonly wantsReason?: true
}

export type ApprovalDecision =
  | { readonly type: 'option'; readonly optionId: string }
  | {
      readonly type: 'answers'
      /** Chosen option ids, by question id. */
      readonly answers: Readonly<Record<string, readonly string[]>>
      /** Typed answers, by question id, only for questions that accept one (`text`). Never an empty string. */
      readonly text?: Readonly<Record<string, string>>
    }
  | { readonly type: 'content'; readonly value: unknown }
  | { readonly type: 'cancel' }

export const APPROVAL_EXPIRED = 'Expired — the agent stopped waiting for an answer.'
/** What a step says that the agent dropped, unanswered, because the person declined the request that stood beside it. */
export const NOT_RUN_BESIDE_DECLINE = 'Not run, because you declined the request beside it.'

/** Why an approval left the queue, for auditing and for UI messaging. */
export type ApprovalResolution =
  | { readonly outcome: 'decided'; readonly decision: ApprovalDecision }
  /** The agent finished the operation or turn without waiting for a decision. */
  | { readonly outcome: 'expired'
      /** The agent dropped it as the person declined the request beside it: its step says so, and nothing ran out. */
      readonly besideDecline?: true }
  | { readonly outcome: 'timedOut' }
  | { readonly outcome: 'abandoned'; readonly reason: string }
