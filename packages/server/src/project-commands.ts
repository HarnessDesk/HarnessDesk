import type { ProjectCommands } from '@harnessdesk/protocol'
import { realpath, stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { readManifest } from './authoring/project-check.js'
import type { StateStore } from './state.js'

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const command = (value: unknown): string | null => typeof value === 'string' && value.trim() && value.length <= 16_384 && !value.includes('\0') ? value : null

/** Local project preferences, keyed by the host-resolved main checkout identity. */
export const readProjectCommands = (state: StateStore, project: string): ProjectCommands => {
  const saved = record(record(state.state.preferences['projectCommands'])[project])
  return { run: command(saved['run']), setup: command(saved['setup']) }
}

export const saveProjectCommands = async (state: StateStore, project: string, commands: { readonly run?: string | null; readonly setup?: string | null }): Promise<ProjectCommands> => {
  for (const value of [commands.run, commands.setup]) {
    if (value !== undefined && value !== null && command(value) === null && value.trim() !== '') throw new Error('The command must be at most 16384 characters and contain no NUL.')
  }
  // A field left out keeps what is saved: saving setup alone never rewrites a run command edited since.
  const before = readProjectCommands(state, project)
  const saved = { run: commands.run === undefined ? before.run : command(commands.run), setup: commands.setup === undefined ? before.setup : command(commands.setup) }
  await state.setPreferences({ projectCommands: { ...record(state.state.preferences['projectCommands']), [project]: saved } })
  return saved
}

/**
 * A lockfile directly in the root. A symlink counts when it resolves to a
 * regular file still inside the root; one that leads out of it does not.
 */
const lockHere = async (root: string, realRoot: string, name: string): Promise<boolean> => {
  try {
    const path = join(root, name)
    if (!(await stat(path)).isFile()) return false
    const real = await realpath(path)
    return real.startsWith(realRoot + sep)
  } catch { return false }
}

/** Node lockfiles and the package manager each one pins. */
const NODE_LOCKS: readonly (readonly [string, NodeManager])[] = [
  ['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm'],
]
type NodeManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

/** Lockfiles of other ecosystems, in order, with the command that restores what each pins. */
const OTHER_SETUPS: readonly (readonly [string, string])[] = [
  ['uv.lock', 'uv sync'],
  ['poetry.lock', 'poetry install'],
  ['Gemfile.lock', 'bundle install'],
  ['Cargo.lock', 'cargo fetch'],
  ['go.sum', 'go mod download'],
]

const hasDependencies = (manifest: Record<string, unknown>): boolean =>
  ['dependencies', 'devDependencies'].some(key => Object.keys(record(manifest[key])).length > 0)

/**
 * The setup command a fresh worktree of this project most likely needs: what
 * restores its dependencies, read from the manifest and lockfiles in the
 * project root only. Read, never run; offered for the person to save. Null
 * whenever the manifests do not agree — a `packageManager` field and a
 * lockfile of another manager, two managers' lockfiles, an unreadable
 * declaration — and for a lockfile-less package.json that declares nothing
 * to install.
 */
export const detectSetupCommand = async (root: string): Promise<string | null> => {
  let realRoot: string
  try { realRoot = await realpath(root) } catch { return null }
  const manifest = await readManifest(root)
  if (manifest) {
    const present = await Promise.all(NODE_LOCKS.map(([name]) => lockHere(root, realRoot, name)))
    const locked = [...new Set(NODE_LOCKS.flatMap(([, manager], index) => present[index] ? [manager] : []))]
    let manager: NodeManager | undefined
    if (manifest['packageManager'] !== undefined) {
      const declared = typeof manifest['packageManager'] === 'string' ? /^(npm|pnpm|yarn|bun)@\S+$/.exec(manifest['packageManager'])?.[1] as NodeManager | undefined : undefined
      if (!declared || locked.some(one => one !== declared)) return null
      manager = declared
    } else if (locked.length > 1) return null
    else manager = locked[0]
    if (!manager) return hasDependencies(manifest) ? 'npm install' : null
    switch (manager) {
      case 'pnpm': return 'pnpm install'
      case 'yarn': return 'yarn install'
      case 'bun': return 'bun install'
      // npm ci needs the lockfile it installs from exactly.
      case 'npm': return locked.length ? 'npm ci' : 'npm install'
    }
  }
  for (const [lock, command] of OTHER_SETUPS) if (await lockHere(root, realRoot, lock)) return command
  return null
}
