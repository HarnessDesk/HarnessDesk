import { DESK_HOST_TOOL_OWNER, DESK_TOOL_CEILINGS, reaches, type CeilingLevel, type PluginInstance, type ToolContribution } from '@harnessdesk/protocol'

/** Server-facing name for the shared policy table used by the Claude bridge too. */
export const DESK_TOOLS = DESK_TOOL_CEILINGS

/**
 * The desk tools that put words on a forge where other people read them. A
 * Seat reviewing in a blind round that has not closed may call none of them —
 * nor may a conversation it delegated to — whatever its ceiling: its
 * findings are posted with the round, together, once every reviewer has
 * finished. A ceiling says what a Seat may ever do; this says what it may not
 * do yet.
 */
export const EMBARGOED_TOOLS: Readonly<Record<string, readonly string[]>> = {
  git: ['pr_review', 'pr_comment', 'issue_comment', 'pr_thread_settle'],
}

/** Whether a tool is one a blind round's embargo holds back: only a shipped plugin's, by its own identity. */
export const publishesToForge = (tool: Pick<ToolContribution, 'name'>, plugin: PluginInstance | undefined): boolean =>
  plugin?.identity.source.kind === 'builtin' && (EMBARGOED_TOOLS[plugin.identity.id]?.includes(tool.name) ?? false)

/** What a desk tool above read does, in the words its refusal uses. */
export const TOOL_WORDS: Readonly<Record<string, { readonly doing: string; readonly ask: string }>> = {
  git_push: { doing: 'pushing a branch', ask: 'push a branch' },
  pr_create: { doing: 'opening a pull request', ask: 'open a pull request' },
  pr_update: { doing: 'changing a pull request', ask: 'change a pull request' },
  pr_merge: { doing: 'merging a pull request', ask: 'merge a pull request' },
  pr_thread_settle: { doing: 'settling a review thread', ask: 'settle a review thread' },
  run_tests: { doing: 'running the tests', ask: 'run the tests' },
  create_checkpoint: { doing: 'taking a checkpoint', ask: 'take a checkpoint' },
}

/**
 * The ceiling a tool needs. Unknown shipped tools fail closed at merge;
 * installed tools are placed from the powers their manifest was granted.
 */
export const toolCeiling = (tool: Pick<ToolContribution, 'name'> & Partial<Pick<ToolContribution, 'owner'>>, plugin: PluginInstance | undefined): CeilingLevel => {
  if (!plugin) {
    // The host's own tools are placed by the same table; any other tool without a plugin fails closed.
    const placed = tool.owner === DESK_HOST_TOOL_OWNER ? DESK_TOOLS['harnessdesk'] : undefined
    return (placed && Object.hasOwn(placed, tool.name) ? placed[tool.name] : undefined) ?? 'merge'
  }
  if (plugin.identity.source.kind === 'builtin') {
    const placed = DESK_TOOLS[plugin.identity.id]
    return (placed && Object.hasOwn(placed, tool.name) ? placed[tool.name] : undefined) ?? 'merge'
  }
  const granted = plugin.permissions
  if (granted.shell || granted.computer || granted.forge || granted.network.hosts.length > 0 || granted.agents.invoke) return 'merge'
  if (granted.workspace.write || granted.editor) return 'edit'
  return 'read'
}

// A read ceiling also lets a reviewer advance work, record evidence, or ask someone to act.
const READ_CEILING_ACTIONS = new Set([
  'claim_work', 'claim_next', 'complete_claim', 'release_claim', 'run_check',
  'record_review', 'raise_finding', 'repair_finding', 'decide_finding',
  'ask_agent', 'report_play_finding', 'browser_handoff', 'picture_compare',
])

/** A shipped tool that only observes on this call. Installed tools are always tracked. */
export const deskToolInspects = (tool: ToolContribution, plugin: PluginInstance | undefined, args: unknown): boolean => {
  if (plugin?.identity.source?.kind !== 'builtin' || READ_CEILING_ACTIONS.has(tool.name)) return false
  const waitsOnPage = plugin.identity.id === 'browser' && tool.name === 'browser_page' && args && typeof args === 'object' && 'action' in args && args.action === 'wait'
  if (!waitsOnPage && !(plugin.identity.id === 'team' && tool.name === 'check_conflicts') && toolCeiling(tool, plugin) !== 'read') return false
  const fields = tool.inputSchema.properties
  const savesPicture = fields && typeof fields === 'object' && Object.hasOwn(fields, 'saveAs') &&
    args && typeof args === 'object' && 'saveAs' in args && typeof args.saveAs === 'string'
  return !savesPicture
}

/** What a granted power lets a plugin do, by the level a Seat needs for it: the same powers `toolCeiling` places above. */
const powersAt = (granted: PluginInstance['permissions'], needs: CeilingLevel): readonly string[] => needs === 'merge' ? [
  ...(granted.shell ? ['run programs on this computer'] : []),
  ...(granted.computer ? ['operate apps on this computer'] : []),
  ...(granted.forge ? ['act on pull requests and issues'] : []),
  ...(granted.network.hosts.length > 0 ? ['reach the network'] : []),
  ...(granted.agents.invoke ? ['start other agents'] : []),
] : granted.workspace.write || granted.editor ? ['change files in this project'] : []

/**
 * Why an installed plugin's tools are beyond a Seat or a conversation that
 * may only `level`: the plugin's own name and the power it holds, never the
 * level's name alone — "merge refused" says nothing about a tool that runs a
 * program. Said by the tool gate, and before a start by a Flow's preview.
 */
export const installedPluginRefusal = (plugin: PluginInstance, level: CeilingLevel): string => {
  const powers = powersAt(plugin.permissions, toolCeiling({ name: '' }, plugin))
  const said = powers.length > 2 ? `${powers.slice(0, -1).join(', ')} and ${powers.at(-1)}` : powers.join(' and ')
  return `${plugin.identity.name} can ${said}, so a seat that may only ${level} cannot use it.`
}

/**
 * The desk's own tools that change things no folder bounds, by the plugin that ships them, in the words a question to the person uses
 * for what they do. A list of folders judges the folder a tool runs in; for a browser, the computer, a device or the project's own test
 * command that folder says nothing of what is changed, so a conversation limited to some folders is asked about each of them. Every
 * change one of these plugins makes is among them, and what they only read is not.
 */
export const BEYOND_FOLDERS: Readonly<Record<string, string>> = {
  browser: 'use the browser',
  computer: 'use the computer',
  simulator: 'use the iOS Simulator',
  android: 'use the Android device',
  tests: 'run the tests',
  servers: 'manage a development server',
}

/**
 * What a tool does that no folder bounds, in the words a question uses, or `undefined` for a tool the folder it runs in does judge. Only
 * a shipped plugin's tool is named so, by its own identity: an installed plugin is placed by the powers it was granted, whatever it calls
 * itself, and a tool nobody is known to own is placed at merge and named nothing.
 */
export const beyondFolders = (tool: Pick<ToolContribution, 'name'>, plugin: PluginInstance | undefined): string | undefined =>
  plugin?.identity.source.kind === 'builtin' && reaches(toolCeiling(tool, plugin), 'edit') ? BEYOND_FOLDERS[plugin.identity.id] : undefined
