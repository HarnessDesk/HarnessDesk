import { randomUUID } from 'node:crypto'
import { linkSync, lstatSync, readFileSync, readlinkSync, realpathSync, renameSync, symlinkSync } from 'node:fs'
import { lstat, mkdir, readFile, readdir, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'

import { syncDirectory } from './directory-sync.js'

/**
 * The one rule for a file the desk keeps for the person.
 *
 * - Missing means new.
 * - There, and it cannot be read (no permission, a folder in its place, a disk that fails): nothing is written over
 *   it, and the action fails with the file's name and what to do. The next use reads it again.
 * - There, and damaged (cut short, empty, another shape): it is moved aside under a dated name before anything new is
 *   written, and the person is told once where it is. When it cannot be moved, it counts as one that cannot be read.
 * - Saved by a newer HarnessDesk: left as it is, and nothing is written over it.
 * - A link: followed, and a save keeps it a link. One that leads nowhere is a file that cannot be read, not a missing
 *   one: the disk it is on can come back.
 *
 * The copy on the disk is the fact, and what is said about it only follows: each start looks for copies nobody has been
 * told of, so a desk that ended before it could speak has lost no word (`filesSetAside`).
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

/** Hears of each part a backup could not carry, in a person's words. */
export type Missing = (what: string, why: string) => void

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

/** The record a saved file holds. Throws for damage and for any other shape, and refuses one from a newer HarnessDesk. */
export function savedRecord(file: string, text: string, format = 1): Record<string, unknown> {
  const value = JSON.parse(text) as unknown
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('Not a saved record')
  const record = value as Record<string, unknown>
  refuseNewerFile(file, record['version'] ?? record['v'], format)
  return record
}

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'
const leadsNowhere = (file: string, error: unknown): HomeFileReadError => new HomeFileReadError(file, error, isMissing(error)
  ? 'is a link to a file that is not there. Connect the disk it is on, or remove the link, then try again.' : undefined)

/** Where a saved file really is: a link is followed, so a save keeps it a link. Throws for one that leads nowhere. */
export async function savedAt(file: string): Promise<string> {
  if (!await readlink(file).then(() => true, () => false)) return file
  return realpath(file).catch(error => { throw leadsNowhere(file, error) })
}

export function savedAtSync(file: string): string {
  try { readlinkSync(file) } catch { return file }
  try { return realpathSync(file) } catch (error) { throw leadsNowhere(file, error) }
}

export async function readHomeFile(file: string): Promise<string | undefined> {
  try { return await readFile(file, 'utf8') }
  catch (error) {
    if (!isMissing(error)) throw new HomeFileReadError(file, error)
    await savedAt(file)
    return undefined
  }
}

export function readHomeFileSync(file: string): string | undefined {
  try { return readFileSync(file, 'utf8') }
  catch (error) {
    if (!isMissing(error)) throw new HomeFileReadError(file, error)
    savedAtSync(file)
    return undefined
  }
}

/** What each saved file holds, as a person calls it, by where it is in the desk's home. */
const SAVED: Readonly<Record<string, string>> = {
  'credentials.json': 'Saved keys',
  'state.json': 'Settings and the list of projects',
  'sessions.sqlite': 'Conversations',
  'accounts.json': 'The list of accounts',
  'names.json': 'Conversation names',
  'chat-names.json': 'The names agents gave to conversations',
  'archive.json': 'Archived marks',
  'session-picks.json': 'What each conversation last ran on',
  'unsent.json': 'Messages you had not sent yet',
  'asked-merges.json': 'Merges you asked for',
  'seat-held-cards.json': 'Which cards each Seat held',
  'attachment-trust.json': 'Attachments you approved',
  'attachment-trust.key': 'The key for attachments you approved',
  'commands-seen.json': 'Commands you approved',
  'commands-seen.key': 'The key for commands you approved',
  'triggers-machine.json': 'Triggers turned on here',
  'triggers-key.bin': 'The key for triggers turned on here',
  'triggers-preferences.json': 'The pause and daily cap for triggers',
  'library/manifest.json': 'What the Library installed',
  'phone-cards/mutes.json': 'Plugins muted on a phone',
  'phone-link/relay-unlinks.json': 'Removed phones waiting to be unlinked from the account',
  'lead/chats.json': 'Chats the Lead follows',
  'lead/autonomy.json': 'The Lead’s rules',
  'lead/presence.json': 'The Lead’s brief settings',
  'lead/memory-store.json': 'What the Lead remembers',
  'lead/work.json': 'The Lead’s work',
  'lead/waiting.json': 'Messages waiting for the Lead',
}
const BY_NAME = new Map(Object.entries(SAVED).map(([file, what]) => [basename(file), what]))

/** What a file holds, or undefined for a file that is none of the ones kept here. */
const whatIsIn = (file: string): string | undefined => {
  const name = basename(file)
  if (/^account-.+\.desk\.json$/.test(name)) return 'This computer’s sign-in record'
  if (basename(dirname(file)) === 'incidents') return 'Chats that wait for a usage limit'
  if (name.endsWith('.ndjson')) return basename(dirname(file)) === 'seats' ? 'What a Seat was given' : 'What a conversation was started with'
  return BY_NAME.get(name)
}

/** Every folder of the home that holds such files. One that is not there holds none. */
async function savedFolders(home: string): Promise<string[]> {
  const loadouts = join(home, 'loadouts')
  const runtimes = await readdir(loadouts).catch((): string[] => [])
  return [...new Set(Object.keys(SAVED).map(file => join(home, dirname(file)))), join(home, 'attachments', 'seats'), ...runtimes.map(name => join(loadouts, name))]
}

/** A damaged file moved out of the way: what it held, as a person calls it, and where it is now. */
export interface FileSetAside {
  readonly what: string
  readonly file: string
  readonly kept: string
  readonly at: number
}

const listeners = new Set<(one: FileSetAside) => void>()

/** Hears of each file put aside in this home from now on. What was put aside before is on the disk: `filesSetAside`. */
export function onFileSetAside(home: string, tell: (one: FileSetAside) => void): () => void {
  const inside = resolve(home) + sep
  const heard = (one: FileSetAside): void => { if (resolve(one.file).startsWith(inside)) tell(one) }
  listeners.add(heard)
  return () => { listeners.delete(heard) }
}

/** Every damaged file put aside in this home, by its copy on the disk, whoever put it there and whenever. */
export async function filesSetAside(home: string): Promise<FileSetAside[]> {
  const found: FileSetAside[] = []
  for (const folder of await savedFolders(home)) {
    for (const name of (await readdir(folder).catch((): string[] => [])).sort()) {
      const [, of, year, month, day, hour, minute, second] = /^(.+)\.damaged-(\d{4})-(\d\d)-(\d\d)-(\d\d)(\d\d)(\d\d)(?:-\d+)?$/.exec(name) ?? []
      const what = of === undefined ? undefined : whatIsIn(join(folder, of))
      if (what === undefined) continue
      found.push({ what, file: join(folder, of!), kept: join(folder, name), at: new Date(+year!, +month! - 1, +day!, +hour!, +minute!, +second!).getTime() })
    }
  }
  return found
}

/** Every saved file of this home that is there and cannot be read, and since when: `since` moves when it happens anew. */
export async function filesUnreadable(home: string): Promise<{ readonly what: string; readonly file: string; readonly since: number; readonly error: HomeFileReadError }[]> {
  // A database is not read whole for this: one that cannot be opened stops the start itself.
  const found = await Promise.all(Object.entries(SAVED).filter(([name]) => !name.endsWith('.sqlite')).map(async ([name, what]) => {
    const file = join(home, name)
    try { await readHomeFile(file); return null }
    catch (error) {
      if (!(error instanceof HomeFileReadError)) throw error
      return { what, file, since: await changedAt(file), error }
    }
  }))
  return found.filter(one => one !== null)
}

/** When a file, or its access, last changed; 0 where the disk does not say. */
export const changedAt = (file: string): Promise<number> => lstat(file).then(at => Math.round(at.ctimeMs), () => 0)

const stamp = (at: Date): string => {
  const two = (value: number) => String(value).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`
}

/** Whether a new file has all of its text. Only JSON can tell; any other counts as whole unless it is empty. */
const isWhole = async (file: string, of: string): Promise<boolean> => {
  try {
    const text = await readFile(file, 'utf8')
    if (of.endsWith('.json')) JSON.parse(text)
    return text !== ''
  } catch (error) { return !(error instanceof SyntaxError) }
}

/**
 * Clears what a save leaves when the desk is killed in it: the new file beside the saved one, which can hold a whole
 * list of keys. Only names this rule and the account list give them, only for the files kept here, and only from before
 * this desk ran. The keys' go first. A whole one stays where the file itself is missing or empty: it may be the only
 * good one there is.
 */
export async function clearHalfSaves(home: string): Promise<void> {
  const left: { file: string; of: string }[] = []
  for (const folder of await savedFolders(home)) {
    for (const name of await readdir(folder).catch((): string[] => [])) {
      const [, of] = /^(.+?)(?:(?:\.\d+)?\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp|\.tmp-\d+)$/.exec(name) ?? []
      if (of !== undefined && whatIsIn(join(folder, of)) !== undefined) left.push({ file: join(folder, name), of: join(folder, of) })
    }
  }
  const keys = (file: string): number => Number(!basename(file).startsWith('credentials.json.'))
  for (const { file, of } of left.sort((a, b) => keys(a.file) - keys(b.file))) {
    const at = await lstat(file).catch(() => null)
    if (!at?.isFile() || at.mtimeMs >= performance.timeOrigin) continue
    if (!await stat(of).then(one => one.size, () => 0) && await isWhole(file, of)) continue
    await rm(file, { force: true }).catch(() => {})
  }
}

/** Moves a damaged file to a dated name of its own beside it, and says which. Throws, with the file untouched, when it cannot. */
export function setFileAside(file: string): string | undefined { return aside(file, renameSync) }

/**
 * The same for a save that is about to rename a new file over the damaged one: the dated name is a second one for it, so
 * a desk that ends in between still has a file. Where the disk has no second names, it is moved.
 */
export function keepFileAside(file: string): string | undefined {
  return aside(file, (from, kept) => {
    try { if (lstatSync(from).isSymbolicLink()) symlinkSync(readlinkSync(from), kept); else linkSync(from, kept) }
    catch { renameSync(from, kept) }
  })
}

function aside(file: string, move: (file: string, kept: string) => void): string | undefined {
  const at = new Date(), dated = `${file}.damaged-${stamp(at)}`
  // The name keeps no more than the second, and it is what a later start reads.
  at.setMilliseconds(0)
  let kept = dated
  try {
    for (let n = 2; lstatSync(kept, { throwIfNoEntry: false }); n += 1) kept = `${dated}-${n}`
    move(file, kept)
  } catch (error) {
    // Another read of the same damage moved it a moment ago.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new HomeFileReadError(file, error, `is damaged and could not be put aside, so it was left as it is. ${wayOut(error)}`)
  }
  const one: FileSetAside = { what: whatIsIn(file) ?? basename(file), file, kept, at: at.getTime() }
  for (const listener of [...listeners]) listener(one)
  return kept
}

/** `parse` throws for a damaged file, or a `HomeFileReadError` for one that must stay where it is. */
function parsed<T>(file: string, text: string | undefined, parse: (text: string) => T): T | undefined {
  if (text === undefined) return undefined
  try { return parse(text) }
  catch (error) {
    if (error instanceof HomeFileReadError) throw error
    setFileAside(file)
    return undefined
  }
}

/** Reads a file by the rule above. Undefined means the store starts new. */
export async function readSavedFile<T>(file: string, parse: (text: string) => T): Promise<T | undefined> {
  return parsed(file, await readHomeFile(file), parse)
}

export function readSavedFileSync<T>(file: string, parse: (text: string) => T): T | undefined {
  return parsed(file, readHomeFileSync(file), parse)
}

/**
 * Saves a file whole: a new file beside it, flushed to the disk, then renamed over it. Without the flush, a power cut
 * soon after the rename can leave the new name on an empty file. A save that fails leaves the last one, and no half file.
 */
export async function writeHomeFile(file: string, data: string | Uint8Array, mode = 0o666): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const target = await savedAt(file), folder = dirname(target)
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, data, { mode, flag: 'wx', flush: true })
    await rename(temporary, target)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
  // The file is in place whatever the folder answers; some disks cannot flush one.
  await syncDirectory(folder).catch(() => {})
}

/**
 * How many lines a history file holds, for a store that stops reading at a damaged one: more than it could read means
 * the file is put aside before the next save. An empty file counts as one line, since it was made with its first.
 */
export async function savedLines(file: string): Promise<number> {
  const text = await readHomeFile(file)
  return text === undefined ? 0 : Math.max(1, text.split('\n').filter(line => line.trim()).length)
}

/**
 * Starts a new key where a store has none it can use. One that is there and cannot be opened (sealed on another
 * computer, or damaged) is put aside first; one that cannot be read is never replaced.
 */
export async function writeNewKey(file: string, sealed: Uint8Array): Promise<void> {
  if (await readHomeFile(file) !== undefined) setFileAside(file)
  await writeHomeFile(file, sealed, 0o600)
}
