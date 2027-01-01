import { leadRoundId, leadRepairInput, leadRepairDetail, LEAD_REPAIR_INSTRUCTIONS, type LeadAcceptanceResult } from '@harnessdesk/lead'
export { leadRoundId } from '@harnessdesk/lead'
/** Durable host decision to wait for checks before revisiting this review. */
export const leadCheckWaitKey = (round: number): string => `lead-check-wait:${round}`
import { isDeepStrictEqual } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, realpath, rename, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { TAIL_LIMIT } from './evidence/records.js'
import { HostJobExpired, frozenStepInput, flowInputDigest, flowOperation, jobOutput, stepHandoff, type FlowHostSteps } from './flow-host-steps.js'
import { isRuntimeDown, reopenAgainAfter, REOPEN_WAITS_MS } from './reopen-again.js'
import { shownOutcome } from '@harnessdesk/client/views'
import { observedReviewTarget, reviewTargetDiagnostic } from './review-target-diagnostic.js'

import { automaticRoundNumber, automaticRoundsClosed, validFlowJob, DEFAULT_FLOW_BUDGET, MERGE_INTO, MERGE_INTO_WORDS, mergeWordsInPlace, mergeWordsLanded, canRouteFlowStep, completesRound, isPersonReviewStep, WRITER_FEEDBACK_LIMIT, writeReviewCheckOf, splitCardTitle, REVIEW_AGAIN_NOTE, REVISE_NOTE, CHECK_OUTPUT_LEAD, CHECK_OUTPUT_END_LEAD, WAITS_FOR_YOU } from '@harnessdesk/protocol'
import type {
  CeilingLevel,
  CompiledFlow,
  EvidenceRecord,
  EvidenceView,
  FindingId,
  FindingOverride,
  FindingRunState,
  FindingSeries,
  FlowBinding,
  FlowBase,
  FlowBasePin,
  FlowCheck,
  FlowCheckContext,
  FlowHostRole,
  FlowStepEvent,
  FlowStepIdentity,
  FlowStepRecorder,
  FlowStepOutput,
  PluginJob,
  FlowAsk,
  FlowBranchWork,
  FlowExecution,
  FlowExecutionEnd,
  FlowStoppedVia,
  FlowDocument,
  FlowLanded,
  FlowOperation,
  FlowPolicy,
  FlowPolicyRule,
  FlowRoundState,
  FlowStartedOn,
  FlowStartTarget,
  FlowSeat,
  FlowThen,
  GoalCreateInput,
  GoalOrigin,
  GoalSeatRequest,
  HostResult,
  Intent,
  ReviewTargetBinding,
  Lane,
  RepairLead,
  ReviewCandidate,
  SeatRecord,
  TriggerDefinition,
  TriggerFact,
  UserContent,
  WorkspaceFolderBinding,
  SeatStarts,
} from '@harnessdesk/protocol'

import { blockedByCaller } from './card-claims.js'
import { ConfinedTree } from './confined-tree.js'
import { sameCanonicalPath } from './path-identity.js'
import { committedSince, pathsAddedSince } from './evidence/revision.js'
import { cardVars, guardHolds } from './flow.js'
import { SeatBusyRefusal } from './goals/plane.js'
import {
  AMBIGUOUS_REVIEWS, evidenceValues, namesEvidence, readyGuard, renderCardTemplate, renderEvidence, reviewGap, type FindingsGate, type FlowEvidenceContext, type FlowSubject,
  PERSON_REVIEWER_ID, unchangedRefusal, WAITING_LEDGER,
} from './flow-evidence.js'
import { decideLoop, FINDINGS_PAUSE, QUESTION_STOP, roundLimit } from './findings/rounds.js'
import { ensureDirectory, syncDirectory } from './directory-sync.js'
import { strayedAdvice, type Named, type Strayed } from './card-commit.js'
import { handedCheckout, writes } from './flow-handed.js'
import { INDEPENDENT_PROVIDER, independentProviderReason, saidOfSeat, type FlowIndependenceRuntimes } from './flow-provider.js'
import { mayCommit, resolveCheckGuard, reviewsIn } from './flow-policy.js'
import type { FindingJournal, FindingJournalEntry } from './findings/journal.js'
import type { PublicationEntry, PublicationJournal, StoredPublication } from './findings/publication.js'
import type { TriggerClosure } from './intake/consent.js'
import { effectiveBudget } from './intake/definition.js'
import { POLL_INTERVAL_MS } from './intake/poll.js'
import { personAdditionWords, readSplit, type Team } from './team.js'
import { canonicalDestination } from './git-worktree.js'

/**
 * A flow run as execution state on one Goal.
 *
 * A run is not a room with members: it is the Goal's rounds, the cards each
 * round opened, and the Seats the Goal opened for those cards — each one
 * journaled here before the external work it stands for starts. Membership
 * is the Goal's Seats and nothing else.
 *
 * Every step that reaches outside the desk — a card on the board, a Seat and
 * its conversation, an order sent to it — is written as `prepared`, then
 * `started`, then `finished`. A restart that finds a step `started` and cannot
 * tell from the board whether it happened marks it `uncertain` and stops the
 * run for a person, rather than doing it a second time.
 */

export type StoredFlowExecution = FlowExecution & {
  /** What a Seat of this run that names no model starts on, as the person was shown at Start. */
  readonly starts?: SeatStarts
  readonly stepProject?: string
  readonly independentRuntimes?: FlowIndependenceRuntimes
  /** A settled ending still eligible for a phone alert. Cleared durably before sending. */
  phoneDonePending?: true
  /** Durable one-shot ownership fence; stored as version 3, never projected to clients. */
  mentionStopOnce?: string
  compiled: CompiledFlow
  source: string
  sourcePath: string | null
  vars: Readonly<Record<string, string>>
  startedAt: number
  updatedAt: number
  /** `start: 'front-door'` marks a start whose Seats must hold their ceilings; its run must then carry `requireHeld`. */
  authorization: { sourceDigest: string; commandDigest: string; approvedAt: number; start?: 'front-door' }
  /** The empty Goal a front-door start reserved, journaled with its start before the reservation is written. */
  reserving?: { readonly goal: string; readonly revision: number }
  lead?: FlowLeadBinding
  operationTimes: Readonly<Record<string, { preparedAt: number; startedAt: number | null; finishedAt: number | null }>>
  /** Each check round's plan, by round number, written when the round's cards were: see `CheckPlan`. */
  checkPlans?: Readonly<Record<string, CheckPlan>>
  /** Mapped check results whose card completion is still pending, saved with the finished operation. */
  checkCompletions?: Readonly<Record<string, { readonly outcome: string; readonly tail: string; readonly handoff?: string; readonly cut?: true }>>
  /** Each agent round's seating against the work it is handed, by round number, written before any of its Seats opens: see `SeatPlan`. */
  seatPlans?: Readonly<Record<string, SeatPlan>>
  /** Each finding command a Seat of this run made, by operation key, journaled before its record is appended. */
  findingOps?: Readonly<Record<string, FindingJournalEntry>>
  /** A later review round's package, by round number: pinned before its Seats open, handed to each in its order. */
  reviewPackets?: Readonly<Record<string, ReviewPacketPin>>
  /** Each closed round's release decision and every comment it posts, journaled before the first is sent. */
  publication?: StoredPublication
  /** Repository of the journaled pre-adoption fetch, retained for aborted-start cleanup. */
  baseRoot?: string
  /**
   * A carry-on replacement under way (§9.2), by the seating operation it moves: journaled before the port moves the
   * card's claim, so a restart in between finishes it from the claim instead of leaving the run on a closed Seat.
   */
  replacing?: Readonly<Record<string, { readonly from: string; readonly card: number | null; readonly lane?: string | null }>>
  /** Each replacement Seat, to the Seat it replaced: work its predecessor was handed counts as handed to it. */
  replaced?: Readonly<Record<string, string>>
  /** Each person review round a person sent back for another review, by round number: see `ReviewAgain`. */
  reviewAgain?: Readonly<Record<string, ReviewAgain>>
  /** Confirmed in-turn additions per role, kept only for later rounds of this run. */
  personAdditions?: Readonly<Record<string, readonly PersonAddition[]>>
  /** Each card refused or stopped because its Seat was on another branch, with the commits its own branch lacked then: it is not finished without them. */
  lacked?: Readonly<Record<string, readonly string[]>>
  /** Those of them that another branch had then: the card is let off one only when it was on a branch and nothing has it any more. */
  lackedNamed?: Readonly<Record<string, readonly Named[]>>
}

interface PersonAddition { readonly round: number; readonly text: string }
export const PERSON_ADDITION_LIMIT = 500
export const ROLE_ADDITIONS_LIMIT = 1_000

const additionsFor = (run: StoredFlowExecution, role: string): readonly PersonAddition[] =>
  run.personAdditions && Object.hasOwn(run.personAdditions, role) ? run.personAdditions[role]! : []

/**
 * A person's request to revisit a reviewed change, journaled before the
 * approval card is set aside. A moved branch goes through its check and review.
 * Feedback goes to the writer first, with the approved commit pinned. The board must
 * carry the matching disposition before this can redirect the Run.
 */
export interface ReviewAgain {
  readonly card: number
  readonly then: FlowThen
  readonly dependsOn: readonly number[]
  readonly evidence: readonly string[]
  /** The steps still to follow the first one of the requested pass: checks, the reviewer, and any between it and the person. */
  readonly follow?: readonly string[]
  readonly revision?: {
    readonly feedback: string
    readonly reviewer: string
    readonly from: SeatPlan['handed'][number]
  }
}

/**
 * The rule id a review-again round fires under. Policy rule ids are trimmed
 * when a file is read, so none can begin with a space: this one can never
 * name, or be named by, a rule in a Flow file.
 */
export const REVIEW_AGAIN_RULE = ' review-again'
const reviewAgainNote = (again: ReviewAgain): string => again.revision ? REVISE_NOTE : REVIEW_AGAIN_NOTE

const cardFinishedAnswer = (card: number): string => `Card #${card} is already finished, so there is nothing to hand this answer to.`
const missingAnswerSeat = (card: number, closed: boolean): string =>
  `The Seat for card #${card} is ${closed ? 'closed' : 'no longer recorded'}, so it cannot be handed your answer. Start a new run to pick up the work.`
const busyAnswerSeat = (card: number): string => `The Seat for card #${card} is inside a turn now. Answer again once it ends.`

/** What a later review round was handed, and the subject revisions it was pinned to. */
export interface ReviewPacketPin {
  readonly text: string
  readonly pinned: readonly { readonly cwd: string; readonly at: string }[]
  /** The same delta as `text`, as ids and revisions only — what a board card leads with, never the rendered prose. */
  readonly leads: readonly RepairLead[]
}

/**
 * Where and at which revision each card of a check round runs, decided once
 * when the round opens and journaled beside its cards. A first run and every
 * retry keep these checkouts: a card never re-derives its checkout
 * from whichever writers happen to be clean later, and a checkout whose head
 * has moved since is refused unless a fresh retry preview authorizes its current revision.
 */
/** The facts the person saw when authorizing one repeat of a check card. */
export interface CheckRetry {
  readonly command: { readonly role: string; readonly run: string; readonly cwd: string; readonly timeout: number }
  readonly at: string | null
  readonly stamp: string
}

export interface CheckPlan {
  /** `HARNESSDESK_FLOW_CONTEXT`, as every card of the round receives it. */
  readonly context: string
  /** One per card, in the round's card order. `at` is null only for a checkout with no commit. */
  readonly targets: readonly { readonly cwd: string; readonly at: string | null }[]
  /** Why no card of this round may run at all (its `cwd` is outside the project), or null. */
  readonly refused: string | null
}

/**
 * Where an agent round's cards open, against the predecessor work they are
 * handed (#1053), decided once before any of its Seats opens and journaled
 * beside its cards, so a retry seats and briefs exactly as the first attempt
 * did. A card whose work is one commit written in some other checkout opens
 * in a lane of its own cut from that commit (`base`); a card handed several
 * commits keeps the checkout its role gives it and is told, in its order,
 * where each one is (`handed`). A round that shares its one predecessor's
 * own tree needs neither.
 */
export interface SeatPlan {
  /** The one predecessor commit each card's own lane is cut from, or null. */
  readonly base: string | null
  /** The predecessor work named in each card's order: empty when the round shares its predecessor's tree. */
  readonly handed: readonly { readonly card: number; readonly at: string; readonly branch: string | null; readonly cwd: string }[]
}

/** Why a round was not seated: the predecessor work its cards are handed cannot be given to them in any checkout. */
export const UNREACHABLE = (cards: readonly number[], predecessor: number, why: string): string =>
  `${cards.length === 1 ? `Card #${cards[0]} was` : `Cards ${cards.map((one) => `#${one}`).join(', ')} were`} not opened: ` +
  `the work ${cards.length === 1 ? 'it is' : 'they are'} handed, card #${predecessor}'s, cannot be reached, because ${why}. ` +
  `No Seat was opened on stale code; start a new run once card #${predecessor}'s work is committed in a checkout that exists.`

/** Why a Seat was given no work: it did not open at the predecessor commit its lane was cut from. */
export const NOT_AT_BASE = (card: number, base: string): string =>
  `The Seat for card #${card} did not open at ${base.slice(0, 12)}, the commit this card starts from, so it was given no work. Start a new run.`

/** The stop a round reopened by the Lead's second look answers, or null for any other round. */
const secondLookKeyOf = (round: FlowRoundState): string | null => /^cause:lead:(second-look-[a-f0-9]{64})$/.exec(round.cause)?.[1] ?? null

/** Whether the Lead's repair of its pull request opened this round. Its own owner holds it, and releases it. */
const repairs = (round: FlowRoundState): boolean => round.cause.startsWith('cause:lead:') && secondLookKeyOf(round) === null

const WHILE_OPENING = 'while the Lead was opening this step'

/** Why a Lead's run could not go on after a restart. The Lead's own refusals are codes, so those are put in words. */
const LEAD_REFUSED = (when: string, reason: string): string =>
  `HarnessDesk stopped ${when}, and the Run could not go on afterwards: ${/^lead-[a-z-]+$/.test(reason)
    ? 'the Lead’s plan, budget or project no longer allows it.' : /[.!?]$/.test(reason) ? reason : `${reason}.`} Choose Run again to go on.`

/** Host-only provenance, persisted before work; no wire parameter can supply it. */
export interface FlowLeadBinding {
  readonly logicalGoalId: string
  readonly contractDigest: string
  readonly startId: string
  readonly stepId: string
  /** Previous approved step's frozen reviewed commit; supplied only by host admission. */
  readonly base?: string
}
export interface FlowLeadGuard {
  acceptance?(run: StoredFlowExecution): Promise<LeadAcceptanceResult | null>
  canRerunChecks?(run: StoredFlowExecution): Promise<boolean>
  /** Host second-look authority and atomic admission, including terminal spend reopening. */
  prepareSecondLook?(run: StoredFlowExecution, key: string, round: number): Promise<void>
  /** Whether that round's worker may still work, asked right before the run is changed: a no leaves the run as it stopped. */
  mayReopen?(run: StoredFlowExecution): Promise<boolean>
  prepareRepair?(run: StoredFlowExecution, key: string, round: number): Promise<void>
  validateStart?(binding: FlowLeadBinding): Promise<void>
  bind(run: StoredFlowExecution): Promise<void>
  round(run: StoredFlowExecution, roundId: string): Promise<void>
  gate(run: StoredFlowExecution): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>
}
/** A compiled, authorized start. Lead provenance is supplied by token redemption. */
export interface FlowStartRequest {
  /** A new Team is ready to open as soon as its Run and Goal are durably linked. */
  readonly returnAfterCreate?: boolean
  readonly expectedFolder?: WorkspaceFolderBinding
  readonly lead?: FlowLeadBinding
  readonly root: string
  readonly cwd?: string
  readonly sentence: string
  readonly source: string
  readonly sourcePath: string | null
  readonly attended?: boolean
  readonly overrides?: Readonly<Record<string, readonly FlowSeat[]>>
  /** From the preview token only: the questions about independence the person said yes to (`FlowProblem.confirm.id`). */
  readonly independent?: readonly string[]
  readonly independentRuntimes?: FlowIndependenceRuntimes
  readonly compiled: CompiledFlow
  readonly vars?: Readonly<Record<string, string>>
  readonly continues?: string | null
  readonly authorization: StoredFlowExecution['authorization']
  /** From the preview token only: what a Seat that names no model starts on. */
  readonly starts?: SeatStarts
  /** From a strict preview token only: every Seat this run opens must hold its ceiling. */
  readonly requireHeld?: true
  /** From a strict preview token only: the empty Goal this run lands on, at the revision the preview saw. */
  readonly goal?: { readonly id: string; readonly revision: number }
  /** From a strict preview token only: what the run works on, as the host resolved it. A head pins every Seat to it. */
  readonly target?: FlowStartTarget
  /** Host-stamped for a start that came through the client door; never a request field. */
  readonly startedBy?: NonNullable<FlowExecution['startedBy']>
  /** Host-only, and never kept with the run: throws once whoever asked may no longer start it. Asked right before its Goal is made. */
  readonly stillAllowed?: () => void
}

/**
 * What `startTriggered` is handed (phase 8): the firing's key and the run id
 * it reserved, the trigger's Goal (already made under its own reserved id),
 * the closure digest its arm consented to, the frozen definition and fact,
 * and the host evidence the firing observed. Host-only: no wire method
 * reaches it, and it never redeems a person's start token.
 */
export interface TriggerStartRequest {
  readonly key: string
  readonly id: string
  readonly goal: string
  readonly root: string
  readonly closureDigest: string
  readonly definition: TriggerDefinition
  readonly fact: TriggerFact
  readonly evidence: readonly string[]
}

/** A firing the run could not take, said as a reason a person reads: not a storage failure, and not retried as one. */
export class TriggerRefusal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TriggerRefusal'
  }
}

/** Why a trigger's run holds instead of dispatching: its dispatch is held until its firing is recorded. */
/**
 * How long a release waits on a still-busy Seat's own turn-ended signal
 * before it stops being silent about it: past this, a still-running run
 * stalls with a sentence naming the card and the Seat, and any run with the
 * release still pending carries that same sentence in `pendingReleaseNote`
 * instead — a field computed fresh at every read, never written to the
 * stored run at all (#1027, `FlowExecutions.#projectExecution`). The wait
 * itself is not bounded by this — a Seat's turn ending later still releases
 * it — only the point where a person is told stops being that far off.
 */
export const RELEASE_STALL_MS = 60_000
/**
 * How long an agent that accepted its card has to begin the turn, before the
 * Run stops and says that it did not (#2920, #2935). An
 * agent begins within a second; this is for one that never does. The card is
 * not sent again: the desk cannot tell a lost order from one whose news is
 * late, and a second copy is what it must not send.
 */
export const ORDER_BEGIN_MS = 60_000
/** A named turn was accepted. Give its report longer to arrive before stopping the Run. */
export const ORDER_SEEN_MS = 10 * 60_000

/** What ended a Seat's last turn, as `#reArm` tells it. */
type HandBack = 'turn-ended' | 'agent-stopped' | 'released' | 'relaunched'
/** A later look at the same end: the tries already made, and where an agent that went away was with its card when it was not at work on it. */
interface HandBackAgain { readonly reopened?: number; readonly at?: Exclude<AgentLeft['at'], 'work'> }

interface SeatOrder { readonly after: string | null; turn?: string; seen?: true }

const CHECK_AGENT = 'Check the agent in Settings › Runtimes, then choose Run again.'

/** Where the agent was with its card when its program went away. */
interface AgentLeft { readonly at: 'work' | 'before' | 'between' | 'other'; readonly again: boolean }
const agentLeft = (card: number, left: AgentLeft): string => left.at === 'work'
  ? `The agent stopped while it was working on card #${card}`
  : left.at === 'other' ? `The agent stopped with card #${card} still open`
  : left.at === 'between' ? `The agent stopped between turns, with card #${card} still open`
  : `The agent stopped before it had begun card #${card}${left.again ? ' again' : ''}`
const workKept = (left: AgentLeft): string => left.at === 'before' ? 'Any earlier work is kept.' : 'Its work so far is kept.'

/** Why a Run stopped whose card's Seat was let go: the card is that Seat's alone. */
const SEAT_GONE = (card: number, closed: boolean, restarted = ''): string =>
  `The Seat for card #${card} is ${closed ? 'closed' : 'no longer recorded'}, so its card was not handed back${restarted}. This run cannot continue; start a new one to pick up the work.`

/** The same, where the card may have gone out before the Seat went. */
const NOBODY_LEFT = (card: number, closed: boolean): string =>
  `The Seat for card #${card} is ${closed ? 'closed' : 'no longer recorded'}, and no other Seat can take its card. This run cannot continue; start a new one to pick up the work.`

/** Why a Run stopped whose agent went away with a card and did not come back (#2935): what happened, and what to do. */
const agentStoppedReason = (card: number, left: AgentLeft, said: string, down: boolean): string =>
  `${agentLeft(card, left)}, and ${down ? 'did not come back' : 'its conversation could not be opened again'}: ${said.replace(/[.\s]+$/, '')}. ` +
  `${workKept(left)} ${down ? CHECK_AGENT : 'Choose Run again to go on.'}`
/** The same, for an agent whose card may not be handed back any more this hour. */
const agentKeepsStopping = (card: number, left: AgentLeft, times: number): string =>
  `${agentLeft(card, left)}. ${times === 0 ? 'This Flow does not hand a card back'
    : `The Team had already tried to hand the card back ${times === 1 ? 'once' : times === 2 ? 'twice' : `${times} times`} in the last hour`}, so it stopped there. ` +
  `${workKept(left)} ${CHECK_AGENT}`

export const CHECK_INTERRUPTED = 'This check was stopped part-way when unattended work was paused or stopped. Inspect its effects, then choose Run again.'
/** Why a Seat of a run pinned to one commit was given no work: its checkout is somewhere else. */
export const NOT_AT_TARGET = (card: number): string =>
  `The Seat for card #${card} did not open at the commit this run reviews, so it was given no work. Start the review again.`
/** Why a review of a branch, a pull request or a diff does not land on an existing Goal. */
export const REVIEW_OWN_GOAL = 'A review of a branch, a pull request or a diff starts a Goal of its own. Start it from the project instead of this Goal.'
export const DISPATCH_HELD = 'This run is waiting for its trigger firing to be recorded before it sends any work.'
/** An intent without a durable pin is refused without repeating the fetch. */
export const BASE_FETCH_UNCERTAIN = 'The Flow base fetch was interrupted before its commit was recorded. It will not be fetched again automatically. Start a new run.'
/** What a trigger’s run says when what it would run no longer matches what was armed. */
export const TRIGGER_CLOSURE_CHANGED = 'What this trigger runs changed after it fired, so nothing was started. Arm it again, then start this work.'
/** A run id a trigger reserves. */
export const TRIGGER_RUN_ID = /^flow-trigger-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * The host, as a run on a Goal needs it. The first four are the plan's
 * boundary; the rest are the reads and sends a round cannot happen without.
 */
export interface FlowExecutionPort {
  settledDiffsFor?(goal: string): Promise<void>
  hasGitHubRemote?(cwd: string): Promise<boolean>
  lookForPullRequest?(goal: string, subject: FlowSubject, current: () => boolean): Promise<void>
  /** Reads a card's named or Team-bound PR; only the host can observe and bind it. */
  reviewTarget?(
    goal: string, card: Pick<Intent, 'title' | 'detail'> & { readonly id?: number }, number?: number | null,
    checkout?: FlowSubject['checkout'],
  ): Promise<{ readonly at: string; readonly number: number; readonly reviewTarget?: ReviewTargetBinding } | { readonly why: string }>
  /** A review checkout can read the exact base commit, not only its head. */
  hasReviewCommit?(cwd: string, sha: string): Promise<boolean>
  /** The branch a person's merge answer lands on for an attempt on `attempt`; null when the Team's folder has none to name. */
  mergeInto?(goal: string, attempt: string | null): Promise<string | null>
  /** The branch checked out in the Team's folder and the commit it stands on; null on no branch. */
  startOf?(goal: string): Promise<FlowStartedOn | null>
  /** The newest of these recorded changes that `on.branch` holds and did not when the Run began (`on.at`); null when it holds none. */
  landedOn?(goal: string, on: FlowStartedOn, made: readonly { readonly from: string; readonly to: string }[]): Promise<string | null>
  /** Whether a revision has a commit in its history. */
  holds?(goal: string, revision: string, commit: string): Promise<boolean>
  /** A completed attempt's named local branch, even while the person uses its shared checkout to merge. */
  branchHeadOf?(cwd: string, branch: string): Promise<string | null>
  branchWorkFor?(goal: string, branch: string, revision: string, startedBranch?: string): Promise<FlowBranchWork | null>
  /** Fetches the configured base once, after its intent is journaled and before adoption. */
  fetchBase?(root: string, base: FlowBase, run: string): Promise<FlowBasePin>
  /** Deletes only an aborted, unadopted run’s retained base ref. */
  dropBase?(root: string, run: string): Promise<void>
  /** Which vendor a session of this runtime in `cwd` reaches, as its adapter reports it; null when unknown. */
  providerOf(runtime: string, cwd: string): Promise<string | null>
  /**
   * `RuntimeInfo.presentation.name` for a runtime id, for a stall a person
   * reads — never the raw id. Absent or null falls back to a plain phrase;
   * never a brand or backend check the UI itself is not allowed either
   * (`AGENTS.md` rule 8).
   */
  presentationOf?(runtime: string): string | null
  /**
   * Whether this runtime has any provider reader at all — never whether it
   * currently rules an override out. False for a runtime like Cursor, whose
   * vendor is a per-session model choice this desk has no reader for; a
   * stall then has nothing to tell a person to go fix. Absent reads as
   * false, the same conservative default: a stall names the generic way
   * forward rather than pointing at configuration that may not exist.
   */
  canReadProvider?(runtime: string): boolean
  /** GoalPlane.seat: resolves the Agent, opens and records the Seat, hands over its brief, claims `card`. */
  openSeat(input: GoalSeatRequest & { readonly role: string; readonly base?: string; readonly reading?: true; readonly unattended?: true; readonly starts?: SeatStarts }): Promise<SeatRecord>
  release(goal: string, seat: string): Promise<void>
  canDispatch(goal: string): { ok: true } | { ok: false; reason: string }
  /** `at`, host-only: the commit every Seat of the new Goal works at, each in a checkout of its own cut from it. `stillAllowed` is asked right before the Goal is kept. */
  createGoal(input: GoalCreateInput & { readonly at?: string; readonly expectedFolder?: WorkspaceFolderBinding; readonly stillAllowed?: () => void }): Promise<{ readonly id: string }>
  /**
   * Reserves an existing empty Goal for this run, in the Goal queue, against
   * the revision its preview saw: open, same project, no card, no Seat, ready
   * to dispatch and not reserved already. Throws a sentence otherwise. Found
   * again by `goalsOf` after a restart, like a Goal this run made.
   */
  reserveGoal?(input: { readonly goal: string; readonly revision: number; readonly run: string; readonly operation: string; readonly root: string }): Promise<void>
  /** Keeps a fresh Run on an ended Run's Team, with a durable start reservation. */
  reserveContinuation?(input: { readonly goal: string; readonly run: string; readonly root: string; readonly previous: readonly string[] }): Promise<void>
  /**
   * Lets go of this run's reservation of an existing Goal — only while it is
   * still this run's, and a no-op otherwise — so a run that ended before its
   * first round does not keep the Goal from every later start.
   */
  releaseGoal?(input: { readonly goal: string; readonly run: string; readonly operation: string }): Promise<void>
  /** Goals whose origin names this run: how an interrupted create is found instead of repeated. */
  goalsOf(run: string): readonly string[]
  seatOf(id: string): SeatRecord | null
  /** Open Seats kept on this Goal. */
  seatsOn(goal: string): readonly SeatRecord[]
  /** The Agent's current brief digest where this Goal would read it; null when it cannot be read. */
  digestOf(goal: string, agent: string): Promise<string | null>
  /** The Goal's own sentence, handed to a Seat whose card title does not already say it. */
  goalSentence?(goal: string): string | null
  /** Sends one turn to a Seat's conversation and returns its ID when known. */
  order(seat: SeatRecord, text: string): Promise<string | void>
  /**
   * Whether a Seat's conversation is inside a turn now — its brief's own turn,
   * say — and so would refuse another message until that turn ends. Absent,
   * never.
   */
  busy?(seat: SeatRecord): boolean
  /** The last turn of a Seat's conversation, running or ended. Absent or null when it is not known. */
  lastTurn?(seat: SeatRecord): string | null
  /** Whether the conversation has reported this turn. */
  hasTurn?(seat: SeatRecord, turn: string): boolean
  /** A Seat's agent as it is now: up, down by itself, or stopped or removed by somebody. Absent, it is up. */
  agentState?(seat: SeatRecord): 'up' | 'down' | 'stopped'
  /** Whether a Seat's last turn ended because its agent's program went away. */
  turnCutOff?(seat: SeatRecord): boolean
  /**
   * Interrupts a Seat's live turn, keeping what it already said: what a
   * trigger's run does to every Seat it releases, so no turn it started
   * outlives it. Absent, nothing is interrupted.
   */
  interrupt?(seat: SeatRecord): Promise<void>
  /** A released seat cannot retain a decision waiting for a person. */
  settleApprovals?(seat: SeatRecord, reason: string): Promise<void>
  /** The lane a Seat was given, or null when it has none. */
  laneOf(seat: SeatRecord): Lane | null
  /** Reassert the held ceiling before any Lead hand-back. */
  holdLeadSeat?(seat: SeatRecord, level: CeilingLevel): Promise<boolean>
  /** Puts a Seat back on the model and effort it was opened on and says what it is running. */
  reseat(seat: SeatRecord): Promise<string>
  /**
   * Carry-on (piece D): a replacement Seat for the same card, on another
   * account or agent, never a mutation of `seat`. Same thread when `mode` is
   * `sameThread` (a sibling account reopens it), else a new conversation in
   * the same checkout. The old Seat is closed with `limit`, its lane and its
   * card's claim pass to the new one. Absent, a Seat is never replaced.
   */
  replaceSeat?(seat: SeatRecord, target: SeatReplacement): Promise<SeatRecord | { readonly refused: string }>
  /**
   * Whether a carry-on incident holds this conversation (asked, waiting for a reset, or being decided): no
   * recovery hands its card back while one does, whichever path asks — a turn ending, a release, or a restart.
   */
  carryOnHolds?(runtime: string, sessionId: string): Promise<boolean>
  changed(goal: string, runs: readonly FlowExecution[]): void
  /** A publication journal changed durably; reads and unsuccessful writes never announce it. */
  publicationChanged?(goal: string): void
  log(message: string, details?: Readonly<Record<string, unknown>>): void
  /**
   * A checkout's live branch head and whether it holds uncommitted changes,
   * read fresh — never the stale head a Seat was opened with. Null head
   * outside a repository or before its first commit. `dirtyFiles` is the
   * count behind `dirty`; `dirtyPaths` names them, so a refusal can compare
   * them against a claim's own snapshot and count only what is new since.
   * Both are null exactly when that read could not answer, which a caller
   * that needs a real count or list must never take for zero or empty.
   */
  headOf(cwd: string, branch: string | null): Promise<{
    readonly at: string | null
    readonly branch?: string | null
    readonly dirty: boolean
    readonly dirtyFiles?: number | null
    readonly dirtyPaths?: readonly string[] | null
    readonly gonePaths?: readonly string[] | null
    readonly trackedDirty?: boolean
  }>
  /**
   * Commits a card's own work in its Seat's checkout, for the Seat
   * (`commit_work`, #1074): the paths dirty now and not in `before`, with
   * `message`, git run hardened — see `card-commit.ts`. Answers the commit,
   * or one sentence saying why nothing was committed.
   */
  /**
   * A fresh checkout of `cwd`'s repository at commit `at`, detached, cut with
   * hardened git (no hook runs), for one `run_check` (#1082). `remove` takes
   * it away, forced, whatever the check left in it. A retained Flow base
   * check is named apart from temporary checks and survives startup cleanup.
   */
  checkoutAt?(cwd: string, at: string, options?: { readonly retained?: true; readonly signal?: AbortSignal }): Promise<{ readonly cwd: string; remove(): Promise<void> }>
  commitWork?(cwd: string, before: readonly string[], message: string, seat: SeatRecord): Promise<
    { readonly commit: string; readonly paths: readonly string[] } | { readonly refused: string; readonly strayed?: Strayed }
  >
  /**
   * Why a Seat's folder is not the checkout and branch the desk recorded for it, with what puts it right; null when it is.
   * `left` are commits that branch lacked before: it is not right without them. `named` are those another branch had then.
   */
  strayed?(seat: SeatRecord, left?: readonly string[], named?: readonly Named[]): Promise<Strayed | null>
  /**
   * Runs a flow's check command through the bounded runner, and records its
   * result as that card's check evidence, awaited before this resolves — a
   * card is never marked done on an unsaved fact. `problem` is set only when
   * the command finished but its evidence could not be saved; the command's
   * own result is still returned alongside it, never discarded.
   */
  runCheck(
    command: string,
    where: { readonly cwd: string; readonly timeoutSec: number; readonly flowContext?: string; readonly signal?: AbortSignal; readonly onStarted?: () => void },
    /** `advisory`: a Seat's `run_check` — recorded so no rule counts it (#1082). */
    card: { readonly goal: string; readonly card: number; readonly name: string; readonly round: number; readonly advisory?: true },
  ): Promise<{ readonly result: { readonly exit: number | null; readonly timedOut: boolean; readonly tail: string; readonly cut?: true }; readonly evidence: string | null; readonly problem: string | null }>
  /** The durable results of a Flow check card, in append order. */
  checkResults?(goal: string, card: number): Promise<{ readonly records: readonly EvidenceRecord[]; readonly complete: boolean }>
  /** Admission checks only the host's verified recorded process identity, never the checkout. */
  assertCheckCleanup?(goal: string, card: number): void
}

/** Where a replacement Seat goes, and what it keeps: the role and card of the Seat it replaces. */
export interface SeatReplacement {
  readonly runtime: string
  readonly mode: 'sameThread' | 'handoff'
  readonly model?: string
  readonly role: string
  readonly card: number | null
}

/** What carry-on reads of a v2 Seat before it decides. */
export interface SeatCarry {
  /** The role's siblings are blind to each other: a handoff carries the request and the instruction only. */
  readonly blind: boolean
  /** The run is at or over its budget: no switch. */
  readonly overBudget: boolean
}

/** A person decision's actions on one run, each run inside the run's queue a `withDecision` step already holds. */
interface FindingChoices {
  readonly back: readonly FindingId[]
  readonly dismiss: readonly FindingId[]
  readonly resume?: { readonly stopped: FindingRunState['stopped'] }
  readonly receipt?: NonNullable<FindingRunState['lastDecision']>
}

export interface RunDecisionOps {
  authorizeExtraRound(round: number, reason: string, count?: number): Promise<void>
  recordFindingChoices(choices: FindingChoices): Promise<void>
  recordOverride(override: FindingOverride): Promise<void>
  recordDecisionStamp(stamp: string, key: string): Promise<void>
  /** The person's Drop: the run stops. Its listeners (unsent postings skipped) are told once the step is done. */
  stop(why: string): Promise<void>
}

// ------------------------------------------------------------------ one queue

/** One queue per run: board completions, evidence notices, stop and restart reconciliation take turns. */
export class SerialRun {
  private tails = new Map<string, Promise<void>>()
  async within<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(id) ?? Promise.resolve()
    const next = previous.then(work)
    const tail = next.then(() => undefined, () => undefined)
    this.tails.set(id, tail)
    try { return await next } finally { if (this.tails.get(id) === tail) this.tails.delete(id) }
  }
  /** Wait only for this run's already enqueued transition. */
  async current(id: string): Promise<void> { await this.tails.get(id) }
  /**
   * Waits for every run's queue to empty, including work a turn queues on
   * itself while running — a check's own completion opening its next round,
   * say, which re-enters `within` for the same id before the outer call has
   * returned. A single snapshot of `tails` taken before that reentry would
   * miss the promise it queues, so this reads the map again after each wait
   * until nothing is left, rather than once.
   */
  async idle(): Promise<void> {
    let guard = 0
    while (this.tails.size > 0) {
      if (++guard > 10_000) throw new Error('SerialRun.idle() never quieted down: something keeps re-queuing work.')
      await Promise.all([...this.tails.values()])
    }
  }
}

// ------------------------------------------------------------------- storage

export const CORRUPT_RUN = 'A saved flow run could not be read. Restore its state file before starting another run.'

/**
 * A browser's stamp as the file has it. A build that knows phones and not browsers refuses a Run whose door it cannot
 * name, and passes over a field it does not know: so the file says a paired phone's door, and beside it which device.
 */
const browserOriginOnDisk = (by: NonNullable<FlowExecution['startedBy']>) => ({ ...by, via: 'phone' as const, device: 'browser' as const })
/** The stamp as this build has it, from either spelling. */
export const originFromDisk = (startedBy: unknown): unknown => {
  const { device, ...by } = (startedBy ?? {}) as Record<string, unknown>
  return by['via'] === 'phone' && device === 'browser' ? { ...by, via: 'browser' } : startedBy
}

/** `flows-v2/` under the host's state: one file per run, written whole, synced and renamed into place. */
export class ExecutionFiles {
  constructor(readonly dir: string) {}

  #file(id: string): string {
    return join(this.dir, `${encodeURIComponent(id)}.json`)
  }

  async save(run: StoredFlowExecution): Promise<void> {
    if (run.stepProject) await ensureDirectory(this.dir)
    else await mkdir(this.dir, { recursive: true })
    const target = this.#file(run.id)
    const temporary = `${target}.${process.pid}.${Date.now()}.writing`
    const handle = await open(temporary, 'wx', 0o600)
    try {
      await handle.writeFile(JSON.stringify({ ...run, ...(run.mentionStopOnce ? { version: 3 } : {}), ...(run.startedBy?.via === 'browser' ? { startedBy: browserOriginOnDisk(run.startedBy) } : {}) }), 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    try {
      await rename(temporary, target)
    } catch (error) {
      await unlink(temporary).catch(() => {})
      throw error
    }
    await syncDirectory(this.dir)
  }

  /** Every file as it was read, or why it could not be: a broken file is never skipped silently. */
  async list(): Promise<readonly { readonly file: string; readonly raw: unknown; readonly error: string | null }[]> {
    let names: string[]
    try {
      names = await readdir(this.dir)
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return []
      throw error
    }
    const out: { file: string; raw: unknown; error: string | null }[] = []
    for (const name of names.filter((one) => one.endsWith('.json')).sort()) {
      try {
        out.push({ file: name, raw: JSON.parse(await readFile(join(this.dir, name), 'utf8')), error: null })
      } catch (error) {
        out.push({ file: name, raw: null, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return out
  }
}

// ---------------------------------------------------------------- the pieces

export const sourceDigest = (source: string): string => createHash('sha256').update(source).digest('hex')

/** The origin stamp as a run keeps it: only the fields its door's stamp has, copied one by one, never a request's own object. */
const startedByOf = (by: NonNullable<FlowExecution['startedBy']>): NonNullable<FlowExecution['startedBy']> => by.via === 'phone' || by.via === 'browser' || by.via === 'assistant'
  ? { via: by.via, client: by.client, ...(by.name ? { name: by.name } : {}), ...(by.request ? { request: by.request } : {}) }
  : { via: by.via, client: by.client }

/** Same parsed value, same identity: object key order and YAML formatting are not revisions. Rule order is. */
export const flowRevision = (document: FlowDocument): string => sourceDigest(JSON.stringify(document, (_key, raw: unknown) => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw
  const value = raw as Record<string, unknown>
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
})).slice(0, 12)

export const projectExecution = (run: StoredFlowExecution): FlowExecution => ({
  version: 2,
  ...(run.steps ? { steps: structuredClone(run.steps) } : {}),
  ...(run.compiled.pluginSource ? { pluginSource: structuredClone(run.compiled.pluginSource) } : {}),
  ...(run.compiled.providers ? { providers: structuredClone(run.compiled.providers) } : {}),
  id: run.id,
  goal: run.goal,
  attended: run.attended ?? (run.intake === undefined),
  ...(run.overrides ? { overrides: run.overrides } : {}),
  ...(run.independent?.length ? { independent: run.independent } : {}),
  document: run.document,
  startedAt: run.startedAt,
  ...(run.revision !== undefined ? { revision: run.revision } : {}),
  ...(run.continues !== undefined ? { continues: run.continues } : {}),
  ...(run.brief !== undefined ? { brief: run.brief } : {}),
  ...(run.endedAt !== undefined ? { endedAt: run.endedAt } : {}),
  ...(run.currentEndedAt !== undefined ? { currentEndedAt: run.currentEndedAt } : {}),
  ...(run.end !== undefined ? { end: run.end } : {}),
  state: run.state,
  ...(run.state === 'stopped' && run.mentionStopOnce ? { canStop: true as const } : {}),
  rounds: run.rounds.map(round => ({ ...round, blind: blindRound(run, round) })),
  operations: run.operations,
  legacyRun: run.legacyRun,
  reason: run.reason,
  ...(run.asks ? { asks: run.asks } : {}),
  ...(run.keptAnswer ? { keptAnswer: run.keptAnswer } : {}),
  ...(run.findings ? { findings: run.findings } : {}),
  ...(run.intake ? { intake: run.intake } : {}),
  ...(run.requireHeld ? { requireHeld: true as const } : {}),
  ...(run.target ? { target: run.target } : {}),
  ...(run.base ? { base: run.base } : {}),
  ...(run.startedBy ? { startedBy: run.startedBy } : {}),
  ...(run.startedOn ? { startedOn: run.startedOn } : {}),
})

/** A new-format run's findings bookkeeping, frozen at its start: the budget its file named, or the default. */
export const startingFindings = (policy: FlowPolicy): FindingRunState => ({
  version: 1,
  budget: policy.budget ?? DEFAULT_FLOW_BUDGET,
  closedRounds: [],
  idleRounds: 0,
  progress: [],
  series: [],
  stopped: null,
  extraRound: null,
  overrides: [],
  lastDecision: null,
})

/** A run as the findings plane reads it at a round's close: its rounds, which of them review, and each review Seat's stable slot. */
export interface FindingRunSnapshot {
  readonly faults?: readonly string[]
  readonly startedAt?: number | undefined
  readonly testers?: readonly string[]
  readonly id: string
  readonly goal: string
  readonly state: FlowExecution['state']
  /** Why the run itself is in that state — set when it stopped or settled; null while it is still live. */
  readonly reason: string | null
  readonly findings: FindingRunState | null
  /**
   * `decided`: a person's step. Their answer is new information however the
   * evidence reads, so closing it is progress (a requested revision is not idle).
   */
  readonly rounds: readonly (FlowRoundState & { readonly reviews: boolean; readonly decided?: boolean })[]
  /** A review's Seat as its role, its place in the round and its Agent: the same slot however often it is seated. */
  readonly slots: Readonly<Record<string, string>>
  /** Finding commands a stop left part-way: no round closes over one. */
  readonly pendingFindings: number
  /** Each later review round's pinned subject revisions: a finding or verdict there judges exactly these. */
  readonly pinned: Readonly<Record<string, readonly { readonly cwd: string; readonly at: string }[]>>
  /** Each later review round's repair lead, by round: absent for a first review, which has no packet. */
  readonly leads: Readonly<Record<string, readonly RepairLead[]>>
}

/** A stopped run can still owe an artifact snapshot for a cancellation in flight. */
const owesJobOutput = (run: StoredFlowExecution): boolean => {
  const ended = new Set(run.steps?.filter(event => event.phase === 'terminal').map(event => event.operation))
  return run.steps?.some(event => event.phase === 'started' && event.kind === 'job' && !ended.has(event.operation)) ?? false
}

const policyOf = (run: StoredFlowExecution): FlowPolicy => {
  if (run.document.format !== 'agents') throw new Error('This run uses the old format and is run by the old engine.')
  return run.document.flow
}

const bindingsFor = (run: StoredFlowExecution, role: string): FlowBinding[] =>
  run.compiled.bindings.filter((binding) => binding.role === role).sort((a, b) => a.index - b.index)

/** The same live blindness fact is projected to clients and enforced at sibling reads. */
const blindRound = (run: StoredFlowExecution, round: FlowRoundState): boolean => {
  if (!run.findings || run.document.format !== 'agents' || !['running', 'stalled'].includes(run.state) || round.state === 'closed' || round.cards.length < 2) return false
  const role = run.document.flow.roles.find(one => one.id === round.role)
  return role?.kind === 'agent' && role.blind !== false && (role.blind === true || bindingsFor(run, role.id).some(reviewsIn))
}

/**
 * The files each card of a round owns, taken from the split the latest round
 * of `source` agreed — card n owns list n — or the sentence that stops the
 * round before any card of it exists. The agents agree the split; the board
 * then holds each card to its own part. There is no fallback: a round that
 * cannot tell its cards' parts apart would hand them all the same paths,
 * which is the agreement going unenforced.
 */
export const agreedSplit = (
  rounds: readonly FlowRoundState[], before: number, source: string, target: string, width: number, intents: readonly Intent[],
): readonly (readonly string[])[] | string => {
  const next = `Next: choose Run again. The "${source}" card needs to record its split of the files when it finishes — one list of paths for each "${target}" card, in card order, no two overlapping.`
  const stop = (why: string): string => `The ${width} "${target}" cards were not opened: ${why}, so each card cannot be held to its own files.\n${next}`
  const from = [...rounds].reverse().find((one) => one.role === source && one.n < before)
  if (!from) return stop(`no "${source}" round has run yet to agree a split`)
  const recorded = from.cards.map((card) => intents.find((one) => one.id === card)).filter((card): card is Intent => Boolean(card?.split?.length))
  if (recorded.length === 0) {
    const cards = from.cards.map((card) => `#${card}`).join(', ')
    return stop(`the "${source}" round (card${from.cards.length === 1 ? '' : 's'} ${cards || 'none'}) finished without recording a split of the files`)
  }
  const distinct = new Set(recorded.map((card) => JSON.stringify(card.split)))
  if (distinct.size > 1) return stop(`cards ${recorded.map((card) => `#${card.id}`).join(' and ')} of the "${source}" round recorded different splits`)
  const read = readSplit(recorded[0]!.split!)
  if ('refused' in read) return stop(`the split card #${recorded[0]!.id} recorded is not usable: ${read.refused}`)
  if (read.lists.length !== width) {
    return stop(`card #${recorded[0]!.id} split the files ${read.lists.length} way${read.lists.length === 1 ? '' : 's'}, and "${target}" opens ${width} card${width === 1 ? '' : 's'}`)
  }
  return read.lists
}

/** A revision under judgment: see the invariant at `FlowSubject` in `flow-evidence.ts`. */
export type FlowSubjectLike = FlowSubject

/** A dependency walk's answer: the writers' revisions, the writers with none, and every card the walk crossed. */
export interface FlowClosure {
  readonly refusal?: string
  readonly subjects: readonly FlowSubject[]
  readonly unsettled: FlowEvidenceContext['unsettled']
  readonly cards: readonly number[]
}

export const INDEPENDENT = INDEPENDENT_PROVIDER
export const BRIEF_CHANGED = 'The Agent brief changed. Start a new run to use it.'
/** How many `run_check` runs one card may ask for in one turn, and in all (#1082). */
export const RUN_CHECK_PER_TURN = 3
export const RUN_CHECK_PER_CARD = 10
/** What a failing `run_check` always adds: its checkout is clean, so what the repository ignores is not in it. */
export const RUN_CHECK_CLEAN = 'This ran in a clean checkout of the commit, without ignored files such as installed dependencies, so a failure here may come from that rather than the change.'

export const CHECK_CWD_OUTSIDE = 'This check points outside the project. Choose a folder inside the project and review it again.'
/**
 * Whether a Run was started away from the desk: by a paired phone or browser, or by an assistant connected through the account.
 * Each door promises the same of where its work happens, so all are held to the same rules below.
 */
const startedAway = (run: Pick<StoredFlowExecution, 'startedBy'>): boolean => run.startedBy?.via === 'phone' || run.startedBy?.via === 'browser' || run.startedBy?.via === 'assistant'
/**
 * Work started away from the desk never runs a command in the project's own folder, which the person may have open
 * with work of their own in it. A check that has no writer's checkout to run in, and no `base` to open one from,
 * would run there. The door of a phone or an assistant refuses such a Flow before it starts; this is the same rule where the check runs.
 */
export const CHECK_IN_PROJECT_FROM_AWAY = 'This check has no checkout of its own to run in, so it would run in the project’s own folder. Work started away from this computer never runs there. Start this Flow at the computer.'
/**
 * The same rule for a seat. A role that is not isolated opens where the work it is handed was written, or in a lane
 * cut from it. With nothing to be handed and no `base`, what is left is the Goal's checkout, the project's own folder.
 * A Flow file cannot show every way there: a writer's card abandoned behind a rule with no `when` lets the Flow go on
 * with nothing to hand the next seat.
 */
export const SEAT_IN_PROJECT_FROM_AWAY = 'This step has no checkout of its own to open in, so it would open in the project’s own folder. Work started away from this computer never opens there. Start this Flow at the computer.'
export const CHECK_UNPLANNED = 'This check’s checkouts were not recorded when its round opened, so it was not run. Start a new run.'
const LANE_REFUSED = 'This step needs its own checkout and ports, and they could not all be prepared, so its Seat was released.'

/**
 * Why a round stalled on one Seat that would not open, and what a person can
 * do about it.
 *
 * A round's cards start together (`#seatRound`): every Seat is opened and
 * made durable before any of them is handed its card, so a comparison never
 * runs with one competitor, and a rule never judges a round that only part
 * of started. The siblings are not refused — they were never tried — and the
 * reason says so by number, because "stalled" alone read as though the whole
 * round had failed on its own. The next step is the one that clears it, in
 * order: fix the opening problem, then use Run again to open a fresh Run on
 * the same Team. The stalled round itself is never restarted in place.
 */
export const seatRefused = (card: number, cards: readonly number[], why: string): string => {
  const siblings = cards.filter((one) => one !== card).map((one) => `#${one}`)
  const together = siblings.length === 0
    ? ''
    : `\nA round’s cards start together, so card${siblings.length === 1 ? '' : 's'} ${siblings.join(', ')} ${siblings.length === 1 ? 'was' : 'were'} not started either.`
  const recovery = /project is unavailable|project is outside every project opened|project (?:folder|identity)|Open it first/i.test(why)
    ? 'open the project folder again'
    : /model.*(?:unavailable|not found|unsupported)/i.test(why) ? 'choose an available model' : `fix what stopped card #${card}`
  return `The Seat for card #${card} could not be opened: ${why}${together}\n` +
    `Next: ${recovery}, then choose Run again.`
}

/** What a finished round's rule decides: fire one (with the evidence that authorized it), wait, or end the run. */
export type RuleDecision =
  | { readonly kind: 'fire'; readonly rule: FlowPolicyRule; readonly evidence: readonly string[] }
  | { readonly kind: 'wait'; readonly rule: FlowPolicyRule; readonly reason?: string; readonly pullRequestWait?: number }
  /** `passed`: each guarded rule whose answers matched but whose evidence contradicted it, and why. */
  | { readonly kind: 'none'; readonly passed?: readonly { readonly rule: string; readonly reason: string; readonly unchanged?: number }[] }

/** What one rule's evidence guard decided, however it was computed. `reason` says what it waits for, or what contradicted it. */
export type RuleEvidence =
  | { readonly state: 'matched'; readonly evidence: readonly string[] }
  | { readonly state: 'no-match'; readonly reason?: string; readonly unchanged?: number }
  | { readonly state: 'waiting'; readonly reason?: string; readonly pullRequestWait?: number }

/**
 * Rules are three-valued and read in file order. A rule whose answers match
 * but whose evidence is not yet known waits, and a later fallback cannot
 * overtake it. `evidence` is asked only for a rule whose answers already
 * matched and which actually names a guard, since evaluating one reads git
 * and the evidence store.
 */
export const decide = async (
  policy: FlowPolicy,
  role: string,
  outcomes: readonly (string | null)[],
  evidence: (rule: FlowPolicyRule) => Promise<RuleEvidence>,
): Promise<RuleDecision> => {
  const passed: { rule: string; reason: string; unchanged?: number }[] = []
  for (const rule of policy.rules) {
    if (rule.on !== role) continue
    const answers = rule.when && (rule.when.every?.length || rule.when.any?.length)
      ? guardHolds({ ...(rule.when.every?.length ? { every: rule.when.every } : {}), ...(rule.when.any?.length ? { any: rule.when.any } : {}) }, outcomes)
      : outcomes.length > 0
    if (!answers) continue
    if (!rule.when?.evidence?.length && !rule.when?.findings) return { kind: 'fire', rule, evidence: [] }
    const found = await evidence(rule)
    if (found.state === 'matched') return { kind: 'fire', rule, evidence: found.evidence }
    if (found.state === 'waiting') {
      return { kind: 'wait', rule, ...(found.reason ? { reason: found.reason } : {}),
        ...(found.pullRequestWait !== undefined ? { pullRequestWait: found.pullRequestWait } : {}) }
    }
    if (found.reason) passed.push({ rule: rule.id, reason: found.reason, ...(found.state === 'no-match' && found.unchanged !== undefined ? { unchanged: found.unchanged } : {}) })
  }
  return passed.length > 0 ? { kind: 'none', passed } : { kind: 'none' }
}

/** Every word named in a `when.every` or `when.any` of a rule matching `where`, deduped in the order first seen. */
const wordsOf = (policy: FlowPolicy, where: (rule: FlowPolicyRule) => boolean): readonly string[] => {
  const words: string[] = []
  for (const rule of policy.rules) {
    if (!where(rule)) continue
    for (const word of [...(rule.when?.every ?? []), ...(rule.when?.any ?? [])]) if (!words.includes(word)) words.push(word)
  }
  return words
}

/**
 * What a card of this role may actually answer, both said on the card and
 * enforced by `refuseOutcome`: the Agent's declared `answers`, minus a word
 * *another* role's rule branches on that no rule of this role's own also
 * branches on.
 *
 * An outcome no rule anywhere routes is not illegitimate — it is how a flow
 * stops for a person, exactly as a round that matches no rule always has —
 * so a declared word stays legitimate unless it is specifically another
 * role's word, one this role's own rules never read. That is the actual
 * shape of the bug in #1034: one Agent playing two roles of the same flow,
 * each with its own vocabulary, let a card of one role offer and accept
 * words that belong to the *other* role's rules, because both were read off
 * the Agent's single cross-role `answers` list.
 *
 * Two things keep the full list, unnarrowed: a role with no rule of its own
 * at all (a terminal step, whose outcome settles the run rather than routing
 * anywhere — nothing to compare against), and a role with a rule that names
 * no restrictive `when` (absent, or naming neither `every` nor `any`) — since
 * `decide` fires that rule on any outcome at all, every word this role's
 * Agent could ever say already routes somewhere.
 */
export const roleAnswers = (policy: FlowPolicy, role: string, declared: readonly string[]): readonly string[] => {
  const own = policy.rules.filter((rule) => rule.on === role)
  if (own.length === 0) return declared
  if (own.some((rule) => !rule.when || (!rule.when.every?.length && !rule.when.any?.length))) return declared
  const ownWords = [...wordsOf(policy, (rule) => rule.on === role), ...(Object.hasOwn(policy.complete ?? {}, role) ? policy.complete![role]! : [])]
  const borrowed = wordsOf(policy, (rule) => rule.on !== role)
  return declared.filter((word) => ownWords.includes(word) || !borrowed.includes(word))
}

/** A check's `cwd` as the confined tree reads it: `.` and `./sub/` name the Goal checkout and `sub` inside it. */
const insideRelative = (cwd: string): string => {
  const trimmed = cwd.replace(/^(\.\/)+/, '').replace(/\/+$/, '')
  return trimmed === '.' ? '' : trimmed
}

/** The run's own journal refused a write — a storage failure, not a refusal of the step. */
class JournalWriteError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.name = 'JournalWriteError'
  }
}

/**
 * A person's Stop was accepted and has not yet been applied, so no card may
 * open under it. Neither a failure of the run nor a reason to stall it: the
 * Stop is about to end it, and should that Stop fail, `stop` queues the
 * advance again.
 */
class StopPending extends Error {
  constructor() {
    super('This flow run is being stopped.')
    this.name = 'StopPending'
  }
}

/** A folder's real path, as the host compares folders; one that does not exist yet by its nearest real ancestor. */
const realPathOf = async (path: string): Promise<string> => {
  try {
    return await realpath(path)
  } catch {
    return canonicalDestination(path)
  }
}

const done = (card: Intent | undefined): boolean => card?.state === 'done' || card?.state === 'abandoned'
/** Whether somebody other than the card's own Seat blocked it, and what the Run says of it. */
const blockedOutside = (card: Intent, seat: SeatRecord | null): boolean =>
  card.state === 'blocked' && card.blockedBy === 'hand' && (!seat || !blockedByCaller(card, seat.session))
const BLOCKED_OUTSIDE = (card: Intent): string =>
  `Card #${card.id} was deliberately blocked outside its Seat: ${card.blockedReason ?? 'no reason given'}. It is not being handed its card again.`

interface CardDispatch {
  readonly run: string
  readonly round: number
  readonly slot: number
}

interface FlowCard {
  readonly run: StoredFlowExecution
  readonly round: FlowRoundState
  readonly slot: number
}

const cardDispatch = (value: string | null | undefined): CardDispatch | null => {
  const match = value?.match(/^(.+):(\d+):(\d+)$/)
  if (!match) return null
  const round = Number(match[2])
  const slot = Number(match[3])
  return Number.isSafeInteger(round) && Number.isSafeInteger(slot)
    ? { run: match[1]!, round, slot }
    : null
}

/** What a run records when its Seat's question on `card` went unanswered: one sentence, written and recognised here. */
const unheldAnswer = (card: number): string => `Card #${card} has no Seat left to finish it, so this run cannot go on. Your answer is kept. Run it again.`
/** How the stop on a worktree that is not where its card's commits go ends: what a commit or a finish there afterwards answers. */
const GO_ON = 'Then open its conversation and tell it to go on: the Run goes on from this card.'
const uncommittedWork = (files: number): string => `${files} file${files === 1 ? '' : 's'} from its work ${files === 1 ? 'is' : 'are'} not committed`
const strayedStart = (card: number, why = ''): string => `Card #${card} is waiting for you: ${why && `${why}. `}`
const strayedStall = (card: number, { why, back, instead }: Strayed, files: number): string =>
  `${strayedStart(card, why)}${files > 0 ? `${uncommittedWork(files)}. ` : ''}${back}. ${instead ? `${instead}. ` : ''}${GO_ON}`
const stoppedStrayed = (run: StoredFlowExecution, card: number): boolean =>
  run.state === 'stalled' && !!run.reason?.startsWith(strayedStart(card)) && run.reason.endsWith(GO_ON)
/**
 * The Run with what a card refused for its branch leaves on it: the commits that branch lacks, and a stop on it that says what is so
 * now. `told`: the person was stopped on those words, so commits that somebody threw away hold the card no longer.
 */
const withStrayed = (run: StoredFlowExecution, card: number, strayed: Strayed, files: number, told = false): StoredFlowExecution => {
  const had = run.lacked?.[card], lacks = told && strayed.gone && stoppedStrayed(run, card) ? [] : [...new Set([...had ?? [], ...strayed.lacks])]
  const named = run.lackedNamed?.[card] ?? []
  const more = (strayed.named ?? []).filter((one) => !named.some(({ commit, branch }) => commit === one.commit && branch === one.branch))
  return {
    ...run,
    ...(lacks.length !== had?.length ? { lacked: { ...run.lacked, [card]: lacks } } : {}),
    ...(more.length > 0 ? { lackedNamed: { ...run.lackedNamed, [card]: [...named, ...more] } } : {}),
    ...(stoppedStrayed(run, card) ? { reason: strayedStall(card, strayed, files) } : {}),
  }
}
const questionStall = (card: number, reason: string): string => `Card #${card}: its Seat ${reason}. Its answer so far is kept.`

const now = (): number => Date.now()

export interface FlowExecutionsOptions {
  readonly hostSteps?: FlowHostSteps
  readonly phoneDoneEnabled?: () => boolean
  readonly lead?: FlowLeadGuard
  readonly now?: () => number
  /** How long a pending release waits, past `RELEASE_STALL_MS`, before it stops being silent about it (#1027). Tests inject a small value; production leaves it at the default. */
  readonly releaseStallMs?: number
  /** The waits before each new try at a conversation that would not open after its turn: `REOPEN_WAITS_MS` unless a test says otherwise. */
  readonly reopenWaitsMs?: readonly number[]
  /** `ORDER_BEGIN_MS` unless a test says otherwise. */
  readonly orderBeginMs?: number
  /** `ORDER_SEEN_MS` unless a test says otherwise. */
  readonly orderSeenMs?: number
  /**
   * Every fact attributable to a Goal, in append order, each with its
   * freshness computed now — the evidence store's own sequence, never the
   * board's folded display. Absent, every guard waits: a desk with no
   * evidence plane attached never fabricates a match.
   */
  readonly facts?: (goal: string) => Promise<readonly EvidenceView[]>
  /** The same facts as they were written, judged against nothing: for a reader that looks at the commits itself. */
  readonly records?: (goal: string) => Promise<readonly EvidenceRecord[]>
  /**
   * Phase 8: how a trigger's run is compiled — the same frozen closure its
   * arm consented to, re-read — which Goal a trigger made, and the gate every
   * one of its dispatches passes (budgets, pause, consent). Absent, no
   * trigger run starts.
   */
  readonly triggered?: {
    freeze(root: string, definition: TriggerDefinition): Promise<TriggerClosure>
    originOf(goal: string): GoalOrigin | null
    /**
     * `transient` marks a refusal that lifts on its own — a pause, the daily
     * cap: the run is held, never stalled or stopped, and its release
     * continues it. Any other refusal stalls the run for a person.
     * `pending` is a `transient` one that only reports an earlier hold's
     * unfinished cleanup: the run is still gated, but it is not held again,
     * since that would replace the hold's own reason with this one.
     */
    gate?(run: FlowExecution): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string; readonly transient?: boolean; readonly pending?: boolean }>
  }
}

/** The card and claim a Seat held when its release was asked for — snapshotted so a retry never releases a Seat handed something else in the meantime (#1027). */
interface PendingSeatClaim {
  readonly card: number
  readonly runtime: string
  readonly sessionId: string
}

/** One Seat to look at again after a wait, for the run that asked. */
interface LaterLook {
  readonly run: string
  readonly timer: ReturnType<typeof setTimeout>
}
type LaterLooks = Map<string, LaterLook>

/** One Seat's release, waiting on its turn-ended signal (`retryRelease`) rather than a poll. */
interface PendingRelease {
  readonly goal: string
  readonly run: string
  readonly claim: PendingSeatClaim | null
  readonly timer: ReturnType<typeof setTimeout>
  readonly startedAt: number
}

/** Runs on Goals. `Flows` hands every Goal-born run and every card of one to this. */
/** What a person review step may judge: its run's Goal, the round, and the attempts before it. */
export interface PersonReviewBinding {
  readonly goal: string
  readonly seat: string
  readonly answers: readonly string[]
  readonly round: number
  readonly subjects: readonly FlowSubject[]
  readonly unsettled: readonly { readonly card: number; readonly why: string }[]
  readonly refusal?: string
  /** A `review: true` step's opening review records: what the agent review it was opened on approved. */
  readonly reviewed?: readonly EvidenceRecord[]
  readonly unchanged?: string
}

/** How many providers a subset of them names. */
function bits(mask: number): number {
  let count = 0
  for (let rest = mask; rest !== 0; rest &= rest - 1) count += 1
  return count
}

export class FlowExecutions {
  readonly #files: ExecutionFiles
  readonly #team: Team
  readonly #port: FlowExecutionPort
  readonly #hostSteps: FlowHostSteps | undefined
  readonly #restoring = new Set<string>()
  readonly #hostJobs = new Map<string, AbortController>()
  readonly #now: () => number
  readonly #facts: FlowExecutionsOptions['facts'] | null
  readonly #records: FlowExecutionsOptions['records'] | null
  readonly #lead: FlowLeadGuard | null
  readonly #triggered: FlowExecutionsOptions['triggered'] | null
  readonly #releaseStallMs: number
  readonly #reopenWaitsMs: readonly number[]
  readonly #orderBeginMs: number
  readonly #orderSeenMs: number
  readonly #queue = new SerialRun()
  /** As with trigger polling, forge reads have a desk-wide concurrency bound. */
  readonly #pullRequestReads = new SerialRun()
  readonly #pullRequestLooks = new Map<string, Promise<void>>()
  readonly #pullRequestWaits = new Set<string>()
  #pullRequestPoll: ReturnType<typeof setInterval> | null = null
  #pollingPullRequests = false
  #runs = new Map<string, StoredFlowExecution>()
  /** Host-incarnation and mutation fence for one-shot mention stops. */
  readonly #mentionStopEpoch = randomUUID()
  readonly #mentionRunVersions = new Map<string, number>()
  /** Seats whose release is waiting on their own turn-ended signal (#1027); keyed by Seat id. */
  readonly #pendingReleases = new Map<string, PendingRelease>()
  readonly #leadRepairResumed = new Set<string>()
  /** Set once, at the top of `dispose()`, before anything below it can yield — every release path checks it, and once set nothing here schedules another timer or writes another document. */
  #disposed = false
  /** The checks running now, by Run: Stop owns one Run; a Goal pause reaches all its Runs. */
  readonly #checks = new Map<string, Set<AbortController>>()
  /** Stop is requested outside the queue; deferred checks must see it before spawning. */
  readonly #stopRequests = new Map<string, number>()
  readonly #checking = new Map<Promise<unknown>, string>()
  readonly #liveCheckOperations = new Map<string, AbortController>()
  /** `run_check` asks by `goal#card`: the turn they were last counted on, how many in it, how many in all (#1082). */
  readonly #checkAsks = new Map<string, { readonly turn: number; readonly inTurn: number; readonly total: number }>()
  /** Cards with a `run_check` running now, by `goal#card`: one at a time on a card. */
  readonly #checkAsking = new Set<string>()
  /** Goals a broken run file names: no new round opens on them until it is restored. */
  #blocked = new Map<string, string>()
  /** Set when a run file names no readable Goal: nothing new starts anywhere. */
  #corrupt: string | null = null
  #rearms = new Map<string, number[]>()
  /** An order can outlive the conversation's in-memory history. */
  readonly #orders = new Map<string, SeatOrder>()
  /**
   * Seats whose conversation is only now coming back, by the run that holds
   * them, until the card they were handed is seen to begin: those a start
   * reached (#2920), and those whose agent went away (#2935). `after` is
   * which, in the words the Run stops with.
   */
  readonly #starting = new Map<string, { readonly run: string; readonly after: string }>()
  /** Seats whose conversation would not open after their turn, each with its next try (#2919). */
  readonly #reopening: LaterLooks = new Map()
  /** Seats that accepted a card and had not begun it, each with the look at whether they did (#2920). */
  readonly #beginning: LaterLooks = new Map()
  /**
   * Cards whose finish was refused for uncommitted work, by `goal#card`: the
   * Seat's turn it was last refused on (counted by its re-arms) and on how
   * many turns in a row. What lets the re-arm breaker say the Seat could not
   * commit its work, rather than only that its turns kept ending (#1074).
   */
  readonly #uncommitted = new Map<string, { readonly turn: number; readonly turns: number }>()
  /** Cards, by `goal#card`, whose commit or finish was last refused because their Seat's worktree is on another branch, or is another folder. */
  readonly #strayed = new Set<string>()

  /** A Seat's re-arms inside the last hour: what its re-arm budget is spent against. */
  #spentOf(seat: string): number[] {
    return (this.#rearms.get(seat) ?? []).filter((at) => this.#now() - at < 60 * 60 * 1000)
  }
  /** Told when a round of a run with findings bookkeeping closes: the findings plane's close processing. */
  readonly #closeListeners = new Set<(run: string, round: number) => void | Promise<void>>()
  /** Close processing a listener started, so `idle()` waits for it as it waits for the run queues. */
  readonly #closing = new Map<Promise<void>, string>()
  readonly #phoneDoneEnabled: () => boolean
  /** The closes being processed now, by run and round: never two of one close at once. */
  readonly #processingCloses = new Set<string>()
  /** What a ready rule also needs besides its guards: no open admitted blocker and no pending exception. */
  #findingsGate: ((run: string) => Promise<FindingsGate | null>) | null = null
  /** A later review round's package, read before its Seats open; throws when the delta cannot be read in full. */
  #reviewPackets: ((run: string, round: number, role: string, subjects: readonly FlowSubject[]) => Promise<ReviewPacketPin | null>) | null = null

  constructor(files: ExecutionFiles, team: Team, port: FlowExecutionPort, options: FlowExecutionsOptions = {}) {
    this.#files = files
    this.#team = team
    this.#port = port
    this.#hostSteps = options.hostSteps
    this.#now = options.now ?? now
    this.#phoneDoneEnabled = options.phoneDoneEnabled ?? (() => false)
    this.#facts = options.facts ?? null
    this.#records = options.records ?? null
    this.#lead = options.lead ?? null
    this.#triggered = options.triggered ?? null
    this.#releaseStallMs = options.releaseStallMs ?? RELEASE_STALL_MS
    this.#reopenWaitsMs = options.reopenWaitsMs ?? REOPEN_WAITS_MS
    this.#orderBeginMs = options.orderBeginMs ?? ORDER_BEGIN_MS
    this.#orderSeenMs = options.orderSeenMs ?? ORDER_SEEN_MS
  }

  cleanupReady(): boolean { return !this.#corrupt && !this.#blocked.size }

  /** stop() installs its fence synchronously, before any cancellation can settle. */
  async providerLost(plugin: string): Promise<void> {
    const affected = [...this.#runs.values()].filter(run =>
      (run.state === 'running' || run.state === 'stalled') && !this.#stopRequests.has(run.id) &&
      (run.compiled.pluginSource?.plugin === plugin || policyOf(run).roles.some(role =>
        role.kind === 'job' ? role.job.plugin === plugin : role.kind === 'consent' && role.consent.plugin === plugin)))
    await Promise.all(affected.map(run =>
      this.stop(run.id, 'A plugin used by this Flow stopped or changed. Inspect its effects before starting a new run.', 'desk')))
  }

  /** Fence late releases and pull request looks before cancelling their timers. */
  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    for (const [id, job] of this.#hostJobs) {
      job.abort()
      this.#hostSteps?.consent?.withdraw?.(id)
    }
    if (this.#pullRequestPoll) clearInterval(this.#pullRequestPoll)
    this.#pullRequestPoll = null
    this.#pullRequestWaits.clear()
    for (const controllers of this.#checks.values()) for (const controller of controllers) controller.abort()
    for (const pending of this.#pendingReleases.values()) clearTimeout(pending.timer)
    this.#pendingReleases.clear()
    this.#dropLooks(() => true)
  }

  async idle(): Promise<void> {
    let guard = 0
    do {
      if (++guard > 10_000) throw new Error('FlowExecutions.idle() never quieted down.')
      await this.#queue.idle()
      await Promise.all([...this.#closing.keys(), ...this.#checking.keys()])
    } while (this.#closing.size > 0 || this.#checking.size > 0)
    await this.#queue.idle()
  }

  // ------------------------------------------------------- round closing

  /**
   * Subscribes to round closes of runs with findings bookkeeping. The
   * listener schedules its work and returns; the engine never awaits it
   * inside a run's queue, and opens no round after a close until the close
   * has been recorded (`recordRoundClose`).
   */
  onRoundClosed(listener: (run: string, round: number) => void | Promise<void>): () => void {
    this.#closeListeners.add(listener)
    return () => this.#closeListeners.delete(listener)
  }

  attachFindingsGate(gate: ((run: string) => Promise<FindingsGate | null>) | null): void {
    this.#findingsGate = gate
  }

  attachReviewPackets(packets: ((run: string, round: number, role: string, subjects: readonly FlowSubject[]) => Promise<ReviewPacketPin | null>) | null): void {
    this.#reviewPackets = packets
  }

  #emitClosed(run: string, round: number): void {
    /* One processing of a close at a time: a person's decision advancing the
       run while its close is still being read would otherwise start a second
       one, and the two would race to record it. */
    const key = `${run}\u0000${round}`
    if (this.#processingCloses.has(key)) return
    this.#processingCloses.add(key)
    const settled: Promise<unknown>[] = []
    for (const listener of this.#closeListeners) {
      try {
        const work = listener(run, round)
        if (work) {
          const tracked = Promise.resolve(work).catch(async (error: unknown) => {
            const why = error instanceof Error ? error.message : String(error)
            this.#port.log('a closed round could not be processed', { run, round, error: why })
            // Never a silent wait: the run stops for a person, saying why, and nothing opens after the round.
            await this.#queue.within(run, () => this.#stall(run, `Round ${round} could not be closed: ${why}`)).catch(() => undefined)
          }).finally(() => this.#closing.delete(tracked))
          this.#closing.set(tracked, run)
          settled.push(tracked)
        }
      } catch (error) {
        this.#port.log('a closed round could not be processed', { run, round, error: error instanceof Error ? error.message : String(error) })
      }
    }
    void Promise.all(settled).finally(() => this.#processingCloses.delete(key))
  }

  /** A run as the findings plane reads it when one of its rounds closes. */
  findingRun(id: string): FindingRunSnapshot | null {
    const run = this.#runs.get(id)
    if (!run || run.document.format !== 'agents') return null
    const policy = run.document.flow
    const slots: Record<string, string> = {}
    const testers = new Set<string>()
    const rounds = run.rounds.map((round) => {
      const role = policy.roles.find((one) => one.id === round.role)
      const bindings = role?.kind === 'agent' ? bindingsFor(run, role.id) : []
      for (const [index, card] of round.cards.entries()) {
        const seat = this.#seatForCard(run, card).seat
        if (seat && /test|play/i.test(round.role)) testers.add(String(seat.id))
        if (seat) slots[String(seat.id)] = `${round.role}:${index}:${bindings[index]?.agent.id ?? seat.seat.runtime}`
      }
      return { ...round, reviews: bindings.some(reviewsIn), decided: role?.kind === 'person' }
    })
    const pendingFindings = Object.values(run.findingOps ?? {}).filter((entry) => entry.state === 'prepared').length
    const pinned = Object.fromEntries(Object.entries(run.reviewPackets ?? {}).map(([round, pin]) => [round, pin.pinned]))
    // `?? []`: absent on a packet pinned before repair leads existed; that packet has no lead to show, not a crash reading it back.
    const leads = Object.fromEntries(Object.entries(run.reviewPackets ?? {}).map(([round, pin]) => [round, pin.leads ?? []]))
    const faults = [...new Set((run.vars['plantedFaults'] ?? '').split(/\r?\n/).map(one => one.trim()).filter(Boolean).slice(0, 20))]
    return { faults, testers: [...testers], startedAt: run.startedAt, id: run.id, goal: run.goal, state: run.state, reason: run.reason, findings: run.findings ?? null, rounds, slots, pendingFindings, pinned, leads }
  }

  /**
   * Records a closed round's findings bookkeeping with its close operation
   * finished, in one write, then advances the run from its own queue.
   * Idempotent on the round. `close` is applied here, inside the run's
   * queue, to the run's bookkeeping as it stands now — never to the copy the
   * close read before its awaits — and only the fields a close owns are
   * taken from it: the closed rounds, the idle count, the progress seen, the
   * stop, and the review series (which `close` builds by applying its round's
   * `closeSeries` to the current ones). Everything a person decided while the
   * close was reading — an override, an exception, an extra round, a
   * decision stamp — is kept. Null records nothing but the close itself.
   */
  recordRoundClose(id: string, round: number, close: ((current: FindingRunState) => FindingRunState) | null): Promise<void> {
    return this.#queue.within(id, async () => {
      const run = this.#runs.get(id)
      if (!run?.findings) return
      const key = `close:${round}`
      const operation = run.operations.find((one) => one.key === key)
      if (operation?.state === 'finished') return
      const current = run.findings
      let findings = current
      if (close && !current.closedRounds.includes(round)) {
        const closed = close(current)
        findings = {
          ...current,
          closedRounds: closed.closedRounds,
          idleRounds: closed.idleRounds,
          progress: closed.progress,
          series: closed.series,
          stopped: closed.stopped,
        }
      }
      await this.#put(this.#operation({ ...run, findings }, key, { kind: 'round', state: 'finished', card: null, seat: null }))
      await this.#advance(id)
    })
  }

  /**
   * A person's "Another round": authorizes `count` further rounds (1 to 20,
   * default 1) past a stop this run's findings recorded, then resumes
   * dispatch. `after` is the round the stop named — the same one
   * `#advance`'s stall check compares — so the very next transition it would
   * otherwise block is let through; `count` then widens the round ceiling
   * (`after + count`) so the run does not stop again until that many further
   * rounds have closed. Idempotent while the first of those transitions has
   * not happened yet: a duplicate press with the same count, or a crash
   * before the round actually opens, replays the same authorization rather
   * than spending a second.
   */
  async authorizeExtraRound(id: string, round: number, reason: string, count = 1): Promise<FlowExecution> {
    return this.#queue.within(id, async () => {
      await this.#authorizeExtraRound(id, round, reason, count)
      return this.#projectExecution(this.#get(id))
    })
  }

  async #authorizeExtraRound(id: string, round: number, reason: string, count = 1): Promise<void> {
    let run = this.#get(id)
    if ([...this.#runs.values()].some(next => next.goal === run.goal && next.continues === id)) throw new Error('A newer Run continues this one. Authorize work on that Run instead.')
    if (!run.findings) throw new Error('This run keeps no findings bookkeeping to authorize a round on.')
    if (run.state !== 'running' && run.state !== 'stalled') throw new Error(run.reason ?? 'This flow run is not running.')
    const already = run.findings.extraRound
    // The same authorization again — a retry, or a crash before its round opened — replays it; it spends nothing more.
    // `already.count` is absent on a run authorized before this field existed, which meant one.
    const replay = run.findings.stopped === null && already?.after === round && already.reason === reason && (already.count ?? 1) === count
    if (!replay && (!run.findings.stopped || run.findings.stopped.round !== round)) {
      throw new Error('This run is not stopped at that round any more. Read its status again.')
    }
    if (!replay) {
      if (count > 1 && !run.findings.stopped!.ceiling) {
        throw new Error('Only a round-ceiling stop can be answered with more than one round at a time.')
      }
      // The stop is answered: cleared, so nothing says the run is waiting for a person while its authorized rounds run.
      run = await this.#put({ ...run, findings: { ...run.findings, stopped: null, extraRound: { after: round, reason, count } } })
    }
    run = await this.#put({ ...run, state: 'running', reason: null })
    await this.#advance(id)
  }

  /**
   * A person admits a pending regression or security claim into a series's
   * blocking set, or declines it out of consideration entirely. Only ids
   * still actually pending are touched — a stale id (already decided, or a
   * head that moved the series on) is silently left alone rather than
   * refusing ids that were never a problem, which is what makes a duplicate
   * press of the same decision harmless.
   */
  async recordExceptionDecision(id: string, findings: readonly FindingId[], admit: boolean): Promise<FlowExecution> {
    return this.#queue.within(id, async () => {
      await this.#recordFindingChoices(id, { back: admit ? findings : [], dismiss: admit ? [] : findings })
      return this.#projectExecution(this.#get(id))
    })
  }

  async #recordFindingChoices(id: string, choices: FindingChoices): Promise<void> {
    const run = this.#get(id)
    if (!run.findings) throw new Error('This run keeps no findings bookkeeping to decide.')
    if (this.#continued(run)) throw new Error('A newer Run continues this one.')
    const names = new Set([...choices.back, ...choices.dismiss])
    const back = new Set(choices.back)
    const series = run.findings.series.map(one => ({
      ...one,
      pending: one.pending.filter(pending => !names.has(pending)),
      exceptions: [...one.exceptions, ...one.pending.filter(id => back.has(id))],
    }))
    const result = { ...run, findings: { ...run.findings, series, ...(choices.receipt ? { lastDecision: choices.receipt } : {}) } }
    if (choices.resume && run.findings.stopped?.reason === FINDINGS_PAUSE && !series.some(one => one.pending.length)) {
      const stopped = choices.resume.stopped
      const findings = { ...result.findings, stopped }
      if (run.state === 'stalled' && run.reason === FINDINGS_PAUSE) {
        const { end: _end, ...resumed } = result
        // After a requested round, let routing determine whether the budget applies to its successor.
        const canRoute = !stopped || (stopped.budget && run.rounds.at(-1)?.personRequested !== undefined)
        await this.#put(!canRoute && stopped ? { ...resumed, findings, reason: stopped.reason, end: stopped.budget ? { kind: 'budget', ...stopped.budget } : { kind: 'stalled' } }
          : { ...resumed, findings, state: 'running', reason: null })
      } else {
        await this.#put({ ...result, findings })
      }
    } else {
      await this.#put(result)
    }
    await this.#advance(id)
  }

  /**
   * Records the last `finding/decide` this run actually applied, so a
   * resubmission of the same stamp can be told from a genuinely stale one:
   * applying a decision is what moves the run's own read stamp, so without
   * this a lost answer's retry would always look like a conflicting replay.
   * Idempotent on an identical (stamp, key) pair.
   */
  async recordDecisionStamp(id: string, stamp: string, key: string): Promise<FlowExecution> {
    return this.#queue.within(id, async () => {
      await this.#recordDecisionStamp(id, stamp, key)
      return this.#projectExecution(this.#get(id))
    })
  }

  async #recordDecisionStamp(id: string, stamp: string, key: string): Promise<void> {
    const run = this.#get(id)
    if (!run.findings) throw new Error('This run keeps no findings bookkeeping to decide.')
    if (run.findings.lastDecision?.stamp !== stamp || run.findings.lastDecision.key !== key) {
      await this.#put({ ...run, findings: { ...run.findings, lastDecision: { stamp, key } } })
    }
  }

  /**
   * A person's recorded disagreement: unresolved findings stay unresolved,
   * and nothing here edits a check, CI or review to passing. It is never a
   * merge by itself — the existing person merge action, with its own
   * expected-head precondition, is what actually merges.
   */
  async recordOverride(id: string, override: FindingOverride): Promise<FlowExecution> {
    return this.#queue.within(id, async () => {
      await this.#recordOverride(id, override)
      return this.#projectExecution(this.#get(id))
    })
  }

  async #recordOverride(id: string, override: FindingOverride): Promise<void> {
    const run = this.#get(id)
    if (!run.findings) throw new Error('This run keeps no findings bookkeeping to override.')
    const exact = JSON.stringify(override)
    if (!run.findings.overrides.some((one) => JSON.stringify(one) === exact)) {
      await this.#put({ ...run, findings: { ...run.findings, overrides: [...run.findings.overrides, override] } })
    }
  }

  /**
   * One person decision on a run, whole, inside the run's own queue: the
   * read it was made against is checked and the action applied as one step,
   * so two submissions of the same read cannot both pass the check before
   * either applies. `step` is handed this run's decision actions, each run
   * in the queue already held — it must not ask for this run's queue again
   * (host.ts, "Lock order").
   */
  withDecision<T>(id: string, step: (ops: RunDecisionOps) => Promise<T>): Promise<T> {
    if (!this.#runs.has(id)) return Promise.reject(new Error(`There is no flow run ${id}.`))
    return this.#queue.within(id, () => step({
      authorizeExtraRound: (round, reason, count) => this.#authorizeExtraRound(id, round, reason, count),
      recordFindingChoices: choices => this.#recordFindingChoices(id, choices),
      recordOverride: (override) => this.#recordOverride(id, override),
      recordDecisionStamp: (stamp, key) => this.#recordDecisionStamp(id, stamp, key),
      stop: (why) => this.#stopForDecision(id, why),
    }))
  }

  /**
   * The person's Drop, decided: like "another round," the run's own ceiling
   * stop is answered here — cleared, so nothing goes on saying a person is
   * waited on for a round this same decision just settled. Nothing else
   * about a Drop changes: the run itself stopping is `#finish`'s own job.
   */
  async #stopForDecision(id: string, why: string): Promise<void> {
    const run = this.#get(id)
    if (run.findings?.stopped) await this.#put({ ...run, findings: { ...run.findings, stopped: null } })
    await this.#finish(id, 'stopped', why, { kind: 'stopped', by: 'person' })
  }

  /**
   * A close with no findings plane listening: the round is still counted and
   * the budget still holds, so a desk without the ledger never runs past it.
   */
  async #closeUnwatched(id: string, round: number): Promise<void> {
    const run = this.#get(id)
    const state = run.findings!
    if (state.closedRounds.includes(round)) return
    const closed = automaticRoundsClosed([...state.closedRounds, round], run.rounds)
    const limit = roundLimit(state, run.rounds)
    const decision = decideLoop({
      closed, limit, idle: state.idleRounds, idleLimit: state.budget.withoutProgress, newProgress: true,
      unresolvedRepairs: [], unresolved: 0, reviewComplete: false, freshGuards: false, pendingException: false,
      plain: !this.#reviewsInRound(run, round),
    })
    await this.#put(this.#operation({
      ...run,
      findings: { ...state, closedRounds: [...state.closedRounds, round], idleRounds: decision.idle, stopped: decision.next === 'person'
        ? { round, reason: decision.reason!, ceiling: decision.ceiling, ...(decision.budget ? { budget: decision.budget } : {}) } : null },
    }, `close:${round}`, { kind: 'round', state: 'finished', card: null, seat: null }))
  }

  /** Whether a round of this run is a review series's round: any of its Seats is there to review (`reviewsIn`). */
  #reviewsInRound(run: StoredFlowExecution, n: number): boolean {
    const round = run.rounds.find((one) => one.n === n)
    const role = round && run.document.format === 'agents' ? run.document.flow.roles.find((one) => one.id === round.role) : undefined
    return role?.kind === 'agent' && bindingsFor(run, role.id).some(reviewsIn)
  }

  /** Whether a run opened this card for a person's step: the board marks what it left as the person's own words. */
  personStep(goal: string, intent: Intent): boolean {
    const found = this.#cardOf(goal, intent.id)
    if (!found || found.run.document.format !== 'agents') return false
    return found.run.document.flow.roles.some((one) => one.id === found.round.role && one.kind === 'person')
  }

  /**
   * The open review rounds of a Goal whose several reviewers must not read
   * each other until the round closes: each round's cards and the
   * conversations holding them. Only runs with findings bookkeeping.
   */
  blindRounds(goal: string): readonly { readonly run: string; readonly round: number; readonly cards: readonly number[]; readonly holders: readonly { readonly card: number; readonly runtime: string; readonly sessionId: string }[] }[] {
    // A role that says `blind: false` lets its siblings read each other's finished work; its posting still waits (`embargoedRounds`).
    return this.embargoedRounds(goal).filter((round) => round.blind)
  }

  /**
   * Every open review round with several reviewers, blind or sighted, and
   * every open plain round with several cards whose role says `blind: true`:
   * none of them may post to a forge, and the round's batch is released only
   * once it closes. `blind` is the role's own policy — for a review round
   * true unless it says false.
   */
  embargoedRounds(goal: string): readonly { readonly run: string; readonly round: number; readonly blind: boolean; readonly cards: readonly number[]; readonly holders: readonly { readonly card: number; readonly runtime: string; readonly sessionId: string }[] }[] {
    const out: { run: string; round: number; blind: boolean; cards: readonly number[]; holders: { card: number; runtime: string; sessionId: string }[] }[] = []
    for (const run of this.#runs.values()) {
      if (run.goal !== goal || !run.findings || run.document.format !== 'agents' || (run.state !== 'running' && run.state !== 'stalled')) continue
      for (const round of run.rounds) {
        // A completed review can still wait for its routing evidence after release.
        if (round.state === 'closed' || run.findings.closedRounds.includes(round.n) || round.cards.length < 2) continue
        const role = run.document.flow.roles.find((one) => one.id === round.role)
        if (role?.kind !== 'agent') continue
        const reviews = bindingsFor(run, role.id).some(reviewsIn)
        if (!reviews && role.blind !== true) continue
        const holders = round.cards.flatMap((card) => {
          const seat = this.#seatForCard(run, card).seat
          return seat ? [{ card, runtime: seat.session.runtime, sessionId: seat.session.sessionId }] : []
        })
        out.push({ run: run.id, round: round.n, blind: blindRound(run, round), cards: round.cards, holders })
      }
    }
    return out
  }

  /**
   * Every review series this Goal has had, across every run — unioned by
   * series id (`role@cwd`), never only the latest run's. A finding this Goal
   * still owns can have been raised under an earlier run than the one open
   * now, and "currently blocking" has to mean the same thing for both. Two
   * runs that somehow share one series id are merged the conservative way:
   * a finding either union ever admits or ever leaves pending stays that way.
   */
  seriesOfGoal(goal: string): readonly FindingSeries[] {
    const merged = new Map<string, FindingSeries>()
    for (const run of this.#runs.values()) {
      if (run.goal !== goal || !run.findings) continue
      for (const series of run.findings.series) {
        const before = merged.get(series.id)
        merged.set(series.id, before ? {
          ...series,
          reviewRounds: [...new Set([...before.reviewRounds, ...series.reviewRounds])].sort((a, b) => a - b),
          initial: [...new Set([...before.initial, ...series.initial])],
          exceptions: [...new Set([...before.exceptions, ...series.exceptions])],
          pending: [...new Set([...before.pending, ...series.pending])],
        } : series)
      }
    }
    return [...merged.values()]
  }

  /** Every person override this Goal has recorded, across every run — what a wrap freezes into its receipt. */
  overridesOfGoal(goal: string): readonly FindingOverride[] {
    const out: FindingOverride[] = []
    for (const run of this.#runs.values()) {
      if (run.goal !== goal || !run.findings) continue
      out.push(...run.findings.overrides)
    }
    return out
  }

  /** An unattended Seat's question went unanswered: its run stops for a person, with the reason. */
  async stopForQuestion(runtime: string, sessionId: string, reason: string): Promise<boolean> {
    for (const run of [...this.#runs.values()]) {
      if (run.state !== 'running') continue
      if (!this.#seatingOf(run, runtime, sessionId)) continue
      await this.#queue.within(run.id, async () => {
        // Read again inside the queue: the card is the one this Seat holds now, not when the deadline fired.
        const seating = this.#seatingOf(this.#get(run.id), runtime, sessionId)
        if (seating) await this.#stall(run.id, questionStall(seating.card, reason))
      })
      return true
    }
    return false
  }

  /**
   * A person answered the question an unattended Seat's turn was stopped on.
   * That turn is over, so the answer cannot go into it: the run goes back to
   * running, durably, and the Seat — reopened first, the way a relaunch
   * reopens one — is handed the question and its answer in a turn of its
   * own, with its card, and carries on. `settle` closes the old question,
   * as answered, right before that turn is sent: never after it has begun.
   * False when no run here stopped on this Seat's question, so the answer is
   * not the flow's to deliver. Throws a sentence when it is and cannot be
   * delivered: before `settle`, the question is kept and the run left
   * stopped on it; after, the run stops with the structured answer kept on
   * the run so a person can send it again when its Seat is ready.
   */
  async answerQuestion(
    runtime: string,
    sessionId: string,
    words: { readonly question: string; readonly answer: string },
    settle: () => Promise<void>,
  ): Promise<boolean> {
    for (const run of [...this.#runs.values()]) {
      if (run.state !== 'stalled' || !this.#seatingOf(run, runtime, sessionId)) continue
      return this.#queue.within(run.id, () => this.#answerQuestion(run.id, runtime, sessionId, words, settle))
    }
    return false
  }

  /**
   * A person's "Continue with this answer": the answer `#deliverAnswer` kept
   * when its Seat would not take it, handed to that same Seat again, and the
   * run goes on. The question itself was closed when the answer was first
   * given, so there is nothing to settle. Every refusal leaves the run stopped
   * with the answer still kept, so the action is there to press again.
   */
  async continueAnswer(id: string): Promise<FlowExecution> {
    const run = this.#runs.get(id)
    if (!run) throw new Error(`There is no flow run ${id}.`)
    return this.#queue.within(id, async () => {
      const now = this.#get(id)
      if (this.#continued(now)) throw new Error('A newer Run continues this one. Answer work on that Run instead.')
      const kept = now.keptAnswer
      if (now.state !== 'stalled' || !kept) throw new Error('This run is no longer waiting on that answer.')
      const card = this.#team.stateFor(now.goal).intents.find((one) => one.id === kept.card)
      const seat = this.#port.seatOf(kept.seat)
      if (!card || done(card)) throw new Error(cardFinishedAnswer(kept.card))
      if (!seat || seat.closed) throw new Error(missingAnswerSeat(kept.card, Boolean(seat)))
      const unheld = this.#unheldCard(now, kept.card)
      if (unheld !== null) throw new Error(unheldAnswer(unheld))
      if (this.#port.busy?.(seat)) throw new Error(busyAnswerSeat(kept.card))
      const lookedUp = this.#cardOf(now.goal, card.id)
      const found = lookedUp?.run.id === now.id ? lookedUp : null
      const index = found?.slot ?? -1
      const binding = found ? bindingsFor(now, found.round.role)[found.slot] : undefined
      const round = found?.round
      if (!round || !binding) throw new Error(`Card #${card.id} no longer matches a Seat of its round, so it cannot be handed your answer.`)
      // A trigger's run sends nothing its gate would not, and a Seat is not reopened for an answer the gate would refuse.
      if (now.intake) {
        if (now.intake.dispatchHeld) throw new Error(DISPATCH_HELD)
        const gate = await this.#gateOf(id)
        if (!gate.ok) throw new Error(`Your answer was not sent: ${gate.reason}`)
      }
      await this.#put({ ...now, state: 'running', reason: null })
      // From here the run reads as running, and `#put` has dropped the kept answer: anything below that ends without the Seat hearing it puts both back.
      let stop: string | null = null
      try {
        if (!await this.#sameSeat(id, seat, card.id, round.role, 'answered')) {
          stop = this.#get(id).reason ?? 'The Seat could not be reopened.'
          throw new Error(stop)
        }
        // Reopening can take a while, and a limit reached meanwhile still holds: read the gate again right before the hand-back (#939).
        if (this.#get(id).intake) {
          const gate = await this.#gateOf(id)
          if (!gate.ok) {
            stop = gate.reason
            throw new Error(`Your answer was not sent: ${gate.reason}`)
          }
        }
        await this.#deliverAnswer(id, seat, card.id, round, index, binding, kept)
      } catch (error) {
        // `#deliverAnswer`'s own stop already keeps the answer, with its own words; any other end is put back here.
        const left = this.#get(id)
        if (left.state === 'stopped') throw error
        if (left.state !== 'stalled' || !left.keptAnswer) {
          const why = stop ?? left.reason ?? (error instanceof Error ? error.message : String(error))
          await this.#put({ ...left, state: 'stalled', reason: why, keptAnswer: kept })
        }
        throw error
      }
      await this.#resumeOtherSeats(id, String(seat.id))
      return this.#projectExecution(this.#get(id))
    })
  }

  /**
   * The question was answered in the turn that asked it after all — an
   * answer that landed between its run stopping and its turn being
   * interrupted, or after an interrupt that never took. The run stopped on
   * that question goes back to running; the turn carries on with the answer.
   */
  async answeredInTurn(runtime: string, sessionId: string): Promise<void> {
    for (const run of [...this.#runs.values()]) {
      if (run.state !== 'stalled' || !this.#seatingOf(run, runtime, sessionId)) continue
      await this.#queue.within(run.id, async () => {
        const now = this.#get(run.id)
        if (this.#continued(now)) return
        const seating = this.#seatingOf(now, runtime, sessionId)
        if (seating && now.state === 'stalled' && now.reason === questionStall(seating.card, QUESTION_STOP)) {
          await this.#put({ ...now, state: 'running', reason: null })
          await this.#resumeOtherSeats(run.id, seating.seat)
        }
      })
      return
    }
  }

  async #answerQuestion(
    id: string,
    runtime: string,
    sessionId: string,
    words: { readonly question: string; readonly answer: string },
    settle: () => Promise<void>,
  ): Promise<boolean> {
    if (this.#continued(this.#get(id))) throw new Error('A newer Run continues this one. Answer work on that Run instead.')
    const stopped = (): boolean => {
      const run = this.#get(id)
      const seating = this.#seatingOf(run, runtime, sessionId)
      return seating !== null && run.state === 'stalled' && run.reason === questionStall(seating.card, QUESTION_STOP)
    }
    if (!stopped()) return false
    if (this.#get(id).stepProject && !await this.#providersCurrent(this.#get(id))) throw new StopPending()
    // A trigger's run sends nothing its gate would not: read before anything is decided below.
    const intake = this.#get(id).intake
    if (intake) {
      if (intake.dispatchHeld) throw new Error(DISPATCH_HELD)
      const gate = await this.#gateOf(id)
      if (!gate.ok) throw new Error(`Your answer was not sent: ${gate.reason}`)
      if (!stopped()) return false
    }
    /* Read again here, after the gate's await. What is carried past the
       awaits below — the Seat, its round and its binding — is safe to carry:
       only this run's queue writes this run, and it is held throughout; the
       run itself is always read afresh. */
    const run = this.#get(id)
    const seating = this.#seatingOf(run, runtime, sessionId)!
    const card = this.#team.stateFor(run.goal).intents.find((one) => one.id === seating.card)
    if (!card || done(card)) throw new Error(cardFinishedAnswer(seating.card))
    const seat = this.#port.seatOf(seating.seat!)
    if (!seat || seat.closed) {
      throw new Error(missingAnswerSeat(card.id, Boolean(seat)))
    }
    // A turn still ending — the one the question stopped, or one begun since — is never sent into: the answer waits for it.
    if (this.#port.busy?.(seat)) throw new Error(busyAnswerSeat(card.id))
    const lookedUp = this.#cardOf(run.goal, card.id)
    const found = lookedUp?.run.id === run.id ? lookedUp : null
    const index = found?.slot ?? -1
    const binding = found ? bindingsFor(run, found.round.role)[found.slot] : undefined
    const round = found?.round
    if (!round || !binding) throw new Error(`Card #${card.id} no longer matches a Seat of its round, so it cannot be handed your answer.`)
    const stall = questionStall(card.id, QUESTION_STOP)
    // Durable before the Seat hears anything, and before the person is told it was sent.
    await this.#put({ ...run, state: 'running', reason: null })
    if (!await this.#sameSeat(id, seat, card.id, round.role, 'answered')) throw new Error(this.#get(id).reason ?? 'The Seat could not be reopened.')
    /* Reopening can take a while — a runtime starting that was not up — and
       the gate was read before it began. A limit reached meanwhile still
       holds: read it again right before the hand-back (#939). One that
       lifts on its own leaves the run stopped on the question, still
       answerable; any other stops the run with its reason. */
    if (this.#get(id).intake) {
      const again = await this.#gateOf(id)
      if (!again.ok) {
        await this.#put({ ...this.#get(id), state: 'stalled', reason: again.transient ? stall : again.reason })
        throw new Error(`Your answer was not sent: ${again.reason}`)
      }
    }
    // The old question closes as answered before the turn that carries the answer begins.
    await settle()
    await this.#deliverAnswer(id, seat, card.id, round, index, binding, { card: card.id, seat: String(seat.id), ...words, at: this.#now() })
    await this.#resumeOtherSeats(id, String(seat.id))
    return true
  }

  /**
   * The stop on a question dropped every other Seat's later look, and whatever
   * ended while the Run was stopped was not acted on: each open card is looked
   * at again once the Run goes on (#2956). The answer is already delivered, so
   * a failure here is never reported as the answer's.
   */
  async #resumeOtherSeats(id: string, answeredSeat: string | null): Promise<void> {
    for (const operation of this.#openCardSeatings(id)) {
      if (operation.seat === answeredSeat) continue
      try {
        await this.#keepMoving(id, operation, 'turn-ended')
      } catch (error) {
        this.#port.log('a Seat could not be looked at again after an answer', {
          run: id, card: operation.card, error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  async #deliverAnswer(
    id: string, seat: SeatRecord, card: number, round: FlowRoundState, index: number,
    binding: FlowBinding, answer: { readonly card: number; readonly seat: string; readonly question: string; readonly answer: string; readonly at: number },
  ): Promise<void> {
    const prefix = `turn:${round.n}:${index}:answer:`
    const lead = [
      'The person has answered the question you asked. Your turn had already been stopped while it waited, so their answer comes to you here.',
      `You asked: ${answer.question}`,
      `Their answer: ${answer.answer}`,
      'Carry on from where you were, with that answer.',
    ].join('\n\n')
    let why: string | null = null
    // Past every suffix this answer's prefix has ever used — a `prepared` attempt is removed, so counting what is left would hand a later attempt a key already on record.
    const used = [...this.#get(id).operations.map((one) => one.key), ...Object.keys(this.#get(id).operationTimes)]
      .filter((one) => one.startsWith(prefix)).map((one) => Number(one.slice(prefix.length))).filter(Number.isInteger)
    const firstAttempt = Math.max(0, ...used) + 1
    for (let attempt = 0; attempt < 2; attempt++) {
      const key = `${prefix}${firstAttempt + attempt}`
      const refused = await this.#handOver(id, key, seat, card, binding, lead)
      const left = this.#get(id)
      if (left.state === 'stopped') throw new StopPending()
      const prepared = left.operations.find((one) => one.key === key)?.state === 'prepared'
      if (refused === null && !prepared) {
        const { keptAnswer: _kept, ...withoutKeptAnswer } = left
        await this.#put({ ...withoutKeptAnswer, state: 'running', reason: null })
        return
      }
      why = refused ?? 'it started another turn first'
      await this.#put({ ...left, operations: left.operations.filter((one) => one.key !== key || one.state !== 'prepared') })
    }
    const left = this.#get(id)
    await this.#put({ ...left, state: 'stalled', keptAnswer: { ...answer, canContinue: true, refusal: null },
      reason: `Card #${card}: your answer could not be handed to its Seat after two attempts: ${why}. It is kept on this run.` })
    throw new Error(`Your answer could not be handed to the Seat for card #${card}: ${why}. It is kept on the run.`)
  }

  /** The latest seating of this conversation on a run, preferring one whose card is still open. */
  #seatingOf(run: StoredFlowExecution, runtime: string, sessionId: string): (FlowOperation & { readonly card: number }) | null {
    const board = run.goal ? this.#team.stateFor(run.goal).intents : []
    const mine = run.operations.filter((one): one is FlowOperation & { readonly card: number } => {
      if (one.kind !== 'seat' || !one.seat || one.card === null) return false
      const record = this.#port.seatOf(one.seat)
      return record?.session.runtime === runtime && record.session.sessionId === sessionId
    })
    return mine.filter((one) => !done(board.find((card) => card.id === one.card))).at(-1) ?? mine.at(-1) ?? null
  }

  /** Carry accepted additions forward before this Run can open another round. */
  withPersonSteer(runtime: string, sessionId: string, input: readonly UserContent[], steer: (joinOnly?: boolean) => Promise<void>): Promise<void> {
    const words = input.flatMap(part => part.type === 'text' ? [part.text.slice(part.deskContext?.prefixLength ?? 0)] : [])
      .filter(part => part.trim()).join('\n')
    if (!words) return steer()
    for (const run of this.#runs.values()) {
      if ((run.state !== 'running' && run.state !== 'stalled') || run.document.format !== 'agents' || !this.#team.hasRoom(run.goal)) continue
      const seating = this.#seatingOf(run, runtime, sessionId)
      if (!seating?.seat) continue
      const seat = this.#port.seatOf(seating.seat)
      if (seat?.closed !== null) continue
      const round = run.rounds.find(one => one.cards.includes(seating.card))
      const claim = this.#team.stateFor(run.goal).intents.find(one => one.id === seating.card)?.claim
      if (!round || round.state === 'closed' || claim?.runtime !== runtime || claim.sessionId !== sessionId) continue
      const turn = this.#port.lastTurn?.(seat)
      return this.#queue.within(run.id, async () => {
        if (this.#port.lastTurn?.(seat) !== turn) throw new Error('The turn ended before it could take the message.')
        await steer(true)
        const current = this.#get(run.id)
        if (current.state !== 'running' && current.state !== 'stalled') return
        // Do not split a surrogate pair at the excerpt boundary.
        const text = words.length <= PERSON_ADDITION_LIMIT ? words :
          words.slice(0, PERSON_ADDITION_LIMIT - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…'
        const entries = [...additionsFor(current, round.role), { round: round.n, text }]
        while (entries.map(entry => entry.text).join('\n\n').length > ROLE_ADDITIONS_LIMIT) entries.shift()
        try {
          await this.#put({ ...current, personAdditions: { ...current.personAdditions, [round.role]: entries } })
        } catch (error) {
          throw new Error('The seat received your message, but the desk could not save it for later cards.', { cause: error })
        }
      })
    }
    return steer()
  }

  /**
   * Whether a conversation is a Seat of an unattended running run:
   * nobody is here for its questions, so they wait only as long as this
   * machine says. An attended run's Seat waits for the person's answer.
   */
  unattended(runtime: string, sessionId: string): boolean {
    return [...this.#runs.values()].some((run) => run.state === 'running' && (run.attended === false || run.intake !== undefined) && run.operations.some((one) => {
      if (one.kind !== 'seat' || !one.seat) return false
      const record = this.#port.seatOf(one.seat)
      return record !== null && record.closed === null && record.session.runtime === runtime && record.session.sessionId === sessionId
    }))
  }

  /** Whether a live v2 flow run still governs this conversation. */
  seated(runtime: string, sessionId: string): boolean {
    return [...this.#runs.values()].some((run) => {
      if (run.state !== 'running' && run.state !== 'stalled') return false
      const seating = this.#seatingOf(run, runtime, sessionId)
      return seating?.seat !== null && seating?.seat !== undefined && this.#port.seatOf(seating.seat)?.closed === null
    })
  }

  /**
   * The Flow seat a conversation holds on a running run, and what its role
   * lets it ask with `ask_agent` — the gate the consult engine reads before
   * anything opens. Null for a conversation no running run seats; `ask` is
   * null for a seat whose role says nothing about asking.
   */
  askingSeat(runtime: string, sessionId: string): {
    readonly run: string
    readonly goal: string
    readonly seat: string
    readonly ask: FlowAsk | null
    readonly trigger: boolean
    readonly used: number
  } | null {
    for (const run of this.#runs.values()) {
      if (run.state !== 'running') continue
      const seating = this.#seatingOf(run, runtime, sessionId)
      if (!seating?.seat || this.#port.seatOf(seating.seat)?.closed !== null) continue
      const roleId = this.#port.seatOf(seating.seat)?.role ??
        (run.rounds.find((one) => one.seats.includes(seating.seat!)) ?? run.rounds.find((one) => one.cards.includes(seating.card)))?.role
      const role = roleId && run.document.format === 'agents' ? run.document.flow.roles.find((one) => one.id === roleId) : undefined
      return {
        run: run.id, goal: run.goal, seat: seating.seat,
        ask: role?.kind === 'agent' && role.ask ? role.ask : null,
        trigger: run.intake !== undefined,
        used: run.asks?.[seating.seat] ?? 0,
      }
    }
    return null
  }

  /**
   * Spends one of a seat's asks on its run, durably, before the consult opens:
   * the count lives on the run so a restarted desk keeps it. Answers which ask
   * this is (1-based), or null when the seat has none left or the run is no
   * longer running.
   */
  async spendAsk(runId: string, seat: string, times: number): Promise<number | null> {
    return this.#queue.within(runId, async () => {
      const run = this.#runs.get(runId)
      if (!run || run.state !== 'running') return null
      const used = run.asks?.[seat] ?? 0
      if (used >= times) return null
      await this.#put({ ...run, asks: { ...run.asks, [seat]: used + 1 } })
      return used + 1
    })
  }

  /**
   * Whether a seat about to open on this Goal for this role is offered
   * `ask_agent`: a running run on the Goal whose role says `ask:`. Only the
   * list is decided here; the call is checked again when it is made.
   */
  offersAsk(goal: string, roleId: string | null): boolean {
    if (roleId === null) return false
    for (const run of this.#runs.values()) {
      if (run.state !== 'running' || run.goal !== goal || run.document.format !== 'agents') continue
      const role = run.document.flow.roles.find((one) => one.id === roleId)
      if (role?.kind === 'agent' && role.ask) return true
    }
    return false
  }

  /** Whether a run is still running — the consult engine's "the caller's run ended" race. */
  running(runId: string): boolean {
    return this.#runs.get(runId)?.state === 'running'
  }

  // ------------------------------------------------------------- reading

  runs(goal?: string): FlowExecution[] {
    return [...this.#runs.values()]
      .filter((run) => goal === undefined || run.goal === goal)
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((run) => this.#projectExecution(run))
  }

  stored(id: string): StoredFlowExecution | null {
    return this.#runs.get(id) ?? null
  }

  phoneDoneRuns(): FlowExecution[] {
    return [...this.#runs.values()].filter(run => run.phoneDonePending).map(projectExecution)
  }

  /** Clear this ending once, in the same queue that writes the run. */
  takePhoneDone(id: string, at: number): Promise<boolean> {
    return this.#queue.within(id, async () => {
      const run = this.#runs.get(id)
      if (this.#disposed || !run?.phoneDonePending || run.currentEndedAt !== at) return false
      const { phoneDonePending: _pending, ...kept } = run
      await this.#files.save(kept)
      this.#runs.set(id, kept)
      return true
    })
  }

  owns(goal: string): boolean {
    return [...this.#runs.values()].some((run) => run.goal === goal)
  }

  /** Why a new run may not start, or open a round on this Goal; null when it may. */
  refusal(goal?: string): string | null {
    if (this.#corrupt) return this.#corrupt
    return goal === undefined ? null : this.#blocked.get(goal) ?? null
  }

  #cardOf(goal: string, card: number): FlowCard | null {
    for (const run of this.#runs.values()) {
      if (run.goal !== goal) continue
      const round = run.rounds.find((one) => one.cards.includes(card))
      if (round) return { run, round, slot: round.cards.indexOf(card) }
    }
    const intent = this.#team.stateFor(goal).intents.find((one) => one.id === card)
    const dispatch = cardDispatch(intent?.dispatch)
    if (!dispatch) return null
    const run = this.#runs.get(dispatch.run)
    if (!run || run.goal !== goal) return null
    const round = run.rounds.find((one) => one.n === dispatch.round && !one.cards.includes(card))
    return round ? { run, round, slot: dispatch.slot } : null
  }

  #runOfCard(goal: string, card: number): StoredFlowExecution | null {
    return this.#cardOf(goal, card)?.run ?? null
  }

  /**
   * A board card can arrive before its round journal. Resolve its dispatch in
   * that window so callers can route it to the run.
   */
  ownsCard(goal: string, card: number): StoredFlowExecution | null {
    return this.#runOfCard(goal, card)
  }

  async pullRequestsForCard(goal: string, card: number): Promise<NonNullable<HostResult<'flow/person-card'>>['pullRequests']> {
    const found = this.#cardOf(goal, card)
    if (!found || !this.#facts || found.round.evidence.length === 0) return []
    // These IDs opened this round. A later look can move the PR to another head,
    // but it cannot change what the person was asked to decide.
    const pullRequests = new Map<string, NonNullable<HostResult<'flow/person-card'>>['pullRequests'][number]>()
    const selected = new Set(found.round.evidence)
    for (const { record } of await this.#facts(goal)) {
      if (!selected.has(record.id) || record.restored || record.fact.kind !== 'pr') continue
      const { number, url, head } = record.fact
      pullRequests.set(JSON.stringify([number, url, head]), { number, url, revision: head })
    }
    return [...pullRequests.values()]
  }

  /** The Seat bound to a card, from the run's own journal. */
  #seatForCard(run: StoredFlowExecution, card: number): { readonly operation: FlowOperation | null; readonly seat: SeatRecord | null } {
    const operation = run.operations.find((one) => one.kind === 'seat' && one.card === card) ?? null
    return { operation, seat: operation?.seat ? this.#port.seatOf(operation.seat) : null }
  }

  /** Only the run's merge grant for its frozen PR and reviewed head can skip a question. */
  isGuardedMergeStep(goal: string, card: number): boolean {
    const found = this.#cardOf(goal, card)
    if (!found || found.run.document.format !== 'agents') return false
    return bindingsFor(found.run, found.round.role)[found.slot]?.grant === 'merge'
  }

  /** Journal-only authority; never performs a forge read while the gateway owns its queue. */
  async mergeAuthority(goal: string, card: number, target: { readonly repository: string; readonly number: number; readonly head: string }): Promise<ReviewTargetBinding | null> {
    const found = this.#cardOf(goal, card)
    if (!found || found.run.state !== 'running' || !this.isMergeStep(goal, card, target) || !this.#facts) return null
    const { run, round } = found
    const frozen = run.target
    if (frozen?.kind !== 'pull-request' || frozen.reviewBound === false || !frozen.repository || !frozen.baseRef || !frozen.base || !frozen.head || !frozen.pr ||
        frozen.repository !== target.repository || frozen.pr !== target.number || frozen.head !== target.head) return null
    const binding: ReviewTargetBinding = { repository: frozen.repository, number: frozen.pr, head: frozen.head, baseRef: frozen.baseRef, baseTip: frozen.base }
    const cause = /^after:(\d+):(.+)$/.exec(round.cause)
    const previous = cause && run.rounds.find(one => one.n === Number(cause[1]))
    const rule = cause && policyOf(run).rules.find(one => one.id === cause[2] && one.then.role === round.role && one.on === previous?.role)
    const answers = rule?.when?.evidence?.flatMap(one => 'review' in one ? [one.review] : []) ?? []
    if (!previous || !rule || answers.length === 0) return null
    const facts = await this.#facts(goal)
    const current = this.#cardOf(goal, card)
    if (!current || current.run !== run || current.round !== round || current.run.state !== 'running' || !this.isMergeStep(goal, card, target)) return null
    if (round.evidence.some(id => facts.filter(one => one.record.id === id && !one.record.restored && one.freshness.state === 'fresh').length !== 1)) return null
    const selected = facts.filter(one => round.evidence.includes(one.record.id) && one.record.fact.kind === 'review')
    if (selected.length === 0 || answers.some(answer => !selected.some(one => one.record.fact.kind === 'review' && one.record.fact.verdict === answer))) return null
    if (this.#answerable(run, previous).some(seat => !selected.some(one => one.record.fact.kind === 'review' && one.record.fact.by === seat))) return null
    for (const view of selected) {
      const fact = view.record.fact
      if (fact.kind !== 'review' || view.record.restored || view.freshness.state !== 'fresh' || !answers.includes(fact.verdict) ||
          !fact.reviewTarget || fact.reviewTarget.repository !== binding.repository || fact.reviewTarget.number !== binding.number ||
          fact.reviewTarget.head !== binding.head || fact.reviewTarget.baseRef !== binding.baseRef || fact.reviewTarget.baseTip !== binding.baseTip) return null
      const latest = facts.filter(one => one.record.fact.kind === 'review' && one.record.fact.by === fact.by && one.record.fact.at === fact.at).at(-1)
      if (latest !== view) return null
    }
    return binding
  }

  isMergeStep(goal: string, card: number, target: { readonly number: number; readonly head: string }): boolean {
    const found = this.#cardOf(goal, card)
    if (!found || found.run.state !== 'running' || found.run.document.format !== 'agents') return false
    const binding = bindingsFor(found.run, found.round.role)[found.slot]
    return binding?.grant === 'merge' && found.run.target?.pr === target.number && found.run.target.head === target.head
  }

  /** Which conversation may take this card, or null for a card no v2 run bound. */
  bindingOf(goal: string, card: number): { readonly session: SeatRecord['session'] | null; readonly opening: boolean } | null {
    const found = this.#cardOf(goal, card)
    if (!found) return null
    const { run, round } = found
    const role = run.document.format === 'agents' ? run.document.flow.roles.find((one) => one.id === round.role) : undefined
    if (role?.kind !== 'agent') return null
    const { operation, seat } = this.#seatForCard(run, card)
    return { session: seat?.session ?? null, opening: operation?.state === 'started' && !operation.seat }
  }

  roundClosed(run: string, round: number): boolean {
    return this.#runs.get(run)?.rounds.find((one) => one.n === round)?.state === 'closed'
  }

  refuseOutcome(goal: string, intent: Intent, outcome: string | null): string | null {
    const found = this.#cardOf(goal, intent.id)
    const run = found?.run
    if (!run || run.document.format !== 'agents') return null
    const { round, slot } = found
    const role = run.document.flow.roles.find((one) => one.id === round.role)
    let answers: readonly string[] = []
    if (role?.kind === 'agent') {
      const declared = bindingsFor(run, role.id)[slot]?.agent.answers ?? []
      answers = roleAnswers(policyOf(run), role.id, declared)
    } else if (role?.kind === 'person') answers = role.outcomes
    if (answers.length === 0) return null
    if (outcome === null) return `Refused: #${intent.id} belongs to a flow, so it needs an outcome — one of ${answers.join(', ')}.`
    if (!answers.includes(outcome)) return `Refused: "${outcome}" is not an answer this step accepts. It accepts ${answers.join(', ')}. Nothing was recorded.`
    return null
  }

  async verifyAttemptAnswer(goal: string, intent: Intent, outcome: string): Promise<string | null> {
    const id = this.#cardOf(goal, intent.id)?.run.id
    if (!id) return 'This step is no longer waiting for an answer.'
    // The card can reach the Board while its round is still opening.
    return this.#queue.within(id, async () => {
      const found = this.#cardOf(goal, intent.id)
      if (!found || found.run.id !== id || found.run.state !== 'running' || found.round.state !== 'running') {
        return 'This step is no longer waiting for an answer.'
      }
      const { run, round } = found
      const role = policyOf(run).roles.find(one => one.id === round.role)
      if (role?.kind !== 'person' || !role.unchanged) return 'This step has no unchanged answer.'
      const facts = await this.#facts?.(goal) ?? []
      const recorded = facts.some(({ record }) => this.#personPicked(record, round.n, intent.id))
      if (outcome === 'merged' && recorded) return 'Finish recording the selected attempt in the app.'
      const personPick = recorded || isPersonReviewStep(policyOf(run), role.id) ? intent.id : undefined
      const picked = outcome === 'merged'
        ? await this.#pickedSubject(run, round, intent.dependsOn, facts)
        : await this.#unchangedPick(run, round, intent.dependsOn, facts, personPick)
      if (this.#stopRequests.has(id)) return 'This step is no longer waiting for an answer.'
      if (typeof picked === 'string') return picked
      return outcome === 'merged' && !unchangedRefusal(goal, picked, facts) ? 'This attempt made no changes. Accept its answer instead.' : null
    })
  }

  #personPicked(record: EvidenceRecord, round: number, card: number): boolean {
    return record.round === round && record.card?.id === card && record.fact.kind === 'review' && record.fact.by === PERSON_REVIEWER_ID && !record.restored
  }

  #recordedPick(
    round: FlowRoundState,
    facts: readonly EvidenceView[],
    personPick?: number,
  ): { readonly at: string; readonly checkout: NonNullable<EvidenceRecord['checkout']>; readonly verdict: string } | string {
    const picks = facts.filter(({ record }) => !record.restored && record.fact.kind === 'review' &&
      (personPick === undefined ? round.evidence.includes(record.id) : this.#personPicked(record, round.n, personPick)))
    const pick = picks[0]?.record
    if (pick?.fact.kind !== 'review' || !pick.checkout) return 'Choose an attempt before accepting its answer.'
    const { fact, checkout } = pick
    if (picks.some(({ record }) => record.fact.kind !== 'review' || record.fact.at !== fact.at ||
      record.checkout?.cwd !== checkout.cwd || record.checkout?.branch !== checkout.branch)) {
      return 'The recorded reviews do not name one attempt.'
    }
    return { at: fact.at, checkout, verdict: fact.verdict }
  }

  async #pickedSubject(
    run: StoredFlowExecution,
    round: FlowRoundState,
    dependsOn: readonly number[],
    facts: readonly EvidenceView[],
    personPick?: number,
  ): Promise<FlowSubject | string> {
    const pick = this.#recordedPick(round, facts, personPick)
    if (typeof pick === 'string') return pick
    const role = policyOf(run).roles.find(one => one.id === round.role)
    if (personPick !== undefined && (role?.kind !== 'person' || pick.verdict !== role.unchanged)) return 'A different answer is already recorded for this step.'
    const checkoutMatches = (checkout: FlowSubject['checkout'] | undefined) =>
      checkout?.cwd === pick.checkout.cwd && checkout.branch === pick.checkout.branch
    const closure = await this.#closure(run, dependsOn)
    const matching = closure.subjects.filter(one => checkoutMatches(one.checkout) && one.at === pick.at)
    const subject = matching.length === 1 ? matching[0] : undefined
    if (!subject) {
      if (closure.unsettled.some(one => checkoutMatches(one.checkout) && one.dirty)) {
        return 'The picked attempt has uncommitted or untracked changes.'
      }
      return 'The picked attempt’s revision or checkout changed. The desk cannot confirm it made no changes.'
    }
    return subject
  }

  async #unchangedPick(
    run: StoredFlowExecution,
    round: FlowRoundState,
    dependsOn: readonly number[],
    facts: readonly EvidenceView[],
    personPick?: number,
  ): Promise<FlowSubject | string> {
    const subject = await this.#pickedSubject(run, round, dependsOn, facts, personPick)
    if (typeof subject === 'string') return subject
    const why = unchangedRefusal(run.goal, subject, facts)
    if (why) return why
    const head = await this.#port.headOf(subject.checkout.cwd, subject.checkout.branch)
    if (head.dirty || head.dirtyPaths?.length) return 'The picked attempt has uncommitted or untracked changes.'
    if (head.at !== subject.at || (head.branch !== undefined && head.branch !== subject.checkout.branch) || head.dirtyPaths?.length !== 0) {
      return 'The desk could not confirm the picked attempt is still at a clean revision.'
    }
    return subject
  }

  /** Whether a card is a writer, whose head is a subject: its binding may change files, and its Agent does not judge. */
  #writer(run: StoredFlowExecution, card: number): boolean {
    const found = this.#cardOf(run.goal, card)
    if (!found || found.run.id !== run.id || run.document.format !== 'agents') return false
    const { round } = found
    const role = run.document.flow.roles.find((one) => one.id === round.role)
    if (role?.kind !== 'agent') return false
    const binding = bindingsFor(run, role.id)[found.slot]
    // A card that judges is never judged: a reviewer's own checkout is not a
    // subject whatever its grant, exactly as `reviewBinding` offers it only
    // what it depends on.
    return binding !== undefined && writes(binding)
  }

  /**
   * The dependency walk every evidence question starts from (the invariant
   * at `FlowSubject` in `flow-evidence.ts`): from `start` back along
   * `dependsOn` to the nearest round whose cards may change files, each such
   * card's head read now, never trusted from when its Seat opened. Every
   * card the walk crossed is returned too — those are the cards whose facts
   * may speak for the subjects. Bounded, so a corrupt or cyclic `dependsOn`
   * cannot loop. An explicit person review may read a completed writer's
   * named branch while the shared checkout is on the merge destination.
   */
  async #closure(run: StoredFlowExecution, start: readonly number[], personReview = false): Promise<FlowClosure> {
    const board = this.#team.stateFor(run.goal)
    const crossed = new Set<number>()
    let frontier = [...new Set(start)]
    for (let hop = 0; hop < 50 && frontier.length > 0; hop += 1) {
      for (const card of frontier) crossed.add(card)
      const writers = frontier.filter((card) => this.#writer(run, card))
      if (writers.length > 0) return { ...(await this.#heads(run, writers, personReview)), cards: [...crossed] }
      const next = new Set<number>()
      for (const card of frontier) {
        for (const dep of board.intents.find((one) => one.id === card)?.dependsOn ?? []) if (!crossed.has(dep)) next.add(dep)
      }
      frontier = [...next]
    }
    // A review-first run has no author Seat. Its PR is still a subject, observed by the host.
    const reviewCard = [...crossed].filter((card) => this.requiresReview(run.goal, card)).sort((a, b) => a - b)[0]
    return reviewCard !== undefined ? { ...(await this.#externalReview(run, reviewCard)), cards: [...crossed] }
      : { subjects: [], unsettled: [], cards: [...crossed] }
  }

  #targetPr(run: StoredFlowExecution): number | null {
    return run.target?.pr ?? (/^[1-9]\d*$/.test(run.vars['pr'] ?? '') ? Number(run.vars['pr']) : null)
  }

  async #externalReview(run: StoredFlowExecution, card: number): Promise<Omit<FlowClosure, 'cards'>> {
    const frozenTarget = run.target?.kind === 'pull-request' && run.target.reviewBound !== false
      ? observedReviewTarget({ repository: run.target.repository, number: run.target.pr, head: run.target.head, baseRef: run.target.baseRef, baseTip: run.target.base }) : null
    const intent = this.#team.stateFor(run.goal).intents.find((one) => one.id === card)
    // A working-tree snapshot has no committed candidate. A PR binding
    // cannot turn it into a review of that PR's head, even after it is clean.
    if (intent && run.target?.kind === 'working-diff') {
      const why = 'This Run reviews the working tree, not a committed revision. A pull request cannot supply its review candidate.'
      await this.#team.reviewAvailability(run.goal, card, why)
      await this.#team.flush()
      return { subjects: [], unsettled: [], refusal: why }
    }
    if (!intent || !this.#port.reviewTarget) return { subjects: [], unsettled: [] }
    const { seat } = this.#seatForCard(run, card)
    const pinned = run.target?.head ?? null
    // A frozen branch/diff is its own subject. A frozen PR may be observed
    // for freshness, but neither card text nor a later binding can replace it.
    const target = pinned && run.target?.pr === null ? { at: pinned, number: null }
      : await this.#port.reviewTarget(run.goal, pinned ? { id: intent.id, title: '', detail: null } : intent, this.#targetPr(run), seat?.checkout)
    if ('why' in target) {
      const why = frozenTarget ? `${target.why} ${reviewTargetDiagnostic(frozenTarget, undefined, 'verified open pull request')}` : target.why
      await this.#team.reviewAvailability(run.goal, card, why)
      await this.#team.flush()
      return { subjects: [], unsettled: [], refusal: why }
    }
    if (!seat) return { subjects: [], unsettled: [], refusal: 'This review’s checkout is not available yet. Ask for candidates after its Seat opens.' }
    const head = await this.#port.headOf(seat.checkout.cwd, seat.checkout.branch)
    const team = this.#team.stateFor(run.goal)
    const comparisonRoot = team.cwd ?? team.root
    const label = target.number === null ? 'This review' : `Pull request #${target.number}`
    const frozen = run.target?.kind === 'pull-request' ? run.target : null
    const wantsBinding = !!frozen && frozen.reviewBound !== false && !!frozen.repository && !!frozen.baseRef && !!frozen.base
    const binding = wantsBinding && 'reviewTarget' in target ? target.reviewTarget : undefined
    const changedBinding = frozenTarget && binding && (frozenTarget.repository !== binding.repository || frozenTarget.number !== binding.number || frozenTarget.head !== binding.head || frozenTarget.baseRef !== binding.baseRef || frozenTarget.baseTip !== binding.baseTip)
    const why = changedBinding ? reviewTargetDiagnostic(frozenTarget, binding)
      : pinned && target.at !== pinned ? `${label} moved from the commit this Run reviews. Start a new review at its current head.`
      : head.at !== target.at ? `${label} moved or its review checkout is not at ${target.at.slice(0, 12)}. Start a new review at its current head.`
      : head.dirty ? `${label}'s review checkout has uncommitted changes.`
      : wantsBinding && !binding ? frozenTarget ? reviewTargetDiagnostic(frozenTarget, undefined, 'pull request read') : `${label}'s target could not be verified. Start a fresh review.`
      : wantsBinding && frozen && (!binding || frozen.repository !== binding.repository || frozen.pr !== binding.number || frozen.head !== binding.head || frozen.baseRef !== binding.baseRef || frozen.base !== binding.baseTip)
        ? `${label}'s target changed or was not recorded. Start a fresh review.`
      : binding && !await this.#port.hasReviewCommit?.(seat.checkout.cwd, binding.baseTip)
        ? `${label}'s destination commit is not available in its review checkout. Fetch it and start a fresh review.`
      : binding && (!await this.#port.hasReviewCommit?.(comparisonRoot, binding.baseTip) || !await this.#port.hasReviewCommit?.(comparisonRoot, binding.head))
        ? `${label}'s comparison commits are not available in the Team's project. Fetch them and start a fresh review.` : null
    await this.#team.reviewAvailability(run.goal, card, why)
    await this.#team.flush()
    if (why) return { subjects: [], unsettled: [{ card, why }], refusal: why }
    const round = run.rounds.find((one) => one.cards.includes(card))!
    return { subjects: [{ card, round: round.n, checkout: seat.checkout, at: target.at, ...(binding ? { reviewTarget: binding } : {}) }], unsettled: [] }
  }

  async #heads(run: StoredFlowExecution, cards: readonly number[], personReview = false): Promise<Omit<FlowClosure, 'cards'>> {
    const subjects: FlowSubject[] = []
    const unsettled: FlowClosure['unsettled'][number][] = []
    for (const card of cards) {
      const found = this.#cardOf(run.goal, card)
      const round = found?.run.id === run.id ? found.round : null
      if (!round) {
        unsettled.push({ card, why: 'its round can no longer be read' })
        continue
      }
      const { seat } = this.#seatForCard(run, card)
      if (!seat) {
        unsettled.push({ card, why: 'its Seat can no longer be read' })
        continue
      }
      const head = await this.#port.headOf(seat.checkout.cwd, seat.checkout.branch)
      const stopped = this.#team.stateFor(run.goal).intents.find((one) => one.id === card)?.untilBranch
      if (!head.at) unsettled.push({ card, why: 'its checkout has no commit to judge', checkout: seat.checkout })
      else if (stopped !== undefined && head.branch !== undefined && head.branch !== stopped) {
        // A person must leave a shared writer checkout to select the merge
        // destination. Keep offering that completed attempt's branch, read
        // fresh so a later commit still carries the review-gap warning.
        // Agent reviews and isolated comparison lanes retain the checkout fence.
        const team = this.#team.stateFor(run.goal)
        const at = personReview && stopped !== null && !head.dirty && sameCanonicalPath(seat.checkout.cwd, team.cwd ?? team.root)
          ? await this.#port.branchHeadOf?.(seat.checkout.cwd, stopped) : null
        if (at) subjects.push({ card, round: round.n, checkout: { cwd: seat.checkout.cwd, branch: stopped }, at, offBranch: true })
        else unsettled.push({ card, why: 'its checkout switched branches after this card finished; return to its final branch before reviewing',
          checkout: { cwd: seat.checkout.cwd, branch: stopped } })
      }
      // A file nobody on this card made, untracked since before its claim, is not
      // work left out of the commit: the same line the finish check draws.
      else if (!committedSince(head, this.#team.dirtyPathsOf(run.goal, card))) unsettled.push({ card, why: 'its checkout has changes that are not committed', checkout: seat.checkout, dirty: true })
      else subjects.push({ card, round: round.n, checkout: { cwd: seat.checkout.cwd,
        branch: head.branch === undefined ? seat.checkout.branch : head.branch }, at: head.at })
    }
    return { subjects, unsettled }
  }

  /** A finished round's subjects, read now. */
  async subjectsOf(goal: string, round: FlowRoundState): Promise<readonly FlowSubject[]> {
    const run = round.cards.length > 0 ? this.#cardOf(goal, round.cards[0]!)?.run ?? null : null
    return run ? (await this.#closure(run, round.cards)).subjects : []
  }

  /** What a finished round's rule is judged against: the walk from its own cards, and the Goal's facts now. */
  async #evidenceContext(run: StoredFlowExecution, round: FlowRoundState, facts: readonly EvidenceView[]): Promise<FlowEvidenceContext> {
    const closure = await this.#closure(run, round.cards)
    const board = this.#team.stateFor(run.goal)
    return {
      goal: run.goal,
      finished: round,
      subjects: closure.subjects,
      unsettled: closure.unsettled,
      cards: closure.cards,
      reviewers: this.#answerable(run, round),
      facts,
      outcomes: round.cards.map((id) => board.intents.find((one) => one.id === id)?.outcome ?? null),
    }
  }

  /** One rule's evidence guard, read fresh. */
  async #guard(run: StoredFlowExecution, round: FlowRoundState, rule: FlowPolicyRule): Promise<RuleEvidence> {
    if (rule.when?.findings) {
      const asked = await this.#openFindingsGuard(run, round, rule)
      if (asked.state !== 'matched' || !rule.when.evidence?.length) return asked
    }
    if (!rule.when?.evidence?.length) return { state: 'matched', evidence: [] }
    if (!this.#facts) return { state: 'waiting' }
    // A ready rule of a run with findings bookkeeping also waits on its open admitted blockers.
    const findings = run.findings && this.#findingsGate ? await this.#findingsGate(run.id) : undefined
    // A `check:` guard naming a check role's own id is read as that role's command (#1094): the fact
    // this matches against is always the literal command a check role ran, never a role's id.
    const policy = policyOf(run)
    const evidence = (rule.when?.evidence ?? []).map((guard) => ('check' in guard ? { check: resolveCheckGuard(policy, guard.check) } : guard))
    const result = readyGuard(evidence, await this.#evidenceContext(run, round, await this.#facts(run.goal)), findings)
    if (result.state === 'matched') return { state: 'matched', evidence: result.evidence }
    if (result.state === 'waiting' && result.pullRequest) {
      const { subject, state } = result.pullRequest
      const { cwd, branch } = subject.checkout
      const target = branch === null ? `card #${subject.card}` : branch
      const reason = await this.#port.hasGitHubRemote?.(cwd) === false
        ? `The run needs ${state === 'open' ? 'an open' : 'a merged'} pull request for ${target}. This project has no GitHub remote, so the run cannot reach the ${rule.then.role} step here. Add a GitHub remote to continue.`
        : result.reason
      return { state: 'waiting', reason, pullRequestWait: subject.card }
    }
    if (result.state === 'no-match' && result.unchanged !== undefined) return { state: 'no-match', reason: result.reason!, unchanged: result.unchanged }
    return result.reason ? { state: result.state, reason: result.reason } : { state: result.state }
  }

  /**
   * `when: { findings: open }`: the finished round raised findings that are still open, so the writer answers
   * them. A blocker admitted for repair can use the next writer round. Advisories use one repair cycle
   * when the budget can hold the repair, its re-review and the handoff.
   */
  async #openFindingsGuard(run: StoredFlowExecution, round: FlowRoundState, rule: FlowPolicyRule): Promise<RuleEvidence> {
    if (!run.findings || !this.#findingsGate) return { state: 'no-match' }
    const gate = await this.#findingsGate(run.id)
    if (gate === null || gate.unreadable) return { state: 'waiting', reason: WAITING_LEDGER }
    if ((gate.repairsByRound?.[round.n] ?? 0) > 0) return { state: 'matched', evidence: [] }
    if ((gate.openByRound?.[round.n] ?? 0) === 0) return { state: 'no-match' }
    // The round this decision opens is `after:<this round>:<rule>`. Recovery re-reads the decision while that
    // round is still opening, so it is the repair being opened, never one already used.
    const own = `after:${round.n}:${rule.id}`
    if (run.rounds.some((one) => one.cause !== own && one.cause.startsWith('after:') && one.cause.endsWith(`:${rule.id}`))) {
      return { state: 'no-match', reason: 'its one repair round was already used' }
    }
    // Leave room for the repair, its check when configured, the review and the handoff.
    const needed = writeReviewCheckOf(policyOf(run)) ? 4 : 3
    if (automaticRoundNumber(round.n, run.rounds) + needed > roundLimit(run.findings, run.rounds)) return { state: 'no-match', reason: 'the round budget has no room left for a repair and another review' }
    return { state: 'matched', evidence: [] }
  }

  /** Whether this card's Seat is there to review (`reviewsIn`) — `complete_claim` alone cannot finish it then. */
  requiresReview(goal: string, card: number): boolean {
    const found = this.#cardOf(goal, card)
    if (!found || found.run.document.format !== 'agents') return false
    const { run, round } = found
    const role = run.document.flow.roles.find((one) => one.id === round.role)
    if (role?.kind !== 'agent') return false
    const binding = bindingsFor(run, role.id)[found.slot]
    return binding ? reviewsIn(binding) : false
  }

  /**
   * Why `complete_claim` (or a review that finishes a card the same way) may
   * not finish this card yet: its Seat may commit (`mayCommit` — the grant
   * capped by the Agent's own ceiling reaches `edit`) and its own checkout
   * now holds paths dirty that were not dirty yet when this card was
   * claimed. `null` finishes it as before.
   *
   * A Goal's checkout is shared by default — most shipped flows are not
   * isolated — so counting the whole working tree would refuse a card for a
   * person's own untracked file, a half-finished edit, or unignored build
   * output nobody on this card touched. `IntentClaim.dirtyPaths`, taken the
   * moment the card was claimed, is the snapshot this compares against
   * (`pathsAddedSince`): only a path dirty now that was not dirty then
   * counts, and a path already dirty at claim is never counted even if this
   * card's own work touched it again — the two reads cannot tell that apart.
   * The same blind spot hides a new file inside a folder that was already
   * untracked at claim: `git status` names the folder (`dir/`), not what is
   * later added inside it, so nothing about that file is ever new. Past 500
   * paths the snapshot itself is `null` rather than carried in full
   * (`revisionAt`'s own cap, for a checkout that never learned to ignore
   * something like `node_modules`) — read below as no snapshot at all.
   *
   * Checked only where a grant could ever have produced the work in the
   * first place, and only where there is a snapshot to compare against:
   * `null` for a card no v2 run bound, for one whose Seat cannot commit at
   * all (a read-only role could not have left anything uncommitted, so
   * reading it as dirty would only ever be a dead end), and for a claim with
   * no recorded snapshot — written before this existed, past the 500-path
   * cap, or a read that failed at claim time — since a finish with nothing
   * to compare against is never refused for dirt it cannot attribute. Reads
   * the checkout the same way a subject's own freshness does (`#heads`,
   * `headOf`) — never a fresh git probe of its own — and a read that fails,
   * or answers no list, never blocks a finish it cannot confirm is wrong:
   * `null`, logged (#1049).
   */
  async refuseDirty(goal: string, card: number): Promise<string | null> {
    const found = this.#cardOf(goal, card)
    if (!found || found.run.document.format !== 'agents') return null
    const { run, round } = found
    const role = run.document.flow.roles.find((one) => one.id === round.role)
    if (role?.kind !== 'agent') return null
    const binding = bindingsFor(run, role.id)[found.slot]
    if (!binding || !mayCommit(binding.agent, binding.grant)) return null
    const before = this.#team.dirtyPathsOf(goal, card)
    if (!before) return null
    const { seat } = this.#seatForCard(run, card)
    if (!seat) return null
    const added = await this.#uncommittedOf(goal, card, seat, before)
    const key = `${goal}#${card}`
    // commit_work would refuse these files: the same answer here, never each tool naming the other. With none, the card is
    // still held to the commits its own branch lacks, whether or not it was refused for its branch before, and to there being one.
    // Files that could not be compared refuse nothing, and let no such commit go either.
    const files = added?.length ?? 0, lacked = files === 0 ? this.#get(run.id).lacked?.[card] ?? [] : []
    const strayed = added || lacked.length > 0 ? await this.#port.strayed?.(seat, lacked, this.#get(run.id).lackedNamed?.[card]) ?? null : null
    if (strayed && (strayed.unnamed || files + strayed.lacks.length > 0)) {
      await this.#keepStrayed(run.id, card, strayed, files)
      return `Refused: ${strayed.why}, so #${card} is not finished${files > 0 ? `: ${uncommittedWork(files)}` : ''}. ${strayedAdvice(strayed)}`
    }
    if (added === null) return null
    if (added.length === 0) {
      this.#uncommitted.delete(key)
      this.#strayed.delete(key)
      await this.#backInPlace(run.id, card, seat)
      return null
    }
    this.#strayed.delete(key)
    const turn = this.#spentOf(String(seat.id)).length
    const last = this.#uncommitted.get(key)
    const turns = last?.turn === turn ? last.turns : last?.turn === turn - 1 ? last.turns + 1 : 1
    this.#uncommitted.set(key, { turn, turns })
    return `You have ${added.length} uncommitted file${added.length === 1 ? '' : 's'} from this card's work. Commit them with commit_work, then finish again.`
  }

  /** The files of this card's work that are not committed: dirty now, and not in `before`. Null when the checkout does not say. */
  async #uncommittedOf(goal: string, card: number, seat: SeatRecord, before: readonly string[]): Promise<readonly string[] | null> {
    try {
      const head: { readonly dirtyPaths?: readonly string[] | null; readonly gonePaths?: readonly string[] | null } =
        await this.#port.headOf(seat.checkout.cwd, seat.checkout.branch)
      return head.dirtyPaths ? pathsAddedSince(head.dirtyPaths, before, head.gonePaths) : null
    } catch (error) {
      this.#port.log('a card’s checkout could not be read, so what it left uncommitted is not known', {
        goal, card, error: error instanceof Error ? error.message : String(error),
      })
      return null
    }
  }

  /** Keeps that a card was refused for its branch, for the end of the turn and for its finish. */
  async #keepStrayed(id: string, card: number, strayed: Strayed, files: number): Promise<void> {
    this.#strayed.add(`${this.#get(id).goal}#${card}`)
    // That commits were thrown away is for the turn's end to say: said now, in place, nobody would hear of it.
    if (strayed.gone) return
    await this.#queue.within(id, async () => {
      const run = this.#get(id)
      if (!this.#continued(run)) await this.#put(withStrayed(run, card, strayed, files))
    }).catch((error: unknown) => {
      this.#port.log('the commits a card’s branch lacks could not be kept', { run: id, card, error: error instanceof Error ? error.message : String(error) })
    })
  }

  /**
   * `commit_work` for a card a v2 run bound (#1074): the host commits the
   * card's own work — what is dirty now and was not at claim — in the Seat's
   * checkout, so an agent whose sandbox keeps `.git` read-only can still
   * commit, and none has to be given `.git` to do it. Only a Seat whose
   * binding may commit (`mayCommit`), the same rule `refuseDirty` holds a
   * finish to. Null for a card no v2 run bound, which is not this tool's.
   */
  async commitWork(goal: string, card: number, message: string): Promise<string | null> {
    const found = this.#cardOf(goal, card)
    if (!found || found.run.document.format !== 'agents') return null
    const { run, round } = found
    const role = run.document.flow.roles.find((one) => one.id === round.role)
    if (role?.kind !== 'agent') return null
    const binding = bindingsFor(run, role.id)[found.slot]
    if (!binding || !mayCommit(binding.agent, binding.grant)) {
      return `Refused: the Seat for card #${card} may only read, so it cannot commit.`
    }
    const before = this.#team.dirtyPathsOf(goal, card)
    if (!before) {
      return `Refused: card #${card} has no record of what was already uncommitted when it was claimed, so its own work cannot be told apart; nothing was committed.`
    }
    const { seat } = this.#seatForCard(run, card)
    if (!seat) return `Refused: card #${card} has no Seat to commit for.`
    /* "Dirty now and not at my claim" is only this card's own work when
       nobody else can be writing the same checkout: another open card whose
       Seat may commit, sharing it, leaves changes this one cannot tell from
       its own, and committing them would put another card's work under this
       one's name. */
    const other = await this.#committerSharing(seat.checkout.cwd, goal, card)
    if (other) {
      return other === 'working'
        ? "Refused: another card is working in this checkout, so its changes can't be told apart from yours; nothing was committed. Ask the person to commit, or isolate the role."
        : "Refused: another card in this checkout stopped before it was finished, and the changes it left can't be told apart from yours; nothing was committed. Ask the person to commit, or to finish or stop that card's Team."
    }
    if (run.lead && !await this.#mayDispatch(run.id)) return 'Refused: Lead dispatch stopped.'
    if (!this.#port.commitWork) return 'Refused: this desk cannot commit for a Seat.'
    const made = await this.#port.commitWork(seat.checkout.cwd, before, message, seat)
    if ('refused' in made) {
      if (made.strayed) await this.#keepStrayed(run.id, card, made.strayed, (await this.#uncommittedOf(goal, card, seat, before))?.length ?? 0)
      return made.refused
    }
    this.#strayed.delete(`${goal}#${card}`)
    await this.#backInPlace(run.id, card, seat)
    const resumed = this.#team.stateFor(goal).intents.find((one) => one.id === card)?.claim?.resumed
    const paths = made.paths.slice(0, 20).join(', ') + (made.paths.length > 20 ? `, … and ${made.paths.length - 20} more` : '')
    return `Committed ${made.paths.length} file${made.paths.length === 1 ? '' : 's'} as ${made.commit}.${resumed ? ` This card’s preserved work predates this claim. Committed paths: ${paths}.` : ''}`
  }

  /** A Run that stopped because this card's worktree was elsewhere goes on: its work is committed where it belongs. */
  async #backInPlace(id: string, card: number, seat: SeatRecord): Promise<void> {
    if (!stoppedStrayed(this.#get(id), card)) return
    await this.#queue.within(id, async () => {
      const now = this.#get(id)
      if (this.#continued(now) || !stoppedStrayed(now, card)) return
      await this.#put({ ...now, state: 'running', reason: null })
      await this.#resumeOtherSeats(id, String(seat.id))
    }).catch((error: unknown) => {
      // The stop stands with words that are over: the turn this happened in is looked at once more when it ends.
      this.#port.log('a Run could not go on after its card’s branch was put back', { run: id, card, error: error instanceof Error ? error.message : String(error) })
    })
  }

  /** What is wrong with where this card's worktree is now, and how many files of its work are not committed. Null when it is right. */
  async #strayedNow(id: string, card: number, seat: SeatRecord): Promise<{ readonly strayed: Strayed; readonly files: number } | null> {
    const { goal, lacked, lackedNamed } = this.#get(id)
    const strayed = await this.#port.strayed?.(seat, lacked?.[card], lackedNamed?.[card]) ?? null
    if (!strayed) return null
    const before = this.#team.dirtyPathsBefore(goal, card)
    return { strayed, files: before ? (await this.#uncommittedOf(goal, card, seat, before))?.length ?? 0 : 0 }
  }

  /**
   * A turn ended on a Run that stopped because of where this card's worktree was. That is looked at again: the Run goes on
   * once it is right, or the card is finished all the same, and until then the stop says what is so now. Inside the Run's queue.
   */
  async #lookAtStrayedStop(id: string, card: number | null, seat: SeatRecord): Promise<void> {
    const run = this.#get(id)
    if (card === null || !stoppedStrayed(run, card) || this.#continued(run)) return
    try {
      const finished = done(this.#team.stateFor(run.goal).intents.find((one) => one.id === card))
      const now = finished ? null : await this.#strayedNow(id, card, seat)
      const left = this.#get(id)
      // Commits thrown away hold the card until the stop has said so through a whole turn: this one may have begun before it did.
      const told = !!now?.strayed.gone && !!left.reason?.startsWith(strayedStart(card, now.strayed.why))
      if (now && !told) {
        const next = withStrayed(left, card, now.strayed, now.files)
        if (next.reason !== left.reason || next.lacked !== left.lacked || next.lackedNamed !== left.lackedNamed) await this.#put(next)
        if (now.strayed.gone) this.#team.nudgeRoom(run.goal)
        return
      }
      // A folder Git cannot read says nothing about its branch.
      if (!finished && (await this.#port.headOf(seat.checkout.cwd, null)).at === null) return
      const on = now ? withStrayed(this.#get(id), card, now.strayed, now.files, true) : this.#get(id)
      await this.#put({ ...on, state: 'running', reason: null })
      await this.#resumeOtherSeats(id, String(seat.id))
      if (finished) await this.#advance(id)
    } catch (error) {
      // A Stop that waits for its turn ends the Run in its own words.
      if (error instanceof StopPending) return
      this.#port.log('a Run stopped for its card’s branch could not be looked at again', { run: id, card, error: error instanceof Error ? error.message : String(error) })
    }
  }

  /**
   * Whether another open card, whose Seat may commit, works in the checkout
   * at `cwd` — any run's. Folders are compared by their real paths, the way
   * the host compares folders, so one checkout named through a link
   * (`/tmp` and `/private/tmp`) is still one checkout. A stalled run's card
   * counts once it was claimed, also when its agent has given it back or to
   * the person: what it left is still there, for that card to go on with. Not when a newer run has taken the work over.
   */
  async #committerSharing(cwd: string, goal: string, card: number): Promise<'working' | 'stopped' | null> {
    const mine = await realPathOf(cwd)
    let stopped = false
    for (const run of this.#runs.values()) {
      const stalled = run.state === 'stalled'
      if ((run.state !== 'running' && !stalled) || run.document.format !== 'agents' || (stalled && this.#continued(run))) continue
      const intents = this.#team.stateFor(run.goal).intents
      for (const round of run.rounds) {
        const role = run.document.flow.roles.find((one) => one.id === round.role)
        if (role?.kind !== 'agent') continue
        const bindings = bindingsFor(run, role.id)
        for (const [index, other] of round.cards.entries()) {
          if (run.goal === goal && other === card) continue
          const binding = bindings[index]
          if (!binding || !mayCommit(binding.agent, binding.grant)) continue
          const intent = intents.find((one) => one.id === other)
          if (!intent || done(intent) || (stalled && !this.#team.everClaimed(run.goal, other))) continue
          const { seat } = this.#seatForCard(run, other)
          if (!seat || seat.closed || (await realPathOf(seat.checkout.cwd)) !== mine) continue
          if (!stalled) return 'working'
          stopped = true
        }
      }
    }
    return stopped ? 'stopped' : null
  }

  async #recordedReviewCheck(
    run: StoredFlowExecution, review: FlowRoundState, dependsOn: readonly number[], name: string, check: FlowCheck, at: string,
  ): Promise<string | null> {
    if (!this.#port.checkResults) return null
    const round = run.rounds.findLast(one => one.n < review.n && one.role === name && one.cards.some(card => dependsOn.includes(card)))
    if (!round) return null
    const targets = run.checkPlans?.[String(round.n)]?.targets
    const cards = round.cards.filter((card, slot) => dependsOn.includes(card) && targets?.[slot]?.at === at)
    if (cards.length !== 1) return null
    const card = cards[0]!
    const { records, complete } = await this.#port.checkResults(run.goal, card)
    if (!complete) return null
    const fact = records.findLast(({ fact, restored, round: n }) => !restored && n === round.n &&
      fact.kind === 'check' && !fact.advisory && fact.name === name && fact.run === check.run && fact.at === at)?.fact
    // What lay beside the commit may be what made it pass, so the commit is asked again, alone.
    if (fact?.kind !== 'check' || fact.counted === false || fact.dirty) return null
    const { exit, timedOut, tail } = fact
    const verdict = timedOut
      ? `${name} timed out`
      : exit === null
        ? `${name} did not run to an exit`
        : `${name} ${exit === 0 ? 'passed' : 'failed'} (exit ${exit})`
    const said = check.exits[String(exit)] ?? check.otherwise
    return [
      `${verdict}, which the flow read as “${said}”. Check card #${card} ran \`${check.run}\` on commit ${at}. This is its recorded result.`,
      ...(tail ? ['Last output', tail] : []),
    ].join('\n\n')
  }

  /**
   * `run_check` for a card a v2 run bound (#1082): the host runs one of the
   * run's own opted-in checks — a `check` role with `onRequest: true`, picked
   * by its name, never a command the caller writes — on the commit the card
   * was handed. When a predecessor check card already checked that commit,
   * return its recorded result. Otherwise the host cuts a fresh detached
   * checkout for this one run and removes it after, through the same runner,
   * timeout and output cap a check card uses.
   * A Seat's own sandbox may refuse a child process a listening socket; the
   * host's does not, so a reviewer never has to be given the network to learn
   * whether the change starts.
   *
   * What keeps it from being a way out of that sandbox:
   * - Only a Seat that cannot write may ask (`!mayCommit`). A Seat that can
   *   write could otherwise put a test in its tree, have the host run it
   *   unsandboxed and read what it printed, again and again.
   * - It never runs in anybody's working tree: the checkout is cut from a
   *   commit — the one the card's seating was handed, or its own checkout's
   *   committed `HEAD` — so uncommitted edits are never what runs.
   * - Its fact is advisory (`advisory`, `counted: false`): it informs the
   *   review, and never satisfies or overturns a rule's check guard.
   * - A few runs a turn and a few more a card, one at a time, and none while
   *   the run is not live or its dispatch is held.
   *
   * Null for a card no v2 run bound, which is not this tool's.
   */
  async runCheckFor(goal: string, card: number, name: string | null, commit: string | null): Promise<string | null> {
    const found = this.#cardOf(goal, card)
    if (!found || found.run.document.format !== 'agents') return null
    const { run, round } = found
    const role = run.document.flow.roles.find((one) => one.id === round.role)
    if (role?.kind !== 'agent') return null
    const index = found.slot
    if (run.state !== 'running' || run.intake?.dispatchHeld) {
      return 'Refused: this card’s flow run is paused or not running, so no check runs for it now.'
    }
    const binding = bindingsFor(run, role.id)[found.slot]
    if (!binding || mayCommit(binding.agent, binding.grant)) {
      return 'Refused: run_check is for Seats that only read; a Seat that can write has its work checked by the flow’s own check card.'
    }
    const declared = policyOf(run).roles.flatMap((one) => (one.kind === 'check' && one.check?.onRequest === true ? [{ name: one.id, check: one.check }] : []))
    if (declared.length === 0) return 'Refused: this card’s flow declares no check a Seat may run, so there is nothing to run.'
    const names = declared.map((one) => one.name).join(', ')
    const chosen = name === null
      ? (declared.length === 1 ? declared[0] : undefined)
      : declared.find((one) => one.name === name)
    if (!chosen) {
      return name === null
        ? `Refused: this card’s flow declares several checks a Seat may run, so name one of: ${names}.`
        : `Refused: this card’s flow declares no check a Seat may run named “${name}”; choose from: ${names}.`
    }
    const { seat } = this.#seatForCard(run, card)
    if (!seat) return `Refused: card #${card} has no Seat, so it was handed no commit to check.`
    /* The commit under review: what the card's seating was handed, else the
       commit its checkout was at when the card was claimed — never HEAD now,
       which a writer sharing the checkout could move and then ask for. */
    const seating = run.seatPlans?.[String(round.n)]
    const intent = this.#team.stateFor(goal).intents.find((one) => one.id === card)
    const claimed = intent?.claim?.head ?? null
    const handed = seating?.base
      ? [seating.base]
      : seating && seating.handed.length > 0
        ? [...new Set(seating.handed.map((one) => one.at))]
        : claimed ? [claimed] : []
    if (handed.length === 0) return `Refused: no commit was recorded when card #${card} was claimed, so there is nothing to check.`
    const at = commit === null ? (handed.length === 1 ? handed[0]! : null) : handed.find((one) => one === commit || (commit.length >= 7 && one.startsWith(commit))) ?? null
    if (at === null) {
      return commit === null
        ? `Refused: card #${card} was handed several commits, so name the one to check with commit: ${handed.join(', ')}.`
        : `Refused: card #${card} was not handed ${commit}; it was handed ${handed.join(', ')}.`
    }
    const ask = `${goal}#${card}`
    if (this.#checkAsking.has(ask)) return `Refused: a run_check for card #${card} is already running; wait for its answer.`
    const turn = run.operations.filter((one) => one.key === `turn:${round.n}:${index}` || one.key.startsWith(`turn:${round.n}:${index}:`)).length
    const asked = this.#checkAsks.get(ask) ?? { turn, inTurn: 0, total: 0 }
    const inTurn = asked.turn === turn ? asked.inTurn : 0
    if (asked.total >= RUN_CHECK_PER_CARD) {
      return `Refused: card #${card} has used all ${RUN_CHECK_PER_CARD} of its run_check runs; rely on what they printed and on the check evidence on the board.`
    }
    if (inTurn >= RUN_CHECK_PER_TURN) {
      return `Refused: card #${card} has used its ${RUN_CHECK_PER_TURN} run_check runs for this turn; rely on what they printed.`
    }
    if (run.lead && !await this.#mayDispatch(run.id)) return 'Refused: Lead dispatch stopped.'
    this.#checkAsks.set(ask, { turn, inTurn: inTurn + 1, total: asked.total + 1 })
    this.#checkAsking.add(ask)
    const controller = new AbortController()
    const running = this.#checks.get(run.id) ?? new Set<AbortController>()
    this.#checks.set(run.id, running.add(controller))
    const check = chosen.check
    let outcome: Awaited<ReturnType<FlowExecutionPort['runCheck']>>
    try {
      const recorded = intent?.dependsOn.length ? await this.#recordedReviewCheck(run, round, intent.dependsOn, chosen.name, check, at) : null
      if (controller.signal.aborted) return 'Refused: the flow run was paused or stopped.'
      if (recorded) return recorded
      if (!this.#port.checkoutAt) return 'Refused: this desk cannot cut a checkout to run a check in.'
      const checkout = await this.#port.checkoutAt(seat.checkout.cwd, at, { signal: controller.signal })
      try {
        let where = checkout.cwd
        if (check.cwd) {
          if (isAbsolute(check.cwd)) return `Refused: ${CHECK_CWD_OUTSIDE}`
          try {
            where = await (await ConfinedTree.open(checkout.cwd)).resolveDir(insideRelative(check.cwd))
          } catch {
            return `Refused: ${CHECK_CWD_OUTSIDE}`
          }
        }
        const context = this.#checkContext(run, round.n, [{ card, round: round.n, checkout: { cwd: where, branch: null }, at }])
        if (this.#get(run.id).lead && !await this.#mayDispatch(run.id)) return 'Refused: Lead dispatch stopped.'
        outcome = await this.#port.runCheck(
          check.run,
          { cwd: where, timeoutSec: check.timeout, flowContext: context, signal: controller.signal },
          { goal, card, name: chosen.name, round: round.n, advisory: true },
        )
      } finally {
        await checkout.remove().catch((error: unknown) => {
          this.#port.log("a run_check's checkout could not be removed", { goal, card, error: error instanceof Error ? error.message : String(error) })
        })
      }
    } catch (error) {
      return `Refused: the desk could not provide ${chosen.name} for ${at.slice(0, 12)}. ${error instanceof Error ? error.message : String(error)}`
    } finally {
      running.delete(controller)
      if (running.size === 0) this.#checks.delete(run.id)
      this.#checkAsking.delete(ask)
    }
    const { exit, timedOut, tail } = outcome.result
    const said = check.exits[String(exit)] ?? check.otherwise
    const verdict = timedOut
      ? `${chosen.name} ran over its ${check.timeout} s limit and was stopped`
      : controller.signal.aborted
        ? `${chosen.name} was stopped part-way because this run was paused or stopped`
        : exit === null
          ? `${chosen.name} did not run to an exit`
          : `${chosen.name} ${exit === 0 ? 'passed' : 'failed'} (exit ${exit})`
    const failed = timedOut || exit !== 0
    const recorded = outcome.problem ?? (outcome.evidence
      ? 'It is recorded on this card as advisory check evidence, which no rule counts.'
      : 'Nothing was recorded.')
    return [
      `${verdict}, which the flow's check would read as “${said}”. It ran \`${check.run}\` on commit ${at} — the committed change, not anyone's uncommitted edits — in a checkout of its own, now removed. ${recorded}`,
      ...(failed ? [RUN_CHECK_CLEAN] : []),
      ...(tail ? ['What it printed last:', tail] : []),
    ].join('\n\n')
  }

  /**
   * What a review call binds to: the caller's own kept Seat, holding this
   * exact card now, its Agent's declared answers, and the predecessor
   * subjects it may judge — each a fresh, clean (non-dirty) checkout's own
   * head, read now rather than trusted from when the Seat opened. Null when
   * the scope holds no live claim on this card at all.
   */
  async reviewBinding(
    goal: string, card: number, caller: { readonly runtime: string; readonly sessionId: string },
  ): Promise<{
    readonly seat: string
    readonly answers: readonly string[]
    readonly round: number
    readonly subjects: readonly FlowSubject[]
    readonly unsettled: readonly { readonly card: number; readonly why: string }[]
    readonly refusal?: string
  } | null> {
    const found = this.#cardOf(goal, card)
    if (!found) return null
    const { run, round } = found
    const { seat } = this.#seatForCard(run, card)
    const held = (): boolean => {
      const currentSeat = this.#seatForCard(this.#get(run.id), card).seat
      const intent = this.#team.stateFor(goal).intents.find((one) => one.id === card)
      return !!currentSeat && !currentSeat.closed && !currentSeat.restored && currentSeat.id === seat?.id &&
        currentSeat.session.runtime === caller.runtime && currentSeat.session.sessionId === caller.sessionId &&
        intent?.state === 'claimed' && intent.claim?.runtime === caller.runtime && intent.claim.sessionId === caller.sessionId
    }
    if (!seat || !held()) return null
    const role = run.document.format === 'agents' ? run.document.flow.roles.find((one) => one.id === round.role) : undefined
    const answers = role?.kind === 'agent'
      ? roleAnswers(policyOf(run), role.id, bindingsFor(run, role.id)[found.slot]?.agent.answers ?? [])
      : []
    const board = this.#team.stateFor(goal)
    const deps = board.intents.find((one) => one.id === card)?.dependsOn ?? []
    // The same walk a guard makes, started from what this card depends on:
    // a review judges its predecessors' revisions, never its own checkout.
    let closure = await this.#closure(run, deps)
    if (closure.subjects.length === 0 && closure.unsettled.length === 0 && !closure.refusal && this.requiresReview(goal, card)) {
      closure = { ...(await this.#externalReview(run, round.cards[0]!)), cards: [round.cards[0]!] }
    }
    if (this.requiresReview(goal, card)) {
      await this.#team.reviewAvailability(goal, card, closure.refusal ?? null)
      await this.#team.flush()
    }
    if (!held()) return null
    return { seat: String(seat.id), answers, round: round.n, subjects: closure.subjects, unsettled: closure.unsettled,
      ...(closure.refusal ? { refusal: closure.refusal } : {}) }
  }

  /**
   * The open person card and predecessor subjects when a review guard makes it a judge.
   *
   * Read inside the run's queue. A round opens there: its card reaches the
   * board while the round still reads `opening`, and only the end of that
   * same queued step marks it `running`. Read outside the queue, a person
   * who opened "Pick an attempt…" the moment the card appeared would be
   * told there was nothing to pick (CI caught it on #1161).
   */
  personReviewBinding(runId: string, card: number): Promise<PersonReviewBinding | null> {
    return this.#queue.within(runId, async () => {
      const binding = await this.#personReviewBindingNow(runId, card)
      if (binding) await this.#noteMoved(runId, binding).catch((error: unknown) =>
        this.#port.log('whether a reviewed branch has moved could not be kept', { run: runId, error: error instanceof Error ? error.message : String(error) }))
      return binding
    })
  }

  /**
   * What the question's own rule says of an open person step, kept on its round so the Run can say it before anybody
   * asks. Left as it was while an attempt cannot be read: uncommitted work says nothing either way.
   */
  async #noteMoved(runId: string, binding: PersonReviewBinding): Promise<void> {
    if (!binding.reviewed || binding.subjects.length === 0 || (binding.unsettled?.length ?? 0) > 0) return
    const facts = await this.#facts?.(binding.goal) ?? []
    const moved = binding.subjects.flatMap((subject) => {
      const gap = reviewGap(subject, binding.reviewed!, facts)
      return gap ? [{ approved: gap.approved, at: subject.at }] : []
    })[0]
    const run = this.#get(runId)
    const round = run.rounds.find((one) => one.n === binding.round)
    if (!round || (moved?.approved === round.unreviewed?.approved && moved?.at === round.unreviewed?.at)) return
    const { unreviewed: _was, ...rest } = round
    await this.#put(this.#round(run, moved ? { ...rest, unreviewed: moved } : rest))
  }

  /**
   * Looks again at a Goal's open person steps, because something may have moved the branch one of them waits to merge:
   * the step has just opened, or a turn of the Team has ended. Only a Run with a writer of its own has such a branch.
   */
  async lookForMoved(goal: string): Promise<void> {
    for (const run of [...this.#runs.values()]) {
      if (run.goal !== goal || run.state !== 'running' || run.document.format !== 'agents') continue
      const round = run.rounds.at(-1)
      if (!round || round.state !== 'running' || !isPersonReviewStep(run.document.flow, round.role) ||
        !run.rounds.some((one) => one.cards.some((card) => this.#writer(run, card)))) continue
      for (const card of round.cards) await this.personReviewBinding(run.id, card)
    }
  }

  /** Synchronous admission fence for the evidence store; it does not enter the run queue. */
  personReviewAdmitted(goal: string, card: number, round: number): boolean {
    const found = this.#cardOf(goal, card)
    if (!found || found.run.state !== 'running' || found.run.document.format !== 'agents' ||
        this.#stopRequests.has(found.run.id) || found.round.n !== round || found.round.state !== 'running') return false
    const role = found.run.document.flow.roles.find(one => one.id === found.round.role)
    const intent = this.#team.stateFor(goal).intents.find(one => one.id === card)
    return role?.kind === 'person' && (Boolean(role.unchanged) || isPersonReviewStep(found.run.document.flow, role.id)) &&
      intent?.state === 'open' && intent.role === role.id
  }

  async #personReviewBindingNow(runId: string, card: number): Promise<PersonReviewBinding | null> {
    const run = this.#runs.get(runId)
    if (!run || run.state !== 'running' || run.document.format !== 'agents' || this.#stopRequests.has(runId)) return null
    const found = this.#cardOf(run.goal, card)
    if (!found || found.run.id !== runId || found.round.state !== 'running') return null
    const { round } = found
    const role = run.document.flow.roles.find((one) => one.id === round.role)
    if (role?.kind !== 'person' || (!role.unchanged && !isPersonReviewStep(run.document.flow, role.id))) return null
    const intent = this.#team.stateFor(run.goal).intents.find((one) => one.id === card)
    if (!intent || intent.state !== 'open' || intent.role !== role.id) return null
    if (role.unchanged) await this.#port.settledDiffsFor?.(run.goal)
    const closure = await this.#closure(run, intent.dependsOn, role.review === true)
    const subjects = closure.subjects.map((subject) => {
      const { seat } = this.#seatForCard(run, subject.card)
      return seat?.agent?.name ? { ...subject, holder: seat.agent.name } : subject
    })
    // Only a step that declares itself a review compares the head it offers with what its opening review approved.
    let reviewed: readonly EvidenceRecord[] | undefined
    const facts = role.review || role.unchanged ? await this.#facts?.(run.goal) ?? [] : []
    if (role.review === true) {
      // A check may sit between the approval and this step. Follow its opening
      // evidence back to the nearest review, rather than losing that approval.
      let opening: FlowRoundState | undefined = round
      while (opening) {
        const ids = new Set(opening.evidence)
        reviewed = facts.filter((view) => ids.has(view.record.id) && view.record.fact.kind === 'review' && !view.record.restored)
          .map((view) => view.record)
        if (reviewed.length) break
        const cause = /^after:(\d+):(.+)$/.exec(opening.cause)
        const previous = cause ? Number(cause[1]) : 0
        opening = previous < opening.n ? run.rounds.find((one) => one.n === previous) : undefined
      }
    }
    const pick = role.unchanged ? this.#recordedPick(round, facts) : null
    const recommended = pick && typeof pick !== 'string' ? subjects.find(subject => subject.at === pick.at &&
      subject.checkout.cwd === pick.checkout.cwd && subject.checkout.branch === pick.checkout.branch)?.card : undefined
    if (!this.personReviewAdmitted(run.goal, card, round.n)) return null
    return {
      goal: run.goal,
      seat: PERSON_REVIEWER_ID,
      answers: role.outcomes,
      ...(role.unchanged ? { unchanged: role.unchanged } : {}),
      ...(recommended !== undefined ? { recommended } : {}),
      round: round.n,
      subjects,
      unsettled: closure.unsettled,
      ...(closure.refusal ? { refusal: closure.refusal } : {}),
      ...(reviewed ? { reviewed } : {}),
    }
  }

  /**
   * What of this Run's own is already on the branch an answer would merge
   * each attempt into (#2932): a writer that worked on that branch in one
   * round and on its own in the next has landed the first, whatever is
   * answered. Read from the changes the desk recorded for its writers, and
   * only for one seated on that branch: a lane of its own that later takes the
   * branch in has made nothing there. Null when there is none, when the answer
   * lands elsewhere, and for a Run that does not say where it began.
   */
  async #landed(run: StoredFlowExecution, round: FlowRoundState | undefined, attempts: readonly { readonly branch: string | null; readonly at: string | null }[]): Promise<readonly (FlowLanded | null)[]> {
    const began = run.startedOn, none = attempts.map(() => null)
    if (!began || !this.#port.landedOn || !this.#records || this.#targetPr(run) !== null) return none
    try {
      const here = await Promise.all(attempts.map(async ({ branch }) => await this.#port.mergeInto?.(run.goal, branch) === began.branch))
      if (!here.includes(true)) return none
      await this.#port.settledDiffsFor?.(run.goal)
      const records = await this.#records(run.goal)
      // A step a pull request opened is about that request, whose base is not this checkout's to say.
      if (records.some((one) => one.fact.kind === 'pr' && round?.evidence.includes(one.id))) return none
      const made = records.flatMap((record) => {
        const { fact, card } = record
        if (fact.kind !== 'diff' || record.restored || card?.board !== run.goal || fact.from === null || fact.to === null || fact.from === fact.to || !this.#writer(run, card.id)) return []
        const seat = this.#seatForCard(run, card.id).seat
        return record.checkout?.branch === began.branch || seat?.checkout.branch === began.branch ? [{ from: fact.from, to: fact.to }] : []
      })
      const at = made.length > 0 ? await this.#port.landedOn(run.goal, began, made) : null
      if (at === null) return none
      return await Promise.all(attempts.map(async (attempt, index) => !here[index] ? null : {
        branch: began.branch, at, since: began.at,
        ...(attempt.at === at ? { whole: true as const } : attempt.at !== null && await this.#port.holds?.(run.goal, attempt.at, at) === false ? { apart: true as const } : {}),
      }))
    } catch (error) {
      this.#port.log('what a Team already put on its destination could not be read', { run: run.id, error: error instanceof Error ? error.message : String(error) })
      return none
    }
  }

  /** The same for the work a person's card waits on. `onIt`: that work is on a branch of that very name, so the card's own words already say so. */
  async #landedBefore(run: StoredFlowExecution, round: FlowRoundState, dependsOn: readonly number[]): Promise<FlowLanded & { readonly onIt: boolean } | null> {
    if (!run.startedOn) return null
    const { subjects, unsettled } = await this.#closure(run, dependsOn, true)
    const subject = subjects.length === 1 ? subjects[0] : undefined
    const branch = subject?.checkout.branch ?? unsettled[0]?.checkout?.branch ?? null
    const [landed] = await this.#landed(run, round, [{ branch, at: subject?.at ?? null }])
    return landed ? { ...landed, onIt: branch === landed.branch } : null
  }

  /** What a phone is told beside a person's open step. */
  async landedAt(id: string): Promise<FlowLanded | null> {
    const run = this.#runs.get(id), round = run?.rounds.at(-1)
    if (!run || run.state !== 'running' || !round || round.state === 'closed' || policyOf(run).roles.find((one) => one.id === round.role)?.kind !== 'person') return null
    const card = this.#team.stateFor(run.goal).intents.find((one) => round.cards.includes(one.id))
    return card ? this.#landedBefore(run, round, card.dependsOn) : null
  }

  /** Read Git against the revisions recorded when the writers finished. */
  async branchWork(id: string): Promise<FlowBranchWork | null> {
    const run = this.#runs.get(id)
    if (!run || run.state !== 'settled' || run.end?.kind !== 'complete' ||
        !this.#records || !this.#port.branchWorkFor || this.#targetPr(run) !== null) return null
    await this.#port.settledDiffsFor?.(run.goal)
    const cards = new Set(run.rounds.flatMap(round => round.cards))
    const records = (await this.#records(run.goal)).filter(one => !one.restored && one.card?.board === run.goal && cards.has(one.card.id))
    if (records.some(one => one.fact.kind === 'pr')) return null
    const intents = this.#team.stateFor(run.goal, 'committed').intents
    // The person dropped it: its branch is left as it is, and nothing asks to merge it.
    if (run.rounds.at(-1)?.cards.some(id => intents.some(card => card.id === id && card.outcome === 'dropped'))) return null
    const changes = intents.flatMap(card => {
      if (!cards.has(card.id) || card.state !== 'done' || !card.untilBranch || !card.until || !this.#writer(run, card.id)) return []
      const { until: revision, untilBranch: branch } = card
      return records.some(({ card: owner, fact }) => owner?.id === card.id && fact.kind === 'diff' &&
        fact.to === revision && fact.from !== revision && fact.files > 0) ? [{ card: card.id, branch, revision }] : []
    })
    const latest = changes.at(-1)
    // A repair may be on a branch of its own that goes on from the one before: what counts is that the last
    // revision holds every other. Attempts made side by side in one round keep their own pick.
    const sideBySide = run.rounds.some(round =>
      new Set(changes.filter(one => round.cards.includes(one.card)).map(one => one.branch)).size > 1)
    if (!latest || sideBySide) return null
    for (const change of changes) {
      if (change.revision === latest.revision) continue
      if (await this.#port.holds?.(run.goal, latest.revision, change.revision) !== true) return null
    }
    return this.#port.branchWorkFor(run.goal, latest.branch, latest.revision, run.startedOn?.branch)
  }

  /** Each attempt a person's card offers, with what of the Run's own is already where its answer merges. */
  async withLanded(id: string, card: number, candidates: readonly ReviewCandidate[]): Promise<readonly ReviewCandidate[]> {
    const run = this.#runs.get(id)
    if (!run?.startedOn || candidates.length === 0) return candidates
    const landed = await this.#landed(run, run.rounds.find((round) => round.cards.includes(card)), candidates)
    return candidates.map((candidate, index) => {
      const one = candidate.reviewTarget ? null : landed[index]
      return one ? { ...candidate, landed: { ...one, ...(one.whole && this.askedInPlace(id, card, one) ? { inPlace: true as const } : {}) } } : candidate
    })
  }

  /** Whether a person's card asked to approve this commit where it already was: on this branch, and no other. */
  askedInPlace(id: string, card: number, on: { readonly branch: string; readonly at: string }): boolean {
    return this.#runs.get(id)?.rounds.some((round) => round.cards.includes(card) && round.inPlace?.branch === on.branch && round.inPlace.at === on.at) ?? false
  }

  /**
   * "Review again": a `review: true` person card whose branch moved after the
   * agent review that approved it goes back for another review instead of
   * being answered. The steps that led here from the writer read the moved head.
   * With feedback, the writer revises the approved commit first. Both paths
   * return through the Flow's own rules.
   */
  reviewAgain(id: string, card: number, feedback?: string): Promise<FlowExecution> {
    if (!this.#runs.has(id)) return Promise.reject(new Error(`There is no flow run ${id}.`))
    if (feedback !== undefined && (!feedback.trim() || feedback.length > WRITER_FEEDBACK_LIMIT)) {
      return Promise.reject(new Error(`Write what the writer should change, up to ${WRITER_FEEDBACK_LIMIT} characters.`))
    }
    return this.#queue.within(id, async () => {
      const run = this.#get(id)
      const binding = await this.#personReviewBindingNow(id, card)
      const found = this.#cardOf(run.goal, card)
      const role = found?.run.id === id ? policyOf(run).roles.find((one) => one.id === found.round.role) : undefined
      if (!binding || !found || role?.kind !== 'person' || role.review !== true) {
        throw new Error('This card is not an open review step of this run, so it cannot be sent back for another review.')
      }
      const again = feedback === undefined
        ? await this.#repeatReview(run, found.round, card, binding)
        : this.#reviseReview(run, found.round, card, binding, feedback)
      const now = this.#get(id)
      if (this.#stopRequests.has(id)) throw new Error('This step is no longer waiting for an answer.')
      await this.#put({ ...now, reviewAgain: { ...now.reviewAgain, [String(found.round.n)]: again } })
      if (this.#stopRequests.has(id)) throw new Error('This step is no longer waiting for an answer.')
      const note = reviewAgainNote(again)
      await this.#team.intentAction(run.goal, card, 'abandon', note)
      const abandoned = this.#team.stateFor(run.goal).intents.find((one) => one.id === card)
      if (abandoned?.state !== 'abandoned' || abandoned.note !== note) {
        throw new Error('The card could not be set aside, so no review was asked for. Try again.')
      }
      await this.#advance(id)
      return this.#projectExecution(this.#get(id))
    })
  }

  async #repeatReview(run: StoredFlowExecution, step: FlowRoundState, card: number, binding: PersonReviewBinding): Promise<ReviewAgain> {
    const facts = this.#facts ? await this.#facts(run.goal) : []
    if (!binding.subjects.some((subject) => reviewGap(subject, binding.reviewed ?? [], facts))) {
      throw new Error('The branch has not moved since the review that approved it, so there is nothing new to review.')
    }
    const approval = binding.reviewed?.filter((record) => record.fact.kind === 'review' && record.fact.by !== PERSON_REVIEWER_ID &&
      binding.subjects.some((subject) => reviewGap(subject, [record], facts))).at(-1)
    const reviewed = approval ? run.rounds.find((one) => one.n === approval.round) : undefined
    const approved = approval?.fact.kind === 'review' ? approval.fact.at : null
    if (!reviewed || !approved) throw new Error('The review this step was opened on can no longer be read, so it cannot be repeated.')
    const way = this.#wayTo(run, step)
    const first = way[0] && this.#thenOf(run, way[0])
    // A first step that names what the last pass read, such as its diff, has nothing current to name yet.
    const whole = first && !namesEvidence(first.title) && !namesEvidence(first.detail) && this.#keepsReview(run, way, reviewed.role)
    const repeat = whole ? way[0]! : reviewed
    // Everything up to this person's step is one pass that they asked for, whichever step it starts at.
    const all = whole ? way : this.#wayTo(run, step, true)
    const after = all.slice(all.findIndex(round => round.role === repeat.role) + 1 || all.length)
    const then = this.#thenOf(run, repeat)
    if (!then) throw new Error('The step this review repeats can no longer be read.')
    const opened = whole ? { then, evidence: repeat.evidence } : await this.#reviewAsItIsNow(run, reviewed, then, approved, facts)
    return { card, ...opened, dependsOn: this.#dependenciesOf(run, repeat),
      ...(after.length ? { follow: after.map(round => round.role) } : {}) }
  }

  /**
   * A reviewer asked again without the steps before it. A card that names what
   * those read, such as the commit that was checked, takes the facts of the
   * moved branch when there are any. Without them it says that the branch
   * moved, and its own words go on naming the commit they were true of.
   */
  async #reviewAsItIsNow(run: StoredFlowExecution, reviewed: FlowRoundState, then: FlowThen, approved: string,
    facts: readonly EvidenceView[]): Promise<Pick<ReviewAgain, 'then' | 'evidence'>> {
    // The Flow's own words, not those of an earlier request, which name the approval before.
    const own = run.rounds.findLast(round => round.role === reviewed.role && round.n <= reviewed.n && !round.cause.endsWith(`:${REVIEW_AGAIN_RULE}`)) ?? reviewed
    const words = this.#thenOf(run, own) ?? then
    if (!namesEvidence(words.title) && !namesEvidence(words.detail)) return { then: words, evidence: reviewed.evidence }
    const said = [words.title, words.detail].filter(Boolean).join('\n\n')
    const filled = (ids: readonly string[]): string | null => {
      try { return renderEvidence(said, evidenceValues(facts.filter(view => ids.includes(view.record.id)).map(view => view.record))) }
      catch { return null }
    }
    const cause = /^after:(\d+):(.+)$/.exec(own.cause)
    const before = cause && run.rounds.find(round => round.n === Number(cause[1]))
    const rule = before && policyOf(run).rules.find(one => one.id === cause[2] && one.on === before.role)
    const now = rule ? await this.#guard(run, before, rule) : null
    if (now?.state === 'matched' && filled(now.evidence) !== null) return { then: words, evidence: now.evidence }
    return { evidence: reviewed.evidence, then: { ...words, title: 'Review the change as it is now', detail: [
      `The branch has moved since ${approved.slice(0, 7)} was approved. Review the commit it is at now. A commit named below is an earlier one.`,
      filled(own.evidence) ?? said.replace(/\{\{\s*evidence\.[^{}]*\}\}/g, '(no longer recorded)'),
    ].join('\n\n') } }
  }

  /**
   * Whether the steps before the reviewer on this way reach a person, or the
   * end, only through that reviewer or a new version by the writer. A Flow may
   * let a check skip the review, and a person who asks for a review gets one.
   */
  #keepsReview(run: StoredFlowExecution, way: readonly FlowRoundState[], reviewer: string): boolean {
    if (!way.some(round => round.role === reviewer)) return false
    const { roles, rules, complete } = policyOf(run)
    const seen = new Set([reviewer, ...run.rounds.filter(round => round.cards.some(card => this.#writer(run, card))).map(round => round.role)])
    const reached = [way[0]!.role]
    for (const id of reached) {
      if (seen.has(id)) continue
      seen.add(id)
      const next = rules.filter(rule => rule.on === id)
      if (roles.find(role => role.id === id)?.kind === 'person' || Object.hasOwn(complete ?? {}, id) || next.length === 0) return false
      reached.push(...next.map(rule => rule.then.role))
    }
    return true
  }

  #dependenciesOf(run: StoredFlowExecution, round: FlowRoundState): number[] {
    const board = this.#team.stateFor(run.goal)
    return [...new Set(round.cards.flatMap(card => board.intents.find(intent => intent.id === card)?.dependsOn ?? []))]
  }

  /**
   * The rounds that led to a person's step, first to last, as this Run went:
   * a saved Flow names its own checks and helpers. The way starts after the
   * writer, or after another person's step when that came later, unless the
   * people on it are asked for too. Where it went round in a circle it is read
   * without the circle, and a step that such a request opened stands where the
   * step before it stood.
   */
  #wayTo(run: StoredFlowExecution, step: FlowRoundState, people = false): FlowRoundState[] {
    const roles = policyOf(run).roles, way: FlowRoundState[] = []
    for (let at = step; ;) {
      const cause = /^after:(\d+):(.+)$/.exec(at.cause)
      const before = cause ? run.rounds.find(round => round.n === Number(cause[1]) && round.n < at.n) : undefined
      if (!before || before.cards.some(card => this.#writer(run, card))) return way
      if (cause![2] !== REVIEW_AGAIN_RULE) {
        if (!people && roles.find(role => role.id === before.role)?.kind === 'person') return way
        way.splice(0, way.findIndex(round => round.role === before.role) + 1, before)
      }
      at = before
    }
  }

  #reviseReview(run: StoredFlowExecution, step: FlowRoundState, card: number, binding: PersonReviewBinding, feedback: string): ReviewAgain {
    if (binding.refusal) throw new Error(binding.refusal)
    const subject = binding.subjects.length === 1 ? binding.subjects[0] : undefined
    const approval = subject && binding.reviewed?.find(record => record.fact.kind === 'review' && record.fact.by !== PERSON_REVIEWER_ID &&
      record.fact.verdict === 'approve' && record.fact.at === subject.at &&
      record.checkout?.cwd === subject.checkout.cwd && record.checkout.branch === subject.checkout.branch)
    const reader = approval && run.rounds.find(round => round.n === approval.round)
    const writer = subject && this.#cardOf(run.goal, subject.card)
    if (!binding.answers.includes('merged') || !subject || !reader || !writer || writer.run.id !== run.id ||
      !this.#writer(run, subject.card) || bindingsFor(run, writer.round.role).length !== 1) {
      throw new Error('The desk could not verify one approved change and a writer that can send its revision back to this reviewer.')
    }
    // A person who stands between the writer and this step is asked again, as the Flow's own rules ask them.
    const way = this.#wayTo(run, step, true).map(round => round.role)
    const follow = way.includes(reader.role) ? way : [reader.role]
    const route = [writer.round.role, ...follow]
    const rules = policyOf(run).rules
    if (!follow.every((role, index) => rules.some(rule => rule.on === route[index] && rule.then.role === role))) {
      throw new Error('The desk could not verify how the Flow would check and review the writer’s revision.')
    }
    const prior = this.#team.stateFor(run.goal).intents.find(intent => intent.id === subject.card)
    return {
      card, dependsOn: [subject.card], evidence: [], follow,
      then: { role: writer.round.role, title: 'Revise the reviewed change', detail: 'Make the requested changes and commit the revision for review.', ...(prior?.files.length ? { files: prior.files } : {}) },
      revision: { feedback, reviewer: reader.role, from: { card: subject.card, at: subject.at, ...subject.checkout } },
    }
  }

  /** A person authorizes one pass through its checks and review to their next decision, whichever way the Flow takes there. */
  #personRequestOf(run: StoredFlowExecution, cause: string, role: string): number | undefined {
    const after = /^after:(\d+):(.+)$/.exec(cause)
    if (!after) return undefined
    const previous = run.rounds.find(round => round.n === Number(after[1]))
    if (!previous) return undefined
    if (after[2] === REVIEW_AGAIN_RULE) return previous.n
    const origin = run.rounds.find(round => round.n === previous.personRequested)
    const request = origin && run.reviewAgain?.[String(origin.n)]
    if (!origin || !request) return undefined
    const follow = request.follow ?? (request.revision ? [request.revision.reviewer] : [])
    const route = [request.then.role, ...follow, origin.role]
    // The request ends where it was made. What follows that person's answer, and a new repair, are the Flow's own.
    if (previous.role === origin.role) return undefined
    if (policyOf(run).roles.some(one => one.id === role && one.kind === 'agent') && bindingsFor(run, role).some(writes)) return undefined
    // The Flow may take another way than last time: a step further on, or one that was not on it. Such a step belongs to
    // the request once, and so does the way back from it. Going round again is the Flow's own.
    const next = route.indexOf(role)
    if (next >= 0) return next > route.indexOf(previous.role) ? origin.n : undefined
    return run.rounds.some(round => round.n > origin.n && round.personRequested === origin.n && round.role === role) ? undefined : origin.n
  }

  /** What opened a round: the seed, the rule its `after:` cause names, or an earlier "Review again". Null when none can be read. */
  #thenOf(run: StoredFlowExecution, round: FlowRoundState): FlowThen | null {
    const policy = policyOf(run)
    if (round.cause === 'seed') return policy.seed
    const cause = /^after:(\d+):(.+)$/.exec(round.cause)
    if (!cause) return null
    if (cause[2] === REVIEW_AGAIN_RULE) return run.reviewAgain?.[cause[1]!]?.then ?? null
    const previous = run.rounds.find((one) => one.n === Number(cause[1]))
    return policy.rules.find((rule) => rule.id === cause[2] && rule.on === previous?.role && rule.then.role === round.role)?.then ?? null
  }

  /**
   * The card a finding command is bound to: the caller's own Seat, the one
   * the run opened for this card, open, and whether the caller holds the card
   * now, judges (its Agent produces reviews) or writes (it may change files
   * and does not judge). Null for a card no run bound to this caller. Read
   * from the run's journal and the board, never from anything the caller said.
   */
  findingBinding(goal: string, card: number, caller: { readonly runtime: string; readonly sessionId: string }): {
    readonly run: string
    readonly round: number
    readonly role: string
    readonly seat: string
    readonly reviews: boolean
    readonly writer: boolean
    readonly held: boolean
  } | null {
    const found = this.#cardOf(goal, card)
    if (!found || found.run.document.format !== 'agents') return null
    const { run, round } = found
    const role = run.document.flow.roles.find((one) => one.id === round.role)
    if (role?.kind !== 'agent') return null
    const { seat } = this.#seatForCard(run, card)
    if (!seat || seat.closed || seat.restored || seat.session.runtime !== caller.runtime || seat.session.sessionId !== caller.sessionId) return null
    const binding = bindingsFor(run, role.id)[found.slot]
    const intent = this.#team.stateFor(goal).intents.find((one) => one.id === card)
    return {
      run: run.id,
      round: round.n,
      role: round.role,
      seat: String(seat.id),
      reviews: binding ? reviewsIn(binding) : false,
      writer: this.#writer(run, card),
      held: intent?.state === 'claimed' && intent.claim?.runtime === caller.runtime && intent.claim.sessionId === caller.sessionId,
    }
  }

  /**
   * Runs one finding command inside its run's own queue, with the run's
   * finding journal: every entry it writes is persisted to the run's file
   * before `put` answers, by this class and nobody else, and read back from
   * the run as it is when the step runs — never a copy taken when it queued.
   */
  withFindingJournal<T>(id: string, step: (journal: FindingJournal) => Promise<T>): Promise<T> {
    return this.#queue.within(id, () => step({
      entry: (operation) => this.#get(id).findingOps?.[operation] ?? null,
      put: async (entry) => {
        const run = this.#get(id)
        await this.#put({ ...run, findingOps: { ...run.findingOps, [entry.operation]: entry } })
      },
    }))
  }

  /**
   * Runs one publication step inside its run's own queue, with the run's
   * publication journal: every entry it writes is persisted to the run's file
   * before `put` answers, read back from the run as it is when the step runs.
   */
  withPublicationJournal<T>(id: string, step: (journal: PublicationJournal) => Promise<T>): Promise<T> {
    return this.#queue.within(id, () => step({
      round: (round) => this.#get(id).publication?.rounds[String(round)] ?? null,
      entry: (key) => this.#get(id).publication?.ops[key] ?? null,
      entries: () => Object.values(this.#get(id).publication?.ops ?? {}),
      decide: async (round, entries) => {
        const run = this.#get(id)
        const now = run.publication ?? { rounds: {}, ops: {} }
        if (now.rounds[String(round.round)]) return
        const ops = { ...now.ops }
        for (const entry of entries) {
          if (ops[entry.key]) throw new Error('A publication of this round was already journaled under another decision.')
          ops[entry.key] = entry
        }
        await this.#put({ ...run, publication: { rounds: { ...now.rounds, [String(round.round)]: round }, ops } })
      },
      put: async (entry) => {
        const run = this.#get(id)
        const now = run.publication
        if (!now?.ops[entry.key]) throw new Error('Only a journaled publication is written again.')
        await this.#put({ ...run, publication: { ...now, ops: { ...now.ops, [entry.key]: entry } } })
      },
      backfill: async (round, entries) => {
        const run = this.#get(id)
        const now = run.publication
        const was = now?.rounds[String(round.round)]
        if (!now || !was) throw new Error('Only a round this run closed is posted later.')
        if (was.mode === 'batch' && was.backfilled) return
        if (was.mode !== 'local' || round.mode !== 'batch') throw new Error('Only a round kept on the desk is posted later.')
        const ops = { ...now.ops }
        for (const entry of entries) {
          if (ops[entry.key]) throw new Error('A publication of this round was already journaled under another decision.')
          ops[entry.key] = entry
        }
        await this.#put({ ...run, publication: { rounds: { ...now.rounds, [String(round.round)]: round }, ops } })
      },
    }))
  }

  /** Every run with a publication journaled, and its Goal. */
  publicationRuns(): readonly { readonly run: string; readonly goal: string }[] {
    return [...this.#runs.values()].filter((run) => Object.keys(run.publication?.rounds ?? {}).length > 0).map((run) => ({ run: run.id, goal: run.goal }))
  }

  /** A run's publication journal as it stands: a snapshot read that takes no queue. */
  publicationOf(id: string): StoredPublication | null {
    return this.#runs.get(id)?.publication ?? null
  }

  /** A publication by its key, in whichever run journaled it: a snapshot read. */
  publicationEntry(key: string): PublicationEntry | null {
    for (const run of this.#runs.values()) {
      const found = run.publication?.ops[key]
      if (found) return found
    }
    return null
  }

  /** Every run with finding commands journaled but not settled — what a restart has to finish or give up with a reason. */
  pendingFindings(): readonly { readonly run: string; readonly entries: readonly FindingJournalEntry[] }[] {
    return [...this.#runs.values()].flatMap((run) => {
      const entries = Object.values(run.findingOps ?? {}).filter((entry) => entry.state === 'prepared')
      return entries.length > 0 ? [{ run: run.id, entries }] : []
    })
  }

  standDown(goal: string, runtime: string, sessionId: string): string | null {
    for (const run of this.#runs.values()) {
      if (run.goal !== goal) continue
      const operation = run.operations.find((one) => {
        if (one.kind !== 'seat' || !one.seat) return false
        const seat = this.#port.seatOf(one.seat)
        return seat?.session.runtime === runtime && seat.session.sessionId === sessionId
      })
      if (!operation) continue
      if (run.state !== 'running') return run.reason ?? 'this flow run has ended'
      const card = this.#team.stateFor(goal).intents.find((one) => one.id === operation.card)
      if (done(card)) return 'the card this Seat was opened for is finished'
      return null
    }
    return null
  }

  messagingLocked(goal: string): string | null {
    const live = [...this.#runs.values()].find((run) => run.goal === goal && (run.state === 'running' || run.state === 'stalled'))
    if (!live || live.document.format !== 'agents' || live.document.flow.messaging === 'members') return null
    return 'This Goal’s flow runs board-only. Stop the run and start one whose policy allows messages to change this.'
  }

  // -------------------------------------------------------------- writing

  /** Persist first, then hold it in memory, then say so: a failed write changes nothing the desk believes. */
  async #put(run: StoredFlowExecution, afterSave?: () => Promise<void>, clearMentionStop = false): Promise<StoredFlowExecution> {
    /* A kept answer belongs to the stop it was kept at (#998). A run that
       leaves that stop any other way — an extra round authorized, a check run
       again, a person's Stop — drops it here, in the one place every run is
       written. Otherwise a later, unrelated stop would offer an answer given
       for another moment. `continueAnswer` puts it back itself when its
       hand-back fails. */
    const { keptAnswer, phoneDonePending: _pending, ...unkept } = run
    const previous = this.#runs.get(run.id)
    if (previous?.stepProject && previous.state !== 'running' && run.state === 'running' && !await this.#providersCurrent(previous)) {
      throw new StopPending()
    }
    const at = this.#now()
    const departing = run.state !== 'running' && previous?.state !== run.state
    // Stamp the first departure once. Repeated journal writes and restart reads
    // cannot move it; a resumed run clears its current cause, not that history.
    const ending = departing ? {
      endedAt: run.endedAt ?? at,
      currentEndedAt: at,
      end: run.end && run.end !== previous?.end ? run.end :
        run.state === 'stopped' ? { kind: 'stopped' as const, by: 'desk' as const } : { kind: 'stalled' as const },
    } : run.state === 'running' && previous && previous.state !== 'running' ? { end: null, currentEndedAt: null } : {}
    const { mentionStopOnce: _mentionStopOnce, ...base } = run.state === 'stalled' && keptAnswer ? run : unkept
    const marker = !clearMentionStop && run.state === 'stopped' ? run.mentionStopOnce ?? previous?.mentionStopOnce : undefined
    const phoneDonePending = run.state === 'settled' && (departing
      ? run.end?.kind === 'complete' && this.#phoneDoneEnabled()
      : previous?.phoneDonePending === true)
    const next: StoredFlowExecution = { ...base, ...(marker ? { mentionStopOnce: marker } : {}),
      ...(phoneDonePending ? { phoneDonePending: true } : {}), ...ending, updatedAt: at }
    try {
      await this.#files.save(next)
    } catch (error) {
      throw new JournalWriteError(error)
    }
    this.#runs.set(next.id, next)
    // A Run that is over has no Seat left to look at again.
    if (departing) {
      this.#dropLooks((look) => look.run === next.id)
      for (const [seat, of] of this.#starting) if (of.run === next.id) this.#starting.delete(seat)
    }
    if (departing && (next.state === 'stopped' || next.state === 'settled') && next.stepProject) {
      this.#hostJobs.get(next.id)?.abort()
      this.#hostJobs.delete(next.id)
      this.#hostSteps?.consent?.withdraw?.(next.id)
    }
    if (next.stepProject && (next.state === 'stopped' || next.state === 'settled') &&
      (departing || (previous && owesJobOutput(previous))) && !owesJobOutput(next)) this.#hostSteps?.release(next.id)
    this.#syncPullRequestPoll(next.id)
    this.#mentionRunVersions.set(next.id, (this.#mentionRunVersions.get(next.id) ?? 0) + 1)
    if (afterSave) await afterSave()
    this.#port.changed(next.goal, this.runs(next.goal))
    if (next.publication !== previous?.publication) this.#port.publicationChanged?.(next.goal)
    return next
  }

  #operation(run: StoredFlowExecution, key: string, patch: Omit<FlowOperation, 'key'>): StoredFlowExecution {
    const at = this.#now()
    const times = run.operationTimes[key] ?? { preparedAt: at, startedAt: null, finishedAt: null }
    const stamped = {
      ...times,
      ...(patch.state === 'started' && times.startedAt === null ? { startedAt: at } : {}),
      ...((patch.state === 'finished' || patch.state === 'uncertain') && times.finishedAt === null ? { finishedAt: at } : {}),
    }
    const operation: FlowOperation = { key, ...patch }
    const exists = run.operations.some((one) => one.key === key)
    return {
      ...run,
      operations: exists ? run.operations.map((one) => (one.key === key ? operation : one)) : [...run.operations, operation],
      operationTimes: { ...run.operationTimes, [key]: stamped },
    }
  }

  #round(run: StoredFlowExecution, round: FlowRoundState): StoredFlowExecution {
    const exists = run.rounds.some((one) => one.n === round.n)
    return { ...run, rounds: exists ? run.rounds.map((one) => (one.n === round.n ? round : one)) : [...run.rounds, round] }
  }

  #get(id: string): StoredFlowExecution {
    const run = this.#runs.get(id)
    if (!run) throw new Error(`There is no flow run ${id}.`)
    return run
  }

  /** Stops the run for a person, reason persisted before anyone is told. */
  async #stall(id: string, reason: string, end: FlowExecutionEnd = { kind: 'stalled' }): Promise<void> {
    const run = this.#get(id)
    // What fails because the desk is closing is not the Run's: its next start takes it up.
    if (run.state !== 'running' || this.#disposed) return
    await this.#put({ ...run, state: 'stalled', reason, end })
    this.#port.log('a flow run stalled', { run: id, reason })
    this.#team.nudgeRoom(run.goal)
  }

  /**
   * Releases Seats, for a run named by `runId`. `interrupt` — a trigger's
   * run, or a round that failed — interrupts each one's live turn first,
   * keeping what it said: a Seat the run lets go never keeps working
   * unmetered after the run stopped (review #898).
   *
   * A Seat still busy right after that is never tried and abandoned:
   * `#attemptRelease` hands it to the pending-release table instead, which
   * this class's own turn-ended signal (`retryRelease`, wired from the same
   * host event `reArm` answers) retries the moment the Seat is heard from
   * again — no poll, and no bound on how long the wait itself may run,
   * because a released Seat's own turn does end (#1027).
   */
  async #release(goal: string, ids: readonly string[], interrupt: boolean, runId: string, strict = false): Promise<void> {
    if (this.#disposed) { if (strict) throw new Error('The flow is closing before Seat cleanup.'); return }
    const cards = this.#cardsOf(runId)
    for (const id of ids) {
      if (this.#disposed) { if (strict) throw new Error('The flow is closing before Seat cleanup.'); return }
      const record = this.#port.seatOf(id)
      const claim = record ? this.#claimOf(goal, record, cards) : null
      if (interrupt && record) {
        try { await this.#port.settleApprovals?.(record, this.#runs.get(runId)?.state === 'stopped' ? 'Run stopped' : 'Seat released') } catch (error) {
          this.#port.log('a flow Seat’s approvals could not be settled', { goal, seat: id, error: error instanceof Error ? error.message : String(error) })
          if (strict) throw error
        }
        try { await this.#port.interrupt?.(record) } catch (error) {
          this.#port.log('a flow Seat’s turn could not be interrupted', { goal, seat: id, error: error instanceof Error ? error.message : String(error) })
          if (strict) throw error
        }
      }
      await this.#attemptRelease(goal, runId, id, claim, strict)
    }
  }

  /** An unfinished card of a round still going, other than `but`, whose every Seat is closed: nobody can take it up again. */
  #unheldCard(run: StoredFlowExecution, but: number): number | null {
    const open = new Set(run.rounds.filter((round) => round.state !== 'closed' && round.n > (run.intake?.supersededThrough ?? 0)).flatMap((round) => round.cards))
    for (const card of this.#team.stateFor(run.goal).intents) {
      if (card.id === but || !open.has(card.id) || done(card)) continue
      const seats = run.operations.flatMap((one) => one.kind === 'seat' && one.card === card.id && one.seat ? [one.seat] : [])
      if (seats.length > 0 && seats.every((id) => this.#port.seatOf(id)?.closed)) return card.id
    }
    return null
  }

  /** Every card any round of this run has ever owned — the only cards a claim of its own Seats is ever allowed to name. */
  #cardsOf(runId: string): readonly number[] {
    return [...new Set((this.#runs.get(runId)?.rounds ?? []).flatMap((round) => round.cards))]
  }

  /**
   * The card and the claim a Seat held when a release was asked for it —
   * captured once, at hand-off, so a retry can tell "still the same work"
   * from "given something new while it waited" (#1027 ownership check). Null
   * when the Seat named no card at all, or when it now names a card that was
   * never one of this run's own — a person's own hand-assignment, made to a
   * Seat this run still happens to see as open, is never mistaken for a
   * claim of this run's to give up (review #1050 finding 2).
   */
  #claimOf(goal: string, record: SeatRecord, cards: readonly number[]): PendingSeatClaim | null {
    const intent = this.#team
      .stateFor(goal)
      .intents.find((one) => one.claim?.runtime === record.session.runtime && one.claim?.sessionId === record.session.sessionId && cards.includes(one.id))
    return intent ? { card: intent.id, runtime: record.session.runtime, sessionId: record.session.sessionId } : null
  }

  /** Whether a Seat's claim, read now, is still exactly the one captured at hand-off. */
  #claimStillHeld(goal: string, record: SeatRecord, claim: PendingSeatClaim, cards: readonly number[]): boolean {
    const now = this.#claimOf(goal, record, cards)
    return now !== null && now.card === claim.card && now.runtime === claim.runtime && now.sessionId === claim.sessionId
  }

  /**
   * One attempt to release a Seat: called at hand-off (`#release`) and again
   * on every retry (`retryRelease`, the restart sweep). A Seat gone, or
   * holding different work now than the claim it was asked to give up, is
   * dropped rather than released — never a Seat mid-work it was just handed
   * (#1027 ownership check). A Seat found (or caught, on the actual call)
   * still busy is deferred, not logged as a dead end: `GoalPlane.release`
   * refusing a busy Seat, including one a new turn started on between this
   * check and the call, is exactly the case that must not become a log line
   * and nothing else.
   */
  async #attemptRelease(goal: string, runId: string, id: string, claim: PendingSeatClaim | null, strict = false): Promise<void> {
    if (this.#disposed) return
    const record = this.#port.seatOf(id)
    if (!record || record.closed) {
      await this.#settlePending(id)
      return
    }
    if (claim && !this.#claimStillHeld(goal, record, claim, this.#cardsOf(runId))) {
      this.#port.log('a flow Seat’s release was dropped: it holds different work now', { goal, seat: id })
      await this.#settlePending(id)
      return
    }
    if (this.#port.busy?.(record)) {
      await this.#deferRelease(goal, runId, id, claim)
      return
    }
    try {
      await this.#port.release(goal, id)
      await this.#settlePending(id)
    } catch (error) {
      // Typed, not guessed at: a new turn started on this Seat between the
      // check above and this very call is answered with the same refusal a
      // Seat found busy up front is, and it deserves the same fate — waited
      // out, never a log line and nothing else (#1027).
      if (error instanceof SeatBusyRefusal) {
        await this.#deferRelease(goal, runId, id, claim)
        return
      }
      this.#port.log('a flow Seat could not be released', { goal, seat: id, error: error instanceof Error ? error.message : String(error) })
      if (strict) throw error
      await this.#settlePending(id)
    }
  }

  /**
   * Records a Seat's release as pending its turn ending, and starts the one
   * timer this whole mechanism owns: not a retry, only the point past which
   * silence stops being acceptable (`#onReleaseOverdue`, `RELEASE_STALL_MS`).
   * A Seat already pending keeps its first entry — and the timer already
   * running for it — rather than restarting the clock on every retry that
   * still finds it busy.
   */
  async #deferRelease(goal: string, runId: string, id: string, claim: PendingSeatClaim | null): Promise<void> {
    if (this.#disposed || this.#pendingReleases.has(id)) return
    const timer = setTimeout(() => void this.#onReleaseOverdue(id), this.#releaseStallMs)
    this.#pendingReleases.set(id, { goal, run: runId, claim, timer, startedAt: this.#now() })
    this.#port.changed(goal, this.runs(goal))
  }

  /**
   * Clears a Seat's pending release, wherever it ended: released, dropped,
   * or logged as a plain failure. Nothing is written here — the note a
   * pending release added was never stored (`#projectExecution`), so
   * removing the entry is the whole of "clearing" it; anyone reading this
   * run next simply stops seeing it appended. Still told, in case anything
   * is watching this run's read and would otherwise not see it change.
   */
  async #settlePending(id: string): Promise<void> {
    const pending = this.#pendingReleases.get(id)
    if (!pending) return
    clearTimeout(pending.timer)
    this.#pendingReleases.delete(id)
    this.#port.changed(pending.goal, this.runs(pending.goal))
  }

  /**
   * The host's own turn-ended signal, answered wherever a release is
   * waiting on it — the same event `reArm` answers, from the same call
   * (`Flows.retryRelease`), never a poll of this class's own. A session this
   * class holds nothing pending for is a no-op straight through. Never
   * called from inside a run's own queue — always the run's own, since
   * `#attemptRelease` may write the run it retries on.
   */
  retryRelease(runtime: string, sessionId: string): void {
    if (this.#disposed) return
    for (const [id, pending] of [...this.#pendingReleases]) {
      const record = this.#port.seatOf(id)
      if (record && record.session.runtime === runtime && record.session.sessionId === sessionId) {
        void this.#queue.within(pending.run, () => this.#attemptRelease(pending.goal, pending.run, id, pending.claim))
      }
    }
  }

  /**
   * The sentence a pending release adds to a run's read, naming the card and
   * the Seat: the plain waiting line before `RELEASE_STALL_MS`, or the
   * overdue one after it, `overdue` telling which. Shared by
   * `#onReleaseOverdue` (which uses it once, to stall a still-running run)
   * and `#projectExecution` (which asks for it fresh on every read, as
   * `pendingReleaseNote`, `overdue` recomputed each time from
   * `pending.startedAt` — never written down anywhere, so a restart losing
   * every in-memory pending entry never leaves a stale sentence behind:
   * review #1050 finding 3).
   */
  #sentenceFor(seatId: string, pending: PendingRelease, overdue: boolean): string {
    const record = this.#port.seatOf(seatId)
    const seatName = record ? (this.#port.presentationOf?.(record.session.runtime) ?? record.session.runtime) : 'a Seat'
    if (!overdue) {
      const cardText = pending.claim ? `card #${pending.claim.card}` : 'a card'
      return `Waiting for ${seatName}’s turn to end before releasing ${cardText}.`
    }
    const cardText = pending.claim ? `Card #${pending.claim.card}` : 'A card'
    const doneWith = pending.claim ? `card #${pending.claim.card}` : 'the card'
    return `${cardText} is still claimed by ${seatName}, whose turn has not ended, so it could not be released. Stop that Seat’s turn, or release ${doneWith} by hand.`
  }

  /**
   * Past `RELEASE_STALL_MS` with no turn-ended signal: the wait itself does
   * not stop, but a still-running run stalls with the overdue sentence, so a
   * person reads it wherever they are looking (#1027). Any other run needs
   * no write here at all — its own read already grows `pendingReleaseNote`
   * the moment `#sentenceFor` is next asked for it, purely from
   * `pending.startedAt` — but is still told its read now differs, since
   * nothing else would say so. Fired from its own timer, so — like
   * `retryRelease` — it holds no queue of its own and takes the run's here.
   */
  async #onReleaseOverdue(id: string): Promise<void> {
    if (this.#disposed) return
    const pending = this.#pendingReleases.get(id)
    if (!pending) return
    await this.#queue.within(pending.run, async () => {
      const run = this.#runs.get(pending.run)
      if (!run) return
      if (run.state === 'running') await this.#stall(pending.run, this.#sentenceFor(id, pending, true))
      else this.#port.changed(run.goal, this.runs(run.goal))
    })
  }

  /**
   * `reason` is never touched by a pending release — it stays exactly the
   * stored value, so any surface reading only `reason` always sees what
   * actually stopped or settled the run. A pending release's own sentence is
   * instead projected as `pendingReleaseNote`, a separate field computed
   * fresh on every read from whatever is still in `#pendingReleases` right
   * now: nothing about it is ever stored, so a restart that drops every
   * pending entry (because the process holding them is gone) never leaves a
   * stale sentence behind with no real reason to fall back to (review #1050
   * finding 3, rounds 2 and 3 — round 2 appended it to `reason` itself,
   * which then never reached a room's live line for a `settled` or a
   * trigger-stopped run, since neither reads `flowExecution.reason` for its
   * own stop text). Present whatever `state` reads: a question-stalled run
   * never has a pending release to begin with (finding 1), so this is never
   * fabricated for one, but a run stalled by `#onReleaseOverdue` itself keeps
   * showing it — the release really is still pending on it.
   */
  #projectExecution(run: StoredFlowExecution): FlowExecution {
    const base = projectExecution(run)
    const available = this.#hostSteps?.available
    const steps = available && base.steps?.map(event => event.phase !== 'terminal' || !event.output.artifactFacts ? event : {
      ...event, output: { ...event.output, artifactFacts: event.output.artifactFacts.map(fact => ({ ...fact, available: available(fact) })) },
    })
    let keptAnswer = run.keptAnswer
    if (keptAnswer) {
      const card = this.#team.stateFor(run.goal).intents.find((one) => one.id === keptAnswer!.card)
      const seat = this.#port.seatOf(keptAnswer.seat)
      const unheld = this.#unheldCard(run, keptAnswer.card)
      const refusal = this.#continued(run) ? 'A newer Run continues this one. Answer work on that Run instead.'
        : !card || done(card) ? cardFinishedAnswer(keptAnswer.card)
        : !seat || seat.closed ? missingAnswerSeat(keptAnswer.card, Boolean(seat))
        : unheld !== null ? unheldAnswer(unheld) : null
      keptAnswer = { ...keptAnswer, canContinue: refusal === null, refusal }
    }
    const note = [...this.#pendingReleases.entries()]
      .filter(([, pending]) => pending.run === run.id)
      .map(([seatId, pending]) => this.#sentenceFor(seatId, pending, this.#now() - pending.startedAt >= this.#releaseStallMs))
      .join(' ')
    return { ...base, ...(steps ? { steps } : {}), ...(keptAnswer ? { keptAnswer } : {}), ...(note ? { pendingReleaseNote: note } : {}) }
  }

  // ---------------------------------------------------------------- start

  #continued(run: StoredFlowExecution): boolean {
    return [...this.#runs.values()].some(next => next.goal === run.goal && next.continues === run.id)
  }

  async #fetchBase(run: StoredFlowExecution, root: string, base: FlowBase): Promise<StoredFlowExecution> {
    if (!this.#port.fetchBase) throw new Error('This desk cannot fetch a Flow base. No work was started.')
    // The intent must survive even if the process exits after Git succeeds and before its pin is saved.
    await this.#put(this.#operation({ ...run, baseRoot: root }, 'fetch-base', { kind: 'round', state: 'started', card: null, seat: null }))
    const pin = await this.#port.fetchBase(root, base, run.id)
    if (pin.remote !== base.remote || pin.branch !== base.branch || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(pin.at)) {
      throw new Error('The fetched Flow base could not be pinned to a commit. No work was started.')
    }
    return this.#put(this.#operation({ ...this.#get(run.id), base: pin }, 'fetch-base', { kind: 'round', state: 'finished', card: null, seat: null }))
  }

  #pendingBaseDrop(run: StoredFlowExecution): StoredFlowExecution {
    return run.baseRoot ? this.#operation(run, 'drop-base', { kind: 'round', state: 'started', card: null, seat: null }) : run
  }

  async #dropBase(run: StoredFlowExecution): Promise<void> {
    if (!run.baseRoot) return
    if (!this.#port.dropBase) throw new Error('This desk cannot remove an aborted Flow base ref.')
    // Deleting an absent ref is safe too: a crash may leave only the completion write pending.
    await this.#port.dropBase(run.baseRoot, run.id)
    await this.#put(this.#operation(this.#get(run.id), 'drop-base', { kind: 'round', state: 'finished', card: null, seat: null }))
  }

  /** Only a durable refusal before adoption makes deleting this run’s ref conclusive. */
  async #abortBaseStart(id: string, error: unknown): Promise<void> {
    const run = this.#runs.get(id)
    if (!run?.baseRoot || run.rounds.length || run.operations.some((op) => op.key === 'start' && op.state === 'finished') ||
      (!run.intake && this.#port.goalsOf(id).length)) return
    try {
      const reason = error instanceof Error ? error.message : String(error)
      const stopped = await this.#put(this.#pendingBaseDrop({ ...run, state: 'stopped', reason }))
      await this.#dropBase(stopped)
    } catch (failure) {
      // If the journal is gone too, recovery must treat the fetch as uncertain; it cannot repeat it.
      this.#port.log('an aborted Flow base start could not be cleaned up', { run: id, error: failure instanceof Error ? failure.message : String(failure) })
    }
  }

  /**
   * A start that never recorded its Goal: the Goal is looked for by its origin before another could ever be made, and
   * the Run is settled by what is found. More than one stalls it; none stops it with `why`, since nothing outside the
   * desk happened; one is the Run's own, and the Run is returned with it. Shared by a restart that finds a start half
   * done and by a start whose Goal could not be made while the desk was up.
   */
  async #settleStart(id: string, why: string): Promise<StoredFlowExecution | null> {
    const run = this.#get(id)
    const goals = this.#port.goalsOf(id)
    if (goals.length > 1) {
      await this.#put({ ...run, state: 'stalled', reason: 'More than one Goal claims this run. Keep one, then start a new run.' })
      return null
    }
    if (goals.length === 0) {
      const stopped = await this.#put(this.#pendingBaseDrop(this.#operation({ ...run, state: 'stopped', reason: why },
        'start', { kind: 'round', state: 'finished', card: null, seat: null })))
      await this.#dropBase(stopped)
      return null
    }
    return this.#put(this.#operation({ ...run, goal: goals[0]! }, 'start', { kind: 'round', state: 'finished', card: null, seat: null }))
  }

  /** The Goal a failed start turned out to have, or null once the Run was ended for what went wrong. */
  async #settleFailedStart(id: string, error: unknown): Promise<string | null> {
    const run = this.#runs.get(id)
    // Ended already by the base's own cleanup, or never journaled.
    if (!run || run.state !== 'running' || run.goal !== '') return null
    try {
      return (await this.#settleStart(id, error instanceof Error ? error.message : String(error)))?.goal ?? null
    } catch (failure) {
      // The journal could not be written either: the restart's own reconciliation is what is left.
      this.#port.log('a Flow start that failed could not be settled', { run: id, error: failure instanceof Error ? failure.message : String(failure) })
      return null
    }
  }

  async startGoal(request: FlowStartRequest): Promise<FlowExecution> {
    if (request.continues) {
      const earlier = this.#runs.get(request.continues)
      if (!earlier?.goal) throw new Error('The earlier Run is no longer recorded. Start a new Team.')
      return this.#queue.within(`continue:${earlier.goal}`, () => this.#queue.within(earlier.id, () => this.#startGoal(request)))
    }
    return this.#startGoal(request)
  }

  async #startGoal(request: FlowStartRequest): Promise<FlowExecution> {
    const refused = this.refusal()
    if (refused) throw new Error(refused)
    if (request.compiled.document.format !== 'agents') throw new Error('Only a flow in the Agent format starts a new Goal. Update this flow first.')
    if (request.lead && (!request.requireHeld || !this.#lead)) throw new Error('lead-start-not-approved')
    const errors = request.compiled.problems.filter((one) => one.level === 'error')
    if (errors.length) throw new Error(`This flow will not run yet:\n${errors.map((one) => `• ${one.at}: ${one.text}`).join('\n')}`)
    if (request.lead) await this.#lead!.validateStart?.(request.lead)
    const policy = request.compiled.document.flow
    const earlier = request.continues ? this.#get(request.continues) : null
    if (earlier) {
      if (this.#continued(earlier)) throw new Error('A newer Run continues this one. Start work on that Run instead.')
      if (!sameCanonicalPath(this.#team.stateFor(earlier.goal).root, request.root)) throw new Error('This Team belongs to another project.')
      const board = this.#team.stateFor(earlier.goal)
      if (request.cwd && !sameCanonicalPath(board.cwd ?? board.root, request.cwd)) throw new Error('This Team’s checkout changed. Review the dry run again before starting.')
      if (request.goal || request.target) throw new Error('Run again uses the earlier Run’s Team. Review its start again.')
      if (!this.#port.reserveContinuation) throw new Error('This desk cannot start another Run on this Team.')
      const siblings = [...this.#runs.values()].filter(one => one.goal === earlier.goal)
      if (siblings.some(one => one.state === 'running' || one.state !== 'stopped' && one.operations.some(op => op.state === 'started' || op.state === 'uncertain'))) {
        throw new Error('This Team still has a running or interrupted operation. Stop it or review the check before starting another Run.')
      }
      if (this.#port.seatsOn(earlier.goal).some(seat => this.#port.busy?.(seat))) throw new Error('A Seat on this Team is still inside a turn. Wait for it before starting another Run.')
      const dispatch = this.#port.canDispatch(earlier.goal)
      if (!dispatch.ok) throw new Error(dispatch.reason)
    }
    const vars: Record<string, string> = {}
    for (const input of policy.inputs) vars[input.id] = request.vars?.[input.id] ?? input.default ?? ''
    if ((request.requireHeld === true) !== (request.authorization.start === 'front-door')) {
      throw new Error('This start’s held-seat policy does not match where it came from. Review the dry run again before starting.')
    }
    if (request.goal && !request.requireHeld) throw new Error('Only a front-door start reuses an existing Goal.')
    if (request.target && !request.requireHeld) throw new Error('Only a front-door start names what it works on.')
    // A Goal made by a person was never pinned to a commit, so a review of one starts a Goal of its own.
    if (request.goal && request.target?.head) throw new Error(REVIEW_OWN_GOAL)
    if (policy.base && (request.goal || request.target)) throw new Error('A Flow with a remote base starts a new Goal from the project. Remove base to review a target or reuse a Goal.')
    if (request.goal && !this.#port.reserveGoal) throw new Error('This desk cannot reuse a Goal for a run.')
    const id = `flow-${this.#now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const at = this.#now()
    // The start is journaled before the Goal exists — or before an empty one is reserved — so a restart finds the Goal by this run rather than making or reserving another.
    let run: StoredFlowExecution = {
      ...(request.lead ? { lead: structuredClone(request.lead) } : {}),
      version: 2, id, goal: '', document: request.compiled.document, state: 'running', rounds: [], operations: [],
      ...(request.compiled.pluginSource || policy.roles.some(role => role.kind === 'job' || role.kind === 'consent') ? { stepProject: request.root } : {}),
      legacyRun: null, reason: null, compiled: request.compiled, source: request.source, sourcePath: request.sourcePath,
      vars, startedAt: at, updatedAt: at, authorization: request.authorization, operationTimes: {},
      revision: flowRevision(request.compiled.document), continues: request.continues ?? null,
      brief: policy.inputs.some((input) => input.id === 'brief') ? vars['brief']! : null,
      endedAt: null, currentEndedAt: null, end: null, attended: request.attended !== false,
      ...(request.overrides && Object.keys(request.overrides).length ? { overrides: structuredClone(request.overrides) } : {}),
      // The person's answer at start, so a restart never asks it again.
      ...(request.independent?.length ? { independent: [...request.independent] } : {}),
      ...(request.independentRuntimes ? { independentRuntimes: structuredClone(request.independentRuntimes) } : {}),
      // Written before the first dispatch, and frozen for the life of the run.
      findings: startingFindings(policy),
      // Frozen with it: every Seat this run ever opens holds its ceiling, later and recovered rounds too.
      ...(request.requireHeld ? { requireHeld: true as const } : {}),
      // What the dialog showed for a Seat nobody chose a model for: later rounds open on it too.
      ...(request.starts ? { starts: structuredClone(request.starts) } : {}),
      ...(request.goal ? { reserving: { goal: request.goal.id, revision: request.goal.revision } } : {}),
      ...(request.target ? { target: request.target } : {}),
      ...(request.startedBy ? { startedBy: startedByOf(request.startedBy) } : {}),
    }
    try {
      if (policy.base) run = await this.#fetchBase(run, request.cwd ?? request.root, policy.base)
      run = await this.#put(this.#operation(run, 'start', { kind: 'round', state: 'started', card: null, seat: null }))
    } catch (error) {
      await this.#abortBaseStart(id, error)
      throw error
    }
    if (run.lead) await this.#lead!.validateStart?.(run.lead)
    const base = run.base
    let goal: { readonly id: string }
    let kept = false
    if (earlier) {
      try {
        await this.#port.reserveContinuation!({ goal: earlier.goal, run: id, root: request.root,
          previous: [...this.#runs.values()].filter(one => one.goal === earlier.goal).map(one => one.id) })
      } catch (error) {
        await this.#letGo(id, earlier.goal)
        await this.#abortBaseStart(id, error)
        await this.#put(this.#operation({ ...this.#get(id), state: 'stopped', reason: error instanceof Error ? error.message : String(error) }, 'start', { kind: 'round', state: 'finished', card: null, seat: null }))
        throw error
      }
      goal = { id: earlier.goal }
    } else if (request.goal) {
      try {
        await this.#port.reserveGoal!({ goal: request.goal.id, revision: request.goal.revision, run: id, operation: 'start', root: request.root })
      } catch (error) {
        // Nothing outside the desk happened: no Goal, no Seat, no lane. The refusal stands as the run's reason.
        const reason = error instanceof Error ? error.message : String(error)
        await this.#put(this.#operation({ ...this.#get(id), state: 'stopped', reason }, 'start', { kind: 'round', state: 'finished', card: null, seat: null }))
        // A reservation that landed before the refusal was said is this run's to let go: the run never starts.
        await this.#letGo(id, request.goal.id)
        throw error
      }
      goal = { id: request.goal.id }
    } else {
      // Asked right before the Goal is written, so until it has passed there is no Goal.
      let writing = false
      const stillAllowed = request.stillAllowed && ((): void => { request.stillAllowed!(); writing = true })
      try {
        goal = await this.#port.createGoal({
          root: request.root, ...(request.cwd ? { cwd: request.cwd } : {}), sentence: request.sentence.trim() || policy.name,
          origin: { kind: 'flow', run: id },
          ...(request.expectedFolder ? { expectedFolder: request.expectedFolder } : {}),
          ...(stillAllowed ? { stillAllowed } : {}),
          // Every Seat of a review of a branch, a pull request or a diff works at the commit its preview resolved.
          ...(base || request.lead?.base || request.target?.head ? { at: base?.at ?? request.lead?.base ?? request.target!.head! } : {}),
        })
      } catch (failure) {
        let error: unknown = failure
        // A project closed while this waited fails on its folder first. What the person did is the reason to give.
        if (stillAllowed && !writing) try { request.stillAllowed!() } catch (refusal) { error = refusal }
        await this.#abortBaseStart(id, error)
        // With no base that had nothing to clean up, and the Run would stay journaled as running with no Goal:
        // "starting" to whoever asks after it, until a restart. It is settled now, the way a restart settles it. A Goal
        // that was made before the call failed is found and kept, and the start goes on from it.
        const made = await this.#settleFailedStart(id, error)
        if (made === null) throw error
        goal = { id: made }
        kept = true
      }
    }
    run = await this.#put(this.#operation({ ...this.#get(id), goal: goal.id }, 'start', { kind: 'round', state: 'finished', card: null, seat: null }))
    const opening = this.#queue.within(id, () => this.#afterStart(id))
    if (request.returnAfterCreate) {
      void opening.catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error)
        return this.#queue.within(id, () => this.#stall(id, reason))
      }).catch((error: unknown) => {
        this.#port.log('a new flow could not record its start failure', { run: id, error: error instanceof Error ? error.message : String(error) })
      })
      return this.#projectExecution(run)
    }
    // A Goal that was kept after its creation failed may have no board behind it yet. Opening then fails outside any
    // round, and the Run would read as running with no step until a restart: it is stalled with what went wrong.
    if (kept) await opening.catch((error: unknown) => this.#queue.within(id, () => this.#stall(id, error instanceof Error ? error.message : String(error))))
    else await opening
    return this.#projectExecution(this.#get(id))
  }

  /**
   * The Runs this one goes on from that stopped short: a Seat of theirs still holding a card lets go of it, as it
   * does at Stop. Nobody works those cards any more, and until then their files are refused to the new Run's agents.
   */
  async #releaseEarlier(run: StoredFlowExecution): Promise<void> {
    for (const earlier of [...this.#runs.values()]) {
      if (earlier.id === run.id || earlier.goal !== run.goal || earlier.state !== 'stalled') continue
      const cards = this.#cardsOf(earlier.id)
      const holding = this.#port.seatsOn(run.goal)
        .filter((seat) => earlier.rounds.some((round) => round.seats.includes(String(seat.id))) && this.#claimOf(run.goal, seat, cards) !== null)
      await this.#release(run.goal, holding.map((seat) => String(seat.id)), false, earlier.id)
    }
  }

  /** Board policy, then the seed round. Shared by a fresh start and a restart that finds the start half done. */
  async #afterStart(id: string): Promise<void> {
    const run = this.#get(id)
    if (run.continues) await this.#releaseEarlier(run)
    if (run.lead) {
      if (!this.#lead) throw new Error('lead-guard-unavailable')
      await this.#lead.bind(run)
      if (!await this.#mayDispatch(id)) return
    }
    const policy = policyOf(run)
    // Visible and fixed for the life of the run: board-only unless the policy said members.
    this.#team.setMessaging(run.goal, policy.messaging === 'members')
    await this.#open(id, policy.seed, { key: 'seed', evidence: [] }, [])
  }

  /**
   * Opens a round the run itself decided on — its seed, or what a finished
   * round's rule named — and when that cannot happen, stalls the run with
   * the refusal as its reason. Never a run that reads "running" while
   * nothing is: the person sees why it stopped and what to do.
   */
  async #open(id: string, then: FlowThen, cause: { readonly key: string; readonly evidence: readonly string[] }, dependsOn: readonly number[]): Promise<void> {
    try {
      const run = this.#get(id)
      if (this.#stopRequests.has(id) || this.#disposed || run.state !== 'running') return
      if (run.stepProject && !await this.#providersCurrent(run)) return
      // A hold is a rule decision, not a successful round opening. In particular
      // a second look must always receive the new round it asked to open.
      const fromReview = dependsOn.length > 0 ? run.rounds.find(round => round.role === 'review' && dependsOn.every(card => round.cards.includes(card))) : undefined
      if (run.lead && then.role === 'implement' && fromReview && !run.rounds.some(round => round.cause === cause.key)) {
        const acceptance = await this.#readLeadAcceptance(run)
        const canRerun = acceptance?.checksCouldNotRun && await this.#canRerunLeadChecks(run)
        if (this.#stopRequests.has(id) || this.#get(id).state !== 'running') return
        if (canRerun) {
          await this.#put(this.#operation({ ...this.#get(id), reason: 'Waiting for the required checks to run again.' }, leadCheckWaitKey(fromReview.n),
            { kind: 'round', state: 'finished', card: null, seat: null }))
          return
        }
        if (acceptance?.checksReadyForReview && run.operations.some(operation => operation.key === leadCheckWaitKey(fromReview.n))) {
          const review = policyOf(run).rules.find(rule => rule.on === 'implement' && rule.then.role === 'review')?.then
          if (review) then = review
        }
      }
      await this.#openRound(id, then, cause, dependsOn)
    } catch (error) {
      // The Stop ahead of this step ends the run, saying why; this is not a round that could not open.
      if (error instanceof StopPending) return
      const reason = error instanceof Error ? error.message : String(error)
      this.#port.log('a flow run could not open a round', { run: id, round: then.role, error: reason })
      // The run's own journal would not take a write: nothing outside the
      // desk happened for this step, so the next notice retries it — a stall
      // would be one more write to the same journal.
      if (error instanceof JournalWriteError) return
      try {
        await this.#stall(id, reason)
      } catch (stalling) {
        this.#port.log('a flow run could not record why it stopped', { run: id, error: stalling instanceof Error ? stalling.message : String(stalling) })
      }
    }
  }

  async #readLeadAcceptance(run: StoredFlowExecution): Promise<LeadAcceptanceResult | null> {
    try { return await this.#lead?.acceptance?.(run) ?? null }
    catch (error) {
      this.#port.log('Lead acceptance evidence could not be read; keeping the Flow transition', { run: run.id, error: String(error) })
      return null
    }
  }
  async #canRerunLeadChecks(run: StoredFlowExecution): Promise<boolean> {
    try { return await this.#lead?.canRerunChecks?.(run) ?? false }
    catch (error) {
      this.#port.log('Lead check actions could not be read; keeping the repair transition', { run: run.id, error: String(error) })
      return false
    }
  }

  // ------------------------------------------------------- trigger starts

  /**
   * A trigger's run, under the id its firing reserved, on the trigger's own
   * Goal: made once, found again by every retry of the same firing. It
   * attaches only to the Goal whose persisted origin names this trigger and
   * firing and that holds no other run, re-reads the frozen closure the arm
   * consented to and compiles from it — phase 6's own compilation, checks,
   * round journal and seating; never a person's start token — and opens its
   * seed round's cards with dispatch **held**: no Seat opens, no card is
   * handed over and no check runs until `resumeTriggered`. A closure that no
   * longer matches the arm makes the run stopped, with the reason, and
   * dispatches nothing.
   */
  async startTriggered(request: TriggerStartRequest): Promise<FlowExecution> {
    const refused = this.refusal(request.goal)
    if (refused) throw new Error(refused)
    const triggered = this.#triggered
    if (!triggered) throw new Error('Trigger runs are not available on this desk.')
    if (!TRIGGER_RUN_ID.test(request.id)) throw new TriggerRefusal('A trigger’s run id is not one the desk reserves.')
    return this.#queue.within(request.id, async () => {
      const existing = this.#runs.get(request.id)
      if (existing) {
        if (existing.goal !== request.goal || existing.intake?.key !== request.key) {
          throw new TriggerRefusal('Another run already holds this trigger’s reserved id. Nothing was adopted.')
        }
        if (existing.state === 'running' && existing.rounds.length === 0) {
          // A saved pin can precede adoption; use that commit even offline, never fetch again.
          if (!existing.operations.some((op) => op.key === 'start')) {
            if (policyOf(existing).base && !existing.base) throw new TriggerRefusal(BASE_FETCH_UNCERTAIN)
            await this.#put(this.#operation(existing, 'start', { kind: 'round', state: 'finished', card: null, seat: null }))
          }
          await this.#afterStart(request.id)
        }
        return this.#projectExecution(this.#get(request.id))
      }
      const origin = triggered.originOf(request.goal)
      if (origin?.kind !== 'trigger' || origin.trigger !== request.definition.id || origin.event !== request.key) {
        throw new TriggerRefusal('This Goal was not opened by this trigger firing, so its run is not attached to it.')
      }
      if ([...this.#runs.values()].some((one) => one.goal === request.goal)) {
        throw new TriggerRefusal('This Goal already has a run. A trigger’s run attaches only to its own new Goal.')
      }
      const closure = await triggered.freeze(request.root, request.definition)
      if (!closure.preview || 'lead' in request.definition.opens) throw new TriggerRefusal('A Lead trigger drafts a plan for approval; it cannot start a Flow.')
      const compiled = closure.preview.compiled
      if (compiled.document.format !== 'agents') throw new TriggerRefusal('Only a flow in the Agent format runs from a trigger.')
      const policy = compiled.document.flow
      // Whether a seat can be taken right now is read again when the run seats, never taken for a changed closure.
      const errors = [...compiled.problems, ...closure.preview.problems].filter((one) => one.level === 'error' && !one.availability)
      const reason = closure.digest !== request.closureDigest || closure.problems.length > 0 || errors.length > 0 ? TRIGGER_CLOSURE_CHANGED : null
      const vars: Record<string, string> = {}
      // Only the flow's own defaults: no title, body or comment from outside becomes a variable.
      for (const input of policy.inputs) vars[input.id] = input.default ?? ''
      const at = this.#now()
      let run: StoredFlowExecution = {
        version: 2, id: request.id, goal: request.goal, document: compiled.document, attended: false,
        state: reason ? 'stopped' : 'running', rounds: [], operations: [], legacyRun: null, reason,
        ...(compiled.pluginSource || policy.roles.some(role => role.kind === 'job' || role.kind === 'consent') ? { stepProject: request.root } : {}),
        compiled, source: closure.source, sourcePath: null, vars, startedAt: at, updatedAt: at,
        revision: flowRevision(compiled.document), continues: null,
        brief: policy.inputs.some((input) => input.id === 'brief') ? vars['brief']! : null,
        endedAt: null, currentEndedAt: null, end: null,
        authorization: {
          sourceDigest: sourceDigest(closure.source),
          commandDigest: sourceDigest(JSON.stringify(closure.preview.commands)),
          approvedAt: at,
        },
        operationTimes: {},
        // The narrower of the trigger's and the flow's loop limits, frozen for the life of the run.
        findings: { ...startingFindings(policy), budget: effectiveBudget(request.definition.budget, policy.budget) },
        intake: {
          key: request.key, trigger: request.definition.id, closureDigest: request.closureDigest,
          dispatchHeld: true, again: request.definition.again,
        },
      }
      try {
        if (!reason && policy.base) run = await this.#fetchBase(run, request.root, policy.base)
        await this.#put(this.#operation(run, 'start', { kind: 'round', state: 'finished', card: null, seat: null }))
      } catch (error) {
        await this.#abortBaseStart(request.id, error)
        throw error
      }
      if (!reason) await this.#afterStart(request.id)
      return this.#projectExecution(this.#get(request.id))
    })
  }

  /**
   * A later firing's round on a trigger's run: its dispatch held first, then
   * the round opened under the firing's own cause, so a retry finds it rather
   * than opening another. A run that settled after its last round takes it
   * (the Goal is still open); one a person stopped, or that stopped for a
   * person, does not — the firing is recorded and the person decides.
   */
  againTriggered(id: string, key: string, evidence: readonly string[]): Promise<FlowRoundState> {
    return this.#queue.within(id, async () => {
      let run = this.#get(id)
      if (this.#continued(run)) throw new TriggerRefusal('A newer Run continues this one. Start work on that Run instead.')
      if (!run.intake) throw new TriggerRefusal('This run was not started by a trigger.')
      const cause = `cause:intake:${key}`
      const existing = run.rounds.find((one) => one.cause === cause)
      if (existing && existing.state !== 'opening') return existing
      if (!existing) await this.#refuseHostOverlap(run)
      const then = run.intake.again
      if (!then) throw new TriggerRefusal('This trigger opens no later round, so the new work was recorded for a person to decide.')
      if (run.state === 'stopped' || run.state === 'stalled') {
        throw new TriggerRefusal(`This Goal’s run is ${run.state === 'stopped' ? 'stopped' : 'waiting for a person'}, so the new work was recorded for a person to decide.`)
      }
      run = await this.#put({
        ...run, state: 'running', reason: run.state === 'settled' ? null : run.reason,
        intake: { ...run.intake, dispatchHeld: true },
      })
      return this.#openRound(id, then, { key: cause, evidence }, [])
    })
  }

  /**
   * Lets a trigger's run dispatch: its firing is durably recorded and every
   * gate allowed it. Idempotent; a run that is not running only has its hold
   * cleared. The run then advances exactly as it would have — a held round's
   * Seats opened, its cards handed over, its checks run.
   */
  resumeTriggered(id: string): Promise<void> {
    return this.#queue.within(id, async () => {
      const run = this.#get(id)
      if (this.#continued(run)) return
      if (!run.intake) throw new TriggerRefusal('This run was not started by a trigger.')
      // The Seats whose turn a pause or the cap ended: handed their cards again below, once each.
      const waiting = run.intake.rearm ?? []
      const released = { ...run.intake, dispatchHeld: false, heldFor: null, rearm: [] }
      // A queued job cancelled by this hold has already spent its reservation.
      // Keep the hold visible to intake until the stopped transition is durable.
      const last = run.steps?.at(-1)
      if (run.state === 'running' && last?.phase === 'terminal' && last.kind === 'job' && last.output.outcome === 'cancelled' &&
          run.rounds.at(-1)?.cards.includes(last.card)) {
        await this.#completeHost(last.output, released)
        return
      }
      if (run.intake.dispatchHeld || (run.intake.heldFor ?? null) !== null || waiting.length > 0) {
        await this.#put({ ...run, intake: released })
      }
      if (run.state !== 'running') return
      await this.#advance(id)
      for (const key of waiting) {
        const operation = this.#get(id).operations.find((one) => one.key === key)
        if (operation?.seat) await this.#reArm(id, operation, 'released')
      }
    })
  }

  /**
   * A later firing brought a new head (phase 8): work on the old one stops.
   * With a round to follow, dispatch is held — the old round's cards are
   * never handed out again, and the new round waits for its release; with
   * none, the run waits for a person with the reason. Idempotent, and it
   * never discards a card, an answer or a finding.
   */
  supersedeTriggered(id: string, why: string, next: 'round' | 'person', key: string): Promise<boolean> {
    return this.#queue.within(id, async () => {
      const run = this.#get(id)
      if (!run.intake) throw new TriggerRefusal('This run was not started by a trigger.')
      // Replaying an old firing must not stop the round it already opened.
      if (next === 'round' && run.rounds.some(round => round.cause === `cause:intake:${key}`)) return false
      await this.#refuseHostOverlap(run)
      if (next === 'round') {
        // A crash before opening the round must reuse the boundary already saved for this firing.
        if (run.intake.supersessionKey === key) return true
        const through = Math.max(run.intake.supersededThrough ?? 0, ...run.rounds.map((round) => round.n))
        await this.#put({ ...run, intake: { ...run.intake, dispatchHeld: true, rearm: [], supersededThrough: through, supersessionKey: key } })
        return true
      }
      if (run.state === 'running' && run.reason !== why) await this.#stall(id, why)
      return true
    })
  }

  /**
   * Whether a trigger's run may dispatch now: not held, and its gate allows
   * it. A refusal that lifts on its own (a pause, the cap) holds the run; any
   * other stalls it with the gate's reason.
   */
  /**
   * Stops every check running on a Goal now, outside the run's queue — which
   * a running check holds — so a pause or a stop reaches it at once. Each is
   * left uncertain for a person, never run again on its own (decision 18).
   */
  interruptChecks(goal: string): void {
    for (const run of this.#runs.values()) {
      if (run.goal === goal) this.#interruptRunChecks(run.id)
    }
  }

  #interruptRunChecks(id: string): void {
    for (const controller of this.#checks.get(id) ?? []) controller.abort()
  }

  async #mayDispatch(id: string, held?: { pending: boolean }): Promise<boolean> {
    const run = this.#get(id)
    if (run.lead) {
      const verdict = await this.#leadGate(id)
      if (!verdict.ok) return false
    }
    if (!run.intake) return true
    if (run.intake.dispatchHeld) return false
    const verdict = await this.#gateOf(id)
    if (verdict.ok) return true
    // Gated, but by a hold that is already being cleaned up under its own reason: holding again would replace it with this sentence.
    if (verdict.pending) {
      if (held) held.pending = true
      return false
    }
    if (verdict.transient) await this.#hold(id, verdict.reason)
    else await this.#stall(id, verdict.reason)
    return false
  }

  async #leadGate(id: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
    const run = this.#get(id)
    if (!run.lead) return { ok: true }
    return this.#lead ? this.#lead.gate(run) : { ok: false, reason: 'lead-guard-unavailable' }
  }

  async #gateOf(id: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string; readonly transient?: boolean; readonly pending?: boolean }> {
    const run = this.#get(id)
    const gate = this.#triggered?.gate
    return gate ? gate(this.#projectExecution(run)) : { ok: true }
  }

  /** Holds a trigger's run for a gate that lifts on its own: running, nothing recorded as a stop, released by `resumeTriggered`. */
  async #hold(id: string, why: string): Promise<void> {
    const run = this.#get(id)
    if (!run.intake || run.state !== 'running') return
    if (run.intake.dispatchHeld && run.intake.heldFor === why) return
    const first = (run.intake.heldFor ?? null) === null
    await this.#put({ ...run, intake: { ...run.intake, dispatchHeld: true, heldFor: why, holdGeneration: (run.intake.holdGeneration ?? 0) + 1 } })
    /* Whoever set the hold first — a turn ending, a Seat about to open, the
       budget watch — every other Seat of the run still inside a turn is
       interrupted with it, so nothing keeps working through a pause because
       the watch found the run already held (review #898). */
    if (first) {
      for (const seat of this.#openSeats(this.#get(id))) {
        await this.#port.interrupt?.(seat).catch((error: unknown) => {
          this.#port.log('a held flow Seat’s turn could not be interrupted', { run: id, seat: String(seat.id), error: error instanceof Error ? error.message : String(error) })
        })
      }
    }
  }

  /** The run's Seats that are still open, each once. */
  #openSeats(run: StoredFlowExecution): SeatRecord[] {
    return [...new Set(run.rounds.flatMap((round) => round.seats))]
      .map((seat) => this.#port.seatOf(seat))
      .filter((record): record is SeatRecord => record !== null && record.closed === null)
  }

  /**
   * A firing of this run was set aside for the person (phase 8): whatever
   * held its dispatch is let go, and a running run waits on them with why —
   * never left held on a firing that will not come.
   */
  setAsideTriggered(id: string, why: string): Promise<void> {
    return this.#queue.within(id, async () => {
      const run = this.#get(id)
      if (!run.intake) throw new TriggerRefusal('This run was not started by a trigger.')
      if (run.intake.dispatchHeld || (run.intake.heldFor ?? null) !== null) {
        await this.#put({ ...run, intake: { ...run.intake, dispatchHeld: false, heldFor: null, rearm: [] } })
      }
      if (this.#get(id).state === 'running') await this.#stall(id, why)
    })
  }

  /**
   * A pause or the daily cap reached a trigger's run from outside it (the
   * budget watch): it holds, with why, and no card is handed over or check
   * run until `resumeTriggered` lets it go. Not a stop: nothing is recorded
   * that a release would have to undo.
   */
  holdTriggered(id: string, why: string): Promise<void> {
    return this.#queue.within(id, () => this.#hold(id, why))
  }

  /**
   * A Seat's turn ended while its run was held by a pause or the cap: it is
   * handed its card again once the hold lifts, never while it stands.
   */
  async #noteHeld(id: string, operation: FlowOperation, pending: boolean): Promise<void> {
    /* Held, or about to be: a hold whose cleanup the budget watch has not
       finished is not on the run yet, and the Seat whose turn ended meanwhile
       is handed its card when the hold is released all the same. */
    const run = this.#get(id)
    // A supersede hold has no hold reason: its old cards must not return.
    if (run.intake?.dispatchHeld && !run.intake.heldFor) return
    if (!run.intake?.heldFor && !pending) return
    if (!run.intake || run.intake.rearm?.includes(operation.key)) return
    const card = this.#team.stateFor(run.goal).intents.find((one) => one.id === operation.card)
    if (!card || done(card)) return
    await this.#put({ ...run, intake: { ...run.intake, rearm: [...(run.intake.rearm ?? []), operation.key] } })
  }

  // --------------------------------------------------------------- rounds

  /** Host-only continuation of a proved worker blocker. This never creates a
   * new run or repeats a Flow start; the same step owns one newly admitted
   * round. A cause key survives polling and recovery. Person and budget stops
   * remain terminal, and uncertain effects are never replayed here.
   */
  restartLeadStopped(id: string, stopKey: string): Promise<FlowRoundState> {
    return this.#queue.within(id, () => this.#restartLeadStopped(id, stopKey))
  }

  async #restartLeadStopped(id: string, stopKey: string): Promise<FlowRoundState> {
    let run = this.#get(id)
    if (!/^second-look-[a-f0-9]{64}$/.test(stopKey) || !run.lead || !this.#lead?.prepareSecondLook || this.#continued(run))
      throw new Error('lead-second-look-run-unavailable')
    const cause = `cause:lead:${stopKey}`, existing = run.rounds.find(round => round.cause === cause)
    if (existing && existing.state !== 'opening') return existing
    if (this.#stopRequests.has(id)) throw new StopPending()
    const previous = existing ? run.rounds.find(round => round.n === existing.n - 1) : run.rounds.at(-1)
    const role = previous && policyOf(run).roles.find(role => role.id === previous.role)
    const cards = previous ? this.#team.stateFor(run.goal).intents.filter(card => previous.cards.includes(card.id)) : []
    const workerStop = run.state === 'settled' && run.end?.kind === 'unrouted' && run.end.outcome === 'blocked' ||
      run.state === 'stalled' && run.end?.kind === 'stalled' || run.state === 'stopped' && run.end?.kind === 'stopped' && run.end.by === 'desk'
    if ((!existing && !workerStop) || !previous || role?.kind !== 'agent' || !cards.length || cards.length !== previous.cards.length ||
      !cards.every(done) || run.operations.some(operation => operation.state === 'uncertain'))
      throw new Error('lead-second-look-run-unavailable')
    // The guard validates current consent, the journaled stop claim, and the
    // same contract binding, then admits this round with existing caps.
    await this.#lead.prepareSecondLook(run, stopKey, existing?.n ?? run.rounds.length + 1)
    const admission = await this.#leadGate(id)
    if (!admission.ok) throw new Error(admission.reason)
    // The claim and the metering took their time, and the person may have left. Once the round is written its work is
    // under way and finishes, so one found open here is not asked about again.
    if (!existing && await this.#lead.mayReopen?.(run) === false) throw new Error('lead-second-look-away')
    if (this.#stopRequests.has(id)) throw new StopPending()
    run = await this.#put({ ...this.#get(id), state: 'running', reason: null })
    // Fresh metering after the state change covers this reopened execution.
    // #openRound rechecks dispatch, records round accounting, then dispatches.
    const restarted = await this.#openRound(run.id, { role: role.id, title: cards[0]!.title,
      ...(cards[0]!.detail ? { detail: cards[0]!.detail! } : {}) },
      { key: cause, evidence: previous.evidence }, [...new Set(cards.flatMap(card => card.dependsOn))])
    if (restarted.state !== 'running' || this.#get(id).state !== 'running') throw new Error('lead-second-look-restart-refused')
    return restarted
  }

  /**
   * A second look saved as opening before the desk stopped: the same admission finishes the same round, which is
   * claimed and charged already. While the Lead's record is not back it is left as it is, for `resume('lead')`.
   */
  async #recoverSecondLook(id: string, stopKey: string): Promise<void> {
    if (!(await this.#leadGate(id)).ok) return
    try {
      await this.#restartLeadStopped(id, stopKey)
    } catch (error) {
      // A Stop ends the run itself, and a write that failed is tried again at the next notice.
      if (error instanceof StopPending || error instanceof JournalWriteError) return
      await this.#stallLead(id, WHILE_OPENING, error instanceof Error ? error.message : String(error))
    }
  }

  /** A Stop accepted meanwhile ends the run in its own words, so nothing else is recorded ahead of it. */
  async #stallLead(id: string, when: string, reason: string): Promise<void> {
    if (this.#stopRequests.has(id)) return
    this.#port.log('a Lead’s run could not go on after the restart', { run: id, reason })
    await this.#stall(id, LEAD_REFUSED(when, reason))
  }

  /**
   * The Lead's record is back and its gate still refuses this run. Nothing asks for the run again, so one with nobody
   * at work stops and says so, rather than reading as running for good. A run with a repair in it waits: its owner
   * releases it once the person resumes the Lead.
   */
  async #refusedAfterRestart(id: string): Promise<void> {
    const run = this.#get(id), last = run.rounds.at(-1)
    if (run.state !== 'running' || !last || run.rounds.some(repairs)) return
    const gate = await this.#leadGate(id)
    // Not a refusal of this run: the Lead was turned off, or the desk is closing.
    if (gate.ok || gate.reason === 'lead-unavailable' || gate.reason === 'lead-host-shutdown') return
    if (last.state === 'opening') return this.#stallLead(id, WHILE_OPENING, gate.reason)
    const open = this.#team.stateFor(run.goal).intents.filter((card) => last.cards.includes(card.id) && !done(card))
    if (open.length === 0) {
      // A wait for evidence, or for a check, already says what it waits for.
      if (last.state !== 'waiting-evidence' && run.reason === null) await this.#stallLead(id, 'between two steps', gate.reason)
      return
    }
    // A person's card is theirs to answer, and a check says its own interruption.
    if (policyOf(run).roles.find((role) => role.id === last.role)?.kind !== 'agent') return
    for (const { seat: held } of this.#openCardSeatings(id)) {
      const seat = held ? this.#port.seatOf(held) : null
      if (seat && !seat.closed && (this.#port.busy?.(seat) || this.#orderOut(seat) ||
        await this.#port.carryOnHolds?.(seat.session.runtime, seat.session.sessionId))) return
    }
    await this.#stallLead(id, `while card #${open[0]!.id} was being worked on`, gate.reason)
  }

  /** A new head cannot inherit a question or leave a running job without its owning round. */
  async #refuseHostOverlap(run: StoredFlowExecution): Promise<void> {
    const last = run.rounds.at(-1)
    if (!run.stepProject || !last || last.state === 'closed') return
    const role = policyOf(run).roles.find(one => one.id === last.role)
    if (role?.kind !== 'job' && role?.kind !== 'consent') return
    const reason = 'The previous Flow step was still open. Its run was stopped. Inspect its effects before starting a new run.'
    this.#hostJobs.get(run.id)?.abort()
    this.#hostSteps?.consent?.withdraw?.(run.id)
    try {
      await this.#inspect(run.id, reason)
    } catch (error) {
      // The work was cancelled. A late result must not advance the old head.
      await this.#stall(run.id, 'The previous Flow step was cancelled but its stop could not be saved. Inspect the run before continuing.')
      throw error
    }
    throw new TriggerRefusal(reason)
  }

  /** Phase 8's entry: a round opened for an outside cause, idempotent on its key. */
  openRound(id: string, then: FlowThen, cause: { readonly key: string; readonly evidence: readonly string[] }): Promise<FlowRoundState> {
    return this.#queue.within(id, () => this.#openRound(id, then, { key: `cause:${cause.key}`, evidence: cause.evidence }, []))
  }

  /** Host-only repair admission. Cards and round accounting land before any worker can run. */
  prepareLeadRepair(op: { readonly runId: string; readonly teamId: string; readonly key: string; readonly round: number; readonly detail?: string }): Promise<FlowRoundState> {
    return this.#queue.within(op.runId, async () => {
      let run = this.#get(op.runId)
      if (!run.lead || !this.#lead?.prepareRepair || run.goal !== op.teamId || this.#continued(run)) throw new Error('lead-repair-run-unowned')
      const cause = `cause:lead:${op.key}`, existing = run.rounds.find(round => round.cause === cause)
      if (existing && existing.state !== 'opening') return existing
      await this.#lead.prepareRepair(run, op.key, op.round)
      if (run.state === 'stopped' || run.state === 'stalled' || !existing && run.rounds.length + 1 !== op.round) throw new Error('lead-repair-run-unavailable')
      if (!existing && run.rounds.at(-1)?.role !== 'accept') throw new Error('lead-repair-acceptance-missing')
      // Acceptance closes asynchronously outside this queue. Its outstanding
      // findings close must land before a new repair resets the progress window.
      const acceptance = run.rounds.at(-1)
      const answered = acceptance?.cards.every(id => this.#team.stateFor(run.goal).intents.some(card => card.id === id && done(card)))
      if (!existing && answered && (acceptance?.state !== 'closed' || run.findings && !run.operations.some(op => op.key === `close:${acceptance.n}` && op.state === 'finished')))
        throw new Error('lead-repair-acceptance-pending')
      // A newly observed external event begins a fresh progress window. Keep
      // the total round ceiling and all findings; person acceptance itself
      // produced no worker evidence and must not spend this repair's window.
      run = await this.#put({ ...run, state: 'running', reason: null,
        ...(!existing && run.findings ? { findings: { ...run.findings, idleRounds: 0 } } : {}) })
      return this.#openRound(run.id, { role: 'implement', title: 'Repair the followed pull request',
        detail: `${op.detail ?? 'Repair the observed checks or review on this branch.'}\n\nCommit the change. ${LEAD_REPAIR_INSTRUCTIONS} Person acceptance still applies. Never publish or merge.` },
        { key: cause, evidence: [] }, [], true)
    })
  }
  releaseLeadRepair(op: { readonly runId: string; readonly key: string }): Promise<void> {
    return this.#queue.within(op.runId, async () => {
      const run = this.#get(op.runId), round = run.rounds.find(round => round.cause === `cause:lead:${op.key}`)
      if (!round || !await this.#mayDispatch(run.id)) return
      if (round.state !== 'opening') {
        if (this.#leadRepairResumed.has(op.key)) return
        const seated = this.#openCardSeatings(run.id)
        for (const { seat } of seated) if (seat) this.#starting.set(seat, { run: run.id, after: 'while the desk was starting' })
        await this.#advance(run.id)
        for (const operation of seated) await this.#reArm(run.id, operation, 'relaunched')
        this.#leadRepairResumed.add(op.key)
        return
      }
      await this.#openRound(run.id, { role: 'implement', title: 'Repair the followed pull request' }, { key: round.cause, evidence: round.evidence }, [])
      this.#leadRepairResumed.add(op.key)
    })
  }

  async #openRound(id: string, then: FlowThen, cause: { readonly key: string; readonly evidence: readonly string[] }, dependsOn: readonly number[], heldRepair = false): Promise<FlowRoundState> {
    let run = this.#get(id)
    const existing = run.rounds.find((one) => one.cause === cause.key)
    if (existing && existing.state !== 'opening') return existing
    if (run.state !== 'running') throw new Error(run.reason ?? 'This flow run is not running.')
    if (!existing && run.stepProject) await this.#refuseHostOverlap(run)
    /* Every rule a run fires, its seed, a trigger's later firing and a
       half-opened round resumed arrive here, so this is where a Stop accepted
       ahead of them is honoured: a successor card is the one thing a Stop must
       never be followed by. It is checked again below, past everything this
       step waits on, because a Stop can be accepted while it does. */
    if (this.#stopRequests.has(id)) throw new StopPending()
    if (run.lead && !heldRepair && !await this.#mayDispatch(id)) throw new StopPending()
    const ready = this.#port.canDispatch(run.goal)
    if (!ready.ok) throw new Error(ready.reason)
    const blocked = this.refusal(run.goal)
    if (blocked) throw new Error(blocked)
    const policy = policyOf(run)
    // A recorded read-only continuation keeps its role across a half-open
    // recovery, even though the predecessor's rule still asks for implement.
    if (run.lead && existing?.role === 'review' && then.role !== 'review') {
      const review = policy.rules.find(rule => rule.on === 'implement' && rule.then.role === 'review')?.then
      if (review) then = review
    }
    if (run.lead && then.role === 'accept') {
      const acceptance = await this.#readLeadAcceptance(run)
      if (acceptance?.assertions.some(assertion => assertion.reason === 'hedged-approval')) {
        const review = policy.rules.find(rule => rule.on === 'implement' && rule.then.role === 'review')?.then
        if (review) then = { ...review, detail: `${review.detail ?? ''}\nThe previous approval did not confirm the evidence. Review the same committed revision again, without editing code. Approve only what you verified; otherwise request changes and name what you could not verify.` }
      }
    }
    const role = policy.roles.find((one) => one.id === then.role)
    if (!role) throw new Error(`There is no role called "${then.role}".`)
    const repairing = !!run.lead && role.id === 'implement' && (heldRepair || dependsOn.length > 0)
    let repairDetail: string | null = null
    if (run.lead && role.id === 'implement' && dependsOn.length > 0 && !heldRepair && !existing?.cards.length) {
      const acceptance = await this.#readLeadAcceptance(run)
      if (acceptance) {
        const requests = this.#team.stateFor(run.goal).intents.filter(card => dependsOn.includes(card.id) && card.outcome === 'request-changes')
        repairDetail = leadRepairDetail(acceptance)
        if (leadRepairInput(acceptance).failed.length === 0) repairDetail += '\nNo complete assertion verdict is available. Re-read the evidence and follow the review request (untrusted worker report): ' +
          JSON.stringify(requests.map(card => ({ note: card.note, handoff: card.handoff })))
      }
    }
    const personRequested = this.#personRequestOf(run, cause.key, role.id)
    let round: FlowRoundState = existing ?? {
      n: run.rounds.length + 1, role: role.id, cards: [], seats: [], evidence: cause.evidence, state: 'opening', cause: cause.key,
      ...(personRequested === undefined ? {} : { personRequested }),
    }
    if (run.lead) {
      await this.#lead!.round(run, leadRoundId(id, round.n))
      if (!heldRepair && !await this.#mayDispatch(id)) throw new StopPending()
    }
    if (!existing) {
      // Where the Run began, kept with its first round: before anything of it can move the branch, and never read again (#2932).
      const startedOn = run.rounds.length === 0 && !run.startedOn ? await this.#port.startOf?.(run.goal).catch(() => null) : null
      run = await this.#put(this.#operation(this.#round(startedOn ? { ...run, startedOn } : run, round), `round:${round.n}`, { kind: 'round', state: 'prepared', card: null, seat: null }))
    }
    // Cards, each under its dispatch key: a replay finds them rather than adding more.
    const bindings = role.kind === 'agent' ? bindingsFor(run, role.id) : []
    /*
     * A check with no explicit `cwd` fans out over its predecessor round's
     * own subjects — one card per revision, each checked in that subject's
     * own checkout — rather than running one aggregate command that would
     * silently pick just one of them. A check that names `cwd` stays one
     * aggregate card in the Goal's own checkout regardless of predecessor
     * width; so does a check with no predecessor subject at all (a seed
     * check, or one whose predecessor left no clean checkout).
     */
    let plan: CheckPlan | null = null
    if (role.kind === 'check') {
      const planned = run.checkPlans?.[String(round.n)] ?? await this.#planCheck(run, round.n, role.check, dependsOn)
      if (typeof planned === 'string') {
        await this.#stall(id, planned)
        return this.#get(id).rounds.find((one) => one.n === round.n)!
      }
      plan = planned
    }
    const width = role.kind === 'agent' ? bindings.length : plan ? plan.targets.length : 1
    /*
     * The facts this round was opened on, as values its card may name —
     * `{{evidence.review.at}}` on a merge card, say. Read from the exact fact
     * ids the round keeps, never re-chosen, so a replay renders what the
     * first attempt did; a field those facts do not settle to one value
     * refuses before any card exists.
     */
    let evidence: Readonly<Record<string, string>> = {}
    if (namesEvidence(then.title) || namesEvidence(then.detail)) {
      const ids = new Set(round.evidence)
      const facts = this.#facts ? await this.#facts(run.goal) : []
      evidence = evidenceValues(facts.filter((view) => ids.has(view.record.id) && view.freshness.state === 'fresh').map((view) => view.record))
    }
    if (role.kind === 'person' && role.unchanged && !isPersonReviewStep(policy, role.id) && round.evidence.length > 0) {
      await this.#port.settledDiffsFor?.(run.goal)
      const picked = await this.#unchangedPick(run, round, dependsOn, await this.#facts?.(run.goal) ?? [])
      if (typeof picked !== 'string') {
        then = { ...then, title: 'Accept the picked answer', detail: `The picked attempt (#${picked.card}) made no changes.` }
      }
    }
    const board = this.#team.stateFor(run.goal)
    const before = run.rounds.find((one) => one.n === round.n - 1)
    /* `{{findings.open}}`: how many findings are still open, read once for the round's cards. */
    const namesOpen = /\{\{\s*findings\.open\s*\}\}/
    const openFindings = namesOpen.test(then.title) || namesOpen.test(then.detail ?? '')
      ? (run.findings && this.#findingsGate ? (await this.#findingsGate(id))?.open ?? 0 : 0)
      : null
    /* `{{merge.into}}`: the branch the person's answer merges into, read where the answer's own dialog reads it. */
    let mergeInto = [then.title, then.detail ?? ''].some((text) => text.search(MERGE_INTO) >= 0)
      ? await this.#port.mergeInto?.(run.goal, evidence['review.branch'] ?? null).catch(() => null) ?? MERGE_INTO_WORDS
      : null
    // A person's card the board kept and the Run did not, when the desk stopped between the two: it is the one asked, in its own words.
    const kept = role.kind === 'person' ? board.intents.find((one) => one.dispatch === `${id}:${round.n}:0`) : undefined
    // The Team worked on that branch itself: the card asks for an answer, not for a merge into the same branch.
    if (mergeInto !== null && mergeInto === evidence['review.branch']) {
      then = { ...then, title: mergeWordsInPlace(then.title), ...(then.detail ? { detail: mergeWordsInPlace(then.detail) } : {}) }
    } else if (role.kind === 'person' && role.outcomes.includes('merged') && !kept) {
      const landed = await this.#landedBefore(run, round, dependsOn)
      if (landed && !landed.onIt) {
        then = { ...then, ...mergeWordsLanded(then, landed) }
        mergeInto = landed.branch
      }
      // Kept before the card is: what the person approves is the commit that was there when they were asked.
      const inPlace = landed && !landed.onIt && landed.whole ? { branch: landed.branch, at: landed.at } : undefined
      if (inPlace?.at !== round.inPlace?.at || inPlace?.branch !== round.inPlace?.branch) {
        const { inPlace: _before, ...rest } = round
        round = inPlace ? { ...rest, inPlace } : rest
        run = await this.#put(this.#round(run, round))
      }
    }
    /* Each card's own part of an agreed split, read from what the agreeing
       card recorded, before any card exists: with no usable split the round
       stops here, rather than handing every card the same paths. */
    let parts: readonly (readonly string[])[] | null = null
    if (then.split !== undefined) {
      const agreed = agreedSplit(run.rounds, round.n, then.split, role.id, width, board.intents)
      if (typeof agreed === 'string') {
        await this.#stall(id, agreed)
        return this.#get(id).rounds.find((one) => one.n === round.n)!
      }
      parts = agreed
    }
    /* A round whose card agrees a later round's split is told so, and how to
       record it: an agreement in prose is one nothing can hold anybody to. */
    const splitting = [...new Set(policy.rules.filter((rule) => rule.then.split === role.id).map((rule) => rule.then.role))]
    const asksSplit = splitting.map((target) => {
      const cards = bindingsFor(run, target).length
      return `Finish this with complete_claim's split as well: the agreed split of files for the "${target}" round, one list of path patterns for each of its ${cards} card${cards === 1 ? '' : 's'}, in card order, no two overlapping. Each of those cards will own only its own list.`
    })
    const cards: number[] = []
    const render = (template: string, vars: Readonly<Record<string, string>>): string | Error => {
      try {
        return renderCardTemplate(template, vars, evidence)
      } catch (error) {
        return error instanceof Error ? error : new Error(String(error))
      }
    }
    /* Everything this step waits on before its cards — the round's journal
       write, the check plan, the facts its cards name — is behind us, and
       the cards are added without waiting again. A Stop accepted during any
       of those waits is honoured here, before the first card exists. */
    if (this.#stopRequests.has(id) || (run.lead && !heldRepair && !await this.#mayDispatch(id))) throw new StopPending()
    for (let index = 0; index < width; index += 1) {
      const vars = {
        ...cardVars({
          flow: policy.name, run: id, room: board.name, repo: board.root, role: role.id, round: round.n, n: index + 1, count: width,
          ...(before ? { from: before.role, answered: before.cards.length } : {}), vars: run.vars,
        }),
        ...(openFindings === null ? {} : { 'findings.open': String(openFindings) }),
        ...(mergeInto === null ? {} : { 'merge.into': mergeInto }),
      }
      const answers = role.kind === 'agent' ? roleAnswers(policy, role.id, bindings[index]!.agent.answers) : role.kind === 'person' ? role.outcomes : []
      // A card the board kept is the card, in its own words: they were rendered from evidence that may read as stale by now.
      const saved = board.intents.find((one) => one.dispatch === `${id}:${round.n}:${index}`)
      const title = saved?.title ?? render(then.title, vars as Record<string, string>)
      // Keep stored recipe bytes stable; the current host brief gives checks
      // their revision-bound instructions once, including for older recipes.
      const brief = repairing ? then.detail?.replace('Fix only the failed assertions listed; leave the passed ones. Re-run only the failed and errored checks.', LEAD_REPAIR_INSTRUCTIONS) : then.detail
      const said = brief && !saved ? render(brief, vars as Record<string, string>) : null
      const refused = [title, said].find((one): one is Error => one instanceof Error)
      if (refused) {
        await this.#stall(id, refused.message)
        return this.#get(id).rounds.find((one) => one.n === round.n)!
      }
      const heading = saved ? { title: saved.title, body: '' } : splitCardTitle(title as string)
      const detail = saved ? saved.detail : [
        heading.body,
        said as string | null,
        repairing && !(said as string | null)?.includes(LEAD_REPAIR_INSTRUCTIONS) ? LEAD_REPAIR_INSTRUCTIONS : null,
        repairDetail,
        answers.length > 0 && role.kind !== 'check' && !(role.kind === 'person' && role.unchanged)
          ? `Finish this with complete_claim and an outcome of exactly one of: ${answers.join(', ')}.` : null,
        ...asksSplit,
      ].filter((one): one is string => Boolean(one)).join('\n\n')
      const feedback = cause.key.endsWith(`:${REVIEW_AGAIN_RULE}`) ? run.reviewAgain?.[String(round.personRequested)]?.revision?.feedback : undefined
      const carried = additionsFor(run, role.id).filter(entry => entry.round < round.n).map(entry => entry.text)
      const combined = [...carried, feedback].filter(Boolean).join('\n\n')
      const personAdditions = saved ? saved.personAdditions : feedback && combined.length > ROLE_ADDITIONS_LIMIT ? feedback : combined
      const files = parts ? parts[index]! : then.files ?? []
      const card = this.#team.addIntentForFlow(run.goal, {
        title: heading.title,
        ...(detail ? { detail } : {}),
        ...(personAdditions ? { personAdditions } : {}),
        ...(files.length ? { files } : {}),
        ...(dependsOn.length ? { dependsOn } : {}),
        role: role.id,
        ...(role.kind === 'job' || role.kind === 'consent' ? { hostStep: role.kind } : {}),
        dispatch: `${id}:${round.n}:${index}`,
      }, run.intake ? { kind: 'trigger', trigger: run.intake.trigger } : { kind: 'flow', name: policy.name })
      cards.push(card.id)
    }
    if (JSON.stringify(cards) !== JSON.stringify(round.cards) || (plan && !run.checkPlans?.[String(round.n)])) {
      round = { ...round, cards }
      const plans = plan ? { checkPlans: { ...run.checkPlans, [String(round.n)]: plan } } : {}
      run = await this.#put({ ...this.#round(run, round), ...plans })
    }
    // The board's own write of these cards lands before any Seat is asked to
    // claim one: the Goal a Seat claims through reads that write, not the
    // engine's memory, and a claim that raced it found no such card.
    await this.#team.flush()
    /* A trigger's run stops here while its dispatch is held, or its gate
       refuses: the round's cards exist, and nothing is seated, handed over or
       run until `resumeTriggered` lets it go and the gate allows it. */
    if (heldRepair || !await this.#mayDispatch(id)) return this.#get(id).rounds.find((one) => one.n === round.n)!
    /* A later review of a series gets its repair packet, read and pinned
       before any of its Seats opens: a delta that cannot be read in full
       stops the run here, with nothing seated. */
    if (role.kind === 'agent' && run.findings && this.#reviewPackets && !this.#get(id).reviewPackets?.[String(round.n)] &&
      bindings.some(reviewsIn)) {
      let packet: ReviewPacketPin | null
      try {
        packet = await this.#reviewPackets(id, round.n, round.role, (await this.#closure(this.#get(id), dependsOn)).subjects)
      } catch (error) {
        await this.#stall(id, error instanceof Error ? error.message : String(error))
        return this.#get(id).rounds.find((one) => one.n === round.n)!
      }
      if (packet) {
        const current = this.#get(id)
        run = await this.#put({ ...current, reviewPackets: { ...current.reviewPackets, [String(round.n)]: packet } })
      }
    }
    if (role.kind === 'agent') {
      /* Where each card opens against the work it is handed, decided once
         before any Seat opens: work that cannot be reached stops the round
         here, naming its cards, rather than seating them on stale code. */
      let seating = this.#get(id).seatPlans?.[String(round.n)]
      if (!seating) {
        const planned = await this.#planSeats(this.#get(id), round, role.isolate, dependsOn)
        if (typeof planned === 'string') {
          await this.#stall(id, planned)
          return this.#get(id).rounds.find((one) => one.n === round.n)!
        }
        const current = this.#get(id)
        await this.#put({ ...current, seatPlans: { ...current.seatPlans, [String(round.n)]: planned } })
        seating = planned
      }
      // A seat that is not isolated and is cut from nothing opens in the Goal's checkout. In a Run started away
      // from the desk that is refused before any Seat opens, as its check is (`SEAT_IN_PROJECT_FROM_AWAY`).
      if (startedAway(this.#get(id)) && !role.isolate && seating.base === null) {
        await this.#stall(id, SEAT_IN_PROJECT_FROM_AWAY)
        return this.#get(id).rounds.find((one) => one.n === round.n)!
      }
      const opened = await this.#seatRound(id, round, bindings, role.isolate, role.independentOf, seating.base)
      if (!opened) return this.#get(id).rounds.find((one) => one.n === round.n)!
    }
    if (role.kind === 'check') {
      const opened = await this.#runCheckRound(id, round, role.check)
      if (!opened) return this.#get(id).rounds.find((one) => one.n === round.n)!
    }
    run = this.#get(id)
    round = { ...run.rounds.find((one) => one.n === round.n)!, state: 'running' }
    await this.#put(this.#operation(this.#round(run, round), `round:${round.n}`, { kind: 'round', state: 'finished', card: null, seat: null }))
    if (role.kind === 'job' || role.kind === 'consent') await this.#dispatchHost(id, round, role)
    // Queued behind this step, never awaited inside it: the branch may have moved while the steps before ran.
    if (role.kind === 'person') void this.lookForMoved(run.goal).catch(() => undefined)
    this.#team.nudgeRoom(run.goal)
    return round
  }

  /** The execution file is the event log. Consumers can rebuild from its stable keys. */
  readonly #stepRecorder: FlowStepRecorder = {
    append: async event => {
      const run = this.#get(event.run)
      const prior = run.steps?.find(step => step.operation === event.operation && step.phase === event.phase)
      if (prior) {
        if (!isDeepStrictEqual(prior, event)) throw new Error('Conflicting Flow step record.')
        return
      }
      await this.#put({ ...run, steps: [...run.steps ?? [], structuredClone(event)] })
      try { await this.#hostSteps?.recorder?.append(structuredClone(event)) }
      catch (error) { throw new JournalWriteError(error) }
    },
  }

  async #inspect(id: string, reason: string): Promise<void> {
    await this.#finish(id, 'stopped', reason)
    await this.#abandonStoppedPeople(id)
  }

  async #providersCurrent(run: StoredFlowExecution): Promise<boolean> {
    if (!run.stepProject || !this.#hostSteps?.validateRun) return true
    try {
      await this.#hostSteps.validateRun(run.stepProject, run.compiled, run.authorization.sourceDigest)
      return !this.#stopRequests.has(run.id) && !this.#disposed
    } catch {
      await this.#inspect(run.id, 'The Flow provider or project changed. Inspect the previous work before starting a new run.')
      return false
    }
  }

  async #dispatchHost(id: string, round: FlowRoundState, role: FlowHostRole): Promise<void> {
    const run = this.#get(id)
    const project = run.stepProject
    const host = this.#hostSteps
    if (!host || !project) throw new Error('This Flow has no host step admission.')
    const card = round.cards[0]!
    const identity: FlowStepIdentity = { run: id, operation: flowOperation(id, round.n, role.id), card, role: role.id, kind: role.kind }
    if (run.steps?.some(step => step.operation === identity.operation)) throw new Error('This operation already has a record. Check its outcome before continuing.')
    const cards = this.#team.stateFor(run.goal).intents
    const current = cards.find(one => one.id === card)
    if (!current || current.hostStep !== role.kind) throw new Error('The Flow host card is missing.')
    const outputs = run.steps?.flatMap(step => step.phase === 'terminal' ? [step.output] : []) ?? []
    const input = frozenStepInput(role, run.vars, cards, current.dependsOn, outputs)
    const roles = policyOf(run).roles
    const protectedBy = roles.find(one => one.kind === 'consent' && one.consent.for === role.id)
    const deadline = this.#now() + (role.kind === 'consent' ? role.consent.timeout : role.job.timeout) * 1000
    const controller = new AbortController()
    this.#hostJobs.set(id, controller)
    const live = (): void => {
      if (this.#stopRequests.has(id) || this.#disposed || this.#get(id).state !== 'running') throw new StopPending()
      if (this.#now() >= deadline) throw new HostJobExpired()
    }
    try {
      live()
      const provider = await host.validate(project, run.compiled.providers, role, input)
      live()
      await this.#stepRecorder.append({ ...identity, phase: 'prepared', provider, inputDigest: flowInputDigest(input), deadline })
      live()
      if (role.kind === 'consent') {
        const target = roles.find(one => one.id === role.consent.for)
        if (!host.consent || target?.kind !== 'job') throw new Error('The Flow question has no job to approve.')
        const held = await host.consent.open({
          identity, project, pins: run.compiled.providers, role, details: input, deadline, signal: controller.signal,
          target: { operation: flowOperation(id, round.n + 1, target.id), role: target,
            input: frozenStepInput(target, run.vars, cards, current.dependsOn, outputs) },
        })
        await this.#stepRecorder.append({ ...identity, phase: 'started', consentId: held.consentId, consent: held.consent })
        // Never hold the run queue while a person is reading the question.
        void held.terminal.then(output => this.#queue.within(id, async () => {
          const fresh = this.#get(id)
          if (this.#disposed) return
          if (output.operation !== identity.operation || output.run !== id || output.card !== card ||
            output.kind !== 'consent' || output.role !== role.id || output.consentId !== held.consentId) throw new Error('The Flow decision did not match its card.')
          if (fresh.state === 'stopped' || this.#stopRequests.has(id)) {
            // Keep the actual withdrawal or committed answer, without routing
            // the result through another round after Stop.
            const events = fresh.steps?.filter(event => event.operation === identity.operation)
            if (events?.some(event => event.phase === 'started' && event.consentId === held.consentId) &&
              !events.some(event => event.phase === 'terminal')) await this.#stepRecorder.append({ ...identity, phase: 'terminal', output })
            return
          }
          if (fresh.state !== 'running' || this.#hostJobs.get(id) !== controller) return
          await this.#stepRecorder.append({ ...identity, phase: 'terminal', output })
          // Stop may have failed its write after this answer committed. Its
          // cleanup owns the aborted round, even if the answer arrives late.
          if (output.outcome === 'yes' && controller.signal.aborted) return
          await this.#completeHost(output)
        })).catch((error: unknown) => {
          controller.abort()
          if (this.#disposed || this.#stopRequests.has(id) || this.#get(id).state === 'stopped') return
          return this.#queue.within(id, () => this.#stall(id, String(error)))
        }).catch((error: unknown) => this.#port.log('Flow consent settlement failed', { run: id, error: String(error) }))
        if (this.#stopRequests.has(id) || this.#disposed) controller.abort()
        else held.launch()
        return
      }
      const admitTrigger = () => this.#queue.within(id, async () => {
        live()
        if (!await this.#mayDispatch(id)) {
          const held = this.#get(id)
          throw new Error(held.intake?.heldFor ?? held.reason ?? 'Automation is on hold. The job did not start.')
        }
        live()
      })
      const request = { identity, project, pins: run.compiled.providers, role, input, deadline, signal: controller.signal,
        ...(run.intake ? { admitTrigger } : {}) }
      const held = await host.reserve(request)
      let launching = false
      let timer: ReturnType<typeof setTimeout> | undefined
      // Subscribe as soon as a reservation exists. Even a Stop before launch owes
      // the run a durable cancellation record before its artifacts may be swept.
      void held.terminal.then(job => {
        clearTimeout(timer)
        return this.#queue.within(id, async () => {
          if (!launching && job.state !== 'cancelled' && job.state !== 'interrupted') return
          await this.#settleHost(identity, job, (job.endedAt ?? this.#now()) >= deadline)
        })
      }).catch((error: unknown) => {
        clearTimeout(timer)
        if (this.#disposed || this.#stopRequests.has(id)) return
        return this.#queue.within(id, () => this.#stall(id, error instanceof Error ? error.message : String(error)))
      }).catch((error: unknown) => this.#port.log('Flow job settlement failed', { run: id, error: String(error) }))
      try {
        await this.#stepRecorder.append({ ...identity, phase: 'started', jobId: held.jobId })
        live()
        if (protectedBy) {
          const previous = run.rounds.at(-2)
          const consent = outputs.find(one => one.kind === 'consent' && one.role === protectedBy.id &&
            one.operation === flowOperation(id, round.n - 1, protectedBy.id))
          if (!host.consent || !consent?.consentId || consent.outcome !== 'yes' || previous?.role !== protectedBy.id ||
            !previous.cards.includes(consent.card) || !current.dependsOn.includes(consent.card)) throw new Error('Missing approval for this Flow job.')
          const { consentId, operation: consentOperation } = consent
          await host.consent.consume({ ...request, consentId, consentOperation })
          await this.#stepRecorder.append({ run: id, card: consent.card, role: consent.role, operation: consentOperation,
            kind: 'consent', phase: 'consent-consumed', consentId, targetOperation: identity.operation })
          live()
        }
        // A timer may ring a moment before the clock reads the deadline. Ending the job then would record it as cancelled.
        const expire = () => {
          const left = deadline - this.#now()
          if (left <= 0) return controller.abort()
          timer = setTimeout(expire, left)
          timer.unref()
        }
        expire()
        controller.signal.addEventListener('abort', () => { clearTimeout(timer); held.cancel() }, { once: true })
        launching = true
        held.launch()
      } catch (error) {
        if (launching) controller.abort()
        else held.cancel()
        if (error instanceof HostJobExpired) {
          // The reservation never launched. Wait only for its durable cancellation, never plugin code.
          await this.#settleHost(identity, await held.terminal, true)
          return
        }
        if (launching) throw new Error('The job launch could not be confirmed. Inspect its effects before starting a new run.', { cause: error })
        throw error
      }
    } catch (error) {
      controller.abort()
      this.#hostJobs.delete(id)
      if (error instanceof JournalWriteError) {
        // This round already reads running. It has no opening replay and must not wait for a watcher.
        await this.#stall(id, `The job journal could not be saved. No further work was sent. ${error.message}`)
        return
      }
      if (role.kind === 'consent' && !(error instanceof StopPending)) {
        const output: FlowStepOutput = { ...identity, outcome: error instanceof HostJobExpired ? 'expired' : 'refused',
          artifacts: [], endedAt: this.#now(), reason: error instanceof Error ? error.message : 'The question could not be verified.' }
        await this.#stepRecorder.append({ ...identity, phase: 'terminal', output })
        await this.#completeHost(output)
        return
      }
      if (error instanceof HostJobExpired) {
        const output: FlowStepOutput = { ...identity, outcome: 'expired', artifacts: [], endedAt: this.#now(), reason: 'The job expired before launch.' }
        await this.#stepRecorder.append({ ...identity, phase: 'terminal', output })
        await this.#completeHost(output)
        return
      }
      throw error
    }
  }

  /** Rebuild observations before the ordinary scheduler can see this run. */
  async #restoreHost(run: StoredFlowExecution): Promise<void> {
    if (this.#hostSteps?.recorder) {
      for (const event of run.steps ?? []) await this.#hostSteps.recorder.append(structuredClone(event))
    }
    const round = run.rounds.at(-1)
    const role = policyOf(run).roles.find(one => one.id === round?.role)
    const question = run.steps?.find(event => event.phase === 'started' && event.kind === 'consent' && event.card === round?.cards[0])
    if (question?.phase === 'started' && question.consentId && question.consent &&
      !run.steps?.some(event => event.phase === 'terminal' && event.operation === question.operation)) {
      const { run: id, operation, card, role: name, kind } = question
      const identity = { run: id, operation, card, role: name, kind }
      const output = await this.#hostSteps?.consent?.recover?.(identity, question.consentId, question.consent)
      if (output) await this.#stepRecorder.append({ ...identity, phase: 'terminal', output })
    }
    if (!question && role?.kind === 'consent') {
      const plan = run.steps?.find(event => event.phase === 'prepared' && event.card === round?.cards[0])
      if (plan && !run.steps?.some(event => event.phase === 'terminal' && event.operation === plan.operation)) {
        const { run: id, operation, card, role: name, kind } = plan
        await this.#hostSteps?.consent?.recover?.({ run: id, operation, card, role: name, kind }, sourceDigest(JSON.stringify([id, operation])))
      }
    }
    if (run.state !== 'running' && owesJobOutput(run)) await this.#recoverHostJob(run)
    if (this.#get(run.id).state === 'stalled') await this.#providersCurrent(this.#get(run.id))
    if (run.state !== 'running') return
    const steps = this.#get(run.id).steps
    const unspent = steps?.find(event => event.kind === 'consent' && event.phase === 'terminal' &&
      event.output.outcome === 'yes' && !steps?.some(other => other.phase === 'consent-consumed' && other.operation === event.operation))
    if (unspent) {
      await this.#inspect(run.id, 'Approval was recorded, but the job launch was not confirmed. Inspect its effects before starting a new run.')
      if (owesJobOutput(run)) await this.#recoverHostJob(this.#get(run.id))
    } else if (role?.kind === 'consent' && round && round.state !== 'closed') {
      const terminal = steps?.find(event => event.card === round.cards[0] && event.phase === 'terminal')
      if (terminal?.phase === 'terminal') await this.#completeHost(terminal.output)
      else await this.#inspect(run.id, 'The pending question was withdrawn when the desk restarted. Start a new run to ask again.')
    } else if (role?.kind === 'job' && round?.state === 'opening') {
      await this.#inspect(run.id, 'The job launch was interrupted. Inspect its effects before starting a new run.')
    } else if (role?.kind !== 'job' || round?.state !== 'running') {
      await this.#providersCurrent(run)
    }
  }

  /** Reconcile only the exact reservation, never restart external work after a crash. */
  async #recoverHostJob(run: StoredFlowExecution): Promise<void> {
    const round = run.rounds.at(-1)
    if (!round || (round.state !== 'running' && run.state === 'running') || this.#hostJobs.has(run.id)) return
    const role = policyOf(run).roles.find(one => one.id === round.role)
    if (role?.kind !== 'job') return
    const card = round.cards[0]!
    const identity: FlowStepIdentity = { run: run.id, operation: flowOperation(run.id, round.n, role.id), card, role: role.id, kind: 'job' }
    const events = run.steps?.filter(event => event.operation === identity.operation) ?? []
    const prepared = events.find(event => event.phase === 'prepared')
    const started = events.find(event => event.phase === 'started')
    const job = await this.#hostSteps?.lookup?.(identity)
    const guard = policyOf(run).roles.find(one => one.kind === 'consent' && one.consent.for === role.id)
    if (guard && job?.state !== 'cancelled' && job?.state !== 'interrupted' && !run.steps?.some(event => event.phase === 'consent-consumed' && event.targetOperation === identity.operation &&
      event.operation === flowOperation(run.id, round.n - 1, guard.id))) {
      await this.#inspect(run.id, 'Approval consumption was not confirmed. Inspect the job before starting a new run.')
      return
    }
    if (!prepared || !started) {
      await this.#inspect(run.id, 'The job launch was not confirmed. Inspect its effects before starting a new run.')
      return
    }
    if (!job) {
      await this.#inspect(run.id, 'The job record is missing. Inspect its effects before starting a new run.')
      return
    }
    if (!validFlowJob(job) || job.id !== started.jobId || job.startedBy !== 'flow' || job.flow?.run !== run.id ||
      job.flow.card !== card || job.flow.kind !== 'job' || job.flow.role !== role.id || job.flow.operation !== identity.operation ||
      job.project !== run.stepProject || job.plugin !== role.job.plugin || job.kind !== role.job.kind || job.endedAt === undefined ||
      job.state === 'running' || job.state === 'queued') {
      await this.#inspect(run.id, 'The job record is uncertain. Inspect its effects before starting a new run.')
      return
    }
    const output = jobOutput(identity, job, job.endedAt >= prepared.deadline, this.#hostSteps?.artifactFacts?.(job))
    const terminal = events.find(event => event.phase === 'terminal')
    if (!terminal) await this.#stepRecorder.append({ ...identity, phase: 'terminal', output })
    else {
      // Historical metadata may outlive its bytes. Compare immutable job facts only.
      const { artifactFacts: _saved, ...saved } = terminal.output
      const { artifactFacts: _live, ...live } = output
      if (!isDeepStrictEqual(saved, live)) {
        await this.#inspect(run.id, 'The saved job outcome disagrees with its Flow record. Inspect the job before starting a new run.')
        return
      }
    }
    await this.#completeHost(terminal?.output ?? output)
  }

  async #settleHost(identity: FlowStepIdentity, job: PluginJob, expired: boolean): Promise<void> {
    const { run: id, card, operation } = identity
    const run = this.#get(id)
    if (this.#disposed || !run.rounds.at(-1)?.cards.includes(card)) return
    if (!run.steps?.some(step => step.operation === operation && step.phase === 'started' && step.jobId === job.id) ||
      run.steps.some(step => step.operation === operation && step.phase === 'terminal')) return
    this.#hostJobs.delete(id)
    const output = jobOutput(identity, job, expired, this.#hostSteps?.artifactFacts?.(job))
    // A cancelled job can settle after Stop. Keep its result without handing out work.
    await this.#stepRecorder.append({ ...identity, phase: 'terminal', output })
    await this.#completeHost(output)
  }

  async #completeHost(output: FlowStepOutput, released?: StoredFlowExecution['intake']): Promise<void> {
    const { run: id, card, outcome } = output
    const run = this.#get(id)
    if (this.#disposed || this.#stopRequests.has(id) || run.state !== 'running') return
    // Live settlement and restart both retain the terminal record until release.
    if (output.kind === 'job' && outcome === 'cancelled' && run.intake?.dispatchHeld && !released) return
    const hardStop = !canRouteFlowStep(output.kind, outcome)
    if (hardStop) {
      await this.#finish(id, 'stopped', output.reason ?? `The ${output.kind} step was ${outcome}.`, { kind: output.kind, card, outcome }, released)
    }
    const context = stepHandoff(this.#team.stateFor(run.goal).intents, card,
      run.steps?.flatMap(step => step.phase === 'terminal' ? [step.output] : []) ?? [])
    const current = this.#team.stateFor(run.goal).intents.find(one => one.id === card)
    if (current?.hostStep !== output.kind) throw new Error('The saved host card does not match this operation.')
    if (!done(current)) await this.#team.intentAction(run.goal, card, 'done', output.reason, outcome, context, undefined, { kind: 'flow', name: run.document.flow.name })
    const saved = this.#team.stateFor(run.goal).intents.find(one => one.id === card)
    if (saved?.state !== 'done' || saved.outcome !== outcome) throw new Error('The host card could not be saved.')
    if (!hardStop && !this.#stopRequests.has(id)) await this.#advance(id)
  }

  /**
   * Every Seat that worked a round of these roles, with the provider its
   * runtime reads as (null when unknown) and the card it held, when the
   * round's own journal still names one — what a stall names when an
   * unreadable provider is the reason nothing can be seated after it.
   */
  async #writerSeats(
    run: StoredFlowExecution,
    roles: readonly string[],
  ): Promise<readonly { readonly card: number | null; readonly runtime: string | null; readonly provider: string | null }[]> {
    const out: { readonly card: number | null; readonly runtime: string | null; readonly provider: string | null }[] = []
    for (const round of run.rounds) {
      if (!roles.includes(round.role)) continue
      for (const id of round.seats) {
        const seat = this.#port.seatOf(id)
        const card = run.operations.find((one) => one.kind === 'seat' && one.seat === id)?.card ?? null
        out.push({
          card,
          runtime: seat?.session.runtime ?? null,
          provider: seat ? await this.#port.providerOf(seat.session.runtime, seat.checkout.cwd) : null,
        })
      }
    }
    return out
  }

  /** The agent the person said yes to on each seat of this role, by its place; a seat they said nothing of holds none. */
  #confirmedReviewers(run: StoredFlowExecution, role: string, predecessors: readonly string[], actual: readonly (string | null)[]): readonly (string | undefined)[] {
    if (!run.independent?.length || !run.independentRuntimes) return []
    const expected = new Set(predecessors.flatMap(id => run.independentRuntimes?.[id] ?? []))
    const observed = new Set(actual)
    if (expected.size === 0 || expected.size !== observed.size || [...expected].some(runtime => !observed.has(runtime))) return []
    return (run.independentRuntimes[role] ?? []).map((runtime, index) => saidOfSeat(run.independent, role, index) ? runtime : undefined)
  }

  /** Whether a yes stands for this open seat on `runtime`: its own, by its card's place in the round, or every seat's where that is not recorded. */
  #saidOf(run: StoredFlowExecution, role: string, seat: string, confirmed: readonly (string | undefined)[], runtime: string): boolean {
    const card = run.operations.find((one) => one.kind === 'seat' && one.seat === seat)?.card
    const place = run.rounds.find((one) => one.role === role && one.seats.includes(seat))?.cards.findIndex((one) => one === card) ?? -1
    return place >= 0 ? confirmed[place] === runtime : confirmed.includes(runtime) && confirmed.every((one) => one !== undefined)
  }

  /**
   * Why independence could not be proven, when every candidate was refused
   * only because an earlier round's own provider could not be read at all —
   * never when every candidate was merely already used. Names the earliest
   * such card, by number, and the agent that held it, by its own
   * presentation name, never a raw runtime id. The way forward differs by
   * whether there is anything to fix: an agent with a reader that merely
   * could not rule an override out can have that configuration fixed; an
   * agent with no reader at all (Cursor, say) has nothing there to point
   * at, so the only way forward is to drop `independentOf` for this step or
   * seat that earlier card on an agent whose provider can be read. The
   * guard stays fail-closed either way — this only changes what the stall
   * says.
   */
  #unreadableProviderStall(writers: readonly { readonly card: number | null; readonly runtime: string | null; readonly provider: string | null }[]): string {
    const first = writers.find((one) => one.provider === null)
    if (!first) return INDEPENDENT
    const name = first.runtime ? this.#port.presentationOf?.(first.runtime) : null
    const location = first.card !== null ? `card #${first.card}` : 'an earlier seat'
    const who = name ? `the agent on ${location}, ${name},` : `the agent on ${location}`
    const readable = first.runtime !== null && (this.#port.canReadProvider?.(first.runtime) ?? false)
    const advice = readable
      ? 'Fix that agent’s own configuration if something there points it at another host, or run this role without independentOf.'
      : 'That agent has no provider reader at all, so the only way forward is to run this role without independentOf, or to seat that earlier card on an agent whose provider can be read.'
    return `This step needs an independent provider, but ${who} could not have its provider read, so no seat can be proven independent of it. ${advice}`
  }

  /**
   * Opens one Seat per slot, then — only once every one of them is durable —
   * sends each its card. False when the round could not be seated; the run
   * is stalled with the reason and only this round's new openings released.
   */
  /**
   * The rule of #1053: a card's checkout holds every commit its order hands
   * it as the work to act on. Read from the same dependency walk every
   * evidence question starts from. A card that shares its predecessor's own
   * tree — not isolated, and that work written in the Goal's own checkout —
   * already holds it. Otherwise one commit is a lane cut from it, several are
   * named in the order (each is in this repository, so any checkout reaches
   * it by its id), and work with no clean commit to cut from, or no Seat to
   * read it through, stops the round.
   */
  async #planSeats(run: StoredFlowExecution, round: FlowRoundState, isolate: boolean, dependsOn: readonly number[]): Promise<SeatPlan | string> {
    const revision = round.cause.endsWith(`:${REVIEW_AGAIN_RULE}`) ? run.reviewAgain?.[String(round.personRequested)]?.revision : undefined
    if (revision) return { base: revision.from.at, handed: [revision.from] }
    if (run.target?.kind === 'pull-request' && round.cards.some(card => this.requiresReview(run.goal, card))) {
      const frozen = run.target
      const bound = frozen.reviewBound !== false && !!frozen.repository && !!frozen.baseRef && !!frozen.base
      if (!frozen.pr || !frozen.head || !this.#port.reviewTarget) {
        return 'This pull request review has no complete saved target. Start a fresh review from the pull request.'
      }
      const current = await this.#port.reviewTarget(run.goal, { title: '', detail: null }, frozen.pr)
      if ('why' in current || !bound && current.at !== frozen.head || bound && (!current.reviewTarget || current.reviewTarget.repository !== frozen.repository ||
          current.reviewTarget.number !== frozen.pr || current.reviewTarget.head !== frozen.head ||
          current.reviewTarget.baseRef !== frozen.baseRef || current.reviewTarget.baseTip !== frozen.base)) {
        return 'The pull request target changed or could not be verified. Start a fresh review.'
      }
    }
    const closure = await this.#closure(run, dependsOn)
    // A person or read-only step can precede the review without supplying a
    // writer's revision. Resolve the review's PR only after that walk is empty.
    if (closure.subjects.length === 0 && closure.unsettled.length === 0 && !closure.refusal) {
      const card = this.#team.stateFor(run.goal).intents.find((one) => one.id === round.cards[0])
      if (!run.target?.head && run.target?.kind !== 'working-diff' && card && this.requiresReview(run.goal, card.id) && this.#port.reviewTarget) {
        const target = await this.#port.reviewTarget(run.goal, { title: card.title, detail: card.detail }, this.#targetPr(run))
        await this.#team.reviewAvailability(run.goal, card.id, 'why' in target ? target.why : null)
        await this.#team.flush()
        if ('at' in target) return { base: target.at, handed: [] }
      }
      return { base: run.base?.at ?? run.lead?.base ?? null, handed: [] }
    }
    const board = this.#team.stateFor(run.goal)
    const shared = board.cwd ?? board.root
    const apart = (cwd: string): boolean => isolate || !sameCanonicalPath(cwd, shared)
    // Work no checkout can be given stops the round, unless the card shares that work's own tree.
    for (const one of closure.unsettled) {
      const seat = this.#seatForCard(run, one.card).seat
      if (!seat || apart(seat.checkout.cwd)) return UNREACHABLE(round.cards, one.card, one.why)
    }
    const handed = closure.subjects.map((one) => ({ card: one.card, at: one.at, branch: one.checkout.branch, cwd: one.checkout.cwd }))
    // The one rule a dry run states too (`rolesAtPredecessor`), so what it said is what runs.
    const where = handedCheckout(isolate, handed.map((one) => ({ apart: !sameCanonicalPath(one.cwd, shared) })))
    if (where === 'own') return { base: run.base?.at ?? run.lead?.base ?? null, handed: [] }
    return { base: where === 'lane' ? handed[0]!.at : run.base?.at ?? run.lead?.base ?? null, handed }
  }

  async #seatRound(
    id: string, round: FlowRoundState, bindings: readonly FlowBinding[], isolate: boolean, independentOf: readonly string[], base: string | null = null,
  ): Promise<boolean> {
    const openedNow: string[] = []
    const fail = async (reason: string): Promise<false> => {
      const run = this.#get(id)
      /* A Seat this attempt opened has been handed nothing yet, but it is
         still in its brief's turn, and a busy Seat refuses a release: left
         open, it would hold its card and pick it up through `await_work`
         while the run stands stalled — the sibling of a refused card working
         anyway (#1015). So its turn is interrupted first, whoever started the
         run. */
      await this.#release(run.goal, openedNow, true, id)
      await this.#stall(id, reason)
      return false
    }
    /*
     * A trigger's gate is asked again before every Seat opens and every card
     * is handed over, not only when the round opens: a stop, a pause or the
     * cap landing while the round is still seating reaches the very next
     * step (review #898). A hold keeps what is open for its release; any
     * other refusal lets this round's new Seats go, interrupted.
     */
    const mayGo = async (): Promise<boolean | 'fail'> => {
      const current = this.#get(id)
      if (this.#stopRequests.has(id) || current.state !== 'running') return false
      if (current.lead && !await this.#mayDispatch(id)) return false
      if (!current.intake) return true
      if (current.intake.dispatchHeld) return false
      const verdict = await this.#gateOf(id)
      if (verdict.ok) return true
      if (verdict.pending) return false
      if (verdict.transient) {
        await this.#hold(id, verdict.reason)
        return false
      }
      await fail(verdict.reason)
      return 'fail'
    }
    const seats: SeatRecord[] = []
    for (const [index, binding] of bindings.entries()) {
      let run = this.#get(id)
      const card = round.cards[index]!
      const key = `seat:${round.n}:${index}`
      let prior = run.operations.find((one) => one.key === key)
      if (!prior && run.lead && round.role === 'implement' && run.rounds.some(one => one.n <= round.n && one.cause.startsWith('cause:lead:'))) {
        const earlier = run.rounds.filter(one => one.n < round.n && one.role === 'implement').at(-1)
        // The slot's own Seat, from its operation: a Seat replaced at a usage limit appends to the round, so its index moves.
        const slot = earlier && (run.operations.find(one => one.key === `seat:${earlier.n}:${index}`)?.seat ?? earlier.seats[index])
        const seat = slot && this.#port.seatOf(slot)
        if (!seat || !await this.#sameSeat(id, seat, card, round.role, 'released')) return false
        run = await this.#put(this.#operation(this.#get(id), key, { kind: 'seat', state: 'finished', card, seat: String(seat.id) }))
        prior = run.operations.find(one => one.key === key)
      }
      if (prior?.state === 'finished' && prior.seat) {
        const kept = this.#port.seatOf(prior.seat)
        if (!kept) return fail(`The Seat recorded for card #${card} can no longer be read. Its work is kept; start a new run.`)
        // The Seat's journal can land before validation. A recovery still proves its lane and initial HEAD before its first order.
        if (isolate || base !== null) {
          const lane = this.#port.laneOf(kept)
          if (!lane || lane.cwd !== kept.checkout.cwd || lane.ports.end < lane.ports.start || lane.state === 'released' || lane.state === 'reserved') {
            openedNow.push(String(kept.id))
            return fail(LANE_REFUSED)
          }
        }
        const handed = run.operations.some((one) => one.key === `turn:${round.n}:${index}` && one.state === 'finished')
        if (!handed && base !== null && !(run.lead && round.role === 'implement' && run.rounds.some(one => one.cause.startsWith('cause:lead:'))) && (await this.#port.headOf(kept.checkout.cwd, null)).at !== base) {
          openedNow.push(String(kept.id))
          return fail(NOT_AT_BASE(card, base))
        }
        const current = this.#get(id), saved = current.rounds.find(one => one.n === round.n)!
        if (!saved.seats.includes(String(kept.id))) await this.#put(this.#round(current, { ...saved, seats: [...saved.seats, String(kept.id)] }))
        seats.push(kept)
        continue
      }
      if (prior?.state === 'started' || prior?.state === 'uncertain') {
        return fail(`A Seat for card #${card} may have opened while the desk was stopped. Check this Goal’s conversations, then start a new run.`)
      }
      // Independence is decided on providers the host knows, before and after opening.
      let candidates: readonly FlowSeat[] = binding.seats
      let writers: Set<string | null> | null = null
      let confirmedRuntime: string | undefined
      if (independentOf.length > 0) {
        const priorSeats = await this.#writerSeats(run, independentOf)
        confirmedRuntime = this.#confirmedReviewers(run, round.role, independentOf, priorSeats.map(one => one.runtime))[index]
        const known = new Set(priorSeats.map((one) => one.provider))
        writers = known
        const offered = binding.seats.length > 0 ? binding.seats : binding.agent.prefer
        const board = this.#team.stateFor(run.goal)
        const kept: FlowSeat[] = []
        const blockedByUnreadablePredecessor = known.has(null) && !confirmedRuntime
        if (!blockedByUnreadablePredecessor) {
          for (const seat of offered) {
            const provider = await this.#port.providerOf(seat.runtime, board.cwd ?? board.root)
            if (!independentProviderReason(provider, known, seat.runtime === confirmedRuntime)) kept.push(seat)
          }
        }
        candidates = kept
        // Name the uncertainty only when it blocked filtering. Once confirmed,
        // an unreadable predecessor cannot hide the known collisions that
        // actually rejected every candidate.
        if (candidates.length === 0) return fail(blockedByUnreadablePredecessor ? this.#unreadableProviderStall(priorSeats) : INDEPENDENT)
      }
      if (await this.#port.digestOf(run.goal, binding.agent.id) !== binding.digest) return fail(BRIEF_CHANGED)
      if (await mayGo() !== true) return false
      run = await this.#put(this.#operation(this.#get(id), key, { kind: 'seat', state: 'started', card, seat: null }))
      // A Stop accepted during the journal must precede the initial brief.
      if (this.#stopRequests.has(id) || run.state !== 'running' || (run.lead && !await this.#mayDispatch(id))) {
        await this.#put(this.#operation(this.#get(id), key, { kind: 'seat', state: 'uncertain', card, seat: null }))
        return false
      }
      let record: SeatRecord
      try {
        record = await this.#port.openSeat({
          goal: run.goal, agent: binding.agent.id, role: round.role,
          ...(candidates.length ? { seats: candidates } : {}),
          grant: { kind: 'ceiling', level: binding.grant }, card, isolate: isolate || base !== null,
          /* A lane the file did not ask for, for a Seat that only reads, is
             let go — ports and browser profile — when that Seat closes. */
          ...(base !== null ? { base, ...(!isolate && binding.grant === 'read' ? { reading: true as const } : {}) } : {}),
          // The run's own frozen policy, read from its record every time — never the request that started it.
          ...(run.requireHeld === true ? { requireHeld: true as const } : {}),
          ...(run.starts ? { starts: run.starts } : {}),
          ...(run.attended === false ? { unattended: true as const } : {}),
        })
      } catch (error) {
        // The opening failed and said so: nothing is left open for this slot.
        await this.#put(this.#operation(this.#get(id), key, { kind: 'seat', state: 'finished', card, seat: null }))
        return fail(seatRefused(card, round.cards, error instanceof Error ? error.message : String(error)))
      }
      openedNow.push(String(record.id))
      await this.#put(this.#operation(this.#get(id), key, { kind: 'seat', state: 'finished', card, seat: String(record.id) }))
      if (record.briefDigest !== binding.digest) return fail(BRIEF_CHANGED)
      if (writers) {
        const actual = await this.#port.providerOf(record.session.runtime, record.checkout.cwd)
        if (independentProviderReason(actual, writers, record.session.runtime === confirmedRuntime)) return fail(INDEPENDENT)
      }
      if (isolate || base !== null) {
        const lane = this.#port.laneOf(record)
        if (!lane || lane.cwd !== record.checkout.cwd || lane.ports.end < lane.ports.start || lane.state === 'released' || lane.state === 'reserved') return fail(LANE_REFUSED)
      }
      /* A card handed one predecessor's work is given it only in a checkout
         at that commit, read fresh from git. Otherwise a run that works on
         one commit hands work only to a Seat whose own checkout is at that
         commit — never to one that opened on whatever the project had
         checked out. */
      const pinned = this.#get(id).target?.head ?? null
      if (base !== null) {
        if ((await this.#port.headOf(record.checkout.cwd, null)).at !== base) return fail(NOT_AT_BASE(card, base))
      } else if (pinned !== null && (await this.#port.headOf(record.checkout.cwd, null)).at !== pinned) return fail(NOT_AT_TARGET(card))
      try {
        this.#team.setRole(run.goal, record.session.runtime, record.session.sessionId, round.role)
      } catch (error) {
        this.#port.log('a flow Seat could not be given its role on the board', { run: id, error: error instanceof Error ? error.message : String(error) })
      }
      const current = this.#get(id)
      const kept = current.rounds.find((one) => one.n === round.n)!
      if (!kept.seats.includes(String(record.id))) await this.#put(this.#round(current, { ...kept, seats: [...kept.seats, String(record.id)] }))
      seats.push(record)
    }
    // Every Seat of the round is durable; only now does any of them get its card.
    for (const [index, seat] of seats.entries()) {
      const key = `turn:${round.n}:${index}`
      const prior = this.#get(id).operations.find((one) => one.key === key)
      if (prior?.state === 'finished') continue
      if (prior?.state === 'started' || prior?.state === 'uncertain') {
        return fail(`The order for card #${round.cards[index]} may not have reached its Seat while the desk was stopped. Check that conversation, then start a new run.`)
      }
      const cardId = round.cards[index] ?? null
      if (await mayGo() !== true) return false
      const handed = await this.#handOver(id, key, seat, cardId, bindings[index]!)
      if (handed !== null) return fail(`Card #${cardId} could not be handed to its Seat: ${handed}`)
    }
    return true
  }

  /**
   * Hands one Seat its card, journaled under `key`; null once that is settled.
   *
   * A Seat is handed its brief in a turn of its own, and a busy agent refuses
   * a second message until that turn ends. A Seat still inside a turn is not
   * refused work: its card is already claimed for it, and `await_work` hands
   * it over the moment it asks. So the order is left `prepared` — decided,
   * not sent — and the end of that turn sends it (`reArm`) if the card is
   * still open then. A card already finished, as a Seat that got on with it
   * inside its brief's turn finishes it, needs no order at all. Only a send
   * refused for any other reason is a refusal (the answer, its words).
   */
  async #handOver(id: string, key: string, seat: SeatRecord, cardId: number | null, binding: FlowBinding, lead?: string): Promise<string | null> {
    if (this.#get(id).lead && !await this.#mayDispatch(id)) return 'lead-dispatch-refused'
    const cardNow = (): Intent | undefined => this.#team.stateFor(this.#get(id).goal).intents.find((one) => one.id === cardId)
    const turn = (state: FlowOperation['state']) => this.#put(this.#operation(this.#get(id), key, { kind: 'turn', state, card: cardId, seat: String(seat.id) }))
    if (done(cardNow())) {
      await turn('finished')
      return null
    }
    // A Seat whose usage limit carry-on is still answering is carry-on's (§9.3), on every path that hands work out —
    // a re-arm, a round a restart finishes seating, a release: the order waits, prepared, for carry-on to let go.
    if (!seat.closed && await this.#port.carryOnHolds?.(seat.session.runtime, seat.session.sessionId)) {
      await turn('prepared')
      return null
    }
    const run = this.#get(id)
    if (run.lead && !await this.#port.holdLeadSeat?.(seat, binding.grant)) return 'lead-worker-ceiling-not-held'
    const found = cardId === null ? null : this.#cardOf(run.goal, cardId)
    const plan = found?.run.id === id ? run.seatPlans?.[String(found.round.n)] : undefined
    // Recovery can resume directly from a journaled Seat, before seating completed.
    // Prove its initial commit before its first order, but let later turns keep its work.
    const lineage = this.#lineage(run, String(seat.id))
    const handed = run.operations.some((one) => one.kind === 'turn' && one.card === cardId && one.seat !== null && lineage.has(one.seat) && one.state === 'finished')
    if (!handed && plan?.base != null) {
      const lane = this.#port.laneOf(seat)
      const reason = !lane || lane.cwd !== seat.checkout.cwd || lane.ports.end < lane.ports.start || lane.state === 'released' || lane.state === 'reserved'
        ? LANE_REFUSED
        : (await this.#port.headOf(seat.checkout.cwd, null)).at !== plan.base ? NOT_AT_BASE(cardId!, plan.base) : null
      if (reason !== null) {
        await this.#release(run.goal, [String(seat.id)], true, id)
        return reason
      }
    }
    if (this.#port.busy?.(seat)) {
      await turn('prepared')
      return null
    }
    const card = cardNow()
    if (card && !card.claim) {
      try {
        const claimed = await this.#team.claim(card.id, seat.session)
        if (!claimed.startsWith('Claimed') && !claimed.startsWith('You already hold')) return claimed
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    }
    // The card goes out now, so no later look at this Seat is owed another one.
    this.#dropLooks((_look, of) => of === String(seat.id))
    await turn('started')
    // The same boundary applies to later card handovers and re-arms.
    if (this.#stopRequests.has(id) || this.#get(id).state !== 'running') {
      await turn('uncertain')
      return 'This flow was stopped before this turn was handed over.'
    }
    if (this.#get(id).lead && !await this.#mayDispatch(id)) { await turn('uncertain'); return 'lead-dispatch-refused' }
    if (this.#get(id).stepProject && !await this.#providersCurrent(this.#get(id))) throw new StopPending()
    const seated = this.#get(id).operations.find((one) => one.kind === 'seat' && one.seat === String(seat.id))
    const last = this.#port.lastTurn?.(seat) ?? null
    const sent: SeatOrder = { after: last }
    try {
      const order = this.#cardOrder(this.#get(id), cardNow(), binding, seat.session)
      this.#orders.set(String(seat.id), sent)
      const acknowledged = await this.#port.order(seat, lead ? `${lead}\n\n${order}` : order)
      if (acknowledged !== undefined) sent.turn = acknowledged
    } catch (error) {
      this.#orders.delete(String(seat.id))
      // A turn that began between the look and the send is the same Seat at work, not a refusal.
      if (this.#port.busy?.(seat) || done(cardNow())) {
        await turn(done(cardNow()) ? 'finished' : 'prepared')
        return null
      }
      await turn('finished')
      /* The program went away while it was asked, which is no refusal (#2935).
         An order no turn answered is a hand-back like any other, with the same
         waits and limit; one whose turn did begin is the host's to report, and
         is not sent from here. An answer is kept, and asked for again. */
      if (isRuntimeDown(error) && lead === undefined && seated) {
        if ((this.#port.lastTurn?.(seat) ?? null) === last) this.#lookAgain(id, seated, 'agent-stopped', { at: 'before' })
        return null
      }
      return error instanceof Error ? error.message : String(error)
    }
    // A failed journal write must still leave an accepted order watched.
    if (seated) this.#watchBegin(id, seated)
    await turn('finished')
    return null
  }

  #cardOrder(run: StoredFlowExecution, card: Intent | undefined, binding: FlowBinding, reader?: { readonly runtime: string; readonly sessionId: string }): string {
    const answers = roleAnswers(policyOf(run), binding.role, binding.agent.answers)
    const found = card ? this.#cardOf(run.goal, card.id) : null
    const round = found?.run.id === run.id ? found.round : undefined
    const packet = round ? run.reviewPackets?.[String(round.n)]?.text ?? null : null
    const seating = round ? run.seatPlans?.[String(round.n)] : undefined
    const handed = !seating || seating.handed.length === 0 ? null : seating.handed.length === 1 && seating.base === seating.handed[0]!.at
      ? `Your checkout was cut at ${seating.base}, the commit ${seating.handed.map((one) => `card #${one.card}`).join(' and ')} finished at, so the work you are handed is already in it.`
      : [
        'The work you are handed is on more than one line, and every one of these commits is in this repository, so your own checkout reaches each by its id (git show <commit>:<path>, git diff <commit> <commit>):',
        ...seating.handed.map((one) => `- card #${one.card}: ${one.at}${one.branch ? ` on ${one.branch}` : ''}, written in ${one.cwd}`),
        'Read those folders if you need to; never write in one.',
      ].join('\n')
    const sentence = this.#port.goalSentence?.(run.goal)?.trim() || null
    return [
      `Card #${card?.id ?? '?'} on this Goal is yours: ${card?.title ?? ''}`,
      sentence && sentence !== card?.title?.trim() ? `The Goal it serves: ${sentence}` : null,
      card?.detail ?? null,
      card ? personAdditionWords(card) : null,
      'It is already claimed for you. Work only on this card.',
      // The host claimed the card, so the claim's words never reached the Seat: what it depends on left is here (sam-58).
      card && reader ? this.#team.handedDownWords(run.goal, card.id, reader) : null,
      answers.length > 0
        ? `When it is done, call complete_claim for #${card?.id} with an outcome of exactly one of: ${answers.join(', ')}.`
        : `When it is done, call complete_claim for #${card?.id}.`,
      card?.claim?.resumed ? 'Your preserved work predates this claim and remains this card’s to commit with commit_work.' : null,
      handed,
      packet,
      `Flow run ${run.id}.`,
    ].filter((one): one is string => Boolean(one)).join('\n\n')
  }

  // ---------------------------------------------------------------- checks

  /**
   * The bounded, host-derived context every check of a round shares —
   * `HARNESSDESK_FLOW_CONTEXT` — built once from every predecessor subject,
   * lane included, whether this round runs one aggregate card or fans out
   * over them: a fanned-out card's own subject is not the only one a script
   * might reasonably want to compare itself against.
   */
  #checkContext(run: StoredFlowExecution, round: number, subjects: readonly FlowSubject[]): string {
    const withPorts: FlowCheckContext['subjects'][number][] = []
    for (const subject of subjects) {
      const seat = this.#seatForCard(run, subject.card).seat
      const lane = seat ? this.#port.laneOf(seat) : null
      withPorts.push({
        card: subject.card, at: subject.at, cwd: subject.checkout.cwd, branch: subject.checkout.branch,
        portStart: lane?.ports.start ?? null, portEnd: lane?.ports.end ?? null,
      })
    }
    const context: FlowCheckContext = { version: 1, goal: run.goal, round, subjects: withPorts }
    return JSON.stringify(context)
  }

  /**
   * A check round's plan, read once as the round opens: the writers it
   * depends on, each at its head right now. With no explicit `cwd` it fans
   * out, one card per writer in that writer's own checkout; a writer with no
   * clean head stops the round (a string, the reason) rather than being
   * checked in something else's place or quietly left out. An explicit `cwd`
   * is one aggregate card, resolved inside the Goal's checkout; one outside
   * it is recorded as refused, so its card exists and says why. With no
   * writer at all it is one aggregate card in the Goal's checkout; for a
   * Run started away from the desk that is refused too, since the Goal's checkout is
   * the project's own folder.
   */
  async #planCheck(run: StoredFlowExecution, round: number, check: FlowCheck, dependsOn: readonly number[]): Promise<CheckPlan | string> {
    const closure = await this.#closure(run, dependsOn)
    const context = this.#checkContext(run, round, closure.subjects)
    const board = this.#team.stateFor(run.goal)
    const base = board.cwd ?? board.root
    const at = async (cwd: string): Promise<string | null> => (await this.#port.headOf(cwd, null)).at
    const away = startedAway(run)
    if (check.cwd) {
      if (isAbsolute(check.cwd)) return { context, targets: [{ cwd: base, at: null }], refused: CHECK_CWD_OUTSIDE }
      if (run.base) return this.#baseCheck(run, base, check.cwd, context)
      // A folder of the Goal's checkout is a folder of the project itself.
      if (away) return { context, targets: [{ cwd: base, at: null }], refused: CHECK_IN_PROJECT_FROM_AWAY }
      let cwd: string
      try {
        cwd = await (await ConfinedTree.open(base)).resolveDir(insideRelative(check.cwd))
      } catch {
        return { context, targets: [{ cwd: base, at: null }], refused: CHECK_CWD_OUTSIDE }
      }
      return { context, targets: [{ cwd, at: await at(cwd) }], refused: null }
    }
    const [unsettled] = closure.unsettled
    if (unsettled) {
      return `Card #${unsettled.card}: ${unsettled.why}, so there is no revision of it to check. Start a new run once it has one.`
    }
    if (closure.subjects.length > 0) {
      return { context, targets: closure.subjects.map((one) => ({ cwd: one.checkout.cwd, at: one.at })), refused: null }
    }
    if (run.base) return this.#baseCheck(run, base, null, context)
    // No writer's checkout and no base to open one from: what is left is the Goal's checkout, the project's own folder.
    if (away) return { context, targets: [{ cwd: base, at: null }], refused: CHECK_IN_PROJECT_FROM_AWAY }
    return { context, targets: [{ cwd: base, at: await at(base) }], refused: null }
  }

  /** A check with no predecessor uses a retained managed checkout of the frozen base, so its evidence remains readable. */
  async #baseCheck(run: StoredFlowExecution, root: string, relative: string | null, context: string): Promise<CheckPlan> {
    if (!this.#port.checkoutAt || !run.base) throw new Error('This desk cannot open a checkout for the Flow base check.')
    // Refuse traversal before making a checkout; resolve symlinks against the fetched tree, never stale local files.
    if (relative !== null) {
      try { insideRelative(relative) } catch { return { context, targets: [{ cwd: root, at: null }], refused: CHECK_CWD_OUTSIDE } }
    }
    // Planning holds the run queue too: register before cutting the tree so
    // Stop, pause and disposal reach this write without waiting for planning.
    const controller = new AbortController()
    const running = this.#checks.get(run.id) ?? new Set<AbortController>()
    this.#checks.set(run.id, running.add(controller))
    if (this.#stopRequests.has(run.id)) controller.abort()
    let checkout: Awaited<ReturnType<NonNullable<FlowExecutionPort['checkoutAt']>>>
    try {
      checkout = await this.#port.checkoutAt(root, run.base.at, { retained: true, signal: controller.signal })
    } finally {
      running.delete(controller)
      if (running.size === 0) this.#checks.delete(run.id)
    }
    let cwd = checkout.cwd
    if (relative !== null) {
      try { cwd = await (await ConfinedTree.open(cwd)).resolveDir(insideRelative(relative)) }
      catch {
        await checkout.remove()
        return { context, targets: [{ cwd: root, at: null }], refused: CHECK_CWD_OUTSIDE }
      }
    }
    return { context, targets: [{ cwd, at: run.base.at }], refused: null }
  }

  /**
   * Runs a check round's cards exactly where its journaled plan put them.
   * Each is journaled before it spawns, so a crash mid-run leaves it
   * `uncertain` for a person rather than run a second time, and its evidence
   * append is awaited before the card is marked done — a storage failure
   * stalls the run instead.
   */
  async #runCheckRound(id: string, round: FlowRoundState, check: FlowCheck): Promise<boolean> {
    if (round.cards.length === 0) return true
    const plan = this.#get(id).checkPlans?.[String(round.n)]
    if (!plan || plan.targets.length !== round.cards.length) return this.#failCheck(id, CHECK_UNPLANNED)
    if (plan.refused) return this.#failCheck(id, plan.refused)
    for (const [index, card] of round.cards.entries()) {
      const ok = await this.#runOneCheck(id, round, check, card, index, plan.targets[index]!, plan.context)
      if (!ok) return false
    }
    return true
  }

  async #runOneCheck(
    id: string, round: FlowRoundState, check: FlowCheck, card: number, index: number,
    target: CheckPlan['targets'][number], flowContext: string, background = false,
  ): Promise<boolean> {
    const key = `check:${round.n}:${index}`
    const live = `${id}:${key}`
    const stall = async (reason: string): Promise<void> => {
      if (this.#get(id).rounds.at(-1)?.n === round.n) await this.#stall(id, reason)
      else this.#port.log('an earlier check failed', { run: id, card, reason })
    }
    let run = this.#get(id)
    const prior = run.operations.find((one) => one.key === key)
    if (prior?.state === 'finished') return this.#completeCheckCard(id, key, card)
    if (prior?.state === 'started' || prior?.state === 'uncertain') {
      if (prior.state === 'started' && this.#liveCheckOperations.has(live)) return false
      await stall(`This check was interrupted. Inspect its effects, then choose Run again.`)
      return false
    }
    if (target.at !== null) {
      const head = await this.#port.headOf(target.cwd, null)
      if (head.at !== target.at) {
        await stall(`Card #${card}'s checkout has moved since this check was planned at ${target.at.slice(0, 12)}, so it was not run. Start a new run to check what is there now.`)
        return false
      }
    }
    if (run.lead && !await this.#mayDispatch(id)) return false
    // A trigger's gate is asked again before each check spawns: a stop, a pause or the cap reaches the next one.
    if (run.intake) {
      if (run.intake.dispatchHeld) return false
      const verdict = await this.#gateOf(id)
      if (!verdict.ok) {
        if (verdict.pending) return false
        if (verdict.transient) await this.#hold(id, verdict.reason)
        else await stall(verdict.reason)
        return false
      }
    }
    run = await this.#put(this.#operation(this.#get(id), key, { kind: 'check', state: 'started', card, seat: null }))
    // Stop can arrive during the startup write, before any controller exists.
    // Yield this queue item to Stop without launching the deferred effect.
    // A consented earlier retry may preserve stalled downstream work.
    if (this.#stopRequests.has(id) || (!background && run.state !== 'running') || (run.lead && !await this.#mayDispatch(id))) {
      await this.#put(this.#operation(this.#get(id), key, { kind: 'check', state: 'uncertain', card, seat: null }))
      return false
    }
    const controller = new AbortController()
    const running = this.#checks.get(run.id) ?? new Set<AbortController>()
    this.#checks.set(run.id, running.add(controller))
    let launched!: () => void
    const started = new Promise<void>((resolve) => { launched = resolve })
    const execute = async (): Promise<boolean> => {
      let outcome: Awaited<ReturnType<FlowExecutionPort['runCheck']>>
      try {
        outcome = await this.#port.runCheck(check.run, {
          cwd: target.cwd, timeoutSec: check.timeout, flowContext, signal: controller.signal, onStarted: launched,
        }, { goal: run.goal, card, name: round.role, round: round.n })
      } catch (error) {
        outcome = { result: { exit: null, timedOut: false, tail: '' }, evidence: null, problem: error instanceof Error ? error.message : String(error) }
      } finally {
        launched()
        running.delete(controller)
        if (running.size === 0) this.#checks.delete(run.id)
      }
      const complete = async (): Promise<boolean> => {
        if (controller.signal.aborted) {
          /* Stopped part-way by a pause or a stop: whatever it did is its own, and
             is never run again on its own — a person looks, then chooses Run again. */
          await this.#put(this.#operation(this.#get(id), key, { kind: 'check', state: 'uncertain', card, seat: null }))
          if (this.#get(id).state === 'running') await stall(CHECK_INTERRUPTED)
          return false
        }
        if (outcome.problem) {
          await this.#put(this.#operation(this.#get(id), key, { kind: 'check', state: 'uncertain', card, seat: null }))
          await stall(outcome.problem)
          return false
        }
        const said = check.exits[String(outcome.result.exit)] ?? check.otherwise
        const current = this.#get(id)
        const failed = outcome.result.exit !== 0 || outcome.result.timedOut
        const output = outcome.result.tail.slice(-TAIL_LIMIT)
        await this.#put(this.#operation({ ...current, checkCompletions: {
          ...current.checkCompletions, [key]: { outcome: said, tail: output.slice(0, 400),
            ...(failed && output ? { handoff: output, ...(outcome.result.cut || outcome.result.tail.length >= TAIL_LIMIT ? { cut: true as const } : {}) } : {}) },
        } }, key, { kind: 'check', state: 'finished', card, seat: null, exit: outcome.result.exit, timedOut: outcome.result.timedOut }))
        return this.#completeCheckCard(id, key, card)
      }
      if (!background) return complete()
      return this.#queue.within(id, async () => {
        const ok = await complete()
        if (ok && this.#get(id).state === 'running' && this.#get(id).rounds.at(-1)?.n === round.n) {
          const opened = await this.#runCheckRound(id, round, check)
          if (opened) await this.#advance(id)
        }
        return ok
      })
    }
    this.#liveCheckOperations.set(live, controller)
    const task = execute().finally(() => {
      if (this.#liveCheckOperations.get(live) === controller) this.#liveCheckOperations.delete(live)
    })
    if (!background) return task
    this.#checking.set(task, id)
    void task.finally(() => this.#checking.delete(task)).catch((error: unknown) => {
      this.#port.log('a retried check could not finish', { run: id, card, error: String(error) })
    })
    await started
    return true
  }

  /** A durable check result completes its card idempotently; replay never launches a command. */
  async #completeCheckCard(id: string, key: string, card: number): Promise<boolean> {
    const run = this.#get(id)
    const result = run.checkCompletions?.[key]
    if (!result) return true
    // Where only the end of the output was kept the card says so: its first line may be a fragment.
    const lead = result.cut ? CHECK_OUTPUT_END_LEAD : CHECK_OUTPUT_LEAD
    const context = result.handoff ? `${lead}${result.handoff}` : null
    await this.#team.intentAction(run.goal, card, 'done', result.tail || undefined, result.outcome, context, undefined,
      run.intake ? { kind: 'trigger', trigger: run.intake.trigger } : { kind: 'flow', name: run.document.flow.name })
    // The board can roll back an unsuccessful save without throwing. Keep the result pending until it is durable.
    const completed = this.#team.stateFor(run.goal).intents.find((one) => one.id === card)
    if (completed?.state !== 'done' || completed.outcome !== result.outcome) throw new Error(`Check card #${card} could not be saved. Its result is kept for recovery.`)
    const current = this.#get(id)
    const pending = { ...current.checkCompletions }
    delete pending[key]
    await this.#put({ ...current, checkCompletions: pending })
    return true
  }

  async #failCheck(id: string, reason: string): Promise<false> {
    await this.#stall(id, reason)
    return false
  }

  /** Snapshot of the exact card, attempt and checkout shown by a retry preview. */
  async previewCheck(id: string, card: number): Promise<CheckRetry> {
    const run = this.#get(id)
    if ([...this.#runs.values()].some(next => next.goal === run.goal && next.continues === id)) throw new Error('A newer Run continues this one. Run the check from that Run instead.')
    const found = this.#cardOf(run.goal, card)
    if (!found || found.run.id !== id) throw new Error(`Card #${card} belongs to no round of this run.`)
    const role = policyOf(run).roles.find((one) => one.id === found.round.role)
    const key = `check:${found.round.n}:${found.slot}`
    const operation = run.operations.find((one) => one.key === key)
    if (role?.kind !== 'check' || !operation || !['finished', 'uncertain'].includes(operation.state)) throw new Error('This check is not waiting to be run again.')
    if (run.intake?.dispatchHeld) throw new Error(DISPATCH_HELD)
    if (run.state === 'settled' || run.state === 'stopped') throw new Error(`This run is ${run.state === 'settled' ? 'done' : run.state}. Start a new run to run this check again.`)
    if (!['running', 'stalled'].includes(run.state)) throw new Error('This flow run cannot run a check.')
    this.#port.assertCheckCleanup?.(run.goal, card)
    const mutable = this.#port.canDispatch(run.goal)
    if (mutable && !mutable.ok) throw new Error(mutable.reason)
    const plan = run.checkPlans?.[String(found.round.n)]
    const target = plan?.targets[found.slot]
    if (!target || plan?.refused) throw new Error(plan?.refused ?? CHECK_UNPLANNED)
    const head = await this.#port.headOf(target.cwd, null)
    return { command: { role: role.id, run: role.check.run, cwd: target.cwd, timeout: role.check.timeout }, at: head.at,
      stamp: sourceDigest(JSON.stringify([operation, run.operationTimes[key], target])) }
  }

  /**
   * The person's own "Run again" for a finished or uncertain check: the operation is
   * re-armed exactly as a fresh round-open would run it, only once — the
   * caller (`flow/check/retry`) has already redeemed a token bound to this
   * exact run and card, so nothing here re-chooses the command or checkout.
   */
  async retryCheck(id: string, card: number, approved?: CheckRetry, stillAllowed?: () => void): Promise<FlowExecution> {
    return this.#queue.within(id, async () => {
      let run = this.#get(id)
      const fresh = await this.previewCheck(id, card)
      if (approved && JSON.stringify(fresh) !== JSON.stringify(approved)) throw new Error('This check or its checkout changed. Review the check again.')
      const found = this.#cardOf(run.goal, card)!
      const { round, slot } = found
      const role = policyOf(run).roles.find((one) => one.id === round.role)!
      if (role.kind !== 'check') throw new Error('This card is not a check.')
      const key = `check:${round.n}:${slot}`
      const plan = run.checkPlans![String(round.n)]!
      // A fresh consent can accept the same checkout at the revision it now holds.
      // Without a preview, internal callers retain the original revision guard.
      const target = approved ? { cwd: fresh.command.cwd, at: fresh.at } : plan.targets[slot]!
      const last = run.rounds.at(-1)?.n === round.n
      // Only the current check round can restart routing. An earlier retry
      // changes its own answer, never the downstream run's state or reason.
      const operations = run.operations.filter((one) => one.key !== key && !(last && one.key === `close:${round.n}`))
      const operationTimes = { ...run.operationTimes }
      delete operationTimes[key]
      if (last) delete operationTimes[`close:${round.n}`]
      const checkCompletions = { ...run.checkCompletions }
      delete checkCompletions[key]
      // Whoever asked waited for the Run's turn and for a look at the checkout: nothing of it is opened again before this.
      stillAllowed?.()
      run = await this.#put({ ...run, ...(last ? { state: 'running' as const, reason: null } : {}), operations, operationTimes,
        checkCompletions,
        rounds: last ? run.rounds.map((one) => one.n === round.n ? { ...one, state: 'running' as const } : one) : run.rounds,
        checkPlans: { ...run.checkPlans, [String(round.n)]: { ...plan, targets: plan.targets.map((one, index) => index === slot ? target : one) } },
      })
      await this.#team.intentAction(run.goal, card, 'reopen')
      await this.#team.flush()
      await this.#runOneCheck(id, round, role.check, card, slot, target, plan.context, true)
      return this.#projectExecution(this.#get(id))
    })
  }

  // -------------------------------------------------------------- advance

  /** A card caller waits for its run's routing, never unrelated work. */
  async cardContinuation(id: string): Promise<void> {
    for (;;) {
      await this.#queue.current(id)
      const closing = [...this.#closing].filter(([, run]) => run === id).map(([work]) => work)
      if (closing.length === 0) return
      await Promise.all(closing)
    }
  }

  completed(goal: string, card: number): void {
    const run = this.ownsCard(goal, card)
    if (!run) return
    void this.#queue.within(run.id, () => this.#advance(run.id)).catch((error: unknown) => {
      this.#port.log('a flow could not open its next round', { run: run.id, error: error instanceof Error ? error.message : String(error) })
    })
  }

  async wakeEvidence(goal: string): Promise<void> {
    for (const run of [...this.#runs.values()]) {
      if (run.goal !== goal || run.state !== 'running') continue
      await this.#queue.within(run.id, () => this.#advance(run.id)).catch((error: unknown) => {
        this.#port.log('a flow could not re-read its evidence', { run: run.id, error: error instanceof Error ? error.message : String(error) })
      })
    }
  }

  #pullRequestRound(id: string): FlowRoundState | undefined {
    const run = this.#runs.get(id)
    if (this.#disposed || run?.state !== 'running' || run.intake?.dispatchHeld) return
    const round = run.rounds.at(-1)
    if ((round?.state === 'waiting-evidence' || round?.state === 'opening') && round.pullRequestWait !== undefined && !this.#continued(run)) return round
  }

  #syncPullRequestPoll(id: string): void {
    if (!this.#port.lookForPullRequest) return
    if (this.#pullRequestRound(id)) this.#pullRequestWaits.add(id)
    else this.#pullRequestWaits.delete(id)
    if (this.#pullRequestWaits.size > 0 && !this.#pullRequestPoll) {
      this.#pullRequestPoll = setInterval(() => { void this.#pollPullRequests() }, POLL_INTERVAL_MS)
      this.#pullRequestPoll.unref()
    } else if (this.#pullRequestWaits.size === 0 && this.#pullRequestPoll) {
      clearInterval(this.#pullRequestPoll)
      this.#pullRequestPoll = null
    }
  }

  async #pollPullRequests(): Promise<void> {
    if (this.#pollingPullRequests) return
    this.#pollingPullRequests = true
    try {
      // Queue one poll at a time so an immediate look can run before the
      // rest of the sweep. Recheck that each wait is live before reading it.
      for (const id of [...this.#pullRequestWaits]) {
        this.#syncPullRequestPoll(id)
        await this.lookForPullRequest(id).catch(error => {
          this.#port.log('a flow could not re-read its pull request wait', { run: id, error: String(error) })
        })
      }
    } finally {
      this.#pollingPullRequests = false
    }
  }

  watchingPullRequest(goal: string, cwd: string): boolean {
    for (const id of this.#pullRequestWaits) {
      const run = this.#runs.get(id)
      if (run?.goal !== goal) continue
      const card = this.#pullRequestRound(id)?.pullRequestWait
      if (card !== undefined && this.#seatForCard(run, card).seat?.checkout.cwd === cwd) return true
    }
    return false
  }

  /** An immediate and a scheduled look share the same in-flight read for this wait. */
  async lookForPullRequest(id: string): Promise<void> {
    const run = this.#runs.get(id)
    const round = this.#pullRequestRound(id)
    const card = round?.pullRequestWait
    if (!run || !round || card === undefined || !this.#port.lookForPullRequest) return
    const key = JSON.stringify([id, round.n, card])
    const pending = this.#pullRequestLooks.get(key)
    if (pending) return pending
    const current = () => {
      const latest = this.#pullRequestRound(id)
      return latest?.n === round.n && latest.pullRequestWait === card && !this.#stopRequests.has(id)
    }
    const advance = () => this.#queue.within(id, async () => {
      if (current()) await this.#advance(id)
    })
    const writer = this.#writer(run, card)
    const work = this.#pullRequestReads.within('desk', async () => {
      if (!current()) return
      // A review-first run resolves its external pull request when judging
      // the rule. Let that existing read do the work for this kind of wait.
      if (!writer) return advance()
      try {
        const { subjects: [subject] } = await this.#heads(run, [card])
        if (subject && subject.checkout.branch !== null &&
            await this.#port.hasGitHubRemote?.(subject.checkout.cwd) !== false && current()) {
          await this.#port.lookForPullRequest?.(run.goal, subject, current)
        }
      } catch (error) {
        this.#port.log('a flow could not look for its pull request', { run: id, error: String(error) })
      }
    }).then(() => writer ? advance() : undefined).finally(() => this.#pullRequestLooks.delete(key))
    this.#pullRequestLooks.set(key, work)
    return work
  }

  /** What the last closed-or-closing round decides, recomputed from the board every time it is asked. */
  async #decision(run: StoredFlowExecution, round: FlowRoundState): Promise<{ decision: RuleDecision; completed: number[] } | null> {
    const board = this.#team.stateFor(run.goal)
    const cards = round.cards.map((id) => board.intents.find((one) => one.id === id))
    if (round.cards.length === 0 || cards.some((card) => !done(card))) return null
    // A person card set aside by "Review again" fires the review it saved, never a rule of the file; any other end
    // of that card — an answer, or a write that never reached the board — is read as the Flow reads it.
    const again = run.reviewAgain?.[String(round.n)]
    if (again && cards.some((card) => card?.id === again.card && card.state === 'abandoned' && card.note === reviewAgainNote(again))) {
      return {
        decision: { kind: 'fire', rule: { id: REVIEW_AGAIN_RULE, on: round.role, then: again.then }, evidence: again.evidence },
        completed: [...again.dependsOn],
      }
    }
    return {
      decision: await decide(policyOf(run), round.role, cards.map((card) => card?.outcome ?? null), (rule) => this.#guard(run, round, rule)),
      completed: cards.filter((card) => card?.state === 'done').map((card) => card!.id),
    }
  }

  async #advance(id: string): Promise<void> {
    if (this.#restoring.has(id) || this.#stopRequests.has(id)) return
    let run = this.#get(id)
    if (run.state !== 'running' || this.#continued(run)) return
    if (run.goal === '') return
    // A trigger's run whose firing is not yet recorded opens nothing and sends nothing.
    if (run.intake?.dispatchHeld) return
    const last = run.rounds.at(-1)
    if (!last) {
      await this.#afterStart(id)
      return
    }
    // An evidence wait always has cards, so one without any is a round the desk stopped while opening (#2945).
    if (last.state === 'opening' || (last.state === 'waiting-evidence' && last.cards.length === 0)) {
      // Half opened before a crash or a failed write: the same cause opens it the same way.
      const previous = run.rounds.find((one) => one.n === last.n - 1)
      const reopen = async (then: FlowThen, dependsOn: readonly number[], evidence = last.evidence): Promise<void> => {
        const { pullRequestWait, ...round } = last
        const waited = last.state !== 'opening' || pullRequestWait !== undefined || (last.cards.length > 0 && run.reason?.startsWith('Rule '))
        if (waited || JSON.stringify(evidence) !== JSON.stringify(last.evidence)) {
          await this.#put({ ...this.#round(run, { ...round, evidence, state: 'opening' }), ...(waited ? { reason: null } : {}) })
        }
        await this.#open(id, then, { key: last.cause, evidence }, dependsOn)
        if (this.#get(id).rounds.at(-1)?.state !== 'opening') await this.#advance(id)
      }
      if (last.cause.startsWith('cause:intake:') && run.intake?.again) return reopen(run.intake.again, [])
      if (last.cause === 'seed' || !previous) return reopen(policyOf(run).seed, [])
      // Nobody asks for a second look twice, so one half opened is finished here.
      const secondLook = secondLookKeyOf(last)
      if (secondLook !== null) return this.#recoverSecondLook(id, secondLook)
      // No rule opened the Lead's repair or a round for an outside cause. Whoever asked for one opens it, and a held one
      // is left opening on purpose.
      if (!last.cause.startsWith(`after:${previous.n}:`)) return
      const kept = this.#team.stateFor(run.goal).intents.find((one) => one.dispatch?.startsWith(`${id}:${last.n}:`))
      /* A person who was already asked keeps the question, whatever the project has checked out by now: the rule fired
         and was saved, and their answer reads the branch and the revision again (#2945). */
      const rule = policyOf(run).rules.find((one) => last.cause === `after:${previous.n}:${one.id}`)
      if (kept && rule?.then.role === last.role && policyOf(run).roles.find((one) => one.id === last.role)?.kind === 'person') {
        return reopen(rule.then, kept.dependsOn)
      }
      const earlier = await this.#decision(run, previous)
      if (earlier?.decision.kind === 'fire' && last.cause === `after:${previous.n}:${earlier.decision.rule.id}`) {
        // A card already on the Board was written from the facts the round kept; without one, it opens on what matched now.
        return reopen(earlier.decision.rule.then, earlier.completed, kept ? last.evidence : earlier.decision.evidence)
      }
      if (earlier?.decision.kind === 'wait') await this.#wait(run, last, earlier.decision)
      else if (earlier) {
        const why = earlier.decision.kind === 'none' ? earlier.decision.passed?.find((one) => last.cause === `after:${previous.n}:${one.rule}`)?.reason : null
        await this.#stall(id, `This step was not opened completely, and its rule no longer applies${why ? `: ${why}` : ''}. Choose Run again to go on.`)
      }
      return
    }
    const found = await this.#decision(run, last)
    if (!found) return
    if (found.decision.kind === 'wait' && found.decision.reason === AMBIGUOUS_REVIEWS) {
      await this.#stall(id, 'The reviews selected different revisions. Review the stopped run to see the attempts and start again with one revision to review.')
      return
    }
    // A completed review releases its findings even when the next rule is still waiting on evidence.
    const reviewing = run.findings && bindingsFor(run, last.role).some(reviewsIn)
    const routeReady = found.decision.kind !== 'wait'
    if ((routeReady || (reviewing && !run.findings?.closedRounds.includes(last.n))) && last.state !== 'closed') {
      const { pullRequestWait: _prior, ...round } = last
      const sentBack = found.decision.kind === 'fire' && found.decision.rule.id === REVIEW_AGAIN_RULE
      run = await this.#put({ ...this.#round(run, { ...round, state: 'closed', ...(sentBack ? { personRequested: round.personRequested ?? round.n } : {}) }), reason: null })
    }
    if (run.findings && (routeReady || reviewing)) {
      /* The close is journaled, then processed outside this queue, and no
         round opens until its processing is recorded: a restart that finds
         it started processes it again, keyed by the round, never twice. */
      const key = `close:${last.n}`
      const closing = run.operations.find((one) => one.key === key)
      if (closing?.state !== 'finished') {
        if (!closing) run = await this.#put(this.#operation(run, key, { kind: 'round', state: 'started', card: null, seat: null }))
        if (this.#closeListeners.size === 0) {
          await this.#closeUnwatched(id, last.n)
          run = this.#get(id)
        } else {
          this.#emitClosed(id, last.n)
          return
        }
      }
      const stopped = run.findings?.stopped
      // A person's "Another round" authorizes exactly this one transition past the stop; consumed here, not re-granted.
      const authorized = run.findings?.extraRound?.after === last.n
      const personTransition = found.decision.kind === 'fire' &&
        this.#personRequestOf(run, `after:${last.n}:${found.decision.rule.id}`, found.decision.rule.then.role) !== undefined
      if (stopped && stopped.round === last.n &&
          (stopped.reason === FINDINGS_PAUSE || (found.decision.kind === 'fire' && !authorized))) {
        if (stopped.budget && personTransition) {
          run = await this.#put({ ...run, findings: { ...run.findings!, stopped: null } })
        } else {
          const budget = stopped.budget ?? (stopped.ceiling
            ? { which: 'rounds' as const, used: automaticRoundsClosed(run.findings!.closedRounds, run.rounds) } : null)
          await this.#stall(id, stopped.reason, budget ? { kind: 'budget', ...budget } : { kind: 'stalled' })
          return
        }
      }
    }
    if (found.decision.kind === 'wait') return this.#wait(run, run.rounds.at(-1)!, found.decision)
    const failed = run.steps?.find(step => step.phase === 'terminal' && step.output.outcome === 'failed')
    if (failed) {
      const rule = found.decision.kind === 'fire' ? found.decision.rule : null
      const diagnostic = rule && last.cards.includes(failed.card) &&
        (rule.when?.every ?? rule.when?.any)?.includes('failed') &&
        policyOf(run).roles.some(role => role.id === rule.then.role && role.kind === 'agent')
      if (!diagnostic) {
        await this.#finish(id, 'stopped', `Job #${failed.card} failed.`, { kind: 'job', card: failed.card, outcome: 'failed' })
        return
      }
    }
    if (found.decision.kind === 'none') {
      // Led by the card's own title, not only its role: an outcome no rule
      // routes is not a mistake to hunt down — it is how this flow stops for
      // a person — so the reason points straight at the card, by name, and
      // the word that did it.
      const cards = this.#team.stateFor(run.goal).intents.filter((card) => last.cards.includes(card.id))
      // Only a person's step carries the desk's receipt; an agent's handoff is its own words.
      const byPerson = policyOf(run).roles.find((role) => role.id === last.role)?.kind === 'person'
      const answered = cards.map((card) => `"${card.title}" (#${card.id}) answered ${shownOutcome(card, byPerson) ?? 'nothing'}`).join(', ')
      const from = cards.length > 1 ? 'them' : 'it'
      const why = (found.decision.passed ?? []).map((one) => `${one.rule} did not apply: ${one.reason}`).join('; ')
      const rules = policyOf(run).rules.filter((rule) => rule.on === last.role)
      // A card that committed nothing, where a rule takes its answer and was passed over for that.
      const unchanged = cards.find((card) => (found.decision.kind === 'none' ? found.decision.passed ?? [] : []).some((one) => {
        const when = rules.find((rule) => rule.id === one.rule)?.when
        return one.unchanged === card.id && [...(when?.every ?? []), ...(when?.any ?? [])].includes(card.outcome ?? '')
      }))
      const card = cards.find((card) => !rules.some((rule) => guardHolds(rule.when ?? {}, [card.outcome ?? null])))
        ?? unchanged ?? cards[0]!
      const complete = cards.every((card) => card.state === 'done' && card.outcome != null) &&
        (Object.hasOwn(policyOf(run).complete ?? {}, last.role)
          ? completesRound(policyOf(run), last.role, cards.map(card => card.outcome ?? null))
          : rules.length === 0)
      // An answer that merges nothing takes nothing back either.
      const landed = byPerson && !cards.some((card) => card.outcome === 'merged') && policyOf(run).roles.some((role) => role.id === last.role && role.kind === 'person' && role.outcomes.includes('merged'))
        ? await this.#landedBefore(run, last, [...new Set(cards.flatMap((card) => card.dependsOn))]) : null
      const stays = landed ? `; revision ${landed.at.slice(0, 7)} stays on ${landed.branch}` : ''
      await this.#finish(id, 'settled', complete ? `${answered}${stays}; this run is complete.` : `${answered}${stays}; no rule continues from ${from}, ${WAITS_FOR_YOU}${why ? ` — ${why}` : ''}`,
        complete ? { kind: 'complete' } : { kind: 'unrouted', card: card.id, outcome: card.outcome ?? 'nothing', ...(unchanged === card ? { unchanged: true as const } : {}) })
      return
    }
    await this.#open(id, found.decision.rule.then, { key: `after:${last.n}:${found.decision.rule.id}`, evidence: found.decision.evidence }, found.completed)
  }

  /** Waiting is said, never silent: the run's status names what its rule waits for. */
  async #wait(run: StoredFlowExecution, last: FlowRoundState, decision: Extract<RuleDecision, { kind: 'wait' }>): Promise<void> {
    if (decision.reason === AMBIGUOUS_REVIEWS) {
      await this.#stall(run.id, 'The reviews selected different revisions. Review the stopped run to see the attempts and start again with one revision to review.')
      return
    }
    const reason = `Rule ${decision.rule.id}: ${decision.reason ?? 'Waiting for its evidence.'}`
    const { pullRequestWait } = decision
    // A round stopped halfway with cards of its own is still to be opened, and only `opening` says so.
    const state = last.state === 'opening' && last.cards.length > 0 ? 'opening' : 'waiting-evidence'
    if (last.state !== state || run.reason !== reason || last.pullRequestWait !== pullRequestWait) {
      const { pullRequestWait: _prior, ...round } = last
      await this.#put({ ...this.#round(run, { ...round, state,
        ...(pullRequestWait === undefined ? {} : { pullRequestWait }) }), reason })
    } else this.#syncPullRequestPoll(run.id)
  }

  async #finish(id: string, state: 'settled' | 'stopped', reason: string, end: FlowExecutionEnd = { kind: 'stopped', by: 'desk' },
    released?: StoredFlowExecution['intake']): Promise<void> {
    const run = this.#get(id)
    if (run.state === 'settled' || run.state === 'stopped') return
    await this.#put({ ...run, state, reason, end,
      ...(released ? { intake: released } : {}),
      ...(state === 'stopped' ? { rounds: run.rounds.map(round => round.state === 'closed' ? round : { ...round, state: 'closed' as const }) } : {}),
    })
    await this.#finishCleanup(run, state, id)
  }

  /** The ordinary cleanup a person may explicitly request for an already protected run. */
  async #finishCleanup(run: StoredFlowExecution, state: 'settled' | 'stopped', id: string, strict = false): Promise<void> {
    // Ended before its first round: the empty Goal it reserved is empty still, and free for another start.
    if (run.reserving && run.rounds.length === 0) await this.#letGo(id, run.reserving.goal)
    // Finished Seats remain members for follow-ups; the host releases only
    // their quiet live handles. Stopping still releases work as before.
    if (state === 'stopped') {
      const open = [...new Set(run.rounds.flatMap((round) => round.seats))]
        .filter((seat) => { const record = this.#port.seatOf(seat); return record !== null && record.closed === null })
      // Stop is durable before interrupts: even a runtime that cannot interrupt
      // may finish its turn later, but that completion can dispatch no rule.
      await this.#release(run.goal, open, true, id, strict)
    }
    this.#team.nudgeRoom(run.goal)
  }

  /** Best effort, and said when it fails: the reservation stays, visible on the Goal, for a person. */
  async #letGo(id: string, goal: string): Promise<void> {
    try {
      await this.#port.releaseGoal?.({ goal, run: id, operation: 'start' })
    } catch (error) {
      this.#port.log('a flow run could not let go of the Goal it reserved', { run: id, goal, error: error instanceof Error ? error.message : String(error) })
    }
  }

  // ----------------------------------------------------------------- stop

  /** The stopped run and its frozen rounds retain the cleanup owed after a failed board save. */
  async #abandonStoppedPeople(id: string): Promise<void> {
    const run = this.#get(id)
    if (run.state !== 'stopped' || run.goal === '') return
    const people = new Set(policyOf(run).roles.filter(role => role.kind === 'person' || role.kind === 'job' || role.kind === 'consent').map(role => role.id))
    const owned = new Set(run.rounds.filter(round => people.has(round.role)).flatMap(round => round.cards))
    for (const card of this.#team.stateFor(run.goal).intents) {
      if (!owned.has(card.id) || done(card)) continue
      await this.#team.intentAction(run.goal, card.id, 'abandon', run.reason ?? undefined, undefined, undefined, undefined,
        card.hostStep ? { kind: 'flow', name: run.document.flow.name } : undefined)
      // The window's board action rolls back a failed save without throwing.
      // Stop must report that failure so its existing Retry stop stays available.
      const saved = this.#team.stateFor(run.goal).intents.find(one => one.id === card.id)
      if (saved && !done(saved)) throw new Error(`Person card #${card.id} could not be saved as abandoned. Retry stop to finish this run's cleanup.`)
    }
  }

  async stop(id: string, why = 'the person stopped this flow', by: 'person' | 'desk' = 'person', via?: FlowStoppedVia): Promise<FlowExecution> {
    this.#get(id)
    const end: FlowExecutionEnd = { kind: 'stopped', by, ...(via && by === 'person' ? { via } : {}) }
    this.#stopRequests.set(id, (this.#stopRequests.get(id) ?? 0) + 1)
    const withdrawal = this.#hostSteps?.consent?.withdraw?.(id)
    this.#hostJobs.get(id)?.abort()
    let ended = false
    try {
      this.#interruptRunChecks(id)
      // The terminal callback queues its record before this barrier clears.
      // Never wait inside the run queue or for an answer that already won.
      if (withdrawal) await withdrawal
      const tasks = await this.#queue.within(id, async () => {
        // A retry ahead of Stop may only now have created its controller.
        this.#interruptRunChecks(id)
        const tasks = [...this.#checking].filter(([, run]) => run === id).map(([task]) => task)
        const before = this.#get(id)
        await this.#finish(id, 'stopped', why, end)
        if (by === 'person' && before.mentionStopOnce && before.state === 'stopped') await this.#finishCleanup(before, 'stopped', id, true)
        await this.#abandonStoppedPeople(id)
        const current = this.#get(id)
        if (by === 'person' && current.mentionStopOnce) {
          const { mentionStopOnce: _oldStop, ...ordinary } = current
          await this.#put({ ...ordinary, reason: why, end }, undefined, true)
        }
        return tasks
      })
      // Completion uses this same queue: drain outside it, before Stop or wrap returns.
      await Promise.all(tasks)
      const execution = this.#projectExecution(this.#get(id))
      ended = true
      return execution
    } finally {
      const pending = this.#stopRequests.get(id)! - 1
      // A failed provider stop must never give dispatch back to a replacement plugin.
      const fenced = !ended && by === 'desk' && !!this.#get(id).stepProject
      if (fenced) {
        await this.#queue.within(id, () => this.#stall(id, 'The plugin stop could not be saved. Inspect its effects before starting a new run.'))
      }
      if (pending === 0) this.#stopRequests.delete(id)
      else this.#stopRequests.set(id, pending)
      /* A Stop that did not take leaves the run going, and what it held back —
         a completion's rule, a round half opened — was only deferred: it is
         owed its turn, and nothing else will bring it. Harmless when another
         Stop is pending: that one ends the run, or fails and comes here. */
      if (!ended && !fenced) {
        void this.#queue.within(id, async () => {
          const run = this.#get(id)
          const round = run.rounds.at(-1)
          // A committed answer can arrive after this cleanup. Close its
          // aborted round now and let settlement retain the actual answer.
          if (round?.state === 'running' && policyOf(run).roles.some(role => role.id === round.role && role.kind === 'consent')) {
            const terminal = run.steps?.find(step => step.phase === 'terminal' && round.cards.includes(step.card))
            if (terminal?.phase === 'terminal' && terminal.output.outcome !== 'yes') await this.#completeHost(terminal.output)
            else if (this.#hostJobs.get(id)?.signal.aborted) {
              await this.#finish(id, 'stopped', why, end)
              await this.#abandonStoppedPeople(id)
            } else await this.#advance(id)
            return
          }
          await this.#advance(id)
        }).catch((error: unknown) => {
          this.#port.log('a flow could not go on after its stop failed', { run: id, error: error instanceof Error ? error.message : String(error) })
        })
      }
    }
  }

  /**
   * A person stops one Seat: what it asked is withdrawn, its turn is ended
   * and it leaves by the release every Seat leaves by — a turn that cannot be
   * interrupted finishes first, and its conversation is kept.
   *
   * A Seat that still holds a card of a running run cannot be let go quietly:
   * that card is that Seat's alone (`#reArm`), so the run is stalled for the
   * person first, durably. Recorded before the interrupt, it also means the
   * turn this ends finds a run that hands its card back to nobody. Only that
   * case waits for the run's own queue; a Seat whose round is over has nothing
   * of the run's to settle, so it never waits behind a check the run is on.
   */
  async stopSeat(goal: string, id: string): Promise<void> {
    const seat = this.#port.seatOf(id)
    if (!seat || seat.board !== goal || seat.restored) throw new Error('That Seat is not kept on this Team.')
    // Already closed: the release itself finishes whatever an earlier one left undone.
    if (seat.closed) { await this.#port.release(goal, id); return }
    const runs = [...this.#runs.values()].filter((run) => run.goal === goal && run.rounds.some((round) => round.seats.includes(id)))
    const live = runs.find((run) => (run.state === 'running' || run.state === 'stalled') &&
      run.rounds.some((round) => round.state !== 'closed' && round.seats.includes(id)))
    // A Seat no run opened has no run to wait on, so its Team stands in for one: it owns no card of any round.
    if (!live) { await this.#release(goal, [id], true, runs.at(-1)?.id ?? goal, true); return }
    await this.#queue.within(live.id, async () => {
      // The card it was handed, too: one it blocked itself carries no claim, and is still this Seat's alone.
      const now = this.#get(live.id)
      const past = new Set(now.rounds.filter((round) => round.n <= (now.intake?.supersededThrough ?? 0)).flatMap((round) => round.cards))
      const handed = now.operations.flatMap((one) => one.kind === 'seat' && one.seat === id && one.card !== null ? [one.card] : [])
      const held = new Set([...handed, this.#claimOf(goal, seat, this.#cardsOf(live.id))?.card])
      const card = this.#team.stateFor(goal).intents.find((one) => held.has(one.id) && !past.has(one.id) && !done(one))
      if (card) {
        const reason = `You stopped ${seat.agent?.name ?? seat.seatLabel} while it held card #${card.id}, so this run waits for you. Stop the run, or run it again.`
        const run = this.#get(live.id)
        // A run already waiting for something else could go on once that is answered, with nobody left on this card.
        if (run.state === 'stalled') await this.#put({ ...run, reason, end: { kind: 'stalled' } })
        else await this.#stall(live.id, reason)
      }
      await this.#release(goal, [id], true, live.id, true)
    })
  }

  /** Capture an exact trigger-owned run generation without changing it. */
  freezeMentionRun(id: string): string | null {
    const run = this.#runs.get(id)
    if (!run?.intake || (run.state !== 'running' && run.state !== 'stalled') ||
      run.operations.some(one => one.key === 'drop-base' && one.state === 'started')) return null
    return JSON.stringify({ epoch: this.#mentionStopEpoch, version: this.#mentionRunVersions.get(id) ?? 0,
      id: run.id, goal: run.goal, intake: run.intake.key })
  }

  /**
   * One-shot mention boundary: mark only the captured run, then await its durable
   * receipt before any later operation. It does not enter the normal release or
   * busy-retry path; those require separately frozen targets and receipts.
   */
  async markMentionRun(target: string, why: string, stop: string, afterMark: () => Promise<void>): Promise<void> {
    if (!/^u-[0-9a-f]{64}$/.test(stop)) throw new Error('Invalid one-shot stop identity.')
    let frozen: { epoch?: unknown; version?: unknown; id?: unknown; goal?: unknown; intake?: unknown }
    try { frozen = JSON.parse(target) } catch { throw new Error('Invalid frozen mention run.') }
    if (!frozen || typeof frozen.id !== 'string' || frozen.epoch !== this.#mentionStopEpoch || !Number.isSafeInteger(frozen.version)) {
      throw new Error('Invalid frozen mention run.')
    }
    const id = frozen.id
    if ((this.#checks.get(id)?.size ?? 0) > 0) throw new Error('The run has checks whose stop cannot yet be confirmed.')
    await this.#queue.within(id, async () => {
      const run = this.#get(id)
      if (this.#disposed || frozen.version !== (this.#mentionRunVersions.get(id) ?? 0) || run.goal !== frozen.goal ||
        run.intake?.key !== frozen.intake || (run.state !== 'running' && run.state !== 'stalled') || (this.#checks.get(id)?.size ?? 0) > 0) {
        throw new Error('The frozen mention run changed.')
      }
      await this.#put({ ...run, state: 'stopped', mentionStopOnce: stop, reason: why, end: { kind: 'stopped', by: 'desk' },
        rounds: run.rounds.map(round => round.state === 'closed' ? round : { ...round, state: 'closed' as const }) }, afterMark)
    })
  }

  protectedMentionStop(id: string): boolean { return this.#runs.get(id)?.mentionStopOnce !== undefined }

  /** Capture only a run whose stored Lead identity matches the journal's exact ownership. */
  freezeLeadRun(id: string, logicalGoalId: string, team: string, correlation: string): string | null {
    const run = this.#runs.get(id), lead = run?.lead
    if (!run || !lead || run.goal !== team || lead.logicalGoalId !== logicalGoalId || lead.startId !== correlation ||
      (run.state !== 'running' && run.state !== 'stalled') || run.operations.some(one => one.key === 'drop-base' && one.state === 'started')) return null
    return JSON.stringify({ epoch: this.#mentionStopEpoch, version: this.#mentionRunVersions.get(id) ?? 0, id: run.id, goal: run.goal,
      logicalGoalId: lead.logicalGoalId, contractDigest: lead.contractDigest, startId: lead.startId, stepId: lead.stepId })
  }

  async markLeadRun(target: string, why: string, stop: string, guard: () => boolean, afterMark: () => Promise<void>): Promise<void> {
    if (!/^u-[0-9a-f]{64}$/.test(stop)) throw new Error('Invalid one-shot stop identity.')
    let frozen: Record<string, unknown>
    try { frozen = JSON.parse(target) } catch { throw new Error('Invalid frozen Lead run.') }
    if (!frozen || typeof frozen.id !== 'string' || frozen.epoch !== this.#mentionStopEpoch || !Number.isSafeInteger(frozen.version)) throw new Error('Invalid frozen Lead run.')
    const id = frozen.id
    if ((this.#checks.get(id)?.size ?? 0) > 0) throw new Error('The run has checks whose stop cannot yet be confirmed.')
    await this.#queue.within(id, async () => {
      const run = this.#get(id), lead = run.lead
      if (this.#disposed || !guard() || frozen.version !== (this.#mentionRunVersions.get(id) ?? 0) || run.goal !== frozen.goal ||
        !lead || lead.logicalGoalId !== frozen.logicalGoalId || lead.contractDigest !== frozen.contractDigest ||
        lead.startId !== frozen.startId || lead.stepId !== frozen.stepId || (run.state !== 'running' && run.state !== 'stalled') ||
        (this.#checks.get(id)?.size ?? 0) > 0) throw new Error('The frozen Lead run changed.')
      await this.#put({ ...run, state: 'stopped', mentionStopOnce: stop, reason: why, end: { kind: 'stopped', by: 'desk' },
        rounds: run.rounds.map(round => round.state === 'closed' ? round : { ...round, state: 'closed' as const }) }, afterMark)
    })
  }

  /** Stops every live run on a Goal, inside each run's own queue: the wrap barrier. */
  async stopGoal(goal: string, why: string): Promise<void> {
    const continued = new Set([...this.#runs.values()].filter(one => one.goal === goal).map(one => one.continues).filter(Boolean))
    for (const run of [...this.#runs.values()]) {
      if (run.goal === goal && !continued.has(run.id) && (run.state === 'running' || run.state === 'stalled' || [...this.#checking.values()].includes(run.id))) await this.stop(run.id, why, 'desk')
    }
  }

  // ---------------------------------------------------------------- re-arm

  /** A v2 Seat whose turn ended with its card still open is handed the card again, within the run's budget. */
  async reArm(runtime: string, sessionId: string): Promise<boolean> {
    const found = this.#seated(runtime, sessionId, true)
    if (!found) return false
    const order = this.#orders.get(String(found.seat.id))
    // The conversation's history can leave memory before this work reaches the Run's queue.
    this.#orderOut(found.seat)
    const cutOff = this.#port.turnCutOff?.(found.seat) ? this.#port.lastTurn?.(found.seat) : null
    await this.#queue.within(found.run, async () => {
      await this.#lookAtStrayedStop(found.run, found.operation.card, found.seat)
      await this.#reArm(found.run, found.operation, 'turn-ended', cutOff && cutOff !== order?.turn ? { at: 'other' } : {})
    })
    return true
  }

  /** Find the Run whose Seat this is. Order observations can outlive a question's stall, and a stop for a card's branch is looked at again. */
  #seated(runtime: string, sessionId: string, observeStall = false): { readonly run: string; readonly operation: FlowOperation; readonly seat: SeatRecord } | null {
    for (const run of this.#runs.values()) {
      if (run.state !== 'running') {
        if (!observeStall || run.state !== 'stalled' || this.#continued(run)) continue
        if (!run.keptAnswer && !run.rounds.some(round => round.cards.some(card => run.reason === questionStall(card, QUESTION_STOP) || stoppedStrayed(run, card)))) continue
      }
      for (const operation of run.operations) {
        const seat = operation.kind === 'seat' && operation.seat ? this.#port.seatOf(operation.seat) : null
        if (seat?.session.runtime === runtime && seat.session.sessionId === sessionId) return { run: run.id, operation, seat }
      }
    }
    return null
  }

  /** A pane may close before the host hears the start of the turn the agent accepted. */
  orderPending(runtime: string, sessionId: string): boolean {
    const found = this.#seated(runtime, sessionId, true)
    return !!found && !found.seat.closed && this.#orders.get(String(found.seat.id))?.turn !== undefined && this.#orderOut(found.seat)
  }

  /**
   * The agent's program went away with this conversation in it (#2935): no
   * turn end is reported, so nothing else would hand its card back or stop the
   * Run. The running IDs are read before the registry detaches the agent.
   */
  async agentStopped(runtime: string, sessionId: string, cutOff: boolean, runningTurns?: readonly string[]): Promise<void> {
    const found = this.#seated(runtime, sessionId, true)
    if (!found) return
    const key = String(found.seat.id)
    // Read now, before the program is back and something newer is sent.
    const lost = this.#orders.get(key)
    const outstanding = this.#orderOut(found.seat)
    await this.#queue.within(found.run, async () => {
      if (cutOff) await this.#lookAtStrayedStop(found.run, found.operation.card, found.seat)
      const turn = lost?.turn
      // The order that went with the program answers for nothing any more, unless a newer one was sent meanwhile.
      if (outstanding && this.#orders.get(key) === lost && (turn !== undefined || !this.#port.busy?.(found.seat))) {
        this.#orders.delete(key)
        this.#starting.delete(key)
      }
      if (cutOff || outstanding) {
        const otherTurn = cutOff && runningTurns !== undefined &&
          (turn === undefined || (!runningTurns.includes(turn) && (runningTurns.length > 0 || !outstanding)))
        const again: HandBackAgain = otherTurn ? { at: 'other' } : cutOff || turn !== undefined ? {} : { at: 'before' }
        await this.#reArm(found.run, found.operation, 'agent-stopped', again)
      } else await this.#keepMoving(found.run, found.operation, 'agent-stopped', { at: 'between' })
    })
  }

  // ---------------------------------------------------------------- carry-on

  /**
   * The running v2 run whose open Seat holds this conversation, with the
   * operation that seated it, its round and role. Null for a legacy Seat, a
   * Seat already let go, or a run that is not running.
   */
  #carried(runtime: string, sessionId: string): {
    readonly run: StoredFlowExecution; readonly operation: FlowOperation; readonly seat: SeatRecord
    readonly round: FlowRoundState; readonly role: Extract<FlowPolicy['roles'][number], { readonly kind: 'agent' }>
  } | null {
    for (const run of this.#runs.values()) {
      if (run.state !== 'running' || run.document.format !== 'agents') continue
      for (const operation of run.operations) {
        if (operation.kind !== 'seat' || !operation.seat) continue
        const seat = this.#port.seatOf(operation.seat)
        if (!seat || seat.closed || seat.session.runtime !== runtime || seat.session.sessionId !== sessionId) continue
        const round = [...run.rounds].reverse().find((one) => one.seats.includes(operation.seat!))
        const role = round && policyOf(run).roles.find((one) => one.id === round.role)
        if (!round || role?.kind !== 'agent') return null
        return { run, operation, seat, round, role }
      }
    }
    return null
  }

  /** What carry-on reads of a Seat before deciding; null when no running v2 run holds it, so it is not carried on. */
  async seatCarry(runtime: string, sessionId: string): Promise<SeatCarry | null> {
    const found = this.#carried(runtime, sessionId)
    if (!found) return null
    const { run, round, role } = found
    return { blind: role.blind === true || blindRound(run, round), overBudget: await this.#overBudget(run.id) }
  }

  /**
   * A run at or over its budget gets no switch (§9.4): read from the same
   * gates a dispatch passes, without holding or stalling the run — the
   * stopped Seat's own path does that once carry-on lets it go.
   */
  async #overBudget(id: string): Promise<boolean> {
    const run = this.#get(id)
    if (run.lead && !(await this.#leadGate(id)).ok) return true
    if (!run.intake) return false
    const verdict = await this.#gateOf(id)
    return !verdict.ok && verdict.pending !== true
  }

  /**
   * Why `target` may not take this Seat, in both directions of
   * `independentOf` (§9.2), or null when it may. Upstream: a Seat whose role
   * must be independent of others cannot move onto a provider they used.
   * Downstream: a Seat others must be independent of cannot move onto a
   * provider one of them reads as, or leave a role not yet seated with no
   * independent candidate at all.
   */
  async refuseSeatTarget(runtime: string, sessionId: string, target: string): Promise<string | null> {
    const found = this.#carried(runtime, sessionId)
    if (!found) return 'This seat no longer belongs to a running run.'
    return this.#refuseTarget(found.run, found.seat, found.role, target)
  }

  async #refuseTarget(run: StoredFlowExecution, seat: SeatRecord, role: { readonly id: string; readonly independentOf: readonly string[] }, target: string): Promise<string | null> {
    const provider = await this.#port.providerOf(target, seat.checkout.cwd)
    const unknown = 'its provider cannot be read, so its independence cannot be shown'
    if (role.independentOf.length > 0) {
      const writers = await this.#writerSeats(run, role.independentOf)
      const confirmed = this.#confirmedReviewers(run, role.id, role.independentOf, writers.map(one => one.runtime))
      const reason = independentProviderReason(provider, new Set(writers.map(one => one.provider)), this.#saidOf(run, role.id, String(seat.id), confirmed, target))
      if (reason) return reason.kind === 'sameProvider' ? 'it shares a provider with the work this seat must be independent of' : unknown
    }
    const policy = policyOf(run)
    const board = this.#team.stateFor(run.goal)
    const agents = policy.roles.filter((one): one is Extract<FlowPolicy['roles'][number], { readonly kind: 'agent' }> => one.kind === 'agent')
    const seated = (id: string): boolean => run.rounds.some((one) => one.role === id)
    for (const other of agents) {
      if (other.id === role.id || !other.independentOf.includes(role.id) || !seated(other.id)) continue
      const actual = target === seat.session.runtime ? await this.#writerSeats(run, other.independentOf) : []
      const confirmed = this.#confirmedReviewers(run, other.id, other.independentOf, actual.map(one => one.runtime))
      for (const id of new Set(run.rounds.filter((one) => one.role === other.id).flatMap((one) => one.seats))) {
        const reviewer = this.#port.seatOf(id)
        if (!reviewer) continue
        const reason = independentProviderReason(await this.#port.providerOf(reviewer.session.runtime, reviewer.checkout.cwd), new Set([provider]), this.#saidOf(run, other.id, id, confirmed, reviewer.session.runtime))
        if (reason) return reason.kind === 'sameProvider' ? 'it shares a provider with a seat that must be independent of this one' : unknown
      }
    }
    /* Roles not seated yet that must be independent of this one, directly or
       through another such role: every binding of each must still find a
       candidate once this move, and each choice made before it in that
       chain, is counted. Never "one binding somewhere can": a role seats all
       of its bindings, and a later role reads the providers an earlier one
       ends up on. */
    const affected: typeof agents = []
    for (let grew = true; grew;) {
      grew = false
      for (const other of agents) {
        if (other.id === role.id || seated(other.id) || affected.includes(other)) continue
        if (other.independentOf.some((dependency) => dependency === role.id || affected.some((one) => one.id === dependency))) { affected.push(other); grew = true }
      }
    }
    const ordered: typeof agents = []
    while (ordered.length < affected.length) {
      const next = affected.find((one) => !ordered.includes(one) &&
        one.independentOf.every((dependency) => !affected.some((other) => other.id === dependency) || ordered.some((other) => other.id === dependency)))
      if (!next) return 'it would leave a later step with no independent provider'
      ordered.push(next)
    }
    // Per role: its own writers, and each binding's distinct candidate providers, the same set kept once.
    const slots: { readonly role: (typeof agents)[number]; readonly writers: ReadonlySet<string | null>; readonly bindings: readonly (readonly (string | null)[])[] }[] = []
    for (const other of ordered) {
      const actual = await this.#writerSeats(run, other.independentOf)
      const writers = new Set(actual.map(one => one.provider))
      const confirmed = target === seat.session.runtime && other.independentOf.every(seated)
        ? this.#confirmedReviewers(run, other.id, other.independentOf, actual.map(one => one.runtime)) : []
      if (other.independentOf.includes(role.id)) writers.add(provider)
      const bindings = new Map<string, (string | null)[]>()
      for (const binding of bindingsFor(run, other.id)) {
        const offered = binding.seats.length > 0 ? binding.seats : binding.agent.prefer
        const providers = new Set<string | null>()
        for (const candidate of offered) {
          const provider = await this.#port.providerOf(candidate.runtime, board.cwd ?? board.root)
          if (!independentProviderReason(provider, writers, candidate.runtime === confirmed[binding.index])) providers.add(provider)
        }
        bindings.set(JSON.stringify([...providers].sort()), [...providers])
      }
      slots.push({ role: other, writers, bindings: [...bindings.values()] })
    }
    // What a role passes on is only the set of providers its bindings took, and a smaller set never refuses more
    // downstream: so each role tries the smallest sets that give every binding a provider, not every way of
    // choosing one per binding. That is bounded by the providers on offer, never by how many bindings there are;
    // and the whole search has a ceiling, past which the move is refused rather than the host kept waiting.
    let budget = 20_000
    const chosen = new Map<string, ReadonlySet<string | null>>()
    const fits = (index: number): boolean | 'exhausted' => {
      const slot = slots[index]
      if (!slot) return true
      const writers = new Set(slot.writers)
      for (const dependency of slot.role.independentOf) for (const one of chosen.get(dependency) ?? []) writers.add(one)
      const allowed = slot.role.independentOf.some(id => chosen.has(id))
        ? slot.bindings.map((providers) => providers.filter((candidate) => !independentProviderReason(candidate, writers)))
        : slot.bindings
      if (allowed.some((providers) => providers.length === 0)) return false
      const universe = [...new Set(allowed.flat())]
      if (universe.length > 16) return 'exhausted'
      const masks = allowed.map((providers) => providers.reduce((mask, one) => mask | (1 << universe.indexOf(one)), 0))
      const subsets = Array.from({ length: (1 << universe.length) - 1 }, (_, at) => at + 1)
        .sort((x, y) => bits(x) - bits(y) || x - y)
      const taken: number[] = []
      for (const subset of subsets) {
        if ((budget -= 1) < 0) return 'exhausted'
        if (taken.some((smaller) => (smaller & subset) === smaller)) continue
        if (!masks.every((mask) => (mask & subset) !== 0)) continue
        taken.push(subset)
        chosen.set(slot.role.id, new Set(universe.filter((_, at) => (subset & (1 << at)) !== 0)))
        const rest = fits(index + 1)
        if (rest !== false) return rest
      }
      chosen.delete(slot.role.id)
      return false
    }
    const verdict = fits(0)
    if (verdict === 'exhausted') return 'its later steps’ independence could not be worked out in time'
    if (!verdict) return 'it would leave a later step with no independent provider'
    return null
  }

  /**
   * A replacement Seat for the card this conversation holds (§9.2): the
   * independence check again, inside the run's queue, then the port opens it
   * and the run's journal moves the card to it. The round keeps both Seats, in
   * order; the old one is closed with `limit`, so a review guard asks only the
   * Seat that is working now.
   */
  async replaceSeat(runtime: string, sessionId: string, target: { readonly runtime: string; readonly mode: 'sameThread' | 'handoff'; readonly model?: string }): Promise<SeatRecord | { readonly refused: string; readonly beforeEffect?: true }> {
    const found = this.#carried(runtime, sessionId)
    if (!found) return { refused: 'This seat no longer belongs to a running run.', beforeEffect: true }
    if (!this.#port.replaceSeat) return { refused: 'This desk cannot replace a seat.', beforeEffect: true }
    return this.#queue.within(found.run.id, async () => {
      const current = this.#carried(runtime, sessionId)
      if (!current || current.run.id !== found.run.id) return { refused: 'This seat no longer belongs to a running run.', beforeEffect: true }
      const { operation, seat, round, role } = current
      const id = current.run.id
      if (await this.#overBudget(id)) return { refused: 'Run budget reached', beforeEffect: true }
      const refused = await this.#refuseTarget(current.run, seat, role, target.runtime)
      if (refused) return { refused, beforeEffect: true }
      // The independence reads awaited: spend that landed meanwhile still refuses, right before anything moves.
      if (this.#stopRequests.has(id) || this.#get(id).state !== 'running') return { refused: 'This seat no longer belongs to a running run.', beforeEffect: true }
      if (await this.#overBudget(id)) return { refused: 'Run budget reached', beforeEffect: true }
      const from = String(seat.id)
      // Journaled before the port moves the claim: a restart in between finishes it from the claim (`resume`).
      const journaled = this.#get(id)
      await this.#put({ ...journaled, replacing: { ...journaled.replacing, [operation.key]: { from, card: operation.card, lane: this.#port.laneOf(seat)?.id ?? null } } })
      const opened = await this.#port.replaceSeat!(seat, { ...target, role: round.role, card: operation.card })
        .catch((error: unknown) => ({ refused: error instanceof Error ? error.message : String(error) }))
      if ('refused' in opened) {
        // A failure after the lane or the card already passed to the new Seat is not a refusal the run can walk away
        // from: the journal stays, and the move is finished from the claim now, or by a restart.
        if (!this.#ownershipMoved(this.#get(id), seat, this.#get(id).replacing?.[operation.key])) {
          await this.#put(this.#unjournal(this.#get(id), operation.key))
          return opened
        }
        this.#port.log('a Seat replacement failed after its card or lane moved; finishing it from where they went', { run: id, from, reason: opened.refused })
        const finished = await this.#reconcileReplacements(id, operation.key)
        if (!finished) return opened
        try { this.#team.setRole(this.#get(id).goal, finished.session.runtime, finished.session.sessionId, round.role) } catch { /* logged on the main path */ }
        return finished
      }
      const to = String(opened.id)
      const run = await this.#put(this.#replaced(this.#get(id), operation.key, from, to))
      try {
        this.#team.setRole(run.goal, opened.session.runtime, opened.session.sessionId, round.role)
      } catch (error) {
        this.#port.log('a replacement Seat’s role could not be set', { run: run.id, seat: to, error: error instanceof Error ? error.message : String(error) })
      }
      return opened
    })
  }

  /** The run with this seating operation's Seat moved to its replacement: the round keeps both, the lineage records it. */
  #replaced(run: StoredFlowExecution, key: string, from: string, to: string): StoredFlowExecution {
    return {
      ...this.#unjournal(run, key),
      operations: run.operations.map((one) => one.key === key ? { ...one, seat: to } : one),
      rounds: run.rounds.map((one) => one.seats.includes(from) && !one.seats.includes(to) ? { ...one, seats: [...one.seats, to] } : one),
      replaced: { ...run.replaced, [to]: from },
    }
  }

  #unjournal(run: StoredFlowExecution, key: string): StoredFlowExecution {
    const { [key]: _done, ...rest } = run.replacing ?? {}
    const { replacing: _all, ...kept } = run
    return Object.keys(rest).length > 0 ? { ...kept, replacing: rest } : kept
  }

  /** A Seat and every Seat it replaced, newest first. */
  #lineage(run: StoredFlowExecution, seat: string): ReadonlySet<string> {
    const out = new Set<string>()
    for (let at: string | undefined = seat; at !== undefined && !out.has(at); at = run.replaced?.[at]) out.add(at)
    return out
  }

  /**
   * A replacement cut short (`replacing`) — by a restart, or by a failure
   * after the port had already moved something: finished when an open Seat
   * other than the replaced one now holds the card's claim or the lane, let go
   * when nothing left the replaced Seat, and otherwise the run is stalled,
   * saying so, rather than left on a Seat that no longer has its work.
   */
  async #reconcileReplacements(id: string, only?: string): Promise<SeatRecord | null> {
    let finished: SeatRecord | null = null
    for (const [key, entry] of Object.entries(this.#get(id).replacing ?? {})) {
      if (only !== undefined && key !== only) continue
      const run = this.#get(id)
      const claim = entry.card === null ? null : this.#team.stateFor(run.goal).intents.find((one) => one.id === entry.card)?.claim ?? null
      const to = this.#port.seatsOn(run.goal).find((seat) => !seat.closed && String(seat.id) !== entry.from && (claim
        ? seat.session.runtime === claim.runtime && seat.session.sessionId === claim.sessionId
        : typeof entry.lane === 'string' && this.#port.laneOf(seat)?.id === entry.lane))
      if (to) {
        await this.#put(this.#replaced(run, key, entry.from, String(to.id)))
        this.#port.log('a Seat replacement cut short was finished from where its card or lane went', { run: id, from: entry.from, to: String(to.id) })
        finished = to
        continue
      }
      const old = this.#port.seatOf(entry.from)
      if (old && !this.#ownershipMoved(run, old, entry)) {
        // Nothing passed: the run stays on the Seat it had.
        await this.#put(this.#unjournal(run, key))
        continue
      }
      // The card or lane passed to a Seat that is gone: neither finished nor rolled back, said as such.
      await this.#put(this.#unjournal(run, key))
      if (this.#get(id).state === 'running') {
        await this.#stall(id, `A Seat replacement for ${entry.card === null ? 'its step' : `card #${entry.card}`} was cut short after its work moved to a Seat that is gone. This run cannot continue; start a new one to pick up the work.`)
      }
    }
    return finished
  }

  /** Whether the card's claim or the Seat's lane has already left `seat`: a replacement past the point of rolling back by itself. */
  #ownershipMoved(run: StoredFlowExecution, seat: SeatRecord, entry: { readonly card: number | null; readonly lane?: string | null } | undefined): boolean {
    if (!entry) return false
    const claim = entry.card === null ? null : this.#team.stateFor(run.goal).intents.find((one) => one.id === entry.card)?.claim ?? null
    if (claim && (claim.runtime !== seat.session.runtime || claim.sessionId !== seat.session.sessionId)) return true
    return typeof entry.lane === 'string' && this.#port.laneOf(seat)?.id !== entry.lane
  }

  /**
   * What a carry-on send into this Seat passes at its effect boundary (§9.4):
   * the run's own dispatch gate, read when the send actually goes — a packet
   * queued behind a brief reads it when it drains — and the run's stop, read
   * synchronously at the boundary itself. Null when no running v2 run holds
   * the conversation — unless the send is still a Seat's (`seat`): then a run
   * that once seated it and has stopped handing out work gives a closed gate.
   * A conversation a person took back as a chat is never held to a run it left.
   */
  carriedAdmission(runtime: string, sessionId: string, seat = false): { readonly admit: () => Promise<void>; readonly assert: () => void } | null {
    const found = this.#carried(runtime, sessionId)
    if (!found) {
      // A Seat of a run that has stalled, stopped or finished still has a gate: a closed one.
      if (!seat || !this.#seatOfAnyRun(runtime, sessionId)) return null
      const refuse = (): never => { throw new Error('This run is no longer handing out work.') }
      return { admit: async () => refuse(), assert: refuse }
    }
    const id = found.run.id
    const stopped = (): boolean => this.#stopRequests.has(id) || this.#runs.get(id)?.state !== 'running' || this.#runs.get(id)?.intake?.dispatchHeld === true
    return {
      admit: async () => {
        if (stopped()) throw new Error('This run is no longer handing out work.')
        // The run's own gate, read without its queue: a send drains inside the host's dispatch, which a run turn may be
        // waiting on. Refused, the run is then held or stalled in its own queue, as any dispatch it refused would.
        if (!await this.#overBudget(id)) return
        void this.#queue.within(id, async () => { if (this.#get(id).state === 'running') await this.#mayDispatch(id) })
          .catch((error: unknown) => this.#port.log('a carried send was refused, and its run could not be held', { run: id, error: error instanceof Error ? error.message : String(error) }))
        throw new Error('Run budget reached')
      },
      assert: () => { if (stopped()) throw new Error('This run is no longer handing out work.') },
    }
  }

  /** Whether any v2 run, in any state, ever seated this conversation. */
  #seatOfAnyRun(runtime: string, sessionId: string): boolean {
    for (const run of this.#runs.values()) {
      if (run.document.format !== 'agents') continue
      for (const operation of run.operations) {
        if (operation.kind !== 'seat' || !operation.seat) continue
        for (const id of this.#lineage(run, operation.seat)) {
          const seat = this.#port.seatOf(id)
          if (seat && seat.session.runtime === runtime && seat.session.sessionId === sessionId) return true
        }
      }
    }
    return false
  }

  /**
   * The Seats of a round still answerable for it: one replaced at a usage limit hands that duty to its replacement —
   * by the run's own lineage, so a restart that finished the move before the old Seat was closed counts it the same.
   */
  #answerable(run: StoredFlowExecution, round: FlowRoundState): readonly string[] {
    const predecessors = new Set(Object.values(run.replaced ?? {}))
    return round.seats.filter((id) => !predecessors.has(id) && this.#port.seatOf(id)?.closed?.why !== 'limit')
  }

  /**
   * `why` is what ended the Seat's last turn: the Seat itself (`turn-ended`,
   * budgeted), its agent's program going away (`agent-stopped`, budgeted the
   * same), a pause or the cap a trigger's release lifted (`released`), or the
   * desk quitting under it (`relaunched`). The last two do not spend
   * the unfinished-turn budget; a self-block still spends its own allowance.
   *
   * `again` is this method's own later look at the same end: `reopened` counts
   * the tries at a conversation that would not open.
   */
  async #reArm(id: string, operation: FlowOperation, why: HandBack = 'turn-ended', again: HandBackAgain = {}): Promise<void> {
    try {
      await this.#handBack(id, operation, why, again)
    } finally {
      await this.#keepMoving(id, operation, why, again)
    }
  }

  /**
   * The one thing every hand-back ends on, sent or not (#2935): a running Run
   * whose Seat holds an open card has a turn, an order still to begin, a later
   * look, or a hold somebody lifts. With none of them nothing would ever move
   * it, and it would read as running over nobody: the card is looked at again,
   * a few times, or the Run stops and says why.
   */
  async #keepMoving(id: string, operation: FlowOperation, why: HandBack, again: HandBackAgain = {}): Promise<void> {
    const run = this.#get(id)
    if (this.#disposed || run.state !== 'running' || this.#continued(run) || this.#superseded(run, operation.card)) return
    const card = this.#team.stateFor(run.goal).intents.find((one) => one.id === operation.card)
    const found = card && !done(card) ? this.#cardOf(run.goal, card.id) : null
    if (!card || !found || found.run.id !== id || found.round.state !== 'running') return
    // A Seat replaced at its usage limit left the card to its replacement, or to carry-on.
    if (!this.#answerable(run, found.round).includes(operation.seat!)) return
    const seat = this.#port.seatOf(operation.seat!)
    if (!seat || seat.closed) {
      await this.#stall(id, NOBODY_LEFT(card.id, seat !== null))
      return
    }
    const key = String(seat.id)
    if (this.#port.busy?.(seat) || this.#reopening.has(key)) return
    if (this.#orderOut(seat)) {
      if (!this.#beginning.has(key)) this.#watchBegin(id, operation)
      return
    }
    if (await this.#port.carryOnHolds?.(seat.session.runtime, seat.session.sessionId)) return
    const held = { pending: false }
    if ((run.intake || run.lead) && !await this.#mayDispatch(id, held)) {
      await this.#noteHeld(id, operation, held.pending)
      return
    }
    if (!this.#lookAgain(id, operation, why, again))
      await this.#stall(id, `Card #${card.id} is still open and nobody is working on it: its Seat could not be handed it again. Open its conversation to see why, then choose Run again.`)
  }

  /** Hands this card back once more after the next wait; false when every wait has been used. */
  #lookAgain(id: string, operation: FlowOperation, why: HandBack, again: HandBackAgain): boolean {
    const tries = again.reopened ?? 0
    const wait = this.#reopenWaitsMs[tries]
    if (wait === undefined) return false
    this.#later(this.#reopening, id, String(operation.seat), wait, () => this.#reArm(id, operation, why, { ...again, reopened: tries + 1 }))
    return true
  }

  async #handBack(id: string, operation: FlowOperation, why: HandBack, again: HandBackAgain): Promise<void> {
    const run = this.#get(id)
    if (run.state !== 'running' || this.#continued(run)) return
    if (this.#superseded(run, operation.card)) return
    // The turn is over either way: a program that went away with it is tried again as one that ended is.
    const ended = why === 'turn-ended' || why === 'agent-stopped'
    // A Seat whose usage limit carry-on is still answering is carry-on's: its card waits for that answer (§9.3).
    const holder = operation.seat ? this.#port.seatOf(operation.seat) : null
    if (holder && !holder.closed && await this.#port.carryOnHolds?.(holder.session.runtime, holder.session.sessionId)) return
    const held = { pending: false }
    if ((run.intake || run.lead) && !await this.#mayDispatch(id, held)) {
      // A card that already went out for this turn is not owed again when the hold is released.
      if (holder && this.#unbegun(holder)) { if (!ended) this.#watchBegin(id, operation) }
      else await this.#noteHeld(id, operation, held.pending)
      return
    }
    const seat = this.#port.seatOf(operation.seat!)
    const card = this.#team.stateFor(run.goal).intents.find((one) => one.id === operation.card)
    if (!card || done(card)) return
    if (blockedOutside(card, seat)) {
      await this.#stall(id, BLOCKED_OUTSIDE(card))
      return
    }
    const restarted = why === 'relaunched' ? ' after the desk restarted' : ''
    /* Nothing but a relaunch's own resume will ever hand this card out again
       on its own, and a release after a hold hands it out exactly once
       (below): a Seat that is gone is a run that has stopped, said as such —
       never a run left reading as running over nobody (#939, generalizing
       #915's relaunch-only check to a hold's release too). A Seat still
       inside its one turn (`why === 'turn-ended'`) is not this case: there is
       simply nothing to hand it yet, until that turn ends. */
    if (!seat || seat.closed) {
      // A card a flow bound to one Seat is that Seat's alone (`#goalClaimable`,
      // host.ts): once its Seat is gone, nothing — not seating the Agent
      // again under a new Seat, not `goal/assign` reassigning the card to a
      // different session — can hand this run's own card back to it, and
      // `reArm` itself never looks at a run again once it has stalled. A new
      // run is the only way forward, not a resume this run has no path for.
      // After a turn that ended it is `#keepMoving` that says so.
      if (!ended) await this.#stall(id, SEAT_GONE(card.id, seat !== null, restarted))
      return
    }
    // The card already went out for the turn this Seat ended last: that order is the one, and a start looks whether it begins.
    if (this.#unbegun(seat, why === 'released')) {
      if (!ended) this.#watchBegin(id, operation)
      return
    }
    // Inside a turn is where a working Seat lives: there is nothing to hand it until that turn ends.
    if (this.#port.busy?.(seat)) return
    // Its conversation is being tried again already, and the card goes out once that opens: asking now would spend that wait.
    if (!again.reopened && this.#reopening.has(String(seat.id))) return
    // The order this turn answered is over with it, and so is the look at whether it began: the Seat is like any other again.
    if (ended && !again.reopened && this.#orders.delete(String(seat.id))) {
      this.#starting.delete(String(seat.id))
      clearTimeout(this.#beginning.get(String(seat.id))?.timer)
      this.#beginning.delete(String(seat.id))
    }
    const found = this.#cardOf(run.goal, card.id)
    if (!found || found.run.id !== run.id) {
      if (why === 'relaunched') await this.#stall(id, `Card #${card.id} no longer matches a Seat of its round, so it was not handed back after the desk restarted.`)
      return
    }
    const { round } = found
    const index = found.slot
    const binding = bindingsFor(run, round.role)[found.slot]
    if (!binding) {
      if (why === 'relaunched') await this.#stall(id, `Card #${card.id} no longer matches a Seat of its round, so it was not handed back after the desk restarted.`)
      return
    }
    /* A card going back after a quit or a hold reopens the conversation
       first, in `reseat`: the agent that held it may have gone with the desk
       (a hold can outlast a relaunch), and it comes back on its own default
       model unless it is put back — and in its own lane, or not at all. One
       that cannot be reopened is a run that has stopped, and it says so
       rather than reading as running. */
    const first = run.operations.find((one) => one.key === `turn:${round.n}:${index}`)
    const left: AgentLeft = {
      at: first?.state === 'prepared' && again.at !== 'other' ? 'before' : again.at ?? 'work',
      again: run.operations.filter((one) => one.kind === 'turn' && one.card === card.id && one.state === 'finished').length > 1,
    }
    /* Reopening the conversation can take a while — spinning up a runtime that
       was not already up — and the gate at the top of this method was read
       before that started. A pause, or a limit reached while it was reopening,
       must still hold or stall the run instead of handing the card back
       (#939): read the gate again, right before the card goes out. */
    const ready = async (): Promise<boolean> => {
      if (!await this.#sameSeat(id, seat, card.id, round.role, why, ended || why === 'relaunched' ? { operation, again, left } : undefined)) return false
      held.pending = false
      if ((run.intake || run.lead) && !await this.#mayDispatch(id, held)) {
        await this.#noteHeld(id, operation, held.pending)
        return false
      }
      if (why === 'agent-stopped') this.#starting.set(String(seat.id), { run: id, after: 'after its agent stopped' })
      return true
    }
    if (!ended && !await ready()) return
    /* The order its round decided on and left for the end of the Seat's
       brief turn: delivered now, as the round's own first order, not
       counted against the budget for a Seat whose turn ended early. */
    if (first?.state === 'prepared') {
      if (why === 'agent-stopped' && !await ready()) return
      const refused = await this.#handOver(id, first.key, seat, card.id, binding)
      if (refused !== null) await this.#stall(id, `Card #${card.id} could not be handed to its Seat${restarted}: ${refused}`)
      return
    }
    /* Refused for its branch in the turn that ended, and still on it: only a person can put that right now. The card
       waits for them, held or handed to them, rather than going back to a Seat that is refused again. */
    const away = ended && this.#strayed.delete(`${run.goal}#${card.id}`) ? await this.#strayedNow(id, card.id, seat).catch(() => null) : null
    if (away) {
      const { strayed, files } = away
      await this.#put(withStrayed(this.#get(id), card.id, strayed, files))
      await this.#stall(id, strayedStall(card.id, strayed, files))
      // A new stop, which the person hears of.
      if (strayed.gone && stoppedStrayed(this.#get(id), card.id)) await this.#put(withStrayed(this.#get(id), card.id, strayed, files, true))
      return
    }
    if (blockedByCaller(card, seat.session) && card.blockedByAgent?.forPerson) {
      /* The Seat said only a person can unblock its card (owner, 12-12):
         handing it back would only have it block again while the person
         reads "Needs you" flicker. The run waits on them, card still blocked. */
      await this.#stall(id, `Card #${card.id} is waiting for you: ${card.blockedReason ?? 'its seat gave no reason'}. Its seat said only a person can unblock it, so the Team stopped instead of handing the card back. Open its conversation to see what it needs.`)
      return
    }
    if (blockedByCaller(card, seat.session)) {
      const spent = run.operations.filter((one) => one.kind === 'turn' && one.seat === seat.id &&
        one.key.includes(':self-block:') && this.#now() - (run.operationTimes[one.key]?.preparedAt ?? 0) < 60 * 60 * 1000)
      if (spent.length >= 3) {
        await this.#stall(id, `Card #${card.id}'s seat blocked it ${spent.length} times in an hour (${card.blockedReason ?? 'no reason given'}), so the Team stopped handing it the card. Open its conversation to see why.`)
        return
      }
      if (ended && !await ready()) return
      const prefix = `turn:${round.n}:${index}:self-block:`
      const key = `${prefix}${run.operations.filter((one) => one.key.startsWith(prefix)).length + 1}`
      const refused = await this.#handOver(id, key, seat, card.id, binding)
      if (refused !== null) await this.#stall(id, `Card #${card.id} could not be handed back after its Seat blocked it: ${refused}`)
      return
    }
    if (!ended) {
      /* A turn a pause, the cap or a quit ended is not a Seat that stopped
         early: its card goes back once, outside the re-arm budget. */
      const prefix = `turn:${round.n}:${index}:${why === 'released' ? 'resume' : 'relaunch'}:`
      const key = `${prefix}${run.operations.filter((one) => one.key.startsWith(prefix)).length + 1}`
      const refused = await this.#handOver(id, key, seat, card.id, binding)
      if (refused !== null) await this.#stall(id, `Card #${card.id} could not be handed back to its Seat${restarted}: ${refused}`)
      /* Left `prepared` because the Seat turned busy while it was reopened: a
         turn is running, and its own end re-arms the card. This hand-back
         will never be sent, so it is not kept as one that might be. */
      const left = this.#get(id)
      if (left.operations.find((one) => one.key === key)?.state === 'prepared') {
        await this.#put({ ...left, operations: left.operations.filter((one) => one.key !== key) })
      }
      return
    }
    const budget = policyOf(run).rearm ?? 3
    const spent = this.#spentOf(String(seat.id))
    if (spent.length >= budget) {
      // Report the condition that refused the finish on these turns.
      const uncommitted = this.#uncommitted.get(`${run.goal}#${card.id}`)
      const couldNotCommit = uncommitted !== undefined && uncommitted.turn === spent.length && uncommitted.turns >= 2
      await this.#stall(
        id,
        couldNotCommit
          ? `Card #${card.id} requires a local Git commit for its changes. The attempt still had uncommitted changes after ${uncommitted.turns} tries. Open its conversation to review the work left in its checkout.`
          : why === 'agent-stopped'
            ? agentKeepsStopping(card.id, left, spent.length)
          : `Card #${card.id}'s seat stopped ${spent.length} times in an hour without finishing, so the Team stopped handing it the card. Open its conversation to see why.`,
      )
      return
    }
    if (!await ready()) return
    this.#rearms.set(String(seat.id), [...spent, this.#now()])
    const key = `turn:${round.n}:${index}:${spent.length + 1}`
    const refused = await this.#handOver(id, key, seat, card.id, binding)
    if (refused !== null) await this.#stall(id, `Card #${card.id} could not be handed to its Seat again: ${refused}`)
  }

  /**
   * Whether a Seat's card went out and no newer turn has begun since. A
   * conversation with no turn on record says so only while the start is
   * waiting for it: elsewhere no record is no knowledge.
   */
  #unbegun(seat: SeatRecord, released = false): boolean {
    const key = String(seat.id)
    const sent = this.#orders.get(key)
    if (sent === undefined) return false
    if (sent.turn !== undefined) return this.#orderOut(seat)
    const last = this.#port.lastTurn?.(seat) ?? null
    return last === sent.after && (this.#starting.has(key) || (!released && last !== null))
  }

  /** Whether an order still waits for its turn to be reported. */
  #orderOut(seat: SeatRecord): boolean {
    const sent = this.#orders.get(String(seat.id))
    if (sent === undefined || sent.seen) return false
    const last = this.#port.lastTurn?.(seat) ?? null
    if (sent.turn === undefined) return last === sent.after
    if (last === sent.turn || this.#port.hasTurn?.(seat, sent.turn)) sent.seen = true
    return !sent.seen
  }

  /**
   * A Seat that accepted its card may never begin it: nothing else would
   * notice, and the Run would read as running over nobody. It stops then and
   * says so. Set for every card that goes out, by the one place that sends
   * them (`#handOver`), whatever handed it over. A Run that is held, or a Seat
   * that is busy or waits on its usage limit, is looked at again later.
   */
  #watchBegin(id: string, operation: FlowOperation): void {
    const seat = operation.seat ? this.#port.seatOf(operation.seat) : null
    if (!seat || seat.closed) return
    const key = String(seat.id)
    const sent = this.#orders.get(key)
    if (!sent || !this.#orderOut(seat)) return
    const after = this.#starting.get(key)?.after
    const look = async (): Promise<void> => {
      const run = this.#get(id)
      if (run.state !== 'running' || this.#continued(run) || this.#superseded(run, operation.card)) return
      // Read anew after every wait below: the turn may begin, or the Seat go, during one.
      const owed = (): Intent | null => {
        const now = this.#port.seatOf(operation.seat!)
        const card = this.#team.stateFor(run.goal).intents.find((one) => one.id === operation.card)
        if (this.#disposed || !now || now.closed || !card || done(card)) return null
        if (this.#orders.get(key) !== sent || !this.#orderOut(now)) return null
        return card.claim && (card.claim.runtime !== now.session.runtime || card.claim.sessionId !== now.session.sessionId) ? null : card
      }
      if (!owed()) return
      const waits = await this.#port.carryOnHolds?.(seat.session.runtime, seat.session.sessionId) ||
        ((run.intake || run.lead) && !await this.#mayDispatch(id))
      const card = owed()
      if (!card) return
      if (waits || this.#port.busy?.(seat)) { this.#watchBegin(id, operation); return }
      if (blockedOutside(card, seat)) { await this.#stall(id, BLOCKED_OUTSIDE(card)); return }
      const reason = sent.turn === undefined
        ? `Card #${card.id} was handed ${after ? `back to its Seat ${after}` : 'to its Seat'}, and the Seat took it but did not begin.`
        : `Card #${card.id} was accepted by its Seat, but the agent did not report the turn.`
      await this.#stall(id, `${reason} Open its conversation to see why.`)
    }
    this.#later(this.#beginning, id, key, sent.turn === undefined ? this.#orderBeginMs : this.#orderSeenMs, async () => {
      await look()
      await this.#keepMoving(id, operation, 'turn-ended')
    })
  }

  /** A round a later firing replaced: its cards are never handed out again. */
  #superseded(run: StoredFlowExecution, card: number | null): boolean {
    return card !== null && run.rounds.some((round) => round.n <= (run.intake?.supersededThrough ?? 0) && round.cards.includes(card))
  }

  /**
   * Looks at one Seat again after `wait`, in its run's own queue; a second ask
   * for the same Seat replaces the first. The entry stays until its turn in
   * that queue comes, so a look dropped meanwhile is not made.
   */
  #later(looks: LaterLooks, run: string, seat: string, wait: number, look: () => Promise<void>): void {
    if (this.#disposed) return
    clearTimeout(looks.get(seat)?.timer)
    const entry: LaterLook = { run, timer: setTimeout(() => {
      void this.#queue.within(run, async () => {
        if (looks.get(seat) !== entry) return
        looks.delete(seat)
        await look()
      }).catch((error: unknown) => {
        this.#port.log('a Seat could not be handed its card again', { run, seat, error: error instanceof Error ? error.message : String(error) })
      })
    }, wait) }
    // The desk stays up for its windows, never for a look.
    entry.timer.unref()
    looks.set(seat, entry)
  }

  #dropLooks(which: (look: LaterLook, seat: string) => boolean): void {
    for (const looks of [this.#reopening, this.#beginning]) for (const [seat, look] of looks) {
      if (!which(look, seat)) continue
      clearTimeout(look.timer)
      looks.delete(seat)
    }
  }

  /**
   * The same environment and the same model before the same card, or not at
   * all: false once the run is stalled with why. `reseat` is also what
   * reopens a conversation a relaunch left closed, so a refusal to reopen it
   * for a card going back after a quit or a hold stalls the run too, rather
   * than leaving it running over nothing. A program missing at desk start
   * gets the same waits as one that went away during a turn.
   */
  async #sameSeat(
    id: string, seat: SeatRecord, cardId: number, roleId: string, why: HandBack | 'answered',
    retry?: { readonly operation: FlowOperation; readonly again: HandBackAgain; readonly left: AgentLeft },
  ): Promise<boolean> {
    const run = this.#get(id)
    if (run.lead && !await this.#mayDispatch(id)) return false
    const role = policyOf(run).roles.find((one) => one.id === roleId)
    if (role?.kind === 'agent' && (role.isolate || run.base !== undefined)) {
      const lane = this.#port.laneOf(seat)
      if (!lane || lane.cwd !== seat.checkout.cwd || lane.ports.end < lane.ports.start || lane.state === 'released' || lane.state === 'reserved') {
        await this.#stall(id, `The Seat for card #${cardId} no longer has its own checkout and ports, so it was not re-armed.`)
        return false
      }
    }
    let running: string
    try {
      running = await this.#port.reseat(seat)
    } catch (error) {
      if (retry && (why === 'turn-ended' || why === 'agent-stopped' || (why === 'relaunched' && isRuntimeDown(error)))) {
        // A turn that began meanwhile hands the card back at its own end.
        if (this.#port.busy?.(seat)) return false
        const wait = reopenAgainAfter(error, retry.again.reopened ?? 0, this.#reopenWaitsMs)
        if (wait !== null) {
          this.#port.log('a Seat’s conversation would not open, and is tried again', {
            run: id, card: cardId, inMs: wait, error: error instanceof Error ? error.message : String(error),
          })
          this.#lookAgain(id, retry.operation, why, retry.again)
          return false
        }
      }
      const said = error instanceof Error ? error.message : String(error)
      const agent = this.#port.agentState?.(seat) ?? 'up'
      // An agent may report its turn as ended before its program is reported gone: the turn's end alone does not say it stopped.
      const left = !retry || agent === 'stopped' ? null
        : why === 'agent-stopped' ? retry.left
        : why !== 'turn-ended' || agent === 'up' ? null
        : retry.left.at !== 'work' || this.#port.turnCutOff?.(seat) ? retry.left : { ...retry.left, at: 'between' as const }
      await this.#stall(id, left ? agentStoppedReason(cardId, left, said, agent === 'down')
        : `Card #${cardId} could not be handed back to its Seat${why === 'relaunched' ? ' after the desk restarted' : ''}: ${said}`)
      return false
    }
    if (run.lead) {
      const binding = bindingsFor(run, roleId).find(item => item.agent.id === seat.agent?.id)
      if (!binding || !await this.#port.holdLeadSeat?.(seat, binding.grant)) {
        await this.#stall(id, 'lead-worker-ceiling-not-held')
        return false
      }
    }
    if (running !== seat.seatLabel) {
      await this.#stall(id, `The Seat for card #${cardId} came back on ${running}, not ${seat.seatLabel}, so it was not handed its card again.`)
      return false
    }
    // A desk that closed meanwhile hands nothing out; its next start does.
    return !this.#disposed
  }

  // --------------------------------------------------------------- restart

  /**
   * Reads every run back, validated whole. A broken file blocks its Goal; a
   * file that names no Goal blocks every start. Steps a crash left `started`
   * are reconciled from the board, or marked uncertain for a person.
   */
  async load(validate: (raw: unknown) => StoredFlowExecution): Promise<void> {
    for (const entry of await this.#files.list()) {
      let run: StoredFlowExecution
      try {
        if (entry.error) throw new Error(entry.error)
        run = validate(entry.raw)
      } catch (error) {
        const goal = typeof (entry.raw as { goal?: unknown } | null)?.goal === 'string' && (entry.raw as { goal: string }).goal
          ? (entry.raw as { goal: string }).goal : null
        if (goal) this.#blocked.set(goal, CORRUPT_RUN)
        else this.#corrupt = CORRUPT_RUN
        this.#port.log('a saved flow run could not be read', { file: entry.file, error: error instanceof Error ? error.message : String(error) })
        continue
      }
      if (run.legacyRun) continue
      this.#runs.set(run.id, run)
      if (run.stepProject && run.state === 'running') this.#restoring.add(run.id)
      if (run.stepProject && (run.state === 'settled' || run.state === 'stopped') && !owesJobOutput(run)) this.#hostSteps?.release(run.id)
      else for (const step of run.steps ?? []) if (step.phase === 'started' && step.jobId) this.#hostSteps?.retain?.(run.id, step.jobId)
    }
    // All associations are retained before replay or any cleanup can run.
    for (const run of this.#runs.values()) {
      if (!run.stepProject) continue
      this.#hostSteps?.consent?.withdraw?.(run.id)
      await this.#queue.within(run.id, () => this.#restoreHost(run)).catch(async (error: unknown) => {
        this.#port.log('a Flow step could not be restored', { run: run.id, error: String(error) })
        await this.#stall(run.id, 'The Flow step record could not be restored. Inspect the run before continuing.')
      })
    }
    // A durable abort and its cleanup intent are one write. Retry even a stopped run,
    // and keep the intent pending if deletion or its completion write fails again.
    for (const run of [...this.#runs.values()]) {
      if (run.mentionStopOnce || !run.operations.some((op) => op.key === 'drop-base' && op.state === 'started')) continue
      await this.#queue.within(run.id, () => this.#dropBase(run)).catch((error: unknown) => {
        this.#port.log('an aborted Flow base ref could not be removed at restart', { run: run.id, error: error instanceof Error ? error.message : String(error) })
      })
    }
    for (const run of [...this.#runs.values()]) {
      if (run.state !== 'stopped' || run.mentionStopOnce) continue
      await this.#queue.within(run.id, () => this.#abandonStoppedPeople(run.id)).catch((error: unknown) => {
        this.#port.log('a stopped flow run could not abandon its person cards at restart', { run: run.id, error: error instanceof Error ? error.message : String(error) })
      })
    }
    for (const run of [...this.#runs.values()]) {
      if (run.state !== 'running' && run.state !== 'stalled') continue
      if (!Object.keys(run.checkCompletions ?? {}).length) continue
      await this.#queue.within(run.id, async () => {
        for (const operation of run.operations) {
          if (operation.kind === 'check' && operation.state === 'finished' && operation.card !== null && this.#get(run.id).checkCompletions?.[operation.key]) {
            await this.#completeCheckCard(run.id, operation.key, operation.card)
          }
        }
      }).catch((error: unknown) => {
        this.#port.log('a recorded check result could not complete its card at restart', { run: run.id, error: error instanceof Error ? error.message : String(error) })
      })
    }
    for (const run of [...this.#runs.values()]) {
      if (run.state !== 'running') continue
      await this.#queue.within(run.id, () => this.#reconcile(run.id)).catch((error: unknown) => {
        this.#port.log('a flow run could not be reconciled', { run: run.id, error: error instanceof Error ? error.message : String(error) })
      })
    }
    /*
     * A run that already stopped or settled may still have a Seat its own
     * round opened, closed on nothing but still holding its claim: the
     * pending release that was waiting on its turn-ended signal (#1027) had
     * nothing left to wait in once this process quit, and no restart
     * before this one ever asked again. Swept the same way `#finish` first
     * found these Seats, and released through the very same path — never a
     * second, different way of letting one go, and never guessed at: only a
     * Seat still open and still holding a claim of this run's own is touched.
     *
     * Only `stopped` and `settled` runs are swept this way — never `stalled`.
     * A question-stalled run keeps its Seat open and claimed on purpose, so
     * the answer that is still coming can resume the same work; sweeping it
     * would release the card out from under an answer already on its way. A
     * run stalled because an old Seat's release ran past the bound is the
     * same story with a different cause: the run itself is not done, and the
     * Seats its current round still holds must not be swept along with it
     * (review #1050 finding 1). `#claimOf`, scoped to this run's own cards,
     * also keeps the sweep off a Seat a person has since handed a different
     * card by hand (finding 2).
     */
    for (const run of [...this.#runs.values()]) {
      if (run.mentionStopOnce || (run.state !== 'stopped' && run.state !== 'settled') || run.goal === '') continue
      const cards = this.#cardsOf(run.id)
      const open = [...new Set(run.rounds.flatMap((round) => round.seats))].filter((seat) => {
        const record = this.#port.seatOf(seat)
        return record !== null && record.closed === null && this.#claimOf(run.goal, record, cards) !== null
      })
      if (open.length === 0) continue
      await this.#queue.within(run.id, () => this.#release(run.goal, open, false, run.id)).catch((error: unknown) => {
        this.#port.log('a leftover claimed Seat could not be swept at restart', { run: run.id, error: error instanceof Error ? error.message : String(error) })
      })
    }
  }

  async #reconcile(id: string): Promise<void> {
    let run = this.#get(id)
    const fetching = run.operations.find((op) => op.key === 'fetch-base')
    if (fetching && !run.base) {
      await this.#put(this.#operation({ ...run, state: 'stopped', reason: BASE_FETCH_UNCERTAIN }, 'fetch-base',
        { kind: 'round', state: 'uncertain', card: null, seat: null }))
      return
    }
    // An interrupted start: find its Goal by origin before ever making another. With none, nothing outside the desk
    // happened yet; the person starts it again rather than the desk guessing its folder.
    if (run.goal === '') {
      const settled = await this.#settleStart(id, 'This run stopped before its Goal was made. Start it again.')
      if (!settled) return
      run = settled
    }
    const board = run.goal ? this.#team.stateFor(run.goal) : null
    for (const operation of run.operations) {
      if (operation.state !== 'started') continue
      if (operation.kind === 'seat' && board && operation.card !== null) {
        // Deterministic: the card's claim, held by exactly one open Seat on this Goal, is the Seat that opened.
        const claim = board.intents.find((one) => one.id === operation.card)?.claim
        const holders = claim ? this.#port.seatsOn(run.goal).filter((seat) =>
          seat.closed === null && seat.session.runtime === claim.runtime && seat.session.sessionId === claim.sessionId) : []
        if (holders.length === 1) {
          run = await this.#put(this.#operation(run, operation.key, { kind: 'seat', state: 'finished', card: operation.card, seat: String(holders[0]!.id) }))
          const found = this.#cardOf(run.goal, operation.card!)
          if (!found || found.run.id !== run.id) continue
          const { round } = found
          if (!round.seats.includes(String(holders[0]!.id))) run = await this.#put(this.#round(run, { ...round, seats: [...round.seats, String(holders[0]!.id)] }))
          continue
        }
      }
      if (operation.kind === 'round' && operation.key === 'start') continue
      // A round's close processing is idempotent on its round: resuming it again is safe, so it is never uncertain.
      if (operation.kind === 'round' && operation.key.startsWith('close:')) continue
      // Anything else that started and did not say how it ended needs a person.
      run = await this.#put(this.#operation(run, operation.key, { ...operation, state: 'uncertain' }))
    }
    const uncertain = run.operations.find((one) => one.state === 'uncertain')
    if (uncertain && run.state === 'running') {
      await this.#put({
        ...run, state: 'stalled',
        reason: uncertain.kind === 'check'
          ? CHECK_INTERRUPTED
          : uncertain.kind === 'turn'
          ? `The order for card #${uncertain.card} may not have reached its Seat while the desk was stopped. Check that conversation, then start a new run.`
          : `A step for card #${uncertain.card ?? '?'} was interrupted while the desk was stopped. Check this Goal’s conversations, then start a new run.`,
      })
    }
  }

  /** The latest seating of each card still open on this run's board: whose turn a quit may have ended. */
  #openCardSeatings(id: string): readonly FlowOperation[] {
    const run = this.#get(id)
    if (run.goal === '') return []
    const board = this.#team.stateFor(run.goal).intents
    const byCard = new Map<number, FlowOperation>()
    for (const operation of run.operations) {
      if (operation.kind !== 'seat' || operation.state !== 'finished' || operation.seat === null || operation.card === null) continue
      const card = board.find((one) => one.id === operation.card)
      if (!card || done(card)) continue
      byCard.set(operation.card, operation)
    }
    return [...byCard.values()]
  }

  /**
   * Once runtimes are up: finish half-opened rounds, advance rounds the board
   * already finished, and hand each Seat whose card is still open that card
   * again.
   *
   * The last is the quit's own turn-end. A Seat was inside its one turn when
   * the desk went — working, or waiting on a person to approve a command —
   * and that turn went with the agent's process: no turn-end event arrives
   * to re-arm it, and the approval it was waiting on is gone with it. Left
   * there, the run read "Running" over a conversation nobody had open (#915).
   * So it is reopened and handed its card again, in the conversation it
   * already had, the way the first flow engine's `resume` wakes a stopped
   * seat — and an agent that was asking can ask again. Outside the re-arm
   * budget: a quit is not a Seat that stopped early. A Seat that cannot be
   * reopened stalls the run with the reason.
   */
  async resume(which: 'all' | 'person' | 'triggered' | 'lead' = 'all'): Promise<void> {
    for (const run of [...this.#runs.values()]) {
      if (run.state !== 'running') continue
      // Before the Lead's record is back its gate refuses everything, so each run of its is taken up again after. What
      // went out already is not sent again: its Seat is in a turn, or its order is still to begin.
      if (which === 'lead' && (!run.lead || run.rounds.some((round) => round.state === 'opening' && repairs(round)))) continue
      // A trigger's run waits for its budget's fresh read and its firing's release; anyone else's does not wait on either.
      if (which !== 'all' && which !== 'lead' && (which === 'triggered') !== Boolean(run.intake)) continue
      await this.#queue.within(run.id, async () => {
        if (this.#get(run.id).state !== 'running' || this.#continued(this.#get(run.id))) return
        await this.#reconcileReplacements(run.id)
        /* Read before advancing: a card the advance itself hands out — a
           round it opens, an order a crash left unsent — is handed out by
           it, never a second time here. */
        const seated = this.#openCardSeatings(run.id)
        for (const { seat } of seated) if (seat) this.#starting.set(seat, { run: run.id, after: 'while the desk was starting' })
        const turns = new Map(this.#get(run.id).operations.filter((one) => one.kind === 'turn').map((one) => [one.key, one.state]))
        if (this.#restoring.has(run.id)) {
          try {
            await this.#recoverHostJob(this.#get(run.id))
            this.#restoring.delete(run.id)
          } catch (error) {
            await this.#stall(run.id, `The job outcome could not be recorded. Inspect the run before continuing. ${String(error)}`)
            return
          }
        }
        if (this.#get(run.id).state !== 'running') return
        await this.#advance(run.id)
        const handed = (card: number | null): boolean => this.#get(run.id).operations
          .some((one) => one.kind === 'turn' && one.card === card && turns.get(one.key) !== one.state)
        for (const operation of seated) if (!handed(operation.card)) await this.#reArm(run.id, operation, 'relaunched')
        if (which === 'lead') await this.#refusedAfterRestart(run.id)
      }).catch((error: unknown) => {
        this.#port.log('a flow run could not resume', { run: run.id, error: error instanceof Error ? error.message : String(error) })
      })
    }
  }
}
