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
  const node = await nodeProject(root, realRoot)
  if (node) {
    const { manifest, manager, locked } = node
    if (manager === null) return null
    if (!manager) return hasDependencies(manifest) ? 'npm install' : null
    switch (manager) {
      case 'pnpm': return 'pnpm install'
      case 'yarn': return 'yarn install'
      case 'bun': return 'bun install'
      // npm ci needs the lockfile it installs from exactly.
      case 'npm': return locked ? 'npm ci' : 'npm install'
    }
  }
  for (const [lock, command] of OTHER_SETUPS) if (await lockHere(root, realRoot, lock)) return command
  return null
}

/**
 * The package.json in the root, and the one manager its declaration and
 * lockfiles agree on: undefined when nothing names one, null when they
 * disagree. Undefined itself when there is no readable manifest.
 */
const nodeProject = async (root: string, realRoot: string): Promise<{ readonly manifest: Record<string, unknown>; readonly manager: NodeManager | null | undefined; readonly locked: boolean } | undefined> => {
  const manifest = await readManifest(root)
  if (!manifest) return undefined
  const present = await Promise.all(NODE_LOCKS.map(([name]) => lockHere(root, realRoot, name)))
  const locked = [...new Set(NODE_LOCKS.flatMap(([, manager], index) => present[index] ? [manager] : []))]
  if (manifest['packageManager'] !== undefined) {
    const declared = typeof manifest['packageManager'] === 'string' ? /^(npm|pnpm|yarn|bun)@\S+$/.exec(manifest['packageManager'])?.[1] as NodeManager | undefined : undefined
    return { manifest, manager: !declared || locked.some(one => one !== declared) ? null : declared, locked: locked.length > 0 }
  }
  return { manifest, manager: locked.length > 1 ? null : locked[0], locked: locked.length > 0 }
}

/**
 * The install this checkout has not had: its package.json declares
 * dependencies, no finished install is in it (`INSTALL_MARKS`), and the
 * manifests agree on what restores them — the same command
 * `detectSetupCommand` offers, by the same rules. Read, never run; the empty
 * Browser pane runs it before the project only on the person's press. Null
 * when the checkout is installed, needs nothing, or the manifests disagree.
 */
export const detectMissingInstall = async (checkout: string): Promise<string | null> => {
  let realRoot: string
  try { realRoot = await realpath(checkout) } catch { return null }
  const node = await nodeProject(checkout, realRoot)
  if (!node || node.manager === null || !hasDependencies(node.manifest)) return null
  if (await installedHere(checkout)) return null
  return detectSetupCommand(checkout)
}

/**
 * What a finished install leaves behind, by manager: npm's hidden lockfile,
 * pnpm's and Yarn's state files, the shared `.bin` folder, Yarn Plug'n'Play's
 * map. A `node_modules` folder alone is not one: a failed `npm ci` leaves it
 * half-filled, and a dev server's cache (`node_modules/.vite`) makes one in a
 * checkout that never installed.
 */
const INSTALL_MARKS: readonly (readonly [string, 'file' | 'directory'])[] = [
  ['node_modules/.package-lock.json', 'file'],
  ['node_modules/.modules.yaml', 'file'],
  ['node_modules/.yarn-state.yml', 'file'],
  ['node_modules/.bin', 'directory'],
  ['.pnp.cjs', 'file'],
]

/** Whether a Node install has finished in this checkout. */
const installedHere = async (root: string): Promise<boolean> => {
  for (const [mark, kind] of INSTALL_MARKS) {
    try {
      const found = await stat(join(root, mark))
      if (kind === 'file' ? found.isFile() : found.isDirectory()) return true
    } catch { /* not this manager's mark */ }
  }
  return false
}

/** The scripts that start a project for a person to look at, in the order they are preferred. */
const RUN_SCRIPTS = ['dev', 'start'] as const

/**
 * The command that most likely runs this project for looking at: its
 * package.json's `dev` script, else `start`, through the manager its
 * lockfile pins (npm when none does). Read, never run; offered as one
 * button the person presses. Null when the manifests disagree about the
 * manager or the project declares neither script.
 */
export const detectRunCommand = async (root: string): Promise<string | null> => {
  let realRoot: string
  try { realRoot = await realpath(root) } catch { return null }
  const node = await nodeProject(root, realRoot)
  if (!node || node.manager === null) return null
  const scripts = record(node.manifest['scripts'])
  const script = RUN_SCRIPTS.find(name => typeof scripts[name] === 'string' && (scripts[name] as string).trim())
  if (!script) return null
  switch (node.manager ?? 'npm') {
    case 'pnpm': return `pnpm ${script}`
    case 'yarn': return `yarn ${script}`
    case 'bun': return `bun run ${script}`
    case 'npm': return script === 'start' ? 'npm start' : `npm run ${script}`
  }
}
