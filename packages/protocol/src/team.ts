import type { RuntimeId, SessionKey } from './ids.js'

/** A board card's heading is one short line. Its body keeps the original words. */
export const splitCardTitle = (text: string): { title: string; body: string } => {
  const value = text.trim()
  const lines = value.split(/\r\n?|\n/)
  const first = lines[0]!.trim()
  const chars = Array.from(first)
  if (chars.length > 80) return { title: `${chars.slice(0, 79).join('').trimEnd()}…`, body: value }
  return { title: first, body: lines.slice(1).join('\n').trim() }
}

/**
 * Agents working together: the board and the channel.
 *
 * One board per workspace, owned by the host. The board is *state* —
 * intents, claims, file ownership, context packages — and claiming is a
 * transaction in the one process that owns every session, never a lock file
 * agents race over. The channel is *prose* — messages between conversations,
 * and the user's own posts — with the board's signals folded into the same
 * stream, because "what happened while I was away" is one question.
 *
 * The vocabulary is [swarm-protocol](https://github.com/phuryn/swarm-protocol)'s
 * — intent, claim, signal, context package — so an agent briefed for that
 * server works here unmodified. See docs/multi-agent.md.
 */

/**
 * The longest a channel message may be, in characters.
 *
 * The host is the referee — `Team` refuses anything longer and says so — but
 * the number lives here because the composer has to count *before* the send.
 * A person who pastes a review and learns the limit from a refused row has
 * already lost the paste; the countdown in the box is the same fact, in time
 * to act on. Settings may raise or lower it per install (`messageChars`), and
 * a surface that can read that setting should prefer it to this default.
 */
export const TEAM_MESSAGE_CHARS = 16_000

// ------------------------------------------------------------------ the board

export type IntentState = 'open' | 'claimed' | 'blocked' | 'done' | 'abandoned'

/**
 * One goal, and the work it turned into.
 *
 * A Room is permanent and a goal is not, and without something between them a
 * board is a pile: every job anybody ever added, with no boundary and nothing
 * that can ever be finished. "Wrap up" needs an object to wrap.
 *
 * Deliberately thin. A plan is a heading and a lifecycle, not a second kind of
 * board — the jobs are the same jobs, and one that belongs to no plan is
 * ordinary work somebody added directly. That is the common case and must stay
 * cheap.
 */
export interface Plan {
  readonly id: number
  /** What this is for, in the person's words. */
  readonly goal: string
  /** `wrapped` is finished and put away; its jobs stay for the record. */
  readonly state: 'running' | 'wrapped'
  readonly createdAt: number
  readonly wrappedAt?: number | null
}

/** Which conversation holds an intent, and since when. */
export interface IntentClaim {
  readonly runtime: RuntimeId
  readonly sessionId: string
  readonly at: number
  /**
   * When this claim stops being believed, unless its holder renews it.
   *
   * A claim is a *lease*, not a lock, because the thing holding it is a
   * process on somebody's laptop: it crashes, loses the network, runs out of
   * quota, or is closed with work half done. A permanent lock in that world
   * turns one crash into an intent nobody can ever take again, and the board's
   * whole promise — that work has exactly one owner — quietly becomes "work
   * has at most one owner, forever".
   *
   * Renewed whenever the holder is heard from: any board verb, and the end of
   * any turn. Absent on a claim written before leases existed, which is read
   * as "no lease" rather than "expired" — an old board must not strand every
   * claim on it the moment this ships.
   */
  readonly leaseUntil?: number
  /**
   * The commit its holder's checkout was at when it took the card: where the
   * card's own work began, which a diff on a shared branch is measured from.
   * Null when there was no commit; absent on a claim written before this was.
   */
  readonly head?: string | null
  /**
   * Where the remote's copy of the holder's branch stood when it took the
   * card: what a diff sets aside when the checkout keeps no record of which
   * commits were made in it. Null when there was none.
   */
  readonly upstream?: string | null
  /** Host-only checkout-move history at claim time; null when it could not be read. */
  readonly checkoutMark?: string | null
  /**
   * Paths the checkout already showed changed or untracked the moment this
   * ownership began — a shared checkout's own pre-existing dirt, kept only so
   * a finish can tell it apart from what this card's own holder left behind.
   * A released card reclaimed by the same conversation in the same checkout
   * keeps this earlier snapshot unless another card claimed the checkout.
   *
   * Host-only: it is stored with the claim so it survives a restart, but it
   * is never a value a renderer sees. `Team`'s own projection (`#stateOf`)
   * and `GoalPlane.view`'s board both strip it before a card list becomes a
   * wire result (`cardsForWire`), so a shared checkout's own file names — a
   * `.env`, anything else `git status` would name — never reach a person who
   * only opened a board. Held paths only, and only to be diffed against a
   * later read of the same checkout, capped at 500 entries past which the
   * whole list is dropped to `null` rather than carried in full (a `git
   * status` an unignored `node_modules` turns into tens of thousands of
   * lines). Null when the read failed at claim time, or past that cap;
   * absent on a claim written before this existed — either way, a finish
   * with no snapshot to compare against is never refused for dirt it cannot
   * attribute (#1049). Two things it cannot see: a path already dirty at
   * claim that the same card's own work touches again reads as pre-existing
   * dirt, not new; and a new file inside a folder that was already untracked
   * at claim is invisible, because `git status` names the folder, not what
   * is later added inside it.
   */
  readonly dirtyPaths?: readonly string[] | null
  /**
   * Host-only checkout identity for file claims and retained work. Absent on
   * older claims, which still contend with every checkout.
   */
  readonly cwd?: string
  /** The dirty snapshot comes from this conversation's earlier claim of this card. */
  readonly resumed?: boolean
}

export const PERSON_ADDITIONS_LABEL = 'Added by the person'
export const WRITER_FEEDBACK_LIMIT = 1_000

/** One conversation, as a card names it. */
export type CardMember = Pick<IntentClaim, 'runtime' | 'sessionId'>

/** What the work on a card committed, read from its holder's checkout as the claim ended. */
export interface CardCommit {
  readonly commit: string
  /** Where the checkout stood when the work began; null when it had no commit yet. */
  readonly base: string | null
  readonly branch: string | null
  readonly by: CardMember
  /** Members whose turns ran in the same checkout as it was made, so the desk cannot tell whose it is. Absent: it is `by`'s. */
  readonly or?: readonly CardMember[]
  readonly at: number
  /**
   * The card was stopped with changes of its own not committed, which a review
   * of this commit does not read; `unread` when that could not be told. One
   * mark per checkout, which `in` names: only that one, found clean, takes its
   * mark back.
   */
  readonly left?: readonly { readonly in: string; readonly unread?: true }[]
  /**
   * The card had more than one claim, and where the first of them began cannot
   * be reached from this commit: a review of it may not read all that was made
   * on the card. Worked out afresh at each stop.
   */
  readonly apart?: true
  /**
   * Other finished cards' commits that lie in this one's range, as on a card read
   * from further back: what was committed after them is read with this card.
   */
  readonly over?: readonly string[]
  /** The checkout this card last stopped in with nothing uncommitted at all, named the same way. */
  readonly clean?: string
}

/**
 * A finished card whose review, or fix, is not on the Board yet: saved with
 * the completion and gone with the cards it opens, so a desk that closed in
 * between opens them at its next start. It sends nothing. Host-only.
 */
export interface CardHandOn {
  readonly by: CardMember
  /** Where the finishing turn stood in a chain the desk started; null when it was in none. */
  readonly round: number | null
  /** Where the work began, for a commit the desk had no time to read. */
  readonly from?: { readonly head: string | null; readonly cwd: string; readonly claimedAt: number; readonly doneAt: number }
}

/** What a member that was asked for a review may answer. The first ends it. */
export const REVIEW_ANSWERS = ['approve', 'request-changes'] as const

/**
 * A card the desk opened for one member of a Team without a Flow: to read what
 * a finished card committed (`review`), or to fix what such a review sent back
 * (`fix`). Only that member may take it; while somebody holds it, whoever the
 * person gave it to, it is theirs.
 */
export interface CardAsk {
  readonly kind: 'review' | 'fix'
  /** The card a review reads, or the piece of work a fix is for. */
  readonly card: number
  readonly commit: string
  readonly branch: string | null
  /** Which review of this piece of work this is, counted from one: what ends it. */
  readonly round: number
  /** One member; for a fix, each that may have made the commit. The first to take it has it. */
  readonly for: readonly CardMember[]
  /** Who made the commit, or may have, and hears when the review asks for changes. */
  readonly writers: readonly CardMember[]
  /** Who finished it. */
  readonly doneBy?: CardMember
  /** On a review that asked for changes: the card that fixes them, and which of its members have not heard of it. */
  readonly unheard?: { readonly fix: number; readonly members: readonly CardMember[] }
}

/**
 * One piece of shared work.
 *
 * `files` is what makes parallel edits safe without a merge queue: claiming
 * an intent claims its paths, and the board refuses a claim whose paths
 * overlap a live one in the same checkout. Isolated checkouts may own the same
 * relative paths. `handoff` is the context package the finisher left —
 * the actual contract, not "the file changed" — read by whoever works the
 * intents that depended on this one.
 */
export interface Intent {
  /** Only the host may operate this Flow card. */
  readonly hostStep?: 'job' | 'consent'
  /** Small and human: agents type these back (`claim_work(3)`). */
  readonly id: number
  readonly title: string
  readonly detail?: string | null
  /** Bounded words carried onto this Flow card from earlier turns of its role in this Run. */
  readonly personAdditions?: string
  readonly state: IntentState
  /** Path patterns this intent owns while claimed, e.g. `src/api/**`. */
  readonly files: readonly string[]
  readonly dependsOn: readonly number[]
  /**
   * Who this card is *for*, when somebody addressed it — a role's id, in the
   * flow author's own words (`fixer`, `reviewer`, `referee`).
   *
   * A card has never had an assignee, only a holder once claimed, and
   * `claim_next` takes the lowest-numbered claimable card whatever it is. In
   * a room of four that means a reviewer does the fix and the fixer reviews
   * its own pull request, so the only way to keep them apart was to put them
   * in *separate rooms* — and an agent's `add_intent` reaches its own room's
   * board and no other, so the loop could never close itself and a person had
   * to carry every card across by hand.
   *
   * One field removes both. A card carrying a role is claimable only by a
   * member holding that role; a card without one is claimable by anybody,
   * exactly as every card is today. Absent on every board written before
   * flows existed, and absent on every card a person or an agent adds
   * without saying otherwise.
   */
  readonly role?: string | null
  /**
   * What the holder reported when it finished — one word from a vocabulary
   * its role declared (`approve`, `request-changes`, `published`).
   *
   * `note` is the human line and `handoff` is the package the next worker
   * reads; neither can be branched on. A loop that has to decide "did all
   * three approve?" from prose is a loop that decides it by matching on
   * signature text, which is what this replaces. Optional and free-form at
   * the wire; a card belonging to a flow is held to the outcomes its role
   * declared, because an unconstrained string is a rule that silently never
   * fires.
   */
  readonly outcome?: string | null
  readonly claim?: IntentClaim | null
  /** Host-only ownership baseline and release time retained on release, never sent over the wire. */
  readonly previousClaim?: (IntentClaim & { readonly releasedAt?: number }) | null
  /**
   * What the finishing claim's `dirtyPaths` held, kept once the card is done so
   * a later review can still tell a file that was there before the work from
   * work left out of its commit. Host-only like the snapshot it comes from;
   * absent when there was nothing, and gone once the card is anything but done.
   */
  readonly finishedBeside?: readonly string[]
  /**
   * The conversation that deliberately blocked the card; absent on a person's
   * block. `forPerson` is that agent saying only a person can unblock it — a
   * Flow then waits for the person instead of handing the card back.
   */
  readonly blockedByAgent?: (Pick<IntentClaim, 'runtime' | 'sessionId'> & { readonly forPerson?: boolean }) | null
  /**
   * The commit its checkout stood at the moment its claim last went from held
   * to nothing — finished, released, abandoned, blocked, taken over, or
   * wrapped away, whichever it was — so a diff observed once it is no longer
   * held is bounded to `claim.head` (or wherever `since` falls back to,
   * `evidence/plane.ts`) through here, never to HEAD as the checkout stands
   * whenever a board next happens to open (issue #1035). Recorded once, by
   * the host, the moment the claim is cleared — never by the agent, and never
   * guessed: a checkout that could not be read at that moment, or a claim
   * cleared before this field existed, leaves this absent, and its card is
   * never diffed unbounded to make up for that (`EvidencePlane#lookAround`).
   * Cleared back to absent the moment the card is claimed again, since a live
   * claim measures to HEAD, not to where it last stopped.
   */
  readonly until?: string | null
  /** Branch read with `until` at the end of this claim; absent on older cards. */
  readonly untilBranch?: string | null
  /** What this card's work committed; absent when it made no commit, and on cards from before this was kept. */
  readonly committed?: CardCommit
  /** Host-only: where the card's first claim began, and which claim that was. Its head is absent where Git was not read. */
  readonly began?: CardMember & { readonly head?: string | null; readonly at: number }
  /** Host-only: every member that has held the card. None is ever dropped: each is a writer of it. */
  readonly holders?: readonly CardMember[]
  /** Host-only: the cards this finished one asks for are not opened yet. */
  readonly handOn?: CardHandOn
  /** Set on a card the desk opened for one member of a Team without a Flow. */
  readonly ask?: CardAsk
  /** Why it is blocked, when someone said so rather than a dependency. */
  readonly blockedReason?: string | null
  /**
   * Who decided it was blocked. `graph` means unfinished dependencies, and
   * finishing them reopens it; `hand` means a person or an agent said so,
   * and only a person or an agent unsays it — a completed dependency must
   * never silently reopen work someone deliberately stopped.
   */
  readonly blockedBy?: 'graph' | 'hand' | null
  /** The context package left by `complete_claim`. */
  readonly handoff?: string | null
  /**
   * The split of files its holder agreed when it finished — one list of path
   * patterns per card of a later round, in card order, no two overlapping. A
   * flow rule naming this card's role in `split` gives card n the n-th list.
   */
  readonly split?: readonly (readonly string[])[] | null
  /** Identity of the worker completion saved with this card. A person finishing a card issues none. */
  readonly workerCompletion?: string
  /** The one-line completion note the next agent will read. */
  readonly note?: string | null
  /** The goal this belongs to, when it came from one. */
  readonly plan?: number | null
  /**
   * The host's key for a card a flow run opened — run, round and slot — so
   * inserting it again after a crash finds this card instead of adding a
   * second. Absent on every card a person or an agent added.
   */
  readonly dispatch?: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

// ---------------------------------------------------------------- the channel

/**
 * Who wrote a channel entry. The user's posts carry authority; agents' never
 * do. A trigger's own run adds cards unattended — nobody read a dry run or
 * pressed anything — so its signals are attributed to the trigger that opened
 * the run, never to the person, and never folded into `'agent'`, which always
 * names a conversation the entry can point back to.
 */
export type TeamActor =
  | { readonly kind: 'user'; readonly accountId?: string; readonly name?: string }
  | { readonly kind: 'trigger'; readonly trigger: string }
  | { readonly kind: 'flow'; readonly name: string }
  | {
      readonly kind: 'agent'
      readonly runtime: RuntimeId
      readonly sessionId: string
      /** The conversation's name at the time, kept so the row still reads after it closes. */
      readonly title: string
      /**
       * What it was called *in the room* when it said this.
       *
       * Recorded for the same reason `title` is: the row has to still read
       * after the member has gone. It is what the reader sees, because a title
       * is often absent — a channel of three untitled Cursor conversations
       * showed three rows all saying "Cursor", which is a transcript nobody can
       * reconstruct a conversation from. Absent on rows written before rooms
       * had names.
       */
      readonly nickname?: string
    }

/**
 * What happened to a message. Nothing is dropped silently: a message that
 * silently did not land is the failure this surface exists to prevent.
 */
export type TeamDelivery =
  /** In the receiver's context now. */
  | 'delivered'
  /** Waiting for the receiver's turn to end, or for the send to be confirmed. */
  | 'queued'
  /** The receiver holds inbound messages; the user releases each one. */
  | 'held'
  /** Terminal with a reason. `deliveryStarted: true` marks an unconfirmed send. */
  | 'refused'
  /**
   * In the room, and nowhere else.
   *
   * The answer a conversation gave after a message woke it, shown so the
   * exchange can be read, and deliberately never transmitted: sending it back
   * would wake the sender, whose answer would wake the receiver, and a desk
   * where two agents talk to each other forever while spending the user's
   * tokens is the failure mode this whole feature is designed against first.
   * So a reply is *shown*, not *sent*.
   */
  | 'shown'

export interface TeamMessage {
  readonly id: string
  readonly at: number
  readonly kind: 'message'
  readonly from: TeamActor
  /** Absent on a post to everyone on the board. */
  readonly to?: {
    readonly runtime: RuntimeId
    readonly sessionId: string
    readonly title: string
    /** What the recipient was called in the room. Absent on older rows. */
    readonly nickname?: string
  } | null
  readonly text: string
  readonly state: TeamDelivery
  /**
   * On queued mail, false means still waiting and true means a send may have started.
   * Older rows lack this receipt. A recovered refusal with true has unconfirmed delivery.
   */
  readonly deliveryStarted?: boolean
  readonly reason?: string | null
  /** The exact envelope the receiver saw — trust comes from being able to check it, once. */
  readonly envelope?: string | null
  /**
   * The card a message the desk made is about, and the reviews whose changes it
   * brings: what is asked again before a held one goes.
   */
  readonly about?: { readonly card: number; readonly reviews?: readonly number[] }
  /**
   * The hand-out this row belongs to, when it was one of many made from one
   * template in one action. Every recipient keeps its own row — its own
   * words, its own delivery state — and the channel draws the batch once.
   */
  readonly batch?: {
    readonly id: string
    readonly size: number
    readonly template: string
  } | null
}

/** Delivery wording for clients that understand the recorded attempt. */
export function teamDeliveryStatus(message: TeamMessage): TeamDelivery | 'sending' | 'unconfirmed' {
  if (message.deliveryStarted === true) {
    if (message.state === 'queued') return 'sending'
    if (message.state === 'refused') return 'unconfirmed'
  }
  return message.state
}

export type TeamSignalKind =
  | 'added'
  | 'claimed'
  | 'released'
  | 'blocked'
  | 'unblocked'
  | 'completed'
  | 'abandoned'
  | 'reopened'
  | 'conflict'

/** A board event in the stream: a claim taken, a conflict refused, work done. */
export interface TeamSignal {
  readonly id: string
  readonly at: number
  readonly kind: 'signal'
  readonly by: TeamActor
  readonly signal: TeamSignalKind
  readonly intent: number
  /** The intent's title at the time, so the row reads without a lookup. */
  readonly title: string
  readonly detail?: string | null
}

/**
 * Why a member stopped, in the vocabulary the interface styles on.
 *
 * `limit` is a usage window or a credit balance the agent ran out of —
 * the one that arrives mid-work and is nobody's mistake. `auth` is a sign-in
 * that lapsed. `stopped` is every other turn that ended without answering,
 * including one a person interrupted.
 */
/**
 * Why the room is narrating rather than somebody speaking.
 *
 * `gone` is the one that is not about a turn: the member's conversation no
 * longer exists in its agent's own history, so it has been taken out of the
 * room. It earns a cause of its own because it is the only one that *changes
 * the roster*, and a room that quietly loses a member owes the channel a line
 * saying so.
 *
 * `declined` is the person's answer, not the member's failure: the member
 * asked for something (a command, a file change, wider access) and the
 * person said no. The card that asked leaves when it is answered, so without
 * this row a refusal left the Team's record with no trace of it. Its `text`
 * is the request in the host's words, never what the person typed.
 */
export type TeamNoticeCause = 'limit' | 'auth' | 'stopped' | 'gone' | 'declined'

/**
 * Something that happened *to* a member, which the room has to be told.
 *
 * A message is what somebody said and a signal is what somebody did on the
 * board. A turn that died — the agent's five-hour window ran out halfway
 * through a review — is neither, and before this existed it was *nothing*:
 * the member went quiet, the answer it owed the room was written off in
 * silence, and the only record was inside that one conversation's transcript.
 * A room exists so that you can see what everyone is doing; a member that
 * stopped is exactly the thing it must not omit.
 *
 * Deliberately not a message with a new delivery state: delivery is about
 * whether words arrived, and these words are the *host's*, about a member.
 * That difference is load-bearing — a notice is never gated by the
 * "answers in the room" setting, because it is not an answer.
 */
export interface TeamNotice {
  readonly id: string
  readonly at: number
  readonly kind: 'notice'
  /** Who it happened to. */
  readonly about: TeamActor
  readonly cause: TeamNoticeCause
  /** The runtime's own words for it, never the host's paraphrase. */
  readonly text: string
  /** The channel row this member had been asked, when it stopped owing one. */
  readonly answering?: string | null
}

export type TeamEntry = TeamMessage | TeamSignal | TeamNotice

// ------------------------------------------------------------------ the state

/** Per-conversation inbound control, mirroring Claude Code's `crossSessionInbound`. */
export type TeamInbound = 'accept' | 'hold' | 'refuse'

/**
 * Everything one workspace's team surface renders, pushed whole on every
 * change — the `session/options` convention, because one claim moving
 * changes what every other row means.
 */
/** The order in which one running host captured Team data, independent of its wall clock. */
export interface TeamSnapshotOrder {
  readonly epoch: string
  readonly sequence: number
}

export interface TeamState {
  /** Orders the board against other board reads and pushes from this host. Absent on older hosts. */
  readonly captured?: TeamSnapshotOrder
  /** The room's own id — what every verb addresses it by. */
  readonly id: string
  /** What a person calls it, chosen when the room was made. */
  readonly name: string
  /** When the room last changed, used to order rooms beside conversations. */
  readonly updatedAt: number
  /**
   * The conversations in it, keyed `runtime\u0000sessionId`.
   *
   * A project holds as many rooms as the work wants and each has a board of
   * its own, so membership is explicit: a room reaches its own members and
   * nothing else. A conversation in no room has no board, which is the
   * ordinary case for one working alone.
   */
  readonly members: readonly SessionKey[]
  /** The project the room belongs to. */
  readonly root: string
  /** Host measurement at list/change time; absent when existence is unknown. Never persisted. */
  readonly folderGone?: boolean
  /**
   * `root` with every symlink resolved, so the list can file a room reached
   * through a link with its project even when that folder is no longer open
   * (#998). A grouping key only, like `WorkspaceEntry.realPath`: work starts
   * at `root`, never here. Absent when it would equal `root`, or when the
   * folder cannot be resolved any more.
   */
  readonly realRoot?: string
  readonly intents: readonly Intent[]
  readonly channel: readonly TeamEntry[]
  /** Where this room was created, for opening seats when different from project root. */
  readonly cwd?: string
  /** False is board-only mode: agents may claim and signal, but not message. */
  readonly messaging: boolean
  /**
   * What each member is called here, keyed `runtime\u0000sessionId`.
   *
   * Travels with the board because the board is where a member is *named* —
   * a card's holder, a claim's owner, a signal's actor. Without it every
   * board-derived surface has to fetch the roster to say who somebody is, and
   * a card drawn before that answer arrives says "(untitled)" instead, which
   * is the whole problem the nickname was introduced to solve.
   */
  readonly nicknames?: Readonly<Record<string, string>>
  /**
   * What role each member holds here, keyed `runtime\u0000sessionId`.
   *
   * Parallel to `nicknames`, and travelling with the board for the same
   * stated reason: the board is where a member is *named*, and a card
   * addressed to `reviewer` is drawn, refused and explained by surfaces that
   * would otherwise have to fetch a roster to say who anybody is.
   *
   * Absent on every room that has no flow, which is every room that exists
   * today.
   */
  readonly roles?: Readonly<Record<string, string>>
  /**
   * What each member does with a message sent to it, keyed like `members`:
   * its own mode, or the default when it was never given one. The same answer
   * `team/peers` gives as `inbound`.
   *
   * Travels with the board so that every view of the room is told when it
   * changes. The roster is a pull, and a mode set in one pane was drawn as the
   * old one in every other pane, window and client until something unrelated
   * made it ask again.
   */
  readonly inbound?: Readonly<Record<string, TeamInbound>>
  /** The goals on this board, newest last. */
  readonly plans?: readonly Plan[]
  /**
   * The board could not be saved (or a stored board could not be read), in a
   * sentence. Non-null means what is on screen is ahead of what is on disk —
   * shown, because a board that silently forgets an acknowledged claim is
   * the exact failure this surface exists to prevent.
   */
  readonly problem?: string | null
}

/**
 * One live conversation on a board, as the host attests it — the recipient
 * roster the Team panel offers. Renderer-side guesses from `cwd` prefixes
 * get worktrees wrong; this list comes from the same resolution the router
 * uses, so what the picker shows is exactly what a post can reach.
 */
export interface TeamPeerInfo {
  readonly runtime: RuntimeId
  readonly sessionId: string
  readonly title: string | null
  /** The agent's presentation name — `Codex`, `Claude Code`. */
  readonly agent: string
  readonly busy: boolean
  /**
   * What this member is called *in this room*, and how it is addressed.
   *
   * Unique on its board, assigned when the member first appears, and editable.
   * It exists because nothing else on a peer is reliably distinct: three Cursor
   * conversations on three models arrive untitled and identical, which makes
   * them not merely indistinguishable in the roster but **unaddressable** —
   * every one of them matches the agent's own name, so `message` refuses with
   * "matches 3 conversations, name one exactly" and there is no exact name to
   * give. A nickname is the name that always exists.
   *
   * The default is derived from the model rather than random, because this is
   * the string an agent has to type back. `Opus`, `Gemini`, `Codex`; a second
   * of the same becomes `Opus 2`.
   */
  readonly nickname: string
  /** What it is running, when the runtime reports one — the default name's source. */
  readonly model?: string | null
  /**
   * Whether this member has been *seen* calling a team verb, this run.
   *
   * Distinct from its runtime advertising plugin tools, which is a claim the
   * agent makes about itself. One that advertised them, listed them back
   * accurately, and could not invoke a single one is the reason this exists:
   * the surface built to flag exactly that member read the claim and believed
   * it. Absent means not yet observed, not "cannot" — a member that has done
   * nothing has proved nothing either way.
   */
  readonly usedBoard?: boolean
  /**
   * Whether the desk has this conversation **open** right now.
   *
   * Membership and presence are different facts, and the roster carries both.
   * A member is in the room because somebody put it there, and it stays a
   * member across a quit and a relaunch, across its agent restarting, and
   * across the conversation simply not being open — none of which is anybody
   * leaving. Presence is whether there is a live handle on it this minute.
   *
   * Drawing only the present ones made every room read as empty on the first
   * launch of the day: the board still listed its members, the sidebar still
   * drew them under the room, and the room's own rail said "Nobody here yet"
   * beside a channel full of what they had said. A message to a member that
   * is not here reopens its conversation and lands — resuming costs nothing,
   * it replays what the agent already stored — so being away is a thing to
   * say on the row, never a reason to leave it out.
   */
  readonly here: boolean
  /**
   * What this member does with a message addressed to it: take it, keep it
   * until somebody releases it, or turn it away.
   *
   * A room-wide switch already exists — board-only stops every message from
   * every member — and the setting underneath it has always been
   * per-conversation, defaulting to the board's own. It was reachable only
   * from the wire: a room could hold one member that must not be interrupted
   * mid-refactor and nine that may, and saying so meant stopping the whole
   * room. Reported here so the roster can both show the state and change it.
   */
  readonly inbound: TeamInbound
}

// ------------------------------------------------------------ person notices

/**
 * Where an Agent may ask for a message to the person to go.
 *
 *   inbox     kept behind the bell until read: news worth reading later — work
 *             finished, a suggested task, something found on the way.
 *   composer  on the composer of the Agent's own conversation: a decision only
 *             the person can make, and that the Agent is waiting on.
 *
 * Nothing else: an Agent does not get the sidebar card, the strip or a toast,
 * so a busy desk of Agents cannot talk over the desk itself. The person's own
 * setting has the last word — it can move these to the inbox or turn them off.
 */
export type PersonNoticeWhere = 'inbox' | 'composer'

export interface PersonNoticeInput {
  readonly where: PersonNoticeWhere
  readonly title: string
  readonly body?: string
  /** A task the Agent suggests, offered as "Start as a task" beside the message. */
  readonly task?: string
}

/** A message an Agent sent the person, as the host delivers it to every window. */
export interface PersonNotice extends PersonNoticeInput {
  readonly id: string
  readonly from: { readonly runtime: string; readonly sessionId: string; readonly name: string }
  readonly at: number
}
