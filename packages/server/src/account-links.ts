import {
  existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, type Dirent,
} from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

import { packagedPath } from '@harnessdesk/client/node'

import { writeHomeFile } from './home-file.js'

/**
 * What an agent's adapter says about its home, for accounts that are folders
 * of links to it. Names only: nothing here knows which agent it is.
 */
export interface AgentLinks {
  /** The agent's own home, and the only place a link ever points. */
  readonly home: string
  /** Entries that hold conversations, whose paths the agent writes down as it opened them. The first holds those not archived. */
  readonly conversations: readonly string[]
  /** Files an account signs in with: the first to go with it. */
  readonly credentials: readonly string[]
  /** Where the agent writes those paths down: a SQLite file in its home, in the one form this was measured on. */
  readonly record: { readonly database: string; readonly table: string; readonly column: string }
}

/** Where a link points; null when `path` is not one. */
export const readLink = (path: string): string | null => {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null
  } catch {
    return null
  }
}

/**
 * Whether a link may take the place of what is at `path`. A real folder of
 * conversations is never replaced; one with nothing in it gives way.
 */
export const makeRoomForLink = (path: string): boolean => {
  if (readLink(path) !== null) rmSync(path, { force: true })
  else if (existsSync(path)) {
    try { rmdirSync(path) } catch { return false }
  }
  return true
}

/** Links `home` to the agent's conversations and to nothing else. Returns the entries linked. */
export const linkConversations = (home: string, links: AgentLinks): readonly string[] => links.conversations.filter(entry => {
  const target = join(links.home, entry)
  const link = join(home, entry)
  if (readLink(link) === target) return true
  if (!statSync(target, { throwIfNoEntry: false })?.isDirectory()) return false
  if (!makeRoomForLink(link)) return false
  mkdirSync(home, { recursive: true })
  try { symlinkSync(target, link) } catch { return false }
  return true
})

/** An account's folder, as `AccountSlots.add` names it: the agent's id and six hex digits. */
export const isAccountFolderName = (agent: string, name: string): boolean =>
  name.startsWith(`${agent}-`) && /^[0-9a-f]{6}$/.test(name.slice(agent.length + 1))

/** Databases are named so. One whose name says that it is not about conversations is none of these. */
export const isDatabase = (name: string): boolean => name.endsWith('.sqlite')
const NOT_CONVERSATIONS = /auth|credential|secret|token/i

/**
 * What of an account's folder is never deleted nor replaced by a link, because
 * it may hold conversations and be the only copy: a real folder of them, and a
 * real database with the log and index beside it. A link is none of these, and
 * neither is anything else, whatever its name. Told from one listing of the
 * folder, which the caller goes on to use: a second could show more.
 */
export const realConversations = (listed: readonly Dirent[], conversations: readonly string[], credentials: readonly string[] = []): ReadonlySet<string> => {
  const entries = new Map(listed.map(entry => [entry.name, entry]))
  const kept = new Set(conversations.filter(name => entries.get(name)?.isDirectory()))
  for (const [name, entry] of entries) {
    if (!entry.isFile() || !isDatabase(name) || NOT_CONVERSATIONS.test(name) || credentials.includes(name)) continue
    for (const part of [name, ...besideDatabase(name)]) if (entries.get(part)?.isFile()) kept.add(part)
  }
  return kept
}

/** The files SQLite reads as part of the database of that name, and of no other. */
export const besideDatabase = (name: string): readonly string[] => [`${name}-wal`, `${name}-shm`]

/** How many of an account's own databases of one name are set aside, before it keeps the next. */
const SET_ASIDE = 3
const asideName = (name: string, place: number): string => `set-aside-${place === 1 ? '' : `${place}-`}${name}`
const ends = ['', '-wal', '-shm']
const isFile = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? false

/**
 * Moves an account's own database out of the way of the shared one, inside its
 * folder, with its log and index. Null when it is, else why it is not, and then
 * the database is where it was.
 *
 * The database goes first. Cut off after that, its log is left without one,
 * which happens in no other way, and `finishSetAside` brings it after.
 */
export const setAside = (home: string, name: string): 'full' | 'failed' | null => {
  const free = Array.from({ length: SET_ASIDE }, (_, index) => asideName(name, index + 1))
    .find(aside => ends.every(end => !lstatSync(join(home, aside + end), { throwIfNoEntry: false })))
  if (free === undefined) return 'full'
  const moved: (readonly [string, string])[] = []
  try {
    for (const end of ends) {
      const from = join(home, name + end), to = join(home, free + end)
      if (!isFile(from)) continue
      renameSync(from, to)
      moved.push([from, to])
    }
    return null
  } catch {
    // Back, the database last. If it does not go back it is set aside, and `finishSetAside` does the rest.
    try { for (const [from, to] of moved.reverse()) renameSync(to, from) } catch { return null }
    return 'failed'
  }
}

/** Brings a log or index after the database that was set aside without it. Returns those that are still to come. */
export const finishSetAside = (home: string, listed: readonly Dirent[]): readonly string[] => {
  const files = new Set(listed.filter(entry => entry.isFile()).map(entry => entry.name))
  const left: string[] = []
  for (const file of files) {
    const name = file.replace(/-(wal|shm)$/, '')
    if (name === file || !isDatabase(name) || files.has(name)) continue
    // The newest has the highest number.
    const aside = Array.from({ length: SET_ASIDE }, (_, index) => asideName(name, SET_ASIDE - index)).find(one => files.has(one))
    if (aside === undefined || files.has(aside + file.slice(name.length))) continue
    try { renameSync(join(home, file), join(home, aside + file.slice(name.length))) } catch { left.push(file) }
  }
  return left
}

/** Whether a folder holds nothing but right links to the agent's conversations, or nothing at all: one a repair began. */
export const isUnfinishedRepair = (home: string, links: AgentLinks): boolean =>
  lstatSync(home).isDirectory() && readdirSync(home).every(entry =>
    links.conversations.includes(entry) && readLink(join(home, entry)) === join(links.home, entry))

/** What the reader is given; see `account-links-worker.ts`. */
export interface NamedPathsQuery {
  readonly path: string
  readonly table: string
  readonly column: string
  readonly prefixes: readonly string[]
  readonly length: number
  /** Where a record in use is copied to be read. */
  readonly copy: string
}

/** Why a look could not be made, as the reader tells it. */
export type LookFailure = 'changing' | 'space' | 'unreadable'
export type LookAnswer = { readonly starts: readonly string[] } | { readonly failed: LookFailure }

const WHY: Readonly<Record<LookFailure, string>> = {
  changing: "the agent's own list of conversations kept changing while it was read",
  space: 'there is not enough room on the disk to read a copy of the agent\'s own list of conversations',
  unreadable: "the agent's own list of conversations could not be read",
}

/**
 * The account folders under `accountsDir` that the agent's own record names in
 * a conversation's path, or why nobody could tell.
 *
 * Only ever a reader, on a thread of its own: a record in use is copied first,
 * and that can take a moment. A missing record and one in another form name
 * nothing, and that is an answer.
 */
export const conversationFoldersNamed = async (
  agent: string, links: AgentLinks, accountsDir: string, copy: string,
): Promise<{ readonly folders: readonly string[] } | { readonly problem: string }> => {
  const path = join(links.home, links.record.database)
  // No accounts folder: no account was ever added here, so there is nothing to look for.
  if (!existsSync(accountsDir) || !existsSync(path)) return { folders: [] }
  // The agent may have written the folder's resolved path or the one it was given.
  const prefixes = [...new Set([resolve(accountsDir), realpathSync.native(accountsDir)])].map(dir => `${dir}${sep}`)
  const query: NamedPathsQuery = {
    path, table: links.record.table, column: links.record.column, prefixes, copy,
    // As far as the entry's own separator: one row per folder and entry, not one per conversation.
    length: agent.length + 9 + Math.max(...links.conversations.map(entry => entry.length)),
  }
  const answer = await new Promise<LookAnswer>(done => {
    const worker = new Worker(packagedPath(fileURLToPath(new URL('./account-links-worker.js', import.meta.url))), { workerData: query, execArgv: [] })
    worker.unref()
    worker.once('message', done)
    worker.once('error', () => done({ failed: 'unreadable' }))
    worker.once('exit', () => done({ failed: 'unreadable' }))
  })
  if ('failed' in answer) return { problem: WHY[answer.failed] }
  const named = answer.starts.map(start => start.split(sep))
    .filter(([folder = '', entry = '', ...rest]) => rest.length > 0 && isAccountFolderName(agent, folder) && links.conversations.includes(entry))
  return { folders: [...new Set(named.map(([folder]) => folder!))] }
}

/** The record as it is on the disk: its size and time, and its log's. Null when there is none. */
const recordStamp = (path: string): string | null => {
  const [database, log] = [path, besideDatabase(path)[0]!].map(file => {
    const at = statSync(file, { throwIfNoEntry: false })
    return at ? `${at.size}:${at.mtimeMs}` : null
  })
  return database ? [path, database, log ?? '-'].join('|') : null
}

/** The record as the last finished look saw it. Anything unreadable here costs one look more, and nothing else. */
const lastLook = async (file: string): Promise<unknown> => {
  try { return (JSON.parse(await readFile(file, 'utf8')) as { record?: unknown }).record } catch { return undefined }
}

export interface LinkRepair {
  readonly agent: string
  readonly links: AgentLinks
  /** The desk's own state folder: the accounts are in it, and so are the copy and the last look. */
  readonly stateDir: string
  /** Makes the folders again; `missing` are those that still lead nowhere. */
  readonly restore: (names: readonly string[]) => { readonly made: readonly string[]; readonly missing: readonly string[] }
  readonly log: { info(message: string, details?: unknown): void; warn(message: string, details?: unknown): void }
  /** The desk has quit: nothing more is made or said. */
  readonly stopped: () => boolean
}

/**
 * Looks once for folders of removed accounts that conversations still lead
 * through, and has them made again.
 *
 * Only a look that was finished is remembered, with the record as it was before
 * it began. So one that failed is made again at the next start, and one that
 * would read the same record again is not made at all.
 */
export const repairConversationLinks = async ({ agent, links, stateDir, restore, log, stopped }: LinkRepair): Promise<void> => {
  // A desk that quit while it read leaves its copy, and nothing else has this name.
  const copy = join(stateDir, 'account-links-copy')
  await rm(copy, { recursive: true, force: true })
  const accountsDir = join(stateDir, 'accounts')
  const seen = recordStamp(join(links.home, links.record.database))
  if (seen === null || !existsSync(accountsDir)) return
  const file = join(stateDir, 'account-links.json')
  if (await lastLook(file) === seen) return
  const look = await conversationFoldersNamed(agent, links, accountsDir, copy)
  if (stopped()) return
  const again = (why: string): void => log.warn(`Conversations of removed accounts may still not open: ${why}. HarnessDesk tries again at the next start.`)
  if ('problem' in look) return again(look.problem)
  const { made, missing } = restore(look.folders)
  if (made.length > 0) log.info('conversations of removed accounts can be opened again', { folders: made })
  if (missing.length > 0) return again('the links to them could not be made')
  await writeHomeFile(file, `${JSON.stringify({ version: 1, record: seen })}\n`)
}
