/** The agents a seat may ask: its role's list, met with its grant's delegate. Never wider than the role. */
export const allowedAgents = (roleAsk: readonly string[], delegate: 'any' | readonly string[]): readonly string[] =>
  delegate === 'any' ? roleAsk : roleAsk.filter((agent) => delegate.includes(agent))

/** Today's withheld tools, plus `ask_agent` when a narrowed delegate leaves nobody to ask. Never removes one. */
export const withheldFor = (today: readonly string[], delegate: 'any' | readonly string[], roleAsk: readonly string[] | null): readonly string[] => {
  if (today.includes('ask_agent') || delegate === 'any') return today
  return allowedAgents(roleAsk ?? [], delegate).length ? today : [...today, 'ask_agent']
}
