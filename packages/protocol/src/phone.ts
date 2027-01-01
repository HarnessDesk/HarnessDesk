import type { TriggerUnconfirmedStop } from './intake.js'
import type { ConfigOption } from './options.js'
import type { LeadStage } from './lead-stage.js'
import type { UsageStandingStatus } from './usage.js'

/** A paired phone receives complete current facts or a pointer back to the desktop. */
export type PhonePendingConsent =
  | (import('./plugin-actions.js').PendingConsentView & { readonly team: string; readonly deskOnly: false })
  | { readonly id: string; readonly revision: number; readonly deskOnly: true; readonly message: 'Continue on desktop' }

/**
 * What a paired phone may do. `answer` is the verb that settles a decision for the person. `screen` uses this
 * computer's apps from the phone, and `signIn` signs its agents in to their own accounts; neither is ever a default
 * tier, and the person grants each per phone at the desk.
 */
export type PhoneTier = 'read' | 'run' | 'answer' | 'screen' | 'signIn'

/** How a phone reaches the desk now: on the same network, or through the account's relay. */
export type PhoneRoute = 'nearby' | 'account'

/**
 * The desk's socket to the account relay. `connecting` covers the first few failed tries, so a Mac waking up does not
 * flash a warning; `unreachable` is the warning. `replaced` (another copy of this desk took the room) and `refused`
 * (the account no longer lets this desk in) stop it until the person acts, and so does `unavailable` (the account
 * offers this desk no relay). `off` is only a relay nothing has asked for: Mobile, the sign-in or Reachable is off.
 */
export type PhoneRelayState = 'off' | 'connecting' | 'connected' | 'unreachable' | 'replaced' | 'refused' | 'unavailable'

/**
 * What a paired device is: a phone, a browser that only reads, or an assistant that reaches this computer through the
 * account. Fixed by the button the person pressed at the desk to make its code, and never changed after. Absent on a
 * row means a phone, as every device paired before kinds is.
 */
export type PhoneDeviceKind = 'phone' | 'browser' | 'assistant'

/**
 * One change to a paired browser: one of its two switches, or the person's yes to the words of today for one let in
 * under older ones. The desk changes that against what it holds, so a window that read the list earlier undoes nothing.
 * The yes lets it read and turns the rest off.
 */
export type BrowserDeviceChange =
  | { readonly turn: { readonly tier: 'run' | 'answer'; readonly on: boolean } }
  | { readonly agree: true }

export interface PhoneDeviceView {
  readonly id: string
  /** Absent for a phone. */
  readonly kind?: PhoneDeviceKind
  readonly name: string
  readonly tiers: readonly PhoneTier[]
  readonly createdAt: number
  readonly lastSeenAt: number | null
  /** Null while the phone is not connected. */
  readonly route: PhoneRoute | null
  /** A browser let in under words that did not mention conversations: it reads what they said until the person allows it again. */
  readonly olderWords?: true
  /** The switches of a browser that the desk turned off because it had not connected for thirty days, until the person moves each again. */
  readonly unusedOff?: readonly ('run' | 'answer')[]
  /**
   * Whether a notification can reach this phone while its app is closed: the same answer the phone gets from
   * `phone/alerts/read`, from the account as last heard and the phone's own latest report.
   */
  readonly alerts?: PhoneAlerts
}

/** A phone that showed a valid pairing code and is waiting for the person at the desk. */
export interface PhonePendingView {
  readonly id: string
  /** What the code it showed pairs, from the desk's own record of that code. Absent for a phone. */
  readonly kind?: PhoneDeviceKind
  readonly name: string
  readonly deviceId: string
  readonly requestedAt: number
  /** The code it showed, by `PhonePairing.id`: which phone is behind which code. Absent from an older desk. */
  readonly code?: string
  /**
   * Set while the phone's link is down, when it cannot be allowed. `away`: the same phone may still come back with the
   * same code. `full`: the same, but the desk has the most devices it allows by now, so it would be turned away. `gone`:
   * it may not come back any more; the entry stays until it is answered no or a new code is made.
   */
  readonly left?: 'away' | 'full' | 'gone'
}

export interface PhoneLinkState {
  /** False until the desk is started with the phone link on. Nothing below is meaningful then. */
  readonly enabled: boolean
  readonly deskName: string
  readonly deskId: string
  readonly port: number | null
  readonly relay: PhoneRelayState
  readonly devices: readonly PhoneDeviceView[]
  readonly pending: readonly PhonePendingView[]
  /**
   * The latest pairing codes a phone has used, by `PhonePairing.id`, oldest first (at most eight). A code is used the
   * moment a phone shows it, before "Allow this phone?" is asked, and stays used whatever the answer: it works once, for
   * one phone, which may show it again only while it is still being asked about (`PhonePendingView.left`).
   */
  readonly usedCodes: readonly string[]
  /**
   * The latest pairing codes a newer code retired, by `PhonePairing.id`, oldest first (at most eight). Making a code
   * ends every other live one, which pairs nothing from then on; a phone already asking to be allowed is not affected.
   */
  readonly replacedCodes: readonly string[]
  /**
   * Recent connection attempts the desk refused, newest first (a few, and none older than `PHONE_REFUSAL_TTL_MS`). They
   * live in memory only and hold no code, key or address. Empty once a phone pairs.
   */
  readonly refusals: readonly PhoneRefusalView[]
  /** How many more attempts the cap pushed off `refusals` within the same ten minutes. */
  readonly refusalsMore: number
}

/** Why the desk turned a phone away. A closed set, so the page can word each one. */
export type PhoneRefusalReason = 'not-paired' | 'removed' | 'code-expired' | 'code-used' | 'code-unknown' | 'unknown-key' | 'desk-full'

/** `PhoneLinkState.refusalsMore` stops counting here; the page shows it as "999+". */
export const PHONE_REFUSALS_COUNTED = 999
/** How long a refusal stays on the list. */
export const PHONE_REFUSAL_TTL_MS = 10 * 60_000

export interface PhoneRefusalView {
  readonly reason: PhoneRefusalReason
  /** Epoch milliseconds of the latest attempt of this kind from this name. */
  readonly at: number
  /** The name the phone claimed, cleaned and cut short; null when it gave none. Untrusted text: sanitise before rendering. */
  readonly name: string | null
}

export interface PhonePairing {
  /** Names this code in `PhoneLinkState.usedCodes` and `replacedCodes`. It is not the code's secret and pairs nothing. */
  readonly id: string
  /** What this code pairs. Absent for a phone's. */
  readonly kind?: PhoneDeviceKind
  /** The `harnessdesk://pair?c=…` link the code carries. */
  readonly url: string
  /** Epoch milliseconds. */
  readonly expiresAt: number
  readonly addresses: readonly { readonly host: string; readonly port: number }[]
  /** True when the code also carries an account invite, so a phone away from this network can pair through the relay. */
  readonly away: boolean
}

/*
 * What a paired phone may read of the desk's work. Every shape below is a projection written for a small screen,
 * not a trimmed copy of a desk record: a path, a transcript, a token, an account address or a file's contents is
 * not a field of any of them, so no later change to a desk record can leak one by adding a field. Money is
 * dollars; a figure the desk does not know is `null` and never zero.
 */

export type PhoneSessionState = 'running' | 'needs-you' | 'done' | 'archived'
/** Sessions the desk lists are the person's own; Team and Lead sessions are listed under their Team. */
export type PhoneStartedBy = 'you' | 'lead' | 'team'

export interface PhoneSessionRow {
  readonly fromPhone?: true
  readonly unread?: boolean
  /** This agent moves deleted conversations to the Trash. */
  readonly canDelete: boolean
  /** False when archiving this native session would split a linked conversation. */
  readonly canArchive?: false
  /** Opaque and stable: "<agent>:<session>". It carries no path. */
  readonly id: string
  readonly title: string
  /** The repository's folder name, never its path; null when the session is not in a repository. */
  readonly project: string | null
  readonly state: PhoneSessionState
  readonly startedBy: PhoneStartedBy
  /** What the session runs on, in the desk's words ("Codex Sol High"). */
  readonly seat: string
  /**
   * Which mark to draw beside the agent: a lobe-icons key from `brandForRuntime` ("codex", "claudecode"), the same one
   * the desktop draws, matching `RUNTIME_BRAND_KEY` (lower-case letters and digits, at most 32). A key, never a label.
   * Left out when the agent has no mark, and by a desk older than this field: the phone draws its generic agent glyph.
   */
  readonly brand?: string
  /** Dollars so far; null when the agent does not price its sessions. */
  readonly cost: number | null
  /** Epoch milliseconds. */
  readonly lastActivityAt: number
  /** When the session began as its agent recorded it, epoch milliseconds; not a measure of work. Left out when the
   * agent records no start (`RuntimeCapabilities.startTimes`) or the time is impossible. */
  readonly startedAt?: number
  readonly archived?: boolean
  /** Host-owned pin shared with the desktop. */
  readonly pinned: boolean
}

export interface PhoneSessionCounts {
  readonly running: number
  readonly needsYou: number
  readonly done: number
  readonly archived: number
}

export interface PhoneSessionsList {
  readonly rows: readonly PhoneSessionRow[]
  readonly counts: PhoneSessionCounts
  /** Pass back as `cursor` for the next, older page; null at the end. */
  readonly next: string | null
}

/** What a phone asks the desk to find in the words of the conversations it lists (`phone/sessions/search`). */
export interface PhoneSessionSearchParams {
  readonly v: 1
  /** What the person typed, trimmed: 2 to 120 characters. */
  readonly query: string
  /** The most hits to return; 20 when left out, never more than 50. */
  readonly limit?: number
  /** Search the archived conversations instead of the open ones, as the phone's Archived filter lists them. */
  readonly archived?: boolean
}

/** One conversation whose words matched: at most one hit for each. */
export interface PhoneSessionSearchHit {
  /** The id the phone lists it under: `<agent>:<session>` for a session, the Team's own id for a Team. */
  readonly id: string
  readonly kind: 'session' | 'team'
  /** The matching line, redacted like a thread's text, whitespace folded, cut to about 140 characters around the match. */
  readonly line: string
  /** Where the match sits in `line`, for highlighting. Left out when redaction took it out of the line. */
  readonly start?: number
  readonly end?: number
  /** Who said it. */
  readonly role?: 'person' | 'agent'
}

export interface PhoneSessionSearchResult {
  readonly v: 1
  readonly hits: readonly PhoneSessionSearchHit[]
  /** False when the desk stopped at `limit`, or ran out of time, before it had looked everywhere. */
  readonly complete: boolean
}

export type PhoneTeamStage = 'plan' | 'build' | 'review' | 'land'
export type PhoneTeamStatus = 'working' | 'needs-you' | 'ready' | 'done' | 'stopped'

export interface PhoneTeamRow {
  readonly id: string
  /** The Team's sentence, shortened. */
  readonly title: string
  readonly project: string | null
  readonly stage: PhoneTeamStage
  /** Cards finished of cards on the board. */
  readonly progress: { readonly done: number; readonly total: number }
  /** Open seats, and up to three short initials to draw them by. */
  readonly workers: { readonly count: number; readonly initials: readonly string[] }
  readonly cost: number | null
  readonly status: PhoneTeamStatus
  readonly updatedAt: number
}

export interface PhoneTeamsList {
  readonly rows: readonly PhoneTeamRow[]
}

export type PhoneRange = 'today' | '7d' | '30d'

/**
 * Why a notification cannot reach this phone while its app is closed. `no-account`: the computer is not signed in to
 * a HarnessDesk account, and a notification travels only through one. `not-reachable`: it is signed in, with
 * Reachable from your phone off. `not-linked`: this phone said it is signed out of HarnessDesk (or the computer does
 * not hold it at all). `signed-in-not-linked`: the account this computer uses does not link this phone to it, which
 * only a pairing code made while the computer is signed in does (a phone paired on the same network, one signed in to
 * another account, or one whose link went with an earlier record of this computer); the phone said it is signed in,
 * or has said nothing either way, since a phone that cannot reach the computer reports nothing. `no-push-key`: the
 * phone holds no key from this computer to open notifications with. `not-allowed`: the phone said notifications are
 * not allowed for the app (denied, or never asked). `not-registered`: the phone said they are allowed, but it has not
 * handed the account service where to deliver them for this link. The last two are only ever what the phone itself
 * reported (`PhoneAlertsReport`): the account service tells the computer nothing about a phone's registration. A
 * phone without the read tier is sent no notification either, but it cannot ask: the method is read-tier, so that is
 * not one of the reasons.
 */
export type PhoneAlertsReason = 'no-account' | 'not-reachable' | 'not-linked' | 'signed-in-not-linked' | 'no-push-key' | 'not-allowed' | 'not-registered'
export const PHONE_ALERTS_REASONS = ['no-account', 'not-reachable', 'not-linked', 'signed-in-not-linked', 'no-push-key', 'not-allowed', 'not-registered'] as const satisfies readonly PhoneAlertsReason[]

/** Whether iOS lets the app notify: allowed (including provisional), denied, or the person was never asked. */
export type PhoneNotificationsAllowed = 'allowed' | 'denied' | 'notAsked'
export const PHONE_NOTIFICATIONS_ALLOWED = ['allowed', 'denied', 'notAsked'] as const satisfies readonly PhoneNotificationsAllowed[]

/**
 * What a phone says of itself when it asks `phone/alerts/read`: whether the app may notify, and whether the account
 * service took this phone's push registration for the device id it uses with this computer. Both optional: an older
 * phone says nothing, and the computer then claims nothing about the phone's side. The computer keeps the latest
 * report per paired phone in memory only, for the same answer in Settings › Mobile.
 */
export interface PhoneAlertsReport {
  readonly notifications?: PhoneNotificationsAllowed
  readonly registered?: boolean
  /**
   * Whether the phone is signed in to a HarnessDesk account at all. Signed out, the account holds no push
   * registration for it (signing out withdraws it), whatever links remain. Left out by an older phone.
   */
  readonly account?: PhoneAccountState
}
/** Whether a phone is signed in to a HarnessDesk account, by its own word. */
export type PhoneAccountState = 'signedIn' | 'signedOut'
export const PHONE_ACCOUNT_STATES = ['signedIn', 'signedOut'] as const satisfies readonly PhoneAccountState[]

/**
 * `phone/alerts/read`: whether this computer can alert this phone, and by which way. While the app is open and
 * connected the phone hears what waits on the person from the desk directly, with or without an account. While the
 * app is closed only a notification can reach it, and the desk sends one only through the HarnessDesk account, to a
 * phone that account links to this desk. A phone that promises "hear when something waits on you" reads this first.
 */
export interface PhoneAlerts {
  /**
   * Whether this computer sends this phone notifications while its app is closed. False with a `reason` when either
   * side is known to be missing something. True means everything on the computer's side is in place and, unless
   * `unconfirmed`, the phone said it allows notifications and registered for them.
   */
  readonly whileClosed: boolean
  /** Why not; left out when `whileClosed` is true. */
  readonly reason?: PhoneAlertsReason
  /**
   * True with `whileClosed` when the phone reported nothing about itself (an older phone): the computer sends, but
   * cannot know whether the phone allows notifications or registered for them, and `said` claims neither.
   */
  readonly unconfirmed?: true
  /** The same in one sentence, for the phone to show as given. */
  readonly said: string
}
export const PHONE_ALERTS_SAID: Readonly<Record<PhoneAlertsReason | 'yes' | 'unconfirmed', string>> = {
  yes: 'This computer can notify this phone when something waits on you, with the app open or closed.',
  unconfirmed: 'This computer tells this phone that something waits on you while the app is open. While it is closed, it sends a notification through your account, which arrives only if notifications are allowed for the app on this phone.',
  'no-account': 'This computer can tell this phone that something waits on you only while the app is open. For notifications while it is closed, sign in to a HarnessDesk account on the computer and on this phone.',
  'not-reachable': 'This computer can tell this phone that something waits on you only while the app is open. For notifications while it is closed, turn on Reachable from your phone in Settings › Mobile on the computer.',
  'not-linked': 'This computer can tell this phone that something waits on you only while the app is open. For notifications while it is closed, sign in on this phone with the account the computer uses.',
  'signed-in-not-linked': 'This computer can tell this phone that something waits on you only while the app is open. For notifications while it is closed, show a new code in Settings › Mobile on the computer and scan it with this phone, signed in to the account the computer uses.',
  'no-push-key': 'This computer can tell this phone that something waits on you only while the app is open. For notifications while it is closed, remove this phone on the computer and pair it again, which gives it a new notification key.',
  'not-allowed': 'This computer can tell this phone that something waits on you only while the app is open. For notifications while it is closed, allow notifications for the app on this phone.',
  'not-registered': 'This computer can tell this phone that something waits on you only while the app is open, because this phone has not registered for notifications with your account yet. Opening the app while it is online tries again.',
}
/** The answer for one reason, for none, or for none with a phone that reported nothing about itself. */
export const phoneAlertsOf = (reason: PhoneAlertsReason | null | 'unconfirmed'): PhoneAlerts =>
  reason === null ? { whileClosed: true, said: PHONE_ALERTS_SAID.yes }
    : reason === 'unconfirmed' ? { whileClosed: true, unconfirmed: true, said: PHONE_ALERTS_SAID.unconfirmed }
    : { whileClosed: false, reason, said: PHONE_ALERTS_SAID[reason] }

export interface PhoneSeatUsage {
  /** The agent's presentation name, with a number when one agent is signed in more than once. Never an account. */
  readonly label: string
  /**
   * Which mark to draw beside the agent: a lobe-icons key from `brandForRuntime` ("codex", "claudecode"), the same one
   * the desktop draws, matching `RUNTIME_BRAND_KEY` (lower-case letters and digits, at most 32). A key, never a label.
   * Left out when the agent has no mark, and by a desk older than this field: the phone draws its generic agent glyph.
   */
  readonly brand?: string
  /** The short window's used percent, 0–100 and not clamped; null when the agent has no such window. */
  readonly windowPercent: number | null
  readonly resetsAt: number | null
  readonly weekPercent: number | null
}

export interface PhoneProjectShare {
  readonly project: string
  readonly spent: number
  /** 0–1 of the range's spend by project. */
  readonly share: number
}

export interface PhoneCostlySession {
  readonly id: string
  readonly title: string
  readonly project: string | null
  /** Lifetime cost of a session touched in the range, not what the range itself spent on it. */
  readonly cost: number
}

export interface PhonePeriod {
  readonly range: PhoneRange
  /** Sessions and Teams that ended in the range; null where the desk cannot say. */
  readonly finished: number | null
  /** The desk does not keep how long a session waited, so this is null today. */
  readonly waitedOnYou: number | null
  /** The desk does not keep rule breaks per range, so this is null today. */
  readonly ruleBreaks: number | null
  readonly spent: number | null
  readonly spentPrevious: number | null
  /** Percent change against the range before it, rounded; null when there is nothing to compare. */
  readonly spentVsPrevious: number | null
  readonly byProject: readonly PhoneProjectShare[]
  readonly mostExpensive: readonly PhoneCostlySession[]
}

export interface PhoneAllowance {
  /** The monthly spending cap the person set on their plans, in dollars. */
  readonly amount: number
  readonly spent: number | null
  readonly resetsAt: number
}

export interface PhoneDashboard {
  readonly today: { readonly spent: number | null }
  /** Null until the person sets a monthly cap on at least one plan. */
  readonly allowance: PhoneAllowance | null
  readonly counts: { readonly running: number; readonly needsYou: number; readonly doneToday: number }
  /** The last seven local days, oldest first. */
  readonly daily: readonly { readonly day: number; readonly spent: number | null }[]
  readonly seats: readonly PhoneSeatUsage[]
  readonly period: PhonePeriod
}

/**
 * The workspace a paired phone ships knowing: one read-only snapshot (`workspace/read`), a session's conversation
 * (`workspace/thread/read`) and the one action a phone may take on it so far (`workspace/approval/decide`). The
 * shapes follow what the phone decodes, field for field, so a name or a unit here is the phone's own.
 *
 * It is the same redacted view as the `phone/*` projections above, with two differences made on purpose. Money is
 * integer micro-dollars (`{ micros }`), the unit the phone's own `Money` decodes. And a conversation is readable:
 * its words go through `scrubText`, bounded scrubbed command tails and diff hunks reach the paired phone, and a file is
 * named by its path inside the project, never by one on this machine.
 */

export interface PhoneMoney {
  readonly micros: number
}

/** Who ran it, as the desk presents the agent; `model` only where the desk knows it. */
export interface PhoneAgentLabel {
  readonly name: string
  /**
   * The agent itself, on a session, a conversation, and a Team's seats, steps and reviews, where `name` is the name of the account it runs on and may
   * be one the person typed. A browser is sent this as the name. Left out elsewhere and by an older desk.
   */
  readonly agent?: string
  readonly model?: string
  /** `model` again, on a Team's seats, where nothing of an account's name can be in it. A browser is sent this as the model. */
  readonly runs?: string
  /**
   * Which mark to draw beside the agent: a lobe-icons key from `brandForRuntime` ("codex", "claudecode"), the same one
   * the desktop draws, matching `RUNTIME_BRAND_KEY` (lower-case letters and digits, at most 32). A key, never a label.
   * Left out when the agent has no mark, and by a desk older than this field: the phone draws its generic agent glyph.
   */
  readonly brand?: string
}

export type PhoneWorkPhase = 'running' | 'needsYou' | 'watching' | 'done'

export interface PhoneWorkWorker {
  readonly intervals?: readonly { start: number; end: number }[]
  readonly id: string
  /**
   * The seat's conversation, as a session item's id ("<agent>:<session>"): the phone opens it with
   * `workspace/thread/read` and answers its approvals with `workspace/approval/decide` (allow once or deny; a Team
   * seat never takes a for-the-session grant from a phone). Left out by a desk older than this field.
   */
  readonly session?: string
  readonly title: string
  readonly seat: PhoneAgentLabel
  readonly status: 'running' | 'done' | 'waiting' | 'failed'
  /**
   * Beside `status: 'done'`: the seat has stopped and holds nothing while its Team still has unfinished cards, so it is
   * not done, only idle. A flag rather than a fifth status, so a phone older than it still reads the Team (as done).
   */
  readonly idle?: true
  readonly cost: PhoneMoney
}

/** A preview of a Team member's pending request. The conversation holds the answer controls. */
export interface PhoneTeamAsk {
  readonly member: string
  readonly title: string
  readonly detail?: string
  /** The seat's conversation, "<agent>:<session>", as the answer calls take it. */
  readonly session?: string
  /** The request's conversation card ID, as `workspace/approval/decide` or `workspace/question/answer` takes it. */
  readonly request?: string
}

export interface PhoneWorkTeam {
  readonly stage: PhoneTeamStage
  readonly stageNote?: string
  readonly startedAt: number
  readonly planApprovedAt?: number
  readonly workers: readonly PhoneWorkWorker[]
  readonly reviewers: number
  readonly spent: PhoneMoney
  /** The Team's room id, what a Lead `refs` entry of kind `team` names; the item's own `id` is the goal's. */
  readonly roomId: string
  /** The plan step a Lead started this Team for, so two Teams of one goal can be told apart. Left out otherwise. */
  readonly step?: string
  /**
   * Only on a Team that needs its person: what it waits for, in one sentence ("Reviewer is waiting for your
   * approval.", "Card #2 is yours to answer: …", or why its run stopped). Its workers carry `session`, so the phone
   * can open the seat that asks.
   */
  readonly waiting?: string
  /** The first waiting member whose conversation can be read, with a short preview of its masked request. */
  readonly ask?: PhoneTeamAsk
  /** The person accepted the Lead's result and this Team is ready to wrap: `workspace/team/wrap` will take it. */
  readonly canWrap?: true
  /** A seat of this Team waits on an approval the Lead puts to the person as its own card; the phone lists it there, once. */
  readonly relayed?: true
  /**
   * The Team's latest Flow run in its light form: the Run ID the desk shows, the state `workspace/team/run/read`
   * derives (the same derivation, so the list and the page agree), how many things wait on the person, and whether a
   * phone started it. Left out for a Team with no run of the current Flow format, and by a desk older than the field.
   */
  readonly run?: PhoneTeamRunLight
}

export interface PhoneWorkItem {
  readonly intervals?: PhoneWorkWorker['intervals']
  readonly fromPhone?: true
  /** Shared desk unread state for a session; absent on older desks and Teams. */
  readonly unread?: boolean
  /** Present for sessions; Teams cannot be deleted here. */
  readonly canDelete?: boolean
  /** False when archiving this native session would split a linked conversation. */
  readonly canArchive?: false
  /** A session is "<agent>:<session>", a Team its own id. */
  readonly id: string
  readonly kind: 'session' | 'team'
  readonly title: string
  readonly project?: string
  readonly pinned?: boolean
  /** Archived conversations remain readable. */
  readonly archived?: boolean
  readonly stage: LeadStage
  readonly stageReason: string
  readonly phase: PhoneWorkPhase
  readonly line: string
  readonly agent?: PhoneAgentLabel
  /** Left out for the person themselves. */
  readonly by?: string
  readonly updatedAt: number
  /** When a session began, epoch milliseconds; a Team says it in `team.startedAt`. Left out when unknown. */
  readonly startedAt?: number
  readonly cost?: PhoneMoney
  readonly team?: PhoneWorkTeam
}

export interface PhoneWorkDay {
  readonly label: string
  readonly cost: PhoneMoney
  readonly isToday: boolean
}

/** One window of an allowance, as the phone lists it under the headline. */
export interface PhoneWorkLane {
  readonly label: string
  /** The model or feature the window belongs to; left out for a window the whole account shares. */
  readonly scope?: string
  /** 0–1 left, clamped; left out when the source gave no figure. */
  readonly left?: number
  /** Epoch milliseconds, so the phone counts down to a time rather than reading a string frozen when it was sent. */
  readonly resetsAt?: number
  /**
   * This window refilled since the desk read it (`UsageLane.resetSinceRead`): no `left` goes out, and the phone says it
   * has reset since rather than Unknown. Only `true` is sent; a phone older than the field shows the lane as Unknown.
   */
  readonly resetSinceRead?: true
  /**
   * This is the window that decides the agent's standing: the headline's figure and reset are this window's. Only
   * `true` is sent, on at most one window, and never when a prepaid balance decided instead.
   */
  readonly deciding?: true
  /**
   * Extra credit on top of the plan (a cap on spend past the plan's own windows), not a window the plan runs on:
   * empty, it stops nothing while the plan has room. A phone draws it apart from the plan's windows, never as an alarm.
   */
  readonly extra?: true
  /**
   * The desk's own sentence for under this window, where its figure alone would mislead: extra credit that is empty
   * while the agent is still ready, or one model used up while the others work (`usageLaneNote`). A phone shows it as
   * given and writes no explanation of its own. Left out when the figure says it all, and by a desk older than this field.
   */
  readonly note?: string
  /**
   * This window is used up and is what holds the agent now (`usageLaneBlocks`). Only `true` is sent: a used-up window
   * without it (one model's, or extra credit while the plan has room) stops nothing.
   */
  readonly blocks?: true
}

export interface PhoneWorkAllowance {
  /** Confirmed sign-in is independent of whether the service exposes a meter. Omitted when unverified. */
  readonly signedIn?: boolean
  /** The account's own runtime id, the same as on `PhoneAgentChoice`: a phone may keep it. Desks before this one put the shown number after it (`codex-1a2b:2`). */
  readonly id: string
  readonly name: string
  /** The agent itself, numbered when it is signed in more than once: `name` may be one the person typed. A browser is sent this as the name. */
  readonly agent?: string
  /**
   * Which mark to draw beside the agent: a lobe-icons key from `brandForRuntime` ("codex", "claudecode"), the same one
   * the desktop draws, matching `RUNTIME_BRAND_KEY` (lower-case letters and digits, at most 32). A key, never a label.
   * Left out when the agent has no mark, and by a desk older than this field: the phone draws its generic agent glyph.
   */
  readonly brand?: string
  /** 0–1 of the short window used and not clamped; left out when the agent has no such window. */
  readonly used?: number
  /** Kept for phones that read only this; a newer phone counts down to `resetsAt`. */
  readonly resetsIn?: string
  readonly weekUsed?: number
  /** The standing in one word, as the desk's Plans table says it. */
  readonly status?: string
  /**
   * What the desk decided about this account, from the same `usageStandingOf` its own screens read, so the phone
   * and the desk never disagree. Left out by a desk older than this field.
   */
  readonly standing?: UsageStandingStatus
  /**
   * The name of the window that decides the standing, as its own row says it ("Weekly"): the headline's figure is
   * this window's, and a phone says so beside it instead of an unnamed "left". Left out when no window decided (a
   * prepaid balance, nothing read yet), and by a desk older than this field.
   */
  readonly window?: string
  /**
   * The standing in one sentence that names its window (`usageStandingSaid`): which window limits work now, and
   * whether it stops it. A phone shows it as given instead of wording a conclusion from the figures. Left out when
   * no window decided, and by a desk older than this field.
   */
  readonly standingSaid?: string
  /** 0–1 left of the window that decides the standing, clamped. */
  readonly left?: number
  /** When the window that decides the standing refills, in epoch milliseconds. */
  readonly resetsAt?: number
  /** When a spent account is back. */
  readonly backAt?: number
  /** When the current rate empties the deciding window, set only while that lands before its reset. */
  readonly runsOutAt?: number
  /** A model or feature that is spent while the account itself still works. */
  readonly scopedOut?: { readonly scope: string; readonly backAt?: number }
  /** Every window under the headline, in the source's order. */
  readonly lanes?: readonly PhoneWorkLane[]
  /** A prepaid balance, negative when it is overdrawn. */
  readonly balance?: { readonly amount: number; readonly unit: string }
  /** The plan's own name ("Max 20×"), when the source says. */
  readonly plan?: string
  /** When the desk read these figures, in epoch milliseconds. */
  readonly readAt?: number
  /** True once the reading is older than its source promises to stay right. */
  readonly stale?: boolean
  /** The source's own error, scrubbed, when the last reading failed; the figures are then the last good ones. */
  readonly problem?: string
  /** Allowance that expires unspent: more than half is left and the window is about to refill. Computed by the desk (`useFirstNote`). */
  readonly useFirst?: true
  /**
   * Another sign-in's figures for this agent, filed apart from its own (`UsageReport.unverified`): an Antigravity
   * account read through the separate `agy` command line. The desk decides nothing on them and neither does the phone;
   * they are drawn under `whose`. Left out when there are none, and by a desk older than this field.
   */
  readonly unverified?: { readonly whose: string; readonly lanes: readonly PhoneWorkLane[]; readonly readAt: number; readonly stale?: true }
  readonly models: readonly string[]
  /** Never an account: the phone shows none, so the desk sends none. */
  readonly running: readonly string[]
  readonly last7: readonly PhoneMoney[]
  /**
   * The latest refresh failed and the figures on this row are the last good ones, read at `readAt` (`stale` is set
   * too). The standing, `left` and `lanes` are theirs, never Unknown; the phone says "couldn't refresh" beside them.
   * Left out when the latest refresh worked, and by a desk older than this field.
   */
  readonly refreshFailed?: true
  /**
   * A window of this account has refilled since `readAt` (`UsageReport.stale` is `'reset'`): the desk sends no share
   * left for it, the standing is `unknown`, and `stale` is set. The phone says when it was last read and that the
   * window has reset since, never a figure. Left out otherwise, and by a desk older than this field; a phone older than
   * it shows Unknown with the read date.
   */
  readonly resetSinceRead?: true
  /**
   * A tracked agent nothing has read, or an account that answered with nothing to show (no window, balance or billing
   * shape, no other sign-in's figures, no failure): `isSilentUsage(report) || answeredWithNothing(report, now)`, the
   * same test the desktop's Plans table uses for Not reporting. Listed so the phone shows the same accounts as the
   * desk: `status` is "Not reporting", and there are no figures and no `readAt`. Left out otherwise, and by a desk
   * older than this field.
   */
  readonly notReporting?: true
}

/**
 * Which account to use first: one whose window refills soon with more than half of it unspent (`pacingAdvice`,
 * reason `use-first`), the same note the desk's Dashboard and Settings › Runtimes show.
 */
export interface PhoneWorkPacing {
  /** The `PhoneWorkAllowance.id` of that account's row. */
  readonly id: string
  /** The row's own name. */
  readonly name: string
  /**
   * The account to use first, said the way the desktop's note and the Lead tell it from the agent's other accounts:
   * the agent's name, its plan when the source names one, and the account's number when the agent is signed in more
   * than once ("Codex · Pro · account 2"). Never an address or handle: those stay on the desk. Left out by a desk older
   * than this field; a phone then says `name`.
   */
  readonly label?: string
  /** The window about to refill ("Weekly"). */
  readonly window: string
  /** 0–1 of that window still unspent. */
  readonly left: number
  /** When it refills, epoch milliseconds. */
  readonly resetsAt: number
  /** When the desk read these figures, epoch milliseconds. */
  readonly readAt: number
}

export interface PhoneWorkPeriod {
  readonly finished: number
  /**
   * How often the desk needed the person, and how many rules were broken. Left out when the desk has no source for
   * them: the phone shows a missing count as unknown, and a 0 would read as a fact.
   */
  readonly needed?: number
  readonly ruleBreaks?: number
  readonly spent: PhoneMoney
  /**
   * How `spent` was priced, the desk ledger's own `SpendProvenance`: `listPrice` is the public API price of what ran
   * (an estimate, never a bill: on a subscription the bill is the plan's fee), `vendorMetered` the cost each agent
   * recorded, `mixed` both. A phone heads the figure by it (`spendBasisLabel`: "List-price estimate") rather than a
   * bare "Spend". Left out when the desk cannot say, and by a desk older than this field.
   */
  readonly spentBasis?: 'listPrice' | 'vendorMetered' | 'mixed'
  /** What `spent` counts, in a sentence for beside it (`periodSpendSaid`). Left out by a desk older than this field. */
  readonly spentSaid?: string
  /** A fraction against the period before: -0.12 is 12% less. Left out when there is nothing to compare. */
  readonly change?: number
  readonly slices: readonly { readonly label: string; readonly cost: PhoneMoney }[]
  readonly byProject: readonly { readonly name: string; readonly cost: PhoneMoney }[]
  /**
   * The costliest of the person's own desk conversations touched in the range, by their lifetime cost: never a Team's
   * Seat, and never work the agents' own logs record outside the desk, which the total above does count. `id` is the
   * conversation's `runtime:sessionId`, so a row opens it.
   */
  readonly mostExpensive: readonly { readonly id?: string; readonly title: string; readonly project?: string; readonly cost: PhoneMoney }[]
}

export interface PhoneWorkUsage {
  readonly spentToday: PhoneMoney
  /**
   * What `spentToday` counts, in a sentence for beside the figure: every agent's use on this Mac today, in HarnessDesk
   * or not, and whether it is a price or a bill. Left out by a desk older than this field.
   */
  readonly spentTodaySaid?: string
  /** The desk has no daily allowance; left out. The monthly cap is in `phone/dashboard/read`. */
  readonly dailyCap?: PhoneMoney
  readonly resetsAt?: string
  readonly days: readonly PhoneWorkDay[]
  readonly runtimes: readonly PhoneWorkAllowance[]
  readonly week: PhoneWorkPeriod
  readonly month: PhoneWorkPeriod
  /** Left out when no account is about to lose allowance, and by a desk older than this field. */
  readonly pacing?: PhoneWorkPacing
}

/** Which controls the desk honours. A control it cannot is left out of the phone's screens. */
export interface PhoneWorkCapabilities {
  readonly startSession: boolean
  readonly startTeam: boolean
  /**
   * A paired phone can start a saved Flow as a Team run (`workspace/team/flows`, `preview`, `start` with a key). True
   * while the person's switch in Settings › Mobile is on; false while it is off, and the phone offers the plan path
   * only. Absent on a desk older than the door.
   */
  readonly startFlow?: boolean
  /**
   * A phone's later actions on what it is shown (docs/phone-actions.md), one flag for each. All are absent on a desk
   * older than them, which answers none of the calls. `steer`: `workspace/session/steer`. `queueNow`:
   * `workspace/session/queue` with `now`, which a desk with only `queue` refuses. `tasks`: `workspace/session/tasks`
   * and `task/stop`. `markUnread`: `workspace/session/unread`. `findings`: `workspace/team/findings`. `checkRetry`:
   * `workspace/team/check/preview` and `retry`. `leadSteer`: `lead/steer` with a key. A flag says the desk answers the
   * call; whether one agent takes words mid-turn, or one check can run again, is in that call's own answer.
   */
  readonly steer?: boolean
  readonly queueNow?: boolean
  readonly tasks?: boolean
  readonly markUnread?: boolean
  readonly findings?: boolean
  readonly checkRetry?: boolean
  readonly leadSteer?: boolean
  readonly reply: boolean
  readonly stop: boolean
  readonly rename?: boolean
  readonly archive?: boolean
  readonly pin?: boolean
  readonly delete: boolean
  readonly chooseModel: boolean
  /** More than one agent is listed in `agents`, so a new session can start on another one. */
  readonly chooseAgent: boolean
  /**
   * The desk answers `workspace/agent/models`: what one agent offers, asked as the person picks it. Absent on a desk
   * that only says what it knows already, and that takes permission picks for the default agent alone.
   */
  readonly agentModels?: boolean
  /** A session's permission controls can be changed (`workspace/session/option`), never to a risky choice. */
  readonly choosePermissions: boolean
  /** A session's model and effort can be changed (`workspace/session/model`), where its thread says `model`. Absent on a desk that cannot. */
  readonly changeModel?: boolean
  readonly attach: boolean
  readonly undo: boolean
  readonly decide: boolean
  /** A phone's deny can carry a reason (`workspace/approval/decide` `reason`). Absent on a desk that takes none. */
  readonly denyWithReason?: boolean
  /** The desk takes `workspace/thread/read.questionOptions` to show optional questions and forms it can decline. */
  readonly questionOptions?: true
  /** The same where the request offers only to cancel the turn: the turn ends, and the reason starts the next one. Absent on a desk that refuses it. */
  readonly cancelWithReason?: boolean
  /**
   * Threads carry the session's waiting replies (`PhoneWorkThread.queue`), and a phone can continue or discard them
   * (`workspace/session/queue`). A reply sent while they are held releases them, the new one behind them. Absent on a
   * desk that does neither, which refuses a reply while they are held.
   */
  readonly queue?: boolean
  /** The desk answers `workspace/session/changes`: a session's change, however its files were written. */
  readonly changes?: boolean
  /** The desk finds words inside the conversations the phone lists (`phone/sessions/search`). Absent on an older desk:
   * the phone searches titles only. */
  readonly searchContent?: boolean
}

export interface PhoneModelChoice {
  readonly id: string
  readonly name: string
  readonly hint: string
  readonly efforts: readonly ('low' | 'medium' | 'high' | 'extra')[]
  readonly fast: boolean
}

/** What a session runs on, and what it can change to. `value` is one of `models`' ids. */
export interface PhoneSessionModel {
  readonly value: string
  readonly effort?: 'low' | 'medium' | 'high' | 'extra'
  /** At most 32 KB of them: past that the hints go first, then the models furthest down the list, never the current one. */
  readonly models: readonly PhoneModelChoice[]
}

/** One choice of a permission control, in the agent's own words. Never a high-risk one: those are made at the desk. */
export interface PhonePermissionChoice {
  readonly value: string
  readonly name: string
  readonly hint?: string
}

/**
 * One of an agent's permission controls, as the desk's composer lists it ("Approvals": "Ask for everything",
 * "Agent decides"…). `value` is what a new session starts on when the phone leaves it alone: the desk's own default,
 * with a saved high-risk default already dropped, as every phone start drops it.
 */
export interface PhonePermissionControl {
  readonly id: string
  readonly name: string
  readonly hint?: string
  readonly value: string
  readonly choices: readonly PhonePermissionChoice[]
  /**
   * Which of `choices` a paired browser may pick: `value`, and what is more careful than it by the rule a running
   * session's control is changed by. A browser is sent those choices and not this list; a phone picks as before.
   */
  readonly careful?: readonly string[]
}

/**
 * What a new session on an agent starts on when the phone picks nothing: the desk's default model for it, its effort
 * (in the phone's four steps), and its permission controls. Each is left out when the desk could not read it.
 */
export interface PhoneStartDefaults {
  readonly model?: string
  readonly effort?: 'low' | 'medium' | 'high' | 'extra'
  readonly permissions?: readonly PhonePermissionControl[]
}

/** An agent a new session can start on: its opaque runtime id (the prefix of a work item's id), the adapter's own name, and its own models. */
export interface PhoneAgentChoice {
  /**
   * Why a start on this agent will not work as things stand, in a sentence the phone shows as it is: a sign-in or
   * setup problem, no models on the account, or its model list could not be read. Left out while it may start.
   */
  readonly unavailable?: string
  /**
   * Its models were still being read when the snapshot was built (a cold agent starting): `models` is empty for now,
   * a start still works on the agent's own default model, and the desk publishes the snapshot again when they arrive.
   */
  readonly loading?: true
  readonly id: string
  readonly name: string
  /** As on `PhoneWorkAllowance`. */
  readonly agent?: string
  /**
   * Which mark to draw beside the agent: a lobe-icons key from `brandForRuntime` ("codex", "claudecode"), the same one
   * the desktop draws, matching `RUNTIME_BRAND_KEY` (lower-case letters and digits, at most 32). A key, never a label.
   * Left out when the agent has no mark, and by a desk older than this field: the phone draws its generic agent glyph.
   */
  readonly brand?: string
  readonly models: readonly PhoneModelChoice[]
  /** The desk's selected agent, which a start without `agent` uses. */
  readonly default?: true
}

/**
 * One agent as the person picks it (`workspace/agent/models`): its row of `agents`, read from the agent itself, which
 * is started for it. `loading`: it is still being read, so ask again. `unavailable` says why it cannot be started on.
 */
export interface PhoneAgentModels extends PhoneAgentChoice {
  /**
   * What a start from this device begins with, in the project that was named or with none. Left out where the desk
   * could not read it: then no permission is shown, and none is sent.
   */
  readonly startDefaults?: PhoneStartDefaults
}

export interface PhoneProjectChoice {
  /** The admitted project name accepted by start. */
  readonly name: string
  /** The project has a starting commit for a managed worktree. */
  readonly worktree?: true
}

export interface PhoneWorkSnapshot {
  readonly deskName: string
  /** Unambiguous admitted project names accepted by session start, sorted and capped at 50; never paths. */
  readonly projects: readonly string[]
  /** The same projects with their start choices, when reported by the desk. */
  readonly projectChoices?: readonly PhoneProjectChoice[]
  readonly items: readonly PhoneWorkItem[]
  /** Left out until the desk has scanned its usage once: the phone then says Unknown. */
  readonly usage?: PhoneWorkUsage
  /**
   * The usage scan was still running when the snapshot was built, so `usage` is left out for now (or is the last one
   * read): the phone says it is loading rather than Unknown, and the desk publishes the snapshot again when it is done.
   */
  readonly usageLoading?: true
  /** The default agent's models, for phones that do not read `agents`. */
  readonly models: readonly PhoneModelChoice[]
  /** Agents ready to start a session on this desk, default first, at most 8. */
  readonly agents?: readonly PhoneAgentChoice[]
  /** What a start on the default agent uses when the phone picks nothing. Left out by a desk that could not read it. */
  readonly startDefaults?: PhoneStartDefaults
  readonly flows: readonly { readonly id: string; readonly name: string; readonly seats: readonly string[] }[]
  readonly commands: readonly never[]
  readonly capabilities: PhoneWorkCapabilities
  readonly threads: readonly never[]
  /**
   * The Lead's work ledger, the same board the desk's Lead rail draws: Needs you, Working, In review, Done. Left out
   * while no Lead runs on the desk. Done and Drop go back through `lead/work/close`.
   */
  readonly work?: import('./lead-work.js').LeadWorkBoard
  /**
   * Off / Observe / Act per proactive kind, the words the person's rules add, and the goal's deadline. Left out while no
   * Lead runs here. The phone changes a mode through `lead/autonomy/set`; the rules are read-only on a phone.
   *
   * The history the phone draws for autonomy and rules is `changes`, newest first, the list the desktop's Recent
   * changes reads (#2152): every mode change (`from → to`), every saved rule version (`version` and `how`: `edit` reads
   * "version N saved", `reset` "reset to default", `rollback` "version N restored"), and every deadline set or cleared.
   * `proposal` is set when the person applied one of the Lead's proposals: the row reads "Applied from <the Lead's
   * name>'s proposal", as the desktop draws it (#2167). The value is the desk's own reference, never a word to show;
   * without it the person changed it in Settings. `by` is always the person. A rule row's current `version` and `changedAt` are on `rules`; a section ever
   * saved also carries `versions` (its newest five, newest first: `version`, `text`, `at`, `how`, and `from` for a
   * restore) and `shipped`, the default words. That is the earlier wording, a diff between any two rows, and what a
   * Restore would bring back, all without `lead/rules/read`, which stays a desk method. Restoring is done at the desk:
   * the phone never writes rule words. Refreshed with the rest of the view when
   * the desk publishes `lead/autonomy/changed`.
   *
   * Memory's history is on `lead/memory/view` (`history`, newest first): a Forget is its own row with `forgotten` (and
   * zero counts), and a change whose words Forget took out keeps its counts with `erased` set.
   */
  readonly autonomy?: import('./lead-autonomy.js').LeadAutonomyView
  /** The Lead's memory as the thread needs it. Left out while no Lead runs on the desk. */
  readonly memory?: PhoneLeadMemory
  /**
   * Teams and chats the Inbox counts as needing the person that no item of `work` holds, newest first. The phone lists
   * them under the Work list's Needs you, before the items, with an Open that opens the Team (by its id) or the chat
   * (`runtime:session`); the group's count adds them, so it agrees with the Inbox. Left out when there are none or no
   * Lead runs here.
   */
  readonly workWaiting?: readonly import('./lead-work-waiting.js').LeadWorkWaiting[]
  /**
   * Plugin jobs for the desk's one Live Activity: up to two rows and a count of the rest, from running plugins allowed
   * to show cards on the phone. Left out when none runs or waits.
   */
  readonly pluginJobs?: import('./phone-cards.js').PhoneJobRows
}

/**
 * What the phone draws of the Lead's memory beside the thread: the proposals waiting for Keep, Edit or No (each under
 * the first Lead reply after `afterSeq`, the message revision it was proposed at), and how much is kept. The lists
 * themselves come from `lead/memory/view`; Keep, Edit, No and Forget go back through `lead/memory/change`.
 *
 * A proposal the Lead makes again while it still waits stays one proposal: the desk moves its `afterSeq` to the newer
 * message, so the chip follows the conversation down to the reply that asked again, and sets `askedAgainAt`: the time
 * it was proposed again, which the phone may show as an "Asked again" chip beside the kind, as the desktop does. The id
 * does not change, so a Keep already in flight still lands.
 */
export interface PhoneLeadMemory {
  readonly revision: number
  readonly inbox: readonly import('./lead-memory.js').LeadMemoryCandidate[]
  readonly core: number
  readonly archive: number
  readonly auto: boolean
}

export interface PhoneWorkStep {
  readonly id: string
  readonly kind: 'thought' | 'read' | 'todo' | 'edit' | 'run' | 'search' | 'agent'
  readonly title: string
  readonly detail?: string
  readonly files: readonly string[]
  readonly added?: number
  readonly removed?: number
  readonly failed: boolean
  /**
   * A run step's whole command line, as an approval shows it: the project's folder as `.`, the home folder as `~`.
   * Left out where it was cut or could hold a secret; `title` names only the program then.
   */
  readonly command?: string
  /** Scrubbed command tail: at most 40 lines, 300 characters per line and 8 KB per step. */
  readonly output: readonly string[]
  readonly exitCode?: number
  readonly seconds?: number
  readonly todos: readonly { readonly text: string; readonly done: boolean; readonly active: boolean }[]
}

export interface PhoneDiffLine {
  readonly kind: 'context' | 'add' | 'remove'
  /** New-file number for context/add, old-file number for remove. */
  readonly number: number
  readonly text: string
}

export interface PhoneDiffHunk {
  readonly header: string
  readonly lines: readonly PhoneDiffLine[]
}

export interface PhoneWorkFileChange {
  readonly path: string
  readonly added: number
  readonly removed: number
  /**
   * 400 lines per file, 1,500 per turn, 300 characters per line. A line is the file's own, character by character, or
   * has `‹hidden here›` where something was taken out, `‹U+202E›` for a character nobody sees, and `‹line goes on›` where
   * it is longer than a device is sent.
   */
  readonly hunks: readonly PhoneDiffHunk[]
  /**
   * Part of this file's change is hidden here: a line has the mark, or lines were kept back. A device says so on the
   * file, and that the computer shows it whole. Left out by a desk older than this field, whose lines have no mark.
   */
  readonly hidden?: true
}

/** A session's change as Review shows it at the desk: what is committed since it began, and what is not yet. */
export interface PhoneSessionChanges {
  readonly files: readonly PhoneWorkFileChange[]
  /** Some of it is not here: a line, a hunk or a file past what a phone is sent. */
  readonly truncated?: true
}

export type PhoneApprovalState = 'pending' | 'allowed' | 'allowedForSession' | 'denied' | 'answered'

export type PhoneWorkTurn =
  | {
      readonly type: 'you'
      readonly id: string
      readonly text: string
      readonly attachments: readonly string[]
      readonly lead?: { readonly name: string }
      /**
       * The text goes on at the desk: what is here ends at the end of a paragraph, a table or a code block, or at a line
       * inside a long one, with a code block closed. Left out for a text that is whole, and by a desk older than this
       * field, which cut at 4,000 characters with an ellipsis.
       */
      readonly cut?: true
    }
  | {
      readonly type: 'agent'
      readonly id: string
      readonly markdown: string
      /** A desk note. Older phones ignore the flag and still show the text. */
      readonly notice?: true
      /** The answer goes on at the desk, as `cut` says on the person's own words. */
      readonly cut?: true
    }
  | {
      readonly type: 'work'
      readonly id: string
      /**
       * How long the fold took, in whole seconds. 0 when the desk never
       * measured it — a conversation replayed from the agent's store carries
       * no times — or it took under a second; a reader shows no time then, as
       * the desktop does, rather than "0s".
       */
      readonly seconds: number
      readonly summary: string
      readonly steps: readonly PhoneWorkStep[]
      /**
       * The turn this fold belongs to is still going, and this is the fold it is adding to: `seconds` is the time so
       * far, and a reader says "Working for", never "Worked for". Left out once the turn ends, for a fold a reply
       * already closed, and by a desk older than this field.
       */
      readonly running?: true
    }
  | {
      readonly type: 'changes'
      readonly id: string
      readonly files: readonly PhoneWorkFileChange[]
      /**
       * What a person should look at beside the commits of this turn's work, in the words the window uses
       * (`turnNotes`), with the files each sentence is about, from the project's folder. Left out when there is
       * nothing to look at, and by a desk older than this field.
       */
      readonly notes?: readonly { readonly text: string; readonly paths: readonly string[] }[]
    }
  | {
      readonly type: 'approval'
      readonly id: string
      readonly title: string
      readonly who: string
      readonly command: string
      readonly why: string
      readonly highRisk: boolean
      /**
       * Whether the card carries the warning mark. `highRisk` decides what may be allowed with one tap and is true
       * for anything that is not a known read; the mark is narrower: a command the desk cannot read word for word,
       * one that deletes, reaches the network, changes permissions or runs what it is handed, a write outside the
       * project or over a file that holds a secret, typed input, a change of what the agent may do. An edit inside
       * the project goes without it however the agent asks, as a file change or as a permission. Never true
       * where `highRisk` is false. Left out by a desk older than this field: a phone then marks by `highRisk`.
       */
      readonly caution?: boolean
      readonly state: PhoneApprovalState
      /** The desk's own words for allowing until the session ends; present only where the approval offers that. */
      readonly sessionGrant?: string
      /**
       * No answer a phone may give allows this one: the desk's card has no Allow once, or the request is too long or
       * too sensitive to show here. A deny still works. Left out otherwise, and by a desk older than this field.
       */
      readonly allowAtDesk?: true
      /** The desk's words for the refusal when it is not a plain deny ("Cancel turn"); absent for a plain deny. */
      readonly denyLabel?: string
      /**
       * A write's files, before it is allowed: path, whole counts, and the first lines of each (at most 3 files and 8
       * lines a file). Absent for anything but a file change, and where a line may hold a secret.
       */
      readonly files?: readonly PhoneWorkFileChange[]
      /**
       * When the agent asked and, once answered, when the answer was given: epoch milliseconds. Optional and
       * additive, so an older phone skips them; a desk that did not record a time leaves it out.
       */
      readonly requestedAt?: number
      readonly decidedAt?: number
    }

export interface PhoneQuestionCard {
  readonly id: string
  /** This form can be declined with `workspace/question/answer`. Sent only on an opted-in thread read. */
  readonly canDecline?: true
  readonly questions: readonly { prompt: string; options: readonly string[]; multiple: boolean; typed: boolean; optional?: true }[]
}

export interface PhoneWorkThread {
  readonly questions?: readonly PhoneQuestionCard[]
  /** Session input excluding cache reads, plus output. */
  readonly usedTokens?: number
  /** The tokens in the model's context now, and how many it holds. Left out when the agent does not say both. */
  readonly context?: { readonly used: number; readonly size: number }
  /** Recent activity is retained by the host but is not yet safely saved. */
  readonly historyPending?: boolean
  /** Present only for chats the host records as Lead-managed. */
  readonly leadChatHolder?: 'lead' | 'person'
  /**
   * A Team seat's conversation, opened from its Team: the phone reads it and answers its approvals (allow once or
   * deny). A seat does not offer changes to its permissions or a for-the-session grant.
   */
  readonly teamSeat?: true
  /** This desk accepts replies to this Team seat through `workspace/session/send`. */
  readonly seatReplies?: true
  readonly id: string
  readonly title: string
  readonly project?: string
  /** It works in a linked worktree of the project, not in the project's own checkout. */
  readonly worktree?: true
  /**
   * The branch that worktree was made on. Only beside `worktree`, and left out when the desk keeps none, or when its
   * name cannot be shown whole.
   */
  readonly branch?: string
  readonly agent: PhoneAgentLabel
  readonly status: 'done' | 'running' | 'asksYou'
  /**
   * The turn that runs now, by a name of the desk's own: sent back with a Stop or with words for the turn, so that one
   * that comes too late reaches no other turn. Left out while none runs, and by a desk older than this field.
   */
  readonly turn?: string
  /**
   * The turn that is over while sub-agents still work, by the same kind of name as `turn`: sent back as `turn` with a
   * Stop, it ends them. `status` is `done` all the same, and a message goes at once. Left out while a turn runs, when no
   * sub-agent works, and when their agent gives no way to stop them.
   */
  readonly helpersOf?: string
  readonly turns: readonly PhoneWorkTurn[]
  /**
   * The session's permission controls as the desk's composer shows them under its Permissions chip, with their current
   * values; the phone changes one through `workspace/session/option`. Of a session nobody holds open they are what its
   * next message runs under: what was chosen, not what its agent starts it on. Left out where the desk cannot say (the
   * agent keeps the session's permission mode itself and has not been asked since the desk started), and by a desk
   * older than this field.
   */
  readonly permissions?: readonly PhoneSessionPermission[]
  /**
   * The model the session runs on, its effort in the phone's steps, and the models it can change to now
   * (`workspace/session/model`). `effort` is left out where the model has none, or stands on a level the phone has no
   * step for. The whole field is left out where this session cannot change it: a Team's seat, a helper, an archived
   * one, one the Lead holds, an agent with no choice of model, and one whose options the desk does not hold yet. The name
   * alone, for the header, is `agent.model`.
   */
  readonly model?: PhoneSessionModel
  /** What waits to be sent to the session, in order. Left out while nothing waits, and by a desk older than this field. */
  readonly queue?: PhoneWorkQueue
}

/**
 * A session's waiting messages as the desk's strip shows them: the person's (or the Lead's) replies that go one per
 * turn when the running turn ends. `held` is the desk's reason when a stopped or failed turn holds them; the person
 * continues or discards them (`workspace/session/queue`). An unconfirmed delivery can be held with no replies.
 */
export interface PhoneWorkQueue {
  readonly held?: string
  /**
   * A message is on its way to the agent and no turn has begun for it: offer no "send now" meanwhile. A desk asked
   * anyway changes nothing and answers `notRunning`, or `cannotSteer` for an agent that takes no words while it works.
   * Left out otherwise, and by an older desk.
   */
  readonly delivering?: true
  readonly replies: readonly PhoneQueuedReply[]
  /** Replies waiting beyond the ones listed. */
  readonly more?: number
}

/** One waiting reply: its scrubbed words (or what it carries, when it has none), and when it goes. */
export interface PhoneQueuedReply {
  readonly id: string
  /**
   * Which version of the reply this is: another one after every change to its words, its pictures or its time. Given
   * back with `workspace/session/queue`, it keeps a press from acting on a reply that was changed meanwhile.
   */
  readonly rev?: string
  readonly text: string
  /** Photos riding along. */
  readonly photos?: number
  /** Epoch ms it was timed for, while that is still ahead. */
  readonly sendAt?: number
  /** Being handed to the agent now: it can no longer be taken back. */
  readonly sending?: true
  /** A Team seat reply the person wrote and can still take back. */
  readonly canDiscard?: true
}

/** One choice of a running session's permission control. `risky` choices are shown but only chosen at the desk. */
export interface PhoneSessionPermissionChoice {
  readonly value: string
  readonly name: string
  readonly description?: string
  /** Lets the agent do more without asking (full access, never ask, bypass): the desk refuses it from a phone. */
  readonly risky?: true
}

/** One permission control of a session: the agent's own words, its current value and every choice it offers. */
export interface PhoneSessionPermission {
  readonly id: string
  readonly name: string
  readonly value: string
  readonly choices: readonly PhoneSessionPermissionChoice[]
}

/**
 * One triage decision as the phone lists it, read-only: which mention trigger
 * on which project judged a comment on which thread, what it decided and why,
 * and whether it acted. `excerpt` is the comment's own bounded prose, shown as
 * untrusted text; every other field is a validated scalar or a host-made sentence.
 */
export interface PhoneTriageRow {
  readonly id: string
  readonly trigger: string
  /** The project folder's name, never a path. */
  readonly project: string
  readonly repository: string
  readonly thread: { readonly kind: 'issue' | 'pull-request'; readonly number: number }
  readonly author: string | null
  readonly excerpt: string
  readonly decision: 'accept' | 'ignore' | 'stop' | 'ask'
  readonly reason: string
  readonly by: 'rules' | 'assessment' | 'person'
  /** `observe`: an accept here is "would have accepted", and nothing was opened. */
  readonly mode: 'observe' | 'act'
  readonly acted: boolean
  readonly decidedAt: number
  /** The comment on the forge. */
  readonly url: string
}

/**
 * One armed mention trigger as the phone lists it, read-only: where it watches, its mode on this machine, and who may
 * ask besides the person. Logins are forge names, plain text; `project` is the folder's name, never a path.
 */
export interface PhoneTriageTrigger {
  /** The trigger's id in its project's triggers file; two projects may use the same one. */
  readonly id: string
  readonly project: string
  /** `owner/name` the arm observes, when it has one. */
  readonly repository?: string
  readonly mode: 'observe' | 'act'
  /** Whose comments it takes, in the file's word (`me`, `collaborators`). */
  readonly from?: 'me' | 'collaborators' | 'anyone'
  /** Named people and bots also allowed to ask, at most ten each. */
  readonly people: readonly string[]
  readonly bots: readonly string[]
}

/** At most this many triggers are listed. */
export const PHONE_TRIAGE_TRIGGERS_MAX = 50

/** Read-only stop uncertainty; project is its folder name, never a local path. */
export interface PhoneUnconfirmedStop extends Omit<TriggerUnconfirmedStop, 'project'> {
  readonly project: string
}

export interface PhoneTriageList {
  /** Newest first, across every project on this desk, at most `limit` (default 50, at most 100). */
  readonly rows: readonly PhoneTriageRow[]
  /** Separate from ordinary triage; absent on older desks. */
  readonly unconfirmedStops?: readonly PhoneUnconfirmedStop[]
  readonly unconfirmedStopsMore?: number
  /** The armed mention triggers on this desk, by project then id; empty when none is armed. Absent from an older desk. */
  readonly triggers?: readonly PhoneTriageTrigger[]
}

/**
 * The reminders a paired phone shows, as `workspace/read` hands them over in `work.reminders`: each one the Lead set
 * through the host, with its own id (`remind-N`), its text, whom it is for (`person` or the Lead's own `lead`
 * check-back), the work item it belongs to, when it is due, and its state. `set` has not fired: show it with its due
 * time and a Cancel that calls `lead/reminder/cancel` with its id (tier `run`); a `lead` one is the Lead's own check-back,
 * which quiet hours and autonomy hold, so mark it as one. `fired` has reached its time: show it as fired with `firedAt`, and `delivery: 'said'` once the Lead's message about it
 * is written. A `fired` or `cancelled` one (listed for a day, the cancelled with its reason) can be cleared: a Clear that
 * calls `lead/reminder/clear` with its id (tier `run`) takes it off the board and out of the Lead's cards for good, and
 * a `set` one answers that it must be cancelled instead. Left out when there are none.
 */
export type PhoneLeadReminder = import('./lead-work.js').LeadReminder

/**
 * The Lead's live step as the phone draws it. The phone reads it from the `lead` topic, which carries the Lead window
 * projection as the desktop reads it: `activity.step` is the step in plain words (thinking, the desk call in flight or
 * the last one, or writing the reply), the same words the desktop's live line shows. Absent on older desks, where the
 * phone keeps naming the step from `activity.method`.
 */
export type PhoneLeadActivity = NonNullable<import('./lead.js').LeadWindowProjection['activity']>

/**
 * A change to the Lead's own settings that the Lead proposed and the person decides, as `workspace/read` hands it over in
 * `work.autonomy.proposals` (newest first; refreshed when the desk publishes `lead/autonomy/changed`). The Lead has no
 * method that applies one: only the person's Apply does, from the desktop or the phone, through `lead/settings/decide`
 * (tier `answer`) with `{ id, decision: 'apply' | 'decline' }`, which answers with the whole autonomy view.
 *
 * What the phone must render for each `pending` one, under the first Lead reply whose revision is after `afterSeq` (else
 * under the latest reply), as the desktop does:
 * - what it changes: for `change.kind === 'autonomy'`, the kind's title and `from → to` in the words Settings uses
 *   (Off, Observe, Act); for `rules`, the line in `change.add`, or, without one, the section's whole new words
 *   (`change.text`), with the section's title as a chip;
 * - when it takes effect: a mode at once, for what the Lead does without being asked; a rule section at the Lead's next
 *   epoch, never in the middle of a turn;
 * - an "Asked again" chip when `askedAgainAt` is set (the same card, moved under the newer reply; the id is unchanged);
 * - Apply and No, nothing else. A refusal (`lead-rules-stale`: the person's words, or the shipped default under them,
 *   changed since the proposal; `lead-proposal-decided`: answered on another surface) is shown as the desk's sentence,
 *   and the card leaves.
 * - When `deskOnly` is set, Apply is the desk's: a section's whole new words, or a line the phone's scrub changed (so
 *   the phone could not show what Apply would write). Decide by `deskOnly`, never by whether `add` is present. The phone
 *   link names the phone on `lead/settings/decide`, and the desk refuses a phone's Apply on such a card with
 *   `lead-proposal-desk-only` and a sentence saying to apply it at the desk. Show No, and say the words are applied at
 *   the desk instead of offering Apply; the card stays.
 * - The words arrive scrubbed like the work board's (paths, addresses and key-shaped strings replaced), with `deskOnly`
 *   set, in the snapshot and in every answer that carries the autonomy view (`lead/autonomy/read`, `lead/autonomy/set`,
 *   `lead/settings/decide`); draw them as plain text, never as markup.
 * `applied`, `declined` and `stale` ones need no card; `history` is what the Lead reads to say what happened, never shown
 * as controls.
 */
export type PhoneLeadSettingsProposal = import('./lead-autonomy.js').LeadSettingsProposal

/**
 * Each stop of a work item's attempts, oldest first, as `work.items[].stops` carries them: `by: 'person'` when the person
 * stopped the chat (the desktop's Stop, the rail's Work menu, or the phone's own `workspace/stop`), `lead` when the Lead
 * did, left out when the desk did not see who. The phone says "You stopped it" on a stopped item whose `stoppedBy` is
 * `person`, and may count the attempts ("Stopped 2 times, by you each time"). Once an item has stopped twice, the desk
 * refuses the Lead's next attempt until the person has answered, so a phone needs no control of its own for that. Only
 * the person's stops (and ones the desk did not see) count toward the two; the Lead's own stops do not.
 */
export type PhoneLeadWorkStop = import('./lead-work.js').LeadWorkStop

// ---------------------------------------------------------------- what a browser is told of the work

/**
 * One row of the work as a paired browser reads it. Built by naming what goes in: nothing else of a work item reaches
 * a browser, whatever a later change adds to the phone's.
 */
export interface BrowserWorkItem {
  readonly id: string
  readonly kind: 'session' | 'team'
  readonly title: string
  readonly project?: string
  readonly archived?: boolean
  readonly phase: PhoneWorkPhase
  readonly line: string
  readonly updatedAt: number
  /** A Team's display labels and latest Run. Older desks may omit this or either part. */
  readonly team?: {
    /** Up to eight distinct agent labels, in seat order, even before a Run. Absent on older desks. */
    readonly agents?: readonly { readonly name: string; readonly brand?: string }[]
    readonly run?: {
      readonly id: string
      readonly state: PhoneRunState
      readonly needs: number
      /** Recorded progress in Flow order, as on a phone. Absent on older desks. */
      readonly path?: readonly PhoneRunPathStep[]
    }
  }
}

/**
 * The work as a paired browser reads it: the desk's name and its rows. Not the phone's snapshot, which also carries
 * usage, the Lead's board, autonomy and memory, models, agents and plugin jobs. It answers a browser's `workspace/read`
 * and is what its `workspace` event carries.
 */
export interface BrowserWorkSnapshot {
  readonly deskName: string
  readonly items: readonly BrowserWorkItem[]
}

/** One thing a Run waits on its person for, as a browser reads it: what it is, without the ids an answer would take. */
export interface BrowserRunNeed {
  readonly kind: PhoneRunNeed['kind']
  readonly title: string
  /** What is asked, on an approval or a question. Never on what waits at the desk, whose words are the desk's own. */
  readonly detail?: string
  readonly risk?: 'low' | 'high'
}

/**
 * A Team's latest Flow run as a paired browser reads it (its `workspace/team/run/read`). Built by naming what goes
 * in, as the rows are: the phone's page without the name of whoever started or stopped the Run, without the desk's own
 * sentences for why it stopped or stalled (they can name accounts), and without each need's `session` and `request`, which
 * only the answer calls take and a browser can never make. A field added to the phone's page
 * later reaches no browser unless it is added here.
 */
export interface BrowserTeamRun {
  readonly run: string
  readonly team: string
  readonly flow: { readonly name: string }
  readonly startedBy: PhoneTeamRun['startedBy']
  readonly startedAt?: number
  readonly endedAt?: number
  readonly state: PhoneRunState
  readonly stoppedBy?: PhoneRunStopper
  readonly needs: readonly BrowserRunNeed[]
  /** Bounded display data for the whole Flow, shared with phones. Absent on older desks. */
  readonly plan?: PhoneRunPlan
  readonly steps: readonly PhoneRunStep[]
  readonly subject: PhoneTeamRun['subject']
  readonly checks: readonly PhoneRunCheck[]
  readonly reviews: readonly PhoneRunReview[]
  readonly landing: PhoneTeamRun['landing']
  readonly landedInPlace?: PhoneTeamRun['landedInPlace']
}

// ---------------------------------------------------------------- the phone's door: a saved Flow as a Team run

/**
 * Why the desk will not list, preview or start a Flow for a phone, as a code the phone acts on. It rides a result
 * beside `problem`, the sentence to show. A device without the tier never reaches the host: the link answers it with
 * its own error, `tierNotGranted`.
 */
export type PhoneStartRefusal =
  /** The person's switch in Settings › Mobile is off. */
  | 'off'
  /** No single open project has that name now. */
  | 'projectGone'
  /** No saved Flow has that id in the project now. */
  | 'flowGone'
  /** The saved text is not the revision the phone named: list and preview again. */
  | 'flowChanged'
  /** A phone cannot start this Flow: the old format, an error in the file, or an input a phone cannot fill. */
  | 'notStartable'
  /** A seat cannot be opened on this desk now; `problem` names it. */
  | 'agentUnavailable'
  /** No live preview for this key and these exact inputs (never taken, expired, or the inputs differ): preview again. */
  | 'previewGone'
  /**
   * The key already started, failed to start, or is still starting a Run: ask `workspace/team/receipt`, which says
   * which. Only a receipt of `failed` frees the person to start again, under a new key.
   */
  | 'keyUsed'
  /** Today's starts from phones are used. */
  | 'limitReached'
  /** Anything else; `problem` says what the desk said. */
  | 'failed'
export const PHONE_START_REFUSALS = ['off', 'projectGone', 'flowGone', 'flowChanged', 'notStartable', 'agentUnavailable', 'previewGone', 'keyUsed', 'limitReached', 'failed'] as const satisfies readonly PhoneStartRefusal[]

/** The most starts a day phones can be allowed, and what a desk allows until the person says otherwise. */
export const PHONE_DAILY_STARTS_MAX = 50
export const PHONE_DAILY_STARTS_DEFAULT = 10
/** A start's key: a UUID fits. The phone makes one per draft and sends it with the preview and the start. */
export const PHONE_START_KEY = /^[A-Za-z0-9._:-]{8,64}$/
/** The longest goal a Flow start carries, as the window's own start holds it. */
export const PHONE_FLOW_GOAL_CHARS = 2000

/**
 * Why the desk would not do one of a phone's later actions (docs/phone-actions.md): adding to a turn, stopping a task,
 * running a check again. As a start's refusal, it arrives as a result beside `problem`, the sentence to show.
 */
export type PhoneActRefusal =
  /** No turn is running in this session now. */
  | 'notRunning'
  /** This agent cannot take words while it works. */
  | 'cannotSteer'
  /** The Lead is managing this conversation. */
  | 'leadHolds'
  /** The waiting reply was changed since it was shown: nothing was sent and nothing was removed. */
  | 'replyChanged'
  /** The task under that id is not the one that was listed. */
  | 'taskChanged'
  /** This agent cannot stop that task. */
  | 'cannotStop'
  /** This Team's Run has no check by that name. */
  | 'noCheck'
  /** The check is running, or the desk says it is not waiting to be run again; `problem` says which. */
  | 'checkBusy'
  /** The check's command cannot be shown whole on a phone. */
  | 'commandHidden'
  /** No live look under this key, or the checkout moved since. */
  | 'previewGone'
  /** This key was already used, or what it did is not settled: look before sending again. */
  | 'keyUsed'
  /** Anything else; `problem` says what the desk said. */
  | 'failed'

export interface PhoneActProblem { readonly problem: string; readonly code: PhoneActRefusal }

/** Words added to a running turn: joined it, or refused with nothing sent. */
export type PhoneSteerResult = { readonly state: 'added' } | PhoneActProblem

/** One background task of a session, as a phone lists it: named, never with its output. */
export interface PhoneTask {
  readonly id: string
  /** Names this task as listed here, so a stop cannot reach another task that later took the id. */
  readonly token: string
  readonly label: string
  readonly kind: 'command' | 'agent' | 'server' | 'job' | 'other'
  readonly state: 'running' | 'completed' | 'failed' | 'stopped'
  readonly command?: string
  readonly startedAt?: number
  readonly endedAt?: number
  readonly summary?: string
  readonly canStop: boolean
}
export interface PhoneTasksResult { readonly tasks: readonly PhoneTask[]; readonly more: number }
export type PhoneTaskStopResult = { readonly state: 'stopped' | 'gone' } | PhoneActProblem

/** One finding of a review, cut to the fields a remote client may read. */
export interface PhoneFinding {
  /** A short id the desk makes from the ledger's own (`f-` and 16 hex characters): the same at every read. */
  readonly id: string
  readonly title: string
  readonly body: string
  readonly category: 'ordinary' | 'regression' | 'security'
  readonly blocking: boolean
  readonly state: 'open' | 'repaired' | 'withdrawn'
  readonly confirmed: boolean
  readonly round: number
  readonly waits?: true
  readonly file?: string
  readonly line?: number
  readonly problem?: string
}
export interface PhoneFindingsResult {
  readonly run: string | null
  readonly open: number | null
  readonly blocking: number | null
  /** A review round is still out: its findings stay unseen until it closes, and the list is empty. */
  readonly sealed: boolean
  /** The read to which a decision on these waiting findings must be bound. */
  readonly stamp?: string
  readonly findings: readonly PhoneFinding[]
  readonly more: number
  readonly problem?: string
}

export type PhoneFindingsDecision = { readonly state: 'decided' } | PhoneActProblem

/** What running a check again would do, shown before it is done. */
export type PhoneCheckPreview =
  | { readonly key: string; readonly check: string; readonly command: string; readonly commit: string; readonly timeout: number; readonly expiresAt: number }
  | ({ readonly key: string } & PhoneActProblem)
export type PhoneCheckRetryResult =
  | { readonly key: string; readonly state: 'started'; readonly run: string }
  | ({ readonly key: string } & PhoneActProblem)

/**
 * Whether a paired phone may start a saved Flow on this desk, and how many starts phones have had today. Host-owned,
 * set only from the window (Settings › Mobile): no phone method reads or changes it. Off until the person turns it on.
 */
export interface PhoneStartsView {
  readonly version: 1
  readonly revision: number
  readonly mayStart: boolean
  readonly dailyStarts: number
  /** The local day `started` counts, as `YYYY-MM-DD`. */
  readonly day: string
  readonly started: number
  readonly remaining: number
}

/** One agent role of a Flow, as a phone lists it. `agent` only in a preview: the list weighs no seat. */
export interface PhoneFlowSeat {
  /** The role's id in the Flow. */
  readonly role: string
  /** `writer` may edit; `reviewer` only reads; `other` is anything else (a role that may publish or merge). */
  readonly kind: 'writer' | 'reviewer' | 'other'
  /** The Flow declares this role independent of a role that writes. */
  readonly independent?: true
  /** The ceiling the Flow gives the role. */
  readonly grant?: 'read' | 'edit' | 'publish' | 'merge'
  /** The agent that would be seated, as the snapshot labels agents. */
  readonly agent?: PhoneAgentLabel
}

/** A saved Flow a phone can start in one project. */
export interface PhoneFlowChoice {
  /** The catalogue id. */
  readonly id: string
  /** Twelve hex characters: a digest of the saved text. Any edit changes it. */
  readonly revision: string
  readonly name: string
  readonly summary?: string
  readonly seats: readonly PhoneFlowSeat[]
  /** The names of the Flow's command checks, in the file's order. */
  readonly checks: readonly string[]
  /** The names of its person steps (a merge decision, an acceptance): these wait at the desk. */
  readonly person: readonly string[]
}

/** A refusal the person can act on, beside whatever identifies the call (`key`, or `id: ''` for a start). */
export interface PhoneStartRefused {
  readonly problem: string
  readonly code: PhoneStartRefusal
}

export type PhoneFlowsResult =
  | {
    readonly flows: readonly PhoneFlowChoice[]
    /** Only for a phone, and only when some saved Flows cannot start there. */
    readonly atComputer?: readonly { readonly name: string; readonly why: string }[]
  }
  | ({ readonly flows: readonly never[] } & PhoneStartRefused)

/** What starting this Flow now would do, spending nothing. The desk holds the token that redeems it, never the phone. */
export interface PhoneFlowPreview {
  readonly key: string
  /** Epoch milliseconds; ten minutes after the preview. */
  readonly expiresAt: number
  /** The desk's name, as `deskName` in the snapshot. */
  readonly machine: string
  readonly project: string
  /** The goal as the Run will carry it. */
  readonly goal: string
  readonly flow: { readonly id: string; readonly revision: string; readonly name: string }
  readonly seats: readonly PhoneFlowSeat[]
  /** Each command exactly as it will run. */
  readonly checks: readonly { readonly name: string; readonly command: string }[]
  readonly person: readonly string[]
  /** The Flow's own loop limit. */
  readonly budget: { readonly rounds: number; readonly withoutProgress: number }
  /** Today's phone starts left, this one not yet counted. */
  readonly startsLeft: number
  /** What the person agrees to, one sentence each. */
  readonly notes: readonly string[]
}

export type PhoneFlowPreviewResult = PhoneFlowPreview | ({ readonly key: string } & PhoneStartRefused)

/** What became of a key: for a start whose answer never arrived. */
export interface PhoneStartReceipt {
  readonly state: 'unknown' | 'previewed' | 'starting' | 'started' | 'failed'
  readonly id?: string
  readonly run?: string
  readonly problem?: string
  readonly code?: PhoneStartRefusal
}

export type PhoneRunState = 'running' | 'needs-you' | 'checks-failed' | 'changes-requested' | 'ready' | 'stopped' | 'done'

/**
 * One step's recorded progress in the order the Flow declares its steps, as the desk's Teams board reads it. `waiting`
 * is a step that waits for the person: a question, a card its seat blocked by hand with a reason, or waiting replies that
 * were held. `blocked` is one that waits for evidence or stands in a stalled Run.
 */
export interface PhoneRunPathStep {
  readonly name: string
  readonly state: 'done' | 'working' | 'waiting' | 'blocked' | 'stopped' | 'future'
}

/** The Flow's labels and named routes, with indexes into `steps`. */
export interface PhoneRunPlan {
  readonly steps: readonly {
    readonly name: string
    readonly kind: PhoneRunStep['kind']
    /** Seat count, sent only above one. */
    readonly count?: number
  }[]
  readonly links: readonly {
    readonly from: number
    readonly to: number
    readonly word?: string
  }[]
  readonly start: number
}

export interface PhoneTeamRunLight {
  /** The Run ID. */
  readonly id: string
  readonly state: PhoneRunState
  /** How many things wait on the person. */
  readonly needs: number
  /** Up to 40 step labels and states, shared with browsers. Absent on older desks. */
  readonly path?: readonly PhoneRunPathStep[]
  readonly fromPhone?: true
}

/** One thing a Run waits on its person for. `desk`: a decision a phone cannot take today. */
export interface PhoneRunNeed {
  readonly kind: 'approval' | 'question' | 'desk'
  readonly title: string
  readonly detail?: string
  /** The seat's conversation, `"<agent>:<session>"`: what the thread and the answer calls take. */
  readonly session?: string
  /** The id `workspace/approval/decide` (an approval) or `workspace/question/answer` (a question) takes. */
  readonly request?: string
  /** An approval, as a push says it: `high` is read in the thread before it is answered. */
  readonly risk?: 'low' | 'high'
}

/** One round the Run opened. Future steps are described in the optional plan. */
export interface PhoneRunStep {
  /** Index in the plan, sent to phones and browsers when the plan is available. Absent on older desks. */
  readonly at?: number
  readonly n: number
  readonly role: string
  /** The recorded card title for an agent or person step, when the round has one. */
  readonly title?: string
  /** The conversation of a single-seat agent round, when the phone may read it. */
  readonly session?: string
  readonly kind: 'agent' | 'check' | 'person' | 'host'
  readonly state: 'running' | 'waiting' | 'done' | 'stopped'
  /** The word the step answered with, once it has. */
  readonly outcome?: string
  readonly agent?: PhoneAgentLabel
}

/** A check of the Flow and the latest result the desk recorded for it. */
export interface PhoneRunCheck {
  readonly name: string
  readonly command: string
  /**
   * `passed`: exit 0, not timed out, on a clean checkout the desk proved stayed on one commit, and that commit is the
   * Run's subject. A result for another commit is `stale`; any other result for the subject is `failed`.
   */
  readonly state: 'not-run' | 'running' | 'passed' | 'failed' | 'stale'
  readonly exit: number | null
  readonly timedOut?: true
  /** The Flow's own word for this result. */
  readonly outcome?: string
  readonly commit: string | null
  readonly at?: number
}

/** The latest review each reviewing seat recorded, with the commit it read. */
export interface PhoneRunReview {
  readonly role: string
  readonly reviewer: PhoneAgentLabel
  readonly independent: boolean
  /** The recorded word, as the Flow names it. */
  readonly verdict: string
  readonly approves: boolean
  readonly commit: string
  readonly at: number
  /** It read a commit that is not the Run's subject. */
  readonly stale: boolean
}

export type PhoneRunStopper = 'person' | 'assistant' | 'lead' | 'desk'

/**
 * A Team's latest Flow run as a phone reads it. Every state here is derived by the host from what it recorded: a
 * check's exit status and commit, a review's verdict and commit, the head of the writing seat's checkout. Never from
 * a transcript.
 */
export interface PhoneTeamRun {
  readonly run: string
  readonly team: string
  readonly flow: { readonly name: string }
  /** `other`: a command line, an MCP client, an assistant, a trigger or the Lead. */
  readonly startedBy: 'phone' | 'desk' | 'other'
  readonly startedByName?: string
  readonly startedAt?: number
  readonly endedAt?: number
  readonly state: PhoneRunState
  readonly reason?: string
  /**
   * Why a Run that stands still does, in the window's words, on one line or a few. A Run that is moving, is ready or
   * done, was stopped by its person, or waits for what `needs` already says has none. Absent on older desks.
   */
  readonly why?: string
  /**
   * `workspace/team/stop` stops this Run for the device that asks: it is going or stalled, and the device may run
   * things here. Absent on older desks.
   */
  readonly canStop?: true
  /**
   * The device that asks may start this Run's Flow on its task again now, and `again` is what to start: what
   * `workspace/team/flows` and `workspace/team/preview` take. It is a new Team, looked at before it starts like any
   * other start; this one stays as it is. Only for a Run that stands still or ended short of its end. Absent when the
   * Flow was changed or taken away, when a device cannot start it, when the Run was given more than a task, and on older desks.
   */
  readonly canRunAgain?: true
  readonly again?: { readonly project: string; readonly flow: string; readonly task: string }
  /** Which round it is in and how many it may take, counted as the window counts them. Absent before the first, where no limit is on record, and on older desks. */
  readonly round?: { readonly now: number; readonly of: number }
  /**
   * Who stopped it, for a Run that was stopped: the person, at the window, a command line or a phone; an assistant
   * working at the desk; the Lead; or the desk itself. Absent for a Run that is going or ended any other way.
   */
  readonly stoppedBy?: PhoneRunStopper
  /** What that assistant calls itself. */
  readonly stoppedByName?: string
  readonly needs: readonly PhoneRunNeed[]
  /** The same recorded progress as the row. Absent on older desks. */
  readonly path?: readonly PhoneRunPathStep[]
  /** The declared steps and links, also sent to browsers. Absent on older desks or over 40 steps or 120 links. */
  readonly plan?: PhoneRunPlan
  readonly steps: readonly PhoneRunStep[]
  /** The commit the Run's change is on now. Null before a writer commits, while uncommitted work remains, or with several candidates. */
  readonly subject: { readonly commit: string | null; readonly branch?: string; readonly candidates: number }
  readonly checks: readonly PhoneRunCheck[]
  readonly reviews: readonly PhoneRunReview[]
  readonly landing: 'not-ready' | 'waiting-for-you' | 'landed'
  /** With `landed`: the change was made on the branch it belongs on, so the person approved it there and nothing was merged. */
  readonly landedInPlace?: true
}

/**
 * The values a phone may set on one of a session's permission controls: only ever as careful as now, or more.
 *
 * A control qualifies only when it is a select of the composer's Permissions slot (`_permissions`) whose adapter
 * ranks its values (`carefulOrder`, most careful first), that is not disabled, asks no confirmation, is not planning
 * (leaving Plan lets the agent act) and whose current value is ranked. Within it a phone may pick the current value
 * or one ranked before it that is not disabled and carries no `risk`. Two more refusals keep a narrowing from
 * widening what runs: none while another Permissions control holds a choice that answers in the person's place
 * (`risk: 'elevated'`, such as a reviewer agent: asking more would put more to it), and none on any control with a
 * boolean Permissions switch turned on. Null when the control offers a phone nothing.
 */
export const phonePermissionValues = (options: readonly ConfigOption[], option: ConfigOption): readonly string[] | null => {
  if (option.type !== 'select' || option.category !== '_permissions' || option.disabled || option.confirm || !option.carefulOrder) return null
  if (option.collaboration && option.currentValue === option.collaboration.planValue) return null
  const order = option.carefulOrder
  const at = order.indexOf(option.currentValue)
  if (at < 0 || !option.choices.some(choice => choice.value === option.currentValue)) return null
  const answeredElsewhere = options.some(other => other !== option && other.category === '_permissions' && (other.type === 'boolean'
    ? other.currentValue === true
    : other.choices.find(choice => choice.value === other.currentValue)?.risk === 'elevated'))
  if (answeredElsewhere) return null
  return order.slice(0, at + 1).filter(value => {
    if (value === option.collaboration?.planValue) return false
    if (value === option.currentValue) return true
    const choice = option.choices.find(one => one.value === value)
    return !!choice && !choice.disabled && !choice.risk
  })
}

/** The same bounded JPEG envelope applies in both directions. */
export const validPhonePhotos = (images: readonly string[]): boolean =>
  images.length > 0 && images.length <= 4 && images.reduce((n, data) => n + data.length, 0) <= 560_000 &&
  images.every(data => data.length % 4 === 0 && /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(data))
