import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { basename, dirname } from 'node:path'
import { promisify } from 'node:util'

import { LibraryManifest, readLibrary, type InventoryAgent } from '@harnessdesk/agent-inventory'
import type { Library, LibrarySkillOrigin, LibrarySkillUpdate } from '@harnessdesk/protocol'

import { gitFiltersOff, HARDENED_GIT_CONFIG } from './git-hardening.js'
import type { LibrarySources } from './library-sources.js'
import { HomeFileReadError, readSavedFile, savedRecord, writeHomeFile } from './home-file.js'

// The Library's own list follows the one rule for every file this desk keeps for the person.
LibraryManifest.files = { read: readSavedFile, record: savedRecord, write: writeHomeFile }

const run = promisify(execFile)

/**
 * Whether the last commit has this file as it is on disk. A conversation in
 * its own worktree is cut from that commit, so a project `.mcp.json` that is
 * new, ignored or edited since never reaches it (#2414). Null when the file is
 * committed as it is, is outside a repository, or Git could not say: the
 * sheet then says nothing rather than guess.
 */
export const commitStateOf = async (path: string): Promise<'untracked' | 'changed' | null> => {
  const cwd = dirname(path)
  try {
    const filters = await gitFiltersOff(cwd)
    const { stdout } = await run('git', ['-C', cwd, ...HARDENED_GIT_CONFIG, ...filters,
      'status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=all', '--', basename(path),
    ], { timeout: 5_000, maxBuffer: 64 * 1024 })
    const code = stdout.slice(0, 2)
    if (code === '') return null
    return code === '??' || code === '!!' ? 'untracked' : 'changed'
  } catch {
    return null
  }
}

const sourceKey = (origin: LibrarySkillOrigin | undefined): string => JSON.stringify(origin && [origin.url, origin.ref, origin.commit, origin.path])

/** Explicit checks live with this host, never in the manifest or the read path. */
export class LibraryUpdates {
  readonly #checks = new Map<string, LibrarySkillUpdate>()

  constructor(
    readonly libraryDir: string,
    readonly sources: Pick<LibrarySources, 'check'>,
    readonly home: string = homedir(),
    readonly commitState: (path: string) => Promise<'untracked' | 'changed' | null> = commitStateOf,
  ) {}

  async check(agents: readonly InventoryAgent[], names?: readonly string[]): Promise<readonly LibrarySkillUpdate[]> {
    // The disk scan establishes which manifest copies are still installed.
    const library = await readLibrary(agents.map(({ id, brand, inventoryProfile }) => ({ id, brand, ...(inventoryProfile ? { inventoryProfile } : {}) })), { home: this.home })
    const manifest = await LibraryManifest.load(this.libraryDir)
    const results: LibrarySkillUpdate[] = []
    const checked = new Map<string, ReturnType<LibrarySources['check']>>()
    for (const entry of library.entries) {
      if (entry.kind !== 'skill' || (names !== undefined && !names.includes(entry.name))) continue
      for (const copy of entry.copies) {
        if (copy.hollow) continue
        const origin = manifest.find('skill', copy.path, entry.name)?.origin
        if (!origin) continue
        const key = sourceKey(origin)
        let pending = checked.get(key)
        if (!pending) { pending = this.sources.check(origin); checked.set(key, pending) }
        const result = await pending
        for (const runtime of copy.readBy) {
          const update = { name: entry.name, runtime, origin, ...result }
          this.#checks.set(JSON.stringify([copy.path, runtime]), update)
          results.push(update)
        }
      }
    }
    return results
  }

  async read(agents: readonly InventoryAgent[], params: { readonly cwd?: string }): Promise<Library> {
    const library = await readLibrary(agents, { ...params, home: this.home })
    // The Library shows what is on the disk. Without its own list it only does not say where a skill came from.
    const manifest = await LibraryManifest.load(this.libraryDir).catch((error: unknown) => {
      if (!(error instanceof HomeFileReadError)) throw error
      return null
    })
    let changed = false
    // Only project MCP files: a user-scope file is read from the home folder, never from a worktree.
    const projectMcp = params.cwd === undefined ? [] : [...new Set(library.entries.flatMap(entry =>
      entry.kind === 'mcp' ? entry.copies.filter(copy => copy.scope === 'project' && !copy.hollow).map(copy => copy.path) : []))]
    const commitStates = new Map(await Promise.all(projectMcp.map(async path => [path, await this.commitState(path)] as const)))
    const entries = library.entries.map(entry => {
      if (entry.kind === 'mcp') {
        if (!entry.copies.some(copy => commitStates.get(copy.path))) return entry
        changed = true
        return { ...entry, copies: entry.copies.map(copy => {
          const uncommitted = commitStates.get(copy.path)
          return uncommitted ? { ...copy, uncommitted } : copy
        }) }
      }
      if (entry.kind !== 'skill') return entry
      const copies = entry.copies.map(copy => {
        const origin = !copy.hollow && manifest?.find('skill', copy.path, entry.name)?.origin
        if (!origin) return copy
        const { url, ref, commit, path, installedAt } = origin
        return { ...copy, origin: { url, ref, commit, path, ...(installedAt !== undefined ? { installedAt } : {}) } }
      })
      const update = entry.copies.flatMap(copy => copy.readBy.flatMap(runtime => {
        const checked = this.#checks.get(JSON.stringify([copy.path, runtime]))
        const origin = manifest?.find('skill', copy.path, entry.name)?.origin
        return !copy.hollow && checked && sourceKey(checked.origin) === sourceKey(origin) ? [checked] : []
      }))
      if (!update.length && copies.every((copy, index) => copy === entry.copies[index])) return entry
      changed = true
      return { ...entry, copies, ...(update.length ? { update } : {}) }
    })
    return changed ? { ...library, entries } : library
  }
}
