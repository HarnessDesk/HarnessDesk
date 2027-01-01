import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'

import {
  type ConsentPolicyView, checkFlowJson, fillActionSentence, flowReference, type PluginFlowSource,
  type FlowHostRole, type FlowJson, type FlowPreviewHostStep, type FlowProviderPin,
  type HostParams,
  type AgentEntry,
  type CeilingLevel,
  reaches,
  type PluginInstance,
  type CompiledFlow,
  type FlowDocument,
  type FlowEntry,
  type FlowEvidenceGuard,
  type FlowPreview,
  type FlowPreviewSeat,
  type FlowProblem,
  type FlowSeat,
  type FlowRunOptions,
  type FlowStartTarget,
  type SeatPlan,
  type SeatStarts,
  type SeatReason,
  type StartContext,
} from '@harnessdesk/protocol'

import { installedPluginRefusal, toolCeiling } from './ceilings/tools.js'
import { checkFlowJobSchema, flowConsentValues } from './flow-step-inputs.js'
import type { Revision } from './evidence/revision.js'
import type { FlowCatalog } from './flow-catalog.js'
import type { PluginFlows } from './plugin-flows.js'
import type { SeatOptionsProblem } from './seat-options.js'
import type { CheckRetry, FlowLeadBinding } from './flow-execution.js'
import { sentenceOf } from './agent-seating.js'
import { rolesAtPredecessor } from './flow-handed.js'
import { INDEPENDENT_PROVIDER, independentProviderReason, type FlowIndependenceRuntimes } from './flow-provider.js'
import { checkGuardNames, compileFlowPolicy, mayCommit, parseFlowPolicy, reviewsIn } from './flow-policy.js'

/**
 * The dry run: a non-executing statement of what a flow would do, and the
 * one token `flow/start-goal` redeems.
 *
 * Nothing here opens a session, allocates a lane, sends a turn, runs a
 * command or creates a Goal — every read is the same kind `agent/seat/dry`
 * already makes, and the same absence of side effects is what lets a person
 * read this before pressing Start.
 *
 * The token authorizes exactly the frozen root, source, inputs, seats and
 * attendance it was minted for: `redeem` refuses a caller that supplies anything else, even a
 * token that is otherwise live. What only an open Goal or an open seat can
 * still prove — a brief's digest, a seat's actual runtime — remains
 * `FlowExecutions`'s own re-check at the moment it matters; this token
 * guards the text, not a repeated future read of the world.
 */

/** What the host reads to build one preview. */
export interface FlowPreviewPort {
  readonly flowSteps?: Pick<FlowStepValidation, 'preview'>
  /** The installed (not shipped) plugins' tools a conversation in `root` is offered, each with the plugin that ships it. */
  installedTools?(root: string): readonly { readonly name: string; readonly plugin: PluginInstance }[]
  /** Refuses the project unless it is a folder or repository already open. Asked before anything else is read. */
  confine(root: string): Promise<void>
  /** The Agent roster this preview resolves against, project-first. */
  agents(root: string): Promise<readonly AgentEntry[]>
  /** Local preflight for steps that need forge observations. */
  hasGitHubRemote?(cwd: string): Promise<boolean>
  /** A snapshot of ready runtime ids. Provider and seating checks still apply to each suggestion. */
  readyRuntimes?(): readonly string[]
  catalog?(root: string): Promise<readonly FlowEntry[]>
  /** Weigh the same project roster entry that supplied the role's definition, with that role's seats and grant. */
  previewAgent(entry: AgentEntry, seats: readonly FlowSeat[], grant: CeilingLevel, options?: { readonly unattended?: boolean; readonly requireHeld?: true; readonly includeCandidateCeilings?: true; readonly starts?: SeatStarts }): Promise<SeatPlan>
  /** Dry attachment decisions for the final winning candidate, after independence has been checked. */
  preflightAttachments?(root: string, agent: AgentEntry, seat: FlowSeat, ceiling: CeilingLevel): Promise<NonNullable<FlowPreviewSeat['attachments']>>
  /** Reads the provider a runtime would use in this checkout; null means independence cannot be proven. */
  providerOf?(runtime: string, cwd: string): Promise<string | null>
  /** How this agent is set up here, without its model or anything secret (`AgentRuntime.setupAt`): only compared. */
  agentSetup?(runtime: string, cwd: string): Promise<string>
  /**
   * What the person said of two agents whose makers cannot both be read: whether they use different companies' models.
   * `setup` is how the two are set up now; what was said of them set up otherwise is no answer.
   */
  saidIndependent?(a: string, b: string, setup: string): boolean | undefined
  /** The checkout whose runtime configuration an opened role would read. */
  checkoutPath?(root: string, lane: boolean): Promise<string>
  /** Checks the selected project's admission and the first round's checkout without creating authority or a lane. */
  /** `commits`: some Seat of this Flow may commit, which needs a Git project with a first commit even on a shared checkout. */
  seatProjectProblem?(root: string, cwd: string, isolate: boolean, commits?: boolean): Promise<string | null>
  /** The branch the project's own checkout at `cwd` is on and what is not committed in it; null when git cannot say. */
  checkoutState?(cwd: string): Promise<Pick<Revision, 'branch' | 'dirtyFiles' | 'dirtyNames' | 'dirtyFrom'> | null>
  /** Predicts whether this candidate will get HarnessDesk's tool server in its actual flow checkout. */
  pluginToolsProblem?(runtime: string, root: string, lane: boolean): Promise<string | null>
  /** The selected model's actual effort and thinking controls, using the runtime's session-opening refusal. */
  seatOptionsProblem?(seat: FlowSeat, cwd: string): Promise<SeatOptionsProblem | null>
  /** Reports a bare Seat's model from fresh checkout defaults, never a model to impose at opening. */
  seatDefaultLabel?(seat: FlowSeat, cwd: string): Promise<string | null>
  /** Whether this runtime asks per MCP tool and the host cannot answer for it. */
  perToolMcpApproval?(runtime: string): boolean
  /**
   * A front-door target read again from the host, as the canonical facts it
   * was bound to — commits, a diff, a working tree's snapshot. Asked at
   * redemption: a target that moved since the preview refuses the start.
   */
  resolveTarget?(context: StartContext): Promise<string>
  /** A retried check's own run: its saved source and inputs, read back for the equality check — never a new choice. */
  previewCheck?(run: string, card: number): Promise<CheckRetry>
  storedRun?(run: string): Promise<{ readonly source: string; readonly vars: Readonly<Record<string, string>>; readonly compiled?: CompiledFlow; readonly independent?: readonly string[]; readonly independentRuntimes?: FlowIndependenceRuntimes } | null>
  /**
   * Host-owned Team identity and effective checkout for a fresh continuation. Refuses a different project.
   * `pinned`: the Team is pinned to a commit, so each of its Seats works in a worktree of its own.
   */
  continuation?(run: string, root: string): Promise<{ readonly team: string; readonly cwd: string; readonly pinned?: true }>
  /**
   * The project's own declared checks (`.harnessdesk/checks.yml`), as the
   * commands they run — asked only when this flow's own roles leave a
   * `check:` evidence guard unexplained, since a guard may legitimately name
   * one of those instead of a check this flow declares (#1094).
   */
  projectChecks?(root: string): Promise<readonly string[]>
  now(): number
}

const TOKEN_TTL_MS = 10 * 60_000
/**
 * The questions a person's dry run said yes to. A list, even an empty one, means a
 * person is there to ask; none means nobody is (a Lead's plan, a trigger),
 * and the preview only warns.
 */
const confirmedQuestions = (ids: readonly string[] | undefined): ReadonlySet<string> | null => ids ? new Set(ids) : null

type SavedRun = NonNullable<Awaited<ReturnType<NonNullable<FlowPreviewPort['storedRun']>>>>

type SeatCandidate = FlowPreviewSeat['plan']['candidates'][number]

/**
 * One seat's independence question and all it was asked about (`FlowProblem.confirm.id`). A yes is held under this and
 * nothing shorter, so it counts for this seat, and only while what it was about still holds. The seat leads, in the
 * open, since the run asks which seat a yes is for (`saidOfSeat`).
 */
const questionId = (role: string, index: number, about: unknown): string => `${role}[${index}]:${digest(JSON.stringify(about)).slice(0, 32)}`

const selectedRuntime = (plan: FlowPreviewSeat['plan']): string | undefined =>
  plan.winner !== null && !plan.blocked ? plan.candidates[plan.winner]?.seat.runtime : undefined

const winningRuntimes = (seats: readonly FlowPreviewSeat[]): FlowIndependenceRuntimes => {
  const runtimes: Record<string, string[]> = Object.create(null)
  for (const { role, index, plan } of seats) {
    const runtime = selectedRuntime(plan)
    if (runtime) (runtimes[role] ??= [])[index] = runtime
  }
  return runtimes
}
/** How many Seat plans one preview reads at once; each may start an agent's own program. */
const PLAN_READS = 4

export const CHANGED_PREVIEW = 'This flow or its seating changed. Review the dry run again before starting.'
/** The refusal of a start whose Flow and seating still hold, and only the checkout moved. */
export const CHANGED_CHECKOUT = 'The files here that are not committed have changed. Review the dry run again before starting.'

interface HeldPreview {
  readonly requireHeld?: true
  /** What the winning seats nobody chose a model for are to be opened on; offered to the run, never part of what the token compares. */
  readonly starts?: SeatStarts
  lead?: FlowLeadBinding
  readonly continuation?: { readonly run: string; readonly team: string; readonly cwd: string; readonly pinned?: true }
  readonly root: string
  readonly source: string
  readonly vars: Readonly<Record<string, string>>
  readonly attended: boolean
  readonly overrides: NonNullable<FlowRunOptions['seats']>
  /**
   * The questions a yes stands for, by id (`questionId`): each seat the person
   * confirmed as independent although a provider cannot be read; null for a dry
   * run nobody was asked in, which only warns.
   */
  readonly independent: readonly string[] | null
  /** What each agent's own default model read as, where a yes was also about it: a start is not refused over a slow second read. */
  readonly defaults?: ReadonlyMap<string, string | null>
  readonly independentRuntimes?: FlowIndependenceRuntimes
  readonly compiled: CompiledFlow
  readonly seats: readonly FlowPreviewSeat[]
  readonly commands: FlowPreview['commands']
  /** The files the dry run said are not committed in the project's checkout: see `Uncommitted`. */
  readonly uncommitted?: Uncommitted
  readonly expires: number
  /** Set only for a check-retry preview: the finished or interrupted run/card this token is additionally bound to. */
  readonly retryCheck?: CheckRetry
  readonly retryOf?: { readonly run: string; readonly card: number }
  /** Set only for a front-door preview: the policy and target the start is bound to, read from here and never from a request. */
  readonly frontDoor?: FrontDoorBinding
  consumed: boolean
}

/**
 * What a front-door token binds beyond the text: every Seat must hold its
 * ceiling, the target's resolved facts, and the empty Goal it lands on at the
 * revision its preview saw (or none).
 */
export interface FrontDoorBinding {
  readonly requireHeld: true
  /**
   * `facts` is the canonical form a start compares against a fresh read;
   * `resolved` is what the run is handed — null for a plain project, which
   * works where the project is.
   */
  readonly target: { readonly context: StartContext; readonly facts: string; readonly resolved: FlowStartTarget | null }
  readonly goal: { readonly id: string; readonly revision: number } | null
}

/** The winning candidate as a start would seat it, without the words it is shown in. */
const winnerFacts = (candidate: FlowPreviewSeat['plan']['candidates'][number] | null) =>
  candidate === null ? null : { seat: candidate.seat, runtimeName: candidate.runtimeName, state: candidate.state, ceiling: candidate.ceiling ?? null }
/** The one comparable shape a token's fingerprint is taken of: the winning seat and its candidate, never the whole passed-over list. */
const fingerprint = (input: { compiled: CompiledFlow; seats: readonly FlowPreviewSeat[]; commands: FlowPreview['commands'] }): string =>
  JSON.stringify({
    compiled: input.compiled,
    commands: input.commands,
    seats: input.seats.map((seat) => ({
      role: seat.role, index: seat.index, agent: seat.agent, isolate: seat.isolate,
      blocked: seat.plan.blocked,
      /* What the start would seat — the seat as written, on which runtime,
         under which ceiling — not how it reads. A label comes from a fresh
         read of the model's defaults, which can time out and read
         differently a minute later; binding it refused an unchanged start
         with "this flow or its seating changed". */
      winner: winnerFacts(seat.plan.winner === null ? null : seat.plan.candidates[seat.plan.winner] ?? null),
      ceiling: seat.plan.ceiling,
    })),
  })

/** By agent, what the winning candidates hold for the seats nobody chose a model for: see `SeatCandidate.starts`. */
const startsOf = (seats: readonly FlowPreviewSeat[]): { readonly starts?: SeatStarts } => {
  const starts = Object.fromEntries(seats.flatMap(({ plan }) => {
    const winner = plan.winner === null ? undefined : plan.candidates[plan.winner]
    return winner?.starts ? [[winner.seat.runtime, { model: winner.starts.model, ...(winner.starts.effort ? { effort: winner.starts.effort } : {}) }]] : []
  }))
  return Object.keys(starts).length ? { starts } : {}
}

/** Why an old-format flow's preview carries no start token: the one thing that makes it startable here. */
export const LEGACY_START = 'This Flow uses the old format, so it cannot start a new Team. Update it from the project’s Flows list first.'

/**
 * What is uncommitted when the first card is claimed counts as there before it, so `commit_work` leaves it out.
 * No list means there is more than the desk keeps (`DIRTY_PATHS_CAP`), and then it commits nothing for that card.
 */
const uncommittedSentence = (files: number, paths: readonly string[] | null, from: readonly (string | null)[] | null): string => {
  if (paths === null) return `${files} files or folders here are not committed, too many for the desk to keep track of, so it cannot commit the first step’s work. Commit them before Start.`
  const one = files === 1
  // Git lists a folder that is new as a whole as one entry, ending in a slash.
  const noun = paths.some((path) => path.endsWith('/')) ? (one ? 'file or folder' : 'files or folders') : (one ? 'file' : 'files')
  const them = one ? 'it' : 'them'
  const named = paths.map((path, index) => from?.[index] ? `${path} (renamed from ${from[index]})` : path)
  return `${files} ${noun} here ${one ? 'is' : 'are'} not committed${files <= 3 ? `: ${named.join(', ')}` : ''}. The run’s commits leave ${them} out, even if the run changes ${them}. Commit ${them} before Start if the work should build on ${them}.`
}

/** The names a preview's warning covers, a rename's old one too; null when there are too many for the desk to commit beside. */
type Uncommitted = readonly string[] | null

/** Whether a start would leave out more than its dry run said. `undefined` is a read that found nothing to warn of. */
const leavesOutUnsaid = (said: Uncommitted | undefined, now: Uncommitted | undefined): boolean => {
  // Nothing is left out now; or it was already said that the desk can commit nothing.
  if (now === undefined || said === null) return false
  // A folder that was new as a whole stands for what is in it: staging one of its files lists that file by itself.
  return said === undefined || now === null ||
    now.some((name) => !said.some((one) => one === name || (one.endsWith('/') && name.startsWith(one))))
}

/**
 * A Team pinned to a commit (`Goal.at`) seats nobody in the project's own checkout: a start on a target with a
 * commit makes one, and Run again can continue one.
 */
const pinnedToCommit = (frontDoor: FrontDoorBinding | undefined, continuation: HeldPreview['continuation']): boolean =>
  Boolean(frontDoor?.target.resolved?.head) || continuation?.pinned === true

/** A preview as `#build` reads it: what is shown, and what a start is later held to but no client is sent apart. */
type Built = Omit<FlowPreview, 'token'> & { readonly uncommitted?: Uncommitted; /** The questions here the person has said yes to, by id. */ readonly vouched?: readonly string[]; readonly defaults?: ReadonlyMap<string, string | null> }

const emptyPreview = (problems: readonly FlowProblem[]): FlowPreview => ({
  token: null,
  compiled: { document: { format: 'legacy', flow: { name: '', roles: [], rules: [], inputs: [], seed: { role: '', title: '' }, wait: 0 } }, bindings: [], problems: [] },
  seats: [], commands: [], guards: [], messaging: 'board-only', problems,
})

const guardsOf = (compiled: CompiledFlow): FlowPreview['guards'] => {
  if (compiled.document.format !== 'agents') return []
  return compiled.document.flow.rules.map((rule) => ({
    rule: rule.id,
    unevidenced: !rule.when?.evidence?.length,
    requires: (rule.when?.evidence ?? []) as readonly FlowEvidenceGuard[],
  }))
}

const commandsOf = (root: string, compiled: CompiledFlow): FlowPreview['commands'] => {
  if (compiled.document.format !== 'agents') return []
  const out: { role: string; run: string; cwd: string; timeout: number }[] = []
  for (const role of compiled.document.flow.roles) {
    if (role.kind !== 'check') continue
    const cwd = role.check.cwd ? (isAbsolute(role.check.cwd) ? role.check.cwd : join(root, role.check.cwd)) : root
    out.push({ role: role.id, run: role.check.run, cwd, timeout: role.check.timeout })
  }
  return out
}

/**
 * The independence question: one sentence that asks the one fact the desk cannot read. It carried why it is
 * asked and what to do about each answer as well, sixty words that a person read three times (2026-12-30); the
 * two answers say the rest. `names` are the agents on this step and on the steps it checks, when each is known,
 * and always come from the runtime's presentation (AGENTS.md rule 8). Two agents of one name are told apart by
 * their steps.
 */
export const independenceQuestion = (
  role: string,
  writers: readonly string[],
  names: AskedNames,
  named: StepNames = NO_STEP_NAMES,
): string => {
  const [checker, checked] = agentNames(role, writers, names, named)
  return `Does ${checker} use a different company’s model from ${checked} here?`
}

/** What the person answered, as a statement: the note a kept or given answer leaves on the dry run. */
const independenceNote = (different: boolean, ...of: Parameters<typeof agentNames>): string => {
  const [checker, checked] = agentNames(...of)
  return `You said ${checker} ${different ? 'uses' : 'doesn’t use'} a different company’s model from ${checked} here.`
}

/** Who is asked about: by name where each has one of its own, and `place` for the seat, from 0, where its step has several. */
interface AskedNames { readonly checker: string | null; readonly checked: string | null; readonly place?: number | undefined }

const agentNames = (role: string, writers: readonly string[], names: AskedNames, named: StepNames): readonly [string, string] =>
  names.checker && names.checked && names.checker !== names.checked ? [names.checker, names.checked]
    : [names.place === undefined ? agentOnSteps([role], named) : `the agent on seat ${names.place + 1} of ${stepsPhrase([role])}`, agentOnSteps(writers, named)]

/** Nobody is there to ask, so nothing said in the app is used either: said where the check is put off, which is what a command prints. */
const NOT_COUNTED = 'An answer given in the app doesn’t count here.'

/**
 * Steps named the way the New Team dialog's cards name them, where a card says
 * what the step does rather than its id: in a flow whose reviewer sends work
 * back to the first step, the cards read "Writes" and "Reviews", so a question
 * about "the fixer step" named a step no card showed (blind test round 23).
 */
export type StepNames = ReadonlyMap<string, { readonly agent: string }>
const NO_STEP_NAMES: StepNames = new Map()

/** The card names of a flow's steps, when it has a review loop (`FlowStart`'s cards read the same rule). */
export const stepNamesOf = (flow: { readonly seed: { readonly role: string }; readonly rules: readonly { readonly on: string; readonly then: { readonly role: string } }[] }): StepNames =>
  flow.rules.some((rule) => rule.on === 'reviewer' && rule.then.role === flow.seed.role)
    ? new Map([[flow.seed.role, { agent: 'the agent that writes' }], ['reviewer', { agent: 'the agent that reviews' }]])
    : NO_STEP_NAMES

/** The agents on some steps, by name, when every one of them is known: "Codex", "Codex and Cursor". */
const namesOn = (ids: readonly string[], byRole: ReadonlyMap<string, readonly (string | null)[]>): string | null => {
  const all = ids.flatMap((id) => byRole.get(id) ?? [null])
  if (all.length === 0 || all.some((one) => one === null)) return null
  const unique = [...new Set(all as string[])]
  return unique.length === 1 ? unique[0]! : `${unique.slice(0, -1).join(', ')} and ${unique[unique.length - 1]}`
}

/**
 * A step's id is a noun ("writer", "fixer") or a verb ("implement"), never a
 * phrase that fits a sentence by itself: "the agent doing fixer" was what
 * the New Team dialog read (blind test round 17). A sentence names the step
 * as a step — "the fixer step", "the writer and fixer steps".
 */
export const stepsPhrase = (ids: readonly string[]): string => {
  if (ids.length <= 1) return `the ${ids[0] ?? 'earlier'} step`
  return `the ${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]} steps`
}

/** The agent (or agents) on those steps: "the agent on the fixer step". */
export const agentOnSteps = (ids: readonly string[], named: StepNames = NO_STEP_NAMES): string =>
  (ids.length === 1 ? named.get(ids[0]!)?.agent : undefined) ?? `${ids.length > 1 ? 'the agents' : 'the agent'} on ${stepsPhrase(ids)}`

/**
 * Whether an order or a brief names a tool. A name in one plain word ("search")
 * is ordinary prose unless it is written as code.
 */
const namesTool = (words: string, tool: string): boolean => {
  const name = tool.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(/[_.-]/.test(tool) ? `(?<![\\w.-])${name}(?![\\w-]|\\.\\w)` : `\`${name}\``).test(words)
}

/**
 * What a plugin Flow's preview says before a start that could not work: its own
 * plugin's tools, or an installed tool a step's orders name, beyond what that
 * step's Seat may do. A warning — the step may not need the tool after all.
 */
const unusablePluginTools = (
  compiled: CompiledFlow, seats: readonly FlowPreviewSeat[], plugin: string,
  tools: readonly { readonly name: string; readonly plugin: PluginInstance }[],
): readonly FlowProblem[] => {
  if (compiled.document.format !== 'agents') return []
  const flow = compiled.document.flow
  const out = new Map<string, FlowProblem>()
  for (const seat of seats) {
    const binding = compiled.bindings.find(one => one.role === seat.role && one.index === seat.index)
    if (!binding) continue
    const level = seat.plan.ceiling?.level ?? binding.grant
    const words = [binding.agent.brief, ...[flow.seed, ...flow.rules.map(rule => rule.then)]
      .filter(then => then.role === seat.role).flatMap(then => [then.title, then.detail ?? ''])].join('\n')
    for (const tool of tools) {
      if (tool.plugin.identity.id !== plugin && !namesTool(words, tool.name)) continue
      if (reaches(level, toolCeiling(tool, tool.plugin))) continue
      const text = installedPluginRefusal(tool.plugin, level)
      out.set(JSON.stringify([seat.role, text]), { level: 'warning', at: `roles.${seat.role}`, text })
    }
  }
  return [...out.values()]
}

export class FlowPreviews {
  readonly #port: FlowPreviewPort
  #tokens = new Map<string, HeldPreview>()

  constructor(port: FlowPreviewPort) {
    this.#port = port
  }

  #sweep(): void {
    const now = this.#port.now()
    for (const [token, held] of this.#tokens) if (held.expires < now || held.consumed) this.#tokens.delete(token)
  }

  async preview(
    root: string,
    source: string,
    vars: Readonly<Record<string, string>> = {},
    retry?: { readonly run: string; readonly card: number },
    frontDoor?: FrontDoorBinding,
    options: FlowRunOptions & { readonly pluginSource?: PluginFlowSource; readonly continues?: string | null; readonly requireHeld?: true; readonly independent?: readonly string[]; readonly starts?: SeatStarts } = {},
  ): Promise<FlowPreview> {
    this.#sweep()
    options = structuredClone(options)
    await this.#port.confine(root)
    let continuation: HeldPreview['continuation']
    if (options.continues) {
      if (retry || frontDoor || !this.#port.continuation) return emptyPreview([{ level: 'error', at: 'run', text: CHANGED_PREVIEW }])
      try { continuation = { run: options.continues, ...await this.#port.continuation(options.continues, root) } }
      catch (error) { return emptyPreview([{ level: 'error', at: 'run', text: error instanceof Error ? error.message : String(error) }]) }
    }
    const earlier = continuation ? await this.#port.storedRun?.(continuation.run) : null
    const savedAnswers = earlier?.source === source ? earlier : null
    let actualSource = source
    let actualVars = vars
    let retryCompiled: CompiledFlow | undefined
    if (retry) {
      const saved = (await this.#port.storedRun?.(retry.run)) ?? null
      if (!saved) return emptyPreview([{ level: 'error', at: 'run', text: CHANGED_PREVIEW }])
      if (saved.source !== source || JSON.stringify(saved.vars) !== JSON.stringify(vars)) {
        return emptyPreview([{ level: 'error', at: 'run', text: CHANGED_PREVIEW }])
      }
      actualSource = saved.source
      actualVars = saved.vars
      retryCompiled = saved.compiled
    }
    if (retry && (frontDoor || options.pluginSource || options.attended !== undefined || Object.keys(options.seats ?? {}).length > 0)) return emptyPreview([{ level: 'error', at: 'run', text: CHANGED_PREVIEW }])
    let retryCheck: CheckRetry | undefined
    if (retry && this.#port.previewCheck) {
      try {
        retryCheck = await this.#port.previewCheck(retry.run, retry.card)
      } catch (error) {
        return emptyPreview([{ level: 'error', at: 'run', text: error instanceof Error ? error.message : String(error) }])
      }
    }
    const { uncommitted, vouched = [], defaults, ...built }: Built = retryCheck && retryCompiled?.document.format === 'agents'
      ? { compiled: retryCompiled, seats: [], commands: [retryCheck.command], guards: [], messaging: retryCompiled.document.flow.messaging, problems: [] }
      : await this.#build(root, actualSource, options.attended === false, frontDoor !== undefined || options.requireHeld === true, null, options.seats, continuation?.cwd, confirmedQuestions(options.independent), actualVars, options.pluginSource, savedAnswers, pinnedToCommit(frontDoor, continuation), options.starts)
    if (built.compiled.document.format === 'agents' && built.compiled.document.flow.base &&
      frontDoor && (frontDoor.goal || frontDoor.target.resolved)) {
      return { ...built, token: null, problems: [...built.problems, { level: 'error', at: 'base', text: 'A Flow with a remote base starts a new Team from the project. Remove base to review a target or use an existing Team.' }] }
    }
    const errors = built.problems.filter((one) => one.level === 'error')
    let token: string | null = null
    // An unparsed document is the empty legacy placeholder: never a token.
    if (errors.length === 0 && built.compiled.document.format === 'agents') {
      token = randomUUID()
      const runtimes = winningRuntimes(built.seats)
      // Only what a seat here was confirmed by: a yes to a question this dry run did not come to is not the run's to hold.
      const independent = [...vouched].sort()
      this.#tokens.set(token, {
        ...(options.requireHeld ? { requireHeld: true as const } : {}),
        ...startsOf(built.seats),
        root, source: actualSource, vars: structuredClone(actualVars), attended: options.attended !== false, overrides: options.seats ?? {},
        independent: options.independent || savedAnswers?.independent?.length ? independent : null,
        ...(independent.length ? { independentRuntimes: runtimes, ...(defaults ? { defaults } : {}) } : {}),
        compiled: built.compiled, seats: built.seats, commands: built.commands, ...(continuation ? { continuation } : {}), ...(uncommitted !== undefined ? { uncommitted } : {}),
        expires: this.#port.now() + TOKEN_TTL_MS, ...(retry ? { retryOf: retry } : {}), ...(retryCheck ? { retryCheck } : {}), ...(frontDoor ? { frontDoor } : {}), consumed: false,
      })
    }
    const warnings: FlowProblem[] = []
    if (token && this.#port.perToolMcpApproval) {
      const warnedRoles = new Set<string>()
      for (const seat of built.seats) {
        if (seat.plan.blocked || seat.plan.winner === null || warnedRoles.has(seat.role)) continue
        const selected = seat.plan.candidates[seat.plan.winner]
        if (!selected || !this.#port.perToolMcpApproval(selected.seat.runtime)) continue
        warnedRoles.add(seat.role)
        warnings.push({
          level: 'warning',
          at: `roles.${seat.role}.seat`,
          text: 'The first time, this agent asks once for each HarnessDesk tool it uses.',
        })
      }
    }
    return { ...built, ...(options.attended !== undefined ? { attended: options.attended } : {}), commands: retryCheck ? [retryCheck.command] : built.commands, problems: [...built.problems, ...warnings], token }
  }

  /**
   * The same statement a person's dry run makes, for arming a trigger: every
   * Seat, command, guard and problem, and **no start token**. A trigger's
   * consent is a different, durable authority owned by `TriggerConsent`; the
   * one-shot token a person presses Start with is never minted for it, so
   * neither can be redeemed as the other.
   */
  async freeze(root: string, source: string, options: { readonly unattended?: boolean; readonly againRole?: string | null; readonly pluginSource?: PluginFlowSource } = {}): Promise<FlowPreview> {
    await this.#port.confine(root)
    const { uncommitted: _uncommitted, vouched: _vouched, defaults: _defaults, ...built } = await this.#build(root, source, options.unattended === true, false, options.againRole ?? null, {}, root, null, {}, options.pluginSource)
    return { ...built, token: null }
  }

  /**
   * The project's own declared check commands, read only when this flow
   * names a `check:` evidence guard that no check role's id or command
   * already explains (#1094) — never for a flow with nothing left to
   * explain, and never allowed to block a preview: this is advisory
   * validation, not the gate that runs one, so a project check file that
   * cannot be read here simply answers no project checks.
   */
  async #unresolvedCheckRuns(root: string, document: FlowDocument): Promise<readonly string[]> {
    if (document.format !== 'agents' || !this.#port.projectChecks) return []
    const known = checkGuardNames(document.flow)
    const unresolved = document.flow.rules.some((rule) =>
      (rule.when?.evidence ?? []).some((guard) => 'check' in guard && !known.has(guard.check)))
    if (!unresolved) return []
    try { return await this.#port.projectChecks(root) } catch { return [] }
  }

  /**
   * Everything a preview says, read once; mints nothing. `unattended` seats
   * each role as a trigger's Goal would be seated — under this machine's
   * unattended ceiling policy — so what an arm shows is what will run.
   */
  /**
   * `confirmed` is null for a statement nobody can answer — a trigger's arm —
   * which keeps warning and leaves the decision to the step; a person's dry
   * run passes the questions they said yes to, and asks every other one.
   * `defaults` are the default models a yes being redeemed was given for.
   */
  async #build(root: string, source: string, unattended = false, requireHeld = false, againRole: string | null = null, overrides: NonNullable<FlowRunOptions['seats']> = {}, cwd = root, confirmed: ReadonlySet<string> | null = null, vars: Readonly<Record<string, string>> = {}, pluginSource?: PluginFlowSource, savedAnswers: SavedRun | null = null, pinned = false, starts?: SeatStarts, defaults: ReadonlyMap<string, string | null> = new Map()): Promise<Built> {
    const problems: FlowProblem[] = []
    const parsed = parseFlowPolicy(source)
    problems.push(...parsed.problems)
    if (!parsed.document) {
      const { token: _none, ...empty } = emptyPreview(problems)
      return empty
    }
    const agents = parsed.document.format === 'agents' && !parsed.document.flow.roles.some(role => role.kind === 'agent')
      ? [] : await this.#port.agents(root)
    const projectCheckRuns = await this.#unresolvedCheckRuns(root, parsed.document)
    let compiled = compileFlowPolicy(parsed.document, agents, projectCheckRuns, overrides)
    /* A plugin's steps stay as shipped: a Run's seat choice says who sits, never how many. */
    if (pluginSource && Object.keys(overrides).length > 0) {
      const shipped = compileFlowPolicy(parsed.document, agents, projectCheckRuns)
      for (const role of Object.keys(overrides)) {
        const width = (of: CompiledFlow) => of.bindings.filter(one => one.role === role).length
        const had = width(shipped)
        if (had > 0 && width(compiled) !== had) problems.push({ level: 'error', at: `seats.${role}`,
          text: `This plugin’s step "${role}" has ${had === 1 ? '1 seat' : `${had} seats`}. Choose who sits in each without changing how many there are.` })
      }
    }
    let hostSteps: FlowPreview['hostSteps']
    problems.push(...compiled.problems)
    // Only the Agent format starts a new Goal (`startGoal` refuses the old
    // one), so the old one is never handed a token that could only fail.
    if (compiled.document.format !== 'agents') problems.push({ level: 'error', at: 'format', text: LEGACY_START })
    const seats: FlowPreviewSeat[] = []
    let uncommitted: Uncommitted | undefined
    const vouched = new Set<string>()
    const defaultsRead = new Map(defaults)
    if (compiled.document.format === 'agents') {
      const base = compiled.document.flow.base
      const prRules = compiled.document.flow.rules.flatMap((rule, index) => {
        const guard = rule.when?.evidence?.find(one => 'pr' in one)
        return guard && 'pr' in guard ? [{ rule, index, state: guard.pr }] : []
      })
      if (prRules.length > 0 && await this.#port.hasGitHubRemote?.(cwd) === false) {
        for (const { rule, index, state } of prRules) problems.push({
          level: 'warning',
          at: `rules[${index}].when.evidence`,
          text: `The ${rule.then.role} step requires ${state === 'open' ? 'an open' : 'a merged'} pull request on this route. This project has no GitHub remote, so the run cannot reach that step here.`,
        })
      }
      if (base) problems.push({ level: 'warning', at: 'base', text: `At Start, fetch remote "${base.remote}" (${base.branch ?? 'default branch'}). Seats open in managed worktrees from that commit; the project checkout stays where it is.` })
      const atPredecessor = rolesAtPredecessor(compiled, againRole)
      type AgentRole = Extract<(typeof compiled.document.flow.roles)[number], { readonly kind: 'agent' }>
      const raw: {
        readonly role: AgentRole
        readonly binding: (typeof compiled.bindings)[number]
        readonly entry: AgentEntry
        readonly plan: SeatPlan
      }[] = []
      /* Seat plans are read side by side, then kept in role order. Each plan
         reads its candidates' accounts, models and usage, and read one after
         another a two-role Flow waited twice for the same agents: a New Team
         dialog sat on "Reading Flow…" for seconds (blind test, round 10).
         Two bindings asking the same question share one read, and at most
         PLAN_READS run at once, so a wide Flow cannot start a dozen agent
         programs together and push them all past their deadline. */
      const plans = new Map<string, Promise<SeatPlan>>()
      const waiting: (() => void)[] = []
      let running = 0
      const slot = async <T>(read: () => Promise<T>): Promise<T> => {
        if (running >= PLAN_READS) await new Promise<void>(resolve => waiting.push(resolve))
        running += 1
        try { return await read() } finally { running -= 1; waiting.shift()?.() }
      }
      const planOf = (entry: AgentEntry, binding: (typeof compiled.bindings)[number]): Promise<SeatPlan> => {
        const key = JSON.stringify([entry.id, entry.digest, binding.seats, binding.grant])
        let pending = plans.get(key)
        if (!pending) {
          pending = slot(() => this.#port.previewAgent(entry, binding.seats, binding.grant, {
            ...(unattended ? { unattended: true } : {}),
            ...(requireHeld ? { requireHeld: true as const } : {}),
            includeCandidateCeilings: true,
            ...(starts ? { starts } : {}),
          }))
          plans.set(key, pending)
        }
        return pending
      }
      const pending: Promise<(typeof raw)[number]>[] = []
      for (const role of compiled.document.flow.roles) {
        if (role.kind !== 'agent') continue
        const bindings = compiled.bindings.filter((one) => one.role === role.id).sort((a, b) => a.index - b.index)
        for (const binding of bindings) {
          // The compiler makes a binding only for an entry present in this roster.
          const entry = agents.find(one => one.id === binding.agent.id)!
          pending.push(planOf(entry, binding).then(plan => ({ role, binding, entry, plan })))
        }
      }
      raw.push(...await Promise.all(pending))
      const providerCache = new Map<string, Promise<string | null>>()
      const provider = (runtime: string, cwd: string): Promise<string | null> => {
        const key = `${runtime}\u0000${cwd}`
        let pending = providerCache.get(key)
        if (!pending) {
          pending = this.#port.providerOf?.(runtime, cwd).catch(() => null) ?? Promise.resolve(null)
          providerCache.set(key, pending)
        }
        return pending
      }
      const setups = new Map<string, Promise<string>>()
      const setupOf = (runtime: string): Promise<string> => {
        let pending = setups.get(runtime)
        if (!pending) {
          pending = this.#port.agentSetup?.(runtime, cwd).catch(() => '') ?? Promise.resolve('')
          setups.set(runtime, pending)
        }
        return pending
      }
      /** The model a seat is to open on: the one it names, or what its agent starts on by itself. */
      const modelOf = async (candidate: SeatCandidate): Promise<string | null> => {
        const { model, runtime } = candidate.seat
        if (model) return model
        if (!defaultsRead.has(runtime)) {
          defaultsRead.set(runtime, candidate.starts?.label ?? await this.#port.seatDefaultLabel?.(candidate.seat, cwd).catch(() => null) ?? null)
        }
        return defaultsRead.get(runtime) ?? null
      }
      const providersByRole = new Map<string, (string | null)[]>()
      const takenByRole = new Map<string, SeatCandidate[]>()
      /** Who sits on each step, by the agent's own name, for the independence question. */
      const namesByRole = new Map<string, (string | null)[]>()
      // Steps that open no seat: a step checked against one of them has no agent to be independent of yet.
      const unseated = new Set<string>()
      const named = stepNamesOf(compiled.document.flow)
      const asked = new Set<string>()
      const confirmedNotes = new Map<string, FlowProblem>()
      const rawByRole = new Map<string, typeof raw>()
      for (const entry of raw) rawByRole.set(entry.role.id, [...(rawByRole.get(entry.role.id) ?? []), entry])
      // A role may be listed before its independent predecessor. Resolve those
      // dependencies first so later checks see each predecessor's final winner.
      const ordered: typeof raw = []
      const visited = new Set<string>()
      const visiting = new Set<string>()
      const visit = (id: string): void => {
        if (visited.has(id) || visiting.has(id)) return
        visiting.add(id)
        const role = rawByRole.get(id)?.[0]?.role
        for (const dependency of role?.independentOf ?? []) visit(dependency)
        visiting.delete(id)
        visited.add(id)
        ordered.push(...(rawByRole.get(id) ?? []))
      }
      for (const { role } of raw) visit(role.id)
      const remedies = new Map<string, Promise<string>>()
      let catalogue: Promise<readonly FlowEntry[]> | undefined
      const independenceRemedy = async (role: AgentRole): Promise<string> => {
        if (!this.#port.readyRuntimes) return ''
        const writers = new Set(role.independentOf.flatMap(id => providersByRole.get(id) ?? [null]))
        const ready = await Promise.all(this.#port.readyRuntimes().map(async runtime => ({ runtime, provider: await provider(runtime, cwd) })))
        const independent = ready.filter(one => !independentProviderReason(one.provider, writers))
        const alternatives = await Promise.all(independent.map(async ({ runtime }) => {
          const roleSeats = rawByRole.get(role.id) ?? []
          const plans = await Promise.all(roleSeats.map(({ entry, binding }) => planOf(entry, { ...binding, seats: [{ runtime }] })))
          if (plans.some(plan => plan.blocked || plan.winner === null)) return null
          if (await this.#port.pluginToolsProblem?.(runtime, cwd, role.isolate || base !== undefined || atPredecessor.has(role.id))) return null
          const plan = plans[0]
          const name = plan && plan.winner !== null ? plan.candidates[plan.winner]?.runtimeName : undefined
          return name ? `${name} (--seat ${role.id}=${runtime})` : null
        }))
        const usable = alternatives.filter(one => one !== null)
        if (usable.length) return `Try ${usable.join(' or ')}.`
        catalogue ??= this.#port.catalog?.(root).catch(() => []) ?? Promise.resolve([])
        const flows = (await catalogue).filter(flow => !flow.problem && flow.policy &&
          flow.policy.roles.every(one => one.kind !== 'agent' || one.independentOf.length === 0)).map(flow => flow.id)
        const why = independent.length > 0 ? 'No ready agent from another provider meets this step’s seat requirements.'
          : writers.has(null) || ready.some(one => one.provider === null) ? 'No ready agent on this desk can be verified as using a different provider.'
            : 'This desk has no ready agent from another provider.'
        return flows.length ? `${why} Installed flows without an independence requirement: ${flows.join(', ')}.` : why
      }
      for (const { role, binding, entry, plan: originalPlan } of ordered) {
        let plan = originalPlan
        // `rolesAtPredecessor` uses the same `handedCheckout` rule as a run;
        // either an isolated role or a role opened on handed work reads its lane.
        const lane = role.isolate || compiled.document.flow.base !== undefined || atPredecessor.has(role.id)
        if (role.id === compiled.document.flow.seed.role && this.#port.seatProjectProblem) {
          // A writer's finish is held until its work is committed, and that needs Git: a Run on a plain folder
          // worked for minutes and then stopped at its first commit (blind test, 2026-12-11).
          const commits = compiled.bindings.some((one) => mayCommit(one.agent, one.grant))
          const problem = await this.#port.seatProjectProblem(root, cwd, lane, commits)
          if (problem) problems.push({ level: 'error', at: `roles.${role.id}.seat[${binding.index}]`, text: problem })
          /* A first step that commits in the project's own checkout commits on whatever branch it is on: the desk
             never moves that checkout, and an agent cannot make a branch there (its sandbox may keep `.git`
             read-only). Say which branch before Start, so work landing on the default branch is no surprise
             (UX round 12-15). The same read says what is not committed there, which no commit of the run will hold.
             The first round is handed no work, so only `isolate`, `base` or a Team pinned to a commit moves it off
             that checkout; a route back into a lane (`lane`) is a later round's. Any of its Seats may be the one
             that commits. */
          if (!problem && binding.index === 0 && !role.isolate && !pinned && compiled.document.flow.base === undefined &&
              compiled.bindings.some((one) => one.role === role.id && mayCommit(one.agent, one.grant)) && this.#port.checkoutState) {
            const state = await this.#port.checkoutState(cwd)
            if (state) {
              problems.push({ level: 'warning', at: `roles.${role.id}`, text: state.branch === null
                ? 'The first step commits in this project’s own checkout, which is on no branch. Switch the project to a branch before Start to keep its commits on one.'
                : `Any commits the first step makes will go on ${state.branch}, the branch checked out in this project.` })
              if (state.dirtyFiles) {
                uncommitted = state.dirtyNames && [...state.dirtyNames, ...(state.dirtyFrom ?? []).flatMap((from) => from ?? [])]
                problems.push({ level: 'warning', at: `roles.${role.id}`, text: uncommittedSentence(state.dirtyFiles, state.dirtyNames, state.dirtyFrom) })
              }
            }
          }
        }
        const checkout = await this.#port.checkoutPath?.(cwd, lane) ?? cwd
        // A lane does not exist until the run opens it, so nothing can read its
        // configuration yet; it is cut from this project, whose own is the best
        // prediction. Where the lane's turns out different, the run stops at the
        // seat with that reason rather than trying another candidate.
        const providerRoot = cwd
        /* A step checked against one that cannot open a seat asks nothing about independence: there is no agent
           there whose model to compare. Asking anyway put "should the reviewer be a different kind?" above the
           writer's own refusal, though the person had just picked a writer of another kind (UX round 12-15); the
           writer's reason is the message, and the question comes once it has an agent. */
        if (role.independentOf.length > 0 && !plan.blocked && !role.independentOf.some((id) => unseated.has(id))) {
          const writerProviders = role.independentOf.flatMap((id) => providersByRole.get(id) ?? [null])
          // When no predecessor provider can be read at all and nobody is here to
          // ask, the runner makes the independence decision when this role is
          // reached; the preview warns rather than refusing a start it cannot judge.
          const readable = writerProviders.some((one) => one !== null)
          const writers = role.independentOf
          const attended = confirmed !== null || !!savedAnswers?.independent?.length
          const canJudgeIndependence = readable || attended
          const checked = namesOn(writers, namesByRole)
          /* Every writer has a seat here, so the three lists read side by side. */
          const written = writers.flatMap((id) => (takenByRole.get(id) ?? []).map((candidate, index) => ({
            candidate, runtime: candidate.seat.runtime, name: namesByRole.get(id)?.[index] ?? null, provider: providersByRole.get(id)?.[index] ?? null })))
          /**
           * What the person has said of this agent beside each writer the desk cannot compare it with. One agent on both
           * sides is no pair to keep an answer for: it can run another model on each. `open` is the first with no answer.
           * `id` is this seat's question: how each agent is set up, and the models where one agent is on both sides.
           */
          const saidOf = async (candidate: SeatCandidate, own: string | null) => {
            const { runtime } = candidate.seat
            const unread = attended ? written.filter((one) => own === null || one.provider === null) : []
            const mine = await setupOf(runtime)
            const pairs = await Promise.all(unread.filter((one) => one.runtime !== runtime).map(async (one) => {
              const setup = digest(JSON.stringify([[runtime, mine], [one.runtime, await setupOf(one.runtime)]].sort()))
              return { ...one, setup, said: this.#port.saidIndependent?.(runtime, one.runtime, setup) }
            }))
            const whole = pairs.length > 0 && pairs.length === unread.length
            const shared = unread.some((one) => one.runtime === runtime)
            const about = [runtime, mine, shared ? await modelOf(candidate) : null,
              ...await Promise.all(unread.map(async (one) => [one.runtime, await setupOf(one.runtime), one.runtime === runtime ? await modelOf(one.candidate) : null]))]
            return { pairs, same: pairs.find((one) => one.said === false), all: whole && pairs.every((one) => one.said),
              open: whole ? pairs.find((one) => one.said === undefined) : undefined, id: questionId(role.id, binding.index, about) }
          }
          type Said = Awaited<ReturnType<typeof saidOf>>
          const confirmOf = (id: string, runtime: string, other?: Said['pairs'][number]): NonNullable<FlowProblem['confirm']> =>
            ({ kind: 'independent', role: role.id, id, ...(other ? { pair: [runtime, other.runtime] as const, setup: other.setup } : {}) })
          // Two agents of one name are told apart by their steps, and two seats of one step by their place on it.
          const place = (rawByRole.get(role.id)?.length ?? 1) > 1 ? binding.index : undefined
          // What the person said stays visible, once for each two agents, with the way to change it.
          const noteSaid = (name: string, different: boolean, runtime: string, id: string, other?: Said['pairs'][number]): void => {
            const text = independenceNote(different, role.id, writers, { checker: name, checked: other ? other.name : checked, place }, named)
            confirmedNotes.set(`${role.id}\u0000${text}`, { level: 'warning', at: `roles.${role.id}`, text, ...(other ? { confirm: { ...confirmOf(id, runtime, other), said: different } } : {}) })
          }
          if (!canJudgeIndependence) problems.push({
            level: 'warning',
            at: `roles.${role.id}`,
            text: `Can’t tell which company runs the model behind ${stepsPhrase(writers)} here, so independence is checked when this step is reached. ${NOT_COUNTED}`,
          })
          const knownWriters = new Set<string | null>(writerProviders.length === 0 ? [null] : writerProviders)
          const warned = new Set<string>()
          const settleUnknown = async (candidate: SeatCandidate, own: string | null): Promise<void> => {
            const { label, runtimeName: name, seat: { runtime } } = candidate
            const said = await saidOf(candidate, own)
            if (said.all) {
              vouched.add(said.id)
              for (const one of said.pairs) noteSaid(name, true, runtime, said.id, one)
              return
            }
            // This start's yes, or an earlier Run's, to this same question: changed the same way when it is about two agents alone.
            if (attended && (confirmed?.has(said.id) || savedAnswers?.independent?.includes(said.id))) {
              vouched.add(said.id)
              return noteSaid(name, true, runtime, said.id, said.pairs.length === 1 ? said.open : undefined)
            }
            if (attended) {
              // One question of a step at a time: the next seat's follows this one's answer, and is another question.
              if (asked.has(role.id)) return
              asked.add(role.id)
              problems.push({ level: 'error', at: `roles.${role.id}`, confirm: confirmOf(said.id, runtime, said.open),
                text: independenceQuestion(role.id, writers, { checker: name, checked: said.open ? said.open.name : checked, place }, named) })
              return
            }
            if (warned.has(label)) return
            warned.add(label)
            problems.push({
              level: 'warning',
              at: `roles.${role.id}`,
              text: `Can’t tell whether ${label} uses a model from a different company than ${agentOnSteps(writers, named)}, so independence is checked when this step is reached. ${NOT_COUNTED}`,
            })
          }
          const candidates = [...plan.candidates]
          let winner: number | null = canJudgeIndependence ? null : plan.winner
          // With no writer read there is no known clash above the seat the plan took, so the look starts there.
          for (let index = readable ? 0 : plan.winner ?? candidates.length; canJudgeIndependence && index < candidates.length; index += 1) {
            const candidate = candidates[index]!
            if (candidate.state === 'passed') continue
            // Match execution's pre-open candidate filter, which reads the
            // Goal checkout before the selected Seat is opened.
            const ownProvider = await provider(candidate.seat.runtime, cwd)
            let reason = independentProviderReason(ownProvider, knownWriters)
            // The person's No is the desk's answer where it has none of its own: the same maker's model.
            const said = reason?.kind === 'unknownProvider' ? await saidOf(candidate, ownProvider) : undefined
            if (said?.same) {
              reason = { kind: 'sameProvider' }
              noteSaid(candidate.runtimeName, false, candidate.seat.runtime, said.id, said.same)
            }
            // An unreadable provider is not a known clash: the start may go
            // ahead, warned, and the run decides when the step is reached —
            // independence is judged at that step, not in the opening plan.
            if (!reason || reason.kind === 'unknownProvider') {
              /* The plan stops at the first candidate it can seat, so one below it was never looked at: it may be an
                 agent this desk does not have. It is planned on its own before it is picked. */
              const own = candidate.state === 'untried' ? await planOf(entry, { ...binding, seats: [candidate.seat] }) : null
              const refused = own && !own.blocked && own.winner === null ? own.candidates[0] : undefined
              if (refused?.reason) {
                candidates[index] = { ...candidate, state: 'passed', reason: refused.reason, fix: refused.fix }
                continue
              }
              if (reason) await settleUnknown(candidate, ownProvider)
              winner = index
              break
            }
            const additional = candidate.reason ? [...(candidate.alsoPassed ?? []), reason] : candidate.alsoPassed ?? []
            candidates[index] = {
              ...candidate,
              state: 'passed',
              reason: candidate.reason ?? reason,
              fix: candidate.reason ? candidate.fix : { kind: 'seats' },
              ...(additional.length ? { alsoPassed: additional } : {}),
            }
          }
          let postOpenStall = false
          if (canJudgeIndependence && winner !== null) {
            const selected = candidates[winner]!
            const actualProvider = await provider(selected.seat.runtime, providerRoot)
            const reason = independentProviderReason(actualProvider, knownWriters)
            if (reason?.kind === 'unknownProvider') await settleUnknown(selected, actualProvider)
            else if (reason) {
              candidates[winner] = {
                ...selected,
                state: 'passed',
                reason: selected.reason ?? reason,
                fix: selected.reason ? selected.fix : { kind: 'seats' },
                ...(selected.reason ? { alsoPassed: [...(selected.alsoPassed ?? []), reason] } : {}),
              }
              winner = null
              postOpenStall = true
            }
          }
          plan = {
            ...plan,
            candidates: candidates.map((candidate, index) => index === winner ? { ...candidate, state: 'taken' } : candidate),
            winner,
            ...(postOpenStall ? { blocked: INDEPENDENT_PROVIDER } : {}),
            ceiling: winner === null ? null : candidates[winner]?.ceiling ?? plan.ceiling,
          }
        }
        const selected = plan.winner === null ? null : plan.candidates[plan.winner]
        if (!plan.blocked && selected && !selected.seat.model && (selected.starts || this.#port.seatDefaultLabel)) {
          // A seat the window said a model for reads as that one; only the others ask the agent what it starts on.
          const label = selected.starts?.label ?? await this.#port.seatDefaultLabel!(selected.seat, cwd)
          if (label) plan = {
            ...plan,
            candidates: plan.candidates.map(candidate => candidate === selected ? { ...candidate, label } : candidate),
          }
        }
        providersByRole.set(role.id, [
          ...(providersByRole.get(role.id) ?? []),
          selected ? await provider(selected.seat.runtime, providerRoot) : null,
        ])
        namesByRole.set(role.id, [...(namesByRole.get(role.id) ?? []), selected?.runtimeName ?? null])
        if (selected) takenByRole.set(role.id, [...(takenByRole.get(role.id) ?? []), selected])
        if (plan.blocked || !selected) unseated.add(role.id)
        const attachments = !plan.blocked && selected && plan.ceiling && entry.definition &&
          (entry.definition.skills.length > 0 || entry.definition.mcp.length > 0)
          ? await this.#port.preflightAttachments?.(root, entry, selected.seat, plan.ceiling.level)
          : undefined
        seats.push({
          role: role.id, index: binding.index, agent: binding.agent.id, plan, isolate: role.isolate || compiled.document.flow.base !== undefined,
          ...(atPredecessor.has(role.id) ? { atPredecessor: atPredecessor.get(role.id)! } : {}), reviews: reviewsIn(binding),
          ...(attachments ? { attachments } : {}),
        })
        if (attachments?.refusal) problems.push({ level: 'error', at: `roles.${role.id}.seat`, text: `${attachments.refusal} Review it on the Agent page.` })
        for (const declaration of attachments?.declarations ?? []) {
          if (declaration.problem !== null) problems.push({
            level: 'warning', at: `roles.${role.id}.seat`,
            text: `${role.id}[${binding.index + 1}] ${declaration.kind === 'mcp' ? 'server' : 'skill'} “${declaration.name}”: ${declaration.problem}`,
          })
        }
        if (!plan.blocked && selected && this.#port.seatOptionsProblem) {
          const problem = await this.#port.seatOptionsProblem(selected.seat, cwd)
          if (problem) problems.push({ level: 'error', at: `roles.${role.id}.seat[${binding.index}]`, ...problem })
        }
        if (!plan.blocked && plan.winner !== null && this.#port.pluginToolsProblem) {
          const selected = plan.candidates[plan.winner]!
          const toolProblem = await this.#port.pluginToolsProblem(selected.seat.runtime, cwd, lane)
          if (toolProblem) problems.push({
            level: 'error',
            at: `roles.${role.id}.seat`,
            text: toolProblem,
          })
        }
        let remedy = ''
        if (plan.winner === null && plan.candidates.some(candidate =>
          candidate.reason?.kind === 'sameProvider' || candidate.alsoPassed?.some(reason => reason.kind === 'sameProvider'))) {
          let pending = remedies.get(role.id)
          if (!pending) {
            pending = independenceRemedy(role)
            remedies.set(role.id, pending)
          }
          remedy = await pending
        }
        if (plan.blocked) {
          problems.push({ level: 'error', at: `roles.${role.id}`, text: [plan.blocked, remedy].filter(Boolean).join(' ') })
        } else if (plan.winner === null) {
          // Every candidate passed over now: a fact about this machine at this moment, not about the flow.
          const reasons = plan.candidates.flatMap((candidate) => candidate.reason
            ? [`${candidate.label}: ${sentenceOf(candidate.runtimeName, candidate.reason)}`] : [])
          problems.push({ level: 'error', at: reasons.length ? `roles.${role.id}.seat[${binding.index}]` : `roles.${role.id}`, text: [`No seat could be opened for “${binding.agent.name}”.`, ...reasons.map(reason => /[.!?]$/.test(reason) ? reason : `${reason}.`), remedy].filter(Boolean).join(' '), availability: true })
        }
      }
      problems.push(...confirmedNotes.values())
    }
    if (compiled.document.format === 'agents') {
      const policy = compiled.document.flow
      const roles = policy.roles.filter(role => role.kind === 'job' || role.kind === 'consent')
      if (this.#port.flowSteps) {
        const inputs = Object.fromEntries(policy.inputs.map(input => [input.id, vars[input.id] ?? input.default ?? '']))
        try {
          const result = await this.#port.flowSteps.preview(root, source, roles, inputs, pluginSource)
          if (roles.length) {
            hostSteps = result.hostSteps
            compiled = { ...compiled, providers: result.providers }
          }
          if (pluginSource) compiled = { ...compiled, pluginSource, sourceProjectDigest: result.projectDigest }
          problems.push(...result.problems)
        } catch (error) {
          problems.push({ level: 'error', at: 'roles', text: error instanceof Error ? error.message : String(error) })
        }
      } else if (roles.length || pluginSource) {
        problems.push({ level: 'error', at: 'roles', text: 'Plugin steps are unavailable.' })
      }
    }
    if (pluginSource) problems.push(...unusablePluginTools(compiled, seats, pluginSource.plugin, this.#port.installedTools?.(root) ?? []))
    const commands = commandsOf(cwd, compiled)
    const guards = guardsOf(compiled)
    const messaging = compiled.document.format === 'agents' ? compiled.document.flow.messaging : 'board-only'
    const shown = compiled.document.format === 'agents' ? Object.fromEntries(compiled.document.flow.roles.flatMap(role => role.kind === 'agent' && Object.hasOwn(overrides, role.id)
      ? [[role.id, { file: role.seats, run: overrides[role.id]! }]] : [])) : {}
    return { compiled, seats, commands, guards, messaging, problems, ...(hostSteps ? { hostSteps } : {}), ...(Object.keys(shown).length ? { overrides: shown } : {}), ...(uncommitted !== undefined ? { uncommitted } : {}), ...(vouched.size ? { vouched: [...vouched], defaults: defaultsRead } : {}) }
  }

  /** What the Lead's tool guard may know of a held preview: its source and expiry. Reading spends nothing. */
  leadHeld(token: string): { readonly source: string; readonly expiresAt: number } | null {
    this.#sweep()
    const held = this.#tokens.get(token)
    return held?.requireHeld && !held.consumed ? { source: held.source, expiresAt: held.expires } : null
  }

  /** Host-only annotation. A caller cannot manufacture this through the wire. */
  bindLead(params: HostParams<'flow/start-goal'>, binding: FlowLeadBinding): boolean {
    this.#sweep()
    const held = this.#tokens.get(params.token)
    if (!held || held.consumed || held.lead || !held.requireHeld || held.root !== params.root || held.source !== params.source ||
      JSON.stringify(held.vars) !== JSON.stringify(params.vars ?? {}) || held.attended !== (params.attended !== false)) return false
    const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item)
    if (canonical(held.overrides) !== canonical(params.seats ?? {}) || held.seats.length !== 2 || held.seats.some(seat =>
      seat.plan.blocked || seat.plan.ceiling?.hold !== 'held' || seat.plan.winner === null ||
      canonical(seat.plan.candidates[seat.plan.winner]?.seat) !== canonical(held.overrides[seat.role]?.[seat.index]))) return false
    held.lead = Object.freeze({ ...binding })
    return true
  }

  /**
   * Redeems a token once, for the exact `(root, source, vars)` it was minted
   * for and only once the world it described is re-confirmed unchanged —
   * every Agent's resolved content, its winning seat, and every check's exact
   * command and directory, freshly read again and compared to what was
   * frozen. Consumed here regardless of the outcome, so a token can never be
   * tried twice. Null is the caller's one refusal for every way this can
   * fail: unknown, expired, already spent, a different start input, or the
   * world having moved since the preview was taken.
   */
  async redeem(
    token: string, root: string, source: string, vars: Readonly<Record<string, string>>, options: FlowRunOptions & { readonly continues?: string | null } = {},
  ): Promise<{ readonly lead?: FlowLeadBinding; readonly compiled: CompiledFlow; readonly commands: FlowPreview['commands']; readonly frontDoor: FrontDoorBinding | null; readonly attended: boolean; readonly overrides: NonNullable<FlowRunOptions['seats']>; readonly independent: readonly string[]; readonly independentRuntimes?: FlowIndependenceRuntimes; readonly continuation?: HeldPreview['continuation']; readonly starts?: SeatStarts } | null> {
    this.#sweep()
    const held = this.#tokens.get(token)
    if (!held || held.consumed) return null
    held.consumed = true
    if (held.expires < this.#port.now()) return null
    if (held.root !== root || held.source !== source || JSON.stringify(held.vars) !== JSON.stringify(vars)) return null
    if ((held.continuation?.run ?? null) !== (options.continues ?? null)) return null
    // A token authorizes the exact seats and attendance. Neither a client nor a changed request can widen it.
    const canonical = (value: NonNullable<FlowRunOptions['seats']>) => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))))
    if (held.attended !== (options.attended !== false) || canonical(held.overrides) !== canonical(options.seats ?? {})) return null
    // Re-read under the same policy it was minted under: a strict token is only ever compared with a strict dry run.
    await this.#port.confine(root)
    if (held.retryOf && held.retryCheck) {
      const saved = await this.#port.storedRun?.(held.retryOf.run)
      if (!saved || saved.source !== source || JSON.stringify(saved.vars) !== JSON.stringify(vars) || !this.#port.previewCheck) return null
      try {
        const fresh = await this.#port.previewCheck(held.retryOf.run, held.retryOf.card)
        if (JSON.stringify(fresh) !== JSON.stringify(held.retryCheck)) return null
      } catch { return null }
      return { compiled: held.compiled, commands: held.commands, frontDoor: null, attended: held.attended, overrides: held.overrides, independent: held.independent ?? [] }
    }
    if (held.continuation) {
      if (!this.#port.continuation) return null
      try {
        const fresh = { run: held.continuation.run, ...await this.#port.continuation(held.continuation.run, root) }
        if (JSON.stringify(fresh) !== JSON.stringify(held.continuation)) return null
      } catch { return null }
    }
    const fresh = await this.#build(root, source, !held.attended, held.frontDoor !== undefined || held.requireHeld === true, null, held.overrides, held.continuation?.cwd, held.independent === null ? null : new Set(held.independent), held.vars, held.compiled.pluginSource, null, pinnedToCommit(held.frontDoor, held.continuation), undefined, held.defaults)
    if (fresh.problems.some((one) => one.level === 'error')) return null
    if (fingerprint({ compiled: fresh.compiled, seats: fresh.seats, commands: fresh.commands }) !== fingerprint(held)) return null
    if (held.frontDoor) {
      // The target read again from the host, now: a branch that moved, a diff that changed, needs a new preview.
      if (!this.#port.resolveTarget) return null
      let facts: string
      try {
        facts = await this.#port.resolveTarget(held.frontDoor.target.context)
      } catch {
        return null
      }
      if (facts !== held.frontDoor.target.facts) return null
    }
    // Last, so this is said only when nothing else moved. Fewer files, none, or a read that fails hold up nothing.
    if (leavesOutUnsaid(held.uncommitted, fresh.uncommitted)) throw Object.assign(new Error(CHANGED_CHECKOUT), { wireCode: 'refused' })
    return { ...(held.lead ? { lead: held.lead } : {}), compiled: held.compiled, commands: held.commands, frontDoor: held.frontDoor ?? null, attended: held.attended, overrides: held.overrides, independent: held.independent ?? [], ...(held.starts ? { starts: held.starts } : {}),
      ...(held.independentRuntimes ? { independentRuntimes: held.independentRuntimes } : {}), ...(held.continuation ? { continuation: held.continuation } : {}) }
  }

  /** The uncertain run/card a check-retry token is bound to, without consuming it — `flow/check/retry`'s own validation. */
  retryCheck(token: string): CheckRetry | undefined {
    this.#sweep()
    return this.#tokens.get(token)?.retryCheck
  }

  retryTarget(token: string): { readonly run: string; readonly card: number } | null {
    this.#sweep()
    return this.#tokens.get(token)?.retryOf ?? null
  }
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const declaration = (role: FlowHostRole) => role.kind === 'job' ? role.job : role.consent
const name = (role: FlowHostRole) => role.kind === 'job' ? role.job.kind : role.consent.action
const reason = (error: unknown) => error instanceof Error ? error.message : String(error)
const fail = (path: string, message: string): never => { throw new Error(`${path}: ${message}`) }

/** Only host-owned declarations and project identity reads. No execution capabilities. */
export class FlowStepValidation {
  constructor(
    private readonly plugins: Pick<PluginFlows, 'provider'>,
    private readonly admission: (project: string) => Promise<string>,
    private readonly catalogue?: Pick<FlowCatalog, 'project' | 'locate'>,
    private readonly consentPolicy?: (project: string) => Promise<ConsentPolicyView>,
  ) {}

  async #identity(project: string): Promise<string> {
    return JSON.stringify([project, await this.admission(project)])
  }

  async #checkSource(project: string, sourceDigest: string, selection: PluginFlowSource): Promise<void> {
    if (!this.catalogue || project !== selection.root) throw new Error(CHANGED_PREVIEW)
    const current = await this.catalogue.locate(await this.catalogue.project(project), selection.id, 'plugin')
    const provider = current.entry.provider
    if (provider?.id !== selection.plugin || provider.contributionId !== selection.contributionId ||
      provider.revision !== selection.revision || this.plugins.provider(selection.plugin)?.revision !== selection.revision ||
      digest(current.source) !== sourceDigest) throw new Error(CHANGED_PREVIEW)
  }

  #read(role: FlowHostRole, identity: string, sourceDigest: string, pluginSource?: PluginFlowSource) {
    const plugin = declaration(role).plugin
    const provider = this.plugins.provider(plugin)
    if (!provider) throw new Error(`Plugin “${plugin}” is unavailable.`)
    const jobs = role.kind === 'job' ? provider.jobs.filter(one => one.name === role.job.kind) : []
    const actions = role.kind === 'consent' ? provider.plugin.actions?.filter(one => one.id === role.consent.action) ?? [] : []
    if (jobs.length + actions.length !== 1) throw new Error(`Plugin “${plugin}” does not provide a unique ${role.kind} “${name(role)}”.`)
    const job = jobs[0], action = actions[0]
    const version = provider.plugin.identity.version ?? ''
    const pin: FlowProviderPin = {
      plugin, version, sourceDigest, ...(pluginSource ? { pluginSource } : {}),
      digest: digest(JSON.stringify([identity, sourceDigest, pluginSource, role, provider.revision, provider.fingerprint, job, action])),
    }
    return {
      pin, action, flowAction: job?.flowAction, description: job?.description ?? job?.title ?? action!.sentence,
      check(input: FlowJson, deferred?: Set<FlowJson>) {
        if (job) {
          if (!input || typeof input !== 'object' || Array.isArray(input)) fail(role.id, 'A job input must be an object.')
          checkFlowJobSchema(job.inputSchema, input, deferred)
        }
      },
    }
  }

  #checkGuard(role: FlowHostRole, roles: readonly FlowHostRole[], action?: string) {
    if (role.kind !== 'job') return
    const guard = roles.find(one => one.kind === 'consent' && one.consent.for === role.id)
    if (guard?.kind === 'consent' && action === undefined) throw new Error(`Consent does not guard job “${role.job.kind}”.`)
    if (action !== undefined && (guard?.kind !== 'consent' || guard.consent.plugin !== role.job.plugin || guard.consent.action !== action)) {
      throw new Error(`Job “${role.job.kind}” requires consent for “${action}” immediately before it.`)
    }
  }

  async preview(project: string, source: string, roles: readonly FlowHostRole[], inputs: Readonly<Record<string, string>>, pluginSource?: PluginFlowSource) {
    const problems: FlowProblem[] = []
    const hostSteps: FlowPreviewHostStep[] = []
    const providers: Record<string, FlowProviderPin> = Object.create(null)
    const identity = roles.length || pluginSource ? await this.#identity(project) : ''
    const sourceDigest = digest(source)
    if (pluginSource) await this.#checkSource(project, sourceDigest, pluginSource)
    const policy = roles.some(role => role.kind === 'consent') ? await this.consentPolicy?.(project) : undefined
    for (const role of roles) {
      const { plugin, timeout } = declaration(role)
      const unresolved: string[] = []
      const deferred = new Set<FlowJson>()
      let remaining = 65536
      const substitute = (value: FlowJson): FlowJson => {
        if (!value || typeof value !== 'object') return value
        if (Array.isArray(value)) return value.map(substitute)
        if (!Object.hasOwn(value, '$ref')) return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, substitute(child)]))
        const ref = (value as { $ref: string }).$ref
        const parts = flowReference(ref)!
        if (parts[0] === 'inputs') {
          const replacement = inputs[parts[1]!] ?? fail(ref, 'Missing input.')
          if (replacement.length > remaining || (remaining -= Buffer.byteLength(JSON.stringify(replacement))) < 0) {
            fail(ref, 'Resolved input exceeds 64 KiB.')
          }
          return replacement
        }
        deferred.add(value)
        unresolved.push(ref)
        return value
      }
      let input = role.kind === 'job' ? role.job.input : role.consent.details
      let description = name(role)
      let consent: Pick<FlowPreviewHostStep, 'mode' | 'standingAt'> = {}
      let available = false
      try {
        const resolved = substitute(input)
        checkFlowJson(resolved, role.id, role.kind === 'consent', fail, () => {})
        input = resolved
        const read = this.#read(role, identity, sourceDigest, pluginSource)
        this.#checkGuard(role, roles, read.flowAction)
        description = read.description
        if (role.kind === 'consent') {
          const target = roles.find(one => one.id === role.consent.for)
          if (target?.kind !== 'job' || !read.action) throw new Error('The Flow question has no job to approve.')
          remaining = 65536
          const args = substitute(target.job.input)
          input = flowConsentValues(description, input, args, deferred)
          description = fillActionSentence(description, Object.fromEntries(Object.entries(input).filter(([, value]) => !deferred.has(value))))
          const row = policy?.rows.find(one => one.plugin === plugin && one.action.id === role.consent.action)
          if (policy && !row) throw new Error('The project’s consent policy changed. Preview again.')
          consent = { mode: row?.mode ?? read.action.defaultMode, ...(row?.standingAt !== undefined ? { standingAt: row.standingAt } : {}) }
        }
        available = true
        read.check(input, deferred)
        providers[role.id] = read.pin
      } catch (error) {
        problems.push({ level: 'error', at: `roles.${role.id}.${role.kind}`, text: reason(error) })
      }
      hostSteps.push({ role: role.id, kind: role.kind, plugin, version: this.plugins.provider(plugin)?.plugin.identity.version ?? null,
        description, available, input, timeout, unresolved: [...new Set(unresolved)], ...(role.kind === 'consent' ? { target: role.consent.for, ...consent } : {}) })
    }
    return { hostSteps, problems, providers, projectDigest: this.#sourceProjectDigest(identity, pluginSource) }
  }

  #sourceProjectDigest(identity: string, source?: PluginFlowSource): string {
    return source ? digest(JSON.stringify([identity, this.plugins.provider(source.plugin)?.fingerprint])) : digest(identity)
  }

  /** A restored run retains its history, never authority from a previous plugin process. */
  async validateRun(project: string, compiled: CompiledFlow, sourceDigest: string): Promise<void> {
    const identity = await this.#identity(project)
    if (compiled.pluginSource) {
      await this.#checkSource(project, sourceDigest, compiled.pluginSource)
      if (this.#sourceProjectDigest(identity, compiled.pluginSource) !== compiled.sourceProjectDigest) throw new Error(CHANGED_PREVIEW)
    }
    if (compiled.document.format !== 'agents') throw new Error(CHANGED_PREVIEW)
    const roles = compiled.document.flow.roles.filter(role => role.kind === 'job' || role.kind === 'consent')
    for (const role of roles) {
      const { pin, flowAction } = this.#read(role, identity, sourceDigest, compiled.pluginSource)
      this.#checkGuard(role, roles, flowAction)
      if (pin.digest !== compiled.providers?.[role.id]?.digest) throw new Error(CHANGED_PREVIEW)
    }
  }

  /** Re-read the host-owned operation's project and the role's declaration before dispatch and at dequeue. */
  async validate(project: string, pins: CompiledFlow['providers'], role: FlowHostRole, resolvedInput: FlowJson): Promise<FlowProviderPin> {
    const held = pins?.[role.id]
    if (!held?.sourceDigest) throw new Error('Missing Flow provider pin.')
    const identity = await this.#identity(project)
    if (held.pluginSource) await this.#checkSource(project, held.sourceDigest, held.pluginSource)
    const { pin, check } = this.#read(role, identity, held.sourceDigest, held.pluginSource)
    if (held.digest !== pin.digest || held.plugin !== pin.plugin || held.version !== pin.version) throw new Error('Flow provider or project changed.')
    checkFlowJson(resolvedInput, role.id, role.kind === 'consent', fail)
    check(resolvedInput)
    return pin
  }
}
