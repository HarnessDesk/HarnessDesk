import type { JsonSchema, PluginInstanceId, PluginPermissions } from '@harnessdesk/protocol'

import { createAppApi, type AppApi } from './app.js'
import type { PermissionGate } from './permissions.js'
import type { HostRuntime, RegisteredPlugin } from './runtime.js'

/**
 * Proposed APIs: services a plugin reaches only by naming them.
 *
 * A new service is easier to get right after plugins have used it than
 * before, and an API covered by the plugin API version cannot change without
 * a major step that stops every installed plugin. So a service starts as a
 * proposal: it is defined here with `defineProposal`, it lives outside the
 * version (`script/plugin-api-report.mjs` reports it in a section of its own),
 * and only a plugin that names it in its manifest's `proposedApi` gets it.
 *
 * A plugin that names none sees nothing new: the member is absent from its
 * `ctx`, and touching it throws a sentence saying how to ask for it. A
 * released build runs a plugin that names any proposal only when the person
 * turned on Allow proposed APIs in Customize › Plugins; a build run from source
 * always does. When a proposal settles, it moves onto `HarnessContext` with a
 * minor version step, and the proposal is withdrawn.
 *
 * The registry is process-wide, because a proposal is code the host ships:
 * the parent and every plugin's process import the same definitions.
 */

/**
 * The members proposals add to `ctx`, typed for plugin authors. A proposal
 * declares its member here, or beside its `defineProposal` call by merging
 * into this interface, as `jobs.ts` does:
 *
 * ```ts
 * declare module './proposals.js' {
 *   interface ProposedApis {
 *     readonly jobs: JobsApi
 *   }
 * }
 * ```
 */
export interface ProposedApis {
  /**
   * The plugin's side of its own screen. Requires the `app` permission and
   * an `app` in the manifest. The page calls a method by name and gets the
   * handler's answer; `post` sends an event to every open page. JSON only,
   * both ways, and no authority of its own: a handler acts with this
   * plugin's grants. A call past its deadline aborts the handler's
   * `call.signal`; the process runs on. See `app.ts`.
   */
  readonly app: AppApi
}

/** What a proposal's factory is told about the plugin it is making a service for. */
export interface ProposalScope {
  readonly pluginId: string
  readonly instanceId: PluginInstanceId
  readonly permissions: PluginPermissions
  /** The plugin's permission gate: a proposal consults it at the point of use, as every service does. */
  readonly gate: PermissionGate
  /** Runs when the plugin stops, before its next start makes a fresh service. */
  onDispose(dispose: () => void | Promise<void>): void
  /**
   * The kernel's own side, for a proposal whose service adds contributions
   * (a job kind, its tools): the runtime they are added to, and the plugin as
   * that runtime registered it, which owns them.
   */
  readonly runtime: HostRuntime
  readonly registered: RegisteredPlugin
  /** The manifest's `configSchema`, for a proposal that answers with the plugin's settings (`config.ts`). */
  readonly configSchema?: JsonSchema
}

/** One proposal: the `ctx` member it adds, one line saying what it is, and how to make it for one plugin. */
export interface Proposal {
  readonly name: string
  readonly description: string
  readonly create: (scope: ProposalScope) => unknown
}

const registry = new Map<string, Proposal>()

/** A proposal's name is the `ctx` member it adds. */
const NAME = /^[a-z][a-zA-Z0-9]{0,31}$/

/**
 * Registers a proposal. `create` runs once for each plugin that names it,
 * each time that plugin starts, and its answer is that plugin's `ctx[name]`.
 * Returns the call that withdraws it again, which tests use; a host never
 * withdraws a proposal while it runs.
 */
export const defineProposal = (
  name: string,
  description: string,
  create: (scope: ProposalScope) => unknown,
): (() => void) => {
  if (!NAME.test(name)) {
    throw new Error(`${JSON.stringify(name)} is not a proposal name: it becomes a ctx member, so it is a camelCase word.`)
  }
  if (!description.trim() || /\n/.test(description)) {
    throw new Error(`The proposal ${name} needs a one-line description.`)
  }
  if (registry.has(name)) throw new Error(`A proposal named ${name} is already defined.`)
  const proposal: Proposal = { name, description: description.trim(), create }
  registry.set(name, proposal)
  return () => {
    if (registry.get(name) === proposal) registry.delete(name)
  }
}

/** The proposal called `name`, if this host offers one. */
export const proposal = (name: string): Proposal | undefined => registry.get(name)

/** Every proposal this host offers, by name. */
export const proposals = (): readonly Proposal[] =>
  [...registry.values()].sort((a, b) => a.name.localeCompare(b.name))

/**
 * Why a manifest's `proposedApi` cannot be accepted, or null when it can.
 * Checked when a manifest is read, so an unknown name refuses an install and a
 * start alike, with the reason.
 */
export const proposedApiProblem = (value: unknown): string | null => {
  if (!Array.isArray(value) || value.some((name) => typeof name !== 'string')) {
    return 'proposedApi must be a list of proposal names, such as ["jobs"]'
  }
  const unknown = (value as string[]).filter((name) => !registry.has(name))
  if (unknown.length === 0) return null
  const offered = proposals().map((one) => one.name)
  return `proposedApi names ${unknown.map((name) => JSON.stringify(name)).join(', ')}, which this version of HarnessDesk does not offer` +
    (offered.length ? ` (it offers ${offered.join(', ')})` : ' (it offers no proposed APIs)')
}

/** What touching a proposal's member says to a plugin that did not name it. */
export const notNamedSentence = (name: string): string =>
  `ctx.${name} is a proposed API. Add "${name}" to proposedApi in harnessdesk.plugin.json to use it.`

/** Why a plugin that lists a proposal in `inject` was not started: Cordis would wait for it for good. */
export const injectedProposalSentence = (plugin: string, names: readonly string[]): string =>
  `${plugin} lists ${names.join(', ')} in inject, but a proposed API is not a service to wait for: it is on ctx from the start. Remove ${names.length === 1 ? 'it' : 'them'} from inject.`

/** Why a plugin that names proposals was not started, where they are not allowed. */
export const proposalsRefusedSentence = (plugin: string, names: readonly string[]): string =>
  `${plugin} uses proposed APIs (${names.join(', ')}), which this build runs only with Allow proposed APIs turned on in Customize › Plugins.`

// The proposals this host offers. Each is defined here, after the registry
// exists, so every process that reads a manifest offers the same ones.
defineProposal('app', "The plugin's side of its own screen: answers its page's calls and posts it events.", createAppApi)
