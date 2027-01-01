import { splitSessionKey, type FailedStart, type HostParams, type HostResult, type RuntimeId, type SessionId, type Worktree } from '@harnessdesk/protocol'

import { folderAbsence } from './folder-absence.js'
import type { HostContext } from './methods/context.js'
import { canonicalPath, pathWithin } from './path-identity.js'
import type { RunsHere } from './still-running.js'
import { WorktreeHeldError, whyKept, worktreeLook } from './worktree-contents.js'
import { branchExists, confineToOpenRepository, deleteSessionBranch, remove, repositoryRoot } from './worktree.js'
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
export const startChatWasUsed = async (ctx: HostContext, { runtime, sessionId }: Chat): Promise<boolean> => {
  const record = ctx.registry.get(runtime, sessionId)
  if (record && record.session.turns.length > 0) return true
  return await ctx.transcripts.recover(runtime, sessionId) !== null
}

/** Why a worktree stays, as the end of a sentence. */
class Kept extends Error {}
const RUNS = 'something is running in it'

/** Every chat that works in a folder now, or ever did. */
const chatsIn = (ctx: HostContext, path: string): readonly { readonly name: string; readonly listed: boolean }[] => [
  ...ctx.sessionIndex.everIn(path).map(row => ({ name: nameOf(row.runtime, row.id), listed: row.listed === 1 })),
  ...ctx.registry.snapshot().filter(session => pathWithin(path, canonicalPath(session.cwd))).map(session => ({ name: nameOf(session.runtime, session.id), listed: true })),
]

const removeWorktree = async (ctx: HostContext, path: string, { branch, head, before }: Made, own: string | null): Promise<void> => {
  // Asked again as the last thing before Git removes the folder.
  const assertUnused = (): void => {
    if (chatsIn(ctx, path).some(({ name, listed }) => name !== own && (listed || !before.has(name)))) throw new Kept('another chat was started in it')
  }
  const runs = (): readonly RunsHere[] => ctx.stillRunning.in(path)
  const atPrompt = async (): Promise<readonly string[]> => {
    const terminals = runs().some(({ kind }) => kind !== 'terminal') ? null : await ctx.stillRunning.idleTerminals(path)
    if (!terminals) throw new Kept(RUNS)
    return terminals
  }
  if (await folderIsGone(path)) return
  assertUnused()
  await atPrompt()
  // The archive's own judgement. The branch goes next, so what only its history has counts as well.
  await remove(path, { stateDir: ctx.state.directory, onlyOutput: true, keepDetached: true, dropsBranch: true,
    // A terminal at its prompt ends with a worktree that goes, and not with one that stays.
    judged: async () => { await Promise.all((await atPrompt()).map(terminal => ctx.terminals.close(terminal))) },
    assertEntry: entry => {
      if (entry.branch !== branch || entry.head !== head) throw new Kept(entry.branch === branch ? 'it has commits of its own' : 'it is on another branch now')
    },
    assertUnused: () => {
      assertUnused()
      if (runs().length) throw new Kept(RUNS)
    },
  }).catch((error: unknown) => { throw error instanceof WorktreeHeldError ? new Kept(whyKept(error.contents)) : error })
}

/** Removes a worktree a window made and has no chat for, and its branch. Answers whether the branch is left. */
const discardMade = async (ctx: HostContext, path: string, tree: Made, own: string | null): Promise<boolean> => {
  await removeWorktree(ctx, path, tree, own)
  made.get(ctx.registry)?.delete(path)
  // Only while it still ends at the commit it was cut from: what somebody has committed since is theirs.
  return deleteSessionBranch(tree.root, { name: tree.branch, tip: tree.head }, { force: true, stateDir: ctx.state.directory, isSession: name => name === tree.branch })
    .then(() => false, () => branchExists(tree.root, tree.branch).catch(() => false))
}

/**
 * Whether a new chat can take the worktree made for its draft. Anything that
 * cannot be told answers no: a new one is made, and this one is judged again
 * before anything removes it.
 */
export async function draftWorktreeState(ctx: HostContext, { path, branch, head, settled, setup }: HostParams<'worktree/draftState'>): Promise<HostResult<'worktree/draftState'>> {
  const no = { takeable: false, stateId: null }
  const target = canonicalPath(path)
  if (await folderIsGone(target)) return no
  await confineToOpenRepository(target, await ctx.workspaces.openRoots(target, 'repository', path))
  const main = await repositoryRoot(target)
  const entry = main === null ? undefined : (await ctx.worktrees.list(main)).find(tree => canonicalPath(tree.path) === target)
  if (!entry || entry.isMain || !entry.managed || entry.branch !== branch || entry.head !== head) return no
  const before = made.get(ctx.registry)?.get(target)?.before ?? new Set<string>()
  if (chatsIn(ctx, target).some(({ name, listed }) => listed || !before.has(name))) return no
  const { contents, key } = await worktreeLook(target)
  // Asked after the reading: what began while it went on counts.
  const at = await ctx.stillRunning.besides(target, setup)
  if (at.other || contents.holds === 'unknown') return no
  // What the setup is in the middle of writing is not judged.
  return { takeable: at.command || contents.holds === 'output' || key === settled, stateId: key }
}

/** Gives up the worktree made for a draft, by the same judgement as a stopped start's. */
export async function dropDraftWorktree(ctx: HostContext, { path, root, branch, head }: HostParams<'worktree/draftDrop'>): Promise<HostResult<'worktree/draftDrop'>> {
  const target = canonicalPath(path)
  try {
    if (!await folderIsGone(target)) await confineToOpenRepository(target, await ctx.workspaces.openRoots(target, 'repository', path))
    await confineToOpenRepository(root, await ctx.workspaces.openRoots(root, 'repository'))
    const before = made.get(ctx.registry)?.get(target)?.before ?? new Set<string>()
    const left = await discardMade(ctx, target, { root, branch, head, before }, null)
    return { kept: left ? `The branch ${branch} made for your draft was kept in ${root}.` : null }
  } catch (error) {
    return { kept: `The worktree made for your draft was kept at ${path}${error instanceof Kept ? `, because ${error.message}.` : `. ${error instanceof Error ? error.message : String(error)}`}` }
  }
}

export async function takeBackStart(ctx: HostContext, { chat, worktree }: HostParams<'session/startRecovery/takeBack'>,
  removeUnsent: (ctx: HostContext, chat: Chat) => Promise<boolean>): Promise<HostResult<'session/startRecovery/takeBack'>> {
  const path = worktree ? canonicalPath(worktree) : null, tree = path === null ? undefined : made.get(ctx.registry)?.get(path)
  const stays = (why: string): string => `The worktree this start made was kept at ${worktree}, because ${why}.`
  if (chat) {
    const cwd = ctx.registry.get(chat.runtime, chat.sessionId)?.session.cwd ?? ctx.sessionIndex.get(chat.runtime, chat.sessionId)?.cwd
    const where = cwd ? ` in ${cwd}` : ''
    if (await startChatWasUsed(ctx, chat)) return { chatGone: false, kept: `The chat this start made already has a message, so it was kept${where}.` }
    // Its own terminals and tasks are found by the chat, so they are asked about while it is there, and it stays with them.
    if (tree && (await ctx.stillRunning.of(chat.runtime, chat.sessionId, path)).detail) return { chatGone: false, kept: stays(RUNS) }
    if (!await removeUnsent(ctx, chat)) return { chatGone: false, kept: `The chat this start made is in use, so it was kept${where}.` }
    // The sweep of removed chats takes their worktrees along: this one's is taken below, or was the person's before it.
    await ctx.sessionWorktrees.leave(chat.runtime, chat.sessionId)
    ctx.sessionIndex.takeBackUnused(chat.runtime, chat.sessionId)
  }
  if (path === null) return { chatGone: chat !== undefined, kept: null }
  let left: boolean
  try {
    if (!tree) throw new Kept('HarnessDesk was opened again since it was made')
    left = await discardMade(ctx, path, tree, chat ? nameOf(chat.runtime, chat.sessionId) : null)
  } catch (error) {
    return { chatGone: chat !== undefined, kept: error instanceof Kept ? stays(error.message)
      : `The worktree this start made was kept at ${worktree}. ${error instanceof Error ? error.message : String(error)}` }
  }
  return { chatGone: chat !== undefined, kept: left ? `The branch ${tree.branch} of the stopped start was kept in ${tree.root}.` : null }
}
