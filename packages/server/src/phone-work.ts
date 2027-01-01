import { createHash, createHmac, randomBytes } from 'node:crypto'
import {
  actionSentenceText, automaticWorktreeName, parsePendingConsentAnswer, parsePendingConsentRead, PLUGIN_ACTION_LIMITS,
  type FlowJson, type LeadInboxItem, type PendingConsentAnswer, type PendingConsentView,
  type PhonePendingConsent, type PhoneProjectChoice, type PhoneTier,
} from '@harnessdesk/protocol'
import { PhoneCallError } from '@harnessdesk/phone-link'
import type { DispatchAdmission, EffectStarted } from './dispatch-admission.js'
import { brandKeyField, HOST_APPROVALS_OPTION_ID, NO_MODELS_AVAILABLE, openedNone, phonePermissionValues, QUEUE_DELIVERING, QUEUE_REVIEWING, validPhonePhotos } from '@harnessdesk/protocol'
import type { BackgroundTask, FindingPage, FlowStoppedVia, FindingView, FindingDecisionRow, FindingRunView, PhoneActRefusal, PhoneFinding, PhoneTask } from '@harnessdesk/protocol'
import type { LeadAutonomyView, LeadChatControl, LeadDeskSummary, LeadInbox, LeadWorkBoard, LeadWorkCard, PhoneLeadMemory, UserContent, ModelInfo, PhoneAgentChoice, PhoneAgentModels, PhoneModelChoice, PhonePermissionControl, PhoneRunNeed, PhoneTeamRunLight, PhoneSessionModel, PhoneSessionPermission, PhoneStartDefaults, PhoneTeamRun, PhoneWorkItem, SessionQueue } from '@harnessdesk/protocol'
import { LEAD_MEMORY_LIMITS, LEAD_RULE_LIMITS } from '@harnessdesk/protocol'
import {
  findOption, leadTeamKey, leadWorkWaiting, recommendedOptionValues, refuseOptionValue, runtimeId, sessionId as makeSessionId, sessionKey, wireCodeOf, type ConfigOption, type OptionValue, type Approval, type ApprovalDecision, type HostParams, type HostResult, type PhoneActProblem, type PhoneApprovalState, type PhoneDeviceKind, type PhoneWorkCapabilities, type PhoneWorkSnapshot,
  type PhoneWorkThread, type RuntimeId, type Session, type SessionId, type SessionKey, type SessionSummary, type TurnNoteFacts,
} from '@harnessdesk/protocol'
import { answeredQuestion, assessApproval, buildThread, checkoutChanges, questionCard, phoneApprovalId, phoneQueue, phoneTurnId, type AnsweredQuestion, type Assessment, type PhoneApprovalTurn, type ThreadContext } from './phone-thread.js'
import { fallbackValue } from './option-fallback.js'
import { stillWorksLine, type LeftByStop } from './stop-reach.js'
import { cleanedOnce, folderName, phoneAppliesAtDesk, phoneProposalLine, phoneSecretName, scrub, scrubAnswer, scrubBrief, scrubName, scrubStrict, scrubText, scrubTextStrict, scrubWords, tidyText } from './phone-redact.js'
import { HomeFileReadError } from './home-file.js'
import { isShellProjectIdentity } from './shell-project.js'
import { isManagedChatFolder } from './chats.js'
import { canonicalPath, sameCanonicalPath, worktreePathWithin } from './path-identity.js'
import { samePath } from './worktree.js'
import { folderPlace } from './folder-place.js'
import type { LeadListedProject } from './lead/chats-desk.js'
import type { AssistantProjects } from './assistant-device.js'
import type { CarefulHold } from './careful-change.js'
import { standsOn } from './kept-picks.js'
import type { StateStore } from './state.js'
import type { PhoneCallerDevice, PhoneFlowDoor } from './phone-flow-door.js'
import { PhoneActUnsettled } from './phone-acts.js'
import { phoneTeamRun, phoneTeamRunLight, type PhoneRunFacts, withoutRunAgain } from './phone-team-run.js'
import type { PhoneWorkspace } from './phone-workspace.js'
import type { TranscriptStore } from './transcripts.js'

const identifier = (value: string | undefined): value is string => !!value && /^[a-zA-Z0-9._:-]{1,128}$/.test(value)

/**
 * Even an older phone can open the Team. Never interpret a request id as a Team or conversation.
 *
 * `answerable` names the questions this phone can answer where it is: one that reaches it whole, on a phone that may
 * answer. Only the others are pointed at the desk. With none named, every question is.
 */
export const phoneInbox = (inbox: LeadInbox, answerable?: ReadonlySet<string>): LeadInbox => ({
  ...inbox,
  items: inbox.items.map((item): LeadInboxItem => {
    if (item.kind !== 'consent') return item
    const here = item.target !== undefined && answerable?.has(item.target) === true
    const base = { id: item.id, at: item.at, needsYou: true, title: 'Review a Flow step', detail: here ? 'Waiting for your answer' : 'Continue on desktop' }
    return identifier(item.team)
      ? { ...base, kind: 'team', target: item.team, ...(item.target ? { consentId: item.target } : {}) }
      : { ...base, kind: 'notice', read: false }
  }),
})

const clean = (text: string, limit = 200) => !/[\/\\…\p{Cc}\p{Cf}]/u.test(text) && scrubStrict(text, limit) === text
const safeKey = (key: string) => clean(key, 80) && !phoneSecretName(key) && !/(artifact|bytes|logs?\b)/i.test(key)
const faithful = (input: FlowJson, depth = 0): boolean => {
  if (depth > 8) return false
  if (typeof input === 'string') return clean(input)
  if (typeof input === 'number') return Number.isFinite(input) && (!Number.isInteger(input) || Number.isSafeInteger(input))
  if (input === null || typeof input === 'boolean') return true
  if (typeof input !== 'object') return false
  const entries = Object.entries(input)
  return entries.length <= PLUGIN_ACTION_LIMITS.details && entries.every(([key, value]) => safeKey(key) && faithful(value, depth + 1))
}

/** A lossy read is a pointer to the desktop. Never send a partially scrubbed action with an Allow button. */
export function phoneConsent(row: PendingConsentView): PhonePendingConsent {
  const { id, revision, team, run, card, role, target, job, input, plugin, pluginName, action, sentence, undoable, fromNowOn, createdAt, deadlineAt } = row
  const fallback = { id, revision, deskOnly: true, message: 'Continue on desktop' } as const
  if (!identifier(team) || ![run, role, target, job, plugin, action].every(identifier) ||
    !Number.isSafeInteger(card) || card < 1 || !Number.isSafeInteger(deadlineAt) || deadlineAt <= Date.now() ||
    !clean(pluginName, 60) || !clean(sentence, 360) || !sentence || sentence !== actionSentenceText(row.parts) ||
    row.parts.some(part => 'text' in part ? !clean(part.text.trim()) : part.missing ||
      !safeKey(part.name) || !clean(part.value, PLUGIN_ACTION_LIMITS.placeholderChars) ||
      !row.details.some(detail => detail.key === part.name && detail.value === part.value)) ||
    row.details.length > PLUGIN_ACTION_LIMITS.details || row.details.some(detail => !detail.key || detail.full !== undefined ||
      !safeKey(detail.key) || !clean(detail.label, PLUGIN_ACTION_LIMITS.detailLabelChars) || !clean(detail.value, PLUGIN_ACTION_LIMITS.detailValueChars)) ||
    !faithful(input) || JSON.stringify(input).length > 4000) return fallback
  const parts = row.parts.map(part => 'text' in part ? { text: part.text } : { name: part.name, value: part.value })
  const details = row.details.map(({ key, label, value }) => ({ key, label, value }))
  return { deskOnly: false, id, revision, team, run, card, role, target, job, input, plugin, pluginName, action, sentence, parts, details,
    undoable, fromNowOn, createdAt, deadlineAt }
}

interface PendingPort {
  read(run?: string): Promise<readonly PendingConsentView[]>
  answer(choice: PendingConsentAnswer): Promise<{ readonly recorded: true }>
}

/** The same live service settles both surfaces. The phone never supplies facts or a display-completeness flag. */
export async function phoneConsentCall(port: PendingPort, tiers: readonly PhoneTier[], method: 'consent/pending/read' | 'consent/pending/answer', params: unknown) {
  if (!tiers.includes(method === 'consent/pending/read' ? 'read' : 'answer')) throw new PhoneCallError('tierNotGranted', 'This phone cannot do that.')
  if (method === 'consent/pending/read') return (await port.read(parsePendingConsentRead(params).run)).map(phoneConsent)
  const answer = parsePendingConsentAnswer(params)
  const matches = (await port.read()).filter(row => row.id === answer.id)
  const view = matches.length === 1 ? phoneConsent(matches[0]!) : null
  if (!view || view.deskOnly || view.revision !== answer.expectedRevision || (answer.fromNowOn && !view.fromNowOn))
    throw new PhoneCallError('consentUnavailable', 'This question closed or changed. Continue on desktop.')
  return port.answer(answer)
}

/**
 * The phone's view of the desk and its ordinary session controls. It composes the projections in
 * `phone-workspace.ts` and `phone-thread.ts` and owns nothing of the desk's: narrow ports dispatch the window's
 * existing methods, so permissions, held ceilings, lifecycle and approval rules remain the host's.
 */

/**
 * The opened folders a phone may start a session in. A session's own worktree is recorded as an opened folder too,
 * and it takes its project's name; offered beside the project, the two made one name with two roots, which the phone
 * may not start in, so neither was offered and the phone had no folder to pick. A worktree of a project that is itself
 * open belongs to that project and is left out.
 */
export const phoneProjectRoots = (
  workspaces: readonly { readonly path: string; readonly realPath?: string; readonly shellIdentity?: unknown }[],
  platform: NodeJS.Platform = process.platform,
): string[] => {
  // macOS volumes are case-insensitive by default: /Users/jane/Proj and /Users/jane/proj are one folder there.
  const key = (path: string): string => (platform === 'darwin' ? path.toLowerCase() : path)
  const opened = new Set(workspaces.flatMap(workspace => [key(workspace.path), key(workspace.realPath ?? workspace.path)]))
  return workspaces.filter(workspace => {
    const identity = workspace.shellIdentity
    // A linked worktree's checkout is not its project's; a folder inside the main checkout shares the checkout's.
    if (!isShellProjectIdentity(identity) || key(identity.checkoutRoot) === key(identity.project)) return true
    return !opened.has(key(identity.project))
  }).map(workspace => workspace.path)
}

/** The desk's folders a phone may start a session in: every opened folder but the host's own chat folders. */
export const deskPhoneProjectRoots = (state: StateStore, platform: NodeJS.Platform = process.platform): string[] =>
  phoneProjectRoots(state.state.workspaces.filter(workspace => !isManagedChatFolder(state, workspace.path)), platform)

/** What the host gathers of a Team's latest Flow run, for `phoneTeamRun` to read. */
export interface PhoneTeamRunSource {
  /** `waiting` holds the seats that wait for the person with no request open; those that ask are added here. */
  readonly facts: Omit<PhoneRunFacts, 'asks'>
  /** The Team's open seats: the seat's id, its conversation, and the name it is listed under. */
  readonly seats: readonly { readonly id: string; readonly runtime: RuntimeId; readonly session: SessionId; readonly name: string }[]
  /** The writing seat's conversation, when the Run's change is in exactly one checkout. */
  readonly writer: { readonly runtime: RuntimeId; readonly session: SessionId } | null
  /** The project, the Flow's text and the inputs this Run was made of, where a start with nothing else would do its work again. */
  readonly ran?: { readonly root: string; readonly source: string; readonly vars: Readonly<Record<string, string>> }
}

export interface PhoneWorkPorts {
  readonly markPhone?: (runtime: RuntimeId, id: SessionId) => void
  readonly startTeam?: (root: string, goal: string) => Promise<string>
  /** The phone's door to a saved Flow (`PhoneFlowDoor`): absent on a host that cannot start one for a phone. */
  readonly flowDoor?: PhoneFlowDoor
  /** The door of a paired device that is not a phone and starts Flows by rules of its own (a browser, an assistant); null for a phone. */
  readonly flowDoorOf?: (device: string) => PhoneFlowDoor | null
  /** What kind of paired device this is; a phone when it is not said. */
  readonly deviceKind?: (device: string) => PhoneDeviceKind
  /**
   * For a browser, whether it may still start work: taken as its call arrives, and asked again right before what the
   * call does (a session made, a message sent), since the person can take that back while the desk gets ready. It
   * throws when it may not. Undefined for any other device, which is asked nothing more than when its call arrived.
   */
  readonly heldDevice?: (device: string) => HeldDevice | undefined
  /** The same for a new conversation, asked of a phone as well as a browser. */
  readonly heldSessionStart?: (device: string) => HeldDevice | undefined
  /**
   * For a browser: whether its words may reach this session now, asked again each time. One that may start work and
   * not answer writes only where every approval is left to someone who may. `joins`: into the turn that is running.
   * Undefined for any other device.
   */
  readonly asksFirst?: (device: string, runtime: RuntimeId, session: SessionId) => ((joins?: boolean) => boolean) | undefined
  /**
   * A Team's latest Flow run with what the desk recorded for it; null for a Team with none of the current format.
   * Reads only: the Run, the board, the evidence as written, and the head of the writing seat's checkout.
   */
  readonly teamRun?: (team: string, brief?: boolean) => Promise<PhoneTeamRunSource | null>
  /** The desk's own stop of a Run, as the person's, with the device it came from. */
  readonly stopTeamRun?: (run: string, reason: string, via: FlowStoppedVia) => Promise<void>
  /** One Run by its id: the Team it is of, and whether it is still going, was stopped, or ended some other way. Null when the desk has none. */
  readonly runOf?: (run: string) => { readonly team: string; readonly state: 'running' | 'stopped' | 'ended' } | null
  readonly checkAccount?: (id: RuntimeId) => Promise<void>
  readonly imageInput?: (id: RuntimeId) => boolean
  readonly agentProblem?: (id: RuntimeId) => string | undefined
  /**
   * The agent's own sentence when its last open was refused for want of a model (`RuntimeInfo.modelsUnavailable`).
   * `agentProblem` says it too; this is how a start tells that one apart, to refuse it with its code.
   */
  readonly modelsUnavailable?: (id: RuntimeId) => string | undefined
  /** The agent's last answer was that it needs a sign-in (`AgentRuntime.awaitsSignIn`): no look at it starts it. */
  readonly awaitsSignIn?: (id: RuntimeId) => boolean
  /** Cancel a host-owned recovery wait; no native interrupt capability is needed. */
  readonly cancelRecovery?: (id: string) => Promise<boolean>
  /** Host-only provenance, never supplied by the phone. */
  readonly chatControl?: (id: string, cwd: string) => Promise<LeadChatControl | undefined>
  readonly workspace: Pick<PhoneWorkspace, 'workItems' | 'workUsage' | 'workSessions'> & Partial<Pick<PhoneWorkspace, 'teamSeats'>>
  /** The host's own transcript search, for a phone that looks for words inside its conversations. */
  readonly transcripts?: Pick<TranscriptStore, 'searchMessages'>
  /** The Lead's work board, the same projection the window's right rail draws; null while no Lead runs here. */
  readonly leadWork?: () => Promise<LeadWorkBoard | null>
  /** The desk's one inbox, the one the bell and the phone's Inbox list: what the Work list's Needs you must agree with. */
  readonly leadInbox?: () => Promise<LeadInbox | null>
  /** Each Team's goal id and the room its board is, so a Team the board and the inbox name differently is one Team. */
  readonly leadTeams?: () => Promise<readonly { readonly goal: string; readonly room?: string | null }[]>
  /** Autonomy modes, rules and deadline for the phone's Lead settings; null while no Lead runs here. */
  readonly leadAutonomy?: () => Promise<LeadAutonomyView | null>
  /** The Lead's memory as the thread needs it: the proposals waiting and how much is kept; null while no Lead runs. */
  readonly leadMemory?: () => Promise<PhoneLeadMemory | null>
  /** Plugin jobs as the Live Activity's rows (`PhoneCards.jobRows`); null when none runs or waits. */
  readonly pluginJobs?: () => import('@harnessdesk/protocol').PhoneJobRows | null
  /** What the desk is called to the phone that paired with it. */
  readonly deskName: () => string
  readonly home: string | null
  readonly seatName: (runtime: RuntimeId) => string | null
  /** The agent a runtime is, whatever the person called its account; and the same, numbered where an agent has several. */
  readonly agentName?: (runtime: RuntimeId) => string
  readonly agentChoice?: (runtime: RuntimeId) => string
  /** As on `PhoneWorkspacePorts`: absent, no account is numbered. */
  readonly accountNumber?: (runtime: RuntimeId, shown: (runtime: RuntimeId) => string) => number | null
  /** The agent's mark, a lobe-icons key from `brandForRuntime`; null or absent when it has none. */
  readonly seatBrand?: (runtime: RuntimeId) => string | null
  /** Whether this is the conversation of an open or past seat on a Team that still stands. */
  readonly isSeat?: (runtime: RuntimeId, id: SessionId) => boolean
  /** Index membership; archives are readable only when explicitly requested. */
  readonly isOwn: (runtime: RuntimeId, id: SessionId, includeArchived?: boolean) => boolean
  readonly summary: (runtime: RuntimeId, id: SessionId) => SessionSummary | null
  /** Scoped callers validate the same raw transcript's cwd before display-path normalization. */
  readonly read: (runtime: RuntimeId, id: SessionId, admitCwd?: DispatchAdmission<string>) => Promise<Session>
  /** What the desk kept of each turn's commits (`turn-commits.ts`), by the agent's id for the turn; the window reads the same. */
  readonly turnCommits?: (runtime: RuntimeId, id: SessionId) => ReadonlyMap<string, TurnNoteFacts>
  /**
   * What this host holds of a conversation right now. `turns` are the ones that run, by the agent's own ids, newest last.
   * `helpers` says its turn is over and sub-agents Stop reaches still work, `outlasted` names that turn while nothing
   * newer has begun, and `left` is what a Stop leaves at work.
   */
  readonly live: (runtime: RuntimeId, id: SessionId) => { readonly running: boolean; readonly turns?: readonly string[]; readonly deliveringReply?: boolean; readonly helpers?: boolean; readonly outlasted?: string; readonly left?: LeftByStop; readonly pending: readonly Approval[]; readonly cwd: string | null; readonly queued?: number; readonly queue?: SessionQueue }
  readonly questionWaitOver?: (runtime: RuntimeId, session: SessionId, id: Approval['id']) => boolean
  readonly stoppedQuestion?: (runtime: RuntimeId, session: SessionId, id: string) => Extract<Approval, { type: 'userInput' }> | undefined
  readonly respond: (params: HostParams<'approval/respond'>, admitReason?: EffectStarted) => Promise<void | HostResult<'approval/respond'>>
  /** The ids of a conversation's requests that its agent stopped waiting on, by the agent's own names. */
  readonly expired?: (runtime: RuntimeId, id: SessionId) => readonly string[]
  readonly defaultRuntime: () => RuntimeId | null
  /** Runtimes that can start a session now or on demand, in the desk's stable order. */
  readonly readyRuntimes: () => readonly RuntimeId[]
  /** Admitted project roots, with no caller-supplied path and no per-chat folder the host made for a no-folder chat. */
  readonly projectRoots: () => readonly string[]
  readonly projectName?: (root: string) => string | null
  readonly worktrees?: {
    readonly available: (root: string) => Promise<boolean>
    readonly create: (root: string, name: string, effectStarted?: EffectStarted) => Promise<string>
  }
  /**
   * The projects an assistant connected through the account may work in, what each is called to it, and the folders a
   * Team of that project can be in: its own and its repository's, with every link resolved.
   */
  readonly assistantProjects?: () => readonly { readonly root: string; readonly name: string; readonly places: readonly string[] }[]
  readonly canDelete?: (runtime: RuntimeId) => boolean
  readonly canInterrupt: (runtime: RuntimeId) => boolean
  readonly models: (runtime: RuntimeId) => Promise<readonly ModelInfo[]>
  /** A runtime's models only if the desk already holds them or the runtime is running; null rather than start it. */
  readonly knownModels: (runtime: RuntimeId) => Promise<readonly ModelInfo[] | null>
  /** `settled` is handed the controls as the agent answered for the values returned: what the start worked out. `careful`: started from a browser.
   * `project`: what the agent answered the same start in the project's own folder, for one in a new worktree of it, which is held to that (`asInProject`). */
  readonly newSessionValues: (runtime: RuntimeId, cwd?: string, choices?: PhoneStartChoices, cautious?: boolean, settled?: (options: readonly ConfigOption[]) => void, careful?: boolean, project?: readonly ConfigOption[]) => Promise<Readonly<Record<string, OptionValue>>>
  /**
   * What a start on `runtime` uses when the phone picks nothing (`phoneStartDefaults`); absent on a desk that cannot say.
   * With `picked`, read as `newSessionValues` reads for a start: from the agent now, in the folder the session would open in.
   */
  readonly startDefaults?: (runtime: RuntimeId, picked?: { readonly cwd?: string }) => Promise<PhoneStartDefaults>
  /** The desk's saved new-session choices for `runtime`, as text: a different answer is a different set of start defaults. */
  readonly savedStartChoices?: (runtime: RuntimeId) => string
  /** Host-only receipts: invoke after preflight, immediately before the actual
   * allocation, queue mutation, send or interrupt. Never take these from wire data.
   * With `settled`, neither goes on with a conversation that lets the agent do more than that: they throw `StartRefused` and keep none. */
  readonly create: (params: HostParams<'session/create'>, effectStarted?: EffectStarted, settled?: readonly ConfigOption[]) => Promise<HostResult<'session/create'>>
  readonly send: (params: HostParams<'turn/send'>, admitCwd?: DispatchAdmission<string>, effectStarted?: EffectStarted, settled?: readonly ConfigOption[], sender?: 'phone' | 'desktop') => Promise<void>
  /**
   * `person`: a reply written by the person, including to a Team seat. Their reply releases replies held after a
   * stopped or failed turn and waits behind them. Other messages are refused while the queue is held, except a
   * refusal's reason (`afterDeny`).
   */
  readonly queue: (params: HostParams<'turn/queue'>, admit?: () => Promise<void>, effectStarted?: EffectStarted, admitCwd?: DispatchAdmission<string>, person?: boolean, sender?: 'phone' | 'desktop') => Promise<HostResult<'turn/queue'>>
  /** The keys of a phone's once-only actions (`PhoneActs`). A host with none refuses those actions. */
  readonly acts?: import('./phone-acts.js').PhoneActs
  /** Whether this agent takes words into a turn that is running. */
  readonly steers?: (runtime: RuntimeId) => boolean
  /**
   * Adds the person's words to the turn in flight and to nothing else; it starts none. It answers only what is known:
   * `added`; `ended`, the turn was over before it could take them; or `refused`, with the reason, when the desk never
   * sent them or the agent answered that it would not take them. Whenever it cannot tell whether the words went (the
   * agent did not confirm, it exited, the link dropped) it rejects, and the caller must not treat that as not sent.
   * With `turn`, that turn and no other: another one running by then is `ended` as well.
   */
  readonly steerTurn?: (params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly text: string; readonly turn?: string }, effectStarted?: EffectStarted, sender?: 'phone' | 'desktop') => Promise<'added' | 'ended' | { readonly refused: string }>
  /**
   * Continues a held queue, discards one waiting reply (`reply`) or all of them, or sends one waiting reply now. Host-only
   * receipt as `queue`. `now` refuses, before it touches the queue, with `cannotSteer` or `leadHolds` as its wire code
   * when the reply cannot join the turn that is running: it never stops that turn. A reply that is no longer the `rev`
   * the phone was shown is refused with `replyChanged`, before anything is done with it.
   */
  readonly queueControl?: (params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly action: 'continue' | 'discard' | 'now'; readonly reply?: string; readonly rev?: number }, effectStarted?: EffectStarted) => Promise<void>
  /**
   * With `turn`, only that one is stopped: it is looked at once more right before the agent is told, and when it is
   * over nothing is stopped or held and the answer is `ended`.
   */
  readonly interrupt: (params: HostParams<'turn/interrupt'>, effectStarted?: () => void, admitCwd?: DispatchAdmission<string>) => Promise<void | 'ended'>
  /** A session's option list as the desk already holds it, never by opening the session; null when it holds none. */
  readonly options?: (runtime: RuntimeId, id: SessionId) => readonly ConfigOption[] | null
  /** The session's current option list, opening it as the desk's own option change would. */
  readonly liveOptions?: (runtime: RuntimeId, id: SessionId) => Promise<readonly ConfigOption[]>
  /** The desk's own `session/options/set`, through the host's door, so its checks are the desk's. Host-only. */
  readonly setOption?: (params: HostParams<'session/options/set'>) => Promise<void>
  /** Taken right before a change of model, so that nothing the agent loosens with it stays (`CarefulChanges`). Undefined where the session is not open. */
  readonly holdCareful?: (runtime: RuntimeId, id: SessionId) => CarefulHold | undefined
  /** Whether the Lead holds this conversation now (its worker, or a chat it directs that the person has not taken over). */
  readonly leadHolds?: (runtime: RuntimeId, id: SessionId) => boolean
  /** Whether a piece of text could hold a secret. */
  readonly hasSecret: (text: string) => boolean
  /** The questions the person answered in a conversation, which the desk keeps with it. */
  readonly answers?: { readonly of: (runtime: RuntimeId, id: SessionId) => readonly AnsweredQuestion[]; readonly add: (runtime: RuntimeId, id: SessionId, answer: AnsweredQuestion) => void }
  /** The folder the desk's index ties a conversation to: a kept transcript may not carry it. */
  readonly folder?: (runtime: RuntimeId, id: SessionId) => Pick<Session, 'cwd' | 'folderBinding'> | null
  readonly now: () => number
  /**
   * The request a push's notification was about (`PhonePushSender.noticeRequest`): runtime, session and the approval's
   * own id, while it waits. Null for a push this desk does not know; absent while no phone link runs.
   */
  readonly noticeRequest?: (pushId: string) => { readonly runtime: string; readonly sessionId: string; readonly approvalId: string } | null
  /** Wraps a Team the Lead started once its result is accepted; throws, in words, what keeps it on the desk. */
  readonly wrapTeam?: (team: string) => Promise<void>
}

/** The controls the desk honours for a phone so far. The rest are left false, and the phone leaves them out. */
const CAPABILITIES: PhoneWorkCapabilities = {
  startSession: true, startTeam: false, reply: true, stop: true, delete: false, rename: true, archive: true, pin: true, chooseModel: false, chooseAgent: false,
  choosePermissions: false, attach: false, undo: false, decide: true, denyWithReason: true, questionOptions: true, cancelWithReason: true, queue: true, changes: true, searchContent: true, agentModels: true,
}

/** How long a phone's search looks before it answers with what it found, and how long a line it sends. */
const SEARCH_TIME = 3000
const SEARCH_LINE = 140
const SEARCH_HITS = 20

const AGENTS = 8
/** How many Teams of a snapshot carry their Run's light state: the most recently changed ones. */
const RUN_TEAMS = 12
/** The most asks of its seats one Run lists. */
const RUN_ASKS = 20
const NO_TEAM_RUN = 'That Team has no Flow run this phone can read.'
/**
 * How long a snapshot waits for an agent's models or the usage scan, and how long a failed read is not retried (and a
 * read still running is waited on by later snapshots before it counts as failed).
 */
const AGENT_MODELS_WAIT = 2_000, AGENT_MODELS_RETRY = 60_000
/** How long a thread waits for what the agent's catalogue adds to the models its session lists. The next read has it. */
const CATALOGUE_WAIT = 300

/** What a snapshot got from a read it would not wait for past `AGENT_MODELS_WAIT`. */
/** A bounded read's answer: its value, still running past the wait, or failed (`hung`: still running past the retry). */
type Bounded<T> = { readonly value: T } | { readonly late: true } | { readonly failed: true; readonly hung?: true }

/** An agent's models as a snapshot shows them, and why there are none when that is a problem. */
interface AgentModels { readonly models: PhoneModelChoice[]; readonly loading?: true; readonly problem?: string }

/** What an agent that was picked offers a new session, or why it can start none. */
type PickedAgent = { readonly models: PhoneModelChoice[]; readonly startDefaults?: PhoneStartDefaults } | { readonly problem: string }
/** Of one agent that was picked: the read under way, one at a time whoever asks, and the last answers by folder. */
interface PickedReads { reading?: { readonly of: string; readonly since: number; readonly made: Promise<PickedAgent> }; readonly kept: Map<string, { readonly at: number; readonly made: PickedAgent }> }

/** Said of an agent that waits for a sign-in, as the desk's own `agentProblem` says it. */
export const SIGN_IN_ON_COMPUTER = 'Sign in on the computer.'
const SIGN_IN_UNREAD = 'Could not verify sign-in. Check this agent on the computer.'

/** The sentence a phone shows when an agent's model list could not be read. */
const modelsUnreadable = (name: string): string =>
  `${name}'s models could not be read. Check that ${name} opens and is signed in on this computer, then try again.`
/** How long a read of the default agent's start defaults stands before a snapshot reads it again. */
const START_DEFAULTS_FRESH = 15_000
/** How many folders' answers of one picked agent are kept. */
const PICKED_KEPT = 8
/** The longest agent id a phone start can name (the wire's own bound). */
const AGENT_ID = 120
const REMEMBER_DECISIONS = 200
const DECISION_TTL = 24 * 60 * 60 * 1000

/** A refusal the phone shows as it is. */
export class PhoneWorkRefusal extends Error {}

/** Why a start ended before its first message, and what became of its conversation. */
export class StartRefused extends PhoneWorkRefusal {
  constructor(readonly why: string, readonly kept = false) {
    super(`${why} Nothing was sent, and ${kept ? 'its chat is still in HarnessDesk on the computer' : 'no chat was kept. It can be started in HarnessDesk on the computer'}.`)
  }
}

/** Why no session was made, once a worktree was. */
const withTreeLeft = (why: string): string => `${why}${/[.!?…]$/.test(why) ? '' : '.'} The new worktree was left on the computer.`

const refuse = (message: string): never => { throw new PhoneWorkRefusal(message) }

/** Wire codes that survive the phone's refusal wrapper: the ones a phone acts on, and the ones that tell the Lead, whose
 * chats go through here too, what the person decided. Everything else stays `methodFailed`. */
const PHONE_KEPT_CODES: ReadonlySet<string> = new Set(['historyUnavailable', 'sessionBusy', NO_MODELS_AVAILABLE,
  'leadChatHeld', 'leadChatDeclined', 'leadAnswerNeeded', 'leadPlanNotApproved'])

/** A refusal with a code the phone can act on, its sentence already in product words. */
const refuseWith = (code: string, message: string): never => { throw Object.assign(new PhoneWorkRefusal(message), { wireCode: code }) }

/** A chat the Lead starts has to open on a setting that asks, and this agent offers none: every setting it lists widens what the agent may do or is not available. */
const NO_ORDINARY_START_SETTING = 'This agent has no ordinary permission setting to start a chat on: every setting it offers either widens what the agent may do or is not available.'

/** A permission pick from a browser that is wider than what the session would open on, or lets another agent approve. */
const WIDER_THAN_OPENS = 'From a browser, a session can only start as it would by itself or more careful. Choose this on the desk.'

/** Words from a browser that may not approve, for a session that would not ask anyone. */
const RUNS_WITHOUT_ASKING = 'This session does not ask before it runs commands, and this browser may not approve them. Make its permissions more careful first, or send this from the computer.'

const TURN_RUNS_WITHOUT_ASKING = 'This turn has run without asking before its commands, and this browser may not approve them. Send this as a reply, and it waits for the turn to end.'

/** Why a reply a browser wrote, or sent on, goes on waiting: read above the waiting replies at the computer, by its Send now. */
const WAITS_FOR_THE_PERSON = 'This session runs commands without asking now, and a paired browser that may not approve them sent this. Send now sends it anyway.'
const SENDER_MAY_NOT = 'A paired browser sent this, and it may not start work any more. Send now sends it anyway.'

/** What a notification's answer is refused with when the desk will not take it from there: the app can still. */
export const NOTICE_REFUSAL = 'Open HarnessDesk to answer this request.'

/**
 * Whether a request may be answered from a notification: not high risk, no warning mark, read whole, and with an
 * Allow once to press, and no more on its card than a notification's one line says (`notice`). A run of the project's
 * own checks (`runsChecks`, `pnpm test`) qualifies, as on the card. The
 * one reading a push's `risk` and an answer given on a notification are both held to.
 */
const answerableAsLowRisk = (assessed: Assessment): boolean =>
  !assessed.turn.highRisk && !assessed.turn.caution && assessed.readable && assessed.notice && !!assessed.options.once

/** What a start for a phone or a browser is held to, and who hears how far it got. */
interface PhoneStartFrom {
  readonly sender?: 'phone' | 'desktop'
  readonly careful?: boolean
  readonly effectStarted?: EffectStarted
  readonly firstMessage?: EffectStarted
  readonly opened?: (runtime: RuntimeId, session: SessionId) => void
  readonly refused?: () => void
}

type PhoneStartChoices = Pick<HostParams<'workspace/session/start'>, 'model' | 'effort' | 'permissions'>

/**
 * The permission controls a phone may set for a new session: the agent's own permission lists (the controls the
 * desk's composer puts under its shield), or, for an agent with none, its mode list when that carries a
 * recommendation, the same fallback Settings › General uses. Only choices that are neither high risk nor disabled are
 * offered: a choice that widens what the agent may do the most is made at the desk. A list left with one choice is not
 * offered. A list whose own value is high risk is offered on its first safe choice, the one a phone start (always
 * cautious) falls back to.
 */
export const phonePermissionControls = (options: readonly ConfigOption[]): PhonePermissionControl[] => {
  const lists = options.filter((option): option is Extract<ConfigOption, { type: 'select' }> => option.type === 'select' && !option.disabled)
  const own = lists.filter(option => option.category === '_permissions')
  const offered = own.length > 0 ? own : lists.filter(option => option.category === 'mode' && option.recommendedValue !== undefined)
  return offered.flatMap(option => {
    const choices = option.choices.filter(choice => choice.risk !== 'high' && !choice.disabled)
    if (choices.length < 2) return []
    const value = choices.some(choice => choice.value === option.currentValue) ? option.currentValue : cautiousChoice(option)?.value
    if (value === undefined) return []
    const hint = scrub(option.description ?? '', 200)
    return [{
      id: option.id, name: scrub(option.label, 60) || 'Permissions', ...(hint ? { hint } : {}), value,
      choices: choices.map(choice => {
        const said = scrub(choice.description ?? '', 200)
        return { value: choice.value, name: scrub(choice.label, 60) || choice.value, ...(said ? { hint: said } : {}) }
      }),
    }]
  })
}

/**
 * A running session's permission controls as the phone gets them: each control a phone may change
 * (`phonePermissionValues`), listing only its current value and the more careful values it may move to, so a phone never
 * offers what the desk would refuse. The current value keeps `risky` when it is one. A control already at its most
 * careful value is still listed, with its current value as its only choice, so the phone can show the state it is in;
 * so is a control frozen while another one answers in the person's place (the freeze is the one refusal read with the
 * other controls taken away). Unranked, disabled, confirming and planning controls are left out. Showing the current
 * value offers nothing: setting it is a no-op that `sessionOption` answers without reaching the desk.
 */
export const phoneSessionPermissions = (options: readonly ConfigOption[]): PhoneSessionPermission[] => options.flatMap(option => {
  // The fallback is for display only: it lists a frozen control on its current value. Nothing here authorises a set;
  // `sessionOption` recomputes `phonePermissionValues` with every control before it changes anything.
  const pickable = phonePermissionValues(options, option) ?? (phonePermissionValues([option], option) ? [option.currentValue] : null)
  if (option.type !== 'select' || !pickable) return []
  return [{
    id: option.id, name: option.collaboration ? 'Permissions' : scrub(option.label, 60) || 'Permissions',
    value: option.currentValue,
    choices: pickable.flatMap(value => {
      const choice = option.choices.find(one => one.value === value)
      if (!choice) return []
      const said = scrub(choice.description ?? '', 200)
      return [{ value: choice.value, name: scrub(choice.label, 60) || choice.value, ...(said ? { description: said } : {}), ...(choice.risk ? { risky: true as const } : {}) }]
    }),
  }]
})

/** The name of the model a session is on, from its own option list; undefined when the list has no model or no name for it. */
export const phoneSessionModel = (options: readonly ConfigOption[] | null): string | undefined => {
  const option = options?.find(one => one.type === 'select' && one.category === 'model')
  if (!option || option.type !== 'select') return undefined
  return scrub(option.choices.find(choice => choice.value === option.currentValue)?.label ?? '', 60) || undefined
}

type Select = Extract<ConfigOption, { type: 'select' }>
const selectOf = (options: readonly ConfigOption[], category: 'model' | 'thought_level'): Select | undefined => {
  const option = options.find(one => one.category === category)
  return option?.type === 'select' ? option : undefined
}
/** The effort levels a session stands before now, as `effortId` reads them: none while the desk would refuse a change. */
const levelsOf = (options: readonly ConfigOption[]): readonly { readonly id: string }[] => {
  const effort = selectOf(options, 'thought_level')
  return !effort || effort.disabled || effort.confirm ? [] : effort.choices.flatMap(choice => choice.disabled || choice.risk ? [] : [{ id: choice.value }])
}
/** One a person can pick away from the desk: there, open to them, and not a wider reach under a model's name. */
const pickableModel = (model: Select, value: string) => model.confirm ? undefined : model.choices.find(choice => choice.value === value && !choice.disabled && !choice.risk)

/** How much of a thread its models may take, in bytes of JSON: an agent can list hundreds. */
const MODEL_BYTES = 32 * 1024

/**
 * What a session runs on and can change to, from its own option list. The agent's catalogue adds what the list does
 * not say of a model it is not on: its efforts, and whether it has a fast tier. Undefined where there is no choice.
 */
export const phoneSessionModels = (options: readonly ConfigOption[], known: readonly ModelInfo[] | null): PhoneSessionModel | undefined => {
  const option = selectOf(options, 'model')
  if (!option || option.disabled || option.confirm) return undefined
  const levels = levelsOf(options), stands = selectOf(options, 'thought_level')?.currentValue
  const effort = stands === undefined ? undefined : phoneEffort(levels, stands)
  const about = new Map((known ?? []).map(model => [model.id, model]))
  const listed = option.choices.filter(choice => choice.value === option.currentValue || pickableModel(option, choice.value) && !about.get(choice.value)?.hidden)
  const infos = listed.map((choice): ModelInfo => ({
    ...about.get(choice.value), id: choice.value, displayName: choice.label, description: choice.description ?? about.get(choice.value)?.description ?? '', supportsImages: false,
    hidden: false, reasoningLevels: choice.value === option.currentValue ? levels.map(({ id }) => ({ id, label: id })) : about.get(choice.value)?.reasoningLevels ?? [],
  }))
  let models = modelChoices(infos)
  const current = models.find(model => model.id === option.currentValue)
  if (!current || models.length < 2 && current.efforts.length < 2) return undefined
  const fits = (some: readonly PhoneModelChoice[]) => Buffer.byteLength(JSON.stringify(some)) <= MODEL_BYTES
  if (!fits(models)) models = models.map(model => ({ ...model, hint: '' }))
  while (!fits(models)) {
    const last = models.findLastIndex(model => model.id !== option.currentValue)
    if (last < 0) return undefined
    models.splice(last, 1)
  }
  return { value: option.currentValue, ...(effort ? { effort } : {}), models }
}

/** What a browser may set one of a new session's permission controls to: what it opens on, or a more careful value. */
const carefulPicks = (options: readonly ConfigOption[], option: ConfigOption): readonly string[] =>
  option.type !== 'select' ? [] : phonePermissionValues(options, option) ?? [option.currentValue]

/** The choice a cautious start takes in place of a high-risk one: the first that is neither high risk nor disabled.
 * Adapters list a permission list's choices from the most careful to the widest, so the first safe one is the safest. */
const cautiousChoice = (option: Extract<ConfigOption, { type: 'select' }>) =>
  option.choices.find(choice => choice.risk !== 'high' && !choice.disabled)

/** The phone's step for a runtime's effort value: the inverse of `effortId`, or undefined for a level it has no step for. */
const phoneEffort = (levels: readonly { readonly id: string }[], value: string): NonNullable<PhoneStartChoices['effort']> | undefined =>
  (['low', 'medium', 'high', 'extra'] as const).find(effort => effortId(levels, effort) === value)

/**
 * What a start on `runtime` with no choices from the phone would use: the values `phoneSessionValues` resolves (as
 * cautiously as a phone start does), read back as the model, the effort and the permission controls a phone can show
 * as their defaults.
 *
 * The snapshot's are read without a project (`cwd`): it is one per desk, and the phone picks the project after it has the defaults.
 * A project whose own configuration starts elsewhere still gets its own: the phone sends only what the person
 * changed, so an untouched model, effort or permission is resolved by the start in that project, and a pick that
 * project does not offer is refused there with "Refresh and try again".
 */
export async function phoneStartDefaults(
  runtime: RuntimeId, preferences: Readonly<Record<string, unknown>>,
  resolve: (params: HostParams<'runtime/sessionDefaults'>) => Promise<readonly ConfigOption[]>,
  cwd?: string,
): Promise<PhoneStartDefaults> {
  // The controls as the start itself is handed them, and held to.
  let options: readonly ConfigOption[] = []
  await phoneSessionValues(runtime, cwd, preferences, resolve, {}, true, settled => { options = settled })
  const model = options.find(option => option.category === 'model' && option.type === 'select')
  const thought = options.find(option => option.category === 'thought_level' && option.type === 'select')
  const effort = thought?.type === 'select' ? phoneEffort(thought.choices.map(choice => ({ id: choice.value })), thought.currentValue) : undefined
  const permissions = phonePermissionControls(options).map(control => {
    const option = findOption(options, control.id), picks = option ? carefulPicks(options, option) : []
    return { ...control, careful: control.choices.map(choice => choice.value).filter(value => picks.includes(value)) }
  })
  return {
    ...(model?.type === 'select' && model.currentValue ? { model: model.currentValue } : {}),
    ...(effort ? { effort } : {}),
    ...(permissions.length ? { permissions } : {}),
  }
}

/** The phone has one step above high; use the highest step the runtime declares. */
const effortId = (levels: readonly { readonly id: string }[], effort: NonNullable<PhoneStartChoices['effort']>): string | undefined => {
  if (effort !== 'extra') return levels.find(level => level.id === effort)?.id
  const high = levels.findIndex(level => level.id === 'high')
  return levels.filter((level, index) => (high >= 0 && index > high && !/^(none|minimal|low|medium|high)$/.test(level.id)) || /^(xhigh|max|ultra|extra)$/.test(level.id)).at(-1)?.id
}

const modelChoices = (models: readonly ModelInfo[]): PhoneModelChoice[] => models.filter(model => !model.hidden)
  // The phone starts on the first choice. Provider catalogues may be alphabetical.
  .sort((a, b) => Number(b.isDefault === true) - Number(a.isDefault === true)).map(model => ({
  id: model.id, name: scrub(model.displayName, 60), hint: scrub(model.description ?? '', 200),
  efforts: (['low', 'medium', 'high', 'extra'] as const).filter(effort => effortId(model.reasoningLevels, effort) !== undefined),
  fast: model.supportsFast === true,
}))

/** Saved desk picks and current adapter recommendations, validated before allocation. */
export async function phoneSessionValues(
  runtime: RuntimeId, cwd: string | undefined, preferences: Readonly<Record<string, unknown>>,
  resolve: (params: HostParams<'runtime/sessionDefaults'>) => Promise<readonly ConfigOption[]>,
  choices: PhoneStartChoices = {},
  /** Work started away from the desk, by the Lead or from a phone, not by the person at the desk: a saved or recommended choice that
   * widens what the agent may do (any `risk` the runtime marks, such as bypassing permissions or an automatic approver) is never
   * carried into it. An ordinary choice stands in. A saved choice marked high risk is dropped from every start made here, cautious or not. */
  cautious = false,
  /** Handed the controls as the agent answered for the values returned. */
  settled?: (options: readonly ConfigOption[]) => void,
  /** Started from a browser: a permission pick is held to what a running session may be changed to from there. */
  careful = false,
): Promise<Readonly<Record<string, OptionValue>>> {
  // Each question once: read afresh, an answer costs the agent a conversation of its own.
  const answers = new Map<string, Promise<readonly ConfigOption[]>>()
  const read = (values: Readonly<Record<string, OptionValue>>) => {
    const key = JSON.stringify(Object.entries(values).sort(([a], [b]) => a < b ? -1 : 1))
    const answer = answers.get(key) ?? resolve({ runtime, ...(cwd ? { cwd } : {}), ...(Object.keys(values).length ? { values } : {}) })
    answers.set(key, answer)
    return answer
  }
  if (careful && choices.permissions !== undefined && Object.keys(choices.permissions).length > 0) {
    // What the session would open on without the picks, which is what they are judged against.
    const { permissions, ...rest } = choices
    const options = await read(await phoneSessionValues(runtime, cwd, preferences, params => read(params.values ?? {}), rest, true))
    for (const [id, value] of Object.entries(permissions)) {
      const option = findOption(options, id)
      if (option && phonePermissionControls([option]).some(control => control.choices.some(choice => choice.value === value)) && !carefulPicks(options, option).includes(value)) return refuse(WIDER_THAN_OPENS)
    }
  }
  const drafts = preferences['draftValues']
  const raw = drafts && typeof drafts === 'object' && !Array.isArray(drafts)
    ? (drafts as Record<string, unknown>)[runtime] : undefined
  if (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw))) {
    return refuse('Saved new-session choices need attention in Settings on the desk.')
  }
  const saved: Record<string, OptionValue> = {}
  for (const [id, value] of Object.entries(raw ?? {})) {
    if (typeof value !== 'string' && typeof value !== 'boolean') return refuse('Saved new-session choices need attention in Settings on the desk.')
    saved[id] = value
  }
  const selector = (option: ConfigOption) => option.category === 'model' || option.category === '_profile'
  const validate = (values: Readonly<Record<string, OptionValue>>, options: readonly ConfigOption[], applied = false) => {
    for (const [id, value] of Object.entries(values)) {
      const option = findOption(options, id)
      if (!option || refuseOptionValue(option, value) || (applied && option.currentValue !== value)) {
        refuse('Saved new-session choices need attention in Settings on the desk.')
      }
    }
  }
  const base = await read({})
  /** The start names a model other than the one it would take anyway. */
  let another = false
  // A permissions switch turned on (approving everything without asking), or a choice the runtime marks with a risk that `risky` takes.
  const widens = (options: readonly ConfigOption[], id: string, value: OptionValue) => widensStart(findOption(options, id), value)
  // The most widening: a choice marked high risk. What no start made away from the desk takes from a saved default.
  const highRisk = (options: readonly ConfigOption[], id: string, value: OptionValue) => markedStartRisk(findOption(options, id), value, risk => risk === 'high')
  // A saved default that widens what the agent may do the most — the host's
  // Approvals Allow, an agent's own skip-all-permissions mode, an approve-
  // everything switch — is a choice the person makes on the desk, where they
  // can see it and answer for it. Work started away from the desk, from the
  // phone or by the Lead, never takes one from a saved default: the agent's own
  // starting choice stands in, as it does when nothing is saved.
  for (const [id, value] of Object.entries(saved)) if (highRisk(base, id, value)) delete saved[id]
  // A cautious start (the Lead's, and a phone's) goes further: a choice the runtime marks elevated, such as an automatic approver, is
  // the person's to make at the desk as well.
  if (cautious) for (const [id, value] of Object.entries(saved)) if (widens(base, id, value)) delete saved[id]
  if (choices.model !== undefined) {
    const model = base.find(option => option.category === 'model')
    if (!model || refuseOptionValue(model, choices.model)) return refuse('That model is not available on this desk.')
    // Naming the model a start would take anyway changes nothing, so what was saved beside it stays. A profile brings a model of its own.
    const recommended = recommendedOptionValues(base)
    const profiled = base.some(option => option.category === '_profile' && !option.disabled && Boolean(saved[option.id] ?? recommended[option.id]))
    another = profiled || (saved[model.id] ?? recommended[model.id] ?? model.currentValue) !== choices.model
    if (another) {
      for (const option of base) if (selector(option) || option.category === 'thought_level') delete saved[option.id]
    }
    saved[model.id] = choices.model
  }
  if (choices.effort !== undefined) for (const option of base) if (option.category === 'thought_level') delete saved[option.id]
  const savedSelectors = Object.fromEntries(Object.entries(saved).filter(([id]) => base.some(option => option.id === id && selector(option))))
  validate(savedSelectors, base)
  const selectors = Object.fromEntries(Object.entries(recommendedOptionValues(base))
    .filter(([id]) => base.some(option => option.id === id && selector(option) && !(choices.model !== undefined && option.category === '_profile'))))
  // A saved profile owns its model, just as it does in the desktop composer.
  if (base.some(option => option.category === '_profile' && Boolean(saved[option.id]) && !option.disabled)) {
    for (const option of base) if (option.category === 'model') delete selectors[option.id]
  }
  Object.assign(selectors, savedSelectors)
  const declared = Object.keys(selectors).length ? await read(selectors) : base
  validate(selectors, declared, true)
  // A control the first answer did not have came with the model that was saved. Another model leaves its value behind.
  if (another) for (const id of Object.keys(saved)) {
    const now = findOption(declared, id)
    if (!findOption(base, id) && (!now || now.category === 'thought_level')) delete saved[id]
  }
  if (choices.effort !== undefined) {
    const option = declared.find(option => option.category === 'thought_level' && option.type === 'select')
    const value = option?.type === 'select' ? effortId(option.choices.map(choice => ({ id: choice.value })), choices.effort) : undefined
    if (!option || !value || refuseOptionValue(option, value)) return refuse('That effort is not available for this model.')
    saved[option.id] = value
  }
  // The phone's permission picks: only a control and a choice the desk offers a phone, never a high-risk one.
  const picked = new Set<string>()
  if (choices.permissions !== undefined) {
    const offered = phonePermissionControls(declared)
    for (const [id, value] of Object.entries(choices.permissions)) {
      const control = offered.find(one => one.id === id)
      if (!control || !control.choices.some(choice => choice.value === value)) return refuse('That permission choice is not available on this desk. Refresh and try again.')
      saved[id] = value
      picked.add(id)
    }
  }
  // A model or profile can declare a value high risk that the base read did not, so the saved dependent values are
  // checked again against what the chosen selectors declare.
  for (const [id, value] of Object.entries(saved)) if (!(id in savedSelectors) && highRisk(declared, id, value)) delete saved[id]
  // A cautious start does the same for what the selectors declare widening. A pick the person made on the phone is theirs, and kept.
  if (cautious) for (const [id, value] of Object.entries(saved)) if (!(id in savedSelectors) && !picked.has(id) && widens(declared, id, value)) delete saved[id]
  const dependentSaved = Object.fromEntries(Object.entries(saved).filter(([id]) => !(id in savedSelectors)))
  validate(dependentSaved, declared)
  // What a cautious start puts a control on, once it has, it keeps. A control that reads its replacement no longer widens, so
  // judging it afresh on the next read dropped the replacement and let the account's own choice back: an account that opens on
  // Bypass swung between the two until the attempts ran out, and with nothing else to send its values came out empty and the
  // chat opened on Bypass.
  const pinned: Record<string, OptionValue> = {}
  const dependentRecommendations = (options: readonly ConfigOption[]) => {
    const recommended = Object.fromEntries(
      Object.entries(recommendedOptionValues(options)).filter(([id]) => !options.some(option => option.id === id && selector(option))))
    if (!cautious) return recommended
    // A cautious start also holds every permission-like list to a choice that widens nothing, whatever the runtime would
    // start on: the recommendation when it is ordinary, else the setting it opens on when that is, else the first choice that is.
    for (const option of options) {
      if (option.id in saved || (option.type === 'select' && selector(option))) continue
      if (!(option.id in pinned)) {
        if (!widens(options, option.id, recommended[option.id] ?? option.currentValue)) continue
        const ordinary = option.type === 'boolean' ? false
          : fallbackValue(option, value => !widens(options, option.id, value) && option.choices.some(choice => choice.value === value && !choice.disabled))
        // Nowhere that does not widen: the recommendation is dropped, and what the account opens on is refused below.
        if (ordinary === undefined) { delete recommended[option.id]; continue }
        pinned[option.id] = ordinary
      }
      recommended[option.id] = pinned[option.id]!
    }
    return recommended
  }
  // A cautious start never goes ahead on an account that would still open a control on a choice that widens: whatever the
  // control was sent, it reads what it opens on, and that is judged, so no path leaves it there unseen, an empty list included.
  // The one control a phone's own pick stands on is the person's choice and is not judged.
  const opensOrdinary = (options: readonly ConfigOption[]): void => {
    // A pick was offered as something less than the most an agent can do. One the agent now says does the most never was.
    if (options.some(option => picked.has(option.id) && highRisk(options, option.id, option.currentValue))) refuse('That permission choice lets the agent do more now than when you picked it. Refresh and try again.')
    if (cautious && options.some(option => !(picked.has(option.id) && option.id in saved) && widens(options, option.id, option.currentValue))) refuse(NO_ORDINARY_START_SETTING)
  }
  // Recommendations dependent on a model/profile are read only after those
  // selectors resolve. An old model's effort must never ride a new model.
  let values = { ...selectors, ...dependentRecommendations(declared), ...dependentSaved }
  for (let attempt = 0; attempt < 3; attempt++) {
    // Nothing to send is nothing the start was asked to read under: `declared` is the account as it opens.
    if (Object.keys(values).length === 0) { opensOrdinary(declared); settled?.(declared); return values }
    const options = await read(values)
    validate(values, options, true)
    const next = { ...selectors, ...dependentRecommendations(options), ...dependentSaved }
    if (Object.keys(next).length === Object.keys(values).length && Object.entries(next).every(([id, value]) => values[id] === value)) { opensOrdinary(options); settled?.(options); return values }
    values = next
  }
  return refuse('New-session choices changed while starting. Try again on the desk.')
}

const markedStartRisk = (option: ConfigOption | undefined, value: OptionValue, risky: (risk: 'elevated' | 'high' | undefined) => boolean): boolean => {
  if (option?.type === 'boolean') return option.category === '_permissions' && value === true
  return option?.type === 'select' && option.choices.some(choice => choice.value === value && risky(choice.risk))
}

const widensStart = (option: ConfigOption | undefined, value: OptionValue): boolean =>
  markedStartRisk(option, value, risk => risk !== undefined)

/**
 * A failure from the desk, said to the phone without whatever the desk's own error carried: a message from a
 * file system or an agent can name a path or an account, so it goes through the same scrub as any other text.
 */
const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
  try { return await work() } catch (error) {
    if (error instanceof PhoneWorkRefusal) throw error
    const message = error instanceof HomeFileReadError ? error.shortMessage : error instanceof Error ? error.message : ''
    const refusal = Object.assign(new PhoneWorkRefusal(scrub(message, 200) || 'The desk could not do that.'), { openedNone: openedNone(error) })
    const code = wireCodeOf(error)
    if (code !== null && PHONE_KEPT_CODES.has(code)) Object.assign(refusal, { wireCode: code })
    throw refusal
  }
}

/** One item as the phone gets it: its prose through the same scrub as any other text. */
export const phoneWorkCard = (card: LeadWorkCard): LeadWorkCard => {
  const out = { ...card, title: scrub(card.title, 120) || 'Work' }
  for (const key of ['blocker', 'fact', 'note'] as const) {
    const text = card[key] === undefined ? '' : scrub(card[key], key === 'note' ? 300 : 160)
    if (text) out[key] = text
    else delete out[key]
  }
  return out
}
/** The board as the phone gets it: the same items in the same order. */
export const phoneWorkBoard = (board: LeadWorkBoard): LeadWorkBoard => ({
  version: 1, more: board.more,
  items: board.items.map(phoneWorkCard),
  // Reminders ride the same board: what the phone lists with its due time and cancels through lead/reminder/cancel.
  // Whether a stop holds one is the window's to say; the phone's contract does not carry it.
  ...(board.reminders?.length ? { reminders: board.reminders.map(({ held: _held, ...entry }) => ({ ...entry, text: scrub(entry.text, 200) || 'Reminder' })) } : {}),
})

/**
 * Autonomy as the phone gets it: the Lead's proposal words through the same scrub as the board, since the Lead wrote
 * them. A rules card keeps its line breaks (the phone shows a section's words as they would read), capped to the
 * section's limit. A card the phone cannot show exactly as Apply would write it carries `deskOnly`, said outright rather
 * than left to the absence of `add` (which a line the scrub empties would also produce): the phone offers No alone.
 */
export const phoneAutonomy = (view: LeadAutonomyView): LeadAutonomyView => view.proposals === undefined ? view : ({
  ...view,
  proposals: view.proposals.map(proposal => {
    if (proposal.change.kind !== 'rules') return proposal
    const { add, ...change } = proposal.change
    const line = add === undefined ? '' : phoneProposalLine(add)
    return { ...proposal, change: { ...change, text: scrubText(change.text, LEAD_RULE_LIMITS.chars), ...(line ? { add: line } : {}) },
      ...(phoneAppliesAtDesk(proposal.change) ? { deskOnly: true as const } : {}) }
  }),
})

/** Memory as the phone gets it: a proposed note is the Lead's words, so it goes through the same scrub. */
export const phoneMemory = (memory: PhoneLeadMemory): PhoneLeadMemory => ({
  ...memory, inbox: memory.inbox.map(candidate => ({ ...candidate, text: scrub(candidate.text, LEAD_MEMORY_LIMITS.textChars) || 'Note' })),
})

const ONLY_A_PHONE = 'Only a paired phone does this.'
/**
 * What the key of each call is for: the action and what it is done to, written beside the key. A later call with the
 * key is answered from the record only where both are the same, here and in `PhoneWork.earlier`.
 */
const KEY_IS_FOR: {
  readonly [M in 'workspace/session/start' | 'workspace/session/send' | 'workspace/session/steer' | 'workspace/session/continueInCopy' | 'workspace/team/findings/decide' | 'workspace/team/check/retry']:
    (params: Omit<HostParams<M>, 'key'>) => readonly [kind: string, target: string]
} = {
  'workspace/session/start': params => ['session-start', params.project ?? ''],
  'workspace/session/send': params => ['session-send', params.id],
  'workspace/session/steer': params => ['steer', params.id],
  'workspace/session/continueInCopy': params => ['session-copy', params.id],
  'workspace/team/findings/decide': params => ['findings-decide', JSON.stringify([params.id, params.stamp, [...params.back].sort(), [...params.dismiss].sort()])],
  'workspace/team/check/retry': params => ['check-retry', `${params.id}\u0000${params.check}`],
}
const TURN_ENDED = 'The turn has ended. Send this as a reply.'
const NOT_WAITING = 'That request is not waiting any more.'
const REPLY_WAITS = 'This agent cannot take a reply while it works. It goes when the turn ends.'
const LEAD_HOLDS_REPLY = 'The Lead is managing this conversation. This reply goes when the turn ends.'
const SEAL_UNREAD = 'The desk could not tell whether a review round is still out. Read the findings on the desk.'
/** How many pages of the ledger one read follows for each of what holds the round, what is open, and the rest. */
const FINDING_PAGES = 10
const LOOK_AGAIN = 'This check or its checkout changed since you looked. Look again.'
const TASKS_LISTED = 30
const FINDINGS_LISTED = 50
const CHECK_COMMAND = 2000
const CHECK_LOOK_MS = 10 * 60 * 1000
const CHECK_LOOKS_HELD = 64

/** A refusal the person can act on, as a phone's later actions answer it: a result beside its sentence, never an error. */
const said = <C extends PhoneActRefusal>(code: C, problem: string): { readonly problem: string; readonly code: C } => ({ problem, code })

/** What a device may do was taken back before the desk did what it had asked for: nothing was done. */
class NoLongerHeld extends PhoneWorkRefusal { readonly wireCode = 'tierNotGranted' }
const asked = (held: (() => void) | undefined): void => {
  try { held?.() } catch (error) { throw new NoLongerHeld(error instanceof Error ? error.message : 'This is no longer allowed.') }
}
/** Asks whether a paired device may still do what it asked for, and says which one that is. */
export type HeldDevice = (() => void) & { readonly device?: string }
/** An effect's receipt that asks `held` once more before the effect, and is told only of one that goes ahead. */
const stillHeld = (held: HeldDevice | undefined, began: () => void = () => {}, asks?: AsksFirst): EffectStarted => {
  const still = () => { asked(held); asks?.now() }
  if (!held && !asks) return () => { began() }
  const whenDelivered = (joins?: boolean) => {
    try { held?.() } catch { refuse(SENDER_MAY_NOT) }
    asks?.whenDelivered(joins)
  }
  return Object.assign(() => { still(); began() }, { stillAllowed: still, whenDelivered: Object.assign(whenDelivered, { sender: held?.device }) })
}
/** Both throw where a browser's words may not go: as they are sent, and as a reply that waited goes. */
interface AsksFirst { readonly now: () => void; readonly whenDelivered: (joins?: boolean) => void }

/** What the desk's own look at running a check again holds: the token it minted, and what it would run and where. */
export interface PhoneCheckLook { readonly token: string; readonly command: string; readonly commit: string; readonly timeout: number }

/**
 * Names a task as it was listed: an agent can use an id again for another task, and a stop must reach the one the
 * person saw. Made from what identifies the task and never changes while it runs.
 */
export const phoneTaskToken = (task: BackgroundTask): string =>
  `t-${createHash('sha256').update(JSON.stringify([task.id, task.kind, task.startedAt ?? null, task.command ?? task.label])).digest('hex').slice(0, 16)}`

/** A session's background tasks as a phone lists them, running first: each cut to named fields, with no output. */
export const phoneTasks = (tasks: readonly BackgroundTask[]): PhoneTask[] =>
  tasks.map((task): PhoneTask => {
    const command = task.command ? scrubTextStrict(task.command, 200) : '', summary = task.summary ? scrub(task.summary, 200) : ''
    return {
      id: task.id, token: phoneTaskToken(task), label: scrub(task.label, 120) || 'Task',
      kind: task.server ? 'server' : task.job ? 'job' : task.kind, state: task.state,
      ...(command ? { command } : {}), ...(task.startedAt !== undefined ? { startedAt: task.startedAt } : {}), ...(task.endedAt !== undefined ? { endedAt: task.endedAt } : {}),
      ...(summary ? { summary } : {}), canStop: task.state === 'running' && task.stoppable !== false,
    }
  }).sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running'))

/**
 * A finding's id as a phone gets it. The ledger's own is long enough to read as a key, and cleaning it leaves `…`
 * for every finding; so the desk makes a short one from it, the same at every read.
 */
export const phoneFindingId = (id: string): string => `f-${createHash('sha256').update(id).digest('hex').slice(0, 16)}`

/** A review's findings as a phone reads them: what holds the round first, then what is open, each cut to named fields. */
export const phoneFindings = (rows: readonly FindingDecisionRow[], waiting: ReadonlySet<string> = new Set()): PhoneFinding[] =>
  rows.map((row): PhoneFinding => {
    const blocking = row.activeBlocking ?? row.blocking, file = row.anchor ? scrub(row.anchor.path, 200) : '', problem = row.problem ? scrub(row.problem, 200) : ''
    return {
      id: phoneFindingId(String(row.id)), title: scrub(row.title, 160) || 'Finding', body: scrubText(row.body, 1200), category: row.category, blocking,
      state: row.lifecycle.state, confirmed: row.lifecycle.confirmed, round: row.origin.round,
      ...(waiting.has(row.id) ? { waits: true } : {}),
      ...(file ? { file, line: row.anchor!.line } : {}), ...(problem ? { problem } : {}),
    }
  }).sort((a, b) => Number(Boolean(b.waits)) - Number(Boolean(a.waits)) || Number(b.blocking && b.state === 'open') - Number(a.blocking && a.state === 'open') || Number(b.state === 'open') - Number(a.state === 'open'))

/** The start of every branch the desk makes for a worktree. */
const DESK_BRANCH = 'harnessdesk/'

/**
 * That a conversation works in a linked worktree, and the branch it was made on, from what the desk already keeps: no
 * Git is read for it. The name is cleaned as any text is, and one that cleaning changes is left out: part of a name
 * names no branch. The desk's own prefix is set aside for that, since with it most names it makes are as long as a key.
 */
const worktreeFacts = (summary: SessionSummary | null, session: Pick<Session, 'cwd' | 'git'>): Pick<PhoneWorkThread, 'worktree' | 'branch'> => {
  if (!summary?.repo?.worktree) return {}
  const own = summary.worktree && worktreePathWithin(summary.worktree.path, session.cwd) ? summary.worktree : undefined
  const branch = own ? own.branch : summary.git?.branch ?? session.git?.branch
  const name = branch?.startsWith(DESK_BRANCH) ? branch.slice(DESK_BRANCH.length) : branch
  return { worktree: true, ...(branch && name && scrub(name) === name ? { branch } : {}) }
}

export class PhoneWork {
  /** The looks a phone took at running a check again, by phone and key: the desk's token stays here. */
  readonly #checkLooks = new Map<string, { readonly team: string; readonly check: string; readonly run: string; readonly card: number; readonly token: string; readonly expiresAt: number }>()
  readonly #ports: PhoneWorkPorts
  /** What the phone answered lately, so a thread read after the answer still shows it. In memory only. */
  readonly #decided = new Map<string, { turn: PhoneApprovalTurn; turnId?: string; itemId?: string; session: string; at: number }>()
  /** Approvals this phone door is answering right now, by session and approval. */
  readonly #answering = new Set<string>()

  constructor(ports: PhoneWorkPorts) { this.#ports = ports }

  /** When another agent's model read last failed, so a snapshot does not ask it again every poke. In memory only. */
  readonly #modelsFailed = new Map<string, number>()

  /** Reads that outlived a snapshot's wait, by what they read, shared by the snapshots after until they settle. */
  readonly #slow = new Map<string, { readonly reading: Promise<unknown>; readonly since: number; result?: Bounded<unknown> }>()

  /**
   * A read a snapshot waits on for at most `AGENT_MODELS_WAIT`. One that runs longer goes on in the background and is
   * shared by the snapshots that follow, so a cold agent is asked once, not once a poke; the first snapshot after it
   * settles takes its answer. A read still running after `AGENT_MODELS_RETRY` has hung: it counts as failed, and no
   * other read of the same thing starts while it is still pending, however long that is, so a hung agent piles up
   * nothing. If it ever settles, the next snapshot takes its answer.
   */
  async #bounded<T>(key: string, read: () => Promise<T>): Promise<Bounded<T>> {
    const now = this.#ports.now(), held = this.#slow.get(key)
    if (held?.result) { this.#slow.delete(key); return held.result as Bounded<T> }
    if (held && now - held.since >= AGENT_MODELS_RETRY) return { failed: true, hung: true }
    let reading: Promise<T>
    try { reading = (held?.reading as Promise<T> | undefined) ?? read() } catch { return { failed: true } }
    let timer: ReturnType<typeof setTimeout> | undefined
    // Not unref'd: a snapshot is waiting on this timer, so it must hold the loop open until the wait ends.
    const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), AGENT_MODELS_WAIT) })
    try {
      const value = await Promise.race([reading, late])
      if (value !== 'late') { if (held) this.#slow.delete(key); return { value: value as T } }
      if (!held) {
        const entry: { reading: Promise<unknown>; since: number; result?: Bounded<unknown> } = { reading, since: now }
        this.#slow.set(key, entry)
        reading.then(value => { entry.result = { value } }, () => { entry.result = { failed: true } })
      }
      return { late: true }
    }
    catch { if (held) this.#slow.delete(key); return { failed: true } }
    finally { clearTimeout(timer) }
  }

  /** The agents a phone may start on: the default (which a start without an agent uses anyway), then the ready ones the desk knows, capped. */
  #agents(runtime: RuntimeId | null): RuntimeId[] {
    const startable = (one: RuntimeId) => this.#ports.seatName(one) !== null && String(one).length <= AGENT_ID
    const ready = [...new Set(this.#ports.readyRuntimes())].filter(one => one !== runtime && startable(one))
    return (runtime !== null && startable(runtime) ? [runtime, ...ready] : ready).slice(0, AGENTS)
  }

  /** The exact workspace-start roster, shared by host recovery candidate reads. */
  /** The person's open projects by the name a call may use, each name one folder. */
  openProjects(): readonly { readonly name: string; readonly root: string }[] {
    return [...this.#projectNames()].flatMap(([name, roots]) => roots.length === 1 ? [{ name, root: roots[0]! }] : [])
  }
  /** The same projects with where each folder is now, asked of the disk within a deadline (`folderPlace`). */
  async listedProjects(): Promise<readonly LeadListedProject[]> {
    return Promise.all(this.openProjects().map(async ({ name, root }) => { const { state, path } = await folderPlace(root); return { name, root: path, state } }))
  }
  /** A desk summary as the Lead reads it: a folder that is gone is no project, so its name is not one a call may use. */
  async offeredProjects(summary: LeadDeskSummary): Promise<LeadDeskSummary> {
    const gone = new Set((await this.listedProjects()).filter(one => one.state === 'gone').map(one => one.name))
    return { ...summary, open: (summary.open ?? []).filter(name => !gone.has(name)) }
  }
  /** The one folder a project's name means for a call that starts in it, or why it means none. */
  #folderOf(project: string): string {
    const matches = this.#projectNames().get(project) ?? []
    if (matches.length === 0) return refuse('That project is not available on this desk.')
    if (matches.length > 1) return refuse('More than one project has that name. Start it on the desk.')
    return matches[0]!
  }
  /** The models an agent offers, as a phone's picker lists them. */
  async modelsOf(runtime: RuntimeId): Promise<readonly { readonly id: string; readonly name: string }[]> {
    return modelChoices(await this.#ports.models(runtime)).map(({ id, name }) => ({ id, name }))
  }
  startableAgents(): readonly RuntimeId[] { return this.#agents(this.#ports.defaultRuntime()).filter(id => !this.#ports.agentProblem?.(id)) }

  /**
   * An agent's name where one is picked to start on, with the desk's number for an account whose name another has too.
   * Said as the sign-in page says it and never as a Usage row does ("Codex 2"): a phone that finds no row with the
   * agent's id takes one with its name, and a row it kept from an older desk may have that number for another account.
   */
  #choiceName(one: RuntimeId, unnamed: string): string {
    const shown = (id: RuntimeId): string => scrub(this.#ports.seatName(id) ?? '', 60) || unnamed
    const nth = this.#ports.accountNumber?.(one, shown) ?? null
    return nth === null ? shown(one) : `${shown(one)} (account ${nth})`
  }

  /**
   * An agent's models for a snapshot: the default agent's from the agent itself (started if it must be), another's as
   * the desk holds them, never by starting it. Neither is waited on past `AGENT_MODELS_WAIT`: a read still running
   * says `loading`, and one that failed names the problem, so a phone can say so before Start rather than show an
   * empty model list.
   */
  async #agentModels(one: RuntimeId, isDefault: boolean): Promise<AgentModels> {
    const key = String(one), name = this.#choiceName(one, 'This agent')
    // An agent whose read failed is not asked again for a while. The default agent's quick refusal is the exception:
    // it is asked every snapshot, as a start on it would be, so a sign-in fixed at the desk shows at once; a read of
    // it that hung waits like any other.
    const failed = this.#modelsFailed.get(key)
    if (failed !== undefined && this.#ports.now() - failed < AGENT_MODELS_RETRY) return { models: [], problem: modelsUnreadable(name) }
    const read = await this.#bounded(`models:${key}`, (): Promise<readonly ModelInfo[] | null> => isDefault ? this.#ports.models(one) : this.#ports.knownModels(one))
    if ('late' in read) return { models: [], loading: true }
    if ('failed' in read) {
      if (!isDefault || read.hung) this.#modelsFailed.set(key, this.#ports.now())
      return { models: [], problem: modelsUnreadable(name) }
    }
    this.#modelsFailed.delete(key)
    return { models: modelChoices(read.value ?? []) }
  }

  /** An agent's row, in a snapshot and as it is picked. */
  #agentRow(id: RuntimeId, isDefault: boolean, { models, loading, problem }: AgentModels): PhoneAgentChoice {
    return { id: String(id), name: this.#choiceName(id, 'Agent'), ...(this.#ports.agentChoice ? { agent: this.#ports.agentChoice(id) } : {}), ...brandKeyField(this.#ports.seatBrand?.(id)),
      models, ...(problem ? { unavailable: problem } : {}), ...(loading ? { loading } : {}), ...(isDefault ? { default: true as const } : {}) }
  }

  /** By agent. In memory only. */
  readonly #picked = new Map<string, PickedReads>()

  /**
   * What the agent a person is picking offers a new session. It is started for this, as the window starts one that is
   * picked. The answer waits no longer than a snapshot's does: `loading` until then, and the next ask joins the read.
   */
  async agentModels(params: HostParams<'workspace/agent/models'>): Promise<PhoneAgentModels> {
    const preferred = this.#ports.defaultRuntime(), id = this.#agents(preferred).find(one => String(one) === params.agent)
    if (id === undefined) return refuse('That agent is not available on this desk. Refresh and try again.')
    const cwd = params.project === undefined ? undefined : this.#folderOf(params.project)
    const made = await this.#readPicked(id, cwd)
    if (made === null) return this.#agentRow(id, id === preferred, { models: [], loading: true })
    if ('problem' in made) return this.#agentRow(id, id === preferred, { models: [], problem: scrub(made.problem, 200) || modelsUnreadable(this.#choiceName(id, 'This agent')) })
    return { ...this.#agentRow(id, id === preferred, { models: made.models }), ...(made.startDefaults && Object.keys(made.startDefaults).length ? { startDefaults: made.startDefaults } : {}) }
  }

  /** Null while it is still being read. A read of another folder, or under other saved choices, is waited out before its own is made. */
  async #readPicked(runtime: RuntimeId, cwd: string | undefined): Promise<PickedAgent | null> {
    const key = String(runtime), of = JSON.stringify([cwd ?? null, this.#ports.savedStartChoices?.(runtime) ?? ''])
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), AGENT_MODELS_WAIT) })
    const held: PickedReads = this.#picked.get(key) ?? { kept: new Map() }
    this.#picked.set(key, held)
    try {
      for (;;) {
        const kept = held.kept.get(of)
        if (kept && this.#ports.now() - kept.at < START_DEFAULTS_FRESH) return kept.made
        const reading = held.reading ??= { of, since: this.#ports.now(), made: this.#openPicked(runtime, cwd).then(made => {
          delete held.reading
          held.kept.delete(of)
          // What went wrong is said to whoever waited for it and not kept: the next ask looks again.
          if (!('problem' in made)) held.kept.set(of, { at: this.#ports.now(), made })
          for (const oldest of held.kept.keys()) if (held.kept.size > PICKED_KEPT) held.kept.delete(oldest)
          return made
        }) }
        const made = await Promise.race([reading.made, late])
        // One that hangs is said to have failed, and no other is started beside it.
        if (made === null) return this.#ports.now() - reading.since >= AGENT_MODELS_RETRY ? { problem: modelsUnreadable(this.#choiceName(runtime, 'This agent')) } : null
        if (reading.of === of) return made
      }
    } finally { clearTimeout(timer) }
  }

  /** Never rejects. Asks what a start asks before it opens a conversation, in its order. */
  async #openPicked(runtime: RuntimeId, cwd: string | undefined): Promise<PickedAgent> {
    const barred = (): string | undefined => this.#ports.agentProblem?.(runtime) ?? (this.#ports.awaitsSignIn?.(runtime) ? SIGN_IN_ON_COMPUTER : undefined)
    try { await this.#ports.checkAccount?.(runtime) } catch { return { problem: SIGN_IN_UNREAD } }
    // One that waits for a sign-in may open its page when it is started, and nobody is at the computer who asked.
    const before = barred()
    if (before) return { problem: before }
    try {
      let unread = false
      const startDefaults = await this.#ports.startDefaults?.(runtime, cwd === undefined ? {} : { cwd }).catch(() => { unread = true; return undefined })
      const models = modelChoices(await this.#ports.models(runtime)), after = barred()
      // An agent that could not be asked lists nothing, which is not the same as one that has nothing to choose from.
      if (after || (unread && models.length === 0)) return { problem: after ?? modelsUnreadable(this.#choiceName(runtime, 'This agent')) }
      this.#modelsFailed.delete(String(runtime))
      return { models, ...(startDefaults ? { startDefaults } : {}) }
    } catch { return { problem: barred() ?? modelsUnreadable(this.#choiceName(runtime, 'This agent')) } }
  }

  /** The last start defaults read, per agent and saved choices, and the read under way. In memory only. */
  readonly #startDefaults = new Map<string, { key: string; at: number; value: PhoneStartDefaults | null; reading?: Promise<PhoneStartDefaults | null>; since?: number }>()

  /**
   * What a start on the default agent uses when the phone picks nothing. A snapshot takes what was last read at once;
   * a read older than 15 seconds is refreshed in the background, so a slow or hung agent never holds a snapshot up.
   * Only the first read for an agent and its saved choices is waited for, and that for at most 2 seconds. Snapshots
   * that arrive together share one read, and no second read starts while one hangs.
   */
  async #startDefaultsOf(runtime: RuntimeId | null): Promise<PhoneStartDefaults | null> {
    if (runtime === null || !this.#ports.startDefaults) return null
    const id = String(runtime), key = this.#ports.savedStartChoices?.(runtime) ?? '', now = this.#ports.now()
    let held = this.#startDefaults.get(id)
    if (held && held.key !== key) { this.#startDefaults.delete(id); held = undefined }
    const read = () => {
      const entry = this.#startDefaults.get(id) ?? { key, at: 0, value: null }
      // One read at a time: a read that hangs is never joined by another, so a hung agent piles up nothing.
      if (entry.reading) return entry.reading
      const reading = this.#ports.startDefaults!(runtime).then(value => value, () => null).then(value => {
        const current = this.#startDefaults.get(id)
        // A read for saved choices that have since changed is dropped: the next snapshot reads the new ones.
        if (current && current.key === key) this.#startDefaults.set(id, { key, at: this.#ports.now(), value })
        return value
      })
      this.#startDefaults.set(id, { ...entry, key, reading, since: now })
      return reading
    }
    if (held && held.at > 0) {
      if (now - held.at >= START_DEFAULTS_FRESH) void read()
      return held.value
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), AGENT_MODELS_WAIT) })
    try {
      const value = await Promise.race([read(), late])
      // Given up on: later snapshots take "none" at once while the read goes on, instead of each waiting again.
      const entry = this.#startDefaults.get(id)
      if (entry && entry.key === key && entry.at === 0) this.#startDefaults.set(id, { ...entry, at: now })
      return value
    }
    finally { clearTimeout(timer) }
  }

  async #projectChoices(): Promise<PhoneProjectChoice[]> {
    let projects: Map<string, string>
    try { projects = new Map(this.openProjects().map(({ name, root }) => [name, root])) } catch { return [] }
    return Promise.all([...projects.keys()].sort().slice(0, 50).map(async name => {
      const root = projects.get(name)!
      const canStart = this.#ports.worktrees
      const read = canStart ? await this.#bounded(`worktree:${root}`, () => canStart.available(root)) : undefined
      return read && 'value' in read && read.value ? { name, worktree: true as const } : { name }
    }))
  }

  async snapshot(refreshUsage = false): Promise<PhoneWorkSnapshot> {
    const runtime = this.#ports.defaultRuntime()
    const ids = this.#agents(runtime)
    const reads = [...new Set(runtime ? [runtime, ...ids] : ids)]
    // Only the default agent is started for its models; a snapshot never starts any other agent. Nothing a cold agent
    // or a long usage scan does holds the snapshot (and with it the phone's Sessions list) past a short wait.
    const [items, usageRead, catalogues, work, autonomy, memory, inbox, teams, startDefaults, projectChoices] = await Promise.all([this.#ports.workspace.workItems(),
      this.#bounded(`usage:${refreshUsage}`, () => this.#ports.workspace.workUsage(refreshUsage)),
      Promise.all(reads.map(one => this.#agentModels(one, one === runtime))),
      this.#ports.leadWork?.().catch(() => null) ?? null, this.#ports.leadAutonomy?.().catch(() => null) ?? null,
      this.#ports.leadMemory?.().catch(() => null) ?? null, this.#ports.leadInbox?.().catch(() => null) ?? null,
      this.#ports.leadTeams?.().catch(() => []) ?? [], this.#startDefaultsOf(runtime), this.#projectChoices()])
    // The Inbox's needs-you Teams and chats no work item holds, so the phone's Work list counts what its Inbox counts.
    const waiting = work ? leadWorkWaiting(work, inbox && phoneInbox(inbox), leadTeamKey(teams)) : []
    const choices = new Map(reads.map((one, index) => [one, catalogues[index]!]))
    const models = runtime ? choices.get(runtime)!.models : []
    const usage = 'value' in usageRead ? usageRead.value : undefined
    const agents: PhoneAgentChoice[] = ids.map(id => {
      const read = choices.get(id)!, problem = this.#ports.agentProblem?.(id) ?? read.problem
      return this.#agentRow(id, id === runtime, { ...read, ...(problem ? { problem } : {}) })
    })
    let pluginJobs: import('@harnessdesk/protocol').PhoneJobRows | null = null
    try { pluginJobs = this.#ports.pluginJobs?.() ?? null } catch { /* A jobs list that cannot be read shows no rows. */ }
    const projects = projectChoices.map(({ name }) => name)
    // The person's switch, read fresh: off is said as false, so a phone offers the plan path only and says why.
    const startFlow = this.#ports.flowDoor ? await this.#ports.flowDoor.enabled().catch(() => false) && projects.length > 0 : undefined
    return {
      deskName: scrub(this.#ports.deskName(), 60) || 'Desk',
      items: await this.#withRuns(items), projects, ...(projectChoices.length ? { projectChoices } : {}),
      ...(usage ? { usage } : {}),
      ...('late' in usageRead ? { usageLoading: true as const } : {}),
      ...(work ? { work: phoneWorkBoard(work) } : {}),
      ...(autonomy ? { autonomy: phoneAutonomy(autonomy) } : {}),
      ...(memory ? { memory: phoneMemory(memory) } : {}),
      ...(waiting.length ? { workWaiting: waiting.map(entry => ({ ...entry, title: scrub(entry.title, 120) || 'Untitled' })) } : {}),
      ...(pluginJobs ? { pluginJobs } : {}),
      models, agents, flows: this.#ports.startTeam && projects.length > 0 ? [{ id: 'plan', name: 'Plan on desktop', seats: [] }] : [], commands: [],
      ...(startDefaults && Object.keys(startDefaults).length ? { startDefaults } : {}),
      capabilities: { ...CAPABILITIES, attach: ids.some(id => this.#ports.imageInput?.(id)), startTeam: !!this.#ports.startTeam && projects.length > 0, ...(startFlow === undefined ? {} : { startFlow }),
        // A phone's later actions: each said only where this desk can do it.
        steer: !!this.#ports.acts && !!this.#ports.steerTurn, queueNow: !!this.#ports.queueControl, tasks: true, markUnread: true,
        findings: !!this.#ports.teamRun, checkRetry: !!this.#ports.acts && !!this.#ports.teamRun, leadSteer: !!this.#ports.acts, choosePermissions: this.#ports.setOption !== undefined && this.#ports.liveOptions !== undefined,
        changeModel: !!this.#ports.setOption && !!this.#ports.liveOptions && !!this.#ports.holdCareful, delete: this.#ports.readyRuntimes().some(id => this.#ports.canDelete?.(id) === true), chooseModel: agents.some(agent => agent.models.length > 0 || agent.loading) || models.length > 0, chooseAgent: agents.length > 1 },
      threads: [],
    }
  }

  #context(runtime: RuntimeId): ThreadContext {
    return { home: this.#ports.home, seat: this.#ports.seatName(runtime) ?? 'Agent', ...(this.#ports.agentName ? { agent: this.#ports.agentName(runtime) } : {}), ...brandKeyField(this.#ports.seatBrand?.(runtime)), hasSecret: this.#ports.hasSecret }
  }

  /**
   * "<agent>:<session>" to a conversation of the person's own that this desk can show. With `seats`, a Team seat's
   * conversation too (`seat` says which it was).
   */
  #target(id: string, includeArchived = false, seats = false): { runtime: RuntimeId; session: SessionId; key: string; seat: boolean } {
    const at = id.indexOf(':')
    if (at <= 0 || at === id.length - 1 || id.length > 300) return refuse('That is not a session this desk can show.')
    const runtime = runtimeId(id.slice(0, at)), session = makeSessionId(id.slice(at + 1))
    if (this.#ports.seatName(runtime) === null) return refuse('That is not a session this desk can show.')
    // A seat stays a seat even where the index also counts it as the person's own: it never takes options or a
    // for-the-session grant from a phone.
    const seat = this.#ports.isSeat?.(runtime, session) === true
    if (this.#ports.isOwn(runtime, session, includeArchived)) return { runtime, session, key: `${runtime}:${session}`, seat }
    if (seats && seat) return { runtime, session, key: `${runtime}:${session}`, seat: true }
    return refuse('That is not a session this desk can show.')
  }

  sessionOpened(params: HostParams<'workspace/session/opened'>, handler: (params: HostParams<'session/opened'>) => null): null {
    const { runtime, session } = this.#target(params.id, true)
    return handler({ runtime, sessionId: session })
  }

  async sessionRename(params: HostParams<'workspace/session/rename'>, handler: (params: HostParams<'session/setTitle'>) => Promise<HostResult<'session/setTitle'>>) {
    const { runtime, session } = this.#target(params.id)
    return guarded(() => handler({ runtime, sessionId: session, title: params.title }))
  }

  async sessionArchive(params: HostParams<'workspace/session/archive'>, handler: (params: HostParams<'session/archive'>) => Promise<HostResult<'session/archive'>>) {
    const { runtime, session } = this.#target(params.id, !params.archived)
    return guarded(() => handler({ runtime, sessionId: session, archived: params.archived }))
  }

  async sessionPin(params: HostParams<'workspace/session/pin'>, handler: (params: HostParams<'session/pin'>) => Promise<HostResult<'session/pin'>>) {
    const { runtime, session } = this.#target(params.id)
    return guarded(() => handler({ runtime, sessionId: session, pinned: params.pinned }))
  }

  async sessionDelete(params: HostParams<'workspace/session/delete'>, handler: (params: HostParams<'session/delete'>) => Promise<HostResult<'session/delete'>>) {
    const { runtime, session } = this.#target(params.id, true)
    return guarded(() => handler({ runtime, sessionId: session }))
  }

  async threadPhotos(params: HostParams<'workspace/thread/photos'>): Promise<HostResult<'workspace/thread/photos'>> {
    const images: string[] = []
    const prefix = 'data:image/jpeg;base64,'
    const thread = await this.#projectThread(params, {
      onMessage: (row, content) => {
        if (row !== params.row) return
        for (const part of content) {
          if (part.type !== 'image' && part.type !== 'localImage') continue
          if (part.type !== 'image' || part.name !== 'Photo ' + (images.length + 1) || !part.url.startsWith(prefix)) break
          images.push(part.url.slice(prefix.length))
        }
      },
    })
    const message = thread.turns.find(turn => turn.id === params.row)
    if (message?.type !== 'you' || images.length !== message.attachments.length || !validPhonePhotos(images)) return { images: [] }
    return { images }
  }

  /** The session's change, read by the desk from its checkout: an agent that wrote its files with a script reports none. */
  async sessionChanges(params: HostParams<'workspace/session/changes'>, read: (address: { runtime: RuntimeId; sessionId: SessionId }, session: Session) => Promise<readonly { path: string; diff: string }[] | null>): Promise<HostResult<'workspace/session/changes'>> {
    const { runtime, session } = this.#target(params.id, true, true)
    // The desk may not have opened it since it started; what it keeps says which folder.
    const kept = { ...await guarded(() => this.#ports.read(runtime, session)), ...this.#ports.folder?.(runtime, session) }
    const files = await guarded(() => read({ runtime, sessionId: session }, kept))
    // What this phone may see can have changed while Git was read.
    this.#target(params.id, true, true)
    if (files === null) return refuse('This session has no change a phone can show. Open Review on the desk.')
    return checkoutChanges(files, kept.cwd, this.#ports.hasSecret)
  }

  async threadRead(params: { id: string }, admit?: DispatchAdmission<string>): Promise<PhoneWorkThread> {
    return this.#projectThread(params, { admit })
  }

  threadReadForPhone(params: HostParams<'workspace/thread/read'>): Promise<PhoneWorkThread> {
    return this.#projectThread(params, { showAnswerRoutes: true })
  }

  async #projectThread(params: HostParams<'workspace/thread/read'>, { admit, onMessage, showAnswerRoutes }: {
    admit?: DispatchAdmission<string>
    onMessage?: (row: string, content: readonly UserContent[]) => void
    showAnswerRoutes?: boolean
  }): Promise<PhoneWorkThread> {
    const { runtime, session, key } = this.#target(params.id, true, true)
    const read = await guarded(() => this.#ports.read(runtime, session, admit))
    await admit?.(read.cwd)
    this.#target(params.id, true, true)
    const live = this.#ports.live(runtime, session)
    const summary = this.#ports.summary(runtime, session)
    const now = this.#ports.now()
    const decided = [...this.#decided.values()]
      .filter(one => one.session === key && now - one.at < DECISION_TTL)
      .filter(one => !live.pending.some(approval => String(approval.id) === one.turn.id))
      .map(({ turn, turnId, itemId }) => ({ turn, turnId, itemId }))
    const control = await this.#ports.chatControl?.(key, read.cwd)
    const { seat } = this.#target(params.id, true, true)
    // Only what the desk already holds: reading a conversation never opens it, and an archived one is not offered.
    const options = this.#ports.setOption && !seat && !summary?.archived && !this.#ports.leadHolds?.(runtime, session) ? this.#ports.options?.(runtime, session) ?? read.options ?? null : null
    const permissions = options ? phoneSessionPermissions(options) : []
    // What it can change to, for a phone and not for the Lead, whose own read of a chat has no use for a list of models.
    const changeModel = options && showAnswerRoutes && this.#ports.holdCareful ? phoneSessionModels(options, await this.#catalogue(runtime)) : undefined
    // The model the session runs on, as its own list names it: a fact for the conversation's header, read whatever the
    // phone may set, and left out when the desk holds no list for the session.
    const model = phoneSessionModel(this.#ports.options?.(runtime, session) ?? read.options ?? null)
    // What waits to be sent, as the desk's strip lists it.
    const queue = live.queue ? phoneQueue(live.queue, now, seat) : null
    const thread = buildThread({
      ...(showAnswerRoutes && this.#ports.turnCommits ? { committed: this.#ports.turnCommits(runtime, session) } : {}),
      ...(onMessage ? { onMessage } : {}),
      // A Team seat is briefed in the person's place by the desk, which can hand it a diff: those words stay short and closely hidden.
      ...(showAnswerRoutes ? { projectAnswer: (text, item, own) => cleanedOnce(item, own ? seat ? scrubBrief : scrubWords : scrubAnswer, text, [read.cwd, summary?.repo?.root, this.#ports.home]) } : {}),
      ...(control ? { leadControl: control } : {}),
      ...(permissions.length ? { permissions } : {}),
      ...(model ? { model } : {}),
      ...(changeModel ? { changeModel } : {}),
      ...(queue ? { queue } : {}),
      // For what a phone sends back; the Lead reads this projection too, and its own stops name no turn.
      ...(showAnswerRoutes && live.turns?.length ? { turn: phoneTurnId(live.turns.at(-1)!) } : {}),
      ...(showAnswerRoutes && live.outlasted !== undefined ? { helpersOf: phoneTurnId(live.outlasted) } : {}),
      id: key, session: read, running: live.running, pending: live.pending, questionOptions: params.questionOptions === true,
      questionWaitOver: id => this.#ports.questionWaitOver?.(runtime, session, id) === true,
      project: summary?.repo ? folderName(summary.repo.root) : this.#openedProject(read.cwd), place: worktreeFacts(summary, read), title: summary?.title, ...(summary?.named ? { named: true as const } : {}), opening: summary?.preview, decided, answers: this.#ports.answers?.of(runtime, session),
    }, this.#context(runtime))
    return seat ? { ...thread, teamSeat: true, seatReplies: true } : thread
  }

  sessionsList(params: HostParams<'workspace/sessions/list'>): HostResult<'workspace/sessions/list'> {
    return this.#ports.workspace.workSessions(params)
  }

  /**
   * Words inside the conversations the phone lists: its own sessions (open or archived, as it asks) and, among the
   * open ones, the Teams whose seats it may open, each named by the id the phone lists it under. A line is redacted as
   * a thread's text is, and a match counts only where the words survive that, so a search never tells the phone of
   * words it could not read in the thread itself.
   */
  async sessionsSearch(params: HostParams<'phone/sessions/search'>): Promise<HostResult<'phone/sessions/search'>> {
    const archived = params.archived === true
    const search = this.#ports.transcripts
    if (!search) return { v: 1, hits: [], complete: true }
    const now = this.#ports.now
    const deadline = now() + SEARCH_TIME
    let timer: ReturnType<typeof setTimeout> | undefined
    const teamSeats = archived ? undefined : this.#ports.workspace.teamSeats?.()
    const seats = teamSeats
      ? await Promise.race([teamSeats, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), SEARCH_TIME) })])
        .finally(() => clearTimeout(timer))
      : new Map<string, string>()
    if (seats === null) return { v: 1, hits: [], complete: false }
    const needle = params.query.trim().replace(/\s+/g, ' ').toLowerCase()
    const listed = (runtime: string, id: string): { id: string; kind: 'session' | 'team' } | null => {
      const team = seats.get(`${runtime}\u0000${id}`)
      if (team !== undefined) return { id: team, kind: 'team' }
      const agent = runtimeId(runtime), session = makeSessionId(id)
      if (this.#ports.seatName(agent) === null || !this.#ports.isOwn(agent, session, archived)) return null
      return (this.#ports.summary(agent, session)?.archived === true) === archived ? { id: `${runtime}:${id}`, kind: 'session' } : null
    }
    // A Team is one row on the phone however many of its seats matched.
    const named = new Map<string, { id: string; kind: 'session' | 'team' } | null>()
    const shown = new Set<string>()
    const { hits, complete } = await search.searchMessages(needle, {
      limit: Math.min(params.limit ?? SEARCH_HITS, 50), deadline, now,
      accept: (runtime, id) => {
        const key = `${runtime}:${id}`
        if (!named.has(key)) named.set(key, listed(runtime, id))
        const row = named.get(key)
        return row !== null && row !== undefined && !shown.has(row.id)
      },
      // The message as its thread shows it: a value hidden there as a whole stays hidden when one of its lines matches.
      view: message => scrubText(message, Infinity),
      pick: found => {
        const row = named.get(`${found.runtime}:${found.id}`)
        const clipped = row && !shown.has(row.id) ? searchLine(scrub(found.line, Infinity), needle) : null
        if (!row || !clipped) return null
        shown.add(row.id)
        return { id: row.id, kind: row.kind, ...clipped, role: found.role }
      },
    })
    return { v: 1, hits, complete }
  }

  /** Scrub before comparing, so every advertised name round-trips and redaction cannot hide an ambiguity. */
  #openedProject(cwd: string): string | null {
    try {
      for (const [name, roots] of this.#projectNames()) if (roots.length === 1 && roots[0] === cwd) return name
    } catch { /* An unreadable folder list conveys no project. */ }
    return null
  }

  /** The names an account assistant is told the projects by (`AssistantProjects`): none of a folder it may not work in. */
  assistantProjects(): AssistantProjects {
    const open = this.#ports.assistantProjects?.() ?? []
    const offered = new Map([...this.#projectNames(true)].flatMap(([name, roots]) => roots.length === 1 ? [[name, roots[0]!] as const] : []))
    const nameOf = new Map([...offered].map(([name, root]) => [root, name]))
    const told = new Map<string, string | null>()
    return {
      offered: [...offered.keys()].sort().slice(0, 50),
      // By the folder, never by its name: a project that is closed can have the name of another that is open.
      of: folder => {
        const known = told.get(folder)
        if (known !== undefined) return known
        const at = canonicalPath(folder), held = open.filter(one => one.places.some(place => samePath(place, at)))
        // One project goes by the name a call may use. Several open folders of one repository go by the name they share.
        const names = new Set(held.length === 1 ? [nameOf.get(held[0]!.root) ?? ''] : held.map(one => scrubName(one.name, 60)))
        const name = names.size === 1 ? [...names][0]! || null : null
        told.set(folder, name)
        return name
      },
    }
  }

  /** What tells an assistant two projects of one name apart is made with: this desk's while it runs, and told to nobody. */
  readonly #suffixes = randomBytes(32)

  #projectNames(assistant = false): Map<string, string[]> {
    const names = new Map<string, string[]>()
    const open = assistant ? this.#ports.assistantProjects?.() ?? []
      : [...new Set(this.#ports.projectRoots())].map(root => ({ root, name: this.#ports.projectName?.(root) ?? folderName(root) ?? '' }))
    for (const { root, name: called } of open) {
      const name = scrubName(called, 60)
      if (!name) continue
      const roots = names.get(name) ?? []
      roots.push(root)
      names.set(name, roots)
    }
    // Keep the bare name ambiguous. A qualified choice must still match a currently admitted root.
    for (const [name, roots] of [...names]) {
      if (roots.length < 2 || name.includes('…')) continue
      for (const root of roots) {
        // An assistant's answers are read on the way, so its suffix cannot be checked against a guess of the folder.
        const suffix = (assistant ? createHmac('sha256', this.#suffixes) : createHash('sha256')).update(root).digest('hex').slice(0, 8)
        const key = `${name} · ${suffix}`
        names.set(key, [...(names.get(key) ?? []), root])
      }
    }
    return names
  }

  async teamStart(params: HostParams<'workspace/team/start'>): Promise<HostResult<'workspace/team/start'>> {
    // A saved Flow started as a Team run: any Flow but the plan path, and the plan path's name when it carries a key.
    if (params.flow !== 'plan' || params.key !== undefined) return this.#flowStart(params)
    const roots = this.#projectNames().get(params.project)
    if (!this.#ports.startTeam || roots?.length !== 1 || !params.goal.trim())
      return refuse('Choose a current project and enter a team goal.')
    return guarded(async () => ({ id: await this.#ports.startTeam!(roots[0]!, params.goal.trim()) }))
  }

  /** The one admitted root a project name stands for now to this device, or null when none or several do. */
  #projectRoot(project: string, device: string): string | null {
    try {
      const roots = this.#projectNames(this.#ports.deviceKind?.(device) === 'assistant').get(project)
      return roots?.length === 1 ? roots[0]! : null
    } catch { return null }
  }

  /**
   * The paired phone a call came from, as the link filled it in: its own id and the name it is called. The window
   * sends neither, and a saved Flow is not started this way from there.
   */
  #caller(params: { readonly device?: { readonly label: string }; readonly phone?: string }, otherwise = 'Only a paired phone starts a saved Flow this way.'): PhoneCallerDevice {
    if (!params.phone) return refuse(otherwise)
    return { id: params.phone, name: params.device?.label ?? 'Phone' }
  }

  #door(device: string): PhoneFlowDoor {
    return this.#ports.flowDoorOf?.(device) ?? this.#ports.flowDoor ?? refuse('This computer cannot start a saved Flow for a phone.')
  }

  static readonly #PROJECT_GONE = { problem: 'That project is not open on the computer now, or more than one has its name.', code: 'projectGone' as const }

  async teamFlows(params: HostParams<'workspace/team/flows'>): Promise<HostResult<'workspace/team/flows'>> {
    const device = params.phone ?? '', door = this.#door(device), root = this.#projectRoot(params.project, device)
    // The switch is said first: an off desk says so whatever project the phone named.
    return guarded(async () => {
      if (!await door.enabled(device)) return door.flows('', device)
      if (root === null) return { flows: [], ...PhoneWork.#PROJECT_GONE }
      return door.flows(root, device)
    })
  }

  async teamPreview(params: HostParams<'workspace/team/preview'>): Promise<HostResult<'workspace/team/preview'>> {
    const device = this.#caller(params), door = this.#door(device.id), root = this.#projectRoot(params.project, device.id)
    // A failure of the desk's own (a file it could not read or write) is said without its paths, as every other is.
    return guarded(async () => {
      if (root === null && await door.enabled(device.id)) return { key: params.key, ...PhoneWork.#PROJECT_GONE }
      return door.preview(device, root ?? '', params.project, params)
    })
  }

  async #flowStart(params: HostParams<'workspace/team/start'>): Promise<HostResult<'workspace/team/start'>> {
    const device = this.#caller(params), door = this.#door(device.id)
    if (params.key === undefined) return refuse('A saved Flow starts from a preview: send the key it was previewed with.')
    const root = this.#projectRoot(params.project, device.id)
    // A key already answered is answered again whatever became of the project since.
    const key = params.key
    return guarded(() => door.start(device, root, params.project, { flow: params.flow, goal: params.goal, key }))
  }

  async teamReceipt(params: HostParams<'workspace/team/receipt'>): Promise<HostResult<'workspace/team/receipt'>> {
    const device = this.#caller(params), door = this.#door(device.id)
    return guarded(() => door.receipt(device, params.key))
  }

  /**
   * What the Team's seats wait on the person for. Only a seat whose conversation the phone may open is asked about, and
   * each ask carries what the existing answer calls take: the conversation, and the request's phone id.
   */
  #asks(source: PhoneTeamRunSource): PhoneRunNeed[] {
    const needs: PhoneRunNeed[] = []
    for (const seat of source.seats) {
      if (this.#ports.isSeat?.(seat.runtime, seat.session) !== true) continue
      const live = this.#ports.live(seat.runtime, seat.session)
      const session = `${seat.runtime}:${seat.session}`, name = scrub(seat.name, 60) || 'A seat'
      const counts = new Map<string, number>()
      for (const approval of live.pending) {
        const raw = String(approval.id), occurrence = counts.get(raw) ?? 0
        counts.set(raw, occurrence + 1)
        const question = questionCard(approval)
        if (question) {
          const asked = scrub(question.questions[0]?.prompt ?? '', 200)
          needs.push({ kind: 'question', title: `${name} asks a question`, ...(asked ? { detail: asked } : {}), session, request: question.id })
          continue
        }
        const assessed = assessApproval(approval, live.cwd, this.#context(seat.runtime))
        // A question the phone has no card for is answered where it can be read whole.
        if (!assessed) { needs.push({ kind: 'desk', title: `${name} asks something a phone cannot answer`, detail: 'Answer it at the computer.' }); continue }
        const detail = scrub(assessed.turn.command || assessed.turn.why, 200)
        needs.push({
          kind: 'approval', title: `${name}: ${assessed.turn.title}`, ...(detail ? { detail } : {}), session,
          request: phoneApprovalId(raw, occurrence), risk: answerableAsLowRisk(assessed) ? 'low' : 'high',
        })
      }
    }
    return needs.slice(0, RUN_ASKS)
  }

  /** The seats that wait for the person now: an approval or a question, answerable from a phone or not, and what the host says. */
  #waiting(source: PhoneTeamRunSource): ReadonlySet<string> {
    return new Set([...source.facts.waiting ?? [], ...source.seats.filter(seat => this.#ports.isSeat?.(seat.runtime, seat.session) === true &&
      this.#ports.live(seat.runtime, seat.session).pending.length > 0).map(seat => seat.id)])
  }

  /** `brief`: for the snapshot, which may take a git read or an evidence read made a moment ago; a page reads fresh. */
  async #teamRun(team: string, brief = false): Promise<{ readonly run: PhoneTeamRun; readonly source: PhoneTeamRunSource }> {
    const read = this.#ports.teamRun
    if (!read || !identifier(team)) return refuse(NO_TEAM_RUN)
    const source = await guarded(() => read(team, brief))
    const run = source ? phoneTeamRun({ ...source.facts, asks: this.#asks(source), waiting: this.#waiting(source) }) : null
    if (!source || !run) return refuse(NO_TEAM_RUN)
    return { run, source }
  }

  /** The Team's latest Flow run, every state derived from what the host recorded. */
  async teamRunRead(params: HostParams<'workspace/team/run/read'>): Promise<HostResult<'workspace/team/run/read'>> {
    const { run, source } = await this.#teamRun(params.id), { phone } = params
    if (!phone || this.#ports.deviceKind?.(phone) === 'assistant') return run
    const door = this.#ports.flowDoorOf?.(phone) ?? this.#ports.flowDoor
    // What `teamStop` would do for this device now, and nothing it would refuse.
    const canStop = !!this.#ports.stopTeamRun && this.#ports.runOf?.(run.run)?.state === 'running' && door?.mayRun(phone) === true
    const again = door ? await this.#again(phone, door, run, source) : null
    const { why: said, ...rest } = run, why = said && !again ? withoutRunAgain(said) : said
    return { ...rest, ...(why ? { why } : {}), ...(canStop ? { canStop } : {}), ...(again ? { canRunAgain: true, again } : {}) }
  }

  /** The start that does a Run's work again, for one that stands still or ended short of its end, as this device would name it. */
  async #again(device: string, door: PhoneFlowDoor, run: PhoneTeamRun, { ran, facts: { execution } }: PhoneTeamRunSource): Promise<PhoneTeamRun['again'] | null> {
    if (!ran || execution.state === 'running' || execution.end?.kind === 'complete' || run.landing !== 'not-ready') return null
    try {
      const open = [...this.#projectNames()].find(([, roots]) => roots.length === 1 && sameCanonicalPath(roots[0]!, ran.root))
      const flow = open && await door.again(device, open[1][0]!, ran)
      return flow ? { project: open[0], ...flow } : null
    } catch { return null }
  }

  /** The Run's change: the writing seat's, read by the desk from that seat's own checkout, as a session's change is. */
  async teamChanges(params: HostParams<'workspace/team/changes'>, read: Parameters<PhoneWork['sessionChanges']>[1]): Promise<HostResult<'workspace/team/changes'>> {
    const { source } = await this.#teamRun(params.id)
    const writer = source.writer
    if (!writer) return refuse(source.facts.subject.candidates > 1 ? 'This Team has more than one candidate. Compare them on the desk.' : 'This Team has no change yet.')
    return this.sessionChanges({ id: `${writer.runtime}:${writer.session}` }, read)
  }

  /** Stops the Team's Run for the phone that asks, once per key, with a reason that names the phone. */
  async teamStop(params: HostParams<'workspace/team/stop'>): Promise<HostResult<'workspace/team/stop'>> {
    const device = this.#caller(params), door = this.#door(device.id), stop = this.#ports.stopTeamRun, of = this.#ports.runOf
    if (!stop || !of) return refuse('Stop this Run on the desk.')
    // The Run the phone names, which is the one the person was looking at when they asked: never whichever Run the
    // Team is on by the time the call arrives, or arrives again.
    const held = this.#ports.heldDevice?.(device.id), name = scrub(device.name, 40)
    const via: FlowStoppedVia = { via: 'phone', client: device.id, ...(name ? { name } : {}) }
    return guarded(() => door.stop(device, params.id, params.run, params.key, { of, stop: async run => { asked(held); await stop(run, `Stopped from ${name || 'a phone'}`, via) } }))
  }

  // ------------------------------------------------------------------ later actions (docs/phone-actions.md)

  /**
   * What a request of this device's came to, in that call's own answer, for a device that may not make the call any
   * more and asks again with the key it used. Only what `PhoneActs` wrote down for this device, this key, this action
   * and this target, since it was let in (`since`); null for all else. Nothing is done and no agent is asked. Each of
   * these answers says no more than Read shows: that words went, or the id of a conversation or a Run. A reply to the
   * Lead's worker is not here: its answer is the Lead's window as it is now, which is not what was written down.
   */
  async earlier(device: string, since: number, method: string, params: unknown): Promise<{ readonly answer: unknown } | null> {
    const acts = this.#ports.acts, isFor = Object.hasOwn(KEY_IS_FOR, method) ? KEY_IS_FOR[method as keyof typeof KEY_IS_FOR] : undefined
    const key = (params as { readonly key?: string }).key
    if (!acts || !isFor || key === undefined) return null
    const came = await acts.kept(device, key, ...(isFor as (params: unknown) => readonly [string, string])(params), since)
    if (!came) return null
    // Dressed as each call dresses what it finds in the record.
    if (method === 'workspace/team/check/retry') return { answer: { key, ...came } }
    if (method === 'workspace/session/start' || method === 'workspace/session/continueInCopy') return { answer: 'id' in came ? came : { id: '', ...came } }
    return { answer: came }
  }

  /**
   * Adds the person's words to the turn that is running in a session or Team seat, once per key. The session keeps
   * its present permissions. With no turn running, or an agent that cannot take words while it works, nothing is
   * sent and the device keeps the words.
   */
  async sessionSteer(params: HostParams<'workspace/session/steer'>): Promise<HostResult<'workspace/session/steer'>> {
    const device = this.#caller(params, ONLY_A_PHONE), acts = this.#ports.acts, steer = this.#ports.steerTurn
    if (!acts || !steer) return refuse('Add to a running turn on the desk.')
    const held = this.#ports.heldDevice?.(device.id)
    return guarded(() => acts.once<HostResult<'workspace/session/steer'>>(device.id, params.key, ...KEY_IS_FOR['workspace/session/steer'](params), async () => {
      // Looked for only when there is something to do: what a key came to is answered from the record, whatever has
      // become of the session since.
      const { runtime, session } = this.#target(params.id, false, true)
      if (this.#ports.leadHolds?.(runtime, session)) return said('leadHolds', 'The Lead is managing this conversation. Take it over on the desk to add to its turn.')
      const turn = this.#runningTurn(runtime, session, params.turn)
      if (!this.#ports.live(runtime, session).running || turn === null) return said('notRunning', TURN_ENDED)
      if (!this.#ports.steers?.(runtime)) return said('cannotSteer', 'This agent cannot take words while it works. Send them as a reply and they wait for the turn to end.')
      const asks = await this.#asksFirst(device.id, runtime, session, true)
      this.#target(params.id, false, true)
      // From here the words may leave. The key is freed only when it is known that they did not: the turn was over
      // before it could take them, or they were refused. An agent that did not confirm, or went away, may have taken
      // them: that stays unsettled, and the phone is told to look before it sends them again.
      let outcome: Awaited<ReturnType<typeof steer>>, began = false
      try { outcome = await steer({ runtime, sessionId: session, text: params.text, ...(turn !== undefined ? { turn } : {}) }, stillHeld(held, () => { began = true }, asks), this.#chatSender(device.id)) } catch (error) {
        // Refused before they left: what the device may do was taken back while the turn was being reached.
        if (!began && error instanceof PhoneWorkRefusal) throw error
        throw new PhoneActUnsettled()
      }
      if (outcome === 'ended') return said('notRunning', TURN_ENDED)
      if (outcome !== 'added') return said('failed', scrub(outcome.refused, 200) || 'The desk could not add that.')
      return { state: 'added' }
    }))
  }

  /** The opposite of `sessionOpened`: the desk's list shows the session unread again. */
  sessionUnread(params: HostParams<'workspace/session/unread'>, handler: (params: HostParams<'session/markUnread'>) => null): null {
    const { runtime, session } = this.#target(params.id, true)
    return handler({ runtime, sessionId: session })
  }

  /** A session's background tasks, named and never with their output: agent output is read in the conversation. */
  async sessionTasks(params: HostParams<'workspace/session/tasks'>, list: (address: { runtime: RuntimeId; sessionId: SessionId }) => Promise<readonly BackgroundTask[]>): Promise<HostResult<'workspace/session/tasks'>> {
    const { runtime, session } = this.#target(params.id)
    const listed = phoneTasks(await guarded(() => list({ runtime, sessionId: session })))
    return { tasks: listed.slice(0, TASKS_LISTED), more: Math.max(0, listed.length - TASKS_LISTED) }
  }

  /**
   * Stops one background task: the one that was listed. The desk reads the list again and stops the task only when
   * the id still names the task the token was made for, since an agent can use an id again.
   */
  async sessionTaskStop(params: HostParams<'workspace/session/task/stop'>, list: Parameters<PhoneWork['sessionTasks']>[1],
    stop: (address: { runtime: RuntimeId; sessionId: SessionId; taskId: string }) => Promise<{ readonly stopped: boolean }>): Promise<HostResult<'workspace/session/task/stop'>> {
    const { runtime, session } = this.#target(params.id)
    return guarded(async () => {
      const find = async () => (await list({ runtime, sessionId: session })).find(task => task.id === params.task)
      const task = await find()
      if (!task) return { state: 'gone' as const }
      if (phoneTaskToken(task) !== params.token) return said('taskChanged', 'That task is no longer the one listed. Read the list again.')
      if (task.state !== 'running') return { state: 'gone' as const }
      this.#target(params.id)
      const { stopped } = await stop({ runtime, sessionId: session, taskId: task.id })
      if (stopped) return { state: 'stopped' as const }
      // Not stopped: it ended by itself meanwhile, or this agent cannot stop one.
      return (await find())?.state === 'running' ? said('cannotStop', 'This agent could not stop that task. Stop it on the desk.') : { state: 'gone' as const }
    })
  }

  /**
   * A review's findings for a Team. While a review round is still out its
   * findings stay unseen, here as for the reviewers, so the list is empty and says so.
   */
  async teamFindings(params: HostParams<'workspace/team/findings'>, read: {
    /** One page of the Goal's ledger, oldest first, of what holds the round, what is open, or all of it. */
    readonly list: (goal: string, filter: 'blocking' | 'open' | 'all', cursor?: string) => Promise<FindingPage>
    /** Whether any round of the Goal is still out, of any of its runs: the list is the whole Goal's. */
    readonly sealed: (goal: string) => Promise<boolean> | boolean
    readonly run: (goal: string, run: string) => Promise<FindingRunView>
  }): Promise<HostResult<'workspace/team/findings'>> {
    const none = { run: null, open: 0, blocking: 0, sealed: false, findings: [], more: 0 }
    const team = await this.#teamRun(params.id).catch(() => null)
    if (!team) {
      // No Flow run of the current format: nothing was reviewed here in a way that leaves findings.
      if (!this.#ports.teamRun || !identifier(params.id)) return refuse(NO_TEAM_RUN)
      return none
    }
    const goal = team.source.facts.execution.goal, run = team.source.facts.execution.id
    return guarded(async () => {
      // A seal that cannot be read is not an open round: nothing is sent, and the page says why.
      let sealed: boolean
      try { sealed = await read.sealed(goal) } catch { return { run, open: null, blocking: null, sealed: false, findings: [], more: 0, problem: SEAL_UNREAD } }
      // What holds the round is read first, then what is open, then the rest, each by the ledger's own filter and
      // through its pages: the ledger answers oldest first, so the first page alone would miss a long Goal's newest.
      const rows = new Map<string, FindingView>()
      let totals: FindingPage['totals'] | undefined, problem: string | null = null
      for (const filter of ['blocking', 'open', 'all'] as const) {
        let cursor: string | undefined, kept: FindingView[] = []
        for (let page = 0; page < FINDING_PAGES; page++) {
          const got = await read.list(goal, filter, cursor)
          if (totals === undefined) totals = got.totals
          problem ??= got.problem
          kept = kept.concat(got.rows)
          if (!got.next || sealed) break
          cursor = got.next
        }
        // The newest of each kind first, so a list that is cut keeps them.
        for (const row of kept.reverse()) if (!rows.has(String(row.id))) rows.set(String(row.id), row)
        if (sealed || rows.size >= FINDINGS_LISTED) break
      }
      const base = { run, open: totals?.open ?? null, blocking: totals?.blocking ?? null, ...(problem ? { problem: scrub(problem, 200) } : {}) }
      if (sealed) return { ...base, sealed: true, findings: [], more: 0 }
      // Waiting findings are read directly from this Run, so paging the ledger cannot hide a decision.
      const view = problem ? null : await read.run(goal, run).catch(() => null)
      const waiting = view && !view.undecidable && !view.embargoed ? view.waitingFindings ?? [] : []
      const pending = new Set(waiting.map(row => row.id))
      const findings = phoneFindings([...waiting, ...[...rows.values()].filter(row => !pending.has(row.id))], pending)
      const shown = findings.slice(0, FINDINGS_LISTED)
      return { ...base, sealed: false, ...(view && waiting.length ? { stamp: view.stamp } : {}), findings: shown, more: Math.max(0, (totals?.all ?? findings.length) - shown.length) }
    })
  }

  /** A decision on the latest Run's waiting findings, once per device key. */
  async teamFindingsDecide(params: HostParams<'workspace/team/findings/decide'>, desk: {
    readonly latest: (team: string) => string | undefined
    readonly sealed: (goal: string) => boolean
    readonly run: (goal: string, run: string) => Promise<FindingRunView>
    readonly decide: (input: HostParams<'finding/decide'>, options: { beforeWrite: () => void }) => Promise<FindingRunView>
  }): Promise<HostResult<'workspace/team/findings/decide'>> {
    const device = this.#caller(params, ONLY_A_PHONE), acts = this.#ports.acts
    if (!acts) return said('failed', 'Decide these findings on the computer.')
    const back = [...params.back].sort(), dismiss = [...params.dismiss].sort()
    const changed = said('previewGone', 'The findings changed since you read them. Read them again.')
    const held = this.#ports.heldDevice?.(device.id)
    return acts.once<{ readonly state: 'decided' }>(device.id, params.key, ...KEY_IS_FOR['workspace/team/findings/decide'](params), async () => {
      let began = false
      try {
        const run = identifier(params.id) ? desk.latest(params.id) : undefined
        if (!run || desk.sealed(params.id)) return changed
        const view = await desk.run(params.id, run)
        if (view.goal !== params.id || view.stamp !== params.stamp || view.undecidable || view.embargoed) return changed
        const waiting = new Map((view.waitingFindings ?? []).map(finding => [phoneFindingId(finding.id), finding]))
        const selected = [...back, ...dismiss]
        if (!selected.length || new Set(selected).size !== selected.length || selected.some(id => !waiting.has(id))) return changed
        if (dismiss.some(id => waiting.get(id)?.category === 'security')) return said('failed', 'Dismiss a security finding on the computer.')
        await desk.decide({ goal: view.goal, run, round: view.round, stamp: view.stamp, reason: '',
          action: { kind: 'decide-findings', back: back.map(id => waiting.get(id)!.id), dismiss: dismiss.map(id => waiting.get(id)!.id) },
        }, { beforeWrite: () => {
          asked(held)
          if (desk.latest(params.id) !== run || desk.sealed(params.id)) throw new Error(changed.problem)
          began = true
        } })
        return { state: 'decided' }
      } catch (error) {
        if (began) throw new PhoneActUnsettled()
        if (error instanceof NoLongerHeld) return said('failed', 'This device can no longer start work.')
        return changed
      }
    })
  }

  /** The check card of the Team's latest Run that has this name, when that Run has one. */
  #checkCard(source: PhoneTeamRunSource, check: string): { readonly run: string; readonly card: number } | null {
    const execution = source.facts.execution
    const policy = execution.document?.format === 'agents' ? execution.document.flow : null
    const role = policy?.roles.find(one => one.kind === 'check' && (scrub(one.id, 60) || 'check') === check)
    const round = role ? [...execution.rounds].reverse().find(one => one.role === role.id) : undefined
    const card = round?.cards.at(-1)
    return card === undefined ? null : { run: execution.id, card }
  }

  /**
   * What running a check of the Team's Run again would do, for a phone to show before the person asks for it: the
   * exact command the Flow already has and the commit its checkout is on now. The phone sends a name and never a
   * command. The desk decides whether the check can run again, as it does for its own window, and keeps the look under
   * this phone's key.
   */
  async teamCheckPreview(params: HostParams<'workspace/team/check/preview'>, look: (run: string, card: number) => Promise<PhoneCheckLook>): Promise<HostResult<'workspace/team/check/preview'>> {
    const device = this.#caller(params, ONLY_A_PHONE), key = params.key
    const { source } = await this.#teamRun(params.id)
    const found = this.#checkCard(source, params.check)
    if (!found) return { key, ...said('noCheck', 'This Team’s Run has no check by that name.') }
    let seen: PhoneCheckLook
    try { seen = await look(found.run, found.card) } catch (error) {
      return { key, ...said('checkBusy', scrub(error instanceof Error ? error.message : '', 200) || 'This check cannot be run again now.') }
    }
    if (scrubTextStrict(seen.command, CHECK_COMMAND) !== tidyText(seen.command)) {
      return { key, ...said('commandHidden', 'This check’s command cannot be shown whole on a phone. Run it again on the desk.') }
    }
    const expiresAt = this.#ports.now() + CHECK_LOOK_MS
    for (const [slot, held] of this.#checkLooks) if (held.expiresAt <= this.#ports.now()) this.#checkLooks.delete(slot)
    if (this.#checkLooks.size >= CHECK_LOOKS_HELD) this.#checkLooks.delete(this.#checkLooks.keys().next().value!)
    this.#checkLooks.set(`${device.id}\u0000${key}`, { team: params.id, check: params.check, run: found.run, card: found.card, token: seen.token, expiresAt })
    return { key, check: params.check, command: scrubTextStrict(seen.command, CHECK_COMMAND), commit: seen.commit, timeout: seen.timeout, expiresAt }
  }

  /** Runs the looked-at check again, once per key. The token of the look is the desk's own: the phone never holds it. */
  async teamCheckRetry(params: HostParams<'workspace/team/check/retry'>, retry: (run: string, card: number, token: string, stillAllowed?: () => void) => Promise<unknown>): Promise<HostResult<'workspace/team/check/retry'>> {
    const device = this.#caller(params, ONLY_A_PHONE), key = params.key, acts = this.#ports.acts
    if (!acts) return refuse('Run this check again on the desk.')
    const still = this.#ports.heldDevice?.(device.id)
    const slot = `${device.id}\u0000${key}`
    const answer = await guarded(() => acts.once<{ readonly state: 'started'; readonly run: string }>(device.id, key, ...KEY_IS_FOR['workspace/team/check/retry'](params), async () => {
      const held = this.#checkLooks.get(slot)
      if (!held || held.expiresAt <= this.#ports.now() || held.team !== params.id || held.check !== params.check) return said('previewGone', LOOK_AGAIN)
      // Still that Team's latest Run and that check's card: a newer Run, or a later round of the check, is looked at again.
      const now = this.#checkCard((await this.#teamRun(params.id)).source, params.check)
      if (!now || now.run !== held.run || now.card !== held.card) { this.#checkLooks.delete(slot); return said('previewGone', LOOK_AGAIN) }
      this.#checkLooks.delete(slot)
      try { await retry(held.run, held.card, held.token, still && (() => asked(still))) } catch (error) {
        if (error instanceof NoLongerHeld) throw error
        const message = error instanceof Error ? error.message : ''
        return /changed/i.test(message) ? said('previewGone', LOOK_AGAIN) : said('checkBusy', scrub(message, 200) || 'This check cannot be run again now.')
      }
      return { state: 'started', run: held.run }
    }))
    return { key, ...answer }
  }

  /**
   * Words for the worker the Lead has running on the goal in hand, once per key. The answer is the Lead's window; a
   * repeat of a key that already sent answers the window as it is now.
   */
  async leadSteer(params: HostParams<'lead/steer'>, steer: (params: { readonly text: string }) => Promise<HostResult<'lead/steer'>>, read: () => Promise<HostResult<'lead/steer'>>): Promise<HostResult<'lead/steer'>> {
    const device = this.#caller(params, ONLY_A_PHONE), acts = this.#ports.acts
    if (!acts || params.key === undefined) return refuse('Send a key with words for the Lead’s worker.')
    let window: HostResult<'lead/steer'> | null = null
    // The Lead's own refusal keeps its code: nothing was sent, and the key is free. Every refusal of the Lead's has a
    // code. A failure without one does not say the words stayed here (a worker that may have taken them, a fault
    // after they went), so the key stays taken and the phone is told to look before sending again.
    const answer = await acts.once<{ readonly state: 'sent' }>(device.id, params.key, 'lead-steer', 'lead', async () => {
      try { window = await steer({ text: params.text }) } catch (error) {
        if (typeof (error as { readonly wireCode?: unknown } | null)?.wireCode !== 'string') throw new PhoneActUnsettled()
        throw error
      }
      return { state: 'sent' }
    })
    if ('code' in answer) throw Object.assign(new PhoneWorkRefusal(answer.problem), { wireCode: answer.code })
    return window ?? read()
  }

  /**
   * The snapshot's Team items with each Run's light state, for the most recently changed Teams. The same derivation as
   * the page (`workspace/team/run/read`), so the list never says more than the page would. A Run that cannot be read
   * leaves its Team as it was.
   */
  async #withRuns(items: readonly PhoneWorkItem[]): Promise<PhoneWorkItem[]> {
    if (!this.#ports.teamRun) return [...items]
    const teams = items.filter(item => item.kind === 'team' && item.team !== undefined).slice(0, RUN_TEAMS)
    const lights = new Map(await Promise.all(teams.map(async item =>
      [item.id, await this.#teamRun(item.id, true).then(({ run }) => phoneTeamRunLight(run), () => null)] as const)))
    return items.map(item => {
      const run = lights.get(item.id)
      return run && item.team ? { ...item, team: { ...item.team, run } } : item
    })
  }

  #content(params: { text: string; images?: readonly string[] }): UserContent[] {
    return [{ type: 'text', text: params.text }, ...(params.images ?? []).map((data, i) => ({
      type: 'image' as const, name: 'Photo ' + (i + 1), url: 'data:image/jpeg;base64,' + data,
    }))]
  }

  /** Whose words these are: a browser's and an assistant's are not a phone's. */
  #chatSender(device: string | undefined): 'phone' | 'desktop' {
    return device !== undefined && (this.#ports.deviceKind?.(device) ?? 'phone') === 'phone' ? 'phone' : 'desktop'
  }

  /** A start, once per key when there is one. A key in use elsewhere, or a start that may have been made, is said and not tried again. */
  async sessionStart(params: HostParams<'workspace/session/start'>): Promise<HostResult<'workspace/session/start'>> {
    const { key, device: _device, phone, ...start } = params
    const held = phone === undefined ? undefined : this.#ports.heldSessionStart?.(phone)
    if (key === undefined) return this.#sessionStart(start, true, { sender: this.#chatSender(phone),
      ...(held ? { effectStarted: stillHeld(held), firstMessage: stillHeld(held) } : {}) })
    const device = this.#caller(params, ONLY_A_PHONE), acts = this.#ports.acts
    if (!acts) return refuse('Start this on the desk.')
    const browser = this.#ports.deviceKind?.(device.id) === 'browser'
    const answer = await acts.once<HostResult<'workspace/session/start'>>(device.id, key, ...KEY_IS_FOR['workspace/session/start'](start), async () => {
      // Once a session or its worktree may exist, a retry must never allocate a second one.
      let began = false, refused = false, made: HostResult<'workspace/session/start'>, may: (() => boolean) | undefined
      const first: AsksFirst = { now: () => { if (may && !may()) refuse(RUNS_WITHOUT_ASKING) }, whenDelivered: () => { if (may && !may()) refuse(WAITS_FOR_THE_PERSON) } }
      try { made = await this.#sessionStart(start, !browser, { sender: this.#chatSender(device.id), careful: browser, effectStarted: stillHeld(held, () => { began = true }), ...(held ? { firstMessage: stillHeld(held, undefined, first) } : {}),
        opened: (runtime, session) => { may = this.#ports.asksFirst?.(device.id, runtime, session) }, refused: () => { refused = true } }) } catch (error) {
        // An agent can refuse to open a session after the desk has already made its worktree.
        if (began && (start.worktree || !openedNone(error))) throw new PhoneActUnsettled()
        throw error
      }
      if (made.id !== '') return made
      if (began && !refused) throw new PhoneActUnsettled()
      // A worktree was made for it: its key keeps the reason, so the same request makes no second one.
      if (began && start.worktree) return made
      return said('failed', made.problem ?? 'The desk could not start that.')
    })
    return 'id' in answer ? answer : { id: '', ...answer }
  }

  readonly #starting = new Set<{ session?: SessionKey }>()
  /** The chat of each start on its way for a phone or a browser, undefined for one that has none yet: a quit cuts them off. */
  startsUnderWay(): readonly (SessionKey | undefined)[] { return [...this.#starting].map(start => start.session) }

  async #sessionStart(params: HostParams<'workspace/session/start'>, mark: boolean, from: PhoneStartFrom): Promise<HostResult<'workspace/session/start'>> {
    const start: { session?: SessionKey } = {}
    this.#starting.add(start)
    try {
      return await this.#startSession(params, mark, { ...from, opened: (runtime, session) => { start.session = sessionKey(runtime, session); from.opened?.(runtime, session) } })
    } finally { this.#starting.delete(start) }
  }

  /** `mark`: listed as started from a phone. `careful`: from a browser, whose permission picks never widen. */
  async #startSession(params: HostParams<'workspace/session/start'>, mark: boolean, from: PhoneStartFrom): Promise<HostResult<'workspace/session/start'>> {
    const cwd = params.project === undefined ? undefined : this.#folderOf(params.project)
    if (params.worktree && cwd === undefined) return refuse('Choose a project before starting a worktree.')
    // A phone start is always cautious: nothing that widens what the agent may do rides in on a saved default or the
    // agent's own recommendation; the person chooses that at the desk. What the person picks on the phone, from the
    // choices the desk offers a phone (never a high-risk one), is their own and stands.
    const selected = params.agent === undefined ? this.#ports.defaultRuntime() : this.#agents(this.#ports.defaultRuntime()).find(one => String(one) === params.agent)
    // An agent with no model to start on is refused with its code, so the phone can say what to check rather than
    // show a failure. A start that finds it out on the way is refused with the same code (`guarded`).
    const noModels = selected ? this.#ports.modelsUnavailable?.(selected) : undefined
    if (noModels) refuseWith(NO_MODELS_AVAILABLE, scrub(noModels, 200))
    if (params.images?.length) {
      if (!selected || !this.#ports.imageInput?.(selected)) return { id: '', problem: 'This agent does not accept photos.' }
    }
    return this.startInProject({ ...params, cautious: true, ...(from.careful ? { careful: true } : {}) }, cwd, async (id, runtime) => {
      if (id) from.opened?.(runtime, makeSessionId(id.slice(String(runtime).length + 1)))
      if (id && mark) this.#ports.markPhone?.(runtime, makeSessionId(id.slice(String(runtime).length + 1)))
    }, from.effectStarted, undefined, this.#content(params), from.firstMessage, from.refused, from.sender)
  }

  /** Host-owned exact project root. `input` is a host-only envelope override, never phone params. Without `agent` it starts on the default runtime. */
  async startInProject(params: { text: string; commit?: string; agent?: string; cautious?: boolean; careful?: boolean; worktree?: boolean } & PhoneStartChoices, cwd?: string, admit?: (id: string | undefined, runtime: RuntimeId) => Promise<void>, effectStarted?: EffectStarted, admitCwd?: DispatchAdmission<string>, input?: readonly UserContent[], firstMessageStarted?: EffectStarted,
    /** The start ended after something was made, and is known to have sent nothing: its sentence says what is left. */
    refused?: () => void, sender?: 'phone' | 'desktop'): Promise<HostResult<'workspace/session/start'>> {
    const preferred = this.#ports.defaultRuntime()
    const runtime = params.agent === undefined ? preferred : this.#agents(preferred).find(one => String(one) === params.agent) ?? null
    if (runtime === null && params.agent !== undefined) return { id: '', problem: 'That agent is not available on this desk. Refresh and try again.' }
    if (runtime === null) return refuse('No agent is available to start a session.')
    if (params.cautious && this.#ports.checkAccount) {
      try { await this.#ports.checkAccount(runtime) }
      catch { return { id: '', problem: SIGN_IN_UNREAD } }
    }
    const problem = this.#ports.agentProblem?.(runtime)
    if (problem) return { id: '', problem }
    let tree = false, opening = false
    return guarded(async () => {
      const choices: PhoneStartChoices = { ...(params.model !== undefined ? { model: params.model } : {}), ...(params.effort !== undefined ? { effort: params.effort } : {}),
        ...(params.permissions !== undefined && Object.keys(params.permissions).length ? { permissions: params.permissions } : {}) }
      let startCwd = cwd
      let values: Readonly<Record<string, OptionValue>>
      let settled: readonly ConfigOption[] | undefined
      // Picks of any agent are judged here, by what that agent says of its own controls (`phoneSessionValues`).
      const valuesIn = (folder: string | undefined, project?: readonly ConfigOption[]) =>
        this.#ports.newSessionValues(runtime, folder, choices, params.cautious === true, options => { settled = options }, params.careful === true, project)
      const notOffered = (error: unknown): HostResult<'workspace/session/start'> => {
        if (choices.model === undefined && choices.effort === undefined && choices.permissions === undefined) throw error
        return { id: '', problem: scrub(error instanceof Error ? error.message : '', 200) || 'Those choices are no longer available.' }
      }
      try {
        if (choices.model !== undefined && !modelChoices(await this.#ports.models(runtime)).some(model => model.id === choices.model)) {
          return { id: '', problem: 'That model is not available on this desk. Refresh the model list and try again.' }
        }
      } catch (error) {
        if (choices.model !== undefined) return { id: '', problem: scrub(error instanceof Error ? error.message : '', 200) || 'That model is no longer available.' }
        throw error
      }
      if (params.worktree) {
        const worktrees = this.#ports.worktrees
        if (!cwd || !worktrees || !await worktrees.available(cwd)) return refuse('This project cannot start a worktree. Check its Git repository on the desk.')
      }
      // The project's own folder is asked first for a worktree too: what it refuses is refused before there is one to leave behind.
      try { values = await valuesIn(cwd) } catch (error) { return notOffered(error) }
      if (params.worktree) {
        startCwd = await this.#ports.worktrees!.create(cwd!, automaticWorktreeName(params.text), effectStarted)
        tree = true
        values = await valuesIn(startCwd, settled)
      }
      if (!params.cautious) settled = undefined
      await admit?.(undefined, runtime)
      opening = true
      const session = await this.#ports.create({ runtime, ...(params.commit ? { mode: 'test', commit: params.commit } : {}), options: { ...(startCwd ? { cwd: startCwd } : {}), ...(Object.keys(values).length ? { options: values } : {}) } }, effectStarted, settled)
      const id = `${runtime}:${session.id}`
      let started = false
      try {
        await admit?.(id, runtime)
        await this.#ports.send({ runtime, sessionId: session.id, input: input ?? [{ type: 'text', text: params.text }] }, admitCwd, Object.assign(() => { firstMessageStarted?.(); started = true }, firstMessageStarted?.stillAllowed ? { stillAllowed: firstMessageStarted.stillAllowed } : {}), settled, sender)
      }
      catch (error) {
        if (error instanceof StartRefused) throw error
        if (error instanceof Error && /authentication required|not logged in/i.test(error.message))
          return { id, problem: 'Authentication required. Sign in on the computer or choose another agent.' }
        if (!started && error instanceof Error && error.message === RUNS_WITHOUT_ASKING) return { id, problem: `The session was created, but its first message was not sent. ${RUNS_WITHOUT_ASKING}` }
        if (!started) return { id, problem: 'The session was created, but its first message did not start. The original work has not moved.' }
        // The runtime may have accepted the prompt before losing its reply.
        // Keep its identity and history; the phone opens it with the draft.
        return { id, problem: 'The session was created, but its first message could not be confirmed. Check the conversation before sending again.' }
      }
      return { id }
    }).catch((error: unknown) => {
      const said = error instanceof Error ? scrub(error.message, 300) : ''
      // Only the worktree could tell. No session was asked for, or the agent opened none, so this is the reason and not a doubt.
      if (tree && !(error instanceof StartRefused && error.kept) && (!opening || error instanceof StartRefused || openedNone(error))) { refused?.(); return { id: '', problem: withTreeLeft(said || 'The desk could not do that.') } }
      if (error instanceof StartRefused) { refused?.(); return { id: '', problem: said } }
      throw error
    })
  }

  /** Copy a listed chat and dispatch its first message under one receipt. */
  async sessionContinueInCopy(params: HostParams<'workspace/session/continueInCopy'>,
    fork: (address: HostParams<'session/fork'>, effectStarted: EffectStarted) => Promise<Session>,
    options: (runtime: RuntimeId, session: SessionId) => readonly ConfigOption[],
  ): Promise<HostResult<'workspace/session/continueInCopy'>> {
    const device = this.#caller(params, ONLY_A_PHONE), acts = this.#ports.acts
    if (!acts) return refuse('Continue in a copy on the desk.')
    const held = this.#ports.heldSessionStart?.(device.id)
    const answer = await guarded(() => acts.once<HostResult<'workspace/session/continueInCopy'>>(device.id, params.key, ...KEY_IS_FOR['workspace/session/continueInCopy'](params), async () => {
      const source = () => {
        const target = this.#target(params.id)
        if (target.seat) return refuse('Continue this Team seat on the desk.')
        return target
      }
      const { runtime, session } = source()
      if (params.images?.length && !this.#ports.imageInput?.(runtime)) return refuse('This agent does not accept photos.')
      if (this.#ports.checkAccount) {
        try { await this.#ports.checkAccount(runtime) }
        catch { return refuse('Could not verify sign-in. Check this agent on the computer.') }
      }
      const problem = this.#ports.agentProblem?.(runtime)
      if (problem) return refuse(problem)

      let began = false
      let copy: Session
      try {
        copy = await fork({ runtime, sessionId: session }, stillHeld(held, () => {
          source()
          began = true
        }))
      } catch (error) {
        if (began && !openedNone(error)) throw new PhoneActUnsettled()
        throw error
      }

      const id = `${runtime}:${copy.id}`
      let sending = false
      try {
        if (this.#ports.deviceKind?.(device.id) !== 'browser') this.#ports.markPhone?.(runtime, copy.id)
        const asks = this.#approving(device.id, runtime, copy.id)
        await this.#ports.send({ runtime, sessionId: copy.id, input: this.#content(params) }, undefined, stillHeld(held, () => {
          // A copy inherits its settings. An elevated setting cannot ride into a remote start.
          if (options(runtime, copy.id).some(option => widensStart(option, option.currentValue) ||
            (option.id === HOST_APPROVALS_OPTION_ID && option.currentValue === 'allow'))) {
            refuse('Send from the desk to use these permission settings.')
          }
          sending = true
        }, asks), undefined, this.#chatSender(device.id))
      } catch (error) {
        const reason = sending ? 'Check the conversation before sending again.'
          : scrub(error instanceof Error ? error.message : '', 160)
        return { id, problem: sending ? `The copy was made, but its message could not be confirmed. ${reason}`
          : `The copy was made, but its message was not sent.${reason ? ' ' + reason : ''}` }
      }
      return { id }
    }))
    return 'id' in answer ? answer : { id: '', ...answer }
  }

  /**
   * A paired device's message, once per key when it sends one. Refused before anything left, its key is free again. A
   * failure after the message began to go does not say it stayed here, so the key stays taken and the device is told
   * to look first.
   */
  async sessionSendOnce(params: HostParams<'workspace/session/send'>): Promise<HostResult<'workspace/session/send'>> {
    const { key, device: _device, phone: _phone, ...message } = params
    if (key === undefined) return this.sessionSend(message, undefined, undefined, undefined, undefined, this.#chatSender(params.phone))
    const device = this.#caller(params, ONLY_A_PHONE), acts = this.#ports.acts
    if (!acts) return refuse('Send this on the desk.')
    const held = this.#ports.heldDevice?.(device.id)
    return acts.once<{ readonly queued?: boolean }>(device.id, key, ...KEY_IS_FOR['workspace/session/send'](message), async () => {
      const { runtime, session } = this.#target(message.id, false, true)
      const asks = await guarded(() => this.#asksFirst(device.id, runtime, session))
      let began = false
      try { return await this.sessionSend(message, undefined, stillHeld(held, () => { began = true }, asks), undefined, undefined, this.#chatSender(device.id)) } catch (error) {
        if (began) throw new PhoneActUnsettled()
        throw error
      }
    })
  }

  /**
   * Holds what a browser with Start work alone sends to a session that still asks. The person let it start work and
   * kept approving for themselves, and a session set to run without asking would have nobody approve. One that cannot
   * say how it stands lets nothing through. Asked here, so that a refusal comes before anything is done, and by the
   * desk again right before the words go: the setting can change while it gets ready, or while a reply waits.
   */
  async #asksFirst(device: string | undefined, runtime: RuntimeId, session: SessionId, joins = false): Promise<AsksFirst | undefined> {
    const asks = this.#approving(device, runtime, session, joins)
    // A session nobody has open says nothing until it is opened, which sending to it would do.
    if (asks && !asks.may()) await this.#ports.liveOptions?.(runtime, session)
    asks?.now()
    return asks
  }

  #approving(device: string | undefined, runtime: RuntimeId, session: SessionId, joins = false): AsksFirst & { readonly may: () => boolean } | undefined {
    const may = device === undefined ? undefined : this.#ports.asksFirst?.(device, runtime, session)
    if (!may) return undefined
    const now = () => { if (!may()) refuse(RUNS_WITHOUT_ASKING); if (joins && !may(true)) refuse(TURN_RUNS_WITHOUT_ASKING) }
    return { may, now, whenDelivered: into => { if (!may()) refuse(WAITS_FOR_THE_PERSON); if (into && !may(true)) refuse(TURN_RUNS_WITHOUT_ASKING) } }
  }

  async sessionSend(params: HostParams<'workspace/session/send'>, admit?: () => Promise<void>, effectStarted?: EffectStarted, admitCwd?: DispatchAdmission<string>, input?: readonly UserContent[], sender?: 'phone' | 'desktop'): Promise<{ readonly queued?: boolean }> {
    const { runtime, session } = this.#target(params.id, false, input === undefined)
    const problem = this.#ports.agentProblem?.(runtime)
    if (problem && !input) return refuse(problem)
    if (params.images?.length && !this.#ports.imageInput?.(runtime)) return refuse('This agent does not accept photos.')
    // The phone's own reply is the person's, and releases what is held; the Lead's (`input`) leaves that to them.
    const result = await guarded(() => this.#ports.queue({ runtime, sessionId: session, input: input ?? this.#content(params) }, admit, effectStarted, admitCwd, input === undefined, sender))
    return result.sent ? {} : { queued: true }
  }

  /**
   * What the person does with a session's waiting replies from a phone: continue a held queue, take one reply back, or
   * discard them all, the desk strip's own three answers. On a Team seat, the person can take back their own replies.
   */
  async sessionQueue(params: HostParams<'workspace/session/queue'>): Promise<HostResult<'workspace/session/queue'>> {
    const { runtime, session } = this.#target(params.id, false, params.action === 'discard' && params.reply !== undefined)
    const control = this.#ports.queueControl
    if (!control) return refuse('Continue or discard waiting replies on the desk.')
    if (params.action === 'continue' && params.reply !== undefined) return refuse('Continue releases every waiting reply.')
    const held = params.phone === undefined ? undefined : this.#ports.heldDevice?.(params.phone)
    // Releasing a waiting reply sends it, whoever wrote it; discarding sends nothing.
    const asks = params.action === 'discard' ? undefined : await guarded(() => this.#asksFirst(params.phone, runtime, session))
    const sends = stillHeld(held, undefined, asks)
    // Anything but the desk's own number is no version of it, and reads as changed.
    const rev = params.rev === undefined ? {} : { rev: /^\d{1,15}$/.test(params.rev) ? Number(params.rev) : -1 }
    const changed = (undone: 'sent' | 'removed') => said('replyChanged', `That reply was changed meanwhile. Nothing was ${undone}.`)
    if (params.action === 'now') {
      // One waiting reply, sent now. Mid-turn it joins the turn where the agent takes words; where it cannot, the
      // desk's own "send now" would stop the turn, and a phone's never does: the reply stays waiting.
      if (params.reply === undefined) return refuse('Name the waiting reply to send.')
      const running = this.#ports.live(runtime, session).running
      if (running && this.#ports.leadHolds?.(runtime, session)) return said('leadHolds', LEAD_HOLDS_REPLY)
      if (running && !this.#ports.steers?.(runtime)) return said('cannotSteer', REPLY_WAITS)
      // The desk decides the same two again, with the queue in hand and before it touches it; anything else it says is
      // the link's error, as for continue and discard.
      try { await control({ runtime, sessionId: session, action: 'now', reply: params.reply, ...rev }, sends) } catch (error) {
        if (wireCodeOf(error) === 'replyChanged') return changed('sent')
        if (wireCodeOf(error) === 'cannotSteer') return said('cannotSteer', error instanceof Error && error.message === QUEUE_REVIEWING ? QUEUE_REVIEWING : REPLY_WAITS)
        if (wireCodeOf(error) === 'leadHolds') return said('leadHolds', LEAD_HOLDS_REPLY)
        if (wireCodeOf(error) === 'notRunning') return said('notRunning', QUEUE_DELIVERING)
        return guarded(() => Promise.reject(error))
      }
      return {}
    }
    try { await control({ runtime, sessionId: session, action: params.action, ...(params.reply !== undefined ? { reply: params.reply, ...rev } : {}) }, sends) } catch (error) {
      if (wireCodeOf(error) === 'replyChanged') return changed('removed')
      return guarded(() => Promise.reject(error))
    }
    return {}
  }

  /**
   * Sets one of a session's permission controls for a phone, through the desk's own option change, and only ever
   * toward more careful (`phonePermissionValues`): a control the adapter ranks, a value at or before the current one, never
   * a risky, disabled or planning one, nothing that asks a confirmation, and nothing on a conversation the Lead holds.
   * Everything else is decided at the desk.
   */
  async sessionOption(params: HostParams<'workspace/session/option'>): Promise<HostResult<'workspace/session/option'>> {
    const { runtime, session } = this.#target(params.id)
    const read = this.#ports.liveOptions, set = this.#ports.setOption
    if (!read || !set) return refuse('Change this session’s permissions on the desk.')
    const held = (): void => { if (this.#ports.leadHolds?.(runtime, session)) refuse('The Lead is managing this conversation. Take it over on the desk to change its permissions.') }
    held()
    return guarded(async () => {
      const options = await read(runtime, session)
      this.#target(params.id)
      held()
      const option = options.find(one => one.id === params.optionId)
      if (!option || option.type !== 'select' || option.category !== '_permissions') return refuse('That setting cannot be changed from a phone.')
      if (option.disabled) return refuse(scrub(option.disabled, 200) || 'That setting cannot be changed right now.')
      if (params.value === option.currentValue) return {}
      const pickable = phonePermissionValues(options, option)
      if (!pickable) return refuse('This setting can only be changed on the desk.')
      if (!pickable.includes(params.value)) return refuse('From a phone, a session can only be made more careful. Choose this on the desk.')
      await set({ runtime, sessionId: session, optionId: option.id, value: params.value })
      return {}
    })
  }

  /** The last catalogue read of each agent, for a thread, which is read again at every step of its turn and waits on none. */
  readonly #catalogues = new Map<string, readonly ModelInfo[]>()
  async #catalogue(runtime: RuntimeId): Promise<readonly ModelInfo[] | null> {
    const key = String(runtime)
    const reading = this.#ports.knownModels(runtime).then(models => { if (models) this.#catalogues.set(key, models) }, () => {})
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([reading, new Promise<void>(resolve => { timer = setTimeout(resolve, CATALOGUE_WAIT) })])
    clearTimeout(timer)
    return this.#catalogues.get(key) ?? null
  }

  /** Changes of a session's model on their way, so that a second press finds what the first one did. */
  readonly #changing = new Map<string, Promise<unknown>>()
  async #oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
    const mine = (this.#changing.get(key) ?? Promise.resolve()).then(work, work)
    this.#changing.set(key, mine)
    try { return await mine } finally { if (this.#changing.get(key) === mine) this.#changing.delete(key) }
  }

  /**
   * Changes a session's model, its effort, or both, through the desk's own option change, to what the desk offers for
   * it now. Both take or neither does. Whatever the agent loosened with it is put back before this answers yes
   * (`CarefulHold`); where it will not go back the earlier model is, and the change is refused.
   */
  async sessionModel(params: HostParams<'workspace/session/model'>): Promise<HostResult<'workspace/session/model'>> {
    const { runtime, session, key, seat } = this.#target(params.id)
    const { liveOptions: read, setOption: set, holdCareful } = this.#ports
    if (seat || !read || !set || !holdCareful) return refuse('Change this session’s model on the desk.')
    const mayStart = params.phone === undefined ? undefined : this.#ports.heldDevice?.(params.phone)
    const still = (): void => {
      if (this.#target(params.id).seat) refuse('Change this session’s model on the desk.')
      if (this.#ports.leadHolds?.(runtime, session)) refuse('The Lead is managing this conversation. Take it over on the desk to change its model.')
      asked(mayStart)
    }
    still()
    return this.#oneAtATime(key, () => guarded(async () => {
      const options = await read(runtime, session)
      still()
      const model = selectOf(options, 'model'), from = { model: model?.currentValue, effort: selectOf(options, 'thought_level')?.currentValue }
      const moves = params.model !== undefined && params.model !== from.model
      const choice = moves && model ? pickableModel(model, params.model) : undefined
      if (moves && model?.disabled) return refuse(scrub(model.disabled, 200) || 'This session’s model cannot be changed right now.')
      if (moves && !choice) return refuse('That model is not offered here any more. Refresh and choose another.')
      const unchanged = moves ? ' The model was not changed.' : ''
      const noEffort = `That effort is not available for this model.${unchanged}`
      // An agent can take a new effort by starting again, which would end the turn it is in. A new model never does.
      const working = (): boolean => { const live = this.#ports.live(runtime, session); return live.running || live.deliveringReply === true }
      const busy = `The agent is working. Change its effort when it is done.${unchanged}`
      const had = from.effort === undefined ? undefined : phoneEffort(levelsOf(options), from.effort)
      if (params.effort !== undefined && params.effort !== had && working()) return refuse(busy)
      if (moves && params.effort !== undefined) {
        const levels = await this.#catalogue(runtime).then(models => models?.find(one => one.id === params.model))
        // Levels read for whatever model happened to be open say nothing of this one.
        if (levels?.reasoningLevels.length && !levels.reasoningLevelsShared && effortId(levels.reasoningLevels, params.effort) === undefined) return refuse(noEffort)
        still()
      }
      const hold = holdCareful(runtime, session)
      if (!hold) return refuse('Open this session again before changing its model.')
      const put = (option: Select, value: string) => hold.change(option.id, value, () => set({ runtime, sessionId: session, optionId: option.id, value }))
      const askAsBefore = async (): Promise<void> => {
        const why = await hold.keep()
        if (why) refuse(`With ${scrub(choice?.label ?? '', 60) || 'this effort'} this agent may do more without asking: ${scrub(why, 160)}.`)
      }
      /** Refuses where the agent is not on the model that was asked for: right after it was set, and again once its effort is. */
      const onAsked = (withEffort: boolean): void => {
        const stands = selectOf(hold.options(), 'model')
        if (params.model === undefined || !stands || standsOn(stands, params.model, model)) return
        const name = phoneSessionModel(hold.options()), asked = scrub(model?.choices.find(one => one.value === params.model)?.label ?? '', 60)
        refuse(stands.currentValue !== from.model ? `This agent went to ${name ?? 'another model'}, not to ${asked || 'that one'}.`
          : withEffort ? `This agent went back to ${name ?? 'its earlier model'} when its effort was set.` : `This agent stayed on ${name ?? 'its model'}. Choose another model.`)
      }
      try {
        if (moves) {
          await put(model!, params.model)
          await askAsBefore()
          onAsked(false)
        }
        if (params.effort === undefined) return {}
        const effort = selectOf(hold.options(), 'thought_level'), value = effortId(levelsOf(hold.options()), params.effort)
        if (!effort || value === undefined) return refuse('That effort is not available for this model.')
        if (effort.currentValue === value) return {}
        // The effort was asked for with the model, also where it is the one the session had.
        if (working()) return refuse(params.effort === had ? `${scrub(choice?.label ?? '', 60) || 'This model'} does not keep this effort while the agent works. Choose it when the agent is done.` : 'The agent is working. Change its effort when it is done.')
        still()
        await put(effort, value)
        await askAsBefore()
        // Both were asked for, and an agent can answer the effort with another model than the one it had just taken.
        onAsked(true)
        const level = selectOf(hold.options(), 'thought_level')
        if (level?.currentValue !== value) return refuse('This agent did not take that effort.')
        return {}
      } catch (error) {
        const now = selectOf(hold.options(), 'model'), effort = () => selectOf(hold.options(), 'thought_level')
        const moved = now !== undefined && now.currentValue !== from.model
        // An agent that has stopped answering is not asked for more. The desk's own words say how that stands.
        if (!hold.answered() || !moved && effort()?.currentValue === from.effort) { await hold.keep(); throw error }
        if (moved && from.model !== undefined) await put(now, from.model).catch(() => {})
        const level = effort()
        if (level && from.effort !== undefined && level.currentValue !== from.effort && !working() && levelsOf(hold.options()).some(one => one.id === from.effort)) await put(level, from.effort).catch(() => {})
        await hold.keep()
        const said = scrub(error instanceof Error ? error.message : '', 260) || 'The desk could not do that.'
        if (!moved) return refuse(`${said} ${effort()?.currentValue === from.effort ? 'The effort was not changed.' : 'The earlier effort could not be put back.'}`)
        const left = effort(), other = left && from.effort !== undefined && left.currentValue !== from.effort ? left.choices.find(one => one.value === left.currentValue)?.label ?? left.currentValue : null
        return refuse(selectOf(hold.options(), 'model')?.currentValue === from.model ? `${said} The model was not changed${other ? `, but its effort is ${scrub(other, 40)} now` : ''}.`
          : `${said} The earlier model could not be put back. Look at this session on the computer before you send anything.`)
      }
    }))
  }

  /** The agent's own id of the running turn a phone named; null when that turn is not running, undefined when none was named. */
  #runningTurn(runtime: RuntimeId, session: SessionId, named: string | undefined): string | null | undefined {
    if (named === undefined) return undefined
    return this.#ports.live(runtime, session).turns?.find(turn => phoneTurnId(turn) === named) ?? null
  }

  /** The same, for a Stop: a turn that is over still has something to stop while the sub-agents it left work. */
  #turnToStop(runtime: RuntimeId, session: SessionId, named: string | undefined): string | null | undefined {
    const turn = this.#runningTurn(runtime, session, named)
    if (turn !== null) return turn
    const { outlasted } = this.#ports.live(runtime, session)
    return outlasted !== undefined && phoneTurnId(outlasted) === named ? outlasted : null
  }

  async stop(params: HostParams<'workspace/stop'>, admit?: () => Promise<void>, effectStarted?: () => void, admitCwd?: DispatchAdmission<string>): Promise<HostResult<'workspace/stop'>> {
    const { runtime, session } = this.#target(params.id)
    // For the turn the person saw. One that is over stops nothing: not what runs now, and no wait to try again either.
    const turn = this.#turnToStop(runtime, session, params.turn)
    if (turn === null) return { ended: true }
    let cancelledRecovery = false
    if (this.#ports.cancelRecovery) { await admit?.(); cancelledRecovery = await this.#ports.cancelRecovery(params.id) }
    const live = this.#ports.live(runtime, session)
    if (turn !== undefined && this.#turnToStop(runtime, session, params.turn) === null) return { ended: true }
    const works = live.running || live.deliveringReply || live.helpers
    if (!works && cancelledRecovery) return this.#afterStop(runtime, session)
    if (!this.#ports.canInterrupt(runtime)) return refuse('This agent cannot stop a session from the phone.')
    if (!works) return { ...this.#afterStop(runtime, session), nothingStopped: true }
    await admit?.()
    this.#target(params.id)
    const stopped = await guarded(() => this.#ports.interrupt({ runtime, sessionId: session, ...(turn !== undefined ? { turn } : {}) }, effectStarted, admitCwd))
    if (stopped === 'ended') return { ended: true }
    return this.#afterStop(runtime, session)
  }

  /** What a Stop answers beside whether it stopped something: that replies wait, and what still works. */
  #afterStop(runtime: RuntimeId, session: SessionId): { queued?: true; stillWorks?: string } {
    const { queued, left } = this.#ports.live(runtime, session), stillWorks = left && stillWorksLine(left)
    return { ...(queued ? { queued: true } : {}), ...(stillWorks ? { stillWorks } : {}) }
  }

  /**
   * Answers one approval for a phone. "Once" picks the approval's plain allow, "session" its option scoped to the
   * session and nothing wider (never a lasting rule), and a deny its deny. What cannot be read on a phone, and what
   * only the desk can answer, is refused rather than guessed.
   */
  /**
   * How careful an answer to this request must be, for a push about it: `low` only when the phone's own card for it
   * would offer Allow once with no warning mark (`assessApproval`: not high risk, read whole, an Allow once to press;
   * `answerableAsLowRisk`).
   * Anything else, or a session this desk cannot read, is `high`, and the notification only opens the card.
   */
  pushRisk(runtime: string, session: string, approval: Approval): 'low' | 'high' {
    try {
      const id = runtimeId(runtime)
      const assessed = assessApproval(approval, this.#ports.live(id, makeSessionId(session)).cwd, this.#context(id))
      return assessed && answerableAsLowRisk(assessed) ? 'low' : 'high'
    } catch {
      return 'high'
    }
  }

  /**
   * `notice`: the id of the push whose notification the person answered on. The desk then takes the answer only for
   * the request that push was about, and an allow only once and only while the request still reads low risk; anything
   * else is refused with `NOTICE_REFUSAL`, so the person answers in the app. A desk restarted since the push knows none.
   */
  async questionAnswer(params: HostParams<'workspace/question/answer'>): Promise<Record<string, never>> {
    const { runtime, session } = this.#target(params.session, false, true)
    const pending = this.#ports.live(runtime, session).pending
    const ask = pending.find(a => questionCard(a)?.id === params.id) ?? this.#ports.stoppedQuestion?.(runtime, session, params.id)
    if (!ask || ask.type !== 'userInput' || pending.filter(a => a.id === ask.id).length > 1)
      return refuse('That question changed. Refresh the conversation.')
    if (params.decline === true) {
      if (!ask.canDecline || params.answers.length !== 0) return refuse('This question cannot be declined that way.')
      return this.#sendQuestionAnswer(runtime, session, ask.id, { type: 'answers', answers: {} })
    }
    if (!params.answers.some(reply => reply.choices.length || reply.text?.trim())) return refuse('Choose an answer before sending it.')
    if (params.answers.length !== ask.questions.length) return refuse('That question changed. Refresh the conversation.')
    const answers: Record<string, string[]> = Object.create(null)
    const text: Record<string, string> = Object.create(null)
    for (const [i, q] of ask.questions.entries()) {
      const reply = params.answers[i]!
      const typed = reply.text?.trim()
      const count = reply.choices.length + (typed ? 1 : 0)
      if (count === 0 && q.optional) continue
      if (!count || (!q.multiSelect && count !== 1) || (typed && !q.text) || new Set(reply.choices).size !== reply.choices.length)
        return refuse('Check the answers and try again.')
      answers[q.id] = reply.choices.map(index => {
        const option = q.options[Number(index)]
        if (!option || String(Number(index)) !== index) return refuse('Choose an offered answer.')
        return option.id
      })
      if (typed) text[q.id] = typed
    }
    return this.#sendQuestionAnswer(runtime, session, ask.id, { type: 'answers', answers, ...(Object.keys(text).length ? { text } : {}) })
  }

  async #sendQuestionAnswer(runtime: RuntimeId, session: SessionId, approvalId: Approval['id'], decision: ApprovalDecision): Promise<Record<string, never>> {
    const receipt = await guarded(() => this.#ports.respond({ runtime, sessionId: session, approvalId, decision }))
    // The agent had stopped waiting and was told nothing.
    if (receipt?.outcome === 'expired') return refuse('That question is not waiting any more.')
    return {}
  }

  async approvalDecide(params: { id: string; session: string; allow: boolean; scope?: 'once' | 'session'; notice?: string; reason?: string; phone?: string }): Promise<HostResult<'workspace/approval/decide'>> {
    const { runtime, session, key, seat } = this.#target(params.session, false, true)
    // A Team seat runs under the standing order its Flow gave it; a phone answers its requests one at a time.
    if (seat && params.scope === 'session') return refuse('A phone can allow a Team seat only once. Widen its standing order on the desk.')
    // A refusal's reason is added to the turn that asked or put at the head of the queue. Seat replies go in order.
    const reason = params.reason?.trim() || undefined
    if (params.reason !== undefined && (params.allow || reason === undefined)) return refuse('A reason goes with a deny only.')
    if (seat && reason !== undefined) return refuse('Deny this Team seat’s request without a reason, then reply in its conversation.')
    // The reason is a message of its own, so a browser that may no longer send one refuses without it.
    const maySend = reason === undefined || params.phone === undefined ? undefined : this.#ports.heldDevice?.(params.phone)
    const held = this.#ports.live(runtime, session)
    const counts = new Map<string, number>()
    const candidates = held.pending.filter(one => {
      const raw = String(one.id)
      const occurrence = counts.get(raw) ?? 0
      counts.set(raw, occurrence + 1)
      return raw === params.id || phoneApprovalId(raw, occurrence) === params.id
    })
    // It ran out: the agent is told nothing, so this is neither an allow nor a decline. A reason went nowhere either.
    const ranOut = () => ({ expired: true as const, ...(reason === undefined ? {} : { unsentReason: true as const }) })
    if (candidates.length === 0) {
      if (this.#ports.expired?.(runtime, session).some(raw => raw === params.id || phoneApprovalId(raw) === params.id)) return ranOut()
      return refuse(NOT_WAITING)
    }
    const approval = candidates[0]!
    if (candidates.length !== 1 || held.pending.filter(one => one.id === approval.id).length !== 1) {
      return refuse('That request is ambiguous. Answer it on the desk.')
    }
    if (params.notice !== undefined) {
      // The desk checks the request itself: the push must have been about exactly this one, in this session.
      let about: ReturnType<NonNullable<PhoneWorkPorts['noticeRequest']>> = null
      try { about = this.#ports.noticeRequest?.(params.notice) ?? null } catch { about = null }
      if (!about || about.runtime !== String(runtime) || about.sessionId !== String(session) || about.approvalId !== String(approval.id)) return refuse(NOTICE_REFUSAL)
    }
    const assessed = assessApproval(approval, held.cwd, this.#context(runtime))
    if (!assessed) return refuse('The agent asked a question. Answer it on the desk.')
    const scope = params.scope ?? 'once'
    // The wire refuses any other scope; one that reaches here anyway is never read as Allow once.
    if (scope !== 'once' && scope !== 'session') return refuse('A phone can allow once or for this session only.')
    if (scope === 'session' && !params.allow) return refuse('Only an allow can last for the session.')
    // An allow from a notification is once, and only for what reads low risk now, by the reading its push was sent by.
    if (params.notice !== undefined && params.allow && (scope !== 'once' || !answerableAsLowRisk(assessed))) return refuse(NOTICE_REFUSAL)

    let option, state: PhoneApprovalState
    if (!params.allow) {
      option = assessed.options.deny
      state = 'denied'
      if (!option) return refuse('This request cannot be declined from a phone.')
    } else {
      if (!assessed.readable) return refuse('This request is too long or too sensitive to read on a phone. Decide it on the desk.')
      if (scope === 'session') {
        // A request the phone calls high risk never carries the grant, so a message that asks for it anyway is refused.
        option = assessed.turn.sessionGrant ? assessed.options.session : undefined
        state = 'allowedForSession'
        if (!option) return refuse('This request cannot be allowed for the whole session from a phone.')
      } else {
        option = assessed.options.once
        state = 'allowed'
        if (!option) return refuse('This request cannot be allowed once from a phone.')
      }
    }

    // The phone's own answer goes through the desk's door like any other; it is recorded here as what the phone chose,
    // never as answered elsewhere.
    const own = `${key}\u0000${String(approval.id)}`
    this.#answering.add(own)
    try {
      const receipt = await guarded(() => this.#ports.respond({
        runtime, sessionId: session, approvalId: approval.id, decision: { type: 'option', optionId: option.id },
        ...(reason === undefined ? {} : { reason }),
      }, maySend ? stillHeld(maySend, undefined, this.#approving(params.phone, runtime, session)) : undefined).catch((error: unknown) => {
        // Answered somewhere else while this was on its way, and this answer never reached the agent.
        if ((error as { approvalNotDelivered?: unknown } | null)?.approvalNotDelivered === true && !this.#ports.live(runtime, session).pending.some(one => one.id === approval.id)) return refuse(NOT_WAITING)
        throw error
      }))
      if (receipt?.outcome === 'expired') return ranOut()
      this.#remember(key, { ...assessed.turn, state, decidedAt: this.#ports.now() }, approval)
      return receipt?.outcome === 'reasonUnsent' ? { unsentReason: true } : {}
    } finally { this.#answering.delete(own) }
  }

  /** Wraps a Team the person accepted through the Lead. Answers `{}`; the wrapped Team arrives on the `workspace` topic. */
  async teamWrap(params: { team: string }): Promise<Record<string, never>> {
    const wrap = this.#ports.wrapTeam
    if (!wrap) return refuse('Wrap this Team on the desk.')
    await guarded(() => wrap(params.team))
    return {}
  }

  /**
   * An approval of one of the person's own sessions was answered on the desk (the window, the Lead, anything but this
   * phone's own answer). The thread keeps it as answered, with no word of which way: the step under it says what ran.
   * Without this the card a phone had open simply left, and nothing said the question had been dealt with.
   *
   * A question the agent asked is kept with what the person chose, whichever door the answer came through.
   */
  answeredElsewhere(runtime: RuntimeId, session: SessionId, approval: Approval, decision?: ApprovalDecision): void {
    if (approval.type === 'userInput') {
      if (!decision || !(this.#ports.isOwn(runtime, session, true) || this.#ports.isSeat?.(runtime, session))) return
      const answer = answeredQuestion(approval, decision, this.#ports.now(), this.#ports.hasSecret)
      if (answer) this.#ports.answers?.add(runtime, session, answer)
      return
    }
    const key = `${runtime}:${session}`
    if (this.#answering.has(`${key}\u0000${String(approval.id)}`) || !this.#ports.isOwn(runtime, session, true)) return
    const assessed = assessApproval(approval, this.#ports.live(runtime, session).cwd, this.#context(runtime), 'answered')
    if (assessed) this.#remember(key, { ...assessed.turn, decidedAt: this.#ports.now() }, approval)
  }

  #remember(session: string, turn: PhoneApprovalTurn, { turnId, itemId }: Approval): void {
    const id = `${session}\u0000${turn.id}`
    this.#decided.delete(id)
    this.#decided.set(id, { turn, ...(turnId !== undefined ? { turnId: String(turnId) } : {}), ...(itemId !== undefined ? { itemId: String(itemId) } : {}), session, at: this.#ports.now() })
    while (this.#decided.size > REMEMBER_DECISIONS) this.#decided.delete(this.#decided.keys().next().value!)
  }
}

/**
 * Keeps phones that are listening up to date without a poll: when something that shows in the snapshot may have
 * changed it rebuilds the snapshot, once a moment, and publishes it if it differs from the last one it published.
 * While no phone is listening it does nothing, so a desk with no phone pays for none of this.
 */
export interface WorkspaceFeedOptions {
  readonly build: () => Promise<PhoneWorkSnapshot>
  readonly publish: (snapshot: PhoneWorkSnapshot) => void
  readonly listening: () => boolean
  readonly delayMs?: number
  readonly onError?: (error: unknown) => void
}

export class WorkspaceFeed {
  readonly #options: WorkspaceFeedOptions
  #timer: ReturnType<typeof setTimeout> | null = null
  #building = false
  #again = false
  #last: string | null = null
  #lastSent: PhoneWorkSnapshot | null = null
  #invalidated = false
  #disposed = false

  constructor(options: WorkspaceFeedOptions) { this.#options = options }

  /**
   * A phone has just read a Team's run page. Every state on that page is derived when it is asked for, and some of
   * what it is derived from the desk records nothing about (a commit made by hand in a checkout), so the page can
   * know more than the list was last told. When the row this feed last sent says something else, the list is built
   * again; when it has sent none yet, it is built once. A row sent without a Run's state has nothing to disagree with.
   */
  pageRead(team: string, light: PhoneTeamRunLight): void {
    const row = this.#lastSent?.items.find(item => item.kind === 'team' && item.id === team)?.team?.run
    if (!this.#lastSent || (row && JSON.stringify(row) !== JSON.stringify(light))) this.poke()
  }

  /** Something that shows in the snapshot may have changed. */
  poke(invalidate = false): void {
    if (invalidate) this.#invalidated = true
    if (this.#disposed || this.#timer || !this.#options.listening()) return
    this.#timer = setTimeout(() => { this.#timer = null; void this.#run() }, this.#options.delayMs ?? 1000)
    this.#timer.unref?.()
  }

  async #run(): Promise<void> {
    if (this.#disposed) return
    if (this.#building) { this.#again = true; return }
    this.#building = true
    let invalidated = false
    try {
      if (!this.#options.listening()) return
      invalidated = this.#invalidated
      this.#invalidated = false
      const snapshot = await this.#options.build()
      const text = JSON.stringify(snapshot)
      if ((invalidated || text !== this.#last) && !this.#disposed && this.#options.listening()) {
        this.#options.publish(snapshot)
        this.#last = text
        this.#lastSent = snapshot
      }
      // A snapshot built while a cold agent's models or the usage scan were still being read says so; the next one is
      // built a moment later, so what arrives reaches the phone without waiting for something else to change.
      if (snapshot.usageLoading || snapshot.agents?.some(agent => agent.loading)) this.#again = true
    } catch (error) {
      this.#invalidated ||= invalidated
      this.#again = true
      this.#options.onError?.(error)
    } finally {
      this.#building = false
      if (this.#again) { this.#again = false; this.poke() }
    }
  }

  dispose(): void {
    this.#disposed = true
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = null
  }
}

/** The mark the scrub leaves where it took something out. */
const REDACTED = '…'

/**
 * The redacted line cut to about `SEARCH_LINE` characters around the match, or null where it has none a person can read.
 * A match that touches the scrub's mark is not counted: the words the mark stands in for were never shown.
 */
const searchLine = (line: string, needle: string): { line: string; start: number; end: number } | null => {
  const lower = line.toLowerCase()
  let at = lower.indexOf(needle)
  while (at !== -1 && lower.slice(at, at + needle.length).includes(REDACTED)) at = lower.indexOf(needle, at + 1)
  if (at === -1) return null
  if (line.length <= SEARCH_LINE) return { line, start: at, end: at + needle.length }
  const before = Math.max(0, Math.floor((SEARCH_LINE - needle.length) / 3))
  const to = Math.min(line.length, Math.max(0, at - before) + SEARCH_LINE)
  const from = Math.max(0, to - SEARCH_LINE)
  const start = at - from + (from > 0 ? 1 : 0)
  return { line: `${from > 0 ? '…' : ''}${line.slice(from, to)}${to < line.length ? '…' : ''}`, start, end: start + needle.length }
}
