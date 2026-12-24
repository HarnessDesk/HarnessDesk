import type { JsonSchema, PluginActionDeclaration, PluginPermissions, PluginSource } from '@harnessdesk/protocol'
import { isOfferedToolName, parsePluginCallName, PLUGIN_CALL_LIMITS, readPluginActions, readPluginSecretDeclarations } from '@harnessdesk/protocol'

import { namesAppProposal } from './app.js'
import type { PluginAppManifest, PluginManifest } from './kernel.js'
import { pluginApiMismatch, pluginApiRangeProblem } from './plugin-api.js'
import { proposedApiProblem } from './proposals.js'
import { readRequirements, readShellGrant } from './requirements.js'

/**
 * Reading a plugin manifest off disk.
 *
 * Manifests come from outside the repository, so every field is validated rather
 * than trusted. The rule that matters most: an unreadable or malformed
 * permissions block resolves to **no** permissions, never to the defaults —
 * a plugin must not gain reach by shipping a broken manifest.
 */

export class ManifestError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`)
    this.name = 'ManifestError'
  }
}

/** The file a plugin directory is identified by. */
export const MANIFEST_FILENAME = 'harnessdesk.plugin.json'

export interface PluginPackage {
  readonly manifest: PluginManifest
  /** Module specifier to import, resolved against the plugin directory. */
  readonly entry: string
  readonly directory: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []

/**
 * Reads the permissions a manifest requests.
 *
 * Every field defaults to denied. A manifest that omits a section is asking for
 * nothing from it, and a manifest whose section is the wrong shape is treated the
 * same way — being generous with a malformed grant is how permission systems
 * become decorative.
 */
export const readPermissions = (value: unknown): PluginPermissions => {
  const source = isRecord(value) ? value : {}
  const workspace = isRecord(source['workspace']) ? source['workspace'] : {}
  const network = isRecord(source['network']) ? source['network'] : {}
  const agents = isRecord(source['agents']) ? source['agents'] : {}
  const ui = isRecord(source['ui']) ? source['ui'] : {}

  return {
    workspace: {
      read: workspace['read'] === true,
      write: workspace['write'] === true,
    },
    // A list of programs that does not read grants none (`parseManifest` refuses it outright).
    shell: readShellGrant(source['shell']).shell,
    network: { hosts: asStringArray(network['hosts']) },
    agents: { invoke: agents['invoke'] === true },
    ui: { contribute: ui['contribute'] === true, ...(ui['phone'] === true ? { phone: true } : {}) },
    browser: source['browser'] === true,
    computer: source['computer'] === true,
    ios: source['ios'] === true,
    android: source['android'] === true,
    editor: source['editor'] === true,
    team: source['team'] === true,
    forge: source['forge'] === true ? true : isRecord(source['forge']) && (source['forge']['publish'] === true || source['forge']['write'] === true)
      ? { publish: source['forge']['publish'] === true, write: source['forge']['write'] === true } : false,
    // A malformed `secrets` list declares none (`parseManifest` refuses it outright).
    secrets: readPluginSecretDeclarations(source['secrets']).declarations,
    app: source['app'] === true,
    ...withAppCommands(source['appCommands']),
    ...(source['storage'] === true ? { storage: true } : {}),
    ...withCalls(source['calls']),
  }
}

/** A command as a page may name it: what a person types after the slash. */
const COMMAND = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
const MOST_APP_COMMANDS = 16

/** `permissions.appCommands`: the names, or why they do not read. A list that does not read grants none. */
const readAppCommands = (value: unknown): { readonly names: readonly string[]; readonly problem?: string } => {
  if (value === undefined || value === null) return { names: [] }
  if (!Array.isArray(value)) return { names: [], problem: 'permissions.appCommands must list commands, such as ["publish"]' }
  const wrong = value.find((name) => typeof name !== 'string' || !COMMAND.test(name))
  if (wrong !== undefined) return { names: [], problem: `permissions.appCommands names ${JSON.stringify(wrong)}; write a command's name without its slash, such as "publish"` }
  const names = [...new Set(value as string[])]
  if (names.length > MOST_APP_COMMANDS) return { names: [], problem: `permissions.appCommands names at most ${MOST_APP_COMMANDS} commands` }
  return { names }
}

const withAppCommands = (value: unknown): { readonly appCommands?: readonly string[] } => {
  const { names } = readAppCommands(value)
  return names.length > 0 ? { appCommands: names } : {}
}

/** `permissions.calls`: the tools, or why they do not read. A list that does not read grants none. */
const readCalls = (value: unknown): { readonly names: readonly string[]; readonly problem?: string } => {
  if (value === undefined || value === null) return { names: [] }
  if (!Array.isArray(value)) return { names: [], problem: 'permissions.calls must list tools of other plugins, such as ["word-count/count_words"]' }
  const wrong = value.find((name) => parsePluginCallName(name) === null)
  if (wrong !== undefined) return { names: [], problem: `permissions.calls names ${JSON.stringify(wrong)}; write a tool as the plugin's id and the tool's name, such as "word-count/count_words"` }
  const names = [...new Set(value as string[])]
  if (names.length > PLUGIN_CALL_LIMITS.calls) return { names: [], problem: `permissions.calls names at most ${PLUGIN_CALL_LIMITS.calls} tools` }
  return { names }
}

const withCalls = (value: unknown): { readonly calls?: readonly string[] } => {
  const { names } = readCalls(value)
  return names.length > 0 ? { calls: names } : {}
}

/** `offers`: the tools other plugins may use, or why the list does not read. */
const readOffers = (value: unknown): { readonly names: readonly string[]; readonly problem?: string } => {
  if (value === undefined || value === null) return { names: [] }
  if (!Array.isArray(value)) return { names: [], problem: 'offers must list this plugin\'s tools, such as ["count_words"]' }
  const wrong = value.find((name) => !isOfferedToolName(name))
  if (wrong !== undefined) return { names: [], problem: `offers names ${JSON.stringify(wrong)}; write a tool by the name it is registered under, such as "count_words"` }
  const names = [...new Set(value as string[])]
  if (names.length > PLUGIN_CALL_LIMITS.offers) return { names: [], problem: `offers names at most ${PLUGIN_CALL_LIMITS.offers} tools` }
  return { names }
}

/**
 * A path inside the plugin's folder, as a manifest may name one: relative,
 * forward slashes, no dot segments, nothing a URL or a shell reads twice.
 */
const PLUGIN_PATH = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*$/
const insidePath = (value: string): boolean =>
  value.length <= 200 && PLUGIN_PATH.test(value) && !value.split('/').some((part) => part === '.' || part === '..')

/**
 * The screen a manifest declares, and its grant, held to each other: a
 * screen without `permissions.app`, or the grant without a screen, is a
 * manifest that says two things, and is refused rather than read either way.
 */
const readApp = (raw: Record<string, unknown>, granted: boolean, path: string): PluginAppManifest | undefined => {
  const declared = raw['app']
  if (declared === undefined || declared === null) {
    if (granted) throw new ManifestError(path, 'permissions.app needs an app: { entry } naming its page')
    return undefined
  }
  if (!isRecord(declared)) throw new ManifestError(path, 'app must be an object such as { "entry": "app/index.html" }')
  if (!granted) throw new ManifestError(path, 'app needs permissions.app: true, the grant a person agrees to')
  const entry = typeof declared['entry'] === 'string' ? declared['entry'].replace(/^\.\//, '') : ''
  if (!insidePath(entry) || !/\.html$/i.test(entry)) {
    throw new ManifestError(path, 'app.entry must be an .html file inside the plugin folder, such as "app/index.html"')
  }
  // The desk never serves an installed package to a page (nor a hidden file,
  // which the path rule above already refuses), so a page cannot be one.
  if (entry.split('/').some((part) => part.toLowerCase() === 'node_modules')) {
    throw new ManifestError(path, 'app.entry cannot be inside node_modules')
  }
  const icon = declared['icon'] === undefined ? undefined
    : typeof declared['icon'] === 'string' ? declared['icon'].replace(/^\.\//, '') : null
  if (icon !== undefined && (icon === null || !insidePath(icon) || !/\.(svg|png)$/i.test(icon))) {
    throw new ManifestError(path, 'app.icon must be an .svg or .png file inside the plugin folder')
  }
  return { entry, ...(icon ? { icon } : {}) }
}

/**
 * The name and screen a manifest declares, read on their own, for a manifest
 * refused for some other reason (made for another plugin API, say): the desk
 * still shows the app it is, and why it did not start, rather than nothing.
 * Null unless the manifest names `id` and declares a well-formed screen under
 * its grant, with `ctx.app` named in `proposedApi` to answer it; nothing read
 * here runs or serves anything.
 */
export const declaredScreen = (
  raw: unknown,
  id: string,
  path: string,
): { readonly name: string; readonly app: PluginAppManifest } | null => {
  if (!isRecord(raw) || raw['id'] !== id || !namesAppProposal(raw['proposedApi'])) return null
  const granted = isRecord(raw['permissions']) && raw['permissions']['app'] === true
  let app: PluginAppManifest | undefined
  try { app = readApp(raw, granted, path) } catch { return null }
  if (!app) return null
  return { name: typeof raw['name'] === 'string' && raw['name'].trim() ? raw['name'] : id, app }
}

/** A plugin id has to be safe as a directory name and as a tool namespace. */
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/

/**
 * Whether a string is a plugin id.
 *
 * Exported because `uninstall` needs the same answer: an id is a single
 * directory name, so anything carrying a separator or a dot segment is not one,
 * however the path it builds happens to resolve.
 */
export const isPluginId = (value: string): boolean => ID_PATTERN.test(value)

/**
 * Why a parsed manifest's `actions` were dropped, for the host's log. Kept
 * beside the manifest rather than on it: the reason is the host's, and
 * `PluginManifest` is a type plugins see.
 */
const actionsProblems = new WeakMap<PluginManifest, string>()

/** Why `parseManifest` gave this manifest no actions, when it dropped a list it could not read in full. */
export const manifestActionsProblem = (manifest: PluginManifest): string | undefined => actionsProblems.get(manifest)

/**
 * The steps a plugin says wait for a person (`plugin-actions.ts`). Read in
 * full or not at all: a list with one thing wrong in it gives the plugin no
 * actions, and the reason is kept for the log, so its tools that name one are
 * asked about as unknown steps, every time — never under a looser default.
 * The plugin still loads; what it may do is unchanged.
 */
const readActions = (value: unknown): { readonly actions?: PluginManifest['actions']; readonly problem?: string } => {
  if (value === undefined) return {}
  const read = readPluginActions(value)
  if (read.problem) return { actions: [], problem: read.problem }
  return {
    actions: read.actions.map((action, index) => {
      const declared = (value as readonly Record<string, unknown>[])[index]!
      return {
        id: action.id,
        sentence: action.sentence,
        undoable: action.undoable,
        audience: action.audience,
        // The declaration as written, so the effective default and lasting yes
        // are worked out by the one rule wherever they are read.
        ...(declared['default'] !== undefined ? { default: declared['default'] as PluginActionDeclaration['default'] } : {}),
        ...(declared['fromNowOn'] !== undefined ? { fromNowOn: declared['fromNowOn'] === true } : {}),
      }
    }),
  }
}

export const parseManifest = (
  raw: unknown,
  context: { path: string; directory: string; source: PluginSource },
): PluginPackage => {
  if (!isRecord(raw)) throw new ManifestError(context.path, 'the manifest must be an object')

  const id = raw['id']
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw new ManifestError(
      context.path,
      'id must be lowercase letters, digits, and hyphens, and start with a letter or digit',
    )
  }

  const name = typeof raw['name'] === 'string' && raw['name'].trim() ? raw['name'] : id
  const entry = typeof raw['main'] === 'string' ? raw['main'] : './index.js'
  // The entry must stay inside the plugin directory: a manifest pointing at
  // `../../something` would let an install reach code it does not own.
  if (entry.includes('..')) {
    throw new ManifestError(context.path, 'main must not escape the plugin directory')
  }

  // A plugin made for another plugin API is refused, at install and at every
  // start, before its permissions are read: what it asks of `ctx` may not
  // exist here, or mean something else. No `engines.harnessdesk` (absent or
  // null) is a plugin written before the version existed, accepted as it
  // always was.
  let engines: PluginManifest['engines']
  if (raw['engines'] !== undefined) {
    const declared = isRecord(raw['engines']) ? raw['engines']['harnessdesk'] : undefined
    if (declared !== undefined && declared !== null) {
      if (typeof declared !== 'string') {
        throw new ManifestError(context.path, 'engines.harnessdesk must be a string such as "^1.0"')
      }
      const problem = pluginApiRangeProblem(declared.trim())
      if (problem) throw new ManifestError(context.path, problem)
      const mismatch = pluginApiMismatch(declared.trim())
      if (mismatch) throw new ManifestError(context.path, `this plugin ${mismatch}`)
      engines = { harnessdesk: declared.trim() }
    }
  }

  // Secrets: each names its kind, and a kind this host cannot sign with is
  // refused here rather than declared and unusable.
  const secrets = readPluginSecretDeclarations(isRecord(raw['permissions']) ? raw['permissions']['secrets'] : undefined)
  if (secrets.problem) throw new ManifestError(context.path, secrets.problem)
  const shell = readShellGrant(isRecord(raw['permissions']) ? raw['permissions']['shell'] : undefined)
  if (shell.problem) throw new ManifestError(context.path, shell.problem)
  const appCommands = readAppCommands(isRecord(raw['permissions']) ? raw['permissions']['appCommands'] : undefined)
  if (appCommands.problem) throw new ManifestError(context.path, appCommands.problem)
  if (appCommands.names.length > 0 && !(isRecord(raw['permissions']) && raw['permissions']['app'] === true)) {
    throw new ManifestError(context.path, 'permissions.appCommands needs permissions.app: true, the screen that would ask')
  }
  // Proposed APIs: every name must be one this host offers (`proposals.ts`).
  let proposedApi: readonly string[] | undefined
  if (raw['proposedApi'] !== undefined) {
    const problem = proposedApiProblem(raw['proposedApi'])
    if (problem) throw new ManifestError(context.path, problem)
    proposedApi = [...new Set(raw['proposedApi'] as string[])].sort()
  }

  // Tools of other plugins it would use, and its own that others may use.
  const calls = readCalls(isRecord(raw['permissions']) ? raw['permissions']['calls'] : undefined)
  if (calls.problem) throw new ManifestError(context.path, calls.problem)
  if (calls.names.some((name) => parsePluginCallName(name)?.plugin === id)) {
    throw new ManifestError(context.path, 'permissions.calls names a tool of this plugin itself; it lists tools of other plugins')
  }
  if (calls.names.length > 0 && !proposedApi?.includes('plugins')) {
    throw new ManifestError(context.path, 'permissions.calls needs "plugins" in proposedApi, the API that makes the calls')
  }
  const offers = readOffers(raw['offers'])
  if (offers.problem) throw new ManifestError(context.path, offers.problem)

  // What it needs of the computer. One that does not read refuses the
  // manifest; whether this computer has it is asked at install and at start.
  const requirements = readRequirements(raw['requires'])
  if (requirements.problem) throw new ManifestError(context.path, requirements.problem)

  const permissions = readPermissions(raw['permissions'])
  const app = readApp(raw, permissions.app === true, context.path)
  const actions = readActions(raw['actions'])
  const manifest: PluginManifest = {
    id,
    name,
    ...(typeof raw['description'] === 'string' ? { description: raw['description'] } : {}),
    ...(typeof raw['toolsDescription'] === 'string' && raw['toolsDescription'].trim()
      ? { toolsDescription: raw['toolsDescription'].trim() }
      : {}),
    ...(typeof raw['version'] === 'string' ? { version: raw['version'] } : {}),
    ...(engines ? { engines } : {}),
    source: context.source,
    permissions,
    ...(isRecord(raw['configSchema'])
      ? { configSchema: raw['configSchema'] as JsonSchema }
      : {}),
    ...(app ? { app } : {}),
    ...(proposedApi?.length ? { proposedApi } : {}),
    ...(actions.actions ? { actions: actions.actions } : {}),
    ...(requirements.requires ? { requires: requirements.requires } : {}),
    ...(offers.names.length > 0 ? { offers: offers.names } : {}),
  }
  if (actions.problem) actionsProblems.set(manifest, actions.problem)

  return { manifest, entry, directory: context.directory }
}

/**
 * A human-readable summary of what a manifest is asking for.
 *
 * Re-exported, not defined here. The renderer's Plugins page renders the same
 * list and may not import this package — `script/check-layering.mjs` keeps the
 * extension plane away from the window — so the one implementation lives in
 * `@harnessdesk/protocol`, which both sides may speak. #288 is what the second
 * copy had already drifted into.
 */
export { describePermissions } from '@harnessdesk/protocol'
