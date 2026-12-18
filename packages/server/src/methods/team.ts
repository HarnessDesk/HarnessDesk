import { runtimeId, sessionId, terminalText, type SeatId } from '@harnessdesk/protocol'
import type { MethodsUnder } from './context.js'

/**
 * Agents working together: the shared board and the inter-agent channel. The
 * engine is `Team`; the host answers the wire because it is the host that
 * owns every conversation, so a claim can be a transaction and a message can
 * be routed with one set of guards.
 */
export const teamMethods = {
  'team/state': (ctx, params) => ctx.team.stateFor(params.room, 'committed'),

  'team/add': async (ctx, params) => {
    const intent = ctx.team.addIntentAsUser(params.room, {
      title: params.title,
      ...(params.detail !== undefined ? { detail: params.detail } : {}),
      ...(params.files !== undefined ? { files: params.files } : {}),
      ...(params.dependsOn !== undefined ? { dependsOn: params.dependsOn } : {}),
      ...(params.plan !== undefined ? { plan: params.plan } : {}),
    })
    await ctx.team.flush()
    return intent
  },

  'team/card-result': async (ctx, { room, id }) => {
    const view = await ctx.goals.view(room)
    const card = view.board.intents.find(one => one.id === id)
    if (!card) throw Object.assign(new Error('There is no such card on this Team.'), { wireCode: 'cardMissing' })
    if (card.state !== 'done') return null
    // complete_claim saves the worker's note before the turn can report its final answer.
    const note = card.workerCompletion && card.note ? terminalText(card.note, true) || null : null
    const run = ctx.flows.executionsFor(room).find(one => one.rounds.some(round => round.cards.includes(id)))
    const operation = run?.operations.findLast(one => one.kind === 'seat' && one.card === id && one.seat !== null)
    const seat = operation?.seat ? ctx.evidence.seats.byId(operation.seat as SeatId) : null
    const worker = card.previousClaim ?? seat?.session
    if (!worker) return note
    const runtime = runtimeId(worker.runtime), session = sessionId(worker.sessionId)
    const live = ctx.registry.get(runtime, session)?.session
    const transcript = live?.itemsLoaded ? live : await ctx.transcripts.recover(runtime, session) ?? live
    // The worker's turn is the one running while the card was open. Some runtimes
    // stamp turns to the second, and a seat can take a card mid-turn, so match by
    // overlap with a second of slack rather than by a start inside the card's life.
    const opened = card.createdAt - 1000
    const turn = transcript?.turns.findLast(one =>
      one.startedAt == null ? transcript.turns.length === 1
        : one.startedAt <= card.updatedAt && (one.completedAt == null || one.completedAt >= opened))
    const message = turn?.items.findLast(item => item.type === 'assistantMessage' && item.phase !== 'commentary'
      && (item.completedAt === undefined || item.completedAt >= opened)
      && (turn.status === 'completed' || (item.phase === 'final' && item.completedAt !== undefined)) && item.text.trim())
    return (message?.type === 'assistantMessage' ? terminalText(message.text, true) : '') || note
  },

  'team/intent': async (ctx, params) => {
    await ctx.team.intentAction(
      params.room,
      params.id,
      params.action,
      params.reason,
      params.outcome,
      params.context,
      { surface: 'window' },
    )
    await ctx.team.flush()
    return null
  },

  'team/post': async (ctx, params) => {
    await ctx.team.post(
      params.room,
      params.text,
      params.to ? { runtime: params.to.runtime, sessionId: String(params.to.sessionId) } : undefined,
    )
    await ctx.team.flush()
    return null
  },

  'team/handout': async (ctx, params) => {
    const answer = await ctx.team.handout(
      params.room,
      params.template,
      params.recipients.map((one) => ({
        runtime: one.runtime,
        sessionId: String(one.sessionId),
        ...(one.vars !== undefined ? { vars: one.vars } : {}),
      })),
    )
    await ctx.team.flush()
    return answer
  },

  'team/messaging': async (ctx, params) => {
    ctx.team.setMessaging(params.room, params.enabled)
    await ctx.team.flush()
    return null
  },

  'team/deliver': async (ctx, params) => {
    await ctx.team.deliverHeld(params.room, params.entryId)
    await ctx.team.flush()
    return null
  },

  'team/inbound': async (ctx, params) => {
    ctx.team.setInbound(params.runtime, String(params.sessionId), params.mode)
    await ctx.team.flush()
    return null
  },

  'team/rooms': (ctx, params) => ctx.team.roomsFor(params.root),

  'team/peers': (ctx, params) => ctx.team.peersFor(params.room),
} satisfies MethodsUnder<'team/'>
