import {
  contributionId,
  GLOBAL_SCOPE,
  PLUGIN_INDEX_PREFERENCE,
  pluginIndexUrlProblem,
  pluginInstanceId,
  type ContributionId,
  type ContextSuggestion,
  type HostResult,
  type PluginSecretDeclaration,
} from '@harnessdesk/protocol'

import { describePlugin, pluginApiOffer } from '../plugin-describe.js'
import type { HostContext, MethodsUnder } from './context.js'

/** The plugin index's address, as `plugin/index/set` saved it; null when none is set, the default. */
const savedIndex = (ctx: HostContext): string | null => {
  const saved = ctx.state.state.preferences[PLUGIN_INDEX_PREFERENCE]
  return typeof saved === 'string' && saved !== '' ? saved : null
}

/**
 * The one capability the host contributes itself. The terminal is the host's
 * own workbench tool, not a plugin, so its chip is offered here rather than
 * through the kernel, and resolved here rather than by a plugin.
 */
export const TERMINAL_CHIP = {
  id: contributionId('host:terminal:last-output'),
  owner: pluginInstanceId('HarnessDesk'),
  revision: 0,
  scope: GLOBAL_SCOPE,
  kind: 'context',
  label: 'Last terminal output',
  form: 'resource',
  chip: { description: 'The tail of the most recent terminal — the error is right there.', icon: 'terminal' },
} as const satisfies HostResult<'capability/list'>[number]

/** The secrets a loaded plugin declares, from the host's own record of its manifest. */
const declaredSecrets = (ctx: HostContext, pluginId: string): readonly PluginSecretDeclaration[] => {
  const plugin = ctx.extensions().plugins().find((one) => one.identity.id === pluginId)
  if (!plugin) throw new Error('That plugin is not installed.')
  return plugin.permissions.secrets
}

/**
 * The extension plane over the wire: plugin lifecycle, what the kernel holds,
 * and how the renderer runs commands and browses or resolves composer chips.
 */
export const pluginMethods = {
  'plugin/list': (ctx) => ctx.extensions().plugins(),

  'plugin/setEnabled': async (ctx, params) => {
    await ctx.extensions().setEnabled(params.pluginId, params.enabled)
    return null
  },

  'plugin/configure': async (ctx, params) => {
    // A value the host would refuse to use is refused here, before anything
    // takes it, so Settings says why rather than a later commit quietly not.
    const problem = ctx.settings.pluginConfigProblem(params.pluginId, params.config)
    if (problem) throw new Error(problem)
    const extensions = ctx.extensions()
    // Queue the preference write in request order. Applying settings can
    // wait for a restart shared with a newer save and finish after it.
    const stored = ctx.state.state.preferences['pluginSettings']
    const settings =
      stored && typeof stored === 'object' && !Array.isArray(stored)
        ? { ...(stored as Record<string, unknown>) }
        : {}
    settings[params.pluginId] = params.config
    // The board and the channel are the host's, not the child's — the
    // plugin is the surface that describes them. So team's settings are
    // applied here too, where the engine that enforces them lives. The
    // older key is kept up to date so a downgrade still finds the rules.
    const team = params.pluginId === 'team'
    await ctx.state.setPreferences({ pluginSettings: settings, ...(team ? { teamSettings: params.config } : {}) })
    try {
      await extensions.reconfigure(params.pluginId, params.config)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`The settings were saved. The plugin could not apply them. ${reason}${/[.!?]$/.test(reason) ? '' : '.'} Change the settings, or turn the plugin off.`, { cause: error })
    }
    if (team) ctx.settings.applyTeam()
    return null
  },

  'plugin/inspect': async (ctx, params) => {
    const { secrets, actions, ...read } = await ctx.extensions().inspectPlugin(params.specifier, {
      index: savedIndex(ctx),
      ...(params.projectPlugin !== undefined ? { projectPlugin: params.projectPlugin } : {}),
      ...(params.gitCommit !== undefined ? { gitCommit: params.gitCommit } : {}),
    })
    // How each step would start here, before it is agreed to: its default, or what the person chose for it before.
    const steps = actions?.length ? await ctx.consent.review({ id: read.id, source: read.source, actions, ...(read.version !== undefined ? { version: read.version } : {}) }, read.review) : undefined
    const inspected = { ...read, ...(steps ? { steps } : {}) }
    if (inspected.alreadyInstalled || !secrets?.length) return inspected
    // A secret kept when an earlier copy of this id was uninstalled is signed
    // with again where this package declares it by the same name and kind, so
    // the review names those first, by the labels the package gives them.
    const kept = await ctx.credentials.keptPluginSecrets(inspected.id)
    const used = secrets.filter(one => kept.some(stored => stored.name === one.name && stored.kind === one.kind)).map(one => one.label)
    return used.length ? { ...inspected, keptSecrets: used } : inspected
  },

  'plugin/install': async (ctx, params) => {
    // The yes is to the steps as they were shown: one that starts another way now is shown again first.
    if (params.review !== undefined) await ctx.consent.checkReview(params.review)
    return { pluginId: await ctx.extensions().installPlugin(params.specifier, params.manifestDigest, {
      index: savedIndex(ctx),
      ...(params.projectPlugin !== undefined ? { projectPlugin: params.projectPlugin } : {}),
      ...(params.packageDigest !== undefined ? { packageDigest: params.packageDigest } : {}),
      ...(params.gitCommit !== undefined ? { gitCommit: params.gitCommit } : {}),
      ...(params.review !== undefined ? { review: params.review } : {}),
    }) }
  },

  // The project is the one open on the desk: the window names no folder, so it cannot point the host at another.
  'plugin/project/read': async (ctx) => (await ctx.extensions().projectPlugins?.()) ?? null,

  'plugin/project/pin': async (ctx, params) => {
    const extensions = ctx.extensions()
    if (!extensions.pinToProject) throw new Error('This desk reads no project plugin file.')
    return extensions.pinToProject(params.pluginId)
  },

  'plugin/uninstall': async (ctx, params) => {
    const done = await ctx.extensions().uninstallPlugin(params.pluginId, params.expectNoData === true ? { expectNoData: true } : {})
    // A plugin's secrets go with it, unless the person chose to keep them for
    // a later install of the same id, whose review then names them.
    if (params.keepSecrets !== true) await ctx.credentials.removePluginSecret(params.pluginId)
    return done
  },

  'plugin/data/read': async (ctx, params) => ({ kept: await ctx.extensions().pluginDataKept?.(params.pluginId) ?? null }),

  'plugin/api': (ctx) => pluginApiOffer(ctx.proposedApi.read().allowed),

  'plugin/describe': (ctx, params) => describePlugin(ctx.extensions().plugins(), params.pluginId),

  'plugin/log': (ctx, params) => ({ lines: ctx.extensions().pluginLog?.(params.pluginId) ?? [] }),

  // A plugin's secrets. The declarations are the host's record of the
  // plugin's manifest, never the renderer's; a value goes in once and the
  // answer is always the list, which carries none.
  'plugin/secrets/list': (ctx, params) => ctx.credentials.pluginSecrets(params.pluginId, declaredSecrets(ctx, params.pluginId)),

  'plugin/secrets/set': async (ctx, params) => {
    const declared = declaredSecrets(ctx, params.pluginId)
    const secret = declared.find((one) => one.name === params.name)
    if (!secret) throw new Error('This plugin does not declare that secret.')
    await ctx.credentials.putPluginSecret(params.pluginId, secret, params.value, params.owner, params.role)
    return ctx.credentials.pluginSecrets(params.pluginId, declared)
  },

  'plugin/secrets/remove': async (ctx, params) => {
    const declared = declaredSecrets(ctx, params.pluginId)
    await ctx.credentials.removePluginSecret(params.pluginId, params.name)
    return ctx.credentials.pluginSecrets(params.pluginId, declared)
  },
  'plugin/proposedApi/read': (ctx) => ctx.proposedApi.read(),

  'plugin/proposedApi/set': (ctx, params) => ctx.proposedApi.set(params.allowed),

  'plugin/updates/check': async (ctx, params) => {
    const extensions = ctx.extensions()
    if (!extensions.checkPluginUpdates) return { checkedAt: Date.now(), updates: [] }
    return extensions.checkPluginUpdates({ ...(params.pluginId !== undefined ? { pluginId: params.pluginId } : {}), index: savedIndex(ctx) })
  },

  'plugin/rollback': async (ctx, params) => {
    const extensions = ctx.extensions()
    if (!extensions.rollbackPlugin) throw new Error('Plugins here keep no earlier copy to go back to.')
    await extensions.rollbackPlugin(params.pluginId)
    return null
  },

  'plugin/index/read': async (ctx, params) =>
    await ctx.extensions().readPluginIndex?.(savedIndex(ctx), params.refresh === true) ?? { url: savedIndex(ctx), entries: [] },

  // Saved, then read at once, so the field that set it says straight away whether the address answers.
  'plugin/index/set': async (ctx, params) => {
    const url = params.url === null || params.url.trim() === '' ? null : params.url.trim()
    const problem = url === null ? null : pluginIndexUrlProblem(url)
    if (problem) throw new Error(problem)
    await ctx.state.setPreferences({ [PLUGIN_INDEX_PREFERENCE]: url })
    return await ctx.extensions().readPluginIndex?.(url, true) ?? { url, entries: [] }
  },

  // The command line's reload door. Asked first, before anything about the
  // folder is read: with the switch off it says nothing about what is installed.
  'plugin/reload': async (ctx, params) => {
    if (!ctx.pluginReload.allowed()) {
      return {
        outcome: 'refused', plugin: null,
        message: 'Reload from the command line is off on this desk. Turn it on in Customize › Plugins, under Developer.',
      } as const
    }
    const extensions = ctx.extensions()
    if (!extensions.reloadPlugin) {
      return { outcome: 'refused', plugin: null, message: 'This desk cannot reload installed plugins.' } as const
    }
    return extensions.reloadPlugin(params.folder, params.fingerprint)
  },

  'plugin/reload/read': (ctx) => ctx.pluginReload.read(),

  'plugin/reload/allow': (ctx, params) => ctx.pluginReload.set(params.allowed),

  'capability/list': (ctx, params) => {
    const { kind, ...scope } = params
    const listed = ctx.extensions().list(kind, scope)
    // The terminal is the host's own workbench tool, not a plugin, so its
    // chip is contributed here rather than through the kernel.
    return kind === 'context' ? [...listed, TERMINAL_CHIP] : listed
  },

  'command/run': (ctx, params) => ctx.commands.run(params),
  'command/answer': (ctx, params) => ctx.commands.answer(params),

  'context/resolve': async (ctx, params) => {
    if (params.id === TERMINAL_CHIP.id) {
      const last = ctx.terminals.lastOutput()
      if (!last) throw new Error('No terminal has printed anything yet. Open a shell from the dock first.')
      return {
        label: TERMINAL_CHIP.label,
        text: `Terminal in ${last.cwd}${last.exitCode !== null ? ` (exited ${last.exitCode})` : ''}:\n${last.text}`,
      }
    }
    // workspaceRoot is a renderer hint; only the host resolves shell authority.
    const resolved = await ctx.extensions().resolveOne(params.id as ContributionId, params.ref, {
      ...(params.runtime ? { runtime: params.runtime } : {}),
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    })
    if (!resolved) throw new Error('That context provider is no longer available.')
    return resolved
  },

  'context/suggest': async (ctx, params) => {
    const rows = await ctx.suggestContext(params.id as ContributionId, params.query, {
      ...(params.runtime === undefined ? {} : { runtime: params.runtime }),
      ...(params.sessionId === undefined ? {} : { sessionId: params.sessionId }),
      ...(params.workspaceRoot === undefined ? {} : { workspaceRoot: params.workspaceRoot }),
    })
    if (rows === null) throw new Error('That context provider is no longer available.')
    if (!Array.isArray(rows)) throw new Error('The context provider returned an invalid list.')
    const suggestions: ContextSuggestion[] = []
    const seen = new Set<string>()
    for (const row of rows) {
      if (!row || typeof row.ref !== 'string' || typeof row.title !== 'string') continue
      const ref = row.ref.trim()
      if (!ref || ref.length > 1024 || seen.has(ref) || !row.title.trim()) continue
      seen.add(ref)
      suggestions.push({
        ref,
        title: row.title.slice(0, 300),
        ...(typeof row.detail === 'string' ? { detail: row.detail.slice(0, 200) } : {}),
        ...(typeof row.state === 'string' ? { state: row.state.slice(0, 40) } : {}),
      })
      if (suggestions.length === 30) break
    }
    return suggestions
  },
} satisfies MethodsUnder<'plugin/' | 'capability/' | 'command/' | 'context/'>
