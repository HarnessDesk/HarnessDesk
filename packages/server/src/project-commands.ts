import type { ProjectCommands } from '@harnessdesk/protocol'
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
