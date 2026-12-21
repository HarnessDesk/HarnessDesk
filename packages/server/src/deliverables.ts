import { constants } from 'node:fs'
import { open, realpath, stat, type FileHandle } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { pathWithin, type ArtifactStore } from '@harnessdesk/cordis-host'
import {
  DESK_HOST_TOOL_OWNER,
  RUN_RECORD_LIMITS,
  contributionId,
  pluginInstanceId,
  type CapabilityContribution,
  type CapabilityRegistry,
  type ContributionId,
  type ContributionKind,
  type ExtensionEvent,
  type HookInvocation,
  type HookVerdict,
  type PluginInstance,
  type RunRecordFile,
  type RunRecordTurnRef,
  type ScopeQuery,
  type ToolContribution,
  type ToolResult,
} from '@harnessdesk/protocol'
import { runRecordPlacement, type RunRecord } from './run-record.js'

/**
 * An agent names the files it finished (`deliver_files`).
 *
 * The desk's own tool, not a plugin's: it is offered to every runtime whose
 * sessions take the desk's tools (`capabilities.pluginTools`), from the one
 * registry every runtime is handed, inside the ceiling gate like any tool.
 * Each named file must be a file inside the conversation's project; the
 * desk keeps a copy as an artifact of the turn and writes one `delivered`
 * line, by reference, to the project's run record. Nothing in the project
 * changes and nothing leaves the machine.
 *
 * What the agent names is untrusted: every path is checked for shape, then
 * resolved through the file system on both sides, opened without following a
 * link at its end, and resolved again once open — the same file, still inside
 * — before a byte is read. One bad name refuses the whole call, so a turn's
 * delivery is all of what it named or none of it.
 */

/** The host owns this tool; a colon is never in a plugin's id. */
export const DESK_TOOL_OWNER = pluginInstanceId(DESK_HOST_TOOL_OWNER)
export const DELIVER_FILES = contributionId('harnessdesk:deliver_files')
/** The artifact owner delivered files are kept under: no plugin can answer to it. */
export const DELIVERED_OWNER = 'harnessdesk:delivered'
/** How long a delivered file's copy is kept. Its line in the run record stays. */
const KEPT_DAYS = 30
/** The most one call keeps, all its files together. */
export const DELIVERY_MAX_BYTES = 2 * 1024 ** 3

const NOT_IN_TURN = 'Files are delivered from a running turn.'
const NO_PROJECT = 'This conversation has no project folder to deliver files from.'

export const DELIVER_FILES_TOOL: ToolContribution = {
  kind: 'tool',
  id: DELIVER_FILES,
  owner: DESK_TOOL_OWNER,
  revision: 1,
  scope: { kind: 'global' },
  namespace: 'harnessdesk',
  name: 'deliver_files',
  title: 'Deliver files',
  description:
    'Hand the person the finished files this turn produced, as its deliverables. Name each file by its path in the project; ' +
    'a relative path starts at your working folder. The desk keeps a copy of each and lists it, with this turn, in the ' +
    "project's run record. Use it for the finished results that were asked for, not for every file you touched. " +
    `At most ${RUN_RECORD_LIMITS.deliveredFiles} files a call; folders are not accepted.`,
  inputSchema: {
    type: 'object',
    properties: {
      files: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: RUN_RECORD_LIMITS.pathChars },
        minItems: 1,
        maxItems: RUN_RECORD_LIMITS.deliveredFiles,
        description: 'Paths of the finished files.',
      },
    },
    required: ['files'],
    additionalProperties: false,
  },
}

/** Where a conversation's delivered files may come from, as the host admits it. */
export interface DeliveryPlace {
  /** The checkout the conversation's tool calls are held to. */
  readonly root: string
  /** The conversation's working folder, which a relative path starts at when it is inside `root`. */
  readonly cwd: string
}

export interface DeliveriesOptions {
  /** Whether a runtime's sessions take the desk's tools. */
  readonly offered: (runtime: string) => boolean
  /** The checkout a running turn's call may deliver from, or undefined when it may not deliver. */
  readonly place: (scope: ScopeQuery) => Promise<DeliveryPlace | undefined>
  readonly store: () => ArtifactStore
  readonly record: RunRecord
  readonly commitOf: (root: string) => Promise<string | null>
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

/** The paths a call named, checked for shape, each once; or the reason the call is refused. */
export const deliveryPaths = (args: unknown): readonly string[] | string => {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return 'Name the files to deliver in "files".'
  const extra = Object.keys(args).filter((key) => key !== 'files')
  if (extra.length > 0) return `Unexpected field ${extra[0]!.replace(CONTROL, '').slice(0, 40)}.`
  const files = (args as { files?: unknown }).files
  if (!Array.isArray(files) || files.length === 0) return 'Name the files to deliver in "files".'
  if (files.length > RUN_RECORD_LIMITS.deliveredFiles) return `At most ${RUN_RECORD_LIMITS.deliveredFiles} files a call.`
  const out: string[] = []
  for (const file of files) {
    if (typeof file !== 'string' || file.length === 0 || file.length > RUN_RECORD_LIMITS.pathChars || CONTROL.test(file)) {
      return `Each file is a path of 1 to ${RUN_RECORD_LIMITS.pathChars} characters, without control characters.`
    }
    if (!out.includes(file)) out.push(file)
  }
  return out
}

class Refusal extends Error {}

/** A delivered path as it is written down: the agent's own words, made printable. */
const shown = (path: string): string => path.replace(CONTROL, '').slice(0, 200)
const notAFile = (path: string): string => `${shown(path)} is not a file. Pack a folder into one file first.`

/**
 * Opens one named file for reading, or refuses: inside `root` on both sides
 * of every link, a regular file, and the same file after the open as before.
 */
const openDelivered = async (root: string, base: string, path: string): Promise<{ handle: FileHandle; real: string; size: number }> => {
  const target = isAbsolute(path) ? resolve(path) : resolve(base, path)
  if (!pathWithin(root, target)) throw new Refusal(`${shown(path)} is outside the project.`)
  const real = await realpath(target).catch(() => { throw new Refusal(`No file at ${shown(path)}.`) })
  if (!pathWithin(root, real)) throw new Refusal(`${shown(path)} is outside the project.`)
  // A pipe, socket or device is refused before it is opened, and the open never waits on one that appears in its place.
  const before = await stat(real).catch(() => { throw new Refusal(`No file at ${shown(path)}.`) })
  if (!before.isFile()) throw new Refusal(notAFile(path))
  const handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch((error: NodeJS.ErrnoException) => {
    throw new Refusal(error.code === 'ELOOP' || error.code === 'EMLINK' ? `${shown(path)} changed while it was being delivered.` : `No file at ${shown(path)}.`)
  })
  try {
    const info = await handle.stat({ bigint: true })
    if (!info.isFile()) throw new Refusal(notAFile(path))
    const again = await realpath(target).catch(() => null)
    const named = again !== null && pathWithin(root, again) ? await stat(again, { bigint: true }).catch(() => null) : null
    if (!named || named.dev !== info.dev || named.ino !== info.ino) throw new Refusal(`${shown(path)} changed while it was being delivered.`)
    return { handle, real, size: Number(info.size) }
  } catch (error) {
    await handle.close().catch(() => undefined)
    throw error
  }
}

/** The desk's side of `deliver_files`. */
export class Deliveries {
  constructor(private readonly options: DeliveriesOptions) {}

  offered(runtime: string | undefined): boolean {
    return runtime !== undefined && this.options.offered(runtime)
  }

  async deliver(args: unknown, scope: ScopeQuery): Promise<ToolResult> {
    const paths = deliveryPaths(args)
    if (typeof paths === 'string') return { ok: false, error: paths }
    if (!scope.runtime || !scope.sessionId || !scope.turnId) return { ok: false, error: NOT_IN_TURN }
    const turn: RunRecordTurnRef = { runtime: String(scope.runtime), sessionId: String(scope.sessionId), turnId: String(scope.turnId) }
    const place = await this.options.place(scope)
    if (!place) return { ok: false, error: NO_PROJECT }
    const root = await realpath(place.root).catch(() => null)
    if (root === null) return { ok: false, error: NO_PROJECT }
    const cwd = await realpath(place.cwd).catch(() => null)
    const base = cwd !== null && pathWithin(root, cwd) ? cwd : root
    const project = await this.options.record.projectOf(root)
    if (project === null) return { ok: false, error: NO_PROJECT }
    const placement = await runRecordPlacement(base)
    const top = placement && pathWithin(placement.top, root) ? placement.top : root
    const opened: { handle: FileHandle; real: string; size: number; path: string }[] = []
    try {
      for (const path of paths) {
        const file = await openDelivered(root, base, path)
        opened.push({ ...file, path })
      }
      // The same file named twice, by two spellings, is delivered once.
      const unique = opened.filter((file, index) => opened.findIndex((other) => other.real === file.real) === index)
      if (unique.reduce((sum, file) => sum + file.size, 0) > DELIVERY_MAX_BYTES) {
        return { ok: false, error: `These files come to more than ${DELIVERY_MAX_BYTES / 1024 ** 3} GB together, the most one call keeps. Deliver fewer at a time.` }
      }
      const commit = await this.options.commitOf(root).catch(() => null)
      const store = this.options.store()
      const files: RunRecordFile[] = []
      for (const file of unique) {
        const name = file.real.split(sep).pop() ?? 'file'
        const facts = await store.put({
          plugin: DELIVERED_OWNER,
          project,
          name,
          ...(commit ? { commit } : {}),
          retention: { days: KEPT_DAYS },
          source: { handle: file.handle },
        }).catch((error: unknown) => {
          // A copy already kept stays until its 30 days are up; with no line in the record, nothing names it.
          throw new Refusal(`The desk could not keep ${shown(file.path)}: ${error instanceof Error ? error.message : String(error)}`)
        })
        files.push({ path: relative(top, file.real).split(sep).join('/'), artifact: facts.reference, size: facts.size, sha256: facts.sha256 })
      }
      await this.options.record.delivered(turn, project, commit, files)
      const listed = files.map((file) => `${file.path} (${file.artifact})`).join(', ')
      return { ok: true, content: [{ type: 'text', text: `Delivered ${files.length === 1 ? 'one file' : `${files.length} files`}: ${listed}.\n${JSON.stringify({ delivered: files })}` }] }
    } catch (error) {
      if (error instanceof Refusal) return { ok: false, error: error.message }
      throw error
    } finally {
      for (const file of opened) await file.handle.close().catch(() => undefined)
    }
  }
}

/**
 * The registry every runtime is handed, with `deliver_files` among its tools
 * for a runtime whose sessions take the desk's tools. Everything else passes
 * through untouched.
 */
export class DeliveryRegistry implements CapabilityRegistry {
  constructor(private readonly inner: CapabilityRegistry, private readonly deliveries: () => Deliveries | null) {}

  list<K extends ContributionKind>(kind: K, query?: ScopeQuery): readonly Extract<CapabilityContribution, { kind: K }>[] {
    const listed = this.inner.list(kind, query)
    if (kind !== 'tool' || !this.deliveries()?.offered(query?.runtime)) return listed
    return [...listed, DELIVER_FILES_TOOL as Extract<CapabilityContribution, { kind: K }>]
  }

  plugins(): readonly PluginInstance[] { return this.inner.plugins() }

  invokeTool(id: ContributionId, args: unknown, scope: ScopeQuery): Promise<ToolResult> {
    if (id !== DELIVER_FILES) return this.inner.invokeTool(id, args, scope)
    const deliveries = this.deliveries()
    if (!deliveries?.offered(scope.runtime)) return Promise.resolve({ ok: false, error: 'That tool is not offered here.' })
    return deliveries.deliver(args, scope)
  }

  runHooks(invocation: HookInvocation): Promise<HookVerdict> { return this.inner.runHooks(invocation) }
  resolveContext(query: ScopeQuery): Promise<readonly { label: string; text: string }[]> { return this.inner.resolveContext(query) }
  subscribe(listener: (event: ExtensionEvent) => void): () => void { return this.inner.subscribe(listener) }
}
