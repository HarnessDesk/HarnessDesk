import type { AgentEvent, HostMethodName, HostParams, HostResult, RuntimeId, SessionId, TurnStatus, WorktreeMergeAsked, WorktreeMergeBack, WorktreeMergeSeen, WorktreeMergeState } from '@harnessdesk/protocol'
import { sessionKey } from '@harnessdesk/protocol'

import { readSavedFile, savedRecord, writeHomeFile } from './home-file.js'

/**
 * Merges the person asked for ahead of a turn's end: "Let the agent resolve
 * it" hands the agent a conflict and says that the result is merged when the
 * turn ends.
 *
 * The host keeps that and does it. A window used to, from the notice over the
 * open conversation, so the merge waited for that conversation to be looked at
 * again, and a closed window never made it.
 *
 * - **When the conversation's work is over**, which is more than its turn: the
 *   messages due behind it, a question it waits with, and what it left running
 *   (a test run, sub-agents) come first.
 * - **Once.** A merge that cannot be made is `stopped`, with the reason, and is
 *   the person's again: it is not tried later, when they have stopped expecting it.
 * - **Until the person does anything else there.** A Stop, a message, putting the
 *   chat away, or "Don't merge" calls it off (`off`), up to the moment Git begins.
 *   That goes by what they did, at the moment it reaches the host (`actOf`), never by
 *   what came of it: an agent may report a stopped turn as a clean one, and a Stop can
 *   come a moment after the turn.
 * - **Never after a restart.** When the desk starts again nobody can say how long
 *   it was away. What still waited then is `stopped`, and says that.
 * - **Never of a change that cannot be opened.** The window offers no merge of
 *   commits it cannot show, and this is no way around that: it is refused when it
 *   is asked for, with its message, and what the turns left is looked at again
 *   before it is made.
 * - **Kept until it is answered**, over a restart too: a merge made while no
 *   window was open is told in the conversation when it is next opened.
 */

const FORMAT = 1
/** The status that trails a turn, and the message behind it that is just going out, come within this. */
const SETTLE_MS = 250
/** Work that ended without a word of it is noticed within this. */
const LOOK_AGAIN_MS = 5_000
/** Told and never answered, the oldest go first. */
const KEPT_MAX = 200

export interface AskedMerge { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly merge: WorktreeMergeAsked }

export interface MergeWhenDonePort {
  /** A turn, a message due, a question, a background task: the conversation is not done. */
  working(runtime: RuntimeId, sessionId: SessionId): boolean
  /** Its own `turn`, begun or on its way, or a message due `next`; not what outlasts a turn. */
  own(runtime: RuntimeId, sessionId: SessionId): 'turn' | 'next' | null
  /** The turns that go on there now, by id. One that is only on its way has none yet. */
  turns(runtime: RuntimeId, sessionId: SessionId): readonly string[]
  /** Whether messages that could go now wait there for the person to let them: another would wait behind them. */
  held(runtime: RuntimeId, sessionId: SessionId): boolean
  state(path: string): Promise<WorktreeMergeState>
  /** Whether a person can open what a merge at `tip` would bring, or at what the worktree has now. */
  opens(path: string, tip?: string): Promise<boolean>
  /** What the notice's own button does, with its refusals. */
  merge(path: string, base: string, seen: WorktreeMergeSeen): Promise<WorktreeMergeBack>
  changed(runtime: RuntimeId, sessionId: SessionId, merge: WorktreeMergeAsked | null): void
  /** It is merged: the conversation has something new for a person who is elsewhere. */
  landed(runtime: RuntimeId, sessionId: SessionId, at: number): void
  /** Whether the conversation is put away by now, however that came: such a one merges nothing by itself. */
  away(runtime: RuntimeId, sessionId: SessionId): 'archived' | 'removed' | null
  warn(message: string, error: unknown): void
}

interface Entry {
  readonly runtime: RuntimeId
  readonly sessionId: SessionId
  merge: WorktreeMergeAsked
  /** How the turn that ended last did, once one has since it was asked for. One that was stopped is `interrupted`, whatever its agent said. */
  ended?: TurnStatus | undefined
  timer?: ReturnType<typeof setTimeout> | undefined
  /** What it has to wait for besides its conversation: a message going out, the chat being put away. */
  holds: number
  /** When it is next looked at whether the work of one that was called off is over. */
  judging?: { readonly at: number; readonly timer: ReturnType<typeof setTimeout> } | undefined
  /** After a restart its chat went on without the person. */
  byItself?: boolean
  /** What the worktree holds is being read, on the way to the merge. */
  reading?: boolean
  /** Called off, and its turn was then stopped without a Stop of the person's: Send now does that, and the work goes on with the next message. */
  makesRoom?: boolean
}

/**
 * The turns of one conversation that were stopped and have not ended: the agent was told. `next`: the one that was still on
 * its way then. `coming`: how many Stops are on their way to the agent, of which nobody can say yet whether they stop anything.
 */
interface Stops { readonly turns: Set<string>; next: boolean; coming: number }

type Chat = Pick<AskedMerge, 'runtime' | 'sessionId'>

/** What the person did, as the card says it after "Not merged into main:". */
const STOPPED = 'you pressed Stop', WROTE = 'you wrote since', QUEUE = 'you changed the messages waiting', CALLED_OFF = 'you called it off'
const PUT_AWAY = { archived: 'you archived this chat', removed: 'you removed this chat', deleted: 'you deleted this chat' } as const

interface Act {
  readonly chat: Chat
  readonly did: string
  /** It is only true once it has worked: until then the merge waits for it. */
  readonly away?: keyof typeof PUT_AWAY
  /** It ends the turn: what that leaves half done is not merged by any press to come. */
  readonly endsTurn?: true
  /** The one turn it is meant for. Over by then, it stops nothing. */
  readonly turn?: string
  /** It makes the chat go on: a message, or letting those go that wait. */
  readonly goesOn?: true
}

/**
 * The one table of what a person can do in a conversation that calls off its merge: the desk's window and a phone each
 * have a door for most of it. Relayed words are another agent's. An answer to what the agent asked is part of the work,
 * so `approval/respond` is not here; a refusal in the person's own words, or one that ends the turn, is told apart where
 * the request is known (`Host.call`).
 */
const actOf = (method: HostMethodName, params: unknown): Act | null => {
  const asked = (params ?? {}) as { readonly runtime?: unknown; readonly sessionId?: unknown; readonly id?: unknown; readonly relayed?: unknown; readonly archived?: unknown; readonly removed?: unknown; readonly action?: unknown; readonly turn?: unknown }
  const phone = method.startsWith('workspace/'), id = phone && typeof asked.id === 'string' ? asked.id : '', cut = id.indexOf(':')
  const runtime = phone ? id.slice(0, Math.max(0, cut)) : asked.runtime, sessionId = phone ? id.slice(cut + 1) : asked.sessionId
  if (typeof runtime !== 'string' || typeof sessionId !== 'string' || !runtime || !sessionId) return null
  const chat = { runtime: runtime as RuntimeId, sessionId: sessionId as SessionId }
  switch (method) {
    case 'turn/interrupt': case 'workspace/stop': return { chat, did: STOPPED, endsTurn: true, ...(typeof asked.turn === 'string' ? { turn: asked.turn } : {}) }
    case 'tasks/stop': case 'workspace/session/task/stop': return { chat, did: STOPPED }
    case 'turn/send': case 'turn/queue': case 'walkthrough/write': case 'workspace/session/send': case 'workspace/session/steer': return { chat, did: WROTE, goesOn: true }
    case 'turn/steer': return asked.relayed === true ? null : { chat, did: WROTE, goesOn: true }
    case 'turn/queue/cancel': case 'turn/queue/update': case 'turn/queue/move': case 'turn/queue/clear': return { chat, did: QUEUE }
    case 'turn/queue/flush': case 'turn/queue/now': return { chat, did: QUEUE, goesOn: true }
    case 'workspace/session/queue': return { chat, did: QUEUE, ...(asked.action === 'discard' ? {} : { goesOn: true as const }) }
    case 'session/compact': return { chat, did: 'you compacted this chat' }
    case 'session/goal': return { chat, did: 'you changed its goal' }
    case 'session/rollback': case 'session/revertTurn': return { chat, did: 'you took back a turn' }
    // The phone's own archive and delete come through these as well.
    case 'session/archive': return asked.archived === true ? { chat, did: PUT_AWAY.archived, away: 'archived' } : null
    case 'session/remove': return asked.removed === true ? { chat, did: PUT_AWAY.removed, away: 'removed' } : null
    case 'session/delete': return { chat, did: PUT_AWAY.deleted, away: 'deleted' }
    default: return null
  }
}

const closedBefore = (base: string): string => `Not merged into ${base}: HarnessDesk closed before it was made.`
const files = (count: number): string => `${count} ${count === 1 ? 'file' : 'files'}`

/**
 * Why the merge cannot be made from what the worktree holds now, or null when it can. The notice offers the way on, and
 * is read later: what the person can have put right since is said as it was.
 */
const stopsAt = ({ base, branch }: WorktreeMergeAsked, state: WorktreeMergeState): string | null => {
  const not = `Not merged into ${base}`
  if (state.folderGone) return `${not}: this chat’s folder is gone.`
  if (state.projectGone) return `${not}: the project is no longer at ${state.projectGone}.`
  if (state.branch !== branch) return `${not}: this worktree is ${state.branch ? `on ${state.branch} now` : 'on no branch now'}, not ${branch}.`
  if (state.base !== base) return `${not}: this worktree merges into ${state.base ?? 'no branch'} now.`
  if (state.conflicts.length > 0) return `${not}: ${files(state.conflicts.length)} still had conflicts.`
  if (state.changesHooks?.length) return `${not}: this work changes the project’s Git hooks, which run at the merge.`
  if (state.uncommitted.length > 0) return `${not}: ${files(state.uncommitted.length)} ${state.uncommitted.length === 1 ? 'was' : 'were'} not committed.`
  if (state.merging) return `${not}: the merge in this worktree was resolved and not committed.`
  return null
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const PHASES: ReadonlySet<unknown> = new Set<WorktreeMergeAsked['phase']>(['waiting', 'merging', 'merged', 'stopped', 'off'])
const isAsked = (value: unknown): value is WorktreeMergeAsked => isRecord(value) &&
  ['path', 'base', 'branch'].every(key => typeof value[key] === 'string') && PHASES.has(value['phase']) && typeof value['at'] === 'number' &&
  (value['phase'] !== 'merged' || isRecord(value['merged'])) && (value['restarted'] === undefined || value['restarted'] === true) && (value['reason'] === undefined || typeof value['reason'] === 'string')

export class MergesWhenDone {
  readonly #entries = new Map<string, Entry>()
  /** Kept for every conversation, a merge asked for in it or not: one can be asked for while a stopped turn has yet to end. */
  readonly #stops = new Map<string, Stops>()
  readonly #running = new Set<Promise<void>>()
  #writes: Promise<void> = Promise.resolve()
  /** The file could not be read, so nothing is written over it. */
  #unread = false
  #closed = false

  constructor(private readonly file: string, private readonly port: MergeWhenDonePort) {}

  /** What was kept over the restart. A merge that still waited, or was being made, is not made now. */
  async load(now = Date.now()): Promise<void> {
    try {
      const kept = await readSavedFile(this.file, text => {
        const { merges } = savedRecord(this.file, text, FORMAT)
        if (!Array.isArray(merges)) throw new TypeError('Not the merges asked for')
        return merges.filter(isRecord)
      }) ?? []
      for (const { runtime, sessionId, merge: saved } of kept) {
        if (typeof runtime !== 'string' || typeof sessionId !== 'string' || !isAsked(saved)) continue
        // Its work ended with the desk.
        const { work: _, ...merge } = saved
        // Gone on from, and no turn came of it: what the restart before this one stopped is as it was.
        const waited = merge.phase === 'waiting' || merge.phase === 'off' && merge.restarted === true
        const at = { runtime: runtime as RuntimeId, sessionId: sessionId as SessionId }
        const reason = waited ? closedBefore(merge.base)
          : merge.phase === 'merging' ? `HarnessDesk closed while it was merging into ${merge.base}.` : null
        const { path, base, branch } = merge
        this.#entries.set(sessionKey(at.runtime, at.sessionId), { ...at, holds: 0, merge: reason === null ? merge
          : { path, base, branch, phase: 'stopped', at: now, reason, ...(waited ? { restarted: true as const } : {}) } })
      }
      if (this.#entries.size > 0) await this.#save()
    } catch (error) {
      this.#unread = true
      this.port.warn('the merges asked for could not be read', error)
    }
  }

  list(): readonly AskedMerge[] {
    return [...this.#entries.values()].map(({ runtime, sessionId, merge }) => ({ runtime, sessionId, merge }))
  }

  /** Whether one waits for the person: it stopped, and they have not answered it. */
  stopped(runtime: RuntimeId, sessionId: SessionId): boolean {
    return this.#entries.get(sessionKey(runtime, sessionId))?.merge.phase === 'stopped'
  }

  /** The conversations whose merge is still to be made, or is being made: a desk that quits now cuts it off. */
  underWay(): readonly Chat[] {
    return [...this.#entries.values()].filter(({ merge }) => merge.phase === 'waiting' || merge.phase === 'merging')
  }

  /**
   * Asks for the merge with the message it is for. It is written down before the message goes, so that a Stop pressed
   * while that is still on its way finds it, and waits until the agent has it. A message that does not go asks for none.
   *
   * It is asked for ahead of a turn that nobody has stopped: the one that goes on, or the one the message begins. One that
   * was stopped may still be called clean by its agent, and of a message that only waits there comes no turn.
   */
  async askWith<T>(chat: Chat, merge: Pick<WorktreeMergeAsked, 'path' | 'base' | 'branch'>, send: () => Promise<T>): Promise<T> {
    const held = this.#entries.get(sessionKey(chat.runtime, chat.sessionId))
    if (held?.merge.phase === 'merging') throw new Error(`This work is being merged into ${held.merge.base} already.`)
    if (this.#stopped(chat)) throw new Error('The turn here was stopped and has not ended yet, so a merge cannot be asked for ahead. Try again once it has ended.')
    if (this.port.held(chat.runtime, chat.sessionId)) throw new Error('Messages are waiting here, and this one would wait behind them, so a merge cannot be asked for ahead. Send them or take them back first.')
    clearTimeout(held?.timer)
    clearTimeout(held?.judging?.timer)
    const { path, base, branch } = merge
    const entry: Entry = { ...chat, holds: 0, merge: { path, base, branch, phase: 'waiting', at: Date.now() } }
    return this.#ask(entry, send, () => this.#forget(entry))
  }

  /**
   * Asks again for one that was called off, while the work it was for goes on. It waits from the press on, so that what
   * the person does next calls it off again, and is what it was before when it is refused. The rule is that of `askWith`.
   */
  async askAgain(chat: Chat, path: string, may: () => Promise<void>): Promise<void> {
    const entry = this.#entries.get(sessionKey(chat.runtime, chat.sessionId)), was = entry?.merge
    if (!entry || !was || was.path !== path || !(this.#pending(entry) || was.work === 'on' && this.#goesOn(entry) && !this.#stopped(chat))) throw new Error('That merge is no longer there to ask for.')
    // Another window was first.
    if (this.#pending(entry)) return
    const { base, branch } = was
    // The turn that ends from here on is the one it is for.
    entry.ended = undefined
    // The same entry: a message still on its way holds it up, or it would be made before that has its turn.
    entry.merge = { path, base, branch, phase: 'waiting', at: Date.now(), ...(was.restarted && !entry.byItself ? { restarted: true as const } : {}) }
    await this.#ask(entry, may, () => this.#move(entry, was))
  }

  async #ask<T>(entry: Entry, send: () => Promise<T>, refused: () => Promise<void>): Promise<T> {
    const { runtime, sessionId } = entry, { path, base } = entry.merge, key = sessionKey(runtime, sessionId)
    entry.holds++
    this.#entries.delete(key)
    this.#entries.set(key, entry)
    this.port.changed(runtime, sessionId, entry.merge)
    void this.#save()
    try {
      if (!await this.port.opens(path)) throw new Error(`What this branch changes could not be read, so its merge into ${base} cannot be asked for ahead.`)
      return await send()
    } catch (error) {
      if (this.#entries.get(key) === entry && entry.merge.phase === 'waiting') await refused()
      throw error
    } finally {
      entry.holds--
      // The turn it is for can be over already.
      this.nudge(runtime, sessionId)
    }
  }

  /** The person has read it, or answered it otherwise. One still to be made is made. */
  async answered(runtime: RuntimeId, sessionId: SessionId): Promise<void> {
    const entry = this.#entries.get(sessionKey(runtime, sessionId))
    if (entry && !this.#pending(entry)) await this.#forget(entry)
  }

  /** The person said not to. */
  callOff(runtime: RuntimeId, sessionId: SessionId, did = CALLED_OFF): void {
    const entry = this.#entries.get(sessionKey(runtime, sessionId))
    if (entry?.merge.phase === 'waiting') this.#off(entry, did, this.#goesOn(entry) ? 'on' : undefined)
  }

  /** A refusal in the person's own words: a message like any other. */
  refused(chat: Chat): void { this.#acted({ chat, did: WROTE, goesOn: true }) }

  /**
   * An answer that cancels the turn, with a reason or without: a Stop like any other. It counts from here on, and the
   * caller says whether the agent can have had it. Only the turns that went on at the press are meant: one that began since is not stopped.
   */
  cancels(chat: Chat): (had: boolean) => void {
    const meant = new Set(this.port.turns(chat.runtime, chat.sessionId)), over = this.#stopComes(chat)
    this.#acted({ chat, did: STOPPED, endsTurn: true })
    return had => {
      if (had && meant.size === 0) this.#noteStop(chat)
      else if (had) for (const turn of meant) this.#noteStop(chat, turn)
      over()
    }
  }

  /** Something it left running was stopped from the list of all of them. Its turn goes on. */
  taskStopped(chat: Chat): void { this.#acted({ chat, did: STOPPED }) }

  /**
   * The desk has told an agent to end what it does, for whoever asked: the person, the Lead, Send now, a question nobody
   * answered. Every such request comes through here, so what its agent then says of the turn is not all there is to go by.
   */
  interrupted(runtime: RuntimeId, sessionId: SessionId): void {
    const chat = { runtime, sessionId }, entry = this.#entries.get(sessionKey(runtime, sessionId))
    if (!this.#noteStop(chat) || entry?.merge.work !== 'on') return
    // A Stop has said so by now. Without one the work can go on with what waits, and is not asked for until that has its turn.
    entry.makesRoom = true
    void this.#move(entry, { ...entry.merge, work: 'stopped' })
  }

  /** The conversation's turn was stopped by somebody else than its person in it: the Lead, an assistant. */
  stoppedElsewhere(runtime: RuntimeId, sessionId: SessionId): void {
    const entry = this.#entries.get(sessionKey(runtime, sessionId))
    if (entry?.merge.phase === 'waiting') void this.#stop(entry, 'its work was stopped.')
    else if (entry?.merge.work === 'on' && this.#own(entry) === 'turn') this.#off(entry, 'its work was stopped', 'stopped')
  }

  /** Runs a request of the person's, with what it means for the merge asked for in that conversation. */
  async around<M extends HostMethodName>(method: M, params: HostParams<M>, work: () => Promise<HostResult<M>>): Promise<HostResult<M>> {
    const act = actOf(method, params), chat = act?.chat, entry = chat && this.#entries.get(sessionKey(chat.runtime, chat.sessionId))
    if (chat) this.#tidy(chat)
    const over = act?.endsTurn ? this.#stopComes(act.chat, act.turn) : undefined
    if (act && !act.away) this.#acted(act)
    if (!act || !entry) {
      // Stopped while it was on its way, a message that then did not go leaves no turn that was stopped.
      try { return await this.#settling(method, params, await work()) } finally { if (over) over(); else if (chat) this.#tidy(chat) }
    }
    entry.holds++
    let done = false
    try {
      const result = await work()
      done = true
      if (act.away === 'deleted') await this.#forget(entry)
      else if (act.away) this.#acted(act)
      return await this.#settling(method, params, result)
    } finally {
      entry.holds--
      // Asked for again with a message that then did not go: there is no turn to wait for, and what a restart cut off is not merged.
      if (!done && entry.merge.phase === 'waiting' && entry.merge.restarted && this.#own(entry) === null) this.#asRestarted(entry)
      if (over) over()
      else this.#tidy(act.chat)
      this.nudge(act.chat.runtime, act.chat.sessionId)
    }
  }

  /** Whether a turn goes on there, or is on its way: also for a message the host has not begun to send. */
  #going({ runtime, sessionId }: Chat): boolean {
    return this.port.own(runtime, sessionId) === 'turn' || (this.#entries.get(sessionKey(runtime, sessionId))?.holds ?? 0) > 0
  }

  #stopsOf({ runtime, sessionId }: Chat): Stops {
    const key = sessionKey(runtime, sessionId), stops = this.#stops.get(key) ?? { turns: new Set<string>(), next: false, coming: 0 }
    this.#stops.set(key, stops)
    return stops
  }

  /**
   * A Stop is on its way to the agent, and nothing can be asked for ahead of what goes on there. Call the answer once that
   * is over: `interrupted` has written it down by then where the agent was told, and one that was refused has stopped nothing.
   */
  #stopComes(chat: Chat, turn?: string): () => void {
    // Meant for a turn that is over, it stops nothing of what goes on now.
    const comes = turn === undefined || this.port.turns(chat.runtime, chat.sessionId).includes(turn)
    if (comes) this.#stopsOf(chat).coming++
    return () => {
      if (comes) this.#stopsOf(chat).coming--
      this.#tidy(chat)
      const entry = this.#entries.get(sessionKey(chat.runtime, chat.sessionId))
      if (entry?.merge.work !== 'stopped' || entry.makesRoom || this.#stopped(chat)) return
      // They pressed it, so it stays called off; the turn goes on, and it can be asked for again in that.
      if (entry.holds > 0 || this.#own(entry) !== null) void this.#move(entry, { ...entry.merge, work: 'on' })
      else this.#over(entry)
    }
  }

  /** Writes down that what goes on there was stopped, or the one `turn` of it. Whether anything was. */
  #noteStop(chat: Chat, turn?: string): boolean {
    const running = this.port.turns(chat.runtime, chat.sessionId), meant = turn === undefined ? running : running.filter(one => one === turn)
    if (meant.length === 0 && (turn !== undefined || !this.#going(chat))) return false
    const stops = this.#stopsOf(chat)
    for (const one of meant) stops.turns.add(one)
    if (meant.length === 0) stops.next = true
    return true
  }

  /** Nothing goes on there any more, so nothing that was stopped does. */
  #tidy(chat: Chat): void {
    const key = sessionKey(chat.runtime, chat.sessionId), stops = this.#stops.get(key)
    if (!stops) return
    if (!this.#going(chat)) {
      stops.turns.clear()
      stops.next = false
    }
    if (stops.turns.size === 0 && !stops.next && stops.coming === 0) this.#stops.delete(key)
  }

  /** Whether what goes on there now was stopped and has not ended, or a Stop is on its way to it. */
  #stopped(chat: Chat): boolean {
    const stops = this.#stops.get(sessionKey(chat.runtime, chat.sessionId)), running = this.port.turns(chat.runtime, chat.sessionId)
    if (stops === undefined) return false
    if (stops.coming > 0 && this.#going(chat)) return true
    return running.length > 0 ? running.some(one => stops.turns.has(one)) : stops.next && this.#going(chat)
  }

  /**
   * What is still to be made is called off; how one went is behind them once they write on or put the chat away. One that
   * was called off stays while its work goes on, to be asked for again, unless they stopped that; and one that a restart
   * stopped stays when they go on from it, which they may have done without seeing it.
   */
  #acted({ chat, did, away, endsTurn, goesOn }: Act): void {
    const entry = this.#entries.get(sessionKey(chat.runtime, chat.sessionId))
    if (!entry || entry.merge.phase === 'merging') return
    const { merge } = entry, going = this.#goesOn(entry)
    if (merge.phase === 'waiting') return this.#off(entry, did, endsTurn ? entry.holds > 0 || this.#own(entry) === 'turn' ? 'stopped' : undefined : goesOn || going ? 'on' : undefined)
    if (away) return void this.#forget(entry)
    if (endsTurn && going && (merge.work === 'on' || entry.makesRoom)) return this.#off(entry, did, 'stopped')
    if (did === STOPPED) return
    if (goesOn && merge.phase === 'stopped' && merge.restarted) return void this.#move(entry, { ...merge, phase: 'off', work: 'on', at: Date.now() })
    // They are here now, in a turn that began without them.
    if (goesOn && entry.byItself) this.#goneOn(entry)
    if (did !== QUEUE && !(merge.work && going)) void this.#forget(entry)
  }

  #own({ runtime, sessionId }: Entry): 'turn' | 'next' | null { return this.port.own(runtime, sessionId) }

  /** Whether the work that one was asked for, and called off in, is not over: its turn, and the messages waiting behind it. */
  #goesOn(entry: Entry): boolean {
    const own = this.#own(entry)
    return entry.holds > 0 || (entry.merge.work === 'stopped' && !entry.makesRoom ? own === 'turn' : own !== null)
  }

  /** Looks whether that work is over. The first look that is due stands, however much is heard meanwhile. */
  #judge(entry: Entry, after: number): void {
    const at = Date.now() + after
    if (this.#closed || entry.judging && entry.judging.at <= at) return
    clearTimeout(entry.judging?.timer)
    const timer = setTimeout(() => {
      entry.judging = undefined
      if (this.#closed || !entry.merge.work || this.#entries.get(sessionKey(entry.runtime, entry.sessionId)) !== entry) return
      if (this.#goesOn(entry)) this.#judge(entry, LOOK_AGAIN_MS)
      else this.#over(entry)
    }, after)
    timer.unref?.()
    entry.judging = { at, timer }
  }

  /** The work one was called off in is over: nothing asks for it again, and no later turn speaks of it. */
  #over(entry: Entry): void {
    entry.makesRoom = false
    if (entry.merge.restarted) return this.#asRestarted(entry)
    const { work: _, ...merge } = entry.merge
    void this.#move(entry, merge)
  }

  /** What a restart stopped waits for the person again: nothing came of going on, or it went on without them. That is said in one such turn, not in each. */
  #asRestarted(entry: Entry): void {
    const { path, base, branch } = entry.merge
    void this.#move(entry, { path, base, branch, phase: 'stopped', at: Date.now(), reason: closedBefore(base), ...(entry.byItself ? {} : { restarted: true as const }) })
    entry.byItself = false
  }

  /** The person went on from what a restart stopped, and there is a turn of that. */
  #goneOn(entry: Entry): void {
    const { restarted: _, ...merge } = entry.merge
    entry.merge = merge
    entry.byItself = false
    void this.#save()
  }

  /**
   * What the person did in the worktree itself. Merged by a press of their own, or gone, it leaves nothing to ask of
   * them there; with the merge in it aborted, making it all the same would only begin it again.
   */
  async #settling<M extends HostMethodName>(method: M, params: HostParams<M>, result: HostResult<M>): Promise<HostResult<M>> {
    const over = method === 'worktree/remove' || method === 'git/worktreeRemove' || method === 'worktree/bringHome' ||
      (method === 'worktree/mergeBack' && (result as WorktreeMergeBack).kind === 'merged')
    if (method === 'git/mergeAbort') {
      const { root } = params as { readonly root: string }
      for (const { merge, runtime, sessionId } of [...this.#entries.values()]) if (merge.path === root) this.callOff(runtime, sessionId, 'you aborted the merge')
    }
    if (!over) return result
    const { path } = params as { readonly path: string }
    for (const entry of [...this.#entries.values()]) if (entry.merge.path === path && entry.merge.phase !== 'merging') await this.#forget(entry)
    return result
  }

  /** Something happened in a conversation. Cheap for every one that has no merge waiting. */
  heard(runtime: RuntimeId, event: AgentEvent): void {
    if (this.#entries.size === 0 && this.#stops.size === 0) return
    const sessionId = 'sessionId' in event ? event.sessionId : event.type === 'session/started' ? event.session.id : undefined
    if (sessionId === undefined) return
    const key = sessionKey(runtime, sessionId), entry = this.#entries.get(key), stops = this.#stops.get(key)
    if (stops?.next && event.type === 'turn/started') {
      stops.next = false
      stops.turns.add(String(event.turn.id))
    }
    const cut = event.type === 'turn/completed' && stops !== undefined && (stops.turns.delete(String(event.turn.id)) || stops.next)
    if (cut) stops.next = false
    if (stops && event.type !== 'item/delta') this.#tidy({ runtime, sessionId })
    if (!entry) return
    if (event.type === 'turn/started') {
      entry.ended = undefined
      if (entry.merge.restarted && entry.merge.phase === 'stopped') {
        entry.byItself = true
        void this.#move(entry, { ...entry.merge, phase: 'off', work: 'on', at: Date.now() })
      } else if (entry.merge.restarted && !entry.byItself) this.#goneOn(entry)
    }
    if (event.type === 'turn/completed') {
      // An agent may call a turn that was stopped a clean one.
      entry.ended = cut ? 'interrupted' : event.turn.status
      // The next turn is another matter, also when it begins at once. One that made room is followed by a message, which may still be on its way.
      if (entry.merge.work === 'stopped' && !entry.makesRoom) this.#over(entry)
    }
    if (entry.makesRoom && this.port.turns(runtime, sessionId).length > 0 && !this.#stopped({ runtime, sessionId })) {
      entry.makesRoom = false
      void this.#move(entry, { ...entry.merge, work: 'on' })
    }
    if (event.type !== 'item/delta') this.nudge(runtime, sessionId)
  }

  /** The conversation may have settled. */
  nudge(runtime: RuntimeId, sessionId: SessionId): void {
    const entry = this.#entries.get(sessionKey(runtime, sessionId))
    if (entry?.merge.phase === 'waiting') this.#look(entry, SETTLE_MS)
    else if (entry?.merge.work) this.#judge(entry, SETTLE_MS)
  }

  /** Nothing is begun after this; what is being merged is finished, and written down. */
  async close(): Promise<void> {
    this.#closed = true
    for (const { timer, judging } of this.#entries.values()) { clearTimeout(timer); clearTimeout(judging?.timer) }
    await Promise.all([...this.#running])
    await this.#writes
  }

  #pending({ merge }: Entry): boolean { return merge.phase === 'waiting' || merge.phase === 'merging' }

  /** Whether it is still the merge to make here, and nothing goes on that it waits for. */
  #free(entry: Entry): boolean {
    return entry.holds === 0 && !this.port.working(entry.runtime, entry.sessionId)
  }

  #look(entry: Entry, after: number): void {
    clearTimeout(entry.timer)
    if (this.#closed) return
    entry.timer = setTimeout(() => {
      if (this.#closed || entry.merge.phase !== 'waiting' || entry.reading) return
      if (!this.#free(entry)) return this.#look(entry, LOOK_AGAIN_MS)
      const run = this.#run(entry).catch(error => this.port.warn('a merge asked for could not be followed', error)).finally(() => this.#running.delete(run))
      this.#running.add(run)
    }, after)
    entry.timer.unref?.()
  }

  async #run(entry: Entry): Promise<void> {
    const { runtime, sessionId } = entry, { path, base, branch } = entry.merge
    const away = this.port.away(runtime, sessionId)
    if (away) return this.#off(entry, `this chat is ${away}`, undefined)
    const { ended } = entry
    // What a turn that was cut left behind is not what the person asked to have merged.
    if (ended === 'interrupted' || ended === 'inProgress') return this.#stop(entry, 'the turn was stopped.')
    if (ended === 'failed') return this.#stop(entry, 'the turn ended with an error.')
    // The turn that ended was an earlier one, and the work it was asked for has not been done.
    if (this.port.held(runtime, sessionId)) return this.#stop(entry, 'a message here was not sent.')
    if (ended === undefined) return this.#stop(entry, 'no turn came of it.')
    /** Called off, asked for anew, or the desk is closing. */
    const gone = (): boolean => this.#closed || entry.merge.phase !== 'waiting' || this.#entries.get(sessionKey(runtime, sessionId)) !== entry
    try {
      entry.reading = true
      const { state, why } = await this.port.state(path).then(async state => {
        const why = stopsAt(entry.merge, state)
        return { state, why: why === null && state.tip !== null && !await this.port.opens(path, state.tip) ? `Not merged into ${base}: what its commits change could not be read.` : why }
      }).finally(() => { entry.reading = false })
      if (gone()) return
      // Work that began meanwhile comes first, and is looked at anew.
      if (!this.#free(entry)) return this.#look(entry, SETTLE_MS)
      if (why !== null || state.tip === null) return await this.#move(entry, { path, base, branch, phase: 'stopped', at: Date.now(), reason: why ?? `Not merged into ${base}: ${branch} has no commit.` })
      // Out of `waiting` now, and on the disk before Git begins: a crash from here on says that it was merging.
      await this.#move(entry, { path, base, branch, phase: 'merging', at: Date.now() })
      // Bound to the work that was judged. Not to where `base` is: it may move, and the merge then takes it in or stops.
      const outcome = await this.port.merge(path, base, { branch, tip: state.tip, mergeHead: state.mergeHead })
      if (outcome.kind === 'conflicts') return await this.#stop(entry, `it has moved on, and ${files(outcome.conflicts.length)} conflicted with it.`)
      const at = Date.now()
      this.port.landed(runtime, sessionId, at)
      await this.#move(entry, { path, base, branch, phase: 'merged', at, merged: outcome })
    } catch (error) {
      if (gone() && entry.merge.phase !== 'merging') return
      const said = error instanceof Error ? error.message : String(error)
      await this.#move(entry, { path, base, branch, phase: 'stopped', at: Date.now(), reason: /^(?:Nothing was|Not) merged/.test(said) ? said : `Not merged into ${base}. ${said}` })
    }
  }

  #stop(entry: Entry, why: string): Promise<void> {
    const { path, base, branch } = entry.merge
    return this.#move(entry, { path, base, branch, phase: 'stopped', at: Date.now(), reason: `Not merged into ${base}: ${why}` })
  }

  #off(entry: Entry, did: string, work: WorktreeMergeAsked['work']): void {
    const { path, base, branch } = entry.merge
    clearTimeout(entry.timer)
    entry.makesRoom = false
    void this.#move(entry, { path, base, branch, phase: 'off', at: Date.now(), reason: `Not merged into ${base}: ${did}.`, ...(work ? { work } : {}) })
    if (work) this.#judge(entry, SETTLE_MS)
  }

  async #move(entry: Entry, merge: WorktreeMergeAsked): Promise<void> {
    entry.merge = merge
    this.port.changed(entry.runtime, entry.sessionId, merge)
    await this.#save()
  }

  async #forget(entry: Entry): Promise<void> {
    clearTimeout(entry.timer)
    if (!this.#entries.delete(sessionKey(entry.runtime, entry.sessionId))) return
    this.port.changed(entry.runtime, entry.sessionId, null)
    await this.#save()
  }

  #save(): Promise<void> {
    for (const [oldest, { merge }] of this.#entries) {
      if (this.#entries.size <= KEPT_MAX) break
      if (merge.phase !== 'waiting' && merge.phase !== 'merging') this.#entries.delete(oldest)
    }
    this.#writes = this.#writes.then(async () => {
      if (this.#unread) return
      try { await writeHomeFile(this.file, JSON.stringify({ version: FORMAT, merges: this.list() }), 0o600) }
      catch (error) { this.port.warn('the merges asked for could not be saved', error) }
    })
    return this.#writes
  }
}
