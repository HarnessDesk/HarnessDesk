import {
  sessionKey, splitSessionKey, type AgentEvent, type AgentItem, type BackgroundTask,
  type ItemId, type RuntimeId, type SessionKey, type TurnId,
} from '@harnessdesk/protocol'

const BETWEEN_STEPS_MS = 5 * 60_000
const DURING_STEP_MS = 15 * 60_000
const ALARM_LATE_MS = 60_000
const SESSION_LIMIT = 2000
const ITEM_LIMIT = 256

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

interface Activity {
  run?: Run
  reportedRunning?: boolean
  tasks?: Set<ItemId>
  requests?: Set<string>
}

function recordStep(run: Run, item: AgentItem): void {
  if (item.type !== 'command' && item.type !== 'toolCall' && item.type !== 'subagent' && item.type !== 'webSearch') return
  if (item.status !== 'inProgress') run.steps.delete(item.id)
  else if (run.steps.size < ITEM_LIMIT) run.steps.add(item.id)
}

function runningTasks(tasks: readonly BackgroundTask[]): Set<ItemId> | undefined {
  let items: Set<ItemId> | undefined
  for (const task of tasks) {
    if (task.state !== 'running' || (task.kind !== 'command' && task.kind !== 'agent')) continue
    items ??= new Set()
    if (task.itemId !== undefined) items.add(task.itemId)
    if (items.size >= ITEM_LIMIT) break
  }
  return items
}

/** The host's in-memory observation of silence during live turns. */
export class QuietRuns {
  readonly #activity = new Map<SessionKey, Activity>()
  readonly #parents = new Map<SessionKey, SessionKey>()
  #alarm?: { at: number; cancel: () => void }

  constructor(
    private readonly changed: (key: SessionKey, since: number | undefined) => void,
    private readonly time: QuietRunClock = clock,
  ) {}

  since(key: SessionKey): number | undefined {
    return this.#activity.get(key)?.run?.quietSince
  }

  /** Before sampling a snapshot, account for a delayed wake without publishing changes. */
  reconcileWake(): void {
    const now = this.time.now()
    if (this.#alarm && now - this.#alarm.at > ALARM_LATE_MS) this.#restartPeriods(now)
  }

  observe(runtime: RuntimeId, event: AgentEvent, asksPerson = true, initialTasks?: readonly BackgroundTask[]): void {
    const id = event.type === 'approval/requested' ? event.approval.sessionId : 'sessionId' in event ? event.sessionId : undefined
    if (id === undefined) return
    const key = sessionKey(runtime, id)
    this.reconcileWake()
    const activity = this.#activity.get(key) ?? {}
    const run = activity.run
    const current = !('turnId' in event) || event.turnId === run?.turn
    let renewSelf = true
    switch (event.type) {
      case 'turn/started': {
        if (event.turn.status !== 'inProgress' || run?.turn === event.turn.id) return
        this.#finish(key, activity)
        const next = { turn: event.turn.id, lastActivity: this.time.now(), dismissed: false, steps: new Set<ItemId>() }
        for (const item of event.turn.items) {
          if (this.#recordDelegation(runtime, key, item)) recordStep(next, item)
        }
        activity.run = next
        if (initialTasks) activity.tasks = runningTasks(initialTasks)
        break
      }
      case 'turn/completed':
        if (run && run.turn !== event.turn.id) return
        this.#finish(key, activity)
        break
      case 'session/closed':
      case 'session/detached':
        this.detach(key)
        return
      case 'session/status':
        if (event.status.type !== 'idle' && event.status.type !== 'error') return
        this.#finish(key, activity)
        this.#keep(key, activity)
        this.#schedule()
        return
      case 'item/started':
      case 'item/completed':
        if (event.item.type === 'notice' || event.item.type === 'userMessage') return
        if (!this.#recordDelegation(runtime, key, event.item)) return
        if (run && current) recordStep(run, event.item)
        renewSelf = !!(run && current) || event.item.type === 'subagent' || !!activity.tasks?.has(event.item.id)
        break
      case 'approval/requested':
        if (asksPerson) {
          const requests = activity.requests ??= new Set()
          if (requests.size < ITEM_LIMIT) requests.add(event.approval.id)
        }
        break
      case 'approval/resolved':
        activity.requests?.delete(event.approvalId)
        break
      case 'session/tasks':
        activity.tasks = runningTasks(event.tasks)
        break
      case 'item/delta':
        renewSelf = !!(run && current) || !!activity.tasks?.has(event.itemId)
        break
      case 'turn/plan':
      case 'turn/diff':
        renewSelf = !!(run && current)
        break
      case 'usage/updated':
        break
      default:
        return
    }
    this.#keep(key, activity)
    this.#renew(renewSelf ? key : this.#parents.get(key))
    this.#schedule()
  }

  #recordDelegation(runtime: RuntimeId, parent: SessionKey, item: AgentItem): boolean {
    if (item.type !== 'subagent') return true
    let relevant = item.members.length === 0
    for (const member of item.members) {
      if (!member.sessionId) { relevant = true; continue }
      const child = sessionKey(runtime, member.sessionId)
      const owner = this.#parents.get(child)
      if (owner === undefined) {
        if (this.#parents.size >= SESSION_LIMIT) continue
        let ancestor: SessionKey | undefined = parent
        while (ancestor !== undefined && ancestor !== child) ancestor = this.#parents.get(ancestor)
        if (ancestor === child) continue
        this.#parents.set(child, parent)
      } else if (owner !== parent) continue
      relevant = true
      if (member.state == null) continue
      const activity = this.#activity.get(child) ?? {}
      activity.reportedRunning = ['pendingInit', 'running', 'active', 'started', 'working'].includes(member.state)
      this.#keep(child, activity)
    }
    return relevant
  }

  #keep(key: SessionKey, activity: Activity): void {
    if (!activity.run && !activity.tasks && !activity.requests?.size && !activity.reportedRunning) {
      this.#activity.delete(key)
      return
    }
    if (!this.#activity.has(key) && this.#activity.size >= SESSION_LIMIT) {
      const [oldest, discarded] = this.#activity.entries().next().value!
      this.#activity.delete(oldest)
      this.#finish(oldest, discarded)
    }
    this.#activity.set(key, activity)
  }

  #renew(key: SessionKey | undefined): void {
    const now = this.time.now()
    for (; key !== undefined; key = this.#parents.get(key)) {
      const run = this.#activity.get(key)?.run
      if (!run) continue
      run.lastActivity = now
      run.dismissed = false
      this.#publish(key, run, undefined)
    }
  }

  keepWaiting(key: SessionKey, since: number): void {
    const run = this.#activity.get(key)?.run
    if (!run || run.quietSince !== since) return
    run.dismissed = true
    this.#publish(key, run, undefined)
    this.#schedule()
  }

  /** Capture the turn before the interrupt; a late acknowledgement must not clear its successor. */
  stopped(key: SessionKey): () => void {
    const run = this.#activity.get(key)?.run
    return () => {
      const activity = this.#activity.get(key)
      if (!activity || !run || activity.run !== run) return
      this.reconcileWake()
      this.#finish(key, activity)
      this.#keep(key, activity)
      this.#schedule()
    }
  }

  detach(key: SessionKey): void {
    const activity = this.#activity.get(key)
    const parent = this.#parents.get(key)
    if (!activity && parent === undefined) return
    this.reconcileWake()
    this.#activity.delete(key)
    this.#parents.delete(key)
    if (activity) this.#finish(key, activity)
    this.#renew(parent)
    this.#schedule()
  }

  runtimeExited(runtime: RuntimeId): void {
    for (const key of this.#parents.keys()) if (splitSessionKey(key).runtime === runtime) this.#parents.delete(key)
    for (const [key, activity] of this.#activity) {
      if (splitSessionKey(key).runtime !== runtime) continue
      this.#activity.delete(key)
      this.#finish(key, activity)
    }
    this.#schedule()
  }

  dispose(): void {
    this.#activity.clear()
    this.#parents.clear()
    this.#clearAlarm()
  }

  #finish(key: SessionKey, activity: Activity): void {
    const run = activity.run
    delete activity.run
    delete activity.reportedRunning
    if (run) this.#publish(key, run, undefined)
  }

  #publish(key: SessionKey, run: Run, since: number | undefined): void {
    if (run.quietSince === since) return
    run.quietSince = since
    this.changed(key, since)
  }

  *#deadlines(): IterableIterator<[SessionKey, Run, number]> {
    // Walk each helper's live facts up to its parents. Only the deadline
    // calculation carries these facts across sessions.
    const working = new Set<SessionKey>()
    const waiting = new Set<SessionKey>()
    for (const [key, activity] of this.#activity) {
      if (activity.requests?.size) {
        for (let owner: SessionKey | undefined = key; owner !== undefined && !waiting.has(owner); owner = this.#parents.get(owner))
          waiting.add(owner)
      }
      if (activity.run || activity.tasks || activity.reportedRunning) {
        for (let owner = this.#parents.get(key); owner !== undefined && !working.has(owner); owner = this.#parents.get(owner))
          working.add(owner)
      }
    }
    for (const [key, { run, tasks }] of this.#activity) {
      if (!run || run.dismissed || run.quietSince !== undefined || waiting.has(key)) continue
      const inStep = run.steps.size || tasks || working.has(key)
      yield [key, run, run.lastActivity + (inStep ? DURING_STEP_MS : BETWEEN_STEPS_MS)]
    }
  }

  #clearAlarm(): void {
    this.#alarm?.cancel()
    this.#alarm = undefined
  }

  #schedule(): void {
    let at = Infinity
    for (const [, , due] of this.#deadlines()) at = Math.min(at, due)
    if (at < Infinity && this.#alarm && this.#alarm.at <= at) return
    this.#clearAlarm()
    if (at === Infinity) return
    this.#alarm = { at, cancel: this.time.schedule(Math.max(0, at - this.time.now()), () => {
      this.#alarm = undefined
      const now = this.time.now()
      if (now - at > ALARM_LATE_MS) this.#restartPeriods(now)
      else {
        for (const [key, run, due] of this.#deadlines()) if (due <= now) this.#publish(key, run, run.lastActivity)
        this.#schedule()
      }
    }) }
  }

  #restartPeriods(now: number): void {
    this.#clearAlarm()
    for (const { run } of this.#activity.values()) {
      if (run && run.quietSince === undefined) run.lastActivity = now
    }
    this.#schedule()
  }
}
