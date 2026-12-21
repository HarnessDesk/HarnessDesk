import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import {
  describePermissions,
  gitSpecifier,
  indexSpecifier,
  isFullCommit,
  upgradeGuideUrl,
  type PluginGrantChange,
  type PluginIndexEntry,
  type PluginPermissions,
  type PluginSource,
  type PluginUpdate,
  type PluginUpdateReview,
} from '@harnessdesk/protocol'

import { mergePermissions, type PluginManifest } from './kernel.js'
import { listRemoteTags } from './git-source.js'
import { readInstalledForReview, recordedIndex, redactCredentials } from './installer.js'

/**
 * What an update changes, and whether there is one.
 *
 * The update dialog shows only what a new version changes in what the plugin
 * may do or needs: its permissions, the steps it says wait for a person, the
 * proposed APIs it names, and what it requires of the computer. Everything
 * else in the manifest — its name, its description, its settings form — was
 * agreed to once and is not asked about again.
 */

const run = promisify(execFile)

// ------------------------------------------------------------- versions

interface Version {
  readonly parts: readonly number[]
  readonly pre: readonly string[]
}

const VERSION = /^v?(\d{1,9}(?:\.\d{1,9}){0,3})(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export const parseVersion = (text: string): Version | null => {
  const match = VERSION.exec(text.trim())
  if (!match) return null
  return { parts: match[1]!.split('.').map(Number), pre: match[2] ? match[2].split('.') : [] }
}

/** Orders two versions the way semver does: numbers first, and a pre-release before its release. */
export const compareVersions = (a: Version, b: Version): number => {
  for (let index = 0; index < Math.max(a.parts.length, b.parts.length); index += 1) {
    const diff = (a.parts[index] ?? 0) - (b.parts[index] ?? 0)
    if (diff !== 0) return Math.sign(diff)
  }
  if (a.pre.length === 0 || b.pre.length === 0) return Math.sign(b.pre.length - a.pre.length)
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index += 1) {
    const x = a.pre[index], y = b.pre[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x) ? Number(x) : null, ny = /^\d+$/.test(y) ? Number(y) : null
    if (nx !== null && ny !== null) { if (nx !== ny) return Math.sign(nx - ny) } else if (nx !== null) return -1
    else if (ny !== null) return 1
    else if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

const newer = (candidate: string, than: string | undefined): boolean => {
  const a = parseVersion(candidate)
  if (!a) return false
  const b = than === undefined ? null : parseVersion(than)
  return b === null ? true : compareVersions(a, b) > 0
}

/** A tag read as a prefix and a version: `release-v1.2.0` is `release-v` and 1.2.0. */
export const splitTag = (tag: string): { readonly prefix: string; readonly version: string } | null => {
  const match = /^(.*?)(\d+(?:\.\d+){0,3}(?:-[0-9A-Za-z.-]+)?)$/.exec(tag)
  if (!match || !parseVersion(match[2]!)) return null
  return { prefix: match[1]!, version: match[2]! }
}

// ------------------------------------------------------------- grant changes

/** The raw manifest as JSON, or null when it does not read as an object. */
const rawOf = (bytes: Uint8Array | null): Record<string, unknown> | null => {
  if (!bytes) return null
  try {
    const parsed: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

/** Each grant as its own sentence: one per host and one per secret, where the summary joins them. */
const permissionLines = (permissions: PluginPermissions): string[] => {
  const lines = describePermissions({ ...permissions, network: { hosts: [] } })
    .filter((line) => !line.startsWith('Nothing beyond'))
  for (const host of permissions.network.hosts) {
    lines.push(...describePermissions({ ...mergePermissions(undefined), network: { hosts: [host] } }))
  }
  return [...new Set(lines)]
}

const actionNote = (was: NonNullable<PluginManifest['actions']>[number], now: NonNullable<PluginManifest['actions']>[number]): string[] => {
  const notes: string[] = []
  if (was.undoable !== now.undoable) notes.push(now.undoable ? 'It can now be undone' : 'It can no longer be undone')
  if ((was.audience ?? 'public') !== (now.audience ?? 'public')) {
    notes.push((now.audience ?? 'public') === 'public' ? 'Its result is now seen by anyone' : 'Its result is now seen only by the people the project works with')
  }
  if ((was.default ?? 'ask') !== (now.default ?? 'ask')) notes.push(`It now asks to start at ${now.default ?? 'ask'}, not ${was.default ?? 'ask'}`)
  if ((was.fromNowOn ?? false) !== (now.fromNowOn ?? false)) notes.push(now.fromNowOn ? 'It now offers From now on' : 'It no longer offers From now on')
  return notes
}

const OS_NAMES: Readonly<Record<string, string>> = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' }

/** What a manifest's `requires` asks of the computer, as sentences: one for where it runs, one per program. */
const requirementLines = (raw: Record<string, unknown> | null): Map<string, string> => {
  const out = new Map<string, string>()
  const requires = raw?.['requires']
  if (typeof requires !== 'object' || requires === null || Array.isArray(requires)) return out
  const { os, programs } = requires as { os?: unknown; programs?: unknown }
  if (Array.isArray(os)) {
    const names = os.filter((value): value is string => typeof value === 'string').map((value) => OS_NAMES[value] ?? value)
    if (names.length > 0) out.set('os', `Runs only on ${[...new Set(names)].sort().join(', ')}`)
  }
  if (Array.isArray(programs)) {
    for (const program of programs) {
      const name = typeof program === 'string' ? program : (program as { name?: unknown } | null)?.name
      if (typeof name === 'string' && name.trim() !== '') out.set(`program:${name}`, `Needs ${name} on this computer`)
    }
  }
  return out
}

/** The major plugin API a manifest's `engines.harnessdesk` names, or null. */
const apiMajor = (raw: Record<string, unknown> | null): number | null => {
  const engines = raw?.['engines']
  const range = typeof engines === 'object' && engines !== null ? (engines as { harnessdesk?: unknown }).harnessdesk : undefined
  const match = typeof range === 'string' ? /^\^\s*(\d+)/.exec(range.trim()) : null
  return match ? Number(match[1]) : null
}

/**
 * Only what `next` changes, against `installed`: the manifest the person
 * agreed to for the copy installed now. A copy whose manifest no longer reads
 * counts as asking for nothing, so everything the new one asks for is shown.
 */
export const grantChanges = (
  installed: { readonly manifest: PluginManifest | null; readonly bytes: Uint8Array | null },
  next: { readonly manifest: PluginManifest; readonly bytes: Uint8Array },
): PluginGrantChange[] => {
  const changes: PluginGrantChange[] = []
  const was = installed.manifest
  const before = was ? permissionLines(mergePermissions(was.permissions)) : []
  const after = permissionLines(mergePermissions(next.manifest.permissions))
  for (const line of after) if (!before.includes(line)) changes.push({ area: 'permission', change: 'added', line })
  for (const line of before) if (!after.includes(line)) changes.push({ area: 'permission', change: 'removed', line })

  const oldActions = new Map((was?.actions ?? []).map((action) => [action.id, action]))
  const newActions = new Map((next.manifest.actions ?? []).map((action) => [action.id, action]))
  for (const [id, action] of newActions) {
    const prior = oldActions.get(id)
    if (!prior) { changes.push({ area: 'action', change: 'added', line: action.sentence }); continue }
    const notes = actionNote(prior, action)
    if (prior.sentence !== action.sentence || notes.length > 0) {
      changes.push({
        area: 'action', change: 'changed', line: action.sentence,
        ...(prior.sentence !== action.sentence ? { was: prior.sentence } : {}),
        ...(notes.length > 0 ? { note: notes.join('. ') } : {}),
      })
    }
  }
  for (const [id, action] of oldActions) if (!newActions.has(id)) changes.push({ area: 'action', change: 'removed', line: action.sentence })

  const oldProposals = new Set(was?.proposedApi ?? [])
  const newProposals = new Set(next.manifest.proposedApi ?? [])
  for (const name of newProposals) if (!oldProposals.has(name)) changes.push({ area: 'proposal', change: 'added', line: `Uses the proposed API ${name}` })
  for (const name of oldProposals) if (!newProposals.has(name)) changes.push({ area: 'proposal', change: 'removed', line: `Uses the proposed API ${name}` })

  const oldNeeds = requirementLines(was ? rawOf(installed.bytes) : null)
  const newNeeds = requirementLines(rawOf(next.bytes))
  for (const [key, line] of newNeeds) {
    const prior = oldNeeds.get(key)
    if (prior === undefined) changes.push({ area: 'requirement', change: 'added', line })
    else if (prior !== line) changes.push({ area: 'requirement', change: 'changed', line, was: prior })
  }
  for (const [key, line] of oldNeeds) if (!newNeeds.has(key)) changes.push({ area: 'requirement', change: 'removed', line })
  return changes
}

/** The review the update dialog shows: what is installed, what changes, and a major plugin API step with its guide. */
export const updateReview = (
  installed: {
    readonly manifest: PluginManifest | null
    readonly bytes: Uint8Array | null
    readonly source: PluginSource
  },
  next: { readonly manifest: PluginManifest; readonly bytes: Uint8Array },
): PluginUpdateReview => {
  const rawWas = rawOf(installed.bytes)
  const version = installed.manifest?.version ?? (typeof rawWas?.['version'] === 'string' ? rawWas['version'] : undefined)
  const from = apiMajor(rawWas), to = apiMajor(rawOf(next.bytes))
  return {
    from: {
      ...(version ? { version } : {}),
      ...(installed.source.kind === 'git' ? { commit: installed.source.commit } : {}),
    },
    changes: grantChanges(installed, next),
    ...(from !== null && to !== null && to > from ? { apiStep: { from, to, guide: upgradeGuideUrl(to) } } : {}),
  }
}

// ------------------------------------------------------------- update check

/** What the check needs to know about one installed plugin. */
export interface InstalledForCheck {
  readonly id: string
  readonly version?: string
  readonly source: PluginSource
  /** The index it was installed from, when it was. */
  readonly index?: string
}

/** An npm specifier's package name, or null when it names a tarball, a folder or a git repository instead. */
export const npmPackageName = (specifier: string): string | null => {
  const match = /^((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)(?:@[^\s/]*)?$/.exec(specifier.trim())
  return match ? match[1]! : null
}

/** Asks the registry for a package's latest version, without credentials beyond what npm itself is set up with. */
const npmLatest = async (name: string): Promise<string | null> => {
  const { stdout } = await run('npm', ['view', `${name}@latest`, 'version', '--json'], { timeout: 60_000 })
  const parsed: unknown = JSON.parse(stdout.trim() || 'null')
  const value = Array.isArray(parsed) ? parsed[parsed.length - 1] : parsed
  return typeof value === 'string' ? value : null
}

/** What the check reads from the outside world, so a test can answer for it. */
export interface UpdateSources {
  readonly npmLatest: (name: string) => Promise<string | null>
  readonly gitTags: (url: string) => Promise<ReadonlyMap<string, string>>
}

export const LIVE_SOURCES: UpdateSources = { npmLatest, gitTags: (url) => listRemoteTags(url) }

const fromIndex = (plugin: InstalledForCheck, entries: readonly PluginIndexEntry[]): PluginUpdate | null => {
  const offered = entries
    .filter((entry) => entry.id === plugin.id && !entry.unavailable && newer(entry.version, plugin.version))
    .sort((a, b) => compareVersions(parseVersion(b.version)!, parseVersion(a.version)!))[0]
  if (!offered) return entries.some((entry) => entry.id === plugin.id) ? { pluginId: plugin.id, installed: installedOf(plugin) } : null
  return {
    pluginId: plugin.id,
    installed: installedOf(plugin),
    available: {
      version: offered.version,
      ...(offered.source.kind === 'git' ? { commit: offered.source.commit } : {}),
      specifier: indexSpecifier(offered.id, offered.version),
    },
  }
}

const installedOf = (plugin: InstalledForCheck): PluginUpdate['installed'] => ({
  ...(plugin.version ? { version: plugin.version } : {}),
  ...(plugin.source.kind === 'git' ? { commit: plugin.source.commit } : {}),
})

const checkGit = async (plugin: InstalledForCheck, source: Extract<PluginSource, { kind: 'git' }>, sources: UpdateSources): Promise<PluginUpdate> => {
  const tags = await sources.gitTags(source.url)
  const installed = installedOf(plugin)
  const specifier = (tag: string): string => gitSpecifier({ url: source.url, ref: tag, ...(source.directory ? { directory: source.directory } : {}) })
  // Installed at a tag: the newest tag named the same way (`v1.2.0` → `v1.3.0`), and a tag that now names another commit.
  // Installed at a commit: the newest tag with a version past the installed one's.
  const atTag = !isFullCommit(source.ref) ? splitTag(source.ref) : null
  let best: { tag: string; version: string } | null = null
  for (const tag of tags.keys()) {
    const split = splitTag(tag)
    if (!split) continue
    if (atTag && split.prefix !== atTag.prefix) continue
    if (!newer(split.version, atTag ? atTag.version : plugin.version)) continue
    if (best && !newer(split.version, best.version)) continue
    best = { tag, version: split.version }
  }
  if (best && tags.get(best.tag) !== source.commit) {
    return { pluginId: plugin.id, installed, available: { version: best.version, commit: tags.get(best.tag)!, specifier: specifier(best.tag) } }
  }
  const now = !isFullCommit(source.ref) ? tags.get(source.ref) : undefined
  if (now && now !== source.commit) {
    return {
      pluginId: plugin.id, installed,
      available: { ...(atTag ? { version: atTag.version } : {}), commit: now, specifier: specifier(source.ref), moved: true },
    }
  }
  return { pluginId: plugin.id, installed }
}

const checkOne = async (
  plugin: InstalledForCheck,
  index: readonly PluginIndexEntry[] | null,
  sources: UpdateSources,
): Promise<PluginUpdate | null> => {
  if (plugin.index && index) {
    const offered = fromIndex(plugin, index)
    if (offered) return offered
  }
  const { source } = plugin
  if (source.kind === 'git') return checkGit(plugin, source, sources)
  if (source.kind === 'npm') {
    const name = npmPackageName(source.specifier)
    if (!name) return { pluginId: plugin.id, installed: installedOf(plugin), problem: `${source.specifier} names no package in the registry, so there is nothing to compare with.` }
    const latest = await sources.npmLatest(name)
    const installedVersion = source.version ?? plugin.version
    if (latest && newer(latest, installedVersion)) {
      return { pluginId: plugin.id, installed: installedOf(plugin), available: { version: latest, specifier: `${name}@${latest}` } }
    }
    return { pluginId: plugin.id, installed: installedOf(plugin) }
  }
  return null
}

/**
 * Asks each plugin's source whether it has something newer. One source that
 * cannot be asked says why on its own entry and does not stop the rest.
 */
export const checkUpdates = async (
  plugins: readonly InstalledForCheck[],
  index: readonly PluginIndexEntry[] | null,
  sources: UpdateSources = LIVE_SOURCES,
): Promise<PluginUpdate[]> => {
  const out = await Promise.all(plugins.map(async (plugin) => {
    try {
      return await checkOne(plugin, index, sources)
    } catch (error) {
      return { pluginId: plugin.id, installed: installedOf(plugin), problem: problemOf(error) }
    }
  }))
  return out.filter((entry): entry is PluginUpdate => entry !== null)
}

const problemOf = (error: unknown): string => {
  const message = redactCredentials(error instanceof Error ? error.message : String(error))
  const line = message.split('\n').map((part) => part.trim()).filter(Boolean)[0] ?? 'Its source did not answer.'
  return line.length > 300 ? `${line.slice(0, 300)}…` : line
}

/** The check for installed plugins by id, read from their copies on disk: version, source and the index each came from. */
export const checkInstalled = async (
  ids: readonly string[],
  index: readonly PluginIndexEntry[] | null,
  sources: UpdateSources = LIVE_SOURCES,
): Promise<PluginUpdate[]> => {
  const plugins: InstalledForCheck[] = []
  for (const id of ids) {
    const installed = await readInstalledForReview(id)
    if (!installed) continue
    const from = await recordedIndex(id)
    plugins.push({
      id,
      ...(installed.manifest?.version ? { version: installed.manifest.version } : {}),
      source: installed.source,
      ...(from ? { index: from } : {}),
    })
  }
  return checkUpdates(plugins, index, sources)
}
