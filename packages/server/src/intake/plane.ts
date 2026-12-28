import type { HostPullWatch } from './poll.js'
import type { PollBatch } from './forge.js'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

import {
  DEFAULT_TRIGGER_DAILY_USD, TRIGGER_DAILY_USD_MAX, TRIGGER_HISTORY_PAGE,
  type FlowExecution, type FlowOrigin, type PluginFlowSource, type ForgeReference, type FlowPreview, type GoalOrigin, type SeatRecord, type TriggerArmPreview,
  type TriggerAttention, type TriggerFact, type TriggerFiring, type TriggerGoalStatus, type TriggerHistoryPage,
  type TriggerDefinition, type TriggerPreferences, type TriggerProjectView, type TriggerSource, type TriggerSourceStatus, type TriggerView,
  type WireNotification, type PhoneTriageRow, type PhoneTriageTrigger, PHONE_TRIAGE_TRIGGERS_MAX, type TriggerDecision, type TriggerDecisionsPage, type TriggerMode,
} from '@harnessdesk/protocol'

import type { CredentialCipher } from '../credentials.js'
import { projectOf } from '../evidence/revision.js'
import type { GhApiRunner } from '../findings/forge.js'
import { Serial } from '../goals/assignments.js'
import { atomicJson } from '../goals/store.js'
import { HomeFileReadError, readHomeFile, readSavedFile, savedAt, savedRecord } from '../home-file.js'
import type { UsageSample } from '../ledger/insight.js'
import type { PlanStanding } from '../usage/plan-standing.js'
import { Admission, AGAIN_MISSING, PAUSED, SKIP_CHANGED, type AdmissionOptions, type GoalLifecycle, type OfferAnswer } from './admission.js'
import { IntakeEffects, type IntakeObservationPort, type TriggerExecutionPort, type TriggerGoalPort } from './apply.js'
import { AttentionOutbox, type AttentionInput } from './attention.js'
import { BudgetWatch, TriggerBudgets, utcDay, type BudgetVerdict } from './budget.js'
import { BackgroundMeter } from './background-meter.js'
import { CONSULT_USAGE_UNKNOWN, type SessionMeter } from './spend.js'
import { consentMatches, TriggerClosures, TriggerConsent, type ArmBinding, type ArmedTrigger, type TriggerClosure } from './consent.js'
import { usdMicros } from './definition.js'
import { ForgeSource } from './forge.js'
import { goalWaits, type HostWaits } from './waits.js'
import { MentionTriage, NO_WORK_ITEMS, type FrozenLeadOnce, type MentionAssessor, type WorkItemsPort } from './mentions.js'
import { IntakeMonitor, intakeSources, SourceCursors } from './poll.js'
import { readTriggerSource, type TriggerSourceFile } from './source.js'
import { IntakeStore, type IntakeFiring, type IntakeOperation } from './store.js'

/**
 * The intake plane: the one place the host meets its triggers.
 *
 * It composes what the earlier tasks built — consent, the monitor, the
 * admission journal and its effects, budgets and their watch — around the
 * host's own planes, and adds the two things only the host can do: carry the
 * machine's own controls (pause, the daily cap) and say, by name, every wait
 * on unattended work.
 *
 * - **Nothing without an arm.** Loading reads three files and finishes what
 *   the journal began; it starts no timer and reads no forge. Watching begins
 *   only when a verified arm exists and the machine is not paused. Recorded
 *   interruptions awaiting cleanup keep their own retry timer independently.
 * - **Startup order.** `load` runs once the Goals, the runs and the evidence
 *   are back, with dispatch held: every journaled firing is finished to its
 *   held round. `ready` runs once the runtimes are up: held firings are
 *   released through their gates, and only then do flows resume and sources
 *   get read.
 * - **Shutdown order.** `close` refuses new admissions, stops the timers,
 *   abandons reads in flight (their cursors kept), then waits for the journal
 *   and the outbox to drain. Nothing of it runs after `close` resolves.
 * - **A failed load stops triggers, not the desk.** Its reason is on every
 *   trigger surface; plain conversations never see it.
 *
 * Lock order: the plane's own queues — preferences and the attention outbox —
 * ask for nothing. A monitor read (intake source) offers to admission, which
 * reaches everything to its right in host.ts's documented order.
 */

export const PREFERENCES_FILE = 'triggers-preferences.json'
const DESK_POSTS_FILE = 'triggers-desk-posts.json'
/** The comment ids the desk remembers posting, per repository: the newest, never more. */
const DESK_POSTS_LIMIT = 5000
const ISSUE_COMMENT = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/(?:issues|pull)\/[1-9][0-9]{0,15}#issuecomment-([1-9][0-9]{0,18})$/
const PR_REVIEW = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/[1-9][0-9]{0,15}#pullrequestreview-([1-9][0-9]{0,18})$/
const PR_REVIEW_COMMENT = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/[1-9][0-9]{0,15}#discussion_r([1-9][0-9]{0,18})$/
const postId = (url: string): { repository: string; id: string } | null => {
  const comment = ISSUE_COMMENT.exec(url)
  if (comment) return { repository: comment[1]!, id: comment[2]! }
  const review = PR_REVIEW.exec(url)
  if (review) return { repository: review[1]!, id: `review:${review[2]}` }
  const inline = PR_REVIEW_COMMENT.exec(url)
  return inline ? { repository: inline[1]!, id: `review-comment:${inline[2]}` } : null
}
const METER_MS = 30_000
/** How often open mention threads are followed to their pull requests' end. */
const MENTION_SWEEP_MS = 5 * 60_000
const SKIP_WINDOW_MS = 5 * 60_000
const SUBJECT = /^[1-9][0-9]{0,15}$/
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

export interface IntakeTimers {
  every(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

/** Everything the plane reads or asks of the host, named for what it does. */
export interface IntakeHostPort {
  /** The desk's state folder: consent, the journal, cursors, preferences and the outbox live here, and nowhere else. */
  readonly home: string
  /** The machine's credential cipher: it seals the arm key. */
  readonly cipher: CredentialCipher
  /** Admits a project a person opened; its canonical path. */
  confine(root: string): Promise<string>
  /** The committed triggers file; `readTriggerSource` unless a test reads another way. */
  source?(root: string): Promise<TriggerSourceFile>
  /** `FlowCatalog.resolve`. */
  flowSource(root: string, id: string): Promise<{ readonly source: string; readonly origin: FlowOrigin; readonly path: string; readonly pluginSource?: PluginFlowSource }>
  /** `FlowPreviews.freeze`, with the trigger's dependency-free `again` route. */
  preview(root: string, source: string, againRole?: string | null, pluginSource?: PluginFlowSource): Promise<FlowPreview>
  /** Each attachment one Agent resolves to now, as its identity (`TriggerClosureReads.attachments`). */
  attachments?(root: string, agent: string): Promise<readonly string[]>
  lead?(operation: IntakeOperation): Promise<{ readonly delivered: true } | { readonly delivered: false; readonly reason: string; readonly final?: true }>
  readonly goals: TriggerGoalPort & {
    lifecycle(goal: string): GoalLifecycle
    claim(goal: string, claim: () => void): Promise<boolean>
    origin(goal: string): GoalOrigin | null
  }
  readonly flows: TriggerExecutionPort & {
    supersedeTriggered(run: string, why: string, next: 'round' | 'person', key: string): Promise<boolean>
    /** Every run on a Goal. */
    runs(goal: string): readonly FlowExecution[]
    execution(run: string): FlowExecution | null
    /** Stops a run with the reason; its cards, answers and findings are kept, and every Seat it lets go is interrupted. */
    stopRun(run: string, why: string): Promise<void>
    protectedMentionStop?(run: string): boolean
    freezeMentionRun?(run: string): string | null
    markMentionRun?(target: string, why: string, stop: string, afterMark: () => Promise<void>): Promise<void>
    /** Holds a run for a pause or the cap: nothing recorded as a stop; `resumeTriggered` lets it go. */
    holdTriggered(run: string, why: string): Promise<void>
    /** Stops every check running on the Goal now, without waiting for the run's queue; each is left for a person. */
    interruptChecks?(goal: string): void
    /** A firing of the run was set aside for the person: any hold on it is let go, and it waits on them with why. */
    setAsideTriggered(run: string, why: string): Promise<void>
  }
  readonly evidence: IntakeObservationPort
  /** The Seat book. */
  seats(): readonly SeatRecord[]
  /**
   * Consults the Seat book recorded (`seat-consult`), as Seat-shaped windows
   * keyed `${seat}/ask/${n}`: what a restarted desk meters a consult by when
   * its live window is gone — one interrupted, or one whose spend is still
   * unknown and waiting for a reading.
   */
  consultWindows?(): readonly SeatRecord[]
  /** Whether the Goal has wrapped, as its own record says: what a restarted desk settles a reconciled reservation by. */
  goalWrapped?(goal: string): boolean
  /** Interrupts every live turn on the Goal's open Seats, keeping what each already said. */
  interrupt(goal: string): Promise<void>
  /** Whether the plan the Goal's Seats spend from has allowance left, as the usage service last read it. */
  lane(goal: string): 'available' | 'spent' | 'unknown'
  /** Whether this runtime's own plan pays for its work now, from the same reading. */
  plan(runtime: string, seat?: Pick<SessionMeter, 'seat' | 'sessionId'>): PlanStanding
  /** When that was read, or null with nothing read or the last read failed. */
  planReadAt(runtime: string): number | null
  /** Drives a trigger Goal's postings again: what a pause or the cap held is sent once it lifts, never twice (`Publications.settleForWrap`). */
  republish?(goal: string): Promise<void>
  /** Asks the usage service again for the runtimes on these Goals, and for `runtimes`, so `lane` and `plan` read a fresh figure. */
  refreshLanes?(goals: readonly string[], runtimes?: readonly string[]): Promise<void>
  /** Every usage sample recorded for a project in a window, and whether the read covered everything. */
  usage(project: string, from: number, to: number): Promise<{ readonly samples: readonly UsageSample[]; readonly complete: boolean }>
  /** What the host itself holds on a Goal for a person: messages, approvals, questions, person steps, members, postings. */
  waits(goal: string): HostWaits
  push(notification: WireNotification): void
  log(message: string, details?: Readonly<Record<string, unknown>>): void
  now(): number
  monotonic(): number
  /** The forge reader; `gh` itself when absent. */
  readonly gh?: GhApiRunner
  /** Timers the plane's watchers use; unref'd real ones when absent. */
  readonly timers?: IntakeTimers
  /**
   * What mention triggers reach beyond intake: the observer model (none when
   * absent, so every request that passes the rules waits for the person), the
   * Lead's name a trigger without a handle answers to, the pull requests a
   * Goal's work opened, the work ledger, and how a thread's work is stopped.
   */
  readonly mentions?: {
    readonly assess?: MentionAssessor | null
    leadName?(): string
    pullRequests?(repository: string, goals: readonly string[], firings: readonly string[]): Promise<readonly number[]>
    readonly workItems?: WorkItemsPort
    activeLead?(firings: readonly string[]): boolean | null
    freezeLeadStop?(firings: readonly string[], comment: string): FrozenLeadOnce | null
    /** Stops the Lead's goal when a firing of the thread opened it, as the person's Stop does; what it stopped. */
    stopLead?(asked: { readonly firings: readonly string[]; readonly comment: string }): Promise<{ readonly plan: boolean; readonly runs: number }>
  }
}

interface Preferences {
  readonly revision: number
  readonly paused: boolean
  readonly dailyUsd: number
}

const DEFAULT_PREFERENCES: Preferences = { revision: 0, paused: false, dailyUsd: DEFAULT_TRIGGER_DAILY_USD }

/** Throws for anything but the whole file: nothing in it is guessed. */
const parsePreferences = (text: string): Preferences => {
  const { version, revision, paused, dailyUsd } = savedRecord(PREFERENCES_FILE, text)
  if (version !== 1 || !Number.isSafeInteger(revision) || (revision as number) < 0 || typeof paused !== 'boolean' ||
    typeof dailyUsd !== 'number' || !Number.isFinite(dailyUsd) || dailyUsd < 0 || dailyUsd > TRIGGER_DAILY_USD_MAX) throw new TypeError('Not the trigger settings')
  return { revision: revision as number, paused, dailyUsd }
}

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const realTimers: IntakeTimers = {
  every: (fn, ms) => {
    const handle = setInterval(fn, ms)
    handle.unref()
    return handle
  },
  clear: (handle) => clearInterval(handle as NodeJS.Timeout),
}

const coded = (message: string, code: string): Error => Object.assign(new Error(message), { code })

const hash = (value: string): string => createHash('sha256').update(value).digest('hex')

/** A history cursor: which project and trigger it pages, and where the last page ended. Checked, never trusted. */
const cursorOf = (project: string, id: string, at: number, key: string): string =>
  Buffer.from(JSON.stringify([hash(project).slice(0, 16), id, at, key])).toString('base64url')

export class IntakePlane {
  readonly #port: IntakeHostPort
  readonly #timers: IntakeTimers
  readonly #store: IntakeStore
  readonly #forge: ForgeSource
  readonly #consent: TriggerConsent
  readonly #monitor: IntakeMonitor
  readonly #admission: Admission
  readonly #budgets: TriggerBudgets
  readonly #watch: BudgetWatch
  readonly #attention: AttentionOutbox
  readonly #closures: TriggerClosures
  readonly #mentions: MentionTriage
  readonly #mentionsAbort = new AbortController()
  readonly #closedFiringLogs = new Set<string>()
  #mentionSwept: number | null = null
  readonly #prefsSerial = new Serial()
  #prefs: Preferences = DEFAULT_PREFERENCES
  #pausedWhy: string | null = null
  /** Why triggers were paused at the start without the person asking, or null when they were not. */
  get pausedWhy(): string | null { return this.#pausedWhy }
  /** Why intake is off on this desk, or null. */
  #problem: string | null = null
  #loaded = false
  #dispatchReady = false
  #closed = false
  #meterTimer: unknown = null
  #metering: Promise<void> | null = null
  readonly #backgroundMeter = new BackgroundMeter()
  #reconciling: Promise<void> | null = null
  #dirty = false
  readonly #work = new Set<Promise<unknown>>()
  /** Turns a Seat began before its meter was opened, by Seat id: recorded as soon as it is. */
  readonly #early = new Map<string, { started?: number; ended?: number }>()
  /** The source groups a status has named, so a source back to watching resolves its wait. */
  readonly #sources = new Map<string, TriggerSourceStatus>()
  /** Comment ids the desk posted itself, by repository, read from `triggers-desk-posts.json` once. */
  #deskPosts: Map<string, string[]> | null = null
  /** Why `triggers-desk-posts.json` is kept as it is rather than written, or null. */
  #deskPostsUnreadable: string | null = null
  readonly #deskSerial = new Serial()
  /** What each source read learned of its arms, by the read: gone with it. */
  #following: { watches(): readonly HostPullWatch[]; deliver(watch: HostPullWatch, batch: PollBatch): Promise<void> } | null = null

  followPullRequests(port: { watches(): readonly HostPullWatch[]; deliver(watch: HostPullWatch, batch: PollBatch): Promise<void> }): () => void {
    this.#following = port
    void this.followingChanged().catch(() => {})
    return () => {
      if (this.#following !== port) return
      this.#following = null
      void this.followingChanged().catch(() => {})
    }
  }
  async followingChanged(): Promise<void> {
    if (!this.#closed && this.#dispatchReady && !this.#prefs.paused && this.#problem === null) await this.#monitor.refresh()
  }
  readonly #batches = new WeakMap<object, Map<string, Promise<ArmBinding | null>>>()

  constructor(port: IntakeHostPort) {
    this.#port = port
    this.#timers = port.timers ?? realTimers
    this.#store = new IntakeStore(port.home)
    this.#forge = new ForgeSource({ ...(port.gh ? { run: port.gh } : {}), now: () => port.now(), posted: (fact) => this.#postedHere(fact) })
    const closures = this.#closures = new TriggerClosures({
      flowSource: (root, id) => port.flowSource(root, id),
      preview: (root, source, againRole, pluginSource) => port.preview(root, source, againRole, pluginSource),
      ...(port.attachments ? { attachments: (root: string, agent: string) => port.attachments!(root, agent) } : {}),
    })
    this.#consent = new TriggerConsent(port.home, port.cipher, {
      confine: (root) => port.confine(root),
      source: (root) => port.source ? port.source(root) : readTriggerSource(root),
      closure: closures,
      account: (project) => this.#forge.account(project),
      repository: (project) => this.#forge.repository(project),
      // The first observation baselines the source before the arm is written: the monitor's own.
      baseline: (arm) => this.#monitor.baseline(arm),
      now: () => port.now(),
    })
    this.#monitor = new IntakeMonitor({
      armed: () => this.#consent.armed(),
      watches: () => this.#following?.watches() ?? [],
      deliver: (watch, batch) => this.#following?.deliver(watch, batch) ?? Promise.resolve(),
      sources: intakeSources(this.#forge, (project, repository) => this.#mentions.linkedPulls(project, repository)),
      cursors: new SourceCursors(port.home),
      offer: async (arm, fact, batch, route) => {
        if (arm.definition.on.kind === 'mention') await this.#judge(arm, fact, batch, route)
        else await this.#offer(arm, fact, batch)
      },
      wall: () => port.now(),
      monotonic: () => port.monotonic(),
      timers: this.#timers,
      changed: (status) => this.#sourceChanged(status),
    })
    this.#budgets = new TriggerBudgets(() => this.#store.read(), (change) => this.#admission.transact(change), {
      paused: () => this.#prefs.paused,
      capMicros: () => usdMicros(this.#prefs.dailyUsd),
      lane: (goal) => port.lane(goal),
      plan: (runtime, seat) => port.plan(runtime, seat),
      planReadAt: (runtime) => port.planReadAt(runtime),
      run: (goal) => this.#runOf(goal),
      now: () => port.now(),
    })
    this.#watch = new BudgetWatch(this.#budgets, (goal) => this.#runOf(goal), {
      interrupt: (goal) => port.interrupt(goal),
      stopRun: async (goal, reason) => {
        // A running check holds the run's queue: it is stopped first, so the stop never waits on it.
        port.flows.interruptChecks?.(goal)
        const run = this.#runOf(goal)
        if (run) await port.flows.stopRun(run.id, reason)
        this.#schedule()
      },
      hold: async (goal, reason) => {
        port.flows.interruptChecks?.(goal)
        const run = this.#runOf(goal)
        if (run) await port.flows.holdTriggered(run.id, reason)
        const generation = this.#runOf(goal)?.intake?.holdGeneration ?? 0
        await port.interrupt(goal)
        this.#schedule()
        return generation
      },
      swept: () => this.#syncTimers().catch((error: unknown) => {
        this.#port.log('budget timers could not be updated', { error: String(error) })
      }),
      log: (message, details) => this.#port.log(message, details),
      timers: this.#timers,
    })
    this.#admission = new Admission(this.#store, {
      binding: (arm) => this.#consent.binding(arm.project, arm.id),
      // Closed, paused, or not yet past startup: nothing is admitted, and nothing is released.
      paused: () => this.#closed || this.#prefs.paused || !this.#dispatchReady,
      now: () => port.now(),
      lifecycle: (goal) => port.goals.lifecycle(goal),
      claim: (goal, claim) => port.goals.claim(goal, claim),
      reserve: (snapshot, operation, definition) => 'lead' in definition.opens ? { snapshot } : this.#budgets.reserve(snapshot, operation, definition),
    }, new IntakeEffects({
      goals: port.goals,
      lead: operation => port.lead?.(operation) ?? Promise.resolve({ delivered: false, reason: 'Lead is disabled; this firing waits.' }),
      flows: port.flows,
      evidence: port.evidence,
      gate: async (operation) => {
        if (operation.payload && 'lead' in operation.payload.definition.opens) {
          if (this.#closed || this.#prefs.paused || !this.#dispatchReady) return 'Triggers are paused; this firing waits.'
          let closed: Awaited<ReturnType<MentionTriage['closedFiring']>> | 'read-failed' | undefined
          if (operation.payload.fact.source === 'mention') {
            try { closed = await this.#mentions.closedFiring(operation.key) }
            catch { closed = 'read-failed' }
          }
          try {
            const binding = await this.#consent.binding(operation.project, operation.trigger)
            if (!binding || !consentMatches(operation.payload.binding, binding)) return { reason: 'This trigger changed since it was armed; arm it again.', final: true }
          } catch { return 'The trigger arm could not be read; this firing waits.' }
          if (operation.payload.fact.source === 'mention') {
            if (closed === 'read-failed') return 'The mention decisions could not be read; this firing waits.'
            if (closed === 'protected') return 'This firing waits because a previous stop is unconfirmed.'
            if (closed === 'recorded') return { reason: 'The firing was refused because its mention thread is closed.', final: true }
            if (closed === 'unknown') {
              // A new admission reaches here before its thread is written.
              // Associate outside admission's queue; an evicted legacy key
              // with no proof stays held, never assumed open.
              if (!this.#closedFiringLogs.has(operation.key)) {
                this.#closedFiringLogs.add(operation.key)
                void this.#track(this.#mentions.associateFiring(operation.key).then(() => this.#retryMentionFirings([operation.key]))
                  .catch(error => this.#port.log('a pending mention could not be associated', { error: String(error) }))
                  .finally(() => this.#closedFiringLogs.delete(operation.key)))
              }
              return 'This firing waits for its mention thread to be identified.'
            }
            if (closed === 'unverified') return 'This firing waits for its mention thread to be checked.'
            if (closed === 'unrecorded') {
              // Admission cannot wait for the mention queue: a mention may
              // already be waiting for admission. Keep the firing durable
              // until its decision is saved, then try its gate again.
              if (!this.#closedFiringLogs.has(operation.key)) {
                this.#closedFiringLogs.add(operation.key)
                void this.#track(this.#mentions.recordClosedFiring(operation.key, operation.payload.fact).then(() => this.#retryMentionFirings([operation.key]))
                  .catch(error => this.#port.log('a closed mention firing could not be recorded', { error: String(error) }))
                  .finally(() => this.#closedFiringLogs.delete(operation.key)))
              }
              return 'The mention thread is closed; its refusal waits to be recorded.'
            }
          }
          return null
        }
        const run = port.flows.execution(operation.run)
        if (!run) return 'This firing’s run is missing, so nothing of it was sent.'
        const verdict = this.#budgets.check(run)
        if (!verdict.ok) return verdict.reason
        return this.#seatsNow(operation)
      },
      supersede: (operation) => this.#supersede(operation),
      releaseHeld: () => this.#releaseHeld(),
      ended: (operation) => port.flows.execution(operation.run)?.state === 'stopped' && port.flows.protectedMentionStop?.(operation.run) !== true,
      oneShotHeld: async operation => {
        if (operation.payload && operation.payload.fact.source !== 'mention') return false
        try {
          if (await this.#mentions.closedFiring(operation.key) !== 'protected') return false
          if (!operation.payload || 'lead' in operation.payload.definition.opens) return true
          const run = port.flows.execution(operation.run)
          // A person's later explicit Stop releases ordinary cleanup; a desk,
          // budget or unknown state does not release this one-shot fence.
          return !(run?.state === 'stopped' && run.end?.kind === 'stopped' && run.end.by === 'person' &&
            port.flows.protectedMentionStop?.(operation.run) !== true)
        } catch { return true }
      },
      setAside: async (operation, reason, stop) => {
        // Nothing of it can ever run: its run is stopped, so its released slot and reservation can never be spent under.
        if (port.flows.execution(operation.run)) {
          if (stop) {
            port.flows.interruptChecks?.(operation.goal)
            await port.flows.stopRun(operation.run, reason)
          } else await port.flows.setAsideTriggered(operation.run, reason)
        }
        this.#schedule()
      },
    }), {
      onStep: step => {
        this.#schedule()
        if (step === 'dispatched' || step === 'set-aside') void this.#track(this.#mentions.prunePending()).catch(() => {})
      },
      onFault: (fault) => { void this.#track(this.#faulted(fault)).catch(() => {}) },
    })
    this.#mentions = new MentionTriage({
      home: port.home,
      forge: this.#forge,
      assess: port.mentions?.assess ?? null,
      leadName: () => port.mentions?.leadName?.() ?? 'dex',
      planStop: async ({ goals, firings, comment }) => {
        const keys = new Set(firings), targets = new Set<string>()
        for (const goal of goals) for (const run of port.flows.runs(goal)) {
          if (!run.intake || !keys.has(run.intake.key) || (run.state !== 'running' && run.state !== 'stalled')) continue
          const target = port.flows.freezeMentionRun?.(run.id)
          if (target) targets.add(target)
        }
        const queuedTargets = this.#admission.freezeMentionFirings(firings)
        const leadOnce = port.mentions?.freezeLeadStop?.(firings, comment) ?? null
        return { queuedTargets, runTargets: [...targets], interruptTargets: [], leadRunTargets: leadOnce?.runTargets ?? [], leadPlanTarget: leadOnce?.target ?? null,
          ...(leadOnce ? { leadOnce, releaseUncommitted: () => leadOnce.releaseUncommitted() } : {}) }
      },
      stopOnce: async (_work, why, plan, receipt, stop) => {
        const leadMarked = plan.leadOnce ? await plan.leadOnce.mark(() => receipt({ kind: 'leadPlan', target: plan.leadOnce!.target })) : false
        for (const target of plan.queuedTargets) {
          await this.#admission.cancelMentionFiringOnce(target, 'The mention thread was stopped; its queued firing was dropped.',
            () => receipt({ kind: 'queued', target }))
        }
        for (const target of plan.runTargets) {
          if (!port.flows.markMentionRun) throw new Error('The frozen run cannot be stopped safely.')
          await port.flows.markMentionRun(target, why, stop, () => receipt({ kind: 'run', target }))
        }
        if (leadMarked) for (const target of plan.leadRunTargets) {
          await plan.leadOnce!.markRun(target, why, stop, () => receipt({ kind: 'leadRun', target }))
        }
        if (leadMarked) plan.leadOnce!.requestStop()
        // Turn ownership and Lead/queued effects are not proven by a run mark.
        return { complete: false }
      },
      stop: async ({ goals, firings, comment }, why) => {
        // Serialize with delivery: a firing that already crossed the gate may
        // have opened the Lead's goal, which stopLead checks afterwards.
        const queued = await this.#admission.cancelMentionFirings(firings, 'The mention thread was stopped; its queued firing was dropped.')
        // The trigger's own runs, by the host's stop: checks first, then each intake run still going, then any live turn on
        // the Goal's Seats. Never a run a person started on the Goal, and never another trigger's.
        let own = 0
        for (const goal of goals) {
          port.flows.interruptChecks?.(goal)
          for (const run of port.flows.runs(goal).filter((one) => one.intake && (one.state === 'running' || one.state === 'stalled'))) {
            await port.flows.stopRun(run.id, why)
            own += 1
          }
          await port.interrupt(goal)
        }
        // The Lead's goal, only when a firing of this thread opened it: stopped as the person's Stop stops it.
        const lead = await port.mentions?.stopLead?.({ firings, comment }) ?? { plan: false, runs: 0 }
        this.#schedule()
        return { own, lead: lead.runs, plan: lead.plan, queued }
      },
      activeWork: (goals, firings) => {
        if (goals.some(goal => port.flows.runs(goal).some(run => run.intake && (run.state === 'running' || run.state === 'stalled')))) return true
        const lead = port.mentions?.activeLead?.(firings)
        if (lead !== null && lead !== undefined) return lead
        // A delivered Lead firing without a readable Lead journal is unknown;
        // a still-queued firing has not opened Lead work and may be refused.
        const snapshot = this.#store.read()
        const pending = new Set(snapshot.operations.filter(one => !one.dispatched).map(one => one.key))
        return firings.some(key => {
          if (pending.has(key)) return false
          const run = snapshot.firings[key]?.run
          return !run || !port.flows.execution(run)
        })
      },
      observationWindowMs: MENTION_SWEEP_MS,
      knowsFirings: (project, trigger, keys) => {
        const firings = this.#store.read().firings
        return keys.every(key => firings[key]?.project === project && firings[key]?.trigger === trigger)
      },
      pendingFirings: () => this.#store.read().operations.flatMap(one =>
        !one.dispatched && one.payload && 'lead' in one.payload.definition.opens && one.payload.fact.source === 'mention' ? [one.key] : []),
      closeThread: close => this.#admission.closeMentionThread(close),
      pullRequests: (repository, goals, firings) => port.mentions?.pullRequests?.(repository, goals, firings) ?? Promise.resolve([]),
      workItems: port.mentions?.workItems ?? NO_WORK_ITEMS,
      ask: (arm, decision) => this.#attention.notice(`triage:${arm.project}:${arm.id}`, {
        key: `triage:${decision.id}`, goal: null, trigger: arm.id, kind: 'triage',
        waitingOn: { kind: 'person', label: 'You' },
        sentence: `Trigger ${arm.id} has a request on ${decision.thread.kind === 'pull-request' ? 'pull request' : 'issue'} #${decision.thread.number} that waits for you: ${decision.reason}`,
        action: 'open-trigger',
      }, SKIP_WINDOW_MS),
      changed: (project) => this.#changed(project),
      signal: this.#mentionsAbort.signal,
      now: () => port.now(),
      log: (message, details) => port.log(message, details),
    })
    this.#attention = new AttentionOutbox(port.home, {
      announce: (attention) => port.push({ method: 'trigger/attention', params: { attention } }),
      now: () => port.now(),
      log: (message, details) => port.log(message, details),
    })
  }

  // ------------------------------------------------------------ lifecycle

  /**
   * At start, after the Goals, runs and evidence are back and before any
   * runtime is asked for anything: reads the machine's controls, the
   * journal and the outbox, and finishes every journaled firing to its held
   * round. Releases nothing, reads no source and starts no timer.
   */
  async load(): Promise<void> {
    try {
      this.#prefs = await this.#readPreferences()
      await this.#store.load()
      await this.#attention.load()
      this.#problem = this.#store.problem
      if (this.#problem === null) await this.#admission.recover()
    } catch (error) {
      this.#problem = `Triggers are off on this desk: ${error instanceof Error ? error.message : String(error)}`
      this.#port.log('intake could not recover its journal', { error: this.#problem })
    }
    this.#loaded = true
  }

  /**
   * Once the runtimes are up: held firings are released through their gates,
   * then — unless the machine is paused — sources are watched and budgets
   * swept. Every unresolved wait is announced again by its own id.
   */
  async ready(): Promise<void> {
    if (this.#closed) return
    // Every wait still open is said again first, by its own id: a window sees a held approval's wait at once, not after recovery.
    this.#attention.replay()
    this.#dispatchReady = true
    /* One meter pass before anything is released or resumed. A launch has
       read no allowance and no usage yet, and a Seat whose turn the quit cut
       off was last read before the quit: every gate would read that as
       unknown spend and stall the run before its Seat was handed anything
       (#915). Unknown after a real read still stops it. Only triggers'
       runs wait on this: the host resumes a person's runs beside it. */
    if (this.#problem === null && !this.#prefs.paused) await this.meter().catch(() => {})
    if (this.#problem === null) {
      await this.#admission.recover().catch((error: unknown) => {
        this.#port.log('a trigger firing could not be released', { error: error instanceof Error ? error.message : String(error) })
      })
    }
    if (this.#closed) return
    await this.#startWatching()
    this.#schedule()
  }

  async #startWatching(): Promise<void> {
    if (!this.#closed && !this.#prefs.paused && this.#problem === null) await this.#monitor.start()
    await this.#syncTimers()
  }

  /**
   * The budget sweep and the meter run only while there is something to
   * watch — an arm on this machine, or a trigger Goal whose budget is live.
   * Pending stops and hold interruptions keep the cleanup sweep while disarmed or paused.
   * Closing stops every timer.
   */
  async #syncTimers(): Promise<void> {
    const armed = this.#closed ? 0 : (await this.#consent.armed().catch(() => [])).length
    const enabled = !this.#closed && this.#problem === null
    const budgets = this.#budgets.watchState()
    const wantWork = enabled && !this.#prefs.paused && (armed > 0 || budgets.live.length > 0)
    const wantCleanup = enabled && (budgets.stops.length > 0 || budgets.holds.length > 0)
    if (wantWork || wantCleanup) this.#watch.start()
    else this.#watch.close()
    if (wantWork) {
      if (this.#meterTimer === null) {
        this.#meterTimer = this.#timers.every(() => {
          void this.meter().catch(() => {})
          void this.#track(this.#retryHeld())
        }, METER_MS)
      }
    } else {
      if (this.#meterTimer !== null) {
        this.#timers.clear(this.#meterTimer)
        this.#meterTimer = null
      }
    }
  }

  async #stopWatching(): Promise<void> {
    this.#watch.close()
    if (this.#meterTimer !== null) {
      this.#timers.clear(this.#meterTimer)
      this.#meterTimer = null
    }
    await this.#monitor.pause()
    await this.#syncTimers()
  }

  /**
   * Stops for good: no new admission, no timer, reads in flight abandoned
   * with their cursors kept; resolves once the journal and the outbox have
   * drained. Idempotent.
   */
  async close(): Promise<void> {
    this.#closed = true
    this.#watch.close()
    if (this.#meterTimer !== null) {
      this.#timers.clear(this.#meterTimer)
      this.#meterTimer = null
    }
    await this.#monitor.close()
    this.#mentionsAbort.abort()
    await Promise.allSettled([...this.#work])
    await this.#metering?.catch(() => {})
    await this.#reconciling?.catch(() => {})
    if (this.#store.problem === null) await this.#admission.transact(() => ({ next: null, value: undefined })).catch(() => {})
    await this.#attention.idle()
    await this.#prefsSerial.run(async () => {})
    await this.#deskSerial.run(async () => {})
  }

  #track<T>(work: Promise<T>): Promise<T> {
    this.#work.add(work)
    void work.finally(() => this.#work.delete(work)).catch(() => {})
    return work
  }

  /** Why triggers do nothing on this desk now, or null. */
  get problem(): string | null {
    return this.#loaded ? this.#problem ?? this.#admission.problem : null
  }

  #refuseWhenOff(): void {
    if (this.#closed) throw coded('The desk is closing, so triggers are not changed now.', 'HD_TRIGGER_REFUSED')
    const problem = this.problem
    if (problem !== null) throw coded(problem, 'HD_TRIGGER_REFUSED')
  }

  // ------------------------------------------------------------ admission

  async #offer(arm: ArmedTrigger, fact: TriggerFact, batch?: object): Promise<OfferAnswer> {
    if (this.#closed) throw new Error('The desk is closing.')
    // A comment whose id the desk recorded posting is the desk's own, marker or not: it never fires.
    if ((fact.action === 'commented' || fact.action === 'review-commented' || fact.action === 'mentioned') && fact.desk !== true && await this.#postedHere(fact)) fact = { ...fact, desk: true }
    const answer = await this.#admission.offer(arm, fact, batch ? { binding: () => this.#bindingOnce(batch, arm) } : {})
    this.#changed(arm.project)
    if (answer.outcome === 'fired') await this.#syncTimers()
    if (answer.outcome === 'skipped' && answer.reason !== null) {
      // Recorded in history either way; said once in five minutes per trigger and reason, never a storm.
      await this.#attention.notice(`skip:${arm.project}:${arm.id}`, {
        key: `skip:${arm.project}:${arm.id}:${hash(answer.reason).slice(0, 16)}`,
        goal: null, trigger: arm.id, kind: 'skipped',
        waitingOn: { kind: 'person', label: 'You' },
        sentence: answer.reason === SKIP_CHANGED ? `Trigger ${arm.id} stopped firing: ${answer.reason}` : `Trigger ${arm.id} skipped a ${sourceWords(fact.source)}: ${answer.reason}`,
        action: 'open-trigger',
      }, SKIP_WINDOW_MS)
    }
    this.#schedule()
    return answer
  }

  /**
   * A comment offered to a mention arm: triaged, joined to its thread, or
   * nothing for this trigger. What it admits goes through the trigger's own
   * admission, exactly as any other firing.
   */
  async #judge(arm: ArmedTrigger, fact: TriggerFact, batch?: object, route?: import('./forge.js').MentionSubscriber): Promise<void> {
    if (this.#closed) throw new Error('The desk is closing.')
    if (this.#prefs.paused) throw new Error(PAUSED)
    if (fact.desk !== true && await this.#postedHere(fact)) fact = { ...fact, desk: true }
    if (route) fact = { ...fact, trigger: null }
    await this.#mentions.judge(arm, fact, (one, admitted) => this.#offer(one, admitted, batch), route)
  }

  /**
   * The desk's recorded comment ids. Fails closed: a file that is missing is
   * none yet; one that cannot be read or does not parse whole is kept as it
   * is — never overwritten — and read as empty (the marker still guards every
   * post) until a person looks, with the reason logged once.
   */
  async #readDeskPosts(): Promise<Map<string, string[]>> {
    if (this.#deskPosts) return this.#deskPosts
    const posts = new Map<string, string[]>()
    let text: string | null = null
    try {
      text = await readFile(join(this.#port.home, DESK_POSTS_FILE), 'utf8')
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') this.#deskPostsUnreadable = 'it could not be read'
    }
    if (text !== null) {
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = null
      }
      if (isMap(parsed) && parsed['version'] === 1 && isMap(parsed['comments'])) {
        // Whatever reads is kept; an entry that does not is dropped from memory, never from the file on its own.
        for (const [repository, ids] of Object.entries(parsed['comments'])) {
          if (REPO.test(repository) && Array.isArray(ids)) posts.set(repository, ids.filter((one): one is string => typeof one === 'string' && /^(?:review:|review-comment:)?[1-9][0-9]{0,18}$/.test(one)).slice(-DESK_POSTS_LIMIT))
        }
      } else {
        this.#deskPostsUnreadable = 'it is not a record this desk wrote'
      }
    }
    if (this.#deskPostsUnreadable) this.#port.log('the desk’s record of its own forge comments is kept as it is and not written', { reason: this.#deskPostsUnreadable })
    this.#deskPosts = posts
    return posts
  }

  async #postedHere(fact: TriggerFact): Promise<boolean> {
    const match = postId(fact.url ?? '')
    if (!match || match.repository !== fact.repository) return false
    return (await this.#readDeskPosts()).get(match.repository)?.includes(match.id) ?? false
  }

  /**
   * The desk posted a comment or PR review to the forge: its id is recorded, and kept across a restart, so the
   * comment never fires a trigger even if its marker were lost. Reads and
   * writes one small file; a desk with no trigger still records, for the
   * trigger armed tomorrow over the same issue.
   */
  deskPosted(reference: ForgeReference): Promise<void> {
    const match = reference.kind === 'comment' || reference.kind === 'review' ? postId(reference.url) : null
    if (!match || match.repository !== reference.repo) return Promise.resolve()
    return this.#deskSerial.run(async () => {
      const posts = await this.#readDeskPosts()
      // A record this desk cannot read is never overwritten with one id: kept for a person, and the marker guards meanwhile.
      if (this.#deskPostsUnreadable) return
      const ids = posts.get(match.repository) ?? []
      if (ids.includes(match.id)) return
      posts.set(match.repository, [...ids, match.id].slice(-DESK_POSTS_LIMIT))
      await atomicJson(join(this.#port.home, DESK_POSTS_FILE), { version: 1, comments: Object.fromEntries(posts) })
    })
  }

  /**
   * The arm as it reads now, read once per source read: a backlog of facts
   * asks who is signed in and which repository once, not once each. A read
   * that failed fails every offer of that batch the same way — no answer.
   */
  #bindingOnce(batch: object, arm: ArmedTrigger): Promise<ArmBinding | null> {
    let reads = this.#batches.get(batch)
    if (!reads) this.#batches.set(batch, (reads = new Map()))
    const key = JSON.stringify([arm.project, arm.id])
    let read = reads.get(key)
    if (!read) reads.set(key, (read = this.#consent.binding(arm.project, arm.id)))
    return read
  }

  /**
   * A firing whose effects failed is named, never silent: while it is tried
   * again its project's new events wait, and the wait is on the desk; once
   * set aside it is the person's, until they arm or disarm that trigger.
   * Other projects are untouched either way.
   */
  async #faulted(fault: Parameters<NonNullable<AdmissionOptions['onFault']>>[0]): Promise<void> {
    if ('cleared' in fault) {
      await this.#attention.sync(`fault:${fault.project}`, [])
      this.#changed(fault.project)
      return
    }
    const wait: AttentionInput = {
      key: `fault:${fault.project}:${fault.key}:${fault.final ? 'aside' : 'retry'}`,
      goal: null, trigger: fault.trigger, kind: 'source',
      waitingOn: fault.final ? { kind: 'person', label: 'You' } : { kind: 'service', label: 'This desk' },
      sentence: `Trigger ${fault.trigger}: ${fault.reason}`, action: 'open-trigger',
    }
    await this.#attention.sync(`fault:${fault.project}`, fault.final ? [] : [wait])
    /* Set aside: the person's. When its Goal exists the Goal names it — its
       firing's tombstone carries why, until the Goal is wrapped; when none
       was made, the trigger does, until they arm or disarm it again. */
    const lifecycle = this.#port.goals.lifecycle(fault.goal)
    if (fault.final && (lifecycle === 'missing' || lifecycle === 'wrapped')) {
      await this.#attention.sync(`aside:${fault.project}:${fault.trigger}:${fault.key}`, [wait])
    }
    this.#changed(fault.project)
    this.#schedule()
  }

  /** A new head reached an open Goal: its old work stops, through the host's own interrupt. */
  async #supersede(operation: IntakeOperation): Promise<void> {
    const run = this.#port.flows.execution(operation.run)
    if (!run?.intake) return
    const next = operation.mode === 'again' ? 'round' : 'person'
    if (!await this.#port.flows.supersedeTriggered(operation.run, AGAIN_MISSING, next, operation.key)) return
    // New-head interruption is best effort; only budget cleanup requires a durable retry.
    await this.#port.interrupt(operation.goal).catch((error: unknown) => {
      this.#port.log('superseded Goal turns could not be interrupted', { goal: operation.goal, error: String(error) })
    })
  }

  /**
   * Whether this firing's Seats can be taken now — the availability an arm
   * never binds, read again at dispatch (plan decision 4). A runtime that is
   * down or signed out holds the firing with a named wait, never stalls or
   * consumes it; the next pass releases it once a seat can be taken.
   */
  async #seatsNow(operation: IntakeOperation): Promise<string | { readonly reason: string; readonly final: true } | null> {
    const payload = operation.payload
    if (!payload) return null
    let closure: TriggerClosure
    try {
      closure = await this.#closures.freeze(operation.project, payload.definition)
    } catch (error) {
      return `Its Seats could not be read now (${error instanceof Error ? error.message : String(error)}), so nothing was sent. It starts on its own once they can.`
    }
    if (closure.availability.length === 0) return null
    const seat = closure.preview?.seats.find((one) => one.plan.blocked === null && one.plan.winner === null)
    const who = seat ? `“${seat.agent}”` : 'its Agent'
    /* Every candidate passed over for a reason that does not lift on its own
       — this Mac refuses an unattended seat whose ceiling is only asked, or
       the runtime is one nothing here can run — is not a wait: nothing will
       ever let it go, so it is the person's now, with the change it needs,
       and its slot and reservation are given back. */
    const reasons = seat?.plan.candidates.map((one) => one.reason?.kind ?? null) ?? []
    if (reasons.length > 0 && reasons.every((kind) => kind === 'unheld' || kind === 'unknownRuntime')) {
      const fix = reasons.includes('unheld')
        ? 'This Mac refuses an unattended Seat whose ceiling can only be asked; choose to seat it in Permissions › Ceilings, or prefer a runtime that holds it, then arm the trigger again.'
        : 'None of the runtimes it prefers can run here; change the Agent’s seats, then arm the trigger again.'
      return { reason: `No seat can ever be opened for ${who} as things stand, so this firing was set aside. ${fix}`, final: true }
    }
    return `No seat can be opened for ${who} right now, so this firing waits. It starts on its own once one can.`
  }

  /** The runs a pause or the cap holds now, and whether any firing is still waiting for its release. */
  #heldRuns(): readonly FlowExecution[] {
    return this.#budgets.live().map((goal) => this.#runOf(goal))
      .filter((run): run is FlowExecution => run !== null && run.state === 'running' && (run.intake?.heldFor ?? null) !== null)
  }

  /**
   * Lets go of every run a pause or the cap held whose gate now allows it,
   * unless a firing of its own is still pending — that firing's release lets
   * it go. Inside admission's queue (`Admission.recover`), which is to the
   * run queue's left.
   */
  async #releaseHeld(): Promise<void> {
    if (this.#closed || !this.#dispatchReady) return
    const pending = new Set(this.#store.read().operations.map((one) => one.goal))
    for (const run of this.#heldRuns()) {
      if (pending.has(run.goal) || !this.#budgets.check(run).ok) continue
      await this.#port.flows.resumeTriggered(run.id)
    }
  }

  /** After a pause or the cap lifted: every live trigger Goal's postings that waited are driven again, outside admission's queue. */
  async #republish(): Promise<void> {
    for (const goal of this.#budgets.live()) {
      if (this.#closed) return
      await this.#port.republish?.(goal).catch((error: unknown) => {
        this.#port.log('a trigger Goal’s held postings could not be sent', { goal, error: error instanceof Error ? error.message : String(error) })
      })
    }
  }

  /**
   * The intake gate by Goal, for a dispatch outside a run's own queue — a
   * closed round's review, a finding's post. Ok for a Goal no trigger opened.
   */
  async beforeDispatch(goal: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string; readonly detail: string }> {
    if (this.#port.goals.origin(goal)?.kind !== 'trigger') return { ok: true }
    if (this.#closed) return { ok: false, reason: 'needs a person', detail: 'The desk is closing, so nothing more is sent.' }
    return this.#budgets.beforeDispatch(goal)
  }

  /**
   * Firings applied and not yet let go — waiting on a seat, a pause or the
   * cap — and runs a pause or the cap held are offered their release again:
   * what a pass of the timers does, so a runtime coming back or a raised cap
   * needs nobody to press anything.
   */
  async #retryHeld(): Promise<void> {
    if (this.#closed || this.#prefs.paused || !this.#dispatchReady || this.#problem !== null) return
    let waiting: boolean
    try {
      waiting = this.#store.read().operations.length > 0 || this.#heldRuns().length > 0
    } catch {
      return
    }
    if (!waiting) return
    await this.#admission.recover().catch((error: unknown) => {
      this.#port.log('a held trigger firing could not be released', { error: error instanceof Error ? error.message : String(error) })
    })
  }

  /** A mention observation only releases its own applied firings; it does not spend another fault retry. */
  async #retryMentionFirings(keys?: readonly string[]): Promise<void> {
    if (this.#closed || this.#prefs.paused || !this.#dispatchReady || this.#problem !== null) return
    let selected = keys
    if (!selected) {
      try {
        selected = this.#store.read().operations.flatMap(one =>
          !one.dispatched && one.payload && 'lead' in one.payload.definition.opens && one.payload.fact.source === 'mention' ? [one.key] : [])
      } catch { return }
    }
    if (selected.length === 0) return
    await this.#admission.releaseMentionFirings(selected).catch((error: unknown) => {
      this.#port.log('a held mention firing could not be released', { error: error instanceof Error ? error.message : String(error) })
    })
  }

  /** What a trigger would run, frozen from the same reads its arm consented to: a run's start re-reads it. */
  freeze(root: string, definition: TriggerDefinition): Promise<TriggerClosure> {
    return this.#closures.freeze(root, definition)
  }

  /** The gate every dispatch of a trigger's run passes: its budget, read from the journal alone. */
  gate(run: FlowExecution): BudgetVerdict {
    if (this.#closed) return { ok: false, reason: 'The desk is closing, so nothing more is sent.' }
    return this.#budgets.check(run)
  }

  /** Whether a firing is being recorded into this Goal now — or the sentence of why it waits: a wrap waits for it. */
  held(goal: string): boolean | string {
    return this.#admission.held(goal)
  }

  #runOf(goal: string): FlowExecution | null {
    return this.#port.flows.runs(goal).find((run) => run.intake) ?? null
  }

  #changed(project: string): void {
    let revision = 0
    try {
      revision = this.#store.read().revision
    } catch { /* an unreadable journal still invalidates */ }
    this.#port.push({ method: 'trigger/changed', params: { project, revision } })
  }

  // --------------------------------------------------------------- arming

  /** A project's triggers as this machine stands on each. Reads only; lists an arm gone bad as a wait. */
  async list(root: string): Promise<TriggerProjectView> {
    const view = await this.#consent.list(root)
    const triggers = view.triggers.map((one) => this.#decorate(view.project, one))
    for (const trigger of triggers) await this.#armWait(view.project, trigger)
    const project = await this.#project(root)
    const currentMentionIds = triggers.filter(one => one.definition?.on.kind === 'mention').map(one => one.id)
    return { ...view, triggers, ...await this.#mentions.retainedStops(project, currentMentionIds) }
  }

  /**
   * The arming review, naming the seats a plan pays for: the dollar limit cannot be promised for those. Weighing the
   * seats has just read every allowance, so this asks nobody again.
   */
  async preview(root: string, id: string): Promise<TriggerArmPreview> {
    const preview = await this.#consent.preview(root, id)
    const taken = (preview.flow?.seats ?? []).flatMap((seat) => seat.plan.winner === null ? [] : [seat.plan.candidates[seat.plan.winner]!])
    if (taken.length === 0) return preview
    const billed = taken.filter((one) => this.#port.plan(one.seat.runtime) !== 'none')
    return billed.length === 0 ? preview
      : { ...preview, planBilled: { names: [...new Set(billed.map((one) => one.runtimeName))], every: billed.length === taken.length } }
  }

  async arm(root: string, id: string, token: string): Promise<TriggerView> {
    this.#refuseWhenOff()
    const armed = await this.#consent.arm(root, id, token)
    // A new arm observes: acting is a person's choice for the declaration they just read, never carried over.
    await this.#mentions.reset(await this.#project(root), id)
    await this.#monitor.refresh()
    await this.#syncTimers()
    const project = await this.#project(root)
    // A firing set aside for the person was theirs until they acted on its trigger: arming it again is that act.
    await this.#attention.resolveScopes(`aside:${project}:${id}:`)
    const view = this.#decorate(project, armed)
    await this.#armWait(project, view)
    this.#changed(project)
    return view
  }

  async disarm(root: string, id: string): Promise<TriggerView> {
    if (this.#closed) throw coded('The desk is closing, so triggers are not changed now.', 'HD_TRIGGER_REFUSED')
    const off = await this.#consent.disarm(root, id)
    await this.#mentions.reset(await this.#project(root), id)
    await this.#monitor.refresh()
    await this.#syncTimers()
    const project = await this.#project(root)
    await this.#attention.resolveScopes(`aside:${project}:${id}:`)
    const view = this.#decorate(project, off)
    await this.#armWait(project, view)
    this.#changed(project)
    return view
  }

  /**
   * A person resumes a trigger's source that stopped at a gap: it is read
   * again from now, and what changed in the gap is skipped, never replayed.
   * Refused for a trigger that is not armed here, or a source not at a gap.
   */
  async rebaseline(root: string, id: string): Promise<TriggerView> {
    this.#refuseWhenOff()
    const project = await this.#project(root)
    const arm = (await this.#consent.armed()).find((one) => one.project === project && one.id === id)
    if (!arm) throw coded('This trigger is not armed on this machine, so there is nothing to watch from now.', 'HD_TRIGGER_REFUSED')
    const kind = arm.definition.on.kind
    if (this.#monitor.status(project, kind)?.state !== 'gap') {
      throw coded('Its source is not stopped at a gap, so it keeps reading from where it was.', 'HD_TRIGGER_REFUSED')
    }
    await this.#monitor.rebaseline(project, kind)
    this.#changed(project)
    const view = (await this.list(root)).triggers.find((one) => one.id === id)
    if (!view) throw coded(`There is no committed trigger called "${id}".`, 'HD_TRIGGER_REFUSED')
    return view
  }

  /** The canonical project a root a person opened belongs to: what arms and firings are keyed by. */
  async #project(root: string): Promise<string> {
    return projectOf(await this.#port.confine(root))
  }

  /** An arm that was on and no longer stands is a wait on the person; one off, or armed and standing, is none. */
  async #armWait(project: string, view: TriggerView): Promise<void> {
    const bad = view.state === 'changed' || view.state === 'refused'
    await this.#attention.sync(`arm:${project}:${view.id}`, bad && view.reason ? [{
      key: `arm:${project}:${view.id}:${hash(view.reason).slice(0, 16)}`,
      goal: null, trigger: view.id, kind: 'source', waitingOn: { kind: 'person', label: 'You' },
      sentence: `Trigger ${view.id} stopped: ${view.reason}`, action: 'open-trigger',
    }] : [])
  }

  #decorate(project: string, view: TriggerView): TriggerView {
    let snapshot
    try {
      snapshot = this.#store.read()
    } catch {
      return view
    }
    const mine = Object.entries(snapshot.firings)
      .filter(([, firing]) => firing.project === project && firing.trigger === view.id)
      .sort((a, b) => b[1].at - a[1].at || a[0].localeCompare(b[0]))
    const latest = mine[0]
    const openGoals = new Set(Object.values(snapshot.groups)
      .filter((group) => group.project === project && group.trigger === view.id && group.open && this.#port.goals.lifecycle(group.goal) !== 'wrapped' && this.#port.goals.lifecycle(group.goal) !== 'missing')
      .map((group) => group.goal)).size
    const paused = view.state === 'armed' && this.#prefs.paused
    // A firing of this project that has not landed holds its new events: said on every armed trigger it holds.
    const fault = view.state === 'armed' && !paused ? this.#admission.fault(project) : null
    const source = view.armed && view.definition ? this.#monitor.status(project, view.definition.on.kind) : null
    return {
      ...view,
      ...(paused ? { state: 'paused' as const, reason: 'Triggers are paused on this machine.', fix: 'Resume triggers in Settings.' } : {}),
      ...(fault ? { reason: fault, fix: null } : {}),
      source,
      last: latest ? this.#row(latest[0], latest[1], view.definition?.on.kind ?? null, snapshot.operations) : null,
      openGoals,
    }
  }

  // -------------------------------------------------------------- history

  #row(key: string, firing: IntakeFiring, fallback: TriggerSource | null, operations: readonly IntakeOperation[]): TriggerFiring {
    const pending = operations.find((one) => one.key === key && !one.dispatched)
    const run = firing.run ? this.#port.flows.execution(firing.run) : null
    const round = run?.rounds.find((one) => one.cause === `cause:intake:${key}`)?.n ?? (firing.mode === 'start' && run?.rounds[0] ? run.rounds[0].n : null)
    const outcome: TriggerFiring['outcome'] = firing.outcome === 'skipped' ? 'skipped' : firing.setAside ? 'set-aside' : pending ? 'pending' : firing.mode === 'record' ? 'recorded' : 'fired'
    // A Goal that was never made — its firing set aside before — is never linked.
    const made = firing.goal !== null && this.#port.goals.lifecycle(firing.goal) !== 'missing'
    return {
      id: key, trigger: firing.trigger, source: firing.source ?? fallback ?? 'pull-request', subject: firing.subject ?? '',
      at: firing.at, outcome,
      reason: firing.outcome === 'skipped' ? firing.reason : pending?.attention ?? firing.attention ?? firing.reason,
      goal: made ? firing.goal : null, run: made ? firing.run ?? null : null, round: made ? round : null, head: firing.head ?? null,
    }
  }

  /** One trigger's firings, newest first, at most fifty a page; a cursor answers only for the trigger it came from. */
  async history(root: string, id: string, cursor?: string): Promise<TriggerHistoryPage> {
    const project = await this.#project(root)
    const snapshot = this.#store.read()
    let after: { at: number; key: string } | null = null
    if (cursor !== undefined) {
      let parsed: unknown
      try {
        parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
      } catch {
        parsed = null
      }
      if (!Array.isArray(parsed) || parsed.length !== 4 || parsed[0] !== hash(project).slice(0, 16) || parsed[1] !== id ||
        !Number.isSafeInteger(parsed[2]) || typeof parsed[3] !== 'string') {
        throw coded('This history page belongs to another trigger. Open the trigger again.', 'HD_TRIGGER_REFUSED')
      }
      after = { at: parsed[2] as number, key: parsed[3] as string }
    }
    const source = (await this.#consent.armed()).find((arm) => arm.project === project && arm.id === id)?.definition.on.kind ?? null
    const rows = Object.entries(snapshot.firings)
      .filter(([, firing]) => firing.project === project && firing.trigger === id)
      .sort((a, b) => b[1].at - a[1].at || a[0].localeCompare(b[0]))
      .filter(([key, firing]) => after === null || firing.at < after.at || (firing.at === after.at && key.localeCompare(after.key) > 0))
    const page = rows.slice(0, TRIGGER_HISTORY_PAGE)
    const last = page.at(-1)
    return {
      items: page.map(([key, firing]) => this.#row(key, firing, source, snapshot.operations)),
      next: rows.length > TRIGGER_HISTORY_PAGE && last ? cursorOf(project, id, last[1].at, last[0]) : null,
    }
  }

  // ---------------------------------------------------------- preferences

  async #readPreferences(): Promise<Preferences> {
    try {
      const raw = await readHomeFile(join(this.#port.home, PREFERENCES_FILE))
      return raw === undefined ? DEFAULT_PREFERENCES : parsePreferences(raw)
    } catch (error) {
      // Fail closed: a controls file nobody can read pauses triggers rather than guessing a cap. It stays where it is
      // until the person saves these again, so a restart does not take it for a new desk and start them.
      this.#pausedWhy = error instanceof HomeFileReadError ? error.message
        : `${PREFERENCES_FILE} is damaged. Set the pause and the daily cap again in Settings to go on; the damaged file is kept.`
      this.#port.log('the pause and daily cap for triggers could not be read, so triggers are paused', { error: error instanceof HomeFileReadError ? error.message : 'damaged' })
      return { revision: 0, paused: true, dailyUsd: 0 }
    }
  }

  async preferences(): Promise<TriggerPreferences> {
    const now = this.#port.now()
    let charged: number | null = 0
    let reserved = 0
    let day = utcDay(now)
    try {
      const snapshot = this.#store.read()
      day = utcDay(Math.max(now, snapshot.clock))
      charged = (snapshot.days[day] ?? 0) / 1_000_000
      reserved = Object.values(snapshot.budgets).reduce((sum, one) => sum + (one.settled ? 0 : one.reservedMicros), 0) / 1_000_000
    } catch {
      charged = null
    }
    return { revision: this.#prefs.revision, paused: this.#prefs.paused, dailyUsd: this.#prefs.dailyUsd, day, chargedUsd: charged, reservedUsd: reserved }
  }

  /**
   * A person's pause and daily cap, compared on the revision they read and
   * saved before anything acts on them. Pausing stops watching and holds
   * every live trigger run — its turns and checks interrupted, its work
   * kept, nothing recorded as a stop; resuming watches again and continues
   * what the pause held, replaying no uncertain effect. A cap lowered below
   * what is committed holds work the same way, and raising it continues it.
   */
  async setPreferences(revision: number, paused: boolean, dailyUsd: number): Promise<TriggerPreferences> {
    if (this.#closed) throw coded('The desk is closing, so triggers are not changed now.', 'HD_TRIGGER_REFUSED')
    if (!Number.isFinite(dailyUsd) || dailyUsd < 0 || dailyUsd > TRIGGER_DAILY_USD_MAX) {
      throw coded(`Set a daily cap from $0 to $${TRIGGER_DAILY_USD_MAX}.`, 'HD_TRIGGER_REFUSED')
    }
    const before = await this.#prefsSerial.run(async () => {
      if (revision !== this.#prefs.revision) throw coded('These trigger settings changed. Read them again before saving.', 'HD_TRIGGER_STALE')
      const file = join(this.#port.home, PREFERENCES_FILE), saved = await readSavedFile(file, parsePreferences)
      if (saved && saved.revision !== this.#prefs.revision) {
        // The file could not be read before and can be now: what it holds is shown before it is changed.
        this.#prefs = saved
        throw coded('These trigger settings changed. Read them again before saving.', 'HD_TRIGGER_STALE')
      }
      const was = this.#prefs
      const next: Preferences = { revision: Math.max(was.revision + 1, this.#port.now()), paused, dailyUsd }
      await atomicJson(await savedAt(file), { version: 1, ...next })
      this.#prefs = next
      return was
    })
    // Preferences are already durable. Cleanup retries on its timer and must not
    // hide the saved state or hold back recovery and postings on other Goals.
    const sweep = () => this.#watch.tick().catch((error: unknown) => {
      this.#port.log('budget cleanup will be retried after trigger preferences changed', { error: String(error) })
    })
    if (paused && !before.paused) {
      await this.#stopWatching()
      // Every live run is held now, its turns and checks interrupted — never left dispatching while paused, never stopped for good.
      await sweep()
    } else if (!paused && before.paused) {
      // What the pause held continues, and what waited to be released is let go; then watching resumes.
      try {
        if (this.#problem === null && this.#dispatchReady) {
          await sweep()
          await this.#admission.recover().catch(() => {})
          await this.#republish()
        }
      } finally {
        await this.#startWatching()
      }
    } else if (!paused && dailyUsd !== before.dailyUsd) {
      // Lowered: work past it holds. Raised: what it held continues.
      await sweep()
      if (this.#problem === null && this.#dispatchReady) {
        await this.#admission.recover().catch(() => {})
        await this.#republish()
      }
    }
    this.#port.push({ method: 'trigger/changed', params: { project: '', revision: this.#prefs.revision } })
    this.#schedule()
    return this.preferences()
  }

  // ------------------------------------------------------------- mentions

  async #mentionArm(root: string, id: string): Promise<{ readonly project: string; readonly arm: ArmedTrigger | null }> {
    const project = await this.#project(root)
    const arm = (await this.#consent.armed()).find((one) => one.project === project && one.id === id) ?? null
    return { project, arm }
  }

  /** A mention trigger's decisions, newest first, its mode on this machine, and its threads of work. */
  async decisions(root: string, id: string): Promise<TriggerDecisionsPage> {
    const { project, arm } = await this.#mentionArm(root, id)
    return this.#mentions.page(project, id, arm?.definition.on.kind === 'mention' ? arm : null)
  }

  /** Read stored stop attention without reading trigger declarations or the forge. */
  async unconfirmedStops(root: string) {
    return this.#mentions.retainedStops(await this.#project(root), [])
  }

  /** Switches an armed mention trigger between observing and acting, on this machine, for this arm only. */
  async setMode(root: string, id: string, mode: TriggerMode): Promise<TriggerDecisionsPage> {
    this.#refuseWhenOff()
    const { project, arm } = await this.#mentionArm(root, id)
    if (!arm || arm.definition.on.kind !== 'mention') throw coded('Only an armed mention trigger has a mode on this machine.', 'HD_TRIGGER_REFUSED')
    await this.#mentions.setMode(arm, mode)
    return this.#mentions.page(project, id, arm)
  }

  /** Judges one recorded decision again on the comment as the forge holds it now. */
  async reevaluate(root: string, id: string, decision: string): Promise<TriggerDecision> {
    this.#refuseWhenOff()
    const { arm } = await this.#mentionArm(root, id)
    if (!arm || arm.definition.on.kind !== 'mention') throw coded('Arm this mention trigger to evaluate its requests again.', 'HD_TRIGGER_REFUSED')
    return this.#mentions.reevaluate(arm, decision, (one, fact) => this.#offer(one, fact))
  }

  /** Acknowledges uncertainty for this project and trigger; it never repeats the stop. */
  async reviewUnconfirmedStop(root: string, id: string, stop: string) {
    if (this.#closed) throw coded('The desk is closing, so triggers are not changed now.', 'HD_TRIGGER_REFUSED')
    const project = await this.#project(root)
    return this.#mentions.reviewStop(project, id, stop)
  }

  /** Every mention decision on this desk, newest first, for the phone: read only. */
  triage(limit: number): Promise<readonly PhoneTriageRow[]> {
    return this.#mentions.phone(limit)
  }

  triageStops(limit: number) {
    return this.#mentions.phoneStops(limit)
  }

  /** The armed mention triggers, for the phone's Mentions page: where each watches, its mode here, and who may ask. */
  async triageTriggers(): Promise<readonly PhoneTriageTrigger[]> {
    if (this.#closed) return []
    const arms = (await this.#consent.armed().catch(() => [] as readonly ArmedTrigger[]))
      .filter((arm) => arm.definition.on.kind === 'mention')
      .sort((a, b) => basename(a.project).localeCompare(basename(b.project)) || a.id.localeCompare(b.id))
      .slice(0, PHONE_TRIAGE_TRIGGERS_MAX)
    return Promise.all(arms.map(async (arm) => ({
      id: arm.id, project: basename(arm.project),
      ...(arm.binding.repository ? { repository: arm.binding.repository } : {}),
      mode: await this.#mentions.mode(arm),
      ...(arm.definition.from ? { from: arm.definition.from } : {}),
      people: [...(arm.definition.people ?? [])], bots: [...(arm.definition.bots ?? [])],
    })))
  }

  // ---------------------------------------------------------------- Goals

  /** A trigger Goal's origin, budget and named waits; null for every other Goal. */
  async goal(goal: string): Promise<TriggerGoalStatus | null> {
    const origin = this.#port.goals.origin(goal)
    if (origin?.kind !== 'trigger') return null
    let snapshot
    try {
      snapshot = this.#store.read()
    } catch {
      return null
    }
    const firing = snapshot.firings[origin.event]
    const source: TriggerSource = firing?.source ?? 'schedule'
    const subject = firing?.subject && SUBJECT.test(firing.subject) ? firing.subject : null
    // A mention's work is labelled by the thread it started on.
    const kind = source === 'mention' ? this.#mentions.originOf(goal)?.kind ?? 'issue' : source
    const label = kind === 'pull-request' && subject ? `from PR #${subject}` : kind === 'issue' && subject ? `from issue #${subject}` : 'from a schedule'
    const repository = firing?.repository && REPO.test(firing.repository) ? firing.repository : null
    const url = repository && subject && kind !== 'schedule'
      ? `https://github.com/${repository}/${kind === 'pull-request' ? 'pull' : 'issues'}/${subject}`
      : null
    return {
      goal, trigger: origin.trigger, source, label, url,
      budget: this.#budgets.state(goal),
      waits: this.#attention.list({ goal, open: true }),
    }
  }

  /**
   * A trigger Goal's Seat opened: its meter starts, at zero for the session
   * the desk opened for it. A turn the Seat began before its meter existed —
   * its brief, handed over while it was being seated — is recorded right
   * after, with a usage read, never lost.
   */
  seated(record: SeatRecord, delegation: 'none' | 'some' | 'unknown'): void {
    const goal = record.board
    if (!goal || this.#closed || !this.#hasBudget(goal)) return
    void this.#track((async () => {
      await this.#budgets.seated(goal, {
        seat: record.id, runtime: record.session.runtime, sessionId: record.session.sessionId, project: record.checkout.project,
        openedAt: record.openedAt, fresh: true, delegation,
      })
      const early = this.#early.get(record.id)
      this.#early.delete(record.id)
      if (early) await this.#meterGoal(goal, { seat: record.id, ...early })
    })()).catch((error: unknown) => this.#port.log('a trigger Seat’s meter could not start', { error: String(error) }))
  }

  /**
   * Consult conversations a trigger Goal's Seats opened with `ask_agent`, as
   * Seat-shaped windows keyed `${seat}/ask/${n}`: the one way their usage is
   * attributed to the Goal — counted against the caller's run — while they
   * are never Seats anywhere else. Kept until the Goal's next read after they
   * close, so a sample read late still lands.
   */
  readonly #consults = new Map<string, SeatRecord[]>()

  /**
   * A Seat of a trigger Goal asked another agent: the consult's meter opens
   * at zero, keyed `${caller}/ask/${n}`, on the caller's Goal. Awaited, so the
   * meter exists before the consult's one turn starts.
   */
  async consulted(caller: SeatRecord, consult: { readonly n: number; readonly runtime: string; readonly sessionId: string; readonly openedAt: number }): Promise<string | null> {
    const goal = caller.board
    if (!goal || this.#closed || !this.#hasBudget(goal)) return null
    const id = `${caller.id}/ask/${consult.n}`
    const window: SeatRecord = {
      ...caller, id, session: { runtime: consult.runtime, sessionId: consult.sessionId },
      openedAt: consult.openedAt, closed: null, restored: null,
    }
    this.#consults.set(goal, [...(this.#consults.get(goal) ?? []).filter((one) => one.id !== id), window])
    await this.#budgets.seated(goal, {
      seat: id, runtime: consult.runtime, sessionId: consult.sessionId, project: caller.checkout.project,
      openedAt: consult.openedAt, fresh: true, delegation: 'none',
    })
    return id
  }

  /** A consult's one turn is about to be sent: its start is on the meter first, so a working consult never reads as idle. */
  async consultStarted(goal: string, id: string, started: number): Promise<void> {
    if (this.#closed || !this.#consults.get(goal)?.some((one) => one.id === id)) return
    await this.#meterGoal(goal, { seat: id, started })
  }

  /**
   * A consult's one turn ended: metered with a usage read made after it,
   * and with `final` — its usage as the live conversation reported it,
   * captured and priced before it is discarded, since an ephemeral consult
   * leaves nothing on disk to read later; or `unsent` when the question
   * never went. A consult nothing counted is unknown, never zero: the
   * Goal's next dispatch and ask are refused, and its window stays on the
   * Goal so the first valid reading of it reconciles the meter
   * (`settleConsult`). A known one's window is dropped after this read.
   */
  async consultEnded(goal: string, id: string, ended: number, final: UsageSample | null | 'unsent'): Promise<void> {
    const windows = this.#consults.get(goal)
    const window = windows?.find((one) => one.id === id)
    if (!windows || !window || this.#closed) return
    this.#consults.set(goal, windows.map((one) => one.id === id ? { ...one, closed: { at: ended, why: 'answered' } } : one))
    await this.#meterGoal(goal, final === 'unsent' ? undefined : { seat: id, ended }, [{ seat: id, final }])
  }

  /**
   * The consult windows a Goal's read attributes by: the live ones, and
   * those the Seat book recorded whose meter is still open — a consult a
   * restart interrupted, or one whose spend waits for a reading. An
   * interrupted consult (its turn begun, never closed) is closed now, with
   * no final reading.
   */
  #consultWindows(goal: string, budget: { readonly meters: Readonly<Record<string, SessionMeter>> }): {
    readonly windows: readonly SeatRecord[]
    readonly interrupted: readonly string[]
  } {
    const live = this.#consults.get(goal) ?? []
    const held = new Set(live.map((one) => one.id))
    const recorded = (this.#port.consultWindows?.() ?? []).filter((one) => one.board === goal && !held.has(one.id) && budget.meters[one.id])
    const interrupted = recorded.filter((one) => {
      const meter = budget.meters[one.id]!
      return meter.turnStartedAt !== null && (meter.turnEndedAt === null || meter.turnStartedAt > meter.turnEndedAt)
    }).map((one) => one.id)
    const waiting = recorded.filter((one) => interrupted.includes(one.id) || budget.meters[one.id]!.unknown === CONSULT_USAGE_UNKNOWN)
    // A consult's conversation is that consult's alone, before and after its turn: a reading taken
    // after it closed — the one that can prove its final figure — is still its own.
    return { windows: [...live, ...waiting].map((one) => ({ ...one, closed: null })), interrupted }
  }

  /**
   * Closed consult windows whose meter is now known are let go; a wrapped
   * Goal still holding its reservation settles once its spend is known —
   * wrapped as this desk saw it, or as the Goal itself says after a restart.
   * Settling is tried at every read, so no reading that repairs the spend is
   * one the reservation can miss.
   */
  async #afterConsultRead(goal: string): Promise<void> {
    const meters = this.#store.read().budgets[goal]?.meters ?? {}
    const left = (this.#consults.get(goal) ?? []).filter((one) => one.closed === null || meters[one.id]?.unknown === CONSULT_USAGE_UNKNOWN)
    if (left.length > 0) this.#consults.set(goal, left)
    else this.#consults.delete(goal)
    const budget = this.#store.read().budgets[goal]
    if (budget && !budget.settled && (this.#wrapped.has(goal) || this.#port.goalWrapped?.(goal) === true)) await this.#budgets.settle(goal)
  }

  /**
   * A turn started or ended on a trigger Goal's Seat. Its end is recorded in
   * the same save as a usage read made after it, so a finished turn is
   * metered — or, when the read had gaps, unknown — never read as zero.
   */
  turn(record: SeatRecord, change: 'started' | 'ended'): void {
    const goal = record.board
    if (!goal || this.#closed || !this.#hasBudget(goal)) return
    const at = this.#port.now()
    if (!this.#hasMeter(goal, record.id)) {
      // Its meter is still being opened: the turn waits for it rather than being dropped.
      const early = this.#early.get(record.id) ?? {}
      this.#early.set(record.id, change === 'started' ? { ...early, started: at } : { ...early, ended: at })
      return
    }
    void this.#track(this.#meterGoal(goal, { seat: record.id, ...(change === 'started' ? { started: at } : { ended: at }) }))
      .catch((error: unknown) => this.#port.log('a trigger Seat’s turn could not be metered', { error: String(error) }))
  }

  /** Goals wrapped while this desk ran: a consult's spend reconciled later settles one then. */
  readonly #wrapped = new Set<string>()

  /** A Goal wrapped: its reservation settles against its final spend — only a known, complete one — and its waits end. */
  wrapped(goal: string): void {
    if (this.#closed || !this.#hasBudget(goal)) return
    this.#wrapped.add(goal)
    void this.#track((async () => {
      await this.#meterGoal(goal)
      const unreported = this.#budgets.unreported([goal])
      if (unreported.length > 0) await this.#port.refreshLanes?.([], unreported).catch(() => {})
      await this.#budgets.settle(goal)
      await this.#syncTimers()
      this.#schedule()
    })()).catch((error: unknown) => this.#port.log('a trigger Goal’s budget could not settle', { error: String(error) }))
  }

  #hasMeter(goal: string, seat: string): boolean {
    return this.#store.metered(goal, seat)
  }

  #hasBudget(goal: string): boolean {
    return this.#store.metered(goal)
  }

  // --------------------------------------------------------------- meters

  /** One usage read for one Goal, folded with a turn when one is given. */
  async #meterGoal(
    goal: string, turn?: { readonly seat: string; readonly started?: number; readonly ended?: number },
    settle: readonly { readonly seat: string; readonly final: UsageSample | null | 'unsent' }[] = [],
  ): Promise<void> {
    const budget = this.#store.read().budgets[goal]
    if (!budget) return
    const at = this.#port.now()
    let read: { readonly samples: readonly UsageSample[]; readonly complete: boolean }
    try {
      read = await this.#port.usage(budget.project, Math.max(0, budget.startedAt - 60_000), at + 1)
    } catch {
      read = { samples: [], complete: false }
    }
    const consults = this.#consultWindows(goal, budget)
    const seats = [...this.#port.seats().filter((seat) => seat.board === goal), ...consults.windows]
    // An interrupted consult closes here, at the read that found it, with no final reading.
    const closing = [...settle, ...consults.interrupted.filter((id) => !settle.some((one) => one.seat === id)).map((seat) => ({ seat, final: null }))]
    for (const seat of consults.interrupted) await this.#budgets.turn(goal, seat, { ended: at })
    await this.#budgets.read(goal, read.samples, seats, { at, complete: read.complete }, turn, closing)
    await this.#afterConsultRead(goal)
  }

  /** Active budgets retain their cadence. Stopped held reservations share a bounded,
   * volatile background schedule; later settlement may therefore wait longer. */
  meter(): Promise<void> {
    this.#metering ??= (async () => {
      const live = this.#budgets.live()
      if (this.#closed) return
      if (live.length > 0) await this.#port.refreshLanes?.(live, this.#budgets.unreported(live)).catch(() => {})
      for (const goal of live) {
        if (this.#closed) return
        await this.#meterGoal(goal).catch((error: unknown) => this.#port.log('a trigger Goal could not be metered', { error: String(error) }))
      }
      const meteredLive = new Set(live)
      while (!this.#closed) {
        // Recheck membership before each start: a newly live Goal belongs to the active path.
        const currentLive = new Set(this.#budgets.live())
        const newlyLive = [...currentLive].filter(goal => !meteredLive.has(goal))
        if (newlyLive.length > 0) {
          await this.#port.refreshLanes?.(newlyLive, this.#budgets.unreported(newlyLive)).catch(() => {})
          for (const goal of newlyLive) {
            if (this.#closed) return
            meteredLive.add(goal)
            await this.#meterGoal(goal).catch((error: unknown) => this.#port.log('a trigger Goal could not be metered', { error: String(error) }))
          }
          continue
        }
        const held = this.#budgets.unsettled().filter(goal => !currentLive.has(goal))
        const goal = this.#backgroundMeter.take(held, this.#port.monotonic())
        if (goal === null) break
        await this.#meterGoal(goal).catch((error: unknown) => this.#port.log('a trigger Goal could not be metered', { error: String(error) }))
      }
    })().finally(() => { this.#metering = null })
    return this.#metering
  }

  /**
   * One pass of everything the timers do, in order: read the sources, read
   * the meters, sweep the budgets, name the waits. What a test drives
   * instead of a clock.
   */
  async tick(): Promise<void> {
    if (this.#closed) return
    // Meters first: an offer's release reads a spend no older than this pass.
    await this.meter()
    await this.#monitor.tick(this.#port.now())
    await this.meter()
    await this.#watch.tick()
    await this.#retryHeld()
    await this.reconcile()
    await this.#sweepMentions()
  }

  /** Open mention threads followed to their pull requests' end, at most once in five minutes. */
  async #sweepMentions(): Promise<void> {
    const now = this.#port.monotonic()
    if (this.#mentionSwept !== null && now - this.#mentionSwept < MENTION_SWEEP_MS) return
    this.#mentionSwept = now
    await this.#mentions.sweep()
    if (this.#mentions.problem) return
    // The sweep refreshes pending threads before admission retries them.
    await this.#retryMentionFirings()
    await this.#mentions.prunePending()
  }

  // ------------------------------------------------------------ attention

  /** Something a trigger Goal's waits are made of moved: they are named again, once the current pass ends. */
  noticed(notification: WireNotification): void {
    // A desk with no trigger Goal and no open wait has nothing to name: the plain path pays nothing.
    if (this.#closed || !this.#loaded || (!this.#store.busy && !this.#attention.open)) return
    switch (notification.method) {
      case 'goal/changed':
        if (notification.params.view.goal.origin.kind === 'trigger') this.#schedule()
        return
      case 'flow/execution-changed':
        if (notification.params.execution.intake) {
          // A trigger run that ended lets go of any firing parked on it — paused or not — so a wrap is not blocked by it.
          if (notification.params.execution.state === 'stopped') void this.#track(this.#admission.settleEnded()).catch(() => {})
          this.#schedule()
        }
        return
      case 'team/changed':
        if (this.#hasBudget(notification.params.state.id)) this.#schedule()
        return
      case 'event': {
        const type = notification.params.event.type
        if (type === 'approval/requested' || type === 'approval/resolved' || type === 'turn/completed') this.#schedule()
        return
      }
      default:
    }
  }

  #schedule(): void {
    if (this.#closed || !this.#loaded) return
    if (this.#reconciling) {
      this.#dirty = true
      return
    }
    void this.reconcile().catch(() => {})
  }

  /** Names every wait on every trigger Goal, and ends the ones that are gone. One pass at a time. */
  reconcile(): Promise<void> {
    if (this.#reconciling) {
      this.#dirty = true
      return this.#reconciling
    }
    this.#reconciling = (async () => {
      do {
        this.#dirty = false
        if (this.#closed) return
        await this.#reconcileOnce()
      } while (this.#dirty && !this.#closed)
    })().finally(() => { this.#reconciling = null })
    return this.#reconciling
  }

  async #reconcileOnce(): Promise<void> {
    let snapshot
    try {
      snapshot = this.#store.read()
    } catch {
      return
    }
    const goals = new Set<string>([...Object.keys(snapshot.budgets), ...snapshot.operations.map((one) => one.goal)])
    for (const entry of this.#attention.list({ open: true })) if (entry.goal) goals.add(entry.goal)
    for (const goal of goals) {
      if (this.#closed) return
      const lifecycle = this.#port.goals.lifecycle(goal)
      if (lifecycle === 'wrapped' || lifecycle === 'missing') {
        await this.#attention.sync(`goal:${goal}`, [])
        continue
      }
      const trigger = snapshot.budgets[goal]?.trigger ?? snapshot.operations.find((one) => one.goal === goal)?.trigger ??
        Object.values(snapshot.groups).find((group) => group.goal === goal)?.trigger
      if (!trigger) continue
      const firings = [
        ...snapshot.operations.filter((one) => one.goal === goal && one.attention !== null)
          .map((one) => ({ key: one.key, attention: one.attention! })),
        ...Object.entries(snapshot.firings)
          .filter(([key, firing]) => firing.goal === goal && firing.attention && !snapshot.operations.some((one) => one.key === key))
          .map(([key, firing]) => ({ key, attention: firing.attention! })),
      ]
      let host: HostWaits
      try {
        host = this.#port.waits(goal)
      } catch {
        continue
      }
      const run = this.#runOf(goal)
      await this.#attention.sync(`goal:${goal}`, goalWaits({
        goal, trigger, host,
        run: run ? { id: run.id, state: run.state, reason: run.reason, held: run.intake?.heldFor ?? null } : null,
        stop: snapshot.budgets[goal]?.stop ?? null,
        firings,
      }))
    }
  }

  #sourceChanged(status: TriggerSourceStatus): void {
    const scope = `source:${status.project}:${status.source}`
    this.#sources.set(scope, status)
    if (this.#closed || !this.#loaded) return
    void this.#track((async () => {
      const arms = (await this.#consent.armed()).filter((arm) => arm.project === status.project && arm.definition.on.kind === status.source)
        .map((arm) => arm.id).sort()
      const trigger = arms[0]
      const waiting = status.state !== 'watching' && status.state !== 'paused' && trigger !== undefined
      const onService = status.state === 'offline' || status.state === 'rate-limited' || status.state === 'unreadable'
      const wanted: AttentionInput[] = waiting ? [{
        key: `${scope}:${status.state}`, goal: null, trigger: trigger!, kind: 'source',
        waitingOn: onService ? { kind: 'service', label: 'The forge' } : { kind: 'person', label: 'You' },
        sentence: `${status.reason ?? 'This source stopped.'} ${status.fix ?? ''}`.trim(), action: 'open-trigger',
      }] : []
      await this.#attention.sync(scope, wanted)
      this.#changed(status.project)
    })()).catch(() => {})
  }

  /** What the desktop answered for one attention. */
  notified(id: string, status: 'delivered' | 'unavailable'): Promise<boolean> {
    return this.#attention.notified(id, status)
  }

  /** Every unresolved wait again, by its own id: after a window reconnects. */
  replay(): void {
    this.#attention.replay()
  }

  attention(filter: { readonly goal?: string; readonly open?: boolean } = {}): readonly TriggerAttention[] {
    return this.#attention.list(filter)
  }

  /** Test and diagnostics reads: the journal as it stands. */
  get journal(): IntakeStore {
    return this.#store
  }

  get budgets(): TriggerBudgets {
    return this.#budgets
  }
}

const sourceWords = (source: TriggerSource): string =>
  source === 'pull-request' ? 'pull request' : source === 'issue' ? 'issue event' : source === 'mention' ? 'mention' : 'scheduled run'
