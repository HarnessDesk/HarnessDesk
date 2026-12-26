import { useEffect, useState } from 'react'
import { sessionKey, type CarryOnDecision, type CarryOnDecisionChoice, type CarryOnIncidentView, type RuntimeId, type SessionId } from '@harnessdesk/protocol'

import { ActionError, DecisionNotice, type DecisionChoice } from '../design'
import { CARRY_ON_BILLING_LINE, CARRY_ON_ONCE, carryOnAskedText, carryOnCanTake, carryOnName, carryOnOthersGroup, carryOnOthersLabel, carryOnResetLine, carryOnSwitchLabel, CARRY_ON_TARGET_CHIP } from '../lib/carry-on'
import { useSnapshot, useStore } from '../state/context'
import { RuntimeMark } from './RuntimeBrandIcons'

/**
 * The card over a conversation that reached its usage limit and is waiting
 * for the person: continue with another agent, Wait until reset or Stop,
 * once or always.
 *
 * Only an ordinary chat's asked incident shows here — a seat's question is
 * on its Team's Work (`SeatCarryOnNotices`) and a Lead chat's is the Lead's
 * inbox; both ask it with the same card. Every name is the
 * one the host put in the incident, which it took from the runtime's
 * presentation (rule 8); nothing here asks which backend is running.
 * It fills in `DecisionNotice` and adds nothing of its own to draw.
 */
export const CarryOnNotice = ({ runtime, sessionId }: { runtime: RuntimeId; sessionId: SessionId }) => {
  const store = useStore()
  const incident = useSnapshot().carryOnIncidents.get(sessionKey(runtime, sessionId))
  return incident && incident.owner === 'chat' && incident.state === 'asked'
    ? <CarryOnDecisionCard key={incident.incidentId} incident={incident} decide={decision => store.decideCarryOn(decision)} />
    : null
}

/**
 * The question itself, for any owner: the best other agent as the primary
 * answer, Wait until reset, Stop, the other candidates behind one link,
 * once or always. Another account of the same agent is only in that list, and
 * only for this once. Once the limit has reset and nothing was sent, going on
 * where it is comes first, and is never a rule. `message` is the sentence over it — a chat's own agent,
 * or a seat's name before it — and `decide` is the owner's way to the host.
 */
export const CarryOnDecisionCard = ({ incident, decide: send, message }: {
  incident: CarryOnIncidentView
  decide: (decision: CarryOnDecision) => Promise<unknown>
  message?: string
}) => {
  const snapshot = useSnapshot()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setError(null), [incident.state])

  const decide = async (choice: CarryOnDecisionChoice, always: boolean, target?: RuntimeId): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await send({ incidentId: incident.incidentId, ...(incident.question ? { question: incident.question } : {}), choice, always, ...(target ? { target } : {}) })
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  const target = incident.choices.target
  // A billing refusal has no reset to wait for, so it offers no wait at all;
  // a limit with no reset time known says so once, in the detail, not again
  // under a dimmed button (blind tests sam-26, kenji-18).
  const billing = incident.cause === 'billing'
  const back = incident.choices.continue === true
  // Only somewhere the work could go now: a signed-out account or one with
  // no room would only be refused, so neither is offered.
  const others = [...(back && target ? [target] : []), ...incident.others].filter(carryOnCanTake)
  const choices: DecisionChoice[] = back ? [{ id: 'continue', label: 'Continue', primary: true }, { id: 'stop', label: 'Stop' }] : [
    ...(target
      ? [{ id: 'switch', label: carryOnSwitchLabel(target), primary: true }]
      : others.length > 0 ? [] : [{ id: 'switch', label: 'Switch now', disabled: true, hint: 'No other account or agent has room' }]),
    ...(billing ? [] : [incident.choices.wait
      ? { id: 'wait', label: 'Wait until reset', ...(target ? {} : { primary: true }) }
      : { id: 'wait', label: 'Wait until reset', disabled: true, title: 'No reset time known' }]),
    { id: 'stop', label: 'Stop' },
  ]
  const info = snapshot.runtimes.find(entry => entry.id === incident.runtime)
  const detail = [billing ? CARRY_ON_BILLING_LINE : carryOnResetLine(incident), incident.note].filter(Boolean).join(' · ')
  return (
    // A question of its own starts afresh: a box ticked for the one before does not carry over.
    <DecisionNotice
      key={`${incident.question ?? 0}${back ? ':back' : ''}`}
      message={message ?? `${carryOnAskedText(incident, carryOnName(incident.from))}.`}
      detail={detail}
      {...(info ? { mark: <RuntimeMark runtime={info} size={14} /> } : {})}
      choices={choices}
      {...(back ? {} : { always: { label: incident.alwaysScope === 'agent' ? `Always do this for ${incident.from.name}` : 'Always do this' } })}
      alternatives={{
        label: carryOnOthersLabel(others),
        items: others.map(other => ({
          id: other.runtime,
          name: carryOnName(other),
          group: carryOnOthersGroup(other),
          ...(other.sameAgent ? { once: CARRY_ON_ONCE } : {}),
          ...(other.state ? { chip: CARRY_ON_TARGET_CHIP[other.state] } : {}),
        })),
        onPick: (id, always) => void decide('switch', always, id as RuntimeId),
      }}
      busy={busy}
      // "Continue in B" means B: the target goes with the answer, so the host
      // refuses it if B is no longer a candidate rather than pick another.
      onChoose={(id, always) => void decide(id as CarryOnDecisionChoice, always, id === 'switch' ? target?.runtime : undefined)}
    >
      {error ? <ActionError>{error}</ActionError> : null}
    </DecisionNotice>
  )
}
