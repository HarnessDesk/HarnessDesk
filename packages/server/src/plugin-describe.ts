import { harnessServices, PLUGIN_API_VERSION, proposals } from '@harnessdesk/cordis-host'
import {
  describePermissions,
  type PluginApiOffer,
  type PluginDescription,
  type PluginInstance,
} from '@harnessdesk/protocol'

/**
 * What `harnessdesk plugin inspect` reads, built from what the host already
 * holds.
 *
 * Both answers are on the client surface at the read tier, so an agent can
 * read them through the MCP tools as a person reads them at the command line.
 * That is why they are names and schemas only: the members of `ctx`, the
 * proposals and their switch, and for one plugin its grants, tools, job kinds,
 * declared actions and settings schema. A plugin's stored settings are left
 * out, and its secrets are named in its grants as the install dialog names
 * them, never read.
 */

/** What this desk offers plugins. `allowed` is the Allow proposed APIs switch as it stands. */
export const pluginApiOffer = (proposalsAllowed: boolean): PluginApiOffer => ({
  apiVersion: PLUGIN_API_VERSION,
  services: [...harnessServices()],
  proposals: proposals().map((one) => ({ name: one.name, description: one.description, allowed: proposalsAllowed })),
})

/** The plugin with id `pluginId` among `plugins`, described; null when there is none. */
export const describePlugin = (plugins: readonly PluginInstance[], pluginId: string): PluginDescription | null => {
  const plugin = plugins.find((one) => one.identity.id === pluginId)
  if (!plugin) return null
  const { identity } = plugin
  return {
    id: identity.id,
    name: identity.name,
    version: identity.version ?? null,
    description: identity.description ?? null,
    source: identity.source,
    enabled: plugin.enabled,
    state: plugin.state,
    permissions: plugin.permissions,
    grants: describePermissions(plugin.permissions),
    tools: plugin.contributions.flatMap((one) => one.kind === 'tool' ? [{
      name: one.name,
      namespace: one.namespace,
      title: one.title ?? null,
      description: one.description,
      inputSchema: one.inputSchema,
      requiresApproval: one.requiresApproval === true,
      action: one.action ?? null,
    }] : []),
    jobs: plugin.contributions.flatMap((one) => one.kind === 'job' ? [{
      name: one.name,
      title: one.title,
      description: one.description ?? null,
      inputSchema: one.inputSchema,
    }] : []),
    actions: plugin.actions ?? [],
    settingsSchema: plugin.configSchema ?? null,
  }
}
