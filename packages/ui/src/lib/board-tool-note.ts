import { DESK_TOOL_CEILINGS, FLOW_BOARD_TOOL_NAMES, toolWords, type Approval } from '@harnessdesk/protocol'

const DESK_TOOLS = new Set(Object.values(DESK_TOOL_CEILINGS).flatMap(Object.keys))

/**
 * The spellings agents title a desk tool's request with: `mcp__server__tool`, `server__tool` and `tool (server MCP
 * Server)`. A single-underscore `server_tool` is not one: it cannot tell the server's name from the tool's, so a
 * server named `harnessdesk_git` would read as the desk's own `git_*` tools.
 */
const DESK_TOOL_TITLES = [
  /^(?:mcp__)?harnessdesk__([a-z0-9_]+)$/,
  /^([a-z0-9_]+) \(harnessdesk MCP Server\)$/,
]

/** The desk's tool a call is titled with, or null when the title names no tool of the desk's. */
export const deskToolTitled = (title: string): string | null =>
  DESK_TOOL_TITLES.map((spelling) => spelling.exec(title)?.[1]).find((name) => name !== undefined) ?? null

/** The same spellings for any server's tool. Two underscores part the server from the tool; one does not. */
const SERVER_TOOL_TITLES = [
  /^(?:mcp__)?(?<server>[A-Za-z0-9][A-Za-z0-9.-]*(?:_[A-Za-z0-9.-]+)*?)__(?<tool>[A-Za-z0-9][A-Za-z0-9_-]*)$/,
  /^(?<tool>[A-Za-z0-9][A-Za-z0-9_-]*) \((?<server>[^()]+) MCP Server\)$/,
]

/**
 * A permission summary that names one of the desk's own tools, in words. Agents title the request with the wire
 * name — `mcp__harnessdesk__git_log`, `git_log (harnessdesk MCP Server)`, `harnessdesk__browser_open` — which is how
 * they call it, not what it does. Where the tool's own title is known (`toolSentences`, the words its transcript row
 * uses) the summary says what it does; otherwise its name as words. Only the server's name vouches for it, so the
 * sentence says "the harnessdesk server", not HarnessDesk.
 */
export const permissionSummary = (summary: string, sentences?: ReadonlyMap<string, string>): string => {
  const tool = DESK_TOOL_TITLES.map((title) => title.exec(summary)?.[1]).find((name) => name !== undefined && DESK_TOOLS.has(name))
  if (!tool) {
    // Another server's tool, titled by its wire name, reads as that server's
    // tool in words: the identifier alone was the whole description of an
    // external browser request (blind test K28).
    // The desk's own server name on a tool it does not have stays as sent:
    // worded, it would read as one of the desk's tools.
    const other = SERVER_TOOL_TITLES.map((title) => title.exec(summary)).find((match) => match !== null)
    const server = other?.groups?.['server']
    return other && server && server.toLowerCase() !== 'harnessdesk'
      ? `Use the ${server} server's ${toolWords(other.groups!['tool']!)} tool`
      : summary
  }
  const sentence = sentences?.get(tool)?.trim().replace(/[.!?]+$/, '')
  return sentence
    ? `Use the harnessdesk server to ${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`
    : `Use the harnessdesk server's ${toolWords(tool)} tool`
}

/**
 * The board tool a permission request names, when it is one of the desk's own. The docked approval and the
 * Overview's Needs-you row word its grants the same way, so one answer reads the same wherever it is asked.
 */
export const boardToolNamedBy = (approval: Approval | undefined): string | null => {
  if (approval?.type !== 'permission' || approval.asks === 'tool') return null
  const match = /^([a-z_]+) \(harnessdesk MCP Server\)$/.exec(approval.summary)
  return match && FLOW_BOARD_TOOL_NAMES.includes(match[1] as typeof FLOW_BOARD_TOOL_NAMES[number]) ? match[1]! : null
}

/** One sentence shared by the real approval, the catalogue and the preview. */
export interface BoardToolNoteInput {
  /** What the tool does, as a verb phrase (`boardToolPhrase`). */
  readonly phrase: string
  readonly runtimeName: string
  readonly permanentApprovalSetting: string
  readonly hasPermanentOption: boolean
}

export interface BoardToolNote {
  readonly text: string
  readonly title?: string
}

export const boardToolNote = ({
  phrase,
  runtimeName,
  permanentApprovalSetting,
  hasPermanentOption,
}: BoardToolNoteInput): BoardToolNote => {
  const sentence = phrase.trim().replace(/[.!?]+$/, '')
  return {
    text: [
      `${runtimeName} wants to use HarnessDesk's board to ${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}.`,
      "HarnessDesk can't confirm which server is asking.",
      ...(!hasPermanentOption
        ? [`To always allow, turn on permanent tool approval in ${runtimeName}'s settings.`]
        : []),
    ].join(' '),
    ...(!hasPermanentOption ? { title: permanentApprovalSetting } : {}),
  }
}

/** An agent's choice as a card reads it. The adapter types an `approveAlways` choice's scope in `grant`. */
export interface GrantOption {
  readonly id: string
  readonly label: string
  readonly description?: string | undefined
  readonly intent: string
  readonly grant?: 'session-tool' | 'session-server' | 'permanent' | undefined
}

/** Whether the agent offers any grant that outlives the session; if not, the card says how to turn that on. */
export const offersPermanentGrant = (options: readonly GrantOption[]): boolean =>
  options.some((option) => option.grant === 'permanent')

/**
 * The one grant the card may relabel "Allow for this session": the agent's tool-scoped session grant, when there is
 * exactly one. A server-wide grant beside it keeps the agent's own explicit label, so a broader grant is never
 * softened to read like the narrow one, and the two never share a name.
 */
export const sessionOptionToRelabel = (options: readonly GrantOption[]): GrantOption | null => {
  const tool = options.filter((option) => option.grant === 'session-tool')
  return tool.length === 1 ? tool[0]! : null
}

/** The plain approve choice, when there is exactly one: agents word it differently ("Allow"). */
export const onceOptionToRelabel = (options: readonly GrantOption[]): GrantOption | null => {
  const once = options.filter((option) => option.intent === 'approve')
  return once.length === 1 ? once[0]! : null
}

/** The label a button carries. Only these two choices are relabelled, and only when the adapter declared the words. */
export const boardToolLabel = (
  option: GrantOption,
  options: readonly GrantOption[],
  labels: { readonly session?: string | undefined; readonly once?: string | undefined },
): string =>
  labels.session && sessionOptionToRelabel(options)?.id === option.id ? labels.session
    : labels.once && onceOptionToRelabel(options)?.id === option.id ? labels.once
      : option.label

/** Where a button sits when the card explains a board-tool request: grants stay quiet and apart from the plain Allow. */
export const boardToolPlacement = (option: GrantOption): 'safe' | 'proceed' =>
  option.intent === 'deny' || option.intent === 'cancel' || option.intent === 'approveAlways' ? 'safe' : 'proceed'
