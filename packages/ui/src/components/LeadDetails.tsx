import { useSyncExternalStore } from 'react'
import { ToolBody } from '../design'
import { useStore } from '../state/context'
import type { LeadState } from '../state/lead'
import { LeadWork, type LeadWorkGoal } from './LeadWork'

/** The reviewed plan in hand, as one piece of work: what it waits on, or the step it is at. None once it has ended. */
export const leadGoalInHand = (state: LeadState): LeadWorkGoal | null => {
  const thread = state.thread, phase = thread?.state
  // A plan awaiting approval is the latest plan card's, even when an earlier plan was approved before it.
  const proposed = thread && [...thread.cards].reverse().find(card => card.type === 'plan')?.contract
  const contract = phase === 'awaiting-plan' ? proposed ?? thread?.contract : thread?.contract ?? proposed
  if (!contract || !phase) return null
  if (phase === 'awaiting-plan') return { title: contract.goal, group: 'needs-you', word: 'Approve the plan' }
  if (phase === 'waiting-for-user') return { title: contract.goal, group: 'needs-you', word: 'Needs you' }
  const word = phase === 'running' && state.progress ? `Step ${state.progress.step} of ${state.progress.steps}` : ({ draft: 'Planning', planning: 'Planning', running: 'Running', following: 'Following' } as const)[phase as 'draft']
  return word ? { title: contract.goal, group: 'working', word } : null
}

/**
 * The Lead's rail: everything it has in hand, by who it waits on. A reviewed plan is one row of it; its steps, its
 * decision and its result are in the conversation, and the limits that apply are in Settings › Lead.
 */
export const LeadDetails = () => {
  const store = useStore(), state = useSyncExternalStore(store.lead.subscribe, () => store.lead.state)
  return <ToolBody><LeadWork goal={leadGoalInHand(state)} /></ToolBody>
}
