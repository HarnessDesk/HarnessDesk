import { sessionKey, type BackgroundTask, type FlowExecution, type GoalActivity, type Intent, type Turn } from '@harnessdesk/protocol'
import { scrub } from './phone-redact.js'

const QUIET_MS = 20 * 60_000
type Address = { readonly runtime: string; readonly sessionId: string }

export interface PhoneDoneSession {
  readonly working: boolean
  readonly helpersWorking: boolean
  readonly waiting: boolean
  /** The registry's current turn changes as its content advances. */
  readonly turn?: Pick<Turn, 'id'>
  readonly tasks: readonly BackgroundTask[]
}

interface PhoneDonePort {
  enabled(): boolean
  runs(): readonly FlowExecution[]
  take(id: string, endedAt: number): Promise<boolean>
  goal(id: string): Promise<{
    readonly title: string
    readonly activity: GoalActivity | null
    readonly uncheckedDone?: number
    /** What a Team's reviews leave open: work they do not cover, and work sent back with nobody on it. */
    readonly reviewed?: { readonly since: number; readonly sentBack?: number }
    readonly cards: readonly Pick<Intent, 'id' | 'state'>[]
  } | null>
  seat(id: string): Address | undefined
  helpers(at: Address): readonly Address[]
  session(at: Address): PhoneDoneSession | undefined
}

interface QuietWatch {
  readonly endedAt: number
  readonly progress: ReadonlyMap<string, unknown>
  readonly lastActivity: number
  readonly sessions: ReadonlySet<string>
}

const keyOf = (at: Address): string => sessionKey(at.runtime, at.sessionId)

/** Completion alerts use live host facts. Only the silence deadline is kept here. */
export class PhoneDone {
  readonly #watches = new Map<string, QuietWatch>()

  constructor(private readonly port: PhoneDonePort) {}

  enabled(): boolean { return this.port.enabled() }

  watching(runtime: string, sessionId: string): boolean {
    const key = sessionKey(runtime, sessionId)
    for (const watch of this.#watches.values()) if (watch.sessions.has(key)) return true
    return false
  }

  async round(now: number, waiting: ReadonlySet<string>, open: () => boolean,
    send: (item: { ref: string; title: string; line: string; run: string; at: number }) => Promise<void>): Promise<number | null> {
    const runs = this.port.runs()
    let nextAt: number | null = null
    const live = new Set(runs.map(run => run.id))
    for (const id of this.#watches.keys()) if (!live.has(id)) this.#watches.delete(id)
    for (const run of runs) {
      if (!open()) return null
      const at = run.currentEndedAt
      if (at == null) continue
      const ref = `team:${run.goal}`
      const goal = this.enabled() && !waiting.has(ref) ? await this.port.goal(run.goal) : null
      if (!open()) return null
      const work = goal && goal.activity !== 'needs-you' ? this.#work(run, waiting) : null
      const still = work ? [work.seats ? 'seats' : '', work.helpers ? 'helpers' : '', work.tasks ? 'background tasks' : ''].filter(Boolean) : []
      // Work that stops to ask has its own alert. Once answered it goes on, so the ending is kept until it is over.
      if (goal && work?.waiting && still.length > 0) {
        this.#watches.set(run.id, { endedAt: at, progress: work.progress, lastActivity: now, sessions: work.sessions })
        continue
      }
      if (!goal || !work || work.waiting) {
        await this.port.take(run.id, at)
        this.#watches.delete(run.id)
        continue
      }
      const { sessions, progress, failed } = work
      if (still.length > 0) {
        const prior = this.#watches.get(run.id)
        let lastActivity = at
        if (prior?.endedAt === at) {
          const unchanged = prior.progress.size === progress.size && [...progress].every(([key, value]) => prior.progress.get(key) === value)
          lastActivity = unchanged ? prior.lastActivity : now
        }
        const deadline = lastActivity + QUIET_MS
        if (now < deadline) {
          this.#watches.set(run.id, { endedAt: at, progress, lastActivity, sessions })
          nextAt = nextAt === null ? deadline : Math.min(nextAt, deadline)
          continue
        }
      }
      const cards = new Set(run.rounds.flatMap(round => round.cards))
      const left = !!goal.uncheckedDone || !!goal.reviewed?.since || !!goal.reviewed?.sentBack || goal.cards.some(card => cards.has(card.id) && card.state !== 'done')
      const subject = still.length === 3 ? 'seats, helpers, and background tasks' : still.join(' and ')
      const line = still.length > 0 ? `The run ended, but ${subject} are still running.`
        : failed ? 'The run finished, but a background task failed.'
        : goal.activity === 'ready-to-wrap' && !left ? 'The run finished and is ready to wrap.'
        : 'The run finished with work left.'
      if (await this.port.take(run.id, at) && open() && this.enabled()) {
        await send({ ref, title: scrub(goal.title) || 'Untitled', line, run: run.id, at })
      }
      this.#watches.delete(run.id)
    }
    return nextAt
  }

  #work(run: FlowExecution, waitingRefs: ReadonlySet<string>) {
    const roots = [...new Set(run.rounds.flatMap(round => round.seats))].flatMap(id => {
      const at = this.port.seat(id)
      return at ? [at] : []
    })
    const rootKeys = new Set(roots.map(keyOf))
    const sessions = new Set<string>()
    const progress = new Map<string, unknown>()
    let seats = false, helpers = false, tasks = false, waiting = false, failed = false
    for (const at of roots) {
      const key = keyOf(at)
      if (sessions.has(key)) continue
      sessions.add(key)
      roots.push(...this.port.helpers(at))
      const record = this.port.session(at)
      waiting ||= waitingRefs.has(`chat:${at.runtime}:${at.sessionId}`) || record?.waiting === true
      if (!record) continue
      if (record.working) {
        if (rootKeys.has(key)) seats = true
        else helpers = true
        progress.set(JSON.stringify([key, 'turn']), record.turn ?? null)
      }
      if (record.helpersWorking) {
        helpers = true
        progress.set(JSON.stringify([key, 'helpers']), true)
      }
      for (const task of record.tasks) {
        if (task.state === 'running') {
          // A sub-agent its agent keeps as a task is a helper, and is told once.
          if (task.kind === 'agent') helpers = true
          else tasks = true
          // An unchanged poll is silence. A new task or output advances the deadline.
          progress.set(JSON.stringify([key, 'task', task.id, task.startedAt]), task.output ?? '')
        }
        if (task.state === 'failed' && task.endedAt !== undefined && task.endedAt >= (run.startedAt ?? 0)) failed = true
      }
    }
    return { seats, helpers, tasks, waiting, failed, progress, sessions }
  }
}
