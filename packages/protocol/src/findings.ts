import type { Evidence, EvidenceRecord, SeatRecord } from './evidence.js'
import type { FlowBudget } from './flow-policy.js'

/**
 * The findings ledger's nouns.
 *
 * A finding is not a document of its own. It is a sequence of evidence
 * records — one `raise`, then any later repair claims, verdicts, carries and
 * postings — each an `EvidenceRecord` whose fact is the existing `finding`
 * arm and whose `finding` field says which event of which finding it is. The
 * ledger is what those records fold to (`packages/server/src/findings/model.ts`),
 * never a second store beside them.
 *
 * Every type here is durable in the way `evidence.ts` is: a record written
 * today is read by every later build, so a field is added nullable and never
 * removed.
 */

/** A host-minted finding identity: `finding-<uuid>`. The fact's `id`, the same on every event. */
export type FindingId = string

/** What the raiser claimed the finding is. A claim, never a host-certified category. */
export type FindingCategory = 'ordinary' | 'regression' | 'security'

/** Who raised a finding, where and at what — repeated exactly on every later event. */
export interface FindingOrigin {
  /** The Goal it was raised on. */
  readonly goal: string
  /** The flow run whose review raised it. */
  readonly run: string
  /** That run's round. */
  readonly round: number
  /** The card the reviewer held. */
  readonly card: number
  /** The raising Seat's id. Empty only on a bare fact that recorded no details. */
  readonly seat: string
  /** The host-observed revision it was raised against: a full commit id. */
  readonly at: string
}

/** A line in a changed file a finding is about, validated when it is raised. */
export interface FindingAnchor {
  /** Repository-relative, forward slashes, no `.`/`..` component. */
  readonly path: string
  readonly line: number
  readonly side: 'LEFT' | 'RIGHT'
}

/** Where one publication of a finding landed on a forge. */
export interface FindingPost {
  readonly repo: string
  readonly pr: number
  readonly comment: number
  readonly kind: 'review-comment' | 'issue-comment'
  readonly url: string
  /** The publication operation that sent it. */
  readonly operation: string
}

/** One event in a finding's life. Only `repair` and `verdict` change its lifecycle. */
export type FindingEvent =
  | {
      readonly kind: 'raise'
      readonly title: string
      readonly body: string
      readonly category: FindingCategory
      readonly blocking: boolean
      readonly related: FindingId | null
      readonly anchor: FindingAnchor | null
    }
  | { readonly kind: 'repair'; readonly note: string }
  | {
      readonly kind: 'verdict'
      readonly state: 'open' | 'repaired' | 'withdrawn'
      readonly note: string
      readonly by: 'seat' | 'person'
    }
  | { readonly kind: 'carry'; readonly from: string; readonly receipt: string; readonly to: string }
  | { readonly kind: 'post'; readonly location: FindingPost }

/** The metadata an evidence record carries when it is one event of a finding. */
export interface FindingDetail {
  readonly version: 1
  /** 1 for the raise, then one more for each later event of the same finding. */
  readonly sequence: number
  /** The operation that wrote it: a retry of the same operation finds this record rather than writing another. */
  readonly operation: string
  readonly origin: FindingOrigin
  readonly event: FindingEvent
}

/** An evidence record that is one event of a finding. */
export type FindingRecord = EvidenceRecord & {
  readonly fact: Extract<Evidence, { kind: 'finding' }>
  readonly finding: FindingDetail
}

/** Where a finding stands. `repaired` without `confirmed` is only a claim that it was repaired. */
export interface FindingState {
  readonly state: 'open' | 'repaired' | 'withdrawn'
  /** True once a reviewer (or a person) confirmed a repair or a withdrawal. A confirmed finding never reopens. */
  readonly confirmed: boolean
  /** Each distinct revision a repair was claimed at, in order. */
  readonly repairs: readonly string[]
}

/** One finding as the ledger folds it. */
export interface FindingView {
  readonly id: FindingId
  readonly origin: FindingOrigin
  /** The Goal that owns its lifecycle now: its origin's, until a person carries it. */
  readonly ownerGoal: string
  readonly title: string
  readonly body: string
  readonly category: FindingCategory
  readonly blocking: boolean
  readonly related: FindingId | null
  readonly anchor: FindingAnchor | null
  readonly lifecycle: FindingState
  /** The last event's sequence. */
  readonly sequence: number
  /** Every event's evidence record id, in order. */
  readonly evidence: readonly string[]
  readonly posted: readonly FindingPost[]
  /** True when any of its events came from a backup: history, never live clearance. */
  readonly restored: boolean
  /** Why this finding cannot be trusted as it stands — a damaged sequence, missing details — or null. */
  readonly problem: string | null
  /**
   * Whether the ledger currently admits this finding as blocking its Goal's
   * round — its raise's own `blocking` claim, gated through the active
   * admitted set (a round's frozen baseline and whatever exceptions a
   * person has admitted). A carried finding starts outside that set until
   * its own first round closes, even though `blocking` still reads true.
   * Present on a `finding/list` row, and with `inactiveReason` on an
   * unselected attempt’s detail or frozen receipt. Other detail and receipt
   * rows carry only the raw claim; no admitted set applies there.
   */
  readonly activeBlocking?: boolean
  /** Why a finding on an unselected attempt does not gate the accepted review route. Read-only; its claim stays open. */
  readonly inactiveReason?: string
}

/**
 * A finding as `list_findings` hands it to the Agent that asked: the same
 * view, plus whether the calling Seat's Agent raised it and whether this
 * Seat may decide it right now, from the card it holds. Only ever present on
 * that one read — never on `finding/list`, `finding/read` or a frozen
 * receipt, which a person reads and where "yours" means nothing.
 * `decidableNow` includes a reasoned withdrawal from the still-open raising
 * card; confirming or rejecting a repair needs a later review. It mirrors
 * who the findings plane's own `decide` lets decide it (#1090); a call can
 * still be refused for something only known at call
 * time — a blind round still open, or a stale `expected` sequence.
 * `personDecides` marks a finding of yours that an earlier run on this Goal
 * raised: no Seat may decide it, only a person.
 */
export interface FindingSeatRow extends FindingView {
  readonly raisedByYou: boolean
  readonly decidableNow: boolean
  readonly personDecides?: true
}

/** A person's override of unresolved findings: recorded, never a verdict. */
export interface FindingOverride {
  readonly by: 'person'
  readonly run: string
  readonly round: number
  /** The exact revision the override was for. */
  readonly at: string
  readonly findings: readonly FindingId[]
  readonly reason: string
  readonly decidedAt: number
}

/** A wrap's frozen projection of its findings: fixed event ids and the views they folded to. */
export interface FindingReceipt {
  readonly version: 1
  readonly evidence: readonly string[]
  readonly findings: readonly FindingView[]
  readonly overrides: readonly FindingOverride[]
}

// -------------------------------------------------------------------- reads

/**
 * One page of a Goal's findings, as a person reads them: rows in initial
 * raise order, stable across reloads and preserved by a filter. `stamp` names
 * the read snapshot the page came from, not a finding's own revision.
 */
export interface FindingPage {
  readonly goal: string
  readonly stamp: string
  readonly rows: readonly FindingView[]
  readonly next: string | null
  /** Over the whole ledger, not only this page. Null — never a reassuring zero — when it could not be read whole. */
  readonly totals: { readonly all: number; readonly open: number; readonly blocking: number } | null
  readonly problem: string | null
}

/** One finding's full history, as a person reads it: the immutable claim, then its later events in order. */
export interface FindingDetailPage {
  readonly finding: FindingView
  readonly records: readonly FindingRecord[]
  /** The raising Seat's own record, by its permanent id — never the latest Seat of a reused session. */
  readonly seat: SeatRecord | null
  readonly next: string | null
  readonly problem: string | null
}

// ----------------------------------------------------------------- commands

/*
 * What a Seat's finding tools take. None of them names a Seat, an Agent, an
 * origin, a revision, a checkout, a posting or a permission: the host resolves
 * every one of those from the calling conversation, the card it holds and the
 * candidate it was offered. `request` is the caller's own idempotency token —
 * the same request retried is the same event, never a second one.
 */

/** Raise a finding against a candidate `review_candidates` offered this card. */
export interface RaiseFindingInput {
  readonly intent: number
  readonly candidate: string
  readonly request: string
  readonly title: string
  readonly body: string
  readonly category: FindingCategory
  readonly blocking: boolean
  readonly related?: FindingId
  readonly anchor?: FindingAnchor
}

/** Claim a finding repaired at the caller's committed head. `expected` is the sequence the caller last read. */
export interface RepairFindingInput {
  readonly intent: number
  readonly finding: FindingId
  readonly request: string
  readonly expected: number
  readonly note: string
}

/** The raising Agent's verdict from a later review card, or a reasoned withdrawal from its still-open raising card. */
export interface DecideFindingInput {
  readonly intent: number
  readonly candidate: string
  readonly finding: FindingId
  readonly request: string
  readonly expected: number
  readonly state: 'open' | 'repaired' | 'withdrawn'
  readonly note: string
}

/** A person carrying unresolved findings from a wrapped receipt into an open Goal of the same project. */
export interface CarryFindingsInput {
  /** The Goal the findings are carried into. */
  readonly goal: string
  /** That Goal's revision as the person saw it. */
  readonly revision: number
  /** The wrapped Goal they come from. */
  readonly source: string
  /** Its receipt. */
  readonly receipt: string
  readonly findings: readonly FindingId[]
  readonly request: string
}

/** What a Seat may read of its own Goal's findings. */
export interface FindingReadInput {
  readonly intent: number
  readonly filter?: 'all' | 'open' | 'blocking'
}

// ------------------------------------------------------------------- rounds

/**
 * One review series of a run: the reviews of one subject checkout by one
 * role. Its initial blocking set is frozen when its first review round
 * closes; later ordinary claims are advisory, and a later regression or
 * security claim waits for a person as a pending exception.
 */
export interface FindingSeries {
  /** `<role>@<cwd>`: stable across rounds, never a Seat id. */
  readonly id: string
  readonly role: string
  readonly checkout: { readonly cwd: string; readonly branch: string | null }
  /** The subject revision its last closed review judged: the start of the next repair delta. */
  readonly reviewedAt: string | null
  readonly reviewRounds: readonly number[]
  /** Blocking findings admitted when the first review closed. Never grows. */
  readonly initial: readonly FindingId[]
  /** Later regression or security findings a person admitted. */
  readonly exceptions: readonly FindingId[]
  /** Later regression or security findings waiting for a person. */
  readonly pending: readonly FindingId[]
}

/** A run's findings bookkeeping, frozen at start for a new-format run; absent on runs saved before it. */
export interface FindingRunState {
  readonly version: 1
  readonly budget: FlowBudget
  /** Every closed round, counted once. */
  readonly closedRounds: readonly number[]
  /** Consecutive closed rounds that brought no new evidence. */
  readonly idleRounds: number
  /** Every progress key this run has seen, so repeated evidence never counts twice. */
  readonly progress: readonly string[]
  readonly series: readonly FindingSeries[]
  /**
   * Why the run stopped for a person, and after which round; null while it
   * may go on. `ceiling` is true only for the round-budget stop — the one a
   * count past one may buy several rounds against; every other stop (a
   * design problem, an unreadable ledger, rounds without progress) may
   * only ever be answered one round at a time. A pending findings stop
   * is answered by deciding the findings.
   */
  readonly stopped: {
    readonly round: number; readonly reason: string; readonly ceiling: boolean
    /** Structured budget cause, when that is what stopped the loop; absent on older records. */
    readonly budget?: { readonly which: 'rounds' | 'without-progress'; readonly used: number }
  } | null
  /** How many further rounds a person authorized after a stop; absent on a run authorized before this field existed, which means one. */
  readonly extraRound: { readonly after: number; readonly reason: string; readonly count: number } | null
  readonly overrides: readonly FindingOverride[]
  /**
   * The last `finding/decide` this run actually applied: its one-use stamp,
   * and a hash of the action and reason it carried. A resubmission of that
   * same stamp replays this decision's outcome rather than re-running it —
   * necessary because applying a decision is what moves the stamp, so a lost
   * answer's retry would otherwise always read as conflicting. A resubmission
   * naming a different action or reason under that same stamp is refused.
   */
  readonly lastDecision: { readonly stamp: string; readonly key: string } | null
}

/** What a later review round is handed: the repair delta, and only the findings still in question. */
export interface RepairPacket {
  readonly run: string
  readonly round: number
  readonly series: string
  /** The subject revision the last closed review judged. */
  readonly from: string
  /** The subject's committed head now, pinned before the reviewer is seated. */
  readonly to: string
  /** The exact two-tip diff, whole — refused rather than cut short. */
  readonly diff: string
  readonly findings: readonly FindingView[]
  /** Findings whose repair was claimed since the last review. */
  readonly claimed: readonly FindingId[]
  /** Findings still unresolved. */
  readonly unresolved: readonly FindingId[]
  /** Evidence ids the review must also honour: requirement revisions, checks, CI. */
  readonly evidence: readonly string[]
  /** Set when history was rewritten between the two tips: the delta is two trees, not a descendant range. */
  readonly warning: string | null
}

/**
 * A later round's repair delta for one reviewed series, as a review card's
 * lead — ids and revisions only, the same frozen reference `RepairPacket`
 * carries, never a finding's own body copied into a second place.
 */
export interface RepairLead {
  readonly series: string
  readonly from: string
  readonly to: string
  readonly claimed: readonly FindingId[]
  readonly unresolved: readonly FindingId[]
}

/**
 * A person's bounded decision on a stopped or stoppable run. Only `adjudicate`
 * changes a finding's lifecycle; the rest change the run's own bookkeeping or
 * hand off to an existing action (merge, drop) that this never performs
 * itself.
 */
export type FindingDecisionAction =
  | { readonly kind: 'another-round'; readonly rounds?: number }
  | { readonly kind: 'merge-anyway' }
  | { readonly kind: 'drop' }
  | { readonly kind: 'admit-exceptions'; readonly findings: readonly FindingId[] }
  | { readonly kind: 'decline-exceptions'; readonly findings: readonly FindingId[] }
  | { readonly kind: 'decide-findings'; readonly back: readonly FindingId[]; readonly dismiss: readonly FindingId[] }
  | {
      readonly kind: 'adjudicate'
      readonly finding: FindingId
      readonly state: 'open' | 'repaired' | 'withdrawn'
    }

/** One review round's publication, folded only from its own journal entries. */
export interface FindingRoundPublication {
  readonly round: number
  readonly state: 'none' | 'local' | 'pending' | 'posted' | 'partial' | 'uncertain'
  readonly reason: string | null
  readonly pr: number | null
  readonly cards: readonly number[]
}

/** An observation before the host attaches the tester, revision and console log. */
export interface PlayInput {
  readonly title: string
  readonly where: string
  readonly steps: string
  readonly confidence: 'sure' | 'unsure'
  readonly pictures: readonly string[]
}

export interface PlayReport extends PlayInput {
  readonly kind: 'play'
  readonly id: string
  readonly tester: string
  readonly turn: string
  readonly commit: string | null
  readonly consoleErrors: readonly string[]
  readonly at: number
}

export type PlayVerdict = 'real' | 'not real' | 'intended'
export interface PlayDecision {
  readonly goal: string
  readonly run: string
  readonly finding: string
  readonly state: PlayVerdict | 'split' | 'card'
  readonly fault?: number | undefined
}
export interface PlayFinding extends PlayReport {
  readonly alsoSeenBy: readonly PlayReport[]
  readonly verdict?: PlayVerdict
  readonly fault?: number
  readonly card?: number
}

export interface PlayRun {
  readonly findings: readonly PlayFinding[]
  readonly faults: readonly string[]
  readonly trust: readonly {
    readonly tester: string
    readonly found: number
    readonly falseReports: number
    readonly sure: number
    readonly unsure: number
    readonly firstMs: number | null
  }[]
}

export interface SavedPicture {
  readonly id: string
  readonly name: string
  readonly path: string
}

/** The finding as it is shown to the person deciding it. */
export type FindingDecisionRow = Pick<FindingView, 'id' | 'title' | 'body' | 'category' | 'anchor' | 'origin' | 'lifecycle' | 'blocking' | 'activeBlocking' | 'problem'>

/** A run's findings as a person reads them. */
export interface FindingRunView {
  readonly play?: PlayRun
  readonly run: string
  readonly goal: string
  readonly round: number
  readonly finished: number
  readonly total: number
  readonly embargoed: boolean
  readonly open: number
  readonly blocking: number
  readonly reason: string | null
  /** True only when `reason` is the round-ceiling stop — the one "Authorise another round" may answer with more than one round at once. */
  readonly ceilingStop: boolean
  readonly stamp: string
  readonly publication: 'local' | 'pending' | 'posted' | 'partial' | 'uncertain'
  readonly rounds: readonly FindingRoundPublication[]
  /**
   * How many of the current round's review cards hold a durable completed
   * card — never a token stream ending — and how many the round opened.
   * Null outside a review round. A crashed or timed-out reviewer is not
   * counted finished: this never rounds up to claim every reviewer answered.
   */
  readonly reviewersFinished: number | null
  readonly reviewersTotal: number | null
  /** Findings this run is waiting for a person to send back or dismiss. */
  readonly pendingExceptions: readonly FindingId[]
  readonly waitingFindings?: readonly FindingDecisionRow[]
  /** This round's repair delta, one entry per reviewed series; null for a first review or a round with no packet. */
  readonly repair: readonly RepairLead[] | null
  /**
   * The pull request this Goal is bound to, from host-observed evidence —
   * what "merge anyway" needs, whether or not posting is on. Null when none
   * is, and `unbound` says why.
   */
  readonly boundPr: { readonly repo: string; readonly pr: number } | null
  readonly unbound: string | null
  /**
   * Why no decision can be made on this run now — its Goal is wrapped,
   * closing or from a backup, or this run itself already stopped or
   * settled and left nothing more to decide; null while one can.
   */
  readonly undecidable: string | null
  /**
   * The last "merge anyway" a person recorded on this run — a durable
   * acknowledgement the Findings pane can still show after the dialog
   * closes and after a fresh navigation, never only a toast. Null while
   * none was recorded.
   */
  readonly override?: { readonly reason: string; readonly decidedAt: number } | null
}

/** One closed-round posting a person has to look at: paused, started and never confirmed, or uncertain. */
export interface FindingPublicationItem {
  /** The operation's journal key: what "post again" and "skip" name. */
  readonly key: string
  readonly round: number
  /** The finding it posts; null for a review's own summary. */
  readonly finding: FindingId | null
  readonly pr: number
  readonly state: 'prepared' | 'started' | 'uncertain'
  /** Why it needs a person, in the desk's words. */
  readonly reason: string | null
}

/** A run's postings as a person decides them, and the rounds kept on the desk a backfill would post now. */
export interface FindingPublicationsView {
  readonly goal: string
  readonly run: string
  readonly items: readonly FindingPublicationItem[]
  /** What posting the rounds kept on the desk would release, stamped: a backfill posts exactly this. Null when none may. */
  readonly backfill: {
    readonly pr: number
    readonly rounds: readonly { readonly round: number; readonly findings: number; readonly reviews: number }[]
    readonly stamp: string
  } | null
  /** Why there is nothing to backfill, when there is not. */
  readonly backfillRefusal: string | null
}

/** A person's action on a run's postings. Nothing here sends without reading the pull request back first. */
export type FindingPublishAction =
  | { readonly kind: 'post-again'; readonly key: string }
  | { readonly kind: 'skip'; readonly key: string; readonly reason: string }
  | { readonly kind: 'backfill'; readonly stamp: string }
