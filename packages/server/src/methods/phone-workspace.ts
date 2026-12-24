import { sessionMethods } from './sessions.js'
import type { HostMethodTable } from './context.js'
import { sessionChanges } from './walkthrough.js'

/**
 * What a paired phone asks for under the `workspace/` names it ships with: the snapshot of the work, one
 * conversation, session controls, approval answers and wrapping a Team the person accepted. They share a prefix with the window's folder and file
 * methods (`methods/workspace.ts`) by name only; the phone's projection and action adapters live in `phone-work.ts`.
 */
export const phoneWorkspaceMethods = {
  'workspace/read': (ctx, params) => ctx.phoneWork.snapshot(params.refreshUsage),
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
  'workspace/session/opened': (ctx, params) => ctx.phoneWork.sessionOpened(params, address => sessionMethods['session/opened'](ctx, address)),
  'workspace/session/send': (ctx, params) => ctx.phoneWork.sessionSend(params),
  // The desk's own option change, reached through the host's door so a switch, a Team seat's ceiling and the option's
  // own refusals apply exactly as they do to the window's composer.
  'workspace/session/option': (ctx, params) => ctx.phoneWork.sessionOption(params),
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
  'workspace/session/changes': (ctx, params) => ctx.phoneWork.sessionChanges(params, (address, session) => sessionChanges(ctx, address, session)),
  'workspace/thread/photos': (ctx, params) => ctx.phoneWork.threadPhotos(params),
  'workspace/thread/read': (ctx, params) => ctx.phoneWork.threadReadForPhone(params),
  'workspace/question/answer': (ctx, params) => ctx.phoneWork.questionAnswer(params),
  'workspace/approval/decide': (ctx, params) => ctx.phoneWork.approvalDecide(params),
  'workspace/team/wrap': (ctx, params) => ctx.phoneWork.teamWrap(params),
} satisfies Pick<HostMethodTable, 'workspace/read' | 'workspace/sessions/list' | 'workspace/session/start' | 'workspace/session/opened' | 'workspace/session/send' | 'workspace/session/option' | 'workspace/session/rename' | 'workspace/session/archive' | 'workspace/session/pin' | 'workspace/session/delete' | 'workspace/stop' | 'workspace/session/queue' | 'workspace/session/changes' | 'workspace/thread/photos' | 'workspace/thread/read' | 'workspace/question/answer' | 'workspace/approval/decide' | 'workspace/team/start' | 'workspace/team/flows' | 'workspace/team/preview' | 'workspace/team/receipt' | 'workspace/team/run/read' | 'workspace/team/changes' | 'workspace/team/stop' | 'workspace/team/wrap'>
