import { unwrapGitCommand } from './git-steer.js'
import { FLOW_BOARD_TOOL_NAMES } from './approval.js'
import type { CapabilityContribution, PluginInstance } from './capability.js'
import type { ToolCallItem } from './items.js'

/**
 * A tool call, said the way a person would say it.
 *
 * A wire name — `browser_open`, `mcp__harnessdesk__browser_click` — is what
 * you need to write a permission rule against, and it is the answer on the
 * Permissions page and inside an opened step. It is not what you need when
 * you are reading a history of what an agent did, so everywhere a step is
 * summarised it reads as a sentence instead.
 *
 * A plugin's short title is the sentence. Older plugins fall back to the
 * first sentence of their description, then to the identifier as words.
 */

/**
 * The name a plugin registered, recovered from the name an agent called.
 *
 * Agents namespace the tools a host lends them and they do not agree on how:
 * Claude Code sends `mcp__harnessdesk__browser_open`, Codex sends
 * `browser_open`. Both are the same tool, and a lookup that only knows one of
 * the spellings silently works for one agent and not the other.
 */
export const bareToolName = (tool: string): string => {
  if (isPhrase(tool)) return tool
  const parts = tool.split('__').filter(Boolean)
  return (parts.length > 1 ? parts[parts.length - 1] : tool) ?? tool
}

/**
 * Whether an adapter already handed over words rather than an identifier.
 *
 * Claude Code names a write `Write /path/to/file`. That is a sentence
 * already, and taking it apart the way an identifier is taken apart turns the
 * path into a row of unrelated words.
 */
const isPhrase = (tool: string): boolean => /[\s/]/.test(tool)

/**
 * Adapters wrap a command in backticks because they expect a markdown
 * renderer. A transcript row is not one, so the marks arrive as themselves and
 * the row shows its own source code.
 */
const unbacktick = (tool: string): string => {
  const trimmed = tool.trim()
  return trimmed.length > 1 && trimmed.startsWith('`') && trimmed.endsWith('`')
    ? trimmed.slice(1, -1).trim()
    : trimmed
}

/**
 * The command a shell was asked to run, without the shell.
 *
 * Codex hands every command over as an argv that begins with a login shell —
 * `/bin/zsh -lc 'echo hi'` — and its own transcript shows `echo hi`. The
 * wrapper is how the agent runs things, not what it ran, and a row that
 * prints it spends its width on the same eleven characters every time.
 *
 * Only a wrapper that is unmistakably one is removed: a shell by name, a
 * `-c` flag, and a single argument after it. Anything else is returned whole,
 * because a command we cannot parse is still a command someone ran.
 */
export const shellCommandOf = (command: string): string => unwrapGitCommand(command)

/** The identifier as words: `browser_open` → "Browser open". */
export const toolWords = (tool: string): string => {
  const bare = unbacktick(bareToolName(tool))
  if (isPhrase(bare)) return bare
  // `TaskOutput`, `WebFetch`: a CamelCase identifier is two words that the
  // row would otherwise print as one token — a wire name wearing a capital.
  // Split at each lower-to-upper seam and set the rest in sentence case;
  // an all-caps word (an acronym) keeps its capitals.
  const words = bare
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .split(/\s+/)
    .map((word, index) => (index > 0 && /^[A-Z][a-z]+$/.test(word) ? word.toLowerCase() : word))
    .join(' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * The wire name, when there is one worth showing.
 *
 * Inside an opened step it answers "what do I write a permission rule
 * against" — but only when it *is* an identifier. Claude Code sends the
 * command itself as the tool name, so for those calls the "wire name" is the
 * same string the row already shows, and printing it under the row is not
 * disclosure, it is the sentence twice.
 */
export const wireNameOf = (tool: string): string | null => {
  const clean = unbacktick(tool)
  // A PascalCase identifier already appears as words in the headline.
  return clean.length === 0 || isPhrase(clean) || (/^[A-Z][A-Za-z0-9]*$/.test(clean) && toolWords(clean) !== clean) ? null : clean
}

/**
 * Every tool the host lends agents, by every name one might call it.
 *
 * Built once from the contributions and reused, because a transcript asks
 * this question for every row it draws.
 */
export const toolSentences = (
  contributions: readonly CapabilityContribution[],
): ReadonlyMap<string, string> => {
  const out = new Map<string, string>()
  for (const contribution of contributions) {
    if (contribution.kind !== 'tool') continue
    const sentence = contribution.title?.trim() || contribution.description.split('. ')[0]?.trim()
    if (!sentence) continue
    out.set(contribution.name, sentence)
    out.set(`${contribution.namespace}_${contribution.name}`, sentence)
  }
  return out
}

/**
 * A tool whose whole job is to set the conversation's plan.
 *
 * Every agent has one and none agree on its name: Claude Code's TodoWrite,
 * Codex's `update_plan`, Cursor's CreatePlan, DeepSeek Harness's `todo_write`
 * — which is also the name HarnessDesk's own todo plugin registers, so a
 * lookup by name alone described DeepSeek's call with the plugin's sentence.
 * Matched on the bare name, never on a phrase an adapter already wrote.
 */
const PLAN_TOOLS = /^(todowrite|todo_write|update_plan|plan|task_list|create_plan)\b/i

export const isPlanTool = (tool: string): boolean => {
  const bare = unbacktick(bareToolName(tool))
  return !isPhrase(bare) && PLAN_TOOLS.test(bare)
}

export type ToolSentenceDetail =
  | { readonly kind: 'plan' }
  | { readonly kind: 'read'; readonly target: string }
  | { readonly kind: 'search'; readonly pattern: string; readonly folder?: string }
  | { readonly kind: 'edit'; readonly target: string }
  | { readonly kind: 'write'; readonly target: string }
  | { readonly kind: 'fileChange'; readonly target: string }
  | { readonly kind: 'command'; readonly command: string }
  | { readonly kind: 'webSearch'; readonly query: string }
  | { readonly kind: 'list'; readonly target?: string }
  /**
   * `ask_agent`: the asked agent's display name (`RuntimeInfo.presentation.name`,
   * never a brand written in code), or null when the desk no longer knows it.
   */
  | { readonly kind: 'ask'; readonly agent: string | null; readonly running?: boolean }

/**
 * What a known action did, with the object that makes the sentence useful.
 *
 * Tool identifiers answer which implementation ran, while these details
 * answer what the person would look for in the transcript. Keeping the
 * grammar here gives every adapter one vocabulary without teaching a screen
 * the spellings each adapter happens to send.
 */
const detailedSentence = (tool: string, detail: ToolSentenceDetail): string => {
  switch (detail.kind) {
    case 'plan':
      return 'Updated the plan'
    case 'read':
      return `Read ${detail.target}`
    case 'search':
      return `Searched for ${detail.pattern}${detail.folder ? ` in ${detail.folder}` : ''}`
    case 'edit':
      return `Edited ${detail.target}`
    case 'write':
      return `Created ${detail.target}`
    case 'fileChange':
      return /^(?:write|create)(?:[^a-z]|$)/i.test(bareToolName(tool))
        ? `Created ${detail.target}`
        : `Edited ${detail.target}`
    case 'command':
      return `Ran ${detail.command}`
    case 'webSearch':
      return `Searched the web for ${detail.query}`
    case 'list':
      return detail.target ? `Listed ${detail.target}` : 'Listed files'
    case 'ask':
      return `${detail.running ? 'Asking' : 'Asked'} ${detail.agent ?? 'another agent'}`
  }
}

/** What this call did, as a sentence. Falls back to the identifier as words. */
export const toolSentence = (
  tool: string,
  sentences: ReadonlyMap<string, string>,
  detail?: ToolSentenceDetail,
): string =>
  detail
    ? detailedSentence(tool, detail)
    : sentences.get(bareToolName(tool)) ?? sentences.get(tool) ?? toolWords(tool)

/** Board mechanics read as actions. The exact identifier stays inside the opened tool row. */
const BOARD_TITLES: Readonly<Partial<Record<string, string>>> = {
  list_intents: 'Read the task list', add_intent: 'Add a task',
  claim_work: 'Pick up a task', claim_next: 'Pick up the next task',
  check_conflicts: 'Check who is editing these files', complete_claim: 'Finish the task',
  commit_work: 'Save the changes in Git', release_claim: 'Return the task',
  get_context: 'Read the previous result', get_team_status: 'See what the team is doing',
  await_work: 'Wait for a task', await_member: 'Wait for another agent',
  review_candidates: 'Read the changes to review', record_review: 'Save the review',
  raise_finding: 'Report a problem', repair_finding: 'Report a fix',
  decide_finding: 'Check a reported fix', list_findings: 'Read the reported problems',
  run_check: 'Run the check',
}

/** The transcript's tool label, with the MCP server named where it supplied the tool. */
export const transcriptToolTitle = (
  { tool, source }: Pick<ToolCallItem, 'tool' | 'source'>,
  fallback = toolWords(tool),
): string => {
  const board = source.kind === 'mcp' ? source.server === 'harnessdesk'
    : source.kind === 'dynamic' && (source.namespace === 'hd_team' || source.namespace === 'team')
  const name = bareToolName(tool).replace(/^team_/, '')
  const title = board && Object.hasOwn(BOARD_TITLES, name) ? BOARD_TITLES[name] ?? fallback : fallback
  return source.kind === 'mcp' ? `${source.server} · ${title}` : title
}

/**
 * The shortest suffix of each path that still names only that path.
 *
 * Repeated mentions of one path are one name, not a collision. Distinct files
 * with the same base name grow one directory at a time until the reader can
 * tell them apart.
 */
export const shortestUniquePathLabels = (paths: readonly string[]): ReadonlyMap<string, string> => {
  const unique = [...new Set(paths)]
  const parts = new Map(
    unique.map((path) => [path, path.split('/').filter((part) => part.length > 0)] as const),
  )
  const labels = new Map<string, string>()

  for (const path of unique) {
    const own = parts.get(path) ?? [path]
    let width = 1
    while (
      width < own.length &&
      unique.some((other) => {
        if (other === path) return false
        const theirs = parts.get(other) ?? [other]
        return theirs.slice(-width).join('/') === own.slice(-width).join('/')
      })
    ) {
      width += 1
    }
    labels.set(path, own.slice(-width).join('/'))
  }

  return labels
}

/**
 * The tools one plugin lends, by the bare name an agent calls them.
 *
 * Used where a surface cares *which* plugin is acting rather than what the
 * call is called — the browser pane, which has to know whether the step in
 * flight is one of its own.
 */
export const toolsOfPlugin = (
  pluginId: string,
  plugins: readonly PluginInstance[],
  contributions: readonly CapabilityContribution[],
): ReadonlyMap<string, string> => {
  const owners = new Set(
    plugins.filter((instance) => instance.identity.id === pluginId).map((instance) => instance.instanceId),
  )
  const out = new Map<string, string>()
  for (const contribution of contributions) {
    if (contribution.kind !== 'tool' || !owners.has(contribution.owner)) continue
    const sentence = contribution.description.split('. ')[0]?.trim() ?? contribution.name
    out.set(contribution.name, sentence)
  }
  return out
}

/**
 * What each of the desk's board tools does, as the end of "<agent> wants to use HarnessDesk's board to …".
 *
 * A plugin's own description is a noun phrase for a reader of the tool list, not something that follows "wants
 * to", so a permission card says it in a verb phrase. Keyed by the shared tool list, so a board tool added without
 * its words fails the compiler, and a card never falls back to the wire name.
 */
export const BOARD_TOOL_PHRASES: Readonly<Record<(typeof FLOW_BOARD_TOOL_NAMES)[number], string>> = {
  list_intents: "list the board's work items",
  add_intent: 'add a work item to the board',
  claim_work: 'claim a work item',
  claim_next: 'claim the next work item',
  await_work: 'wait for new work on the board',
  await_member: "wait for another agent's turn to finish",
  check_conflicts: 'check whether files are already claimed',
  complete_claim: 'mark its work item done',
  commit_work: 'commit its work',
  run_check: "run the flow's check",
  release_claim: 'hand its work item back to the board',
  get_context: 'read what a finished work item left for it',
  get_team_status: 'see who is on the team and what each holds',
  review_candidates: 'list the revisions it can review',
  record_review: 'record its review on the board',
  raise_finding: 'record a finding from its review',
  repair_finding: 'say it has repaired a finding',
  decide_finding: 'judge a finding it raised earlier',
  list_findings: "list the board's findings",
}

/** A board tool as a verb phrase; an unknown name falls back to its identifier as lower-case words, never the wire name. */
export const boardToolPhrase = (tool: string): string => {
  const bare = bareToolName(tool) as (typeof FLOW_BOARD_TOOL_NAMES)[number]
  return BOARD_TOOL_PHRASES[bare] ?? toolWords(tool).toLowerCase()
}
