import type { FlowExecution, FlowRoundState } from './flow-policy.js'
import type { Intent } from './team.js'

/** The note a person's card carries when it is set aside for another review. */
export const REVIEW_AGAIN_NOTE = 'Sent back for another review'
/** The note a person's card carries when it is set aside for the writer to change the work. */
export const REVISE_NOTE = 'Sent back to the writer'

/** A person's card that was not answered but sent back. */
export const sentBackCard = (card: Pick<Intent, 'state' | 'note'>): boolean =>
  card.state === 'abandoned' && (card.note === REVIEW_AGAIN_NOTE || card.note === REVISE_NOTE)

/**
 * The steps of a live Run that wait for their next round: a person sent the
 * work back, and these run again before that person is asked. They are the
 * person's step and those between the step the work went back to and it, each
 * until it opens again. A person sends work back by the card's own button, or
 * by an answer that a rule takes to a step which writes and has run before.
 *
 * Every drawing of where a Run stands reads these as not reached. What their
 * earlier rounds recorded stays in the Run's record. A Run that is over waits
 * for nothing.
 */
export const stepsWaitingAgain = (
  execution: Pick<FlowExecution, 'rounds' | 'state' | 'document'>,
  cards: readonly Pick<Intent, 'id' | 'state' | 'note'>[],
): ReadonlySet<string> => {
  const waiting = new Set<string>()
  if (execution.document.format !== 'agents' || execution.state === 'settled' || execution.state === 'stopped') return waiting
  const { roles } = execution.document.flow
  const { rounds } = execution
  const byCard = new Map(cards.map(card => [card.id, card]))
  const fromOf = (round: FlowRoundState): FlowRoundState | undefined => {
    const n = Number(/^after:(\d+):/.exec(round.cause)?.[1])
    return n < round.n ? rounds.find(one => one.n === n) : undefined
  }
  const openedSince = (role: string, n: number): boolean => rounds.some(round => round.role === role && round.n > n)
  for (const asked of rounds) {
    if (roles.find(role => role.id === asked.role)?.kind !== 'person' || openedSince(asked.role, asked.n)) continue
    const next = rounds.find(round => fromOf(round) === asked)
    const pressed = asked.cards.some(id => { const card = byCard.get(id); return card !== undefined && sentBackCard(card) })
    const ruled = next !== undefined && rounds.some(round => round.role === next.role && round.n < asked.n) &&
      roles.some(role => role.id === next.role && role.kind === 'agent' && role.grant !== 'read')
    if (!pressed && !ruled) continue
    // The way the Run came from the step the work went back to. Where it went round in a circle, the circle is left out:
    // a step that only repaired the last pass is not one of those that run again.
    const way: string[] = []
    for (let at = asked; next && at.role !== next.role;) {
      const before = fromOf(at)
      if (!before) break
      way.splice(0, way.indexOf(before.role) + 1, before.role)
      at = before
    }
    for (const role of [...way, asked.role]) if (!openedSince(role, asked.n)) waiting.add(role)
  }
  return waiting
}
