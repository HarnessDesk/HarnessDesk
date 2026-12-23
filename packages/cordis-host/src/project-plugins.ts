import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import {
  PROJECT_PLUGINS_FILE,
  type JsonSchema,
  type PluginSource,
  type ProjectPlugin,
  type ProjectPlugins,
} from '@harnessdesk/protocol'

import { checkConfig } from './config-schema.js'
import { isPluginId } from './manifest.js'
import { parseVersion, satisfiesRange, versionRangeProblem } from './version-range.js'

/**
 * A project's plugins: `.harnessdesk/plugins.json`.
 *
 *     {
 *       "plugins": {
 *         "release": {
 *           "version": "^2.1.0",
 *           "from": "@acme/harnessdesk-release",
 *           "digest": "sha256:9f2c…",
 *           "settings": { "scheme": "Notes", "track": "beta" }
 *         }
 *       }
 *     }
 *
 * Each plugin is named by id, with the versions the project accepts
 * (`version`, any when absent), where to install it from (`from`: an npm
 * package, or a folder inside the project such as `./tools/release`), the
 * digest of the build it was pinned to (`digest`), and its settings for
 * this project (`settings`), held to the plugin's `configSchema`.
 *
 * The file is the project's, so it is read as untrusted: a field it does not
 * know, a range that does not read, or a `from` outside the project refuses
 * that entry with the reason, and nothing in it is ever installed without the
 * person's own Install. What it decides is narrow and in one direction: a
 * plugin the project names but cannot be satisfied — missing, outside its
 * range, not the pinned build, or with settings its schema refuses — is
 * refused for calls in that project, with the reason. A plugin the project
 * does not name is untouched.
 */

/** One entry, as the project wrote it and the host read it. */
export interface ProjectPluginEntry {
  readonly version?: string
  readonly from?: string
  readonly digest?: string
  readonly settings?: Readonly<Record<string, unknown>>
}

/** The file as read: each entry by id, or why that entry cannot be used. */
export interface ProjectPluginsRead {
  readonly root: string
  readonly exists: boolean
  /** Why the file as a whole cannot be read; nothing in it applies until it reads. */
  readonly problem?: string
  readonly entries: ReadonlyMap<string, { readonly entry: ProjectPluginEntry } | { readonly problem: string }>
}

/** What the host knows of one installed copy, to stand a project's entry against. */
export interface InstalledPluginFacts {
  readonly version?: string
  /** The digest of the installed manifest file's bytes, 64 lowercase hex digits. */
  readonly digest?: string
  /** The digest of the whole package, when its install recorded one. */
  readonly packageDigest?: string
  readonly configSchema?: JsonSchema
  /** Part of HarnessDesk: nothing to install, range or pin. */
  readonly builtin?: boolean
  /** Why the installed copy does not load at all. */
  readonly problem?: string
}

/** Larger than any list of plugins a project would write; the bound is on reading, not on projects. */
const MAX_BYTES = 256 * 1024

const ENTRY_FIELDS = new Set(['version', 'from', 'digest', 'settings'])

const DIGEST = /^sha256:[0-9a-f]{64}$/

/** A registry package, with an optional version or tag: `name`, `@scope/name`, `name@^2`. Never a URL, a path or a `file:`. */
const NPM_PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[A-Za-z0-9.^~<>=*|+ -]+)?$/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** `sha256:<hex>`, the way the project writes a pin, for a digest the host computed. */
export const projectDigest = (hex: string): string => `sha256:${hex}`

/** Existing project files may pin the manifest; new pins use the whole package when available. */
const matchesPin = (pin: string, packageDigest: string | undefined, manifestDigest: string | undefined): boolean =>
  pin === packageDigest || (manifestDigest !== undefined && pin === projectDigest(manifestDigest))

const isInside = (root: string, path: string): boolean => {
  const step = relative(root, path)
  return step === '' || (!step.startsWith('..') && !isAbsolute(step) && step.split(sep)[0] !== '..')
}

/** Reads one entry, or says why it cannot be used. */
const readEntry = (id: string, raw: unknown): { entry: ProjectPluginEntry } | { problem: string } => {
  if (!isPluginId(id)) return { problem: `${JSON.stringify(id)} is not a plugin id` }
  if (!isRecord(raw)) return { problem: 'its entry must be an object, such as { "version": "^1.0.0" }' }
  const unknown = Object.keys(raw).find((key) => !ENTRY_FIELDS.has(key))
  if (unknown !== undefined) return { problem: `its entry has no field ${JSON.stringify(unknown)}; it takes version, from, digest and settings` }
  const entry: { version?: string; from?: string; digest?: string; settings?: Record<string, unknown> } = {}
  if (raw['version'] !== undefined) {
    if (typeof raw['version'] !== 'string') return { problem: 'version must be a version range, such as "^1.2.0"' }
    const problem = versionRangeProblem(raw['version'])
    if (problem) return { problem: `version ${problem}` }
    entry.version = raw['version'].trim()
  }
  if (raw['from'] !== undefined) {
    const from = raw['from']
    if (typeof from !== 'string' || from.trim() === '') return { problem: 'from must name an npm package or a folder inside the project' }
    if (isAbsolute(from) || /^[A-Za-z]:[\\/]/.test(from)) return { problem: 'from must be a folder inside the project, written from the project (./tools/plugin), not an absolute path' }
    if (from.startsWith('.')) {
      // Checked here against the words; `resolveFrom` checks it again against the folder.
      if (from.split(/[\\/]/).includes('..')) return { problem: 'from must be a folder inside the project; it may not climb out with ..' }
    } else if (!NPM_PACKAGE.test(from)) {
      return { problem: `from ${JSON.stringify(from)} is neither an npm package name nor a folder inside the project (./tools/plugin)` }
    }
    entry.from = from
  }
  if (raw['digest'] !== undefined) {
    if (typeof raw['digest'] !== 'string' || !DIGEST.test(raw['digest'])) {
      return { problem: 'digest must be "sha256:" and 64 lowercase hex digits: the digest the plugin\'s install showed' }
    }
    entry.digest = raw['digest']
  }
  if (raw['settings'] !== undefined) {
    if (!isRecord(raw['settings'])) return { problem: 'settings must be an object' }
    entry.settings = raw['settings']
  }
  return { entry: Object.freeze(entry) }
}

const cache = new Map<string, { readonly key: string; readonly read: ProjectPluginsRead }>()

const unreadable = (root: string, problem: string): ProjectPluginsRead =>
  ({ root, exists: true, problem: `${PROJECT_PLUGINS_FILE} ${problem}`, entries: new Map() })

/**
 * Reads `root`'s `.harnessdesk/plugins.json`. A project without one names no
 * plugins. A file that does not read, or that is reached through a link out
 * of the project, is a problem for the whole file: nothing in it applies.
 * Read again only when the file changes.
 */
export const readProjectPlugins = async (root: string): Promise<ProjectPluginsRead> => {
  const path = join(root, PROJECT_PLUGINS_FILE)
  let facts
  try {
    facts = await stat(path)
  } catch (error) {
    cache.delete(path)
    const code = (error as NodeJS.ErrnoException).code
    // Only a file that is not there names no plugins; one the desk cannot reach is a problem, never an empty file.
    if (code === 'ENOENT' || code === 'ENOTDIR') return { root, exists: false, entries: new Map() }
    return unreadable(root, `cannot be read (${code ?? 'unknown error'})`)
  }
  const key = `${facts.mtimeMs}:${facts.size}:${facts.ino}`
  const cached = cache.get(path)
  if (cached?.key === key) return cached.read
  const read = await readFresh(root, path, facts.size, facts.isFile())
  cache.set(path, { key, read })
  return read
}

const readFresh = async (root: string, path: string, size: number, isFile: boolean): Promise<ProjectPluginsRead> => {
  if (!isFile) return unreadable(root, 'is not a file')
  if (size > MAX_BYTES) return unreadable(root, `is larger than ${MAX_BYTES / 1024} KiB`)
  try {
    if (!isInside(await realpath(root), await realpath(path))) return unreadable(root, 'is a link to somewhere outside the project')
  } catch {
    return unreadable(root, 'cannot be read')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'))
  } catch {
    // The parser's own message quotes the file; the reason says only what is wrong.
    return unreadable(root, 'is not valid JSON')
  }
  if (!isRecord(parsed)) return unreadable(root, 'must be an object with a "plugins" object in it')
  const unknown = Object.keys(parsed).find((key) => key !== 'plugins' && key !== '$schema')
  if (unknown !== undefined) return unreadable(root, `has no field ${JSON.stringify(unknown)}; it takes "plugins"`)
  const plugins = parsed['plugins'] ?? {}
  if (!isRecord(plugins)) return unreadable(root, 'must name its plugins in a "plugins" object, by id')
  const entries = new Map<string, { entry: ProjectPluginEntry } | { problem: string }>()
  for (const [id, raw] of Object.entries(plugins)) entries.set(id, readEntry(id, raw))
  return { root, exists: true, entries }
}

/**
 * What Install is given for an entry's `from`: the package as written, or
 * the folder, resolved inside the project. Null when the folder resolves
 * out of the project, links followed.
 */
export const resolveFrom = async (root: string, from: string): Promise<string | null> => {
  if (!from.startsWith('.')) return from
  const folder = resolve(root, from)
  if (!isInside(resolve(root), folder)) return null
  try {
    return isInside(await realpath(root), await realpath(folder)) ? folder : null
  } catch {
    // Not there yet is the installer's to say, with its own words.
    return folder
  }
}

const shortDigest = (digest: string): string => `${digest.slice(0, 'sha256:'.length + 12)}…`

/**
 * How one entry stands against what is installed: the state, the reason,
 * and what Install should be given. `installed` is undefined when nothing
 * with that id is installed.
 */
export const standProjectPlugin = async (
  root: string,
  id: string,
  read: { readonly entry: ProjectPluginEntry } | { readonly problem: string },
  installed: InstalledPluginFacts | undefined,
): Promise<ProjectPlugin> => {
  if ('problem' in read) return { id, state: 'refused', reason: read.problem }
  const { entry } = read
  const written = {
    id,
    ...(entry.version !== undefined ? { version: entry.version } : {}),
    ...(entry.from !== undefined ? { from: entry.from } : {}),
    ...(entry.digest !== undefined ? { digest: entry.digest } : {}),
    ...(installed?.version !== undefined ? { installedVersion: installed.version } : {}),
  }
  if (installed?.builtin) {
    if (entry.version !== undefined || entry.from !== undefined || entry.digest !== undefined) {
      return { ...written, state: 'refused', reason: 'it is built into HarnessDesk, so a version, a from or a digest does not apply; name only its settings' }
    }
    const checked = checkConfig(installed.configSchema, entry.settings ?? {})
    return checked.ok ? { ...written, state: 'builtin' } : { ...written, state: 'refused', reason: checked.problem }
  }
  const install = entry.from === undefined ? undefined : await resolveFrom(root, entry.from)
  const offer = install ? { install } : {}
  if (entry.from !== undefined && install === null) {
    return { ...written, state: 'refused', reason: 'from must be a folder inside the project; it resolves outside it' }
  }
  if (!installed) {
    return { ...written, ...offer, state: 'missing',
      reason: entry.from === undefined ? 'it is not installed, and the project names nowhere to install it from' : 'it is not installed' }
  }
  if (installed.problem) return { ...written, ...offer, state: 'refused', reason: `it is installed, but does not load: ${installed.problem}` }
  if (entry.version !== undefined && entry.version !== '*') {
    if (installed.version === undefined || !satisfiesRange(installed.version, entry.version)) {
      return { ...written, ...offer, state: 'outOfRange',
        reason: `${installed.version === undefined ? 'the installed copy has no version' : `${installed.version} is installed`}; this project accepts ${entry.version}` }
    }
  }
  if (entry.digest !== undefined && !matchesPin(entry.digest, installed.packageDigest, installed.digest)) {
    return { ...written, ...offer, state: 'mismatch',
      reason: `the installed copy is not the build this project pins (${shortDigest(entry.digest)}); install the pinned build` }
  }
  const checked = checkConfig(installed.configSchema, entry.settings ?? {})
  if (!checked.ok) return { ...written, state: 'refused', reason: checked.problem }
  return { ...written, state: 'ready' }
}

/** Every plugin `root` names, as it stands on this desk. `installed` answers for an id. */
export const standProjectPlugins = async (
  root: string,
  installed: (id: string) => Promise<InstalledPluginFacts | undefined> | InstalledPluginFacts | undefined,
): Promise<ProjectPlugins> => {
  const read = await readProjectPlugins(root)
  const plugins: ProjectPlugin[] = []
  for (const [id, entry] of read.entries) plugins.push(await standProjectPlugin(root, id, entry, 'entry' in entry ? await installed(id) : undefined))
  return { root, exists: read.exists, ...(read.problem ? { problem: read.problem } : {}), plugins }
}

/**
 * Why a plugin is refused for calls in the project at `root`, or null. Only a
 * plugin the project names can be refused; one it does not name, or a
 * project with no file, is never touched here. A file that does not read
 * refuses nothing either: its problem is shown on the project, and
 * `projectConfig` reports it to a plugin that asks for its settings.
 */
export const projectRefusal = async (
  root: string | undefined,
  id: string,
  installed: InstalledPluginFacts | undefined,
): Promise<string | null> => {
  if (!root) return null
  const read = await readProjectPlugins(root)
  const entry = read.entries.get(id)
  if (!entry) return null
  const standing = await standProjectPlugin(root, id, entry, 'entry' in entry ? installed : undefined)
  return standing.state === 'ready' || standing.state === 'builtin' ? null : refusalSentence(id, standing.reason)
}

/** The sentence a refused call, and a refused `ctx.config`, carry. */
export const refusalSentence = (id: string, reason: string | undefined): string =>
  `Refused in this project (${id}): ${reason ?? 'it cannot be used'}. See ${PROJECT_PLUGINS_FILE}.`

/**
 * A plugin's settings for the project at `root`: what the project wrote for
 * it, held to its schema, with the schema's defaults filled in. A project
 * that names no settings for it (or a call in no project) gets the defaults.
 * Throws the reason when the project refuses the plugin, or its file does
 * not read.
 */
export const projectConfig = async (
  root: string | undefined,
  id: string,
  installed: InstalledPluginFacts | undefined,
): Promise<Readonly<Record<string, unknown>>> => {
  const unnamed = (): Readonly<Record<string, unknown>> => {
    const checked = checkConfig(installed?.configSchema, {})
    if (!checked.ok) throw new Error(`${id} has no settings in this project, and it needs some: ${checked.problem}. Name them in ${PROJECT_PLUGINS_FILE}.`)
    return checked.value
  }
  if (!root) return unnamed()
  const read = await readProjectPlugins(root)
  if (read.problem) throw new Error(`This project's ${read.problem}, so its settings cannot be read.`)
  const entry = read.entries.get(id)
  if (!entry) return unnamed()
  const standing = await standProjectPlugin(root, id, entry, 'entry' in entry ? installed : undefined)
  if (standing.state !== 'ready' && standing.state !== 'builtin') throw new Error(refusalSentence(id, standing.reason))
  const checked = checkConfig(installed?.configSchema, 'entry' in entry ? entry.entry.settings ?? {} : {})
  if (!checked.ok) throw new Error(refusalSentence(id, checked.problem))
  return checked.value
}

/**
 * Why a package may not be installed for the project at `root`, or null: an
 * Install the project's row for `id` started is held to that row. The
 * package has to be that plugin, the project has to name it, and the package
 * has to be inside its range and, when the project pins one, the very build
 * it pins. Settings are not asked about: they can be put right after the
 * install, and the row says how.
 */
export const projectInstallRefusal = async (
  root: string,
  id: string,
  inspected: { readonly id: string; readonly version?: string; readonly manifestDigest: string; readonly packageDigest?: string },
): Promise<string | null> => {
  if (inspected.id !== id) return `This package is ${inspected.id}, not ${id}, the plugin this project's row is for. Nothing was installed.`
  const read = await readProjectPlugins(root)
  if (read.problem) return `This project's ${read.problem}, so it cannot say what to install. Nothing was installed.`
  const named = read.entries.get(id)
  if (!named) return `This project does not name ${id} in ${PROJECT_PLUGINS_FILE}, so it was not installed for it.`
  if ('problem' in named) return `${refusalSentence(inspected.id, named.problem)} Nothing was installed.`
  const { entry } = named
  if (entry.version !== undefined && entry.version !== '*' && (inspected.version === undefined || !satisfiesRange(inspected.version, entry.version))) {
    return `This package is ${inspected.id} ${inspected.version ?? 'with no version'}, and this project accepts ${entry.version}. Nothing was installed.`
  }
  if (entry.digest !== undefined && !matchesPin(entry.digest, inspected.packageDigest, inspected.manifestDigest)) {
    return `This package is not the build of ${inspected.id} this project pins (${shortDigest(entry.digest)}). Nothing was installed.`
  }
  return null
}

/**
 * The npm source a pin writes: the package at the version npm reported
 * installing, so a tag or a range that has moved on since (`@latest`, `^1`)
 * still fetches the build the digest pins. Without a reported version, the
 * specifier as it was installed.
 */
const npmPinned = (specifier: string, version: string | undefined): string => {
  if (version === undefined || parseVersion(version) === null) return specifier
  const at = specifier.indexOf('@', specifier.startsWith('@') ? 1 : 0)
  return `${at === -1 ? specifier : specifier.slice(0, at)}@${version}`
}

/** The pin each project file is in the middle of, so the next waits its turn. */
const pinning = new Map<string, Promise<void>>()

/** What `pinProjectPlugin` writes for an installed copy. */
export interface ProjectPin {
  readonly version?: string
  /** The manifest digest, used by installations that recorded no package digest. */
  readonly digest: string
  readonly packageDigest?: string
  readonly source: PluginSource
}

/**
 * Pins the installed copy of `id` in the project at `root`: its version as a
 * caret range (none when it is not a version), its build digest, and
 * where it came from — the npm package, or the folder when it is inside the
 * project (written from the project, so the file means the same on any
 * machine). The rest of the file, the entry's
 * settings included, is kept as it was. Refused, and nothing written, when
 * the file does not read.
 */
export const pinProjectPlugin = async (root: string, id: string, pin: ProjectPin): Promise<void> => {
  if (!isPluginId(id)) throw new Error(`${JSON.stringify(id)} is not a plugin id.`)
  const path = join(root, PROJECT_PLUGINS_FILE)
  // One pin at a time per file, read to rename: two that overlapped would each write the file as it was before the other.
  const turn = (pinning.get(path) ?? Promise.resolve()).then(() => writePin(root, path, id, pin))
  const settled = turn.then(() => {}, () => {})
  pinning.set(path, settled)
  void settled.then(() => { if (pinning.get(path) === settled) pinning.delete(path) })
  return turn
}

/**
 * A local folder as the file names it, from the project, when it is inside
 * the project with links followed; a folder reached through a link to
 * somewhere else is outside it, as the reader holds it to be.
 */
const localPinned = async (root: string, folder: string): Promise<string | undefined> => {
  const real = await realpath(folder).catch(() => resolve(folder))
  const realRoot = await realpath(root).catch(() => resolve(root))
  if (!isInside(realRoot, real)) return undefined
  const from = `./${relative(realRoot, real).split(sep).join('/')}`
  return await resolveFrom(root, from) === null ? undefined : from
}

const writePin = async (root: string, path: string, id: string, pin: ProjectPin): Promise<void> => {
  const read = await readProjectPlugins(root)
  if (read.problem) throw new Error(`This project's ${read.problem}; put it right before pinning a plugin in it.`)
  const file: Record<string, unknown> = read.exists ? JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown> : {}
  const plugins = { ...((file['plugins'] ?? {}) as Record<string, unknown>) }
  const previous = (plugins[id] ?? {}) as Record<string, unknown>
  // A source the file could not name itself (a package by URL, a folder outside the project) keeps what was there.
  const named = pin.source.kind === 'npm' && NPM_PACKAGE.test(pin.source.specifier)
    ? npmPinned(pin.source.specifier, pin.source.version)
    : pin.source.kind === 'local' ? await localPinned(root, pin.source.path) : undefined
  const from = named ?? (typeof previous['from'] === 'string' ? previous['from'] : undefined)
  // A version that is not one (`dev`) makes no range; the digest alone pins the build.
  const entry: Record<string, unknown> = {
    ...(pin.version !== undefined && parseVersion(pin.version) !== null ? { version: `^${pin.version}` } : {}),
    ...(from !== undefined ? { from } : {}),
    digest: pin.packageDigest ?? projectDigest(pin.digest),
    ...(previous['settings'] !== undefined ? { settings: previous['settings'] } : {}),
  }
  plugins[id] = entry
  const next = `${JSON.stringify({ ...file, plugins }, null, 2)}\n`
  // Written beside it and moved into place, so a reader never sees half a file.
  await mkdir(dirname(path), { recursive: true })
  // Into the project's own folder, links followed, or not at all.
  if (!isInside(await realpath(root), await realpath(dirname(path)))) {
    throw new Error(`This project's ${dirname(PROJECT_PLUGINS_FILE)} folder is a link to somewhere outside the project; nothing was written.`)
  }
  const staged = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(staged, next)
    await rename(staged, path)
  } finally {
    await rm(staged, { force: true })
  }
  cache.delete(path)
}

/** Forgets every file read, for tests that rewrite one within a clock tick. */
export const forgetProjectPluginReads = (): void => cache.clear()
