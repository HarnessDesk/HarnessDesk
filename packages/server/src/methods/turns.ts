import type { DispatchAdmission, EffectStarted } from '../dispatch-admission.js'
import { isDueQueued, recordDeskInput, approvalId as makeApprovalId, sessionId as makeSessionId, sessionKey } from '@harnessdesk/protocol'

import type { AgentSession, HostParams, HostResult, TurnId } from '@harnessdesk/protocol'
import { sendFirst } from '../failed-starts.js'
import { steerRejection, turnOver } from '../phone-acts.js'
import { outlastedTurn } from '../stop-reach.js'
import type { HostContext, MethodsUnder } from './context.js'
import { leaveArchiveToSend } from './sessions.js'
import { withCutTasks } from '../registry.js'
import { assertMayAskMerge } from './worktrees.js'

const WORDS_TOO_LATE = 'That turn has ended. Your words were not added.'

/**
 * A typed answer names a question of the pending card that takes one. The
 * wire checks the text itself; only the host holds the question, so only it
 * can refuse an answer typed for a question that never asked for one, or
 * for none at all. An approval it does not hold is left to the paths below,
 * which say so.
 */
const typedAnswersFit = (ctx: HostContext, params: HostParams<'approval/respond'>): void => {
  const decision = params.decision
  if (decision.type !== 'answers' || !decision.text) return
  const approval = ctx.registry.get(params.runtime, params.sessionId)?.approvals.get(String(params.approvalId))
  if (!approval) return
  for (const id of Object.keys(decision.text)) {
    if (approval.type !== 'userInput' || !approval.questions.some((question) => question.id === id && question.text)) {
      throw new Error(`Question ${id} does not take a typed answer.`)
    }
  }
}

/** Host callers may scope the actual handle after dispatch reopens it. */
export async function sendTurn(ctx: HostContext, params: HostParams<'turn/send'>,
  admitLive?: DispatchAdmission<AgentSession>, person = false, effectStarted?: EffectStarted, own = person, sender: 'phone' | 'desktop' | undefined = person ? 'desktop' : undefined): Promise<HostResult<'turn/send'>> {
  // An unopened conversation is resolved by dispatch; it cannot have earned a
  // person-turn marker at admission. Do not force it open just to take a snapshot.
  const existing = person ? ctx.registry.get(params.runtime, params.sessionId) : undefined
  const held = existing?.live ? existing : undefined
  const personSeat = held ? ctx.queue.retiredPersonSeat(held) : null
  // Taken before the conversation reopens: a reply queued meanwhile is behind this message.
  const older = new Set(ctx.registry.get(params.runtime, params.sessionId)?.queue.messages.map(message => message.id))
  const turnId = await ctx.sessions.dispatch(params, live => {
    const record = ctx.sessions.record(params)
    if (held && record !== held) throw new Error('The conversation changed before its message could be sent.')
    return ctx.queue.sendNow(record, recordDeskInput(params.input), live, effectStarted, admitLive, personSeat, older, own, sender)
  })
  return { turnId: String(turnId) }
}

/** Shared ordinary queue dispatch. Only host callers can supply the effect receipt. */
export async function queueTurn(ctx: HostContext, params: HostParams<'turn/queue'>, effectStarted?: EffectStarted,
  admitLive?: DispatchAdmission<AgentSession>, person = false, releaseUnconfirmed = person, sender: 'phone' | 'desktop' | undefined = person ? 'desktop' : undefined): Promise<HostResult<'turn/queue'>> {
  ctx.sessions.assertDispatchable(params)
  const record = ctx.sessions.record(params)
  const personSeat = person ? ctx.queue.retiredPersonSeat(record) : null
  if (admitLive && record.live) {
    await admitLive(record.live)
    ctx.sessions.assertDispatchable(params)
    if (ctx.sessions.record(params) !== record) throw new Error('The conversation changed before its message could be queued.')
  }
  // Nothing to wait for: send it. A queue on an idle conversation would
  // sit until some future turn ended, which is not what "send" means.
  // `busy` counts a send still on its way to the agent, so two messages
  // typed in the same breath cannot both go straight out — the second
  // waits behind the first, which is what the person meant by typing it.
  // A message timed for later always waits, and one already waiting for its
  // time holds only itself: an untimed message behind it still goes now.
  const now = Date.now()
  const due = record.queue.messages.some(message => isDueQueued(message, now))
  if (params.sendAt === undefined && !ctx.queue.busy(record) && !due) {
    await ctx.queue.sendNow(record, recordDeskInput(params.input), undefined, effectStarted, admitLive, personSeat, undefined, person, sender)
    return { queuedId: null, sent: true }
  }
  admitLive?.assertDispatch?.()
  const message = ctx.registry.enqueue(record, ctx.queue.nextId(), recordDeskInput(params.input), effectStarted, admitLive, personSeat ?? undefined, params.sendAt, person)
  ctx.queue.noteQueued(record, message)
  if (sender) ctx.sessions.noteChatSender?.(params, sender)
  // An admitted new reply can release an unconfirmed send when there was nothing due ahead of it.
  if (!due && record.queue.unconfirmedSend && releaseUnconfirmed) ctx.registry.resumeQueue(record)
  // A refusal's reason is the answer to what the agent just asked, so it goes next: ahead of what was already waiting,
  // and past the hold that a turn the refusal itself ended would put on the queue. An agent that carries on after a
  // refusal is told why in the same turn where it takes a message during one; otherwise the turn's end sends it.
  if (params.afterDeny === true && params.sendAt === undefined) {
    const steer = ctx.runtimes.infoOf(ctx.runtimes.resolve(params)).capabilities.steer
    return await ctx.queue.goesNext(record, message.id, { steer }) ? { queuedId: null, sent: true } : { queuedId: message.id, sent: false }
  }
  ctx.queue.push(record)
  // A time already reached (the validator allows a few seconds' slack) has no
  // alarm to wait for: it goes as any due message does, now if nothing runs.
  if (params.sendAt !== undefined && isDueQueued(message, Date.now()) && !ctx.queue.busy(record)) void ctx.queue.drain(record)
  return { queuedId: message.id, sent: false }
}

/**
 * A stop from the window is the person's; the Lead stops through lead/chat/stop and never reaches this. The record is
 * taken right before the interrupt, never waited on, and taken back if the interrupt fails.
 *
 * With `expected` it is for that turn: when it is over nothing is stopped or held, and the answer is false, unless
 * sub-agents it left still work and nothing newer has begun (`outlastedTurn`). Nothing is waited for between that look
 * and the interrupt. `alone` refuses it while another turn runs beside it.
 */
export async function stopAsPerson(ctx: HostContext, params: HostParams<'turn/interrupt'>, expected?: TurnId, alone = true): Promise<boolean> {
  const record = expected === undefined ? undefined : ctx.registry.get(params.runtime, params.sessionId)
  if (expected !== undefined && (!record?.live || !record.running.has(expected) && outlastedTurn(record, ctx.queue.busy(record)) !== expected)) return false
  if (record && alone && record.running.size > 1) {
    throw Object.assign(new Error('More than one turn is active in this conversation. Open it in the app to stop it.'), { wireCode: 'refused' })
  }
  // A stop aimed at one turn is always the person's own. Without one, Send now may be making room, so its caller says.
  if (record) ctx.queue.stopHolds(record)
  ctx.computerStop?.(params.runtime, params.sessionId)
  const live = record?.live ?? await ctx.sessions.live(params)
  let undo: unknown
  try { undo = ctx.personStopping(`${params.runtime}:${params.sessionId}`) } catch { /* A stop is never held up by the ledger. */ }
  // Pressing Stop withdraws open browser questions and a hand-off at once; what the turn was allowed lapses when it ends.
  ctx.browserTurnStopped(String(params.runtime), String(params.sessionId))
  try { await ctx.sessions.interrupt(params.runtime, live) } catch (error) {
    try { if (typeof undo === 'function') undo() } catch { /* As above. */ }
    throw error
  }
  return true
}

/** Ends one background task, whoever runs it: the desk's own server, a plugin's job or the agent. Whether it stopped. */
export async function stopTask(ctx: HostContext, params: HostParams<'tasks/stop'>): Promise<boolean> {
  const runtime = ctx.runtimes.resolve(params)
  if (ctx.servers.hasTask(params.taskId)) return ctx.servers.stopTask(params, params.taskId)
  if (ctx.jobs.hasTask(params.taskId)) return ctx.jobs.stopTask(params, params.taskId)
  if (!runtime.tasks) return false
  const stopped = await runtime.tasks.stop(makeSessionId(params.sessionId), params.taskId)
  // Killing something the agent started is worth a line: the agent will
  // find the task gone and has no way to know a person did it.
  ctx.logger.info('a background task was stopped from the interface', {
    runtime: params.runtime,
    session: params.sessionId,
    task: params.taskId,
    stopped,
  })
  return stopped
}

/**
 * What happens inside a conversation: turns, the message queue that waits for
 * one to end, the agent's background tasks, and the answer to an approval.
 */
export const turnMethods = {
  'turn/send': async (ctx, params) => {
    await leaveArchiveToSend(ctx, { runtime: params.runtime, sessionId: makeSessionId(params.sessionId) })
    return sendTurn(ctx, params, undefined, true)
  },

  'turn/steer': async (ctx, params) => {
    const input = recordDeskInput(params.input), turn = params.turn as TurnId | undefined
    const joined = params.relayed === true ? undefined : ctx.registry.get(params.runtime, params.sessionId)
    const note = joined && await ctx.queue.noteJoining(joined, input)
    try {
      await ctx.sessions.dispatch(params, live => params.relayed === true
        ? live.steer(input, { relayed: true })
        : ctx.flows.withPersonSteer(params.runtime, params.sessionId, input, joinOnly => {
          // Looked at right before the words go: the turn can end while they wait for their place.
          if (turn !== undefined && !ctx.registry.get(params.runtime, params.sessionId)?.running.has(turn)) throw turnOver()
          ctx.sessions.noteChatSender?.(params, 'desktop')
          return live.steer(input, joinOnly || turn !== undefined ? { joinOnly: true } : undefined)
        }))
      void ctx.queue.settleNote(note, true)
    } catch (error) {
      void ctx.queue.settleNote(note, !steerRejection(error))
      // Each agent words this its own way; the person reads the desk's.
      if (steerRejection(error) === 'ended') throw turn === undefined ? turnOver() : Object.assign(new Error(WORDS_TOO_LATE), { wireCode: 'notRunning' })
      throw error
    }
    return null
  },

  'turn/interrupt': async (ctx, params) => {
    // For the turn the person saw: once that one is over, what runs now goes on and what waits is not held.
    if (params.turn !== undefined) return await stopAsPerson(ctx, params, params.turn as TurnId, false) ? null : { ended: true }
    // The person's own Stop holds the queue, even a message that was to go next (a refusal's reason, say).
    const record = ctx.registry.get(params.runtime, params.sessionId)
    if (record) ctx.queue.stopHolds(record)
    await stopAsPerson(ctx, params)
    return null
  },

  'turn/queue': async (ctx, params) => {
    const id = makeSessionId(params.sessionId)
    const send = async (began?: () => void) => {
      await leaveArchiveToSend(ctx, { runtime: params.runtime, sessionId: id })
      return queueTurn(ctx, params, began, undefined, true)
    }
    if (params.merge) {
      const { merge } = params, chat = { runtime: params.runtime, sessionId: id }
      await assertMayAskMerge(ctx, chat, merge.path)
      return ctx.mergesWhenDone.askWith(chat, merge, () => send())
    }
    return params.start === undefined ? send() : sendFirst(ctx.state.directory, params.start, sessionKey(params.runtime, id), ctx.clientSignal, send)
  },

  'turn/queue/cancel': (ctx, params) => {
    const record = ctx.sessions.record(params)
    ctx.registry.assertQueuedRevision(record, params.id, params.rev, 'removed')
    ctx.queue.takeBack(record, params.id)
    ctx.queue.push(record)
    return null
  },

  'turn/queue/update': (ctx, params) => {
    const record = ctx.sessions.record(params)
    ctx.queue.update(record, params.id, recordDeskInput(params.input))
    return null
  },

  'turn/queue/move': (ctx, params) => {
    const record = ctx.sessions.record(params)
    ctx.registry.moveQueued(record, params.id, params.to)
    ctx.queue.push(record)
    return null
  },

  'turn/queue/flush': async (ctx, params) => {
    ctx.sessions.assertDispatchable(params)
    const record = ctx.sessions.record(params)
    if (ctx.queue.busy(record)) {
      throw new Error('A turn is still running. Stop it first, or add to it instead.')
    }
    ctx.registry.releaseHolds(record)
    ctx.registry.resumeQueue(record, () => true)
    ctx.queue.push(record)
    ctx.queue.ownResume(record)
    await ctx.queue.drain(record)
    return null
  },

  'turn/queue/now': async (ctx, params) => {
    ctx.sessions.assertDispatchable(params)
    const record = ctx.sessions.record(params)
    const runtime = ctx.runtimes.resolve(params)
    ctx.registry.assertQueuedRevision(record, params.id, params.rev, 'sent')
    await ctx.queue.sendQueuedNow(record, params.id, {
      steer: ctx.runtimes.infoOf(runtime).capabilities.steer,
      stop: async () => { await stopAsPerson(ctx, params) },
      admitted: () => ctx.registry.releaseHolds(record, params.id),
    })
    return null
  },

  'turn/queue/clear': (ctx, params) => {
    const record = ctx.sessions.record(params)
    if (!params.onlyUnconfirmed) ctx.queue.takeBack(record)
    else if (record.queue.unconfirmedSend) {
      const now = Date.now()
      if (record.queue.messages.some(message => isDueQueued(message, now))) {
        // A window can still show Dismiss after a scheduled reply becomes due.
        ctx.queue.push(record)
        throw Object.assign(new Error('A reply is due and is still waiting.'), { wireCode: 'refused' })
      }
      ctx.registry.resumeQueue(record)
    }
    ctx.queue.push(record)
    return null
  },

  /**
   * What the agent has running in the background.
   *
   * The runtime is asked rather than the record read: a pane opening on a
   * conversation is exactly the moment the held copy is most likely to be
   * empty, because nothing has happened since this host started. What
   * comes back is held, so a reload does not have to ask again.
   */
  'tasks/list': async (ctx, params) => {
    const runtime = ctx.runtimes.resolve(params)
    const native = await runtime.tasks?.list(makeSessionId(params.sessionId)) ?? []
    await ctx.jobs.readTails(params)
    const record = ctx.registry.get(params.runtime, makeSessionId(params.sessionId))
    const tasks = ctx.jobs.merge(params, ctx.servers.merge(params, record ? withCutTasks(record, native) : native))
    if (record) record.tasks = tasks
    return tasks
  },

  'tasks/stop': async (ctx, params) => ({ stopped: await stopTask(ctx, params) }),

  /**
   * Drops the finished rows. Running work is never touched: this is the
   * panel's "Clear", and a button that quietly killed live jobs would be
   * the worst kind of surprise. The host forgets its own copy whether or
   * not the runtime can forget its one.
   */
  'tasks/clear': async (ctx, params) => {
    const runtime = ctx.runtimes.resolve(params)
    ctx.servers.clear(params)
    ctx.jobs.clear(params)
    await runtime.tasks?.clear?.(makeSessionId(params.sessionId)).catch(() => undefined)
    const record = ctx.registry.get(params.runtime, makeSessionId(params.sessionId))
    if (record) {
      delete record.cutTasks
      record.tasks = record.tasks.filter((task) => task.state === 'running')
      ctx.push({
        method: 'event',
        params: {
          runtime: params.runtime,
          event: { type: 'session/tasks', sessionId: record.session.id, tasks: record.tasks },
        },
      })
    }
    return null
  },

  'approval/respond': async (ctx, params) => {
    const sessionId = makeSessionId(params.sessionId), approvalId = makeApprovalId(params.approvalId)
    const expired = () => ctx.registry.approvalExpired(params.runtime, sessionId, approvalId)
    if (expired()) return { outcome: 'expired' }
    // These host paths may settle an approval themselves. They mark entry into
    // delivery, so only a failure before that boundary proves nothing was sent.
    let delivering = false
    const delivery = () => { delivering = true }
    try {
      typedAnswersFit(ctx, params)
      if (ctx.ceilings.answerHeld(params.runtime, params.sessionId, params.approvalId, params.decision, delivery)) return null
      const stopped = await ctx.questions.answerStopped(params.runtime, params.sessionId, params.approvalId, params.decision, delivery)
      if (stopped === 'expired') return ctx.registry.hasApproval(params.runtime, sessionId, approvalId)
        ? { outcome: 'expired', pending: true }
        : { outcome: 'expired' }
      if (stopped) return null
    } catch (error) {
      if (!delivering) throw Object.assign(error instanceof Error ? error : new Error('Approval preflight failed.'), { approvalNotDelivered: true })
      throw error
    }
    const assertPending = (): void => {
      if (!ctx.registry.hasApproval(params.runtime, sessionId, approvalId)) {
        throw new Error(`No approval is pending with id ${params.approvalId}`)
      }
    }
    // Stop can settle the host's copy even when the agent keeps its request.
    const live = await (async () => {
      try {
        assertPending()
        const live = await ctx.sessions.live(params)
        // Reopening may have overlapped the settlement; never send a stale decision.
        assertPending()
        return live
      } catch (error) {
        if (expired()) return null
        // Host-only receipt: the runtime responder was never called. A responder
        // rejection below cannot make this guarantee and must remain uncertain.
        throw Object.assign(error instanceof Error ? error : new Error('Approval preflight failed.'), { approvalNotDelivered: true })
      }
    })()
    if (!live || expired()) return { outcome: 'expired' }
    await live.respondToApproval(approvalId, params.decision, { person: true })
    return null
  },
} satisfies MethodsUnder<'turn/' | 'tasks/' | 'approval/'>
