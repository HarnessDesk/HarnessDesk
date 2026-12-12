import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import type { ProjectRepositories } from '@harnessdesk/protocol'
import { useStore } from '../state/context'
import type { AppStore } from '../state/store'

/**
 * The repositories of one project folder, as the host knows them, for every part of the window that shows them.
 *
 * The sidebar's header, the first-open question and the project's page all ask about the same folder, and whichever
 * of them saves must be seen by the others at once, not on their next read. So the answer is kept here, per window
 * (`AppStore`) and per folder, and each hook only watches it: a hook that mounts while another is already reading
 * waits for that read rather than starting its own, and a save answers every hook of the same project, however its
 * folder was spelled, because the host names the project's folder in its answer (`anchor`).
 *
 * A reader that only counts the linked repositories (`discover: false`, the sidebar's heading) is answered by the host
 * without a search of the folder, which is a walk of every child, and its `found` is empty because none was looked for.
 * That is not "nothing found", so such an answer is kept apart from the full one: a reader that wants the folder searched
 * never sees it, and a save, which the host answers in full, is given to both.
 *
 * The header must never break because of this: a read that failed is a `problem`, nothing thrown, and the last answer
 * (none, before there was one) stays.
 */

interface Shown {
  readonly repositories: ProjectRepositories | null
  readonly problem: string | null
}
const NOTHING: Shown = { repositories: null, problem: null }

/** How long a read is waited on. A read the host never answered is not joined forever: the next to ask starts its own. */
export const READ_PATIENCE_MS = 15_000

interface Reading {
  promise: Promise<void>
  readonly at: number
}

interface Entry {
  shown: Shown
  /** The read in flight, which every hook that mounts meanwhile waits on. */
  reading: Reading | null
  /** Counts what was published, so a read that left before it cannot overwrite a newer answer. */
  generation: number
  readonly listeners: Set<() => void>
}

/** What one window of the app knows: the answers that searched the folder, and those that only counted the linked ones. */
interface Known {
  readonly full: Map<string, Entry>
  readonly counted: Map<string, Entry>
}
const windows = new WeakMap<AppStore, Known>()

const knownBy = (store: AppStore): Known => {
  let known = windows.get(store)
  if (!known) windows.set(store, known = { full: new Map(), counted: new Map() })
  return known
}

const entryOf = (store: AppStore, root: string, discover: boolean): Entry => {
  const roots = discover ? knownBy(store).full : knownBy(store).counted
  let entry = roots.get(root)
  if (!entry) roots.set(root, entry = { shown: NOTHING, reading: null, generation: 0, listeners: new Set() })
  return entry
}

const publish = (entry: Entry, shown: Shown): void => {
  entry.shown = shown
  entry.generation += 1
  for (const listener of [...entry.listeners]) listener()
}

const said = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** A host that answers with something else than a project's repositories is a read that failed. */
const isRepositories = (value: unknown): value is ProjectRepositories =>
  typeof value === 'object' && value !== null && Array.isArray((value as ProjectRepositories).members)

/** Reads the folder's repositories, or joins the read that is already on its way. */
const read = (store: AppStore, root: string, discover: boolean): Promise<void> => {
  const entry = entryOf(store, root, discover)
  const now = Date.now()
  if (entry.reading && now - entry.reading.at < READ_PATIENCE_MS) return entry.reading.promise
  const started = entry.generation
  const reading: Reading = { promise: Promise.resolve(), at: now }
  // Set before the call, so that an answer that comes at once is the read's own; one that a newer read or a save has overtaken is not.
  entry.reading = reading
  const current = () => entry.reading === reading && entry.generation === started
  reading.promise = (async () => {
    try {
      const repositories = await store.transport.request('workspace/repositories/read', discover ? { root } : { root, discover: false })
      if (!isRepositories(repositories)) throw new Error('The host did not say which repositories this project links.')
      if (current()) publish(entry, { repositories, problem: null })
    } catch (error) {
      if (current()) publish(entry, { repositories: entry.shown.repositories, problem: said(error) })
    } finally {
      if (entry.reading === reading) entry.reading = null
    }
  })()
  return reading.promise
}

/** Gives a saved answer to the entry it was saved under, and to every other spelling the host calls the same project. */
const saved = (store: AppStore, own: Entry, repositories: ProjectRepositories): void => {
  const { full, counted } = knownBy(store)
  for (const entry of [...full.values(), ...counted.values()]) {
    if (entry === own || entry.shown.repositories?.anchor === repositories.anchor) publish(entry, { repositories, problem: null })
  }
}

export const useProjectRepositories = (root: string | null, options: { readonly discover?: boolean } = {}) => {
  const store = useStore()
  const discover = options.discover !== false
  const subscribe = useCallback((listener: () => void) => {
    if (!root) return () => {}
    const { listeners } = entryOf(store, root, discover)
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, [store, root, discover])
  const shown = useSyncExternalStore(subscribe, () => root ? entryOf(store, root, discover).shown : NOTHING)
  useEffect(() => {
    if (root) void read(store, root, discover)
  }, [store, root, discover])
  const save = useCallback(async (paths: readonly string[]): Promise<ProjectRepositories> => {
    if (!root) throw new Error('No project folder is open.')
    const repositories = await store.transport.request('workspace/repositories/set', { root, paths: [...paths] })
    saved(store, entryOf(store, root, discover), repositories)
    return repositories
  }, [store, root, discover])
  return useMemo(() => ({ ...shown, save }), [shown, save])
}
