import { carryOnModelText, isWindowReset, type CarryOnCause, type CarryOnChoice, type CarryOnMode, type CarryOnScope, type CarryOnTargetState, type ModelInfo } from '@harnessdesk/protocol'

/**
 * What to do when a conversation reaches its usage limit — the pure half.
 *
 * No I/O: the service gathers the candidates, their pacing tier and the reset,
 * and this answers. The order is the owner's rule: another agent is what the
 * desk offers first, and what a rule may take, when that agent may work now.
 * Another account of the same agent is only ever the person's pick, for one
 * conversation: it is on the card's list, never its first answer, and no rule
 * takes it. Picked, it keeps the model, the tools and — for agents whose
 * accounts share their conversations — the very thread.
 */

/** Moves a rule may make for one incident before it gives up. The person's own picks are not counted. */
export const CARRY_ON_HOPS = 3
/** What a continued conversation is sent: the words the Lead's retry already uses. */
export const CONTINUE_TEXT = 'Continue from where you stopped.'
/**
 * The desk-context label the continue goes under: the host's line to the agent, drawn as context in the transcript,
 * never as something the person typed. It names no runtime.
 */
export const CONTINUE_SOURCE = 'Continued after a usage limit'

/** Somewhere the conversation could go on. */
export interface CarryOnCandidate {
  readonly runtime: string
  /** The agent this account belongs to (`slot.agent`, else its own id). */
  readonly agent: string
  readonly name: string
  readonly account?: string
  /** The pacing tier: 0 room with a known reset, 1 room with it unknown, 2 nearly spent, 3 out. */
  readonly tier: 0 | 1 | 2 | 3
  readonly resetsAt: number | null
  /** Shares the stuck conversation's store, so the thread itself can move. */
  readonly sameThread: boolean
  /** Pays through an API key or a gateway: offered on the card, never taken automatically. */
  readonly gateway: boolean
  readonly signedIn: boolean
  /** `capabilities.resume`: an agent that cannot reopen a conversation cannot carry one. */
  readonly resume: boolean
  /** Why this candidate may not take the conversation at all (a seat's independence rule). */
  readonly refused?: string
}

export interface DecideInput {
  /** The rule that applies, already resolved by `carryOnFor`, or the person's own answer; `switch` is only an answer. */
  readonly choice: CarryOnChoice | 'switch'
  readonly from: CarryOnScope
  readonly otherAgents: boolean
  readonly stuck: { readonly runtime: string; readonly agent: string }
  /** When the stuck account resets, when known. */
  readonly resetsAt: number | null
  /** In the person's pool order; ranked here by tier. */
  readonly candidates: readonly CarryOnCandidate[]
  readonly tried: readonly string[]
  /** The agents it ran out on before this one, also when their accounts are gone since. */
  readonly before?: readonly string[]
  readonly hops: number
  /** A seat whose run is at or over its budget never moves. */
  readonly overBudget?: boolean
  /** The person picked this runtime on the card. */
  readonly target?: string
  /** The runtimes that may start work now: the person is there, or lets that agent work while they are away. */
  readonly mayWork?: readonly string[]
}

export type CarryOnAction =
  | {
      readonly kind: 'ask'
      readonly target: CarryOnCandidate | null
      readonly mode: CarryOnMode | null
      readonly others: readonly CarryOnCandidate[]
      readonly wait: boolean
      readonly scope: CarryOnScope
    }
  | { readonly kind: 'move'; readonly target: CarryOnCandidate; readonly mode: CarryOnMode; /** The person picked it: none of the moves a rule may make. */ readonly picked?: true }
  | { readonly kind: 'wait'; readonly resetsAt: number }
  | { readonly kind: 'stop'; readonly phase: 'stopped' | 'exhausted'; readonly note: string }

const NO_ROOM = 'no other account or agent has room'

/** Stable, by tier; within tier 0 the soonest reset first, so allowance about to expire is spent first. */
const ranked = (candidates: readonly CarryOnCandidate[]): CarryOnCandidate[] =>
  candidates.map((entry, at) => ({ entry, at })).sort((a, b) =>
    a.entry.tier - b.entry.tier ||
    (a.entry.tier === 0 && b.entry.tier === 0 ? (a.entry.resetsAt ?? Infinity) - (b.entry.resetsAt ?? Infinity) : 0) ||
    a.at - b.at).map(({ entry }) => entry)

/** Whether this candidate may be taken without asking: signed in, able to resume, on a plan, with room. */
export const automatic = (candidate: CarryOnCandidate, tried: readonly string[]): boolean =>
  candidate.signedIn && candidate.resume && !candidate.gateway && candidate.tier <= 1 && !candidate.refused && !tried.includes(candidate.runtime)

const modeOf = (candidate: CarryOnCandidate, stuckAgent: string): CarryOnMode =>
  candidate.agent === stuckAgent && candidate.sameThread ? 'sameThread' : 'handoff'

/** What the card shows a candidate as, when it is not simply available. */
export const targetStateOf = (candidate: CarryOnCandidate): CarryOnTargetState | undefined =>
  !candidate.signedIn ? 'signedOut' : candidate.gateway ? 'apiKey' : candidate.tier >= 2 ? 'nearlyOut' : undefined

/** The agents this conversation has already run out or been tried on: the one it is on now, and those before it. */
export const agentsTried = (input: Pick<DecideInput, 'stuck' | 'candidates' | 'tried' | 'before'>): ReadonlySet<string> =>
  new Set([input.stuck.agent, ...input.before ?? [], ...input.candidates.filter(candidate => input.tried.includes(candidate.runtime)).map(candidate => candidate.agent)])

/**
 * The other agent the card offers first, and a rule takes: the best one with room. Each agent stands for one account,
 * the first signed in in the person's order: when that one is out, the agent is. Never an agent tried before, whose
 * other accounts are the person's to pick.
 */
const bestOther = (input: DecideInput, may: (runtime: string) => boolean = () => true): CarryOnCandidate | null => {
  if (!input.otherAgents) return null
  const seen = new Set(agentsTried(input))
  const firsts = input.candidates.filter(candidate => candidate.signedIn && !seen.has(candidate.agent) && seen.add(candidate.agent))
  return ranked(firsts.filter(candidate => automatic(candidate, input.tried) && may(candidate.runtime)))[0] ?? null
}

/** The question: another agent first, the reset, and everything else the person can pick, accounts of an agent that ran out last. */
const ask = (input: DecideInput, wait: boolean): Extract<CarryOnAction, { kind: 'ask' }> => {
  const target = bestOther(input)
  // One this incident already went to is never offered: a switch refuses it, so the card would offer a dead end.
  // A restart that left a send to it unconfirmed says so in the incident's note instead.
  const rest = ranked(input.candidates.filter(candidate => candidate.runtime !== input.stuck.runtime && candidate !== target &&
    candidate.resume && candidate.tier < 3 && !candidate.refused && !input.tried.includes(candidate.runtime) && (input.otherAgents || candidate.agent === input.stuck.agent)))
  const before = agentsTried(input), same = (candidate: CarryOnCandidate) => before.has(candidate.agent)
  return { kind: 'ask', target, mode: target ? modeOf(target, input.stuck.agent) : null,
    others: [...rest.filter(candidate => !same(candidate)), ...rest.filter(same)], wait, scope: input.from }
}

export const decide = (input: DecideInput, now: number): CarryOnAction => {
  const resetKnown = input.resetsAt !== null && input.resetsAt > now
  if (input.overBudget) return { kind: 'stop', phase: 'stopped', note: 'Run budget reached' }
  switch (input.choice) {
    case 'stop':
      return { kind: 'stop', phase: 'stopped', note: input.from === 'agent' ? 'set to stop for this agent' : 'set to stop at a usage limit' }
    case 'wait':
      return resetKnown ? { kind: 'wait', resetsAt: input.resetsAt! } : { kind: 'stop', phase: 'stopped', note: 'no reset time known' }
    case 'ask':
      return ask(input, resetKnown)
    case 'handoff': {
      if (input.hops >= CARRY_ON_HOPS) return { kind: 'stop', phase: 'exhausted', note: NO_ROOM }
      const target = bestOther(input, runtime => input.mayWork?.includes(runtime) === true)
      if (target) return { kind: 'move', target, mode: 'handoff' }
      // What is left is the person's: an agent that may not work while they are away, or another account of this one.
      const question = ask(input, resetKnown)
      if (question.target || question.others.length) return question
      if (resetKnown) return { kind: 'wait', resetsAt: input.resetsAt! }
      return { kind: 'stop', phase: 'exhausted', note: NO_ROOM }
    }
    case 'switch': {
      // The person chose it on the card, however many moves came before: a nearly spent or API-key account is theirs to spend; signed out or
      // run out since the card was drawn is not. With none named, it is the one the card offered first.
      const picked = input.target === undefined ? bestOther(input) : input.candidates.find(candidate => candidate.runtime === input.target)
      if (picked && picked.signedIn && picked.resume && picked.tier < 3 && !picked.refused && !input.tried.includes(picked.runtime))
        return { kind: 'move', target: picked, mode: modeOf(picked, input.stuck.agent), picked: true }
      return { kind: 'stop', phase: 'exhausted', note: NO_ROOM }
    }
  }
}

/**
 * A model as the markers say it: its own name, or the name of the one an alias
 * stands for. Nothing for an agent's bare "default", which names no model.
 */
export const modelNameOf = (models: readonly ModelInfo[], id: string | undefined): string | undefined => {
  const known = models.find(model => model.id === id)
  const meant = known?.aliasOf === undefined ? undefined : models.find(model => model.id === known.aliasOf)
  return carryOnModelText((meant ?? known)?.displayName ?? id)
}

/**
 * The model a move continues on: the same id when the target lists it, else
 * the target's default. Never one the target hides. Across agents model ids do
 * not carry, so a handoff to another agent always takes the default. `called` is
 * what the current one is named, for the note.
 */
export const chooseModel = (
  current: string | undefined,
  models: readonly ModelInfo[],
  sameAgent: boolean,
  called = current,
): { readonly model: string | undefined; readonly note?: string } => {
  const visible = models.filter(model => !model.hidden)
  const fallback = (visible.find(model => model.isDefault) ?? visible[0])?.id
  if (!sameAgent) return { model: fallback }
  if (current && visible.some(model => model.id === current)) return { model: current }
  if (!current) return { model: fallback }
  return { model: fallback, ...(fallback ? { note: `${called} is not on this account; using ${modelNameOf(models, fallback) ?? 'its default model'}` } : {}) }
}

/** What a meter says about the stuck account, read fresh after the failure. */
export interface MeterReading {
  /** A limit is reported reached. */
  readonly reached: boolean
  /** The account-wide binding lane is spent (`isBlocked`). */
  readonly blocked: boolean
}

/**
 * Whether a failed turn is a usage limit, and of which kind — by the adapters'
 * own codes and the meter, never by the error's words.
 *
 * - `retrying`: the backend is handling it; nothing.
 * - `credits`: exhausted; `billing` when the adapter read it as the account's billing or balance.
 * - `rateLimit`: exhausted when the meter says reached or blocked, or when the refusal names a reset further off than a
 *   throttle lasts (`isWindowReset`, the rule the window reads it by too); otherwise a
 *   throttle, which backs off on the same account before it becomes a limit.
 * - no code: a limit only when a fresh meter reads blocked.
 */
export const limitCauseOf = (
  error: { readonly code?: string; readonly retrying?: boolean; readonly billing?: true; readonly resetsAt?: number } | null | undefined,
  meter: MeterReading | null,
  /** When the turn ended. */
  endedAt = Date.now(),
): CarryOnCause | 'throttle' | null => {
  if (!error || error.retrying) return null
  // The adapter read the refusal as the account's billing: money to add, never a reset to wait for.
  if (error.code === 'credits') return error.billing ? 'billing' : 'credits'
  if (error.code === 'rateLimit') return meter && (meter.reached || meter.blocked) || isWindowReset(error.resetsAt, endedAt) ? 'rateLimit' : 'throttle'
  if (error.code === undefined || error.code === null || error.code === '' || error.code === 'unknown') return meter?.blocked ? 'blocked' : null
  return null
}
