/**
 * What a paired browser reads once the person has let it read conversations (docs/device-kinds.md). Like the rows and
 * the Run in `phone.ts`, each is built by naming what goes in, so a field added to a phone's answer reaches no browser
 * by itself. An agent is told by its own name, never by one a person typed for an account; no figure is money.
 */
import type { CeilingLevel } from './evidence.js'
import type { LeadStage } from './lead-stage.js'
import type { LeadTaskRepeat, LeadThreadState } from './lead.js'
import type {
  BrowserRunNeed, BrowserTeamRun, BrowserWorkItem, BrowserWorkSnapshot, PhoneFlowPreview, PhoneFlowSeat, PhoneModelChoice, PhonePermissionControl, PhoneProjectChoice, PhoneRunStep, PhoneStartDefaults, PhoneTeamRun, PhoneWorkCapabilities, PhoneWorkLane,
  PhoneWorkTeam, PhoneWorkThread, PhoneWorkTurn,
} from './phone.js'
import type { UsageStandingStatus } from './usage.js'

/** What the person has turned on for this browser, on its row in Settings › Mobile. */
export interface BrowserGrants {
  /** Send messages, start and stop sessions and Teams. */
  readonly start: boolean
  /** Approve commands and answer questions. */
  readonly answer: boolean
}

export interface BrowserAgent { readonly name: string; readonly brand?: string; readonly model?: string }

/** One agent account's allowance: how full each window is and when it starts again. */
export interface BrowserAllowance {
  readonly id: string
  readonly name: string
  readonly brand?: string
  readonly standing?: UsageStandingStatus
  readonly lanes: readonly Pick<PhoneWorkLane, 'label' | 'left' | 'resetsAt'>[]
  readonly readAt?: number
  readonly stale?: boolean
}

export interface BrowserAgentChoice {
  readonly id: string
  readonly name: string
  readonly brand?: string
  readonly models: readonly PhoneModelChoice[]
  readonly default?: true
  readonly loading?: true
  /** It cannot start now. Why is said at the computer. */
  readonly unavailable?: true
}

/** `workspace/agent/models`, for the agent being picked. Its permission controls are cut as the snapshot's are. */
export interface BrowserAgentModels extends Omit<BrowserAgentChoice, 'unavailable'> {
  /** Why it cannot be started on, with an account called by its agent's own name. */
  readonly unavailable?: string
  readonly startDefaults?: BrowserDeskSnapshot['startDefaults']
}

export interface BrowserDeskItem extends BrowserWorkItem {
  readonly team?: NonNullable<BrowserWorkItem['team']> & Pick<PhoneWorkTeam, 'ask'>
  readonly agent?: BrowserAgent
  readonly stage?: LeadStage
  readonly unread?: boolean
  readonly pinned?: boolean
  readonly canArchive?: false
  readonly startedAt?: number
}

/** What this desk can do for a browser, whether or not the person has turned it on. */
export type BrowserCapabilities = Pick<PhoneWorkCapabilities, 'startSession' | 'startFlow' | 'steer' | 'queueNow' | 'tasks' | 'markUnread' | 'findings' | 'checkRetry' | 'attach' | 'chooseModel' | 'chooseAgent' | 'choosePermissions' | 'changeModel' | 'agentModels' | 'denyWithReason' | 'cancelWithReason' | 'searchContent' | 'questionOptions'>

/** `workspace/read` and the `workspace` event. A page tells this one from the rows alone by `may`. */
export interface BrowserDeskSnapshot extends BrowserWorkSnapshot {
  readonly may: BrowserGrants
  readonly items: readonly BrowserDeskItem[]
  readonly projects: readonly string[]
  readonly projectChoices?: readonly PhoneProjectChoice[]
  readonly agents: readonly BrowserAgentChoice[]
  /** Its permission controls list only what this browser may pick: what a session would open on, or more careful. */
  readonly startDefaults?: Omit<PhoneStartDefaults, 'permissions'> & { readonly permissions?: readonly Omit<PhonePermissionControl, 'careful'>[] }
  readonly usage?: readonly BrowserAllowance[]
  readonly usageLoading?: true
  readonly capabilities: BrowserCapabilities
}

/** `workspace/sessions/list`: the sessions the snapshot no longer holds, archived ones too. */
export interface BrowserSessionsPage { readonly items: readonly BrowserDeskItem[]; readonly nextCursor: string | null }

type Approval = Extract<PhoneWorkTurn, { readonly type: 'approval' }>
/** A turn as a phone has it. An approval leaves out whose agent asks, which the conversation's own head says. */
export type BrowserTurn = Exclude<PhoneWorkTurn, Approval> | Omit<Approval, 'who' | 'sessionGrant'>

/** `workspace/thread/read`. */
export type BrowserThread = Omit<PhoneWorkThread, 'agent' | 'turns'> & { readonly agent: BrowserAgent; readonly turns: readonly BrowserTurn[] }

/** One thing a Run waits on its person for, with the conversation it is asked in, where an answer goes. */
export interface BrowserDeskRunNeed extends BrowserRunNeed { readonly session?: string; readonly request?: string }
/** `workspace/team/run/read` for a browser that reads conversations. */
export interface BrowserDeskTeamRun extends BrowserTeamRun {
  readonly needs: readonly BrowserDeskRunNeed[]
  /** With the `session` of each step the phone has one for: this browser may read that conversation. */
  readonly steps: readonly PhoneRunStep[]
  /** `PhoneTeamRun.why`, with each account called by its agent. */
  readonly why?: string
  readonly canStop?: PhoneTeamRun['canStop']
  readonly canRunAgain?: PhoneTeamRun['canRunAgain']
  readonly again?: PhoneTeamRun['again']
  readonly round?: PhoneTeamRun['round']
}

export interface BrowserFlowSeat extends Omit<PhoneFlowSeat, 'agent'> { readonly agent?: BrowserAgent }
/** `workspace/team/preview`: what a start would do. */
export interface BrowserFlowPreview extends Omit<PhoneFlowPreview, 'seats'> { readonly seats: readonly BrowserFlowSeat[] }

export interface BrowserLeadMessage {
  readonly id: string
  readonly role: 'user' | 'assistant' | 'notice'
  readonly text: string
  readonly at?: number
  readonly ask?: { readonly question: string; readonly options: readonly { readonly id: string; readonly label: string }[]; readonly recommended?: string }
  /** The message whose option this one answers. */
  readonly answers?: string
}

export interface BrowserLeadPlan {
  readonly project: string
  readonly steps: readonly { readonly title: string; readonly seats: readonly { readonly role: string; readonly may: CeilingLevel }[] }[]
  readonly checks: readonly string[]
  /** The most rounds the whole goal may take. */
  readonly rounds: number
  /** Where its result can be published once the person accepts it, as `owner/name`. */
  readonly repository?: string
}

/**
 * Something of the Lead's the person decides. `atDesk`: this one is decided at the computer. A plan that asks for more
 * than the goal has now, in money or rounds, is one of those.
 */
export interface BrowserLeadCard {
  readonly id: string
  readonly revision: number
  readonly type: 'plan' | 'waiting' | 'result' | 'other'
  readonly contractDigest: string | null
  readonly text: string
  /** A plan, whole: the project it works in, its steps with who works on each and the most they may do, and what it is held to. */
  readonly plan?: BrowserLeadPlan
  readonly at?: number
  readonly atDesk?: true
}

/** A live request of a worker of the Lead's, or a check the person may run. */
export interface BrowserLeadAction {
  readonly kind: 'worker-approval' | 'check'
  readonly id: string
  /** The command or the request, whole. */
  readonly request: string
  readonly role: string
  readonly details?: string
  readonly requestedAt?: number
}

/** `lead/thread/read` and the `lead` event: the conversation, and what a page needs to stop it or answer it. */
export interface BrowserLead {
  readonly name: string
  readonly revision: number
  /** Turned off, or it cannot run here. */
  readonly unavailable?: true
  readonly state: LeadThreadState
  readonly stage?: LeadStage
  readonly canStop: boolean
  readonly canResume: boolean
  readonly working?: { readonly since: number; readonly step?: string }
  readonly olderMessages: number
  readonly messages: readonly BrowserLeadMessage[]
  readonly cards: readonly BrowserLeadCard[]
  readonly actions: readonly BrowserLeadAction[]
  /** The goal's contract, which an answer to one of `actions` names. */
  readonly contractDigest?: string
}

/** `lead/schedule/read`: the timetable. */
export interface BrowserLeadSchedule {
  readonly tasks: readonly { readonly id: string; readonly title: string; readonly every: LeadTaskRepeat; readonly at: string; readonly project?: string; readonly paused?: boolean; readonly enabled: boolean }[]
}
