import { createHash } from 'node:crypto'

import { parsePluginCallName, PLUGIN_CALL_LIMITS, type PluginPermissions, type PluginSource, type ToolResult } from '@harnessdesk/protocol'

import { callingPlugin } from './calling-plugin.js'
import { PermissionDenied } from './permissions.js'
import { npmPackageName } from './plugin-updates.js'
import { defineProposal, type ProposalScope } from './proposals.js'
import type { HostRuntime } from './runtime.js'

/**
 * `ctx.plugins`: one plugin using a tool of another.
 *
 * The plugin never reaches the other one. It asks the host, and the host
 * makes the call an agent would have made, in the calling tool's own
 * conversation and project, through the same gate. The tool runs with its own
 * plugin's grants, never the caller's, and the caller is handed the answer
 * alone. See `docs/extending.md`.
 *
 * What has to agree, checked by the host on every call: the caller names the
 * tool in `permissions.calls`, which the person agreed to at install; the
 * other plugin lists it in `offers`; that plugin is a copy the person was
 * shown when they agreed (`AgreedCall`); and a tool that itself runs for a
 * plugin calls no third one.
 */
export interface PluginsApi {
  /**
   * Uses `tool` of the plugin with the id `plugin`, and gives its answer: what
   * the tool returned, or `{ ok: false, error }` with why it did not run. Only
   * during one of this plugin's own tool calls. A step that waits for a person
   * asks them each time, naming both plugins. Arguments and answer are JSON,
   * at most 1 MB each. One tool call has at most 4 of these open at a time and
   * makes at most 100. Never throws.
   */
  call(plugin: string, tool: string, args?: unknown): Promise<ToolResult>
  /** Whether a plugin this one names in `permissions.calls` is installed and on. Throws for any other. */
  status(plugin: string): Promise<PluginCallStatus>
  /** The plugin that called the tool now running, or null when an agent did. */
  caller(): { readonly plugin: string } | null
}

export interface PluginCallStatus {
  readonly installed: boolean
  readonly on: boolean
}

/** What a plugin asked the host for, its arguments already copied as JSON. */
export interface PluginCallRequest {
  readonly plugin: string
  readonly tool: string
  readonly args: unknown
}

/** The host's side of `ctx.plugins`, for the plugin with the instance id `owner`. */
export interface PluginCallEngine {
  call(owner: string, request: PluginCallRequest): Promise<ToolResult>
  status(owner: string, plugin: string): Promise<PluginCallStatus>
}

declare module './proposals.js' {
  interface ProposedApis {
    /**
     * Tools of other plugins: `call(plugin, tool, args)` uses one this plugin
     * names in `permissions.calls` and the other lists in `offers`. It runs
     * with the other plugin's grants, in this call's conversation, and only
     * its answer comes back.
     */
    readonly plugins: PluginsApi
  }
}

export const PLUGINS_PROPOSAL = 'plugins'

// ------------------------------------------------------------------- sources

/**
 * Where a plugin was installed from, as one string: half of what a yes to
 * call it is bound to (`AgreedCall`). Two places never share one: a git
 * address is kept whole, and an npm specifier that is no package's name is
 * told apart by its digest, so none of it is written down.
 */
export const pluginSourceKey = (source: PluginSource): string => {
  switch (source.kind) {
    case 'builtin': return 'builtin'
    case 'local': return `local:${source.path}`
    case 'npm': return `npm:${npmPackageName(source.specifier) ?? `sha256:${createHash('sha256').update(source.specifier).digest('hex')}`}`
    case 'git': return `git:${source.url}#${source.directory ?? ''}`
  }
}

// ------------------------------------------------------- arguments and answers

const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? 'null')

/** What a plugin's process asks for: nothing of it is believed before `cleanPluginCall`. */
export interface RawPluginCall {
  readonly plugin?: unknown
  readonly tool?: unknown
  readonly args?: unknown
}

/** A call as the host takes it, copied as JSON; or the sentence that refuses it. */
export const cleanPluginCall = (input: RawPluginCall): PluginCallRequest | { readonly refused: string } => {
  const name = parsePluginCallName(`${String(input.plugin)}/${String(input.tool)}`)
  if (!name) return { refused: 'Refused: a call names a plugin by its id and one of its tools, such as call("word-count", "count_words").' }
  let text: string | undefined
  try {
    text = JSON.stringify(input.args ?? {})
  } catch {
    text = undefined
  }
  if (text === undefined) return { refused: 'Refused: the arguments of a call to another plugin have to be JSON.' }
  if (Buffer.byteLength(text) > PLUGIN_CALL_LIMITS.bytes) return { refused: 'Refused: the arguments of a call to another plugin are at most 1 MB.' }
  return { ...name, args: JSON.parse(text) as unknown }
}

/** The answer the caller is handed: the tool's own, unless it is too large to pass on. */
export const boundPluginAnswer = (tool: string, result: ToolResult): ToolResult =>
  bytesOf(result) > PLUGIN_CALL_LIMITS.bytes
    ? { ok: false, error: `${tool} ran, but its answer was larger than 1 MB, so it was not passed on.` }
    : result

/** Whether `calls` names this tool. */
export const namesPluginCall = (permissions: Pick<PluginPermissions, 'calls'> | null | undefined, plugin: string, tool: string): boolean =>
  permissions?.calls?.includes(`${plugin}/${tool}`) === true

/** Whether `calls` names any tool of this plugin. */
export const namesPlugin = (permissions: Pick<PluginPermissions, 'calls'> | null | undefined, plugin: string): boolean =>
  permissions?.calls?.some((value) => parsePluginCallName(value)?.plugin === plugin) === true

export const notNamedRefusal = (plugin: string, tool: string): string =>
  `Refused: this plugin was not granted ${plugin}/${tool}. Name it in permissions.calls in harnessdesk.plugin.json.`
export const THIRD_PLUGIN_REFUSAL = 'Refused: this tool runs for another plugin, and a tool that does cannot call a third one.'
export const OUTSIDE_TOOL_CALL_REFUSAL = 'Refused: `ctx.plugins.call` works only during one of this plugin’s own tool calls, for that call’s conversation.'
export const CALLS_AT_ONCE_REFUSAL = `Not done: this tool call already has ${PLUGIN_CALL_LIMITS.atOnce} calls to other plugins open. Wait for one to answer.`
export const CALLS_IN_ALL_REFUSAL = `Refused: one tool call makes at most ${PLUGIN_CALL_LIMITS.perToolCall} calls to other plugins.`
/** What a tool that ran for another plugin is told once that plugin's own call is over. */
export const CALLER_GONE_REFUSAL = 'Refused: this ran for another plugin, whose own tool call is over.'
export const NO_PLUGIN_CALLS_REFUSAL = 'Refused: nothing here runs calls between plugins.'

/** Refuses a question about a plugin that `calls` does not name: which others are installed is not this plugin's to learn. */
export const assertNamesPlugin = (permissions: Pick<PluginPermissions, 'calls'> | null | undefined, plugin: string): void => {
  if (!namesPlugin(permissions, plugin)) {
    throw new PermissionDenied('calls', `this plugin names no tool of ${JSON.stringify(plugin.slice(0, 64))} in permissions.calls`)
  }
}

// ------------------------------------------------------------------ the api

/** Where the host's side is set, for each runtime: the kernel's own, and each plugin process's. */
const holders = new WeakMap<HostRuntime, { engine: PluginCallEngine | null }>()

export const attachPluginCalls = (runtime: HostRuntime, holder: { engine: PluginCallEngine | null }): void => {
  holders.set(runtime, holder)
}

const pluginsFor = (scope: ProposalScope): PluginsApi => {
  const owner = String(scope.instanceId)
  const holder = holders.get(scope.runtime)
  let stopped = false
  scope.onDispose(() => { stopped = true })
  return {
    async call(plugin, tool, args) {
      if (stopped) return { ok: false, error: 'The plugin has stopped; its calls stopped with it.' }
      const request = cleanPluginCall({ plugin, tool, args })
      if ('refused' in request) return { ok: false, error: request.refused }
      if (!namesPluginCall(scope.permissions, request.plugin, request.tool)) return { ok: false, error: notNamedRefusal(request.plugin, request.tool) }
      const engine = holder?.engine
      if (!engine) return { ok: false, error: NO_PLUGIN_CALLS_REFUSAL }
      try {
        return await engine.call(owner, request)
      } catch (error) {
        // The host went, or stopped this plugin's process meanwhile: an answer like any other, so a tool can do without.
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
    async status(plugin) {
      assertNamesPlugin(scope.permissions, String(plugin))
      const engine = holder?.engine
      if (stopped || !engine) return { installed: false, on: false }
      return engine.status(owner, plugin)
    },
    caller() {
      const caller = callingPlugin()
      return caller ? { plugin: caller.id } : null
    },
  }
}

defineProposal(PLUGINS_PROPOSAL, 'Tools of other plugins, used with their own grants and only as both manifests allow: ctx.plugins.', pluginsFor)
