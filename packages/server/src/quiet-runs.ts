import { sessionKey, splitSessionKey, type AgentEvent, type AgentItem, type ItemId, type RuntimeId, type SessionKey, type TurnId } from '@harnessdesk/protocol'

const BETWEEN_STEPS_MS = 5 * 60_000
const DURING_STEP_MS = 15 * 60_000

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
  children: Set<SessionKey>
  tasks: Set<SessionKey>
  approvals: Map<SessionKey, Set<string>>
}

const childWorking = (status: string) =>
  ['pendingInit', 'running', 'active', 'started', 'working'].includes(status)

function recordStep(run: Run, runtime: RuntimeId, item: AgentItem, ownStep = true): void {
  if (item.type !== 'command' && item.type !== 'toolCall' && item.type !== 'subagent') return
  if (ownStep) {
    if (item.status === 'inProgress') run.steps.add(item.id)
    else run.steps.delete(item.id)
  }
  if (item.type !== 'subagent') return
  for (const member of item.members) {
    if (!member.sessionId) continue
    const key = sessionKey(runtime, member.sessionId)
    if (member.state == null) continue
    if (childWorking(member.state)) run.children.add(key)
    else run.children.delete(key)
  }
}

function due(run: Run): number {
  if (run.approvals.size || run.dismissed || run.quietSince !== undefined) return Infinity
  const inStep = run.steps.size || run.children.size || run.tasks.size
  return run.lastActivity + (inStep ? DURING_STEP_MS : BETWEEN_STEPS_MS)
}

/** The host's in-memory observation of silence during live turns. */
export class QuietRuns {
  readonly #runs = new Map<SessionKey, Run>()
  #alarm?: { at: number; cancel: () => void }

  constructor(
    private readonly changed: (key: SessionKey, since: number | undefined) => void,
    private readonly time: QuietRunClock = clock,
  ) {}

  since(key: SessionKey): number | undefined {
    return this.#runs.get(key)?.quietSince
  }

  observe(runtime: RuntimeId, event: AgentEvent, parents: readonly SessionKey[] = [], asksPerson = true): void {
    const id = event.type === 'approval/requested' ? event.approval.sessionId : 'sessionId' in event ? event.sessionId : undefined
    if (id === undefined) return
    const key = sessionKey(runtime, id)
    this.#observe(key, key, runtime, event, asksPerson)
    for (const parent of parents) this.#observe(parent, key, runtime, event, asksPerson)
  }

  #observe(owner: SessionKey, sender: SessionKey, runtime: RuntimeId, event: AgentEvent, asksPerson: boolean): void {
    let run = this.#runs.get(owner)
    const isChild = owner !== sender
    if (event.type === 'turn/started' && !isChild) {
      if (event.turn.status !== 'inProgress' || run?.turn === event.turn.id) return
      if (run) this.end(owner)
      run = { turn: event.turn.id, lastActivity: this.time.now(), dismissed: false, steps: new Set(), children: new Set(), tasks: new Set(), approvals: new Map() }
      for (const item of event.turn.items) recordStep(run, runtime, item)
      this.#runs.set(owner, run)
      this.#schedule()
      return
    }
    if (!run || !isChild && 'turnId' in event && event.turnId !== run.turn) return
    switch (event.type) {
      case 'turn/started':
        run.children.add(sender)
        break
      case 'turn/completed':
        if (!isChild) {
          if (event.turn.id === run.turn) this.end(owner)
          return
        }
        run.children.delete(sender)
        run.approvals.delete(sender)
        break
      case 'session/closed':
      case 'session/detached':
      case 'session/status':
        if (event.type === 'session/status' && event.status.type !== 'idle' && event.status.type !== 'error') return
        if (!isChild) { this.end(owner); return }
        run.children.delete(sender)
        run.tasks.delete(sender)
        run.approvals.delete(sender)
        this.#schedule()
        return
      case 'item/started':
      case 'item/completed':
        if (event.item.type === 'notice' || event.item.type === 'userMessage') return
        recordStep(run, runtime, event.item, !isChild)
        break
      case 'approval/requested': {
        if (asksPerson) {
          const waiting = run.approvals.get(sender) ?? new Set<string>()
          waiting.add(event.approval.id)
          run.approvals.set(sender, waiting)
        }
        break
      }
      case 'approval/resolved': {
        const waiting = run.approvals.get(sender)
        waiting?.delete(event.approvalId)
        if (waiting?.size === 0) run.approvals.delete(sender)
        break
      }
      case 'session/tasks':
        if (event.tasks.some(task => task.state === 'running' && (task.kind === 'command' || task.kind === 'agent'))) run.tasks.add(sender)
        else run.tasks.delete(sender)
        break
      case 'item/delta':
      case 'turn/plan':
      case 'turn/diff':
      case 'usage/updated':
        break
      default:
        return
    }
    run.lastActivity = this.time.now()
    run.dismissed = false
    this.#publish(owner, run, undefined)
    this.#schedule()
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
    for (const key of this.#runs.keys()) if (splitSessionKey(key).runtime === runtime) this.end(key)
  }

  dispose(): void {
    this.#runs.clear()
    this.#alarm?.cancel()
    this.#alarm = undefined
  }

  end(key: SessionKey): void {
    const run = this.#runs.get(key)
    if (!run) return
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
    for (const run of this.#runs.values()) at = Math.min(at, due(run))
    if (this.#alarm && at !== Infinity && at >= this.#alarm.at) return
    this.#alarm?.cancel()
    this.#alarm = undefined
    if (at === Infinity) return
    this.#alarm = { at, cancel: this.time.schedule(Math.max(0, at - this.time.now()), () => {
      this.#alarm = undefined
      const now = this.time.now()
      for (const [key, run] of this.#runs) if (due(run) <= now) this.#publish(key, run, run.lastActivity)
      this.#schedule()
    }) }
  }
}
