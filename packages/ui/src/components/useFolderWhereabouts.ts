import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { FolderWhereabouts, WorkspaceEntry } from '@harnessdesk/protocol'

import { useSnapshot, useStore } from '../state/context'
import type { AppStore } from '../state/store'

/**
 * Whether the folders the desk knows are still where it recorded them (`workspace/locate`).
 *
 * The sidebar's project heading, its menu, Settings › Workspaces and a project's page all ask about the same folders,
 * so the answers are kept here, per window (`AppStore`), and the paths asked in one moment go to the host as one
 * request. The host reads only the disk, so a folder that is gone is never asked of Git. Answers are asked again when
 * the recent folders change, which is when a folder was opened, located or forgotten. A host that cannot answer
 * leaves no answer, and every surface then behaves as it did before there was one.
 */

class Whereabouts {
  readonly #answers = new Map<string, FolderWhereabouts>()
  readonly #stale = new Set<string>()
  readonly #asking = new Set<string>()
  readonly #queued = new Set<string>()
  readonly #listeners = new Set<() => void>()
  #basis: readonly WorkspaceEntry[] | null = null
  #version = 0
  #scheduled = false

  constructor(private readonly store: AppStore) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  readonly version = (): number => this.#version

  get(path: string): FolderWhereabouts | undefined {
    return this.#answers.get(path)
  }

  /** A new list of recent folders makes every answer worth asking again; the old one is shown meanwhile. */
  sync(basis: readonly WorkspaceEntry[]): void {
    if (this.#basis === basis) return
    if (this.#basis !== null) for (const path of this.#answers.keys()) this.#stale.add(path)
    this.#basis = basis
  }

  want(paths: readonly string[]): void {
    for (const path of paths) {
      if (this.#asking.has(path) || (this.#answers.has(path) && !this.#stale.has(path))) continue
      this.#queued.add(path)
    }
    // Every hook that asks in this moment joins one request.
    if (this.#queued.size > 0 && !this.#scheduled) {
      this.#scheduled = true
      queueMicrotask(() => this.#flush())
    }
  }

  #flush(): void {
    this.#scheduled = false
    if (this.#queued.size === 0) return
    const paths = [...this.#queued]
    this.#queued.clear()
    for (const path of paths) {
      this.#asking.add(path)
      this.#stale.delete(path)
    }
    // Every path asked is answered, so a surface waiting on its answer never waits forever: a path the host did not
    // answer (a host without the method, a failed request) is `unknown`, and the surface goes on as before.
    const settle = (answers: unknown) => {
      for (const path of paths) this.#asking.delete(path)
      const given = Array.isArray(answers) ? answers as readonly FolderWhereabouts[] : []
      for (const path of paths) {
        const answer = given.find(one => one && one.path === path)
        if (answer) this.#answers.set(path, answer)
        else if (!this.#answers.has(path)) this.#answers.set(path, { path, state: 'unknown' })
      }
      this.#version += 1
      for (const listener of this.#listeners) listener()
    }
    void Promise.resolve()
      .then(() => this.store.transport.request('workspace/locate', { paths }))
      .then(settle, () => settle(null))
  }
}

const windows = new WeakMap<AppStore, Whereabouts>()
const whereaboutsOf = (store: AppStore): Whereabouts => {
  let known = windows.get(store)
  if (!known) windows.set(store, known = new Whereabouts(store))
  return known
}

/** Where each named folder is now, once the host has said. A null path asks nothing. */
export const useFolderWhereabouts = (paths: readonly (string | null | undefined)[]): ((path: string | null | undefined) => FolderWhereabouts | undefined) => {
  const store = useStore()
  const workspaces = useSnapshot().workspaces
  const known = whereaboutsOf(store)
  useSyncExternalStore(known.subscribe, known.version)
  const asked = paths.filter((path): path is string => typeof path === 'string' && path.length > 0)
  const key = asked.join('\0')
  useEffect(() => {
    known.sync(workspaces)
    if (key) known.want(key.split('\0'))
  }, [known, key, workspaces])
  return useCallback((path: string | null | undefined) => path ? known.get(path) : undefined,
    // The version is read so the answer function changes when an answer does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [known, known.version()])
}
