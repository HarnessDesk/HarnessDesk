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
 * The header must never break because of this: a read that failed is no repositories and a `problem`, nothing thrown.
 */

interface Shown {
  readonly repositories: ProjectRepositories | null
  readonly problem: string | null
}
const NOTHING: Shown = { repositories: null, problem: null }

interface Entry {
  shown: Shown
  /** The read in flight, which every hook that mounts meanwhile waits on. */
  reading: Promise<void> | null
  /** Counts what was published, so a read that left before it cannot overwrite a newer answer. */
  generation: number
  readonly listeners: Set<() => void>
}

const entries = new WeakMap<AppStore, Map<string, Entry>>()

const entryOf = (store: AppStore, root: string): Entry => {
  let roots = entries.get(store)
  if (!roots) entries.set(store, roots = new Map())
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
const read = (store: AppStore, root: string): Promise<void> => {
  const entry = entryOf(store, root)
  if (entry.reading) return entry.reading
  const started = entry.generation
  const reading = (async () => {
    try {
      const repositories = await store.transport.request('workspace/repositories/read', { root })
      if (!isRepositories(repositories)) throw new Error('The host did not say which repositories this project links.')
      if (entry.generation === started) publish(entry, { repositories, problem: null })
    } catch (error) {
      if (entry.generation === started) publish(entry, { repositories: null, problem: said(error) })
    } finally {
      entry.reading = null
    }
  })()
  entry.reading = reading
  return reading
}

/** Gives a saved answer to the folder it was saved under, and to every other spelling the host calls the same project. */
const saved = (store: AppStore, root: string, repositories: ProjectRepositories): void => {
  const own = entryOf(store, root)
  for (const entry of entries.get(store)!.values()) {
    if (entry === own || entry.shown.repositories?.anchor === repositories.anchor) publish(entry, { repositories, problem: null })
  }
}

export const useProjectRepositories = (root: string | null) => {
  const store = useStore()
  const subscribe = useCallback((listener: () => void) => {
    if (!root) return () => {}
    const { listeners } = entryOf(store, root)
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, [store, root])
  const shown = useSyncExternalStore(subscribe, () => root ? entryOf(store, root).shown : NOTHING)
  useEffect(() => {
    if (root) void read(store, root)
  }, [store, root])
  const save = useCallback(async (paths: readonly string[]): Promise<ProjectRepositories> => {
    if (!root) throw new Error('No project folder is open.')
    const repositories = await store.transport.request('workspace/repositories/set', { root, paths: [...paths] })
    saved(store, root, repositories)
    return repositories
  }, [store, root])
  return useMemo(() => ({ ...shown, save }), [shown, save])
}
