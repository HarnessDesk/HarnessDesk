import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { pluginIdOfOwner } from '@harnessdesk/protocol'

import { ArtifactStore } from './artifact-store.js'
import { capabilityBroker, type StoreRequest } from './capabilities.js'
import { defineProposal, type ProposalScope } from './proposals.js'
import type { HostRuntime, RegisteredPlugin } from './runtime.js'

/**
 * `ctx.store`: a small keyed store of a plugin's own, one for each project.
 *
 * What a plugin needs to remember between its runs — a cursor, the state of a
 * piece of work, what it has already handled — had nowhere to go: its settings
 * are the person's, an artifact is a file made for a person, and a file in the
 * checkout is a change to the project. The desk keeps this for it, in the
 * desk's own data folder, so it outlives the process, a settings change and a
 * restart.
 *
 * Which plugin and which project a call is for is the host's to say, never the
 * caller's: the plugin is the one the host registered, and the project is the
 * one the call's checkout belongs to, so every worktree of a repository shares
 * one store and no plugin can name another's. It takes the `storage` grant.
 *
 * It is small on purpose (`PLUGIN_STORE_LIMITS`): one JSON record is read whole
 * and written whole. Files belong in `ctx.artifacts`, or in a job's own folder.
 */
export const STORE_PROPOSAL = 'store'

export const PLUGIN_STORE_LIMITS = {
  /** Characters in a key. */
  keyChars: 200,
  /** Bytes of JSON in one value. */
  valueBytes: 256 * 1024,
  /** Keys in one project's store. */
  keys: 1_000,
  /** Bytes of keys and values together in one project's store. */
  totalBytes: 4 * 1024 * 1024,
} as const

/** A key: letters and digits first, then also `.`, `_`, `:`, `/` and `-`. */
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/
const FILE_VERSION = 1

export interface StoreApi {
  /** The value kept under a key, or undefined when there is none. */
  get<T = unknown>(key: string): Promise<T | undefined>
  /** Keeps a JSON value under a key, in place of what was there. It is on disk when this resolves. */
  set(key: string, value: unknown): Promise<void>
  /** Removes a key. False when there was none. */
  delete(key: string): Promise<boolean>
  /** Every key, sorted; with `prefix`, those that start with it. */
  keys(prefix?: string): Promise<readonly string[]>
}

export interface PluginStoreOptions {
  /** The folder the desk keeps every plugin's store in. */
  readonly directory: string
  /**
   * The project a checkout belongs to, so that its worktrees share one store.
   * Null when there is no telling, which refuses the call: a guess would start
   * a second store for the same project. The checkout itself when left out.
   */
  readonly projectOf?: (checkout: string) => Promise<string | null>
  readonly now?: () => number
  /** Makes a rename durable, where the host has a way to. */
  readonly syncDirectory?: (directory: string) => Promise<void>
  /** Makes a plugin's folder, and the link to it durable. A plain `mkdir` when left out. */
  readonly ensureDirectory?: (directory: string) => Promise<void>
  /** Told of a record that was not whole, and where its copy was saved before the store started again empty. */
  readonly onDamaged?: (report: { readonly plugin: string; readonly file: string; readonly saved: string }) => void
}

const checkKey = (key: unknown): string => {
  if (typeof key !== 'string' || key.length > PLUGIN_STORE_LIMITS.keyChars || !KEY.test(key)) {
    throw new Error(`A key is 1 to ${PLUGIN_STORE_LIMITS.keyChars} letters, digits, ".", "_", ":", "/" and "-", starting with a letter or a digit.`)
  }
  return key
}

const formatBytes = (bytes: number): string => bytes >= 1024 * 1024 ? `${bytes / 1024 / 1024} MB` : `${bytes / 1024} KB`

/** A value as the JSON it is kept as, or the reason it cannot be. */
export const storeJson = (value: unknown): string => {
  let json: string | undefined
  try {
    json = JSON.stringify(value)
  } catch (error) {
    throw new Error(`ctx.store keeps JSON values only: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (json === undefined) throw new Error('ctx.store keeps JSON values only; delete a key to forget it.')
  return json
}

interface Loaded {
  readonly plugin: string
  readonly project: string | null
  readonly folder: string
  readonly file: string
  /** Each value as its JSON text, so no caller holds the object another one reads. */
  entries: ReadonlyMap<string, string>
}

export class PluginStore {
  readonly #options: PluginStoreOptions
  readonly #loaded = new Map<string, Loaded>()
  readonly #serial = new Map<string, Promise<void>>()

  constructor(options: PluginStoreOptions) {
    this.#options = options
  }

  async get(plugin: string, checkout: string | null, key: string): Promise<string | undefined> {
    checkKey(key)
    return this.#on(plugin, checkout, async (store) => store.entries.get(key))
  }

  async keys(plugin: string, checkout: string | null, prefix = ''): Promise<readonly string[]> {
    return this.#on(plugin, checkout, async (store) => [...store.entries.keys()].filter((key) => key.startsWith(prefix)).sort())
  }

  /** `json` is the value's JSON text, read here again: it may have come from a plugin's process. */
  async set(plugin: string, checkout: string | null, key: string, json: string): Promise<void> {
    checkKey(key)
    const checkSize = (value: string): void => {
      if (Buffer.byteLength(value) <= PLUGIN_STORE_LIMITS.valueBytes) return
      throw new Error(`A value in ctx.store is at most ${formatBytes(PLUGIN_STORE_LIMITS.valueBytes)} of JSON. Put a file in ctx.artifacts instead.`)
    }
    checkSize(json)
    let text: string
    try {
      text = JSON.stringify(JSON.parse(json))
    } catch {
      throw new Error('ctx.store keeps JSON values only.')
    }
    // Again as it is kept: 1e20 is written out in full.
    checkSize(text)
    await this.#on(plugin, checkout, async (store) => {
      if (store.entries.get(key) === text) return
      const next = new Map(store.entries).set(key, text)
      if (next.size > PLUGIN_STORE_LIMITS.keys) throw new Error(`ctx.store keeps at most ${PLUGIN_STORE_LIMITS.keys} keys for one project. Delete some first.`)
      let total = 0
      for (const [name, value] of next) total += Buffer.byteLength(name) + Buffer.byteLength(value)
      if (total > PLUGIN_STORE_LIMITS.totalBytes) throw new Error(`ctx.store keeps at most ${formatBytes(PLUGIN_STORE_LIMITS.totalBytes)} for one project. Delete some first.`)
      await this.#write(store, next)
    })
  }

  async delete(plugin: string, checkout: string | null, key: string): Promise<boolean> {
    checkKey(key)
    return this.#on(plugin, checkout, async (store) => {
      const next = new Map(store.entries)
      if (!next.delete(key)) return false
      await this.#write(store, next)
      return true
    })
  }

  /**
   * Forgets everything a plugin kept, for every project: what uninstalling it
   * does, so a different package installed later under the same id starts
   * with nothing of it. A call made before it is finished first, so none
   * writes after it.
   */
  async clear(plugin: string): Promise<void> {
    await this.#serially(plugin, async () => {
      const folder = this.#folder(plugin)
      for (const [file, store] of this.#loaded) if (store.folder === folder) this.#loaded.delete(file)
      await rm(folder, { recursive: true, force: true })
    })
  }

  /**
   * Whether `clear` would delete anything, in any project. Throws when a
   * record cannot be read, which is not the same as there being nothing.
   */
  async holds(plugin: string): Promise<boolean> {
    return this.#serially(plugin, async () => {
      const folder = this.#folder(plugin)
      const names = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      for (const name of names) {
        if (name.endsWith('.tmp')) continue
        // What is not a record is the copy kept of a damaged one.
        if (!name.endsWith('.json') || readRecord(await readFile(join(folder, name), 'utf8'), plugin).size > 0) return true
      }
      return false
    })
  }

  /** A plugin's folder is named by its id's hash: two ids a disk would read as one never share it. */
  #folder(plugin: string): string {
    return join(this.#options.directory, createHash('sha256').update(plugin).digest('hex').slice(0, 32))
  }

  async #on<T>(plugin: string, checkout: string | null, work: (store: Loaded) => Promise<T>): Promise<T> {
    // The place in the queue is taken now, before the project is known: two
    // writes keep the order they were made in, and `clear` waits for both.
    const finding = checkout === null ? Promise.resolve(null) : this.#options.projectOf ? this.#options.projectOf(checkout) : Promise.resolve(checkout)
    finding.catch(() => undefined)
    return this.#serially(plugin, async () => {
      const project = await finding
      if (checkout !== null && project === null) throw new Error('The desk could not tell which project this folder belongs to, so it has no store for it.')
      return work(await this.#load(plugin, project))
    })
  }

  /** One at a time for each plugin: two writes racing on one record would lose one of them. */
  #serially<T>(plugin: string, work: () => Promise<T>): Promise<T> {
    const next = (this.#serial.get(plugin) ?? Promise.resolve()).then(work)
    const settled = next.then(() => undefined, () => undefined)
    this.#serial.set(plugin, settled)
    void settled.then(() => { if (this.#serial.get(plugin) === settled) this.#serial.delete(plugin) })
    return next
  }

  async #load(plugin: string, project: string | null): Promise<Loaded> {
    const folder = this.#folder(plugin)
    const file = join(folder, `${ArtifactStore.projectKey(project ?? undefined)}.json`)
    const held = this.#loaded.get(file)
    if (held) return held
    let entries: ReadonlyMap<string, string>
    try {
      entries = readRecord(await readFile(file, 'utf8'), plugin)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') entries = new Map()
      else if (error instanceof DamagedRecord) {
        // What is there is kept beside it before anything is written over it; when it cannot be, nothing is written.
        const saved = `${file}.damaged-${this.#options.now?.() ?? Date.now()}`
        await copyFile(file, saved)
        entries = new Map()
        try {
          this.#options.onDamaged?.({ plugin, file, saved })
        } catch {
          // Telling is not keeping.
        }
      } else throw error
    }
    const store: Loaded = { plugin, project, folder, file, entries }
    this.#loaded.set(file, store)
    return store
  }

  /** The whole record, written beside itself and renamed over: a crash leaves the old one or the new one. */
  async #write(store: Loaded, entries: ReadonlyMap<string, string>): Promise<void> {
    await (this.#options.ensureDirectory?.(store.folder) ?? mkdir(store.folder, { recursive: true, mode: 0o700 }))
    const temporary = `${store.file}.${randomUUID()}.tmp`
    const values = Object.fromEntries([...entries].map(([key, json]) => [key, JSON.parse(json) as unknown]))
    try {
      const handle = await open(temporary, 'wx', 0o600)
      try {
        await handle.writeFile(`${JSON.stringify({ version: FILE_VERSION, plugin: store.plugin, project: store.project, entries: values })}\n`)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(temporary, store.file)
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined)
      throw error
    }
    store.entries = entries
    await this.#options.syncDirectory?.(store.folder)
  }
}

/** A record that is there and is not one this store wrote whole. */
class DamagedRecord extends Error {}

const readRecord = (text: string, plugin: string): ReadonlyMap<string, string> => {
  let stored: unknown
  try {
    stored = JSON.parse(text)
  } catch {
    throw new DamagedRecord('The record is not whole.')
  }
  const record = typeof stored === 'object' && stored !== null ? stored as { version?: unknown; plugin?: unknown; entries?: unknown } : {}
  if (typeof record.version === 'number' && record.version > FILE_VERSION) {
    // Not damage, and not ours to start over: the version that wrote it can still read it.
    throw new Error('A newer HarnessDesk wrote what this plugin keeps; update HarnessDesk to use it.')
  }
  if (record.version !== FILE_VERSION || record.plugin !== plugin || typeof record.entries !== 'object' || record.entries === null || Array.isArray(record.entries)) {
    throw new DamagedRecord('The record is not one this store wrote.')
  }
  return new Map(Object.entries(record.entries).map(([key, value]) => [key, JSON.stringify(value)]))
}

// ---------------------------------------------------------------- the service

let kept: PluginStore | null = null

/** Sets the desk's store, once per process, as `setPluginSecretVault` does for secrets. */
export const setPluginStore = (next: PluginStore | null): void => {
  kept = next
}

/** Whether a plugin has anything kept, in any project. Null when it cannot be told. */
export const pluginStoreHolds = async (plugin: string): Promise<boolean | null> =>
  kept ? kept.holds(plugin).catch(() => null) : false

/** Forgets what an uninstalled plugin kept. Nothing to do on a host that keeps no store. */
export const clearPluginStore = async (plugin: string): Promise<void> => {
  await kept?.clear(plugin)
}

/**
 * One call of a plugin's `ctx.store`, for the plugin the host registered, in
 * the project of the checkout the call runs in. Run in the host's process for
 * a built-in, and by the parent for a plugin in a process of its own.
 */
export const storeCall = async (runtime: HostRuntime, owner: RegisteredPlugin, request: StoreRequest): Promise<unknown> => {
  owner.gate.assertStorage()
  if (!kept) throw new Error('This host keeps no plugin data.')
  const plugin = pluginIdOfOwner(String(owner.instanceId))
  const checkout = runtime.workspace.root
  switch (request.method) {
    // The JSON text, or null for no such key: a value of `null` is the text "null".
    case 'get': return (await kept.get(plugin, checkout, request.key)) ?? null
    case 'set': return void await kept.set(plugin, checkout, request.key, request.json)
    case 'delete': return kept.delete(plugin, checkout, request.key)
    case 'keys': return kept.keys(plugin, checkout, request.prefix)
  }
}

declare module './proposals.js' {
  interface ProposedApis {
    /**
     * A small keyed store of the plugin's own for the project its call runs
     * in, kept by the desk across restarts: `get`, `set`, `delete` and `keys`,
     * JSON values. Requires the `storage` permission. See `plugin-store.ts`.
     */
    readonly store: StoreApi
  }
}

const storeFor = (scope: ProposalScope): StoreApi => {
  const call = async (request: StoreRequest): Promise<unknown> => {
    // Refused here first, in words, before anything leaves a plugin's process; the parent asks again.
    scope.gate.assertStorage()
    const broker = capabilityBroker()
    return broker ? broker.call({ kind: 'store', ...request }) : storeCall(scope.runtime, scope.registered, request)
  }
  return Object.freeze({
    async get<T = unknown>(key: string): Promise<T | undefined> {
      const json = await call({ method: 'get', key: checkKey(key) })
      return typeof json === 'string' ? JSON.parse(json) as T : undefined
    },
    async set(key: string, value: unknown): Promise<void> {
      await call({ method: 'set', key: checkKey(key), json: storeJson(value) })
    },
    async delete(key: string): Promise<boolean> {
      return await call({ method: 'delete', key: checkKey(key) }) === true
    },
    async keys(prefix?: string): Promise<readonly string[]> {
      return await call({ method: 'keys', ...(prefix === undefined ? {} : { prefix: String(prefix) }) }) as readonly string[]
    },
  })
}

defineProposal(STORE_PROPOSAL, 'A small keyed store of the plugin’s own for each project, kept by the desk: ctx.store.', storeFor)
