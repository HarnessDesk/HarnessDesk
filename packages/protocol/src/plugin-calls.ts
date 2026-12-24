import type { PluginPermissions } from './capability.js'
import { grantLines } from './plugin-permissions.js'

/**
 * One plugin using a tool of another (`ctx.plugins.call`).
 *
 * Two manifests have to agree before a call is possible: the plugin that is
 * called lists the tool in `offers`, and the plugin that calls lists it in
 * `permissions.calls` as `<plugin>/<tool>`, which a person agrees to at
 * install. This file holds what both sides read: the shape of a name, the
 * limits, and the sentence the install review says.
 */

export const PLUGIN_CALL_LIMITS = {
  /** Tools one manifest may name in `permissions.calls`. */
  calls: 32,
  /** Tools one manifest may offer. */
  offers: 64,
  /** The most a call's arguments, or its answer, may take as JSON. */
  bytes: 1024 * 1024,
  /** Calls one tool call may have open at the same time. */
  atOnce: 4,
  /** Calls one tool call may make in all, a refused one included. */
  perToolCall: 100,
} as const

/** A tool's name as `offers` and `calls` may write it: what a plugin registers it under. */
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,62}$/

/** A tool of another plugin, as `permissions.calls` names it. */
export interface PluginCallName {
  readonly plugin: string
  readonly tool: string
}

export const isOfferedToolName = (value: unknown): value is string => typeof value === 'string' && TOOL_NAME.test(value)

/** `word-count/count_words`, read; null when it names no plugin's tool. */
export const parsePluginCallName = (value: unknown): PluginCallName | null => {
  if (typeof value !== 'string') return null
  const slash = value.indexOf('/')
  const plugin = value.slice(0, Math.max(slash, 0)), tool = value.slice(slash + 1)
  return PLUGIN_ID.test(plugin) && TOOL_NAME.test(tool) ? { plugin, tool } : null
}

const SHOWN_NAME = 40

/**
 * A plugin's name where a person is told of two plugins: a card, or an install
 * review. A name is whatever its manifest says, so it is one short line here,
 * and the id, which no two plugins share, stands beside a name that does not
 * read as it: `Word count`, but `Release (word-count)`.
 */
export const shownPluginName = (id: string, name: string): string => {
  const line = [...name.replace(/[\p{C}\p{Z}]+/gu, ' ').trim()]
  const shown = line.length > SHOWN_NAME ? `${line.slice(0, SHOWN_NAME - 1).join('').trimEnd()}…` : line.join('')
  if (!shown) return id
  return shown.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') === id ? shown : `${shown} (${id})`
}

/** Who is behind a question put to a person when one plugin's tool runs for another: said first on every such card. */
export const askedByLine = (caller: { readonly id: string; readonly name: string }, called: { readonly id: string; readonly name: string }): string =>
  `Asked by ${shownPluginName(caller.id, caller.name)}, through ${shownPluginName(called.id, called.name)}.`

/** What the host knows of a plugin another one names: its name, whether it offers the tool, and its own grants. */
export interface CalledPluginFacts {
  readonly name: string
  readonly offers: readonly string[]
  /** Null when the host has no grants agreed to for it, so what it can reach is not known. */
  readonly permissions: PluginPermissions | null
  /** The proposed APIs its manifest names: a tool of it uses them whoever asks. */
  readonly proposedApi?: readonly string[]
}

const lowerFirst = (line: string): string => /^[A-Z][a-z]/.test(line) ? `${line[0]!.toLowerCase()}${line.slice(1)}` : line

/**
 * The install review's line for each tool a plugin may use of another. The
 * second half is the called plugin's own grants, because the tool runs with
 * them and the caller gets their effect. `known` answers for the plugins of
 * this desk; without it (a page that lists grants with no view of the
 * others) each line says only what may be used.
 */
export const describePluginCalls = (
  calls: readonly string[],
  known?: (plugin: string) => CalledPluginFacts | undefined,
): string[] => calls.flatMap((value) => {
  const name = parsePluginCallName(value)
  if (!name) return []
  if (!known) return [`Use ${name.tool} from the ${name.plugin} plugin`]
  const called = known(name.plugin)
  if (!called) return [`Use ${name.tool} from ${name.plugin}, which is not installed`]
  const from = shownPluginName(name.plugin, called.name)
  if (!called.permissions) return [`Use ${name.tool} from ${from}, which is not running: what it can reach is not known`]
  if (!called.offers.includes(name.tool)) return [`Use ${name.tool} from ${from}, which does not offer it to other plugins`]
  // Its panels and its screen are no part of what a tool of it does, and a tool it runs for another plugin calls no third.
  const reach = grantLines({ ...called.permissions, ui: { ...called.permissions.ui, contribute: false }, app: false, appCommands: [], calls: [] })
  // Its screen and calls of its own are left out for the same reason, and asking the person first reaches nothing.
  const proposed = (called.proposedApi ?? []).filter((one) => one !== 'app' && one !== 'plugins' && one !== 'consent')
  if (proposed.length > 0) reach.push(`use the proposed API${proposed.length > 1 ? 's' : ''} ${proposed.join(', ')}`)
  if (reach.length === 0) return [`Use ${name.tool} from ${from}, which reaches nothing of yours itself`]
  return [`Use ${name.tool} from ${from}, which can ${reach.map(lowerFirst).join('; ')}`]
})
