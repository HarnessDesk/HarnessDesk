import type { FlowExecution } from './flow-policy.js'
import type { GoalId } from './goal.js'
import type { HostMethodName } from './wire.js'

/** `settings` changes what is set up here, or brings up a page to change it. Only an assistant the person allowed holds it; the command line does not. */
export type ClientTier = 'read' | 'run' | 'answer' | 'settings'
export type ClientTopic = 'runs' | 'cards' | 'teams' | 'waiting' | 'notices' | 'seats' | 'reviews' | 'chats'

/** Classified private methods: available only on a host-policy client door.
 * The typed SDK uses them, while public discovery and the CLI exclude them. */
export const PRIVATE_CLIENT_METHODS = {
  'finding/play': 'run',
  'lead/desk/summary': 'read',
  'lead/usage/summary': 'read',
  'lead/chat/list': 'read',
  'lead/chat/read': 'read',
  'lead/chat/start': 'run',
  'lead/chat/send': 'run',
  'lead/chat/stop': 'run',
  // The Lead's own work ledger. A note only annotates an item the host owns; it starts, sends and spends nothing.
  'lead/work/list': 'read',
  'lead/work/read': 'read',
  'lead/work/note': 'read',
  // Asks the desk to look at what is done. The command, the result and the mark are the desk's, never the caller's.
  'lead/work/check': 'read',
  // The Lead's memory: a proposal only reaches the person's inbox, and a search reads its own notes and conversation.
  'lead/memory/propose': 'read',
  'lead/memory/search': 'read',
  // How full its own conversation is: a figure, never the conversation or its summaries.
  'lead/context/use': 'read',
  // A reminder the person asked for: an entry on the work board the person can cancel. It starts, sends and spends nothing.
  'lead/reminder/set': 'read',
  'lead/reminder/cancel': 'read',
  // A proposal to change its own settings: a card the person applies or declines. It changes nothing by itself.
  'lead/autonomy/propose': 'read',
  'lead/rules/propose': 'read',
  // A project's table of plugin steps, and a proposal for one row: it waits beside the row for the person; the
  // person's `consent/policy/set` is the only thing that changes a mode, and it is not on this door.
  'consent/policy/read': 'read',
  'consent/policy/propose': 'read',
} as const satisfies Partial<Record<HostMethodName, ClientTier>>

/** Methods only an assistant the person allowed may call: a plugin's own powers go to one they answered for by name, not to whatever runs a command. */
export const ASSISTANT_ONLY_METHODS = { 'client/plugin/use': 'run' } as const satisfies Readonly<Record<string, ClientTier>>

/** What the command line and an allowed assistant reach and the Lead does not: it starts, reads and stops its work
 * through its own tools, and it never changes what the person set. */
export const NOT_FOR_LEAD_METHODS = {
  'brief/start': 'run',
  'brief/read': 'read',
  'brief/list': 'read',
  'brief/stop': 'run',
  'brief/changes': 'read',
  'client/agents': 'read',
  'client/agent': 'read',
  'client/agent/set': 'settings',
  // Opens HarnessDesk's own sign-in page for the person. Nothing about the sign-in passes through here, but a page that
  // changes what is set up comes up only for one allowed to change settings.
  'client/agent/signIn': 'settings',
  'client/projects': 'read',
  // Brings the window to a project that is open, or asks the person whether to add the folder. It changes nothing itself.
  'client/project/show': 'read',
  'client/plugins': 'read',
  'client/plugin': 'read',
  // Work the desk does at the assistant's word: it reaches what the person let the plugin reach.
  'client/plugin/use': 'run',
  'client/plugin/set': 'settings',
  // Opens HarnessDesk's own install page for the person, who installs or does not.
  'client/plugin/install': 'settings',
} as const satisfies Partial<Record<HostMethodName, ClientTier>>

export const CLI_ONLY_METHODS = {
  'flow/person-card': 'read',
  // `harnessdesk plugin dev`'s reload of a plugin the person installed from a folder. A person's command, so no MCP
  // client or Lead reaches it, and the host answers it only while Reload from the command line is on.
  'plugin/reload': 'run',
  // A project's run record, at the command line; plugins read it through the `runRecord` proposal.
  'runRecord/read': 'read',
} as const satisfies Partial<Record<HostMethodName, ClientTier>>

/** The methods the client door answers, each with the tier it needs. */
export const CLIENT_METHODS = {
  ...PRIVATE_CLIENT_METHODS,
  ...CLI_ONLY_METHODS,
  ...NOT_FOR_LEAD_METHODS,
  'client/hello': 'read',
  'client/subscribe': 'read',
  'session/loadout': 'read',
  'attachment/seat': 'read',
  'goal/list': 'read',
  'goal/read': 'read',
  'team/intent': 'answer',
  'team/card-result': 'read',
  'flow/catalog': 'read',
  'flow/source': 'read',
  'flow/preview': 'read',
  'flow/start-goal': 'run',
  'workspace/open': 'run',
  'flow/execution': 'read',
  'flow/execution/stop': 'run',
  'flow/executions': 'read',
  'finding/run': 'read',
  'finding/list': 'read',
  'evidence/board': 'read',
  'evidence/seat': 'read',
  'insight/goal': 'read',
  'library/read': 'read',
  'library/definition': 'read',
  'library/usage': 'read',
  // What the desk offers plugins, and one plugin by id: names and schemas, never a stored setting or a secret.
  'plugin/api': 'read',
  'plugin/describe': 'read',
} as const satisfies Partial<Record<HostMethodName, ClientTier>>

/** The action, not the broad method name, grants the verb. Omitted and
 * unknown actions stay off the surface, before ordinary params validation. */
export const CLIENT_ACTION_TIERS = {
  'team/intent': { abandon: 'run', done: 'answer' },
} as const satisfies Partial<Record<HostMethodName, Readonly<Record<string, ClientTier>>>>

export function clientTierFor(method: string, params?: unknown): ClientTier | null {
  if (!Object.hasOwn(CLIENT_METHODS, method)) return null
  if (method === 'team/intent') {
    const action = typeof params === 'object' && params !== null && 'action' in params ? params.action : undefined
    return typeof action === 'string' && Object.hasOwn(CLIENT_ACTION_TIERS['team/intent'], action)
      ? CLIENT_ACTION_TIERS['team/intent'][action as 'done' | 'abandon'] : null
  }
  return CLIENT_METHODS[method as keyof typeof CLIENT_METHODS]
}

/** The Lead reads and runs, whatever other tiers the surface comes to have: it never answers for the person or changes their settings. */
export const isLeadTier = (tier: ClientTier | null): tier is 'read' | 'run' => tier === 'read' || tier === 'run'

export type ClientMethodName = keyof typeof CLIENT_METHODS
/** The local user's private socket is the authority to spend. Tiers restrict
 * verbs, not that user's processes; no caller-supplied pid proves a Seat.
 * Answering remains a separate, ungranted capability. */
export const CLIENT_TIERS_GRANTED_BY_DEFAULT: readonly ClientTier[] = ['read', 'run']
export const CLIENT_PROTOCOL = 1

/**
 * How many starts assistants may make a day on this desk, together, and how
 * much of today's number is used. Whether one may start work at all is its own
 * permission (`assistants.ts`). Host-owned state, set only from the window: no
 * method on the client surface reads or changes it. The day is the desk's
 * local calendar day; `remaining` is what is left of it.
 */
export interface McpStartsView {
  readonly version: 1
  readonly revision: number
  readonly dailyStarts: number
  /** The local day `started` counts, as `YYYY-MM-DD`. */
  readonly day: string
  readonly started: number
  readonly remaining: number
}

/** The starts a day assistants share until the person chooses a number. */
export const MCP_DAILY_STARTS_DEFAULT = 20
/** The most starts a day assistants can be allowed. */
export const MCP_DAILY_STARTS_MAX = 50

export interface FlowExecutionSummary {
  readonly id: string
  readonly team: GoalId
  readonly flow: string
  readonly state: FlowExecution['state']
  readonly round: number | null
  readonly role: string | null
  readonly reason: string | null
  readonly startedAt: number
}
