import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { cp, lstat, mkdir, readFile, readdir, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual, promisify } from 'node:util'

import { isFullCommit, isGitSpecifier, isPackageDigest, parseGitSpecifier, type PluginInstallRecord, type PluginSource } from '@harnessdesk/protocol'

import type { HarnessPlugin } from './kernel.js'
import { pathWithin } from './permissions.js'
import {
  MANIFEST_FILENAME,
  ManifestError,
  declaredScreen,
  isPluginId,
  parseManifest,
  type PluginPackage,
} from './manifest.js'
import type { PluginAppManifest } from './kernel.js'
import { ConsentRecord, consentPath, manifestDigest } from './plugin-consent.js'
import { fetchGitSource, GitSourceError } from './git-source.js'
import { packageDigest } from './package-digest.js'

/**
 * Installing and loading plugins from disk and from npm.
 *
 * Installation copies into a directory HarnessDesk owns rather than loading from
 * wherever the user pointed. A plugin loaded in place would change under the app
 * whenever its source directory changed, which makes "what is installed" a
 * question with no stable answer.
 */

const run = promisify(execFile)

export const pluginsRoot = (env: NodeJS.ProcessEnv = process.env): string =>
  env['HARNESSDESK_PLUGINS'] ??
  join(env['HARNESSDESK_HOME'] ?? join(homedir(), '.harnessdesk'), 'plugins')

export class InstallError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InstallError'
  }
}

const readManifestBytes = async (directory: string): Promise<Buffer> => {
  try {
    return await readFile(join(directory, MANIFEST_FILENAME))
  } catch {
    throw new InstallError(
      `No ${MANIFEST_FILENAME} in ${directory}. A HarnessDesk plugin needs one at its root.`,
    )
  }
}

/**
 * The first symbolic link in a package that leads outside it, as a path
 * relative to the package, or null when there is none.
 *
 * A plugin's process may read its own directory and nothing else
 * (docs/plugin-isolation.md, layer 5), but the permission model follows a
 * link wherever it points: a package shipping `data -> ~/.ssh` would read
 * through its own grant. A link that stays inside the package — a bundled
 * dependency's alias — is left as it is. A link whose target does not exist
 * is judged by where it would lead.
 */
export const escapingLink = async (directory: string): Promise<string | null> => {
  const root = await realpath(directory)
  const inside = (path: string): boolean => {
    const rel = relative(root, path)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  }
  const walk = async (at: string): Promise<string | null> => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      const path = join(at, entry.name)
      if (entry.isSymbolicLink()) {
        const target = resolve(dirname(path), await readlink(path))
        const leads = await realpath(path).catch(() => target)
        if (!inside(target) || !inside(leads)) return relative(root, path)
      } else if (entry.isDirectory()) {
        const found = await walk(path)
        if (found) return found
      }
    }
    return null
  }
  return walk(root)
}

/** Refuses to install a package with a link that leads outside it (`escapingLink`). */
export const assertSelfContained = async (directory: string): Promise<void> => {
  const link = await escapingLink(directory)
  if (link) {
    throw new InstallError(
      `${link} is a link that leads outside the plugin, so nothing was installed. ` +
        'A plugin ships its own files; copy what it needs into the package.',
    )
  }
}

const parseManifestBytes = (bytes: Buffer, directory: string, source: PluginSource): PluginPackage => {
  const path = join(directory, MANIFEST_FILENAME)
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    throw new ManifestError(path, `is not valid JSON — ${String(error)}`)
  }
  return parseManifest(parsed, { path, directory, source })
}

const readManifestAt = async (
  directory: string,
  source: PluginSource,
): Promise<PluginPackage> => parseManifestBytes(await readManifestBytes(directory), directory, source)

/** A package read for the consent dialog, with the digest of the manifest bytes shown. */
export interface InspectedPackage extends PluginPackage {
  readonly manifestDigest: string
  /**
   * Whether `directory` is a copy fetched for this inspection (an npm
   * package), which an install removes afterwards. Never true of a folder the
   * person named: that is their source, and it is never deleted.
   */
  readonly fetched: boolean
  /** The digest of the whole package (`package-digest.ts`), for one fetched or held to a digest. */
  readonly packageDigest?: string
}

const inspectAt = async (directory: string, source: PluginSource, fetched: boolean): Promise<InspectedPackage> => {
  const bytes = await readManifestBytes(directory)
  return { ...parseManifestBytes(bytes, directory, source), manifestDigest: manifestDigest(bytes), fetched }
}

/**
 * Reads a plugin's manifest without installing or running anything.
 *
 * This is what the consent dialog is built from: the user sees what a plugin
 * asks for before any of its code is imported.
 */
export const inspect = async (specifier: string, expect: InspectExpectation = {}): Promise<InspectedPackage> => {
  const inspected = await inspectSource(specifier, expect.gitCommit)
  // The review records the package, including a local folder a project can pin.
  // A package named by the index must already match the digest the index lists.
  try {
    const digest = await packageDigest(inspected.directory)
    if (expect.packageDigest !== undefined && digest !== expect.packageDigest) {
      throw differentPackage(inspected.manifest.id, expect.fromIndex !== false)
    }
    return { ...inspected, packageDigest: digest }
  } catch (error) {
    if (inspected.fetched) await rm(inspected.directory, { recursive: true, force: true })
    throw error
  }
}

/**
 * What an inspection is held to: `packageDigest`, the digest the index lists
 * for the package or, with `fromIndex` false, the one the person was shown.
 */
export interface InspectExpectation {
  /** The commit shown in the review, when reading the package again for install. */
  readonly gitCommit?: string
  readonly packageDigest?: string
  readonly fromIndex?: boolean
}

const differentPackage = (id: string, fromIndex: boolean): InstallError =>
  new InstallError(fromIndex
    ? `The package fetched for ${id} is not the one the index lists: its digest differs, so nothing was installed.`
    : `The package fetched for ${id} is not the one you were shown: it changed since, so nothing was installed. Read it again before installing.`)

const inspectSource = async (specifier: string, gitCommit?: string): Promise<InspectedPackage> => {
  if (isGitSpecifier(specifier)) return inspectGit(specifier, gitCommit)
  if (gitCommit !== undefined) throw reviewedGitSourceChanged()
  if (isLocalPath(specifier)) {
    const directory = resolve(specifier)
    return inspectAt(directory, { kind: 'local', path: directory }, false)
  }
  // An npm package has to be fetched before its manifest can be read; `npm pack`
  // downloads the tarball without running install scripts.
  const staging = join(pluginsRoot(), '.staging', sanitise(specifier))
  const packed = await fetchFromNpm(specifier, staging)
  return inspectAt(staging, { kind: 'npm', specifier, ...packed }, true)
}

/**
 * A git source is fetched by the host at one commit, into the same staging
 * folder an npm package is, and nothing in it runs (`git-source.ts`).
 */
const reviewedGitSourceChanged = (): InstallError =>
  new InstallError('The source no longer names the commit you reviewed. Read it again before installing.')

const inspectGit = async (specifier: string, gitCommit?: string): Promise<InspectedPackage> => {
  let wanted
  try {
    wanted = parseGitSpecifier(specifier)
  } catch (error) {
    throw new InstallError((error as Error).message)
  }
  if (gitCommit !== undefined && (!isFullCommit(gitCommit) || (isFullCommit(wanted.ref) && wanted.ref !== gitCommit))) {
    throw reviewedGitSourceChanged()
  }
  // Its own folder each time: two dialogs reading the same source never share one.
  const staging = join(pluginsRoot(), '.staging', `git-${randomUUID()}`)
  await mkdir(dirname(staging), { recursive: true })
  try {
    const { commit } = await fetchGitSource({ ...wanted, ...(gitCommit !== undefined ? { reviewedCommit: gitCommit } : {}) }, staging)
    return await inspectAt(staging, { kind: 'git', url: wanted.url, ref: wanted.ref, commit, ...(wanted.directory ? { directory: wanted.directory } : {}) }, true)
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    if (error instanceof InstallError || error instanceof ManifestError) throw error
    if (gitCommit !== undefined && error instanceof GitSourceError) throw new InstallError(redactCredentials(error.message))
    throw new InstallError(redactCredentials(`Could not fetch ${specifier}: ${(error as Error).message}`))
  }
}

const isLocalPath = (specifier: string): boolean =>
  specifier.startsWith('.') || specifier.startsWith('/') || isAbsolute(specifier)

export const sanitise = (value: string): string =>
  redactCredentials(stripQuery(value)).replace(/[^a-zA-Z0-9._-]/g, '_')

const stripQuery = (value: string): string => {
  try {
    const parsed = new URL(value)
    if (parsed.search) {
      parsed.search = ''
      return parsed.toString()
    }
  } catch {
    if (value.includes('://')) {
      return value.replace(/\?[^#]*/, '')
    }
  }
  return value
}

/**
 * Redacts credentials from a package specifier or error text so secrets
 * embedded in URLs (e.g. `git+https://token@host/repo.git` or `?token=...`)
 * do not leak into error messages, logs, or transcripts.
 */
export const redactCredentials = (text: string): string =>
  text
    .replace(/:\/\/[^/@?#\s:]*(?::[^/@?#\s]*)?@/g, '://[redacted]@')
    .replace(/(^|[\s"'])[^/@:\s]+(?::[^/@\s]*)?@([^/:\s]+):/g, '$1[redacted]@$2:')
    .replace(/([?&](?:password|passwd|pwd|pass|secret|token|access_token|id_token|refresh_token|auth|authorization|apikey|api_key|key|sig|signature)=)[^&#\s]+/gi, '$1[redacted]')
    .replace(/(^|[^a-zA-Z0-9])(sk|ghp|gho|ghu|ghs|ghr|xoxb|xoxp|github_pat)[-_][A-Za-z0-9_-]{8,}\b/g, '$1[redacted]')
    .replace(/\b(?:sk-ant-oat0[12]-|oat02-)[A-Za-z0-9_-]{20,}\b/g, '[redacted]')

/**
 * Fetches an npm package into a directory.
 *
 * `npm pack` then extract, rather than `npm install`: pack does not execute the
 * package's install scripts, so nothing from the registry runs before the user
 * has seen what it is asking for.
 */
const fetchFromNpm = async (specifier: string, target: string): Promise<{ readonly version?: string; readonly integrity?: string }> => {
  await rm(target, { recursive: true, force: true })
  await mkdir(target, { recursive: true })
  try {
    const { stdout } = await run('npm', ['pack', specifier, '--json', '--silent', '--pack-destination', target], {
      timeout: 120_000,
    })
    const { tarball, version, integrity } = npmPackResult(stdout)
    if (!tarball) throw new InstallError(redactCredentials(`npm pack produced nothing for ${specifier}`))
    await run('tar', ['-xzf', join(target, tarball), '-C', target, '--strip-components', '1'], {
      timeout: 120_000,
    })
    await rm(join(target, tarball), { force: true })
    return { ...(version ? { version } : {}), ...(integrity ? { integrity } : {}) }
  } catch (error) {
    if (error instanceof InstallError) throw error
    throw new InstallError(redactCredentials(`Could not fetch ${specifier} from npm: ${String(error)}`))
  }
}

/**
 * What `npm pack --json` says it made: the tarball's file name, and the version and integrity of the package in it.
 * An npm that prints only the file name — one too old for `--json` — gives that and nothing else.
 */
export const npmPackResult = (stdout: string): { readonly tarball?: string; readonly version?: string; readonly integrity?: string } => {
  const text = stdout.trim()
  try {
    const parsed: unknown = JSON.parse(text)
    const first: unknown = Array.isArray(parsed) ? parsed[0] : undefined
    if (typeof first === 'object' && first !== null) {
      const entry = first as { filename?: unknown; version?: unknown; integrity?: unknown }
      const word = (value: unknown): string | undefined => typeof value === 'string' && value.trim() !== '' ? value : undefined
      const tarball = word(entry.filename)
      return {
        // A scoped package's file is named without its @ or slash: `@acme/sample` packs to `acme-sample-1.2.0.tgz`,
        // which some npm versions still report by the package's own name. Only a file name is ever taken.
        ...(tarball ? { tarball: basename(tarball.replace(/^@([^/]+)\//, '$1-')) } : {}),
        ...(word(entry.version) ? { version: word(entry.version)! } : {}),
        ...(word(entry.integrity) ? { integrity: word(entry.integrity)! } : {}),
      }
    }
  } catch {
    // Not JSON: an older npm, which prints the file name on the last line.
  }
  const last = text.split('\n').pop()?.trim()
  return last ? { tarball: last } : {}
}

export interface InstalledPlugin {
  readonly id: string
  readonly directory: string
  readonly source: PluginSource
  /** Why its manifest does not read, when it does not; the id is then its directory's name. */
  readonly problem?: string
}

/**
 * Installs a plugin into HarnessDesk's own plugin directory.
 *
 * Returns without loading it: installation and activation are separate so a
 * plugin can be installed, reviewed, and only then enabled.
 */
/** Where the installed copy remembers what it was installed from. */
const SOURCE_FILENAME = '.harnessdesk-source.json'

export const install = async (specifier: string, reviewed?: string, options: InstallOptions = {}): Promise<InstalledPlugin> => {
  if (reviewed !== undefined && isGitSpecifier(specifier) && options.gitCommit === undefined) {
    throw new InstallError('Read this git source again before installing so the reviewed commit can be used.')
  }
  const inspected = await inspect(specifier, {
    ...(options.gitCommit !== undefined ? { gitCommit: options.gitCommit } : {}),
    ...(options.packageDigest !== undefined ? { packageDigest: options.packageDigest, fromIndex: options.index !== undefined } : {}),
  })
  const id = inspected.manifest.id
  const target = join(pluginsRoot(), id)

  try {
    if (resolve(inspected.directory) === resolve(target)) {
      throw new InstallError(
        `${id} is already the installed copy. Install from the ` +
          'directory you develop in, and "Update from source" will work from then on.',
      )
    }
    // `reviewed` is the digest of the manifest the person was shown. The
    // source is read again here, and can have changed since: a local folder
    // is edited, an npm tag moves. What they agreed to is what gets installed,
    // or nothing is.
    const changed = (): InstallError => new InstallError(
      `The manifest of ${id} changed after it was shown to you, so nothing was installed. ` +
        'Read it again before installing.',
    )
    if (reviewed !== undefined && inspected.manifestDigest !== reviewed) throw changed()
    if (options.source && !isDeepStrictEqual(inspected.manifest.source, options.source)) throw differentPackage(id, false)

    // Copied beside the target and checked there, then moved into place: the
    // installed copy is the checked one, and a refused install leaves the
    // version already installed as it was.
    const incoming = join(pluginsRoot(), '.staging', `${id}.install-${randomUUID()}`)
    await mkdir(join(pluginsRoot(), '.staging'), { recursive: true })
    try {
      // `verbatimSymlinks`: a link is copied as written. Without it a link
      // inside the package is rewritten to point back into the source. A
      // folder named by a link is copied from where it really is: copied
      // as written, the link itself would be installed in place of a copy.
      await cp(inspected.fetched ? inspected.directory : await realpath(inspected.directory), incoming, { recursive: true, verbatimSymlinks: true })
      await assertSelfContained(incoming)
      if (reviewed !== undefined && manifestDigest(await readManifestBytes(incoming)) !== reviewed) throw changed()
      // The installed copy remembers its origin, so "Update from source" can
      // reinstall from where the developer actually edits — the copied
      // manifest's own idea of its source is this directory, which is useless.
      await writeFile(
        join(incoming, SOURCE_FILENAME),
        JSON.stringify(await sourceRecord(inspected.manifest.source ?? { kind: 'local', path: resolve(specifier) }, inspected.directory)),
      )
      await recordInstall(id, incoming, options)
      await swapIntoPlace(id, incoming, options.fs)
    } catch (error) {
      await rm(incoming, { recursive: true, force: true })
      throw error
    }
  } finally {
    // The npm staging copy has served its purpose, installed or not. Only a
    // copy this install fetched: a local folder is the person's own source,
    // whatever its path happens to contain.
    if (inspected.fetched) {
      await removeLeft(inspected.directory)
    }
  }

  return {
    id,
    directory: target,
    source: inspected.manifest.source ?? { kind: 'local', path: target },
  }
}

// ------------------------------------------------------------- update and rollback

/** What an install is held to beyond the manifest, and what it records. */
export interface InstallOptions {
  /** The git commit shown in the review; the original ref is kept for update checks. */
  readonly gitCommit?: string
  /** The digest the index lists, or the one the person was shown: the copy installed must have it. */
  readonly packageDigest?: string
  /** The address of the index the package came from, recorded so its update check reads that index. */
  readonly index?: string
  /** The source as it was read for the review, an npm package's version and integrity with it: a lasting yes to a step is for that one. */
  readonly source?: PluginSource
  /** The renames that move copies into place; a test passes one that fails part way. */
  readonly fs?: SwapFs
}

/** Beside the source record, the install's own: the package's digest and the index it came from. */
const INSTALL_FILENAME = '.harnessdesk-install.json'

/** Where the copy an update replaced is kept, for one rollback. */
export const previousCopy = (id: string, root: string = pluginsRoot()): string => join(root, '.previous', id)

/**
 * The copy of `id` in the plugins directory, listed or not: the installed one,
 * or the one an update set aside before it was cut short. Null when neither is
 * there; a directory that cannot be read is no answer, and throws.
 */
export const copyOnDisk = async (id: string, root: string = pluginsRoot()): Promise<string | null> => {
  for (const path of [join(root, id), previousCopy(id, root)]) {
    const there = await lstat(path).then(() => true, (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    })
    if (there) return path
  }
  return null
}

export interface SwapFs {
  readonly rename: (from: string, to: string) => Promise<void>
}
const LIVE_FS: SwapFs = { rename }

const exists = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false)

/**
 * Deletes what is already out of its place. The install or uninstall is done
 * by then: a file that will not go stays, and does not make it a failure.
 */
const removeLeft = (path: string): Promise<void> => rm(path, { recursive: true, force: true }).catch(() => undefined)

const recordInstall = async (id: string, incoming: string, options: InstallOptions): Promise<void> => {
  const digest = await packageDigest(incoming)
  if (options.packageDigest !== undefined && digest !== options.packageDigest) throw differentPackage(id, options.index !== undefined)
  await writeFile(join(incoming, INSTALL_FILENAME), JSON.stringify({ digest, ...(options.index ? { index: options.index } : {}) }))
}

/**
 * Moves a checked copy into place and keeps the one it replaces. Each step is
 * a rename inside the plugins directory, and a step that fails puts back what
 * the steps before it moved, so a failed update leaves the installed copy and
 * the kept one exactly as they were.
 */
const swapIntoPlace = async (id: string, incoming: string, fs: SwapFs = LIVE_FS): Promise<void> => {
  const root = pluginsRoot()
  const target = join(root, id)
  const kept = previousCopy(id, root)
  const aside = join(root, '.staging', `${id}.previous-${randomUUID()}`)
  const hadTarget = await exists(target)
  const hadKept = hadTarget && await exists(kept)
  if (hadTarget) await mkdir(dirname(kept), { recursive: true })
  const undo = async (error: unknown, steps: readonly (() => Promise<void>)[]): Promise<never> => {
    try {
      for (const step of steps) await step()
    } catch (undoError) {
      throw new InstallError(
        `${error instanceof Error ? error.message : String(error)}. The copy installed before could not be put back ` +
          `(${undoError instanceof Error ? undoError.message : String(undoError)}); it is in ${kept}.`,
      )
    }
    throw error
  }
  if (hadKept) await fs.rename(kept, aside)
  if (hadTarget) {
    try {
      await fs.rename(target, kept)
    } catch (error) {
      await undo(error, hadKept ? [() => fs.rename(aside, kept)] : [])
    }
  }
  try {
    await fs.rename(incoming, target)
  } catch (error) {
    await undo(error, [
      ...(hadTarget ? [() => fs.rename(kept, target)] : []),
      ...(hadKept ? [() => fs.rename(aside, kept)] : []),
    ])
  }
  if (hadKept) await removeLeft(aside)
}

/**
 * Puts back the copy the last update replaced, which must still have the
 * manifest `expect` names — the one the person agreed to for it — and keeps
 * the copy it replaces in its place, so a second rollback undoes the first.
 */
export const rollback = async (id: string, expect: string, fs: SwapFs = LIVE_FS): Promise<{ readonly manifestDigest: string }> => {
  if (!isPluginId(id)) throw new InstallError(`"${id}" is not a plugin id`)
  const root = pluginsRoot()
  const target = join(root, id)
  const kept = previousCopy(id, root)
  if (!(await exists(kept))) throw new InstallError(`There is no earlier copy of ${id} to go back to.`)
  const digest = manifestDigest(await readManifestBytes(kept))
  if (digest !== expect) {
    throw new InstallError(`The earlier copy of ${id} is no longer the one you agreed to, so it was not put back.`)
  }
  await assertSelfContained(kept)
  const aside = join(root, '.staging', `${id}.rollback-${randomUUID()}`)
  await mkdir(dirname(aside), { recursive: true })
  const hadTarget = await exists(target)
  if (hadTarget) await fs.rename(target, aside)
  try {
    await fs.rename(kept, target)
  } catch (error) {
    if (hadTarget) await fs.rename(aside, target)
    throw error
  }
  if (hadTarget) {
    // The copy replaced is kept, so a second rollback undoes this one. Where
    // it cannot be kept, both copies go back where they were and the
    // rollback fails, rather than losing the newer copy.
    try {
      await fs.rename(aside, kept)
    } catch (error) {
      await fs.rename(target, kept)
      await fs.rename(aside, target)
      throw error
    }
  }
  return { manifestDigest: digest }
}

/**
 * What an installed plugin's install recorded, for its row: the package's
 * digest, whether it came from the index, and the version of the copy kept
 * for rollback. A plugin installed before these were recorded has none.
 */
export const readInstallRecord = async (id: string, root: string = pluginsRoot()): Promise<PluginInstallRecord> => {
  const directory = join(root, id)
  const own = await readJson(join(directory, INSTALL_FILENAME))
  const kept = previousCopy(id, root)
  let previous: PluginInstallRecord['previous']
  if (await exists(join(kept, MANIFEST_FILENAME))) {
    const manifest = await readJson(join(kept, MANIFEST_FILENAME))
    const source = await recordedSource(kept)
    previous = {
      ...(typeof manifest?.['version'] === 'string' ? { version: manifest['version'] } : {}),
      ...(source.kind === 'git' ? { commit: source.commit } : {}),
    }
  }
  return {
    ...(typeof own?.['digest'] === 'string' && isPackageDigest(own['digest']) ? { digest: own['digest'] } : {}),
    ...(previous ? { previous } : {}),
    ...(typeof own?.['index'] === 'string' ? { fromIndex: true } : {}),
  }
}

/** The index an installed plugin came from, for its update check; undefined when it came from elsewhere. */
export const recordedIndex = async (id: string, root: string = pluginsRoot()): Promise<string | undefined> => {
  const own = await readJson(join(root, id, INSTALL_FILENAME))
  return typeof own?.['index'] === 'string' ? own['index'] : undefined
}

const readJson = async (path: string): Promise<Record<string, unknown> | null> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

/**
 * The installed copy of `id`, for the update dialog to compare a new package
 * with: its manifest and bytes when they match consent, plus the version and
 * source for checking for updates. Null when nothing is installed under that id.
 */
export const readInstalledForReview = async (id: string, root: string = pluginsRoot()): Promise<{
  readonly manifest: PluginPackage['manifest'] | null
  readonly bytes: Uint8Array | null
  readonly version?: string
  readonly source: PluginSource
} | null> => {
  if (!isPluginId(id)) return null
  const directory = join(root, id)
  if (!(await exists(directory))) return null
  const source = await recordedSource(directory)
  const bytes = await readFile(join(directory, MANIFEST_FILENAME)).catch(() => null)
  let manifest: PluginPackage['manifest'] | null = null
  if (bytes) {
    try {
      manifest = parseManifestBytes(bytes, directory, source).manifest
    } catch {
      manifest = null
    }
  }
  const version = manifest?.version
  const consent = new ConsentRecord(consentPath(root))
  const agreed = manifest !== null && bytes !== null && await consent.matches(id, bytes).catch(() => false)
  return { manifest: agreed ? manifest : null, bytes: agreed ? bytes : null, source, ...(version ? { version } : {}) }
}

/**
 * Removes the installed copy and the one kept for a rollback, that one first,
 * and the installed one by a rename: cut short anywhere, the plugin is still
 * there whole or not there at all, never only as the copy kept. What an
 * interrupted update leaves is told from it by that (`copyOnDisk`).
 */
export const uninstall = async (id: string, fs: SwapFs = LIVE_FS): Promise<void> => {
  const root = pluginsRoot()
  const target = resolve(join(root, id))
  /* Two ways an id takes more than the plugin it names, and the old guard —
     a bare `startsWith` with no separator between the two — admitted both.
     An id of "", "." or "demo/.." resolves to the plugins directory itself,
     and `rm` with `recursive` on that removes every installed plugin; an id
     of "../plugins-backup/x" lands beside it, which is a prefix of the root
     as a string and outside it as a path. */
  if (target === resolve(root)) {
    throw new InstallError(
      `Refusing to remove ${target}: that is the plugins directory itself, not an installed plugin`,
    )
  }
  if (!pathWithin(root, target)) {
    throw new InstallError(`Refusing to remove ${target}: outside the plugins directory`)
  }
  /* Containment is necessary and not sufficient: `sample/../other` stays inside
     the plugins root and still removes a plugin the caller did not name. An id
     is a single directory name — the manifest has always said so — so the
     traversal is refused on that ground. */
  if (!isPluginId(id)) {
    throw new InstallError(`Refusing to remove ${target}: "${id}" is not a plugin id`)
  }
  const moved: string[] = []
  try {
    for (const copy of [previousCopy(id, root), target]) {
      if (!(await exists(copy))) continue
      const removed = join(root, '.staging', `${id}.removed-${randomUUID()}`)
      await mkdir(dirname(removed), { recursive: true })
      await fs.rename(copy, removed)
      moved.push(removed)
    }
  } finally {
    for (const removed of moved) await removeLeft(removed)
  }
}

/**
 * Imports an installed plugin and pairs it with its manifest.
 *
 * The manifest governs, not the module: a plugin cannot widen its own
 * permissions by exporting a different manifest than the one on disk.
 */
export const loadInstalled = async (directory: string): Promise<HarnessPlugin> => {
  const info = await stat(directory).catch(() => null)
  if (!info?.isDirectory()) throw new InstallError(`${directory} is not an installed plugin`)

  const pkg = await readManifestAt(directory, await recordedSource(directory))
  const entry = resolve(directory, pkg.entry)
  if (!pathWithin(directory, entry)) {
    throw new InstallError(`${pkg.manifest.id} points outside its own directory`)
  }

  // Cache-busted: Node caches ES modules by URL, so a reinstalled plugin
  // would otherwise keep running its previous code — the exact opposite of
  // what "Update from source" promises a developer mid-edit.
  const module = (await import(`${pathToFileURL(entry).href}?v=${Date.now()}`)) as {
    default?: unknown
    plugin?: unknown
  }
  let plugin = module.plugin ?? module.default
  if (!plugin) {
    throw new InstallError(
      `${pkg.manifest.id} exports neither \`plugin\` nor a default export from ${pkg.entry}`,
    )
  }
  // Forgiveness over a trap: authors copying the in-repo built-in shape
  // export the whole { manifest, plugin } pair. The intent is unambiguous —
  // unwrap it, and let the manifest file stay the manifest.
  const wrapped = plugin as { plugin?: unknown; manifest?: unknown; apply?: unknown }
  if (wrapped.plugin && wrapped.manifest && !wrapped.apply) {
    plugin = wrapped.plugin
  }

  return { manifest: pkg.manifest, plugin }
}

/**
 * One of the two origins an install records, whole: a record of the right kind
 * with nothing in it is not one (review, round 1). A plugin in the plugins
 * directory was installed, so `builtin` is not one either: a record saying so
 * made it look built in, with its Uninstall hidden (review, round 2).
 */
const isPluginSource = (value: unknown): value is PluginSource => {
  if (typeof value !== 'object' || value === null) return false
  const source = value as { kind?: unknown; path?: unknown; specifier?: unknown }
  // A path or a specifier of spaces names nothing, as an empty one doesn't (#172).
  if (source.kind === 'local') return typeof source.path === 'string' && source.path.trim() !== ''
  if (source.kind === 'npm') return typeof source.specifier === 'string' && source.specifier.trim() !== ''
  if (source.kind === 'git') {
    const git = value as { url?: unknown; ref?: unknown; commit?: unknown; directory?: unknown }
    return typeof git.url === 'string' && git.url.trim() !== '' && typeof git.ref === 'string' && git.ref.trim() !== '' &&
      typeof git.commit === 'string' && isFullCommit(git.commit) && (git.directory === undefined || typeof git.directory === 'string')
  }
  return false
}

/** A recorded origin with only the fields it may carry: an npm record's version and integrity are kept when they are words. */
const cleanSource = (source: PluginSource): PluginSource => {
  if (source.kind === 'git') {
    const { url, ref, commit, directory } = source
    return { kind: 'git', url, ref, commit, ...(directory ? { directory } : {}) }
  }
  // A folder's real path is the reload door's to read (`installedFrom`), not part of the origin a page shows.
  if (source.kind === 'local') return { kind: 'local', path: source.path }
  if (source.kind !== 'npm') return source
  const { specifier, version, integrity } = source as { specifier: string; version?: unknown; integrity?: unknown }
  return {
    kind: 'npm', specifier,
    ...(typeof version === 'string' && version.trim() !== '' ? { version } : {}),
    ...(typeof integrity === 'string' && integrity.trim() !== '' ? { integrity } : {}),
  }
}

/**
 * Where an installed copy came from, as `install()` wrote it down. One
 * installed before origins were recorded, or whose record is not one, knows
 * only itself.
 */
export const recordedSource = async (directory: string): Promise<PluginSource> => {
  try {
    const recorded: unknown = JSON.parse(await readFile(join(directory, SOURCE_FILENAME), 'utf8'))
    if (isPluginSource(recorded)) return cleanSource(recorded)
  } catch {
    // Installed before origins were recorded.
  }
  return { kind: 'local', path: directory }
}

/**
 * What an install writes down about where it came from. A folder also keeps
 * its real path, as it was at install: the reload door (`installedFrom`)
 * reaches only the folder the person named then, and a link placed on that
 * path since cannot send it to another.
 */
const sourceRecord = async (source: PluginSource, directory: string): Promise<PluginSource | (PluginSource & { readonly real: string })> =>
  source.kind === 'local' ? { kind: 'local', path: source.path, real: await realpath(directory) } : source

/**
 * The folder an installed copy was installed from, by path: where it was
 * named and its real path then, or null for a copy installed from npm, or
 * from nothing this desk recorded. A copy installed before real paths were
 * recorded has only the path, and its `real` is null.
 */
export const installedFrom = async (directory: string): Promise<{ readonly path: string; readonly real: string | null } | null> => {
  let recorded: unknown
  try {
    recorded = JSON.parse(await readFile(join(directory, SOURCE_FILENAME), 'utf8'))
  } catch {
    return null
  }
  if (!isPluginSource(recorded) || recorded.kind !== 'local') return null
  const real = (recorded as { real?: unknown }).real
  return { path: recorded.path, real: typeof real === 'string' && isAbsolute(real) ? real : null }
}

/** Left out of a reload's copy and its fingerprint: history, which the plugin never runs and which can be large. */
const NOT_RELOADED = '.git'

/**
 * A plugin folder's state, without reading a file's contents: each entry's
 * path, kind, size, change time to the nanosecond and inode, and where a link
 * points. Two equal fingerprints taken around a copy say nothing was written
 * while it was made. `plugin dev` takes one before and after its check and
 * hands it to the desk, which holds its copy to it, so what loads is what
 * was checked, never half of a file still being written.
 */
export const folderFingerprint = async (directory: string): Promise<string> => {
  const hash = createHash('sha256')
  const walk = async (at: string, prefix: string): Promise<void> => {
    const entries = (await readdir(at, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      if (prefix === '' && entry.name === NOT_RELOADED) continue
      const path = join(at, entry.name)
      const name = prefix + entry.name
      const info = await lstat(path, { bigint: true })
      const kind = info.isSymbolicLink() ? 'l' : info.isDirectory() ? 'd' : info.isFile() ? 'f' : 'o'
      hash.update(`${kind}\0${name}\0${info.size}\0${info.mtimeNs}\0${info.ino}\0`)
      if (kind === 'l') hash.update(`${await readlink(path)}\0`)
      if (kind === 'd') await walk(path, `${name}/`)
    }
  }
  await walk(directory, '')
  return hash.digest('hex')
}

/** Why a reload copied nothing: the folder was written to after it was checked, or while it was copied. */
export class FolderMovedError extends Error {
  constructor() {
    super('The folder changed after it was checked, so nothing was loaded. It is checked again.')
    this.name = 'FolderMovedError'
  }
}

/** A plugin's next copy, made and checked beside the installed one; `commit` moves it into place. */
export interface StagedReload {
  /** Replaces the installed copy with this one. A copy that cannot be moved in leaves the installed one as it was. */
  readonly commit: () => Promise<void>
  /** Removes the staged copy, when it is not used. */
  readonly discard: () => Promise<void>
}

/**
 * Copies a plugin installed from a folder again, from that folder, for the
 * reload door. Nothing it copies runs, and the installed copy is not touched
 * until `commit`, so a refused copy leaves the running plugin as it was.
 *
 * `agreed` is the digest of the manifest the person agreed to: a copy whose
 * manifest is any other is refused. `fingerprint` is `folderFingerprint` as
 * the caller took it when it checked the folder: the folder must be in that
 * state before the copy and still be in it after, or `FolderMovedError`.
 * The copy leaves out the folder's `.git`, and is held to the same rules as
 * an install: no link that leads outside it.
 */
export const stageReload = async (
  root: string,
  id: string,
  from: { readonly path: string; readonly real: string },
  agreed: string,
  fingerprint: string,
): Promise<StagedReload> => {
  if (!isPluginId(id)) throw new InstallError(`"${id}" is not a plugin id`)
  if ((await folderFingerprint(from.real)) !== fingerprint) throw new FolderMovedError()
  const staging = join(root, '.staging')
  const incoming = join(staging, `${id}.reload-${randomUUID()}`)
  await mkdir(staging, { recursive: true })
  const discard = () => rm(incoming, { recursive: true, force: true })
  try {
    await cp(from.real, incoming, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (source) => !(dirname(source) === from.real && basename(source) === NOT_RELOADED),
    })
    if ((await folderFingerprint(from.real)) !== fingerprint) throw new FolderMovedError()
    await assertSelfContained(incoming)
    const bytes = await readManifestBytes(incoming)
    if (manifestDigest(bytes) !== agreed) {
      throw new InstallError(`The manifest of ${id} is not the one you agreed to, so nothing was loaded.`)
    }
    const copied = parseManifestBytes(bytes, incoming, { kind: 'local', path: from.path })
    if (copied.manifest.id !== id) throw new InstallError(`The folder holds ${JSON.stringify(copied.manifest.id)}, not ${JSON.stringify(id)}.`)
    await writeFile(join(incoming, SOURCE_FILENAME), JSON.stringify({ kind: 'local', path: from.path, real: from.real }))
    await recordInstall(id, incoming, {})
  } catch (error) {
    await discard()
    throw error
  }
  const target = join(root, id)
  return {
    discard,
    commit: async () => {
      // Moved aside first and put back if the new copy cannot go in, so a
      // failure here leaves a copy installed, never none.
      const aside = join(staging, `${id}.previous-${randomUUID()}`)
      const had = await rename(target, aside).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false
        throw error
      })
      try {
        await rename(incoming, target)
      } catch (error) {
        if (had) await rename(aside, target)
        throw error
      }
      if (had) await removeLeft(aside)
    },
  }
}

/**
 * An installed plugin's manifest, read from its directory without importing
 * anything. The host reads it here, never from what the plugin's process
 * reports, so that the permissions it holds a plugin to are the ones on disk.
 */
export const readInstalledManifest = async (directory: string): Promise<InstalledManifest> => {
  // Read once: the bytes the consent record is checked against are the bytes
  // the permissions are parsed from, so nothing can change in between.
  const bytes = await readManifestBytes(directory)
  return { package: parseManifestBytes(bytes, directory, await recordedSource(directory)), bytes }
}

/**
 * The name and screen an installed plugin's manifest declares, when the
 * manifest as a whole is refused; null when it declares none, or cannot be
 * read at all. See `declaredScreen`.
 */
export const readDeclaredScreen = async (
  directory: string,
  id: string,
): Promise<{ readonly name: string; readonly app: PluginAppManifest } | null> => {
  try {
    return declaredScreen(JSON.parse((await readManifestBytes(directory)).toString('utf8')), id, join(directory, MANIFEST_FILENAME))
  } catch {
    return null
  }
}

/** An installed plugin's manifest, parsed, with the exact bytes it was parsed from. */
export interface InstalledManifest {
  readonly package: PluginPackage
  readonly bytes: Uint8Array
}

/** Every plugin currently installed, whether or not it loads. */
export const listInstalled = async (root: string = pluginsRoot()): Promise<InstalledPlugin[]> => {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  const out: InstalledPlugin[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const directory = join(root, entry.name)
    // The origin the install wrote down, as loading reads it: the copy's
    // own directory called every plugin a local one (#45).
    const source = await recordedSource(directory)
    try {
      const pkg = await readManifestAt(directory, source)
      out.push({ id: pkg.manifest.id, directory, source: pkg.manifest.source ?? source })
    } catch (error) {
      // A plugin whose manifest no longer reads is still installed: one made
      // for another plugin API, or one edited by hand since. It stays listed
      // with the reason, so the person sees why it did not start and can
      // remove it, rather than finding it gone with nothing to say why. Only
      // what an install left is listed: a directory named as an install names
      // it, holding a manifest or the record of where it came from. Anything
      // else in here was not put here by an install, and offering Uninstall
      // for it would offer to delete the person's own folder.
      if (!isPluginId(entry.name)) continue
      const leftByInstall = await Promise.any([MANIFEST_FILENAME, SOURCE_FILENAME].map((name) => stat(join(directory, name))))
        .then(() => true, () => false)
      if (!leftByInstall) continue
      out.push({ id: entry.name, directory, source, problem: error instanceof Error ? error.message : String(error) })
    }
  }
  return out
}
