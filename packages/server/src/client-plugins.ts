import {
  reaches, type ClientPlugin, type ClientPluginAnswer, type ClientPluginDetail, type ClientPluginTool, type PluginInstance, type ToolContribution,
} from '@harnessdesk/protocol'
import { toolIsGated } from '@harnessdesk/cordis-host'

import { screenBuiltInAnswer } from './assistant-screen.js'
import { toolCeiling } from './ceilings/tools.js'
import { called } from './client-agents.js'
import type { HostContext } from './methods/context.js'

/**
 * The desk's plugins as an assistant sees them through the client door, and
 * the two things it may do with one: use a tool, and turn it on or off.
 *
 * A tool an agent uses belongs to a conversation, and that is where its limits
 * and the person's answers live. An assistant's call belongs to none, so it
 * may use only what needs neither: a built-in tool that reads, and an
 * installed plugin's own tools under what the person let that plugin do. The
 * rest is work for an agent, and the assistant starts a task for it.
 */

/** The built-in plugins whose reading tools need a folder and nothing else. The others look at a conversation, a device or a page one opened. */
const STANDALONE: ReadonlySet<string> = new Set(['git', 'files', 'search', 'web'])

/** The most text one answer carries. */
const ANSWER_CHARS = 64_000

const IN_A_TASK = 'An assistant cannot use this tool itself. Start a task and ask its agent to use it.'
export const ASKS_IN_A_TASK = 'HarnessDesk asks the person before this runs, and only a task can ask. Start a task and ask its agent to use it.'

const refused = (message: string, wireCode = 'refused'): never => { throw Object.assign(new Error(message), { wireCode }) }

/** Why an assistant cannot use this tool itself, or null when it can. */
export function refuseAssistantTool(tool: ToolContribution, plugin: PluginInstance): string | null {
  if (toolIsGated(tool)) return ASKS_IN_A_TASK
  if (plugin.identity.source.kind === 'builtin') {
    return STANDALONE.has(plugin.identity.id) && !reaches(toolCeiling(tool, plugin), 'edit') ? null : IN_A_TASK
  }
  // One that starts agents would pass by today's number of starts, and one that acts on pull requests could merge. One
  // that uses other plugins' tools would run them in the project the window has open, not in the one named.
  return plugin.permissions.agents.invoke || plugin.permissions.forge || plugin.permissions.calls?.length ? IN_A_TASK : null
}

const toolsOf = (plugin: PluginInstance): readonly ToolContribution[] =>
  plugin.enabled && plugin.state.type === 'active' ? plugin.contributions.filter((one): one is ToolContribution => one.kind === 'tool') : []

const problemOf = ({ state }: PluginInstance): string | undefined =>
  state.type === 'failed' ? state.message
    : state.type === 'unavailable' ? state.reason
    : state.type === 'pending' && state.waitingFor.length > 0 ? `It is waiting for ${state.waitingFor.join(', ')}.`
    : undefined

const shared = (plugin: PluginInstance): Omit<ClientPlugin, 'tools'> => {
  const { identity, enabled, state } = plugin
  const problem = enabled ? problemOf(plugin) : undefined
  return {
    id: identity.id, name: identity.name,
    ...(identity.description ? { description: identity.description } : {}), ...(identity.version ? { version: identity.version } : {}),
    source: identity.source.kind, enabled, state: state.type, ...(problem ? { problem } : {}),
  }
}

export const clientPlugins = (ctx: HostContext): readonly ClientPlugin[] => ctx.extensions().plugins()
  .map(plugin => ({ ...shared(plugin), tools: toolsOf(plugin).filter(tool => refuseAssistantTool(tool, plugin) === null).length }))

const pluginOf = (ctx: HostContext, id: string): PluginInstance =>
  ctx.extensions().plugins().find(one => one.identity.id === id) ?? refused(`No plugin called ${id} on this desk. ${called('plugins', ctx.assistant !== undefined)} lists the ones there are.`, 'notFound')

const detailOf = (plugin: PluginInstance): ClientPluginDetail => ({
  ...shared(plugin),
  tools: toolsOf(plugin).map((tool): ClientPluginTool => {
    const why = refuseAssistantTool(tool, plugin)
    return { name: tool.name, ...(tool.title ? { title: tool.title } : {}), description: tool.description, inputSchema: tool.inputSchema, ...(why ? { refused: why } : {}) }
  }),
})

export const clientPlugin = (ctx: HostContext, params: { readonly plugin: string }): ClientPluginDetail => detailOf(pluginOf(ctx, params.plugin))

export async function useClientPlugin(ctx: HostContext, params: {
  readonly plugin: string; readonly tool: string; readonly arguments: Readonly<Record<string, unknown>>; readonly project?: string
}): Promise<ClientPluginAnswer> {
  const plugin = pluginOf(ctx, params.plugin)
  if (!plugin.enabled) return refused(`${plugin.identity.name} is turned off. ${called('plugin set', ctx.assistant !== undefined)} turns it on.`)
  if (plugin.state.type !== 'active') return refused([`${plugin.identity.name} is not running.`, problemOf(plugin)].filter(Boolean).join(' '))
  const tool = toolsOf(plugin).find(one => one.name === params.tool)
  if (!tool) return refused(`${plugin.identity.name} has no tool called ${params.tool}. ${called('plugin tools', ctx.assistant !== undefined)} lists the ones it has.`, 'notFound')
  const why = refuseAssistantTool(tool, plugin)
  if (why !== null) return refused(why)
  const builtIn = plugin.identity.source.kind === 'builtin'
  const { result, project } = await ctx.runAssistantTool(tool.id, params.arguments, {
    ...(params.project !== undefined ? { project: params.project } : {}), ...(ctx.clientSignal ? { signal: ctx.clientSignal } : {}),
    // Git answers for the repository, whichever folder of it the person opened.
    repository: builtIn && plugin.identity.id === 'git',
    ...(ctx.assistant ? { stillAllowed: ctx.assistant.stillAllowed } : {}),
  })
  if (!result.ok) return refused(result.error, 'pluginToolFailed')
  const said = result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
  const text = builtIn ? await screenBuiltInAnswer(tool.name, params.arguments, project, said) : said
  const images = result.content.filter(part => part.type === 'image').length
  return {
    plugin: plugin.identity.id, tool: tool.name, project, text: text.slice(0, ANSWER_CHARS),
    ...(images > 0 ? { images } : {}), ...(text.length > ANSWER_CHARS ? { truncated: true as const } : {}),
  }
}

export async function setClientPlugin(ctx: HostContext, params: { readonly plugin: string; readonly enabled: boolean }): Promise<ClientPluginDetail> {
  const plugin = pluginOf(ctx, params.plugin)
  // One that is not running has registered nothing, so nobody can say what it would check.
  if (!params.enabled && plugin.enabled && plugin.state.type !== 'active') {
    return refused(`${plugin.identity.name} is not running, so HarnessDesk cannot tell what it checks. The person turns it off in HarnessDesk.`)
  }
  // It looks at what agents do before they do it, so without it they may do more.
  if (!params.enabled && plugin.enabled && plugin.contributions.some(one => one.kind === 'hook' && one.event === 'preToolUse')) {
    return refused(`${plugin.identity.name} checks what agents do before they do it, so the person turns it off in HarnessDesk.`)
  }
  ctx.assistant?.stillAllowed()
  if (plugin.enabled !== params.enabled) await ctx.extensions().setEnabled(plugin.identity.id, params.enabled)
  return detailOf(pluginOf(ctx, params.plugin))
}
