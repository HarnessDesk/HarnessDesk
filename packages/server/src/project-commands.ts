import type { ProjectCommands } from '@harnessdesk/protocol'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { packageManagerOf, readManifest } from './authoring/project-check.js'
import type { StateStore } from './state.js'

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const command = (value: unknown): string | null => typeof value === 'string' && value.trim() && value.length <= 16_384 && !value.includes('\0') ? value : null

/** Local project preferences, keyed by the host-resolved main checkout identity. */
export const readProjectCommands = (state: StateStore, project: string): ProjectCommands => {
  const saved = record(record(state.state.preferences['projectCommands'])[project])
  return { run: command(saved['run']), setup: command(saved['setup']) }
}

export const saveProjectCommands = async (state: StateStore, project: string, commands: { readonly run: string | null; readonly setup?: string | null }): Promise<ProjectCommands> => {
  for (const value of [commands.run, commands.setup]) {
    if (value !== undefined && value !== null && command(value) === null && value.trim() !== '') throw new Error('The command must be at most 16384 characters and contain no NUL.')
  }
  const saved = { run: command(commands.run), setup: commands.setup === undefined ? readProjectCommands(state, project).setup : command(commands.setup) }
  await state.setPreferences({ projectCommands: { ...record(state.state.preferences['projectCommands']), [project]: saved } })
  return saved
}

const fileHere = async (root: string, name: string): Promise<boolean> => {
  try { return (await lstat(join(root, name))).isFile() } catch { return false }
}

/** Lockfiles of other ecosystems, in order, with the command that restores what each pins. */
const OTHER_SETUPS: readonly (readonly [string, string])[] = [
  ['uv.lock', 'uv sync'],
  ['poetry.lock', 'poetry install'],
  ['Gemfile.lock', 'bundle install'],
  ['Cargo.lock', 'cargo fetch'],
  ['go.sum', 'go mod download'],
]

/**
 * The setup command a fresh worktree of this project most likely needs: what
 * restores its dependencies, read from its manifest and lockfile. Read only,
 * never run; offered for the person to save. Null when nothing is clear.
 */
export const detectSetupCommand = async (root: string): Promise<string | null> => {
  const manifest = await readManifest(root)
  if (manifest) {
    const found = await packageManagerOf(root, manifest)
    if (!found) return null
    switch (found.manager) {
      case 'pnpm': return 'pnpm install'
      case 'yarn': return 'yarn install'
      case 'bun': return 'bun install'
      // npm ci needs the lockfile it installs from exactly.
      case 'npm': return found.locked ? 'npm ci' : 'npm install'
    }
  }
  for (const [lock, command] of OTHER_SETUPS) if (await fileHere(root, lock)) return command
  return null
}
