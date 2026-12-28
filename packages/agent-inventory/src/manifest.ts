import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type { LibraryKind, LibrarySkillOrigin } from '@harnessdesk/protocol'

/**
 * Provenance as a manifest, not a symlink.
 *
 * One JSON file records every copy the write path has ever produced: the
 * path it wrote, the digest of the bundle as written, and (for fetched
 * skills) the public repository, ref, commit and path it came from. A matching
 * path and bundle mean the copy is still ours and may be updated or removed; a changed
 * definition or supporting file means a person edited it since,
 * and the install path must stand back. **Nothing without an entry here is
 * ever written over by an install.** The explicit resolve and remove flows
 * may replace foreign copies, and they carry a backup precisely because this
 * file cannot vouch for what they replace.
 * Legacy skill entries vouch only for a lone definition, never its extras.
 *
 * No symlinks, no Windows junctions, and nothing breaks when an agent
 * rewrites its own directory — the manifest just stops matching, which *is*
 * the signal.
 */

export interface ManifestEntry {
  readonly kind: LibraryKind
  readonly name: string
  /** The bundle directory or flat file; for MCP, the configuration file. */
  readonly path: string
  /** Digest of the definition as this app last wrote it. */
  readonly digest: string
  /** Full skill bundle as last written, including retained supporting files. */
  readonly bundle?: string
  readonly at: number
  /** Where the content came from, for the audit trail's benefit. */
  readonly source?: string
  readonly origin?: LibrarySkillOrigin
}

interface ManifestFile {
  readonly version: 1
  readonly entries: readonly ManifestEntry[]
}

/** MCP entries share a file, so the name is part of the identity; skills' path is unique. */
const keyOf = (kind: LibraryKind, path: string, name: string): string =>
  // A JSON tuple, not a delimiter-joined string: it cannot collide (the
  // encoder escapes), and unlike a NUL separator it keeps this source a
  // text file that git can diff and review.
  kind === 'mcp' ? JSON.stringify(['mcp', path, name]) : JSON.stringify(['skill', path])

/** Every entry in the file that is one, or a throw for a file that is not the manifest. */
const entriesOf = ({ entries: listed }: Record<string, unknown>): Map<string, ManifestEntry> => {
  if (!Array.isArray(listed)) throw new TypeError('Not a list of what the Library installed')
  const entries = new Map<string, ManifestEntry>()
  for (const entry of listed as ManifestEntry[]) {
    if (
      (entry?.kind === 'skill' || entry?.kind === 'mcp') &&
      typeof entry?.name === 'string' &&
      typeof entry?.path === 'string' &&
      typeof entry?.digest === 'string' &&
      (entry.bundle === undefined || typeof entry.bundle === 'string')
    ) {
      const { origin, ...rest } = entry
      const validOrigin = origin && typeof origin.url === 'string' && typeof origin.ref === 'string' &&
        typeof origin.commit === 'string' && /^[a-f0-9]{40}$/i.test(origin.commit) && typeof origin.path === 'string'
      let storedOrigin = origin
      if (validOrigin && origin) {
        const { installedAt, ...source } = origin
        storedOrigin = { ...source, ...(typeof installedAt === 'number' && Number.isFinite(installedAt) && installedAt > 0 ? { installedAt } : {}) }
      }
      entries.set(keyOf(entry.kind, entry.path, entry.name), { ...rest, ...(validOrigin ? { origin: storedOrigin } : {}) })
    }
  }
  return entries
}

/** How the host reads and writes a file it keeps for the person: see the server's `home-file.ts`, which it hands in. */
export interface SavedFiles {
  /** Undefined for a missing file, and for a damaged one once it is put aside. Throws for one that cannot be read. */
  read<T>(file: string, parse: (text: string) => T): Promise<T | undefined>
  /** The object in it. Throws for damage, and for one a newer HarnessDesk saved, which stays as it is. */
  record(file: string, text: string): Record<string, unknown>
  write(file: string, data: string): Promise<void>
}

export class LibraryManifest {
  /** Without a host nothing is put aside: a file that is there and cannot be used is an error, never an empty list. */
  static files: SavedFiles = {
    read: async (file, parse) => {
      const text = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error })
      return text === undefined ? undefined : parse(text)
    },
    record: (file, text) => {
      const value = JSON.parse(text) as Record<string, unknown> | null
      if (typeof value !== 'object' || value === null) throw new TypeError('Not a list of what the Library installed')
      if (typeof value['version'] === 'number' && value['version'] > 1) throw new Error(`${file} was saved by a newer HarnessDesk.`)
      return value
    },
    write: async (file, data) => {
      await mkdir(dirname(file), { recursive: true })
      const temporary = `${file}.harnessdesk-tmp-${randomUUID()}`
      try {
        await writeFile(temporary, data, { flag: 'wx', flush: true })
        await rename(temporary, file)
      } finally {
        await rm(temporary, { force: true }).catch(() => {})
      }
    },
  }

  readonly #file: string
  readonly #entries = new Map<string, ManifestEntry>()

  private constructor(file: string) {
    this.#file = file
  }

  static async load(directory: string): Promise<LibraryManifest> {
    const manifest = new LibraryManifest(join(directory, 'manifest.json'))
    for (const [key, entry] of await LibraryManifest.files.read(manifest.#file, text => entriesOf(LibraryManifest.files.record(manifest.#file, text))) ?? []) manifest.#entries.set(key, entry)
    return manifest
  }

  find(kind: LibraryKind, path: string, name: string): ManifestEntry | undefined {
    return this.#entries.get(keyOf(kind, path, name))
  }

  record(entry: ManifestEntry): void {
    this.#entries.set(keyOf(entry.kind, entry.path, entry.name), entry)
  }

  forget(kind: LibraryKind, path: string, name: string): void {
    this.#entries.delete(keyOf(kind, path, name))
  }

  /** Written atomically: a torn manifest vouches for copies it never saw. */
  async save(): Promise<void> {
    const body: ManifestFile = {
      version: 1,
      entries: [...this.#entries.values()].sort((a, b) => a.path.localeCompare(b.path)),
    }
    await LibraryManifest.files.write(this.#file, `${JSON.stringify(body, null, 2)}\n`)
  }
}
