import { readFile, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import {
  isFullCommit,
  isPackageDigest,
  parseGitSpecifier,
  pluginIndexUrlProblem,
  type PluginIndexEntry,
  type PluginIndexSource,
} from '@harnessdesk/protocol'

import { isPluginId } from './manifest.js'
import { npmPackageName } from './plugin-updates.js'
import { pluginApiMismatch, pluginApiRangeProblem } from './plugin-api.js'

/**
 * The plugin index: a JSON file at an address the person sets, listing
 * plugins they may install. None is set by default. HarnessDesk reads it only
 * when Customize › Plugins opens or when asked to, with a plain GET of the
 * address and nothing else sent; an install from it still shows the dialog,
 * and the package fetched must have the digest the index lists.
 *
 * ```json
 * { "plugins": [
 *   { "id": "release-notes", "name": "Release notes", "version": "1.2.0",
 *     "engines": { "harnessdesk": "^1.4" },
 *     "source": { "kind": "git", "url": "https://example.com/acme/plugins.git",
 *                 "commit": "<40 hex digits>", "directory": "release-notes" },
 *     "digest": "sha256:<64 hex digits>" },
 *   { "id": "word-count", "version": "0.3.1",
 *     "source": { "kind": "npm", "specifier": "@acme/word-count@0.3.1" },
 *     "digest": "sha256:<64 hex digits>" }
 * ] }
 * ```
 */

/** The most an index may be. */
export const INDEX_LIMITS = Object.freeze({ bytes: 1024 * 1024, entries: 2000, deadlineMs: 30_000 })

export class PluginIndexError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PluginIndexError'
  }
}

/** An index address: `https://` or `file://`, with no user name or password. Throws the sentence to show otherwise. */
export const checkIndexUrl = (value: string): URL => {
  const problem = pluginIndexUrlProblem(value)
  if (problem) throw new PluginIndexError(problem)
  return new URL(value.trim())
}

const word = (value: unknown, limit: number): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= limit

const readOptionalText = (value: unknown, field: string, limit: number, at: string): string | undefined => {
  if (value === undefined) return undefined
  if (!word(value, limit)) {
    const requirement = typeof value === 'string' && value.length > limit ? 'at most' : 'non-empty text of at most'
    throw new PluginIndexError(`${at}: ${field} must be ${requirement} ${limit} characters.`)
  }
  return value.trim()
}

const readSource = (value: unknown, at: string): PluginIndexSource => {
  const source = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  if (source['kind'] === 'npm') {
    if (!word(source['specifier'], 214) || !npmPackageName(String(source['specifier']))) throw new PluginIndexError(`${at}: source.specifier must name an npm package, such as @acme/word-count@1.0.0.`)
    return { kind: 'npm', specifier: String(source['specifier']).trim() }
  }
  if (source['kind'] === 'git') {
    const commit = source['commit']
    if (typeof commit !== 'string' || !isFullCommit(commit)) throw new PluginIndexError(`${at}: source.commit must be a full commit.`)
    const directory = source['directory']
    if (directory !== undefined && typeof directory !== 'string') throw new PluginIndexError(`${at}: source.directory must be a path.`)
    try {
      const parsed = parseGitSpecifier(`git+${String(source['url'])}#${commit}${directory ? `:${directory}` : ''}`)
      return { kind: 'git', url: parsed.url, commit, ...(parsed.directory ? { directory: parsed.directory } : {}) }
    } catch (error) {
      throw new PluginIndexError(`${at}: ${(error as Error).message}`)
    }
  }
  throw new PluginIndexError(`${at}: source.kind must be "npm" or "git".`)
}

/**
 * Reads an index's JSON. Strict: an entry with one thing wrong refuses the
 * whole index, with where and why, rather than offering what is left of it.
 * An entry made for another plugin API stays listed, with the reason.
 */
export const parsePluginIndex = (text: string): PluginIndexEntry[] => {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new PluginIndexError('The plugin index is not JSON.')
  }
  const plugins = (parsed as { plugins?: unknown } | null)?.plugins
  if (!Array.isArray(plugins)) throw new PluginIndexError('The plugin index has no "plugins" list.')
  if (plugins.length > INDEX_LIMITS.entries) throw new PluginIndexError(`The plugin index lists more than ${INDEX_LIMITS.entries} plugins.`)
  const seen = new Set<string>()
  return plugins.map((value, index): PluginIndexEntry => {
    const at = `Entry ${index + 1}`
    const entry = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
    const id = entry['id']
    if (typeof id !== 'string' || !isPluginId(id) || id.length > 63) throw new PluginIndexError(`${at}: id must be a plugin id.`)
    if (!word(entry['version'], 64) || /[\s@]/.test(String(entry['version']))) throw new PluginIndexError(`${at} (${id}): version must be a version.`)
    const version = String(entry['version']).trim()
    if (seen.has(`${id}@${version}`)) throw new PluginIndexError(`${at}: ${id} ${version} is listed twice.`)
    seen.add(`${id}@${version}`)
    if (!isPackageDigest(entry['digest'])) throw new PluginIndexError(`${at} (${id}): digest must be sha256: and 64 hex digits.`)
    const engines = entry['engines']
    let range: string | undefined
    if (engines !== undefined) {
      const declared = (engines as { harnessdesk?: unknown } | null)?.harnessdesk
      if (typeof declared !== 'string' || pluginApiRangeProblem(declared.trim())) throw new PluginIndexError(`${at} (${id}): engines.harnessdesk must be a caret range such as ^1.4.`)
      range = declared.trim()
    }
    const unavailable = range ? pluginApiMismatch(range) : null
    const name = readOptionalText(entry['name'], 'name', 80, `${at} (${id})`)
    const description = readOptionalText(entry['description'], 'description', 300, `${at} (${id})`)
    return {
      id,
      ...(name ? { name } : {}),
      ...(description ? { description } : {}),
      version,
      ...(range ? { engines: { harnessdesk: range } } : {}),
      source: readSource(entry['source'], `${at} (${id})`),
      digest: String(entry['digest']),
      ...(unavailable ? { unavailable: `It ${unavailable}` } : {}),
    }
  })
}

/**
 * Reads the index at `address`: a GET over https, with no cookies, no
 * credentials and no redirects, or a file on this computer. Nothing about the
 * person or the desk is sent.
 */
export const fetchPluginIndex = async (address: string): Promise<PluginIndexEntry[]> => {
  const url = checkIndexUrl(address)
  if (url.protocol === 'file:') {
    const path = fileURLToPath(url)
    const info = await stat(path).catch(() => null)
    if (!info?.isFile()) throw new PluginIndexError(`There is no file at ${path}.`)
    if (info.size > INDEX_LIMITS.bytes) throw new PluginIndexError('The plugin index is larger than 1 MB.')
    return parsePluginIndex(await readFile(path, 'utf8'))
  }
  let response: Response
  try {
    response = await fetch(url, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(INDEX_LIMITS.deadlineMs),
    })
  } catch (error) {
    throw new PluginIndexError(`The plugin index could not be read: ${(error as Error).message}`)
  }
  if (!response.ok) throw new PluginIndexError(`The plugin index answered ${response.status}.`)
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (declared > INDEX_LIMITS.bytes) throw new PluginIndexError('The plugin index is larger than 1 MB.')
  const reader = response.body?.getReader()
  if (!reader) throw new PluginIndexError('The plugin index answered with nothing.')
  const chunks: Uint8Array[] = []
  let length = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.length
    if (length > INDEX_LIMITS.bytes) {
      await reader.cancel()
      throw new PluginIndexError('The plugin index is larger than 1 MB.')
    }
    chunks.push(value)
  }
  return parsePluginIndex(Buffer.concat(chunks).toString('utf8'))
}
