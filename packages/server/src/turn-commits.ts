import { isNoticeTurn, sessionKey, subagentsOutlastTurn, type AgentEvent, type RuntimeId, type SessionId, type SessionKey, type Turn } from '@harnessdesk/protocol'

import * as gitOps from './git-ops.js'
import type { SessionRecord } from './registry.js'
import type { KeptTurnCommits, SessionIndex, TurnWork } from './session-index.js'

/**
 * Where a turn's work is in commits, worked out when the turn has ended and
 * kept with the turn, "nowhere" too. A window and a phone read what is kept;
 * nothing waits for it.
 *
 * - **What is said beside a commit comes from the turn's own end**: a later
 *   change by anybody is never taken for the turn's.
 * - **The commit itself can come later**, from the next turn or the person.
 *   When a window looks at a chat, HEAD is read once, and only if it has moved
 *   are the turns without a commit looked at again, and those whose commit it no
 *   longer holds. A turn with nothing kept, from before this or left waiting
 *   when the desk closed, is looked at then too. That gives Committed and no
 *   sentence. One turn at a time, and never for a phone's read.
 * - **After the turn's background work.** A sub-agent or a task the agent left
 *   going can still commit. A server and a plugin's job are there to keep
 *   running and are not waited for; when the next message comes first, the turn
 *   is worked out then. While it waits, a look proves its commit all the same,
 *   since a command the agent left running may run for hours.
 * - **A Git that failed or did not answer says nothing**, so nothing is kept of
 *   it: the next look tries again, and a turn's end that could not be read is
 *   worked out then, bounded by when the turn ended.
 * - **As the turn starts**, the files that already held changes are read, to
 *   say later which of them a commit took in. Those written while an earlier
 *   turn of the same conversation ran are its own work, or cannot be told from
 *   it, and are not kept.
 */

/** The status that trails a turn, and a sub-agent's first word, come within this. */
const SETTLE_MS = 250
/** The reads that opening a chat brings, one for each card, arrive within this: they are one look. */
const GATHER_MS = 100

const edits = (turn: Turn): boolean => turn.items.some((item) => item.type === 'fileChange')

/** Work a turn left going that can still write or commit files. */
const stillAtWork = (record: SessionRecord): boolean =>
  subagentsOutlastTurn(record.session) || record.tasks.some((task) => task.state === 'running' && !task.server && !task.job)

/** What a card shows of a kept answer: a window is told only when this changes. */
const shown = (answer: KeptTurnCommits | null): string =>
  JSON.stringify([answer?.sha ?? null, answer?.commits ?? [], answer?.uncommitted ?? [], answer?.before ?? []])

export interface TurnCommitsPort {
  record(runtime: RuntimeId, id: SessionId): SessionRecord | undefined
  /** Every session this conversation has been: more than one where it changed agents. */
  sessions(runtime: RuntimeId, id: SessionId): readonly { readonly runtime: RuntimeId; readonly sessionId: SessionId }[]
  /** The chat's turns that were made in the folder it is in, for looking at after their end; null where there are none. */
  chat(runtime: RuntimeId, id: SessionId): Promise<{ readonly cwd: string; readonly turns: readonly Turn[] } | null>
  readonly index: Pick<SessionIndex, 'turnBegan' | 'setTurnBefore' | 'turnEnded' | 'keepTurnCommits' | 'turnWork'>
  /** What is kept of a turn has changed. */
  changed(runtime: RuntimeId, id: SessionId, turn: string): void
  warn(message: string, error: unknown): void
}

/** A turn that is over, as its end is worked out from. */
interface Ended {
  readonly runtime: RuntimeId
  readonly id: SessionId
  readonly turn: Turn
  readonly cwd: string
  /** When the turn ended, by this computer's clock. */
  readonly ended: number
}

/** One that is not worked out yet. */
interface Waiting extends Ended {
  /** It had work going on after it ended. */
  outlasted: boolean
  timer?: ReturnType<typeof setTimeout> | undefined
}

export class TurnCommitKeeper {
  readonly #waiting = new Map<SessionKey, Waiting>()
  /** The reading of what was changed before a turn, while it is under way. */
  readonly #reading = new Map<string, Promise<void>>()
  /** Turns whose end is being worked out: a look leaves them be. */
  readonly #working = new Set<string>()
  /** Turns whose end Git has not yet let be read whole. */
  readonly #owed = new Map<string, Ended>()
  /** Chats being looked at, and whether they were asked for again meanwhile. */
  readonly #looks = new Map<SessionKey, { again: boolean }>()
  /** The last look at a turn: they go one at a time, over all chats. */
  #last: Promise<unknown> = Promise.resolve()
  readonly #running = new Set<Promise<void>>()
  #closed = false
  readonly #stopped = (): boolean => this.#closed

  constructor(private readonly port: TurnCommitsPort) {}

  began(record: SessionRecord, turn: Turn): void {
    if (this.#closed) return
    const { runtime } = record
    const { id, cwd } = record.session
    // The turn before this one is as done as it can be told to be: what its background work writes from here on is not told apart.
    this.#finish(sessionKey(runtime, id))
    const began = Math.min(Date.now(), turn.startedAt ?? Infinity)
    try {
      if (!this.port.index.turnBegan(runtime, id, String(turn.id), began)) return
    } catch (error) { return this.port.warn('the start of a turn could not be kept', error) }
    const windows = this.#worked(record, String(turn.id))
    const key = `${runtime}\u0000${id}\u0000${turn.id}`
    const read = this.#run('what was changed before a turn could not be read', async () => {
      const base = await gitOps.headOf(cwd).catch(() => null)
      const changed = await gitOps.changedBefore(cwd, began)
      if (this.#closed) return
      // Written while this conversation was at work, and not somebody's already as that work began: its own.
      const before = windows === null ? [] : changed.filter((file) => !windows.some((one) =>
        file.written >= one.began && file.written <= one.ended && !one.before.includes(file.path))).map((file) => file.path)
      this.port.index.setTurnBefore(runtime, id, String(turn.id), before, base)
    }).finally(() => this.#reading.delete(key))
    this.#reading.set(key, read)
  }

  ended(record: SessionRecord, turn: Turn): void {
    if (this.#closed) return
    const { runtime } = record
    const { id, cwd } = record.session
    const key = sessionKey(runtime, id)
    const ended = Date.now()
    try { this.port.index.turnEnded(runtime, id, String(turn.id), ended) }
    catch (error) { return this.port.warn('the end of a turn could not be kept', error) }
    this.#waiting.set(key, { runtime, id, turn, cwd, ended, outlasted: false })
    this.#settle(key)
  }

  /** Something happened in a conversation. Cheap for every one with no turn waiting. */
  heard(runtime: RuntimeId, event: AgentEvent): void {
    if (this.#waiting.size === 0 || event.type === 'item/delta') return
    const sessionId = 'sessionId' in event ? event.sessionId : event.type === 'session/started' ? event.session.id : undefined
    if (sessionId !== undefined && this.#waiting.has(sessionKey(runtime, sessionId))) this.#settle(sessionKey(runtime, sessionId))
  }

  /** A window is looking at this chat: see, in the background, what has come since its turns ended. */
  look(runtime: RuntimeId, id: SessionId): void {
    if (this.#closed) return
    const key = sessionKey(runtime, id)
    const held = this.#looks.get(key)
    if (held) { held.again = true; return }
    const entry = { again: false }
    this.#looks.set(key, entry)
    void this.#run('what came of a chat’s turns since they ended could not be read', async () => {
      await new Promise((resolve) => setTimeout(resolve, GATHER_MS))
      do {
        entry.again = false
        await this.#lookAt(runtime, id)
      } while (entry.again && !this.#closed)
    }).finally(() => this.#looks.delete(key))
  }

  /** Nothing is begun after this; what is being read is let finish, and a search stops at the next commit. */
  async close(): Promise<void> {
    this.#closed = true
    for (const { timer } of this.#waiting.values()) clearTimeout(timer)
    this.#waiting.clear()
    await Promise.all([...this.#running])
  }

  #settle(key: SessionKey): void {
    const entry = this.#waiting.get(key)
    if (!entry) return
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => {
      const record = this.port.record(entry.runtime, entry.id)
      if (record && stillAtWork(record)) entry.outlasted = true
      else this.#finish(key)
    }, SETTLE_MS)
    entry.timer.unref?.()
  }

  #finish(key: SessionKey): void {
    const entry = this.#waiting.get(key)
    if (!entry) return
    this.#waiting.delete(key)
    clearTimeout(entry.timer)
    const { runtime, id, cwd, ended } = entry
    const record = this.port.record(runtime, id)
    // Its background work is this conversation's work too, for what the next turn finds changed.
    const over = entry.outlasted || (record !== undefined && stillAtWork(record)) ? Date.now() : ended
    // With what its background work added to it, and as it was told when the conversation is gone.
    const turn = record?.session.turns.find((one) => one.id === entry.turn.id) ?? entry.turn
    void this.#run('where a turn’s work is in commits could not be read', async () => {
      this.port.index.turnEnded(runtime, id, String(turn.id), over)
      // Only a turn that edited has a card to say anything.
      if (edits(turn)) await this.#workOut({ runtime, id, turn, cwd, ended })
    })
  }

  /** Keeps what a turn that is over came to, as of its own end. Until that has been read whole it is owed. */
  async #workOut(job: Ended): Promise<void> {
    const { runtime, id, cwd, ended, turn } = job
    const name = String(turn.id)
    const at = `${runtime}\u0000${id}\u0000${name}`
    this.#working.add(at)
    this.#owed.set(at, job)
    try {
      await this.#reading.get(at)
      const work = this.port.index.turnWork(runtime, id, name)[0]
      // Read first: a commit that lands while this is worked out leaves HEAD moved, and is looked for.
      const head = await gitOps.headOf(cwd)
      const found = await gitOps.turnCommits(cwd, turn, { before: work?.before ?? [], base: work?.base ?? null, until: ended, stopped: this.#stopped })
      if (this.#closed) return
      const said = found && {
        sha: found.sha,
        ...(found.uncommitted.length ? { uncommitted: found.uncommitted } : {}),
        ...(found.before ? { before: found.before } : {}),
      }
      const answer: KeptTurnCommits = {
        sha: null, ...said, ...(found?.commits.length ? { commits: found.commits } : {}), head, ...(said ? { said } : {}),
      }
      this.port.index.keepTurnCommits(runtime, id, name, answer)
      if (!found?.unread) this.#owed.delete(at)
      // Only another answer is told: a card reads on hearing it, a read is a look, and a look pays what is owed.
      if (shown(work?.answer ?? null) !== shown(answer)) this.port.changed(runtime, id, name)
    } finally { this.#working.delete(at) }
  }

  /**
   * Whether a turn's end is being worked out, or is about to be. One that
   * background work holds is neither: that may go on for hours.
   */
  #atEnd(runtime: RuntimeId, id: SessionId, turn: string): boolean {
    if (this.#working.has(`${runtime}\u0000${id}\u0000${turn}`)) return true
    if (String(this.#waiting.get(sessionKey(runtime, id))?.turn.id) !== turn) return false
    const record = this.port.record(runtime, id)
    return !record || !stillAtWork(record)
  }

  async #lookAt(runtime: RuntimeId, id: SessionId): Promise<void> {
    const chat = await this.port.chat(runtime, id)
    const turns = chat?.turns.filter((turn) => turn.status !== 'inProgress' && edits(turn)) ?? []
    if (!chat || turns.length === 0) return
    const head = await gitOps.headOf(chat.cwd)
    if (head === null) return
    // Whether HEAD only went forward from one seen before, so that all that one held it still holds: asked once for each.
    const forward = new Map<string, Promise<boolean>>()
    const onward = (from: string): Promise<boolean> => {
      const known = forward.get(from) ?? gitOps.holds(chat.cwd, head, from)
      forward.set(from, known)
      return known
    }
    // The newest first: those are the cards on screen.
    for (const turn of [...turns].reverse()) await this.#alone(() => this.#lookAtTurn(runtime, id, chat.cwd, turn, head, onward))
  }

  async #lookAtTurn(runtime: RuntimeId, id: SessionId, cwd: string, turn: Turn, head: string, onward: (from: string) => Promise<boolean>): Promise<void> {
    const name = String(turn.id)
    if (this.#closed || this.#atEnd(runtime, id, name)) return
    const owed = this.#owed.get(`${runtime}\u0000${id}\u0000${name}`)
    if (owed) return this.#workOut(owed)
    const read = (): KeptTurnCommits | null => this.port.index.turnWork(runtime, id, name)[0]?.answer ?? null
    const held = read()
    if (held?.head === head) return
    // The turn's end may have been worked out while this looked, and it says more: a look never writes over that.
    const keep = (answer: KeptTurnCommits): boolean => {
      if (this.#closed || this.#atEnd(runtime, id, name) || JSON.stringify(read()) !== JSON.stringify(held)) return false
      this.port.index.keepTurnCommits(runtime, id, name, answer, turn)
      return true
    }
    if (held?.sha) {
      let there = held.head !== null && await onward(held.head)
      if (!there) there = (await Promise.all([held.sha, ...held.commits ?? []].map((commit) => gitOps.holds(cwd, head, commit)))).every(Boolean)
      if (there) { keep({ ...held, head }); return }
    }
    // Where there was none, and HEAD has only gone forward since, only what came after is left to search.
    const from = held && !held.sha && held.head !== null && await onward(held.head) ? held.head : undefined
    const found = await gitOps.turnProof(cwd, turn, { ...(from ? { from } : {}), stopped: this.#stopped })
    const said = held?.said
    const answer: KeptTurnCommits = {
      sha: found?.sha ?? null,
      ...(found?.commits.length ? { commits: found.commits } : {}),
      // The sentences come only from the turn's own end: they are shown again with the commit they were said of.
      ...(said && said.sha === found?.sha ? said : {}),
      head,
      ...(said ? { said } : {}),
    }
    if (keep(answer) && (held?.sha ?? null) !== answer.sha) this.port.changed(runtime, id, name)
  }

  #alone(work: () => Promise<void>): Promise<void> {
    const run = this.#last.then(work)
    // One turn that cannot be read does not stop the rest.
    this.#last = run.catch(() => {})
    return run.catch((error: unknown) => { if (!this.#closed) this.port.warn('what came of a turn since it ended could not be read', error) })
  }

  /**
   * When this conversation was at work before the turn that begins now, and
   * what was somebody else's as each of those turns began. Null when a turn of
   * it has no time, so that its work cannot be told from anybody's.
   */
  #worked(record: SessionRecord, current: string): (Pick<TurnWork, 'before'> & { began: number; ended: number })[] | null {
    const sessions = this.port.sessions(record.runtime, record.session.id)
    const rows = sessions.flatMap((one) => this.port.index.turnWork(one.runtime, one.sessionId)).filter((row) => row.turn !== current)
    const windows = rows.flatMap((row) => row.ended === null ? [] : [{ began: row.began, ended: row.ended, before: row.before }])
    // A turn whose end the desk did not see, or that ran before it kept any, goes by the times the chat itself has.
    const timed = new Set(rows.filter((row) => row.ended !== null).map((row) => row.turn))
    for (const turn of record.session.turns) {
      if (String(turn.id) === current || timed.has(String(turn.id)) || isNoticeTurn(turn)) continue
      if (turn.startedAt == null || turn.completedAt == null) return null
      windows.push({ began: turn.startedAt, ended: turn.completedAt, before: rows.find((row) => row.turn === String(turn.id))?.before ?? [] })
    }
    return windows
  }

  #run(failed: string, work: () => Promise<void>): Promise<void> {
    const run: Promise<void> = work()
      .catch((error: unknown) => { if (!this.#closed) this.port.warn(failed, error) })
      .finally(() => this.#running.delete(run))
    this.#running.add(run)
    return run
  }
}
