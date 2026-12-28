import { AsyncLocalStorage } from 'node:async_hooks'
import { realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { errnoOf, NOTHING_HERE } from './errno.js'

interface PathComputation {
  paths: Map<string, string> | null
  gone: Map<string, boolean | undefined> | null
}
const computations = new AsyncLocalStorage<PathComputation>()

/**
 * One read computation shares folder identities, including after an await.
 * A new computation starts fresh: no TTL or watcher can leave a renamed,
 * removed or retargeted folder cached for the next list/event. Detached work
 * inherits the scope, but cannot keep its cache alive after the read ends.
 * Unchanged-location admission checks must still use realpath directly.
 */
export const withCanonicalPaths = <T>(read: () => T): T => {
  if (computations.getStore()?.paths) return read()
  const scope: PathComputation = { paths: new Map(), gone: new Map() }
  const clear = () => { scope.paths = null; scope.gone = null }
  return computations.run(scope, () => {
    try {
      const result = read()
      if (result instanceof Promise) return result.finally(clear) as T
      clear()
      return result
    } catch (error) {
      clear()
      throw error
    }
  })
}

/**
 * Compare folder identity without changing its saved spelling. Seats use
 * canonical paths, while rooms and older records can retain an alias.
 * Missing historical folders keep their lexical identity. This is not an
 * admission check: callers enforcing an unchanged canonical location must
 * still compare the saved path with its current realpath directly.
 */
export const canonicalPath = (path: string): string => {
  const paths = computations.getStore()?.paths
  const cached = paths?.get(path)
  if (cached !== undefined) return cached
  let canonical: string
  try {
    canonical = realpathSync.native(path)
    // A native-resolved endpoint is already canonical in this computation.
    paths?.set(canonical, canonical)
  } catch {
    canonical = resolve(path)
  }
  paths?.set(path, canonical)
  return canonical
}

/** The same for a folder that may be gone or moved aside for a moment: what is left of its path is resolved. */
export const canonicalPlace = (path: string): string => {
  const whole = resolve(path), up = dirname(whole)
  if (up === whole) return whole
  try { return realpathSync.native(whole) } catch { return join(canonicalPlace(up), basename(whole)) }
}

export const sameCanonicalPath = (left: string, right: string): boolean =>
  left === right || canonicalPath(left) === canonicalPath(right)

export const pathWithin = (root: string, path: string): boolean => {
  const fromRoot = relative(root, path)
  return fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot)
}

/** Worktree metadata contains canonical paths. Git's Windows spelling can vary. */
export const worktreePathKey = (path: string): string =>
  process.platform === 'win32' ? path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : path

/** Canonical POSIX paths are exact; only Windows folds separators and casing. */
export const samePath = (a: string, b: string): boolean => worktreePathKey(a) === worktreePathKey(b)

/** Whether `path` is `root` or inside it, compared as worktree metadata is: separators and case on Windows. */
export const worktreePathWithin = (root: string, path: string): boolean => {
  const base = worktreePathKey(root)
  const key = worktreePathKey(path)
  return key === base || key.startsWith(`${base}/`)
}

/** One existence check per root in a list/event, refreshed by the next read. */
export const folderGoneAt = (root: string): boolean | undefined => {
  if (!root) return undefined
  const cache = computations.getStore()?.gone
  if (cache?.has(root)) return cache.get(root)
  let gone: boolean | undefined
  try {
    gone = !statSync(realpathSync.native(root)).isDirectory()
  } catch (error) {
    // Permission or I/O failures do not prove a folder was deleted.
    if (NOTHING_HERE.has(errnoOf(error))) gone = true
  }
  cache?.set(root, gone)
  return gone
}
