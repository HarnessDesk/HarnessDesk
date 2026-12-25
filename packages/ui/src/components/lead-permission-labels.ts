import { LEAD_STEP_THINKING, leadStepWords, type ClientMethodName, type CLI_ONLY_METHODS, type NOT_FOR_LEAD_METHODS } from '@harnessdesk/protocol'

type LeadMethod = Exclude<ClientMethodName, keyof typeof CLI_ONLY_METHODS | keyof typeof NOT_FOR_LEAD_METHODS>

/** One human vocabulary for permission cards and host-observed activity. Unknown calls stay Thinking. */
const LEAD_METHOD_LABELS: Readonly<Record<LeadMethod, { readonly permission: string; readonly activity?: string }>> = {
  'lead/usage/summary': { permission: 'Read account allowance', activity: 'Checking what is left' },
  'lead/desk/summary': { permission: 'Read the desk summary', activity: 'Reading the desk' },
  'lead/chat/list': { permission: 'List project chats', activity: 'Finding chats' },
  'lead/chat/read': { permission: 'Read a project chat', activity: 'Reading a chat' },
  'lead/chat/start': { permission: 'Start a project chat', activity: 'Starting a chat' },
  'lead/chat/send': { permission: 'Message a project chat', activity: 'Messaging a chat' },
  'lead/chat/stop': { permission: 'Stop a project chat', activity: 'Stopping a chat' },
  'lead/context/use': { permission: 'Read its own context use', activity: 'Checking its context' },
  'client/hello': { permission: 'Connect to the desk' },
  'client/subscribe': { permission: 'Watch desk activity' },
  'session/loadout': { permission: 'Read conversation context' },
  'attachment/seat': { permission: 'Read worker attachments' },
  'goal/list': { permission: 'List Teams', activity: 'Finding Teams' },
  'goal/read': { permission: 'Read a Team', activity: 'Reading a Team' },
  'team/card-result': { permission: 'Read a card result' },
  'team/intent': { permission: 'Update a Team' },
  'flow/catalog': { permission: 'Browse Flows', activity: 'Finding workflows' },
  'flow/source': { permission: 'Read a Flow', activity: 'Reading a workflow' },
  'flow/preview': { permission: 'Preview a run', activity: 'Checking the plan' },
  'flow/start-goal': { permission: 'Start a run', activity: 'Starting work' },
  'workspace/open': { permission: 'Open a project' },
  'flow/execution': { permission: 'Read a run', activity: 'Checking work' },
  'flow/execution/stop': { permission: 'Stop a run', activity: 'Stopping work' },
  'flow/executions': { permission: 'List runs', activity: 'Checking runs' },
  'finding/play': { permission: 'Judge a play finding' },
  'finding/run': { permission: 'Read run findings' },
  'finding/list': { permission: 'List findings' },
  'evidence/board': { permission: 'Read board evidence', activity: 'Reading the board' },
  'evidence/seat': { permission: 'Read worker evidence', activity: 'Checking a worker' },
  'insight/goal': { permission: 'Read Team insights', activity: 'Checking a Team' },
  'library/read': { permission: 'Browse the library' },
  'library/definition': { permission: 'Read a library item' },
  'library/usage': { permission: 'Count skill use', activity: 'Counting skill use' },
  'lead/work/list': { permission: 'List tracked work', activity: 'Checking the work list' },
  'lead/work/read': { permission: 'Read a work item', activity: 'Reading a work item' },
  'lead/work/note': { permission: 'Note on a work item', activity: 'Noting progress' },
  'lead/work/check': { permission: 'Find out whether finished work is done', activity: 'Checking what is done' },
  'lead/memory/propose': { permission: 'Offer a note to keep', activity: 'Offering a note to keep' },
  'lead/memory/search': { permission: 'Search its notes and earlier conversation', activity: 'Looking back' },
  'lead/reminder/set': { permission: 'Set a reminder', activity: 'Setting a reminder' },
  'lead/reminder/cancel': { permission: 'Cancel a reminder', activity: 'Cancelling a reminder' },
  'lead/autonomy/propose': { permission: 'Propose a setting for you to apply', activity: 'Proposing a setting' },
  'lead/rules/propose': { permission: 'Propose a rule for you to apply', activity: 'Proposing a rule' },
  'consent/policy/read': { permission: 'Read how plugin steps are allowed in a project', activity: 'Checking plugin steps' },
  'consent/policy/propose': { permission: 'Propose a mode for a plugin step for you to apply', activity: 'Proposing a mode for a plugin step' },
  'plugin/api': { permission: 'Read what the desk offers plugins', activity: 'Checking plugins' },
  'plugin/describe': { permission: 'Read what a plugin may do', activity: 'Reading a plugin' },
}
export const PERMISSION_LABELS = Object.fromEntries(Object.entries(LEAD_METHOD_LABELS)
  .map(([method, labels]) => [method, labels.permission])) as Partial<Record<ClientMethodName, string>>
/** An older desk publishes only the method; the host's step words come first, so both surfaces say the same. */
export const leadActivityLabel = (method?: string | null): string =>
  !method ? LEAD_STEP_THINKING : leadStepWords(method) ?? (Object.hasOwn(LEAD_METHOD_LABELS, method) ? LEAD_METHOD_LABELS[method as LeadMethod].activity : undefined) ?? LEAD_STEP_THINKING
