import { projectConfig } from './project-plugins.js'
import { defineProposal, type ProposalScope } from './proposals.js'

/**
 * `ctx.config` — a plugin's settings for the project a call runs in.
 *
 * A project names its plugins in `.harnessdesk/plugins.json`, and each
 * plugin's `settings` there, held to the plugin's `configSchema`, are what
 * `ctx.config.get()` answers during a call in that project — with the
 * schema's defaults filled in. A project that names no settings for the
 * plugin answers the defaults. A project that refuses the plugin (settings
 * its schema does not take, a version outside the project's range, a build
 * that is not the pinned one) or whose file does not read makes `get` throw
 * the reason, so a plugin never acts on settings it was not given.
 *
 *     const { scheme, track } = await ctx.config.get()
 *
 * A proposed API: a plugin gets it by naming `config` in its manifest's
 * `proposedApi`. The host reads the file and decides; the plugin is handed
 * the answer, never the file or the folder it is in. Outside a call it
 * answers for the project open on the desk.
 */
export interface ConfigApi {
  /** This plugin's settings for the call's project, defaults filled in; throws the reason the project refuses it. */
  get(): Promise<Readonly<Record<string, unknown>>>
}

declare module './proposals.js' {
  interface ProposedApis {
    /**
     * The plugin's settings for the project a call runs in, from the
     * project's `.harnessdesk/plugins.json`, held to the manifest's
     * `configSchema` with its defaults filled in. Throws the reason when the
     * project refuses the plugin or its file does not read.
     */
    readonly config: ConfigApi
  }
}

/**
 * Who answers `ctx.config`. In the host, the local one, which reads the
 * project the call runs in. In a plugin's own process, its parent: the
 * parent knows which copy is installed and which project the call is in,
 * and the child is told neither.
 */
export interface ProjectConfigEngine {
  get(scope: ProposalScope): Promise<Readonly<Record<string, unknown>>>
}

const state: { engine: ProjectConfigEngine | null } = { engine: null }

export const setProjectConfigEngine = (engine: ProjectConfigEngine | null): void => {
  state.engine = engine
}

/**
 * The engine in the host's own process, for a plugin it runs itself: one
 * built into HarnessDesk, which has no version, source or pin to hold it to.
 */
const localEngine: ProjectConfigEngine = {
  // A call without a folder is in no project, so the plugin gets what it gets with none open: its defaults.
  get: (scope) => projectConfig(scope.runtime.noPlace === undefined ? scope.runtime.workspace.root ?? undefined : undefined, scope.pluginId, {
    builtin: true,
    ...(scope.configSchema ? { configSchema: scope.configSchema } : {}),
  }),
}

const configFor = (scope: ProposalScope): ConfigApi => {
  let stopped = false
  scope.onDispose(() => { stopped = true })
  return Object.freeze({
    async get(): Promise<Readonly<Record<string, unknown>>> {
      if (stopped) throw new Error('Refused: this plugin has stopped; ctx.config answers a running plugin.')
      return (state.engine ?? localEngine).get(scope)
    },
  })
}

defineProposal('config', "The plugin's settings for the project a call runs in, from its .harnessdesk/plugins.json.", configFor)
