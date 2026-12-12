import { randomUUID } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { cp, mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import { shortPath } from '@harnessdesk/protocol'
import type {
  LibraryIntent,
  LibrarySkillOrigin,
  LibraryKind,
  LibraryOpResult,
  LibraryPlan,
  LibraryPlannedOp,
  RuntimeId,
} from '@harnessdesk/protocol'

import { parseGithubSource } from './github-source.js'
import { isSafePathSegment, isSafeSkillRelativePath, validSkillName } from './skill-paths.js'
export { isSafePathSegment, isSafeSkillRelativePath, validSkillName } from './skill-paths.js'
import { classifySkillFiles } from './skill-risk.js'
import { bundleDigest, digestOf } from './digest.js'
import { unifiedDiff } from './diff.js'
import {
  insideReadOnlyRoot,
  insideRoots,
  expand,
  knownRoots,
  LOCATIONS,
  locate,
  mcpWriteTarget,
  skillWriteRoot,
} from './locations.js'
import { LibraryManifest } from './manifest.js'
import {
  applyMcpEdit,
  canHostMcp,
  canonicalMcp,
  decodeMcpEntry,
  decodeRawMcpEntry,
  dialectFor,
  encodeJsonEntry,
  encodeTomlBlock,
  readRawMcpEntry,
  type McpDialect,
  type McpServerSpec,
} from './mcp.js'

/**
 * The write path: plan, then apply — never one call that does both.
 *
 * `planLibrary` turns intents into concrete operations and touches nothing.
 * Every operation carries the exact content it would write, a unified diff
 * of the change, and a digest of the target as the plan found it.
 *
 * `applyLibrary` takes those operations back and performs them one at a
 * time, each with its own result — one failure never aborts the rest. It
 * trusts nothing the plan says about safety: the target must sit inside a
 * directory the location table knows, must not sit in a root an agent
 * ships read-only, and must still digest to what the plan saw. The plan
 * crossed a socket; the checks did not.
 *
 * The overwrite rule both halves enforce: a copy the manifest vouches for
 * (path and digest both match) is ours to update or remove. Anything else
 * is replaced only by an operation that says `replace` and carries
 * `backup: true` — and installs never produce one; only the explicit
 * resolve and remove flows do.
 */

export interface WriteAgent {
  readonly id: RuntimeId
  readonly brand: string
}

export interface WriteContext {
  /** Where the manifest and backups live — the host's own state directory. */
  readonly libraryDir: string
  readonly home?: string
  readonly cwd?: string
}

/** Caps on what an install will carry: past these, a bundle is a project. */
export const MAX_BUNDLE_FILES = 200
export const MAX_BUNDLE_BYTES = 20 * 1024 * 1024


interface Definition {
  /** The bundle directory or the flat file itself. */
  readonly container: string
  readonly flat: boolean
  readonly text: string
}

/** Never wait for a special file or allocate from a file's untrusted size. */
const readSkillFile = (path: string, limit: number, budget?: { remaining: number }): { bytes: Buffer; mode: number } => {
  const before = lstatSync(path)
  if (budget && before.size > budget.remaining) throw new Error('The digest read budget is exhausted.')
  if (!before.isFile()) throw new Error(`${basename(path)} is not a regular file, so this bundle was not read.`)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error(`${basename(path)} was replaced while this bundle was being read.`)
    }
    const chunks: Buffer[] = []
    const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, limit + 1))
    let bytes = 0
    for (;;) {
      if (budget?.remaining === 0) {
        if (fstatSync(fd).size !== bytes) throw new Error('The digest read budget is exhausted.')
        break
      }
      const count = readSync(fd, buffer, 0, Math.min(buffer.length, limit - bytes + 1, budget?.remaining ?? Infinity), bytes)
      if (budget) budget.remaining -= count
      if (count === 0) break
      bytes += count
      if (bytes > limit) throw new Error('The bundle holds more than 20 MB — too large to carry as a skill.')
      chunks.push(Buffer.from(buffer.subarray(0, count)))
    }
    return { bytes: Buffer.concat(chunks, bytes), mode: opened.mode }
  } finally {
    closeSync(fd)
  }
}

/** Read a copy's definition wherever its spelling put it. */
const readDefinition = (path: string, budget?: { remaining: number }): Definition | null => {
  try {
    const stats = statSync(path)
    if (stats.isDirectory()) {
      const text = readSkillFile(join(path, 'SKILL.md'), MAX_BUNDLE_BYTES, budget).bytes.toString('utf8')
      return { container: path, flat: false, text }
    }
    if (stats.isFile()) {
      return { container: path, flat: true, text: readSkillFile(path, MAX_BUNDLE_BYTES, budget).bytes.toString('utf8') }
    }
  } catch (error) {
    // A missing definition is hollow; a failed read does not make its bytes disposable.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new SkillBundleReadError(path, error)
  }
  return null
}

/** Everything in a bundle beyond the definition, relative, size-capped. */
const bundleExtras = (
  root: string,
): { readonly files: readonly string[] } | { readonly refused: string } => {
  const files: string[] = []
  let bytes = 0
  const inspectionFailure = (path: string, error: unknown): string => {
    const code = (error as NodeJS.ErrnoException).code
    return `${path} could not be inspected${code ? ` (${code})` : ''}, so this bundle was not read.`
  }
  const walk = (dir: string, prefix: string): string | null => {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch (error) {
      return inspectionFailure(prefix || basename(dir), error)
    }
    for (const name of names) {
      const relative = prefix === '' ? name : `${prefix}/${name}`
      if (relative === 'SKILL.md') continue
      const path = join(dir, name)
      let stats
      try {
        // lstat, not stat: stat resolves the link and reports the target, so a
        // symlink would read as a plain file and get copied — carrying
        // `creds -> ~/.aws/credentials` out of a bundle, or looping forever on
        // a cycle. lstat sees the link itself, and the guard below drops it.
        stats = lstatSync(path)
      } catch (error) {
        return inspectionFailure(relative, error)
      }
      if (stats.isSymbolicLink()) continue
      if (stats.isDirectory()) {
        const failed = walk(path, relative)
        if (failed !== null) return failed
        continue
      }
      if (!stats.isFile()) return `${relative} is not a regular file, so this bundle was not read.`
      files.push(relative)
      bytes += stats.size
      if (files.length + 1 > MAX_BUNDLE_FILES) {
        return `The bundle holds more than ${MAX_BUNDLE_FILES} files — too large to carry as a skill.`
      }
      if (bytes > MAX_BUNDLE_BYTES) {
        return `The bundle holds more than ${Math.round(MAX_BUNDLE_BYTES / 1024 / 1024)} MB — too large to carry as a skill.`
      }
    }
    return null
  }
  const refused = walk(root, '')
  return refused !== null ? { refused } : { files: files.sort() }
}

interface SkillFile {
  readonly path: string
  readonly bytes: Buffer
  readonly mode?: number
}

/** Preview counts only the incoming files apply will actually write. */
const writableSkillFiles = (files: readonly SkillFile[], extras: readonly string[] = []): readonly SkillFile[] =>
  files.filter((file) => file.path === 'SKILL.md' ||
    (extras.includes(file.path) && isSafeSkillRelativePath(file.path)))

/** Only differences belong in an update's review, including files it drops. */
const skillFileChanges = (before: readonly SkillFile[], after: readonly SkillFile[]): NonNullable<LibraryPlannedOp['files']> => {
  const old = new Map(before.map(file => [file.path, file]))
  const next = new Map(after.map(file => [file.path, file]))
  return [...new Set([...old.keys(), ...next.keys()])].sort().flatMap(path => {
    const left = old.get(path)
    const right = next.get(path)
    if (left && right && left.bytes.equals(right.bytes) && ((left.mode ?? 0) & 0o111) === ((right.mode ?? 0) & 0o111)) return []
    const change = !right ? 'removed' : !left ? 'added' : 'changed'
    return [{ ...classifySkillFiles([right ?? left!])[0]!, change }]
  })
}

const sameSkillSource = (before: LibrarySkillOrigin | undefined, after: LibrarySkillOrigin | undefined): boolean =>
  before !== undefined && after !== undefined && before.url === after.url && before.ref === after.ref && before.path === after.path

/** Updates retain unshipped extras; the resulting union must remain readable. */
const updatedSkillBundleRefusal = (retained: readonly SkillFile[], incoming: readonly SkillFile[]): string | undefined => {
  const extras = new Map([...retained, ...incoming].filter((file) => file.path !== 'SKILL.md').map((file) => [file.path, file.bytes]))
  if (extras.size + 1 > MAX_BUNDLE_FILES) {
    return `The bundle holds more than ${MAX_BUNDLE_FILES} files — too large to carry as a skill.`
  }
  let bytes = 0
  for (const content of extras.values()) bytes += content.length
  if (bytes > MAX_BUNDLE_BYTES) return 'The bundle holds more than 20 MB — too large to carry as a skill.'
  return undefined
}

/** Snapshot the same bounded, link-skipping extras that an install carries. */
const skillFiles = (text: string, sourcePath?: string, budget?: { remaining: number }): readonly SkillFile[] => {
  const files: SkillFile[] = [{ path: 'SKILL.md', bytes: Buffer.from(text) }]
  if (sourcePath === undefined) return files
  const walked = bundleExtras(sourcePath)
  if ('refused' in walked) throw new Error(walked.refused)
  let bytes = 0
  for (const path of walked.files) {
    const full = join(sourcePath, path)
    const stats = lstatSync(full)
    if (stats.isSymbolicLink()) continue
    const content = readSkillFile(full, MAX_BUNDLE_BYTES - bytes, budget)
    bytes += content.bytes.length
    files.push({ path, ...content })
  }
  return files
}

/** A flat definition has the same single-file identity as a bare bundle. */
const currentSkillFiles = (path: string, budget?: { remaining: number }): readonly SkillFile[] | null => {
  const existing = readDefinition(path, budget)
  try {
    return existing === null ? null : skillFiles(existing.text, existing.flat ? undefined : existing.container, budget)
  } catch (error) {
    throw new SkillBundleReadError(path, error)
  }
}

/** Keep a failed target read attached to the one intent it refuses. */
class SkillBundleReadError extends Error {
  constructor(readonly targetPath: string, error: unknown) {
    super(error instanceof Error ? error.message : String(error))
  }
}

/** Links omitted by the bundle reader must never disappear in a full update. */
const checkUpdateTree = (path: string): void => {
  const stats = lstatSync(path, { throwIfNoEntry: false })
  if (stats?.isSymbolicLink()) throw new SkillBundleReadError(path, new Error('This copy contains a link; resolve it before updating.'))
  if (stats?.isDirectory()) for (const name of readdirSync(path)) checkUpdateTree(join(path, name))
}

export const currentSkillBundleDigest = (path: string, budget?: { remaining: number }): string | null => {
  const files = currentSkillFiles(path, budget)
  return files === null ? null : bundleDigest(files)
}

/** Only supporting-file changes need a note beside the definition's diff. */
const bundleDifference = (targetPath: string, text: string, sourcePath?: string): string | undefined => {
  const existing = readDefinition(targetPath)
  if (existing === null || digestOf(existing.text) !== digestOf(text)) return undefined
  const before = new Map((currentSkillFiles(targetPath) ?? []).map((file) => [file.path, file.bytes]))
  const after = new Map(skillFiles(text, existing.flat ? undefined : sourcePath).map((file) => [file.path, file.bytes]))
  const different = [...new Set([...before.keys(), ...after.keys()])].sort().filter((path) =>
    path !== 'SKILL.md' && (!before.has(path) || !after.has(path) || !before.get(path)!.equals(after.get(path)!)),
  )
  if (different.length === 0) return undefined
  return `Bundle files differ: ${different.slice(0, 5).join(', ')}${different.length > 5 ? ` and ${different.length - 5} more` : ''}.`
}

/** Whether a directory exists and holds anything at all. */
const dirHasEntries = (path: string): boolean => {
  try {
    return readdirSync(path).length > 0
  } catch {
    return false
  }
}

interface PlanState {
  readonly agents: readonly WriteAgent[]
  readonly libraryDir: string
  readonly manifest: LibraryManifest
  readonly home: string
  readonly cwd: string | undefined
  readonly ops: LibraryPlannedOp[]
  counter: number
}

const push = (state: PlanState, op: Omit<LibraryPlannedOp, 'id'>): void => {
  // A refusal writes nothing and must not retry the read that caused it.
  if (op.kind === 'skill' && op.action !== 'refuse') {
    const currentFiles = insideRoots(op.targetPath, knownRoots('skill', state.home, state.cwd))
      ? currentSkillFiles(op.targetPath)
      : null
    const guardBundle = currentFiles === null ? null : bundleDigest(currentFiles)
    const source = op.flat === true ? undefined : op.sourcePath
    const files = op.content === undefined ? undefined : skillFiles(op.content, source)
    if (op.action === 'update' && !op.replaceBundle && op.flat !== true && files !== undefined) {
      const reason = updatedSkillBundleRefusal(currentFiles ?? [], writableSkillFiles(files, op.extraFiles))
      if (reason !== undefined) {
        refuse(state, 'skill', op.name, op.targetPath, reason, op.targetRuntime)
        return
      }
    }
    const difference = op.content === undefined ? undefined : bundleDifference(op.targetPath, op.content, source)
    state.counter += 1
    state.ops.push({
      id: `op-${state.counter}`, ...op, guardBundle,
      ...(files !== undefined ? { sourceBundle: bundleDigest(files), files: op.replaceBundle ? skillFileChanges(currentFiles ?? [], files) : classifySkillFiles(files) } : {}),
      ...(difference !== undefined ? { reason: [op.reason, difference].filter(Boolean).join(' ') } : {}),
    })
  } else {
    state.counter += 1
    state.ops.push({ id: `op-${state.counter}`, ...op })
  }
}

const refuse = (
  state: PlanState,
  kind: LibraryKind,
  name: string,
  targetPath: string,
  reason: string,
  targetRuntime?: RuntimeId,
): void =>
  push(state, {
    kind,
    name,
    action: 'refuse',
    targetPath,
    reason,
    guardDigest: null,
    backup: false,
    ...(targetRuntime !== undefined ? { targetRuntime } : {}),
  })

const brandOf = (state: PlanState, runtime: RuntimeId): string | null =>
  state.agents.find((agent) => agent.id === runtime)?.brand ?? null

/**
 * Ownership of an existing definition, in the manifest's terms.
 *
 * `ours` — we wrote it and nobody has touched it since. `edited` — we wrote
 * it and someone changed it. `foreign` — the manifest never saw it, so it
 * belongs to whoever put it there.
 */
const ownership = (
  manifest: LibraryManifest,
  kind: LibraryKind,
  path: string,
  name: string,
  currentDigest: string,
): 'ours' | 'edited' | 'foreign' => {
  const entry = manifest.find(kind, path, name)
  if (!entry) return 'foreign'
  if (kind === 'skill') {
    const files = currentSkillFiles(path)
    if (files === null) return 'edited'
    if (entry.bundle !== undefined) return entry.bundle === bundleDigest(files) ? 'ours' : 'edited'
    // Old manifests only vouched for SKILL.md; no supporting file was theirs.
    return files.length === 1 && entry.digest === currentDigest ? 'ours' : 'edited'
  }
  return entry.digest === currentDigest ? 'ours' : 'edited'
}

const realPathOrNull = (path: string): string | null => {
  try {
    return realpathSync.native(path)
  } catch {
    try {
      return realpathSync(path)
    } catch {
      return null
    }
  }
}

/**
 * Whether `path` is inside `roots` both lexically and after resolving symlinks.
 *
 * Lexical containment stops `..` traversal before touching the disk.
 * Realpath containment stops a symlink inside a managed root from pointing
 * outside it and exfiltrating foreign files during skill install or resolution.
 */
const insideRootsReal = (path: string, roots: readonly string[]): boolean => {
  if (!insideRoots(path, roots)) return false
  const realPath = realPathOrNull(path)
  if (realPath === null) return false
  const realRoots = roots.map((r) => realPathOrNull(r) ?? r)
  return insideRoots(realPath, realRoots)
}

const planInstallSkill = (
  state: PlanState,
  intent: { name: string; sourcePath: string; targetRuntime: RuntimeId; origin?: LibrarySkillOrigin & { bundle: string }; replaceBundle?: boolean },
  content?: string,
  extras?: { files: readonly string[]; sourcePath: string },
): void => {
  const { name, targetRuntime } = intent
  const updating = intent.replaceBundle === true
  const brand = brandOf(state, targetRuntime)
  if (brand === null) {
    refuse(state, 'skill', name, '', 'This agent is not on the roster any more.', targetRuntime)
    return
  }
  const root = skillWriteRoot(brand, state.home)
  if (root === null) {
    refuse(
      state,
      'skill',
      name,
      '',
      'No directory this agent is measured to scan is known, so nothing can be installed for it.',
      targetRuntime,
    )
    return
  }

  let text = content
  let files: readonly string[] = extras?.files ?? []
  let sourcePath = extras?.sourcePath
  if (text === undefined) {
    checkFetchedOrigin(intent.sourcePath, intent.origin, state.libraryDir)
    const skillRoots = [...knownRoots('skill', state.home, state.cwd), ...(intent.origin ? [join(state.libraryDir, 'sources')] : [])]
    if (!insideRootsReal(intent.sourcePath, skillRoots)) {
      refuse(state, 'skill', name, '', 'The source is not in any directory this library reads.', targetRuntime)
      return
    }
    const source = readDefinition(intent.sourcePath)
    if (source === null) {
      refuse(state, 'skill', name, '', 'The source copy has no definition to install.', targetRuntime)
      return
    }
    text = source.text
    if (!source.flat) {
      const walked = bundleExtras(source.container)
      if ('refused' in walked) {
        refuse(state, 'skill', name, '', walked.refused, targetRuntime)
        return
      }
      files = walked.files
      sourcePath = source.container
    }
  }

  const bundleTarget = join(root, name)
  const flatTarget = join(root, `${name}.md`)
  if (intent.sourcePath === bundleTarget || intent.sourcePath === flatTarget) {
    push(state, {
      kind: 'skill',
      name,
      action: 'skip',
      targetPath: intent.sourcePath,
      targetRuntime,
      reason: 'This copy already is the one this agent reads.',
      guardDigest: null,
      backup: false,
    })
    return
  }

  const existing = readDefinition(bundleTarget) ?? readDefinition(flatTarget)
  const hollow = existing === null && existsSync(bundleTarget)
  const targetPath = existing?.container ?? bundleTarget
  const label = shortPath(existing?.flat === true ? targetPath : join(targetPath, 'SKILL.md'), state.home)

  if (insideReadOnlyRoot(targetPath, state.home, state.cwd)) {
    refuse(state, 'skill', name, targetPath, 'This directory is shipped by the agent and is not written to.', targetRuntime)
    return
  }

  if (updating && !sameSkillSource(state.manifest.find('skill', targetPath, name)?.origin, intent.origin)) {
    refuse(state, 'skill', name, targetPath, 'Only an installed repository skill can be updated from the same source.', targetRuntime)
    return
  }

  if (updating) checkUpdateTree(targetPath)

  if (existing !== null) {
    const current = digestOf(existing.text)
    if (!updating && currentSkillBundleDigest(targetPath) === bundleDigest(skillFiles(text, existing.flat ? undefined : sourcePath))) {
      push(state, {
        kind: 'skill',
        name,
        action: 'skip',
        targetPath,
        targetRuntime,
        reason: 'Already present, and identical.',
        guardDigest: current,
        backup: false,
      })
      return
    }
    const who = ownership(state.manifest, 'skill', targetPath, name, current)
    if (who !== 'ours' && !updating) {
      refuse(
        state,
        'skill',
        name,
        targetPath,
        [who === 'edited'
          ? 'HarnessDesk installed this copy, but it has been edited since — resolve the copies from the row instead of overwriting the edit.'
          : 'A different copy already sits here, and it was not written by HarnessDesk — resolve the copies from the row instead.',
          bundleDifference(targetPath, text, sourcePath)].filter(Boolean).join(' '),
        targetRuntime,
      )
      return
    }
    push(state, {
      kind: 'skill',
      name,
      action: updating && who !== 'ours' ? 'replace' : 'update',
      ...(updating ? { replaceBundle: true } : {}),
      ...(intent.origin ? { origin: intent.origin } : {}),
      targetPath,
      targetRuntime,
      preview: unifiedDiff(existing.text, text, { fromLabel: label, toLabel: label }),
      guardDigest: current,
      backup: updating && who !== 'ours',
      ...(updating && who !== 'ours' ? { reason: 'This copy has been edited since install; the edited copy is backed up before replacement.' } : {}),
      content: text,
      ...(existing.flat ? { flat: true } : {}),
      ...(!existing.flat && files.length > 0 ? { extraFiles: files } : {}),
      ...((!existing.flat || intent.origin) && sourcePath !== undefined ? { sourcePath } : {}),
    })
    return
  }

  if (updating) {
    refuse(state, 'skill', name, targetPath, 'The installed copy no longer has a definition to update.', targetRuntime)
    return
  }

  push(state, {
    kind: 'skill',
    name,
    action: hollow ? 'replace' : 'create',
    ...(intent.origin ? { origin: intent.origin } : {}),
    targetPath: bundleTarget,
    targetRuntime,
    preview: unifiedDiff('', text, {
      fromLabel: '/dev/null',
      toLabel: shortPath(join(bundleTarget, 'SKILL.md'), state.home),
    }),
    guardDigest: null,
    backup: hollow && dirHasEntries(bundleTarget),
    ...(hollow ? { reason: 'An empty directory of this name sits here; it is backed up and replaced.' } : {}),
    content: text,
    ...(files.length > 0 ? { extraFiles: files } : {}),
    ...(sourcePath !== undefined ? { sourcePath } : {}),
  })
}

const planSyncSkill = (
  state: PlanState,
  intent: { name: string; sourcePath: string; targetPaths: readonly string[] },
): void => {
  const { name } = intent
  const skillRoots = knownRoots('skill', state.home, state.cwd)
  if (insideRoots(intent.sourcePath, [join(state.libraryDir, 'sources')]) || !insideRootsReal(intent.sourcePath, skillRoots)) {
    refuse(state, 'skill', name, '', 'The winning copy is not in any directory this library reads.')
    return
  }
  const source = readDefinition(intent.sourcePath)
  if (source === null) {
    refuse(state, 'skill', name, '', 'The winning copy has no definition to copy from.')
    return
  }
  // The winner's supporting files travel with it. Without this a bundle skill
  // is "synced" by deleting the loser's directory and writing back only
  // SKILL.md — its scripts and references gone, and the definition left
  // pointing at files that no longer exist.
  let files: readonly string[] = []
  let extrasFrom: string | undefined
  if (!source.flat) {
    const walked = bundleExtras(source.container)
    if ('refused' in walked) {
      refuse(state, 'skill', name, '', walked.refused)
      return
    }
    files = walked.files
    extrasFrom = source.container
  }
  for (const targetPath of intent.targetPaths) {
    if (targetPath === intent.sourcePath) continue
    if (!insideRoots(targetPath, skillRoots)) {
      refuse(state, 'skill', name, targetPath, 'Not in any directory this library reads.')
      continue
    }
    if (insideReadOnlyRoot(targetPath, state.home, state.cwd)) {
      refuse(state, 'skill', name, targetPath, 'This directory is shipped by the agent and is not written to.')
      continue
    }
    const existing = readDefinition(targetPath)
    if (existing === null && !existsSync(targetPath)) {
      refuse(state, 'skill', name, targetPath, 'There is no copy here to bring into line.')
      continue
    }
    const current = existing === null ? null : digestOf(existing.text)
    if (current !== null && currentSkillBundleDigest(targetPath) === bundleDigest(skillFiles(source.text, existing?.flat === true ? undefined : extrasFrom))) {
      push(state, {
        kind: 'skill',
        name,
        action: 'skip',
        targetPath,
        reason: 'Already identical to the winning copy.',
        guardDigest: current,
        backup: false,
      })
      continue
    }
    const who = current === null ? 'foreign' : ownership(state.manifest, 'skill', targetPath, name, current)
    const targetIsFlat = existing?.flat === true
    const label = shortPath(targetIsFlat ? targetPath : join(targetPath, 'SKILL.md'), state.home)
    push(state, {
      kind: 'skill',
      name,
      action: who === 'ours' ? 'update' : 'replace',
      targetPath,
      preview: unifiedDiff(existing?.text ?? '', source.text, { fromLabel: label, toLabel: label }),
      guardDigest: current,
      backup: who !== 'ours',
      ...(who === 'foreign'
        ? { reason: 'Not written by HarnessDesk — a backup of this copy is kept.' }
        : who === 'edited'
          ? { reason: 'Edited since HarnessDesk wrote it — a backup of the edit is kept.' }
          : {}),
      content: source.text,
      // The winner's supporting files travel with it into a bundle target — the
      // path that was silently losing them. A flat `.md` target cannot hold
      // extras and stays as it is (converting it to a bundle is a separate,
      // path-changing operation).
      ...(targetIsFlat ? { flat: true } : {}),
      ...(!targetIsFlat && files.length > 0 ? { extraFiles: files } : {}),
      ...(!targetIsFlat && extrasFrom !== undefined ? { sourcePath: extrasFrom } : {}),
    })
  }
}

const planRemoveCopy = (state: PlanState, intent: { name: string; path: string }): void => {
  const { name, path } = intent
  const skillRoots = knownRoots('skill', state.home, state.cwd)
  if (!insideRoots(path, skillRoots)) {
    refuse(state, 'skill', name, path, 'Not in any directory this library reads.')
    return
  }
  if (insideReadOnlyRoot(path, state.home, state.cwd)) {
    refuse(state, 'skill', name, path, 'This directory is shipped by the agent and is not written to.')
    return
  }
  const existing = readDefinition(path)
  if (existing === null && !existsSync(path)) {
    push(state, {
      kind: 'skill',
      name,
      action: 'skip',
      targetPath: path,
      reason: 'Already gone.',
      guardDigest: null,
      backup: false,
    })
    return
  }
  const current = existing === null ? null : digestOf(existing.text)
  const who = current === null ? 'foreign' : ownership(state.manifest, 'skill', path, name, current)
  const hollow = existing === null
  push(state, {
    kind: 'skill',
    name,
    action: 'remove',
    targetPath: path,
    ...(existing !== null
      ? {
          preview: unifiedDiff(existing.text, '', {
            fromLabel: shortPath(existing.flat ? path : join(path, 'SKILL.md'), state.home),
            toLabel: '/dev/null',
          }),
        }
      : {}),
    reason: hollow
      ? dirHasEntries(path)
        ? 'A directory with no definition inside — its files are backed up before it goes.'
        : 'An empty directory with no definition inside.'
      : who === 'ours'
        ? 'Installed by HarnessDesk; a backup is kept anyway.'
        : 'Not written by HarnessDesk — a backup of this copy is kept.',
    guardDigest: current,
    backup: hollow ? dirHasEntries(path) : true,
    ...(existing?.flat === true ? { flat: true } : {}),
  })
}

/**
 * A restore: the backup becomes the copy again.
 *
 * The backup's shape says what it was — a directory or bare file is a skill
 * copy, a `.txt` is one MCP declaration with its home on the first line. In
 * both cases whatever sits at the target *now* is backed up in turn before
 * being replaced, so restoring can never be the operation that loses data.
 */
const planRestoreCopy = (
  state: PlanState,
  intent: { name: string; backupPath: string; targetPath: string },
  libraryDir: string,
): void => {
  const { name, backupPath, targetPath } = intent
  if (!insideRoots(backupPath, [join(libraryDir, 'backups')])) {
    refuse(state, 'skill', name, targetPath, 'Restores only read from the library’s own backups.')
    return
  }

  if (backupPath.endsWith('.txt')) {
    // An MCP declaration: `<config file>\n\n<raw entry>` as the remove filed it.
    let filed: string
    try {
      filed = readFileSync(backupPath, 'utf8')
    } catch {
      refuse(state, 'mcp', name, targetPath, 'The backup could not be read.')
      return
    }
    const split = filed.indexOf('\n\n')
    const raw = split === -1 ? '' : filed.slice(split + 2).trimEnd()
    const file = mcpFileFor(state, targetPath)
    if (file === null || file.dialect === null || raw === '') {
      refuse(state, 'mcp', name, targetPath, 'The backup does not match any configuration file this library manages.')
      return
    }
    const spec = decodeRawMcpEntry(raw, file.format, name, file.dialect)
    if (spec === null) {
      refuse(state, 'mcp', name, targetPath, 'The backed-up declaration could not be read faithfully.')
      return
    }
    const currentText = readFileOrNull(targetPath)
    const currentRaw = readRawMcpEntry(currentText, file.format, file.key, name)
    if (currentRaw !== null && digestOf(currentRaw) === digestOf(raw)) {
      push(state, {
        kind: 'mcp',
        name,
        action: 'skip',
        targetPath,
        reason: 'Already configured exactly as the backup has it.',
        guardDigest: digestOf(currentRaw),
        backup: false,
      })
      return
    }
    if (!canRestoreMcp(currentRaw, file.format, name)) {
      refuse(state, 'mcp', name, targetPath, UNRESTORABLE_TOML)
      return
    }
    applyMcpEdit(currentText, file.format, file.key, name, spec, file.dialect)
    push(state, {
      kind: 'mcp',
      name,
      action: currentRaw === null ? 'create' : 'replace',
      targetPath,
      preview: unifiedDiff(currentRaw ?? '', raw, {
        fromLabel: `${shortPath(targetPath, state.home)} › ${name}`,
        toLabel: `${shortPath(targetPath, state.home)} › ${name}`,
      }),
      guardDigest: currentRaw === null ? null : digestOf(currentRaw),
      backup: currentRaw !== null,
      content: JSON.stringify(spec),
      sourcePath: backupPath,
      ...(currentRaw !== null ? { reason: 'What is configured now is backed up before the restore.' } : {}),
    })
    return
  }

  const filed = readDefinition(backupPath)
  if (filed === null) {
    refuse(state, 'skill', name, targetPath, 'The backup holds no definition to restore.')
    return
  }
  const skillRoots = knownRoots('skill', state.home, state.cwd)
  if (!insideRoots(targetPath, skillRoots)) {
    refuse(state, 'skill', name, targetPath, 'Not in any directory this library reads.')
    return
  }
  if (insideReadOnlyRoot(targetPath, state.home, state.cwd)) {
    refuse(state, 'skill', name, targetPath, 'This directory is shipped by the agent and is not written to.')
    return
  }
  let files: readonly string[] = []
  if (!filed.flat) {
    const walked = bundleExtras(backupPath)
    if ('refused' in walked) {
      refuse(state, 'skill', name, targetPath, walked.refused)
      return
    }
    files = walked.files
  }
  const existing = readDefinition(targetPath)
  const current = existing === null ? null : digestOf(existing.text)
  if (current !== null && currentSkillBundleDigest(targetPath) === bundleDigest(skillFiles(filed.text, filed.flat ? undefined : backupPath))) {
    push(state, {
      kind: 'skill',
      name,
      action: 'skip',
      targetPath,
      reason: 'Already exactly what the backup holds.',
      guardDigest: current,
      backup: false,
    })
    return
  }
  const label = shortPath(filed.flat ? targetPath : join(targetPath, 'SKILL.md'), state.home)
  push(state, {
    kind: 'skill',
    name,
    action: existing === null && !existsSync(targetPath) ? 'create' : 'replace',
    targetPath,
    preview: unifiedDiff(existing?.text ?? '', filed.text, { fromLabel: label, toLabel: label }),
    guardDigest: current,
    backup: existsSync(targetPath),
    content: filed.text,
    sourcePath: backupPath,
    ...(filed.flat ? { flat: true } : {}),
    ...(files.length > 0 ? { extraFiles: files } : {}),
    ...(existsSync(targetPath) ? { reason: 'What sits here now is backed up before the restore.' } : {}),
  })
}

/** The Agent Skills frontmatter an authored skill must at least carry. */
const AUTHORED = /^---\r?\n[\s\S]*?\bname:\s*\S[\s\S]*?\r?\n---\r?\n/

const planAuthorSkill = (
  state: PlanState,
  intent: { name: string; content: string; targetRuntimes: readonly RuntimeId[] },
): void => {
  if (!AUTHORED.test(intent.content)) {
    for (const targetRuntime of intent.targetRuntimes) {
      refuse(
        state,
        'skill',
        intent.name,
        '',
        'A skill starts with frontmatter naming itself (`---`, a `name:` line, `---`).',
        targetRuntime,
      )
    }
    return
  }
  for (const targetRuntime of intent.targetRuntimes) {
    planInstallSkill(state, { name: intent.name, sourcePath: '', targetRuntime }, intent.content)
  }
}

/** The file spec for a configuration path the location table knows. */
const mcpFileFor = (
  state: PlanState,
  path: string,
): { readonly format: 'json' | 'toml'; readonly key: string; readonly dialect: McpDialect | null } | null => {
  for (const [brand, table] of Object.entries(LOCATIONS)) {
    for (const spec of table.mcp) {
      const resolved = locate(spec, state.home, state.cwd)
      if (resolved === path) return { format: spec.format, key: spec.key, dialect: dialectFor(brand) }
    }
  }
  return null
}

const readFileOrNull = (path: string): string | null => {
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error('The MCP configuration is not a regular file.')
    return readFileSync(fd, 'utf8')
  } finally { closeSync(fd) }
}

// Two specs mean the same server when their canonical forms match — otherwise
// an identical server already present is refused as "different settings"
// instead of skipped. Shared with the scanner so display and write agree.
const specsEqual = (a: McpServerSpec, b: McpServerSpec): boolean =>
  canonicalMcp(a) === canonicalMcp(b)

const planInstallMcp = (
  state: PlanState,
  intent: { name: string; sourcePath: string; targetRuntime: RuntimeId },
): void => {
  const { name, targetRuntime } = intent
  const source = mcpFileFor(state, intent.sourcePath)
  if (source === null || source.dialect === null) {
    refuse(state, 'mcp', name, '', 'The source is not a configuration file this library reads.', targetRuntime)
    return
  }
  const spec = decodeMcpEntry(readFileOrNull(intent.sourcePath), source.format, source.key, name, source.dialect)
  if (spec === null) {
    refuse(
      state,
      'mcp',
      name,
      intent.sourcePath,
      'This declaration could not be read faithfully, so it will not be copied at all.',
      targetRuntime,
    )
    return
  }

  const brand = brandOf(state, targetRuntime)
  if (brand === null) {
    refuse(state, 'mcp', name, '', 'This agent is not on the roster any more.', targetRuntime)
    return
  }
  const target = mcpWriteTarget(brand, state.home)
  const dialect = dialectFor(brand)
  if (target === null || dialect === null) {
    refuse(
      state,
      'mcp',
      name,
      '',
      'No configuration location is known for this agent, so its servers cannot be written.',
      targetRuntime,
    )
    return
  }
  const hostable = canHostMcp(dialect, spec)
  if (!hostable.ok) {
    refuse(state, 'mcp', name, target.resolved, hostable.reason, targetRuntime)
    return
  }
  if (target.shadowedBy !== undefined && existsSync(expand(target.shadowedBy, state.home))) {
    refuse(
      state,
      'mcp',
      name,
      target.resolved,
      `This agent reads ${basename(target.shadowedBy)} here instead, which has comments this library will not rewrite. Add the server there by hand.`,
      targetRuntime,
    )
    return
  }
  if (target.resolved === intent.sourcePath) {
    push(state, {
      kind: 'mcp',
      name,
      action: 'skip',
      targetPath: target.resolved,
      targetRuntime,
      reason: 'This file already is where this agent reads it.',
      guardDigest: null,
      backup: false,
    })
    return
  }

  const currentText = readFileOrNull(target.resolved)
  const currentRaw = readRawMcpEntry(currentText, target.format, target.key, name)
  if (currentText !== null && currentText.trim() !== '' && target.format === 'json') {
    try {
      JSON.parse(currentText)
    } catch {
      refuse(
        state,
        'mcp',
        name,
        target.resolved,
        'This agent’s configuration file does not parse, so it will not be edited.',
        targetRuntime,
      )
      return
    }
  }

  if (currentRaw !== null) {
    const existing = decodeMcpEntry(currentText, target.format, target.key, name, dialect)
    if (existing !== null && specsEqual(existing, spec)) {
      push(state, {
        kind: 'mcp',
        name,
        action: 'skip',
        targetPath: target.resolved,
        targetRuntime,
        reason: 'Already configured here, and identical.',
        guardDigest: digestOf(currentRaw),
        backup: false,
      })
      return
    }
    const who = ownership(state.manifest, 'mcp', target.resolved, name, digestOf(currentRaw))
    if (who !== 'ours') {
      refuse(
        state,
        'mcp',
        name,
        target.resolved,
        who === 'edited'
          ? 'HarnessDesk wrote this declaration, but it has been edited since — remove it first, or edit it by hand.'
          : 'A server of this name is already configured here with different settings, and not by HarnessDesk.',
        targetRuntime,
      )
      return
    }
  }

  if (!canRestoreMcp(currentRaw, target.format, name)) {
    refuse(state, 'mcp', name, target.resolved, UNRESTORABLE_TOML, targetRuntime)
    return
  }
  applyMcpEdit(currentText, target.format, target.key, name, spec, dialect)
  const nextRaw =
    target.format === 'json'
      ? JSON.stringify(encodeJsonEntry(spec, dialect), null, 2)
      : encodeTomlBlock(spec, target.key)
  push(state, {
    kind: 'mcp',
    name,
    action: currentRaw === null ? 'create' : 'update',
    targetPath: target.resolved,
    targetRuntime,
    preview: unifiedDiff(currentRaw ?? '', nextRaw, {
      fromLabel: `${shortPath(target.resolved, state.home)} › ${name}`,
      toLabel: `${shortPath(target.resolved, state.home)} › ${name}`,
    }),
    guardDigest: currentRaw === null ? null : digestOf(currentRaw),
    backup: false,
    content: JSON.stringify(spec),
  })
}

const UNRESTORABLE_TOML = 'This TOML declaration cannot be restored faithfully. Edit it in the agent’s configuration.'
const canRestoreMcp = (raw: string | null, format: 'json' | 'toml', name: string): boolean =>
  raw === null || format !== 'toml' || decodeRawMcpEntry(raw, 'toml', name, 'codex') !== null

const planRemoveMcp = (state: PlanState, intent: { name: string; path: string }): void => {
  const { name, path } = intent
  const file = mcpFileFor(state, path)
  if (file === null) {
    refuse(state, 'mcp', name, path, 'Not a configuration file this library reads.')
    return
  }
  const text = readFileOrNull(path)
  applyMcpEdit(text, file.format, file.key, name, null, file.dialect ?? 'claude')
  const raw = readRawMcpEntry(text, file.format, file.key, name)
  if (!canRestoreMcp(raw, file.format, name)) {
    refuse(state, 'mcp', name, path, UNRESTORABLE_TOML)
    return
  }
  if (raw === null) {
    push(state, {
      kind: 'mcp',
      name,
      action: 'skip',
      targetPath: path,
      reason: 'Not configured here.',
      guardDigest: null,
      backup: false,
    })
    return
  }
  const who = ownership(state.manifest, 'mcp', path, name, digestOf(raw))
  push(state, {
    kind: 'mcp',
    name,
    action: 'remove',
    targetPath: path,
    preview: unifiedDiff(raw, '', { fromLabel: `${shortPath(path, state.home)} › ${name}`, toLabel: '/dev/null' }),
    reason:
      who === 'ours'
        ? 'Configured by HarnessDesk; a backup is kept anyway.'
        : 'Not written by HarnessDesk — a backup of the declaration is kept.',
    guardDigest: digestOf(raw),
    backup: true,
  })
}

/** Intents in, previewed operations out, nothing touched. */
export const planLibrary = async (
  agents: readonly WriteAgent[],
  intents: readonly LibraryIntent[],
  context: WriteContext,
): Promise<LibraryPlan> => {
  const state: PlanState = {
    libraryDir: context.libraryDir,
    agents,
    manifest: await LibraryManifest.load(context.libraryDir),
    home: context.home ?? homedir(),
    cwd: context.cwd,
    ops: [],
    counter: 0,
  }

  for (const intent of intents) {
    if (!validSkillName(intent.name)) {
      refuse(state, intent.kind.endsWith('Mcp') ? 'mcp' : 'skill', intent.name, '', 'Not a name a directory can carry.')
      continue
    }
    try {
      switch (intent.kind) {
        case 'installSkill':
          planInstallSkill(state, intent)
          break
        case 'updateSkill': {
          const source = parseGithubSource(intent.origin.url, intent.origin.ref, intent.origin.path)
          const sourcePath = join(state.libraryDir, 'sources', source.repo.replace('/', '__'), intent.origin.commit, source.path)
          planInstallSkill(state, { ...intent, sourcePath, replaceBundle: true })
          break
        }
        case 'authorSkill':
          planAuthorSkill(state, intent)
          break
        case 'syncSkill':
          planSyncSkill(state, intent)
          break
        case 'removeCopy':
          planRemoveCopy(state, intent)
          break
        case 'restoreCopy':
          planRestoreCopy(state, intent, context.libraryDir)
          break
        case 'installMcp':
          planInstallMcp(state, intent)
          break
        case 'removeMcp':
          planRemoveMcp(state, intent)
          break
      }
    } catch (error) {
      const targetPath = error instanceof SkillBundleReadError ? error.targetPath
        : 'targetPath' in intent ? intent.targetPath : 'path' in intent ? intent.path : ''
      refuse(
        state, intent.kind.endsWith('Mcp') ? 'mcp' : 'skill', intent.name, targetPath,
        error instanceof Error ? error.message : String(error),
        'targetRuntime' in intent ? intent.targetRuntime : undefined,
      )
    }
  }

  return { plannedAt: Date.now(), ops: state.ops }
}

/** Where one op's backup goes; a timestamped directory that never collides. */
const backupHome = (libraryDir: string, name: string): string => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return join(libraryDir, 'backups', `${stamp}-${name}-${Math.random().toString(36).slice(2, 6)}`)
}

const targetLocks = new Map<string, Promise<void>>()

export const activeLockCountForTest = (): number => targetLocks.size

const withLock = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
  const previous = targetLocks.get(key) ?? Promise.resolve()
  let release: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  const chained = previous.then(() => current, () => current)
  targetLocks.set(key, chained)
  try {
    await previous
    return await fn()
  } finally {
    release!()
    if (targetLocks.get(key) === chained) {
      targetLocks.delete(key)
    }
  }
}

/**
 * One op, performed. Throws with the sentence the result should carry;
 * `applyLibrary` catches per op.
 */
/** A leaf link can be replaced, but no directory on the way may be followed. */
const checkSkillWriteParents = (root: string, path: string): void => {
  for (let at = dirname(path); insideRoots(at, [root]); at = dirname(at)) {
    let stats
    try {
      stats = lstatSync(at)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error('A target directory is a link or is not a folder — plan again.')
    }
  }
}

/** Write and set the mode on a new file, then replace the leaf without following it. */
const writeSkillFile = async (path: string, bytes: Buffer, mode?: number): Promise<void> => {
  await mkdir(dirname(path), { recursive: true })
  if (mode === undefined) {
    const existing = lstatSync(path, { throwIfNoEntry: false })
    if (existing?.isFile()) mode = existing.mode
  }
  const tmp = `${path}.harnessdesk-tmp-${randomUUID()}`
  const handle = await open(tmp, 'wx')
  try {
    await handle.writeFile(bytes)
    if (mode !== undefined) await handle.chmod(mode)
    await handle.close()
    await rename(tmp, path)
  } finally {
    await handle.close().catch(() => {})
    await rm(tmp, { force: true }).catch(() => {})
  }
}

/** A fetched source must still match its recorded bundle. */
const checkFetchedOrigin = (source: string | undefined, origin: LibraryPlannedOp['origin'], libraryDir: string): void => {
  const root = join(libraryDir, 'sources')
  const inSources = source !== undefined && (insideRoots(source, [root]) || insideRootsReal(source, [root]))
  if (!inSources && origin === undefined) return
  if (!inSources || origin === undefined || !/^[a-f0-9]{40}$/i.test(origin.commit)) {
    throw new Error('A fetched source needs its repository origin and full commit hash; other sources cannot carry an origin.')
  }
  parseGithubSource(origin.url, origin.ref, origin.path)
  if (lstatSync(root).isSymbolicLink() || !insideRootsReal(source!, [root])) throw new Error('The fetched copy changed — fetch again.')
  const inspect = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      const stats = lstatSync(path)
      if (stats.isSymbolicLink() || name.toLowerCase() === '.git' || /[\x00-\x1f\x7f]/.test(name)) throw new Error('The fetched copy changed — fetch again.')
      if (stats.isDirectory()) inspect(path)
    }
  }
  if (!lstatSync(source!).isDirectory()) throw new Error('The fetched copy changed — fetch again.')
  inspect(source!)
  if (currentSkillBundleDigest(source!) !== origin.bundle) {
    throw new Error('The fetched copy changed — fetch again.')
  }
}

const applyOne = async (
  op: LibraryPlannedOp,
  manifest: LibraryManifest,
  context: Required<Pick<WriteContext, 'libraryDir'>> & { home: string; cwd: string | undefined },
): Promise<LibraryOpResult> => {
  checkFetchedOrigin(op.sourcePath, op.origin, context.libraryDir)
  if (op.origin && (op.kind !== 'skill' || op.content !== readDefinition(op.sourcePath!)?.text)) {
    throw new Error('The fetched copy changed — fetch again.')
  }
  const roots = knownRoots(op.kind, context.home, context.cwd)
  if (!insideRoots(op.targetPath, roots)) {
    throw new Error('The target is not in any directory this library manages.')
  }
  // The source too: bundle files are copied from it at apply time, and an op
  // that crossed the socket could otherwise name any path on the machine.
  if (
    op.sourcePath !== undefined &&
    !insideRootsReal(op.sourcePath, [
      ...knownRoots('skill', context.home, context.cwd),
      join(context.libraryDir, 'backups'),
      ...(op.origin ? [join(context.libraryDir, 'sources')] : []),
    ])
  ) {
    throw new Error('The source is not in any directory this library reads.')
  }
  if (op.kind === 'skill' && insideReadOnlyRoot(op.targetPath, context.home, context.cwd)) {
    throw new Error('The target directory is shipped by the agent and is not written to.')
  }

  let backupPath: string | undefined

  if (op.kind === 'skill') {
    if (op.guardBundle === undefined) throw new Error('Plan again.')
    if (op.replaceBundle && !sameSkillSource(manifest.find('skill', op.targetPath, op.name)?.origin, op.origin)) {
      throw new Error('Only an installed repository skill can be updated from the same source.')
    }
    if (op.replaceBundle) checkUpdateTree(op.targetPath)
    const currentFiles = currentSkillFiles(op.targetPath)
    const currentBundle = currentFiles === null ? null : bundleDigest(currentFiles)
    if (currentBundle !== op.guardBundle) {
      throw new Error('The target changed since the preview — plan again.')
    }
    const definition = readDefinition(op.targetPath)
    const current = definition === null ? null : digestOf(definition.text)
    const existsNow = existsSync(op.targetPath)
    // The overwrite rule, re-derived here rather than trusted from the wire.
    // A hollow directory with nothing in it has nothing to lose, so it alone
    // may be replaced without a backup.
    if (existsNow) {
      const who = current === null ? 'foreign' : ownership(manifest, 'skill', op.targetPath, op.name, current)
      const losable = current !== null || dirHasEntries(op.targetPath)
      if (who !== 'ours' && losable && !op.backup) {
        throw new Error('This copy was not written by HarnessDesk and the operation carries no backup.')
      }
    }

    if (op.action === 'remove') {
      if (op.backup && existsNow) {
        backupPath = backupHome(context.libraryDir, op.name)
        await mkdir(dirname(backupPath), { recursive: true })
        await cp(op.targetPath, backupPath, { recursive: true })
      }
      await rm(op.targetPath, { recursive: true, force: true })
      await withLock(resolve(context.libraryDir, 'manifest.json'), async () => {
        const saveManifest = await LibraryManifest.load(context.libraryDir)
        saveManifest.forget('skill', op.targetPath, op.name)
        await saveManifest.save()
      })
      return { id: op.id, outcome: 'done', ...(backupPath !== undefined ? { backupPath } : {}) }
    }

    const content = op.content
    if (content === undefined) throw new Error('The operation carries nothing to write.')
    let files: readonly SkillFile[]
    try {
      files = skillFiles(content, op.flat === true ? undefined : op.sourcePath)
    } catch {
      throw new Error('The source changed since the preview — plan again.')
    }
    if ((op.sourceBundle !== undefined || op.sourcePath !== undefined || (op.extraFiles?.length ?? 0) > 0) && bundleDigest(files) !== op.sourceBundle) {
      throw new Error('The source changed since the preview — plan again.')
    }
    const plannedExtras = new Set((op.extraFiles ?? []).filter(isSafeSkillRelativePath))
    const sourceExtras = files.filter((file) => file.path !== 'SKILL.md' && isSafeSkillRelativePath(file.path))
    if (sourceExtras.length !== plannedExtras.size || sourceExtras.some((file) => !plannedExtras.has(file.path))) {
      throw new Error('The source changed since the preview — plan again.')
    }
    const toWrite = writableSkillFiles(files, op.extraFiles)
    const changes = op.replaceBundle ? skillFileChanges(currentFiles ?? [], toWrite) : undefined
    const incoming = changes?.filter(file => file.change !== 'removed') ?? classifySkillFiles(toWrite)
    if (op.origin && op.acknowledged !== true && incoming.some(file => file.runnable || file.binary)) {
      throw new Error('This skill carries files that can run or are binary. Read the list and acknowledge it before installing.')
    }
    if (changes && (changes.length !== op.files?.length || changes.some((file, index) => {
      const reviewed = op.files?.[index]
      return !reviewed || (['path', 'change', 'bytes', 'runnable', 'binary'] as const).some(key => file[key] !== reviewed[key])
    }))) {
      throw new Error('The update file list changed since the preview — plan again.')
    }
    if (op.action !== 'replace' && !op.replaceBundle && op.flat !== true) {
      const reason = updatedSkillBundleRefusal(currentFiles ?? [], toWrite)
      if (reason !== undefined) throw new Error(reason)
    }
    const writeRoot = op.flat === true ? dirname(op.targetPath) : op.targetPath
    // Check every destination before the first write. A replacement removes
    // the old tree, so only its parent directory survives that operation.
    if (op.action === 'replace' || op.replaceBundle) checkSkillWriteParents(dirname(op.targetPath), op.targetPath)
    else for (const file of toWrite) {
      checkSkillWriteParents(writeRoot, op.flat === true ? op.targetPath : join(op.targetPath, file.path))
    }
    if (op.backup && existsNow) {
      backupPath = backupHome(context.libraryDir, op.name)
      await mkdir(dirname(backupPath), { recursive: true })
      await cp(op.targetPath, backupPath, { recursive: true })
    }
    if ((op.action === 'replace' || op.replaceBundle) && existsNow) {
      await rm(op.targetPath, { recursive: true, force: true })
    }

    if (op.flat === true) {
      await writeSkillFile(op.targetPath, Buffer.from(content))
    } else {
      for (const file of toWrite) {
        const to = join(op.targetPath, file.path)
        checkSkillWriteParents(op.targetPath, to)
        await writeSkillFile(to, file.bytes, file.mode)
      }
    }
    await withLock(resolve(context.libraryDir, 'manifest.json'), async () => {
      const saveManifest = await LibraryManifest.load(context.libraryDir)
      const installedAt = Date.now()
      saveManifest.record({
        kind: 'skill',
        name: op.name,
        path: op.targetPath,
        digest: digestOf(content),
        bundle: currentSkillBundleDigest(op.targetPath)!,
        at: installedAt,
        ...(op.sourcePath !== undefined ? { source: op.sourcePath } : {}),
        ...(op.origin ? { origin: { url: op.origin.url, ref: op.origin.ref, commit: op.origin.commit, path: op.origin.path, installedAt } } : {}),
      })
      await saveManifest.save()
    })
    return { id: op.id, outcome: 'done', ...(backupPath !== undefined ? { backupPath } : {}) }
  }

  // MCP: the file is read fresh, the guard is checked against it, and the
  // edit is written atomically beside it.
  const table = ((): { format: 'json' | 'toml'; key: string; dialect: McpDialect | null } => {
    for (const [brand, locations] of Object.entries(LOCATIONS)) {
      for (const spec of locations.mcp) {
        const resolved = locate(spec, context.home, context.cwd)
        if (resolved === op.targetPath) {
          return { format: spec.format, key: spec.key, dialect: dialectFor(brand) }
        }
      }
    }
    throw new Error('The target is not a configuration file this library manages.')
  })()

  return withLock(resolve(op.targetPath), async () => {
    let text: string | null = null
    let mode = 0o600
    let current: Awaited<ReturnType<typeof open>> | undefined
    try {
      current = await open(op.targetPath, constants.O_RDONLY | constants.O_NONBLOCK)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (current) {
      try {
        const stats = await current.stat()
        if (!stats.isFile()) throw new Error('The MCP configuration is not a regular file.')
        mode = stats.mode & 0o777
        text = await current.readFile('utf8')
      } finally { await current.close() }
    }
    const raw = readRawMcpEntry(text, table.format, table.key, op.name)
    const currentDigest = raw === null ? null : digestOf(raw)
    if (currentDigest !== op.guardDigest) {
      throw new Error('The declaration changed since the preview — plan again to see what is there now.')
    }
    if (!canRestoreMcp(raw, table.format, op.name)) throw new Error(UNRESTORABLE_TOML)
    const currentManifest = await LibraryManifest.load(context.libraryDir)
    if (raw !== null) {
      const who = ownership(currentManifest, 'mcp', op.targetPath, op.name, digestOf(raw))
      if (who !== 'ours' && !op.backup) {
        throw new Error('This declaration was not written by HarnessDesk and the operation carries no backup.')
      }
    }

    let spec: McpServerSpec | null = null
    if (op.action !== 'remove') {
      if (op.content === undefined) throw new Error('The operation carries nothing to write.')
      let parsed: unknown
      try {
        parsed = JSON.parse(op.content)
      } catch {
        throw new Error('The operation carries an unreadable declaration.')
      }
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('The operation carries an invalid declaration.')
      }
      // The name is the op's, never the wire content's: the TOML header, the
      // guard digest, the manifest record and the audit line all key on
      // `op.name`, so a `content` naming a different server would write a table
      // none of them could find, remove, or own.
      spec = { ...(parsed as McpServerSpec), name: op.name }
      if (table.dialect === null) throw new Error('No dialect is known for this configuration file.')
      const hostable = canHostMcp(table.dialect, spec)
      if (!hostable.ok) throw new Error(hostable.reason)
    }

    const next = applyMcpEdit(text, table.format, table.key, op.name, spec, table.dialect ?? 'claude')
    if (op.backup && raw !== null) {
      backupPath = `${backupHome(context.libraryDir, op.name)}.txt`
      await mkdir(dirname(backupPath), { recursive: true })
      await writeFile(backupPath, `${op.targetPath}\n\n${raw}\n`, { mode: 0o600, flag: 'wx' })
    }

    await mkdir(dirname(op.targetPath), { recursive: true })
    const tmp = `${op.targetPath}.harnessdesk-tmp-${randomUUID()}`
    const replacement = await open(tmp, 'wx', mode & 0o600)
    try {
      try {
        await replacement.writeFile(next)
        await replacement.chmod(mode)
      } finally { await replacement.close() }
      await rename(tmp, op.targetPath)
    } finally {
      await rm(tmp, { force: true }).catch(() => {})
    }

    await withLock(resolve(context.libraryDir, 'manifest.json'), async () => {
      const saveManifest = await LibraryManifest.load(context.libraryDir)
      if (op.action === 'remove') {
        saveManifest.forget('mcp', op.targetPath, op.name)
      } else {
        const written = readRawMcpEntry(next, table.format, table.key, op.name)
        saveManifest.record({
          kind: 'mcp',
          name: op.name,
          path: op.targetPath,
          digest: digestOf(written ?? ''),
          at: Date.now(),
          ...(op.sourcePath !== undefined ? { source: op.sourcePath } : {}),
        })
      }
      await saveManifest.save()
    })
    return { id: op.id, outcome: 'done', ...(backupPath !== undefined ? { backupPath } : {}) }
  })
}

/**
 * The planned operations, performed in order, one result each. `skip` and
 * `refuse` come back as `skipped` with their reason — they are part of the
 * record, not silently dropped.
 */
export const applyLibrary = async (
  ops: readonly LibraryPlannedOp[],
  context: WriteContext,
): Promise<readonly LibraryOpResult[]> => {
  const manifest = await LibraryManifest.load(context.libraryDir)
  const full = {
    libraryDir: context.libraryDir,
    home: context.home ?? homedir(),
    cwd: context.cwd,
  }
  const results: LibraryOpResult[] = []
  for (const op of ops) {
    if (op.action === 'skip' || op.action === 'refuse') {
      results.push({ id: op.id, outcome: 'skipped', ...(op.reason !== undefined ? { detail: op.reason } : {}) })
      continue
    }
    if (!validSkillName(op.name) || basename(op.targetPath) === '') {
      results.push({ id: op.id, outcome: 'failed', detail: 'Not a name a directory can carry.' })
      continue
    }
    try {
      results.push(await applyOne(op, manifest, full))
    } catch (error) {
      results.push({
        id: op.id,
        outcome: 'failed',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return results
}
