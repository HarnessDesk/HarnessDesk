/**
 * Installing a plugin from git, checking installed plugins for updates,
 * reviewing what an update changes, and the optional plugin index.
 *
 * The host does every fetch: a git repository, an npm package, the index. A
 * plugin never fetches itself or another plugin. What crosses the wire here is
 * what the window draws and what it hands back, never a credential: a git
 * address with a user name or password in it is refused, because the host
 * fetches without credentials (`docs/data-boundaries.md`).
 */

import type { PluginSource } from './capability.js'
import type { ConsentMode } from './plugin-actions.js'

/** A plugin version read for ordering: its numbers, and its pre-release parts. */
export interface PluginVersion {
  readonly parts: readonly number[]
  readonly pre: readonly string[]
}

const PLUGIN_VERSION = /^v?(\d{1,9}(?:\.\d{1,9}){0,3})(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/** `1.2.0`, `v1.2.0-beta.1` and the like; null for text that is not a version. */
export const parsePluginVersion = (text: string): PluginVersion | null => {
  const match = PLUGIN_VERSION.exec(text.trim())
  if (!match) return null
  return { parts: match[1]!.split('.').map(Number), pre: match[2] ? match[2].split('.') : [] }
}

/** Orders two versions the way semver does: numbers first, and a pre-release before its release. */
export const comparePluginVersions = (a: PluginVersion, b: PluginVersion): number => {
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

/**
 * Orders two version texts as `comparePluginVersions` does. Text that is not
 * a version comes before any version, and two such texts in natural order.
 */
export const comparePluginVersionText = (a: string, b: string): number => {
  const x = parsePluginVersion(a), y = parsePluginVersion(b)
  if (x && y) return comparePluginVersions(x, y)
  if (x || y) return x ? 1 : -1
  return a.localeCompare(b, undefined, { numeric: true })
}

/** What an install recorded about an installed plugin, for its page and its row. */
export interface PluginInstallRecord {
  /**
   * The digest of the installed package (`sha256:` and 64 hex digits), as the
   * host computed it from the files it installed: every file and link by its
   * path, never the install's own record. An install from the index is held
   * to the index's digest; a project pin compares with this one.
   */
  readonly digest?: string
  /** The copy the last update replaced, kept for one-click rollback; absent when there is none. */
  readonly previous?: { readonly version?: string; readonly commit?: string }
  /** Installed from the plugin index set in Customize › Plugins, which its update check then reads. */
  readonly fromIndex?: boolean
}

/** One thing an update changes in what a plugin may do or what it needs. */
export interface PluginGrantChange {
  /** A permission, a step that waits for a person, a proposed API, or a requirement. */
  readonly area: 'permission' | 'action' | 'proposal' | 'requirement'
  readonly change: 'added' | 'removed' | 'changed'
  /** The sentence a person reads: as the new version says it, or as the old one did for a removal. */
  readonly line: string
  /** For a change, how the installed version says it. */
  readonly was?: string
  /** For a change to a step, what changed about it beyond its sentence and how it starts. */
  readonly note?: string
  /** For a step: its id, and the default the host holds it to, before and now. One default is absent for a step added or removed. */
  readonly step?: { readonly id: string; readonly was?: ConsentMode; readonly now?: ConsentMode }
}

/**
 * HarnessDesk's own plugin index. Never set by itself: Customize › Plugins offers it on a button while no index is set.
 */
export const HARNESSDESK_PLUGIN_INDEX = 'https://harnessdesk.app/plugins.json'

/**
 * What an update changes, for the update dialog, which shows only this and
 * not the whole manifest again.
 */
export interface PluginUpdateReview {
  /** What is installed now. */
  readonly from: { readonly version?: string; readonly commit?: string }
  readonly changes: readonly PluginGrantChange[]
  /**
   * The new version is made for a newer major plugin API than the installed
   * one: the two majors, and the upgrade guide for that step.
   */
  readonly apiStep?: { readonly from: number; readonly to: number; readonly guide: string }
}

/**
 * The installed plugin a package would replace, when it came from another
 * place: another npm package, git repository or folder. What it saved and the
 * secrets stored for it are kept by the plugin's id, so they pass on.
 */
export interface PluginReplaces {
  /** Where the installed one came from; absent when that was not recorded. */
  readonly source?: PluginSource
}

/** What an uninstall left. The plugin itself is gone either way. */
export interface PluginUninstalled {
  /** Why the data it had saved with the desk could not be removed, so that it is still there. */
  readonly dataLeft?: string
}

/** What an update check found for one installed plugin. */
export interface PluginUpdate {
  readonly pluginId: string
  readonly installed: { readonly version?: string; readonly commit?: string }
  /** What its source offers instead; absent when the installed copy is the newest it has. */
  readonly available?: {
    readonly version?: string
    readonly commit?: string
    /** What the update dialog reads, and installs once the person agrees. */
    readonly specifier: string
    /** The tag it was installed at now names a different commit. */
    readonly moved?: boolean
  }
  /** Why its source could not be asked. */
  readonly problem?: string
}

export interface PluginUpdatesResult {
  /** When the check ran, in ms since the epoch. */
  readonly checkedAt: number
  /** One entry for each plugin installed from npm, git or the index; none for a folder or a built-in. */
  readonly updates: readonly PluginUpdate[]
}

/** Where an index entry's package comes from: npm, or one commit of a git repository. */
export type PluginIndexSource =
  | { readonly kind: 'npm'; readonly specifier: string }
  | { readonly kind: 'git'; readonly url: string; readonly commit: string; readonly directory?: string }

/** One version of one plugin, as the index lists it. */
export interface PluginIndexEntry {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly version: string
  /** The plugin API range the plugin was made for, as its manifest says it. */
  readonly engines?: { readonly harnessdesk: string }
  readonly source: PluginIndexSource
  /** The package's digest (`PluginInstallRecord.digest`): an install from the index is refused unless the fetched package has it. */
  readonly digest: string
  /** Why this HarnessDesk cannot run it, when it cannot: made for another plugin API. */
  readonly unavailable?: string
}

export interface PluginIndexState {
  /** The index's address, or null when none is set, which is the default. */
  readonly url: string | null
  readonly entries: readonly PluginIndexEntry[]
  /** Why the index could not be read, when it could not. */
  readonly problem?: string
  /** When it was last read, in ms since the epoch. */
  readonly readAt?: number
}

/**
 * The host preference that keeps the index's address. Only
 * `plugin/index/set` writes it, because that is what reads the index.
 */
export const PLUGIN_INDEX_PREFERENCE = 'pluginIndex'

/**
 * Why an index address is not one the host reads, or null when it is: it is
 * read over `https://` or from a `file://` path, never with a user name or
 * password in it.
 */
export const pluginIndexUrlProblem = (value: string): string | null => {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return `${value.trim() || 'That'} is not an address.`
  }
  if (url.protocol !== 'https:' && url.protocol !== 'file:') return 'The plugin index is read over https:// or from a file:// path on this computer.'
  if (url.username || url.password) return 'Leave the user name and password out of the address: HarnessDesk reads the index without credentials.'
  if (value.length > 2048) return 'That address is too long.'
  return null
}

// ------------------------------------------------------------- specifiers

/** A git source as the install dialog takes it: `git+<url>#<tag or commit>[:<directory>]`. */
export interface GitSpecifier {
  readonly url: string
  readonly ref: string
  readonly directory?: string
}

/** A full commit id: 40 hex digits, or 64 in a SHA-256 repository. */
export const isFullCommit = (value: string): boolean => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)

/**
 * A tag name the host will fetch: what `git check-ref-format` allows, more
 * narrowly. Never a leading dash, so it cannot be read as an option.
 */
const TAG = /^[A-Za-z0-9][A-Za-z0-9._@+/-]{0,199}$/
const tagProblem = (ref: string): boolean =>
  !TAG.test(ref) || ref.includes('..') || ref.includes('//') || ref.endsWith('/') || ref.endsWith('.') || ref.endsWith('.lock') || ref.includes('@{')

/** A path inside a repository: relative, forward slashes, no dot segments. */
const DIRECTORY = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*$/
const directoryProblem = (value: string): boolean =>
  value.length > 200 || !DIRECTORY.test(value) || value.split('/').some((part) => part === '.' || part === '..' || part.toLowerCase() === '.git')

/** Whether a specifier names a git source, as opposed to a folder or an npm package. */
export const isGitSpecifier = (specifier: string): boolean => specifier.startsWith('git+')

/**
 * Reads `git+<url>#<ref>[:<directory>]`. The address is `https://` or
 * `file://`, with no user name, password, query or fragment of its own; the
 * ref is a tag or a full commit, never a branch, which moves. Throws with the
 * sentence to show when any part is not one.
 */
export const parseGitSpecifier = (specifier: string): GitSpecifier => {
  if (!isGitSpecifier(specifier)) throw new Error('A git source starts with git+, such as git+https://example.com/acme/plugins.git#v1.2.0.')
  const rest = specifier.slice('git+'.length)
  const hash = rest.indexOf('#')
  const address = hash < 0 ? rest : rest.slice(0, hash)
  const fragment = hash < 0 ? '' : rest.slice(hash + 1)
  let url: URL
  try {
    url = new URL(address)
  } catch {
    throw new Error(`${address} is not a repository address.`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'file:') {
    throw new Error('A git source is fetched over https:// or from a file:// path on this computer.')
  }
  if (url.username || url.password) {
    throw new Error('Leave the user name and password out of the address: HarnessDesk fetches without credentials.')
  }
  if (url.search || url.hash || address.includes('?')) throw new Error('A repository address has no query.')
  if (url.protocol === 'https:' && !url.hostname) throw new Error(`${address} names no host.`)
  if (hash < 0) throw new Error('Name a tag or a commit after #, such as git+https://example.com/acme/plugins.git#v1.2.0. A branch moves, so it is not offered.')
  const colon = fragment.indexOf(':')
  const ref = colon < 0 ? fragment : fragment.slice(0, colon)
  const directory = colon < 0 ? undefined : fragment.slice(colon + 1)
  if (ref === '') throw new Error('Name a tag or a commit after #.')
  if (!isFullCommit(ref) && tagProblem(ref)) {
    throw new Error(`${ref} is not a tag or a full commit.`)
  }
  if (/^[0-9a-f]{7,39}$/.test(ref)) throw new Error('Give the full commit, all 40 characters: a short one cannot be fetched by itself.')
  if (directory !== undefined && directoryProblem(directory)) {
    throw new Error(`${directory} is not a folder inside the repository: a relative path, with no .. or .git.`)
  }
  return { url: address, ref, ...(directory ? { directory } : {}) }
}

/** The specifier for a git source: what `parseGitSpecifier` reads. */
export const gitSpecifier = (source: GitSpecifier): string =>
  `git+${source.url}#${source.ref}${source.directory ? `:${source.directory}` : ''}`

/** A version of a plugin the index lists, as the install dialog names it. */
export const indexSpecifier = (id: string, version: string): string => `index:${id}@${version}`

/** Reads `index:<id>@<version>`; null when the specifier is not one. */
export const parseIndexSpecifier = (specifier: string): { readonly id: string; readonly version: string } | null => {
  const match = /^index:([a-z0-9][a-z0-9-]{0,62})@([^\s@]{1,64})$/.exec(specifier)
  return match ? { id: match[1]!, version: match[2]! } : null
}

/** A package digest as the host writes it: `sha256:` and 64 hex digits. */
export const isPackageDigest = (value: unknown): value is string => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value)

/** Where the upgrade guide for a step to plugin API `major` is published. */
export const upgradeGuideUrl = (major: number): string =>
  `https://github.com/HarnessDesk/HarnessDesk/blob/main/docs/plugin-api/upgrades/${major}.0.0.md`
