import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { access, rmdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  folderGoneOf,
  isBusy,
  archiveWorktreeOf,
  isFolderGone,
  isSessionBusy,
  isSessionGone,
  sessionId as makeSessionId,
  sessionKey,
  fromEarlierFolder,
  SessionContinuationAvailableError,
  SessionFolderGoneError,
  SessionArchivedError,
  SessionGoneError,
  type AgentRuntime,
  type AgentSession,
  type OptionValue,
  type Session,
  type RuntimeId,
  type SessionId,
  type SessionKey,
  type SessionOptions,
  type HostParams,
  type HostResult,
} from '@harnessdesk/protocol'

import type { EffectStarted } from '../dispatch-admission.js'
import { createChatFolder, rememberChatFolder } from '../chats.js'
import { beginStart, claimFailedStart, inTime, listFailedStarts, makeForStart, removeFailedStart, saveFailedStart, sendFailedStart, type Asking } from '../failed-starts.js'
import * as gitOps from '../git-ops.js'
import { canonicalPath, pathWithin } from '../path-identity.js'
import { HomeFileReadError } from '../home-file.js'
import { StartRefused } from '../phone-work.js'
import { projectRootsWith } from '../project-repositories.js'
import { workOutlastsTurn } from '../registry.js'
import { readKeptTranscriptFile } from '../kept-transcript.js'
import { OptionUnconfirmed } from '../careful-change.js'
import { resumeSeatSession } from '../session-resume.js'
import { folderIsGone, startChatWasUsed, startFolderIsGone, takeBackStart } from '../start-take-back.js'
import { OpenUnavailableError } from '../open-coordinator.js'
import { laneEnvironmentFor } from '../goals/lane-environment.js'
import { lastActivity, type TestCheckout } from '../session-index.js'
import type { RunsFor } from '../still-running.js'
import { WorktreeStaysAway } from '../worktree-gone.js'
import { grantedSession } from '../grants/settings.js'
import { isCommitId } from '../review-base.js'
import { otherFolderIdentity } from '../folder-identity.js'
import { assertAbsoluteCwd, changedWorkspaceFolder, CONFINE_DEADLINE_MS, measureWorkspaceFolder, readWorkspaceFolder, sameWorkspaceFolder, workspaceActionPath } from '../workspace.js'
import type { HostContext, MethodsUnder } from './context.js'
import { checkOption } from './runtimes.js'
import { queueTurn, stopAsPerson, stopTask } from './turns.js'

const OPTION_CALLER_WAIT_MS = 5_000

/**
 * What a fork of a helper the desk cannot yet place under the conversation that started it is refused with, and a review in a
 * conversation of its own: what it is held to is not yet known, and the new conversation would run without. Said before the agent is
 * asked for anything, and by the carry if it turns out so after, so a person reads the same sentence either way. `act` is what was asked.
 */
export const unplacedHelper = (act: 'fork' | 'review'): string => `This helper is not yet placed under its conversation. ${act === 'fork' ? 'Fork' : 'Review'} it once it is.`

/** Bound only the public caller; the shared open and dispatched RPC continue. */
const setOptionForCaller = (acquire: () => Promise<AgentSession>, optionId: string, value: OptionValue, sending: (settled: Promise<void>) => void): Promise<null> => {
  const deadline = performance.now() + OPTION_CALLER_WAIT_MS
  let expired = false, dispatched = false
  // The agent's own answer, however long after the caller stopped waiting for it.
  let took = (): void => {}, refused = (_error: unknown): void => {}
  const answer = new Promise<void>((resolve, reject) => { took = resolve; refused = reject })
  answer.catch(() => {})
  return new Promise<null>((resolve, reject) => {
    let settled = false
    const finish = (answer: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      answer()
    }
    const expire = () => {
      expired = true
      const error = dispatched
        ? new OptionUnconfirmed('The agent did not confirm this setting change in time. It may still take effect. Check the current setting before trying again.', answer)
        : new Error('The session did not open in time. This setting change was not sent.')
      finish(() => reject(error))
    }
    const timer = setTimeout(expire, OPTION_CALLER_WAIT_MS)
    const overdue = () => {
      if (expired) return true
      if (performance.now() < deadline) return false
      expire()
      return true
    }
    void (async () => {
      const live = await acquire()
      if (overdue()) return
      checkOption(live.options(), optionId, value)
      if (overdue()) return
      // The phase changes immediately before dispatch, without an async gap.
      dispatched = true
      sending(answer)
      try { await live.setOption(optionId, value); took() } catch (error) { refused(error); throw error }
      if (!overdue()) finish(() => resolve(null))
    })().catch(error => {
      // Observe failures even after the caller has stopped waiting.
      if (!overdue()) finish(() => reject(error))
    })
  })
}

// What is kept for the desk hangs on its registry, never on the context: a window's request can have one of its own.
const unavailableNoticeFolders = new WeakMap<HostContext['registry'], Set<string>>()

/** The names on their way to an agent for one conversation, and the newest it has taken. Gone once none is on its way. */
interface Renames { asked: number; open: number; taken: Name & { readonly order: number } }
/** `chosen`: somebody's own words, not a line the desk took from a message. */
interface Name { readonly title: string; readonly chosen: boolean }
const renamesOf = new WeakMap<HostContext['registry'], Map<SessionKey, Renames>>()
const applyingTurnEdits = new WeakMap<HostContext['registry'], Set<SessionKey>>()

/**
 * Names a conversation with the agent that keeps its name. Each name goes at once, so one the agent never answers holds
 * no other up; an older one that settles after a newer one was taken may have replaced it, so the newer is put back.
 */
async function nameWithAgent(ctx: HostContext, runtime: RuntimeId, id: SessionId, name: Name, send: () => Promise<void>): Promise<void> {
  const all = renamesOf.get(ctx.registry) ?? new Map<SessionKey, Renames>()
  renamesOf.set(ctx.registry, all)
  const key = sessionKey(runtime, id)
  const renames = all.get(key) ?? { asked: 0, open: 0, taken: { order: 0, title: '', chosen: false } }
  all.set(key, renames)
  let order = ++renames.asked
  renames.open++
  let kept: Promise<void> | undefined
  const list = (one: Name) => { kept = listName(ctx, runtime, id, one) }
  try {
    await send()
    if (order > renames.taken.order) {
      renames.taken = { order, ...name }
      list(name)
    }
  } finally {
    try {
      // Also after a failure: a request that was given up on may still have been acted on.
      while (order < renames.taken.order) {
        const newest = renames.taken
        order = newest.order
        // Only on a handle that is open: a name must not reopen a conversation the person has closed or archived.
        await ctx.registry.get(runtime, id)?.live?.setTitle(newest.title)
        if (renames.taken === newest) list(newest)
      }
    } finally {
      if (--renames.open === 0) all.delete(key)
    }
  }
  await kept
}

/** Puts a name in the list. Whether somebody chose it is known before the list says it, and goes with it. */
const listName = (ctx: HostContext, runtime: RuntimeId, id: SessionId, { title, chosen }: Name): Promise<void> => {
  const kept = ctx.chatNames.give([{ runtime, id, name: chosen ? title : null }]).catch(() => {})
  ctx.sessionIndex.setTitle(runtime, id, title.trim() || null)
  return kept
}

/** Names a conversation. The person's own window and phone say what they chose; the desk names a task by its first line too. */
export async function nameConversation(ctx: HostContext, params: HostParams<'session/setTitle'>, chosen = true): Promise<null> {
  const root = ctx.conversations.read(params)?.segments[0], name: Name = { title: params.title, chosen }
  // From here the name is the person's: no agent is asked for one, and one being asked for is dropped.
  // The name does not wait for that to be written: the next name, with nothing left to write, would go first.
  const settled = ctx.chatNames.settle(root?.runtime ?? params.runtime, makeSessionId(root?.sessionId ?? params.sessionId)).catch(() => {})
  if (root) {
    await ctx.names.set(root.runtime, root.sessionId, params.title)
    await Promise.all([settled, listName(ctx, root.runtime, root.sessionId, name)])
    return null
  }
  const runtime = ctx.runtimes.resolve(params), id = makeSessionId(params.sessionId)
  if (runtime.historyAuthorityKnown?.() === false) await ctx.runtimes.ensureStarted(runtime)
  // The runtime's own name when it keeps one, the host's when it does
  // not. Never both: see `SessionNames`. ACP has no way to name a
  // session at all, so this used to reach the adapter and throw — the
  // rename was offered, went through the store, and failed at the
  // bottom, which is how three conversations on one agent stayed three
  // rows all called after the agent.
  if (runtime.info.capabilities.nameHistory) {
    await nameWithAgent(ctx, runtime.info.id, id, name, async () => (await ctx.sessions.live(params)).setTitle(params.title))
  } else {
    await ctx.names.set(runtime.info.id, id, params.title)
    await listName(ctx, runtime.info.id, id, name)
  }
  await settled
  return null
}

const folderKey = (cwd: string): string => {
  try { return realpathSync(cwd) } catch { return resolve(cwd) }
}

/** A notice, never a reason to fail the open or resume it rides on. */
const announceUnavailableTools = async (ctx: HostContext, runtime: AgentRuntime, session: Session, check: () => void = () => {}): Promise<void> => {
  try {
    await announceUnavailableToolsOnce(ctx, runtime, session, check)
  } catch {
    // The conversation opened; a folder we could not judge gets no notice.
    check()
  }
}

const announceUnavailableToolsOnce = async (ctx: HostContext, runtime: AgentRuntime, session: Session, check: () => void): Promise<void> => {
  check()
  if (!runtime.info?.capabilities?.pluginTools || !runtime.pluginToolsAvailableAt) return
  const available = await runtime.pluginToolsAvailableAt(session.cwd)
  check()
  if (available) return
  const body = (await runtime.pluginToolsProblemAt?.(session.cwd)) ?? runtime.info.presentation.pluginToolsUnavailable
  check()
  if (!body) return
  const folder = folderKey(session.cwd)
  let announced = unavailableNoticeFolders.get(ctx.registry)
  if (!announced) {
    announced = new Set()
    unavailableNoticeFolders.set(ctx.registry, announced)
  }
  if (announced.has(folder)) return
  announced.add(folder)
  ctx.push({
    method: 'person/notice',
    params: { notice: {
      id: randomUUID(),
      where: 'inbox',
      title: 'Board tools are unavailable in this folder',
      body,
      from: { runtime: String(runtime.info.id), sessionId: String(session.id), name: runtime.info.presentation.name },
      at: Date.now(),
    } },
  })
}

const closeSession = async (ctx: HostContext, params: { runtime: RuntimeId; sessionId: SessionId }): Promise<null> => {
  ctx.computerStop?.(params.runtime, params.sessionId)
  ctx.registry.cancelPendingOpen(params.runtime, makeSessionId(params.sessionId))
  ctx.ceilings.settleHeld(params.runtime, params.sessionId)
  try {
    await ctx.sessions.closePane(params)
  } finally {
    // In-flight tools can ask while the asynchronous close is still pending.
    ctx.ceilings.settleHeld(params.runtime, params.sessionId)
  }
  return null
}

/**
 * A window let go of a conversation. Asked with `keepWorking` — the person closed its pane — a turn in flight keeps
 * running, because a pane going away is never a stop, and the host lets go of the conversation once its work ends.
 * Without it, and for remove, delete and the rest, the conversation closes at once.
 */
const closePane = async (ctx: HostContext, params: { runtime: RuntimeId; sessionId: SessionId; keepWorking?: boolean }): Promise<null> => {
  const address = { runtime: params.runtime, sessionId: params.sessionId }
  if (params.keepWorking === true && ctx.sessions.closePaneWhenQuiet(address)) return null
  return closeSession(ctx, address)
}

/** Takes a conversation off the lists, until it is brought back. Null when it stays, because it is no longer `unused` once its folder has been read. */
export const removeConversation = async (ctx: HostContext, { runtime, sessionId }: { runtime: RuntimeId; sessionId: SessionId }, unused?: () => boolean): Promise<HostResult<'session/remove'> | null> => {
  const remembered = await ctx.sessionWorktrees.remember(runtime, sessionId, true).then(() => true, () => false)
  if (unused?.() === false) return null
  // One nobody used goes whether or not its agent lets go of it.
  await closeSession(ctx, { runtime, sessionId }).catch((error: unknown) => { if (!unused) throw error })
  await ctx.transcripts.flushSession(runtime, sessionId)
  if (unused?.() === false) return null
  const result = ctx.sessionIndex.setRemoved(runtime, sessionId, true)
  ctx.push({ method: 'session/removed', params: { runtime, sessionId, deleted: false } })
  return { ...result, ...(!remembered ? { warning: 'The session’s worktree was kept, because the computer could not check what is in it.' } : {}) }
}

/** The empty folder the desk made for a conversation that named none, by the conversation it was made for. */
const madeFolders = new WeakMap<AgentSession, string>()

/** Takes a conversation whose first message never left off the lists, unless the person has begun to use it: then it is theirs. Whether it went. */
export const removeUnsent = async (ctx: HostContext, at: { readonly runtime: RuntimeId; readonly sessionId: SessionId }): Promise<boolean> => {
  const now = ctx.registry.get(at.runtime, at.sessionId), live = now?.live, folder = live && madeFolders.get(live)
  // Words the person queued may already be on their way: gone from the queue, with no turn to show yet, by the checks below.
  if (now?.queue.messages.length) return false
  const removed = await removeConversation(ctx, at, () => {
    const record = ctx.registry.get(at.runtime, at.sessionId)
    return !record || !(record.session.turns.some(turn => turn.items.some(item => item.type === 'userMessage')) || record.running.size || record.approvals.size || record.queue.messages.length || ctx.queue.busy(record))
  }).catch(() => null)
  // The copy made for a commit goes too, on record, so that bringing the conversation back makes it again. Nobody is told, so no report goes to the Trash.
  if (removed && ctx.sessionWorktrees.test(at.runtime, at.sessionId)) await ctx.sessionWorktrees.cleanup(at.runtime, at.sessionId, false, false, true).catch(() => {})
  // So does the folder the desk made for it, unless something was put in it.
  if (removed && folder) await rmdir(folder).catch(() => {})
  return removed !== null
}

/** Whether closing its agent would end something: a turn, a question, a message on its way, a background task, a sub-agent. */
const atWork = (ctx: HostContext, runtime: RuntimeId, id: SessionId): boolean => {
  const record = ctx.registry.get(runtime, id)
  return !!record && (isBusy(record.session) || record.running.size > 0 || record.approvals.size > 0 || ctx.queue.busy(record) || workOutlastsTurn(record))
}

/**
 * Archive authority and worktree cleanup are shared by the row and Team wrap. `mayOpenInMain`: a person pressed Restore,
 * so it comes back in the main checkout when its worktree cannot (`SessionWorktrees.comeBack`).
 */
export const archiveConversation = async (ctx: HostContext, params: HostParams<'session/archive'>, check: () => void = () => {}, mayOpenInMain = true): Promise<HostResult<'session/archive'>> => {
  check()
  const runtime = ctx.runtimes.resolve(params)
  const id = makeSessionId(params.sessionId)
  // Stop comes from the notice of an archive that found something running: the conversation is in the archive already.
  // Restored since, in this window or another, it is only stopped: Stop never archives.
  if (params.archived && params.stop) {
    await stopRunning(ctx, runtime.info.id, id)
    return ctx.sessionIndex.archived(runtime.info.id, id) ? settleArchived(ctx, runtime.info.id, id) : null
  }
  if (runtime.historyAuthorityKnown?.() === false) await ctx.runtimes.ensureStarted(runtime)
  check()
  if (!params.archived && !runtime.info.capabilities.archiveHistory) await ctx.archive.requireReadable()
  check()
  const remembered = await ctx.sessionWorktrees.remember(runtime.info.id, id, true, check).then(() => true, () => false)
  check()
  // An idle agent still open where the conversation does not come back opens again where it does.
  if (!params.archived && ctx.registry.get(runtime.info.id, id)?.live && !atWork(ctx, runtime.info.id, id) &&
      (ctx.sessionWorktrees.inMain(runtime.info.id, id) || !await access(ctx.sessionIndex.get(runtime.info.id, id)?.cwd ?? '').then(() => true, () => false))) {
    await closeSession(ctx, { runtime: runtime.info.id, sessionId: id })
  }
  // What still waits to be written names the folder it was in, and must not come after the one it comes back in.
  if (!params.archived) ctx.sessionIndex.flush(runtime.info.id, id)
  check()
  const restored = params.archived ? {} : await ctx.sessionWorktrees.comeBack(runtime.info.id, id, check, () => atWork(ctx, runtime.info.id, id), mayOpenInMain)
  check()
  // Archive removed the worktree, and the archive listing measured its folder
  // as gone. Measure the restored folder before the row returns, or the
  // sidebar files it under the gone folders until something re-measures it.
  if (restored.cwd) await ctx.sessionIndex.refreshMissingFolder(restored.cwd, params.runtime, makeSessionId(params.sessionId))
  check()
  if (runtime.info.capabilities.archiveHistory) await runtime.archiveSession(id, params.archived)
  else await ctx.archive.set(runtime.info.id, id, params.archived)
  await ctx.servers.close({ runtime: runtime.info.id, sessionId: id }, params.archived)
  check()
  if (params.archived && runtime.info.capabilities.resume) await ctx.sessions.releaseQuiet({ runtime: runtime.info.id, sessionId: id })
  check()
  ctx.sessionIndex.setArchived(runtime.info.id, id, params.archived)
  if (params.archived) return settleArchived(ctx, runtime.info.id, id, !remembered)
  return restored.warning ? { warning: restored.warning, ...(restored.aside ? { aside: restored.aside } : {}) } : null
}

/** What goes on in an archived conversation that nobody sees any more. */
const stillRunning = (ctx: HostContext, runtime: RuntimeId, id: SessionId): Promise<RunsFor> =>
  ctx.stillRunning.of(runtime, id, ctx.sessionWorktrees.endingFolder(runtime, id))

const STOP_WAIT_MS = 10_000
/** The person pressed Stop for an archived conversation: its turn, its background tasks and its terminals end, and nothing that waits starts. */
const stopRunning = async (ctx: HostContext, runtime: RuntimeId, id: SessionId): Promise<void> => {
  // Held first, as the conversation's own Stop does: the next message would begin a turn that nobody sees.
  const record = ctx.registry.get(runtime, id)
  if (record) {
    ctx.queue.stopHolds(record)
    // One set for later holds only itself everywhere else. In the archive its turn would begin unseen as well.
    if (ctx.sessionIndex.archived(runtime, id)) {
      ctx.registry.holdBehind(record, () => true, 'It was stopped in the archive.', true)
      ctx.queue.push(record)
    }
  }
  // The agent answers a stop when it has taken it, and ends its work a moment later.
  const ends = Date.now() + STOP_WAIT_MS
  const over = async (goesOn: () => boolean): Promise<void> => { while (goesOn() && Date.now() < ends) await new Promise(resolve => setTimeout(resolve, 50)) }
  // A question nobody will answer now must not hold up the stop, nor stay behind when its turn is over.
  const withdraw = (): Promise<void> => ctx.sessions.withdrawQuestions(runtime, id, 'It was stopped in the archive.')
  await withdraw()
  // One that is only starting has nothing to interrupt yet.
  await over(() => ctx.stillRunning.turn(runtime, id) === 'starting')
  if (ctx.stillRunning.turn(runtime, id) === 'running') {
    // It can end by itself in the same moment.
    await stopAsPerson(ctx, { runtime, sessionId: id }).catch((error: unknown) => { if (ctx.stillRunning.turn(runtime, id)) throw error })
    await over(() => ctx.stillRunning.turn(runtime, id) !== null)
  }
  await withdraw()
  await Promise.all(ctx.stillRunning.tasks(runtime, id).map(task => stopTask(ctx, { runtime, sessionId: id, taskId: task.id })))
  await over(() => ctx.stillRunning.tasks(runtime, id).length > 0)
  const { terminals } = await stillRunning(ctx, runtime, id)
  await Promise.all(terminals.map(terminal => ctx.terminals.close(terminal)))
}

/** The terminals of a conversation that is gone end with it, unless one still runs something: then its worktree stays. */
export const endIdleTerminals = async (ctx: HostContext, runtime: RuntimeId, id: SessionId): Promise<void> => {
  const { terminals, running } = await stillRunning(ctx, runtime, id)
  if (!running) await Promise.all(terminals.map(terminal => ctx.terminals.close(terminal)))
}

/** The archive's part with the worktree. While something runs it stays; terminals at their prompt end before it goes. */
export const settleArchived = async (ctx: HostContext, runtime: RuntimeId, id: SessionId, unread = false): Promise<HostResult<'session/archive'>> => {
  // What archiving does with the worktree is the person's setting
  // (Settings › Archive); removing it, branch kept, is the default.
  const mode = archiveWorktreeOf(ctx.state.state.preferences)
  const { terminals, running, runs } = await stillRunning(ctx, runtime, id)
  if (running) {
    let left = leftRunning.get(ctx.registry)
    if (!left) leftRunning.set(ctx.registry, left = new Map())
    left.set(sessionKey(runtime, id), { runtime, sessionId: id })
    const stays = mode !== 'keep' && await ctx.sessionWorktrees.holdRunning(runtime, id)
    // With Keep the worktree it stays for that, whatever runs: it is then in no list of kept worktrees.
    const worktree = await ctx.sessionWorktrees.stays(runtime, id, mode === 'keep' ? 'setting' : 'running')
    return { running, runs: runs!, ...(stays ? { warning: 'Its worktree stays.' } : {}), ...(worktree ? { worktree } : {}) }
  }
  if (mode === 'keep') {
    await ctx.sessionWorktrees.reconcile(runtime, id)
    const worktree = await ctx.sessionWorktrees.stays(runtime, id, 'setting')
    return worktree ? { worktree } : null
  }
  if (ctx.sessionWorktrees.endingFolder(runtime, id)) await Promise.all(terminals.map(terminal => ctx.terminals.close(terminal)))
  const outcome = await ctx.sessionWorktrees.cleanup(runtime, id, unread, mode === 'removeAndDeleteMerged', ctx.untold)
  return outcome.warning || outcome.went || outcome.worktree ? outcome : null
}

/** Archived with something still running: where to look for terminals, not what is true by now. */
const leftRunning = new WeakMap<HostContext['registry'], Map<string, { readonly runtime: RuntimeId; readonly sessionId: SessionId }>>()
const archivedRunning = async (ctx: HostContext): Promise<HostResult<'session/archivedRunning'>> => {
  const left = leftRunning.get(ctx.registry), found: HostResult<'session/archivedRunning'>[number][] = []
  // One can begin again in the archive too: a message set for later goes out.
  const asked = new Map([...left ?? [], ...ctx.stillRunning.conversations().map(at => [sessionKey(at.runtime, at.sessionId), at] as const)])
  for (const [key, at] of asked) {
    const { running, runs, detail } = ctx.sessionIndex.archived(at.runtime, at.sessionId) ? await stillRunning(ctx, at.runtime, at.sessionId) : {} as Partial<RunsFor>
    if (running) found.push({ ...at, title: ctx.sessionIndex.title(at.runtime, at.sessionId), running, runs: runs!, ...(detail ? { detail } : {}) })
    else left?.delete(key)
  }
  return found
}

/** With why it is not in its own worktree as that is now: what the host holds can be from before a return. */
const placed = (session: Session, warning: string | undefined): Session => {
  if (session.worktreeWarning === warning) return session
  const { worktreeWarning: _before, ...rest } = session
  return warning ? { ...rest, worktreeWarning: warning } : rest
}

const leavingArchive = new WeakMap<HostContext['registry'], Map<string, Promise<void>>>()
/**
 * Somebody opens it or is about to work in it. An agent that keeps its own archive refuses to open what is in it. One that
 * cannot have its worktree back stays there, and `WorktreeStaysAway` says why.
 */
export const leaveArchive = async (ctx: HostContext, runtime: RuntimeId, sessionId: SessionId, check?: () => void): Promise<void> => {
  if (!ctx.sessionIndex.archived(runtime, sessionId)) return
  let leaving = leavingArchive.get(ctx.registry)
  if (!leaving) leavingArchive.set(ctx.registry, leaving = new Map())
  const held = leaving, key = sessionKey(runtime, sessionId)
  // Opening, typing and Enter ask for it a moment apart, and it leaves once. One that gave up leaves the next to try.
  for (let pending = held.get(key); pending; pending = held.get(key)) await pending.catch(() => {})
  if (!ctx.sessionIndex.archived(runtime, sessionId)) return
  const mine = archiveConversation(ctx, { runtime, sessionId, archived: false }, check, false).then(() => {}).finally(() => { held.delete(key) })
  held.set(key, mine)
  await mine
}

/** The same for words on their way to it. What would refuse them is asked first: a wrapped Team's conversation stays in the archive. */
export const leaveArchiveToSend = async (ctx: HostContext, params: { runtime: RuntimeId; sessionId: SessionId }): Promise<void> => {
  if (ctx.sessionIndex.archived(params.runtime, params.sessionId)) ctx.sessions.assertDispatchable(params)
  await leaveArchive(ctx, params.runtime, params.sessionId)
}

/** Whose hands a first message is in. When that window goes, the others are told that the message waits. */
const asking = (ctx: HostContext): Asking => ({ window: ctx.clientSignal, gone: () => ctx.push({ method: 'session/startRecovery/changed', params: {} }) })

/** What came for a start that is over goes, unless somebody has used it since. Nobody is there to be told what stays. */
export const takeAwayLate = async (ctx: HostContext, made: HostParams<'session/startRecovery/takeBack'>): Promise<void> => {
  const { kept } = await takeBackStart(ctx, made, removeUnsent).catch((error: unknown) => ({ kept: String(error) }))
  if (kept) ctx.logger.warn('what a start made too late was kept', { kept })
}

/** How long a new chat waits for its worktree to be saved as its own. Another worktree's removal can be in front of it. */
const WORKTREE_SAVE_MS = 5_000

/** Shared allocation path; the optional receipt is host-only and marks the runtime effect. */
export function createConversation(ctx: HostContext, params: HostParams<'session/create'>, effectStarted?: EffectStarted,
  /** The handle the creation attached, handed over the moment it is attached, before any later await. */
  attached?: (live: AgentSession) => void,
  /** Host-only proof of the opening choices before a brief becomes usable. */
  admit?: (live: AgentSession) => Promise<void>): Promise<HostResult<'session/create'>> {
  const create = () => createIn(ctx, params, effectStarted, attached, admit)
  // Until the desk holds it, only this says that the folder is in use.
  return typeof params.options.cwd === 'string' ? ctx.stillRunning.starting(params.options.cwd, null, create) : create()
}

const createIn = async (ctx: HostContext, params: HostParams<'session/create'>, effectStarted: EffectStarted | undefined,
  attached: ((live: AgentSession) => void) | undefined, admit: ((live: AgentSession) => Promise<void>) | undefined): Promise<HostResult<'session/create'>> => {
  // Before any runtime is handed it, here and in a reopen or a fork. The
  // adapters pass a cwd on as given, and an agent reads a relative one
  // against its own working directory, which it has from this process:
  // wherever the app happened to be started. Codex reads an empty one as that
  // directory itself. The conversation's cwd is then an open root, which
  // every confinement check trusts. A reopen or a fork that names no folder
  // keeps the conversation's own.
  assertAbsoluteCwd(params.options)
  const runtime = ctx.runtimes.resolve(params)
  // Routes resolve here and only here. A client-supplied `route` is
  // discarded: the wire names a route by id, the host exchanges the
  // stored credential for a loopback gateway, and only the resolved
  // gateway address reaches the adapter.
  // `attachments` is the host's own, like `route`: a Seat's approved filter
  // is set by `agent/seat` alone, never by whoever calls this.
  // `grant`, `narrowed` and `grantWrite` are the host's own, like `route`: what a conversation may do is set by `session/grant/set` and
  // by the host alone, never by whoever calls this.
  const { route: _clientRoute, testCheckout: _testCheckout, attachments: _clientAttachments, runtimeServers: _clientRuntimeServers, knownCwd: _clientKnownCwd, withheldTools: _clientWithheld, grant: _clientGrant, narrowed: _clientNarrowed, grantWrite: _clientGrantWrite, routeId, ...rest } = params.options as typeof params.options & {
    routeId?: string
    grant?: unknown
  }
  const route = typeof routeId === 'string' ? await ctx.routes.resolve(runtime, routeId) : undefined
  if (params.expectedFolder && rest.cwd === undefined) throw new Error('Choose the folder this conversation should open in.')
  if (params.commit !== undefined && params.mode !== 'test') throw new Error('Choose Test to start at a commit.')
  if (params.mode === 'test' && !rest.cwd) throw new Error('Choose a project folder to test a commit.')
  let test: TestCheckout | undefined
  const allocated = rest.cwd === undefined ? await createChatFolder(ctx.state) : null
  let live: AgentSession, kept = false
  try {
    await ctx.runtimes.ensureStarted(runtime)
    // An explicit start can wait for the disk longer than the passive folder status shown in a menu.
    const source = await workspaceActionPath(rest.cwd ?? allocated!, params.expectedFolder, CONFINE_DEADLINE_MS)
    // An agent handed a folder that is gone starts all the same.
    if (rest.cwd !== undefined && await folderIsGone(source)) throw new Error('The folder this chat would start in is no longer there. Choose another place for it.')
    const control = params.mode === 'test' ? ctx.runtimes.infoOf(runtime).ceilings?.read : undefined
    if (params.mode === 'test') {
      if (!control) throw new Error('Choose an agent with a read-only mode to test a commit.')
      test = await ctx.sessionWorktrees.createTest(source, params.commit)
    }
    const cwd = test?.path ?? source
    // Asked only now that the runtime has started: one that is not up yet reports no capabilities.
    const derived = !test && runtime.info.capabilities.workspaceRoots ? await projectRootsWith(ctx.state, path => ctx.workspaces.realPath(path), cwd, rest.workspaceRoots) : undefined
    // A person's own chat is never offered the Flow seat's ask_agent tool.
    const options: SessionOptions = { ...rest, cwd, ...(derived?.roots ? { workspaceRoots: derived.roots } : {}), ...(route ? { route } : {}), withheldTools: ['ask_agent'] }
    const environment = laneEnvironmentFor(runtime, ctx.laneEnvironment.forCheckout(cwd))
    effectStarted?.()
    const request: SessionOptions = { ...options,
      ...(test ? { requestedCeiling: 'read', testCheckout: true, workspaceRoots: [], options: {
        ...options.options, ...Object.fromEntries(control!.settings.map(setting => [setting.option, setting.value])),
      } } : {}), ...(environment ? { environment } : {}) }
    // Which of its folders the project gave is settled here, once: the creation is judged by this and not by reading the
    // project's links again, which a moment's silence from the disk would turn against the conversation for good.
    if (derived) ctx.sessions.noteProjectRoots(request, derived.project)
    const start = params.start
    const known = start === undefined ? null : ctx.sessionIndex.knownIds(runtime.info.id)
    if (known) for (const record of ctx.registry.all()) {
      if (record.runtime === runtime.info.id) known.add(record.session.id)
    }
    let announced: SessionId | undefined
    try {
      live = await runtime.createSession(request, start === undefined ? undefined : sessionId => {
        if (known?.has(sessionId)) return
        announced = sessionId
        ctx.push({ method: 'session/startRecovery/linked', params: { start, runtime: runtime.info.id, sessionId } })
      })
    } catch (error) {
      // An agent can publish a new chat before it has accepted all the starting settings.
      if (announced !== undefined) {
        const chat = { runtime: runtime.info.id, sessionId: announced }
        if (!await startChatWasUsed(ctx, chat).catch(() => true)) await removeUnsent(ctx, chat)
      }
      throw error
    }
    if (allocated) madeFolders.set(live, allocated)
    try {
      if (test) {
        ctx.sessionWorktrees.pinTest(runtime.info.id, live.id, test)
        await ctx.sessionWorktrees.holdReadOnly(test, live, control)
      }
      if (admit) await admit(live)
    } catch (error) {
      const at = { runtime: runtime.info.id, sessionId: live.id }
      // The desk lists it as soon as it opens, so the person may have begun to use it already.
      if (!test && ctx.registry.get(at.runtime, at.sessionId)) kept = !await removeUnsent(ctx, at)
      else {
        await live.close().catch(() => {})
        ctx.sessionIndex.setRemoved(at.runtime, at.sessionId, true)
        ctx.push({ method: 'session/removed', params: { ...at, deleted: false } })
      }
      if (kept && allocated) await rememberChatFolder(ctx.state, allocated).catch(() => {})
      throw kept && error instanceof StartRefused ? new StartRefused(error.why, true) : error
    }
  } catch (error) {
    // Never remove a caller's folder or files a runtime managed to write.
    if (test) await ctx.sessionWorktrees.abandonTest(test).catch(() => {})
    if (allocated && !kept) await rmdir(allocated).catch(() => {})
    throw error
  }
  if (allocated) await rememberChatFolder(ctx.state, allocated)
  const attaching = ctx.sessions.attach(runtime, live.id, live)
  attached?.(live)
  const opened = await attaching
  if (test) await ctx.sessionWorktrees.remember(runtime.info.id, live.id)
  // Known as the chat's own before anybody hears of the chat: after a kill in between, it would open with nobody looking at
  // its worktree. The next start saves what is missing, so this never waits long, nor fails the chat.
  else if (pathWithin(canonicalPath(join(ctx.state.directory, 'worktrees')), canonicalPath(opened.cwd))) {
    await inTime(ctx.sessionWorktrees.remember(runtime.info.id, live.id), undefined, WORKTREE_SAVE_MS).catch(() => {})
  }
  await announceUnavailableTools(ctx, runtime, opened)
  // Taken last: an agent can write before it is asked, and the window already has what it wrote during the checks.
  const session = ctx.registry.get(runtime.info.id, live.id)?.session ?? opened
  // What attaching hands back is the registry's own copy, which keeps whatever grant the agent echoed in its settings: a
  // window is given the grant the host holds, as everywhere a conversation is read.
  const created = grantedSession(test ? ctx.conversations.project({ ...session, options: live.options() }) : session, ctx.grants.view)
  // The adapter can announce a new session before it returns its id for pinning.
  if (test) ctx.push({ method: 'event', params: { runtime: created.runtime, event: { type: 'session/started', session: created } } })
  return created
}

/** The window and paired devices share the native fork and its inherited limits. */
export function forkConversation(ctx: HostContext, params: HostParams<'session/fork'>, effectStarted?: EffectStarted): Promise<Session> {
  const fork = () => forkFrom(ctx, params, effectStarted)
  const cwd = params.options?.cwd ?? ctx.registry.get(params.runtime, params.sessionId)?.session.cwd ?? ctx.sessionIndex.get(params.runtime, params.sessionId)?.cwd
  return typeof cwd === 'string' ? ctx.stillRunning.starting(cwd, null, fork) : fork()
}

/** Whether the folder at a conversation's path is still the one saved for it. True where none was saved. */
export const inSavedFolder = async (ctx: HostContext, runtime: RuntimeId, id: SessionId, cwd: string): Promise<boolean> => {
  const saved = ctx.sessionIndex.folder(runtime, id)?.binding
  // The same rule as a reply: a disk's new device number alone is the same folder.
  return !saved || readWorkspaceFolder(cwd).then(now => sameWorkspaceFolder(now, { path: saved.path })
    && !(saved.identity && now.identity && otherFolderIdentity(saved.identity, now.identity)), () => false)
}

/** The conversation a review asks about; none where its folder was replaced, which holds another's work. */
const reviewed = async (ctx: HostContext, params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }) => {
  const record = ctx.registry.get(params.runtime, params.sessionId)
  return record && await inSavedFolder(ctx, record.runtime, record.session.id, record.session.cwd) ? record : undefined
}

/**
 * A copy without another folder of its own goes on in its source's: refused where that is no longer the folder the
 * source worked in, or the copy would hold the earlier folder's turns with nothing to say they are not this one's.
 */
const assertForkFolder = async (ctx: HostContext, runtime: RuntimeId, id: SessionId, cwd: string | undefined): Promise<void> => {
  const saved = ctx.sessionIndex.folder(runtime, id)?.binding
  if (!saved?.identity) return
  const read = await measureWorkspaceFolder(cwd ?? saved.path)
  // One that is gone or does not answer is said as that where the copy is made.
  if (read.settled !== 'value' || (read.value.path !== saved.path && cwd !== undefined)) return
  if (read.value.path !== saved.path || (read.value.identity && otherFolderIdentity(saved.identity, read.value.identity))) throw changedWorkspaceFolder()
}

const forkFrom = async (ctx: HostContext, params: HostParams<'session/fork'>, effectStarted?: EffectStarted): Promise<Session> => {
  if (ctx.briefs.readOnly(params.runtime, params.sessionId)) throw new Error('Start a new conversation to work outside this read-only conversation.')
  assertAbsoluteCwd(params.options)
  const runtime = ctx.runtimes.resolve(params)
  const { route: _clientRoute, testCheckout: _testCheckout, attachments: _clientAttachments, runtimeServers: _clientRuntimeServers, knownCwd: _clientKnownCwd, grant: _clientGrant, narrowed: _clientNarrowed, grantWrite: _clientGrantWrite, routeId, ...rest } = (params.options ?? {}) as typeof params.options & {
    routeId?: string
    grant?: unknown
  }
  let options = rest as NonNullable<typeof params.options>
  if (typeof routeId === 'string') {
    options = { ...options, route: await ctx.routes.resolve(runtime, routeId) }
  }
  // A fork is a new conversation, not the Seat: it would run with none of
  // the Seat's approved filter, on the runtime's own defaults. Refused.
  if (ctx.evidence.seats.latestKeptOf(runtime.info.id, params.sessionId)?.runtimeServers !== undefined) throw new Error('This Seat has a frozen native server selection; start a new Seat to choose its servers.')
  const refusal = await ctx.attachments?.forkRefusal(runtime.info.id, makeSessionId(params.sessionId))
  if (refusal) throw new Error(refusal)
  await ctx.runtimes.ensureStarted(runtime)
  const environment = await ctx.laneEnvironment.forSession(String(runtime.info.id), params.sessionId)
  // A fork is a new conversation that would otherwise run without what its source is held to. A source whose limits cannot be read
  // yet is refused here, before the agent is asked to copy it: a copy refused afterwards is still there, in the agent's own history.
  if (ctx.grants.view({ runtime: runtime.info.id, sessionId: makeSessionId(params.sessionId) }).pending) throw new Error(unplacedHelper('fork'))
  await assertForkFolder(ctx, runtime.info.id, makeSessionId(params.sessionId), options.cwd)
  effectStarted?.()
  const live = await runtime.forkSession(makeSessionId(params.sessionId), {
    ...options,
    ...(environment ? { environment } : {}),
  })
  if (live.id === params.sessionId) throw new Error('The agent did not create a separate conversation.')
  // A fork is a new conversation that would otherwise run without limits; it keeps what its source was held to. The row is written
  // before the fork is attached here, and before anything can send it a turn.
  try {
    ctx.grants.carry({ runtime: String(runtime.info.id), sessionId: String(params.sessionId) }, { runtime: String(runtime.info.id), sessionId: String(live.id) })
  } catch (error) {
    // The source turned unreadable while the agent was copying it. The copy is handed to no one, and is not left running.
    await ctx.sessions.closePane({ runtime: runtime.info.id, sessionId: live.id }).catch(() => undefined)
    throw error
  }
  const attached = await ctx.sessions.attach(runtime, live.id, live)
  ctx.sessionIndex.copyFolderSince({ runtime: runtime.info.id, id: makeSessionId(params.sessionId) }, { runtime: runtime.info.id, id: live.id })
  // The carry holds what it wrote on the fork's handle without waiting for the agent. A fork is handed back only once that is done,
  // as a conversation opened again is (`session/resume`), and as the desk has it then: the hold moves the controls, the agent reports
  // each, and the session `attach` returned is how it was before.
  await ctx.grants.hold({ runtime: runtime.info.id, sessionId: live.id })
  return grantedSession(ctx.registry.get(runtime.info.id, live.id)?.session ?? attached, ctx.grants.view)
}

/** The most names one reply carries: what the palette can draw, and what a filtered list with no next page shows. */
const NAMES_FOR_A_SEARCH = 40
const NAMES_FOR_A_LIST = 100

/**
 * Conversations as the host holds them: listing and search across the
 * runtime's own store and the host's, opening, reopening, forking, and the
 * verbs on one conversation that are not a turn.
 */
export const sessionMethods = {
  'session/conversation': (ctx, params) => ctx.conversations.read(params),
  'session/handoffText': (ctx, params) => ctx.conversations.handoffText(params),
  'session/switchAgent': (ctx, params) => ctx.conversations.switchAgent(params),
  'session/switchRecovery': (ctx, params) => ctx.conversations.recover(params),
  'session/loadout': (ctx, params) => ctx.loadouts.read(params.session, params.runtime),
  'session/index': (ctx, params) => ctx.sessionIndex.list(params),
  'session/deskWorked': ctx => ctx.sessionIndex.worked(),
  'session/list': async (ctx, params) => {
    assertAbsoluteCwd(params)
    const runtime = ctx.runtimes.resolve(params)
    const page = await runtime.listSessions({
      ...(params.cursor ? { cursor: params.cursor } : {}),
      ...(params.pageSize ? { pageSize: params.pageSize } : {}),
      ...(params.cwd ? { cwd: params.cwd } : {}),
      ...(params.archived ? { archived: params.archived } : {}),
    })
    return ctx.sessions.withRepos(
      ctx.sessions.routeToHolders(
        runtime,
        await ctx.sessions.applyArchive(runtime, page, params.archived ?? 'exclude'),
      ),
    )
  },

  'session/search': async (ctx, params) => {
    const runtime = ctx.runtimes.resolve(params)
    return ctx.sessions.withRepos(
      ctx.sessions.routeToHolders(runtime, await runtime.searchSessions(params.query)),
    )
  },

  'transcripts/search': (ctx, params) => ctx.transcripts.search(params.query, { includeTools: params.includeTools }),
  'transcripts/searchPage': async (ctx, params) => {
    const text = params.namesOnly ? { hits: [], complete: true } : await ctx.transcripts.searchPage(params.query, { includeTools: params.includeTools })
    // Read after the text, which takes a while: a conversation archived meanwhile is not named.
    const names = ctx.sessionIndex.named(params.query, params.namesOnly ? NAMES_FOR_A_LIST : NAMES_FOR_A_SEARCH, params.includeTeamSeats)
    // A transcript has its agent's time only; beside the lists it is dated as they are.
    const hits = text.hits.map(hit => {
      const row = ctx.sessionIndex.get(hit.summary.runtime, hit.summary.id)
      return row ? { ...hit, summary: { ...hit.summary, updatedAt: Math.max(hit.summary.updatedAt, lastActivity(row)) } } : hit
    })
    return { hits, named: names.data, complete: text.complete && names.complete }
  },

  'session/prepare-eviction': (ctx, params) => ctx.sessions.prepareEviction(params),

  'session/cache-snapshot': (ctx, params) => ctx.sessions.cacheSnapshot(params),

  'session/read': async (ctx, params) => {
    const conversation = ctx.conversations.read(params)
    const active = conversation?.segments.at(-1)
    const historical = !!active && (active.runtime !== params.runtime || active.sessionId !== params.sessionId)
    // Removing an agent leaves the desk’s transcript readable, just like an
    // earlier segment. Neither read should put the session back in the index.
    const runtime = ctx.runtimes.get(params.runtime)
    if (historical || !runtime) {
      const held = ctx.registry.get(params.runtime, params.sessionId)?.session
      const retained = held?.itemsLoaded ? held : await ctx.transcripts.recover(params.runtime, params.sessionId)
        ?? (!runtime ? await readKeptTranscriptFile(join(ctx.state.directory, 'transcripts'), params.runtime, params.sessionId) : null)
      if (retained) return grantedSession(ctx.conversations.project(retained), ctx.grants.view)
    }
    if (!runtime) throw new Error('HarnessDesk has no saved messages for this conversation.')
    const id = makeSessionId(params.sessionId)
    // One that cannot have its worktree back stays in the archive, and is shown there with the reason.
    const stays = params.reopen !== true || historical ? undefined : await leaveArchive(ctx, runtime.info.id, id).then(() => undefined, (error: unknown) => {
      if (error instanceof WorktreeStaysAway) return error.message
      throw error
    })
    const session = await ctx.sessions.read(runtime, id, { keepArchived: params.reopen !== true || stays !== undefined })
    if (!historical) ctx.sessionIndex.reopen(session)
    // The pending mark describes this client view, not a new writable fact.
    // Folding it into the record would change the snapshot a protected retry owns.
    const { historyPending, conversation: _nativeLineage, ...facts } = session
    const record = ctx.registry.upsert(historyPending || _nativeLineage !== undefined ? facts : session, ctx.registry.get(session.runtime, session.id)?.live ?? null)
    ctx.sessions.noteReconciled(record, session)
    const read = placed(historyPending ? { ...record.session, historyPending: true } : record.session,
      stays ?? (ctx.sessionIndex.archived(runtime.info.id, id) ? undefined : ctx.sessionWorktrees.inMain(runtime.info.id, id) ?? session.worktreeWarning))
    if (!record.live) await ctx.sessions.releaseBody({ runtime: read.runtime, sessionId: read.id })
    const shown = grantedSession(ctx.conversations.project(read), ctx.grants.view)
    // About this answer only: the index, not the record, holds the mark.
    return ctx.sessionIndex.archived(params.runtime, makeSessionId(params.sessionId)) ? { ...shown, keptArchived: true as const } : shown
  },

  'session/create': (ctx, params) => makeForStart(ctx.state.directory, params.start, ctx.clientSignal, () => createConversation(ctx, params),
    session => ({ session: sessionKey(session.runtime, session.id), delivery: 'ready' }),
    session => takeAwayLate(ctx, { chat: { runtime: session.runtime, sessionId: session.id } })),
  'session/startRecovery/list': ctx => listFailedStarts(ctx.state.directory, file => ctx.firstMessageUnreadable(file)),
  'session/startRecovery/begin': (ctx, params) => beginStart(ctx.state.directory, params, asking(ctx)),
  'session/startRecovery/save': (ctx, params) => saveFailedStart(ctx.state.directory, params, ctx.clientSignal),
  'session/startRecovery/send': (ctx, { id, ...target }) =>
    sendFailedStart(ctx.state.directory, id, sessionKey(target.runtime, target.sessionId), ctx.clientSignal, {
      check: async start => start.runtime && start.runtime !== target.runtime ? 'The saved message belongs to a different agent.'
        : await startFolderIsGone(ctx, { ...start, session: sessionKey(target.runtime, target.sessionId) }) ? 'The folder of this chat is no longer there.' : null,
      open: async () => {
        ctx.sessions.assertDispatchable(target)
        await ctx.sessions.live(target)
      },
      send: (start, began) => {
        const sendAt = start.sendAt !== undefined && start.sendAt > Date.now() ? start.sendAt : undefined
        return queueTurn(ctx, { ...target, input: start.input, sendAt }, began, undefined, true)
      },
    }),
  'session/startRecovery/remove': (ctx, { id }) => removeFailedStart(ctx.state.directory, id, ctx.clientSignal),
  'session/startRecovery/claim': (ctx, { id }) => claimFailedStart(ctx.state.directory, id, asking(ctx), start => startFolderIsGone(ctx, start)),
  'session/startRecovery/takeBack': (ctx, params) => takeBackStart(ctx, params, removeUnsent),

  'session/resume': async (ctx, params) => {
    assertAbsoluteCwd(params.options)
    const runtime = ctx.runtimes.get(params.runtime)
    if (!runtime) throw new Error('This agent was removed from HarnessDesk.')
    ctx.sessions.opening({ runtime: params.runtime, sessionId: makeSessionId(params.sessionId), reading: params.reading === true })
    const coordinatedId = makeSessionId(params.sessionId)
    if (!params.reading) await leaveArchive(ctx, params.runtime, coordinatedId)
    if (runtime.resumeOwner && runtime.beginResumeAttempt) {
      // Laid over what the reopen returns, here, so that one it shares with another caller is read as the host holds it now.
      return grantedSession(await ctx.sessions.coordinatedResume(runtime, coordinatedId, async check => {
        const { route: _route, testCheckout: _testCheckout, attachments: _attachments, runtimeServers: _servers, knownCwd: _cwd, grant: _grant, narrowed: _narrowed, grantWrite: _grantWrite, routeId, ...rest } = (params.options ?? {}) as typeof params.options & { routeId?: string; grant?: unknown }
        let options = rest as NonNullable<typeof params.options>
        if (typeof routeId === 'string') { options = { ...options, route: await ctx.routes.resolve(runtime, routeId) }; check() }
        const frozen = ctx.evidence.seats.latestKeptOf(runtime.info.id, params.sessionId)
        const standing = ctx.evidence.seats.latestOf(runtime.info.id, params.sessionId)?.standing
        if (frozen?.runtimeServers !== undefined) options = { ...options, runtimeServers: frozen.runtimeServers }
        if (standing?.kind === 'ceiling') options = { ...options, requestedCeiling: standing.level }
        const restored = await ctx.sessionWorktrees.prepare(runtime.info.id, coordinatedId, check, options)
        check()
        return restored.cwd ? { ...options, cwd: restored.cwd, knownCwd: restored.cwd } : options
      }, async (live, authority) => {
        const check = () => { if (!authority.current()) throw new OpenUnavailableError() }
        check()
        const record = ctx.registry.get(runtime.info.id, live.id)
        if (!record) throw new OpenUnavailableError()
        const folderGone = await ctx.sessionIndex.refreshMissingFolder(record.session.cwd, params.runtime, makeSessionId(params.sessionId))
        check()
        ctx.loadouts.observe(runtime, live.id, record.session.cwd)
        await announceUnavailableTools(ctx, runtime, record.session, check)
        check()
        // Taken last: what the agent wrote during the checks has already reached the window, which takes this body's words over its own.
        const resumed = placed(record.session, ctx.sessionWorktrees.inMain(runtime.info.id, live.id))
        return ctx.conversations.project(folderGone === undefined ? resumed : { ...resumed, folderGone })
      }), ctx.grants.view)
    }
    const { route: _clientRoute, testCheckout: _testCheckout, attachments: _clientAttachments, runtimeServers: _clientRuntimeServers, knownCwd: _clientKnownCwd, grant: _clientGrant, narrowed: _clientNarrowed, grantWrite: _clientGrantWrite, routeId, ...rest } = (params.options ?? {}) as typeof params.options & {
      routeId?: string
      grant?: unknown
    }
    let options = rest as NonNullable<typeof params.options>
    if (typeof routeId === 'string') {
      options = { ...options, route: await ctx.routes.resolve(runtime, routeId) }
    }
    // A Seat that froze attachments reopens on that filter, revalidated —
    // never on the runtime's defaults. A conversation already live here kept
    // the filter it opened with, and is handed back as it is.
    // A Seat that carries — or should carry — a filter is reopened the one
    // way the host reopens it everywhere: on its frozen, revalidated filter,
    // through the host's shared reopen, so a reconnect already opening it
    // (a queued message, a room post) and this resume are one reopen, never
    // two that race — the second would drop the session under the first's
    // running turn. A conversation already live here kept its filter.
    const sessionId = makeSessionId(params.sessionId)
    const frozenSeat = ctx.evidence.seats.latestKeptOf(runtime.info.id, params.sessionId)
    const standing = ctx.evidence.seats.latestOf(runtime.info.id, params.sessionId)?.standing
    if (frozenSeat?.runtimeServers !== undefined) options = { ...options, runtimeServers: frozenSeat.runtimeServers }
    if (standing?.kind === 'ceiling') options = { ...options, requestedCeiling: standing.level }
    const restored = await ctx.sessionWorktrees.prepare(runtime.info.id, sessionId, undefined, options)
    if (restored.cwd) options = { ...options, cwd: restored.cwd, knownCwd: restored.cwd }
    const record = ctx.registry.forReopen(runtime.info.id, sessionId)
    const scoped = ctx.briefs.readOnly(runtime.info.id, sessionId) || !record?.live && (record?.restedOptions !== undefined || ((await ctx.attachments?.carriesFilter(runtime.info.id, sessionId)) ?? false))
    const resolve = async (): Promise<AgentSession> => {
      // The host's reopen puts the held picks back, and the picks the person
      // left win over any the caller names. A route is not a pick: it is where
      // the conversation runs, so the reopen runs on the one the caller asked for.
      if (scoped) return ctx.sessions.live({ runtime: runtime.info.id, sessionId, ...(options.route ? { route: options.route } : {}) })
      await ctx.runtimes.ensureStarted(runtime)
      await ctx.sessions.prepareReopenTranscript(runtime.info.id, sessionId)
      const environment = await ctx.laneEnvironment.forSession(String(runtime.info.id), params.sessionId)
      return resumeSeatSession(runtime, sessionId, { ...options, ...(environment ? { environment } : {}) },
        ctx.evidence.seats.latestOf(runtime.info.id, params.sessionId)?.checkout.cwd)
    }
    // Every resume is an open of its own, though the adapter may hand back a handle another caller holds too; the
    // scoped path is counted where the host reopens.
    const release = scoped ? undefined : ctx.registry.opening(runtime.info.id, sessionId)
    try {
      let live: AgentSession
      try {
        live = await resolve()
      } catch (error) {
        // The scoped path reopens through the host, which has already worded the
        // refusal and kept its code; wording it again says the sentence twice.
        if (scoped || error instanceof OpenUnavailableError || error instanceof SessionContinuationAvailableError) throw error
        // Archived in the agent's own window: the list here follows.
        if (error instanceof SessionArchivedError) { ctx.sessionIndex.confirmArchived(runtime.info.id, sessionId, true); throw error }
        // A conversation held by another writer is not a failure to explain
        // but a place to be sent; it keeps its own sentence and its code.
        if (isSessionBusy(error)) {
          throw await ctx.sessions.busyElsewhere(runtime, makeSessionId(params.sessionId), error)
        }
        const sentence = ctx.sessions.cannotReopen(runtime, error)
        throw isFolderGone(error)
          ? new SessionFolderGoneError(sentence, folderGoneOf(error))
          : isSessionGone(error)
            ? new SessionGoneError(sentence)
            : new Error(sentence)
      }
      // Resume returns metadata only; the transcript comes from a full read so
      // the user sees their history immediately rather than an empty pane.
      // The read has no settings or options, though — those live on the
      // handle — so both are carried across, or the composer has nothing to
      // render.
      const transcript = await ctx.sessions.read(runtime, live.id)
      const session: Session = { ...transcript, settings: live.settings(), options: live.options() }
      ctx.sessionIndex.reopen(session)
      const resumedRecord = ctx.registry.upsert(session, live)
      ctx.sessions.noteReconciled(resumedRecord, transcript)
      ctx.sessionIndex.record(resumedRecord.session)
      // The limits it stores are held again on this handle, so what is handed back says how: an earlier handle's controls prove nothing of it.
      await ctx.grants.hold({ runtime: runtime.info.id, sessionId: live.id })
      // A prior index miss is only retired by a new filesystem measurement.
      const folderGone = await ctx.sessionIndex.refreshMissingFolder(resumedRecord.session.cwd, params.runtime, makeSessionId(params.sessionId))
      // Ordinary history resumes register directly above rather than through
      // create/fork's attach; observe that handle without changing admission.
      ctx.loadouts.observe(runtime, live.id, resumedRecord.session.cwd)
      await announceUnavailableTools(ctx, runtime, resumedRecord.session)
      // Taken last. The hold moves the controls and the agent reports each, to the record; and what the agent wrote during the
      // checks has already reached the window, which takes this body's words over its own.
      const resumed = placed(resumedRecord.session, ctx.sessionWorktrees.inMain(runtime.info.id, live.id))
      return grantedSession(ctx.conversations.project(folderGone === undefined ? resumed : { ...resumed, folderGone }), ctx.grants.view)
    } finally { release?.() }
  },

  'session/fork': (ctx, params) => forkConversation(ctx, params),

  'session/opened': (ctx, params) => { ctx.sessionIndex.opened(params.runtime, params.sessionId); return null },
  'session/keepWaiting': (ctx, params) => {
    ctx.quietRuns.keepWaiting(params.runtime, params.sessionId, params.quietSince)
    return null
  },
  'session/markUnread': (ctx, params) => { ctx.sessionIndex.markUnread(params.runtime, makeSessionId(params.sessionId)); return null },
  'session/pins': ctx => ctx.sessionIndex.pins(),
  'session/pin': (ctx, params) => {
    ctx.sessionIndex.setPinned(params.runtime, makeSessionId(params.sessionId), params.pinned)
    return null
  },
  'session/archive': archiveConversation,
  'session/archivedRunning': archivedRunning,
  'session/restoreWorktree': async (ctx, params) => {
    const runtime = ctx.runtimes.resolve(params)
    const id = makeSessionId(params.sessionId)
    const record = ctx.registry.get(runtime.info.id, id)
    if (record?.live && (isBusy(record.session) || record.running.size > 0)) throw new Error('This conversation is still working. Recreate its worktree once the turn ends.')
    // A handle opened before the folder went still points at the old one; the
    // reopen after this starts the conversation in the folder put back.
    if (record?.live) await closeSession(ctx, { runtime: runtime.info.id, sessionId: id })
    const restored = await ctx.sessionWorktrees.recreate(runtime.info.id, id)
    // Measured before answering, as unarchive does, so no push after this
    // still files the conversation under the gone folders.
    await ctx.sessionIndex.refreshMissingFolder(restored.cwd, params.runtime, makeSessionId(params.sessionId))
    return restored
  },
  'session/worktreePreview': (ctx, params) => ctx.sessionWorktrees.preview(params.runtime, makeSessionId(params.sessionId)),
  'session/worktreesAside': ctx => ctx.sessionWorktrees.aside(),
  'session/worktreeFacts': (ctx, params) => ctx.sessionWorktrees.facts(params.paths),
  'session/worktreeAfterRemove': (ctx, params) => ctx.sessionWorktrees.afterRemove(params.runtime, makeSessionId(params.sessionId)),
  'session/revealWorktree': async (ctx, params) => {
    if (!ctx.options.revealPath) throw new Error('Showing a folder in the file browser needs the desktop app.')
    // The conversation is named and never a path: the folder is one of ours, under its own name or one we gave it.
    await ctx.options.revealPath(await ctx.sessionWorktrees.whereIs(params.runtime, makeSessionId(params.sessionId)))
    return null
  },
  'session/keptWorktreesInUse': ctx => ctx.sessionWorktrees.keptInUse(),
  'session/keptWorktreeReview': (ctx, params) => ctx.sessionWorktrees.reviewKept(params.runtime, makeSessionId(params.sessionId)),
  'session/discardWorktreeStatus': (ctx, params) =>
    ctx.sessionWorktrees.discardStatus(params.runtime, makeSessionId(params.sessionId), params.path),
  'session/discardIgnoredWorktree': async (ctx, params) => {
    await ctx.sessionWorktrees.discardIgnored(params.runtime, makeSessionId(params.sessionId), params.stamp)
    ctx.storage.refresh()
    return null
  },
  'session/discardWorktree': async (ctx, params) => {
    const result = await ctx.sessionWorktrees.discard(params.runtime, makeSessionId(params.sessionId), params.stamp)
    if (result.discarded) ctx.storage.refresh()
    return result
  },

  'session/remove': async (ctx, params) => {
    const runtime = ctx.runtimes.resolve(params)
    const id = makeSessionId(params.sessionId)
    if (params.removed) {
      const removed = (await removeConversation(ctx, { runtime: runtime.info.id, sessionId: id }))!
      // Only that it has one. Looking into it takes time, and Undo's seconds have begun.
      return { ...removed, ...(ctx.sessionWorktrees.has(runtime.info.id, id) ? { worktree: true as const } : {}) }
    }
    const result = ctx.sessionIndex.setRemoved(runtime.info.id, id, false)
    const { cwd, warning } = await ctx.sessionWorktrees.comeBack(runtime.info.id, id, () => {}, () => atWork(ctx, runtime.info.id, id))
    if (cwd) await ctx.sessionIndex.refreshMissingFolder(cwd, params.runtime, id)
    return { ...result, ...(warning ? { warning } : {}) }
  },

  'session/delete': async (ctx, params) => {
    const runtime = ctx.runtimes.resolve(params)
    const id = makeSessionId(params.sessionId)
    await ctx.runtimes.ensureStarted(runtime)
    if (runtime.info.capabilities.deleteHistory !== 'trash') {
      throw new Error(runtime.info.capabilities.deleteHistory === 'erase'
        ? `${runtime.info.presentation.name} erases conversations for good, so delete it on the computer.`
        : `${runtime.info.presentation.name} cannot move a stored conversation to the Trash.`)
    }
    await closeSession(ctx, { runtime: runtime.info.id, sessionId: id })
    // The agent's copy first: if it refuses, the stopped conversation's
    // index and body remain available here.
    const remembered = await ctx.sessionWorktrees.remember(runtime.info.id, id, true).then(() => true, () => false)
    // Close and worktree bookkeeping can deliver replay events. Bind the
    // exact owners present just before the delete request; later authority
    // epochs must not be discarded on behalf of this request.
    const conflictOwners = ctx.sessions.conflictOwners(runtime.info.id, id)
    const outcome = await runtime.deleteSession(id)
    await ctx.servers.close({ runtime: runtime.info.id, sessionId: id })
    // Then everything the host was holding about it. A transcript left
    // behind would be re-enriched onto the next session that reused the
    // id, and an archive mark left behind is a row hidden forever.
    await ctx.pictures.forget({ runtime: runtime.info.id, sessionId: id })
    await ctx.transcripts.forget(runtime.info.id, id, { deleteIndex: true })
    await ctx.walkthroughs.forget({ runtime: runtime.info.id, sessionId: id })
    await ctx.sinceMessage.forget({ runtime: runtime.info.id, sessionId: id })
    ctx.sessions.discardConflictOwners(conflictOwners)
    await ctx.loadouts.forget(runtime.info.id, id)
    ctx.sessionIndex.deleted(runtime.info.id, id)
    await endIdleTerminals(ctx, runtime.info.id, id)
    const { warning: worktreeWarning, went, worktree } = await ctx.sessionWorktrees.cleanup(runtime.info.id, id, !remembered, false, ctx.untold)
    // The conversation is gone by now: a file that cannot be read is said, and the rest of the delete goes on.
    const kept: string[] = []
    for (const store of [ctx.archive, ctx.names, ctx.chatNames, ctx.lastPicks, ctx.unsent]) {
      try { await store.forget(runtime.info.id, id) }
      catch (error) {
        if (!(error instanceof HomeFileReadError)) throw error
        kept.push(error.shortMessage)
      }
    }
    const warning = [worktreeWarning, ...kept].filter(Boolean).join(' ')
    const record = ctx.registry.get(runtime.info.id, id)
    if (record) {
      await record.live?.close().catch(() => {})
      ctx.registry.delete(runtime.info.id, id)
    }
    /* Its Seat, if it had one, is closed — never removed: the record outlives
       the conversation it points at, which is exactly when it is needed. */
    await ctx.evidence.seats.closed(runtime.info.id, id, 'deleted')
    // Every window, not only the one that asked: another may be drawing it.
    ctx.push({ method: 'session/removed', params: { runtime: runtime.info.id, sessionId: id, deleted: true } })
    return {
      ...(warning ? { warning } : {}),
      ...(went ? { went } : {}), ...(worktree?.reports ? { reports: worktree.reports } : {}),
      disposition: outcome?.disposition ?? 'trash',
      ...(outcome?.removed !== undefined ? { removed: outcome.removed } : {}),
    }
  },

  'session/close': closePane,

  'session/setTitle': (ctx, params) => nameConversation(ctx, params),

  'session/settings': async (ctx, params) => {
    // The grant is the host's alone: a patch that names one neither sets it nor drops it, and the rest of the patch stands.
    const { grant: _grant, ...patch } = params.patch
    if (ctx.briefs.readOnly(params.runtime, params.sessionId) && ('cwd' in patch || 'workspaceRoots' in patch))
      throw new Error('A read-only conversation stays in its own folder.')
    // The folders are what limits are made for, and what a hold proved was proved on the ones the handle had: a patch that moves them
    // is turned away whole, so that nothing of it is applied and the person is told, and they are the person's again once the limits go.
    // It is judged and applied under the turn a set of limits is held under, so that neither lands in the middle of the other.
    if (Object.hasOwn(patch, 'cwd') || Object.hasOwn(patch, 'workspaceRoots')) {
      await ctx.grants.changeFolders({ runtime: params.runtime, sessionId: makeSessionId(params.sessionId) }, patch, (live) => live.updateSettings(patch))
    } else {
      await (await ctx.sessions.live(params)).updateSettings(patch)
    }
    return null
  },

  'session/options/set': async (ctx, params) => {
    const answer = await setOptionForCaller(async () => {
      const live = await ctx.sessions.live(params)
      ctx.conversations.assertOptionChange(params, live.options())
      return live
    }, params.optionId, params.value, settled => ctx.conversations.sendingOptionChange(params, settled))
    ctx.conversations.rememberOptionChange(params)
    return answer
  },

  'session/grant': (ctx, params) => ctx.grants.view({ runtime: params.runtime, sessionId: makeSessionId(params.sessionId) }),
  'session/grant/set': (ctx, params) => {
    if (ctx.briefs.readOnly(params.runtime, params.sessionId)) throw new Error('This conversation must stay read-only.')
    return ctx.grants.set(params)
  },

  'session/reviewBase': async (ctx, params) => {
    const record = ctx.registry.get(params.runtime, params.sessionId)
    if (!record || !await inSavedFolder(ctx, record.runtime, record.session.id, record.session.cwd)) return { sha: null, source: 'none' }
    const [start, met] = await Promise.all([ctx.reviewBase.read(record.runtime, record.session.id, record.session.cwd, record.session.git?.sha),
      ctx.worktrees.mergeBase(record.session.cwd)])
    return met ? { ...start, met } : start
  },

  'session/reviewParts': async (ctx, params) => {
    const record = await reviewed(ctx, params)
    if (!record) return { head: null, started: false, marked: false, commits: [], rewritten: false, shared: false }
    const { runtime, session: { id, cwd, git, turns } } = record
    const [{ sha }, met, marked] = await Promise.all([ctx.reviewBase.read(runtime, id, cwd, git?.sha), ctx.worktrees.mergeBase(cwd),
      ctx.sinceMessage.marked({ runtime, sessionId: id }, ctx.sessionIndex.folderSince(runtime, id))])
    // Without the time of every turn, none of them says when the agent was not at work.
    const worked = turns.every(turn => typeof turn.startedAt === 'number')
      ? turns.map(turn => ({ from: turn.startedAt!, to: turn.status === 'inProgress' ? null : turn.completedAt ?? null })) : []
    return { started: sha !== null, marked, ...await ctx.sinceMessage.commits(cwd, {
      start: sha, turns: worked, alone: ctx.sessionIndex.worksAlone(runtime, id, cwd), ...(met ? { met: met.sha } : {}),
    }) }
  },

  'session/reviewSince': async (ctx, params) => {
    const record = await reviewed(ctx, params)
    if (!record) return { message: null, since: null, merged: [], answers: [] }
    const { runtime, session: { id, cwd } } = record
    return await ctx.sinceMessage.read({ runtime, sessionId: id }, cwd, { notBefore: ctx.sessionIndex.folderSince(runtime, id) ?? 0, ...(params.after === undefined ? {} : { after: params.after }) })
  },

  'session/reviewCommit': async (ctx, params) => {
    const record = await reviewed(ctx, params)
    if (!record || !isCommitId(params.sha)) return { standing: null }
    const { runtime, session: { id, cwd, git } } = record
    const { sha: start } = await ctx.reviewBase.read(runtime, id, cwd, git?.sha)
    return { standing: await ctx.sinceMessage.standing(cwd, { start, sha: params.sha }) }
  },

  'session/goal': async (ctx, params) => {
    const live = await ctx.sessions.live(params)
    if (!live.setGoal) throw new Error('This runtime does not support session goals.')
    await live.setGoal(params.objective)
    return null
  },

  'session/rollback': async (ctx, params) => {
    const live = await ctx.sessions.live(params)
    if (!live.rollback) throw new Error('This runtime cannot undo turns.')
    const runtime = ctx.runtimes.resolve(params).info.id
    ctx.carryOn.historyChanged(runtime, params.sessionId)
    await live.rollback(params.turns)
    // The conversation dropped those turns, so the host stops claiming
    // them: a later read that no longer lists them is right, not behind.
    const id = makeSessionId(params.sessionId)
    ctx.registry.forgetTurns(runtime, id, params.turns)
    /* And so does the transcript store, which fills a thinner read in from
       what it recorded: untold, it brought the dropped turns back after a
       restart (#156). It drops them from what it kept, whatever the host's
       copy holds, and forgets a transcript with no turn left (review of
       #236, round 1). */
    await ctx.transcripts.dropTurns(runtime, id, params.turns)
    /* And every window is told. This answered `null` and pushed nothing, so
       each view went on drawing the dropped turns until something read the
       conversation again — the pane that asked among them, and any other
       window on the same conversation (#259). What goes out is the
       conversation as it now stands: `session/started` is the whole-session
       event an adapter re-emits when one it has already announced has changed
       under the windows, and a view folding it in drops the turns that are no
       longer in it. */
    const record = ctx.registry.get(runtime, id)
    if (record) {
      ctx.push({ method: 'event', params: { runtime, event: { type: 'session/started', session: record.session } } })
    }
    return null
  },

  /*
   * What is kept (`turn-commits.ts`), answered at once: no Git and no agent is waited for. Only a window asks, for a
   * card it is showing, so the ask also has the desk look, in the background, for what has come since.
   */
  'session/turnCommit': (ctx, params) => {
    const runtime = ctx.runtimes.resolve(params).info.id
    const id = makeSessionId(params.sessionId)
    ctx.lookForCommits(runtime, id)
    const [work] = ctx.sessionIndex.turnWork(runtime, id, params.turnId)
    // A turn from the folder that was here before is not said to be committed in this one.
    const held = work && !fromEarlierFolder(ctx.sessionIndex.folderSince(runtime, id), { startedAt: work.began, completedAt: work.ended })
      ? work.answer : null
    const { head: _head, said: _said, ...answer } = held ?? { head: null, sha: null }
    return Promise.resolve({ ...answer, reverted: ctx.sessionIndex.turnReverted(runtime, id, params.turnId) })
  },

  'session/revertTurn': async (ctx, params) => {
    const record = ctx.registry.get(ctx.runtimes.resolve(params).info.id, makeSessionId(params.sessionId))
    const turn = record?.session.turns.find((entry) => entry.id === params.turnId)
    if (!record || !turn) throw new Error('That turn is not loaded; open the conversation first.')
    // A turn's changes are written only into the folder it made them in.
    if (fromEarlierFolder(ctx.sessionIndex.folderSince(record.runtime, record.session.id), turn)) {
      throw new Error('These edits were made in the folder that was here before. They stay as they are.')
    }
    if (!await inSavedFolder(ctx, record.runtime, record.session.id, record.session.cwd)) throw changedWorkspaceFolder()
    const owner = sessionKey(record.runtime, record.session.id)
    const applying = applyingTurnEdits.get(ctx.registry) ?? new Set<SessionKey>()
    if (applying.has(owner)) throw new Error('Wait for the current Undo or Redo to finish.')
    applyingTurnEdits.set(ctx.registry, applying)
    applying.add(owner)
    try {
      const direction = params.direction ?? 'undo'
      const { cwd, id } = record.session
      if (direction === 'undo') {
        // Nothing is written back on a guess: with no answer from Git, these edits may be committed.
        const held = await gitOps.turnCommits(cwd, turn).catch((cause: unknown) => {
          throw new Error('Git did not answer, so the desk cannot tell whether these edits are committed. Try again.', { cause })
        })
        if (held) {
          throw new Error(held.uncommitted.length > 0
            ? 'Part of these edits is committed. Discard the rest in Changes, or undo the commit in the Repository pane.'
            : 'These edits are committed. Undo the commit in the Repository pane.')
        }
        if (ctx.sessionIndex.turnReverted(record.runtime, id, turn.id)) {
          throw new Error('These edits are already undone. Reopen the chat to Redo.')
        }
      }
      const { files, skipped } = await gitOps.applyTurn(cwd, turn, direction, {
        ...(params.skipUnrecoverable ? { skipUnrecoverable: true } : {}),
      })
      ctx.sessionIndex.setTurnReverted(record.runtime, id, turn.id, direction === 'undo')
      ctx.audit.append({
        at: Date.now(),
        runtime: record.runtime,
        sessionId: id,
        cwd,
        kind: direction === 'undo' ? 'turn/reverted' : 'turn/reapplied',
        steps: files.length,
      })
      return { files, skipped }
    } finally {
      applying.delete(owner)
    }
  },

  /* Compaction and review put work into a conversation as surely as a send
     does, so a wrapped Team's Seat refuses them the way it refuses a send:
     before the conversation is reopened, and again once it is (#1317). */
  'session/compact': (ctx, params) => ctx.sessions.dispatch(params, async live => {
    if (!live.compact) throw new Error('This runtime cannot compact a conversation on demand.')
    await live.compact()
    return null
  }),

  'session/memory': async (ctx, params) => {
    const live = await ctx.sessions.live(params)
    if (!live.setMemoryMode) throw new Error('This runtime has no memory to turn on or off.')
    await live.setMemoryMode(params.enabled)
    return null
  },

  'session/review': async (ctx, params) => {
    const runtime = ctx.runtimes.resolve(params)
    const source = { runtime: runtime.info.id, sessionId: makeSessionId(params.sessionId) }
    // A review in a conversation of its own is a new conversation that would otherwise run without what its source is held to, as a fork
    // would. A source whose limits cannot be read yet is refused here, before the agent is asked to start anything: a review refused
    // afterwards is still running, in the agent's own history. A review in this conversation's own thread is no new conversation.
    if (params.target.delivery === 'detached' && ctx.grants.view(source).pending) throw new Error(unplacedHelper('review'))
    const side = await ctx.sessions.dispatch(params, async live => {
      if (!live.review) throw new Error('This runtime cannot review changes.')
      return live.review(params.target)
    })
    if (!side) return null
    /* A review in a conversation of its own comes back as that conversation,
       attached here as a fork's is: the host holds its handle from the first
       word, so the window that opens it can send to it without reopening it.
       The handle is attached before the limits are written, in the same tick and with nothing awaited between, so that a conversation
       that cannot be handed back is closed through it: unattached, closing it would let go of the desk's record and leave the agent's
       conversation, and the turn it has begun, running. */
    const attached = ctx.sessions.attach(runtime, side.id, side)
    // It keeps what its source was held to, as a fork does. The agent has begun its first turn by now, so a source that turned unreadable
    // while it started is refused and the conversation is not left running: it is left at the narrowest limits there are, closed, as a
    // fork's copy is.
    try {
      ctx.grants.carry({ runtime: String(source.runtime), sessionId: String(source.sessionId) }, { runtime: String(source.runtime), sessionId: String(side.id) }, 'review')
    } catch (error) {
      await ctx.sessions.closePane({ runtime: source.runtime, sessionId: side.id }).catch(() => undefined)
      throw error
    }
    // As for a fork, it is handed back once the limits it carries are held on its own handle and read back.
    await ctx.grants.hold({ runtime: source.runtime, sessionId: side.id })
    return grantedSession(ctx.registry.get(source.runtime, side.id)?.session ?? attached, ctx.grants.view)
  },
} satisfies MethodsUnder<'session/' | 'transcripts/'>
