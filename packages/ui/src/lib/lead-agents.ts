import type { LeadAgentChoice, LeadAgentView, LeadWorkBoard } from '@harnessdesk/protocol'

const clock = (at: number, now: number): string => {
  const time = new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return new Date(at).toDateString() === new Date(now).toDateString() ? time : `${new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`
}
/** "3:40 PM" today, "Dec 26, 3:40 PM" on another day. */
export const leadBackAt = clock

/** The agent the person's choice names, or the first here that can run the Lead when nothing was chosen. */
export const leadChosenAgent = (view: LeadAgentView): LeadAgentChoice | null => {
  const { use } = view
  return (use.kind === 'agent' ? view.agents.find(agent => agent.id === use.agent) : view.agents.find(agent => agent.manages && !agent.same)) ?? null
}
export const leadCurrentAgent = (view: LeadAgentView): LeadAgentChoice | null => view.agents.find(agent => agent.id === view.current) ?? null

/** Another agent answers because the chosen one ran out: which, and until when, when the desk knows. */
export const leadStandIn = (view: LeadAgentView | null | undefined): { readonly agent: LeadAgentChoice; readonly until?: number } | null => {
  if (view?.runs !== 'agent') return null
  const chosen = leadChosenAgent(view), current = leadCurrentAgent(view)
  return chosen && current && chosen.id !== current.id && chosen.problem === 'limit' ? { agent: current, ...(chosen.retryAt === undefined ? {} : { until: chosen.retryAt }) } : null
}

/** Nothing here can answer until the person signs in to an agent: the agents a sign-in would bring back. Null while one can. */
export const leadNeedsAgent = (view: LeadAgentView | null | undefined): readonly LeadAgentChoice[] | null => {
  if (view?.runs !== 'agent') return null
  const current = leadCurrentAgent(view)
  if (current && current.problem !== 'signed-out' && current.problem !== 'missing') return null
  return view.agents.filter(agent => agent.manages !== false && agent.problem === 'signed-out')
}

/** The agent that could take over from the one that ran out, when the person has not let it. */
export const leadCouldTakeOver = (view: LeadAgentView | null | undefined): LeadAgentChoice | null =>
  view?.runs === 'agent' ? view.agents.find(agent => agent.manages && !agent.same && !agent.problem && agent.id !== view.current) ?? null : null

/**
 * The agent to ask about, once the Lead has work under way: may it go on while nobody is there? Asked once for each
 * agent, whichever way it was answered, and never about one the desk does not offer for this.
 */
export const leadAwayQuestion = (view: LeadAgentView | null | undefined, work: LeadWorkBoard | null | undefined): LeadAgentChoice | null => {
  if (view?.runs !== 'agent' || !work?.items.some(item => item.stage === 'working' && item.links.chats.length)) return null
  const current = leadCurrentAgent(view)
  return current && current.away === 'off' && !current.asked && !current.problem ? current : null
}
