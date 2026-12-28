import { splitSessionKey, type AgentItem, type CapabilityContribution, type PluginInstance, type PluginJob, type Session, type SessionKey, type UiPanelData } from '@harnessdesk/protocol'

import { deskToolTitled } from './board-tool-note'

type Panel = Extract<CapabilityContribution, { kind: 'ui' }>

/**
 * Where a plugin's panels go. The desk decides, not the plugin.
 *
 * - A plugin with a screen of its own has room for everything there. Its
 *   sidebar row says it is there and what it is doing, and its panels are
 *   drawn beside a conversation that used it, never in the sidebar.
 * - A plugin without a screen gets one row in the sidebar, folded until the
 *   person opens it. Several panels are one row under the plugin's name.
 */
export const isPanelData = (data: unknown): data is UiPanelData =>
  typeof data === 'object' && data !== null && Array.isArray((data as { blocks?: unknown }).blocks)

const pluginOf = (plugins: readonly PluginInstance[], panel: Pick<Panel, 'owner'>): PluginInstance | undefined =>
  plugins.find(plugin => plugin.instanceId === panel.owner)

const hasScreen = (plugin: PluginInstance | undefined): boolean => plugin?.app !== undefined

/**
 * The panels the sidebar draws, one group to a row: none of a plugin with a
 * screen of its own, and all of another plugin's together. They stay separate
 * contributions, so an editor in one keeps its draft when another arrives.
 */
export const sidebarPanels = (panels: readonly Panel[], plugins: readonly PluginInstance[]): readonly (readonly Panel[])[] => {
  const byOwner = new Map<string, Panel[]>()
  const groups: Panel[][] = []
  for (const panel of panels) {
    if (hasScreen(pluginOf(plugins, panel))) continue
    const owned = panel.component === 'hd.panel' ? byOwner.get(String(panel.owner)) : undefined
    if (owned) { owned.push(panel); continue }
    const group = [panel]
    if (panel.component === 'hd.panel') byOwner.set(String(panel.owner), group)
    groups.push(group)
  }
  return groups
}

/**
 * The desk's tool a call reached. Codex hands over the desk's tools under
 * their own names; other agents reach them through the desk's server and put
 * its name on them. A bare name from anywhere else is another tool that
 * happens to share it.
 */
export const deskToolOf = (item: Extract<AgentItem, { type: 'toolCall' }>): string | null =>
  deskToolTitled(item.tool) ??
  (item.source.kind === 'dynamic' || (item.source.kind === 'mcp' && item.source.server === 'harnessdesk') ? item.tool : null)

export interface ConversationPlugin {
  readonly plugin: PluginInstance
  readonly panels: readonly Panel[]
}

/**
 * The plugins with a screen that this conversation used, with the panels they
 * show. `contributions` are the ones that apply in this conversation
 * (`offeredHere`): a panel scoped to another one is not this one's to show.
 */
export const conversationPlugins = (
  contributions: readonly CapabilityContribution[],
  plugins: readonly PluginInstance[],
  session: Session,
  key: SessionKey,
  jobs: readonly PluginJob[] | null,
): readonly ConversationPlugin[] => {
  const screens = plugins.filter(plugin => plugin.enabled && hasScreen(plugin))
  if (screens.length === 0) return []
  const called = new Set<string>()
  for (const turn of session.turns) {
    for (const item of turn.items) {
      const tool = item.type === 'toolCall' ? deskToolOf(item) : null
      if (tool) called.add(tool)
    }
  }
  const { runtime, id } = splitSessionKey(key)
  const started = new Set((jobs ?? []).filter(job => job.conversation?.runtime === String(runtime) && job.conversation.sessionId === String(id)).map(job => job.plugin))
  return screens.flatMap(plugin => {
    const own = contributions.filter(entry => entry.owner === plugin.instanceId)
    if (!started.has(plugin.identity.id) && !own.some(entry => entry.kind === 'tool' && called.has(entry.name))) return []
    const panels = own.filter((entry): entry is Panel => entry.kind === 'ui' && entry.slot === 'sidebar.panel' &&
      entry.component === 'hd.panel' && isPanelData(entry.data) && !entry.mounts?.length)
    return panels.length ? [{ plugin, panels }] : []
  })
}
