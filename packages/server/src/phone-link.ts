import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { join } from 'node:path'
import {
  leadDisplayName, parseClientMessage, wireCodeOf, type HarnessDeskAccountStatus, type HostMethodName, type HostParams, type HostResult, type LeadAutonomyView, type PhoneLinkState,
  type PhoneAlertsReport, type PhonePairing, type PhoneRelayState, type PhoneTier, type WireNotification,
} from '@harnessdesk/protocol'
import { kindOf, PhoneCallError, PhoneLinkService, RelayLink, type AccountOffer, type Device, type PhonePolicy } from '@harnessdesk/phone-link'
import { ASSISTANT_SURFACE, assistantDesk, assistantError, assistantParams, assistantResult } from './assistant-device.js'
import { browserParams, browserResult } from './browser-device.js'
import { BROWSER_DESK_SURFACE, browserDeskResult, browserMayDecide, browserRefusal, browserRefusalWords, browserSurface, DECIDE_AT_DESK, readsConversations } from './browser-desk.js'
import type { PhoneInvite, PhonePushStatus, RelayAccess, SealedPhonePush } from './harnessdesk-account.js'
import type { Host } from './host.js'
import type { Logger } from './log.js'
import { phoneReach, PhonePushSender, type PhoneAnswer, type PhoneChatEnding, type PushNoticeRequest } from './phone-push.js'
import type { PhoneDone } from './phone-done.js'
import { PhoneCardsFeed } from './phone-cards.js'
import type { PhoneScreenLink } from './phone-screen.js'
import { phoneAutonomy, phoneConsent, phoneConsentCall, phoneInbox, phoneWorkBoard, phoneWorkCard, WorkspaceFeed } from './phone-work.js'
import { folderName, scrub } from './phone-redact.js'
import { LEAD_AGENT_REFUSAL_TEXT, phoneAlertsOf } from '@harnessdesk/protocol'
import type { Approval, LeadCard, LeadProject, LeadSchedule, LeadWindowProjection, LeadWorkBoard, LeadWorkCard, LeadWorkProved, PhoneTeamRun } from '@harnessdesk/protocol'
import { phoneTeamRunLight } from './phone-team-run.js'
import { readSavedFile, savedRecord, writeHomeFile } from './home-file.js'

/** What the wire methods under `phone/` reach: the window decides, the service obeys. */
export interface PhoneLinkControl {
  state(): PhoneLinkState
  /**
   * A new pairing code, for a phone unless `kind` says a browser or an assistant. Theirs is made only while this
   * computer is signed in and Reachable from your phone is on, since neither has a way in but the account's relay.
   */
  pairing(kind?: import('@harnessdesk/protocol').PhoneDeviceKind): Promise<PhonePairing>
  allow(id: string, tiers?: readonly PhoneTier[]): PhoneLinkState
  deny(id: string): PhoneLinkState
  revoke(device: string): Promise<PhoneLinkState>
  /** A paired phone's or assistant's tiers, from the window: how Use apps grants or takes back `screen`. Refused for a browser. */
  setTiers(device: string, tiers: readonly PhoneTier[]): Promise<PhoneLinkState>
  /** One of a browser's switches, turned against what is kept and not what a window had read. */
  turnTier(device: string, tier: 'run' | 'answer', on: boolean): Promise<PhoneLinkState>
  /** The person agreed to today's words for a browser let in under older ones: it may read, and no more until they turn that on. */
  agree(device: string): Promise<PhoneLinkState>
  /**
   * Whether a notification can reach this paired phone while its app is closed, and why not (`phone/alerts/read`).
   * `report` is what the phone says of itself; it is kept, in memory, for the phone's row in Settings › Mobile.
   */
  alerts(device: string, report?: PhoneAlertsReport): Promise<import('@harnessdesk/protocol').PhoneAlerts>
  /**
   * A plugin's note (`PhoneNotes`), told to open phones as `notes` and pushed to each phone that can get a push and is
   * not in `mutedOn`. Null: the notes changed another way (a plugin went, a mute moved), and open phones read again.
   */
  notes(note: import('@harnessdesk/protocol').PhoneCardNote | null, mutedOn: ReadonlySet<string>): void
  onChange(listener: () => void): () => void
  /** Something the phone's snapshot carries moved with no desk event to say so (the switch that lets a phone start a Flow): build it again. */
  refresh(): void
  /** What this computer's apps on a phone reach through the link: the phone, its media lane, the `screen` topic. */
  readonly screen: PhoneScreenLink
  /** What signing agents in from a phone reaches: whether that phone still may, and the `signIns` topic. */
  readonly signIns: import('./phone-signin.js').PhoneSignInLink
}

/**
 * What a paired phone may ask this desk for, and hear from it. The Lead is the phone's job: read the thread, write
 * to it, stop and resume it, and decide a card. Beside it the phone may read three projections of the work (sessions,
 * Teams, spend), inspect a redacted conversation and control ordinary sessions with the desk's existing authority.
 *
 * The `workspace/…` names are the ones the phone ships with: the same work as one snapshot, a conversation, and the
 * session controls and approval answers. They share a prefix with the window's folder and file methods; the window's
 * `workspace/recent`, `workspace/readFile` and the rest stay `notOnPhoneSurface`.
 */
export const PHONE_POLICY: PhonePolicy = {
  methods: {
    'lead/thread/read': 'read',
    'lead/settings/read': 'read',
    // Exact repeat/card JSON and method results: packages/phone-link/lead.md.
    'lead/schedule/read': 'read',
    // How full the Lead's conversation is and the checkpoints that replaced its earlier part: facts, never a control.
    'lead/context/read': 'read',
    // The same as one figure (percent, tokens, last summary time), the one the Lead itself reads.
    'lead/context/use': 'read',
    // The inbox the desktop's bell lists: what waits on the person and the kept notices.
    'lead/inbox/read': 'read',
    'consent/pending/read': 'read',
    'consent/pending/answer': 'answer',
    // What changed while this phone was away, and what became of each question; dismissing marks this phone's copy only.
    'lead/presence/read': 'read',
    'lead/presence/dismiss': 'read',
    'lead/brief/read': 'read',
    // The table of what the Lead does unasked, with the rule words in force: read here, switches below.
    'lead/autonomy/read': 'read',
    // The work itself, read-only and redacted: projections written for the phone, never the desk's own records.
    'phone/sessions/list': 'read',
    'phone/teams/list': 'read',
    'phone/dashboard/read': 'read',
    // Content search over the conversations this phone lists: the host's transcript search, projected and redacted
    // like a thread. Never the runtimes' own history search of sessions the phone does not list.
    'phone/sessions/search': 'read',
    'workspace/read': 'read',
    'workspace/sessions/list': 'read',
    'workspace/team/start': 'run',
    // The phone's door to a saved Flow (docs/phone-team.md). Listing what can start is a read; looking at one start
    // and making it are Run. What became of a key the phone itself sent is a read of its own request.
    'workspace/team/flows': 'read',
    'workspace/team/preview': 'run',
    'workspace/team/receipt': 'read',
    // A Team's Run and its change are reads, as a session's are; stopping a Run is Run, as stopping a session is.
    'workspace/team/run/read': 'read',
    'workspace/team/changes': 'read',
    'workspace/team/stop': 'run',
    'workspace/session/start': 'run',
    // What the agent being picked for a new session offers. It starts that agent, so it is Run, as the start itself is.
    'workspace/agent/models': 'run',
    'workspace/session/send': 'run',
    'workspace/session/continueInCopy': 'run',
    // One of a session's permission controls, never to a risky choice: the desk keeps those (`PhoneWork.sessionOption`).
    'workspace/session/option': 'run',
    // Its model and effort. What the agent may do without asking never grows by it (`CarefulChanges`).
    'workspace/session/model': 'run',
    'workspace/stop': 'run',
    // Continue or discard the replies waiting in a session's queue: Run, as sending one is.
    'workspace/session/queue': 'run',
    'workspace/session/rename': 'run',
    'workspace/session/archive': 'run',
    'workspace/session/pin': 'run',
    // There is no destructive lane: run is the same tier as wrapping a Team and its worktrees.
    'workspace/session/delete': 'run',
    'workspace/session/changes': 'read',
    'workspace/thread/photos': 'read',
    'workspace/thread/read': 'read',
    'workspace/session/opened': 'read',
    // A phone's later actions on what it is already shown (docs/phone-actions.md). A read is Read; whatever makes an
    // agent or a process do something is Run. Unread is the opposite of opened, at its tier.
    'workspace/session/unread': 'read',
    'workspace/session/steer': 'run',
    'workspace/session/tasks': 'read',
    'workspace/session/task/stop': 'run',
    'workspace/team/findings': 'read',
    'workspace/team/findings/decide': 'run',
    'workspace/team/check/preview': 'run',
    'workspace/team/check/retry': 'run',
    // Words for the worker the Lead has running: a message to an agent, as a reply to the Lead is.
    'lead/steer': 'run',
    'workspace/approval/decide': 'answer',
    'workspace/question/answer': 'answer',
    // Only a Team whose Lead result the person accepted, and only when nothing on it needs a choice. Run, as stop is:
    // wrapping closes seats, archives the Team's conversations and removes its clean worktrees.
    'workspace/team/wrap': 'run',
    // The person's Done or Drop on a Lead work item: it closes the record, never a chat, Team or pull request.
    'lead/work/close': 'run',
    // What is done, line by line: the desk's own look, and the person's word. Approving a command stays at the computer.
    'lead/work/check': 'run',
    'lead/work/judge': 'run',
    'lead/thread/send': 'run',
    'lead/stop': 'run',
    'lead/resume': 'run',
    'lead/repeat/control': 'run',
    'lead/card/decide': 'answer',
    'lead/action/perform': 'answer',
    'lead/approval/revoke': 'answer',
    'lead/budget/raise': 'answer',
    // The money limit alone, as narrow as a raise: `lead/settings/update`, which also writes policy and keys, stays off the phone.
    'lead/spendLimit/set': 'answer',
    // One switch of the autonomy table; rules and deadlines are written on the desk.
    'lead/autonomy/set': 'answer',
    // Mention triage, read only: switching a trigger to act or evaluating a request again is the desk's.
    'phone/triage/list': 'read',
    // The Lead's memory: the lists, and of its changes only Keep or No on a proposal and Forget of one entry
    // (`phoneActionRefusal`). Forget all, Undo, Add, Edit, Move and the auto-keep switch are the desk's; the Lead's own
    // propose and search stay off the phone.
    'lead/memory/view': 'read',
    'lead/memory/change': 'answer',
    // A reminder listed on the work board: the phone cancels a set one and clears a fired or cancelled one, as the
    // window does. Setting one is the Lead's.
    'lead/reminder/cancel': 'run',
    'lead/reminder/clear': 'run',
    // Apply or No on the Lead's own proposal card: it applies exactly the change the card shows, as the window's does.
    // Writing rules or modes freely stays on the desk.
    'lead/settings/decide': 'answer',
    // This computer's apps on the phone (docs/phone-screen.md). Whether the desk offers it is readable by any phone; the
    // rest needs `screen`, which is never a default tier and is granted per phone at the desk.
    'screen/state': 'read',
    'screen/windows': 'screen',
    'screen/apps': 'screen',
    'screen/icons': 'screen',
    'screen/start': 'screen',
    'screen/viewport': 'screen',
    'screen/input': 'screen',
    'screen/keyframe': 'screen',
    'screen/stats': 'screen',
    'screen/stop': 'screen',
    // Disconnect on the phone: it removes itself from this desk, and only itself (the link names the caller).
    'phone/unpair': 'read',
    // Whether a notification can reach this phone while its app is closed: a fact about the phone that asks.
    'phone/alerts/read': 'read',
    // Plugins' cards (docs/phone-cards.md). Reading them, their media included, is read; a press runs one of the
    // plugin's commands; answering the question a declared step brings is an answer.
    'phone/cards/list': 'read',
    'phone/cards/read': 'read',
    'phone/cards/media': 'read',
    'phone/cards/press': 'run',
    'phone/cards/answer': 'answer',
    // Plugins' notes, and muting one on the phone that asks: what this phone is told, so read.
    'phone/cards/notes': 'read',
    'phone/cards/mute': 'read',
    // Signing this computer's agents in (docs/phone-sign-in.md). It changes whose account the work is billed to and who
    // can read it, for everyone who uses this computer, and nothing else a phone may do does that. So it is a tier of
    // its own that no phone has by default, reading included: which agents want a sign-in is nobody else's to know.
    'phone/signin/list': 'signIn',
    'phone/signin/start': 'signIn',
    'phone/signin/code': 'signIn',
    'phone/signin/cancel': 'signIn',
  },
  // `screenState` carries no state, only that `screen/state` may read differently now (a desk switch, a grant, a lock,
  // or a phone's own Use apps): read-tier, so a phone not yet allowed hears the change that allows it.
  // `thread` carries no words either, only which conversation moved (`{ v: 1, id }`), so a phone showing it reads it again.
  // `alerts` carries nothing either (`{ v: 1 }`): whether this computer can alert a phone with its app closed may read
  // differently now (the account, Reachable, a link, a phone's own report), so a phone asks `phone/alerts/read` again.
  // `cards` names only the plugins whose cards changed (`{ v: 1, plugins }`), at most once a second; a phone reads them.
  // `notes` carries nothing (`{ v: 1 }`): a plugin sent a note, or one went, or a mute moved; a phone reads its own.
  // `signIns` carries nothing (`{ v: 1 }`), least of all a page or a code: `phone/signin/list` reads differently now.
  topics: { lead: 'read', workspace: 'read', notices: 'read', presence: 'read', screen: 'screen', screenState: 'read', thread: 'read', alerts: 'read', cards: 'read', notes: 'read', signIns: 'signIn' },
  // A phone the person allows can answer a card, which is what a phone is for; the window can narrow it later.
  defaultTiers: ['read', 'run', 'answer'],
}

export interface PhoneLinkOptions {
  /** Host lifecycle admission; a failed transition cannot leave a paired session with authority. */
  readonly available?: () => boolean
  /** Whether the Lead is on as the link starts: the link tells connected phones when that changes. */
  readonly leadOn?: () => boolean
  readonly home: string
  /** 0 picks a free port. */
  readonly port?: number
  readonly host?: string
  readonly name?: string | (() => string)
  readonly includeLoopback?: boolean
  /** How long changes to the work are gathered before one snapshot goes to the phones that are listening. */
  readonly workspaceDelayMs?: number
  /** The least time between two `thread` events for one conversation. */
  readonly threadIntervalMs?: number
  /** For tests: the least time between two `cards` events. */
  readonly cardsIntervalMs?: number
  /**
   * Whether a phone can read this conversation (one of the person's own, as `workspace/thread/read` admits). A
   * `thread` event is published only for those; with no answer given, for none.
   */
  readonly threadVisible?: (runtime: string, sessionId: string) => boolean
  /** How careful an answer to a session's request must be, for a push about it (`PhoneWork.pushRisk`). */
  readonly approvalRisk?: (runtime: string, sessionId: string, approval: Approval) => 'low' | 'high'
  readonly done?: PhoneDone
  /** The desk's HarnessDesk account. With it, phones away from this network reach the desk through the relay. */
  readonly account?: PhoneRelayAccount
  /** For tests. */
  readonly relay?: { readonly heartbeatMs?: number; readonly random?: () => number; readonly maxBackoffMs?: number; readonly now?: () => number }
  /** For tests: how long changes are gathered before the Inbox is read for pushes. */
  readonly pushDelayMs?: number
  /** How long an answer's push waits for a connected device to say it shows the answer. */
  readonly pushLookMs?: number
  /** Whether answers of the person's own chats are pushed to their phones; without it they are. */
  readonly chatAlerts?: () => boolean
  /** For tests: the clock the account reads are spaced by (a reconnect's ten minutes, an event's minute), and the timers that hold one back. */
  readonly now?: () => number
  readonly setTimer?: (fn: () => void, ms: number) => unknown
  readonly clearTimer?: (timer: unknown) => void
}

/** The part of the HarnessDesk account the phone link uses. The desk key stays inside it. */
export interface PhoneRelayAccount {
  status(): Promise<HarnessDeskAccountStatus>
  onChange(listener: (status: HarnessDeskAccountStatus) => void): () => void
  relayAccess(fresh: boolean): Promise<RelayAccess>
  /** `kind`: said for a browser's or an assistant's invite, so the account links it as one. A phone's invite is asked as it always was. */
  createPhoneInvite(kind?: 'browser' | 'assistant'): Promise<PhoneInvite>
  unlinkPhone(deviceId: string): Promise<HarnessDeskAccountStatus>
  /** One sealed push for a phone the account linked; the account service carries it and can read none of it. */
  sendPush(push: SealedPhonePush): Promise<PhonePushStatus>
  /**
   * Reads the account again for the phones it links here. Nothing reads it on a timer, so the phone link asks when
   * something says the list may have moved; asks made together share one read.
   */
  refreshPhones?(): Promise<unknown>
}

export interface RunningPhoneLink {
  readonly service: PhoneLinkService
  readonly control: PhoneLinkControl
  /** The request a push's notification was about, while it waits (`PhonePushSender.noticeRequest`); null otherwise. */
  noticeRequest(pushId: string): PushNoticeRequest | null
  queueAnswer(answer: PhoneAnswer): void
  chatEnded(ending: PhoneChatEnding): void
  /** Somebody is looking at this conversation in a window of this desk. */
  looked(deep: PhoneAnswer['deep'], usedAt?: number): void
  /** One conversation goes on in another, with another agent: who wrote last goes along. */
  handedOn(from: PhoneAnswer['deep'], to: PhoneAnswer['deep']): void
  /** `mobile-off`: the person switched Mobile off here, which a phone on this network is told as it is dropped. */
  close(reason?: import('@harnessdesk/phone-link').PhoneLinkCloseReason): Promise<void>
}

/**
 * What may have changed the phone's snapshot: a session or Team starting, finishing, being renamed or removed, an
 * approval asked or answered, its waiting replies held, released or cleared (a held queue is something that needs the
 * person). Token and cost updates are left out on purpose: they arrive many times a second.
 */
const WORKSPACE_EVENTS = new Set([
  'session/started', 'session/status', 'session/title', 'session/closed', 'turn/started', 'turn/completed',
  'approval/requested', 'approval/resolved', 'session/queue',
])
/**
 * What moves inside a conversation without moving the snapshot: a step starting or ending, a command printing, an
 * answer being written, the plan, the turn's diff. None of these rebuilt anything for a phone, so one reading a
 * working conversation saw it stand still between the turn's start and its end (or its next approval). A model or a
 * permission changed at the desk is one of them too, since the open conversation shows both. They say only
 * that the conversation moved, at most once per `threadIntervalMs` for each: the phone that has it open reads it again.
 */
const THREAD_EVENTS = new Set(['item/started', 'item/delta', 'item/completed', 'turn/plan', 'turn/diff', 'turn/connection', 'session/queue', 'session/options'])
const THREAD_INTERVAL_MS = 1000
export const changesPhoneUsage = (event: WireNotification): boolean =>
  event.method === 'usage/updated' || event.method === 'usage/removed' ||
  (event.method === 'event' && event.params.event.type === 'account/changed') ||
  (event.method === 'usage/scanProgress' && !event.params.progress.running && event.params.progress.finishedAt !== null)

const WORKSPACE_METHODS = new Set(['consent/pending/changed', 'goal/changed', 'team/changed', 'session/removed', 'seat/activity', 'lead/work/changed', 'lead/memory/changed', 'lead/autonomy/changed', 'worktree/mergeAsked'])
/** What may change what waits on the person, so the push sender reads the Inbox again: the workspace's own, and the Lead's. */
const PUSH_METHODS = new Set([...WORKSPACE_METHODS, 'lead/changed', 'lead/presence/changed', 'session/indexChanged', 'lead/chats/controlChanged'])

/**
 * The methods whose receipts and marks name the device that made them, and the one that lets a phone do less:
 * `lead/settings/decide` refuses a phone's Apply of a section's whole new words, which are read in full at the desk.
 */
const PHONE_DEVICE_METHODS = new Set([
  'consent/pending/answer',
  // A refusal's reason is a message of its own, asked about under the device that sends it.
  'workspace/approval/decide',
  'lead/presence/read', 'lead/presence/dismiss', 'lead/thread/send', 'lead/settings/decide',
  // The screen session belongs to the phone that started it, so every screen call says which phone is asking.
  // Disconnect names the phone that asks, so a phone can never remove another.
  'phone/unpair', 'phone/alerts/read',
  // A phone reads its own notes and mutes a plugin for itself only.
  'phone/cards/notes', 'phone/cards/mute',
  // A saved Flow is started by a phone the link proved, under that phone's own key: the origin is never the phone's word.
  // Listing them names the device too: whether an assistant may start one is its own permission.
  'workspace/team/flows', 'workspace/team/start', 'workspace/team/preview', 'workspace/team/receipt', 'workspace/team/stop',
  // A Run's page says what the device that asks may do to it.
  'workspace/team/run/read',
  // A once-only action is remembered under the key of the phone the link proved, never one the phone names.
  'workspace/session/steer', 'workspace/team/check/preview', 'workspace/team/check/retry', 'workspace/team/findings/decide', 'lead/steer',
  // A sign-in belongs to the phone that started it.
  // A start and a message are remembered under a key too, when the device sends one.
  'workspace/session/start', 'workspace/session/send', 'workspace/session/continueInCopy',
  // Releasing a waiting reply sends it, so what the asking device may do is looked at.
  'workspace/session/queue',
  // Asked again right before the change whether the browser may still start work.
  'workspace/session/model',
  'phone/signin/list', 'phone/signin/start', 'phone/signin/code', 'phone/signin/cancel',
  'screen/state', 'screen/windows', 'screen/apps', 'screen/icons', 'screen/start', 'screen/viewport', 'screen/input', 'screen/keyframe', 'screen/stats', 'screen/stop',
])
/** Methods about the asking phone itself: the link names it as `phone`, over anything the phone sent. */
const PHONE_OWN_METHODS = new Set(['phone/unpair', 'phone/alerts/read', 'phone/cards/notes', 'phone/cards/mute', 'workspace/team/flows', 'workspace/team/start', 'workspace/team/preview', 'workspace/team/receipt', 'workspace/team/stop', 'workspace/team/run/read',
  'workspace/session/steer', 'workspace/session/start', 'workspace/session/send', 'workspace/session/continueInCopy', 'workspace/session/queue', 'workspace/session/model', 'workspace/approval/decide', 'workspace/team/check/preview', 'workspace/team/check/retry', 'workspace/team/findings/decide', 'lead/steer',
  'phone/signin/list', 'phone/signin/start', 'phone/signin/code', 'phone/signin/cancel'])
const phoneDeviceRef = (device: Device) => ({
  id: `phone:${device.id.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 48)}`,
  label: device.name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim().slice(0, 40) || 'Phone',
})

/** A project as a phone is sent it: the same id, and the folder's name where the desk's own record has its path. */
const phoneProject = <P extends { readonly path: string } | null | undefined>(project: P): P => project ? { ...project, path: folderName(project.path) ?? 'Project' } : project
const phoneContract = <C extends { readonly project: LeadProject } | null | undefined>(contract: C): C => contract ? { ...contract, project: phoneProject(contract.project) } : contract
/** The Lead's timetable as a phone is sent it: each task's project by its name, in the task and in the contract the person approved for it. */
export const phoneSchedule = (schedule: LeadSchedule): LeadSchedule => ({
  ...schedule,
  tasks: schedule.tasks.map(task => ({
    ...task,
    ...(task.project === undefined ? {} : { project: folderName(task.project) ?? 'Project' }),
    ...(task.approved ? { approved: { ...task.approved, contract: phoneContract(task.approved.contract) } } : {}),
  })),
})
const phoneLeadCard = (card: LeadCard): LeadCard => card.type === 'plan' ? { ...card, contract: phoneContract(card.contract) } : card
/**
 * The Lead's window as a phone is sent it: its project by name wherever the thread carries it, which is the thread
 * itself, the contract in force and every plan card, waiting or answered. A worker's request and a saved approval keep
 * the file or folder they are about: that is what the person says yes to.
 */
const phoneWindow = (view: LeadWindowProjection): LeadWindowProjection => {
  const { recordedStepInFlight: _desktopOnly, waiting: _waiting, ...phone } = view, { thread } = view
  return !thread ? phone : { ...phone, thread: { ...thread, project: phoneProject(thread.project),
    ...(thread.contract === undefined ? {} : { contract: phoneContract(thread.contract) }),
    ...(thread.cards && { cards: thread.cards.map(phoneLeadCard) }),
    ...(thread.decisions && { decisions: thread.decisions.map(one => ({ ...one, card: phoneLeadCard(one.card) })) }) } }
}
const phoneWorkProved = (proved: LeadWorkProved): LeadWorkProved => ({ ...proved, card: phoneWorkCard(proved.card), ...(proved.problem === undefined ? {} : { problem: scrub(proved.problem, 300) }) })

/** Every host method whose answer is, or can be, one of `T`. */
type Answering<T> = { [M in HostMethodName]: Extract<HostResult<M>, T> extends never ? never : M }[HostMethodName]
const answers = <T>(as: (result: T) => T, methods: Record<Answering<T>, true>): [string, (result: never) => unknown][] => Object.keys(methods).map(method => [method, as])
/**
 * What a phone receives in place of a method's own answer. The desk's record names a project by its folder's path and
 * holds the Lead's own words; a phone is sent the folder's name, and those words scrubbed, the same as in the workspace
 * snapshot (a proposal it can only decline also carries `deskOnly`). Each list holds every method with such an answer,
 * phone-reachable or not, so a new one cannot reach the phone raw by being left out: the compiler asks for it here.
 */
const PHONE_RESULTS = new Map<string, (result: never) => unknown>([
  ...answers<LeadAutonomyView>(phoneAutonomy, { 'lead/autonomy/read': true, 'lead/autonomy/set': true, 'lead/deadline/set': true, 'lead/settings/decide': true }),
  ...answers<LeadWindowProjection>(phoneWindow, { 'lead/thread/read': true, 'lead/thread/waiting': true, 'lead/settings/read': true, 'lead/settings/update': true, 'lead/card/decide': true, 'lead/action/perform': true, 'lead/approval/revoke': true, 'lead/stop': true, 'lead/resume': true, 'lead/steer': true, 'lead/budget/raise': true, 'lead/spendLimit/set': true }),
  ...answers<LeadSchedule>(phoneSchedule, { 'lead/schedule/read': true, 'lead/schedule/update': true, 'lead/repeat/control': true }),
  ...answers<LeadWorkBoard>(phoneWorkBoard, { 'lead/work/list': true, 'lead/work/close': true, 'lead/reminder/cancel': true, 'lead/reminder/clear': true }),
  ...answers<LeadWorkCard>(phoneWorkCard, { 'lead/work/read': true, 'lead/work/note': true, 'lead/work/judge': true }),
  ...answers<LeadWorkProved>(phoneWorkProved, { 'lead/work/check': true, 'lead/work/approve': true }),
  // Not an answer but the event that carries the same window.
  ['lead/changed', phoneWindow],
])
/** A host answer as the phone may have it. */
export const phoneResult = (method: string, result: unknown, answerable?: ReadonlySet<string>): unknown => {
  if (method === 'lead/inbox/read') return phoneInbox(result as HostResult<'lead/inbox/read'>, answerable)
  const as = PHONE_RESULTS.get(method)
  return as && result && typeof result === 'object' ? as(result as never) : result
}

/** The memory changes a phone may make: answer a proposal, or forget one entry. */
const PHONE_MEMORY_ACTIONS = new Set(['keep', 'dismiss', 'forget'])
/**
 * Narrower than a method's tier: a method the phone may call, with an action it may not take. The refusal is the
 * sentence the phone shows; null lets the call through.
 */
export const phoneActionRefusal = (method: string, params: unknown): string | null => {
  if (method !== 'lead/memory/change') return null
  const action = params && typeof params === 'object' && !Array.isArray(params) ? (params as { action?: unknown }).action : undefined
  return typeof action === 'string' && PHONE_MEMORY_ACTIONS.has(action) ? null
    : 'From a phone you can keep or decline a proposed note, or forget one entry; make other memory changes at the desk.'
}

/** The Lead keeps one Inbox row even when the card or request beneath it changes. */
const leadPushNeeds = (window: LeadWindowProjection): string[] => {
  const thread = window.thread
  if (!thread) return []
  const ids = (thread.cards ?? []).filter(card => card.type === 'plan' || card.type === 'permission-change' ||
    card.type === 'budget-change' || card.type === 'branch-ownership' || card.type === 'waiting' ||
    (card.type === 'result' && card.outcome === 'reviewed')).map(card => `card:${card.id}:${card.revision}`)
  const cardIds = new Set((thread.cards ?? []).map(card => card.id))
  for (const action of window.personActions ?? []) if (!cardIds.has(action.id)) ids.push(`action:${action.id}`)
  if (ids.length) return ids
  const lastPrompt = thread.messages?.findLast(message => message.role === 'user')
  return [JSON.stringify([thread.budget?.logicalGoalId ?? thread.id, window.stageReason, window.failure?.at, lastPrompt?.id])]
}

/** The conversation a phone's request writes the person's words into; one it starts has its id only once it is made. */
const writesTo = (method: string, params: unknown): PhoneAnswer['deep'] | null => method === 'lead/thread/send' ? 'lead'
  : method === 'workspace/session/send' || method === 'workspace/session/steer' ? `chat:${(params as { readonly id: string }).id}` : null

/** Starts the LAN listener against a running host and hands the window its controls. */
export async function startPhoneLink(host: Pick<Host, 'call' | 'addBroadcaster' | 'attachPhoneLink' | 'assistantProjects'> & Partial<Pick<Host, 'accountNames' | 'earlierAnswer'>>, logger: Logger, options: PhoneLinkOptions): Promise<RunningPhoneLink> {
  const log = logger.child('phone-link')
  let closed = false
  const controls = new Set<Promise<unknown>>()
  const admitted = () => {
    if (closed || options.available?.() === false) throw Object.assign(new Error('phone-link-unavailable'), { wireCode: 'phone-link-unavailable' })
  }
  const controlWork = <T>(operation: () => Promise<T>): Promise<T> => {
    admitted()
    const work = Promise.resolve().then(operation)
    controls.add(work)
    void work.finally(() => controls.delete(work)).catch(() => {})
    return work
  }
  /** What the device may do at this moment: a switch can have been turned since its call arrived, and one that is gone, or was paired again since, may do nothing. */
  const grantsNow = (device: Device): readonly PhoneTier[] => service.devices().find(one => one.id === device.id && one.createdAt === device.createdAt)?.tiers ?? []
  const call = async (method: string, params: unknown, device: Device): Promise<unknown> => {
    if (closed || options.available?.() === false) throw new PhoneCallError('phone-link-unavailable', 'Mobile is unavailable until feature settings are repaired.')
    let parsed
    // An assistant's call is made anew from what its table names, before the link says who is asking.
    const assistant = kindOf(device) === 'assistant'
    if (assistant) params = assistantParams(method, params)
    const browser = kindOf(device) === 'browser', desk = browser && readsConversations(device)
    const refusal = phoneActionRefusal(method, params) ?? (desk ? browserRefusal(method, params, grantsNow(device)) : null)
    if (refusal) throw new PhoneCallError('notOnPhoneSurface', refusal)
    // Who is asking is what the link proved, never what the phone's request says about itself, and a request that
    // leaves its params out says it all the same: these methods never run without the phone's own name.
    if (PHONE_DEVICE_METHODS.has(method)) {
      if (params !== undefined && params !== null && (typeof params !== 'object' || Array.isArray(params)))
        throw new PhoneCallError(method.startsWith('screen/') ? 'badInput' : 'badRequest', 'The request is not valid.')
      // Removing a phone goes by the id the desk holds, never the shown one, which is cleaned and cut to fit.
      if (method === 'consent/pending/answer') {
        // Consent accepts only the person's choice on the wire. Attach
        // authenticated attribution after both validation and tier checks.
        const { device: _claimed, ...choice } = (params ?? {}) as Record<string, unknown>
        params = choice
      } else params = { ...(params ?? {}), device: phoneDeviceRef(device), ...(PHONE_OWN_METHODS.has(method) ? { phone: device.id } : {}) }
    }
    // Words wait only where the list of them is shown, which is no device but the computer.
    if (method === 'lead/thread/send') { const { queue: _waits, ...said } = params as Record<string, unknown>; params = said }
    // A browser asks with what its table allows and no more: an option that makes the desk work for a part of the
    // answer a browser is never sent is not passed on.
    if (browser) params = browserParams(method, params)
    try { parsed = parseClientMessage({ id: 0, method, params: params ?? {} }) } catch (error) {
      // The screen's contract names its own refusal, and never echoes what was sent: input can carry a password.
      if (method.startsWith('screen/')) throw new PhoneCallError('badInput', 'The request is not valid.')
      if (assistant) throw assistantError('badRequest')
      // A pasted sign-in code is in these params, so what was wrong with them is not said.
      if (method.startsWith('phone/signin/')) throw new PhoneCallError('badRequest', 'The request is not valid.')
      throw new PhoneCallError('badRequest', error instanceof Error ? error.message : String(error))
    }
    // What shows that somebody looks at an answer here. The app reads its Inbox only while it is in front, and says it
    // opened a conversation only while that is on its screen; a browser says the second alike.
    if (!assistant && method === 'workspace/session/opened') push?.looked(`chat:${(parsed.params as { readonly id: string }).id}`)
    if (kindOf(device) === 'phone' && (method === 'lead/inbox/read' || method === 'workspace/session/opened' ||
      method === 'lead/presence/read' && (parsed.params as { readonly active?: boolean }).active === true)) push?.inFront(device.id)
    // The record says what a browser did here, by the browser: a start and a stop also carry its name on their Run.
    if (desk && BROWSER_DESK_SURFACE.methods[method] !== 'read') log.info('browser action', { device: device.id, method })
    try {
      if (browser && method === 'lead/card/decide') {
        // Decided only where the page was offered it, by the reading the page is given. The browser is asked about
        // again after that read: what it may do can have been taken back meanwhile.
        const offered = browserMayDecide(await host.call('lead/thread/read', {}), parsed.params)
        if (!offered) throw new PhoneCallError('notOnPhoneSurface', DECIDE_AT_DESK)
        if (!grantsNow(device).includes('answer')) throw new PhoneCallError('tierNotGranted', 'This browser was not allowed to do that.')
      }
      if (method === 'consent/pending/read' || method === 'consent/pending/answer') {
        const settled = await phoneConsentCall({
          read: run => host.call('consent/pending/read', run === undefined ? {} : { run }),
          answer: choice => {
            // The step was read first, and the browser's Answer can have been turned off meanwhile.
            if (browser && !grantsNow(device).includes('answer')) throw new PhoneCallError('tierNotGranted', 'This browser was not allowed to do that.')
            return host.call('consent/pending/answer', { ...choice, device: phoneDeviceRef(device) })
          },
        }, device.tiers, method, parsed.params)
        return desk ? browserDeskResult(method, settled, grantsNow(device), host.accountNames?.()) : settled
      }
      const at = kindOf(device) === 'phone' ? writesTo(method, parsed.params) : null
      if (at) push?.wrote(at, device.id)
      const answer = await host.call(parsed.method as HostMethodName, parsed.params as never)
      if (kindOf(device) === 'phone' && (method === 'workspace/session/start' || method === 'workspace/session/continueInCopy'))
        push?.wrote(`chat:${(answer as { readonly id: string }).id}`, device.id)
      // A Flow step's question is pointed at the desk only when this phone cannot answer it: it may not answer at all,
      // or the question does not reach it whole. The pending questions say which; if they cannot be read, all are.
      let answerable: ReadonlySet<string> | undefined
      if (method === 'lead/inbox/read' && device.tiers.includes('answer') && (answer as HostResult<'lead/inbox/read'>).items.some(item => item.kind === 'consent')) {
        answerable = await host.call('consent/pending/read', {}).then(rows => new Set(rows.filter(row => !phoneConsent(row).deskOnly).map(row => row.id)), () => undefined)
      }
      const result = phoneResult(method, answer, answerable)
      // An assistant's answer is made of the few things the person agreed may be read on the way, and nothing else.
      // Which Teams the person wrapped is read after the rows, so one wrapped meanwhile is left out too.
      if (assistant) return assistantResult(method, result, device.tiers,
        method === 'workspace/read' ? assistantDesk(await host.call('goal/list', {}), host.assistantProjects()) : undefined)
      // An open page reads its Run again by itself. What it finds, the list's row is made to say too.
      if (method === 'workspace/team/run/read') feed.pageRead((parsed.params as { readonly id: string }).id, phoneTeamRunLight(result as PhoneTeamRun))
      // A browser's answer is cut by name from what a phone would be sent: it never holds the phone's snapshot.
      // With what it may do now and not when it asked, or a slow read would tell the page a switch is still on.
      return desk ? browserDeskResult(method, result, grantsNow(device), host.accountNames?.()) : browser ? browserResult(method, result) : result
    } catch (error) {
      if (error instanceof PhoneCallError) throw assistant ? assistantError(error.code) : browser ? new PhoneCallError(error.code, browserRefusalWords(error.message, host.accountNames?.() ?? [])) : error
      // The log names the code the phone is sent: an error with no wire code of its own goes out as `methodFailed`, and
      // logging the bare read as null said the phone got no code at all.
      const code = wireCodeOf(error) ?? 'methodFailed'
      log.info('phone request failed', { device: device.id, method, code })
      if (assistant) throw assistantError(code)
      // A phone from before agents ran the Lead has no words for these codes; it shows the sentence it is sent.
      const said = Object.hasOwn(LEAD_AGENT_REFUSAL_TEXT, code) ? LEAD_AGENT_REFUSAL_TEXT[code]! : error instanceof Error ? error.message : String(error)
      throw new PhoneCallError(code, browser ? browserRefusalWords(said, host.accountNames?.() ?? []) : said)
    }
  }
  /**
   * What a request came to that this device sent while Start work was on, when it asks again with the key after it went
   * off. Who asks is the device the link proved, whatever the request says. A phone and a browser that reads
   * conversations are told; an assistant is not, whose requests are kept elsewhere. A request the call would not take
   * is not looked for. The answer is cut for a browser as that call's always is.
   */
  const earlier = async (method: string, params: unknown, device: Device): Promise<{ readonly answer: unknown } | null> => {
    const kind = kindOf(device)
    if (closed || options.available?.() === false || !host.earlierAnswer) return null
    if (kind !== 'phone' && !(kind === 'browser' && readsConversations(device))) return null
    let asked: unknown
    try { asked = parseClientMessage({ id: 0, method, params: params ?? {} }).params } catch { return null }
    const came = await host.earlierAnswer(device.id, device.createdAt, method, asked)
    return came && kind === 'browser' ? { answer: browserDeskResult(method, came.answer, grantsNow(device), host.accountNames?.()) } : came
  }
  const service = await PhoneLinkService.start({
    dir: join(options.home, 'phone-link'), policy: PHONE_POLICY, surfaces: { browser: browserSurface, assistant: ASSISTANT_SURFACE }, call, earlier, port: options.port, host: options.host,
    name: options.name ?? hostname(), includeLoopback: options.includeLoopback, now: options.now,
    log: (message, fields) => log.info(message, fields),
  })
  const feed = new WorkspaceFeed({
    build: () => host.call('workspace/read', {}),
    publish: snapshot => service.publish('workspace', snapshot),
    listening: () => service.listening('workspace'),
    delayMs: options.workspaceDelayMs,
    onError: error => log.info('workspace snapshot failed', { error: error instanceof Error ? error.name : 'error' }),
  })
  // Which plugins' cards changed: a plugin starting, stopping, going or showing a panel anew. The list is read again
  // when the second is up, and only the plugins whose cards differ are named.
  const cards = new PhoneCardsFeed({
    build: () => host.call('phone/cards/list', {}),
    publish: plugins => service.publish('cards', { v: 1, plugins }),
    listening: () => service.listening('cards'),
    ...(options.cardsIntervalMs === undefined ? {} : { intervalMs: options.cardsIntervalMs }),
    onError: error => log.info('phone cards read failed', { error: error instanceof Error ? error.name : 'error' }),
  })
  const account = options.account
  const now = options.now ?? Date.now
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms).unref())
  const clearTimer = options.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>))
  /** A reconnect read held back to the end of the ten minutes after the last one (`RECONNECT_READ_MS`). */
  let laterRead: unknown
  const dropLaterRead = () => {
    if (laterRead === undefined) return
    clearTimer(laterRead)
    laterRead = undefined
  }
  /** When `readAccount` last read the account, and a read held to the end of the minute after it (`EVENT_READ_MS`). */
  let readAt = Number.NEGATIVE_INFINITY
  let eventRead: unknown
  const dropEventRead = () => {
    if (eventRead === undefined) return
    clearTimer(eventRead)
    eventRead = undefined
  }
  /**
   * Reads the account's list of phones again because something says it may have moved. Nothing reads it on a timer:
   * each read wakes the account's database, which otherwise sleeps (docs/decisions.md, "The desk reads its account
   * when something happened").
   */
  const readAccount = (why: string): void => {
    // Whatever asked for this read, it finds what a read held back for later would have found.
    dropLaterRead()
    dropEventRead()
    if (closed || !account?.refreshPhones) return
    readAt = now()
    void readLinks().catch(error => log.info('account read failed', { why, error: error instanceof Error ? error.name : 'error' }))
  }
  /**
   * `readAccount` for something the relay or the account service said: a phone's link revoked, this desk refused, a
   * push refused. However often that is said, these reads are at least a minute apart, so a relay that keeps saying
   * it cannot keep the account's database awake. What is said inside the minute is read once when it ends, so the last
   * of it is never lost; any read before then finds it, and that held read is dropped.
   */
  const readForEvent = (why: string): void => {
    if (closed) return
    // Never more than the minute, so a clock set back cannot hold the read for longer.
    const wait = Math.min(EVENT_READ_MS, readAt + EVENT_READ_MS - now())
    if (wait <= 0) return readAccount(why)
    if (eventRead === undefined) eventRead = setTimer(() => { eventRead = undefined; readAccount(why) }, wait)
  }
  // Account-linked phones can hear what newly needs the person, when a Team finishes, and answers to phone messages.
  const push = account ? new PhonePushSender({
    // A push is sealed for a phone only: a browser and an assistant take no notifications, and are sent none.
    account, devices: () => service.devices().filter(device => kindOf(device) === 'phone'),
    inbox: async () => phoneInbox(await host.call('lead/inbox/read', {})),
    leadName: async () => leadDisplayName((await host.call('lead/thread/read', {})).settings?.name ?? 'dex'),
    connected: () => service.devices().some(device => kindOf(device) !== 'assistant' && service.routeOf(device.id) !== null),
    ...(options.chatAlerts ? { chats: options.chatAlerts } : {}),
    leadNeeds: async () => leadPushNeeds(await host.call('lead/thread/read', {})),
    log: (message, fields) => log.info(message, fields),
    ...(options.done ? { done: options.done } : {}),
    ...(options.approvalRisk ? { approvalRisk: options.approvalRisk } : {}),
    ...(options.pushDelayMs === undefined ? {} : { delayMs: options.pushDelayMs }),
    ...(options.pushLookMs === undefined ? {} : { lookMs: options.pushLookMs }),
    // The account refused a push because the phone is not linked to this desk: its list here is out of date.
    onUnlinked: () => readForEvent('push refused'),
    // The account refused this desk's own session for a push: a read finds whether it was signed out elsewhere.
    onDeskRefused: () => readForEvent('push refused this desk'),
  }) : null
  // What a phone's `screen/state` turns on, as last heard from the window; a change to it is what `screenState` reports.
  let screenKey: string | undefined
  let leadOn = options.leadOn?.() ?? null
  // The Lead's record moving is announced on `lead`, but turning the Lead on or off moves no record, so a phone that
  // last heard the Lead was off stopped asking and kept showing it off. Each switch is said once, with no new polling:
  // on, with the Lead itself, read once here; off, as a presence change, which a phone answers by asking, being told
  // the Lead is off, and reading the Lead's own words for why. An off Lead has no projection to send on `lead`.
  const leadSwitched = (on: boolean) => {
    feed.poke()
    if (!on) { service.publish('presence', { v: 1 }); return }
    void host.call('lead/thread/read', {} as never).then(
      view => { if (!closed && leadOn === true) service.publish('lead', phoneResult('lead/thread/read', view)) },
      () => { /* A read refused here leaves the phone to the Lead's next `lead/changed`, as before. */ })
  }
  // One `thread` event at once, then at most one per interval while the conversation keeps moving; the last change
  // of a burst is always said, so the phone's final read is never older than what happened.
  const threadInterval = options.threadIntervalMs ?? THREAD_INTERVAL_MS
  const threadMoves = new Map<string, { timer: ReturnType<typeof setTimeout>; again: boolean; readonly visible: boolean }>()
  /**
   * A conversation moved. Whether a phone can open it is asked once per interval, when its entry is made: output
   * arrives many times a second, and every later event inside the interval only marks the entry. A conversation the
   * phone cannot open keeps a silent entry for the interval, so it is not asked about again either.
   */
  const threadMoved = (runtime: string, sessionId: string): void => {
    if (!service.listening('thread')) return
    const id = `${runtime}:${sessionId}`
    const held = threadMoves.get(id)
    if (held) { held.again = true; return }
    // Only a conversation the phone can open is named: nothing is said of a Team's seat or the desk's own helpers.
    const visible = options.threadVisible?.(runtime, sessionId) === true
    if (visible) service.publish('thread', { v: 1, id })
    const arm = (): ReturnType<typeof setTimeout> => {
      const timer = setTimeout(() => {
        const entry = threadMoves.get(id)
        if (!entry) return
        if (!entry.visible || !entry.again || !service.listening('thread')) { threadMoves.delete(id); return }
        entry.again = false
        service.publish('thread', { v: 1, id })
        entry.timer = arm()
      }, threadInterval)
      timer.unref?.()
      return timer
    }
    threadMoves.set(id, { timer: arm(), again: false, visible })
  }
  const detach = host.addBroadcaster((notification: WireNotification) => {
    // A plugin starting, stopping, going or changing its grant moves its cards, and whether its jobs are Live Activity
    // rows, which the workspace snapshot carries; the feed publishes only when the snapshot differs.
    if (notification.method === 'extension') { cards.poke(); feed.poke() }
    // A plugin job started, moved or ended: the Live Activity's rows are in the workspace snapshot.
    if (notification.method === 'jobs/changed') feed.poke()
    if (notification.method === 'consent/pending/changed') service.publish('presence', { v: 1 })
    // A turn's card has something new to say: a phone with the conversation open reads it again.
    if (notification.method === 'session/turnCommitted') threadMoved(notification.params.runtime, notification.params.sessionId)
    if (notification.method === 'event' && THREAD_EVENTS.has(notification.params.event.type)) {
      const event = notification.params.event as { readonly sessionId?: unknown }
      if (typeof event.sessionId === 'string') threadMoved(notification.params.runtime, event.sessionId)
    }
    // A conversation whose saved history cannot be read is sent as a whole, and so is one that was joined again.
    if (notification.method === 'event' && notification.params.event.type === 'session/started') threadMoved(notification.params.runtime, notification.params.event.session.id)
    if (push) {
      if (notification.method === 'event') push.noteEvent(notification.params.runtime, notification.params.event)
      if (PUSH_METHODS.has(notification.method) || (notification.method === 'event' && WORKSPACE_EVENTS.has(notification.params.event.type)) ||
        (options.done && notification.method === 'flow/execution-changed' && notification.params.execution.state === 'settled') ||
        (notification.method === 'session/cache-invalidated' && options.done?.watching(notification.params.runtime, notification.params.sessionId))) push.poke()
    }
    // A Lead change can move a Team row too (its step, `canWrap`, `relayed`, who started it) without any Team event,
    // so the workspace is rebuilt as well; the feed publishes only when the snapshot differs.
    if (notification.method === 'lead/changed') { service.publish('lead', phoneResult('lead/changed', notification.params)); feed.poke() }
    // The morning brief is one push, already capped for the phone; it carries words and a pointer, nothing else.
    else if (notification.method === 'lead/presence/changed') {
      const notice = notification.params.notice
      // Presence moved (an ask was answered or expired, a brief arrived): a phone that is open re-reads it. No text rides along.
      service.publish('presence', { v: 1 })
      if (notice) service.publish('notices', { v: 1, id: notice.digest.slice(0, 64), ts: Math.floor(Date.now() / 1000), kind: 'message', title: notice.phone.title, body: notice.phone.body, deep: 'lead' })
    }
    // Session pages extend beyond the metadata snapshot's bounded session portion. Every index change invalidates
    // them, even when that snapshot is byte-for-byte identical.
    else if (notification.method === 'session/indexChanged' || notification.method === 'lead/chats/controlChanged') feed.poke(true)
    else if (notification.method === 'app/features/changed') {
      const on = notification.params.lead && !notification.params.problem
      if (on !== leadOn) { leadOn = on; leadSwitched(on) }
    }
    // The window's own state carries window titles and the session; a phone is told only that what decides whether it
    // may use the apps moved (the switch, a system grant, the lock, the macOS check), so it reads `screen/state` again.
    // A session or window change alone says nothing new to a phone's Apps page and publishes nothing.
    else if (notification.method === 'screen/changed') {
      const { enabled, available, reason, permissions } = notification.params
      const key = JSON.stringify([enabled, available, reason ?? null, permissions.screenRecording, permissions.accessibility])
      if (key !== screenKey) { screenKey = key; service.publish('screenState', { v: 1 }) }
    }
    // A runtime's description moving can change whether an agent may start (`agents[].unavailable`): no models, say.
    else if (changesPhoneUsage(notification) || WORKSPACE_METHODS.has(notification.method) || notification.method === 'runtime/infoChanged' ||
      (notification.method === 'event' && WORKSPACE_EVENTS.has(notification.params.event.type))) feed.poke()
  })
  const listeners = new Set<() => void>()
  const changed = () => {
    for (const listener of listeners) {
      try { listener() } catch (error) { log.info('phone link listener failed', { error: error instanceof Error ? error.name : 'error' }) }
    }
  }
  let relayState: PhoneRelayState = 'off'
  // When the account was last read because the relay came back, or when the relay was turned on, which comes with a read
  // of the account (Mobile on, a sign-in, Reachable from your phone turned on: `HarnessDeskAccount.setReachable`).
  // Reconnect reads are spaced from it.
  let reconnectReadAt = now()
  // When the relay was last turned on, and whether it has connected since.
  let relayStartedAt = now()
  let relayConnected = false
  const readReconnected = () => {
    reconnectReadAt = now()
    readAccount('relay reconnected')
  }
  const unlinks = account ? await UnlinkOutbox.open(join(options.home, 'phone-link', 'relay-unlinks.json'), account, log) : null
  const relay = account ? new RelayLink({
    credentials: fresh => account.relayAccess(fresh),
    attach: (conn, dev, transport) => service.attachRelay(conn, dev, transport),
    onState: next => {
      relayState = next
      if (next === 'connected') {
        void unlinks!.flush()
        // Back after a drop (the computer slept, the network moved), or a first connect that took a while: what the
        // account did while nothing was listening, such as unlink a phone that was not connected, is read. A first
        // connect soon after the relay was turned on needs nothing, since turning it on followed a read.
        const returning = relayConnected || now() - relayStartedAt > FIRST_CONNECT_MS
        relayConnected = true
        if (returning) {
          // At most one read in ten minutes however often the socket returns: a return inside them is read when they
          // end, once for all the returns, unless something else has read the account by then.
          // Never more than the ten minutes, so a clock set back (a sync, a wake) cannot hold the read for hours.
          const wait = Math.min(RECONNECT_READ_MS, reconnectReadAt + RECONNECT_READ_MS - now())
          if (wait <= 0) readReconnected()
          else if (laterRead === undefined) laterRead = setTimer(() => { laterRead = undefined; if (reachable) readReconnected() }, wait)
        }
      }
      // The relay refused this desk: the account may have signed it out elsewhere, which a read finds and follows here.
      if (next === 'refused') readForEvent('relay refused')
      changed()
    },
    // The account unlinked a phone, connected or not. A phone the list no longer names is already known here: this
    // desk unlinked it itself, or a read since has dropped it.
    onPhoneRevoked: dev => {
      // A browser and an assistant have no way in but their account link, so when the account ends that link the row
      // here goes too. A phone keeps its pairing on this network, as before.
      dropLinked(device => device.id === dev, 'its account link ended')
      if (!service.devices().some(device => device.id === dev)) noteEndedUnlisted(dev)
      if (accountStatus?.status === 'signedIn' && !accountStatus.phones.some(phone => phone.deviceId === dev)) return
      readForEvent('phone unlinked')
    },
    log: (message, fields) => log.info(message, fields),
    ...options.relay,
  }) : null
  // The relay runs while the desk is signed in and Reachable from your phone is on. It starts on the change to that,
  // not on every status: a desk another copy replaced, or the account refused, stays stopped until the person acts.
  let reachable = false
  // The account as last heard, for each phone's row in Settings › Mobile; null until it is first read.
  let accountStatus: HarnessDeskAccountStatus | null = null
  // What each paired phone last said of itself with `phone/alerts/read`, in memory only: a restart forgets it until
  // the phone asks again, and its row says no more than the desk's own facts allow until then.
  const reports = new Map<string, PhoneAlertsReport>()
  /** Each paired phone's answer to `phone/alerts/read`, as last said to the phones; a change is announced to them. */
  let alertsSaid = ''
  const alertsOf = (id: string) => phoneAlertsOf(account ? phoneReach(accountStatus, service.devices(), id, reports.get(id)) : 'no-account')
  const announceAlerts = () => {
    if (closed) return
    const now = JSON.stringify(service.devices().filter(device => !linkedOnly(device)).map(device => [device.id, alertsOf(device.id)]))
    if (now === alertsSaid) return
    const first = alertsSaid === ''
    alertsSaid = now
    // The phones read their own answer again: the topic carries no answer, since each phone's is its own.
    if (!first) service.publish('alerts', { v: 1 })
  }
  // A phone the account linked a moment ago (it has just redeemed a code's invite) is not on the account's list until
  // the account is read again, and nothing reads it on a timer, so the phone would be said to be unlinked. A phone
  // that reports, or signs in through the relay, while missing from the list has the account read again, at most once
  // per `LINK_CHECK_MS` for each phone.
  const linkChecks = new Map<string, number>()
  const checkLinked = async (id: string): Promise<void> => {
    if (!account?.refreshPhones || accountStatus?.status !== 'signedIn' || !accountStatus.desk.reachable) return
    if (accountStatus.phones.some(phone => phone.deviceId === id) || reports.get(id)?.account === 'signedOut') return
    if (!service.devices().some(device => device.id === id)) return
    const now = Date.now()
    if ((linkChecks.get(id) ?? 0) > now) return
    linkChecks.set(id, now + LINK_CHECK_MS)
    dropLaterRead()
    // The phone that asked waits for the read, briefly, so its answer is not the one the read is about to change.
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      readLinks().catch(error => log.info('account read for a phone link failed', { error: error instanceof Error ? error.name : 'error' })),
      new Promise<void>(resolve => { timer = setTimeout(resolve, LINK_CHECK_WAIT_MS) }),
    ]).finally(() => clearTimeout(timer))
  }
  /** A device whose only way in is its account link: every kind but a phone, which also pairs on this network. */
  const linkedOnly = (device: Device): boolean => kindOf(device) !== 'phone'
  /** Removes the browsers and assistants `which` names from this desk's list, ending their sessions. Phones are never dropped here. */
  const dropLinked = (which: (device: Device) => boolean, why: string): void => {
    for (const device of service.devices()) {
      if (!linkedOnly(device) || !which(device)) continue
      reports.delete(device.id)
      linkChecks.delete(device.id)
      void service.revoke(device.id).then(
        () => log.info('linked device dropped', { device: device.id, kind: kindOf(device), why }),
        error => log.info('linked device not dropped', { device: device.id, kind: kindOf(device), error: error instanceof Error ? error.name : 'error' }))
    }
  }
  // What the link knows of each paired browser's or assistant's account link, by the pairing it belongs to (the same key paired again
  // is a new link, which the list may not name yet): its turn among the reads asked, counted and not timed, so a clock
  // set back changes nothing; whether the account's list has named it since; and whether a read asked after it paired
  // has answered.
  interface AccountLinkFacts { readonly paired: number; readonly seen: number; named: boolean; settled: boolean; readonly doubted: boolean }
  const accountLinks = new Map<string, AccountLinkFacts>()
  // Devices whose link the account ended while they were not on this desk's list. One being let in is written a moment
  // after it is allowed, and a read asked before the end can still name it once it is there. So its name on the
  // account's list is not believed (`doubted`) until a read asked after it paired has answered. The newest few are kept.
  const endedUnlisted = new Set<string>()
  const noteEndedUnlisted = (dev: string): void => {
    endedUnlisted.delete(dev)
    endedUnlisted.add(dev)
    if (endedUnlisted.size > ENDED_UNLISTED) endedUnlisted.delete(endedUnlisted.values().next().value!)
  }
  let turn = 0
  const linkOf = (device: Device): AccountLinkFacts => {
    const held = accountLinks.get(device.id)
    if (held?.paired === device.createdAt) return held
    const fresh = { paired: device.createdAt, seen: ++turn, named: false, settled: false, doubted: endedUnlisted.delete(device.id) }
    accountLinks.set(device.id, fresh)
    return fresh
  }
  /** Marks each paired browser and assistant as seen from now, and forgets the ones that are gone. */
  const noteLinked = (): void => {
    const paired = new Set<string>()
    for (const device of service.devices()) if (linkedOnly(device)) { paired.add(device.id); linkOf(device) }
    for (const id of [...accountLinks.keys()]) if (!paired.has(id)) accountLinks.delete(id)
  }
  noteLinked()
  /**
   * Asks the account for its list again (`refreshPhones`). The list names every device the account links to this desk,
   * browsers and assistants included, so a read that succeeds also says which of them lost their link while nothing
   * was listening: the relay tells a desk of an ended link only while it is connected. One the read does not name is
   * let go when the read was asked after the link saw it paired, so one that paired while the read was under way
   * stays and has a read of its own. A read that fails, or finds the desk not signed in, drops nothing here.
   */
  const readLinks = (): Promise<unknown> => {
    const asked = ++turn
    return account!.refreshPhones!().then(read => {
      const status = read as Partial<HarnessDeskAccountStatus> | null | undefined
      if (closed || !status || status.status !== 'signedIn' || !Array.isArray(status.phones)) return read
      const named = new Set(status.phones.map(phone => phone.deviceId))
      const covered = (device: Device): boolean => linkOf(device).seen < asked
      for (const device of service.devices()) if (linkedOnly(device) && covered(device)) linkOf(device).settled = true
      dropLinked(device => !named.has(device.id) && covered(device), 'its account link ended')
      settleLinks()
      return read
    })
  }
  /**
   * A browser or an assistant the account's list has not named since the link saw it paired, or since the sign-in came
   * back: its link may have ended while Mobile was off, or while it was being let in, and the relay says that once.
   * Turning Mobile on, and a device coming in, have the account read by themselves, so only one still not named a
   * little later costs a read. One the account let go as it was being let in costs one too, whatever the list says. One
   * read asked after it paired settles it; one that fails is asked again when the account next says something, never in
   * a loop here.
   */
  let settleRead: unknown
  const dropSettleRead = (): void => { if (settleRead !== undefined) clearTimer(settleRead); settleRead = undefined }
  const unsettled = (): boolean => service.devices().some(device => {
    if (!linkedOnly(device)) return false
    const { named, settled, doubted } = linkOf(device)
    return !settled && (!named || doubted)
  })
  const settleLinks = (): void => {
    if (settleRead !== undefined || !unsettled()) return
    settleRead = setTimer(() => {
      settleRead = undefined
      if (accountStatus?.status === 'signedIn' && unsettled()) readForEvent('a linked device not named yet')
    }, SETTLE_READ_MS)
  }
  /** A sign-in the desk still holds and could not open or read (`held`) is not a sign-out. */
  const signedOut = (status: HarnessDeskAccountStatus | null): boolean => status?.status === 'signedOut' && !status.held
  const follow = (status: HarnessDeskAccountStatus) => {
    if (closed) return
    // The desk is signed out: every browser's and assistant's way in went with the sign-in, and none has another. That holds for a
    // sign-out made here, one the account made from elsewhere, and one this link first hears of as it starts.
    if (signedOut(status)) dropLinked(() => true, 'the desk signed out')
    // The account ended such a link while this desk was not listening: a list that named it and now does not.
    // A list that has never named it drops nothing here, since this status may be older than the link (what was
    // cached, say); a read asked after the device paired settles that one (`readLinks`).
    if (status.status === 'signedIn') {
      const named = new Set(status.phones.map(phone => phone.deviceId))
      dropLinked(device => !named.has(device.id) && linkOf(device).named, 'its account link ended')
      for (const device of service.devices()) if (linkedOnly(device) && named.has(device.id)) linkOf(device).named = true
      settleLinks()
    } else {
      // Whatever a read said of a link, it said of the sign-in that is gone.
      for (const link of accountLinks.values()) link.settled = false
      dropSettleRead()
    }
    accountStatus = status
    push?.accountChanged()
    // Whether each phone can be alerted while closed rests on the account, so the window reads the phones again.
    changed()
    announceAlerts()
    const next = status.status === 'signedIn' && status.desk.reachable
    if (status.status === 'signedIn') void unlinks?.flush()
    if (next === reachable) return
    reachable = next
    if (next) {
      relayStartedAt = reconnectReadAt = now()
      relayConnected = false
      relay?.start()
    } else {
      relay?.stop()
      dropLaterRead()
      // Turned on again, it is a new way in: a code copied before does not open it.
      service.retireAccountCodes()
    }
  }
  const unfollow = account?.onChange(follow)
  if (account) void account.status().then(follow, error => log.info('account status failed', { error: error instanceof Error ? error.name : 'error' }))

  const state = (): PhoneLinkState => ({
    // Off from the moment it is being turned off: the devices are still listed while what is under way ends.
    enabled: !closed, deskName: service.name, deskId: service.deskId, port: service.port, relay: relayState,
    // One list, each row with its kind: a browser and an assistant are listed and removed as a phone is.
    devices: service.devices().map(({ id, kind, name, tiers, createdAt, lastSeenAt, agreed, unusedOff }) => ({ id, ...(kind && kind !== 'phone' ? { kind } : {}), name, tiers, createdAt, lastSeenAt, route: service.routeOf(id),
      ...(kind === 'browser' && !readsConversations({ agreed }) ? { olderWords: true as const } : {}),
      ...(unusedOff?.length ? { unusedOff } : {}),
      // A phone's alone: no other kind is ever sent a notification.
      ...(kind && kind !== 'phone' ? {} : { alerts: alertsOf(id) }) })),
    pending: service.pending().map(({ id, kind, name, deviceId, requestedAt, code, left }) => ({ id, ...(kind !== 'phone' ? { kind } : {}), name, deviceId, requestedAt, code, ...(left ? { left } : {}) })),
    usedCodes: [...service.usedCodes()],
    replacedCodes: [...service.replacedCodes()],
    refusals: service.refusals().map(({ reason, at, name }) => ({ reason, at, name })),
    refusalsMore: service.refusalsMore(),
  })
  const signInWatchers = new Set<() => void>()
  const badInput = (problem: string) => Object.assign(new Error(problem), { wireCode: 'badInput' })
  const changeBrowser = (device: string, change: (held: Device) => Promise<boolean>) => controlWork(async () => {
    const held = service.devices().find(known => known.id === device)
    if (!held || kindOf(held) !== 'browser' || !await change(held)) throw badInput('That browser is not paired with this computer.')
    // An open page draws only what is granted: its snapshot, which says what that is, is made again at once.
    feed.poke(true)
    return state()
  })
  const control: PhoneLinkControl = {
    state,
    pairing: (kind = 'phone') => controlWork(async () => {
      let invite: AccountOffer | undefined
      if (kind !== 'phone') {
        // A browser or an assistant reaches this computer through the account's relay and no other way, so its code is
        // made only while that way is open, and only with an invite that says which it is for: the account then links
        // it as one. Nothing is made otherwise, and the live code of the other kind stays as it is.
        if (!account || !reachable || !RELAY_RUNNING.has(relayState)) throw Object.assign(new Error(kind === 'browser' ? BROWSER_NEEDS_ACCOUNT : ASSISTANT_NEEDS_ACCOUNT), { wireCode: 'badInput' })
        invite = await account.createPhoneInvite(kind).catch(error => {
          log.info('invite failed', { kind, error: error instanceof Error ? error.name : 'error' })
          return undefined
        })
        if (!invite) throw Object.assign(new Error(kind === 'browser' ? BROWSER_NOT_YET : ASSISTANT_NOT_YET), { wireCode: 'badInput' })
        // Turned off while the account was making the invite: a code made now would outlive the switch that ends it.
        if (!reachable) throw Object.assign(new Error(kind === 'browser' ? BROWSER_NEEDS_ACCOUNT : ASSISTANT_NEEDS_ACCOUNT), { wireCode: 'badInput' })
        const code = service.createPairingCode(600, invite, kind)
        return { id: code.id, kind, url: code.url, expiresAt: code.expiresAt, addresses: [], away: true }
      }
      // An invite that cannot be made leaves a code for this network, which still pairs. Neither does a relay that has
      // stopped on purpose: a phone away could not reach this desk with it, or would reach the copy that replaced it.
      if (account && reachable && RELAY_RUNNING.has(relayState)) invite = await account.createPhoneInvite().catch(error => {
        log.info('phone invite failed', { error: error instanceof Error ? error.name : 'error' })
        return undefined
      })
      const code = service.createPairingCode(600, invite)
      return { id: code.id, url: code.url, expiresAt: code.expiresAt, addresses: service.lanAddresses(), away: invite !== undefined }
    }),
    allow: (id, tiers) => { admitted(); service.allow(id, tiers); return state() },
    deny: id => { admitted(); service.deny(id); return state() },
    revoke: device => controlWork(async () => {
      // The unlink is on disk before the phone goes, where the disk takes it. A phone that is lost is removed whatever
      // the disk answers: that is what keeps it out of this desk. The account link follows, now or once it can be reached.
      // Only a phone this desk has paired can have an account link to remove.
      const recorded = service.devices().some(known => known.id === device) ? await unlinks?.record(device) : false
      reports.delete(device)
      linkChecks.delete(device)
      try { await service.revoke(device) } catch (error) {
        if (recorded) await unlinks?.discard(device).catch(() => {})
        throw error
      }
      void unlinks?.flush()
      return state()
    }),
    setTiers: (device, tiers) => controlWork(async () => {
      const held = service.devices().find(known => known.id === device), before = held?.tiers.includes('screen')
      if (held && kindOf(held) === 'browser') throw badInput('A browser’s switches are changed one at a time.')
      if (!await service.setTiers(device, tiers)) throw badInput('That phone is not paired with this computer.')
      // A phone's Use apps moves its `allowed` in `screen/state`; an open Apps page reads it again at once. Another
      // tier's change leaves `allowed` where it was and publishes nothing.
      if (before !== tiers.includes('screen')) service.publish('screenState', { v: 1 })
      return state()
    }),
    turnTier: (device, tier, on) => changeBrowser(device, held => {
      // A record can carry a switch from before the words it was let in under; it is turned on again once those are agreed to.
      if (on && !readsConversations(held)) throw badInput('Allow this browser to read conversations first.')
      return service.turnTier(device, tier, on)
    }),
    agree: device => changeBrowser(device, () => service.agree(device)),
    // A plugin's note: open phones hear that notes moved and read their own; the rest get a push, unless they muted it.
    notes: (note, mutedOn) => {
      if (closed) return
      service.publish('notes', { v: 1 })
      if (note && push) void push.sendNote(note, mutedOn).catch(error => log.info('phone note push failed', { error: error instanceof Error ? error.name : 'error' }))
    },
    // Without an account no push is ever sent: the sender does not exist.
    alerts: async (device, report) => {
      if (service.devices().some(known => known.id === device)) {
        const kept: PhoneAlertsReport = { ...(report?.notifications ? { notifications: report.notifications } : {}),
          ...(typeof report?.registered === 'boolean' ? { registered: report.registered } : {}),
          ...(report?.account ? { account: report.account } : {}) }
        const before = JSON.stringify(reports.get(device) ?? {})
        if (Object.keys(kept).length > 0) reports.set(device, kept)
        else reports.delete(device)
        await checkLinked(device)
        if (JSON.stringify(kept) !== before) { changed(); announceAlerts() }
      }
      return phoneAlertsOf(push ? await push.reach(device, reports.get(device)) : 'no-account')
    },
    refresh: () => { if (!closed) feed.poke() },
    onChange: listener => {
      listeners.add(listener)
      const off = service.onChange(() => listener())
      return () => { listeners.delete(listener); off() }
    },
    screen: {
      device: id => {
        const device = service.devices().find(known => known.id === id)
        return device ? { id: device.id, name: device.name, tiers: device.tiers } : null
      },
      sendMedia: (device, body) => service.sendMedia(device, body),
      connection: device => service.connection(device),
      publish: event => service.publish('screen', event),
      onDevicesChanged: listener => service.onChange(change => { if (change === 'devices') listener() }),
      // Phones only: no other kind can ever use apps, so one that is paired neither keeps the switch on nor, when it
      // goes, turns it off as the last phone would.
      paired: () => service.devices().filter(device => kindOf(device) === 'phone').length,
    },
    signIns: {
      // Closing waits for the requests still being answered, and no sign-in may begin or finish meanwhile.
      device: id => {
        if (closed) return null
        const device = service.devices().find(known => known.id === id)
        return device ? { id: device.id, tiers: device.tiers } : null
      },
      onDevicesChanged: listener => {
        signInWatchers.add(listener)
        const off = service.onChange(change => { if (change === 'devices') listener() })
        return () => { signInWatchers.delete(listener); off() }
      },
      publish: () => { if (!closed) service.publish('signIns', { v: 1 }) },
    },
  }
  // A phone paired or removed changes who a push goes to, and what each phone is told about alerts. One that has just
  // signed in through the relay is linked by the account, whatever the account said when it was last read.
  const detachPush = service.onChange(change => {
    if (change !== 'devices') return
    noteLinked()
    // One let in as the desk signed out, or as the account ended its link, is written after that was heard here.
    if (signedOut(accountStatus)) dropLinked(() => true, 'the desk signed out')
    else if (accountStatus?.status === 'signedIn') settleLinks()
    push?.poke()
    for (const device of service.devices()) if (service.routeOf(device.id) === 'account') void checkLinked(device.id)
    announceAlerts()
  })
  const detachControl = host.attachPhoneLink(control)
  log.info('phone link listening', { port: service.port, deskId: service.deskId })
  return {
    service, control,
    noticeRequest: pushId => push?.noticeRequest(pushId) ?? null,
    queueAnswer: answer => push?.queueAnswer(answer),
    chatEnded: ending => push?.chatEnded(ending),
    looked: (deep, usedAt) => push?.looked(deep, usedAt),
    handedOn: (from, to) => push?.handedOn(from, to),
    close: async (reason = 'desk-closed') => { closed = true; for (const lost of [...signInWatchers]) lost(); dropLaterRead(); dropEventRead(); dropSettleRead(); service.seal(reason); detach(); for (const held of threadMoves.values()) clearTimeout(held.timer); threadMoves.clear(); detachPush?.(); unfollow?.(); relay?.stop(); feed.dispose(); cards.close(); push?.dispose(); await Promise.allSettled([...controls]); await service.close(); await unlinks?.idle(); if (typeof detachControl === 'function') detachControl(); listeners.clear() },
  }
}

/**
 * Phones removed on this desk whose account link has not been removed yet. The phone is refused here the moment it is
 * removed; this only stops the account handing it new tickets for the relay, so it waits for the account when that
 * cannot be reached, and survives a restart.
 */
export class UnlinkOutbox {
  readonly #ids = new Set<string>()
  /** False while the file cannot be read: nothing is written over it, and the next use reads it again. */
  #read = false
  #flushing: Promise<void> = Promise.resolve()
  /** Every replacement of the file, in order; each writes the list as it is when its turn comes. */
  #writing: Promise<void> = Promise.resolve()

  private constructor(private readonly file: string, private readonly account: PhoneRelayAccount, private readonly log: Logger) {}

  static async open(file: string, account: PhoneRelayAccount, log: Logger): Promise<UnlinkOutbox> {
    const outbox = new UnlinkOutbox(file, account, log)
    await outbox.#load().catch(error => log.warn('phones waiting to be unlinked could not be read', { error: String(error) }))
    return outbox
  }

  async #load(): Promise<void> {
    if (this.#read) return
    const ids = await readSavedFile(this.file, text => {
      const value: unknown = JSON.parse(text)
      // This build's list is a bare array; a later one that says its version is refused as every newer file is.
      if (!Array.isArray(value)) { savedRecord(this.file, text); throw new TypeError('Not a list of phones') }
      return value.filter((id): id is string => typeof id === 'string').slice(0, MAX_UNLINKS)
    })
    for (const id of ids ?? []) this.#ids.add(id)
    this.#read = true
  }

  /**
   * Saved before anything goes out, so Remove phone never waits on the account's network. A list that cannot be saved
   * does not keep a lost phone here: the id is held in memory, the account is asked at once and as long as the desk
   * runs, and a later save takes it along. True when this call added the id, so only that call takes it back.
   */
  async record(id: string): Promise<boolean> {
    if (this.#ids.has(id)) return false
    this.#ids.add(id)
    await this.#write().catch(error => this.log.warn('a removed phone is not in the saved list of phones to unlink', { error: String(error) }))
    return true
  }

  /** Takes back a record whose removal did not happen. */
  async discard(id: string): Promise<void> {
    if (this.#ids.delete(id)) await this.#write()
  }

  /** Resolves once nothing is under way. A save that failed was said where it was asked for, and never stops a close. */
  async idle(): Promise<void> { await this.#flushing; await this.#writing.catch(() => {}) }

  flush(): Promise<void> {
    this.#flushing = this.#flushing.then(() => this.#flush(), () => this.#flush())
    return this.#flushing
  }

  async #flush(): Promise<void> {
    await this.#load().catch(() => {})
    if (this.#ids.size === 0) return
    let status: HarnessDeskAccountStatus
    try { status = await this.account.status() } catch { return }
    // Signed out with an error is an account this desk cannot use right now (storage it cannot read, a session the
    // account ended), not a sign-out that took the links with it, so the removals wait for the next sign-in.
    if (status.status === 'pending' || (status.status === 'signedOut' && status.error)) return
    let changed = false
    for (const id of [...this.#ids]) {
      // A desk that signed out took its links with it. Signed in, the account is asked every time rather than trusting
      // the last list it sent: a phone linked a moment ago may not be on it yet, and a link already gone counts as done.
      if (status.status === 'signedIn') {
        try { await this.account.unlinkPhone(id) } catch (error) {
          this.log.info('phone unlink waits for the account', { error: error instanceof Error ? error.name : 'error' })
          continue
        }
      }
      this.#ids.delete(id)
      changed = true
    }
    // A done unlink that cannot be saved is asked for again after a restart, and a link already gone counts as done.
    if (changed) await this.#write().catch(error => this.log.info('phone unlink list not saved', { error: error instanceof Error ? error.name : 'error' }))
  }

  #write(): Promise<void> {
    this.#writing = this.#writing.then(() => this.#replace(), () => this.#replace())
    return this.#writing
  }

  async #replace(): Promise<void> {
    await this.#load()
    await writeHomeFile(this.file, JSON.stringify([...this.#ids]), 0o600)
  }
}

/** What Settings says when a browser's link is asked for while this computer cannot be reached through the account. */
export const BROWSER_NEEDS_ACCOUNT = 'A browser connects through your HarnessDesk account. Sign in on this computer and turn on Reachable from your phone, then try again.'
/** The account's service did not make a browser's invite: it does not take the word yet, or could not be reached. */
export const BROWSER_NOT_YET = 'Connecting a browser is not available yet. A phone can still be paired.'
/** The same two, for an assistant's link. */
export const ASSISTANT_NEEDS_ACCOUNT = 'An assistant connects through your HarnessDesk account. Sign in on this computer and turn on Reachable from your phone, then try again.'
export const ASSISTANT_NOT_YET = 'Connecting an assistant through your account is not available yet.'

/** The least time between two account reads made for one phone missing from the account's list. */
const LINK_CHECK_MS = 5_000
/** How many devices whose link ended while they were not on this desk's list are remembered. */
const ENDED_UNLISTED = 64
/** The least time between two account reads made because the relay came back after a drop; one sooner waits for it. */
const RECONNECT_READ_MS = 10 * 60_000
/** The least time between two account reads made because the relay or the account service said something; one sooner waits for it. */
const EVENT_READ_MS = 60_000
/** How long a paired browser or assistant the account's list has not named waits for a read made for another reason. */
const SETTLE_READ_MS = 5_000
/** How long after the relay is turned on its first connect still counts as following the read that turned it on. */
const FIRST_CONNECT_MS = 60_000
/** How long a phone's ask waits for that read before it is answered from what the account said last. */
const LINK_CHECK_WAIT_MS = 3_000

/** Removals one desk can hold for the account; the phones it pairs are far fewer. */
const MAX_UNLINKS = 256

/** Relay states from which a phone away can still reach this desk, now or after a retry. */
const RELAY_RUNNING: ReadonlySet<PhoneRelayState> = new Set(['connecting', 'connected', 'unreachable'])

/** What the window sees when the phone link is not running. */
export const phoneLinkOff: PhoneLinkState = { enabled: false, deskName: '', deskId: '', port: null, relay: 'off', devices: [], pending: [], usedCodes: [], replacedCodes: [], refusals: [], refusalsMore: 0 }

export type { HostParams }
