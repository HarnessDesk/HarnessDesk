import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { promisify } from 'node:util'

/*
 * Counts the Gits this process starts, and does something right before one of
 * them. Import it before anything that starts Git: a module keeps the
 * `execFile` it found when it was loaded.
 */

let starts: string[] | null = null
let deletion: (() => void) | null = null
const note = (file: unknown, given: unknown): void => {
  if (file !== 'git') return
  const args = (Array.isArray(given) ? given : []).map(String)
  starts?.push(args.filter(arg => !/^-|=|^\//.test(arg)).join(' '))
  if (!deletion || !args.includes('update-ref') || !args.some(arg => arg === '-d' || arg === '--stdin')) return
  const work = deletion
  deletion = null
  work()
}

const { spawn, execFile } = childProcess
const asked = (execFile as unknown as Record<symbol, (...args: unknown[]) => unknown>)[promisify.custom]!
Object.assign(childProcess, {
  spawn: (...args: Parameters<typeof spawn>) => { note(args[0], args[1]); return spawn(...args) },
  execFile: Object.assign((...args: Parameters<typeof execFile>) => { note(args[0], args[1]); return execFile(...args) },
    { [promisify.custom]: (...args: unknown[]) => { note(args[0], args[1]); return asked(...args) } }),
})
syncBuiltinESMExports()

/** Does `work`, which cannot wait for anything, once: when all was looked at, right before the Git that deletes a branch starts. */
export const beforeDeletion = (work: () => void): void => { deletion = work }

/** What `work` answered, and each Git it started. */
export const gitStarts = async <T>(work: () => Promise<T>): Promise<{ readonly value: T; readonly starts: readonly string[] }> => {
  const mine: string[] = starts = []
  try { return { value: await work(), starts: mine } } finally { starts = null }
}
