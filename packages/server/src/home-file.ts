import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, resolve, sep } from 'node:path'

import { syncDirectory } from './directory-sync.js'

/**
 * The one rule for a file the desk keeps for the person.
 *
 * - Missing means new.
 * - There, and it cannot be read (no permission, a folder in its place, a disk that fails): nothing is written over
 *   it, and the action fails with the file's name and what to do. The next use reads it again.
 * - There, and damaged (cut short, empty, another shape): it is moved aside under a dated name before anything new is
 *   written, and the person is told once where it is. When it cannot be moved, it counts as one that cannot be read.
 * - Saved by a newer HarnessDesk: left as it is.
 *
 * A file a person writes by hand (`agents.json`, `seating.json`, `plans.json`) differs in one point: a mistake in it is
 * theirs to fix, so it stays where it is and a save is refused until then.
 */

const wayOut = (error: unknown): string => {
  switch ((error as NodeJS.ErrnoException | undefined)?.code) {
    case 'EACCES': case 'EPERM': return 'Give your user access to it, then try again.'
    case 'EISDIR': return 'A folder is in its place. Move the folder away, then try again.'
    case 'ENOTDIR': return 'A file is where its folder belongs. Move that file away, then try again.'
    default: return 'Check the disk it is on, then try again.'
  }
}

export class HomeFileReadError extends Error {
  readonly wireCode = 'homeFileUnreadable'
  readonly shortMessage: string

  /** `cause` is a failed read, never a failed parse: a parser quotes the text, and the text can be a key. */
  constructor(file: string, cause?: unknown, reason?: string) {
    const said = (name: string) => reason ? `${name} ${reason}` : `HarnessDesk could not read ${name}. ${wayOut(cause)}`
    super(said(file), cause === undefined ? undefined : { cause })
    this.shortMessage = said(basename(file))
  }
}

/** Throws for a file whose `version` is past the one this build reads: it is whole, only not ours to rewrite. */
export function refuseNewerFile(file: string, version: unknown, format: number): void {
  if (typeof version === 'number' && version > format) {
    throw new HomeFileReadError(file, undefined, 'was saved by a newer HarnessDesk. Update HarnessDesk, then try again.')
  }
}

function missingOrThrow(file: string, error: unknown): undefined {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new HomeFileReadError(file, error)
}

export function readHomeFile(file: string): Promise<string | undefined> {
  return readFile(file, 'utf8').catch(error => missingOrThrow(file, error))
}

export function readHomeFileSync(file: string): string | undefined {
  try { return readFileSync(file, 'utf8') }
  catch (error) { return missingOrThrow(file, error) }
}

/** A damaged file moved out of the way: what it held, as a person calls it, and where it is now. */
export interface FileSetAside {
  readonly what: string
  readonly file: string
  readonly kept: string
  readonly at: number
}

const untold: FileSetAside[] = []
const listeners = new Set<() => void>()

/**
 * Hands over what was put aside in this home, each once: also what was put aside before there was anyone to hear it,
 * such as the accounts, which are read before the host exists.
 */
export function onFileSetAside(home: string, tell: (one: FileSetAside) => void): () => void {
  const inside = resolve(home) + sep
  const take = (): void => {
    for (const one of untold.filter(entry => resolve(entry.file).startsWith(inside))) {
      untold.splice(untold.indexOf(one), 1)
      tell(one)
    }
  }
  listeners.add(take)
  take()
  return () => { listeners.delete(take) }
}

const stamp = (at: Date): string => {
  const two = (value: number) => String(value).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`
}

/** Moves a damaged file to a dated name of its own beside it. Throws, with the file untouched, when it cannot. */
export function setFileAside(file: string, what: string): void {
  const at = new Date(), dated = `${file}.damaged-${stamp(at)}`
  let kept = dated
  try {
    for (let n = 2; lstatSync(kept, { throwIfNoEntry: false }); n += 1) kept = `${dated}-${n}`
    renameSync(file, kept)
  } catch (error) {
    // Another read of the same damage moved it a moment ago.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw new HomeFileReadError(file, error, `is damaged and could not be put aside, so it was left as it is. ${wayOut(error)}`)
  }
  untold.push({ what, file, kept, at: at.getTime() })
  for (const listener of [...listeners]) listener()
}

/** `parse` throws for a damaged file, or a `HomeFileReadError` for one that must stay where it is. */
function parsed<T>(file: string, what: string, text: string | undefined, parse: (text: string) => T): T | undefined {
  if (text === undefined) return undefined
  try { return parse(text) }
  catch (error) {
    if (error instanceof HomeFileReadError) throw error
    setFileAside(file, what)
    return undefined
  }
}

/** Reads a file by the rule above. Undefined means the store starts new. */
export async function readSavedFile<T>(file: string, what: string, parse: (text: string) => T): Promise<T | undefined> {
  return parsed(file, what, await readHomeFile(file), parse)
}

export function readSavedFileSync<T>(file: string, what: string, parse: (text: string) => T): T | undefined {
  return parsed(file, what, readHomeFileSync(file), parse)
}

/**
 * Saves a file whole: a new file beside it, flushed to the disk, then renamed over it. Without the flush, a power cut
 * soon after the rename can leave the new name on an empty file. A save that fails leaves the last one, and no half file.
 */
export async function writeHomeFile(file: string, data: string | Uint8Array, mode = 0o666): Promise<void> {
  const folder = dirname(file)
  await mkdir(folder, { recursive: true })
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, data, { mode, flag: 'wx', flush: true })
    await rename(temporary, file)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
  // The file is in place whatever the folder answers; some disks cannot flush one.
  await syncDirectory(folder).catch(() => {})
}

/**
 * Starts a new key where a store has none it can use. One that is there and cannot be opened (sealed on another
 * computer, or damaged) is put aside first; one that cannot be read is never replaced.
 */
export async function writeNewKey(file: string, what: string, sealed: Uint8Array): Promise<void> {
  if (await readHomeFile(file) !== undefined) setFileAside(file, what)
  await writeHomeFile(file, sealed, 0o600)
}
