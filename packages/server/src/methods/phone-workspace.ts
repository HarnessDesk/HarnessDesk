import { flowMethods, retryFlowCheck } from './flows.js'
import { forkConversation, sessionMethods } from './sessions.js'
import { turnMethods } from './turns.js'
import type { HostMethodTable } from './context.js'
import { sessionChanges } from './walkthrough.js'

/**
 * What a paired phone asks for under the `workspace/` names it ships with: the snapshot of the work, one
 * conversation, session controls, approval answers and wrapping a Team the person accepted. They share a prefix with the window's folder and file
 * methods (`methods/workspace.ts`) by name only; the phone's projection and action adapters live in `phone-work.ts`.
 */
export const phoneWorkspaceMethods = {
  'workspace/read': (ctx, params) => ctx.evidence.withOneRead(() => ctx.goals.withListSnapshot(() => ctx.phoneWork.snapshot(params.refreshUsage))),
  'workspace/sessions/list': (ctx, params) => ctx.phoneWork.sessionsList(params),
  // Current model membership is checked by PhoneWork before allocation and returns a phone problem.
  'workspace/team/start': (ctx, params) => ctx.phoneWork.teamStart(params),
  // The phone's door to a saved Flow: list, look, and what became of a key. The start itself is `workspace/team/start`.
  'workspace/team/flows': (ctx, params) => ctx.phoneWork.teamFlows(params),
  'workspace/team/preview': (ctx, params) => ctx.phoneWork.teamPreview(params),
  'workspace/team/receipt': (ctx, params) => ctx.phoneWork.teamReceipt(params),
  // The Run a Team is on, read from what the host recorded; its change, read from the writing seat's checkout; and a stop.
  'workspace/team/run/read': (ctx, params) => ctx.phoneWork.teamRunRead(params),
  'workspace/team/changes': (ctx, params) => ctx.phoneWork.teamChanges(params, (address, session) => sessionChanges(ctx, address, session)),
  'workspace/team/stop': (ctx, params) => ctx.phoneWork.teamStop(params),
  'workspace/session/start': (ctx, params) => ctx.phoneWork.sessionStart(params),
  'workspace/agent/models': (ctx, params) => ctx.phoneWork.agentModels(params),
  'workspace/session/opened': (ctx, params) => ctx.phoneWork.sessionOpened(params, address => sessionMethods['session/opened'](ctx, address)),
  'workspace/session/continueInCopy': (ctx, params) => ctx.phoneWork.sessionContinueInCopy(params, (address, effectStarted) => {
    ctx.sessions.assertDispatchable(address)
    if (!ctx.runtimes.infoOf(ctx.runtimes.resolve(address)).capabilities.fork) throw new Error('This agent cannot fork a conversation.')
    return forkConversation(ctx, address, () => {
      ctx.sessions.assertDispatchable(address)
      effectStarted()
    })
  }, (runtime, session) => {
    const live = ctx.registry.get(runtime, session)?.live
    if (!live) throw new Error('The copy’s permission settings could not be confirmed.')
    return live.markedOptions?.() ?? live.options()
  }),
  'workspace/session/send': (ctx, params) => ctx.phoneWork.sessionSendOnce(params),
  // The desk's own option change, reached through the host's door so a switch, a Team seat's ceiling and the option's
  // own refusals apply exactly as they do to the window's composer.
  'workspace/session/option': (ctx, params) => ctx.phoneWork.sessionOption(params),
  'workspace/session/model': (ctx, params) => ctx.phoneWork.sessionModel(params),
  'workspace/session/rename': (ctx, params) => ctx.phoneWork.sessionRename(params, async address => sessionMethods['session/setTitle'](ctx, address)),
  'workspace/session/archive': (ctx, params) => ctx.phoneWork.sessionArchive(params, address => ctx.sessions.archive(address)),
  'workspace/session/pin': (ctx, params) => ctx.phoneWork.sessionPin(params, async address => sessionMethods['session/pin'](ctx, address)),
  'workspace/session/delete': (ctx, params) => ctx.phoneWork.sessionDelete(params, address => ctx.sessions.delete(address)),
  // A stop from a phone is the person's. It is recorded as the effect starts, right before the interrupt is sent, and
  // never on the path that only cancels a recovery. The record never holds the stop up.
  'workspace/stop': async (ctx, params) => {
    // The record is taken back when the interrupt fails, so a later stop the desk did not send is not put on the person.
    let undo: (() => void) | undefined
    try {
      return await ctx.phoneWork.stop(params, undefined, () => { try { undo = ctx.personStopping(params.id) } catch { /* As above. */ } })
    } catch (error) { try { undo?.() } catch { /* Never in the way of the error. */ } throw error }
  },
  // The desk strip's own answers for waiting replies: continue a held queue, take one back, or discard them all.
  'workspace/session/queue': (ctx, params) => ctx.phoneWork.sessionQueue(params),
  // A phone's later actions on what it is already shown (docs/phone-actions.md). Each goes through the desk's own
  // call for it, behind the phone's lookup of the session or Team, and each answer is cut for a phone.
  'workspace/session/steer': (ctx, params) => ctx.phoneWork.sessionSteer(params),
  'workspace/session/unread': (ctx, params) => ctx.phoneWork.sessionUnread(params, address => sessionMethods['session/markUnread'](ctx, address)),
  'workspace/session/tasks': (ctx, params) => ctx.phoneWork.sessionTasks(params, address => turnMethods['tasks/list'](ctx, address)),
  'workspace/session/task/stop': (ctx, params) => ctx.phoneWork.sessionTaskStop(params, address => turnMethods['tasks/list'](ctx, address), address => turnMethods['tasks/stop'](ctx, address)),
  'workspace/team/findings': (ctx, params) => ctx.phoneWork.teamFindings(params, {
    list: (goal, filter, cursor) => ctx.findings.list({ goal: goal as never, filter, ...(cursor === undefined ? {} : { cursor }) }),
    // Any round of the Goal that is still out, whichever of its runs opened it: the list is the whole Goal's.
    sealed: goal => ctx.flows.embargoedRounds(goal).length > 0,
    run: (goal, run) => ctx.findings.run({ goal, run }),
  }),
  'workspace/team/findings/decide': (ctx, params) => ctx.phoneWork.teamFindingsDecide(params, {
    latest: goal => {
      const run = ctx.flows.executionsFor(goal).at(-1)
      return run?.document.format === 'agents' ? run.id : undefined
    },
    sealed: goal => ctx.flows.embargoedRounds(goal).length > 0,
    run: (goal, run) => ctx.findings.run({ goal, run }),
    decide: (input, options) => ctx.findings.decide(input, options),
  }),
  // The look is the desk's own preview of a check retry, bound to the run's saved source and inputs; the act redeems
  // that look's token through the desk's own retry. The phone names the Team and the check, and holds no token.
  'workspace/team/check/preview': (ctx, params) => ctx.phoneWork.teamCheckPreview(params, async (run, card) => {
    const stored = ctx.flows.storedRun(run), execution = ctx.flows.executionOf(run)
    if (!stored || !execution) throw new Error('This Run can no longer run a check. Start a new Run.')
    const goal = await ctx.goals.view(execution.goal)
    const preview = await ctx.flowPreviews.preview(goal.goal.root, stored.source, stored.vars, { run, card })
    const problem = preview.problems.find(one => one.level === 'error')
    const bound = preview.token ? ctx.flowPreviews.retryCheck(preview.token) : undefined
    if (problem || !preview.token || !bound) throw new Error(problem?.text ?? 'This check is not waiting to be run again.')
    if (bound.at === null) throw new Error('This check’s checkout is on no commit. Run it again on the desk.')
    return { token: preview.token, command: bound.command.run, commit: bound.at, timeout: bound.command.timeout }
  }),
  'workspace/team/check/retry': (ctx, params) => ctx.phoneWork.teamCheckRetry(params, (run, card, token, stillAllowed) => retryFlowCheck(ctx, { run, card, token }, stillAllowed)),
  'workspace/session/changes': (ctx, params) => ctx.phoneWork.sessionChanges(params, (address, session) => sessionChanges(ctx, address, session)),
  'workspace/thread/photos': (ctx, params) => ctx.phoneWork.threadPhotos(params),
  'workspace/thread/read': (ctx, params) => ctx.phoneWork.threadReadForPhone(params),
  'workspace/question/answer': (ctx, params) => ctx.phoneWork.questionAnswer(params),
  'workspace/approval/decide': (ctx, params) => ctx.phoneWork.approvalDecide(params),
  'workspace/team/wrap': (ctx, params) => ctx.phoneWork.teamWrap(params),
} satisfies Pick<HostMethodTable, 'workspace/read' | 'workspace/sessions/list' | 'workspace/session/start' | 'workspace/agent/models' | 'workspace/session/opened' | 'workspace/session/steer' | 'workspace/session/unread' | 'workspace/session/tasks' | 'workspace/session/task/stop' | 'workspace/team/findings' | 'workspace/team/findings/decide' | 'workspace/team/check/preview' | 'workspace/team/check/retry' | 'workspace/session/send' | 'workspace/session/continueInCopy' | 'workspace/session/option' | 'workspace/session/model' | 'workspace/session/rename' | 'workspace/session/archive' | 'workspace/session/pin' | 'workspace/session/delete' | 'workspace/stop' | 'workspace/session/queue' | 'workspace/session/changes' | 'workspace/thread/photos' | 'workspace/thread/read' | 'workspace/question/answer' | 'workspace/approval/decide' | 'workspace/team/start' | 'workspace/team/flows' | 'workspace/team/preview' | 'workspace/team/receipt' | 'workspace/team/run/read' | 'workspace/team/changes' | 'workspace/team/stop' | 'workspace/team/wrap'>
