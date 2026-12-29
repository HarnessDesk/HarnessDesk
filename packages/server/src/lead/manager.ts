import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isBlocked, parseLeadAgentFile, type AgentRuntime, type LeadAgentAway, type LeadAgentChoose, type LeadAgentFile, type LeadAgentProblem, type LeadAgentView, type LeadBrainNext, type LeadBrainUse, type LeadControlRefusal, type ManagerFailure, type UsageReport } from '@harnessdesk/protocol'
import { atomicJson } from '../goals/store.js'
import { leadLimitOf } from './limits.js'
import { LeadAgentTransport, type LeadAgentEvent, type LeadAgentTransportOptions, type LeadManagerAgent, type LeadManagerChoice } from './agent-transport.js'

/**
 * Who answers for the Lead: a signed-in agent, or the model key.
 *
 * With nothing chosen it is the key when one is stored, as it was before agents could, and an agent otherwise. An
 * agent may answer when it can be held to managing only (`RuntimeInfo.manager`), is signed in and has allowance left.
 * One entry stands for all accounts of an agent. An agent of the same brand that was added by itself has an entry and an
 * away switch of its own; like a second account, it never takes over from the first.
 */
const EMPTY: LeadAgentFile = Object.freeze({ version: 1, use: Object.freeze({ kind: 'auto' }), next: Object.freeze({ kind: 'auto' }), away: [], asked: [] })

export interface LeadManagerStanding {
  /** The agent that answers, or would, as the person knows it; null when no agent here can. */
  readonly agent: string | null
  readonly name: string | null
  /** The model of the session in hand, or the one the person chose; null when the agent decides and none is open. */
  readonly model: string | null
  readonly problem: LeadAgentProblem | null
  /** With `limit`: when it has room again, when known. */
  readonly retryAt?: number
}
export interface LeadManagerOptions {
  /** The desk's state folder. */
  readonly home: string
  readonly runtimes: () => readonly AgentRuntime[]
  /** The agent a runtime is one more account of, as the desk knows it: a runtime does not know that itself. Null when it is not one. */
  readonly accountOf?: (runtime: AgentRuntime) => string | null
  /** Starts an agent that rests or was never asked; rejects when it cannot start. */
  readonly start: (runtime: AgentRuntime) => Promise<void>
  /** The desk's last reading of an agent's allowance; it never asks the agent. */
  readonly usage: (runtime: AgentRuntime) => UsageReport | null
  readonly keyStored: () => Promise<boolean>
  /** Whether the stored key is one this computer cannot read. The record is only read. */
  readonly keyUnreadable: () => Promise<boolean>
  /** Whether somebody is at a window or phone of this desk, or still has an answer coming. Left out: always. */
  readonly here?: () => Promise<boolean>
  readonly report?: (event: LeadAgentEvent) => void
  readonly changed?: () => void
  readonly now?: () => number
  readonly timing?: Pick<LeadAgentTransportOptions, 'idleMs' | 'replyMs' | 'keepMs'>
}

const FILE = 'manager.json', ROOM = 'room'
/** How long a reading that says an allowance is spent, and not until when, is believed. */
const UNDATED_MS = 60 * 60_000
const refusal = (wireCode: LeadControlRefusal) => Object.assign(new Error(wireCode), { wireCode })
const installed = (runtime: AgentRuntime): boolean => { const health = runtime.health(); return health.state !== 'unavailable' || health.reason !== 'notInstalled' }
const PROBLEM: Readonly<Partial<Record<ManagerFailure, LeadAgentProblem>>> = { limit: 'limit', 'signed-out': 'signed-out', breach: 'stopped', 'not-held': 'stopped' }

export class LeadManager {
  readonly transport: LeadAgentTransport
  #file: Promise<LeadAgentFile> | null = null
  #writes: Promise<unknown> = Promise.resolve()
  constructor(private readonly options: LeadManagerOptions) {
    this.transport = new LeadAgentTransport({
      choose: () => this.#choose(), mayWork: agent => this.mayWork(agent), spent: agent => this.#spent(agent), cwd: () => this.#room(), ...(options.now ? { now: options.now } : {}), ...options.timing,
      report: event => { try { options.report?.(event) } finally { if (event.type !== 'closed') options.changed?.() } },
    })
  }

  #now(): number { return (this.options.now ?? Date.now)() }
  /** One name for all accounts of an agent: the agent the desk added it to, else its own. What the person lets an agent do is kept by it. */
  #agent(runtime: AgentRuntime): string { return this.options.accountOf?.(runtime) ?? String(runtime.info.id) }
  /** One name for all agents of one maker: the first here with the same brand. A brand is only a name, so it permits nothing: it says who is not somebody else. */
  #vendor(runtime: AgentRuntime): string {
    const { brand } = runtime.info.presentation
    return brand ? this.#agent(this.options.runtimes().find(one => one.info.presentation.brand === brand) ?? runtime) : this.#agent(runtime)
  }
  #away(runtime: AgentRuntime, away: readonly string[]): LeadAgentAway {
    return runtime.info.unattended === 'never' ? 'never' : away.includes(this.#agent(runtime)) ? 'on' : 'off'
  }
  #read(): Promise<LeadAgentFile> {
    return this.#file ??= readFile(join(this.options.home, 'lead', FILE), 'utf8').then(text => parseLeadAgentFile(JSON.parse(text)), error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return EMPTY
      throw error
    }).catch(error => {
      this.#file = null
      throw Object.assign(new Error('The choice of who runs the Lead could not be read.', { cause: error }), { wireCode: 'lead-unavailable' })
    })
  }
  async use(): Promise<LeadBrainUse> { return (await this.#read()).use }
  #write(change: (file: LeadAgentFile) => LeadAgentFile): Promise<void> {
    const next = this.#writes.then(async () => {
      const file = parseLeadAgentFile(change(await this.#read()))
      await mkdir(join(this.options.home, 'lead'), { recursive: true, mode: 0o700 })
      await atomicJson(join(this.options.home, 'lead', FILE), file)
      this.#file = Promise.resolve(file)
    })
    this.#writes = next.catch(() => {})
    return next
  }
  /**
   * The person's choice, for the next request: a reply under way is finished by whoever began it. `restart` carries the
   * change when it is between the key and an agent, which the Lead's own process has to start again for. True when
   * another one runs the Lead for it: not for another model, and not while the one it comes to was stopped here before.
   */
  async choose({ use, next }: LeadAgentChoose, restart: (apply: () => Promise<void>) => Promise<void> = apply => apply()): Promise<boolean> {
    // Who takes over when it runs out is read as one is opened. One that already stands in gives way, or it would go on for
    // as long as its conversation does; the one they chose to run it stays.
    if (next) {
      if (next.kind === 'agent' && !this.options.runtimes().some(runtime => String(runtime.info.id) === next.agent)) throw refusal('lead-agent-missing')
      await this.#write(file => ({ ...file, next }))
      const live = this.transport.agent ?? this.transport.opening, { use: runs } = await this.#read()
      if (live === null ? this.transport.choosing : runs.kind !== 'agent' || runs.agent !== live) this.transport.retire()
    }
    if (!use) { this.options.changed?.(); return false }
    if (use.kind === 'agent' && !this.options.runtimes().some(runtime => String(runtime.info.id) === use.agent)) throw refusal('lead-agent-missing')
    if (use.kind === 'key' && !await this.options.keyStored()) throw refusal('lead-key-missing')
    const apply = async () => {
      await this.#write(file => ({ ...file, use }))
      if (use.kind === 'agent') this.transport.forgive(use.agent)
      this.transport.retire()
    }
    const before = await this.use(), restarts = await this.#onAgent(use) !== await this.#onAgent(before)
    await (restarts ? restart(apply) : apply())
    this.options.changed?.()
    const same = use.kind === before.kind && (use.kind !== 'agent' || before.kind === 'agent' && use.agent === before.agent)
    return restarts || !same && await this.active() && (await this.standing()).problem !== 'stopped'
  }
  /** Whether an agent may work for the Lead while nobody is there. Kept by the agent, not by the account it is signed in to. */
  async setAway(agent: string, on: boolean): Promise<void> {
    const runtime = this.options.runtimes().find(one => String(one.info.id) === agent)
    if (!runtime || on && this.#away(runtime, []) === 'never') throw refusal('lead-agent-missing')
    const own = this.#agent(runtime)
    await this.#write(file => ({ ...file, away: on ? [...file.away, own] : file.away.filter(one => one !== own), asked: [...file.asked, own] }))
    this.options.changed?.()
  }
  async view(): Promise<LeadAgentView> {
    const [{ use, away, asked }, keyStored, keyUnreadable, active, standing, { runtimes, next }] = await Promise.all([this.#read(), this.options.keyStored(), this.options.keyUnreadable(), this.active(), this.standing(), this.#candidates()])
    return { version: 1, use, next, runs: active ? 'agent' : 'key', keyStored, ...(keyUnreadable ? { keyUnreadable } : {}), current: standing.agent, model: this.#modelName(standing), agents: this.#agents(use.kind === 'agent' ? use.agent : null).filter(installed).map(runtime => {
      const { problem, retryAt, unasked } = this.#standing(runtime), manages = !!runtime.info.manager
      return { id: String(runtime.info.id), name: runtime.info.presentation.name, ...(unasked ? {} : { manages }), away: this.#away(runtime, away), ...(asked.includes(this.#agent(runtime)) ? { asked: true as const } : {}), ...(runtimes.includes(runtime) ? {} : { same: true as const }), ...(problem && (manages || problem !== 'missing') ? { problem } : {}), ...(retryAt === undefined ? {} : { retryAt }) }
    }) }
  }
  /** The model as its agent names it to people: an id is the agent's own word and says little. */
  #modelName({ agent, model }: LeadManagerStanding): string | null {
    const known = this.options.runtimes().find(one => String(one.info.id) === agent)?.observations?.().models?.find(one => one.id === model)
    return known?.displayName ?? model
  }
  /** Whether the Lead runs on an agent now, rather than the key. */
  async active(): Promise<boolean> { return this.#onAgent(await this.use()) }
  async #onAgent(use: LeadBrainUse): Promise<boolean> {
    return use.kind === 'agent' || use.kind === 'auto' && !await this.options.keyStored()
  }

  async #here(): Promise<boolean> { return await this.options.here?.() ?? true }
  /**
   * Whether an agent may work for the Lead now: somebody is there, or the person switched it on for when nobody is.
   * The one rule for the Lead and for every chat and run it starts, and no saved permission goes around it.
   */
  async mayWork(agent: string): Promise<boolean> { return await this.#here() || this.mayWorkAlone(agent) }
  /** Whether the person switched an agent on for work with nobody there, whoever is there now. */
  async mayWorkAlone(agent: string): Promise<boolean> {
    const runtime = this.options.runtimes().find(one => String(one.info.id) === agent)
    return !!runtime && this.#away(runtime, (await this.#read()).away) === 'on'
  }
  /** Agents of another vendor than this one's, one for each, that may work now and are not out of allowance: whom the desk may ask for a second opinion. */
  async others(agent: string): Promise<readonly AgentRuntime[]> {
    const own = this.options.runtimes().find(one => String(one.info.id) === agent), vendor = own ? this.#vendor(own) : agent
    const found: AgentRuntime[] = []
    for (const runtime of this.#agents(null)) {
      if (found.some(one => this.#vendor(one) === this.#vendor(runtime))) continue
      // Any agent the desk can hold read-only will do: it need not be one that could run the Lead. One that has not
      // started yet says so only once it has, and the question itself is refused when it cannot be held.
      const usage = this.options.usage(runtime)
      if (this.#vendor(runtime) === vendor || runtime.health().state === 'unavailable' || runtime.health().state === 'ready' && !runtime.info.ceilings?.read || usage?.error?.needsSignIn || usage && isBlocked(usage)) continue
      if (await this.mayWork(String(runtime.info.id))) found.push(runtime)
    }
    return found
  }
  /** The agents the person switched on for when nobody is there, as they are named to them. */
  async alone(): Promise<readonly string[]> {
    const { away } = await this.#read()
    return this.#agents(null).filter(runtime => installed(runtime) && this.#away(runtime, away) === 'on').map(runtime => runtime.info.presentation.name)
  }
  /** Whether the desk may wake the Lead by itself now. On the model key it may, as it always could. */
  async mayWake(): Promise<boolean> {
    if (!await this.active() || await this.#here()) return true
    const { runtimes, next } = await this.#candidates(), { away } = await this.#read()
    return this.#takeover(runtimes.map(runtime => ({ runtime, ...this.#standing(runtime) })), next).some(({ runtime, problem, unasked }) => { return this.#away(runtime, away) === 'on' && !problem && (unasked || !!runtime.openManager) })
  }
  /** Somebody is back: an agent that stood in while nobody was there gives the Lead back to the one they chose. */
  async returned(): Promise<void> {
    const live = this.transport.agent ?? this.transport.opening
    // One may be starting to stand in: who answers is settled again before anything is opened.
    if (live === null) { if (this.transport.choosing) this.transport.retire(); return }
    const { use, runtimes } = await this.#candidates(), chosen = use.kind === 'agent' ? use.agent : null
    // One that has not started has not said it can manage: only the one they chose is taken at their word.
    const first = runtimes.find(runtime => { const { problem, unasked } = this.#standing(runtime); return !problem && (!unasked || String(runtime.info.id) === chosen) })
    if (first && String(first.info.id) !== live) this.transport.retire()
  }
  /** One runtime for each agent, the chosen one first. The original account stands for an agent unless another was chosen. */
  #agents(chosen: string | null): readonly AgentRuntime[] { return this.#one(chosen, runtime => this.#agent(runtime)) }
  #one(chosen: string | null, by: (runtime: AgentRuntime) => string): readonly AgentRuntime[] {
    const kept = new Map<string, AgentRuntime>()
    for (const runtime of this.options.runtimes()) {
      const id = String(runtime.info.id), name = by(runtime), held = kept.get(name)
      if (!held || id === chosen || id === name && String(held.info.id) !== chosen) kept.set(name, runtime)
    }
    return [...kept.values()].sort((one, other) => Number(String(other.info.id) === chosen) - Number(String(one.info.id) === chosen))
  }
  /** The agents that may answer, in order: past the one that ran out, only whom the person lets take over from it. */
  #takeover<T extends { readonly runtime: AgentRuntime; readonly problem: LeadAgentProblem | null }>(read: readonly T[], next: LeadBrainNext): readonly T[] {
    const out = read.findIndex(one => one.problem === 'limit')
    return next.kind === 'auto' || out < 0 ? read : read.filter((one, at) => at <= out || next.kind === 'agent' && String(one.runtime.info.id) === next.agent)
  }
  /**
   * Who may answer for the Lead: one for each maker, so that none takes over from another of the same. Somebody named to
   * take over who is the chosen one, of its maker, or gone, can't: it is then as if nobody was named, here and in Settings.
   */
  async #candidates(): Promise<{ readonly use: LeadBrainUse; readonly next: LeadBrainNext; readonly runtimes: readonly AgentRuntime[] }> {
    const { use, next } = await this.#read(), runtimes = this.#one(use.kind === 'agent' ? use.agent : null, runtime => this.#vendor(runtime))
    return { use, next: next.kind === 'agent' && (use.kind === 'agent' && use.agent === next.agent || !runtimes.some(runtime => String(runtime.info.id) === next.agent)) ? { kind: 'auto' } : next, runtimes }
  }
  /** The desk's last reading says this agent's allowance is used up. */
  #spent(agent: string): boolean {
    const runtime = this.options.runtimes().find(one => String(one.info.id) === agent)
    return !!runtime && this.#standing(runtime).problem === 'limit'
  }
  /** What the desk already knows of an agent, without asking it anything. `unasked`: it has not started yet. */
  #standing(runtime: AgentRuntime): { readonly problem: LeadAgentProblem | null; readonly retryAt?: number; readonly unasked?: true } {
    const health = runtime.health()
    if (!runtime.info.manager) return health.state === 'idle' || health.state === 'starting' || health.state === 'unavailable' && health.reason === 'unknown' ? { problem: null, unasked: true } : { problem: 'missing' }
    if (health.state === 'unavailable' && health.reason !== 'unknown') return { problem: 'failed' }
    const usage = this.options.usage(runtime)
    if (usage?.error?.needsSignIn) return { problem: 'signed-out' }
    const resting = this.transport.resting(String(runtime.info.id)), known = resting && PROBLEM[resting.failure]
    if (known && known !== 'limit') return { problem: known }
    const limit = usage && leadLimitOf(usage), blocked = !!usage && !!limit?.out, at = blocked ? limit!.resetsAt : null
    // Spent, and nobody says until when: believed for as long as a refusal of its own would be, then tried.
    const undated = blocked && at === null && this.#now() - usage.fetchedAt < UNDATED_MS
    if (known === 'limit' || undated || at !== null && at > this.#now()) return { problem: 'limit', ...(at !== null && at > this.#now() ? { retryAt: at } : {}) }
    return { problem: resting ? 'failed' : null }
  }
  /** Who answers for the Lead, or why nobody can, read without waking or asking an agent. */
  async standing(): Promise<LeadManagerStanding> {
    const { use, next, runtimes } = await this.#candidates(), read = this.#takeover(runtimes.map(runtime => ({ runtime, ...this.#standing(runtime) })), next)
    const live = read.find(one => String(one.runtime.info.id) === this.transport.agent && !one.problem)
    const best = live ?? read.find(one => !one.problem && !one.unasked) ?? read.find(one => !one.problem) ??
      // Nobody can: the one that comes back by itself first, then the one a sign-in brings back.
      read.filter(one => one.problem === 'limit').sort((a, b) => (a.retryAt ?? Infinity) - (b.retryAt ?? Infinity))[0] ??
      read.find(one => one.problem === 'signed-out') ?? read.find(one => one.problem === 'stopped') ?? read.find(one => one.problem === 'failed')
    if (!best) return { agent: null, name: null, model: null, problem: 'missing' }
    const agent = String(best.runtime.info.id)
    return { agent, model: agent === this.transport.agent ? this.transport.model : use.kind === 'agent' && use.agent === agent ? use.model ?? null : null,
      name: best.unasked ? null : best.runtime.info.presentation.name, problem: best.problem, ...(best.retryAt === undefined ? {} : { retryAt: best.retryAt }) }
  }
  async #choose(): Promise<LeadManagerChoice> {
    const { use, next, runtimes } = await this.#candidates()
    let ranOut = false
    // Those that could not answer a moment ago come last: their failure is the reason given when nobody can.
    const agents: LeadManagerAgent[] = [], doubtful: LeadManagerAgent[] = []
    let retryAt: number | null = null, away = false, limit = false
    const here = await this.#here(), alone = (await this.#read()).away
    for (const runtime of runtimes) {
      if (ranOut && next.kind !== 'auto' && !(next.kind === 'agent' && String(runtime.info.id) === next.agent)) continue
      if (!here && this.#away(runtime, alone) !== 'on') { away ||= !!runtime.info.manager; continue }
      if (this.#standing(runtime).unasked) await this.options.start(runtime).catch(() => {})
      const { problem, retryAt: at, unasked } = this.#standing(runtime), id = String(runtime.info.id)
      if (unasked || problem === 'missing' || !runtime.openManager) continue
      ranOut ||= problem === 'limit'
      if (problem === 'limit') { limit = true; if (at !== undefined) retryAt = Math.min(retryAt ?? Infinity, at); continue }
      const model = use.kind === 'agent' && use.agent === id ? use.model : undefined
      ;(problem ? doubtful : agents).push({ id, open: options => runtime.openManager!(options), ...(model ? { model } : {}) })
      // One that can answer is enough: another is started only when this one could not.
      if (!problem) break
    }
    return { agents: [...agents, ...doubtful], retryAt, ...(away ? { away } : {}), ...(limit ? { limit } : {}) }
  }
  /** The folder an agent sits in while it manages: the desk's own, and empty. */
  async #room(): Promise<string> {
    const room = join(this.options.home, 'lead', ROOM)
    await mkdir(room, { recursive: true, mode: 0o700 })
    if ((await readdir(room)).length) throw new Error('lead-room-not-empty')
    return room
  }
}
