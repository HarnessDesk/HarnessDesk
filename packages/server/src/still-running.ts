import { isStoppable, type BackgroundTask, type RuntimeId, type SessionId } from '@harnessdesk/protocol'

import { canonicalPath, worktreePathWithin } from './path-identity.js'
import type { SessionRecord } from './registry.js'
import { terminalOwner, type Terminals } from './terminals.js'

/** Something that runs in a folder, and the conversation it runs for: a terminal can belong to none. */
export interface RunsHere {
  readonly kind: 'turn' | 'task' | 'terminal'
  readonly chat: { readonly runtime: RuntimeId; readonly sessionId: SessionId } | null
}

/** What goes on for one conversation, as sentences. `detail` leaves out that it is still working, which a list says once for all of them. */
export interface RunsFor { readonly terminals: readonly string[]; readonly running?: string; readonly detail?: string }

export type RunningRecord = Pick<SessionRecord, 'runtime' | 'session' | 'running' | 'approvals' | 'tasks' | 'queue'>

const listed = (names: readonly string[]): string => names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? ''
const short = (text: string): string => text.length > 60 ? `${text.slice(0, 59)}…` : text

/** Its own turn, the sub-agents that outlast it, a question it waits on, or a reply the queue sends by itself. */
const works = ({ session, running, approvals }: RunningRecord): boolean => isStoppable(session) || running.size > 0 || approvals.size > 0
const goesOn = ({ queue }: RunningRecord): boolean => queue.status === 'waiting' && queue.messages.some(message => !message.held)
const tasksOf = ({ tasks }: RunningRecord): readonly BackgroundTask[] => tasks.filter(task => task.state === 'running')

/**
 * What still runs: turns, background tasks and terminals, asked in one place.
 * Whether a worktree may go, which conversation holds it, what Stop has to end
 * and what the inbox lists are all this answer, so none of them can miss a kind
 * the others know.
 */
export class StillRunning {
  constructor(
    private readonly records: () => readonly RunningRecord[],
    private readonly terminals: Pick<Terminals, 'openedIn' | 'activity'>,
  ) {}

  /** What runs in a folder. `path` is resolved. Read from what the desk holds, so it can be asked right before a removal. */
  in(path: string): readonly RunsHere[] {
    const found: RunsHere[] = []
    for (const record of this.records()) {
      const chat = { runtime: record.runtime, sessionId: record.session.id }, here = (cwd: string) => worktreePathWithin(path, canonicalPath(cwd))
      const busy = works(record) || goesOn(record), tasks = tasksOf(record)
      if (!busy && !tasks.length) continue
      const inside = here(record.session.cwd)
      if (busy && inside) found.push({ kind: 'turn', chat })
      if (tasks.some(({ cwd }) => inside || cwd !== undefined && here(cwd))) found.push({ kind: 'task', chat })
    }
    for (const chat of this.terminals.openedIn(path)) found.push({ kind: 'terminal', chat })
    return found
  }

  /** Refuses while a turn or a background task runs in this folder. `path` is resolved. A terminal goes with it, as the person sees. */
  assertQuiet(path: string, shown: string, then: string): void {
    const runs = this.in(path)
    if (runs.some(({ kind }) => kind === 'turn')) throw new Error(`A conversation in ${shown} is still working. ${then} once its turn ends.`)
    if (runs.some(({ kind }) => kind === 'task')) throw new Error(`A background task still runs in ${shown}. ${then} once it is stopped.`)
  }

  #record(runtime: RuntimeId, id: SessionId): RunningRecord | undefined {
    return this.records().find(record => record.runtime === runtime && record.session.id === id)
  }

  works(runtime: RuntimeId, id: SessionId): boolean {
    const record = this.#record(runtime, id)
    return !!record && works(record)
  }

  tasks(runtime: RuntimeId, id: SessionId): readonly BackgroundTask[] {
    const record = this.#record(runtime, id)
    return record ? tasksOf(record) : []
  }

  /** The conversations whose turn, tasks or queue go on. A terminal is found by its conversation, not here. */
  conversations(): readonly { readonly runtime: RuntimeId; readonly sessionId: SessionId }[] {
    return this.records().filter(record => works(record) || goesOn(record) || tasksOf(record).length)
      .map(record => ({ runtime: record.runtime, sessionId: record.session.id }))
  }

  /** `folder`: its worktree, when nobody else is in it. The terminals there are its own then. */
  async of(runtime: RuntimeId, id: SessionId, folder: string | null): Promise<RunsFor> {
    const { ids, running: open } = await this.terminals.activity(terminalOwner(runtime, id), folder)
    // Read after the wait: a turn can have begun or ended meanwhile.
    const record = this.#record(runtime, id), names = record ? tasksOf(record).map(task => short(task.label)) : []
    const asks = !!record?.approvals.size, working = !!record && works(record)
    const detail = [
      asks && 'It waits for your approval.',
      record && !working && goesOn(record) && 'A message to it is still to go out.',
      names.length > 0 && (names.length > 1 ? `${names.length} background tasks still run: ${listed(names)}.` : `A background task still runs: ${names[0]}.`),
      open,
    ].filter(Boolean).join(' ')
    const running = [working && !asks && 'It is still working.', detail].filter(Boolean).join(' ')
    return { terminals: ids, ...(running ? { running } : {}), ...(detail ? { detail } : {}) }
  }
}
