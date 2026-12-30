import { availableModels } from '../agent-seating.js'
import type { AgentRuntime, Flow, FlowExecution, FlowProblem, HostParams, HostResult, ModelInfo } from '@harnessdesk/protocol'

import { checkAttemptsOf } from '../evidence/check-attempts.js'
import { CHANGED_PREVIEW } from '../flow-preview.js'
import { sourceDigest } from '../flow-execution.js'
import { dryRun, parseFlow, validateFlow } from '../flow.js'
import type { HostContext, MethodsUnder } from './context.js'

const staleCheckPreview = () => Object.assign(
  new Error('The check preview expired or the check changed. Review the command again before running it.'),
  { wireCode: 'checkPreviewStale' },
)

/** Runs a looked-at check again. `stillAllowed` is asked in the Run's own turn, right before the check is opened, and throws to stop it. */
export const retryFlowCheck = async (ctx: HostContext, params: HostParams<'flow/check/retry'>, stillAllowed?: () => void): Promise<HostResult<'flow/check/retry'>> => {
  const approved = ctx.flowPreviews.retryCheck(params.token)
  const bound = ctx.flowPreviews.retryTarget(params.token)
  if (!bound || bound.run !== params.run || bound.card !== params.card) throw staleCheckPreview()
  const stored = ctx.flows.storedRun(params.run)
  const execution = ctx.flows.executionOf(params.run)
  if (!stored || !execution) throw staleCheckPreview()
  const goal = await ctx.goals.view(execution.goal)
  const redeemed = await ctx.flowPreviews.redeem(params.token, goal.goal.root, stored.source, stored.vars)
  if (!redeemed) throw staleCheckPreview()
  return ctx.flows.retryCheck(params.run, params.card, approved, stillAllowed)
}

/**
 * Flows: reading one, checking one, and running one.
 *
 * `flow/start` and `flow/start-goal` can spend. Preview only reads policy:
 * the client door grants start at run, and each start still redeems the
 * exact choices the person reviewed before it seats any work.
 */
export const flowMethods = {
  /* Both read files under their root, so both are held to what is open before
     anything is read, on the rule a room is: the room dialog asks them about
     the root it will make its room at, which for a linked worktree is the main
     checkout. `flow/dry` is not held: it reads nothing, and only names its
     root in the report. */
  'flow/list': async (ctx, params) => {
    await ctx.workspaces.confineRoom(params.root)
    return ctx.flows.list(params.root)
  },

  'flow/read': async (ctx, params) => {
    await ctx.workspaces.confineRoom(params.root)
    return ctx.flows.source(params.root, params.path)
  },

  /**
   * Takes the flow's *text*, not a path, so the dialog checks what is in the
   * box rather than what was last saved. Nothing is seated, nothing is
   * billed, no card reaches a board, and a check's command is printed rather
   * than run.
   */
  'flow/dry': async (ctx, params) => {
    const { flow, problems } = parseFlow(params.source)
    if (!flow) {
      return {
        flow: null,
        problems,
        seats: [],
        seatingTurns: 0,
        commands: [],
        trace: [],
        settled: false,
      }
    }
    const report = dryRun(flow, {
      ...(params.answers ? { answers: params.answers } : {}),
      repo: params.root,
    })
    return {
      ...report,
      problems: [...problems, ...report.problems, ...(await unavailableSeats(ctx, flow))],
    }
  },

  'flow/start': (ctx, params) =>
    ctx.flows.start({
      room: params.room,
      source: params.source,
      ...(params.path !== undefined ? { path: params.path } : {}),
      ...(params.vars !== undefined ? { vars: params.vars } : {}),
    }),

  'flow/stop': (ctx, params) => ctx.flows.stop(params.run),

  'flow/runs': (ctx, params) => ctx.flows.runsFor(params.room),

  // ------------------------------------------------------------------- v2

  'flow/catalog': (ctx, params) => ctx.flows.catalog(params.root),

  'flow/source': (ctx, params) => ctx.flows.catalogSource(params.root, params.id, params.origin),

  /**
   * Spends nothing: every read here is the kind `agent/seat/dry` already
   * makes, and the token this mints authorizes only the exact text and
   * inputs it was taken of.
   */
  'flow/preview': (ctx, params) => ctx.flowPreviews.preview(params.root, params.source, params.vars, params.retry, undefined, { ...(params.pluginSource ? { pluginSource: params.pluginSource } : {}), seats: params.seats, attended: params.attended, continues: params.continues, ...(params.independent ? { independent: params.independent } : {}) }),

  /** The only v2 call that spends anything: `startGoal`, below. */
  'flow/start-goal': (ctx, params) => startGoal(ctx, params),

  'flow/execution/stop': (ctx, params) => ctx.flows.stopRun(params.run, params.reason, 'person'),

  'flow/executions': (ctx, params) => ctx.flows.executionSummaries(params),

  'flow/execution': async (ctx, params) => {
    if (params.lookForPullRequest) await ctx.flows.lookForPullRequest(params.run)
    const execution = ctx.flows.executionOf(params.run)
    if (!execution) throw Object.assign(new Error(`There is no flow run ${params.run}.`), { wireCode: 'runMissing' })
    return execution
  },

  'flow/person-card': (ctx, params) => ctx.flows.personCardDetails(params.room, params.card),

  'flow/branch-work': (ctx, params) => ctx.flows.branchWork(params.run),

  'flow/branch-work/merge': (ctx, { run, ...work }) => ctx.flows.mergeBranchWork(run, work),

  /**
   * The exact source/vars this run was started with, so `flow/preview`'s own
   * `retry` equality check can be satisfied by a renderer that only just
   * read this run — never by one that started it, which already has them.
   */
  'flow/execution/source': (ctx, params) => {
    const stored = ctx.flows.storedRun(params.run)
    if (!stored) throw new Error(`There is no saved source for flow run ${params.run}.`)
    return { source: stored.source, vars: stored.vars }
  },

  /**
   * Re-runs a finished or interrupted check, once a person has looked. The token is a
   * fresh `flow/preview` one, additionally bound to this exact run and card —
   * `flow/preview`'s own `retry` param is what mints it, validated there
   * against the run's saved source and inputs, so nothing here re-chooses the
   * command or checkout.
   */
  'flow/check/retry': (ctx, params) => retryFlowCheck(ctx, params),

  /**
   * What the desk recorded each time this check card's command ran. Reads only:
   * the run says which card is a check, the evidence says what each attempt did,
   * and the Goal the evidence is read for is the run's own — the caller names a
   * run and a card, never a place in the store.
   */
  'flow/check/attempts': async (ctx, params) => {
    const execution = ctx.flows.executionOf(params.run)
    if (!execution) throw Object.assign(new Error(`There is no flow run ${params.run}.`), { wireCode: 'runMissing' })
    return checkAttemptsOf(execution, params.card, (goal) => ctx.evidence.checkResults(goal, params.card))
  },

  'flow/answer/continue': (ctx, params) => ctx.flows.continueAnswer(params.run),

  'flow/review/candidates': (ctx, params) => ctx.flows.personReviewCandidates(params.run, params.card),

  'flow/review/decide': (ctx, params) => ctx.flows.decidePersonReview(params.run, params.card, params.candidate, params.verdict, params.expectedBranch, params.merge),

  'flow/review/again': (ctx, params) => ctx.flows.reviewAgain(params.run, params.card, params.feedback),

  'flow/update/preview': (ctx, params) => ctx.flowUpdates.preview(params.root, params.id),

  'flow/update/apply': (ctx, params) => ctx.flowUpdates.apply(params.root, params.token),

  'flow/customize/preview': (ctx, params) => ctx.flowUpdates.customizePreview(params.root, params.id),

  'flow/customize/apply': (ctx, params) => ctx.flowUpdates.customizeApply(params.root, params.id, params.token),
} satisfies MethodsUnder<'flow/'>

/**
 * Refuses a seat's named effort against one model's own reasoning levels, in
 * the runtime's labels — "Extra high", never the wire id "xhigh" a person
 * never typed and would not recognize.
 *
 * Read from the same catalogue the model check just read, not a session's
 * answer, so nothing here has to open a conversation to know a level does
 * not exist (`unavailableSeats` below). What genuinely cannot be known before
 * a session exists is left alone rather than guessed at: **a model whose own
 * entry names no levels at all**, or whose levels are only a session-wide
 * fallback (`reasoningLevelsShared`) — an empty list is not "this model has
 * none," and a shared list is not "this model's own," since a generic ACP
 * agent may report every model's levels as whatever the *current* session's
 * model happens to declare, which says nothing true about a model nothing
 * has yet selected. `#1013`'s seat-open refusal is the backstop for exactly
 * that case, so a mismatch this dry run could not see is still never seated
 * silently. `default` is never refused either: it asks for whatever a model
 * already runs at, and both Cursor and ACP drop it from a model's own levels
 * precisely because it is not one of them.
 */
const checkEffort = (
  problems: FlowProblem[],
  at: string,
  runtime: AgentRuntime,
  model: ModelInfo,
  effort: string | null | undefined,
): void => {
  if (!effort || effort === 'default' || model.reasoningLevels.length === 0 || model.reasoningLevelsShared) return
  if (model.reasoningLevels.some((level) => level.id === effort)) return
  // The level asked for is not one of this model's own, so it has no label
  // of the model's giving — said as written, the way a person typed it.
  const offered = model.reasoningLevels.map((level) => level.label).join(', ')
  problems.push({
    level: 'error',
    at,
    text: `${runtime.info.presentation.name}'s ${model.displayName} does not offer "${effort}" effort — it offers ${offered}`,
  })
}

/**
 * Seats this desk cannot actually open: an agent it does not have, a model
 * that agent does not offer, or a model offered without the effort a seat
 * names (`checkEffort` above).
 *
 * `flow.ts` is pure and cannot ask a runtime anything, so this is the half of
 * validation that needs the desk. It belongs in the dry run because that is
 * the surface a person reads *before* pressing the thing, and the failure it
 * catches is otherwise found at seating — which is late, even though nothing
 * is spent: a flow that opens three of four seats and then stops is a room
 * somebody has to clean up.
 */
const unavailableSeats = async (ctx: HostContext, flow: Flow): Promise<FlowProblem[]> => {
  const problems: FlowProblem[] = []
  for (const role of flow.roles) {
    for (const [index, seat] of role.seats.entries()) {
      const at = `roles.${role.id}.seat${role.seats.length > 1 ? `[${index}]` : ''}`
      const runtime = ctx.runtimes.get(seat.runtime)
      if (runtime && !ctx.runtimes.infoOf(runtime).capabilities.pluginTools) {
        /* A seat that cannot be handed the desk's tools cannot claim, finish
           or wait — it can only sit there while the run stalls. The agent
           declares this once it has been offered the bridge and refused it
           (`pluginTools` is "offered and not refused", per the ACP adapter),
           so this catches the refusing case before a turn is spent. It does
           *not* catch an agent that accepts the offer and ignores it — see
           #333 and `#attendance` in flows.ts, which stops that after the
           fact. */
        problems.push({
          level: 'error',
          at,
          text: `${runtime.info.presentation.name} does not take HarnessDesk's tools, so a seat on it could never claim a card`,
        })
        continue
      }
      if (!runtime) {
        problems.push({
          level: 'error',
          at,
          text: `this desk has no agent called "${seat.runtime}" — it has ${[...ctx.runtimes.ids()].join(', ') || 'none'}`,
        })
        continue
      }
      // A seat naming neither a model nor an effort has nothing here to check
      // — asking anyway would read the catalogue for nothing, and on ACP that
      // opens the probe session a dry run must never open (#1013).
      if (!seat.model && !seat.effort) continue
      const models = await runtime.listModels().catch(() => [])
      if (models.length === 0) continue
      if (!seat.model) {
        // No model named: an effort is judged against whichever one this
        // runtime marks as its default, the model a bare `runtime/effort`
        // would actually run on.
        const byDefault = models.find((one) => one.isDefault)
        if (byDefault) checkEffort(problems, at, runtime, byDefault, seat.effort)
        continue
      }
      const found = models.find((one) => one.id === seat.model)
      if (found) {
        checkEffort(problems, at, runtime, found, seat.effort)
        continue
      }
      /* The compact form splits the effort off after a `/`, so a model id
         that contains one is read as a model and an effort. Say so, rather
         than "no such model": the author wrote a real id and the grammar
         took it apart. */
      const rejoined = seat.effort ? `${seat.model}/${seat.effort}` : null
      if (rejoined && models.some((one) => one.id === rejoined)) {
        problems.push({
          level: 'error',
          at,
          text: `"${rejoined}" is one model id, not a model and an effort — write the seat as a map: { runtime: ${seat.runtime}, model: ${rejoined} }`,
        })
        continue
      }
      problems.push({
        level: 'error',
        at,
        text: `${runtime.info.presentation.name} does not offer a model called "${seat.model}".${availableModels(models.map(model => model.id))}`,
      })
    }
  }
  return problems
}

/** Re-exported so `flow/dry` and the start path cannot drift about what is valid. */
export { validateFlow }

/**
 * The only v2 call that spends anything. Redeems the token first — a
 * caller-supplied `compiled`, ceiling or evidence is not a wire param at
 * all, so there is nothing here to trust but what the token itself froze —
 * then hands the frozen policy to `Flows`, which mints the run and its
 * Goal together. `startedBy` is the client door's, stamped by the host for a
 * start that came through it; no wire param carries it. `stillAllowed` is
 * theirs too: the start is made only for as long as the person lets that device
 * or that assistant. An assistant, on this computer or through the account,
 * works in a project already open; a phone is the person's own, and its start
 * opens the project as the window's does.
 */
export async function startGoal(
  ctx: HostContext, params: HostParams<'flow/start-goal'>, startedBy?: NonNullable<FlowExecution['startedBy']>, stillAllowed?: () => void,
): Promise<FlowExecution> {
  if (ctx.flowPreviews.retryTarget(params.token)) throw Object.assign(new Error(CHANGED_PREVIEW), { wireCode: 'refused' })
  const redeemed = await ctx.flowPreviews.redeem(params.token, params.root, params.source, params.vars ?? {}, { seats: params.seats, attended: params.attended, continues: params.continues })
  if (!redeemed) throw Object.assign(new Error(CHANGED_PREVIEW), { wireCode: 'refused' })
  /* The held-seat policy and the reused Goal are the token's, never the
     request's: a front-door token started without its Goal, or with another,
     is refused, and nothing here can turn it into an ordinary start. */
  const bound = redeemed.frontDoor
  if (JSON.stringify(bound?.goal ?? null) !== JSON.stringify(params.goal ?? null)) throw Object.assign(new Error(CHANGED_PREVIEW), { wireCode: 'refused' })
  if (redeemed.lead) {
    if (!ctx.leadStarts) throw new Error('lead-guard-unavailable')
    await ctx.leadStarts.validateStart(redeemed.lead)
  }
  await ctx.workspaces.admitTeamProject(params.root, params.expectedFolder, ...(stillAllowed && startedBy?.via !== 'phone' ? [true] as const : []))
  stillAllowed?.()
  const root = params.expectedFolder?.path ?? params.root
  const contextRoot = bound?.target.context.root
  const cwd = contextRoot === params.root ? root : contextRoot ?? redeemed.continuation?.cwd
  return ctx.flows.startGoal({
    root,
    ...(stillAllowed ? { stillAllowed } : {}),
    ...(params.expectedFolder ? { expectedFolder: params.expectedFolder } : {}),
    sentence: params.sentence,
    ...(params.returnAfterCreate && bound && !redeemed.lead && !bound.goal && !params.continues ? { returnAfterCreate: true } : {}),
    source: params.source,
    sourcePath: null,
    compiled: redeemed.compiled,
    ...(redeemed.lead ? { lead: redeemed.lead } : {}),
    attended: redeemed.attended,
    overrides: redeemed.overrides,
    ...(redeemed.starts ? { starts: redeemed.starts } : {}),
    ...(redeemed.independent.length ? { independent: redeemed.independent } : {}),
    ...(redeemed.independentRuntimes ? { independentRuntimes: redeemed.independentRuntimes } : {}),
    ...(params.vars ? { vars: params.vars } : {}),
    ...(params.continues !== undefined ? { continues: params.continues } : {}),
    ...(bound || redeemed.lead ? { requireHeld: true as const } : {}),
    ...(bound?.goal ? { goal: bound.goal } : {}),
    /* Where the run works and what it works on, as the host resolved them
       for the token — the folder its context named, and the commit every
       Seat is pinned to — never re-read from the request. */
    ...(cwd !== undefined ? { cwd } : {}),
    ...(bound?.target.resolved ? { target: bound.target.resolved } : {}),
    authorization: {
      sourceDigest: sourceDigest(params.source),
      commandDigest: sourceDigest(JSON.stringify(redeemed.commands)),
      approvedAt: Date.now(),
      ...(bound || redeemed.lead ? { start: 'front-door' as const } : {}),
    },
    ...(startedBy ? { startedBy } : {}),
  })
}
