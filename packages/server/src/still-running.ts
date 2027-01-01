import { isBusy, isDueQueued, isStoppable, type BackgroundTask, type RunsUnseen, type RuntimeId, type SessionId } from '@harnessdesk/protocol'

import { canonicalPlace, worktreePathWithin } from './path-identity.js'
import { existsSync } from './plain-fs.js'
import type { SessionRecord } from './registry.js'
import { terminalOwner, type Terminals } from './terminals.js'
import { removalAt, removesNow } from './worktree-removal.js'

type RunsAs = RunsUnseen['kind']

type Chat = { readonly runtime: RuntimeId; readonly sessionId: SessionId }
/** Something that runs in a folder, and the conversation it runs for: a terminal, or a chat that is just being made, can belong to none. */
export interface RunsHere { readonly kind: RunsAs | 'task' | 'terminal'; readonly at?: number; readonly chat: Chat | null }

/** What goes on for one conversation, as sentences. `detail` leaves out what `runs` says. */
export interface RunsFor { readonly terminals: readonly string[]; readonly runs?: RunsUnseen; readonly running?: string; readonly detail?: string }

export type RunningRecord = Pick<SessionRecord, 'runtime' | 'session' | 'running' | 'approvals' | 'tasks' | 'queue'>

const listed = (names: readonly string[]): string => names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? ''
const short = (text: string): string => text.length > 60 ? `${text.slice(0, 59)}…` : text
const tasksOf = ({ tasks }: RunningRecord): readonly BackgroundTask[] => tasks.filter(task => task.state === 'running')
const SAID: Readonly<Record<RunsAs, string>> = { working: 'It is still working.', waits: 'It waits for your answer.', later: 'It has a message set for later.' }

/** Something that begins in a folder. `chat` is null for a conversation that has no id yet. */
interface Start { readonly folder: string; readonly chat: Chat | null; readonly kind: 'working' | 'terminal' }

/**
 * What still runs: turns, messages on their way, background tasks and
 * terminals, and whatever of these is only starting, asked in one place.
 * Whether a worktree may go, which conversation holds it, what Stop has to end
 * and what the inbox lists are all this answer, so none of them can miss a kind
 * the others know.
 */
export class StillRunning {
  readonly #starts = new Set<Start>()
  constructor(
    private readonly records: () => readonly RunningRecord[],
    private readonly terminals: Pick<Terminals, 'openedIn' | 'activity'>,
    /** A message was handed over and its turn has not begun. */
    private readonly onItsWay: (record: RunningRecord) => boolean = () => false,
    /** What a conversation is called in the list. */
    private readonly called: (runtime: RuntimeId, id: SessionId) => string | null = () => null,
  ) {}

  /**
   * Begins something in a folder. It counts as running from here on, so a
   * removal that is judging the folder gives it back; one that is past that is
   * waited for, and then there is nothing to begin in. The two are never past
   * each other: both sides are written down before either one waits.
   */
  async starting<T>(folder: string, chat: Chat | null, work: () => Promise<T>, kind: Start['kind'] = 'working'): Promise<T> {
    const start: Start = { folder, chat, kind }
    this.#starts.add(start)
    try {
      const removal = removesNow() ? removalAt(canonicalPlace(folder)) : null
      if (removal) {
        await removal
        if (!existsSync(folder)) throw new Error(`The worktree at ${folder} has just been removed, so nothing can start in it. Restore its conversation from the archive, or choose another folder.`)
      }
      return await work()
    } finally { this.#starts.delete(start) }
  }

  /** What a conversation does itself, its background tasks and terminals aside. */
  #does(record: RunningRecord): RunsUnseen | null {
    const { session, running, approvals, queue } = record
    if (approvals.size) return { kind: 'waits' }
    if (isStoppable(session) || running.size || this.onItsWay(record) || this.#starting(record.runtime, session.id)) return { kind: 'working' }
    const next = queue.status === 'waiting' ? queue.messages.filter(message => !message.held) : [], now = Date.now()
    if (!next.length) return null
    // One that is due goes out at any moment.
    return next.some(message => isDueQueued(message, now)) ? { kind: 'working' } : { kind: 'later', at: Math.min(...next.map(message => message.sendAt!)) }
  }

  #starting(runtime: RuntimeId, id: SessionId): boolean {
    return [...this.#starts].some(({ chat, kind }) => kind === 'working' && chat?.runtime === runtime && chat.sessionId === id)
  }

  /** What runs in a folder. `path` is resolved. Read from what the desk holds, so it can be asked right before a removal. */
  in(path: string): readonly RunsHere[] {
    const found: RunsHere[] = [], here = (cwd: string) => worktreePathWithin(path, canonicalPlace(cwd))
    for (const record of this.records()) {
      const chat = { runtime: record.runtime, sessionId: record.session.id }, does = this.#does(record), tasks = tasksOf(record)
      if (!does && !tasks.length) continue
      const inside = here(record.session.cwd)
      if (does && inside) found.push({ ...does, chat })
      if (tasks.some(({ cwd }) => inside || cwd !== undefined && here(cwd))) found.push({ kind: 'task', chat })
    }
    for (const { folder, chat, kind } of this.#starts) if (here(folder) && !found.some(one => chat && one.kind === kind && one.chat?.sessionId === chat.sessionId && one.chat.runtime === chat.runtime)) found.push({ kind, chat })
    for (const chat of this.terminals.openedIn(path)) found.push({ kind: 'terminal', chat })
    return found
  }

  /** Refuses while anything but a terminal runs in this folder. `path` is resolved. A terminal goes with it, as the person sees. */
  assertQuiet(path: string, shown: string, then: string): void {
    const runs = this.in(path)
    const which = (kind: RunsHere['kind']): string | null => {
      const found = runs.find(run => run.kind === kind)
      if (!found) return null
      const name = found.chat && this.called(found.chat.runtime, found.chat.sessionId)
      return name ? `“${short(name)}”, a conversation in ${shown},` : `A conversation in ${shown}`
    }
    const working = which('working'), waits = which('waits'), later = which('later')
    if (working) throw new Error(`${working} is still working. ${then} once its turn ends.`)
    if (waits) throw new Error(`${waits} waits for your answer. ${then} once it has one.`)
    if (later) throw new Error(`${later} has a message set for later. ${then} once that has gone out or been taken back.`)
    if (runs.some(({ kind }) => kind === 'task')) throw new Error(`A background task still runs in ${shown}. ${then} once it is stopped.`)
  }

  #record(runtime: RuntimeId, id: SessionId): RunningRecord | undefined {
    return this.records().find(record => record.runtime === runtime && record.session.id === id)
  }

  /** Whether a turn or a sub-agent goes on, or one is only starting: then there is nothing to interrupt yet. */
  turn(runtime: RuntimeId, id: SessionId): 'starting' | 'running' | null {
    const record = this.#record(runtime, id)
    if (record && (isStoppable(record.session) || record.running.size)) return 'running'
    return record && this.onItsWay(record) || this.#starting(runtime, id) ? 'starting' : null
  }

  /** Whether a conversation has work of its own to finish. A message set for later is none: nobody waits on it now. */
  busy(runtime: RuntimeId, id: SessionId): boolean {
    const record = this.#record(runtime, id)
    if (!record) return this.#starting(runtime, id)
    const does = this.#does(record)
    return (does !== null && does.kind !== 'later') || tasksOf(record).length > 0
  }

  /** Its own `turn`, begun or on its way, or a message that is due `next`. What outlasts a turn (sub-agents, background tasks) is neither. */
  own(runtime: RuntimeId, id: SessionId): 'turn' | 'next' | null {
    const record = this.#record(runtime, id), now = Date.now()
    if (record && (isBusy(record.session) || record.running.size || this.onItsWay(record)) || this.#starting(runtime, id)) return 'turn'
    return record?.queue.status === 'waiting' && record.queue.messages.some(message => !message.held && isDueQueued(message, now)) ? 'next' : null
  }

  /** Its turns that have begun and not ended. */
  turns(runtime: RuntimeId, id: SessionId): readonly string[] {
    return [...this.#record(runtime, id)?.running ?? []].map(String)
  }

  /** Whether messages that are due wait there for the person to let them go. One typed behind them waits as well. */
  held(runtime: RuntimeId, id: SessionId): boolean {
    const queue = this.#record(runtime, id)?.queue, now = Date.now()
    return queue !== undefined && queue.messages.some(message => isDueQueued(message, now) && (queue.status === 'paused' || Boolean(message.held)))
  }

  tasks(runtime: RuntimeId, id: SessionId): readonly BackgroundTask[] {
    const record = this.#record(runtime, id)
    return record ? tasksOf(record) : []
  }

  /** The conversations whose turn, tasks or queue go on. A terminal is found by its conversation, not here. */
  conversations(): readonly Chat[] {
    return this.records().filter(record => this.#does(record) || tasksOf(record).length)
      .map(record => ({ runtime: record.runtime, sessionId: record.session.id }))
  }

  /** The terminals in a folder while they are all at their prompt, with nothing running in them. Null when one runs something. `folder` is resolved. */
  async idleTerminals(folder: string): Promise<readonly string[] | null> {
    if ([...this.#starts].some(({ kind, folder: at }) => kind === 'terminal' && worktreePathWithin(folder, canonicalPlace(at)))) return null
    const { ids, running } = await this.terminals.activity(null, folder)
    return running === undefined ? ids : null
  }

  /**
   * What goes on in a folder, setting one command in a terminal there apart: whether that one is at work, and whether
   * anything else is. What cannot be told of a terminal counts as something else. `folder` is resolved.
   */
  async besides(folder: string, command: string | undefined): Promise<{ readonly command: boolean; readonly other: boolean }> {
    const { running, apart } = await this.terminals.activity(null, folder, command)
    // Read after the wait, as `of` does.
    const starting = [...this.#starts].some(({ kind, folder: at }) => kind === 'terminal' && worktreePathWithin(folder, canonicalPlace(at)))
    return { command: apart === true, other: running !== undefined || starting || this.in(folder).some(({ kind }) => kind !== 'terminal') }
  }

  /** `folder`: its worktree, when nobody else is in it. The terminals there are its own then. */
  async of(runtime: RuntimeId, id: SessionId, folder: string | null): Promise<RunsFor> {
    const { ids, running: open } = await this.terminals.activity(terminalOwner(runtime, id), folder)
    // Read after the wait: a turn can have begun or ended meanwhile.
    const record = this.#record(runtime, id), names = record ? tasksOf(record).map(task => short(task.label)) : []
    const does = record ? this.#does(record) : this.#starting(runtime, id) ? { kind: 'working' as const } : null
    const opening = [...this.#starts].some(({ kind, chat }) => kind === 'terminal' && chat?.runtime === runtime && chat.sessionId === id)
    const detail = [
      names.length > 0 && (names.length > 1 ? `${names.length} background tasks still run: ${listed(names)}.` : `A background task still runs: ${names[0]}.`),
      open, opening && 'A terminal is just opening.',
    ].filter(Boolean).join(' ')
    if (!does && !detail) return { terminals: ids }
    // A task or a terminal that runs something works, whatever its conversation waits for. A question comes before all of it.
    const runs = does && (does.kind !== 'later' || !detail) ? does : { kind: 'working' as const }
    return { terminals: ids, runs, running: [does && SAID[does.kind], detail].filter(Boolean).join(' '), ...(detail ? { detail } : {}) }
  }
}
