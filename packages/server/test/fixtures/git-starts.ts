import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { promisify } from 'node:util'

/*
 * Counts the programs this process starts. Import it before anything that
 * starts Git: a module keeps the `execFile` it found when it was loaded.
 */

let starts: string[] | null = null
const note = (file: unknown, args: unknown): void => { if (file === 'git') starts?.push((Array.isArray(args) ? args : []).filter(arg => !/^-|=|^\//.test(String(arg))).join(' ')) }

const { spawn, execFile } = childProcess
const asked = (execFile as unknown as Record<symbol, (...args: unknown[]) => unknown>)[promisify.custom]!
Object.assign(childProcess, {
  spawn: (...args: Parameters<typeof spawn>) => { note(args[0], args[1]); return spawn(...args) },
  execFile: Object.assign((...args: Parameters<typeof execFile>) => { note(args[0], args[1]); return execFile(...args) },
    { [promisify.custom]: (...args: unknown[]) => { note(args[0], args[1]); return asked(...args) } }),
})
syncBuiltinESMExports()

/** What `work` answered, and each Git it started. */
export const gitStarts = async <T>(work: () => Promise<T>): Promise<{ readonly value: T; readonly starts: readonly string[] }> => {
  const mine: string[] = starts = []
  try { return { value: await work(), starts: mine } } finally { starts = null }
}
