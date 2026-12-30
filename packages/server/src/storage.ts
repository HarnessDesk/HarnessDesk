import { join } from 'node:path'
import type { StorageUsage } from '@harnessdesk/protocol'
import type { SessionIndex } from './session-index.js'
import { lstat, readdir } from './plain-fs.js'
import { diskBytes } from './storage-walk.js'
import { canonicalPath, worktreePathKey } from './path-identity.js'
import { isSetAside } from './worktree-removal.js'

const HOUR = 3_600_000
/** Nobody works in a kept worktree, so its size holds longer. */
const KEPT_FOR = 24 * HOUR

interface Tree { readonly path: string; readonly folder: string; /** Its path as the kept conversation names it. */ readonly kept?: string; readonly size?: { readonly bytes: number; readonly at: number } }

const absent = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

/**
 * What takes up space. Counts, files and the sizes known from before are answered
 * at once. A worktree without a size, or with an old one, is measured afterwards,
 * one after the other, and each is told when it is ready.
 */
export class Storage {
  #running: Promise<void> | null = null
  readonly #ending = new AbortController()
  constructor(private readonly index: SessionIndex, private readonly home: string,
    private readonly changed: (usage: StorageUsage) => void,
    private readonly walk: (root: string, signal: AbortSignal) => Promise<number> = diskBytes) {}

  async usage(): Promise<StorageUsage> {
    if (!this.#running && !this.#ending.signal.aborted) {
      // Let the answer go before a walk begins.
      this.#running = new Promise<void>(resolve => setImmediate(resolve)).then(() => this.#measure())
        .catch(() => {}).finally(() => { this.#running = null })
    }
    return this.#read(true)
  }

  /** A worktree went: the figures without it. Nothing is measured for that. */
  refresh(): void { void this.#tell(this.#running !== null) }

  async close(): Promise<void> { this.#ending.abort(); await this.#running }

  async #tell(computing: boolean): Promise<void> {
    if (this.#ending.signal.aborted) return
    const usage = await this.#read(computing).catch(() => null)
    if (usage && !this.#ending.signal.aborted) this.changed(usage)
  }

  /** Every worktree folder, with the size known of exactly this folder. */
  async #trees(): Promise<readonly Tree[]> {
    const home = join(this.home, 'worktrees'), known = this.index.worktreeSizes(), kept = this.#keptPaths(), trees: Tree[] = []
    for (const container of await readdir(home, { withFileTypes: true }).catch(error => { if (absent(error)) return []; throw error })) {
      if (!container.isDirectory()) continue
      for (const entry of await readdir(join(home, container.name), { withFileTypes: true }).catch(error => { if (absent(error)) return []; throw error })) {
        if (!entry.isDirectory() || isSetAside(entry.name)) continue
        const path = join(home, container.name, entry.name), info = await lstat(path).catch(() => null)
        if (!info) continue
        // Another folder can take the place of one that went; its number and its beginning tell them apart.
        const folder = `${info.ino}:${info.birthtimeMs}`, size = known.get(path)
        const record = kept.get(worktreePathKey(canonicalPath(path)))
        trees.push({ path, folder, ...(record === undefined ? {} : { kept: record }), ...(size?.folder === folder ? { size } : {}) })
      }
    }
    const here = new Set(trees.map(tree => tree.path))
    for (const path of known.keys()) if (!here.has(path)) this.index.sizeWorktree(path, null)
    return trees
  }

  #keptPaths(): ReadonlyMap<string, string> {
    return new Map(this.index.storageWorktrees().filter(row => row.state === 'kept').map(row => [worktreePathKey(canonicalPath(row.path)), row.path]))
  }

  async #measure(): Promise<void> {
    const signal = this.#ending.signal, tried = new Set<string>()
    while (!signal.aborted) {
      const now = Date.now()
      // The ones nobody knows come first, then the oldest.
      const next = (await this.#trees()).filter(tree => !tried.has(tree.path) && (!tree.size || now - tree.size.at > (tree.kept ? KEPT_FOR : HOUR)))
        .sort((a, b) => (a.size?.at ?? 0) - (b.size?.at ?? 0))[0]
      if (!next || signal.aborted) break
      tried.add(next.path)
      const bytes = await this.walk(next.path, signal).catch(() => null)
      if (signal.aborted) return
      if (bytes !== null) this.index.sizeWorktree(next.path, { folder: next.folder, bytes, at: Date.now() })
      await this.#tell(true)
    }
    if (tried.size) await this.#tell(false)
  }

  async #read(computing: boolean): Promise<StorageUsage> {
    const size = async (name: string) => { try { return (await lstat(join(this.home, name))).size } catch (error) { if (absent(error)) return 0; throw error } }
    let database: StorageUsage['database'], snapshots: StorageUsage['snapshots'], worktrees: StorageUsage['worktrees']
    try {
      let bytes = 0
      for (const suffix of ['', '-wal', '-shm']) bytes += await size(`sessions.sqlite${suffix}`)
      database = { bytes }
    } catch (error) { database = { bytes: 0, error: messageOf(error) } }
    try {
      const files: { name: string; bytes: number }[] = []
      for (const name of (await readdir(this.home)).filter(name => /^sessions-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name)).sort().reverse()) files.push({ name, bytes: await size(name) })
      snapshots = { count: files.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0), files }
    } catch (error) { snapshots = { count: 0, bytes: 0, files: [], error: messageOf(error) } }
    const kept = this.#keptPaths()
    try {
      const trees = await this.#trees(), known = trees.filter(tree => tree.size)
      const unmeasured = trees.length - known.length
      worktrees = { count: trees.length, kept: kept.size, bytes: known.reduce((sum, tree) => sum + tree.size!.bytes, 0),
        // Measuring a known one again changes nothing a person waits for.
        computing: computing && unmeasured > 0, unmeasured,
        sizes: known.flatMap(({ kept, size }) => kept === undefined ? [] : [{ path: kept, bytes: size!.bytes }]) }
    } catch (error) { worktrees = { count: 0, kept: kept.size, bytes: 0, computing: false, unmeasured: 0, sizes: [], error: messageOf(error) } }
    return { database, snapshots, cachedPreviews: this.index.storageCache(), worktrees }
  }
}
