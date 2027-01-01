import { runtimeId, sessionId, terminalText, type SeatId } from '@harnessdesk/protocol'
import type { MethodsUnder } from './context.js'

const timestampSlack = 1000
const isTimestamp = (at: number | null | undefined): at is number => Number.isFinite(at)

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
    const readAt = Date.now()
    const { board } = await ctx.goals.view(room)
    const card = board.intents.find(one => one.id === id)
    if (!card) throw Object.assign(new Error('There is no such card on this Team.'), { wireCode: 'cardMissing' })
    if (card.state !== 'done') return null
    // complete_claim saves the worker's note before the turn can report its final answer.
    const note = card.workerCompletion && card.note ? terminalText(card.note, true) || null : null
    const signals = board.channel.filter(entry => entry.kind === 'signal')
    const completion = card.workerCompletion ? signals.findLast(entry =>
      entry.signal === 'completed' && entry.intent === id && entry.by.kind === 'agent') : undefined
    const run = ctx.flows.executionsFor(room).find(one => one.rounds.some(round => round.cards.includes(id)))
    const operation = run?.operations.findLast(one => one.kind === 'seat' && one.card === id && one.seat !== null)
    const seat = operation?.seat ? ctx.evidence.seats.byId(operation.seat as SeatId) : null
    const worker = completion?.by.kind === 'agent' ? completion.by : card.previousClaim ?? seat?.session
    if (!worker) return note
    const sameWorker = (one: { readonly runtime: string; readonly sessionId: string } | null | undefined) =>
      one?.runtime === worker.runtime && one.sessionId === worker.sessionId
    const claims = signals.filter(entry => entry.signal === 'claimed' && entry.by.kind === 'agent' && sameWorker(entry.by))
    const claimedAt = claims.findLast(entry => entry.intent === id)?.at ?? card.previousClaim?.at ?? card.createdAt
    const completedAt = completion?.at ?? card.updatedAt
    if (!isTimestamp(claimedAt) || !isTimestamp(completedAt) || completedAt < claimedAt) return note

    // The channel retains claim events even when a card is reclaimed or its retained claim expires.
    let nextClaim = Infinity
    for (const claim of claims) {
      if (claim.intent === id) continue
      if (!isTimestamp(claim.at)) return note
      if (claim.at >= claimedAt) nextClaim = Math.min(nextClaim, claim.at)
    }
    for (const other of board.intents) {
      if (other.id === id) continue
      for (const claim of [other.claim, other.previousClaim]) {
        if (!claim || !sameWorker(claim)) continue
        if (!isTimestamp(claim.at)) return note
        if (claim.at >= claimedAt) nextClaim = Math.min(nextClaim, claim.at)
        else {
          const endedAt = claim === other.claim ? null : other.previousClaim?.releasedAt ?? other.updatedAt
          if (!isTimestamp(endedAt) || endedAt >= claimedAt) return note
        }
      }
    }
    if (nextClaim <= completedAt) return note
    const after = Math.max(claimedAt, completedAt - timestampSlack)
    // Transcript recovery can see replies newer than the committed board snapshot.
    const before = Math.min(nextClaim - timestampSlack, readAt)
    if (before <= after) return note
    const runtime = runtimeId(worker.runtime), session = sessionId(worker.sessionId)
    const live = ctx.registry.get(runtime, session)?.session
    const transcript = live?.itemsLoaded ? live : await ctx.transcripts.recover(runtime, session) ?? live
    // A card can be taken mid-turn. Some runtimes round turn timestamps down to the second.
    const turns = transcript?.turns.filter(one =>
      (!isTimestamp(one.startedAt) || one.startedAt <= completedAt)
      && (!isTimestamp(one.completedAt) || one.completedAt >= completedAt - timestampSlack))
    const turn = turns?.length === 1 ? turns[0] : undefined
    if (!turn || !isTimestamp(turn.startedAt)) return note
    const message = turn.items.findLast(item => item.type === 'assistantMessage' && item.phase !== 'commentary'
      && (turn.status === 'completed' || item.phase === 'final') && item.text.trim()
      && (!isTimestamp(item.completedAt) || (item.completedAt >= after && item.completedAt < before)))
    return (message?.type === 'assistantMessage' && isTimestamp(message.completedAt) ? terminalText(message.text, true) : '') || note
  },

  'team/intent': async (ctx, params) => {
    const action = () => ctx.team.intentAction(
      params.room,
      params.id,
      params.action,
      params.reason,
      params.outcome,
      params.context,
      { surface: 'window' },
    )
    if (params.action === 'done' || params.action === 'abandon') await ctx.flows.withPersonAnswer(params.room, params.id, action)
    else await action()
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

  'team/ask-review': async (ctx, params) => {
    await ctx.team.askReview(params.room)
    await ctx.team.flush()
    return null
  },

  'team/tell-fix': async (ctx, params) => {
    await ctx.team.tellFix(params.room, params.card)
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
