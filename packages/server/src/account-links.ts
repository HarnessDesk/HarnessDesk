import { existsSync, lstatSync, mkdirSync, readlinkSync, realpathSync, rmdirSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

import { packagedPath } from '@harnessdesk/client/node'

/**
 * What an agent's adapter says about its home, for accounts that are folders
 * of links to it. Names only: nothing here knows which agent it is.
 */
export interface AgentLinks {
  /** The agent's own home, and the only place a link ever points. */
  readonly home: string
  /** Entries that hold conversations, whose paths the agent writes down as it opened them. */
  readonly conversations: readonly string[]
  /** Files an account signs in with: they go with the account. */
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

/** What the reader is given; see `account-links-worker.ts`. */
export interface NamedPathsQuery {
  readonly path: string
  readonly table: string
  readonly column: string
  readonly prefixes: readonly string[]
  readonly length: number
}

/**
 * The account folders under `accountsDir` that the agent's own record names in
 * a conversation's path.
 *
 * Only ever a reader, on a thread of its own: a record in use is copied first,
 * and that can take a moment. A missing record, one in another form and one
 * that cannot be read all name nothing.
 */
export const conversationFoldersNamed = async (agent: string, links: AgentLinks, accountsDir: string): Promise<readonly string[]> => {
  const path = join(links.home, links.record.database)
  // No accounts folder: no account was ever added here, so there is nothing to look for.
  if (!existsSync(accountsDir) || !existsSync(path)) return []
  // The agent may have written the folder's resolved path or the one it was given.
  const prefixes = [...new Set([resolve(accountsDir), realpathSync.native(accountsDir)])].map(dir => `${dir}${sep}`)
  const query: NamedPathsQuery = {
    path, table: links.record.table, column: links.record.column, prefixes,
    // As far as the entry's own separator: one row per folder and entry, not one per conversation.
    length: agent.length + 9 + Math.max(...links.conversations.map(entry => entry.length)),
  }
  const starts = await new Promise<readonly string[]>(done => {
    const worker = new Worker(packagedPath(fileURLToPath(new URL('./account-links-worker.js', import.meta.url))), { workerData: query, execArgv: [] })
    worker.unref()
    worker.once('message', done)
    worker.once('error', () => done([]))
    worker.once('exit', () => done([]))
  })
  const named = starts.map(start => start.split(sep))
    .filter(([folder = '', entry = '', ...rest]) => rest.length > 0 && isAccountFolderName(agent, folder) && links.conversations.includes(entry))
  return [...new Set(named.map(([folder]) => folder!))]
}
