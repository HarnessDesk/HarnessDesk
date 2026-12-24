import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

/**
 * What the person agreed to when they installed each plugin.
 *
 * The host holds an installed plugin to its manifest, and the manifest lives
 * inside the plugin's own directory, where a plugin that reaches the file
 * system can rewrite it. So the host keeps its own record of the manifest the
 * person saw, outside the plugins directory, and a plugin whose manifest no
 * longer matches that record does not start until the person agrees again.
 *
 * The record is a digest of the manifest file's bytes. Any change, a widened
 * permission or a reworded description, counts: the host does not try to
 * decide which edits a person would have minded.
 */

/** Where the record lives: beside the plugins directory, never inside it. */
export const consentPath = (pluginsDirectory: string): string =>
  join(dirname(resolve(pluginsDirectory)), 'plugin-consent.json')

/**
 * - `agreed`: the manifest is the one the person agreed to.
 * - `recorded`: there was no record yet (installed before the record existed), so this one is now it.
 * - `changed`: the manifest differs from the one agreed to; the plugin must not start.
 */
export type ConsentCheck = 'agreed' | 'recorded' | 'changed'

/** One installed copy of a plugin: where it came from, and the digest of its manifest. A built-in one has no digest: it is part of HarnessDesk. */
export interface PluginCopy {
  readonly source: string
  readonly manifest?: string
}

/**
 * The copies of one plugin that a yes to call it covers: all from one source,
 * each named by the digest of the manifest the person was shown with that
 * yes. A copy they were not shown is not covered, whatever put it there: an
 * update, or going back to an earlier one.
 */
export interface AgreedCall {
  readonly source: string
  /** Absent for a built-in plugin, which changes with HarnessDesk. */
  readonly manifests?: readonly string[]
}

/** How many copies of one plugin a yes keeps: the newest shown. */
const AGREED_COPIES = 8
const DIGEST = /^[0-9a-f]{64}$/

/** Whether a yes to call a plugin covers the copy of it that is here now. */
export const coversCopy = (agreed: AgreedCall | undefined, now: PluginCopy | undefined): boolean => {
  if (!agreed || !now || agreed.source !== now.source) return false
  if (now.source === 'builtin') return true
  return now.manifest !== undefined && agreed.manifests?.includes(now.manifest) === true
}

/** A yes for one copy, as it was shown. */
export const agreedCopy = (copy: PluginCopy): AgreedCall =>
  ({ source: copy.source, ...(copy.manifest === undefined ? {} : { manifests: [copy.manifest] }) })

export interface ConsentEntry {
  readonly manifest: string
  /**
   * The manifest agreed to for the copy the last install replaced, which is
   * kept for rollback (`installer.ts`): a rollback puts that copy back only
   * while its manifest is still this one.
   */
  readonly previous?: string
  /** Where this copy was installed from (`pluginSourceKey`), as the person was shown it. */
  readonly source?: string
  /**
   * The copies of each plugin this one may call that the person was shown
   * when they agreed, by that plugin's id. A call to any other copy, from
   * another source or with another manifest, is refused.
   */
  readonly calls?: Readonly<Record<string, AgreedCall>>
  /** `source` and `calls` of the copy kept for rollback. */
  readonly earlier?: Pick<ConsentEntry, 'source' | 'calls'>
}
type Entry = ConsentEntry

/** What a yes is bound to besides the manifest: see `ConsentEntry`. */
export type ConsentBinding = Pick<ConsentEntry, 'source' | 'calls'>

const boundTo = (entry: ConsentBinding | undefined): ConsentBinding => ({
  ...(entry?.source !== undefined ? { source: entry.source } : {}),
  ...(entry?.calls && Object.keys(entry.calls).length > 0 ? { calls: { ...entry.calls } } : {}),
})

/** The entry a rollback writes: the kept copy's, with this one kept in its place. Null when nothing is kept. */
export const rolledBack = (entry: ConsentEntry | undefined): ConsentEntry | null =>
  entry?.previous === undefined ? null
    : { manifest: entry.previous, ...boundTo(entry.earlier), previous: entry.manifest, earlier: boundTo(entry) }

const readAgreedCall = (value: unknown): AgreedCall | null => {
  const { source, manifests } = (typeof value === 'object' && value !== null ? value : {}) as { source?: unknown; manifests?: unknown }
  if (typeof source !== 'string') return null
  if (!Array.isArray(manifests)) return { source }
  return { source, manifests: manifests.filter((one): one is string => typeof one === 'string' && DIGEST.test(one)).slice(-AGREED_COPIES) }
}

/** A binding as it was written, or nothing: one that does not read only means the calls it covered are refused. */
const readBinding = (value: unknown): ConsentBinding => {
  const { source, calls } = (typeof value === 'object' && value !== null ? value : {}) as { source?: unknown; calls?: unknown }
  const kept = typeof calls === 'object' && calls !== null && !Array.isArray(calls)
    ? Object.entries(calls).flatMap(([id, one]) => { const read = readAgreedCall(one); return read ? [[id, read] as const] : [] }) : []
  return {
    ...(typeof source === 'string' ? { source } : {}),
    ...(kept.length > 0 ? { calls: Object.fromEntries(kept) } : {}),
  }
}

/**
 * The digest of a manifest file's bytes: what the install dialog shows the
 * person, what the install is held to, and what this record keeps.
 */
export const manifestDigest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

const digest = manifestDigest

export class ConsentRecord {
  /** Writes are serialised: plugins start in parallel, and two read-modify-writes would lose one. */
  #queue: Promise<unknown> = Promise.resolve()

  constructor(readonly path: string) {}

  /**
   * Records `manifest`, the digest of the manifest the person was shown and
   * agreed to, for `id`. The digest comes from that dialog, never from the
   * installed copy: a copy that differs from what was shown is then a changed
   * manifest, and does not start.
   *
   * Resolves to the digest it replaced, if there was one, so a caller whose
   * next step fails can put it back with `restore`.
   *
   * `bound` is what else that yes covers: where the package came from, and
   * the plugins it may call.
   */
  record(id: string, manifest: string, bound: ConsentBinding = {}): Promise<string | undefined> {
    return this.#serialised(async () => {
      const entries = await this.#read()
      const before = entries[id]
      const previous = before?.manifest
      entries[id] = { manifest, ...boundTo(bound), ...(previous !== undefined ? { previous, earlier: boundTo(before) } : {}) }
      await this.#write(entries)
      return previous
    })
  }

  /** Everything recorded for `id`, so a caller whose next step fails can put all of it back with `put`. */
  async entry(id: string): Promise<ConsentEntry | undefined> {
    return (await this.#read())[id]
  }

  /** Writes `entry` for `id` as it is, or forgets `id` when it is undefined. */
  put(id: string, entry: ConsentEntry | undefined): Promise<void> {
    if (entry === undefined) return this.forget(id)
    return this.#serialised(async () => {
      const entries = await this.#read()
      entries[id] = {
        manifest: entry.manifest, ...boundTo(entry),
        ...(entry.previous !== undefined ? { previous: entry.previous, earlier: boundTo(entry.earlier) } : {}),
      }
      await this.#write(entries)
    })
  }

  /**
   * Adds a copy of `called` to those `id` may call: the person was shown both
   * when they installed that copy. `caller` is the copy of `id` they were
   * shown; if it is another one by now, by its manifest or by where it came
   * from, nothing is added. Nor is a copy from another source than the one
   * `id` was agreed to call: that takes a new yes to `id`.
   */
  bindCall(id: string, called: string, copy: PluginCopy, caller: PluginCopy): Promise<void> {
    return this.#serialised(async () => {
      const entries = await this.#read()
      const entry = entries[id]
      // An entry with no source is from before one was kept; every install since keeps it.
      if (!entry || entry.manifest !== caller.manifest || (entry.source ?? caller.source) !== caller.source) return
      const agreed = Object.hasOwn(entry.calls ?? {}, called) ? entry.calls![called] : undefined
      if (agreed && agreed.source !== copy.source) return
      const manifests = copy.manifest === undefined ? undefined
        : [...(agreed?.manifests ?? []).filter((one) => one !== copy.manifest), copy.manifest].slice(-AGREED_COPIES)
      entries[id] = { ...entry, calls: { ...entry.calls, [called]: { source: copy.source, ...(manifests ? { manifests } : {}) } } }
      await this.#write(entries)
    })
  }

  /** Puts back what `record` replaced: the earlier digest, or no entry at all. */
  restore(id: string, previous: string | undefined): Promise<void> {
    if (previous === undefined) return this.forget(id)
    return this.record(id, previous).then(() => undefined)
  }

  /**
   * Whether `manifest`, the bytes of the manifest about to be started, is
   * still the one agreed to for `id`. The caller passes the bytes it parsed,
   * so the check and the permissions it starts with describe the same file.
   */
  check(id: string, manifest: Uint8Array): Promise<ConsentCheck> {
    return this.#serialised(async () => {
      const entries = await this.#read()
      const now = digest(manifest)
      const entry = entries[id]
      if (!entry) {
        entries[id] = { manifest: now }
        await this.#write(entries)
        return 'recorded'
      }
      return entry.manifest === now ? 'agreed' : 'changed'
    })
  }

  /**
   * Whether `manifest` is exactly the one agreed to for `id`, without
   * recording anything: a missing entry is not agreement. For checks made
   * while the plugin runs, where a first-time record would be a grant.
   */
  async matches(id: string, manifest: Uint8Array): Promise<boolean> {
    const entry = (await this.#read())[id]
    return entry !== undefined && entry.manifest === digest(manifest)
  }

  /**
   * Whether `digest` is the digest of the manifest agreed to for `id`, without
   * recording anything. For a manifest read elsewhere, such as the folder a
   * plugin was installed from, before it is copied in.
   */
  async agreedTo(id: string, digest: string): Promise<boolean> {
    const entry = (await this.#read())[id]
    return entry !== undefined && entry.manifest === digest
  }

  /** Forgets `id`, when it is uninstalled. */
  forget(id: string): Promise<void> {
    return this.#serialised(async () => {
      const entries = await this.#read()
      if (!(id in entries)) return
      delete entries[id]
      await this.#write(entries)
    })
  }

  #serialised<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work, work)
    this.#queue = next.catch(() => undefined)
    return next
  }

  async #read(): Promise<Record<string, Entry>> {
    let raw: string
    try {
      raw = await readFile(this.path, 'utf8')
    } catch (error) {
      // Only a record that does not exist yet is empty. One that cannot be
      // read is not: treating it as empty would record whatever manifest is
      // on disk now as the one agreed to.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Object.create(null) as Record<string, Entry>
      throw new Error(`The plugin consent record at ${this.path} cannot be read: ${(error as Error).message}`)
    }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error(`${this.path} is not a consent record.`)
    }
    // No prototype: a plugin may be called `constructor`, and its absent
    // entry must read as absent, not as what every object inherits.
    const out = Object.create(null) as Record<string, Entry>
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      const manifest = (value as { manifest?: unknown } | null)?.manifest
      // An entry that is there but unreadable is not an absent one: dropped,
      // the next check would record whatever manifest is on disk as agreed.
      if (typeof manifest !== 'string' || !DIGEST.test(manifest)) {
        throw new Error(`${this.path} has an entry for "${id}" that is not a consent record.`)
      }
      // The kept copy's manifest: one that does not read only means no rollback is offered.
      const previous = (value as { previous?: unknown }).previous
      out[id] = {
        manifest, ...readBinding(value),
        ...(typeof previous === 'string' && DIGEST.test(previous) ? { previous, earlier: readBinding((value as { earlier?: unknown }).earlier) } : {}),
      }
    }
    return out
  }

  async #write(entries: Record<string, Entry>): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    // Written beside and renamed over, so a crash mid-write leaves the old record, not half of one.
    const temporary = `${this.path}.${randomUUID()}.tmp`
    await writeFile(temporary, `${JSON.stringify(entries, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, this.path)
  }
}
