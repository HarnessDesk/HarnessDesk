import { sessionKey, splitSessionKey, type AgentEvent, type AgentItem, type BackgroundTask, type ItemId, type RuntimeId, type SessionKey, type TurnId } from '@harnessdesk/protocol'

const BETWEEN_STEPS_MS = 5 * 60_000
const DURING_STEP_MS = 15 * 60_000
const ALARM_LATE_MS = 60_000

export interface QuietRunClock {
  now(): number
  schedule(delay: number, fire: () => void): () => void
}

const clock: QuietRunClock = {
  now: Date.now,
  schedule: (delay, fire) => {
    const timer = setTimeout(fire, delay)
    timer.unref()
    return () => clearTimeout(timer)
  },
}

interface Run {
  turn: TurnId
  lastActivity: number
  quietSince?: number
  dismissed: boolean
  steps: Set<ItemId>
}

/** Live work and requests can outlast the turn that first reported them. */
interface OutlastingWork {
  children: Set<SessionKey>
  tasks: Map<SessionKey, Set<ItemId>>
  approvals: Map<SessionKey, Set<string>>
}

const childWorking = (status: string) =>
  ['pendingInit', 'running', 'active', 'started', 'working'].includes(status)

function recordStep(run: Run, item: AgentItem): void {
  if (item.type !== 'command' && item.type !== 'toolCall' && item.type !== 'subagent' && item.type !== 'webSearch') return
  if (item.status === 'inProgress') run.steps.add(item.id)
  else run.steps.delete(item.id)
}

function recordChildren(work: OutlastingWork, runtime: RuntimeId, item: AgentItem): void {
  if (item.type !== 'subagent') return
  for (const member of item.members) {
    if (!member.sessionId) continue
    const key = sessionKey(runtime, member.sessionId)
    if (member.state == null) continue
    if (childWorking(member.state)) work.children.add(key)
    else work.children.delete(key)
  }
}

function recordTasks(work: OutlastingWork, sender: SessionKey, tasks: readonly BackgroundTask[]): void {
  const running = tasks.filter(task => task.state === 'running' && (task.kind === 'command' || task.kind === 'agent'))
  if (running.length) work.tasks.set(sender, new Set(running.flatMap(task => task.itemId === undefined ? [] : [task.itemId])))
  else work.tasks.delete(sender)
}

function due(run: Run, work: OutlastingWork | undefined): number {
  if (work?.approvals.size || run.dismissed || run.quietSince !== undefined) return Infinity
  const inStep = run.steps.size || work?.children.size || work?.tasks.size
  return run.lastActivity + (inStep ? DURING_STEP_MS : BETWEEN_STEPS_MS)
}

/** The host's in-memory observation of silence during live turns. */
export class QuietRuns {
  readonly #runs = new Map<SessionKey, Run>()
  readonly #work = new Map<SessionKey, OutlastingWork>()
  #alarm?: { at: number; cancel: () => void }

  constructor(
    private readonly changed: (key: SessionKey, since: number | undefined) => void,
    private readonly time: QuietRunClock = clock,
  ) {}

  since(key: SessionKey): number | undefined {
    this.#reconcile()
    return this.#runs.get(key)?.quietSince
  }

  observe(runtime: RuntimeId, event: AgentEvent, parents: readonly SessionKey[] = [], asksPerson = true, initialTasks?: readonly BackgroundTask[]): void {
    const id = event.type === 'approval/requested' ? event.approval.sessionId : 'sessionId' in event ? event.sessionId : undefined
    if (id === undefined) return
    const key = sessionKey(runtime, id)
    this.#reconcile(true)
    this.#observe(key, key, runtime, event, asksPerson, initialTasks)
    for (const parent of parents) this.#observe(parent, key, runtime, event, asksPerson)
    this.#schedule()
  }

  #observe(owner: SessionKey, sender: SessionKey, runtime: RuntimeId, event: AgentEvent, asksPerson: boolean, initialTasks?: readonly BackgroundTask[]): void {
    const run = this.#runs.get(owner)
    const isChild = owner !== sender
    const work = this.#work.get(owner) ?? { children: new Set(), tasks: new Map(), approvals: new Map() }
    if (event.type === 'turn/started' && !isChild) {
      if (event.turn.status !== 'inProgress' || run?.turn === event.turn.id) return
      if (run) this.end(owner)
      const next = { turn: event.turn.id, lastActivity: this.time.now(), dismissed: false, steps: new Set<ItemId>() }
      for (const item of event.turn.items) {
        recordStep(next, item)
        recordChildren(work, runtime, item)
      }
      if (initialTasks) recordTasks(work, sender, initialTasks)
      this.#keepWork(owner, work)
      this.#runs.set(owner, next)
      return
    }
    const current = !isChild && run && (!('turnId' in event) || event.turnId === run.turn)
    switch (event.type) {
      case 'turn/started':
        if (event.turn.status !== 'inProgress') return
        work.children.add(sender)
        break
      case 'turn/completed':
        if (!isChild) {
          if (event.turn.id === run?.turn) this.end(owner)
          return
        }
        work.children.delete(sender)
        break
      case 'session/closed':
      case 'session/detached':
        work.children.delete(sender)
        work.tasks.delete(sender)
        work.approvals.delete(sender)
        if (!isChild) {
          this.#keepWork(owner, work)
          this.end(owner)
          return
        }
        break
      case 'session/status':
        if (event.status.type !== 'idle' && event.status.type !== 'error') return
        if (!isChild) { this.end(owner); return }
        work.children.delete(sender)
        this.#keepWork(owner, work)
        return
      case 'item/started':
      case 'item/completed':
        if (event.item.type === 'notice' || event.item.type === 'userMessage') return
        if (current) recordStep(run, event.item)
        if (event.item.type === 'subagent') recordChildren(work, runtime, event.item)
        else if (!current && !isChild && !work.tasks.get(sender)?.has(event.item.id)) return
        break
      case 'approval/requested': {
        if (asksPerson) {
          const waiting = work.approvals.get(sender) ?? new Set<string>()
          waiting.add(event.approval.id)
          work.approvals.set(sender, waiting)
        }
        break
      }
      case 'approval/resolved': {
        const waiting = work.approvals.get(sender)
        waiting?.delete(event.approvalId)
        if (waiting?.size === 0) work.approvals.delete(sender)
        break
      }
      case 'session/tasks':
        recordTasks(work, sender, event.tasks)
        break
      case 'item/delta':
        if (!current && !isChild && !work.tasks.get(sender)?.has(event.itemId)) return
        break
      case 'turn/plan':
      case 'turn/diff':
        if (!current && !isChild) return
        break
      case 'usage/updated':
        break
      default:
        return
    }
    this.#keepWork(owner, work)
    if (!run) return
    run.lastActivity = this.time.now()
    run.dismissed = false
    this.#publish(owner, run, undefined)
  }

  #keepWork(owner: SessionKey, work: OutlastingWork): void {
    if (work.children.size || work.tasks.size || work.approvals.size) this.#work.set(owner, work)
    else this.#work.delete(owner)
  }

  keepWaiting(key: SessionKey, since: number): void {
    const run = this.#runs.get(key)
    if (!run || run.quietSince !== since) return
    run.dismissed = true
    this.#publish(key, run, undefined)
    this.#schedule()
  }

  /** Capture the turn before the interrupt; a late acknowledgement must not clear its successor. */
  stopped(key: SessionKey): () => void {
    const run = this.#runs.get(key)
    return () => { if (this.#runs.get(key) === run) this.end(key) }
  }

  runtimeExited(runtime: RuntimeId): void {
    for (const key of this.#work.keys()) if (splitSessionKey(key).runtime === runtime) this.#work.delete(key)
    for (const key of this.#runs.keys()) if (splitSessionKey(key).runtime === runtime) this.end(key)
  }

  dispose(): void {
    this.#runs.clear()
    this.#work.clear()
    this.#alarm?.cancel()
    this.#alarm = undefined
  }

  end(key: SessionKey): void {
    const run = this.#runs.get(key)
    if (!run) return
    this.#reconcile(true)
    this.#runs.delete(key)
    this.#publish(key, run, undefined)
    this.#schedule()
  }

  #publish(key: SessionKey, run: Run, since: number | undefined): void {
    if (run.quietSince === since) return
    run.quietSince = since
    this.changed(key, since)
  }

  #schedule(): void {
    let at = Infinity
    for (const [key, run] of this.#runs) at = Math.min(at, due(run, this.#work.get(key)))
    if (at === this.#alarm?.at) return
    this.#alarm?.cancel()
    this.#alarm = undefined
    if (at === Infinity) return
    this.#alarm = { at, cancel: this.time.schedule(Math.max(0, at - this.time.now()), () => {
      if (this.time.now() < at) {
        this.#alarm = undefined
        this.#schedule()
      } else this.#reconcile()
    }) }
  }

  #reconcile(lateOnly = false): void {
    const alarm = this.#alarm
    if (!alarm) return
    const now = this.time.now()
    if (now < alarm.at) return
    const late = now - alarm.at > ALARM_LATE_MS
    if (lateOnly && !late) return
    alarm.cancel()
    this.#alarm = undefined
    for (const [key, run] of this.#runs) {
      if (late) {
        if (run.quietSince === undefined) run.lastActivity = now
      } else if (due(run, this.#work.get(key)) <= now) this.#publish(key, run, run.lastActivity)
    }
    this.#schedule()
  }
}
