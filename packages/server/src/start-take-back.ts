import { splitSessionKey, type FailedStart, type HostParams, type HostResult, type RuntimeId, type SessionId, type Worktree } from '@harnessdesk/protocol'

import { folderAbsence } from './folder-absence.js'
import { inventory } from './git-worktree.js'
import type { HostContext } from './methods/context.js'
import { canonicalPath, pathWithin } from './path-identity.js'
import { branchExists, deleteSessionBranch } from './worktree.js'
import { CONFINE_DEADLINE_MS, measureWorkspaceFolder, readWorkspaceFolder } from './workspace.js'

/**
 * What a stopped start may take away again: its own chat while nothing was
 * said in it, and its own worktree while nobody else was in it. The window
 * asks once, because between two questions another window can use either.
 */

type Chat = { readonly runtime: RuntimeId; readonly sessionId: SessionId }
interface Made {
  readonly root: string
  readonly branch: string
  readonly head: string
  /** The chats of an earlier worktree at the same path. */
  readonly before: ReadonlySet<string>
}

const nameOf = (runtime: string, id: string): string => JSON.stringify([runtime, id])

/**
 * The worktrees made for a start since the desk was opened, by path. Only these can be taken back.
 * By the registry, which is one for the desk: a window's request can have a context of its own.
 */
const made = new WeakMap<HostContext['registry'], Map<string, Made>>()

export const noteMadeWorktree = (ctx: HostContext, root: string, tree: Worktree): Worktree => {
  if (!tree.branch || !tree.head) return tree
  const all = made.get(ctx.registry) ?? new Map<string, Made>()
  made.set(ctx.registry, all)
  const path = canonicalPath(tree.path)
  all.set(path, { root, branch: tree.branch, head: tree.head, before: new Set(ctx.sessionIndex.everIn(path).map(row => nameOf(row.runtime, row.id))) })
  return tree
}

/** Whether a folder is not there, nor what a link in its place points at. A disk that does not answer has not said so. */
export const folderIsGone = async (path: string): Promise<boolean> => {
  const read = await measureWorkspaceFolder(path, readWorkspaceFolder, CONFINE_DEADLINE_MS)
  return read.settled === 'error' && folderAbsence(read.error) === 'missing'
}

/** The same for the folder a saved message would go to: its chat's, once it has one. */
export const startFolderIsGone = async (ctx: HostContext, start: FailedStart): Promise<boolean> => {
  const chat = start.session ? splitSessionKey(start.session) : null
  const cwd = chat ? ctx.registry.get(chat.runtime, chat.id)?.session.cwd ?? ctx.sessionIndex.get(chat.runtime, chat.id)?.cwd : start.place.cwd
  return !!cwd && folderIsGone(cwd)
}

/** Whether anything was ever said in a chat, also when it has been closed since. */
const wasUsed = async (ctx: HostContext, { runtime, sessionId }: Chat): Promise<boolean> => {
  const record = ctx.registry.get(runtime, sessionId)
  if (record && record.session.turns.length > 0) return true
  return await ctx.transcripts.recover(runtime, sessionId) !== null
}

/** Why a worktree stays, as the end of a sentence. */
class Kept extends Error {}

const removeWorktree = async (ctx: HostContext, path: string, { root, branch, head, before }: Made, own: string | null): Promise<void> => {
  // Asked again as the last thing before Git removes the folder.
  const assertUnused = (): void => {
    const there = [
      ...ctx.sessionIndex.everIn(path).map(row => ({ name: nameOf(row.runtime, row.id), listed: row.listed === 1 })),
      ...ctx.registry.snapshot().filter(session => pathWithin(path, canonicalPath(session.cwd))).map(session => ({ name: nameOf(session.runtime, session.id), listed: true })),
    ]
    if (there.some(({ name, listed }) => name !== own && (listed || !before.has(name)))) throw new Kept('another chat was started in it')
    if (ctx.stillRunning.in(path).some(({ kind }) => kind !== 'terminal')) throw new Kept('something is running in it')
  }
  const entry = (await ctx.worktrees.list(root)).find(tree => canonicalPath(tree.path) === path)
  if (!entry) return
  if (entry.branch !== branch || entry.head !== head) throw new Kept(entry.branch === branch ? 'it has commits of its own' : 'it is on another branch now')
  assertUnused()
  await ctx.worktrees.remove(path, {
    assertUnused,
    reviewedInventory: async ({ folder, entry }) => {
      const held = await inventory(folder, { allChanges: true, entry })
      if (held.changeCount > 0) throw new Kept('it holds files that are not committed')
      if (held.ignoredCount > 0) throw new Kept('it holds files Git ignores')
      return held
    },
  })
}

export async function takeBackStart(ctx: HostContext, { chat, worktree }: HostParams<'session/startRecovery/takeBack'>,
  removeUnsent: (ctx: HostContext, chat: Chat) => Promise<boolean>): Promise<HostResult<'session/startRecovery/takeBack'>> {
  if (chat) {
    const cwd = ctx.registry.get(chat.runtime, chat.sessionId)?.session.cwd ?? ctx.sessionIndex.get(chat.runtime, chat.sessionId)?.cwd
    const where = cwd ? ` in ${cwd}` : ''
    if (await wasUsed(ctx, chat)) return { chatGone: false, kept: `The chat this start made already has a message, so it was kept${where}.` }
    if (!await removeUnsent(ctx, chat)) return { chatGone: false, kept: `The chat this start made is in use, so it was kept${where}.` }
    // The sweep of removed chats takes their worktrees along: this one's is taken below, or was the person's before it.
    await ctx.sessionWorktrees.leave(chat.runtime, chat.sessionId)
  }
  if (!worktree) return { chatGone: chat !== undefined, kept: null }
  const path = canonicalPath(worktree), tree = made.get(ctx.registry)?.get(path)
  try {
    if (!tree) throw new Kept('HarnessDesk was opened again since it was made')
    await removeWorktree(ctx, path, tree, chat ? nameOf(chat.runtime, chat.sessionId) : null)
  } catch (error) {
    const why = error instanceof Kept ? `, because ${error.message}.` : `. ${error instanceof Error ? error.message : String(error)}`
    return { chatGone: chat !== undefined, kept: `The worktree this start made was kept at ${worktree}${why}` }
  }
  made.get(ctx.registry)?.delete(path)
  // Only while it still ends at the commit it was cut from: what somebody has committed since is theirs.
  await deleteSessionBranch(tree.root, { name: tree.branch, tip: tree.head }, { force: true, stateDir: ctx.state.directory, isSession: name => name === tree.branch }).catch(() => {})
  const left = await branchExists(tree.root, tree.branch).catch(() => false)
  return { chatGone: chat !== undefined, kept: left ? `The branch ${tree.branch} of the stopped start was kept in ${tree.root}.` : null }
}
